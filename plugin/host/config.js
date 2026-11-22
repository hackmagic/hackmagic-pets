/**
 * dsh-hackmagic-pets — 配置持久化。
 *
 * 位置：`$DSH_HOME/.dsh-hackmagic-pets.json`（DSH_HOME 缺省 `~/.dsh`）。
 * 理由：`node_modules` 可能在升级/清理时被重写，插件包内不适合存用户数据；
 * 与生态里其它插件（如 dsh-whale-widget 的 `.dshw-*.json`）保持同一约定。
 *
 * 合并策略：**缺字段一律沿用现有值**。任何不完整的 PUT（旧客户端、手写 curl、
 * 加载竞态）都不能把用户已经调好的位置/缩放洗成默认值。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** DSH 数据目录。 */
export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

/** 配置文件路径。 */
export const CONFIG_PATH = path.join(DSH_HOME, '.dsh-hackmagic-pets.json')

/** 配置版本；结构不兼容时递增并在 migrate() 里迁移。 */
export const CONFIG_VERSION = 1

/** 默认配置。 */
export const DEFAULT_CONFIG = Object.freeze({
  v: CONFIG_VERSION,
  /** 宠物功能总开关（关掉后浏览器半边不挂载任何 DOM） */
  enabled: true,
  /** 宠物窗视觉缩放（0.5 ~ 2.0） */
  scale: 1,
  /** 窗口位置；null 表示用默认的右下角停靠 */
  x: null,
  y: null,
  /** 折叠成小球（只留一个可点开的徽标） */
  collapsed: false,
  /** 整窗不透明度（0.3 ~ 1.0） */
  opacity: 1,
  /** 语音命令默认开关 */
  voice: false,
  /** 安静模式（不播声音、不说话） */
  quiet: false,
  /** 宠物语言；null 表示跟随 DSH 当前界面语言 */
  lang: null,
  /** 动作日志是否记录 */
  logEnabled: true,
  /** 音乐联动是否启用 */
  musicEnabled: true,
  /** 可选后端基址（如 http://localhost:8080）；空串表示纯本地模式，不联网 */
  backendBase: '',
  /** 可选：后端访问令牌（走插件宿主代理，不落在浏览器 storage） */
  backendToken: '',
  /**
   * 可选：AgentGate bridge 基址，如 `http://127.0.0.1:3778`。
   *
   * **默认为空是刻意的**：bridge 会下发审批请求，一个猜端口的适配器
   * 会欢快地和碰巧监听在那儿的其它进程对话。必须由用户显式填写。
   */
  gateBridgeBase: '',
  /** 信号轮询间隔（毫秒）。bridge 没有推送通道，只能轮询。 */
  gatePollIntervalMs: 1000,
})

/** 每类字段的取值范围/类型守卫，用于净化 PUT 上来的不可信输入。 */
const NUMBER_BOUNDS = {
  scale: [0.5, 2],
  opacity: [0.3, 1],
  // 轮询过快会打爆 bridge 的限流（默认 60 次/分钟），过慢则审批会迟到
  gatePollIntervalMs: [500, 30_000],
}
const GATE_POLL_BOUNDS = NUMBER_BOUNDS.gatePollIntervalMs

function pickBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function pickNumber(value, fallback, [min, max]) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.round(Math.min(max, Math.max(min, n)) * 1000) / 1000
}

function pickCoord(value, fallback) {
  if (value === null) return null
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  // 允许负坐标（多屏/左侧屏），但要挡住明显越界的脏值
  return Math.round(Math.min(20000, Math.max(-20000, n)))
}

function pickString(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback
  const s = value.trim()
  return s.length > maxLength ? s.slice(0, maxLength) : s
}

function pickLang(value, fallback) {
  if (value === null) return null
  // BCP-47 形状即可；真正的语言包解析在浏览器半边做
  if (typeof value !== 'string') return fallback
  const s = value.trim()
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(s) ? s : fallback
}

/**
 * 把任意输入合并进 current，返回一份干净的配置。
 * @param {Record<string, unknown>} input 不可信输入
 * @param {Record<string, any>} current 当前已保存配置
 * @returns {Record<string, any>} 净化后的完整配置
 */
export function sanitizeConfig(input, current = DEFAULT_CONFIG) {
  const src = input && typeof input === 'object' ? input : {}
  const base = { ...DEFAULT_CONFIG, ...(current || {}) }
  const next = { ...base }

  next.v = CONFIG_VERSION
  next.enabled = pickBool(src.enabled, base.enabled)
  next.collapsed = pickBool(src.collapsed, base.collapsed)
  next.voice = pickBool(src.voice, base.voice)
  next.quiet = pickBool(src.quiet, base.quiet)
  next.logEnabled = pickBool(src.logEnabled, base.logEnabled)
  next.musicEnabled = pickBool(src.musicEnabled, base.musicEnabled)
  next.scale = pickNumber(src.scale, base.scale, NUMBER_BOUNDS.scale)
  next.opacity = pickNumber(src.opacity, base.opacity, NUMBER_BOUNDS.opacity)
  next.x = pickCoord(src.x, base.x)
  next.y = pickCoord(src.y, base.y)
  next.lang = pickLang(src.lang, base.lang)
  next.backendBase = pickString(src.backendBase, base.backendBase, 512)
  next.gateBridgeBase = pickString(src.gateBridgeBase, base.gateBridgeBase, 512)
  next.gatePollIntervalMs = pickNumber(
    src.gatePollIntervalMs,
    base.gatePollIntervalMs,
    GATE_POLL_BOUNDS,
  )
  next.backendToken = pickString(src.backendToken, base.backendToken, 4096)

  // 后端基址只接受 http(s)，避免 javascript:/file: 之类被塞进前端
  if (next.backendBase && !/^https?:\/\//i.test(next.backendBase)) next.backendBase = ''
  // 同样的形状校验：bridge 只可能是本地 HTTP 服务
  if (next.gateBridgeBase && !/^https?:\/\//i.test(next.gateBridgeBase)) next.gateBridgeBase = ''

  return next
}

/**
 * 读取配置。文件不存在、损坏、拒绝访问一律回默认值，绝不抛错
 * —— 插件不能因为一个坏 JSON 让宿主启动失败。
 * @returns {Record<string, any>} 配置
 */
export function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
    return sanitizeConfig(parsed, DEFAULT_CONFIG)
  } catch {
    return sanitizeConfig({}, DEFAULT_CONFIG)
  }
}

/**
 * 写配置。先写临时文件再改名，避免写一半被中断留下坏 JSON。
 * @param {Record<string, any>} config 已净化的配置
 * @returns {{ok: boolean, error?: string}} 结果
 */
export function writeConfig(config) {
  const body = JSON.stringify(sanitizeConfig(config, config), null, 2)
  const temp = `${CONFIG_PATH}.${process.pid}.tmp`
  try {
    fs.mkdirSync(DSH_HOME, { recursive: true })
    fs.writeFileSync(temp, body, 'utf8')
    fs.renameSync(temp, CONFIG_PATH)
    return { ok: true }
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // 清理失败无所谓，下一次会覆盖
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 供浏览器读取的配置投影：令牌只回「有没有配」，绝不回明文。
 * @param {Record<string, any>} config 配置
 * @returns {Record<string, any>} 可下发的配置
 */
export function publicConfig(config) {
  const { backendToken, ...rest } = config
  return { ...rest, backendTokenConfigured: Boolean(backendToken) }
}
