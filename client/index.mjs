// client/index.mjs — dsh-soul Web UI 插件
//
// 在设置页面添加「个性化」栏目：
//   - 启用/禁用个性化设置
//   - 「关于你」（昵称/职业/介绍）、回复风格和语调、特质、输出语言、自定义指令
//   - 人设预设：7 个内置人设（随插件提供、不可删除，行尾标「内置」）+ 保存当前为预设、一键使用（★ 标记当前匹配项）、删除
//   - Agent 工具：set_persona 确认模式开关
//   - 输入框光轨：Agent 回复中时输入框边框的流光动效（颜色 / 速度 / 粗细 + 实时示例）
//   - dirty 检测（无改动禁用保存）、统一 toast 提示
//   - 提示词预览（只读）：无未保存编辑时显示「当前生效提示词」，有编辑时改为编译草稿
//     —— 展示保存后真正会生效的内容，并在保存/重置/应用预设后自动刷新
//
// 光轨另注册到 conversation.input.overlay 槽位（输入框卡片内部），
// 运行时按会话 running 状态在卡片上挂载/隐藏 SVG 环，见 SoulTrail。
//
// 纯 JS + React jsx-runtime 手写（不依赖 JSX 构建），开箱即用。
// 注意：dsh web 使用 React 17+ 的 jsx-runtime，children 必须放在 props.children
// 里；不能把 children 当第三个参数传（第三个参数是 key）。
//
// 文案全部走宿主 locale 词典：槽位声明 locale: NS 后，渲染器会把绑定本命名
// 空间的 t 注入组件（props.t），并在语言切换时重渲染；导航 label 由 apply 内
// 绑定的 navT 实时解析，壳层在语言切换时会重新解析 label。

window.__ModuleLoader__.load({
  id: 'dsh-soul',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    // react-dom 的 createPortal：浮动按钮必须挂到 document.body ——
    // 如果挂在组件树里，任何一个带 transform 的祖先都会把 position:fixed 变成
    // 「相对该祖先定位」，按钮就会飘到错误的位置。宿主插件的 DropOverlay 也是这么做的。
    //
    // require 失败不能让插件崩：降级为「不提供浮动按钮」，行内按钮仍然可用。
    let createPortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom && typeof reactDom.createPortal === 'function') createPortal = reactDom.createPortal
    } catch {
      createPortal = null
    }

    // react/jsx-runtime：官方 client bundle 使用 jsx/jsxs/Fragment。
    // 我们用一个小包装 e() 让 children 写法保持直观，同时符合 jsx-runtime 约定。
    const { jsx: h, jsxs: hs, Fragment } = require('react/jsx-runtime')
    const React = require('react')
    const ui = require('@deepseek-ai/dsh-client-ui-primitives')
    // 自绘下拉要用的两个宿主组件。取不到就各自降级（见 SoulSelect）：
    // 宁可样式退回原生，也不要因为一个缺失的导出把整个设置页崩掉。
    const HostMenu = ui && ui.Menu ? ui.Menu : null
    const HostChevronDown = ui && ui.IconChevronDownOutlineRegular ? ui.IconChevronDownOutlineRegular : null

    // 包装：把多余的参数收集成 props.children，避免直接调用 h(type, props, child)
    // 时被当成 key 参数。
    const e = (type, props, ...children) => {
      const p = props || {}
      if (children.length === 0) return h(type, p)
      if (children.length === 1) return h(type, { ...p, children: children[0] })
      return hs(type, { ...p, children })
    }

    // -------------------------------------------------------------------------
    // 状态与控制器
    // -------------------------------------------------------------------------

    const NS = 'soul'
    const VERSION = '0.20.1'

    // -------------------------------------------------------------------------
    // UI-локаль и ru-представление встроенных пресетов (t26)
    // -------------------------------------------------------------------------
    //
    // Источник языка интерфейса — уже обязательный сервис `locale` (статический
    // inject ['slots','locale']). Держим собственный маленький store вместо чтения
    // snapshot в каждом рендере: компонентам нужна реактивность на переключение
    // языка, а React-хук хоста живёт в другом пакете и не гарантирован.
    //
    // Fallback 'en' до attach — важно для Node-харнесса (scripts/verify-client.mjs):
    // без locale face компонент вёл бы себя как при вендорском en, ровно как раньше.
    const uiLocaleStore = (() => {
      let snapshot = { active: 'en' }
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        setSnapshot(next) {
          snapshot = next && typeof next === 'object' ? next : { active: 'en' }
          for (const fn of [...listeners]) {
            try { fn() } catch (_e) { /* подписчик не должен ломать переключение */ }
          }
        },
        subscribe(fn) {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        }
      }
    })()

    // React.useSyncExternalStore есть в React 18; в клиентском垫片 (verify-client) его
    // может не быть. Выбор делаем **один раз на уровне модуля**: условный вызов hook'а
    // запрещён правилами хуков, а без него снапшот просто читается при рендере.
    const useSyncExternalStoreImpl = typeof React.useSyncExternalStore === 'function'
      ? React.useSyncExternalStore
      : (_subscribe, getSnapshot) => getSnapshot()

    // Приводим активную локаль к базовому языку: 'ru', 'ru-RU' → 'ru'.
    // ja добавлен для подписей встроенных пресетов (builtinI18n.ja): словарь самого
    // интерфейса — по-прежнему zh/en (ru приходит из overlay-пакета), поэтому при ja
    // только имена/описания пресетов берутся из ja-таблицы, остальной текст показывает
    // хост (как и для любого языка без overlay-пакета).
    const baseUiLocaleOf = (active) => {
      const base = String(active || 'en').toLowerCase().split(/[-_]/)[0]
      return base === 'ru' || base === 'zh' || base === 'ja' || base === 'es' || base === 'fr' || base === 'de' || base === 'pt' ? base : 'en'
    }

    function useUiLocale() {
      const snapshot = useSyncExternalStoreImpl(
        uiLocaleStore.subscribe, uiLocaleStore.getSnapshot, uiLocaleStore.getSnapshot
      )
      return baseUiLocaleOf(snapshot && snapshot.active)
    }

    // Метаданные локализованного представления встроенного пресета: own-property lookup
    // по карте хоста builtinI18n[locale]. Карта приходит отдельными ключами по языкам
    // (ru / ja), поэтому выбор языка — это просто выбор ключа: en/zh и старый хост без
    // поля попадают в «нет метаданных» и показывают канонические имена.
    const builtinPresentationOf = (key, builtinI18n, locale) => {
      if (typeof locale !== 'string' || typeof key !== 'string') return null
      if (!builtinI18n || typeof builtinI18n !== 'object') return null
      const table = builtinI18n[locale]
      if (!table || typeof table !== 'object' || !Object.prototype.hasOwnProperty.call(table, key)) return null
      const meta = table[key]
      return meta && typeof meta === 'object' ? meta : null
    }

    // Отображаемое имя пресета: локализованное — только у встроенного и только когда
    // для текущего UI-языка есть таблица.
    // Ключ остаётся ключом: он уходит в state.selectedPersona, React key, onClick,
    // payload и URL картинки; меняется лишь текст, который видит человек.
    const personaLabelOf = (key, entry, locale, builtinI18n) => {
      if (!entry || entry.builtin !== true) return key
      const meta = builtinPresentationOf(key, builtinI18n, locale)
      return meta && typeof meta.displayName === 'string' && meta.displayName !== '' ? meta.displayName : key
    }

    // Временная копия записи для рендера: локализованные инструкции встроенного пресета.
    // Исходная запись не мутируется и никогда не уходит в apply/payload.
    const personaDisplayEntryOf = (key, entry, locale, builtinI18n) => {
      if (!entry || entry.builtin !== true) return entry
      const meta = builtinPresentationOf(key, builtinI18n, locale)
      if (!meta || typeof meta.customInstructions !== 'string' || meta.customInstructions === '') return entry
      return { ...entry, customInstructions: meta.customInstructions }
    }

    // Эффективный текст промпта пресета — то, что реально получит модель.
    //
    // Почему отдельно от personaDisplayEntryOf: у одного и того же пресета два разных
    // потребителя. displayName/описание — навигация по интерфейсу, они идут по UI-локали
    // (personaLabelOf). А блок «свои инструкции» и текст на карточке — это содержимое
    // промпта, и его язык определяется **языком ответа** (config.language): при UI=ru и
    // output=zh модель получает канонический текст, значит и панель должна показывать
    // канонический, иначе интерфейс врёт о происхождении текста (item 3 ревью PR #7).
    //
    // builtinPresentationOf отдаёт метаданные только для того языка, который ему передали
    // и для которого хост прислал таблицу (ru / ja), поэтому передача языка ответа даёт
    // ровно нужное поведение: ru → перевод, ja → перевод, en/zh → канон.
    // Пользовательский (не builtin) пресет возвращается как есть; черновик формы
    // (draft customInstructions) этим хелпером не обрабатывается вовсе.
    const personaPromptEntryOf = (key, entry, outputLanguage, builtinI18n) =>
      personaDisplayEntryOf(key, entry, outputLanguage, builtinI18n)
    const INITIAL = {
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
      // set_persona 确认模式（v0.5.0）
      requireToolConfirmation: false,
      // 引用作为上下文：默认关（官方 dsh-message-quotes 已内置等价交互）
      quoteAsContext: false,
      // 输入框「个性化已启用」快捷开关是否显示：默认开（最常用的入口）
      showQuickToggle: true,
      // 子代理是否继承主代理的人设：默认开（= 与旧行为一致，升级不静默改变）
      subagentInheritPersona: true,
      // 关闭继承时，子代理统一使用的预设名；null = 完全无人设
      subagentPersona: null,
      // 侧栏「人设总览」入口开关（Issue #3）：默认关，不强制占用侧栏位置
      showOverviewInSidebar: false,
      runIndicatorEnabled: true,
      runIndicatorShape: 'arc',
      // 输入框光轨（v0.6.0）：Agent 回复中时输入框边框的流光动效
      trailEnabled: true,
      trailColor: '#679EFE',
      trailSpeed: 'slow',
      trailWidth: 'thin',
      // 人设预设库与当前匹配项（GET /api/soul/personas 带回）
      personas: null,
      activePersona: null,
      // ru-представление встроенных пресетов из GET /api/soul/personas (аддитивное поле
      // builtinI18n, отдаёт хост с t25). Пустой объект = старый хост без локализации ⇒
      // показываем канонические имена, как вендор. Ключи пресетов здесь НЕ меняются.
      builtinI18n: {},
      // 预设列表请求失败的原因（成功时清空）。用于把「加载中」与「加载失败」区分开
      personasError: null,
      // 会话作用域解析结果：sessionId → { activePersona, source, workspaceTitle, ... }。
      //
      // 为什么放进**全局 store**而不是组件自己的 useState：
      // · 会话「人设」tab 与 header 的人设标签是**两个组件**，都要看同一份数据；
      // · 之前 header 标签只在 sessionId 变化时取一次 ⇒ 会话里切换人设后，
      //   标签仍显示旧值（用户报的 bug）；
      // · 放 store 后，saveSessionScope 成功即写入，所有订阅者一起刷新 ——
      //   不必再各自去轮询或监听。
      //
      // 值是普通对象（不是 Map）：store 的更新走浅比较，Map 原地改不会触发。
      sessionScopes: {},
      // 变更记录（0.8.0）：null = 还没拉过，[] = 拉过且确实没有记录。
      // 两者必须分得开 —— 否则「没有记录」与「还没加载」在界面上是同一种空白。
      history: null,
      // 筛选前的总条数（服务端只读列表回报），用于说明「筛选结果 N / 共 M 条」
      historyTotal: null,
      // 筛选前全量条目里实际出现过的来源/动作，让下拉只列有记录可筛的选项
      historyFacets: null,
      // Agent 工具走文本流程留下的待确认人设提议（null = 没有）。
      // 与审批面板缺席时的 /soul confirm 同源，给界面一个可点的入口。
      proposal: null,
      // 宿主全局审批策略（'ask' / 'never'，null = 还没读到）
      approvalPolicy: null,
      // 变更记录的只读筛选（source / action 各自为 'all' 或枚举值）；放进 store 是为了
      // 让挂载拉取、筛选切换、导出与失败重试共用同一条件，不各读各的。
      historyFilter: { source: 'all', action: 'all' },
      // 记录可能不完整的原因（读取窗口切掉、坏行、压实、写入失败），服务端给的原文
      historyWarning: null,
      historyError: null,
      // 容量上限（服务端 HISTORY_MAX_ENTRIES）。由响应带回而不是写死在客户端：
      // 两边各写一份迟早会不一致，而「最多保留 N 条」是一句会被人当真的承诺。
      historyMax: null,
      // 变更记录保留条数（配置字段，用户可改）。与 historyMax 不同：
      // historyMax 是「当前配置承诺的上限」（响应带回），historyMaxEntries 是
      // 设置表单里的那份值 —— 保存成功后两者应相等。
      historyMaxEntries: 200,
      // —— 工作区绑定（0.8.1）——
      // 与 history 同款：null = 还没拉过，[] = 拉过且确实没有绑定。
      // 「这个项目还没绑过」与「还没去看」是两件事，界面上不给它们同一种空白。
      bindings: null,
      // 失效引用（绑定的人设已不存在）与坏行丢弃数，都由服务端如实标注
      bindingsInvalid: [],
      bindingsDropped: null,
      // 「记录可能不完整」的原因，不是失败（同 historyWarning）
      bindingsWarning: null,
      bindingsError: null,
      // 服务端承诺的上限（MAX_BINDINGS / MAX_PATH_LENGTH），由响应带回，
      // 不在客户端写死 —— 两边各写一份迟早会不一致
      bindingsMax: null,
      bindingsMaxPath: null,
      // 活动会话的解析结果（只读状态：哪个目录现在用的是谁）
      bindingsSessions: [],
      saving: false,
      error: null
    }

    // 第三方插件不能 require('@deepseek-ai/dsh-client-runtime/client')——
    // dsh web 的 module table 只 seed 9 个 platform 模块，runtime/client 不在里面。
    // 第三方插件必须自实现 SnapshotStore。
    const createSnapshotStore = (init) => {
      let state = init
      const listeners = new Set()
      const notify = () => { for (const fn of [...listeners]) fn() }
      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        update: (mutator) => {
          const next = { ...state }
          mutator(next)
          // 值全等时不换引用、也不通知：设置页每 2s 轮询一次宿主配置，绝大多数轮次
          // 什么都没变，此前却每次都让订阅方（设置页 / 快捷开关 / 光轨）白重渲染一次。
          // 取两侧键集的并集比较：只遍历 next 会漏掉「mutator 删了某个键」的情形，
          // 那会变成静默不更新 —— 比多通知一次严重得多。
          for (const key of new Set([...Object.keys(state), ...Object.keys(next)])) {
            if (!Object.is(next[key], state[key])) {
              state = next
              notify()
              return
            }
          }
        },
        set: (next) => { state = next; notify() },
      }
    }

    // 一层浅比较：用于判断服务端新解析出的对象是否与已存的等价。
    // 预设条目本身是扁平对象（人格字段 + updatedAt / builtin），所以一层足够。
    const shallowEqual = (a, b) => {
      if (a === b) return true
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
      const ka = Object.keys(a)
      const kb = Object.keys(b)
      if (ka.length !== kb.length) return false
      return ka.every((key) => Object.is(a[key], b[key]))
    }

    // 预设库是「库 → 条目」两层结构，需要逐条目比。
    const samePersonas = (a, b) => {
      if (a === b) return true
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
      const ka = Object.keys(a)
      const kb = Object.keys(b)
      if (ka.length !== kb.length) return false
      return ka.every((key) => shallowEqual(a[key], b[key]))
    }

    // 变更记录只在「追加一条」或「被清空」时变化，两者的**id 序列**都不一样 ——
    // 所以逐条深比是白费力气（每条含 before/after/personas，深比一次的代价远超收益）。
    // 比 id 序列足够，且顺带覆盖了「压实后旧条目被淘汰」这种变化。
    const sameHistory = (a, b) => {
      if (a === b) return true
      if (!Array.isArray(a) || !Array.isArray(b)) return false
      if (a.length !== b.length) return false
      return a.every((item, index) => item && b[index] && item.id === b[index].id)
    }

    function hostBase() {
      const origin = globalThis.location?.origin
      return origin !== void 0 && origin !== 'null' ? origin : 'http://dsh.internal'
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    // -------------------------------------------------------------------------
    // 输入框光轨：渲染层
    // -------------------------------------------------------------------------
    //
    // 匀速原理：沿「卡片边缘」画一个 SVG 圆角矩形，pathLength 归一化到 100，
    // 用 stroke-dashoffset 线性动画推进 —— 按弧长运动，圆角与直边线速度一致
    // （旋转 conic-gradient 的角速度恒定，但周长线速度会随位置变化，故不采用）。
    // 渐隐拖尾：8 层等长 dash 依次错位叠加、透明度递减 —— 头部各层重叠最亮，
    // 向后剩余层数递减形成拖尾；所有层共用同一时长，整体仍严格匀速。
    // 与边框重合：stroke 中心线落在宿主边框盒边缘；外半圈由「外扩盒」容纳
    // （见 TRAIL_PAD），不再依赖 overflow:visible；光轨开启时隐藏宿主自身细边框，
    // 保证边界上只有一条线。
    //
    // ⚠️ 隔离不变量（v0.6.2 修复 issue #2 的尺寸正反馈环）：
    // 环是「写在宿主内部、尺寸随宿主变化」的绝对定位元素。一旦它进入宿主布局流
    // （例如类规则里的 position:absolute 被第三方皮肤/主题的更具体选择器或
    // !important 覆盖），就会闭合成环：卡片变高 → ResizeObserver → 按新尺寸改写
    // SVG → 元素自身再变高 → 卡片再变高 → …（实测 60 次 sync 即可把 134px 撑到 9202px）。
    // 故本实现用三层独立手段保证它绝不参与宿主的任何尺寸测量：
    //   1) 挂载点优先选卡片内那个 `position:absolute;height:0` 的 overlay 锚点 ——
    //      锚点高度写死为 0，环即使退回常规流也撑不动卡片；
    //   2) 关键几何（position/left/top/width/height/contain）全部内联 ——
    //      内联样式只可能被 !important 击败，比单类选择器可靠得多；
    //   3) contain:strict（含 size/layout/paint）+ 墨迹全部收进自身盒内，
    //      尺寸、布局、绘制都与外部彻底隔离。

    const TRAIL_DASH = 12
    // 拖尾由多层叠加而成 —— 这是「分段感」的来源，所以三个参数要一起看：
    //
    //   层数      决定总共有多少个折点（每层开始 / 结束各一个）
    //   拖尾跨度  决定这些折点铺在多长的路径上
    //   折点间距 = 拖尾跨度(px) / (层数×2 - 1)  ← **真正决定人眼看不看得出**
    //
    // 路径周长约 2000px。实测演进：
    //   8 层 / 15.4%  → 间距 22px  8 道明显台阶（用户第一次反馈）
    //   16 层 / 15.4% → 间距 9.9px 仍可见（用户第二次反馈）
    //   48 层 / 8%    → 间距 1.7px **低于视觉分辨极限（约 2px）**
    //
    // 为什么同时缩短拖尾：光加层数没用 —— 折点仍铺在 308px 上。
    // 缩短跨度让折点挤到 1.7px 内，相邻台阶在视网膜上融合成连续渐变。
    // 这是「用密度换平滑」，比给整条线加 blur（会把 1.5px 的线糊掉）划算。
    const TRAIL_LAYERS = 48
    // 拖尾跨度（占路径百分比）。48 层 × 8% → 折点间距 ≈ 1.7px @ 2000px 周长。
    const TRAIL_TAIL_SPAN = 8
    const TRAIL_LAYER_STEP = TRAIL_TAIL_SPAN / (TRAIL_LAYERS - 1)
    const TRAIL_RADIUS = 22
    const TRAIL_COLOR_FALLBACK = '#679EFE'
    const TRAIL_PRESET_COLORS = ['#679EFE', '#22C55E', '#EF4444', '#A855F7', '#06B6D4', '#F59E0B']
    const TRAIL_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
    const TRAIL_SPEED_VALUES = ['slow', 'normal', 'fast']
    // 光轨一圈的时长。**唯一来源**：输入框光轨与侧栏「运行中」的流光边框都读它，
    // 免得两处各写一份 3.6s / 4.8s / 2.4s，改了一处忘另一处。
    const TRAIL_DURATIONS = { slow: '4.8s', normal: '3.6s', fast: '2.4s' }
    const TRAIL_WIDTH_VALUES = ['thin', 'normal', 'thick']
    const RUN_SHAPE_VALUES = ['ring', 'arc', 'spark', 'dot']
    // 最粗描边（4px）的一半：环的外盒比宿主边框盒每边外扩这么多，
    // 好让描边的外半圈也落在 SVG 自己的盒内（contain:paint 会按盒裁切）。
    // 这样就不需要 overflow:visible —— 墨迹不再外溢，不可能被祖先的 scrollHeight 计入。
    const TRAIL_PAD = 2
    // 失控熔断：输入框卡片不可能达到这个量级；命中即停止同步并隐藏，防止未知宿主
    // 测高逻辑把环拖进任何残余的正反馈（正常路径下永不触发）。
    const TRAIL_MAX_SIDE = 20000

    // 颜色容错：输入中途（如只打了 #6）回退到默认色，避免示例与提示丢失；
    // 统一大写，与宿主归一化结果及调色板取值一致
    function safeTrailColor(value) {
      if (typeof value !== 'string') return TRAIL_COLOR_FALLBACK
      const text = value.trim()
      return TRAIL_COLOR_PATTERN.test(text) ? text.toUpperCase() : TRAIL_COLOR_FALLBACK
    }

    function createSvgNode(tag, attrs) {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
      return node
    }

    // 构建拖尾环；层数、dash 长度与错位步长与 CSS 中的 keyframes 一一对应
    function buildTrailSvg() {
      const svg = createSvgNode('svg', { class: 'soul-trail-svg', 'aria-hidden': 'true' })
      for (let layer = 0; layer < TRAIL_LAYERS; layer++) {
        svg.appendChild(createSvgNode('rect', {
          class: 'soul-trail-layer',
          'data-layer': String(layer),
          fill: 'none',
          pathLength: '100',
          'stroke-dasharray': `${TRAIL_DASH} ${100 - TRAIL_DASH}`,
          'stroke-dashoffset': String(layer * TRAIL_LAYER_STEP)
        }))
      }
      return svg
    }

    // 环外盒相对挂载锚点的偏移。锚点的 padding box 原点与宿主的 padding box 原点重合，
    // 因此左/上各再减「宿主边框宽度 + TRAIL_PAD」，才能把外盒对到宿主边框盒上。
    function trailBoxOffset(host) {
      let borderLeft = 0
      let borderTop = 0
      try {
        const style = typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(host) : null
        if (style) {
          borderLeft = parseFloat(style.borderLeftWidth) || 0
          borderTop = parseFloat(style.borderTopWidth) || 0
        }
      } catch {
        // 取不到计算样式就按无边框处理（DSH 输入框卡片 border:0）
      }
      return { left: -borderLeft - TRAIL_PAD, top: -borderTop - TRAIL_PAD }
    }

    // 让环与宿主「边框盒」逐像素对齐：外盒 = 宿主边框盒 + TRAIL_PAD×2，
    // viewBox 以像素为单位，描边中心线因此正好压在宿主边框盒边缘；
    // 圆角半径与宿主输入框卡片一致。尺寸未变时不重复写（避免多余样式写入）。
    function sizeTrailSvg(svg, host, width, height) {
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false
      const boxWidth = width + TRAIL_PAD * 2
      const boxHeight = height + TRAIL_PAD * 2
      const offset = trailBoxOffset(host)
      const key = `${width}x${height}@${offset.left},${offset.top}`
      if (svg.dataset.trailKey === key) return false
      svg.dataset.trailKey = key
      svg.style.left = `${offset.left}px`
      svg.style.top = `${offset.top}px`
      svg.style.width = `${boxWidth}px`
      svg.style.height = `${boxHeight}px`
      svg.setAttribute('viewBox', `0 0 ${boxWidth} ${boxHeight}`)
      for (const rect of svg.querySelectorAll('.soul-trail-layer')) {
        rect.setAttribute('x', String(TRAIL_PAD))
        rect.setAttribute('y', String(TRAIL_PAD))
        rect.setAttribute('width', String(width))
        rect.setAttribute('height', String(height))
        rect.setAttribute('rx', String(TRAIL_RADIUS))
      }
      return true
    }

    // 在卡片内解析环的挂载点：必须是卡片内一个「零高度容器」——DSH composer 的
    // .overlayAnchor 与设置页示例的 .soul-trail-anchor 都是这个形态。零高度容器
    // 即便环退回常规流也撑不动卡片（issue #2 的第一层隔离），且其 padding box 原点
    // 与卡片的 padding box 原点重合，环才能与卡片边框盒对齐。
    // 两种落点：
    //   1) anchor 本身就是卡片的直接子元素（设置页示例）→ 就是它；
    //   2) anchor 渲染在卡片内的某个容器里（线上：conversation.input.overlay 槽位
    //      把组件挂在 DSH 的 .overlayAnchor 内）→ 取「anchor 的、作为卡片直接子元素的祖先」。
    // 判据只看 DOM 结构、不看计算样式：样式表失效恰恰是最需要零高挂载点的时刻，
    // 那种场景下 anchor 的计算样式反而不可信。两者都不满足时退回卡片本身，
    // 由内联 position/contain 兜底。
    function resolveTrailMountPoint(card, anchor) {
      if (anchor && anchor.parentElement === card) return anchor
      const parent = anchor && anchor.parentElement
      if (!parent) return card
      let node = parent
      while (node !== card && node.parentElement && node.parentElement !== card) node = node.parentElement
      if (node !== card && node.parentElement === card) return node
      return card
    }

    // 把环挂到宿主卡片（内部锚点）上并跟随宿主尺寸变化；返回 { svg, setVisible, unmount }
    function mountTrailRing(host, anchor) {
      const svg = buildTrailSvg()
      // 关键几何内联：position 若被样式表覆盖，环会退回常规流并触发尺寸正反馈环，
      // 后果是整页布局被撑爆，因此不能只依赖类规则（见渲染层「隔离不变量」注释）
      svg.style.cssText = [
        'position:absolute',
        'display:none',
        'pointer-events:none',
        'contain:strict',
        'overflow:hidden',
        'margin:0',
        'padding:0',
        'border:0',
        'transform:none',
        'animation:none',
        'max-width:none',
        'max-height:none'
      ].join(';')
      ;(anchor || host).appendChild(svg)

      let stopped = false
      let observer = null
      let geometryChecked = false

      // 停用并留下线索：与其画出巨大错位的图形或拖垮布局，不如安静退出
      const disable = (reason) => {
        stopped = true
        svg.style.display = 'none'
        if (observer) observer.disconnect()
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(`[dsh-soul] 已停用输入框光轨：${reason}`)
        }
      }

      const sync = () => {
        if (stopped) return
        // 用 offsetWidth/Height（边框盒）而非 clientWidth/Height（内边距盒），
        // 环才能与宿主边框盒对齐
        const width = host.offsetWidth
        const height = host.offsetHeight
        if (width > TRAIL_MAX_SIDE || height > TRAIL_MAX_SIDE) {
          disable('输入框尺寸异常（疑似尺寸正反馈）')
          return
        }
        if (!sizeTrailSvg(svg, host, width, height)) return
        if (geometryChecked) return
        geometryChecked = true
        // 自检：样式表若用更具体的选择器或 !important 把 position 改回常规流，
        // 环就会重新参与宿主排版（这正是 issue #2 的成因），此时主动停用
        if (typeof globalThis.getComputedStyle !== 'function') return
        let position = 'absolute'
        try {
          position = globalThis.getComputedStyle(svg).position
        } catch {
          return
        }
        if (position !== 'absolute') disable(`光轨样式被第三方样式表覆盖（position: ${position}）`)
      }

      sync()
      if (typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(sync)
        observer.observe(host)
      } else if (typeof globalThis.addEventListener === 'function') {
        globalThis.addEventListener('resize', sync)
      }
      // 首帧同步就可能已判定停用（尺寸异常 / 样式被覆盖），此时不必再观察
      if (stopped && observer) observer.disconnect()

      // 显隐也走内联：不只依赖 `[data-soul-trail="off"]` 类规则，
      // 样式表被覆盖时不至于把环留在页面上
      const setVisible = (visible) => {
        if (stopped) return
        svg.style.display = visible ? 'block' : 'none'
      }

      return {
        svg,
        setVisible,
        unmount: () => {
          stopped = true
          if (observer) observer.disconnect()
          else if (typeof globalThis.removeEventListener === 'function') globalThis.removeEventListener('resize', sync)
          svg.remove()
        }
      }
    }

    var SoulController = class {
      constructor(fetcher = (input, init) => fetch(input, init)) {
        this.fetcher = fetcher
        this.store = createSnapshotStore(INITIAL)
        this.disposed = false
        // 外部轮询的暂停标记（由设置页在「有未保存编辑」时置位）。
        //
        // 为什么放在 controller 上而不是组件 state：轮询已从设置页组件**上移到
        // apply()**（见那里的注释），装配层读不到组件的 dirty/saving。而「编辑中
        // 不覆盖用户输入」这条语义仍必须保留，所以在共享的 controller 上开一个口。
        this.paused = false
      }

      // 是否允许外部轮询写入 store
      canRefresh() {
        return !this.disposed && !this.paused
      }

      // 把服务端返回的完整配置映射进 store
      applyConfig(s, config) {
        s.enabled = config.enabled
        s.nickname = config.nickname || ''
        s.occupation = config.occupation || ''
        s.bio = config.bio || ''
        s.style = config.style
        s.headingLists = config.headingLists || 'default'
        s.emoji = config.emoji || 'default'
        s.tables = config.tables || 'default'
        s.warmth = config.warmth || 'default'
        s.enthusiasm = config.enthusiasm || 'default'
        s.replyLength = config.replyLength || 'normal'
        s.language = config.language || 'zh'
        s.customInstructions = config.customInstructions
        s.requireToolConfirmation = config.requireToolConfirmation === true
        // 默认 true 的开关必须用 !== false：写成 === true 会让「字段缺席」
        // 被当成「用户关闭」，老配置升级后入口会凭空消失。
        s.showQuickToggle = config.showQuickToggle !== false
        // 默认 true 的开关同样用 !== false 兜「字段缺席」
        s.subagentInheritPersona = config.subagentInheritPersona !== false
        // 默认人设名：空串与 null 都当「没有」，界面只认一种空态
        s.subagentPersona = typeof config.subagentPersona === 'string' && config.subagentPersona.length > 0
          ? config.subagentPersona
          : null
        s.quoteAsContext = config.quoteAsContext === true
        s.showOverviewInSidebar = config.showOverviewInSidebar === true
        // 默认开启：只有显式 false 才关（老配置里没有这个键 → 保持开启）
        s.runIndicatorEnabled = config.runIndicatorEnabled !== false
        s.runIndicatorShape = RUN_SHAPE_VALUES.includes(config.runIndicatorShape)
          ? config.runIndicatorShape
          : 'arc'
        s.trailEnabled = config.trailEnabled !== false
        s.trailColor = config.trailColor || TRAIL_COLOR_FALLBACK
        s.trailSpeed = config.trailSpeed || 'slow'
        s.trailWidth = config.trailWidth || 'thin'
        // 变更记录保留条数：服务端 migrate 已夹取到 50–500，这里只兜「缺席」
        s.historyMaxEntries = Number.isFinite(config.historyMaxEntries) ? config.historyMaxEntries : 200
      }

      async loadConfig() {
        if (this.disposed) return
        // 开始读取就清掉上一次的错误；此前还写了一个 s.loading，但全客户端零处读取
        // （设置页首帧直接显示 INITIAL 默认值），属于只写不读的死状态，已删。
        this.store.update(s => { s.error = null })

        try {
          const payload = await this.postJSON('/api/soul/config', null, { method: 'GET' })
          this.store.update(s => {
            this.applyConfig(s, payload.config)
            // 两类问题分开上报、合到同一条提示里：
            //   configError     —— 磁盘配置读不出来（回退默认值，写入被拒）
            //   deliveryWarning —— 配置送不到活动会话（agents 服务不可用等）
            // 两者表面症状都是「改了人设不生效」，所以都要让用户看得见。
            s.error = typeof payload.configError === 'string'
              ? payload.configError
              : (typeof payload.deliveryWarning === 'string' ? payload.deliveryWarning : null)
          })
        } catch (error) {
          if (this.disposed) return
          this.store.update(s => {
            s.error = messageOf(error)
          })
        }
      }

      async saveConfig(config) {
        if (this.disposed) return
        this.store.update(s => { s.saving = true; s.error = null })

        try {
          const payload = await this.postJSON('/api/soul/config', config)
          this.store.update(s => {
            this.applyConfig(s, payload.config)
            // 保存成功也可能带着送达警告（配置写下了但送不到会话）
            s.error = typeof payload.deliveryWarning === 'string' ? payload.deliveryWarning : null
            s.saving = false
          })
          return payload
        } catch (error) {
          if (this.disposed) return
          this.store.update(s => {
            s.saving = false
            s.error = messageOf(error)
          })
        }
      }

      // 上传自建预设的插画。成功后清掉这一份的 blob 缓存 —— 否则卡片还会显示旧图。
      async uploadPersonaArt(name, dataUrl) {
        const payload = await this.postJSON('/api/soul/persona-art', { name, dataUrl })
        artBlobCache.delete(personaArtUrl(name))
        return payload
      }

      // 移除用户图，回到内置插画 / 默认贴图。
      async removePersonaArt(name) {
        // DELETE 也要带 JSON Content-Type：服务端 CSRF 守卫要求写方法一律如此
        //（空对象就够了，服务端不读 body）。
        const payload = await this.postJSON(
          '/api/soul/persona-art/' + encodeURIComponent(name),
          {},
          { method: 'DELETE' }
        )
        artBlobCache.delete(personaArtUrl(name))
        return payload
      }

      async resetConfig() {
        if (this.disposed) return
        this.store.update(s => { s.saving = true; s.error = null })

        try {
          const payload = await this.postJSON('/api/soul/config/reset')
          this.store.update(s => {
            this.applyConfig(s, payload.config)
            s.error = typeof payload.deliveryWarning === 'string' ? payload.deliveryWarning : null
            s.saving = false
          })
          return payload
        } catch (error) {
          if (this.disposed) return
          this.store.update(s => {
            s.saving = false
            s.error = messageOf(error)
          })
        }
      }

      // 人设预设：列表 / 保存 / 使用 / 删除
      async fetchPersonas() {
        return await this.postJSON('/api/soul/personas', null, { method: 'GET' })
      }

      // Запись ответа с пресетами в store: personas/activeName + аддитивная карта
      // ru-представления встроенных пресетов.
      //
      // Почему отдельным методом: ответы /personas, /save и /delete несут библиотеку,
      // /use — нет (только config). Отсутствующее поле НЕ должно стирать уже полученную
      // карту, иначе после «использовать» имена на секунду откатывались бы к ключам.
      applyPersonaPayload(s, payload) {
        if (!payload || typeof payload !== 'object') return
        if ('personas' in payload) {
          s.personas = samePersonas(s.personas, payload.personas) ? s.personas : payload.personas
        }
        if ('activeName' in payload) s.activePersona = payload.activeName
        if (payload.builtinI18n && typeof payload.builtinI18n === 'object') {
          s.builtinI18n = payload.builtinI18n
        }
      }

      // 拉取预设列表并写入 store。
      //
      // 从 SoulSettings 组件**下沉**到这里：全局轮询（apply 层）与设置页都要用它，
      // 逻辑留在组件里会导致装配层无法调用、只能重写一遍 ⇒ 两套写 store 的代码。
      async loadPersonas() {
        if (this.disposed) return
        try {
          const payload = await this.fetchPersonas()
          this.store.update((s) => {
            // 内容相同就保留旧引用：每 2s 轮询都会重新解析出**新对象**，若直接赋值，
            // store 的浅比较永远判为「变了」⇒ 去重失效，整页仍每 2s 白重渲染。
            // （这层去重留在 helper 里，见 applyPersonaPayload。）
            this.applyPersonaPayload(s, payload)
            // 拉取成功：清掉上一次的失败痕迹（否则失败后即便恢复，提示会一直挂着）
            s.personasError = null
          })
        } catch (err) {
          // 预设列表加载失败不打断主配置界面 —— 但必须**留下痕迹**：
          // 否则 personas 永远是 null，摘要与面板一直显示「加载中...」，
          // 与「真的还没有预设」无从区分，也没有任何失败提示。
          this.store.update((s) => {
            s.personasError = messageOf(err)
          })
        }
      }

      // draft（可选）：设置页**还没保存**的草稿字段（0.9.0-r）。
      // 不带它的话，用户改完表单直接点「存为预设」会存下旧配置（实测过的 bug）。
      async savePersona(name, draft = null) {
        const body = { name }
        if (draft && typeof draft === 'object') body.draft = draft
        const payload = await this.postJSON('/api/soul/personas/save', body)
        if (!this.disposed) this.store.update((s) => { this.applyPersonaPayload(s, payload) })
        return payload
      }

      async usePersona(name) {
        const payload = await this.postJSON('/api/soul/personas/use', { name })
        if (!this.disposed) {
          this.store.update(s => {
            this.applyConfig(s, payload.config)
            // /use не несёт библиотеку — helper не тронет уже полученную карту.
            this.applyPersonaPayload(s, payload)
            // 清掉上一轮的失败提示：该端点不返回 deliveryWarning，此前一旦上一轮
            // 保存失败过，切预设成功后红色错误条会一直挂着。
            s.error = null
          })
        }
        return payload
      }

      async deletePersona(name) {
        const payload = await this.postJSON('/api/soul/personas/delete', { name })
        if (!this.disposed) this.store.update((s) => { this.applyPersonaPayload(s, payload) })
        return payload
      }

      // 预设包导出：服务端返回纯包（不带 ok 信封），所以不走 postJSON，但必须校验包形状。
      async exportPersonaPack() {
        const response = await this.fetcher(new URL('/api/soul/export', hostBase()), { method: 'GET' })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok || !payload || typeof payload !== 'object' || !payload.personas || typeof payload.personas !== 'object') {
          throw new Error((payload && payload.error) || `HTTP ${response.status}`)
        }
        return payload
      }

      // 预设包导入：只合并新增、不覆盖同名；返回 personas 库字段并就地回填 store。
      async importPersonaPack(pack) {
        const payload = await this.postJSON('/api/soul/import', pack)
        if (!this.disposed) this.store.update((s) => { this.applyPersonaPayload(s, payload) })
        return payload
      }

      // —— 变更记录（0.8.0）——
      async fetchHistory(filter) {
        return await this.postJSON('/api/soul/history' + historyFilterQuery(filter), null, { method: 'GET' })
      }

      // 拉取记录并写入 store。筛选条件从 store 读，保证轮询与手动切换一致。
      //
      // 与 loadPersonas 同款：失败必须留下痕迹，否则界面永远停在「加载中」，
      // 与「真的还没有记录」无从区分 —— 而「到底有没有记录」正是这一组的全部意义。
      async loadHistory() {
        if (this.disposed) return
        const filter = (this.store.getSnapshot() || {}).historyFilter
        try {
          const payload = await this.fetchHistory(filter)
          this.store.update((s) => {
            // 内容相同就保留旧引用，理由同 loadPersonas：每 2s 轮询都会解析出**新数组**，
            // 直接赋值会让 store 的浅比较永远判「变了」，整页白重渲染。
            const next = Array.isArray(payload.entries) ? payload.entries : []
            s.history = sameHistory(s.history, next) ? s.history : next
            s.historyTotal = Number.isFinite(payload.total) ? payload.total : next.length
            const facets = payload.facets && typeof payload.facets === 'object' ? payload.facets : null
            const nextFacets = facets
              ? {
                sources: Array.isArray(facets.sources) ? facets.sources : [],
                actions: Array.isArray(facets.actions) ? facets.actions : []
              }
              : null
            const prevFacets = s.historyFacets
            const sameFacets = nextFacets === null
              ? prevFacets === null
              : prevFacets !== null
                && prevFacets.sources.join(',') === nextFacets.sources.join(',')
                && prevFacets.actions.join(',') === nextFacets.actions.join(',')
            s.historyFacets = sameFacets ? prevFacets : nextFacets
            // warning 是「记录可能不完整」，不是失败：不写进 historyError，
            // 否则界面会把「只显示了最近 1000 条」报成红色错误。
            s.historyWarning = payload.warning ? String(payload.warning) : null
            s.historyMax = Number.isFinite(payload.max) ? payload.max : s.historyMax
            s.historyError = null
          })
        } catch (err) {
          this.store.update((s) => {
            s.historyError = messageOf(err)
          })
        }
      }

      async setHistoryFilter(patch) {
        const current = (this.store.getSnapshot() || {}).historyFilter || {}
        const next = {
          source: patch && patch.source !== undefined ? (patch.source || 'all') : (current.source || 'all'),
          action: patch && patch.action !== undefined ? (patch.action || 'all') : (current.action || 'all')
        }
        this.store.update((s) => { s.historyFilter = next })
        await this.loadHistory()
      }

      // 变更记录导出：服务端返回纯 JSON 包（不带 ok 信封），与预设包导出同款校验。
      async exportHistory(filter) {
        const query = historyFilterQuery(filter)
        const response = await this.fetcher(new URL('/api/soul/history/export' + query, hostBase()), { method: 'GET' })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok || !payload || !Array.isArray(payload.entries)) {
          throw new Error((payload && payload.error) || `HTTP ${response.status}`)
        }
        return payload
      }

      // 宿主审批策略：只读诊断，用来在「人设变更需确认」开关下说明为什么没有面板。
      async loadApprovalPolicy() {
        if (this.disposed) return
        try {
          const payload = await this.postJSON('/api/soul/status', null, { method: 'GET' })
          const policy = payload && payload.approvalPolicy === 'never' ? 'never' : 'ask'
          if (!this.disposed) this.store.update((s) => { s.approvalPolicy = policy })
        } catch {
          // 诊断接口失败不影响主流程
        }
      }

      // 待确认人设提议：与 /soul confirm|reject 共用服务端同一条路径。
      async loadProposal() {
        if (this.disposed) return
        try {
          const payload = await this.postJSON('/api/soul/proposal', null, { method: 'GET' })
          const next = payload && payload.proposal ? payload.proposal : null
          if (!this.disposed) this.store.update((s) => { s.proposal = next })
        } catch {
          // 轮询失败不盖掉上一次已知状态（下一次刷新会重试）
        }
      }

      async confirmProposal() {
        const payload = await this.postJSON('/api/soul/proposal/confirm', {})
        if (!this.disposed) {
          this.store.update((s) => {
            s.proposal = null
            if (payload && payload.config) this.applyConfig(s, payload.config)
          })
        }
        return payload
      }

      async rejectProposal() {
        const payload = await this.postJSON('/api/soul/proposal/reject', {})
        if (!this.disposed) this.store.update((s) => { s.proposal = null })
        return payload
      }

      // 撤销：把配置退回到目标记录**发生之前**。
      //
      // 409（diverged）与 400（找不到 / 记录被压实淘汰）都是**预期内的拒绝**，
      // 不是网络故障 —— 直接把服务端文案抛给调用方，由界面原样展示。
      // 服务端已经把原因写得能读懂（「记录与当前配置对不上，可能有人手工改过配置文件」），
      // 这里再包一层「撤销失败：...」只会把关键信息埋起来。
      async rollbackHistory(id) {
        const payload = await this.postJSON('/api/soul/history/rollback', { id })
        if (!this.disposed) {
          this.store.update((s) => {
            this.applyConfig(s, payload.config)
            s.error = null
          })
        }
        return payload
      }

      async restorePersona(id) {
        const payload = await this.postJSON('/api/soul/history/restore-persona', { id })
        if (!this.disposed) {
          this.store.update((s) => {
            this.applyConfig(s, payload.config)
            s.error = null
          })
        }
        return payload
      }

      async clearHistory() {
        return await this.postJSON('/api/soul/history/clear')
      }

      // —— 工作区绑定（0.8.1）——
      async fetchBindings() {
        return await this.postJSON('/api/soul/bindings', null, { method: 'GET' })
      }

      // 把服务端返回的绑定视图整块写进 store。
      //
      // 绑定的每个字段都是「服务端说了算」：失效引用由服务端按当前预设库算出，
      // sessions 的生效人设由服务端走与真实装配同一条解析路径得出。客户端只负责
      // 原样保留 —— 自己再算一遍只会有两种结果：算对了白算，算错了两个地方打架。
      applyBindings(s, payload) {
        // bindings 是**对象**（目录 → 人设名），不是数组 —— 服务端 bindingsView
        // 直接透传 soul-bindings.json 的映射。上一版这里写的是 Array.isArray 兜底，
        // 一旦为假就会把整张表静默吞成空：界面显示「还没有绑定任何目录」而文件里
        // 其实有。故按对象判，且**缺字段时保留旧值**而不是清空。
        const raw = payload.bindings
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) s.bindings = raw
        else if (raw === null || Array.isArray(raw)) s.bindings = {}
        s.bindingsInvalid = Array.isArray(payload.invalid) ? payload.invalid : []
        s.bindingsDropped = Number.isFinite(payload.dropped) ? payload.dropped : 0
        // warning 是「看到的不是全部」，不是失败，所以不写进 bindingsError
        s.bindingsWarning = payload.warning ? String(payload.warning) : null
        s.bindingsMax = Number.isFinite(payload.max) ? payload.max : s.bindingsMax
        s.bindingsMaxPath = Number.isFinite(payload.maxPathLength)
          ? payload.maxPathLength
          : s.bindingsMaxPath
        s.bindingsSessions = Array.isArray(payload.sessions) ? payload.sessions : []
      }

      // 拉取绑定视图并写 store。
      //
      // 失败必须留下痕迹（同 loadHistory）：界面停在「加载中」与「确实没有绑定」
      // 长得一样，而这一组的全部意义就是回答「我这个项目现在是谁」。
      async loadBindings() {
        if (this.disposed) return
        try {
          const payload = await this.fetchBindings()
          this.store.update((s) => {
            this.applyBindings(s, payload)
            s.bindingsError = null
          })
        } catch (err) {
          this.store.update((s) => {
            s.bindingsError = messageOf(err)
          })
        }
      }

      // 新增或改绑一个目录。写成功的结果里带回完整视图，直接铺进 store，
      // 省掉一次「写完立刻再拉一遍」的往返。
      async saveBinding(dir, persona) {
        const payload = await this.postJSON('/api/soul/bindings', { dir, persona })
        if (!this.disposed) {
          this.store.update((s) => {
            this.applyBindings(s, payload)
            s.bindingsError = null
          })
        }
        return payload
      }

      async removeBinding(dir) {
        const payload = await this.postJSON('/api/soul/bindings/delete', { dir })
        if (!this.disposed) {
          this.store.update((s) => {
            this.applyBindings(s, payload)
            s.bindingsError = null
          })
        }
        return payload
      }

      // —— 会话级覆盖（0.9.0-d）——
      //
      // 与绑定刻意分开：会话覆盖是**状态**（随会话生灭），绑定是**配置**。
      // 因此这里不写 store 的全局字段，由调用组件自己持有结果 —— 一份覆盖只对
      // 它所属的那个会话有意义，塞进全局 store 会让两个会话的 tab 互相串味。
      async fetchSessionScope(sessionId) {
        const query = `?sessionId=${encodeURIComponent(sessionId)}`
        return await this.postJSON(`/api/soul/session-scope${query}`, null, { method: 'GET' })
      }

      // 当前会话的作用域（生效人设 + 来源层级）。与 fetchSessionScope 同源，
      // 但走固定路径：这个端点给「输入框下方的标签」用 —— 它在会话外，
      // 拿不到 sessionId，只能由宿主通过 scope:'session' 槽位的标准 props 传进来。
      async fetchCurrentSessionScope(sessionId) {
        const query = `?sessionId=${encodeURIComponent(sessionId)}`
        return await this.postJSON(`/api/soul/session-scope/current${query}`, null, { method: 'GET' })
      }

      // personaName：用户实际点的预设名。一并提交，服务端把它记进 sidecar ——
      // 否则「当前生效的是哪个预设」只能靠字段反查，而反查在多个预设字段相同时不确定。
      // 写 store：会话作用域变了 → 所有看它的人（header 标签、会话 tab）一起刷新。
      //
      // 不可变更新（新建对象）—— store 是浅比较，原地改同一个对象不会触发订阅者。
      setSessionScope(sessionId, scope) {
        if (this.disposed) return
        this.store.update((s) => {
          s.sessionScopes = { ...s.sessionScopes, [String(sessionId)]: scope }
        })
      }

      async saveSessionScope(sessionId, overrides, personaName = null) {
        const body = { sessionId, overrides }
        if (typeof personaName === 'string' && personaName !== '') body.personaName = personaName
        const payload = await this.postJSON('/api/soul/session-scope', body)
        // 服务端已经回了解析结果（activePersona / source / workspaceTitle）——
        // 直接落进 store，header 标签立刻就是新值，不必再发一次请求。
        if (payload && typeof payload === 'object') {
          this.setSessionScope(sessionId, {
            activePersona: typeof payload.activePersona === 'string' ? payload.activePersona : null,
            recordedPersona: typeof payload.recordedPersona === 'string' ? payload.recordedPersona : null,
            globalPersona: typeof payload.globalPersona === 'string' ? payload.globalPersona : null,
            source: typeof payload.source === 'string' ? payload.source : null,
            workspaceId: payload.workspaceId || null,
            workspaceTitle: typeof payload.workspaceTitle === 'string' ? payload.workspaceTitle : null,
            override: payload.override || null
          })
        }
        return payload
      }

      async clearSessionScope(sessionId) {
        const payload = await this.postJSON('/api/soul/session-scope', { sessionId, clear: true })
        if (payload && typeof payload === 'object') {
          this.setSessionScope(sessionId, {
            activePersona: typeof payload.activePersona === 'string' ? payload.activePersona : null,
            recordedPersona: null,
            globalPersona: typeof payload.globalPersona === 'string' ? payload.globalPersona : null,
            source: typeof payload.source === 'string' ? payload.source : null,
            workspaceId: payload.workspaceId || null,
            workspaceTitle: typeof payload.workspaceTitle === 'string' ? payload.workspaceTitle : null,
            override: null
          })
        }
        return payload
      }

      // —— 工作区人设（0.9.0-e）——
      //
      // 与绑定、会话覆盖都不同：工作区列表是**宿主**的，插件只能列与改，
      // 不能增删（那是侧边栏的职责）。所以这里只有读 + 绑定/解绑。
      async fetchWorkspaces() {
        return await this.postJSON('/api/soul/workspaces', null, { method: 'GET' })
      }

      // 总览面板的数据源（0.9.0-ap）：工作区 + 会话 + 预设库的快照。
      // 分开拉三次的话，用户正在切会话时拼出来的画面会自相矛盾。
      //
      // `withTitles` 默认 false：读标题要为每个会话折叠整条事件流
      // （实测 34 个会话约 5 秒）。面板先画出主体，标题随后单独补。
      async fetchOverview(withTitles = false) {
        const path = withTitles ? '/api/soul/overview?titles=1' : '/api/soul/overview'
        return await this.postJSON(path, null, { method: 'GET' })
      }

      async saveWorkspacePersona(workspaceId, persona) {
        return await this.postJSON('/api/soul/workspaces', { workspaceId, persona })
      }

      async removeWorkspacePersona(workspaceId) {
        return await this.postJSON('/api/soul/workspaces/delete', { workspaceId })
      }

      // —— 会话覆盖清理（0.9.0-f）——
      //
      // 默认 dry-run：不传 apply 就**绝不会删**。真删必须显式 apply:true ——
      // 这个默认值站在"不删"那一侧，因为删除不可逆。
      async scanSessionScopeGc() {
        return await this.postJSON('/api/soul/session-scope/gc', {})
      }

      async applySessionScopeGc() {
        return await this.postJSON('/api/soul/session-scope/gc', { apply: true })
      }

      // 引用作为上下文：把当前会话的引用推给宿主。
      // 客户端只维护「这个会话引用了哪些片段」，送达由宿主的 systemPrompt.context
      // 在每次请求前读取 —— 两边职责分开，客户端不需要知道提示词怎么拼。
      async saveQuotes(sessionId, quotes) {
        return await this.postJSON('/api/soul/quotes', { sessionId, quotes })
      }

      // 统一请求：body 为 null 时不携带请求体（GET 用）
      async postJSON(path, body, overrides = {}) {
        const url = new URL(path, hostBase())
        const init = { method: overrides.method || 'POST', ...overrides }
        if (body !== null && body !== undefined) {
          init.headers = { 'content-type': 'application/json' }
          init.body = JSON.stringify(body)
        }
        const response = await this.fetcher(url, init)
        const payload = await response.json().catch(() => ({}))
        if (!response.ok || payload.ok !== true) {
          throw new Error(payload.error || `HTTP ${response.status}`)
        }
        return payload
      }

      // 读取当前生效（已保存）的提示词：{ ok, prompt, enabled }
      async fetchPrompt() {
        const payload = await this.postJSON('/api/soul/prompt', null, { method: 'GET' })
        return payload
      }

      // 预览「未保存的编辑」编译出的提示词：POST 草稿字段，服务端以已保存配置为底
      // 覆盖后编译。不落盘、不影响生效提示词 —— 返回的 invalid 列出未通过校验、因而未计入
      // 预览的字段名，供界面如实提示，避免用户以为改动已生效。
      async previewPrompt(draft) {
        const payload = await this.postJSON('/api/soul/prompt/preview', draft)
        return payload
      }

      async dispose() {
        this.disposed = true
      }
    }

    // -------------------------------------------------------------------------
    // 样式（data-plugin-css 注入，避免与宿主样式冲突）
    // -------------------------------------------------------------------------

    const css = [
      // —— 与宿主设置页对齐的栏目容器 ——
      // 宿主其余栏目（models / plugins / plugin-inventory）都不用外框：内容直接落在
      // 设置页 options 容器自带的 `padding:0 24px 24px` 里，靠 `max-width` 限制行长，
      // 分组则用「卡片」表达（.5px 边框 + settings-card-* + radius-xl）。
      // 我们此前是 `.soul-section{margin:24px 0;padding:20px;border:1px;radius:8px}`
      // —— 等于在宿主内边距里又套了一层盒子，是观感不统一最直接的原因，故整层去掉。
      '.soul-section{display:flex;flex-direction:column;gap:12px;width:100%;max-width:760px;color:var(--dsw-alias-label-primary)}',
      // 标题：与宿主栏目标题同规格（16px / 500 / lh24，不是 600）
      '.soul-section h3{margin:0;font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.soul-title-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;min-width:0}',
      '.soul-version{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:400;line-height:18px;white-space:nowrap}',
      // 字段：宿主用 12px / 500 / lh18 的字段标签 + 8px 间距
      '.soul-field{margin-bottom:14px;width:100%}',
      // 开关行（.soul-toggle）只负责自己那一行的 padding 与分隔线；紧跟在它后面的
      // 参数组（光轨的颜色 / 速度 / 粗细 / 示例）如果贴住分隔线会显得挤。
      // 这里补 16px —— 与开关行自身的 padding 同一节奏，不另立一套间距。
      '.soul-trail-preview-wrap{margin-top:10px}',
      // 共用外观独立成一节：上方细线把它和「两个开关 + 各自示例」分开，
      // 一眼能看出它不属于其中任何一个开关。
      '.soul-trail-appearance{margin-top:18px;padding-top:14px;border-top:.5px solid var(--dsw-alias-settings-card-stroke)}',
      '.soul-trail-appearance-toggle{display:flex;align-items:center;gap:6px;width:100%;padding:0;border:0;background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:start}',
      '.soul-trail-appearance-caret{flex:none;transition:transform .15s var(--ds-ease-in-out)}',
      '.soul-trail-appearance-toggle[aria-expanded="true"] .soul-trail-appearance-caret{transform:rotate(90deg)}',
      '.soul-trail-appearance-title{font-weight:500}',
      '.soul-trail-appearance-summary{margin-inline-start:auto;display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-trail-appearance-dot{display:inline-block;width:10px;height:10px;border-radius:50%;box-shadow:0 0 0 .5px var(--dsw-alias-settings-card-stroke)}',
      '.soul-trail-appearance-body{margin-top:10px}',
      '.soul-trail-appearance-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);margin:2px 0 10px}',
      '.soul-trail-appearance .soul-field-row{border-bottom:none;padding:8px 0}',
      // 子代理下拉紧跟在开关行之后，与光轨参数组同一节奏
      '.soul-field label{display:block;margin-bottom:8px;font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // 与上面的 label 同形，但用于「没有对应控件」的分组标题（如光轨示例预览）：
      // 那种位置写 <label> 会是一个指向空的标签，语义错误
      '.soul-field-label{display:block;margin-bottom:8px;font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // 控件：边框换宿主卡片描边色、圆角用 sm(8px)，与宿主输入控件一致
      '.soul-field textarea,.soul-field input[type=text]{width:100%;padding:8px 12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;box-sizing:border-box}',
      // 下拉框：**逐值对齐宿主设置页的标准下拉**（`dsh-client-ui-settings-models` 的 `.input`
      // + `.selectInput` 两条规则）：高 32px、.5px border-l4、radius-md、14px/22px、白底、
      // 自绘 12px 箭头（right 12px center）、max-width 240px。
      // appearance:none 之后必须自带箭头 —— 否则在 Chrome 里会变成一个没有任何提示的方框。
      '.soul-field select,.soul-history-retention select,.soul-history-filter select,.soul-bindings-new select,.soul-bindings-select{box-sizing:border-box;appearance:none;height:36px;padding:0 36px 0 14px;border:none;border-radius:var(--dsw-radius-md);background-color:var(--dsw-alias-bg-module-platform);background-image:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2714%27 height=%2714%27 viewBox=%270 0 16 16%27 fill=%27none%27%3E%3Cpath d=%27M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6%27 stroke=%27%2381858C%27 stroke-width=%271%27/%3E%3C/svg%3E");background-position:right 14px center;background-repeat:no-repeat;background-size:14px 14px;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;flex:none;width:auto;max-width:240px}',
      // 悬停与宿主 selector 一致
      '.soul-field select:hover,.soul-history-retention select:hover,.soul-history-filter select:hover,.soul-bindings-new select:hover,.soul-bindings-select:hover{background-color:var(--dsw-alias-interactive-bg-hover)}',
      // 选择型设置行：**左文字、右下拉**（对齐宿主 PreferenceRow 的布局）。
      // 宿主是 `.row{padding:16px 0;border-bottom:.5px solid border-l2;display:flex;align-items:center;gap:8px}`
      // + `.title{font-size:14px;line-height:22px;label-primary}` + `.selector{flex:none}`。
      // 行布局：**左文字（两行）+ 右控件**，对齐宿主 `PreferenceRow` 的 `.row`。
      //
      // 用 grid 而不是 flex —— 两次实测踩到的坑：
      //   ① 宿主 Menu 会在 trigger 外面包一层 span，那层的 display 我们控制不了；
      //      flex 下它若是 inline，`margin-left:auto` 直接无效 ⇒ 右边界参差不齐。
      //   ② `max-width:55%` 在**宽度 auto** 的父级里会塌成很小的值 ⇒ 第一行被压成「高...」。
      // `minmax(0,1fr) auto` 把第二列天然推到右侧（与子元素 display 无关），
      // `minmax(0,1fr)` 保证左侧文字不会被长下拉挤没。
      '.soul-field-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:24px;padding:16px 0;margin-bottom:0;width:100%;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      // 宿主 Menu 的 anchor wrapper 默认是 inline span —— inline 拿不到 grid 的 auto 列宽，
      // justify-self:end 对 inline 无效，触发按钮贴左、右侧留白（用户实测「文字和 chevron
      // 整体贴左，右边框空一大段」）。改 flex 容器 + justify-content:flex-end 推到列右端。
      '.soul-field-row .soul-select-anchor{grid-column:2;display:flex;min-width:0}',
      // 左侧两行：标题（14/22 label-primary）+ 说明（12/18 label-tertiary）。
      // 宿主 PreferenceRow 的 `.rowText / .title / .desc` 就是这套值；我们把原来的
      // ⓘ tooltip 换成可见说明 —— 说明本身就短，藏进 tooltip 反而让人非点不可。
      '.soul-field-row>label{grid-column:1;flex:1;min-width:0;padding-right:48px;margin-bottom:0;display:flex;flex-direction:column;align-items:flex-start;gap:4px;font-size:14px;font-weight:400;line-height:22px;color:var(--dsw-alias-label-primary)}',
      '.soul-field-row-desc{font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      // 堆叠块（自定义指令）：控件占满整行，但标题与上面的选择行同一套规格。
      // 顶部留 16px —— 上一行有 border-bottom，紧贴会让分隔线压在标题上。
      '.soul-field-stacked{padding-top:16px;margin-bottom:0}',
      '.soul-field-stacked>label{display:flex;flex-direction:column;align-items:flex-start;gap:4px;margin-bottom:8px;font-size:14px;font-weight:400;line-height:22px;color:var(--dsw-alias-label-primary)}',
      // 上限用固定 px（不用百分比）：auto 宽度的父级里百分比会塌。
      // 自绘下拉的触发按钮：逐值对齐宿主 PreferenceRow 的 `.selector`
      // （36 / border:none / padding 0 14 / radius-md / bg-module-platform / 14-22）。
      // 用后代选择器而不是 `>`：宿主 Menu 会在 trigger 外面包一层 span（anchor wrapper），
      // 结构不再是「行 → select」。
      ".soul-select-trigger{box-sizing:border-box;display:inline-flex;align-items:center;gap:12px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;flex:none;width:auto;text-align:left}",
      ".soul-select-trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".soul-select-trigger:disabled{opacity:.6;cursor:default}",
      "// 下拉框里选中项文本：flex:1 让它撑满按钮剩余空间，text-align:right 把文字推到",
      "// chevron 旁边、右边框处 —— 否则内容比 min-width 窄时（如「中文」两个字），flex-start",
      "// 会把它留在左侧，右侧留一大片空白（用户实测）。",
      ".soul-select-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".soul-select-chevron{flex:none}",
      // 设置行里的下拉：限宽，避免长选项把左侧标题挤没
      "// trigger 填满 wrapper：label(flex:1) 把文字推到左、chevron 顶到右，右侧不空白。",
"// 宿主 wrapper 是 inline span，trigger 不占满时 justify-self 无效 ⇒ 右侧留白。",
".soul-field-row .soul-select-trigger{width:100%;min-width:120px;max-width:280px}",
      ".soul-history-retention .soul-select-trigger,.soul-history-filter .soul-select-trigger{min-width:112px}",
      ".soul-bindings-new .soul-select-trigger{min-width:120px}",
      '.soul-field select option{color:var(--dsw-alias-label-primary)}',
      '.soul-section{color-scheme:light}',
      'body[data-ds-dark-theme] .soul-section{color-scheme:dark}',
      '.soul-field select{color-scheme:light}',
      'body[data-ds-dark-theme] .soul-field select{color-scheme:dark}',
      '.soul-field textarea{min-height:120px;resize:vertical}',
      '.soul-field textarea.soul-textarea-sm{min-height:72px}',
      // 折叠分组＝宿主卡片：.5px 描边 + card-fill + radius-xl + overflow hidden
      // 刻意不用 overflow:hidden 裁子元素圆角：那会把「向上弹出」的 .soul-hint-tip
      // 在跨出分组上边界时切掉顶部（实测复现：Agent 工具分组的提示是该分组第一个
      // 元素，上方只有 14px 内边距，而提示高约 60px，必然越界被裁）。
      // 改为给触发器补顶圆角，让 hover 背景自己贴合 —— 视觉等价且不裁剪。
      '.soul-accordion{margin:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}',
      '.soul-accordion-open{position:relative;z-index:20}',
      // 顶圆角补偿：容器不再裁剪，触发器的 hover 背景需自己贴合外层圆角
      // （半径为外层圆角减去 0.5px 边框）。展开时底边保持直角，与 body 的分隔线相接。
      '.soul-accordion-trigger{display:flex;align-items:center;width:100%;min-height:44px;gap:10px;padding:10px 14px;border:0;border-radius:calc(var(--dsw-radius-xl) - .5px) calc(var(--dsw-radius-xl) - .5px) 0 0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background-color .15s ease}',
      // 保存模型徽标：折叠时也看得见「需点保存 / 即时生效」，不让两套模型靠用户自己猜
      '.soul-accordion-badge{flex:none;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}',
      '.soul-accordion-trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-accordion-title{flex:0 0 auto;font-size:14px;font-weight:500;line-height:22px}',
      '.soul-accordion-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:400;line-height:18px}',
      '.soul-accordion-icon{flex:0 0 18px;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;text-align:center}',
      // 收起态只有触发器一个子元素 ⇒ 四角都要圆（展开态由上面的顶圆角规则负责）
      '.soul-accordion:not(.soul-accordion-open) .soul-accordion-trigger{border-radius:calc(var(--dsw-radius-xl) - .5px)}',
      // 折叠标题旁的问号提示已取消（说明改放展开区内的 .soul-note）：
      // head 层随之删除 —— 触发器恢复成 section 的直接子元素，无需 flex 包裹。
      '.soul-accordion-body{padding:14px;border-top:.5px solid var(--dsw-alias-settings-card-stroke);background:transparent}',
      '.soul-field select:focus,.soul-field textarea:focus,.soul-field input[type=text]:focus{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, transparent)}',
      // 开关行：对照宿主的 DeveloperToolsRow（设置 → 通用设置 的偏好行）
      //   · justify-content:space-between + align-items:center + gap:24px + padding:16px 0
      //   · 行底 .5px 分隔线；最后一行的分隔线由 :last-child 去掉（宿主由
      //     GeneralSection 的 [data-slot] > :last-child 规则做同样的事）
      '.soul-toggle{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.soul-toggle:last-child{border-bottom:none}',
      '.soul-toggle-text{min-width:0}',
      '.soul-toggle label.soul-toggle-title{display:block;margin:0;font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.soul-toggle-desc{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // ── 开关（switch）形态 ──
      //
      // 用户要求：「设置页个性化 所有 checkbox 改用 switch 和宿主样式统一」。
      // 做法是**只重绘原生 input[type=checkbox]**（appearance:none），不改 JSX：
      //   · 无障碍语义不变 —— 仍是 checkbox，键盘 / 读屏 / 表单序列化全部照旧；
      //   · 一处 CSS 覆盖全部开关，不会漏掉某个漏改的 JSX；
      //   · 颜色全部取宿主 token（Theme 的 listTokens 已核对存在），深浅主题自动跟随。
      // 尺寸 36×20，圆点 16px、内边距 1.5px ⇒ 打开时右移 16px 正好贴右边缘。
      '.soul-toggle input[type="checkbox"]{appearance:none;-webkit-appearance:none;box-sizing:border-box;flex:none;width:36px;height:20px;margin:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:color-mix(in srgb, var(--dsw-alias-label-secondary) 22%, transparent);position:relative;cursor:pointer;transition:background-color .15s ease,border-color .15s ease}',
      '.soul-toggle input[type="checkbox"]::after{content:"";position:absolute;top:1.5px;left:1.5px;box-sizing:border-box;width:16px;height:16px;border:.5px solid var(--dsw-alias-border-l2);border-radius:50%;background:var(--dsw-alias-label-primary);transition:transform .15s ease}',
      '.soul-toggle input[type="checkbox"]:checked{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.soul-toggle input[type="checkbox"]:checked::after{transform:translateX(16px);background:var(--dsw-alias-bg-base)}',
      '.soul-toggle input[type="checkbox"]:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.soul-toggle input[type="checkbox"]:disabled{opacity:.4;cursor:default}',
      '@media (prefers-reduced-motion:reduce){.soul-toggle input[type="checkbox"],.soul-toggle input[type="checkbox"]::after{transition:none}}',
      '.soul-section-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}',
      // 危险描边按钮：照抄宿主设置-模型页的删除确认按钮（Button variant="outline" + .deleteConfirm）。
      // 宿主 outline 按钮的描边走 box-shadow 并读 --dsh-button-outline-color 变量，因此改这个变量
      // 而不是直接写 border-color（写 border 会被 inset box-shadow 盖住）。
      '.soul-button-danger:not(:disabled){--dsh-button-outline-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.soul-button-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}',
      // 分区内的一句口径说明（如「这一组改动即时生效」）：次要色、12/18，与弹层说明同源
      '.soul-field-note{margin-bottom:12px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 非法中间态的就地提醒（如十六进制色值没写完）：用文字色而非 .soul-error 那个
      // 带背景的面板 —— 那是给「请求失败了」留的，这里只是「还没写完」。
      '.soul-field-warn{margin-top:6px;color:var(--dsw-alias-state-warn-primary);font-size:12px;line-height:18px}',
      // 允许换行、不裁切。
      //
      // 为什么容器必须让文字换行（而不只是放宽 max-width）：
      // · white-space:nowrap 让整串强制一行 —— 输入框左侧空间有限，必然溢出；
      // · overflow:hidden 把溢出部分**直接裁掉** —— 这就是「展示不全」的直接原因。
      //
      // max-width:min(100%, 22em) 给个上限：太长的自定义预设名不至于把整条输入框撑开。
      //
      // 视觉规格与宿主输入框左侧的权限下拉（ui-permission-presets 的
      // PermissionSelect .trigger）**逐条对齐**：无描边、28px 高、13/20 字号行高、
      // 500 字重、次要色文字、左 8 右 4 内边距、radius-sm 圆角；hover 只换底色
      // （interactive-bg-hover），键盘聚焦用宿主同一条焦点环表达式。
      //
      // 为什么去掉描边与扫光：同一排的 + / 权限 / 计划都是**无边框透明按钮**，
      // 只有底色变化。带 0.5px 描边 + 红/绿扫光的按钮夹在中间，一眼就是「别的东西」。
      // 也不写 font-family / 不再用 font:inherit —— 宿主那个 chip 就没设字体族，
      // 用的是按钮默认字体；`inherit` 反而会把它拉开成正文的字体。
      //
      // 保留的：宽度上限（自建预设名最长 30 字，不限宽会撑破输入框）与允许换行
      // （窄容器下宁可两行，也不要省略号 —— 0.9.0-g 的诉求）。
      '.soul-quick-toggle{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0;max-width:min(100%,22em);min-height:28px;padding:0 4px 0 8px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;cursor:pointer;white-space:normal}',
      '.soul-quick-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-quick-toggle:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))}',
      '.soul-quick-toggle:disabled{cursor:wait;opacity:.6}',
      // 圆点的左右各留 3.5px：宿主 chip 的图标槽是 14px（左内边距 8 + 图标 + 间距 4），
      // 7px 的圆点居中放进去后，文字起点同样是 26px —— 两个 chip 的字才能在视觉上对齐。
      '.soul-quick-toggle-dot{width:7px;height:7px;flex:0 0 7px;margin:0 3.5px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}',
      '.soul-quick-toggle[data-enabled="true"] .soul-quick-toggle-dot{background:var(--dsw-alias-state-success-primary);animation:soul-status-pulse 1.8s ease-in-out infinite}',
      // 保存失败：文字转红（这个按钮本来就没描边），小圆点转红并停止脉冲
      // （按钮文案不变，故必须靠颜色 + title/aria-label 反馈）
      // 注意：--dsw-alias-label-error **在宿主主题里不存在**（实测 var() 回退成继承色＝黑），
      // 宿主表达错误色统一用 --dsw-alias-state-error-primary，这里一并纠正。
      '.soul-quick-toggle[data-failed="true"]{color:var(--dsw-alias-state-error-primary)}',
      '.soul-quick-toggle[data-failed="true"] .soul-quick-toggle-dot{background:var(--dsw-alias-state-error-primary);animation:none}',
      '@keyframes soul-status-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--dsw-alias-state-success-primary) 35%,transparent);opacity:.75}50%{box-shadow:0 0 0 4px color-mix(in srgb,var(--dsw-alias-state-success-primary) 0%,transparent);opacity:1}}',
      '@media (prefers-reduced-motion:reduce){.soul-quick-toggle[data-enabled="true"] .soul-quick-toggle-dot{animation:none}}',
      // 待确认提议卡：审批通道缺席时替代手敲 /soul confirm，只在有提议时出现
      '.soul-proposal{display:flex;flex-direction:column;gap:6px;max-width:min(100%,32em);padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}',
      '.soul-proposal-head{display:flex;align-items:center;gap:8px;font-weight:600}',
      '.soul-proposal-note{color:var(--dsw-alias-label-secondary)}',
      '.soul-proposal-rows{display:flex;flex-direction:column;gap:4px}',
      '.soul-proposal-row{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}',
      '.soul-proposal-field{flex:none;color:var(--dsw-alias-label-secondary)}',
      '.soul-proposal-from{color:var(--dsw-alias-label-tertiary);text-decoration:line-through}',
      '.soul-proposal-to{color:var(--dsw-alias-brand-primary);overflow-wrap:anywhere}',
      '.soul-proposal-actions{display:flex;align-items:center;gap:8px;margin-top:2px}',
      '.soul-proposal-error{color:var(--dsw-alias-state-error-primary)}',
      // —— 会话 header 的人设标签（0.9.0-h）——
      //
      // 规格抄宿主的 AgentPresetLabel（同一位置的「创造模式」标签）——
      // 但**底色 token 换掉了**：它用的 --dsw-alias-fill-tsp-secondary 在宿主主题里
      // **没有定义**（只被那个包自己引用，var() 会静默回退），抄过来就是抄一个失效值。
      // 这里用真实存在的 --dsw-alias-bg-module-platform。
      // 22px 高、次要底色、圆角、小字、inline-flex。
      // 宿主在窄容器时会把 header 标签隐藏（@container (width<=540px)），
      // 我们跟着做 —— 空间不够时宁可不显示，也不要挤坏标题行。
      '.soul-session-persona-label{display:inline-flex;align-items:center;gap:6px;max-width:min(100%,320px);height:22px;padding:0 8px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:22px;white-space:nowrap;overflow:hidden}',
      // hero 区（新会话行）的落点：与邻居（工作区 chip / 创造模式）同一行右对齐。
      // flex:none 防止被 chip 的 flex 收缩挤扁。
      '.soul-session-persona-label[data-in-hero="true"]{flex:none}',
      '.soul-session-persona-label-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 图标：与文字同色但略淡（图标是标识，文字是主信息）
      '.soul-session-persona-label-icon{flex:none;opacity:.75}',
      // 运行中的侧栏会话行。四件事，但只有一个「动」的：
      //   ① 行首标记：形状可选（ring / arc / spark / dot），单色 mask + 光轨色
      //   ② 整行 7% wash + 标题加粗 —— 静态，负责扫读
      //   ③ 一圈 1px 流光边框 —— 唯一在动的东西
      //
      // 宿主那个「运行中」指示器用 **visibility:hidden** 藏起来：保留它的 16px 占位，
      // 行内布局不跳。不删 DOM —— 宿主给它挂了 ref，删掉会让那段逻辑指向不存在的节点。
      //
      // ⚠️ 选择器**不带标签名**（`[data-state="ongoing"]` 而不是 `svg[data-state="ongoing"]`）：
      // DSH 0.2.x 那个指示器是 `<svg>`（StateDot 直接画环），0.3.0 换成了
      // `<span data-state="ongoing">` + 两层 span 的 CSS 旋转（primitives 的 OngoingLoader，
      // 走 useOngoingLoaderClock）。带 `svg` 前缀的规则在 0.3.0 上**一条都不命中** ——
      // 宿主的转圈不会被藏起来，我们的标记和它并排出现两个指示器。
      //
      // 全部规则挂在 [data-soul-run="on"] 下；第二个锚点 [data-soul-run-row="on"] 是给
      // 设置页那张对比图的（自身属性，不靠祖先 —— 见 C139 的注释）。
      '[data-soul-run="on"] [data-row-key^="session:"] [data-state="ongoing"],[data-soul-run-row="on"] [data-state="ongoing"]{width:16px;height:16px;visibility:hidden}',
      '[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"]),[data-soul-run-row="on"]:has([data-state="ongoing"]){position:relative;background-image:linear-gradient(color-mix(in srgb,var(--soul-trail-color,#679EFE) 7%,transparent),color-mix(in srgb,var(--soul-trail-color,#679EFE) 7%,transparent))}',
      '[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"])>span:nth-child(2),[data-soul-run-row="on"]:has([data-state="ongoing"])>span:nth-child(2){font-weight:600}',
      // —— 行首标记 ——
      //
      // 形状与动画都从两个变量来，所以「换形状」只是换变量，规则只有一条。
      // 用伪元素而不是 svg 自己的 background：SVG 根元素上画背景在浏览器间行为不一致，
      // 伪元素则是纯粹的 CSS 盒，可控。位置对齐宿主的缩进（工作区嵌套会变）。
      '[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"])::before,[data-soul-run-row="on"]:has([data-state="ongoing"])::before{content:"";position:absolute;inset-inline-start:calc(8px + var(--dsh-workspace-indent,0px));inset-block-start:0;inset-block-end:0;width:16px;height:16px;margin-block:auto;background-color:var(--soul-trail-color,#679EFE);filter:drop-shadow(0 0 4px color-mix(in srgb,var(--soul-trail-color,#679EFE) 55%,transparent));-webkit-mask-image:var(--soul-run-mask);mask-image:var(--soul-run-mask);-webkit-mask-size:contain;mask-size:contain;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;pointer-events:none;animation:var(--soul-run-mark-anim)}',
      // 形状定义：默认 arc（宿主原样就是缺口环，选它等于「放大 + 染色」）。
      ':root{--soul-run-mask:url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%3E%3Ccircle%20cx=%278%27%20cy=%278%27%20r=%276.5%27%20fill=%27none%27%20stroke=%27%23fff%27%20stroke-width=%272%27%20stroke-dasharray=%2730%2011%27%20stroke-linecap=%27round%27/%3E%3C/svg%3E");--soul-run-mark-anim:soul-run-mark-spin 1.5s linear infinite}',
      ':root[data-soul-run-shape="ring"]{--soul-run-mask:url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%3E%3Ccircle%20cx=%278%27%20cy=%278%27%20r=%276.5%27%20fill=%27none%27%20stroke=%27%23fff%27%20stroke-width=%272%27/%3E%3C/svg%3E");--soul-run-mark-anim:soul-run-mark-pulse 1.6s ease-in-out infinite}',
      ':root[data-soul-run-shape="spark"]{--soul-run-mask:url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%2711.6%2011.6%2012.8%2012.8%27%3E%3Cpath%20d=%27M18%2011.6C18.52%2015.15%2020.85%2017.48%2024.4%2018C20.85%2018.52%2018.52%2020.85%2018%2024.4C17.48%2020.85%2015.15%2018.52%2011.6%2018C15.15%2017.48%2017.48%2015.15%2018%2011.6Z%27%20fill=%27%23fff%27/%3E%3C/svg%3E");--soul-run-mark-anim:soul-run-mark-spark 7s linear infinite}',
      ':root[data-soul-run-shape="dot"]{--soul-run-mask:url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%3E%3Ccircle%20cx=%278%27%20cy=%278%27%20r=%275%27%20fill=%27%23fff%27/%3E%3C/svg%3E");--soul-run-mark-anim:soul-run-mark-dot 1.6s ease-in-out infinite}',
      '@keyframes soul-run-mark-spin{to{transform:rotate(360deg)}}',
      '@keyframes soul-run-mark-spark{to{transform:rotate(360deg)}}',
      '@keyframes soul-run-mark-pulse{0%,100%{opacity:.55}50%{opacity:1}}',
      '@keyframes soul-run-mark-dot{0%,100%{transform:scale(.72);opacity:.55}50%{transform:scale(1);opacity:1}}',
      // —— 流光边框（用 ::after，::before 让给标记）——
      '@property --soul-run-angle{syntax:"<angle>";inherits:false;initial-value:0deg}',
      '@supports (mask-composite:exclude){[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"])::after,[data-soul-run-row="on"]:has([data-state="ongoing"])::after{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;background:conic-gradient(from var(--soul-run-angle),transparent 0deg,color-mix(in srgb,var(--soul-trail-color,#679EFE) 35%,transparent) 46deg,var(--soul-trail-color,#679EFE) 74deg,color-mix(in srgb,var(--soul-trail-color,#679EFE) 35%,transparent) 102deg,transparent 148deg);-webkit-mask:linear-gradient(rgb(0 0 0) 0 0) content-box,linear-gradient(rgb(0 0 0) 0 0);-webkit-mask-composite:xor;mask:linear-gradient(rgb(0 0 0) 0 0) content-box,linear-gradient(rgb(0 0 0) 0 0);mask-composite:exclude;animation:soul-run-orbit var(--soul-run-duration,4.8s) linear infinite}}',
      '@keyframes soul-run-orbit{to{--soul-run-angle:360deg}}',
      // 减少动态效果：标记停、边框改成整圈淡描边（仍看得出「在跑」）。
      '@media (prefers-reduced-motion:reduce){[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"])::before,[data-soul-run-row="on"]:has([data-state="ongoing"])::before{animation:none;opacity:1}[data-soul-run="on"] [data-row-key^="session:"]:has([data-state="ongoing"])::after,[data-soul-run-row="on"]:has([data-state="ongoing"])::after{animation:none;background-image:none;background-color:color-mix(in srgb,var(--soul-trail-color,#679EFE) 55%,transparent)}}',
      // 侧栏会话行 hover 面具徽标（0.9.0-ab）：与行内其它 hover 按钮对齐
      '.soul-sidebar-persona-badge{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-sidebar-persona-badge-icon{display:block}',
      // hover 信息卡里的「人设」一行（0.9.0-al）：逐项对齐宿主同槽位住户
      // （ui-schedule SessionScheduleHover 的 .task / .taskIcon / .taskName / .taskTiming）：
      //   .task{display:flex;align-items:flex-start;gap:8px;min-width:0}
      //   .taskIcon{color:#cfd3d6;flex:none;height:16px;display:inline-flex}
      //   .taskName{color:#fff;font-size:12px;line-height:16px}
      //   .taskTiming{color:#cfd3d6;font-size:12px;line-height:16px}
      //
      // ⚠️ 这里必须用**不随主题翻转的 static 色**，不能用 --dsw-alias-* 主题 token：
      // 宿主的 hover 卡片永远是深色的（它的 #fff / #cfd3d6 也是写死的），
      // 而 alias token 会随主题翻转 —— 浅色主题下是深色值，照搬就成了深字压深底。
      // #fff = bluish-00、#cfd3d6 = bluish-300（静态色板里的同值项，见 ui-theme）。
      '.soul-hover-persona{display:flex;align-items:flex-start;gap:8px;min-width:0}',
      '.soul-hover-persona-icon{flex:none;display:inline-flex;align-items:center;height:16px;color:var(--dsw-static-neutral-bluish-300)}',
      '.soul-hover-persona-label{flex:none;color:var(--dsw-static-neutral-bluish-300);font-size:12px;line-height:16px}',
      '.soul-hover-persona-name{min-width:0;color:var(--dsw-static-neutral-bluish-00);font-size:12px;line-height:16px;overflow-wrap:break-word}',

      // ==================== 侧栏「Soul 人设总览」面板（0.9.0-ap）====================
      //
      // **字号一律走宿主的类型阶梯**（从 dsh-web-frontend 的 index CSS 实测出来的）：
      //   16 / 600 / 24  —— 页面标题（_wordmark_、_title_o6lrb_）
      //   14 / 600 / 22  —— 卡片内标题（_failedTitle_）
      //   13 / 500 / 1.5 —— 行标签、列表项标题（_label_bjqpo_）
      //   12 / 400 / 1.6 —— 说明文字（_help_bjqpo_）
      //   11 / 500 / 17  —— 标签胶囊、分组小标题（_tag_、_heading_121p8_）
      //
      // 两条踩过的坑：
      //   1) 宿主 body 不设 font-size，所以**任何没写字号的行都继承 16px** ——
      //      工作区名与会话名曾因此比周围大一圈，看起来「字体不统一」。
      //      现在在 .soul-ov 上定基准 13px/1.5，逐条再显式声明。
      //   2) 字重最重只到 600：宿主没有 700（正文 400、行标签 500、标题 600）。
      // 滚动区：只负责「内容超出时能滚」，高度上限由组件按祖先实际高度设置。
      // overscroll-behavior:contain —— 滚到底时不把滚动传给外层（避免整页跟着弹）。
      '.soul-ov-scroll{overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;flex:1 1 auto;min-height:0}',
      '.soul-ov{display:flex;flex-direction:column;gap:12px;max-width:var(--dsh-chat-content-width,760px);width:100%;margin:0 auto;padding:20px 24px 32px;box-sizing:border-box;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}',
      '.soul-ov-head{display:flex;align-items:center;gap:8px;margin-bottom:4px}',
      '.soul-ov-title-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:var(--dsw-alias-label-secondary);flex:none}',
      '.soul-ov-title{margin:0;font-size:16px;line-height:24px;font-weight:600}',
      '.soul-ov-sub{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px;margin-left:auto}',
      // 区块卡片
      '.soul-ov-card{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);padding:14px 16px}',
      '.soul-ov-card-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}',
      '.soul-ov-card-head h3{margin:0;font-size:14px;line-height:22px;font-weight:600}',
      '.soul-ov-count{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px}',
      '.soul-ov-spacer{margin-left:auto}',
      // 当前生效：插画 + 名称 + 特质
      '.soul-ov-current{display:flex;align-items:flex-start;gap:12px}',
      '.soul-ov-art{width:64px;height:64px;flex:none;border-radius:var(--dsw-radius-xl);overflow:hidden;border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-ov-art img{display:block;width:100%;height:100%;object-fit:cover}',
      '.soul-ov-art-fallback{width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}',
      '.soul-ov-cur-body{flex:1;min-width:0}',
      '.soul-ov-cur-name{display:flex;align-items:center;gap:8px;font-size:14px;line-height:22px;font-weight:600}',
      '.soul-ov-scope{font-size:11px;line-height:17px;font-weight:500;padding:0 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}',
      '.soul-ov-traits{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px;margin-top:2px}',
      // 级联：工作区 → 会话
      '.soul-ov-tree{display:flex;flex-direction:column;gap:1px}',
      // 行：13/500 —— 与宿主列表项标签同规格
      '.soul-ov-ws{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:var(--dsw-radius-sm);cursor:pointer;background:transparent;border:none;font:inherit;font-size:13px;line-height:1.5;color:inherit;text-align:left;width:100%}',
      '.soul-ov-ws:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-ov-ws[data-invalid="true"]{box-shadow:inset 2px 0 0 var(--dsw-alias-state-error-primary)}',
      '.soul-ov-ws[data-invalid="true"]:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}',
      '.soul-ov-caret{width:14px;height:14px;flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease;display:flex;align-items:center;justify-content:center}',
      '.soul-ov-ws[aria-expanded="true"] .soul-ov-caret{transform:rotate(90deg)}',
      // 名字与路径竖排一组：路径不与右侧胶囊抢宽度（否则两者都会被挤成 0）
      '.soul-ov-ws-main{display:flex;flex-direction:column;gap:1px;flex:1 1 0%;min-width:0;width:100%}',
      '.soul-ov-ws-title{display:block;width:100%;min-width:0;font-size:13px;line-height:1.5;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ov-ws-path{display:block;width:100%;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ov-arrow{color:var(--dsw-alias-label-tertiary);flex:none}',
      // 胶囊：11/500 —— 与宿主 _tag_ 同规格
      '.soul-ov-pill{display:inline-flex;align-items:center;flex:0 1 auto;min-width:0;max-width:220px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font-size:11px;line-height:17px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ov-pill-inherit{background:transparent;border:.5px dashed var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}',
      '.soul-ov-pill-bad{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}',
      '.soul-ov-ws-count{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;flex:none;white-space:nowrap}',
      '.soul-ov-ws-active{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;flex:none;white-space:nowrap;min-width:64px;text-align:right}',
      // 会话子行：标题 13/400，元信息 11 —— 侧栏会话行就是这个层级
      '.soul-ov-sessions{display:flex;flex-direction:column;gap:1px;margin:0 0 4px 22px}',
      '.soul-ov-session{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary)}',
      // hover 反馈只给**可点**的行：给不可点的行加 hover 等于承诺一个做不到的动作。
      '.soul-ov-session-openable{cursor:pointer}',
      '.soul-ov-session-openable:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      // 键盘焦点：inset 描边，不撑开行高
      '.soul-ov-session-openable:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.soul-ov-dot{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-border-l3);flex:none}',
      '.soul-ov-dot-override{background:var(--dsw-alias-brand-primary)}',
      '.soul-ov-session-name{min-width:0;flex:1;font-size:13px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}',
      '.soul-ov-session-persona{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);flex:none;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ov-session-src{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);flex:none}',
      '.soul-ov-session-src-override{color:var(--dsw-alias-brand-primary);font-weight:500}',
      '.soul-ov-session-sources{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 6px;padding:0 8px 5px 26px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-ov-session-sources-label{flex:none}',
      '.soul-ov-source-chip{padding:0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);white-space:nowrap}',
      // 预设库：只读名字胶囊
      '.soul-ov-lib{margin-top:8px}',
      '.soul-ov-lib-title{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-weight:500;margin-bottom:6px}',
      '.soul-ov-lib-names{display:flex;flex-wrap:wrap;gap:6px}',
      '.soul-ov-lib-name{padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px;font-weight:500}',
      '.soul-ov-lib-name-builtin{background:transparent;border:.5px dashed var(--dsw-alias-border-l3);color:var(--dsw-alias-label-tertiary)}',
      // 说明与指引：12/1.6 —— 宿主 _help_ 同规格
      '.soul-ov-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px;margin:0 0 8px}',
      '.soul-ov-note{margin-top:8px;padding:8px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px}',
      '.soul-ov-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px}',
      // 空会话开关：次要文字按钮，hover 变主色 —— 与宿主的次要操作同规格
      // 骨架：静态浅色块，不用动画（宿主也不给这类列表加 shimmer，
      // 一闪一闪反而更抓注意力）
      '.soul-ov-skeleton{display:block;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-ov-skeleton-title{width:120px;height:18px;margin:3px 0}',
      '.soul-ov-skeleton-line{height:12px;margin:8px 0}',
      '.soul-ov-skeleton-short{width:45%}',
      // 只给读屏的文本
      '.soul-ov-visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
      // 就地改绑：预设胶囊列表，缩进到工作区名下方
      // 「使用（全局）▾」按钮：卡片标题右侧的次要操作，hover 才明显
      // 「使用（全局）▾」按钮：完全对齐宿主 Button 的 `sm + outline` 变体。
      //
      // 规格取自宿主 Button.module.css（hash `_1rv3m_`）：
      //   基础  border:none; border-radius:radius-md; font-size:14px; line-height:22px;
      //         color:label-primary; background:transparent; padding:0 14px; gap:4px
      //   sm    height:28px; font-size:12px; line-height:18px; padding:0 10px;
      //         border-radius:radius-sm
      //   outline  border:.5px solid border-l3; background:transparent
      //         hover  interactive-bg-hover
      //   ghost    hover interactive-bg-hover; active interactive-bg-active
      //   disabled cursor:not-allowed; opacity:.4
      //
      // 为什么选 outline 而不是 ghost：ghost 无边框，第一版就是因为「太轻」
      // 导致用户找不到按钮。outline 有 .5px 边框，既符合宿主规格又保证可辨。
      //
      // 唯一偏离宿主的是 margin-left:auto —— 那是本卡片标题行的右对齐需要，
      // 与按钮自身规格无关。
      '.soul-ov-switch{box-sizing:border-box;flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;margin-left:auto;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-ov-switch:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-ov-switch:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-ov-switch:disabled{cursor:not-allowed;opacity:.4}',
      '.soul-ov-picker{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 0 6px 22px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-ov-picker-label{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px;font-weight:500}',
      '.soul-ov-picker-item{flex:none;max-width:180px;padding:1px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:17px;font-weight:500;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ov-picker-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}',
      // 当前绑定的那个：实心底 + 主色字，一眼看出「现在指向它」
      '.soul-ov-picker-item-current{border-color:transparent;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-brand-primary)}',
      '.soul-ov-picker-item:disabled{cursor:default;opacity:.6}',
      '.soul-ov-picker-empty{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px}',
      '.soul-ov-picker-error{flex-basis:100%;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:17px}',
      // 空会话开关：用 label-secondary 而不是 tertiary。
      // 实测（CDP + alpha 合成，真实宿主 token）：
      //   tertiary  亮 3.71 / 暗 6.53 —— 亮色低于 WCAG AA 的 4.5
      //   secondary 亮 5.0+ / 暗 更高 —— 达标
      // 它是**可交互控件**（不是装饰文字），对比度要求比次要说明更高。
      // 跳转失败提示：紧凑一行，红字 + 淡红底 + 关闭按钮
      '.soul-ov-open-error{display:flex;align-items:center;gap:8px;margin:0 0 8px;padding:6px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:19px}',
      '.soul-ov-open-error-close{flex:none;margin-left:auto;padding:0 4px;border:none;background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer;opacity:.7}',
      '.soul-ov-open-error-close:hover{opacity:1}',
      // ── 引用作为上下文 ──
      // 动作行按钮：走宿主 sm 档（28 / 12 / 18 / radius-sm / border-l3），
      // 与插件里其它按钮同规格 —— C86 的档位审计会自动检查它。
      // 历史里「这条消息带了引用」的胶囊。不可点，所以不设 height ——
      // C86 的档位审计以「有 px 高度 + 字号 + pointer」判定按钮，这里刻意避开，
      // 因为它只是标注而非控件。
      // 胶囊：position:relative 供 tooltip 定位；cursor:help 提示「这里有说明」。
      '.soul-quote-sent{position:relative;align-self:flex-end;margin-left:auto;box-sizing:border-box;display:block;width:fit-content;max-width:100%;cursor:help;padding:2px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;cursor:default}',

      // 浮动按钮：胶囊 + 阴影，像系统级浮层。
      // 注意它**没有边框** —— C86 的档位判据会把「无边框」认作文字链接而跳过，
      // 这正是我们要的：浮层按钮不受正文按钮档位约束，尺寸由浮层语境决定。
      // 引用原文 tooltip：hover 立即出现（原生 title 有约 1s 延迟且不可控）。
      // white-space:pre-wrap 让 .join("\n\n") 的换行真的生效。
      // 队列项上的「含引用」标记：紧挨按钮区，用三级色不抢视线。
      '.soul-queue-quote-mark{flex:none;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);white-space:nowrap;margin-right:2px}',

      '.soul-quote-sent-tip{display:none;position:absolute;bottom:100%;right:0;z-index:1000;margin-bottom:6px;width:calc((var(--dsh-chat-content-width, 600px) + 32px) / 2);max-width:calc(100vw - 32px);box-sizing:border-box;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);line-height:1.5;white-space:pre-wrap;word-break:break-word}',
      '.soul-quote-sent:hover .soul-quote-sent-tip{display:block}',

      '.soul-quote-float{position:fixed;z-index:2147483000;display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 14px;border:none;border-radius:999px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;box-shadow:0 2px 12px rgba(0,0,0,.18);white-space:nowrap}',
      // ⚠️ hover **不能**写成 `background:interactive-bg-hover`：
      // 那会把不透明的 module-platform 底换成 5% 透明色 ⇒ 下层文字直接透出来，
      // 看起来就像「按钮层级变低、被文字盖住」（用户实测反馈）。
      // 正确做法：保留 background-color，只叠一层 background-image ——
      // `background-image` 不重置 `background-color`，底仍是不透明的。
      '.soul-quote-float:hover{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover))}',
      '.soul-quote-float:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      // 浮层：与宿主的「目标 / 队列」同区，视觉上贴齐它们（细边框 + 圆角 + 模块底色）
      // 引用浮层：**直接照搬宿主队列消息 (QueueDock) 的度量**，不是"照着看起来像"那样仿。
      //
      // 关键发现：宿主的对齐根本不是 JS 测量，而是三个 CSS 变量 ——
      //
      //   width:      calc(100% - side-clearance*2 - dock-inset*2)
      //   max-width:  calc(composer-card-max-width - dock-inset*2)
      //   margin:     0 auto calc(0px - stack-gap - 3px)
      //   padding:    0 dock-inset
      //
      // （来源：dsh-client-ui-conversation 的 QueueDock.module.css，hash 前缀 F07MqG_）
      //
      // 这解释了为什么我前六版用 JS 量 getBoundingClientRect 都不稳：
      // 宿主的宽度是**布局算出来的**，可以随窗口自适应、无需监听 resize；
      // 而 JS 方案永远在追一个"已经过了时"的数字。
      //
      // 负的 margin 是让 dock 与下方输入框卡片视觉上贴合（宿主原样如此）。
      '.soul-quote-dock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto calc(0px - var(--dsh-composer-stack-gap) - 3px);padding:0 var(--dsh-composer-dock-inset);flex:none}',
      // panel：与队列面板同款上圆角（它和输入框卡片是"上盖"关系）
      // panel 只负责"壳"：圆角、裁剪、层叠上下文。**背景与边框由伪元素画**。
      //
      // 这是宿主的做法（QueueDock.module.css）：
      //   panel:before → z-index:-1 + inset:0 + border-radius:inherit → 背景
      //   panel:after  → 同样的盒 + border，但 border-bottom:none
      //
      // 为什么不用 narrative 的 background/border 直接写在 panel 上：
      //   背景在 :before 里才能真正垫在内容下面（配合 isolation:isolate 把
      //   负 z-index 关在 panel 内）；边框在 :after 里画成覆盖层，
      //   才能在**底边留空**，让这张卡看起来是从输入框卡片里"长"出来的。
      '.soul-quote-panel{isolation:isolate;border-radius:var(--dsw-radius-lg) var(--dsw-radius-lg) 0 0;width:100%;padding:2px 0;position:relative;overflow:hidden}',
      '.soul-quote-panel::before{z-index:-1;border-radius:inherit;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);content:"";pointer-events:none;position:absolute;inset:0}',
      '.soul-quote-panel::after{border:.5px solid var(--dsw-alias-border-l1);border-bottom:none;border-radius:inherit;content:"";pointer-events:none;position:absolute;inset:0}',
      // 排队消息存在时，取消引用卡的上圆角 —— 两段上圆角叠在一起，峰与峰之间会露缝。
      //
      // ⚠️ 第一版写的是 `:has(> [data-queue-dock]) ~ * .soul-quote-panel`，**没有生效**。
      //   它要求「某个元素的直接子项里有 queue，且该元素是我的兄弟」—— 也就是
      //   队列与引用卡之间**隔着一层包装元素**。而实际的槽位渲染里两者是**直接兄弟**
      //   （同一父级下的两个子项），这条规则永远匹配不到。
      //
      // 现在用更宽的形式：[data-queue-dock] 之后**任意兄弟**（不论中间有几层包装）
      // 里的 panel。这样无论宿主给不给槽位加 wrapper 都能命中。
      //
      // 只用兄弟关系、不用 :has()：`~` 是几十年的老特性，不受浏览器版本影响。
      //
      // 只在 queue 存在时生效：单独存在时仍保留上圆角，否则顶部会是一个突兀的直角。
      // 圆角去掉后 panel::after 的 border-radius:inherit 也会跟着变 0，边框不会错位。
      '[data-queue-dock] ~ * .soul-quote-panel{border-radius:0}',
      // 每条引用：照搬 QueueDock 的 .row（min-height 36 / 左右 12、5 / gap 10 / radius-md）
      // list：照搬宿主的 .F07MqG_list（max-height 180 + 纵向滚动），
      // 引用条数多时不会把输入区顶高。
      '.soul-quote-list{max-height:180px;margin:0;padding:0;list-style:none;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
      '.soul-quote-item{box-sizing:border-box;border-radius:var(--dsw-radius-md);align-items:center;gap:10px;width:100%;min-height:36px;padding:4px 5px 4px 12px;display:flex}',
      // 前缀图标：与队列的 .lead 一致（icon-only 的 grid 居中）
      '.soul-quote-icon{color:var(--dsw-alias-label-tertiary);flex:none;display:grid;place-items:center;font-size:16px;line-height:1}',
      // 文字：与队列的 .preview 同字体档（--dsw-font-xs-13）+ 同色（label-primary-dimmed）。
      // 单行省略三件套仍然要齐（overflow/text-overflow/nowrap）。
      // 文字：**与宿主的 .F07MqG_preview 完全一致**，不做单行截断。
      //
      // 之前我加了 overflow:hidden + ellipsis + nowrap 三件套，但宿主的 preview
      // 三个属性一个都没有 —— 它的文字是**自然换行**的，高度由 list 的
      // max-height:180px + overflow-y:auto 兜住。我强行截成单行反而不一致。
      '.soul-quote-text{min-width:0;flex:auto;font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family);color:var(--dsw-alias-label-primary-dimmed)}',
      // 删除按钮：照搬队列的 .action（28×28 / 胶囊 / grid 居中 / 无边框）
      '.soul-quote-remove{corner-shape:round;width:28px;height:28px;padding:0;border:none;border-radius:999px;background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:1;cursor:pointer;flex:none;display:grid;place-items:center}',
      '.soul-quote-remove:hover{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary)}',
      // 「清空」：队列里没有对应控件，按同一个文字档 + 三级色处理，不喧宾夺主
      '.soul-quote-clear-all{align-self:flex-start;margin:0 12px 4px;padding:0;border:none;background:none;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);cursor:pointer}',
      '.soul-quote-clear-all:hover{color:var(--dsw-alias-label-primary)}',

      // ── 会话覆盖维护 ──
      // 说明与状态行统一 12px / 1.6 行高（宿主帮助文字档位）
      '.soul-ov-gc-hint{margin:0 0 8px;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary)}',
      '.soul-ov-gc-note{margin:0 0 8px;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary)}',
      '.soul-ov-gc-error{color:var(--dsw-alias-state-error-primary)}',
      // 成功提示靠右，与标题同一行
      '.soul-ov-gc-notice{margin-left:auto;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary)}',
      // 可回收清单：等宽短 id 胶囊，一行排开
      '.soul-ov-gc-list{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 8px}',
      '.soul-ov-gc-id{padding:1px 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
      '.soul-ov-gc-more{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-ov-gc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}',
      // 维护按钮：与 .soul-ov-fix 同一规格（宿主 sm + outline / 28px），
      // 但**独立类名** —— .soul-ov-fix 的语义是「修复失效绑定」，
      // 复用它会让「检查回收」和「修复绑定」共享一个可演进的样式入口，
      // 将来清理按钮需要更危险的外形时，改一处会连带改到绑定修复。
      '.soul-ov-gc-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:none;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-ov-gc-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-ov-gc-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-ov-gc-btn:disabled{cursor:not-allowed;opacity:.4}',
      // armed 态统一在样式表末尾的「二次确认态」一段，不再各写一套。
      '.soul-ov-more{display:inline-flex;align-items:center;align-self:flex-start;margin:2px 0 0;padding:2px 6px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer}',
      '.soul-ov-more:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      // 失效绑定的「修复」按钮：宿主 Button 的 **sm + outline** 变体。
      //
      // 原实现三处都不是宿主的写法：24px 高（宿主只有 md 36 / sm 28）、
      // border:none（outline 变体应有 .5px）、danger 配色（宿主 Button 没有
      // danger 变体，只有 primary / ghost / outline / toolbar / icon）。
      //
      // 为什么可以去掉 danger 色：失效的红色语义**已由左侧 pill 承担**
      // （.soul-ov-pill-bad，同一套 token）。按钮再叠一层红底红字是重复强调，
      // 反而让人分不清「哪个是问题、哪个是操作」。改成灰底灰字后层次更清楚：
      // 红 pill = 出了问题，灰按钮 = 点这里处理。
      //
      // 为什么用 sm 而不是宿主的行内图标按钮（_action_1pq26_43，24x24）：
      // 宿主行内操作都是图标（帮助 / 复制 / 删除），但「修复」用图标表达
      // 不如两个汉字直接。文字按钮在宿主里的最小档就是 sm（28px）。
      //
      // 行高代价：工作区行原本由这个 24px 按钮决定内容高度，改 28px 后
      // 行高增加约 4px。只在「绑定失效」这一异常状态下出现，可以接受。
      '.soul-ov-fix{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:none;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-ov-fix:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-ov-fix:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-ov-fix:disabled{cursor:not-allowed;opacity:.4}',
      '.soul-session-persona-label-scope{flex:none;font-size:11px;opacity:.8}',
      '@container (width<=540px){.soul-session-persona-label{display:none}}',
      // 错误提示：颜色改用宿主真实存在的 state-error-primary（原先引用不存在的 token ⇒ 渲染成黑色）
      '.soul-error{margin-top:8px;padding:10px 12px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.05));border:.5px solid var(--dsw-alias-state-error-primary);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;width:100%;box-sizing:border-box}',
      '.soul-hint{position:relative;display:inline-flex;align-items:center;margin-left:6px;color:var(--dsw-alias-label-secondary);cursor:help;vertical-align:middle}',
      '.soul-hint:hover{color:var(--dsw-alias-label-primary)}',
      // 定位：**右边缘对齐图标**（right:0），向左展开。
      //
      // 原来是 left:0（向右展开）：`width:max-content` 能撑到 260px，而问号经常挂在
      // 句子末尾（也就是容器右侧）—— 向右展开必然冲出容器，撑出横向滚动条（用户实测）。
      // 向左展开时溢出发生在左侧，LTR 下不会增加 scrollWidth，因此不会再出现滚动条。
      '.soul-hint-tip{position:absolute;bottom:calc(100% + 8px);right:0;padding:8px 10px;background:var(--dsw-alias-bg-module-platform);border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);font-size:12px;font-weight:400;line-height:1.5;color:var(--dsw-alias-label-primary);white-space:normal;width:max-content;max-width:min(260px,80vw);text-align:left;opacity:0;visibility:hidden;transition:opacity .15s ease;pointer-events:none;z-index:9999;box-shadow:var(--dsw-shadow-lv3,0 4px 12px rgba(0,0,0,0.15))}',
      '.soul-hint:hover .soul-hint-tip{opacity:1;visibility:visible}',
      // 键盘聚焦同样要能拿到说明：只有 :hover 的话，键盘 / 读屏用户永远看不到提示
      '.soul-hint:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-radius:3px}',
      '.soul-hint:focus-visible .soul-hint-tip{opacity:1;visibility:visible}',
      '.soul-status{margin-top:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // 说明块：一组「读到就够、不需要操作」的文字（预设收录范围 + 变更记录去哪了）。
      // 与 .soul-status 同排印，但允许多行分行 —— 多条说明挤成一段会像一句话里
      // 混了两件事。行距靠 line-height 自然撑开，不上边框（不是引用也不是分隔）。
      '.soul-note{margin-top:10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.soul-note > div + div{margin-top:2px}',
      // 一句话 + 一个问号：正文不再换行成段，问号挂在句子末尾（0.8.1 文案瘦身）。
      // align-items:baseline 让问号与 12px 文字同基线 —— 用 center 会让它看起来浮起来。
      '.soul-note-inline{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}',
      '.soul-note-text{min-width:0}',
      '.soul-dirty{color:var(--dsw-alias-state-warn-primary)}',
      // —— 人设预设：竖版卡牌 + 堆叠轮播 ——
      // 方案 B：插画是卡面主视觉（方形满铺），名称与摘要压在图上由渐变承接，
      // 效果与按钮在下方的白色信息区。卡牌竖版后「一次只见一张」的代价更大，
      // 因此保留位置指示、圆点与左右翻页（见 .soul-persona-nav）。
      '.soul-persona-carousel{position:relative;display:flex;flex-direction:column;gap:12px}',
      // 堆叠容器：卡牌绝对定位其中，容器高度固定 ⇒ 切换时不跳动。
      // 竖版卡牌高度 = 插画 260（等于卡宽的正方形）+ 信息区约 92 + 边框 ⇒ 取 372。
      // 左右留白不需要 padding：卡片以 margin:auto 居中，±92px 的两张展开后总宽约 430px，
      // 远小于容器宽度（设置页 max-width 760px），不会溢出。
      '.soul-persona-stack{position:relative;min-height:372px}',
      // 卡牌：固定宽度居中（left/right:0 + margin auto），靠 transform 做叠层位移与缩放。
      // top/bottom:0 让三张卡等高 —— 内容长短不同的卡片高度一致，堆叠才整齐。
      //
      // ⚠️ 卡片**不能**有 overflow:hidden：CSS 规范规定 overflow != visible 会强制
      //    transform-style: flat，3D 翻转会被压平。裁切职责已下沉到 .soul-persona-face
      //    （它带 overflow:hidden + border-radius:inherit，效果等价）。
      '.soul-persona-card{position:absolute;top:0;bottom:0;left:0;right:0;width:260px;margin:0 auto;display:flex;flex-direction:column;border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);box-shadow:var(--dsw-shadow-lv2,0 2px 8px rgba(0,0,0,.08));box-sizing:border-box;font-size:12px;line-height:18px;transition:transform .3s cubic-bezier(.22,.61,.36,1),opacity .3s ease;transform-origin:center top;will-change:transform;perspective:1000px}',
      // —— 卡牌的两面（正面 = 卡面，背面 = 详情）：真 3D 翻转 ——
      //
      // 三层职责分离（这是能做真 3D 而不伤叠层几何的关键）：
      //   .soul-persona-card      叠层位置（translateX/Y/scale，内联）
      //   .soul-persona-flipper   翻到哪一面（rotateY 0 ↔ 180）
      //   .soul-persona-face-*    两个面各自的内容
      // 若把 rotateY 写进卡片，就要和叠层偏移合成同一个 transform 字符串 ⇒
      // 偏移几何变脆。
      //
      // ⚠️ perspective 已并入上面的 .soul-persona-card 规则（单条规则，便于断言核对）：
      //    它必须挂在**翻转元素的父级**（卡片）上才生效。
      '.soul-persona-card{perspective:1000px}',
      '.soul-persona-flipper{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .5s cubic-bezier(.2,.7,.3,1);border-radius:inherit}',
      '.soul-persona-card[data-flipped="true"] .soul-persona-flipper{transform:rotateY(180deg)}',
      // 两个面：各自裁圆角 + 隐藏背面，构成标准 3D 翻转
      '.soul-persona-face{position:absolute;inset:0;display:flex;flex-direction:column;overflow:hidden;border-radius:inherit;backface-visibility:hidden;-webkit-backface-visibility:hidden;transition:opacity .18s ease}',
      // 整面可点（任意处点击翻到卡背）：cursor 提示可点性
      '.soul-persona-face-front{opacity:1}',
      // 当前卡整面可点翻背（cursor 提示）；叠层侧边卡的点击是翻页，不提示翻面
      '.soul-persona-card[data-current="true"]:not([data-flipped="true"]) .soul-persona-face-front{cursor:pointer}',
      // 背面预先转到 180°，随 flipper 一起转回正面
      // 卡背整面可点返回（与正面「整面点击翻到背面」对称）：cursor 提示可点。
      // 全文块单独覆盖为 text —— 那里是可选中的文字，光标形态要与之相符。
      '.soul-persona-face-back{gap:6px;padding:10px;box-sizing:border-box;transform:rotateY(180deg);opacity:1;cursor:pointer}',
      // 未翻面时背面整层不可点、也不被读屏念到（它虽被 backface 隐藏，但仍在树里）
      '.soul-persona-card:not([data-flipped="true"]) .soul-persona-face-back{pointer-events:none}',
      // 尊重「减少动态效果」：不做 3D 位移，直接切换
      '@media (prefers-reduced-motion:reduce){.soul-persona-flipper{transition:none}}',
      // 背面头部：名称 + 内置徽标。
      // 名称用 flex:0 1 auto（**不是** flex:1 1 auto）：后者会把它撑满整行，
      // 于是徽标与名称**重叠在同一位置**（实测：名称 [44,272]、徽标 [44,77]，
      // 视觉上徽标盖住了名称开头，看起来像被截成了「协作者」）。
      // 现在名称按内容取宽、仅在过长时收缩（min-width:0 + ellipsis 兜底），
      // 徽标 flex:none 紧随其后。
      '.soul-persona-back-head{display:flex;align-items:center;gap:6px;flex:none}',
      '.soul-persona-back-name{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:18px}',
      // 卡背里的徽标必须**重置定位**：.soul-persona-badge 为压在插画上而设了
      // position:absolute（见该规则），在卡背的 flex 行里它脱离流 ⇒ 与名称重叠
      // （实测：名称 [44,75]、徽标 [44,77]，视觉上徽标盖住名称开头）。
      // 这里改回 static 让它正常参与 flex 布局。
      '.soul-persona-back-head .soul-persona-badge{position:static;flex:none}',
      // 维度列表：label 左、值右，两列对齐
      '.soul-persona-dims{display:flex;flex-direction:column;gap:2px;flex:none}',
      '.soul-persona-dim{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;line-height:16px}',
      '.soul-persona-dim span{flex:none;color:var(--dsw-alias-label-tertiary)}',
      '.soul-persona-dim b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-weight:500}',
      '.soul-persona-back-label{flex:none;margin-top:2px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
      '.soul-persona-back-note{margin:4px 0 2px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
      '.soul-language-use-ui{margin-left:8px;padding:2px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;cursor:pointer}',
      '.soul-language-use-ui:hover{text-decoration:underline}',
      // 全文：**不截断**（正面效果栏才截断）。
      // 滚动放在**这一块自己**身上（不是 face），这样「返回」按钮始终贴在卡底可见 ——
      // 实测把 overflow-y 放 face 上时，长文本会把按钮一起推出视野并被文字压住。
      // 需要的背景：卡片高度固定 372px，而实测 339 字占 272px（17 行 × 16px），
      // 加头部/维度/按钮后已无余量，稍长就必然要滚。
      '.soul-persona-fulltext{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;cursor:text;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word}',
      // 背面的「返回」：贴底按钮，做成描边式（不抢视觉，但必须好点）。
      //
      // ⚠️ 选择器必须带 .soul-persona-face-back 前缀（提高权重），不能只写
      // `.soul-persona-back-btn`：基类 `.soul-persona-action` 有 `flex:1 1 auto`，
      // 而两者都是单类选择器（权重相同）⇒ **后声明者胜**。本规则在源码里排在
      // 基类之前，于是基类的 flex:1 覆盖了这里的 flex:none —— 后果是自定义预设
      // 指令较短时，剩余空间把「返回」按钮**拉伸到 98px 高**（实测：短文本 98px
      // vs 长文本 21px）。加前缀后权重更高，与声明顺序无关。
      // 卡背底部按钮行：返回（弹性占满）+ 删除（自建卡才有，定宽）。
      // .soul-persona-back-btn 的 margin-top:auto 移到本行容器上 —— 按钮行整体贴底。
      '.soul-persona-back-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;margin-top:auto}',
      '.soul-persona-back-btn{flex:1 1 auto}',
      // 删除在卡背是「次要管理操作」：定宽描边（armed 态复用正面同款变实心样式）
      '.soul-persona-back-del{flex:0 0 64px}',
      '.soul-persona-details{flex:0 0 auto;padding:0 10px;background:transparent;color:var(--dsw-alias-label-secondary);box-shadow:inset 0 0 0 .5px var(--dsw-alias-settings-card-stroke);font-size:12px;font-weight:500}',
      '.soul-persona-details:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);filter:none}',
      // 插画区：正方形主视觉。非内置预设没有配套插画，用主题色渐变兜底
      // 所有卡片都出图（自建预设由宿主返回专用默认贴图）；图未就绪时露出渐变底。
      '.soul-persona-art{position:relative;width:100%;aspect-ratio:1/1;flex:none;overflow:hidden;background:linear-gradient(150deg,color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,var(--dsw-alias-bg-module-platform)),var(--dsw-alias-bg-module-platform))}',
      '.soul-persona-art-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;user-select:none}',
      '.soul-persona-art-hover{position:absolute;inset:0;z-index:3;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px;padding:0 10px;background:rgba(10,14,35,.55);opacity:0;pointer-events:none;transition:opacity .15s var(--ds-ease-in-out)}',
      '.soul-persona-art:hover .soul-persona-art-hover,.soul-persona-art-hover:focus-within{opacity:1;pointer-events:auto}',
      '.soul-persona-art-hover-btn{height:28px;padding:0 12px;border-radius:8px;border:.5px solid rgba(255,255,255,.45);background:rgba(15,20,40,.5);color:rgba(255,255,255,.95);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.soul-persona-art-hover-btn:hover{background:rgba(15,20,40,.72)}',
      '.soul-persona-art-pick{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.soul-persona-art-pick-thumb{width:56px;height:56px;flex:none;border-radius:var(--dsw-radius-md);overflow:hidden;background:var(--dsw-alias-bg-layer-2);display:flex;align-items:center;justify-content:center}',
      '.soul-persona-art-pick-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
      '.soul-persona-art-pick-empty{font-size:11px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-persona-art-pick input[type="file"]{font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);max-width:220px}',
      '.soul-persona-art-pick-clear{padding:2px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;cursor:pointer}',
      '.soul-persona-art-prompt{display:inline-flex;align-items:center;height:28px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:start}',
      '.soul-persona-art-prompt:hover{text-decoration:underline}',
      // 底部渐变：让压在图上的名称/摘要有足够对比度（浅色插画上白字会糊）
      '.soul-persona-art-veil{position:absolute;inset:auto 0 0 0;height:62%;background:linear-gradient(180deg,rgba(10,14,35,0),rgba(10,14,35,.62) 55%,rgba(10,14,35,.86));pointer-events:none}',
      // 名称 + 摘要压在图底部
      '.soul-persona-art-title{position:absolute;left:12px;right:12px;bottom:10px;display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.soul-persona-name{display:flex;align-items:center;gap:6px;min-width:0;color:var(--dsw-static-neutral-bluish-00,#fff);font-size:14px;font-weight:600;line-height:20px}',
      '.soul-persona-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 6px rgba(0,0,0,.5)}',
      // 作用域标注（全局）：小一号、半透明，跟在预设名后面 —— 注解而非主信息。
      '.soul-persona-scope-tag{flex:none;padding:0 5px;border-radius:999px;background:rgba(255,255,255,.18);color:inherit;font-size:9px;font-weight:600;line-height:14px;letter-spacing:.2px;opacity:.75}',
      '.soul-persona-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-static-neutral-bluish-100,#d3dbf5);font-size:11px;line-height:16px;text-shadow:0 1px 6px rgba(0,0,0,.5)}',
      // 内置徽标：图上用半透明玻璃底（白底徽标在深色图上会太跳）
      '.soul-persona-badge{position:absolute;top:10px;left:10px;flex:none;padding:2px 7px;border-radius:999px;border:1px solid rgba(255,255,255,.34);background:rgba(255,255,255,.2);color:var(--dsw-static-neutral-bluish-00,#fff);font-size:10px;font-weight:600;line-height:14px;letter-spacing:.3px;backdrop-filter:blur(8px)}',
      // 位置指示：图上右上角的胶囊
      '.soul-persona-card-pos{position:absolute;top:10px;right:10px;padding:2px 7px;border-radius:999px;background:rgba(10,14,35,.5);color:var(--dsw-static-neutral-bluish-00,#fff);font-size:10px;line-height:14px;font-variant-numeric:tabular-nums;backdrop-filter:blur(8px)}',
      // 信息区：效果说明 + 操作按钮
      '.soul-persona-body{display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;padding:10px 12px 12px}',
      '.soul-persona-eff{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}',
      // 非当前卡片是「背景层」：可点击切过去，但不可抢注意力
      '.soul-persona-card[data-current="false"]{cursor:pointer}',
      // 「翻开」动画：切张时当前卡片轻微放大，给出卡牌被拨动的实感
      '.soul-persona-card[data-current="true"]{animation:soul-card-in .3s cubic-bezier(.22,.61,.36,1) both}',
      '@keyframes soul-card-in{from{opacity:.72;transform:translateX(0) scale(.96)}to{opacity:1;transform:translateX(0) scale(1)}}',
      // 位置指示与翻页：竖版卡牌一次只见一张，这三处是对该损失的补偿
      '.soul-persona-nav{display:flex;align-items:center;justify-content:center;gap:12px}',
      '.soul-persona-navbtn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:1;cursor:pointer;transition:background-color .15s ease,color .15s ease}',
      // 同一个坑：基础底 settings-card-fill 不透明，hover 换成半透明色会透出下层。
      // 这个症状比浮动按钮隐蔽 —— 按钮下面往往是纯色背景，肉眼看不出来。
      '.soul-persona-navbtn:hover:not(:disabled){background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary)}',
      '.soul-persona-navbtn:disabled{cursor:default;opacity:.3}',
      '.soul-persona-navbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-persona-dots{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;justify-content:center}',
      '.soul-persona-dot{width:6px;height:6px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-label-tertiary);opacity:.35;cursor:pointer;transition:opacity .15s ease,transform .15s ease}',
      '.soul-persona-dot[data-active="true"]{opacity:1;transform:scale(1.3);background:var(--dsw-alias-brand-primary)}',
      '.soul-persona-dot:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      // 操作区：固定宽度 + 两个等宽轨道，「使用」永远在第 1 轨、删除位永远在第 2 轨。
      // 间距对齐宿主 .zGbnIq_rowActions 的 gap:4px；margin-top:auto 让它贴卡片底部，
      // 于是不同摘要长度的卡片按钮仍对齐（堆叠容器高度固定，不会被内容撑变）。
      // 操作区：「使用」是卡牌主操作（要突出），弹性占满可用宽度；
      // 「删除」是次要破坏性操作，定宽小按钮，不抢主次。
      // 内置预设无删除 ⇒ 不渲染删除按钮，「使用」自然占满整行。
      // flex-wrap：两个按钮并排，「取消本会话的临时人设」文本较长，
      // 字号统一到 14px 后窄容器里容易挤 —— 允许换行比压缩文字好。
      '.soul-persona-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:2px}',
      // 主按钮：走主题的主按钮色族（brand 底 + 反色前景）。
      // 为什么不再沿用「对齐宿主 linkButton」的 28px 透明底：那是**列表行**里的
      // 文字按钮规格，而卡牌的主操作需要更强的视觉权重（样张里也是实心主色按钮）。
      // 「使用（本会话）」：宿主 Button 的 **md + primary** 变体。
      //
      // 原先字号 13px / 字重 600 / 行高 20px，而宿主 md 是 14px / 继承 / 22px。
      // 关键问题不在「是否标准」，而在它**与同行的「取消本会话的临时人设」**
      // （.soul-session-clear，36px/14px/22px）并列时字号差 1px、字重还不同 ——
      // 用户反复反馈的「不统一」就是这个。
      //
      // 去掉 font-weight:600：宿主 Button 不设字重（继承正文）。
      // hover 保留 filter:brightness —— 宿主 primary 用的是换 token
      // （button-primary-hover），但这里已用 button-primary-fill 作底色，
      // brightness 在深浅主题下都成立，且不需要额外 token。
      '.soul-persona-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:14px;line-height:22px;cursor:pointer;white-space:nowrap;flex:1 1 auto;min-width:0;transition:filter .15s ease}',
      '.soul-persona-action:hover:not(:disabled){filter:brightness(1.08)}',
      '.soul-persona-action:active:not(:disabled){filter:brightness(0.96)}',
      '.soul-persona-action:disabled{cursor:default;opacity:.5}',
      '.soul-persona-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      // 当前生效的预设：按钮文字为「使用中」，样式改为**描边式**（透明底 + 品牌色边框与文字），
      // 与其它卡片的实心主色按钮形成对比 —— 这样即使不看名称前的 ★，也能一眼认出当前配置。
      // 仍可点击（再点一次是无变化的幂等操作，宿主会回「配置无变化」），不刻意禁用：
      // 禁用会让用户以为卡住了，而这里并无副作用。
      '.soul-persona-active{background:transparent;color:var(--dsw-alias-brand-primary);box-shadow:inset 0 0 0 .5px var(--dsw-alias-brand-primary)}',
      '.soul-persona-active:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);filter:none}',
      // 删除：定宽描边式危险按钮（43px），明显小于「使用」，形成主次对比
      '.soul-persona-danger{flex:0 0 43px;background:transparent;color:var(--dsw-alias-state-error-primary);border:.5px solid var(--dsw-alias-state-error-primary);font-size:12px;font-weight:500}',
      '.soul-persona-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);filter:none}',
      // 内置预设：不渲染删除按钮（后端也拒绝删除），「使用」占满整行。
      // 类名保留是为了兼容既有断言与「空占位不能是可点控件」这条历史契约。
      '.soul-persona-slot{display:none}',
      // 徽标：对齐宿主的 rowTag 规格（.5px 描边、radius-xs、11px/16px）
      // ⚠️ 这条是**卡背头**的徽标样式（描边式、inline、灰字），必须限定在 .soul-persona-back-head 内。
      // 若不限定，它会覆盖卡面那条（absolute、玻璃底、白字）—— 而它自己又不写 position，
      // 于是卡面徽标变成「白字玻璃底 + absolute 定位 + 描边式字号」的混合体，在插画上漂。
      // 会话「人设」tab 的卡面徽标曾因此漂移：它没有 .soul-persona-back-head 包裹，
      // 上面那条 position:static 的重置不生效。
      '.soul-persona-back-head .soul-persona-badge{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);flex:none;padding:0 6px;font-size:11px;line-height:16px;white-space:nowrap}',
      // ——「存为新预设」命名弹层（方案 A）——
      // 遮罩用 fixed 全屏 + 半透明；层级要低于 toast（toast 是 10000），
      // 因为保存成功后 toast 要能盖在弹层之上被看到。
      '.soul-modal-mask{position:fixed;inset:0;z-index:9000;display:flex;align-items:center;justify-content:center;background:rgba(10,14,35,.42);padding:24px}',
      '.soul-modal{box-sizing:border-box;width:100%;max-width:380px;display:flex;flex-direction:column;gap:14px;padding:18px;border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);box-shadow:var(--dsw-shadow-lv3,0 12px 32px rgba(0,0,0,.18))}',
      '.soul-modal-title{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:22px}',
      '.soul-help-dot{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;border:.5px solid var(--dsw-alias-label-tertiary);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1;cursor:help;flex:none}',
      '.soul-persona-art-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
      '.soul-prompt-text{width:100%;box-sizing:border-box;margin-top:8px;padding:10px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:Consolas,Menlo,monospace;font-size:12px;line-height:18px;resize:vertical}',
      '.soul-modal .soul-field{margin-bottom:0}',
      // 「将保存 / 不含」两行说明：这是消除「不知道存了哪些值」的关键，用弱化样式但仍可读
      '.soul-modal-note{display:flex;flex-direction:column;gap:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.soul-modal-note-excl{color:var(--dsw-alias-label-tertiary)}',
      // 「保存后立即应用」——这一行现在复用设置页的开关行 SoulSwitch（.soul-toggle），
      // 不再自绘原生 checkbox。两个原因：
      //   ① 用户要求「设置页个性化 所有 checkbox 改用 switch 和宿主样式统一」，
      //      而 .soul-toggle 的那套重绘**只覆盖 .soul-toggle 内部**，弹层里的原生
      //      checkbox 从来没被覆盖到 —— 它是全站唯一漏网的一个。
      //   ② 原先 .soul-modal-check 里长说明文字是 flex:none、标题 span 可缩，
      //      于是 380px 的弹层里标题被挤到「一个字一行」，整行溢出卡片边界。
      //      开关行的 .soul-toggle-text 有 min-width:0，文字正常换行。
      // 这里只收紧弹层内的间距并去掉行底分隔线（弹层自己已经有 14px 的列间距）。
      '.soul-modal .soul-toggle{padding:0;border-bottom:none;gap:12px}',
      // 「更新到预设」列表（0.9.0-s）：每行一个可选预设名。
      '.soul-update-list{display:flex;flex-direction:column;gap:4px;max-height:240px;overflow:auto}',
      '.soul-update-item{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}',
      '.soul-update-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-brand-primary)}',
      '.soul-update-item:disabled{cursor:wait;opacity:.6}',
      '.soul-update-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto}',
      '.soul-update-badge{flex:none;color:var(--dsw-alias-brand-primary);font-size:11px;line-height:16px}',
      '.soul-modal-actions{display:flex;justify-content:flex-end;gap:8px}',
      // 二次确认态：描边 → 实心危险色，**并放宽按钮**。
      // 放宽是必须的：普通态按「删除」两字定宽 43px，而「确认删除？」是五个字，
      // 沿用 43px 会把文字挤到贴边/溢出（实测截图确认）。此时它是需要用户看清的
      // 关键动作，宽度优先于「不与主按钮抢视觉」这条次要原则。
      '.soul-persona-danger-armed{flex:0 0 auto;padding:0 10px;background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground);border-color:var(--dsw-alias-state-error-primary)}',
      '.soul-persona-danger-armed:hover:not(:disabled){background:var(--dsw-alias-state-error-primary);filter:brightness(1.08)}',
      // 提示词预览：宿主用 bg-module-platform 表达「内嵌代码/只读区」
      '.soul-prompt-pre{margin:8px 0 0 0;padding:12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto;font-family:var(--ds-font-family-code,Consolas,Menlo,monospace);text-align:left;width:100%;box-sizing:border-box}',
      // —— 保存成功的内联绿字 ——
      // 规格照抄宿主模型设置页的 .savedNotice（zGbnIq_savedNotice）：
      // color:var(--dsw-alias-state-success-primary)、margin:0、12px/18px。
      // 位置也一致：标题区之后、分组列表之前。生命周期不自动消失，
      // 由下一次编辑（dirty）清除 —— 见组件里的 effect。
      // 「已偏离任何预设」的出口：一行提示 + 一个行动按钮。
      // 用与宿主一致的弱化文字色 + 品牌色可点文字（不是实心按钮 —— 它是提示性的
      // 建议动作，不该与「使用」抢视觉权重）。
      '.soul-drift{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:8px;padding:8px 12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-drift-text{min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 24px → 28px：宿主只有 sm(28) / md(36) 两档，24 是自创的第三档。
      // 边框与文字保留品牌色 —— 那是「强调型文本按钮」的语义，宿主没有等价变体，
      // 强改成 border-l3 会失去可辨识性。尺寸档位才是需要统一的硬指标。
      '.soul-drift-action{box-sizing:border-box;display:inline-flex;align-items:center;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.soul-drift-action:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-drift-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',      '.soul-saved-notice{margin:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px}',
      // 失败红字：规格照抄宿主 .zGbnIq_error（state-error-primary、margin:0、12px/18px），
      // role=alert。与绿字同位互斥（失败压过成功），都不自动消失。
      '.soul-error-notice{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}',
      // —— 输入框光轨 ——
      // 几何规则（position/尺寸/contain）同时内联在元素上，见 mountTrailRing；
      // 这里保留一份等价声明作为兜底，并让样式可读、可被第三方主题安全覆盖（仅颜色/速度/粗细）
      '.soul-trail-svg{position:absolute;display:block;pointer-events:none;contain:strict;overflow:hidden;margin:0;padding:0;border:0}',
      // 设置页示例用的零高度挂载锚点：只定位占坑，不参与任何尺寸计算
      '.soul-trail-anchor{position:absolute;inset:0 0 auto;height:0;pointer-events:none}',
      // 速度档位（整体比首版慢一档）：normal 3.6s / slow 4.8s / fast 2.4s
      // stroke-linecap 用 round：butt 会让每层末端是硬切边，多层叠加时边界
      // 锐利可见；圆头让相邻层互相咬合，尾部自然过渡。
      `.soul-trail-layer{fill:none;stroke:var(--soul-trail-color,#679EFE);stroke-width:2.5;stroke-linecap:round;animation-name:soul-trail-run-0;animation-duration:${TRAIL_DURATIONS.normal};animation-timing-function:linear;animation-iteration-count:infinite}`,
      // 每层的透明度与错位**按层数生成**，不再手写固定条数 ——
      // 层数是可调参数，写死 8 条规则会让「改层数」变成两处改、且容易漏。
      // 透明度从 1 线性降到 0.04：层数够密时，这个递减序列叠加起来就是连续渐变。
      ...Array.from({ length: TRAIL_LAYERS }, (_, layer) => {
        // 指数衰减而不是线性：线性递减在同样层数下会让尾部「压得太陡」，
        // 而指数曲线前段降得快、后段拖得长，更接近自然的拖尾。
        // 实测（最大相邻跳变）：线性 0.166 / 指数 0.042（16 层时）。
        const ratio = layer / (TRAIL_LAYERS - 1)
        const opacity = layer === 0 ? 1 : Math.max(0.02, Math.exp(-ratio * 3.2))
        return `.soul-trail-layer[data-layer="${layer}"]{opacity:${opacity.toFixed(3)};animation-name:soul-trail-run-${layer}}`
      }),
      // 每层错开一个步长；终点同步平移 -100px，保证循环无缝（起点与终点错开量相同）
      ...Array.from({ length: TRAIL_LAYERS }, (_, layer) => {
        const offset = layer * TRAIL_LAYER_STEP
        return `@keyframes soul-trail-run-${layer}{from{stroke-dashoffset:${offset.toFixed(3)}px}to{stroke-dashoffset:${(offset - 100).toFixed(3)}px}}`
      }),
      `[data-soul-trail-speed="slow"] .soul-trail-layer{animation-duration:${TRAIL_DURATIONS.slow}}`,
      `[data-soul-trail-speed="fast"] .soul-trail-layer{animation-duration:${TRAIL_DURATIONS.fast}}`,
      '[data-soul-trail-width="thin"] .soul-trail-layer{stroke-width:1.5}',
      '[data-soul-trail-width="thick"] .soul-trail-layer{stroke-width:4}',
      // 显隐的兜底规则（主路径由 mountTrailRing 的 setVisible 写内联 display）
      '[data-soul-trail="off"] .soul-trail-svg{display:none}',
      // 光轨开启时隐藏宿主输入框自身的细边框（保留 1px 占位，避免布局跳动），
      // 使边界上只存在光轨一条线
      '[data-composer-card][data-soul-trail="on"]{--dsw-elevation-stroke-color:transparent}',
      // 设置页：颜色控件与实时示例
      '.soul-trail-colors{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.soul-trail-swatch{width:26px;height:26px;padding:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);cursor:pointer}',
      '.soul-trail-swatch[data-active="true"]{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-trail-picker{width:34px;height:26px;padding:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:none;cursor:pointer}',
      '.soul-field .soul-trail-colors input.soul-trail-hex{width:104px;padding:5px 8px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.4;font-family:Consolas,Menlo,monospace;box-sizing:border-box}',
      '.soul-trail-preview{position:relative;margin-top:6px;padding:16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}',
      '.soul-trail-preview[data-soul-trail="on"]{border-color:transparent}',
      '.soul-trail-preview-text{font-size:12px;color:var(--dsw-alias-label-tertiary)}',
      // 开关前后对比：两行迷你会话行。骨架只负责「像一行」，效果全部由侧栏那四条
      // 真实规则提供 —— 开的一侧容器带 data-soul-run="on"，规则原样命中；关的一侧
      // 不带属性，什么都不发生。所以这里不需要复制一份预览专用的光效样式。
      '.soul-run-preview{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}',
      '.soul-run-preview-hint{grid-column:1 / -1;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-run-preview-pane{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.soul-run-preview-caption{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.soul-run-preview-frame{padding:6px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}',
      '.soul-run-preview-row{position:relative;display:flex;align-items:center;gap:6px;height:32px;padding:0 8px;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1}',
      // 环的动效照搬宿主 StateDot：整体 1.5s 匀速自转，弧长 1.5s 呼吸。
      // 周期必须与宿主相同，否则「开启」那一栏的转速会和真实侧栏不一样。
      '.soul-run-preview-ring{width:14px;height:14px;flex:none;color:var(--dsw-alias-label-tertiary);transform-origin:center;animation:soul-run-preview-spin 1.5s linear infinite}',
      '.soul-run-preview-track,.soul-run-preview-arc{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}',
      '.soul-run-preview-track{opacity:.25}',
      '.soul-run-preview-arc{stroke-dasharray:12 150;animation:soul-run-preview-dash 1.5s ease-in-out infinite}',
      '@keyframes soul-run-preview-spin{to{transform:rotate(360deg)}}',
      '@keyframes soul-run-preview-dash{0%{stroke-dasharray:12 150;stroke-dashoffset:0}50%{stroke-dasharray:24 150;stroke-dashoffset:-6}100%{stroke-dasharray:12 150;stroke-dashoffset:0}}',
      '@media (prefers-reduced-motion:reduce){.soul-run-preview-ring,.soul-run-preview-arc{animation:none}.soul-run-preview-arc{stroke-dasharray:18 150;stroke-dashoffset:-3}}',
      '.soul-run-preview-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // —— 变更记录（0.8.0）——
      // 顶部状态行 + 右侧「清空记录」：与 .soul-drift 同款（space-between），
      // 因为它也是「一句话 + 一个行动」的形态。
      '.soul-history-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}',
      '.soul-history-count{margin-top:0}',
      // —— 插件详情页外壳（0.8.1 双入口）——
      // 宿主 .detailSection = flex column / gap 12px，.sectionCount = 12px 次要色；
      // 标题比宿主默认 14/500 再抬一档并加底部分隔线，让「人设总览 / 工作区人设 /
      // 变更记录」三大块在长正文之上一眼可辨，而不是和正文混成一片纯文字。
      // 详情页槽位之间只有宿主自身的紧凑间隔，给「工作区人设 / 变更记录 / 会话覆盖清理」
      // 三块统一补 16px 上边距（首块「人设总览」不含此类名，不受影响），与标题分隔线配合。
      '.soul-detail-history{margin-top:16px;display:flex;flex-direction:column;gap:12px}',
      '.soul-detail-history-head{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding-bottom:8px;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      // 容量与清空收在标题行右侧成一组；窄屏自动换行，不挤压标题与计数
      '.soul-detail-history-tools{margin-left:auto;display:flex;align-items:center;flex-wrap:wrap;gap:12px}',
      '.soul-detail-history-tools .soul-history-head{margin-top:0}',
      '.soul-detail-history-title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.soul-detail-history-count{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // —— 会话「人设」tab（0.9.0-d）——
      // 它是 conversation.view 的一种，宿主把它画在对话区里，所以要自带内边距与
      // 最大宽度（不像设置页有外层容器）。参数抄宿主的 viewArea 排版：
      // 内容左对齐、与对话区同宽的上限，宽屏下不铺满整行。
      // 与宿主 conversation 输入框同宽：直接读 --dsh-chat-content-width
      // （宿主 body 规则里定义为 clamp(680px, 64%, 920px)）。宿主调宽窄、tab 跟着变，
      // 比硬编码 720px 更稳；变量缺失时回退 720px（与上一版一致）。
      '.soul-session-persona{display:flex;flex-direction:column;gap:16px;max-width:var(--dsh-chat-content-width,720px);width:100%;margin:0 auto;padding:20px 4px;box-sizing:border-box;color:var(--dsw-alias-label-primary)}',
      '.soul-session-head{display:flex;align-items:baseline;gap:8px}',
      '.soul-session-title{margin:0;font-size:14px;font-weight:500;line-height:20px}',
      // 容器内间距全部交给 gap:16px 统一 —— .soul-field 自带的 margin-bottom:14px
      // 会让「临时改用」与下方卡牌的间距比上方标题的 16px 小，视觉不齐（用户反馈）。
      // ⚠️ 0.9.0-af 补全：光清 .soul-field 不够 —— 前置排查发现容器内还有多处
      // 自带纵向 margin：.soul-field-label(8px bottom)、.soul-status(top)、
      // .soul-session-split(top:2px)、
      // .soul-session-detail-actions(top)、.soul-session-scope-hint(top)。
      // 每漏一处，三段间距就有一段不齐（用户连续报了两次）。
      // 通配清零容器内所有子元素的纵向 margin —— 间距语义只归 gap 一处管。
      // 面板内部的 margin（detail-actions/scope-hint 的 margin-top）不受影响：
      // 它们在 .soul-session-detail 里，不是本容器的直接子元素。
      '.soul-session-persona > *{margin-top:0;margin-bottom:0}',
      // 「有覆盖」标记：一眼看出这个会话与外面的设置不同，避免用户以为改的是全局
      '.soul-session-badge{padding:0 6px;border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary);font-size:11px;line-height:18px}',
      // 当前生效卡：与设置页 .soul-bindings-current 同款观感（描边 + 浅底）
      '.soul-session-current{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1)}',
      // 名称加粗（0.9.0-aa）：这是 tab 里最重要的信息，500 不够突出
      '.soul-session-current-name{font-size:14px;line-height:22px;font-weight:700}',
      // 特质突出点（非默认维度）小字：与名称同行，弱于名称
      '.soul-session-current-traits{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:22px;font-weight:400}',
      '.soul-session-current-source{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 人设胶囊：可点即选，选中的用主色实心（与设置页的「使用中」同一套色彩语义）
      '.soul-session-chips{display:flex;flex-wrap:wrap;gap:8px}',
      // 与「使用中」按钮（.soul-persona-action，36px / radius-md）并排，
      // 高度与圆角必须一致 —— 否则同一行里一高一低。
      // .soul-session-chip 现在**只服务工作区页的预设胶囊**（多选项，sm 语义）。
      // 「取消本会话的临时人设」已改用独立的 .soul-session-clear（md + outline），
      // 因为它要与同行的「使用（本会话）」(md + primary) 配对 —— 尺寸需求不同，不能共用。
      // 预设胶囊：宿主 Button 的 **sm + outline** 变体。
      //
      // 原实现是「36px 高度（md）+ 12px 字号（sm）」—— 宿主没有这种组合，
      // md 配 14px、sm 配 12px。它是一组并排的小选项，本该走 sm。
      //
      // 其余不符项一并改掉：
      //   padding 0 14px（基础）→ 0 10px（sm）
      //   圆角 radius-md（md）→ radius-sm（sm）
      //   边框色 settings-card-stroke → border-l3（outline）
      //   hover 用品牌色描边+文字 → interactive-bg-hover 背景（宿主写法）
      //   disabled opacity .5 / cursor default → .4 / not-allowed
      //
      // 保留 focus-visible：宿主 Button 没自定义焦点样式（用全局的），
      // 但这里的胶囊是自绘按钮，自己给焦点环更稳妥 —— 它只在键盘操作时出现，
      // 不影响常态配色的一致性。
      '.soul-session-chip{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-session-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-session-chip:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-session-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-session-chip:disabled{cursor:not-allowed;opacity:.4}',
      // 「取消本会话的临时人设」：宿主 Button 的 **md + outline** 变体。
      //
      // 为什么单独一个类而不是复用 .soul-session-chip —— 那个类还被工作区页的
      // 预设胶囊复用（多个并排的小选项）。两者尺寸需求本就不同：
      //   本按钮与「使用（本会话）」(md + primary) 并排 → 必须同为 md（36px / 14px）
      //   预设胶囊是一组小选项            → 应走 sm
      // 共用类名会导致「改一个坏另一个」，所以拆开。
      //
      // 规格对齐宿主 Button.module.css 的 md + outline：
      //   height:36px（md）· padding:0 14px（基础）· radius-md（md）
      //   font-size:14px / line-height:22px（md）
      //   border:.5px solid border-l3 + background:transparent（outline）
      //   color:label-primary（不用品牌色 —— 宿主 outline 就是正文色）
      //   hover:interactive-bg-hover · active:interactive-bg-active ·
      //   disabled:opacity .4（三态与宿主一致）
      '.soul-session-clear{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,12px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer}',
      '.soul-session-clear:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-session-clear:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-session-clear:disabled{cursor:not-allowed;opacity:.4}',
      // —— 会话「人设」：左卡牌网格 + 右详情（0.9.0-d 改版）——
      //
      // 与设置页的人设卡牌**共用同一套视觉语言**（圆角、描边、浅底、插画 + 压图标题），
      // 但布局从「叠层轮播 + 3D 翻面」改成「左侧网格选中 + 右侧详情面板」：
      // 会话面板横向空间窄，左侧是**叠层轮转**而非平铺：中心大卡 + 两侧各露边一张。
      // 比例：左栏 260px（正好容下 260px 的叠层）+ 右栏自适应；放不下时整体换行。
      '.soul-session-split{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}',
      // 叠层容器：卡片绝对定位到同一格，靠内联 transform 偏移（与设置页同构）。
      // overflow:hidden 让两侧露边卡在容器边缘被自然裁掉，观感与设置页一致。
      // 叠层容器：**1:1**（高度 = 卡宽 210px）。
      //
      // 为什么是 1:1：插画资源全是 512×512 正方形，而容器若是竖长的（比如 210×380），
      // 配合 object-fit:cover 就会**上下裁掉约 44%**，只剩中间一条 —— 看起来像「插画不够大」。
      // 1:1 容器让插画完整显示，且比原来看到的那条中间带大得多。
      // 轮播容器：叠层卡 + 下方导航（同一列，纵向）
      '.soul-session-carousel{flex:0 0 300px;min-width:300px;display:flex;flex-direction:column;align-items:center;gap:10px}',
      // 0.9.0-ag：soul-field 是普通块容器 —— split 与 detail 垂直堆叠（detail 被
      // 挤到卡牌下方），这才是「三段间距不一致」的真身。改 flex 行布局后
      // detail 回到卡牌右侧，split(338) 与 detail(338) 等高。
      '.soul-field.soul-persona-field{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}',
      '.soul-session-grid{position:relative;width:100%;height:300px;overflow:hidden}',
      // 单张卡：结构抄 .soul-persona-card 的正面（去掉 3D 翻面 —— 翻面由右栏详情承担）。
      // ⚠️ 这里**不得**写任何 transform：叠层偏移由内联 style 持有（translateX/scale）；
      // 若 CSS 也给 transform，两者会互相覆盖。
      // 插画铺满整张卡：art 绝对定位 inset:0，卡本身只提供定位上下文与圆角裁切。
      '.soul-session-card{position:absolute;top:0;bottom:0;left:0;right:0;width:300px;margin:0 auto;display:block;overflow:hidden;border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);box-shadow:var(--dsw-shadow-lv2,0 2px 8px rgba(0,0,0,.08));box-sizing:border-box;font-size:12px;line-height:18px;transition:transform .3s cubic-bezier(.22,.61,.36,1),opacity .3s ease;cursor:pointer}',
      '.soul-session-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      // 生效中的那张：**不加描边**（0.9.0-u）。
      //
      // 历史：曾用主色描边 + 1px 光晕表达「生效」，但主色在浅色主题下解析为近黑
      // （#0f1115），压在插画上是一圈很重的黑框 —— 用户反馈太丑。
      // 生效标识已有**左下角的 ★ 角标**（半透明深底圆 + 白字，不依赖遮罩），
      // 描边是重复信号，去掉后 ★ 成为唯一依据，观感干净得多。
      // 若将来要恢复描边，注意别与 hover 的 translateY 合成同一个 transform。
      '.soul-session-card[data-effective="true"]{box-shadow:var(--dsw-shadow-lv2,0 2px 8px rgba(0,0,0,.08))}',
      // 选中的那张：**只抬高一档 + 投影加深**，不再加描边。
      //
      // 为什么去掉那圈 1px 光晕：它与上面「生效」的描边是同一个主色，浅色主题下两者都是
      // 近黑 ⇒ 生效卡与选中卡叠在一起时是「双层黑框」，完全分不出哪个是「正在生效」、
      // 哪个是「正在浏览」。把描边独占给「生效」，选中只留位移与投影，两个状态就分开了。
      '.soul-session-card[data-selected="true"]{transform:translateY(-1px);box-shadow:0 4px 14px rgba(0,0,0,.18),var(--dsw-shadow-lv2,0 2px 8px rgba(0,0,0,.08))}',
      // 生效 **且** 选中（最常见：中心卡正是生效的那张）⇒ 投影取两者中更重的一档。
      '.soul-session-card[data-selected="true"][data-effective="true"]{transform:translateY(-1px);box-shadow:0 4px 14px rgba(0,0,0,.18)}',
      // 插画区：**绝对定位铺满整张卡**。
      // 原来它在文档流里（1:1 的画面 + 下方文字区），现在没有文字区了 ⇒ 直接铺满，
      // 画面大得多。aspect-ratio 不再需要（高度由容器决定）。
      '.soul-session-card .soul-persona-art{position:absolute;inset:0;width:100%;height:100%;aspect-ratio:auto}',
      // 生效标记 ★：放左下角（右上角被「i / n」占了，左上角被内置徽标占了）。
      // 半透明深底 + 白字 —— 不依赖遮罩，在任何底图上都读得清。
      '.soul-session-card-star{position:absolute;left:10px;bottom:10px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(10,14,35,.55);color:var(--dsw-static-neutral-bluish-00,#fff);font-size:13px;line-height:1;backdrop-filter:blur(6px)}',
      // 右栏详情：复用设置页卡背的元素（.soul-persona-dims / .soul-persona-fulltext），
      // 这里只补容器与滚动。高度上限避免长文把整个面板撑得比卡牌栏高太多。
      // 详情面板：**固定高度**（0.9.0-z）。
      //
      // 为什么不用 max-height：那会让面板高度跟着内容走 —— 每个人设的
      // 自定义指令长度不同，切换时面板一高一低地跳，左侧轮播也跟着晃。
      // 固定 height 后切换任何预设面板都不变，只有内容区滚动。
      //
      // 340px = 原上限值，实测能容纳六维度 + 约 12 行指令；更长的指令在内部滚动。
      '.soul-session-detail{flex:1 1 220px;min-width:200px;display:flex;flex-direction:column;gap:8px;padding:12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);height:338px;box-sizing:border-box;overflow:hidden}',
      '.soul-session-detail-empty{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.soul-session-detail-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.soul-session-detail-name{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.soul-session-detail-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:2px}',
      '.soul-session-detail-actions .soul-persona-action{flex:1 1 auto}',
      // 作用范围说明（0.9.0-z）：小字次要色，一行即可
      '.soul-session-scope-hint{margin-top:2px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
      // 覆盖里的字段名：等宽，便于与配置键对上
      '.soul-session-fields{display:flex;flex-wrap:wrap;gap:6px}',
      '.soul-session-field{padding:1px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:18px}',
      // —— 工作区人设卡片网格（0.9.0-e）——
      // 自适应网格而非竖排列表：工作区通常 3–10 个，宽屏下一行多张，节省纵向空间。
      // 卡片默认无底色；已绑定且预设有效时，用该预设的插画铺满卡片作背景
      // （与设置页人设卡 / 会话卡牌同源，走 PersonaArt 的 fetch→blob 通道）。
      '.soul-ws-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}',
      '.soul-ws-card{position:relative;display:flex;flex-direction:column;justify-content:space-between;gap:8px;min-height:104px;padding:10px 12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:transparent;overflow:hidden}',
      '.soul-ws-card-art{position:absolute;inset:0;z-index:0;overflow:hidden;pointer-events:none}',
      '.soul-ws-card-art-img{width:100%;height:100%;object-fit:cover;display:block}',
      // 浅色磨砂遮罩：插画可辨，同时沿用宿主 label-primary / 按钮配色仍清晰可读
      '.soul-ws-card-art::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-layer-1) 62%,transparent),color-mix(in srgb,var(--dsw-alias-bg-layer-1) 82%,transparent))}',
      '.soul-ws-card[data-art="true"] .soul-ws-main,.soul-ws-card[data-art="true"] .soul-ws-actions,.soul-ws-card[data-art="true"] .soul-ws-picker{position:relative;z-index:1}',
      // 已绑定：左侧一道主色竖条（与「命中当前目录」同一套视觉语义）
      '.soul-ws-card-bound{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.soul-ws-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}',
      '.soul-ws-title{font-size:15px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.soul-ws-path{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:18px}',
      '.soul-ws-invalid{display:flex;flex-wrap:wrap;gap:6px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}',
      '.soul-ws-actions{display:flex;align-items:center;gap:8px;flex:none}',
      '.soul-ws-persona{color:var(--dsw-alias-brand-primary);font-size:12px;line-height:18px}',
      '.soul-ws-unbound{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      // 工作区卡片上的文字按钮（0.9.0-ao）：规格照抄宿主设置-模型页的
      // 「编辑 / 删除」（ui-settings-models 的 .secondaryButton / .dangerButton）。
      //
      // 编辑（secondaryButton）：描边 + label-primary 文字 + hover 浅灰底
      //   {border:.5px solid border-l3;color:label-primary;background:0 0}
      //   {border-radius:sm;height:28px;padding:0 10px;font-size:12px;line-height:18px}
      //   :hover{background:interactive-bg-hover-solid}
      // 删除（dangerButton）：**无描边** + 红字 + hover 浅红底
      //   {color:state-error-primary;background:0 0;border:none}
      //   :hover{background:interactive-bg-hover-danger}
      '.soul-ws-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);height:28px;padding:0 10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-ws-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}',
      '.soul-ws-btn:disabled{opacity:.4;cursor:default}',
      '.soul-ws-btn:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline:none}',
      '.soul-ws-btn-danger{border:none;color:var(--dsw-alias-state-error-primary)}',
      '.soul-ws-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}',
      // 宿主 Button 的 **sm + outline** 变体：28px / 12px / 18px / radius-sm /
      // .5px border-l3 / 透明底 / label-primary，hover 与 active 走背景色。
      //
      // 曾经是 26px —— 宿主没有这一档（sm=28、md=36），属于「自己发明的高度」。
      //
      // ⚠️ 历史坑（0.9.0-am，保留记录）：早期 hover 写的是 `color:brand-primary`，
      // 于实心主色底的按钮上把白字压成近黑字 —— 黑底黑字，整块全黑，用户两次反馈。
      // 现在 hover **只改背景**，不碰文字色，危险态（-armed）的红字也不会被盖掉。
      '.soul-ws-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.soul-ws-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-ws-action:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.soul-ws-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-ws-action:disabled{cursor:not-allowed;opacity:.4}',
      // 「使用（工作区）」是这一页的主操作：实心主色

      // 真删按钮的 armed 态由样式表末尾的统一规范接管。
      // 内联展开的人设胶囊：占满整行，与卡片内容左对齐
      '.soul-ws-picker{flex-basis:100%;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:8px;border-top:.5px solid var(--dsw-alias-settings-card-stroke)}',
      '.soul-ws-picker-label{flex:none;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 会话清理的按钮行：与设置页分区里的 .soul-section-actions **分开命名**（那个 class
      // 语义是「保存按钮区」，复用它会让"保存按钮在哪里"这类断言抓到错误的块 —— 实测抓到过）。
      '.soul-sessions-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px}',
      // 保留条数（0.8.1 从设置页迁来）：一行「标签 + 下拉 + 提示」。
      // 下拉不撑满整行 —— 它是容量参数，不是表单主字段，铺满会显得比记录本身还重。
      '.soul-history-retention,.soul-history-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.soul-history-retention label,.soul-history-filter label{margin:0;flex:none;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.soul-history-retention select,.soul-history-filter select{min-width:112px}',
      '.soul-history-retention select:focus-visible,.soul-history-filter select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-history-retention select:disabled,.soul-history-filter select:disabled{opacity:.6}',
      // 下拉右侧的问号提示沿用设置页的 SoulHint；这里只压掉它的上边距以对齐这一行
      '.soul-history-retention .soul-hint{margin-top:0}',
      // —— 插件详情页「人设总览」入口区块 ——
      // 照同页其它区块的规格：section 纵向 12px 间距、标题 14/500/20、说明 12 次要色。
      '.soul-detail-overview{display:flex;flex-direction:column;gap:12px}',
      '.soul-detail-overview-head{display:flex;align-items:baseline;gap:8px;padding-bottom:8px;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.soul-detail-overview-title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.soul-detail-overview-desc{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // 按钮在 flex column 里会被 stretch 拉满，显式靠左（与详情页其它按钮一致）
      '.soul-detail-overview-action{align-self:flex-start}',
      // —— 设置页指引（0.8.1 双入口）——
      // 列表整体迁去插件详情页后，设置页不再有指引行；去向说明并入「人设预设」
      // 展开区的 .soul-note（见下方 .soul-note 注释），不再单独占一行。
      // 危险色描边文字钮（规格抄 .soul-persona-danger）：清空记录不可逆，
      // 是这一组唯一的破坏性动作。撤销按钮不用危险色 —— 它可以再撤销一次改回来。
      // 同样从 24px 提到宿主 sm 的 28px（危险色描边保留：破坏性操作的语义）
      '.soul-history-clear{box-sizing:border-box;flex:none;display:inline-flex;align-items:center;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-state-error-primary);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-state-error-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.soul-history-clear:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.05))}',
      '.soul-history-clear:focus-visible{outline:2px solid var(--dsw-alias-state-error-primary);outline-offset:1px}',
      // armed：实心危险色 + 文案变成「确认清空？」（样式抄 .soul-persona-danger-armed）
      '.soul-history-clear-armed{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground)}',
      '.soul-history-warning{margin-top:6px}',
      // 横向时间线：一页 20 个节点沿水平轴排开（最新在左），点节点在轴下方全宽展开明细。
      // 竖向卡片会把「时间 → 来源 → 事件」压成一行纯文字，读不出时间顺序；横向轴 + 圆点
      // 让相邻改动的前后关系一眼可见，展开详情仍有整行宽度，不必横滚着读长文本。
      '.soul-history-list{display:flex;flex-direction:row;align-items:stretch;gap:0;margin:12px 0 0 0;padding:2px 2px 10px;list-style:none;overflow-x:auto;scrollbar-width:thin}',
      '.soul-history-item{position:relative;flex:0 0 216px;min-width:216px;display:flex;flex-direction:column;gap:8px;padding:0 8px 8px}',
      // 轴线从圆点中心连到下一个圆点中心（item 宽 216 = 轴宽 + 左右 padding 16）
      '.soul-history-axis{position:relative;height:16px;display:flex;align-items:center;justify-content:center}',
      '.soul-history-axis::before{content:"";position:absolute;left:50%;width:calc(100% + 16px);top:50%;height:1px;background:var(--dsw-alias-border-l3)}',
      '.soul-history-item:last-child .soul-history-axis::before{display:none}',
      '.soul-history-dot{position:relative;z-index:1;width:9px;height:9px;border-radius:50%;border:2px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-history-item-active .soul-history-dot{background:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px var(--dsw-alias-interactive-bg-hover)}',
      // 节点卡：时间为标题、来源徽标紧随、事件摘要最多两行，操作按钮在卡下方
      '.soul-history-item-main{display:flex;flex-direction:column;align-items:flex-start;gap:6px;flex:1;min-width:0;padding:10px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer}',
      '.soul-history-item-main:hover{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover))}',
      '.soul-history-item-main:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-history-item-active .soul-history-item-main{border-color:var(--dsw-alias-brand-primary)}',
      '.soul-history-time{flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;white-space:nowrap}',
      '.soul-history-source{flex:none;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}',
      '.soul-history-fields{width:100%;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--dsw-alias-label-secondary);word-break:break-word}',
      '.soul-history-item-actions{display:flex;align-items:center;gap:6px;flex:none}',
      // 24px → 28px，padding 也归到 sm 档的 0 10px（原先是自创的 0 8px）
      '.soul-history-action{box-sizing:border-box;flex:none;display:inline-flex;align-items:center;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.soul-history-action:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.soul-history-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.soul-history-detail{margin-top:4px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}',
      '.soul-history-diff{display:flex;flex-direction:column;gap:8px;padding-top:2px}',
      // 「展开即全文」：每行是一张小卡 —— 字段名跨整行，「原值 / 新值」自动分两列铺开，
      // 窄容器（或长文本）自动折回一列；两列都允许换行，不回到 88px 网格单行省略。
      '.soul-history-diff-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);font-size:12px;line-height:18px}',
      '.soul-history-diff-field{grid-column:1/-1;color:var(--dsw-alias-label-primary);font-weight:500;word-break:break-word}',
      // pre-wrap：介绍 / 自定义指令里的换行是内容的一部分，压成一行会看不出改了什么。
      '.soul-history-diff-cell{display:flex;flex-direction:column;gap:4px;min-width:0;padding:8px 10px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-module-platform)}',
      // 原值块叠浅灰底、新值块加品牌色左竖条，一眼分清「被替换掉的」与「现在的」；
      // 用 data-side 而非 :first-of-type，只有一侧的事件行也能正确着色。
      '.soul-history-diff-cell[data-side="from"]{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover))}',
      '.soul-history-diff-cell[data-side="to"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.soul-history-diff-tag{align-self:flex-start;padding:0 6px;border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-tertiary);background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover));font-size:11px;line-height:16px}',
      '.soul-history-diff-cell[data-side="to"] .soul-history-diff-tag{color:var(--dsw-alias-brand-primary)}',
      '.soul-history-diff-value{min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}',
      // 分页器（0.9.0-ai）：左按钮 / 页码 / 右按钮，纵向居中对齐
      '.soul-history-pager{align-self:flex-start;display:flex;align-items:center;gap:8px;margin-top:8px}',
      '.soul-history-pageinfo{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // —— 设置页「工作区绑定」分组（0.8.1-d）——
      // 外层容器只负责块间距：三段是 .soul-field，彼此之间要留出与其它分组一致的空。
      '.soul-bindings{display:flex;flex-direction:column;gap:14px}',
      // 尺寸全部抄本文件既有的宿主对齐规格：输入框复用 .soul-field 的控件规则，
      // 小按钮复用 .soul-history-action（24px 高 / 描边 / brand 文字），
      // 危险态复用 .soul-history-action-armed 的语义（实心危险色 + 换文案）。
      // 这里只补「绑定」独有的排版：路径与元信息的折叠、列表的树形前缀、当前目录的高亮。
      // 当前会话目录卡：一行等宽路径 + 两行元信息（生效人设 / 来源），
      // 路径靠 title 给全文、靠 shortenPath 截中段 —— 不换行，避免长路径把卡片撑高
      '.soul-bindings-current{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1)}',
      // 路径用等宽字体：宿主主题**没有** --dsw-font-mono 这个 token（实测校对过），
      // 引一个不存在的 var() 只会静默回退，所以这里直接给系统等宽字体栈。
      '.soul-bindings-path{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}',
      '.soul-bindings-meta{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 输入框 + 「选择目录…」同一行：按钮不缩放（flex:none），输入框吃满剩余宽度
      '.soul-bindings-new{display:flex;align-items:center;gap:8px;margin-bottom:8px}',
      '.soul-bindings-new:last-child{margin-bottom:0}',
      '.soul-bindings-new label{margin:0;flex:none}',
      // 0.9.0-ah：按钮改用宿主 ui.Button 后，这里**不能再覆盖 background / color**
      // —— 原先的 color:brand-primary 压住了宿主给的白字，hover 时深底深字变全黑。
      // 只保留布局：这一行的输入框吃掉剩余宽度，其余控件不缩放。
      '.soul-bindings-new > *{flex:none}',
      '.soul-bindings-new input{flex:1 1 auto;min-width:0}',
      // 人设下拉不许被压到看不见：flex:none + 固定最小宽度
      '.soul-bindings-new select{min-width:120px}',
      // 降级提示：与 .soul-status 同色同字号，贴在选择器原位（说明为什么按钮不见了）
      '.soul-bindings-hint{margin:-2px 0 8px 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 列表：与 .soul-history-list 同规格（紧凑、无项目符号）
      '.soul-bindings-rows{display:flex;flex-direction:column;gap:6px;margin:10px 0 0 0;padding:0;list-style:none}',
      '.soul-bindings-row{display:flex;align-items:center;gap:6px;min-height:32px;padding:4px 8px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1)}',
      // 高亮命中当前会话的那一条：左侧一道 brand 竖条，比整块上色更安静
      '.soul-bindings-row[data-current="true"]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.soul-bindings-tree{flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      // 目录名是这一行的主体：吃掉剩余宽度，过长则省略（全文在 title）
      '.soul-bindings-dir{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}',
      '.soul-bindings-here{flex:none;padding:0 6px;border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary);font-size:11px;line-height:18px}',
      '.soul-bindings-bad{flex:none;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}',
      '.soul-bindings-select{min-width:96px;max-width:160px}',
      // 解绑的「待确认」态由样式表末尾的统一规范接管。
      // 未绑定回落行：虚线框＝「这是规则、不是一条记录」
      '.soul-bindings-fallback{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:.5px dashed var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-sm)}',
      '.soul-bindings-fallback-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 「看到的不是全部」不是失败：用次要色，与红字错误（.soul-error）区分。
      // 宿主主题**没有**黄色 warning token（实测：--dsw-alias-label-warning /
      // --dsw-alias-state-warning-primary 都不存在），自己硬编一个黄色又会跟主题脱节，
      // 所以按「不重要但要知道」处理，与同组其它提示同色。
      '.soul-bindings-warning{color:var(--dsw-alias-label-secondary)}',
      // —— 二次确认态（armed）全站唯一规范 ——
      // 危险动作曾散落 8 套 armed 实现：有的只染红字、有的叠浅红底、有的变实心，
      // 用户看不出「再按一次」到底会不会真删。现在收束成一条语义：
      //   描边红字 = 危险预告；实心红底 + 反色字 = 再按就执行。
      // 放在样式表末尾，覆盖各按钮各自的普通态与 hover，避免再长出第 9 套。
      '.soul-button-danger-armed,.soul-persona-danger-armed,.soul-history-clear-armed,.soul-history-action-armed,.soul-ws-btn-armed,.soul-ws-action-armed,.soul-bindings-act-armed,.soul-ov-gc-armed{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground);border-color:var(--dsw-alias-state-error-primary)}',
      '.soul-button-danger-armed:hover:not(:disabled),.soul-persona-danger-armed:hover:not(:disabled),.soul-history-clear-armed:hover:not(:disabled),.soul-history-action-armed:hover:not(:disabled),.soul-ws-btn-armed:hover:not(:disabled),.soul-ws-action-armed:hover:not(:disabled),.soul-bindings-act-armed:hover:not(:disabled),.soul-ov-gc-armed:hover:not(:disabled){background:var(--dsw-alias-state-error-primary);filter:brightness(1.08)}',
      // 开了「减少动态效果」时：光轨层与卡片停动画。
      // 结果提示（绿字/红字）不需要在这里照顾 —— 它们是静态文字、没有动画。
      '@media (prefers-reduced-motion:reduce){.soul-trail-layer{animation:none}.soul-persona-card{animation:none!important;transition:none}}'
    ].join('')

    // 样式表按 content 对账，而不是「标签已存在就跳过」：插件热重载 / 模块重执行而页面没刷新时，
    // 旧版本留下的 <style> 还挂在 head 里。若跳过写入，会出现「DOM 是新类名、样式表是旧规则」——
    // 新加的按钮配色（如危险按钮）静默不生效，且看起来像是 className 没透传。
    const tagId = 'dsh-soul/styles.css'
    if (typeof document !== 'undefined') {
      try {
        let tag = document.querySelector(`style[data-plugin-css="${tagId}"]`)
        if (!tag) {
          tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-soul'
          tag.dataset.pluginCss = tagId
          document.head.appendChild(tag)
        }
        if (tag.textContent !== css) tag.textContent = css
      } catch {
        // DOM 不可用（极端宿主沙箱）时不阻塞插件加载
      }
    }

    // -------------------------------------------------------------------------
    // 文案词典（键集中英完全对齐；渲染器按槽位 locale 注入 t）
    // -------------------------------------------------------------------------

    const zh = {
      'nav.label': '个性化',
      'nav.panelLabel': 'Soul 人设总览',
      'settings.title': '个性化设置',
      'accordion.filled': '项已填写',
      'accordion.empty': '未填写',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': '加载失败',
      'accordion.personas': '个预设',
      'accordion.on': '已开启',
      'accordion.off': '未开启',
      'toggle.enabled': '启用个性化设置',
      'quick.enable': '开启个性化',
      'quick.disable': '关闭个性化',
      'quick.statusEnabled': '个性化已启用',
      'quick.custom': '自定义',
      'quick.statusDisabled': '个性化已关闭',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': '保存失败，请重试',
      'group.aboutYou': '关于你',
      'field.nickname': '用户昵称',
      'hint.nickname': 'Agent 在回复里用来称呼你。',
      'field.nicknamePlaceholder': '输入你的昵称，回复时会称呼你',
      'field.occupation': '用户职业',
      'hint.occupation': '帮助 Agent 判断你的技术背景与提问角度。',
      'field.occupationPlaceholder': '例如：软件工程师、学生、产品经理',
      'field.bio': '用户介绍',
      'hint.bio': '一句话背景，让回答更贴合你的处境。',
      'field.bioPlaceholder': '简单介绍自己，让回复更贴合你的背景',
      'group.traits': '特质',
      // 「我在这里改了，为什么那个会话没变」的答案。形态照「人设预设」那一区：
      // 一句话 + 一个问号，细节收在 tooltip 里（那一区的瘦身正是这个理由，C34 钉着）。
      // 规则而非状态 —— 设置页并不知道用户眼前是哪个会话（他可以同时开几个工作区），
      // 所以只陈述优先级，不假装能报出「当前绑定是谁」（那在绑定区里）。
      // 穷举「昵称、职业、介绍」只出现在问号里：正文用分组名「关于你」就够，那三个词
      // 就在上一区的标题与字段里，重列一遍是条款腔。
      'traits.scopeNote': '这里保存的特质不会作用于绑定了人设的工作区或目录。',
      'traits.scopeNoteMore': '优先级：会话覆盖 > 工作区绑定 > 目录绑定 > 全局设置。绑定是部分覆盖，只接管那个人设声明过的字段；「关于你」（昵称、职业、介绍）不在绑定范围内，永远用这里的值。',
      'field.style': '回复风格和语调',
      'hint.style': '设置 Agent 回复你的风格和语调，不影响功能。',
      'field.headingLists': '标题和列表',
      'hint.headingLists': '控制回答中标题和列表的使用程度。',
      'field.emoji': '表情符号',
      'hint.emoji': '控制回答中表情符号的使用程度。',
      'field.tables': '表格',
      'hint.tables': '控制回答中表格的使用程度。',
      'field.warmth': '亲切程度',
      'hint.warmth': '控制回答的友好与亲近程度。',
      'field.enthusiasm': '热情程度',
      'hint.enthusiasm': '控制回答的活力与情绪强度。',
      'field.replyLength': '回复长度',
      'field.activePersonaName': '最近使用的预设',
      'hint.replyLength': '控制回答篇幅；「适中」不额外约束，由 Agent 自行判断。',
      'field.language': '输出语言',
      'hint.language': '全局开关：决定回复语言与提示词语种，不属于角色特征，不进预设。',
      'field.instructions': '自定义指令',
      'hint.instructions': '补充角色、习惯等个性化要求；避免与上方的风格设置重复。',
      'field.instructionsPlaceholder': '输入自定义指令，可以是其他行为、回复风格和语调等偏好设置',
      'group.personas': '人设预设',
      'personas.save': '保存当前为预设',
      // 入口移出预设列表，跟着「特质」走（方案 A）；省略号表示点开会再问一步（名字）。
      // 「全局」不是修饰词：预设库只有全局那一份（config.personas），工作区/会话
      // 覆盖是另一层 —— 按钮写的是库与全局活动配置，不碰当前工作区的覆盖。
      'personas.saveAs': '存为全局预设…',
      // 更新到全局预设（0.9.0-s）：与「存为全局预设」并列 —— 前者覆盖已有，后者新建。
      'personas.updateTo': '更新到全局预设',
      'personas.updateNone': '还没有可更新的自建预设。内置预设不可修改。',
      'personas.updateCovers': '会把「关于你」之外的人格字段（风格、特质、长度、指令）写入所选预设。',
      'personas.updateExcludes': '不会包含昵称、职业、介绍 —— 它们不属于预设。',
      'notice.personaUpdated': '已更新预设「{name}」。',
      'personas.saveNameLabel': '新预设名称',
      'personas.artLabel': '插画（可选）',
      'personas.artReplace': '换图',
      'personas.artClear': '移除插画',
      'personas.artUpdated': '已更新插画',
      'personas.artCleared': '已恢复默认插画',
      'personas.artNone': '未选择',
      'personas.artRemove': '移除',
      'personas.artHint': 'PNG / JPEG / WebP，建议正方形，不超过 1.5 MB。',
      'personas.artPromptCopy': '复制生图提示词',
      'personas.artPromptDone': '已复制',
      'personas.artPromptShort': '提示词',
      'personas.artPromptCopied': '提示词已复制，粘给生图模型即可',
      'personas.artPromptFailed': '复制失败，请手动选择文本',
      'personas.artPromptManualTitle': '手动复制提示词',
      'personas.artPromptManual': '浏览器拦住了自动复制。下面的文本已全选，按 Ctrl+C（Mac 上 ⌘C）复制即可。',
      'personas.artTooLarge': '图片超过 1.5 MB',
      'personas.artUnsupported': '这张图打不开，请先转成 PNG / JPEG / WebP。',
      'personas.artType': '只支持 PNG / JPEG / WebP',
      'personas.artReadFailed': '读取图片失败',
      'personas.artUploadFailed': '插画没有上传成功（预设已保存）',
      'personas.saveConfirm': '保存',
      'personas.saveCovers': '将保存：回复风格和语调、特质、回复长度、输出语言、自定义指令',
      'personas.saveExcludes': '不含：昵称、职业、介绍（这些属于「关于你」，预设不动它们）',
      'personas.saveDraftWarn': '表单里还有未保存的编辑：保存预设后整份表单会回到已保存的设置，那些编辑会丢失。',
      'personas.confirmDeleteShort': '确认删除？',
      // —— 卡背（详情面）——
      'personas.details': '详情',
      'personas.flipBack': '返回',
      'personas.dims': '人设维度',
      'personas.customInstructions': '自定义指令',
      'personas.dimDefault': '默认',
      'personas.noCustomInstructions': '这个人设没有额外的自定义指令',
      'personas.savePlaceholder': '预设名称（1-30 字符）',
      'personas.use': '使用（全局）',
      'personas.active': '使用中',
      'personas.delete': '删除',
      'personas.prev': '上一个预设',
      'personas.next': '下一个预设',
      'personas.confirmDelete': '确定删除预设「{name}」？',
      'personas.empty': '暂无人设预设，保存当前配置后可一键切换',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': '人设预设加载失败：{reason}',
      'personas.builtin': '内置',
      'personas.drift': '当前配置与任何预设都不一致。',
      'personas.driftAction': '存为新预设',
      // 一句话就够了：用户的真实疑问只有「存了这个会不会连我的昵称也一起换掉」。
      // 「不可删除」不再写进正文 —— 每张内置卡上都挂着「内置」徽标、且根本没有删除按钮，
      // 说第二遍只是噪音。
      'personas.hint': '预设只含 Agent 的人格；你的昵称与自我介绍不随预设切换。',
      // hover 里的全文：原来那段正文原样保留在这里，需要细节的人仍能读到，
      // 不需要的人不必被它占两行。
      'personas.hintDetail': '预设有风格、特质（标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度）、回复长度、输出语言、自定义指令；不含「关于你」里的昵称、职业与自我介绍。内置预设随插件提供，不可删除。',
      'style.professional': '专业严谨',
      'style.casual': '轻松自然',
      'style.humorous': '幽默风趣',
      'style.roast': '吐槽达人',
      'style.efficient': '高效干练',
      'trait.headingLists.default': '默认',
      'trait.headingLists.more': '增强（采用清晰格式和列表结构）',
      'trait.headingLists.less': '减弱（使用更多段落文本）',
      'trait.emoji.default': '默认',
      'trait.emoji.more': '增强（使用较多表情符号）',
      'trait.emoji.less': '减弱（尽量减少使用表情符号）',
      'trait.tables.default': '默认',
      'trait.tables.more': '增强（优先用表格呈现对比与多字段信息）',
      'trait.tables.less': '减弱（避免使用表格，改用列表或段落）',
      'trait.warmth.default': '默认',
      'trait.warmth.more': '增强（更友好、更亲近）',
      'trait.warmth.less': '减弱（更专业、事实性更强）',
      'trait.enthusiasm.default': '默认',
      'trait.enthusiasm.more': '增强（更加活力充沛）',
      'trait.enthusiasm.less': '减弱（更加冷静沉着）',
      'trait.replyLength.concise': '简洁（只讲要点，不展开）',
      'trait.replyLength.normal': '适中（不额外约束）',
      'trait.replyLength.detailed': '详尽（充分展开背景与推理）',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': '简洁',
      'meta.replyLength.detailed': '详尽',
      'meta.headingLists.more': '多列表',
      'meta.headingLists.less': '少列表',
      'meta.emoji.more': '多表情',
      'meta.emoji.less': '少表情',
      'meta.tables.more': '多用表格',
      'meta.tables.less': '少用表格',
      'meta.warmth.more': '更亲切',
      'meta.warmth.less': '更专业',
      'meta.enthusiasm.more': '更活力',
      'meta.enthusiasm.less': '更冷静',
      'meta.language.zh': '中文',
      'meta.language.en': '英文',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': '工作区绑定',
      'bindings.hint': '绑定记住的是目录而不是会话：在绑定的目录（含子目录）里开的会话自动用这个人设。保存后立刻对活动会话生效，其他目录不受影响。',
      // 当前会话目录卡
      'bindings.currentTitle': '当前会话目录',
      'bindings.noSession': '当前没有活动会话，所以没有「现在用什么」可显示。',
      'bindings.noCwd': '这个会话没有工作目录，任何绑定都不会命中 —— 它会用全局配置。',
      'bindings.effective': '生效人设',
      'bindings.source': '来源',
      'bindings.sourceGlobal': '全局配置（没有绑定的目录都归它管）',
      'bindings.sourceInherited': '{dir}（上级目录继承）',
      'bindings.choose': '选择目录…',
      'bindings.manualLabel': '目录路径',
      'bindings.manualPlaceholder': '粘贴一个绝对路径，例如 D:\\项目A',
      'bindings.bindDir': '使用（目录）',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': '先填一个目录，或者点「选择目录…」。',
      'bindings.bound': '已绑定：{dir} → {name}',
      'bindings.unbound': '已解绑：{dir}',
      'bindings.unbindMissing': '这条绑定已经不在列表里了（可能是在别处删掉的），刷新一下即可。',
      'bindings.pickerUnavailable': '当前连接方式无法调起系统目录选择器，请手动粘贴路径。',
      'bindings.moreSessions': '另有 {count} 个活动会话',
      // 绑定列表
      'bindings.listTitle': '已绑定的目录',
      'bindings.loading': '加载中...',
      'bindings.loadFailed': '无法读取工作区绑定：{reason}',
      'bindings.empty': '还没有绑定任何目录。',
      'bindings.count': '共 {count} 条 · 最多 {max} 条',
      'bindings.here': '当前目录',
      'bindings.persona': '使用的人设',
      'bindings.unbind': '解绑',
      'bindings.unbindArmed': '确认解绑？',
      'bindings.invalid': '人设「{name}」已不存在',
      'bindings.invalidHint': '这条绑定不会生效，改绑或解绑它。',
      'bindings.dropped': '有 {count} 行无效记录已被忽略。',
      'bindings.warning': '绑定表可能不完整：{reason}',
      'bindings.maxPath': '路径上限 {max} 字符。',
      'bindings.fallback': '未绑定的目录使用全局配置',
      'bindings.change': '改',
      // —— 会话级人设（0.9.0-d）——
      // tab 标题：与设置页「个性化」、详情页「人设预设」同一套用词。
      'session.tabLabel': '人设',
      'session.title': '本会话的人设',
      'session.current': '当前生效',
      'session.workspace': '所属工作区',
      'session.workspaceUnknown': '未归入任何工作区',
      'session.source.global': '全局配置',
      'session.source.workspace': '工作区「{name}」',
      'session.source.directory': '目录绑定',
      'session.source.session': '本会话临时覆盖',
      'session.noPersona': '自定义（与任何预设都不匹配）',
      'session.overrideTitle': '临时改用',
      'session.overrideHint': '只影响这个会话；新会话仍按工作区或全局设置。',
      'session.pickPersona': '换成预设…',
      'session.customOverrides': '自定义字段',
      'session.clear': '取消本会话的临时人设',
      'session.cleared': '已取消本会话的临时人设，现在跟随上层配置。',
      'session.applied': '本会话已改用「{name}」。',
      'session.loading': '加载中...',
      'session.loadFailed': '无法读取本会话的人设：{reason}',
      'session.applyFailed': '设置失败：{reason}',
      'session.noOverrides': '没有临时覆盖。',
      'session.badge': '有覆盖',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': '本会话覆盖',
      'quick.scopeWorkspace': '工作区「{name}」',
      'quick.scopeDirectory': '目录绑定',
      'quick.scopeGlobal': '全局配置',
      'quick.scopeUnknown': '会话状态未知',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': '全局',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': '使用（本会话）',
      'session.pickHint': '点左侧任意一张卡，在这里查看它的完整人设。',
      'session.chipInUse': '使用中',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': '工作区人设',
      'workspaces.count': '{bound} / {total} 已绑定',
      'workspaces.hint': '工作区里的人设只作用于该工作区下的会话；未绑定的回落全局配置。',
      'workspaces.unbound': '未绑定',
      'workspaces.bind': '使用（工作区）',
      'workspaces.rebind': '改绑',
      'workspaces.unbind': '解除绑定',
      'workspaces.unbindArmed': '确认解除？',
      'workspaces.empty': '还没有工作区。在侧边栏「添加工作区」后回来这里配置人设。',
      'workspaces.loading': '加载中...',
      'workspaces.loadFailed': '无法读取工作区：{reason}',
      'workspaces.serverProblem': '宿主服务不可用：{reason}',
      'workspaces.invalid': '人设「{name}」已不存在',
      'workspaces.invalidHint': '这条绑定不会生效；改绑或解除它。',
      'workspaces.applied': '「{name}」已绑定到「{title}」。',
      'workspaces.unbindDone': '已解除「{title}」的人设绑定。',
      'workspaces.applyFailed': '设置失败：{reason}',
      'workspaces.pickPersona': '选择人设',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': '会话覆盖',
      'sessions.hint': '会话里临时改过的人设。会话不存在后会先观察 30 天，确认不回再清理。',
      'sessions.scanning': '正在检查…',
      'sessions.scanFailed': '无法完成检查：{reason}',
      'sessions.scanIncomplete': '宿主未提供会话清单，本次不做任何判定 —— 「没看到」不等于「已删除」。',
      'sessions.summary': '共 {total} 个 · 待观察 {markable} · 可回收 {collectable} · 损坏 {quarantine}',
      'sessions.collect': '清理可回收项',
      'sessions.collectArmed': '确认清理 {count} 项？',
      'sessions.collected': '已清理 {count} 项。',
      'sessions.nothing': '没有可回收的条目。',
      'sessions.previewHint': '预览不会删除任何文件；确认后才会真的清理。',
      // 这组里 4 项只有「人设变更需确认」真的与 Agent 工具（set_persona）有关，
      // 其余三项（引用 / 侧栏 / 光轨）都是界面与交互。叫「Agent 工具」名不副实 ——
      // 用户也是看到「输入框光轨」出现在这一组里才发现歧义的。
      'group.tool': '交互与界面',
      'field.toolConfirm': '人设变更需确认',
      'field.quoteAsContext': '引用作为上下文',
      'hint.quoteAsContext': '默认关闭。DSH 官方已内置「消息引用」功能（在回答里选中文字 → 点引用，会插入输入框成为引用块，可见可编辑），推荐优先使用官方功能。开启本项后，引用不进你的消息正文，而是作为运行时上下文随下一轮请求送达模型。',
      'field.showOverviewInSidebar': '在侧边栏显示人设总览',
      'hint.showOverviewInSidebar': '默认关闭，不占用侧栏位置；打开后侧栏才会出现图标。想进入总览时，也可以在插件详情页里打开。',
      'action.openOverview': '打开人设总览',
      'field.showQuickToggle': '显示输入框快捷开关',
      'field.subagentInheritPersona': '子代理继承人设',
      'hint.subagentInheritPersona': '子代理是你派出去干活的助手，不是聊天的对象。默认沿用你当前的人设；关掉后它不再带任何性格与称呼，只按任务本身工作。',
      'field.subagentPersona': '子代理默认人设',
      'hint.subagentPersona': '关闭继承后子代理默认无人设；想让它们统一带一张卡就在这里选。',
      'option.subagentPersonaNone': '无（不带人设）',
      'hint.showQuickToggle': '输入框左侧的「个性化已启用」按钮，点一下就能开关个性化，不必进设置页。关掉后该按钮不显示，只能从设置页切换。',
      'hint.overviewEntry': '在插件详情页直接打开人设总览面板 —— 侧边栏关闭该入口后，这里是常驻的去处。',
      'quote.actionFloat': '引用这段',
      'quote.sentBadge': '{count} 个已选文本片段',
      'quote.sentItem': '引用{index}：{text}',
      'quote.queueMark': '含引用',
      'quote.queueMarkHint': '这条排队消息发出时会携带当前引用',
      'quote.actionHint': '选中回答里的一段文字后点此，作为上下文随下一轮请求送达模型',
      'quote.dockTitle': '引用（{count}）',
      'quote.clear': '清空',
      'quote.remove': '删除这条引用',
      'hint.toolConfirm': '开启后，Agent 改人设会先经宿主审批（允许一次 / 拒绝）；若审批通道不可用，会在输入框上方给出待确认提议，确认前不会生效。',
      'hint.toolConfirmDisabled': '当前会话的审批通道已禁用，不会弹出审批面板；Agent 的改动会作为待确认提议出现在输入框上方。',
      'proposal.title': 'Agent 提议修改人设',
      'proposal.note': '确认前不会生效',
      'proposal.allow': '允许一次',
      'proposal.reject': '拒绝',
      'proposal.gone': '这条提议已经处理过了',
      // —— 变更记录（0.8.0）——
      'group.history': '变更记录',
      'history.empty': '还没有任何变更记录。',
      'history.loading': '加载中...',
      'history.loadFailed': '无法读取变更记录：{reason}',
      'history.summary': '最近 {count} 条 · 最多保留 {max} 条',
      'history.prev': '上一页',
      'history.next': '下一页',
      'history.pageInfo': '第 {page} / {total} 页 · 共 {count} 条',
      'history.clear': '清空记录',
      'history.filterSource': '按来源筛选',
      'history.filterAll': '全部来源',
      'history.export': '导出记录',
      'history.exported': '已导出 {count} 条变更记录',
      'history.exportFailed': '导出变更记录失败：{reason}',
      'history.filteredSummary': '筛选结果 {count} 条 · 共 {total} 条',
      'history.filterClear': '清除筛选',
      'history.clearAll': '清空全部记录',
      'history.clearAllArmed': '确认清空全部 {total} 条？（不止当前筛选的 {count} 条）',
      'history.filterAction': '按动作筛选',
      'history.filterAllActions': '全部动作',
      'history.action.save': '保存配置',
      'history.action.reset': '重置默认',
      'history.action.use': '应用预设',
      'history.action.savePreset': '存为预设',
      'history.action.deletePreset': '删除预设',
      'history.action.restorePreset': '恢复预设',
      'history.action.rollback': '撤销',
      'history.action.nickname': '修改昵称',
      'history.action.enable': '启用',
      'history.action.disable': '关闭',
      'history.action.set': '设置字段',
      'history.action.confirm': '确认',
      'history.action.setPersona': '设置人设',
      'history.action.import': '导入预设',
      'history.action.update': 'レコード更新',
      'history.clearArmed': '确认清空？',
      'history.clearDone': '已清空 {count} 条变更记录。',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**
      // （连同它之后的），不是「切回那天的状态」。
      'history.restore': '撤销这一次',
      'history.restoreArmed': '撤销？',
      'history.restoreDone': '已撤销 {count} 次改动。',
      'history.restoreUnchanged': '在撤销之前，这些改动就已经被后续改动改回去了。',
      'history.restorePreset': '恢复此预设',
      'history.restorePresetDone': '已恢复预设「{name}」。',
      'history.restorePresetSkipped': '未恢复「{name}」：{reason}',
      'history.skip.exists': '当前已有同名的预设',
      'history.skip.builtin': '这是内置预设',
      'history.skip.invalid-name': '名字不合法',
      'history.restoreSkippedNote': '已恢复 {count} 个，另有 {skipped} 个未恢复。',
      'history.diverged': '记录与当前配置对不上，无法撤销。可能有人手工改过配置文件。',
      'history.warning': '记录可能不完整：{reason}',
      'history.footer': '撤销人设配置、预设库与工作区绑定改动。',
      'history.fields': '涉及 {fields}',
      'history.field.from': '原值',
      'history.field.to': '新值',
      'history.personasAdded': '新增预设 {names}',
      'history.personasRemoved': '删除预设 {names}',
      'history.personasUpdated': '覆盖预设 {names}',
      'history.workspacesBound': '绑定工作区 {names}',
      'history.workspacesUnbound': '解绑工作区 {names}',
      'history.workspacesRebound': '改绑工作区 {names}',
      'transfer.title': '预设包迁移',
      'transfer.hint': '只迁移自建预设，不含「关于你」与当前配置；导入只新增、不覆盖同名，可在变更记录中撤销。',
      'transfer.export': '导出预设包',
      'transfer.import': '导入预设包',
      'transfer.exported': '已导出 {count} 个自建预设',
      'transfer.imported': '已新增 {added} 个预设，跳过 {skipped} 个同名或内容相同的预设',
      'transfer.failed': '预设包操作失败：{reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      // 折叠行里「应用预设 · 自定义指令」答不了「应用的是什么」；有 label 时拼在来源后面。
      'history.labelSuffix': '：{label}',
      'history.source.web': '网页保存',
      'history.source.command': '斜杠命令',
      'history.source.tool': 'Agent 工具',
      'history.source.service': '插件调用',
      'history.source.persona': '应用预设',
      'history.source.rollback': '撤销',
      'history.source.restorePersona': '恢复预设',
      // 导入包的时间线来源徽标（按 action 判定，兼容旧记录）与工作区覆盖里的预设引用字段名
      'history.source.import': '导入预设',
      'history.field.personaRef': '绑定预设',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      // 服务端没带回容量上限时的退路：宁可不提「最多保留 N 条」，也不编一个数字出来。
      'history.summaryCount': '最近 {count} 条',
      // 双入口（0.8.1）：主入口在插件详情页，设置页不再留独立指引行（突兀且占地）；
      // 变更记录的主入口在插件详情页。这里不再罗列「撤销、恢复预设、清空都在那里」
      // —— 那是三个按钮的名字，点进去自然看得到；罗列只会把一行提示撑成一段话。
      'history.entryHint': '改动都能撤销',
      // hover 全文：具体的「在哪儿、能做什么」。正文只留一句判断，细节按需展开。
      'history.entryHintMore': '变更记录在插件详情页（插件管理 → 已安装插件 → dsh-soul）：撤销某次改动及其之后的全部改动、恢复被删的预设、清空记录，都在那里。',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': '保留条数',
      'history.maxEntriesHint': '变更记录最多保留多少条。超出后自动丢弃最旧的记录；条数越多，可撤销的范围越大。',
      'history.maxEntriesDefault': '{count} 条（默认）',
      'history.maxEntriesOption': '{count} 条',
      'history.maxEntriesSaved': '保留条数已改为 {count} 条。',
      'history.timeJustNow': '刚刚',
      'history.timeMinutes': '{count} 分钟前',
      'history.timeHours': '{count} 小时前',
      'history.timeDays': '{count} 天前',
      // 空值必须显式画出来：留空会被读成「渲染坏了」，而「这次把它清空了」是一条事实
      'history.valueEmpty': '（空）',
      // 服务端不记空条目，所以这一句正常情况下到不了屏幕；但记录文件是可以被手工
      // 改坏的，真遇到时宁可写「无字段变化」，也不要显示成裸键名 history.emptyFields。
      'history.emptyFields': '无字段变化',
      // 分区保存：按钮文字点名存的是哪一区。全局按钮删掉后（0.12 分段保存），
      // 「已保存」必须能回答「存的哪一部分」，否则两区各自亮按钮时无从区分。
      'button.saveAbout': '保存关于你',
      'button.saveTraits': '保存特质',
      'notice.savedAbout': '「关于你」已保存。',
      'notice.savedTraits': '「特质」已保存。',
      'group.advanced': '高级选项',
      'hint.immediateApply': '这一组的改动即时生效，不需要再点保存。',
      'hint.needsSave': '需点保存',
      'hint.immediate': '即时生效',
      'hint.reset': '把全部人设与界面字段一次性恢复默认值，立即写入。',
      'reset.confirmTitle': '重置为默认值？',
      'reset.confirmBody': '关于你、特质、交互与界面的所有设置都会回到默认值。',
      'reset.confirmKeeps': '预设库与会话历史不受影响。',
      'reset.confirmDraft': '表单里还有未保存的编辑：重置只改已保存的配置，那些编辑仍留在表单里。',
      'reset.confirmButton': '确认重置',
      'status.unsavedShort': '未保存',
      'trail.colorInvalid': '色值需为 6 位十六进制（如 #679EFE），暂时未保存。',
      'button.saving': '保存中...',
      'button.cancel': '取消',
      'button.reset': '重置默认',
      'status.loading': '加载中...',
      'status.unsaved': '有未保存的更改',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      // 保存类成功提示不再走 toast（宿主那里根本不用 toast 报成功），
      // 文案对齐宿主语气：句末带句号、不带 emoji（宿主绿字没有装饰符号）
      'notice.saved': '设置已保存。',
      'notice.noChanges': '配置无变化。',
      'notice.reset': '已重置为默认值。',
      'notice.resetRecovered': '已重置为默认值（损坏的配置已备份）。',
      'notice.personaSaved': '已保存预设「{name}」。',
      'notice.personaSavedAndApplied': '已保存并应用预设「{name}」。',
      'personas.applyAfterSave': '保存后立即应用',
      'sidebar.personaTip': '人设：{name}',
      'sidebar.personaRow': '人设',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Soul 人设总览',
      'ov.current': '当前生效',
      'ov.global': '全局配置',
      'ov.managePersonas': '管理预设',
      'ov.workspaces': '工作区绑定',
      'ov.wsCount': '{count} 个工作区 · 按最近活跃排序',
      'ov.openDetail': '打开插件详情页',
      'ov.inheritGlobal': '跟随全局',
      'ov.invalid': '人设「{name}」已不存在',
      'ov.fix': '修复',
      'ov.fixTitle': '选择一个人设重新绑定',
      'ov.rebindPick': '改绑到：',
      'ov.switch': '使用（全局）▾',
      'ov.switchClose': '收起 ▴',
      'ov.switchTitle': '换一个全局人设',
      'ov.switchPick': '切换为：',
      'ov.rebindNoPresets': '没有可用的人设',
      'ov.sessionsCount': '{count} 个会话',
      'ov.presets': '预设库',
      'ov.customGroup': '自建（{count}）',
      'ov.builtinGroup': '内置（{count}）',
      'ov.saveAs': '存为预设…',
      'ov.manage': '管理',
      'ov.loading': '加载中…',
      'ov.loadFailed': '无法读取总览：{reason}',
      'ov.emptyWorkspaces': '宿主没有返回任何工作区。',
      'ov.sessionOverride': '本会话覆盖',
      'ov.sessionFollowWs': '跟随工作区',
      'ov.sessionFollowUpper': '跟随上层',
      'ov.source.workspace': '工作区覆盖',
      'ov.source.directory': '目录绑定',
      'ov.source.global': '跟随全局',
      'ov.fieldSources': '字段来源',
      'ov.untitledSession': '（未命名会话）',
      'ov.blankSession': '（空会话 · 未开始对话）',
      'ov.showBlank': '显示 {count} 个空会话',
      'ov.hideBlank': '隐藏 {count} 个空会话',
      'ov.unassigned': '未归属工作区的会话',
      'ov.noteActivity': '只列活动会话（宿主 agents.list() 的边界）。工作区行上的会话数来自工作区注册表，可能包含未打开的会话。',
      'ov.noteActivityUnknown': '读不到会话时间，活跃排序不可用。',
      'ov.noteInvalid': '失效绑定点「修复」会打开插件详情页 —— 那里能改绑到有效的人设。',
      'ov.justNow': '刚刚',
      'ov.minutesAgo': '{n} 分钟前',
      'ov.hoursAgo': '{n} 小时前',
      'ov.daysAgo': '{n} 天前',
      'ov.neverActive': '无会话',
      'ov.customName': '自定义',
      'ov.moreSessions': '还有 {count} 个更早的会话',
      'ov.openSessionTitle': '在主视图打开这个会话',
      'ov.openNoService': '无法跳转：当前连接拿不到工作区服务',
      'ov.openFailed': '打开会话失败：{reason}',
      'ov.openErrorDismiss': '关闭提示',
      'ov.gcTitle': '会话覆盖维护',
      'ov.gcCheck': '检查',
      'ov.gcRecheck': '重新检查',
      'ov.presetsHint': '预设的增删改在「设置 → 个性化 → 人设预设」里。',
      'ov.filterArchivedMissing': '读不到归档状态，可能列出已归档的会话。',
      'ov.filterChildrenMissing': '读不到子代理会话信息，可能多列出几个会话。',
      'ov.countMatchesSidebar': '只列侧栏可见的会话（已排除归档与子代理会话）。',
      'ov.noteActivityHint': '展开可看该工作区下的活动会话。',
      'personas.applyAfterSaveHint': '不勾选则保留当前配置不变（表单恢复到已保存的设置）',
      'notice.personaUsed': '已应用预设「{name}」。',
      'notice.personaUnchanged': '预设与当前配置一致。',
      'notice.personaDeleted': '已删除预设「{name}」。',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ 设置已保存',
      'toast.noChanges': '✅ 配置无变化',
      'toast.reset': '✅ 已重置为默认值',
      'toast.resetRecovered': '✅ 已重置为默认值（损坏的配置已备份）',
      'toast.resetFailed': '❌ 重置失败',
      'toast.personaSaved': '✅ 预设已保存',
      'toast.personaUsed': '✅ 预设已应用',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ 预设仅部分应用，以下字段取值非法已跳过：{fields}',
      'toast.personaUnchanged': 'ℹ 预设与当前配置一致',
      'toast.personaDeleted': '✅ 预设已删除',
      'prompt.title': '当前生效提示词',
      'prompt.summaryEnabled': '已启用',
      'prompt.summaryDisabled': '已禁用',
      'prompt.summaryChars': '{n} 字符',
      'prompt.loading': '提示词加载中...',
      'prompt.empty': '（个性化已禁用，提示词为空）',
      'prompt.chars': '当前字符数：{n}',
      'prompt.titleDraft': '保存后将生效的提示词',
      'prompt.summaryDraft': '{n} 字符 · 未保存',
      'prompt.invalid': '以下字段未通过校验，未计入本次预览：{fields}',
      // 列表分隔符：中文用顿号、英文用逗号 + 空格。此前英文界面里也硬编码「、」，
      // 会渲染成 `...excluded from this preview: style、tables`（中英混排）。
      'common.listSep': '、',
      'toast.saveFailed': '❌ 保存失败，请检查配置',
      'toast.fieldIgnored': '服务端没有接受这一项（可能需要重启 dsh web 后再试）',
      'trail.enable': '启用输入框光轨',
      'field.runIndicator': '启用侧栏光轨',
      'field.runShape': '形状',
      'runShape.ring': '整圈',
      'runShape.arc': '缺口环',
      'runShape.spark': '四芒星',
      'runShape.dot': '实心点',
      'hint.runIndicator': '会话跑起来时，侧栏那一行会亮起一圈流光边框、一层淡色底，标题也会加粗；颜色与快慢沿用光轨设置。关掉后完全回到宿主原样。',
      'trail.color': '光轨颜色',
      'trail.speed': '流动速度',
      'trail.speed.slow': '慢',
      'trail.speed.normal': '中',
      'trail.speed.fast': '快',
      'trail.width': '光轨粗细',
      'trail.width.thin': '细',
      'trail.width.normal': '中',
      'trail.width.thick': '粗',
      'trail.appearance': '光轨颜色与速度',
      'hint.trailShared': '输入框与侧栏共用这份颜色与速度。',
      'runPreview.on': '开启',
      'runPreview.off': '关闭',
      'runPreview.title': '调整登录流程',
      'runPreview.hint': '示意图：左侧为关闭、右侧为开启，不随上方开关变化',
      'trail.preview': '效果示例',
      'trail.previewText': 'Agent 回复时，输入框边框会出现流动的光轨',
      'hint.trail': 'Agent 回复期间，输入框边框显示沿边流动的光轨。点击色块、使用取色器，或直接填写十六进制色值（如 #679EFE）。',
      'field.languageUseUi': '改用界面语言（{language}）',
      'hint.languageUseUi': '把输出语言设为当前的界面语言。只改这一次，之后仍可手动切换。',
      'personas.instructionsLangNote': '指令正文按输出语言显示（当前：{language}）'
    }

    const en = {
      'nav.label': 'Personalization',
      'nav.panelLabel': 'Soul persona overview',
      'settings.title': 'Personalization Settings',
      'accordion.filled': 'fields filled',
      'accordion.empty': 'No fields set',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': 'Failed to load',
      'accordion.personas': 'personas',
      'accordion.on': 'enabled',
      'accordion.off': 'disabled',
      'toggle.enabled': 'Enable personalization',
      'quick.enable': 'Enable personalization',
      'quick.disable': 'Disable personalization',
      'quick.statusEnabled': 'Personalization enabled',
      'quick.custom': 'Custom',
      'quick.statusDisabled': 'Personalization disabled',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': 'Save failed, please retry',
      'group.aboutYou': 'About you',
      'field.nickname': 'Nickname',
      'hint.nickname': 'Hint: how the agent addresses you in replies.',
      'field.nicknamePlaceholder': 'Your nickname — the agent will address you by it',
      'field.occupation': 'Occupation',
      'hint.occupation': 'Helps the agent judge your background and angle.',
      'field.occupationPlaceholder': 'e.g. software engineer, student, product manager',
      'field.bio': 'Bio',
      'hint.bio': 'A line of context so answers fit your situation.',
      'field.bioPlaceholder': 'A short introduction so replies fit your background',
      'group.traits': 'Traits',
      'traits.scopeNote': 'Traits saved here do not apply to workspaces or directories that have a persona bound.',
      'traits.scopeNoteMore': 'Precedence: session override > workspace binding > directory binding > global settings. A binding is partial — it takes over only the fields that persona actually declares. "About you" (nickname, occupation, bio) falls outside that scope and always comes from here.',
      'field.style': 'Reply style & tone',
      'hint.style': 'Sets the reply style & tone; functional behavior is unaffected.',
      'field.headingLists': 'Headings & lists',
      'hint.headingLists': 'Controls how much answers rely on headings and lists.',
      'field.emoji': 'Emoji',
      'hint.emoji': 'Controls how much emoji appears in replies.',
      'field.tables': 'Tables',
      'hint.tables': 'Controls how much tables appear in replies.',
      'field.warmth': 'Warmth',
      'hint.warmth': 'Controls how friendly and approachable replies sound.',
      'field.enthusiasm': 'Enthusiasm',
      'hint.enthusiasm': 'Controls how energetic and upbeat replies sound.',
      'field.replyLength': 'Reply length',
      'field.activePersonaName': 'Last used persona',
      'hint.replyLength': 'Controls reply length; "Balanced" adds no constraint and lets the agent decide.',
      'field.language': 'Output language',
      'hint.language': 'Global switch: reply language and prompt language. Not a persona trait; presets do not store it.',
      'field.instructions': 'Custom instructions',
      'hint.instructions': 'Extra persona or habit requirements. Avoid duplicating the style settings above.',
      'field.instructionsPlaceholder': 'Custom instructions — other behaviors, style or tone preferences',
      'group.personas': 'Personas',
      'personas.save': 'Save current as persona',
      'personas.saveAs': 'Save as global persona…',
      'personas.updateTo': 'Update global persona',
      'personas.updateNone': 'No editable custom presets yet. Built-in presets cannot be modified.',
      'personas.updateCovers': 'Writes the persona fields (style, traits, length, instructions) into the selected preset.',
      'personas.updateExcludes': 'Nickname, occupation and bio are not included — they are not part of a persona.',
      'notice.personaUpdated': 'Updated preset "{name}".',
      'personas.saveNameLabel': 'New persona name',
      'personas.artLabel': 'Artwork (optional)',
      'personas.artReplace': 'Change image',
      'personas.artClear': 'Remove artwork',
      'personas.artUpdated': 'Artwork updated',
      'personas.artCleared': 'Reverted to the default artwork',
      'personas.artNone': 'None selected',
      'personas.artRemove': 'Remove',
      'personas.artHint': 'PNG / JPEG / WebP, square preferred, up to 1.5 MB.',
      'personas.artPromptCopy': 'Copy image prompt',
      'personas.artPromptDone': 'Copied',
      'personas.artPromptShort': 'Prompt',
      'personas.artPromptCopied': 'Prompt copied — paste it into your image generator',
      'personas.artPromptFailed': 'Could not copy the prompt',
      'personas.artPromptManualTitle': 'Copy the prompt manually',
      'personas.artPromptManual': 'The browser blocked automatic copying. The text below is already selected — press Ctrl+C (⌘C on a Mac).',
      'personas.artTooLarge': 'Image is larger than 1.5 MB',
      'personas.artUnsupported': 'This image could not be opened — convert it to PNG / JPEG / WebP first.',
      'personas.artType': 'Only PNG / JPEG / WebP are supported',
      'personas.artReadFailed': 'Could not read the image',
      'personas.artUploadFailed': 'Artwork was not uploaded (the persona was saved)',
      'personas.saveConfirm': 'Save',
      'personas.saveCovers': 'Saves: reply style & tone, traits, reply length, reply language, custom instructions',
      'personas.saveExcludes': 'Excludes: nickname, occupation, bio (those are "About you" — personas never touch them)',
      'personas.saveDraftWarn': 'You have unsaved edits in the form: saving a preset reverts the whole form to your saved settings, so those edits will be lost.',
      'personas.confirmDeleteShort': 'Confirm delete?',
      'personas.details': 'Details',
      'personas.flipBack': 'Back',
      'personas.dims': 'Persona dimensions',
      'personas.customInstructions': 'Custom instructions',
      'personas.dimDefault': 'Default',
      'personas.noCustomInstructions': 'This persona adds no custom instructions',
      'personas.savePlaceholder': 'Persona name (1-30 chars)',
      'personas.use': 'Use (global)',
      'personas.active': 'Active',
      'personas.delete': 'Delete',
      'personas.prev': 'Previous persona',
      'personas.next': 'Next persona',
      'personas.confirmDelete': 'Delete persona "{name}"?',
      'personas.empty': 'No personas yet — save the current config to switch with one click',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'Failed to load personas: {reason}',
      'personas.builtin': 'Built-in',
      'personas.drift': 'The current config matches no preset.',
      'personas.driftAction': 'Save as new preset',
      'personas.hint': 'Personas hold only the agent personality; your nickname and bio never switch with a persona.',
      'personas.hintDetail': 'A persona covers style, traits (headings & lists / emoji / tables / warmth / enthusiasm), reply length, reply language and custom instructions — never the nickname, occupation or bio under "About you". Built-in personas ship with the plugin and cannot be deleted.',
      'style.professional': 'Professional',
      'style.casual': 'Casual',
      'style.humorous': 'Humorous',
      'style.roast': 'Roast Master',
      'style.efficient': 'Efficient',
      'trait.headingLists.default': 'Default',
      'trait.headingLists.more': 'More (clear formatting with headings and lists)',
      'trait.headingLists.less': 'Less (more paragraph text)',
      'trait.emoji.default': 'Default',
      'trait.emoji.more': 'More (frequent emoji usage)',
      'trait.emoji.less': 'Less (minimal emoji usage)',
      'trait.tables.default': 'Default',
      'trait.tables.more': 'More (prefer tables for comparisons and multi-field data)',
      'trait.tables.less': 'Less (avoid tables; use lists or paragraphs)',
      'trait.warmth.default': 'Default',
      'trait.warmth.more': 'More (warmer and more approachable)',
      'trait.warmth.less': 'Less (more professional and fact-focused)',
      'trait.enthusiasm.default': 'Default',
      'trait.enthusiasm.more': 'More (more energetic and upbeat)',
      'trait.enthusiasm.less': 'Less (calmer and more composed)',
      'trait.replyLength.concise': 'Concise (key points only)',
      'trait.replyLength.normal': 'Balanced (no extra constraint)',
      'trait.replyLength.detailed': 'Detailed (expand background and reasoning)',
      // Short labels for the persona row summary (trait.* full text is too long)
      'meta.replyLength.concise': 'Concise',
      'meta.replyLength.detailed': 'Detailed',
      'meta.headingLists.more': 'More lists',
      'meta.headingLists.less': 'Fewer lists',
      'meta.emoji.more': 'More emoji',
      'meta.emoji.less': 'Less emoji',
      'meta.tables.more': 'More tables',
      'meta.tables.less': 'Fewer tables',
      'meta.warmth.more': 'Warmer',
      'meta.warmth.less': 'More formal',
      'meta.enthusiasm.more': 'More upbeat',
      'meta.enthusiasm.less': 'Calmer',
      'meta.language.zh': 'Chinese',
      'meta.language.en': 'English',
      // —— Workspace bindings (0.8.1) ——
      'group.bindings': 'Workspace bindings',
      'bindings.hint': 'A binding remembers a directory, not a session: sessions opened in that directory (or below it) use the bound persona. Saving takes effect for active sessions right away; other directories are untouched.',
      'bindings.currentTitle': 'Current session directory',
      'bindings.noSession': 'No active session, so there is no "in effect right now" to show.',
      'bindings.noCwd': 'This session has no working directory, so no binding can match it — it uses the global config.',
      'bindings.effective': 'Persona in effect',
      'bindings.source': 'Source',
      'bindings.sourceGlobal': 'Global config (everything unbound falls back to it)',
      'bindings.sourceInherited': '{dir} (inherited from a parent directory)',
      'bindings.choose': 'Choose directory…',
      'bindings.manualLabel': 'Directory path',
      'bindings.manualPlaceholder': 'Paste an absolute path, e.g. D:\\project-a',
      'bindings.bindDir': 'Use (directory)',
      'bindings.needDir': 'Enter a directory first, or use "Choose directory…".',
      'bindings.bound': 'Bound: {dir} → {name}',
      'bindings.unbound': 'Unbound: {dir}',
      'bindings.unbindMissing': 'This binding is no longer in the list (it was probably removed elsewhere); reload to refresh.',
      'bindings.pickerUnavailable': 'This connection cannot open the system directory picker; paste the path instead.',
      'bindings.moreSessions': '{count} more active session(s)',
      'bindings.listTitle': 'Bound directories',
      'bindings.loading': 'Loading...',
      'bindings.loadFailed': 'Could not read the workspace bindings: {reason}',
      'bindings.empty': 'No directory is bound yet.',
      'bindings.count': '{count} total · up to {max}',
      'bindings.here': 'This directory',
      'bindings.persona': 'Persona',
      'bindings.unbind': 'Unbind',
      'bindings.unbindArmed': 'Unbind it?',
      'bindings.invalid': 'Persona "{name}" no longer exists',
      'bindings.invalidHint': 'This binding will not take effect; rebind or remove it.',
      'bindings.dropped': '{count} invalid line(s) were ignored.',
      'bindings.warning': 'The binding table may be incomplete: {reason}',
      'bindings.maxPath': 'Path limit {max} characters.',
      'bindings.fallback': 'Unbound directories use the global config',
      'bindings.change': 'Change',
      'session.tabLabel': 'Persona',
      'session.title': 'Persona for this session',
      'session.current': 'In effect',
      'session.workspace': 'Workspace',
      'session.workspaceUnknown': 'Not in any workspace',
      'session.source.global': 'Global config',
      'session.source.workspace': 'Workspace "{name}"',
      'session.source.directory': 'Directory binding',
      'session.source.session': 'Temporary override for this session',
      'session.noPersona': 'Custom (matches no preset)',
      'session.overrideTitle': 'Temporarily use',
      'session.overrideHint': 'Affects this session only; new sessions follow the workspace or global setting.',
      'session.pickPersona': 'Switch to a preset…',
      'session.customOverrides': 'Custom fields',
      'session.clear': 'Remove this session\'s temporary persona',
      'session.cleared': "Removed this session's temporary persona; it now follows the upper scopes.",
      'session.applied': 'This session now uses "{name}".',
      'session.loading': 'Loading...',
      'session.loadFailed': 'Could not read this session\'s persona: {reason}',
      'session.applyFailed': 'Could not apply: {reason}',
      'session.noOverrides': 'No temporary override.',
      'session.badge': 'overridden',
      'quick.scopeSession': 'this session',
      'quick.scopeWorkspace': 'workspace "{name}"',
      'quick.scopeDirectory': 'directory binding',
      'quick.scopeGlobal': 'global config',
      'quick.scopeUnknown': 'session state unknown',
      'personas.scopeGlobal': 'Global',
      'session.useCard': 'Use (this session)',
      'session.pickHint': 'Pick a card on the left to see its full persona here.',
      'session.chipInUse': 'In use',
      'workspaces.title': 'Workspace personas',
      'workspaces.count': '{bound} / {total} bound',
      'workspaces.hint': 'A workspace persona applies only to sessions opened in that workspace; unbound workspaces fall back to the global config.',
      'workspaces.unbound': 'Not bound',
      'workspaces.bind': 'Use (workspace)',
      'workspaces.rebind': 'Change',
      'workspaces.unbind': 'Unbind',
      'workspaces.unbindArmed': 'Unbind?',
      'workspaces.empty': 'No workspaces yet. Add one from the sidebar, then come back here to set its persona.',
      'workspaces.loading': 'Loading...',
      'workspaces.loadFailed': 'Could not read workspaces: {reason}',
      'workspaces.serverProblem': 'Host service unavailable: {reason}',
      'workspaces.invalid': 'Persona "{name}" no longer exists',
      'workspaces.invalidHint': 'This binding will not take effect; rebind or remove it.',
      'workspaces.applied': '"{name}" is now bound to "{title}".',
      'workspaces.unbindDone': 'Unbound the persona from "{title}".',
      'workspaces.applyFailed': 'Could not apply: {reason}',
      'workspaces.pickPersona': 'Pick a persona',
      'sessions.title': 'Session overrides',
      'sessions.hint': 'Personas changed for a single session. After the session disappears they are watched for 30 days before cleanup.',
      'sessions.scanning': 'Checking…',
      'sessions.scanFailed': 'Could not finish the check: {reason}',
      'sessions.scanIncomplete': 'The host did not provide a session list, so nothing was decided — "not seen" is not "deleted".',
      'sessions.summary': '{total} total · {markable} watching · {collectable} collectable · {quarantine} corrupt',
      'sessions.collect': 'Clean up collectable',
      'sessions.collectArmed': 'Delete {count} item(s)?',
      'sessions.collected': 'Cleaned up {count} item(s).',
      'sessions.nothing': 'Nothing to collect.',
      'sessions.previewHint': 'Previewing deletes nothing; files are removed only after you confirm.',
      'group.tool': 'Interaction & UI',
      'field.toolConfirm': 'Require confirmation for persona changes',
      'field.quoteAsContext': 'Quote as context',
      'hint.quoteAsContext': 'Off by default. DSH already ships an official "message quotes" feature (select text in a reply → Quote inserts it into the composer as a visible, editable quote) — prefer that. When this is on, quotes stay out of your message and are sent as runtime context with the next request.',
      'field.showOverviewInSidebar': 'Show persona overview in sidebar',
      'hint.showOverviewInSidebar': 'Off by default so the sidebar stays uncluttered; turning it on adds the icon. You can also open the overview from the plugin detail page.',
      'action.openOverview': 'Open persona overview',
      'field.showQuickToggle': 'Show composer quick toggle',
      'field.subagentInheritPersona': 'Subagents inherit persona',
      'hint.subagentInheritPersona': 'Subagents are helpers you send out to do work, not chat partners. By default they reuse your persona; turn this off and they carry no personality or nickname at all — just the task.',
      'field.subagentPersona': 'Default subagent persona',
      'hint.subagentPersona': 'With inheritance off, subagents have no persona by default; pick one to give them all a shared character.',
      'option.subagentPersonaNone': 'None (no persona)',
      'hint.showQuickToggle': 'The "Personalization enabled" button left of the composer toggles personalization in one click, without opening Settings. When hidden, you can only switch it from Settings.',
      'hint.overviewEntry': 'Opens the persona overview panel right from the plugin detail page — a permanent way in when the sidebar entry is hidden.',
      'quote.actionFloat': 'Quote this',
      'quote.sentBadge': '{count} quoted passage(s)',
      'quote.sentItem': 'Quote {index}: {text}',
      'quote.queueMark': 'with quote',
      'quote.queueMarkHint': 'This queued message will carry the current quote when sent',
      'quote.actionHint': 'Select a passage in a reply, then click here to send it to the model as context with the next request',
      'quote.dockTitle': 'Quote ({count})',
      'quote.clear': 'Clear',
      'quote.remove': 'Remove this quote',
      'hint.toolConfirm': 'When on, persona changes by the agent go through host approval (allow once / reject). If the approval channel is unavailable, an inline proposal appears above the input box and takes effect only after you confirm.',
      'hint.toolConfirmDisabled': 'The approval channel is disabled in this session, so no approval panel appears. Agent changes arrive as an inline proposal above the input box.',
      'proposal.title': 'Agent proposes a persona change',
      'proposal.note': 'Nothing changes until you confirm',
      'proposal.allow': 'Allow once',
      'proposal.reject': 'Reject',
      'proposal.gone': 'This proposal has already been handled',
      // —— Change history (0.8.0) ——
      'group.history': 'Change history',
      'history.empty': 'No changes recorded yet.',
      'history.loading': 'Loading...',
      'history.loadFailed': 'Could not read the change history: {reason}',
      'history.summary': 'Last {count} · keeps up to {max}',
      'history.prev': 'Previous',
      'history.next': 'Next',
      'history.pageInfo': 'Page {page} of {total} · {count} entries',
      'history.clear': 'Clear history',
      'history.filterSource': 'Filter by source',
      'history.filterAll': 'All sources',
      'history.export': 'Export history',
      'history.exported': 'Exported {count} change records',
      'history.exportFailed': 'Could not export change history: {reason}',
      'history.filteredSummary': 'Filtered: {count} of {total}',
      'history.filterClear': 'Clear filter',
      'history.clearAll': 'Clear all history',
      'history.clearAllArmed': 'Clear all {total} records? (not just the {count} shown)',
      'history.filterAction': 'Filter by action',
      'history.filterAllActions': 'All actions',
      'history.action.save': 'Save settings',
      'history.action.reset': 'Reset to defaults',
      'history.action.use': 'Apply preset',
      'history.action.savePreset': 'Save preset',
      'history.action.deletePreset': 'Delete preset',
      'history.action.restorePreset': 'Restore preset',
      'history.action.rollback': 'Undo',
      'history.action.nickname': 'Change nickname',
      'history.action.enable': 'Enable',
      'history.action.disable': 'Disable',
      'history.action.set': 'Set field',
      'history.action.confirm': 'Confirm',
      'history.action.setPersona': 'Set persona',
      'history.action.import': 'Import presets',
      'history.action.update': 'Update',
      'history.clearArmed': 'Clear it?',
      'history.clearDone': 'Cleared {count} change records.',
      // "Undo" rather than "restore": clicking a record reverts **that change**
      // (and everything after it), it does not jump back to that day's state.
      'history.restore': 'Undo this change',
      'history.restoreArmed': 'Undo?',
      'history.restoreDone': 'Undid {count} change(s).',
      'history.restoreUnchanged': 'Those changes had already been reverted by later edits.',
      'history.restorePreset': 'Restore this preset',
      'history.restorePresetDone': 'Restored preset "{name}".',
      'history.restorePresetSkipped': 'Did not restore "{name}": {reason}',
      'history.skip.exists': 'a preset with that name already exists',
      'history.skip.builtin': 'it is a built-in preset',
      'history.skip.invalid-name': 'the name is not valid',
      'history.restoreSkippedNote': 'Restored {count}; {skipped} were not restored.',
      'history.diverged': 'The history does not match the current config, so it cannot be undone. The config file may have been edited by hand.',
      'history.warning': 'The history may be incomplete: {reason}',
      'history.footer': 'Undoes changes to persona settings, presets, and workspace bindings.',
      'history.fields': 'Touches {fields}',
      'history.field.from': 'was',
      'history.field.to': 'now',
      'history.personasAdded': 'Added preset {names}',
      'history.personasRemoved': 'Deleted preset {names}',
      'history.personasUpdated': 'Overwrote preset {names}',
      'history.workspacesBound': 'Bound workspace {names}',
      'history.workspacesUnbound': 'Unbound workspace {names}',
      'history.workspacesRebound': 'Rebound workspace {names}',
      'transfer.title': 'Preset packs',
      'transfer.hint': 'Migrates custom presets only — never “About you” or active settings. Imports only add new presets, never overwrite same-name ones, and can be undone in history.',
      'transfer.export': 'Export preset pack',
      'transfer.import': 'Import preset pack',
      'transfer.exported': 'Exported {count} custom presets',
      'transfer.imported': 'Added {added} presets; skipped {skipped} same-name or identical presets',
      'transfer.failed': 'Preset pack operation failed: {reason}',
      'history.labelSuffix': ': {label}',
      'history.source.web': 'Web save',
      'history.source.command': 'Slash command',
      'history.source.tool': 'Agent tool',
      'history.source.service': 'Plugin call',
      'history.source.persona': 'Preset applied',
      'history.source.rollback': 'Undo',
      'history.source.restorePersona': 'Preset restored',
      'history.source.import': 'Preset import',
      'history.field.personaRef': 'Bound preset',
      // —— Change history: list rendering (0.8.0-d) ——
      // Fallback for when the server did not report a capacity: better to omit
      // "keeps up to N" than to invent a number that reads like a promise.
      'history.summaryCount': 'Last {count}',
      // Dual entry (0.8.1): the full view lives on the plugin detail page; the
      // settings group becomes a pointer line so a low-frequency feature stops
      // occupying the settings page permanently.
      'history.entryHint': 'Every change can be undone',
      'history.entryHintMore': 'Change history lives on the plugin details page (Plugin manager → Installed plugins → dsh-soul): undo a change together with everything after it, restore a deleted preset, and clear the log.',
      // —— Change history retention (0.8.0 polish) ——
      'history.maxEntries': 'Entries kept',
      'history.maxEntriesHint': 'How many change-history entries to keep. Older entries are dropped once the limit is reached; a larger number means a longer undo window.',
      'history.maxEntriesDefault': '{count} entries (default)',
      'history.maxEntriesOption': '{count} entries',
      'history.maxEntriesSaved': 'Entries kept is now {count}.',
      'history.timeJustNow': 'just now',
      'history.timeMinutes': '{count} min ago',
      'history.timeHours': '{count} h ago',
      'history.timeDays': '{count} d ago',
      // An empty value must be drawn explicitly: leaving it blank reads as "broken",
      // while "it was cleared" is itself a fact worth showing.
      'history.valueEmpty': '(empty)',
      'history.emptyFields': 'No field changes',
      'button.saveAbout': 'Save about-you',
      'button.saveTraits': 'Save traits',
      'notice.savedAbout': 'About-you saved.',
      'notice.savedTraits': 'Traits saved.',
      'group.advanced': 'Advanced',
      'hint.immediateApply': 'Changes in this group apply immediately - no save needed.',
      'hint.needsSave': 'Save needed',
      'hint.immediate': 'Applies immediately',
      'hint.reset': 'Restore every persona and UI field to its default, written immediately.',
      'reset.confirmTitle': 'Reset to defaults?',
      'reset.confirmBody': 'About-you, traits and interaction settings all return to their defaults.',
      'reset.confirmKeeps': 'Your persona presets and change history are not affected.',
      'reset.confirmDraft': 'You still have unsaved edits: the reset only touches saved settings, and your edits stay in the form.',
      'reset.confirmButton': 'Reset now',
      'status.unsavedShort': 'unsaved',
      'trail.colorInvalid': 'Needs a 6-digit hex value (e.g. #679EFE) - not saved yet.',
      'button.saving': 'Saving...',
      'button.cancel': 'Cancel',
      'button.reset': 'Reset to Default',
      'status.loading': 'Loading...',
      'status.unsaved': 'You have unsaved changes',
      // Inline success notice (mirrors the host models page savedNotice)
      'notice.saved': 'Settings saved.',
      'notice.noChanges': 'No changes to save.',
      'notice.reset': 'Reset to defaults.',
      'notice.resetRecovered': 'Reset to defaults (the damaged config was backed up).',
      'notice.personaSaved': 'Saved persona "{name}".',
      'notice.personaSavedAndApplied': 'Saved and applied persona "{name}".',
      'personas.applyAfterSave': 'Apply immediately after saving',
      'sidebar.personaTip': 'Persona: {name}',
      'sidebar.personaRow': 'Persona',
      // —— Sidebar "Soul persona overview" panel ——
      'ov.title': 'Soul persona overview',
      'ov.current': 'In effect now',
      'ov.global': 'Global',
      'ov.managePersonas': 'Manage presets',
      'ov.workspaces': 'Workspace bindings',
      'ov.wsCount': '{count} workspaces · by recent activity',
      'ov.openDetail': 'Open plugin page',
      'ov.inheritGlobal': 'Follows global',
      'ov.invalid': 'Persona "{name}" no longer exists',
      'ov.fix': 'Fix',
      'ov.fixTitle': 'Pick a persona to rebind',
      'ov.rebindPick': 'Rebind to:',
      'ov.switch': 'Use (global) ▾',
      'ov.switchClose': 'Close ▴',
      'ov.switchTitle': 'Switch the global persona',
      'ov.switchPick': 'Switch to:',
      'ov.rebindNoPresets': 'No personas available',
      'ov.sessionsCount': '{count} sessions',
      'ov.presets': 'Presets',
      'ov.customGroup': 'Custom ({count})',
      'ov.builtinGroup': 'Built-in ({count})',
      'ov.saveAs': 'Save as preset…',
      'ov.manage': 'Manage',
      'ov.loading': 'Loading…',
      'ov.loadFailed': 'Cannot read the overview: {reason}',
      'ov.emptyWorkspaces': 'The host returned no workspaces.',
      'ov.sessionOverride': 'Session override',
      'ov.sessionFollowWs': 'Follows workspace',
      'ov.sessionFollowUpper': 'Follows upper scope',
      'ov.source.workspace': 'Workspace override',
      'ov.source.directory': 'Directory binding',
      'ov.source.global': 'Follows global',
      'ov.fieldSources': 'Field sources',
      'ov.untitledSession': '(untitled session)',
      'ov.blankSession': '(empty session · no conversation yet)',
      'ov.showBlank': 'Show {count} empty sessions',
      'ov.hideBlank': 'Hide {count} empty sessions',
      'ov.unassigned': 'Sessions without a workspace',
      'ov.noteActivity': 'Only live sessions are listed (the host agents.list() boundary). The per-workspace count comes from the workspace registry and may include sessions that are not open.',
      'ov.noteActivityUnknown': 'Session timestamps are unavailable, so activity ordering is off.',
      'ov.noteInvalid': 'Fix opens the plugin page, where the binding can be pointed at a valid persona.',
      'ov.justNow': 'just now',
      'ov.minutesAgo': '{n} min ago',
      'ov.hoursAgo': '{n} h ago',
      'ov.daysAgo': '{n} d ago',
      'ov.neverActive': 'no sessions',
      'ov.customName': 'Custom',
      'ov.moreSessions': '{count} older sessions not shown',
      'ov.openSessionTitle': 'Open this session in the main view',
      'ov.openNoService': 'Cannot navigate: the workspace service is unavailable on this connection',
      'ov.openFailed': 'Failed to open session: {reason}',
      'ov.openErrorDismiss': 'Dismiss',
      'ov.gcTitle': 'Session override maintenance',
      'ov.gcCheck': 'Check',
      'ov.gcRecheck': 'Check again',
      'ov.presetsHint': 'Presets are edited under Settings → Personalization → Persona presets.',
      'ov.filterArchivedMissing': 'Archive state is unavailable, so archived sessions may be listed.',
      'ov.filterChildrenMissing': 'Subagent sessions are unavailable, so a few extra sessions may appear.',
      'ov.countMatchesSidebar': 'Lists what the sidebar shows (archived and subagent sessions excluded).',
      'ov.noteActivityHint': 'Expand to see the live sessions in this workspace.',
      'personas.applyAfterSaveHint': 'Leave unchecked to keep the current config unchanged (the form reverts to the saved settings)',
      'notice.personaUsed': 'Applied persona "{name}".',
      'notice.personaUnchanged': 'Persona matches current config.',
      'notice.personaDeleted': 'Deleted persona "{name}".',
      'toast.saved': '✅ Settings saved',
      'toast.noChanges': '✅ No changes to save',
      'toast.reset': '✅ Reset to defaults',
      'toast.resetRecovered': '✅ Reset to defaults (the damaged config was backed up)',
      'toast.resetFailed': '❌ Reset failed',
      'toast.personaSaved': '✅ Persona saved',
      'toast.personaUsed': '✅ Persona applied',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ Persona applied partially; skipped as invalid: {fields}',
      'toast.personaUnchanged': 'ℹ Persona matches current config',
      'toast.personaDeleted': '✅ Persona deleted',
      'prompt.title': 'Active system prompt',
      'prompt.summaryEnabled': 'Enabled',
      'prompt.summaryDisabled': 'Disabled',
      'prompt.summaryChars': '{n} chars',
      'prompt.loading': 'Loading prompt...',
      'prompt.empty': '(personalization disabled — the prompt is empty)',
      'prompt.chars': 'Current character count: {n}',
      'prompt.titleDraft': 'Prompt after saving',
      'prompt.summaryDraft': '{n} chars · unsaved',
      'prompt.invalid': 'These fields failed validation and are excluded from this preview: {fields}',
      // 列表分隔符：中文用顿号、英文用逗号 + 空格。此前英文界面里也硬编码「、」，
      // 会渲染成 `...excluded from this preview: style、tables`（中英混排）。
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Save failed — please check the config',
      'toast.fieldIgnored': 'The server did not accept this field (restarting dsh web may be required)',
      'trail.enable': 'Enable composer light trail',
      'field.runIndicator': 'Enable sidebar trail',
      'field.runShape': 'Shape',
      'runShape.ring': 'Full ring',
      'runShape.arc': 'Arc',
      'runShape.spark': 'Four-point star',
      'runShape.dot': 'Dot',
      'hint.runIndicator': 'While a session runs, its sidebar row gets a flowing border, a faint tint and a bolder title; colour and speed follow the trail settings. Turn it off to leave the host untouched.',
      'trail.color': 'Trail color',
      'trail.speed': 'Flow speed',
      'trail.speed.slow': 'Slow',
      'trail.speed.normal': 'Normal',
      'trail.speed.fast': 'Fast',
      'trail.width': 'Trail thickness',
      'trail.width.thin': 'Thin',
      'trail.width.normal': 'Normal',
      'trail.width.thick': 'Thick',
      'trail.appearance': 'Trail colour & speed',
      'hint.trailShared': 'The composer and the sidebar share this colour and speed.',
      'runPreview.on': 'On',
      'runPreview.off': 'Off',
      'runPreview.title': 'Refactor the login flow',
      'runPreview.hint': 'Illustration only: left is off, right is on; it does not follow the switch above',
      'trail.preview': 'Preview',
      'trail.previewText': 'While the agent is replying, a light trail runs along the composer border',
      'hint.trail': 'While the agent is replying, a light trail runs along the composer border. Pick a swatch, use the color picker, or type a hex value (e.g. #679EFE).',
      'field.languageUseUi': 'Use interface language ({language})',
      'hint.languageUseUi': 'Set the output language to the current interface language. This changes it once; you can still switch manually later.',
      'personas.instructionsLangNote': 'Instruction text follows the output language (currently: {language})'
    }

    // ru 词典：并入自 dsh-soul-ru-lang@0.1.0（MIT，Copyright (c) 2026 dsh-soul-ru-lang
    // contributors；https://github.com/zznobzz/dsh-soul-ru-lang）。键序与译文未改动，
    // 只把 JSON 转成内联对象。外部语言包与这里的注册互斥（谁先注册谁生效），
    // 因此注册拆成逐语言 effect —— 撞车只影响 ru 一门，不会带走 zh/en/ja。
    const ru = {
      'nav.label': 'Персонализация',
      'nav.panelLabel': 'Обзор персоны Soul',
      'settings.title': 'Настройки персонализации',
      'accordion.filled': 'полей заполнено',
      'accordion.empty': 'Поля не заполнены',
      'accordion.loadFailed': 'Не удалось загрузить',
      'accordion.personas': 'пресетов',
      'accordion.on': 'включено',
      'accordion.off': 'выключено',
      'toggle.enabled': 'Включить персонализацию',
      'quick.enable': 'Включить персонализацию',
      'quick.disable': 'Отключить персонализацию',
      'quick.statusEnabled': 'Персонализация включена',
      'quick.custom': 'Своя настройка',
      'quick.statusDisabled': 'Персонализация выключена',
      'quick.toggleFailed': 'Не удалось сохранить, повторите попытку',
      'group.aboutYou': 'О вас',
      'field.nickname': 'Никнейм',
      'hint.nickname': 'Подсказка: как агент будет обращаться к вам в ответах.',
      'field.nicknamePlaceholder': 'Ваш никнейм — агент будет так к вам обращаться',
      'field.occupation': 'Род занятий',
      'hint.occupation': 'Помогает агенту понять ваш бэкграунд и угол зрения.',
      'field.occupationPlaceholder': 'Например: разработчик, студент, продакт-менеджер',
      'field.bio': 'О себе',
      'hint.bio': 'Пара слов о контексте, чтобы ответы лучше подходили вам.',
      'field.bioPlaceholder': 'Коротко расскажите о себе — ответы будут точнее по вашему фону',
      'group.traits': 'Черты',
      'traits.scopeNote': 'Черты, сохранённые здесь, не действуют в рабочих областях и каталогах, к которым привязана персона.',
      'traits.scopeNoteMore': 'Приоритет: переопределение сессии > привязка рабочей области > привязка каталога > глобальные настройки. Привязка частичная — она замещает только те поля, которые персона действительно задаёт. Раздел «О вас» (никнейм, род занятий, описание) вне этой зоны и всегда берётся отсюда.',
      'field.style': 'Стиль и тон ответов',
      'hint.style': 'Задаёт стиль и тон ответов; функциональное поведение не меняется.',
      'field.headingLists': 'Заголовки и списки',
      'hint.headingLists': 'Определяет, насколько ответы опираются на заголовки и списки.',
      'field.emoji': 'Эмодзи',
      'hint.emoji': 'Определяет, сколько эмодзи появляется в ответах.',
      'field.tables': 'Таблицы',
      'hint.tables': 'Определяет, насколько часто в ответах встречаются таблицы.',
      'field.warmth': 'Дружелюбие',
      'hint.warmth': 'Определяет, насколько тёплый и близкий тон используют ответы.',
      'field.enthusiasm': 'Энтузиазм',
      'hint.enthusiasm': 'Определяет, насколько энергичный и воодушевлённый тон используют ответы.',
      'field.replyLength': 'Длина ответов',
      'field.activePersonaName': 'Последняя использованная персона',
      'hint.replyLength': 'Определяет объём ответа; «Умеренно» не добавляет ограничений — агент решает сам.',
      'field.language': 'Язык ответа',
      'hint.language': 'Глобальный переключатель: язык ответов и язык промпта. Это не черта персоны; пресеты его не сохраняют.',
      'field.instructions': 'Свои инструкции',
      'hint.instructions': 'Дополнительные требования к персоне или привычкам. Старайтесь не дублировать настройки стиля выше.',
      'field.instructionsPlaceholder': 'Свои инструкции — другие предпочтения в поведении, стиле или тоне',
      'group.personas': 'Пресеты персон',
      'personas.save': 'Сохранить текущее как пресет',
      'personas.saveAs': 'Сохранить как глобальный пресет…',
      'personas.updateTo': 'Обновить глобальный пресет',
      'personas.updateNone': 'Пока нет пользовательских пресетов для обновления. Встроенные пресеты изменить нельзя.',
      'personas.updateCovers': 'Записывает поля персоны (стиль, черты, длина, инструкции) в выбранный пресет.',
      'personas.updateExcludes': 'Никнейм, род занятий и описание не входят — они не часть персоны.',
      'notice.personaUpdated': 'Пресет «{name}» обновлён.',
      'personas.saveNameLabel': 'Имя нового пресета',
      'personas.artLabel': 'Иллюстрация (необязательно)',
      'personas.artReplace': 'Сменить',
      'personas.artClear': 'Убрать иллюстрацию',
      'personas.artUpdated': 'Иллюстрация обновлена',
      'personas.artCleared': 'Возвращена стандартная иллюстрация',
      'personas.artNone': 'Не выбрана',
      'personas.artRemove': 'Убрать',
      'personas.artHint': 'PNG / JPEG / WebP, лучше квадрат, до 1,5 МБ.',
      'personas.artPromptCopy': 'Скопировать промпт',
      'personas.artPromptDone': 'Скопировано',
      'personas.artPromptShort': 'Промпт',
      'personas.artPromptCopied': 'Промпт скопирован — вставьте его в генератор изображений',
      'personas.artPromptFailed': 'Не удалось скопировать промпт',
      'personas.artPromptManualTitle': 'Скопируйте промпт вручную',
      'personas.artPromptManual': 'Браузер заблокировал автоматическое копирование. Текст ниже уже выделен — нажмите Ctrl+C (⌘C на Mac).',
      'personas.artTooLarge': 'Изображение больше 1,5 МБ',
      'personas.artUnsupported': 'Не удалось открыть изображение — сначала конвертируйте его в PNG / JPEG / WebP.',
      'personas.artType': 'Поддерживаются только PNG / JPEG / WebP',
      'personas.artReadFailed': 'Не удалось прочитать изображение',
      'personas.artUploadFailed': 'Иллюстрация не загрузилась (пресет сохранён)',
      'personas.saveConfirm': 'Сохранить',
      'personas.saveCovers': 'Будет сохранено: стиль и тон ответов, черты, длина ответов, язык вывода, свои инструкции',
      'personas.saveExcludes': 'Не входит: никнейм, род занятий, описание (это раздел «О вас» — пресеты его не затрагивают)',
      'personas.saveDraftWarn': 'В форме есть несохранённые правки: после сохранения пресета вся форма вернётся к сохранённым настройкам, и эти правки будут потеряны.',
      'personas.confirmDeleteShort': 'Подтвердить удаление?',
      'personas.details': 'Подробнее',
      'personas.flipBack': 'Назад',
      'personas.dims': 'Измерения персоны',
      'personas.customInstructions': 'Свои инструкции',
      'personas.dimDefault': 'По умолчанию',
      'personas.noCustomInstructions': 'Эта персона не добавляет своих инструкций',
      'personas.savePlaceholder': 'Имя персоны (1–30 символов)',
      'personas.use': 'Применить (глобально)',
      'personas.active': 'Используется',
      'personas.delete': 'Удалить',
      'personas.prev': 'Предыдущий пресет',
      'personas.next': 'Следующий пресет',
      'personas.confirmDelete': 'Удалить персону «{name}»?',
      'personas.empty': 'Пресетов пока нет — сохраните текущую конфигурацию, чтобы переключать её в один клик',
      'personas.loadFailed': 'Не удалось загрузить пресеты персон: {reason}',
      'personas.builtin': 'Встроенный',
      'personas.drift': 'Текущая конфигурация не совпадает ни с одним пресетом.',
      'personas.driftAction': 'Сохранить как новый пресет',
      'personas.hint': 'Пресет хранит только личность агента; ваш никнейм и описание при смене пресета не меняются.',
      'personas.hintDetail': 'Персона покрывает стиль, черты (заголовки и списки / эмодзи / таблицы / дружелюбие / энтузиазм), длину ответов, язык вывода и свои инструкции — но никогда никнейм, род занятий и описание из раздела «О вас». Встроенные персоны поставляются с плагином и не удаляются.',
      'style.professional': 'Профессиональный',
      'style.casual': 'Свободный',
      'style.humorous': 'С юмором',
      'style.roast': 'Дружеский подкол',
      'style.efficient': 'Эффективный',
      'trait.headingLists.default': 'По умолчанию',
      'trait.headingLists.more': 'Больше (чёткое оформление заголовками и списками)',
      'trait.headingLists.less': 'Меньше (больше связного текста)',
      'trait.emoji.default': 'По умолчанию',
      'trait.emoji.more': 'Больше (эмодзи используются часто)',
      'trait.emoji.less': 'Меньше (эмодзи почти не используются)',
      'trait.tables.default': 'По умолчанию',
      'trait.tables.more': 'Больше (для сравнений и многополевых данных предпочитать таблицы)',
      'trait.tables.less': 'Меньше (избегать таблиц; использовать списки или абзацы)',
      'trait.warmth.default': 'По умолчанию',
      'trait.warmth.more': 'Больше (дружелюбнее и ближе)',
      'trait.warmth.less': 'Меньше (профессиональнее, больше фактов)',
      'trait.enthusiasm.default': 'По умолчанию',
      'trait.enthusiasm.more': 'Больше (энергичнее и бодрее)',
      'trait.enthusiasm.less': 'Меньше (спокойнее и выдержаннее)',
      'trait.replyLength.concise': 'Кратко (только суть)',
      'trait.replyLength.normal': 'Сбалансированно (без дополнительных ограничений)',
      'trait.replyLength.detailed': 'Подробно (раскрывать фон и ход рассуждений)',
      'meta.replyLength.concise': 'Кратко',
      'meta.replyLength.detailed': 'Подробно',
      'meta.headingLists.more': 'Больше списков',
      'meta.headingLists.less': 'Меньше списков',
      'meta.emoji.more': 'Больше эмодзи',
      'meta.emoji.less': 'Меньше эмодзи',
      'meta.tables.more': 'Чаще таблицы',
      'meta.tables.less': 'Реже таблицы',
      'meta.warmth.more': 'Теплее',
      'meta.warmth.less': 'Строже',
      'meta.enthusiasm.more': 'Бодрее',
      'meta.enthusiasm.less': 'Спокойнее',
      'meta.language.zh': 'Китайский',
      'meta.language.en': 'Английский',
      'group.bindings': 'привязки рабочих областей',
      'bindings.hint': 'Привязка запоминает каталог, а не сессию: сессии, открытые в этом каталоге (и в подкаталогах), используют привязанную персону. После сохранения изменение сразу действует для активных сессий; другие каталоги не затрагиваются.',
      'bindings.currentTitle': 'Каталог текущей сессии',
      'bindings.noSession': 'Нет активной сессии, поэтому и показать «что действует сейчас» нечего.',
      'bindings.noCwd': 'У этой сессии нет рабочего каталога, поэтому ни одна привязка к ней не подойдёт — используется глобальная конфигурация.',
      'bindings.effective': 'Действующая персона',
      'bindings.source': 'Источник',
      'bindings.sourceGlobal': 'Глобальная конфигурация (все непривязанные каталоги возвращаются к ней)',
      'bindings.sourceInherited': '{dir} (унаследовано от родительского каталога)',
      'bindings.choose': 'Выбрать каталог…',
      'bindings.manualLabel': 'Путь к каталогу',
      'bindings.manualPlaceholder': 'Вставьте абсолютный путь, например D:\\project-a',
      'bindings.bindDir': 'Применить (каталог)',
      'bindings.needDir': 'Сначала укажите каталог или нажмите «Выбрать каталог…».',
      'bindings.bound': 'Привязано: {dir} → {name}',
      'bindings.unbound': 'Привязка снята: {dir}',
      'bindings.unbindMissing': 'Этой привязки больше нет в списке (вероятно, её удалили в другом месте); обновите, чтобы освежить.',
      'bindings.pickerUnavailable': 'Это соединение не может открыть системный выбор каталога; вставьте путь вручную.',
      'bindings.moreSessions': 'Ещё активных сессий: {count}',
      'bindings.listTitle': 'Привязанные каталоги',
      'bindings.loading': 'Загрузка...',
      'bindings.loadFailed': 'Не удалось прочитать привязки рабочих областей: {reason}',
      'bindings.empty': 'Ни один каталог пока не привязан.',
      'bindings.count': 'Всего {count} · максимум {max}',
      'bindings.here': 'Этот каталог',
      'bindings.persona': 'Персона',
      'bindings.unbind': 'Снять привязку',
      'bindings.unbindArmed': 'Снять привязку?',
      'bindings.invalid': 'Персона «{name}» больше не существует',
      'bindings.invalidHint': 'Эта привязка не будет действовать; перевяжите или удалите её.',
      'bindings.dropped': 'Некорректных строк проигнорировано: {count}.',
      'bindings.warning': 'Таблица привязок может быть неполной: {reason}',
      'bindings.maxPath': 'Максимальная длина пути — {max} символов.',
      'bindings.fallback': 'Непривязанные каталоги используют глобальную конфигурацию',
      'bindings.change': 'Изменить',
      'session.tabLabel': 'Персона',
      'session.title': 'Персона этой сессии',
      'session.current': 'Действует сейчас',
      'session.workspace': 'Рабочая область',
      'session.workspaceUnknown': 'Не входит ни в одну рабочую область',
      'session.source.global': 'Глобальная конфигурация',
      'session.source.workspace': 'Рабочая область «{name}»',
      'session.source.directory': 'Привязка каталога',
      'session.source.session': 'Временное переопределение для этой сессии',
      'session.noPersona': 'Своя настройка (не совпадает ни с одним пресетом)',
      'session.overrideTitle': 'Временно использовать',
      'session.overrideHint': 'Действует только в этой сессии; новые сессии следуют настройке рабочей области или глобальной.',
      'session.pickPersona': 'Переключить на пресет…',
      'session.customOverrides': 'Свои поля',
      'session.clear': 'Снять временную персону этой сессии',
      'session.cleared': 'Временная персона сессии снята; теперь действуют вышестоящие настройки.',
      'session.applied': 'Эта сессия теперь использует «{name}».',
      'session.loading': 'Загрузка...',
      'session.loadFailed': 'Не удалось прочитать персону этой сессии: {reason}',
      'session.applyFailed': 'Не удалось применить: {reason}',
      'session.noOverrides': 'Нет временных переопределений.',
      'session.badge': 'есть переопределения',
      'quick.scopeSession': 'этой сессии',
      'quick.scopeWorkspace': 'рабочая область «{name}»',
      'quick.scopeDirectory': 'привязка каталога',
      'quick.scopeGlobal': 'глобальная конфигурация',
      'quick.scopeUnknown': 'состояние сессии неизвестно',
      'personas.scopeGlobal': 'Глобальный',
      'session.useCard': 'Использовать (эта сессия)',
      'session.pickHint': 'Выберите карточку слева, чтобы увидеть здесь полную персону.',
      'session.chipInUse': 'Используется',
      'workspaces.title': 'Персоны рабочих областей',
      'workspaces.count': 'привязано {bound} из {total}',
      'workspaces.hint': 'Персона рабочей области действует только для сессий, открытых в этой рабочей области; непривязанные возвращаются к глобальной конфигурации.',
      'workspaces.unbound': 'Не привязано',
      'workspaces.bind': 'Применить (рабочая область)',
      'workspaces.rebind': 'Изменить',
      'workspaces.unbind': 'Снять привязку',
      'workspaces.unbindArmed': 'Снять привязку?',
      'workspaces.empty': 'Рабочих областей пока нет. Добавьте его в боковой панели, затем вернитесь сюда, чтобы задать персону.',
      'workspaces.loading': 'Загрузка...',
      'workspaces.loadFailed': 'Не удалось прочитать рабочие области: {reason}',
      'workspaces.serverProblem': 'Сервис хоста недоступен: {reason}',
      'workspaces.invalid': 'Персона «{name}» больше не существует',
      'workspaces.invalidHint': 'Эта привязка не будет действовать; перевяжите или удалите её.',
      'workspaces.applied': '«{name}» привязано к «{title}».',
      'workspaces.unbindDone': 'Привязка персоны от «{title}» снята.',
      'workspaces.applyFailed': 'Не удалось применить: {reason}',
      'workspaces.pickPersona': 'Выберите персону',
      'sessions.title': 'Переопределения сессий',
      'sessions.hint': 'Персоны, изменённые для отдельной сессии. После исчезновения сессии они наблюдаются 30 дней, затем удаляются.',
      'sessions.scanning': 'Проверка…',
      'sessions.scanFailed': 'Не удалось завершить проверку: {reason}',
      'sessions.scanIncomplete': 'Хост не передал список сессий, поэтому ничего не решалось — «не найдена» не значит «удалена».',
      'sessions.summary': 'всего {total} · под наблюдением {markable} · можно удалить {collectable} · повреждено {quarantine}',
      'sessions.collect': 'Удалить лишнее',
      'sessions.collectArmed': 'Удалить записей: {count}?',
      'sessions.collected': 'Удалено записей: {count}.',
      'sessions.nothing': 'Нечего удалять.',
      'sessions.previewHint': 'Предпросмотр ничего не удаляет; файлы удаляются только после подтверждения.',
      'group.tool': 'Взаимодействие и интерфейс',
      'field.toolConfirm': 'Требовать подтверждение изменений персоны',
      'field.quoteAsContext': 'Цитата как контекст',
      'hint.quoteAsContext': 'По умолчанию выключено. В DSH уже есть официальная функция «цитирование сообщений» (выделите текст в ответе → «Цитировать» вставит его в поле ввода как видимую редактируемую цитату) — лучше пользоваться ею. Когда эта опция включена, цитаты не попадают в ваше сообщение, а отправляются как контекст выполнения вместе со следующим запросом.',
      'field.showOverviewInSidebar': 'Показывать обзор персон в боковой панели',
      'hint.showOverviewInSidebar': 'По умолчанию выключено, чтобы не загромождать панель; при включении появляется значок. Открыть обзор можно и со страницы плагина.',
      'action.openOverview': 'Открыть обзор персон',
      'field.showQuickToggle': 'Показывать быстрый переключатель у поля ввода',
      'field.subagentInheritPersona': 'Субагенты наследуют персону',
      'hint.subagentInheritPersona': 'Субагенты — это помощники, которых вы отправляете выполнять работу, а не собеседники. По умолчанию они берут вашу персону; выключите — и они не будут носить ни характера, ни обращения, только задачу.',
      'field.subagentPersona': 'Персона субагента по умолчанию',
      'hint.subagentPersona': 'При выключенном наследовании у субагентов по умолчанию нет персоны; выберите персону, если хотите дать им общий характер.',
      'option.subagentPersonaNone': 'Нет (без персоны)',
      'hint.showQuickToggle': 'Кнопка «Персонализация включена» слева от поля ввода переключает персонализацию одним нажатием, без открытия настроек. Когда она скрыта, переключать можно только в настройках.',
      'hint.overviewEntry': 'Открывает панель обзора персон прямо со страницы плагина — постоянный вход, когда запись в боковой панели скрыта.',
      'quote.actionFloat': 'Цитировать это',
      'quote.sentBadge': 'Фрагментов процитировано: {count}',
      'quote.sentItem': 'Цитата {index}: {text}',
      'quote.queueMark': 'с цитатой',
      'quote.queueMarkHint': 'Эта очередь сообщения передаст текущую цитату при отправке',
      'quote.actionHint': 'Выделите фрагмент в ответе, затем нажмите здесь, чтобы отправить его модели как контекст вместе со следующим запросом',
      'quote.dockTitle': 'Цитата ({count})',
      'quote.clear': 'Очистить',
      'quote.remove': 'Удалить эту цитату',
      'hint.toolConfirm': 'Когда включено, изменения персоны агентом сначала проходят подтверждение хоста (разрешить один раз / отклонить). Если канал подтверждения недоступен, над полем ввода появляется предложение, которое вступает в силу только после вашего подтверждения.',
      'hint.toolConfirmDisabled': 'Канал подтверждения в этой сессии отключён, панель не появится. Изменения агента приходят как предложение над полем ввода.',
      'proposal.title': 'Агент предлагает изменить персону',
      'proposal.note': 'Пока вы не подтвердите, ничего не изменится',
      'proposal.allow': 'Разрешить один раз',
      'proposal.reject': 'Отклонить',
      'proposal.gone': 'Это предложение уже обработано',
      'group.history': 'История изменений',
      'history.empty': 'Изменений пока не записано.',
      'history.loading': 'Загрузка...',
      'history.loadFailed': 'Не удалось прочитать историю изменений: {reason}',
      'history.summary': 'последних: {count} · хранится до {max}',
      'history.prev': 'Назад',
      'history.next': 'Вперёд',
      'history.pageInfo': 'Страница {page} из {total} · записей {count}',
      'history.clear': 'Очистить историю',
      'history.filterSource': 'Фильтр по источнику',
      'history.filterAll': 'Все источники',
      'history.export': 'Экспортировать историю',
      'history.exported': 'Экспортировано записей: {count}',
      'history.exportFailed': 'Не удалось экспортировать историю: {reason}',
      'history.filteredSummary': 'Отфильтровано: {count} из {total}',
      'history.filterClear': 'Сбросить фильтр',
      'history.clearAll': 'Очистить всю историю',
      'history.clearAllArmed': 'Удалить все {total} записей? (не только {count} в фильтре)',
      'history.filterAction': 'Фильтр по действию',
      'history.filterAllActions': 'Все действия',
      'history.action.save': 'Сохранение настроек',
      'history.action.reset': 'Сброс по умолчанию',
      'history.action.use': 'Применить пресет',
      'history.action.savePreset': 'Сохранить пресет',
      'history.action.deletePreset': 'Удалить пресет',
      'history.action.restorePreset': 'Восстановить пресет',
      'history.action.rollback': 'Отмена',
      'history.action.nickname': 'Смена имени',
      'history.action.enable': 'Включение',
      'history.action.disable': 'Отключение',
      'history.action.set': 'Изменение поля',
      'history.action.confirm': 'Подтверждение',
      'history.action.setPersona': 'Настройка персоны',
      'history.action.import': 'Импорт пресетов',
      'history.action.update': 'Обновление',
      'history.clearArmed': 'Очистить?',
      'history.clearDone': 'Очищено записей изменений: {count}.',
      'history.restore': 'Отменить это изменение',
      'history.restoreArmed': 'Отменить?',
      'history.restoreDone': 'Отменено изменений: {count}.',
      'history.restoreUnchanged': 'Эти изменения уже были отменены более поздними правками.',
      'history.restorePreset': 'Восстановить этот пресет',
      'history.restorePresetDone': 'Пресет «{name}» восстановлен.',
      'history.restorePresetSkipped': '«{name}» не восстановлен: {reason}',
      'history.skip.exists': 'пресет с таким именем уже есть',
      'history.skip.builtin': 'это встроенный пресет',
      'history.skip.invalid-name': 'имя некорректно',
      'history.restoreSkippedNote': 'Восстановлено: {count}; не восстановлено: {skipped}.',
      'history.diverged': 'История не совпадает с текущей конфигурацией, поэтому отмена невозможна. Возможно, файл конфигурации правили вручную.',
      'history.warning': 'История может быть неполной: {reason}',
      'history.footer': 'Отменяет изменения настроек персоны, пресетов и привязок рабочих областей.',
      'history.fields': 'Затронуты поля: {fields}',
      'history.field.from': 'было',
      'history.field.to': 'стало',
      'history.personasAdded': 'Добавлен пресет {names}',
      'history.personasRemoved': 'Удалён пресет {names}',
      'history.personasUpdated': 'Перезаписан пресет {names}',
      'history.workspacesBound': 'Привязано рабочее пространство {names}',
      'history.workspacesUnbound': 'Отвязано рабочее пространство {names}',
      'history.workspacesRebound': 'Изменена привязка рабочего пространства {names}',
      'transfer.title': 'Перенос пресетов',
      'transfer.hint': 'Переносятся только пользовательские пресеты (не «О вас» и не текущие настройки). Импорт только добавляет новые, не перезаписывает одноимённые и отменяется в истории изменений.',
      'transfer.export': 'Экспортировать набор пресетов',
      'transfer.import': 'Импортировать набор пресетов',
      'transfer.exported': 'Экспортировано пресетов: {count}',
      'transfer.imported': 'Добавлено: {added}; пропущено (одноимённые или совпадающие): {skipped}',
      'transfer.failed': 'Не удалось выполнить операцию с набором пресетов: {reason}',
      'history.labelSuffix': ': {label}',
      'history.source.web': 'Сохранение из веба',
      'history.source.command': 'Слэш-команда',
      'history.source.tool': 'Инструмент агента',
      'history.source.service': 'Вызов плагина',
      'history.source.persona': 'Применён пресет',
      'history.source.rollback': 'Отмена',
      'history.source.restorePersona': 'Пресет восстановлен',
      'history.source.import': 'Импорт пресетов',
      'history.field.personaRef': 'Привязанный пресет',
      'history.summaryCount': 'последних: {count}',
      'history.entryHint': 'Каждое изменение можно отменить',
      'history.entryHintMore': 'История изменений находится на странице плагина (Менеджер плагинов → Установленные → dsh-soul): там можно отменить изменение вместе со всеми последующими, восстановить удалённый пресет и очистить журнал.',
      'history.maxEntries': 'Хранить записей',
      'history.maxEntriesHint': 'Сколько записей истории изменений хранить. По достижении лимита старые записи отбрасываются; больше записей — длиннее окно отмены.',
      'history.maxEntriesDefault': '{count} записей (по умолчанию)',
      'history.maxEntriesOption': '{count} записей',
      'history.maxEntriesSaved': 'Теперь хранится записей: {count}.',
      'history.timeJustNow': 'только что',
      'history.timeMinutes': '{count} мин назад',
      'history.timeHours': '{count} ч назад',
      'history.timeDays': '{count} дн назад',
      'history.valueEmpty': '(пусто)',
      'history.emptyFields': 'Изменений полей нет',
      'button.saveAbout': 'Сохранить «О вас»',
      'button.saveTraits': 'Сохранить черты',
      'notice.savedAbout': 'Раздел «О вас» сохранён.',
      'notice.savedTraits': 'Черты сохранены.',
      'group.advanced': 'Дополнительно',
      'hint.immediateApply': 'Изменения в этой группе применяются сразу — сохранение не нужно.',
      'hint.needsSave': 'Требуется сохранение',
      'hint.immediate': 'Применяется сразу',
      'hint.reset': 'Вернуть все настройки персоны и интерфейса к значениям по умолчанию; запись происходит сразу.',
      'reset.confirmTitle': 'Сбросить к значениям по умолчанию?',
      'reset.confirmBody': '«О вас», черты и настройки взаимодействия вернутся к значениям по умолчанию.',
      'reset.confirmKeeps': 'Ваши пресеты и история изменений не затронуты.',
      'reset.confirmDraft': 'У вас остались несохранённые правки: сброс меняет только сохранённые настройки, а правки останутся в форме.',
      'reset.confirmButton': 'Сбросить сейчас',
      'status.unsavedShort': 'не сохранено',
      'trail.colorInvalid': 'Нужно 6-значное hex-значение (например #679EFE) — пока не сохранено.',
      'button.saving': 'Сохранение...',
      'button.cancel': 'Отмена',
      'button.reset': 'Сбросить по умолчанию',
      'status.loading': 'Загрузка...',
      'status.unsaved': 'Есть несохранённые изменения',
      'notice.saved': 'Настройки сохранены.',
      'notice.noChanges': 'Нет изменений для сохранения.',
      'notice.reset': 'Сброшено к значениям по умолчанию.',
      'notice.resetRecovered': 'Сброшено к значениям по умолчанию (повреждённая конфигурация сохранена в резервной копии).',
      'notice.personaSaved': 'Персона «{name}» сохранена.',
      'notice.personaSavedAndApplied': 'Персона «{name}» сохранена и применена.',
      'personas.applyAfterSave': 'Применить сразу после сохранения',
      'sidebar.personaTip': 'Персона: {name}',
      'sidebar.personaRow': 'Персона',
      'ov.title': 'Обзор персон Soul',
      'ov.current': 'Действует сейчас',
      'ov.global': 'Глобально',
      'ov.managePersonas': 'Управление пресетами',
      'ov.workspaces': 'привязки рабочих областей',
      'ov.wsCount': 'рабочих областей: {count} · по недавней активности',
      'ov.openDetail': 'Открыть страницу плагина',
      'ov.inheritGlobal': 'Следует глобальной',
      'ov.invalid': 'Персона «{name}» больше не существует',
      'ov.fix': 'Исправить',
      'ov.fixTitle': 'Выберите персону для новой привязки',
      'ov.rebindPick': 'Перепривязать к:',
      'ov.switch': 'Применить (глобально) ▾',
      'ov.switchClose': 'Закрыть ▴',
      'ov.switchTitle': 'Сменить глобальную персону',
      'ov.switchPick': 'Сменить на:',
      'ov.rebindNoPresets': 'Нет доступных персон',
      'ov.sessionsCount': 'сессий: {count}',
      'ov.presets': 'Пресеты',
      'ov.customGroup': 'Пользовательские ({count})',
      'ov.builtinGroup': 'Встроенные ({count})',
      'ov.saveAs': 'Сохранить как пресет…',
      'ov.manage': 'Управление',
      'ov.loading': 'Загрузка…',
      'ov.loadFailed': 'Не удалось прочитать обзор: {reason}',
      'ov.emptyWorkspaces': 'Хост не вернул ни одной рабочей области.',
      'ov.sessionOverride': 'Переопределение сессии',
      'ov.sessionFollowWs': 'Следует рабочей области',
      'ov.sessionFollowUpper': 'Следует вышестоящему уровню',
      'ov.source.workspace': 'Переопределение рабочей области',
      'ov.source.directory': 'Привязка каталога',
      'ov.source.global': 'Следует глобальным',
      'ov.fieldSources': 'Источники полей',
      'ov.untitledSession': '(сессия без названия)',
      'ov.blankSession': '(пустая сессия · диалог ещё не начат)',
      'ov.showBlank': 'Показать пустых сессий: {count}',
      'ov.hideBlank': 'Скрыть пустых сессий: {count}',
      'ov.unassigned': 'сессии без рабочей области',
      'ov.noteActivity': 'Перечислены только живые сессии (граница вызова хоста agents.list()). Счётчик у рабочей области берётся из реестра и может включать незакрытые сессии.',
      'ov.noteActivityUnknown': 'Метки времени сессий недоступны, поэтому сортировка по активности отключена.',
      'ov.noteInvalid': '«Исправить» открывает страницу плагина, где привязку можно направить на корректную персону.',
      'ov.justNow': 'только что',
      'ov.minutesAgo': '{n} мин назад',
      'ov.hoursAgo': '{n} ч назад',
      'ov.daysAgo': '{n} дн назад',
      'ov.neverActive': 'нет сессий',
      'ov.customName': 'Своя настройка',
      'ov.moreSessions': 'Ещё старых сессий не показано: {count}',
      'ov.openSessionTitle': 'Открыть эту сессию в основном виде',
      'ov.openNoService': 'Невозможно перейти: сервис рабочих областей недоступен для этого соединения',
      'ov.openFailed': 'Не удалось открыть сессию: {reason}',
      'ov.openErrorDismiss': 'Закрыть подсказку',
      'ov.gcTitle': 'Обслуживание переопределений сессий',
      'ov.gcCheck': 'Проверить',
      'ov.gcRecheck': 'Проверить снова',
      'ov.presetsHint': 'Пресеты редактируются в Настройки → Персонализация → Пресеты персон.',
      'ov.filterArchivedMissing': 'Статус архива недоступен, поэтому архивные сессии могут попадать в список.',
      'ov.filterChildrenMissing': 'Данные о сессиях субагентов недоступны, поэтому в списке может быть несколько лишних сессий.',
      'ov.countMatchesSidebar': 'Показывает то же, что боковая панель (архивные сессии и сессии субагентов исключены).',
      'ov.noteActivityHint': 'Разверните, чтобы увидеть живые сессии этой рабочей области.',
      'personas.applyAfterSaveHint': 'Если не отмечено, текущая конфигурация останется прежней (форма вернётся к сохранённым настройкам)',
      'notice.personaUsed': 'Применена персона «{name}».',
      'notice.personaUnchanged': 'Персона совпадает с текущей конфигурацией.',
      'notice.personaDeleted': 'Персона «{name}» удалена.',
      'toast.saved': '✅ Настройки сохранены',
      'toast.noChanges': '✅ Нет изменений для сохранения',
      'toast.reset': '✅ Сброшено к значениям по умолчанию',
      'toast.resetRecovered': '✅ Сброшено к значениям по умолчанию (повреждённая конфигурация сохранена в резервной копии)',
      'toast.resetFailed': '❌ Сброс не удался',
      'toast.personaSaved': '✅ Персона сохранена',
      'toast.personaUsed': '✅ Персона применена',
      'toast.personaPartial': '⚠ Персона применена частично; пропущено как некорректное: {fields}',
      'toast.personaUnchanged': 'ℹ Персона совпадает с текущей конфигурацией',
      'toast.personaDeleted': '✅ Персона удалена',
      'prompt.title': 'Действующий системный промпт',
      'prompt.summaryEnabled': 'Включено',
      'prompt.summaryDisabled': 'Выключено',
      'prompt.summaryChars': 'символов: {n}',
      'prompt.loading': 'Загрузка промпта...',
      'prompt.empty': '(персонализация выключена — промпт пуст)',
      'prompt.chars': 'Текущая длина: {n} симв.',
      'prompt.titleDraft': 'Промпт после сохранения',
      'prompt.summaryDraft': '{n} симв. · не сохранено',
      'prompt.invalid': 'Эти поля не прошли проверку и не вошли в предпросмотр: {fields}',
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Не удалось сохранить — проверьте конфигурацию',
      'toast.fieldIgnored': 'Сервер не принял это поле (возможно, нужно перезапустить dsh web)',
      'trail.enable': 'Включить световой след у поля ввода',
      'field.runIndicator': 'Включить световой след в боковой панели',
      'field.runShape': 'Форма',
      'runShape.ring': 'Полное кольцо',
      'runShape.arc': 'Дуга',
      'runShape.spark': 'Четырёхлучевая звезда',
      'runShape.dot': 'Точка',
      'hint.runIndicator': 'Пока сессия работает, её строка в боковой панели получает бегущую рамку, лёгкую подсветку и жирный заголовок; цвет и скорость берутся из настроек дорожки. Если выключить, панель вернётся к виду хоста.',
      'trail.color': 'Цвет следа',
      'trail.speed': 'Скорость течения',
      'trail.speed.slow': 'Медленно',
      'trail.speed.normal': 'Обычно',
      'trail.speed.fast': 'Быстро',
      'trail.width': 'Толщина следа',
      'trail.width.thin': 'Тонкий',
      'trail.width.normal': 'Обычный',
      'trail.width.thick': 'Толстый',
      'trail.appearance': 'Цвет и скорость дорожки',
      'hint.trailShared': 'Поле ввода и боковая панель используют эти цвет и скорость.',
      'runPreview.on': 'Вкл.',
      'runPreview.off': 'Выкл.',
      'runPreview.title': 'Переработка входа',
      'runPreview.hint': 'Только схема: слева выключено, справа включено; переключатель выше на неё не влияет',
      'trail.preview': 'Предпросмотр',
      'trail.previewText': 'Пока агент отвечает, по рамке поля ввода бежит световой след',
      'hint.trail': 'Пока агент отвечает, по рамке поля ввода бежит световой след. Выберите образец цвета, воспользуйтесь пипеткой или введите hex-значение (например #679EFE).',
      'field.languageUseUi': 'Использовать язык интерфейса ({language})',
      'hint.languageUseUi': 'Установить язык ответа равным текущему языку интерфейса. Это разовое изменение, позже можно переключить вручную.',
      'personas.instructionsLangNote': 'Текст инструкций зависит от языка ответа (сейчас: {language})'
    }

    // ja 词典：本仓库自行翻译（0.16.0）。键集与键序必须与 zh 完全一致（verify-client
    // 逐键比对，缺一个或错一个就红）。术语沿用宿主的日语用词：セッション / ワークスペース /
    // プリセット / スキル / サブエージェント；「人设」译作「ペルソナ」。
    const ja = {
      'nav.label': 'パーソナライズ',
      'nav.panelLabel': 'Soul ペルソナ概要',
      'settings.title': 'パーソナライズ設定',
      'accordion.filled': '項目入力済み',
      'accordion.empty': '未入力',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': '読み込み失敗',
      'accordion.personas': '件のプリセット',
      'accordion.on': 'オン',
      'accordion.off': 'オフ',
      'toggle.enabled': 'パーソナライズを有効にする',
      'quick.enable': 'パーソナライズをオン',
      'quick.disable': 'パーソナライズをオフ',
      'quick.statusEnabled': 'パーソナライズは有効',
      'quick.custom': 'カスタム',
      'quick.statusDisabled': 'パーソナライズは無効',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': '保存できませんでした。もう一度お試しください',
      'group.aboutYou': 'あなたについて',
      'field.nickname': 'ニックネーム',
      'hint.nickname': 'Agent が返答であなたを呼ぶときの名前です。',
      'field.nicknamePlaceholder': 'ニックネームを入力すると、返答でその名前で呼ばれます',
      'field.occupation': '職業',
      'hint.occupation': 'Agent があなたの技術的な背景や質問の角度を判断する手がかりになります。',
      'field.occupationPlaceholder': '例：ソフトウェアエンジニア、学生、プロダクトマネージャー',
      'field.bio': '自己紹介',
      'hint.bio': '一言の背景で、返答があなたの状況に合いやすくなります。',
      'field.bioPlaceholder': '簡単な自己紹介。返答があなたの背景に合いやすくなります',
      'group.traits': '特性',
      // 「我在这里改了，为什么那个会话没变」的答案：只陈述优先级，不假装知道当前会话
      'traits.scopeNote': 'ここで保存した特性は、ペルソナをバインドしたワークスペースやディレクトリには適用されません。',
      'traits.scopeNoteMore': '優先順位：セッションの上書き > ワークスペースのバインド > ディレクトリのバインド > グローバル設定。バインドは部分的な上書きで、そのペルソナが宣言した項目だけを引き継ぎます。「あなたについて」（ニックネーム・職業・自己紹介）はバインドの対象外で、常にここの値が使われます。',
      'field.style': '返答のスタイルと語調',
      'hint.style': 'Agent が返答するときのスタイルと語調を設定します。機能には影響しません。',
      'field.headingLists': '見出しとリスト',
      'hint.headingLists': '返答での見出しとリストの使用量を調整します。',
      'field.emoji': '絵文字',
      'hint.emoji': '返答での絵文字の使用量を調整します。',
      'field.tables': '表',
      'hint.tables': '返答での表の使用量を調整します。',
      'field.warmth': '親しみやすさ',
      'hint.warmth': '返答の親しみやすさと柔らかさを調整します。',
      'field.enthusiasm': '熱意',
      'hint.enthusiasm': '返答の活気と前向きさを調整します。',
      'field.replyLength': '返答の長さ',
      'field.activePersonaName': '最後に使ったプリセット',
      'hint.replyLength': '返答の長さを調整します。「標準」は追加の制約をせず、Agent が自分で判断します。',
      'field.language': '出力言語',
      'hint.language': 'グローバルスイッチ：返答の言語とプロンプトの言語を決めます。ペルソナの特性ではなく、プリセットには含まれません。',
      'field.instructions': 'カスタム指示',
      'hint.instructions': '役割や習慣などの個別の要望を補足します。上のスタイル設定と重複しないようにしてください。',
      'field.instructionsPlaceholder': 'カスタム指示を入力。動作や返答のスタイル・語調などの好みを指定できます',
      'group.personas': 'ペルソナプリセット',
      'personas.save': '現在の設定をプリセットとして保存',
      // 入口移出预设列表，跟着「特质」走（方案 A）；省略号表示点开会再问一步（名字）
      'personas.saveAs': 'グローバルプリセットとして保存…',
      // 更新到全局预设（0.9.0-s）：与「存为全局预设」并列 —— 前者覆盖已有，后者新建
      'personas.updateTo': 'グローバルプリセットを更新',
      'personas.updateNone': '更新できる自作プリセットがまだありません。内蔵プリセットは変更できません。',
      'personas.updateCovers': '「あなたについて」以外のペルソナ項目（スタイル・特性・長さ・指示）を選んだプリセットに書き込みます。',
      'personas.updateExcludes': 'ニックネーム・職業・自己紹介は含まれません —— これらはプリセットの対象外です。',
      'notice.personaUpdated': 'プリセット「{name}」を更新しました。',
      'personas.saveNameLabel': '新しいプリセット名',
      'personas.artLabel': 'イラスト（任意）',
      'personas.artReplace': '画像を変更',
      'personas.artClear': 'イラストを削除',
      'personas.artUpdated': 'イラストを更新しました',
      'personas.artCleared': '既定のイラストに戻しました',
      'personas.artNone': '未選択',
      'personas.artRemove': '削除',
      'personas.artHint': 'PNG / JPEG / WebP、正方形推奨、1.5 MB まで。',
      'personas.artPromptCopy': '画像プロンプトをコピー',
      'personas.artPromptDone': 'コピー済み',
      'personas.artPromptShort': 'プロンプト',
      'personas.artPromptCopied': 'プロンプトをコピーしました — 画像生成ツールに貼り付けてください',
      'personas.artPromptFailed': 'プロンプトをコピーできませんでした',
      'personas.artPromptManualTitle': 'プロンプトを手動でコピー',
      'personas.artPromptManual': 'ブラウザが自動コピーをブロックしました。下のテキストは選択済みです。Ctrl+C（Mac は ⌘C）でコピーしてください。',
      'personas.artTooLarge': '画像が 1.5 MB を超えています',
      'personas.artUnsupported': 'この画像を開けませんでした。PNG / JPEG / WebP に変換してからお試しください。',
      'personas.artType': 'PNG / JPEG / WebP のみ対応しています',
      'personas.artReadFailed': '画像を読み込めませんでした',
      'personas.artUploadFailed': 'イラストはアップロードされませんでした（プリセットは保存済み）',
      'personas.saveConfirm': '保存',
      'personas.saveCovers': '保存する内容：返答のスタイルと語調、特性、返答の長さ、出力言語、カスタム指示',
      'personas.saveExcludes': '含まれないもの：ニックネーム、職業、自己紹介（これらは「あなたについて」に属し、プリセットは変更しません）',
      'personas.saveDraftWarn': 'フォームに未保存の編集があります。プリセットを保存するとフォーム全体が保存済みの設定に戻り、それらの編集は失われます。',
      'personas.confirmDeleteShort': '削除しますか？',
      // —— 卡背（详情面）——
      'personas.details': '詳細',
      'personas.flipBack': '戻る',
      'personas.dims': 'ペルソナの項目',
      'personas.customInstructions': 'カスタム指示',
      'personas.dimDefault': 'デフォルト',
      'personas.noCustomInstructions': 'このペルソナには追加のカスタム指示がありません',
      'personas.savePlaceholder': 'プリセット名（1〜30 文字）',
      'personas.use': '使う（グローバル）',
      'personas.active': '使用中',
      'personas.delete': '削除',
      'personas.prev': '前のプリセット',
      'personas.next': '次のプリセット',
      'personas.confirmDelete': 'プリセット「{name}」を削除しますか？',
      'personas.empty': 'プリセットがまだありません。現在の設定を保存するとワンクリックで切り替えられます',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'ペルソナプリセットの読み込みに失敗しました：{reason}',
      'personas.builtin': '内蔵',
      'personas.drift': '現在の設定はどのプリセットとも一致していません。',
      'personas.driftAction': '新しいプリセットとして保存',
      'personas.hint': 'プリセットは Agent のペルソナだけを含みます。あなたのニックネームと自己紹介はプリセットを切り替えても変わりません。',
      'personas.hintDetail': 'プリセットにはスタイル、特性（見出しとリスト / 絵文字 / 表 / 親しみやすさ / 熱意）、返答の長さ、出力言語、カスタム指示が含まれます。「あなたについて」のニックネーム・職業・自己紹介は含まれません。内蔵プリセットはプラグインに同梱され、削除できません。',
      'style.professional': '専門的で厳密',
      'style.casual': '自然でくだけた',
      'style.humorous': 'ユーモアのある',
      'style.roast': '辛口ツッコミ',
      'style.efficient': '効率的で簡潔',
      'trait.headingLists.default': 'デフォルト',
      'trait.headingLists.more': '強め（見出しとリストで整理する）',
      'trait.headingLists.less': '弱め（段落の文章を多めにする）',
      'trait.emoji.default': 'デフォルト',
      'trait.emoji.more': '強め（絵文字を多めに使う）',
      'trait.emoji.less': '弱め（絵文字を最小限にする）',
      'trait.tables.default': 'デフォルト',
      'trait.tables.more': '強め（比較や複数項目は表を優先する）',
      'trait.tables.less': '弱め（表を使わず、リストや段落にする）',
      'trait.warmth.default': 'デフォルト',
      'trait.warmth.more': '強め（より親しみやすく、柔らかく）',
      'trait.warmth.less': '弱め（より専門的で事実重視）',
      'trait.enthusiasm.default': 'デフォルト',
      'trait.enthusiasm.more': '強め（より活気にあふれ、明るく）',
      'trait.enthusiasm.less': '弱め（より冷静沈着に）',
      'trait.replyLength.concise': '簡潔（要点だけを示す）',
      'trait.replyLength.normal': '標準（追加の制約なし）',
      'trait.replyLength.detailed': '詳細（背景と推論まで十分に展開する）',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': '簡潔',
      'meta.replyLength.detailed': '詳細',
      'meta.headingLists.more': 'リスト多め',
      'meta.headingLists.less': 'リスト少なめ',
      'meta.emoji.more': '絵文字多め',
      'meta.emoji.less': '絵文字少なめ',
      'meta.tables.more': '表多め',
      'meta.tables.less': '表少なめ',
      'meta.warmth.more': '親しみ強め',
      'meta.warmth.less': '専門寄り',
      'meta.enthusiasm.more': '活気強め',
      'meta.enthusiasm.less': '冷静寄り',
      'meta.language.zh': '中国語',
      'meta.language.en': '英語',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': 'ワークスペースのバインド',
      'bindings.hint': 'バインドが覚えるのはセッションではなくディレクトリです。バインドしたディレクトリ（サブディレクトリを含む）で開いたセッションは自動でこのペルソナを使います。保存するとすぐにアクティブなセッションへ反映され、他のディレクトリには影響しません。',
      // 当前会话目录卡
      'bindings.currentTitle': '現在のセッションのディレクトリ',
      'bindings.noSession': 'アクティブなセッションがないため、「今どれが使われているか」を表示できません。',
      'bindings.noCwd': 'このセッションには作業ディレクトリがないため、どのバインドも該当しません —— グローバル設定が使われます。',
      'bindings.effective': '適用中のペルソナ',
      'bindings.source': '適用元',
      'bindings.sourceGlobal': 'グローバル設定（バインドのないディレクトリはすべてこれに従います）',
      'bindings.sourceInherited': '{dir}（親ディレクトリから継承）',
      'bindings.choose': 'ディレクトリを選択…',
      'bindings.manualLabel': 'ディレクトリのパス',
      'bindings.manualPlaceholder': '絶対パスを貼り付けてください。例：D:\\プロジェクトA',
      'bindings.bindDir': '使う（ディレクトリ）',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': 'ディレクトリを入力するか、「ディレクトリを選択…」を押してください。',
      'bindings.bound': 'バインドしました：{dir} → {name}',
      'bindings.unbound': 'バインドを解除しました：{dir}',
      'bindings.unbindMissing': 'このバインドはすでに一覧にありません（別の場所で削除された可能性があります）。再読み込みしてください。',
      'bindings.pickerUnavailable': 'この接続方法ではシステムのディレクトリ選択を開けません。パスを手動で貼り付けてください。',
      'bindings.moreSessions': 'ほかに {count} 件のアクティブなセッション',
      // 绑定列表
      'bindings.listTitle': 'バインド済みのディレクトリ',
      'bindings.loading': '読み込み中...',
      'bindings.loadFailed': 'ワークスペースのバインドを読み込めません：{reason}',
      'bindings.empty': 'まだどのディレクトリもバインドしていません。',
      'bindings.count': '全 {count} 件 · 最大 {max} 件',
      'bindings.here': '現在のディレクトリ',
      'bindings.persona': '使用するペルソナ',
      'bindings.unbind': 'バインド解除',
      'bindings.unbindArmed': '解除しますか？',
      'bindings.invalid': 'ペルソナ「{name}」は存在しません',
      'bindings.invalidHint': 'このバインドは反映されません。バインドし直すか解除してください。',
      'bindings.dropped': '{count} 件の無効な行を無視しました。',
      'bindings.warning': 'バインド一覧が不完全かもしれません：{reason}',
      'bindings.maxPath': 'パスの上限は {max} 文字です。',
      'bindings.fallback': 'バインドのないディレクトリはグローバル設定を使用',
      'bindings.change': '変更',
      // —— 会话级人设（0.9.0-d）——
      'session.tabLabel': 'ペルソナ',
      'session.title': 'このセッションのペルソナ',
      'session.current': '現在の適用中',
      'session.workspace': '所属ワークスペース',
      'session.workspaceUnknown': 'どのワークスペースにも属していません',
      'session.source.global': 'グローバル設定',
      'session.source.workspace': 'ワークスペース「{name}」',
      'session.source.directory': 'ディレクトリのバインド',
      'session.source.session': 'このセッションの一時的な上書き',
      'session.noPersona': 'カスタム（どのプリセットとも一致しません）',
      'session.overrideTitle': '一時的に変更',
      'session.overrideHint': 'このセッションだけに影響します。新しいセッションはワークスペースまたはグローバル設定に従います。',
      'session.pickPersona': 'プリセットに変更…',
      'session.customOverrides': 'カスタム項目',
      'session.clear': 'このセッションの一時的なペルソナを解除',
      'session.cleared': 'このセッションの一時的なペルソナを解除しました。上位の設定に従います。',
      'session.applied': 'このセッションを「{name}」に変更しました。',
      'session.loading': '読み込み中...',
      'session.loadFailed': 'このセッションのペルソナを読み込めません：{reason}',
      'session.applyFailed': '設定に失敗しました：{reason}',
      'session.noOverrides': '一時的な上書きはありません。',
      'session.badge': '上書きあり',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': 'このセッションの上書き',
      'quick.scopeWorkspace': 'ワークスペース「{name}」',
      'quick.scopeDirectory': 'ディレクトリのバインド',
      'quick.scopeGlobal': 'グローバル設定',
      'quick.scopeUnknown': 'セッションの状態が不明',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': 'グローバル',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': 'これを使う（このセッション）',
      'session.pickHint': '左のカードをクリックすると、ここにそのペルソナの全体が表示されます。',
      'session.chipInUse': '使用中',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': 'ワークスペースのペルソナ',
      'workspaces.count': '{bound} / {total} バインド済み',
      'workspaces.hint': 'ワークスペースのペルソナはそのワークスペースのセッションにだけ適用されます。バインドのないものはグローバル設定に従います。',
      'workspaces.unbound': '未バインド',
      'workspaces.bind': '使う（ワークスペース）',
      'workspaces.rebind': 'バインドし直す',
      'workspaces.unbind': 'バインドを解除',
      'workspaces.unbindArmed': '解除しますか？',
      'workspaces.empty': 'ワークスペースがまだありません。サイドバーの「ワークスペースを追加」のあと、ここに戻ってペルソナを設定してください。',
      'workspaces.loading': '読み込み中...',
      'workspaces.loadFailed': 'ワークスペースを読み込めません：{reason}',
      'workspaces.serverProblem': 'ホストのサービスを利用できません：{reason}',
      'workspaces.invalid': 'ペルソナ「{name}」は存在しません',
      'workspaces.invalidHint': 'このバインドは反映されません。バインドし直すか解除してください。',
      'workspaces.applied': '「{name}」を「{title}」にバインドしました。',
      'workspaces.unbindDone': '「{title}」のペルソナのバインドを解除しました。',
      'workspaces.applyFailed': '設定に失敗しました：{reason}',
      'workspaces.pickPersona': 'ペルソナを選択',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': 'セッションの上書き',
      'sessions.hint': 'セッションで一時的に変更したペルソナ。セッションが消えたあと 30 日間は様子を見て、戻らなければ整理します。',
      'sessions.scanning': '確認中…',
      'sessions.scanFailed': '確認を完了できません：{reason}',
      'sessions.scanIncomplete': 'ホストからセッション一覧が提供されていないため、今回は何も判定しません —— 「見えない」は「削除済み」ではありません。',
      'sessions.summary': '全 {total} 件 · 経過観察 {markable} · 整理可能 {collectable} · 破損 {quarantine}',
      'sessions.collect': '整理可能な項目を削除',
      'sessions.collectArmed': '{count} 件を削除しますか？',
      'sessions.collected': '{count} 件を削除しました。',
      'sessions.nothing': '整理できる項目はありません。',
      'sessions.previewHint': 'プレビューでは何も削除されません。確認してから実際に削除します。',
      'group.tool': '操作と画面',
      'field.toolConfirm': 'ペルソナ変更時に確認する',
      'field.quoteAsContext': '引用をコンテキストとして使う',
      'hint.quoteAsContext': 'デフォルトはオフ。DSH 公式の「メッセージ引用」機能（返答内のテキストを選択 → 引用をクリックすると、入力欄に引用ブロックとして挿入され、表示・編集できる）が組み込まれているため、そちらの利用を推奨します。この項目をオンにすると、引用はメッセージ本文に入らず、実行時コンテキストとして次のリクエストでモデルに届きます。',
      'field.showOverviewInSidebar': 'サイドバーにペルソナ概要を表示',
      'hint.showOverviewInSidebar': 'デフォルトはオフで、サイドバーの場所を取りません。オンにするとサイドバーにアイコンが表示されます。概要はプラグインの詳細ページからも開けます。',
      'action.openOverview': 'ペルソナ概要を開く',
      'field.showQuickToggle': '入力欄のクイック切り替えを表示',
      'field.subagentInheritPersona': 'サブエージェントがペルソナを継承',
      'hint.subagentInheritPersona': 'サブエージェントは作業を任せる助手で、会話の相手ではありません。デフォルトでは現在のペルソナを引き継ぎます。オフにすると性格も呼び方も持たず、タスクそのものに集中します。',
      'field.subagentPersona': 'サブエージェントの既定ペルソナ',
      'hint.subagentPersona': '継承をオフにするとサブエージェントは既定でペルソナを持ちません。共通のプリセットを持たせたい場合はここで選びます。',
      'option.subagentPersonaNone': 'なし（ペルソナを持たない）',
      'hint.showQuickToggle': '入力欄の左にある「パーソナライズは有効」ボタンで、設定ページを開かずにオン・オフできます。オフにするとこのボタンは表示されず、設定ページからのみ切り替えられます。',
      'hint.overviewEntry': 'プラグインの詳細ページからペルソナ概要を直接開けます —— サイドバーの入口をオフにしても、ここは常に使えます。',
      'quote.actionFloat': 'この部分を引用',
      'quote.sentBadge': '{count} 件の選択テキスト',
      'quote.sentItem': '引用{index}：{text}',
      'quote.queueMark': '引用あり',
      'quote.queueMarkHint': 'この待機中のメッセージは送信時に現在の引用を含みます',
      'quote.actionHint': '返答内のテキストを選択してここを押すと、コンテキストとして次のリクエストでモデルに届きます',
      'quote.dockTitle': '引用（{count}）',
      'quote.clear': 'クリア',
      'quote.remove': 'この引用を削除',
      'hint.toolConfirm': 'オンにすると、Agent によるペルソナ変更はホストの承認（1 回だけ許可 / 拒否）を経ます。承認経路が使えない場合は入力欄の上に確認待ちの提案が表示され、確認するまで反映されません。',
      'hint.toolConfirmDisabled': 'このセッションでは承認経路が無効なため承認パネルは表示されません。Agent の変更は入力欄の上に提案として届きます。',
      'proposal.title': 'Agent がペルソナ変更を提案しました',
      'proposal.note': '確認するまで反映されません',
      'proposal.allow': '1 回だけ許可',
      'proposal.reject': '拒否',
      'proposal.gone': 'この提案はすでに処理されています',
      // —— 变更记录（0.8.0）——
      'group.history': '変更履歴',
      'history.empty': '変更履歴はまだありません。',
      'history.loading': '読み込み中...',
      'history.loadFailed': '変更履歴を読み込めません：{reason}',
      'history.summary': '直近 {count} 件 · 最大 {max} 件',
      'history.prev': '前へ',
      'history.next': '次へ',
      'history.pageInfo': '{page} / {total} ページ · 全 {count} 件',
      'history.clear': '履歴を消去',
      'history.filterSource': '出典で絞り込み',
      'history.filterAll': 'すべての出典',
      'history.export': '履歴をエクスポート',
      'history.exported': '変更履歴 {count} 件をエクスポートしました',
      'history.exportFailed': '変更履歴のエクスポートに失敗しました：{reason}',
      'history.filteredSummary': '絞り込み結果 {count} 件 · 全 {total} 件',
      'history.filterClear': '絞り込みを解除',
      'history.clearAll': '履歴をすべて削除',
      'history.clearAllArmed': '全 {total} 件を削除しますか？（絞り込みの {count} 件だけではありません）',
      'history.filterAction': '操作で絞り込み',
      'history.filterAllActions': 'すべての操作',
      'history.action.save': '設定を保存',
      'history.action.reset': '既定値にリセット',
      'history.action.use': 'プリセットを適用',
      'history.action.savePreset': 'プリセットを保存',
      'history.action.deletePreset': 'プリセットを削除',
      'history.action.restorePreset': 'プリセットを復元',
      'history.action.rollback': '元に戻す',
      'history.action.nickname': 'ニックネーム変更',
      'history.action.enable': '有効化',
      'history.action.disable': '無効化',
      'history.action.set': 'フィールド設定',
      'history.action.confirm': '確認',
      'history.action.setPersona': 'ペルソナを設定',
      'history.action.import': 'プリセットのインポート',
      'history.action.update': '更新',
      'history.clearArmed': '消去しますか？',
      'history.clearDone': '変更履歴 {count} 件を消去しました。',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**（连同它之后的）
      'history.restore': 'この変更を元に戻す',
      'history.restoreArmed': '元に戻しますか？',
      'history.restoreDone': '{count} 件の変更を元に戻しました。',
      'history.restoreUnchanged': '元に戻す前に、これらの変更は後続の変更で既に戻されています。',
      'history.restorePreset': 'このプリセットを復元',
      'history.restorePresetDone': 'プリセット「{name}」を復元しました。',
      'history.restorePresetSkipped': '「{name}」は復元しませんでした：{reason}',
      'history.skip.exists': '同じ名前のプリセットが既にあります',
      'history.skip.builtin': '内蔵プリセットです',
      'history.skip.invalid-name': '名前が不正です',
      'history.restoreSkippedNote': '{count} 件を復元し、{skipped} 件は復元しませんでした。',
      'history.diverged': '履歴と現在の設定が一致しないため、元に戻せません。設定ファイルが手で編集された可能性があります。',
      'history.warning': '履歴が不完全かもしれません：{reason}',
      'history.footer': 'ペルソナ設定・プリセット・ワークスペースのバインド変更を元に戻します。',
      'history.fields': '対象 {fields}',
      'history.field.from': '変更前',
      'history.field.to': '変更後',
      'history.personasAdded': 'プリセットを追加 {names}',
      'history.personasRemoved': 'プリセットを削除 {names}',
      'history.personasUpdated': 'プリセットを上書き {names}',
      'history.workspacesBound': 'ワークスペースをバインド {names}',
      'history.workspacesUnbound': 'ワークスペースのバインドを解除 {names}',
      'history.workspacesRebound': 'ワークスペースを再バインド {names}',
      'transfer.title': 'プリセットの移行',
      'transfer.hint': '独自プリセットのみ移行します（「あなたについて」と現在の設定は含みません）。インポートは追加のみで同名は上書きせず、変更履歴から取り消せます。',
      'transfer.export': 'プリセットをエクスポート',
      'transfer.import': 'プリセットをインポート',
      'transfer.exported': '独自プリセットを {count} 件エクスポートしました',
      'transfer.imported': '{added} 件追加、同名・同一内容の {skipped} 件をスキップしました',
      'transfer.failed': 'プリセットパックの操作に失敗しました：{reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      'history.labelSuffix': '：{label}',
      'history.source.web': 'Web から保存',
      'history.source.command': 'スラッシュコマンド',
      'history.source.tool': 'Agent ツール',
      'history.source.service': 'プラグインからの呼び出し',
      'history.source.persona': 'プリセットを適用',
      'history.source.rollback': '元に戻す',
      'history.source.restorePersona': 'プリセットを復元',
      'history.source.import': 'プリセットのインポート',
      'history.field.personaRef': 'バインドされたプリセット',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      'history.summaryCount': '直近 {count} 件',
      'history.entryHint': '変更は元に戻せます',
      'history.entryHintMore': '変更履歴はプラグインの詳細ページ（プラグイン管理 → インストール済み → dsh-soul）にあります。ある変更とそれ以降のすべてを元に戻す、削除したプリセットの復元、履歴の消去は、すべてそこで行えます。',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': '保持件数',
      'history.maxEntriesHint': '変更履歴を最大何件保持するか。超えた分は古いものから自動で破棄されます。件数が多いほど、元に戻せる範囲が広がります。',
      'history.maxEntriesDefault': '{count} 件（デフォルト）',
      'history.maxEntriesOption': '{count} 件',
      'history.maxEntriesSaved': '保持件数を {count} 件に変更しました。',
      'history.timeJustNow': 'たった今',
      'history.timeMinutes': '{count} 分前',
      'history.timeHours': '{count} 時間前',
      'history.timeDays': '{count} 日前',
      // 空值必须显式画出来：留空会被读成「渲染坏了」
      'history.valueEmpty': '（なし）',
      'history.emptyFields': '変更された項目はありません',
      // 分区保存：按钮文字点名存的是哪一区
      'button.saveAbout': '「あなたについて」を保存',
      'button.saveTraits': '特性を保存',
      'notice.savedAbout': '「あなたについて」を保存しました。',
      'notice.savedTraits': '「特性」を保存しました。',
      'group.advanced': '詳細オプション',
      'hint.immediateApply': 'このグループの変更はすぐに反映されます。保存を押す必要はありません。',
      'hint.needsSave': '保存が必要',
      'hint.immediate': 'すぐ反映',
      'hint.reset': 'すべてのペルソナ項目と画面項目を一度にデフォルトへ戻し、すぐに書き込みます。',
      'reset.confirmTitle': 'デフォルトに戻しますか？',
      'reset.confirmBody': '「あなたについて」「特性」「操作と画面」の設定がすべてデフォルトに戻ります。',
      'reset.confirmKeeps': 'プリセットライブラリとセッション履歴には影響しません。',
      'reset.confirmDraft': 'フォームに未保存の編集があります。リセットは保存済みの設定だけを変更し、それらの編集はフォームに残ります。',
      'reset.confirmButton': 'リセットする',
      'status.unsavedShort': '未保存',
      'trail.colorInvalid': '色は 6 桁の 16 進数（例：#679EFE）で指定してください。今は保存されていません。',
      'button.saving': '保存中...',
      'button.cancel': 'キャンセル',
      'button.reset': 'デフォルトに戻す',
      'status.loading': '読み込み中...',
      'status.unsaved': '未保存の変更があります',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      'notice.saved': '設定を保存しました。',
      'notice.noChanges': '設定に変更はありません。',
      'notice.reset': 'デフォルトに戻しました。',
      'notice.resetRecovered': 'デフォルトに戻しました（壊れた設定はバックアップ済み）。',
      'notice.personaSaved': 'プリセット「{name}」を保存しました。',
      'notice.personaSavedAndApplied': 'プリセット「{name}」を保存して適用しました。',
      'personas.applyAfterSave': '保存後すぐに適用',
      'sidebar.personaTip': 'ペルソナ：{name}',
      'sidebar.personaRow': 'ペルソナ',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Soul ペルソナ概要',
      'ov.current': '適用中',
      'ov.global': 'グローバル設定',
      'ov.managePersonas': 'プリセットを管理',
      'ov.workspaces': 'ワークスペースのバインド',
      'ov.wsCount': '{count} 件のワークスペース · 最近のアクティブ順',
      'ov.openDetail': 'プラグインの詳細ページを開く',
      'ov.inheritGlobal': 'グローバルに従う',
      'ov.invalid': 'ペルソナ「{name}」は存在しません',
      'ov.fix': '修復',
      'ov.fixTitle': 'ペルソナを選んでバインドし直す',
      'ov.rebindPick': 'バインド先：',
      'ov.switch': '使う（グローバル）▾',
      'ov.switchClose': '閉じる ▴',
      'ov.switchTitle': 'グローバルペルソナを変更',
      'ov.switchPick': '切り替え先：',
      'ov.rebindNoPresets': '使えるペルソナがありません',
      'ov.sessionsCount': '{count} 件のセッション',
      'ov.presets': 'プリセットライブラリ',
      'ov.customGroup': '自作（{count}）',
      'ov.builtinGroup': '内蔵（{count}）',
      'ov.saveAs': 'プリセットとして保存…',
      'ov.manage': '管理',
      'ov.loading': '読み込み中…',
      'ov.loadFailed': '概要を読み込めません：{reason}',
      'ov.emptyWorkspaces': 'ホストからワークスペースが返されませんでした。',
      'ov.sessionOverride': 'このセッションの上書き',
      'ov.sessionFollowWs': 'ワークスペースに従う',
      'ov.sessionFollowUpper': '上位の設定に従う',
      'ov.source.workspace': 'ワークスペースの上書き',
      'ov.source.directory': 'ディレクトリ束縛',
      'ov.source.global': 'グローバルに従う',
      'ov.fieldSources': '項目の出典',
      'ov.untitledSession': '（名前のないセッション）',
      'ov.blankSession': '（空のセッション · 会話未開始）',
      'ov.showBlank': '空のセッション {count} 件を表示',
      'ov.hideBlank': '空のセッション {count} 件を隠す',
      'ov.unassigned': 'ワークスペースに属さないセッション',
      'ov.noteActivity': 'アクティブなセッションのみ表示します（ホストの agents.list() の範囲）。ワークスペース行のセッション数はワークスペースのレジストリに由来するため、開いていないセッションを含むことがあります。',
      'ov.noteActivityUnknown': 'セッションの時刻を読めないため、アクティブ順に並べられません。',
      'ov.noteInvalid': '無効なバインドで「修復」を押すとプラグインの詳細ページが開きます —— そこで有効なペルソナにバインドし直せます。',
      'ov.justNow': 'たった今',
      'ov.minutesAgo': '{n} 分前',
      'ov.hoursAgo': '{n} 時間前',
      'ov.daysAgo': '{n} 日前',
      'ov.neverActive': 'セッションなし',
      'ov.customName': 'カスタム',
      'ov.moreSessions': 'さらに {count} 件の古いセッション',
      'ov.openSessionTitle': 'メインビューでこのセッションを開く',
      'ov.openNoService': '移動できません：この接続ではワークスペースサービスを取得できません',
      'ov.openFailed': 'セッションを開けません：{reason}',
      'ov.openErrorDismiss': '通知を閉じる',
      'ov.gcTitle': 'セッションの上書きの整理',
      'ov.gcCheck': '確認',
      'ov.gcRecheck': '再確認',
      'ov.presetsHint': 'プリセットの追加・変更・削除は「設定 → パーソナライズ → ペルソナプリセット」で行います。',
      'ov.filterArchivedMissing': 'アーカイブ状態を読めないため、アーカイブ済みのセッションが表示されることがあります。',
      'ov.filterChildrenMissing': 'サブエージェントのセッション情報を読めないため、セッションが多く表示されることがあります。',
      'ov.countMatchesSidebar': 'サイドバーに表示されるセッションのみ（アーカイブとサブエージェントのセッションは除外）。',
      'ov.noteActivityHint': '展開するとそのワークスペースのアクティブなセッションが見られます。',
      'personas.applyAfterSaveHint': 'チェックしない場合、現在の設定は変わりません（フォームは保存済みの設定に戻ります）',
      'notice.personaUsed': 'プリセット「{name}」を適用しました。',
      'notice.personaUnchanged': 'プリセットは現在の設定と一致しています。',
      'notice.personaDeleted': 'プリセット「{name}」を削除しました。',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ 設定を保存しました',
      'toast.noChanges': '✅ 設定に変更はありません',
      'toast.reset': '✅ デフォルトに戻しました',
      'toast.resetRecovered': '✅ デフォルトに戻しました（壊れた設定はバックアップ済み）',
      'toast.resetFailed': '❌ リセットに失敗しました',
      'toast.personaSaved': '✅ プリセットを保存しました',
      'toast.personaUsed': '✅ プリセットを適用しました',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ プリセットの一部のみ適用しました。次の項目は値が不正なためスキップしました：{fields}',
      'toast.personaUnchanged': 'ℹ プリセットは現在の設定と一致しています',
      'toast.personaDeleted': '✅ プリセットを削除しました',
      'prompt.title': '現在有効なプロンプト',
      'prompt.summaryEnabled': '有効',
      'prompt.summaryDisabled': '無効',
      'prompt.summaryChars': '{n} 文字',
      'prompt.loading': 'プロンプトを読み込み中...',
      'prompt.empty': '（パーソナライズが無効のため、プロンプトは空です）',
      'prompt.chars': '現在の文字数：{n}',
      'prompt.titleDraft': '保存後に有効になるプロンプト',
      'prompt.summaryDraft': '{n} 文字 · 未保存',
      'prompt.invalid': '次の項目は検証に通らず、このプレビューに含まれていません：{fields}',
      'common.listSep': '、',
      'toast.saveFailed': '❌ 保存に失敗しました。設定を確認してください',
      'toast.fieldIgnored': 'サーバーがこの項目を受け付けませんでした（dsh web の再起動が必要かもしれません）',
      'trail.enable': '入力欄の光の軌跡を有効にする',
      'field.runIndicator': 'サイドバーの光の軌跡を有効にする',
      'field.runShape': '形',
      'runShape.ring': '全周リング',
      'runShape.arc': '円弧',
      'runShape.spark': '四つ星',
      'runShape.dot': 'ドット',
      'hint.runIndicator': 'セッションの実行中は、サイドバーの行に流れる枠線・淡い背景・太字のタイトルが付きます。色と速さは光跡の設定に従います。オフにするとホスト本来の表示に戻ります。',
      'trail.color': '光の軌跡の色',
      'trail.speed': '流れる速さ',
      'trail.speed.slow': '遅い',
      'trail.speed.normal': '標準',
      'trail.speed.fast': '速い',
      'trail.width': '光の軌跡の太さ',
      'trail.width.thin': '細い',
      'trail.width.normal': '標準',
      'trail.width.thick': '太い',
      'trail.appearance': '光跡の色と速さ',
      'hint.trailShared': '入力欄とサイドバーはこの色と速さを共有します。',
      'runPreview.on': 'オン',
      'runPreview.off': 'オフ',
      'runPreview.title': 'ログイン処理の見直し',
      'runPreview.hint': 'イメージ図：左がオフ、右がオン。上のスイッチには連動しません',
      'trail.preview': '表示例',
      'trail.previewText': 'Agent が返答している間、入力欄の枠に光の軌跡が流れます',
      'hint.trail': 'Agent が返信している間、入力欄の枠に沿って光の軌跡が流れます。色見本を押すか、カラーピッカーを使うか、16 進数の色（例：#679EFE）を直接入力してください。',
      'field.languageUseUi': 'インターフェース言語を使う（{language}）',
      'hint.languageUseUi': '出力言語を現在のインターフェース言語に合わせます。今回だけで、あとから手動で切り替えられます。',
      'personas.instructionsLangNote': '指令の本文は出力言語で表示されます（現在：{language}）'
    }

    // es 词典：本仓库自行翻译（0.16.0）。键集与键序必须与 zh 完全一致（verify-client
    // 逐键比对）。术语：Sesión / Espacio de trabajo / Preajuste / Subagente；
    // «人设» → «persona»（término de producto, no la persona humana）。
    const es = {
      'nav.label': 'Personalización',
      'nav.panelLabel': 'Resumen de personas de Soul',
      'settings.title': 'Ajustes de personalización',
      'accordion.filled': 'campos completados',
      'accordion.empty': 'sin completar',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': 'Error al cargar',
      'accordion.personas': 'preajustes',
      'accordion.on': 'activado',
      'accordion.off': 'desactivado',
      'toggle.enabled': 'Activar la personalización',
      'quick.enable': 'Activar personalización',
      'quick.disable': 'Desactivar personalización',
      'quick.statusEnabled': 'Personalización activada',
      'quick.custom': 'Personalizado',
      'quick.statusDisabled': 'Personalización desactivada',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': 'No se pudo guardar; inténtalo de nuevo',
      'group.aboutYou': 'Sobre ti',
      'field.nickname': 'Apodo',
      'hint.nickname': 'El nombre con el que el agente se dirige a ti en las respuestas.',
      'field.nicknamePlaceholder': 'Escribe tu apodo y las respuestas te llamarán así',
      'field.occupation': 'Profesión',
      'hint.occupation': 'Ayuda al agente a situar tu perfil técnico y el enfoque de tus preguntas.',
      'field.occupationPlaceholder': 'p. ej.: ingeniero de software, estudiante, product manager',
      'field.bio': 'Autodescripción',
      'hint.bio': 'Una línea de contexto para que las respuestas encajen mejor con tu situación.',
      'field.bioPlaceholder': 'Preséntate brevemente para que las respuestas encajen con tu contexto',
      'group.traits': 'Rasgos',
      'traits.scopeNote': 'Los rasgos guardados aquí no se aplican a espacios de trabajo ni directorios con una persona vinculada.',
      'traits.scopeNoteMore': 'Prioridad: ajuste por sesión > vínculo de espacio de trabajo > vínculo de directorio > ajustes globales. Un vínculo es una sustitución parcial: solo toma los campos que declara esa persona. «Sobre ti» (apodo, profesión y autodescripción) queda fuera de los vínculos y siempre usa los valores de aquí.',
      'field.style': 'Estilo y tono de respuesta',
      'hint.style': 'Define el estilo y el tono con que el agente te responde; no afecta a la funcionalidad.',
      'field.headingLists': 'Títulos y listas',
      'hint.headingLists': 'Controla cuánto usa títulos y listas en las respuestas.',
      'field.emoji': 'Emoji',
      'hint.emoji': 'Controla cuánto usa emojis en las respuestas.',
      'field.tables': 'Tablas',
      'hint.tables': 'Controla cuánto usa tablas en las respuestas.',
      'field.warmth': 'Cercanía',
      'hint.warmth': 'Controla lo cálido y cercano que suenan las respuestas.',
      'field.enthusiasm': 'Entusiasmo',
      'hint.enthusiasm': 'Controla lo enérgico y animado que suenan las respuestas.',
      'field.replyLength': 'Longitud de respuesta',
      'field.activePersonaName': 'Último preajuste usado',
      'hint.replyLength': 'Controla la extensión de las respuestas; «Equilibrado» no añade restricciones y lo decide el agente.',
      'field.language': 'Idioma de salida',
      'hint.language': 'Interruptor global: decide el idioma de las respuestas y de los prompts. No es un rasgo de la persona ni forma parte de los preajustes.',
      'field.instructions': 'Instrucciones personalizadas',
      'hint.instructions': 'Añade requisitos de rol, costumbres u otras preferencias; evita repetir el estilo configurado arriba.',
      'field.instructionsPlaceholder': 'Escribe instrucciones personalizadas: otros comportamientos, estilos de respuesta, tono, etc.',
      'group.personas': 'Preajustes de persona',
      'personas.save': 'Guardar la configuración actual como preajuste',
      'personas.saveAs': 'Guardar como preajuste global…',
      'personas.updateTo': 'Actualizar el preajuste global',
      'personas.updateNone': 'Aún no hay preajustes propios que actualizar. Los integrados no se pueden modificar.',
      'personas.updateCovers': 'Escribirá en el preajuste elegido los campos de persona distintos de «Sobre ti» (estilo, rasgos, longitud, instrucciones).',
      'personas.updateExcludes': 'No incluye apodo, profesión ni autodescripción: no forman parte de los preajustes.',
      'notice.personaUpdated': 'Preajuste «{name}» actualizado.',
      'personas.saveNameLabel': 'Nombre del nuevo preajuste',
      'personas.artLabel': 'Ilustración (opcional)',
      'personas.artReplace': 'Cambiar imagen',
      'personas.artClear': 'Quitar ilustración',
      'personas.artUpdated': 'Ilustración actualizada',
      'personas.artCleared': 'Se restauró la ilustración predeterminada',
      'personas.artNone': 'Sin seleccionar',
      'personas.artRemove': 'Quitar',
      'personas.artHint': 'PNG / JPEG / WebP, preferiblemente cuadrada, hasta 1,5 MB.',
      'personas.artPromptCopy': 'Copiar prompt de imagen',
      'personas.artPromptDone': 'Copiado',
      'personas.artPromptShort': 'Prompt',
      'personas.artPromptCopied': 'Prompt copiado: pégalo en tu generador de imágenes',
      'personas.artPromptFailed': 'No se pudo copiar el prompt',
      'personas.artPromptManualTitle': 'Copiar el prompt manualmente',
      'personas.artPromptManual': 'El navegador bloqueó la copia automática. El texto de abajo ya está seleccionado: pulsa Ctrl+C (⌘C en Mac).',
      'personas.artTooLarge': 'La imagen supera 1,5 MB',
      'personas.artUnsupported': 'No se pudo abrir la imagen: conviértela antes a PNG / JPEG / WebP.',
      'personas.artType': 'Solo se admiten PNG / JPEG / WebP',
      'personas.artReadFailed': 'No se pudo leer la imagen',
      'personas.artUploadFailed': 'La ilustración no se subió (el preajuste sí se guardó)',
      'personas.saveConfirm': 'Guardar',
      'personas.saveCovers': 'Se guardará: estilo y tono, rasgos, longitud de respuesta, idioma de salida, instrucciones personalizadas',
      'personas.saveExcludes': 'No incluye: apodo, profesión ni autodescripción (forman parte de «Sobre ti» y los preajustes no los tocan)',
      'personas.saveDraftWarn': 'Hay ediciones sin guardar en el formulario: al guardar el preajuste, el formulario vuelve a los ajustes guardados y esas ediciones se pierden.',
      'personas.confirmDeleteShort': '¿Confirmar borrado?',
      // —— 卡背（详情面）——
      'personas.details': 'Detalles',
      'personas.flipBack': 'Volver',
      'personas.dims': 'Dimensiones de la persona',
      'personas.customInstructions': 'Instrucciones personalizadas',
      'personas.dimDefault': 'Predeterminado',
      'personas.noCustomInstructions': 'Esta persona no tiene instrucciones personalizadas',
      'personas.savePlaceholder': 'Nombre del preajuste (1-30 caracteres)',
      'personas.use': 'Usar (global)',
      'personas.active': 'En uso',
      'personas.delete': 'Borrar',
      'personas.prev': 'Preajuste anterior',
      'personas.next': 'Preajuste siguiente',
      'personas.confirmDelete': '¿Borrar el preajuste «{name}»?',
      'personas.empty': 'Aún no hay preajustes; guarda la configuración actual para cambiar con un clic',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'No se pudieron cargar los preajustes: {reason}',
      'personas.builtin': 'Integrado',
      'personas.drift': 'La configuración actual no coincide con ningún preajuste.',
      'personas.driftAction': 'Guardar como preajuste nuevo',
      'personas.hint': 'Los preajustes solo contienen la persona del agente; tu apodo y tu autodescripción no cambian al cambiar de preajuste.',
      'personas.hintDetail': 'Un preajuste incluye estilo, rasgos (títulos y listas / emoji / tablas / cercanía / entusiasmo), longitud de respuesta, idioma de salida e instrucciones personalizadas; no incluye el apodo, la profesión ni la autodescripción de «Sobre ti». Los preajustes integrados vienen con el plugin y no se pueden borrar.',
      'style.professional': 'Profesional y riguroso',
      'style.casual': 'Relajado y natural',
      'style.humorous': 'Con humor',
      'style.roast': 'Mordaz',
      'style.efficient': 'Eficiente y directo',
      'trait.headingLists.default': 'Predeterminado',
      'trait.headingLists.more': 'Más (formato claro, títulos y listas)',
      'trait.headingLists.less': 'Menos (más texto en párrafos)',
      'trait.emoji.default': 'Predeterminado',
      'trait.emoji.more': 'Más (uso frecuente de emojis)',
      'trait.emoji.less': 'Menos (emojis al mínimo)',
      'trait.tables.default': 'Predeterminado',
      'trait.tables.more': 'Más (tablas para comparar y para varios campos)',
      'trait.tables.less': 'Menos (sin tablas; listas o párrafos)',
      'trait.warmth.default': 'Predeterminado',
      'trait.warmth.more': 'Más (más cálido y cercano)',
      'trait.warmth.less': 'Menos (más profesional y factual)',
      'trait.enthusiasm.default': 'Predeterminado',
      'trait.enthusiasm.more': 'Más (más enérgico y animado)',
      'trait.enthusiasm.less': 'Menos (más sereno y calmado)',
      'trait.replyLength.concise': 'Conciso (solo lo esencial, sin desarrollar)',
      'trait.replyLength.normal': 'Equilibrado (sin restricciones extra)',
      'trait.replyLength.detailed': 'Detallado (desarrolla contexto y razonamiento)',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': 'Conciso',
      'meta.replyLength.detailed': 'Detallado',
      'meta.headingLists.more': 'Más listas',
      'meta.headingLists.less': 'Menos listas',
      'meta.emoji.more': 'Más emoji',
      'meta.emoji.less': 'Menos emoji',
      'meta.tables.more': 'Más tablas',
      'meta.tables.less': 'Menos tablas',
      'meta.warmth.more': 'Más cercano',
      'meta.warmth.less': 'Más formal',
      'meta.enthusiasm.more': 'Más animado',
      'meta.enthusiasm.less': 'Más sereno',
      'meta.language.zh': 'Chino',
      'meta.language.en': 'Inglés',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': 'Vínculos de espacios de trabajo',
      'bindings.hint': 'Un vínculo recuerda un directorio, no una sesión: las sesiones abiertas en ese directorio (y sus subdirectorios) usan esta persona automáticamente. Se aplica de inmediato a las sesiones activas; los demás directorios no se ven afectados.',
      // 当前会话目录卡
      'bindings.currentTitle': 'Directorio de la sesión actual',
      'bindings.noSession': 'No hay ninguna sesión activa, así que no hay «qué se está usando» que mostrar.',
      'bindings.noCwd': 'Esta sesión no tiene directorio de trabajo, así que ningún vínculo coincide: usará la configuración global.',
      'bindings.effective': 'Persona efectiva',
      'bindings.source': 'Origen',
      'bindings.sourceGlobal': 'Configuración global (rige los directorios sin vínculo)',
      'bindings.sourceInherited': '{dir} (heredado del directorio superior)',
      'bindings.choose': 'Elegir directorio…',
      'bindings.manualLabel': 'Ruta del directorio',
      'bindings.manualPlaceholder': 'Pega una ruta absoluta, p. ej. D:\\proyecto-a',
      'bindings.bindDir': 'Usar (directorio)',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': 'Escribe un directorio o pulsa «Elegir directorio…».',
      'bindings.bound': 'Vinculado: {dir} → {name}',
      'bindings.unbound': 'Vínculo eliminado: {dir}',
      'bindings.unbindMissing': 'Este vínculo ya no está en la lista (quizá se borró en otro sitio); recarga la página.',
      'bindings.pickerUnavailable': 'Esta conexión no puede abrir el selector de directorios del sistema; pega la ruta a mano.',
      'bindings.moreSessions': '{count} sesiones activas más',
      // 绑定列表
      'bindings.listTitle': 'Directorios vinculados',
      'bindings.loading': 'Cargando...',
      'bindings.loadFailed': 'No se pudieron leer los vínculos: {reason}',
      'bindings.empty': 'Todavía no hay ningún directorio vinculado.',
      'bindings.count': '{count} en total · máximo {max}',
      'bindings.here': 'Directorio actual',
      'bindings.persona': 'Persona usada',
      'bindings.unbind': 'Desvincular',
      'bindings.unbindArmed': '¿Confirmar?',
      'bindings.invalid': 'La persona «{name}» ya no existe',
      'bindings.invalidHint': 'Este vínculo no se aplicará; cámbialo o desvincúlalo.',
      'bindings.dropped': 'Se ignoraron {count} líneas no válidas.',
      'bindings.warning': 'La tabla de vínculos puede estar incompleta: {reason}',
      'bindings.maxPath': 'Límite de ruta: {max} caracteres.',
      'bindings.fallback': 'Los directorios sin vínculo usan la configuración global',
      'bindings.change': 'Cambiar',
      // —— 会话级人设（0.9.0-d）——
      'session.tabLabel': 'Persona',
      'session.title': 'Persona de esta sesión',
      'session.current': 'En vigor',
      'session.workspace': 'Espacio de trabajo',
      'session.workspaceUnknown': 'No pertenece a ningún espacio de trabajo',
      'session.source.global': 'Configuración global',
      'session.source.workspace': 'Espacio de trabajo «{name}»',
      'session.source.directory': 'Vínculo de directorio',
      'session.source.session': 'Sustitución temporal de esta sesión',
      'session.noPersona': 'Personalizado (no coincide con ningún preajuste)',
      'session.overrideTitle': 'Cambiar temporalmente',
      'session.overrideHint': 'Solo afecta a esta sesión; las nuevas siguen el espacio de trabajo o la configuración global.',
      'session.pickPersona': 'Cambiar a un preajuste…',
      'session.customOverrides': 'Campos personalizados',
      'session.clear': 'Quitar la persona temporal de esta sesión',
      'session.cleared': 'Se quitó la persona temporal; ahora sigue la configuración superior.',
      'session.applied': 'Esta sesión usa ahora «{name}».',
      'session.loading': 'Cargando...',
      'session.loadFailed': 'No se pudo leer la persona de esta sesión: {reason}',
      'session.applyFailed': 'Error al aplicar: {reason}',
      'session.noOverrides': 'No hay sustituciones temporales.',
      'session.badge': 'Con sustitución',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': 'Sustitución de esta sesión',
      'quick.scopeWorkspace': 'Espacio de trabajo «{name}»',
      'quick.scopeDirectory': 'Vínculo de directorio',
      'quick.scopeGlobal': 'Configuración global',
      'quick.scopeUnknown': 'Estado de la sesión desconocido',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': 'Global',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': 'Usar (esta sesión)',
      'session.pickHint': 'Pulsa una tarjeta de la izquierda para ver aquí su persona completa.',
      'session.chipInUse': 'En uso',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': 'Persona del espacio de trabajo',
      'workspaces.count': '{bound} / {total} vinculados',
      'workspaces.hint': 'La persona de un espacio de trabajo solo afecta a sus sesiones; las que no tienen vínculo usan la configuración global.',
      'workspaces.unbound': 'Sin vínculo',
      'workspaces.bind': 'Usar (espacio de trabajo)',
      'workspaces.rebind': 'Cambiar vínculo',
      'workspaces.unbind': 'Desvincular',
      'workspaces.unbindArmed': '¿Confirmar?',
      'workspaces.empty': 'Aún no hay espacios de trabajo. Añade uno en la barra lateral y vuelve aquí para configurar su persona.',
      'workspaces.loading': 'Cargando...',
      'workspaces.loadFailed': 'No se pudieron leer los espacios de trabajo: {reason}',
      'workspaces.serverProblem': 'Servicio del host no disponible: {reason}',
      'workspaces.invalid': 'La persona «{name}» ya no existe',
      'workspaces.invalidHint': 'Este vínculo no se aplicará; cámbialo o desvincúlalo.',
      'workspaces.applied': '«{name}» vinculada a «{title}».',
      'workspaces.unbindDone': 'Se desvinculó la persona de «{title}».',
      'workspaces.applyFailed': 'Error al aplicar: {reason}',
      'workspaces.pickPersona': 'Elegir persona',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': 'Sustituciones por sesión',
      'sessions.hint': 'Personas cambiadas temporalmente en una sesión. Cuando la sesión desaparece se observa 30 días y, si no vuelve, se limpia.',
      'sessions.scanning': 'Comprobando…',
      'sessions.scanFailed': 'No se pudo completar la comprobación: {reason}',
      'sessions.scanIncomplete': 'El host no ofreció la lista de sesiones, así que no se decide nada: «no visto» no es «borrado».',
      'sessions.summary': '{total} en total · en observación {markable} · limpiables {collectable} · dañados {quarantine}',
      'sessions.collect': 'Limpiar los limpiables',
      'sessions.collectArmed': '¿Limpiar {count} elementos?',
      'sessions.collected': 'Se limpiaron {count} elementos.',
      'sessions.nothing': 'No hay nada que limpiar.',
      'sessions.previewHint': 'La vista previa no borra nada; solo se limpia tras confirmar.',
      'group.tool': 'Interacción e interfaz',
      'field.toolConfirm': 'Confirmar los cambios de persona',
      'field.quoteAsContext': 'Usar citas como contexto',
      'hint.quoteAsContext': 'Desactivado por defecto. DSH ya incluye «Cita de mensaje» (selecciona texto en una respuesta → Citar: se inserta en el campo de entrada como bloque visible y editable), así que conviene usar esa función. Si activas esta opción, la cita no entra en tu mensaje: viaja como contexto de ejecución con la siguiente petición.',
      'field.showOverviewInSidebar': 'Mostrar el resumen de personas en la barra lateral',
      'hint.showOverviewInSidebar': 'Desactivado por defecto para no ocupar sitio en la barra lateral; al activarlo aparece el icono. También puedes abrir el resumen desde la página de detalles del plugin.',
      'action.openOverview': 'Abrir el resumen de personas',
      'field.showQuickToggle': 'Mostrar el interruptor rápido del campo de entrada',
      'field.subagentInheritPersona': 'Los subagentes heredan la persona',
      'hint.subagentInheritPersona': 'Los subagentes son ayudantes a los que encargas trabajo, no interlocutores. Por defecto heredan tu persona actual; si lo desactivas, no llevan ningún carácter ni forma de dirigirse a ti y trabajan solo según la tarea.',
      'field.subagentPersona': 'Persona predeterminada de los subagentes',
      'hint.subagentPersona': 'Sin herencia, los subagentes no llevan persona por defecto; elige aquí un preajuste si quieres que todos compartan uno.',
      'option.subagentPersonaNone': 'Ninguna (sin persona)',
      'hint.showQuickToggle': 'El botón «Personalización activada» a la izquierda del campo de entrada permite activarla o desactivarla sin abrir los ajustes. Si lo ocultas, solo se cambia desde los ajustes.',
      'hint.overviewEntry': 'Abre el panel de resumen de personas desde la página de detalles del plugin: aunque desactives la entrada de la barra lateral, aquí siempre está disponible.',
      'quote.actionFloat': 'Citar este fragmento',
      'quote.sentBadge': '{count} fragmentos citados',
      'quote.sentItem': 'Cita {index}: {text}',
      'quote.queueMark': 'Con cita',
      'quote.queueMarkHint': 'Este mensaje en cola llevará la cita actual al enviarse',
      'quote.actionHint': 'Selecciona texto de una respuesta y pulsa aquí para enviarlo como contexto con la siguiente petición',
      'quote.dockTitle': 'Citas ({count})',
      'quote.clear': 'Vaciar',
      'quote.remove': 'Quitar esta cita',
      'hint.toolConfirm': 'Al activarlo, los cambios de persona del agente pasan por la aprobación del anfitrión (permitir una vez / rechazar). Si el canal no está disponible, aparece una propuesta sobre el campo de entrada que no se aplica hasta que la confirmes.',
      'hint.toolConfirmDisabled': 'El canal de aprobación está desactivado en esta sesión, así que no aparece el panel. Los cambios del agente llegan como propuesta sobre el campo de entrada.',
      'proposal.title': 'El agente propone cambiar la persona',
      'proposal.note': 'No se aplica hasta que lo confirmes',
      'proposal.allow': 'Permitir una vez',
      'proposal.reject': 'Rechazar',
      'proposal.gone': 'Esta propuesta ya fue gestionada',
      // —— 变更记录（0.8.0）——
      'group.history': 'Historial de cambios',
      'history.empty': 'Todavía no hay cambios registrados.',
      'history.loading': 'Cargando...',
      'history.loadFailed': 'No se pudo leer el historial: {reason}',
      'history.summary': 'Últimos {count} · máximo {max}',
      'history.prev': 'Anterior',
      'history.next': 'Siguiente',
      'history.pageInfo': 'Página {page} de {total} · {count} en total',
      'history.clear': 'Vaciar el historial',
      'history.filterSource': 'Filtrar por origen',
      'history.filterAll': 'Todos los orígenes',
      'history.export': 'Exportar historial',
      'history.exported': 'Se exportaron {count} registros de cambios',
      'history.exportFailed': 'No se pudo exportar el historial: {reason}',
      'history.filteredSummary': '{count} de {total} tras filtrar',
      'history.filterClear': 'Quitar filtro',
      'history.clearAll': 'Borrar todo el historial',
      'history.clearAllArmed': '¿Borrar los {total} registros? (no solo los {count} filtrados)',
      'history.filterAction': 'Filtrar por acción',
      'history.filterAllActions': 'Todas las acciones',
      'history.action.save': 'Guardar ajustes',
      'history.action.reset': 'Restablecer valores',
      'history.action.use': 'Aplicar preset',
      'history.action.savePreset': 'Guardar preset',
      'history.action.deletePreset': 'Eliminar preset',
      'history.action.restorePreset': 'Restaurar preset',
      'history.action.rollback': 'Deshacer',
      'history.action.nickname': 'Cambiar apodo',
      'history.action.enable': 'Activar',
      'history.action.disable': 'Desactivar',
      'history.action.set': 'Establecer campo',
      'history.action.confirm': 'Confirmar',
      'history.action.setPersona': 'Configurar persona',
      'history.action.import': 'Importar presets',
      'history.action.update': 'Actualizar',
      'history.clearArmed': '¿Confirmar?',
      'history.clearDone': 'Se vaciaron {count} cambios del historial.',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**（连同它之后的）
      'history.restore': 'Deshacer este cambio',
      'history.restoreArmed': '¿Deshacer?',
      'history.restoreDone': 'Se deshicieron {count} cambios.',
      'history.restoreUnchanged': 'Antes de deshacer, estos cambios ya habían sido revertidos por cambios posteriores.',
      'history.restorePreset': 'Restaurar este preajuste',
      'history.restorePresetDone': 'Preajuste «{name}» restaurado.',
      'history.restorePresetSkipped': 'No se restauró «{name}»: {reason}',
      'history.skip.exists': 'Ya existe un preajuste con ese nombre',
      'history.skip.builtin': 'Es un preajuste integrado',
      'history.skip.invalid-name': 'Nombre no válido',
      'history.restoreSkippedNote': 'Se restauraron {count}; {skipped} no se restauraron.',
      'history.diverged': 'El historial no coincide con la configuración actual, así que no se puede deshacer. Puede que alguien haya editado el archivo a mano.',
      'history.warning': 'El historial puede estar incompleto: {reason}',
      'history.footer': 'Deshace cambios de configuración de persona, preajustes y vinculaciones de espacios de trabajo.',
      'history.fields': 'Afecta a {fields}',
      'history.field.from': 'Antes',
      'history.field.to': 'Después',
      'history.personasAdded': 'Preajustes añadidos {names}',
      'history.personasRemoved': 'Preajustes borrados {names}',
      'history.personasUpdated': 'Preajustes sobrescritos {names}',
      'history.workspacesBound': 'Espacio de trabajo vinculado {names}',
      'history.workspacesUnbound': 'Espacio de trabajo desvinculado {names}',
      'history.workspacesRebound': 'Vinculación del espacio de trabajo cambiada {names}',
      'transfer.title': 'Migrar preajustes',
      'transfer.hint': 'Solo migra preajustes propios (no «Sobre ti» ni la configuración activa). La importación solo añade, no sobrescribe nombres repetidos y se puede deshacer en el historial.',
      'transfer.export': 'Exportar paquete de preajustes',
      'transfer.import': 'Importar paquete de preajustes',
      'transfer.exported': 'Se exportaron {count} preajustes propios',
      'transfer.imported': 'Se añadieron {added} preajustes; se omitieron {skipped} por nombre repetido o contenido idéntico',
      'transfer.failed': 'Falló la operación con el paquete de preajustes: {reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      'history.labelSuffix': ': {label}',
      'history.source.web': 'Guardado desde la web',
      'history.source.command': 'Comando de barra',
      'history.source.tool': 'Herramienta del agente',
      'history.source.service': 'Llamada del plugin',
      'history.source.persona': 'Aplicar preajuste',
      'history.source.rollback': 'Deshacer',
      'history.source.restorePersona': 'Restaurar preajuste',
      'history.source.import': 'Importar preajustes',
      'history.field.personaRef': 'Preajuste vinculado',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      'history.summaryCount': 'Últimos {count}',
      'history.entryHint': 'Los cambios se pueden deshacer',
      'history.entryHintMore': 'El historial está en la página de detalles del plugin (Gestor de plugins → Instalados → dsh-soul): allí se deshace un cambio y todos los posteriores, se restauran preajustes borrados y se vacía el historial.',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': 'Entradas conservadas',
      'history.maxEntriesHint': 'Cuántas entradas guarda el historial. Al superarlo se descartan las más antiguas; cuantas más, más se puede deshacer.',
      'history.maxEntriesDefault': '{count} entradas (predeterminado)',
      'history.maxEntriesOption': '{count} entradas',
      'history.maxEntriesSaved': 'Se conservan {count} entradas.',
      'history.timeJustNow': 'ahora mismo',
      'history.timeMinutes': 'hace {count} min',
      'history.timeHours': 'hace {count} h',
      'history.timeDays': 'hace {count} días',
      // 空值必须显式画出来：留空会被读成「渲染坏了」
      'history.valueEmpty': '(vacío)',
      'history.emptyFields': 'Sin campos modificados',
      // 分区保存：按钮文字点名存的是哪一区
      'button.saveAbout': 'Guardar «Sobre ti»',
      'button.saveTraits': 'Guardar rasgos',
      'notice.savedAbout': '«Sobre ti» guardado.',
      'notice.savedTraits': '«Rasgos» guardados.',
      'group.advanced': 'Opciones avanzadas',
      'hint.immediateApply': 'Los cambios de este grupo se aplican al momento; no hace falta guardar.',
      'hint.needsSave': 'Requiere guardar',
      'hint.immediate': 'Se aplica al instante',
      'hint.reset': 'Restablece de una vez todos los campos de persona e interfaz a los valores predeterminados y los escribe de inmediato.',
      'reset.confirmTitle': '¿Restablecer los valores predeterminados?',
      'reset.confirmBody': 'Volverán a los valores predeterminados «Sobre ti», «Rasgos» e «Interacción e interfaz».',
      'reset.confirmKeeps': 'La biblioteca de preajustes y el historial de sesiones no se ven afectados.',
      'reset.confirmDraft': 'Hay ediciones sin guardar: el restablecimiento solo cambia la configuración guardada; esas ediciones siguen en el formulario.',
      'reset.confirmButton': 'Restablecer',
      'status.unsavedShort': 'Sin guardar',
      'trail.colorInvalid': 'El color debe ser hexadecimal de 6 dígitos (p. ej. #679EFE); no se ha guardado.',
      'button.saving': 'Guardando...',
      'button.cancel': 'Cancelar',
      'button.reset': 'Restablecer',
      'status.loading': 'Cargando...',
      'status.unsaved': 'Hay cambios sin guardar',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      'notice.saved': 'Ajustes guardados.',
      'notice.noChanges': 'No hay cambios en la configuración.',
      'notice.reset': 'Restablecido a los valores predeterminados.',
      'notice.resetRecovered': 'Restablecido (la configuración dañada se guardó como copia).',
      'notice.personaSaved': 'Preajuste «{name}» guardado.',
      'notice.personaSavedAndApplied': 'Preajuste «{name}» guardado y aplicado.',
      'personas.applyAfterSave': 'Aplicar al guardar',
      'sidebar.personaTip': 'Persona: {name}',
      'sidebar.personaRow': 'Persona',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Resumen de personas de Soul',
      'ov.current': 'En vigor',
      'ov.global': 'Configuración global',
      'ov.managePersonas': 'Gestionar preajustes',
      'ov.workspaces': 'Vínculos de espacios de trabajo',
      'ov.wsCount': '{count} espacios de trabajo · por actividad reciente',
      'ov.openDetail': 'Abrir la página de detalles del plugin',
      'ov.inheritGlobal': 'Seguir la global',
      'ov.invalid': 'La persona «{name}» ya no existe',
      'ov.fix': 'Reparar',
      'ov.fixTitle': 'Elige una persona para volver a vincular',
      'ov.rebindPick': 'Vincular a:',
      'ov.switch': 'Usar (global) ▾',
      'ov.switchClose': 'Cerrar ▴',
      'ov.switchTitle': 'Cambiar la persona global',
      'ov.switchPick': 'Cambiar a:',
      'ov.rebindNoPresets': 'No hay personas disponibles',
      'ov.sessionsCount': '{count} sesiones',
      'ov.presets': 'Biblioteca de preajustes',
      'ov.customGroup': 'Propios ({count})',
      'ov.builtinGroup': 'Integrados ({count})',
      'ov.saveAs': 'Guardar como preajuste…',
      'ov.manage': 'Gestionar',
      'ov.loading': 'Cargando…',
      'ov.loadFailed': 'No se pudo leer el resumen: {reason}',
      'ov.emptyWorkspaces': 'El host no devolvió ningún espacio de trabajo.',
      'ov.sessionOverride': 'Sustitución de esta sesión',
      'ov.sessionFollowWs': 'Seguir el espacio de trabajo',
      'ov.sessionFollowUpper': 'Seguir la configuración superior',
      'ov.source.workspace': 'Sustitución del espacio de trabajo',
      'ov.source.directory': 'Vinculación de directorio',
      'ov.source.global': 'Sigue la configuración global',
      'ov.fieldSources': 'Origen de los campos',
      'ov.untitledSession': '(sesión sin título)',
      'ov.blankSession': '(sesión vacía · sin conversación)',
      'ov.showBlank': 'Mostrar {count} sesiones vacías',
      'ov.hideBlank': 'Ocultar {count} sesiones vacías',
      'ov.unassigned': 'Sesiones sin espacio de trabajo',
      'ov.noteActivity': 'Solo se listan sesiones activas (límite de agents.list() del host). El número de sesiones de cada espacio de trabajo viene del registro y puede incluir sesiones no abiertas.',
      'ov.noteActivityUnknown': 'No se puede leer la hora de las sesiones; el orden por actividad no está disponible.',
      'ov.noteInvalid': '«Reparar» en un vínculo inválido abre la página de detalles del plugin, donde se puede vincular a una persona válida.',
      'ov.justNow': 'ahora mismo',
      'ov.minutesAgo': 'hace {n} min',
      'ov.hoursAgo': 'hace {n} h',
      'ov.daysAgo': 'hace {n} días',
      'ov.neverActive': 'Sin sesiones',
      'ov.customName': 'Personalizado',
      'ov.moreSessions': '{count} sesiones anteriores más',
      'ov.openSessionTitle': 'Abrir esta sesión en la vista principal',
      'ov.openNoService': 'No se puede ir: esta conexión no obtiene el servicio de espacios de trabajo',
      'ov.openFailed': 'No se pudo abrir la sesión: {reason}',
      'ov.openErrorDismiss': 'Cerrar aviso',
      'ov.gcTitle': 'Mantenimiento de sustituciones por sesión',
      'ov.gcCheck': 'Comprobar',
      'ov.gcRecheck': 'Volver a comprobar',
      'ov.presetsHint': 'Los preajustes se añaden, editan y borran en «Ajustes → Personalización → Preajustes de persona».',
      'ov.filterArchivedMissing': 'No se puede leer el estado de archivo; pueden aparecer sesiones archivadas.',
      'ov.filterChildrenMissing': 'No se puede leer la información de subagentes; pueden aparecer sesiones de más.',
      'ov.countMatchesSidebar': 'Solo sesiones visibles en la barra lateral (excluye archivadas y de subagentes).',
      'ov.noteActivityHint': 'Despliega para ver las sesiones activas del espacio de trabajo.',
      'personas.applyAfterSaveHint': 'Si no lo marcas, la configuración actual no cambia (el formulario vuelve a lo guardado)',
      'notice.personaUsed': 'Preajuste «{name}» aplicado.',
      'notice.personaUnchanged': 'El preajuste coincide con la configuración actual.',
      'notice.personaDeleted': 'Preajuste «{name}» borrado.',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ Ajustes guardados',
      'toast.noChanges': '✅ Sin cambios',
      'toast.reset': '✅ Restablecido',
      'toast.resetRecovered': '✅ Restablecido (configuración dañada respaldada)',
      'toast.resetFailed': '❌ Error al restablecer',
      'toast.personaSaved': '✅ Preajuste guardado',
      'toast.personaUsed': '✅ Preajuste aplicado',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ Preajuste aplicado en parte; se omitieron campos con valores no válidos: {fields}',
      'toast.personaUnchanged': 'ℹ El preajuste coincide con la configuración',
      'toast.personaDeleted': '✅ Preajuste borrado',
      'prompt.title': 'Prompt vigente',
      'prompt.summaryEnabled': 'activado',
      'prompt.summaryDisabled': 'desactivado',
      'prompt.summaryChars': '{n} caracteres',
      'prompt.loading': 'Cargando el prompt...',
      'prompt.empty': '(personalización desactivada; el prompt está vacío)',
      'prompt.chars': 'Caracteres actuales: {n}',
      'prompt.titleDraft': 'Prompt que se aplicará al guardar',
      'prompt.summaryDraft': '{n} caracteres · sin guardar',
      'prompt.invalid': 'Estos campos no pasaron la validación y no se incluyen en la vista previa: {fields}',
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Error al guardar; revisa la configuración',
      'toast.fieldIgnored': 'El servidor no aceptó este campo (puede que haya que reiniciar dsh web)',
      'trail.enable': 'Activar la estela luminosa del campo de entrada',
      'field.runIndicator': 'Activar la estela luminosa de la barra lateral',
      'field.runShape': 'Forma',
      'runShape.ring': 'Anillo completo',
      'runShape.arc': 'Arco',
      'runShape.spark': 'Estrella de cuatro puntas',
      'runShape.dot': 'Punto',
      'hint.runIndicator': 'Mientras una sesión se ejecuta, su fila muestra un borde en movimiento, un fondo tenue y el título en negrita; el color y la velocidad siguen los ajustes del trazo. Al desactivarlo, todo vuelve al aspecto original del host.',
      'trail.color': 'Color de la estela',
      'trail.speed': 'Velocidad',
      'trail.speed.slow': 'Lenta',
      'trail.speed.normal': 'Media',
      'trail.speed.fast': 'Rápida',
      'trail.width': 'Grosor de la estela',
      'trail.width.thin': 'Fino',
      'trail.width.normal': 'Medio',
      'trail.width.thick': 'Grueso',
      'trail.appearance': 'Color y velocidad del trazo',
      'hint.trailShared': 'El cuadro de texto y la barra lateral comparten este color y esta velocidad.',
      'runPreview.on': 'Activado',
      'runPreview.off': 'Desactivado',
      'runPreview.title': 'Revisar el flujo de acceso',
      'runPreview.hint': 'Solo ilustración: izquierda desactivado, derecha activado; no cambia con el interruptor de arriba',
      'trail.preview': 'Ejemplo',
      'trail.previewText': 'Mientras el agente responde, el borde del campo de entrada muestra una estela luminosa',
      'hint.trail': 'Mientras el agente responde, el borde del campo de entrada muestra una estela en movimiento. Pulsa una muestra de color, usa el cuentagotas o escribe un valor hexadecimal (p. ej. #679EFE).',
      'field.languageUseUi': 'Usar el idioma de la interfaz ({language})',
      'hint.languageUseUi': 'Fija el idioma de salida en el idioma actual de la interfaz. Solo cambia esta vez; después puedes cambiarlo a mano.',
      'personas.instructionsLangNote': 'El texto de las instrucciones sigue el idioma de salida (ahora: {language})'
    }

    // fr 词典：本仓库自行翻译（0.16.0）。键集与键序必须与 zh 完全一致（verify-client
    // 逐键比对）。术语：Session / Espace de travail / Préréglage / Sous-agent ;
    // «人设» → «persona»（terme de produit, pas la personne humaine）。
    const fr = {
      'nav.label': 'Personnalisation',
      'nav.panelLabel': 'Résumé des personas de Soul',
      'settings.title': 'Réglages de personnalisation',
      'accordion.filled': 'champs remplis',
      'accordion.empty': 'non rempli',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': 'Échec du chargement',
      'accordion.personas': 'préréglages',
      'accordion.on': 'activé',
      'accordion.off': 'désactivé',
      'toggle.enabled': 'Activer la personnalisation',
      'quick.enable': 'Activer la personnalisation',
      'quick.disable': 'Désactiver la personnalisation',
      'quick.statusEnabled': 'Personnalisation activée',
      'quick.custom': 'Personnalisé',
      'quick.statusDisabled': 'Personnalisation désactivée',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': 'Échec de l’enregistrement ; réessaie',
      'group.aboutYou': 'À propos de toi',
      'field.nickname': 'Surnom',
      'hint.nickname': 'Le nom par lequel l’agent s’adresse à toi dans ses réponses.',
      'field.nicknamePlaceholder': 'Saisis ton surnom : les réponses t’appelleront ainsi',
      'field.occupation': 'Profession',
      'hint.occupation': 'Aide l’agent à situer ton profil technique et l’angle de tes questions.',
      'field.occupationPlaceholder': 'ex. : ingénieur logiciel, étudiant, chef de produit',
      'field.bio': 'Présentation',
      'hint.bio': 'Une ligne de contexte pour que les réponses collent mieux à ta situation.',
      'field.bioPlaceholder': 'Présente-toi brièvement pour des réponses mieux adaptées',
      'group.traits': 'Traits',
      'traits.scopeNote': 'Les traits enregistrés ici ne s’appliquent pas aux espaces de travail ni aux répertoires liés à une persona.',
      'traits.scopeNoteMore': 'Priorité : réglage par session > liaison d’espace de travail > liaison de répertoire > réglages globaux. Une liaison est un remplacement partiel : elle ne reprend que les champs déclarés par cette persona. « À propos de toi » (surnom, profession, présentation) reste hors des liaisons et utilise toujours les valeurs d’ici.',
      'field.style': 'Style et ton de réponse',
      'hint.style': 'Définit le style et le ton avec lesquels l’agent te répond ; sans effet sur les fonctionnalités.',
      'field.headingLists': 'Titres et listes',
      'hint.headingLists': 'Contrôle l’usage des titres et des listes dans les réponses.',
      'field.emoji': 'Emoji',
      'hint.emoji': 'Contrôle l’usage des emojis dans les réponses.',
      'field.tables': 'Tableaux',
      'hint.tables': 'Contrôle l’usage des tableaux dans les réponses.',
      'field.warmth': 'Chaleur',
      'hint.warmth': 'Contrôle le ton chaleureux et proche des réponses.',
      'field.enthusiasm': 'Enthousiasme',
      'hint.enthusiasm': 'Contrôle l’énergie et le dynamisme des réponses.',
      'field.replyLength': 'Longueur de réponse',
      'field.activePersonaName': 'Dernier préréglage utilisé',
      'hint.replyLength': 'Contrôle la longueur des réponses ; « Équilibré » n’ajoute aucune contrainte et laisse l’agent juger.',
      'field.language': 'Langue de sortie',
      'hint.language': 'Interrupteur global : détermine la langue des réponses et des prompts. Ce n’est pas un trait de la persona et cela ne fait pas partie des préréglages.',
      'field.instructions': 'Instructions personnalisées',
      'hint.instructions': 'Ajoute des exigences de rôle, des habitudes ou d’autres préférences ; évite de répéter le style réglé plus haut.',
      'field.instructionsPlaceholder': 'Saisis des instructions personnalisées : autres comportements, style de réponse, ton, etc.',
      'group.personas': 'Préréglages de persona',
      'personas.save': 'Enregistrer la configuration actuelle comme préréglage',
      'personas.saveAs': 'Enregistrer comme préréglage global…',
      'personas.updateTo': 'Mettre à jour le préréglage global',
      'personas.updateNone': 'Aucun préréglage personnel à mettre à jour. Les préréglages intégrés ne sont pas modifiables.',
      'personas.updateCovers': 'Écrira dans le préréglage choisi les champs de persona autres que « À propos de toi » (style, traits, longueur, instructions).',
      'personas.updateExcludes': 'N’inclut ni le surnom, ni la profession, ni la présentation : ils ne font pas partie des préréglages.',
      'notice.personaUpdated': 'Préréglage « {name} » mis à jour.',
      'personas.saveNameLabel': 'Nom du nouveau préréglage',
      'personas.artLabel': 'Illustration (facultatif)',
      'personas.artReplace': 'Changer l’image',
      'personas.artClear': 'Retirer l’illustration',
      'personas.artUpdated': 'Illustration mise à jour',
      'personas.artCleared': 'Illustration par défaut restaurée',
      'personas.artNone': 'Aucune',
      'personas.artRemove': 'Retirer',
      'personas.artHint': 'PNG / JPEG / WebP, de préférence carrée, jusqu’à 1,5 Mo.',
      'personas.artPromptCopy': 'Copier le prompt d’image',
      'personas.artPromptDone': 'Copié',
      'personas.artPromptShort': 'Prompt',
      'personas.artPromptCopied': 'Prompt copié — colle-le dans ton générateur d’images',
      'personas.artPromptFailed': 'Impossible de copier le prompt',
      'personas.artPromptManualTitle': 'Copier le prompt manuellement',
      'personas.artPromptManual': 'Le navigateur a bloqué la copie automatique. Le texte ci-dessous est déjà sélectionné : appuie sur Ctrl+C (⌘C sur Mac).',
      'personas.artTooLarge': 'L’image dépasse 1,5 Mo',
      'personas.artUnsupported': 'Impossible d’ouvrir cette image — convertis-la d’abord en PNG / JPEG / WebP.',
      'personas.artType': 'Seuls PNG / JPEG / WebP sont acceptés',
      'personas.artReadFailed': 'Impossible de lire l’image',
      'personas.artUploadFailed': 'L’illustration n’a pas été envoyée (le préset est enregistré)',
      'personas.saveConfirm': 'Enregistrer',
      'personas.saveCovers': 'Sera enregistré : style et ton, traits, longueur de réponse, langue de sortie, instructions personnalisées',
      'personas.saveExcludes': 'Non inclus : surnom, profession, présentation (ils relèvent de « À propos de toi » et les préréglages n’y touchent pas)',
      'personas.saveDraftWarn': 'Le formulaire contient des modifications non enregistrées : enregistrer le preset rétablit tout le formulaire aux réglages enregistrés, et ces modifications sont perdues.',
      'personas.confirmDeleteShort': 'Confirmer la suppression ?',
      // —— 卡背（详情面）——
      'personas.details': 'Détails',
      'personas.flipBack': 'Retour',
      'personas.dims': 'Dimensions de la persona',
      'personas.customInstructions': 'Instructions personnalisées',
      'personas.dimDefault': 'Par défaut',
      'personas.noCustomInstructions': 'Cette persona n’a pas d’instructions personnalisées',
      'personas.savePlaceholder': 'Nom du préréglage (1-30 caractères)',
      'personas.use': 'Utiliser (global)',
      'personas.active': 'En cours',
      'personas.delete': 'Supprimer',
      'personas.prev': 'Préréglage précédent',
      'personas.next': 'Préréglage suivant',
      'personas.confirmDelete': 'Supprimer le préréglage « {name} » ?',
      'personas.empty': 'Aucun préréglage pour l’instant ; enregistre la configuration actuelle pour basculer en un clic',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'Échec du chargement des préréglages : {reason}',
      'personas.builtin': 'Intégré',
      'personas.drift': 'La configuration actuelle ne correspond à aucun préréglage.',
      'personas.driftAction': 'Enregistrer comme nouveau préréglage',
      'personas.hint': 'Les préréglages ne contiennent que la persona de l’agent ; ton surnom et ta présentation ne changent pas quand tu changes de préréglage.',
      'personas.hintDetail': 'Un préréglage contient le style, les traits (titres et listes / emoji / tableaux / chaleur / enthousiasme), la longueur de réponse, la langue de sortie et les instructions personnalisées ; il n’inclut ni le surnom, ni la profession, ni la présentation de « À propos de toi ». Les préréglages intégrés sont fournis avec le plugin et ne peuvent pas être supprimés.',
      'style.professional': 'Professionnel et rigoureux',
      'style.casual': 'Décontracté et naturel',
      'style.humorous': 'Avec humour',
      'style.roast': 'Mordant',
      'style.efficient': 'Efficace et direct',
      'trait.headingLists.default': 'Par défaut',
      'trait.headingLists.more': 'Plus (mise en forme claire, titres et listes)',
      'trait.headingLists.less': 'Moins (davantage de paragraphes)',
      'trait.emoji.default': 'Par défaut',
      'trait.emoji.more': 'Plus (emojis fréquents)',
      'trait.emoji.less': 'Moins (emojis au minimum)',
      'trait.tables.default': 'Par défaut',
      'trait.tables.more': 'Plus (tableaux pour comparer et pour les champs multiples)',
      'trait.tables.less': 'Moins (sans tableaux ; listes ou paragraphes)',
      'trait.warmth.default': 'Par défaut',
      'trait.warmth.more': 'Plus (plus chaleureux et proche)',
      'trait.warmth.less': 'Moins (plus professionnel et factuel)',
      'trait.enthusiasm.default': 'Par défaut',
      'trait.enthusiasm.more': 'Plus (plus énergique et dynamique)',
      'trait.enthusiasm.less': 'Moins (plus calme et posé)',
      'trait.replyLength.concise': 'Concis (l’essentiel seulement, sans développement)',
      'trait.replyLength.normal': 'Équilibré (aucune contrainte supplémentaire)',
      'trait.replyLength.detailed': 'Détaillé (contexte et raisonnement développés)',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': 'Concis',
      'meta.replyLength.detailed': 'Détaillé',
      'meta.headingLists.more': 'Plus de listes',
      'meta.headingLists.less': 'Moins de listes',
      'meta.emoji.more': 'Plus d’emoji',
      'meta.emoji.less': 'Moins d’emoji',
      'meta.tables.more': 'Plus de tableaux',
      'meta.tables.less': 'Moins de tableaux',
      'meta.warmth.more': 'Plus chaleureux',
      'meta.warmth.less': 'Plus formel',
      'meta.enthusiasm.more': 'Plus dynamique',
      'meta.enthusiasm.less': 'Plus posé',
      'meta.language.zh': 'Chinois',
      'meta.language.en': 'Anglais',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': 'Liaisons d’espaces de travail',
      'bindings.hint': 'Une liaison retient un répertoire, pas une session : les sessions ouvertes dans ce répertoire (et ses sous-répertoires) utilisent automatiquement cette persona. Elle s’applique aussitôt aux sessions actives ; les autres répertoires ne sont pas affectés.',
      // 当前会话目录卡
      'bindings.currentTitle': 'Répertoire de la session actuelle',
      'bindings.noSession': 'Aucune session active : il n’y a donc pas de « ce qui s’applique » à afficher.',
      'bindings.noCwd': 'Cette session n’a pas de répertoire de travail, donc aucune liaison ne s’applique : elle utilisera la configuration globale.',
      'bindings.effective': 'Persona effective',
      'bindings.source': 'Origine',
      'bindings.sourceGlobal': 'Configuration globale (régit les répertoires sans liaison)',
      'bindings.sourceInherited': '{dir} (hérité du répertoire parent)',
      'bindings.choose': 'Choisir un répertoire…',
      'bindings.manualLabel': 'Chemin du répertoire',
      'bindings.manualPlaceholder': 'Colle un chemin absolu, par ex. D:\\projet-a',
      'bindings.bindDir': 'Utiliser (répertoire)',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': 'Saisis un répertoire ou clique sur « Choisir un répertoire… ».',
      'bindings.bound': 'Liaison créée : {dir} → {name}',
      'bindings.unbound': 'Liaison supprimée : {dir}',
      'bindings.unbindMissing': 'Cette liaison n’est plus dans la liste (supprimée ailleurs ?) ; recharge la page.',
      'bindings.pickerUnavailable': 'Cette connexion ne peut pas ouvrir le sélecteur de répertoires du système ; colle le chemin à la main.',
      'bindings.moreSessions': '{count} autres sessions actives',
      // 绑定列表
      'bindings.listTitle': 'Répertoires liés',
      'bindings.loading': 'Chargement...',
      'bindings.loadFailed': 'Impossible de lire les liaisons : {reason}',
      'bindings.empty': 'Aucun répertoire lié pour l’instant.',
      'bindings.count': '{count} au total · maximum {max}',
      'bindings.here': 'Répertoire actuel',
      'bindings.persona': 'Persona utilisée',
      'bindings.unbind': 'Délier',
      'bindings.unbindArmed': 'Confirmer ?',
      'bindings.invalid': 'La persona « {name} » n’existe plus',
      'bindings.invalidHint': 'Cette liaison ne s’appliquera pas ; modifie-la ou délie-la.',
      'bindings.dropped': '{count} lignes invalides ont été ignorées.',
      'bindings.warning': 'La table des liaisons est peut-être incomplète : {reason}',
      'bindings.maxPath': 'Limite de chemin : {max} caractères.',
      'bindings.fallback': 'Les répertoires sans liaison utilisent la configuration globale',
      'bindings.change': 'Modifier',
      // —— 会话级人设（0.9.0-d）——
      'session.tabLabel': 'Persona',
      'session.title': 'Persona de cette session',
      'session.current': 'En vigueur',
      'session.workspace': 'Espace de travail',
      'session.workspaceUnknown': 'N’appartient à aucun espace de travail',
      'session.source.global': 'Configuration globale',
      'session.source.workspace': 'Espace de travail « {name} »',
      'session.source.directory': 'Liaison de répertoire',
      'session.source.session': 'Remplacement temporaire de cette session',
      'session.noPersona': 'Personnalisé (ne correspond à aucun préréglage)',
      'session.overrideTitle': 'Changer temporairement',
      'session.overrideHint': 'N’affecte que cette session ; les nouvelles suivent l’espace de travail ou la configuration globale.',
      'session.pickPersona': 'Passer à un préréglage…',
      'session.customOverrides': 'Champs personnalisés',
      'session.clear': 'Retirer la persona temporaire de cette session',
      'session.cleared': 'La persona temporaire a été retirée ; la configuration supérieure s’applique.',
      'session.applied': 'Cette session utilise désormais « {name} ».',
      'session.loading': 'Chargement...',
      'session.loadFailed': 'Impossible de lire la persona de cette session : {reason}',
      'session.applyFailed': 'Échec de l’application : {reason}',
      'session.noOverrides': 'Aucun remplacement temporaire.',
      'session.badge': 'Avec remplacement',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': 'Remplacement de cette session',
      'quick.scopeWorkspace': 'Espace de travail « {name} »',
      'quick.scopeDirectory': 'Liaison de répertoire',
      'quick.scopeGlobal': 'Configuration globale',
      'quick.scopeUnknown': 'État de la session inconnu',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': 'Global',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': 'Utiliser (cette session)',
      'session.pickHint': 'Clique sur une carte à gauche pour afficher ici sa persona complète.',
      'session.chipInUse': 'En cours',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': 'Persona de l’espace de travail',
      'workspaces.count': '{bound} / {total} liés',
      'workspaces.hint': 'La persona d’un espace de travail ne s’applique qu’à ses sessions ; celles sans liaison utilisent la configuration globale.',
      'workspaces.unbound': 'Sans liaison',
      'workspaces.bind': 'Utiliser (espace de travail)',
      'workspaces.rebind': 'Modifier la liaison',
      'workspaces.unbind': 'Délier',
      'workspaces.unbindArmed': 'Confirmer ?',
      'workspaces.empty': 'Aucun espace de travail pour l’instant. Ajoute-en un dans la barre latérale, puis reviens ici pour configurer sa persona.',
      'workspaces.loading': 'Chargement...',
      'workspaces.loadFailed': 'Impossible de lire les espaces de travail : {reason}',
      'workspaces.serverProblem': 'Service de l’hôte indisponible : {reason}',
      'workspaces.invalid': 'La persona « {name} » n’existe plus',
      'workspaces.invalidHint': 'Cette liaison ne s’appliquera pas ; modifie-la ou délie-la.',
      'workspaces.applied': '« {name} » est liée à « {title} ».',
      'workspaces.unbindDone': 'La persona de « {title} » a été déliée.',
      'workspaces.applyFailed': 'Échec de l’application : {reason}',
      'workspaces.pickPersona': 'Choisir une persona',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': 'Remplacements par session',
      'sessions.hint': 'Personas modifiées temporairement dans une session. Quand la session disparaît, on observe 30 jours, puis on nettoie si elle ne revient pas.',
      'sessions.scanning': 'Vérification…',
      'sessions.scanFailed': 'Impossible de terminer la vérification : {reason}',
      'sessions.scanIncomplete': 'L’hôte n’a pas fourni la liste des sessions : aucune décision n’est prise — « non vu » ne veut pas dire « supprimé ».',
      'sessions.summary': '{total} au total · en observation {markable} · nettoyables {collectable} · corrompus {quarantine}',
      'sessions.collect': 'Nettoyer les éléments nettoyables',
      'sessions.collectArmed': 'Nettoyer {count} éléments ?',
      'sessions.collected': '{count} éléments nettoyés.',
      'sessions.nothing': 'Rien à nettoyer.',
      'sessions.previewHint': 'L’aperçu ne supprime rien ; le nettoyage n’a lieu qu’après confirmation.',
      'group.tool': 'Interaction et interface',
      'field.toolConfirm': 'Confirmer les changements de persona',
      'field.quoteAsContext': 'Utiliser les citations comme contexte',
      'hint.quoteAsContext': 'Désactivé par défaut. DSH intègre déjà « Citation de message » (sélectionne du texte dans une réponse → Citer : la citation s’insère dans le champ de saisie sous forme de bloc visible et modifiable), il vaut donc mieux l’utiliser. Si tu actives cette option, la citation n’entre pas dans ton message : elle part comme contexte d’exécution avec la requête suivante.',
      'field.showOverviewInSidebar': 'Afficher le résumé des personas dans la barre latérale',
      'hint.showOverviewInSidebar': 'Désactivé par défaut pour ne pas occuper de place dans la barre latérale ; une fois activé, l’icône apparaît. Tu peux aussi ouvrir le résumé depuis la page de détails du plugin.',
      'action.openOverview': 'Ouvrir le résumé des personas',
      'field.showQuickToggle': 'Afficher l’interrupteur rapide du champ de saisie',
      'field.subagentInheritPersona': 'Les sous-agents héritent de la persona',
      'hint.subagentInheritPersona': 'Les sous-agents sont des assistants à qui tu confies du travail, pas des interlocuteurs. Par défaut, ils héritent de ta persona actuelle ; si tu désactives, ils n’ont ni caractère ni manière de s’adresser à toi et travaillent selon la tâche seule.',
      'field.subagentPersona': 'Persona par défaut des sous-agents',
      'hint.subagentPersona': 'Sans héritage, les sous-agents n’ont pas de persona par défaut ; choisis ici un préréglage s’ils doivent tous en partager un.',
      'option.subagentPersonaNone': 'Aucune (sans persona)',
      'hint.showQuickToggle': 'Le bouton « Personnalisation activée » à gauche du champ de saisie permet de l’activer ou de la désactiver sans ouvrir les réglages. Si tu le masques, seul le réglage s’applique.',
      'hint.overviewEntry': 'Ouvre le panneau de résumé des personas depuis la page de détails du plugin : même si l’entrée de la barre latérale est désactivée, cet accès reste disponible.',
      'quote.actionFloat': 'Citer ce passage',
      'quote.sentBadge': '{count} passages cités',
      'quote.sentItem': 'Citation {index} : {text}',
      'quote.queueMark': 'Avec citation',
      'quote.queueMarkHint': 'Ce message en file emportera la citation actuelle à l’envoi',
      'quote.actionHint': 'Sélectionne du texte dans une réponse puis clique ici pour l’envoyer comme contexte avec la requête suivante',
      'quote.dockTitle': 'Citations ({count})',
      'quote.clear': 'Vider',
      'quote.remove': 'Retirer cette citation',
      'hint.toolConfirm': 'Une fois activé, les changements de persona de l’agent passent par l’approbation de l’hôte (autoriser une fois / refuser). Si le canal est indisponible, une proposition apparaît au-dessus du champ de saisie et ne prend effet qu’après confirmation.',
      'hint.toolConfirmDisabled': 'Le canal d’approbation est désactivé dans cette session : aucun panneau n’apparaît. Les changements de l’agent arrivent sous forme de proposition au-dessus du champ de saisie.',
      'proposal.title': 'L’agent propose un changement de persona',
      'proposal.note': 'Aucun changement avant confirmation',
      'proposal.allow': 'Autoriser une fois',
      'proposal.reject': 'Refuser',
      'proposal.gone': 'Cette proposition a déjà été traitée',
      // —— 变更记录（0.8.0）——
      'group.history': 'Historique des modifications',
      'history.empty': 'Aucune modification enregistrée pour l’instant.',
      'history.loading': 'Chargement...',
      'history.loadFailed': 'Impossible de lire l’historique : {reason}',
      'history.summary': '{count} dernières · maximum {max}',
      'history.prev': 'Précédent',
      'history.next': 'Suivant',
      'history.pageInfo': 'Page {page} sur {total} · {count} au total',
      'history.clear': 'Vider l’historique',
      'history.filterSource': 'Filtrer par source',
      'history.filterAll': 'Toutes les sources',
      'history.export': 'Exporter l’historique',
      'history.exported': '{count} modifications exportées',
      'history.exportFailed': 'Échec de l’export de l’historique : {reason}',
      'history.filteredSummary': '{count} résultat(s) sur {total}',
      'history.filterClear': 'Effacer le filtre',
      'history.clearAll': 'Tout effacer',
      'history.clearAllArmed': 'Supprimer les {total} modifications ? (pas seulement les {count} filtrées)',
      'history.filterAction': 'Filtrer par action',
      'history.filterAllActions': 'Toutes les actions',
      'history.action.save': 'Enregistrer les réglages',
      'history.action.reset': 'Réinitialiser',
      'history.action.use': 'Appliquer le preset',
      'history.action.savePreset': 'Enregistrer le preset',
      'history.action.deletePreset': 'Supprimer le preset',
      'history.action.restorePreset': 'Restaurer le preset',
      'history.action.rollback': 'Annuler',
      'history.action.nickname': 'Changer le surnom',
      'history.action.enable': 'Activer',
      'history.action.disable': 'Désactiver',
      'history.action.set': 'Définir un champ',
      'history.action.confirm': 'Confirmer',
      'history.action.setPersona': 'Définir la persona',
      'history.action.import': 'Importer les presets',
      'history.action.update': 'Mettre à jour',
      'history.clearArmed': 'Confirmer ?',
      'history.clearDone': '{count} modifications supprimées de l’historique.',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**（连同它之后的）
      'history.restore': 'Annuler cette modification',
      'history.restoreArmed': 'Annuler ?',
      'history.restoreDone': '{count} modifications annulées.',
      'history.restoreUnchanged': 'Avant l’annulation, ces modifications avaient déjà été défaites par des changements ultérieurs.',
      'history.restorePreset': 'Restaurer ce préréglage',
      'history.restorePresetDone': 'Préréglage « {name} » restauré.',
      'history.restorePresetSkipped': '« {name} » n’a pas été restauré : {reason}',
      'history.skip.exists': 'Un préréglage porte déjà ce nom',
      'history.skip.builtin': 'C’est un préréglage intégré',
      'history.skip.invalid-name': 'Nom invalide',
      'history.restoreSkippedNote': '{count} restaurés ; {skipped} non restaurés.',
      'history.diverged': 'L’historique ne correspond pas à la configuration actuelle : impossible d’annuler. Quelqu’un a peut-être modifié le fichier à la main.',
      'history.warning': 'L’historique est peut-être incomplet : {reason}',
      'history.footer': 'Annule les modifications de configuration de persona, de préréglages et de liaisons d’espaces de travail.',
      'history.fields': 'Concerne {fields}',
      'history.field.from': 'Avant',
      'history.field.to': 'Après',
      'history.personasAdded': 'Préréglages ajoutés {names}',
      'history.personasRemoved': 'Préréglages supprimés {names}',
      'history.personasUpdated': 'Préréglages écrasés {names}',
      'history.workspacesBound': 'Espace de travail lié {names}',
      'history.workspacesUnbound': 'Espace de travail délié {names}',
      'history.workspacesRebound': 'Liaison de l’espace de travail modifiée {names}',
      'transfer.title': 'Migration des préréglages',
      'transfer.hint': 'Ne migre que vos préréglages (ni «À propos de vous» ni la configuration active). L’import ajoute sans écraser les homonymes et peut être annulé dans l’historique.',
      'transfer.export': 'Exporter le pack de préréglages',
      'transfer.import': 'Importer un pack de préréglages',
      'transfer.exported': '{count} préréglages personnels exportés',
      'transfer.imported': '{added} préréglages ajoutés, {skipped} ignorés (homonyme ou contenu identique)',
      'transfer.failed': 'Échec de l’opération sur le pack de préréglages : {reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      'history.labelSuffix': ' : {label}',
      'history.source.web': 'Enregistré depuis le web',
      'history.source.command': 'Commande slash',
      'history.source.tool': 'Outil de l’agent',
      'history.source.service': 'Appel du plugin',
      'history.source.persona': 'Appliquer un préréglage',
      'history.source.rollback': 'Annulation',
      'history.source.restorePersona': 'Restauration de préréglage',
      'history.source.import': 'Import de préréglages',
      'history.field.personaRef': 'Préréglage lié',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      'history.summaryCount': '{count} dernières',
      'history.entryHint': 'Les modifications peuvent être annulées',
      'history.entryHintMore': 'L’historique se trouve dans la page de détails du plugin (Gestion des plugins → Installés → dsh-soul) : on y annule une modification et toutes les suivantes, on restaure les préréglages supprimés et on vide l’historique.',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': 'Entrées conservées',
      'history.maxEntriesHint': 'Nombre d’entrées conservées dans l’historique. Au-delà, les plus anciennes sont écartées ; plus il y en a, plus on peut annuler loin.',
      'history.maxEntriesDefault': '{count} entrées (par défaut)',
      'history.maxEntriesOption': '{count} entrées',
      'history.maxEntriesSaved': '{count} entrées conservées.',
      'history.timeJustNow': 'à l’instant',
      'history.timeMinutes': 'il y a {count} min',
      'history.timeHours': 'il y a {count} h',
      'history.timeDays': 'il y a {count} jours',
      // 空值必须显式画出来：留空会被读成「渲染坏了」
      'history.valueEmpty': '(vide)',
      'history.emptyFields': 'Aucun champ modifié',
      // 分区保存：按钮文字点名存的是哪一区
      'button.saveAbout': 'Enregistrer « À propos de toi »',
      'button.saveTraits': 'Enregistrer les traits',
      'notice.savedAbout': '« À propos de toi » enregistré.',
      'notice.savedTraits': '« Traits » enregistrés.',
      'group.advanced': 'Options avancées',
      'hint.immediateApply': 'Les changements de ce groupe s’appliquent immédiatement ; inutile d’enregistrer.',
      'hint.needsSave': 'Enregistrement requis',
      'hint.immediate': 'Effet immédiat',
      'hint.reset': 'Rétablit d’un coup tous les champs de persona et d’interface aux valeurs par défaut, et les écrit aussitôt.',
      'reset.confirmTitle': 'Rétablir les valeurs par défaut ?',
      'reset.confirmBody': '« À propos de toi », « Traits » et « Interaction et interface » reviendront aux valeurs par défaut.',
      'reset.confirmKeeps': 'La bibliothèque de préréglages et l’historique des sessions ne sont pas affectés.',
      'reset.confirmDraft': 'Des modifications ne sont pas enregistrées : la réinitialisation ne touche qu’à la configuration enregistrée ; ces modifications restent dans le formulaire.',
      'reset.confirmButton': 'Rétablir',
      'status.unsavedShort': 'Non enregistré',
      'trail.colorInvalid': 'La couleur doit être un hexadécimal à 6 chiffres (par ex. #679EFE) ; pas encore enregistrée.',
      'button.saving': 'Enregistrement...',
      'button.cancel': 'Annuler',
      'button.reset': 'Rétablir par défaut',
      'status.loading': 'Chargement...',
      'status.unsaved': 'Modifications non enregistrées',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      'notice.saved': 'Réglages enregistrés.',
      'notice.noChanges': 'Aucun changement de configuration.',
      'notice.reset': 'Valeurs par défaut rétablies.',
      'notice.resetRecovered': 'Valeurs par défaut rétablies (la configuration endommagée a été sauvegardée).',
      'notice.personaSaved': 'Préréglage « {name} » enregistré.',
      'notice.personaSavedAndApplied': 'Préréglage « {name} » enregistré et appliqué.',
      'personas.applyAfterSave': 'Appliquer après enregistrement',
      'sidebar.personaTip': 'Persona : {name}',
      'sidebar.personaRow': 'Persona',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Résumé des personas de Soul',
      'ov.current': 'En vigueur',
      'ov.global': 'Configuration globale',
      'ov.managePersonas': 'Gérer les préréglages',
      'ov.workspaces': 'Liaisons d’espaces de travail',
      'ov.wsCount': '{count} espaces de travail · par activité récente',
      'ov.openDetail': 'Ouvrir la page de détails du plugin',
      'ov.inheritGlobal': 'Suivre la configuration globale',
      'ov.invalid': 'La persona « {name} » n’existe plus',
      'ov.fix': 'Réparer',
      'ov.fixTitle': 'Choisir une persona pour relier à nouveau',
      'ov.rebindPick': 'Lier à :',
      'ov.switch': 'Utiliser (global) ▾',
      'ov.switchClose': 'Fermer ▴',
      'ov.switchTitle': 'Changer la persona globale',
      'ov.switchPick': 'Changer pour :',
      'ov.rebindNoPresets': 'Aucune persona disponible',
      'ov.sessionsCount': '{count} sessions',
      'ov.presets': 'Bibliothèque de préréglages',
      'ov.customGroup': 'Personnels ({count})',
      'ov.builtinGroup': 'Intégrés ({count})',
      'ov.saveAs': 'Enregistrer comme préréglage…',
      'ov.manage': 'Gérer',
      'ov.loading': 'Chargement…',
      'ov.loadFailed': 'Impossible de lire le résumé : {reason}',
      'ov.emptyWorkspaces': 'L’hôte n’a renvoyé aucun espace de travail.',
      'ov.sessionOverride': 'Remplacement de cette session',
      'ov.sessionFollowWs': 'Suivre l’espace de travail',
      'ov.sessionFollowUpper': 'Suivre la configuration supérieure',
      'ov.source.workspace': 'Surcharge de l’espace de travail',
      'ov.source.directory': 'Liaison de dossier',
      'ov.source.global': 'Suit la configuration globale',
      'ov.fieldSources': 'Origine des champs',
      'ov.untitledSession': '(session sans titre)',
      'ov.blankSession': '(session vide · sans conversation)',
      'ov.showBlank': 'Afficher {count} sessions vides',
      'ov.hideBlank': 'Masquer {count} sessions vides',
      'ov.unassigned': 'Sessions sans espace de travail',
      'ov.noteActivity': 'Seules les sessions actives sont listées (limite de agents.list() de l’hôte). Le nombre de sessions d’un espace de travail vient du registre et peut inclure des sessions non ouvertes.',
      'ov.noteActivityUnknown': 'Impossible de lire l’heure des sessions ; le tri par activité est indisponible.',
      'ov.noteInvalid': '« Réparer » sur une liaison invalide ouvre la page de détails du plugin, où l’on peut lier une persona valide.',
      'ov.justNow': 'à l’instant',
      'ov.minutesAgo': 'il y a {n} min',
      'ov.hoursAgo': 'il y a {n} h',
      'ov.daysAgo': 'il y a {n} jours',
      'ov.neverActive': 'Aucune session',
      'ov.customName': 'Personnalisé',
      'ov.moreSessions': '{count} sessions plus anciennes',
      'ov.openSessionTitle': 'Ouvrir cette session dans la vue principale',
      'ov.openNoService': 'Impossible d’y aller : cette connexion n’obtient pas le service des espaces de travail',
      'ov.openFailed': 'Impossible d’ouvrir la session : {reason}',
      'ov.openErrorDismiss': 'Fermer l’avis',
      'ov.gcTitle': 'Entretien des remplacements par session',
      'ov.gcCheck': 'Vérifier',
      'ov.gcRecheck': 'Revérifier',
      'ov.presetsHint': 'Les préréglages s’ajoutent, se modifient et se suppriment dans « Réglages → Personnalisation → Préréglages de persona ».',
      'ov.filterArchivedMissing': 'Impossible de lire l’état d’archivage ; des sessions archivées peuvent apparaître.',
      'ov.filterChildrenMissing': 'Impossible de lire les informations des sous-agents ; des sessions peuvent apparaître en trop.',
      'ov.countMatchesSidebar': 'Seules les sessions visibles dans la barre latérale (hors archivées et sous-agents).',
      'ov.noteActivityHint': 'Déplie pour voir les sessions actives de cet espace de travail.',
      'personas.applyAfterSaveHint': 'Si tu ne coches pas, la configuration actuelle ne change pas (le formulaire revient à l’enregistré)',
      'notice.personaUsed': 'Préréglage « {name} » appliqué.',
      'notice.personaUnchanged': 'Le préréglage correspond à la configuration actuelle.',
      'notice.personaDeleted': 'Préréglage « {name} » supprimé.',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ Réglages enregistrés',
      'toast.noChanges': '✅ Aucun changement',
      'toast.reset': '✅ Valeurs par défaut rétablies',
      'toast.resetRecovered': '✅ Valeurs par défaut rétablies (configuration endommagée sauvegardée)',
      'toast.resetFailed': '❌ Échec de la réinitialisation',
      'toast.personaSaved': '✅ Préréglage enregistré',
      'toast.personaUsed': '✅ Préréglage appliqué',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ Préréglage appliqué en partie ; champs ignorés car invalides : {fields}',
      'toast.personaUnchanged': 'ℹ Le préréglage correspond à la configuration',
      'toast.personaDeleted': '✅ Préréglage supprimé',
      'prompt.title': 'Prompt en vigueur',
      'prompt.summaryEnabled': 'activé',
      'prompt.summaryDisabled': 'désactivé',
      'prompt.summaryChars': '{n} caractères',
      'prompt.loading': 'Chargement du prompt...',
      'prompt.empty': '(personnalisation désactivée ; le prompt est vide)',
      'prompt.chars': 'Caractères actuels : {n}',
      'prompt.titleDraft': 'Prompt qui s’appliquera après enregistrement',
      'prompt.summaryDraft': '{n} caractères · non enregistré',
      'prompt.invalid': 'Ces champs n’ont pas passé la validation et ne sont pas inclus dans l’aperçu : {fields}',
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Échec de l’enregistrement ; vérifie la configuration',
      'toast.fieldIgnored': 'Le serveur n’a pas accepté ce champ (un redémarrage de dsh web est peut-être nécessaire)',
      'trail.enable': 'Activer la traînée lumineuse du champ de saisie',
      'field.runIndicator': 'Activer la traînée lumineuse de la barre latérale',
      'field.runShape': 'Forme',
      'runShape.ring': 'Anneau complet',
      'runShape.arc': 'Arc',
      'runShape.spark': 'Étoile à quatre branches',
      'runShape.dot': 'Point',
      'hint.runIndicator': 'Pendant qu’une session tourne, sa ligne affiche une bordure animée, un fond très léger et un titre en gras ; couleur et vitesse suivent les réglages de la traînée. Désactivé, tout revient à l’aspect d’origine.',
      'trail.color': 'Couleur de la traînée',
      'trail.speed': 'Vitesse',
      'trail.speed.slow': 'Lente',
      'trail.speed.normal': 'Moyenne',
      'trail.speed.fast': 'Rapide',
      'trail.width': 'Épaisseur de la traînée',
      'trail.width.thin': 'Fine',
      'trail.width.normal': 'Moyenne',
      'trail.width.thick': 'Épaisse',
      'trail.appearance': 'Couleur et vitesse de la traînée',
      'hint.trailShared': 'Le champ de saisie et la barre latérale partagent cette couleur et cette vitesse.',
      'runPreview.on': 'Activé',
      'runPreview.off': 'Désactivé',
      'runPreview.title': 'Revoir le parcours de connexion',
      'runPreview.hint': 'Simple illustration : à gauche désactivé, à droite activé ; ne suit pas l’interrupteur ci-dessus',
      'trail.preview': 'Exemple',
      'trail.previewText': 'Pendant que l’agent répond, le bord du champ de saisie affiche une traînée lumineuse',
      'hint.trail': 'Pendant que l’agent répond, une traînée lumineuse parcourt le bord du champ de saisie. Clique sur un échantillon, utilise la pipette ou saisis une valeur hexadécimale (par ex. #679EFE).',
      'field.languageUseUi': 'Utiliser la langue de l’interface ({language})',
      'hint.languageUseUi': 'Définit la langue de sortie sur la langue actuelle de l’interface. Changement unique ; vous pourrez la changer à la main ensuite.',
      'personas.instructionsLangNote': 'Le texte des instructions suit la langue de sortie (actuellement : {language})'
    }

    // de 词典：本仓库自行翻译（0.16.0）。键集与键序必须与 zh 完全一致（verify-client
    // 逐键比对）。术语：Sitzung / Arbeitsbereich / Voreinstellung / Subagent；
    // «人设» → «Persona»（Produktbegriff, keine menschliche Person）。
    const de = {
      'nav.label': 'Personalisierung',
      'nav.panelLabel': 'Soul-Persona-Übersicht',
      'settings.title': 'Personalisierungseinstellungen',
      'accordion.filled': 'Felder ausgefüllt',
      'accordion.empty': 'nicht ausgefüllt',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': 'Laden fehlgeschlagen',
      'accordion.personas': 'Voreinstellungen',
      'accordion.on': 'an',
      'accordion.off': 'aus',
      'toggle.enabled': 'Personalisierung aktivieren',
      'quick.enable': 'Personalisierung einschalten',
      'quick.disable': 'Personalisierung ausschalten',
      'quick.statusEnabled': 'Personalisierung ist aktiv',
      'quick.custom': 'Eigene',
      'quick.statusDisabled': 'Personalisierung ist aus',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': 'Speichern fehlgeschlagen, bitte erneut versuchen',
      'group.aboutYou': 'Über dich',
      'field.nickname': 'Spitzname',
      'hint.nickname': 'Der Name, mit dem der Agent dich in Antworten anspricht.',
      'field.nicknamePlaceholder': 'Gib deinen Spitznamen ein – Antworten sprechen dich so an',
      'field.occupation': 'Beruf',
      'hint.occupation': 'Hilft dem Agenten, deinen technischen Hintergrund und die Richtung deiner Fragen einzuschätzen.',
      'field.occupationPlaceholder': 'z. B. Softwareentwickler, Student, Produktmanager',
      'field.bio': 'Selbstbeschreibung',
      'hint.bio': 'Eine Zeile Hintergrund, damit Antworten besser zu deiner Lage passen.',
      'field.bioPlaceholder': 'Stell dich kurz vor, damit Antworten zu deinem Hintergrund passen',
      'group.traits': 'Merkmale',
      'traits.scopeNote': 'Hier gespeicherte Merkmale gelten nicht für Arbeitsbereiche oder Verzeichnisse mit verknüpfter Persona.',
      'traits.scopeNoteMore': 'Priorität: Sitzungs-Überschreibung > Arbeitsbereichs-Verknüpfung > Verzeichnis-Verknüpfung > globale Einstellungen. Eine Verknüpfung ist eine teilweise Überschreibung: Sie übernimmt nur die Felder, die diese Persona deklariert. „Über dich“ (Spitzname, Beruf, Selbstbeschreibung) liegt außerhalb der Verknüpfungen und nutzt immer die Werte hier.',
      'field.style': 'Antwortstil und Ton',
      'hint.style': 'Legt Stil und Ton fest, in dem der Agent dir antwortet; ohne Auswirkung auf Funktionen.',
      'field.headingLists': 'Überschriften und Listen',
      'hint.headingLists': 'Steuert, wie stark Antworten Überschriften und Listen nutzen.',
      'field.emoji': 'Emoji',
      'hint.emoji': 'Steuert, wie stark Antworten Emojis nutzen.',
      'field.tables': 'Tabellen',
      'hint.tables': 'Steuert, wie stark Antworten Tabellen nutzen.',
      'field.warmth': 'Herzlichkeit',
      'hint.warmth': 'Steuert, wie freundlich und zugänglich Antworten klingen.',
      'field.enthusiasm': 'Begeisterung',
      'hint.enthusiasm': 'Steuert, wie energiegeladen und lebendig Antworten klingen.',
      'field.replyLength': 'Antwortlänge',
      'field.activePersonaName': 'Zuletzt genutzte Voreinstellung',
      'hint.replyLength': 'Steuert die Länge der Antworten; „Ausgewogen“ setzt keine zusätzliche Grenze und überlässt es dem Agenten.',
      'field.language': 'Ausgabesprache',
      'hint.language': 'Globaler Schalter: bestimmt die Sprache der Antworten und der Prompts. Kein Merkmal der Persona und nicht Teil der Voreinstellungen.',
      'field.instructions': 'Benutzerdefinierte Anweisungen',
      'hint.instructions': 'Ergänzt Rollen-, Gewohnheits- oder andere Wünsche; vermeide Doppelungen mit dem Stil oben.',
      'field.instructionsPlaceholder': 'Benutzerdefinierte Anweisungen eingeben: anderes Verhalten, Antwortstil, Ton usw.',
      'group.personas': 'Persona-Voreinstellungen',
      'personas.save': 'Aktuelle Konfiguration als Voreinstellung speichern',
      'personas.saveAs': 'Als globale Voreinstellung speichern…',
      'personas.updateTo': 'Globale Voreinstellung aktualisieren',
      'personas.updateNone': 'Noch keine eigene Voreinstellung zum Aktualisieren. Integrierte Voreinstellungen sind unveränderlich.',
      'personas.updateCovers': 'Schreibt die Persona-Felder außer „Über dich“ (Stil, Merkmale, Länge, Anweisungen) in die gewählte Voreinstellung.',
      'personas.updateExcludes': 'Enthält keinen Spitznamen, Beruf und keine Selbstbeschreibung – sie gehören nicht zu Voreinstellungen.',
      'notice.personaUpdated': 'Voreinstellung „{name}“ aktualisiert.',
      'personas.saveNameLabel': 'Name der neuen Voreinstellung',
      'personas.artLabel': 'Illustration (optional)',
      'personas.artReplace': 'Bild ändern',
      'personas.artClear': 'Illustration entfernen',
      'personas.artUpdated': 'Illustration aktualisiert',
      'personas.artCleared': 'Standardillustration wiederhergestellt',
      'personas.artNone': 'Keine ausgewählt',
      'personas.artRemove': 'Entfernen',
      'personas.artHint': 'PNG / JPEG / WebP, möglichst quadratisch, bis 1,5 MB.',
      'personas.artPromptCopy': 'Bild-Prompt kopieren',
      'personas.artPromptDone': 'Kopiert',
      'personas.artPromptShort': 'Prompt',
      'personas.artPromptCopied': 'Prompt kopiert – füge ihn in deinen Bildgenerator ein',
      'personas.artPromptFailed': 'Der Prompt konnte nicht kopiert werden',
      'personas.artPromptManualTitle': 'Prompt manuell kopieren',
      'personas.artPromptManual': 'Der Browser hat das automatische Kopieren blockiert. Der Text unten ist bereits markiert – drücke Strg+C (⌘C am Mac).',
      'personas.artTooLarge': 'Das Bild ist größer als 1,5 MB',
      'personas.artUnsupported': 'Das Bild ließ sich nicht öffnen – wandle es zuerst in PNG / JPEG / WebP um.',
      'personas.artType': 'Nur PNG / JPEG / WebP werden unterstützt',
      'personas.artReadFailed': 'Das Bild konnte nicht gelesen werden',
      'personas.artUploadFailed': 'Die Illustration wurde nicht hochgeladen (das Preset ist gespeichert)',
      'personas.saveConfirm': 'Speichern',
      'personas.saveCovers': 'Wird gespeichert: Antwortstil und Ton, Merkmale, Antwortlänge, Ausgabesprache, benutzerdefinierte Anweisungen',
      'personas.saveExcludes': 'Nicht enthalten: Spitzname, Beruf, Selbstbeschreibung (sie gehören zu „Über dich“, Voreinstellungen ändern sie nicht)',
      'personas.saveDraftWarn': 'Im Formular gibt es ungespeicherte Änderungen: nach dem Speichern des Presets wird das gesamte Formular auf die gespeicherten Einstellungen zurückgesetzt und diese Änderungen gehen verloren.',
      'personas.confirmDeleteShort': 'Löschen bestätigen?',
      // —— 卡背（详情面）——
      'personas.details': 'Details',
      'personas.flipBack': 'Zurück',
      'personas.dims': 'Persona-Dimensionen',
      'personas.customInstructions': 'Benutzerdefinierte Anweisungen',
      'personas.dimDefault': 'Standard',
      'personas.noCustomInstructions': 'Diese Persona hat keine zusätzlichen Anweisungen',
      'personas.savePlaceholder': 'Name der Voreinstellung (1-30 Zeichen)',
      'personas.use': 'Verwenden (global)',
      'personas.active': 'In Verwendung',
      'personas.delete': 'Löschen',
      'personas.prev': 'Vorherige Voreinstellung',
      'personas.next': 'Nächste Voreinstellung',
      'personas.confirmDelete': 'Voreinstellung „{name}“ löschen?',
      'personas.empty': 'Noch keine Voreinstellungen – speichere die aktuelle Konfiguration, um mit einem Klick zu wechseln',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'Laden der Voreinstellungen fehlgeschlagen: {reason}',
      'personas.builtin': 'Integriert',
      'personas.drift': 'Die aktuelle Konfiguration entspricht keiner Voreinstellung.',
      'personas.driftAction': 'Als neue Voreinstellung speichern',
      'personas.hint': 'Voreinstellungen enthalten nur die Persona des Agenten; dein Spitzname und deine Selbstbeschreibung wechseln nicht mit.',
      'personas.hintDetail': 'Eine Voreinstellung enthält Stil, Merkmale (Überschriften und Listen / Emoji / Tabellen / Herzlichkeit / Begeisterung), Antwortlänge, Ausgabesprache und benutzerdefinierte Anweisungen; nicht enthalten sind Spitzname, Beruf und Selbstbeschreibung aus „Über dich“. Integrierte Voreinstellungen kommen mit dem Plugin und sind nicht löschbar.',
      'style.professional': 'Professionell und streng',
      'style.casual': 'Locker und natürlich',
      'style.humorous': 'Humorvoll',
      'style.roast': 'Schnippisch',
      'style.efficient': 'Effizient und direkt',
      'trait.headingLists.default': 'Standard',
      'trait.headingLists.more': 'Mehr (klare Formatierung, Überschriften und Listen)',
      'trait.headingLists.less': 'Weniger (mehr Fließtext)',
      'trait.emoji.default': 'Standard',
      'trait.emoji.more': 'Mehr (häufiger Emojis)',
      'trait.emoji.less': 'Weniger (Emojis minimal)',
      'trait.tables.default': 'Standard',
      'trait.tables.more': 'Mehr (Tabellen für Vergleiche und mehrere Felder)',
      'trait.tables.less': 'Weniger (keine Tabellen; Listen oder Fließtext)',
      'trait.warmth.default': 'Standard',
      'trait.warmth.more': 'Mehr (freundlicher und zugänglicher)',
      'trait.warmth.less': 'Weniger (professioneller und sachlicher)',
      'trait.enthusiasm.default': 'Standard',
      'trait.enthusiasm.more': 'Mehr (energiegeladener und lebendiger)',
      'trait.enthusiasm.less': 'Weniger (ruhiger und gefasster)',
      'trait.replyLength.concise': 'Knapp (nur das Wesentliche, ohne Ausführung)',
      'trait.replyLength.normal': 'Ausgewogen (keine Zusatzregel)',
      'trait.replyLength.detailed': 'Ausführlich (Hintergrund und Begründung entfalten)',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': 'Knapp',
      'meta.replyLength.detailed': 'Ausführlich',
      'meta.headingLists.more': 'Mehr Listen',
      'meta.headingLists.less': 'Weniger Listen',
      'meta.emoji.more': 'Mehr Emoji',
      'meta.emoji.less': 'Weniger Emoji',
      'meta.tables.more': 'Mehr Tabellen',
      'meta.tables.less': 'Weniger Tabellen',
      'meta.warmth.more': 'Herzlicher',
      'meta.warmth.less': 'Sachlicher',
      'meta.enthusiasm.more': 'Lebendiger',
      'meta.enthusiasm.less': 'Ruhiger',
      'meta.language.zh': 'Chinesisch',
      'meta.language.en': 'Englisch',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': 'Arbeitsbereichs-Verknüpfungen',
      'bindings.hint': 'Eine Verknüpfung merkt sich ein Verzeichnis, keine Sitzung: Sitzungen in diesem Verzeichnis (inkl. Unterverzeichnissen) nutzen diese Persona automatisch. Sie gilt sofort für aktive Sitzungen; andere Verzeichnisse bleiben unberührt.',
      // 当前会话目录卡
      'bindings.currentTitle': 'Verzeichnis der aktuellen Sitzung',
      'bindings.noSession': 'Keine aktive Sitzung – es gibt kein „aktuell wirksam“ anzuzeigen.',
      'bindings.noCwd': 'Diese Sitzung hat kein Arbeitsverzeichnis, daher greift keine Verknüpfung – sie nutzt die globale Konfiguration.',
      'bindings.effective': 'Wirksame Persona',
      'bindings.source': 'Quelle',
      'bindings.sourceGlobal': 'Globale Konfiguration (gilt für Verzeichnisse ohne Verknüpfung)',
      'bindings.sourceInherited': '{dir} (vom übergeordneten Verzeichnis geerbt)',
      'bindings.choose': 'Verzeichnis wählen…',
      'bindings.manualLabel': 'Verzeichnispfad',
      'bindings.manualPlaceholder': 'Absoluten Pfad einfügen, z. B. D:\\projekt-a',
      'bindings.bindDir': 'Verwenden (Verzeichnis)',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': 'Gib ein Verzeichnis ein oder klicke auf „Verzeichnis wählen…“.',
      'bindings.bound': 'Verknüpft: {dir} → {name}',
      'bindings.unbound': 'Verknüpfung gelöst: {dir}',
      'bindings.unbindMissing': 'Diese Verknüpfung ist nicht mehr in der Liste (anderswo gelöscht?); lade die Seite neu.',
      'bindings.pickerUnavailable': 'Diese Verbindung kann den System-Dateidialog nicht öffnen; füge den Pfad manuell ein.',
      'bindings.moreSessions': '{count} weitere aktive Sitzungen',
      // 绑定列表
      'bindings.listTitle': 'Verknüpfte Verzeichnisse',
      'bindings.loading': 'Wird geladen...',
      'bindings.loadFailed': 'Verknüpfungen nicht lesbar: {reason}',
      'bindings.empty': 'Noch kein Verzeichnis verknüpft.',
      'bindings.count': '{count} insgesamt · maximal {max}',
      'bindings.here': 'Aktuelles Verzeichnis',
      'bindings.persona': 'Verwendete Persona',
      'bindings.unbind': 'Verknüpfung lösen',
      'bindings.unbindArmed': 'Bestätigen?',
      'bindings.invalid': 'Persona „{name}“ existiert nicht mehr',
      'bindings.invalidHint': 'Diese Verknüpfung greift nicht; ändere oder löse sie.',
      'bindings.dropped': '{count} ungültige Zeilen wurden ignoriert.',
      'bindings.warning': 'Die Verknüpfungstabelle ist eventuell unvollständig: {reason}',
      'bindings.maxPath': 'Pfadlimit: {max} Zeichen.',
      'bindings.fallback': 'Verzeichnisse ohne Verknüpfung nutzen die globale Konfiguration',
      'bindings.change': 'Ändern',
      // —— 会话级人设（0.9.0-d）——
      'session.tabLabel': 'Persona',
      'session.title': 'Persona dieser Sitzung',
      'session.current': 'Aktuell wirksam',
      'session.workspace': 'Arbeitsbereich',
      'session.workspaceUnknown': 'Gehört zu keinem Arbeitsbereich',
      'session.source.global': 'Globale Konfiguration',
      'session.source.workspace': 'Arbeitsbereich „{name}“',
      'session.source.directory': 'Verzeichnis-Verknüpfung',
      'session.source.session': 'Temporäre Überschreibung dieser Sitzung',
      'session.noPersona': 'Benutzerdefiniert (passt zu keiner Voreinstellung)',
      'session.overrideTitle': 'Temporär wechseln',
      'session.overrideHint': 'Gilt nur für diese Sitzung; neue Sitzungen folgen dem Arbeitsbereich oder der globalen Konfiguration.',
      'session.pickPersona': 'Zu einer Voreinstellung wechseln…',
      'session.customOverrides': 'Benutzerdefinierte Felder',
      'session.clear': 'Temporäre Persona dieser Sitzung entfernen',
      'session.cleared': 'Temporäre Persona entfernt; es gilt wieder die übergeordnete Konfiguration.',
      'session.applied': 'Diese Sitzung nutzt jetzt „{name}“.',
      'session.loading': 'Wird geladen...',
      'session.loadFailed': 'Persona dieser Sitzung nicht lesbar: {reason}',
      'session.applyFailed': 'Anwenden fehlgeschlagen: {reason}',
      'session.noOverrides': 'Keine temporären Überschreibungen.',
      'session.badge': 'Mit Überschreibung',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': 'Überschreibung dieser Sitzung',
      'quick.scopeWorkspace': 'Arbeitsbereich „{name}“',
      'quick.scopeDirectory': 'Verzeichnis-Verknüpfung',
      'quick.scopeGlobal': 'Globale Konfiguration',
      'quick.scopeUnknown': 'Sitzungsstatus unbekannt',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': 'Global',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': 'Diese verwenden (Sitzung)',
      'session.pickHint': 'Klicke links auf eine Karte, um hier ihre vollständige Persona zu sehen.',
      'session.chipInUse': 'In Verwendung',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': 'Persona des Arbeitsbereichs',
      'workspaces.count': '{bound} / {total} verknüpft',
      'workspaces.hint': 'Die Persona eines Arbeitsbereichs gilt nur für dessen Sitzungen; nicht verknüpfte folgen der globalen Konfiguration.',
      'workspaces.unbound': 'Nicht verknüpft',
      'workspaces.bind': 'Verwenden (Arbeitsbereich)',
      'workspaces.rebind': 'Verknüpfung ändern',
      'workspaces.unbind': 'Verknüpfung lösen',
      'workspaces.unbindArmed': 'Bestätigen?',
      'workspaces.empty': 'Noch keine Arbeitsbereiche. Füge in der Seitenleiste einen hinzu und komm zurück, um die Persona zu konfigurieren.',
      'workspaces.loading': 'Wird geladen...',
      'workspaces.loadFailed': 'Arbeitsbereiche nicht lesbar: {reason}',
      'workspaces.serverProblem': 'Host-Dienst nicht verfügbar: {reason}',
      'workspaces.invalid': 'Persona „{name}“ existiert nicht mehr',
      'workspaces.invalidHint': 'Diese Verknüpfung greift nicht; ändere oder löse sie.',
      'workspaces.applied': '„{name}“ ist mit „{title}“ verknüpft.',
      'workspaces.unbindDone': 'Die Persona von „{title}“ wurde entkoppelt.',
      'workspaces.applyFailed': 'Anwenden fehlgeschlagen: {reason}',
      'workspaces.pickPersona': 'Persona wählen',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': 'Sitzungs-Überschreibungen',
      'sessions.hint': 'Temporär in einer Sitzung geänderte Personas. Verschwindet die Sitzung, wird 30 Tage beobachtet und dann bereinigt, wenn sie nicht zurückkehrt.',
      'sessions.scanning': 'Wird geprüft…',
      'sessions.scanFailed': 'Prüfung nicht abgeschlossen: {reason}',
      'sessions.scanIncomplete': 'Der Host lieferte keine Sitzungsliste – es wird nichts entschieden: „nicht gesehen“ heißt nicht „gelöscht“.',
      'sessions.summary': '{total} insgesamt · in Beobachtung {markable} · bereinigbar {collectable} · beschädigt {quarantine}',
      'sessions.collect': 'Bereinigbare Einträge löschen',
      'sessions.collectArmed': '{count} Einträge löschen?',
      'sessions.collected': '{count} Einträge gelöscht.',
      'sessions.nothing': 'Nichts zu bereinigen.',
      'sessions.previewHint': 'Die Vorschau löscht nichts; gelöscht wird erst nach Bestätigung.',
      'group.tool': 'Interaktion und Oberfläche',
      'field.toolConfirm': 'Persona-Änderungen bestätigen',
      'field.quoteAsContext': 'Zitate als Kontext verwenden',
      'hint.quoteAsContext': 'Standardmäßig aus. DSH bringt bereits „Nachricht zitieren“ mit (Text in einer Antwort markieren → Zitieren: erscheint als sichtbarer, bearbeitbarer Block im Eingabefeld); nutze lieber diese Funktion. Aktivierst du diese Option, landet das Zitat nicht in deiner Nachricht, sondern reist als Laufzeitkontext mit der nächsten Anfrage.',
      'field.showOverviewInSidebar': 'Persona-Übersicht in der Seitenleiste anzeigen',
      'hint.showOverviewInSidebar': 'Standardmäßig aus, damit kein Platz in der Seitenleiste belegt wird; nach dem Aktivieren erscheint das Symbol. Die Übersicht lässt sich auch auf der Plugin-Detailseite öffnen.',
      'action.openOverview': 'Persona-Übersicht öffnen',
      'field.showQuickToggle': 'Schnellschalter im Eingabefeld anzeigen',
      'field.subagentInheritPersona': 'Subagenten erben die Persona',
      'hint.subagentInheritPersona': 'Subagenten sind Helfer, denen du Arbeit überträgst, keine Gesprächspartner. Standardmäßig übernehmen sie deine aktuelle Persona; schaltest du das ab, haben sie weder Charakter noch Anrede und arbeiten nur nach der Aufgabe.',
      'field.subagentPersona': 'Standard-Persona für Subagenten',
      'hint.subagentPersona': 'Ohne Vererbung haben Subagenten standardmäßig keine Persona; wähle hier eine Voreinstellung, wenn alle dieselbe tragen sollen.',
      'option.subagentPersonaNone': 'Keine (ohne Persona)',
      'hint.showQuickToggle': 'Der Knopf „Personalisierung ist aktiv“ links am Eingabefeld schaltet die Personalisierung ohne Umweg über die Einstellungen. Blendest du ihn aus, geht das nur noch in den Einstellungen.',
      'hint.overviewEntry': 'Öffnet das Persona-Übersichtspanel direkt auf der Plugin-Detailseite – auch wenn der Eintrag in der Seitenleiste aus ist, bleibt dieser Zugang.',
      'quote.actionFloat': 'Diesen Abschnitt zitieren',
      'quote.sentBadge': '{count} ausgewählte Textstellen',
      'quote.sentItem': 'Zitat {index}: {text}',
      'quote.queueMark': 'Mit Zitat',
      'quote.queueMarkHint': 'Diese wartende Nachricht nimmt beim Senden das aktuelle Zitat mit',
      'quote.actionHint': 'Markiere Text in einer Antwort und klicke hier, um ihn als Kontext mit der nächsten Anfrage zu senden',
      'quote.dockTitle': 'Zitate ({count})',
      'quote.clear': 'Leeren',
      'quote.remove': 'Dieses Zitat entfernen',
      'hint.toolConfirm': 'Ist das an, durchläuft eine Persona-Änderung des Agenten die Host-Genehmigung (einmal erlauben / ablehnen). Ist der Kanal nicht verfügbar, erscheint über dem Eingabefeld ein Vorschlag, der erst nach deiner Bestätigung wirksam wird.',
      'hint.toolConfirmDisabled': 'Der Genehmigungskanal ist in dieser Sitzung deaktiviert, es erscheint kein Fenster. Änderungen des Agenten kommen als Vorschlag über dem Eingabefeld.',
      'proposal.title': 'Agent schlägt eine Persona-Änderung vor',
      'proposal.note': 'Erst nach deiner Bestätigung wirksam',
      'proposal.allow': 'Einmal erlauben',
      'proposal.reject': 'Ablehnen',
      'proposal.gone': 'Dieser Vorschlag wurde bereits bearbeitet',
      // —— 变更记录（0.8.0）——
      'group.history': 'Änderungsverlauf',
      'history.empty': 'Noch keine Änderungen aufgezeichnet.',
      'history.loading': 'Wird geladen...',
      'history.loadFailed': 'Verlauf nicht lesbar: {reason}',
      'history.summary': 'Letzte {count} · maximal {max}',
      'history.prev': 'Zurück',
      'history.next': 'Weiter',
      'history.pageInfo': 'Seite {page} von {total} · {count} insgesamt',
      'history.clear': 'Verlauf leeren',
      'history.filterSource': 'Nach Quelle filtern',
      'history.filterAll': 'Alle Quellen',
      'history.export': 'Verlauf exportieren',
      'history.exported': '{count} Änderungen exportiert',
      'history.exportFailed': 'Verlauf konnte nicht exportiert werden: {reason}',
      'history.filteredSummary': '{count} von {total} gefiltert',
      'history.filterClear': 'Filter zurücksetzen',
      'history.clearAll': 'Gesamten Verlauf löschen',
      'history.clearAllArmed': 'Alle {total} Einträge löschen? (nicht nur die {count} gefilterten)',
      'history.filterAction': 'Nach Aktion filtern',
      'history.filterAllActions': 'Alle Aktionen',
      'history.action.save': 'Einstellungen speichern',
      'history.action.reset': 'Auf Standard zurücksetzen',
      'history.action.use': 'Preset anwenden',
      'history.action.savePreset': 'Preset speichern',
      'history.action.deletePreset': 'Preset löschen',
      'history.action.restorePreset': 'Preset wiederherstellen',
      'history.action.rollback': 'Rückgängig machen',
      'history.action.nickname': 'Spitzname ändern',
      'history.action.enable': 'Aktivieren',
      'history.action.disable': 'Deaktivieren',
      'history.action.set': 'Feld setzen',
      'history.action.confirm': 'Bestätigen',
      'history.action.setPersona': 'Persona festlegen',
      'history.action.import': 'Presets importieren',
      'history.action.update': 'Aktualisieren',
      'history.clearArmed': 'Bestätigen?',
      'history.clearDone': '{count} Einträge aus dem Verlauf gelöscht.',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**（连同它之后的）
      'history.restore': 'Diese Änderung rückgängig machen',
      'history.restoreArmed': 'Rückgängig?',
      'history.restoreDone': '{count} Änderungen rückgängig gemacht.',
      'history.restoreUnchanged': 'Vor dem Rückgängigmachen waren diese Änderungen bereits durch spätere Änderungen zurückgenommen.',
      'history.restorePreset': 'Diese Voreinstellung wiederherstellen',
      'history.restorePresetDone': 'Voreinstellung „{name}“ wiederhergestellt.',
      'history.restorePresetSkipped': '„{name}“ nicht wiederhergestellt: {reason}',
      'history.skip.exists': 'Es gibt bereits eine Voreinstellung mit diesem Namen',
      'history.skip.builtin': 'Das ist eine integrierte Voreinstellung',
      'history.skip.invalid-name': 'Ungültiger Name',
      'history.restoreSkippedNote': '{count} wiederhergestellt; {skipped} nicht wiederhergestellt.',
      'history.diverged': 'Der Verlauf passt nicht zur aktuellen Konfiguration; Rückgängig ist nicht möglich. Vielleicht wurde die Datei von Hand bearbeitet.',
      'history.warning': 'Der Verlauf ist eventuell unvollständig: {reason}',
      'history.footer': 'Macht Änderungen an Persona-Einstellungen, Voreinstellungen und Arbeitsbereich-Bindungen rückgängig.',
      'history.fields': 'Betrifft {fields}',
      'history.field.from': 'Vorher',
      'history.field.to': 'Nachher',
      'history.personasAdded': 'Voreinstellungen hinzugefügt {names}',
      'history.personasRemoved': 'Voreinstellungen gelöscht {names}',
      'history.personasUpdated': 'Voreinstellungen überschrieben {names}',
      'history.workspacesBound': 'Arbeitsbereich gebunden {names}',
      'history.workspacesUnbound': 'Arbeitsbereich gelöst {names}',
      'history.workspacesRebound': 'Bindung des Arbeitsbereichs geändert {names}',
      'transfer.title': 'Voreinstellungen übertragen',
      'transfer.hint': 'Überträgt nur eigene Voreinstellungen (weder „Über dich“ noch aktive Einstellungen). Der Import fügt nur hinzu, überschreibt keine Namensgleichen und ist über die Änderungshistorie rückgängig machbar.',
      'transfer.export': 'Voreinstellungspaket exportieren',
      'transfer.import': 'Voreinstellungspaket importieren',
      'transfer.exported': '{count} eigene Voreinstellungen exportiert',
      'transfer.imported': '{added} Voreinstellungen hinzugefügt, {skipped} übersprungen (gleicher Name oder gleicher Inhalt)',
      'transfer.failed': 'Voreinstellungspaket fehlgeschlagen: {reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      'history.labelSuffix': ': {label}',
      'history.source.web': 'Im Web gespeichert',
      'history.source.command': 'Slash-Befehl',
      'history.source.tool': 'Agent-Tool',
      'history.source.service': 'Plugin-Aufruf',
      'history.source.persona': 'Voreinstellung angewendet',
      'history.source.rollback': 'Rückgängig',
      'history.source.restorePersona': 'Voreinstellung wiederhergestellt',
      'history.source.import': 'Preset-Import',
      'history.field.personaRef': 'Gebundene Voreinstellung',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      'history.summaryCount': 'Letzte {count}',
      'history.entryHint': 'Änderungen lassen sich rückgängig machen',
      'history.entryHintMore': 'Der Änderungsverlauf liegt auf der Plugin-Detailseite (Plugin-Verwaltung → Installiert → dsh-soul): Dort machst du eine Änderung samt aller späteren rückgängig, stellst gelöschte Voreinstellungen wieder her und leerst den Verlauf.',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': 'Behaltene Einträge',
      'history.maxEntriesHint': 'Wie viele Einträge der Verlauf behält. Darüber hinaus werden die ältesten verworfen; je mehr, desto weiter reicht das Rückgängigmachen.',
      'history.maxEntriesDefault': '{count} Einträge (Standard)',
      'history.maxEntriesOption': '{count} Einträge',
      'history.maxEntriesSaved': '{count} Einträge werden behalten.',
      'history.timeJustNow': 'gerade eben',
      'history.timeMinutes': 'vor {count} Min.',
      'history.timeHours': 'vor {count} Std.',
      'history.timeDays': 'vor {count} Tagen',
      // 空值必须显式画出来：留空会被读成「渲染坏了」
      'history.valueEmpty': '(leer)',
      'history.emptyFields': 'Keine geänderten Felder',
      // 分区保存：按钮文字点名存的是哪一区
      'button.saveAbout': '„Über dich“ speichern',
      'button.saveTraits': 'Merkmale speichern',
      'notice.savedAbout': '„Über dich“ gespeichert.',
      'notice.savedTraits': '„Merkmale“ gespeichert.',
      'group.advanced': 'Erweiterte Optionen',
      'hint.immediateApply': 'Änderungen dieser Gruppe gelten sofort; Speichern ist nicht nötig.',
      'hint.needsSave': 'Speichern nötig',
      'hint.immediate': 'Sofort wirksam',
      'hint.reset': 'Setzt alle Persona- und Oberflächenfelder auf einmal auf die Standardwerte zurück und schreibt sie sofort.',
      'reset.confirmTitle': 'Auf Standardwerte zurücksetzen?',
      'reset.confirmBody': '„Über dich“, „Merkmale“ und „Interaktion und Oberfläche“ kehren zu den Standardwerten zurück.',
      'reset.confirmKeeps': 'Voreinstellungsbibliothek und Sitzungsverlauf bleiben unberührt.',
      'reset.confirmDraft': 'Es gibt ungespeicherte Änderungen: Das Zurücksetzen ändert nur die gespeicherte Konfiguration; diese Änderungen bleiben im Formular.',
      'reset.confirmButton': 'Zurücksetzen',
      'status.unsavedShort': 'Nicht gespeichert',
      'trail.colorInvalid': 'Die Farbe muss ein sechsstelliger Hex-Wert sein (z. B. #679EFE); noch nicht gespeichert.',
      'button.saving': 'Wird gespeichert...',
      'button.cancel': 'Abbrechen',
      'button.reset': 'Auf Standard zurücksetzen',
      'status.loading': 'Wird geladen...',
      'status.unsaved': 'Ungespeicherte Änderungen',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      'notice.saved': 'Einstellungen gespeichert.',
      'notice.noChanges': 'Keine Änderungen an der Konfiguration.',
      'notice.reset': 'Auf Standardwerte zurückgesetzt.',
      'notice.resetRecovered': 'Zurückgesetzt (beschädigte Konfiguration gesichert).',
      'notice.personaSaved': 'Voreinstellung „{name}“ gespeichert.',
      'notice.personaSavedAndApplied': 'Voreinstellung „{name}“ gespeichert und angewendet.',
      'personas.applyAfterSave': 'Nach dem Speichern anwenden',
      'sidebar.personaTip': 'Persona: {name}',
      'sidebar.personaRow': 'Persona',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Soul-Persona-Übersicht',
      'ov.current': 'Aktuell wirksam',
      'ov.global': 'Globale Konfiguration',
      'ov.managePersonas': 'Voreinstellungen verwalten',
      'ov.workspaces': 'Arbeitsbereichs-Verknüpfungen',
      'ov.wsCount': '{count} Arbeitsbereiche · nach letzter Aktivität',
      'ov.openDetail': 'Plugin-Detailseite öffnen',
      'ov.inheritGlobal': 'Global folgen',
      'ov.invalid': 'Persona „{name}“ existiert nicht mehr',
      'ov.fix': 'Reparieren',
      'ov.fixTitle': 'Persona wählen und neu verknüpfen',
      'ov.rebindPick': 'Verknüpfen mit:',
      'ov.switch': 'Verwenden (global) ▾',
      'ov.switchClose': 'Schließen ▴',
      'ov.switchTitle': 'Globale Persona wechseln',
      'ov.switchPick': 'Wechseln zu:',
      'ov.rebindNoPresets': 'Keine Persona verfügbar',
      'ov.sessionsCount': '{count} Sitzungen',
      'ov.presets': 'Voreinstellungsbibliothek',
      'ov.customGroup': 'Eigene ({count})',
      'ov.builtinGroup': 'Integriert ({count})',
      'ov.saveAs': 'Als Voreinstellung speichern…',
      'ov.manage': 'Verwalten',
      'ov.loading': 'Wird geladen…',
      'ov.loadFailed': 'Übersicht nicht lesbar: {reason}',
      'ov.emptyWorkspaces': 'Der Host lieferte keine Arbeitsbereiche.',
      'ov.sessionOverride': 'Überschreibung dieser Sitzung',
      'ov.sessionFollowWs': 'Arbeitsbereich folgen',
      'ov.sessionFollowUpper': 'Übergeordneter Konfiguration folgen',
      'ov.source.workspace': 'Arbeitsbereich-Überschreibung',
      'ov.source.directory': 'Verzeichnisbindung',
      'ov.source.global': 'Folgt globalen Einstellungen',
      'ov.fieldSources': 'Feldquellen',
      'ov.untitledSession': '(Sitzung ohne Titel)',
      'ov.blankSession': '(leere Sitzung · kein Gespräch)',
      'ov.showBlank': '{count} leere Sitzungen anzeigen',
      'ov.hideBlank': '{count} leere Sitzungen ausblenden',
      'ov.unassigned': 'Sitzungen ohne Arbeitsbereich',
      'ov.noteActivity': 'Es werden nur aktive Sitzungen gelistet (Grenze von agents.list() des Hosts). Die Sitzungszahl je Arbeitsbereich stammt aus dem Register und kann nicht geöffnete Sitzungen enthalten.',
      'ov.noteActivityUnknown': 'Sitzungszeiten nicht lesbar; Sortierung nach Aktivität nicht verfügbar.',
      'ov.noteInvalid': '„Reparieren“ bei einer ungültigen Verknüpfung öffnet die Plugin-Detailseite – dort lässt sich eine gültige Persona verknüpfen.',
      'ov.justNow': 'gerade eben',
      'ov.minutesAgo': 'vor {n} Min.',
      'ov.hoursAgo': 'vor {n} Std.',
      'ov.daysAgo': 'vor {n} Tagen',
      'ov.neverActive': 'Keine Sitzungen',
      'ov.customName': 'Benutzerdefiniert',
      'ov.moreSessions': '{count} ältere Sitzungen',
      'ov.openSessionTitle': 'Diese Sitzung in der Hauptansicht öffnen',
      'ov.openNoService': 'Wechsel nicht möglich: Diese Verbindung erhält den Arbeitsbereichs-Dienst nicht',
      'ov.openFailed': 'Sitzung konnte nicht geöffnet werden: {reason}',
      'ov.openErrorDismiss': 'Hinweis schließen',
      'ov.gcTitle': 'Pflege der Sitzungs-Überschreibungen',
      'ov.gcCheck': 'Prüfen',
      'ov.gcRecheck': 'Erneut prüfen',
      'ov.presetsHint': 'Voreinstellungen werden unter „Einstellungen → Personalisierung → Persona-Voreinstellungen“ angelegt, geändert und gelöscht.',
      'ov.filterArchivedMissing': 'Archivstatus nicht lesbar; archivierte Sitzungen können auftauchen.',
      'ov.filterChildrenMissing': 'Subagenten-Informationen nicht lesbar; es können Sitzungen zu viel erscheinen.',
      'ov.countMatchesSidebar': 'Nur in der Seitenleiste sichtbare Sitzungen (ohne archivierte und Subagenten-Sitzungen).',
      'ov.noteActivityHint': 'Aufklappen zeigt die aktiven Sitzungen dieses Arbeitsbereichs.',
      'personas.applyAfterSaveHint': 'Ohne Häkchen bleibt die aktuelle Konfiguration unverändert (das Formular kehrt zum Gespeicherten zurück)',
      'notice.personaUsed': 'Voreinstellung „{name}“ angewendet.',
      'notice.personaUnchanged': 'Die Voreinstellung entspricht der aktuellen Konfiguration.',
      'notice.personaDeleted': 'Voreinstellung „{name}“ gelöscht.',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ Einstellungen gespeichert',
      'toast.noChanges': '✅ Keine Änderungen',
      'toast.reset': '✅ Auf Standard zurückgesetzt',
      'toast.resetRecovered': '✅ Zurückgesetzt (beschädigte Konfiguration gesichert)',
      'toast.resetFailed': '❌ Zurücksetzen fehlgeschlagen',
      'toast.personaSaved': '✅ Voreinstellung gespeichert',
      'toast.personaUsed': '✅ Voreinstellung angewendet',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ Voreinstellung nur teilweise angewendet; ungültige Felder übersprungen: {fields}',
      'toast.personaUnchanged': 'ℹ Voreinstellung entspricht der Konfiguration',
      'toast.personaDeleted': '✅ Voreinstellung gelöscht',
      'prompt.title': 'Aktueller Prompt',
      'prompt.summaryEnabled': 'aktiviert',
      'prompt.summaryDisabled': 'deaktiviert',
      'prompt.summaryChars': '{n} Zeichen',
      'prompt.loading': 'Prompt wird geladen...',
      'prompt.empty': '(Personalisierung deaktiviert; der Prompt ist leer)',
      'prompt.chars': 'Aktuelle Zeichenzahl: {n}',
      'prompt.titleDraft': 'Prompt, der nach dem Speichern gilt',
      'prompt.summaryDraft': '{n} Zeichen · nicht gespeichert',
      'prompt.invalid': 'Diese Felder haben die Prüfung nicht bestanden und fehlen in der Vorschau: {fields}',
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Speichern fehlgeschlagen; prüfe die Konfiguration',
      'toast.fieldIgnored': 'Der Server hat dieses Feld nicht übernommen (möglicherweise muss dsh web neu gestartet werden)',
      'trail.enable': 'Lichtspur am Eingabefeld aktivieren',
      'field.runIndicator': 'Lichtspur in der Seitenleiste aktivieren',
      'field.runShape': 'Form',
      'runShape.ring': 'Vollring',
      'runShape.arc': 'Bogen',
      'runShape.spark': 'Vierstrahliger Stern',
      'runShape.dot': 'Punkt',
      'hint.runIndicator': 'Während eine Sitzung läuft, bekommt ihre Zeile einen wandernden Rahmen, einen sehr leichten Hintergrund und einen fetten Titel; Farbe und Tempo folgen den Leuchtspur-Einstellungen. Ausgeschaltet bleibt alles wie im Original des Hosts.',
      'trail.color': 'Farbe der Lichtspur',
      'trail.speed': 'Geschwindigkeit',
      'trail.speed.slow': 'Langsam',
      'trail.speed.normal': 'Mittel',
      'trail.speed.fast': 'Schnell',
      'trail.width': 'Dicke der Lichtspur',
      'trail.width.thin': 'Dünn',
      'trail.width.normal': 'Mittel',
      'trail.width.thick': 'Dick',
      'trail.appearance': 'Farbe und Tempo der Leuchtspur',
      'hint.trailShared': 'Eingabefeld und Seitenleiste teilen diese Farbe und Geschwindigkeit.',
      'runPreview.on': 'An',
      'runPreview.off': 'Aus',
      'runPreview.title': 'Anmeldeablauf überarbeiten',
      'runPreview.hint': 'Nur zur Veranschaulichung: links aus, rechts an; folgt nicht dem Schalter oben',
      'trail.preview': 'Beispiel',
      'trail.previewText': 'Während der Agent antwortet, zeigt der Rand des Eingabefelds eine Lichtspur',
      'hint.trail': 'Während der Agent antwortet, läuft eine Lichtspur am Rand des Eingabefelds entlang. Klicke ein Farbmuster, nutze die Pipette oder gib einen Hex-Wert ein (z. B. #679EFE).',
      'field.languageUseUi': 'Sprache der Oberfläche verwenden ({language})',
      'hint.languageUseUi': 'Setzt die Ausgabesprache auf die aktuelle Oberflächensprache. Nur dieses eine Mal; später lässt sie sich weiterhin manuell umstellen.',
      'personas.instructionsLangNote': 'Der Anweisungstext folgt der Ausgabesprache (aktuell: {language})'
    }

    // pt 词典：本仓库自行翻译（0.16.0）。键集与键序必须与 zh 完全一致（verify-client
    // 逐键比对）。术语：Sessão / Espaço de trabalho / Predefinição / Subagente；
    // «人设» → «persona»（termo de produto, não a pessoa humana）。
    const pt = {
      'nav.label': 'Personalização',
      'nav.panelLabel': 'Visão geral de personas do Soul',
      'settings.title': 'Configurações de personalização',
      'accordion.filled': 'campos preenchidos',
      'accordion.empty': 'não preenchido',
      // 分组摘要在「拉取失败」时的显示（折叠态下用户只看得到这一行）
      'accordion.loadFailed': 'Falha ao carregar',
      'accordion.personas': 'predefinições',
      'accordion.on': 'ativado',
      'accordion.off': 'desativado',
      'toggle.enabled': 'Ativar a personalização',
      'quick.enable': 'Ativar personalização',
      'quick.disable': 'Desativar personalização',
      'quick.statusEnabled': 'Personalização ativada',
      'quick.custom': 'Personalizado',
      'quick.statusDisabled': 'Personalização desativada',
      // 快捷开关保存失败时的兜底文案（有服务端 error 时优先显示它）
      'quick.toggleFailed': 'Falha ao salvar; tente novamente',
      'group.aboutYou': 'Sobre você',
      'field.nickname': 'Apelido',
      'hint.nickname': 'O nome pelo qual o agente se dirige a você nas respostas.',
      'field.nicknamePlaceholder': 'Digite seu apelido; as respostas vão chamá-lo assim',
      'field.occupation': 'Profissão',
      'hint.occupation': 'Ajuda o agente a situar seu perfil técnico e o ângulo das suas perguntas.',
      'field.occupationPlaceholder': 'Ex.: engenheiro de software, estudante, gerente de produto',
      'field.bio': 'Autoapresentação',
      'hint.bio': 'Uma linha de contexto para as respostas combinarem melhor com sua situação.',
      'field.bioPlaceholder': 'Apresente-se brevemente para respostas mais adequadas ao seu contexto',
      'group.traits': 'Características',
      'traits.scopeNote': 'As características salvas aqui não se aplicam a espaços de trabalho nem a diretórios com uma persona vinculada.',
      'traits.scopeNoteMore': 'Prioridade: ajuste por sessão > vínculo de espaço de trabalho > vínculo de diretório > configurações globais. Um vínculo é uma substituição parcial: assume apenas os campos declarados por essa persona. “Sobre você” (apelido, profissão, autoapresentação) fica fora dos vínculos e sempre usa os valores daqui.',
      'field.style': 'Estilo e tom da resposta',
      'hint.style': 'Define o estilo e o tom com que o agente responde; sem efeito nas funcionalidades.',
      'field.headingLists': 'Títulos e listas',
      'hint.headingLists': 'Controla o quanto as respostas usam títulos e listas.',
      'field.emoji': 'Emoji',
      'hint.emoji': 'Controla o quanto as respostas usam emojis.',
      'field.tables': 'Tabelas',
      'hint.tables': 'Controla o quanto as respostas usam tabelas.',
      'field.warmth': 'Acolhimento',
      'hint.warmth': 'Controla o quanto as respostas soam calorosas e próximas.',
      'field.enthusiasm': 'Entusiasmo',
      'hint.enthusiasm': 'Controla o quanto as respostas soam enérgicas e animadas.',
      'field.replyLength': 'Comprimento da resposta',
      'field.activePersonaName': 'Última predefinição usada',
      'hint.replyLength': 'Controla o tamanho das respostas; “Equilibrado” não impõe limite e deixa a decisão com o agente.',
      'field.language': 'Idioma de saída',
      'hint.language': 'Interruptor global: define o idioma das respostas e dos prompts. Não é característica da persona e não faz parte das predefinições.',
      'field.instructions': 'Instruções personalizadas',
      'hint.instructions': 'Acrescenta exigências de papel, hábitos ou outras preferências; evite repetir o estilo definido acima.',
      'field.instructionsPlaceholder': 'Digite instruções personalizadas: outros comportamentos, estilo de resposta, tom etc.',
      'group.personas': 'Predefinições de persona',
      'personas.save': 'Salvar a configuração atual como predefinição',
      'personas.saveAs': 'Salvar como predefinição global…',
      'personas.updateTo': 'Atualizar a predefinição global',
      'personas.updateNone': 'Ainda não há predefinições próprias para atualizar. As integradas não podem ser alteradas.',
      'personas.updateCovers': 'Gravará na predefinição escolhida os campos de persona além de “Sobre você” (estilo, características, comprimento, instruções).',
      'personas.updateExcludes': 'Não inclui apelido, profissão nem autoapresentação — eles não fazem parte das predefinições.',
      'notice.personaUpdated': 'Predefinição “{name}” atualizada.',
      'personas.saveNameLabel': 'Nome da nova predefinição',
      'personas.artLabel': 'Ilustração (opcional)',
      'personas.artReplace': 'Trocar imagem',
      'personas.artClear': 'Remover ilustração',
      'personas.artUpdated': 'Ilustração atualizada',
      'personas.artCleared': 'Ilustração padrão restaurada',
      'personas.artNone': 'Nenhuma selecionada',
      'personas.artRemove': 'Remover',
      'personas.artHint': 'PNG / JPEG / WebP, de preferência quadrada, até 1,5 MB.',
      'personas.artPromptCopy': 'Copiar prompt de imagem',
      'personas.artPromptDone': 'Copiado',
      'personas.artPromptShort': 'Prompt',
      'personas.artPromptCopied': 'Prompt copiado — cole no seu gerador de imagens',
      'personas.artPromptFailed': 'Não foi possível copiar o prompt',
      'personas.artPromptManualTitle': 'Copiar o prompt manualmente',
      'personas.artPromptManual': 'O navegador bloqueou a cópia automática. O texto abaixo já está selecionado: pressione Ctrl+C (⌘C no Mac).',
      'personas.artTooLarge': 'A imagem passa de 1,5 MB',
      'personas.artUnsupported': 'Não foi possível abrir a imagem — converta antes para PNG / JPEG / WebP.',
      'personas.artType': 'Só PNG / JPEG / WebP são aceitos',
      'personas.artReadFailed': 'Não foi possível ler a imagem',
      'personas.artUploadFailed': 'A ilustração não foi enviada (o predefinido foi salvo)',
      'personas.saveConfirm': 'Salvar',
      'personas.saveCovers': 'Será salvo: estilo e tom, características, comprimento da resposta, idioma de saída, instruções personalizadas',
      'personas.saveExcludes': 'Não inclui: apelido, profissão, autoapresentação (fazem parte de “Sobre você” e as predefinições não os alteram)',
      'personas.saveDraftWarn': 'Há edições não salvas no formulário: ao salvar a predefinição, o formulário inteiro volta às configurações salvas e essas edições são perdidas.',
      'personas.confirmDeleteShort': 'Confirmar exclusão?',
      // —— 卡背（详情面）——
      'personas.details': 'Detalhes',
      'personas.flipBack': 'Voltar',
      'personas.dims': 'Dimensões da persona',
      'personas.customInstructions': 'Instruções personalizadas',
      'personas.dimDefault': 'Padrão',
      'personas.noCustomInstructions': 'Esta persona não tem instruções personalizadas',
      'personas.savePlaceholder': 'Nome da predefinição (1-30 caracteres)',
      'personas.use': 'Usar (global)',
      'personas.active': 'Em uso',
      'personas.delete': 'Excluir',
      'personas.prev': 'Predefinição anterior',
      'personas.next': 'Próxima predefinição',
      'personas.confirmDelete': 'Excluir a predefinição “{name}”?',
      'personas.empty': 'Ainda não há predefinições; salve a configuração atual para alternar com um clique',
      // 列表拉取失败（此前是空 catch ⇒ 界面会永远停在「加载中...」）
      'personas.loadFailed': 'Falha ao carregar as predefinições: {reason}',
      'personas.builtin': 'Integrada',
      'personas.drift': 'A configuração atual não corresponde a nenhuma predefinição.',
      'personas.driftAction': 'Salvar como nova predefinição',
      'personas.hint': 'As predefinições contêm apenas a persona do agente; seu apelido e sua autoapresentação não mudam ao trocar de predefinição.',
      'personas.hintDetail': 'Uma predefinição inclui estilo, características (títulos e listas / emoji / tabelas / acolhimento / entusiasmo), comprimento da resposta, idioma de saída e instruções personalizadas; não inclui apelido, profissão nem autoapresentação de “Sobre você”. As predefinições integradas vêm com o plugin e não podem ser excluídas.',
      'style.professional': 'Profissional e rigoroso',
      'style.casual': 'Descontraído e natural',
      'style.humorous': 'Bem-humorado',
      'style.roast': 'Debochado',
      'style.efficient': 'Eficiente e direto',
      'trait.headingLists.default': 'Padrão',
      'trait.headingLists.more': 'Mais (formatação clara, títulos e listas)',
      'trait.headingLists.less': 'Menos (mais texto em parágrafos)',
      'trait.emoji.default': 'Padrão',
      'trait.emoji.more': 'Mais (emojis com frequência)',
      'trait.emoji.less': 'Menos (emojis no mínimo)',
      'trait.tables.default': 'Padrão',
      'trait.tables.more': 'Mais (tabelas para comparações e vários campos)',
      'trait.tables.less': 'Menos (sem tabelas; listas ou parágrafos)',
      'trait.warmth.default': 'Padrão',
      'trait.warmth.more': 'Mais (mais caloroso e próximo)',
      'trait.warmth.less': 'Menos (mais profissional e factual)',
      'trait.enthusiasm.default': 'Padrão',
      'trait.enthusiasm.more': 'Mais (mais enérgico e animado)',
      'trait.enthusiasm.less': 'Menos (mais calmo e sereno)',
      'trait.replyLength.concise': 'Conciso (só o essencial, sem desenvolver)',
      'trait.replyLength.normal': 'Equilibrado (sem restrição extra)',
      'trait.replyLength.detailed': 'Detalhado (desenvolve contexto e raciocínio)',
      // 预设行摘要用的短标签（trait.* 的完整说明太长，一行放不下）
      'meta.replyLength.concise': 'Conciso',
      'meta.replyLength.detailed': 'Detalhado',
      'meta.headingLists.more': 'Mais listas',
      'meta.headingLists.less': 'Menos listas',
      'meta.emoji.more': 'Mais emoji',
      'meta.emoji.less': 'Menos emoji',
      'meta.tables.more': 'Mais tabelas',
      'meta.tables.less': 'Menos tabelas',
      'meta.warmth.more': 'Mais acolhedor',
      'meta.warmth.less': 'Mais formal',
      'meta.enthusiasm.more': 'Mais animado',
      'meta.enthusiasm.less': 'Mais sereno',
      'meta.language.zh': 'Chinês',
      'meta.language.en': 'Inglês',
      // —— 工作区绑定（0.8.1）——
      'group.bindings': 'Vínculos de espaços de trabalho',
      'bindings.hint': 'Um vínculo lembra um diretório, não uma sessão: as sessões abertas nesse diretório (e nos subdiretórios) usam esta persona automaticamente. Vale na hora para as sessões ativas; os outros diretórios não são afetados.',
      // 当前会话目录卡
      'bindings.currentTitle': 'Diretório da sessão atual',
      'bindings.noSession': 'Não há sessão ativa, então não há “o que está em uso” para mostrar.',
      'bindings.noCwd': 'Esta sessão não tem diretório de trabalho, então nenhum vínculo se aplica — ela usará a configuração global.',
      'bindings.effective': 'Persona efetiva',
      'bindings.source': 'Origem',
      'bindings.sourceGlobal': 'Configuração global (rege os diretórios sem vínculo)',
      'bindings.sourceInherited': '{dir} (herdado do diretório superior)',
      'bindings.choose': 'Escolher diretório…',
      'bindings.manualLabel': 'Caminho do diretório',
      'bindings.manualPlaceholder': 'Cole um caminho absoluto, por ex. D:\\projeto-a',
      'bindings.bindDir': 'Usar (diretório)',
      // 结果提示：就地在分组内显示绿字/红字（与变更记录同款，不用 toast）
      'bindings.needDir': 'Digite um diretório ou clique em “Escolher diretório…”.',
      'bindings.bound': 'Vinculado: {dir} → {name}',
      'bindings.unbound': 'Vínculo removido: {dir}',
      'bindings.unbindMissing': 'Este vínculo não está mais na lista (excluído em outro lugar?); recarregue a página.',
      'bindings.pickerUnavailable': 'Esta conexão não consegue abrir o seletor de diretórios do sistema; cole o caminho à mão.',
      'bindings.moreSessions': 'mais {count} sessões ativas',
      // 绑定列表
      'bindings.listTitle': 'Diretórios vinculados',
      'bindings.loading': 'Carregando...',
      'bindings.loadFailed': 'Não foi possível ler os vínculos: {reason}',
      'bindings.empty': 'Nenhum diretório vinculado ainda.',
      'bindings.count': '{count} no total · máximo {max}',
      'bindings.here': 'Diretório atual',
      'bindings.persona': 'Persona usada',
      'bindings.unbind': 'Desvincular',
      'bindings.unbindArmed': 'Confirmar?',
      'bindings.invalid': 'A persona “{name}” não existe mais',
      'bindings.invalidHint': 'Este vínculo não vai valer; altere-o ou desvincule.',
      'bindings.dropped': '{count} linhas inválidas foram ignoradas.',
      'bindings.warning': 'A tabela de vínculos pode estar incompleta: {reason}',
      'bindings.maxPath': 'Limite de caminho: {max} caracteres.',
      'bindings.fallback': 'Diretórios sem vínculo usam a configuração global',
      'bindings.change': 'Alterar',
      // —— 会话级人设（0.9.0-d）——
      'session.tabLabel': 'Persona',
      'session.title': 'Persona desta sessão',
      'session.current': 'Em vigor',
      'session.workspace': 'Espaço de trabalho',
      'session.workspaceUnknown': 'Não pertence a nenhum espaço de trabalho',
      'session.source.global': 'Configuração global',
      'session.source.workspace': 'Espaço de trabalho “{name}”',
      'session.source.directory': 'Vínculo de diretório',
      'session.source.session': 'Substituição temporária desta sessão',
      'session.noPersona': 'Personalizado (não corresponde a nenhuma predefinição)',
      'session.overrideTitle': 'Mudar temporariamente',
      'session.overrideHint': 'Afeta apenas esta sessão; as novas seguem o espaço de trabalho ou a configuração global.',
      'session.pickPersona': 'Mudar para uma predefinição…',
      'session.customOverrides': 'Campos personalizados',
      'session.clear': 'Remover a persona temporária desta sessão',
      'session.cleared': 'A persona temporária foi removida; agora vale a configuração superior.',
      'session.applied': 'Esta sessão agora usa “{name}”.',
      'session.loading': 'Carregando...',
      'session.loadFailed': 'Não foi possível ler a persona desta sessão: {reason}',
      'session.applyFailed': 'Falha ao aplicar: {reason}',
      'session.noOverrides': 'Nenhuma substituição temporária.',
      'session.badge': 'Com substituição',
      // 输入框标签的来源层级：告诉用户「现在这个人设是哪一层定的」
      'quick.scopeSession': 'Substituição desta sessão',
      'quick.scopeWorkspace': 'Espaço de trabalho “{name}”',
      'quick.scopeDirectory': 'Vínculo de diretório',
      'quick.scopeGlobal': 'Configuração global',
      'quick.scopeUnknown': 'Estado da sessão desconhecido',
      // 设置页预设行的作用域标注：设置页没有会话上下文，写的是**全局**
      'personas.scopeGlobal': 'Global',
      // 卡面按钮：与设置页「使用 / 使用中」同一套语义，只是措辞更贴会话语境
      'session.useCard': 'Usar (esta sessão)',
      'session.pickHint': 'Clique em um cartão à esquerda para ver aqui a persona completa.',
      'session.chipInUse': 'Em uso',
      // —— 工作区人设（详情页，0.9.0-e）——
      'workspaces.title': 'Persona do espaço de trabalho',
      'workspaces.count': '{bound} / {total} vinculados',
      'workspaces.hint': 'A persona de um espaço de trabalho vale apenas para as sessões dele; as sem vínculo seguem a configuração global.',
      'workspaces.unbound': 'Sem vínculo',
      'workspaces.bind': 'Usar (espaço de trabalho)',
      'workspaces.rebind': 'Alterar vínculo',
      'workspaces.unbind': 'Remover vínculo',
      'workspaces.unbindArmed': 'Confirmar?',
      'workspaces.empty': 'Ainda não há espaços de trabalho. Adicione um na barra lateral e volte aqui para configurar a persona.',
      'workspaces.loading': 'Carregando...',
      'workspaces.loadFailed': 'Não foi possível ler os espaços de trabalho: {reason}',
      'workspaces.serverProblem': 'Serviço do host indisponível: {reason}',
      'workspaces.invalid': 'A persona “{name}” não existe mais',
      'workspaces.invalidHint': 'Este vínculo não vai valer; altere-o ou desvincule.',
      'workspaces.applied': '“{name}” foi vinculada a “{title}”.',
      'workspaces.unbindDone': 'O vínculo da persona de “{title}” foi removido.',
      'workspaces.applyFailed': 'Falha ao aplicar: {reason}',
      'workspaces.pickPersona': 'Escolher persona',
      // —— 会话覆盖清理（0.9.0-f）——
      'sessions.title': 'Substituições por sessão',
      'sessions.hint': 'Personas alteradas temporariamente em uma sessão. Quando a sessão desaparece, observamos por 30 dias e limpamos se ela não voltar.',
      'sessions.scanning': 'Verificando…',
      'sessions.scanFailed': 'Não foi possível concluir a verificação: {reason}',
      'sessions.scanIncomplete': 'O host não forneceu a lista de sessões, então nada é decidido — “não visto” não é “excluído”.',
      'sessions.summary': '{total} no total · em observação {markable} · removíveis {collectable} · corrompidos {quarantine}',
      'sessions.collect': 'Limpar os removíveis',
      'sessions.collectArmed': 'Limpar {count} itens?',
      'sessions.collected': '{count} itens removidos.',
      'sessions.nothing': 'Nada para limpar.',
      'sessions.previewHint': 'A prévia não exclui nada; a limpeza só ocorre após confirmar.',
      'group.tool': 'Interação e interface',
      'field.toolConfirm': 'Confirmar mudanças de persona',
      'field.quoteAsContext': 'Usar citações como contexto',
      'hint.quoteAsContext': 'Desativado por padrão. O DSH já traz “Citação de mensagem” (selecione texto em uma resposta → Citar: entra no campo de entrada como bloco visível e editável), então prefira esse recurso. Se ativar esta opção, a citação não entra na sua mensagem: ela viaja como contexto de execução com a próxima requisição.',
      'field.showOverviewInSidebar': 'Mostrar a visão geral de personas na barra lateral',
      'hint.showOverviewInSidebar': 'Desativado por padrão para não ocupar espaço na barra lateral; ao ativar, o ícone aparece. Também é possível abrir a visão geral na página de detalhes do plugin.',
      'action.openOverview': 'Abrir a visão geral de personas',
      'field.showQuickToggle': 'Mostrar o interruptor rápido do campo de entrada',
      'field.subagentInheritPersona': 'Subagentes herdam a persona',
      'hint.subagentInheritPersona': 'Subagentes são assistentes a quem você delega trabalho, não interlocutores. Por padrão herdam sua persona atual; se desativar, não levam caráter nem forma de tratamento e trabalham apenas conforme a tarefa.',
      'field.subagentPersona': 'Persona padrão dos subagentes',
      'hint.subagentPersona': 'Sem herança, os subagentes não têm persona por padrão; escolha aqui uma predefinição se todos devem compartilhar uma.',
      'option.subagentPersonaNone': 'Nenhuma (sem persona)',
      'hint.showQuickToggle': 'O botão “Personalização ativada” à esquerda do campo de entrada permite ativar ou desativar sem abrir as configurações. Se ocultá-lo, só dá para alternar nas configurações.',
      'hint.overviewEntry': 'Abre o painel de visão geral de personas direto na página de detalhes do plugin — mesmo com a entrada da barra lateral desativada, este acesso continua.',
      'quote.actionFloat': 'Citar este trecho',
      'quote.sentBadge': '{count} trechos citados',
      'quote.sentItem': 'Citação {index}: {text}',
      'quote.queueMark': 'Com citação',
      'quote.queueMarkHint': 'Esta mensagem na fila levará a citação atual ao ser enviada',
      'quote.actionHint': 'Selecione texto em uma resposta e clique aqui para enviá-lo como contexto na próxima requisição',
      'quote.dockTitle': 'Citações ({count})',
      'quote.clear': 'Limpar',
      'quote.remove': 'Remover esta citação',
      'hint.toolConfirm': 'Quando ativado, mudanças de persona pelo agente passam pela aprovação do host (permitir uma vez / recusar). Se o canal estiver indisponível, uma proposta aparece acima do campo de entrada e só vale após sua confirmação.',
      'hint.toolConfirmDisabled': 'O canal de aprovação está desativado nesta sessão, então nenhum painel aparece. Mudanças do agente chegam como proposta acima do campo de entrada.',
      'proposal.title': 'O agente propõe alterar a persona',
      'proposal.note': 'Nada muda até você confirmar',
      'proposal.allow': 'Permitir uma vez',
      'proposal.reject': 'Recusar',
      'proposal.gone': 'Esta proposta já foi tratada',
      // —— 变更记录（0.8.0）——
      'group.history': 'Histórico de alterações',
      'history.empty': 'Ainda não há alterações registradas.',
      'history.loading': 'Carregando...',
      'history.loadFailed': 'Não foi possível ler o histórico: {reason}',
      'history.summary': 'Últimas {count} · máximo {max}',
      'history.prev': 'Anterior',
      'history.next': 'Próxima',
      'history.pageInfo': 'Página {page} de {total} · {count} no total',
      'history.clear': 'Limpar o histórico',
      'history.filterSource': 'Filtrar por origem',
      'history.filterAll': 'Todas as origens',
      'history.export': 'Exportar histórico',
      'history.exported': '{count} registros de alterações exportados',
      'history.exportFailed': 'Falha ao exportar o histórico: {reason}',
      'history.filteredSummary': '{count} de {total} após filtrar',
      'history.filterClear': 'Limpar filtro',
      'history.clearAll': 'Apagar todo o histórico',
      'history.clearAllArmed': 'Apagar todos os {total} registros? (não só os {count} filtrados)',
      'history.filterAction': 'Filtrar por ação',
      'history.filterAllActions': 'Todas as ações',
      'history.action.save': 'Salvar configurações',
      'history.action.reset': 'Restaurar padrão',
      'history.action.use': 'Aplicar predefinição',
      'history.action.savePreset': 'Salvar predefinição',
      'history.action.deletePreset': 'Excluir predefinição',
      'history.action.restorePreset': 'Restaurar predefinição',
      'history.action.rollback': 'Desfazer',
      'history.action.nickname': 'Alterar apelido',
      'history.action.enable': 'Ativar',
      'history.action.disable': 'Desativar',
      'history.action.set': 'Definir campo',
      'history.action.confirm': 'Confirmar',
      'history.action.setPersona': 'Definir persona',
      'history.action.import': 'Importar predefinições',
      'history.action.update': 'Atualizar',
      'history.clearArmed': 'Confirmar?',
      'history.clearDone': '{count} alterações removidas do histórico.',
      // 按钮用「撤销」而不是「恢复」：点一条记录的结果是**把这一次改动撤掉**（连同它之后的）
      'history.restore': 'Desfazer esta alteração',
      'history.restoreArmed': 'Desfazer?',
      'history.restoreDone': '{count} alterações desfeitas.',
      'history.restoreUnchanged': 'Antes de desfazer, essas alterações já tinham sido revertidas por mudanças posteriores.',
      'history.restorePreset': 'Restaurar esta predefinição',
      'history.restorePresetDone': 'Predefinição “{name}” restaurada.',
      'history.restorePresetSkipped': '“{name}” não foi restaurada: {reason}',
      'history.skip.exists': 'Já existe uma predefinição com esse nome',
      'history.skip.builtin': 'É uma predefinição integrada',
      'history.skip.invalid-name': 'Nome inválido',
      'history.restoreSkippedNote': '{count} restauradas; {skipped} não restauradas.',
      'history.diverged': 'O histórico não bate com a configuração atual, então não é possível desfazer. Talvez alguém tenha editado o arquivo à mão.',
      'history.warning': 'O histórico pode estar incompleto: {reason}',
      'history.footer': 'Desfaz alterações de configuração de persona, predefinições e vínculos de espaços de trabalho.',
      'history.fields': 'Envolve {fields}',
      'history.field.from': 'Antes',
      'history.field.to': 'Depois',
      'history.personasAdded': 'Predefinições adicionadas {names}',
      'history.personasRemoved': 'Predefinições excluídas {names}',
      'history.personasUpdated': 'Predefinições sobrescritas {names}',
      'history.workspacesBound': 'Espaço de trabalho vinculado {names}',
      'history.workspacesUnbound': 'Espaço de trabalho desvinculado {names}',
      'history.workspacesRebound': 'Vinculação do espaço de trabalho alterada {names}',
      'transfer.title': 'Migrar predefinições',
      'transfer.hint': 'Migra apenas predefinições próprias (não «Sobre você» nem a configuração ativa). A importação só adiciona, não sobrescreve nomes iguais e pode ser desfeita no histórico.',
      'transfer.export': 'Exportar pacote de predefinições',
      'transfer.import': 'Importar pacote de predefinições',
      'transfer.exported': '{count} predefinições próprias exportadas',
      'transfer.imported': '{added} predefinições adicionadas, {skipped} ignoradas (nome repetido ou conteúdo idêntico)',
      'transfer.failed': 'Falha na operação do pacote de predefinições: {reason}',
      // —— label：条目的人类可读上下文（0.8.0 打磨）——
      'history.labelSuffix': ': {label}',
      'history.source.web': 'Salvo pela web',
      'history.source.command': 'Comando de barra',
      'history.source.tool': 'Ferramenta do agente',
      'history.source.service': 'Chamada do plugin',
      'history.source.persona': 'Aplicar predefinição',
      'history.source.rollback': 'Desfazer',
      'history.source.restorePersona': 'Restaurar predefinição',
      'history.source.import': 'Importar predefinições',
      'history.field.personaRef': 'Predefinição vinculada',
      // —— 变更记录：列表渲染补充（0.8.0-d）——
      'history.summaryCount': 'Últimas {count}',
      'history.entryHint': 'As alterações podem ser desfeitas',
      'history.entryHintMore': 'O histórico fica na página de detalhes do plugin (Gerenciador de plugins → Instalados → dsh-soul): ali se desfaz uma alteração e todas as posteriores, restauram-se predefinições excluídas e limpa-se o histórico.',
      // —— 变更记录保留条数（0.8.0 打磨）——
      'history.maxEntries': 'Entradas mantidas',
      'history.maxEntriesHint': 'Quantas entradas o histórico mantém. Acima disso, as mais antigas são descartadas; quanto mais, mais longe se pode desfazer.',
      'history.maxEntriesDefault': '{count} entradas (padrão)',
      'history.maxEntriesOption': '{count} entradas',
      'history.maxEntriesSaved': '{count} entradas serão mantidas.',
      'history.timeJustNow': 'agora mesmo',
      'history.timeMinutes': 'há {count} min',
      'history.timeHours': 'há {count} h',
      'history.timeDays': 'há {count} dias',
      // 空值必须显式画出来：留空会被读成「渲染坏了」
      'history.valueEmpty': '(vazio)',
      'history.emptyFields': 'Nenhum campo alterado',
      // 分区保存：按钮文字点名存的是哪一区
      'button.saveAbout': 'Salvar “Sobre você”',
      'button.saveTraits': 'Salvar características',
      'notice.savedAbout': '“Sobre você” salvo.',
      'notice.savedTraits': '“Características” salvas.',
      'group.advanced': 'Opções avançadas',
      'hint.immediateApply': 'As mudanças deste grupo valem na hora; não é preciso salvar.',
      'hint.needsSave': 'Precisa salvar',
      'hint.immediate': 'Aplicado na hora',
      'hint.reset': 'Restaura de uma vez todos os campos de persona e de interface para os padrões e os grava imediatamente.',
      'reset.confirmTitle': 'Restaurar os padrões?',
      'reset.confirmBody': '“Sobre você”, “Características” e “Interação e interface” voltarão aos padrões.',
      'reset.confirmKeeps': 'A biblioteca de predefinições e o histórico de sessões não são afetados.',
      'reset.confirmDraft': 'Há edições não salvas: a restauração muda apenas a configuração salva; essas edições continuam no formulário.',
      'reset.confirmButton': 'Restaurar',
      'status.unsavedShort': 'Não salvo',
      'trail.colorInvalid': 'A cor deve ser hexadecimal de 6 dígitos (por ex. #679EFE); ainda não salva.',
      'button.saving': 'Salvando...',
      'button.cancel': 'Cancelar',
      'button.reset': 'Restaurar padrão',
      'status.loading': 'Carregando...',
      'status.unsaved': 'Há alterações não salvas',
      // —— 内联绿字（对齐宿主模型设置页的 savedNotice）——
      'notice.saved': 'Configurações salvas.',
      'notice.noChanges': 'Nenhuma alteração na configuração.',
      'notice.reset': 'Padrões restaurados.',
      'notice.resetRecovered': 'Padrões restaurados (a configuração danificada foi salva como cópia).',
      'notice.personaSaved': 'Predefinição “{name}” salva.',
      'notice.personaSavedAndApplied': 'Predefinição “{name}” salva e aplicada.',
      'personas.applyAfterSave': 'Aplicar ao salvar',
      'sidebar.personaTip': 'Persona: {name}',
      'sidebar.personaRow': 'Persona',
      // —— 侧栏「Soul 人设总览」面板 ——
      'ov.title': 'Visão geral de personas do Soul',
      'ov.current': 'Em vigor',
      'ov.global': 'Configuração global',
      'ov.managePersonas': 'Gerenciar predefinições',
      'ov.workspaces': 'Vínculos de espaços de trabalho',
      'ov.wsCount': '{count} espaços de trabalho · por atividade recente',
      'ov.openDetail': 'Abrir a página de detalhes do plugin',
      'ov.inheritGlobal': 'Seguir a global',
      'ov.invalid': 'A persona “{name}” não existe mais',
      'ov.fix': 'Reparar',
      'ov.fixTitle': 'Escolher uma persona para revincular',
      'ov.rebindPick': 'Vincular a:',
      'ov.switch': 'Usar (global) ▾',
      'ov.switchClose': 'Fechar ▴',
      'ov.switchTitle': 'Trocar a persona global',
      'ov.switchPick': 'Trocar para:',
      'ov.rebindNoPresets': 'Nenhuma persona disponível',
      'ov.sessionsCount': '{count} sessões',
      'ov.presets': 'Biblioteca de predefinições',
      'ov.customGroup': 'Próprias ({count})',
      'ov.builtinGroup': 'Integradas ({count})',
      'ov.saveAs': 'Salvar como predefinição…',
      'ov.manage': 'Gerenciar',
      'ov.loading': 'Carregando…',
      'ov.loadFailed': 'Não foi possível ler a visão geral: {reason}',
      'ov.emptyWorkspaces': 'O host não retornou nenhum espaço de trabalho.',
      'ov.sessionOverride': 'Substituição desta sessão',
      'ov.sessionFollowWs': 'Seguir o espaço de trabalho',
      'ov.sessionFollowUpper': 'Seguir a configuração superior',
      'ov.source.workspace': 'Substituição do espaço de trabalho',
      'ov.source.directory': 'Vinculação de diretório',
      'ov.source.global': 'Segue o global',
      'ov.fieldSources': 'Origem dos campos',
      'ov.untitledSession': '(sessão sem título)',
      'ov.blankSession': '(sessão vazia · sem conversa)',
      'ov.showBlank': 'Mostrar {count} sessões vazias',
      'ov.hideBlank': 'Ocultar {count} sessões vazias',
      'ov.unassigned': 'Sessões sem espaço de trabalho',
      'ov.noteActivity': 'Só são listadas sessões ativas (limite de agents.list() do host). O número de sessões de cada espaço de trabalho vem do registro e pode incluir sessões não abertas.',
      'ov.noteActivityUnknown': 'Não é possível ler o horário das sessões; a ordenação por atividade está indisponível.',
      'ov.noteInvalid': '“Reparar” em um vínculo inválido abre a página de detalhes do plugin — ali se vincula uma persona válida.',
      'ov.justNow': 'agora mesmo',
      'ov.minutesAgo': 'há {n} min',
      'ov.hoursAgo': 'há {n} h',
      'ov.daysAgo': 'há {n} dias',
      'ov.neverActive': 'Sem sessões',
      'ov.customName': 'Personalizado',
      'ov.moreSessions': 'mais {count} sessões anteriores',
      'ov.openSessionTitle': 'Abrir esta sessão na visão principal',
      'ov.openNoService': 'Não dá para abrir: esta conexão não obtém o serviço de espaços de trabalho',
      'ov.openFailed': 'Falha ao abrir a sessão: {reason}',
      'ov.openErrorDismiss': 'Fechar aviso',
      'ov.gcTitle': 'Manutenção das substituições por sessão',
      'ov.gcCheck': 'Verificar',
      'ov.gcRecheck': 'Verificar de novo',
      'ov.presetsHint': 'As predefinições são adicionadas, editadas e excluídas em “Configurações → Personalização → Predefinições de persona”.',
      'ov.filterArchivedMissing': 'Não é possível ler o estado de arquivamento; sessões arquivadas podem aparecer.',
      'ov.filterChildrenMissing': 'Não é possível ler as informações de subagentes; podem aparecer sessões a mais.',
      'ov.countMatchesSidebar': 'Só sessões visíveis na barra lateral (sem arquivadas e sem subagentes).',
      'ov.noteActivityHint': 'Expanda para ver as sessões ativas deste espaço de trabalho.',
      'personas.applyAfterSaveHint': 'Sem marcar, a configuração atual não muda (o formulário volta ao que está salvo)',
      'notice.personaUsed': 'Predefinição “{name}” aplicada.',
      'notice.personaUnchanged': 'A predefinição coincide com a configuração atual.',
      'notice.personaDeleted': 'Predefinição “{name}” excluída.',
      // 以下错误类仍走 toast（打断性提示）
      'toast.saved': '✅ Configurações salvas',
      'toast.noChanges': '✅ Nenhuma alteração',
      'toast.reset': '✅ Padrões restaurados',
      'toast.resetRecovered': '✅ Padrões restaurados (configuração danificada salva)',
      'toast.resetFailed': '❌ Falha ao restaurar',
      'toast.personaSaved': '✅ Predefinição salva',
      'toast.personaUsed': '✅ Predefinição aplicada',
      // 预设含非法取值时服务端只应用合法部分，被跳过的字段必须回报
      'toast.personaPartial': '⚠ Predefinição aplicada em parte; campos ignorados por valores inválidos: {fields}',
      'toast.personaUnchanged': 'ℹ A predefinição coincide com a configuração',
      'toast.personaDeleted': '✅ Predefinição excluída',
      'prompt.title': 'Prompt em vigor',
      'prompt.summaryEnabled': 'ativado',
      'prompt.summaryDisabled': 'desativado',
      'prompt.summaryChars': '{n} caracteres',
      'prompt.loading': 'Carregando o prompt...',
      'prompt.empty': '(personalização desativada; o prompt está vazio)',
      'prompt.chars': 'Caracteres atuais: {n}',
      'prompt.titleDraft': 'Prompt que valerá após salvar',
      'prompt.summaryDraft': '{n} caracteres · não salvo',
      'prompt.invalid': 'Estes campos não passaram na validação e ficaram fora da prévia: {fields}',
      'common.listSep': ', ',
      'toast.saveFailed': '❌ Falha ao salvar; confira a configuração',
      'toast.fieldIgnored': 'O servidor não aceitou este campo (pode ser preciso reiniciar o dsh web)',
      'trail.enable': 'Ativar o rastro luminoso do campo de entrada',
      'field.runIndicator': 'Ativar o rastro luminoso da barra lateral',
      'field.runShape': 'Forma',
      'runShape.ring': 'Anel completo',
      'runShape.arc': 'Arco',
      'runShape.spark': 'Estrela de quatro pontas',
      'runShape.dot': 'Ponto',
      'hint.runIndicator': 'Enquanto uma sessão roda, a linha mostra uma borda em movimento, um fundo bem claro e o título em negrito; cor e velocidade seguem as configurações do rastro. Ao desativar, tudo volta ao visual original do host.',
      'trail.color': 'Cor do rastro',
      'trail.speed': 'Velocidade',
      'trail.speed.slow': 'Lenta',
      'trail.speed.normal': 'Média',
      'trail.speed.fast': 'Rápida',
      'trail.width': 'Espessura do rastro',
      'trail.width.thin': 'Fina',
      'trail.width.normal': 'Média',
      'trail.width.thick': 'Grossa',
      'trail.appearance': 'Cor e velocidade do rastro',
      'hint.trailShared': 'O campo de entrada e a barra lateral compartilham esta cor e velocidade.',
      'runPreview.on': 'Ativado',
      'runPreview.off': 'Desativado',
      'runPreview.title': 'Revisar o fluxo de login',
      'runPreview.hint': 'Apenas ilustração: à esquerda desativado, à direita ativado; não acompanha o interruptor acima',
      'trail.preview': 'Exemplo',
      'trail.previewText': 'Enquanto o agente responde, a borda do campo de entrada mostra um rastro luminoso',
      'hint.trail': 'Enquanto o agente responde, um rastro luminoso corre pela borda do campo de entrada. Clique em uma amostra, use o conta-gotas ou digite um valor hexadecimal (por ex. #679EFE).',
      'field.languageUseUi': 'Usar o idioma da interface ({language})',
      'hint.languageUseUi': 'Define o idioma de saída como o idioma atual da interface. Muda só desta vez; depois você pode trocar à mão.',
      'personas.instructionsLangNote': 'O texto das instruções segue o idioma de saída (agora: {language})'
    }

    // 图标替换匹配的导航文案（词典中 nav.label 的全部语言取值）。
    // 0.16.0 起 ru / ja 词典就在本文件里，所以直接取词典值 —— 之前 ru 是外挂包，
    // 只能写死字面量 'Персонализация'，一旦译文改了图标替换就静默失效。
    // es / fr / de / pt 尚无词典：这些界面语言下插件文案回退 zh / en，这里也就只有
    // 四种语言的取值（zh / en / ru / ja），未命中时保持宿主默认齿轮。
    const NAV_LABELS = new Set([zh['nav.label'], en['nav.label'], ru['nav.label'], ja['nav.label'], es['nav.label'], fr['nav.label'], de['nav.label'], pt['nav.label']])

    // 组件内翻译回退：渲染器未注入 t 时使用中文词典（保证组件可独立渲染/测试）
    function makeFallbackT(dict) {
      return (key, params) => {
        let text = dict[key] ?? key
        if (params) {
          for (const [name, value] of Object.entries(params)) {
            text = text.split(`{${name}}`).join(String(value))
          }
        }
        return text
      }
    }
    const FALLBACK_T = makeFallbackT(zh)

    // -------------------------------------------------------------------------
    // 组件
    // -------------------------------------------------------------------------

    // 选项取值（label 走词典；取值与 lib/config.mjs 的合法值保持一致）
    const STYLE_VALUES = ['professional', 'casual', 'humorous', 'roast', 'efficient']
    const TRAIT_VALUES = ['default', 'more', 'less']
    // 回复长度偏好（与宿主 lib/config.mjs 的 REPLY_LENGTH_VALUES 对齐）
    const REPLY_LENGTH_VALUES = ['concise', 'normal', 'detailed']
    // 输出语言（与宿主 lib/config.mjs 的 LANGUAGE_VALUES 对齐）
    const LANGUAGE_VALUES = ['zh', 'en', 'ru', 'ja', 'es', 'fr', 'de', 'pt']

    // 预设行摘要只显示「与默认值不同」的字段——若把 10 个字段全列出来，每行都是
    // 一长串「默认 / 适中」，反而看不出两个预设到底差在哪。默认值须与宿主
    // lib/config.mjs 的 DEFAULT_CONFIG 保持一致。
    const META_FIELD_VALUES = {
      replyLength: REPLY_LENGTH_VALUES,
      headingLists: TRAIT_VALUES,
      emoji: TRAIT_VALUES,
      tables: TRAIT_VALUES,
      warmth: TRAIT_VALUES,
      enthusiasm: TRAIT_VALUES,
      language: LANGUAGE_VALUES
    }
    const META_FIELD_DEFAULTS = {
      replyLength: 'normal',
      headingLists: 'default',
      emoji: 'default',
      tables: 'default',
      warmth: 'default',
      enthusiasm: 'default',
      language: 'zh'
    }
    // 输出语言选项（各 UI 语言下均自解释，不进词典）
    const LANGUAGE_OPTIONS = [
      { value: 'zh', label: '中文' },
      { value: 'en', label: 'English' },
      { value: 'ru', label: 'Русский' },
      { value: 'ja', label: '日本語' },
      { value: 'es', label: 'Español' },
      { value: 'fr', label: 'Français' },
      { value: 'de', label: 'Deutsch' },
      { value: 'pt', label: 'Português' }
    ]

    // 语言代码 → 展示名（按钮「用界面语言（Español）」需要它）。未知代码原样返回。
    const languageNameOf = (value) => {
      const option = LANGUAGE_OPTIONS.find((item) => item.value === value)
      return option ? option.label : String(value)
    }

    // 设置页字段的三种交互形态。**分组边界就是保存边界**，动 UI 之前先读这段。
    //
    //   · ABOUT / TRAIT —— 草稿字段：表单里改的是本地值，点**本区**的保存按钮才落盘，
    //     且载荷只含本区那几个字段。此前底部一个「保存设置」把全部 19 个字段整份 POST，
    //     代价是串味：只调了光轨颜色，也会把「关于你」里没打算提交的编辑一起写下去。
    //   · IMMEDIATE —— 点击即写入：开关、下拉、光轨。没有草稿、没有保存按钮，
    //     控件直接读 store，onChange 发一个局部补丁 —— 和详情页的「保留条数」、
    //     输入框快捷开关走的是同一条 patch 合并写路径（服务端 `{...current, ...patch}`）。
    //     唯一例外是 trailColor：十六进制框允许「#679」这种非法中间态，所以它保留本地值，
    //     并防抖到最后一个合法值才提交（非法值不发请求，否则整单 400）。
    //   · EXTERNALLY_MANAGED —— 由别的界面就地管理，这张表单连草稿都不持有。
    const ABOUT_FIELD_KEYS = ['nickname', 'occupation', 'bio']
    const TRAIT_FIELD_KEYS = ['style', 'headingLists', 'emoji', 'tables', 'warmth', 'enthusiasm', 'replyLength', 'customInstructions']
    const IMMEDIATE_FIELD_KEYS = ['enabled', 'requireToolConfirmation', 'showQuickToggle', 'quoteAsContext', 'showOverviewInSidebar', 'trailEnabled', 'runIndicatorEnabled', 'runIndicatorShape', 'trailColor', 'trailSpeed', 'trailWidth', 'subagentInheritPersona', 'subagentPersona', 'language']
    // 表单以草稿持有、需要点保存才落盘的字段（dirty 检测与分区保存载荷共用）。
    const FORM_FIELD_KEYS = [...ABOUT_FIELD_KEYS, ...TRAIT_FIELD_KEYS]

    // 由**别的界面**就地管理、因而不在这张表单里的配置字段：
    //   · `historyMaxEntries` —— 插件详情页的变更记录区块（改完即时落盘，不经保存按钮）；
    //   · `workspaces` —— 插件详情页的「工作区人设」区块（同上，0.9.0）。
    // 两者都是复合/非表单语义：设置页的「保存设置」不该顺手提交它们，否则用户在详情页
    // 改完的值会被设置页那份**不知道它改过**的旧表单覆盖回去。
    // activePersonaName（0.9.0-p）同属外部管理：由「使用预设」动作写入，
    // 设置页表单不直接编辑它 —— 但 FIELD_KEYS 必须覆盖（dirty 对账不漏字段）。
    const EXTERNALLY_MANAGED_FIELDS = ['historyMaxEntries', 'workspaces', 'activePersonaName']

    // 配置字段全集（宿主 DEFAULT_CONFIG 的对账基准）。
    // 三段拼接：草稿字段 + 即时字段 + 外部管理字段，一个都不能少 ——
    // 漏掉的字段的后果是静默的：dirty 对账看不见它，改了也不会有任何提示。
    // **dirty 只看 FORM_FIELD_KEYS** —— 拿全集去判 dirty 会让表单对着一个它并不持有的
    // 字段反复比较，语义混乱（当前恰好因为两边都是 undefined 而等价，但那是巧合）。
    const FIELD_KEYS = [...FORM_FIELD_KEYS, ...IMMEDIATE_FIELD_KEYS, ...EXTERNALLY_MANAGED_FIELDS]

    // 变更记录保留条数的可选值。**只放整数档位，不做自由输入**：
    // 这是个一次设定、此后不再碰的容量参数，自由输入只会带来
    // 「输 30 被夹到 50」这种需要额外解释的状态。默认档（200）单独标注出来，
    // 用户想回到出厂设置时一眼能找到。
    // （0.8.1 起这个下拉在插件详情页的变更记录区块内，不在设置页 —— 见下方
    //  `HISTORY_MAX_ENTRIES_OPTIONS` 所在位置的说明。）

    // 其中真正参与 compilePrompt 的字段子集。
    // 提示词预览只依赖它们：改光轨颜色 / 粗细、切换 set_persona 确认模式都不会改变
    // 编译结果，不该因此重新请求，也不该让预览被标成「未保存」。
    const PROMPT_FIELD_KEYS = ['enabled', 'nickname', 'occupation', 'bio', 'style', 'headingLists', 'emoji', 'tables', 'warmth', 'enthusiasm', 'replyLength', 'language', 'customInstructions']

    // —— 变更记录（0.8.0）——
    //
    // 审计字段的文案键。**必须覆盖 lib/history.mjs 的 AUDIT_FIELDS**（= DEFAULT_CONFIG 全键）：
    // 漏掉一个，时间线里就会露出一串裸键名（`trailWidth`）。有断言盯着这张表。
    // 复用设置页既有文案而不是另写一份：同一样东西在两处叫不同名字，用户会以为不是一回事。
    const HISTORY_FIELD_LABELS = {
      enabled: 'toggle.enabled',
      nickname: 'field.nickname',
      occupation: 'field.occupation',
      bio: 'field.bio',
      style: 'field.style',
      headingLists: 'field.headingLists',
      emoji: 'field.emoji',
      tables: 'field.tables',
      warmth: 'field.warmth',
      enthusiasm: 'field.enthusiasm',
      replyLength: 'field.replyLength',
      language: 'field.language',
      customInstructions: 'field.instructions',
      requireToolConfirmation: 'field.toolConfirm',
      quoteAsContext: 'field.quoteAsContext',
      showOverviewInSidebar: 'field.showOverviewInSidebar',
      showQuickToggle: 'field.showQuickToggle',
      trailEnabled: 'trail.enable',
      runIndicatorEnabled: 'field.runIndicator',
      runIndicatorShape: 'field.runShape',
      trailColor: 'trail.color',
      trailSpeed: 'trail.speed',
      trailWidth: 'trail.width',
      // 保留条数本身也是被审计的字段：改它同样会留一条记录（否则用户改了容量，
      // 记录里查不到是谁改的），所以它必须有自己的标签。
      historyMaxEntries: 'history.maxEntries',
      // 最近一次「使用预设」实际点的名字（0.9.0-p）：切预设同样要留痕，
      // 否则变更记录里它显示成裸键名。
      activePersonaName: 'field.activePersonaName',
      // 子代理相关的两个字段同样是被审计的配置项：改它会留一条记录
      subagentInheritPersona: 'field.subagentInheritPersona',
      subagentPersona: 'field.subagentPersona'
    }

    // 与 lib/history.mjs 的 HISTORY_SOURCES / HISTORY_ACTIONS 对齐；认不出的原样显示。
    const HISTORY_SOURCES = ['web', 'command', 'tool', 'service', 'persona', 'rollback', 'restorePersona']
    const HISTORY_ACTIONS = [
      'save', 'reset', 'use', 'savePreset', 'deletePreset', 'restorePreset',
      'rollback', 'nickname', 'enable', 'disable', 'set', 'confirm',
      'setPersona', 'import', 'update'
    ]

    // 列表与导出共用同一组筛选参数，保证「看到什么就导出什么」。
    const historyFilterQuery = (filter) => {
      const parts = []
      if (filter && typeof filter.source === 'string' && filter.source !== 'all') {
        parts.push(`source=${encodeURIComponent(filter.source)}`)
      }
      if (filter && typeof filter.action === 'string' && filter.action !== 'all') {
        parts.push(`action=${encodeURIComponent(filter.action)}`)
      }
      return parts.length > 0 ? `?${parts.join('&')}` : ''
    }

    // 一次最多铺开多少条。记录上限是 200 条，全渲染会让这一组比整个设置页还长；
    // 超出的折成一行「还有 N 条」，想看完的人再点一次。
    // 变更记录每页条数（0.9.0-ai：原先「先铺 20 条 + 还有 N 条 → 全部摊开」，
    // 摊开后区块会很长；改为分页，页面高度稳定，也便于回看早期记录。
    const HISTORY_PAGE_SIZE = 20

    // —— 变更记录保留条数（0.8.1 从设置页迁到插件详情页）——
    //
    // 它描述的是「这个区块自己保留多少条」，放在它**自己旁边**才是对话该发生的位置：
    // 用户在详情页看到「最近 37 条 · 最多保留 200 条」，想改这个 200 时就地能改，
    // 而不必先去设置页的「人设预设」组里找 —— 那个位置解释不清（它既不是预设，
    // 也只是「变更记录」这个分组的容量，而设置页早已没有变更记录分组了）。
    //
    // 档位由服务端 HISTORY_MAX_ENTRIES 与 clampHistoryMaxEntries 兜底；客户端这组
    // 常量只负责「给哪些选项」。上限 500 因为条目只存变化字段、远在 512 KB 之内；
    // 下限 50 因为再小则「上一轮就没了」。
    const HISTORY_MAX_ENTRIES_OPTIONS = [50, 100, 200, 500]
    const HISTORY_MAX_ENTRIES_DEFAULT = 200

    // 枚举字段 → 既有文案键的映射表（模块级：SoulSettings 与 SoulHistorySection 共用）。
    // 枚举值复用设置页的既有文案键（`style.*` / `trait.*` / `trail.speed.*` …），
    // 布尔用「已开启 / 未开启」，其余原样显示。
    const HISTORY_ENUM_KEYS = {
      style: (value) => `style.${value}`,
      headingLists: (value) => `trait.headingLists.${value}`,
      emoji: (value) => `trait.emoji.${value}`,
      tables: (value) => `trait.tables.${value}`,
      warmth: (value) => `trait.warmth.${value}`,
      enthusiasm: (value) => `trait.enthusiasm.${value}`,
      replyLength: (value) => `trait.replyLength.${value}`,
      trailSpeed: (value) => `trail.speed.${value}`,
      trailWidth: (value) => `trail.width.${value}`
    }
    const HISTORY_ENUM_VALUES = {
      style: STYLE_VALUES,
      headingLists: TRAIT_VALUES,
      emoji: TRAIT_VALUES,
      tables: TRAIT_VALUES,
      warmth: TRAIT_VALUES,
      enthusiasm: TRAIT_VALUES,
      replyLength: REPLY_LENGTH_VALUES,
      trailSpeed: TRAIL_SPEED_VALUES,
      trailWidth: TRAIL_WIDTH_VALUES
    }

    // 提示词小图标：hover / 键盘聚焦都展示说明文字。
    // 此前只有 :hover 可达，且提示节点用 visibility:hidden —— 那会把它移出无障碍树，
    // 键盘与读屏用户拿不到字段说明。这里补 tabIndex 让它可以聚焦，并在 :focus-visible
    // 下显示提示（同时保留 aria-label，聚焦时读屏会念出说明本身）。
    // 宿主官方开关：与「设置 → 通用设置 → 显示代码工作视图」**同一个组件**
    // （`@deepseek-ai/dsh-client-ui-primitives` 的 `Switch`，本文件顶部已 require 为 `ui`）。
    //
    // 用户要求「和这个统一」—— 直接复用宿主组件比自绘更彻底：尺寸、圆角、动效、
    // 深浅色、键盘行为全部由宿主保证，宿主改版也不会偏离。
    //
    // 需要降级：`ui.Switch` 是宿主内部导出，老版本可能没有；缺失时回退到原生
    // checkbox（CSS 已把它重绘成同形态的开关，见 .soul-toggle input[type=checkbox]）。
    // 判据只看「有没有」，不要求 typeof === 'function'：
    // React 组件可以是函数、也可以是 memo/forwardRef 对象；测试桩里更是字符串。
    // 写死 function 会让「宿主明明有」却被判成没有、静默退化到自绘（实测踩过）。
    const HostSwitch = ui !== null && ui !== undefined && ui.Switch !== undefined && ui.Switch !== null ? ui.Switch : null

    /**
     * 设置页的开关行：宿主 Switch（优先）+ 文案 + 可选提示图标。
     *
     * @param props.id        控件的 id（降级路径下 label 的 htmlFor 要用）
     * @param props.checked   当前是否开启
     * @param props.labelText 可见文案（同时作为宿主 Switch 的无障碍标签）
     * @param props.hint      可选：ⓘ 提示文案
     * @param props.onChange  收到**布尔值**（不是事件对象）
     */
    // 自绘下拉：弹层交给宿主的 Menu 渲染。
    //
    // 为什么不用原生 <select>：它的**弹出层由浏览器 / 系统绘制** —— CSS 只能碰
    // option 的 color / background，圆角、阴影、行高、选中态、间距全都改不了，
    // 与设置页其余部分明显不是一套（用户实测反馈「下拉展示那个弹窗样式不统一」）。
    // 宿主自己的下拉（chat 的 PreferenceRow）就是 button + Menu，这里对齐同一套。
    //
    // 降级链：宿主没导出 Menu ⇒ 退回原生 select（样式不统一，但功能与无障碍都在）。
    function SoulSelect(props) {
      const { id, value, options, onChange, disabled, title, className, ariaLabel } = props
      const [open, setOpen] = React.useState(false)
      const list = Array.isArray(options) ? options : []
      const current = list.find((opt) => opt.value === value)

      if (HostMenu === null) {
        return e('select', {
          id,
          value,
          disabled: disabled === true,
          title,
          onChange: (ev) => onChange(ev.target.value)
        }, ...list.map((opt) => e('option', { key: opt.value, value: opt.value }, opt.label)))
      }

      const chevron = HostChevronDown
        ? e(HostChevronDown, { className: 'soul-select-chevron' })
        : e('svg', {
            className: 'soul-select-chevron',
            width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true
          },
            e('path', { d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6', stroke: 'currentColor', strokeWidth: 1 })
          )

      // 触发按钮的 id 挂在 button 上：`<label htmlFor>` 仍能聚焦到它（无障碍不丢）
      const trigger = e('button', {
        type: 'button',
        id,
        disabled: disabled === true,
        title,
        className: 'soul-select-trigger' + (className ? ' ' + className : ''),
        'aria-label': ariaLabel,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        onClick: () => setOpen((prev) => !prev)
      },
        e('span', { className: 'soul-select-label' }, current ? current.label : ''),
        chevron
      )

      return e(HostMenu, {
        open,
        anchor: trigger,
        items: list.map((opt) => ({ id: opt.value, label: opt.label })),
        selectedId: value,
        onSelect: (next) => {
          setOpen(false)
          onChange(next)
        },
        onClose: () => setOpen(false),
        align: 'end',
        portal: true,
        // 宿主会在 trigger 外面包一层 span（anchor wrapper）。不约束它的话，那层
        // 会把行内剩余宽度吃掉，trigger 就贴在左侧、右边留一大片空白（用户实测截图）。
        className: 'soul-select-anchor'
      })
    }

    function SoulSwitch(props) {
      const { id, checked, labelText, hint, onChange } = props
      const on = checked === true
      // 宿主 Switch 的 onChange 直接给下一个 boolean；原生 checkbox 要走事件。
      const control = HostSwitch !== null
        ? e(HostSwitch, {
            checked: on,
            label: labelText,
            onChange: (next) => onChange(next === true)
          })
        : e('input', {
            type: 'checkbox',
            id,
            checked: on,
            onChange: (ev) => onChange(ev.target.checked)
          })
      // 布局对齐宿主「设置 → 通用设置」的偏好行（用户指的那个开关）：
      //   左侧两行 —— 标题 14/20 + 描述 12/18 次要色；右侧控件；行底 .5px 分隔线。
      // 宿主原规则（DeveloperToolsRow.module.css）：
      //   .row{border-bottom:.5px solid border-l2;justify-content:space-between;
      //        align-items:center;gap:24px;padding:16px 0;display:flex}
      //   .title{font-size:14px;line-height:20px}
      //   .description{color:label-secondary;margin-top:4px;font-size:12px;line-height:18px}
      return e('div', { className: 'soul-toggle' },
        e('div', { className: 'soul-toggle-text' },
          e('label', { className: 'soul-toggle-title', htmlFor: id }, labelText),
          hint === undefined ? null : e('div', { className: 'soul-toggle-desc' }, hint)
        ),
        control
      )
    }

    function SoulHint(props) {
      return e('span', { className: 'soul-hint', 'aria-label': props.text, tabIndex: 0 },
        e('svg', {
          viewBox: '0 0 24 24',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true
        },
          e('circle', { cx: 12, cy: 12, r: 10 }),
          e('line', { x1: 12, y1: 16, x2: 12, y2: 12 }),
          e('line', { x1: 12, y1: 8, x2: 12.01, y2: 8 })
        ),
        e('span', { className: 'soul-hint-tip', role: 'tooltip' }, props.text)
      )
    }

    // 可折叠设置面板：同一时间只展开一个区域，并持久化用户最后的选择。
    //
    // 曾经这里有个 `hint` prop，把问号提示渲染在折叠标题旁的 head 里。用户反馈：
    // 折叠态挂问号等于把说明放在「还没展开就能看到」的位置，而它解释的恰恰是展开后
    // 的东西。现在说明一律写进 body 里（能直接读的文字优先于 hover），
    // head 层随之取消 —— 触发器恢复成 section 的直接子元素。
    function SoulAccordion(props) {
      const { id, title, badge, summary, open, onToggle, children } = props
      return e('section', { className: `soul-accordion${open ? ' soul-accordion-open' : ''}` },
        e('button', {
          type: 'button',
          className: 'soul-accordion-trigger',
          'aria-expanded': open,
          'aria-controls': `${id}-body`,
          onClick: onToggle
        },
          e('span', { className: 'soul-accordion-title' }, title),
          badge && e('span', { className: 'soul-accordion-badge' }, badge),
          e('span', { className: 'soul-accordion-summary' }, summary),
          e('span', { className: 'soul-accordion-icon', 'aria-hidden': true }, open ? '−' : '+')
        ),
        open && e('div', { id: `${id}-body`, className: 'soul-accordion-body' }, children)
      )
    }

    // 插件详情页区块（plugins.detail.section）的共同判据。
    // 宿主的这个槽位对**所有**插件详情页都渲染，不过滤就会在别人的页面里冒出来；
    // bundle 形态才有 pkg.name（item / row 形态没有，一律不渲染）。
    //
    // 为什么提成了函数而不是四处内联：同一个判据在三种位置都要用（渲染守卫 +
    // effect 内部），内联写两遍迟早会漂移。
    function isOwnPluginDetailPage(subject) {
      return !!(subject && subject.kind === 'bundle' && subject.pkg && subject.pkg.name === 'dsh-soul')
    }

    // —— 变更记录（0.8.0 → 0.8.1 双入口改造）——
    //
    // 0.8.1 起主入口是**插件详情页**（plugins.detail.section 槽位）：
    // 变更记录是低频的回顾性信息，长期占着设置页主区不值得；详情页地方大，
    // 可以按宿主 detailSection 的排版充分展示。设置页只留一行指引（见 SoulSettings）。
    //
    // 组件收 { useSoulController, controller, t, subject }：subject 由宿主传入
    //（bundle / item / row 三种形态）—— 只有 dsh-soul 自己的详情页才渲染，
    // 其他插件的详情页必须渲染 null（槽位契约原话："renders null for a subject
    // it has nothing for"）。挂载时才拉取：比设置页的「展开才拉」更懒。
    function SoulHistorySection(props) {
      const { useSoulController, controller } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const subject = props.subject || null
      // 只服务自己的详情页；判据在这里算成常量，**渲染守卫在所有 hook 之后**（见文件内
      // isOwnPluginDetailPage 的注释），effect 用同一个判据自查 —— 否则挪到 hook 之后
      // 就等于在别人的插件详情页里也去拉变更记录。
      const onOwnDetailPage = isOwnPluginDetailPage(subject)

      const state = useSoulController((state) => state)
      const { history, historyTotal, historyFacets, historyWarning, historyMax, historyError, historyMaxEntries, historyFilter } = state

      // 结果提示：与设置页同款双轨 —— 成功绿字（role=status）、失败红字（role=alert），
      // 失败压过成功。独立于 pendingUndo/pendingClear（那两个有 5s 超时）。
      const [notice, setNotice] = React.useState(null)
      const [errorNotice, setErrorNotice] = React.useState(null)

      // —— 保留条数（0.8.1 从设置页迁来）——
      //
      // 它是**配置字段**（落 soul-config.json、进审计），但在这里是「就地的容量参数」：
      // 改完立刻 POST，不等设置页那个保存按钮——用户在详情页改完就走人了，
      // 要求他再去设置页点一次保存，等于挖了个坑。
      //
      // 乐观更新 + 失败回滚：先把本地值改成新值（下拉立刻响应），服务端拒绝
      // （校验 / 磁盘损坏）时退回原值并报红字。不做「保存中禁用」——这是个
      // 一次性动作，且服务端有写队列，连点几次只会依次落盘。
      const [retentionPending, setRetentionPending] = React.useState(false)
      const [exportPending, setExportPending] = React.useState(false)
      const savedRetention = Number.isFinite(historyMaxEntries) ? historyMaxEntries : HISTORY_MAX_ENTRIES_DEFAULT

      // —— 二次确认与浏览状态（从 SoulSettings 平移，语义不变）——
      const [pendingUndo, setPendingUndo] = React.useState(null)
      const [pendingClear, setPendingClear] = React.useState(false)
      // 展开的是哪一条（存 id 而不是下标：重拉后顺序可能变，存下标会展开错行）。
      const [expandedEntry, setExpandedEntry] = React.useState(null)
      // 「还有 N 条」被点开后就一直摊开：记录只在写配置时变。
      const [historyPage, setHistoryPage] = React.useState(0)
    // 分页派生值（0.9.0-ai）：记录被清空、或保留条数调小时，页码自动收敛到最后一页 ——
    // 否则会停在一个不存在的页上（列表空白，分页器却还写着第 5 页）。
    const historyEntries = Array.isArray(history) ? history : []
    const historyPageCount = Math.max(1, Math.ceil(historyEntries.length / HISTORY_PAGE_SIZE))
    const historyPageIndex = Math.min(Math.max(historyPage, 0), historyPageCount - 1)
    const pageEntries = historyEntries.slice(
      historyPageIndex * HISTORY_PAGE_SIZE,
      (historyPageIndex + 1) * HISTORY_PAGE_SIZE
    )

      React.useEffect(() => {
        if (pendingUndo === null && !pendingClear) return
        const timer = setTimeout(() => {
          setPendingUndo(null)
          setPendingClear(false)
        }, 5000)
        return () => clearTimeout(timer)
      }, [pendingUndo, pendingClear])

      const showError = (text) => {
        setNotice(null)
        setErrorNotice(text)
      }
      const showNotice = (text) => {
        setErrorNotice(null)
        setNotice(text)
      }

      // 保留条数的就地保存（定义放在 showError / showNotice 之后：它们是被引用的
      // 绑定，写在前面会在首次渲染时落进 TDZ —— 本文件踩过同一个坑）。
      const changeRetention = async (next) => {
        if (retentionPending || next === savedRetention) return
        setRetentionPending(true)
        setErrorNotice(null)
        try {
          // 只发这一个字段：服务端把 POST 体当 patch 用（`{ ...current, ...patch }`），
          // 不必回传整份配置 —— 也就不会把别的标签页刚改的字段覆盖回旧值。
          const payload = await controller.saveConfig({ historyMaxEntries: next })
          if (!payload) {
            showError(t('toast.saveFailed'))
            return
          }
          // 服务端会夹取（clampHistoryMaxEntries）：回读它**实际接受**的值，
          // 而不是相信我们发出去的那个。
          const applied = Number.isFinite(payload.config && payload.config.historyMaxEntries)
            ? payload.config.historyMaxEntries
            : savedRetention
          showNotice(t('history.maxEntriesSaved', { count: String(applied) }))
          // 窗口可能变小（例如 200 → 50）：顺手把列表刷新回新窗口，免得界面上
          // 还挂着按旧上限读来的条目。
          await controller.loadHistory()
        } catch (err) {
          showError(messageOf(err))
        } finally {
          setRetentionPending(false)
        }
      }

      const handleUndo = async (id) => {
        if (pendingUndo !== id) {
          setPendingUndo(id)
          return
        }
        setPendingUndo(null)
        try {
          const payload = await controller.rollbackHistory(id)
          await controller.loadHistory()
          const count = Array.isArray(payload && payload.reversed) ? payload.reversed.length : 0
          if (count === 0) {
            showNotice(t('history.restoreUnchanged'))
          } else {
            showNotice(t('history.restoreDone', { count: String(count) }))
          }
        } catch (err) {
          showError(messageOf(err))
        }
      }

      const handleRestorePreset = async (id) => {
        try {
          const payload = await controller.restorePersona(id)
          await controller.loadHistory()
          const restored = Array.isArray(payload && payload.restored) ? payload.restored : []
          const skipped = Array.isArray(payload && payload.skipped) ? payload.skipped : []
          const names = restored.join(t('common.listSep'))
          showNotice(
            skipped.length > 0
              ? `${t('history.restorePresetDone', { name: names })} ${t('history.restoreSkippedNote', { count: String(restored.length), skipped: String(skipped.length) })}`
              : t('history.restorePresetDone', { name: names })
          )
        } catch (err) {
          showError(messageOf(err))
        }
      }

      const handleClearHistory = async () => {
        if (!pendingClear) {
          setPendingClear(true)
          return
        }
        setPendingClear(false)
        try {
          const payload = await controller.clearHistory()
          await controller.loadHistory()
          const removed = payload && typeof payload.removed === 'number' ? payload.removed : 0
          showNotice(t('history.clearDone', { count: String(removed) }))
        } catch (err) {
          showError(messageOf(err))
        }
      }

      const handleExportHistory = async () => {
        if (exportPending) return
        setExportPending(true)
        try {
          const pack = await controller.exportHistory(historyFilter)
          const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          try {
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `dsh-soul-history-${new Date().toISOString().slice(0, 10)}.json`
            if (document.body && typeof document.body.appendChild === 'function') document.body.appendChild(anchor)
            if (typeof anchor.click === 'function') anchor.click()
            if (typeof anchor.remove === 'function') anchor.remove()
          } finally {
            URL.revokeObjectURL(url)
          }
          showNotice(t('history.exported', { count: String(pack.entries.length) }))
        } catch (err) {
          showError(t('history.exportFailed', { reason: messageOf(err) }))
        } finally {
          setExportPending(false)
        }
      }

      // 挂载即拉取：详情页本来就是「专门来看记录」才打开的页面。
      //
      // ⚠️ 判据必须同时进 deps：守卫下移到 hook 之后，本 effect 在**别人的**详情页也会
      // 注册。只判不声明依赖的话，从别的插件详情页切到本页时 deps 没变 ⇒ effect 不再跑
      // ⇒ 变更记录永远空白（C24 实测抓到这个形态）。
      React.useEffect(() => {
        if (!onOwnDetailPage) return
        if (!controller.canRefresh()) return
        void controller.loadHistory()
      }, [controller, onOwnDetailPage])

      // 渲染守卫：必须位于上面所有 hook 之后（条件调用 hook 会让 subject 变化那次
      // 渲染的 hook 数量对不上，React 报 Rules of Hooks 违例、整块内容不再出现）。
      if (!onOwnDetailPage) return null

      // —— 渲染辅助（与 0.8.0-d 同源，搬成组件内局部函数）——
      const filterActive = Boolean(historyFilter && (historyFilter.source !== 'all' || historyFilter.action !== 'all'))
      const totalCount = Number.isFinite(historyTotal) ? historyTotal : (Array.isArray(history) ? history.length : 0)
      // 下拉只列当前记录里真实出现过的来源/动作；当前选中值即使已被筛成 0 条也保留，
      // 否则控件会显示空白、让人不知道自己正筛着什么。
      const sourceOptions = HISTORY_SOURCES.filter((source) => !historyFacets
        || historyFacets.sources.includes(source)
        || (historyFilter && historyFilter.source === source))
      const actionOptions = HISTORY_ACTIONS.filter((action) => !historyFacets
        || historyFacets.actions.includes(action)
        || (historyFilter && historyFilter.action === action))
      const historySummary = historyError
        ? t('accordion.loadFailed')
        : (history === null
          ? t('status.loading')
          : (totalCount === 0
            ? t('accordion.empty')
            : (filterActive
              // 筛选时说清「筛选结果 / 总数」，否则「清空记录」会被误读成只清这几条
              ? t('history.filteredSummary', { count: String(history.length), total: String(totalCount) })
              : (Number.isFinite(historyMax)
                ? t('history.summary', { count: String(history.length), max: String(historyMax) })
                : t('history.summaryCount', { count: String(history.length) })))))

      const historyTimeText = (rawAt) => {
        const at = Date.parse(rawAt)
        if (!Number.isFinite(at)) return String(rawAt)
        const diff = Date.now() - at
        // 时钟回拨（或服务端时间略快）会让 diff 变成负数 —— 当成「刚刚」。
        if (diff < 60 * 1000) return t('history.timeJustNow')
        const minutes = Math.floor(diff / (60 * 1000))
        if (minutes < 60) return t('history.timeMinutes', { count: String(minutes) })
        const hours = Math.floor(minutes / 60)
        if (hours < 24) return t('history.timeHours', { count: String(hours) })
        return t('history.timeDays', { count: String(Math.floor(hours / 24)) })
      }

      const historySourceText = (entry) => {
        // 导入包是外部来源，和网页手动保存必须一眼分开；按 action 判断还能覆盖
        // 早期写入的 `source: 'web', action: 'import'` 记录（不改历史文件契约）。
        if (entry && entry.action === 'import') return t('history.source.import')
        const source = entry && entry.source
        const key = `history.source.${String(source)}`
        return HISTORY_SOURCES.includes(source) ? t(key) : String(source)
      }

      const historyValueText = (key, value) => {
        if (value === undefined || value === null || value === '') return t('history.valueEmpty')
        if (typeof value === 'boolean') return t(value ? 'accordion.on' : 'accordion.off')
        if (key === 'language') {
          const hit = LANGUAGE_OPTIONS.find((item) => item.value === value)
          return hit ? hit.label : String(value)
        }
        // 只有落在合法取值里才查词典：否则 `style: 'custom-whatever'` 会渲染成键名本身
        const toKey = HISTORY_ENUM_KEYS[key]
        if (toKey && HISTORY_ENUM_VALUES[key].includes(value)) return t(toKey(value))
        return String(value)
      }

      const historyFieldNames = (entry) => {
        const keys = new Set()
        for (const key of Object.keys(entry.before || {})) keys.add(key)
        for (const key of Object.keys(entry.after || {})) keys.add(key)
        return [...keys]
      }

      const historyPersonaEvents = (entry) => {
        const events = (entry && entry.personas) || {}
        const added = Array.isArray(events.added) ? events.added : []
        const removed = Array.isArray(events.removed) ? events.removed.map((item) => item && item.name).filter(Boolean) : []
        const updated = Array.isArray(events.updated) ? events.updated.map((item) => item && item.name).filter(Boolean) : []
        return { added, removed, updated }
      }

      const historyWorkspaceEvents = (entry) => {
        const events = (entry && entry.workspaces) || {}
        const names = (list) => Array.isArray(list)
          ? list.map((item) => item && item.workspaceId).filter(Boolean)
          : []
        return {
          bound: names(events.added),
          unbound: names(events.removed),
          rebound: names(events.updated)
        }
      }

      const historyRowText = (entry) => {
        const parts = historyFieldNames(entry).map((key) => t(HISTORY_FIELD_LABELS[key] || key))
        const events = historyPersonaEvents(entry)
        const wsEvents = historyWorkspaceEvents(entry)
        const sep = t('common.listSep')
        if (events.added.length > 0) parts.push(t('history.personasAdded', { names: events.added.join(sep) }))
        if (events.removed.length > 0) parts.push(t('history.personasRemoved', { names: events.removed.join(sep) }))
        if (events.updated.length > 0) parts.push(t('history.personasUpdated', { names: events.updated.join(sep) }))
        if (wsEvents.bound.length > 0) parts.push(t('history.workspacesBound', { names: wsEvents.bound.join(sep) }))
        if (wsEvents.unbound.length > 0) parts.push(t('history.workspacesUnbound', { names: wsEvents.unbound.join(sep) }))
        if (wsEvents.rebound.length > 0) parts.push(t('history.workspacesRebound', { names: wsEvents.rebound.join(sep) }))
        // label（如预设名）紧跟在第一个字段前说出来：「应用预设：苏格拉底式提问者 · 自定义指令」
        // —— 没有它，这一行答不了「应用的是什么」。旧记录没有 label，原样省略。
        if (typeof entry.label === 'string' && entry.label !== '') parts.unshift(t('history.labelSuffix', { label: entry.label }))
        return parts.length > 0 ? t('history.fields', { fields: parts.join(sep) }) : t('history.emptyFields')
      }

      const historyFieldRows = (entry) => {
        const before = (entry && entry.before) || {}
        const after = (entry && entry.after) || {}
        const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])]
        return keys.map((key) => ({
          key,
          label: t(HISTORY_FIELD_LABELS[key] || key),
          from: historyValueText(key, before[key]),
          to: historyValueText(key, after[key])
        }))
      }

      // 工作区与预设事件的结构化明细：折叠摘要只说「改绑了哪些」，
      // 展开后要能核对「从哪个预设/覆盖改成了什么」，否则点「撤销」前无从判断。
      const historyOverrideText = (override) => {
        if (!override || typeof override !== 'object') return t('history.valueEmpty')
        const parts = Object.keys(override).map((key) => {
          const label = key === '__persona' ? t('history.field.personaRef') : t(HISTORY_FIELD_LABELS[key] || key)
          return `${label}：${historyValueText(key, override[key])}`
        })
        return parts.length > 0 ? parts.join(t('common.listSep')) : t('history.valueEmpty')
      }

      const historyPersonaSummary = (entry) => {
        const meta = personaRowMetaOf(entry, t)
        return meta !== '' ? meta : t('personas.dimDefault')
      }

      const historyEventRows = (entry) => {
        const rawPersonas = (entry && entry.personas) || {}
        const events = historyPersonaEvents(entry)
        const wsEvents = (entry && entry.workspaces) || {}
        const list = (obj, key) => Array.isArray(obj && obj[key]) ? obj[key] : []
        const rows = []
        for (const name of events.added) {
          // 历史只记新增的名字、不存内容，所以这里只给事件标题，不编造新值。
          rows.push({ key: `persona-added:${name}`, label: t('history.personasAdded', { names: name }) })
        }
        for (const item of list(rawPersonas, 'updated')) {
          // 覆盖事件同样只存旧内容，只给「原值」块，不谎报新值。
          rows.push({
            key: `persona-updated:${item.name}`,
            label: t('history.personasUpdated', { names: item.name }),
            from: historyPersonaSummary(item.entry)
          })
        }
        for (const item of list(rawPersonas, 'removed')) {
          rows.push({
            key: `persona-removed:${item.name}`,
            label: t('history.personasRemoved', { names: item.name }),
            from: historyPersonaSummary(item.entry),
            to: t('history.valueEmpty')
          })
        }
        for (const item of list(wsEvents, 'added')) {
          rows.push({
            key: `workspace-added:${item.workspaceId}`,
            label: t('history.workspacesBound', { names: item.workspaceId }),
            to: historyOverrideText(item.override)
          })
        }
        for (const item of list(wsEvents, 'updated')) {
          rows.push({
            key: `workspace-updated:${item.workspaceId}`,
            label: t('history.workspacesRebound', { names: item.workspaceId }),
            from: historyOverrideText(item.before),
            to: historyOverrideText(item.after)
          })
        }
        for (const item of list(wsEvents, 'removed')) {
          rows.push({
            key: `workspace-removed:${item.workspaceId}`,
            label: t('history.workspacesUnbound', { names: item.workspaceId }),
            from: historyOverrideText(item.override),
            to: t('history.valueEmpty')
          })
        }
        return rows
      }

      // —— 外壳对齐宿主插件详情页（fO69Vq_ 前缀的样式）——
      // .detailSection：flex column、gap:12px；.sectionHead：baseline 对齐的标题行；
      // .sectionTitle：14px/500/20px；.sectionCount：12px 次要色。
      return e('section', { className: 'soul-detail-history', 'data-soul-history': 'true' },
        e('div', { className: 'soul-detail-history-head' },
          e('h4', { className: 'soul-detail-history-title' }, t('group.history')),
          e('span', { className: 'soul-detail-history-count' }, historySummary),
          // 容量与清空都是区块级运维动作，收在标题行右侧成一组，省下一整行纵向空间。
          // 保留条数在空态 / 读取失败时也照常渲染（与「当前有几条」无关）；
          // 清空只在实际有记录时出现（没有记录可清，且它是不可逆动作）。
          e('div', { className: 'soul-detail-history-tools' },
            // 只读来源/动作筛选与导出：都收在标题行右侧工具组，不额外占一整行。
            // 空态 / 加载态不出现「此刻没用」的筛选与导出；筛选后 0 条时仍留筛选好撤回。
            totalCount > 0 && e('div', { className: 'soul-history-filter' },
              e('label', { htmlFor: 'soul-history-filter' }, t('history.filterSource')),
              e(SoulSelect, {
                id: 'soul-history-filter',
                value: (historyFilter && historyFilter.source) || 'all',
                options: [
                  { value: 'all', label: t('history.filterAll') },
                  ...sourceOptions.map((source) => ({ value: source, label: t(`history.source.${source}`) }))
                ],
                onChange: (next) => { setPendingClear(false); void controller.setHistoryFilter({ source: next }) }
              })
            ),
            totalCount > 0 && e('div', { className: 'soul-history-filter' },
              e('label', { htmlFor: 'soul-history-filter-action' }, t('history.filterAction')),
              e(SoulSelect, {
                id: 'soul-history-filter-action',
                value: (historyFilter && historyFilter.action) || 'all',
                options: [
                  { value: 'all', label: t('history.filterAllActions') },
                  ...actionOptions.map((action) => ({ value: action, label: t(`history.action.${action}`) }))
                ],
                onChange: (next) => { setPendingClear(false); void controller.setHistoryFilter({ action: next }) }
              })
            ),
            filterActive && e('button', {
              type: 'button',
              className: 'soul-history-action',
              onClick: () => { setPendingClear(false); void controller.setHistoryFilter({ source: 'all', action: 'all' }) }
            }, t('history.filterClear')),
            history !== null && history.length > 0 && e(ui.Button, {
              variant: 'outline',
              disabled: exportPending,
              onClick: () => { void handleExportHistory() }
            }, t('history.export')),
            e('div', { className: 'soul-history-retention' },
              e('label', { htmlFor: 'soul-historyMaxEntries' }, t('history.maxEntries')),
              e(SoulSelect, {
                id: 'soul-historyMaxEntries',
                value: String(savedRetention),
                disabled: retentionPending,
                options: HISTORY_MAX_ENTRIES_OPTIONS.map((count) => ({
                  value: String(count),
                  label: count === HISTORY_MAX_ENTRIES_DEFAULT
                    ? t('history.maxEntriesDefault', { count: String(count) })
                    : t('history.maxEntriesOption', { count: String(count) })
                })),
                onChange: (next) => { void changeRetention(Number(next)) }
              }),
              e(SoulHint, { text: t('history.maxEntriesHint') })
            ),
            // 清空是**不可逆**的（记录里有昵称、职业、自述、自定义指令的原文），
            // 所以它是这一组唯一的危险色按钮，且同样要过二次确认。
            // 筛选中必须说清「清的是全部，不只是屏幕上这几条」。
            totalCount > 0 && e('div', { className: 'soul-history-head' },
              e('button', {
                type: 'button',
                className: `soul-history-clear${pendingClear ? ' soul-history-clear-armed' : ''}`,
                onClick: handleClearHistory
              }, filterActive
                ? t(pendingClear ? 'history.clearAllArmed' : 'history.clearAll', {
                  total: String(totalCount), count: String(history.length)
                })
                : t(pendingClear ? 'history.clearArmed' : 'history.clear'))
            )
          )
        ),
        // 结果提示：成功绿字 / 失败红字，与设置页同一套形态（宿主 savedNotice 语义）
        (notice || errorNotice) && (errorNotice
          ? e('p', { className: 'soul-error-notice', role: 'alert' }, errorNotice)
          : e('p', { className: 'soul-saved-notice', role: 'status', 'aria-live': 'polite' }, notice)),
        historyError
          ? e('div', { className: 'soul-error' }, t('history.loadFailed', { reason: historyError }))
          : (history === null
            ? e('div', { className: 'soul-status' }, t('history.loading'))
            : (history.length === 0
              ? e('div', { className: 'soul-status' }, t('history.empty'))
              : e(Fragment, null,
                // 记录可能不完整（末尾被截断 / 文件过大只读了一段 / 有坏行）——
                // 这是「看到的不是全部」，不是失败。
                historyWarning && e('div', { className: 'soul-status soul-history-warning' },
                  t('history.warning', { reason: historyWarning })),

                e('ul', { className: 'soul-history-list' },
                  ...pageEntries.map((entry) => {
                    const isOpen = expandedEntry === entry.id
                    const events = historyPersonaEvents(entry)
                    const arming = pendingUndo === entry.id
                    return e('li', {
                      key: entry.id,
                      className: `soul-history-item${isOpen ? ' soul-history-item-active' : ''}`,
                      'data-source': String(entry.source)
                    },
                      e('div', { className: 'soul-history-axis', 'aria-hidden': 'true' },
                        e('span', { className: 'soul-history-dot' })
                      ),
                      // 整张卡是一个展开按钮；操作按钮放在它**外面** ——
                      // 按钮里套按钮既非法又会让点「撤销」连带展开。
                      e('button', {
                        type: 'button',
                        className: 'soul-history-item-main',
                        'aria-expanded': isOpen,
                        onClick: () => setExpandedEntry(isOpen ? null : entry.id)
                      },
                        e('span', { className: 'soul-history-time' }, historyTimeText(entry.at)),
                        e('span', { className: 'soul-history-source' }, historySourceText(entry)),
                        e('span', { className: 'soul-history-fields' }, historyRowText(entry))
                      ),
                      e('div', { className: 'soul-history-item-actions' },
                        // 撤销用次要色：它可逆；真正不可逆的是清空，危险色留给它。
                        e('button', {
                          type: 'button',
                          className: `soul-history-action${arming ? ' soul-history-action-armed' : ''}`,
                          onClick: () => handleUndo(entry.id)
                        }, t(arming ? 'history.restoreArmed' : 'history.restore')),
                        // 只有「删过预设」的记录才给恢复入口 —— 其余记录点它无事可做。
                        events.removed.length > 0 && e('button', {
                          type: 'button',
                          className: 'soul-history-action',
                          onClick: () => handleRestorePreset(entry.id)
                        }, t('history.restorePreset'))
                      )
                    )
                  })
                ),

                // 选中节点的明细铺在横轴下方、独占整行宽度：长文本不必在窄卡片里横滚。
                (() => {
                  const active = pageEntries.find((entry) => entry.id === expandedEntry)
                  if (!active) return null
                  const rows = [...historyFieldRows(active), ...historyEventRows(active)]
                  return e('div', { className: 'soul-history-detail' },
                    rows.length > 0 && e('div', { className: 'soul-history-diff' },
                      // 「展开即全文」：原值/新值不再压成单行省略 —— 自定义指令几百字时，
                      // 一行省略号等于没给。每行竖排：字段名 + 原值块 + 新值块，长文本换行铺开。
                      // 事件行只提供已知的那一侧（如新增只给新值、覆盖只给旧内容），不编造另一侧。
                      ...rows.map((row) => e('div', { key: row.key, className: 'soul-history-diff-row' },
                        e('span', { className: 'soul-history-diff-field' }, row.label),
                        row.from !== undefined && e('div', { className: 'soul-history-diff-cell', 'data-side': 'from' },
                          e('span', { className: 'soul-history-diff-tag' }, t('history.field.from')),
                          e('div', { className: 'soul-history-diff-value' }, row.from)
                        ),
                        row.to !== undefined && e('div', { className: 'soul-history-diff-cell', 'data-side': 'to' },
                          e('span', { className: 'soul-history-diff-tag' }, t('history.field.to')),
                          e('div', { className: 'soul-history-diff-value' }, row.to)
                        )
                      ))
                    )
                  )
                })(),

                // 分页器（0.9.0-ai）：只在多于一页时出现。
                // 按钮直接用宿主 ui.Button，与工作区绑定按钮同一套外观（不覆盖底色/文字）。
                historyPageCount > 1 && e('div', { className: 'soul-history-pager' },
                  e(ui.Button, {
                    disabled: historyPageIndex <= 0,
                    onClick: () => setHistoryPage(historyPageIndex - 1)
                  }, t('history.prev')),
                  e('span', { className: 'soul-history-pageinfo' },
                    t('history.pageInfo', {
                      page: String(historyPageIndex + 1),
                      total: String(historyPageCount),
                      count: String(historyEntries.length)
                    })),
                  e(ui.Button, {
                    disabled: historyPageIndex >= historyPageCount - 1,
                    onClick: () => setHistoryPage(historyPageIndex + 1)
                  }, t('history.next'))
                ),

                e('div', { className: 'soul-status' }, t('history.footer'))
              )))
      )
    }

    // -------------------------------------------------------------------------
    // 会话级人设（0.9.0-d）—— 注册到宿主的 `conversation.view` 列表槽位
    // -------------------------------------------------------------------------
    //
    // 为什么在这里而不在设置页：会话覆盖**只对这个会话**有意义，而设置页的槽位
    // scope 是 `root`，拿不到 sessionId（宿主契约：settings.section 不注入会话）。
    // `conversation.view` 的 inject 回调是 `(sessionId) => props`，这是插件能拿到
    // 当前会话 id 的唯一正规入口。
    //
    // 与设置页的第二个区别：这里的改动**即时生效**，没有"保存"按钮 ——
    // 用户在对话中途想换个风格，不该先跑去设置页。
    // 预设摘要：风格 + 所有「偏离默认值」的维度。
    //
    // 0.9.0-ap：从 SoulSessionPersona 内部提到这一层 —— 侧栏总览面板也要用
    // 同一份摘要（同一个预设在两处显示必须一致，否则用户会以为哪个是错的）。
    const personaRowMetaOf = (entry, t) => {
      const row = entry || {}
      const parts = []
      if (STYLE_VALUES.includes(row.style)) parts.push(t(`style.${row.style}`))
      else if (row.style) parts.push(row.style)
      for (const [field, allowed] of Object.entries(META_FIELD_VALUES)) {
        const value = row[field]
        if (!value || value === META_FIELD_DEFAULTS[field]) continue
        if (!allowed.includes(value)) continue
        parts.push(t(`meta.${field}.${value}`))
      }
      return parts.join(' · ')
    }
    function SoulSessionPersona(props) {
      const { controller, useSoulController } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      // 宿主把当前会话 id 通过槽位 inject 传进来（conversation.view 的约定）。
      const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : null
      // 全局 store：预设列表、配置都在这里（与设置页同一份）。
      const state = useSoulController((state) => state)
      // UI-локаль и ru-карта встроенных пресетов — только для отображения (t26).
      // Ключи не меняются: они остаются в selectedPersona, payload и URL картинки.
      const uiLocale = useUiLocale()
      const labelOf = (name) => personaLabelOf(name, state.personas ? state.personas[name] : null, uiLocale, state.builtinI18n)
      // См. personaPromptEntryOf: содержимое инструкций — по языку ответа, не по UI-локали.
      const promptEntryOf = (name) => personaPromptEntryOf(name, state.personas ? state.personas[name] : null, state.language, state.builtinI18n)

      // 本会话的解析结果**独立于全局 store**：一份覆盖只对它所属的会话有意义，
      // 塞进全局 store 会让两个会话的 tab 互相串味。
      const [localView, setView] = React.useState(null)
      // 会话作用域解析结果 —— **优先读全局 store**，回落本地 state。
      //
      // 为什么：header 的人设标签与这个 tab 是两个组件，都要显示「当前生效的人设 + 来源」。
      // 两边各存一份必然漂移（实测：tab 里切换了人设，header 标签仍显示旧的 ——
      // 因为标签只在 sessionId 变化时取数，而切换人设不改变 sessionId）。
      // store 是单一数据源：saveSessionScope 成功后写入，两边一起刷新。
      const storedScope = state.sessionScopes && state.sessionScopes[String(sessionId)]
      const view = storedScope || localView
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // 右栏详情正在展示哪一张卡（null = 还没选中）。
      //
      // 与「生效」是两件事：这个纯属浏览状态，点卡片只换详情、不改配置；
      // 真正写配置的是详情面板里的「使用（本会话）」。初值在下面的 effect 里跟随生效项。
      const [selectedPersona, setSelectedPersona] = React.useState(null)

      // 刻意**不用** React.useCallback：本项目的客户端垫片（scripts/verify-client.mjs）
      // 只实现了 useState / useEffect / useRef —— 用 useCallback 会让整条客户端回归
      // 在这个组件上一头撞死（历史上已经踩过一次）。这里的依赖只有 sessionId，
      // 用普通函数 + 显式依赖数组完全等价，而且垫片也能跑。
      const reload = async () => {
        if (sessionId === null) {
          setView(null)
          setError(null)
          return
        }
        try {
          const payload = await controller.fetchSessionScope(sessionId)
          setView(payload)
          setError(null)
        } catch (err) {
          setError(messageOf(err))
        }
      }

      // 切到别的会话时重新取：这个组件的 props.sessionId 会随宿主切换而变。
      React.useEffect(() => {
        setNotice(null)
        // 切会话时清掉选中态：上一屏看的那张卡与这个会话无关，留着会让人以为它在生效
        setSelectedPersona(null)
        void reload()
        // reload 的闭包只捕获 sessionId（其余是稳定的 setter / controller）
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [sessionId])

      // 预设名列表与设置页同一套排序（内置优先），避免两处顺序不一致。
      const personaNames = state.personas
        ? Object.keys(state.personas).sort((a, b) => {
          const aBuiltin = state.personas[a] && state.personas[a].builtin ? 0 : 1
          const bBuiltin = state.personas[b] && state.personas[b].builtin ? 0 : 1
          return aBuiltin - bBuiltin
        })
        : []

      const apply = async (personaName) => {
        if (sessionId === null || busy) return
        const entry = state.personas ? state.personas[personaName] : null
        if (!entry) return
        setBusy(true)
        setError(null)
        try {
          // 只提交该预设**声明过**的字段（部分覆盖），与「应用预设」「工作区绑定」
          // 走同一条语义 —— 否则三处效果不一致，用户没法用任一处验证另一处。
          const overrides = {}
          for (const key of SESSION_OVERRIDE_KEYS) {
            if (key in entry) overrides[key] = entry[key]
          }
          // 带上**用户实际点的预设名**：服务端要靠它显示"当前生效的是哪个预设"。
          //
          // 只传字段是不够的 —— 覆盖项里没有名字，服务端只能拿当前配置去反查哪个预设
          // 匹配得上。两个预设声明了相同字段时，反查结果取决于**名称排序**：
          // 实测用户自建「游戏策划与开发专家」与内置「自驱型协作者」字段一致时，
          // 点了后者却显示前者。把名字一起传过去，反查就退化成兜底而不是唯一依据。
          const payload = await controller.saveSessionScope(sessionId, overrides, personaName)
          setView(payload)
          setNotice(t('session.applied', { name: labelOf(personaName) }))
        } catch (err) {
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      const clear = async () => {
        if (sessionId === null || busy) return
        setBusy(true)
        setError(null)
        try {
          const payload = await controller.clearSessionScope(sessionId)
          setView(payload)
          setNotice(t('session.cleared'))
        } catch (err) {
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      // ⚠️ 所有 hook 必须声明在**任何提前 return 之前**。
      //
      // 这个 effect 原先写在 `if (view === null) return ...` 后面，于是：
      //   首屏 view === null  → 提前 return，effect 没执行（hook 数 = 5）
      //   view 到达后          → effect 执行（hook 数 = 6）
      // React 检测到「本次渲染的 hook 比上次多」⇒ error #310
      // （Rendered more hooks than during the previous render）整块 tab 崩溃。
      //
      // 测试台没抓到，是因为它每次 settle 都走完整的渲染循环、且组件从不经过
      // 「先 null 后有值」的两段式挂载。**这是垫片与真实 React 的差异，不是产品逻辑
      // 正确性的证据** —— 教训：hook 顺序在垫片里测不出来，只能靠代码纪律。
      React.useEffect(() => {
        if (selectedPersona !== null) return
        // 优先跟随「当前生效」的预设。
        if (view && typeof view.activePersona === 'string' && view.activePersona !== '') {
          setSelectedPersona(view.activePersona)
          return
        }
        // ⚠️ view 还没加载完时**必须等**：此刻 view 为 null、activePersona 也读不到，
        // 若在这里兜底就会抢先选中第一个预设；等 view 到达后，
        // 「selectedPersona !== null」的守卫又会把正确的选择挡回去 ——
        // 结果是「生效的那张被甩到侧边、中心卡是别的预设」。
        if (!view) return
        // 兜底：全局配置**不匹配任何预设**时（手改过特质、纯自定义配置），
        // 服务端回的 activePersona 是 null。此时若不兜底，选中态永远为 null ⇒
        // 右栏渲染成「点左侧任意一张卡」的空提示 ⇒ **一个按钮都没有**，
        // 用户看到的是「点了没反应」（其实连按钮都没画出来）。
        // 兜底到第一个可用预设，右栏立刻有内容与「使用（本会话）」按钮。
        if (personaNames.length > 0) setSelectedPersona(personaNames[0])
        // selectedPersona 是「要不要跟随」的判据，必须进依赖；view / personaNames
        // 变化时重新评估。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [view, selectedPersona, personaNames])

      // 会话 id 缺席（宿主在诊断 / 空白会话时可能不传）：如实说明，不假装能改。
      if (sessionId === null) {
        return e('div', { className: 'soul-session-persona' },
          e('div', { className: 'soul-status' }, t('session.workspaceUnknown'))
        )
      }

      if (view === null) {
        return e('div', { className: 'soul-session-persona' },
          error
            ? e('div', { className: 'soul-error' }, t('session.loadFailed', { reason: error }))
            : e('div', { className: 'soul-status' }, t('session.loading'))
        )
      }

      // 「来源」必须说清是**哪一层**决定的：否则用户看到一个人设名，却不知道该去哪儿改它。
      const sourceText = (() => {
        if (view.source === 'session') return t('session.source.session')
        if (view.source === 'workspace') {
          return t('session.source.workspace', { name: view.workspaceTitle || view.workspaceId || '' })
        }
        if (view.source === 'directory') return t('session.source.directory')
        return t('session.source.global')
      })()

      const hasOverride = view.override !== null && view.override !== undefined
      // t26: различаем **ключ** и **подпись**. Ключ (`activePersonaKey`) идёт в сравнения
      // («эта карточка сейчас в работе»), подпись (`activePersona`) — только в текст.
      const activePersonaKey = typeof view.activePersona === 'string' && view.activePersona !== ''
        ? view.activePersona
        : null
      const activePersona = activePersonaKey ? labelOf(activePersonaKey) : t('session.noPersona')

      // —— 卡牌网格 ——
      //
      // 与设置页的「人设预设」用**同一套卡牌语言**（同样的圆角/描边/插画/压图标题），
      // 理由不是"顺手复用"：用户在设置页学会「一张卡 = 一个人设，点卡面上的按钮就用它」，
      // 到了会话里面对同一个概念（人设），切换成本最低的方式就是长成一样。
      // —— 左：卡牌轮转（叠层）／右：选中卡的详情 ——
      //
      // 轮转而非平铺：会话面板横向空间本来就窄，平铺会把每张卡挤到「名字 + 一句效果」
      // 看不出差异；叠层轮转与设置页的人设卡牌**同构**，用户在设置页学会的
      // 「左右露边 = 可翻，中心大卡 = 正在看」在这里直接复用。
      //
      // 与设置页轮转的两点差异（会话面板高度有限，简化几何）：
      //   · 偏移步长收窄到 68px / 0.94 / 0.88（设置页 92px / 0.9 / 0.8）—— 三张同屏
      //     时总宽约 260px，正好卡进左栏；
      //   · 不做 3D 翻面（右栏详情已承担「看清」，翻面会与它重复）。
      //
      // 选中态与生效态是**两个不同的东西**，必须分开表达：
      //   · selectedPersona = 中心大卡（右栏详情跟着变，纯浏览，不影响配置）；
      //   · isEffective     = 这一张是否正在生效（配置事实，名字前加 ★）。
      const cardFor = (name, offset) => {
        const entry = state.personas ? state.personas[name] : null
        const builtin = !!(entry && entry.builtin)
        const isEffective = hasOverride && activePersonaKey === name
        return e('div', {
          key: name,
          className: 'soul-session-card',
          'data-effective': isEffective ? 'true' : 'false',
          'data-current': offset === 0 ? 'true' : 'false',
          'aria-hidden': offset === 0 ? undefined : 'true',
          // 偏移归**叠层**所有（内联 transform）；与 CSS 里 hover/焦点态的
          // translateY 微抬无关 —— 两者若合成一个 transform 会互相打架。
          style: {
            transform: `translateX(${offset * 78}px) scale(${1 - Math.abs(offset) * 0.06})`,
            zIndex: String(10 - Math.abs(offset)),
            opacity: offset === 0 ? '1' : '0.55'
          },
          // 0.9.0-m：卡牌**不再可点** —— 切换改由下方轮播导航（左右按钮 + 圆点）负责，
          // 与设置页的「人设预设」轮播同一套交互。卡上只保留信息与状态角标。
          //
          // 无障碍名仍然要：卡面已无可见文字（0.9.0-l 移除了遮罩与压图标题），
          // 纯图形元素必须有可访问名，读屏用户才知道这是哪张卡。
          // 可访问名/подсказка — отображаемое имя (ru для встроенных при ru-UI),
          // тогда как key карточки, data-* и onClick остаются каноническим ключом.
          'aria-label': labelOf(name),
          title: isEffective ? `${labelOf(name)}（${t('session.chipInUse')}）` : labelOf(name)
        },
          e('div', { className: 'soul-persona-art' },
            e(PersonaArt, {
              name,
              className: 'soul-persona-art-img'
            }),
            // 遮罩与压图文字**已移除**（0.9.0-l）：右侧详情已完整展示人设名、
            // 六个维度与自定义指令全文，卡上再叠一层渐变遮罩 + 文字只是重复，
            // 而且遮罩会让插画本身失掉大半饱和度 —— 既然是「完全展示卡牌」，
            // 就让插画原样呈现。
            //
            // 保留的是**功能性角标**（不是文字信息，右栏没有的）：
            //   · 内置徽标 —— 这张卡是内置的还是自建的
            //   · 位置指示 i / n —— 排第几张（只标中心卡，否则三张都显示同一个数）
            //   · ★ —— 这张正在生效（原本在名字前，名字没了就挪到右上角）
            builtin && e('span', { className: 'soul-persona-badge' }, t('personas.builtin')),
            offset === 0 && e('span', { className: 'soul-persona-card-pos' }, `${personaIndexOf(name) + 1} / ${personaNames.length}`),
            isEffective && e('span', { className: 'soul-session-card-star' }, '★')
          )
          // 下方不再有文字区（0.9.0-j）：右栏详情已完整展示人设名、六个维度、
          // 自定义指令全文与效果说明，卡上重复一遍是冗余，还会把插画挤成半张。
          // 「完全展示卡牌」= 插画铺满整张卡。
          //
          // 压图标题（名字 + 摘要）**保留** —— 插画是抽象主题图，没有名字
          // 认不出是哪张卡。
        )
      }

      // ── 叠层顺序：完整循环 ──
      //
      // 中心永远是 selectedPersona；左露边 = 它的**前一个**（列表头则接尾），
      // 右露边 = 它的**后一个**（列表尾则接头）。首尾相接 ⇒ 点右侧卡它滑到中心、
      // 原中心滑到左侧；点左侧卡反之 —— 整个列表是一个环。
      //
      // ⚠️ 这里**不能**用「selectedPersona 排头 + 其余顺排」那种线性序：
      // 那样点侧边卡时，露出的仍是同一批邻居，视觉上像「只有两张在动」；
      // 而真正该变的是「谁在中心、谁在旁边」。
      // ── 叠层：中心 + 两侧露边，首尾相接 ──
      //
      // 结构直接用「槽位」表达，不再用「stackOrder 下标 + 偏移」两层映射 ——
      // 那两层映射正是本轮三个 bug 的来源：下标与偏移各错一次就渲染出别的卡。
      //
      // slots 的每一项是 { name, offset }：
      //   offset 0  = 中心（= selectedPersona）
      //   offset -1 = 左侧露边（= 它的前一个，列表头则接尾）
      //   offset +1 = 右侧露边（= 它的后一个，列表尾则接头）
      //
      // 预设数不足 3 时**不重复渲染同一张**：[A, B, A] 会产生重复 React key，
      // 且让"恰一张中心卡"的判据失真。
      const personaIndexOf = (name) => personaNames.indexOf(name)
      const stackSlots = (() => {
        const n = personaNames.length
        if (n === 0) return []
        const at = personaIndexOf(selectedPersona)
        if (at === -1) {
          // 选中项不在列表里（预设刚被删）：退回线性序，中心取第一个
          return personaNames.map((name, i) => ({ name, offset: i === 0 ? 0 : 1 }))
        }
        if (n === 1) return [{ name: personaNames[0], offset: 0 }]
        if (n === 2) {
          const other = personaNames[1 - at]
          return [
            { name: other, offset: -1 },
            { name: personaNames[at], offset: 0 }
          ]
        }
        return [
          { name: personaNames[(at - 1 + n) % n], offset: -1 },
          { name: personaNames[at], offset: 0 },
          { name: personaNames[(at + 1) % n], offset: 1 }
        ]
      })()

      // 右栏详情：与设置页卡背**逐字相同**的六个维度 + 自定义指令全文，
      // 外加这一栏独有的操作按钮（用这个 / 取消本会话的临时人设）。
      const detailOf = (name) => {
        if (name === null) {
          return e('div', { className: 'soul-session-detail-empty' }, t('session.pickHint'))
        }
        const entry = state.personas ? state.personas[name] : null
        const builtin = !!(entry && entry.builtin)
        const isEffective = hasOverride && activePersonaKey === name
        return e(Fragment, null,
          e('div', { className: 'soul-session-detail-head' },
            e('span', { className: 'soul-session-detail-name' }, labelOf(name)),
            builtin && e('span', { className: 'soul-persona-badge' }, t('personas.builtin')),
            isEffective && e('span', { className: 'soul-session-badge' }, t('session.chipInUse'))
          ),
          e('div', { className: 'soul-persona-dims' },
            ...PERSONA_DIM_KEYS.map((dim) => e('div', { className: 'soul-persona-dim', key: dim },
              e('span', null, t(`field.${dim}`)),
              e('b', null, personaDimLabelOf(entry, dim, t))
            ))
          ),
          e('div', { className: 'soul-persona-back-label' }, t('personas.customInstructions')),
          // ru-инструкции встроенного пресета — из карты хоста, только для показа.
          e('div', { className: 'soul-persona-fulltext' }, personaFullTextOf(promptEntryOf(name), t)),
          e('div', { className: 'soul-session-detail-actions' },
            e('button', {
              type: 'button',
              className: isEffective
                ? 'soul-persona-action soul-persona-active'
                : 'soul-persona-action',
              disabled: busy,
              onClick: () => { void apply(name) }
            }, isEffective ? t('session.chipInUse') : t('session.useCard')),
            hasOverride && isEffective && e('button', {
              type: 'button',
              className: 'soul-session-clear',
              disabled: busy,
              onClick: () => { void clear() }
            }, t('session.clear'))
          ),
          // 作用范围说明：紧跟操作按钮 —— 它解释的正是上面那个按钮改的东西
          // （「使用（本会话）」/「取消本会话的临时人设」都只作用于本会话）。
          // 放在分栏最底部离使用场景太远，用户看不到。
          hasOverride && e('div', { className: 'soul-session-scope-hint' },
            t('session.overrideHint'))
        )
      }

      return e('div', { className: 'soul-session-persona' },
        e('div', { className: 'soul-session-head' },
          e('h4', { className: 'soul-session-title' }, t('session.title')),
          hasOverride && e('span', { className: 'soul-session-badge' }, t('session.badge'))
        ),

        // 当前生效：先回答「现在是谁」，再给操作
        e('div', { className: 'soul-session-current' },
          e('div', { className: 'soul-session-current-name' },
            activePersona,
            // 特质突出点（0.9.0-ab）：非默认的维度摘要，跟在名称后的小字。
            // personaRowMetaOf 的输出正是"风格 + 偏离默认值的维度" —— 与卡面
            // 摘要同源。无匹配预设（自定义配置）时不显示。
            activePersonaKey && state.personas && state.personas[activePersonaKey] && e('span', { className: 'soul-session-current-traits' },
              ` · ${personaRowMetaOf(state.personas[activePersonaKey], t)}`)
          ),
          e('div', { className: 'soul-session-current-source' }, sourceText)
        ),

        (notice || error) && (error
          ? e('p', { className: 'soul-error-notice', role: 'alert' }, t('session.applyFailed', { reason: error }))
          : e('p', { className: 'soul-saved-notice', role: 'status', 'aria-live': 'polite' }, notice)),

        // 临时覆盖：左侧叠层轮转（中心大卡 + 两侧露边）+ 右侧详情面板
        e('div', { className: 'soul-field soul-persona-field' },
          // 标题与上方 tab 标题（.soul-session-title，14px/500）统一 ——
          // 两者是同层级区块标题，原先用 .soul-field-label（12px）视觉不齐（用户反馈）。
          e('h4', { className: 'soul-session-title' }, t('session.overrideTitle')),
          personaNames.length === 0
            ? e('div', { className: 'soul-status' }, t('session.loading'))
            : e('div', { className: 'soul-session-split' },
              // 左侧：轮播区 = 叠层卡 + 下方导航
              e('div', { className: 'soul-session-carousel' },
                // 叠层：中心卡 = selectedPersona（offset 0），左/右各露出前一个/后一个。
                e('div', { className: 'soul-session-grid' },
                  ...stackSlots.map((slot) => cardFor(slot.name, slot.offset))
                ),
                // 轮播导航：左右按钮 + 圆点（与设置页「人设预设」同一套）
                //
                // 为什么**循环**而不是到边界就 disabled：设置页是线性浏览（到头就停），
                // 这里刻意做成环形 —— 预设只有几张，用户想看「下一张」时不该先翻回第一张。
                e('div', { className: 'soul-persona-nav' },
                  e('button', {
                    type: 'button',
                    className: 'soul-persona-navbtn',
                    'data-dir': 'prev',
                    'aria-label': t('personas.prev'),
                    onClick: () => setSelectedPersona(
                      personaNames[(personaIndexOf(selectedPersona) - 1 + personaNames.length) % personaNames.length]
                    )
                  }, '‹'),
                  e('div', { className: 'soul-persona-dots', role: 'tablist' },
                    ...personaNames.map((n, i) => e('button', {
                      key: n,
                      type: 'button',
                      role: 'tab',
                      className: 'soul-persona-dot',
                      'data-active': i === personaIndexOf(selectedPersona) ? 'true' : 'false',
                      'aria-selected': i === personaIndexOf(selectedPersona) ? 'true' : 'false',
                      'aria-label': `${n}（${i + 1}/${personaNames.length}）`,
                      onClick: () => setSelectedPersona(n)
                    }))
                  ),
                  e('button', {
                    type: 'button',
                    className: 'soul-persona-navbtn',
                    'data-dir': 'next',
                    'aria-label': t('personas.next'),
                    onClick: () => setSelectedPersona(
                      personaNames[(personaIndexOf(selectedPersona) + 1) % personaNames.length]
                    )
                  }, '›')
                )
              ),
              e('div', { className: 'soul-session-detail' }, detailOf(selectedPersona))
            ),
        ),

        // 覆盖里的自定义字段（不是预设带来的）：让用户知道"现在生效的不是某个预设"
        hasOverride && (() => {
          const keys = Object.keys(view.override || {})
          if (keys.length === 0) return null
          return e('div', { className: 'soul-field' },
            e('div', { className: 'soul-field-label' }, t('session.customOverrides')),
            // 用字段**标签**（中英双语）而不是裸键名：HISTORY_FIELD_LABELS 是变更记录
            // 同款表，保证「改字段叫什么」在 tab、变更记录、设置页三处一致。
            // 缺失的键回退到原样（万一有人改了字段名又漏了标签）。
            e('div', { className: 'soul-session-fields' }, ...keys.map((key) => e('code', {
              key,
              className: 'soul-session-field'
            }, t(HISTORY_FIELD_LABELS[key] || key))))
          )
        })()
      )
    }

    // 会话覆盖可提交的字段白名单（与服务端 lib/session-scope.mjs 的
    // SESSION_OVERRIDE_FIELDS 逐项一致）。客户端这份只用于「从预设里挑字段」，
    // 真正的校验在服务端 —— 客户端过滤只是少发几个必然被丢弃的键。
    const SESSION_OVERRIDE_KEYS = ['style', 'headingLists', 'emoji', 'tables', 'warmth', 'enthusiasm', 'replyLength', 'language', 'customInstructions']

    // -------------------------------------------------------------------------
    // 卡牌文案（模块级）—— 设置页、会话 tab、工作区卡片共用同一套措辞
    // -------------------------------------------------------------------------
    //
    // 为什么必须共用而不是各写一份：同一个预设在设置页显示「专业严谨 · 多列表」、
    // 在会话里显示「专业严谨」，用户会以为它们是两个东西。语义一致只能靠同一份实现，
    // 靠"记得同步"是不行的（这个项目已经因为手工同步的清单踩过两次）。
    //
    // 依赖注入的 `t`：渲染器按槽位 locale 注入翻译函数，模块级函数拿不到闭包里的 t。


    // 卡面效果栏：优先 customInstructions（人格差异的主要载体），没有则退回摘要。
    // 截断到第一句或 60 字：卡面空间有限，CSS 侧还有 3 行 line-clamp 兜底。
    const personaEffectTextOf = (entry, t) => {
      const raw = typeof (entry || {}).customInstructions === 'string' ? entry.customInstructions.trim() : ''
      if (raw === '') return personaRowMetaOf(entry, t)
      const firstSentence = raw.split(/[。；;\n]/)[0] || raw
      return firstSentence.length > 60 ? `${firstSentence.slice(0, 60)}…` : firstSentence
    }

    // —— 卡背（详情面）的三样辅助，模块级 ——
    //
    // 列出「一个人设完整的八个维度」。顺序与设置页表单一致（风格 → 标题列表 →
    // 表情 → 表格 → 亲切程度 → 热情程度 → 回复长度 → 语言），这样卡背读起来与设置页对得上。
    const PERSONA_DIM_KEYS = ['style', 'headingLists', 'emoji', 'tables', 'warmth', 'enthusiasm', 'replyLength', 'language']

    // 单个维度的「值」文案。刻意**不把与默认相同的项留空**：设置页里 trait 的默认值
    // 就是 'default'，而卡背要回答的是「这个人设改了什么」—— 统一标成「默认」比留空
    // 更清楚（留空会让人以为渲染坏了）。
    // 语言维度复用 LANGUAGE_OPTIONS 的标签（'中文' / 'English' 两种语言下同名，
    // 本来就是语言自称，无需翻译）。
    const personaDimLabelOf = (entry, dim, t) => {
      const row = entry || {}
      const value = row[dim]
      if (dim === 'language') {
        const opt = LANGUAGE_OPTIONS.find((o) => o.value === value)
        return opt ? opt.label : t('personas.dimDefault')
      }
      if (dim === 'style') {
        return STYLE_VALUES.includes(value) ? t(`style.${value}`) : t('personas.dimDefault')
      }
      // ⚠️ 判据是 TRAIT_VALUES.includes(value)（合法**取值** 'default'|'more'|'less'），
      // 不是检查 dim —— 这里曾经被误改成检查维度名，结果所有 trait 维度都落到「默认」。
      return TRAIT_VALUES.includes(value) ? t(`trait.${dim}.${value}`) : t('personas.dimDefault')
    }

    // 卡背的全文：这一次**不截断**（正面效果栏才截断）。
    // 预设没写自定义指令时给一句说明，而不是留空 —— 留空会让人以为渲染坏了。
    const personaFullTextOf = (entry, t) => {
      const raw = typeof (entry || {}).customInstructions === 'string'
        ? entry.customInstructions.trim()
        : ''
      return raw === '' ? t('personas.noCustomInstructions') : raw
    }

    // -------------------------------------------------------------------------
    // 工作区人设（0.9.0-e）—— 注册到宿主的 `plugins.detail.section` 槽位
    // -------------------------------------------------------------------------
    //
    // 为什么在插件详情页而不是设置页：设置页是**快捷调整**（风格/语言/开关），
    // 而这里是「这个项目用什么人设」的结构性配置 —— 低频、需要空间（平铺卡片）、
    // 而且与变更记录放在同一页更符合"这是我的插件怎么配"的心智模型。
    //
    // 为什么平铺而不是下拉：工作区通常 3–10 个，每个有 title 与"是否已绑定"两个
    // 信息维度；下拉关闭时只能显示一项，用户必须展开才知道有哪些、哪些还没绑。
    // **未绑定的排前面** —— 那正是用户来这里要处理的事。
    function SoulWorkspaces(props) {
      const { controller, useSoulController } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const subject = props.subject || null
      // 只服务自己的详情页（与变更记录同一判据）。判据在此算成常量，渲染守卫排在
      // 所有 hook 之后；拉取用的 effect 用同一判据自查，否则会在别人的详情页发请求。
      const onOwnDetailPage = isOwnPluginDetailPage(subject)

      const state = useSoulController((state) => state)
      // Отображаемые имена встроенных пресетов (t26); ключи остаются в payload.
      const uiLocale = useUiLocale()
      const labelOf = (name) => personaLabelOf(name, state.personas ? state.personas[name] : null, uiLocale, state.builtinI18n)
      const [view, setView] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // 正在展开人设选择的工作区（null = 没有）
      const [picking, setPicking] = React.useState(null)
      // 待确认解绑的工作区（内联二次确认，与删除预设同一套）
      const [pendingUnbind, setPendingUnbind] = React.useState(null)

      const reload = async () => {
        try {
          const payload = await controller.fetchWorkspaces()
          setView(payload)
          setError(null)
        } catch (err) {
          // ⚠️ 失败时必须清空 view：否则界面继续渲染**上一次成功**的列表，
          // 用户看到的是过期数据却以为是当前的（错误提示与旧卡片同屏，更混乱）。
          setView(null)
          setError(messageOf(err))
        }
      }

      React.useEffect(() => {
        if (!onOwnDetailPage) return
        void reload()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [onOwnDetailPage])

      // 解绑的二次确认 5 秒后复位（同设置页的 armed 态）
      React.useEffect(() => {
        if (pendingUnbind === null) return undefined
        const timer = setTimeout(() => setPendingUnbind(null), 5000)
        return () => clearTimeout(timer)
      }, [pendingUnbind])

      // 渲染守卫：必须位于上面所有 hook 之后（见 SoulHistorySection 同一处注释）。
      if (!onOwnDetailPage) return null

      const personaNames = state.personas
        ? Object.keys(state.personas).sort((a, b) => {
          const aBuiltin = state.personas[a] && state.personas[a].builtin ? 0 : 1
          const bBuiltin = state.personas[b] && state.personas[b].builtin ? 0 : 1
          return aBuiltin - bBuiltin
        })
        : []

      const bind = async (workspace, persona) => {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const payload = await controller.saveWorkspacePersona(workspace.workspaceId, persona)
          setView(payload)
          setPicking(null)
          setNotice(t('workspaces.applied', { name: labelOf(persona), title: workspace.title || workspace.path }))
        } catch (err) {
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      const unbind = async (workspace) => {
        if (pendingUnbind !== workspace.workspaceId) {
          setPendingUnbind(workspace.workspaceId)
          return
        }
        setPendingUnbind(null)
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const payload = await controller.removeWorkspacePersona(workspace.workspaceId)
          setView(payload)
          setNotice(t('workspaces.unbindDone', { title: workspace.title || workspace.path }))
        } catch (err) {
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      // 加载中 / 失败 / 空 三态必须分开（0.8.0 的 C14 就是被"加载中显示成空"抓到的）
      const body = (() => {
        if (error !== null && view === null) {
          return e('div', { className: 'soul-error' }, t('workspaces.loadFailed', { reason: error }))
        }
        if (view === null) {
          return e('div', { className: 'soul-status' }, t('workspaces.loading'))
        }
        if (view.indexProblem) {
          // 宿主服务不可用：如实说明，不给一个"看起来是空的"列表
          return e('div', { className: 'soul-error' }, t('workspaces.serverProblem', { reason: view.indexProblem }))
        }
        const items = Array.isArray(view.workspaces) ? view.workspaces : []
        if (items.length === 0) {
          return e('div', { className: 'soul-status' }, t('workspaces.empty'))
        }

        // 未绑定的排前面：那正是用户来这一页要处理的事
        const sorted = items.slice().sort((a, b) => {
          if (a.bound !== b.bound) return a.bound ? 1 : -1
          return String(a.title || a.path).localeCompare(String(b.title || b.path))
        })

        return e('div', { className: 'soul-ws-list' }, ...sorted.map((ws) => {
          const title = ws.title || ws.path
          const armed = pendingUnbind === ws.workspaceId
          const isPicking = picking === ws.workspaceId
          // 只给「已绑定且预设仍有效」的卡片铺插画；未绑定或引用已失效的保持透明底
          const hasArt = ws.bound && typeof ws.persona === 'string' && ws.persona !== '' && !ws.invalidPersona
          return e('div', {
            key: ws.workspaceId,
            className: ws.bound ? 'soul-ws-card soul-ws-card-bound' : 'soul-ws-card',
            'data-bound': ws.bound ? 'true' : 'false',
            'data-art': hasArt ? 'true' : 'false'
          },
            hasArt && e('div', { className: 'soul-ws-card-art', 'aria-hidden': 'true' },
              e(PersonaArt, { name: ws.persona, className: 'soul-ws-card-art-img' })
            ),
            e('div', { className: 'soul-ws-main' },
              e('div', { className: 'soul-ws-title' }, title),
              e('code', { className: 'soul-ws-path', title: ws.path }, ws.path),
              ws.invalidPersona && e('div', { className: 'soul-ws-invalid' },
                e('span', null, t('workspaces.invalid', { name: ws.persona ? labelOf(ws.persona) : '' })),
                e('span', { className: 'soul-status' }, t('workspaces.invalidHint')))
            ),
            e('div', { className: 'soul-ws-actions' },
              // 已绑定：显示当前人设名 + 改绑 / 解绑
              ws.bound
                ? e(Fragment, null,
                  e('span', { className: 'soul-ws-persona' }, ws.persona ? labelOf(ws.persona) : t('workspaces.bound')),
                  // 0.9.0-ao：**文字按钮**，规格照抄宿主设置-模型页的「编辑 / 删除」。
                  //
                  // 上一版我误抄成了 .iconButton（图标按钮）—— 那是宿主页面里另一处
                  // 的形态，不是这两个按钮。宿主真正的实现是：
                  //   编辑 → className = secondaryButton（描边、文字、label-primary）
                  //   删除 → className = dangerButton（无描边、红字、hover 浅红底）
                  // 两者共用紧凑尺寸：radius-sm / height 28 / padding 0 10 / 12px / lh 18。
                  e('button', {
                    type: 'button',
                    className: 'soul-ws-btn',
                    disabled: busy,
                    onClick: () => setPicking(isPicking ? null : ws.workspaceId)
                  }, t('workspaces.rebind')),
                  e('button', {
                    type: 'button',
                    className: armed ? 'soul-ws-btn soul-ws-btn-danger soul-ws-btn-armed' : 'soul-ws-btn soul-ws-btn-danger',
                    'data-armed': armed ? 'true' : 'false',
                    disabled: busy,
                    onClick: () => { void unbind(ws) }
                  }, t(armed ? 'workspaces.unbindArmed' : 'workspaces.unbind'))
                )
                : e(Fragment, null,
                  e('span', { className: 'soul-ws-unbound' }, t('workspaces.unbound')),
                  // 0.9.0-am：改用宿主 ui.Button —— 原先自绘的 .soul-ws-action-primary
                  // 是实心主色底（浅色主题≈黑），且当时的 .soul-ws-action:hover 会把文字色
                  // 改成 brand 近黑，黑底黑字 ⇒ 整块全黑（用户两次反馈的真实成因）。
                  //
                  // 注：那条 hover 规则现在已改为「只改背景、不碰文字色」，
                  // .soul-ws-action-primary 本身也早已不存在。这里的 ui.Button 保留 ——
                  // 主操作直接交给宿主组件，比自绘更不容易再漂。
                  e(ui.Button, {
                    variant: 'outline',
                    size: 'sm',
                    disabled: busy || personaNames.length === 0,
                    onClick: () => setPicking(isPicking ? null : ws.workspaceId)
                  }, t('workspaces.bind'))
                )
            ),
            // 内联展开人设胶囊（不另开弹层）：一次点击完成绑定
            isPicking && e('div', { className: 'soul-ws-picker' },
              e('span', { className: 'soul-ws-picker-label' }, t('workspaces.pickPersona')),
              e('div', { className: 'soul-session-chips' },
                ...personaNames.map((name) => e('button', {
                  key: name,
                  type: 'button',
                  className: 'soul-session-chip',
                  disabled: busy,
                  onClick: () => { void bind(ws, name) }
                }, labelOf(name)))
              )
            )
          )
        }))
      })()

      const boundCount = Array.isArray(view && view.workspaces)
        ? view.workspaces.filter((w) => w.bound).length
        : 0
      const total = Array.isArray(view && view.workspaces) ? view.workspaces.length : 0

      return e('section', { className: 'soul-detail-history', 'data-soul-workspaces': 'true' },
        e('div', { className: 'soul-detail-history-head' },
          e('h4', { className: 'soul-detail-history-title' }, t('workspaces.title')),
          e('span', { className: 'soul-detail-history-count' },
            t('workspaces.count', { bound: String(boundCount), total: String(total) }))
        ),
        (notice || error) && (error
          ? e('p', { className: 'soul-error-notice', role: 'alert' }, t('workspaces.applyFailed', { reason: error }))
          : e('p', { className: 'soul-saved-notice', role: 'status', 'aria-live': 'polite' }, notice)),
        e('div', { className: 'soul-note' }, t('workspaces.hint')),
        body
      )
    }

    // -------------------------------------------------------------------------
    // 会话覆盖清理（0.9.0-f）—— 插件详情页的第三个区块
    // -------------------------------------------------------------------------
    //
    // 为什么也要一个按钮（而不是只留命令）：命令是给愿意敲的人的，而"我这儿攒了一堆
    // 不知道哪来的会话配置"是所有人都会遇到的事 —— 那时他们不会想到去查文档。
    //
    // 交互刻意做成两步：先**预览**（不删任何东西），确认后才清理。
    // 删除不可逆，且回收依据（会话清单）可能不可用，所以默认永远站在"不删"一侧。
    // 插件详情页的「人设总览」入口（用户要求：从设置页挪到这里）。
    //
    // 为什么放详情页：它和「工作区人设」「变更记录」「会话覆盖清理」是同类 ——
    // 低频、需要空间、且都属于「这个插件的设置」而不是「使用者的偏好」。
    // 侧栏入口关闭后，这里是常驻的去处；即使侧栏开着，从这里也能一键打开。
    //
    // 只服务本插件的 bundle 详情页：宿主的 plugins.detail.section 槽位对所有插件
    // 详情页都渲染，必须用 subject.pkg.name 过滤，否则会在别人的详情页里冒出来。
    // 总览面板是否已经在显示。拿不到 layout 时按「未打开」处理 —— 保留详情页入口，
    // 不能因为读不到宿主状态就把唯一 reachable 的入口藏掉。
    function useOverviewOpen() {
      const read = () => {
        const layout = layoutService.get()
        if (!layout || !layout.panelInfo || typeof layout.panelInfo.getSnapshot !== 'function') return false
        try {
          const snapshot = layout.panelInfo.getSnapshot()
          return Boolean(snapshot && snapshot.activePanelId === OVERVIEW_PANEL_ID)
        } catch {
          return false
        }
      }
      const [open, setOpen] = React.useState(read)
      React.useEffect(() => {
        const sync = () => setOpen(read())
        sync()
        const offLayout = layoutService.subscribe(sync)
        const service = layoutService.get()
        let offStore = null
        if (service && service.panelInfo && typeof service.panelInfo.subscribe === 'function') {
          try { offStore = service.panelInfo.subscribe(sync) } catch { offStore = null }
        }
        return () => {
          offLayout()
          if (offStore) offStore()
        }
      }, [])
      return open
    }

    function SoulOverviewEntry(props) {
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const subject = props.subject || null
      const overviewOpen = useOverviewOpen()
      // 面板已经打开时整块入口都不出现：此刻没用的控件不占位。
      if (!isOwnPluginDetailPage(subject) || overviewOpen) return null

      return e('section', { className: 'soul-detail-overview', 'data-soul-overview-entry': 'true' },
        e('div', { className: 'soul-detail-overview-head' },
          e('h4', { className: 'soul-detail-overview-title' }, t('ov.title'))
        ),
        e('p', { className: 'soul-detail-overview-desc' }, t('hint.overviewEntry')),
        e('button', {
          type: 'button',
          className: 'soul-ov-gc-btn soul-detail-overview-action',
          onClick: () => {
            const layout = layoutService.get()
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel(OVERVIEW_PANEL_ID)
            }
          }
        }, t('action.openOverview'))
      )
    }

    // 会话覆盖清理的共用状态机：插件详情页（SoulSessions）与总览（SoulOverview）
    // 只保留各自的排版，扫描 / 两步确认 / 5s 自动解除 / 扫描不完整闸门全走这一处。
    //
    // 三条安全约束（缺一不可）：
    //   ① 默认不扫描 —— 清理是运维动作，不该在打开页面时悄悄跑一遍；
    //   ② 扫描不完整时 canApply 恒为 false —— 状态机那时对一切返回 keep，
    //      「没看到」不等于「已删除」；
    //   ③ 删除要两步：第一次点只预览并 arm，第二次点才发 apply:true。
    function useSessionGc(controller, t) {
      const [plan, setPlan] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // null = 还没预览过；数字 = 已预览、等待二次确认的条数
      const [armed, setArmed] = React.useState(null)
      // 与其余二次确认统一：5s 后自动解除，不让红色确认钮长期挂着等人误碰
      React.useEffect(() => {
        if (armed === null) return undefined
        const timer = setTimeout(() => setArmed(null), 5000)
        return () => clearTimeout(timer)
      }, [armed])

      const scan = async () => {
        if (busy) return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payload = await controller.scanSessionScopeGc()
          setPlan(payload)
          // 预览一次即 arm：按钮文案随之变成「确认清理 N 项？」
          setArmed(Array.isArray(payload.collectable) ? payload.collectable.length : 0)
        } catch (err) {
          setPlan(null)
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      const apply = async () => {
        if (busy || plan === null) return
        // 第二次点击才真删；第一次只 arm（按钮文案已经说明了后果）
        if (armed === null || armed === 0) { void scan(); return }
        setBusy(true)
        setError(null)
        try {
          const payload = await controller.applySessionScopeGc()
          setPlan(payload)
          setArmed(null)
          const removed = Array.isArray(payload.removed) ? payload.removed.length : 0
          setNotice(t('sessions.collected', { count: String(removed) }))
        } catch (err) {
          setError(messageOf(err))
        } finally {
          setBusy(false)
        }
      }

      const collectable = plan && Array.isArray(plan.collectable) ? plan.collectable.length : 0
      const complete = plan !== null && plan.scanComplete !== false
      return {
        plan, error, notice, busy, armed, collectable, complete,
        // 真删按钮的三个条件缺一不可：已预览 + 有可回收项 + 本轮扫描完整
        canApply: armed !== null && collectable > 0 && complete,
        scan, apply
      }
    }

    function SoulSessions(props) {
      const { controller } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const subject = props.subject || null
      const onOwnDetailPage = isOwnPluginDetailPage(subject)

      const gc = useSessionGc(controller, t)
      const { plan, error, notice, busy, collectable, complete, canApply, scan, apply } = gc

      // 渲染守卫：必须位于上面所有 hook 之后（见 SoulHistorySection 同一处注释）。
      if (!onOwnDetailPage) return null

      const body = (() => {
        if (error !== null && plan === null) {
          return e('div', { className: 'soul-error' }, t('sessions.scanFailed', { reason: error }))
        }
        if (plan === null) {
          // 还没点「检查」：不自动扫描。清理是运维动作，不该在打开详情页时悄悄跑一遍。
          return e('div', { className: 'soul-status' }, t('sessions.previewHint'))
        }
        return e(Fragment, null,
          // 扫描不完整 → 明确说"没做判定"，并**隐藏清理按钮**（没有判定就没有可清理项）
          complete
            ? e('div', { className: 'soul-status' },
              t('sessions.summary', {
                total: String(plan.total || 0),
                markable: String((plan.markable || []).length),
                collectable: String(collectable),
                quarantine: String((plan.quarantine || []).length)
              }))
            : e('div', { className: 'soul-status' }, t('sessions.scanIncomplete')),
          // 可回收清单：让用户在删之前看见具体是哪些
          collectable > 0 && e('div', { className: 'soul-field' },
            e('div', { className: 'soul-field-label' }, t('sessions.collect')),
            ...plan.collectable.slice(0, 20).map((item) => e('code', {
              key: item.sessionId || item.file,
              className: 'soul-session-field'
            }, String(item.sessionId || item.file)))
          ),
          complete && collectable === 0 && e('div', { className: 'soul-status' }, t('sessions.nothing'))
        )
      })()

      return e('section', { className: 'soul-detail-history', 'data-soul-sessions': 'true' },
        e('div', { className: 'soul-detail-history-head' },
          e('h4', { className: 'soul-detail-history-title' }, t('sessions.title'))
        ),
        (notice || error) && (error
          ? e('p', { className: 'soul-error-notice', role: 'alert' }, t('sessions.scanFailed', { reason: error }))
          : e('p', { className: 'soul-saved-notice', role: 'status', 'aria-live': 'polite' }, notice)),
        e('div', { className: 'soul-note' }, t('sessions.hint')),
        body,
        // 用独立 class 而不是 .soul-section-actions：那个 class 属于**设置页的保存按钮区**，
        // 复用会让「保存按钮在哪里」这类断言抓到错误的块（verify-config 立刻抓到过）。
        e('div', { className: 'soul-sessions-actions' },
          e('button', {
            type: 'button',
            className: 'soul-ws-action',
            disabled: busy,
            onClick: () => { void scan() }
          }, busy ? t('sessions.scanning') : (plan === null ? t('ov.gcCheck') : t('ov.gcRecheck'))),
          canApply && e('button', {
            type: 'button',
            className: 'soul-ws-action soul-ws-action-armed',
            disabled: busy,
            onClick: () => { void apply() }
          }, t('sessions.collectArmed', { count: String(collectable) }))
        )
      )
    }

    // -------------------------------------------------------------------------
    // 会话人设标签（只读）—— 挂在会话 header
    // -------------------------------------------------------------------------
    //
    // 为什么从输入框左侧挪到 header：
    // · 输入框左侧横向空间极窄，「个性化已启用 · 人设名 · 层级」根本放不下
    //   （实测被 overflow:hidden 裁掉）；
    // · 会话 header 那一行（标题旁）本来就有横向空间，宿主的「创造模式」标签就挂在那；
    // · 宿主自己在窄容器时会把 header 标签**隐藏**（AgentPresetLabel 的
    //   @container (width<=540px){ display:none }）—— 说明这个位置的设计就是
    //   「有空间才显示」，与我们的诉求一致。
    //
    // 只读：会话的 composition 一旦开始就固定了，header 里放可切换控件会承诺
    //   宿主拒绝兑现的事（这是宿主 AgentPresetLabel 的原话，理由同样成立）。
    //   要改人设去「人设」tab 或设置页。
    // -------------------------------------------------------------------------
    // 面具图标几何（唯一来源）
    // -------------------------------------------------------------------------
    //
    // 这个面具在三个地方出现：会话 header 标签、侧栏会话行徽标、侧栏面板图标。
    // 之前各处各抄一份 path，结果「下巴改圆」只改了 header，另两处仍用尖下巴 ——
    // 同一副面具在界面上长出两种轮廓（用户实测发现）。现在只留这一份。
    //
    // 造型：戏剧双面 —— 左眼笑（上弯）、右眼哭（下弯）、嘴左高右低；盾形圆下巴。
    const SOUL_MASK_PATHS = [
      'M2.2 3.0 C4.2 1.8 11.8 1.8 13.8 3.0 C14.4 6.4 13.0 11.4 11.4 12.4 C10.2 13.1 9.2 13.4 8.0 13.4 C6.8 13.4 5.8 13.1 4.6 12.4 C3.0 11.4 1.6 6.4 2.2 3.0 Z',
      'M4.0 6.0 C4.7 5.2 6.1 5.2 6.8 6.0',
      'M9.2 5.6 C9.9 6.4 11.3 6.4 12.0 5.6',
      'M4.6 9.6 C6.0 10.2 9.0 9.6 11.2 8.6'
    ]

    /** 渲染面具 SVG。props 里的宽高/类名/内联样式原样透传，描边规格在此统一。 */
    const soulMask = (props) => e('svg', {
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
      ...(props || {})
    }, ...SOUL_MASK_PATHS.map((d, i) => e('path', { key: i, d })))

    function SoulSessionPersonaLabel(props) {
      const { useSoulController, controller } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((state) => state)
      const enabled = state.enabled === true
      // scope:'session' 槽位的 inject 收到的是**位置参数** [sessionId]（见宿主契约
      // FactoryInjectParams：scope 'session' → [sessionId: SessionId]）。
      const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : null
      // 数据来自**全局 store**（sessionScopes[sessionId]），不是组件自己取。
      //
      // 为什么改：原实现自己在 useEffect 里 fetch，依赖只有 [sessionId] ——
      // 会话里切换人设时 sessionId 没变 ⇒ effect 不重跑 ⇒ header 标签仍显示旧人设
      // （用户报的 bug：人设 tab 里切换了，标题栏不变）。
      //
      // 现在 store 是单一数据源：saveSessionScope / clearSessionScope 成功后把服务端
      // 返回的解析结果写进 store ⇒ 所有看它的地方一起刷新，不必各自轮询。
      const uiLocale = useUiLocale()
      const scopeView = (state.sessionScopes && state.sessionScopes[String(sessionId)]) || null
      // 请求是否失败过：失败时不得静默退回全局值（那会重现"界面说 A、模型用 B"的割裂）
      const [scopeFailed, setScopeFailed] = React.useState(false)

      // 兜底：store 里还没有这个会话的记录时（首次打开、别的组件写入的），
      // 去取一次。取到后写回 store，后续都走 store。
      React.useEffect(() => {
        if (sessionId === null) return undefined
        if (scopeView !== null) return undefined
        let cancelled = false
        void controller.fetchCurrentSessionScope(sessionId).then((payload) => {
          if (cancelled) return
          controller.setSessionScope(sessionId, {
            activePersona: typeof payload.activePersona === 'string' ? payload.activePersona : null,
            recordedPersona: typeof payload.recordedPersona === 'string' ? payload.recordedPersona : null,
            globalPersona: typeof payload.globalPersona === 'string' ? payload.globalPersona : null,
            source: typeof payload.source === 'string' ? payload.source : null,
            workspaceId: payload.workspaceId || null,
            workspaceTitle: typeof payload.workspaceTitle === 'string' ? payload.workspaceTitle : null,
            override: payload.override || null
          })
          setScopeFailed(false)
        }).catch(() => {
          if (cancelled) return
          setScopeFailed(true)
        })
        return () => { cancelled = true }
      }, [sessionId, scopeView])

      // 关闭个性化时不显示（人设此刻不生效，挂名字会误导）
      if (!enabled) return null

      // t26: подпись показывает отображаемое имя (ru-имя встроенного при ru-UI);
      // state.activePersona/scope остаются каноническими ключами.
      const labelOf = (name) => personaLabelOf(name, state.personas ? state.personas[name] : null, uiLocale, state.builtinI18n)
      const activePersona = state.activePersona
      const scopeActive = scopeView && typeof scopeView.activePersona === 'string' && scopeView.activePersona !== ''
        ? scopeView.activePersona
        : null
      const displayPersona = scopeActive
        ? labelOf(scopeActive)
        : (scopeFailed ? t('quick.scopeUnknown') : (activePersona ? labelOf(activePersona) : t('quick.custom')))
      const scopeTag = (() => {
        if (!scopeView) return null
        if (scopeView.source === 'session') return t('quick.scopeSession')
        if (scopeView.source === 'workspace') {
          return t('quick.scopeWorkspace', { name: scopeView.workspaceTitle || scopeView.workspaceId || '' })
        }
        if (scopeView.source === 'directory') return t('quick.scopeDirectory')
        if (scopeView.source === 'global') return t('quick.scopeGlobal')
        return t('quick.scopeUnknown')
      })()

      return e('span', { className: 'soul-session-persona-label' },
        // 图标：宿主的 IconAgentPresetOutlineRegular（智能体预设）。
        //
        // 为什么用宿主现成图标而不是自绘：
        // · 语义正好 —— 「Agent 预设」就是「人设」；
        // · 与**同一位置**的邻居（header 上的「创造模式」标签）用同一套图标语言，
        //   视觉统一，用户的识别成本最低；
        // · 随主题变色（currentColor），不用管深浅色；
        // · 免去自绘 SVG 的描边/尺寸对齐问题。
        //
        // 宿主客户端包（ui-agent-preset / ui-chat / ui-tool）都是
        // require('@deepseek-ai/dsh-client-ui-primitives') 拿它的，
        // 与本插件的 require 机制完全相同。
        //
        // 尺寸 14：与邻居 AgentPresetLabel 的图标一致（size: 14）。
        // 面具图标（0.9.0-w 自绘，0.9.0-x 定稿为「喜剧+悲剧」双面）：戏剧面具 =
        // 「戴上面具扮演另一个角色」+ 一张脸半笑半哭，比 agent-preset 图标更准确
        // 地表达「人设」，也避免与「创造模式」标签撞图标。stroke 用 currentColor。
        // 渲染验证：Chrome headless 截 96/28/14px 三档，14px 下三笔都清晰。
        soulMask({
          className: 'soul-session-persona-label-icon',
          width: 14,
          height: 14,
          strokeWidth: 1.5
        }),
        e('span', { className: 'soul-session-persona-label-name' }, displayPersona),
        scopeTag && e('span', { className: 'soul-session-persona-label-scope' }, scopeTag)
      )
    }

    // -------------------------------------------------------------------------
    // 侧栏面板图标「Soul 人设」（0.9.0-ac）
    // -------------------------------------------------------------------------
    //
    // 槽位：sidebar.panellist —— kind:'list' / scope:'root'，"Global panel icons"。
    // 宿主 occupants：插件管理器（plugins）、自动化任务（schedules）等。
    //
    // owner props（SidebarPanelIconOwnerProps）：{ size, active } ——
    // 宿主把"要多大的方块 / 当前是否选中"传给图标，照做即可与邻居对齐。
    //
    // ⚠️ inject 与 session 槽位不同：panellist 是 scope:'root'，runInject 只传
    // [binding.key, actions]（root 无 binding ⇒ 无参）—— inject 只需注入无状态
    // 内容，宿主的 PanelRow 自己拥有点击（拿我们的 id 去 selectPanel）。
    // 宿主的 `layout` 服务：用来看「本面板现在是不是正在显示」。
    //
    // 为什么需要它：面板只在挂载时拉一次数据。用户去设置页改了人设、
    // 或在别处绑定了工作区，切回来看到的还是旧数据 —— 得手动刷新浏览器。
    // 有了 activePanelId 就能在「切回本面板」时自动重拉。
    //
    // `panelInfo` 不在 inspect 的 Service 目录里（那个目录只列了 5 个动作方法），
    // 但宿主运行时确实有（dsh-market 就是用它判断当前面板的）。
    const layoutService = (() => {
      let value = null
      const listeners = new Set()
      return {
        get: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        }
      }
    })()

    /** 本面板在 main 槽位里的 key（与注册时一致）。 */
    const OVERVIEW_PANEL_ID = 'soul-persona-panel'

    /**
     * 本面板当前是否正在显示。
     *
     * 拿不到 layout（宿主版本不同）时返回 true —— 宁可多刷新一次，
     * 也不要因为读不到状态而永远不刷新。
     */
    function isOverviewVisible() {
      const service = layoutService.get()
      if (!service || !service.panelInfo || typeof service.panelInfo.getSnapshot !== 'function') return true
      try {
        const snapshot = service.panelInfo.getSnapshot()
        return snapshot && snapshot.activePanelId === OVERVIEW_PANEL_ID
      } catch {
        return true
      }
    }

    // 宿主的 `uiWorkspace` 服务：把某个会话切到主视图。
    //
    // 为什么需要它：总览的会话行原本**有 hover 背景却没有 onClick** ——
    // 看起来能点、点了没反应，比完全不响应更糟。
    //
    // 注入方式与目录点选一致：走**动态** ctx.inject，不能写进静态 inject 数组
    // （那个服务缺失时整个插件都不会激活）。做成盒子，让晚到的服务也能生效。
    const workspaceService = (() => {
      let value = null
      const listeners = new Set()
      return {
        get: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        }
      }
    })()

    // 宿主的 `sessions` 服务（客户端 store）：**标题的快速通道**。
    //
    // 为什么需要它：`sessionQuery.readTitleSnapshots` 要为每个会话折叠整条
    // 事件流（34 个会话约 5 秒），所以之前只能「先显示短 id，标题稍后补」。
    // 而宿主自己维护了标题的**增量投影**（`projectionValues.title`），
    // 侧栏就是靠它秒显标题的。插件读同一份投影，就能一进来就有标题，
    // 完全不必等那次昂贵的折叠。
    //
    // 做成盒子：该服务可能晚于本包装载。
    const sessionsService = (() => {
      let value = null
      const listeners = new Set()
      return {
        get: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        }
      }
    })()

    /**
     * 从宿主 `sessions.list` 快照里读标题：sessionId → 标题。
     *
     * 取 `projectionValues.title`（宿主折叠好并增量维护的那份），
     * **不触发任何日志读取** —— 这是它能秒回的原因。
     *
     * id 形式两种都试：快照的 key 是宿主内部形式（无前缀），
     * 而注册表给的是 `session-…`。
     *
     * @returns {object} 形如 { "5d29165d-…": "标题" }，读不到时为空对象
     */
    function titlesFromSessionStore() {
      const service = sessionsService.get()
      if (!service || !service.list || typeof service.list.getSnapshot !== 'function') return {}
      let snapshot
      try {
        snapshot = service.list.getSnapshot()
      } catch {
        return {}
      }
      const out = {}
      const byId = (snapshot && snapshot.byId) || {}
      for (const key of Object.keys(byId)) {
        const row = byId[key]
        if (!row) continue
        // 标题可能挂在 projectionValues.title，也可能已展开成 displayTitle
        const projected = row.projectionValues && row.projectionValues.title
        const title = typeof projected === 'string' && projected !== ''
          ? projected
          : (typeof row.displayTitle === 'string' ? row.displayTitle : '')
        if (title === '') continue
        const norm = String(key).replace(/^session-/, '')
        // 只有真的读到了标题才收；否则会把 id 当成标题
        if (title === String(key) || title === norm) continue
        out[norm] = title
      }
      return out
    }

    // 宿主的 pluginNavigation（dsh 0.2.1+）：跳到本插件的详情页。
    //
    // 为什么必须放在这一层：组件（4 空格）是 `apply` 的**兄弟**，看不到 apply 的
    // 局部变量。放在 apply 里组件就引用不到（TDZ / 未定义）。
    //
    // 为什么是盒子而不是一个值：该服务由宿主的插件管理器 provide，可能晚于本包
    // 装载 —— 取一次的写法在有这个服务的宿主上也会永远拿到 null（dsh-market 同结论）。
    const hostNavigation = (() => {
      let value = null
      const listeners = new Set()
      return {
        get: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        }
      }
    })()
    // -------------------------------------------------------------------------
    // 侧栏「Soul 人设总览」面板（0.9.0-ap）
    // -------------------------------------------------------------------------
    //
    // 槽位：`main` —— kind:'keyed'，key 必须与 `sidebar.panellist` 的 id 相同。
    // 点侧栏图标 → 宿主 selectPanel(id) → 这个面板出现（dsh-market 同款做法）。
    //
    // 定位：回答「**现在谁在生效**」，不是「怎么改预设」。
    // 三层作用域目前分散在三个地方 —— 全局在设置页、工作区在插件详情页、
    // 会话只能在那个会话里看 —— 没有任何一处能同时看到「这几个会话分别是谁」。
    // 这个面板补的就是那块空白。
    //
    // 只读：唯一的写动作是「打开插件详情页」的跳转。编辑仍归各自的页面，
    // 同一份数据不给两个能改的入口。
    //
    // ⚠️ 两个必须如实交代的边界：
    //   1. 只能列**活动会话**（宿主 agents.list() 的边界），已归档/未打开的不在其中；
    //      工作区行上的会话数来自工作区注册表，可能大于实际列出的条数。
    //   2. `main` 面板拿不到 sessionId，所以这里**不能**改会话人设 —— 只给位置。

    /** 最近活跃的相对时间文案；30 天以上退回日期。 */
    function activeAgoText(ms, t) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return t('ov.neverActive')
      const diff = Date.now() - ms
      // 负值（本机时钟回拨 / 服务端时钟略快）归入「刚刚」——
      // 与变更记录里的时间处理一致，不显示「-3 分钟前」。
      if (diff < 60 * 1000) return t('ov.justNow')
      const minutes = Math.floor(diff / (60 * 1000))
      if (minutes < 60) return t('ov.minutesAgo', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('ov.hoursAgo', { n: hours })
      const days = Math.floor(hours / 24)
      if (days <= 30) return t('ov.daysAgo', { n: days })
      const d = new Date(ms)
      const mm = d.getMonth() + 1
      const dd = d.getDate()
      return `${d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}/` : ''}${mm}/${dd}`
    }

    /** 人设插画的 URL（与设置页人设卡同源）。 */
    function personaArtUrl(name) {
      return new URL(`/api/soul/persona-art/${encodeURIComponent(name)}`, hostBase()).href
    }

    // -------------------------------------------------------------------------
    // 人设插画：必须经 fetch 取回再转 blob URL，**不能直接给 <img src>**
    // -------------------------------------------------------------------------
    //
    // 现象：设置页 / 会话卡牌 / 总览里的插画全都不显示（只剩渐变底）。
    // 根因（实测宿主的 webServer）：
    //   GET /api/soul/persona-art/<名> → 401
    //   {"error":{"message":"missing or invalid Authorization bearer",...}}
    //
    // 宿主要求 `Authorization: Bearer`；而 `<img src>` 是浏览器原生请求，
    // **无法携带自定义请求头**，于是必然 401 → onError 把图隐藏。
    // JS 的 `fetch` 则能过 —— 宿主的 `globalThis.fetch` 被包装过（转发到正确通道
    // 并补上认证），所以「先 fetch 成 Blob，再 createObjectURL」是唯一可靠的加载方式。
    //
    // 缓存：同一个人设会在多处渲染（设置页卡片 / 会话卡牌 / 总览当前生效），
    // 模块级 Map 缓存 Promise，避免同一张图重复下载与重复解码。
    // 失败也缓存（缓存的是异常），否则每次渲染都会重试一遍 401。
    const artBlobCache = new Map()

    function personaArtSrc(name, version) {
      // version 只用于**缓存键**：换图后必须重新 fetch，否则 artBlobCache 会一直
      // 返回旧 blob（同一个 URL 的 Promise 已经被缓存）。服务端对用户图返回 no-store，
      // 但 blob 缓存是我们自己这一层，得主动换 key。
      const url = version ? `${personaArtUrl(name)}?v=${version}` : personaArtUrl(name)
      let pending = artBlobCache.get(url)
      if (pending === undefined) {
        pending = (async () => {
          const res = await fetch(url)
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return URL.createObjectURL(await res.blob())
        })()
        artBlobCache.set(url, pending)
      }
      return pending
    }

    /**
     * 人设插画。加载中是空的（由容器渐变底兜住），失败时渲染 fallback。
     *
     * 单独成组件是因为要 useXxx —— 它被渲染在 .map() 回调里，
     * hook 不能直接写在回调内。
     */
    /** 总览「当前生效」插画缺图时的兜底图标（面具轮廓）。 */
    function soulMaskIcon(size) {
      return e('span', { className: 'soul-ov-art-fallback' },
        e('svg', {
          viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.4,
          strokeLinecap: 'round', strokeLinejoin: 'round'
        }, SOUL_MASK_PATHS.map((d, i) => e('path', { key: i, d }))))
    }

    function PersonaArt(props) {
      const { name, className, fallback } = props
      const [src, setSrc] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      React.useEffect(() => {
        if (typeof name !== 'string' || name === '') { setSrc(null); setFailed(true); return }
        let alive = true
        setFailed(false)
        personaArtSrc(name, props.version).then(
          (url) => { if (alive) setSrc(url) },
          () => { if (alive) { setSrc(null); setFailed(true) } }
        )
        return () => { alive = false }
      }, [name, props.version])
      if (src !== null) {
        return e('img', {
          className,
          src,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          draggable: 'false'
        })
      }
      return failed && fallback !== undefined ? fallback : null
    }

    /** 每个工作区在总览里最多列出多少条会话（其余折叠成一行计数）。 */
    const SESSIONS_PER_WS = 20

    // -------------------------------------------------------------------------
    // 引用作为上下文（0.11.0）
    // -------------------------------------------------------------------------
    //
    // 选中回答里的一段文字 → 点「引用」→ 进入按会话分桶的引用层 → 下一轮请求时
    // 由宿主经 systemPrompt.context 送达模型（**不进消息正文、不写进对话历史**）。
    //
    // 为什么引用层是**模块级 Map**：
    //   它要在两个槽位之间共享（input.dock 的浮层、input.overlay 的浮动按钮），
    //   且组件重挂载 / 切会话都不能丢。组件 state 做不到跨槽位共享。
    //
    // 为什么要按 sessionId 分桶：多会话并行时，A 会话的引用绝不能出现在 B 会话的
    // 请求里 —— 那比不送达更糟（模型会以为你说了一段你没说的话）。
    const QUOTE_MAX_ITEMS = 20
    const QUOTE_MAX_CHARS = 4000
    const QUOTE_PREVIEW_CHARS = 60
    const quoteBuckets = new Map()

    // 历史胶囊的「引用 → 消息」关联由 **host 侧真绑定** 负责：
    // index.mjs 订阅 session/event，把引用按 user/message 的 data.id 落盘；
    // 客户端只按 DOM 的 data-chat-node-key 查表绘制（见下方 badge effect）。
    // 旧版在这里维护 sentQuoteBuckets / pendingSent / snapshot / bindPending 等
    // 一堆 DOM 时机推断，已全部删除 —— 那正是「时有时无」的根源。


    /**
     * 队列项数量变化时，是否该让引用失效。
     *
     * 用户要求：「引用只属于我按发送的那条消息，排队消息不该带」。
     *
     * 引用是宿主侧会话级状态，systemPrompt.context 每次请求都会读 —— 只要它还在，
     * 排队消息（conversation.steer 注入）就会读到。客户端唯一能插手的位置，是在
     * 排队消息真正发出**之前**让它失效。
     *
     * 本条规则：队列项数量**减少**就失效。发出与删除都会让数量减少；两种情况引用
     * 都该作废 —— 它本来就是给「我正在写的那条消息」配的，不属于队列里任何一条。
     *
     * 做成纯函数是为了能被离线测试直接跑（DOM 桩太弱，跑不了真实 DOM 路径）。
     *
     * @param prevCount  上一次观察到的队列项数量；-1 表示还没有基线
     * @param nextCount  本次观察到的数量
     * @param quoteCount 当前引用条数
     * @returns 是否需要清空引用
     */
    function shouldClearQuotesOnQueueChange(prevCount, nextCount, quoteCount) {
      if (prevCount < 0) return false
      if (nextCount >= prevCount) return false
      return quoteCount > 0
    }

    function quoteBucketOf(sessionId) {
      const key = typeof sessionId === 'string' && sessionId !== '' ? sessionId : ''
      let bucket = quoteBuckets.get(key)
      if (bucket === undefined) {
        bucket = { quotes: [], listeners: new Set() }
        quoteBuckets.set(key, bucket)
      }
      return bucket
    }

    function quoteListOf(sessionId) {
      return quoteBucketOf(sessionId).quotes
    }

    function quoteSubscribe(sessionId, listener) {
      const bucket = quoteBucketOf(sessionId)
      bucket.listeners.add(listener)
      return () => {
        bucket.listeners.delete(listener)
      }
    }

    function quoteNotify(sessionId) {
      for (const listener of [...quoteBucketOf(sessionId).listeners]) listener()
    }

    /**
     * 追加一条引用。
     *
     * 上限两条腿：条数（20）与单条长度（4000 字符）。没有上限的引用会成为
     * 「往提示词里灌任意长文本」的后门，而送达侧还有一层字符预算兜底。
     *
     * @returns 是否真的写入（空文本与超限都返回 false，由调用方决定提示）
     */
    function quoteAdd(sessionId, text) {
      const raw = String(text === null || text === undefined ? '' : text)
      const trimmed = raw.trim()
      if (trimmed === '') return { ok: false, reason: 'empty' }
      const bucket = quoteBucketOf(sessionId)
      if (bucket.quotes.length >= QUOTE_MAX_ITEMS) return { ok: false, reason: 'tooMany' }
      const clipped = trimmed.length > QUOTE_MAX_CHARS ? trimmed.slice(0, QUOTE_MAX_CHARS) : trimmed
      bucket.quotes.push({
        id: 'q' + Date.now().toString(36) + '-' + bucket.quotes.length,
        text: clipped,
        truncated: clipped.length < trimmed.length
      })
      quoteNotify(sessionId)
      return { ok: true, reason: null }
    }

    function quoteRemove(sessionId, id) {
      const bucket = quoteBucketOf(sessionId)
      const next = bucket.quotes.filter((q) => q.id !== id)
      if (next.length === bucket.quotes.length) return
      bucket.quotes = next
      quoteNotify(sessionId)
    }

    function quoteClear(sessionId) {
      const bucket = quoteBucketOf(sessionId)
      if (bucket.quotes.length === 0) return
      bucket.quotes = []
      quoteNotify(sessionId)
    }

    /**
     * 取当前选区文本。
     *
     * 只认「有选区」的情况：没有选区时我们不猜你想引用哪条消息 ——
     * 猜错的代价是模型收到一段你没打算引用的内容。
     */
    function currentSelectionText() {
      if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return ''
      const selection = window.getSelection()
      if (selection === null) return ''
      return String(selection.toString() || '')
    }

    // ── 浮动按钮：选中一段文字后在选区上方浮现 ──
    //
    // 与行内按钮的分工：行内按钮「总是可见、点哪条引用哪条」，浮动按钮
    // 「选中才出现、贴着选区」—— 后者更接近用户的直觉（选中了就是要对它做点什么）。
    //
    // 三个必须处理的边界：
    //   ① 输入框内的选区不算 —— 那里是「写」，不是「引」；
    //   ② 顶部空间不足时把按钮放到选区下方，否则会跑到视口外；
    //   ③ 滚动 / 改变窗口大小时直接隐藏 —— 位置会过时，跟着算反而会飘。
    function SoulQuoteFloating(props) {
      const { useSoulController } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((s) => s)
      const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : ''
      const [pos, setPos] = React.useState(null)
      const enabled = state.quoteAsContext === true && sessionId !== '' && typeof createPortal === 'function'

      React.useEffect(() => {
        if (!enabled) {
          setPos(null)
          return undefined
        }
        if (typeof document === 'undefined' || typeof window === 'undefined') return undefined

        let raf = 0
        const measure = () => {
          const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
          if (selection === null || selection.isCollapsed === true || selection.rangeCount === 0) {
            setPos(null)
            return
          }
          const text = String(selection.toString() || '').trim()
          if (text === '') {
            setPos(null)
            return
          }
          // ① 输入框里的选区不算引用
          const anchor = selection.anchorNode
          const element = anchor === null || anchor === undefined
            ? null
            : (anchor.nodeType === 1 ? anchor : anchor.parentElement)
          if (element !== null && typeof element.closest === 'function') {
            const editable = element.closest('[contenteditable="true"]')
            if (editable !== null) {
              setPos(null)
              return
            }
          }
          const range = selection.getRangeAt(0)
          const rect = range.getBoundingClientRect()
          if (rect.width <= 0 && rect.height <= 0) {
            setPos(null)
            return
          }
          const width = 84
          const height = 32
          // ② 上方放不下就放到下方
          const top = rect.top - height - 8 < 4 ? rect.bottom + 8 : rect.top - height - 8
          const maxLeft = (window.innerWidth || 1024) - width - 8
          const left = Math.max(8, Math.min(maxLeft, rect.left + rect.width / 2 - width / 2))
          setPos({ top, left })
        }

        const onSelectionChange = () => {
          if (raf !== 0) return
          raf = requestAnimationFrame(() => {
            raf = 0
            measure()
          })
        }
        // ③ 滚动/缩放让旧坐标失效，直接隐藏
        const hide = () => {
          setPos(null)
        }

        document.addEventListener('selectionchange', onSelectionChange)
        window.addEventListener('scroll', hide, true)
        window.addEventListener('resize', hide)
        return () => {
          if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
          document.removeEventListener('selectionchange', onSelectionChange)
          window.removeEventListener('scroll', hide, true)
          window.removeEventListener('resize', hide)
        }
      }, [enabled, sessionId])

      // ── 发送检测 + 历史注入（方案 B：DOM 注入）──
      //
      // 为什么放在这个组件：Dock 在没有引用时不渲染，发送后引用被清空会把它卸载 ——
      // 而「发送之后把胶囊画到历史里」这件事必须继续存在。本组件在 quotes 为空时
      // 仍挂着（只是返回 null），是更合适的宿主。
      //
      // 发送信号：多了一条用户消息。手动删字不会新增用户消息。
      //
      // ⚠️ 这是**脆弱实现**：依赖宿主的 .userRow 这个 CSS Module 类名（保留了原名）。
      //    宿主改版若换掉它，注入会静默失效（引用功能本身不受影响）。
      //    之所以还是选它：宿主没有提供「用户消息上方」的槽位（只有回合尾部的
      //    turnTail），而用户明确要胶囊在消息上方。
      // 注：旧版这里有一条「读宿主提交阶段」的通道，但代码注释自己已核实
      // conversation.input.overlay 传的是空 props，readSubmitPhase 恒为 null，
      // 从未生效。重写时连它一起删掉 —— 发送只由 Enter 通道清空引用，
      // 消息与引用的关联交给 host 的 session/event 真绑定，不再需要第二通道。

      // ── 队列项上的「含引用」标记 ──
      //
      // 引用是**会话级**的：排队消息在发出时读取当前引用，所以只要引用还在，
      // **每一条**排队消息都会带上它 —— 不存在"这条带、那条不带"。
      // 标记的语义因此是「这条发出时会携带引用」，而不是「这条自己存了引用」。
      //
      // 为什么用 DOM 注入：队列项由宿主的 QueueDock 渲染，我们拿不到它的槽位。
      // ⚠️ 脆弱点：依赖宿主的 hash 类名（F07MqG_row / F07MqG_actions）。
      //    宿主改版若换前缀，标记会静默消失 —— 引用功能本身不受影响。
      //
      // ⚠️ 两个必须防的坑：
      //   ① **自触发死循环**：sync() 会增删 DOM ⇒ 再次触发自己的 observer。
      //      所以「已同步」时必须直接返回，不做任何写入。
      //   ② **性能**：observer 挂在 document.body 上，长对话里 DOM 变动极频繁，
      //      用 requestAnimationFrame 合并成每帧最多一次。
      React.useEffect(() => {
        if (state.quoteAsContext !== true) return undefined
        if (sessionId === '') return undefined
        if (typeof document === 'undefined') return undefined

        const QUEUE_DOCK = '[data-queue-dock]'
        const QUEUE_ROW = '[class*="F07MqG_row"]'
        const QUEUE_ACTIONS = '[class*="F07MqG_actions"]'
        const MARK = 'data-soul-queue-mark'

        // 队列项数量基线：用来发现「有排队消息消失」。
        let queueCount = -1

        const sync = () => {
          const dock = document.querySelector(QUEUE_DOCK)

          // ── 排队消息减少 ⇒ 引用立即失效 ──
          //
          // 用户要求：「引用只属于我按发送的那条消息，排队消息不该带」。
          //
          // 但引用是宿主侧会话级状态，systemPrompt.context **每次请求都会读**，
          // 所以只要它还在，排队消息（steer 插话）就会读到它 —— 这是机制的必然。
          //
          // 唯一能让它「不被排队消息带走」的地方，是在排队消息真正发出**之前**
          // 就让引用失效。做法：盯住队列项数量，一旦减少就清空引用
          // （发出与删除都会让数量减少；两种情况引用都该失效 ——
          //   它本来就是给「我正在写的那条消息」配的，不属于队列里的任何一条）。
          // dock 不在（队列区没渲染）时**不更新基线**：
          // 它在重渲染期间可能短暂消失，若把这一刻当成 0，就会误判成"队列被发走了"。
          // 真的清空队列时 dock 会一直在（只是空列表），能正常走到下面的判断。
          if (dock !== null) {
            const now = dock.querySelectorAll(QUEUE_ROW).length
            if (shouldClearQuotesOnQueueChange(queueCount, now, quoteListOf(sessionId).length)) {
              quoteClear(sessionId)
            }
            queueCount = now
          }

          if (dock === null) return
          const rows = dock.querySelectorAll(QUEUE_ROW)
          const marks = dock.querySelectorAll('[' + MARK + ']')
          const wanted = quoteListOf(sessionId).length > 0

          // 引用没了：移除已有标记（没有标记就什么都不做）
          if (!wanted) {
            if (marks.length === 0) return
            for (const old of marks) {
              if (old.parentElement !== null) old.parentElement.removeChild(old)
            }
            return
          }
          // 已经同步过 → 直接返回，**不写 DOM**（否则会触发自己，形成死循环）
          if (marks.length === rows.length && rows.length > 0) return

          for (const old of marks) {
            if (old.parentElement !== null) old.parentElement.removeChild(old)
          }
          for (const row of rows) {
            const actions = row.querySelector(QUEUE_ACTIONS)
            // 拿不到按钮区就不标（宁可没有，也不要标到奇怪的位置）
            if (actions === null || actions.parentElement === null) continue
            const mark = document.createElement('span')
            mark.className = 'soul-queue-quote-mark'
            mark.setAttribute(MARK, '')
            mark.textContent = t('quote.queueMark')
            mark.title = t('quote.queueMarkHint')
            actions.parentElement.insertBefore(mark, actions)
          }
        }

        let raf = 0
        const schedule = () => {
          if (raf !== 0) return
          if (typeof requestAnimationFrame !== 'function') {
            sync()
            return
          }
          raf = requestAnimationFrame(() => {
            raf = 0
            sync()
          })
        }

        sync()
        if (typeof MutationObserver !== 'function') return undefined
        const observer = new MutationObserver(schedule)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
          observer.disconnect()
          if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
        }
      }, [state.quoteAsContext, sessionId, t])

      // ── 通道二：Enter（发送动作本身，最及时）──
      //
      // 为什么需要它：DOM 通道要等新回合渲染出来才清，用户会觉得「没立即消失」。
      // 而「按 Enter」就是发送意图本身 —— 宿主把 Enter 绑成发送（Shift+Enter 才是换行，
      // 输入框的提示也印着 Cmd/Ctrl+Enter 是插话）。
      //
      // 三个必须排除的情况：
      //   · shiftKey —— 换行，不是发送；
      //   · isComposing —— 输入法还在组合（中文选字时按 Enter 是在确认候选）；
      //   · 焦点不在可编辑区 —— 别处按 Enter 与我们无关。
      //
      // 与 DOM 通道动作相同（先快照再清空），所以两条通道都命中也不会出错。
      React.useEffect(() => {
        if (state.quoteAsContext !== true) return undefined
        if (sessionId === '') return undefined
        if (typeof document === 'undefined') return undefined
        if (typeof document.addEventListener !== 'function') return undefined

        const onKeyDown = (ev) => {
          if (ev.key !== 'Enter') return
          if (ev.shiftKey === true) return
          if (ev.isComposing === true) return
          const target = ev.target
          if (target === null || target === undefined) return
          if (typeof target.closest !== "function") return
          if (target.closest('[contenteditable="true"]') === null) return
          // 发送即清空本地引用（同步给 host 的送达层）。
          // 「这条消息带了哪些引用」由 host 侧 session/event 真绑定负责，
          // 客户端不再做任何快照 / 推断。
          quoteClear(sessionId)
        }

        // 捕获阶段：即使宿主的编辑器中转/停掉冒泡也能听到
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [state.quoteAsContext, sessionId])

      React.useEffect(() => {
        if (state.quoteAsContext !== true) return undefined
        if (sessionId === '') return undefined
        if (typeof document === 'undefined') return undefined
        if (typeof MutationObserver !== 'function') return undefined

        // ============================================================
        // 历史胶囊：按「消息唯一 id」真绑定绘制
        //
        // 旧实现靠 DOM 观察 + 推断（pending / 数量变化 / 文本变化 /
        // 快照前最后一条…）决定引用属于哪条消息，在桌面端反复出现
        // 「不出现 / 迁移到最新消息 / 过几秒消失」。全部删除。
        //
        // 现在只有两步，没有任何推断：
        //   ① host 侧 session/event 把引用绑定到 user/message 的 data.id 并落盘
        //      （见 index.mjs registerQuoteBinding）；
        //   ② 这里遍历 DOM 的 data-chat-node-key，提取出同一个 id 去查表，
        //      命中就在这条消息上方画胶囊。
        //
        // 两端能对上的依据（已查宿主源码）：
        //   messageDefinition.kind = "input-message" 的 match 返回
        //   { id: String(event.data.id) }；data-chat-node-key 实测形如
        //   13:input-message<uuid>，<uuid> === event.data.id。
        // ============================================================
        const ATTR = 'data-soul-quote-sent'
        const FOR_ATTR = 'data-soul-quote-for'
        const USER_ROW = '[class*="userRow"]'
        const FLOW_SLOT = '[data-slot="conversation.chat.flow"]'

        // 从 node-key 提取消息裸 id：13:input-message<uuid> → <uuid>
        function messageIdOf(nodeKey) {
          const raw = String(nodeKey === null || nodeKey === undefined ? '' : nodeKey)
          const at = raw.lastIndexOf('input-message')
          if (at < 0) return null
          const id = raw.slice(at + 'input-message'.length)
          return id === '' ? null : id
        }

        let bindings = {}          // 消息 id -> { quotes, at }
        let observer = null
        let list = null
        let disposed = false

        async function loadBindings() {
          try {
            const url = new URL('/api/soul/quotes/bound', hostBase())
            url.searchParams.set('sessionId', sessionId)
            const res = await fetch(url.toString())
            if (!res.ok) return
            const data = await res.json()
            if (data && data.ok === true && data.bindings && typeof data.bindings === 'object') {
              bindings = data.bindings
            }
          } catch (err) {
            // 拉取失败保留上一次的绑定表，不清空 —— 宁可少刷新，不要瞬间全消失。
          }
        }

        function paint() {
          // 哪些消息理应有胶囊：只认绑定表里存在、且 DOM 里确实有对应消息的 id。
          const wanted = new Set()
          for (const row of document.querySelectorAll(USER_ROW)) {
            if (typeof row.closest !== 'function') continue
            const holder = row.closest('[data-chat-node-key]')
            if (holder === null) continue
            const id = messageIdOf(holder.getAttribute('data-chat-node-key'))
            if (id !== null && Object.prototype.hasOwnProperty.call(bindings, id)) wanted.add(id)
          }

          // 清理：删掉不属于任何「当前应有」条目的旧胶囊。
          for (const stale of document.querySelectorAll('[' + ATTR + ']')) {
            const forId = stale.getAttribute(FOR_ATTR)
            if (forId === null || !wanted.has(forId)) {
              if (stale.parentElement !== null) stale.parentElement.removeChild(stale)
            }
          }

          for (const row of document.querySelectorAll(USER_ROW)) {
            if (typeof row.closest !== 'function') continue
            const holder = row.closest('[data-chat-node-key]')
            if (holder === null) continue
            const id = messageIdOf(holder.getAttribute('data-chat-node-key'))
            if (id === null) continue
            const entry = bindings[id]
            if (entry === undefined || !Array.isArray(entry.quotes) || entry.quotes.length === 0) continue

            // 这条消息已经画过就跳过（避免重复插入）
            let drawn = false
            for (const b of document.querySelectorAll('[' + FOR_ATTR + ']')) {
              if (b.getAttribute(FOR_ATTR) === id) { drawn = true; break }
            }
            if (drawn) continue

            const badge = document.createElement('div')
            badge.className = 'soul-quote-sent'
            badge.setAttribute(ATTR, String(entry.at || 0))
            badge.setAttribute(FOR_ATTR, id)
            badge.textContent = t('quote.sentBadge', { count: String(entry.quotes.length) })
            const tip = document.createElement('div')
            tip.className = 'soul-quote-sent-tip'
            tip.textContent = entry.quotes
              .map((q, i) => t('quote.sentItem', { index: String(i + 1), text: String((q && q.text) || '') }))
              .join('\n\n')
            badge.appendChild(tip)
            row.insertBefore(badge, row.firstChild)
          }
        }

        // 绑定表是 host 侧在消息提交时写的，可能比 DOM 渲染晚一点点到达；
        // 所以 observer 每次触发都先拉一次再画，而不是只在挂载时拉一次。
        let refreshTimer = null
        function refresh() {
          if (refreshTimer !== null) clearTimeout(refreshTimer)
          refreshTimer = setTimeout(() => {
            refreshTimer = null
            if (disposed) return
            void loadBindings().then(paint)
          }, 120)
        }

        function findList() {
          const flow = document.querySelector(FLOW_SLOT)
          if (flow !== null) return flow
          const row = document.querySelector(USER_ROW)
          return row === null ? null : row.parentElement
        }

        function attach() {
          const found = findList()
          if (found === null) return
          if (observer !== null) observer.disconnect()
          list = found
          observer = new MutationObserver(() => {
            if (list !== null && list.isConnected === false) { attach(); return }
            if (list !== null && list !== document.querySelector(FLOW_SLOT) && document.querySelector(FLOW_SLOT) !== null) {
              attach(); return
            }
            refresh()
          })
          observer.observe(list, { childList: true, subtree: true })
        }

        // 首次：立刻拉一次画一遍；host 写盘稍慢时 observer 会再触发补齐。
        void loadBindings().then(paint)
        attach()
        // 兜底轮询：万一 observer 没触发（例如消息列表整体替换但容器未变），
        // 每 2 秒拉一次，保证绑定表最终能反映到 DOM 上。
        const poll = setInterval(refresh, 2000)

        return () => {
          disposed = true
          if (refreshTimer !== null) clearTimeout(refreshTimer)
          clearInterval(poll)
          if (observer !== null) observer.disconnect()
          for (const stale of document.querySelectorAll('[' + ATTR + ']')) {
            if (stale.parentElement !== null) stale.parentElement.removeChild(stale)
          }
        }
      }, [state.quoteAsContext, sessionId, t])

      if (pos === null || !enabled) return null

      const onQuote = () => {
        const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
        const text = selection === null ? '' : String(selection.toString() || '')
        quoteAdd(sessionId, text)
        if (selection !== null && typeof selection.removeAllRanges === 'function') selection.removeAllRanges()
        setPos(null)
      }

      return createPortal(
        e('button', {
          type: 'button',
          className: 'soul-quote-float',
          style: { top: pos.top + 'px', left: pos.left + 'px' },
          // 同行内按钮：按下时不能让选区塌陷，否则拿不到那段话
          onMouseDown: (ev) => ev.preventDefault(),
          onClick: onQuote,
          title: t('quote.actionHint')
        }, t('quote.actionFloat')),
        document.body
      )
    }

    // ── 浮层：挂在输入框上方（与「目标」「队列」同区） ──
    function SoulQuoteDock(props) {
      const { useSoulController } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((s) => s)
      const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : ''
      const [quotes, setQuotes] = React.useState(() => (sessionId === '' ? [] : [...quoteListOf(sessionId)]))

      React.useEffect(() => {
        if (sessionId === '') return undefined
        setQuotes([...quoteListOf(sessionId)])
        return quoteSubscribe(sessionId, () => setQuotes([...quoteListOf(sessionId)]))
      }, [sessionId])

      // 把引用同步给宿主。用「id 序列」当依赖而不是数组本身 —— 数组每次都是新引用，
      // 直接依赖它会让 effect 每渲染都跑一遍。
      //
      // 空数组即清除（端点语义如此），所以「清空」不需要额外的 API。
      const quoteKey = quotes.map((q) => q.id).join('|')
      const controller = props.controller
      React.useEffect(() => {
        if (sessionId === '') return
        if (!controller || typeof controller.saveQuotes !== 'function') return
        // 失败不打断用户：引用留在本地，下一次变更会再试。
        // 送达侧的 context 每次都读宿主侧的最新值，所以一次失败不影响已有引用。
        Promise.resolve(controller.saveQuotes(sessionId, quotes.map((q) => ({ text: q.text }))))
          .catch(() => {})
      }, [sessionId, quoteKey])

      if (sessionId === '') return null
      if (state.quoteAsContext !== true) return null
      if (quotes.length === 0) return null

      // 结构参照宿主的「排队消息」(queue dock)：**单行一条**，图标 + 文字 + 右侧按钮，
      // 没有标题行。之前我自己加了「引用（N）」标题 + 「清空」，视觉上比队列重一档，
      // 与上下相邻的宿主组件不像一套东西（用户明确要求照队列的样式来）。
      //
      // 文字用 CSS 省略号截断（nowrap + ellipsis），不再按固定字符数切 ——
      // 窗口宽窄不同，固定字数在窄屏会截不齐。
      return e('div', { className: 'soul-quote-dock' },
        // 结构与宿主的队列消息**一一对应**：dock > panel > list > row。
        //
        // 少了 panel 这一层，panel 的 radius-lg 上圆角与 overflow:hidden 就没有
        // 承载者 —— 悬停高亮会溢出到圆角之外，卡片顶部也没有那道弧。
        // 少了 list 这一层，就没有 max-height 与滚动，引用多了会无限撑高。
        // 这正是「和排队消息样式不统一」的真实原因：不是数值不同，是**层级不同**。
        e('div', { className: 'soul-quote-panel' },
          e('div', { className: 'soul-quote-list' },
            ...quotes.map((quote) => e('div', { className: 'soul-quote-item', key: quote.id },
              e('span', { className: 'soul-quote-icon', 'aria-hidden': true }, '❝'),
              e('span', { className: 'soul-quote-text' }, quote.text),
              e('button', {
                type: 'button',
                className: 'soul-quote-remove',
                'aria-label': t('quote.remove'),
                title: t('quote.remove'),
                onClick: () => quoteRemove(sessionId, quote.id)
              }, '×')))),
          // 多条时才给「清空」—— 只有一条时右侧的 × 已经够了
          quotes.length > 1
            ? e('button', {
                type: 'button',
                className: 'soul-quote-clear-all',
                onClick: () => quoteClear(sessionId)
              }, t('quote.clear'))
            : null)
      )
    }

    function SoulOverview(props) {
      const { controller, useSoulController } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((s) => s)
      // t26: отображаемые имена встроенных пресетов; ключи остаются в onClick/payload/URL.
      const uiLocale = useUiLocale()
      const labelOf = (name) => personaLabelOf(name, state.personas ? state.personas[name] : null, uiLocale, state.builtinI18n)

      // 宿主 uiWorkspace 可能晚于本包装载：订阅它，到了再让会话行可点。
      // 服务缺席时行照常显示，只是不带可点样式 —— 不给「点不动的按钮」。
      // 跳转失败要**说出来**，不能静默 —— 静默正是「点了没反应」的成因。
      const [openError, setOpenError] = React.useState(null)
      // ── 会话覆盖维护 ──
      // 与插件详情页共用同一套扫描 / 两步确认 / 5s 自动解除状态机（见 useSessionGc）。
      const gc = useSessionGc(controller, t)
      const {
        plan: gcPlan, error: gcError, notice: gcNotice, busy: gcBusy,
        collectable, complete, canApply, scan: scanGc, apply: applyGc
      } = gc

      const [canOpenSession, setCanOpenSession] = React.useState(
        () => workspaceService.get() !== null
      )
      React.useEffect(
        () => workspaceService.subscribe(() => setCanOpenSession(workspaceService.get() !== null)),
        []
      )

      /**
       * 把某个会话切到主视图。
       *
       * ── 为什么两种 id 形式都试 ──
       * 注册表里是 `session-<uuid>`，而宿主内部大多用无前缀 `<uuid>`。但宿主
       * `resolveTarget` 的校验是：
       *   has(id) || summaries.some(s => s.sessionId === id) || subagentAddress
       * 三者都不匹配就抛 `sessions.retain: unknown session`。
       * 而 `summaries` 只包含**列表已加载**的会话、`sessions` 只含**已实例化**的，
       * 所以哪个形式能过并不完全由代码决定，取决于运行时状态。
       * 与其押一种，不如两种按顺序试 —— 失败的那个会自行 release，无副作用。
       *
       * ── 为什么不再静默 ──
       * 最初这里是 `catch {}`，结果「点了没反应」而无从得知原因。
       * 现在失败会把宿主给的原话显示出来。
       */
      const openSessionOf = (rawId) => {
        const service = workspaceService.get()
        if (!service || typeof service.openSession !== 'function') {
          setOpenError(t('ov.openNoService'))
          return
        }
        const raw = String(rawId)
        const bare = raw.replace(/^session-/, '')
        // 先试无前缀（宿主内部主流形式），再试带前缀（注册表原样）
        const candidates = bare === raw ? [raw] : [bare, raw]
        let lastError = null
        for (const candidate of candidates) {
          try {
            service.openSession(candidate)
            setOpenError(null)
            return
          } catch (err) {
            lastError = err
          }
        }
        const reason = lastError === null ? '' : String(lastError.message || lastError)
        setOpenError(t('ov.openFailed', { reason }))
        // 同时打到控制台：面板上的提示可能被用户忽略，控制台留给排查
        if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-soul] openSession failed:', lastError)
      }

      const [view, setView] = React.useState(null)
      // 会话标题单独一份：阶段 2 才拿到，合并发生在渲染时（见 reload 的说明）
      const [titles, setTitles] = React.useState({})
      // 是否显示「空会话」（从未对话过的）。默认**隐藏** ——
      // 它们只是占位，会把真正有内容的会话挤下去。
      // 但绝不静默隐藏：下面有一行「显示 N 个空会话」的开关，
      // 用户想看随时能展开。
      const [showBlank, setShowBlank] = React.useState(false)
      // 正在就地改绑的工作区（null = 没有）。
      //
      // 为什么在总览里做：失效绑定的「修复」原先要跳到插件详情页，改完还得
      // 切回来 —— 两次跳转只为了改一个下拉。而 controller 里
      // `saveWorkspacePersona` 早就现成，就地展开预设列表即可。
      const [rebinding, setRebinding] = React.useState(null)
      const [rebindBusy, setRebindBusy] = React.useState(false)
      // 全局人设切换：是否展开预设列表 + 忙碌 + 失败原因。
      //
      // 为什么单独一份而不是复用 rebinding：那是「给某个工作区改绑」，
      // 两者语义不同（一个动全局配置、一个动工作区绑定），混用一个 state
      // 会让「点工作区的修复」把全局那张卡也展开。
      // —— 面板自滚动 ——
      //
      // 问题：展开的工作区越多，内容越长，下方的预设库被顶出可见区就看不到了。
      //
      // 为什么不用纯 CSS（height:100%）：宿主把 main 面板放在它的布局容器里，
      // 那些类名是 hash 过的、且 CSS 打在 web 前端的 bundle 里，插件无法可靠地
      // 假设「父容器高度可继承」。height:100% 一旦落在 auto 高度的容器上就失效。
      //
      // 所以直接量：沿祖先链找到**第一个会裁剪内容的容器**（overflowY !== visible
      // 且有实际高度），把它的可见高度作为本面板的上限。这样不论宿主怎么排布
      // 都成立，且内容不超出时不会多出一条没用的滚动槽。
      const scrollRef = React.useRef(null)
      const [switchingGlobal, setSwitchingGlobal] = React.useState(false)
      const [switchBusy, setSwitchBusy] = React.useState(false)
      const [switchError, setSwitchError] = React.useState(null)
      const [rebindError, setRebindError] = React.useState(null)
      const [error, setError] = React.useState(null)
      // 用户手动展开/收起过的工作区（workspaceId → 是否展开）。
      // 与「自动展开」分开存：自动展开每次渲染算得出来，用户的点击必须能压过它。
      const [toggles, setToggles] = React.useState({})

      // 宿主 pluginNavigation 可能晚于本包装载：订阅它，到了再让按钮出现。
      const [canJump, setCanJump] = React.useState(() => hostNavigation.get() !== null)
      React.useEffect(
        () => hostNavigation.subscribe(() => setCanJump(hostNavigation.get() !== null)),
        []
      )

      const reload = async () => {
        // 两阶段加载（0.9.0-aq）：
        //   阶段 1（快，~20ms）：工作区 / 会话成员 / 活跃时间 / 人设 —— 立刻可见
        //   阶段 2（慢，数秒）：会话标题 —— 到了再补，不挡着第一屏
        //
        // 之所以要拆：标题走 sessionQuery.readTitleSnapshots，它要为每个会话
        // 折叠整条事件流；34 个会话实测约 5 秒。而标题只是锦上添花，
        // 让用户对着「加载中」干等 5 秒是不可接受的。
        try {
          const payload = await controller.fetchOverview(false)
          setView(payload)
          setError(null)
        } catch (err) {
          // 失败即清空：继续渲染上一次成功的列表会让用户对着过期数据做判断
          setView(null)
          setError(messageOf(err))
          return
        }

        // ★ 立刻从宿主的 sessions store 取标题（**零日志读取，即时**）。
        //
        // 这是「一进来就有标题」的关键：宿主自己维护了标题的增量投影
        // （projectionValues.title），侧栏就是靠它秒显的。读同一份投影不需要
        // 折叠任何日志，所以第一屏就能出标题，不再出现「先闪一下短 id」。
        const immediate = titlesFromSessionStore()
        if (Object.keys(immediate).length > 0) setTitles(immediate)

        // 阶段 2：标题。失败不算错误 —— 没有标题时行上显示短 id，仍然可用。
        //
        // 标题存**独立 state**，不塞进 view：
        //   view 是阶段 1 的快照，阶段 2 只多一批标题。拆成两份状态后，
        //   合并发生在渲染时（按 id 查表），不再依赖「函数式 setState 的
        //   prev 一定是最新值」这个前提 —— 后者在中间被别的 setView 插队、
        //   或 updater 被重复调用时都会失效，表现为标题永远不出现。
        try {
          const titled = await controller.fetchOverview(true)
          const map = {}
          for (const s of titled.sessions || []) {
            if (typeof s.id === 'string' && typeof s.title === 'string' && s.title !== '') {
              map[s.id] = s.title
            }
          }
          // **合并**而不是覆盖：阶段 1 之前已经从 sessions store 拿到一批标题，
          // 直接 setTitles(map) 会把它们冲掉（map 只含日志折叠出来的那批，
          // 而折叠可能失败或超时）。两份都留着，新值优先。
          setTitles((prev) => ({ ...prev, ...map }))
        } catch {
          // 标题拿不到就用短 id，不打扰用户
        }
      }

      React.useEffect(() => {
        void reload()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // —— 面板自滚动 ——
      //
      // 问题：展开的工作区越多，内容越长，下方的预设库被顶出可见区就看不到了。
      //
      // 为什么不用纯 CSS（height:100%）：宿主把 main 面板放在它的布局容器里，
      // 那些类名是 hash 过的、且 CSS 打在 web 前端的 bundle 里，插件无法可靠地
      // 假设「父容器高度可继承」。height:100% 一旦落在 auto 高度的容器上就失效。
      //
      // 所以直接量：沿祖先链找到**第一个会裁剪内容的容器**（overflowY !== visible
      // 且有实际高度），把它的可见高度作为本面板的上限。这样不论宿主怎么排布
      // 都成立，且内容不超出时不会多出一条没用的滚动槽。
      React.useEffect(() => {
        const el = scrollRef.current
        if (!el) return undefined
        const sync = () => {
          // 沿祖先链找第一个「会裁剪」的容器：它才是真正限制可见高度的那层
          let node = el.parentElement
          let limit = 0
          while (node !== null && node !== undefined) {
            let overflowY = ''
            try {
              overflowY = globalThis.getComputedStyle(node).overflowY
            } catch {
              overflowY = ''
            }
            // hidden / auto / scroll 都会裁剪；visible 不裁
            if (overflowY !== '' && overflowY !== 'visible' && node.clientHeight > 0) {
              limit = node.clientHeight
              break
            }
            node = node.parentElement
          }
          // 找不到裁剪容器（页面整体滚动）时不设上限：那种情况本来就看得全，
          // 硬加一条滚动槽反而多一层嵌套滚动。
          if (limit > 0) el.style.maxHeight = `${limit}px`
          else el.style.removeProperty('max-height')
        }
        sync()
        if (typeof globalThis.ResizeObserver !== 'function') return undefined
        // 观察窗口大小变化（祖先高度随之变）与自身内容变化（展开/收起工作区）
        const observer = new globalThis.ResizeObserver(sync)
        if (el.parentElement) observer.observe(el.parentElement)
        return () => observer.disconnect()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // —— 数据变化时自动重拉 ——
      //
      // 两个触发源，覆盖两种真实场景：
      //
      //   ① **别处改了数据**（设置页改人设、插件详情页改绑、斜杠命令）：
      //      这些都会写进 soulController store，订阅它即可立刻跟上。
      //      这是用户最常遇到的 —— 改完切回来看还是旧的。
      //   ② **切回本面板**（layout 的 activePanelId 变回本面板）：
      //      宿主的 main 面板按 entryKey 切换子树，正常情况下切走会卸载、
      //      切回会重新挂载并重拉。但「保活/不卸载」的实现差异不该让用户
      //      看到旧数据，所以这里再兜一层。
      //
      // 都只在「需要时」触发，避免无谓重拉（每次都要走判空与标题）。

      // ① store 变化：**直接订阅 store**，比较关键字段的指纹，变了才重拉。
      //
      // 为什么不在渲染里算指纹、靠 deps 触发：那依赖「store 通知 → 组件重渲染
      // → effect deps 变化」这条链，中间任何一环不成立（比如宿主把面板保活、
      // 或渲染被跳过）就永远不会重拉。直接订阅是单跳，最可靠。
      //
      // 为什么用指纹而不是「有任何变化就重拉」：store 里有 loading/saving
      // 这类高频字段，全量响应会把面板刷成幻灯片。
      React.useEffect(() => {
        const store = controller.store
        if (!store || typeof store.subscribe !== 'function') return undefined
        const fingerprintOf = (snapshot) => {
          const s = snapshot || {}
          const personas = s.personas ? Object.keys(s.personas).sort().join(',') : ''
          const bound = s.bindings ? Object.keys(s.bindings).sort().join(',') : ''
          // store 把配置字段**平铺在根上**（没有嵌套的 config）
          const shape = [s.style, s.headingLists, s.emoji, s.tables, s.warmth, s.enthusiasm, s.replyLength, s.language]
            .map((v) => String(v))
            .join('|')
          return personas + '#' + bound + '#' + shape
        }
        let last = fingerprintOf(store.getSnapshot())
        const unsubscribe = store.subscribe(() => {
          const next = fingerprintOf(store.getSnapshot())
          if (next === last) return
          last = next
          void reload()
        })
        return unsubscribe
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      const wasVisibleRef = React.useRef(isOverviewVisible())
      React.useEffect(() => {
        const check = () => {
          const now = isOverviewVisible()
          const before = wasVisibleRef.current
          wasVisibleRef.current = now
          if (!before && now) void reload()
        }
        // layout 到达 / 变化时都检查一次
        const offLayout = layoutService.subscribe(check)
        // panelInfo 本身是宿主 store：能订阅就订阅，订阅不了就退回轮询。
        // 轮询是有代价的，所以只在拿不到 store 时启用，且间隔放宽到 2s。
        let offStore = null
        const service = layoutService.get()
        if (service && service.panelInfo && typeof service.panelInfo.subscribe === 'function') {
          try {
            offStore = service.panelInfo.subscribe(check)
          } catch {
            offStore = null
          }
        }
        const timer = offStore === null ? setInterval(check, 2000) : null
        return () => {
          offLayout()
          if (typeof offStore === 'function') offStore()
          if (timer !== null) clearInterval(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // 预设库名称 → 条目（画特质摘要要用 personaRowMetaOf）
      React.useEffect(() => {
        if (state.personas === null) void controller.loadPersonas()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      /**
       * 就地改绑某个工作区的人设。
       *
       * 成功后直接重拉总览（服务端会返回新的 workspaces，但总览的会话人设
       * 也跟着变，整体重拉最省心）；失败只在本行显示原因，不动其它行。
       */
      /**
       * 切换**全局**人设（`controller.usePersona`）。
       *
       * 这是总览页最高频的动作 —— 原先要跳到设置页 → 展开人设预设 → 点使用，
       * 四步。现在一进面板就能换。
       *
       * 与工作区改绑的区别：这个改的是全局配置，会立刻推给活动会话。
       */
      const switchGlobalPersona = async (persona) => {
        if (switchBusy) return
        setSwitchBusy(true)
        setSwitchError(null)
        try {
          await controller.usePersona(persona)
          setSwitchingGlobal(false)
          await reload()
        } catch (err) {
          setSwitchError(messageOf(err))
        } finally {
          setSwitchBusy(false)
        }
      }

      const rebindWorkspace = async (workspaceId, persona) => {
        if (rebindBusy) return
        setRebindBusy(true)
        setRebindError(null)
        try {
          await controller.saveWorkspacePersona(workspaceId, persona)
          setRebinding(null)
          await reload()
        } catch (err) {
          setRebindError(messageOf(err))
        } finally {
          setRebindBusy(false)
        }
      }

      const openPluginPage = () => {
        const nav = hostNavigation.get()
        if (nav) nav.openBundle('dsh-soul')
      }

      const workspaces = Array.isArray(view && view.workspaces) ? view.workspaces : []
      const sessions = Array.isArray(view && view.sessions) ? view.sessions : []

      // 按最近活跃倒序；没有时间的排最后（不当作 0，那会让它们看似"很久以前"）
      const sortedWorkspaces = [...workspaces]
      sortedWorkspaces.sort((a, b) => {
        const am = typeof a.lastActiveAt === 'number' ? a.lastActiveAt : null
        const bm = typeof b.lastActiveAt === 'number' ? b.lastActiveAt : null
        if (am === null && bm === null) return 0
        if (am === null) return 1
        if (bm === null) return -1
        return bm - am
      })

      // 会话按工作区归组；没有归属的单独一组（不能静默丢）
      const sessionsByWorkspace = (() => {
        const map = new Map()
        const orphan = []
        for (const s of sessions) {
          const id = s && s.workspaceId ? String(s.workspaceId) : ''
          if (id === '') { orphan.push(s); continue }
          if (!map.has(id)) map.set(id, [])
          map.get(id).push(s)
        }
        return { map, orphan }
      })()

      // 含「本会话覆盖」的工作区默认展开：那是最需要被看见的偏离
      const autoOpen = (() => {
        const set = new Set()
        for (const s of sessions) {
          if (s && s.hasOverride && s.workspaceId) set.add(String(s.workspaceId))
        }
        return set
      })()

      const isOpen = (workspaceId) => {
        const key = String(workspaceId)
        if (Object.prototype.hasOwnProperty.call(toggles, key)) return toggles[key]
        return autoOpen.has(key)
      }

      const toggle = (workspaceId) => {
        const key = String(workspaceId)
        setToggles((prev) => ({ ...prev, [key]: !isOpen(key) }))
      }

      // —— 子块 ——

      const renderSessions = (list) => {
        if (list.length === 0) return null

        // 空会话（从未对话过的）默认不显示：它们只是占位，会把有内容的挤下去。
        // 但绝不静默隐藏 —— 末尾有一行「显示 N 个空会话」的开关。
        const blanks = list.filter((s) => s.blank === true)
        const visible = showBlank ? list : list.filter((s) => s.blank !== true)

        // 单个工作区可能有几十上百个会话（本机实测有一个 49 个）。
        // 展开后整屏都是会话行，反而看不到别的工作区 —— 只列最近的 SESSIONS_PER_WS 条，
        // 其余用一行小字说明「还有 N 个」，不静默藏起来。
        const shown = visible.slice(0, SESSIONS_PER_WS)
        const rest = visible.length - shown.length

        // 全部都是空会话且未开启显示时，给一行提示而不是一片空白
        if (shown.length === 0 && blanks.length > 0) {
          return e('div', { className: 'soul-ov-sessions' },
            e('button', {
              type: 'button',
              className: 'soul-ov-more',
              onClick: () => setShowBlank(true)
            }, t('ov.showBlank', { count: blanks.length })))
        }
        return e('div', { className: 'soul-ov-sessions' },
          shown.map((s) => {
            const hasOverride = s.hasOverride === true
            // 字段级来源：服务端按相邻层中间配置逐字段比对得出，与真实装配同源。
            // 有覆盖先看会话层，否则按最高优先级的非全局层如实点名；provenance 缺席时
            // 退回「跟随上层」，不猜是工作区还是全局。
            const provenance = s.provenance && typeof s.provenance === 'object' ? s.provenance : null
            let primaryLayer = 'global'
            if (provenance) {
              for (const layer of ['session', 'workspace', 'directory']) {
                if (Object.values(provenance).includes(layer)) { primaryLayer = layer; break }
              }
            }
            const sourceText = hasOverride
              ? t('ov.sessionOverride')
              : (primaryLayer === 'global'
                  ? t('ov.sessionFollowUpper')
                  : t(`ov.source.${primaryLayer}`))
            const fieldSources = provenance
              ? Object.entries(provenance).filter(([, layer]) => layer !== 'global')
              : []
            const id = typeof s.id === 'string' ? s.id : ''
            // 显示**会话标题**（宿主的折叠标题），不是 id —— id 是一串 UUID，
            // 对用户没有意义。标题缺席时退回短 id，至少还能认出来。
            // 阶段 2 的标题按 id 查表：阶段 1 时表还是空的，行上先显示短 id，
            // 标题到了这一行会自然重渲染出标题。
            // titles 的键是**无前缀**的规范化 id（宿主 store 的形式），
            // 而 s.id 可能带 `session-` 前缀 —— 两种都查一次。
            const normId = id.replace(/^session-/, '')
            const staged = typeof titles[normId] === 'string'
              ? titles[normId]
              : (typeof titles[id] === 'string' ? titles[id] : '')
            const title = staged !== '' ? staged : (typeof s.title === 'string' ? s.title : '')
            // 标题缺席时的短 id：**必须先剥掉 `session-` 前缀再截断**。
            // 否则 slice(0,8) 恰好切在 "session-" 上，每一行都显示成一样的
            // 「session-」，看起来像一堆脏数据（实际是我的显示 bug）。
            const shortId = id.replace(/^session-/, '').slice(0, 8)
            // 显示优先级：标题 > 「空会话」> 短 id。
            //
            // 为什么单独标出空会话：这类会话只有系统初始化事件（permission/preset、
            // sandbox/mode、agent/inbox/spliced…），从未产生 user/assistant 消息，
            // 所以**折叠不出标题**。只显示一串 `2c8f20e5` 会让人以为数据坏了。
            const label = title !== ''
              ? title
              : (s.blank === true
                  ? t('ov.blankSession')
                  : (shortId === '' ? t('ov.untitledSession') : shortId))
            // 可点：把会话切到主视图。
            //
            // 这一行原本**有 hover 背景却没有 onClick** —— 看起来能点、点了没反应，
            // 比完全不给反馈更糟。服务缺席时（拿不到 uiWorkspace）退回纯展示，
            // 且**不给**可点样式：不给「点不动的按钮」。
            const openable = canOpenSession
            const layerLabel = (layer) => t(layer === 'session' ? 'ov.sessionOverride' : `ov.source.${layer}`)
            return e('div', { className: 'soul-ov-session-wrap', key: `sess-${id}` },
              e('div', {
                className: openable ? 'soul-ov-session soul-ov-session-openable' : 'soul-ov-session',
                title: openable ? t('ov.openSessionTitle') : id,
                // 键盘可达：div 需要显式声明按钮语义，并自己处理 Enter / Space
                ...(openable ? {
                  role: 'button',
                  tabIndex: 0,
                  onClick: () => openSessionOf(id),
                  onKeyDown: (ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault()
                      openSessionOf(id)
                    }
                  }
                } : {})
              },
                e('span', { className: hasOverride ? 'soul-ov-dot soul-ov-dot-override' : 'soul-ov-dot' }),
                e('span', { className: 'soul-ov-session-name' }, label),
                s.persona && e('span', { className: 'soul-ov-session-persona' }, s.persona),
                e('span', {
                  className: hasOverride || primaryLayer !== 'global'
                    ? 'soul-ov-session-src soul-ov-session-src-override'
                    : 'soul-ov-session-src'
                }, sourceText)
              ),
              // 仅列被覆盖的字段，避免一屏全是「跟随全局」的噪声；字段名复用变更记录标签。
              fieldSources.length > 0 && e('div', { className: 'soul-ov-session-sources' },
                e('span', { className: 'soul-ov-session-sources-label' }, t('ov.fieldSources')),
                fieldSources.map(([field, layer]) => e('span', {
                  key: `src-${field}`,
                  className: 'soul-ov-source-chip'
                }, `${t(HISTORY_FIELD_LABELS[field] || field)} ← ${layerLabel(layer)}`))
              )
            )
          }),
          rest > 0 && e('div', { className: 'soul-ov-empty' }, t('ov.moreSessions', { count: rest })),
          // 空会话的显示开关：默认隐藏，但必须留一个看得见的入口
          blanks.length > 0 && e('button', {
            type: 'button',
            className: 'soul-ov-more',
            onClick: () => setShowBlank((v) => !v)
          }, t(showBlank ? 'ov.hideBlank' : 'ov.showBlank', { count: blanks.length }))
        )
      }

      // 可选的预设名（内置优先，与设置页同一套排序，避免两处顺序不一致）
      const personaChoices = state.personas
        ? Object.keys(state.personas).sort((a, b) => {
            const ab = state.personas[a] && state.personas[a].builtin === true ? 0 : 1
            const bb = state.personas[b] && state.personas[b].builtin === true ? 0 : 1
            return ab !== bb ? ab - bb : a.localeCompare(b, 'zh')
          })
        : []

      const renderWorkspace = (w) => {
        const id = String(w.workspaceId)
        const open = isOpen(id)
        const invalid = w.invalidPersona === true
        const mine = sessionsByWorkspace.map.get(id) || []
        const pill = w.bound
          ? (invalid
              ? e('span', { className: 'soul-ov-pill soul-ov-pill-bad' },
                  t('ov.invalid', { name: w.persona === null ? '' : labelOf(w.persona) }))
              : e('span', { className: 'soul-ov-pill' }, w.persona === null ? '' : labelOf(w.persona)))
          : e('span', { className: 'soul-ov-pill soul-ov-pill-inherit' }, t('ov.inheritGlobal'))

        return e('div', { key: `ws-${id}` },
          e('button', {
            type: 'button',
            className: 'soul-ov-ws',
            'aria-expanded': open ? 'true' : 'false',
            'data-invalid': invalid ? 'true' : 'false',
            onClick: () => toggle(id)
          },
            e('span', { className: 'soul-ov-caret', 'aria-hidden': 'true' }, e('svg', {
              viewBox: '0 0 16 16', width: 10, height: 10, fill: 'none',
              stroke: 'currentColor', strokeWidth: 2,
              strokeLinecap: 'round', strokeLinejoin: 'round'
            }, e('path', { d: 'M6 3 L11 8 L6 13' }))),
            e('span', { className: 'soul-ov-ws-main' },
              e('span', { className: 'soul-ov-ws-title' },
                typeof w.title === 'string' && w.title !== '' ? w.title : id),
              typeof w.path === 'string' && w.path !== '' &&
                e('span', { className: 'soul-ov-ws-path' }, w.path)),
            e('span', { className: 'soul-ov-arrow', 'aria-hidden': 'true' }, '→'),
            pill,
            // 就地改绑：不再跳插件详情页（那要来回两次），直接展开预设列表。
            invalid && e('button', {
              type: 'button',
              className: 'soul-ov-fix',
              title: t('ov.fixTitle'),
              onClick: (ev) => {
                ev.stopPropagation()
                setRebindError(null)
                setRebinding(rebinding === id ? null : id)
              }
            }, t('ov.fix')),
            e('span', { className: 'soul-ov-ws-count' },
              t('ov.sessionsCount', { count: w.sessionCount })),
            e('span', { className: 'soul-ov-ws-active' }, activeAgoText(w.lastActiveAt, t))
          ),
          // 就地改绑区：预设列表。与工作区人设页同一套交互（点一下就提交），
          // 但样式走总览自己的类名，避免两个页面的 CSS 互相牵连。
          rebinding === id && e('div', { className: 'soul-ov-picker' },
            e('span', { className: 'soul-ov-picker-label' }, t('ov.rebindPick')),
            personaChoices.length === 0
              ? e('span', { className: 'soul-ov-picker-empty' }, t('ov.rebindNoPresets'))
              : personaChoices.map((name) => e('button', {
                  type: 'button',
                  key: `pick-${name}`,
                  className: name === w.persona
                    ? 'soul-ov-picker-item soul-ov-picker-item-current'
                    : 'soul-ov-picker-item',
                  disabled: rebindBusy,
                  onClick: (ev) => { ev.stopPropagation(); void rebindWorkspace(id, name) }
                }, labelOf(name))),
            rebindError !== null && e('span', { className: 'soul-ov-picker-error' }, rebindError)),

          // 展开区：该工作区下的活动会话
          open && renderSessions(mine),
          // 有会话但一个都不在活动列表里：如实说明，不给一片空白
          open && mine.length === 0 && w.sessionCount > 0 && e('div', {
            className: 'soul-ov-sessions'
          }, e('div', { className: 'soul-ov-empty' }, t('ov.noteActivity')))
        )
      }

      const renderCurrent = () => {
        const name = view && typeof view.globalPersona === 'string' ? view.globalPersona : null
        const meta = name && state.personas && state.personas[name]
          ? personaRowMetaOf(state.personas[name], t)
          : ''
        return e('div', { className: 'soul-ov-card' },
          e('div', { className: 'soul-ov-card-head' },
            e('h3', {}, t('ov.current')),
            name && e('span', { className: 'soul-ov-count' }, t('ov.global')),
            // 切换全局人设：预设库就在手边，不必去设置页走四步。
            // 用 label 包一层原生 button 语义（键盘可达），文案随展开状态变化。
            e('button', {
              type: 'button',
              className: 'soul-ov-switch',
              title: t('ov.switchTitle'),
              'aria-expanded': switchingGlobal ? 'true' : 'false',
              onClick: () => {
                setSwitchError(null)
                setSwitchingGlobal((v) => !v)
              }
            }, switchingGlobal ? t('ov.switchClose') : t('ov.switch')),
            switchingGlobal && personaChoices.length === 0 &&
              e('span', { className: 'soul-ov-picker-empty' }, t('ov.rebindNoPresets'))
          ),
          // 展开的预设列表（与工作区改绑同一套胶囊样式）
          switchingGlobal && personaChoices.length > 0 && e('div', { className: 'soul-ov-picker' },
            e('span', { className: 'soul-ov-picker-label' }, t('ov.switchPick')),
            personaChoices.map((choice) => e('button', {
              type: 'button',
              key: `switch-${choice}`,
              className: choice === name
                ? 'soul-ov-picker-item soul-ov-picker-item-current'
                : 'soul-ov-picker-item',
              disabled: switchBusy,
              onClick: () => { void switchGlobalPersona(choice) }
            }, labelOf(choice))),
            switchError !== null &&
              e('span', { className: 'soul-ov-picker-error' }, switchError)),
          e('div', { className: 'soul-ov-current' },
            e('div', { className: 'soul-ov-art' },
              e(PersonaArt, {
                name: name === null ? '' : name,
                fallback: soulMaskIcon(28)
              })),
            e('div', { className: 'soul-ov-cur-body' },
              e('div', { className: 'soul-ov-cur-name' },
                name === null ? t('ov.customName') : name,
                name === null && e('span', { className: 'soul-ov-scope' }, t('ov.global'))),
              meta !== '' && e('div', { className: 'soul-ov-traits' }, meta))
          )
        )
      }

      const renderPresets = () => {
        const lib = (view && view.personas) || { builtin: [], custom: [] }
        const custom = Array.isArray(lib.custom) ? lib.custom : []
        const builtin = Array.isArray(lib.builtin) ? lib.builtin : []
        return e('div', { className: 'soul-ov-card' },
          // 这里**不放跳转按钮**：宿主的设置弹窗没有公开的打开方式
          // （客户端 18 个服务里没有设置导航，pluginNavigation 只能开插件页），
          // 画一个点不动的按钮比不画更糟。改成一行指引，用户自己两下就能到。
          e('div', { className: 'soul-ov-card-head' },
            e('h3', {}, t('ov.presets')),
            e('span', { className: 'soul-ov-count' }, String(custom.length + builtin.length))
          ),
          e('div', { className: 'soul-ov-hint' }, t('ov.presetsHint')),
          custom.length > 0 && e('div', { className: 'soul-ov-lib' },
            e('div', { className: 'soul-ov-lib-title' },
              t('ov.customGroup', { count: custom.length })),
            e('div', { className: 'soul-ov-lib-names' },
              custom.map((n) => e('span', { className: 'soul-ov-lib-name', key: `c-${n}` }, n)))),
          builtin.length > 0 && e('div', { className: 'soul-ov-lib' },
            e('div', { className: 'soul-ov-lib-title' },
              t('ov.builtinGroup', { count: builtin.length })),
            e('div', { className: 'soul-ov-lib-names' },
              builtin.map((n) => e('span', {
                className: 'soul-ov-lib-name soul-ov-lib-name-builtin', key: `b-${n}`
              }, n))))
        )
      }

      // —— 骨架 ——

      /**
       * 会话覆盖维护区块。
       *
       * 为什么放在总览面板：这个面板本来就是「人设分布在哪些工作区/会话」的全景图，
       * 而回收的依据正是「会话还在不在」—— 放在这里，用户看到某工作区会话数为 0
       * 时就近能处理它留下的覆盖，不必记住 /soul sessions 这个命令。
       *
       * 三条安全约束（与详情页一致，缺一不可）：
       *   ① 默认不扫描，点「检查」才跑；
       *   ② 扫描不完整（拿不到宿主会话清单）时**不给清理入口** —— 状态机那时对一切
       *      返回 keep，「没看到」不等于「已删除」；
       *   ③ 删除要两步：先预览，按钮变成「确认清理 N 项？」后才真删。
       */
      const renderMaintenance = () => {
        const gcBody = (() => {
          if (gcError !== null && gcPlan === null) {
            return e('p', { className: 'soul-ov-gc-note soul-ov-gc-error', role: 'alert' },
              t('sessions.scanFailed', { reason: gcError }))
          }
          if (gcPlan === null) {
            return e('p', { className: 'soul-ov-gc-note' }, t('sessions.previewHint'))
          }
          return e(Fragment, null,
            e('p', { className: 'soul-ov-gc-note' },
              complete
                ? t('sessions.summary', {
                  total: String(gcPlan.total || 0),
                  markable: String((gcPlan.markable || []).length),
                  collectable: String(collectable),
                  quarantine: String((gcPlan.quarantine || []).length)
                })
                : t('sessions.scanIncomplete')),
            // 可回收清单：删之前先让用户看见具体是哪些
            collectable > 0 && e('div', { className: 'soul-ov-gc-list' },
              ...gcPlan.collectable.slice(0, 10).map((item) => e('code', {
                key: item.sessionId || item.file,
                className: 'soul-ov-gc-id'
              }, String(item.sessionId || item.file))),
              collectable > 10 && e('span', { className: 'soul-ov-gc-more' }, `+${collectable - 10}`)),
            complete && collectable === 0 && e('p', { className: 'soul-ov-gc-note' }, t('sessions.nothing'))
          )
        })()

        return e('div', { className: 'soul-ov-card soul-ov-gc' },
          e('div', { className: 'soul-ov-card-head' },
            e('h3', { className: 'soul-ov-gc-title' }, t('ov.gcTitle')),
            gcNotice !== null && e('span', { className: 'soul-ov-gc-notice', role: 'status' }, gcNotice)),
          e('p', { className: 'soul-ov-gc-hint' }, t('sessions.hint')),
          gcBody,
          e('div', { className: 'soul-ov-gc-actions' },
            e('button', {
              type: 'button',
              className: 'soul-ov-gc-btn',
              disabled: gcBusy,
              onClick: () => { void scanGc() }
            }, gcBusy ? t('sessions.scanning') : (gcPlan === null ? t('ov.gcCheck') : t('ov.gcRecheck'))),
            canApply && e('button', {
              type: 'button',
              className: 'soul-ov-gc-btn soul-ov-gc-armed',
              disabled: gcBusy,
              onClick: () => { void applyGc() }
            }, t('sessions.collectArmed', { count: String(collectable) })))
        )
      }

      const body = () => {
        if (error !== null) {
          return e('div', { className: 'soul-ov' },
            e('div', { className: 'soul-ov-card' },
              e('p', { className: 'soul-error-notice', role: 'alert' },
                t('ov.loadFailed', { reason: error }))))
        }
        if (view === null) {
          // 首屏用**骨架**而不是「加载中」三个字。
          //
          // 数据其实只差 100ms 左右（阶段 1 走本地注册表 + 缓存），但
          // 「加载中」这种文案一闪而过会让人注意到延迟；骨架保持相同的
          // 版面结构，视觉上是「正在成形」而不是「卡住了」。
          return e('div', { className: 'soul-ov', 'aria-busy': 'true' },
            e('div', { className: 'soul-ov-head' },
              e('span', { className: 'soul-ov-title-icon soul-ov-skeleton', 'aria-hidden': 'true' }),
              e('span', { className: 'soul-ov-skeleton soul-ov-skeleton-title' })),
            e('div', { className: 'soul-ov-card' },
              e('div', { className: 'soul-ov-skeleton soul-ov-skeleton-line' }),
              e('div', { className: 'soul-ov-skeleton soul-ov-skeleton-line soul-ov-skeleton-short' })),
            e('div', { className: 'soul-ov-card' },
              e('div', { className: 'soul-ov-skeleton soul-ov-skeleton-line' }),
              e('div', { className: 'soul-ov-skeleton soul-ov-skeleton-line' }),
              e('div', { className: 'soul-ov-skeleton soul-ov-skeleton-line soul-ov-skeleton-short' })),
            // 读屏用户需要知道这是「正在加载」而不是空白
            e('span', { className: 'soul-ov-visually-hidden' }, t('ov.loading')))
        }

        // 跳转失败提示：不静默。放在最前面，紧邻用户刚点的会话行。
        const openErrorNotice = openError !== null && e('div', { className: 'soul-ov-open-error', role: 'alert' },
          e('span', {}, openError),
          e('button', {
            type: 'button',
            className: 'soul-ov-open-error-close',
            'aria-label': t('ov.openErrorDismiss'),
            onClick: () => setOpenError(null)
          }, '×'))

        const invalidCount = workspaces.filter((w) => w.invalidPersona === true).length
        // 哪几层过滤真的生效了：false = 那一步缺服务/缺文件，数字可能偏大
        const filters = (view && view.filtersApplied) || {}
        const activityOk = view.activityScanned !== false

        return e('div', { className: 'soul-ov' },
          e('div', { className: 'soul-ov-head' },
            e('span', { className: 'soul-ov-title-icon', 'aria-hidden': 'true' },
              e('svg', {
                viewBox: '0 0 16 16', width: 18, height: 18, fill: 'none',
                stroke: 'currentColor', strokeWidth: 1.4,
                strokeLinecap: 'round', strokeLinejoin: 'round'
              }, SOUL_MASK_PATHS.map((d, i) => e('path', { key: i, d })))),
            e('h2', { className: 'soul-ov-title' }, t('ov.title'))),

          openErrorNotice,
          renderCurrent(),

          e('div', { className: 'soul-ov-card' },
            e('div', { className: 'soul-ov-card-head' },
              e('h3', {}, t('ov.workspaces')),
              e('span', { className: 'soul-ov-count' },
                t('ov.wsCount', { count: workspaces.length })),
              e('span', { className: 'soul-ov-spacer' }),
              canJump && e(ui.Button, {
                variant: 'outline',
                size: 'sm',
                onClick: openPluginPage
              }, t('ov.openDetail'))
            ),
            workspaces.length === 0
              ? e('p', { className: 'soul-ov-empty' }, t('ov.emptyWorkspaces'))
              : e('div', { className: 'soul-ov-tree' }, sortedWorkspaces.map(renderWorkspace)),
            // 未归属工作区的活动会话：单独列出，不静默丢
            sessionsByWorkspace.orphan.length > 0 && e('div', { className: 'soul-ov-tree' },
              e('div', { className: 'soul-ov-lib-title' }, t('ov.unassigned')),
              renderSessions(sessionsByWorkspace.orphan)),
            e('div', { className: 'soul-ov-note' },
              // 口径先写清楚：与会话数对不上时，用户第一反应是「是不是算错了」，
              // 所以直说「只列侧栏可见的会话」，再补降级原因。
              t('ov.countMatchesSidebar'),
              ' ',
              activityOk ? t('ov.noteActivityHint') : t('ov.noteActivityUnknown'),
              invalidCount > 0 ? ` ${t('ov.noteInvalid')}` : ''),
            (filters.archived === false || filters.children === false) && e('div', {
              className: 'soul-ov-note'
            },
              filters.archived === false ? t('ov.filterArchivedMissing') : '',
              filters.archived === false && filters.children === false ? ' ' : '',
              filters.children === false ? t('ov.filterChildrenMissing') : '')
          ),

          renderPresets(),
          // 维护区放最后：它是运维动作，不该出现在「当前生效」之前抢注意力
          renderMaintenance()
        )
      }

      // 三种状态（错误 / 骨架 / 正常）统一包进滚动区：
      // 长内容只可能出现在「正常」态，但包一层比按状态分支更不容易漏。
      return e('div', { className: 'soul-ov-scroll', ref: scrollRef }, body())
    }

    function SoulPanelIcon(props) {
      // 宿主要求方块尺寸与选中态；未传时给默认（14px）
      const size = typeof props.size === 'number' ? props.size : 14
      return e('span', {
        className: 'soul-panel-icon',
        style: { width: size, height: size },
        'aria-hidden': true
      },
        // 面具（与 header 标签同一副「喜剧+悲剧」），stroke: currentColor
        soulMask({ width: '100%', height: '100%' })
      )
    }

    // -------------------------------------------------------------------------
    // 侧栏会话行 hover 面具按钮（0.9.0-ab）
    // -------------------------------------------------------------------------
    //
    // 槽位：sidebar.workspaces.session.row.action —— kind:'list' / scope:'root'，
    // 宿主文档："The hover buttons at the end of one Session row, in ascending
    // order, after the '...' menu trigger." ui-workspace 自己注册了
    // archive(100) / pin(200)，我们 order:300 排在后面。
    //
    // owner props（宿主 SessionRowOwnerProps）：{ sessionId, displayTitle } ——
    // 能知道这一行是哪个会话，配合 store.bindingsSessions（含每会话的
    // persona / binding）即可显示该会话当前生效的人设。
    //
    // 展示形态：面具图标按钮，hover 出 tooltip「人设：X（来源）」。
    // 只读 —— 点击不做任何事（按钮本身禁用），它只是把"这个会话现在是谁"
    // 显式摆到侧栏，不用先点开会话再看。
    // 侧栏徽标的数据去重句柄（模块级）：侧栏一次会挂很多行，每行各自触发一次
    // 拉取会打出一串重复请求。同一时刻只允许一个在飞。
    let sidebarBindingsRequest = null

    /**
     * 会话行相关的共享取数（行尾徽标 + 宿主 hover 信息卡两个槽位共用）。
     *
     * 返回该行的会话 id 与生效人设；数据没拉过时顺手补拉一次。
     * 抽成一处是因为两个槽位读的是同一份数据、同一套降级规则 ——
     * 各写一份迟早出现「徽标有、hover 卡没有」这类分叉。
     */
    function useSessionRowPersona(props) {
      const { useSoulController, controller } = props
      const state = useSoulController((s) => s)
      // Отображаемое имя для badge/hover: ru-имя встроенного пресета при ru-UI, иначе ключ.
      const uiLocale = useUiLocale()
      const enabled = state.enabled === true

      // sessionId 的两种注入形态都接住：
      // ① 宿主把 owner props（SessionRowOwnerProps）并入组件 props —— 文档行为；
      // ② 若某个宿主版本改把它交给 inject，则由 inject 透传（见注册处）。
      const sessionId = typeof props.sessionId === 'string' && props.sessionId !== ''
        ? props.sessionId
        : null

      // 侧栏可能先于插件详情页挂载：那时 store.bindings 还是 null（从没拉过），
      // bindingsSessions 恒为空 ⇒ 两个槽位都渲染 null（用户实测「看不到」的成因）。
      // 这里补一次拉取：null 才拉，拉过（含「确实没有绑定」）就交给详情页那只。
      React.useEffect(() => {
        if (!enabled) return
        if (state.bindings !== null) return
        if (sidebarBindingsRequest) return
        if (!controller || typeof controller.loadBindings !== 'function') return
        sidebarBindingsRequest = Promise.resolve(controller.loadBindings())
          .catch(() => {})
          .finally(() => { sidebarBindingsRequest = null })
      }, [enabled, state.bindings])

      const row = sessionId === null
        ? null
        : (state.bindingsSessions || []).find((x) => x && x.id === sessionId)
      const persona = row && typeof row.persona === 'string' && row.persona !== ''
        ? row.persona
        : null
      // label — только для показа; persona (ключ) остаётся для логики и ссылок.
      const label = persona ? personaLabelOf(persona, state.personas ? state.personas[persona] : null, uiLocale, state.builtinI18n) : null
      return { enabled, sessionId, persona, label }
    }

    function SoulSessionPersonaBadge(props) {
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const { enabled, persona, label: personaLabel } = useSessionRowPersona(props)
      // 个性化关闭 ⇒ 这个槽位什么都不放
      if (!enabled) return null

      // 无会话 / 人设未知 ⇒ 不渲染（不占 hover 位）
      if (!persona) return null

      // Подсказка показывает отображаемое имя (ru-имя встроенного пресета при ru-UI).
      const label = t('sidebar.personaTip', { name: personaLabel || persona })

      // 气泡用**宿主自己的 Tooltip**（0.9.0-ak），参数照抄宿主的行尾按钮
      // （PinSessionRowButton）：side bottom / align end / delayMs 500 / portal。
      // 之前用原生 title，浏览器画的是浅色系统气泡，和旁边「置顶/归档」的黑色
      // 气泡并排时两种样式 —— 用户实测指出不一致。
      //
      // 不用 title 还有第二个理由：人设也显示在宿主的 hover 信息卡里
      // （sidebar.session.row.hover），title 会让两个弹窗先后冒出来。
      const body = e('span', {
        className: 'soul-sidebar-persona-badge',
        // 只读标识：不做动作（点击仍会落在行上，避免误触打开会话）
        'aria-label': label
      },
        // 尺寸与邻居一致：宿主行尾图标是 14
        soulMask({ className: 'soul-sidebar-persona-badge-icon', width: 14, height: 14 })
      )
      // 降级：宿主若没有导出 Tooltip，就只渲染徽标（没有气泡，但绝不能整个塌掉）
      if (!ui || ui.Tooltip === undefined || ui.Tooltip === null) return body
      return e(ui.Tooltip, {
        label,
        side: 'bottom',
        align: 'end',
        delayMs: 500,
        portal: true
      }, body)
    }

    // -------------------------------------------------------------------------
    // 宿主 hover 信息卡里的「人设」一行（0.9.0-aj）
    // -------------------------------------------------------------------------
    //
    // 槽位：sidebar.session.row.hover —— kind:'list' / scope:'root'，宿主文档：
    // "Section of the Session row's hover card between its relative time and its
    // trailing status line. Mounted only while that card is open."
    // ui-workspace 自己的自动任务摘要（schedule-tasks）也在这里。
    //
    // 为什么放这里：宿主 hover 会话行会弹出信息卡（标题 / 运行状态 / 几分钟前）。
    // 人设属于同一类「这一行现在是什么状态」的信息，塞进宿主的卡里比另起一个
    // 自绘 tooltip 更一致 —— 用户只看到一张卡，而不是两张轮流冒出来。
    // 卡片只在打开时挂载 ⇒ 这里的取数是真正的按需，不占常驻开销。
    function SoulSessionPersonaHover(props) {
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const { enabled, persona, label: personaLabel } = useSessionRowPersona(props)
      if (!enabled || !persona) return null
      // 结构照抄宿主同槽位住户（ui-schedule 的 SessionScheduleHover）：
      // 一行 = 图标容器 + 说明 + 主体值，行高/字号/间距都与宿主卡片一致。
      return e('div', { className: 'soul-hover-persona' },
        e('span', { className: 'soul-hover-persona-icon', 'aria-hidden': true },
          soulMask({ width: 12, height: 12 })),
        e('span', { className: 'soul-hover-persona-label' }, t('sidebar.personaRow')),
        e('span', { className: 'soul-hover-persona-name', title: personaLabel || persona }, personaLabel || persona)
      )
    }

    // 输入框工具栏快捷开关：复用全局 soulController，和设置页保持同一份状态。
    function SoulQuickToggle(props) {
      const { useSoulController, controller } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((state) => state)
      // 保存失败的本地标记：失败时 store.error 会带上原因，但按钮本身此前毫无反馈
      // （enabled 没变 ⇒ 外观与文案都不变），用户视角是「点了没反应」。
      const [failed, setFailed] = React.useState(false)
      const [proposalBusy, setProposalBusy] = React.useState(false)
      const [proposalError, setProposalError] = React.useState(null)
      // 设置页关掉「显示快捷开关」时按钮不渲染；但有待确认提议时仍要给出入口，
      // 不能让「隐藏快捷开关」顺手把 Agent 的待确认改动也藏掉。
      //
      // ⚠️ 所有 hook 必须早于 early return：宿主让这个槽位常驻挂载，条件返回
      // 改变 hook 数量会触发 Rules of Hooks 违例（实测症状：关掉后重开再也不出现）。
      const proposal = state.proposal && typeof state.proposal === 'object' ? state.proposal : null
      if (state.showQuickToggle === false && !proposal) return null
      const enabled = state.enabled === true
      const busy = state.saving === true
      const failureText = failed ? (state.error || t('quick.toggleFailed')) : null

      const toggle = async () => {
        if (busy) return
        setFailed(false)
        const payload = await controller.saveConfig({ enabled: !enabled })
        // saveConfig 失败时返回 undefined；成功时返回载荷
        setFailed(!payload)
      }

      const decideProposal = async (allow) => {
        if (proposalBusy) return
        setProposalBusy(true)
        setProposalError(null)
        try {
          if (allow) await controller.confirmProposal()
          else await controller.rejectProposal()
        } catch (err) {
          setProposalError(err && err.message === '当前没有待确认的人设变更'
            ? t('proposal.gone')
            : (allow ? t('session.applyFailed', { reason: messageOf(err) }) : messageOf(err)))
          await controller.loadProposal()
        } finally {
          setProposalBusy(false)
        }
      }

      const proposalValue = (key, value) => {
        if (value === undefined || value === null || value === '') return t('history.valueEmpty')
        if (typeof value === 'boolean') return t(value ? 'accordion.on' : 'accordion.off')
        if (key === 'language') {
          const hit = LANGUAGE_OPTIONS.find((item) => item.value === value)
          return hit ? hit.label : String(value)
        }
        const toKey = HISTORY_ENUM_KEYS[key]
        if (toKey && HISTORY_ENUM_VALUES[key].includes(value)) return t(toKey(value))
        return String(value)
      }

      const proposalCard = proposal && e('div', {
        className: 'soul-proposal',
        role: 'status',
        'data-soul-proposal': 'true'
      },
        e('div', { className: 'soul-proposal-head' },
          e('span', null, t('proposal.title')),
          e('span', { className: 'soul-proposal-note' }, t('proposal.note'))
        ),
        e('div', { className: 'soul-proposal-rows' },
          Object.keys(proposal.patch || {}).map((key) => e('div', {
            key,
            className: 'soul-proposal-row'
          },
            e('span', { className: 'soul-proposal-field' },
              HISTORY_FIELD_LABELS[key] ? t(HISTORY_FIELD_LABELS[key]) : key),
            proposal.before && key in proposal.before && e('span', { className: 'soul-proposal-from' },
              proposalValue(key, proposal.before[key])),
            e('span', { className: 'soul-proposal-to' }, proposalValue(key, proposal.patch[key]))
          ))
        ),
        proposalError && e('div', { className: 'soul-proposal-error', role: 'alert' }, proposalError),
        e('div', { className: 'soul-proposal-actions' },
          e('button', {
            type: 'button',
            className: 'soul-history-action',
            disabled: proposalBusy,
            onClick: () => { void decideProposal(true) }
          }, t('proposal.allow')),
          e('button', {
            type: 'button',
            className: 'soul-history-action',
            disabled: proposalBusy,
            onClick: () => { void decideProposal(false) }
          }, t('proposal.reject'))
        )
      )

      return e(Fragment, null,
        proposalCard,
        state.showQuickToggle !== false && e('button', {
          type: 'button',
          className: failed ? 'soul-quick-toggle soul-quick-toggle-failed' : 'soul-quick-toggle',
          'data-enabled': enabled ? 'true' : 'false',
          'data-failed': failed ? 'true' : 'false',
          'aria-pressed': enabled,
          // 失败时把原因写进 aria-label / title：否则按钮外观不变，用户无从得知保存失败
          'aria-label': failureText || (enabled ? t('quick.disable') : t('quick.enable')),
          title: failureText || (enabled ? t('quick.disable') : t('quick.enable')),
          disabled: busy,
          onClick: toggle
        },
          e('span', { className: 'soul-quick-toggle-dot', 'aria-hidden': true }),
          enabled ? t('quick.statusEnabled') : t('quick.statusDisabled')
        )
      )
    }

    // -------------------------------------------------------------------------
    // 设置页「工作区绑定」分组（0.8.1）
    // -------------------------------------------------------------------------

    // 目录点选服务。由 apply() 里的 ctx.inject(['uiWorkspace'], ...) 动态写入 ——
    // **不能**把它加进静态 inject 数组（`const inject = ['slots','locale']`）：
    // uiWorkspace 缺失时整个插件都不会激活，设置页连同人设卡一起消失。
    // null = 这个连接拿不到该服务，界面直接走手输路径。
    let directoryPicker = null

    // 路径截中段显示：保留结尾（`…\dsh-plugin`）。用户靠结尾区分项目、靠开头区分盘符，
    // 两者都要时优先结尾 —— 同一盘下的项目前缀往往一样长。完整路径交给 title。
    function shortenPath(raw, max) {
      const text = typeof raw === 'string' ? raw : String(raw == null ? '' : raw)
      const limit = Number.isFinite(max) ? max : 44
      if (text.length <= limit) return text
      const tail = text.slice(text.length - (limit - 1))
      // 从第一个分隔符处切，避免留下半截目录名（`…-plugin` 比 `…\dsh-plugin` 难认）
      const cut = Math.max(tail.indexOf('\\'), tail.indexOf('/'))
      return '…' + (cut >= 0 ? tail.slice(cut) : tail)
    }

    // 「工作区绑定」主体。三块结构见 docs/DESIGN-persona-scope.md §7.3：
    //   ① 当前会话目录卡（我这个项目现在是谁）② 绑定列表（增删改查）③ 未绑定回落行。
    //
    // 与变更记录同款**懒加载**：本组件只在分组展开时才被渲染（手风琴 body 的
    // `open && ...`），所以挂载即等于「用户主动打开了它」，effect 里拉一次即可。
    // 刻意不进 2 秒轮询 —— 绑定是配置不是状态，轮询只会让「手机上改了、桌面上跳」。
    function SoulBindings(props) {
      const { useSoulController, controller, personaNames, onOpenPersonas } = props
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((state) => state)
      const {
        bindings, bindingsInvalid, bindingsDropped, bindingsWarning, bindingsError,
        bindingsMax, bindingsMaxPath, bindingsSessions, activePersona
      } = state

      // 下拉选项：内置优先的稳定顺序由 SoulSettings 算好传进来（同一份排序）。
      const names = Array.isArray(personaNames) ? personaNames : []
      const [draftDir, setDraftDir] = React.useState('')
      const [draftPersona, setDraftPersona] = React.useState('')
      const [pickerFailed, setPickerFailed] = React.useState(false)
      const [pendingUnbind, setPendingUnbind] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [errorNotice, setErrorNotice] = React.useState(null)

      React.useEffect(() => {
        if (!controller.canRefresh()) return
        void controller.loadBindings()
      }, [])

      // 解绑的二次确认 5 秒后自动复位（与删除预设同一套 armed 态，不用原生 confirm）
      React.useEffect(() => {
        if (pendingUnbind === null) return undefined
        const timer = setTimeout(() => setPendingUnbind(null), 5000)
        return () => clearTimeout(timer)
      }, [pendingUnbind])

      const showError = (text) => { setErrorNotice(text); setNotice(null) }
      const showNotice = (text) => { setNotice(text); setErrorNotice(null) }

      // 草稿人设默认取列表第一项 —— 下拉不能空着等用户点，那看着像坏了
      const effectiveDraftPersona = names.includes(draftPersona)
        ? draftPersona
        : (names.length > 0 ? names[0] : '')

      // 调起系统目录选择器。取消返回空串（什么都不做），失败抛错。
      //
      // 降级判据必须是「调用失败」而不是「预读后端种类」：宿主 UiWorkspaceService
      // 的 pickDirectory() 把底层错误（含 capability 字段）包装成了普通 Error，
      // 客户端读不到种类。见 docs/DESIGN-persona-scope.md §7.5。
      async function handlePick() {
        try {
          // 防御：服务可能在按钮渲染后被撤走（插件卸载 / scope 物化），此时按「不可用」处理
          if (!directoryPicker) throw new Error(t('bindings.pickerUnavailable'))
          const picked = await directoryPicker.pickDirectory()
          // null = 用户取消：不是错误，不该弹红字
          if (typeof picked === 'string' && picked !== '') setDraftDir(picked)
        } catch (err) {
          setPickerFailed(true)
          showError(messageOf(err))
        }
      }

      async function handleBind() {
        const dir = draftDir.trim()
        if (dir === '') {
          showError(t('bindings.needDir'))
          return
        }
        try {
          await controller.saveBinding(dir, effectiveDraftPersona)
          setDraftDir('')
          showNotice(t('bindings.bound', { dir: shortenPath(dir), name: effectiveDraftPersona }))
        } catch (err) {
          // 服务端的拒绝文案可以直接展示（它已经写清了是哪一类问题），不再包一层前缀
          showError(messageOf(err))
        }
      }

      async function handleRebind(dir, persona) {
        try {
          await controller.saveBinding(dir, persona)
          showNotice(t('bindings.bound', { dir: shortenPath(dir), name: persona }))
        } catch (err) {
          showError(messageOf(err))
        }
      }

      async function handleUnbind(dir) {
        if (pendingUnbind !== dir) {
          setPendingUnbind(dir)
          setErrorNotice(null)
          return
        }
        setPendingUnbind(null)
        try {
          const payload = await controller.removeBinding(dir)
          // removed 为假 = 这条绑定已经不在表里了（另一个窗口删的），不必谎报成功
          if (payload && payload.removed === false) showError(t('bindings.unbindMissing'))
          else showNotice(t('bindings.unbound', { dir: shortenPath(dir) }))
        } catch (err) {
          showError(messageOf(err))
        }
      }

      const table = bindings && typeof bindings === 'object' && !Array.isArray(bindings) ? bindings : {}
      const dirs = Object.keys(table)
      // 失效引用：服务端按当前预设库算好后标注，客户端只负责画出来（不自动删除 ——
      // 用户可能只是临时删了那个预设、打算改名回来）
      const invalidNames = new Map()
      for (const item of Array.isArray(bindingsInvalid) ? bindingsInvalid : []) {
        if (item && typeof item.dir === 'string') invalidNames.set(item.dir, String(item.persona))
      }
      // 层级排序：父目录排在子目录前，用 `└` 标出「这是上一条的子树」。
      // 同一个 `D:\项目A` 既绑了自身又绑了子目录时，先看父再看子才读得懂继承关系。
      const sortedDirs = dirs.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

      // 当前会话：优先挑有 cwd 的那个 —— 没有目录的会话任何绑定都不会命中，
      // 拿它当「当前」会让整张卡说的都不是用户眼前这个项目。
      const sessions = Array.isArray(bindingsSessions) ? bindingsSessions : []
      const withCwd = sessions.filter((s) => s && typeof s.cwd === 'string' && s.cwd !== '')
      const current = withCwd.length > 0 ? withCwd[0] : (sessions.length > 0 ? sessions[0] : null)
      const currentCwd = current && typeof current.cwd === 'string' && current.cwd !== '' ? current.cwd : null
      const moreCount = sessions.length - (current ? 1 : 0)
      const binding = current && current.binding ? current.binding : null
      const effectivePersona = current && current.persona ? String(current.persona) : ''
      // 「直接绑在本目录」与「继承自上级」的区别只体现在这里：没有它，用户在子目录里
      // 看到别的人设会以为是 bug。判别已在宿主做过（客户端拿原始串比较会被盘符大小写骗过）。
      const sourceText = !binding
        ? t('bindings.sourceGlobal')
        : (binding.inherited
            ? t('bindings.sourceInherited', { dir: shortenPath(binding.dir) })
            : shortenPath(binding.dir))

      return e('div', { className: 'soul-bindings' },
        // ① 当前会话目录卡 —— 先回答「我这个项目现在是谁」，再让用户改
        e('div', { className: 'soul-field' },
          e('div', { className: 'soul-field-label' }, t('bindings.currentTitle')),
          current === null
            ? e('div', { className: 'soul-status' }, t('bindings.noSession'))
            : (currentCwd === null
                ? e('div', { className: 'soul-status' }, t('bindings.noCwd'))
                : e('div', null,
                    e('div', { className: 'soul-bindings-current' },
                      e('code', {
                        className: 'soul-bindings-path',
                        title: currentCwd
                      }, shortenPath(currentCwd)),
                      e('div', { className: 'soul-bindings-meta' },
                        e('div', null, `${t('bindings.effective')}：${effectivePersona || t('quick.custom')}`),
                        e('div', null, `${t('bindings.source')}：${sourceText}`)
                      )
                    ),
                    moreCount > 0 && e('div', { className: 'soul-status' },
                      t('bindings.moreSessions', { count: String(moreCount) }))
                  ))
        ),

        // ② 新建 / 改绑入口。点选与手输填的是**同一个字段** —— 选择器只是把路径
        // 填进来，不是另一条独立的路径，所以两者不会给出不同的结果。
        e('div', { className: 'soul-field' },
          e('label', { htmlFor: 'soul-bindings-dir' }, t('bindings.manualLabel')),
          e('div', { className: 'soul-bindings-new' },
            e('input', {
              type: 'text',
              id: 'soul-bindings-dir',
              value: draftDir,
              placeholder: t('bindings.manualPlaceholder'),
              onChange: (ev) => setDraftDir(ev.target.value)
            }),
            // 失败过一次就不再给按钮：宿主的能力在启动时判定一次、之后不会变，
            // 留着它只会让用户反复点一个确定会失败的东西。
            // 服务**压根没注入**时同理（那些连接方式拿不到 uiWorkspace）：按钮不能出现，
            // 否则点下去只会在 handlePick 里对 null 取属性、抛一个用户看不懂的 TypeError。
            // 0.9.0-ah：改用宿主 ui.Button —— 原先自绘的 <button> 继承了宿主
            // 基础按钮样式（实心底 + 白字），我们又用 color:brand-primary 覆盖文字，
            // hover 时深底 + 深字 ⇒ 整个按钮全黑（用户反馈）。
            // 换成宿主组件后，底色 / 文字 / 悬停是一套，构造上必然与宿主一致。
            !pickerFailed && directoryPicker !== null && e(ui.Button, {
              variant: 'outline',
              onClick: () => { void handlePick() }
            }, t('bindings.choose'))
          ),
          pickerFailed && e('div', { className: 'soul-bindings-hint' }, t('bindings.pickerUnavailable')),
          e('div', { className: 'soul-bindings-new' },
            e('label', { htmlFor: 'soul-bindings-persona' }, t('bindings.persona')),
            e(SoulSelect, {
              id: 'soul-bindings-persona',
              value: effectiveDraftPersona,
              options: names.map((name) => ({ value: name, label: name })),
              onChange: (next) => setDraftPersona(next)
            }),
            // variant 用 outline，**不用 primary**：primary 是实心主色
            // （浅色主题下 ≈ 黑底），hover 再压一层就更黑 —— 用户实测「全黑」。
            // outline 是描边按钮，hover 底色由宿主的 button token 决定，
            // 与设置页那些次要按钮（重置 / 存为预设）同族。
            e(ui.Button, {
              variant: 'outline',
              disabled: names.length === 0,
              onClick: () => { void handleBind() }
            }, t('bindings.bindDir'))
          ),
          bindingsMaxPath && e('div', { className: 'soul-status' },
            t('bindings.maxPath', { max: String(bindingsMaxPath) }))
        ),

        // ③ 绑定列表
        e('div', { className: 'soul-field' },
          e('div', { className: 'soul-field-label' }, t('bindings.listTitle')),
          bindingsError
            ? e('div', { className: 'soul-error' }, t('bindings.loadFailed', { reason: bindingsError }))
            : (bindings === null
                ? e('div', { className: 'soul-status' }, t('bindings.loading'))
                : (sortedDirs.length === 0
                    ? e('div', { className: 'soul-status' }, t('bindings.empty'))
                    : e('div', null,
                        e('div', { className: 'soul-status' },
                          t('bindings.count', {
                            count: String(sortedDirs.length),
                            max: Number.isFinite(bindingsMax) ? String(bindingsMax) : '—'
                          })),
                        e('ul', { className: 'soul-bindings-rows' },
                          sortedDirs.map((dir, at) => {
                            // 与前面渲染过的某条构成父子关系时画 `└`，把「一条绑定 =
                            // 一棵子树」画出来 —— 否则用户看不出为什么两个目录会用同一个人设
                            const parent = sortedDirs.slice(0, at).find((prev) => (
                              dir.startsWith(prev + '\\') || dir.startsWith(prev + '/')
                            ))
                            const isCurrent = currentCwd !== null && (
                              currentCwd === dir ||
                              currentCwd.startsWith(dir + '\\') ||
                              currentCwd.startsWith(dir + '/')
                            )
                            const invalidName = invalidNames.get(dir)
                            const value = invalidName || String(table[dir])
                            const isInvalid = invalidName !== undefined
                            return e('li', {
                              key: dir,
                              className: 'soul-bindings-row',
                              'data-current': isCurrent ? 'true' : 'false'
                            },
                              parent && e('span', { className: 'soul-bindings-tree', 'aria-hidden': true }, '└'),
                              e('code', { className: 'soul-bindings-dir', title: dir }, shortenPath(dir)),
                              isCurrent && e('span', { className: 'soul-bindings-here' }, t('bindings.here')),
                              isInvalid && e('span', { className: 'soul-bindings-bad' },
                                t('bindings.invalid', { name: invalidName })),
                              // 失效引用也画在下拉里（作为唯一选项）：让用户看到「现在写的是谁」，
                              // 而不是看见一个空下拉、以为这条记录没有值
                              e(SoulSelect, {
                                className: 'soul-bindings-select',
                                value,
                                ariaLabel: t('bindings.persona'),
                                options: [...(isInvalid ? [{ value, label: invalidName }] : []), ...names.map((name) => ({ value: name, label: name }))],
                                onChange: (next) => { void handleRebind(dir, next) }
                              }),
                              e(ui.Button, {
                                // 待确认态靠文案已能区分（「确认解绑…」），
                                // 红色描边是增强：className 若不透传也不影响可用性。
                                className: pendingUnbind === dir ? 'soul-bindings-act-armed' : undefined,
                                onClick: () => { void handleUnbind(dir) }
                              }, pendingUnbind === dir ? t('bindings.unbindArmed') : t('bindings.unbind'))
                            )
                          })
                        )
                      ))
        ),

        // ④ 未绑定回落行：把隐式行为显式写成一条可改的规则
        e('div', { className: 'soul-bindings-fallback' },
          e('span', { className: 'soul-bindings-fallback-text' },
            `${t('bindings.fallback')} · ${activePersona || t('quick.custom')}`),
          e(ui.Button, {
            onClick: onOpenPersonas
          }, t('bindings.change'))
        ),

        // 「看到的不是全部」与「失败了」是两件事：前者是黄字警告，后者是红字
        Number.isFinite(bindingsDropped) && bindingsDropped > 0 && e('div', { className: 'soul-status' },
          t('bindings.dropped', { count: String(bindingsDropped) })),
        bindingsWarning && e('div', { className: 'soul-status soul-bindings-warning' },
          t('bindings.warning', { reason: bindingsWarning })),
        errorNotice && e('p', { className: 'soul-error-notice', role: 'alert' }, errorNotice),
        !errorNotice && notice && e('p', {
          className: 'soul-saved-notice',
          role: 'status',
          'aria-live': 'polite'
        }, notice)
      )
      )
    }

    function SoulSettings(props) {
      const { useSoulController, controller } = props
      // 渲染器按槽位 locale 命名空间注入 t（随语言切换更新）；缺失时回退中文
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const state = useSoulController((state) => state)
      const { enabled, nickname, occupation, bio, style, headingLists, emoji, tables, warmth, enthusiasm, replyLength, language, customInstructions, requireToolConfirmation, quoteAsContext, showOverviewInSidebar, showQuickToggle, subagentInheritPersona, subagentPersona, trailEnabled, runIndicatorEnabled, runIndicatorShape, trailColor, trailSpeed, trailWidth, historyMaxEntries, personas, activePersona, personasError, history, historyWarning, historyMax, historyError, approvalPolicy, saving, error, bindings, bindingsMax, bindingsWarning, bindingsError, bindingsInvalid, bindingsDropped, bindingsSessions } = state

      // t26: отображаемые имена/инструкции встроенных пресетов при ru-UI.
      // Объявлено в самом начале: сводки группы и тосты выше по коду уже используют
      // labelOf, и объявление ниже давало TDZ (Cannot access 'labelOf' before init).
      // Ключи остаются ключами (selectedPersona, React key, payload, URL картинки).
      const uiLocale = useUiLocale()
      const labelOf = (name) => personaLabelOf(name, personas ? personas[name] : null, uiLocale, state.builtinI18n)
      // Содержимое инструкций — по языку ответа (config.language), см. personaPromptEntryOf.
      const promptEntryOf = (name) => personaPromptEntryOf(name, personas ? personas[name] : null, language, state.builtinI18n)

      // —— 草稿字段（「关于你」/「特质」）的本地值 ——
      //
      // 只这两组保留草稿。原先 19 个字段都有本地副本、由底部一个按钮整份提交，
      // 后果不止是串味：开关类字段明明拨了就等于决定完了，却还要再点一次保存，
      // 而用户看到开关已经拨过去，以为生效了（IMMEDIATE 那 9 个字段因此改为直接读写 store）。
      const [localNickname, setLocalNickname] = React.useState(nickname || '')
      const [localOccupation, setLocalOccupation] = React.useState(occupation || '')
      const [localBio, setLocalBio] = React.useState(bio || '')
      const [localStyle, setLocalStyle] = React.useState(style)
      const [localHeadingLists, setLocalHeadingLists] = React.useState(headingLists)
      const [localEmoji, setLocalEmoji] = React.useState(emoji)
      const [localTables, setLocalTables] = React.useState(tables)
      const [localWarmth, setLocalWarmth] = React.useState(warmth)
      const [localEnthusiasm, setLocalEnthusiasm] = React.useState(enthusiasm)
      const [localReplyLength, setLocalReplyLength] = React.useState(replyLength)
      const [localInstructions, setLocalInstructions] = React.useState(customInstructions)
      // trailColor 是 IMMEDIATE 里唯一保留本地值的字段：十六进制框要允许非法中间态
      // （打字过程中必然出现 `#679`），合法值防抖后再提交 —— 见下方防抖 effect。
      const [localTrailColor, setLocalTrailColor] = React.useState(trailColor || TRAIL_COLOR_FALLBACK)
      // 光轨外观默认收起：它服务两个位置，摊开时是一整块（色板 + 两个下拉），
      // 比上面的开关行重得多。收起成一行后，当前值仍能从摘要读到。
      const [trailAppearanceOpen, setTrailAppearanceOpen] = React.useState(false)
      // 变更记录保留条数**不再是设置页的表单字段**（0.8.1 迁到插件详情页的变更记录
      // 区块，就地改、立刻落盘）。因此它不进 localMap / savedMap / dirty ——
      // 否则「在详情页改了容量」会让设置页的保存按钮莫名亮起，且点保存会把那份
      // 详情页刚改的值当成「用户在这里的编辑」再提交一次。
      const [personaName, setPersonaName] = React.useState('')
      // 「存为预设」弹层里选中的插画（data URL）。null = 不设置，沿用默认贴图。
      const [personaArt, setPersonaArt] = React.useState(null)
      // 换图后要重新取图：blob 缓存按 URL 存，URL 不变就永远是旧图。
      const [artVersion, setArtVersion] = React.useState(0)
      // 复制成功的反馈放在**按钮自己**上：弹层盖住了页面底部的 notice 行，
      // 走 notice 的话用户根本看不见。
      const [artPromptCopied, setArtPromptCopied] = React.useState(false)
      // 自动复制被拦时的兜底：把提示词原文摊出来，让用户自己 Ctrl+C。
      const [artPromptFull, setArtPromptFull] = React.useState(null)
      // 弹层里的插画错误。不能只走 showError：那个提示在页面底部，被弹层盖住。
      const [artError, setArtError] = React.useState(null)
      // 预设包导出/导入的就地状态：提示显示在按钮旁边，不走页面底部全局提示（折叠区里看不到）。
      const [transferPending, setTransferPending] = React.useState(false)
      const [transferNotice, setTransferNotice] = React.useState(null)
      const [transferError, setTransferError] = React.useState(null)
      const importFileRef = React.useRef(null)
      // 「存为预设」的命名弹层是否打开。
      //
      // 方案 A：把「保存当前为预设」从预设列表里**移出来**，做成「保存设置」旁的同级动作，
      // 点开才问名字。原因（用户反馈「比较迷茫」）：
      //   ① 它原先被塞在预设列表最下面，而用户此时的心理模型是「我在看别人的预设」，
      //      突然出现「保存当前」的输入框，说不清「当前」指什么；
      //   ② 真正被保存的是「关于你/特质」里的字段，那些字段在**别的分组**里，
      //      用户在预设区输入名字，不知道到底存了哪些值；
      //   ③ 「保存设置」与「保存当前为预设」两个保存并列，语义没区分；
      //      且名字要先想好才能点（disabled 依赖非空），交互顺序也别扭。
      const [showSavePersona, setShowSavePersona] = React.useState(false)
      // 「更新到预设」弹层（0.9.0-s）：null = 关闭；字符串 = 正在选择目标预设名。
      //
      // 为什么单独一个入口而不复用「存为预设」：后者是**新建**（要名字），
      // 前者是**覆盖已有**（选名字）。两个动作的用户意图不同，
      // 混在一个入口里会让人分不清「我到底建了新的还是改了旧的」。
      //
      // 底层能力已经就位：savePersona(name, draft) 会存草稿，
      // 且重复门禁会**排除同名条目**（即"覆盖同名"= 更新，天然允许）。
      const [showUpdatePersona, setShowUpdatePersona] = React.useState(false)
      // 「存为预设」弹层里的「保存后立即应用」复选框（0.9.0-t）。
      //
      // 解决的问题：保存预设后表单里仍是那套未保存的编辑 ⇒ 底部同时显示
      // 「已保存预设「X」」和「有未保存的更改」两条，读起来矛盾（用户实测反馈）。
      //
      // 勾选 = 保存后把这套**应用为当前配置**（dirty 消失，★ 跟着这个预设走）；
      // 不勾选 = 保存后把表单**回退到已保存配置**（例子里是自驱型协作者），
      //          即「我把这套存起来了，但现在不切过去」。
      // 默认不勾选：存预设与改当前配置是两件事，默认不该替用户静默改配置。
      const [applyAfterSave, setApplyAfterSave] = React.useState(false)
      // 「重置默认」的二次确认弹层。
      //
      // 这个动作原先是底部第四个按钮，**点一下就整份配置回默认**（昵称、介绍、
      // 自定义指令全没）—— 它比「删除预设」破坏性大得多，却有三个按钮并列摆在
      // 顺手的位置，而删除预设反而有 arm-再点一次的确认。破坏性更大的动作确认更轻，
      // 这个倒挂本身没有道理，只是历史顺序的结果。
      //
      // 用弹层而不是预设删除那种「原地变字」：重置是**不可撤销**的（预设删除错了
      // 还能从变更记录恢复，重置默认会一次改光十几个字段，撤销要逐条点），
      // 值得多一道看得见的门槛。
      const [showResetConfirm, setShowResetConfirm] = React.useState(false)
      // 待删除的预设名（null = 没有待确认的删除）。
      //
      // 替代原生 window.confirm：原生模态框在 webview 里可能把文档焦点留在异常状态
      // （表现为「页面看得见却点不动、打不了字」，最小化再恢复才好）。宿主自己的设置页
      // 也不用原生 confirm，这里改为**内联二次确认**：第一次点「删除」把按钮切换成
      // 「确认删除？」，再点一次才真删；点别处或超时则复位。
      const [pendingDelete, setPendingDelete] = React.useState(null)
      // 卡片堆叠轮播的当前索引（人设预设一次只展示一张，左右可滑动/翻页）。
      // 索引在预设数组变化后可能越界（删除、加载失败后重取），渲染时统一夹取，
      // 不在 effect 里回写 —— 回写会多一次渲染，且删除后「看过的那张」位置语义
      // 本就有歧义（见 personaIndex 的夹取逻辑）。
      const [personaIndex, setPersonaIndex] = React.useState(0)
      // 卡背（详情面）状态：存「哪一张卡被翻到了背面」。
      //
      // 设计要点（这是 E 方案最容易做错的地方）：
      //   **卡背不是轮播的第 N+1 张，而是当前卡的另一种「面」** —— 所以索引
      //   index/total/go()/自动定位全部不用改，翻页翻的是「卡」，翻面翻的是「面」。
      //   若把卡背也算一张，total 要变 2N、位置指示与圆点全要跟着改，得不偿失。
      //
      //   状态绑定在**人设名**而不是索引：删除/刷新后同名的卡仍是同一张，
      //   绑索引会在列表变短时翻错面。
      const [flippedName, setFlippedName] = React.useState(null)
      // —— 内联结果提示（对齐宿主模型设置页的全局形态）——
      //
      // 查证：宿主设置页（dsh-client-ui-settings-models）**从不使用 toast** ——
      // 成功是顶部一行绿字（.savedNotice，role=status），失败是内联红字
      // （.error，role=alert），两者同字号（12px/18px）、就地出现、不自动消失。
      // 因此这里对称地用两个状态承载：savedNotice（绿）/ errorNotice（红），
      // 均在「下一次操作开始」时被替换，编辑时清除绿字。
      const [savedNotice, setSavedNotice] = React.useState(null)
      const showSavedNotice = (text) => setSavedNotice(text)
      const [errorNotice, setErrorNotice] = React.useState(null)
      const showError = (text) => {
        // 失败要压过之前的成功提示（用户要知道最新一次操作的结果）
        setSavedNotice(null)
        setErrorNotice(text)
      }
      //
      // 查证：宿主保存成功的提示不是 toast，而是设置页顶部的一行绿字
      // （.savedNotice：state-success-primary 绿、12px/18px、role:status +
      // aria-live:polite），且**不会自动消失** —— 只在开始编辑/删除/新增时清除。
      // 这里保持同一生命周期：下一次 dirty（开始编辑）时清除，见下方 effect。
      const [showPrompt, setShowPrompt] = React.useState(false)
      const [promptText, setPromptText] = React.useState('')
      const [promptLoading, setPromptLoading] = React.useState(false)
      const [promptError, setPromptError] = React.useState(null)
      // 当前预览的是「未保存的编辑」编译结果（true）还是已生效的提示词（false）
      const [promptIsDraft, setPromptIsDraft] = React.useState(false)
      // 未通过校验、因而未计入预览的字段名（服务端返回 invalid）
      const [promptInvalid, setPromptInvalid] = React.useState([])
      const [openSection, setOpenSection] = React.useState(() => {
        try {
          return globalThis.localStorage?.getItem('dsh-soul:open-section') || 'about'
        } catch {
          return 'about'
        }
      })

      React.useEffect(() => {
        try {
          if (openSection) globalThis.localStorage?.setItem('dsh-soul:open-section', openSection)
          else globalThis.localStorage?.removeItem('dsh-soul:open-section')
        } catch {
          // localStorage 不可用时不影响设置页使用
        }
      }, [openSection])

      // 同步状态
      // 用 store 回填本地表单 —— 但**按字段**决定，而不是一刀切。
      //
      // 此前是「dirty || saving 就整体不回填」：点「使用」应用预设后，store 先变、
      // 本地表单还是旧值 ⇒ 那一次渲染 dirty 恒为 true ⇒ 回填被挡 ⇒ 表单停在旧值。
      // 之后「保存设置」亮起（用户没改任何东西也亮），一点保存就把**旧表单值**
      // 整体 POST 上去，把刚应用的预设覆盖回旧配置 —— 正是「使用后人设变回默认」。
      //
      // 现在的判据：记录「上次与 store 同步时的本地快照」。某字段的当前本地值
      // 仍等于快照 ⇒ 用户没动过它 ⇒ 安全回填新值；不等于 ⇒ 用户正在编辑 ⇒ 保留。
      // 既有保护（轮询不覆盖正在编辑的内容）逐字段保留，语义不变。
      //
      // saving 期间仍然整体跳过：保存流程自身会带着响应回填（见 saveConfig →
      // applyConfig → 本 effect），中途再插一次写入只会造成闪烁。
      // 回填范围 = 草稿字段 + trailColor（IMMEDIATE 里唯一有本地值的）。
      // 其余即时字段不在这里：它们直接读 store，写了就生效，没有「本地值等回填」这回事。
      const formKeys = [...FORM_FIELD_KEYS, 'trailColor']
      const localValues = { nickname: localNickname, occupation: localOccupation, bio: localBio, style: localStyle, headingLists: localHeadingLists, emoji: localEmoji, tables: localTables, warmth: localWarmth, enthusiasm: localEnthusiasm, replyLength: localReplyLength, customInstructions: localInstructions, trailColor: localTrailColor }
      const serverValues = { nickname: nickname || '', occupation: occupation || '', bio: bio || '', style, headingLists, emoji, tables, warmth, enthusiasm, replyLength, language: language || 'zh', customInstructions, trailColor: trailColor || TRAIL_COLOR_FALLBACK }
      const lastSyncRef = React.useRef(null)
      // 判断某字段是否被用户动过：与「上次同步的快照」比。没有快照（首帧）时
      // 一律视为未动过 —— 首帧本地值本来就来自 store，无从谈起「编辑过」。
      const userEdited = (key) => {
        const snap = lastSyncRef.current
        if (!snap) return false
        return !sameValue(localValues[key], snap[key])
      }
      React.useEffect(() => {
        if (saving) return
        const next = {}
        let changed = false
        for (const key of formKeys) {
          // 用户改过的字段一律保留；没动过的字段跟随 store
          const target = userEdited(key) ? localValues[key] : serverValues[key]
          next[key] = target
          if (!sameValue(target, localValues[key])) changed = true
        }
        lastSyncRef.current = next
        if (!changed) return
        setLocalNickname(next.nickname)
        setLocalOccupation(next.occupation)
        setLocalBio(next.bio)
        setLocalStyle(next.style)
        setLocalHeadingLists(next.headingLists)
        setLocalEmoji(next.emoji)
        setLocalTables(next.tables)
        setLocalWarmth(next.warmth)
        setLocalEnthusiasm(next.enthusiasm)
        setLocalReplyLength(next.replyLength)
        setLocalInstructions(next.customInstructions)
        setLocalTrailColor(next.trailColor)
        // 依赖与 serverValues 的来源一致；localValues/sameValue 每次渲染都是新的，
        // 但只在「某字段真要写」时才 setState，故不会形成死循环。
        // 依赖表必须覆盖 formKeys 的每一个 store 来源 —— 原先 `showQuickToggle` 在
        // formKeys 里却不在依赖里，它变了本组件永不回填（因为那时它是草稿字段）。
        // 现在它不进 formKeys，但这条约束要留给下一个加字段的人。
      }, [nickname, occupation, bio, style, headingLists, emoji, tables, warmth, enthusiasm, replyLength, language, customInstructions, trailColor])

      // toast 的消失交给宿主 Toast 组件自己（holdMs 后淡出并回调 onDone）。
      // 此前这里有个 2s 定时器 + 自绘 CSS 动画，两者时长必须手工对齐，
      // 且与全局提示条的 3s + 1s 淡出不一致 ⇒ 已删除。

      // dirty 检测：本地表单与已保存配置逐字段比较。
      //
      // 字符串一律先 trim 再比：服务端对每个字符串字段都会 trim（文本字段 trim、枚举值
      // trim、颜色 trim），所以「只改了首尾空格」落盘后与原值完全相同。此前按原始串
      // 比较会出现「用户敲了个空格 → 保存按钮亮了 → 保存成功却提示『配置无变化』」。
      // 不另造一份 TEXT_FIELDS 复刻表：那会多一处需要手工同步的常量。
      const sameValue = (a, b) => (typeof a === 'string' && typeof b === 'string'
        ? a.trim() === b.trim()
        : a === b)
      const savedMap = { enabled, nickname, occupation, bio, style, headingLists, emoji, tables, warmth, enthusiasm, replyLength, language, customInstructions }
      const localMap = { nickname: localNickname, occupation: localOccupation, bio: localBio, style: localStyle, headingLists: localHeadingLists, emoji: localEmoji, tables: localTables, warmth: localWarmth, enthusiasm: localEnthusiasm, replyLength: localReplyLength, customInstructions: localInstructions }
      // **分区 dirty**：哪一区还没存，就在哪一区的标题和按钮上各说各话。
      // 底部那个全局按钮删掉之后，只看一个全局 dirty 已经不够用了。
      const dirtyAbout = ABOUT_FIELD_KEYS.some((key) => !sameValue(savedMap[key], localMap[key]))
      const dirtyTraits = TRAIT_FIELD_KEYS.some((key) => !sameValue(savedMap[key], localMap[key]))
      const dirty = FORM_FIELD_KEYS.some((key) => !sameValue(savedMap[key], localMap[key]))

      // 宿主 savedNotice 语义：一旦用户开始新的编辑（dirty 变 true），
      // 上一条「已保存」就过时了 ⇒ 清除。（effect 必须放在 dirty 定义之后：
      // 依赖数组在渲染期求值，放前面会 TDZ —— 实测踩过。）
      React.useEffect(() => {
        if (dirty) setSavedNotice(null)
      }, [dirty])

      // 预览是否反映未保存的编辑：只看参与编译的字段（见 PROMPT_FIELD_KEYS）。
      // 这里逐字段比，而不是复用上面的 dirty —— 不影响提示词的字段会把预览标成草稿，
      // 反而误导。必须与 dirty 用**同一个** sameValue 判据：否则「只改了首尾空格」时
      // dirty 为假（保存按钮禁用）而 promptDirty 为真（预览标成草稿），两处自相矛盾。
      //
      // promptValues：参与编译的字段里，草稿字段取本地值、即时字段取 store。
      // `enabled` 现在是即时字段（拨一下就落盘），从 localMap 取会拿到 undefined，
      // 而它恰好是编译的第一判据 —— 预览会编出一份「未启用」的空提示词。
      const promptValues = {}
      for (const key of PROMPT_FIELD_KEYS) promptValues[key] = key in localMap ? localMap[key] : savedMap[key]
      const promptDirty = PROMPT_FIELD_KEYS.some((key) => !sameValue(savedMap[key], promptValues[key]))
      // 草稿指纹：仅在影响编译的字段真的变化时才重新预览
      const promptDraftKey = PROMPT_FIELD_KEYS.map((key) => String(promptValues[key])).join('\u0000')

      // 只把参与编译的字段发给预览端点：光轨等字段的校验失败不该出现在提示词预览里
      const promptDraft = () => {
        const out = {}
        for (const key of PROMPT_FIELD_KEYS) out[key] = promptValues[key]
        return out
      }

      // 有未保存编辑时预览草稿（＝保存后真正会生效的内容），否则预览已生效提示词
      const loadPrompt = async () => {
        const asDraft = promptDirty
        setPromptLoading(true)
        setPromptError(null)
        try {
          const payload = asDraft
            ? await controller.previewPrompt(promptDraft())
            : await controller.fetchPrompt()
          setPromptText(payload.prompt || '')
          setPromptInvalid(Array.isArray(payload.invalid) ? payload.invalid : [])
          setPromptIsDraft(asDraft)
        } catch (err) {
          setPromptError(messageOf(err))
        } finally {
          setPromptLoading(false)
        }
      }

      // 展开/收起只切状态；编译由下方 effect 统一驱动（唯一入口，避免重复请求）
      const togglePrompt = () => setShowPrompt((open) => !open)

      // 逻辑已下沉到 controller.loadPersonas（全局轮询与设置页共用一份实现）。
      const loadPersonas = () => controller.loadPersonas()

      // 定时轮询已**上移到 apply()**（全局一份，与设置页是否挂载无关）——
      // 这里只负责告诉它「现在别刷」：有未保存编辑或正在保存时暂停，
      // 否则远端刷新会把用户正在改的值拽回去。
      //
      // 用 effect 而不是渲染期直接赋值：赋值要放在提交后（且卸载时必须复位，
      // 否则关掉设置页会永久暂停轮询 —— 那正是这次要修的 bug 的镜像）。
      React.useEffect(() => {
        controller.paused = dirty || saving
        return () => { controller.paused = false }
      }, [controller, dirty, saving])

      // 进入设置页时立即对齐一次宿主状态（补齐 /soul 命令等外部写入路径），
      // 不必等下一个 2s 轮询周期。
      React.useEffect(() => {
        if (!controller.canRefresh()) return
        void controller.loadConfig()
        void controller.loadPersonas()
      }, [controller])

      // 提示词预览的编译入口（唯一）。
      // 展开时立即编译一次；此后只要影响编译的字段或脏状态变化，停止 400ms 再编译 —
      // 边改边看保存后真正会生效的内容。
      // promptSettled 用来区分「刚展开」与「展开后字段又变了」：否则展开这一动作自身
      // 会先立即编译一次、再被防抖重复编译一次。
      // 依赖里刻意不放 loadPrompt（组件体内每次渲染都会重建函数，放进去会无限循环）；
      // 两个依赖项任一变化都会让 effect 带着最新闭包重跑，闭包不会过期。
      const promptSettled = React.useRef(false)
      React.useEffect(() => {
        if (!showPrompt) {
          promptSettled.current = false
          return
        }
        if (!promptSettled.current) {
          promptSettled.current = true
          void loadPrompt()
          return
        }
        const timer = setTimeout(() => { void loadPrompt() }, 400)
        return () => clearTimeout(timer)
      }, [showPrompt, promptDraftKey, promptDirty])

      // 分区保存：载荷**只取本区字段**。
      //
      // 这条边界是这次改造的重点，不是排版细节：服务端按 `{...current, ...patch}` 合并，
      // 少发一个字段就是「不动它」。原先底部按钮整份提交 localMap，代价是哪一格里
      // 留着没打算提交的编辑，都会被另一格的保存顺带写下去。
      const saveSection = async (keys, savedKey) => {
        const payload = {}
        for (const key of keys) payload[key] = localMap[key]
        const result = await controller.saveConfig(payload)
        // saveConfig 失败时内部已记录 error 并返回 undefined：给出失败提示，而非误报「无变化」
        if (!result) {
          showError(t('toast.saveFailed'))
          return
        }
        // 成功提示走**内联绿字**（对齐宿主模型设置页的 savedNotice —— 见渲染处注释）：
        // 文案点名是哪一区存的 —— 只剩全局一行提示时，「已保存」回答不了「存了什么」。
        showSavedNotice(
          Array.isArray(result.changed) && result.changed.length > 0
            ? t(savedKey)
            : t('notice.noChanges')
        )
        // 预览刷新交由上方 effect 统一驱动（保存 / 重置 / 应用预设都会改变
        // promptDraftKey 或 promptDirty，effect 自会带上最新闭包重编译）
      }

      const handleSaveAbout = () => void saveSection(ABOUT_FIELD_KEYS, 'notice.savedAbout')
      const handleSaveTraits = () => void saveSection(TRAIT_FIELD_KEYS, 'notice.savedTraits')

      // 即时字段：控件 onChange 直接落盘，没有草稿、没有保存按钮。
      //
      // 刻意不做乐观更新：store 值在响应回来后才变，所以开关会有几十毫秒的滞后。
      // 换来的是「屏幕上看到的位置一定等于磁盘上的值」—— 乐观更新失败要回滚，
      // 而回滚在用户已经移开视线时，看起来像开关自己跳回去了。
      const saveImmediate = async (key, value) => {
        const result = await controller.saveConfig({ [key]: value })
        // 成功不占绿字（开关自己已经动了，那一行只是重复确认）；
        // 失败必须占 —— 那种情况下屏幕在说谎，而 dirty 永远不会亮（它不在草稿字段里）。
        if (!result) {
          showError(t('toast.saveFailed'))
          return
        }
        // 写成功但回显里没有这个字段：服务端进程还跑着旧代码（本地开发时最常见——
        // 浏览器刷新就换了新客户端，`dsh web` 进程不重启还是旧的），旧服务端不认识
        // 新字段会静默丢弃、200 返回旧配置，界面于是「点了没反应」。
        // 沉默是最坏的结果：用户会以为是插件坏了。
        if (result.config && !(key in result.config)) showError(t('toast.fieldIgnored'))
      }

      // trailColor 的防抖提交：取色器拖动与十六进制逐字符输入都会连发 onChange，
      // 每一次都落盘会把变更记录灌满 `trailColor` 条目（默认只留 200 条，
      // 真正的人设改动会被挤出去），而非法中间态（`#679`）还会让整单 400。
      //
      // 大小写不比对：服务端统一存大写，本地留着用户敲的小写，
      // 严格比较会让每次输入都多打一发「其实没变化」的写入。
      React.useEffect(() => {
        const text = String(localTrailColor || '').trim()
        if (!TRAIL_COLOR_PATTERN.test(text)) return
        if (text.toUpperCase() === String(trailColor || '').toUpperCase()) return
        const timer = setTimeout(() => { void saveImmediate('trailColor', text.toUpperCase()) }, 600)
        return () => clearTimeout(timer)
      }, [localTrailColor, trailColor])

      const handleReset = async () => {
        // resetConfig 失败时内部已记录 error 并返回 undefined。
        // 此前这里无条件报「已重置」——失败也显示成功，正好把「配置损坏时唯一的自救操作
        // 没成功」这件事藏了起来。
        const payload = await controller.resetConfig()
        if (!payload) {
          showError(t('toast.resetFailed'))
          return
        }
        showSavedNotice(payload.backupPath ? t('notice.resetRecovered') : t('notice.reset'))
        // 预览刷新交由下方 effect 统一驱动（保存 / 重置 / 应用预设都会改变
        // promptDraftKey 或 promptDirty，effect 自会带上最新闭包重编译）
      }

      // 把**草稿**回退到给定配置（不写盘）。存为预设 / 更新到预设两条路径共用。
      //
      // 为什么要清空 lastSyncRef **又**逐个 setState：清空只是让下一次回填 effect 认为
      // 「没人编辑过」从而整体跟随 store，但本帧的 dirty 仍会亮一下 —— 预览也会跟着标成
      // 草稿。用户不该看见这一闪。
      //
      // `from`（可选）：显式指定「对齐到哪些值」，取自 store 的**当下快照**。
      // 不传则用本帧闭包里的字段 —— 那就是「已保存配置」。而「勾选立即应用」那条路
      // 必须在 usePersona 之后传进来：那时本帧闭包还是**应用前的旧值**，照它设一遍
      // 等于把表单按回旧配置，于是 savedMap 已经是新值、localMap 还是旧值 ⇒ dirty
      // 从假跳到真。清提示那条 effect 判的是**跃迁**（deps `[dirty]`）⇒ 它当场把
      // 「已保存并应用」抹掉 ⇒ 用户看不到任何反馈（实测：这就是「勾选了没反应」）。
      // 也正因为判的是跃迁，同一个动作在卡片「使用」那里不会坏 —— 走那条路的用户
      // 通常已经带着未保存编辑，dirty 一直为真、没有跃迁（C114 钉住这个差别）。
      //
      // 即时字段不在这里：它们没有草稿，屏幕上的值一直等于 store，无所谓回退。
      // （原先这里列着 19 个 setter，两份副本还各自漂移过 —— 现在只有一处。）
      const revertDraftToSaved = (from = null) => {
        const src = from || { nickname, occupation, bio, style, headingLists, emoji, tables, warmth, enthusiasm, replyLength, language, customInstructions, trailColor }
        lastSyncRef.current = null
        setLocalNickname(src.nickname || '')
        setLocalOccupation(src.occupation || '')
        setLocalBio(src.bio || '')
        setLocalStyle(src.style)
        setLocalHeadingLists(src.headingLists || 'default')
        setLocalEmoji(src.emoji || 'default')
        setLocalTables(src.tables || 'default')
        setLocalWarmth(src.warmth || 'default')
        setLocalEnthusiasm(src.enthusiasm || 'default')
        setLocalReplyLength(src.replyLength || 'normal')
        setLocalInstructions(src.customInstructions || '')
        setLocalTrailColor(src.trailColor || TRAIL_COLOR_FALLBACK)
      }

      // 存为预设：把「关于你/特质」里的**当前设置**存成一个新预设。
      // 名字来自命名弹层；成功后关闭弹层并清空输入。
      //
      // ⚠️ 必须把**本地草稿**一起提交（0.9.0-r）：表单是「改完点保存才写回」的结构，
      // 用户改完风格与自定义指令、没点「保存设置」直接点「存为预设」时，若只传名字，
      // 服务端只能快照**已保存的旧配置** —— 存出来的预设还是上一个预设的内容
      // （用户实测确认的 bug）。
      //
      // 只传人设字段：预设不含「关于你」（昵称 / 职业 / 介绍），它们不属于预设。
      // 选图：只做「读成 data URL + 客户端预检」，真正的格式/大小校验在服务端
      // （客户端说的 MIME 不可信，服务端的 magic bytes 才是判据）。
      // 读成 data URL。返回 { dataUrl } 或 { errorText } —— 错误交给调用方决定挂在哪：
      // 弹层里挂在弹层内（页面底部的提示会被弹层盖住，用户什么都看不到），
      // 卡牌遮罩那边才用页面级提示。
      const readAsDataUrl = (file) => new Promise((resolve) => {
        try {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => resolve(null)
          reader.readAsDataURL(file)
        } catch {
          resolve(null)
        }
      })

      // 超大或格式不在白名单时，交给浏览器解码后重画一张：缩到长边 1024、转 WebP。
      // 用户拍张 4000px 的照片或从设计稿导出的 PNG 都能直接用，
      // 而不是被「超过 1.5 MB」挡回去 —— 那条提示对普通用户没有任何可操作性。
      const shrinkArtFile = async (file) => {
        if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null
        try {
          const bitmap = await createImageBitmap(file)
          const scale = Math.min(1, 1024 / Math.max(bitmap.width || 1, bitmap.height || 1))
          const width = Math.max(1, Math.round((bitmap.width || 1) * scale))
          const height = Math.max(1, Math.round((bitmap.height || 1) * scale))
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const ctx = canvas.getContext('2d')
          if (!ctx) return null
          // 转 JPEG 时透明区域会变黑，先铺白底；WebP 支持透明，这里铺了也无妨。
          ctx.fillStyle = 'rgba(255,255,255,1)'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(bitmap, 0, 0, width, height)
          const webp = canvas.toDataURL('image/webp', 0.86)
          if (/^data:image\/webp;base64,/.test(webp)) return webp
          const jpeg = canvas.toDataURL('image/jpeg', 0.9)
          return /^data:image\/jpeg;base64,/.test(jpeg) ? jpeg : null
        } catch {
          return null
        }
      }

      const readArtFile = async (file) => {
        if (!file) return null
        const overLimit = file.size > 1.5 * 1024 * 1024
        if (!overLimit) {
          const dataUrl = await readAsDataUrl(file)
          if (!dataUrl) return { errorText: t('personas.artReadFailed') }
          if (/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)) return { dataUrl }
        }
        // 超限，或扩展名/编码不在白名单（AVIF、HEIC 这类下载图很常见）。
        const shrunk = await shrinkArtFile(file)
        if (shrunk) return { dataUrl: shrunk }
        return { errorText: overLimit ? t('personas.artTooLarge') : t('personas.artUnsupported') }
      }

      const handlePickArt = async (ev) => {
        const file = ev && ev.target && ev.target.files ? ev.target.files[0] : null
        // 允许重复选同一个文件：不清空 value 的话第二次选同一张不会触发 change
        if (ev && ev.target) ev.target.value = ''
        const result = await readArtFile(file)
        if (!result) return
        if (result.errorText) {
          // 挂在弹层里 —— 页面底部的提示会被弹层盖住（这就是「点了没反应」的成因）
          setArtError(result.errorText)
          return
        }
        setArtError(null)
        setPersonaArt(result.dataUrl)
      }

      // 复制生图提示词。localhost 是安全上下文，navigator.clipboard 可用；
      // 拿不到就说明失败（而不是假装成功 —— 用户会去粘一段空白）。
      // 复制文本。两层：
      //   ① navigator.clipboard —— 首选，但要求安全上下文（https / localhost）且没被
      //      权限策略拦；用局域网 IP 访问 DSH web 时它直接不存在。
      //   ② document.execCommand('copy') + 临时 textarea —— 老 API，不要求安全上下文，
      //      只在用户手势内有效（我们的调用链是同步的）。
      // 都不行就抛错，由调用方把文本摊出来让用户自己复制 —— 只报「复制失败」最没用。
      const writeClipboard = async (text) => {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          try {
            await navigator.clipboard.writeText(text)
            return
          } catch {
            // 落到下面的兜底（权限被拒 / 文档未聚焦都会走到这里）
          }
        }
        if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
          throw new Error('clipboard unavailable')
        }
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-1000px'
        area.style.opacity = '0'
        document.body.appendChild(area)
        let ok = false
        try {
          area.select()
          ok = document.execCommand('copy') === true
        } catch {
          ok = false
        } finally {
          document.body.removeChild(area)
        }
        if (!ok) throw new Error('copy failed')
      }

      const copyArtPrompt = async () => {
        const text = buildArtPromptText({
          name: personaName.trim(),
          style: localMap.style,
          instructions: localMap.customInstructions
        })
        try {
          await writeClipboard(text)
          setArtPromptCopied(true)
          setTimeout(() => setArtPromptCopied(false), 1800)
        } catch {
          setArtPromptFull(text)
        }
      }

      // 卡牌遮罩上的那个入口：用**这个预设自己**的风格与指令，而不是表单草稿。
      // 这里没有弹层挡着，用页面底部的 notice 就够。
      const copyArtPromptFor = async (name) => {
        const entry = personas ? personas[name] : null
        const text = buildArtPromptText({
          name,
          style: entry && entry.style,
          instructions: entry && entry.customInstructions
        })
        try {
          await writeClipboard(text)
          setNotice(t('personas.artPromptCopied'))
        } catch {
          setArtPromptFull(text)
        }
      }

      // 给**已保存**的自建预设换图：动态建一个 file input，选完即弃。
      // 不用常驻的隐藏 input —— 卡背是按卡渲染的，常驻会重复 id。
      const pickArtFor = (name) => {
        if (typeof document === 'undefined') return
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'image/png,image/jpeg,image/webp'
        input.onchange = async () => {
          const file = input.files && input.files[0]
          const result = await readArtFile(file)
          if (!result) return
          if (result.errorText) { showError(result.errorText); return }
          const dataUrl = result.dataUrl
          try {
            await controller.uploadPersonaArt(name, dataUrl)
            setArtVersion((prev) => prev + 1)
            setNotice(t('personas.artUpdated'))
          } catch {
            showError(t('personas.artUploadFailed'))
          }
        }
        input.click()
      }

      // 移除已上传的图，回到内置插画 / 默认贴图。
      const clearArtFor = async (name) => {
        try {
          await controller.removePersonaArt(name)
          setArtVersion((prev) => prev + 1)
          setNotice(t('personas.artCleared'))
        } catch {
          showError(t('personas.artUploadFailed'))
        }
      }

      const handleExportPersonas = async () => {
        if (transferPending) return
        setTransferPending(true)
        setTransferError(null)
        setTransferNotice(null)
        try {
          const pack = await controller.exportPersonaPack()
          const count = Object.keys(pack.personas).length
          const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          try {
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `dsh-soul-presets-${new Date().toISOString().slice(0, 10)}.json`
            if (document.body && typeof document.body.appendChild === 'function') document.body.appendChild(anchor)
            if (typeof anchor.click === 'function') anchor.click()
            if (typeof anchor.remove === 'function') anchor.remove()
          } finally {
            URL.revokeObjectURL(url)
          }
          setTransferNotice(t('transfer.exported', { count: String(count) }))
        } catch (err) {
          setTransferError(t('transfer.failed', { reason: messageOf(err) }))
        } finally {
          setTransferPending(false)
        }
      }

      const handleImportPersonaFile = async (ev) => {
        const input = ev && ev.target
        const file = input && input.files ? input.files[0] : null
        // 先清空 input 值：连续选同一个文件时浏览器也会再次触发 change。
        if (input) input.value = ''
        if (!file || transferPending) return
        setTransferPending(true)
        setTransferError(null)
        setTransferNotice(null)
        try {
          const pack = JSON.parse(await file.text())
          const payload = await controller.importPersonaPack(pack)
          const added = Array.isArray(payload.added) ? payload.added.length : 0
          const skipped =
            (Array.isArray(payload.conflicts) ? payload.conflicts.length : 0) +
            (Array.isArray(payload.unchanged) ? payload.unchanged.length : 0)
          setTransferNotice(t('transfer.imported', { added: String(added), skipped: String(skipped) }))
          // 同步刷一下变更记录缓存：详情页若已挂载，能立刻看到这次 import 事件。
          if (typeof controller.loadHistory === 'function') {
            try { await controller.loadHistory() } catch {}
          }
        } catch (err) {
          setTransferError(t('transfer.failed', { reason: messageOf(err) }))
        } finally {
          setTransferPending(false)
        }
      }

      const handleSavePersona = async () => {
        const name = personaName.trim()
        if (!name) return
        try {
          const draft = {}
          for (const key of SESSION_OVERRIDE_KEYS) {
            // SESSION_OVERRIDE_KEYS 与 PERSONA_FIELDS 同集合（都含 language 与
            // customInstructions，都不含「关于你」）—— 直接复用，不另造一份清单。
            if (key in localMap) draft[key] = localMap[key]
          }
          await controller.savePersona(name, draft)

          // 预设已经存下了。插画失败**不回滚预设**（那是两件事），但要明说图没存上，
          // 否则用户以为存了、卡片却还是默认贴图。
          if (personaArt) {
            try {
              await controller.uploadPersonaArt(name, personaArt)
              setArtVersion((prev) => prev + 1)
            } catch {
              showError(t('personas.artUploadFailed'))
            }
          }

          // 保存之后必须消解「已保存预设 X」与「有未保存更改」并存的矛盾（0.9.0-t）：
          // 两条提示同时出现，读起来像"我到底存没存"。
          //
          // 勾选 ⇒ 把这套**应用为当前配置**（dirty 消失，★ 指向新预设）；
          // 不勾选 ⇒ 把表单**回退到已保存配置**（丢弃这次编辑的表单值）。
          if (applyAfterSave) {
            const used = await controller.usePersona(name)
            // store 已经被 applyConfig 换成这套预设的值 ⇒ 表单必须**当场**跟上。
            // 不能等回填 effect：那一帧 dirty 仍为真，会把紧接着弹出的
            // 「已保存并应用」清掉（见 revertDraftToSaved 的 `from` 注释）。
            revertDraftToSaved(controller.store.getSnapshot())
            await loadPersonas()
            // ⚠️ 与「使用」按钮同一条规矩：服务端回报了被丢弃的非法字段 ⇒ 只应用了
            // 一部分，不能说「已应用」。此前只有 handleUsePersona 检查 invalid，
            // 勾选立即应用这条路直接把 invalid 丢掉 ⇒ 用户以为整套生效了。
            const invalid = Array.isArray(used && used.invalid) ? used.invalid : []
            if (invalid.length > 0) {
              showError(t('toast.personaPartial', { fields: invalid.join(', ') }))
            } else {
              showSavedNotice(t('notice.personaSavedAndApplied', { name: labelOf(name) }))
            }
          } else {
            // 回退表单到已保存配置（见 revertDraftToSaved）。
            revertDraftToSaved()
            await loadPersonas()
            showSavedNotice(t('notice.personaSaved', { name: labelOf(name) }))
          }

          setPersonaName('')
          setApplyAfterSave(false)
          setShowSavePersona(false)
        } catch (err) {
          showError(messageOf(err))
        }
      }

      // 更新到已有预设：把**当前草稿**覆盖写进某个已有预设（0.9.0-s）。
      //
      // 与 handleSavePersona 的唯一差别是「名字已存在」—— 底层是同一个
      // controller.savePersona(name, draft)：重复门禁会排除同名条目，
      // 所以「覆盖自己」天然被允许，不需要额外的 force 参数。
      //
      // 成功后**不动活动配置**：这是「把当前这套存回某个预设」，
      // 不是「应用某个预设」。用户改的配置仍然是当前配置。
      const handleUpdatePersona = async (name) => {
        if (!name) return
        try {
          const draft = {}
          for (const key of SESSION_OVERRIDE_KEYS) {
            if (key in localMap) draft[key] = localMap[key]
          }
          await controller.savePersona(name, draft)

          // 表单回退到**当前配置**：更新的是某个预设，不是当前配置，
          // 所以那套编辑不该继续挂在表单上（否则「已更新预设」+「有未保存的更改」
          // 并存，仍然是矛盾提示）。
          revertDraftToSaved()

          setShowUpdatePersona(false)
          await loadPersonas()
          showSavedNotice(t('notice.personaUpdated', { name: labelOf(name) }))
        } catch (err) {
          showError(messageOf(err))
        }
      }

      const handleUsePersona = async (name) => {
        try {
          const payload = await controller.usePersona(name)
          await loadPersonas()
          // 服务端回报了被丢弃的非法字段 ⇒ 预设只被部分应用，必须说出来而不是报「已应用」
          const invalid = Array.isArray(payload && payload.invalid) ? payload.invalid : []
          if (invalid.length > 0) {
            showError(t('toast.personaPartial', { fields: invalid.join(', ') }))
          } else {
            // 成功提示走内联绿字（对齐宿主 savedNotice）；无变化也照报
            showSavedNotice(payload && payload.unchanged
              ? t('notice.personaUnchanged')
              : t('notice.personaUsed', { name: labelOf(name) }))
          }
          // 预览刷新交由下方 effect 统一驱动（保存 / 重置 / 应用预设都会改变
        // promptDraftKey 或 promptDirty，effect 自会带上最新闭包重编译）
        } catch (err) {
          showError(messageOf(err))
        }
      }

      // 删除预设：**内联二次确认**，不用原生 window.confirm。
      //
      // 为什么换掉：原生模态框在 webview 里可能把文档焦点留在异常状态 —— 症状正是用户
      // 报的「删除后页面看得见却点不动、下拉框与输入框都无法操作」，而最小化再恢复
      // （触发 focus/visibilitychange）就变好。宿主自己的设置页也不用原生 confirm。
      //
      // 交互：第一次点「删除」→ 该按钮变成「确认删除？」且进入待确认态；再点一次才真删。
      // 期间点别处 / 切换卡片 / 超时（见下方 effect）都会复位，避免误删。
      const handleDeletePersona = async (name) => {
        if (pendingDelete !== name) {
          setPendingDelete(name)
          return
        }
        setPendingDelete(null)
        try {
          await controller.deletePersona(name)
          await loadPersonas()
          showSavedNotice(t('notice.personaDeleted', { name: labelOf(name) }))
        } catch (err) {
          showError(messageOf(err))
        }
      }

      // 二次确认的超时复位：进入待确认态后 5 秒内没有再次点击就取消。
      // 没有这道兜底，「确认删除？」会一直挂着 —— 用户过一会儿回来随手一点就真删了。
      React.useEffect(() => {
        if (pendingDelete === null) return
        const timer = setTimeout(() => setPendingDelete(null), 5000)
        return () => clearTimeout(timer)
      }, [pendingDelete])

      // —— 卡背（详情面）用到的辅助 ——
      //
      // 0.9.0-d 起这三样提到**模块级**（personaDimLabelOf / personaFullTextOf /
      // PERSONA_DIM_KEYS 已在模块级）：会话「人设」tab 的右侧详情面板要显示与设置页
      // 卡背**逐字相同**的维度与全文，各写一份必然漂移。
      const personaDimLabel = (entry, dim) => personaDimLabelOf(entry, dim, t)
      const personaFullText = (entry) => personaFullTextOf(entry, t)

      const styleOptions = STYLE_VALUES.map((value) => ({ value, label: t(`style.${value}`) }))
      const headingListsOptions = TRAIT_VALUES.map((value) => ({ value, label: t(`trait.headingLists.${value}`) }))
      const emojiOptions = TRAIT_VALUES.map((value) => ({ value, label: t(`trait.emoji.${value}`) }))
      const tablesOptions = TRAIT_VALUES.map((value) => ({ value, label: t(`trait.tables.${value}`) }))
      const warmthOptions = TRAIT_VALUES.map((value) => ({ value, label: t(`trait.warmth.${value}`) }))
      const enthusiasmOptions = TRAIT_VALUES.map((value) => ({ value, label: t(`trait.enthusiasm.${value}`) }))
      const replyLengthOptions = REPLY_LENGTH_VALUES.map((value) => ({ value, label: t(`trait.replyLength.${value}`) }))
      // 内置预设排在前面（沿用宿主返回的定义顺序，便于发现），用户预设紧随其后。
      // Array.prototype.sort 自 ES2019 起保证稳定，同类项因此维持原有插入顺序。
      const personaNames = personas
        ? Object.keys(personas).sort((a, b) => {
          const aBuiltin = personas[a] && personas[a].builtin ? 0 : 1
          const bBuiltin = personas[b] && personas[b].builtin ? 0 : 1
          return aBuiltin - bBuiltin
        })
        : null

      // 可被「更新到预设」覆盖的预设 = **自建**的那些（0.9.0-s）。
      // 内置预设不可改：五条写路径都拒绝内置名，列出来只会让用户点了吃一个 400。
      const editablePersonaNames = (personaNames || []).filter(
        (name) => !(personas && personas[name] && personas[name].builtin)
      )

      // 展开「人设预设」分组时，轮播自动定位到**当前生效**的那张，而不是永远停在第 1 张。
      //
      // 为什么需要：卡片一次只展示一张，若固定从第 1 张开始，用户点开分组后要翻好几下
      // 才能看到自己正在用的是哪个（内置项排在前面，自建/生效项往往在后面）。
      //
      // 三个边界都要处理：
      //   ① **只在「展开」这一刻定位**，不在展开期间持续定位 —— 否则 2s 轮询刷新 personas
      //      会把用户手动翻到的位置拽回去。用 ref 记住「本次展开已定位过」。
      //   ② **折叠时重置标记** —— 下次展开要重新定位（这正是需求本身）。
      //   ③ **数据未就绪时不下手** —— personas 还在加载（null）时定位会误判成第 0 张，
      //      等数据到了、effect 依赖变化会自然补上（标记此时仍为 false）。
      const autoPositionedRef = React.useRef(false)
      React.useEffect(() => {
        if (openSection !== 'personas') {
          // 折叠状态：清掉标记，让下次展开能重新定位。
          //
          // 刻意**不在这里**清翻面态：折叠期间 body 不渲染，翻面态在 UI 上不可观测，
          // 清与不清行为等价（判断力验证证实：删掉它所有用例仍通过）。可观测的点是
          // 「重新展开」那一刻，由下方 autoPositionedRef 分支的 setFlippedName(null)
          // 承担 —— 职责归属唯一，避免两处重复同一件事、日后改动只更新一处。
          autoPositionedRef.current = false
          return
        }
        if (autoPositionedRef.current) return
        if (!personaNames || personaNames.length === 0) return
        // 当前无生效人设（或名字对不上任何一项）时退回第 0 张 —— 总要给个确定的落点
        const at = activePersona ? personaNames.indexOf(activePersona) : -1
        // 自动定位同样是一次「换一张看」：清掉翻面态，避免定位到的那张
        // 恰好是上次翻过面的卡而以背面出现
        setFlippedName(null)
        setPersonaIndex(at >= 0 ? at : 0)
        autoPositionedRef.current = true
      }, [openSection, personaNames, activePersona])
      // 折叠态也要说清「这区有没存的改动」：保存按钮在 body 里，折叠时根本看不见。
      const unsavedMark = (on) => (on ? ` · ${t('status.unsavedShort')}` : '')
      const aboutFilled = [localNickname, localOccupation, localBio].filter(Boolean).length
      const aboutSummary = (aboutFilled > 0 ? `${aboutFilled}/3 ${t('accordion.filled')}` : t('accordion.empty')) + unsavedMark(dirtyAbout)
      const traitsSummary = t(`style.${localStyle}`) + unsavedMark(dirtyTraits)
      // 失败时摘要也要区分（折叠状态下用户只看得到这一行）
      // 摘要 = 「N 个预设」+「当前生效的是哪个」。
      //
      // activePersona 由服务端 `resolveActivePersonaName` 算出（personas 接口的 activeName）：
      // 优先用记住的名字，**且必须仍与当前配置逐字段匹配**才认 —— 用户改了任一特质就自动
      // 脱离该预设（此时服务端回 null）。所以这里不需要再做判断：null 就是不显示。
      const personasSummary = personasError
        ? t('accordion.loadFailed')
        : (personas === null
            ? t('status.loading')
            : `${Object.keys(personas).length} ${t('accordion.personas')}${activePersona ? ` · ${labelOf(activePersona)}` : ''}`)
      // 工作区绑定摘要：折叠态只看得到这一行，所以要先说「读没读出来」，
      // 再说条数。null = 还没拉过（本分组懒加载，展开前一直是 null）⇒ 显示空态文案，
      // 不显示「0 条」—— 那会把「没加载」误报成「一条都没有」。
      //
      // 0.8.1 分组已从设置页撤下，这里暂时无人引用；保留是因为 0.9.0 的工作区
      // 平铺卡片要用同一套「摘要怎么说」的判断（加载中 / 失败 / 0 条 / N 条）。
      // 删掉它只会让那段逻辑在 0.9.0 被重写一遍，而那正是容易漏掉「加载中≠空」的地方。
      const bindingsSummary = bindingsError
        ? t('accordion.loadFailed')
        : (bindings === null || !bindings || typeof bindings !== 'object' || Array.isArray(bindings)
            ? t('bindings.empty')
            : (Object.keys(bindings).length === 0
                ? t('bindings.empty')
                : t('bindings.count', { count: String(Object.keys(bindings).length), max: Number.isFinite(bindingsMax) ? String(bindingsMax) : '—' })))
      const promptSummary = promptText.length > 0
        ? t(promptIsDraft ? 'prompt.summaryDraft' : 'prompt.summaryChars', { n: String(promptText.length) })
        : (enabled ? t('prompt.summaryEnabled') : t('prompt.summaryDisabled'))
      const toggleSection = (section) => () => {
        setOpenSection(current => current === section ? null : section)
      }

      // 预设行摘要：风格 + 所有「偏离默认值」的人设维度。
      // 预设只描述 Agent 的人格，不含「关于你」（昵称 / 职业 / 介绍）—— 那是使用者
      // 的身份信息，不随预设切换。所以摘要里不再出现昵称，剩下的恰好也是比较两个
      // 预设时最需要看到的信息。
      //
      // 0.9.0 起这两个函数提到**模块级**（personaRowMetaOf / personaEffectTextOf）：
      // 会话「人设」tab 与工作区卡片也要用同一种措辞 —— 同一个预设在两处显示不同的
      // 摘要，用户会以为它们不是同一个东西。这里保留同名薄包装，避免改动大量调用点。
      const personaRowMeta = (entry) => personaRowMetaOf(entry, t)
      const personaEffectText = (entry) => personaEffectTextOf(entry, t)

      return e('div', { className: 'soul-section' },
        e('div', { className: 'soul-title-row' },
          e('h3', null, t('settings.title')),
          e('span', { className: 'soul-version' }, `v${VERSION}`)
        ),
        // 总开关也是即时字段：底部没有全局保存之后，它若还留在草稿里，
        // 就成了「拨下去却没有地方点保存」的死字段。快捷开关按钮早就是这个口径。
        e(SoulSwitch, {
          id: 'soul-enabled',
          labelText: t('toggle.enabled'),
          checked: enabled,
          onChange: (next) => void saveImmediate('enabled', next)
        }),

        enabled && e(Fragment, null,
          e(SoulAccordion, {
            id: 'soul-about',
            title: t('group.aboutYou'),
            badge: t('hint.needsSave'),
            summary: aboutSummary,
            open: openSection === 'about',
            onToggle: toggleSection('about')
          },
            e('div', { className: 'soul-field soul-field-stacked' },
              e('label', { htmlFor: 'soul-nickname' },
                t('field.nickname'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.nickname'))
              ),
              e('input', {
                type: 'text',
                id: 'soul-nickname',
                value: localNickname,
                onChange: (ev) => setLocalNickname(ev.target.value),
                placeholder: t('field.nicknamePlaceholder')
              })
            ),
            e('div', { className: 'soul-field soul-field-stacked' },
              e('label', { htmlFor: 'soul-occupation' },
                t('field.occupation'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.occupation'))
              ),
              e('input', {
                type: 'text',
                id: 'soul-occupation',
                value: localOccupation,
                onChange: (ev) => setLocalOccupation(ev.target.value),
                placeholder: t('field.occupationPlaceholder')
              })
            ),
            e('div', { className: 'soul-field soul-field-stacked' },
              e('label', { htmlFor: 'soul-bio' },
                t('field.bio'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.bio'))
              ),
              e('textarea', {
                id: 'soul-bio',
                className: 'soul-textarea-sm',
                value: localBio,
                onChange: (ev) => setLocalBio(ev.target.value),
                placeholder: t('field.bioPlaceholder')
              })
            ),
            // 保存按钮贴在刚编辑的表单末尾，且**只提交本区字段**（见 saveSection）。
            e('div', { className: 'soul-section-actions' },
              e(ui.Button, {
                variant: 'primary',
                onClick: handleSaveAbout,
                disabled: saving || !dirtyAbout
              }, saving ? t('button.saving') : t('button.saveAbout'))
            )
          ),

          e(SoulAccordion, {
            id: 'soul-traits',
            title: t('group.traits'),
            badge: t('hint.needsSave'),
            summary: traitsSummary,
            open: openSection === 'traits',
            onToggle: toggleSection('traits')
          },
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-style' },
                t('field.style'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.style'))
              ),
              e(SoulSelect, {
                id: 'soul-style',
                value: localStyle,
                options: styleOptions,
                onChange: (next) => setLocalStyle(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-headingLists' },
                t('field.headingLists'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.headingLists'))
              ),
              e(SoulSelect, {
                id: 'soul-headingLists',
                value: localHeadingLists,
                options: headingListsOptions,
                onChange: (next) => setLocalHeadingLists(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-emoji' },
                t('field.emoji'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.emoji'))
              ),
              e(SoulSelect, {
                id: 'soul-emoji',
                value: localEmoji,
                options: emojiOptions,
                onChange: (next) => setLocalEmoji(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-tables' },
                t('field.tables'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.tables'))
              ),
              e(SoulSelect, {
                id: 'soul-tables',
                value: localTables,
                options: tablesOptions,
                onChange: (next) => setLocalTables(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-warmth' },
                t('field.warmth'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.warmth'))
              ),
              e(SoulSelect, {
                id: 'soul-warmth',
                value: localWarmth,
                options: warmthOptions,
                onChange: (next) => setLocalWarmth(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-enthusiasm' },
                t('field.enthusiasm'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.enthusiasm'))
              ),
              e(SoulSelect, {
                id: 'soul-enthusiasm',
                value: localEnthusiasm,
                options: enthusiasmOptions,
                onChange: (next) => setLocalEnthusiasm(next)
              })
            ),
            e('div', { className: 'soul-field soul-field-row' },
              e('label', { htmlFor: 'soul-replyLength' },
                t('field.replyLength'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.replyLength'))
              ),
              e(SoulSelect, {
                id: 'soul-replyLength',
                value: localReplyLength,
                options: replyLengthOptions,
                onChange: (next) => setLocalReplyLength(next)
              })
            ),
            // 自定义指令是**堆叠块**（标题在上、textarea 占满整行），不是左右两列 ——
            // 但标题/说明的字号与颜色必须与上面那些选择行一致（用户指出过不一致）。
            e('div', { className: 'soul-field soul-field-stacked' },
              e('label', { htmlFor: 'soul-instructions' },
                t('field.instructions'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.instructions'))
              ),
              e('textarea', {
                id: 'soul-instructions',
                value: localInstructions,
                onChange: (ev) => setLocalInstructions(ev.target.value),
                placeholder: t('field.instructionsPlaceholder')
              })
            ),
            // 「存为预设 / 更新到预设」跟着**特质**走，而不是留在底部或预设列表里：
            // 预设保存的正是这六个维度（PERSONA_FIELDS），按钮挨着它们，
            // 「存的是我刚编辑的这些」才不用解释。输出语言不在预设范围内 ——
            // 弹层里那句「会保存 / 不会保存」负责说清差异。
            e('div', { className: 'soul-section-actions' },
              e(ui.Button, {
                variant: 'primary',
                onClick: handleSaveTraits,
                disabled: saving || !dirtyTraits
              }, saving ? t('button.saving') : t('button.saveTraits')),
              e(ui.Button, {
                onClick: () => { setPersonaName(''); setShowSavePersona(true) }
              }, t('personas.saveAs')),
              e(ui.Button, {
                onClick: () => setShowUpdatePersona(true),
                disabled: saving || editablePersonaNames.length === 0
              }, t('personas.updateTo'))
            ),
            // 分层说明放在**按钮下方**：用户是在按下「保存特质」之后才发现「那个会话怎么
            // 没变」的，解释挨着那个动作才像动作的后果。形态沿用「人设预设」那一区的短行 + ⓘ
            // （表头版整段灰字已被打回 —— 这一区七个控件全是下拉/文本域）。
            e('div', { className: 'soul-note soul-note-inline' },
              e('span', { className: 'soul-note-text' }, t('traits.scopeNote')),
              e(SoulHint, { text: t('traits.scopeNoteMore') })
            )
          ),

          e(SoulAccordion, {
            id: 'soul-personas',
            title: t('group.personas'),
            summary: personasSummary,
            open: openSection === 'personas',
            onToggle: toggleSection('personas')
          },
            // 保留条数下拉不在这里 —— 0.8.1 起它跟着变更记录走，落在**插件详情页**
            // 的变更记录区块里（容量参数与被它约束的内容放在一起才说得通）。
            // 设置页这一组只负责预设本身与那句去向指引。
            e('div', { className: 'soul-field' },
              // 加载失败优先于「加载中」：否则失败时界面永远停在加载态，与「还没有预设」无从区分
              personasError
                ? e('div', { className: 'soul-error' }, t('personas.loadFailed', { reason: personasError }))
                : (personaNames === null
                ? e('div', { className: 'soul-status' }, t('status.loading'))
                : (personaNames.length === 0
                  ? e('div', { className: 'soul-status' }, t('personas.empty'))
                  : (() => {
                    // —— 卡片堆叠轮播 ——
                    // 一次只展示一张，左右各留一张做层叠露边。为什么用绝对定位 + transform：
                    // 三张卡片共存于同一堆叠容器内，若走文档流则容器高度会随张数变化而跳动。
                    const total = personaNames.length
                    // 夹取索引：预设可能被删除、或列表刷新后变短，索引会越界。
                    // 刻意不在 effect 里回写 state —— 那会多一次渲染，且「删除后该看哪张」
                    // 本就有歧义，渲染时夹取即可保证不越界。
                    const index = Math.min(Math.max(personaIndex, 0), total - 1)
                    // 翻页时**同时清掉翻面态**：翻面是「看这张卡背面」的临时阅读动作，
                    // 翻页是「换一张看」—— 用户的注意力已经重置。若记住它，切回来时
                    // 这张卡会以背面出现，看起来像「它默认就是背面」（用户实测反馈）。
                    const go = (next) => {
                      setFlippedName(null)
                      setPersonaIndex(Math.min(Math.max(next, 0), total - 1))
                    }
                    const renderCard = (name, offset) => {
                      const entry = personas[name] || {}
                      const builtin = !!entry.builtin
                      const current = offset === 0
                      // 只有当前卡能翻面（叠层两张不参与交互）
                      const flipped = current && flippedName === name
                      return e('div', {
                        key: name,
                        className: 'soul-persona-card',
                        'data-offset': String(offset),
                        'data-current': current ? 'true' : 'false',
                        'data-builtin': builtin ? 'true' : 'false',
                        'data-flipped': flipped ? 'true' : 'false',
                        style: {
                          // 叠层几何：当前张居中不动；±1 两张向左/右偏移并缩小。
                          // 竖版卡牌宽 260px，偏移要足够大才能看出「左右两张卡」，
                          // 太小会与当前卡重叠成一坨。92px 偏移 + 6% 缩小，叠层露出的
                          // 是一条完整的卡边（约 40px 可见宽度）。
                          //
                          // ⚠️ 这个 transform 归**叠层偏移**所有，绝不可把翻转的
                          // rotateY 写进来 —— 两者合成同一个 transform 字符串会让
                          // 偏移几何变脆。翻转交给中间的 .soul-persona-flipper
                          // （它有自己的 rotateY 0↔180，见 CSS），职责分离：
                          // 卡片管「叠层位置」，flipper 管「翻到哪一面」。
                          transform: `translateX(${offset * 92}px) translateY(${Math.abs(offset) * 10}px) scale(${1 - Math.abs(offset) * 0.06})`,
                          zIndex: String(10 - Math.abs(offset)),
                          // 叠层卡片压暗一点，形成前后景深（不能用 filter:brightness，
                          // 那会连带把文字变灰、看起来像禁用态）
                          opacity: offset === 0 ? '1' : '0.55'
                        },
                        // 非当前卡片不参与交互、也不让读屏念到（否则会念出重复内容）
                        'aria-hidden': current ? undefined : 'true',
                        ...(current ? {} : { onClick: () => go(index + offset) })
                      },
                        // —— 3D 翻转容器（中间层）——
                        //
                        // 为什么需要这一层：卡片的 transform 归**叠层偏移**所有
                        // （translateX/translateY/scale 内联在卡片上），翻转的
                        // rotateY(180deg) 必须落在**另一层**，否则两者要合成同一个
                        // transform 字符串，偏移几何会随之变脆。
                        // 现在职责分离：卡片管「叠层位置」，flipper 管「翻到哪一面」。
                        e('div', { className: 'soul-persona-flipper', 'aria-hidden': undefined },
                        e('div', {
                          className: 'soul-persona-face soul-persona-face-front',
                          // 翻到背面时正面要彻底退出交互与读屏（否则 Tab 会落到看不见的按钮上）
                          'aria-hidden': flipped ? 'true' : undefined,
                          ...(flipped ? { inert: '' } : {}),
                          // 整面点击翻到卡背（用户期望：任意处点击都能翻面）。
                          // ⚠️ 只对【当前卡】生效（current 条件）：叠层侧边卡的点击
                          // 必须留给卡片的 go() 翻页 —— 否则点击先冒泡到 face 的
                          // setFlippedName(侧边卡名)，再冒泡到卡片的 go() 翻页，
                          // 翻页后它成了当前卡 ⇒ flippedName === 它 ⇒ 直接以背面
                          // 姿态出现（用户实测：切下一个人设时自动翻面了）。
                          // 面上的控件用 stopPropagation 自己接管：「使用」点了就该用，
                          // 不能顺带翻面；「详情」的语义本来就是翻面，不拦（双保险）。
                          // cursor 由 CSS 给整面（含插画区），提示可点。
                          onClick: (current && !flipped) ? () => setFlippedName(name) : undefined
                        },
                          // 插画区（卡面主视觉）：**所有卡片都出图**。
                          //
                          // 内置预设：宿主按人设名返回 assets/personas/<名>.webp；
                          // 自建预设：宿主返回专用默认贴图（调色板，与官方的鲸鱼区分
                          // 「你自己配的」与「官方提供的」）。本版只做样式调整 ——
                          // 允许用户上传本地图片作插画是后续版本功能。
                          // 仍留 onError 兜底隐藏：路由不可用时退化为渐变底而非破图。
                          e('div', { className: 'soul-persona-art' },
                            e(PersonaArt, {
                              name,
                              version: artVersion,
                              className: 'soul-persona-art-img'
                            }),
                            // 渐变遮罩：让压在图上的名称/摘要有足够对比度
                            e('div', { className: 'soul-persona-art-veil', 'aria-hidden': true }),
                            builtin && e('span', { className: 'soul-persona-badge' }, t('personas.builtin')),
                            // 位置指示只出现在当前卡片上：左右露边的卡片若也显示「i / n」，
                            // 三张会同时出现同一个计数，看起来像显示错误。
                            current && e('span', { className: 'soul-persona-card-pos' }, `${index + 1} / ${total}`),
                            // 名称与摘要压在图上
                            e('div', { className: 'soul-persona-art-title' },
                              e('span', { className: 'soul-persona-name' },
                                e('span', { className: 'soul-persona-label' }, name === activePersona ? `★ ${labelOf(name)}` : labelOf(name)),
                                // 作用域标注：设置页的「使用」写的是**全局**（settings.section
                                // 拿不到 sessionId，这是宿主槽位契约决定的）。标出来是为了
                                // 避免用户以为「在这里点了使用 = 只影响这个项目」——
                                // 三级隔离下那是会话/工作区层的事。
                                e('span', { className: 'soul-persona-scope-tag' }, t('personas.scopeGlobal'))
                              ),
                              e('div', { className: 'soul-persona-meta' }, personaRowMeta(entry))
                            ),
                            // 插画操作放这里而不是卡背：换图 / 移除本来就是「对这张图」的动作，
                            // 挂在图上比挂在文字详情里顺；卡背也就不用挤四个按钮。
                            // 只在**当前卡**上出现 —— 左右露边的卡只露出窄条，误触代价高。
                            current && !builtin && e('div', { className: 'soul-persona-art-hover' },
                              e('button', {
                                type: 'button',
                                className: 'soul-persona-art-hover-btn',
                                onClick: (ev) => { ev?.stopPropagation(); pickArtFor(name) }
                              }, t('personas.artReplace')),
                              e('button', {
                                type: 'button',
                                className: 'soul-persona-art-hover-btn',
                                onClick: (ev) => { ev?.stopPropagation(); void clearArtFor(name) }
                              }, t('personas.artClear')),
                              // 没传过图的人也能从这里拿提示词：不必先点开「存为预设」。
                              e('button', {
                                type: 'button',
                                className: 'soul-persona-art-hover-btn',
                                onClick: (ev) => { ev?.stopPropagation(); void copyArtPromptFor(name) }
                              }, t('personas.artPromptShort'))
                            )
                          ),
                          e('div', { className: 'soul-persona-body' },
                            // 效果栏：卡牌的核心信息（这个预设会怎么回答）
                            e('div', { className: 'soul-persona-eff' }, personaEffectText(promptEntryOf(name))),
                            e('div', { className: 'soul-persona-actions' },
                              // 当前生效的人设：按钮文字变「使用中」+ 描边式样式（区别于实心主色），
                              // 一眼就能看出哪张卡是当前配置。名称前的 ★ 保留，双重标识互相强化。
                              e('button', {
                                type: 'button',
                                className: name === activePersona ? 'soul-persona-action soul-persona-active' : 'soul-persona-action',
                                onClick: (ev) => {
                                  // 整面点击=翻面；点「使用」只想用预设，不能顺带翻面
                                  ev?.stopPropagation()
                                  void handleUsePersona(name)
                                }
                              }, name === activePersona ? t('personas.active') : t('personas.use')),
                              // 「删除」已移到**卡背**（管理语境，与「返回」并排）——
                              // 此前夹在「使用/详情」中间的 43px 窄条观感怪异（用户反馈），
                              // 且自建卡三钮 vs 内置卡两钮导致两类卡观感不齐。
                              // 现在两类卡正面都是「使用 + 详情」，完全一致。
                              // 「详情」只在当前卡上出现（叠层两张不给点）。
                              current && e('button', {
                                type: 'button',
                                className: 'soul-persona-action soul-persona-details',
                                title: t('personas.details'),
                                onClick: () => setFlippedName(name)
                              }, t('personas.details'))
                            )
                          )
                        ),
                        // —— 背面（详情）——
                        // 只读信息面：列全部维度 + customInstructions 全文。
                        // 不放「使用/删除」按钮：这是阅读态，且实测卡背内容已占 370/372px，
                        // 再放 36px 的按钮必然溢出（按钮留在正面即可，翻面后仍可返回）。
                        e('div', {
                          className: 'soul-persona-face soul-persona-face-back',
                          'aria-hidden': flipped ? undefined : 'true',
                          ...(flipped ? {} : { inert: '' }),
                          // 整面点击返回正面（与正面「整面点击翻到背面」对称）。
                          //
                          // ⚠️ 必须排除「拖选文字」：卡背有 339 字可滚动全文，用户很可能
                          // 拖选复制。拖选结束时会触发一次 click，若不判断就等于「一选就
                          // 翻回去」。判据用 window.getSelection() 是否落在卡背内 ——
                          // 有非折叠选区就说明这是一次选择操作，不返回。
                          // 另外点击「删除」按钮时靠它的 stopPropagation 挡住（见下），
                          // 否则删除确认会被返回动作打断。
                          onClick: () => {
                            if (!flipped) return
                            const sel = globalThis.getSelection?.()
                            if (sel && !sel.isCollapsed && sel.toString().trim() !== '') return
                            setFlippedName(null)
                          }
                        },
                          e('div', { className: 'soul-persona-back-head' },
                            e('span', { className: 'soul-persona-back-name' }, labelOf(name)),
                            builtin && e('span', { className: 'soul-persona-badge' }, t('personas.builtin'))
                          ),
                          e('div', { className: 'soul-persona-dims' },
                            ...PERSONA_DIM_KEYS.map((dim) => e('div', { className: 'soul-persona-dim', key: dim },
                              e('span', null, t(`field.${dim}`)),
                              e('b', null, personaDimLabel(entry, dim))
                            ))
                          ),
                          e('div', { className: 'soul-persona-back-label' }, t('personas.customInstructions')),
                          // 界面语言 ≠ 输出语言时，卡名与指令正文会不同语言 —— 这不是漏翻，
                          // 而是「正文必须显示模型实际收到的东西」。一句话把它说清楚。
                          builtin && uiLocale !== language && e('div', { className: 'soul-persona-back-note' },
                            t('personas.instructionsLangNote', { language: languageNameOf(language) })
                          ),
                          e('div', { className: 'soul-persona-fulltext' }, personaFullText(promptEntryOf(name))),
                          // 底部按钮行：「返回」+「删除」（仅自建卡）。
                          // 「删除」从正面移到这里（用户反馈正面三钮拥挤、夹缝观感差）：
                          // 背面是「查看 / 管理」语境，删除放这里语义顺；且底部本就是
                          // 一行按钮，并排进来零高度成本。二次确认（armed 态 + 5s 超时）
                          // 逻辑不变。
                          e('div', { className: 'soul-persona-back-actions' },
                            e('button', {
                              type: 'button',
                              className: 'soul-persona-action soul-persona-back-btn',
                              // 整面点击=返回；「返回」自己就是返回，stopPropagation 只为
                              // 语义清晰（避免同一动作触发两次 setState）
                              onClick: (ev) => {
                                ev?.stopPropagation()
                                setFlippedName(null)
                              }
                            }, t('personas.flipBack')),
                            !builtin && e('button', {
                              type: 'button',
                              className: pendingDelete === name
                                ? 'soul-persona-action soul-persona-danger soul-persona-danger-armed'
                                : 'soul-persona-action soul-persona-danger soul-persona-back-del',
                              'data-armed': pendingDelete === name ? 'true' : 'false',
                              title: t('personas.confirmDelete', { name: labelOf(name) }),
                              // 必须 stopPropagation：卡背整面点击=返回，
                              // 不挡住的话「确认删除」会被返回动作打断（翻回正面、看不到提示）
                              onClick: (ev) => {
                                ev?.stopPropagation()
                                void handleDeletePersona(name)
                              }
                            }, pendingDelete === name ? t('personas.confirmDeleteShort') : t('personas.delete'))
                          )
                        )
                        )   // ← 关闭 .soul-persona-flipper
                      )
                    }
                    const cards = []
                    for (let offset = -1; offset <= 1; offset++) {
                      const at = index + offset
                      if (at < 0 || at >= total) continue
                      cards.push(renderCard(personaNames[at], offset))
                    }
                    return e('div', { className: 'soul-persona-carousel' },
                      e('div', { className: 'soul-persona-stack' }, ...cards),
                      // 翻页 + 位置指示：一次只见一张，就必须给出「共几张 / 现在第几张」
                      // 与可点的翻页入口 —— 列表本可一眼扫完，这几处是对该损失的补偿。
                      e('div', { className: 'soul-persona-nav' },
                        e('button', {
                          type: 'button',
                          className: 'soul-persona-navbtn',
                          'data-dir': 'prev',
                          disabled: index === 0,
                          'aria-label': t('personas.prev'),
                          onClick: () => go(index - 1)
                        }, '‹'),
                        e('div', { className: 'soul-persona-dots', role: 'tablist' },
                          ...personaNames.map((n, i) => e('button', {
                            key: n,
                            type: 'button',
                            role: 'tab',
                            className: 'soul-persona-dot',
                            'data-active': i === index ? 'true' : 'false',
                            'aria-selected': i === index ? 'true' : 'false',
                            'aria-label': `${labelOf(n)}（${i + 1}/${total}）`,
                            onClick: () => go(i)
                          }))
                        ),
                        e('button', {
                          type: 'button',
                          className: 'soul-persona-navbtn',
                          'data-dir': 'next',
                          disabled: index === total - 1,
                          'aria-label': t('personas.next'),
                          onClick: () => go(index + 1)
                        }, '›')
                      )
                    )
                  })())
                )
            ),
            // —— 「已偏离任何预设」的出口 ——
            //
            // 每个内置预设现在都声明全部 6 个人格维度，所以**改任何特质都会丢 ★**
            // （不再匹配任何预设）。这是个诚实但**没有出路**的状态：用户刚调出来的
            // 这套配置无处安放。这里给一个明确落点：一句话说明 + 直接打开命名弹层存为新预设。
            //
            // 判据：activePersona === null（不匹配任何预设）且 personas 已就绪
            // （加载中/失败不算偏离）。全部为默认值时命中的是「默认」预设，
            // activeName 不为 null，不会走到这里。
            (activePersona === null && personaNames !== null && !personasError) && e('div', { className: 'soul-drift' },
              e('span', { className: 'soul-drift-text' }, t('personas.drift')),
              e('button', {
                type: 'button',
                className: 'soul-drift-action',
                onClick: () => { setPersonaName(''); setApplyAfterSave(false); setShowSavePersona(true) }
              }, t('personas.driftAction'))
            ),
            // —— 说明：一条轻提示 + 一个可点的去向，不再铺两行正文 ——
            //
            // 原来这里是两行灰字，每行都在复述用户已经能从界面里看到的东西：
            //   ·「风格 / 特质 / 回复长度 / 输出语言 / 自定义指令」—— 就是卡片上那几行；
            //   ·「内置预设不可删除」—— 每张内置卡都有「内置」徽标、且没有删除按钮；
            //   ·「撤销、恢复预设、清空都在那里」—— 是详情页上三个按钮的名字。
            // 名词语气+穷举，读起来像条款。现在只留**用户真正会问的那一个判断**
            //（「存这个会不会把我的昵称也换掉」），其余降级为问号里的 hover 全文。
            e('div', { className: 'soul-note soul-note-inline' },
              e('span', { className: 'soul-note-text' }, t('personas.hint')),
              e(SoulHint, { text: t('personas.hintDetail') })
            ),
            // 变更记录：一行「改动都能撤销」+ 问号里的全文。
            //
            // 这里**刻意不放「打开插件详情」按钮**：宿主 settings.section 槽位的
            // slotInject 是空串（见 dsh-cordis-client-runner 的槽位清单），设置页
            // 拿不到任何导航能力，点了也没法跳转 —— 一个点不动的按钮比没有更糟。
            e('div', { className: 'soul-note soul-note-inline' },
              e('span', { className: 'soul-note-text' }, t('history.entryHint')),
              e(SoulHint, { text: t('history.entryHintMore') })
            )
          ),

          // ——「工作区绑定」分组已从设置页撤下（0.8.0 发布前）——
          //
          // 原计划 0.8.1 交付「按目录绑人设」。但它要做的事（让目录决定人设）已经被
          // 0.9.0 的三级隔离（Global → Workspace → Session）整体接管，而这个分组是
          // 按「目录字符串」思考的 —— 工作区平铺卡片的交互形态与它完全不同，留下它
          // 只会让用户先学一套即将被替换的操作方式。
          //
          // **只摘渲染，逻辑层一行不动**：
          //   · lib/bindings.mjs 的路径规范化 / realpath / 前缀匹配是硬资产，0.9.0 直接复用；
          //   · 宿主侧的 cwd 解析、三条绑定路由、controller 方法全部保留 ——
          //     没有任何用户持有 soul-bindings.json（特性从未发布），解析恒为 null、
          //     行为与「没有绑定功能」完全一致，失败方向安全；
          //   · SoulBindings 组件与 .soul-bindings-* 样式同样保留，0.9.0 重写 UI 时替换。
          //
          // 对应的行为用例 C29–C33 已随 UI 一并删除（它们测的是点击这个分组之后的
          // 交互，分组不在渲染树里就没有可断言的对象）。逻辑层仍由 verify-bindings
          // （47 项）与 verify-e2e-prompt 的 R1–R13 守着。

          e(SoulAccordion, {
            // 刻意**不给摘要**：这一组有 8 个互不相关的设置项（语言 / 确认模式 / 快捷开关 /
          // 子代理继承 / 引用 / 侧栏总览 / 光轨…），任何单一摘要都会误导。原先它报的是
          // 「人设变更确认」这一个开关的状态，折叠时显示成一个没有主语的「未开启」——
          // 用户直接问「这是啥」。关于你 / 特质 / 人设预设那三组的摘要是「当前值」，
          // 有明确所指，可以留。
            id: 'soul-tools',
            title: t('group.tool'),
            badge: t('hint.immediate'),
            open: openSection === 'tools',
            onToggle: toggleSection('tools')
          },
            // 这一组没有保存按钮：每一项都是即时字段，onChange 直接落盘（见 saveImmediate）。
            // 判据是「这一格的值改了，用户期望它什么时候开始生效」—— 开关类答案是「立刻」，
            // 而底部那个整份提交的全局按钮让「立刻」变成了「要点一下才算」，是这次拆分的起因。
            e('div', { className: 'soul-field-note' }, t('hint.immediateApply')),

            // 输出语言：**全局开关，不是角色特征**。
            //
            // 它决定两件事：① 用哪套提示词文案（中/英）；② 要求模型用哪种语言回答。
            // 两件都该对所有 agent 生效（含子代理），与被派出去的角色无关；也正因为它
            // 不属于人设，预设里不再保存它（见 PERSONA_FIELDS）。
            e('div', { className: 'soul-field soul-field-row soul-language' },
              e('label', { htmlFor: 'soul-language' },
                t('field.language'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.language'))
              ),
              e(SoulSelect, {
                id: 'soul-language',
                value: language,
                options: LANGUAGE_OPTIONS,
                onChange: (next) => void saveImmediate('language', next)
              }),
              // 一次性快捷方式：把输出语言设成当前界面语言。
              // 刻意**不做自动联动** —— 那会在切界面语言时静默写配置、产生审计与注入噪音，
              // 多标签页还会互相覆盖。这里只在用户主动点击时改一次。
              uiLocale !== language && LANGUAGE_OPTIONS.some((option) => option.value === uiLocale) && e('button', {
                type: 'button',
                className: 'soul-language-use-ui',
                title: t('hint.languageUseUi'),
                onClick: () => void saveImmediate('language', uiLocale)
              }, t('field.languageUseUi', { language: languageNameOf(uiLocale) }))
            ),

            e(SoulSwitch, {
              id: 'soul-toolConfirm',
              labelText: t('field.toolConfirm'),
              hint: t('hint.toolConfirm'),
              checked: requireToolConfirmation === true,
              onChange: (next) => void saveImmediate('requireToolConfirmation', next)
            }),
            approvalPolicy === 'never' && e('div', { className: 'soul-status soul-field-warn' },
              t('hint.toolConfirmDisabled')),

            // 输入框快捷开关的显示控制：属于「界面里出现什么」，与 Agent 工具同组
            // （都在描述本插件在会话界面的存在方式）。
            e(SoulSwitch, {
              id: 'soul-showQuickToggle',
              labelText: t('field.showQuickToggle'),
              hint: t('hint.showQuickToggle'),
              // `!== false` 兜「字段缺席」：老配置升级时不该被判成关闭
              checked: showQuickToggle !== false,
              onChange: (next) => void saveImmediate('showQuickToggle', next)
            }),

            // 子代理（spawn 出去干活的助手）是否继承主代理的人设。
            //
            // 默认开 = 与旧行为完全一致；关掉之后子代理不再带任何性格与称呼，
            // 只按任务本身工作（解析链见 lib/subagent-scope.mjs）。
            e(SoulSwitch, {
              id: 'soul-subagentInheritPersona',
              labelText: t('field.subagentInheritPersona'),
              hint: t('hint.subagentInheritPersona'),
              checked: subagentInheritPersona !== false,
              onChange: (next) => void saveImmediate('subagentInheritPersona', next)
            }),

            // 只在关闭继承时有意义：此时子代理默认完全无人设，可另行指定一张统一的卡。
            subagentInheritPersona === false && e('div', { className: 'soul-field soul-field-row soul-subagent-persona' },
              e('label', { htmlFor: 'soul-subagentPersona' },
                t('field.subagentPersona'),
                e('span', { className: 'soul-field-row-desc' }, t('hint.subagentPersona'))
              ),
              e(SoulSelect, {
                id: 'soul-subagentPersona',
                value: subagentPersona || '',
                options: [{ value: '', label: t('option.subagentPersonaNone') }, ...Object.keys(personas || {}).map((name) => ({ value: name, label: name }))],
                onChange: (next) => void saveImmediate('subagentPersona', next)
              }),
            ),

            // 引用作为上下文：独立开关，关掉只影响引用，人设照常工作。
            e(SoulSwitch, {
              id: 'soul-quoteAsContext',
              labelText: t('field.quoteAsContext'),
              hint: t('hint.quoteAsContext'),
              checked: quoteAsContext === true,
              onChange: (next) => void saveImmediate('quoteAsContext', next)
            }),

            // Issue #3：侧栏「人设总览」入口开关。
            // 关掉后侧栏图标被注销（位置真的释放），但 main 面板常驻，
            // 所以下面这个按钮仍能把总览打开 —— 用户不会「关了就回不来」。
            e(SoulSwitch, {
              id: 'soul-showOverviewInSidebar',
              labelText: t('field.showOverviewInSidebar'),
              hint: t('hint.showOverviewInSidebar'),
              checked: showOverviewInSidebar === true,
              onChange: (next) => void saveImmediate('showOverviewInSidebar', next)
            }),

            // 这里原来有一个 soul-group-title「输入框光轨」的分组小标题，
            // 与下面开关的文案「启用输入框光轨」重复 —— 而且开关行现在自带
            // 「标题 + 描述 + 分隔线」，本身就是这一段的视觉起点，不需要再套一层。
            e(SoulSwitch, {
              id: 'soul-trailEnabled',
              labelText: t('trail.enable'),
              hint: t('hint.trail'),
              checked: trailEnabled === true,
              onChange: (next) => void saveImmediate('trailEnabled', next)
            }),

            // 它自己的示例，紧跟自己的开关：说明「这个开关打开会怎样」。
            // 颜色取本地值（拖动中就要看到效果，落盘有 600ms 防抖）；
            // 速度 / 粗细取 store（点击即写，示例与线上必然一致）。
            trailEnabled && e('div', { className: 'soul-trail-preview-wrap' },
              e(SoulTrailPreview, {
                color: localTrailColor,
                speed: trailSpeed || 'slow',
                width: trailWidth || 'thin',
                t
              })
            ),

            // 与光轨是一对：颜色与速度都读同一份光轨配置，所以紧挨着放。
            // 关掉后侧栏完全回到宿主原样 —— 淡底、加粗、描边一并消失，
            // 不是「只关动画」那种半开状态。
            e(SoulSwitch, {
              id: 'soul-runIndicatorEnabled',
              labelText: t('field.runIndicator'),
              hint: t('hint.runIndicator'),
              checked: runIndicatorEnabled !== false,
              onChange: (next) => void saveImmediate('runIndicatorEnabled', next)
            }),

            // 形状只属于侧栏：关掉这个开关就没有可画的地方，所以跟着它显示。
            runIndicatorEnabled && e('div', { className: 'soul-field soul-field-row soul-run-shape' },
              e('label', { htmlFor: 'soul-runIndicatorShape' }, t('field.runShape')),
              e(SoulSelect, {
                id: 'soul-runIndicatorShape',
                value: runIndicatorShape || 'arc',
                options: RUN_SHAPE_VALUES.map((v) => ({ value: v, label: t('runShape.' + v) })),
                onChange: (next) => void saveImmediate('runIndicatorShape', next)
              })
            ),

            // 紧跟在开关下面：它解释的正是「这个开关打开会怎样」。
            // 左关右开，两侧都是真实规则渲染，不是截图。
            e(SoulRunPreview, {
              t,
              // 本地色（含拖动中的中间态）+ 当前档位：与输入框示例同一来源，
              // 改色 / 改速度时两处同一帧变化。
              color: localTrailColor,
              speed: trailSpeed || 'slow'
            }),

            // —— 共用外观 ——
            //
            // 颜色 / 速度 / 粗细同时服务两个位置，所以不挂在任何单个开关下面，
            // 单独成一节（上方一条细线分隔），标题写明「两个位置共用」。
            //
            // 条件是「任一位置开启」而不是只看 trailEnabled：只开侧栏时也要能调色 ——
            // 否则把输入框光轨关掉，侧栏那圈流光就失去了唯一的调色入口。
            (trailEnabled || runIndicatorEnabled) && e('div', { className: 'soul-trail-appearance' },
              // 收起时只占一行：标题 + 当前值摘要（色点 · 速度 · 粗细），点开才展开控件。
              // 摘要必须存在 —— 否则收起状态读不到「现在是什么样」，那才是真正的突兀。
              e('button', {
                type: 'button',
                className: 'soul-trail-appearance-toggle',
                'aria-expanded': trailAppearanceOpen ? 'true' : 'false',
                onClick: () => setTrailAppearanceOpen((prev) => !prev)
              },
                e('svg', {
                  className: 'soul-trail-appearance-caret',
                  width: 12,
                  height: 12,
                  viewBox: '0 0 16 16',
                  fill: 'none',
                  'aria-hidden': 'true'
                }, e('path', {
                  d: 'M6 4L10 8L6 12',
                  stroke: 'currentColor',
                  strokeWidth: 1.4,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round'
                })),
                e('span', { className: 'soul-trail-appearance-title' }, t('trail.appearance')),
                e('span', { className: 'soul-trail-appearance-summary' },
                  e('span', {
                    className: 'soul-trail-appearance-dot',
                    style: { background: safeTrailColor(localTrailColor) },
                    'aria-hidden': 'true'
                  }),
                  e('span', null,
                    t('trail.speed.' + (trailSpeed || 'slow')) + ' · ' + t('trail.width.' + (trailWidth || 'thin'))
                  )
                )
              ),
              trailAppearanceOpen && e('div', { className: 'soul-trail-appearance-body' },
              e('div', { className: 'soul-trail-appearance-hint' }, t('hint.trailShared')),
              e('div', { className: 'soul-field' },
                e('label', { htmlFor: 'soul-trailColor' }, t('trail.color')),
                e('div', { className: 'soul-trail-colors' },
                  ...TRAIL_PRESET_COLORS.map((value) => e('button', {
                    key: value,
                    type: 'button',
                    className: 'soul-trail-swatch',
                    'data-active': safeTrailColor(localTrailColor) === value ? 'true' : 'false',
                    style: { background: value },
                    'aria-label': value,
                    title: value,
                    onClick: () => setLocalTrailColor(value)
                  })),
                  e('input', {
                    type: 'color',
                    id: 'soul-trailColor',
                    className: 'soul-trail-picker',
                    value: safeTrailColor(localTrailColor),
                    onChange: (ev) => setLocalTrailColor(safeTrailColor(ev.target.value))
                  }),
                  e('input', {
                    type: 'text',
                    className: 'soul-trail-hex',
                    value: localTrailColor,
                    maxLength: 7,
                    spellCheck: false,
                    onChange: (ev) => setLocalTrailColor(ev.target.value),
                    placeholder: TRAIL_COLOR_FALLBACK
                  })
                ),
                // 非法中间态要说出来：防抖 effect 对非法值不发请求，
                // 不提示的话用户看到色块变了，以为已经存上了。
                !TRAIL_COLOR_PATTERN.test(String(localTrailColor || '').trim())
                  ? e('div', { className: 'soul-field-warn' }, t('trail.colorInvalid'))
                  : null
              ),
              e('div', { className: 'soul-field soul-field-row' },
                e('label', { htmlFor: 'soul-trailSpeed' }, t('trail.speed')),
                e(SoulSelect, {
                  id: 'soul-trailSpeed',
                  value: trailSpeed || 'slow',
                  options: TRAIL_SPEED_VALUES.map((v) => ({ value: v, label: t('trail.speed.' + v) })),
                  onChange: (next) => void saveImmediate('trailSpeed', next)
                })
              ),
              e('div', { className: 'soul-field soul-field-row' },
                e('label', { htmlFor: 'soul-trailWidth' }, t('trail.width')),
                e(SoulSelect, {
                  id: 'soul-trailWidth',
                  value: trailWidth || 'thin',
                  options: TRAIL_WIDTH_VALUES.map((v) => ({ value: v, label: t('trail.width.' + v) })),
                  onChange: (next) => void saveImmediate('trailWidth', next)
                })
              )
              )
            )
          )
        ),

        // —— 自动复制被拦时的兜底 ——
        // 只报「复制失败」等于把活推回给用户；这里把原文摊出来并全选，
        // 用户按一次 Ctrl+C 就完事。
        artPromptFull !== null && e('div', {
          className: 'soul-modal-mask',
          role: 'presentation',
          onClick: () => setArtPromptFull(null)
        },
          e('div', {
            className: 'soul-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('personas.artPromptManualTitle'),
            onClick: (ev) => ev.stopPropagation()
          },
            e('div', { className: 'soul-modal-title' }, t('personas.artPromptManualTitle')),
            e('div', { className: 'soul-modal-note' }, t('personas.artPromptManual')),
            e('textarea', {
              className: 'soul-prompt-text',
              value: artPromptFull,
              readOnly: true,
              rows: 8,
              spellCheck: false,
              autoFocus: true,
              onFocus: (ev) => { try { ev.target.select() } catch { /* 选中失败也不影响手动复制 */ } }
            }),
            e('div', { className: 'soul-modal-actions' },
              e(ui.Button, { onClick: () => setArtPromptFull(null) }, t('button.cancel'))
            )
          )
        ),

        // —— 变更记录：设置页不再留独立指引行 ——
        // 指引并入「人设预设」展开区的说明块（与 personas.hint 合并展示）：
        // 独立一行在个性化区块里突兀，而折叠标题旁挂 hover 又说不到点上
        //（它解释的是展开后的东西）。这里不再渲染任何 history 状态，渲染成本为零。

        // 关闭个性化时这两栏都没有意义，直接不渲染：
        //   · 提示词预览：编译结果为空，展示「（空）」只增加噪音；
        //   · 高级选项（重置默认）：它回答的是「把已生效的配置推倒重来」，
        //     而关掉个性化之后本来就没有生效配置。
        // 重置仍可从 `/soul reset` 命令执行（命令与界面是两条独立入口）。
        enabled && e(SoulAccordion, {
          id: 'soul-prompt',
          title: t(promptIsDraft ? 'prompt.titleDraft' : 'prompt.title'),
          summary: promptSummary,
          open: showPrompt,
          onToggle: togglePrompt
        },
          promptLoading
            ? e('div', { className: 'soul-status' }, t('prompt.loading'))
            : (promptError
              ? e('div', { className: 'soul-error' }, promptError)
              : e(Fragment, null,
                e('pre', { className: 'soul-prompt-pre' }, promptText || t('prompt.empty')),
                e('div', { className: 'soul-status' }, t('prompt.chars', { n: String(promptText.length) })),
                promptInvalid.length > 0 && e('div', { className: 'soul-error' },
                  t('prompt.invalid', { fields: promptInvalid.join(t('common.listSep')) }))
              ))
        ),

        error && e('div', { className: 'soul-error' }, error),

        // ——「高级选项」（放在提示词预览之后）——
        //
        // 这一格放低频的运维动作：重置默认，以及预设包导入/导出。重置单独成组的理由是：
        //   ① 破坏性与其它字段不同档 —— 别处是「改一格」，这里是「十几个字段一起回默认」；
        //   ② 原先它和「保存设置」并排摆在底部顺手的位置，而**删除预设**反而有二次确认，
        //      破坏性更大的动作确认更轻，这个倒挂没有道理；
        //   ③ 它不属于任何内容分区（关于你 / 特质 / 交互），留在页尾就是一条孤零零的红按钮。
        // 位置选在预览之后：那是用户读完成本才会往下走的地方，也是「我想知道现在到底生效了什么」
        // 与「我想推倒重来」天然相邻的位置。
        // 预设包迁移同属低频运维入口，收在这里默认折叠即可（不再单独套一层子折叠）；
        // 组摘要同时点出两项，避免只写「重置默认」让人以为里面只有重置。
        enabled && e(SoulAccordion, {
          id: 'soul-advanced',
          title: t('group.advanced'),
          summary: `${t('button.reset')} · ${t('transfer.title')}`,
          open: openSection === 'advanced',
          onToggle: toggleSection('advanced')
        },
          e('div', { className: 'soul-field-note' }, t('hint.reset')),
          e('div', { className: 'soul-section-actions' },
            e(ui.Button, {
              variant: 'outline',
              className: 'soul-button-danger',
              onClick: () => setShowResetConfirm(true),
              disabled: saving
            }, t('button.reset'))
          ),
          // 预设包导入导出：按钮行与说明排版直接复用设置页分区保存区的规格（与特质区一致，
          // 按钮在上、说明在下）；按钮统一用宿主 ui.Button 默认尺寸（md 36px，不传 size）
          // + variant: 'outline'，与本区「重置默认」及「存为预设 / 更新到预设」同高同规格。
          e('div', { 'data-soul-transfer': 'true' },
            e('div', { className: 'soul-section-actions' },
              e(ui.Button, {
                variant: 'outline',
                disabled: transferPending,
                onClick: () => void handleExportPersonas()
              }, t('transfer.export')),
              e(ui.Button, {
                variant: 'outline',
                disabled: transferPending,
                onClick: () => { if (importFileRef.current) importFileRef.current.click() }
              }, t('transfer.import')),
              e('input', {
                ref: importFileRef,
                type: 'file',
                accept: 'application/json,.json',
                style: { display: 'none' },
                onChange: (ev) => void handleImportPersonaFile(ev)
              })
            ),
            e('div', { className: 'soul-field-note', style: { marginTop: '8px', marginBottom: 0 } }, t('transfer.hint')),
            transferError
              ? e('p', { className: 'soul-error-notice', role: 'alert', style: { marginTop: '8px' } }, transferError)
              : (transferNotice
                ? e('p', { className: 'soul-saved-notice', role: 'status', 'aria-live': 'polite', style: { marginTop: '8px' } }, transferNotice)
                : null)
          )
        ),

        // ——「存为新预设」命名弹层 ——
        // 点开才问名字（而不是原先「先填名字、按钮才可点」的别扭顺序），
        // 并**明确列出会保存什么 / 不会保存什么** —— 这直接消灭了
        // 「不知道到底存了哪些值」这个困惑。
        showSavePersona && e('div', {
          className: 'soul-modal-mask',
          role: 'presentation',
          onClick: () => { setShowSavePersona(false); setPersonaName(''); setPersonaArt(null); setArtError(null) }
        },
          e('div', {
            className: 'soul-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('personas.saveAs'),
            onClick: (ev) => ev.stopPropagation()
          },
            e('div', { className: 'soul-modal-title' },
              t('personas.saveAs'),
              // 两段说明（保存什么 / 不保存什么）原来各占一行，弹层被撑得很长。
              // 收进问号：需要时 hover 看，不需要时不占地方。
              e('span', {
                className: 'soul-help-dot',
                role: 'img',
                'aria-label': `${t('personas.saveCovers')} ${t('personas.saveExcludes')}`,
                title: `${t('personas.saveCovers')}

${t('personas.saveExcludes')}`
              }, '?')
            ),
            // 未保存草稿预警：保存预设后整份表单会回退到已保存配置，
            // 「关于你」里正在敲的字不会进预设、也不会留在表单里（会丢东西，必须说在前面）。
            dirty && e('div', { className: 'soul-field-warn' }, t('personas.saveDraftWarn')),
            e('div', { className: 'soul-field' },
              e('label', { htmlFor: 'soul-new-persona-name' }, t('personas.saveNameLabel')),
              e('input', {
                id: 'soul-new-persona-name',
                type: 'text',
                value: personaName,
                maxLength: 30,
                placeholder: t('personas.savePlaceholder'),
                onChange: (ev) => setPersonaName(ev.target.value),
                onKeyDown: (ev) => {
                  if (ev.key === 'Enter' && personaName.trim() && !saving) void handleSavePersona()
                  if (ev.key === 'Escape') { setShowSavePersona(false); setPersonaName(''); setPersonaArt(null); setArtError(null) }
                }
              })
            ),
            // 插画（可选）：只对自建预设有效 —— 内置预设的图在包内，
            // 服务端会拒绝覆盖（不然用户能把内置插画改掉且不知道从哪恢复）。
            e('div', { className: 'soul-field soul-persona-art-field' },
              e('div', { className: 'soul-persona-art-head' },
                e('label', { htmlFor: 'soul-persona-art-input' }, t('personas.artLabel')),
                // 和「插画（可选）」同一行：不额外占一行高度，也不会觉得它是另一个动作区。
                e('button', {
                  type: 'button',
                  className: 'soul-persona-art-prompt',
                  onClick: () => void copyArtPrompt()
                }, artPromptCopied ? t('personas.artPromptDone') : t('personas.artPromptCopy'))
              ),
              e('div', { className: 'soul-persona-art-pick' },
                e('div', { className: 'soul-persona-art-pick-thumb' },
                  personaArt
                    ? e('img', { src: personaArt, alt: '' })
                    : e('span', { className: 'soul-persona-art-pick-empty' }, t('personas.artNone'))
                ),
                e('input', {
                  id: 'soul-persona-art-input',
                  type: 'file',
                  accept: 'image/png,image/jpeg,image/webp',
                  onChange: (ev) => void handlePickArt(ev)
                }),
                personaArt && e('button', {
                  type: 'button',
                  className: 'soul-persona-art-pick-clear',
                  onClick: () => setPersonaArt(null)
                }, t('personas.artRemove'))
              ),
              artError ? e('div', { className: 'soul-field-warn' }, artError) : null,
              e('div', { className: 'soul-modal-note' }, t('personas.artHint'))
            ),
            // 「保存后立即应用」（0.9.0-t）：显式让用户选「存完要不要切过去」。
            //
            // 不加这个开关时，保存预设后表单里仍是那套未保存编辑 ⇒ 底部同时显示
            // 「已保存预设「X」」和「有未保存的更改」，读起来矛盾。
            // 默认不勾：存预设与改当前配置是两件事，不该替用户静默改配置。
            e(SoulSwitch, {
              id: 'soul-apply-after-save',
              checked: applyAfterSave,
              labelText: t('personas.applyAfterSave'),
              hint: t('personas.applyAfterSaveHint'),
              onChange: (next) => setApplyAfterSave(next)
            }),
            e('div', { className: 'soul-modal-actions' },
              e(ui.Button, {
                onClick: () => { setShowSavePersona(false); setPersonaName(''); setPersonaArt(null); setArtError(null); setApplyAfterSave(false) }
              }, t('button.cancel')),
              e(ui.Button, {
                variant: 'primary',
                onClick: handleSavePersona,
                disabled: saving || !personaName.trim()
              }, saving ? t('button.saving') : t('personas.saveConfirm'))
            )
          )
        ),

        // ——「更新到预设」弹层（0.9.0-s）——
        // 列出可覆盖的自建预设，点一个即写入。不询问名字（名字已经定了）。
        showUpdatePersona && e('div', {
          className: 'soul-modal-mask',
          role: 'presentation',
          onClick: () => setShowUpdatePersona(false)
        },
          e('div', {
            className: 'soul-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('personas.updateTo'),
            onClick: (ev) => ev.stopPropagation()
          },
            e('div', { className: 'soul-modal-title' }, t('personas.updateTo')),
            editablePersonaNames.length === 0
              ? e('div', { className: 'soul-modal-note' }, t('personas.updateNone'))
              : e('div', { className: 'soul-update-list' },
                ...editablePersonaNames.map((name) => e('button', {
                  key: name,
                  type: 'button',
                  className: 'soul-update-item',
                  disabled: saving,
                  onClick: () => { void handleUpdatePersona(name) }
                },
                  e('span', { className: 'soul-update-name' }, labelOf(name)),
                  // 标出「当前生效」的那个：覆盖它之后 ★ 不会变（字段本来就一样），
                  // 覆盖别的预设会改变那个预设的内容 —— 用户该知道这一点。
                  name === activePersona && e('span', { className: 'soul-update-badge' }, t('personas.active'))
                ))
              ),
            e('div', { className: 'soul-modal-note' },
              e('div', null, t('personas.updateCovers')),
              e('div', { className: 'soul-modal-note-excl' }, t('personas.updateExcludes'))
            ),
            e('div', { className: 'soul-modal-actions' },
              e(ui.Button, {
                onClick: () => setShowUpdatePersona(false)
              }, t('button.cancel'))
            )
          )
        ),

        // ——「重置默认」二次确认弹层 ——
        //
        // 不可撤销的批量写入值得一道看得见的门槛。删除预设用的是「原地变字 + 5 秒超时」，
        // 这里改用弹层：那条动作只影响一个预设、且能从变更记录恢复；
        // 重置一次改光十几个字段，撤销要逐条点，代价不对等。
        showResetConfirm && e('div', {
          className: 'soul-modal-mask',
          role: 'presentation',
          onClick: () => setShowResetConfirm(false)
        },
          e('div', {
            className: 'soul-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('reset.confirmTitle'),
            onClick: (ev) => ev.stopPropagation()
          },
            e('div', { className: 'soul-modal-title' }, t('reset.confirmTitle')),
            e('div', { className: 'soul-modal-note' },
              e('div', null, t('reset.confirmBody')),
              // 预设库不在重置范围内 —— 不说清楚，用户会以为存过的人设也没了，
              // 于是either 不敢点，either 点完才发现「原来预设还在」。
              e('div', { className: 'soul-modal-note-excl' }, t('reset.confirmKeeps'))
            ),
            // 有未保存草稿时额外说一句：重置只动已保存的配置，草稿仍在表单里，
            // 此时点本区的保存会把草稿写回默认之上（这是用户自己的决定，但必须知道）。
            dirty && e('div', { className: 'soul-field-warn' }, t('reset.confirmDraft')),
            e('div', { className: 'soul-modal-actions' },
              e(ui.Button, {
                onClick: () => setShowResetConfirm(false)
              }, t('button.cancel')),
              e(ui.Button, {
                variant: 'outline',
                className: 'soul-button-danger soul-button-danger-armed',
                disabled: saving,
                onClick: () => { setShowResetConfirm(false); void handleReset() }
              }, t('reset.confirmButton'))
            )
          )
        ),

        dirty && !saving && e('div', { className: 'soul-status soul-dirty' }, t('status.unsaved')),

        // —— 内联结果提示（对齐宿主模型设置页的全局形态）——
        //
        // 查证（dsh-client-ui-settings-models/lib/client.js）：宿主设置页**从不使用
        // toast**（Toast 引用 = 0），成功与失败都是设置页内的**一行内联文字**：
        //   成功 → .savedNotice（state-success-primary 绿、12px/18px、role:status +
        //          aria-live:polite），位于标题/简介之后、分组列表之前；
        //   失败 → .error（state-error-primary 红、12px/18px、role:alert），
        //          就地出现在问题发生处（行内/卡片顶部），共 11 处使用。
        // 两者同字号同行高，仅红绿与 role 之差 —— 完全对称。
        //
        // 因此这里对称承载：绿字（成功）/ 红字（失败），同一位置、互斥显示
        // （失败压过成功 —— 用户要看到最新一次操作的结果）。两者都不自动消失：
        // 绿字在开始编辑（dirty）时清除，红字在下一次操作开始时被替换或清除。
        errorNotice && e('p', {
          className: 'soul-error-notice',
          role: 'alert'
        }, errorNotice),
        !errorNotice && savedNotice && e('p', {
          className: 'soul-saved-notice',
          role: 'status',
          'aria-live': 'polite'
        }, savedNotice)
      )
    }

    // -------------------------------------------------------------------------
    // 输入框光轨：组件
    // -------------------------------------------------------------------------

    // 设置页内的实时示例：与线上光轨共用同一渲染层、同一挂载点解析（resolveTrailMountPoint）
    // 与同一份 CSS，因此「示例所见」即「回复时所得」；颜色/速度/粗细随表单实时联动。
    //
    // 本组件**只在光轨开启时**被渲染（见调用处的 `trailEnabled &&` —— 那个开关是即时字段，
    // 直接读 store），所以它没有
    // 「关闭」这一态：此前它接了一个 `enabled` prop 并写了 off 分支，那是永不执行的死
    // 代码（且 `data-soul-trail="off"` 会连带影响 CSS 选择器），现在去掉。
    function SoulTrailPreview(props) {
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const hostRef = React.useRef(null)
      const anchorRef = React.useRef(null)

      React.useEffect(() => {
        const host = hostRef.current
        if (!host) return undefined
        // 与线上 SoulTrail 同一条路径：解析出的挂载点即示例内的零高度锚点 .soul-trail-anchor
        const mounted = mountTrailRing(host, resolveTrailMountPoint(host, anchorRef.current))
        // 环的内联样式以 display:none 起（见 mountTrailRing），必须显式显形一次
        mounted.setVisible(true)
        return () => mounted.unmount()
      }, [])

      return e('div', {
        ref: hostRef,
        className: 'soul-trail-preview',
        'data-soul-trail': 'on',
        'data-soul-trail-speed': props.speed || 'slow',
        'data-soul-trail-width': props.width || 'thin',
        style: { '--soul-trail-color': safeTrailColor(props.color) }
      },
        // 零高度挂载锚点（与 DSH composer 的 .overlayAnchor 同形态）：环挂在这里，见 resolveTrailMountPoint
        e('div', { ref: anchorRef, className: 'soul-trail-anchor', 'aria-hidden': 'true' }),
        e('span', { className: 'soul-trail-preview-text' }, t('trail.previewText'))
      )
    }

    // 开关前后对比：左「关」右「开」，两行都是真实渲染。
    //
    // **不复制一份预览专用样式**：开的一侧容器带 data-soul-run="on"，里面就是
    // [data-row-key^="session:"] + [data-state="ongoing"]，侧栏那四条规则会原样命中；
    // 关的一侧不加属性，于是什么都不发生 —— 这就是宿主原样的近似（环由本地骨架画成灰色）。
    // 颜色与速度从 props 来（本地色 + 当前档位），不读 :root —— 全局那份要等落盘，会慢半拍。
    // 生图提示词：把「尺寸 / 大小 / 风格 / 这个助手是什么」拼成一段给生图模型的话。
    //
    // 用英文：主流生图模型（MJ / DALL·E / Flux / 即梦）对英文提示理解更稳，
    // 而这段文字的读者是模型，不是用户 —— 界面上按钮的说明仍是本地语言。
    // 自定义指令可能两千字，这里只摘前 240 字：生图模型读不完长文，
    // 而且真正影响画面的通常是「做什么、什么气质」这几句。
    // 画风是**固定**的（内置插画全是 3D 拟人蓝鲸：圆润、光泽、浅蓝底、配道具），
    // 风格枚举只决定这只鲸鱼的**气质**。两张卡并排放时，「像同一个系列」靠前者，
    // 「性格不同」靠后者 —— 把画风也交给枚举，系列感立刻就散了。
    const ART_STYLE_HINTS = {
      professional: 'calm, composed and precise',
      casual: 'relaxed and friendly',
      humorous: 'playful and light-hearted',
      roast: 'confident with a sharp, slightly cheeky edge',
      efficient: 'focused and uncluttered'
    }

    function buildArtPromptText(input) {
      const style = ART_STYLE_HINTS[input && input.style] || ART_STYLE_HINTS.professional
      const summary = String((input && input.instructions) || '').replace(/\s+/g, ' ').trim().slice(0, 240)
      const name = String((input && input.name) || '').trim()
      return [
        'Square 1:1 illustration for an AI persona card, 1024 x 1024 px.',
        'Export as PNG, JPEG or WebP, under 1.5 MB.',
        '',
        'Subject: a cute 3D-rendered anthropomorphic blue whale — rounded body, glossy',
        'clay-like material, big friendly eyes, small fins, holding one or two props that',
        "suggest the persona's role (books, scroll, mug, gears, etc.).",
        'Art direction: soft studio lighting, smooth gradients, light blue background with a',
        'few subtle floating shapes; same visual family as the DeepSeek whale mascot.',
        'Palette: DeepSeek blue, white and soft sky blue.',
        'Mood: ' + style + '.',
        'Persona: ' + (name ? '"' + name + '"' : 'an AI assistant') + (summary ? ' — ' + summary : '') + '.',
        '',
        'Composition: single centered character, generous margins.',
        'No text, no watermark, no logo, no border.'
      ].join('\n')
    }

    function SoulRunPreview(props) {
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      // 颜色 / 速度**用传进来的值，不读 :root 上的全局变量**：全局那份是落盘之后
      // 才更新的（trailColor 还有 600ms 防抖），照它画会慢半拍 —— 拖动色板时
      // 输入框示例已经变色了，这里还是旧色。与 SoulTrailPreview 同一个口径。
      const style = {
        '--soul-trail-color': safeTrailColor(props.color),
        '--soul-run-duration': TRAIL_DURATIONS[props.speed] || TRAIL_DURATIONS.normal
      }
      const pane = (on) => e('div', { className: 'soul-run-preview-pane' },
        e('span', { className: 'soul-run-preview-caption' }, t(on ? 'runPreview.on' : 'runPreview.off')),
        e('div', {
          className: 'soul-run-preview-frame',
          // 写死 off / on：这一栏是**示意**，不读任何 state —— 上方开关怎么拨，
          // 对比图都保持「左关右开」。曾经用 undefined 表示关闭，虽然也不匹配规则的
          // "on"，但读代码的人会以为它随渲染状态变化；显式写出来就没有歧义。
          'data-soul-run': on ? 'on' : 'off'
        },
          e('div', {
            className: 'soul-run-preview-row',
            // 自身锚点，不是 data-row-key：后者会被 html 上的开关连带命中（见样式区注释）。
            'data-soul-run-row': on ? 'on' : 'off',
            'aria-hidden': 'true'
          },
            // 与宿主 StateDot 同构：一整圈 25% 的轨道 + 一段弧，弧长呼吸、整体自转
            // 1.5s 一圈。**必须自己动**：真实侧栏那圈转起来靠的是宿主的 CSS Modules 类，
            // 我们拿不到；对比图里不补这段，两边就会「真的一直转、示意的却僵着」。
            // 开的一侧仍会被我们的规则放大染色（尺寸 / 颜色 / 光晕），动画不受影响。
            e('svg', {
              className: 'soul-run-preview-ring',
              viewBox: '0 0 16 16',
              'data-state': 'ongoing',
              'aria-hidden': 'true',
              focusable: 'false'
            },
              e('circle', {
                className: 'soul-run-preview-track',
                cx: 8,
                cy: 8,
                r: 6
              }),
              e('circle', {
                className: 'soul-run-preview-arc',
                cx: 8,
                cy: 8,
                r: 6
              })
            ),
            e('span', { className: 'soul-run-preview-title' }, t('runPreview.title'))
          )
        )
      )
      return e('div', { className: 'soul-run-preview', style },
        pane(false),
        pane(true),
        e('div', { className: 'soul-run-preview-hint' }, t('runPreview.hint'))
      )
    }

    // 输入框光轨运行时：注册在 conversation.input.overlay（输入框卡片内部）。
    // 组件本身不渲染可见内容——它在最近的卡片上挂一层 SVG 环，
    // 并用会话运行态控制显隐。运行状态来自 DSH 标准 prop useSession
    // （SessionSnapshot.running，等价于 Agent 状态为 running）。
    function SoulTrail(props) {
      const useSession = props.useSession
      const useStore = props.useSoulController
      const running = typeof useSession === 'function'
        ? useSession((snapshot) => snapshot.running === true)
        : false
      const state = typeof useStore === 'function' ? useStore((snapshot) => snapshot) : null
      const anchorRef = React.useRef(null)
      const mountedRef = React.useRef(null)

      React.useEffect(() => {
        const anchor = anchorRef.current
        // 组件位于卡片内的 overlay 锚点中，closest 定位可避免全局查询误命中
        const card = anchor && typeof anchor.closest === 'function'
          ? anchor.closest('[data-composer-card]')
          : null
        if (!card) return undefined

        // 环挂到卡片内那个零高度的 overlay 锚点上（锚点高度写死为 0，环退回常规流
        // 也撑不动卡片）；退回卡片本身时仍由内联 position/contain 兜底，
        // 见渲染层「隔离不变量」注释
        const mountPoint = resolveTrailMountPoint(card, anchor)
        const mounted = mountTrailRing(card, mountPoint)
        mountedRef.current = { card, mounted }
        // 先置为隐藏：效果在首帧绘制后执行，先隐藏可避免挂载瞬间闪出一帧光轨
        card.setAttribute('data-soul-trail', 'off')
        mounted.setVisible(false)
        return () => {
          const current = mountedRef.current
          mountedRef.current = null
          if (!current) return
          current.mounted.unmount()
          current.card.removeAttribute('data-soul-trail')
          current.card.removeAttribute('data-soul-trail-speed')
          current.card.removeAttribute('data-soul-trail-width')
          current.card.style.removeProperty('--soul-trail-color')
        }
      }, [])

      // 显隐与外观同步：仅「Agent 回复中 + 光轨开关开启」时显示
      React.useEffect(() => {
        const current = mountedRef.current
        if (!current) return
        const { card, mounted } = current
        const enabled = state !== null && state.trailEnabled === true
        const visible = running && enabled
        card.setAttribute('data-soul-trail', visible ? 'on' : 'off')
        card.setAttribute('data-soul-trail-speed', (state && state.trailSpeed) || 'slow')
        card.setAttribute('data-soul-trail-width', (state && state.trailWidth) || 'thin')
        card.style.setProperty('--soul-trail-color', safeTrailColor(state && state.trailColor))
        mounted.setVisible(visible)
      }, [running, state])

      return e('span', { ref: anchorRef, hidden: true, 'aria-hidden': true })
    }

    // -------------------------------------------------------------------------
    // 插件装配
    // -------------------------------------------------------------------------

    const inject = ['slots', 'locale']

    function apply(ctx) {
      const controller = new SoulController()
      ctx.provide('soulController', controller)
      ctx.effect(() => () => {
        controller.dispose()
      }, 'dsh-soul: browser lifecycle')
      // 侧栏的「运行中」指示要跟光轨同色，但侧栏不在 React 树里，CSS 变量只能从
      // documentElement 上取。这里把配置里的 trailColor 投射上去；CSS 侧有 #679EFE
      // 兜底，宿主没有 document（纯 Node 测试）时直接跳过。
      ctx.effect(() => {
        if (typeof document === 'undefined' || !document.documentElement) return undefined
        const root = document.documentElement
        const sync = () => {
          const snapshot = controller.store.getSnapshot()
          const color = snapshot.trailColor
          if (typeof color === 'string' && color !== '') root.style.setProperty('--soul-trail-color', color)
          // 与输入框光轨同一个节拍：三档时长读同一张表，用户改快慢时侧栏跟着变。
          root.style.setProperty(
            '--soul-run-duration',
            TRAIL_DURATIONS[snapshot.trailSpeed] || TRAIL_DURATIONS.normal
          )
          // 开关本身也投射到 :root 属性上：侧栏不在 React 树里，只能用属性选择器控制。
          // 用属性而不是 class —— 与光轨的 data-soul-trail 同一套约定。
          root.dataset.soulRun = snapshot.runIndicatorEnabled === false ? 'off' : 'on'
          // 形状也投射成属性：CSS 按 [data-soul-run-shape="…"] 切换 mask 与动画。
          root.dataset.soulRunShape = RUN_SHAPE_VALUES.includes(snapshot.runIndicatorShape)
            ? snapshot.runIndicatorShape
            : 'arc'
        }
        sync()
        const off = typeof controller.store.subscribe === 'function' ? controller.store.subscribe(sync) : null
        return () => {
          if (typeof off === 'function') off()
          root.style.removeProperty('--soul-trail-color')
          root.style.removeProperty('--soul-run-duration')
          delete root.dataset.soulRun
          delete root.dataset.soulRunShape
        }
      }, 'dsh-soul: sidebar trail color')
      // 词典注册：**zh/en 一对，其余每门语言各自一个 effect**。
      //
      // 宿主对同一 (ns, locale) 第二次 register 会抛 "already has locale"，而且是
      // 「先全量校验、再写入」：一次调用里只要有一门语言重复，整次调用一条都不写。
      // 所以把 ru / ja 和 zh / en 塞进同一个 register 是危险的 —— 已装外部语言包
      // dsh-soul-ru-lang 的用户升级后会让中文用户也一起失去词典。
      //
      // 拆开之后失败域是「一门语言」：ru 撞车只丢 ru（谁先注册谁生效），zh / en / ja
      // 照常。注册失败只该让文案回退，绝不该让整个客户端 apply 抛错。
      const registerDicts = (dicts) => {
        try {
          return ctx.locale.register(NS, dicts)
        } catch (error) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[dsh-soul] locale.register 失败（界面文案回退为 key）:', error)
          }
          return () => {}
        }
      }
      // 词典注册：**一门语言一次 register，全部由这张表驱动**。
      //
      // 为什么不把 zh / en 合成一对：宿主 register 是「先全量校验、再写入」，一次调用里
      // 只要有一门重复，整次一条都不写。分开之后失败域就是一门 —— 哪门撞车只丢哪门，
      // 不会连累中文用户（zh / en 成对是 vendor 自己那份词典对象的构建期约定，不是运行时约束）。
      //
      // **新增语种必须同时加进这里** —— 只加词典不加表，那份词典永远不会被注册，
      // 界面会静默回退成英文（0.16.0 就这么漏过一次：es / fr / de / pt 四份词典都写好了，
      // 注册却只有 ru / ja）。现在由 verify-client 的 C125（静态）与 C135（装配后实际注册）兜住。
      const DICTS = { zh, en, ru, ja, es, fr, de, pt }
      for (const [locale, dict] of Object.entries(DICTS)) {
        ctx.effect(
          () => registerDicts({ [locale]: dict }),
          `dsh-soul: dictionaries (${locale})`
        )
      }

      // UI-локаль для отображаемых имён встроенных пресетов (t26): собственный snapshot
      // + подписка с teardown. Глобальных listener'ов не оставляем — отписка в cleanup.
      ctx.effect(() => {
        const face = ctx.locale
        if (!face || typeof face.getSnapshot !== 'function') return undefined
        uiLocaleStore.setSnapshot(face.getSnapshot())
        if (typeof face.subscribe !== 'function') return undefined
        const off = face.subscribe(() => uiLocaleStore.setSnapshot(face.getSnapshot()))
        return () => { off() }
      }, 'dsh-soul: ui locale snapshot')

      // —— 全局轮询：让**不打开设置页**时底栏也能跟上宿主侧的变化 ——
      //
      // 修掉的 bug：用户用 /soul confirm 确认人设变更后，宿主已写盘（配置文件正确），
      // 但底栏「个性化已启用 · 人设名」仍显示旧值。根因是三条刷新路径
      // （setInterval / focus / visibilitychange）**全部注册在 SoulSettings 组件内**，
      // 设置页没挂载时它们都不存在 ⇒ 底栏读的 store 无人刷新。
      //
      // 底栏（conversation.input.left）是常驻组件，它的数据链路不该依赖另一个
      // 组件的生命周期。放到装配层后：注册一次、全生命周期有效，且天然只有一份
      // 定时器（不会与设置页的重复 ⇒ 请求翻倍）。
      ctx.effect(() => {
        const refresh = () => {
          // 页面不可见时不轮询：后台标签页不必发请求
          if (document.visibilityState !== 'visible') return
          // 有未保存编辑时暂停（由设置页置位）—— 否则会把用户正在改的值拽回去
          if (!controller.canRefresh()) return
          void controller.loadConfig()
          void controller.loadPersonas()
          void controller.loadProposal()
          void controller.loadApprovalPolicy()
        }
        refresh()
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        const timer = setInterval(refresh, 2000)
        return () => {
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
          clearInterval(timer)
        }
      }, 'dsh-soul: global refresh polling')

      // —— 目录点选服务（0.8.1-d）——
      //
      // 用**动态** ctx.inject 拿 uiWorkspace，而不是把它写进上面的静态 inject 数组：
      // 静态数组里少一个服务，整个插件就不激活（设置页、人设卡、底栏一起消失）。
      // 目录选择器只是「能点一下就填路径」的便利，缺了它手输照常可用 ⇒ 必须可缺。
      // 服务到齐时写进模块级 directoryPicker，SoulBindings 的「选择目录…」才可见；
      // 调用失败（宿主 pickDirectory 抛错）时组件自行降级为手输，见 §7.5。
      ctx.inject(['uiWorkspace'], (scope) => {
        directoryPicker = scope.uiWorkspace
        // 同一服务的另一用途：会话跳转（见 workspaceService 的说明）
        workspaceService.attach(scope.uiWorkspace)
        scope.effect(() => () => {
          // 服务撤走 = 界面上不该再出现那个按钮（回调可能已被替换成新的 scope）
          if (directoryPicker === scope.uiWorkspace) directoryPicker = null
        }, 'dsh-soul: directory picker teardown')
      })

      // 暗色适配说明：原生 <select> 的弹出选项列表由浏览器按 color-scheme 渲染。
      // 宿主主题呈现器会把 html 的 color-scheme 与 body[data-ds-dark-theme] 随主题
      // 投影到 document（见 dsh-client-ui-layout ThemePresenter），因此这里用纯 CSS
      // 属性选择器跟随即可，无需 JS 监听；选项行另用主题变量显式着色兜底。

      // 导航 label / 图标替换用的翻译函数（bind 返回的函数在调用时读取当前语言）
      const navT = ctx.locale.bind(NS)

      // DSH 的设置导航图标是壳层硬编码的 id → 图标映射（见 ui-settings-general 的
      // navIcon()：account/models/agent-presets/plugins/archived-sessions，其余一律
      // 回退成设置齿轮），插件无法通过槽位声明自己的图标（settings.section 的选项
      // 只有 id / order / label）。因此改用 DOM 替换，把齿轮换成与插件图标同一套
      // 几何的「灵魂火花 + 光轨」（类似 dsh-better-sidebar 的方案）。
      const SOUL_NAV_MARKER = 'data-soul-settings-nav'
      const SOUL_ICON_MARKER = 'data-soul-icon-replaced'

      // 与 assets/icon.svg（插件图标）同源几何：同一条光轨与火花路径。
      // 客户端读不到文件系统，只能内联一份；verify-nav-icon.mjs 有断言核对二者的
      // 路径数据逐字一致，防止漂移。
      //
      // 与插件图标有两处**有意差异**，都是为了与设置导航里的兄弟栏目看齐：
      //   1) 颜色——插件图标是彩色渐变，而导航栏那一排图标全是单色线描（壳层
      //      navIcon() 生成的宿主机图标用 stroke="currentColor"）。这里同样用
      //      currentColor：既与邻居统一，又能自动跟随主题、选中态与禁用态，
      //      不必自己判断暗色模式。
      //   2) 显示窗口——icon.svg 用 `0 0 36 36`（图形含描边占 26.8 单位，留白适合
      //      列表里的大图标）。导航栏旁的宿主图标实测几乎满格——16px 下墨迹跨度
      //      14.25px（占 89%），所以沿用 36 网格会让这个小图标显得又小又轻。这里把
      //      窗口收紧到「同一个中心 (18,18)、边长 28.4」，让墨迹跨度落到 ~14px。
      //      数值是量出来的：预览探针把两种图标渲染到 canvas 逐像素统计。
      const NAV_ICON_VIEW_BOX = '3.8 3.8 28.4 28.4'
      const NAV_ICON_TRAIL_D = 'M18 6A12 12 0 1 1 6.72 22.1'
      const NAV_ICON_SPARK_D = 'M18 11.6C18.52 15.15 20.85 17.48 24.4 18C20.85 18.52 18.52 20.85 18 24.4C17.48 20.85 15.15 18.52 11.6 18C15.15 17.48 17.48 15.15 18 11.6Z'
      // 线宽按**显示后的像素**与邻居对齐：宿主图标是 16 网格 + 1.3 线宽，而我们
      // 的窗口是 28.4 单位宽、显示成 16px（缩放 16 ÷ 28.4 ≈ 0.5634），所以取
      // 1.3 ÷ 0.5634 ≈ 2.3。照搬 icon.svg 的 2.8 会让弧线比邻居粗一圈。
      const NAV_ICON_STROKE_WIDTH = '2.3'
      // 宿主按 size=16 渲染，宽高是 svg 的属性（不是 CSS）。万一将来改由 CSS 控制尺寸，
      // 我们也补一个 16——否则 svg 会退回 300×150 的默认尺寸，把导航栏撑坏。
      const NAV_ICON_FALLBACK_SIZE = '16'
      const SVG_NS = 'http://www.w3.org/2000/svg'

      /** 建一个 SVG 元素并铺上属性（避免 innerHTML，无需解析）。 */
      const svgNode = (name, attributes) => {
        const node = document.createElementNS(SVG_NS, name)
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
        return node
      }

      /**
       * 把导航按钮里宿主生成的齿轮图标改画成插件图标（单色版）。
       *
       * 只替换 <svg> 的内容与 viewBox，保留节点本身——宿主的 className
       * （…navIcon，flex:none）、width/height（size=16）与 aria-hidden 因此
       * 原样生效，不必自己复刻一套尺寸规则；只有宿主将来不给宽高时才补默认值。
       *
       * 宿主 svg 上挂着 fill="none" 与 stroke-width（medium 为 1.3），这两条会
       * 向下继承，所以每条 path 都写全自身样式：光轨只要描边，火花只要填充。
       * 颜色一律 currentColor，取到的是按钮文字色——与旁边几个图标同一个值。
       */
      const paintSoulNavIcon = (svg) => {
        svg.setAttribute('viewBox', NAV_ICON_VIEW_BOX)
        if (!svg.getAttribute('width')) svg.setAttribute('width', NAV_ICON_FALLBACK_SIZE)
        if (!svg.getAttribute('height')) svg.setAttribute('height', NAV_ICON_FALLBACK_SIZE)

        const trail = svgNode('path', {
          d: NAV_ICON_TRAIL_D,
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': NAV_ICON_STROKE_WIDTH,
          'stroke-linecap': 'round'
        })
        const spark = svgNode('path', {
          d: NAV_ICON_SPARK_D,
          fill: 'currentColor',
          stroke: 'none'
        })

        svg.replaceChildren(trail, spark)
      }

      const registerSettingsNavIcon = () => {
        let disposed = false
        // 改画前记下宿主 svg 的原始子节点：此前卸载时只清 marker 属性、不还原内容，
        // 于是禁用插件 / HMR 之后导航栏仍显示插件图标，直到壳层重建那个按钮。
        const originalIcons = new Map()

        const sync = () => {
          if (disposed) return

          const buttons = document.querySelectorAll('[role="dialog"] nav button')
          for (const button of buttons) {
            // 匹配本栏目导航按钮：label 由 locale 词典渲染，双语均需识别
            if (NAV_LABELS.has(button.textContent?.trim())) {
              button.setAttribute(SOUL_NAV_MARKER, '')

              // 检查是否已经替换过图标
              if (button.hasAttribute(SOUL_ICON_MARKER)) continue

              // 把宿主给未知 id 用的设置齿轮，改画成插件自身的图标
              const existingIcon = button.querySelector('svg')
              if (existingIcon) {
                // 标记已替换；React 重建按钮时标记随之消失，会重新画一次
                button.setAttribute(SOUL_ICON_MARKER, 'true')
                originalIcons.set(existingIcon, Array.from(existingIcon.childNodes))
                paintSoulNavIcon(existingIcon)
              }
            } else {
              button.removeAttribute(SOUL_NAV_MARKER)
            }
          }
        }

        // 首次同步：立刻试一次（插件可能在设置页已打开时才装载），
        // 再留一个短兜底给「面板还没挂载」的情况。
        //
        // 原来这里只有 `setTimeout(sync, 500)`：设置面板早在 50ms 内就渲染完了，
        // 用户先看到宿主那个设置齿轮，半秒后才被换成插件图标 —— 那一闪就是它。
        sync()
        let timer = setTimeout(sync, 120)
        // 最长等待：防抖只该合并「一连串变化」，不该被无限推迟 —— 会话流式输出时
        // body 每帧都在变，纯 100ms 防抖会让 sync 永远排不到（图标一直不替换）。
        const MAX_WAIT_MS = 600
        let pendingSince = 0

        // 监听 DOM 变化（只监听子节点添加，不监听所有变化）
        const observer = new MutationObserver(() => {
          // 设置面板刚挂载的那一帧：页面上还没有我们的标记（或 React 重建按钮把标记
          // 冲掉了），但导航按钮已经出现 —— 立刻重画，不等防抖。
          // 这一条把「先显示齿轮、再变成插件图标」的窗口压到同一帧。
          //
          // 判断分两步是为了不牺牲流式输出下的开销：没有 [role=dialog] nav 时
          // 直接落到下面的防抖，不会每来一帧就跑一次全量 sync。
          if (
            !document.querySelector(`[${SOUL_NAV_MARKER}]`) &&
            document.querySelector('[role="dialog"] nav button')
          ) {
            sync()
            return
          }
          // 防抖：每次变化都重置计时器，停止变化 100ms 后执行
          // （修复：此前新计时器未赋回 timer，clearTimeout 永远只清除首个 500ms
          // 计时器，防抖实际失效，每次 DOM 变化都会调度一次 sync）
          const now = Date.now()
          if (!pendingSince) pendingSince = now
          clearTimeout(timer)
          const waited = now - pendingSince
          timer = setTimeout(() => {
            pendingSince = 0
            sync()
          }, waited >= MAX_WAIT_MS ? 0 : 100)
        })

        observer.observe(document.body, {
          childList: true,
          subtree: true
        })

        return () => {
          disposed = true
          clearTimeout(timer)
          observer.disconnect()
          // 先还原图标内容，再清 marker：顺序反了会留下「无标记但已被改画」的节点
          for (const [svg, nodes] of originalIcons) {
            if (svg && typeof svg.replaceChildren === 'function') svg.replaceChildren(...nodes)
          }
          originalIcons.clear()
          document.querySelectorAll(`[${SOUL_NAV_MARKER}]`).forEach((element) => {
            element.removeAttribute(SOUL_NAV_MARKER)
          })
          document.querySelectorAll(`[${SOUL_ICON_MARKER}]`).forEach((element) => {
            element.removeAttribute(SOUL_ICON_MARKER)
          })
        }
      }

      // 注册图标替换效果
      ctx.effect(() => registerSettingsNavIcon(), 'dsh-soul: settings navigation icon')

      // 注册到输入框工具栏：宿主会把 input.left 放在「操作权限」控件之后。
      // conversation.input.left 是 scope:'session' 槽位 —— 宿主为它准备的标准 props
      // 里带 sessionId（ui-session 的 BUILTIN_SOURCE: props: ["sessionId"]）。
      //
      // 有了它，输入框下方的标签才能显示**当前会话**实际生效的人设与来源；
      // 否则只能读全局 store 的 activePersona，而那与模型真正拿到的人设可能不同。
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'soul-quick-toggle',
        order: 50,
        locale: NS,
        // ⚠️ inject 回调收到的是**位置参数** [sessionId]，不是 props 对象！
        //
        // 宿主契约（FactoryInjectParams）：
        //   scope 'session'      → [sessionId: SessionId]
        //   scope 'session-maybe'→ [sessionId: SessionId | undefined]
        //   scope 'root'         → []
        //
        // 这里曾写成 inject: (props) => ({ sessionId: props?.sessionId }) ——
        // props 实际是 sessionId **字符串**，props.sessionId 是 undefined，
        // 于是 sessionId 恒为 null，标签永远拿不到当前会话，
        // 层级标注（本会话覆盖 / 全局配置 / 工作区）**整块不显示**。
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
        })
      }, SoulQuickToggle))


      // 侧栏会话行 hover 面具按钮（0.9.0-ab）。
      //
      // conversation.session.header.actions 与 conversation.hero.options 都挂了
      // 同一人设标识 —— 侧栏是第三处：会话列表里不用点开就能看到每行是谁。
      //
      // 槽位：sidebar.workspaces.session.row.action（kind:'list' / scope:'root'）。
      //
      // ⚠️ sessionId 的来源与 session 槽位**不同**：renderer 的 runInject 对
      // inject 回调只传 [binding.key, actions] —— root 槽位没有 binding ⇒
      // inject 无参、拿不到任何东西。而这一槽位的 sessionId 是 **owner props**
      // （SessionRowOwnerProps: { sessionId, displayTitle }），由 renderer 的
      // guarded(entry, key, owner = ownerProps) 直接并入组件 props。
      // ⇒ inject 只负责注入 hooks；sessionId 由组件从 props.sessionId 读。

      // 侧栏面板图标（0.9.0-ac，0.9.0-ad 回滚重做）。
      //
      // ❌ 第一版教训：注册 id 'plugins'（复用宿主插件管理器的 cell id）——
      // 文档里 "reusing a shipped id puts you in THAT cell" 的真正含义是
      // **替换该单元**，不是"并存"。实测把插件管理器的图标顶没了（用户报：
      // "你把插件整没了"）。
      //
      // ✅ 现在：注册**自己的 id**（'soul-persona-panel'）。点击后宿主
      // selectPanel('soul-persona-panel') 会切到一个未注册的面板 ——
      // 宿主文档说这种情况 "preserves the current selection"（保持当前选择，
      // 不会白屏）。图标本身仍显示：它是 Soul 的入口标识，hover 有名字。
      //
      // 长期方案（未做）：注册独立 main 面板承载「预设库管理」，那时这个图标
      // 才有真正的落地页。需要把人设管理从会话语境拆出来 —— 独立的活。
      // ✅ 0.9.0-ap：独立 main 面板已就位，入口默认开启（注册在上一段）。

      // —— 侧栏「Soul 人设总览」面板（0.9.0-ap）——
      //
      // main 面板：key 必须与下面 sidebar.panellist 的 id 相同（宿主按 key 找面板）。
      // `main` 是 keyed 槽位、scope root —— 拿不到 sessionId，所以这里只做总览，
      // 改会话人设仍归会话内的「人设」tab。
      // 入口与面板**成对注册**：宿主不声明 sidebar.panellist 时两个都不注册 ——
      // 只注册 main 会留下一个没有入口的幽灵面板，只注册图标则点开无处可去
      // （0.9.0-ag 踩过：图标在、面板不在，点了保持当前选择，看起来像没反应）。
      ctx.slots.inject('sidebar.panellist', () => {
        // main 面板**常驻**：即便侧栏图标被关掉，设置页的「打开人设总览」按钮
        // 仍要靠 selectPanel(key) 打开它。若连面板一起注销，按钮会切到一个
        // 未注册的 key（宿主「保持当前选择」，等于点了没反应）。
        const panel = ctx.slots.register({
          name: 'main',
          key: 'soul-persona-panel',
          locale: NS,
          inject: () => ({
            hooks: {
              soulController: controller.store
            },
            controller
          })
        }, SoulOverview)

        // Issue #3：侧栏图标行**按配置动态注册/注销**。
        //
        // 为什么必须真的注销而不是让图标组件 return null：宿主 sidebar.panellist
        // 是 kind:'list'，宿主按**列表项 id** 生成侧栏按钮（renderSlot 的 only:id），
        // 只要注册项在，按钮和它占的位置就在 —— 隐藏内容释放不了空间。
        //
        // 订阅 controller.store：设置页保存后配置回写，这里实时增删，无需重启。
        let disposeRow = null
        const registerRow = () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'soul-persona-panel',
          order: 20,
          locale: NS,
          label: () => navT('nav.panelLabel'),
          inject: () => ({})
        }, SoulPanelIcon)

        const sync = () => {
          const on = controller.store.getSnapshot().showOverviewInSidebar === true
          if (on && disposeRow === null) {
            disposeRow = registerRow()
          } else if (!on && disposeRow !== null) {
            if (typeof disposeRow === 'function') disposeRow()
            disposeRow = null
          }
        }
        sync()
        const off = controller.store.subscribe(sync)

        return () => {
          off()
          if (disposeRow !== null && typeof disposeRow === 'function') disposeRow()
          if (typeof panel === 'function') panel()
        }
      })

      // 服务到了再让跳转按钮出现（没有这个服务的宿主上不画点不动的按钮）。
      // layout 服务：判断本面板是否正在显示（切回时自动重拉）
      ctx.inject(['layout'], (scoped) => {
        layoutService.attach(scoped.layout)
      })

      // sessions 服务：标题的快速通道（见 sessionsService 的说明）
      ctx.inject(['sessions'], (scoped) => {
        sessionsService.attach(scoped.sessions)
      })

      ctx.inject(['pluginNavigation'], (scoped) => {
        hostNavigation.attach({
          openBundle: (packageName) => { scoped.pluginNavigation.openBundle(packageName) }
        })
      })

      // 宿主 hover 信息卡里的「人设」一行（0.9.0-aj）。
      // 与行尾徽标共用 useSessionRowPersona：同一份数据、同一套降级规则。
      ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
        name: 'sidebar.session.row.hover',
        id: 'soul-persona',
        order: 50,
        locale: NS,
        inject: () => ({
          hooks: {
            soulController: controller.store
          },
          controller
        })
      }, SoulSessionPersonaHover))

      ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.row.action',
        id: 'soul-persona-badge',
        order: 300,
        locale: NS,
        inject: (owner) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          // 防御性兼容：宿主文档说 owner props 并入**组件** props；万一某版本把它
          // 交给 inject，这里也把 sessionId 透传过去（组件侧两路都读）。
          sessionId: owner && typeof owner === 'object' && typeof owner.sessionId === 'string'
            ? owner.sessionId
            : undefined
        })
      }, SoulSessionPersonaBadge))

      // 会话人设标签（第二处）：**新会话**那一行（输入框上方）。
      //
      // conversation.hero.options —— 宿主文档："Compact options right-aligned in the
      // New Session row after the workspace and preset controls; rendered only with a
      // Session." 正是用户画的红框位置：工作区 chip 与「创造模式」之后、右对齐。
      //
      // 与 header 那个（见下）是**同一个组件**（SoulSessionPersonaLabel）、读同一份
      // store 数据 —— 新会话时 hero 区显示这个，首轮对话后 hero 消失、header 出现，
      // 宿主本来就做了这个交接。
      ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
        name: 'conversation.hero.options',
        id: 'soul-persona-label-hero',
        order: 10,
        locale: NS,
        // scope:'session' 槽位 ⇒ inject 收**位置参数** [sessionId]（宿主契约
        // FactoryInjectParams），不是 props 对象。
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
        })
      }, SoulSessionPersonaLabel))

      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'soul-quote-dock',
        order: 30,
        locale: NS,
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
        })
      }, SoulQuoteDock))

      // 会话人设标签：挂到会话 header（标题旁，「创造模式」「费用明细」那一行）。
      //
      // 槽位是 kind:'list' / scope:'session'，可安全追加（宿主的 occupants：
      // agent-team(-20) / agent-preset(-10) / subagent-catalog(10) / job-list(20)）。
      // order: 30 排在它们之后 —— 标签在视觉上属于「补充信息」，
      // 不该插到「创造模式」和「费用明细」这些主动作之间。
      //
      // inject 收到的是**位置参数** [sessionId]（宿主契约 FactoryInjectParams：
      // scope 'session' → [sessionId: SessionId]），不是 props 对象。
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'soul-persona-label',
        order: 30,
        locale: NS,
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
        })
      }, SoulSessionPersonaLabel))

      // 输入框光轨：注册到输入框卡片内部的 overlay 槽位。
      // 组件不渲染可见内容——它按会话运行态在最近的输入框卡片上挂载/隐藏 SVG 环；
      // 同一份 soulController store 保证与设置页的开关、颜色实时一致。
      // 浮动引用按钮：挂在输入框 overlay 上（每个会话一个实例），
      // 组件本身 portal 到 document.body，所以不妨碍光轨、也不受输入框裁剪。
      ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay',
        id: 'soul-quote-float',
        order: 60,
        locale: NS,
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
        })
      }, SoulQuoteFloating))

      ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay',
        id: 'soul-trail',
        order: 50,
        inject: () => ({
          hooks: {
            soulController: controller.store
          }
        })
      }, SoulTrail))

      // 注册到设置页面（label 用 navT 实时解析；壳层在语言切换时会重新解析 label）
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'soul-settings',
        order: 50,
        label: () => navT('nav.label'),
        locale: NS,
        inject: () => ({
          hooks: {
            soulController: controller.store
          },
          controller
        })
      }, SoulSettings))

      // —— 变更记录主入口：插件详情页（0.8.1 双入口）——
      // 槽位 plugins.detail.section（list/root）：宿主在插件详情页自身内容下方
      // 为每个注册者渲染一个自定义区块；subject 形态与判据见 SoulHistorySection
      // 头注释（只服务 subject.pkg.name === 'dsh-soul' 的 bundle 详情页）。
      // 槽位不存在时 inject 静默不注册 ⇒ 由 verify-config 的源文本契约断言钉住槽位名。
      ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'soul-detail-history',
        order: 50,
        locale: NS,
        inject: () => ({
          hooks: {
            soulController: controller.store
          },
          controller
        })
      }, SoulHistorySection))

      // —— 会话「人设」tab（0.9.0-d）——
      //
      // 槽位 `conversation.view` 是**列表**槽位：宿主用 `slots.entries(...)` 动态枚举
      // 生成 tab 栏（与轨迹 / 上下文 / 编队同机制），所以注册后会自动出现，不需要改宿主。
      //
      // 唯一的入口价值在于它的 inject 签名是 `(sessionId) => props` —— 这是插件
      // 能拿到**当前会话 id** 的唯一正规途径（设置页的 slotInject 是空串，拿不到）。
      // 因此 sessionId 必须原样传给组件，不能只传 controller。
      //
      // order 排在宿主内置视图之后（对话 0 / 轨迹 10 / 上下文 20 / 编队 30 级），
      // 用 90 确保「人设」在最右，不打乱用户已经熟悉的顺序。
      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'soul-persona',
        order: 90,
        label: () => navT('session.tabLabel'),
        locale: NS,
        inject: (sessionId) => ({
          hooks: {
            soulController: controller.store
          },
          controller,
          sessionId: typeof sessionId === 'string' ? sessionId : null
        })
      }, SoulSessionPersona))

      // —— 工作区人设（0.9.0-e）——
      //
      // —— 人设总览入口：插件详情页最上方 ——
      //
      // order 30 排在工作区人设（40）/ 变更记录（50）/ 会话清理（60）之前：
      // 它是「去哪里看」的导航，比具体配置更靠前。
      ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'soul-detail-overview',
        order: 30,
        locale: NS,
        inject: () => ({})
      }, SoulOverviewEntry))

      // 注册到插件详情页：与变更记录同一槽位，宿主为每个注册者渲染一个区块。
      // 不与设置页放在一起的原因写在 SoulWorkspaces 头注释里（低频 + 需要空间）。
      ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'soul-detail-workspaces',
        order: 40, // 排在变更记录（50）之前：人设是"怎么配"，记录是"改过什么"
        locale: NS,
        inject: () => ({
          hooks: {
            soulController: controller.store
          },
          controller
        })
      }, SoulWorkspaces))

      // —— 会话覆盖清理（0.9.0-f）——
      // 同一槽位、order 60：排在变更记录之后（它是这三块里最低频的运维动作）。
      ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'soul-detail-sessions',
        order: 60,
        locale: NS,
        inject: () => ({
          hooks: {
            soulController: controller.store
          },
          controller
        })
      }, SoulSessions))

      // 初始配置的拉取已并入上面的全局轮询 —— 它的 refresh() 在注册时立即执行一次
      // （含 loadConfig + loadPersonas），这里再调一次就是同一次装配发两个相同请求。
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
