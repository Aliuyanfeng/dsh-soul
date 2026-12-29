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

export const EXPORT_VERSION = 1
// 与 index.mjs 的 MAX_BODY_BYTES 对齐：导入包必须能整包通过 readJsonBody。
export const MAX_EXPORT_BYTES = 64 * 1024
export const MAX_PRESETS = 100

const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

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
 * @param {object} config 当前配置
 * @returns {{ version: number, exportedAt: string, personas: Record<string, object> }}
 */
export function exportPayload(config) {
  const src = isPlainObject(config) ? config : {}
  const personas = {}
  const library = normalizePersonas(src.personas)
  for (const [name, entry] of Object.entries(library)) {
    if (isBuiltinPersona(name)) continue
    const clean = cleanPersonaValues(entry)
    if (clean !== null && Object.keys(clean).length > 0) personas[name] = clean
  }
  return { version: EXPORT_VERSION, exportedAt: new Date().toISOString(), personas }
}

/**
 * 校验导入包（读侧一律当不可信输入）。
 * 任一处不合法即整单拒绝并回报字段级原因 —— 与配置写路径「非法整单拒绝」同规则，
 * 避免「导进去了 9 个、悄悄丢了 1 个」却报成功。
 *
 * @param {unknown} raw
 * @returns {{ ok: true, payload: { personas: Record<string, object> } }
 *          | { ok: false, errors: Record<string, string> }}
 */
export function validateImportPayload(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: { _: '导入包必须是 JSON 对象' } }
  }
  if (raw.version !== EXPORT_VERSION) {
    return { ok: false, errors: { version: `只支持版本 ${EXPORT_VERSION} 的预设包（当前 ${String(raw.version)}）` } }
  }
  if (JSON.stringify(raw).length > MAX_EXPORT_BYTES) {
    return { ok: false, errors: { _: `预设包超过大小上限 ${MAX_EXPORT_BYTES} 字节` } }
  }
  const allowed = new Set(['version', 'exportedAt', 'personas'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { ok: false, errors: { [key]: '导入包含不支持的字段（本包只包含预设库）' } }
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
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return { ok: true, payload: { personas } }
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
