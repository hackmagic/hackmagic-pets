/**
 * 插件宿主半边的离线验证。
 *
 * 宿主半边负责配置落盘 + 后端反代 + 回环栅栏，这三块都涉及安全边界，
 * 不能只靠肉眼 review。这里用一个**桩 Cordis 上下文**把路由注册起来，
 * 再用真实 http 请求打到它上面，断言：
 *   1. 四条路由按 kind/path 正确注册，且 kind='prefix' 的那条覆盖整段 /dsh-pets/api；
 *   2. 非回环 Host 头一律 403（fail-closed，不做 DNS 重绑定乐观判断）；
 *   3. GET /config.json 返回净化后的配置，backendToken 不出现在响应体里；
 *   4. PUT /config.json 写盘成功，且非法值被净化（scale 越界、backendBase 非 http(s)）；
 *   5. PUT 超大 body → 413，非法 JSON → 400，不支持的方法 → 405；
 *   6. /health.json 在未配后端时报告 configured:false；
 *   7. /dsh-pets/api/* 在未配后端时 503；配了后端则真的转发（用本地 fixture 验证）。
 *   8. 反代不把 Cookie 透传给后端。
 *
 * 用法：node plugin/test/verify-plugin-host.mjs
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')

/** 断言失败计数。 */
let failures = 0

/**
 * 断言。
 * @param {boolean} condition 条件
 * @param {string} message 失败说明
 */
function check(condition, message) {
  if (condition) {
    console.log(`  PASS  ${message}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${message}`)
  }
}

/**
 * 起一个桩 Cordis 上下文，把路由收集起来。
 * @returns {{ctx: any, routes: Array<{kind: string, path: string, handler: Function}>}} 桩上下文
 */
function makeCtx() {
  const routes = []
  const ctx = {
    inject(names, cb) {
      cb({
        effect(fn) {
          fn()
        },
        webServer: {
          register(descriptor) {
            routes.push(descriptor)
            return () => {
              const index = routes.indexOf(descriptor)
              if (index >= 0) routes.splice(index, 1)
            }
          },
        },
      })
    },
  }
  return { ctx, routes }
}

/**
 * 用真实 HTTP 请求打桩路由。
 * @param {Array<{kind: string, path: string, handler: Function}>} routes 已注册路由
 * @param {string} method HTTP 方法
 * @param {string} urlPath 路径
 * @param {{body?: string, headers?: Record<string, string>, host?: string}} options 选项
 * @returns {Promise<{status: number, body: string, headers: http.IncomingHttpHeaders}>} 响应
 */
function request(routes, method, urlPath, options = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = req.url ?? '/'
      const route = routes.find((candidate) => {
        if (candidate.kind === 'exact') return url === candidate.path
        if (candidate.kind === 'prefix') return url.startsWith(candidate.path)
        return false
      })
      if (!route) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'not_found' }))
        return
      }
      route.handler(req, res)
    })

    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const headers = { ...(options.headers ?? {}) }
      if (options.host) headers.host = options.host
      const req = http.request(
        { host: '127.0.0.1', port, path: urlPath, method, headers },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            server.close()
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: res.headers,
            })
          })
        },
      )
      req.on('error', (error) => {
        server.close()
        reject(error)
      })
      if (options.body !== undefined) req.write(options.body)
      req.end()
    })
  })
}

async function main() {
  console.log('== dsh-hackmagic-pets 宿主半边离线验证 ==')

  // 用临时 HOME 隔离配置落盘，不碰用户的真实 ~/.dsh
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hmp-plugin-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome

  try {
    const host = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'host', 'index.js')).href)
    const { ctx, routes } = makeCtx()
    await host.apply(ctx)

    // ---- 1. 路由注册 ----
    console.log('\n[1] 路由注册')
    check(host.name === 'dsh-hackmagic-pets', "导出 name='dsh-hackmagic-pets'")
    check(Array.isArray(host.inject) && host.inject.includes('webServer'), "inject 含 'webServer'")
    check(routes.length === 6, `注册了 6 条路由（实际 ${routes.length}）`)
    const exactPaths = routes.filter((r) => r.kind === 'exact').map((r) => r.path).sort()
    check(
      exactPaths.join(',') ===
        '/dsh-pets/config.json,/dsh-pets/gate/respond.json,/dsh-pets/gate/signals.json,/dsh-pets/health.json,/dsh-pets/meta.json',
      `exact 路由路径正确（实际 ${exactPaths.join(', ')}）`,
    )
    const prefix = routes.find((r) => r.kind === 'prefix')
    check(prefix?.path === '/dsh-pets/api', 'prefix 路由覆盖 /dsh-pets/api')

    // ---- 2. 回环栅栏 ----
    console.log('\n[2] 回环栅栏')
    for (const [label, urlPath] of [
      ['meta.json', '/dsh-pets/meta.json'],
      ['config.json', '/dsh-pets/config.json'],
      ['health.json', '/dsh-pets/health.json'],
      ['api proxy', '/dsh-pets/api/whatever'],
    ]) {
      const res = await request(routes, 'GET', urlPath, { host: 'evil.example.com' })
      check(res.status === 403, `${label} 非回环 Host → 403（实际 ${res.status}）`)
      check(
        res.body.includes('loopback_only'),
        `${label} 403 响应体标明 loopback_only`,
      )
    }

    // ---- 2b. AgentGate 桥接路由 ----
    console.log('\n[2b] AgentGate 桥接路由')
    for (const [label, method, urlPath] of [
      ['signals', 'GET', '/dsh-pets/gate/signals.json'],
      ['respond', 'POST', '/dsh-pets/gate/respond.json'],
    ]) {
      const res = await request(routes, method, urlPath, { host: 'evil.example.com' })
      check(res.status === 403, `gate/${label} 非回环 Host → 403（实际 ${res.status}）`)
    }

    // 未配置 bridge：必须明确说没配，而不是猜端口
    const gateSignalsNoBridge = await request(routes, 'GET', '/dsh-pets/gate/signals.json')
    check(
      gateSignalsNoBridge.status === 503,
      `未配 bridge 时 gate/signals → 503（实际 ${gateSignalsNoBridge.status}）`,
    )
    check(
      gateSignalsNoBridge.body.includes('bridge_not_configured'),
      'signals 503 响应体标明 bridge_not_configured',
    )

    const gateRespondNoBridge = await request(routes, 'POST', '/dsh-pets/gate/respond.json', {
      body: JSON.stringify({ signal_id: 'abc', action_id: 'approve' }),
      headers: { 'content-type': 'application/json' },
    })
    check(
      gateRespondNoBridge.status === 503,
      `未配 bridge 时 gate/respond → 503（实际 ${gateRespondNoBridge.status}）`,
    )

    // respond 只接受 POST
    const gateGet = await request(routes, 'GET', '/dsh-pets/gate/signals.json', {
      body: undefined,
    })
    check(gateGet.status === 200 || gateGet.status === 503, 'gate/signals 接受 GET')

    // ---- 3. 配置读取 ----
    console.log('\n[3] 配置读取')
    const getConfig = await request(routes, 'GET', '/dsh-pets/config.json')
    check(getConfig.status === 200, `GET config.json → 200（实际 ${getConfig.status}）`)
    const config = JSON.parse(getConfig.body)
    check(config.v === 1, '配置版本为 1')
    check(config.enabled === true, '默认 enabled=true')
    check(config.scale === 1, '默认 scale=1')
    check(config.backendBase === '', '默认未配后端')
    check(!('backendToken' in config), '响应体不含 backendToken 明文')
    check(
      config.backendTokenConfigured === false,
      '响应体只回 backendTokenConfigured 布尔位',
    )

    // ---- 4. 配置写入与净化 ----
    console.log('\n[4] 配置写入与净化')
    const putConfig = await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({
        scale: 99,
        backendBase: 'file:///etc/passwd',
        opacity: 0.1,
        enabled: 'yes',
      }),
      headers: { 'content-type': 'application/json' },
    })
    check(putConfig.status === 200, `PUT config.json → 200（实际 ${putConfig.status}）`)
    const saved = JSON.parse(putConfig.body)
    check(saved.scale <= 2, `scale 越界被夹到上限（实际 ${saved.scale}）`)
    check(
      saved.backendBase === '',
      `非 http(s) 的 backendBase 被丢弃（实际 "${saved.backendBase}"）`,
    )
    check(saved.opacity >= 0.3, `opacity 越界被夹到下限（实际 ${saved.opacity}）`)
    check(saved.enabled === true, "enabled 非布尔值回落为当前值 true")

    // 合法值应当写入
    const putOk = await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ scale: 1.5, backendBase: 'http://127.0.0.1:8080' }),
      headers: { 'content-type': 'application/json' },
    })
    const okSaved = JSON.parse(putOk.body)
    check(okSaved.scale === 1.5, '合法 scale 被原样写入')
    check(okSaved.backendBase === 'http://127.0.0.1:8080', '合法 backendBase 被原样写入')

    // ---- 5. 错误处理 ----
    console.log('\n[5] 错误处理')
    const badJson = await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    })
    check(badJson.status === 400, `非法 JSON → 400（实际 ${badJson.status}）`)

    const tooBig = await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
      headers: { 'content-type': 'application/json' },
    })
    check(tooBig.status === 413, `超大 body → 413（实际 ${tooBig.status}）`)

    const badMethod = await request(routes, 'DELETE', '/dsh-pets/config.json')
    check(badMethod.status === 405, `不支持的方法 → 405（实际 ${badMethod.status}）`)

    // ---- 6. 健康检查 ----
    console.log('\n[6] 健康检查')
    const health = await request(routes, 'GET', '/dsh-pets/health.json')
    check(health.status === 200, `GET health.json → 200（实际 ${health.status}）`)
    const healthBody = JSON.parse(health.body)
    check(healthBody.ok === true, 'health 报告 ok=true')
    check(healthBody.backend.configured === true, 'backend.configured=true（刚配过）')
    check(
      healthBody.backend.reachable === false,
      'backend.reachable=false（8080 上没有真后端）',
    )

    // ---- 7. 反代 ----
    console.log('\n[7] 后端反代')
    // 起一个 fixture 后端，验证转发与 Cookie 不外泄
    let receivedCookie = null
    let receivedAuth = null
    const fixture = http.createServer((req, res) => {
      receivedCookie = req.headers.cookie ?? null
      receivedAuth = req.headers.authorization ?? null
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ fixture: true, path: req.url }))
    })
    await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve))
    const fixturePort = fixture.address().port

    await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ backendBase: `http://127.0.0.1:${fixturePort}` }),
      headers: { 'content-type': 'application/json' },
    })

    const proxied = await request(routes, 'GET', '/dsh-pets/api/health', {
      headers: { cookie: 'session=should-not-reach-backend' },
    })
    check(proxied.status === 200, `反代请求 → 200（实际 ${proxied.status}）`)
    check(proxied.body.includes('fixture'), '反代把后端响应原样带回')
    check(proxied.body.includes('/api/health'), '后端收到的路径被重写为 /api/...')
    check(receivedCookie === null, `Cookie 没有透传给后端（实际 ${receivedCookie}）`)

    // 未配后端时反代应 503
    await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ backendBase: '' }),
      headers: { 'content-type': 'application/json' },
    })
    const noBackend = await request(routes, 'GET', '/dsh-pets/api/health')
    check(noBackend.status === 503, `未配后端时反代 → 503（实际 ${noBackend.status}）`)
    check(noBackend.body.includes('backend_not_configured'), '503 响应体标明 backend_not_configured')

    fixture.close()

    // ---- 7b. AgentGate 桥接：真转发 ----
    console.log('\n[7b] AgentGate 桥接：真转发')
    // 起一个假 bridge，实现契约里的三条路由
    let bridgeGot = []
    const bridge = http.createServer((req, res) => {
      const url = req.url ?? '/'
      bridgeGot.push(`${req.method} ${url}`)
      if (req.method === 'GET' && url === '/v1/signals/pending') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          signals: [{
            id: 'sig-1',
            policy_id: 'morning-focus-protection',
            decision: 'require_approval',
            presentation: {
              animation_hint: 'alert',
              bubble_text: '进入 50 分钟专注？',
              actions: [
                { label: '批准', action_id: 'approve' },
                { label: '忽略', action_id: 'dismiss' },
              ],
            },
            expires_at: null,
            created_at: '2026-11-20T01:00:00Z',
            trigger_event_id: 'evt-1',
            audit_level: 'summary',
          }],
        }))
        return
      }
      const respond = /^\/v1\/signals\/([^/]+)\/respond$/.exec(url)
      if (req.method === 'POST' && respond) {
        let body = ''
        req.on('data', (c) => { body += c })
        req.on('end', () => {
          let parsed = {}
          try { parsed = JSON.parse(body) } catch { /* 保持空对象 */ }
          if (!['approve', 'dismiss', 'mute_1h'].includes(parsed.action_id)) {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { code: 'unknown_action' } }))
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            signal_id: respond[1], action_id: parsed.action_id,
            muted_now: parsed.action_id === 'mute_1h', policy_muted: false,
          }))
        })
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'not_found' } }))
    })
    await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve))
    const bridgePort = bridge.address().port

    await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ gateBridgeBase: `http://127.0.0.1:${bridgePort}` }),
      headers: { 'content-type': 'application/json' },
    })

    const signalsOk = await request(routes, 'GET', '/dsh-pets/gate/signals.json')
    check(signalsOk.status === 200, `配 bridge 后 gate/signals → 200（实际 ${signalsOk.status}）`)
    const signalsBody = JSON.parse(signalsOk.body)
    check(Array.isArray(signalsBody.signals) && signalsBody.signals.length === 1, '返回 1 条信号')
    const sig = signalsBody.signals[0]
    // 关键不变量：presentation 原样透传，宿主不重写文案
    check(sig.presentation.bubble_text === '进入 50 分钟专注？', 'bubble_text 原样透传')
    check(sig.presentation.animation_hint === 'alert', 'animation_hint 原样透传')
    check(sig.presentation.actions.length === 2, '动作数量原样透传')
    check(sig.presentation.actions[0].action_id === 'approve', '动作 id 原样透传')

    const respondOk = await request(routes, 'POST', '/dsh-pets/gate/respond.json', {
      body: JSON.stringify({ signal_id: 'sig-1', action_id: 'dismiss' }),
      headers: { 'content-type': 'application/json' },
    })
    check(respondOk.status === 200, `gate/respond 合法动作 → 200（实际 ${respondOk.status}）`)
    check(respondOk.body.includes('dismiss'), '回执把 action_id 带回')
    check(
      bridgeGot.includes('POST /v1/signals/sig-1/respond'),
      '确实转发到了 bridge 的 respond 路由',
    )

    // 白名单：瞎编的动作必须在到达 bridge 前被拒
    const before = bridgeGot.length
    const badAction = await request(routes, 'POST', '/dsh-pets/gate/respond.json', {
      body: JSON.stringify({ signal_id: 'sig-1', action_id: 'delete_everything' }),
      headers: { 'content-type': 'application/json' },
    })
    check(badAction.status === 400, `非法 action_id → 400（实际 ${badAction.status}）`)
    check(badAction.body.includes('invalid_action_id'), '400 响应体标明 invalid_action_id')
    check(bridgeGot.length === before, '非法动作没有打到 bridge')

    // 缺 signal_id
    const noSignal = await request(routes, 'POST', '/dsh-pets/gate/respond.json', {
      body: JSON.stringify({ action_id: 'approve' }),
      headers: { 'content-type': 'application/json' },
    })
    check(noSignal.status === 400, `缺 signal_id → 400（实际 ${noSignal.status}）`)

    // 关闭插件的总开关后不再下发信号
    await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ enabled: false }),
      headers: { 'content-type': 'application/json' },
    })
    const disabled = await request(routes, 'GET', '/dsh-pets/gate/signals.json')
    check(disabled.status === 200, '禁用后 gate/signals 仍 200（不报错）')
    check(
      JSON.parse(disabled.body).signals.length === 0,
      '禁用后不返回任何信号（审批面被拔掉）',
    )
    await request(routes, 'PUT', '/dsh-pets/config.json', {
      body: JSON.stringify({ enabled: true }),
      headers: { 'content-type': 'application/json' },
    })

    bridge.close()

    // ---- 8. 落盘 ----
    console.log('\n[8] 配置落盘')
    const configPath = path.join(tempHome, '.dsh-hackmagic-pets.json')
    check(fs.existsSync(configPath), '配置文件已写到 DSH_HOME 下')
    const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    check(onDisk.v === 1, '落盘内容带版本号')

    console.log(`\n结果：${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
    process.exit(failures === 0 ? 0 : 1)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('验证脚本异常：', error)
  process.exit(1)
})
