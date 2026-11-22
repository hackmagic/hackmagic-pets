/**
 * 插件客户端产物的离线验证。
 *
 * 为什么需要它：插件的真正运行环境是 DSH 宿主，而宿主 GUI 正在被使用，
 * 重启它会打断用户当前会话。所以我们在一个**桩宿主**里加载产物并断言契约：
 *   1. 产物是 ModuleLoader 形状，能被 `window.__ModuleLoader__.load` 接住；
 *   2. factory 返回的模块导出 `apply` / `inject`，inject 含 'slots'；
 *   3. `require` 只被用于宿主模块表里的包（react 系列），three/zustand/i18next 必须已内联；
 *   4. apply(ctx) 能注册 settings.plugin.item slot，并挂出浮窗容器；
 *   5. 容器里确实渲染出了宠物窗口（jsdom 无 WebGL 时应走可读的降级提示，
 *      而不是抛异常白屏）。
 *
 * 用法：node plugin/test/verify-plugin-client.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const CLIENT_ROOT = path.resolve(PLUGIN_ROOT, '..', 'client')
const BUNDLE = path.join(PLUGIN_ROOT, 'lib', 'client.js')

// jsdom / react 都只装在 client/node_modules 下；插件包本身不带依赖。
const require = createRequire(path.join(CLIENT_ROOT, 'package.json'))
const { JSDOM } = require('jsdom')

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

/** DSH 注入浏览器页的模块表（来自 app.asar 勘察，完整名单）。 */
const HOST_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

async function main() {
  console.log('== dsh-hackmagic-pets 客户端产物离线验证 ==')

  if (!fs.existsSync(BUNDLE)) {
    console.log(`  FAIL  产物不存在：${BUNDLE}`)
    console.log('        先跑：cd client && npm run build:plugin')
    process.exit(1)
  }

  const source = fs.readFileSync(BUNDLE, 'utf8')

  // ---- 1. ModuleLoader 形状 ----
  console.log('\n[1] ModuleLoader 形状')
  check(
    source.includes('window.__ModuleLoader__.load({'),
    '产物包含 window.__ModuleLoader__.load({',
  )
  check(source.includes('id: "dsh-hackmagic-pets"'), '声明了 id: dsh-hackmagic-pets')
  check(
    /factory:\s*\(\s*require\w*\s*\)\s*=>\s*\{/.test(source),
    'factory 形如 (require) => {...}',
  )
  check(
    /return\s+module\w*\.exports;/.test(source),
    'factory 内以 return module.exports 交回模块',
  )
  check(
    source.trimEnd().endsWith('});'),
    '产物以 }); 收尾（load({...}) 闭合）',
  )

  // ---- 2. external 白名单 ----
  console.log('\n[2] external 白名单')
  const required = [...source.matchAll(/require\w*\("([^"]+)"\)/g)].map((m) => m[1])
  const unique = [...new Set(required)].sort()
  check(
    unique.every((name) => HOST_MODULES.includes(name)),
    `只 require 宿主模块表里的包（实际：${unique.join(', ') || '无'}）`,
  )
  check(unique.includes('react/jsx-runtime'), 'react/jsx-runtime 走宿主（未打进 bundle）')
  check(!unique.includes('three'), 'three 已内联进 bundle（宿主不提供）')
  check(!unique.includes('zustand'), 'zustand 已内联进 bundle（宿主不提供）')
  check(!unique.includes('i18next'), 'i18next 已内联进 bundle（宿主不提供）')

  // ---- 3. 在 jsdom 里加载产物 ----
  console.log('\n[3] 桩宿主加载')
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1:3023/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  })

  // react-dom 是从 Node 侧 require 的，它内部引用的是宿主全局的 window/document，
  // 这里把 jsdom 的窗口挂到 globalThis 上，否则 React 调度时找不到 window。
  // navigator 在 Node 24 上是只读 getter，只能 defineProperty 覆盖。
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
    writable: true,
  })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = false

  let captured = null
  dom.window.__ModuleLoader__ = {
    load(spec) {
      captured = spec
    },
  }

  dom.window.eval(source)
  check(captured !== null, 'ModuleLoader.load 被调用并接住了产物')
  if (!captured) {
    process.exit(1)
  }
  check(captured.id === 'dsh-hackmagic-pets', '捕获到的 id 正确')
  check(typeof captured.factory === 'function', 'factory 是函数')

  /** 桩宿主 require：只放行模块表里的包，其余一律抛（等于宿主行为）。 */
  const hostRequire = (name) => {
    if (!HOST_MODULES.includes(name)) {
      throw new Error(`module not provided by host: ${name}`)
    }
    return require(name)
  }

  const moduleExports = captured.factory(hostRequire)
  check(typeof moduleExports.apply === 'function', '导出 apply(ctx)')
  check(Array.isArray(moduleExports.inject), '导出 inject 数组')
  check(moduleExports.inject.includes('slots'), "inject 含 'slots'")
  check(moduleExports.inject.includes('locale'), "inject 含 'locale'")

  // ---- 4. apply(ctx) 的行为 ----
  console.log('\n[4] apply(ctx) 注册与挂载')
  const registered = []
  const localeDicts = {}
  let localeListener = null
  const ctx = {
    effect(fn) {
      // 宿主 effect 会在当前作用域内执行 fn，并返回其清理函数
      return fn()
    },
    locale: {
      register(ns, dicts) {
        localeDicts[ns] = dicts
      },
      bind(ns) {
        const dicts = localeDicts[ns] ?? {}
        return (key, params) => {
          const text = dicts.zh?.[key] ?? dicts.en?.[key] ?? key
          if (!params) return text
          return text.replace(/\{(\w+)\}/g, (m, name) =>
            name in params ? String(params[name]) : m,
          )
        }
      },
      subscribe(fn) {
        localeListener = fn
        return () => {
          localeListener = null
        }
      },
      getSnapshot() {
        return { active: 'zh', revision: 0 }
      },
    },
    slots: {
      inject(name, fn) {
        // 宿主在 slot 就绪时调用回调，回调的返回值即注册结果
        return fn()
      },
      register(descriptor, component) {
        registered.push({ descriptor, component })
        return { dispose() {} }
      },
    },
  }

  moduleExports.apply(ctx)

  // ---- 4b. 语言服务对接 ----
  console.log('\n[4b] DSH 语言服务对接')
  check(
    Object.prototype.hasOwnProperty.call(localeDicts, 'dsh-hackmagic-pets'),
    '插件文案注册进了 DSH locale 命名空间 dsh-hackmagic-pets',
  )
  const dict = localeDicts['dsh-hackmagic-pets'] ?? {}
  check(Boolean(dict.zh) && Boolean(dict.en), '字典同时提供 zh 与 en（宿主要求 en 回退）')
  check(
    Object.keys(dict.zh ?? {}).length === Object.keys(dict.en ?? {}).length,
    'zh/en 词条数一致',
  )
  check(
    typeof localeListener === 'function',
    '已订阅 locale 变化（DSH 切语言时界面会刷新）',
  )

  const settingsEntry = registered.find((entry) => entry.descriptor.name === 'settings.plugin.item')
  check(settingsEntry !== undefined, '注册了 settings.plugin.item slot')
  check(
    settingsEntry?.descriptor.key === 'dsh-hackmagic-pets',
    'slot 的 key 是 dsh-hackmagic-pets（决定它在设置页的归属）',
  )
  check(
    typeof settingsEntry?.component === 'function',
    'slot 组件是 React 组件（可渲染）',
  )

  const container = dom.window.document.getElementById('dsh-hackmagic-pets-root')
  check(container !== null, '浮窗容器已挂到 body')
  const styleEl = dom.window.document.getElementById('dsh-hackmagic-pets-style')
  check(styleEl !== null, '作用域样式已注入 head')
  check(
    (styleEl?.textContent ?? '').includes('.hmp-root'),
    '样式表含 .hmp-root 作用域前缀',
  )
  check(
    !/(^|[};])\s*(body|html|\*)\s*\{/.test(styleEl?.textContent ?? ''),
    '样式表没有裸 body/html/* 全局选择器',
  )

  // ---- 5. 实际渲染（jsdom 无 WebGL → 应降级为可读提示而非崩溃）----
  console.log('\n[5] 渲染降级')
  await new Promise((resolve) => setTimeout(resolve, 300))
  const root = container ?? dom.window.document.body
  const rendered = root.innerHTML
  check(rendered.length > 0, '容器里渲染出了内容')
  check(
    rendered.includes('hmp-root') || rendered.includes('hmp-error'),
    '渲染出宠物窗口或 WebGL 降级提示',
  )

  console.log(`\n结果：${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
  dom.window.close()
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('验证脚本异常：', error)
  process.exit(1)
})
