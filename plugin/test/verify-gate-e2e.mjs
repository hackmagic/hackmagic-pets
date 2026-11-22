/**
 * AgentGate 端到端联调验证。
 *
 * 与其他两个 verify-*.mjs 的分工：
 *   - verify-plugin-host.mjs 用**假 bridge** 测宿主代理的形状与安全边界
 *   - 这个脚本用**真 AgentGate bridge** 测协议真的对得上
 *
 * 假 bridge 只能证明「我们和自己设想的一致」；只有真引擎能证明
 * 「我们的假设和上游实现一致」—— 比如 signal 的字段名、respond 的
 * 路径、动作白名单，任何一处对不上都会在真实集成里炸掉。
 *
 * 前置：另起一个终端跑
 *   cd AgentGate && node dist/cli.js pet --policy packs/deep-work --port 3778
 *
 * 用法：node plugin/test/verify-gate-e2e.mjs [bridgeUrl]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const BRIDGE = process.argv[2] ?? 'http://127.0.0.1:3778'

let failures = 0

function check(condition, message) {
  if (condition) {
    console.log(`  PASS  ${message}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${message}`)
  }
}

/**
 * 直接调用 bridge（模拟「事件产生方」）。
 * @param {string} method HTTP 方法
 * @param {string} route 路径
 * @param {unknown} [body] 请求体
 * @returns {Promise<{status: number, body: any}>} 响应
 */
async function callBridge(method, route, body, now) {
  const response = await fetch(new URL(route, BRIDGE), {
    method,
    headers: {
      accept: 'application/json',
      // X-Agent-Gate-Now 同时决定求值时刻、限流窗口与过期判定，
      // 因此回放历史事件是可复现的 —— 不用它就只能靠运气撞上时间窗口
      ...(now === undefined ? {} : { 'x-agent-gate-now': now }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = text.trim() === '' ? {} : JSON.parse(text)
  } catch {
    parsed = { raw: text }
  }
  return { status: response.status, body: parsed }
}

async function main() {
  console.log('== AgentGate 端到端联调 ==')
  console.log(`bridge: ${BRIDGE}`)

  // ---- 0. bridge 可达 ----
  console.log('\n[0] bridge 可达性')
  let health
  try {
    health = await callBridge('GET', '/healthz')
  } catch (error) {
    console.log(`  FAIL  连不上 bridge：${error instanceof Error ? error.message : error}`)
    console.log('\n请先启动：')
    console.log('  cd AgentGate && node dist/cli.js pet --policy packs/deep-work --port 3778')
    process.exit(1)
  }
  check(health.status === 200, `GET /healthz → 200（实际 ${health.status}）`)
  check(typeof health.body.engine_version === 'string', '返回 engine_version')
  check(health.body.policy_count > 0, `已加载策略（${health.body.policy_count} 条）`)

  // ---- 1. 触发一条 require_approval 信号 ----
  console.log('\n[1] 触发信号（focus_block_started）')
  // 时钟必须落在策略的「工作日 09:00-12:00（Asia/Shanghai）」窗口内，
  // 所以用 02:00Z = 10:00 CST。
  //
  // 但**不能固定一个日期**：同一策略在 escalation.after_minutes（10 分钟）
  // 窗口内最多呈现一次，两次运行会用同一个 dated 时刻，第二次就因节流
  // 拿不到信号（这是上一次真正踩到的坑）。按毫秒数错开：
  // 每次运行取不同的工作日，物理时间上互不重叠。
  const runIndex = Math.floor(Date.now() / 1000) % 20
  const day = String(3 + runIndex).padStart(2, '0') // 2026-11-03..22，均为工作日
  const now = `2026-11-${day}T02:00:00Z`
  const event = {
    type: 'focus_block_started',
    timestamp: now,
    source: 'manual',
    context: { app: 'Code', project: 'hackmagic-pets', language: 'typescript' },
    duration_seconds: 2400,
  }
  const evaluated = await callBridge('POST', '/v1/events', { event }, now)
  check(evaluated.status === 200, `POST /v1/events → 200（实际 ${evaluated.status}）`)
  console.log(`        decision=${evaluated.body?.decision} matched=${evaluated.body?.matched_policy_id}`)

  // ---- 2. 拉待处理信号（我们的插件就是走这条）----
  console.log('\n[2] 拉取待处理信号')
  const pending = await callBridge('GET', '/v1/signals/pending', undefined, now)
  check(pending.status === 200, `GET /v1/signals/pending → 200（实际 ${pending.status}）`)

  const signals = Array.isArray(pending.body?.signals) ? pending.body.signals : []
  if (signals.length === 0) {
    // 已经用时钟覆盖把事件放进策略窗口，还是没信号说明真的对不上
    check(false, '触发事件后应有待处理信号（策略窗口已用固定时钟覆盖）')
    console.log(`\n结果：${failures} 项失败`)
    process.exit(1)
  }

  const signal = signals[0]
  // ---- 3. 契约字段核对：这是这个脚本存在的意义 ----
  console.log('\n[3] 契约字段核对')
  check(typeof signal.id === 'string' && signal.id !== '', 'signal.id 是非空字符串')
  check(typeof signal.policy_id === 'string', 'signal.policy_id 存在')
  check(
    ['suggest', 'require_approval', 'suppress'].includes(signal.decision),
    `decision 在契约枚举内（实际 ${signal.decision}）`,
  )

  const presentation = signal.presentation ?? {}
  check(typeof presentation.bubble_text === 'string', 'presentation.bubble_text 是字符串')
  check(
    Array.from(presentation.bubble_text ?? '').length <= 30,
    `bubble_text ≤30 码点（实际 ${Array.from(presentation.bubble_text ?? '').length}）`,
  )
  check(
    ['idle_shift', 'stretch', 'alert', 'thinking'].includes(presentation.animation_hint),
    `animation_hint 在契约枚举内（实际 ${presentation.animation_hint}）`,
  )

  const actions = Array.isArray(presentation.actions) ? presentation.actions : []
  check(actions.length > 0, '带了动作按钮')
  const actionIds = actions.map((a) => a.action_id)
  check(
    actionIds.every((id) => ['approve', 'dismiss', 'mute_1h'].includes(id)),
    `动作 id 都在白名单内（${actionIds.join(', ')}）`,
  )

  // 契约硬约束：require_approval 必须能拒绝
  if (signal.decision === 'require_approval') {
    check(
      actionIds.some((id) => id !== 'approve'),
      'require_approval 至少有一个非 approve 动作（必须能拒绝）',
    )
  }

  // ---- 4. 回应信号 ----
  console.log('\n[4] 回应信号')
  const chosen = actions.find((a) => a.action_id === 'dismiss') ?? actions[actions.length - 1]
  const responded = await callBridge('POST', `/v1/signals/${encodeURIComponent(signal.id)}/respond`, {
    action_id: chosen.action_id,
    responded_at: now,
  }, now)
  check(responded.status === 200, `POST respond → 200（实际 ${responded.status}）`)
  check(responded.body?.signal_id === signal.id, '回执带回正确的 signal_id')
  check(responded.body?.action_id === chosen.action_id, '回执带回正确的 action_id')

  // ---- 5. 回应后信号应从待处理列表消失 ----
  console.log('\n[5] 回应后不再重复下发')
  const after = await callBridge('GET', '/v1/signals/pending', undefined, now)
  const stillPending = (after.body?.signals ?? []).some((s) => s.id === signal.id)
  check(!stillPending, '已回应的信号不再出现在待处理列表')

  // ---- 6. 引擎拒绝瞎编的动作 ----
  console.log('\n[6] 引擎侧动作校验')
  const fabricated = await callBridge('POST', `/v1/signals/${encodeURIComponent(signal.id)}/respond`, {
    action_id: 'delete_everything',
    responded_at: now,
  }, now)
  check(
    fabricated.status === 400 || fabricated.status === 404,
    `自造动作被引擎拒绝（实际 ${fabricated.status}）`,
  )

  console.log(`\n结果：${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('联调脚本异常：', error)
  process.exit(1)
})
