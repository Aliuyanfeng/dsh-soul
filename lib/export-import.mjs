// lib/export-import.mjs — 预设包导出 / 导入（纯函数，零宿主依赖）
//
// 定位：**只搬预设库**，不搬活动配置、不搬「关于你」、不搬工作区绑定。
//   - 预设描述「Agent 怎么说话」，可以换机、可以分享；
//   - 「关于你」是使用者本人的身份资料（昵称 / 职业 / 介绍），导出包一旦发给别人
//     就把隐私带出去了；工作区绑定是本机的 workspaceId 与目录事实，换机本就无效；
//   - 活动配置属于「当前正在用什么」，导入不该静默改掉用户已经调好的状态。
//
// 语义：合并新增、不覆盖同名、不覆盖活动配置。导入是纯增量、幂等的动作，
// 因此不需要额外的「确认覆盖」对话框，也不会产生一次无法撤销的配置改写。
// 导入后预设库的变化照常经 commitConfig 写入审计（personas.added 事件），
// 撤销那条记录即可撤回整次导入。

import { normalizePersonas, PERSONA_FIELDS, sanitizeConfig, sanitizePersonaName } from './config.mjs'
import { isBuiltinPersona } from './personas.mjs'
import { MAX_ART_BYTES, USER_ART_EXT, sniffImageMime } from './persona-art.mjs'

export const EXPORT_VERSION = 1
// 顶层可选 art 字段携带自建预设的插画（base64）：单张 ≤1.5MB，
// 整包上限放宽到 16MB（够约 8 张满额插画 + 100 个预设），导入路由按同一上限读 body。
export const MAX_EXPORT_BYTES = 16 * 1024 * 1024
export const MAX_PRESETS = 100

const ART_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/
const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

// 与 POST /api/soul/persona-art 同一套防线：扩展名/MIME 不可信，以真实文件头为准，
// 且 base64 必须规范（防夹带无关字符）。返回 { buf, mime } 或 null。
function cleanArtDataUrl(value) {
  if (typeof value !== 'string') return null
  const match = ART_DATA_URL.exec(value)
  if (!match) return null
  const compact = match[2].replace(/\s+/g, '')
  if (compact.length === 0 || compact.length > MAX_ART_BYTES * 2) return null
  let buf
  try {
    buf = Buffer.from(compact, 'base64')
  } catch {
    return null
  }
  if (buf.length === 0 || buf.length > MAX_ART_BYTES) return null
  if (!USER_ART_EXT[match[1]] || sniffImageMime(buf) !== match[1]) return null
  if (buf.toString('base64').replace(/=+$/, '') !== compact.replace(/=+$/, '')) return null
  return { buf, mime: match[1] }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key])
    return out
  }
  return value
}

// 只保留 PERSONA_FIELDS 白名单，并过一遍与保存路径同一套校验（长度、枚举、trim）。
// 返回 null 表示该条预设不合法；空对象表示没有声明任何人设维度。
function cleanPersonaValues(entry, { strictKeys = false } = {}) {
  if (!isPlainObject(entry)) return null
  if (strictKeys) {
    for (const key of Object.keys(entry)) {
      if (!PERSONA_FIELDS.includes(key)) return null
    }
  }
  const values = {}
  for (const key of PERSONA_FIELDS) {
    if (hasOwn(entry, key)) values[key] = entry[key]
  }
  const { patch, errors } = sanitizeConfig(values)
  if (Object.keys(errors).length > 0) return null
  return patch
}

/**
 * 构造导出包：只含内置之外的自建预设（内置预设随插件分发，不进磁盘、也不进包）。
 * 传入可选 artOf(name) 时，把用户为该预设上传的插画一并编码进顶层 art 字段；
 * 无插画则不出现 art 键，保持与旧版包完全兼容。
 * @param {object} config 当前配置
 * @param {(name: string) => { buf: Buffer, mime: string } | null} [artOf]
 * @returns {{ version: number, exportedAt: string, personas: Record<string, object>, art?: Record<string, string> }}
 */
export function exportPayload(config, artOf) {
  const src = isPlainObject(config) ? config : {}
  const personas = {}
  const library = normalizePersonas(src.personas)
  for (const [name, entry] of Object.entries(library)) {
    if (isBuiltinPersona(name)) continue
    const clean = cleanPersonaValues(entry)
    if (clean !== null && Object.keys(clean).length > 0) personas[name] = clean
  }
  const payload = { version: EXPORT_VERSION, exportedAt: new Date().toISOString(), personas }
  if (typeof artOf === 'function') {
    const art = {}
    for (const name of Object.keys(personas)) {
      const result = artOf(name)
      if (!result || !result.buf || !USER_ART_EXT[result.mime]) continue
      const buf = Buffer.isBuffer(result.buf) ? result.buf : Buffer.from(result.buf)
      if (buf.length === 0 || buf.length > MAX_ART_BYTES || sniffImageMime(buf) !== result.mime) continue
      art[name] = `data:${result.mime};base64,${buf.toString('base64')}`
    }
    if (Object.keys(art).length > 0) payload.art = art
  }
  return payload
}

/**
 * 校验导入包（读侧一律当不可信输入）。
 * 任一处不合法即整单拒绝并回报字段级原因 —— 与配置写路径「非法整单拒绝」同规则，
 * 避免「导进去了 9 个、悄悄丢了 1 个」却报成功。
 *
 * @param {unknown} raw
 * @returns {{ ok: true, payload: { personas: Record<string, object>, art: Record<string, { buf: Buffer, mime: string }> } }
 *          | { ok: false, errors: Record<string, string> }}
 */
export function validateImportPayload(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: { _: '导入包必须是 JSON 对象' } }
  }
  if (raw.version !== EXPORT_VERSION) {
    return { ok: false, errors: { version: `只支持版本 ${EXPORT_VERSION} 的预设包（当前 ${String(raw.version)}）` } }
  }
  const serialized = JSON.stringify(raw)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_EXPORT_BYTES) {
    return { ok: false, errors: { _: `预设包超过大小上限 ${MAX_EXPORT_BYTES} 字节` } }
  }
  const allowed = new Set(['version', 'exportedAt', 'personas', 'art'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { ok: false, errors: { [key]: '导入包含不支持的字段（本包只包含预设库与插画）' } }
  }

  // 注意：这里直接看原始对象，不能先过 normalizePersonas —— 后者会把非对象条目
  // 静默丢掉、把未知字段静默剥掉，于是「坏预设 + 好预设」会被导一半还报成功。
  if (!isPlainObject(raw.personas)) {
    return { ok: false, errors: { personas: '导入包的 personas 必须是对象' } }
  }
  const errors = {}
  const personas = {}
  const reserved = new Set(['__proto__', 'constructor', 'prototype'])
  const names = Object.keys(raw.personas).filter((name) => !reserved.has(name))
  if (names.length > MAX_PRESETS) {
    errors.personas = `预设数量超过上限 ${MAX_PRESETS} 个`
  }
  for (const name of names) {
    const key = `personas.${name}`
    if (sanitizePersonaName(name) !== name || isBuiltinPersona(name)) {
      errors[key] = '预设名非法或与内置预设重名'
      continue
    }
    const clean = cleanPersonaValues(raw.personas[name], { strictKeys: true })
    if (clean === null || Object.keys(clean).length === 0) {
      errors[key] = '预设内容不合法（只含白名单字段，且至少声明一个合法的人设维度）'
      continue
    }
    personas[name] = clean
  }

  // 插画可选、必须与包内自建预设一一对应；坏图整单拒绝，绝不「导一半报成功」。
  const art = {}
  if (hasOwn(raw, 'art')) {
    if (!isPlainObject(raw.art)) {
      errors.art = '导入包的 art 必须是对象'
    } else {
      const artNames = Object.keys(raw.art).filter((name) => !reserved.has(name))
      if (artNames.length > MAX_PRESETS) errors.art = `插画数量超过上限 ${MAX_PRESETS} 张`
      for (const name of artNames) {
        if (!hasOwn(personas, name)) {
          errors[`art.${name}`] = '插画对应的预设不在包内'
          continue
        }
        const parsed = cleanArtDataUrl(raw.art[name])
        if (!parsed) {
          errors[`art.${name}`] = '插画必须是合法的 PNG / JPEG / WebP base64 data URL，且不超过 1.5 MB'
          continue
        }
        art[name] = parsed
      }
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return { ok: true, payload: { personas, art } }
}

/**
 * 把导入的预设合并进当前配置（纯函数，返回新配置，绝不改动入参）。
 *
 * 同名判定按**内容**而非仅按名字：内容一致记 unchanged，内容不同记 conflicts 并跳过，
 * 于是重复导入同一份包是幂等的，且绝不静默覆盖用户后来的编辑。
 *
 * @returns {{ config: object, added: string[], conflicts: string[], unchanged: string[] }}
 */
export function applyImportToConfig(current, payload) {
  const src = isPlainObject(current) ? current : {}
  const personas = normalizePersonas(src.personas)
  const imported = payload && isPlainObject(payload.personas) ? payload.personas : {}
  const added = []
  const conflicts = []
  const unchanged = []
  const now = new Date().toISOString()

  for (const [name, entry] of Object.entries(imported)) {
    if (sanitizePersonaName(name) === null || isBuiltinPersona(name)) continue
    const clean = cleanPersonaValues(entry)
    if (clean === null || Object.keys(clean).length === 0) continue
    if (!hasOwn(personas, name)) {
      personas[name] = { ...clean, updatedAt: now }
      added.push(name)
    } else if (JSON.stringify(canonical(cleanPersonaValues(personas[name]))) === JSON.stringify(canonical(clean))) {
      unchanged.push(name)
    } else {
      conflicts.push(name)
    }
  }
  return { config: { ...src, personas }, added, conflicts, unchanged }
}
