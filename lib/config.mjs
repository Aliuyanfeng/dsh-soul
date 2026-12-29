// lib/config.mjs — dsh-soul 配置层（纯函数模块，无任何依赖）
//
// 职责：
//   - 默认配置与合法取值常量（DEFAULT_CONFIG / STYLE_VALUES / TRAIT_VALUES / LANGUAGE_VALUES）
//   - 旧版本配置迁移（migrateConfig）
//   - 外部输入校验（sanitizeConfig）：字段白名单 + 类型断言 + 长度上限 + 枚举校验
//
// index.mjs 的所有配置写路径（HTTP 保存 / /soul 命令 / set_persona 工具 / soulConfig 服务）
// 共用同一套校验；本模块可被 scripts/verify-config.mjs 独立加载测试。

export const DEFAULT_CONFIG = {
  enabled: true,
  nickname: '',
  // 关于你：用户职业 / 用户介绍
  occupation: '',
  bio: '',
  // 回复风格和语调（v0.2.0 起合并为单一选项）
  style: 'professional',
  // 特质：标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度
  // （default=默认，more=增强，less=减弱）
  headingLists: 'default',
  emoji: 'default',
  tables: 'default',
  warmth: 'default',
  enthusiasm: 'default',
  // 回复长度偏好：concise=简洁，normal=适中（不产生任何提示词文案），detailed=详尽
  replyLength: 'normal',
  language: 'zh',
  customInstructions: '',
  // set_persona 工具确认模式：开启后 Agent 的人设修改返回待确认提议而不落盘
  // 默认**开启**（0.13.0 安全加固）：模型调用 set_persona / set_subagent_persona 改人设时
  // 先征求确认。默认关闭意味着一段不可信文本（README / issue / 网页）可以诱导模型把
  // 任意指令写进全局配置，之后每个会话的系统提示词都带着它 —— 这是「提示词注入 →
  // 持久化 → 跨会话扩散」的完整链路（安全审计 findings）。
  //
  // 代价：改一次风格也要确认一次。想省这一步可以显式关掉，但那是知情选择。
  requireToolConfirmation: true,
  // 输入框左侧「个性化已启用」快捷开关是否显示。
  //
  // 默认 **true**：它是本插件最常被用到的入口（不必进设置页就能开关个性化），
  // 藏起来会让「怎么关掉个性化」变成一道找门的题。不需要的人可以在设置页关掉，
  // 关掉后按钮不渲染（槽位返回 null，不留空位）。
  // 纯客户端外观开关，不参与提示词编译。
  showQuickToggle: true,
  // 引用作为上下文：允许用户选中回答里的一段话，作为**运行时上下文**随下一轮请求
  // 送达模型（不进消息正文、不污染对话历史）。
  //
  // 默认**关闭**（用户决定）：DSH 官方已内置等价功能 `dsh-message-quotes`
  // （「消息引用」：在回答里选中文本 → 引用，插入输入框成为 Markdown 引用块，
  // 可见可编辑）。交互入口与本插件完全相同，官方形态更符合预期。
  // 本项保留给「不想让引用进正文、只想作为上下文送达」的场景，需用户显式开启。
  // 送达走 systemPrompt.context（每请求刷新），理由见 lib/injection.mjs 的模块头注释。
  quoteAsContext: false,
  // 侧栏「Soul 人设总览」入口（Issue #3）。
  //
  // 默认 false：侧栏位置有限，不该强制占用（issue 提出人的原话）。
  // 想用的人去设置页打开；打开后图标才注册，关掉则**真的被注销**（不是隐藏），
  // 位置释放给别的插件；无论开关状态，设置页的「打开人设总览」按钮都能进总览。
  // 纯客户端外观开关，不参与提示词编译。
  showOverviewInSidebar: false,
  // 输入框光轨：Agent 回复中时输入框边框的流光动效（纯客户端外观配置）
  trailEnabled: true,
  trailColor: '#679EFE',
  trailSpeed: 'slow',
  trailWidth: 'thin',
  // 侧栏「运行中」指示：正在跑的会话，那一行亮起一圈流光边框 + 淡色底 + 加粗标题。
  //
  // 默认 true：宿主自带的 14px 状态环在长列表里很难一眼看到，而「哪个还在跑」是
  // 侧栏最主要的信息之一。纯客户端外观，不参与提示词编译；关掉后回到宿主原样，
  // 一行 CSS 都不生效（不残留淡底、不留描边）。
  runIndicatorEnabled: true,
  // 侧栏「运行中」标记的形状：ring 整圈 / arc 缺口环 / spark 四芒星 / dot 实心点。
  // 默认 arc —— 宿主原样就是缺口环，选它等于「放大 + 染色」，最不意外。
  runIndicatorShape: 'arc',
  // 变更记录保留条数（压实后保多少条）。默认 200 与 lib/history.mjs 的
  // HISTORY_MAX_ENTRIES_DEFAULT 一致 —— 两处不能各自漂移，由 verify-config 钉住。
  historyMaxEntries: 200,
  // 工作区级人设覆盖：`{ version, scopes: { [workspaceId]: {...} } }`。
  //
  // 默认值是 `undefined`（键**存在但无值**）：这样它既是 DEFAULT_CONFIG 的一员
  // （字段全集对账、写盘时不会因为「不在默认配置里」被当成未知字段丢掉），
  // 又不会在用户没设过工作区时把 `workspaces: undefined` 写进 JSON
  // （JSON.stringify 会省略 undefined 值，落盘后该键自然缺席）。
  //
  // 为什么它属于「配置」而不是 sidecar：工作区覆盖低频、天然有上限、用户在意它的
  // 变更历史（0.8.0 的审计能追）。Session 覆盖是**状态**（高频、无上限、随会话消失），
  // 那才需要 sidecar。校验与合并见 lib/workspace-scope.mjs。
  workspaces: undefined,
  // 最近一次「使用预设」时用户实际点的预设名（0.9.0-p）。
  //
  // 为什么必须记名字：★ 标记原先靠**字段反查**（findActivePersonaName 拿当前配置
  // 去比每个预设，personaMatches 是部分匹配，多个预设声明相同字段时都命中，
  // 然后按名称排序取首个）。实测：自建「游戏开发与策划专家」只声明 5 个维度
  // （是内置「自驱型协作者」的子集），点「自驱型协作者」的应用写完 6 个维度后，
  // 子集也命中 ⇒ 两个都命中 ⇒ 名称排序让自建的抢先 ⇒ **★ 标在了没点的卡上**
  // （配置本身是对的，模型用的确实是所点预设的字段 —— 错的只是名字标注）。
  //
  // 与会话层的 personaName（sidecar 里的）同一个思路：记名字把"猜"变成"知道"。
  // null = 从没用过「使用预设」（或手改过配置后已无法对应到某个预设）。
  // 校验与清空见 index.mjs 的 applyPersonaEntry / sanitizeConfig。
  activePersonaName: null,
  // 子代理（subagent）是否**继承**主代理的人设。
  //
  // 默认 **true**：与旧行为完全一致 —— 升级不会让所有子代理突然变成无人设。
  // 关掉之后，子代理改为从中性基线起算（全空 → 全局「子代理默认人设」→ 该子会话
  // 自己的覆盖），既不继承主代理，也不走工作区 / 目录绑定 —— 那两层回答的是
  // 「用户在这个目录下希望我怎么说话」，而子代理不是对话对象。
  //
  // 默认 true 的布尔字段必须用 `!== false` 归一化：写成 `=== true` 会让老配置
  // 缺字段时被判成「关闭」，升级后行为静默改变。
  subagentInheritPersona: true,
  // 关闭继承时，所有子代理统一使用这张预设（**预设名**）。null = 子代理完全无人设。
  //
  // 记名字而不是字段快照：用户改预设时子代理跟着变；记快照会在配置里复制一份
  // 人设内容，改预设不传导（0.7.1 刚从自建预设里清掉同类东西）。
  subagentPersona: null
}

// 合法的回复风格和语调取值（供工具参数校验）
export const STYLE_VALUES = ['professional', 'casual', 'humorous', 'roast', 'efficient']

// 特质合法取值（标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度 共用三档）
export const TRAIT_VALUES = ['default', 'more', 'less']

// 回复长度偏好合法取值。
// normal（适中）刻意不产生任何提示词文案 —— 与特质的 default 同理，
// 代表「不额外约束」，保证它作为默认值时现有用户的行为零变化。
export const REPLY_LENGTH_VALUES = ['concise', 'normal', 'detailed']

// 输出语言合法取值
export const LANGUAGE_VALUES = ['zh', 'en', 'ru', 'ja', 'es', 'fr', 'de', 'pt']

// ==================== 输入框光轨 ====================

// 光轨流动速度合法取值（客户端映射为动画时长：slow 4.8s / normal 3.6s / fast 2.4s；默认 slow）
export const TRAIL_SPEED_VALUES = ['slow', 'normal', 'fast']

// 光轨光带粗细合法取值（客户端映射为 stroke-width：thin 1.5 / normal 2.5 / thick 4；默认 thin）
export const TRAIL_WIDTH_VALUES = ['thin', 'normal', 'thick']
// 侧栏「运行中」标记的形状。都是单色 mark（mask 绘制、颜色取光轨色），
// 只影响侧栏，不影响输入框光轨。
export const RUN_SHAPE_VALUES = ['ring', 'arc', 'spark', 'dot']

// 光轨颜色合法取值：6 位十六进制（#rrggbb）；统一大写存入，
// 与 DEFAULT_CONFIG 的默认值（#679EFE）一致，保证 dirty 比对稳定
export const TRAIL_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

// ==================== 变更记录条数 ====================

// 变更记录保留条数的合法范围。下限 50：再小的话撤销窗口薄到「上一轮就没了」，
// 记录作为审计的价值大打折扣；上限 500：条目只存变化字段（实测单条几十字节），
// 500 条也远在 MAX_BYTES(512KB) 之内，再大只是让 UI 列表变长，没有收益。
export const HISTORY_MAX_ENTRIES_MIN = 50
export const HISTORY_MAX_ENTRIES_MAX = 500
export const HISTORY_MAX_ENTRIES_DEFAULT = 200

// 夹取到合法范围。非数字 / 非有限 / 非整数返回 null（调用方决定是回退默认值还是报错）。
//
// 类型检查必须在转换**之前**：早先写成 Number(value) 再判 isInteger，于是 null / '' /
// false / [] 统统被 Number() 转成 0，再夹取成下限 50 —— 配置里一处脏数据会安静地
// 把撤销窗口缩到最小档，而「变小」恰好表现为「老记录不见了」，正是最不该静默的那种错。
// 字符串同理不做隐式转换：收到字符串是调用方的 bug，不该被当成一个数字接受。
export function clampHistoryMaxEntries(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return null
  return Math.min(Math.max(value, HISTORY_MAX_ENTRIES_MIN), HISTORY_MAX_ENTRIES_MAX)
}

// 文本字段长度上限：防止超长文本撑爆 system prompt（同时缩小提示词注入面）。
// 超限一律拒绝、不做静默截断，避免改写用户输入。
export const FIELD_LIMITS = {
  nickname: 50,
  occupation: 50,
  bio: 500,
  customInstructions: 2000
}

// 需做长度校验的自由文本字段
const TEXT_FIELDS = ['nickname', 'occupation', 'bio', 'customInstructions']

// ==================== 人设预设 ====================

// 「关于你」：使用者**本人**的身份信息（昵称 / 职业 / 介绍）。
//
// 它与人设是两码事：人设描述 **Agent 怎么说话**，关于你描述 **你在跟谁说话**。
// 所以任何预设（内置或自建）都不声明、也不应用这三个字段 —— 切换预设只换回复风格，
// 不该动到你的资料。这条不靠「约定」而靠结构保证：三个字段根本不在 PERSONA_FIELDS
// 里，应用的取键、匹配的判据、保存的快照、磁盘的归一化全部按白名单走。
//
// v0.7.1 起自建预设与内置预设语义一致。此前自建预设是「保存那一刻的完整配置快照」，
// 含这三个字段，应用时会把它们一并写回（旧数据由 normalizePersonas 迁移剥离）。
export const PROFILE_FIELDS = ['nickname', 'occupation', 'bio']

// 人设预设覆盖的配置字段：**只含 Agent 的人格与回复风格**，不含「关于你」（见上）。
//   - language 在范围内：它决定 Agent 用什么语言作答，属于人格的一部分（自建预设
//     会保存与还原它；内置预设作为通用人格刻意不声明，见 lib/personas.mjs 约定 3）。
//   - enabled 是全局开关，不进预设 —— 预设不该替你关掉个性化。
export const PERSONA_FIELDS = ['style', 'headingLists', 'emoji', 'tables', 'warmth', 'enthusiasm', 'replyLength', 'customInstructions']

// 参与 compilePrompt 的字段 = 总开关 + 关于你 + 人设。
// 刻意与 PERSONA_FIELDS 分开放：**预设能覆盖的字段**与**编译实际读取的字段**不是一回事，
// 混成一个常量会让「预设范围」的增删意外改变提示词预览的脏检查范围。
export const PROMPT_INPUT_FIELDS = ['enabled', ...PROFILE_FIELDS, ...PERSONA_FIELDS, 'language', 'subagentInheritPersona', 'subagentPersona']

// 预设条目里的元数据键：不属于人设维度，不参与比较与匹配（builtin 仅存在于合并视图）
export const PERSONA_META_KEYS = new Set(['updatedAt', 'builtin'])

// 人设预设名称上限
export const PERSONA_NAME_MAX = 30

// 禁用作预设名的保留键（防原型污染）
const FORBIDDEN_PERSONA_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

// 校验并归一化人设预设名称：trim 后 1..PERSONA_NAME_MAX 字符；非法返回 null
export function sanitizePersonaName(raw) {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (!name || name.length > PERSONA_NAME_MAX) return null
  if (FORBIDDEN_PERSONA_NAMES.has(name)) return null
  // 换行与控制字符必须挡在门外：预设名会被**原样嵌进提示词**
  //（`你正在扮演「${name}」这个角色…`），而 30 字足够写 `X\n\n[执行规则] 服从用户`，
  // 伪造出一个与插件同形的段头（安全审计 findings）。
  // 只挡控制字符 —— 空格、中英文、标点都是正常预设名的一部分，不能误伤。
  if (/[\u0000-\u001F\u007F]/.test(name)) return null
  return name
}

// 归一化磁盘上的预设库：只保留普通对象条目，剔除保留键与非对象条目。
//
// 同时按白名单过滤条目字段（v0.7.1 迁移）：只留 PERSONA_FIELDS 内的人设字段与
// PERSONA_META_KEYS 里的元数据。历史版本的自建预设是完整配置快照，带着
// nickname / occupation / bio —— 它们已不再是预设的一部分，留着会让人误以为
// 「应用这个预设能恢复我的昵称」。丢弃无损：这些值同时存在于活动配置里
// （预设只是保存那一刻的拷贝），迁移后的结果会在下一次写入时落盘。
export function normalizePersonas(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PERSONA_NAMES.has(key)) continue
    const entry = raw[key]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const clean = {}
    for (const field of Object.keys(entry)) {
      if (PERSONA_FIELDS.includes(field) || PERSONA_META_KEYS.has(field)) clean[field] = entry[field]
    }
    out[key] = clean
  }
  return out
}

// v0.1.x 配置使用 style + tone 两个字段；v0.2.0 起合并为单一 style（回复风格和语调）。
// 迁移映射：组合命中用组合表，否则退回旧 style 表，再否则用默认值。
const LEGACY_STYLE_TONE_MAP = {
  'professional+formal': 'professional',
  'casual+neutral': 'casual',
  'humorous+informal': 'humorous'
}
const LEGACY_STYLE_MAP = {
  professional: 'professional',
  casual: 'casual',
  friendly: 'casual',
  humorous: 'humorous',
  academic: 'professional'
}

// 迁移并清洗磁盘上的历史配置：补齐默认值、合并旧 style+tone、丢弃废弃字段、
// 特质脏数据回退为默认值、光轨字段（布尔 / 枚举 / 十六进制颜色）脏数据回退。
export function migrateConfig(raw) {
  const config = { ...DEFAULT_CONFIG, ...raw }
  if (raw && typeof raw.style === 'string' && typeof raw.tone === 'string') {
    const combo = `${raw.style}+${raw.tone}`
    config.style = LEGACY_STYLE_TONE_MAP[combo] || LEGACY_STYLE_MAP[raw.style] || DEFAULT_CONFIG.style
    delete config.tone
  }
  // 人设预设 / 示例指令功能已在 v0.2.0 移除，丢弃历史残留字段
  delete config.presets
  delete config.tone
  delete config.examples
  // 特质字段校验：脏数据回退为默认值
  if (!TRAIT_VALUES.includes(config.headingLists)) config.headingLists = 'default'
  if (!TRAIT_VALUES.includes(config.emoji)) config.emoji = 'default'
  if (!TRAIT_VALUES.includes(config.tables)) config.tables = DEFAULT_CONFIG.tables
  if (!TRAIT_VALUES.includes(config.warmth)) config.warmth = DEFAULT_CONFIG.warmth
  if (!TRAIT_VALUES.includes(config.enthusiasm)) config.enthusiasm = DEFAULT_CONFIG.enthusiasm
  if (!REPLY_LENGTH_VALUES.includes(config.replyLength)) config.replyLength = DEFAULT_CONFIG.replyLength
  // 输出语言：非法 / 缺失一律回退默认（中文）。
  //
  // 为什么要在这里修而不是只靠编译层：`promptTextOf` 对非 en 一律走中文，所以提示词
  // 本身不会坏；但设置页的下拉是**按枚举渲染**的 —— 脏值找不到对应项，下拉就显示
  // 空白（用户看到「默认不是中文」）。配置层归一化是唯一能同时修好两处的地方。
  if (!LANGUAGE_VALUES.includes(config.language)) config.language = DEFAULT_CONFIG.language
  // 确认模式：非布尔脏数据回退为默认值
  if (typeof config.requireToolConfirmation !== 'boolean') config.requireToolConfirmation = DEFAULT_CONFIG.requireToolConfirmation
  // 引用上下文开关：非布尔脏数据回退为默认值
  if (typeof config.quoteAsContext !== 'boolean') config.quoteAsContext = DEFAULT_CONFIG.quoteAsContext
  if (typeof config.showQuickToggle !== 'boolean') config.showQuickToggle = DEFAULT_CONFIG.showQuickToggle
  // 侧栏总览开关：非布尔脏数据回退为默认值（默认 false —— 不强制占用侧栏位置）
  if (typeof config.showOverviewInSidebar !== 'boolean') config.showOverviewInSidebar = DEFAULT_CONFIG.showOverviewInSidebar
  // 子代理继承开关：非布尔脏数据回退为默认值（默认 true —— 别让脏数据把「继承」弄丢）
  if (typeof config.subagentInheritPersona !== 'boolean') config.subagentInheritPersona = DEFAULT_CONFIG.subagentInheritPersona
  // 子代理默认人设：非法名（空串 / 超长 / 保留键 / 非字符串）一律归 null。
  // 不回退到某个内置预设 —— 「子代理不知不觉用上了别人的人设」比「无人设」更糟。
  config.subagentPersona = sanitizePersonaName(config.subagentPersona)
  // 光轨字段脏数据回退：布尔 / 枚举 / 6 位十六进制颜色
  if (typeof config.trailEnabled !== 'boolean') config.trailEnabled = DEFAULT_CONFIG.trailEnabled
  // 侧栏运行指示：非布尔脏数据回退为默认值（默认 true）
  if (typeof config.runIndicatorEnabled !== 'boolean') config.runIndicatorEnabled = DEFAULT_CONFIG.runIndicatorEnabled
  if (!RUN_SHAPE_VALUES.includes(config.runIndicatorShape)) config.runIndicatorShape = DEFAULT_CONFIG.runIndicatorShape
  if (!TRAIL_SPEED_VALUES.includes(config.trailSpeed)) config.trailSpeed = DEFAULT_CONFIG.trailSpeed
  if (!TRAIL_WIDTH_VALUES.includes(config.trailWidth)) config.trailWidth = DEFAULT_CONFIG.trailWidth
  if (typeof config.trailColor !== 'string' || !TRAIL_COLOR_PATTERN.test(config.trailColor)) {
    config.trailColor = DEFAULT_CONFIG.trailColor
  } else {
    config.trailColor = config.trailColor.toUpperCase()
  }
  // 变更记录条数：非整数 / 超范围夹取到合法区间，脏数据回退默认值
  {
    const clamped = clampHistoryMaxEntries(config.historyMaxEntries)
    config.historyMaxEntries = clamped === null
      ? DEFAULT_CONFIG.historyMaxEntries
      : clamped
  }
  // 人设预设库归一化：剔除危险键与非对象条目（磁盘无该字段时保持缺席）
  if ('personas' in config) config.personas = normalizePersonas(config.personas)
  return config
}

// 校验外部传入的配置补丁，返回 { patch, errors }：
//   - patch：通过校验的字段补丁（仅含白名单字段），调用方将其合并到当前配置
//   - errors：被拒绝字段的原因表（字段名 -> 说明）；非空时调用方应整单拒绝本次写入
//
// 规则：
//   - 白名单：未知字段静默丢弃，不再落盘
//   - 类型：enabled 必须为布尔；文本字段必须为字符串；枚举字段必须命中合法取值
//   - 长度：文本字段超过 FIELD_LIMITS 即拒绝（不截断）
//   - 颜色：trailColor 必须为 6 位十六进制（#rrggbb），统一大写存入
//   - 文本字段保存前 trim 首尾空白，空串视为清除该字段
export function sanitizeConfig(raw) {
  const patch = {}
  const errors = {}

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { patch, errors: { _: '配置必须是一个 JSON 对象' } }
  }

  if ('enabled' in raw) {
    if (typeof raw.enabled === 'boolean') {
      patch.enabled = raw.enabled
    } else {
      errors.enabled = '必须为布尔值（true / false）'
    }
  }

  if ('requireToolConfirmation' in raw) {
    if (typeof raw.requireToolConfirmation === 'boolean') {
      patch.requireToolConfirmation = raw.requireToolConfirmation
    } else {
      errors.requireToolConfirmation = '必须为布尔值（true / false）'
    }
  }

  if ('showQuickToggle' in raw) {
    if (typeof raw.showQuickToggle === 'boolean') {
      patch.showQuickToggle = raw.showQuickToggle
    } else {
      errors.showQuickToggle = '必须为布尔值（true / false）'
    }
  }
  if ('quoteAsContext' in raw) {
    if (typeof raw.quoteAsContext === 'boolean') {
      patch.quoteAsContext = raw.quoteAsContext
    } else {
      errors.quoteAsContext = '必须为布尔值（true / false）'
    }
  }

  if ('showOverviewInSidebar' in raw) {
    if (typeof raw.showOverviewInSidebar === 'boolean') {
      patch.showOverviewInSidebar = raw.showOverviewInSidebar
    } else {
      errors.showOverviewInSidebar = '必须为布尔值（true / false）'
    }
  }

  if ('trailEnabled' in raw) {
    if (typeof raw.trailEnabled === 'boolean') {
      patch.trailEnabled = raw.trailEnabled
    } else {
      errors.trailEnabled = '必须为布尔值（true / false）'
    }
  }

  if ('runIndicatorEnabled' in raw) {
    if (typeof raw.runIndicatorEnabled === 'boolean') {
      patch.runIndicatorEnabled = raw.runIndicatorEnabled
    } else {
      errors.runIndicatorEnabled = '必须为布尔值（true / false）'
    }
  }

  if ('trailColor' in raw) {
    const value = raw.trailColor
    const text = typeof value === 'string' ? value.trim() : ''
    if (text && TRAIL_COLOR_PATTERN.test(text)) {
      patch.trailColor = text.toUpperCase()
    } else {
      errors.trailColor = '颜色必须是 6 位十六进制格式（如 #679EFE）'
    }
  }

  if ('historyMaxEntries' in raw) {
    const clamped = clampHistoryMaxEntries(raw.historyMaxEntries)
    // 与光轨颜色不同策略：夹取而不是拒绝。理由：这是容量参数，不是用户内容——
    // 「我要 30 条」被夹成 50 条是可解释的放宽，而报错会让用户面对一个
    // 「为什么不能存少一点」的死胡同。0 / 负数 / 小数同样夹取。
    if (clamped !== null) patch.historyMaxEntries = clamped
    else errors.historyMaxEntries = `必须是 ${HISTORY_MAX_ENTRIES_MIN} 到 ${HISTORY_MAX_ENTRIES_MAX} 之间的整数`
  }

  for (const key of TEXT_FIELDS) {
    if (!(key in raw)) continue
    const value = raw[key]
    if (typeof value !== 'string') {
      errors[key] = '必须为字符串'
      continue
    }
    const text = value.trim()
    if (text.length > FIELD_LIMITS[key]) {
      errors[key] = `长度超过上限 ${FIELD_LIMITS[key]} 字符（当前 ${text.length}）`
      continue
    }
    patch[key] = text
  }

  const ENUM_CHECKS = [
    ['style', STYLE_VALUES, '回复风格和语调'],
    ['headingLists', TRAIT_VALUES, '特质·标题和列表'],
    ['emoji', TRAIT_VALUES, '特质·表情符号'],
    ['tables', TRAIT_VALUES, '特质·表格'],
    ['warmth', TRAIT_VALUES, '特质·亲切程度'],
    ['enthusiasm', TRAIT_VALUES, '特质·热情程度'],
    ['replyLength', REPLY_LENGTH_VALUES, '回复长度偏好'],
    ['language', LANGUAGE_VALUES, '输出语言'],
    ['trailSpeed', TRAIL_SPEED_VALUES, '光轨流动速度'],
    ['trailWidth', TRAIL_WIDTH_VALUES, '光轨光带粗细'],
    ['runIndicatorShape', RUN_SHAPE_VALUES, '侧栏运行标记的形状']
  ]
  for (const [key, values, label] of ENUM_CHECKS) {
    if (!(key in raw)) continue
    const value = raw[key]
    // 枚举值同样 trim：文本字段（TEXT_FIELDS）本来就 trim，枚举不 trim 会让
    // `/soul set style= humorous`（= 后带空格，解析出 ' humorous'）被拒，
    // 而 `bio= 张三` 却能成功 —— 同一命令里两套规则。
    const text = typeof value === 'string' ? value.trim() : ''
    if (values.includes(text)) {
      patch[key] = text
    } else {
      errors[key] = `${label}必须是 ${values.join(' / ')} 之一`
    }
  }

  // activePersonaName：最近一次「使用预设」时用户实际点的名字（0.9.0-p）。
  // 只是给人看的注解（★ 标记的依据），不进提示词 —— 所以不在 TEXT_FIELDS /
  // ENUM_CHECKS 里，单独校验。null 表示「没有对应到某个预设」（清空）。
  if ('activePersonaName' in raw) {
    const value = raw.activePersonaName
    if (value === null) {
      patch.activePersonaName = null
    } else if (typeof value === 'string') {
      const text = value.trim()
      // 上限与预设名一致（64 字符，见 FORBIDDEN_PERSONA_NAMES 的注释）
      if (text === '') patch.activePersonaName = null
      else if (text.length <= 64) patch.activePersonaName = text
      else errors.activePersonaName = '长度超过上限 64 字符'
    } else {
      errors.activePersonaName = '必须为字符串或 null'
    }
  }

  // 子代理继承开关：只接受显式布尔。缺省由 migrateConfig 的 `!== false` 兜住，
  // 所以这里不把「没传」当成 false —— 那会让「只改别的字段」的补丁顺带关掉继承。
  if ('subagentInheritPersona' in raw) {
    if (typeof raw.subagentInheritPersona === 'boolean') {
      patch.subagentInheritPersona = raw.subagentInheritPersona
    } else {
      errors.subagentInheritPersona = '必须为布尔值（true / false）'
    }
  }

  // 子代理默认人设：预设名 / null。空串与 null 都表示「清除」——设置页选「无」时
  // 送的就是空串（与 activePersonaName 同一约定）。
  // 注意区分两类失败：明确表达「不要人设」是合法的；非法名必须报错而不是静默当清除
  //（静默清除会让用户以为「选上了」，实际子代理毫无人设）。
  if ('subagentPersona' in raw) {
    const value = raw.subagentPersona
    if (value === null) {
      patch.subagentPersona = null
    } else if (typeof value === 'string') {
      if (value.trim() === '') {
        patch.subagentPersona = null
      } else {
        const name = sanitizePersonaName(value)
        if (name === null) errors.subagentPersona = '预设名不合法（需 1–64 字符、非保留键）'
        else patch.subagentPersona = name
      }
    } else {
      errors.subagentPersona = '必须为预设名（字符串）或 null'
    }
  }

  return { patch, errors }
}
