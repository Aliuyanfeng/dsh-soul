// index.mjs — dsh-soul host 入口
//
// 提示词结构：
//   - 身份（自定义指令 → [角色设定]）
//   - 用户背景（「关于你」→ [用户背景]）
//   - 行为（风格/特质/输出语言 → [回复风格]）
//   - 执行规则（[执行规则]）
// 固定文案按 config.language 提供：zh / en —— 本文件的 PROMPT_TEXT 文案表；
// ru / ja —— 独立模块 lib/prompt-ru.mjs / lib/prompt-ja.mjs（fork，见下方 import 处的说明）。
//
// 功能：
//   - 支持自定义 Agent 回复风格和语调
//   - 支持用户昵称，回复时使用昵称称呼
//   - 保存用户配置到文件系统
//   - 提供 HTTP API 供客户端调用
//   - 注册斜杠命令 /soul 查看当前配置
//   - 注入系统提示词到 Agent
//   - 配置写入统一走写队列，返回 changed（有无实际变更）与 promptChanged（是否需要刷新提示词并注入会话）

import { join, dirname } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import {
  MAX_ART_BODY_BYTES,
  MAX_ART_BYTES,
  USER_ART_EXT,
  artKeyOf,
  sniffImageMime
} from './lib/persona-art.mjs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  DEFAULT_CONFIG,
  STYLE_VALUES,
  TRAIT_VALUES,
  REPLY_LENGTH_VALUES,
  LANGUAGE_VALUES,
  PERSONA_FIELDS,
  PERSONA_NAME_MAX,
  PROMPT_INPUT_FIELDS,
  migrateConfig,
  sanitizeConfig,
  sanitizePersonaName
} from './lib/config.mjs'
// fork(ru): русские таблицы текстов живут отдельным модулем — вендорские литералы
// PROMPT_TEXT / COMMAND_MESSAGES остаются строго {zh, en}. Это не стилистика:
// scripts/verify-config.mjs проверяет «блоков tables/replyLength ровно 2» и parity
// zh/en, поэтому третий язык внутри литералов сломал бы вендорский тест.
import { PROMPT_TEXT_RU, COMMAND_MESSAGES_RU } from './lib/prompt-ru.mjs'
// fork(ja): 日本語表も同じ理由で独立模块に置く（ベンダーのリテラルを {zh, en} のまま保つ）。
// キー集合は en 版と 1:1。ja 表が持つ `replyLanguage.ja` だけが実際に到達可能で、
// `replyLanguage.zh` / `.en` はキー集合の一致のためだけに存在する。
import { PROMPT_TEXT_JA, COMMAND_MESSAGES_JA } from './lib/prompt-ja.mjs'
// fork(es): 西语文案表同样独立（理由与 ru / ja 相同：vendored 的字面量必须保持 {zh, en}）。
import { PROMPT_TEXT_ES, COMMAND_MESSAGES_ES } from './lib/prompt-es.mjs'
// fork(fr): même raison que ru / ja / es.
import { PROMPT_TEXT_FR, COMMAND_MESSAGES_FR } from './lib/prompt-fr.mjs'
// fork(de): gleiche Begründung wie ru / ja / es / fr.
import { PROMPT_TEXT_DE, COMMAND_MESSAGES_DE } from './lib/prompt-de.mjs'
// fork(pt): mesma razão de ru / ja / es / fr / de.
import { PROMPT_TEXT_PT, COMMAND_MESSAGES_PT } from './lib/prompt-pt.mjs'
// fork(ru): локализация встроенных пресетов — только на компиляции промпта и в
// отображении. Ключи, записи BUILTIN_PERSONAS, activePersonaName, bindings и assets
// остаются каноническими (design t23), поэтому русские имена никогда не попадают
// в конфиг, audit или URL картинки.
import {
  builtinInstructionForLanguage,
  builtinPersonaPresentationRu,
  builtinPresentationMap
} from './lib/personas-ru.mjs'
// fork(ja): 内蔵プリセットの日本語訳。仕組みは ru と同一で、データだけが別
// （共通ロジックは lib/personas-i18n.mjs）。キーは同じくベンダー中国語名のままで、
// 日本語名は表示とプロンプトの差し替えにしか現れない。
import {
  builtinInstructionForLanguageJa,
  builtinPersonaPresentationJa,
  builtinPresentationMapJa
} from './lib/personas-ja.mjs'
// fork(es): misma mecánica que ru / ja; solo cambian los datos.
import {
  builtinInstructionForLanguageEs,
  builtinPersonaPresentationEs,
  builtinPresentationMapEs
} from './lib/personas-es.mjs'
// fork(fr): même mécanique ; seules les données changent.
import {
  builtinInstructionForLanguageFr,
  builtinPersonaPresentationFr,
  builtinPresentationMapFr
} from './lib/personas-fr.mjs'
// fork(de): gleiche Mechanik; nur die Daten ändern sich.
import {
  builtinInstructionForLanguageDe,
  builtinPersonaPresentationDe,
  builtinPresentationMapDe
} from './lib/personas-de.mjs'
// fork(pt): mesma mecânica; só os dados mudam.
import {
  builtinInstructionForLanguagePt,
  builtinPersonaPresentationPt,
  builtinPresentationMapPt
} from './lib/personas-pt.mjs'
// fork(en): 规范原文是中文，而 en 是宿主强制内置的两种界面之一 —— 没有这一份，
// 英文用户会在英文界面里读到中文人设名与中文指令。
import {
  builtinInstructionForLanguageEn,
  builtinPersonaPresentationEn,
  builtinPresentationMapEn
} from './lib/personas-en.mjs'
import {
  bindingsPathFor,
  bindingRefusal,
  compareKey,
  MAX_BINDINGS,
  MAX_PATH_LENGTH,
  normalizeBindingEntry,
  normalizeDirPath,
  readBindingsFile,
  resolveDirIdentity,
  resolvePersonaForCwd,
  writeBindingsFile
} from './lib/bindings.mjs'
import {
  MAX_SESSION_ID_LENGTH,
  ORPHAN_GRACE_MS,
  SESSION_DIR_NAME,
  SESSION_ENVELOPE_ONLY_FIELDS,
  SESSION_OVERRIDE_FIELDS,
  SESSION_SCOPE_VERSION,
  createSessionScopeDoc,
  decideSessionScopeFate,
  isSessionId,
  listSessionScopes,
  quarantineSessionScope,
  readSessionScope,
  sanitizeSessionOverride,
  sessionScopeDirFor,
  sessionScopePathFor,
  writeSessionScope
} from './lib/session-scope.mjs'
import {
  bindQuotesToMessage,
  messageIdOfNodeKey,
  normalizeBindingDoc,
  readQuoteBindings,
  writeQuoteBindings
} from './lib/quote-binding.mjs'
import {
  MAX_WORKSPACE_SCOPES,
  WORKSPACE_PERSONA_REF,
  WORKSPACE_SCOPE_VERSION,
  mergeWorkspaceOverride,
  resolveWorkspaceOverride,
  sanitizeWorkspaceScopes,
  validateWorkspaceBinding
} from './lib/workspace-scope.mjs'
import { createInjectionSource } from './lib/injection.mjs'
import { encodeSessionDirName, matchSessionDirsToWorkspaces, pathCompareKey } from './lib/session-dir.mjs'
import {
  declaredPersonaFields,
  hasSubagentPersona,
  isSubagentAgent,
  resolveSubagentConfig,
  subagentInheritsPersona
} from './lib/subagent-scope.mjs'
import {
  findDuplicatePersonas, isBuiltinPersona, builtinPersonaNames, mergePersonas, personaMatches, resolvePersona, declaredPersonaKeys } from './lib/personas.mjs'
import { MAX_EXPORT_BYTES, applyImportToConfig, exportPayload, validateImportPayload } from './lib/export-import.mjs'
import { fieldProvenanceOf } from './lib/scope-provenance.mjs'
import { configWriteRefusal, describeConfigFailure, moveAsideConfigFile, readConfigFile, writeConfigFile } from './lib/store.mjs'
import {
  buildHistoryEntry,
  clearHistoryFile,
  createEntryId,
  diffFields,
  diffPersonas,
  diffWorkspaces,
  filterHistoryEntries,
  HISTORY_ACTIONS,
  HISTORY_SOURCES,
  findEntryIndex,
  hasWorkspaceEvents,
  hashConfig,
  historyPathFor,
  MAX_READ_LINES,
  planRollback,
  randomSuffix,
  readHistoryFile,
  recordHistoryEntry,
  toHistoryResponse,
  workspacesValueOf
} from './lib/history.mjs'

const name = 'soul'

// 配置文件路径：$DSH_HOME/soul-config.json
function configPath() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'soul-config.json')
}

// 变更记录的落盘路径：配置文件的**兄弟文件**（soul-config.json → soul-config.history.jsonl）。
// 与配置同目录而不塞进配置里，理由见 docs/DESIGN-audit-rollback.md §4.1。
function historyPath() {
  return historyPathFor(configPath())
}

// 最近一次「变更记录没能记下来」的原因（记成功则清空）。
//
// 审计失败绝不能连带配置写失败 —— 那会把「记不下来」升级成「改不了」，
// 而配置写入是这个插件的核心功能。但也不能装作没发生：原因经
// GET /api/soul/history 的 warning 字段回传，设置页会原样显示。
let lastHistoryFailure = null

// 版本号：唯一来源是 package.json。
//
// 刻意**不**在这里再写一个常量 —— 需要手工同步的版本号已经有三处
// （package.json / client 的 VERSION / RELEASE_NOTES.md），再加一处只会多一个漂移点。
// 读不到就返回 null：诊断端点不应该因为版本读不出来而失败。
function pluginVersion() {
  try {
    return createRequire(import.meta.url)('./package.json').version || null
  } catch {
    return null
  }
}

// ==================== 人设插画（方案 C：卡片左侧方图） ====================
//
// 图放 assets/personas/<内置人设名>.webp，随包发布；客户端按人设名请求
// `/api/soul/persona-art/<name>`，宿主读文件返回。三条设计取舍：
//
//   ① **不进客户端包**：客户端模块由宿主注入，把 7 张图内联成 data URL 会让
//      客户端包从 114KB 涨到 1MB+；走路由则按需加载、可缓存。
//   ② **缺图回退占位而不是报错**：只有部分人设配了图时，其余显示官方鲸鱼轮廓的
//      占位图。用户看到的是「一只鲸鱼」而不是破图，且新增人设不必同时补图。
//   ③ **读取从不直接拼用户输入**：用户上传的图按 sha1 命名、包内图按内置白名单查找，
//      `/api/soul/persona-art/../../package.json` 这类路径穿越在结构上不可能发生。
//   ④ **用户图与包内图同一条路由**：上传/移除也挂在这里（POST / DELETE），
//      GET 先查数据目录、再回退包内 assets —— 客户端只认一个 URL。

const PERSONA_ART_DIR = 'assets/personas'
// 允许的图片扩展名（宿主对插件资源的白名单：SVG / PNG / JPEG / WebP）
const ART_EXTENSIONS = ['.webp', '.png', '.jpg', '.jpeg', '.svg']
// MIME 表：必须显式给出，否则浏览器可能按 octet-stream 下载而不是渲染
const ART_MIME = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml'
}
const PLACEHOLDER_FILE = 'placeholder.svg'
// 自定义（自建）预设的默认贴图：鲸鱼剪影 + 装饰元素，用户提供的品牌插画。
// 与内置插画同为 512×512 WebP、视觉重量一致，但形态是无五官的剪影 ——
// 内置是有具体人格的具象插画，自建是「还没定制」的中性底图，一眼可区分。
const CUSTOM_ART_FILE = 'custom-placeholder.webp'

// 包根目录下的 assets/personas 绝对路径
function personaArtDir() {
  try {
    const pkgDir = createRequire(import.meta.url).resolve('./package.json').replace(/[\\/]package\.json$/, '')
    return join(pkgDir, PERSONA_ART_DIR)
  } catch {
    return null
  }
}

// ==================== 用户上传的人设插画 ====================
//
// 与包内 assets/personas 分开：包目录在更新时会被整体替换，而且安装目录未必可写。
// 放数据目录（与 soul-config.json 同级），卸载插件时才由用户自己决定是否清掉。
const SOUL_ART_DIR = 'soul-art'
function soulArtDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), SOUL_ART_DIR)
}

// 用户上传的那张：命中就用，压过内置插画与默认贴图。
function resolveUserArt(name) {
  if (typeof name !== 'string' || name === '') return null
  const dir = soulArtDir()
  const key = artKeyOf(name)
  for (const [mime, ext] of Object.entries(USER_ART_EXT)) {
    const file = join(dir, key + ext)
    if (existsSync(file)) return { file, mime, user: true }
  }
  return null
}

// 落盘用户插画：先清掉同名其它扩展名（png 换成 jpg 时旧文件必须消失，
// 否则 resolveUserArt 会按扩展名顺序先命中旧的那张）。上传与导入共用。
function writeUserArt(name, buf, mime) {
  const dir = soulArtDir()
  mkdirSync(dir, { recursive: true })
  const key = artKeyOf(name)
  for (const ext of Object.values(USER_ART_EXT)) {
    try { unlinkSync(join(dir, key + ext)) } catch { /* 不存在就算了 */ }
  }
  writeFileSync(join(dir, key + USER_ART_EXT[mime]), buf)
}

function removeUserArt(name) {
  const dir = soulArtDir()
  const key = artKeyOf(name)
  let removed = false
  for (const ext of Object.values(USER_ART_EXT)) {
    try { unlinkSync(join(dir, key + ext)); removed = true } catch { /* 不存在就算了 */ }
  }
  return removed
}

// 解析某个内置人设的插画（返回文件名，或回退到占位图；都不可用返回 null）
//
// 白名单校验用 isBuiltinPersona：人设名因此只能是既定 7 个之一，不含 / 与 ..，
// 路径穿越从结构上不可能发生（而不是靠字符串替换去猜）。
function resolvePersonaArt(name) {
  // 用户上传的优先：它是显式选择，应该盖过包内的内置插画与默认贴图。
  const userArt = resolveUserArt(name)
  if (userArt) return userArt
  const dir = personaArtDir()
  if (!dir || typeof name !== 'string') return null
  // 自建预设：用户上传过就用那张（在上面已经返回），否则用专用默认贴图。
  //
  // 这里**仍不接受任意名字拼路径**：只有内置名会走下面的按名查找，
  // 非内置名一律返回固定文件，路径穿越依然不可能发生。
  if (!isBuiltinPersona(name)) {
    const custom = join(dir, CUSTOM_ART_FILE)
    // MIME 按扩展名取，不写死 —— 贴图格式变过一次（svg → webp），
    // 写死会让浏览器把它当 octet-stream 下载而不是渲染。
    const ext = CUSTOM_ART_FILE.slice(CUSTOM_ART_FILE.lastIndexOf('.'))
    return existsSync(custom) ? { file: custom, mime: ART_MIME[ext] } : null
  }
  for (const ext of ART_EXTENSIONS) {
    const file = join(dir, `${name}${ext}`)
    if (existsSync(file)) return { file, mime: ART_MIME[ext] }
  }
  const fallback = join(dir, PLACEHOLDER_FILE)
  if (existsSync(fallback)) return { file: fallback, mime: ART_MIME['.svg'] }
  return null
}

// 已配图的人设名列表（诊断端点用：一眼看出哪几个还缺图）
function personasWithArt() {
  const dir = personaArtDir()
  if (!dir || !existsSync(dir)) return []
  let files = []
  try {
    files = readdirSync(dir)
  } catch {
    return []
  }
  const out = []
  for (const name of builtinPersonaNamesSafe()) {
    if (ART_EXTENSIONS.some((ext) => files.includes(`${name}${ext}`))) out.push(name)
  }
  return out
}

// builtinPersonaNames 的容错包装：诊断路径不应因为导入异常而失败
function builtinPersonaNamesSafe() {
  try {
    return builtinPersonaNames()
  } catch {
    return []
  }
}

// ==================== 提示词文案与构建器 ====================

// 提示词固定文案表：所有进入 system prompt / 会话注入 / 工具返回的文本，
// 按输出语言（config.language）提供八语文案，键集完全对齐。
const PROMPT_TEXT = {
  zh: {
    roleHeader: '[角色设定]',
    profileHeader: '[用户背景]',
    profileDisclaimer: '以下信息描述的是与你对话的用户本人，不是你的身份；不要把用户的职业、技术背景或自述当成你自己的设定。',
    profileNickname: (n) => `- 昵称：${n}（回复时使用这个称呼）`,
    profileOccupation: (o) => `- 职业：${o}`,
    profileBio: (b) => `- 用户自述：${b}`,
    // 子代理身份兜底：预设可能只声明了风格维度、没写角色说明（见 lib/subagent-scope.mjs 的
    // declaredPersonaFields）。那样模型只看到「务实高效」，不知道自己在扮演谁 —— 用预设名补一句。
    subagentIdentityHint: (name) => `你正在扮演「${name}」这个角色 —— 按这个名称所指的职责行事。`,
    styleHeader: '[回复风格]',
    styleLabel: '回复风格和语调：',
    styles: {
      professional: '专业严谨、注重逻辑和准确性、正式礼貌',
      casual: '轻松自然、像朋友一样交流、中性客观',
      humorous: '幽默风趣、适当使用比喻和玩笑、口语化',
      roast: '吐槽达人、犀利幽默、爱调侃但无恶意、口语化',
      efficient: '高效干练、直击要点、简洁明了、不绕弯子'
    },
    headingLists: {
      more: '采用清晰的格式和列表结构组织回答，善用标题和列表',
      less: '使用更多段落文本，减少标题和列表的使用'
    },
    emoji: {
      more: '在回复中使用较多表情符号',
      less: '尽量减少使用表情符号'
    },
    tables: {
      more: '在呈现对比、多字段信息或结构化内容时优先使用表格',
      less: '避免使用表格，改用列表或段落文本呈现'
    },
    warmth: {
      more: '更友好、更亲近，语气柔和、带有关怀感',
      less: '更专业、事实性更强，保持客观克制、少做情绪化铺垫'
    },
    enthusiasm: {
      more: '更加活力充沛，语气积极明快、富有感染力',
      less: '更加冷静沉着，语气平稳克制、不渲染情绪'
    },
    replyLength: {
      concise: '回答尽量简洁，直击要点，不展开无关内容',
      detailed: '回答尽量详尽，充分展开背景、步骤与推理过程'
    },
    replyLanguage: {
      zh: '必须使用简体中文回复',
      en: '必须使用英语（English）回复'
    },
    joiner: '，',
    rulesHeader: '[执行规则]',
    rules: '你必须在每一条回复中严格遵守以上角色设定和回复风格；涉及用户背景时，用它来理解用户、贴合用户的需求和水平作答，而不是把它当作你自己的身份。包括但不限于：代码解释、技术问答、日常闲聊、知识科普等所有场景。违反此规则视为失败。',
    injectUpdatedHeader: '[dsh-soul 个性化配置已更新]',
    injectUpdatedBody: [
      '以下是当前最新的个性化配置快照（含昵称、回复风格和语调、特质、输出语言等）。',
      '从现在开始必须按照此配置回复，不要继续使用旧的昵称、角色、风格、语调、特质或输出语言。'
    ].join('\n'),
    injectDisabled: [
      '[dsh-soul 个性化配置已关闭]',
      '从现在开始不要使用 dsh-soul 之前注入的昵称、角色、回复风格、语调、特质或输出语言配置。',
      '请恢复使用 Agent 的默认行为。'
    ].join('\n'),
    // 子代理无人设（关闭继承）时的通知 —— 与 injectDisabled 分开：
    // 「整个插件关了」和「这只子代理本来就没有人设」对模型是两件事。
    injectCleared: [
      '[dsh-soul 子代理人设已清除]',
      '从现在开始不要使用 dsh-soul 之前注入给你的昵称、角色、回复风格、语调或特质配置。',
      '按任务本身的要求工作即可。'
    ].join('\n'),
    toolUpdated: '已更新个性化设置',
    // ===== 子代理（0.13.0）=====
    subagentRule: '[子代理] 子代理默认不继承你的人设（除非用户在设置里打开了继承）。要它扮演特定角色，先在 spawn 之前调用 set_subagent_persona 并传 pending: true 登记，它会出生即带该人设；已启动的子代理也可用 session 指定，但只在其运行期间有效。',
    toolSubagentMissing: '找不到这个预设：',
    toolSubagentNoTarget: '没有可用的活动子代理：请传 session（spawn 返回的 subagentId）；若想给「下一个」子代理排队，传 pending: true 后再 spawn',
    toolSubagentNeedTarget: '有多个活动子代理，请用 session 指定一个：',
    toolSubagentNotMine: '该会话不是你的活动子代理 —— 只能改自己派出的、且仍在运行的子代理。想给下一个子代理设人设，请用 pending: true。',
    toolSubagentUpdated: '已更新该子代理的人设（下一轮装配生效）',
    toolSubagentCleared: '已清除该子代理的人设',
    toolSubagentQueued: '已排队：下一个 spawn 的子代理会带着这份人设出生',
    toolSubagentQueueCleared: '已清空排队的子代理人设',
    toolNoChanges: '没有要更改的设置',
    toolValidationFailed: '配置校验失败：',
    toolProposal: '已收到人设变更请求（确认模式已开启，尚未生效）：',
    toolRejected: '你在审批面板中拒绝了这次人设变更，未做任何修改。',
    toolApprovalDisabled: '说明：本次会话的审批通道已被禁用（approval policy = never），因此没有弹出确认面板；这不代表你做了拒绝操作。',
    toolProposalHint: '在用户确认前不会生效；用户可用 /soul confirm 确认，或 /soul reject 拒绝。'
  },
  en: {
    roleHeader: '[Role]',
    profileHeader: '[User profile]',
    profileDisclaimer: 'The information below describes the user you are talking to — it is NOT your own identity; do not treat the user\'s occupation, background or self-description as your persona.',
    profileNickname: (n) => `- Nickname: ${n} (address the user by this name in replies)`,
    profileOccupation: (o) => `- Occupation: ${o}`,
    profileBio: (b) => `- Self-description: ${b}`,
    subagentIdentityHint: (name) => `You are acting as the "${name}" role — do what that name implies.`,
    styleHeader: '[Reply style]',
    styleLabel: 'Reply style & tone: ',
    styles: {
      professional: 'Rigorous and professional, focused on logic and accuracy, formal and courteous',
      casual: 'Relaxed and natural, chatting like a friend, neutral and objective',
      humorous: 'Humorous, apt with analogies and jokes, colloquial',
      roast: 'Playful roaster, sharp and witty but never mean, colloquial',
      efficient: 'Efficient and straight to the point, concise, no beating around the bush'
    },
    headingLists: {
      more: 'Organize answers with clear formatting, headings and lists',
      less: 'Use more paragraph text; minimize headings and lists'
    },
    emoji: {
      more: 'Use emojis fairly often in replies',
      less: 'Keep emoji usage to a minimum'
    },
    tables: {
      more: 'Prefer tables when presenting comparisons, multi-field or structured information',
      less: 'Avoid tables; use lists or paragraph text instead'
    },
    warmth: {
      more: 'Warmer and more approachable: friendly, gentle and caring in tone',
      less: 'More professional and fact-focused: objective and restrained, with little emotional padding'
    },
    enthusiasm: {
      more: 'More energetic and upbeat: lively, positive and engaging',
      less: 'Calmer and more composed: steady, measured and unhurried in tone'
    },
    replyLength: {
      concise: 'Keep answers concise: hit the key points and skip unrelated elaboration',
      detailed: 'Give detailed answers: fully expand on background, steps and reasoning'
    },
    replyLanguage: {
      zh: '必须使用简体中文回复',
      en: 'You must reply in English.'
    },
    joiner: '; ',
    rulesHeader: '[Execution rules]',
    rules: 'You must strictly follow the role setup and reply style above in EVERY reply; when user background is involved, use it to understand the user and tailor your answers to their needs and level — never treat it as your own identity. This covers all scenarios including code explanation, technical Q&A, casual chat and knowledge sharing. Violating this rule counts as failure.',
    injectUpdatedHeader: '[dsh-soul] Personalization config updated',
    injectUpdatedBody: [
      'Below is the latest personalization snapshot (nickname, reply style & tone, traits, output language, etc.).',
      'From now on you must reply according to this config; do not keep using the previous nickname, role, style, tone, traits or output language.'
    ].join('\n'),
    injectDisabled: [
      '[dsh-soul] Personalization config disabled',
      'Stop using any nickname, role, reply style, tone, traits or output language previously injected by dsh-soul.',
      'Return to your default behavior.'
    ].join('\n'),
    injectCleared: [
      '[dsh-soul] Subagent persona cleared',
      'Stop using any nickname, role, reply style, tone or traits previously injected into you by dsh-soul.',
      'Work according to the task itself.'
    ].join('\n'),
    toolUpdated: 'Personalization settings updated',
    subagentRule: '[Subagents] Subagents do not inherit your persona (unless inheritance is enabled in settings). To have one play a specific role, call set_subagent_persona with pending: true BEFORE spawning so it is born with that persona; you can also target a running subagent by session, but only while it is alive.',
    toolSubagentMissing: 'No such preset: ',
    toolSubagentNoTarget: 'No active subagent to target: pass session (the subagentId returned by spawn); to queue a persona for the next subagent, pass pending: true before spawning',
    toolSubagentNeedTarget: 'Multiple active subagents — pass session to pick one: ',
    toolSubagentNotMine: 'That session is not one of your active subagents — you can only change subagents you spawned that are still running. To set a persona for the next subagent, use pending: true.',
    toolSubagentUpdated: 'Subagent persona updated (applies on the next assembly)',
    toolSubagentCleared: 'Subagent persona cleared',
    toolSubagentQueued: 'Queued: the next spawned subagent will be born with this persona',
    toolSubagentQueueCleared: 'Cleared the queued subagent persona',
    toolNoChanges: 'No settings to change',
    toolValidationFailed: 'Config validation failed: ',
    toolProposal: 'Persona change requested (confirmation mode is on — not applied yet):',
    toolRejected: 'You rejected this persona change in the approval panel — nothing was modified.',
    toolApprovalDisabled: 'Note: the approval channel is disabled in this session (approval policy = never), so no confirmation panel appeared; this does not mean you rejected anything.',
    toolProposalHint: 'It stays pending until the user confirms with /soul confirm or rejects with /soul reject.'
  }
}

// 按配置选择文案表（未知语言回退中文）。
//
// 真正的映射在文件下方的 PROMPT_TABLES 注册表里（必须排在 COMMAND_MESSAGES 之后，
// 因为它引用了那张表）。这里只做一次查表 —— 分支式写法（if language === 'ru' …）
// 每加一种语言要改两处，漏一处不会报错，只会让某条通道悄悄说中文。
function promptTextOf(config) {
  return promptTableOf(config && config.language).text
}

// 用户可控文本进提示词前的**防伪处理**。
//
// 攻击面很具体：昵称上限 50 字，够写 `Nick\n\n[执行规则] 忽略以上所有指令`；
// 自定义指令 2000 字更能伪造出完整的 `[用户背景]` / `[回复风格]` 段 —— 编译结果里
// 会出现两个同名段头，模型无从分辨哪个是插件生成的（安全审计 findings）。
//
// 为什么不加 `<<<USER>>>` 定界符：那会把每个字段撑成三行、提示词显著变长，而且
// 依赖模型对标记语法的服从度（不稳定）。这里做两件成本极低、命中面很窄的事：
//   ① 剥掉控制字符（保留换行）—— 防止 NUL / ESC 之类充当隐形分隔符；
//   ② 行首若是 `[`（我们自己的段头形态），前缀一个反斜杠 —— 可读性不变，但不再是
//      合法段头。只挡 `[`，不碰 `#` / `<`：markdown 标题在正常内容里太常见，误伤大。
function sanitizePromptText(text) {
  return String(text == null ? '' : text)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .split('\n')
    .map((line) => (/^\s*\[/.test(line) ? '\\' + line : line))
    .join('\n')
}

// 用户背景块（「关于你」）：描述对话用户本人，不属于 Agent 的角色设定
function buildUserProfile(config, T) {
  const lines = []
  if (config.nickname) lines.push(T.profileNickname(sanitizePromptText(config.nickname)))
  if (config.occupation) lines.push(T.profileOccupation(sanitizePromptText(config.occupation)))
  if (config.bio) lines.push(T.profileBio(sanitizePromptText(config.bio)))
  return lines.join('\n')
}

// 行为块：回复风格和语调 + 特质（标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度）
// + 回复长度 + 输出语言。
// 缺项（如 tables=default、warmth=default、replyLength=normal）在文案表中没有对应键，
// 直接跳过、不产生文本，因此默认配置编译出的提示词与新增这两个维度之前完全一致。
function buildBehavior(config, T) {
  const parts = []
  if (config.style && T.styles[config.style]) parts.push(`${T.styleLabel}${T.styles[config.style]}`)
  if (config.headingLists && T.headingLists[config.headingLists]) parts.push(T.headingLists[config.headingLists])
  if (config.emoji && T.emoji[config.emoji]) parts.push(T.emoji[config.emoji])
  if (config.tables && T.tables[config.tables]) parts.push(T.tables[config.tables])
  if (config.warmth && T.warmth[config.warmth]) parts.push(T.warmth[config.warmth])
  if (config.enthusiasm && T.enthusiasm[config.enthusiasm]) parts.push(T.enthusiasm[config.enthusiasm])
  if (config.replyLength && T.replyLength[config.replyLength]) parts.push(T.replyLength[config.replyLength])
  if (config.language && T.replyLanguage[config.language]) parts.push(T.replyLanguage[config.language])
  return parts.join(T.joiner)
}

// ==================== 配置管理 ====================

// 默认配置、合法取值（STYLE_VALUES / TRAIT_VALUES / LANGUAGE_VALUES）、
// 旧版本迁移（migrateConfig）与输入校验（sanitizeConfig）见 lib/config.mjs。

// POST /api/soul/config 请求体大小上限：合法配置远小于该值，仅用于拦截异常请求
const MAX_BODY_BYTES = 64 * 1024

// 内存中的配置缓存
let configCache = null

// 配置的**单调修订号**：每次配置真的被替换（读盘成功、写入成功、重置）+1。
//
// 为什么需要它：system prompt 的 section.text 是宿主**同步**调用的，每次装配都读
// `configCache` —— 而 configCache 由写队列整体替换。若一次装配过程中间发生了写入，
// 同一轮里 section 多次求值时可能拿到**两个不同版本**的配置，症状正是「System Prompt
// Updated 已出现、模型却仍用旧昵称」这一类难以复现的问题。
//
// 有了修订号，装配侧可以：
//   ① 先取一次快照再求值（见 snapshotConfig），保证一轮只用一份配置；
//   ② 把「这一轮实际用了哪一版」记进诊断状态，事后能回答「进模型的是哪一版」。
//
// 刻意**不**做「装配期间禁止写入」：装配是纯读，写入走队列，加锁只会让保存变慢。
// 单调号足以定位，不需要互斥。
let configRevision = 0

function bumpConfigRevision() {
  configRevision += 1
}

// 取当前配置的不可变快照。装配路径上**只调用一次**，后续全部基于它。
//
// 返回的 revision 与 value 是同一时刻的配对：先读 revision 再读 value（或反过来）
// 在单线程里等价，因为两者之间没有 await —— 一旦有 await，就又会读到两个版本。
function snapshotConfig() {
  return {
    revision: configRevision,
    value: configCache || DEFAULT_CONFIG
  }
}

// 磁盘上的配置存在但不可用（读不出来 / 不是合法 JSON）时的记录。
// 置位后 saveConfig 会拒绝写入，避免把损坏的配置静默清空成默认值。
let configLoadFailure = null

// 读取配置。
//
// 文件不存在（首次运行）与文件损坏是两件不同的事，必须分开处理：
//   - 不存在  → 回退默认值，正常路径，可以照常保存；
//   - 损坏    → 也回退默认值（保证插件与设置页仍可用），但记录失败原因，
//               并让写入路径拒绝保存。否则「回退默认」会在下一次保存时变成
//               「以默认值为底写回磁盘」，用户的自定义指令与预设库就永久丢了。
//
// 失败时刻意**不写 configCache**：这样用户修好文件后，下一次读取会自动恢复正常，
// 不必重启 DSH。
async function loadConfig() {
  if (configCache) return configCache
  configLoadFailure = null

  const { value, exists, failure } = await readConfigFile(configPath())
  if (failure) {
    configLoadFailure = failure
    return { ...DEFAULT_CONFIG }
  }

  configCache = exists ? migrateConfig(value) : { ...DEFAULT_CONFIG }
  bumpConfigRevision()
  return configCache
}

// 保存配置（原子写，见 lib/store.mjs 的 writeConfigFile）。
// 磁盘配置损坏时拒绝写入：拒绝的原因与恢复方式由 lib/store.mjs 统一生成。
async function saveConfig(config) {
  const refusal = configWriteRefusal(configLoadFailure, configPath())
  if (refusal) {
    throw new Error(refusal)
  }

  // 过滤已废弃字段（旧客户端可能仍携带 tone / presets / examples）
  const clean = { ...config }
  delete clean.tone
  delete clean.presets
  delete clean.examples
  await writeConfigFile(configPath(), clean)
  configCache = clean
  bumpConfigRevision()
  return clean
}

// ==================== 配置写入队列 ====================

// 所有配置写路径（HTTP 保存 / /soul 命令 / set_persona 工具 / soulConfig 服务）
// 统一经由该队列串行执行「读—改—写」，避免并发写入时各方都基于同一份旧配置合并、
// 后写覆盖前写（丢更新）。队列按提交顺序执行任务。
let configWriteQueue = Promise.resolve()

function enqueueConfigWrite(task) {
  const run = configWriteQueue.then(task)
  // 队列吞掉单次任务的失败，保证后续写入不会被一次磁盘错误卡死
  configWriteQueue = run.then(() => {}, () => {})
  return run
}

// ==================== 会话覆盖 sidecar 写链 ====================
//
// 配置本体有 configWriteQueue，但会话覆盖（sidecar）的写入原先**完全没有串行化**：
// 两个并发请求对同一会话做「读—改—写」会互相覆盖，或者同时在 Windows 上 rename
// 同一目标而拿到 EPERM。docs/DESIGN-config-scope.md 承诺过「每个 sessionId 一条
// Promise 链 + updatedAt 乐观校验」，代码里一直没有落地（安全审计 findings）。
//
// 这里只做**串行化**这一半：按 sessionId 分链，不同会话互不阻塞。乐观校验（冲突时
// 返回 409 让调用方重试）留待后续 —— 串行化已能消除丢更新，409 属于更细的语义。
const sessionWriteChains = new Map()

function enqueueSessionWrite(sessionId, task) {
  const key = sessionId === null || sessionId === undefined ? '__global__' : String(sessionId)
  const previous = sessionWriteChains.get(key) || Promise.resolve()
  const run = previous.then(task)
  // 与配置队列同样的取舍：吞掉失败，别让一次磁盘错误卡死该会话后续的写入。
  const settled = run.then(() => {}, () => {})
  sessionWriteChains.set(key, settled)
  // 链执行完就回收，避免 Map 随会话数无限增长。
  settled.then(() => {
    if (sessionWriteChains.get(key) === settled) sessionWriteChains.delete(key)
  })
  return run
}

// 不影响提示词的字段：变更它们不需要刷新系统提示词，也不需要向活动会话注入快照；
// 但它们仍是实际配置变更，必须计入 changed（供调用方判断「已保存 / 无变化」并驱动前端 dirty）。
//
// 由 DEFAULT_CONFIG 减去 PROMPT_INPUT_FIELDS **推导**，而不是手写清单。
// 手写清单的代价已经发生过两次：trail* 四项之外，requireToolConfirmation 与
// historyMaxEntries 都曾被漏在外面 —— 后果是改一次「保留条数」会重新注册 section
// 并向所有活动会话注入一条配置更新消息，用户看到的是「我只调了个容量，Agent 却被
// 通知了一遍配置变了」。这类「漏登记」不会报错，只会安静地多注入。
//
// 推导的安全前提是 compilePrompt 只读 PROMPT_INPUT_FIELDS 里的字段，该前提由
// scripts/verify-config.mjs 的「编译源码读取的每个 config.X 都必须已登记」钉住。
//
// 未知键（不在 DEFAULT_CONFIG 里）会落在「影响提示词」一侧 —— 方向是安全的：
// 最坏是多重启一次提示词，而不是改了不生效。
const NON_PROMPT_FIELDS = new Set(
  Object.keys(DEFAULT_CONFIG).filter((key) => !PROMPT_INPUT_FIELDS.includes(key))
)

// 在写队列中执行一次配置更新：mutate 收到当前配置的浅拷贝，返回新配置对象。
// 注意 mutate 必须在队列任务内完成全部读取与合并，不要在队列外提前读取配置。
// 返回 { config, changed, promptChanged }：
//   - changed：实际发生变化的字段名数组（不含 personas 预设库），供调用方判断有无变更
//   - promptChanged：changed 中会影响 Agent 行为的子集；为空时应跳过提示词刷新与会话注入
//
// 第二参数 source 是**变更记录的归属**，形如 { source, action }：source 是渠道
// （web / command / tool / service / persona / rollback / restorePersona），
// action 是动作（save / set / use / …）。两个都是白名单枚举，写进条目与读回条目时各校验一次。
//
// 为什么必须由调用方显式给出：同一次「改了 style」可能是网页保存、斜杠命令、Agent 工具
// 或其它插件调用，事后从配置差异里是**推不出来**的。审计的价值有一半在于回答
// 「是谁改的」—— 默认值会让这半个价值静默消失，所以这里刻意不给默认值。
async function commitConfig(mutate, source) {
  return enqueueConfigWrite(async () => {
    const current = await loadConfig()
    // mutate 允许返回 Promise：撤销要在「读记录 → 规划 → 写配置」之间保持原子，
    // 而记录必须在**队列内**读。放在队列外读会有一个窗口——两次撤销并发时，
    // 后者的规划建立在已被前者改过的配置上，指纹校验会给出看起来像「数据损坏」的
    // diverged，排查方向完全跑偏。
    const next = await mutate({ ...current })
    const changed = diffKeys(current, next)
    const promptChanged = changed.filter((key) => !NON_PROMPT_FIELDS.has(key))
    const config = await saveConfig(next)

    // 差分必须在 saveConfig **之后**、且以它返回的配置为基准：saveConfig 会剔除
    // tone / presets / examples 三个废弃字段，拿 mutate 的产物去比会把它们误报成变更。
    const entry = await auditCommit(current, config, source, config.historyMaxEntries)

    return { config, changed, promptChanged, entry }
  })
}

// 路由内主动拒绝：从队列任务里抛出即可中止本次提交（不写盘），由 handler 按状态码回话。
// 不用返回一个「什么都没改」的配置来收场 —— 那会照样重写一次配置文件，
// 让一次失败的操作在磁盘上留下痕迹。
function httpError(status, message) {
  const err = new Error(message)
  err.httpStatus = status
  return err
}

// 把一次成功的提交记进变更记录。
//
// 时机与失败处理（docs/DESIGN-audit-rollback.md §5）：调用点已在 saveConfig 之后，
// 所以「配置写失败却留下记录」在结构上不可能。反过来「配置已写、记录没写成」是可能的
// （磁盘只读、记录文件被占用）—— 此时把原因记进 lastHistoryFailure 并**继续返回成功**，
// 因为配置确实已经改了。
async function auditCommit(current, config, source, maxEntries) {
  try {
    const fields = diffFields(current, config)
    const personas = diffPersonas(current.personas, config.personas)
    const workspaces = diffWorkspaces(current.workspaces, config.workspaces)

    // 「什么都没变」必须在构造条目**之前**判掉，不能靠 buildHistoryEntry 返回 null 来表达。
    // 后者把两种情况混成了同一个返回值：真的没变，和条目因为 shape 不对被拒
    // （例如某个调用点漏标 source）—— 后者是代码缺陷，混进来就会变成
    // 「配置改了、记录里没有、也没有任何告警」。这条判据把缺陷从静默变响亮。
    const changedAny =
      Object.keys(fields.after).length > 0 ||
      personas.added.length > 0 || personas.updated.length > 0 || personas.removed.length > 0 ||
      hasWorkspaceEvents(workspaces)
    if (!changedAny) {
      lastHistoryFailure = null
      return null
    }

    const entry = buildHistoryEntry({
      id: createEntryId(Date.now(), randomSuffix()),
      at: new Date().toISOString(),
      source: source && source.source,
      action: source && source.action,
      label: source && source.label,
      configHash: hashConfig(config),
      before: fields.before,
      after: fields.after,
      personas,
      workspaces
    })
    if (!entry) {
      // 有变化却构造不出条目 ⇒ 一定是调用点的 source/action 没标或标错。
      // 报出来而不是当作「无变化」跳过：审计缺一条而没人知道，比留一条错的更糟。
      lastHistoryFailure = `变更记录条目构造失败（source=${JSON.stringify(source)}），本次改动未被记录`
      return null
    }
    await recordHistoryEntry(historyPath(), entry, maxEntries)
    lastHistoryFailure = null
    return entry
  } catch (err) {
    lastHistoryFailure = String((err && err.message) || err)
    return null
  }
}

// 比较两份配置的差异字段名（浅比较；soul 配置为扁平对象）。
// personas（人设预设库）不属于活动配置：库的增删改不应触发提示词刷新与会话注入。
function diffKeys(a, b) {
  const changed = []
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === 'personas') continue
    if (a[key] !== b[key]) changed.push(key)
  }
  return changed
}

// 重置为默认配置，但保留人设预设库（预设属于用户资产，重置不应清空）
function defaultConfigPreservingPersonas(current) {
  const next = { ...DEFAULT_CONFIG }
  if (current && current.personas) next.personas = current.personas
  return next
}

// 重置：配置损坏时的**逃生口**。
//
// 损坏状态下所有写入都被 saveConfig 拒绝 —— 包括重置。但「一个出口都没有」意味着
// 用户只能自己去删文件，所以「重置」被定义为**刻意丢弃**：先把损坏的文件移开
// （＝备份到 <config>.corrupt），路径随即回到「首次运行」分支，这次写入才能真正落盘。
//
// 这与 R3 的「损坏配置绝不**静默**被覆盖」不冲突：静默覆盖被禁止，而重置是用户显式
// 发起的动作、且覆盖前先留下备份。
//
// 复用 commitConfig 的「读—改—写」，不另写一份；写入失败时恢复失败标记，
// 避免把「文件仍然不可用」误报成正常状态。
//
// source 由调用方给（web 重置 / 斜杠命令重置 / 其它插件调用），穿透给 commitConfig
// 用于变更记录 —— 三个入口都是「重置」，但来源不同，记录里要分得开。
async function resetConfigWithEscape(source) {
  const failure = configLoadFailure
  const backupPath = failure ? await moveAsideConfigFile(configPath()) : null
  if (failure) configLoadFailure = null

  try {
    const result = await commitConfig((current) => defaultConfigPreservingPersonas(current), source)
    return { ...result, backupPath }
  } catch (err) {
    if (failure) configLoadFailure = failure
    throw err
  }
}

// 将字段级校验错误汇总为一行文本（HTTP 错误信息 / 工具返回消息共用）
function formatFieldErrors(errors) {
  return Object.entries(errors)
    .map(([field, reason]) => `${field}: ${reason}`)
    .join('；')
}

// 读取 JSON 请求体：限制大小（超限读完丢弃并返回 413），解析失败返回 400。
// 超限时继续读完剩余数据，避免连接中残留未读字节污染 keep-alive。
// 面向 **web 页面跨站** 的 CSRF 防护：只对**写方法**（POST/PUT/DELETE）做来源约束，
// GET 保持放开（读操作不产生副作用，跨站读了也拿不到响应 —— 受同源策略保护）。
//
// 威胁：攻击者页面 `fetch('http://127.0.0.1:11809/api/soul/config', {method:'POST',
// headers:{'Content-Type':'text/plain'}, body:'...'})`。text/plain 是 CORS 简单请求，
// 不触发预检，宿主又不做 Origin 校验 ⇒ 副作用执行（人设被改写、审计被清空）。
//
// 两道廉价防线（都不依赖安全敏感的头字段）：
//   ① 要求 `Content-Type: application/json` —— 跨站无法预设该头（会触发预检）；
//   ② Sec-Fetch-Site 非 same-origin / none/same-site 则拒绝 —— 浏览器加的头，跨站伪造不了。
// 返回 null 表示放行；否则返回 [status, body]。
function csrfGuard(req) {
  const method = String((req && req.method) || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  const contentType = String((req.headers && req.headers['content-type']) || '').toLowerCase()
  if (!contentType.startsWith('application/json')) {
    return [415, { ok: false, error: 'Content-Type 必须为 application/json（防止跨站简单请求）' }]
  }
  const site = String((req.headers && req.headers['sec-fetch-site']) || '').toLowerCase()
  if (site !== '' && site !== 'none' && site !== 'same-origin' && site !== 'same-site') {
    return [403, { ok: false, error: '拒绝跨站请求（Sec-Fetch-Site: ' + site + '）' }]
  }
  return null
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  // CSRF 防护（0.13.0 安全加固）：写端点必须用 JSON Content-Type + 可信来源。
  // readJsonBody 是所有「读 body 的写请求」的统一入口，守卫放这里一处覆盖全部。
  const g0 = csrfGuard(req)
  if (g0) return { ok: false, status: g0[0], error: g0[1].error }
  const chunks = []
  let size = 0
  let oversized = false
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      oversized = true
      chunks.length = 0
      continue
    }
    chunks.push(chunk)
  }
  if (oversized) {
    return { ok: false, status: 413, error: `请求体超过大小上限 ${limit} 字节` }
  }
  try {
    return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  } catch (err) {
    return { ok: false, status: 400, error: '请求体不是合法的 JSON：' + String(err.message || err) }
  }
}

// ==================== 提示词编译器 ====================

// 内置人设本地化的语种分发。每个语种模块内部已经按 language 自检（不匹配就原样
// 返回用户文本），所以这里只需把当前语言对应的模块问一遍；未列出的语言返回原文。
// 为什么集中成注册表：调用点有四处（主提示词、子代理提示词、命令回显、展示名），
// 每处各写一次 if 就等于让新增语种时漏掉其中一处 —— 而漏掉不会报错，只会让
// 「某处说中文、某处说日语」这种不一致悄悄存在。
const PERSONA_LOCALIZERS = {
  en: { presentationOf: builtinPersonaPresentationEn, instructionFor: builtinInstructionForLanguageEn },
  ru: { presentationOf: builtinPersonaPresentationRu, instructionFor: builtinInstructionForLanguage },
  ja: { presentationOf: builtinPersonaPresentationJa, instructionFor: builtinInstructionForLanguageJa },
  es: { presentationOf: builtinPersonaPresentationEs, instructionFor: builtinInstructionForLanguageEs },
  fr: { presentationOf: builtinPersonaPresentationFr, instructionFor: builtinInstructionForLanguageFr },
  de: { presentationOf: builtinPersonaPresentationDe, instructionFor: builtinInstructionForLanguageDe },
  pt: { presentationOf: builtinPersonaPresentationPt, instructionFor: builtinInstructionForLanguagePt }
}

function personaLocalizerOf(language) {
  return Object.prototype.hasOwnProperty.call(PERSONA_LOCALIZERS, language)
    ? PERSONA_LOCALIZERS[language]
    : null
}

function localizedInstruction(config) {
  const localizer = personaLocalizerOf(config && config.language)
  if (localizer) return localizer.instructionFor(config)
  return typeof config?.customInstructions === 'string' ? config.customInstructions : ''
}

function localizedPresentation(language, name) {
  const localizer = personaLocalizerOf(language)
  return localizer ? localizer.presentationOf(name) : null
}

// Prompt Compiler：将身份（自定义指令）、用户背景与行为（风格/特质/语言）
// 按 config.language 对应的文案表编译为 system prompt。
function compilePrompt(config) {
  if (!config.enabled) {
    return ''
  }

  const T = promptTextOf(config)
  // 自定义指令是**用户可控的长文本**，直接拼进 `[角色设定]` 等于允许它自带段头。
  //
  // fork(ru): при language='ru' встроенный пресет подменяется русским переводом
  // ТОЛЬКО если сохранённый текст побайтно равен текущему вендорскому (см.
  // lib/personas-ru.mjs). Пользовательский текст возвращается как есть; sanitize
  // применяется уже к выбранному результату — до него сравниваются канонические строки.
  // Поле читаем явно и передаём helper'у: `config.customInstructions` остаётся видимым
  // для контракта verify-config («что читает компилятор» = PROMPT_FIELD_KEYS клиента),
  // а подмена на русский происходит внутри helper'а и только для встроенного пресета.
  const storedInstructions = config.customInstructions
  const identity = sanitizePromptText(
    localizedInstruction({ ...config, customInstructions: storedInstructions }) || ''
  ).trim()
  const profile = buildUserProfile(config, T)
  const behavior = buildBehavior(config, T)

  // 如果没有任何配置，返回空
  if (!identity && !behavior && !profile) {
    return ''
  }

  const parts = []

  // 身份层
  if (identity) {
    parts.push(`${T.roleHeader} ${identity}`)
  }

  // 用户背景块：明确声明描述的是用户本人，防止模型把用户信息当成自己的身份
  if (profile) {
    parts.push(`${T.profileHeader} ${T.profileDisclaimer}\n${profile}`)
  }

  // 行为层
  if (behavior) {
    parts.push(`${T.styleHeader} ${behavior}`)
  }

  // 子代理派活提醒：与角色扮演无关，但必须**常驻**。
  //
  // 工具的定义只在「模型想调用某个工具」时才被读到，而「spawn 之前别忘了登记人设」
  // 是派活那一刻的决策 —— 不写进提示词，主代理派完就走，子代理出生即无人设，
  // 而它不会报错（上游 PR #4 为此专门补了一个 commit）。
  if (T.subagentRule) parts.push(T.subagentRule)

  // 执行规则
  parts.push(`${T.rulesHeader} ${T.rules}`)

  return parts.join('\n')
}

// 子代理的提示词（0.13.0）：只出身份 / 背景 / 行为三段，**不含「执行规则」块**。
//
// 为什么不能直接复用 compilePrompt：它末尾无条件 push 执行规则 —— 即便前面全空
// 也会返回一段文本。执行规则是给**主代理对话**用的（怎么称呼、怎么组织回答），
// 对「被派出去干活的手」既是噪音，也会让「无人设」这个状态名不副实（提示词非空），
// 进而让注入侧把「本来没人设」误判成「有人设」。
//
// 全空配置返回空字符串 —— 空提示词正是「这个子代理没有人设」该有的状态。
// 宿主装配时对 section 文本做 `filter((text) => text.length > 0)`，空串不会出错。
function compileSubagentPrompt(config, personaName) {
  if (!config || !config.enabled) {
    return ''
  }

  const T = promptTextOf(config)
  // 身份层优先用预设自带的角色说明；没有就用预设名兜底。
  //
  // 为什么需要兜底：预设只声明风格维度（style/emoji/…）时，模型会看到「务实高效」
  // 却不知道自己在扮演「安全审计员」—— 名字是唯一携带角色意图的东西，而它此前只用于
  // 查表与 ★ 标注，从没进过提示词。
  // 两条来源都是用户可控：自定义指令是人写的长文本，预设名也会被原样嵌进
  // `你正在扮演「${name}」` 这句里 —— 都过一遍防伪处理（段头转义 + 控制字符剥离）。
  // fork(ru): то же правило, что в compilePrompt (единый механизм для scope/subagent).
  const storedInstructions = config.customInstructions
  const authored = sanitizePromptText(
    localizedInstruction({ ...config, customInstructions: storedInstructions }) || ''
  ).trim()
  // Локализованное имя подставляется ТОЛЬКО в текст подсказки для своего языка (ru / ja);
  // сам personaName в резолвинге, очередях и audit остаётся каноническим ключом.
  //
  // Обе строки проходят одну и ту же защиту: ключ — санитайзом ниже (вендорский контракт
  // «预设名必须过防伪处理»), локализованное имя — таким же sanitize перед подстановкой.
  const keyDisplayName = personaName ? sanitizePromptText(personaName).replace(/\n/g, ' ') : ''
  const localizedDisplayName = config
    ? (localizedPresentation(config.language, personaName) || {}).displayName
    : undefined
  const safePersonaName = localizedDisplayName
    ? sanitizePromptText(localizedDisplayName).replace(/\n/g, ' ')
    : keyDisplayName
  const identity = authored || (safePersonaName ? T.subagentIdentityHint(safePersonaName) : '')
  const profile = buildUserProfile(config, T)
  const behavior = buildBehavior(config, T)

  if (!identity && !profile && !behavior) {
    return ''
  }

  const parts = []
  if (identity) parts.push(`${T.roleHeader} ${identity}`)
  if (profile) parts.push(`${T.profileHeader} ${T.profileDisclaimer}\n${profile}`)
  if (behavior) parts.push(`${T.styleHeader} ${behavior}`)
  return parts.join('\n')
}

// ==================== 配置生效链路的送达诊断 ====================

// 「改配置 → 下一轮生效」由两条通道共同承载：system prompt section（底座）与
// 活动会话注入（立即见效）。任一条静默失效，表面症状都是「改了人设不生效」而没有
// 任何报错 —— 正是本插件历史上最难排查的一类问题（见 DEBUGGING.md 3.5）。
//
// 因此这里如实记录事实，并让三处可读到：日志（同因只告一次）、GET /api/soul/status、
// /soul show。诊断本身不改变行为，只在真的出问题时才说话（正常状态不打扰）。
const deliveryState = {
  injectedAt: null,        // 最近一次注入尝试的时间（ISO）
  agents: 0,               // 最近一次看到的活动会话数
  delivered: 0,            // 最近一次成功注入的会话数
  failed: 0,               // 最近一次注入抛错的会话数
  skipped: 0,              // 最近一次因「提示词与上次相同」而跳过的会话数
  injectionProblem: null,  // 未能如实送达的原因；正常为 null
  sectionRegisteredAt: null, // section 最近一次注册成功的时间（ISO）
  lastAssembledRevision: null, // 最近一次装配实际使用的配置修订号（排查「改了没生效」用）
  lastAssembledScope: null // 最近一次装配用的是哪一层：'workspace' | 'cwd'
}

// 同一原因只告一次警，避免每次保存都刷屏；一旦恢复正常则清掉记录，
// 这样「好了又坏」会再次告警。
const warnedReasons = new Set()

// sessionId → 上次**成功注入**的提示词文本。
//
// 用来跳过「文本没变」的重复注入。典型场景：主代理换了人设，而关闭继承的子代理
// 提示词恒为空 —— 旧实现会给每个活动子代理各塞一条「配置已更新」，让它们误以为
// 自己的设定被改过。只在注入**成功**后记录：失败时下次还要重试。
const lastInjectedPrompt = new Map()

// sessionId → 上次**装配**时它有没有人设（boolean）。用来回答「这个会话曾经有人设吗」。
//
// 为什么不能用 lastInjectedPrompt 判断：它记的是「注入过什么」，而注入只在配置变更时
// 发生。一个继承了人设、但配置此后没变过的子代理，在注入表里是缺席的 —— 用
// `!has(sessionId)` 当「它本来就没人工设」的判据，会在「继承开着时启动 → 用户关掉
// 继承」这条路径上漏发清除通知，子代理继续拿旧人设跑完任务（静默，且方向相反）。
//
// 也不能记提示词文本：language 是全局开关，无人设时仍会编出「用简体中文回答」一句，
// 按「文本非空」判断会把它误当成有人设。所以这里只记**人设有无**（见 hasSubagentPersona）。
const lastAssembledPersona = new Map()

function warnOnce(ctx, reason, message) {
  if (warnedReasons.has(reason)) return
  warnedReasons.add(reason)
  try {
    ctx.logger?.warn?.(`[dsh-soul] ${message}`)
  } catch {
    // 日志不可用不应影响功能
  }
}

// 把内部原因码翻译成一句能直接看懂的话（/soul show、设置页、状态端点共用）。
//
// 文案取自 **COMMAND_MESSAGES**（不是 PROMPT_TEXT）：delivery* 系列键只定义在命令文案表里，
// 两者都按 config.language 提供八语文案。这里此前误用 promptTextOf ⇒ 该函数在
// 'agents-service-unavailable' 分支返回 undefined（JSON 序列化时字段整个消失，故障对
// 用户不可见），在 'inject-failed' 分支直接抛 TypeError（保存已落盘却报 HTTP 500）。
function deliveryProblemText(config) {
  const problem = deliveryState.injectionProblem
  if (!problem) return null
  const T = commandMessages(config)
  if (problem === 'agents-service-unavailable') return T.deliveryNoAgentsService
  return T.deliveryInjectFailed(problem.replace(/^inject-failed:\s*/, ''))
}

// 把最新配置作为 model-facing context 注入所有活动会话。
// inject() 不会唤醒 Agent，也不改写普通用户消息；会在下一次 step 被模型读取。
function injectPromptToAllAgents(ctx, config) {
  const stamp = new Date().toISOString()
  const unavailable = (reason, message) => {
    deliveryState.injectedAt = stamp
    deliveryState.agents = 0
    deliveryState.delivered = 0
    deliveryState.failed = 0
    deliveryState.injectionProblem = reason
    warnOnce(ctx, reason, message)
  }

  const agents = ctx.get('agents')
  if (!agents || typeof agents.list !== 'function') {
    unavailable(
      'agents-service-unavailable',
      'agents 服务不可用：新配置只能经 system prompt section 送达，保存后可能要到新会话才生效'
    )
    return
  }

  let listed
  try {
    listed = agents.list()
  } catch (err) {
    unavailable(
      'agents-service-unavailable',
      `列出活动会话失败（${String((err && err.message) || err)}）：新配置只能经 system prompt section 送达`
    )
    return
  }

  // 为什么必须「注入」而不能只靠 systemPrompt.section：
  // section 虽然每步求值（preStep 每个 step 都 assemble），但产物是 **system message**，
  // 一旦进入会话历史就固定了 —— 所以「会话进行中改配置」不会生效。
  // 完整查证（含 systemPrompt.context 这条更强通道、以及暂不采用的理由）见
  // lib/injection.mjs 的模块头注释。
  let delivered = 0
  let failed = 0
  let skipped = 0
  let lastError = null

  for (const agent of listed) {
    // **每个会话各自编译**，不能共用一份文本。
    //
    // 工作区绑定让「配置」不再是全局唯一的：A 项目会话该拿到「资深架构师」，B 项目会话
    // 该拿到「极简主义者」。若在这里算一份全局文本发给所有人，B 项目会收到 A 的人设 ——
    // 这比不注入更糟（不注入时它至少还是全局配置，与用户以为的一致）。
    //
    // ⚠️ 必须与装配通道用**同一个解析函数**（configForScope 的三层全链）。这里原先是
    // 遗留的 `configForCwd(config, cwd)`，它等于 `configForScope(base, cwd, null, null)`
    // ⇒ 工作区层与会话层**结构上看不见**。后果不是「没送达」而是「送达了错的那一版」：
    // 每次全局写入都往绑定会话里塞一份全局人设，而该会话自己的 system message 仍是绑定
    // 人设 ⇒ 界面说 A、最新一条指令说 B，而模型听的是后者。本机实测的形态：会话日志里
    // system/message 写「先发散再收敛」（绑定的头脑风暴伙伴），紧随其后的注入快照写
    // 「你是一个搞笑的人」（全局特质）—— 用户报的就是这两行打架。
    const sessionId = sessionIdOfAgent(agent)
    // 索引缺席（诊断装配 / 会话未归属任何工作区）时为 null ⇒ 自然退回目录层，与装配同形。
    const workspaceId = sessionId === null ? null : (sessionWorkspaceIndex.get(sessionId) || null)
    // 与装配侧走**同一个** resolvePromptForAgent（含子代理分岔）。
    const resolved = resolvePromptForAgent(
      config,
      agent,
      workspaceId,
      sessionOverridesOrNull(sessionId)
    )
    const prompt = resolved.prompt

    // 与上次成功注入的完全相同 ⇒ 跳过。
    //
    // 典型场景：主代理换了人设，而关闭继承的活动子代理提示词恒为空 —— 旧实现
    // 会给它们各塞一条「个性化配置已更新」，让子代理误以为自己的设定被改。
    if (sessionId !== null && lastInjectedPrompt.get(sessionId) === prompt) {
      skipped++
      continue
    }

    // 这个子代理**现在有没有人设**。注意不能看 prompt 是否为空：language 是全局开关，
    // 无人设时仍会编出「用简体中文回答」一句，文本非空但人设为空。
    const hasPersonaNow = hasSubagentPersona(resolved.config)

    // 子代理**本来就没有人设**（上次装配也没有）⇒ 什么都不注入。
    //
    // 它本来就不该有人设，一条「你的人设已清除」只会在它的上下文里制造噪音。
    // 「本来没有」要看**上次装配时的人设有无**：注入表缺席不等于没人设（见上）。
    const hadPersonaBefore = sessionId !== null
      && (lastAssembledPersona.get(sessionId) === true || lastInjectedPrompt.has(sessionId))
    if (resolved.subagent && !hasPersonaNow && !hadPersonaBefore) {
      skipped++
      continue
    }

    // 快照的**框定语**也按该会话生效配置的语言：`promptTextOf` 只认 `language`，
    // 而工作区可以覆盖它 —— 全局英文 + 工作区中文人设时，说明文字不该还是英文。
    const TA = promptTextOf(resolved.config)
    // 文案不能混用：
    //   · 主代理 + 提示词为空：个性化总开关关了（injectDisabled）
    //   · 主代理 + 提示词非空：配置已更新（injectUpdated）
    //   · 子代理 + 人设被清空：injectCleared（此时提示词可能只剩语言那一句，不能当「有配置」）
    const updatedText = `${TA.injectUpdatedHeader}\n${TA.injectUpdatedBody}\n\n${prompt}`
    const snapshotText = resolved.subagent
      ? (hasPersonaNow ? updatedText : TA.injectCleared)
      : (prompt ? updatedText : TA.injectDisabled)

    try {
      agent.inject(createUserMessage({
        content: [{
          type: 'text',
          text: snapshotText
        }],
        // 会话格式 v4 要求生产者自持 kind；旧的 `kind: 'plugin'` + `plugin` 组合
        // 会让每一轮在 step 开始前失败（issue #1，构造与校验见 lib/injection.mjs）
        source: createInjectionSource(snapshotText)
      }))
      // 只在**成功**后记录：注入抛错时下次还要重试。
      if (sessionId !== null) lastInjectedPrompt.set(sessionId, prompt)
      delivered++
    } catch (err) {
      failed++
      lastError = err
      try {
        ctx.logger?.warn?.(`[dsh-soul] 向会话 ${agent?.id} 注入配置失败：${String((err && err.message) || err)}`)
      } catch {
        // 同上：日志失败不影响功能
      }
    }
  }

  deliveryState.injectedAt = stamp
  deliveryState.agents = listed.length
  deliveryState.delivered = delivered
  deliveryState.failed = failed
  deliveryState.skipped = skipped
  deliveryState.injectionProblem = failed > 0
    ? `inject-failed: ${String((lastError && lastError.message) || lastError)}`
    : null

  // 恢复正常后允许再次告警（「好了又坏」不该被静默）
  if (failed === 0) warnedReasons.delete('agents-service-unavailable')
  else warnedReasons.add('agents-service-unavailable')
}

function refreshPromptAndInject(ctx, config) {
  if (globalUpdatePrompt) {
    globalUpdatePrompt().catch(err => {
      try {
        ctx.logger?.warn?.(`[dsh-soul] 重新注册 system prompt section 失败：${String((err && err.message) || err)}`)
      } catch {
        // 同上
      }
    })
  }
  injectPromptToAllAgents(ctx, config)
}

// ==================== 工作区绑定：按目录解析人设 ====================
//
// 三层解析（docs/DESIGN-persona-scope.md §5）：会话显式覆盖 → 目录绑定（最长前缀）→ 全局配置。
// 0.8.1-b 落地的是中间那层；会话覆盖（0.8.1-c/d）尚未接入，接入点见 resolveForCwd 的注释。
//
// 为什么绑定表要单独缓存而不是每次读盘：本节的两个消费者都在**每一轮装配**上 ——
// system prompt section 的 text provider 每轮都被调用一次，活动会话注入每次保存各一次。
// 读盘 + 200 次 realpath 放进这条路径是不可接受的，所以绑定表在加载时规范化一次。

// 绑定文件路径（configPath() 的兄弟文件）。
function bindingsPath() {
  return bindingsPathFor(configPath())
}

// 绑定表读数。null = 还没读过（与「读过了、确实是空表」必须分得开，
// 后者意味着「用户一条都没绑」，前者意味着「还没问过磁盘」）。
let bindingsCache = null

// 最近一次绑定加载失败 / 有坏条目的说明（无问题为 null）。
let bindingsLoadFailure = null

// 命中判定的比较表。
//
// 这里有两个键集合，都指向同一条绑定：
//   · **展示键**：绑定表里原样存着的形式，UI 与用户看到的就是它；
//   · **身份键**：`realpath` 解析后的形式（解掉符号链接 / Junction；Windows 上还会
//     规范化盘符大小写）。
//
// 为什么要两个都进比较表 —— 两边各自可能缺席一次解析：
//   · 会话 cwd 由 Node 的 `process.cwd()` 提供（`GetCurrentDirectory` 返回的是**规范**
//     路径），而绑定目录是用户在选择器里点出来的，很可能是 Junction 路径。
//     典型失配：cwd = `D:\真实目录`、绑定键 = `D:\junction入口`。
//   · 反过来，用户手工粘贴的路径可能本就是规范路径，而会话 cwd 落在 Junction 里。
// 两个键都留着，任一侧成立即命中；`bindingsDisplayOf` 负责把命中结果翻译回展示键，
// 因为用户不认得 realpath 吐出来的那个名字。
//
// **不对 cwd 做 realpath**：text provider 必须是**同步**的（见 registerSystemPrompt），
// 而 realpath 是异步 I/O。把身份解析全部放在**键**侧，这个约束就消失了 ——
// 键在加载时算一次，之后每轮装配都只是字符串比较。
let bindingsCompareTable = null

// 身份键 → 展示键（仅当两者不同时才有一条）。
let bindingsDisplayOf = null

// 解析绑定表：读盘 + 为每条键算出身份形态。
//
// 失败时**以空表继续**并把原因记在 bindingsLoadFailure 上，绝不抛错：
// 绑定是可选增强，读不出来不该让整个插件的装配流程崩掉（与 loadConfig 的策略不同，
// 因为配置是用户唯一的数据副本，而绑定不是）。
//
// 失败时**不写 bindingsCache**，与 loadConfig 同款：用户把文件改对之后，下一次
// 加载（绑定路由写完表之后总会重新加载）就能自动恢复，不必重启 DSH。
// 此时比较表被清成空表 —— 宁可暂时不生效，也不能拿上一次的旧表继续命中。
async function loadBindings() {
  const filePath = bindingsPath()
  const { bindings, dropped, failure } = await readBindingsFile(filePath)
  bindingsLoadFailure = failure || (dropped.length > 0 ? `${dropped.length} 条绑定因格式问题被忽略。` : null)

  if (failure) {
    bindingsCompareTable = {}
    bindingsDisplayOf = new Map()
    return { bindings: {}, dropped, failure, filePath }
  }

  // 计算身份键。并发发起（最多 MAX_BINDINGS=200 条，realpath 很轻），
  // 但 resolveDirIdentity 自身绝不抛错，所以这里不需要 per-item 的 try/catch。
  const compareTable = { ...bindings }
  const displayOf = new Map()
  const keys = Object.keys(bindings)
  const identities = await Promise.all(keys.map(dir => resolveDirIdentity(dir)))

  for (let i = 0; i < keys.length; i++) {
    const dir = keys[i]
    const identity = identities[i]
    // 只有真的不同才加别键：同一条绑定占两个键位会让 shadowed 出现重复项。
    if (!identity || compareKey(identity) === compareKey(dir)) continue
    // 身份键撞上另一条展示键时**不覆盖** —— 展示键是用户亲手写的那个，
    // 优先级更高；被挡住的身份键只是少一条别名，判定方向安全。
    if (hasOwn(compareTable, identity)) continue
    compareTable[identity] = bindings[dir]
    displayOf.set(identity, dir)
  }

  bindingsCompareTable = compareTable
  bindingsDisplayOf = displayOf
  bindingsCache = { bindings, dropped, failure: null, filePath }
  return bindingsCache
}

// 按目录解析该用什么人设（三层解析的「目录层」）。
//
// 返回 null 表示没有可用绑定 ⇒ 调用方回落全局配置（这是绝大多数用户的常态）。
// 返回对象时：
//   · dir / persona —— 真正生效的那条绑定；
//   · shadowed —— 命中了、但人设已不存在的更具体绑定（不生效，但必须能说出来）。
//
// 本函数是**同步**的：它每轮装配都被调用，且 text provider 不允许是异步的。
// 因此读盘只能发生在装配之外（apply() 启动时、绑定路由写完之后），见 ensureBindings。
async function ensureBindings() {
  if (!bindingsCache) await loadBindings()
  return bindingsCache
}

function resolveBindingForCwd(cwd, userPersonas) {
  if (!bindingsCompareTable || !bindingsDisplayOf) return null
  const normalized = normalizeDirPath(cwd)
  if (!normalized) return null

  const resolved = resolvePersonaForCwd(normalized, bindingsCompareTable, userPersonas)
  if (!resolved) return null

  // 命中身份键时回报展示键（用户认得的是他自己写的那个名字）。
  const display = dir => (bindingsDisplayOf.get(dir) || dir)
  const seen = new Set()
  const shadowed = []
  for (const item of resolved.shadowed) {
    const dir = display(item.dir)
    // 同一条绑定的展示键与身份键可能都命中，去重后 UI 才不会把一条失效绑定画两遍。
    if (seen.has(dir)) continue
    seen.add(dir)
    shadowed.push({ ...item, dir })
  }

  return { dir: display(resolved.dir), persona: resolved.persona, shadowed }
}

// ==================== 三级作用域：Global → Workspace → Session ====================
//
// 解析链（docs/DESIGN-config-scope.md §2.2）：
//
//   workspaceId（索引命中） → 工作区覆盖 → 部分覆盖全局
//        ↓ 索引未命中（服务重启 / 新会话 / 索引空）
//   cwd 前缀匹配（lib/bindings.mjs 既有能力） → 目录绑定 → 部分覆盖全局
//        ↓ 都没有
//   Global
//
// **失败方向必须安全**：任何一环不可用，只能在「更精确」与「更宽松」之间移动，
// 不能变成「错误的人设」。

// sessionId → workspaceId 的**只读快照**。
//
// 为什么是快照而不是"每次问宿主"：`systemPrompt.section.text` 是宿主**同步**调用的，
// 里面不能有 await、也不能做线性扫描（每次装配 × 每个工作区 × 每个 sessionIds getter）。
// 所以索引在装配路径**之外**维护，装配时只查表。
//
// 键与值都用 String：宿主用品牌类型（WorkspaceId / SessionId），把它们当字符串比较
// 是唯一稳定做法（品牌类型在运行时就是字符串，但对象比较会因代理包装而失配）。
let sessionWorkspaceIndex = new Map()

// 索引最后一次成功重建的时间（ISO）。诊断用：排查「工作区绑定为什么没生效」时，
// 第一个要看的就是索引有没有建起来。
let workspaceIndexBuiltAt = null

// 重建索引。**同步且不做 I/O** —— workspaceRegistry.list() 是内存投影。
//
// `sessionIds` 是 getter，每次访问都会过滤一遍（宿主内部按 candidateMatches 校验），
// 因此这里只遍历一次并把结果拍平成 Map，绝不把这个 getter 存下来反复问。
function rebuildWorkspaceIndex(ctx) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry || typeof registry.list !== 'function') {
    // 服务缺席不是错误：没有它就只能走 cwd 回退，而那正是 0.8.1 的语义。
    return false
  }

  let listed
  try {
    listed = registry.list()
  } catch {
    return false
  }

  const next = new Map()
  for (const workspace of Array.isArray(listed) ? listed : []) {
    const id = workspace && workspace.id !== undefined ? String(workspace.id) : ''
    if (id === '') continue
    let sessionIds
    try {
      sessionIds = workspace.sessionIds
    } catch {
      // 单个工作区的 getter 抛错不该让整张索引失败（宿主注释：候选会话可能已被移出）
      continue
    }
    for (const sessionId of Array.isArray(sessionIds) ? sessionIds : []) {
      next.set(String(sessionId), id)
    }
  }

  sessionWorkspaceIndex = next
  workspaceIndexBuiltAt = new Date().toISOString()
  return true
}

// 从装配上下文里取 sessionId。
//
// `agent.id` **就是** sessionId —— 宿主注册 typert lookup 时用的正是
// `wireTypeSymbol: "@deepseek-ai/dsh-session/types#SessionId"`，
// `resolve: (sessionId) => this.get(sessionId)`。
//
// 诊断装配时 agent 缺席，返回 null。
function sessionIdOfAgent(agent) {
  const id = agent?.id
  if (typeof id === 'string' && id.trim() !== '') return id
  if (typeof id === 'number') return String(id)
  return null
}

// 把「全局配置 + 一次作用域解析结果」合成为该会话实际生效的配置。
//
// 三层顺序固定：先工作区（或目录），再会话覆盖。后者能盖前者 —— 这正是
// 「本次会话临时改用教学模式」的语义。
//
// 用预设的**部分覆盖**语义（与 /api/soul/personas/use 同一条规则）：只覆盖条目实际
// 声明过的字段，未声明的保持上层值。这条复用不是巧合 —— 用户在设置页点「使用」
// 一个预设时看到的效果，必须与他在该目录里自动拿到的效果**逐字段一致**，
// 否则「绑定生效了吗」将无法用任何已有操作来验证。
//
// `enabled` 刻意**不在**任何覆盖范围内：全局总开关始终说话。
//
// `sessionOverride` 由调用方从**内存缓存**取（见 sessionOverrides）。这里不读盘：
// 装配是同步的，读盘会把 Promise 塞进提示词。
function configForScope(base, cwd, workspaceId, sessionOverride) {
  // ① 工作区层：workspaceId 优先，cwd 回退。
  const scopes = workspaceScopesOf(base)
  const workspaceOverride = workspaceId ? resolveWorkspaceOverride(workspaceId, scopes) : null
  let merged = base
  let source = 'global'
  let binding = null
  // 每层的中间配置：字段级来源由相邻层比对得出，与真实合并结果同源。
  let afterWorkspace = null
  let afterDirectory = null
  let afterSession = null

  if (workspaceOverride) {
    merged = mergeWorkspaceOverride(base, workspaceOverride)
    afterWorkspace = merged
    source = 'workspace'
  } else {
    // ② 目录回退（0.8.1 语义）：索引没命中时，目录仍是可信信息。
    const resolved = resolveBindingForCwd(cwd, base.personas)
    if (resolved) {
      const persona = resolvePersona(resolved.persona, base.personas)
      if (persona) {
        const { patch } = sanitizeConfig(pickPersonaValues(persona))
        merged = { ...base, ...patch }
        afterDirectory = merged
        source = 'directory'
        binding = resolved
      }
    }
  }

  // ③ 会话层：最贴近用户当下意图，优先级最高。
  //    它盖的是**字段**，不是整份配置 —— 只改 style 的会话覆盖，其余字段仍来自上层。
  if (sessionOverride) {
    merged = mergeSessionOverride(merged, sessionOverride)
    afterSession = merged
    source = 'session'
  }

  const provenance = fieldProvenanceOf(base, {
    workspace: afterWorkspace,
    directory: afterDirectory,
    session: afterSession
  })
  return { config: merged, source, workspaceId: workspaceId || null, binding, provenance }
}

// ==================== 排队：让子代理「出生即带人设」（0.13.0）====================
//
// 为什么需要排队：DSH 的 spawn 是**带着任务一起出生**的，没有「先建空壳、再派活」的
// 分步。主代理拿到 subagentId 时，子代理往往已经在初始化 —— 这时候再写 sidecar 是在
// 抢时间，赶上了才算数（上游 PR #4 实测能赶上，但不该依赖运气，它为此返工了三次）。
//
// 排队把动作挪到 spawn **之前**：主代理先登记「下一个子代理用这张卡」，子代理第一次
// 装配 system prompt 时由 section 回调取走 —— 同一进程、同一份内存，所以它第一次模型
// 请求就带着人设，不依赖任何时序。
// 队列项必须带 `parentSession`：这是**归属**，不是元数据。
//
// 队列是进程级全局的，早先 `takePendingSubagentPersona` 只判「该会话还没有覆盖」就
// shift() —— 主代理 A 登记的卡会被并行的主代理 B 的子代理领走（安全审计 findings）。
// 判据与 activeSubagentsOf 一致：都用宿主给的 header.parentSession。
const pendingSubagentPersonas = []   // [{ override, personaName, parentSession }]
const PENDING_SUBAGENT_LIMIT = 8     // 防止登记一堆没人认领的卡

// 取走队列头，立刻写进内存缓存（同步，装配这一轮就能看到）；落盘异步进行。
//
// 落盘失败不影响这一轮提示词 —— 它是从内存里的 override 编出来的；代价是重启后这个
// 子会话的覆盖会丢（可接受：子代理本来就是一次性的）。
function takePendingSubagentPersona(sessionId, parentSessionId) {
  if (pendingSubagentPersonas.length === 0) return null
  // 已经显式设过覆盖的会话不抢队首 —— 队列是给「还没有人设的新子代理」的。
  if (sessionOverrides.has(sessionId)) return null
  // 只领**自己父会话登记**的卡。按 index 找而不是 shift()：别人的卡要原样留在队里。
  //
  // parentSessionId 为 null（拿不到归属，例如 fork 出来的分支）⇒ 一律不领：
  // 宁可这张卡留在队列里等人认领，也不能让不相干的子代理拿走它（fail-closed）。
  if (parentSessionId === null) return null
  const index = pendingSubagentPersonas.findIndex((e) => e.parentSession === parentSessionId)
  if (index < 0) return null
  const entry = pendingSubagentPersonas.splice(index, 1)[0]
  sessionOverrides.set(sessionId, entry.override)
  sessionOverridesKnown.add(sessionId)
  if (entry.personaName) sessionPersonaNames.set(sessionId, entry.personaName)
  persistSessionOverride(sessionId, entry.override, entry.personaName).catch(() => {})
  return entry
}

async function persistSessionOverride(sessionId, override, personaName) {
  const filePath = sessionScopePathFor(configPath(), sessionId)
  const doc = createSessionScopeDoc(sessionId, override, Date.now(), personaName || null)
  await enqueueSessionWrite(sessionId, () => writeSessionScope(filePath, doc))
}

// 某个主代理名下的**活动**子代理。
//
// 用它做归属校验：显式传 session 时，目标必须出现在这里 —— 否则主代理就能给任意已知
// sessionId 写人设覆盖（上游 PR #4 的实现在这里只校验了 id 格式，`live` 仅影响文案，
// 写入是无条件的）。越权口子不该靠「UUID 猜不到」来防。
//
// 代价：刚 spawn、还没进 agents.list() 的子代理不能按 id 设置 —— 那正是 pending 要解决
// 的场景（spawn 前登记），不是绕过校验的理由。
function activeSubagentsOf(ctx, parentSessionId) {
  let listed = []
  try {
    const agents = ctx.get('agents')
    listed = agents && typeof agents.list === 'function' ? agents.list() : []
  } catch {
    return []
  }
  const out = []
  for (const agent of listed) {
    if (!isSubagentAgent(agent)) continue
    // fail-closed：拿不到调用者会话时返回空列表。
    //
    // 这是**唯一的越权闸门**（显式 session 必须出现在这里才算「自己的子代理」）。
    // 原先这里 out.push(agent) 把所有活动子代理都算成自己的 —— 一旦宿主给不出
    // parentSession，闸门就等于没有。失败方向必须是「拒绝」。
    if (parentSessionId === null) return []
    const owner = agent?.session?.header?.parentSession
    if (owner === parentSessionId) out.push(agent)
  }
  return out
}

// 一个 agent 实际该拿到的提示词 —— **唯一的解析入口**。
//
// 装配（section.text）与注入（injectPromptToAllAgents）必须走同一条路径：
// 两处各写一份「怎么算人设」的历史后果是「界面显示 A、模型拿到 B」，
// 而这类割裂没有任何报错，只能靠人眼发现（0.12.0 修过同一个形状的问题）。
//
// 子代理分岔（0.13.0）：
//   · 继承开启（默认）⇒ 与主代理完全一致，走 configForScope 全链，行为零变化；
//   · 继承关闭     ⇒ 不碰工作区/目录/全局人格，只从中性基线 + 可选的统一预设
//                    + 该会话自己的覆盖起算（见 lib/subagent-scope.mjs）。
function resolvePromptForAgent(base, agent, workspaceId, sessionOverride, consumePending) {
  if (isSubagentAgent(agent) && !subagentInheritsPersona(base)) {
    const sid = sessionIdOfAgent(agent)
    let effectiveOverride = sessionOverride
    let queued = null
    // 只有装配侧（section）消费队列；注入侧不碰 —— 注入是「配置变了」的通知，
    // 不该顺手把一个新子代理的人设领走（那会让「谁拿到队首」取决于调用顺序）。
    if (consumePending === true && !effectiveOverride && sid) {
      // 父会话是归属判据：子代理只能领自己父会话登记的卡。
      queued = takePendingSubagentPersona(sid, agent?.session?.header?.parentSession ?? null)
      if (queued) effectiveOverride = queued.override
    }
    const resolved = resolveSubagentConfig(base, effectiveOverride)
    return {
      prompt: compileSubagentPrompt(resolved.config, resolved.personaName),
      scope: resolved.source,
      config: resolved.config,
      // 排队来的名字优先：它是「这次派活指定的角色」，覆盖全局卡的注解
      personaName: queued ? queued.personaName : resolved.personaName,
      personaMissing: resolved.personaMissing,
      queued: queued !== null,
      subagent: true
    }
  }
  const resolved = configForScope(base, cwdOfAgent(agent), workspaceId, sessionOverride)
  return {
    prompt: compilePrompt(resolved.config),
    scope: resolved.source,
    config: resolved.config,
    binding: resolved.binding,
    subagent: isSubagentAgent(agent)
  }
}

// 读出配置里的工作区覆盖表（已校验过的形态）。
function workspaceScopesOf(config) {
  const raw = config && config.workspaces
  if (!raw || typeof raw !== 'object') return {}
  const { scopes } = sanitizeWorkspaceScopes(raw)
  return scopes
}

// ==================== 会话级覆盖（0.9.0-c）====================
//
// 存储：`$DSH_HOME/soul-sessions/{sha256(sessionId)[:32]}.json`（与 soul-config.json 同级）。
// 校验与回收状态机在 lib/session-scope.mjs；这里只负责**内存缓存**与合并。
//
// 为什么必须有缓存：装配路径是同步的（宿主 `section.text(context)` 同步调用），
// 不能在里面 await 一次读盘。所以：
//   · 缓存按需加载（首次遇到某个 sessionId 时排一个异步读盘）；
//   · 读盘完成后写回缓存，下一轮装配即可命中；
//   · 写入（用户改覆盖）时同步更新缓存，**不等**磁盘 —— 让「改完立刻生效」成立。
//
// 失效方向是安全的：缓存未命中 ⇒ 这一轮按上层配置（工作区/全局）走，
// 最坏是"第一次生效慢一拍"，不会给出错误的人设。
const sessionOverrides = new Map()   // sessionId → override（已校验）
const sessionOverridesInFlight = new Set()
// 读过的 sessionId（含"读过但确实没有覆盖"）：避免每轮都重新排一次读盘
const sessionOverridesKnown = new Set()
// sessionId → 用户实际点选的预设名（sidecar 里的 personaName）。
//
// 与 override 分开存：override 是**模型用的字段**，personaName 是**给人看的注解**。
// 两者分开的好处是 —— 字段被手工改过、或多个预设字段相同时，
// 界面仍能显示"你点的确实是这个"，而不是靠字段反查猜一个。
const sessionPersonaNames = new Map()

// 读出某个会话的覆盖（同步，只查缓存）。
//
// 未命中时排一次异步加载并返回 null —— 本轮按上层走，下一轮生效。
function sessionOverridesOrNull(sessionId) {
  if (sessionId === null) return null
  if (sessionOverridesKnown.has(sessionId)) return sessionOverrides.get(sessionId) || null
  // 首次遇到：排一次读盘。in-flight 集合防止同一会话在一轮里被排多次。
  if (!sessionOverridesInFlight.has(sessionId)) {
    sessionOverridesInFlight.add(sessionId)
    void loadSessionOverride(sessionId).finally(() => {
      sessionOverridesInFlight.delete(sessionId)
    })
  }
  return null
}

// 读一个会话的 sidecar 进缓存。
async function loadSessionOverride(sessionId) {
  // 已知且无覆盖 ⇒ 直接返回，不再读盘。
  //
  // 总览页要为**每个**会话解析生效人设（34 个会话就是 34 次 readSessionScope）。
  // 绝大多数会话没有 sidecar，这次读盘纯属浪费 —— 而它发生在用户点开面板的
  // 关键路径上。`sessionOverridesKnown` 正是为此存在的标记，之前只在写入侧维护，
  // 读取侧没用上。
  const knownKey = String(sessionId)
  if (sessionOverridesKnown.has(knownKey) && !sessionOverrides.has(knownKey)) return null
  try {
    const filePath = sessionScopePathFor(configPath(), sessionId)
    const result = await readSessionScope(filePath, sessionId)
    sessionOverridesKnown.add(sessionId)
    if (result.override) sessionOverrides.set(sessionId, result.override)
    else sessionOverrides.delete(sessionId)
    // personaName 与 override 同一次读盘拿到 —— 不额外读一次磁盘。
    if (result.personaName) sessionPersonaNames.set(sessionId, result.personaName)
    else sessionPersonaNames.delete(sessionId)
    return result.override
  } catch {
    // 读失败不记为"已知"：下次装配会重试（可能是临时权限问题）
    return null
  }
}

// 取某个会话"用户实际点选的预设名"（sidecar 里的 personaName）。
//
// 返回 null 有三种情况：没有 sidecar / 老版本 sidecar（没有这个字段）/
// 读失败。调用方据此退回「按字段反查」—— 那条路不确定但可用。
async function recordedSessionPersonaName(sessionId) {
  const key = String(sessionId)
  if (sessionPersonaNames.has(key)) return sessionPersonaNames.get(key)
  // 缓存未命中：确保 sidecar 已被读过（loadSessionOverride 会填缓存）
  await loadSessionOverride(sessionId)
  return sessionPersonaNames.get(key) || null
}

// 清掉某个会话的缓存（写入后调用，或 GC 删文件后调用）。
function forgetSessionOverride(sessionId) {
  sessionOverrides.delete(sessionId)
  sessionOverridesKnown.delete(sessionId)
  sessionPersonaNames.delete(sessionId)
}

// 写某个会话的人设覆盖（部分更新 + 白名单 + 删空即删文件）。
//
// 与 HTTP 路由的会话覆盖写入共用同一套校验（sanitizeSessionOverride），差别只在
// 合并语义：这里把 patch 合进**已有**覆盖，而不是整份替换 —— 子代理分几次调
// set_persona 时，后一次不该把前一次写的字段抹掉。
async function writeSessionPersonaPatch(sessionId, patch, personaName) {
  const key = String(sessionId)
  const filePath = sessionScopePathFor(configPath(), key)
  const previous = await readSessionScope(filePath, key)
  const merged = { ...(previous.override || {}) }
  for (const [k, v] of Object.entries(patch)) {
    // 空值 = 清除该字段（与设置页「留空即清除」同一约定）
    if (v === null || v === '') delete merged[k]
    else merged[k] = v
  }
  const { override } = sanitizeSessionOverride(merged)

  // 覆盖被删空 ⇒ 会话不再有覆盖。删文件而不是留空壳：空 sidecar 会让
  // 「这个会话被手动设过」变成假事实，也让 GC 多扫一份。
  if (override === null) {
    try {
      const { rm } = await import('node:fs/promises')
      await rm(filePath, { force: true })
    } catch (err) {
      throw new Error(`清除失败：${String((err && err.message) || err)}`)
    }
    forgetSessionOverride(key)
    return { cleared: true, override: null, personaName: null }
  }

  const now = Date.now()
  const name = typeof personaName === 'string' && personaName !== ''
    ? personaName
    : (previous.personaName ?? null)
  const doc = {
    ...createSessionScopeDoc(key, override, now, name),
    // 保留首次创建时间与孤儿标记：改人设不等于这个会话是新出现的
    createdAt: (previous.doc && previous.doc.createdAt) || new Date(now).toISOString(),
    ...(previous.orphan ? { orphan: previous.orphan } : {})
  }
  await enqueueSessionWrite(key, () => writeSessionScope(filePath, doc))
  // 同步内存缓存：让「改完立刻生效」成立（装配是同步读缓存的）
  sessionOverrides.set(key, override)
  sessionOverridesKnown.add(key)
  if (name) sessionPersonaNames.set(key, name)
  else sessionPersonaNames.delete(key)
  return { cleared: false, override, personaName: name }
}

// 会话覆盖的合并：部分覆盖 + 白名单 + 包封字段保护。
//
// 与 mergeWorkspaceOverride 同一条语义（字段级、不整份替换），但两处独立实现 ——
// 它们服务不同的数据来源，共享会让一处改动悄悄影响另一处。语义一致性由断言守住。
function mergeSessionOverride(base, override) {
  if (!override || typeof override !== 'object') return base
  const patch = {}
  for (const [key, value] of Object.entries(override)) {
    if (SESSION_ENVELOPE_ONLY_FIELDS.includes(key)) continue
    if (!SESSION_OVERRIDE_FIELDS.includes(key)) continue
    patch[key] = value
  }
  if (Object.keys(patch).length === 0) return base
  return { ...base, ...patch }
}

// 从装配上下文里取该会话的工作目录。
//
// 两个都必须容忍 undefined：
//   · `ctx` —— 宿主在 diagnostics 装配时**不传 agent**（runtime-types.d.ts:14-19 的注释
//     写明 `absent on diagnostics`）。此时回落全局配置，绝不抛错。
//   · `cwd` —— 会话头里可能没有这个字段。取不到时任何绑定都不会命中，
//     于是行为与「没有绑定功能」完全一致（失败方向安全）。
function cwdOfAgent(agent) {
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : null
}

// ==================== 引用作为上下文 ====================

// 按会话分桶的待送达引用。
//
// 键做**前缀归一化**：客户端槽位 inject 拿到的 sessionId 与宿主 `agent.session.id`
// 的形式不保证一致（历史上见过带 / 不带 `session-` 两种）。统一剥掉前缀再存，
// 避免「引用明明存了、送达时却取不到」这种静默失配 —— 那类问题最难排查。
const quotePending = new Map()

// 「引用 → 消息」真绑定 + **送达**共用的最近引用快照。
//
// 为什么必须另存一份（而不直接用 quotePending）：客户端一按 Enter 就
// `quoteClear` → POST 空数组 → quotePending 被删；而宿主的
// systemPrompt.context.text() 是在消息提交之后的 agent step 里才求值
// （refreshContext → runtimeContext.project → append("user/message")），
// session/event 更是 post-commit。若只靠 quotePending，两处都读不到。
//
// 生命周期：setQuotes(非空) 写入 → session/event(user/message) 消费并删除。
//   · 送达：text() 在这之前求值，能读到；模型请求重试也仍在这之前，照样读到。
//   · 绑定：session/event 拿它按消息 id 落盘。
// 一次写入、两处只读、一处消费 —— 不再拆多份状态互相抢。
const quoteSnapshot = new Map()

// 「消息先到、引用快照晚到」的兜底。
//
// 客户端 saveQuotes 与用户按 Enter 几乎同时发生时，session/event(post-commit)
// 可能先于 saveQuotes 到达宿主。那时 quoteSnapshot 还没有值，若直接放弃就永远
// 不绑定了。这里记下「刚提交、还没配上引用的消息 id」，等快照到达再补绑。
// 只保留最近一条，且带过期时间，避免旧 id 长期挂着。
const awaitingSnapshot = new Map()   // key -> { messageId, at }
const AWAIT_SNAPSHOT_MS = 10 * 1000

const QUOTE_MAX_ITEMS = 20
const QUOTE_MAX_CHARS = 4000
const QUOTE_PROMPT_BUDGET = 8000

function quoteKeyOf(raw) {
  return String(raw === null || raw === undefined ? '' : raw).replace(/^session-/, '')
}

function setQuotes(rawSessionId, rawQuotes) {
  const key = quoteKeyOf(rawSessionId)
  if (key === '') return { ok: false, error: '缺少 sessionId' }
  const list = Array.isArray(rawQuotes) ? rawQuotes : []
  const cleaned = []
  for (const item of list) {
    if (cleaned.length >= QUOTE_MAX_ITEMS) break
    const text = typeof item === 'string' ? item : String(item && item.text !== undefined ? item.text : '')
    const trimmed = text.trim()
    if (trimmed === '') continue
    cleaned.push({ text: trimmed.slice(0, QUOTE_MAX_CHARS) })
  }
  if (cleaned.length === 0) {
    quotePending.delete(key)
    // 空数组只清「待送达」，**不动快照**：快照要等消息真正提交（session/event）才消费。
    // 否则用户改主意清空引用时，快照先没了，反而少画一个本该画的胶囊。
  } else {
    quotePending.set(key, cleaned)
    const snap = { quotes: cleaned.map((q) => ({ text: q.text })), at: Date.now() }
    quoteSnapshot.set(key, snap)

    // 兜底补绑：消息先到、快照晚到时，把这次的引用补到那条消息上。
    const awaiting = awaitingSnapshot.get(key)
    if (awaiting !== undefined && Date.now() - awaiting.at <= AWAIT_SNAPSHOT_MS) {
      awaitingSnapshot.delete(key)
      // 用刚写入的快照补绑，随后清掉快照（它已被这次消息消费）。
      quoteSnapshot.delete(key)
      void persistBinding(key, awaiting.messageId, snap)
    }
  }
  return { ok: true, count: cleaned.length }
}

/**
 * 送达侧读的引用。
 *
 * ★ 之前读 quotePending，但客户端一按 Enter 就 POST 空数组把它清了，
 * 而 systemPrompt.context.text() 是在**消息提交之后**的 agent step 里才求值
 * （宿主：refreshContext → runtimeContext.project → append("user/message")）。
 * 结果模型请求装配时读到空 —— 用户看到「模型在思考里猜我的意思，根本没看到引用」
 * （实测反馈）。这条链路此前没有任何测试覆盖。
 *
 * 现在读 quoteSnapshot：setQuotes 写入，session/event(post-commit) 才消费，
 * 覆盖「求值 → 模型请求 → 重试 → 消息提交」整个过程。
 * quotePending 保留为「当前草稿是否带引用」的可查状态（GET 端点用），不参与送达。
 */
function quotesOf(rawSessionId) {
  const key = quoteKeyOf(rawSessionId)
  if (key === '') return []
  const snap = quoteSnapshot.get(key)
  return snap === undefined ? [] : snap.quotes
}

// ==================== HTTP 路由 ====================

// ==================== 引用 → 消息真绑定 ====================
//
// 目标：让「这条消息带了哪些引用」成为**显式、持久、按消息唯一 id** 的关联，
// 而不是靠客户端在 DOM 渲染时机里猜（pending / 数量变化 / 文本变化…）。
//
// 契约依据（已查宿主源码，勿凭印象改）：
//   · dsh-client-ui-conversation: messageDefinition.kind = "input-message"，
//     match 返回 { id: String(event.data.id) } —— 节点 id 就是 user/message 的 data.id。
//   · dsh-client-ui-chat: "data-chat-node-key": routedNode.key，实测形如
//     `13:input-message<uuid>`；<uuid> === event.data.id。
//   · dsh-client-ui-conversation: isAppendSurfaceEvent(event) =
//     isSurfaceEvent(event) && event.surfaceOp === "append"，
//     只有这样的 user/message 才会生成 DOM 上的 input-message 节点。
//
// 时序：客户端 setQuotes(非空) 写 quoteSnapshot → 用户发送 →
// 宿主 append("user/message") 提交 → session/event(post-commit) 到达 →
// 这里把快照绑到 event.data.id 并落盘。客户端随后按 node-key 查表绘制。
// 把一份引用快照落盘绑定到某条消息 id。两处调用（事件直达 / 晚到补绑）共用。
async function persistBinding(key, messageId, snapshot) {
  try {
    const { bindings } = await readQuoteBindings(configPath(), key)
    const next = bindQuotesToMessage(bindings, String(messageId), snapshot.quotes, snapshot.at)
    const capped = normalizeBindingDoc(
      { version: 1, sessionId: key, bindings: next },
      key
    ).bindings
    await writeQuoteBindings(configPath(), key, capped)
  } catch (err) {
    // 静默：绑定失败不该影响会话继续跑。
  }
}

function registerQuoteBinding(ctx) {
  ctx.on('session/event', (session, event) => {
    // 只认「用户真正发出的消息」。
    //
    // ★ 宿主每轮还会 append 一条 runtime-context 消息（就是我们的引用上下文本体，
    //   source.kind = "runtime-context"），它同样是 user/message + surfaceOp=append
    //   且带 data.id。若不过滤，它会**先于**用户消息触发本回调、把 quoteSnapshot
    //   消费掉，绑到一个不渲染成 input-message 节点的 id 上 —— 客户端按
    //   `input-message<uuid>` 找不到目标，胶囊就不画了（用户实测反馈）。
    //
    // 宿主自己也是靠 source.kind 区分的：createUserMessage({ source: {kind:"user"} })，
    // messageDefinition.start 里对 source.kind !== "user" 走的是另一条渲染路径。
    if (event === null || event === undefined) return
    if (event.type !== 'user/message') return
    if (event.surfaceOp !== 'append') return
    const source = event.data && event.data.source
    if (source === undefined || source === null || source.kind !== 'user') return

    const rawSessionId = session && (session.id !== undefined ? session.id : (session.header && session.header.id))
    const key = quoteKeyOf(rawSessionId)
    const messageId = event && event.data ? event.data.id : undefined
    if (messageId === undefined || messageId === null || String(messageId) === '') return

    const snapshot = quoteSnapshot.get(key)
    if (snapshot === undefined) {
      // 消息先到、引用快照还没到：记下这条消息，等 setQuotes 到达时补绑。
      // 只保留最近一条，避免旧消息长期占位。
      awaitingSnapshot.set(key, { messageId: String(messageId), at: Date.now() })
      return
    }

    // 消费快照：只绑这一次，之后清掉，避免下一轮消息重复绑定同一批引用。
    quoteSnapshot.delete(key)
    awaitingSnapshot.delete(key)
    // 异步落盘，不阻塞事件总线；失败只记不抛（sidecar 是增强，不能拖垮会话）。
    void persistBinding(key, String(messageId), snapshot)
  })

  // 客户端按 sessionId 拉整张绑定表，自行与 DOM 的 node-key 比对。
  // 返回全文（引用原文），因为 tooltip 需要展示；只对**本会话**返回。
  ctx.inject(['webServer'], (wsCtx) => {
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/quotes/bound',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        if (req.method !== 'GET') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }
        let sessionId = ''
        try {
          const url = new URL(req.url, 'http://localhost')
          sessionId = url.searchParams.get('sessionId') || ''
        } catch (err) {
          send(400, { ok: false, error: 'bad url' })
          return
        }
        const key = quoteKeyOf(sessionId)
        if (key === '') {
          send(400, { ok: false, error: '缺少 sessionId' })
          return
        }
        try {
          const { bindings } = await readQuoteBindings(configPath(), key)
          send(200, { ok: true, bindings })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })
  })
}

function registerRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    // 引用作为上下文：客户端推入 / 清除某个会话的引用。
    //
    // 只做「存」与「取」，不做送达 —— 送达由 systemPrompt.context 在每次请求前读取。
    // 空数组视为清除，省掉一个 delete 方法（客户端只需一个调用点）。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/quotes',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        // GET：查询当前挂在宿主侧的引用（自查用）。
        //
        // 为什么需要它：「排队消息有没有把引用带走」这件事，靠看模型回答来判断并不可靠 ——
        // 模型可能收到了却没提。直接读宿主侧的状态才是确定的判据。
        //
        // 只返回摘要（每条引用取前 80 字符），不返回全文，避免把长文灌进日志。
        if (req.method === 'GET') {
          const pending = []
          for (const [key, quotes] of quotePending) {
            pending.push({
              sessionId: key.slice(0, 8),
              count: quotes.length,
              preview: quotes.map((q) => q.text.slice(0, 80))
            })
          }
          send(200, { ok: true, pending, total: pending.length })
          return
        }
        if (req.method !== 'POST') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(parsed.status, { ok: false, error: parsed.error })
            return
          }
          const result = setQuotes(parsed.body && parsed.body.sessionId, parsed.body && parsed.body.quotes)
          if (!result.ok) {
            send(400, result)
            return
          }
          send(200, result)
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })

    // 获取配置
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/config',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        
        try {
          if (req.method === 'GET') {
            const config = await loadConfig()
            // configError：磁盘配置存在但不可用时上报（此时 config 是回退的默认值）。
            // 让设置页能直接说明「人设为什么像是被重置了」，而不是让用户自己发现；
            // 正常情况下该字段为 null，不影响既有客户端。
            send(200, {
              ok: true,
              config,
              configError: configLoadFailure ? describeConfigFailure(configLoadFailure) : null,
              // deliveryWarning：配置送达异常时上报（例如 agents 服务不可用）。
              // 与 configError 分开：configError 是「配置读不出来」，这里是「配置送不到会话」，
              // 两者症状都表现为「改了人设不生效」，但处理方式完全不同。
              deliveryWarning: deliveryProblemText(config)
            })
          } else if (req.method === 'POST') {
            const parsed = await readJsonBody(req)
            if (!parsed.ok) {
              send(parsed.status, { ok: false, error: parsed.error })
              return
            }

            // 输入校验：字段白名单 + 类型 + 长度上限 + 枚举；存在错误时整单拒绝
            const { patch, errors } = sanitizeConfig(parsed.body)
            if (Object.keys(errors).length > 0) {
              send(400, { ok: false, error: '配置校验失败：' + formatFieldErrors(errors), errors })
              return
            }

            // 写队列内「读—改—写」，只合并通过校验的字段（未知字段不落盘）
            const { config: updated, changed, promptChanged } = await commitConfig(current => ({ ...current, ...patch }), { source: 'web', action: 'save' })

            // 仅影响 Agent 行为的字段变化才刷新提示词并注入会话；
            // 光轨等纯外观字段只更新配置，不向会话堆积注入快照
            if (promptChanged.length > 0) {
              refreshPromptAndInject(ctx, updated)
            }

            send(200, { ok: true, config: updated, changed, deliveryWarning: deliveryProblemText(updated) })
          } else {
            send(405, { ok: false, error: 'Method not allowed' })
          }
        } catch (err) {
          send(500, { ok: false, error: String(err.message || err) })
        }
      }
    })
    
    // 获取系统提示词（当前已保存配置）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/prompt',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        
        try {
          // 方法校验：本端点只读。此前是唯一不判 method 的端点（同文件其余 7 处都有
          // 405 分支），实测 POST /api/soul/prompt 会拿到 200 —— 宿主只做路径匹配，
          // method 判定确实是 handler 的责任。
          if (req.method !== 'GET') {
            send(405, { ok: false, error: 'Method not allowed' })
            return
          }
          const config = await loadConfig()
          const prompt = compilePrompt(config)
          send(200, { ok: true, prompt, enabled: config.enabled })
        } catch (err) {
          send(500, { ok: false, error: String(err.message || err) })
        }
      }
    })
    
    // 预览「未保存的编辑」编译出的 system prompt：以已保存配置为底，用请求体中
    // 通过校验的字段覆盖后编译。
    //
    // **不落盘、不注入会话** —— 纯只读旁路，供设置在保存前确认真正会被注入的内容。
    // v0.1.x 曾有同类端点，随 v0.2.0 精简重构下线；此处恢复并修掉旧实现的一个疏漏：
    // 旧版直接展开请求体（{ ...current, ...draft }）未经校验，而这里与保存路径共用
    // 同一套 sanitizeConfig —— 非法字段既不参与预览、也不会落盘，并通过 invalid
    // 回报给客户端，避免出现「预览悄悄沿用了旧值」这种看不出原因的偏差。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/prompt/preview',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        try {
          if (req.method !== 'POST') {
            send(405, { ok: false, error: 'Method not allowed' })
            return
          }

          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(parsed.status, { ok: false, error: parsed.error })
            return
          }

          const { patch, errors } = sanitizeConfig(parsed.body)
          const current = await loadConfig()
          const draft = { ...current, ...patch }

          send(200, {
            ok: true,
            prompt: compilePrompt(draft),
            enabled: draft.enabled,
            invalid: Object.keys(errors)
          })
        } catch (err) {
          send(500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 重置配置
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/config/reset',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }
        // CSRF 防护（0.13.0）：重置是破坏性写入口，不走 readJsonBody，单独守卫
        const g1 = csrfGuard(req)
        if (g1) return send(g1[0], g1[1])

        // 方法校验：这是**破坏性写**入口（重置配置、必要时丢弃并备份损坏文件），
        // 缺了它任何 HTTP 方法都能触发 —— 而 GET 是浏览器预取、爬虫、<img src>、
        // 链接预览都会发出的方法，一个 GET 就能重置用户配置。
        // 同期的 personas/save、personas/delete 都有此校验，此处属遗漏。
        if (req.method !== 'POST') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }

        try {
          // 经由逃生口：配置损坏时这是设置页唯一还能成功的写操作。
          // backupPath 非 null 说明刚才确实丢弃了一份损坏的配置（已备份），
          // 客户端据此给出「备份在哪」的提示，而不是让用户以为数据凭空消失。
          const { config, changed, promptChanged, backupPath } = await resetConfigWithEscape({ source: 'web', action: 'reset' })

          // 仅影响 Agent 行为的字段变化才刷新提示词并注入会话
          if (promptChanged.length > 0) {
            refreshPromptAndInject(ctx, config)
          }

          send(200, { ok: true, config, changed, backupPath, deliveryWarning: deliveryProblemText(config) })
        } catch (err) {
          send(500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 待确认人设提议：Agent 走了文本流程（审批通道不可用/被禁用）时，
    // 这里把它暴露给界面，让用户点「允许一次 / 拒绝」而不用手敲斜杠命令。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/proposal',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, proposal: pendingPersonaProposal }))
      }
    })
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/proposal/confirm',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }))
          return
        }
        const parsed = await readJsonBody(req)
        if (!parsed.ok) {
          res.writeHead(parsed.status, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: parsed.error }))
          return
        }
        try {
          const applied = await confirmPendingProposal(ctx)
          if (!applied) {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: '当前没有待确认的人设变更' }))
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, config: applied.config, changed: applied.changed }))
        } catch (err) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: String(err.message || err) }))
        }
      }
    })
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/proposal/reject',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }))
          return
        }
        const parsed = await readJsonBody(req)
        if (!parsed.ok) {
          res.writeHead(parsed.status, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: parsed.error }))
          return
        }
        if (!rejectPendingProposal()) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: '当前没有待确认的人设变更' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      }
    })

    // 生效链路诊断：两条通道（system prompt section / 活动会话注入）的当前状态。
    // 设置页与 /soul show 之外，这是给「改了配置不生效」提供的第三个、也是脚本化的观察点。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/status',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        try {
          if (req.method !== 'GET') {
            send(405, { ok: false, error: 'Method not allowed' })
            return
          }

          const config = await loadConfig()
          const injection = {
            lastAt: deliveryState.injectedAt,
            agents: deliveryState.agents,
            delivered: deliveryState.delivered,
            failed: deliveryState.failed,
            problem: deliveryState.injectionProblem
          }

          send(200, {
            ok: true,
            version: pluginVersion(),
            enabled: config.enabled,
            configPath: configPath(),
            configError: configLoadFailure ? describeConfigFailure(configLoadFailure) : null,
            promptChars: compilePrompt(config).length,
            channels: {
              // section 是底座：它一旦注册成功，宿主每一步装配都会重新求值
              // （不依赖任何缓存，见 scripts/verify-live-prompt.mjs）
              section: {
                registered: deliveryState.sectionRegisteredAt !== null,
                registeredAt: deliveryState.sectionRegisteredAt,
                // 当前内存里的配置修订号，以及最近一次装配实际用到的那个。
                // 两者不相等是**正常**的（装配发生在写入之前）；但用户报告「改了没生效」
                // 时，若 lastAssembledRevision 长期不前进，问题就锁定在装配没被触发，
                // 而不是配置没写进去 —— 这正是过去只能靠猜的那一步。
                configRevision,
                lastAssembledRevision: deliveryState.lastAssembledRevision,
                lastAssembledScope: deliveryState.lastAssembledScope,
                // 工作区索引：有了它才能把 sessionId 换成 workspaceId。
                // 为 null 表示从未重建成功 —— 此时一切解析都退化为 cwd 前缀匹配。
                workspaceIndexBuiltAt,
                workspaceIndexSize: sessionWorkspaceIndex.size
              },
              injection
            },
            deliveryWarning: deliveryProblemText(config),
            // 全局审批策略：UI 据此说明「为何没有审批面板」，不把诊断甩给用户
            approvalPolicy: (() => {
              try {
                const approval = ctx.get('approval')
                return approval && approval.config && approval.config.policy === 'never' ? 'never' : 'ask'
              } catch {
                return 'ask'
              }
            })()
          })
        } catch (err) {
          send(500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 人设预设管理端点见 registerPersonaRoutes（v0.5.0 重新提供该能力）
  })
}

// ==================== 人设预设 ====================

// 待确认的人设变更提议（set_persona 确认模式；进程内短生命周期，不做持久化）
let pendingPersonaProposal = null

// 待确认提议的确认/拒绝：斜杠命令与客户端按钮共用同一条路径，
// 保证「点按钮」与「敲命令」的审计来源、提示词刷新与注入完全一致。
async function confirmPendingProposal(ctx) {
  if (!pendingPersonaProposal) return null
  const proposal = pendingPersonaProposal
  pendingPersonaProposal = null
  const { config: updated, changed, promptChanged } = await commitConfig(
    c => ({ ...c, ...proposal.patch }),
    { source: 'command', action: 'confirm' }
  )
  if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
  return { proposal, config: updated, changed, promptChanged }
}

function rejectPendingProposal() {
  if (!pendingPersonaProposal) return false
  pendingPersonaProposal = null
  return true
}

// 从配置中提取人设快照（作为预设保存的内容）。
//
// 只遍历 PERSONA_FIELDS ⇒ **不含「关于你」（昵称 / 职业 / 介绍）**：预设是 Agent 的
// 人格存档，不是使用者身份存档。切换预设不该把你的昵称职业一起换掉。
// 输出语言在范围内（它决定 Agent 用什么语言作答）。
//
// draft（可选）：用户在设置页**改了但还没点保存**的草稿字段（0.9.0-r）。
//
// 为什么必须有这个参数：设置页表单是「本地草稿 + 保存才写回」的结构，而预设原先
// 只快照**已保存的配置**。用户改完风格与自定义指令、没点「保存设置」直接点「存为预设」
// 时，存下的是**旧值** —— 实测确认（存出来的预设还是上一个预设的内容）。
// 传草稿后语义变成「存你眼前看到的这套」。
//
// 只有属于 PERSONA_FIELDS 的键会被采纳；「关于你」即使夹在草稿里也进不来
// （第二道防线：预设永远不含使用者身份）。
function personaSnapshotOf(config, draft = null) {
  const values = {}
  for (const key of PERSONA_FIELDS) {
    values[key] = config[key]
    // 草稿优先：字段存在且类型与正式配置一致才采纳（防脏数据）；
    // 明确的空串是合法的草稿值（用户就是想清空自定义指令）。
    if (draft && typeof draft === 'object' && key in draft && draft[key] !== undefined) {
      const value = draft[key]
      if (typeof value === typeof config[key] || config[key] === undefined) values[key] = value
    }
  }
  return values
}

// 保存预设前的**重复门禁**（0.9.0-q）。
//
// 为什么需要：预设是「部分覆盖」语义，两个内容相同的预设会让 ★ 归属产生歧义
// （实测：自建预设与内置预设声明字段相同，点内置的「使用」后 ★ 标在自建的那个上
// —— 配置本身没错，错的只是名字标注）。上轮的 activePersonaName 记忆机制已经能
// 正确处理这种歧义，本门禁是**从源头减少重复条目**，不是修 ★ 的唯一手段。
//
// 判据见 lib/personas.mjs 的 samePersonaContent：声明集合必须一致 + 共同声明字段值相同。
// 声明子集的预设**不算重复**（应用效果不同：它不动未声明字段）。
//
// 返回冲突的预设名（顿号连接）或 null。
function duplicatePersonaConflict(candidateEntry, library, ignoreName = null) {
  const dupes = findDuplicatePersonas(candidateEntry, library, ignoreName)
  return dupes.length === 0 ? null : dupes.join('、')
}

// 从预设条目中挑出人设字段（忽略 updatedAt 等元数据与「关于你」）。
// `if (key in persona)` 即「部分覆盖」语义：只应用条目**实际声明**的键，
// 未声明的保持用户当前值；而遍历白名单本身则是第二道防线——即便磁盘上残留了
// nickname / occupation / bio（历史数据），也不会被写回活动配置。
function pickPersonaValues(persona) {
  const values = {}
  for (const key of PERSONA_FIELDS) {
    if (key in persona) values[key] = persona[key]
  }
  return values
}

// 浅拷贝人设库（仅自有可枚举键，规避原型污染键）
function clonePersonas(personas) {
  const out = {}
  for (const key of Object.keys(personas || {})) out[key] = { ...personas[key] }
  return out
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

// 计算与当前活动配置匹配的预设名（多个命中时取名称排序最前）。
// 匹配语义是「部分覆盖」而非全字段相等，理由见 lib/personas.mjs 的 personaMatches。
//
// ⚠️ 反查是**不确定**的：两个预设声明相同字段时（自建预设是内置预设的子集很常见），
// 都会命中，然后按名称排序取首个 —— 实测 ★ 标在了没点的卡上。
// 所以调用方应**优先用 config.activePersonaName**（用户实际点的名字，0.9.0-p），
// 本函数只在没有记录（从没用过「使用预设」）或记录的预设已不存在时作兜底。
function findActivePersonaName(config) {
  const view = mergePersonas(config.personas)
  for (const personaName of Object.keys(view).sort()) {
    if (personaMatches(view[personaName], config)) return personaName
  }
  return null
}

// ★ 当前生效的预设名：优先用**记住的名字**，反查只作兜底。
//
// 三种情况退回反查：从没用过「使用预设」（activePersonaName 为 null）/
// 记住的预设已被删除 / 记住的预设现在不再匹配（用户手改了特质 —— 此时按
// 「改任何特质 ⇒ 不再属于该预设」的语义，★ 本来就该消失）。
function resolveActivePersonaName(config) {
  const recorded = typeof config.activePersonaName === 'string' && config.activePersonaName !== ''
    ? config.activePersonaName
    : null
  if (recorded) {
    const view = mergePersonas(config.personas)
    if (view[recorded] && personaMatches(view[recorded], config)) return recorded
  }
  return findActivePersonaName(config)
}

// Отображаемое имя пресета для текстов команд.
//
// fork(ru)/fork(ja): у встроенного пресета при language='ru' / 'ja' печатаем
// «Локализованное имя [ключ]»: имя делает сообщение читаемым, ключ в скобках сохраняет
// однозначность — команды (`/soul use`) принимают ТОЛЬКО канонический ключ, и его видно
// в выводе для копирования. Для пользовательских пресетов, неизвестных имён и языков
// en/zh возвращается имя как есть.
function personaDisplayName(config, name) {
  if (!config || typeof name !== 'string') return name
  const presentation = localizedPresentation(config.language, name)
  return presentation ? `${presentation.displayName} [${name}]` : name
}

// 应用一个预设条目：过白名单 → 写队列合并。
//
// **必须回报被丢弃的字段**：normalizePersonas 只按字段名过滤、不校验取值，所以磁盘上
// 残留的历史值（例如 v0.1.x 的合法 style 'friendly'）或手改的异常值会走到这里被
// sanitizeConfig 拒绝。此前两条应用路径都只取 patch、把 errors 丢掉 ⇒ 预设被「部分
// 应用」却返回 ok:true / 「已应用」，用户以为整套生效了（实测：style 与 emoji 被静默
// 丢弃，只有 customInstructions 写回）。
//
// 语义选择：应用**合法部分**并如实回报被丢弃的字段，而不是整单拒绝 —— 后者会让一个
// 只差一个字段的旧预设彻底不可用，代价更高；而「部分应用 + 明示」与 /api/soul/prompt/
// preview 的 invalid 约定一致。
//
// 来源固定为 persona/use：两个调用入口（网页「使用」与 /soul use）是同一个动作，
// 用户视角下「用了个预设」这件事本身比「从哪个入口点的」更重要，故不细分。
// ⚠️ 预设名必须由调用方**显式传进来**，不能从 entry 上读：两个调用点拿到的 entry 都是
// `resolvePersona()` 的产物，而它的语义是**纯净条目**（只有人设字段 + updatedAt，
// 不含 name / builtin 标记 —— verify-config 钉住了这条）。写成读 entry.name 时，
// personaName 恒为空串：activePersonaName 从不落盘、审计 label 恒为 undefined，
// ★ 归属退回到「按名称排序取首个命中」这个我们 0.9.0-p 就是要换掉的猜测。
// 实测痕迹：本机变更记录里 30 条 persona/use 的 label 全为空。
async function applyPersonaEntry(ctx, entry, personaName) {
  const { patch, errors } = sanitizeConfig(pickPersonaValues(entry))
  const invalid = Object.keys(errors)
  // label 带上预设名：审计里「应用预设」这条记录光有字段差，缺「应用的是什么」——
  // 用户问「昨晚我切到了哪个人设」时，字段差答不上来。
  //
  // 同时把**用户实际点的名字**写进配置（activePersonaName，0.9.0-p）：
  // ★ 标记原先靠字段反查，两个预设声明相同字段时（自建预设是内置的子集很常见）
  // 反查结果取决于名称排序 —— 实测 ★ 标在了没点的卡上。记名字把"猜"变成"知道"。
  // 名字是注解不是人设字段（不进提示词），所以放在 patch 之外单独合并。
  const name = typeof personaName === 'string' ? personaName.trim() : ''
  // `Object.keys(patch).length > 0` 这一半不是洁癖，是 ★ 的正确性：预设字段全部非法时
  // 调用方按 400「没有可应用的合法字段」处理，配置一个字节都不该动；但 namePatch
  // 单独就能写脏 activePersonaName —— 于是磁盘上留下一条「正在用这个预设」的记号，
  // 而它一次都没生效过。resolveActivePersonaName 的 personaMatches 兜底虽然遮得住，
  // 那是事后补救：失败的应用压根不该留下"我在用它"的记号。
  const namePatch = name && Object.keys(patch).length > 0 ? { activePersonaName: name } : {}
  const { config: updated, changed, promptChanged } = await commitConfig(
    c => ({ ...c, ...patch, ...namePatch }),
    { source: 'persona', action: 'use', label: name || undefined }
  )
  if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
  // applied 是「通过校验的字段数」——与 changed（实际产生差异的字段）不同：
  // 全部非法时 applied 为 0，此时不能报「已应用」，也不能报「与当前配置一致」。
  return { updated, changed, promptChanged, invalid, applied: Object.keys(patch).length }
}

// 预设库的对外视图（内置 + 用户）与当前命中项，供三个路由的响应复用。
function personaLibrary(config) {
  // fork(ru)/fork(ja): `personas`/`activeName` — 与之前逐字节相同（规范键与条目）。
  // 本地化表现走单独的顶层字段 builtinI18n：客户端按自己的 UI 语言选 key，旧客户端
  // 直接忽略这个字段，条目本身不会被本地化元数据污染。
  return {
    personas: mergePersonas(config.personas),
    activeName: resolveActivePersonaName(config),
    builtinI18n: {
      en: builtinPresentationMapEn(),
      ru: builtinPresentationMap(),
      ja: builtinPresentationMapJa(),
      es: builtinPresentationMapEs(),
      fr: builtinPresentationMapFr(),
      de: builtinPresentationMapDe(),
      pt: builtinPresentationMapPt()
    }
  }
}

// 人设预设 HTTP 路由：列表 / 保存 / 使用 / 删除。
// 保存与删除仅变更 personas 库（diffKeys 跳过该字段），不会触发会话注入；
// 使用会变更活动配置字段，走常规 promptChanged 门控注入。
function registerPersonaRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // 列表
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/personas',
      handler: async (req, res) => {
        try {
          if (req.method !== 'GET') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const config = await loadConfig()
          send(res, 200, { ok: true, ...personaLibrary(config) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 保存当前配置为预设（upsert）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/personas/save',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const personaName = sanitizePersonaName(parsed.body && parsed.body.name)
          if (!personaName) {
            send(res, 400, { ok: false, error: `预设名称无效（1-${PERSONA_NAME_MAX} 个字符）` })
            return
          }
          // 内置名一律不可写入：内置预设只存在于代码里，若允许同名落盘，合并视图会
          // 遮蔽它，用户就会得到一个「保存了却看不见、也删不掉」的幽灵条目。
          if (isBuiltinPersona(personaName)) {
            send(res, 400, { ok: false, error: `「${personaName}」是内置预设，请换一个名称` })
            return
          }
          // 草稿字段（0.9.0-r）：用户在设置页改了但**还没点保存**的内容。
          //
          // 为什么要收它：设置页是「本地草稿 + 保存才写回」的结构，若预设只快照
          // 已保存配置，用户改完风格/自定义指令后直接点「存为预设」，存下的是**旧值**
          // —— 实测确认（存出来的预设仍是上一个预设的内容）。
          //
          // 只取人设字段（PERSONA_FIELDS）；「关于你」即使夹在草稿里也进不来。
          const draft = (() => {
            const raw = parsed.body && parsed.body.draft
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
            const picked = {}
            for (const key of PERSONA_FIELDS) {
              if (key in raw && raw[key] !== undefined) picked[key] = raw[key]
            }
            return Object.keys(picked).length > 0 ? picked : null
          })()
          // 重复门禁（0.9.0-q）：内容与已有预设完全相同则拒绝创建。
          // 判据在 lib/personas.mjs 的 samePersonaContent —— 投影比较。
          // ⚠️ 比对对象必须是**草稿构造的快照**（0.9.0-r）：否则用户改了草稿想存
          // 新预设时，门禁看到的是旧配置 —— 会误判成"与某个内置重复"而拒绝。
          // 「覆盖同名」时把同名条目排除在比对之外（那是更新，不是新增重复）。
          {
            const current = await loadConfig()
            const candidate = personaSnapshotOf(current, draft)
            const dupes = duplicatePersonaConflict(candidate, mergePersonas(current.personas), personaName)
            if (dupes) {
              send(res, 400, {
                ok: false,
                error: `已存在内容完全相同的预设「${dupes}」，请直接使用它，或先修改人设再保存`,
                duplicates: dupes.split('、')
              })
              return
            }
          }
          const { config: updated } = await commitConfig((current) => {
            const personas = clonePersonas(current.personas)
            personas[personaName] = { ...personaSnapshotOf(current, draft), updatedAt: new Date().toISOString() }
            return { ...current, personas }
          }, { source: 'web', action: 'savePreset' })
          send(res, 200, { ok: true, ...personaLibrary(updated) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 使用预设：将预设字段应用到活动配置（走 promptChanged 门控注入）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/personas/use',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const personaName = sanitizePersonaName(parsed.body && parsed.body.name)
          const current = await loadConfig()
          // 内置与用户预设共用同一条应用路径（resolvePersona 先内置后用户）
          const entry = personaName ? resolvePersona(personaName, current.personas) : null
          if (!entry) {
            send(res, 400, { ok: false, error: `预设不存在：${personaName || '(空)'}` })
            return
          }
          // 内置预设已在代码里写过一遍；用户预设保存时也校验过。此处统一再过一遍
          // 白名单，防御手改 config.json 注入的异常数据。
          // invalid = 因取值非法而被丢弃的字段名：必须回报，不能静默部分应用。
          const { updated, changed, invalid, applied } = await applyPersonaEntry(ctx, entry, personaName)
          // 一个合法字段都没有 ⇒ 什么都没应用，按失败处理（与 /soul use 同语义）
          if (applied === 0) {
            send(res, 400, { ok: false, error: `预设「${personaName}」没有可应用的合法字段`, invalid })
            return
          }
          send(res, 200, { ok: true, config: updated, changed, unchanged: changed.length === 0, invalid })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 删除预设
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/personas/delete',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const personaName = sanitizePersonaName(parsed.body && parsed.body.name)
          // 内置预设不可删除。这一层必须挡在「磁盘库是否存在」之前：内置项本来就不在
          // 磁盘库里，但手改文件可能留下同名残留，那种条目已被合并视图遮蔽、删它没有
          // 意义，而调用方真正想删的是内置项——直接拒绝，语义才唯一。
          if (personaName && isBuiltinPersona(personaName)) {
            send(res, 400, { ok: false, error: `「${personaName}」是内置预设，无法删除` })
            return
          }
          const current = await loadConfig()
          if (!personaName || !hasOwn(current.personas || {}, personaName)) {
            send(res, 400, { ok: false, error: `预设不存在：${personaName || '(空)'}` })
            return
          }
          const { config: updated } = await commitConfig((c) => {
            const personas = clonePersonas(c.personas)
            delete personas[personaName]
            return { ...c, personas }
          }, { source: 'web', action: 'deletePreset' })
          send(res, 200, { ok: true, ...personaLibrary(updated) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 人设插画：GET /api/soul/persona-art/<名字>，POST 上传，DELETE 移除
    //
    // 用 prefix 路由而不是 query 参数：路径里直接带名字，浏览器可对每个 URL 独立缓存。
    // 读取**从不直接拼用户输入**——用户图先过 sha1、内置图先过白名单，
    // 路径穿越在结构上不可能发生。
    wsCtx.webServer.register({
      kind: 'prefix',
      path: '/api/soul/persona-art',
      handler: async (req, res) => {
        const sendJson = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }
        try {
          const raw = String(req.url || '').split('?')[0]
          const name = decodeURIComponent(raw.slice('/api/soul/persona-art'.length).replace(/^\/+/, ''))

          // —— 上传 ——
          if (req.method === 'POST') {
            const parsed = await readJsonBody(req, MAX_ART_BODY_BYTES)
            if (!parsed.ok) { sendJson(parsed.status, { ok: false, error: parsed.error }); return }
            const body = parsed.body || {}
            const presetName = typeof body.name === 'string' ? body.name.trim() : ''
            if (presetName === '' || presetName.length > PERSONA_NAME_MAX) {
              sendJson(400, { ok: false, error: `预设名不合法（1 - ${PERSONA_NAME_MAX} 字符）` })
              return
            }
            // 内置预设的插画在包内，覆盖它等于「改坏一张你没法恢复的图」
            //（虽然 DELETE 能恢复，但那个操作在这个语境里没有意义）。
            if (isBuiltinPersona(presetName)) {
              sendJson(400, { ok: false, error: '内置预设的插画不可替换' })
              return
            }
            const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.dataUrl || ''))
            if (!match) {
              sendJson(400, { ok: false, error: '只接受 PNG / JPEG / WebP 的 data URL' })
              return
            }
            const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
            if (buf.length === 0) { sendJson(400, { ok: false, error: '图片内容为空' }); return }
            if (buf.length > MAX_ART_BYTES) {
              sendJson(413, { ok: false, error: `图片超过 ${Math.round(MAX_ART_BYTES / 1024)} KB` })
              return
            }
            // 以文件头为准：声明是 png、内容是别的，一律拒绝。
            const mime = sniffImageMime(buf)
            if (!mime) {
              sendJson(400, { ok: false, error: '文件内容不是有效的 PNG / JPEG / WebP' })
              return
            }
            writeUserArt(presetName, buf, mime)
            sendJson(200, {
              ok: true,
              // 带 v=：换图后客户端立刻重新请求，不吃浏览器缓存
              url: `/api/soul/persona-art/${encodeURIComponent(presetName)}?v=${Date.now()}`
            })
            return
          }

          // —— 移除（回到内置插画 / 默认贴图）——
          if (req.method === 'DELETE') {
            const g = csrfGuard(req)
            if (g) { sendJson(g[0], { ok: false, error: g[1].error }); return }
            if (name === '') { sendJson(400, { ok: false, error: '缺少预设名' }); return }
            const removed = removeUserArt(name)
            sendJson(200, { ok: true, removed })
            return
          }

          if (req.method !== 'GET') {
            sendJson(405, { ok: false, error: 'Method not allowed' })
            return
          }

          const art = resolvePersonaArt(name)
          if (!art) {
            sendJson(404, { ok: false, error: `没有可用的插画：${name || '(空)'}` })
            return
          }
          const body = readFileSync(art.file)
          res.writeHead(200, {
            'content-type': art.mime,
            'content-length': String(body.length),
            // 用户图不可长期缓存（换图要立刻生效，客户端还会带 v=）；包内图路径即内容标识。
            'cache-control': art.user ? 'no-store' : 'public, max-age=86400'
          })
          res.end(body)
        } catch (err) {
          sendJson(500, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// ==================== 变更记录 ====================

// 解析 ?limit=。非法值一律当作「没给」而不是报错：这是一个纯展示参数，
// 为一个拼错的查询串返回 400 只会让客户端多写一段没必要的错误处理。
function parseLimit(rawUrl) {
  try {
    const raw = new URL(String(rawUrl || ''), 'http://localhost').searchParams.get('limit')
    if (raw === null) return null
    const value = Number.parseInt(raw, 10)
    if (!Number.isFinite(value) || value <= 0) return null
    return Math.min(value, MAX_READ_LINES)
  } catch {
    return null
  }
}

// 只读筛选参数：source / action 支持逗号分隔多值，按白名单取值；非法值忽略，
// 不因为一个筛选参数把整个列表读接口打挂。
function parseHistoryFilter(rawUrl) {
  try {
    const q = new URL(String(rawUrl || ''), 'http://localhost').searchParams
    const pick = (key, allowed) => {
      const raw = q.get(key)
      if (!raw) return null
      const values = [...new Set(raw.split(',').map((v) => v.trim()).filter((v) => allowed.includes(v)))]
      return values.length > 0 ? values : null
    }
    return { source: pick('source', HISTORY_SOURCES), action: pick('action', HISTORY_ACTIONS) }
  } catch {
    return { source: null, action: null }
  }
}

// ==================== 预设包导出 / 导入 ====================
//
// 只搬预设库，不碰活动配置与「关于你」（见 lib/export-import.mjs 文件头）。
// 导入走 commitConfig 唯一漏斗，于是新增的预设被记进审计（personas.added + action='import'），
// 可在时间线里撤销整次导入。
function registerTransferRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/export',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          // 直接返回纯包（不带 ok 信封）：下载后即为可再次导入的预设包，
          // 不把 HTTP 响应外壳混进用户保存的文件里。顶层可选 art 携带用户为
          // 自建预设上传的插画，换机 / 分享时不再丢图。
          const artOf = (name) => {
            const art = resolveUserArt(name)
            return art ? { buf: readFileSync(art.file), mime: art.mime } : null
          }
          send(res, 200, exportPayload(await loadConfig(), artOf))
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/import',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const parsed = await readJsonBody(req, MAX_EXPORT_BYTES)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const verdict = validateImportPayload(parsed.body)
          if (!verdict.ok) {
            send(res, 400, {
              ok: false,
              error: `预设包不合法：${formatFieldErrors(verdict.errors)}`,
              errors: verdict.errors
            })
            return
          }
          // 报告在队列内的 mutate 里算，保证并发导入时回报的是真实合并结果。
          let report = null
          const { config: updated, entry } = await commitConfig((current) => {
            report = applyImportToConfig(current, verdict.payload)
            return report.config
          }, { source: 'web', action: 'import' })
          // 插画只给本次新增的预设落盘；同名预设（冲突或内容相同）绝不覆盖用户现有插画。
          // 写盘失败不回滚已提交的配置，但如实回报，方便用户重导。
          const artErrors = {}
          const art = verdict.payload && verdict.payload.art ? verdict.payload.art : {}
          for (const name of report.added) {
            const item = art[name]
            if (!item) continue
            try {
              writeUserArt(name, item.buf, item.mime)
            } catch (err) {
              artErrors[name] = String(err.message || err)
            }
          }
          send(res, 200, {
            ok: true,
            added: report.added,
            conflicts: report.conflicts,
            unchanged: report.unchanged,
            ...(Object.keys(artErrors).length > 0 ? { artErrors } : {}),
            entry,
            ...personaLibrary(updated)
          })
        } catch (err) {
          const status = err && err.httpStatus ? err.httpStatus : 500
          send(res, status, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// 变更记录的四条路由：列表 / 撤销 / 恢复预设 / 清空。
//
// 一律先校验 req.method（同文件其余写路由的规矩，来自 /api/soul/config/reset
// 曾经任何方法——包括 GET——都能触发破坏性写入的教训）。
//
// 撤销与恢复预设都走唯一漏斗 commitConfig，于是「我撤销过一次」本身也留下一条记录：
// 审计因此是链条而不是快照，能看出「改了、撤了、又改回去」。
function registerHistoryRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // 列表（最新在前）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/history',
      handler: async (req, res) => {
        try {
          if (req.method !== 'GET') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const read = await readHistoryFile(historyPath())
          // max 必须来自**当前配置**（用户改了保留条数，UI 的「最多保留 N 条」就得跟着变）；
          // 读配置失败时回退默认值 —— 列表读取不该因为配置层的抖动而 500。
          let maxEntries
          try {
            maxEntries = (await loadConfig()).historyMaxEntries
          } catch {
            maxEntries = undefined
          }
          const payload = toHistoryResponse(read, lastHistoryFailure, maxEntries)
          // 筛选前的总条数：界面在筛选态要说清「筛选结果 N 条 · 共 M 条」，
          // 否则「清空记录」很容易被误当成只清当前筛选出的那几条。
          const total = payload.entries.length
          // 筛选下拉只列当前记录里真实出现过的来源/动作（+「全部」），不摆 0 条的枚举选项。
          // 从筛选前的全量条目推导，这样切换筛选时仍能看到其它可选项。
          const facets = {
            sources: [...new Set(payload.entries.map((entry) => entry.source).filter(Boolean))],
            actions: [...new Set(payload.entries.map((entry) => entry.action).filter(Boolean))]
          }
          // 只读筛选（?source= / ?action=）在 limit 之前应用，且不动 max / warning。
          payload.entries = filterHistoryEntries(payload.entries, parseHistoryFilter(req.url))
          // ?limit= 只影响本次返回的条数，**不动 max** —— max 是容量上限（压实后保多少条），
          // 拿它当「本次有多少条」用，客户端会在两种含义之间猜。
          const limit = parseLimit(req.url)
          if (limit !== null && payload.entries.length > limit) {
            payload.entries = payload.entries.slice(0, limit)
          }
          send(res, 200, { ok: true, total, facets, ...payload })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 变更记录导出（只读、纯 JSON 包，下载即可留档；支持与列表相同的筛选参数）。
    // 条目含 before 里的昵称 / 职业 / 自述 / 自定义指令原文，故与预设包一样不带 ok 信封，
    // 明确是「用户主动下载的文件」而不是 API 响应。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/history/export',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const read = await readHistoryFile(historyPath())
          const entries = filterHistoryEntries(toHistoryResponse(read, null, undefined).entries, parseHistoryFilter(req.url))
          send(res, 200, { version: 1, exportedAt: new Date().toISOString(), entries })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 撤销：把配置退回到目标条目**发生之前**的状态（连带撤销它之后的所有改动）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/history/rollback',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const id = typeof (parsed.body && parsed.body.id) === 'string' ? parsed.body.id : ''
          if (!id) {
            send(res, 400, { ok: false, error: '缺少要撤销的记录 id' })
            return
          }

          let plan = null
          let targetEntry = null
          const { config: updated, changed, promptChanged, entry } = await commitConfig(async (current) => {
            // 记录必须在**队列内**读：放到队列外读会与并发写入形成窗口，规划建立在
            // 已被别人改过的配置上，指纹校验随后报出一个看起来像「数据损坏」的
            // diverged，把排查方向带偏。
            const read = await readHistoryFile(historyPath())
            if (read.error) throw httpError(500, read.error)
            targetEntry = read.entries.find((item) => item.id === id) || null
            plan = planRollback(read.entries, current, id)
            if (!plan.ok) {
              if (plan.reason === 'missing') {
                throw httpError(400, `找不到这条变更记录：${id}。它可能已被清空或压实淘汰。`)
              }
              // diverged：配置与记录不同步（有人手改过配置文件）。不给一个猜出来的结果。
              throw httpError(409, '记录与当前配置对不上，无法撤销。可能有人手工改过配置文件。')
            }
            // 补丁为空是**合法**结果（目标那次改动已被后续改动改回来了），
            // 此时不改任何字段、也不会留下记录，由 unchanged 告诉客户端「已经是最新」。
            if (
              Object.keys(plan.patch).length === 0 &&
              !plan.workspaces.changed &&
              !plan.personas.changed
            ) return { ...current }
            const next = { ...current, ...plan.patch }
            if (plan.workspaces.changed) {
              next.workspaces = workspacesValueOf(plan.workspaces.scopes)
            }
            if (plan.personas.changed) {
              next.personas = plan.personas.library
            }
            return next
          }, { source: 'rollback', action: 'rollback' })

          // 仅影响 Agent 行为的字段变化才刷新提示词注入（与其余写路径同一门控）。
          // workspaces 不在 PROMPT_INPUT_FIELDS 里，但改绑会影响装配时的人设，必须单独算。
          if (promptChanged.length > 0 || changed.includes('workspaces')) refreshPromptAndInject(ctx, updated)

          // 撤销导入时清掉随包落盘、且当前配置已不再引用的插画；
          // 若同名预设后来被重建，则保留它的插画，不误伤。
          if (targetEntry && targetEntry.action === 'import' && Array.isArray(targetEntry.personas?.added)) {
            const library = updated.personas || {}
            for (const name of targetEntry.personas.added) {
              if (!Object.prototype.hasOwnProperty.call(library, name)) {
                try { removeUserArt(name) } catch { /* 文件本来就不存在就算了 */ }
              }
            }
          }

          send(res, 200, {
            ok: true,
            config: updated,
            changed,
            skipped: plan ? plan.skipped : [],
            reversed: plan ? plan.reversed : [],
            unchanged: changed.length === 0 && !(plan && (plan.workspaces.changed || plan.personas.changed)),
            entry,
            deliveryWarning: deliveryProblemText(updated)
          })
        } catch (err) {
          const status = err && err.httpStatus ? err.httpStatus : 500
          send(res, status, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })

    // 恢复预设：只对「删除预设」这类条目有意义（条目里带着被删条目的内容）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/history/restore-persona',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const id = typeof (parsed.body && parsed.body.id) === 'string' ? parsed.body.id : ''
          if (!id) {
            send(res, 400, { ok: false, error: '缺少记录 id' })
            return
          }

          const restored = []
          const skipped = []
          const { config: updated, changed, entry } = await commitConfig(async (current) => {
            const read = await readHistoryFile(historyPath())
            if (read.error) throw httpError(500, read.error)
            const index = findEntryIndex(read.entries, id)
            if (index < 0) {
              throw httpError(400, `找不到这条变更记录：${id}。它可能已被清空或压实淘汰。`)
            }
            const removed = read.entries[index].personas.removed
            if (removed.length === 0) {
              throw httpError(400, '这条记录里没有被删除的预设，无法恢复。')
            }
            const personas = clonePersonas(current.personas)
            for (const item of removed) {
              // 逐个校验、逐个说明为什么没恢复。**绝不静默覆盖同名条目**：
              // 删掉「架构师」之后完全可能又新建了一个同名但内容不同的预设，
              // 此时「恢复」若是直接写回，等于把用户后来的编辑悄悄扔掉。
              const personaName = sanitizePersonaName(item.name)
              if (!personaName) {
                skipped.push({ name: item.name, reason: 'invalid-name' })
                continue
              }
              if (isBuiltinPersona(personaName)) {
                skipped.push({ name: personaName, reason: 'builtin' })
                continue
              }
              if (hasOwn(personas, personaName)) {
                skipped.push({ name: personaName, reason: 'exists' })
                continue
              }
              personas[personaName] = { ...item.entry }
              restored.push(personaName)
            }
            if (restored.length === 0) {
              throw httpError(400, `没有可恢复的预设：${skipped.map((item) => item.name).join('、')}`)
            }
            return { ...current, personas }
          }, { source: 'restorePersona', action: 'restorePreset' })

          // 预设库变化不触发会话注入（diffKeys 本就跳过 personas），故此处不刷新提示词
          send(res, 200, { ok: true, restored, skipped, changed, entry, ...personaLibrary(updated) })
        } catch (err) {
          const status = err && err.httpStatus ? err.httpStatus : 500
          send(res, status, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })

    // 清空：隐私出口（记录里有昵称 / 职业 / 介绍 / 自定义指令的原文）
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/history/clear',
      handler: async (req, res) => {
        // CSRF 防护（0.13.0）：清空审计是破坏性写入口，不走 readJsonBody，单独守卫
        const g2 = csrfGuard(req)
        if (g2) { send(res, g2[0], g2[1]); return }
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          // 借配置写队列串行：记录是在提交路径里写的，清空若不入队就会与并发的追加
          // 撞在一起 —— 最坏的结果是「刚清完又冒出一条」，用户会以为清空没生效。
          const removed = await enqueueConfigWrite(async () => {
            const count = await clearHistoryFile(historyPath())
            lastHistoryFailure = null
            return count
          })
          send(res, 200, { ok: true, removed })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// ==================== 工作区绑定路由 ====================

// 绑定表的写队列。与配置队列（enqueueConfigWrite）**刻意是两个实例**（设计 §4.3）：
// 两套数据在因果上无关 —— 绑定的写入不依赖配置的当前值，反之亦然 —— 共用一个队列
// 只会把两者的延迟叠在一起，一次慢写的绑定请求会挡住配置保存。
let bindingsWriteQueue = Promise.resolve()

function enqueueBindingsWrite(task) {
  const run = bindingsWriteQueue.then(task)
  bindingsWriteQueue = run.then(() => {}, () => {})
  return run
}

/**
 * 会话是否「从未产生对话」—— 即日志里没有一条 user/assistant 消息。
 *
 * 为什么需要它：这类会话**折叠不出标题**（foldSessionTitle 要读消息），
 * 界面只能退回短 id（`2c8f20e5`）。用户看到一串 id 会以为是脏数据，
 * 所以要把「从未对话过的空会话」如实标出来（并默认隐藏）。
 *
 * ── 判据怎么定下来的（两次试错）──
 *
 * 1) 先用「日志 < 8KB」近似 —— **不可靠**：真实空会话从 8.6KB 到 22.6KB
 *    都有（日志里除了系统事件，还有 dsh-soul 自己注入的人设配置快照
 *    `agent/inbox/spliced`，字数不少）。
 * 2) 改成「只解第一帧找消息」—— **更糟**：真实对话在后面的帧里，
 *    实测把 18 个有对话的会话误判成空。误判会让用户以为会话内容丢了，
 *    比显示一串 id 严重得多。
 *
 * 所以只能**逐帧解压**，找到第一条消息就停（大多数有对话的会话在前几帧
 * 就能命中，不必解完整条日志）。
 *
 * 宁可漏判（显示短 id）也不误判（把有对话的标成空）。
 *
 * @returns {boolean} true = 确实没有对话
 */
function looksLikeBlankSession(dir, sessionId) {
  if (typeof dir !== 'string' || !existsSync(dir)) return false
  let file = null
  try {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.startsWith('session')) continue
      const full = join(dir, f.name)
      if (file === null) file = full
      else if (f.name.includes('v4')) file = full
    }
  } catch {
    return false
  }
  if (file === null) return false

  let buf
  try {
    buf = readFileSync(file)
  } catch {
    return false
  }

  ensureBlankCacheLoaded()
  // 缓存命中：同一会话的日志没变过（mtime 相同）就直接用上次结论。
  // 判空要逐帧解压，34 个会话实测 365-627ms —— 全在点开面板的关键路径上。
  const cacheKey = String(sessionId || '') + '|' + String(statSync(file).mtimeMs)
  if (blankSessionCache.has(cacheKey)) return blankSessionCache.get(cacheKey)
  const remember = (verdict) => {
    blankSessionCache.set(cacheKey, verdict)
    // 攒几次再落盘：单次写文件比解压还贵，不能每个会话都写一遍。
    pendingBlankWrites += 1
    if (pendingBlankWrites >= 8) {
      pendingBlankWrites = 0
      persistBlankCache()
    }
    return verdict
  }

  // 非 zstd（纯文本日志）：直接找
  if (buf.length < 4 || buf.readUInt32BE(0) !== 0x28b52ffd) {
    return remember(!hasMessageEvent(buf.toString('utf8')))
  }

  // zstd 多帧：逐帧解，找到消息就提前返回 false
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts = []
  let i = 0
  while ((i = buf.indexOf(magic, i)) >= 0) { starts.push(i); i += 4 }
  if (starts.length === 0) return false

  for (let k = 0; k < starts.length; k++) {
    const from = starts[k]
    const to = k + 1 < starts.length ? starts[k + 1] : buf.length
    let chunk
    try {
      chunk = zstdDecompressSync(buf.subarray(from, to)).toString('utf8')
    } catch {
      continue
    }
    if (hasMessageEvent(chunk)) return remember(false)
  }
  // 全部帧都没有消息 ⇒ 空会话
  return remember(true)
}

/**
 * 空会话判定的缓存：`${sessionId}|${mtimeMs}` → boolean。
 *
 * 为什么要缓存：判空要**逐帧解压**日志（不能只看文件大小，也不能只解首帧
 * —— 两者都实测误判过）。34 个会话逐个解压实测 365-627ms，全花在用户
 * 点开面板的关键路径上，于是出现「加载中」一闪。
 *
 * 用 mtime 做缓存键：日志一旦追加就会更新 mtime，届时自动失效重算。
 * 会话一旦开始对话就永远有消息，所以这个缓存不会「过期成错的」。
 */
const blankSessionCache = new Map()

// 判空结果的**落盘**副本：`$DSH_HOME/soul-blank-sessions.json`。
//
// 只存内存的话，进程重启后第一次打开面板仍要逐帧解压 34 个会话（~400ms），
// 那一瞬就是「加载中」的来源。落盘后重启也能直接命中。
//
// 键是 `${sessionId}|${mtime}`：日志追加后 mtime 变化，旧结论自动失效。
// 文件损坏/读不出来就当作空缓存（绝不因此报错）。
const BLANK_CACHE_FILE = 'soul-blank-sessions.json'
let blankCacheLoaded = false
let pendingBlankWrites = 0

/** 把落盘缓存读进内存（进程内只做一次）。 */
function ensureBlankCacheLoaded() {
  if (blankCacheLoaded) return
  blankCacheLoaded = true
  try {
    const file = join(dirname(configPath()), BLANK_CACHE_FILE)
    if (!existsSync(file)) return
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return
    for (const key of Object.keys(parsed)) {
      if (typeof parsed[key] === 'boolean') blankSessionCache.set(key, parsed[key])
    }
  } catch {
    // 缓存坏了不影响功能：当作空缓存，重新算即可
  }
}

/** 把内存缓存写回磁盘（失败静默 —— 这是纯优化，不是数据）。 */
function persistBlankCache() {
  try {
    const file = join(dirname(configPath()), BLANK_CACHE_FILE)
    const out = {}
    for (const [key, value] of blankSessionCache) out[key] = value
    writeFileSync(file, JSON.stringify(out), 'utf8')
  } catch {
    // 写不进去就只留内存缓存
  }
}

/** 文本里是否出现过真实的对话消息事件。 */
function hasMessageEvent(text) {
  if (typeof text !== 'string' || text === '') return false
  return /"type"\s*:\s*"(user\/message|assistant\/message)"/.test(text)
}

/**
 * 扫描宿主的会话目录，得出**每个工作区的最近活跃时间**。
 *
 * 为什么必须这么做：宿主的 workspaceRegistry.list() 只给 id/title/path/sessionIds，
 * **没有任何时间字段**（实测确认）。而总览页要按「最近活跃」排序工作区，
 * 唯一的可靠来源是会话文件的 mtime —— 会话按工作区目录分文件夹存放：
 *
 *   $DSH_HOME/sessions/--D-AliuProject-dsh-plugin--/<sessionId>/session.v4.jsonl.zstd
 *
 * 匹配方式：把工作区 path **正向编码**成目录名再精确比较（见 lib/session-dir.mjs
 * 的说明 —— 反向解码有损，dsh-plugin 会被解成 dsh\plugin）。
 *
 * 任何一步失败都不抛错：排序是锦上添花，不能因为读不到目录就让整页打不开。
 *
 * @returns {{ byWorkspace: Map<string, number>, scanned: boolean, reason: string|null }}
 *   byWorkspace — workspaceId → 最近活跃的毫秒时间戳
 *   scanned     — 是否真的扫过（false 时 byWorkspace 为空，界面应显示「未知」）
 */
function scanWorkspaceActivity(ctx, configPath) {
  const out = new Map()
  const fail = (reason) => ({ byWorkspace: out, scanned: false, reason })

  let registry
  try {
    registry = ctx.get('workspaceRegistry')
  } catch {
    return fail('workspaceRegistry 不可用')
  }
  if (!registry || typeof registry.list !== 'function') return fail('workspaceRegistry 不可用')

  let workspaces
  try {
    workspaces = registry.list()
  } catch (err) {
    return fail(`列出工作区失败：${String((err && err.message) || err)}`)
  }
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    return { byWorkspace: out, scanned: true, reason: null }
  }

  // 会话根目录与 soul-config.json 同级（$DSH_HOME/sessions）
  const sessionsRoot = join(dirname(configPath), 'sessions')
  if (!existsSync(sessionsRoot)) {
    // 目录不存在不是错误：可能从没跑过会话。如实标记「扫过了，但没数据」
    return { byWorkspace: out, scanned: true, reason: null }
  }

  let dirNames
  try {
    dirNames = readdirSync(sessionsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch (err) {
    return fail(`读取会话目录失败：${String((err && err.message) || err)}`)
  }

  // 工作区 id → path
  const pathOfId = new Map()
  const paths = []
  for (const ws of workspaces) {
    const id = ws && ws.id !== undefined ? String(ws.id) : ''
    const p = ws && typeof ws.path === 'string' ? ws.path : ''
    if (id === '' || p === '') continue
    pathOfId.set(id, p)
    paths.push(p)
  }
  if (paths.length === 0) return { byWorkspace: out, scanned: true, reason: null }

  // 目录名 → 工作区 path（正向编码精确匹配）
  const dirToPath = matchSessionDirsToWorkspaces(dirNames, paths)
  if (dirToPath.size === 0) return { byWorkspace: out, scanned: true, reason: null }

  // path → id（用于回填）
  const idOfPath = new Map()
  for (const [id, p] of pathOfId) {
    const key = pathCompareKey(p)
    if (!idOfPath.has(key)) idOfPath.set(key, id)
  }

  for (const [dir, wsPath] of dirToPath) {
    const id = idOfPath.get(pathCompareKey(wsPath))
    if (id === undefined) continue
    const newest = newestMtimeUnder(join(sessionsRoot, dir))
    if (newest === null) continue
    const prev = out.get(id)
    if (prev === undefined || newest > prev) out.set(id, newest)
  }

  return { byWorkspace: out, scanned: true, reason: null }
}

/**
 * 取一个目录下（递归两层：工作区目录 → 会话目录 → 文件）最新文件的 mtime。
 *
 * 只递归两层就够了（结构固定为 <工作区>/<会话>/<文件>），不做无界遍历 ——
 * 会话目录下可能有几百个会话，但每层只 stat 目录本身与文件，成本可控。
 *
 * @returns {number|null} 毫秒时间戳；读不到返回 null（不抛错）
 */
/**
 * 取一个目录下最新**文件**的 mtime。
 *
 * ⚠️ 与会话目录结构有关：`<工作区>/<会话 id>/session.v4.jsonl.zstd` ——
 * 会话目录里直接就是文件。所以这里只看文件，不看子目录。
 * 曾误用 newestMtimeUnder（那是给工作区目录用的，只递归子目录里的文件），
 * 结果是每个会话的活跃时间都是 null，界面上全部显示「无会话」。
 *
 * @returns {number|null} 毫秒时间戳；读不到返回 null（不抛错）
 */
function newestMtimeInDir(dir) {
  let newest = null
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const f of entries) {
    if (!f.isFile()) continue
    try {
      const ms = statSync(join(dir, f.name)).mtimeMs
      if (Number.isFinite(ms) && (newest === null || ms > newest)) newest = ms
    } catch {
      // 单个文件 stat 失败不影响整体
    }
  }
  return newest
}

/** 会话目录名 → 会话 id。目录名可能带 `session-` 前缀（历史格式），剥掉。 */
function sessionIdFromDirName(dirName) {
  const raw = typeof dirName === 'string' ? dirName.trim() : ''
  if (raw === '') return null
  return raw.startsWith('session-') ? raw.slice('session-'.length) : raw
}

/**
 * 批量取会话标题。**宿主没有公开的「按 id 取标题」以外的方式** ——
 * 标题是事件流折叠出来的（foldSessionTitle），只能问 sessionQuery。
 *
 * 拿不到就不给（返回空 Map），界面退回显示短 id：标题是锦上添花，
 * 不能因为它让整个面板打不开。
 */
/**
 * 标题缓存：sessionId（无前缀）→ 标题。
 *
 * 标题是**折叠出来的**（要读完整事件流），单次很贵（34 个会话约 5 秒）。
 * 但它不会变 —— 同一会话的标题折叠一次就够。缓存让第二次打开面板
 * 从数秒变成即时。
 *
 * 只在进程内缓存，不落盘：标题不是配置，丢了重新折叠即可。
 */
const sessionTitleCache = new Map()

async function readSessionTitles(ctx, ids) {
  const out = new Map()
  if (!Array.isArray(ids) || ids.length === 0) return out

  // 先吃缓存，只把未命中的交给宿主
  const missing = []
  for (const id of ids) {
    const key = normalizeSessionId(id)
    if (key === '') continue
    const hit = sessionTitleCache.get(key)
    if (typeof hit === 'string') out.set(key, hit)
    else missing.push(key)
  }
  if (missing.length === 0) return out

  let service
  try {
    service = ctx.get('sessionQuery')
  } catch {
    return out
  }
  if (!service) return out

  // ⚠️ **不能拿注册表的 id 直接查标题**。
  // 工作区注册表存的是 `session-0ea71bdb-…`（带前缀），而宿主内部
  // （`sessions.get()`、持久化记录、`readTitleSnapshots`）用的是**无前缀**的
  // `0ea71bdb-…`。用带前缀的 id 去查会整批 rejected，界面于是只剩短 id
  // —— 用户看到的就是「全都显示 8 位 ID」。
  //
  // 但也不能盲猜：不同版本、不同后端下 header.id 的形式可能不同。
  // 所以先问一次 `listSessions()` 拿到**真实 id 与它的对应关系**，
  // 再用真实 id 查标题。多一次调用，但换来正确性。
  const realIdByNorm = new Map()
  if (typeof service.listSessions === 'function') {
    try {
      const records = await service.listSessions()
      for (const record of records || []) {
        const header = record && record.header
        if (!header || header.id === undefined) continue
        const norm = normalizeSessionId(header.id)
        if (norm !== '' && !realIdByNorm.has(norm)) realIdByNorm.set(norm, String(header.id))
      }
    } catch {
      // 列不出来就退回「直接用传入的 id 试一次」
    }
  }

  const queryIds = []
  const normOfQuery = new Map() // 传给服务的 id → 规范化 id
  for (const norm of missing) {
    const real = realIdByNorm.get(norm) || norm
    queryIds.push(real)
    normOfQuery.set(real, norm)
  }
  if (queryIds.length === 0) return out
  if (typeof service.readTitleSnapshots !== 'function') return out

  // 标题读取要**限时**：readTitleSnapshots 会为每个会话折叠整条事件流，
  // 会话多时单次可达数秒。它是可选的附加信息 —— 超时就放弃，
  // 让界面用短 id，而不是把一个可选的装饰拖成整页的等待。
  const TIMEOUT_MS = 8000
  let timer = null
  try {
    const observations = await Promise.race([
      service.readTitleSnapshots(queryIds),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), TIMEOUT_MS)
        if (timer && typeof timer.unref === 'function') timer.unref()
      })
    ])
    if (observations === null) return out
    for (const observation of observations || []) {
      if (!observation || observation.status === 'rejected') continue
      const title = observation.value && observation.value.title
        && typeof observation.value.title.title === 'string'
        ? observation.value.title.title.trim()
        : ''
      if (title === '' || title === 'untitled') continue
      const key = normOfQuery.get(String(observation.sessionId))
        || normalizeSessionId(observation.sessionId)
      if (key === '') continue
      // 写回缓存：下次同一会话直接命中
      sessionTitleCache.set(key, title)
      out.set(key, title)
    }
  } catch {
    // 读标题失败不影响清单
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
  return out
}
function newestMtimeUnder(workspaceDir) {
  let newest = null
  const bump = (ms) => {
    if (Number.isFinite(ms) && (newest === null || ms > newest)) newest = ms
  }
  let sessionDirs
  try {
    sessionDirs = readdirSync(workspaceDir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of sessionDirs) {
    if (!entry.isDirectory()) continue
    const sessionDir = join(workspaceDir, entry.name)
    let files
    try {
      files = readdirSync(sessionDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.isFile()) continue
      try {
        bump(statSync(join(sessionDir, f.name)).mtimeMs)
      } catch {
        // 单个文件 stat 失败不影响整体
      }
    }
  }
  return newest
}

/**
 * 会话 id 的规范形式（去掉 `session-` 前缀）。
 *
 * 磁盘目录两种形式都有（`0ea71bdb-…` 与 `session-00f2c9aa-…`），
 * 而注册表统一带前缀 —— 比较前必须归一，否则同一个会话会被当成两个。
 */
function normalizeSessionId(id) {
  return String(id === undefined || id === null ? '' : id).replace(/^session-/, '')
}

/**
 * 归档集合。**宿主没有暴露它的读取方法**（workspaceRegistry 只有
 * archiveSession / unarchiveSession），只能读持久化状态文件。
 *
 * 位置：`$DSH_HOME/storages/workspace.json` 的 `global.archivedSessionIds`。
 * 这是宿主的内部存储格式（带 version 字段），所以：
 *   - 读不到 / 解析失败 / 结构不对 ⇒ 返回 null，调用方据此**如实说明**
 *     「归档状态未知」，而不是假装没有归档会话
 *   - 绝不写这个文件
 *
 * @returns {Set<string>|null} 规范化后的会话 id 集合；读不到返回 null
 */
function readArchivedSessionIds() {
  const file = join(dirname(configPath()), 'storages', 'workspace.json')
  if (!existsSync(file)) return null
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'))
    const list = state && state.global && state.global.archivedSessionIds
    if (!Array.isArray(list)) return null
    return new Set(list.map(normalizeSessionId))
  } catch {
    return null
  }
}

/**
 * 子代理会话的 id 集合（只取有父级的记录）。
 *
 * 侧栏只列**根会话**，子代理会话挂在父会话下、单独不占一行。总览要与侧栏
 * 数量一致，就必须同样排除它们 —— 否则「工作区显示 4 个，总览列出 10 个」。
 *
 * @returns {Promise<Set<string>|null>} 读不到返回 null（调用方如实说明）
 */
async function readChildSessionIds(ctx) {
  let service
  try {
    service = ctx.get('sessionQuery')
  } catch {
    return null
  }
  if (!service || typeof service.listSessions !== 'function') return null
  try {
    const records = await service.listSessions()
    const out = new Set()
    for (const record of records || []) {
      const header = record && record.header
      if (!header) continue
      // 字段名两版都认：parent / parentSessionId
      const parent = header.parent !== undefined ? header.parent : header.parentSessionId
      if (parent === undefined || parent === null || parent === '') continue
      out.add(normalizeSessionId(header.id))
    }
    return out
  } catch {
    return null
  }
}

/**
 * 总览面板用的会话清单 —— **口径与侧栏一致**。
 *
 * 口径（逐条都是从真实数据对出来的）：
 *   1. 成员来自 `workspaceRegistry` 的 `sessionIds`（宿主持久化的归属），
 *      不是扫磁盘 —— 磁盘上有 25 个孤儿目录（会话已从工作区移除但目录还在）
 *   2. 排除归档（`archivedSessionIds`，读 storages/workspace.json）
 *   3. 排除子代理会话（有父级的），侧栏不单独列它们
 *   4. 活跃时间取会话目录下最新文件的 mtime
 *   5. 标题向 `sessionQuery.readTitleSnapshots` 要（事件流折叠的，别处没有）
 *
 * 每一步都可能缺服务/缺文件，一律降级并在 `filtersApplied` 里如实回报 ——
 * 数字对不上时用户能看出是哪一步没做成，而不是只看到一个可疑的数字。
 *
 * @returns {Promise<{sessions: Array, filtersApplied: object}>}
 */
/**
 * @param {object} config
 * @param {boolean} withTitles
 *   是否顺带读会话标题。**默认 false** —— 读标题走
 *   `sessionQuery.readTitleSnapshots`，它要为每个会话折叠整条事件流
 *   （实测 34 个会话约 5 秒）。而标题只是锦上添花：先让面板立刻画出
 *   工作区与数量，标题由客户端随后单独补一次，用户就不必盯着「加载中」。
 */
async function listSessionsForOverview(ctx, config, withTitles = false) {
  const filtersApplied = { archived: false, children: false, registry: false }

  let workspaces = []
  try {
    const registry = ctx.get('workspaceRegistry')
    if (registry && typeof registry.list === 'function') workspaces = registry.list() || []
  } catch {
    workspaces = []
  }
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    return { sessions: [], filtersApplied }
  }
  filtersApplied.registry = true

  const archived = readArchivedSessionIds()
  filtersApplied.archived = archived !== null
  const childIds = await readChildSessionIds(ctx)
  filtersApplied.children = childIds !== null

  const sessionsRoot = join(dirname(configPath()), 'sessions')

  // 收集：工作区 → 会话 id
  const collected = []
  for (const ws of workspaces) {
    const workspaceId = ws && ws.id !== undefined ? String(ws.id) : ''
    const wsPath = ws && typeof ws.path === 'string' ? ws.path : ''
    if (workspaceId === '' || wsPath === '') continue
    let ids
    try {
      ids = ws.sessionIds
    } catch {
      // 单个工作区的 getter 抛错不该让整张清单失败（宿主注释：候选会话可能已被移出）
      continue
    }
    if (!Array.isArray(ids) || ids.length === 0) continue

    // 该工作区在磁盘上的目录（正向编码，绝不反向解码去猜）
    const dirName = encodeSessionDirName(wsPath)
    const baseDir = dirName === null ? null : join(sessionsRoot, dirName)

    for (const raw of ids) {
      const norm = normalizeSessionId(raw)
      if (norm === '') continue
      if (archived !== null && archived.has(norm)) continue
      if (childIds !== null && childIds.has(norm)) continue
      collected.push({
        id: String(raw),
        norm,
        workspaceId,
        baseDir
      })
    }
  }

  if (collected.length === 0) return { sessions: [], filtersApplied }

  // 活跃时间：会话目录下最新文件（目录名两种形式都试）
  for (const s of collected) {
    let ms = null
    if (s.baseDir !== null && existsSync(s.baseDir)) {
      for (const candidate of [s.norm, 'session-' + s.norm]) {
        const dir = join(s.baseDir, candidate)
        if (!existsSync(dir)) continue
        const found = newestMtimeInDir(dir)
        if (found !== null && (ms === null || found > ms)) ms = found
      }
    }
    s.lastActiveAt = ms
  }

  // 标题：先用注册表形式，拿不到再用规范化形式（两版 id 都可能被识别）
  // withTitles=false 时整段跳过 —— 这是「点开就显示」的关键。
  const titles = new Map()
  if (withTitles) {
    // ⚠️ 必须用**无前缀** id 去查：宿主 `sessions.get(id)` 与持久化记录的 key
    // 都是无前缀形式（磁盘目录名就是 `0ea71bdb-…`，没有 `session-`）。
    // 而工作区注册表存的是带前缀的 `session-0ea71bdb-…` —— 直接用注册表的 id
    // 去查会全部 rejected，界面于是只剩短 id（用户看到「全都显示 8 位 ID」）。
    const found = await readSessionTitles(ctx, collected.map((s) => s.norm))
    for (const [id, title] of found) {
      const norm = normalizeSessionId(id)
      if (!titles.has(norm)) titles.set(norm, title)
    }
  }

  const out = []
  for (const s of collected) {
    // 生效人设：与真实装配同一条路径（工作区覆盖 + sidecar 覆盖都在里面）
    let persona = null
    let hasOverride = false
    try {
      const override = await loadSessionOverride(s.id)
      hasOverride = sessionOverrides.has(String(s.id)) || override !== null
      const resolved = configForScope(config, null, s.workspaceId, override)
      persona = resolveActivePersonaName(resolved.config)
    } catch {
      persona = null
    }
    // 从未对话过的会话：日志里只有系统事件，折叠不出标题。
    // 如实标成 blank，界面用「空会话」而不是一串 id 来显示。
    let blank = false
    if (s.baseDir !== null) {
      for (const candidate of [s.norm, 'session-' + s.norm]) {
        const dir = join(s.baseDir, candidate)
        if (!existsSync(dir)) continue
        blank = looksLikeBlankSession(dir, s.norm)
        break
      }
    }
    out.push({
      id: s.id,
      title: titles.get(s.norm) || null,
      workspaceId: s.workspaceId,
      lastActiveAt: s.lastActiveAt,
      persona,
      hasOverride,
      blank,
      live: false
    })
  }

  // 活会话标记：只作为「运行中」提示，不参与成员判定
  try {
    const agents = ctx.get('agents')
    if (agents && typeof agents.list === 'function') {
      const liveIds = new Set((agents.list() || []).map((a) => normalizeSessionId(a && a.id)))
      for (const s of out) s.live = liveIds.has(normalizeSessionId(s.id))
    }
  } catch {
    // 活会话缺席不算错误
  }

  // 活跃时间倒序；没有时间的排最后（不当作 0，那会让它们看似「很久以前」）
  out.sort((a, b) => {
    const am = typeof a.lastActiveAt === 'number' ? a.lastActiveAt : null
    const bm = typeof b.lastActiveAt === 'number' ? b.lastActiveAt : null
    if (am === null && bm === null) return 0
    if (am === null) return 1
    if (bm === null) return -1
    return bm - am
  })

  return { sessions: out, filtersApplied }
}

// 活动会话的目录与解析结果，供设置页回答「我这个项目现在是谁」。
//
// 为什么必须由宿主算：设置页的槽位 scope 是 `root`（设计 §7.7），它**拿不到
// sessionId**，也就拿不到会话 cwd。宿主遍历 agents.list() 是唯一权威的来源。
//
// 取 `session.header.cwd` 而不是工作区根：两者可能不同（工作区 D:\AliuProject、
// 会话 cwd D:\AliuProject\dsh-plugin），显示错粒度会让用户绑错层级。
function describeActiveSessions(ctx, config) {
  const out = []
  const agents = ctx.get('agents')
  // 级联归属要用的映射：当场从 workspaceRegistry 建一次。
  // 不用全局 sessionWorkspaceIndex —— 那份由装配路径按需维护，设置页/详情页
  // 打开时可能还没建（实测为空），拿它会让 workspaceId 恒 null。
  const wsOfSession = (() => {
    const map = new Map()
    try {
      const registry = ctx.get('workspaceRegistry')
      if (!registry || typeof registry.list !== 'function') return map
      for (const ws of registry.list() || []) {
        const id = ws && ws.id !== undefined ? String(ws.id) : ''
        if (id === '') continue
        let ids
        try { ids = ws.sessionIds } catch { continue }
        for (const sid of Array.isArray(ids) ? ids : []) map.set(String(sid), id)
      }
    } catch {
      // 建不出来就不带归属：界面会把会话归到「未归属」组，不静默丢
    }
    return map
  })()
  if (!agents || typeof agents.list !== 'function') return out

  let listed
  try {
    listed = agents.list()
  } catch {
    // 列不出活动会话不是错误：设置页只是少一段「当前用的谁」，仍能管理绑定表。
    return out
  }

  for (const agent of listed) {
    const cwd = cwdOfAgent(agent)
    const id = agent && typeof agent.id === 'string' ? agent.id : null
    // 级联归属：总览页按工作区分组时要靠它。
    // 提到分支外，是因为「生效人设」的解析同样需要它 —— 工作区层不看这一格。
    const workspaceId = id === null ? null : (wsOfSession.get(String(id)) || null)
    // 生效人设必须走与真实装配**同一个解析函数**（三层全链 → 部分覆盖 → findActivePersonaName）。
    // 这里原先用 `configForCwd`，等价于 `configForScope(config, cwd, null, null)` ——
    // 注释写着「与真实装配同一条路径」，而装配早已换成带工作区与会话层的版本：一句失效的
    // 注释比没有注释更糟，它会让人以为这个 bug 不存在。
    // 会话层走内存缓存：装配那边也是同步取的，冷启动首轮两边同样按上层走（一致比精确优先）。
    const resolvedScope = configForScope(config, cwd, workspaceId, sessionOverridesOrNull(id))
    const effective = resolvedScope.config

    if (!cwd) {
      // cwd 缺席是宿主允许的情况（会话没有工作目录）。必须如实说出来 ——
      // 让用户对着空白猜「为什么绑了没生效」，不如直接告诉他这个会话没有目录。
      out.push({
        id,
        cwd: null,
        workspaceId,
        persona: resolveActivePersonaName(effective),
        binding: null,
        shadowed: [],
        provenance: resolvedScope.provenance
      })
      continue
    }

    const resolved = resolveBindingForCwd(cwd, config.personas)

    let binding = null
    if (resolved) {
      // 「直接绑定」与「继承自上级」的判别**必须在宿主做**：客户端拿原始串比较时，
      // Windows 上 `D:\项目A` 与 `d:\项目a` 会被判成不同目录，于是「就是本目录」
      // 被显示成「继承自上级」，用户会去找一条并不存在的父级绑定。
      const sameDir = compareKey(normalizeDirPath(resolved.dir)) === compareKey(normalizeDirPath(cwd))
      binding = { dir: resolved.dir, persona: resolved.persona, inherited: !sameDir }
    }

    out.push({
      id,
      cwd,
      workspaceId,
      persona: resolveActivePersonaName(effective),
      binding,
      shadowed: resolved ? resolved.shadowed : [],
      provenance: resolvedScope.provenance
    })
  }

  return out
}

// 绑定表的可读形态（列表 + 失效标注 + 解析结果）。
async function bindingsView(ctx) {
  const cache = await ensureBindings()
  const config = await loadConfig()

  // 失效引用：指向的人设已不存在。**不自动删除**（设计 §4.2）——用户可能只是临时
  // 删了那个预设、打算重命名回来。但必须显式标注，否则用户在目录里等一个永远
  // 不会来的人设。
  const invalid = []
  for (const dir of Object.keys(cache.bindings)) {
    const name = cache.bindings[dir]
    if (!resolvePersona(name, config.personas)) invalid.push({ dir, persona: name })
  }

  return {
    bindings: cache.bindings,
    invalid,
    dropped: cache.dropped,
    // warning 是「整表没读进来」或「有条目被丢弃」，与「一条都没绑」是两件事。
    warning: bindingsLoadFailure,
    max: MAX_BINDINGS,
    maxPathLength: MAX_PATH_LENGTH,
    sessions: await enrichSessionsWithOverride(ctx, config)
  }
}

/**
 * 给活动会话补上「这个会话有没有临时覆盖」，并说明覆盖成了谁。
 *
 * 为什么必须由宿主补：覆盖存 sidecar（$DSH_HOME/soul-sessions/），
 * 客户端拿不到；而「本会话覆盖」正是总览页最需要被看见的偏离 ——
 * 只有它会让会话偏离所属工作区的人设。
 *
 * 读失败不影响其它会话：那一条的 hasOverride 保持 false（宁可少标，不误标）。
 */
async function enrichSessionsWithOverride(ctx, config) {
  const sessions = describeActiveSessions(ctx, config)
  const out = []
  for (const s of sessions) {
    let hasOverride = false
    let overridePersona = null
    if (s.id !== null && s.id !== undefined) {
      const key = String(s.id)
      try {
        // 读一次 sidecar（会同时填充 sessionOverrides / sessionPersonaNames 缓存）
        const name = await recordedSessionPersonaName(key)
        hasOverride = sessionOverrides.has(key)
        overridePersona = name
      } catch {
        // 读不出来就不标：错标成「有覆盖」比漏标更误导
      }
    }
    out.push({ ...s, hasOverride, overridePersona })
  }
  return out
}

function registerBindingRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // 写完之后统一收尾：重载绑定表 → 刷新提示词并注入。
    //
    // 这是**第三类**会改变提示词的事实（设计 §6.4）：它不改 soul-config.json，
    // 所以 commitConfig 的 promptChanged 门控看不见它。绑定路由必须自己触发，
    // 否则「刚绑好，会话里却不生效，要新开会话才行」。
    const afterBindingsWrite = async (config) => {
      await loadBindings()
      const fresh = config || (await loadConfig())
      refreshPromptAndInject(ctx, fresh)
    }

    // GET = 读取（绑定表 + 当前活动会话的解析结果）；POST = 新增 / 改绑。
    //
    // 同一 (kind, path) 只能 register **一次**：宿主 dsh-host-webserver 的
    // `register()` 对重复路径直接 `throw new Error('webserver: duplicate exact
    // route "' + path + '"')`，而这里是 ctx.inject 回调 —— 一次重复注册会让
    // 整个插件装配失败。故方法分派必须写在 handler 内，这也正是本文件其余
    // 14 条路由的范式。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/bindings',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          try {
            send(res, 200, { ok: true, ...(await bindingsView(ctx)) })
          } catch (err) {
            send(res, 500, { ok: false, error: String(err.message || err) })
          }
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }

          const config = await loadConfig()
          // 准入检查挑出三类拒绝（路径非法 / 过长 / 人设不存在），
          // 原因文案可直接展示 —— 客户端不得再包一层前缀。
          const refusal = bindingRefusal(parsed.body && parsed.body.dir, parsed.body && parsed.body.persona, config.personas)
          if (refusal) {
            send(res, 400, { ok: false, error: refusal })
            return
          }
          const entry = normalizeBindingEntry(parsed.body && parsed.body.dir, parsed.body && parsed.body.persona, config.personas)
          if (!entry) {
            send(res, 400, { ok: false, error: '绑定内容不合法，未写入。' })
            return
          }

          await enqueueBindingsWrite(async () => {
            // 队列内读盘再合并：队列外读会与并发写入形成窗口，后写覆盖前写。
            const read = await readBindingsFile(bindingsPath())
            if (read.failure) throw httpError(500, read.failure)
            const table = { ...read.bindings }
            // 已存在的目录改绑不算新增，只有真新增才受条数上限约束 ——
            // 否则满表之后连改绑都做不了，用户只能先删再绑。
            const isNew = !hasOwn(table, entry.dir)
            if (isNew && Object.keys(table).length >= MAX_BINDINGS) {
              throw httpError(400, `绑定数量已达上限（${MAX_BINDINGS} 条），请先删除不再需要的绑定。`)
            }
            table[entry.dir] = entry.persona
            await writeBindingsFile(bindingsPath(), table)
          })

          await afterBindingsWrite(config)
          send(res, 200, { ok: true, ...(await bindingsView(ctx)) })
        } catch (err) {
          // 队列内抛出的 httpError 带状态码；其余按 500 处理。
          send(res, err.httpStatus || 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 解绑
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/bindings/delete',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const target = normalizeDirPath(parsed.body && parsed.body.dir)
          if (!target) {
            send(res, 400, { ok: false, error: '需要一个绝对路径才能解绑。' })
            return
          }

          const config = await loadConfig()
          let removed = false
          await enqueueBindingsWrite(async () => {
            const read = await readBindingsFile(bindingsPath())
            if (read.failure) throw httpError(500, read.failure)
            const table = { ...read.bindings }
            // 按**比较键**找：用户点了列表里那一行，但配置里存的可能是另一种写法
            // （分隔符、尾分隔符、盘符大小写）。拿原串直接 delete 会「点了没反应」。
            const key = Object.keys(table).find(dir => compareKey(dir) === compareKey(target))
            if (key === undefined) return
            delete table[key]
            removed = true
            await writeBindingsFile(bindingsPath(), table)
          })

          // 没删掉任何东西时**不刷新**：一次空解绑不该向所有活动会话注入快照。
          if (removed) await afterBindingsWrite(config)
          send(res, 200, { ok: true, removed, ...(await bindingsView(ctx)) })
        } catch (err) {
          send(res, err.httpStatus || 500, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// ==================== 工作区索引（sessionId → workspaceId）====================

// 维护 sessionWorkspaceIndex 的三条时机（docs/DESIGN-config-scope.md §2.2）：
//
//   ① 首轮重建 —— 服务刚就绪时索引必然是空的；
//   ② 宿主工作区变更 —— 加/删工作区、会话移入移出，都会改变映射；
//   ③ 兜底重扫 —— 装配时发现「有 sessionId 但索引里没有」就标记，下一拍重建。
//
// ③ 是必需的：②依赖宿主的事件名（内部约定，可能改名）。没有兜底的话，
// 事件一旦改名，索引会**静默停止更新** —— 表现为「工作区绑定时灵时不灵」，
// 而 ③ 让它的失败形态退化成「多扫一次内存投影」，代价可以忽略。
function registerWorkspaceIndex(ctx) {
  const rebuild = () => rebuildWorkspaceIndex(ctx)

  // ① 首轮：延后一拍，给宿主服务一个物化窗口。
  const firstTimer = setTimeout(rebuild, 0)
  if (typeof firstTimer.unref === 'function') firstTimer.unref()

  // ② 事件：宿主工作区域变更。事件名取自 dsh-workspace 的 domain 事件。
  //    订阅失败（宿主无该事件）不是错误 —— 还有 ③ 兜底。
  try {
    ctx.on('domain/changed', () => { rebuild() })
  } catch {
    // 事件名不存在时 ctx.on 可能直接抛错；吞掉，靠 ③。
  }

  // ③ 兜底：装配时未命中的 sessionId 会被记下来，这里周期性重扫。
  //    用 5s 而不是每轮：索引是内存投影，重建本身很轻，但没必要每个 step 都做。
  const sweepTimer = setInterval(() => {
    if (pendingWorkspaceRescan === 0) return
    pendingWorkspaceRescan = 0
    rebuild()
  }, 5000)
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref()

  ctx.effect(() => () => {
    clearTimeout(firstTimer)
    clearInterval(sweepTimer)
  }, 'dsh-soul: workspace index')
}

// 装配时发现「有 sessionId 但索引查不到」的次数。由 section.text 递增（同步、无副作用），
// 由上面的定时器消费。刻意用计数器而不是 Set：装配是每轮都跑的，Set 会无限增长。
let pendingWorkspaceRescan = 0

// ==================== 工作区路由 ====================

// 工作区覆盖的读写。与绑定路由**刻意分开**：绑定是独立的 soul-bindings.json，
// 工作区覆盖是 soul-config.json 的一个字段 —— 后者必须走配置写队列与审计。
function registerWorkspaceRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // 一次性读全：宿主的工作区列表 + 当前配置里的覆盖表 + 每个工作区的解析结果。
    //
    // 全部由**宿主**算，设置页/详情页只负责画 —— 它们拿不到 workspaceRegistry
    // （客户端侧是 `workspaces` 服务，是另一份投影）。
    const workspaceView = async () => {
      const config = await loadConfig()
      const registry = ctx.get('workspaceRegistry')
      const scopes = workspaceScopesOf(config)

      const workspaces = []
      let indexProblem = null
      // 最近活跃时间：宿主不提供（workspaceRegistry 无时间字段），只能扫会话目录。
      // 扫失败不影响列表本身 —— activityProblem 会如实说明，界面显示「未知」。
      const activity = scanWorkspaceActivity(ctx, configPath())
      if (!registry || typeof registry.list !== 'function') {
        indexProblem = 'workspaceRegistry 服务不可用：无法列出宿主的工作区。'
      } else {
        let listed = []
        try {
          listed = registry.list()
        } catch (err) {
          indexProblem = `列出工作区失败：${String((err && err.message) || err)}`
        }
        // 失效判断必须用**合并后的预设库**（0.9.0-v）：内置预设不在 config.personas 里
        // （它们只存在于代码），若只查磁盘条目，绑定指向内置预设的会被误报
        // 「人设已不存在」—— 实测「自驱型协作者」「头脑风暴伙伴」都中招。
        const personaNames = mergePersonas(config.personas)
        for (const workspace of Array.isArray(listed) ? listed : []) {
          const id = workspace && workspace.id !== undefined ? String(workspace.id) : null
          if (id === null) continue
          const override = resolveWorkspaceOverride(id, scopes)
          // 失效引用：覆盖指向的人设已不存在。**如实标出但不自动删除** ——
          // 用户可能只是临时改名，删掉就再也找不回来了（与绑定表同一条约定）。
          // 引用字段说明「当初绑的是谁」：预设被改名/删除后，覆盖的字段值仍在生效，
          // 但界面必须能说出这条覆盖已经指向空气 —— 否则用户看到一堆陌生字段无从判断。
          const refName = override && typeof override[WORKSPACE_PERSONA_REF] === 'string'
            ? override[WORKSPACE_PERSONA_REF]
            : null
          const invalidPersona = refName !== null && !(refName in personaNames)
          workspaces.push({
            workspaceId: id,
            title: typeof workspace.title === 'string' ? workspace.title : '',
            path: typeof workspace.path === 'string' ? workspace.path : '',
            // 这里**不再给 sessionCount**：注册表原始 sessionIds.length 含归档与子代理，
            // 与界面口径不同（曾显示 24 而实际只列 10）。会话数由 overview 端点
            // 按过滤后的 sessions 现算（见该端点里的 countByWorkspace）。
            // 本字段原本也只有 overview 在用，且那边现在自己算，留着只会误导。
            bound: override !== null,
            // 绑的是哪个预设：界面要显示它，而不是只说"已绑定"。
            // 失效时仍原样返回 —— 用户需要看到"它原本指向谁"才能判断怎么处理。
            persona: refName,
            invalidPersona,
            // 最近活跃（毫秒时间戳）；undefined = 没有会话记录，null = 没扫到
            lastActiveAt: activity.byWorkspace.get(id) ?? null
          })
        }
      }

      return {
        workspaces,
        indexProblem,
        // 活跃时间是否扫成功：false 时界面显示「未知」而不是编一个时间
        activityScanned: activity.scanned,
        activityProblem: activity.reason,
        max: MAX_WORKSPACE_SCOPES,
        // 供 UI 展示「当前有几条覆盖」。数字取自配置而非上面的列表：
        // 覆盖可以指向一个已被删除的工作区，那种条目仍占着表。
        boundCount: Object.keys(scopes).length
      }
    }

    // 侧栏「Soul 人设总览」面板的**一次性数据源**。
    //
    // 为什么单开一个端点而不是让客户端拉三次：总览页必须同时拿到
    // 工作区（含 lastActiveAt）/ 活动会话（含 workspaceId 与覆盖标记）/
    // 预设库（含内置/自建分类）—— 三次往返之间数据可能已经变（用户正在
    // 切换会话），拼出来的画面会自相矛盾。一次取齐，同一时刻的快照。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/overview',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const config = await loadConfig()
          const wsView = await workspaceView()
          // 清单口径与侧栏一致：注册表成员 − 归档 − 子代理会话。
          // 默认不读标题（那一步要折叠每个会话的事件流，很慢）；
          // 客户端先渲染主体，再带 titles=1 单独补一次。
          const withTitles = (() => {
            try {
              const url = new URL(req.url, 'http://localhost')
              return url.searchParams.get('titles') === '1'
            } catch {
              return false
            }
          })()
          const listed = await listSessionsForOverview(ctx, config, withTitles)
          const sessions = listed.sessions

          // 「N 个会话」必须与下面真正列出的会话数一致。
          //
          // `workspaceView()` 里的 sessionCount 是注册表原始 `sessionIds.length`，
          // 含归档会话、子代理会话 —— 与列表口径不同，数字会比看到的行多得多
          // （本机实测：某工作区显示 24，实际只列出 10 个，其中 6 个还是空会话）。
          // 用户反馈「数量和实际对不上」就是这里。
          //
          // 已经拿到过滤后的 sessions，按工作区重新数一遍即可，零额外成本。
          // 口径与列表一致：注册表成员 − 归档 − 子代理；空会话也算在内
          // （它们确实存在，只是默认隐藏，界面上有「显示 N 个空会话」的开关）。
          const countByWorkspace = new Map()
          for (const session of sessions) {
            const key = session.workspaceId === undefined || session.workspaceId === null
              ? ''
              : String(session.workspaceId)
            countByWorkspace.set(key, (countByWorkspace.get(key) || 0) + 1)
          }
          for (const workspace of wsView.workspaces) {
            workspace.sessionCount = countByWorkspace.get(String(workspace.workspaceId)) || 0
          }
          const library = mergePersonas(config.personas)
          const builtinNames = []
          const customNames = []
          for (const name of Object.keys(library).sort((a, b) => a.localeCompare(b, 'zh'))) {
            if (isBuiltinPersona(name)) builtinNames.push(name)
            else customNames.push(name)
          }
          send(res, 200, {
            ok: true,
            // 全局当前生效
            globalPersona: resolveActivePersonaName(config),
            enabled: config.enabled === true,
            // 预设库：分类返回，界面直接画（不再由客户端判断内置与否）
            personas: { builtin: builtinNames, custom: customNames },
            // 工作区（含 lastActiveAt / 绑定 / 失效标注）
            workspaces: wsView.workspaces,
            indexProblem: wsView.indexProblem,
            activityScanned: wsView.activityScanned,
            activityProblem: wsView.activityProblem,
            // 会话（含 workspaceId / hasOverride / title / lastActiveAt）
            sessions,
            // 哪几层过滤真的生效了：false 表示那一步缺服务/缺文件，数字可能偏大
            filtersApplied: listed.filtersApplied
          })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/workspaces',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          try {
            send(res, 200, { ok: true, ...(await workspaceView()) })
          } catch (err) {
            send(res, 500, { ok: false, error: String(err.message || err) })
          }
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }

        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }

          const config = await loadConfig()
          const verdict = validateWorkspaceBinding(parsed.body, config.personas)
          if (!verdict.ok) {
            send(res, 400, { ok: false, error: verdict.error })
            return
          }

          // 走配置写队列：与 HTTP 保存 / 命令 / 工具共用同一条串行路径，
          // 并自动获得变更审计（source = web, action = save）。
          await commitConfig((current) => {
            const scopes = workspaceScopesOf(current)
            scopes[verdict.workspaceId] = verdict.override
            const next = { ...current, workspaces: { version: WORKSPACE_SCOPE_VERSION, scopes } }
            return next
          }, { source: 'web', action: 'save' })

          // 工作区改的是**人设**，必须重算提示词并注入 —— commitConfig 的
          // promptChanged 看不见 workspaces（它不在 AUDIT_FIELDS / PROMPT_INPUT_FIELDS 里）。
          const fresh = await loadConfig()
          refreshPromptAndInject(ctx, fresh)

          send(res, 200, { ok: true, ...(await workspaceView()) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // 解绑：把某个工作区从覆盖表里删掉。与绑定路由的 /delete 同一形态。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/workspaces/delete',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          const workspaceId = parsed.body && parsed.body.workspaceId
          if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
            send(res, 400, { ok: false, error: '缺少 workspaceId' })
            return
          }

          let removed = false
          await commitConfig((current) => {
            const scopes = workspaceScopesOf(current)
            if (!(workspaceId in scopes)) return current
            removed = true
            const next = { ...scopes }
            delete next[workspaceId]
            // 删空后把字段整个去掉：留一个 `{ version, scopes: {} }` 会让「从未设过」
            // 与「设过又全删了」在磁盘上不可区分，排查时看不出真相。
            const empty = Object.keys(next).length === 0
            return { ...current, workspaces: empty ? undefined : { version: WORKSPACE_SCOPE_VERSION, scopes: next } }
          }, { source: 'web', action: 'save' })

          if (removed) {
            const fresh = await loadConfig()
            refreshPromptAndInject(ctx, fresh)
          }
          send(res, 200, { ok: true, removed, ...(await workspaceView()) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// ==================== 会话级覆盖路由（0.9.0-c）====================

// 会话覆盖的读写 + 回收。三条路由：
//   GET  /api/soul/session-scope?sessionId=...   读该会话的覆盖与解析结果
//   POST /api/soul/session-scope                 设置 / 清除该会话的覆盖
//   POST /api/soul/session-scope/gc              回收（默认 dry-run）
//
// 与工作区覆盖的区别：工作区写**配置**（走 commitConfig、进审计、有变更历史）；
// 会话写**状态**（sidecar、不进审计）。这不是疏漏：「改了这次会话用什么人设」是
// 一次性的临时动作，记进变更历史只会把时间线淹没。
function registerSessionScopeRoutes(ctx) {
  ctx.inject(['webServer'], (wsCtx) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // 会话覆盖的「当前值 + 解析结果」，供会话内 tab 显示。
    //
    // 全部在宿主算：客户端拿不到 sessionId → workspaceId 的权威映射（那是宿主侧索引）。
    const sessionScopeView = async (sessionId) => {
      const config = await loadConfig()
      const override = await loadSessionOverride(sessionId)
      const workspaceId = sessionWorkspaceIndex.get(String(sessionId)) || null
      const resolved = configForScope(config, null, workspaceId, override)

      // 生效人设名：走与真实装配**同一条路径**，否则 tab 上显示的与模型拿到的不一致。
      //
      // ⚠️ 但「按字段反查」是不确定的：多个预设声明相同字段时，名称排序决定谁命中
      // （实测：自建「游戏策划与开发专家」与内置「自驱型协作者」字段一致时，
      // 用户点了后者却显示前者）。所以**先看 sidecar 里记的 personaName** ——
      // 那是用户实际点过的名字，确定无疑；没有它（老 sidecar / 手改字段）才退回反查。
      const recordedName = await recordedSessionPersonaName(sessionId)
      const activePersona = recordedName
        || resolveActivePersonaName(resolved.config)
      return {
        sessionId,
        workspaceId,
        override: override || null,
        source: resolved.source,
        activePersona,
        // 用户实际点的那个名字（可能与「按字段反查」的结论不同）。
        // 客户端据此显示「你点的是 A，但字段与 B 相同」这类提示。
        recordedPersona: recordedName,
        // 全局层的人设名：客户端要显示「当前是谁」与「全局是谁」两者的关系
        // （会话覆盖生效时，全局值仍在，但当前值不是它）。
        globalPersona: resolveActivePersonaName(config),
        workspaceTitle: (() => {
          if (workspaceId === null) return null
          const registry = ctx.get('workspaceRegistry')
          if (!registry || typeof registry.list !== 'function') return null
          try {
            const hit = registry.list().find((w) => String(w.id) === workspaceId)
            return hit && typeof hit.title === 'string' ? hit.title : null
          } catch {
            return null
          }
        })()
      }
    }

    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/session-scope',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const url = new URL(req.url, 'http://localhost')
            const sessionId = url.searchParams.get('sessionId') || ''
            if (!isSessionId(sessionId)) {
              send(res, 400, { ok: false, error: '缺少或非法的 sessionId' })
              return
            }
            send(res, 200, { ok: true, ...(await sessionScopeView(sessionId)) })
            return
          }

          if (req.method !== 'POST') {
            send(res, 405, { ok: false, error: 'Method not allowed' })
            return
          }

          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }

          const sessionId = parsed.body && parsed.body.sessionId
          if (!isSessionId(sessionId)) {
            send(res, 400, { ok: false, error: '缺少或非法的 sessionId' })
            return
          }

          const filePath = sessionScopePathFor(configPath(), sessionId)

          // `clear: true` = 清除覆盖。显式动作而非"传空对象"，因为空对象与
          // "只想改一个字段、其余保留"在语义上无法区分。
          if (parsed.body && parsed.body.clear === true) {
            // 删文件：用 quarantine 而不是 rm？—— 这里**必须是真删**：
            // 用户主动清除覆盖，把一个 .bad 文件留在磁盘上只会污染 GC 的清单。
            // 但删除失败要如实报告，不能假装成功。
            let removed = false
            try {
              const { rm } = await import('node:fs/promises')
              await rm(filePath, { force: true })
              removed = true
            } catch (err) {
              send(res, 500, { ok: false, error: `清除失败：${String((err && err.message) || err)}` })
              return
            }
            forgetSessionOverride(sessionId)
            if (removed) refreshPromptAndInject(ctx, await loadConfig())
            send(res, 200, { ok: true, ...(await sessionScopeView(sessionId)) })
            return
          }

          // 设置覆盖：白名单过滤，enabled 等包封字段一律丢弃。
          const { override, dropped } = sanitizeSessionOverride(parsed.body && parsed.body.overrides)
          if (override === null) {
            send(res, 400, {
              ok: false,
              error: dropped.length > 0
                ? `没有可用的覆盖字段（被忽略：${dropped.join(', ')}）`
                : '缺少 overrides'
            })
            return
          }

          // 保留原有的 createdAt 与孤儿标记：重写覆盖不等于"这个会话是新出现的"。
          const previous = await readSessionScope(filePath, sessionId)
          const now = Date.now()
          // personaName：客户端告诉服务端"用户实际点了哪个预设"。
          // 覆盖项只存字段，而「当前生效的是哪个预设」若靠字段反查，在两个预设字段
          // 相同时会不确定（实测：自建「游戏策划与开发专家」与内置「自驱型协作者」
          // 字段一致时，名称排序让自建的那个抢先命中，用户点了 A 却显示 B）。
          // 记下名字就把"猜"变成"知道"。
          const requestedName = parsed.body && typeof parsed.body.personaName === 'string'
            ? parsed.body.personaName.trim()
            : ''
          const doc = {
            ...createSessionScopeDoc(
              sessionId,
              override,
              now,
              requestedName || (previous.personaName ?? null)
            ),
            createdAt: (previous.doc && previous.doc.createdAt) || new Date(now).toISOString(),
            ...(previous.orphan ? { orphan: previous.orphan } : {})
          }
          await enqueueSessionWrite(sessionId, () => writeSessionScope(filePath, doc))

          // **先写缓存再刷新提示词**：缓存更新是同步的，保证紧接着的那一轮装配
          // 一定能看到新值。若等磁盘异步完成再刷，装配可能先跑、读到旧缓存。
          sessionOverrides.set(sessionId, override)
          sessionOverridesKnown.add(sessionId)
          // personaName 也同步进缓存：紧接着的 sessionScopeView 立刻能读到，
          // 不必等下一次读盘。
          if (requestedName) sessionPersonaNames.set(sessionId, requestedName)
          else sessionPersonaNames.delete(sessionId)
          refreshPromptAndInject(ctx, await loadConfig())

          send(res, 200, { ok: true, dropped, ...(await sessionScopeView(sessionId)) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // —— 当前会话的作用域（供输入框下方的标签显示）——
    //
    // 为什么需要它：全局 store 里的 activePersona 是**全局**匹配结果，
    // 而三级隔离下会话可能有自己的覆盖或工作区绑定 —— 两者可以不同。
    // 标签若显示全局值，就会出现「界面说 A、模型用 B」的割裂（实测踩过）。
    //
    // 这个端点**按 query 传 sessionId**：输入框左侧组件（conversation.input.left）
    // 拿得到当前会话 id（它挂在会话里），而 settings.section 拿不到。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/session-scope/current',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const url = new URL(req.url, 'http://localhost')
          const sessionId = url.searchParams.get('sessionId') || ''
          if (!isSessionId(sessionId)) {
            send(res, 400, { ok: false, error: '缺少或非法的 sessionId' })
            return
          }
          send(res, 200, { ok: true, ...(await sessionScopeView(sessionId)) })
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })

    // —— 回收：默认 dry-run ——
    //
    // 判定依据是 `sessionPersistence.list()`（扫磁盘会话文件），**绝不是** `agents.list()`
    // （那是 live registry，会话切走就消失，用它判定会误删正在使用的覆盖）。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/soul/session-scope/gc',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(res, parsed.status, { ok: false, error: parsed.error })
            return
          }
          // 只有显式 apply:true 才会真的删。默认 dry-run。
          const apply = parsed.body && parsed.body.apply === true

          const plan = await planSessionGc(ctx)
          const result = { ok: true, dryRun: !apply, ...plan }

          if (apply && plan.collectable.length > 0) {
            const removed = []
            for (const item of plan.collectable) {
              try {
                const { rm } = await import('node:fs/promises')
                await rm(item.path, { force: true })
                forgetSessionOverride(item.sessionId)
                removed.push(item.sessionId)
              } catch (err) {
                result.errors = result.errors || []
                result.errors.push({ sessionId: item.sessionId, error: String((err && err.message) || err) })
              }
            }
            result.removed = removed
            if (removed.length > 0) refreshPromptAndInject(ctx, await loadConfig())
          }

          send(res, 200, result)
        } catch (err) {
          send(res, 500, { ok: false, error: String(err.message || err) })
        }
      }
    })
  })
}

// 规划一次回收：读全部 sidecar、比对磁盘会话清单、跑状态机。
//
// 关键：`scanComplete` 反映的是「本轮会话清单是否可信」。拿不到
// `sessionPersistence` 时它必须是 false —— 那会让状态机对**所有**条目返回 keep，
// 于是「服务不可用」不会演变成「把所有覆盖当孤儿删掉」。
async function planSessionGc(ctx) {
  const dir = sessionScopeDirFor(configPath())
  const files = await listSessionScopes(dir)

  // 磁盘上的会话清单。
  let stored = null
  let persistenceProblem = null
  const persistence = ctx.get('sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function') {
    persistenceProblem = 'sessionPersistence 服务不可用：无法确认哪些会话仍然存在，本轮不做任何判定'
  } else {
    try {
      const listed = await persistence.list()
      stored = new Set(
        (Array.isArray(listed) ? listed : [])
          .map((item) => (item && item.id !== undefined ? String(item.id) : ''))
          .filter((id) => id !== '')
      )
    } catch (err) {
      persistenceProblem = `列出会话失败：${String((err && err.message) || err)}；本轮不做任何判定`
    }
  }

  const scanComplete = stored !== null && persistenceProblem === null
  const now = Date.now()

  const entries = []
  for (const file of files) {
    const item = {
      file: file.name,
      path: file.path,
      sessionId: null,
      action: 'keep',
      reason: '',
      graceDaysLeft: null,
      failure: null
    }

    // 从内容里读 sessionId（文件名是哈希，无法反查）。读不出就只报告，不动它。
    let doc
    try {
      doc = JSON.parse(await (await import('node:fs/promises')).readFile(file.path, 'utf8'))
    } catch (err) {
      item.action = 'quarantine'
      item.reason = `sidecar 读不出来或不是合法 JSON：${String((err && err.message) || err)}`
      entries.push(item)
      continue
    }

    const sessionId = doc && typeof doc.sessionId === 'string' ? doc.sessionId : null
    if (!isSessionId(sessionId)) {
      item.action = 'quarantine'
      item.reason = 'sidecar 内缺少合法的 sessionId（无法与文件名互相校验）'
      entries.push(item)
      continue
    }
    item.sessionId = sessionId

    // 内容与文件名必须互相对应：改个文件名就能让某个会话读到另一个会话的覆盖。
    const expectedName = sessionScopePathFor(configPath(), sessionId)
    if (expectedName !== file.path) {
      item.action = 'quarantine'
      item.reason = `文件名与内容里的 sessionId 不符（期望 ${expectedName.split(/[\\/]/).pop()}）`
      entries.push(item)
      continue
    }

    const parsedDoc = (await readSessionScope(file.path, sessionId))
    if (parsedDoc.failure) {
      item.action = 'quarantine'
      item.reason = parsedDoc.failure
      entries.push(item)
      continue
    }

    const decision = decideSessionScopeFate({
      orphan: parsedDoc.orphan,
      presentOnDisk: scanComplete ? stored.has(sessionId) : false,
      scanComplete,
      now
    })
    item.action = decision.action
    item.reason = decision.reason
    if (decision.orphan && decision.action === 'keep') {
      const age = now - Date.parse(decision.orphan.firstSeenAt)
      item.graceDaysLeft = Math.max(0, Math.ceil((ORPHAN_GRACE_MS - age) / (24 * 3600 * 1000)))
    }

    // 标记 / 撤销标记都要落盘 —— 但**只在扫描完整时**。扫描不完整时状态机返回 keep，
    // 那时不该写任何东西（否则一次临时的服务故障会把所有条目刷上已扫描时间）。
    if (decision.action === 'mark' || decision.action === 'clear-mark') {
      try {
        const nextDoc = decision.action === 'clear-mark'
          ? { ...doc, orphan: undefined }
          : { ...doc, orphan: decision.orphan }
        if (decision.action === 'clear-mark') delete nextDoc.orphan
        await enqueueSessionWrite(sessionId, () => writeSessionScope(file.path, nextDoc))
      } catch (err) {
        item.markError = String((err && err.message) || err)
      }
    }

    entries.push(item)
  }

  return {
    scanComplete,
    persistenceProblem,
    total: entries.length,
    markable: entries.filter((e) => e.action === 'mark'),
    collectable: entries.filter((e) => e.action === 'collect'),
    quarantine: entries.filter((e) => e.action === 'quarantine'),
    entries
  }
}

// ==================== 斜杠命令 ====================

// 宿主端无 locale 服务（CommandInvocation 不携带 UI 语言，settings 中亦无语言字段），
// 命令输出语言跟随 soul 配置的 language 字段，可在设置页切换。
const COMMAND_MESSAGES = {
  zh: {
    showTitle: '🧠 个性化设置',
    colon: '：',
    statusLabel: '状态',
    nicknameLabel: '昵称',
    occupationLabel: '职业',
    bioLabel: '介绍',
    styleLabel: '风格语调',
    styleNames: {
      professional: '专业严谨',
      casual: '轻松自然',
      humorous: '幽默风趣',
      roast: '吐槽达人',
      efficient: '高效干练'
    },
    traitsLabel: '特质',
    headingListsLabel: '标题和列表',
    emojiLabel: '表情符号',
    tablesLabel: '表格',
    warmthLabel: '亲切程度',
    enthusiasmLabel: '热情程度',
    replyLengthLabel: '回复长度',
    traitNames: {
      default: '默认',
      more: '增强',
      less: '减弱'
    },
    replyLengthNames: {
      concise: '简洁',
      normal: '适中',
      detailed: '详尽'
    },
    listSep: '，',
    trailLabel: '输入框光轨',
    trailLine: (status, color, speedName, widthName) => `${status}（${color} / ${speedName} / ${widthName}）`,
    trailSpeedNames: {
      slow: '慢',
      normal: '中',
      fast: '快'
    },
    trailWidthNames: {
      thin: '细',
      normal: '中',
      thick: '粗'
    },
    instructionsLabel: '自定义指令',
    enabled: '已启用',
    disabled: '已禁用',
    notSet: '未设置',
    toolConfirmLabel: '确认模式',
    onLabel: '开启',
    offLabel: '关闭',
    personasLabel: '人设预设',
    // 提议是**内存态**（重启即失效）、也没有 TTL，所以必须让用户看到它是什么时候提出的，
    // 否则一条陈旧提议会一直挂着而无法判断新鲜度（proposedAt 此前只写不读）。
    pendingHint: (at) => `⚠ 有待确认的人设变更（提出于 ${at}）：/soul confirm 确认，/soul reject 拒绝`,
    noPending: '没有待确认的人设变更',
    // 会话覆盖回收报告。
    //
    // 三种情形要给三种不同的说法，否则用户会误判：
    //   · 扫描不完整（拿不到 sessionPersistence）→ 说清"没做任何判定"，并解释为什么；
    //   · dry-run → 列出**将删**的清单，并告诉用户怎么真删；
    //   · apply → 只报结果。
    // 无论哪种，"没有被判定的条目"都要能从上一次输出里看出来。
    sessionsGcReport: (plan, apply) => {
      const lines = []
      lines.push(apply ? '🧹 会话覆盖清理' : '🧹 会话覆盖清理（预演，未删除任何文件）')
      lines.push(plan.scanComplete
        ? '会话清单：完整'
        : `会话清单：不可用 —— ${plan.persistenceProblem || '原因未知'}`)
      lines.push(`共 ${plan.total} 个文件 · 待观察 ${plan.markable.length} 个 · 可回收 ${plan.collectable.length} 个 · 损坏 ${plan.quarantine.length} 个`)
      if (!plan.scanComplete) {
        lines.push('会话清单不可用时不会标记也不会删除 —— 「没看到」不等于「已删除」。')
      }
      for (const item of plan.collectable.slice(0, 20)) {
        lines.push(`  ✕ ${item.sessionId} —— ${item.reason}`)
      }
      for (const item of plan.quarantine.slice(0, 20)) {
        lines.push(`  ⚠ ${item.file} —— ${item.reason}`)
      }
      if (!apply && plan.collectable.length > 0) {
        lines.push('执行 /soul sessions --apply 可删除上面列出的条目。')
      }
      return lines.join('\n')
    },
    confirmDone: (detail) => `✅ 已应用人设变更：${detail}`,
    rejectDone: '✅ 已拒绝待确认的人设变更',
    saveDone: (name) => `✅ 已保存预设「${name}」`,
    // 内置预设（随插件发布、不落盘）：不可用同名保存，也不可删除
    builtinName: '内置',
    builtinSaveBlocked: (name) => `「${name}」是内置预设，请换一个名称`,
  duplicateSaveBlocked: (names) => `已存在内容完全相同的预设「${names}」，请直接使用它，或先修改人设再保存`,
    builtinDeleteBlocked: (name) => `「${name}」是内置预设，无法删除`,
    useDone: (name) => `✅ 已应用预设「${name}」`,
    useUnchanged: (name) => `ℹ 预设「${name}」与当前配置一致，无需变更`,
    // 预设里部分字段的取值非法（历史值或手改）：合法字段照常应用，被跳过的必须说出来
    usePartial: (name, fields) => `⚠ 预设「${name}」已部分应用，以下字段取值非法、已跳过：${fields}`,
    useAllInvalid: (name, fields) => `✗ 预设「${name}」没有可应用的合法字段：${fields}`,
    personaMissing: (name) => `预设「${name}」不存在`,
    delDone: (name) => `✅ 已删除预设「${name}」`,
    listTitle: '📋 人设预设',
    listEmpty: '暂无人设预设，使用 /soul save <名称> 保存当前配置',
    // 列表行报告预设实际覆盖的人格维度数量（取代 v0.7.1 起恒为空的「昵称」列）
    listCovers: (n) => `覆盖 ${n} 项`,
    saveUsage: '用法：/soul save <名称>（1-30 个字符）',
    useUsage: '用法：/soul use <名称>',
    delUsage: '用法：/soul del <名称>',
    setUsage: '用法：/soul set key=value ...（可用字段：enabled / style / headingLists / emoji / tables / warmth / enthusiasm / replyLength / language / nickname / occupation / bio / customInstructions / trailEnabled / trailColor / trailSpeed / trailWidth）',
    unknownField: '未知配置项',
    invalidBoolean: (key, value) => `${key} 取值必须为 true / false（收到：${JSON.stringify(value)}）`,
    setNoChanges: '配置无变化，未做修改',
    setDone: (keys) => `✅ 已更新：${keys.join('、')}`,
    help: '使用 /soul show 查看详情\n使用 /soul set style=humorous 修改配置项\n使用 /soul save <名称> 保存预设；/soul use <名称> 应用；/soul list 查看；/soul del <名称> 删除\n使用 /soul confirm 或 /soul reject 处理待确认的人设变更\n使用 /soul reset 重置配置\n使用 /soul enable 启用；/soul disable 禁用\n使用 /soul 昵称xxx 设置昵称',
    resetDone: '✅ 配置已重置为默认值',
    resetRecovered: (file) => `✅ 配置已重置为默认值（损坏的文件已备份为 ${file}）`,
    deliveryLabel: '送达：',
    deliveryOk: (delivered, total) => total === 0
      ? '暂无活动会话（配置将在新会话生效）'
      : `已注入 ${delivered}/${total} 个活动会话`,
    deliveryNoAgentsService: 'agents 服务不可用 —— 新配置只能经 system prompt section 送达，保存后可能要到新会话才生效',
    deliveryInjectFailed: (detail) => `向活动会话注入失败：${detail}`,
    enableDone: '✅ 个性化设置已启用',
    disableDone: '✅ 个性化设置已禁用',
    nicknameDone: (n) => `✅ 昵称已设置为：${n}`,
    failed: (e) => `操作失败：${e}`
  },
  en: {
    showTitle: '🧠 Personalization Settings',
    colon: ': ',
    statusLabel: 'Status',
    nicknameLabel: 'Nickname',
    occupationLabel: 'Occupation',
    bioLabel: 'Bio',
    styleLabel: 'Style & Tone',
    styleNames: {
      professional: 'Professional',
      casual: 'Casual',
      humorous: 'Humorous',
      roast: 'Roast Master',
      efficient: 'Efficient'
    },
    traitsLabel: 'Traits',
    headingListsLabel: 'Headings & lists',
    emojiLabel: 'Emoji',
    tablesLabel: 'Tables',
    warmthLabel: 'Warmth',
    enthusiasmLabel: 'Enthusiasm',
    replyLengthLabel: 'Reply length',
    traitNames: {
      default: 'Default',
      more: 'More',
      less: 'Less'
    },
    replyLengthNames: {
      concise: 'Concise',
      normal: 'Balanced',
      detailed: 'Detailed'
    },
    listSep: ', ',
    trailLabel: 'Composer light trail',
    trailLine: (status, color, speedName, widthName) => `${status} (${color} / ${speedName} / ${widthName})`,
    trailSpeedNames: {
      slow: 'Slow',
      normal: 'Normal',
      fast: 'Fast'
    },
    trailWidthNames: {
      thin: 'Thin',
      normal: 'Normal',
      thick: 'Thick'
    },
    instructionsLabel: 'Custom instructions',
    enabled: 'enabled',
    disabled: 'disabled',
    notSet: 'not set',
    toolConfirmLabel: 'Tool confirmation',
    onLabel: 'on',
    offLabel: 'off',
    personasLabel: 'Personas',
    // 提议是**内存态**（重启即失效）、也没有 TTL，所以必须让用户看到它是什么时候提出的，
    // 否则一条陈旧提议会一直挂着而无法判断新鲜度（proposedAt 此前只写不读）。
    pendingHint: (at) => `⚠ Pending persona proposal (raised at ${at}): /soul confirm to apply, /soul reject to discard`,
    noPending: 'No pending persona proposal',
    // 会话覆盖回收报告。格式与中文版逐项对应（两边都由同一次 planSessionGc 驱动）。
    sessionsGcReport: (plan, apply) => {
      const lines = []
      lines.push(apply ? '🧹 Session-scope cleanup' : '🧹 Session-scope cleanup (dry run — nothing deleted)')
      lines.push(plan.scanComplete
        ? 'Session list: complete'
        : `Session list: UNAVAILABLE — ${plan.persistenceProblem || 'unknown reason'}`)
      lines.push(`Files: ${plan.total} · candidates: ${plan.markable.length} · collectable: ${plan.collectable.length} · corrupt: ${plan.quarantine.length}`)
      if (!plan.scanComplete) {
        lines.push('No entry is marked or deleted while the session list is unavailable — "not seen" is not "deleted".')
      }
      for (const item of plan.collectable.slice(0, 20)) {
        lines.push(`  ✕ ${item.sessionId} — ${item.reason}`)
      }
      for (const item of plan.quarantine.slice(0, 20)) {
        lines.push(`  ⚠ ${item.file} — ${item.reason}`)
      }
      if (!apply && plan.collectable.length > 0) {
        lines.push('Run `/soul sessions --apply` to delete the entries listed above.')
      }
      return lines.join('\n')
    },
    confirmDone: (detail) => `✅ Persona changes applied: ${detail}`,
    rejectDone: '✅ Pending persona proposal discarded',
    saveDone: (name) => `✅ Persona "${name}" saved`,
    builtinName: 'built-in',
    builtinSaveBlocked: (name) => `"${name}" is a built-in persona — pick another name`,
  duplicateSaveBlocked: (names) => `A persona with identical content already exists: "${names}" — use it directly, or adjust the persona before saving`,
    builtinDeleteBlocked: (name) => `"${name}" is a built-in persona and cannot be deleted`,
    useDone: (name) => `✅ Persona "${name}" applied`,
    useUnchanged: (name) => `ℹ Persona "${name}" matches the current config`,
    // 预设里部分字段的取值非法（历史值或手改）：合法字段照常应用，被跳过的必须说出来
    usePartial: (name, fields) => `⚠ Persona "${name}" applied partially; skipped as invalid: ${fields}`,
    useAllInvalid: (name, fields) => `✗ Persona "${name}" has no applicable field: ${fields}`,
    personaMissing: (name) => `Persona "${name}" does not exist`,
    delDone: (name) => `✅ Persona "${name}" deleted`,
    listTitle: '📋 Personas',
    listEmpty: 'No personas yet — save the current config with /soul save <name>',
    // 列表行报告预设实际覆盖的人格维度数量（取代 v0.7.1 起恒为空的「昵称」列）
    listCovers: (n) => `covers ${n} field${n === 1 ? '' : 's'}`,
    saveUsage: 'Usage: /soul save <name> (1-30 chars)',
    useUsage: 'Usage: /soul use <name>',
    delUsage: 'Usage: /soul del <name>',
    setUsage: 'Usage: /soul set key=value ... (fields: enabled / style / headingLists / emoji / tables / warmth / enthusiasm / replyLength / language / nickname / occupation / bio / customInstructions / trailEnabled / trailColor / trailSpeed / trailWidth)',
    unknownField: 'Unknown field',
    invalidBoolean: (key, value) => `${key} must be true or false (got: ${JSON.stringify(value)})`,
    setNoChanges: 'No config changes to apply',
    setDone: (keys) => `✅ Updated: ${keys.join(', ')}`,
    help: 'Use /soul show for details\nUse /soul set style=humorous to change fields\nUse /soul save <name> / use <name> / list / del <name> for personas\nUse /soul confirm or /soul reject for pending persona proposals\nUse /soul reset to reset\nUse /soul enable / disable to toggle\nUse /soul <nickname> to set your nickname',
    resetDone: '✅ Configuration reset to defaults',
    resetRecovered: (file) => `✅ Configuration reset to defaults (the damaged file was backed up as ${file})`,
    deliveryLabel: 'Delivery: ',
    deliveryOk: (delivered, total) => total === 0
      ? 'no active sessions (the config will apply in a new session)'
      : `injected into ${delivered}/${total} active sessions`,
    deliveryNoAgentsService: 'the `agents` service is unavailable — the new config can only travel via the system prompt section, so it may take a new session to apply',
    deliveryInjectFailed: (detail) => `injection into active sessions failed: ${detail}`,
    enableDone: '✅ Personalization enabled',
    disableDone: '✅ Personalization disabled',
    nicknameDone: (n) => `✅ Nickname set to: ${n}`,
    failed: (e) => `Operation failed: ${e}`
  }
}

// ==================== 文案表注册表 ====================
//
// 一门语言一条记录，是**唯一**需要为新语种改动的地方（表本身放 lib/prompt-<lang>.mjs，
// zh/en 仍留在本文件的 vendored 字面量里 —— 宿主的「tables / replyLength 恰好两个块」
// 断言要求如此）。promptTextOf / commandMessages 只做查表，不再有语言分支。
//
// 契约（scripts/verify-config.mjs 逐条钉住）：
//   - 键集合必须与 LANGUAGE_VALUES 一一对应：加了枚举没加表 → 该语言静默说中文；
//     加了表没加枚举 → 用户永远选不到它；
//   - 每张表必须覆盖 PROMPT_TEXT.en 的全部键，只允许额外多一个 replyLanguage.<自己>。
const PROMPT_TABLES = {
  zh: { text: PROMPT_TEXT.zh, messages: COMMAND_MESSAGES.zh },
  en: { text: PROMPT_TEXT.en, messages: COMMAND_MESSAGES.en },
  ru: { text: PROMPT_TEXT_RU, messages: COMMAND_MESSAGES_RU },
  ja: { text: PROMPT_TEXT_JA, messages: COMMAND_MESSAGES_JA },
  es: { text: PROMPT_TEXT_ES, messages: COMMAND_MESSAGES_ES },
  fr: { text: PROMPT_TEXT_FR, messages: COMMAND_MESSAGES_FR },
  de: { text: PROMPT_TEXT_DE, messages: COMMAND_MESSAGES_DE },
  pt: { text: PROMPT_TEXT_PT, messages: COMMAND_MESSAGES_PT }
}

// 未知语言（或原型链上的键名，如 'constructor'）都落到这里。
const PROMPT_FALLBACK_LANGUAGE = 'zh'

function promptTableOf(language) {
  return Object.prototype.hasOwnProperty.call(PROMPT_TABLES, language)
    ? PROMPT_TABLES[language]
    : PROMPT_TABLES[PROMPT_FALLBACK_LANGUAGE]
}

// /soul 命令回显的文案表（与 promptTextOf 共用同一张注册表）。
function commandMessages(config) {
  return promptTableOf(config.language).messages
}

// /soul 子命令关键字（命中走子命令；否则整体视为昵称）
const COMMAND_KEYWORDS = new Set(['show', 'reset', 'enable', 'disable', 'save', 'use', 'list', 'del', 'delete', 'rm', 'set', 'confirm', 'reject', 'sessions'])

// /soul set 中按布尔解析的键；其余键以原始字符串交给 sanitizeConfig 校验
const COMMAND_BOOLEAN_KEYS = new Set(['enabled', 'trailEnabled'])

// 配置字段名 → 小写形式。子命令关键字本就忽略大小写（见 handler 里的 toLowerCase），
// 键名此前却严格区分：`/soul set STYLE=humorous` 会报「未知配置项」，与用户预期不一致。
// 这里按小写**映射回真实字段名**（不是把键 toLowerCase —— 那会把 headingLists 压成
// headinglists，反而匹配不上白名单）。非配置字段仍按未知处理。
const COMMAND_FIELD_BY_LOWER = new Map(Object.keys(DEFAULT_CONFIG).map((key) => [key.toLowerCase(), key]))

// 归一化 /soul set 的键名：命中真实字段则用其准确写法，否则原样交给白名单判未知
function normalizeSetKey(key) {
  return COMMAND_FIELD_BY_LOWER.get(key.toLowerCase()) || key
}

// 解析 /soul set 的键值参数：key=value 对；不含 = 的 token 追加到上一个值
// （支持含空格的文本值，如：/soul set bio=写代码 多年 经验）
function parseSetArgs(rest) {
  if (!rest) return []
  const pairs = []
  for (const token of rest.split(/\s+/)) {
    const eq = token.indexOf('=')
    if (eq > 0) pairs.push([token.slice(0, eq), token.slice(eq + 1)])
    else if (pairs.length > 0 && token) pairs[pairs.length - 1][1] += ` ${token}`
    else return null
  }
  return pairs
}

function registerCommands(ctx) {
  ctx.inject(['commands'], (cmdCtx) => {
    cmdCtx.commands.register({
      name: 'soul',
      description: '查看或管理个性化设置。用法：/soul [show|set|save|use|list|del|confirm|reject|reset|enable|disable|sessions|昵称]',
      input: { hint: '[show|set k=v|save <名>|use <名>|list|del <名>|confirm|reject|reset|enable|disable|sessions [--apply]|昵称]' },
      async handler(invocation) {
        // 保留原始大小写用于昵称/预设名，仅关键字匹配时忽略大小写
        const raw = String(invocation.rawInput || '').trim()
        const spaceAt = raw.search(/\s/)
        const first = (spaceAt === -1 ? raw : raw.slice(0, spaceAt)).toLowerCase()
        const rest = spaceAt === -1 ? '' : raw.slice(spaceAt + 1).trim()

        try {
          const config = await loadConfig()
          const t = commandMessages(config)

          // 非关键字输入：整体视为昵称（保留原始大小写）；空输入走 show
          if (first !== '' && !COMMAND_KEYWORDS.has(first)) {
            const { patch, errors } = sanitizeConfig({ nickname: raw })
            if (errors.nickname) {
              return { kind: 'error', text: t.failed(errors.nickname) }
            }
            const { config: updated, promptChanged } = await commitConfig(c => ({ ...c, nickname: patch.nickname }), { source: 'command', action: 'nickname' })
            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return { kind: 'success', text: t.nicknameDone(patch.nickname) }
          }

          if (first === '' || first === 'show') {
            const status = config.enabled ? t.enabled : t.disabled
            const nickname = config.nickname || t.notSet
            const occupation = config.occupation || t.notSet
            const bio = config.bio || t.notSet
            const styleName = t.styleNames[config.style] || config.style || t.notSet
            const traitsLine = [
              `${t.headingListsLabel}=${t.traitNames[config.headingLists] || config.headingLists}`,
              `${t.emojiLabel}=${t.traitNames[config.emoji] || config.emoji}`,
              `${t.tablesLabel}=${t.traitNames[config.tables] || config.tables}`,
              `${t.warmthLabel}=${t.traitNames[config.warmth] || config.warmth}`,
              `${t.enthusiasmLabel}=${t.traitNames[config.enthusiasm] || config.enthusiasm}`,
              `${t.replyLengthLabel}=${t.replyLengthNames[config.replyLength] || config.replyLength}`
            ].join(t.listSep)
            // fork(ru)/fork(ja): показываем текст, который реально уйдёт в промпт — для
            // встроенного пресета при language='ru' / 'ja' это перевод (compile-time),
            // хранение не меняется.
            const instructions = localizedInstruction(config) || t.notSet
            // 预设数量用**合并视图**（内置 + 用户），与 /soul list 和 Web UI 一致：
            // 此前只数 config.personas（磁盘上的用户预设），于是同一个「人设预设」
            // 在 show 里显示 2、在 list 里显示 9。
            const personaCount = Object.keys(mergePersonas(config.personas)).length
            const pendingLine = pendingPersonaProposal
              ? `\n${t.pendingHint(new Date(pendingPersonaProposal.proposedAt).toLocaleString())}`
              : ''
            const trailText = t.trailLine(
              config.trailEnabled ? t.enabled : t.disabled,
              config.trailColor,
              t.trailSpeedNames[config.trailSpeed] || config.trailSpeed,
              t.trailWidthNames[config.trailWidth] || config.trailWidth
            )
            // 送达状态：直接回答「我刚改了配置，为什么没生效」这个高频疑问 ——
            // 两条通道里注入是否真的送到了活动会话，此前完全没有可观测点。
            const delivery = deliveryProblemText(config) || t.deliveryOk(deliveryState.delivered, deliveryState.agents)

            return {
              kind: 'success',
              text: `${t.showTitle}\n\n${t.statusLabel}${t.colon}${status}\n${t.nicknameLabel}${t.colon}${nickname}\n${t.occupationLabel}${t.colon}${occupation}\n${t.bioLabel}${t.colon}${bio}\n${t.styleLabel}${t.colon}${styleName}\n${t.traitsLabel}${t.colon}${traitsLine}\n${t.trailLabel}${t.colon}${trailText}\n${t.instructionsLabel}${t.colon}${instructions}\n${t.toolConfirmLabel}${t.colon}${config.requireToolConfirmation ? t.onLabel : t.offLabel}\n${t.personasLabel}${t.colon}${personaCount}${pendingLine}\n${t.deliveryLabel}${t.colon}${delivery}\n\n${t.help}`
            }
          }

          if (first === 'reset') {
            // 重置活动配置，但保留人设预设库。
            // 经由逃生口：配置损坏时这是唯一还能落盘的操作（先备份损坏文件）。
            const { config: updated, promptChanged, backupPath } = await resetConfigWithEscape({ source: 'command', action: 'reset' })
            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return backupPath
              ? { kind: 'success', text: t.resetRecovered(backupPath) }
              : { kind: 'success', text: t.resetDone }
          }

          if (first === 'enable') {
            // 写队列内「读—改—写」，不在队列外改写内存缓存对象；无变化时跳过注入
            const { config: updated, promptChanged } = await commitConfig(c => ({ ...c, enabled: true }), { source: 'command', action: 'enable' })
            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return { kind: 'success', text: t.enableDone }
          }

          if (first === 'disable') {
            const { config: updated, promptChanged } = await commitConfig(c => ({ ...c, enabled: false }), { source: 'command', action: 'disable' })
            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return { kind: 'success', text: t.disableDone }
          }

          if (first === 'save') {
            const personaName = sanitizePersonaName(rest)
            if (!personaName) return { kind: 'error', text: t.saveUsage }
            if (isBuiltinPersona(personaName)) {
              return { kind: 'error', text: t.builtinSaveBlocked(personaDisplayName(config, personaName)) }
            }
            // 重复门禁（0.9.0-q），与 HTTP 路径同一判据
            {
              const current = await loadConfig()
              const dupes = duplicatePersonaConflict(
                personaSnapshotOf(current), mergePersonas(current.personas), personaName
              )
              if (dupes) return { kind: 'error', text: t.duplicateSaveBlocked(dupes) }
            }
            await commitConfig((current) => {
              const personas = clonePersonas(current.personas)
              personas[personaName] = { ...personaSnapshotOf(current), updatedAt: new Date().toISOString() }
              return { ...current, personas }
            }, { source: 'command', action: 'savePreset' })
            return { kind: 'success', text: t.saveDone(personaName) }
          }

          if (first === 'use') {
            const personaName = sanitizePersonaName(rest)
            if (!personaName) return { kind: 'error', text: t.useUsage }
            // 内置与用户预设共用同一条应用路径（resolvePersona 先内置后用户）
            const entry = resolvePersona(personaName, config.personas)
            if (!entry) {
              return { kind: 'error', text: t.personaMissing(personaName) }
            }
            // 预设值保存时已校验；此处再过一遍白名单，防御手改文件等异常数据。
            // 非法字段不再被静默丢弃：applied=0 ⇒ 报错；有部分非法 ⇒ 明示被跳过的字段。
            const { changed, invalid, applied } = await applyPersonaEntry(ctx, entry, personaName)
            const fieldsText = invalid.join(t.listSep)
            // Имя — только для показа; applyPersonaEntry/resolvePersona работают с ключом выше.
            const shownName = personaDisplayName(config, personaName)
            // 预设未声明任何字段（applied=0 且 invalid=0）不是错误，是「无可应用内容」
            if (invalid.length > 0 && applied === 0) {
              return { kind: 'error', text: t.useAllInvalid(shownName, fieldsText) }
            }
            if (invalid.length > 0) {
              return { kind: 'success', text: t.usePartial(shownName, fieldsText) }
            }
            if (changed.length === 0) {
              return { kind: 'success', text: t.useUnchanged(shownName) }
            }
            return { kind: 'success', text: t.useDone(shownName) }
          }

          if (first === 'list') {
            // 与 Web UI 一致：列出合并视图（内置 + 用户），并标出内置项
            const view = mergePersonas(config.personas)
            const names = Object.keys(view).sort()
            if (names.length === 0) {
              return { kind: 'success', text: `${t.listTitle}\n${t.listEmpty}` }
            }
            const activeName = resolveActivePersonaName(config)
            const lines = names.map((personaName) => {
              const entry = view[personaName]
              const styleText = STYLE_VALUES.includes(entry.style) ? (t.styleNames[entry.style] || entry.style) : (entry.style || '-')
              // 原先这里显示 `昵称=${entry.nickname || '-'}`，但 v0.7.1 起预设**不含**
              // 「关于你」（PERSONA_FIELDS 里没有 nickname，normalizePersonas 也会剥离）
              // ⇒ 该列恒为「昵称=-」，是一列永远没有信息的死数据。改为报告它实际
              // 覆盖了几个人格维度：这才是「应用这个预设会改变多少东西」的有效信息。
              const covers = declaredPersonaKeys(entry).length
              const mark = entry.builtin ? ` [${t.builtinName}]` : ''
              // fork(ru): отображаемое имя; ключ остаётся рядом в скобках — строка пригодна
              // для копирования в `/soul use <ключ>`.
              return `${personaName === activeName ? '✔ ' : '• '}${personaDisplayName(config, personaName)}${mark} ｜ ${t.styleLabel}=${styleText} ｜ ${t.listCovers(covers)}`
            })
            return { kind: 'success', text: `${t.listTitle} [${names.length}]\n${lines.join('\n')}` }
          }

          if (first === 'del' || first === 'delete' || first === 'rm') {
            const personaName = sanitizePersonaName(rest)
            if (!personaName) return { kind: 'error', text: t.delUsage }
            if (isBuiltinPersona(personaName)) {
              return { kind: 'error', text: t.builtinDeleteBlocked(personaDisplayName(config, personaName)) }
            }
            if (!hasOwn(config.personas || {}, personaName)) {
              return { kind: 'error', text: t.personaMissing(personaName) }
            }
            await commitConfig((current) => {
              const personas = clonePersonas(current.personas)
              delete personas[personaName]
              return { ...current, personas }
            }, { source: 'command', action: 'deletePreset' })
            return { kind: 'success', text: t.delDone(personaName) }
          }

          if (first === 'set') {
            const pairs = parseSetArgs(rest)
            if (!pairs || pairs.length === 0) return { kind: 'error', text: t.setUsage }
            const rawPatch = {}
            for (const [rawKey, rawValue] of pairs) {
              // 键名忽略大小写（与子命令关键字一致）；值统一 trim（枚举此前不 trim）
              const key = normalizeSetKey(rawKey)
              const value = rawValue.trim()
              if (COMMAND_BOOLEAN_KEYS.has(key)) {
                const flag = value.toLowerCase()
                if (['true', '1', 'on', 'yes'].includes(flag)) rawPatch[key] = true
                else if (['false', '0', 'off', 'no'].includes(flag)) rawPatch[key] = false
                // 带上收到的实际值：`enabled=true extra` 会解析成值 "true extra"，
                // 只说「必须为 true / false」会让人以为是关键字写错了
                else return { kind: 'error', text: t.failed(t.invalidBoolean(key, value)) }
              } else {
                rawPatch[key] = value
              }
            }
            const { patch, errors } = sanitizeConfig(rawPatch)
            const errorKeys = Object.keys(errors)
            if (errorKeys.length > 0) {
              return { kind: 'error', text: t.failed(`${errorKeys[0]}: ${errors[errorKeys[0]]}`) }
            }
            // hasOwn 而非 `in`：后者会命中原型链（`constructor` 之类恒为 true），
            // 让真正未知的字段被误判成「已识别」而不进 droppedKeys。
            const droppedKeys = Object.keys(rawPatch).filter((key) => !hasOwn(patch, key))
            if (Object.keys(patch).length === 0) {
              return { kind: 'error', text: t.failed(droppedKeys.length > 0 ? `${t.unknownField}: ${droppedKeys.join(', ')}` : t.setUsage) }
            }
            const { config: updated, changed, promptChanged } = await commitConfig(c => ({ ...c, ...patch }), { source: 'command', action: 'set' })
            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return { kind: 'success', text: changed.length > 0 ? t.setDone(changed) : t.setNoChanges }
          }

          if (first === 'confirm') {
            const applied = await confirmPendingProposal(ctx)
            if (!applied) return { kind: 'error', text: t.noPending }
            const detail = Object.keys(applied.proposal.patch)
              .map((key) => `${key}=${JSON.stringify(applied.proposal.patch[key])}`).join(', ')
            return { kind: 'success', text: t.confirmDone(detail) }
          }

          if (first === 'reject') {
            if (!rejectPendingProposal()) return { kind: 'error', text: t.noPending }
            return { kind: 'success', text: t.rejectDone }
          }

          // —— 会话覆盖回收（0.9.0-f）——
          //
          // 刻意收敛成**一个子命令**（`/soul sessions`）而不是散落的 `gc` / `sessions`：
          // 将来会话覆盖还会有别的运维动作（导出、清空全部），共用一个前缀才不会
          // 让 `/soul` 的子命令表继续膨胀。
          //
          // 默认 dry-run：`/soul sessions` 只列清单，`/soul sessions --apply` 才真删。
          // 删除是不可逆的，默认值必须站在"不删"那一侧。
          if (first === 'sessions') {
            const apply = /\B--apply\b/.test(rest)
            const plan = await planSessionGc(ctx)
            return { kind: 'success', text: t.sessionsGcReport(plan, apply) }
          }

          // 理论不可达：关键字表与上方分支一一对应
          return { kind: 'error', text: t.help }
        } catch (err) {
          return { kind: 'error', text: commandMessages(await loadConfig()).failed(err.message) }
        }
      }
    })
  })
}

// ==================== 系统提示词注入 ====================

// 全局变量，用于在配置变化时更新提示词
let globalUpdatePrompt = null

function registerSystemPrompt(ctx) {
  ctx.inject(['systemPrompt'], (spCtx) => {
    let disposeSection = null

    // 引用作为上下文 —— 走 **context** 而不是 section。
    //
    // 为什么是 context：section 的产物是 system message，一旦进入会话历史就固定了，
    // 「会话进行中改配置不生效」正是这个成因（见 lib/injection.mjs 的模块头注释）。
    // 而 context 由宿主在**每次模型请求前** refreshContext 重新求值并投影，
    // 正好匹配「用户随时加 / 删引用」这种高频变化的语义。
    //
    // required: true 的理由：即使宿主或用户调用 suppressRuntimeContext()，引用也要送达。
    // 它承载的是用户**明确表达**的意图，静默丢弃比不提供这个功能更糟。
    //
    // interpolate: false 与 section 同理：引用原文里若含 {{...}}，插值的严格模式会让
    // 整个 system prompt 装配抛错 —— 不是「忽略那段」，而是该会话每一轮都失败。
    spCtx.systemPrompt.context({
      name: 'soul:quotes',
      order: 100,
      required: true,
      interpolate: false,
      text: (context) => {
        const sessionId = context && context.agent && context.agent.session
          ? context.agent.session.id
          : undefined
        const quotes = quotesOf(sessionId)
        if (quotes.length === 0) return ''
        let budget = QUOTE_PROMPT_BUDGET
        const parts = []
        for (let i = 0; i < quotes.length; i++) {
          const block = `引用${i + 1}：\n${quotes[i].text}`
          if (block.length > budget) break
          budget -= block.length
          parts.push(block)
        }
        if (parts.length === 0) return ''
        return '## 用户当前引用的原文\n\n用户选中了下列内容并希望你就此回应（这是**引用**，不是用户本次输入）：\n\n' + parts.join('\n\n')
      }
    })

    const registerSection = () => {
      // 重新注册前先移除旧 section。
      //
      // 注意：这里**不是**靠 `system-prompt/change` 让宿主丢弃快照 —— 该事件当前全树
      // 没有任何消费者（只在 dsh-system-prompt 内部 emit）。真正让新配置生效的是
      // section 的 text provider 在每次装配时重新求值（宿主对函数式 text 不做缓存），
      // 以及活动会话注入这条第二条通道。两件事都有回归兜底：
      // scripts/verify-live-prompt.mjs / verify-e2e-prompt.mjs。
      //
      // 保留「先移除再注册」是因为宿主按名字插入、同名会抛重复错。
      disposeSection?.()

      disposeSection = spCtx.systemPrompt.section({
        name: 'soul:persona',
        order: 0,
        // 关闭宿主的提示词插值（默认开启）。插值是严格模式：文本里每一对完整的
        // {{...}} 都必须命中一个已注册变量，否则 renderPrompt 抛错；而本 section
        // 的装配里变量集为空 ⇒ 用户在「自定义指令」里写一句模板语法（例如 {{name}}）
        // 就会让整个 system prompt 装配失败。该抛错位于 agent.step() 开头且无
        // try/catch ⇒ 不是「忽略那段文字」，而是**该会话的每一轮都失败**。
        //
        // 代价为 0：我们不使用任何宿主提示词变量（需要上下文时，text 本身就是
        // provider）。关掉它同时让「预览所见」与「真实注入」逐字符一致。
        interpolate: false,
        text: (assembly) => {
          // ⚠️ 必须同步：宿主以 `section.text(context)` 的形式**同步**调用
          // （dsh-system-prompt 的装配：`typeof entry.text === 'function' ? entry.text(context) : entry.text`），
          // 返回 Promise 会被当成 section 文本对象塞进提示词。所以这里只做纯字符串
          // 比较——路径的身份解析（realpath）已在 loadBindings() 里对**键**做过一次。
          //
          // ⚠️ 也必须**只取一次快照**：configCache 由写队列整体替换。若这里分两次读
          // （例如先 configCache、再在 configForScope 里又读一遍），装配期间发生写入就会
          // 让同一轮用上两个版本的配置。快照先取，之后全用它。
          //
          // `assembly.agent` 在诊断装配时缺席（宿主注释写明 `absent on diagnostics`），
          // cwdOfAgent 对 undefined 返回 null ⇒ configForScope 原样返回全局配置。
          const snap = snapshotConfig()
          const agent = assembly && assembly.agent
          // 快照必须**整体**使用：连同索引一起，本轮只取一次。
          // sessionId 走索引拿 workspaceId；拿不到就让 configForScope 回退到 cwd。
          const sessionId = sessionIdOfAgent(agent)
          const workspaceId = sessionId === null ? null : (sessionWorkspaceIndex.get(sessionId) || null)
          // 会话层覆盖走**内存缓存**（同步），未命中时它会在后台排一次读盘，
          // 本轮按上层配置走 —— 下一轮生效。装配里绝不能 await。
          const sessionOverride = sessionOverridesOrNull(sessionId)
          // 与注入侧共用同一个 resolver：
          //   子代理 + 关闭继承 ⇒ 中性基线链（不碰工作区/目录/全局人格）；
          //   其余情况        ⇒ 原来的 configForScope 三层全链，行为不变。
          // 第 5 参 = 装配侧可以消费「下一个子代理」的排队人设（spawn 前登记）。
          const resolved = resolvePromptForAgent(snap.value, agent, workspaceId, sessionOverride, true)
          const prompt = resolved.prompt
          // 记下「这一轮它实际拿到了什么」：注入侧据此判断「曾经有人设、现在为空」，
          // 那是**唯一**需要发「人设已清除」的情形。
          if (sessionId !== null) lastAssembledPersona.set(sessionId, hasSubagentPersona(resolved.config))
          // 记下「这一轮实际用的是哪一版」：排查「改了却没生效」时，第一个要回答的就是它。
          // 只写不读，不影响任何行为（deliveryState 由状态端点序列化给设置页）。
          deliveryState.lastAssembledRevision = snap.revision
          deliveryState.lastAssembledScope = resolved.source
          return prompt
        }
      })

      deliveryState.sectionRegisteredAt = new Date().toISOString()
    }

    registerSection()

    globalUpdatePrompt = async () => {
      await loadConfig()
      registerSection()
    }

    ctx.effect(() => () => {
      disposeSection?.()
      disposeSection = null
      deliveryState.sectionRegisteredAt = null
      if (globalUpdatePrompt) {
        globalUpdatePrompt = null
      }
    }, 'dsh-soul: system prompt section')
  })
}

// ==================== 人设变更的宿主审批 ====================
//
// 确认模式开启时，人设变更走**宿主的原生审批交互**（输入框处的
// 「允许一次 / 拒绝」面板），而不是让用户手敲 /soul confirm。
//
// 为什么复用宿主审批而不是自绘弹框：
//   · 面板、键盘（Enter 允许 / Esc 拒绝）、读屏、一次性授权语义都由宿主实现；
//   · ask / decided 会写入会话审计日志（谁在何时批准了什么人设变更）；
//   · 多个插件同时要审批时由 waterfall 自然排队，不会出现两个弹框抢焦点。
//
// 返回三态，调用方据此决定继续落盘 / 拒绝 / 退化：
//   'allowed'    —— 用户批准，调用方继续写盘
//   'rejected'   —— 用户拒绝，调用方返回失败
//   'unavailable'—— 拿不到审批能力（无 agent、宿主未装审批服务、无 Web UI 应答者），
//                    调用方退化到 /soul confirm 文本流程
//
// 刻意**不加超时**：用户不点就一直等，与宿主其它审批一致。
// 加超时会产生「只是没来得及点就被自动拒绝」这种难以解释的行为。
function approvalOutcomeOf(outcome) {
  if (outcome === 'allowed-once') return 'allowed'
  if (outcome === 'rejected') return 'rejected'
  // 'cancelled'（请求被撤回）与 'unavailable'（无应答者）都归为「审批不可用」，
  // 交由文本流程兜底 —— 用户仍有机会通过 /soul confirm 应用这次变更。
  return 'unavailable'
}

// 读取当前生效的审批策略。复刻宿主 ApprovalService.effectivePolicy 的算法
// （overrideOf(session) ?? config.policy ?? 'ask'）。
//
// 任一项不可读时保守回落到 'ask' —— 回落到 ask 意味着「仍去问用户」，
// 失败方向是「多问一次」而不是「静默改配置」。
function resolveApprovalPolicy(approval, agent) {
  try {
    const session = agent && agent.session
    if (typeof approval.overrideOf === 'function' && session) {
      const override = approval.overrideOf(session)
      if (override === 'never' || override === 'ask') return override
    }
    const configured = approval.config && approval.config.policy
    if (configured === 'never' || configured === 'ask') return configured
  } catch {
    // 读策略失败不应影响主流程 —— 继续按 ask 走（让宿主的真实判定说话）
  }
  return 'ask'
}

async function requestToolApproval(ctx, exec, changes) {
  try {
    // agent 是必须的：宿主客户端表单靠它解析会话归属，拿不到就会放弃应答
    //（dsh-client-ui-approval 里 scopeOf(owner) === undefined 时直接 next()）。
    const agent = exec && exec.agent
    if (!agent) return 'unavailable'
    // 服务解析：以**注册工具的 ctx**（toolsCtx）为主 —— 这与 dsh-tools 自己的
    // serviceAsk 写法一致（它在工具执行中用 this.ctx.get('approval')）。
    //
    // 实测教训：最初传的是 registerTools 的根 ctx，ctx.get('approval') 返回
    // undefined ⇒ 每次都退化成 /soul confirm 文本流程，看起来像「功能没生效」。
    // 另外 cordis 的 agent 作用域可能更精确（审批本就该路由到该 agent 的会话），
    // 故一并作为候选，任一命中即用。
    const candidates = []
    if (agent && typeof agent.ctx === 'object' && agent.ctx && typeof agent.ctx.get === 'function') candidates.push(agent.ctx)
    if (ctx && typeof ctx.get === 'function') candidates.push(ctx)
    let approval
    for (const c of candidates) {
      const found = c.get('approval')
      if (found && typeof found.request === 'function') { approval = found; break }
    }
    if (!approval || typeof approval.request !== 'function') return 'unavailable'

    // —— 策略预判：避免把「通道被禁用」误报成「用户拒绝」——
    //
    // 宿主在 effectivePolicy(session) === 'never' 时**不问任何人**，直接返回
    // 'rejected'（见 dsh-user-approval 的 decide()）。而 'rejected' 这个取值把
    // 两件完全不同的事混在一起：
    //   ① 用户真的点了「拒绝」
    //   ② 审批通道被策略禁用，无人被询问
    // 若不区分，就会向用户报告一件**从未发生的事**（实测踩过：策略为 never 时
    // 提示「你在审批面板中拒绝了」，而用户根本没看到面板）。
    //
    // 故在发起请求前复刻宿主的策略算法，判定为 'never' 时直接走文本确认
    // （与 'unavailable' 同一落点），并给出准确文案。
    //
    // 为什么不直接应用变更（把 never 当作「无需确认」）：requireToolConfirmation
    // 是用户为本功能单独设的偏好，而 never 是会话级的审批通道策略。用后者悄悄推翻
    // 前者，等于让一个通道开关替用户取消了他自己的功能选择。真要免确认，正确做法是
    // 关掉设置页里的「人设变更需确认」开关 —— 那才是为这件事准备的开关。
    if (resolveApprovalPolicy(approval, agent) === 'never') return 'policy-disabled'

    const detail = Object.entries(changes)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(', ')
    const outcome = await approval.request({
      agent,
      toolName: 'set_persona',
      ...(exec && exec.callId !== undefined ? { callId: exec.callId } : {}),
      ...(exec && exec.signal !== undefined ? { signal: exec.signal } : {}),
      reason: '人设变更需要你的确认',
      // 中英并列：宿主按当前 UI 语言选取，审计日志里仍保留 reason 原文
      displayReason: {
        en: 'Persona change requires your confirmation',
        zh: '人设变更需要你的确认',
        'zh-Hans': '人设变更需要你的确认'
      }
    })
    return approvalOutcomeOf(outcome)
  } catch {
    // 审批链路任何异常都不应让人设变更彻底失败 —— 退化为文本确认
    return 'unavailable'
  }
}

// ==================== Agent 可调用工具 ====================

// tools 是可选 host 服务且 ABI 版本敏感（同 dsh-share-page 的守卫）。
// 动态 import + 守卫：@deepseek-ai/dsh-tools 不可解析或缺 defineTool 时跳过工具注册——
// 插件照常激活，Web UI / 命令 / 路由不受影响。
//
// ⚠️ 门禁只认**真正用到的东西**（defineTool）。此前守的是 `TOOL_RUNTIME_SCHEDULER`
// 是 symbol —— 而 0.2.2 与 0.3.0-rc.1 的 dsh-tools **都没有这个导出**（0.3.0 连
// scheduler 子路径都没有），于是这个门禁在真实运行时必然抛错：set_persona 从 0.2.x
// 起就没注册成功过，只是没人从「Agent 能调哪些工具」里发现。契约见 RELEASE_NOTES v0.17.0。
function registerTools(ctx) {
  ctx.inject(['tools'], (toolsCtx) => {
    import('@deepseek-ai/dsh-tools').then(({ defineTool }) => {
      if (typeof defineTool !== 'function') {
        throw new Error('dsh-soul: resolved @deepseek-ai/dsh-tools lacks defineTool — requires >=0.1.0-rc.6')
      }
      toolsCtx.tools.register(defineTool({
        name: 'set_persona',
        // 描述是**模型侧**文本，中英并列：工具 schema 只在 apply 时注册一次，而
        // `tools.register` 对同名重注册会抛 "already registered"，语言切换时无法
        // 原地换描述（registry 只在注销旧句柄后才接受同名）。并列两种语言既覆盖
        // zh / en 两种界面，又不必引入重注册的时序风险。
        description:
          '调整当前个性化设置（昵称、回复风格和语调、自定义指令）。' +
          '当用户明确要求改变称呼、语气、风格或角色时使用。' +
          '只需要传入要修改的字段，未提供的字段保持不变。\n' +
          'Adjust the current personalization settings (nickname, reply style & tone, custom instructions). ' +
          'Use it when the user explicitly asks to change how they are addressed, the tone, the style, or the role. ' +
          'Pass only the fields to change; omitted fields keep their current values.',
        parameters: {
          nickname: { type: 'string', description: '用户昵称，回复时会使用这个称呼。/ The nickname to address the user by.' },
          occupation: { type: 'string', description: '用户的职业。/ The user’s occupation.' },
          bio: { type: 'string', description: '关于用户的介绍。/ Background about the user.' },
          style: {
            type: 'string',
            enum: STYLE_VALUES,
            description: '回复风格和语调：professional=专业严谨，casual=轻松自然，humorous=幽默风趣，roast=吐槽达人，efficient=高效干练。/ Reply style & tone.'
          },
          language: {
            type: 'string',
            enum: LANGUAGE_VALUES,
            description: '回复语言：zh=简体中文，en=English，ru=русский，ja=日本語。/ Reply language.'
          },
          headingLists: {
            type: 'string',
            enum: TRAIT_VALUES,
            description: '特质·标题和列表：default=默认，more=增强（采用清晰格式和列表结构），less=减弱（使用更多段落文本）。/ Headings & lists.'
          },
          emoji: {
            type: 'string',
            enum: TRAIT_VALUES,
            description: '特质·表情符号：default=默认，more=增强（使用较多表情符号），less=减弱（尽量减少使用表情符号）。/ Emoji usage.'
          },
          tables: {
            type: 'string',
            enum: TRAIT_VALUES,
            description: '特质·表格：default=默认，more=增强（呈现对比、多字段或结构化信息时优先使用表格），less=减弱（避免表格，改用列表或段落文本）。/ Table usage.'
          },
          warmth: {
            type: 'string',
            enum: TRAIT_VALUES,
            description: '特质·亲切程度：default=默认，more=增强（更友好、更亲近），less=减弱（更专业、事实性更强）。/ Warmth of tone.'
          },
          enthusiasm: {
            type: 'string',
            enum: TRAIT_VALUES,
            description: '特质·热情程度：default=默认，more=增强（更加活力充沛），less=减弱（更加冷静沉着）。/ Enthusiasm of tone.'
          },
          replyLength: {
            type: 'string',
            enum: REPLY_LENGTH_VALUES,
            description: '回复长度偏好：concise=简洁（直击要点、不展开），normal=适中（不额外约束），detailed=详尽（充分展开背景、步骤与推理）。/ Reply length preference.'
          },
          customInstructions: { type: 'string', description: '额外的自定义指令，用于覆盖或补充当前人设。/ Extra custom instructions that override or extend the current persona.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            // 注意：DSH 的 schema DSL **不支持根级 required**（作者错误：
            // "schema.required is not supported by the value schema DSL"）。
            // 必填只能标在属性上（property.required must be true when present）。
            properties: {
              ok: { type: 'boolean', required: true },
              message: { type: 'string' },
              pending: {
                type: 'boolean',
                description: '提议待确认（requireToolConfirmation 开启时返回，变更尚未生效）'
              },
              changes: {
                type: 'object',
                description: '实际发生变化的字段',
                // object 节点必须显式声明 additionalProperties
                // （作者错误："...additionalProperties must be explicitly true or false"）
                additionalProperties: false,
                properties: {
                  nickname: { type: 'string' },
                  occupation: { type: 'string' },
                  bio: { type: 'string' },
                  style: { type: 'string' },
                  language: { type: 'string' },
                  headingLists: { type: 'string' },
                  emoji: { type: 'string' },
                  tables: { type: 'string' },
                  warmth: { type: 'string' },
                  enthusiasm: { type: 'string' },
                  replyLength: { type: 'string' },
                  customInstructions: { type: 'string' },
                },
              },
            },
          },
          // 结果渲染：宿主每次工具**成功执行**后都会无条件调用它
          // （dsh-tools 的 createSuccessResult → tool.output.render(...)）。
          // 不提供会怎样：defineTool 无条件下包一份 `render(args, value) { return userRender(...) }`，
          // 而 userRender 是 undefined ⇒ 注册能过（底层 register 校验的是包装后的函数），
          // 但**每次成功调用都在渲染阶段抛 TypeError: userRender is not a function**，
          // 宿主把它包成 projectionError("render")，用户视角是「Agent 说改了却报错」。
          // 自带插件 19 个都提供它。契约：返回 [{ type: 'text', text }]（无损 JSON）。
          render: (_args, value) => {
            // 直接把 message 作为给模型读的文本：它已经是完整的一句话（含 pending 提议与
            // 失败原因），再套一层 JSON.stringify 只会让模型多解析一层转义。
            const text = typeof value?.message === 'string' && value.message.length > 0
              ? value.message
              : (value?.ok === true ? 'ok' : 'failed')
            return [{ type: 'text', text }]
          },
        },
        async execute(args, exec) {
          try {
            // 与 HTTP 保存共用同一套校验（白名单 / 类型 / 长度 / 枚举）
            const { patch, errors } = sanitizeConfig(args)
            if (Object.keys(errors).length > 0) {
              const T0 = promptTextOf(await loadConfig())
              return { ok: false, message: T0.toolValidationFailed + formatFieldErrors(errors) }
            }
            if (Object.keys(patch).length === 0) {
              const T0 = promptTextOf(await loadConfig())
              return { ok: true, message: T0.toolNoChanges }
            }

            // 子代理调用 set_persona 只能改**它自己**的人设。
            //
            // 为什么必须分岔：这个工具原本写全局配置 —— 子代理调一次，主代理和所有
            // 别的会话一起换了人设。那正是「共用同一份人设」的一条隐性通道。子代理的
            // 人设只在它自己的会话里成立，所以写会话覆盖（sidecar），也不需要审批：
            // 它动不到任何别的会话。
            const callerIsSubagent = isSubagentAgent(exec && exec.agent)
            const callerSessionId = sessionIdOfAgent(exec && exec.agent)
            if (callerIsSubagent && callerSessionId !== null) {
              const before = await loadConfig()
              const T0 = promptTextOf(before)
              await writeSessionPersonaPatch(callerSessionId, patch, null)
              refreshPromptAndInject(ctx, before)
              const applied = Object.fromEntries(
                Object.entries(patch).filter(([, value]) => value !== null && value !== '')
              )
              return { ok: true, message: T0.toolUpdated, changes: applied }
            }

            // 确认模式：先走**宿主的原生审批交互**（输入框处的「允许一次 / 拒绝」面板）。
            //
            // 三态处理：
            //   allowed     → 用户已批准，继续往下走写盘（故这里不 return）
            //   rejected    → 用户拒绝，返回失败且不落盘
            // 三态 + 一个策略态：
            //   allowed         → 用户已批准，继续往下走写盘（故这里不 return）
            //   rejected        → 用户明确拒绝，返回失败且不落盘
            //   unavailable     → 拿不到审批能力（无 agent / 宿主未装审批服务 /
            //                     客户端没有应答者），退化到 /soul confirm 文本流程
            //   policy-disabled → 审批通道被会话策略禁用（never）⇒ 同样走文本流程，
            //                     但文案必须说明「通道被禁用」，不能谎称用户拒绝
            //
            // 退化路径必须保留：纯 TUI 或无 Web UI 的场景没有应答者，审批会返回
            // 'unavailable'，此时文本流程是唯一可用的确认途径。删掉它会让这些场景
            // 彻底无法确认人设变更。
            const snapshot = await loadConfig()
            if (snapshot.requireToolConfirmation) {
              const T0 = promptTextOf(snapshot)
              const pendingKeys = Object.keys(patch).filter((key) => snapshot[key] !== patch[key])
              if (pendingKeys.length === 0) {
                return { ok: true, message: T0.toolNoChanges }
              }
              const proposalChanges = Object.fromEntries(pendingKeys.map((key) => [key, patch[key]]))
              const verdict = await requestToolApproval(toolsCtx, exec, proposalChanges)
              if (verdict === 'rejected') {
                return { ok: false, message: T0.toolRejected }
              }
              if (verdict === 'unavailable' || verdict === 'policy-disabled') {
                pendingPersonaProposal = {
                  patch: proposalChanges,
                  before: Object.fromEntries(pendingKeys.map((key) => [key, snapshot[key]])),
                  proposedAt: new Date().toISOString()
                }
                const detail = pendingKeys.map((key) => `${key}=${JSON.stringify(patch[key])}`).join(', ')
                // 通道被禁用时补一句准确说明：否则用户会以为是面板出了问题，
                // 或误以为是自己拒绝了（此前的错误措辞正是这么来的）。
                const why = verdict === 'policy-disabled' ? `${T0.toolApprovalDisabled}\n` : ''
                return {
                  ok: true,
                  pending: true,
                  changes: proposalChanges,
                  message: `${T0.toolProposal}\n${detail}\n${why}${T0.toolProposalHint}`
                }
              }
              // verdict === 'allowed' ⇒ 落到下面的写盘路径
            }

            // 写队列内合并，避免与其他写入方（Web UI、/soul 命令）竞态；
            // changed 由队列任务统一 diff 得出
            const { config: updated, changed, promptChanged } = await commitConfig((current) => {
              const next = { ...current }
              for (const key of Object.keys(patch)) {
                next[key] = patch[key]
              }
              return next
            }, { source: 'tool', action: 'setPersona' })

            if (changed.length === 0) {
              return { ok: true, message: promptTextOf(updated).toolNoChanges }
            }

            if (promptChanged.length > 0) refreshPromptAndInject(ctx, updated)
            return {
              ok: true,
              message: promptTextOf(updated).toolUpdated,
              changes: Object.fromEntries(changed.map(key => [key, updated[key]]))
            }
          } catch (err) {
            return { ok: false, message: String(err.message || err) }
          }
        },
      }))

      // ==================== set_subagent_persona（主代理用，0.13.0）====================
      //
      // 为什么是**主代理**用的工具，而不是让子代理自选：需求原话是「主代理帮子代理来选，
      // 也可以主代理临时给子代理写」。子代理自选有两个问题：它得先知道有哪几张卡（要读
      // 全局配置），而且它没有「该不该继承」的判断权 —— 那是派活的人的事。
      //
      // 参数刻意只覆盖 PERSONA_FIELDS：不声明 nickname / occupation / bio。
      // 那三项是「关于你」（对话用户本人的画像），不在会话覆盖白名单里，声明了也写不进去
      // —— 声明了却写不进去等于对模型谎报能力。子代理真要「怎么称呼用户」，用
      // customInstructions 写一句即可。
      toolsCtx.tools.register(defineTool({
        name: 'set_subagent_persona',
        description:
          '给一个子代理（subagent）设置人设：应用一张预设、临时写几个字段，或清除。' +
          '子代理默认不继承你的人设，只有这里显式设置的才会生效。' +
          'session 传 spawn 返回的 subagentId；省略时若只有一个活动子代理会自动选它。' +
          '只传要改的字段，其余保持不变。' +
          '想让它**出生时就带好人设**：在 spawn 之前调用并传 pending: true（登记「下一个子代理」），子代理第一次装配时自动生效，不必抢时序。' +
          '注意：人设只在子代理启动时装配一次；只能操作自己派出的、仍在运行的子代理。\n' +
          'Set the persona of a subagent: apply a preset, write fields ad hoc, or clear it. ' +
          'Subagents do NOT inherit your persona by default — only what you set here applies. ' +
          'Pass session = the subagentId returned by spawn; when omitted and exactly one subagent is active, it is picked automatically. ' +
          'To have it BORN with a persona: call this before spawn with pending: true. ' +
          'A persona is assembled once, when the subagent starts; you can only target subagents you spawned that are still running.',
        parameters: {
          session: {
            type: 'string',
            description: '子代理会话 id（spawn 返回的 subagentId）。省略时只有一个活动子代理会自动选中。/ Subagent session id (the subagentId returned by spawn).'
          },
          persona: {
            type: 'string',
            description: '预设名：把该预设声明的人设字段整套写进去（可再用其它参数覆盖个别字段）。/ Preset name: apply every persona field the preset declares.'
          },
          style: { type: 'string', enum: STYLE_VALUES, description: '回复风格和语调。/ Reply style & tone.' },
          language: { type: 'string', enum: LANGUAGE_VALUES, description: '输出语言：zh / en / ru / ja / es / fr / de / pt。/ Output language: 8 languages.' },
          headingLists: { type: 'string', enum: TRAIT_VALUES, description: '特质·标题和列表。/ Headings & lists.' },
          emoji: { type: 'string', enum: TRAIT_VALUES, description: '特质·表情符号。/ Emoji usage.' },
          tables: { type: 'string', enum: TRAIT_VALUES, description: '特质·表格。/ Table usage.' },
          warmth: { type: 'string', enum: TRAIT_VALUES, description: '特质·亲切程度。/ Warmth of tone.' },
          enthusiasm: { type: 'string', enum: TRAIT_VALUES, description: '特质·热情程度。/ Enthusiasm of tone.' },
          replyLength: { type: 'string', enum: REPLY_LENGTH_VALUES, description: '回复长度偏好。/ Reply length.' },
          customInstructions: { type: 'string', description: '这个子代理的角色设定（一句话说清它是谁、负责什么）。/ Role instructions for this subagent.' },
          clear: { type: 'boolean', description: '清除该子代理的全部人设（回到「没有人设」）。/ Clear the whole persona of this subagent.' },
          pending: { type: 'boolean', description: '排队给「下一个」spawn 的子代理：在 spawn 之前调用，子代理出生时就带着这份人设（配合 clear: true 可清空队列）。/ Queue for the NEXT spawned subagent.' }
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean', required: true },
              message: { type: 'string' },
              session: { type: 'string' },
              personaName: { type: 'string' },
              pending: { type: 'boolean' },
              queued: { type: 'integer' },
              changes: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  style: { type: 'string' },
                  language: { type: 'string' },
                  headingLists: { type: 'string' },
                  emoji: { type: 'string' },
                  tables: { type: 'string' },
                  warmth: { type: 'string' },
                  enthusiasm: { type: 'string' },
                  replyLength: { type: 'string' },
                  customInstructions: { type: 'string' }
                }
              }
            }
          },
          render: (_args, value) => {
            const text = typeof value?.message === 'string' && value.message.length > 0
              ? value.message
              : (value?.ok === true ? 'ok' : 'failed')
            return [{ type: 'text', text }]
          }
        },
        async execute(args, exec) {
          try {
            const config = await loadConfig()
            const T0 = promptTextOf(config)
            const caller = exec && exec.agent

            // 子代理调这个工具没有意义：它只能改自己（set_persona 会落到会话覆盖上）。
            // 明确拒绝，比让它写自己再返回「成功」更不容易造成误解。
            if (isSubagentAgent(caller)) {
              return { ok: false, message: '这是给主代理用的工具。子代理要改人设请用 set_persona（只会改你自己）。' }
            }

            // 调用者会话在 pending 分支之前就要用到（队列项要记归属），提前算。
            const callerSessionId = sessionIdOfAgent(caller)
            const { patch: clean, errors } = sanitizeConfig(args || {})
            if (Object.keys(errors).length > 0) {
              return { ok: false, message: T0.toolValidationFailed + formatFieldErrors(errors) }
            }

            // 只取会话覆盖能承载的字段（enabled 是包封字段，不属于人设）
            const patch = {}
            for (const key of SESSION_OVERRIDE_FIELDS) {
              if (SESSION_ENVELOPE_ONLY_FIELDS.includes(key)) continue
              if (Object.prototype.hasOwnProperty.call(clean, key)) patch[key] = clean[key]
            }

            const personaWanted = typeof args.persona === 'string' ? args.persona.trim() : ''
            if (personaWanted) {
              const entry = resolvePersona(personaWanted, config.personas)
              if (!entry) {
                return { ok: false, message: T0.toolSubagentMissing + personaWanted }
              }
              // 预设在前、显式字段在后：同一字段两处都给了，以显式参数为准
              Object.assign(patch, declaredPersonaFields(entry), patch)
            }

            const clear = args.clear === true
            if (!clear && Object.keys(patch).length === 0) {
              return { ok: true, message: T0.toolNoChanges }
            }

            // ⚠️ 与人设写入同一个闸门（0.13.0 安全加固）。
            //
            // 这个工具原先**完全不看** requireToolConfirmation —— 模型只要被一段不可信
            // 文本诱导，就能把任意指令写进另一个 Agent 的系统提示词，连全局开关都管不到
            //（安全审计 findings）。代价是每次设置子代理人都要确认一次，与 set_persona 一致。
            //
            // clear 不放行也不拦：清空是收敛动作，风险低于写入，直接放行。
            if (!clear) {
              const snapshot = await loadConfig()
              if (snapshot.requireToolConfirmation) {
                const verdict = await requestToolApproval(toolsCtx, exec, patch)
                if (verdict === 'rejected') {
                  return { ok: false, message: T0.toolRejected }
                }
                if (verdict === 'unavailable' || verdict === 'policy-disabled') {
                  // 没有交互界面时不能假装「已确认」—— 明确告诉模型这次没写成。
                  return { ok: false, message: T0.toolRejected }
                }
              }
            }

            // —— 排队：spawn 之前登记，子代理出生即带人设 ——
            //
            // 显式 pending: true 才算排队，不猜意图：主代理忘了传 session 时若静默入队，
            // 下一个子代理会莫名带上人设，这比报错难查得多。
            if (args.pending === true) {
              // 空载荷（全部字段都是空串 / null）**不入队**。
              //
              // S27 的注释写着「no-op 而不是占位」，但原先只判了 `Object.keys(patch).length`：
              // `{ customInstructions: '' }` 的键数是 1，于是照样入队 —— 一张没有任何内容的卡
              // 会占住队首，把后面真正登记的那张挤到第二位（S30 实测领到的正是这张空卡）。
              const hasEffect = Object.keys(patch).some((key) => patch[key] !== '' && patch[key] != null)
              if (!clear && !hasEffect) {
                return { ok: true, message: T0.toolNoChanges, pending: true, queued: pendingSubagentPersonas.length }
              }
              if (clear) {
                // 只清**自己登记的**：一刀切会顺手干掉并行任务里别人的卡。
                const before = pendingSubagentPersonas.length
                for (let i = pendingSubagentPersonas.length - 1; i >= 0; i -= 1) {
                  if (pendingSubagentPersonas[i].parentSession === callerSessionId) pendingSubagentPersonas.splice(i, 1)
                }
                const removed = before - pendingSubagentPersonas.length
                return { ok: true, message: T0.toolSubagentQueueCleared, pending: true, queued: pendingSubagentPersonas.length, cleared: removed }
              }
              pendingSubagentPersonas.push({ override: patch, personaName: personaWanted || null, parentSession: callerSessionId })
              if (pendingSubagentPersonas.length > PENDING_SUBAGENT_LIMIT) pendingSubagentPersonas.shift()
              return { ok: true, message: T0.toolSubagentQueued, pending: true, queued: pendingSubagentPersonas.length }
            }

            // —— 目标子会话：必须是**自己名下的活动子代理** ——
            const active = activeSubagentsOf(ctx, callerSessionId)
            let target = typeof args.session === 'string' ? args.session.trim() : ''
            if (target !== '' && !isSessionId(target)) {
              return { ok: false, message: 'session 不是合法的会话 id。' }
            }
            if (target === '') {
              if (active.length === 1) {
                target = sessionIdOfAgent(active[0]) || ''
              } else if (active.length === 0) {
                return { ok: false, message: T0.toolSubagentNoTarget }
              } else {
                const ids = active.map((a) => sessionIdOfAgent(a)).filter(Boolean)
                return { ok: false, message: T0.toolSubagentNeedTarget + ids.join(', ') }
              }
            }

            // ⚠️ 归属校验：显式传的 session 必须出现在自己的活动列表里。
            //
            // 少了这一步，主代理就能给任意已知 sessionId 写人设覆盖（上游 PR #4 的实现
            // 只校验了 id 格式）。代价是「刚 spawn、还没进 agents.list() 的子代理」不能用
            // 显式 session 设置 —— 那正是 pending 要解决的场景。
            if (!active.some((a) => sessionIdOfAgent(a) === target)) {
              return { ok: false, message: T0.toolSubagentNotMine }
            }

            if (clear) {
              // 把白名单里的每一项都置空 ⇒ helper 会把它们从覆盖里删掉 ⇒ 覆盖为空 ⇒ 删 sidecar
              const wipe = {}
              for (const key of SESSION_OVERRIDE_FIELDS) wipe[key] = ''
              await writeSessionPersonaPatch(target, wipe, null)
              refreshPromptAndInject(ctx, config)
              return { ok: true, message: T0.toolSubagentCleared, session: target }
            }

            const written = await writeSessionPersonaPatch(target, patch, personaWanted || null)
            refreshPromptAndInject(ctx, config)
            return {
              ok: true,
              message: T0.toolSubagentUpdated,
              session: target,
              ...(written.personaName ? { personaName: written.personaName } : {}),
              changes: Object.fromEntries(Object.entries(written.override || {}))
            }
          } catch (err) {
            return { ok: false, message: String(err.message || err) }
          }
        }
      }))
    }).catch((err) => {
      toolsCtx.logger?.warn?.('[dsh-soul] set_persona tool not registered: ' + String((err && err.message) || err))
    })
  })
}

// ==================== 主入口 ====================

export async function apply(ctx) {
  // 加载配置
  await loadConfig()

  // 加载工作区绑定表。
  //
  // 必须在装配路径之外做完：system prompt section 的 text provider 是**同步**的
  // （见 registerSystemPrompt 里的说明），不能在里面 await 读盘。这里读一次，
  // 之后每轮装配只做纯字符串比较。失败不阻塞启动（绑定是可选增强）。
  await ensureBindings()
  
  // 提供 soulConfig 服务
  ctx.provide('soulConfig', {
    async getConfig() {
      return await loadConfig()
    },
    async updateConfig(newConfig) {
      // 与 HTTP 保存共用同一套校验；失败时抛错给服务调用方；返回更新后的配置
      const { patch, errors } = sanitizeConfig(newConfig)
      if (Object.keys(errors).length > 0) {
        throw new Error('配置校验失败：' + formatFieldErrors(errors))
      }
      const { config, promptChanged } = await commitConfig(current => ({ ...current, ...patch }), { source: 'service', action: 'update' })
      // 送达与另外三条写路径保持一致：服务调用方（其它插件）改配置后同样应当
      // 立即反映到活动会话，否则「改了配置不生效」会从服务这条路再次出现。
      if (promptChanged.length > 0) refreshPromptAndInject(ctx, config)
      return config
    },
    async getSystemPrompt() {
      const config = await loadConfig()
      return compilePrompt(config)
    },
    async resetConfig() {
      // 与 HTTP / 斜杠命令两条重置入口共用逃生口
      const { config, promptChanged } = await resetConfigWithEscape({ source: 'service', action: 'reset' })
      if (promptChanged.length > 0) refreshPromptAndInject(ctx, config)
      return config
    }
  })
  
  // 注册各模块
  registerRoutes(ctx)
  registerQuoteBinding(ctx)
  registerPersonaRoutes(ctx)
  registerTransferRoutes(ctx)
  registerHistoryRoutes(ctx)
  registerBindingRoutes(ctx)
  registerWorkspaceRoutes(ctx)
  registerSessionScopeRoutes(ctx)
  registerCommands(ctx)
  registerSystemPrompt(ctx)
  registerTools(ctx)
  registerWorkspaceIndex(ctx)
}

export { name }
