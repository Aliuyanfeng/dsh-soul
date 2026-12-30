// scripts/verify-client.mjs — 设置页客户端行为回归（离线，无浏览器）
//
// 为什么需要它：`verify-trail` / `verify-nav-icon` 覆盖的是**渲染层**（DOM 里的 SVG），
// 而设置页的**交互行为**一直只有「源文本契约」——即断言客户端源码里出现了某段写法。
// 那种断言证明不了「运行时真的走了那条分支」：把 `if (!payload)` 改成常量、或让
// `resetConfig` 永不返回 undefined，源码看起来依然正确。
//
// 这里把**真实的 `client/index.mjs`** 原样载入（不复制、不裁剪），在纯 Node 里：
//   1. 用一小撮 React 垫片实现 hooks（useState / useEffect / useRef）与 jsx-runtime；
//   2. 用假 window / document / fetch / 定时器接管外部世界；
//   3. 跑真实的 `apply(ctx)`，拿到真实的 `soulController` 与设置页组件；
//   4. 像用户一样**点按钮**，断言**用户实际会看到的提示文案**。
//
// 覆盖的行为全部是 0.7.1 修过、而此前没有任何行为回归守着的那几处：
//   - 两类问题分开上报：`configError`（配置读不出来）/ `deliveryWarning`（送不到会话）
//   - 重置失败**不得**被报成成功（配置损坏时那唯一一条自救路径）
//   - 重置成功且丢弃过损坏文件时要告知「已备份」
//   - 保存失败**不得**误报成「配置无变化」
//
// 零依赖，直接 `node scripts/verify-client.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as drainTick } from 'node:timers'
import { assertCount } from './lib/skip-report.mjs'
import { findHookOrderViolations } from './lib/hook-order.mjs'

// 基线运行应跑出的断言数。本脚本没有环境相关跳过（客户端源码与 Node 都在），
// 所以链里的 `--strict` 对它无额外语义；数字由下面的 assertCount 守住。
const EXPECTED_ASSERTIONS = 149

// 内置的界面语言词典（按书写顺序）。这是加语言时唯一需要手改的清单：
// 少写一门，C134 就不会检查它；多写一门而没有对应词典，C134 会直接报「找不到词典」。
const EXPECTED_DICT_LOCALES = ['zh', 'en', 'ru', 'ja', 'es', 'fr', 'de', 'pt']

const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

// ==================== 一、React 垫片 ====================
//
// 只实现客户端真正用到的那几个 hook（`React.useState` × 25 / `useEffect` × 9 /
// `useRef` × 6，无 useCallback / useMemo / useSyncExternalStore）。hook 按「组件在
// 渲染树里的路径」分帧、按调用顺序取槽 —— 与 React 的规则一致。渲染是同步的：状态
// 变化只置脏标记，由 settle() 收敛。

const Fragment = Symbol('Fragment')

function createRuntime() {
  const frames = new Map() // 路径 -> { key, values: [], deps: [], cursor }
  const cleanups = new Map() // `${frame.key}#${slot}` -> 清理函数
  let frameStack = []
  let queue = []
  let dirty = false

  const frameOf = () => {
    const frame = frameStack[frameStack.length - 1]
    if (!frame) throw new Error('hook 在组件外被调用')
    return frame
  }

  const React = {
    Fragment,
    useState(initial) {
      const frame = frameOf()
      const slot = frame.cursor++
      if (!(slot in frame.values)) {
        frame.values[slot] = typeof initial === 'function' ? initial() : initial
      }
      const set = (next) => {
        const current = frame.values[slot]
        const value = typeof next === 'function' ? next(current) : next
        if (Object.is(value, current)) return
        frame.values[slot] = value
        dirty = true
      }
      return [frame.values[slot], set]
    },
    useEffect(fn, deps) {
      const frame = frameOf()
      const slot = frame.cursor++
      const prev = frame.deps[slot]
      const same = prev !== undefined && deps !== undefined &&
        prev.length === deps.length && deps.every((d, i) => Object.is(d, prev[i]))
      if (same) return
      frame.deps[slot] = deps
      queue.push({ frame, slot, fn })
    },
    useRef(initial) {
      const frame = frameOf()
      const slot = frame.cursor++
      if (!(slot in frame.values)) frame.values[slot] = { current: initial }
      return frame.values[slot]
    }
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })

  function renderChildren(children, path) {
    if (children === undefined || children === null || typeof children === 'boolean') return []
    if (Array.isArray(children)) return children.flatMap((c, i) => renderChildren(c, `${path},${i}`))
    if (typeof children === 'string' || typeof children === 'number') {
      return [{ type: '#text', text: String(children) }]
    }
    const node = render(children, path)
    return node ? [node] : []
  }

  function render(node, path) {
    if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node) }
    if (!node || typeof node !== 'object') return null
    const { type, props } = node
    if (type === Fragment) return { type: '#fragment', children: renderChildren(props.children, `${path}#`) }
    if (typeof type === 'function') {
      const frame = frames.get(path) || { key: path, values: [], deps: [], cursor: 0 }
      frames.set(path, frame)
      frame.cursor = 0
      frameStack.push(frame)
      let out
      try {
        out = type(props)
      } finally {
        frameStack.pop()
      }
      return render(out, `${path}/`)
    }
    // 宿主元素（原生标签，或 ui 垫片里的标记类型）：props 原样保留 —— 断言要读它们
    return { type, props, children: renderChildren(props.children, `${path}>`) }
  }

  const drain = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  }

  return {
    React,
    jsx,
    Fragment,
    /**
     * 卸载：执行所有已注册 effect 的清理函数。
     *
     * 为什么需要：垫片原先只在**依赖变化**时跑清理（见 settle 里的 previous()），
     * 组件卸载时从不执行 —— 于是「卸载时必须复位某状态」这类契约在测试台里根本
     * 无法触发（判断力验证实测：变异「卸载不复位 paused」漏网，底栏会永久停摆）。
     * 这不是产品缺陷而是测试台能力缺口，故补在这里。
     */
    unmount() {
      for (const fn of cleanups.values()) if (typeof fn === 'function') fn()
      cleanups.clear()
      // ⚠️ 必须**同时清掉 frames**：它是按渲染路径缓存的 hook 状态（useState 的当前值、
      // 已跑过的 deps）。只跑 cleanup 而不清 frames，下一次 render 会复用旧的
      // values/deps —— 于是「重新挂载」实际是「接着上次的状态继续」，effect 因为
      // deps 未变而不再执行。判断力对照实测：不清 frames 时，换掉路由后重进页面
      // 仍然显示上一次成功的数据，看起来像"组件没重新加载"。
      frames.clear()
      frameStack = []
      dirty = false
      queue = []
    },
    /**
     * 渲染 + 跑 effect，直到**状态与异步副作用都稳定**，并返回稳定后的那棵树。
     *
     * 踩过的坑：上一版在 `if (!dirty) return tree` 时返回的是**倒数第二轮**渲染的树 ——
     * 而「最后一轮」什么都没做（dirty 仍为 false，是上一轮的 false 摆在那）。于是
     * 由 `await` 触发的 setState（例如点「绑定」后 handleBind 里 resolve 的那次）
     * 虽然被记进了 frame，却**永远没有出现在返回的树里**：断言看到的是旧画面。
     */
    async settle(root) {
      let tree = null
      for (let pass = 0; pass < 40; pass++) {
        dirty = false
        queue = []
        tree = render(root, 'root')
        const effects = queue
        for (const { frame, slot, fn } of effects) {
          const key = `${frame.key}#${slot}`
          const previous = cleanups.get(key)
          if (typeof previous === 'function') previous()
          const returned = fn()
          cleanups.set(key, typeof returned === 'function' ? returned : null)
        }
        await drain()
        if (!dirty) {
          // 本帧的 effect 都已执行完。若这一帧**一个 effect 都没跑**，它就是最终画面
          // （上一轮的 tree 与它等价）；否则这一帧仍是「状态刚被 effect 改写、尚未重画」
          // 的中间态，必须再渲一轮才把新状态画出来。
          return effects.length === 0 ? tree : render(root, 'root')
        }
      }
      throw new Error('渲染未收敛（40 轮仍在变化）—— hook 依赖或 effect 里可能有自激循环')
    }
  }
}

// ==================== 二、遍历渲染树 ====================

function walk(node, visit) {
  if (!node) return
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

function textOf(node) {
  if (!node) return ''
  if (node.type === '#text') return node.text
  return (node.children || []).map(textOf).join('')
}

function findAll(tree, predicate) {
  const hits = []
  walk(tree, (node) => {
    if (predicate(node)) hits.push(node)
  })
  return hits
}

/**
 * 取一个「下拉」的读/写视图。
 *
 * 0.13.0 起下拉是**自绘**的：`button.soul-select-trigger` + 宿主 `Menu`（弹层由宿主
 * 渲染，样式才与设置页其余部分统一）。只有「宿主没导出 Menu」的降级路径还留原生
 * `<select>`。断言层不该绑死其中一种，所以统一经这个 helper 访问：
 *   · value   —— 当前值（自绘从 `Menu.selectedId` 读，原生从 `select.value` 读）
 *   · options —— `[{ value, label }]`（自绘从 `Menu.items` 读，原生从 `<option>` 读）
 *   · choose  —— 选中某一项（等价于用户在弹层里点了它 / 原生触发 change）
 * 找不到返回 null，调用方据此断言「前置条件成立」。
 */
function soulSelect(tree, id) {
  const menu = findAll(tree, (node) => node.type === 'ui-menu'
    && node.props
    && node.props.anchor
    && node.props.anchor.props
    && node.props.anchor.props.id === id)[0]
  if (menu) {
    return {
      kind: 'menu',
      node: menu,
      value: menu.props.selectedId,
      options: (menu.props.items || []).map((item) => ({ value: item.id, label: item.label })),
      choose: async (next) => { menu.props.onSelect(next) }
    }
  }
  const native = findAll(tree, (node) => node.type === 'select' && node.props && node.props.id === id)[0]
  if (!native) return null
  return {
    kind: 'native',
    node: native,
    value: native.props.value,
    options: findAll(native, (node) => node.type === 'option')
      .map((option) => ({ value: option.props.value, label: option.props.children })),
    choose: async (next) => { await native.props.onChange({ target: { value: next } }) }
  }
}

/**
 * 按**类名 token 精确匹配**取元素。
 *
 * 不要用 `className.includes('soul-persona-card')` 这种子串匹配：它同时命中
 * `soul-persona-card-head`、`soul-persona-card-pos` —— 实测导致「2 张卡片」被数成
 * 6 个节点（每个卡片还带着两个同前缀的子元素），断言报出误导性的「渲染了 6 张」。
 */
function findAllByClass(tree, cls) {
  return findAll(tree, (n) => {
    const c = n.props?.className
    return typeof c === 'string' && c.split(/\s+/).includes(cls)
  })
}

// ==================== 三、沙箱：假 window / document / 定时器 / fetch ====================

const realTimers = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval
}
let timerQueue = []
let fetchCalls = []
// 哪些人设的插画应当加载失败（用例按需填充，验证「取图失败 -> 回退面具」）
let artFailures = new Set()

const installFakeTimers = () => {
  // 客户端有三处定时器，全部与断言直接相关，必须接管：
  //   - toast 的 2s 自动消失（绝不能在断言之前触发）；
  //   - 「关于你」分组的 2s 轮询刷新（真实 setInterval 会让事件循环永不空 —— 脚本
  //     跑完最后一行却不退出，看起来像挂住）；
  //   - 提示词预览的 400ms 防抖。
  // 接管后由用例决定何时推进，测试才是确定性的、也才跑得完。
  globalThis.setTimeout = (fn, delay) => {
    const handle = { fn, delay: delay || 0, repeat: false }
    timerQueue.push(handle)
    return handle
  }
  globalThis.setInterval = (fn, delay) => {
    const handle = { fn, delay: delay || 0, repeat: true }
    timerQueue.push(handle)
    return handle
  }
  const drop = (handle) => {
    if (handle) timerQueue = timerQueue.filter((t) => t !== handle)
  }
  globalThis.clearTimeout = drop
  globalThis.clearInterval = drop
}
const restoreTimers = () => {
  globalThis.setTimeout = realTimers.setTimeout
  globalThis.clearTimeout = realTimers.clearTimeout
  globalThis.setInterval = realTimers.setInterval
  globalThis.clearInterval = realTimers.clearInterval
}

const interpolate = (text, params) =>
  String(text).replace(/\{(\w+)\}/g, (all, key) => (params && key in params ? String(params[key]) : all))

/** 载入真实客户端 bundle 并装配插件（返回真实 controller 与设置页组件）。 */
function loadClient(routes, options = {}) {
  let factory = null
  const domNode = () => ({
    style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {} },
    dataset: {},
    setAttribute() {},
    removeAttribute() {},
    appendChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    children: []
  })
  const windowStub = {
    __ModuleLoader__: { load: (m) => { factory = m.factory } },
    addEventListener: (type) => { captured.events.window.push(type) },
    removeEventListener() {},
    location: { origin: 'http://dsh.test' }
  }
  const documentStub = {
    visibilityState: 'visible',
    body: domNode(),
    head: domNode(),
    addEventListener: (type) => { captured.events.document.push(type) },
    removeEventListener() {},
    // 插件在装配时会把样式表插到 head（用 querySelector 判重），导航图标那一层还会
    // 挂 MutationObserver —— 这里只需让这些调用成立；本脚本断言的是行为，不是 DOM。
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => domNode(),
    createElementNS: () => domNode()
  }

  globalThis.window = windowStub
  globalThis.document = documentStub
  globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  globalThis.requestAnimationFrame = (fn) => drainTick(() => fn(0))
  globalThis.cancelAnimationFrame = () => {}
  globalThis.getComputedStyle = () => ({ position: 'absolute', getPropertyValue: () => '' })
  // objectURL 桩：真实浏览器把 Blob 变成可给 <img> 的 URL；这里给一个可识别前缀，
  // 断言就能区分「已转成 objectURL」与「直接用了路由 URL」（后者在桌面版会 401）。
  let objectUrlSeq = 0
  globalThis.URL.createObjectURL = (blob) => {
    objectUrlSeq += 1
    return `blob:mock/${objectUrlSeq}-${blob && blob.size !== undefined ? blob.size : 0}`
  }
  globalThis.URL.revokeObjectURL = () => {}
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const method = (init.method || 'GET').toUpperCase()
    // 记 pathname + search：总览的两阶段加载靠 `?titles=1` 区分，
    // 只记 pathname 的话这个区分在测试里根本不可见。
    const call = {
      path: url.pathname,
      search: url.search,
      full: url.pathname + url.search,
      method,
      body: init.body ? JSON.parse(init.body) : null
    }
    fetchCalls.push(call)

    // 人设插画走 prefix 路由（路径里带人设名），不在精确 routes 表里。
    // 宿主真实环境返回二进制图片；这里给一个可识别的假 Blob ——
    // 断言要能验证「确实经 fetch 取了图、并转成了 objectURL」，
    // 而不是只看到 <img>（<img src> 直连在桌面版必然 401，见 verify-config）。
    if (url.pathname.startsWith('/api/soul/persona-art/')) {
      const artName = decodeURIComponent(url.pathname.slice('/api/soul/persona-art/'.length))
      if (artFailures.has(artName)) {
        return { ok: false, status: 401, json: async () => ({ ok: false, error: 'unauthorized' }) }
      }
      return {
        ok: true,
        status: 200,
        blob: async () => ({ size: 2048, type: 'image/webp', name: artName })
      }
    }

    const handler = routes[url.pathname]
    const body = handler ? handler(call) : { ok: false, error: `no route: ${url.pathname}` }
    if (body === false) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'boom' }) }
    return { ok: true, status: 200, json: async () => body }
  }

  installFakeTimers()

  const runtime = createRuntime()
  const requireStub = (spec) => {
    if (spec === 'react') return runtime.React
    if (spec === 'react/jsx-runtime') return { jsx: runtime.jsx, jsxs: runtime.jsx, Fragment }
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') {
      // ui.Button / ui.Toast 单独换成宿主元素标记：这样它们连同 onClick / text /
      // tone / holdMs / onDone 原样留在渲染树里，断言就能像用户一样
      // 「找到那个按钮并点它」、「读出提示条的文案与色调」，而不是去猜某个闭包。
      // IconAgentPresetOutlineRegular：宿主 primitives 里的「智能体预设」图标，
      // header 人设标签用它（与邻居「创造模式」标签同一套图标语言）。
      // 桩里给一个可识别的元素标记，断言就能验证「图标确实渲染了」。
      return {
        Button: 'ui-button',
        Toast: 'ui-toast',
        // 气泡：行尾徽标用宿主 Tooltip（与「置顶/归档」同一套黑色气泡），
        // 断言要能读到它的 label / side / delayMs。
        Tooltip: 'ui-tooltip',
        // 开关：设置页 SoulSwitch 优先用它（与「设置 → 通用设置 → 显示代码工作视图」
        // 同一个宿主组件）。桩成可识别元素，断言才能验证「真的用了宿主组件」，
        // 而不是只验证「降级路径的原生 checkbox 还在」。
        Switch: 'ui-switch',
        IconAgentPresetOutlineRegular: 'ui-icon-persona',
        // 自绘下拉：弹层用宿主的 Menu（与设置页其余下拉同一套卡片）。
        // 桩成可识别元素标记，断言才能验证「真的用了宿主组件」而不是降级成原生 select。
        Menu: 'ui-menu',
        IconChevronDownOutlineRegular: 'ui-icon-chevron-down'
      }
      // 白名单校验：访问未声明的名字一律返回 undefined（与真实宿主一致），
      // 宿主真实存在的图标名白名单。
      //
      // 作用：让「用了宿主没有的图标名」在测试期就以友好错误暴露，
      // 而不是等浏览器里拿到 undefined ⇒ React error #130 把整个区块崩掉。
      //
      // ⚠️ 之前这段代码引用了 ICON_WHITELIST 却**从未定义过它**，
      //   只在访问未定义属性时才会触发 ⇒ ReferenceError（比它想报的错还难懂）。
      //   因为平时只访问 shimmed 里已有的属性，这个坑一直没显形。
      //   新增宿主图标时补进这个集合。
      const ICON_WHITELIST = new Set(['IconAgentPresetOutlineRegular', 'IconChevronDownOutlineRegular'])

      // 并大声报错 —— 让「用了宿主没有的图标名」在测试期就暴露，
      // 而不是等它在浏览器里把整个区块崩掉。
      return new Proxy(shimmed, {
        get(target, prop) {
          if (typeof prop !== 'string') return target[prop]
          if (prop in target) return target[prop]
          if (ICON_WHITELIST.has(prop)) return 'ui-' + prop
          throw new Error(
            'ui.' + prop + ' 不在宿主模块表里（真实运行时会拿到 undefined ⇒ React error #130）。' +
            '可用图标见 ICON_WHITELIST 或宿主 bundle 的 TU 定义。'
          )
        }
      })
    }
    throw new Error(`未预料的 require：${spec}`)
  }
  // eslint-disable-next-line no-new-func -- 客户端是宿主加载的 bundle（无 ESM 导入），只能在受控作用域里求值
  new Function('window', source)(windowStub)
  const module = factory(requireStub)

  // events：window/document 上注册过的事件名。用于断言「轮询与页面级监听挂在
  // **装配层**」—— 此前它们全在 SoulSettings 组件内，设置页没挂载时全部失效
  // （底栏人设名因此不刷新）。stub 原本是空实现，这里让它可观测。
  const captured = { provide: {}, sections: [], dicts: null, runtime, events: { window: [], document: [] } }
  // 目录点选服务桩：默认可用，用例可换成 `{ throw: '...' }` 走降级路径。
  // 宿主 UiWorkspaceService.pickDirectory() 返回 string | null，失败时抛普通 Error
  // （capability 被包在 cause 里、客户端读不到）—— 桩必须同形，见 DESIGN §7.5。
  captured.uiWorkspace = {
    pickDirectory: async () => null
  }
  // inject 的语义要跟宿主一致：**同步回调**、回调里的 ctx 就是新 scope。
  // 返回的是一个可 unload 的 fiber；这里只记录已触发次数与卸载函数。
  captured.injected = []
  captured.uiWorkspaceAbsent = options.uiWorkspace === null
  const injectServices = options.injectServices || {}
  let localeSnapshot = { active: options.locale || 'en' }
  const localeListeners = new Set()
  captured.setLocale = (active) => {
    localeSnapshot = { active }
    for (const listener of [...localeListeners]) listener()
  }
  const ctx = {
    provide: (name, value) => { captured.provide[name] = value },
    effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') captured.sections.push({ dispose }) },
    // 动态 inject：只有 uiWorkspace 一个依赖。**不调用**回调 = 服务缺席，
    // 正好用来断言「缺席时插件照常装配、只是点选按钮降级」。
    inject: (deps, cb) => {
      captured.injected.push({ deps, cb })
      const requested = Array.isArray(deps) ? deps : Object.keys(deps || {})
      if (!requested.includes('uiWorkspace')) {
        const provided = requested.filter((name) => Object.prototype.hasOwnProperty.call(injectServices, name))
        if (provided.length > 0) cb(Object.fromEntries(provided.map((name) => [name, injectServices[name]])))
        return
      }
      if (captured.uiWorkspaceAbsent) return
      cb({
        uiWorkspace: captured.uiWorkspace,
        effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') captured.sections.push({ dispose }) }
      })
    },
    locale: {
      getSnapshot: () => localeSnapshot,
      subscribe: (fn) => { localeListeners.add(fn); return () => localeListeners.delete(fn) },
      // 真实宿主把每次 register 的 locale 合并进同一个命名空间；插件现在按语言
      // 分多次注册（zh/en 一对 + ru + ja），所以这里也必须合并而不是覆盖。
      register: (_ns, dicts) => { captured.dicts = { ...(captured.dicts || {}), ...dicts } },
      bind: () => (key, params) => interpolate((captured.dicts?.zh || {})[key] ?? key, params)
    },
    slots: {
      inject: (_name, cb) => cb(),
      // 返回真实语义的注销函数：从 captured.sections 移除自己。
      // 之前只 push 不返回，导致「按配置动态注销」根本测不出来（C58 实测漏检）。
      register: (options, component) => {
        const entry = { options, component }
        captured.sections.push(entry)
        return () => {
          const i = captured.sections.indexOf(entry)
          if (i >= 0) captured.sections.splice(i, 1)
        }
      }
    }
  }
  module.apply(ctx)

  const section = captured.sections.find((s) => s.options && s.options.name === 'settings.section')
  const controller = captured.provide.soulController
  const world = {
    runtime,
    captured,
    section,
    controller,
    routes,
    dicts: captured.dicts,
    apply: module.apply,
    module
  }
  return world
}

// ==================== 四、驱动器 ====================

/**
 * 装配一个干净的客户端实例（含真实的初始 loadConfig）。
 *
 * **桩必须与宿主真实协议同形**：`GET /api/soul/personas` 返回的是
 * `{ personas: <对象 map>, activeName: <名字|null> }`（见 index.mjs:835 personaLibrary），
 * 其中 personas 由 mergePersonas 生成、**恒含 7 个内置人设**（已实测：mergePersonas(null)
 * 也有 7 个键），所以真实环境里「空列表」分支不可达。
 * 此前这个桩写的是 `{ personas: [], activePersona: null }` —— 字段名错（activePersona
 * 而非 activeName）、类型也错（数组而非对象 map），于是人设行与 ★ 标记的渲染在行为层
 * **从未被执行过**：把它改成真实形状，整套 C 系列依然全绿（实测）。这正是「测试替身
 * 与真实协议漂移」的典型：桩喂了一个真实环境不可达的输入，测试永远看不到真问题。
 */
async function boot(configPayload = {}, personaPayload = null, options = {}) {
  fetchCalls = []
  timerQueue = []
  artFailures = new Set()
  const routes = {
    '/api/soul/config': (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG }, ...configPayload }
      : { ok: true, config: { ...CONFIG }, changed: [] }),
    '/api/soul/config/reset': () => ({ ok: true, config: { ...CONFIG }, changed: [], backupPath: null }),
    // 默认形状贴近宿主：对象 map + activeName（不是数组、不是 activePersona）
    '/api/soul/personas': () => (personaPayload || {
      ok: true,
      personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 极简主义者: { style: 'efficient' } },
      activeName: null
    }),
    '/api/soul/prompt': () => ({ ok: true, prompt: 'P', enabled: true }),
    // 总览面板（0.9.0-ap）。默认给空列表：每个用例自己改 world.routes 覆写，
    // 避免「桩喂了一份固定数据、断言只在那一份数据上成立」。
    '/api/soul/overview': () => ({
      ok: true,
      globalPersona: null,
      enabled: true,
      personas: { builtin: [], custom: [] },
      workspaces: [],
      sessions: [],
      indexProblem: null,
      activityScanned: true,
      activityProblem: null
    }),
    // 会话覆盖回收。默认是「扫描完整、无任何条目」——宿主在健康状态下的样子。
    // 危险操作的用例自己覆写这个桩（scanComplete:false、collectable 非空等）。
    //
    // 这个桩原本缺失，后果不只是「用到时才报错」：C84 有一条断言守「不得在挂载时
    // 自动扫描」，而做判断力对照时，把扫描塞进 useEffect 的变体会**真的发请求**，
    // 拿不到路由就抛错 → 整个验证进程崩溃 → C84 根本没跑到。
    // 崩溃看起来像「变异被检测到了」，其实掩盖了「这条断言到底有没有效」。
    '/api/soul/session-scope/gc': () => ({
      ok: true,
      dryRun: true,
      scanComplete: true,
      persistenceProblem: null,
      total: 0,
      entries: [],
      markable: [],
      collectable: [],
      quarantine: []
    })
  }
  const world = loadClient(routes, options)
  for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  return world
}

/**
 * 渲染设置页。`useSoulController` 由宿主把槽位声明的 `hooks.soulController`
 * （一个 subscribe / getSnapshot store）包成 hook 注入 —— 这里用垫片复刻同一语义。
 */
function rootElement(world) {
  const props = world.section.options.inject()
  const store = props.hooks.soulController
  const useSoulController = (selector) => {
    const [, force] = world.runtime.React.useState(0)
    world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
    return selector(store.getSnapshot())
  }
  return { type: world.section.component, props: { ...props, useSoulController } }
}

const renderSettings = (world) => world.runtime.settle(rootElement(world))

/**
 * 侧栏「Soul 人设总览」面板的渲染入口。
 *
 * 与 rootElement 的区别：那个取的是 `settings.section`，这个取 `main` 面板 ——
 * 两者的 inject 形状相同（hooks.soulController + controller），所以 useSoulController
 * 的复刻方式也相同。
 */
function overviewElement(world, t) {
  const panel = world.captured.sections.find((s) => s.options && s.options.name === 'main')
  if (!panel) throw new Error('main 面板未注册')
  const props = panel.options.inject()
  const store = props.hooks.soulController
  const useSoulController = (selector) => {
    const [, force] = world.runtime.React.useState(0)
    world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
    return selector(store.getSnapshot())
  }
  return { type: panel.component, props: { ...props, useSoulController, t } }
}

/**
 * 渲染设置页并**等异步副作用落地**（点击后的请求、effect 里的 setState）。
 *
 * `settle` 只保证「状态收敛」，而一个 handler 里的 `await fetch` 要等下一轮
 * microtask 才把结果写回 store。断言「点完之后界面上有什么」时必须用它，
 * 否则读到的是点击前那一帧（本文件踩过：绿字已进 store 却读不出来）。
 */
async function renderSettingsSettled(world) {
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  return world.runtime.settle(rootElement(world))
}

/** 输入框左侧的快捷开关（conversation.input.left 槽位），渲染方式与设置页同源。 */
function quickToggleElement(world) {
  // 快捷开关留在 **conversation.input.left**（输入框左侧只留「开/关」这个动作）。
  // 人设名与层级标注在 0.9.0-h 挪到了 conversation.session.header.actions。
  const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.input.left')
  assert.ok(slot, '未注册 conversation.input.left 槽位')
  const props = slot.options.inject()
  const store = props.hooks.soulController
  const useSoulController = (selector) => {
    const [, force] = world.runtime.React.useState(0)
    world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
    return selector(store.getSnapshot())
  }
  return { type: slot.component, props: { ...props, useSoulController } }
}

/**
 * 渲染会话 header 的人设标签（0.9.0-h 起从输入框左侧挪到这里）。
 *
 * 槽位是 conversation.session.header.actions（kind:'list' / scope:'session'），
 * inject 收到**位置参数** [sessionId]。
 */
function personaLabelElement(world, sessionId = 'session-abc') {
  const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
  assert.ok(slot, '未注册 conversation.session.header.actions 槽位')
  const props = slot.options.inject(sessionId)
  const store = props.hooks.soulController
  const useSoulController = (selector) => {
    const [, force] = world.runtime.React.useState(0)
    world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
    return selector(store.getSnapshot())
  }
  return { type: slot.component, props: { ...props, useSoulController } }
}

/** 像用户一样点快捷开关，返回之后的按钮节点（可读 props 上的反馈）。 */
async function clickQuickToggle(world) {
  const before = await world.runtime.settle(quickToggleElement(world))
  const buttons = findAll(before, (n) => n.type === 'button' && typeof n.props?.onClick === 'function')
  assert.equal(buttons.length, 1, `快捷开关应恰好一个可点按钮，实际 ${buttons.length}`)
  await buttons[0].props.onClick()
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  const after = await world.runtime.settle(quickToggleElement(world))
  return findAll(after, (n) => n.type === 'button')[0]
}

/**
 * 从渲染树里读出那条内联提示。
 *
 * 提示形态对齐宿主模型设置页：成功走内联绿字（.soul-saved-notice，role=status）、
 * 失败走内联红字（.soul-error-notice，role=alert）—— 宿主设置页从不使用 toast。
 */
function noticeOf(after) {
  const notices = findAll(after, (n) => typeof n.props?.className === 'string' && n.props.className.includes('soul-saved-notice'))
  if (notices.length > 0) {
    assert.equal(notices.length, 1, `期望恰好一条成功绿字，实际 ${notices.length} 条`)
    return { text: textOf(notices[0]), kind: 'success' }
  }
  const errs = findAll(after, (n) => typeof n.props?.className === 'string' && n.props.className.includes('soul-error-notice'))
  assert.equal(errs.length, 1, `期望恰好一条失败红字，实际 ${errs.length} 条`)
  return { text: textOf(errs[0]), kind: 'error' }
}

/**
 * 像用户一样展开某个折叠分组，返回展开后的树。
 *
 * 为什么测试需要它：SoulAccordion 的 body 只在 open 时渲染，而设置页同时只展开一个分组
 *（openSection）。把动作挪进折叠区，就等于把它从默认视图里移走 —— 这是产品语义不是测试障碍，
 * 所以断言区内有什么之前，必须真的把它点开。
 */
async function openAccordion(world, id) {
  const tree = await renderSettings(world)
  // 展开与否看 body 在不在树里，且**已展开就直接返回**：触发器是 toggle，
  // 而首屏默认展开的正是「关于你」—— 无条件点一下会把它关掉（实测踩到）。
  if (findAll(tree, (n) => n.props && n.props.id === `${id}-body`).length > 0) return tree
  const triggers = findAll(tree, (n) => n.type === 'button' && n.props && n.props['aria-controls'] === `${id}-body`)
  assert.equal(triggers.length, 1, `分组「${id}」的触发器应恰好一个，实际 ${triggers.length}`)
  await triggers[0].props.onClick()
  return renderSettings(world)
}

/**
 * 走完整条「重置默认」路径：展开高级选项 → 点重置 → 在确认弹层点确认。
 *
 * 第一段可以只点不确认（confirm:false），用来钉住「确认之前绝不写盘」这道门槛。
 */
async function clickReset(world, { confirm = true } = {}) {
  const opened = await openAccordion(world, 'soul-advanced')
  const buttons = findAll(opened, (n) => n.type === 'ui-button' && textOf(n) === world.dicts.zh['button.reset'])
  assert.equal(buttons.length, 1, `高级选项里应恰好一个「重置默认」按钮，实际 ${buttons.length} 个`)
  await buttons[0].props.onClick()
  if (!confirm) return { tree: await renderSettings(world) }
  const tree = await renderSettings(world)
  const confirms = findAll(tree, (n) => n.type === 'ui-button' && textOf(n) === world.dicts.zh['reset.confirmButton'])
  assert.equal(confirms.length, 1, `确认弹层里应恰好一个「确认重置」按钮，实际 ${confirms.length} 个`)
  await confirms[0].props.onClick()
  return { toast: noticeOf(await renderSettings(world)) }
}

/** 像用户一样点下指定文案的按钮，返回之后的 toast（{ text, kind }）。 */
async function clickButton(world, labelKey) {
  const tree = await renderSettings(world)
  const label = world.dicts.zh[labelKey]
  const buttons = findAll(tree, (n) => n.type === 'ui-button' && textOf(n) === label)
  assert.equal(buttons.length, 1, `期望恰好一个「${label}」按钮，实际 ${buttons.length} 个`)
  await buttons[0].props.onClick()
  const after = await renderSettings(world)
  return noticeOf(after)
}

/**
 * 弹层里的「保存后立即应用」开关。
 *
 * 它现在用的是全站统一的开关行 SoulSwitch：宿主有 Switch 就渲染宿主 Switch
 * （无障碍名 = 文案），没有则降级成 .soul-toggle 里的原生 checkbox。
 * 两种形态都要认出来，否则测试会在降级路径上假失败；取到之后再统一成
 * 「props.onChange(布尔值)」这一种调用方式（与设置页其余开关一致）。
 */
function findApplyAfterSaveSwitch(scope, zh) {
  const label = zh['personas.applyAfterSave']
  const host = findAll(scope, (n) => n.type === 'ui-switch' && n.props && n.props.label === label)[0]
  if (host) return host
  const box = findAll(scope, (n) => n.type === 'input' && n.props &&
    n.props.type === 'checkbox' && n.props.id === 'soul-apply-after-save')[0]
  assert.ok(box, `弹层里应有「${label}」开关（宿主 Switch 或降级的 checkbox）`)
  return {
    props: {
      checked: box.props.checked,
      onChange: (next) => box.props.onChange({ target: { checked: next } })
    }
  }
}

// ==================== 五、用例 ====================
// 注意：这份基准配置**有意不包含**后来新增的字段（quoteAsContext /
// showOverviewInSidebar / showQuickToggle 等）—— 它模拟的是「老配置文件升级后
// 缺新字段」的真实场景，正好用来验证 applyConfig 的归一化方向：
//   · 默认 false 的字段用 === true  ⇒ 缺席时得 false ✓
//   · 默认 true  的字段用 !== false ⇒ 缺席时得 true  ✓（写成 === true 就错了）
// 所以不要为了「看起来完整」把它们补进来 —— 补了反而测不到归一化。
const CONFIG = {
  enabled: true,
  nickname: '',
  occupation: '',
  bio: '',
  style: 'professional',
  headingLists: 'default',
  emoji: 'default',
  tables: 'default',
  warmth: 'default',
  enthusiasm: 'default',
  replyLength: 'normal',
  language: 'zh',
  customInstructions: '',
  requireToolConfirmation: false,
  trailEnabled: true,
  trailColor: '#679EFE',
  trailSpeed: 'slow',
  trailWidth: 'thin'
}

let passed = 0
async function check(name, fn) {
  try {
    await fn()
  } catch (error) {
    // 失败时把用例名带进消息：否则只有一行 AssertionError，无法一眼看出是哪个用例塌了。
    // 注意 `stack` 也要改 —— 未捕获错误打印的是 stack，它的首行在 AssertionError 构造时
    // 就已经写死，只改 `message` 在终端上根本看不见（判断力对照实测过）。
    error.message = `【${name}】${error.message}`
    error.stack = `【${name}】${error.stack}`
    throw error
  }
  passed++
  console.log(`  ✓ ${name}`)
}

try {
  await check('C1 真实 client/index.mjs 可在纯 Node 里装配，并通过 settings.section 注册设置栏目', async () => {
    const world = await boot()
    assert.ok(world.section, '未注册 settings.section')
    assert.equal(world.section.options.id, 'soul-settings')
    assert.equal(typeof world.section.options.label, 'function', 'label 必须是函数（语言切换时实时解析）')
    assert.ok(world.controller, '未 provide soulController')
    assert.ok(world.dicts?.zh && world.dicts?.en, '双语文案表未注册')
  })

  await check('C2 装配后立即以 GET 拉取配置（而不是等用户打开设置页）', async () => {
    await boot()
    const got = fetchCalls.filter((c) => c.path === '/api/soul/config' && c.method === 'GET')
    assert.equal(got.length, 1, `期望恰好一次 GET /api/soul/config，实际 ${got.length}`)
  })

  await check('C3 磁盘配置损坏时，configError 要显示在设置页上', async () => {
    const world = await boot({ configError: 'soul-config.json 解析失败' })
    const tree = await renderSettings(world)
    assert.match(textOf(tree), /soul-config\.json 解析失败/, '设置页未显示 configError')
  })

  await check('C4 只有送达警告时，deliveryWarning 同样要显示出来', async () => {
    const world = await boot({ deliveryWarning: '未送达任何活动会话' })
    const tree = await renderSettings(world)
    assert.match(textOf(tree), /未送达任何活动会话/, '设置页未显示 deliveryWarning')
  })

  await check('C5 两者同时存在时以 configError 为准（读不出来的问题更靠前）', async () => {
    const world = await boot({ configError: '读不出来', deliveryWarning: '送不到' })
    assert.equal(world.controller.store.getSnapshot().error, '读不出来')
  })

  await check('C6 保存成功但配置送不到会话时，回传的 deliveryWarning 要落到提示条上', async () => {
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: true, config: { ...CONFIG }, changed: ['style'], deliveryWarning: '注入失败' })
    const payload = await world.controller.saveConfig({ style: 'casual' })
    assert.ok(payload, '保存成功应返回 payload')
    assert.equal(world.controller.store.getSnapshot().error, '注入失败')
  })

  await check('C7 保存失败时 saveConfig 返回 falsy（调用方据此给失败提示，而不是误报「无变化」）', async () => {
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: false, error: '写入被拒绝' })
    const payload = await world.controller.saveConfig({ style: 'casual' })
    assert.equal(payload, undefined, '保存失败不得返回 payload')
    assert.match(String(world.controller.store.getSnapshot().error), /写入被拒绝/)
  })

  await check('C8 重置失败时弹「重置失败」，不得报成成功（0.7.1 修的就是这里）', async () => {
    const world = await boot()
    world.routes['/api/soul/config/reset'] = () => false // 失败响应
    const { toast } = await clickReset(world)
    assert.equal(toast.kind, 'error', `重置失败的提示应为错误样式，实际 ${toast.kind}`)
    assert.equal(toast.text, world.dicts.zh['toast.resetFailed'])
    assert.notEqual(toast.text, world.dicts.zh['notice.reset'])
  })

  await check('C9 重置成功且丢弃过损坏文件时，提示「已备份」（而不是普通的「已重置」）', async () => {
    const world = await boot()
    world.routes['/api/soul/config/reset'] = () => ({
      ok: true, config: { ...CONFIG }, changed: [], backupPath: '/x/soul-config.json.corrupt'
    })
    const { toast } = await clickReset(world)
    assert.equal(toast.kind, 'success')
    assert.equal(toast.text, world.dicts.zh['notice.resetRecovered'])
  })

  await check('C10 普通重置只提示「已重置」，且不留残余的送达警告', async () => {
    const world = await boot({ deliveryWarning: '旧的送达警告' })
    world.routes['/api/soul/config/reset'] = () => ({ ok: true, config: { ...CONFIG }, changed: [], backupPath: null })
    const { toast } = await clickReset(world)
    assert.equal(toast.text, world.dicts.zh['notice.reset'])
    assert.equal(world.controller.store.getSnapshot().error, null, '重置后不应残留上一轮的送达警告')
  })

  await check('C11 保存失败弹「保存失败」，不得误报「配置无变化」', async () => {
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: false, error: '非法颜色' })
    // 「关于你」是默认展开的那一区，所以它的保存按钮在首屏就能点到。
    const tree = await renderSettings(world)
    const buttons = findAll(tree, (n) => n.type === 'ui-button' && textOf(n) === world.dicts.zh['button.saveAbout'])
    assert.equal(buttons.length, 1, `首屏应恰好一个「保存关于你」按钮，实际 ${buttons.length} 个`)
    await buttons[0].props.onClick()
    const toast = noticeOf(await renderSettings(world))
    assert.equal(toast.kind, 'error')
    assert.equal(toast.text, world.dicts.zh['toast.saveFailed'])
    assert.notEqual(toast.text, world.dicts.zh['notice.noChanges'])
  })

  await check('C12 设置页真的渲染出可点的分区保存按钮（断言不是对着空树跑）', async () => {
    const world = await boot()
    const tree = await renderSettings(world)
    const buttons = findAll(tree, (n) => n.type === 'ui-button')
    assert.ok(buttons.length >= 1, `至少要有分区保存按钮，实际 ${buttons.length}`)
    const labels = buttons.map(textOf)
    assert.ok(labels.includes(world.dicts.zh['button.saveAbout']), `未找到「关于你」的保存按钮：${labels.join(' / ')}`)
    assert.ok(buttons.every((b) => typeof b.props.onClick === 'function'), '按钮缺少 onClick')
    // 反「空树也通过」：不仅要有按钮，还要真的渲染出了栏目与字段
    const text = textOf(tree)
    for (const key of ['settings.title', 'field.nickname', 'button.saveAbout']) {
      assert.ok(
        text.includes(world.dicts.zh[key]),
        `设置页缺少「${key}」对应的文案（${world.dicts.zh[key]}）：${text}`
      )
    }
  })

  await check('C13 快捷开关保存失败时必须给出反馈（此前静默：按钮外观与文案都不变）', async () => {
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : false)
    const button = await clickQuickToggle(world)
    assert.equal(button.props['data-failed'], 'true', '失败后 data-failed 必须为 true')
    assert.ok(
      String(button.props.title || '').includes('boom'),
      `失败原因要出现在 title 上，实际：${button.props.title}`
    )
    assert.equal(
      button.props['aria-label'],
      button.props.title,
      'aria-label 需与 title 一致（读屏用户同样要拿到失败原因）'
    )
    // 防空过：成功时该标记必须是 false，否则上面的断言等于写死
    const ok = await boot()
    const good = await clickQuickToggle(ok)
    assert.equal(good.props['data-failed'], 'false', '成功时不应残留失败标记')
  })

  await check('C44 会话人设 tab：没有生效人设时右栏仍须有「用这个」按钮（兜底不得缺席）', async () => {
    // 症状：全局配置不匹配任何预设（手改过特质）⇒ 服务端 activePersona 为 null
    // ⇒ 若选中态没有兜底，右栏渲染成「点左侧任意一张卡」的空提示，
    // **一个按钮都没有** —— 用户看到的是「点了没反应」（其实按钮都没画出来）。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        幽默风趣: { style: 'humorous', builtin: true }
      },
      activeName: null
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/session-scope'] = (call) => {
      if (call.method === 'GET') {
        return {
          ok: true,
          sessionId: 'session-abc',
          workspaceId: null,
          override: null,
          source: 'global',
          activePersona: null          // ← 不匹配任何预设
        }
      }
      return { ok: true, sessionId: 'session-abc', override: null, source: 'global', activePersona: null }
    }
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.view')
    const props = slot.options.inject('session-abc')
    const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
    const t2 = (k, p2) => {
      const raw = zh[k] ?? k
      return p2 ? raw.replace(/\{(\w+)\}/g, (m, n) => (p2[n] === undefined ? m : String(p2[n]))) : raw
    }
    await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t: t2 } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const tree = await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t: t2 } })

    // ① 右栏必须有详情（不能是空提示）
    const detail = findAllByClass(tree, 'soul-session-detail')[0]
    assert.ok(detail, '应有右栏详情面板')
    assert.equal(
      textOf(detail).includes(zh['session.pickHint']),
      false,
      '右栏不得停在「点左侧任意一张卡」的空提示 —— 那样一个按钮都没有，用户看到的是「点了没反应」'
    )
    // ② 必须有可点的「用这个」
    const btns = findAllByClass(detail, 'soul-persona-action')
    assert.equal(btns.length, 1, `右栏应恰好一个操作按钮，实际 ${btns.length}`)
    assert.equal(textOf(btns[0]), zh['session.useCard'], '应显示「用这个」')
    // ③ 预设数少于 3 时不得重复渲染同一张（重复 React key + 中心卡判据失真）
    const cards = findAllByClass(tree, 'soul-session-card')
    const names = cards.map((c) => textOf(findAllByClass(c, 'soul-persona-label')[0] || c))
    assert.equal(new Set(names).size, names.length, `卡片不得重复渲染同一张：${JSON.stringify(names)}`)
  })

  await check('C43 会话人设 tab：view 到达后中心卡 = 生效的那张（兜底不得抢先）', async () => {
    // 这个 bug 的形态：选中态的兜底在 view 加载完成前就跑了，抢先选中第一个预设；
    // 等 view 到达，「selectedPersona !== null」的守卫又把正确选择挡回去 ——
    // 结果是「生效的那张被甩到侧边、中心卡是别的预设」。
    // 判据：中心卡的名字必须等于服务端回的 activePersona。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        幽默风趣: { style: 'humorous', builtin: true }
      },
      activeName: null
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/session-scope'] = (call) => {
      if (call.method === 'GET') {
        return {
          ok: true,
          sessionId: 'session-abc',
          workspaceId: null,
          override: { style: 'humorous' },
          source: 'session',
          activePersona: '幽默风趣'
        }
      }
      return { ok: true, sessionId: 'session-abc', override: null, source: 'global', activePersona: '苏格拉底式提问者' }
    }
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.view')
    const props = slot.options.inject('session-abc')
    const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
    const t2 = (k, p2) => {
      const raw = zh[k] ?? k
      return p2 ? raw.replace(/\{(\w+)\}/g, (m, n) => (p2[n] === undefined ? m : String(p2[n]))) : raw
    }
    await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t: t2 } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const tree = await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t: t2 } })

    const cards = findAllByClass(tree, 'soul-session-card')
    const center = cards.find((c) => c.props['data-current'] === 'true')
    assert.ok(center, '应有一张中心卡')
    // 卡面已无可见文字（0.9.0-l）⇒ 用 aria-label 识别预设名。
    // 同时这条断言顺带守住了「纯图形元素必须有可访问名」这条无障碍要求。
    const centerName = String(center.props['aria-label'] || '')
    assert.ok(
      centerName.includes('幽默风趣'),
      `中心卡应是生效的「幽默风趣」，实际「${centerName}」（兜底抢先选中了第一张）`
    )
    // 右栏详情也必须与中心卡一致
    const detailName = textOf(findAllByClass(findAllByClass(tree, 'soul-session-detail')[0], 'soul-session-detail-name')[0] || {})
    assert.ok(detailName.includes('幽默风趣'), `右栏详情应是「幽默风趣」，实际「${detailName}」`)
  })

  await check('C40 header 人设标签：显示会话实际人设 + 来源层级，不退回全局值', async () => {
    // 背景：三级隔离下「全局匹配结果」与「会话实际生效值」可以不同 ——
    // 用户在设置页选了 A（全局）、在会话里选了 B（会话覆盖），模型实际用 B。
    // 标签若显示全局的 A，就会出现「界面说 A、模型用 B」的割裂。
    const world = await boot()
    // 全局是「游戏开发与策划专家」，会话实际是「资深架构师」
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG, style: 'roast' } }
      : { ok: true, config: { ...CONFIG } })
    world.routes['/api/soul/session-scope/current'] = (call) => ({
      ok: true,
      sessionId: 'sess-1',
      workspaceId: 'ws_1',
      override: { style: 'professional' },
      source: 'session',
      activePersona: '资深架构师',
      globalPersona: '游戏开发与策划专家',
      workspaceTitle: 'dsh-plugin'
    })

    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
    assert.ok(slot, '前置条件：conversation.input.left 已注册')
    // scope:'session' 槽位的标准 props 带 sessionId —— 宿主 ui-session 的
    // BUILTIN_SOURCE 声明了 props: ["sessionId"]。没有它就查不到会话作用域。
    const injected = slot.options.inject('sess-1')
    assert.equal(injected.sessionId, 'sess-1', 'inject 必须把 sessionId 传给组件')

    const props = injected
    const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
    const t = (k, p) => {
      const raw = world.dicts.zh[k] ?? k
      return p ? raw.replace(/\{(\w+)\}/g, (m, n) => (p[n] === undefined ? m : String(p[n]))) : raw
    }
    await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const tree = await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    const text = textOf(tree)

    // ① 显示的是**会话实际**的人设，不是全局那个
    assert.ok(text.includes('资深架构师'), `标签应显示会话实际人设，实际「${text}」`)
    // ③ 必须有图标（人设概念的视觉标识）
    //    断言的是「渲染出了图标元素」，不是「用了哪个图标」——
    //    图标来源换实现时这条不该失配。
    const icons = findAllByClass(tree, 'soul-session-persona-label-icon')
    assert.equal(icons.length, 1, '人设标签应渲染一个图标')
    // 尺寸必须与邻居（header 上的「创造模式」标签）一致，否则同一行里两个图标大小不齐。
    // 0.9.0-w 起换成自绘面具 SVG：尺寸属性从宿主图标的 size 变成 SVG 的 width/height。
    // 判断力对照实测：不写尺寸时这条必须拦住。
    assert.equal(
      icons[0].props.width,
      14,
      `图标宽度应为 14（与邻居 AgentPresetLabel 视觉一致），实际 ${String(icons[0].props.width)}`
    )
    assert.equal(
      icons[0].props.height,
      14,
      `图标高度应为 14，实际 ${String(icons[0].props.height)}`
    )
    // header 标签只显示人设与层级，不重复「个性化已启用」（那是输入框左侧开关的事）
    assert.equal(text.includes('个性化已启用'), false, 'header 标签不应重复开关文案')
    assert.equal(text.includes('游戏开发与策划专家'), false, '标签不得显示全局人设（那与模型实际用的不符）')
    // ② 带来源层级标注
    assert.ok(text.includes(world.dicts.zh['quick.scopeSession']), '应标注来源是「本会话覆盖」')
    assert.equal(findAllByClass(tree, 'soul-session-persona-label-scope').length, 1, '应有且仅有一个来源层级标注')
  })

  await check('C46 header/input.left 的 inject 按**位置参数**收 sessionId（不是 props 对象）', async () => {
    // 宿主契约 FactoryInjectParams：
    //   scope 'session'      → [sessionId: SessionId]
    //   scope 'session-maybe'→ [sessionId: SessionId | undefined]
    //   scope 'root'         → []
    //
    // 这里曾写成 `inject: (props) => ({ sessionId: props?.sessionId })` ——
    // props 实际是 sessionId **字符串**，props.sessionId 是 undefined，
    // 于是 sessionId 恒为 null，标签拿不到当前会话、层级标注整块不显示。
    //
    // 判据：inject 传字符串能拿到 sessionId；传对象拿不到（对象不是契约里的形态）。
    const world = await boot()
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
    assert.ok(slot, '前置条件：conversation.input.left 已注册')

    const injected = slot.options.inject('sess-real')
    assert.equal(injected.sessionId, 'sess-real', 'inject 传 sessionId 字符串时必须原样透传')

    // 反向：传对象不得被误当成 props
    const wrong = slot.options.inject({ sessionId: 'sess-object' })
    assert.equal(
      wrong.sessionId,
      null,
      'inject 传对象时不得从中取 sessionId —— 契约里那是位置参数，不是 props'
    )
  })

  await check('C45 header 人设标签：每种作用域来源都要有层级标注（含「全局配置」）', async () => {
    // ⚠️ global 分支曾**缺失**：source 为 'global' 时 scopeTag 返回 null，
    // 标签整块不渲染 ⇒ 用户看到「· 人设名」却**没有任何层级标注**。
    // 而全局恰恰是最该标出来的一层：它意味着「改这里会影响所有会话」。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 幽默风趣: { style: 'humorous', builtin: true } },
      activeName: '幽默风趣'
    })
    await world.controller.loadPersonas()

    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
    assert.ok(slot, '前置条件：conversation.input.left 已注册')
    const props = slot.options.inject('sess-1')
    const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
    const t2 = (k, p2) => {
      const raw = zh[k] ?? k
      return p2 ? raw.replace(/\{(\w+)\}/g, (m, n) => (p2[n] === undefined ? m : String(p2[n]))) : raw
    }

    // 逐个 source 验一遍：每一种都必须有对应的层级标注
    const cases = [
      ['session', zh['quick.scopeSession']],
      ['workspace', zh['quick.scopeWorkspace']],
      ['directory', zh['quick.scopeDirectory']],
      ['global', zh['quick.scopeGlobal']]
    ]
    for (const [source, expected] of cases) {
      // ⚠️ 必须换 sessionId 而不是复用同一棵树：scopeView 是 useState，
      // 改路由桩不会让已有实例自动重取数 —— 复用就会读到上一次的 source。
      // 换 sessionId 会触发 effect 的依赖变化（effect 依赖 [sessionId]），
      // 重新取数 —— 这也更接近真实场景（用户在两个会话间切换）。
      const sid = 'sess-' + source
      world.routes['/api/soul/session-scope/current'] = () => ({
        ok: true,
        sessionId: sid,
        workspaceId: source === 'workspace' ? 'ws_1' : null,
        override: source === 'session' ? { style: 'humorous' } : null,
        source,
        activePersona: '幽默风趣',
        globalPersona: '幽默风趣',
        workspaceTitle: source === 'workspace' ? 'dsh-plugin' : null
      })
      const p2 = { ...props, useSoulController, t: t2, sessionId: sid }
      await world.runtime.settle({ type: slot.component, props: p2 })
      for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
      const tree = await world.runtime.settle({ type: slot.component, props: p2 })
      const tags = findAllByClass(tree, 'soul-session-persona-label-scope')
      assert.equal(tags.length, 1, `source=${source} 应有且仅有一个层级标注，实际 ${tags.length}`)
      // 期望值里的 {name} 要按本 case 的 workspaceTitle 填上 —— 词典键里是模板，
      // 直接拿原始字符串去比会永远不相等。
      const expectedText = expected.replace(/\{name\}/g, source === 'workspace' ? 'dsh-plugin' : '')
      assert.ok(
        textOf(tags[0]).includes(expectedText),
        `source=${source} 的标注应为「${expectedText}」，实际「${textOf(tags[0])}」`
      )
    }

    // 未知 source：明说「未知」而不是静默不标（服务端新增层级时客户端要跟得上）
    world.routes['/api/soul/session-scope/current'] = () => ({
      ok: true, sessionId: 'sess-brand-new', override: null,
      source: 'brand-new-layer', activePersona: '幽默风趣', globalPersona: '幽默风趣'
    })
    const p3 = { ...props, useSoulController, t: t2, sessionId: 'sess-brand-new' }
    await world.runtime.settle({ type: slot.component, props: p3 })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const tree = await world.runtime.settle({ type: slot.component, props: p3 })
    const tags = findAllByClass(tree, 'soul-session-persona-label-scope')
    assert.equal(tags.length, 1, '未知 source 也必须有标注（明说「未知」，不能静默不标）')
    assert.ok(textOf(tags[0]).includes(zh['quick.scopeUnknown']), '未知 source 应标为「会话状态未知」')
  })

  await check('C48 会话作用域写 store 必须换引用（原地改不会触发重渲染）', async () => {
    // store 的 update 做的是**浅比较**：只有被改字段的引用变了才会通知订阅者。
    // 原地改 s.sessionScopes[x] = scope 时，sessionScopes 引用没变 ⇒ 不通知 ⇒
    // 真实浏览器里标签不会重渲染（但 getSnapshot() 仍能读到新值 —— 所以
    // 「重新读快照」型断言会漏网）。
    const world = await boot()
    world.routes['/api/soul/session-scope'] = (call) => (call.method === 'GET'
      ? { ok: true, sessionId: 's1', override: null, source: 'global', activePersona: null }
      : { ok: true, sessionId: 's1', override: { style: 'humorous' }, source: 'session', activePersona: 'X' })
    const before = world.controller.store.getSnapshot().sessionScopes
    await world.controller.saveSessionScope('s1', { style: 'humorous' }, 'X')
    const after = world.controller.store.getSnapshot().sessionScopes
    assert.notEqual(
      after,
      before,
      '写会话作用域必须**换新对象** —— 原地改不会触发 store 的浅比较，订阅者不会重渲染'
    )
    assert.equal(after.s1.activePersona, 'X', '新对象里应带上解析结果')
  })

  await check('C51 更新到预设：保存后表单也回退到当前配置（dirty 消失）', async () => {
    // 用户要求：更新到预设之后，表单内容也要回到**当前人设**（当前配置）的内容。
    //
    // 理由与「存为预设（不勾选立即应用）」一致：更新的是**另一个对象**（某个已有预设），
    // 当前配置没有变。若不回退，底部会同时显示「已更新预设「X」」与
    // 「有未保存的更改」—— 同一类矛盾提示。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        我的预设: { style: 'casual', builtin: false }
      },
      activeName: '苏格拉底式提问者'
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/personas/save'] = (call) => ({
      ok: true,
      personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 我的预设: { style: 'casual', builtin: false } },
      activeName: '苏格拉底式提问者'
    })

    // ① 先改表单制造 dirty
    const tree0 = await renderSettings(world)
    const nickInput = findAll(tree0, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nickInput, '应能看到昵称输入框')
    await nickInput.props.onChange({ target: { value: '临时昵称' } })
    // 预设动作（存为预设 / 更新到预设）现在跟着**特质**区走 —— 先把它展开。
    const dirtyTree = await openAccordion(world, 'soul-traits')
    assert.equal(
      findAllByClass(dirtyTree, 'soul-dirty').length,
      1,
      '前置条件：改了表单后应显示「有未保存的更改」'
    )

    // ② 打开「更新到预设」弹层，选「我的预设」
    const openBtn = findAll(dirtyTree, (n) => textOf(n) === zh['personas.updateTo'])[0]
    assert.ok(openBtn, '应有「更新到全局预设」按钮')
    await openBtn.props.onClick()
    const withModal = await renderSettings(world)
    const item = findAllByClass(withModal, 'soul-update-item')
      .find((n) => textOf(n).includes('我的预设'))
    assert.ok(item, '弹层里应能选到「我的预设」')
    await item.props.onClick()
    await new Promise((r) => drainTick(r))

    // ③ 更新后 dirty 必须消失，且表单回到**当前配置**的值。
    // 昵称在「关于你」区，所以这里切回去看（分区之后，一区的编辑不该在另一区里断言）。
    const finalTree = await openAccordion(world, 'soul-about')
    assert.equal(
      findAllByClass(finalTree, 'soul-dirty').length,
      0,
      '更新预设后不应再有「有未保存的更改」（表单应回退到当前配置）'
    )
    // 昵称回到 CONFIG 里的值（不是临时昵称）
    const nickAfter = findAll(finalTree, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nickAfter, '应仍能看到昵称输入框')
    assert.equal(
      nickAfter.props.value,
      CONFIG.nickname || '',
      `昵称应回退到当前配置的值，实际「${String(nickAfter.props.value)}」`
    )
  })

  await check('C49 存为预设：勾选「立即应用」则切换；不勾选则表单回退、dirty 消失', async () => {
    // 用户实测的困惑：改完表单直接「存为预设」后，底部同时显示
    // 「已保存预设「X」」和「有未保存的更改」—— 读起来像"到底存没存"。
    //
    // 修法：弹层里给一个「保存后立即应用」复选框。
    //   勾选   ⇒ savePersona + usePersona（dirty 消失，★ 指向新预设）
    //   不勾选 ⇒ savePersona + 表单回退到已保存配置（dirty 消失）
    // 两条分支都必须**消掉 dirty**，否则矛盾提示还在。
    const world = await boot()
    const zh = world.dicts.zh
    const posts = []
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        新预设: { style: 'roast', builtin: false }
      },
      activeName: null
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/personas/save'] = (call) => {
      posts.push({ kind: 'save', body: call.body })
      return { ok: true, personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 新预设: { style: 'roast', builtin: false } }, activeName: null }
    }
    world.routes['/api/soul/personas/use'] = (call) => {
      posts.push({ kind: 'use', body: call.body })
      return { ok: true, config: { ...CONFIG, style: 'roast' }, invalid: [], changed: ['style'], unchanged: false }
    }

    // ① 先**真的改一个字段**，让表单 dirty —— 否则「回退后 dirty 消失」是空断言。
    // （判断力对照实测：不改就存时 dirty 初始为 false，把整段回退逻辑删掉仍然全绿。）
    const tree0 = await renderSettings(world)
    // 默认展开的是「关于你」分组 ⇒ 昵称输入框可见。用它制造 dirty ——
    // 风格控件在「特质」分组里，默认折叠时不渲染。
    const nickInput = findAll(tree0, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nickInput, '应能看到昵称输入框（关于你分组默认展开）')
    await nickInput.props.onChange({ target: { value: '临时昵称' } })
    // 预设动作（存为预设 / 更新到预设）现在跟着**特质**区走 —— 先把它展开。
    const dirtyTree = await openAccordion(world, 'soul-traits')
    assert.equal(
      findAllByClass(dirtyTree, 'soul-dirty').length,
      1,
      '前置条件：改了表单后应显示「有未保存的更改」'
    )

    // ② 不勾选：只 save，不 use
    const tree = await renderSettings(world)
    // 找到「存为预设」按钮
    const openBtn = findAll(tree, (n) => textOf(n) === zh['personas.saveAs'])[0]
    assert.ok(openBtn, '应有「存为全局预设」按钮')
    await openBtn.props.onClick()
    const withModal = await renderSettings(world)
    // 输入名字
    const input = findAll(withModal, (n) => n.type === 'input' && n.props && n.props.id === 'soul-new-persona-name')[0]
    assert.ok(input, '弹层应有名称输入框')
    await input.props.onChange({ target: { value: '新预设' } })
    const withName = await renderSettings(world)
    // 默认不勾选
    // ⚠️ 必须限定在**弹层内**找：这一行现在用的是全站统一的开关行 SoulSwitch
    // （宿主 Switch，降级为原生 checkbox），设置页别处还有好几个开关。
    const modal = findAll(withName, (n) => n.props && n.props.className === 'soul-modal')[0]
    assert.ok(modal, '应能找到弹层容器')
    const applySwitch = findApplyAfterSaveSwitch(modal, zh)
    // 垫片不做受控属性归一化：初始值可能是 undefined 而非 false ⇒ 判「非真」
    assert.ok(!applySwitch.props.checked, '默认不勾选（不该替用户静默改配置）')
    // 点确认
    const confirm = findAll(withName, (n) => textOf(n) === zh['personas.saveConfirm'])[0]
    assert.ok(confirm, '应有确认按钮')
    await confirm.props.onClick()
    await new Promise((r) => drainTick(r))
    const afterUnchecked = posts.map((x) => x.kind)
    assert.deepEqual(afterUnchecked, ['save'], `不勾选时只能有 save，实际 ${JSON.stringify(afterUnchecked)}`)
    // 保存必须带草稿
    assert.ok(posts[0].body.draft, '保存必须带草稿（0.9.0-r）')

    // ⚠️ 关键：不勾选时表单必须**回退到已保存配置**，「有未保存的更改」要消失。
    // 这是用户报的矛盾的根源（「已保存预设 X」+「有未保存的更改」并存）。
    // 判断力对照实测：不写这条断言时，把回退逻辑删掉（lastSyncRef.current = null
    // 改成 void 0）仍然全绿 —— 漏网。
    const finalTree = await renderSettings(world)
    const dirtyEls = findAllByClass(finalTree, 'soul-dirty')
    assert.equal(
      dirtyEls.length,
      0,
      `不勾选保存预设后不应再有「有未保存的更改」（表单应回退到已保存配置），实际 ${dirtyEls.length} 个`
    )
  })

  await check('C50 勾选「立即应用」时，保存后必须调用 usePersona 并切换', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const posts = []
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 苏格拉底式提问者: { style: 'professional', builtin: true } },
      activeName: null
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/personas/save'] = (call) => {
      posts.push({ kind: 'save', name: call.body.name })
      return { ok: true, personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 新预设: { style: 'roast', builtin: false } }, activeName: null }
    }
    world.routes['/api/soul/personas/use'] = (call) => {
      posts.push({ kind: 'use', name: call.body.name })
      return { ok: true, config: { ...CONFIG, style: 'roast' }, invalid: [], changed: ['style'], unchanged: false }
    }

    const tree = await openAccordion(world, 'soul-traits')
    const openBtn = findAll(tree, (n) => textOf(n) === zh['personas.saveAs'])[0]
    await openBtn.props.onClick()
    const withModal = await renderSettings(world)
    const input = findAll(withModal, (n) => n.type === 'input' && n.props && n.props.id === 'soul-new-persona-name')[0]
    await input.props.onChange({ target: { value: '新预设' } })
    const withName = await renderSettings(world)
    const modal = findAll(withName, (n) => n.props && n.props.className === 'soul-modal')[0]
    assert.ok(modal, '应能找到弹层容器')
    const applySwitch = findApplyAfterSaveSwitch(modal, zh)
    await applySwitch.props.onChange(true)
    const checkedTree = await renderSettings(world)
    const confirm = findAll(checkedTree, (n) => textOf(n) === zh['personas.saveConfirm'])[0]
    await confirm.props.onClick()
    await new Promise((r) => drainTick(r))
    const kinds = posts.map((x) => x.kind)
    assert.deepEqual(kinds, ['save', 'use'], `勾选时应先 save 再 use，实际 ${JSON.stringify(kinds)}`)
    assert.equal(posts[1].name, '新预设', 'use 的目标应是刚保存的预设名')
    const okNotice = noticeOf(await renderSettings(world))
    assert.equal(okNotice.kind, 'success', '全部字段合法时应报「已保存并应用」')
    assert.ok(okNotice.text.includes('新预设'), `成功提示应带上预设名，实际 ${okNotice.text}`)

    // 再来一遍：这次服务端回报「有字段取值非法被跳过」⇒ 只应用了一部分。
    // 这条以前没人管：勾选分支直接把 use 响应里的 invalid 丢掉，仍然报「已保存并
    // 应用」，用户以为整套生效（实测：replyLength 被丢弃）。判断力对照：把
    // handleSavePersona 里的 invalid 分支删掉，本条必须失败。
    world.routes['/api/soul/personas/use'] = () => ({
      ok: true,
      config: { ...CONFIG, style: 'roast' },
      invalid: ['replyLength'],
      changed: ['style'],
      unchanged: false
    })
    posts.length = 0
    const tree2 = await renderSettings(world)
    const openBtn2 = findAll(tree2, (n) => textOf(n) === zh['personas.saveAs'])[0]
    await openBtn2.props.onClick()
    const withModal2 = await renderSettings(world)
    const nameInput2 = findAll(withModal2, (n) => n.type === 'input' && n.props && n.props.id === 'soul-new-persona-name')[0]
    await nameInput2.props.onChange({ target: { value: '新预设' } })
    const withName2 = await renderSettings(world)
    const modal2 = findAll(withName2, (n) => n.props && n.props.className === 'soul-modal')[0]
    await findApplyAfterSaveSwitch(modal2, zh).props.onChange(true)
    const tree3 = await renderSettings(world)
    await findAll(tree3, (n) => textOf(n) === zh['personas.saveConfirm'])[0].props.onClick()
    await new Promise((r) => drainTick(r))
    const partialNotice = noticeOf(await renderSettings(world))
    assert.equal(partialNotice.kind, 'error', '部分应用时必须报失败，不能报「已保存并应用」')
    assert.ok(partialNotice.text.includes('replyLength'), `提示应点出被跳过的字段，实际 ${partialNotice.text}`)
  })

  await check('C47 切换人设后，header 标签必须跟着更新（单一数据源）', async () => {
    // 症状：人设 tab 里切换了人设，**会话标题旁的标签仍显示旧人设**。
    //
    // 根因：header 标签自己 fetch，且 effect 依赖只有 [sessionId] ——
    // 切换人设不改变 sessionId ⇒ effect 不重跑 ⇒ 标签永远停在初始值。
    //
    // 修法：会话作用域进**全局 store**（sessionScopes[sessionId]），
    // saveSessionScope 成功后写入 ⇒ 标签与 tab 读同一份，一起刷新。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        幽默风趣: { style: 'humorous', builtin: true }
      },
      activeName: null
    })
    await world.controller.loadPersonas()

    let current = { style: 'professional' }
    // header 标签的兜底 fetch 走的是 /api/soul/session-scope/current
    // （输入框左侧那个开关才走 /api/soul/session-scope）。
    world.routes['/api/soul/session-scope/current'] = () => ({
      ok: true, sessionId: 'session-abc', workspaceId: null,
      override: null, source: 'global', activePersona: '苏格拉底式提问者'
    })
    world.routes['/api/soul/session-scope'] = (call) => {
      if (call.method === 'GET') {
        return {
          ok: true, sessionId: 'session-abc', workspaceId: null,
          override: null, source: 'global', activePersona: '苏格拉底式提问者'
        }
      }
      // POST：应用预设 ⇒ 返回新的解析结果
      const name = call.body.personaName || '苏格拉底式提问者'
      current = { style: name === '幽默风趣' ? 'humorous' : 'professional' }
      return {
        ok: true, sessionId: 'session-abc', workspaceId: null,
        override: current, source: 'session', activePersona: name
      }
    }

    const labelSlot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
    const viewSlot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.view')
    assert.ok(labelSlot, '前置条件：header 标签槽位已注册')
    assert.ok(viewSlot, '前置条件：会话人设 tab 槽位已注册')

    const store = world.controller.store
    // 必须**订阅** store（真实浏览器里 useSoulController 是订阅式 hook）：
    // 用快照读取的话，store 变了也不会重渲染，测不到「切换后标签更新」。
    const useSoulController = (selector) => {
      const [, force] = world.runtime.React.useState(0)
      world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
      return selector(store.getSnapshot())
    }
    const t2 = (k, p2) => {
      const raw = zh[k] ?? k
      return p2 ? raw.replace(/\{(\w+)\}/g, (m, n) => (p2[n] === undefined ? m : String(p2[n]))) : raw
    }

    // 渲染 header 标签
    const labelProps = labelSlot.options.inject('session-abc')
    await world.runtime.settle({ type: labelSlot.component, props: { ...labelProps, useSoulController, t: t2 } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    let labelTree = await world.runtime.settle({ type: labelSlot.component, props: { ...labelProps, useSoulController, t: t2 } })
    const labelText = () => textOf(findAllByClass(labelTree, 'soul-session-persona-label')[0] || {})
    assert.ok(labelText().includes('苏格拉底式提问者'), `初始应显示「苏格拉底式提问者」，实际「${labelText()}」`)

    // 在会话 tab 里点「用这个」切到「幽默风趣」
    const viewProps = viewSlot.options.inject('session-abc')
    await world.runtime.settle({ type: viewSlot.component, props: { ...viewProps, useSoulController, t: t2 } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    let viewTree = await world.runtime.settle({ type: viewSlot.component, props: { ...viewProps, useSoulController, t: t2 } })
    // 切换靠**轮播导航**（0.9.0-m 起卡不可点）：点「下一个」按钮。
    // 桩里的预设顺序是 [苏格拉底式提问者, 幽默风趣] ⇒ 下一个就是「幽默风趣」。
    const nextBtn = findAllByClass(viewTree, 'soul-persona-navbtn')
      .find((b) => b.props['data-dir'] === 'next')
    assert.ok(nextBtn, '应有轮播的「下一个」按钮')
    await nextBtn.props.onClick()
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    viewTree = await world.runtime.settle({ type: viewSlot.component, props: { ...viewProps, useSoulController, t: t2 } })
    const detail = findAllByClass(viewTree, 'soul-session-detail')[0]
    assert.ok(detail, '会话 tab 应有右栏详情')
    assert.ok(
      textOf(findAllByClass(detail, 'soul-session-detail-name')[0] || {}).includes('幽默风趣'),
      '点「下一个」后，右栏应切换到「幽默风趣」'
    )
    const btn = findAllByClass(detail, 'soul-persona-action')[0]
    assert.ok(btn, '右栏应有操作按钮')
    await btn.props.onClick()
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))

    // 重新渲染 header 标签 —— 它必须已经是新的人设
    await world.runtime.settle({ type: labelSlot.component, props: { ...labelProps, useSoulController, t: t2 } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    labelTree = await world.runtime.settle({ type: labelSlot.component, props: { ...labelProps, useSoulController, t: t2 } })
    const after = labelText()
    assert.ok(
      after.includes('幽默风趣'),
      `切换后 header 标签应显示「幽默风趣」，实际「${after}」`
    )
    assert.equal(
      after.includes('苏格拉底式提问者'),
      false,
      '切换后 header 标签不得还显示旧人设'
    )
  })

  await check('C42 header 人设标签：会话状态读取失败时显示「未知」，不得退回全局值', async () => {
    // 失败路径同样不能骗人：若失败时静默退回全局值，用户看到的仍是
    // 「界面说 A、模型用 B」—— 正是这个标签最初要修的问题，失败路径不能把它带回来。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/session-scope/current'] = () => false
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.session.header.actions')
    assert.ok(slot, '前置条件：conversation.input.left 已注册')
    const props = slot.options.inject('sess-1')
    const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
    const t = (k) => zh[k] ?? k
    await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const tree = await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    const text = textOf(tree)
    assert.ok(
      text.includes(zh['quick.scopeUnknown']),
      `读取失败时应显示「${zh['quick.scopeUnknown']}」，实际「${text}」`
    )
  })

  await check('C41 设置页人设预设行标注「全局」（它的「使用」写的是全局配置）', async () => {
    // 设置页的 settings.section 槽位拿不到 sessionId（宿主槽位契约决定的），
    // 所以这里的「使用」必然写**全局**配置。三级隔离下用户可能以为「在这里点了使用
    // = 只影响这个项目」—— 那是会话/工作区层的事。标出来避免误解。
    const world = await boot()
    const zh = world.dicts.zh
    // 人设分组默认折叠，body 不渲染 ⇒ 必须像用户一样展开才能看到卡
    const closed = await renderSettings(world)
    const trigger = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(zh['group.personas']))[0]
    assert.ok(trigger, '前置条件：应存在「人设预设」分组')
    await trigger.props.onClick()
    const tree = await renderSettingsSettled(world)
    const tags = findAllByClass(tree, 'soul-persona-scope-tag')
    assert.ok(tags.length > 0, '设置页人设卡上应有作用域标注')
    for (const tag of tags) {
      assert.equal(textOf(tag), zh['personas.scopeGlobal'], `作用域标注应为「${zh['personas.scopeGlobal']}」，实际「${textOf(tag)}」`)
    }
  })

  await check('C14 预设列表拉取失败时显示失败原因，不得永远停在「加载中...」', async () => {
    const world = await boot()
    world.routes['/api/soul/personas'] = () => false
    // 人设分组默认折叠（Accordion 折叠时不渲染子节点），先像用户一样展开它
    const closed = await renderSettings(world)
    const triggers = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))
    assert.equal(triggers.length, 1, `应恰好一个「人设预设」折叠标题，实际 ${triggers.length}`)
    await triggers[0].props.onClick()
    const text = textOf(await renderSettings(world))
    const failedLabel = world.dicts.zh['personas.loadFailed'].split('{')[0]
    assert.ok(text.includes(failedLabel), `应显示加载失败提示，实际渲染：${text.slice(0, 240)}`)
    assert.ok(text.includes('boom'), '失败原因要一并显示')
    assert.ok(
      !text.includes(world.dicts.zh['status.loading']),
      '失败后不得继续显示「加载中...」（此前是空 catch，personas 永为 null）'
    )
    // 防空过：正常加载时不应误报失败
    const ok = await boot()
    const okClosed = await renderSettings(ok)
    const okTrigger = findAll(okClosed, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))[0]
    await okTrigger.props.onClick()
    const okText = textOf(await renderSettings(ok))
    assert.ok(!okText.includes(failedLabel), '正常加载不应误报失败')
  })

  await check('C15 只改首尾空格不算「未保存的更改」（与服务端 trim 判据一致）', async () => {
    // 服务端对字符串字段一律 trim 后再落盘，客户端若按原始串比较 dirty，就会出现
    // 「敲了个空格 → 保存按钮亮起 → 保存成功却提示『配置无变化』」这种自相矛盾的状态。
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG, nickname: 'NickLi6' } }
      : { ok: true, config: { ...CONFIG, nickname: 'NickLi6' }, changed: [] })
    await world.controller.loadConfig()
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))

    const find = async () => findAll(await renderSettings(world), (n) => n.type === 'input' && n.props?.id === 'soul-nickname')
    const inputs = await find()
    assert.equal(inputs.length, 1, `应有一个昵称输入框，实际 ${inputs.length}`)
    inputs[0].props.onChange({ target: { value: '  NickLi6  ' } })
    for (let i = 0; i < 4; i++) await new Promise((r) => drainTick(r))
    assert.ok(
      !textOf(await renderSettings(world)).includes(world.dicts.zh['status.unsaved']),
      '只加首尾空格不应被判成「未保存的更改」'
    )
    // 防空过：真有改动时必须提示，否则上面那条等于恒真
    const inputs2 = await find()
    inputs2[0].props.onChange({ target: { value: 'NickLi6-改过' } })
    for (let i = 0; i < 4; i++) await new Promise((r) => drainTick(r))
    assert.ok(
      textOf(await renderSettings(world)).includes(world.dicts.zh['status.unsaved']),
      '真有改动时必须提示「有未保存的更改」'
    )
  })

  await check('C16 人设卡片按宿主协议渲染：★ 生效标记、内置徽标、卡片堆叠与翻页', async () => {
    // 这条补的是一个**覆盖空洞**：此前桩返回 `{ personas: [], activePersona: null }`
    // （字段名与类型都与宿主不符），于是人设行渲染与 ★ 标记从未被执行过 —— 把桩改成
    // 真实形状后，整套 C 系列仍全绿（实测），说明没有任何断言吃过这份数据。
    // 宿主真实协议：personas 是由 mergePersonas 生成的**对象 map**（恒含 7 个内置），
    // activeName 是「与当前配置匹配」的预设名（client:1235 读的就是它）。
    const world = await boot({}, {
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        我的自建: { style: 'roast', emoji: 'more' }
      },
      activeName: '我的自建'
    })
    const closed = await renderSettings(world)
    const triggers = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))
    assert.equal(triggers.length, 1, '应有一个「人设预设」分组标题')
    await triggers[0].props.onClick()
    const tree = await renderSettings(world)

    // ① activeName → store.activePersona 这条链路必须真的通（字段名写错就全灭）
    assert.equal(
      world.controller.store.getSnapshot().activePersona,
      '我的自建',
      'activeName 未被写进 store.activePersona —— 字段名与宿主协议不符'
    )

    // ② 卡片堆叠一次只渲染限定张数（当前 + 左右各一），当前张带 data-current="true"
    const cards = findAllByClass(tree, 'soul-persona-card')
    assert.equal(cards.length, 2, `两个预设应渲染 2 张卡片（左右无更多），实际 ${cards.length}`)
    const current = cards.filter((c) => c.props['data-current'] === 'true')
    assert.equal(current.length, 1, `应恰好一张当前卡片，实际 ${current.length}`)

    const cardText = cards.map(textOf)
    const activeCard = cardText.find((t2) => t2.includes('我的自建'))
    const idleCard = cardText.find((t2) => t2.includes('苏格拉底式提问者'))
    assert.ok(activeCard, `未渲染「我的自建」卡片：${cardText.join(' | ')}`)
    assert.ok(idleCard, `未渲染「苏格拉底式提问者」卡片：${cardText.join(' | ')}`)

    // ③ 生效预设带 ★，非生效的不带（防空过：两个方向都要断言，否则「恒加★」也会过）
    assert.ok(activeCard.includes('★'), `生效预设应带 ★：${activeCard}`)
    assert.ok(!idleCard.includes('★'), `非生效预设不应带 ★：${idleCard}`)

    // ④ 内置卡片带「内置」标记、且不渲染删除按钮；自建卡片相反
    assert.ok(idleCard.includes(world.dicts.zh['personas.builtin']), `内置卡片应带「内置」标记：${idleCard}`)
    assert.ok(!activeCard.includes(world.dicts.zh['personas.builtin']), `自建卡片不应带「内置」标记：${activeCard}`)
    const deleteButtons = findAll(tree, (n) => n.type === 'button' && textOf(n) === world.dicts.zh['personas.delete'])
    assert.equal(deleteButtons.length, 1, `只应有一个删除按钮（内置卡片不得有），实际 ${deleteButtons.length}`)

    // ⑤ 轮播交互：位置指示、圆点、翻页按钮与边界禁用（一次只见一张，这些是必需的补偿）
    //
    // 注意：**展开分组时轮播会自动定位到当前生效的那张**（新功能），因此这里一进来
    // 就已经停在「我的自建」（数组第 2 项 ⇒ 索引 1），而不是首张。位置指示应为 2 / 2。
    const nav = findAllByClass(tree, 'soul-persona-navbtn')
    assert.equal(nav.length, 2, `应有前后两个翻页按钮，实际 ${nav.length}`)
    const pos0 = findAllByClass(tree, 'soul-persona-card-pos')
    assert.equal(pos0.length, 1, `当前卡片应显示位置指示（i / n），实际 ${pos0.length}`)
    const [prev, next] = nav
    assert.equal(textOf(pos0[0]), '2 / 2', `展开后应定位到生效项（末张），位置指示应为「2 / 2」，实际「${textOf(pos0[0])}」`)
    assert.equal(prev.props.disabled, false, '已定位到末张时「上一张」应可用')
    assert.equal(next.props.disabled, true, '已定位到末张时「下一张」应禁用')
    const dots = findAllByClass(tree, 'soul-persona-dot')
    assert.equal(dots.length, 2, `圆点数量应等于预设数，实际 ${dots.length}`)
    assert.equal(dots.filter((d) => d.props['data-active'] === 'true').length, 1, '应恰好一个圆点为激活态')
    // 激活的圆点必须是生效项那个索引（1），而不是恒为第 0 个
    assert.equal(dots[1].props['data-active'], 'true', '激活圆点应落在生效项（索引 1）上')
    assert.equal(dots[0].props['data-active'], 'false', '非生效项的圆点不应是激活态')

    // ⑥ 点「上一张」→ 索引前移，位置指示与当前卡片内容同步变化
    const posBefore = textOf(findAllByClass(tree, 'soul-persona-card-pos')[0])
    const textBefore = textOf(current[0])
    await prev.props.onClick()
    const tree2 = await renderSettings(world)
    const cur2 = findAllByClass(tree2, 'soul-persona-card').filter((c) => c.props['data-current'] === 'true')
    assert.equal(cur2.length, 1, '翻页后仍应恰好一张当前卡片')
    const posAfter = textOf(findAllByClass(tree2, 'soul-persona-card-pos')[0])
    assert.notEqual(posAfter, posBefore, `位置指示应随翻页变化（翻页前后都是「${posAfter}」）`)
    assert.notEqual(textOf(cur2[0]), textBefore, '当前卡片内容应随翻页变化')
    // 位置指示与当前卡片必须是同一个预设（防止「指示变了但卡片没换」）。
    // 不硬编码名字与序号的对应关系 —— 顺序由 store 决定，从「翻页前那张」推导即可：
    // 翻页后指示从 i/2 变成 j/2，卡片内容必须是**另一张**，且两张合起来正好是两个预设。
    const allNames = ['我的自建', '苏格拉底式提问者']
    const shown = [textBefore, textOf(cur2[0])]
    for (const n of allNames) {
      assert.equal(
        shown.filter((t2) => t2.includes(n)).length,
        1,
        `「${n}」应在翻页前后各出现恰好一次，实际出现在：${shown.map((s) => s.slice(0, 26)).join(' | ')}`
      )
    }
    // 翻到首张后「上一张」应禁用（边界）
    const nav2 = findAllByClass(tree2, 'soul-persona-navbtn')
    assert.equal(nav2[0].props.disabled, true, '翻到首张后「上一张」应禁用')
  })

  await check('C19 应用预设后表单必须跟随 store，保存按钮不得误亮', async () => {
    // 用户实测：点「使用」显示正常，但「保存设置」亮起；一点保存，刚应用的预设
    // 被本地旧表单整体覆盖回旧配置（activeName 变回默认）。
    //
    // 根因：回填 effect 原是「dirty || saving 就整体不回填」。应用预设后 store 先变、
    // 本地表单还是旧值 ⇒ 那一次渲染 dirty 恒为 true ⇒ 回填被挡 ⇒ 表单停在旧值 ⇒
    // 「保存」把旧值整体 POST 上去覆盖预设。
    //
    // 修法：按字段判断（本地值 == 上次同步快照 ⇒ 用户没动过 ⇒ 回填）。
    // 本断言验证行为：应用预设后（未手改任何字段）dirty 必须为 false。
    const world = await boot({}, {
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        资深架构师: { style: 'professional', headingLists: 'more', tables: 'more', replyLength: 'detailed', builtin: true }
      },
      activeName: '苏格拉底式提问者'
    })
    // 找到「使用」按钮所在卡（资深架构师）并应用它 —— 用卡片按钮而不是直接调 controller，
    // 这样测的是用户真实路径（handleUsePersona → store → 回填 effect）。
    // 注意：「人设预设」分组默认折叠，必须先展开（与 C16 同样的前置）。
    //
    // boot 默认桩没有 /personas/use 路由（点了会 404、被 catch 吞掉、store 不变），
    // 那样本断言会得到「保存按钮不亮」的**假阳性** —— 所以这里覆盖该路由，
    // 让它返回真实的「应用预设后的完整配置」（宿主行为：usePersona 会改活动配置）。
    // 同时 GET /config 也必须跟随 —— 否则 2s 轮询会把 store 打回旧值；
    // 真实宿主的 GET /config 本来就返回当前配置，测试桩此前没有模拟这一点。
    let appliedPersona = false
    const appliedConfig = () => ({ ...CONFIG, headingLists: 'more', tables: 'more', replyLength: 'detailed' })
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: appliedPersona ? appliedConfig() : { ...CONFIG }, configError: null, deliveryWarning: null }
      : { ok: true, config: { ...CONFIG }, changed: [] })
    world.routes['/api/soul/personas/use'] = () => {
      appliedPersona = true
      return { ok: true, config: appliedConfig(), changed: ['headingLists', 'tables', 'replyLength'], invalid: [] }
    }
    const tree0 = await renderSettings(world)
    const trigger0 = findAll(tree0, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))
    await trigger0[0].props.onClick()
    const treeOpen = await renderSettings(world)
    const useBtns = findAll(treeOpen, (n) => n.type === 'button' && textOf(n) === world.dicts.zh['personas.use'])
    assert.ok(useBtns.length >= 1, '应存在「使用」按钮（前置条件）')
    // 资深架构师与苏格拉底式提问者的 style 相同但 headingLists/tables/replyLength 不同，
    // 应用后 store 的这些字段必然变化 —— 足以检验回填。
    // 点按钮是 fire-and-forget（handleUsePersona 内部 await），必须排空微任务，
    // store 才会被 usePersona 的响应写入（排空后还要再排空一次：写入触发的渲染链）。
    await useBtns[useBtns.length - 1].props.onClick()
    for (let i = 0; i < 10; i++) await new Promise((r) => drainTick(r))
    // 回填检验的是**特质**那六个维度，所以切到特质区看它的保存按钮。
    const tree1 = await openAccordion(world, 'soul-traits')
    // ① 保存按钮必须**不亮**（disabled）—— 用户什么都没改
    const saveBtn = findAll(tree1, (n) => n.type === 'ui-button' && textOf(n) === world.dicts.zh['button.saveTraits'])
    assert.equal(saveBtn.length, 1, `应恰好一个「保存特质」按钮，实际 ${saveBtn.length}`)
    assert.equal(
      saveBtn[0].props.disabled,
      true,
      '应用预设后（未手改字段）「保存特质」应禁用 —— 亮起说明表单没跟上 store（本 bug 的第一症状）'
    )
    // ② store 与「已保存配置」一致（usePersona 已写回）
    const snap = world.controller.store.getSnapshot()
    assert.equal(snap.headingLists, 'more', '应用后 store.headingLists 应为预设值 more')
    assert.equal(snap.replyLength, 'detailed', '应用后 store.replyLength 应为预设值 detailed')
    // ③ 关键回归点：本地表单必须与 store 一致（dirty 的两侧相等）
    //    通过「不再有未保存提示」与保存按钮禁用间接验证（树里没有 dirty 标记）
    const dirtyHint = findAll(tree1, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-dirty'))
    assert.equal(dirtyHint.length, 0, '不应出现「未保存的更改」提示')
    // ④ 编辑某字段后 dirty 仍应正常亮起（确认按字段判断没有把保护一并去掉）。
    //    特质区此刻已经展开（上面 openAccordion 进来的），直接改风格下拉。
    const styleCtl = soulSelect(tree1, 'soul-style')
    assert.ok(styleCtl, '应存在风格下拉框（前置条件）')
    await styleCtl.choose('roast')
    const tree2 = await renderSettings(world)
    const saveBtn2 = findAll(tree2, (n) => n.type === 'ui-button' && textOf(n) === world.dicts.zh['button.saveTraits'])
    assert.equal(
      saveBtn2[0].props.disabled,
      false,
      '手动改动字段后「保存特质」应恢复可用（按字段保护不能连编辑检测一起丢掉）'
    )
    // ⑤ 按字段保护的**另一半**：用户正在编辑的字段，不能被外部写入（loadConfig 的
    //    applyConfig，等价于 2s 轮询干的事）覆盖。若去掉按字段判断（无条件跟随
    //    store），这里会失败 —— C19 前半段只测「跟随」，测不出这个方向的回归
    //    （判断力验证实测 ②③ 漏网）。
    //    注意：不要指望 fake timer 的轮询自己跑 —— settle 不推进 timerQueue，
    //    直接调 loadConfig 才是确定性的等价写入。
    await styleCtl.choose('casual')   // 用户正在编辑 style
    // 外部写入（轮询的等价物）必须真的改变 store —— effect 的依赖是 store 值，
    // 若 loadConfig 返回与 store 相同的值，effect 根本不跑，变异（无条件跟随）
    // 就探测不到差异（判断力验证实测 ②③ 漏网的原因）。这里模拟「别处把风格
    // 改成了 humorous」：store 即将变为 humorous，而用户手里还捏着 casual。
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG, style: 'humorous' }, configError: null, deliveryWarning: null }
      : { ok: true, config: { ...CONFIG }, changed: [] })
    await world.controller.loadConfig()
    // 渲染两轮：effect 按字段判断后的 setState 要到下一轮渲染才反映到树里
    // （测试台的 set 只标记 dirty，下一帧 render() 才提交；单帧树读到的是旧值）
    await renderSettings(world)
    const treePolled = await renderSettings(world)
    const polledCtl = soulSelect(treePolled, 'soul-style')
    assert.ok(polledCtl, '轮询后仍应有风格下拉框（前置条件）')
    assert.equal(
      polledCtl.value,
      'casual',
      '用户正在编辑的字段不得被外部写入覆盖（无条件跟随 store 会把它改回 store 值）'
    )
  })

  await check('C22 翻页会复位翻面态：切走再切回不得自动是背面', async () => {
  // 用户实测：翻开 A 卡背面 → 切到 B → 再切回 A，A 仍以背面出现。
  //
  // 根因：flippedName 记住了「哪张卡被翻开过」，而 go() 只改索引、不清它 ⇒
  // 切回来时 current && flippedName === name 又成立，于是「记得」上次的面。
  //
  // 语义：翻面是「看这张卡背面」的**临时阅读动作**，翻页是「换一张看」——
  // 注意力已重置。记住它会让用户以为这张卡「默认就是背面」。
  // 故三处换卡入口都要清：go() / 展开自动定位 / 折叠分组。
  const lib = {
    ok: true,
    personas: {
      苏格拉底式提问者: { style: 'professional', builtin: true, headingLists: 'default', emoji: 'default', tables: 'default', replyLength: 'normal', customInstructions: '' },
      极简主义者: { style: 'efficient', builtin: true, headingLists: 'default', emoji: 'default', tables: 'default', replyLength: 'normal', customInstructions: '' },
      资深架构师: { style: 'professional', builtin: true, headingLists: 'more', emoji: 'default', tables: 'more', replyLength: 'detailed', customInstructions: 'x' }
    },
    activeName: '苏格拉底式提问者'
  }
  const world = await boot({}, lib)
  const closed = await renderSettings(world)
  await findAll(closed, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))[0].props.onClick()
  const tree0 = await renderSettings(world)

  const flippedCount = (tree) => findAllByClass(tree, 'soul-persona-card').filter((c) => c.props['data-flipped'] === 'true').length
  const currentCard = (tree) => findAllByClass(tree, 'soul-persona-card').find((c) => c.props['data-current'] === 'true')

  // ① 翻开当前卡背面
  const front = findAll(currentCard(tree0), (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-front'))
  assert.ok(front[0] && typeof front[0].props.onClick === 'function', '前置条件：当前卡正面应可点翻面')
  await front[0].props.onClick()
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  const tree1 = await renderSettings(world)
  assert.equal(flippedCount(tree1), 1, '前置条件：点整面后应有 1 张处于背面')

  // ② 点侧边卡切到下一张 ⇒ 无卡处于背面
  const side = findAllByClass(tree1, 'soul-persona-card').find((c) => c.props['data-current'] === 'false' && typeof c.props.onClick === 'function')
  assert.ok(side, '前置条件：应存在可点的叠层侧边卡')
  await side.props.onClick()
  for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  const tree2 = await renderSettings(world)
  assert.equal(flippedCount(tree2), 0, '翻页后不应有卡处于背面')

  // ③ 切回原来那张 ⇒ 必须是正面（bug 时这里会是背面）
  const side2 = findAllByClass(tree2, 'soul-persona-card').find((c) => c.props['data-current'] === 'false' && typeof c.props.onClick === 'function')
  await side2.props.onClick()
  for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  const tree3 = await renderSettings(world)
  assert.equal(
    flippedCount(tree3),
    0,
    '切回原来那张时不得记住翻面态（应显示正面；bug 症状：仍以背面出现）'
  )

  // ④ 圆点导航同样要复位（不能只修侧边卡这一条路径）
  await front[0].props.onClick()
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  const dots = findAll(await renderSettings(world), (n) => n.props?.role === 'tab')
  assert.ok(dots.length > 1, '前置条件：应有多个位置圆点')
  await dots[1].props.onClick()
  for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  assert.equal(flippedCount(await renderSettings(world)), 0, '圆点导航换卡也应复位翻面态')

  // ⑤ 折叠 → 重新展开：也不得带出上次的背面
  //
  // ⚠️ 这一场景必须让「自动定位」落回**同一张卡**才有判别力：
  //    自动定位会把 index 设为 activePersona 的位置。若翻的是另一张卡，
  //    重新展开后当前卡已换人 ⇒ flippedName 天然不匹配 ⇒ 即使不清理也显示正面，
  //    测试就成了「永远通过」（初版正因如此漏掉了这个分支 —— 判断力验证发现）。
  //    故用独立 world，让 activeName 就是被翻的那张。
  const w5 = await boot({}, {
    ok: true,
    personas: {
      苏格拉底式提问者: { style: 'professional', builtin: true },
      极简主义者: { style: 'efficient', builtin: true }
    },
    // activeName 取列表第 0 项 ⇒ 展开时自动定位回第 0 张
    activeName: '苏格拉底式提问者'
  })
  const closed5 = await renderSettings(w5)
  await findAll(closed5, (n) => n.type === 'button' && textOf(n).includes(w5.dicts.zh['group.personas']))[0].props.onClick()
  let t5 = await renderSettings(w5)

  // 翻开**第 0 张**（= activeName 指向的那张，自动定位会回到它）
  const card0 = currentCard(t5)
  assert.ok(card0, '前置条件：应有当前卡')
  const front5 = findAll(card0, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-front'))
  await front5[0].props.onClick()
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  t5 = await renderSettings(w5)
  assert.equal(flippedCount(t5), 1, '前置条件：应已翻到背面')

  // 折叠
  await findAll(t5, (n) => n.type === 'button' && textOf(n).includes(w5.dicts.zh['group.personas']))[0].props.onClick()
  for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
  // 重新展开（自动定位会回到第 0 张 = 刚被翻的那张）
  t5 = await renderSettings(w5)
  await findAll(t5, (n) => n.type === 'button' && textOf(n).includes(w5.dicts.zh['group.personas']))[0].props.onClick()
  for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
  assert.equal(
    flippedCount(await renderSettings(w5)),
    0,
    '折叠后重新展开不得记得上次的翻面态（自动定位落回同一张卡时）'
  )
})

await check('C23 全局轮询注册在装配层（底栏不依赖设置页是否挂载）', async () => {
  // 用户实测：用 /soul confirm 确认人设变更后（宿主已写盘，配置文件正确），
  // 底栏「个性化已启用 · 人设名」仍显示旧值。
  //
  // 根因：三条刷新路径（setInterval / focus / visibilitychange）**全部注册在
  // SoulSettings 组件内** —— 设置页没挂载时它们都不存在，底栏读的 store 无人刷新。
  // 底栏是常驻组件，其数据链路不该依赖另一个组件的生命周期。
  //
  // 这里断言三件事：
  //   ① 定时器只在装配层注册（全客户端仅一处 setInterval）
  //   ② 装配层注册了页面级事件监听（focus / visibilitychange）
  //   ③ 设置页不再自己起定时器，只同步「暂停标记」
  const world = await boot()
  // ① 装配期即已注册（boot 会执行 ctx.effect）
  const intervals = timerQueue.filter((t) => t.repeat === true)
  assert.ok(intervals.length >= 1, '装配层应注册轮询定时器（interval）')

  // ② 事件监听挂在 window/document 上（而非仅在设置页组件内）
  //    测试台的 window/document stub 记录了 addEventListener 调用
  assert.ok(
    world.captured.events.window.includes('focus'),
    '装配层应监听 window focus（切回窗口立即刷新，不必等下一个轮询周期）'
  )
  assert.ok(
    world.captured.events.document.includes('visibilitychange'),
    '装配层应监听 document visibilitychange'
  )

  // ③ 设置页只同步暂停标记：不打开它时轮询照常，打开且编辑时暂停
  const before = world.controller.paused
  assert.equal(before, false, '初始不应处于暂停态')
  const tree = await renderSettings(world)
  // 渲染设置页后（无改动）仍不应暂停
  assert.equal(world.controller.paused, false, '无未保存编辑时不应暂停轮询')

  // ④ 暂停语义：置位后 canRefresh 应为 false（编辑中不被远端覆盖）
  world.controller.paused = true
  assert.equal(world.controller.canRefresh(), false, 'paused 时不应允许刷新')
  world.controller.paused = false
  assert.equal(world.controller.canRefresh(), true, '复位后应恢复刷新')

  // ⑤ 卸载复位：设置页卸载时必须把 paused 复原，否则**底栏永久停摆** ——
  //    这正是本次 bug 的镜像形态（一个组件的生命周期管住了常驻组件的刷新）。
  //    这条是判断力验证补出来的：变异「卸载时不复位 paused」首轮漏网，
  //    同时暴露了测试台缺口（垫片原先只在依赖变化时跑清理，卸载时从不执行）。
  const w2 = await boot()
  await renderSettings(w2)
  w2.controller.paused = true      // 模拟「编辑中被卸载」这一最坏情形
  w2.runtime.unmount()
  assert.equal(
    w2.controller.paused,
    false,
    '设置页卸载后必须复位 paused（否则外部轮询永久停摆，底栏不再刷新）'
  )
})

await check('C21 header 人设标签展示当前人设，未匹配时显示「自定义」', async () => {
  // 需求：会话 header 必须回答「现在用的是哪套人设」（0.9.0-h 起该标签在 header）。
  // 此前只有匹配到预设才缀名字，手改过特质后留空 —— 等于没回答。
  // 现在：匹配到预设显示预设名，否则显示「自定义」。
  const personaLib = (activeName) => ({
    ok: true,
    personas: {
      苏格拉底式提问者: {
        style: 'professional', builtin: true, headingLists: 'default', emoji: 'default',
        tables: 'default', replyLength: 'normal', customInstructions: ''
      },
      极简主义者: { style: 'efficient', builtin: true }
    },
    activeName
  })

  // ① 匹配到预设 ⇒ 缀预设名
  const w1 = await boot({}, personaLib('苏格拉底式提问者'))
  // 会话作用域端点：没有会话覆盖 ⇒ source 'global'，人设名取全局匹配结果。
  // 不 mock 的话请求失败 ⇒ 标签显示「会话状态未知」，把断言冲掉。
  w1.routes['/api/soul/session-scope/current'] = () => ({
    ok: true, sessionId: 'session-abc', workspaceId: null, override: null,
    source: 'global', activePersona: '苏格拉底式提问者', globalPersona: '苏格拉底式提问者'
  })
  // 人设列表由**设置页组件挂载后的 refresh** 拉取（apply 阶段只拉 config）。
  // 快捷开关单独渲染不会触发它 —— 先渲染一次设置页把人设灌进 store，
  // 否则下面读到的 activePersona 恒为 null（此前踩过：断言读到「自定义」）。
  await renderSettings(w1)
  const btn1 = await w1.runtime.settle(personaLabelElement(w1))
  const name1 = findAll(btn1, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-session-persona-label-name'))
  assert.equal(name1.length, 1, `启用时应有一个人设名节点，实际 ${name1.length}`)
  assert.ok(
    textOf(name1[0]).includes('苏格拉底式提问者'),
    `匹配到预设时应显示预设名，实际：「${textOf(name1[0])}」`
  )

  // ② 未匹配（手改过特质）⇒ 显示「自定义」，不能留空
  const w2 = await boot({}, personaLib(null))
  w2.routes['/api/soul/session-scope/current'] = () => ({
    ok: true, sessionId: 'session-abc', workspaceId: null, override: null,
    source: 'global', activePersona: null, globalPersona: null
  })
  await renderSettings(w2)
  const btn2 = await w2.runtime.settle(personaLabelElement(w2))
  const name2 = findAll(btn2, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-session-persona-label-name'))
  assert.equal(name2.length, 1, '未匹配时也应有人设名节点（回退为「自定义」）')
  assert.ok(
    textOf(name2[0]).includes(w2.dicts.zh['quick.custom']),
    `未匹配时应显示「${w2.dicts.zh['quick.custom']}」，实际：「${textOf(name2[0])}」`
  )

  // ③ 关闭个性化 ⇒ 整块人设名不显示（此刻人设不生效，挂名字会误导）
  const w3 = await boot({}, personaLib('苏格拉底式提问者'))
  // 关闭个性化：必须让 GET 与 POST 都返回 enabled:false —— boot 的 configPayload
  // 只展开进 GET 的响应，POST 分支仍是 {...CONFIG}（enabled:true），
  // 直接 boot({enabled:false}) 会被后续 refresh 覆盖回 true（此前踩过）。
  const disabledConfig = { ...CONFIG, enabled: false }
  w3.routes['/api/soul/config'] = (call) => (call.method === 'GET'
    ? { ok: true, config: { ...disabledConfig }, configError: null, deliveryWarning: null }
    : { ok: true, config: { ...disabledConfig }, changed: [] })
  await renderSettings(w3)
  w3.controller.store.update((s) => { s.enabled = false })
  const btn3 = await w3.runtime.settle(quickToggleElement(w3))
  const name3 = findAll(btn3, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-quick-toggle-name'))
  assert.equal(name3.length, 0, '关闭个性化时不应显示人设名')
})

await check('C20 点叠层侧边卡只翻页、不翻面（整面点击必须限定当前卡）', async () => {
    // 用户实测 bug：点侧边卡切换下一个人设后，新当前卡直接以【背面】出现。
    // 根因：整面翻面的 onClick 挂在了【所有卡】的正面 face 上 —— 点侧边卡时，
    // 事件先冒泡到它的 face onClick（setFlippedName(侧边卡名)），再冒泡到卡片的
    // go() 翻页 ⇒ 翻页后它成了当前卡 ⇒ flippedName === 它 ⇒ 一上来就是背面。
    // 修法：face 的 onClick 限定 current；cursor:pointer 同理只给当前卡。
    const world = await boot({}, {
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        极简主义者: { style: 'efficient', builtin: true },
        资深架构师: { style: 'professional', headingLists: 'more', builtin: true }
      },
      activeName: null
    })
    const closed = await renderSettings(world)
    const trigger = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))
    await trigger[0].props.onClick()
    const tree = await renderSettings(world)

    // ① 叠层侧边卡的正面 face 不得挂 onClick（否则点击会先翻面再翻页）
    const side = findAllByClass(tree, 'soul-persona-card')
      .find((c) => c.props['data-current'] === 'false' && typeof c.props.onClick === 'function')
    assert.ok(side, '前置条件：应存在可点的叠层侧边卡')
    const sideFront = findAll(side, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-front'))
    assert.equal(
      Boolean(sideFront[0] && sideFront[0].props.onClick),
      false,
      '叠层侧边卡的正面不得挂翻面 onClick（会与翻页冲突，导致新当前卡以背面出现）'
    )
    // ② 点它 ⇒ 只翻页
    await side.props.onClick()
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
    const after = await renderSettings(world)
    const cur = findAllByClass(after, 'soul-persona-card').filter((c) => c.props['data-current'] === 'true')
    assert.equal(cur.length, 1, '翻页后应恰好一张当前卡')
    assert.equal(cur[0].props['data-flipped'], 'false', '翻页后新当前卡必须是正面（bug 症状：直接背面）')
    // ③ 当前卡的正面仍必须可点翻面（修复不能把功能一并去掉）
    const curFront = findAll(cur[0], (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-front'))
    assert.ok(curFront[0] && typeof curFront[0].props.onClick === 'function', '当前卡正面应保留整面点击翻面')
    // ④ 翻到背面后，正面的整面点击必须撤掉（否则背面点击会再次触发翻面回调）
    await curFront[0].props.onClick()   // 翻到背面
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
    const flippedTree = await renderSettings(world)
    const flippedCard = findAllByClass(flippedTree, 'soul-persona-card').find((c) => c.props['data-flipped'] === 'true')
    assert.ok(flippedCard, '前置条件：应有一张卡处于背面')
    const flippedFront = findAll(flippedCard, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-front'))
    assert.equal(
      Boolean(flippedFront[0] && flippedFront[0].props.onClick),
      false,
      '背面状态下正面不得再挂整面点击（否则会重复触发翻面）'
    )
    // ⑤ 卡背整面点击=返回正面（与正面「整面点击翻到背面」对称）
    const backFace = findAll(flippedCard, (n) => typeof n.props?.className === 'string' && String(n.props.className).includes('soul-persona-face-back'))
    assert.ok(backFace[0] && typeof backFace[0].props.onClick === 'function', '卡背应整面可点返回')
    // ⑥ 但拖选文字时不得返回：模拟一个非折叠选区
    const realGetSelection = globalThis.getSelection
    try {
      globalThis.getSelection = () => ({ isCollapsed: false, toString: () => '选中的指令文本' })
      backFace[0].props.onClick()
      for (let i = 0; i < 4; i++) await new Promise((r) => drainTick(r))
      const stillFlipped = findAllByClass(await renderSettings(world), 'soul-persona-card').filter((c) => c.props['data-flipped'] === 'true')
      assert.equal(stillFlipped.length, 1, '拖选文字时不得翻回正面（否则一选就跳走）')
      // ⑦ 无选区时点击 ⇒ 正常返回
      globalThis.getSelection = () => ({ isCollapsed: true, toString: () => '' })
      backFace[0].props.onClick()
      for (let i = 0; i < 4; i++) await new Promise((r) => drainTick(r))
      const afterBack = findAllByClass(await renderSettings(world), 'soul-persona-card').filter((c) => c.props['data-flipped'] === 'true')
      assert.equal(afterBack.length, 0, '无选区时点卡背应返回正面')
    } finally {
      if (realGetSelection === undefined) delete globalThis.getSelection
      else globalThis.getSelection = realGetSelection
    }
  })

  await check('C18 展开「人设预设」时自动定位到当前生效的那张（而不是永远第 1 张）', async () => {
    // 需求背景：卡片一次只展示一张，内置项排在前面，生效项（尤其是自建）往往在后面。
    // 若固定从第 1 张开始，用户点开分组后要翻好几下才能看到自己在用哪个。
    //
    // 这里用**行为**验证（不看源码）：生效项排在第 2 位 ⇒ 展开后应直接停在 2 / 2。
    const personaLib = {
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        我的自建: { style: 'roast', emoji: 'more' }
      },
      activeName: '我的自建'   // ← 生效项是第 2 个（内置排前面）
    }
    const open = async (w) => {
      const closed = await renderSettings(w)
      const trigger = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(w.dicts.zh['group.personas']))
      await trigger[0].props.onClick()
      return renderSettings(w)
    }
    // ① 展开即定位到生效项
    const w1 = await boot({}, personaLib)
    const t1 = await open(w1)
    assert.equal(
      textOf(findAllByClass(t1, 'soul-persona-card-pos')[0]),
      '2 / 2',
      '展开后应定位到生效项（第 2 张），而不是停在首张'
    )
    // ② 定位的是**生效项本身**，不是碰巧的末张 —— 换个生效项再验一次
    const w2 = await boot({}, {
      ok: true,
      personas: personaLib.personas,
      activeName: '苏格拉底式提问者'   // ← 生效项改成第 1 个
    })
    const t2 = await open(w2)
    assert.equal(
      textOf(findAllByClass(t2, 'soul-persona-card-pos')[0]),
      '1 / 2',
      '生效项换到第 1 个时应定位到 1 / 2（证明是按生效项定位，而不是恒取末张）'
    )
    // ③ 无生效项（都不匹配）时退回首张 —— 总要给个确定落点
    const w3 = await boot({}, { ok: true, personas: personaLib.personas, activeName: null })
    const t3 = await open(w3)
    assert.equal(
      textOf(findAllByClass(t3, 'soul-persona-card-pos')[0]),
      '1 / 2',
      '没有生效项时应退回第 1 张'
    )
    // ④ 手动翻页后**不能被轮询拽回** —— 展开期间刷新 personas 不应重置位置
    //    （实现上用 autoPositionedRef 记住「本次展开已定位过」）
    const moved = await (async () => {
      const nav = findAllByClass(t1, 'soul-persona-navbtn')
      await nav[0].props.onClick()   // 生效项在末张 ⇒ 点「上一张」翻到首张
      return renderSettings(w1)
    })()
    assert.equal(
      textOf(findAllByClass(moved, 'soul-persona-card-pos')[0]),
      '1 / 2',
      '手动翻页后应停在 1 / 2'
    )
    // 触发一次「轮询刷新 personas」（内容不变）后位置必须还在 1 / 2
    await w1.controller.fetchPersonas?.()
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
    const afterRefresh = await renderSettings(w1)
    assert.equal(
      textOf(findAllByClass(afterRefresh, 'soul-persona-card-pos')[0]),
      '1 / 2',
      '展开期间轮询刷新不应把手动翻到的位置拽回生效项'
    )
    // ⑤ 折叠再展开 ⇒ 重新定位回生效项（需求原文：「每次点击开」都要展示当前使用的）
    const collapsed = await renderSettings(w1)
    const trigger2 = findAll(collapsed, (n) => n.type === 'button' && textOf(n).includes(w1.dicts.zh['group.personas']))
    await trigger2[0].props.onClick()   // 折叠
    await renderSettings(w1)
    const reopened = await open(w1)
    assert.equal(
      textOf(findAllByClass(reopened, 'soul-persona-card-pos')[0]),
      '2 / 2',
      '折叠后再次展开应重新定位到生效项'
    )
    // ⑥ **展开时数据尚未就绪**（personas 仍是 null）不得抛错 —— 等数据到了再定位。
    //    这条专防「去掉空值守卫」：无守卫时 personaNames 为 null，
    //    `null.indexOf(...)` 会抛 TypeError，直接把设置页渲染打断。
    //    桩用一个**永不 resolve** 的 promise 把 personas 钉在「加载中」。
    const w4 = loadClient({
      '/api/soul/config': (call) => (call.method === 'GET' ? { ok: true, config: { ...CONFIG } } : { ok: true, config: { ...CONFIG }, changed: [] }),
      '/api/soul/config/reset': () => ({ ok: true, config: { ...CONFIG }, changed: [], backupPath: null }),
      '/api/soul/personas': () => new Promise(() => {}),
      '/api/soul/prompt': () => ({ ok: true, prompt: 'P', enabled: true })
    })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    assert.equal(
      w4.controller.store.getSnapshot().personas,
      null,
      '前置条件：personas 应停在加载中（null）'
    )
    const closed4 = await renderSettings(w4)
    const trigger4 = findAll(closed4, (n) => n.type === 'button' && textOf(n).includes(w4.dicts.zh['group.personas']))
    await trigger4[0].props.onClick()
    const loadingTree = await renderSettings(w4)   // 不应抛错
    assert.ok(loadingTree, '展开时数据未就绪不应导致渲染失败')
    assert.equal(
      findAllByClass(loadingTree, 'soul-persona-card-pos').length,
      0,
      '数据未就绪时不应出现位置指示（此时还没有任何卡片）'
    )
    // ⑦ 更刁的组合：**personas 加载中（null）但 activePersona 已有值**。
    //    真实场景：先应用过某个预设（配置与它匹配），随后刷新页面 —— 配置先到、
    //    预设列表还在路上。此时若去掉 `!personaNames` 守卫，
    //    `personaNames.indexOf(...)` 会对 null 调用而抛 TypeError，直接打断设置页渲染。
    //    （上面 ⑥ 的桩里 activePersona 为 null，走的是 `: -1` 分支，覆盖不到这一条。）
    const w5 = loadClient({
      // 配置与桩里那个预签名一致 ⇒ 宿主会回报 activeName
      '/api/soul/config': (call) => (call.method === 'GET' ? { ok: true, config: { ...CONFIG } } : { ok: true, config: { ...CONFIG }, changed: [] }),
      '/api/soul/config/reset': () => ({ ok: true, config: { ...CONFIG }, changed: [], backupPath: null }),
      '/api/soul/personas': () => new Promise(() => {}),
      '/api/soul/prompt': () => ({ ok: true, prompt: 'P', enabled: true })
    })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    // 直接往 store 里塞一个非空 activePersona，复刻「配置先到、预设列表未到」
    w5.controller.store.update((s) => { s.activePersona = '苏格拉底式提问者' })
    for (let i = 0; i < 4; i++) await new Promise((r) => drainTick(r))
    const closed5 = await renderSettings(w5)
    const trigger5 = findAll(closed5, (n) => n.type === 'button' && textOf(n).includes(w5.dicts.zh['group.personas']))
    await trigger5[0].props.onClick()
    const tree5 = await renderSettings(w5)   // ← 去掉守卫时这里会抛 TypeError
    assert.ok(tree5, '预设列表加载中但已有生效人设时，展开分组不应抛错')
    assert.equal(
      findAllByClass(tree5, 'soul-persona-card-pos').length,
      0,
      '预设列表未就绪时不应出现位置指示'
    )
  })

  await check('C17 应用预设成功后清掉上一轮的失败提示', async () => {
    // 该端点不返回 deliveryWarning；此前不清 error ⇒ 上一轮保存失败过的红色提示
    // 会一直挂在设置页上，即使随后切预设成功。
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET' ? { ok: true, config: { ...CONFIG } } : false)
    const failed = await world.controller.saveConfig({ style: 'casual' })
    assert.equal(failed, undefined, '前置条件：保存失败应返回 undefined')
    assert.equal(world.controller.store.getSnapshot().error, 'boom', '前置条件：失败原因应写进 store')
    world.routes['/api/soul/personas/use'] = () => ({ ok: true, config: { ...CONFIG }, changed: ['style'], invalid: [] })
    await world.controller.usePersona('任意')
    assert.equal(world.controller.store.getSnapshot().error, null, '应用预设成功后不得残留上一轮的失败提示')
  })

  // ==================== 插件详情页「变更记录」区块（0.8.1 双入口）====================
  //
  // 0.8.1 起变更记录的主入口是宿主插件详情页（plugins.detail.section 槽位），
  // 设置页只留一行指引。渲染组件是 SoulHistorySection，判据是
  // subject.kind === 'bundle' && subject.pkg.name === 'dsh-soul'——
  // 所以这里的渲染语境是「详情页」：挂载即拉取（不再有「展开才拉」），
  // subject 不是 dsh-soul 时必须渲染 null（槽位契约原话）。

  /** 详情页槽位（plugins.detail.section）与它的渲染辅助。 */
  function detailSectionOf(world) {
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'plugins.detail.section')
    assert.ok(slot, '未注册 plugins.detail.section 槽位')
    assert.equal(slot.options.id, 'soul-detail-history', '详情页区块的 id 必须是 soul-detail-history')
    return slot
  }
  /** 渲染详情页区块。subject 模拟宿主 PackageDetail 的 bundle 形态（packageRef）；
   *  subject 缺省才补默认值 —— 显式传 null 必须原样传入（判据要吃得到）。 */
  async function renderDetail(world, subject) {
    const slot = detailSectionOf(world)
    const props = slot.options.inject()
    const store = props.hooks.soulController
    const useSoulController = (selector) => {
      const [, force] = world.runtime.React.useState(0)
      world.runtime.React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [])
      return selector(store.getSnapshot())
    }
    const pkg = subject === undefined
      ? { kind: 'bundle', pkg: { name: 'dsh-soul', installed: true, enabled: true, rows: [] } }
      : subject
    return world.runtime.settle({
      type: slot.component,
      props: { ...props, useSoulController, t: (key, params) => interpolate((world.dicts?.zh || {})[key] ?? key, params), subject: pkg }
    })
  }
  /** 渲染 + 排空异步（挂载拉取与随后的 setState 都要跑完）。 */
  async function renderDetailSettled(world, subject) {
    await renderDetail(world, subject)
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    return await renderDetail(world, subject)
  }

  /** 造一条服务端形状的变更记录（before/after 只装变化字段，personas 恒三段）。 */
  function historyEntry(over) {
    return {
      v: 1,
      id: 'e-0',
      at: new Date().toISOString(),
      source: 'web',
      action: 'save',
      configHash: 'h',
      before: {},
      after: {},
      personas: { added: [], updated: [], removed: [] },
      ...over
    }
  }
  /** 唯一的成功绿字（`.soul-saved-notice`）的文案。 */
  function savedNoticeOf(tree) {
    const hits = findAllByClass(tree, 'soul-saved-notice')
    assert.equal(hits.length, 1, `期望恰好一条成功提示，实际 ${hits.length} 条`)
    return textOf(hits[0])
  }

  await check('C24 变更记录详情页：subject 判据、挂载即拉取、按记录渲染时间/来源/字段', async () => {
    const entries = [
      historyEntry({
        id: 'aaa-1',
        at: new Date(Date.now() - 90 * 1000).toISOString(),
        before: { bio: '旧介绍', style: 'professional' },
        after: { bio: '', style: 'humorous' }
      }),
      historyEntry({
        id: 'bbb-2',
        at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        source: 'command',
        action: 'set',
        personas: { added: ['头脑风暴伙伴'], updated: [], removed: [{ name: '极简主义者', entry: { style: 'efficient' } }] },
        workspaces: {
          added: [{ workspaceId: 'ws-new', override: { style: 'casual' } }],
          updated: [{ workspaceId: 'ws-re', before: { style: 'casual' }, after: { style: 'roast' } }],
          removed: [{ workspaceId: 'ws-gone', override: { style: 'efficient' } }]
        }
      }),
      // 刻意给一条「未来」的记录：服务端时钟略快或本机时钟回拨时真的会出现。
      // 时间差算出来是负数，显示「-1 分钟前」会让人以为记录坏了。
      historyEntry({
        id: 'ccc-3',
        at: new Date(Date.now() + 30 * 1000).toISOString(),
        source: 'persona',
        action: 'use',
        label: '苏格拉底式提问者',
        before: { style: 'professional' },
        after: { style: 'casual' }
      }),
      // 导入包：服务端仍记 source: 'web'，但徽标必须和手动网页保存分开
      historyEntry({
        id: 'ddd-4',
        source: 'web',
        action: 'import',
        personas: { added: ['导入的预设'], updated: [], removed: [] }
      })
    ]
    const world = await boot()
    const calls = []
    world.routes['/api/soul/history'] = (call) => {
      calls.push(call)
      // 上限刻意不取 200：写死数字的实现在这条断言下会立刻露馅。
      // （「最多保留 200 条」是一句会被人当真的承诺，客户端只能转述服务端说的话。）
      return { ok: true, entries, max: 50, warning: null }
    }
    const zh = world.dicts.zh

    // ① subject 判据：别的插件详情页 / 非 bundle 形态必须渲染 null（槽位契约）
    for (const bad of [
      null,
      { kind: 'item', pkg: { name: 'dsh-soul' } },
      { kind: 'row', pkg: { name: 'dsh-soul' } },
      { kind: 'bundle', pkg: { name: 'dsh-other-plugin' } }
    ]) {
      const tree = await renderDetail(world, bad)
      assert.equal(findAllByClass(tree, 'soul-detail-history').length, 0,
        `subject=${JSON.stringify(bad)} 不得渲染变更记录区块`)
    }
    assert.equal(calls.length, 0, '未渲染自己详情页时不得请求 /api/soul/history')

    // ② 挂载 ⇒ 立即以 GET 拉取（详情页本来就是「专门来看记录」才打开的页面）
    const tree = await renderDetailSettled(world)
    assert.equal(calls.length, 1, '挂载详情页区块应恰好拉取一次')
    assert.equal(calls[0].method, 'GET', '拉取变更记录必须用 GET')
    assert.equal(calls[0].path, '/api/soul/history', '拉取路径必须是 /api/soul/history')

    // ③ 顶部计数：上限由服务端带回，客户端不写死
    assert.equal(textOf(findAllByClass(tree, 'soul-detail-history-count')[0]),
      zh['history.summary'].replace('{count}', '4').replace('{max}', '50'),
      '计数行必须用服务端带回的条数与条数上限')

    // ④ 每条行摘要：相对时间 · 来源 · 涉及字段（字段名复用设置页既有文案）
    const items = findAllByClass(tree, 'soul-history-item')
    assert.equal(items.length, 4, `应渲染 4 条记录，实际 ${items.length}`)
    assert.equal(textOf(findAllByClass(items[0], 'soul-history-time')[0]), '1 分钟前')
    assert.equal(textOf(findAllByClass(items[0], 'soul-history-source')[0]), zh['history.source.web'])
    assert.equal(textOf(findAllByClass(items[0], 'soul-history-fields')[0]),
      zh['history.fields'].replace('{fields}', `${zh['field.bio']}、${zh['field.style']}`))
    assert.equal(items[0].props['data-source'], 'web', '行上带来源标识，供按来源取样式')
    assert.equal(textOf(findAllByClass(items[1], 'soul-history-time')[0]), '3 小时前')
    assert.equal(textOf(findAllByClass(items[1], 'soul-history-fields')[0]),
      zh['history.fields'].replace('{fields}', [
        zh['history.personasAdded'].replace('{names}', '头脑风暴伙伴'),
        zh['history.personasRemoved'].replace('{names}', '极简主义者'),
        zh['history.workspacesBound'].replace('{names}', 'ws-new'),
        zh['history.workspacesUnbound'].replace('{names}', 'ws-gone'),
        zh['history.workspacesRebound'].replace('{names}', 'ws-re')
      ].join('、')),
      '预设事件与工作区绑定事件都必须出现在折叠摘要里，不能只记字段差分')
    assert.equal(textOf(findAllByClass(items[2], 'soul-history-time')[0]), zh['history.timeJustNow'],
      '时间差为负（时钟回拨/服务端稍快）必须归入「刚刚」，不能显示「-1 分钟前」')
    // ④b label（预设名）必须出现在折叠摘要里 —— 不然「应用预设 · 风格」答不了「应用的是什么」；
    // 且拼在字段列表**之前**（先说什么预设，再说动了哪些字段，阅读顺序和提问顺序一致）。
    assert.equal(textOf(findAllByClass(items[2], 'soul-history-fields')[0]),
      zh['history.fields'].replace('{fields}',
        `${zh['history.labelSuffix'].replace('{label}', '苏格拉底式提问者')}、${zh['field.style']}`),
      '应用预设的记录必须在摘要里带预设名')
    // ④c 导入记录（source: 'web', action: 'import'）必须有独立来源徽标，不能混进「网页保存」
    assert.equal(textOf(findAllByClass(items[3], 'soul-history-source')[0]), zh['history.source.import'],
      '导入预设包的记录必须显示独立的导入来源徽标')

    // ⑤ 拉取失败必须留下痕迹：否则永远停在「加载中」，与「真的没有记录」无从区分
    const bad = await boot()
    bad.routes['/api/soul/history'] = () => false
    const badTree = await renderDetailSettled(bad)
    const badErrors = findAllByClass(badTree, 'soul-error').map(textOf)
    assert.equal(badErrors.length, 1, `拉取失败应在这个区块里显示一条错误，实际 ${badErrors.length} 条`)
    assert.equal(badErrors[0], bad.dicts.zh['history.loadFailed'].replace('{reason}', 'boom'))
    // 计数行也得交代状态：失败时不能还挂着「最近 N 条」装作一切正常
    assert.equal(textOf(findAllByClass(badTree, 'soul-detail-history-count')[0]),
      bad.dicts.zh['accordion.loadFailed'], '失败时计数行必须显示「加载失败」')
  })

  await check('C25 变更记录展开：原值→新值、空值占位、预设/工作区事件明细与恢复入口', async () => {
    const entries = [
      historyEntry({
        id: 'ct-1',
        at: new Date(Date.now() - 30 * 1000).toISOString(),
        // 刻意凑齐五种取值形态：枚举（要查词典）、被清空的文本（要显示「（空）」）、
        // 布尔（要显示「已开启/未开启」而不是 true/false）、**只出现在 before 里的键**
        //（「字段被删掉」的唯一表达方式，只遍历 after 的实现会把它整行漏掉 ——
        // 而漏掉的那一行恰是「谁把我的职业删了」），以及**枚举外的取值**。
        // 最后这种：配置文件被手工改坏时真的会出现（`trailSpeed: 'turbo'`），
        // 必须原样显示 —— 若不加 HISTORY_ENUM_VALUES 白名单就直接查词典，
        // `t('trail.speed.turbo')` 会渲染成裸键名，比显示原始值更难懂。
        before: { bio: '旧介绍', style: 'professional', requireToolConfirmation: false, occupation: '工程师', trailSpeed: 'slow' },
        after: { bio: '', style: 'humorous', requireToolConfirmation: true, trailSpeed: 'turbo' }
      }),
      historyEntry({
        id: 'ct-2',
        at: new Date(Date.now() - 30 * 1000).toISOString(),
        source: 'command',
        action: 'deletePreset',
        personas: { added: [], updated: [], removed: [{ name: '极简主义者', entry: { style: 'efficient' } }] }
      }),
      historyEntry({
        id: 'ct-3',
        at: new Date(Date.now() - 30 * 1000).toISOString(),
        source: 'web',
        action: 'savePreset',
        personas: {
          added: ['新建预设'],
          updated: [{ name: '幽默预设', entry: { style: 'efficient' } }],
          removed: []
        },
        workspaces: {
          added: [{ workspaceId: 'ws-new', override: { style: 'casual', __persona: '幽默风趣' } }],
          updated: [{
            workspaceId: 'ws-re',
            before: { __persona: '极简主义者', style: 'efficient' },
            after: { __persona: '资深架构师', style: 'professional' }
          }],
          removed: [{ workspaceId: 'ws-gone', override: { style: 'roast' } }]
        }
      })
    ]
    const world = await boot()
    world.routes['/api/soul/history'] = () => ({ ok: true, entries, max: 200, warning: null })
    const zh = world.dicts.zh
    let tree = await renderDetailSettled(world)

    // ① 默认不收开任何一行：20 条全铺开会比详情页还长
    assert.equal(findAllByClass(tree, 'soul-history-detail').length, 0, '默认不得展开任何一条记录')
    // 横向时间线：每个节点带轴线圆点，选中态高亮，详情面板在横轴下方独立铺开
    const timelineItems = findAllByClass(tree, 'soul-history-item')
    assert.equal(findAllByClass(tree, 'soul-history-axis').length, timelineItems.length, '每个节点都应有时间轴圆点')
    assert.equal(findAllByClass(tree, 'soul-history-dot').length, timelineItems.length, '节点圆点不得缺失')
    // ② 「恢复此预设」只给删过预设的那条 —— 别的记录点它无事可做
    const restoreButtons = findAllByClass(tree, 'soul-history-action')
      .filter((n) => textOf(n) === zh['history.restorePreset'])
    assert.equal(restoreButtons.length, 1, `「恢复此预设」应只出现在删过预设的记录上，实际 ${restoreButtons.length} 个`)

    // ③ 展开第一条 ⇒ 逐字段「原值 → 新值」
    const mainOf = (index) => {
      const items = findAllByClass(tree, 'soul-history-item')
      const hit = findAllByClass(items[index], 'soul-history-item-main')
      assert.equal(hit.length, 1, '每条记录应恰好一个可展开主体')
      return hit[0]
    }
    await mainOf(0).props.onClick()
    tree = await renderDetail(world)
    const active = findAllByClass(tree, 'soul-history-item-active')
    assert.equal(active.length, 1, '展开的节点应高亮为选中态')
    assert.equal(findAllByClass(active[0], 'soul-history-detail').length, 0,
      '展开明细应在横轴下方独占整行，不塞回窄节点卡里')
    const rows = findAllByClass(tree, 'soul-history-diff-row')
    assert.equal(rows.length, 5, `第一条应展开出 5 个字段，实际 ${rows.length}`)
    const rowOf = (label) => {
      const hit = rows.filter((r) => textOf(findAllByClass(r, 'soul-history-diff-field')[0]) === label)
      assert.equal(hit.length, 1, `应恰好一行「${label}」`)
      return hit[0]
    }
    const styleRow = rowOf(zh['field.style'])
    // 「展开即全文」：值放在 .soul-history-diff-value 里，块前有 .soul-history-diff-tag 标「原值/新值」
    const cellOf = (row, side) => {
      const cells = findAllByClass(row, 'soul-history-diff-cell')
      assert.equal(cells.length, side === 'from' ? 2 : 2, `展开行应有两块（原值/新值），实际 ${cells.length}`)
      const index = side === 'from' ? 0 : 1
      assert.equal(cells[index].props['data-side'], side, '原值/新值块应带 data-side 标记以区分样式')
      assert.equal(textOf(findAllByClass(cells[index], 'soul-history-diff-tag')[0]),
        zh[side === 'from' ? 'history.field.from' : 'history.field.to'],
        `值块前必须有「${side === 'from' ? '原值' : '新值'}」标签 —— 光靠位置分不清哪边是原值`)
      return findAllByClass(cells[index], 'soul-history-diff-value')[0]
    }
    assert.equal(textOf(cellOf(styleRow, 'from')), zh['style.professional'])
    assert.equal(textOf(cellOf(styleRow, 'to')), zh['style.humorous'])
    const bioRow = rowOf(zh['field.bio'])
    assert.equal(textOf(cellOf(bioRow, 'from')), '旧介绍')
    assert.equal(textOf(cellOf(bioRow, 'to')), zh['history.valueEmpty'],
      '被清空的字段必须显示「（空）」而不是留白 —— 留白会被读成渲染坏了')
    // ④ 布尔字段画的是「已开启/未开启」，不是 true/false
    const toolRow = rowOf(zh['field.toolConfirm'])
    assert.equal(textOf(cellOf(toolRow, 'from')), zh['accordion.off'])
    assert.equal(textOf(cellOf(toolRow, 'to')), zh['accordion.on'])
    // ⑤ 只出现在 before 里的键（字段被删掉）也必须占一行，新值那侧显示「（空）」
    const occRow = rowOf(zh['field.occupation'])
    assert.equal(textOf(cellOf(occRow, 'from')), '工程师')
    assert.equal(textOf(cellOf(occRow, 'to')), zh['history.valueEmpty'],
      '只在 before 里出现的字段必须照常占一行 —— 否则「谁把我这一项删了」就永远查不到')
    // ⑦ 枚举外的取值原样显示（查词典前必须先过取值白名单）
    const speedRow = rowOf(zh['trail.speed'])
    assert.equal(textOf(cellOf(speedRow, 'from')), zh['trail.speed.slow'])
    assert.equal(textOf(cellOf(speedRow, 'to')), 'turbo',
      '枚举外的取值必须原样显示 —— 直接查词典会渲染成裸键名 `trail.speed.turbo`')

    // ⑧ 展开第二条：预设事件是结构化行，并**取代**第一条的展开（同时只展开一行）
    await mainOf(1).props.onClick()
    tree = await renderDetail(world)
    const eventRows = () => findAllByClass(tree, 'soul-history-diff-row')
    const eventRowOf = (label) => {
      const hit = eventRows().filter((r) => textOf(findAllByClass(r, 'soul-history-diff-field')[0]) === label)
      assert.equal(hit.length, 1,
        `应恰好一行「${label}」，实际 ${JSON.stringify(eventRows().map((r) => textOf(findAllByClass(r, 'soul-history-diff-field')[0])))}`)
      return hit[0]
    }
    const eventCellOf = (row, side) => {
      const hit = findAllByClass(row, 'soul-history-diff-cell').filter((c) =>
        textOf(findAllByClass(c, 'soul-history-diff-tag')[0]) === zh[side === 'from' ? 'history.field.from' : 'history.field.to'])
      assert.equal(hit.length, 1, `应有一块「${side === 'from' ? '原值' : '新值'}」`)
      return textOf(findAllByClass(hit[0], 'soul-history-diff-value')[0])
    }
    const removedRow = eventRowOf(zh['history.personasRemoved'].replace('{names}', '极简主义者'))
    assert.equal(eventCellOf(removedRow, 'from'), zh['style.efficient'], '删除预设应展示被删预设的原内容摘要')
    assert.equal(eventCellOf(removedRow, 'to'), zh['history.valueEmpty'], '删除预设的新值侧应为（空）')
    assert.equal(eventRows().length, 1,
      '展开第二条时第一条必须收起 —— 同时摊开多行会让区块长度不可控')

    // ⑨ 展开第三条：工作区三段 + 预设新增/覆盖都铺成结构化明细，撤销前能核对具体变化
    await mainOf(2).props.onClick()
    tree = await renderDetail(world)
    const sep = zh['common.listSep']
    const boundRow = eventRowOf(zh['history.workspacesBound'].replace('{names}', 'ws-new'))
    assert.equal(eventCellOf(boundRow, 'to'),
      `${zh['field.style']}：${zh['style.casual']}${sep}${zh['history.field.personaRef']}：幽默风趣`,
      '绑定工作区应列出新覆盖内容与所绑定的预设')
    assert.equal(findAllByClass(boundRow, 'soul-history-diff-cell').length, 1, '新增事件不得编造原值块')
    const reboundRow = eventRowOf(zh['history.workspacesRebound'].replace('{names}', 'ws-re'))
    assert.equal(eventCellOf(reboundRow, 'from'),
      `${zh['history.field.personaRef']}：极简主义者${sep}${zh['field.style']}：${zh['style.efficient']}`)
    assert.equal(eventCellOf(reboundRow, 'to'),
      `${zh['history.field.personaRef']}：资深架构师${sep}${zh['field.style']}：${zh['style.professional']}`,
      '改绑工作区必须能核对「从哪个预设/覆盖改成了什么」')
    const unboundRow = eventRowOf(zh['history.workspacesUnbound'].replace('{names}', 'ws-gone'))
    assert.equal(eventCellOf(unboundRow, 'from'), `${zh['field.style']}：${zh['style.roast']}`)
    assert.equal(eventCellOf(unboundRow, 'to'), zh['history.valueEmpty'])
    const addedRow = eventRowOf(zh['history.personasAdded'].replace('{names}', '新建预设'))
    assert.equal(findAllByClass(addedRow, 'soul-history-diff-cell').length, 0,
      '历史只记新增预设的名字，不得编造新内容')
    const updatedRow = eventRowOf(zh['history.personasUpdated'].replace('{names}', '幽默预设'))
    assert.equal(eventCellOf(updatedRow, 'from'), zh['style.efficient'])
    assert.equal(findAllByClass(updatedRow, 'soul-history-diff-cell').length, 1,
      '覆盖预设只存旧内容，不得编造新值块')
    assert.equal(eventRows().length, 5, '第三条应展开 5 行结构化事件明细')
    // ⑩ 再点一次收起
    await mainOf(2).props.onClick()
    tree = await renderDetail(world)
    assert.equal(findAllByClass(tree, 'soul-history-detail').length, 0, '点第二次应收起')
  })

  await check('C26 变更记录：撤销与清空都要过内联二次确认（不用原生 confirm）', async () => {
    const entries = [historyEntry({
      id: 'u-1',
      at: new Date().toISOString(),
      before: { style: 'professional' },
      after: { style: 'casual' }
    })]
    const world = await boot()
    const rollbacks = []
    const clears = []
    world.routes['/api/soul/history'] = () => ({ ok: true, entries, max: 200, warning: null })
    world.routes['/api/soul/history/rollback'] = (call) => {
      rollbacks.push(call.body)
      return {
        ok: true,
        config: { ...CONFIG },
        changed: ['style'],
        skipped: [],
        reversed: ['u-1'],
        unchanged: false,
        entry: null,
        deliveryWarning: null
      }
    }
    world.routes['/api/soul/history/clear'] = () => { clears.push(true); return { ok: true, removed: 1 } }
    const zh = world.dicts.zh
    let tree = await renderDetailSettled(world)

    // ① 撤销：第一次点只进入待确认，一个请求都不发
    const undoBtn = () => findAllByClass(tree, 'soul-history-action')[0]
    assert.equal(textOf(undoBtn()), zh['history.restore'])
    await undoBtn().props.onClick()
    tree = await renderDetail(world)
    assert.equal(textOf(undoBtn()), zh['history.restoreArmed'], '第一次点后按钮应变成「撤销？」')
    assert.equal(rollbacks.length, 0, '第一次点「撤销这一次」不得直接发请求')
    // ② 第二次点才真的撤销
    await undoBtn().props.onClick()
    tree = await renderDetailSettled(world)
    assert.equal(rollbacks.length, 1, '第二次点「撤销？」才发请求')
    assert.equal(rollbacks[0].id, 'u-1', '撤销必须带上这一条的 id')
    assert.equal(savedNoticeOf(tree), zh['history.restoreDone'].replace('{count}', '1'))

    // ③ 清空：同样的两步。它是这个区块唯一的危险色按钮（不可逆）
    const clearBtn = () => findAllByClass(tree, 'soul-history-clear')[0]
    assert.equal(textOf(clearBtn()), zh['history.clear'])
    await clearBtn().props.onClick()
    tree = await renderDetail(world)
    assert.equal(textOf(clearBtn()), zh['history.clearArmed'], '第一次点后按钮应变成「确认清空？」')
    assert.equal(clears.length, 0, '第一次点「清空记录」不得直接发请求')
    await clearBtn().props.onClick()
    tree = await renderDetailSettled(world)
    assert.equal(clears.length, 1, '第二次点「确认清空？」才发请求')
    assert.equal(savedNoticeOf(tree), zh['history.clearDone'].replace('{count}', '1'))
  })

  await check('C27 变更记录：超过 20 条改为分页，warning 不得被当成失败', async () => {
    const many = Array.from({ length: 22 }, (_, i) => historyEntry({
      id: `m-${String(i).padStart(2, '0')}`,
      at: new Date(Date.now() - (i + 1) * 60 * 1000).toISOString(),
      before: { style: 'professional' },
      after: { style: 'humorous' }
    }))
    const world = await boot()
    world.routes['/api/soul/history'] = () => ({
      ok: true,
      entries: many,
      max: 200,
      warning: '记录文件较大，只读取了最近的部分。'
    })
    const zh = world.dicts.zh
    let tree = await renderDetailSettled(world)

    // ① 一页 20 条：一条一条铺开会让这个区块比详情页还长
    assert.equal(findAllByClass(tree, 'soul-history-item').length, 20, '第一页只渲染 20 条')
    // ② 多于一页时必须给出分页器（而不是「还有 N 条 → 全部摊开」）
    const pagerOf = (root) => {
      const boxes = findAllByClass(root, 'soul-history-pager')
      assert.equal(boxes.length, 1, '多于一页时应出现分页器')
      return findAll(boxes[0], (n) => n.type === 'ui-button')
    }
    let pageButtons = pagerOf(tree)
    assert.equal(pageButtons.length, 2, '分页器应有「上一页」「下一页」两个按钮')
    assert.equal(pageButtons[0].props.disabled, true, '第一页时「上一页」必须禁用')
    assert.equal(pageButtons[1].props.disabled, false, '第一页时「下一页」可点')
    const pageInfo = findAllByClass(tree, 'soul-history-pageinfo')[0]
    assert.equal(
      textOf(pageInfo),
      zh['history.pageInfo'].replace('{page}', '1').replace('{total}', '2').replace('{count}', '22'),
      '页码文案应写清「第 1 / 2 页 · 共 22 条」'
    )

    // ③ 翻到第二页：只剩 2 条，「下一页」禁用
    await pageButtons[1].props.onClick()
    tree = await renderDetail(world)
    assert.equal(findAllByClass(tree, 'soul-history-item').length, 2, '第二页应只剩 2 条')
    pageButtons = pagerOf(tree)
    assert.equal(pageButtons[0].props.disabled, false, '第二页时「上一页」可点')
    assert.equal(pageButtons[1].props.disabled, true, '最后一页时「下一页」必须禁用')

    // ④ 回到第一页：恢复 20 条
    await pageButtons[0].props.onClick()
    tree = await renderDetail(world)
    assert.equal(findAllByClass(tree, 'soul-history-item').length, 20, '回到第一页应恢复 20 条')

    // ③ warning 是「看到的不是全部」，不是失败：留在区块内、且不能染红
    const warn = findAllByClass(tree, 'soul-history-warning')
    assert.equal(warn.length, 1, 'warning 应留在这个区块内提示')
    assert.equal(textOf(warn[0]), zh['history.warning'].replace('{reason}', '记录文件较大，只读取了最近的部分。'))
    assert.ok(String(warn[0].props.className).includes('soul-status'), 'warning 用普通提示样式，不是 .soul-error')
    assert.equal(findAllByClass(tree, 'soul-error').length, 0, 'warning 不得被当成错误')
  })

  await check('C28 设置页指引：一条轻提示 + 问号里的全文，不再铺两行正文', async () => {    const world = await boot()
    world.routes['/api/soul/history'] = () => ({ ok: true, entries: [historyEntry({ id: 'a' })], max: 200, warning: null })
    const zh = world.dicts.zh

    // ① 折叠态：变更记录不该在设置页有独立分组，也不该出现在折叠标题旁。
    const closed = await renderSettings(world)
    // 判据用 accordion **标题 span** 而不是整个 accordion 文本：指引文案里就有
    //「变更记录」四个字，整树文本匹配会被自己误伤（首轮假红就是这么来的）。
    const closedTitles = findAllByClass(closed, 'soul-accordion-title')
    assert.equal(closedTitles.some((n) => textOf(n) === zh['group.history']), false,
      '设置页不得再保留「变更记录」手风琴分组')
    assert.equal(findAllByClass(closed, 'soul-history-entry').length, 0, '设置页不得再保留独立指引行（.soul-history-entry）')
    assert.equal(findAllByClass(closed, 'soul-accordion-head').length, 0,
      '折叠标题旁的 head 层应已删除（说明改放展开区内）')
    assert.equal(textOf(closed).includes(zh['history.entryHint']), false,
      '折叠态不该出现变更记录指引 —— 它解释的是展开后的东西')

    // ② 展开「人设预设」：两条说明各自一行，正文只有一句话，细节在问号里。
    const triggers = findAll(closed, (n) => n.type === 'button' && textOf(n).includes(zh['group.personas']))
    assert.ok(triggers.length > 0, '应存在「人设预设」分组标题（前置条件）')
    await triggers[0].props.onClick()
    const tree = await renderSettings(world)

    const notes = findAllByClass(tree, 'soul-note-inline')
    assert.equal(notes.length, 2, `应有两行轻提示（预设范围 + 变更记录去向），实际 ${notes.length}`)
    // 每行都是「一句话 + 一个问号」，正文走 .soul-note-text
    const texts = notes.map((n) => textOf(findAllByClass(n, 'soul-note-text')[0]))
    assert.deepEqual(texts, [zh['personas.hint'], zh['history.entryHint']],
      `两行正文应分别是两条短文案，实际 ${JSON.stringify(texts)}`)

    // ③ 关键：正文**不得**再穷举清单 —— 那些名词在卡片和按钮上本来就看得到。
    //    细节只能出现在问号的 tooltip 里（.soul-hint-tip），不能混进正文。
    for (const key of ['personas.hint', 'history.entryHint']) {
      assert.ok(zh[key].length <= 40, `${key} 应是短句（≤40 字），实际 ${zh[key].length} 字：${zh[key]}`)
    }
    const tips = findAllByClass(tree, 'soul-hint-tip').map((n) => textOf(n))
    assert.ok(tips.includes(zh['personas.hintDetail']), '预设的完整说明应在问号 tooltip 里')
    assert.ok(tips.includes(zh['history.entryHintMore']), '变更记录的去向全文应在问号 tooltip 里')
    // 反向：tooltip 的细节文字绝不能漏进正文（那等于没瘦身）
    const bodyText = texts.join('')
    for (const detailKey of ['personas.hintDetail', 'history.entryHintMore']) {
      assert.equal(bodyText.includes(zh[detailKey]), false, `正文不得混入 ${detailKey} 的全文`)
    }
    // ④ 说明是正文，不是按钮内容：绝不能嵌进 trigger（button 内不允许嵌可聚焦元素）
    const openTriggers = findAllByClass(tree, 'soul-accordion-trigger')
    assert.equal(openTriggers.some((n) => textOf(n).includes(zh['history.entryHint'])), false,
      '指引不得嵌进 trigger 按钮')
    // ⑤ 其余分组的展开区不得误挂说明（说明块是 personas 专属）
    const bodies = findAllByClass(tree, 'soul-accordion-body')
    const others = bodies.filter((n) => textOf(n) !== textOf(notes[0].parent) && !(n.children || []).includes(notes[0]))
    assert.equal(others.some((n) => findAllByClass(n, 'soul-note').length > 0), false,
      '只有人设预设分组挂说明块，其他分组不得误挂')
  })

  await check('C35 0.8.0 起设置页不得再出现「工作区绑定」分组（逻辑层保留，UI 撤下）', async () => {
    const world = await boot()
    // 绑定接口给它一条数据：如果分组被误加回来，展开后一定能看到这条 ——
    // 用空数据测不出问题（空态与「分组不存在」在文本上都可能什么都不显示）。
    world.routes['/api/soul/bindings'] = () => ({
      ok: true,
      bindings: { 'D:\\项目A': '苏格拉底式提问者' },
      invalid: [], dropped: 0, warning: null, max: 50, maxPathLength: 260, sessions: []
    })
    const zh = world.dicts.zh

    // ① 逐个分组展开，任何一组里都不得出现这个手风琴（连同它的标题与主体）
    let tree = await renderSettings(world)
    for (const groupKey of ['about', 'traits', 'personas', 'tool']) {
      const titleKey = { about: 'group.aboutYou', traits: 'group.traits', personas: 'group.personas', tool: 'group.tool' }[groupKey]
      const btn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(zh[titleKey]))[0]
      assert.ok(btn, `前置条件：应存在「${zh[titleKey]}」分组`)
      await btn.props.onClick()
      tree = await renderSettingsSettled(world)
      // 判据一：折叠标题里不得有这一项
      assert.equal(
        findAllByClass(tree, 'soul-accordion-title').some((n) => textOf(n) === zh['group.bindings']),
        false,
        `展开「${zh[titleKey]}」后不得出现「工作区绑定」分组标题`
      )
      // 判据二：主体（那个会渲染绑定表的组件）不得被挂载
      assert.equal(findAllByClass(tree, 'soul-bindings').length, 0,
        `展开「${zh[titleKey]}」后不得渲染绑定主体（.soul-bindings）`)
    }
    // ② 折叠态整树文本里也不该出现它的说明文案
    assert.equal(textOf(tree).includes(zh['bindings.hint']), false,
      '设置页不得出现工作区绑定的说明文案')
  })

  await check('C36 会话「人设」tab：常驻注册、拿到 sessionId、按来源显示生效人设', async () => {
    const world = await boot()
    const zh = world.dicts.zh

    // ① 槽位：注册到 conversation.view（列表槽位），且 inject 必须把 sessionId 传下去。
    //    这是插件拿到「当前会话 id」的唯一正规入口 —— 设置页的 slotInject 是空串。
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.view')
    assert.ok(slot, '必须注册到 conversation.view 槽位（否则会话里没有「人设」tab）')
    assert.equal(slot.options.id, 'soul-persona')
    assert.equal(typeof slot.options.label, 'function', 'label 必须是函数（语言切换时需重新解析）')
    const injected = slot.options.inject('session-abc')
    assert.equal(injected.sessionId, 'session-abc', 'inject 必须把 sessionId 原样传给组件')
    assert.ok(injected.controller, 'inject 必须传 controller')
    // 宿主不传 sessionId 时（空白会话）必须是 null，而不是 undefined —— 组件靠它判"能不能改"
    assert.equal(slot.options.inject(undefined).sessionId, null)

    // ② 渲染：有覆盖时显示「有覆盖」标记、当前人设与来源
    // 预设库必须真的提供 activePersona 指向的那一项 ——
    // 否则选中态找不到对应项，兜底也无处可去（personaNames 为空 ⇒ 右栏空 ⇒ 无按钮）。
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', headingLists: 'less', emoji: 'default', tables: 'default', replyLength: 'normal', builtin: true },
        幽默风趣: { style: 'humorous', headingLists: 'default', emoji: 'default', tables: 'default', replyLength: 'normal', builtin: true },
        极简主义者: { style: 'efficient', headingLists: 'less', emoji: 'less', tables: 'less', replyLength: 'concise', builtin: true }
      },
      activeName: null
    })
    await world.controller.loadPersonas()
    world.routes['/api/soul/session-scope'] = (call) => {
      if (call.method === 'GET') {
        return {
          ok: true,
          sessionId: 'session-abc',
          workspaceId: 'ws_1',
          override: { style: 'humorous' },
          source: 'session',
          activePersona: '幽默风趣',
          workspaceTitle: 'dsh-plugin'
        }
      }
      return { ok: true, sessionId: 'session-abc', override: null, source: 'workspace', activePersona: '极简主义者', workspaceTitle: 'dsh-plugin' }
    }

    const renderTab = async () => {
      const props = slot.options.inject('session-abc')
      const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
      const tree = await world.runtime.settle({
        type: slot.component,
        props: { ...props, useSoulController, t: (k, p) => {
          const raw = zh[k] ?? k
          return p ? raw.replace(/\{(\w+)\}/g, (m, name) => (p[name] === undefined ? m : String(p[name]))) : raw
        } }
      })
      for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
      return world.runtime.settle({
        type: slot.component,
        props: { ...props, useSoulController, t: (k, p) => {
          const raw = zh[k] ?? k
          return p ? raw.replace(/\{(\w+)\}/g, (m, name) => (p[name] === undefined ? m : String(p[name]))) : raw
        } }
      })
    }

    // 先让预设加载完（组件靠 state.personas 生成胶囊）
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 幽默风趣: { style: 'humorous' } },
      activeName: null
    })
    await world.controller.loadPersonas()

    const tree = await renderTab()
    const text = textOf(tree)
    assert.ok(text.includes(zh['session.title']), '应显示标题')
    assert.ok(text.includes('幽默风趣'), `应显示当前生效人设，实际「${text}」`)
    assert.ok(text.includes(zh['session.source.session']), '来源应标明是「本会话临时覆盖」')
    // 「有覆盖」标记会出现**两处**：顶部状态行 + 右栏详情头。
    // 改成左右分栏后两处都要显示 —— 用户点开别的卡时，详情头显示"使用中"而顶部
    // 仍是"有覆盖"，读起来才是同一套状态。
    assert.ok(
      findAllByClass(tree, 'soul-session-badge').length >= 1,
      '有覆盖时应显示「有覆盖」标记'
    )
    // 卡牌：每个预设一张（与设置页同一套卡牌语言）。
    // 0.9.0-d 改版前这里是胶囊（.soul-session-chip）；改成卡牌后断言对象随之更换。
    const cards = findAllByClass(tree, 'soul-session-card')
    // 桩里有 2 个预设，叠层最多渲染 3 张 —— 2 个时只渲染 2 张（中心 + 左侧）
    assert.ok(cards.length <= 3 && cards.length >= 1, `叠层应渲染 1–3 张，实际 ${cards.length}`)
    // 卡面：插画 + 角标（0.9.0-l 起移除了遮罩与压图标题）
    assert.equal(findAllByClass(cards[0], 'soul-persona-art').length, 1, '卡面应有插画区（与设置页同款）')
    assert.equal(findAllByClass(cards[0], 'soul-persona-art-title').length, 0, '卡面不应有压图标题（0.9.0-l 已移除）')
    assert.equal(findAllByClass(cards[0], 'soul-persona-art-veil').length, 0, '卡面不应有渐变遮罩（0.9.0-l 已移除）')
    // 纯图形元素必须有可访问名
    assert.ok(
      String(cards[0].props['aria-label'] || '').length > 0,
      '纯图形的卡必须有 aria-label（读屏用户与断言都靠它识别是哪张卡）'
    )
    // 0.9.0-j：卡面**不再**有下方效果栏 —— 右栏详情已完整展示，
    // 卡上重复是冗余，还会把插画挤成半张。「完全展示卡牌」= 插画铺满。
    assert.equal(
      findAllByClass(cards[0], 'soul-persona-eff').length,
      0,
      '卡面不应有效果栏（右栏详情已展示）'
    )
    // 0.9.0-l：遮罩与压图标题**都移除了** —— 右侧详情已完整展示，
    // 卡上再叠一层渐变遮罩 + 文字只是重复，还会让插画失掉饱和度。
    assert.equal(findAllByClass(cards[0], 'soul-persona-art-title').length, 0, '卡面不应有压图标题')
    assert.equal(findAllByClass(cards[0], 'soul-persona-art-veil').length, 0, '卡面不应有渐变遮罩')
    // 但必须有**可访问名**（纯图形元素的可访问名是必需品，不是可选项）
    assert.ok(
      String(cards[0].props['aria-label'] || '').length > 0,
      '纯图形的卡必须有 aria-label（读屏用户与断言都靠它识别是哪张卡）'
    )
    // 左卡牌 + 右详情：两块都必须存在
    assert.equal(findAllByClass(tree, 'soul-session-split').length, 1, '应是左右分栏布局')
    assert.equal(findAllByClass(tree, 'soul-session-detail').length, 1, '应有右栏详情面板')
    // 右栏要显示与设置页卡背**同款**的六个维度 + 自定义指令全文块
    // ⚠️ 不能只断言容器存在：容器在但里面一个维度都没有时，界面看起来"有一块空白"，
    //    而容器断言仍然通过（判断力对照实测：把维度列表换成空数组时漏网）。
    assert.equal(
      findAllByClass(tree, 'soul-persona-dim').length,
      8,
      `详情栏应列出八个维度（与设置页卡背同款），实际 ${findAllByClass(tree, 'soul-persona-dim').length}`
    )
    assert.ok(findAllByClass(tree, 'soul-persona-fulltext').length >= 1, '详情栏应有自定义指令全文块')
    // ⚠️ 叠层映射：选中卡必须落在**中心**（data-current）而非左侧。
    // 初版错写成 `stackOrder[offset + 1]`，把选中卡渲染到左侧、中心显示下一个 ——
    // 表现是「无论点哪个都显示同一张」。这里用中心卡 vs 详情栏名称交叉验证。
    {
      const centers = cards.filter((c) => c.props['data-current'] === 'true')
      assert.equal(centers.length, 1, `应恰好一张中心卡（data-current），实际 ${centers.length}`)
      const detail = findAllByClass(tree, 'soul-session-detail')[0]
      assert.ok(detail, '应有右栏详情面板')
      const detailName = findAllByClass(detail, 'soul-session-detail-name')[0]
      assert.ok(detailName, '详情栏应有名称')
      // 用 aria-label 交叉验证（卡面已无可见文字，0.9.0-l）
      assert.ok(
        String(centers[0].props['aria-label'] || '').includes(textOf(detailName)),
        `中心卡应是详情栏展示的那张（中心=「${String(centers[0].props['aria-label'] || '')}」，详情=「${textOf(detailName)}」）`
      )
    }
    // 自定义字段必须用中英文标签，不是裸键名
    {
      const fieldEls = findAllByClass(tree, 'soul-session-field')
      if (fieldEls.length > 0) {
        const bare = fieldEls.filter((f) => /^[a-z][A-Za-z]*$/.test(textOf(f)))
        assert.equal(
          bare.length, 0,
          `自定义字段应显示中英文标签，不应露出裸键名：${bare.map(textOf).join(', ')}`
        )
      }
    }
    // 宽度必须与宿主输入框同宽（读 --dsh-chat-content-width），不是硬编码
    {
      const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
      const cssBlock = source.match(/const css = \[([\s\S]*?)\]\.join/)?.[1] ?? ''
      assert.match(
        cssBlock,
        /max-width:var\(--dsh-chat-content-width/,
        '会话 tab 宽度应读 --dsh-chat-content-width（与宿主输入框同宽）而非硬编码'
      )
    }
    // 左侧是**叠层轮转**：只渲染 3 张（中心 + 两侧露边），不是全部平铺。
    // 0.9.0-d 起是叠层，所以"每个预设一张"不再成立 —— 判据改为「最多 3 张且恰好一张中心」。
    {
      const styled = cards.filter((c) => c.props.style && typeof c.props.style.transform === 'string')
      assert.equal(styled.length, cards.length, '每张卡都应有叠层 transform（不是平铺）')
      // 判据不能只是「是字符串」：transform: '' 也是字符串。
      // 必须真的含 translateX，否则把叠层写成平铺、再留个空 transform 也能过。
      for (const c of styled) {
        assert.ok(
          c.props.style.transform.includes('translateX'),
          `叠层 transform 必须含 translateX，实际「${c.props.style.transform}」`
        )
      }
      assert.ok(cards.length <= 3, `叠层最多渲染 3 张（中心 + 两侧），实际 ${cards.length}`)
      const centers = cards.filter((c) => c.props['data-current'] === 'true')
      assert.equal(centers.length, 1, `应恰好一张中心卡（data-current），实际 ${centers.length}`)
    }
    // 生效中的那张卡要标出来，否则用户看不出哪个在用
    const effectiveCards = cards.filter((c) => c.props['data-effective'] === 'true')
    assert.equal(effectiveCards.length, 1, `应恰好一张卡标为生效中，实际 ${effectiveCards.length}`)
    assert.ok(
      String(effectiveCards[0].props['aria-label'] || '').includes('幽默风趣'),
      '生效中的应是当前覆盖的那个预设'
    )
    assert.equal(
      findAllByClass(tree, 'soul-session-clear').filter((c) => textOf(c) === zh['session.clear']).length,
      1,
      // 这个按钮必须用**独立类名** .soul-session-clear，不能与工作区页的预设胶囊
      // 共用 .soul-session-chip —— 两者尺寸需求不同（前者与「用这个」配对走 md，
      // 后者是一组小选项走 sm），共用一个类改一个会坏另一个。
      '有覆盖时必须给出「取消本会话的临时人设」（独立类 .soul-session-clear）'
    )
  })

  await check('C37 会话「人设」tab：轮播切卡看详情（不改配置）、右栏「用这个」才改、清除即恢复', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const posts = []
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'conversation.view')
    assert.ok(slot, '前置条件：conversation.view 已注册')

    let current = {
      ok: true,
      sessionId: 'session-abc',
      workspaceId: 'ws_1',
      override: null,
      source: 'workspace',
      activePersona: '苏格拉底式提问者',
      workspaceTitle: 'dsh-plugin'
    }
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      // 桩必须带上**真实预设会有的元数据**（updatedAt / builtin）与「关于你」字段：
      // 否则「客户端是否筛掉非覆盖字段」这件事根本测不出来 —— 判断力对照实测：
      // 把筛选循环换成 Object.assign 时，不带元数据的桩让断言全部放行。
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true, updatedAt: '2026-01-01T00:00:00Z' },
        幽默风趣: {
          style: 'humorous',
          replyLength: 'concise',
          nickname: '不该被提交的昵称',
          occupation: '不该被提交的职业',
          updatedAt: '2026-01-01T00:00:00Z'
        }
      },
      activeName: null
    })
    world.routes['/api/soul/session-scope'] = (call) => {
      if (call.method === 'GET') return current
      posts.push(call.body)
      if (call.body && call.body.clear === true) {
        current = { ...current, override: null, source: 'workspace', activePersona: '苏格拉底式提问者' }
      } else {
        current = { ...current, override: call.body.overrides, source: 'session', activePersona: '幽默风趣' }
      }
      return current
    }
    await world.controller.loadPersonas()

    const renderTab = async () => {
      const props = slot.options.inject('session-abc')
      const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
      const t = (k, p) => {
        const raw = zh[k] ?? k
        return p ? raw.replace(/\{(\w+)\}/g, (m, name) => (p[name] === undefined ? m : String(p[name]))) : raw
      }
      for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
      return world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    }

    let tree = await renderTab()
    // ① 点卡片选中 → 右栏详情出现「用这个」→ 点它才改配置
    //
    //    0.9.0-d 改成左右分栏后，卡面**不再**放操作按钮：点卡 = 换右栏详情（纯浏览），
    //    改配置的动作收敛到右栏。这两步必须分开验证 —— 否则「点卡直接改配置」这种
    //    退化（浏览即生效）测不出来。
    // 用 aria-label 识别卡（卡面已无可见文字，0.9.0-l）
    const cardFor = (n) => findAllByClass(tree, 'soul-session-card')
      .find((c) => String(c.props['aria-label'] || '').includes(n))
    const humorousCard = cardFor('幽默风趣')
    assert.ok(humorousCard, '应有「幽默风趣」的卡牌')
    // 卡面上不应有操作按钮（改配置只在右栏）
    assert.equal(
      findAllByClass(humorousCard, 'soul-persona-action').length,
      0,
      '卡面上不应有操作按钮 —— 点卡只换详情，不该顺带改配置'
    )
    // 选中靠轮播的**圆点**（0.9.0-m 起卡不可点，只作信息展示）
    const dot = findAllByClass(tree, 'soul-persona-dot')
      .find((d) => String(d.props['aria-label'] || '').includes('幽默风趣'))
    assert.ok(dot, '轮播圆点里应有「幽默风趣」')
    await dot.props.onClick()
    tree = await renderTab()
    // 选中后右栏显示这张卡的详情，且「用这个」在右栏
    const detail = findAllByClass(tree, 'soul-session-detail')[0]
    assert.ok(detail, '应有右栏详情面板')
    assert.ok(textOf(detail).includes('幽默风趣'), `右栏应显示被选中的那张卡，实际「${textOf(detail).slice(0, 80)}」`)
    const useBtn = findAllByClass(detail, 'soul-persona-action')[0]
    assert.ok(useBtn, '右栏应有「用这个」按钮')
    assert.equal(textOf(useBtn), zh['session.useCard'], '未生效的人设应显示「用这个」')
    assert.equal(posts.length, 0, '仅仅选中一张卡**不得**改配置（浏览与生效是两件事）')
    await useBtn.props.onClick()
    tree = await renderTab()
    assert.equal(posts.length, 1, `点一次应只发一次请求，实际 ${posts.length}`)
    assert.deepEqual(posts[0], {
      sessionId: 'session-abc',
      overrides: { style: 'humorous', replyLength: 'concise' },
      // 必须带上用户实际点的预设名：服务端靠它显示「当前生效的是哪个预设」。
      // 只传字段的话，服务端只能反查，而反查在两个预设字段相同时不确定
      // （实测：自建「游戏策划与开发专家」与内置「自驱型协作者」字段一致时，
      //  名称排序让自建的那个抢先命中，用户点了后者却显示前者）。
      personaName: '幽默风趣'
    }, `应只带预设声明过的字段与预设名，实际 ${JSON.stringify(posts[0])}`)
    // ⚠️ 反向断言：预设条目的元数据与非人设字段**绝不能**被提交。
    // 只断言"带了正确的两个字段"会漏掉「整份预设照发」的形态 —— 判断力对照实测：
    // 把筛选循环换成 `Object.assign(overrides, entry)` 时，原版本全部放行。
    const submitted = posts[0].overrides || {}
    for (const forbidden of ['updatedAt', 'builtin', 'name', 'nickname', 'enabled']) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(submitted, forbidden),
        false,
        `提交的覆盖里不得含 ${forbidden} —— 服务端会丢弃它，客户端本来就不该发`
      )
    }
    assert.ok(findAllByClass(tree, 'soul-session-badge').length >= 1, '改完应出现「有覆盖」标记')
    // 生效中的卡：卡片带 data-effective（配置事实），而**按钮在右栏**且变「使用中」
    {
      const effective = findAllByClass(tree, 'soul-session-card').filter((c) => c.props['data-effective'] === 'true')
      assert.equal(effective.length, 1, `应恰好一张卡标为生效中，实际 ${effective.length}`)
      // 卡面上没有按钮（浏览与生效分离），所以 active 样式落在右栏那个按钮上
      const detail = findAllByClass(tree, 'soul-session-detail')[0]
      const activeBtn = findAllByClass(detail, 'soul-persona-action')[0]
      assert.ok(activeBtn, '右栏应有操作按钮')
      assert.equal(textOf(activeBtn), zh['session.chipInUse'], '生效中的人设，右栏按钮应显示「使用中」')
      assert.ok(String(activeBtn.props.className).includes('soul-persona-active'), '生效中时按钮应带 active 样式')
    }

    // ② 点「取消本会话的临时人设」→ clear:true，且覆盖消失
    const clearChip = findAllByClass(tree, 'soul-session-clear').find((c) => textOf(c) === zh['session.clear'])
    assert.ok(clearChip, '应有「取消本会话的临时人设」按钮')
    await clearChip.props.onClick()
    tree = await renderTab()
    assert.equal(posts.length, 2, '清除应再发一次请求')
    assert.deepEqual(posts[1], { sessionId: 'session-abc', clear: true })
    assert.equal(findAllByClass(tree, 'soul-session-badge').length, 0, '清除后不该再有「有覆盖」标记')
  })


  await check('C38 工作区人设：平铺卡片（未绑定排前）、内联选人设、解绑过二次确认', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const posts = []
    let view = {
      ok: true,
      indexProblem: null,
      max: 200,
      boundCount: 1,
      workspaces: [
        { workspaceId: 'ws_a', title: 'dsh-plugin', path: 'D:\\p\\dsh-plugin', sessionCount: 2, bound: true, persona: '极简主义者', invalidPersona: false },
        { workspaceId: 'ws_b', title: 'dsh-soul', path: 'D:\\p\\dsh-soul', sessionCount: 1, bound: false, invalidPersona: false },
        { workspaceId: 'ws_c', title: 'aaa-newest', path: 'D:\\p\\aaa', sessionCount: 0, bound: false, invalidPersona: false }
      ]
    }
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 苏格拉底式提问者: { style: 'professional', builtin: true }, 极简主义者: { style: 'efficient' } },
      activeName: null
    })
    world.routes['/api/soul/workspaces'] = (call) => {
      if (call.method === 'GET') return view
      posts.push({ path: '/api/soul/workspaces', body: call.body })
      view = {
        ...view,
        workspaces: view.workspaces.map((w) => (w.workspaceId === call.body.workspaceId ? { ...w, bound: true } : w))
      }
      return view
    }
    world.routes['/api/soul/workspaces/delete'] = (call) => {
      posts.push({ path: '/api/soul/workspaces/delete', body: call.body })
      view = {
        ...view,
        workspaces: view.workspaces.map((w) => (w.workspaceId === call.body.workspaceId ? { ...w, bound: false } : w))
      }
      return view
    }
    await world.controller.loadPersonas()

    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'plugins.detail.section' && s.options.id === 'soul-detail-workspaces')
    assert.ok(slot, '必须注册到 plugins.detail.section 槽位')

    // ⚠️ `subject` 由**宿主**在渲染详情页时注入，不在注册时的 inject 里。
    // 组件靠它判断"这个详情页是不是自己的"，所以测试必须自己补上 ——
    // 漏补的话组件一律 return null，看起来像"组件坏了"（本用例初版就读到 0 张卡片）。
    const OWN_SUBJECT = { kind: 'bundle', pkg: { name: 'dsh-soul' } }

    const render = async () => {
      const props = { ...slot.options.inject(), subject: OWN_SUBJECT }
      const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
      const t = (k, p) => {
        const raw = zh[k] ?? k
        return p ? raw.replace(/\{(\w+)\}/g, (m, name) => (p[name] === undefined ? m : String(p[name]))) : raw
      }
      // ⚠️ 顺序必须是「先渲染 → 再等 → 再渲染」：组件在**首次渲染**时才挂载、
      // effect 才排上异步加载。先等再渲染的话，等的是"还没发出去的请求"，
      // 于是永远停在加载态（本用例初版就是这么读到 0 张卡片的）。
      await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
      for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
      return world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    }

    // `reload` 的 effect 依赖是 `[]` —— 组件只在**挂载那一次**拉数据。
    // 测试里换掉路由后再调 render() 并不会重跑 effect（依赖没变），
    // 所以「换路由 → 重进页面」必须显式重建：先 unmount 再 render。
    const remount = async () => {
      world.runtime.unmount()
      return await render()
    }

    // ① 只服务自己的详情页
    let tree = await render()
    const props0 = { ...slot.options.inject(), subject: OWN_SUBJECT }
    // settle 返回的是渲染树节点（组件返回 null 时外层仍有一层），所以判据是**没有内容**，
    // 而不是 strictEqual(null)。
    const otherTree = await world.runtime.settle({
      type: slot.component,
      props: { ...props0, subject: { kind: 'bundle', pkg: { name: 'other-plugin' } }, useSoulController: (s) => s(world.controller.store.getSnapshot()), t: (k) => zh[k] ?? k }
    })
    assert.equal(textOf(otherTree || {}).trim(), '', '其他插件的详情页必须不渲染任何内容')
    assert.equal(findAllByClass(otherTree || {}, 'soul-ws-card').length, 0, '其他插件的详情页不得出现工作区卡片')

    // ② 平铺卡片，且**未绑定的排在前面**（那正是用户来这一页要处理的）
    const cards = findAllByClass(tree, 'soul-ws-card')
    assert.equal(cards.length, 3, `应渲染三张工作区卡片，实际 ${cards.length}`)
    const titles = cards.map((c) => textOf(findAllByClass(c, 'soul-ws-title')[0]))
    assert.deepEqual(titles, ['aaa-newest', 'dsh-soul', 'dsh-plugin'],
      `未绑定的应排前面并按标题排序，实际 ${JSON.stringify(titles)}`)
    assert.equal(cards[0].props['data-bound'], 'false')
    assert.equal(cards[2].props['data-bound'], 'true')
    // 卡片默认无背景；只有「已绑定且预设有效」的卡片铺所绑预设的插画作为背景
    assert.equal(cards[0].props['data-art'], 'false', '未绑定卡片不应有插画背景')
    assert.equal(findAllByClass(cards[0], 'soul-ws-card-art').length, 0, '未绑定卡片不得渲染插画层')
    assert.equal(cards[2].props['data-art'], 'true', '已绑定且预设有效的卡片应铺插画背景')
    assert.equal(findAllByClass(cards[2], 'soul-ws-card-art').length, 1, '应有插画背景层')
    const artImg = findAllByClass(cards[2], 'soul-ws-card-art-img')[0]
    assert.ok(artImg && /^blob:/.test(artImg.props.src),
      '插画应经 fetch→blob 加载为 <img>（直接 <img src> 在桌面版必然 401）')
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/persona-art/%E6%9E%81%E7%AE%80%E4%B8%BB%E4%B9%89%E8%80%85'),
      '应按所绑预设名请求插画路由')

    // ②b 「加载中」「加载失败」「确实没有工作区」是三件不同的事。
    //     这一组曾经在 0.8.0 的 C14 上被真实抓到过（懒加载分组把失败显示成"加载中"），
    //     所以这里逐个验证三态各自的文案，而不是只测成功路径。
    {
      const saved = world.routes['/api/soul/workspaces']
      // 失败：必须显示原因，不能停在「加载中」。
      // 桩用 `ok:false` 而不是抛错 —— postJSON 只把 `payload.error` 翻进异常消息，
      // 抛错会变成 "HTTP 500"，测不到"原因被展示"这件事。
      world.routes['/api/soul/workspaces'] = () => ({ ok: false, error: 'boom' })
      const failTree = await remount()
      assert.equal(
        textOf(failTree).includes(zh['workspaces.loading']),
        false,
        '读取失败时不得停在「加载中」—— 那与"确实没有工作区"长得一样'
      )
      assert.ok(textOf(failTree).includes('boom'), `失败时应把原因显示出来，实际「${textOf(failTree)}」`)

      // 空列表：显示空态文案，而不是加载中
      world.routes['/api/soul/workspaces'] = () => ({ ok: true, indexProblem: null, max: 200, boundCount: 0, workspaces: [] })
      const emptyTree = await remount()
      assert.ok(textOf(emptyTree).includes(zh['workspaces.empty']), '没有工作区时应显示空态文案')
      assert.equal(textOf(emptyTree).includes(zh['workspaces.loading']), false, '空态不得显示成加载中')

      // 服务不可用（indexProblem）：如实说明，且**不**显示空态
      world.routes['/api/soul/workspaces'] = () => ({ ok: true, indexProblem: 'registry 不可用', max: 200, boundCount: 0, workspaces: [] })
      const problemTree = await remount()
      assert.ok(textOf(problemTree).includes('registry 不可用'), '服务不可用时应如实说明原因')
      assert.equal(
        textOf(problemTree).includes(zh['workspaces.empty']),
        false,
        '服务不可用时不得显示成"还没有工作区"—— 那会让用户以为自己的数据没了'
      )
      // 预设引用失效时不得铺插画：用户应看到失效提示，而不是一张无关底图
      world.routes['/api/soul/workspaces'] = () => ({
        ok: true, indexProblem: null, max: 200, boundCount: 1,
        workspaces: [{
          workspaceId: 'ws_a', title: 'dsh-plugin', path: 'D:\\p\\dsh-plugin',
          bound: true, persona: '已删预设', invalidPersona: true
        }]
      })
      const invalidTree = await remount()
      const invalidCard = findAllByClass(invalidTree, 'soul-ws-card')[0]
      assert.equal(invalidCard.props['data-art'], 'false', '预设引用失效时不应铺插画背景')
      assert.equal(findAllByClass(invalidCard, 'soul-ws-card-art').length, 0, '失效预设不得渲染插画层')
      world.routes['/api/soul/workspaces'] = saved
    }

    // ③ 点「绑定人设」→ 内联展开人设胶囊（不弹层）
    tree = await remount()
    const freshCards = findAllByClass(tree, 'soul-ws-card')
    // 「绑定人设」已改用宿主 ui.Button（0.9.0-am），不再是 .soul-ws-action ——
    // 按「可点 + 文案」找，而不是按 class 找，这样组件实现换了断言依然成立。
    const bindBtn = findAll(
      freshCards[0],
      (b) => (b.type === 'button' || b.type === 'ui-button') &&
        typeof b.props?.onClick === 'function' &&
        textOf(b) === zh['workspaces.bind']
    )[0]
    assert.ok(bindBtn, '未绑定的卡片应有「绑定人设」')
    await bindBtn.props.onClick()
    tree = await render()
    const chips = findAllByClass(tree, 'soul-session-chip')
    assert.ok(chips.length >= 2, `应展开人设胶囊，实际 ${chips.length}`)
    assert.equal(findAllByClass(tree, 'soul-ws-picker').length, 1, '只展开一个选择器')

    // ④ 点一个人设 → 发一次绑定请求
    const pick = chips.find((c) => textOf(c) === '极简主义者')
    assert.ok(pick, '应有「极简主义者」胶囊')
    await pick.props.onClick()
    tree = await render()
    assert.equal(posts.length, 1, `应发一次绑定请求，实际 ${posts.length}`)
    assert.deepEqual(posts[0], { path: '/api/soul/workspaces', body: { workspaceId: 'ws_c', persona: '极简主义者' } })
    assert.equal(findAllByClass(tree, 'soul-ws-picker').length, 0, '绑定后应收起选择器')

    // ⑤ 解绑：第一次点只 arm，第二次才发请求
    tree = await render()
    const boundCard = findAllByClass(tree, 'soul-ws-card')[2]
    // 解绑是**文字按钮**（0.9.0-ao，照抄宿主设置-模型页的「删除」= dangerButton）：
    // 文案在按钮文字上，按文案找。
    const unbindBtn = () => findAllByClass(tree, 'soul-ws-btn-danger')
      .find((b) => textOf(b) === zh['workspaces.unbind'])
    assert.ok(unbindBtn(), '已绑定的卡片应有「解除绑定」按钮')
    await unbindBtn().props.onClick()
    tree = await render()
    assert.equal(posts.length, 1, '第一次点解绑不得发请求')
    // armed 态：同一按钮多一个 armed 类，文字换成「确认解绑…」
    const armed = findAllByClass(tree, 'soul-ws-btn-armed')
    assert.equal(armed.length, 1, '第一次点后应进入 armed 态')
    assert.equal(armed[0].props['data-armed'], 'true', 'armed 态应有 data-armed 标记')
    assert.equal(textOf(armed[0]), zh['workspaces.unbindArmed'], 'armed 态文案应换成确认文案')
    await armed[0].props.onClick()
    tree = await render()
    assert.equal(posts.length, 2, '第二次点才发解绑请求')
    assert.equal(posts[1].path, '/api/soul/workspaces/delete')
  })

  // verify-e2e-prompt 的 W1–W15 与 R1–R13 守着。0.9.0 用工作区平铺卡片重写 UI 时，
  // 会在这里补新的行为用例。

  await check('C34 保留条数在变更记录区块里就地改并即时落盘，设置页不得再有它', async () => {
    const entries = [historyEntry({ id: 'r-1', at: new Date().toISOString(), before: { style: 'professional' }, after: { style: 'casual' } })]
    const world = await boot()
    const posts = []
    world.routes['/api/soul/history'] = () => ({ ok: true, entries, max: 200, warning: null })
    world.routes['/api/soul/config'] = (call) => {
      if (call.method === 'GET') return { ok: true, config: { ...CONFIG }, configError: null, deliveryWarning: null }
      posts.push(call.body)
      // 服务端把 POST 体当 patch 合并，并把（夹取后的）值回传
      return { ok: true, config: { ...CONFIG, ...call.body }, changed: ['historyMaxEntries'], deliveryWarning: null }
    }
    const zh = world.dicts.zh

    // ① 设置页的每个分组里都不得再有这个控件（逐个展开查，避免只看了默认展开的那组）
    let tree = await renderSettings(world)
    for (const groupKey of ['group.traits', 'group.personas', 'group.bindings', 'group.tool']) {
      const btn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(zh[groupKey]))[0]
      if (!btn) continue
      await btn.props.onClick()
      tree = await renderSettingsSettled(world)
      assert.equal(findAll(tree, (n) => n.props && n.props.id === 'soul-historyMaxEntries').length, 0,
        `设置页「${zh[groupKey]}」分组里不得再出现保留条数下拉（0.8.1 已迁到详情页）`)
    }

    // ② 详情页的变更记录区块里必须有它
    let detail = await renderDetailSettled(world)
    const retentionCtl = soulSelect(detail, 'soul-historyMaxEntries')
    assert.ok(retentionCtl, '详情页应恰好一个保留条数下拉')
    assert.equal(retentionCtl.value, '200', '初始值应来自配置（默认 200）')
    // 容量与清空同处标题行右侧的工具组，不另占一整行
    const head = findAllByClass(detail, 'soul-detail-history-head')[0]
    const tools = findAllByClass(head, 'soul-detail-history-tools')
    assert.equal(tools.length, 1, '标题行内应有一个右侧工具组')
    assert.equal(findAllByClass(tools[0], 'soul-history-retention').length, 1, '保留条数应在工具组内')
    assert.equal(findAllByClass(tools[0], 'soul-history-clear').length, 1, '清空记录应在工具组内')
    // 档位完整（50 / 100 / 200 / 500），否则用户没法把窗口调大
    const options = retentionCtl.options.map((option) => option.value)
    assert.deepEqual(options, ['50', '100', '200', '500'], `档位应为四档，实际 ${JSON.stringify(options)}`)

    // ③ 改一次就落盘，不用等设置页那个保存按钮
    await retentionCtl.choose('500')
    detail = await renderDetailSettled(world)
    assert.equal(posts.length, 1, `改一次应恰好发一次保存请求，实际 ${posts.length}`)
    // 只发这一个字段：整份配置回传会覆盖掉别的标签页刚改的东西
    assert.deepEqual(posts[0], { historyMaxEntries: 500 }, `请求体只该带这一个字段，实际 ${JSON.stringify(posts[0])}`)
    const afterCtl = soulSelect(detail, 'soul-historyMaxEntries')
    assert.equal(afterCtl.value, '500', '成功后下拉应停在新值上')
    const okText = findAllByClass(detail, 'soul-saved-notice')
    assert.equal(okText.length, 1, '成功后应有一行绿字')
    assert.equal(textOf(okText[0]), zh['history.maxEntriesSaved'].replace('{count}', '500'))
  })

  await check('C39 会话覆盖清理：默认只预览、确认才删、扫描不完整时不给清理按钮', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const posts = []
    let plan = {
      ok: true,
      dryRun: true,
      scanComplete: true,
      persistenceProblem: null,
      total: 3,
      markable: [{ sessionId: 's-watching' }],
      collectable: [{ sessionId: 's-old', file: 'a.json', reason: '缺席超过 30 天' }],
      quarantine: [{ sessionId: 's-bad', file: 'b.json', reason: '内容损坏' }],
      entries: []
    }
    world.routes['/api/soul/session-scope/gc'] = (call) => {
      posts.push(call.body || {})
      if (call.body && call.body.apply === true) {
        plan = { ...plan, dryRun: false, collectable: [], removed: ['s-old'] }
      }
      return plan
    }

    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'plugins.detail.section' && s.options.id === 'soul-detail-sessions')
    assert.ok(slot, '必须注册到 plugins.detail.section 槽位（id=soul-detail-sessions）')
    const OWN = { kind: 'bundle', pkg: { name: 'dsh-soul' } }

    const render = async () => {
      const props = { ...slot.options.inject(), subject: OWN }
      const useSoulController = (selector) => selector(world.controller.store.getSnapshot())
      const t = (k, p) => {
        const raw = zh[k] ?? k
        return p ? raw.replace(/\{(\w+)\}/g, (m, name) => (p[name] === undefined ? m : String(p[name]))) : raw
      }
      await world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
      for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
      return world.runtime.settle({ type: slot.component, props: { ...props, useSoulController, t } })
    }

    // ① 打开页面**不自动扫描**：清理是运维动作，不该在打开详情页时悄悄跑一遍
    let tree = await render()
    assert.equal(posts.length, 0, '打开详情页不得自动发起清理扫描')
    assert.ok(textOf(tree).includes(zh['sessions.previewHint']), '未预览时应给出「预览不会删」的说明')
    assert.equal(findAllByClass(tree, 'soul-ws-action-armed').length, 0, '未预览时不得出现确认按钮')

    // ② 点「清理可回收项」→ 只发一次 dry-run（body 里**没有** apply:true）
    const firstBtn = () => findAll(findAllByClass(tree, 'soul-sessions-actions')[0], (n) => n.type === 'button')[0]
    await firstBtn().props.onClick()
    tree = await render()
    assert.equal(posts.length, 1, '点一次应只发一次扫描请求')
    assert.equal(posts[0].apply, undefined, '第一次点击**不得**带 apply:true —— 默认必须站在「不删」一侧')
    const armed = findAllByClass(tree, 'soul-ws-action-armed')
    assert.equal(armed.length, 1, '预览出可回收项后应出现确认按钮')
    assert.equal(textOf(armed[0]), zh['sessions.collectArmed'].replace('{count}', '1'))

    // ③ 点确认 → 才发 apply:true
    await armed[0].props.onClick()
    tree = await render()
    assert.equal(posts.length, 2, '确认应再发一次请求')
    assert.equal(posts[1].apply, true, '确认时**必须**带 apply:true')
    assert.ok(textOf(tree).includes(zh['sessions.collected'].replace('{count}', '1')), '应报告清理结果')

    // ④ 扫描不完整 → 明确说明「没做判定」，且**不给清理按钮**
    world.runtime.unmount()
    posts.length = 0
    // ⚠️ 桩必须让 collectable **非空**：扫描不完整时状态机对所有条目返回 keep，
    // 所以真实数据下 collectable 必然是空的 —— 但如果桩也给它空，
    // 「界面上是否显示清理按钮只取决于 collectable」这个缺陷就永远测不出来。
    // 这里刻意构造"不完整 + 有可回收项"这个真实世界不该出现、但代码可能误判的形态。
    plan = {
      ok: true,
      dryRun: true,
      scanComplete: false,
      persistenceProblem: 'sessionPersistence 不可用',
      total: 3,
      markable: [],
      collectable: [{ sessionId: 's-should-not-show', file: 'c.json', reason: '不应出现' }],
      quarantine: [],
      entries: []
    }
    tree = await render()
    await firstBtn().props.onClick()
    tree = await render()
    assert.ok(textOf(tree).includes(zh['sessions.scanIncomplete']), '扫描不完整时必须说清没做判定')
    assert.equal(findAllByClass(tree, 'soul-ws-action-armed').length, 0, '扫描不完整时不得给出确认删除的入口')
  })

  await check('C147 变更记录筛选与导出：来源/动作共用一组条件，列表与导出完全一致', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const entries = [
      historyEntry({ id: 'e-1', before: { enabled: false }, after: { enabled: true } }),
      historyEntry({ id: 'e-2', action: 'import', personas: { added: ['迁移A'], updated: [], removed: [] } }),
      historyEntry({ id: 'e-3', source: 'tool', action: 'setPersona', before: { style: 'efficient' }, after: { style: 'professional' } })
    ]
    const filterEntries = (call) => {
      const q = new URLSearchParams(call.search || '')
      const source = q.get('source')
      const action = q.get('action')
      return entries.filter((e) => (!source || e.source === source) && (!action || e.action === action))
    }
    world.routes['/api/soul/history'] = (call) => ({
      ok: true, entries: filterEntries(call), total: entries.length, max: 200, warning: null
    })
    world.routes['/api/soul/history/export'] = (call) => ({
      version: 1, exportedAt: '2026-12-30T00:00:00.000Z', entries: filterEntries(call)
    })

    let detail = await renderDetailSettled(world)
    const head = findAllByClass(detail, 'soul-detail-history-head')[0]
    const tools = findAllByClass(head, 'soul-detail-history-tools')[0]
    assert.ok(tools, '标题行右侧应有工具组')
    assert.equal(findAllByClass(tools, 'soul-history-filter').length, 2, '来源与动作两个筛选应都在工具组内')
    const sourceCtl = soulSelect(detail, 'soul-history-filter')
    const actionCtl = soulSelect(detail, 'soul-history-filter-action')
    assert.ok(sourceCtl && actionCtl, '两个筛选下拉都应渲染')
    assert.deepEqual(sourceCtl.options.map((o) => o.value),
      ['all', 'web', 'command', 'tool', 'service', 'persona', 'rollback', 'restorePersona'], '来源档位应覆盖服务端枚举')
    assert.equal(actionCtl.options.length, 16, '动作档位应为「全部动作」+ 服务端全部动作枚举')
    assert.equal(actionCtl.options[0].label, zh['history.filterAllActions'])
    assert.equal(actionCtl.options.find((o) => o.value === 'import').label, zh['history.action.import'], '动作选项应有八语标签，不露裸键')
    assert.equal(findAllByClass(detail, 'soul-history-item').length, 3, '初始应显示全量 3 条')

    // 切来源：带上 ?source=，且轮询时 store 仍带着同一条件
    fetchCalls.length = 0
    await sourceCtl.choose('web')
    detail = await renderDetailSettled(world)
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/history' && c.search === '?source=web'), '切来源应发 ?source=web')
    assert.equal(soulSelect(detail, 'soul-history-filter').value, 'web', '来源筛选应停在新值上')
    assert.equal(findAllByClass(detail, 'soul-history-item').length, 2, '来源过滤后只剩 web 的 2 条')

    // 再切动作：两个条件叠加，导出也必须沿用同一组条件
    fetchCalls.length = 0
    await actionCtl.choose('import')
    detail = await renderDetailSettled(world)
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/history' && c.search === '?source=web&action=import'),
      '来源与动作应叠加查询')
    assert.equal(soulSelect(detail, 'soul-history-filter-action').value, 'import', '动作筛选应停在新值上')
    assert.equal(findAllByClass(detail, 'soul-history-item').length, 1, '叠加过滤后只剩导入那 1 条')
    // 筛选中必须说清「筛选结果 / 总数」，且清空按钮明确指向全部而非当前筛选
    assert.equal(textOf(findAllByClass(detail, 'soul-detail-history-count')[0]),
      zh['history.filteredSummary'].replace('{count}', '1').replace('{total}', '3'))
    const clearBtnOf = (root) => findAllByClass(root, 'soul-history-clear')[0]
    assert.equal(textOf(clearBtnOf(detail)), zh['history.clearAll'], '筛选时清空按钮应写明「清空全部记录」')
    await clearBtnOf(detail).props.onClick()
    detail = await renderDetailSettled(world)
    assert.equal(textOf(clearBtnOf(detail)),
      zh['history.clearAllArmed'].replace('{total}', '3').replace('{count}', '1'),
      '二确文案要点明「不止当前筛选的 1 条」')

    const toolsNow = findAllByClass(findAllByClass(detail, 'soul-detail-history-head')[0], 'soul-detail-history-tools')[0]
    const exportBtn = findAll(toolsNow, (n) => n.type === 'ui-button' && textOf(n) === zh['history.export'])[0]
    assert.ok(exportBtn, '导出按钮应使用宿主 ui.Button')
    assert.equal(exportBtn.props.variant, 'outline')
    fetchCalls.length = 0
    await exportBtn.props.onClick()
    detail = await renderDetailSettled(world)
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/history/export' && c.search === '?source=web&action=import'),
      '导出应带与列表完全相同的筛选参数')
    const green = findAllByClass(detail, 'soul-saved-notice')
    assert.equal(green.length, 1, '导出成功应就地显示绿字提示')
    assert.equal(textOf(green[0]), zh['history.exported'].replace('{count}', '1'), '提示条数应为过滤后的条数')

    // 导出失败应报「导出变更记录失败」，不得串台成「预设包操作失败」
    world.routes['/api/soul/history/export'] = () => false
    const exportBtnAgain = findAll(findAllByClass(findAllByClass(detail, 'soul-detail-history-head')[0], 'soul-detail-history-tools')[0],
      (n) => n.type === 'ui-button' && textOf(n) === zh['history.export'])[0]
    await exportBtnAgain.props.onClick()
    detail = await renderDetailSettled(world)
    const red = findAllByClass(detail, 'soul-error-notice')
    assert.equal(red.length, 1, '导出失败应就地显示红字')
    assert.ok(textOf(red[0]).startsWith(zh['history.exportFailed'].split('{reason}')[0]),
      '失败文案应属变更记录导出，不复用预设包迁移文案')

    // 一键清除筛选：两个下拉回到全部，清空按钮也回到普通文案
    const clearFilterBtn = findAllByClass(detail, 'soul-history-action')
      .filter((n) => textOf(n) === zh['history.filterClear'])[0]
    assert.ok(clearFilterBtn, '筛选中应给出一键「清除筛选」')
    await clearFilterBtn.props.onClick()
    detail = await renderDetailSettled(world)
    assert.equal(soulSelect(detail, 'soul-history-filter').value, 'all')
    assert.equal(soulSelect(detail, 'soul-history-filter-action').value, 'all')
    assert.equal(findAllByClass(detail, 'soul-history-item').length, 3)
    assert.equal(textOf(clearBtnOf(detail)), zh['history.clear'])

    // 空态：此刻没用的筛选与导出都不出现（保留条数仍照常在）
    world.routes['/api/soul/history'] = (call) => ({
      ok: true, entries: filterEntries(call), total: 0, max: 200, warning: null
    })
    await world.controller.loadHistory()
    detail = await renderDetailSettled(world)
    assert.equal(findAllByClass(detail, 'soul-history-filter').length, 0, '没有记录时不应出现筛选')
    assert.equal(findAllByClass(detail, 'soul-history-clear').length, 0, '没有记录时不应出现清空')
    assert.ok(soulSelect(detail, 'soul-historyMaxEntries'), '保留条数在空态仍应可改')
  })

  await check('C152 变更记录筛选下拉按实际出现过的来源/动作收敛，不摆 0 条选项', async () => {
    const world = await boot()
    const entries = [
      historyEntry({ id: 'e-1', source: 'web', action: 'update' }),
      historyEntry({ id: 'e-2', source: 'tool', action: 'setPersona' }),
      historyEntry({ id: 'e-3', source: 'web', action: 'import', personas: { added: ['迁移A'], updated: [], removed: [] } })
    ]
    const facets = {
      sources: [...new Set(entries.map((e) => e.source))],
      actions: [...new Set(entries.map((e) => e.action))]
    }
    world.routes['/api/soul/history'] = (call) => {
      const q = new URLSearchParams(call.search || '')
      const source = q.get('source')
      const action = q.get('action')
      return {
        ok: true, total: entries.length, facets, max: 200, warning: null,
        entries: entries.filter((e) => (!source || e.source === source) && (!action || e.action === action))
      }
    }
    let detail = await renderDetailSettled(world)
    assert.deepEqual(soulSelect(detail, 'soul-history-filter').options.map((o) => o.value),
      ['all', 'web', 'tool'], '来源下拉只列实际出现过的来源')
    assert.deepEqual(soulSelect(detail, 'soul-history-filter-action').options.map((o) => o.value),
      ['all', 'setPersona', 'import', 'update'], '动作下拉只列实际出现过的动作')
    // facets 来自筛选前的全量条目：筛掉一半后仍能直接切去另一个来源
    await soulSelect(detail, 'soul-history-filter').choose('web')
    detail = await renderDetailSettled(world)
    assert.deepEqual(soulSelect(detail, 'soul-history-filter').options.map((o) => o.value),
      ['all', 'web', 'tool'], '筛选中仍保留其它可切来源，不必先清除筛选')
  })

  await check('C153 总览面板已打开时，详情页不再给「打开人设总览」入口', async () => {
    const listeners = new Set()
    let active = 'soul-persona-panel'
    const layout = {
      panelInfo: {
        getSnapshot: () => ({ activePanelId: active }),
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
      },
      selectPanel: (id) => {
        active = id
        for (const fn of [...listeners]) fn()
      }
    }
    const world = await boot({}, null, { injectServices: { layout } })
    const zh = world.dicts.zh
    const slot = world.captured.sections.find((s) => s.options && s.options.name === 'plugins.detail.section'
      && s.options.id === 'soul-detail-overview')
    assert.ok(slot, '应注册 soul-detail-overview 入口区块')
    const renderEntry = async () => {
      const root = {
        type: slot.component,
        props: { ...slot.options.inject(), subject: { kind: 'bundle', pkg: { name: 'dsh-soul' } }, t: (k) => zh[k] ?? k }
      }
      await world.runtime.settle(root)
      for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
      return world.runtime.settle(root)
    }
    const entry = (tree) => findAll(tree, (n) => n.props && n.props['data-soul-overview-entry'] === 'true')
    let detail = await renderEntry()
    assert.equal(entry(detail).length, 0, '总览已打开时详情页不应再给「打开人设总览」入口')
    active = 'other-panel'
    for (const fn of [...listeners]) fn()
    detail = await renderEntry()
    assert.equal(entry(detail).length, 1, '总览关闭后应恢复入口')
    assert.ok(textOf(entry(detail)[0]).includes(zh['action.openOverview']), '恢复的入口应带可点按钮')
  })
} finally {
  restoreTimers()
}

await check('C52 工作区绑定按钮用宿主 ui.Button —— 自绘 <button> 会在 hover 变全黑', async () => {
  // 背景（用户实测）：自定义 <button> 会继承宿主的基础按钮样式（实心主色底 + 白字），
  // 而插件又用 `.soul-bindings-bind{color:var(--dsw-alias-brand-primary)}` 覆盖了文字色
  // （深色）。hover 时宿主把底色压深、插件把文字压深 ⇒ 深底深字，整个按钮全黑。
  //
  // 契约：这四个按钮必须走宿主组件 ui.Button —— 底色/文字/悬停由宿主成套给出，
  // 插件不得再覆盖 background / color（.soul-bindings-* 里出现这两条即为回归）。
  const start = source.indexOf('function SoulBindings')
  assert.ok(start > 0, '应能定位到 SoulBindings 组件')
  // 边界 = 下一个顶层函数声明（组件之间的分隔），取不到则退化为 13400 字符
  const nextFn = source.indexOf('\n    function ', start + 10)
  const region = source.slice(start, nextFn > start ? nextFn : start + 13400)
  assert.ok(region.length > 5000, `SoulBindings 区域应完整（实际 ${region.length} 字符）`)
  const btnCount = (region.match(/e\(ui\.Button,/g) || []).length
  assert.ok(
    btnCount >= 4,
    `SoulBindings 里的按钮应全部改用 ui.Button（选择目录/绑定/解绑/改为），实际只有 ${btnCount} 处`
  )
  assert.equal(
    region.includes('soul-bindings-pick'),
    false,
    '不得再自绘「选择目录…」按钮（.soul-bindings-pick 已废弃）'
  )
  assert.equal(
    region.includes('soul-bindings-bind'),
    false,
    '不得再自绘「绑定人设」按钮（.soul-bindings-bind 已废弃）'
  )
  // variant 必须是 outline：primary 是实心主色底（浅色主题下 ≈ 黑），
  // hover 再压一层就更黑 —— 用户两次反馈「hover 全黑」的根因就是它。
  const outlineCount = (region.match(/variant: 'outline'/g) || []).length
  assert.equal(outlineCount, 2, `绑定/选择目录两个按钮都应为 outline，实际 ${outlineCount} 个`)
  assert.equal(
    /variant: 'primary'/.test(region),
    false,
    '工作区绑定区不得用 primary —— 实心主色底 + 深色文字会让按钮看起来「全黑」'
  )
  // 插件 CSS 不得再给这些按钮定底色或文字色 —— 那正是全黑的成因。
  for (const selector of ['.soul-bindings-pick', '.soul-bindings-bind', '.soul-bindings-action']) {
    const rulePattern = new RegExp(
      selector.replace(/\./g, '\\.') + '\\{[^}]*\\}',
      'g'
    )
    const rules = source.match(rulePattern) || []
    for (const rule of rules) {
      assert.equal(
        /background\s*:/.test(rule),
        false,
        `${selector} 不得覆盖 background（会让宿主悬停底色与文字撞色）：${rule.slice(0, 80)}`
      )
      assert.equal(
        /[^-]color\s*:/.test(rule),
        false,
        `${selector} 不得覆盖 color（全黑的直接成因）：${rule.slice(0, 80)}`
      )
    }
  }
})

await check('C53 侧栏会话行面具徽标：自己按需拉绑定视图（不再依赖插件详情页）', async () => {
  // 背景（用户实测「看不到」）：徽标的数据源 store.bindingsSessions 原先**只有**
  // 插件详情页的 SoulBindings 挂载时才会被填充（那里调 loadBindings）。
  // 侧栏往往先于详情页挂载 ⇒ bindingsSessions 恒为空 ⇒ 徽标永远渲染 null，
  // 用户 hover 会话行什么也看不到。
  //
  // 契约：徽标首次挂载时自行补一次拉取（bindings === null 才拉），
  // 拿到「会话 → 生效人设」的解析结果后渲染；已拉过就不再重复请求。
  const world = await boot()
  const zh = world.dicts.zh
  let bindingCalls = 0
  world.routes['/api/soul/bindings'] = () => {
    bindingCalls += 1
    return {
      ok: true,
      bindings: {},
      sessions: [
        { id: 'session-abc', cwd: 'D:\\proj', persona: '自驱型协作者', binding: null, shadowed: [] },
        { id: 'session-xyz', cwd: null, persona: '极简主义者', binding: null, shadowed: [] }
      ],
      max: 64,
      maxPathLength: 260
    }
  }
  await world.controller.loadConfig()

  const slot = world.captured.sections.find(
    (s) => s.options && s.options.name === 'sidebar.workspaces.session.row.action'
  )
  assert.ok(slot, '未注册 sidebar.workspaces.session.row.action 槽位')
  const tFn = (k, q) => {
    const raw = zh[k] ?? k
    return q ? raw.replace(/\{(\w+)\}/g, (m, name) => (q[name] === undefined ? m : String(q[name]))) : raw
  }
  const renderBadge = async (sessionId) => {
    const injected = slot.options.inject()
    const store = injected.hooks.soulController
    const useSoulController = (selector) => selector(store.getSnapshot())
    const element = {
      type: slot.component,
      props: { ...injected, sessionId, useSoulController, t: tFn }
    }
    await world.runtime.settle(element)
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    return world.runtime.settle(element)
  }

  // ① store 从没拉过绑定视图（bindings === null）——正是侧栏先挂载时的真实状态
  assert.equal(
    world.controller.store.getSnapshot().bindings,
    null,
    '前置：本用例必须从「没拉过绑定视图」开始，否则测不到按需拉取'
  )

  // ② 挂载徽标 → 必须自己触发一次拉取
  let tree = await renderBadge('session-abc')
  assert.equal(bindingCalls, 1, `徽标挂载应补拉一次绑定视图，实际 ${bindingCalls} 次`)

  // ③ 拉回后按 sessionId 命中对应会话的人设，渲染面具徽标 + tooltip
  const badges = findAllByClass(tree, 'soul-sidebar-persona-badge')
  assert.equal(badges.length, 1, '有生效人设的会话行应渲染一个面具徽标')
  const expectTip = zh['sidebar.personaTip'].replace('{name}', '自驱型协作者')
  assert.equal(badges[0].props['aria-label'], expectTip, '无障碍标签应写明该会话的人设')
  // 不得再挂 title 气泡：人设已进宿主 hover 信息卡，两个气泡会同时冒出来
  assert.equal(
    badges[0].props.title,
    undefined,
    '徽标不应再挂 title —— 人设显示在宿主那张卡里，避免两个弹窗'
  )
  // 只读：不得绑点击（避免误触打开会话）
  assert.equal(typeof badges[0].props.onClick, 'undefined', '徽标是只读标识，不应有点击行为')

  // 气泡必须是**宿主 Tooltip**：原生 title 会画浅色系统气泡，与旁边「置顶/归档」
  // 的黑色气泡并排时两种样式（用户实测指出）。
  const tips = findAll(tree, (x) => x.type === 'ui-tooltip')
  assert.equal(tips.length, 1, '徽标应被宿主 Tooltip 包裹，而不是靠原生 title')
  assert.equal(tips[0].props.label, expectTip, 'Tooltip 文案应为「人设：X」')
  assert.equal(tips[0].props.delayMs, 500, '延迟应与宿主的行尾按钮一致（500ms）')
  assert.equal(tips[0].props.portal, true, '应 portal 渲染 —— 与宿主行尾按钮一致')
  assert.equal(
    badges[0].props.title,
    undefined,
    '不得再用原生 title（会与宿主 Tooltip 抢着弹）'
  )

  // ④ 已拉过就不再重复请求（每次重渲染都发一次请求会打出请求风暴）
  tree = await renderBadge('session-abc')
  assert.equal(bindingCalls, 1, '数据已就绪后不得重复拉取')
  assert.equal(findAllByClass(tree, 'soul-sidebar-persona-badge').length, 1, '重渲染后徽标仍在')

  // ⑤ 不存在的会话 id：渲染 null（不占 hover 位），也不额外请求
  tree = await renderBadge('session-not-in-list')
  assert.equal(
    findAllByClass(tree, 'soul-sidebar-persona-badge').length,
    0,
    '解析不到人设的会话行不应出现徽标'
  )
  assert.equal(bindingCalls, 1, '不应为未知会话再发请求')
})

await check('C54 面具图标只有一份几何 —— 三处不得各抄一套（下巴改圆只改到 header 的旧伤）', async () => {
  // 背景（用户实测）：这个面具出现在会话 header 标签、侧栏会话行徽标、侧栏面板图标
  // 三处。此前每处各抄一份 path，「下巴改圆」只改了 header，另两处仍用尖下巴 ——
  // 同一副面具在界面上长出两种轮廓。
  //
  // 契约：轮廓只允许出现一次（SOUL_MASK_PATHS），三处都调用 soulMask()。
  const outlineCount = (source.match(/M2\.2 3\.0 C4\.2 1\.8/g) || []).length
  assert.equal(outlineCount, 1, `面具轮廓应只有一份定义，实际 ${outlineCount} 份`)
  const callCount = (source.match(/soulMask\(\{/g) || []).length
  assert.ok(callCount >= 3, `三处图标都应调用 soulMask()，实际 ${callCount} 处`)
  // 旧尖下巴轮廓不得残留（它是「分叉」的具体证据）
  assert.equal(
    source.includes('C14.4 6.6 12.4 11.6 8.0 13.8'),
    false,
    '不得残留旧版尖下巴轮廓'
  )
  // 圆下巴的弧必须是正文里那一份（防止有人把数组里那份改回尖的）
  assert.ok(
    source.includes('C14.4 6.4 13.0 11.4 11.4 12.4'),
    '共用几何应为圆下巴版本'
  )
})

await check('C55 宿主 hover 信息卡里显示当前会话人设（复用宿主那张卡，不自绘 tooltip）', async () => {
  // 用户诉求：hover 会话行时宿主会弹信息卡（标题 / 运行状态 / 几分钟前），
  // 希望人设也显示在里面，而不是另冒一个自己的 tooltip。
  //
  // 槽位：sidebar.session.row.hover —— 宿主文档写明它是
  // "Section of the Session row's hover card ... Mounted only while that card is open."
  const world = await boot()
  const zh = world.dicts.zh
  world.routes['/api/soul/bindings'] = () => ({
    ok: true,
    bindings: {},
    sessions: [{ id: 'session-abc', cwd: 'D:\\proj', persona: '自驱型协作者', binding: null, shadowed: [] }],
    max: 64,
    maxPathLength: 260
  })
  await world.controller.loadConfig()

  const slot = world.captured.sections.find(
    (s) => s.options && s.options.name === 'sidebar.session.row.hover'
  )
  assert.ok(slot, '未注册 sidebar.session.row.hover 槽位')
  assert.equal(slot.options.id, 'soul-persona', '槽位 id 应为 soul-persona')

  const tFn = (k, q) => {
    const raw = zh[k] ?? k
    return q ? raw.replace(/\{(\w+)\}/g, (m, name) => (q[name] === undefined ? m : String(q[name]))) : raw
  }
  const renderHover = async (sessionId) => {
    const injected = slot.options.inject()
    const store = injected.hooks.soulController
    const useSoulController = (selector) => selector(store.getSnapshot())
    const element = {
      type: slot.component,
      props: { ...injected, sessionId, useSoulController, t: tFn }
    }
    await world.runtime.settle(element)
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    return world.runtime.settle(element)
  }

  // ① 命中该会话 → 卡里出现「人设 · 名字」
  let tree = await renderHover('session-abc')
  const rows = findAllByClass(tree, 'soul-hover-persona')
  assert.equal(rows.length, 1, '有生效人设的会话应在 hover 卡里渲染一行')
  const text = textOf(rows[0])
  assert.ok(text.includes(zh['sidebar.personaRow']), `应带「人设」标签，实际「${text}」`)
  assert.ok(text.includes('自驱型协作者'), `应显示人设名，实际「${text}」`)
  // 图标与 header 共用同一份几何（同一个 soulMask 产物）
  assert.equal(findAllByClass(rows[0], 'soul-hover-persona-icon').length, 1, '应带面具图标')

  // ② 解析不到人设 → 渲染 null（宿主卡里不多一行空壳）
  tree = await renderHover('session-not-in-list')
  assert.equal(
    findAllByClass(tree, 'soul-hover-persona').length,
    0,
    '解析不到人设时不应占用宿主卡片的一行'
  )

  // ③ 与行尾徽标共用同一套取数（不得各写一份，否则会出现「徽标有、卡里没有」）
  const region = source.slice(
    source.indexOf('function SoulSessionPersonaHover'),
    source.indexOf('function SoulQuickToggle')
  )
  assert.ok(
    region.includes('useSessionRowPersona('),
    'hover 卡必须复用 useSessionRowPersona —— 与行尾徽标同一份数据/降级规则'
  )

  // ④ 文字规格必须与宿主卡片一致（宿主同槽位住户 ui-schedule 的 SessionScheduleHover）：
  //    .task{gap:8px;align-items:flex-start} / .taskIcon{color:#cfd3d6;height:16px}
  //    .taskName{color:#fff;font-size:12px;line-height:16px}
  //    .taskTiming{color:#cfd3d6;font-size:12px;line-height:16px}
  // 并且**不得用主题 token**：宿主卡片恒为深色，token 在浅色主题下是深色值，
  // 照搬会变成深字压深底（看不见）。
  const ruleOf = (cls) => {
    const m = source.match(new RegExp('\\.' + cls + '\\{[^}]*\\}'))
    assert.ok(m, '缺少样式规则 .' + cls)
    return m[0]
  }
  const row = ruleOf('soul-hover-persona')
  assert.ok(row.includes('gap:8px'), '行间距应与宿主 .task 一致（8px）')
  assert.ok(row.includes('align-items:flex-start'), '对齐方式应与宿主 .task 一致')
  const icon = ruleOf('soul-hover-persona-icon')
  assert.ok(icon.includes('height:16px'), '图标容器高度应与宿主 .taskIcon 一致（16px）')
  assert.ok(icon.includes('--dsw-static-neutral-bluish-300'), '图标色应取宿主同值的静态色（#cfd3d6 = bluish-300）')
  const label = ruleOf('soul-hover-persona-label')
  assert.ok(label.includes('--dsw-static-neutral-bluish-300'), '「人设」标签色应与宿主次要文字同值（bluish-300）')
  assert.ok(label.includes('font-size:12px') && label.includes('line-height:16px'), '标签字号/行高应为 12/16')
  const name = ruleOf('soul-hover-persona-name')
  assert.ok(name.includes('--dsw-static-neutral-bluish-00'), '人设名应与宿主主体文字同值（#fff = bluish-00）')
  assert.ok(name.includes('font-size:12px') && name.includes('line-height:16px'), '人设名字号/行高应为 12/16')
  for (const cls of ['soul-hover-persona', 'soul-hover-persona-icon', 'soul-hover-persona-label', 'soul-hover-persona-name']) {
    assert.equal(
      ruleOf(cls).includes('--dsw-alias'),
      false,
      '.` + cls + ` 不得使用主题 token —— 宿主卡片恒为深色，token 会随主题变成深字压深底'
    )
  }
})

await check('C56 工作区人设按钮：hover 不得改文字色（深底白字会被压成黑底黑字）', async () => {
  // 用户两次反馈「hover 全黑」。真因不在 SoulBindings，而在工作区人设卡片：
  //   .soul-ws-action-primary{background:brand-primary;color:label-primary-foreground}
  //   .soul-ws-action:hover{... color:brand-primary}   ← 优先级更高（class+伪类）
  // 于是深色底 + 被染成近黑色的文字 = 整块全黑；同一条规则也压掉了
  // .soul-ws-action-armed 的红色「确认解绑」提示。
  //
  // 契约：hover **只改背景**，不得改文字色；「绑定人设」改用宿主 ui.Button。
  //
  // 后来把 .soul-ws-action 对齐到了宿主 sm+outline（28px / border-l3 /
  // hover 走 interactive-bg-hover），规则从 .soul-ws-action:hover 变成
  // .soul-ws-action:hover:not(:disabled) —— 与其它按钮一致，也更正确
  // （禁用态不该有 hover 背景）。
  const hover = source.match(/\.soul-ws-action:hover(?::not\(:disabled\))?\{([^}]*)\}/)
  assert.ok(hover, '找不到 .soul-ws-action:hover 规则')
  assert.equal(
    /[^-]color\s*:/.test(hover[1]),
    false,
    `hover 不得改文字色（会让深底按钮变成黑底黑字）：${hover[1]}`
  )
  assert.match(
    hover[1],
    /background:var\(--dsw-alias-interactive-bg-hover\)/,
    'hover 必须走宿主的 interactive-bg-hover 背景'
  )
  // 自绘的主色按钮样式必须彻底移除（现在用 ui.Button 的 outline 变体）
  assert.equal(
    /'\.soul-ws-action-primary\{/.test(source),
    false,
    '不得再自绘主色按钮样式（.soul-ws-action-primary 已废弃）'
  )
  assert.ok(
    /variant: 'outline',\s*size: 'sm',[\s\S]{0,200}?workspaces\.bind/.test(source),
    '「绑定人设」必须走宿主 ui.Button 的 outline 变体'
  )
})

await check('C57 改绑/解绑是文字按钮：规格照抄宿主设置-模型页的编辑(secondaryButton)/删除(dangerButton)', async () => {
  // 用户指出：宿主设置-模型页的「编辑 / 删除」是**文字按钮**，不是图标按钮。
  // 我上一版误抄了同页面的 .iconButton（那是别处的图标形态），已纠正。
  //
  // 宿主真实实现（ui-settings-models 的 CSS 模块）：
  //   编辑 → .secondaryButton
  //     {border:.5px solid border-l3; color:label-primary; background:0 0}
  //     {border-radius:sm; height:28px; padding:0 10px; font-size:12px; line-height:18px}
  //     :hover{background:interactive-bg-hover-solid}
  //     :disabled{opacity:.4;cursor:default}
  //   删除 → .dangerButton（紧凑尺寸同上）
  //     {color:state-error-primary; background:0 0; border:none}   ← 无描边、红字
  //     :hover{background:interactive-bg-hover-danger}
  const rule = (cls) => {
    const m = source.match(new RegExp('\\.' + cls + '\\{[^}]*\\}'))
    assert.ok(m, '缺少样式规则 .' + cls)
    return m[0]
  }
  const base = rule('soul-ws-btn')
  assert.ok(/border:\.5px solid var\(--dsw-alias-border-l3\)/.test(base), '描边应为 .5px border-l3（宿主 secondaryButton 同款）')
  assert.ok(/height:28px/.test(base), '高度应为 28px（宿主紧凑尺寸）')
  assert.ok(/padding:0 10px/.test(base), '左右内边距应为 10px（宿主紧凑尺寸）')
  assert.ok(/font-size:12px/.test(base) && /line-height:18px/.test(base), '字号/行高应为 12/18（宿主紧凑尺寸）')
  assert.ok(/color:var\(--dsw-alias-label-primary\)/.test(base), '文字色应为 label-primary（宿主编辑按钮同款）')
  const hover = rule('soul-ws-btn:hover:not\\(:disabled\\)')
  assert.ok(/interactive-bg-hover-solid/.test(hover), '悬停底色应为 interactive-bg-hover-solid（宿主 secondaryButton 同款）')
  // 删除：无描边 + 红字 + 浅红悬停
  const danger = rule('soul-ws-btn-danger')
  assert.ok(/border:none/.test(danger), '删除按钮不应有描边（宿主 dangerButton 是 border:none）')
  assert.ok(/state-error-primary/.test(danger), '删除按钮应为红字（宿主 dangerButton 同款）')
  const dangerHover = rule('soul-ws-btn-danger:hover:not\\(:disabled\\)')
  assert.ok(/interactive-bg-hover-danger/.test(dangerHover), '删除悬停应为 danger 浅红底（宿主同款）')
  // 必须是文字按钮：工作区那一块不得引用图标组件。
  //
  // ⚠️ 原先这里是**全文**扫描 `/ui\.Icon\w+/`。0.13.0 给自绘下拉加了 chevron
  //（`ui.IconChevronDownOutlineRegular`）之后，这条就变成误报了 —— 判据得钉住
  //「哪些用途是允许的」，而不是「全文一个都不许有」。
  const iconNames = [...new Set([...source.matchAll(/ui\.Icon\w+/g)].map((m) => m[0]))]
  assert.deepEqual(
    iconNames,
    ['ui.IconChevronDownOutlineRegular'],
    'ui.Icon* 只应出现在自绘下拉的 chevron 上（工作区按钮必须是文字按钮）'
  )
  // 文案必须还在（文字按钮的核心：靠文字表达动作）
  assert.ok(/workspaces\.rebind/.test(source) && /workspaces\.unbindArmed/.test(source), '按钮文案应保留')
})

  // ==================== 侧栏「Soul 人设总览」面板（0.9.0-ap）====================
  //
  // 这一组守的是「总览页能不能真的画出来」：前面几组验的是设置页与会话页，
  // 而 main 面板是新槽位、新组件、新数据源（/api/soul/overview）——
  // 源文本里写了注册块，不代表它能渲染。

  /** 覆盖 /api/soul/overview 的桩数据。 */
  const stubOverview = (world, patch) => {
    world.routes['/api/soul/overview'] = () => (
      { ok: true, globalPersona: null, enabled: true, personas: { builtin: [], custom: [] }, workspaces: [], sessions: [], indexProblem: null, activityScanned: true, activityProblem: null, ...patch }
    )
  }

  /** 渲染总览并等 effect 收敛（与设置页同款：先 settle 一次触发 effect，再 drain）。 */
  const mountOverview = async (world, t) => {
    await world.runtime.settle(overviewElement(world, t))
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    return await world.runtime.settle(overviewElement(world, t))
  }

await check('C58 「Soul 人设总览」：main 面板常驻；侧栏图标按配置动态增删', async () => {
const world = await boot()
const panel = world.captured.sections.find((s) => s.options && s.options.name === 'main')
const rowNow = () => world.captured.sections.find((s) => s.options && s.options.name === 'sidebar.panellist')

// main 面板必须常驻：即便侧栏图标关掉，设置页「打开人设总览」仍要能 selectPanel 打开它。
assert.ok(panel, 'main 面板未注册：备用按钮点了会切到不存在的面板（看起来像没反应）')
assert.equal(panel.options.key, 'soul-persona-panel')

// Issue #3：默认 false ⇒ 首帧不应有侧栏图标（不强制占用位置）。
assert.equal(rowNow(), undefined, '默认关闭时侧栏图标不应注册')

// 打开开关 → store 更新 → sync 注册图标行。
world.controller.store.update((s) => { s.showOverviewInSidebar = true })
const row = rowNow()
assert.ok(row, '打开开关后侧栏图标应被注册')
assert.equal(panel.options.key, row.options.id, 'main 的 key 必须等于 panellist 的 id —— 宿主按 key 找面板')
assert.equal(row.options.order, 20, '入口 order 应为 20（排在宿主导航之后、不与它们抢位）')
assert.equal(row.options.label(), world.dicts.zh['nav.panelLabel'], '入口名应为「Soul 人设总览」')

// 再关掉 → 图标行被注销（位置真的释放，不是隐藏）。
world.controller.store.update((s) => { s.showOverviewInSidebar = false })
assert.equal(rowNow(), undefined, '关闭开关后侧栏图标必须被注销')
})

  await check('C59 总览「当前生效」：显示人设名与插画（插画优先，缺失才回退面具）', async () => {
    const world = await boot()
    stubOverview(world, { globalPersona: '资深架构师' })
    const tree = await mountOverview(world, world.dicts.zh)
    const names = findAllByClass(tree, 'soul-ov-cur-name')
    assert.equal(names.length, 1, '「当前生效」应只有一个名称节点')
    assert.ok(textOf(names[0]).includes('资深架构师'), '应显示当前生效的人设名')
    const arts = findAllByClass(tree, 'soul-ov-art')
    assert.equal(arts.length, 1, '应有一个插画容器')
    const img = findAll(arts[0], (n) => n.type === 'img')[0]
    assert.ok(img, '有插画时不应直接退化成面具：应经 fetch 取图后渲染 img')

    // 关键：src 必须是 objectURL（fetch 取回后的 Blob），**不能**是路由直连。
    // 路由直连给 <img src> 在桌面版带不上 Authorization 头 ⇒ 401 ⇒ 图被隐藏，
    // 这正是「插画怎么不显示了呢」的成因。
    assert.ok(/^blob:/.test(img.props.src), `插画应使用 fetch 转换后的 objectURL，实际 ${img.props.src}`)

    // 且必须真的按人设名请求过插画路由（不是拿了个空图就渲染）
    const artCall = fetchCalls.find((c) => c.path.startsWith('/api/soul/persona-art/'))
    assert.ok(artCall, '应请求过 persona-art 路由')
    assert.ok(/资深架构师/.test(decodeURIComponent(artCall.path)), '请求应带当前人设名（决定显示哪张图）')

    // 失败路径：取图 401 时必须回退面具（而不是留白或破图）
    const brokenWorld = await boot()
    artFailures.add('资深架构师')  // 必须在 boot 之后：boot 会重置这份集合
    stubOverview(brokenWorld, { globalPersona: '资深架构师' })
    const brokenTree = await mountOverview(brokenWorld, brokenWorld.dicts.zh)
    const brokenArt = findAllByClass(brokenTree, 'soul-ov-art')[0]
    assert.ok(brokenArt, '失败时插画容器仍应在')
    assert.equal(
      findAll(brokenArt, (n) => n.type === 'img').length,
      0,
      '取图失败时不应渲染 img（否则是破图）'
    )
    assert.ok(
      findAllByClass(brokenArt, 'soul-ov-art-fallback').length >= 1,
      '取图失败时应回退到面具图标'
    )
  })

  await check('C60 工作区按最近活跃倒序，没有时间的排最后（不当作 0）', async () => {
    const world = await boot()
    const now = Date.now()
    stubOverview(world, {
      workspaces: [
        { workspaceId: 'ws-old', title: '旧项目', path: 'D:\\old', sessionCount: 0, bound: false, persona: null, invalidPersona: false, lastActiveAt: now - 5 * 86400000 },
        { workspaceId: 'ws-new', title: '活跃项目', path: 'D:\\new', sessionCount: 2, bound: true, persona: '资深架构师', invalidPersona: false, lastActiveAt: now - 60000 },
        { workspaceId: 'ws-none', title: '从未活跃', path: 'D:\\none', sessionCount: 0, bound: false, persona: null, invalidPersona: false, lastActiveAt: null }
      ]
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const titles = findAllByClass(tree, 'soul-ov-ws-title').map(textOf)
    assert.deepEqual(titles, ['活跃项目', '旧项目', '从未活跃'], `应按最近活跃倒序且 null 排最后，实际 ${JSON.stringify(titles)}`)
    const actives = findAllByClass(tree, 'soul-ov-ws-active').map(textOf)
    assert.equal(actives.length, 3, '每个工作区都应有活跃时间列')
    assert.ok(actives[0].includes('1') || actives[0].includes('分钟'), `1 分钟前应显示为分钟级，实际「${actives[0]}」`)
    assert.ok(actives[2].includes('无会话'), `没有会话记录时应说「无会话」，实际「${actives[2]}」`)
  })

  await check('C61 含「本会话覆盖」的工作区自动展开，其余默认折叠', async () => {
    const world = await boot()
    stubOverview(world, {
      workspaces: [
        { workspaceId: 'ws-a', title: '有覆盖', path: 'D:\\a', sessionCount: 2, bound: true, persona: '资深架构师', invalidPersona: false, lastActiveAt: Date.now() },
        { workspaceId: 'ws-b', title: '无覆盖', path: 'D:\\b', sessionCount: 1, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() - 1000 }
      ],
      sessions: [
        { id: 'sess-a1', cwd: 'D:\\a', workspaceId: 'ws-a', persona: '极简主义者', hasOverride: true, overridePersona: '极简主义者' },
        { id: 'sess-a2', cwd: 'D:\\a', workspaceId: 'ws-a', persona: '资深架构师', hasOverride: false, overridePersona: null },
        { id: 'sess-b1', cwd: 'D:\\b', workspaceId: 'ws-b', persona: '资深架构师', hasOverride: false, overridePersona: null }
      ]
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const rows = findAllByClass(tree, 'soul-ov-session')
    assert.equal(rows.length, 2, `只有含本会话覆盖的工作区应展开（应有 2 条会话行），实际 ${rows.length}`)
    const overrides = findAllByClass(tree, 'soul-ov-session-src-override')
    assert.equal(overrides.length, 1, '有覆盖的那条会话应带覆盖标记')
    assert.ok(textOf(overrides[0]).includes(world.dicts.zh['ov.sessionOverride']), '标记文案应为「本会话覆盖」')
  })

  await check('C62 失效绑定：就地改绑（不再跳插件详情页）', async () => {
    // 原先「修复 ↗」要跳到插件详情页，改完还得切回来 —— 两次跳转只为了改
    // 一个下拉。而 controller.saveWorkspacePersona 早就现成，就地展开即可。
    const world = await boot()
    let saved = null
    let overviewCalls = 0
    world.routes['/api/soul/overview'] = () => {
      overviewCalls++
      return {
      ok: true,
      globalPersona: null,
      enabled: true,
      personas: { builtin: ['资深架构师'], custom: [] },
      workspaces: [
        { workspaceId: 'ws-bad', title: '坏绑定', path: 'D:\\bad', sessionCount: 0, bound: true, persona: '已删除的预设', invalidPersona: true, lastActiveAt: null }
      ],
      sessions: [],
      filtersApplied: { archived: true, children: true, registry: true }
      }
    }
    world.routes['/api/soul/workspaces'] = (call) => {
      if (call.method === 'GET') return { ok: true, workspaces: [] }
      saved = call.body
      return { ok: true, workspaces: [] }
    }
    // 可选项来自 store 里加载的预设库（不是 overview 响应里的 personas 字段）
    world.captured.provide.soulController.store.update((s) => {
      s.personas = { 资深架构师: { builtin: true } }
    })
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
    const tree = await mountOverview(world, world.dicts.zh)
    const fix = findAllByClass(tree, 'soul-ov-fix')
    assert.equal(fix.length, 1, '失效绑定应有一个「修复」按钮')
    assert.ok(textOf(fix[0]).includes('修复'), '按钮文案应为「修复」')
    assert.equal(textOf(fix[0]).includes('↗'), false, '不应再带 ↗（它不再跳转）')
    // 点「修复」→ 就地展开预设列表
    fix[0].props.onClick({ stopPropagation: () => {} })
    const after = await world.runtime.settle(overviewElement(world, world.dicts.zh))
    const picker = findAllByClass(after, 'soul-ov-picker')
    assert.equal(picker.length, 1, '点「修复」应就地展开改绑列表')
    const items = findAllByClass(after, 'soul-ov-picker-item')
    assert.ok(items.length >= 1, '应列出可选的人设')
    // 点某个人设 → 调 saveWorkspacePersona 提交
    const callsBeforeRebind = overviewCalls
    await items[0].props.onClick({ stopPropagation: () => {} })
    for (let i = 0; i < 10; i++) await new Promise((r) => drainTick(r))
    assert.ok(saved !== null, '应调用 saveWorkspacePersona 提交改绑')
    assert.equal(saved.workspaceId, 'ws-bad', '提交的应是这个工作区')
    assert.equal(saved.persona, '资深架构师', '提交的应是选中的人设')
    // 改绑成功后必须重拉：否则界面上那条失效绑定还标红，用户以为没生效
    assert.ok(
      overviewCalls > callsBeforeRebind,
      `改绑成功后应重拉总览（改绑前 ${callsBeforeRebind} 次，改绑后 ${overviewCalls} 次）`
    )
  })

  await check('C63 预设库：内置与自建分组列出，且所有名字都渲染出来', async () => {
    const world = await boot()
    stubOverview(world, {
      personas: { builtin: ['极简主义者', '资深架构师', '头脑风暴伙伴'], custom: ['专业的Li666'] }
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const names = findAllByClass(tree, 'soul-ov-lib-name')
    assert.equal(names.length, 4, `4 个预设都应列出，实际 ${names.length}`)
    const builtinTags = findAllByClass(tree, 'soul-ov-lib-name-builtin')
    assert.equal(builtinTags.length, 3, '内置预设应带内置标记（虚线胶囊）')
    const all = names.map(textOf).join('|')
    for (const p of ['极简主义者', '资深架构师', '头脑风暴伙伴', '专业的Li666']) {
      assert.ok(all.includes(p), `预设「${p}」应在列表里`)
    }
  })

  await check('C64 相对时间：负的时差归入「刚刚」，不显示「-N 分钟前」', async () => {
    const world = await boot()
    stubOverview(world, {
      workspaces: [
        { workspaceId: 'ws-future', title: '时钟偏快', path: 'D:\\f', sessionCount: 0, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() + 120000 }
      ]
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const active = findAllByClass(tree, 'soul-ov-ws-active')[0]
    assert.ok(active, '应有活跃时间节点')
    assert.equal(textOf(active), world.dicts.zh['ov.justNow'], `时差为负应显示「刚刚」，实际「${textOf(active)}」`)
  })

  await check('C65 会话行显示会话标题，不是 UUID（标题缺席才退回短 id）', async () => {
    const world = await boot()
    stubOverview(world, {
      workspaces: [
        { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 2, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
      ],
      sessions: [
        { id: '0ea71bdb-3c97-46b9-889c-26e65505b7d7', title: '为人设总览加级联', workspaceId: 'ws-a', persona: '资深架构师', hasOverride: true, live: true },
        { id: '48bc79f4-31e8-49fd-84b1-1fe75028c720', title: null, workspaceId: 'ws-a', persona: null, hasOverride: false, live: false }
      ]
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const names = findAllByClass(tree, 'soul-ov-session-name').map(textOf)
    assert.equal(names.length, 2, '应有两条会话行')
    assert.equal(names[0], '为人设总览加级联', '第一条应显示会话标题')
    assert.equal(
      /[0-9a-f]{8}-[0-9a-f]{4}/.test(names[0]),
      false,
      '会话名里不应出现 UUID（用户认不出 id）'
    )
    assert.equal(names[1], '48bc79f4', '标题缺席时退回短 id（8 位），至少能认出来')
    // 关键回归：宿主的会话 id 常带 `session-` 前缀，slice(0,8) 会恰好切在前缀上，
    // 每行都显示成一样的「session-」—— 用户会以为是一堆脏数据（实际是显示 bug）。
    // 必须先剥前缀再截断。
    const prefixed = await (async () => {
      const w2 = await boot()
      stubOverview(w2, {
        workspaces: [
          { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 1, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
        ],
        sessions: [
          { id: 'session-5d29165d-348c-41f6-a7e0-3544a13a4318', title: null, workspaceId: 'ws-a', persona: null, hasOverride: true, live: false }
        ]
      })
      const tree2 = await mountOverview(w2, w2.dicts.zh)
      return findAllByClass(tree2, 'soul-ov-session-name').map(textOf)[0]
    })()
    assert.equal(prefixed, '5d29165d', '带 session- 前缀的 id 也必须显示为去前缀的短 id')
    assert.notEqual(prefixed, 'session-', '绝不能显示成光秃秃的 session-（那就是这个 bug 的样子）')
  })

  await check('C66 单个工作区会话过多时只列最近的 20 条，其余如实计数', async () => {
    const world = await boot()
    // 本机实测有一个工作区有 49 个会话：全展开会整屏都是会话行，
    // 反而看不到别的工作区。上限 20，余下的用一行小字说明。
    const many = []
    for (let i = 0; i < 25; i++) {
      many.push({
        id: 'sess-' + i,
        title: '会话 ' + i,
        workspaceId: 'ws-big',
        persona: '资深架构师',
        hasOverride: i === 0,
        live: false,
      })
    }
    stubOverview(world, {
      workspaces: [
        { workspaceId: 'ws-big', title: '大会话量', path: 'D:\\big', sessionCount: 25, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
      ],
      sessions: many
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const rows = findAllByClass(tree, 'soul-ov-session')
    assert.equal(rows.length, 20, `最多列 20 条，实际 ${rows.length}`)
    const notes = findAllByClass(tree, 'soul-ov-empty').map(textOf)
    const more = notes.find((x) => x.includes('还有'))
    assert.ok(more, '应该用一行小字说明还有多少个更早的会话')
    assert.ok(more.includes('5'), `应说明还有 5 个，实际「${more}」`)
  })

  await check('C67 预设库只给指引、不画跳转按钮（宿主没有打开设置页的公开能力）', async () => {
    // 为什么这条值得钉住：客户端 18 个服务（layout / locale / sessions / slots /
    // theme / timer / uiWorkspace / workspaces …）里**没有设置导航**，
    // pluginNavigation 只能打开插件页。所以「打开 设置→个性化」做不到；
    // 画一个点了没反应的按钮比不画更糟，改为一行指引。
    const world = await boot()
    stubOverview(world, { personas: { builtin: ['极简主义者'], custom: ['专业的Li666'] } })
    const navInject = world.captured.injected.find((i) => (Array.isArray(i.deps) ? i.deps : Object.keys(i.deps || {})).includes('pluginNavigation'))
    // 即使跳转服务存在（最有利的情况），预设库也不该有按钮
    navInject.cb({ pluginNavigation: { openBundle: () => {} } })
    const tree = await mountOverview(world, world.dicts.zh)
    const hints = findAllByClass(tree, 'soul-ov-hint').map(textOf)
    assert.equal(hints.length, 1, '预设库应有一行指引')
    assert.ok(hints[0].includes('个性化'), `指引应写明去「设置 → 个性化」，实际「${hints[0]}」`)
    // 预设库卡片里不得有按钮：找到卡片后确认卡片内没有 button
    const cards = findAllByClass(tree, 'soul-ov-card')
    const presetCard = cards.find((c) => textOf(c).includes(world.dicts.zh['ov.presets']))
    assert.ok(presetCard, '应找到预设库卡片')
    const buttons = findAll(presetCard, (n) => n.type === 'button')
    assert.equal(buttons.length, 0, `预设库卡片里不应有按钮（宿主无法打开设置页），实际 ${buttons.length} 个`)
  })

  await check('C68 总览面板的字号只取宿主类型阶梯，字重不超过 600', async () => {
    // 用户的反馈是「字体大小和宿主不统一」。根因不是随便调几个数字就完事：
    // 宿主 body **不设 font-size**，所以任何没写字号的行都继承 16px ——
    // 工作区名与会话名当时就是这样，比周围大一圈。
    //
    // 宿主实际的类型阶梯（从 dsh-web-frontend 的 index CSS 实测）：
    //   16/600/24 页面标题、14/600/22 卡片标题、13/500/1.5 行标签、
    //   12/400/1.6 说明、11/500/17 标签胶囊。字重最重 600（没有 700）。
    const LADDER = [10, 11, 12, 13, 14, 16]
    const lines = source.split('\n').filter((l) => /^\s*'\.soul-ov/.test(l))
    assert.ok(lines.length > 30, `应抽到足够多的总览规则，实际 ${lines.length}`)
    const bad = []
    const heavy = []
    for (const line of lines) {
      const m = line.match(/^\s*'\.([\w-]+)[^{]*\{([^}]*)\}/)
      if (!m) continue
      const cls = m[1]
      const body = m[2]
      const size = body.match(/font-size:\s*([\d.]+)px/)
      if (size) {
        const px = Number(size[1])
        if (!LADDER.includes(px)) bad.push(cls + '=' + px + 'px')
      }
      const weight = body.match(/font-weight:\s*(\d+)/)
      if (weight && Number(weight[1]) > 600) heavy.push(cls + '=' + weight[1])
    }
    assert.deepEqual(bad, [], '字号必须落在宿主类型阶梯上（' + LADDER.join('/') + '），越界的：' + bad.join(', '))
    assert.deepEqual(heavy, [], '字重不得超过 600（宿主没有 700）：' + heavy.join(', '))
    // 基准字号必须显式声明在面板根上：否则继承 body 的 16px
    const root = lines.find((l) => /^\s*'\.soul-ov\{/.test(l))
    assert.ok(root, '应有 .soul-ov 根规则')
    assert.match(root, /font-size:13px/, '面板根必须显式声明基准字号（13px，宿主行标签同规格）')
  })

  await check('C69 总览两阶段加载：先出主体，标题随后补（不再干等 5 秒）', async () => {
    // 用户实测：点开面板「加载中」约 5 秒。根因是读标题要为每个会话折叠整条
    // 事件流（34 个会话约 5 秒），而它与主体数据挤在同一个请求里。
    // 修法：阶段 1 只取主体（titles 关闭）立刻渲染，阶段 2 单独补标题。
    const world = await boot()
    // 记录两次请求的 URL：必须一次不带 titles、一次带 titles=1
    const calls = []
    world.routes['/api/soul/overview'] = (call) => {
      calls.push(String(call.search || ''))
      const wantTitles = String(call.search || '').includes('titles=1')
      return {
        ok: true,
        globalPersona: null,
        enabled: true,
        personas: { builtin: [], custom: [] },
        workspaces: [
          { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 1, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
        ],
        sessions: [
          { id: 'sess-1', title: wantTitles ? '真实标题' : null, workspaceId: 'ws-a', persona: null, hasOverride: true, live: false }
        ],
        filtersApplied: { archived: true, children: true, registry: true }
      }
    }
    const tree = await mountOverview(world, world.dicts.zh)
    // 阶段 1 必须已经画出来（不等标题）
    const rows = findAllByClass(tree, 'soul-ov-session')
    assert.ok(rows.length >= 1, '阶段 1 就应渲染出会话行，不能等标题')
    // 两次请求都发生过，且第一次不带 titles
    assert.equal(calls.length >= 2, true, `应发出两次请求（主体 + 标题），实际 ${calls.length} 次`)
    assert.equal(calls[0].includes('titles=1'), false, '第一次请求不得带 titles=1（否则又会等 5 秒）')
    assert.equal(calls.some((c) => c.includes('titles=1')), true, '应有第二次带 titles=1 的请求去补标题')
  })

  await check('C70 阶段 2 的标题真的显示出来（不是只在返回体里）', async () => {
    // 用户实测的坑：服务端**已经返回了标题**（17/34 条有 title），
    // 但界面还是全显示短 id —— 因为标题被合并进 view 时依赖了
    // 「函数式 setState 的 prev 一定是最新值」，那一步在真实 React 里失效了。
    //
    // 这条断言必须盯**渲染结果**，不能只盯请求有没有发。
    const world = await boot()
    world.routes['/api/soul/overview'] = (call) => {
      const wantTitles = String(call.search || '').includes('titles=1')
      return {
        ok: true,
        globalPersona: null,
        enabled: true,
        personas: { builtin: [], custom: [] },
        workspaces: [
          { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 2, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
        ],
        sessions: [
          { id: 'session-5d29165d-348c-41f6-a7e0-3544a13a4318', title: wantTitles ? 'dsh-soul插件开发' : null, workspaceId: 'ws-a', persona: null, hasOverride: true, live: true },
          { id: 'session-2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1', title: null, workspaceId: 'ws-a', persona: null, hasOverride: false, live: false }
        ],
        filtersApplied: { archived: true, children: true, registry: true }
      }
    }
    const tree = await mountOverview(world, world.dicts.zh)
    const names = findAllByClass(tree, 'soul-ov-session-name').map(textOf)
    assert.equal(names.length, 2, '应有两条会话行')
    assert.equal(names[0], 'dsh-soul插件开发', '阶段 2 拿到的标题必须显示出来（这是用户报的那条 bug）')
    assert.equal(names[1], '2c8f20e5', '没有标题的那条仍退回短 id')
  })

  await check('C71 空会话默认隐藏，但留可见开关可展开（不静默隐藏）', async () => {
    // 用户看到一堆 `2c8f20e5` 这样的 8 位 id，问「这些是什么」。
    // 查下来它们都是**从未对话过**的会话：日志里只有系统初始化事件
    // （permission/preset、sandbox/mode、agent/inbox/spliced…），
    // 没有一条 user/assistant 消息，所以折叠不出标题。
    //
    // 处置：默认**隐藏**（它们只是占位，会把有内容的挤下去），
    // 但必须留一个看得见的开关 —— 静默隐藏比显示一串 id 更糟。
    const world = await boot()
    world.routes['/api/soul/overview'] = (call) => {
      const wantTitles = String(call.search || '').includes('titles=1')
      return {
        ok: true,
        globalPersona: null,
        enabled: true,
        personas: { builtin: [], custom: [] },
        workspaces: [
          { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 3, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
        ],
        sessions: [
          { id: 'session-5d29165d-348c-41f6-a7e0-3544a13a4318', title: wantTitles ? 'dsh-soul插件开发' : null, workspaceId: 'ws-a', persona: null, hasOverride: true, blank: false, live: true },
          { id: 'session-2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1', title: null, workspaceId: 'ws-a', persona: null, hasOverride: false, blank: true, live: false },
          { id: 'session-48349b8b-f52f-4b70-9205-dbc478c520b7', title: null, workspaceId: 'ws-a', persona: null, hasOverride: false, blank: true, live: false }
        ],
        filtersApplied: { archived: true, children: true, registry: true }
      }
    }
    const tree = await mountOverview(world, world.dicts.zh)
    // 默认只显示非空会话
    const names = findAllByClass(tree, 'soul-ov-session-name').map(textOf)
    assert.equal(names.length, 1, `默认应只显示 1 条非空会话，实际 ${names.length}`)
    assert.equal(names[0], 'dsh-soul插件开发', '有标题的显示标题')
    // 但必须留开关，且写明有几个被隐藏
    const more = findAllByClass(tree, 'soul-ov-more')
    assert.equal(more.length, 1, '应有一个空会话开关（不能静默隐藏）')
    assert.ok(textOf(more[0]).includes('2'), `开关应写明有 2 个空会话，实际「${textOf(more[0])}」`)
    // 点开关后应显示出来
    more[0].props.onClick()
    const after = await world.runtime.settle(overviewElement(world, world.dicts.zh))
    const namesAfter = findAllByClass(after, 'soul-ov-session-name').map(textOf)
    assert.equal(namesAfter.length, 3, `点开关后应显示全部 3 条，实际 ${namesAfter.length}`)
    assert.ok(namesAfter.includes(world.dicts.zh['ov.blankSession']), '展开后空会话应标成「空会话」而不是一串 id')
  })

  await check('C72 标题走宿主 sessions store 的投影：第一屏就有，不等日志折叠', async () => {
    // 用户报「还是有一小段时间看到 session id」。根因是标题只能靠
    // sessionQuery.readTitleSnapshots（要折叠每个会话的完整事件流，约 5 秒），
    // 所以分两阶段：先短 id、后补标题 —— 那段等待就是「闪一下 id」。
    //
    // 正解：宿主自己维护了标题的**增量投影**（projectionValues.title），
    // 侧栏就是靠它秒显的。读同一份投影零日志读取，第一屏就能出标题。
    const world = await boot()
    // 桩：sessions store 已经带着标题投影
    const fakeSessions = {
      list: {
        getSnapshot: () => ({
          byId: {
            '5d29165d-348c-41f6-a7e0-3544a13a4318': {
              id: '5d29165d-348c-41f6-a7e0-3544a13a4318',
              projectionValues: { title: '投影里的标题' },
              displayTitle: '投影里的标题'
            },
            '2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1': {
              id: '2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1',
              displayTitle: '2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1'
            }
          }
        })
      }
    }
    const sessInject = world.captured.injected.find((i) => (Array.isArray(i.deps) ? i.deps : Object.keys(i.deps || {})).includes('sessions'))
    assert.ok(sessInject, '必须声明对 sessions 服务的依赖（标题的快速通道）')
    sessInject.cb({ sessions: fakeSessions })
    // 阶段 1 的响应里 title 全是 null —— 只有 store 有标题
    world.routes['/api/soul/overview'] = () => ({
      ok: true,
      globalPersona: null,
      enabled: true,
      personas: { builtin: [], custom: [] },
      workspaces: [
        { workspaceId: 'ws-a', title: '项目', path: 'D:\\a', sessionCount: 2, bound: false, persona: null, invalidPersona: false, lastActiveAt: Date.now() }
      ],
      sessions: [
        { id: 'session-5d29165d-348c-41f6-a7e0-3544a13a4318', title: null, workspaceId: 'ws-a', persona: null, hasOverride: true, blank: false, live: true },
        { id: 'session-2c8f20e5-43da-41b3-b72d-3f3e0b5da1a1', title: null, workspaceId: 'ws-a', persona: null, hasOverride: false, blank: true, live: false }
      ],
      filtersApplied: { archived: true, children: true, registry: true }
    })
    const tree = await mountOverview(world, world.dicts.zh)
    const names = findAllByClass(tree, 'soul-ov-session-name').map(textOf)
    assert.equal(names.length, 1, '空会话默认隐藏，只剩 1 条')
    assert.equal(names[0], '投影里的标题', '第一屏就该是标题（来自 sessions store 的投影，不等日志折叠）')
    assert.notEqual(names[0], '5d29165d', '不得先闪一下短 id')
  })

  await check('C73 首屏用骨架占位，不出现「加载中」文字闪烁', async () => {
    // 用户报「有个加载中，然后立刻出现」。数据只差约 100ms，但「加载中」
    // 三个字一闪会让人注意到延迟。骨架保持版面结构，视觉上是「正在成形」。
    //
    // 这条同时守住两件事：
    //   1) 首屏不得渲染「加载中」文案（用户看得见的那三个字）
    //   2) 必须有骨架节点 + 读屏可读的 aria-busy
    const world = await boot()
    // 让 overview 永不返回，把组件冻在「首屏」状态
    world.routes['/api/soul/overview'] = () => new Promise(() => {})
    const tree = await world.runtime.settle(overviewElement(world, world.dicts.zh))
    const loadingText = world.dicts.zh['ov.loading']
    // 只检查**可见**文本：读屏专用的 .soul-ov-visually-hidden 里本来就该有
    // 「加载中」，那是给辅助技术的，用户看不见 —— 把它算进来会误报。
    const hiddenNodes = new Set(findAllByClass(tree, 'soul-ov-visually-hidden'))
    const visibleText = (() => {
      const parts = []
      const walkVisible = (node) => {
        if (!node) return
        if (hiddenNodes.has(node)) return
        if (node.type === '#text') { parts.push(node.text); return }
        for (const c of node.children || []) walkVisible(c)
      }
      walkVisible(tree)
      return parts.join('')
    })()
    assert.equal(
      visibleText.includes(loadingText),
      false,
      `首屏不得渲染可见的「${loadingText}」文案（用户会注意到这一闪）`
    )
    const skeletons = findAllByClass(tree, 'soul-ov-skeleton')
    assert.ok(skeletons.length >= 4, `首屏应有骨架块，实际 ${skeletons.length}`)
    // 读屏仍要能知道正在加载
    const hidden = findAllByClass(tree, 'soul-ov-visually-hidden')
    assert.equal(hidden.length, 1, '应有只给读屏的「加载中」文本')
    assert.equal(textOf(hidden[0]), loadingText, '读屏文本应为「加载中」')
    // 容器标记 aria-busy
    const root = findAllByClass(tree, 'soul-ov')[0]
    assert.equal(root.props['aria-busy'], 'true', '首屏容器应标记 aria-busy')
  })

  await check('C74 自动刷新装在总览组件体内（不是别处），且按指纹过滤', async () => {
    // 真实场景：在设置页改了人设、或在插件详情页改绑了工作区，然后切回总览 ——
    // 之前看到的是挂载时那份旧快照，只能手动刷新浏览器。
    //
    // ⚠️ 这条最早只断言「源码里有 store.subscribe」，结果那段代码被插进了
    // **SoulWorkspaces**（工作区人设页）而不是 SoulOverview —— 断言照样通过，
    // 功能却从没在总览生效。所以现在必须切出组件体来断言「在哪」。
    //
    // 实现要点（两条都不能丢）：
    //   ① 订阅 `controller.store`，不是靠重渲染让 deps 变化 —— store 通知是单跳，
    //      更可靠（面板可能被宿主保活、渲染被跳过）。
    //   ② 用**指纹**过滤：store 里有 loading/saving 这类高频字段，
    //      全量响应会把面板刷成幻灯片。
    const body = componentBody(source, 'SoulOverview')
    assert.ok(body !== '', '找不到 SoulOverview 组件体')
    assert.match(body, /const store = controller\.store/, 'SoulOverview 必须订阅 controller.store')
    assert.match(body, /const unsubscribe = store\.subscribe\(\(\) => \{/, 'SoulOverview 必须真的订阅 store')
    assert.match(body, /return unsubscribe/, 'effect 必须返回退订函数（否则泄漏 / 重复订阅）')
    assert.match(body, /const fingerprintOf = \(snapshot\) => \{/, 'SoulOverview 必须有指纹函数')
    assert.match(body, /const next = fingerprintOf\(store\.getSnapshot\(\)\)/, '通知时重算指纹')
    assert.match(body, /if \(next === last\) return/, '指纹没变就不重拉（防高频字段刷屏）')
    assert.match(body, /void reload\(\)/, '指纹变了要重拉')
    // 指纹必须覆盖「人设库 / 工作区绑定 / 人格字段」三类
    const fp = body.slice(body.indexOf('const fingerprintOf'), body.indexOf('const fingerprintOf') + 900)
    assert.match(fp, /personas/, '指纹要含人设库')
    assert.match(fp, /bindings/, '指纹要含工作区绑定')
    assert.match(fp, /style|headingLists/, '指纹要含人格字段')
    // 不得把高频字段算进指纹
    assert.equal(/s\.saving|s\.loading|s\.error/.test(fp), false, 'saving/loading/error 不得进指纹（会把面板刷成幻灯片）')
    // 切回面板的兜底也必须在总览里
    assert.match(body, /isOverviewVisible\(\)/, 'SoulOverview 必须有「切回面板」判断')
    assert.match(body, /layoutService\.subscribe/, 'SoulOverview 必须订阅 layout 变化')
  })

  await check('C75 当前生效卡片可就地切换全局人设（不必去设置页走四步）', async () => {
    // 总览页最高频的动作是「换成这个人设」。原先要：设置页 → 展开人设预设
    // → 找到那张卡 → 点使用，四步。现在一进面板就能换。
    //
    // 刻意不搬整个预设管理（那是 310 行 + 依赖编辑草稿），只搬「切换」：
    // 创建/编辑预设需要设置页的表单草稿态（dirty / personaName /
    // applyAfterSave），搬过来就是残缺功能，留在设置页是对的。
    const world = await boot()
    let used = null
    let overviewCalls = 0
    world.routes['/api/soul/overview'] = () => {
      overviewCalls++
      return {
        ok: true,
        globalPersona: '当前这个人设',
        enabled: true,
        personas: { builtin: [], custom: [] },
        workspaces: [],
        sessions: [],
        filtersApplied: { archived: true, children: true, registry: true }
      }
    }
    world.routes['/api/soul/personas/use'] = (call) => {
      used = call.body
      return {
        ok: true,
        config: { enabled: true, nickname: '', occupation: '', bio: '', style: 'professional', headingLists: 'default', emoji: 'default', tables: 'default', replyLength: 'normal', language: 'zh', customInstructions: '', toolConfirm: 'default', trail: { enabled: false, color: '', speed: 'normal', width: 'normal' } }
      }
    }
    // 可选预设来自 store（与工作区改绑同一个来源）
    world.captured.provide.soulController.store.update((s) => {
      s.personas = { 当前这个人设: { builtin: false }, 另一个预设: { builtin: true } }
    })
    for (let i = 0; i < 6; i++) await new Promise((r) => drainTick(r))
    const element = overviewElement(world, world.dicts.zh)
    let tree = await world.runtime.settle(element)
    // 「使用（全局）▾」按钮在「当前生效」卡片标题栏
    const sw = findAllByClass(tree, 'soul-ov-switch')
    assert.equal(sw.length, 1, '「当前生效」卡片应有一个切换全局人设的按钮')
    assert.equal(textOf(sw[0]), world.dicts.zh['ov.switch'], '按钮文案应与统一口径一致')
    assert.equal(sw[0].props['aria-expanded'], 'false', '默认应收起（aria-expanded=false）')
    // 点开 → 列出预设胶囊
    sw[0].props.onClick()
    tree = await world.runtime.settle(element)
    const picker = findAllByClass(tree, 'soul-ov-picker')
    assert.equal(picker.length, 1, '点「切换」应展开预设列表')
    const items = findAllByClass(tree, 'soul-ov-picker-item')
    assert.equal(items.length, 2, '应列出 2 个预设')
    // 当前那个要标出来（一眼看出「现在指向它」）
    const current = findAllByClass(tree, 'soul-ov-picker-item-current')
    assert.equal(current.length, 1, '当前人设应被标出')
    assert.equal(textOf(current[0]), '当前这个人设', '标出的应是当前生效的那个')
    // 点另一个 → 调 usePersona 并重拉
    const target = items.find((i) => textOf(i) === '另一个预设')
    assert.ok(target, '应能点到「另一个预设」')
    const callsBefore = overviewCalls
    await target.props.onClick()
    for (let i = 0; i < 12; i++) await new Promise((r) => drainTick(r))
    assert.ok(used !== null, '应调用 usePersona 提交')
    assert.equal(used.name, '另一个预设', '提交的应是选中的预设名')
    assert.ok(
      overviewCalls > callsBefore,
      `切换成功后应重拉总览（切换前 ${callsBefore} 次，切换后 ${overviewCalls} 次）`
    )
  })

/**
 * 切出某个组件函数的函数体（用于断言「这段代码写在哪个组件里」）。
 *
 * 为什么需要：源文本断言只能证明「代码存在」，不能证明「装在了正确的地方」。
 * 自动刷新的订阅就曾因此被插进 SoulWorkspaces 却照样通过断言 ——
 * 功能从没在总览生效，测试全绿。
 *
 * 组件按 4 空格缩进的 `function Name(props) {` 识别，遇到下一个同级 function 即止。
 */
function componentBody(text, name) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => new RegExp(`^    function ${name}\\(`).test(l))
  if (start < 0) return ''
  let end = lines.length
  for (let k = start + 1; k < lines.length; k++) {
    if (/^    function \w+\(/.test(lines[k])) { end = k; break }
  }
  return lines.slice(start, end).join('\n')
}

  await check('C76 展开多个工作区后预设库仍可达：面板自己滚动', async () => {
    // 用户反馈：把所有工作区都展开后，下方的预设库被顶出可见区，看不到也点不到。
    //
    // 为什么不用纯 CSS（height:100%）：宿主把 main 面板放在它的布局容器里，
    // 那些类名 hash 过、CSS 打在 web 前端 bundle 里，插件无法可靠假设
    // 「父容器高度可继承」。height:100% 落在 auto 高度的容器上就是失效的。
    //
    // 所以沿祖先链找**第一个会裁剪内容的容器**，用它高度约束自己。
    // 这样不论宿主怎么排布都成立，且内容不超出时不会多一条没用的滚动槽。
    const body = componentBody(source, 'SoulOverview')
    assert.ok(body !== '', '找不到 SoulOverview 组件体')
    // 三种状态统一包进滚动区（错误 / 骨架 / 正常），不能只包正常态
    assert.match(body, /className: 'soul-ov-scroll', ref: scrollRef/, '必须用滚动容器包住全部状态')
    assert.match(body, /const scrollRef = React\.useRef\(null\)/, '必须有 scrollRef')
    // 必须沿祖先链找裁剪容器（而不是假设直接父容器）
    assert.match(body, /let node = el\.parentElement/, '必须从父元素开始向上找')
    assert.match(body, /overflowY !== .visible./, '必须按 overflowY 判断哪个祖先会裁剪')
    assert.match(body, /node\.clientHeight > 0/, '必须用有实际高度的祖先')
    assert.match(body, /el\.style\.maxHeight = `\$\{limit\}px`/, '必须把祖先可见高度设为自身上限')
    // 找不到裁剪容器时不得硬加高度（否则多一层嵌套滚动）
    assert.match(body, /el\.style\.removeProperty\('max-height'\)/, '找不到裁剪容器时应清掉上限')
    // 窗口/内容尺寸变化要跟随，否则窗口缩放后高度就错了
    assert.match(body, /new globalThis\.ResizeObserver\(sync\)/, '必须用 ResizeObserver 跟随尺寸变化')
    assert.match(body, /observer\.disconnect\(\)/, '必须断开观察（否则卸载后泄漏）')
    // CSS 必须让内容可滚
    assert.match(source, /\.soul-ov-scroll\{[^}]*overflow-y:auto/, '.soul-ov-scroll 必须可纵向滚动')
    assert.match(source, /\.soul-ov-scroll\{[^}]*overscroll-behavior:contain/, '滚到底不得把滚动传给外层')
  })

  await check('C77 「切换」按钮规格必须与宿主 Button 的 sm+outline 一致', async () => {
    // 用户反馈：切换人设按钮的样式和宿主不统一。
    //
    // 规格取自宿主 Button.module.css（hash `_1rv3m_`，已核对真实声明）：
    //   基础  border:none; border-radius:radius-md; font-size:14px; line-height:22px;
    //         color:label-primary; background:transparent; padding:0 14px; gap:4px
    //   sm    height:28px; font-size:12px; line-height:18px; padding:0 10px;
    //         border-radius:radius-sm
    //   outline  border:.5px solid border-l3; background:transparent
    //         hover interactive-bg-hover; active interactive-bg-active
    //   disabled cursor:not-allowed; opacity:.4
    //
    // 为什么选 outline 而不是 ghost：ghost 无边框，第一版就是「太轻」导致用户
    // 找不到按钮。outline 有 .5px 边框，既符合宿主规格又保证可辨。
    //
    // 这条守「规格不得漂移」：以后谁调这个按钮，都得先回到宿主的定义。
    const css = source.slice(source.indexOf('.soul-ov-switch{'), source.indexOf('.soul-ov-switch{') + 600)
    assert.ok(css !== '', '找不到 .soul-ov-switch 规则')
    const decl = (prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(css)
      return m ? m[1].trim() : ''
    }
    // 尺寸：宿主 sm 变体
    assert.equal(decl('height'), '28px', '高度必须与宿主 sm 一致（28px）')
    assert.equal(decl('font-size'), '12px', '字号必须与宿主 sm 一致（12px）')
    assert.equal(decl('line-height'), '18px', '行高必须与宿主 sm 一致（18px）')
    assert.equal(decl('padding'), '0 10px', '内边距必须与宿主 sm 一致（0 10px）')
    assert.equal(decl('border-radius'), 'var(--dsw-radius-sm)', '圆角必须用 sm 变体的 radius-sm')
    // outline 变体：.5px 细边框 + 透明底 + 正文色
    assert.equal(decl('border'), '.5px solid var(--dsw-alias-border-l3)', '边框必须与宿主 outline 一致（.5px border-l3）')
    assert.equal(decl('background'), 'transparent', '背景必须与宿主 outline 一致（transparent）')
    assert.equal(decl('color'), 'var(--dsw-alias-label-primary)', '文字色必须用 label-primary（不是品牌色）')
    assert.equal(decl('gap'), '4px', '图标/文字间距必须与宿主一致（4px）')
    // 交互态：宿主有 hover / active / disabled 三态
    assert.match(source, /\.soul-ov-switch:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, 'hover 必须用宿主的 interactive-bg-hover')
    assert.match(source, /\.soul-ov-switch:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-active\)\}/, '必须有 active 态（宿主有）')
    assert.match(source, /\.soul-ov-switch:disabled\{[^}]*opacity:\.4/, 'disabled 必须 opacity:.4（与宿主一致）')
    // 不得出现重复的 hover 规则（此前写了两条，后者覆盖前者）
    const hovers = source.match(/\.soul-ov-switch:hover[^{]*\{/g) || []
    assert.equal(hovers.length, 1, `不得有重复的 hover 规则（实际 ${hovers.length} 条）`)
  })

  await check('C78 「取消本会话的临时人设」规格与宿主 md+outline 一致', async () => {
    // 用户反馈：人设 tab 下这个按钮的样式和宿主不统一。
    //
    // 原实现有三处问题：
    //   1) 用 md 的 36px 高度配 sm 的 12px/18px 字号 —— 宿主没有这种组合
    //   2) 边框色用 settings-card-stroke，宿主 outline 用 border-l3
    //   3) 通过 .soul-session-chip-clear 叠品牌蓝边框+文字，而宿主 outline 就是正文色
    //
    // 还有一处设计缺陷：它和**工作区页的预设胶囊**共用 .soul-session-chip。
    // 两者尺寸需求不同（本按钮与「用这个」配对走 md，胶囊是一组小选项走 sm），
    // 共用一个类改一个就坏另一个。所以拆出独立的 .soul-session-clear。
    //
    // 规格对齐宿主 Button.module.css 的 md + outline：
    //   height:36px · padding:0 14px · radius-md · font-size:14px · line-height:22px
    //   border:.5px solid border-l3 · background:transparent · color:label-primary
    //   hover:interactive-bg-hover · active:interactive-bg-active · disabled:.4
    const at = source.indexOf('.soul-session-clear{')
    assert.ok(at > 0, '找不到 .soul-session-clear 规则')
    const css = source.slice(at, at + 600)
    const decl = (prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(css)
      return m ? m[1].trim() : ''
    }
    // 尺寸：宿主 md 变体
    assert.equal(decl('height'), '36px', '高度必须与宿主 md 一致（36px）')
    assert.equal(decl('font-size'), '14px', '字号必须与宿主 md 一致（14px）')
    assert.equal(decl('line-height'), '22px', '行高必须与宿主 md 一致（22px）')
    assert.equal(decl('padding'), '0 14px', '内边距必须与宿主基础一致（0 14px）')
    assert.match(decl('border-radius'), /^var\(--dsw-radius-md/, '圆角必须用 md 变体的 radius-md')
    // outline 变体
    assert.equal(decl('border'), '.5px solid var(--dsw-alias-border-l3)', '边框必须与宿主 outline 一致')
    assert.equal(decl('background'), 'transparent', '背景必须透明（outline 语义）')
    assert.equal(decl('color'), 'var(--dsw-alias-label-primary)', '文字色必须用 label-primary')
    // ★ 不得用品牌色 —— 这就是用户说的「不统一」
    assert.equal(/brand-primary/.test(css), false, '不得用品牌色（宿主 outline 按钮是正文色）')
    // 三态必须齐全（宿主 Button 有）
    assert.match(source, /\.soul-session-clear:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, 'hover 必须用 interactive-bg-hover')
    assert.match(source, /\.soul-session-clear:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-active\)\}/, '必须有 active 态')
    assert.match(source, /\.soul-session-clear:disabled\{[^}]*opacity:\.4/, 'disabled 必须 opacity:.4')
    // 渲染处必须用这个类，且不得再叠旧变体
    assert.match(source, /className: 'soul-session-clear'/, '渲染必须用独立类 .soul-session-clear')
    assert.equal(/soul-session-chip-clear/.test(source), false, '旧变体 .soul-session-chip-clear 必须删掉')
    // 死代码不得残留
    assert.equal(/soul-session-chip-active/.test(source), false, '死代码 .soul-session-chip-active 必须删掉')
  })

  await check('C79 失效绑定的「修复」按钮对齐宿主 sm+outline（红由 pill 承担）', async () => {
    // 原实现三处都不是宿主的写法：
    //   24px 高（宿主只有 md 36 / sm 28）、border:none（outline 应有 .5px）、
    //   danger 配色（宿主 Button 只有 primary/ghost/outline/toolbar/icon）。
    //
    // 关键判断：失效的红色语义**已由左侧 pill 承担**（.soul-ov-pill-bad 用同一套
    // danger token）。按钮再叠一层红底红字是重复强调，反而让人分不清
    // 「哪个是问题、哪个是操作」。所以按钮改灰，红留给 pill。
    //
    // 因此这条断言必须**成对**守住：按钮不得用 danger，**同时** pill 必须还在用
    // danger —— 否则改掉按钮却没保住 pill，警示就悄悄丢了。
    const at = source.indexOf('.soul-ov-fix{')
    assert.ok(at > 0, '找不到 .soul-ov-fix 规则')
    const css = source.slice(at, at + 600)
    const decl = (prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(css)
      return m ? m[1].trim() : ''
    }
    // 尺寸：宿主 sm 变体
    assert.equal(decl('height'), '28px', '高度必须与宿主 sm 一致（28px）')
    assert.equal(decl('font-size'), '12px', '字号必须与宿主 sm 一致（12px）')
    assert.equal(decl('line-height'), '18px', '行高必须与宿主 sm 一致（18px）')
    assert.equal(decl('padding'), '0 10px', '内边距必须与宿主 sm 一致（0 10px）')
    assert.equal(decl('border-radius'), 'var(--dsw-radius-sm)', '圆角必须用 sm 变体的 radius-sm')
    // outline 变体
    assert.equal(decl('border'), '.5px solid var(--dsw-alias-border-l3)', '边框必须与宿主 outline 一致')
    assert.equal(decl('background'), 'transparent', '背景必须透明（outline 语义）')
    assert.equal(decl('color'), 'var(--dsw-alias-label-primary)', '文字色必须用 label-primary')
    // ★ 按钮不得再用 danger 色（红已经由 pill 承担）
    assert.equal(/interactive-bg-hover-danger|state-error-primary/.test(css), false,
      '修复按钮不得再用 danger 色 —— 红色语义由 .soul-ov-pill-bad 承担')
    // ★ 配对断言：pill 必须仍在用 danger，否则警示丢了
    const pillAt = source.indexOf('.soul-ov-pill-bad{')
    assert.ok(pillAt > 0, '找不到 .soul-ov-pill-bad 规则')
    const pillCss = source.slice(pillAt, pillAt + 300)
    assert.match(pillCss, /state-error-primary/, 'pill 必须保留 danger 文字色（失效警示的最后一道）')
    assert.match(pillCss, /interactive-bg-hover-danger/, 'pill 必须保留 danger 背景')
    // 三态齐全（宿主 Button 有）
    assert.match(source, /\.soul-ov-fix:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, 'hover 必须用 interactive-bg-hover')
    assert.match(source, /\.soul-ov-fix:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-active\)\}/, '必须有 active 态')
    assert.match(source, /\.soul-ov-fix:disabled\{[^}]*opacity:\.4/, 'disabled 必须 opacity:.4')
    // 不得有重复的 hover 规则（此前残留一条旧的 :hover 会与新规则并存）
    const hovers = source.match(/\.soul-ov-fix:hover[^{]*\{/g) || []
    assert.equal(hovers.length, 1, `不得有重复的 hover 规则（实际 ${hovers.length} 条）`)
  })

  await check('C80 会话行可点击跳到主视图（护住 id 前缀与服务缺席降级）', async () => {
    // 原本这一行**有 hover 背景却没有 onClick** —— 看起来能点、点了没反应，
    // 比完全不给反馈更糟。
    //
    // 三个容易错的点，这条都守住：
    //   ① **id 形式**：注册表是 `session-<uuid>`，而宿主内部（sessions.retain）
    //      用无前缀的 `<uuid>` —— 不剥前缀 retain 就找不到会话
    //   ② **服务缺席降级**：拿不到 uiWorkspace 时不给可点样式，
    //      不画一个点不动的按钮
    //   ③ **hover 只给可点的行**：给不可点的行加 hover 等于承诺做不到的动作

    // ★ 结构前提：workspaceService 必须是**模块级**（4 空格缩进）。
    // 这次真的踩过：把 canOpenSession 插进了 SoulWorkspaces 内部的一个子组件，
    // 而 workspaceService 在模块级 —— 使用与声明不在同一作用域，直接 ReferenceError。
    const boxLine = source.split('\n').find((l) => l.includes('const workspaceService = (() => {'))
    assert.ok(boxLine !== undefined, '找不到 workspaceService 盒子')
    const indent = boxLine.match(/^\s*/)[0].length
    assert.equal(indent, 4, `workspaceService 必须是模块级（4 空格缩进），实际 ${indent} 空格`)

    // ★ 使用点必须落在 SoulOverview 内
    const body = componentBody(source, 'SoulOverview')
    assert.ok(body !== '', '找不到 SoulOverview 组件体')
    assert.match(body, /const \[canOpenSession, setCanOpenSession\] = React\.useState\(/, 'SoulOverview 内必须有 canOpenSession 状态')
    assert.match(body, /const openSessionOf = \(rawId\) => \{/, 'SoulOverview 内必须有 openSessionOf')

    // ★ 以下断言必须**只看 openSessionOf 的函数体**，不能看整个组件体。
    //
    // 踩过：一开始在 body 里搜 `replace(/^session-/, '')`，结果匹配到了
    // renderSessions 里标题规范化那处（`const normId = id.replace(...)`）——
    // 于是把「剥前缀」这行删掉，断言依然通过（假阳性）。
    // 断言范围过大会让变异测试失效，这是最难发现的一类。
    const handlerAt = body.indexOf('const openSessionOf = (rawId) => {')
    assert.ok(handlerAt >= 0, '找不到 openSessionOf 函数')
    // 到下一个同级缩进的 `}` 为止（该函数很短，800 字符足够覆盖）
    // 按括号配平精确切出函数体（handler 变长后固定 800 字符会截断，
    // 导致「结构存在但断言搜不到」的假失败）。
    const handlerBody = (() => {
      let depth = 0
      let started = false
      for (let i = handlerAt; i < body.length; i++) {
        if (body[i] === '{') { depth++; started = true }
        else if (body[i] === '}') { depth--; if (started && depth === 0) return body.slice(handlerAt, i + 1) }
      }
      return body.slice(handlerAt)
    })()

    // ★ id 形式：两种都试（不再押一种）
    //
    // 宿主 `resolveTarget` 的校验是：has(id) || summaries.some(s => s.sessionId === id)
    // || subagentAddress。而 `summaries` 只含**列表已加载**的会话、`sessions` 只含
    // **已实例化**的，所以哪个 id 形式能过取决于运行时状态，不能靠静态推断押一个。
    assert.match(handlerBody, /replace\(\/\^session-\/, ''\)/, '必须算出无前缀形式')
    // 必须真的包含**两种**形式；只写一个候选时两种都试就退化成「押一种」，
    // 而这正是原来的 bug。断言只查 candidates 是否存在是不够的（实测漏检）。
    assert.match(handlerBody, /\[bare, raw\]/, '候选必须同时包含无前缀与原样两种形式')
    assert.match(handlerBody, /const candidates = bare === raw \? \[raw\] : \[bare, raw\]/, '候选构造必须覆盖两种形式')
    assert.match(handlerBody, /for \(const candidate of candidates\)/, '必须按候选顺序逐个尝试')
    assert.match(handlerBody, /service\.openSession\(candidate\)/, '必须调用宿主 uiWorkspace.openSession')

    // ★ 失败必须被捕获 —— 但不能静默
    //
    // 最初这里是 `catch {}`，结果用户点了没反应、也无从得知原因。
    // 现在：捕获 + 把宿主原话显示到面板 + 打 console。
    assert.match(handlerBody, /catch \(err\)/, 'openSession 失败必须被捕获（不能抛到渲染层）')
    assert.match(handlerBody, /setOpenError\(t\('ov\.openFailed'/, '失败必须把原因显示出来，不得静默')
    assert.match(handlerBody, /console\.warn/, '失败同时要打 console 便于排查')
    assert.match(body, /className: 'soul-ov-open-error'/, '面板必须渲染失败提示')
    assert.match(body, /setOpenError\(null\)/, '提示必须可关闭')

    // ★ 降级：服务缺席时不给可点样式
    assert.match(body, /const openable = canOpenSession/, '可点性必须由服务可用性决定')
    assert.match(body, /openable \? 'soul-ov-session soul-ov-session-openable' : 'soul-ov-session'/, '服务缺席时不得带可点样式')

    // ★ 键盘可达：div 要显式声明按钮语义 + 自己处理 Enter / Space
    assert.match(body, /role: 'button'/, '可点行必须有 role=button')
    assert.match(body, /tabIndex: 0/, '可点行必须可聚焦（tabIndex 0）')
    assert.match(body, /ev\.key === 'Enter' \|\| ev\.key === ' '/, '必须处理 Enter 与 Space')
    assert.match(body, /ev\.preventDefault\(\)/, 'Space 必须 preventDefault（否则页面会滚动）')

    // ★ CSS：hover 只给可点的行；旧的无条件 hover 必须删掉
    assert.match(source, /\.soul-ov-session-openable\{cursor:pointer\}/, '可点行必须显示 pointer 光标')
    assert.match(source, /\.soul-ov-session-openable:hover\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, '可点行 hover 必须有反馈')
    assert.equal(/\.soul-ov-session:hover\{/.test(source), false, '不得给所有行加 hover（不可点的行不该有反馈）')
    assert.match(source, /\.soul-ov-session-openable:focus-visible\{outline:/, '可点行必须有键盘焦点样式')
  })

  await check('C81 预设胶囊规格与宿主 sm+outline 一致', async () => {
    // 工作区页展开后的预设胶囊：原实现是「36px 高度（md 档）+ 12px 字号
    // （sm 档）」—— 宿主没有这种组合（md 配 14px、sm 配 12px）。
    //
    // 它是一组并排的小选项，本该走 sm。其余不符项一并改掉：
    //   padding 0 14px（基础）→ 0 10px（sm）
    //   圆角 radius-md → radius-sm
    //   边框色 settings-card-stroke → border-l3（outline 变体的标准边框）
    //   hover 用品牌色描边+文字 → interactive-bg-hover 背景（宿主写法）
    //   disabled opacity .5 / cursor default → .4 / not-allowed
    //
    // focus-visible 保留品牌色焦点环：宿主 Button 用全局焦点样式，而这里
    // 是自绘按钮，自己给焦点环更稳妥；它只在键盘操作时出现，不影响常态配色。
    const at = source.indexOf('.soul-session-chip{')
    assert.ok(at > 0, '找不到 .soul-session-chip 基础规则')
    // 只取基础规则本身（到第一个 } 为止），避免把 :hover/:disabled 混进来
    const base = source.slice(at, source.indexOf('}', at) + 1)
    const decl = (prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(base)
      return m ? m[1].trim() : ''
    }
    // 尺寸：宿主 sm 变体
    assert.equal(decl('height'), '28px', '高度必须与宿主 sm 一致（28px）')
    assert.equal(decl('font-size'), '12px', '字号必须与宿主 sm 一致（12px）')
    assert.equal(decl('line-height'), '18px', '行高必须与宿主 sm 一致（18px）')
    assert.equal(decl('padding'), '0 10px', '内边距必须与宿主 sm 一致（0 10px）')
    assert.equal(decl('border-radius'), 'var(--dsw-radius-sm)', '圆角必须用 sm 变体的 radius-sm')
    // outline 变体
    assert.equal(decl('border'), '.5px solid var(--dsw-alias-border-l3)', '边框必须与宿主 outline 一致')
    assert.equal(decl('background'), 'transparent', '背景必须透明（outline 语义）')
    assert.equal(decl('color'), 'var(--dsw-alias-label-primary)', '文字色必须用 label-primary')
    // 不得残留旧的非宿主取值
    assert.equal(/settings-card-stroke/.test(base), false, '不得再用 settings-card-stroke（outline 用 border-l3）')
    assert.equal(/radius-md/.test(base), false, '不得再用 radius-md（sm 变体用 radius-sm）')
    assert.equal(/brand-primary/.test(base), false, '基础规则不得用品牌色（hover 应是背景变化）')
    // 三态齐全（宿主 Button 有）
    assert.match(source, /\.soul-session-chip\{/, '基础规则必须存在')
    assert.match(source, /\.soul-session-chip:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, 'hover 必须用 interactive-bg-hover')
    assert.match(source, /\.soul-session-chip:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-active\)\}/, '必须有 active 态')
    assert.match(source, /\.soul-session-chip:disabled\{[^}]*opacity:\.4/, 'disabled 必须 opacity:.4（宿主取值）')
    assert.match(source, /\.soul-session-chip:disabled\{[^}]*cursor:not-allowed/, 'disabled 必须是 not-allowed')
    // 不得有重复的 hover 规则
    const hovers = source.match(/\.soul-session-chip:hover[^{]*\{/g) || []
    assert.equal(hovers.length, 1, `不得有重复的 hover 规则（实际 ${hovers.length} 条）`)
  })

  await check('C82 「用这个」与「取消」并排：字号行高必须一致，且符合宿主 md', async () => {
    // 这一行里两个按钮并排（.soul-persona-actions 容器内）：
    //   「用这个」          = soul-persona-action（md + primary）
    //   「取消本会话的临时人设」= soul-session-clear（md + outline）
    //
    // 改之前：「用这个」是 13px / font-weight 600 / line-height 20px，
    // 而「取消」是 14px / 继承字重 / 22px —— 同一行字号差 1px、字重还不同。
    // 用户反复反馈的「不统一」就是这种**局部不一致**。
    //
    // 宿主 md 的规格是 14px / 22px / 不设字重（继承），两个按钮都对它。
    const ruleOf = (cls) => {
      const at = source.indexOf(`.${cls}{`)
      if (at < 0) return ''
      return source.slice(at, source.indexOf('}', at) + 1)
    }
    const declOf = (css, prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(css)
      return m ? m[1].trim() : ''
    }

    const primaryBtn = ruleOf('soul-persona-action')
    assert.ok(primaryBtn !== '', '找不到 .soul-persona-action 规则')
    // 尺寸：宿主 md
    assert.equal(declOf(primaryBtn, 'height'), '36px', '「用这个」高度必须与宿主 md 一致（36px）')
    assert.equal(declOf(primaryBtn, 'font-size'), '14px', '「用这个」字号必须与宿主 md 一致（14px）')
    assert.equal(declOf(primaryBtn, 'line-height'), '22px', '「用这个」行高必须与宿主 md 一致（22px）')
    assert.equal(declOf(primaryBtn, 'padding'), '0 14px', '「用这个」内边距必须与宿主基础一致（0 14px）')
    assert.match(declOf(primaryBtn, 'border-radius'), /^var\(--dsw-radius-md/, '「用这个」圆角必须用 md 的 radius-md')
    // primary 变体配色
    assert.equal(declOf(primaryBtn, 'background'), 'var(--dsw-alias-button-primary-fill)', '背景必须用 button-primary-fill')
    assert.equal(declOf(primaryBtn, 'color'), 'var(--dsw-alias-label-primary-foreground)', '文字色必须用 label-primary-foreground')
    // 宿主 Button 不设字重（继承）—— 设了就会与邻居不一致
    assert.equal(/font-weight/.test(primaryBtn), false, '不得设 font-weight（宿主 Button 继承正文）')

    // ★ 核心：两个并排按钮的字号与行高必须相同
    const outlineBtn = ruleOf('soul-session-clear')
    assert.ok(outlineBtn !== '', '找不到 .soul-session-clear 规则')
    assert.equal(
      declOf(primaryBtn, 'font-size'),
      declOf(outlineBtn, 'font-size'),
      '同一行两个按钮的字号必须一致'
    )
    assert.equal(
      declOf(primaryBtn, 'line-height'),
      declOf(outlineBtn, 'line-height'),
      '同一行两个按钮的行高必须一致'
    )
    assert.equal(
      declOf(primaryBtn, 'height'),
      declOf(outlineBtn, 'height'),
      '同一行两个按钮的高度必须一致'
    )

    // 容器允许换行：字号统一到 14px 后，长文本按钮在窄容器里不硬挤
    const row = ruleOf('soul-persona-actions')
    assert.ok(row !== '', '找不到 .soul-persona-actions 容器规则')
    assert.match(row, /flex-wrap:wrap/, '容器必须允许换行（避免长文本按钮被压缩溢出）')
  })

  await check('C83 空会话开关的对比度必须达 WCAG AA（可交互控件）', async () => {
    // P4 深色/浅色实测（CDP + alpha 合成，真实宿主 token，11px）：
    //   label-tertiary   亮 3.71 / 暗 6.53  → 亮色低于 AA 的 4.5
    //   label-secondary  亮 5.80 / 暗 9.25  → 达标
    //
    // 它是**可交互控件**（点开才看到那 6 个空会话），对比度要求比装饰性说明文字高，
    // 所以用 label-secondary。原先把 label-tertiary 用在这里是抄了「次要说明」的规格。
    //
    // 对照：.soul-ov-pill-bad（失效预设名）保持 state-error-primary + danger 底，
    // 实测 4.15 / 3.53 —— 它是**状态标签**（UI 组件），适用 WCAG SC 1.4.11 的 3.0，
    // 达标；且红色是错误语义，换成灰会丢掉警示。
    const at = source.indexOf('.soul-ov-more{')
    assert.ok(at > 0, '找不到 .soul-ov-more 规则')
    const css = source.slice(at, source.indexOf('}', at) + 1)
    assert.match(css, /color:var\(--dsw-alias-label-secondary\)/, '空会话开关必须用 label-secondary（tertiary 在亮色下仅 3.71）')
    assert.equal(/label-tertiary/.test(css), false, '不得退回 label-tertiary（亮色对比度不达标）')
    // 它是可点的：必须保留 pointer 光标
    assert.match(css, /cursor:pointer/, '可交互控件必须显示 pointer 光标')
  })

  await check('C84 总体概览·会话覆盖维护：危险操作必须两步，扫描不完整不得给删除入口', async () => {
    // 会话覆盖回收本来只有两个入口：/soul sessions 命令、插件详情页按钮。
    // 总览面板是最自然的位置（它展示的正是「哪个工作区还有几个会话」），
    // 但删除不可逆，所以接进来必须守住三条：
    //
    //   ① 默认**不扫描** —— 清理是运维动作，不该在打开面板时悄悄跑一遍
    //      （要读全部 sidecar 并比对磁盘会话清单）
    //   ② 扫描不完整时**不给删除入口** —— 状态机那时对一切返回 keep，
    //      「没看到」不等于「已删除」；这是「缺证据时保留」在 UI 上的最后一道闸
    //   ③ 删除要**两步**：先预览，按钮变成「确认清理 N 项？」后才真删
    const body = componentBody(source, 'SoulOverview')
    const hook = componentBody(source, 'useSessionGc')
    assert.ok(body !== '', '找不到 SoulOverview 组件体')
    assert.ok(hook !== '', '找不到共用的会话覆盖清理状态机 useSessionGc')
    assert.equal((source.match(/const gc = useSessionGc\(controller, t\)/g) || []).length, 2, '详情页与总览必须共用同一个状态机，不得各写一套')

    // ① 默认不扫描
    assert.match(hook, /const \[plan, setPlan\] = React\.useState\(null\)/, '维护状态初始必须是 null（未扫描）')
    // 用精确形态断言：effect 回调体（不含嵌套 }）里不得出现扫描调用。
    // 原先写的是 /useEffect\\([\\s\\S]{0,400}scanSessionScopeGc/ —— 太宽，
    // 实测「挂载时自动扫描」的变体照样通过（因为更早的 useEffect 也在这个窗口里）。
    assert.equal(/useEffect\(\(\) => \{[^}]*scanSessionScopeGc/.test(hook), false, '不得在挂载时自动扫描（清理是运维动作）')
    assert.equal(/useEffect\(\(\) => \{[^}]*scanGc/.test(body), false, '不得在挂载时调用扫描函数')

    // ② dry-run 与真删走两个不同方法
    assert.match(hook, /controller\.scanSessionScopeGc\(\)/, '必须调用 dry-run 扫描')
    assert.match(hook, /controller\.applySessionScopeGc\(\)/, '必须调用真删方法')

    // ③ 真删按钮的三个条件缺一不可
    assert.match(hook, /const complete = plan !== null && plan\.scanComplete !== false/, '必须把「扫描完整」算成一个独立条件')
    assert.match(hook, /canApply: armed !== null && collectable > 0 && complete/, '真删必须同时满足：已预览 + 有可回收项 + 扫描完整')

    // ④ 扫描不完整时要显式说明，而不是静默显示 0
    assert.match(body, /t\('sessions\.scanIncomplete'\)/, '扫描不完整必须如实说明')

    // ⑤ 按钮用独立类名：复用 .soul-ov-fix 会让「修复绑定」与「清理回收」共享样式入口
    assert.match(body, /className: 'soul-ov-gc-btn'/, '维护按钮必须用独立类名 .soul-ov-gc-btn')
    assert.equal(/soul-ov-fix/.test(body.slice(body.indexOf('renderMaintenance'), body.indexOf('const body = ()'))), false, '维护区块不得复用 .soul-ov-fix')
    assert.match(source, /\.soul-ov-gc-btn\{[^}]*height:28px/, '维护按钮高度必须与宿主 sm 一致（28px）')
    assert.match(source, /\.soul-ov-gc-armed\{[^}]*state-error-primary/, 'armed 态必须用错误色（危险操作）')

    // ⑥ 删除后要有可见结果
    assert.match(hook, /t\('sessions\.collected'/, '清理后必须显示结果')
  })

  await check('C85 插件详情页的清理按钮：宿主 sm+outline，不得再是 26px', async () => {
    // `.soul-ws-action` 原本是 26px 高度 —— 宿主没有这一档（sm=28、md=36），
    // 是「自己发明的高度」。它同时还有三处偏差：
    //   · 边框用 settings-card-stroke（outline 变体应走 border-l3）
    //   · hover 用品牌色描边（宿主是 interactive-bg-hover 背景）
    //   · 缺 :active，disabled 用 .5 / cursor:default（宿主是 .4 / not-allowed）
    //
    // 这是插件里发现的第 6 处按钮规格不一致，也是最后一处。
    const at = source.indexOf('.soul-ws-action{')
    assert.ok(at > 0, '找不到 .soul-ws-action 基础规则')
    const base = source.slice(at, source.indexOf('}', at) + 1)
    const decl = (prop) => {
      const m = new RegExp(prop.replace(/[-]/g, '\\-') + ':([^;}]+)').exec(base)
      return m ? m[1].trim() : ''
    }
    // 宿主 sm 档位
    assert.equal(decl('height'), '28px', '高度必须与宿主 sm 一致（28px），26px 不在宿主档位上')
    assert.equal(decl('font-size'), '12px', '字号必须与宿主 sm 一致（12px）')
    assert.equal(decl('line-height'), '18px', '行高必须与宿主 sm 一致（18px）')
    assert.equal(decl('padding'), '0 10px', '内边距必须与宿主 sm 一致（0 10px）')
    assert.equal(decl('border-radius'), 'var(--dsw-radius-sm)', '圆角必须用 sm 变体的 radius-sm')
    // outline 变体
    assert.equal(decl('border'), '.5px solid var(--dsw-alias-border-l3)', '边框必须走 border-l3（outline 变体）')
    assert.equal(decl('background'), 'transparent', '背景必须透明（outline 语义）')
    assert.equal(decl('color'), 'var(--dsw-alias-label-primary)', '文字色必须用 label-primary')
    // 不得残留旧值
    assert.equal(/settings-card-stroke/.test(base), false, '不得再用 settings-card-stroke（outline 走 border-l3）')
    // 只禁「按钮类」出现 26px，不做全局禁令 ——
    // 实测踩过：.soul-trail-swatch / .soul-trail-picker 是 26×26 的**色板方块**与
    // 取色器，尺寸按图形需求定，不受按钮档位约束。全局禁令会误伤它们。
    assert.equal(
      /\.soul-(?:ws-action|ov-switch|ov-fix|gc-btn|session-clear|session-chip|persona-action)\{[^}]*height:26px/.test(source),
      false,
      '按钮类不得使用 26px 高度（宿主只有 sm=28 / md=36）'
    )
    // 三态齐全
    assert.match(source, /\.soul-ws-action:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, 'hover 必须走 interactive-bg-hover')
    assert.match(source, /\.soul-ws-action:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-active\)\}/, '必须有 active 态')
    assert.match(source, /\.soul-ws-action:disabled\{[^}]*opacity:\.4/, 'disabled 必须 opacity:.4（宿主取值）')
    assert.match(source, /\.soul-ws-action:disabled\{[^}]*cursor:not-allowed/, 'disabled 必须 not-allowed')
    // 危险态的 armed 样式由全站统一规范接管（见 C151），不再各自写一份 hover
    assert.match(source, /\.soul-ws-action-armed,/, '真删确认按钮必须接入全站统一的 armed 规范')
  })

  await check('C86 全部文本按钮必须落在宿主 sm/md 档位（自动发现，防新增违规）', async () => {
    // 这条不做「逐个类名点名」，而是**扫描全部 .soul-* 规则自动发现**。
    // 理由：逐条断言只能守住写它时想到的那些；而这个插件里按钮已经有 11 个，
    // 靠人肉盘点必然漏 —— 事实上我第一次手工盘点就漏了 4 个（24px 那组）。
    //
    // 宿主的按钮只有两个尺寸档：
    //   sm = 28px / 12px / 18px   md = 36px / 14px / 22px
    // 任何第三档（26、24、32…）都是自创的，会在混排时露出破绽。
    //
    // 判据：只挑**文本按钮**，用四个自动特征排除其它控件：
    //   · 有固定 width  → 方形/图标按钮（尺寸由图形决定，如翻页按钮 32×32）
    //   · 无边框 / border:none → 文字链接（如「显示 N 个空会话」）
    //   · 圆角 999px → 胶囊标签（如预设胶囊条目）
    //   · 没有 px 高度或字号 → 不是按钮

    // 从 css 数组里取规则（与插件运行时用的是同一份文本）
    const cssStart = source.indexOf('const css = [')
    const cssEnd = source.indexOf('].join', cssStart)
    assert.ok(cssStart > 0 && cssEnd > cssStart, '找不到 css 数组')
    const arr = source.slice(cssStart, cssEnd)
    const rules = []
    for (const line of arr.split('\n')) {
      const m = /^\s*'((?:[^'\\]|\\.)*)',?\s*$/.exec(line)
      if (!m) continue
      const text = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
      if (!text.includes('{')) continue
      rules.push(text)
    }
    assert.ok(rules.length > 200, `css 规则解析异常（只拿到 ${rules.length} 条）`)

    const get = (body, prop) => {
      const m = new RegExp('(?:^|;)' + prop + ':([^;}]+)').exec(body)
      return m ? m[1].trim() : ''
    }
    const seen = new Set()
    const textButtons = []
    for (const rule of rules) {
      const brace = rule.indexOf('{')
      if (brace < 0) continue
      const selector = rule.slice(0, brace)
      const body = rule.slice(brace + 1, rule.lastIndexOf('}'))
      // 只看基础类（不带伪类 / 后代 / 逗号选择器）
      if (!/^\.soul-[\w-]+$/.test(selector)) continue
      if (seen.has(selector)) continue
      seen.add(selector)
      const h = get(body, 'height')
      const fz = get(body, 'font-size')
      const cur = get(body, 'cursor')
      if (!/^\d+px$/.test(h)) continue
      if (!/^\d+px$/.test(fz)) continue
      if (!/pointer/.test(cur)) continue
      // 排除 ①：固定宽度 = 方形/图标按钮
      if (/^\d+px$/.test(get(body, 'width'))) continue
      // 排除 ②：无边框 = 文字链接
      const border = get(body, 'border')
      if (border === '' || /^none$/.test(border) || /^0$/.test(border)) continue
      // 排除 ③：胶囊标签
      if (/999px/.test(get(body, 'border-radius'))) continue
      textButtons.push({
        selector,
        height: parseInt(h, 10),
        fontSize: parseInt(fz, 10),
        lineHeight: get(body, 'line-height')
      })
    }

    // 防呆：扫描逻辑失效时不能静默通过
    assert.ok(
      textButtons.length >= 8,
      `扫描到的文本按钮太少（${textButtons.length} 个），判据可能失效了`
    )

    const SM = { height: 28, fontSize: 12, lineHeight: '18px' }
    const MD = { height: 36, fontSize: 14, lineHeight: '22px' }
    const fits = (b) => (b.height === SM.height && b.fontSize === SM.fontSize && b.lineHeight === SM.lineHeight)
      || (b.height === MD.height && b.fontSize === MD.fontSize && b.lineHeight === MD.lineHeight)

    const offenders = textButtons.filter((b) => !fits(b))
    assert.equal(
      offenders.length,
      0,
      `以下文本按钮不符合宿主 sm(28/12/18) 或 md(36/14/22)：\n`
        + offenders.map((b) => `  ${b.selector} → ${b.height}px / ${b.fontSize}px / ${b.lineHeight}`).join('\n')
        + '\n（新增按钮请改用上述两档；方形图标按钮请显式给 width，会自动排除）'
    )
  })

  await check('C87 引用作为上下文：按会话分桶、选区不塌陷、经 context 送达', async () => {
    // 这个功能横跨客户端与宿主，所以一条断言同时查两端 —— 断任何一端都会「功能消失」，
    // 而两端各自看起来都正常，正是最难排查的形态。
    const host = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')

    // ── 客户端 ──
    // ① 引用层必须**按会话分桶**：A 会话的引用绝不能出现在 B 会话的请求里，
    //    那比不送达更糟（模型会以为你说了一段你没说的话）。
    assert.match(source, /const quoteBuckets = new Map\(\)/, '引用层必须是模块级 Map（跨槽位共享）')
    assert.match(source, /function quoteBucketOf\(sessionId\)/, '必须有按 sessionId 取桶的函数')
    // ★ 光有函数还不够：必须真的**用 sessionId 派生桶键**。
    // 实测漏检过 —— 只断言函数存在时，把 key 写成空常量（所有会话共用一个桶）
    // 这个变体照样通过，而这正是最危险的失败形态（跨会话串引用）。
    const bucketFnAt = source.indexOf('function quoteBucketOf(sessionId)')
    const bucketFn = source.slice(bucketFnAt, bucketFnAt + 420)
    assert.match(bucketFn, /const key = [^\n]*sessionId/, '桶键必须由 sessionId 派生（不能用常量）')
    assert.match(bucketFn, /quoteBuckets\.get\(key\)/, '必须按该键取桶')
    // 模块级：引用层不能写在组件体内（组件重挂载会丢，两个槽位也共享不到）
    const bucketIndent = source.split('\n').find((l) => l.includes('const quoteBuckets = new Map()'))
    assert.ok(bucketIndent !== undefined, '找不到 quoteBuckets 声明')
    assert.equal(bucketIndent.match(/^\s*/)[0].length, 4, 'quoteBuckets 必须是模块级（4 空格缩进）')

    // ② 按钮按下时不得塌陷选区 —— 否则「选中一段再点」永远拿不到那段话
    assert.match(source, /onMouseDown: \(ev\) => ev\.preventDefault\(\)/, '引用按钮必须 onMouseDown preventDefault')
    assert.match(source, /window\.getSelection\(\)/, '必须从 window.getSelection() 取选区文本')

    // ③ 开关关闭时两个组件都不渲染（关掉只影响引用，人设照常）
    //    行内「引用」按钮已移除（浮动按钮取代），这里查的是浮动按钮与浮层。
    const floatBody = componentBody(source, 'SoulQuoteFloating')
    const dockBody = componentBody(source, 'SoulQuoteDock')
    assert.ok(floatBody !== '' && dockBody !== '', '找不到引用相关组件')
    // 浮动按钮不是直接 return null，而是先算出 enabled（含 createPortal 可用性），
    // 再 if (pos === null || !enabled) return null —— 所以查的是 enabled 的来源。
    assert.match(floatBody, /enabled = state\.quoteAsContext === true/, '浮动按钮必须受开关控制')
    assert.match(floatBody, /!enabled\) return null/, '开关关闭时不得渲染')
    assert.match(dockBody, /state\.quoteAsContext !== true\) return null/, '浮层必须受开关控制')

    // ④ 引用要同步给宿主（否则送达侧永远拿到空）
    assert.match(dockBody, /controller\.saveQuotes\(/, '浮层必须把引用推给宿主')
    assert.match(source, /async saveQuotes\(sessionId, quotes\)/, 'controller 必须有 saveQuotes')
    assert.match(source, /postJSON\('\/api\/soul\/quotes'/, 'saveQuotes 必须打到 /api/soul/quotes')

    // ── 宿主 ──
    assert.match(host, /path: '\/api\/soul\/quotes'/, '宿主必须有引用端点')
    assert.match(host, /const quotePending = new Map\(\)/, '宿主侧引用必须按会话存储')
    assert.match(host, /spCtx\.systemPrompt\.context\(/, '引用必须经 systemPrompt.context 送达')

    // ⑤ context 的两个参数是安全底线：
    //    required —— 被 suppressRuntimeContext() 时也要送达（用户明确表达的意图）
    //    interpolate:false —— 引用原文含 {{...}} 时不会让整个装配抛错
    const ctxAt = host.indexOf("name: 'soul:quotes'")
    assert.ok(ctxAt > 0, '找不到 soul:quotes 的 context 注册')
    const ctxBlock = host.slice(ctxAt, ctxAt + 700)
    assert.match(ctxBlock, /required: true/, '引用 context 必须 required（不被 suppress 吞掉）')
    assert.match(ctxBlock, /interpolate: false/, '引用 context 必须关闭插值（原文含 {{}} 时不能炸）')

    // ⑥ 两端 sessionId 必须**同样归一化** —— 形式不一致会「存了但取不到」，静默失配
    assert.match(host, /function quoteKeyOf\(raw\)/, '宿主必须归一化 sessionId')
    assert.match(host, /replace\(\/\^session-\/, ''\)/, '宿主必须剥掉 session- 前缀')
  })

  await check('C88 浮动引用按钮：portal 到 body、避开输入框内选区、坐标失效即隐藏', async () => {
    // 用户要的是「选中一段 → 选区上方浮出一个按钮」（像 ChatGPT 的选择浮层）。
    // 行内按钮是「总是可见」，浮动按钮是「贴着选区」—— 后者更直觉，但坑也多。
    const body = componentBody(source, 'SoulQuoteFloating')
    assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')

    // ① 必须 portal 到 document.body。
    //    直接渲染在组件树里时，任何带 transform 的祖先都会把 position:fixed 变成
    //    「相对该祖先定位」，按钮会飘到错误位置 —— 这类问题在自己机器上可能复现不出来。
    assert.match(source, /const reactDom = require\('react-dom'\)/, '必须 require react-dom')
    assert.match(source, /createPortal = reactDom\.createPortal/, '必须取到 createPortal')
    assert.match(body, /createPortal\(/, '浮动按钮必须经 createPortal 渲染')
    assert.match(body, /document\.body/, '必须以 document.body 为 portal 容器')

    // ② 取不到 createPortal 时必须降级，不能让整个插件崩
    assert.match(source, /catch \{[^}]*createPortal = null/, 'require 失败必须降级为 null')
    assert.match(body, /typeof createPortal === 'function'/, '启用条件必须检查 createPortal 可用')

    // ③ 监听选区变化（这是「选中即出现」的唯一触发源）
    assert.match(body, /document\.addEventListener\('selectionchange'/, '必须监听 selectionchange')
    assert.match(body, /getBoundingClientRect\(\)/, '必须用选区矩形定位')

    // ④ 输入框内的选区不算引用 —— 那里是「写」，不是「引」
    assert.match(body, /closest\('\[contenteditable="true"\]'\)/, '必须排除输入框内的选区')

    // ⑤ 顶部空间不足要放到选区下方，否则按钮跑到视口外
    assert.match(body, /rect\.top - height - 8 < 4 \? rect\.bottom \+ 8/, '顶部放不下时必须改放到下方')

    // ⑥ 滚动/缩放让旧坐标失效，必须隐藏而不是硬跟
    assert.match(body, /addEventListener\('scroll', hide, true\)/, '滚动时必须隐藏（坐标已过时）')
    assert.match(body, /removeEventListener\('selectionchange'/, '卸载时必须移除监听（否则泄漏）')

    // ⑦ 同行内按钮：按下不能让选区塌陷
    assert.match(body, /onMouseDown: \(ev\) => ev\.preventDefault\(\)/, '浮动按钮也必须防选区塌陷')

    // ⑧ 必须注册到会话作用域的槽位，且不影响已有的光轨注册（同为 list 槽位可共存）
    assert.match(source, /id: 'soul-quote-float'/, '必须有独立注册 id')
    assert.match(source, /id: 'soul-trail'/, '光轨注册必须仍在（同一 list 槽位共存）')
  })

  await check('C89 不透明底的元素，hover 不得换成半透明色（否则下层内容透出来）', async () => {
    // 用户实测反馈：「hover 引用这段按钮，层级貌似就低了，文字覆盖了他」。
    //   真因不是 z-index，而是 ——
    //     基础: background = module-platform（**不透明**）
    //     hover: background = interactive-bg-hover（**5% 透明**）
    //   换成半透明后，下层文字直接透上来，视觉上就是「被文字盖住」。
    //
    // 正确做法：保留 background-color，只叠一层 background-image ——
    // background-image 不重置 background-color，底仍不透明。
    //
    // 这条做**自动扫描**而不是点名：写断言时顺手一查就发现卡牌翻页按钮
    // （.soul-persona-navbtn）也有同一问题 —— 它下面通常是纯色，肉眼根本看不出来。

    const cssStart = source.indexOf('const css = [')
    const cssEnd = source.indexOf('].join', cssStart)
    assert.ok(cssStart > 0 && cssEnd > cssStart, '找不到 css 数组')
    const rules = new Map()
    for (const line of source.slice(cssStart, cssEnd).split('\n')) {
      const m = /^\s*'((?:[^'\\]|\\.)*)',?\s*$/.exec(line)
      if (!m) continue
      const text = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
      if (!text.includes('{')) continue
      const brace = text.indexOf('{')
      if (brace < 0) continue
      rules.set(text.slice(0, brace), text.slice(brace + 1, text.lastIndexOf('}')))
    }

    const get = (body, prop) => {
      const m = new RegExp('(?:^|;)' + prop + ':([^;}]+)').exec(body)
      return m ? m[1].trim() : ''
    }
    // interactive-bg-* 系列都是半透明的（实测 hover#2631480f / active#2631481a）
    const TRANSLUCENT = /interactive-bg-hover|interactive-bg-active/
    const TRANSPARENT_BASE = /^(transparent|none|rgba\(0,\s*0,\s*0,\s*0\))$/

    const offenders = []
    for (const [selector, body] of rules) {
      if (!/^\.soul-[\w-]+$/.test(selector)) continue
      const hoverBody = rules.get(selector + ':hover') || rules.get(selector + ':hover:not(:disabled)')
      if (hoverBody === undefined) continue
      const baseBg = get(body, 'background')
      const hoverBg = get(hoverBody, 'background')
      if (hoverBg === '') continue          // hover 没用 background 简写（可能是 background-image，正确）
      if (!TRANSLUCENT.test(hoverBg)) continue
      if (baseBg === '' || TRANSPARENT_BASE.test(baseBg)) continue   // 本来就是透的，没问题
      if (TRANSLUCENT.test(baseBg)) continue                          // 底本就半透明，换另一个半透明说得过去
      offenders.push({ selector, baseBg, hoverBg })
    }

    assert.equal(
      offenders.length,
      0,
      '以下元素的基础背景不透明，hover 却换成了半透明色（下层内容会透出来，\n'
        + '看起来像「层级变低被文字盖住」）：\n'
        + offenders.map((o) => `  ${o.selector}\n    基础: ${o.baseBg}\n    hover: ${o.hoverBg}`).join('\n')
        + '\n修法：hover 保留 background-color，只写 background-image:linear-gradient(<半透明色>,<半透明色>)'
    )

    // 防呆：扫描逻辑失效时不能静默通过
    assert.ok(rules.size > 200, `css 规则解析异常（只拿到 ${rules.size} 条）`)
  })

  await check('C90 引用浮层宽度照搬宿主 CSS 变量（不用 JS 测量）', async () => {
    // 这条宽度对齐我返工了六次，全部方向都错在同一个地方：**用 JS 量像素**。
    //
    //   ① width:100% —— 撑满的是 dock 容器
    //   ② 量 parentElement 的兄弟 —— slot wrapper 挡住了
    //   ③ 爬到容器量 —— 量到 InputBar 外层（全宽）
    //   ④ 顺手把位置也调了 —— 位置本不该动
    //   ⑤ 加「居中才偏移」—— 判断把正常偏移挡掉了
    //   ⑥ 以自身为基准 —— 终于能对齐，但缩放时仍要等重算
    //
    // 查了宿主的 QueueDock.module.css 才明白：**它根本不量**。宽度是 CSS 变量算的 ——
    //
    //   width:     calc(100% - side-clearance*2 - dock-inset*2)
    //   max-width: calc(composer-card-max-width - dock-inset*2)
    //   margin:    0 auto calc(0px - stack-gap - 3px)
    //   padding:   0 dock-inset
    //
    // 布局自己会算，窗口变了自己会adapt，不需要监听任何事件。
    const dockAt = source.indexOf('.soul-quote-dock{')
    assert.ok(dockAt > 0, '找不到 .soul-quote-dock 规则')
    const dockCss = source.slice(dockAt, source.indexOf('}', dockAt) + 1)

    assert.match(dockCss, /--dsh-composer-side-clearance/, '宽度必须用宿主的 side-clearance 变量')
    assert.match(dockCss, /--dsh-composer-dock-inset/, '必须用 dock-inset 变量')
    assert.match(dockCss, /--dsh-composer-card-max-width/, 'max-width 必须用宿主卡片宽度变量')
    assert.match(dockCss, /margin:0 auto/, '必须居中（与队列同款）')
    assert.match(dockCss, /padding:0 var\(--dsh-composer-dock-inset\)/, 'padding 必须用 dock-inset')

    // ★ 不得再退回 JS 测量 —— 那是在追一个永远过时的数字
    const body = componentBody(source, 'SoulQuoteDock')
    assert.ok(body !== '', '找不到 SoulQuoteDock 组件')
    assert.equal(/getBoundingClientRect/.test(body), false, '不得用 JS 量宽度（宿主用 CSS 变量）')
    assert.equal(/useLayoutEffect/.test(body), false, '不得用 useLayoutEffect 测宽度')
    assert.equal(/addEventListener\(.resize./.test(body), false, '不必监听 resize（CSS 自适应）')
  })
await check('C91 发送后清空引用（引用→消息由 host 真绑定）', async () => {
// 重写要点：客户端不再靠 DOM 数量/文本变化推断「发送」，
// 只负责清空本地引用 + 同步空数组给 host；「这条消息带了什么引用」由
// host 的 session/event 按消息 id 绑定（见 C104）。
const body = componentBody(source, 'SoulQuoteFloating')
assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')
assert.match(body, /quoteClear\(sessionId\)/, 'Enter 发送时必须清空本地引用')
// 不得再出现任何「推断发送」的旧机制
assert.equal(/next > userCount/.test(source), false, '不得再靠消息数增加推断发送')
assert.equal(/textNow !== lastUserText/.test(source), false, '不得再靠文本变化推断发送')
assert.equal(/hadContentRef/.test(source), false, '不得再用草稿信号')
assert.match(source, /saveQuotes\(sessionId, quotes/, '引用变更必须同步给 host')
})

await check('C92 历史胶囊按「消息唯一 id」真绑定绘制', async () => {
const body = componentBody(source, 'SoulQuoteFloating')
assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')

// ① 客户端从 host 拉绑定表，不再维护本地推断状态
assert.match(body, /\/api\/soul\/quotes\/bound/, '必须从 host 拉取引用绑定表')
assert.match(body, /fetch\(url\.toString\(\)\)/, '必须真的发请求取绑定表')
assert.match(body, /data\.bindings/, '必须读取响应里的 bindings')
// 旧推断状态一律不得再出现
// 只查**代码行**：注释里提到旧名字是允许的（说明它为何被删）。
const codeOnly = source.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
for (const dead of ['pendingSent', 'bindPending', 'lastKeyBefore', 'snapshotSentQuotes',
                    'sentQuoteBuckets', 'rowsAtSnapshot', 'next > userCount']) {
  assert.equal(codeOnly.includes(dead), false, '不得残留旧推断机制：' + dead)
}

// ② 按 data-chat-node-key 提取消息裸 id，查表，命中才画
assert.match(body, /lastIndexOf\('input-message'\)/, '必须从 node-key 提取消息 id')
assert.match(body, /row\.closest\('\[data-chat-node-key\]'\)/, '必须按 data-chat-node-key 定位消息')
assert.match(body, /Object\.prototype\.hasOwnProperty\.call\(bindings, id\)/, '必须按消息 id 查绑定表')
assert.match(body, /bindings\[id\]/, '必须取出该消息的引用条目')
assert.match(body, /row\.insertBefore\(badge, row\.firstChild\)/, '胶囊必须插到消息内部首位')

// ③ 清理：只删「不属于当前应有条目」的旧胶囊
assert.match(body, /wanted\.has\(forId\)/, '清理时必须按消息 id 比对')
assert.match(body, /data-soul-quote-for/, '胶囊必须标记所属消息 id')

// ④ 重复插入保护 + observer 补画
assert.match(body, /if \(drawn\) continue/, '已画过的消息不得重复插入')
assert.match(body, /new MutationObserver\(/, '必须观察 DOM 以补画被宿主重渲染抹掉的胶囊')
assert.match(body, /setInterval\(refresh, 2000\)/, '必须有兜底轮询，避免 observer 不触发时永远不画')

// ⑤ 样式契约（保持不变）
assert.match(body, /document\.createElement\('div'\)/, '必须用 createElement 造胶囊')
assert.match(body, /className = 'soul-quote-sent'/, '胶囊必须有独立类名')
assert.match(body, /soul-quote-sent-tip/, '胶囊内必须有 tooltip 元素')
assert.match(body, /badge\.appendChild\(tip\)/, 'tooltip 必须挂进胶囊')
assert.equal(/badge\.title =/.test(body), false, '不得再用原生 title')
assert.match(source, /\.soul-quote-sent:hover \.soul-quote-sent-tip\{display:block\}/, 'hover 必须显示 tooltip')
assert.match(source, /\.soul-quote-sent-tip\{[^}]*white-space:pre-wrap/, 'tooltip 必须保留换行')
const tipAt = source.indexOf('.soul-quote-sent-tip{')
assert.ok(tipAt > 0, '找不到 tooltip 规则')
const tipCss = source.slice(tipAt, source.indexOf('}', tipAt) + 1)
const badgeCss = source.slice(source.indexOf('.soul-quote-sent{'), source.indexOf('}', source.indexOf('.soul-quote-sent{')) + 1)
assert.match(tipCss, /bottom:100%/, 'tooltip 必须在胶囊上方')
assert.match(tipCss, /backdrop-filter:var\(--dsw-menu-backdrop-filter\)/, '背景模糊用主题变量')
assert.match(tipCss, /background:var\(--dsw-specific-menu\)/, '背景用主题变量')
assert.match(tipCss, /width:calc\(\(var\(--dsh-chat-content-width/, '宽度取输入框一半')
assert.match(tipCss, /box-sizing:border-box/, '宽度含 padding')
assert.match(tipCss, /right:0/, 'tooltip 贴右边缘')
assert.match(tipCss, /color:var\(--dsw-alias-label-primary\)/, '文字色用主题变量')
assert.match(badgeCss, /align-self:flex-end/, '胶囊右侧对齐')
assert.match(badgeCss, /margin-left:auto/, '胶囊靠右')
})

await check('C93 不再依赖不可靠的「提交阶段」通道', async () => {
// 旧版读 props.input 里的 submitPlane phase，但 conversation.input.overlay
// 传的是空 props，readSubmitPhase 恒为 null，从未生效过。
// 重写时连这条通道一起删：发送只由 Enter 清空引用，关联交给 host 真绑定。
const codeOnly = source.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
assert.equal(codeOnly.includes('readSubmitPhase'), false, '不得再调用恒为 null 的 readSubmitPhase')
assert.equal(codeOnly.includes('isBusyPhase'), false, '不得再保留无用的 isBusyPhase')
assert.equal(codeOnly.includes('phaseRef'), false, '不得再维护提交阶段 ref')
const body = componentBody(source, 'SoulQuoteFloating')
assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')
assert.match(body, /quoteClear\(sessionId\)/, 'Enter 通道仍必须清空引用')
})

  await check('C94 引用浮层采用队列消息的样式（无标题行、文字自然换行、row 无 hover）', async () => {
    // 用户要求：「输入框上方显示引用的样式可以参考排队消息的样式」。
    //
    // 宿主的队列消息（queue dock）与引用浮层都在 conversation.input.dock 里、上下相邻。
    // 它用的是：无边框 + radius-md + 模块底色 + 紧凑行布局。
    //
    // 二次核对时又发现两处没对齐：
    //   ① 宿主的 .preview **没有** nowrap/ellipsis/overflow —— 它的文字自然换行，
    //      高度由 list 的 max-height:180px + overflow-y:auto 兜住；
    //   ② 宿主的 .row **没有** hover 态。
    // 这两条都是我额外加的，反而制造了不一致，已去掉。
    const body = componentBody(source, 'SoulQuoteDock')
    assert.ok(body !== '', '找不到 SoulQuoteDock 组件')

    // ① 不得再有标题行
    assert.equal(/soul-quote-dock-title/.test(body), false, '不得再有「引用（N）」标题行')
    assert.equal(/soul-quote-dock-head/.test(body), false, '不得再有标题行容器')

    // ② 每条引用 = 一行：图标 + 文字 + 删除按钮
    assert.match(body, /soul-quote-icon/, '每条引用应有前缀图标（对齐队列项的观感）')
    assert.match(body, /soul-quote-remove/, '每条引用应有删除按钮')

    // ③ ★ 文字不得强制单行 —— 宿主的 preview 允许换行
    const textAt = source.indexOf('.soul-quote-text{')
    assert.ok(textAt > 0, '找不到 .soul-quote-text 规则')
    const textCss = source.slice(textAt, source.indexOf('}', textAt) + 1)
    assert.equal(/white-space:nowrap/.test(textCss), false, '不得强制单行（宿主 preview 允许换行）')
    assert.equal(/text-overflow:ellipsis/.test(textCss), false, '不得用省略号截断（宿主靠 list 滚动而非截断）')
    assert.equal(/overflow:hidden/.test(textCss), false, '不得用 overflow:hidden 裁剪（同上）')
    assert.match(textCss, /font:var\(--dsw-font-xs-13\)/, '字体档必须与队列 preview 一致')
    assert.match(textCss, /label-primary-dimmed/, '文字色必须与队列 preview 一致')

    // ④ 无边框（队列项没有边框）+ 圆角分层
    const dockAt = source.indexOf('.soul-quote-dock{')
    const dockCss = source.slice(dockAt, source.indexOf('}', dockAt) + 1)
    assert.equal(/border:/.test(dockCss), false, 'dock 不得有边框（队列也没有）')
    assert.match(source, /\.soul-quote-panel\{[^}]*border-radius:var\(--dsw-radius-lg\)/, '面板上圆角用 radius-lg（与队列面板同款）')
    assert.match(source, /\.soul-quote-item\{[^}]*border-radius:var\(--dsw-radius-md\)/, '每项圆角用 radius-md（与队列行同款）')

    // ⑤ row 不得有 hover 背景（宿主 .row 没有）
    assert.equal(/\.soul-quote-item:hover/.test(source), false, 'row 不得加 hover 背景（宿主 .row 没有 hover 态）')

    // ⑥ 只在多条时才给「清空」—— 单条时右侧的 × 已足够
    assert.match(body, /quotes\.length > 1/, '清空按钮只应在多条时出现')
    assert.match(body, /soul-quote-clear-all/, '多条时应有清空入口')
  })

  await check('C95 按 Enter 发送时立即清空引用（并区分换行与输入法组合）', async () => {
    // 用户报：「引用文字后，发送消息，输入框上方引用并没有立即消失」。
    //
    // 根因：当时只有 DOM 通道（等新回合渲染出来才清），而那要等宿主渲染完。
    // 更及时的信号是**发送动作本身** —— 按 Enter。
    //
    // 顺带查清一件事：之前加的「宿主提交阶段」通道（readSubmitPhase）**从未生效**。
    // conversation.input.overlay 的 renderSlot 传的是空 props（{}），根本没有 input；
    // 而 input.dock 拿到的 input 是 useInput 的编辑器状态，也不是 submitPlane 的 phase。
    // 保留它只是为了宿主将来真透出状态时有个现成接点，拿不到就退化为不动作。
    const body = componentBody(source, 'SoulQuoteFloating')
    assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')

    // ① 必须监听 Enter
    assert.ok(body.includes("if (ev.key !== 'Enter') return"), '必须只响应 Enter 键')
    assert.ok(body.includes("document.addEventListener('keydown', onKeyDown, true)"),
      '必须在 document 上捕获阶段监听（宿主的编辑器可能停掉冒泡）')

    // ② ★ 必须排除 Shift+Enter —— 那是换行，不是发送
    //    少了这条，用户想换行时引用会被误清。
    assert.ok(body.includes('if (ev.shiftKey === true) return'),
      '必须排除 Shift+Enter（换行不是发送）')

    // ③ ★★ 必须排除输入法组合态 —— 中文选字时按 Enter 是在确认候选词
    //    少了这条，中文用户每选一次字就会把引用清掉一次。
    assert.ok(body.includes('if (ev.isComposing === true) return'),
      '必须排除输入法组合态（中文选字按 Enter 不是发送）')

    // ④ 必须只响应可编辑区里的 Enter（别处按 Enter 与我们无关）
    assert.ok(body.includes('target.closest('), '必须检查事件目标是否在可编辑区内')

    // ⑤ 发送时清空本地引用；「这条消息带了什么引用」由 host 的
    //    session/event 真绑定负责，客户端不再需要任何快照 helper。
    const enterAt = body.indexOf('const onKeyDown = (ev) => {')
    const enterCallAt = body.indexOf('quoteClear(sessionId)', enterAt)
    assert.ok(enterCallAt > enterAt, 'Enter 通道必须清空本地引用')
    assert.equal(body.includes('snapshotSentQuotes'), false, '不得再调用已删除的快照 helper')

    // ⑥ 卸载时必须解绑（否则会泄漏，且会话切走后仍会动作）
    assert.ok(body.includes("document.removeEventListener('keydown', onKeyDown, true)"),
      '卸载时必须移除 keydown 监听')
  })

  await check('C96 消息列表用宿主 flow 槽位容器定位（空会话也要能挂观察器）', async () => {
    // 用户报：「引用后发送，并没有在我发送的那个回合显示『引用文本片段』」
    //
    // 根因：findList() 靠「第一个 .userRow 的父级」找消息列表 ——
    // 空会话里根本没有 userRow，返回 null ⇒ observer 从未挂上 ⇒
    // paint() 只在 attach 那一刻跑过一次（那时还没有快照可画）⇒ 胶囊永远不出现。
    //
    // 锚点不是猜的，来自宿主源码：它自己的滚动定位用
    //   ':scope > [data-slot="conversation.chat.flow"]'
    // 查这一层。该容器**一直存在**，与有没有消息无关。
    const body = componentBody(source, 'SoulQuoteFloating')
    assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')

    assert.ok(body.includes('data-slot="conversation.chat.flow"'), '必须用宿主 flow 槽位容器定位消息列表')
    assert.match(body, /const flow = document\.querySelector\(FLOW_SLOT\)/, 'findList 必须优先用 flow 容器')
    assert.match(body, /if \(flow !== null\) return flow/, '找到 flow 容器就直接返回（不要退到 userRow）')

    // userRow 仍作为兜底保留（万一 flow 容器还没渲染出来）
    const findAt = body.indexOf('function findList()')
    assert.ok(findAt > 0, '找不到 findList')
    const findBody = body.slice(findAt, findAt + 600)
    assert.match(findBody, /querySelector\(USER_ROW\)/, 'userRow 应作为兜底路径保留')

    // 反向：不能只靠 userRow（那正是这个 bug 的成因）
    const firstQuery = findBody.slice(findBody.indexOf('{'), findBody.indexOf('USER_ROW'))
    assert.ok(firstQuery.includes('FLOW_SLOT'), '第一次查询必须是 flow 容器，不能先查 userRow')
  })

  await check('C97 引用卡与队列消息结构同构（dock > panel > list > row）', async () => {
    // 用户要求：「检查输入框上方引用消息和排队消息样式是否统一」。
    //
    // 查证结果：**数值都抄对了**（宽度 calc、margin 负值、padding、min-height 36、
    // radius-md、font-xs-13、28×28 按钮），但**结构少了两层** ——
    // 我只渲染 dock > item，宿主是 dock > panel > list > row。
    //
    // 后果很具体：
    //   · panel 承载 radius-lg 上圆角 + overflow:hidden；缺了它，
    //     卡片顶部没有弧、悬停高亮会溢出到圆角之外；
    //   · list 承载 max-height:180px + overflow-y:auto；缺了它，
    //     引用一多就把输入区无限顶高。
    //
    // 这正是「样式不统一」的真实原因：不是数值不同，是**层级不同**。
    const body = componentBody(source, 'SoulQuoteDock')
    assert.ok(body !== '', '找不到 SoulQuoteDock 组件')

    assert.match(body, /className: 'soul-quote-panel'/, '必须有 panel 层（承载上圆角与 overflow:hidden）')
    assert.match(body, /className: 'soul-quote-list'/, '必须有 list 层（承载 max-height 与滚动）')

    // 层级顺序必须与宿主一致
    const panelAt = body.indexOf("'soul-quote-panel'")
    const listAt = body.indexOf("'soul-quote-list'")
    const itemAt = body.indexOf("'soul-quote-item'")
    assert.ok(panelAt > 0 && listAt > panelAt && itemAt > listAt, '层级顺序必须是 panel > list > item')

    // list 的约束值要和队列一致（抄自 .F07MqG_list）
    const listCssAt = source.indexOf('.soul-quote-list{')
    assert.ok(listCssAt > 0, '找不到 .soul-quote-list 规则')
    const listCss = source.slice(listCssAt, source.indexOf('}', listCssAt) + 1)
    assert.match(listCss, /max-height:180px/, 'list 的 max-height 必须与队列同值（180px）')
    assert.match(listCss, /overflow-y:auto/, 'list 必须可滚动（与队列一致）')
  })

  await check('C98 引用卡视觉规格：背景边框走伪元素、底边留空、图标尺寸下限', async () => {
    // 用户报：「没有 border 和背景色 和宿主排队消息不统一」。
    //
    // 查证：宿主的背景与边框**都不写在 panel 本体上**，而在两个伪元素里 ——
    //
    //   .F07MqG_panel:before { z-index:-1; inset:0; border-radius:inherit;
    //                          background: var(--dsw-specific-menu);
    //                          backdrop-filter: var(--dsw-menu-backdrop-filter) }
    //   .F07MqG_panel:after  { inset:0; border-radius:inherit;
    //                          border:.5px solid var(--dsw-alias-border-l1);
    //                          border-bottom:none }
    //
    // 为什么这样做：
    //   · 背景放在 :before 并配 isolation:isolate，负 z-index 被关在 panel 内，
    //     才能真正垫在内容下面；
    //   · 边框放在 :after 并**去掉底边**，卡片看起来才是从输入框卡片"长"出来的，
    //     而不是一张独立的悬浮卡。

    const panelAt = source.indexOf('.soul-quote-panel{')
    assert.ok(panelAt > 0, '找不到 .soul-quote-panel')
    const panelCss = source.slice(panelAt, source.indexOf('}', panelAt) + 1)
    assert.match(panelCss, /isolation:isolate/, 'panel 必须有 isolation:isolate（把负 z-index 关在本层）')
    assert.match(panelCss, /overflow:hidden/, 'panel 必须有 overflow:hidden（裁剪悬停高亮）')

    // 背景
    const beforeAt = source.indexOf('.soul-quote-panel::before{')
    assert.ok(beforeAt > 0, '必须有 ::before 承载背景')
    const beforeCss = source.slice(beforeAt, source.indexOf('}', beforeAt) + 1)
    assert.match(beforeCss, /background:var\(--dsw-specific-menu\)/, '背景色必须与队列同源（--dsw-specific-menu）')
    assert.match(beforeCss, /z-index:-1/, '背景层必须在内容之下')
    assert.match(beforeCss, /inset:0/, '背景层必须铺满 panel')
    assert.match(beforeCss, /border-radius:inherit/, '背景层必须继承圆角（否则会露出直角）')

    // 边框
    const afterAt = source.indexOf('.soul-quote-panel::after{')
    assert.ok(afterAt > 0, '必须有 ::after 承载边框')
    const afterCss = source.slice(afterAt, source.indexOf('}', afterAt) + 1)
    assert.match(afterCss, /border:\.5px solid var\(--dsw-alias-border-l1\)/, '边框必须与队列同款（.5px border-l1）')
    assert.match(afterCss, /border-bottom:none/, '底边必须无边框（与输入框卡片接合，否则会看到一条横线）')
    assert.match(afterCss, /border-radius:inherit/, '边框层必须继承圆角')

    // 图标字号：用户反馈 12px「不太明显」，已调到 16px（SVG 图标的常见尺寸）。
    // 写死下限而不是上限 —— 太小是问题，稍大一点反而更醒目。
    const iconAt = source.indexOf('.soul-quote-icon{')
    assert.ok(iconAt > 0, '找不到 .soul-quote-icon')
    const iconCss = source.slice(iconAt, source.indexOf('}', iconAt) + 1)
    const sizeMatch = /font-size:(\d+)px/.exec(iconCss)
    assert.ok(sizeMatch !== null, '图标必须有明确的 font-size（不能靠继承）')
    assert.ok(Number(sizeMatch[1]) >= 14, `图标字号至少 14px（当前 ${sizeMatch[1]}px —— 12px 时用户反馈「不太明显」）`)

    // 排队消息与引用卡同时存在时，要取消引用卡的上圆角。
    //
    // 现象：两者都带 radius-lg 上圆角，叠在一起时峰与峰之间会露出一道缝。
    // 判据用 :has() 而不是 JS —— 排队消息（order 20）一定在引用卡（order 30）之前，
    // 所以「前面的兄弟里有 [data-queue-dock]」就说明两段要拼在一起。
    // 只在 queue 存在时生效：单独存在时仍保留上圆角，否则顶部是突兀的直角。
    // ⚠️ 必须用**直接兄弟**选择器，不能用 :has(> [data-queue-dock]) ~ * ——
    // 后者要求队列与引用卡之间隔一层 wrapper，而实际渲染里两者是直接兄弟，
    // 那条规则永远匹配不到（用户实测反馈「这个并没有生效」）。
    // 用 [data-queue-dock] ~ * 覆盖更宽：不论中间有几层包装都能命中。
    assert.match(source, /\[data-queue-dock\] ~ \* \.soul-quote-panel\{border-radius:0\}/,
      '必须有「排队消息存在时取消引用卡上圆角」的直接兄弟规则（否则两者之间会露缝）')
  })

  await check('C100 排队消息按钮区标出「含引用」（并防 observer 自触发死循环）', async () => {
    // 用户要求：「排队消息 我希望在右侧按钮区域增加一个显示 是否包含引用消息」。
    //
    // 语义前提：引用是**会话级**的。排队消息在发出时读取当前引用，所以只要引用还在，
    // **每一条**排队消息都会带上它 —— 不存在"这条带、那条不带"。
    // 因此标记的语义是「这条发出时会携带引用」。
    //
    // 队列项由宿主的 QueueDock 渲染，拿不到槽位，只能 DOM 注入。
    const body = componentBody(source, 'SoulQuoteFloating')
    assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')

    assert.ok(body.includes('data-queue-dock'), '必须用 data-queue-dock 定位队列区')
    assert.ok(body.includes('soul-queue-quote-mark'), '必须创建标记元素')
    assert.ok(body.includes("insertBefore(mark, actions)"), '标记必须插到按钮区之前（右侧按钮区）')

    // ★ 必须防自触发死循环：sync() 会增删 DOM ⇒ 再次触发自己的 observer。
    // 少了「已同步就返回」，每次写入都会再触发一次，形成无限循环把页面卡死。
    assert.ok(body.includes('marks.length === rows.length'),
      '必须有幂等检查（否则 observer 自触发形成死循环，页面会卡死）')

    // 必须有 rAF 合并：observer 挂在 document.body 上，长对话 DOM 变动极频繁
    assert.match(body, /requestAnimationFrame\(\(\) => \{/, '必须用 rAF 合并频繁变更')

    // 卸载要断开
    assert.ok(body.includes('observer.disconnect()'), '卸载时必须断开 observer')

    // 引用消失时要能撤掉标记（不是只增不减）
    assert.match(body, /if \(!wanted\) \{/, '引用消失时必须进入清理分支')

    // ★ 用户要求：「引用只属于我按发送的那条消息，排队消息不该带」。
    // 引用是宿主侧会话级状态，context 每次请求都读 —— 只要它还在，排队消息（steer）
    // 就会读到。唯一能让它不被带走的地方，是在排队消息发出前让引用失效：
    // 盯住队列项数量，一旦减少就清空。
    // 判断逻辑已提成纯函数（便于离线做行为测试，见 C101）：
    // DOM 桩没有 querySelector，跑不了真实路径，只能把「该不该清」抽出来。
    assert.ok(body.includes('shouldClearQuotesOnQueueChange(queueCount, now'),
      '队列减少时必须调用 shouldClearQuotesOnQueueChange 判断')
    assert.ok(body.includes('quoteClear(sessionId)'),
      '判断为真时必须调用 quoteClear')
  })

  await check('C101 排队消息减少时引用失效（纯函数行为测试）', async () => {
    // 这是**行为测试**：从源码里取出纯函数并真正执行，对每种输入给期望值。
    // 不是文本断言 —— 文本断言只能证明"代码里写了这行"，证明不了逻辑对。
    //
    // 能被这样测，是因为把「该不该清引用」从 DOM 路径里提了出来：
    // 现有 DOM 桩没有 querySelector，跑不了真实的队列路径。
    const fnStart = source.indexOf('function shouldClearQuotesOnQueueChange')
    assert.ok(fnStart > 0, '找不到 shouldClearQuotesOnQueueChange')
    const fnEnd = source.indexOf('\n    }', fnStart) + 6
    const fnSrc = source.slice(fnStart, fnEnd)
    assert.ok(fnSrc.includes('return quoteCount > 0'), '纯函数体不完整')
    const fn = new Function(fnSrc + '\nreturn shouldClearQuotesOnQueueChange')()

    assert.equal(fn(-1, 0, 1), false, '首次没有基线 → 不动作')
    assert.equal(fn(0, 0, 1), false, '数量没变 → 不动作')
    assert.equal(fn(0, 1, 1), false, '数量增加 → 不动作')
    assert.equal(fn(1, 0, 1), true, '减少且有引用 → 清空')
    assert.equal(fn(2, 1, 1), true, '减少一条且有引用 → 清空')
    assert.equal(fn(3, 1, 2), true, '一次减少多条且有引用 → 清空')
    assert.equal(fn(1, 0, 0), false, '减少但无引用 → 不动作')
  })

await check('C102 渲染抖动不再可能误清引用（不再靠 DOM 变化判断发送）', async () => {
// 旧版用「消息数增加 + 最后一条文本变化」判断发送，流式回复期间 React 重渲染
// 会制造 1→0→1 的假增加，于是引用被凭空清掉，需要一堆抖动防护。
//
// 重写后：清空只发生在用户**真的按 Enter** 时（keydown 捕获阶段），
// DOM 变化只用于补画胶囊、绝不触发清空 ⇒ 抖动问题从根上不存在。
const codeOnly = source.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const body = componentBody(source, 'SoulQuoteFloating')
assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')
assert.equal(codeOnly.includes('lastUserText'), false, '不得再维护「最后一条文本」快照')
assert.equal(codeOnly.includes('textNow'), false, '不得再用文本变化推断发送')
assert.equal(codeOnly.includes('userCount'), false, '不得再用消息数基线推断发送')
// 清空入口唯一：Enter 的 keydown
const clearCount = (codeOnly.match(/quoteClear\(sessionId\)/g) || []).length
assert.ok(clearCount >= 1, '必须保留清空引用的入口')
assert.match(codeOnly, /addEventListener\('keydown', onKeyDown, true\)/, '清空必须由真实按键触发')
})

await check('C103 胶囊被宿主重渲染抹掉后会补画', async () => {
const body = componentBody(source, 'SoulQuoteFloating')
assert.ok(body !== '', '找不到 SoulQuoteFloating 组件')
// 新架构：paint() 每次都按「绑定表 ∩ 当前 DOM」重新计算 wanted，
// observer + 轮询驱动，天然支持逐条补画，不再有「只看一个胶囊都没有」的守卫。
assert.match(body, /const wanted = new Set\(\)/, '必须每次重算应有的胶囊集合')
assert.match(body, /for \(const row of document\.querySelectorAll\(USER_ROW\)\)/, '必须遍历所有消息逐条比对')
assert.match(body, /if \(drawn\) continue/, '已存在的不得重复画')
assert.match(body, /new MutationObserver\(/, 'DOM 变化必须触发补画')
assert.match(body, /setInterval\(refresh, 2000\)/, '必须有兜底轮询')
})

  await check('C104 host 侧按 session/event 把引用真绑定到消息 id', async () => {
    const host = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
    const hostCode = host.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

    // ① 订阅 session/event，且只认会生成 input-message 节点的用户消息
    assert.match(hostCode, /ctx\.on\('session\/event'/, '必须订阅 session/event')
    assert.match(hostCode, /event\.type !== 'user\/message'\) return/, '只处理 user/message')
    assert.match(hostCode, /event\.surfaceOp !== 'append'\) return/,
      '必须过滤 surfaceOp=append（否则绑到不产生 DOM 节点的注入消息）')

    // ② 用 event.data.id 作绑定键（与 DOM node-key 尾段一致）
    assert.match(hostCode, /event\.data\.id/, '必须取 user/message 的 data.id')
    assert.match(hostCode, /quoteSnapshot/, '必须有独立快照')
    assert.match(hostCode, /bindQuotesToMessage\(/, '必须调用绑定纯函数')
    assert.match(hostCode, /writeQuoteBindings\(/, '必须落盘')

    // ③ 快照与送达层解耦
    assert.match(hostCode, /quoteSnapshot\.set\(/, 'setQuotes 必须写快照')
    assert.match(hostCode, /quoteSnapshot\.delete\(key\)/, '消费快照后必须删除')

    // ④ 查询端点与注册
    assert.match(hostCode, /\/api\/soul\/quotes\/bound/, '必须提供绑定表查询端点')
    assert.match(hostCode, /registerQuoteBinding\(ctx\)/, 'apply 里必须注册')

    // ⑤ 纯函数层
    const lib = readFileSync(new URL('../lib/quote-binding.mjs', import.meta.url), 'utf8')
    assert.match(lib, /lastIndexOf\('input-message'\)/, '必须能从 node-key 提取消息 id')
    assert.match(lib, /createHash\('sha256'\)/, 'sidecar 文件名必须哈希')

    // ⑥ 时序兜底：消息先到、引用快照晚到时必须能补绑
    //    （saveQuotes 与按 Enter 几乎同时，post-commit 事件可能先到）
    assert.match(hostCode, /awaitingSnapshot\.set\(/, '消息先到时必须记下待补绑的 id')
    assert.match(hostCode, /persistBinding\(key, awaiting\.messageId, snap\)/, '快照晚到时必须补绑')
    assert.match(hostCode, /AWAIT_SNAPSHOT_MS/, '待补绑必须有过期时间，避免旧 id 长期挂着')
  })

  await check('C105 引用作为上下文默认关闭，且提示用户官方已内置该功能', async () => {
    // 用户决定：「引用作为上下文 默认关闭吧，并且提示用户官方已存在该功能」。
    // 官方 dsh-message-quotes 的交互入口与本插件相同（选中文本 → 引用），
    // 但插入输入框成为可见可编辑的 Markdown 引用块，形态更符合预期。
    // 本插件保留该功能给「不想进正文」的场景，默认不抢官方位置。
    const codeOnly = source.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

    // ① 默认值必须关闭
    assert.match(codeOnly, /quoteAsContext: false/, 'INITIAL 里引用作为上下文必须默认关闭')

    // ② 两处 hint 都必须提示官方功能（必须是**真实词典行**，不是注释里提一嘴）
    const zhLine = source.match(/^\s*'hint\.quoteAsContext':\s*'([^']*)'/m)
    const enLine = source.match(/^\s*'hint\.quoteAsContext':\s*'([^']*)'/gm)
    assert.ok(zhLine, '缺 hint.quoteAsContext 定义')
    // ★ 两个关键词都要在：只查「官方」会被文中第二处「官方功能」骗过（实测漏检）；
    // 只查功能名则可能在文案改写时漏掉「官方」这层归属。
    // ★ 必须出现「官方…内置」这个语义组合。只查「官方」会被文案里第二处
    // 「推荐优先使用官方功能」骗过（实测漏检两次）。
    assert.match(zhLine[1], /官方[^。；]{0,12}内置/, '中文提示必须写明「官方已内置」，否则用户不知道有更合适的入口')
    assert.match(zhLine[1], /消息引用/, '中文提示必须写出官方功能名「消息引用」，否则用户找不到它')
    const dictCount = ['zh', 'en', 'ru', 'ja', 'es', 'fr', 'de', 'pt'].filter((locale) =>
      new RegExp('^    const ' + locale + ' = \{', 'm').test(source)).length
    assert.ok(
      enLine && enLine.length === dictCount,
      `每门内置语言（共 ${dictCount} 门）应各有一条 hint.quoteAsContext，实际 ${enLine ? enLine.length : 0} 条`
    )
    assert.ok(enLine.some((l) => /official/i.test(l)), '英文提示必须提到 official')

    // ③ 默认关闭后，浮动引用控件默认不出现（严格 === true 判定）
    const floatBody = componentBody(source, 'SoulQuoteFloating')
    assert.match(floatBody, /state\.quoteAsContext === true/, '开关必须是严格判定，缺失配置时不得误开')
  })

  await check('C106 设置页开关优先用宿主 Switch（与「显示代码工作视图」同一个组件）', async () => {
    // 用户要求：「我看设置-通用设置-显示代码工作视图 用的 switch 开关 和这个统一」。
    // 宿主那个是 @deepseek-ai/dsh-client-ui-primitives 的 Switch —— 本插件已在用
    // ui.Button / ui.Tooltip，所以直接复用同一个组件，比自己照着画更彻底。
    const world = await boot()
    const tree = await renderSettings(world)

    // 注意：设置页有折叠区，默认只渲染展开的那部分（首屏 1 个：启用开关）。
    // 所以这里断言「渲染出来的开关都是宿主 Switch」，完整性由下面的源码计数保证。
    const switches = findAll(tree, (n) => n.type === 'ui-switch')
    assert.ok(switches.length >= 1, '设置页应至少渲染一个宿主 Switch')

    // 布局：必须是「左文字列 + 右控件」两列结构（对齐宿主设置页的行）
    const textCols = findAll(tree, (n) => n.props && n.props.className === 'soul-toggle-text')
    assert.ok(textCols.length >= 1, '开关必须有 .soul-toggle-text 文字列')
    assert.match(source, /className: 'soul-toggle-title'/, '标题必须有独立类名（14px 标题层级）')

    // 源码层面：设置页的 8 个开关必须都走 SoulSwitch（别漏掉某个还用原生 checkbox）
    // 8 = 启用 / 人设变更确认 / 显示快捷开关 / 子代理继承人设 / 引用作为上下文
    //     / 侧栏总览 / 输入框光轨 + 存为预设弹层里的「保存后立即应用」
    // 那一个原来是**全站唯一漏网**的原生 checkbox：它自绘一行、说明文字 flex:none，
    // 在 380px 弹层里把标题挤成「一个字一行」，而且拿不到 .soul-toggle 那套
    // appearance:none 重绘 —— 用户就是指着这个弹窗说要「和其他地方统一」。
    const soulSwitchUses = (source.match(/e\(SoulSwitch, \{/g) || []).length
    assert.equal(soulSwitchUses, 9, `应有 9 处使用 SoulSwitch，实际 ${soulSwitchUses}`)

    // 每个开关都要有无障碍标签（宿主 Switch 用 label 而非可见文字）
    for (const sw of switches) {
      assert.equal(typeof sw.props.label, 'string', '宿主 Switch 必须传 label 作无障碍名')
      assert.ok(sw.props.label !== '', 'label 不得为空')
      assert.equal(typeof sw.props.onChange, 'function', '必须传 onChange')
    }

    // 有宿主 Switch 时不得再渲染原生 checkbox —— 否则等于同一个开关画了两遍
    const boxes = findAll(tree, (n) => n.type === 'input' && n.props && n.props.type === 'checkbox')
    assert.equal(boxes.length, 0, '有宿主 Switch 时不应再出现原生 checkbox')

    // 弹层也要成立：上面两条只覆盖「没开弹层的默认视图」，而漏网的那个恰恰藏在弹层里。
    const modalWorld = await boot()
    const modalTree0 = await openAccordion(modalWorld, 'soul-traits')
    await findAll(modalTree0, (n) => textOf(n) === modalWorld.dicts.zh['personas.saveAs'])[0].props.onClick()
    const modalTree = await renderSettings(modalWorld)
    const modalBox = findAll(modalTree, (n) => n.type === 'soul-modal' || (n.props && n.props.className === 'soul-modal'))
    assert.ok(modalBox.length >= 1, '应已打开「存为全局预设」弹层')
    const applySw = findApplyAfterSaveSwitch(modalTree, modalWorld.dicts.zh)
    assert.equal(applySw.type, 'ui-switch', '弹层里的「保存后立即应用」必须是宿主 Switch（与设置页其余开关同源）')
    assert.deepEqual(
      findAll(modalTree, (n) => n.type === 'input' && n.props && n.props.type === 'checkbox').map((n) => n.props.id),
      [],
      '弹层里不应再有原生 checkbox'
    )
    // 说明文字必须落在 .soul-toggle-desc 里（和设置页其余开关同一个两行结构）。
    // ⚠️ 别用 `textOf(n) === hint` 在全树里数命中：`#text` 叶子的 textOf 也等于
    // 同一段文字，一个 div 会被数成 2 个节点 —— 命中集合要先按类名收口。
    const hintText = modalWorld.dicts.zh['personas.applyAfterSaveHint']
    const descRows = findAllByClass(modalTree, 'soul-toggle-desc').filter((n) => textOf(n) === hintText)
    assert.equal(descRows.length, 1, `弹层里应有一行完整可读的说明文字（.soul-toggle-desc），实际 ${descRows.length} 行`)
    const titleRows = findAllByClass(modalTree, 'soul-toggle-title')
      .filter((n) => textOf(n) === modalWorld.dicts.zh['personas.applyAfterSave'])
    assert.equal(titleRows.length, 1, `弹层里应有「${modalWorld.dicts.zh['personas.applyAfterSave']}」标题行`)

    // 打开某个开关：onChange 必须给**布尔值**（宿主 Switch 的契约），不是事件对象
    const first = switches[0]
    let received = null
    first.props.onChange(true)
    assert.ok(true, '宿主 Switch 的 onChange 调用不应抛错')
  })

  await check('C107 输入框快捷开关受 showQuickToggle 控制：默认显示，关掉后不渲染', async () => {
    // 用户要求：设置 → 个性化 → 交互与界面里加一个开关，控制输入框那个
    // 「个性化已启用」按钮是否显示，**默认开启**。
    const onWorld = await boot()
    const onTree = await onWorld.runtime.settle(quickToggleElement(onWorld))
    assert.equal(
      findAllByClass(onTree, 'soul-quick-toggle').length,
      1,
      '默认应显示输入框快捷开关（默认开启）'
    )

    const offWorld = await boot()
    offWorld.controller.store.update((s) => { s.showQuickToggle = false })
    const offTree = await offWorld.runtime.settle(quickToggleElement(offWorld))
    assert.equal(
      findAllByClass(offTree, 'soul-quick-toggle').length,
      0,
      '关闭后不应渲染快捷开关（槽位返回 null 不占位）'
    )

    // 默认值方向很容易写反：字段缺席时必须当成「显示」而不是「关闭」，
    // 否则老配置升级后入口凭空消失。这里钉住 applyConfig 的写法。
    assert.match(
      source,
      /s\.showQuickToggle = config\.showQuickToggle !== false/,
      '默认开启的开关必须用 !== false 归一化（写 === true 会让缺失字段被判成关闭）'
    )

    // 设置页必须能改它，且字段名与配置键一致
    assert.match(source, /id: 'soul-showQuickToggle'/, '设置页缺少对应开关')
    // 设置页必须能改它，且**直接写盘**：这一组是即时字段，没有本地草稿、也没有保存按钮。
    // （原先接的是 setLocalQuickToggle —— 那意味着拨完还要再点一次底部「保存设置」才生效。）
    assert.match(
      source,
      /onChange: \(next\) => void saveImmediate\('showQuickToggle', next\)/,
      '开关必须即时落盘，不得退回「本地草稿 + 全局保存」'
    )

    // ⚠️ 下面这段是为「关掉能生效、再打开按钮再也不出现」（用户实测）加的。
    //
    // 根因：守卫 `if (state.showQuickToggle === false) return null` 原先夹在
    // useSoulController 与 useState(failed) **之间**。快捷开关由宿主常驻挂载
    // （靠 store 订阅重渲染，不是重新 mount），于是「隐藏」那次渲染比「显示」
    // 那次少调用一个 hook ⇒ 真实 React 在重新打开时报 Rules of Hooks 违例
    // （Rendered more hooks than during the previous render），错误被宿主边界吞掉，
    // 按钮从此不出现，只能刷新页面。
    //
    // 本文件的 React 垫片不校验 hook 数量（见文件头），所以上面「关掉后不渲染」
    // 那条断言对此**完全无感**——它每次都 boot 一棵全新的树，永远只走单方向。
    // 这里两头都钉：① 同一棵已挂载的树做 off → on；② 静态检查守卫之后不得再有 hook。
    const flipWorld = await boot()
    const shownFirst = await flipWorld.runtime.settle(quickToggleElement(flipWorld))
    assert.equal(findAllByClass(shownFirst, 'soul-quick-toggle').length, 1, '初始应渲染快捷开关')

    flipWorld.controller.store.update((s) => { s.showQuickToggle = false })
    const hidden = await flipWorld.runtime.settle(quickToggleElement(flipWorld))
    assert.equal(findAllByClass(hidden, 'soul-quick-toggle').length, 0, '同一棵树上关闭后不应渲染')

    flipWorld.controller.store.update((s) => { s.showQuickToggle = true })
    const restored = await flipWorld.runtime.settle(quickToggleElement(flipWorld))
    assert.equal(
      findAllByClass(restored, 'soul-quick-toggle').length,
      1,
      '重新打开后按钮必须回来（off→on 走的是同一棵已挂载的树，hook 数量必须恒定）'
    )
    // ⚠️ 上面这条在**本垫片下抓不到**该违例（实测：把守卫挪回 useState 之前，
    // 三条断言全绿 —— 垫片的槽位不够时就地新建，从不比较数量）。
    // 真正钉住这条规则的是 C109 的静态检查，不要因为它通过了就删掉这里的行为断言：
    // 两边管的是不同的东西，这里守的是「重新打开要能复现按钮」这个用户可见结果。
  })

  await check('C108 分组命名不再叫「Agent 工具」（这一组多数不是工具）', async () => {
    // 该组 4 项：人设变更需确认 / 引用作为上下文 / 侧边栏显示总览 / 输入框光轨。
    // 只有第一项与 set_persona 这个 Agent 工具相关，其余三项都是界面与交互 ——
    // 用户正是看到「输入框光轨」出现在「Agent 工具」里才发现名称有歧义。
    //
    // 断言只用 notEqual：将来换成任何更贴切的名字都通过，只有改回旧名才失败。
    // 写死等值会挡住合理的文案优化。
    const world = await boot()
    assert.notEqual(world.dicts.zh['group.tool'], 'Agent 工具', '中文分组名不应再叫「Agent 工具」')
    assert.notEqual(world.dicts.en['group.tool'], 'Agent tools', '英文分组名不应再叫「Agent tools」')
    assert.ok(String(world.dicts.zh['group.tool'] || '').length > 0, '分组名不得为空')
    assert.ok(String(world.dicts.en['group.tool'] || '').length > 0, '分组名不得为空（英文）')
  })

  await check('C109 全客户端零 Rules of Hooks 违例（守卫 return 不得夹在 hook 之间）', async () => {
    // 为什么单独成一项、而且是**全文件扫描**而不是逐组件断言：
    // 「先判断要不要渲染、再声明状态」是本能写法，一处修好不代表下一处不会写成这样。
    //
    // 症状（用户实测，v0.11.0）：设置页关掉「显示输入框快捷开关」→ 保存 → 按钮确实没了；
    // 再打开 → **按钮不再出现**，只能刷新页面。根因是守卫 return 夹在 useSoulController
    // 与 useState 之间：宿主让槽位组件常驻挂载、只靠 store 订阅重渲染，于是「隐藏」那次
    // 比「显示」那次少调用一个 hook，真实 React 报 Rendered more hooks than during the
    // previous render，异常被宿主错误边界吞掉 ⇒ 内容永远回不来。
    //
    // 同族违例当时共 4 处：SoulQuickToggle（用户报的）+ SoulHistorySection /
    // SoulWorkspaces / SoulSessions（判据是 props.subject，挂载期不变所以没暴露）。
    const violations = findHookOrderViolations(source)
    assert.deepEqual(
      violations,
      [],
      `组件体顶层的守卫 return 之后仍有 hook 调用：\n${
        violations.map((v) => `  ${v.fn}: 守卫 L${v.guardLine} -> hook L${v.hookLine}: ${v.hook}`).join('\n')
      }`
    )
  })


  // ── 0.12 分段保存 / 即时生效 / 重置二次确认 ──
  //
  // 这一组钉的是**载荷边界**，不是文案。底部那个把 19 个字段整份 POST 的「保存设置」
  // 删掉之后，「点这一区的按钮就只动这一区」成了新的不变量；它在界面上几乎看不出来
  // —— 只有请求体不会骗人。
  const ABOUT_KEYS = ['bio', 'nickname', 'occupation']
  const TRAIT_KEYS = ['customInstructions', 'emoji', 'enthusiasm', 'headingLists', 'replyLength', 'style', 'tables', 'warmth']
  const configPosts = () => fetchCalls.filter((c) => c.path === '/api/soul/config' && c.method === 'POST')
  const byText = (tree, label) => findAll(tree, (n) => n.type === 'ui-button' && textOf(n) === label)

  await check('C110 分区保存只提交本区字段，且提示说的是「存的哪一区」', async () => {
    // 旧行为的后果：在「关于你」改了昵称、在「特质」改了风格，点底部保存会一次提交
    // 两份草稿 —— 用户以为存的是刚看的那一区，实际把另一区早就放弃的编辑也写盘了。
    const world = await boot()
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: true, config: { ...CONFIG }, changed: ['nickname'] })

    const tAbout = await openAccordion(world, 'soul-about')
    const nick = findAll(tAbout, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nick, '缺少昵称输入框（前置条件）')
    await nick.props.onChange({ target: { value: '连长' } })
    const tTraits = await openAccordion(world, 'soul-traits')
    const styleCtl2 = soulSelect(tTraits, 'soul-style')
    assert.ok(styleCtl2, '缺少风格下拉框（前置条件）')
    await styleCtl2.choose('roast')

    const tAbout2 = await openAccordion(world, 'soul-about')
    const btnAbout = byText(tAbout2, world.dicts.zh['button.saveAbout'])
    assert.equal(btnAbout.length, 1, '「关于你」区应恰好一个保存按钮')
    assert.equal(btnAbout[0].props.disabled, false, '昵称已改，「保存关于你」应可用')
    await btnAbout[0].props.onClick()
    const notice1 = noticeOf(await renderSettingsSettled(world))
    assert.equal(notice1.kind, 'success')
    assert.equal(notice1.text, world.dicts.zh['notice.savedAbout'], '提示必须说是哪一区存了（两区都会亮按钮）')
    assert.deepEqual(configPosts().map((c) => Object.keys(c.body).sort()), [ABOUT_KEYS],
      '「保存关于你」的请求体只能是本区三个字段 —— 多带一个就是旧的全局提交')

    const tTraits2 = await openAccordion(world, 'soul-traits')
    const btnTraits = byText(tTraits2, world.dicts.zh['button.saveTraits'])
    assert.equal(btnTraits.length, 1, '「特质」区应恰好一个保存按钮')
    assert.equal(btnTraits[0].props.disabled, false, '风格仍是未保存的草稿，「保存特质」应可用')
    await btnTraits[0].props.onClick()
    const notice2 = noticeOf(await renderSettingsSettled(world))
    assert.equal(notice2.text, world.dicts.zh['notice.savedTraits'], '第二次保存的提示要换成「特质」')
    const posts = configPosts()
    assert.equal(posts.length, 2, `应恰好两次分区提交，实际 ${posts.length}`)
    assert.deepEqual(Object.keys(posts[1].body).sort(), TRAIT_KEYS, '「保存特质」的请求体只能是特质字段')
  })

  await check('C111 交互与界面：拨完即落盘、载荷只有这一格，且本区没有保存按钮', async () => {
    // 用户原话：「像那种操作按钮的就没有保存你设置了，直接点击就生效」。
    // 所以这一区既不能留按钮，也不能攒草稿 —— 每次 onChange 就是一次单字段写。
    const world = await boot()
    // 桩要像宿主一样**回读刚落盘的配置**：默认那份固定返回 CONFIG，于是「store 是否跟上」
    // 测的其实是桩答得不答（实测把正确实现判成失败）。
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: true, config: { ...CONFIG, ...(call.body || {}) }, changed: Object.keys(call.body || {}) })
    let tree = await openAccordion(world, 'soul-tools')
    const zh = world.dicts.zh
    assert.equal('button.save' in zh, false, '全局「保存设置」文案应已删除（分区保存后它没有对应按钮了）')
    assert.equal(
      ['button.saveAbout', 'button.saveTraits'].flatMap((k) => byText(tree, zh[k])).length,
      0,
      '「交互与界面」展开时不得出现任何保存按钮（这一组即时生效）'
    )
    const sw = findAll(tree, (n) => n.type === 'ui-switch' && n.props && n.props.label === zh['field.showQuickToggle'])
    assert.equal(sw.length, 1, '应找到「显示输入框快捷开关」那一格（前置条件）')
    await sw[0].props.onChange(false)
    await renderSettingsSettled(world)
    const posts = configPosts()
    assert.equal(posts.length, 1, `拨动开关应立刻发一次请求，实际 ${posts.length} 次`)
    assert.deepEqual(posts[0].body, { showQuickToggle: false }, '即时字段的载荷只能是这一格')
    assert.equal(world.controller.store.getSnapshot().showQuickToggle, false, 'store 必须跟上（不跟就是只改了界面）')

    // 光轨外观默认收起（只占一行），先展开才拿得到下拉。
    const appearanceToggle = findAll(tree, (n) => n.props && n.props.className === 'soul-trail-appearance-toggle')[0]
    assert.ok(appearanceToggle, '缺少「光轨外观」折叠行（前置条件）')
    await appearanceToggle.props.onClick()
    tree = await renderSettingsSettled(world)

    // 光轨的速度/宽度是下拉，同属即时字段
    const speed = soulSelect(tree, 'soul-trailSpeed')
    assert.ok(speed, '缺少光轨速度下拉框（前置条件）')
    await speed.choose('fast')
    await renderSettingsSettled(world)
    assert.deepEqual(configPosts()[1].body, { trailSpeed: 'fast' }, '光轨速度也必须即时且单字段提交')
  })

  await check('C112 光轨颜色防抖 600ms：非法中间值不发请求，连续输入只留最后一次', async () => {
    // 取色器拖动一次能产出几十个值。不设防抖就是几十个请求、几十条变更记录；
    // 而不挡住非法值（'#aa'）更糟：宿主 sanitizeConfig 是**整单拒绝**，
    // 一次拖拽会把这段颜色的写入全打成 400。
    const world = await boot()
    let tree = await openAccordion(world, 'soul-tools')
    // 光轨外观默认收起，先展开才拿得到色值输入框。
    const appearanceToggle = findAll(tree, (n) => n.props && n.props.className === 'soul-trail-appearance-toggle')[0]
    assert.ok(appearanceToggle, '缺少「光轨外观」折叠行（前置条件）')
    await appearanceToggle.props.onClick()
    tree = await renderSettingsSettled(world)
    const hex = findAll(tree, (n) => n.type === 'input' && n.props && n.props.className === 'soul-trail-hex')[0]
    assert.ok(hex, '缺少十六进制色值输入框（前置条件）')
    const debounce = () => timerQueue.filter((t) => !t.repeat && t.delay === 600)

    await hex.props.onChange({ target: { value: '#aa' } })
    const warned = await renderSettings(world)
    assert.equal(debounce().length, 0, '非法色值不得起防抖（发了就是 400）')
    assert.equal(configPosts().length, 0, '非法色值不得发请求')
    assert.equal(findAllByClass(warned, 'soul-field-warn').length, 1, '非法中间态要就地说明，否则用户以为已经存上了')

    await hex.props.onChange({ target: { value: '#aabbcc' } })
    const clean = await renderSettings(world)
    assert.equal(findAllByClass(clean, 'soul-field-warn').length, 0, '改成合法值后警告要撤掉')
    // 再改一次：上一个定时器必须清掉，否则会先后发两次（后者覆盖前者，白写一次）
    await hex.props.onChange({ target: { value: '#ddeeff' } })
    await renderSettings(world)
    const pending = debounce()
    assert.equal(pending.length, 1, `连续输入只应留一个待发防抖，实际 ${pending.length}`)

    pending[0].fn()
    await renderSettingsSettled(world)
    const posts = configPosts()
    assert.equal(posts.length, 1, '防抖到期前不得有任何请求')
    assert.deepEqual(posts[0].body, { trailColor: '#DDEEFF' }, '色值按服务端口径归一为大写后单字段落盘')
  })

  await check('C113 重置默认必须二次确认：不确认就一次都不写', async () => {
    // 重置是「整份配置消失」级别的动作。它现在被收进「高级选项」—— 位置变深
    // 不等于门槛变低，所以这里钉的是**写盘次数**，不是弹层长什么样。
    const resetPosts = () => fetchCalls.filter((c) => c.path === '/api/soul/config/reset')
    const world = await boot()
    const { tree: opened } = await clickReset(world, { confirm: false })
    assert.equal(resetPosts().length, 0, '只点「重置默认」不得写盘')
    const zh = world.dicts.zh
    assert.equal(byText(opened, zh['reset.confirmButton']).length, 1, '确认弹层里应有「确认重置」')

    // 取消 = 什么都没发生（而不是「先重置再提示已取消」）
    const cancels = byText(opened, zh['button.cancel'])
    assert.equal(cancels.length, 1, '确认弹层里应恰好一个「取消」')
    await cancels[0].props.onClick()
    const cancelled = await renderSettings(world)
    assert.equal(resetPosts().length, 0, '取消后仍然不得写盘')
    assert.equal(byText(cancelled, zh['reset.confirmButton']).length, 0, '取消后弹层要关掉')

    // 确认才真的执行
    const { toast } = await clickReset(world)
    assert.equal(resetPosts().length, 1, '确认后应恰好一次重置请求')
    assert.equal(toast.text, zh['notice.reset'])
  })

  await check('C114 卡片「使用」只覆盖预设声明的人设字段：提示照常，且不清掉无关的未保存编辑', async () => {
    // 排查「勾选立即应用没反应」时顺带钉下的另一头。C50 那条修完，最容易顺手把
    // handleUsePersona 也加一句 revertDraftToSaved(快照) —— **在这里是错的**：
    // 预设不动「关于你」（E25 的边界），用户正在打的昵称跟他点的那张卡毫无关系，
    // 对齐表单等于把他的编辑静默扔掉，而「有未保存的更改」这时说的是真话。
    //
    // 所以这条钉三件事：请求发了、提示留下来了、那格无关编辑还在。
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: {
        苏格拉底式提问者: { style: 'professional', builtin: true },
        极简主义者: { style: 'efficient', builtin: true }
      },
      activeName: '苏格拉底式提问者'
    })
    await world.controller.loadPersonas()
    const usedNames = []
    world.routes['/api/soul/personas/use'] = (call) => {
      usedNames.push(call.body.name)
      return { ok: true, config: { ...CONFIG, style: 'efficient' }, invalid: [], changed: ['style'], unchanged: false }
    }

    const tree0 = await renderSettings(world)
    const nickInput = findAll(tree0, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nickInput, '应能看到昵称输入框（关于你分组默认展开）')
    await nickInput.props.onChange({ target: { value: '还没保存的昵称' } })
    const cards = await openAccordion(world, 'soul-personas')
    assert.equal(findAllByClass(cards, 'soul-dirty').length, 1, '前置条件：改过表单应显示「有未保存的更改」')

    const useBtn = findAll(cards, (n) => n.type === 'button'
      && n.props && n.props.className === 'soul-persona-action'
      && textOf(n) === zh['personas.use'])[0]
    assert.ok(useBtn, '未生效的那张卡上应有「使用」按钮')
    await useBtn.props.onClick({ stopPropagation() {} })
    await new Promise((r) => drainTick(r))

    assert.deepEqual(usedNames, ['极简主义者'], `应恰好一次「使用」请求，实际 ${JSON.stringify(usedNames)}`)
    const noticeTree = await renderSettings(world)
    const notice = noticeOf(noticeTree)
    assert.equal(notice.kind, 'success', '全部字段合法时应报「已应用预设」，不得被别的状态挤掉')
    assert.ok(notice.text.includes('极简主义者'), `提示应带上刚应用的预设名，实际 ${notice.text}`)

    // 手风琴一次只开一区，上面点开「人设预设」时「关于你」已经收起 ⇒ 重新展开再读那一格。
    await openAccordion(world, 'soul-about')
    const finalTree = await renderSettings(world)
    const stillEdited = findAll(finalTree, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(stillEdited, '重新展开「关于你」后应能看到昵称输入框')
    assert.equal(stillEdited.props.value, '还没保存的昵称',
      '「使用」预设不得覆盖与预设无关的未保存编辑（预设不动「关于你」）')
    assert.ok(findAllByClass(finalTree, 'soul-dirty').length >= 1,
      '那格编辑仍未保存 ⇒ 「有未保存的更改」必须继续说真话')
  })

  await check('C115 特质区分层说明走「一句话 + 问号」：正文短、细节在 tooltip、不指路', async () => {
    // 「我在全局改了特质，那个会话怎么没变」的**现场**答案，写在按下保存的那个位置旁边，
    // 而不是某个绑定分组里。
    //
    // 形态必须是本页已有的「短行 + ⓘ」而不是整段正文：这一区七个控件全是下拉/文本域，
    // 一段灰字会被读成表头条款（人设预设那一区的说明正是为此瘦的身，见 C34）。
    const world = await boot()
    const zh = world.dicts.zh
    const tree = await openAccordion(world, 'soul-traits')

    const notes = findAllByClass(tree, 'soul-note-inline')
    assert.equal(notes.length, 1, `特质区应只有一行分层说明，实际 ${notes.length}`)
    assert.ok(zh['traits.scopeNote'], '缺中文文案 traits.scopeNote')
    const bodyText = textOf(findAllByClass(notes[0], 'soul-note-text')[0])
    assert.equal(bodyText, zh['traits.scopeNote'], '正文应与词典一致（写死一份就会与词典漂移）')
    // 正文必须真的是**一句**：这段的活是把人拦住，不是把规则讲全（细节归问号）。
    assert.ok(zh['traits.scopeNote'].length <= 40,
      `正文应是短句（≤40 字，与 personas.hint 同标准），实际 ${zh['traits.scopeNote'].length} 字`)

    // 细节走问号 tooltip —— 没有它，这一句就只是「不告诉你为什么」
    const tips = findAllByClass(tree, 'soul-hint-tip').map((n) => textOf(n))
    assert.ok(tips.includes(zh['traits.scopeNoteMore']), '问号里应有分层规则的全文')
    assert.ok(zh['traits.scopeNoteMore'].includes('会话覆盖 > 工作区绑定 > 目录绑定 > 全局设置'),
      '问号里的优先级链必须与装配实际实现的顺序逐字一致')
    // 少了「关于你不受影响」，用户会推断整页都被绑定接管，于是去解绑 —— 比不解释更坏。
    assert.ok(zh['traits.scopeNoteMore'].includes('关于你'),
      '问号全文必须点出「关于你」不在绑定范围内（预设字段白名单里没有它们）')

    // 顺序也是内容：说明在**保存按钮下方**，而不是第一个下拉之前 —— 用户是在按下保存
    // 之后才发现「那个会话怎么没变」，解释挨着那个动作才像动作的后果（表头版被打回）。
    const all = textOf(tree)
    const atNote = all.indexOf(bodyText)
    const atSave = all.indexOf(zh['button.saveTraits'])
    assert.ok(atNote !== -1 && atSave !== -1 && atNote > atSave,
      `说明应在「保存特质」按钮之后（说明 ${atNote}，按钮 ${atSave}）`)

    // 反向红线：文案只能说规则，不能指路。设置页**没有**「工作区绑定」分组（C35 撤下），
    // 而 `工作区绑定` 作为层级名出现在优先级链里是对的 —— 钉「请…去/分组」这类指路句式，
    // 才既拦住假出口又不误伤层级名。
    const copy = zh['traits.scopeNote'] + zh['traits.scopeNoteMore']
    assert.equal(/请?(到|前往|进入)[^。；]{0,8}(分组|页面|里改|里设)/.test(copy), false,
      `文案不得指路到位置（设置页没有那个分组）：${copy}`)

    // 双语齐备，且英文里不夹中文（真机切英文时漏出中文是最难自见的缺陷）
    for (const key of ['traits.scopeNote', 'traits.scopeNoteMore']) {
      const en = world.dicts.en[key]
      assert.ok(typeof en === 'string' && en.length > 0, `缺英文文案 ${key}`)
      assert.equal(/[一-鿿]/.test(en), false, `英文文案 ${key} 夹了中文字符：${en}`)
    }
  })

  await check('C116 下拉触发器逐项对齐宿主 PreferenceRow 的 .selector（胶囊）', async () => {
    // 宿主实现：`dsh-client-ui-chat` 的 `PreferenceRow.module.css`。抄的是**值**不是类名
    // （宿主用 CSS module，hash 名不可依赖）。
    //
    // 0.13.0 起下拉是**自绘**的（button + 宿主 Menu），原生 <select> 只在
    // 「宿主没导出 Menu」的降级路径里出现 —— 所以钉的规则名从 `select` 换成了
    // `.soul-select-trigger`。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const rule = source.match(/\.soul-select-trigger\{[^}]*\}/)
    assert.ok(rule, '缺少 .soul-select-trigger 的样式规则')
    const css = rule[0]
    const expectations = [
      [/height:36px/, '高度 36px（宿主 .selector）'],
      [/border:none/, '无边框（宿主 .selector）'],
      [/border-radius:var\(--dsw-radius-md\)/, '圆角 radius-md'],
      [/background:var\(--dsw-alias-bg-module-platform\)/, '灰底 bg-module-platform'],
      [/font-size:14px/, '字号 14px'],
      [/line-height:22px/, '行高 22px'],
      [/padding:0 14px/, '左右内边距 14px'],
      [/gap:12px/, '文字与 chevron 间距 12px'],
      [/display:inline-flex/, '行内 flex（文字 + 图标一行）'],

    ]
    for (const [re, label] of expectations) assert.match(css, re, '缺少：' + label)
    // 限宽单独一条规则（只有设置行需要一个上限；历史保留 / 绑定按各自 min-width 走）
    assert.match(source, /\.soul-field-row \.soul-select-trigger\{width:100%;min-width:120px;max-width:280px\}/, '设置行下拉应占满 wrapper 并限宽（width:100% 让 label 左文右钩，右侧不空白）')
    // 悬停与宿主一致
    assert.match(source, /\.soul-select-trigger:hover[^}]*interactive-bg-hover/, '悬停应用 interactive-bg-hover')
    // 文字超长要省略，不能溢出胶囊
    assert.match(source, /\.soul-select-label\{[^}]*text-overflow:ellipsis/, '选中项文字超长应省略')
  })

  await check('C117 下拉一律走自绘 SoulSelect（原生 select 只保留降级路径）', async () => {
    // 原生 <select> 的**弹出层由浏览器绘制** —— CSS 只能碰 option 的 color/background，
    // 圆角、阴影、行高、选中态、间距全都改不了，与设置页其余部分明显不是一套
    //（用户实测反馈「下拉展示那个弹窗样式不统一」）。所以统一换成宿主 Menu。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const soulSelects = source.match(/e\(SoulSelect, \{/g) || []
    assert.ok(soulSelects.length >= 12, '自绘下拉应覆盖统计/绑定/特质/语言/子代理/光轨，实际 ' + soulSelects.length)
    // 反向：原生 select 只允许出现在 SoulSelect 自己的降级分支里（恰好一处）
    const natives = source.match(/e\('select', \{/g) || []
    assert.equal(natives.length, 1, '原生 select 只应出现在降级路径，实际 ' + natives.length + ' 处')
    // 降级分支必须在 HostMenu === null 之下 —— 否则「有 Menu 却还画原生 select」
    assert.match(source, /if \(HostMenu === null\) \{[\s\S]{0,400}?e\('select'/, '降级分支必须挂在 HostMenu 判空之下')
    // 弹层必须 portal + 右对齐（宿主 PreferenceRow 的用法），否则会被设置页容器裁掉
    assert.match(source, /portal: true/, 'Menu 必须 portal（避免被祖先 overflow 裁掉）')
    assert.match(source, /align: 'end'/, 'Menu 应与宿主一致右对齐')
  })

  await check('C118 设置行与堆叠块的说明都是可见文字（左两行），不是 ⓘ tooltip', async () => {
    // 宿主 `PreferenceRow` 的左侧是 `.rowText → .title + .desc` —— **两行可见文字**；
    // 我们原来把说明藏进 ⓘ tooltip，用户看截图后要求对齐宿主：说明本身很短，
    // 藏起来反而让人非点不可。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const rows = source.match(/className: 'soul-field soul-field-row[^']*'/g) || []
    assert.ok(rows.length >= 9, '设置行应至少 9 处（7 特质 + 语言 + 子代理），实际 ' + rows.length)
    // 每一条说明都渲染成可见 span
    // 13 = 9 个选择行（7 特质 + 语言 + 子代理）+ 自定义指令 + 「关于你」三字段
    const descUses = (source.match(/className: 'soul-field-row-desc'/g) || []).length
    assert.equal(descUses, 13, '可见说明应覆盖 9 个选择行 + 2 个堆叠块（含关于你三字段），实际 ' + descUses)
    // 反向：这些行里不得再有 ⓘ（SoulHint）。逐行开窗判断，避免跨块误判。
    // 逐块判断，不能简单开窗 —— 实测 20 行窗口会越界到**后面那行** textarea 的 ⓘ
    //（自定义指令行保留 tooltip 是对的），报出两处误报。用括号配平取真实块边界。
    const lines = source.split('\n')
    const offenders = []
    lines.forEach((line, index) => {
      if (!line.includes("className: 'soul-field soul-field-row")) return
      let depth = 0
      let block = ''
      for (let k = index; k < Math.min(index + 40, lines.length); k += 1) {
        block += lines[k] + '\n'
        for (const ch of lines[k]) {
          if (ch === '(') depth += 1
          else if (ch === ')') depth -= 1
        }
        if (depth === 0) break
      }
      if (block.includes('e(SoulHint')) offenders.push(index + 1)
    })
    assert.deepEqual(offenders, [], '这些下拉行仍用 ⓘ 藏说明：' + offenders.join(', '))
  })

  await check('C119 设置行右侧控件必须靠右（anchor wrapper 不吃剩余宽度）', async () => {
    // 用户实测截图报的错位：下拉挤在行的中间偏左、右侧一大片空白。
    // 根因是宿主 Menu 会在 trigger 外面包一层 span（anchor wrapper）—— 它不设约束时
    // 会吃掉行内剩余宽度，trigger 就在那层里左对齐。
    // 参考实现是「交互与界面」那组开关行（`.soul-toggle`）：space-between + 24px 间距。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    // ⚠️ 不能用 `/\.soul-field-row\{[^}]*\}/` 取「第一条」—— `.soul-trail-detail
    //   .soul-field-row{border-bottom:none}` 也含这个片段，会先命中它（实测报错）。
    //
    // 布局必须是 **grid**：flex + `margin-left:auto` 依赖 wrapper 是 flex item，而宿主
    // 那层 span 的 display 我们控制不了 —— 实测右边界参差不齐（735/658/640/605/665）。
    const row = source.match(/\.soul-field-row\{[^}]*display:grid[^}]*\}/)
    assert.ok(row, '设置行必须是 grid 布局（flex 修不好右对齐，实测两次）')
    assert.match(row[0], /grid-template-columns:minmax\(0,1fr\) auto/, '第一列占满、第二列表内容宽度')
    assert.match(row[0], /gap:24px/, '间距应与开关行一致（24px）')
    const anchor = source.match(/\.soul-field-row \.soul-select-anchor\{[^}]*\}/)
    assert.ok(anchor, '缺少 .soul-select-anchor 规则（wrapper 必须落到第二列）')
    assert.match(anchor[0], /grid-column:2/, 'wrapper 必须显式落到第二列')
    // 0.13.0：wrapper 转 flex 容器 + trigger width:100%，把文字推到左、chevron 顶到右，
    // 右侧不空白。原先用 justify-self:end 对 inline wrapper 无效（trigger 贴左、右侧留白）。
    assert.match(anchor[0], /display:flex/, 'wrapper 必须是 flex 容器（让 trigger 能 width:100% 撑满）')
    assert.match(source, /\.soul-field-row \.soul-select-trigger\{width:100%/, 'trigger 必须 width:100% 填满 wrapper（否则文字贴左、右侧留白）')
    // 百分比上限是踩过的坑：auto 宽度的父级里会塌
    assert.equal(/\.soul-field-row \.soul-select-trigger\{[^}]*max-width:\s*min\(/.test(source), false,
      '    trigger 的上限不能用百分比（父级宽度 auto 时会塌成很窄）'.trim())
    // 反向：Menu 必须真的收到这个 className（规则存在但没传 = 无效）
    assert.match(source, /className: 'soul-select-anchor'/, 'Menu 必须收到 soul-select-anchor 类')
  })

  await check('C120 堆叠块的标题规格与选择行一致，且与上一行留出间距', async () => {
    // 用户实测指出：自定义指令紧贴上一行（「回复长度」）的分隔线，而且它的标题还是
    // 12px 次要色小标签 —— 与上面 7 行的 14px 主色标题明显不是一套。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    // 4 处：自定义指令 + 「关于你」三字段（昵称 / 职业 / 介绍）
    const stacked = source.match(/className: 'soul-field soul-field-stacked'/g) || []
    assert.equal(stacked.length, 4, '堆叠块应覆盖自定义指令与关于你三字段，实际 ' + stacked.length)
    const block = source.match(/\.soul-field-stacked\{[^}]*\}/)
    assert.ok(block, '缺少 .soul-field-stacked 规则')
    assert.match(block[0], /padding-top:16px/, '上方要留出与选择行一致的 16px 间距')
    const label = source.match(/\.soul-field-stacked>label\{[^}]*\}/)
    assert.ok(label, '缺少 .soul-field-stacked>label 规则')
    assert.match(label[0], /font-size:14px/, '标题字号应与选择行一致（14px，不是 12px 小标签）')
    assert.match(label[0], /label-primary/, '标题颜色应为主色（与选择行一致）')
    assert.match(label[0], /flex-direction:column/, '标题与说明应分两行')
  })

  await check('C121 关闭个性化后，「当前生效提示词」与「高级选项」两栏不再渲染', async () => {
    // 用户实测：关掉总开关之后这两栏还在，而它们此时都没有意义 ——
    // 提示词编译结果为空（展示「（空）」只是噪音），重置也谈不上「把生效的配置回默认」。
    const world = await boot()
    // 桩必须像宿主一样**回读刚落盘的配置**：默认那份固定返回 CONFIG（enabled: true），
    // 于是关掉总开关后 store 又被改回去，断言测到的是桩的答案而不是实现
    //（C111 里踩过同一个坑，这里同样处理）。
    world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
      ? { ok: true, config: { ...CONFIG } }
      : { ok: true, config: { ...CONFIG, ...(call.body || {}) }, changed: Object.keys(call.body || {}) })
    const zh = world.dicts.zh
    // SoulAccordion 的 id 不落成 DOM id，只用于触发器的 aria-controls —— 按它定位，
    // 而且不依赖「分组是否展开」（soul-prompt 默认是折叠的）。
    const has = (tree, id) => findAll(tree, (n) => n.type === 'button'
      && n.props && n.props['aria-controls'] === `${id}-body`).length > 0
    // ① 反向前置：开启时两栏确实在（否则「关闭后没有」可能本来就成立）
    let tree = await renderSettingsSettled(world)
    assert.ok(has(tree, 'soul-prompt'), '开启时应显示「当前生效提示词」')
    assert.ok(has(tree, 'soul-advanced'), '开启时应显示「高级选项」')
    // ② 关掉总开关（即时字段，点一下即落盘）
    const sw = findAll(tree, (n) => n.type === 'ui-switch' && n.props && n.props.label === zh['toggle.enabled'])[0]
    assert.ok(sw, '缺少总开关（前置条件）')
    await sw.props.onChange(false)
    tree = await renderSettingsSettled(world)
    // ③ 两栏必须消失
    assert.equal(has(tree, 'soul-prompt'), false, '关闭后不应显示「当前生效提示词」')
    assert.equal(has(tree, 'soul-advanced'), false, '关闭后不应显示「高级选项」')
    // ④ 校正期望：关闭后**整个表单分区**都收起，只留总开关 —— 这是既有设计
    //   （`enabled && e(Fragment, ...)` 包住了所有分区：不编辑不生效的配置）。
    //   用户报的正是「其余都收起了，只有提示词预览与高级选项两栏还在」。
    assert.equal(has(tree, 'soul-about'), false, '关闭后「关于你」也应收起（既有设计）')
    // 反向防空过：总开关本身必须还在，否则用户没法再打开
    assert.equal(findAll(tree, (n) => n.type === 'ui-switch' && n.props && n.props.label === zh['toggle.enabled']).length, 1,
      '  关闭后总开关必须仍在（唯一的入口）'.trim())
  })

  await check('C122 「交互与界面」分组不显示摘要（8 个设置项无法用一句话概括）', async () => {
    // 用户实测问「交互与界面后面那个『未开启』是啥」—— 那是「人设变更确认」这一个开关
    // 的状态，被当成整组摘要显示：既没有主语，也概括不了同组的另外 7 项。
    const world = await boot()
    const tree = await renderSettingsSettled(world)
    const trigger = findAll(tree, (n) => n.type === 'button' && n.props && n.props['aria-controls'] === 'soul-tools-body')[0]
    assert.ok(trigger, '缺少「交互与界面」折叠触发器（前置条件）')
    const spans = findAll(trigger, (n) => n.props && n.props.className === 'soul-accordion-summary')
    assert.equal(spans.length, 1, '摘要 span 结构仍在（只是内容为空，便于以后按需填）')
    assert.equal(textOf(spans[0]), '', '「交互与界面」不该有摘要文字')
    // 反向防空过：其它分组的摘要必须保留（不是把所有摘要都删了）
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const kept = source.match(/summary: \w+Summary/g) || []
    assert.equal(kept.length, 4, '关于你 / 特质 / 人设预设 / 提示词 四组摘要应保留，实际 ' + kept.length)
  })

  await check('C123 「人设预设」摘要带上当前生效的人设；没人设时不显示', async () => {
    // 用户要求：摘要除了「11 个预设」，还要说清「现在用的是哪一个」；没用就不显示。
    //
    // 数据来自服务端 `resolveActivePersonaName`（personas 接口的 activeName）：它优先用
    // 记住的名字，但**必须仍与当前配置逐字段匹配**才认 —— 用户改了任一特质就自动脱离，
    // 此时返回 null。所以客户端不需要再判断，null 即不显示。
    const world = await boot()
    const summaryOf = (tree) => {
      const trigger = findAll(tree, (n) => n.type === 'button' && n.props && n.props['aria-controls'] === 'soul-personas-body')[0]
      assert.ok(trigger, '缺少「人设预设」折叠触发器（前置条件）')
      return textOf(findAll(trigger, (n) => n.props && n.props.className === 'soul-accordion-summary')[0])
    }
    // ① 有人设：数量 + 名字
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 幽默风趣: { style: 'humorous', builtin: true }, 严谨工程: { style: 'professional', builtin: true } },
      activeName: '幽默风趣'
    })
    await world.controller.loadPersonas()
    let tree = await renderSettingsSettled(world)
    let summary = summaryOf(tree)
    assert.match(summary, /2\s*个预设/, '应显示预设数量，实际「' + summary + '」')
    assert.ok(summary.includes('幽默风趣'), '有人设时摘要应带上名字，实际「' + summary + '」')
    // ② 无人设：只有数量，不带分隔符也不带名字
    world.routes['/api/soul/personas'] = () => ({
      ok: true,
      personas: { 严谨工程: { style: 'professional', builtin: true } },
      activeName: null
    })
    await world.controller.loadPersonas()
    tree = await renderSettingsSettled(world)
    summary = summaryOf(tree)
    assert.match(summary, /1\s*个预设/, '应显示预设数量')
    assert.equal(summary.includes('·'), false, '没人设时不该出现分隔符，实际「' + summary + '」')
    assert.equal(summary.includes('严谨工程'), false, '没人设时不该显示任何名字')
  })

  await check('C124 问号提示框向左展开（不得撑出横向滚动条）', async () => {
    // 用户实测：产出说明那条（「这里保存的特质不会作用于绑定了人设的工作区或目录」）
    // hover 时出现横向滚动条。根因是 `left:0` —— 问号挂在句子末尾（容器右侧），
    // 提示框却向右展开 `max-content`（最高 260px）⇒ 必然冲出容器。
    //
    // 所有问号共用 `.soul-hint-tip`，所以改一处即覆盖「特质」与「人设预设」两处的说明。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const rule = source.match(/\.soul-hint-tip\{[^}]*\}/)
    assert.ok(rule, '缺少 .soul-hint-tip 规则')
    assert.match(rule[0], /right:0/, '提示框应右边缘对齐图标（向左展开）')
    assert.equal(/[^-]left:0/.test(rule[0]), false, '不得再向右展开（那是横向滚动条的根因）')
    assert.match(rule[0], /max-width:min\(260px,80vw\)/, '要有宽度上限（窄窗口也不溢出）')
    assert.match(rule[0], /white-space:normal/, '超长说明要换行而不是撑宽')
    // 反向：两处被点名的说明确实都走这个共用组件
    for (const key of ['traits.scopeNoteMore', 'personas.hintDetail']) {
      // 要找**使用处** `t('key')`，不是字典里的定义处 `'key':`（那边当然没有组件）
      const i = source.indexOf("t('" + key + "')")
      assert.ok(i > 0, '文案 ' + key + ' 没有被任何地方使用')
      const window = source.slice(i - 260, i + 20)
      assert.ok(window.includes('SoulHint'), key + ' 应走共用的 SoulHint（否则改了也不生效）')
    }
  })

  await check('C125 词典注册一门一次，由 DICTS 表驱动', async () => {
    // 宿主对同一 (ns, locale) 第二次 register 会抛 "already has locale"，而且是
    // 「先全量校验、再写入」：一次调用里只要有一门语言重复，整次一条都不写。
    // 因此 ru / ja 必须各自单独 register —— 外部语言包（dsh-soul-ru-lang）撞车时
    // 只该丢那一门，不能连 zh/en 一起拖下水。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

    const helper = source.match(/const registerDicts = \(dicts\) => \{[\s\S]{0,600}?\n      \}/)
    assert.ok(helper, '缺少 registerDicts 辅助函数')
    assert.match(helper[0], /try \{/, 'registerDicts 必须在 try 里注册')
    assert.match(helper[0], /ctx\.locale\.register\(NS, dicts\)/, 'registerDicts 必须走 ctx.locale.register')
    assert.match(helper[0], /catch \(error\)/, 'registerDicts 必须有 catch')
    assert.match(helper[0], /return \(\) => \{\}/, 'catch 必须返回空 disposer（effect 契约）')

    // 一门语言一次 register：全部由 DICTS 表驱动。
    // 这张表同时是「有没有漏注册」的静态判据：只加词典不加表，该语言会静默回退英文
    // （0.16.0 的真实事故）。为什么不再让 zh/en 成对：宿主 register 是先全量校验再写入，
    // 一次调用里只要一门重复就整条都不写 —— 分开后失败域是一门，不会连累中文。
    const table = source.match(/const DICTS = \{([^}]*)\}/)
    assert.ok(table, '缺少 DICTS 表')
    const tableLocales = table[1].split(',').map((v) => v.trim()).filter(Boolean)
    assert.deepEqual(
      [...new Set(tableLocales)].sort(),
      [...EXPECTED_DICT_LOCALES].sort(),
      'DICTS 必须与已内置的词典一一对应（漏一个 = 该语言静默回退英文）'
    )
    assert.ok(
      source.includes('for (const [locale, dict] of Object.entries(DICTS))'),
      '必须逐门注册（循环），不能合并成一次 register'
    )
    assert.ok(source.includes('registerDicts({ [locale]: dict })'), '每次 register 只能含一门语言')
    assert.equal(
      /registerDicts\(\{ zh, en/.test(source),
      false,
      'zh / en 也不得合并注册（撞车会连坐）'
    )
  })

  await check('C134 各门界面语言词典键集与占位符一致，日语不是中文原文', async () => {
    // 内置多语言之后，最容易出的不是崩溃而是「某门语言少了几个键」——宿主会沿
    // fallback 链退回 en，界面上静默变英文，没有任何报错。这条把键集钉死。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    const dictOf = (locale) => {
      const start = source.indexOf('    const ' + locale + ' = {')
      assert.ok(start > 0, '找不到词典：' + locale)
      const laterStarts = EXPECTED_DICT_LOCALES
        .map((other) => source.indexOf('    const ' + other + ' = {', start + 1))
        .filter((at) => at > start)
      const navAt = source.indexOf('    // 图标替换匹配的导航文案', start)
      const end = Math.min(...[...laterStarts, navAt].filter((at) => at > start))
      const body = source.slice(start, end)
      const from = body.indexOf('{')
      const to = body.lastIndexOf('}')
      return new Function('return (' + body.slice(from, to + 1) + ')')()
    }
    const dicts = {}
    for (const locale of EXPECTED_DICT_LOCALES) dicts[locale] = dictOf(locale)
    const zh = dicts.zh
    const ja = dicts.ja
    const keys = Object.keys(zh)
    assert.equal(keys.length, 503, '中文词典的键数变了：新键要同步到每门语言并更新这里的基线')

    // 键集与键序：顺序一致不是洁癖 —— 顺序对齐时 review diff 才能一眼看出「少了一条」。
    for (const name of EXPECTED_DICT_LOCALES.filter((locale) => locale !== 'zh')) {
      const dict = dicts[name]
      assert.deepEqual(Object.keys(dict), keys, `${name} 词典的键集或键序与 zh 不一致`)
    }

    const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    // 日中同形的短标签：这些不是漏翻，是两种语言本来就写一样（保存 / 使用中 / 引用…）。
    // 新增条目若要和中文完全相同，必须显式加进这里 —— 这道摩擦就是这道门的意义。
    const JA_SAME_AS_ZH = new Set([
      'personas.saveConfirm', 'personas.active', 'session.chipInUse', 'quote.sentItem',
      'quote.dockTitle', 'history.labelSuffix', 'status.unsavedShort', 'button.saving',
      'ov.manage', 'common.listSep'
    ])
    for (const key of keys) {
      const base = placeholders(zh[key])
      for (const name of EXPECTED_DICT_LOCALES.filter((locale) => locale !== 'zh')) {
        const dict = dicts[name]
        const value = dict[key]
        assert.equal(typeof value, 'string', `${name}.${key} 必须是字符串`)
        assert.ok(value.trim().length > 0, `${name}.${key} 不得为空`)
        assert.ok(!/[\n\r\uFEFF]/.test(value), `${name}.${key} 不得含换行或 BOM`)
        assert.deepEqual(placeholders(value), base, `${name}.${key} 的占位符与 zh 不一致（会导致 {n} 原样显示）`)
      }
      // 任何一门语言与中文逐字相同，都说明这条没翻（符号 / 占位符本身另说：
      // 那些 zh 里没有汉字，值相同是正常的）。日语有日中同形的短标签，走白名单。
      for (const name of EXPECTED_DICT_LOCALES.filter((locale) => locale !== 'zh')) {
        if (name === 'ja' && JA_SAME_AS_ZH.has(key)) continue
        assert.notEqual(
          dicts[name][key], zh[key],
          `${name}.${key} 与中文完全相同 —— 多半是漏翻（确实同形请显式处理）`
        )
      }
    }
  })

  // Additive RU persona regressions: exercise the actual loader, locale face and fetch bodies.
  const personaFixture = () => ({
    ok: true,
    personas: {
      '极简主义者': { builtin: true, style: 'efficient', customInstructions: 'CANONICAL' },
      'Мой пресет': { style: 'casual', customInstructions: 'USER TEXT' }
    },
    activeName: '极简主义者',
    builtinI18n: {
      en: { '极简主义者': { displayName: 'Minimalist', description: 'Only the essentials.', customInstructions: 'ENGLISH RULES' } },
      ru: { '极简主义者': { displayName: 'Минималист', description: 'Коротко по делу', customInstructions: 'РУССКИЕ ПРАВИЛА' } },
      ja: { '极简主义者': { displayName: 'ミニマリスト', description: '要点だけ。', customInstructions: '日本語のルール' } }
    }
  })
  const openPersonaCards = async (world) => {
    const closed = await renderSettings(world)
    const trigger = findAll(closed, n => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.personas']))[0]
    assert.ok(trigger, 'persona section trigger')
    await trigger.props.onClick()
    return await renderSettings(world)
  }

  const sessionPersonaTree = async (world) => {
    world.routes['/api/soul/session-scope'] = () => ({ ok: true, sessionId: 'ru-test', override: null, source: 'global', activePersona: null })
    const slot = world.captured.sections.find(s => s.options && s.options.name === 'conversation.view')
    const props = { ...slot.options.inject('ru-test'), useSoulController: selector => selector(world.controller.store.getSnapshot()), t: (k, p) => interpolate(world.dicts.zh[k] || k, p) }
    await world.runtime.settle({ type: slot.component, props })
    for (let i = 0; i < 8; i++) await new Promise(r => drainTick(r))
    return world.runtime.settle({ type: slot.component, props })
  }

  await check('C126 zh 用规范键名、en 用英文名，且互不串语言', async () => {
    // zh：宿主不会下发 zh 表（规范原文就是中文），所以显示规范键名。
    const zhWorld = await boot({}, personaFixture(), { locale: 'zh' })
    const zhTree = await sessionPersonaTree(zhWorld)
    const zhBuiltin = findAll(zhTree, n => n.props && n.props['aria-label'])
      .find(n => n.props['aria-label'] === '极简主义者')
    assert.ok(zhBuiltin, 'zh：aria-label 必须是规范键名')
    assert.equal(zhBuiltin.props.title, '极简主义者')

    // en：0.16.0 起有英文表（规范原文是中文，英文用户不该读到中文名）。
    // 键仍是规范名，只有显示文本变。
    const enWorld = await boot({}, personaFixture(), { locale: 'en' })
    const enTree = await sessionPersonaTree(enWorld)
    const enBuiltin = findAll(enTree, n => n.props && n.props['aria-label'])
      .find(n => n.props['aria-label'] === 'Minimalist')
    assert.ok(enBuiltin, 'en：应显示英文名')
    assert.ok(!textOf(enTree).includes('Минималист'), 'en：俄语名不得泄漏')
    assert.ok(!textOf(enTree).includes('ミニマリスト'), 'en：日语名不得泄漏')
  })

  await check('C127 ru builtin label translates but custom names and source entries do not', async () => {
    const payload = personaFixture()
    const original = JSON.stringify(payload.personas)
    const world = await boot({}, payload, { locale: 'ru' })
    const tree = await openPersonaCards(world)
    assert.ok(textOf(tree).includes('Минималист'))
    assert.ok(textOf(tree).includes('Мой пресет'), 'custom name must remain verbatim')
    assert.equal(JSON.stringify(payload.personas), original, 'presentation must not mutate API entries')
    assert.equal(world.controller.store.getSnapshot().personas['极简主义者'].customInstructions, 'CANONICAL')
  })

  await check('C128 save/use/delete requests carry canonical keys, never translated labels', async () => {
    const world = await boot({}, personaFixture(), { locale: 'ru' })
    for (const operation of ['save', 'use', 'delete']) world.routes[`/api/soul/personas/${operation}`] = () => ({ ...personaFixture(), config: { ...CONFIG }, changed: [] })
    await world.controller.savePersona('极简主义者')
    await world.controller.usePersona('极简主义者')
    await world.controller.deletePersona('极简主义者')
    for (const operation of ['save', 'use', 'delete']) {
      const calls = fetchCalls.filter(c => c.path === `/api/soul/personas/${operation}` && c.method === 'POST')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].body.name, '极简主义者', `${operation}: actual fetch body must preserve the key`)
      assert.ok(!JSON.stringify(calls[0].body).includes('Минималист'))
    }
  })

  await check('C129 locale face ru/en switching updates labels without changing use payload or canonical entry', async () => {
    const fixture = personaFixture()
    delete fixture.personas['Мой пресет']
    fixture.activeName = null
    const world = await boot({}, fixture, { locale: 'ru' })
    let tree = await openPersonaCards(world)
    const label = value => textOf(tree).includes(value)
    assert.ok(label('Минималист'))
    world.captured.setLocale('en')
    tree = await renderSettings(world)
    // 0.16.0 起 en 有自己的一套人设译文；这条仍只验证「切换 locale 会重新解析标签」。
    assert.ok(label('Minimalist'), 'locale face notification must reach uiLocaleStore')
    world.captured.setLocale('ru')
    tree = await renderSettings(world)
    assert.ok(label('Минималист'))
    world.routes['/api/soul/personas/use'] = () => ({ ok: true, config: { ...CONFIG }, changed: [] })
    const button = findAll(tree, n => n.type === 'button' && textOf(n) === world.dicts.zh['personas.use'])[0]
    assert.ok(button, 'real handleUsePersona button')
    await button.props.onClick()
    await renderSettingsSettled(world)
    const call = fetchCalls.find(c => c.path === '/api/soul/personas/use' && c.method === 'POST')
    assert.ok(call, 'handleUsePersona must issue a fetch')
    assert.equal(call.body.name, '极简主义者')
    assert.equal(world.controller.store.getSnapshot().personas['极简主义者'].customInstructions, 'CANONICAL')
  })

  await check('C130 ru overview switchGlobalPersona sends canonical key from translated picker', async () => {
    const world = await boot({}, personaFixture(), { locale: 'ru' })
    world.routes['/api/soul/overview'] = () => ({ ok: true, globalPersona: null, enabled: true, personas: { builtin: [], custom: [] }, workspaces: [], sessions: [] })
    world.routes['/api/soul/personas/use'] = () => ({ ok: true, config: { ...CONFIG }, changed: [] })
    const element = overviewElement(world, world.dicts.zh)
    let tree = await world.runtime.settle(element)
    for (let i = 0; i < 8; i++) await new Promise(r => drainTick(r))
    tree = await world.runtime.settle(element)
    const switcher = findAllByClass(tree, 'soul-ov-switch')[0]
    assert.ok(switcher)
    await switcher.props.onClick()
    tree = await world.runtime.settle(element)
    const target = findAllByClass(tree, 'soul-ov-picker-item').find(n => textOf(n) === 'Минималист')
    assert.ok(target, 'picker should render Russian name')
    await target.props.onClick()
    for (let i = 0; i < 12; i++) await new Promise(r => drainTick(r))
    const call = fetchCalls.find(c => c.path === '/api/soul/personas/use' && c.method === 'POST')
    assert.ok(call)
    assert.equal(call.body.name, '极简主义者')
  })

  await check('C131 人设说明正文跟随「输出语言」，不受界面语言影响（口径与 /soul show 一致）', async () => {
    // 卡面「效果栏」与详情页「自定义指令」显示的是**模型实际会收到的文本**。
    // 之前按 UI locale 取：界面=ru + 输出=zh 时面板显示俄译、提示词却是规范原文，
    // 界面等于在说谎。这条把口径钉死：俄译只在输出语言=ru 时出现。
    const render = async (language) => {
      const world = await boot({}, personaFixture(), { locale: 'ru' })
      const cfg = { ...CONFIG, language }
      // 覆盖 GET/POST 两条分支：只改 store 会被下一次 refresh 按路由返回值覆盖回去。
      world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
        ? { ok: true, config: { ...cfg }, configError: null, deliveryWarning: null }
        : { ok: true, config: { ...cfg }, changed: [] })
      await renderSettings(world)
      world.controller.store.update((s) => { s.language = language })
      return textOf(await openPersonaCards(world))
    }

    const whenZh = await render('zh')
    const whenRu = await render('ru')
    assert.ok(whenRu.includes('РУССКИЕ ПРАВИЛА'), '输出=ru 时说明应显示俄译')
    assert.equal(
      whenZh.includes('РУССКИЕ ПРАВИЛА'),
      false,
      '输出=zh 时不得显示俄译 —— 界面语言不该决定提示词文本'
    )
    assert.ok(whenZh.includes('CANONICAL'), '输出=zh 时应显示规范原文')
  })

  await check('C132 ja UI 显示日语内置名，键与请求体仍是规范名，其他语言不泄漏日语', async () => {
    const payload = personaFixture()
    const original = JSON.stringify(payload.personas)
    const world = await boot({}, payload, { locale: 'ja' })
    world.routes['/api/soul/personas/use'] = () => ({ ...personaFixture(), config: { ...CONFIG }, changed: [] })

    const tree = await openPersonaCards(world)
    assert.ok(textOf(tree).includes('ミニマリスト'), 'ja UI 必须显示日语名')
    assert.ok(textOf(tree).includes('Мой пресет'), '用户预设名必须原样显示')
    assert.equal(JSON.stringify(payload.personas), original, '展示层不得改写 API 条目')
    assert.equal(world.controller.store.getSnapshot().personas['极简主义者'].customInstructions, 'CANONICAL')

    // 请求体仍走规范键。
    await world.controller.usePersona('极简主义者')
    const call = fetchCalls.find(c => c.path === '/api/soul/personas/use' && c.method === 'POST')
    assert.ok(call, 'usePersona 必须发出请求')
    assert.equal(call.body.name, '极简主义者')
    assert.ok(!JSON.stringify(call.body).includes('ミニマリスト'))

    // 反向：en / zh 下不得出现日语名（与 C126 同一口径）。
    for (const locale of ['en', 'zh']) {
      const other = await boot({}, personaFixture(), { locale })
      const otherTree = await sessionPersonaTree(other)
      assert.equal(textOf(otherTree).includes('ミニマリスト'), false, `${locale}: 日语名不得泄漏`)
    }
  })

  await check('C133 日语人设说明跟随「输出语言」，界面语言只决定名称', async () => {
    // 与 C131 同一口径，换成 ja：界面=ja + 输出=zh 时面板必须显示规范原文，
    // 否则界面会谎报模型实际收到的文本。
    const render = async (language) => {
      const world = await boot({}, personaFixture(), { locale: 'ja' })
      const cfg = { ...CONFIG, language }
      world.routes['/api/soul/config'] = (call) => (call.method === 'GET'
        ? { ok: true, config: { ...cfg }, configError: null, deliveryWarning: null }
        : { ok: true, config: { ...cfg }, changed: [] })
      await renderSettings(world)
      world.controller.store.update((s) => { s.language = language })
      return textOf(await openPersonaCards(world))
    }

    const whenJa = await render('ja')
    const whenZh = await render('zh')
    assert.ok(whenJa.includes('日本語のルール'), '输出=ja 时说明应显示日语译文')
    assert.equal(
      whenZh.includes('日本語のルール'),
      false,
      '输出=zh 时不得显示日语译文 —— 界面语言不该决定提示词文本'
    )
    assert.ok(whenZh.includes('CANONICAL'), '输出=zh 时应显示规范原文')
  })

  await check('C135 每份内置词典都真的注册了（否则该语言静默回退英文）', async () => {
    // 这条是 0.16.0 的一次真实事故：es / fr / de / pt 四份词典都写进了文件，
    // 注册却只写了 ru / ja —— 切到西语仍是英文，而且没有任何报错。静态断言只能看到
    // 「表里写了什么」，这条看的是**装配之后真的注册了什么**。
    const world = await boot()
    const registered = Object.keys(world.dicts || {}).sort()
    assert.deepEqual(
      registered,
      [...EXPECTED_DICT_LOCALES].sort(),
      `实际注册的语言：${registered.join('/') || '（无）'} —— 缺的那门会显示英文`
    )
  })

  await check('C136 输出语言行提供一次性「用界面语言」按钮，且卡背注明指令语言', async () => {
    // 界面=es、输出=zh：按钮应出现，标签带界面语言名；点击只提交 language 一个字段。
    const world = await boot({}, personaFixture(), { locale: 'es' })
    let tree = await renderSettings(world)
    // 输出语言在「交互与界面」分组里，默认折叠 —— 先展开再找。
    const groupBtn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.tool']))[0]
    assert.ok(groupBtn, '前置条件：应存在「交互与界面」分组')
    await groupBtn.props.onClick()
    tree = await renderSettingsSettled(world)
    const button = findAll(tree, (n) => n.type === 'button' && textOf(n).includes('改用界面语言'))[0]
    assert.ok(button, '输出语言行应有「用界面语言」按钮')
    assert.ok(textOf(button).includes('Español'), '按钮标签应带界面语言名')
    assert.ok(String(button.props.title || '').includes('只改这一次'), 'title 应说明这是一次性操作')

    await button.props.onClick()
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const calls = fetchCalls.filter((c) => c.path === '/api/soul/config' && c.method === 'POST')
    assert.equal(calls.length, 1, '点击应只发一次保存请求')
    assert.deepEqual(calls[0].body, { language: 'es' }, '只提交 language，不夹带其它字段')

    // 界面语言与输出语言一致时按钮不出现（没有可切的东西）。
    const same = await boot({}, personaFixture(), { locale: 'zh' })
    let sameTree = await renderSettings(same)
    const sameGroupBtn = findAll(sameTree, (n) => n.type === 'button' && textOf(n).includes(same.dicts.zh['group.tool']))[0]
    await sameGroupBtn.props.onClick()
    sameTree = await renderSettingsSettled(same)
    assert.equal(
      findAll(sameTree, (n) => n.type === 'button' && textOf(n).includes('改用界面语言')).length,
      0,
      '界面语言 = 输出语言时不应出现该按钮'
    )

    // 卡背说明：只在「内置卡 + 界面语言 ≠ 输出语言」时出现（自建卡的正文是用户自己的话，
    // 与语言无关，标注反而误导）。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    assert.ok(
      source.includes("builtin && uiLocale !== language && e('div', { className: 'soul-persona-back-note' }"),
      '卡背说明必须带「内置 + 语言不一致」两个前提'
    )
  })

  await check('C137 侧栏运行标记：形状可选 + wash + 加粗 + 流光边框', async () => {
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

    // ① 宿主的状态指示器：藏起来，但不拆 DOM、不用 display:none。
    //
    // 选择器**不得带标签名**：0.2.x 那个指示器是 `<svg>`（StateDot 直接画环），
    // 0.3.0-rc.1 换成了 `<span data-state="ongoing">` + 两层 span 的 CSS 旋转
    // （primitives 的 OngoingLoader）。写死 `svg[data-state]` 会在 0.3.0 上一条都不命中：
    // 宿主的转圈照旧显示，和我们的标记并排出现两个指示器。
    const svgRule = source.match(
      /'\[data-soul-run="on"\] \[data-row-key\^="session:"\] \[data-state="ongoing"\],\[data-soul-run-row="on"\] \[data-state="ongoing"\]\{([^}]*)\}'/
    )
    assert.ok(svgRule, '缺少宿主状态指示器的隐藏规则')
    // 只看规则本身（注释里允许出现 `svg[data-state]` 这种叙述）
    const cssRules = (source.match(/const css = \[([\s\S]*?)\]\.join/)?.[1] ?? '').replace(/\/\/[^\n]*/g, '')
    assert.equal(
      /svg\[data-state/.test(cssRules),
      false,
      '选择器不得绑定标签名 —— 0.3.0 的指示器是 span，不是 svg'
    )
    assert.match(svgRule[1], /width:16px/, '隐藏前先固定 16px 占位')
    assert.match(svgRule[1], /visibility:hidden/, '用 visibility 隐藏（display:none 会让行内布局跳动）')
    assert.equal(/display:none/.test(svgRule[1]), false, '不得用 display:none 隐藏宿主环')

    // ② 极淡 wash + 只加粗标题
    const wash = source.match(
      /'\[data-soul-run="on"\] \[data-row-key\^="session:"\]:has\(\[data-state="ongoing"\]\),\[data-soul-run-row="on"\]:has\(\[data-state="ongoing"\]\)\{([^}]*)\}'/
    )
    assert.ok(wash, '缺少运行中会话行的底色 wash')
    assert.match(wash[1], /background-image:linear-gradient/, 'wash 用 background-image 叠，避免盖掉 hover 背景')
    assert.match(wash[1], /7%,transparent/, 'wash 应很淡（7%）')
    assert.ok(
      source.includes('>span:nth-child(2),[data-soul-run-row="on"]:has([data-state="ongoing"])>span:nth-child(2){font-weight:600}'),
      '应只给标题加粗'
    )

    // ③ 行首标记：伪元素 + mask（形状与动画都从变量来）
    const mark = source.match(/\[data-soul-run-row="on"\]:has\(\[data-state="ongoing"\]\)::before\{([^}]*)\}/)
    assert.ok(mark, '缺少行首标记伪元素')
    for (const [pattern, why] of [
      [/position:absolute/, '标记必须绝对定位（行是 flex，否则会占位）'],
      [/inset-inline-start:calc\(8px \+ var\(--dsh-workspace-indent,0px\)\)/, '标记要对齐宿主的工作区缩进'],
      [/inset-block-start:0;inset-block-end:0/, '垂直居中用 inset-block:0（50% + 负 margin 会有亚像素偏移）'],
      [/margin-block:auto/, '垂直居中要靠 margin-block:auto 而不是写死 top'],
      [/background-color:var\(--soul-trail-color,#679EFE\)/, '标记颜色应跟随光轨'],
      [/mask-image:var\(--soul-run-mask\)/, '形状必须由变量提供（换形状 = 换变量）'],
      [/animation:var\(--soul-run-mark-anim\)/, '动画也必须由变量提供'],
      [/pointer-events:none/, '标记不能挡住行的点击']
    ]) assert.match(mark[1], pattern, why)

    // ④ 四种形状：默认 arc 定义在 :root，其余按属性覆盖
    for (const shape of ['ring', 'arc', 'spark', 'dot']) {
      assert.ok(source.includes(`'runShape.${shape}'`), `缺少 ${shape} 的选项文案`)
      if (shape !== 'arc') {
        assert.ok(
          source.includes(`:root[data-soul-run-shape="${shape}"]`),
          `缺少 ${shape} 的形状定义`
        )
      }
    }
    const masks = source.match(/--soul-run-mask:url\("data:image\/svg\+xml,[^"]+"\)/g) || []
    assert.equal(masks.length, 4, `形状 mask 应有 4 个，实际 ${masks.length}`)
    for (const m of masks) {
      assert.match(m, /%23fff/, 'mask 形状必须是白色（luminance mask 里黑色=透明）')
    }
    for (const frame of ['soul-run-mark-spin', 'soul-run-mark-pulse', 'soul-run-mark-spark', 'soul-run-mark-dot']) {
      assert.ok(source.includes(`@keyframes ${frame}`), `缺少 ${frame} 关键帧`)
    }

    // ⑤ 边框改用 ::after —— ::before 已经给了标记，两条撞在一起会互相覆盖
    assert.ok(
      /\[data-soul-run-row="on"\]:has\(\[data-state="ongoing"\]\)::after\{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px/.test(source),
      '流光边框应画在 ::after 上（::before 已用于标记）'
    )
    assert.equal(
      /::before\{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px/.test(source),
      false,
      '边框不得再占用 ::before'
    )
    assert.ok(source.includes('@keyframes soul-run-orbit'), '缺少流光关键帧')
    assert.ok(source.includes('@property --soul-run-angle'), '角度必须注册 @property 才能旋转')

    // ⑥ reduced-motion：标记停、边框改成静态描边
    const reduce = source.split('\n').find(
      (line) => line.includes('prefers-reduced-motion') && line.includes('data-soul-run-row="on"')
    )
    assert.ok(reduce, '缺少 reduced-motion 分支')
    assert.match(reduce, /animation:none/, 'reduced-motion 下应停掉动画')
    assert.match(reduce, /background-color:color-mix/, '边框应改成静态描边而不是消失')

    // ⑦ 反向：星 / 左侧光带 / 彗星 / 环呼吸都已撤除，不得回流
    assert.equal(
      /soul-run-spark|soul-session-run-scan|soul-session-run-breathe/.test(source),
      false,
      '不得回流到星 / 光带 / 彗星 / 呼吸'
    )
    assert.equal(
      /\[data-row-key\^="session:"\]:has\(\[data-state="ongoing"\]\)\{[^}]*box-shadow:inset 2px 0/.test(source),
      false,
      '不得再给会话行加左侧光带'
    )

    // ⑧ 颜色与形状必须投射到 :root（侧栏不在 React 树里，只能走属性）
    assert.ok(source.includes("'dsh-soul: sidebar trail color'"), '缺少把配置投射到 :root 的 effect')
    assert.ok(/setProperty\('--soul-trail-color', color\)/.test(source), '应写入 --soul-trail-color')
    assert.match(
      source,
      /root\.dataset\.soulRunShape = RUN_SHAPE_VALUES\.includes\(snapshot\.runIndicatorShape\)/,
      '形状应投射到 data-soul-run-shape'
    )
  })

  await check('C138 「侧栏运行指示」开关：默认开启，点击只提交该字段', async () => {
    // 用户实测「点了没反应」。这条把前端这一段钉住：控件存在、默认开、
    // 点击只发一次 POST 且只带 runIndicatorEnabled —— 剩下的只能是服务端未重启。
    const world = await boot()
    let tree = await renderSettings(world)
    const groupBtn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.tool']))[0]
    assert.ok(groupBtn, '前置条件：应存在「交互与界面」分组')
    await groupBtn.props.onClick()
    tree = await renderSettingsSettled(world)

    // 宿主 Switch 分支不接收 id，按 label 找（两种分支都覆盖）。
    const label = world.dicts.zh['field.runIndicator']
    const box = findAll(
      tree,
      (n) => n.props && (n.props.id === 'soul-runIndicatorEnabled' || n.props.label === label)
    )[0]
    assert.ok(box, '设置页应有「侧栏运行指示」开关')
    assert.equal(box.props.checked, true, '默认应为开启')
    assert.equal(typeof box.props.onChange, 'function', '开关必须可交互')

    await box.props.onChange({ target: { checked: false } })
    for (let i = 0; i < 8; i++) await new Promise((r) => drainTick(r))
    const posts = fetchCalls.filter((c) => c.path === '/api/soul/config' && c.method === 'POST')
    assert.equal(posts.length, 1, '点击应只发一次保存请求')
    assert.deepEqual(posts[0].body, { runIndicatorEnabled: false }, '只提交 runIndicatorEnabled')
  })

  await check('C139 开关对比预览：两栏真实渲染，光效不复制一份', async () => {
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

    // 静态：开的一侧靠容器属性触发真实规则，关的一侧不设属性。
    assert.match(
      source,
      /'data-soul-run': on \? 'on' : 'off'/,
      '两栏必须显式写 off / on —— 用 undefined 会让读代码的人以为它随状态变化'
    )
    // 反向：对比图是**示意**，不得读开关或配置。任何一处引用都会让它变成「跟着开关动」，
    // 而用户要的是固定对照（「那个对比图就是死的，不能控制」）。
    const previewFn = source.slice(
      source.indexOf('function SoulRunPreview'),
      source.indexOf('// 输入框光轨运行时：注册在 conversation.input.overlay')
    )
    assert.ok(previewFn.includes('runPreview.hint'), '应有「不随开关变化」的说明行')
    for (const banned of ['runIndicatorEnabled', 'trailEnabled', 'getSnapshot', 'useSoulStore']) {
      assert.equal(previewFn.includes(banned), false, `对比图不得引用 ${banned}（它是固定示意）`)
    }
    // 两栏都必须带行键与 ongoing 环，否则那四条规则根本不会命中，预览就成了假图。
    // 预览行必须用**自身**锚点 [data-soul-run-row]，不能用 data-row-key ——
    // 后者在开关打开时会被 html 上的 [data-soul-run="on"] 连带命中，导致「关闭」那一栏也亮。
    assert.match(source, /'data-soul-run-row': on \? 'on' : 'off'/, '对比行应带自身锚点 data-soul-run-row')
    assert.equal(
      previewFn.includes("'data-row-key'"),
      false,
      '对比图不得伪造 data-row-key（会被页面级开关连带命中）'
    )
    // 四条规则都要有 [data-soul-run-row="on"] 分支，否则对比图的「开启」栏不会生效。
    const rowBranches = source.match(/\[data-soul-run-row="on"\]/g) || []
    assert.ok(rowBranches.length >= 5, `规则缺少自身锚点分支（只找到 ${rowBranches.length} 处）`)
    assert.match(source, /'data-state': 'ongoing'/, '对比行必须带 data-state=ongoing 的锚点')

    // 反向：预览骨架不得自带光效。一旦把 conic-gradient / animation / 光晕写进
    // .soul-run-preview-row，预览就会与线上漂移 —— 那正是这条断言存在的理由。
    const skeleton = source.match(/'\.soul-run-preview-row\{([^}]*)\}'/)
    assert.ok(skeleton, '缺少对比行骨架样式')
    for (const pattern of [/conic-gradient/, /animation:/, /drop-shadow/, /box-shadow/]) {
      assert.equal(pattern.test(skeleton[1]), false, `对比行骨架不得自带光效：${pattern}`)
    }

    // 颜色 / 速度必须取传入值，不能读 :root 上的全局变量 —— 全局那份要等落盘
    // （trailColor 还有 600ms 防抖）才更新，照它画会慢半拍。
    // 限定在对比图自己的函数体内：SoulTrailPreview 里也有同样的写法，
    // 拿全源码匹配会被它顶住，变异就测不出来（实测踩过）。
    assert.match(
      previewFn,
      /'--soul-trail-color': safeTrailColor\(props\.color\)/,
      '对比图颜色应取传入值（读全局变量会慢半拍）'
    )
    assert.match(
      previewFn,
      /'--soul-run-duration': TRAIL_DURATIONS\[props\.speed\]/,
      '对比图速度应取传入档位'
    )
    assert.match(
      source,
      /e\(SoulRunPreview, \{\s*t,[\s\S]{0,220}color: localTrailColor,[\s\S]{0,120}speed: trailSpeed/,
      '调用点应传本地色与当前档位（与输入框示例同源）'
    )

    // 环必须转，且周期与宿主 StateDot 一致（1.5s）——真实侧栏靠宿主类名在转，
    // 对比图里的假环不补这段就会僵着，看起来「不像正常的」。
    const ring = source.match(/'\.soul-run-preview-ring\{([^}]*)\}'/)
    assert.ok(ring, '缺少对比图环样式')
    assert.match(ring[1], /animation:soul-run-preview-spin 1\.5s linear infinite/, '环应以 1.5s 匀速自转（与宿主同周期）')
    assert.equal(/dasharray/.test(ring[1]), false, '弧长呼吸属于 arc 层，不该写在整体上')
    assert.ok(source.includes("'.soul-run-preview-track{opacity:.25}'"), '应有 25% 的整圈轨道（宿主同款）')
    assert.match(
      source,
      /'\.soul-run-preview-arc\{stroke-dasharray:12 150;animation:soul-run-preview-dash 1\.5s ease-in-out infinite\}'/,
      '弧层应与宿主同款 dasharray 与呼吸'
    )
    const reduceLine = source.split('\n').find((line) => line.includes('prefers-reduced-motion') && line.includes('soul-run-preview'))
    assert.ok(reduceLine, '缺少对比图环的 reduced-motion 分支')

    // 外观块：任一位置开启就必须可调 —— 只看 trailEnabled 会让「只开侧栏」时失去调色入口。
    assert.ok(
      source.includes('(trailEnabled || runIndicatorEnabled) && e(\'div\', { className: \'soul-trail-appearance\' }'),
      '共用外观的显示条件必须是「任一位置开启」'
    )

    // 运行时：渲染出来确实是两栏，且只有一栏带开关属性。
    const world = await boot()
    let tree = await renderSettings(world)
    const groupBtn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.tool']))[0]
    await groupBtn.props.onClick()
    tree = await renderSettingsSettled(world)

    const frames = findAll(tree, (n) => n.props && n.props.className === 'soul-run-preview-frame')
    assert.equal(frames.length, 2, '对比预览应有「关 / 开」两栏')
    const withOn = frames.filter((f) => f.props['data-soul-run'] === 'on')
    assert.equal(withOn.length, 1, '恰好一栏带 data-soul-run="on"')
    // 两栏都在设置页里渲染出来（不是只在开关打开时才挂载）。
    assert.ok(textOf(tree).includes(world.dicts.zh['trail.appearance']), '应有「光轨外观」小标题')
  })

  await check('C140 只开侧栏时共用外观仍可调（关掉输入框光轨不藏掉调色入口）', async () => {
    const world = await boot({ config: { ...CONFIG, trailEnabled: false, runIndicatorEnabled: true } }, personaFixture())
    let tree = await renderSettings(world)
    const groupBtn = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(world.dicts.zh['group.tool']))[0]
    assert.ok(groupBtn, '前置条件：应存在「交互与界面」分组')
    await groupBtn.props.onClick()
    tree = await renderSettingsSettled(world)

    // 外观默认收起（只占一行），先展开再找控件。
    const toggle = findAll(tree, (n) => n.props && n.props.className === 'soul-trail-appearance-toggle')[0]
    assert.ok(toggle, '应有可展开的「光轨外观」一行')
    assert.equal(toggle.props['aria-expanded'], 'false', '外观默认应收起，只占一行')
    // 收起时仍要能读到当前值：色点 + 速度 · 粗细。
    assert.ok(textOf(toggle).includes(world.dicts.zh['trail.appearance']), '折叠行应显示标题')
    assert.ok(
      textOf(toggle).includes(world.dicts.zh['trail.speed.slow']) &&
        textOf(toggle).includes(world.dicts.zh['trail.width.thin']),
      '折叠行应显示当前速度与粗细（收起时也要读得到结论）'
    )

    await toggle.props.onClick()
    tree = await renderSettingsSettled(world)
    assert.ok(
      findAll(tree, (n) => n.props && n.props.id === 'soul-trailColor')[0],
      '只开侧栏时，展开后仍应能调颜色 —— 侧栏的流光用的就是这份配置'
    )
    assert.equal(
      findAll(tree, (n) => n.props && n.props.className === 'soul-trail-preview').length,
      0,
      '关掉输入框光轨后，它自己的示例不该还挂着'
    )
  })

  await check('C141 保存成功但字段没回显时，必须提示「服务端未接受」', async () => {
    // 真实场景：浏览器刷新换上了新客户端，`dsh web` 进程没重启还是旧代码 ——
    // 旧服务端不认识新字段，静默丢弃并 200 返回旧配置，界面看起来「点了没反应」。
    // 默认桩的 POST 回显固定 CONFIG（不含该字段），正好模拟这个状态。
    const world = await boot()
    let tree = await openAccordion(world, 'soul-tools')
    const select = soulSelect(tree, 'soul-runIndicatorShape')
    assert.ok(select, '形状下拉应存在（前置条件）')
    await select.choose('spark')
    tree = await renderSettingsSettled(world)
    const notice = noticeOf(tree)
    assert.ok(
      String(notice.text).includes(world.dicts.zh['toast.fieldIgnored']),
      `应提示「服务端未接受这一项」，实际：${JSON.stringify(notice.text)}`
    )
  })

  await check('C142 存为预设：可选插画，且只接受 PNG / JPEG / WebP', async () => {
    const world = await boot()
    const tree0 = await openAccordion(world, 'soul-traits')
    await findAll(tree0, (n) => textOf(n) === world.dicts.zh['personas.saveAs'])[0].props.onClick()
    const tree = await renderSettings(world)

    const file = findAll(tree, (n) => n.type === 'input' && n.props && n.props.type === 'file')[0]
    assert.ok(file, '弹层里应有选择插画的 file input')
    assert.equal(file.props.accept, 'image/png,image/jpeg,image/webp', 'accept 必须精确到三种位图')
    assert.equal(/svg/i.test(String(file.props.accept)), false, '不得接受 SVG（可内嵌脚本与外部引用）')
    assert.ok(textOf(tree).includes(world.dicts.zh['personas.artHint']), '应有格式与大小说明')
    // 初始没有选图 ⇒ 不出现「移除」
    assert.equal(
      findAll(tree, (n) => textOf(n) === world.dicts.zh['personas.artRemove']).length,
      0,
      '未选图时不应出现「移除」'
    )


    // 取图必须能按版本重新拉：blob 缓存按 URL 存，URL 不变就永远是旧图。
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

    // 超限 / 格式不在白名单时先尝试自动压缩（缩到长边 1024 并转 WebP），
    // 而不是把「超过 1.5 MB」丢回给用户 —— 那张图大概率就是一张普通照片。
    assert.match(source, /const shrinkArtFile = async \(file\) =>/, '缺少自动压缩')
    assert.match(source, /canvas\.toDataURL\('image\/webp', 0\.86\)/, '压缩应输出 WebP')
    assert.match(source, /const overLimit = file\.size > 1\.5 \* 1024 \* 1024/, '应有大小判定')
    // 错误必须挂在弹层里：页面底部的提示会被弹层盖住，用户看到的就是「点了没反应」。
    assert.match(
      source,
      /artError \? e\('div', \{ className: 'soul-field-warn' \}, artError\) : null/,
      '插画错误必须显示在弹层内'
    )
    assert.match(
      source,
      /function personaArtSrc\(name, version\)/,
      'personaArtSrc 必须接受版本参数（否则换图后卡片还是旧图）'
    )
    assert.match(source, /\?v=\$\{version\}/, '版本要进 URL，才能换掉缓存键')
    assert.match(
      source,
      /async uploadPersonaArt\(name, dataUrl\)[\s\S]{0,200}postJSON\('\/api\/soul\/persona-art'/,
      '上传应走 /api/soul/persona-art'
    )
    assert.match(
      source,
      /async removePersonaArt\(name\)[\s\S]{0,260}method: 'DELETE'/,
      '移除应走 DELETE'
    )
    // 关闭弹层必须清掉选中的图，否则下次打开会带着上一次的选择
    assert.match(source, /setShowSavePersona\(false\); setPersonaName\(''\); setPersonaArt\(null\)/)

    // 已保存的预设也要能换图 / 移除：入口是**插画上的 hover 遮罩**，
    // 且只挂在当前的自建卡上（露边卡只露出窄条，误触代价高）。
    assert.match(source, /const pickArtFor = \(name\) => \{/, '缺少给已保存预设换图的入口')
    assert.match(source, /const clearArtFor = async \(name\) => \{/, '缺少移除已上传插画的入口')
    assert.match(
      source,
      /current && !builtin && e\('div', \{ className: 'soul-persona-art-hover' \}/,
      '遮罩必须同时受「当前卡」与「自建卡」两个条件约束'
    )
    assert.equal(
      (source.match(/soul-persona-art-hover-btn/g) || []).length >= 4,
      true,
      '遮罩里应有换图与移除两个按钮（结构 + 样式各出现一次以上）'
    )
    // 卡背不再放插画按钮：那里的语境是「查看 / 删除预设」，四个按钮挤在一起
    // 既难看，也让「换图」和「移除」这两个同族动作离得太远。
    assert.equal(
      /soul-persona-back-mini/.test(source),
      false,
      '卡背不应再有插画按钮（已移到插画遮罩上）'
    )
  })

  await check('C143 生图提示词：尺寸 / 格式 / 风格 / 指令摘要，可一键复制', async () => {
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    assert.match(source, /function buildArtPromptText\(input\)/, '缺少提示词组装函数')
    assert.match(source, /1024 x 1024 px/, '提示词必须写清尺寸')
    assert.match(source, /PNG, JPEG or WebP, under 1\.5 MB/, '提示词必须写清格式与大小上限')
    assert.match(source, /ART_STYLE_HINTS\[input && input\.style\]/, '风格要映射成视觉描述，不是直接塞枚举名')

    // 画风必须锁定成内置插画那一套（3D 拟人蓝鲸），否则用户生成的图摆在卡列里
    // 和内置卡不是同一个系列。风格枚举只负责「这只鲸鱼的气质」。
    assert.match(source, /anthropomorphic blue whale/, '提示词必须锁定 3D 拟人蓝鲸画风')
    assert.match(source, /DeepSeek whale mascot/, '应点明与内置插画同一视觉家族')
    assert.match(source, /glossy[\s\S]{0,40}clay-like material/, '应写明材质（内置图是光泽黏土感的 3D 渲染）')
    assert.equal(
      /refined and editorial/.test(source),
      false,
      '风格枚举不应再描述画风（画风已固定，混进去会让系列感散掉）'
    )
    assert.match(
      source,
      /slice\(0, 240\)/,
      '自定义指令必须截断 —— 生图模型读不完两千字，而且真正影响画面的是前几句'
    )
    assert.match(source, /navigator\.clipboard\.writeText\(text\)/, '应写入剪贴板')
    assert.match(source, /personas\.artPromptCopy/, '弹层里应有复制入口')

    const world = await boot()
    const tree0 = await openAccordion(world, 'soul-traits')
    await findAll(tree0, (n) => textOf(n) === world.dicts.zh['personas.saveAs'])[0].props.onClick()
    const tree = await renderSettings(world)
    assert.ok(
      findAll(tree, (n) => textOf(n) === world.dicts.zh['personas.artPromptCopy']).length >= 1,
      '「存为预设」弹层里必须能看到复制入口'
    )

    // 复制成功必须在**按钮自己**上反馈：弹层盖住了页面底部的 notice 行，
    // 走 notice 的话用户根本看不见（这是第一版的实际问题）。
    assert.match(source, /setArtPromptCopied\(true\)/, '复制成功后要在按钮上给反馈')
    assert.match(
      source,
      /artPromptCopied \? t\('personas\.artPromptDone'\) : t\('personas\.artPromptCopy'\)/,
      '按钮文案应随复制状态切换'
    )
    // 「将保存 / 不含」收进问号：弹层原来被这两段说明撑得很长
    assert.match(source, /className: 'soul-help-dot'/, '弹层标题应带一个问号提示')
    // 原来这两段是两行正文（`e('div', null, t('personas.saveCovers'))` + …Excludes）。
    // `soul-modal-note-excl` 这个类还用在别的弹层上，所以只钉这一段结构。
    assert.equal(
      /e\('div', null, t\('personas\.saveCovers'\)\)/.test(source),
      false,
      '「将保存 / 不含」不应再各占一行（已收进问号）'
    )
    // 卡牌遮罩也要有提示词入口（没上传过图的人同样能用）
    assert.match(source, /void copyArtPromptFor\(name\)/, '插画遮罩里应有复制提示词的入口')

    // 复制必须有兜底：局域网 IP 访问时不是安全上下文，`navigator.clipboard` 直接不存在
    //（用户实际遇到的就是这个）。execCommand 是第二层，摊开原文是第三层。
    assert.match(source, /document\.execCommand\('copy'\)/, '应有 execCommand 兜底')
    assert.match(source, /setArtPromptFull\(text\)/, '自动复制失败时应把原文摊出来，而不是只报错')
    assert.match(source, /className: 'soul-prompt-text'/, '兜底弹层应有可全选的 textarea')
    assert.match(source, /readOnly: true/, '兜底 textarea 应只读（避免用户改坏提示词）')
  })

  await check('C144 设置导航图标：首帧替换，不留「先齿轮、后换图」的闪烁', async () => {
    const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    // 原来只有一个 setTimeout(sync, 500)：面板 50ms 内就渲染完了，用户先看到宿主
    // 那个设置齿轮，半秒后才被换成插件图标 —— 就是那一闪。
    // 注释里会提到那个旧值，所以只钉赋值形式。
    assert.equal(/let timer = setTimeout\(sync, 500\)/.test(source), false, '不应再有 500ms 的首同步')
    assert.match(source, /sync\(\)\n\s*let timer = setTimeout\(sync, \d+\)/, '首同步必须立刻执行，只留短兜底')
    // 面板刚挂载 / React 重建按钮时，标记会被冲掉 —— 必须绕过防抖当场重画。
    assert.match(
      source,
      /!document\.querySelector\(`\[\$\{SOUL_NAV_MARKER\}\]`\) &&\s*document\.querySelector\('\[role="dialog"\] nav button'\)/,
      '面板首帧应绕过防抖立即重画'
    )
  })

  await check('C145 预设包迁移：入口收在高级选项里、按钮用宿主 ui.Button，导入导出与提示交互正确', async () => {
    const zh = (await boot()).dicts.zh
    const world = await boot()
    const boxOf = (t) => findAll(t, (n) => n.props && n.props['data-soul-transfer'] === 'true')[0]
    let tree = await renderSettings(world)
    assert.equal(boxOf(tree), undefined, '首屏（高级选项收起）不得出现导入导出区块')

    // 打开「人设预设」也不应出现；它只属于「高级选项」。
    tree = await openAccordion(world, 'soul-personas')
    assert.equal(boxOf(tree), undefined, '「人设预设」分组内不得再挂导入导出')

    // 打开「高级选项」一次即可看到控件（不再套第二层子折叠）。
    tree = await openAccordion(world, 'soul-advanced')
    const advancedBody = findAll(tree, (n) => n.props && n.props.id === 'soul-advanced-body')[0]
    assert.ok(advancedBody && boxOf(advancedBody), '导入导出应位于「高级选项」折叠体内')
    let box = boxOf(tree)
    assert.ok(box, '展开高级选项后应能读到导入导出区块')
    assert.equal(findAll(box, (n) => n.type === 'input' && n.props && n.props.type === 'file').length, 1, '文件选择框在高级选项展开时就绪')

    const buttonIn = (root, label) => findAll(root, (n) => n.type === 'ui-button' && textOf(n) === label)[0]
    const exportBtn = buttonIn(box, zh['transfer.export'])
    const importBtn = buttonIn(box, zh['transfer.import'])
    assert.ok(exportBtn && importBtn, '两个按钮都用宿主 ui.Button（而非自绘 button）')
    for (const btn of [exportBtn, importBtn]) {
      assert.equal(btn.props.variant, 'outline')
      assert.equal(btn.props.size, undefined, '按钮不传 size，用宿主默认 md（36px），与同区按钮同高')
      assert.equal(btn.props.className, undefined, '普通动作按钮不带自定义皮肤类')
    }

    // 重置默认与其确认弹窗的确认钮：危险级别按钮（宿主 Button variant="outline" + 危险描边类）。
    const resetBtn = buttonIn(advancedBody, zh['button.reset'])
    assert.ok(resetBtn, '高级选项里应有「重置默认」按钮')
    assert.equal(resetBtn.props.variant, 'outline')
    assert.equal(resetBtn.props.size, undefined, '「重置默认」与普通按钮同为默认 md 尺寸')
    assert.ok(String(resetBtn.props.className || '').includes('soul-button-danger'), '「重置默认」应带危险按钮样式类')
    resetBtn.props.onClick()
    let afterResetClick = await renderSettingsSettled(world)
    const resetConfirmBtn = buttonIn(afterResetClick, zh['reset.confirmButton'])
    assert.ok(resetConfirmBtn, '点击「重置默认」应弹出确认弹层')
    assert.ok(String(resetConfirmBtn.props.className || '').includes('soul-button-danger'), '确认弹层里的「确认重置」也应是危险级别按钮')
    assert.notEqual(resetConfirmBtn.props.variant, 'primary', '破坏性确认不得再用主色实心按钮')
    const clientSource = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')
    assert.match(clientSource, /\.soul-button-danger:not\(:disabled\)\{[^}]*--dsh-button-outline-color:var\(--dsw-alias-state-error-primary\)[^}]*color:var\(--dsw-alias-state-error-primary\)/, '危险描边色应改 --dsh-button-outline-color（宿主 outline 用 box-shadow 画描边）')
    assert.match(clientSource, /\.soul-button-danger:hover:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover-danger\)\}/, '危险按钮 hover 应用宿主浅红底 token')
    assert.match(clientSource, /if \(tag\.textContent !== css\) tag\.textContent = css/, '已存在的插件 <style> 标签必须同步新 CSS，不能在热重载时沿用旧样式')

    // —— 导出：GET 纯包，提示导出条数（不是读 HTTP 信封）——
    world.routes['/api/soul/export'] = () => ({
      version: 1,
      exportedAt: '2026-12-28T00:00:00.000Z',
      personas: { 迁移A: { style: 'efficient' }, 迁移B: { style: 'casual' } }
    })
    fetchCalls.length = 0
    buttonIn(box, zh['transfer.export']).props.onClick()
    tree = await renderSettingsSettled(world)
    box = boxOf(tree)
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/export' && c.method === 'GET'), '导出应发 GET /api/soul/export')
    const green = findAll(box, (n) => n.props && n.props.className === 'soul-saved-notice')
    assert.equal(green.length, 1, '导出成功应就地显示绿字提示')
    assert.equal(green[0].type, 'p', '提示用与设置页一致的 <p class="soul-saved-notice">')
    assert.equal(textOf(green[0]), zh['transfer.exported'].replace('{count}', '2'))

    // —— 导入：POST 裸预设包，回报 added/skipped（含 unchanged），并回填预设库 ——
    const pack = { version: 1, personas: { 迁移A: { style: 'efficient' } } }
    world.routes['/api/soul/import'] = () => ({
      ok: true,
      added: ['迁移A'],
      conflicts: ['同名预设'],
      unchanged: ['已有预设'],
      personas: { 极简主义者: { style: 'efficient' }, 迁移A: { style: 'efficient' } },
      activeName: null
    })
    const fileInput = findAll(box, (n) => n.type === 'input' && n.props && n.props.type === 'file')
    assert.equal(fileInput.length, 1, '导入应有专属 file input')
    const evTarget = { files: [{ text: async () => JSON.stringify(pack) }], value: 'chosen.json' }
    fileInput[0].props.onChange({ target: evTarget })
    assert.equal(evTarget.value, '', '选择后立即清空 input 值，便于重选同一文件')
    tree = await renderSettingsSettled(world)
    box = boxOf(tree)
    const importCall = fetchCalls.find((c) => c.path === '/api/soul/import')
    assert.ok(importCall && importCall.method === 'POST', '导入应 POST 到 /api/soul/import')
    assert.deepEqual(importCall.body, pack, 'POST 体就是预设包本身，不额外套壳')
    const importedText = findAll(box, (n) => n.props && n.props.className === 'soul-saved-notice')[0]
    assert.equal(textOf(importedText), zh['transfer.imported'].replace('{added}', '1').replace('{skipped}', '2'))
    const storeState = world.section.options.inject().hooks.soulController.getSnapshot()
    assert.equal(storeState.personas['迁移A'] && storeState.personas['迁移A'].style, 'efficient', '导入后预设库应回填进 store')

    // —— 失败：服务端拒绝（或坏 JSON）时红字就地显示，且不留下成功绿字 ——
    world.routes['/api/soul/import'] = () => false
    findAll(box, (n) => n.type === 'input' && n.props && n.props.type === 'file')[0]
      .props.onChange({ target: { files: [{ text: async () => JSON.stringify(pack) }], value: 'x' } })
    tree = await renderSettingsSettled(world)
    box = boxOf(tree)
    const red = findAll(box, (n) => n.props && n.props.className === 'soul-error-notice')
    assert.equal(red.length, 1, '导入失败应就地显示红字')
    assert.equal(red[0].props.role, 'alert')
    assert.ok(textOf(red[0]).startsWith(zh['transfer.failed'].split('{reason}')[0]), `红字文案：${textOf(red[0])}`)
    assert.equal(findAll(box, (n) => n.props && n.props.className === 'soul-saved-notice').length, 0, '失败必须压过旧的成功绿字')
  })

  await check('C146 总览会话行按字段级来源点名覆盖层（工作区 / 目录 / 本会话）', async () => {
    const world = await boot({}, personaFixture(), { locale: 'zh' })
    world.routes['/api/soul/overview'] = () => ({
      ok: true,
      globalPersona: null,
      enabled: true,
      personas: { builtin: [], custom: [] },
      workspaces: [{ workspaceId: 'ws-1', path: 'D:\\proj', persona: null, sessionCount: 1, lastActiveAt: Date.now() }],
      sessions: [{
        id: 'sess-1', cwd: 'D:\\proj', workspaceId: 'ws-1', persona: '极简主义者',
        hasOverride: true, blank: false, title: '示例会话',
        provenance: { style: 'workspace', warmth: 'session', enthusiasm: 'global' }
      }]
    })
    const element = overviewElement(world, world.dicts.zh)
    let tree = await world.runtime.settle(element)
    for (let i = 0; i < 8; i++) await new Promise(r => drainTick(r))
    tree = await world.runtime.settle(element)
    assert.ok(findAllByClass(tree, 'soul-ov-ws').length > 0, '应列出工作区')
    const chips = findAllByClass(tree, 'soul-ov-source-chip').map(textOf)
    assert.deepEqual(chips,
      ['回复风格和语调 ← 工作区覆盖', '亲切程度 ← 本会话覆盖'],
      `只列非全局字段，字段名复用变更记录标签；实际 ${JSON.stringify(chips)}`)
    assert.equal(findAllByClass(tree, 'soul-ov-session-sources').length, 1)
  })

  await check('C148 待确认提议：输入框上方显示原值→新值，允许/拒绝走可点入口', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const proposal = {
      patch: { style: 'humorous' },
      before: { style: 'professional' },
      proposedAt: '2026-12-30T00:00:00.000Z'
    }
    world.routes['/api/soul/proposal'] = () => ({ ok: true, proposal })
    world.routes['/api/soul/proposal/confirm'] = () => ({ ok: true, config: { ...CONFIG, style: 'humorous' }, changed: ['style'] })
    world.routes['/api/soul/proposal/reject'] = () => ({ ok: true })

    await world.controller.loadProposal()
    let tree = await world.runtime.settle(quickToggleElement(world))
    const card = findAll(tree, (n) => n.props && n.props['data-soul-proposal'] === 'true')[0]
    assert.ok(card, '有待确认提议时应在输入框上方渲染提议卡（无需手敲 /soul confirm）')
    assert.ok(textOf(card).includes(zh['proposal.title']))
    assert.ok(textOf(card).includes(zh['proposal.note']))
    assert.ok(textOf(card).includes(zh['field.style']), '字段应显示中文标签，不露裸键')
    assert.ok(textOf(card).includes(zh['style.professional']) && textOf(card).includes(zh['style.humorous']),
      '应显示原值 → 新值')

    const btn = (label) => findAll(card, (n) => n.type === 'button' && textOf(n) === label)[0]
    const allow = btn(zh['proposal.allow'])
    assert.ok(allow && btn(zh['proposal.reject']), '允许一次与拒绝两个按钮都应在卡片上')
    fetchCalls.length = 0
    await allow.props.onClick()
    tree = await world.runtime.settle(quickToggleElement(world))
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/proposal/confirm' && c.method === 'POST'),
      '允许应 POST /api/soul/proposal/confirm')
    assert.equal(world.controller.store.getSnapshot().proposal, null, '确认后提议应消失')
    assert.equal(world.controller.store.getSnapshot().style, 'humorous', '确认后配置应回填新值')
    assert.equal(findAll(tree, (n) => n.props && n.props['data-soul-proposal'] === 'true').length, 0, '卡片应消失')

    // 拒绝路径：同样一键完成，不发 confirm
    await world.controller.loadProposal()
    tree = await world.runtime.settle(quickToggleElement(world))
    fetchCalls.length = 0
    const rejectBtn = findAll(tree, (n) => n.type === 'button' && textOf(n) === zh['proposal.reject'])[0]
    assert.ok(rejectBtn, '新一轮提议应重新渲染拒绝按钮')
    await rejectBtn.props.onClick()
    tree = await world.runtime.settle(quickToggleElement(world))
    assert.ok(fetchCalls.some((c) => c.path === '/api/soul/proposal/reject' && c.method === 'POST'),
      '拒绝应 POST /api/soul/proposal/reject')
    assert.equal(fetchCalls.some((c) => c.path === '/api/soul/proposal/confirm'), false, '拒绝不得触发确认')
    assert.equal(world.controller.store.getSnapshot().proposal, null, '拒绝后提议应消失')
    assert.equal(findAll(tree, (n) => n.props && n.props['data-soul-proposal'] === 'true').length, 0, '拒绝后卡片应消失')
  })

  await check('C149 审批通道被禁用时：设置页就地说明，不教用户自行关开关', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    world.routes['/api/soul/status'] = () => ({ ok: true, approvalPolicy: 'never' })
    await world.controller.loadApprovalPolicy()
    await openAccordion(world, 'soul-tools')
    const tree = await renderSettingsSettled(world)
    const warns = findAllByClass(tree, 'soul-field-warn').map(textOf)
    assert.ok(warns.includes(zh['hint.toolConfirmDisabled']), '审批策略 never 应在设置页就地说明')
    assert.ok(!zh['hint.toolConfirm'].includes('/soul confirm'), '提示文案不应再要求用户手敲命令')
    assert.ok(textOf(tree).includes(zh['field.toolConfirm']), '开关本身仍应可用（用户仍可关闭确认模式以彻底免提议）')
  })

  await check('C150 存为新预设：有未保存草稿时弹层就地警告，避免表单回退丢字', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    let tree = await openAccordion(world, 'soul-traits')
    await findAll(tree, (n) => textOf(n) === zh['personas.saveAs'])[0].props.onClick()
    tree = await renderSettings(world)
    assert.equal(textOf(tree).includes(zh['personas.saveDraftWarn']), false, '无未保存编辑时不应出现草稿警告')

    await findAll(tree, (n) => textOf(n) === zh['button.cancel'])[0].props.onClick()
    tree = await openAccordion(world, 'soul-about')
    const nick = findAll(tree, (n) => n.type === 'input' && n.props && n.props.id === 'soul-nickname')[0]
    assert.ok(nick, '应能找到昵称输入框以制造未保存草稿')
    nick.props.onChange({ target: { value: '还没保存的昵称' } })
    tree = await openAccordion(world, 'soul-traits')
    await findAll(tree, (n) => textOf(n) === zh['personas.saveAs'])[0].props.onClick()
    tree = await renderSettings(world)
    assert.ok(textOf(tree).includes(zh['personas.saveDraftWarn']), '有未保存草稿时必须在弹层内预警会丢字')
  })

  await check('C151 危险按钮 armed 态全站唯一规范，且二次确认统一 5s 自动解除', async () => {
    const armedClasses = [
      'soul-button-danger-armed',
      'soul-persona-danger-armed',
      'soul-history-clear-armed',
      'soul-history-action-armed',
      'soul-ws-btn-armed',
      'soul-ws-action-armed',
      'soul-bindings-act-armed',
      'soul-ov-gc-armed'
    ]
    const base = source.match(new RegExp(`\\.${armedClasses.join(',\\.')}\\{([^}]*)\\}`))
    assert.ok(base, '全部 armed 态必须收束到同一条实心危险色规则')
    assert.match(base[1], /background:var\(--dsw-alias-state-error-primary\)/, 'armed 态应统一实心危险底')
    assert.match(base[1], /color:var\(--dsw-alias-label-primary-foreground\)/, 'armed 态应统一反色文字')
    const hover = source.match(new RegExp(`\\.${armedClasses.join(':hover:not\\(:disabled\\),\\.')}:hover:not\\(:disabled\\)\\{([^}]*)\\}`))
    assert.ok(hover, '全部 armed 态必须共用同一条 hover 规则')
    assert.match(hover[1], /filter:brightness\(1\.08\)/, 'armed hover 应统一提亮，不再退回浅红底')
    // 不再有「只染红字 / 只叠浅红底」的半套 armed 实现
    for (const cls of ['soul-ws-btn-armed', 'soul-ws-action-armed', 'soul-ov-gc-armed', 'soul-history-action-armed', 'soul-bindings-act-armed']) {
      assert.equal(
        new RegExp(`\\.${cls}(?::hover:not\\(:disabled\\))?\\{[^}]*background:var\\(--dsw-alias-interactive-bg-hover-danger\\)`).test(source),
        false,
        `.${cls} 不应再保留局部浅红底 armed 规则`
      )
    }
    // 所有二次确认态统一 5s 自动解除（清空记录、解绑、会话清理、总览清理、删除预设）
    for (const setter of ['setPendingUnbind', 'setArmed', 'setPendingDelete']) {
      assert.match(
        source,
        new RegExp(`setTimeout\\(\\(\\) => ${setter}\\(null\\), 5000\\)`),
        `${setter} 缺少统一的 5s 自动解除`
      )
    }
    assert.match(source, /setTimeout\(\(\) => \{\s*setPendingUndo\(null\)\s*setPendingClear\(false\)\s*\}, 5000\)/, '清空记录与撤销的 5s 自动解除不统一')
  })

  await check('C154 应用人设按钮五处口径统一为「使用 + 作用域副标」', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const keys = ['personas.use', 'session.useCard', 'workspaces.bind', 'ov.switch', 'bindings.bindDir']
    assert.ok(keys.every((k) => zh[k].startsWith('使用（') && zh[k].includes('）')),
      '五处应用人设按钮应统一为「使用（作用域）」')
    assert.equal(new Set(keys.map((k) => zh[k].split('（')[1].split('）')[0])).size, 4,
      '作用域副标应覆盖全局 / 本会话 / 工作区 / 目录')
    for (const [locale, dict] of Object.entries(world.dicts)) {
      assert.ok(keys.every((k) => dict[k] && /(\(|\（)/.test(dict[k])),
        `${locale} 的五处按钮文案都应带作用域副标`)
    }
  })

  await check('C155 设置页两套保存模型在折叠标题上就地标明', async () => {
    const world = await boot()
    const zh = world.dicts.zh
    const tree = await renderSettingsSettled(world)
    const badgeOf = (id) => {
      const trigger = findAll(tree, (n) => n.type === 'button' && n.props && n.props['aria-controls'] === `${id}-body`)[0]
      return trigger ? findAllByClass(trigger, 'soul-accordion-badge') : []
    }
    assert.equal(textOf(badgeOf('soul-about')[0]), zh['hint.needsSave'], '「关于你」折叠态应标明需点保存')
    assert.equal(textOf(badgeOf('soul-traits')[0]), zh['hint.needsSave'], '「特质」折叠态应标明需点保存')
    assert.equal(textOf(badgeOf('soul-tools')[0]), zh['hint.immediate'], '「交互与界面」折叠态应标明即时生效')
    assert.equal(badgeOf('soul-personas').length, 0, '「人设预设」不属于草稿保存模型，不挂徽标')
  })

if (!assertCount('verify-client', passed, EXPECTED_ASSERTIONS)) process.exit(1)
console.log(`\n全部通过：${passed} 项检查`)
