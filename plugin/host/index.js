/**
 * dsh-hackmagic-pets — 宿主半边（Node 侧）。
 *
 * 只做四件事，全部要求回环访问：
 *   1. 配置读写     GET/PUT  /dsh-pets/config.json
 *   2. 健康探测     GET      /dsh-pets/health.json
 *   3. 后端反代     ANY      /dsh-pets/api/*
 *   4. 插件元信息   GET      /dsh-pets/meta.json
 *
 * 为什么要有宿主半边？
 *   - 配置要落在磁盘（浏览器 localStorage 换浏览器就丢，且 profile 切换会丢）。
 *   - 后端反代会话：浏览器页在 127.0.0.1:3023，而 hackmagic-pets 服务在 8080，
 *     跨源会撞 CORS 且后端未必开对应 origin。走宿主同源代理最干净，令牌也不必进浏览器。
 *
 * 安全边界：**所有路由 fail-closed**。宿主 Host 头不是回环地址就直接 403，
 * 不做“探测到没有 DNS 重绑定就放行”的乐观判断。令牌永不出现在响应体里。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CONFIG_PATH,
  DEFAULT_CONFIG,
  publicConfig,
  readConfig,
  sanitizeConfig,
  writeConfig,
} from './config.js'

/** Cordis 插件名。 */
export const name = 'dsh-hackmagic-pets'

/** 依赖的宿主服务。 */
export const inject = ['webServer']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROUTE_PREFIX = '/dsh-pets'

/** 回环主机名白名单。只认这三种，其余一律拒绝。 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** 配置 PUT 的体积上限：配置本身就是几十个标量，超过说明不是我们发的。 */
const CONFIG_BODY_LIMIT = 64 * 1024

/** 反代透传的响应头白名单（其余由 ack 语义决定，不盲转）。 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** 读取本包版本，供健康检查回显。 */
function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const VERSION = readVersion()

/**
 * 取 Host 头里的主机名（去掉端口、去 IPv6 方括号、小写）。
 * @param {string | undefined} host Host 头
 * @returns {string} 主机名
 */
function hostnameOf(host) {
  if (typeof host !== 'string') return ''
  const trimmed = host.trim().toLowerCase()
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    return end === -1 ? trimmed : trimmed.slice(0, end + 1)
  }
  const colon = trimmed.lastIndexOf(':')
  return colon === -1 ? trimmed : trimmed.slice(0, colon)
}

/**
 * 回环栅栏。返回 true 表示允许通过。
 * @param {import('node:http').IncomingMessage} req 请求
 * @returns {boolean} 是否放行
 */
function isLoopback(req) {
  return LOOPBACK_HOSTS.has(hostnameOf(req.headers.host))
}

/**
 * 统一 JSON 响应。
 * @param {import('node:http').ServerResponse} res 响应
 * @param {number} status 状态码
 * @param {unknown} body 响应体
 */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(payload)
}

/**
 * 读取并解析 JSON 请求体，超限即中止。
 * @param {import('node:http').IncomingMessage} req 请求
 * @returns {Promise<{ok: true, value: unknown} | {ok: false, status: number, error: string}>} 结果
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > CONFIG_BODY_LIMIT) {
      return { ok: false, status: 413, error: 'body_too_large' }
    }
    chunks.push(chunk)
  }
  if (size === 0) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' }
  }
}

/**
 * 探测可选的 hackmagic-pets 后端是否在线。
 * 失败/未配置都只是「不可用」，绝不静默改变插件可用性。
 * @param {Record<string, any>} config 配置
 * @returns {Promise<{configured: boolean, reachable: boolean, base: string, detail?: string}>} 探测结果
 */
async function probeBackend(config) {
  const base = config.backendBase
  if (!base) return { configured: false, reachable: false, base: '' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1500)
  try {
    const response = await fetch(new URL('/api/health', base), {
      method: 'GET',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    })
    return { configured: true, reachable: response.ok, base, detail: `HTTP ${response.status}` }
  } catch (error) {
    return {
      configured: true,
      reachable: false,
      base,
      detail: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把浏览器请求反代到配置的后端。
 * @param {import('node:http').IncomingMessage} req 请求
 * @param {import('node:http').ServerResponse} res 响应
 * @param {Record<string, any>} config 配置
 * @returns {Promise<void>} 完成
 */
async function proxyRequest(req, res, config) {
  const base = config.backendBase
  if (!base) {
    sendJson(res, 503, { error: 'backend_not_configured' })
    return
  }

  const incoming = req.url ?? '/'
  const marker = `${ROUTE_PREFIX}/api`
  const suffix = incoming.startsWith(marker) ? incoming.slice(marker.length) || '/' : '/'

  let target
  try {
    target = new URL(`/api${suffix}`, base)
  } catch {
    sendJson(res, 502, { error: 'backend_url_invalid' })
    return
  }

  /** 透传请求头：只保留列出的安全项，绝不把 Cookie 送到后端。 */
  const forwarded = {}
  const contentType = req.headers['content-type']
  if (typeof contentType === 'string') forwarded['content-type'] = contentType
  const accept = req.headers.accept
  if (typeof accept === 'string') forwarded.accept = accept
  if (config.backendToken) forwarded.authorization = `Bearer ${config.backendToken}`

  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
  const method = (req.method ?? 'GET').toUpperCase()

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const upstream = await fetch(target, {
      method,
      headers: forwarded,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      signal: controller.signal,
      redirect: 'manual',
    })

    const headers = {}
    upstream.headers.forEach((value, key) => {
      if (!HOP_BY_HOP.has(key.toLowerCase())) headers[key] = value
    })
    const payload = Buffer.from(await upstream.arrayBuffer())
    res.writeHead(upstream.status, { ...headers, 'cache-control': 'no-store' })
    res.end(payload)
  } catch (error) {
    sendJson(res, 502, {
      error: 'backend_unreachable',
      detail: error instanceof Error ? error.message : String(error),
    })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 插件入口。
 * @param {any} ctx Cordis 上下文
 */
export async function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    // 配置只在内存里缓存一份，写盘后立刻失效；避免每帧请求都读磁盘。
    let cached = readConfig()

    webCtx.effect(
      () => {
        const disposers = [
          webCtx.webServer.register({
            kind: 'exact',
            path: `${ROUTE_PREFIX}/meta.json`,
            handler: (req, res) => {
              if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback_only' })
              sendJson(res, 200, {
                name,
                version: VERSION,
                configPath: CONFIG_PATH,
                configVersion: DEFAULT_CONFIG.v,
              })
            },
          }),

          webCtx.webServer.register({
            kind: 'exact',
            path: `${ROUTE_PREFIX}/config.json`,
            handler: async (req, res) => {
              if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback_only' })

              const method = (req.method ?? 'GET').toUpperCase()
              if (method === 'GET' || method === 'HEAD') {
                sendJson(res, 200, publicConfig(cached))
                return
              }
              if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
                sendJson(res, 405, { error: 'method_not_allowed' })
                return
              }

              const parsed = await readJsonBody(req)
              if (!parsed.ok) {
                sendJson(res, parsed.status, { error: parsed.error })
                return
              }

              const next = sanitizeConfig(parsed.value, cached)
              const written = writeConfig(next)
              if (!written.ok) {
                // 写失败时保留内存里的旧值，避免界面显示一份根本没落盘的配置
                sendJson(res, 500, { error: 'config_write_failed', detail: written.error })
                return
              }
              cached = next
              sendJson(res, 200, publicConfig(cached))
            },
          }),

          webCtx.webServer.register({
            kind: 'exact',
            path: `${ROUTE_PREFIX}/health.json`,
            handler: async (req, res) => {
              if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback_only' })
              const backend = await probeBackend(cached)
              sendJson(res, 200, {
                ok: true,
                name,
                version: VERSION,
                enabled: cached.enabled,
                backend,
              })
            },
          }),

          // 前缀路由：/dsh-pets/api/* 整段反代
          webCtx.webServer.register({
            kind: 'prefix',
            path: `${ROUTE_PREFIX}/api`,
            handler: async (req, res) => {
              if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback_only' })
              await proxyRequest(req, res, cached)
            },
          }),
        ]

        return () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // 单个路由注销失败不该阻塞其它路由的清理
            }
          }
        }
      },
      'dsh-hackmagic-pets: config + health + backend proxy routes',
    )
  })
}

export default { name, inject, apply }
