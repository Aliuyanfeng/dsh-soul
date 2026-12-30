// lib/scope-provenance.mjs — 字段级「生效来源」推导（纯函数，零宿主依赖）
//
// 三级作用域（Global → Workspace → Session，另有目录绑定回退）最难解释的一点是：
// 「这个字段到底是谁改的？」粗粒度的 source 只能说「跟随上层」，而一次只覆盖
// style 的工作区绑定，其余字段其实仍来自全局。
//
// 这里按**相邻层的中间配置**比对，而不是重写一套合并规则：configForScope 在每层
// 合并后把中间产物交给本函数，来源完全由真实合并结果推导，两者不可能漂移；
// 新增作用域字段或改合并语义时，不需要再同步第二份白名单。

import { PROMPT_INPUT_FIELDS } from './config.mjs'

export const PROVENANCE_LAYERS = ['global', 'workspace', 'directory', 'session']

const sameValue = (a, b) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)

/**
 * 逐字段推导最终生效来源。
 * @param {object} base 全局配置
 * @param {{ workspace?: object, directory?: object, session?: object }} steps 各层合并后的中间配置
 * @param {string[]} [fields] 需要解释的字段集合
 * @returns {Record<string, 'global'|'workspace'|'directory'|'session'>}
 */
export function fieldProvenanceOf(base, steps = {}, fields = PROMPT_INPUT_FIELDS) {
  const src = base && typeof base === 'object' ? base : {}
  const provenance = {}
  for (const field of fields) {
    let layer = 'global'
    let prev = src
    for (const name of PROVENANCE_LAYERS.slice(1)) {
      const curr = steps[name]
      if (!curr || typeof curr !== 'object') continue
      if (!sameValue(prev[field], curr[field])) layer = name
      prev = curr
    }
    provenance[field] = layer
  }
  return provenance
}

/**
 * 该会话最高优先级的非全局来源，用于会话行摘要；没有覆盖返回 'global'。
 */
export function primaryLayerOf(provenance) {
  if (!provenance || typeof provenance !== 'object') return 'global'
  for (let i = PROVENANCE_LAYERS.length - 1; i >= 0; i--) {
    if (Object.values(provenance).includes(PROVENANCE_LAYERS[i])) return PROVENANCE_LAYERS[i]
  }
  return 'global'
}
