// scripts/verify-transfer.mjs — 预设包导出 / 导入的离线回归（npm run verify:transfer）
//
// 两层验证：
//   ① lib/export-import.mjs 纯函数：什么能进包、什么能进库、同名冲突怎么处理；
//   ② 真挂载 index.mjs 跑 HTTP 路由：导出 → 导入 → 审计 → 撤销闭环，
//      以及方法校验与 CSRF（写路由的既有防线不能漏掉新端点）。
//
// 最怕的安静失败：导入悄悄改了活动配置或「关于你」、覆盖同名预设、
// 或新增预设没进审计导致撤销不了 —— 断言全部打在这些地方。
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertCount } from './lib/skip-report.mjs'
import { EXPORT_VERSION, MAX_EXPORT_BYTES, applyImportToConfig, exportPayload, validateImportPayload } from '../lib/export-import.mjs'
import { PERSONA_FIELDS } from '../lib/config.mjs'
import { MAX_ART_BYTES, artKeyOf } from '../lib/persona-art.mjs'

const EXPECTED_ASSERTIONS = 12

// 仅供测试的最小合法文件头：上传/导入按 magic bytes 判定，不解析像素内容。
const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 0x41)])
const jpgBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(16, 0x42)])
const dataUrlOf = (buf, mime = 'image/png') => `data:${mime};base64,${buf.toString('base64')}`
let passed = 0
const check = async (name, fn) => {
  passed++
  try { await fn(); console.log('  ✓ ' + name) }
  catch (err) { err.message = `【${name}】${err.message}`; throw err }
}

const tmp = mkdtempSync(join(tmpdir(), 'soul-transfer-'))
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }) } catch {} })

console.log('纯函数层')

await check('导出包只含自建预设，不含内置、关于你、工作区与活动配置', () => {
  const payload = exportPayload({
    nickname: '张三',
    occupation: '工程师',
    bio: '隐私信息',
    style: 'roast',
    language: 'en',
    workspaces: { version: 1, scopes: { 'ws-1': { style: 'casual' } } },
    activePersonaName: '极简主义者',
    personas: {
      '我的预设': { style: 'efficient', customInstructions: '只给结论', nickname: '不该带出', updatedAt: '2026-01-01' },
      '极简主义者': { style: 'efficient' },
      __proto__: { style: 'roast' }
    }
  })
  assert.deepEqual(Object.keys(payload).sort(), ['exportedAt', 'personas', 'version'])
  assert.equal(payload.version, EXPORT_VERSION)
  assert.ok(!Number.isNaN(Date.parse(payload.exportedAt)))
  assert.deepEqual(Object.keys(payload.personas), ['我的预设'])
  assert.deepEqual(Object.keys(payload.personas['我的预设']).sort(), ['customInstructions', 'style'])
  assert.equal(payload.personas['我的预设'].nickname, undefined)
  assert.equal(JSON.stringify(payload).includes('隐私信息'), false)
  assert.equal(JSON.stringify(payload).includes('张三'), false)
})

await check('导出包对非法预设字段做白名单清洗，坏值不带进包', () => {
  const payload = exportPayload({
    personas: {
      '好预设': { style: 'casual', 未知字段: 'x' },
      '坏预设': { style: '绝无此风格' }
    }
  })
  assert.deepEqual(Object.keys(payload.personas), ['好预设'])
  assert.deepEqual(payload.personas['好预设'], { style: 'casual' })
})

await check('校验导入包：版本、未知字段、预设名与字段值逐项设防', () => {
  const good = { version: EXPORT_VERSION, exportedAt: '2026-01-01', personas: { A: { style: 'casual' } } }
  assert.equal(validateImportPayload(good).ok, true)
  assert.equal(validateImportPayload({ ...good, version: 99 }).ok, false)
  assert.equal(validateImportPayload({ ...good, config: { style: 'casual' } }).ok, false)
  assert.equal(validateImportPayload({ ...good, personas: { '极简主义者': { style: 'casual' } } }).ok, false)
  assert.equal(validateImportPayload({ ...good, personas: { '   ': { style: 'casual' } } }).ok, false)
  assert.equal(validateImportPayload({ ...good, personas: { ['x'.repeat(31)]: { style: 'casual' } } }).ok, false)
  assert.equal(validateImportPayload({ ...good, personas: { 'a\nb': { style: 'casual' } } }).ok, false)
  const polluted = validateImportPayload({
    ...good,
    personas: JSON.parse('{"__proto__": {"style": "casual"}, "B": {"style": "casual"}}')
  })
  assert.equal(polluted.ok, true)
  assert.deepEqual(Object.keys(polluted.payload.personas), ['B'], '保留键在读侧被剔除')
  assert.equal(Object.prototype.style, undefined, '原型不得被污染')
  assert.equal(validateImportPayload({ ...good, personas: { A: { style: '不存在' } } }).ok, false)
  assert.equal(validateImportPayload({ ...good, personas: { A: { customInstructions: '长'.repeat(2001) } } }).ok, false)
  assert.equal(validateImportPayload(null).ok, false)
  const huge = { version: EXPORT_VERSION, personas: { A: { customInstructions: 'x'.repeat(MAX_EXPORT_BYTES + 1) } } }
  assert.equal(validateImportPayload(huge).ok, false)
})

await check('严格校验不被归一化吞掉：坏条目/未知字段/前后空格/空预设一律整单拒绝', () => {
  const wrap = (personas) => ({ version: EXPORT_VERSION, personas })
  assert.equal(validateImportPayload(wrap('not-an-object')).ok, false)
  assert.equal(validateImportPayload(wrap({ 坏条目: 'oops', 好条目: { style: 'casual' } })).ok, false)
  assert.equal(validateImportPayload(wrap({ A: { style: 'casual', nickname: '张三' } })).ok, false, '包内预设不得夹带「关于你」')
  assert.equal(validateImportPayload(wrap({ ' A ': { style: 'casual' } })).ok, false)
  assert.equal(validateImportPayload(wrap({ 空壳: {} })).ok, false)
  const many = {}
  for (let i = 0; i < 101; i++) many[`预设${i}`] = { style: 'casual' }
  assert.equal(validateImportPayload(wrap(many)).ok, false)
  // 导出的预设若为空壳会被导出跳过，保证「导出 → 导入」自洽
  const empty = exportPayload({ personas: { 空预设: {} } })
  assert.deepEqual(empty.personas, {})
})

await check('导出包可选 art 携带自建预设插画，坏图 / 内置 / 无插画不进包', () => {
  const config = {
    personas: {
      '有图预设': { style: 'efficient' },
      '坏图预设': { style: 'casual' },
      '无图预设': { style: 'roast' },
      '极简主义者': { style: 'efficient' }
    }
  }
  assert.equal('art' in exportPayload(config), false, '无 artOf 时不出现 art 键，兼容旧包')
  const artOf = (name) => {
    if (name === '有图预设') return { buf: pngBuf, mime: 'image/png' }
    if (name === '坏图预设') return { buf: Buffer.from('not-an-image'), mime: 'image/png' }
    if (name === '极简主义者') return { buf: jpgBuf, mime: 'image/jpeg' }
    return null
  }
  const payload = exportPayload(config, artOf)
  assert.deepEqual(Object.keys(payload).sort(), ['art', 'exportedAt', 'personas', 'version'])
  assert.deepEqual(Object.keys(payload.art), ['有图预设'])
  assert.equal(payload.art['有图预设'], dataUrlOf(pngBuf))
  assert.equal(payload.art['极简主义者'], undefined)
})

await check('导入包插画严格校验：合法通过，伪装 MIME / 坏 base64 / 孤立插画 / 超限整单拒绝', () => {
  const wrap = (art) => ({ version: EXPORT_VERSION, personas: { A: { style: 'casual' } }, art })
  const good = validateImportPayload(wrap({ A: dataUrlOf(pngBuf) }))
  assert.equal(good.ok, true)
  assert.equal(good.payload.art.A.mime, 'image/png')
  assert.deepEqual(good.payload.art.A.buf, pngBuf)
  assert.equal(validateImportPayload(wrap({ A: dataUrlOf(jpgBuf, 'image/png') })).ok, false, '声明与文件头不符')
  assert.equal(validateImportPayload(wrap({ A: 'data:image/png;base64,!!!' })).ok, false)
  assert.equal(validateImportPayload(wrap({ A: `data:image/svg+xml;base64,${pngBuf.toString('base64')}` })).ok, false)
  assert.equal(validateImportPayload(wrap({ A: dataUrlOf(Buffer.alloc(MAX_ART_BYTES + 1, 0x41)) })).ok, false)
  assert.equal(validateImportPayload(wrap({ 不在包内: dataUrlOf(pngBuf) })).ok, false)
  assert.equal(validateImportPayload(wrap('not-an-object')).ok, false)
  assert.equal(validateImportPayload({ version: EXPORT_VERSION, personas: { A: { style: 'casual' } } }).ok, true, '旧包没有 art 仍合法')
})

await check('合并导入：只新增、不覆盖同名、不动活动配置，且幂等', () => {
  const base = { nickname: '张三', style: 'roast', personas: { 已有: { style: 'casual' } } }
  const payload = {
    personas: {
      已有: { style: 'humorous' },
      新增: { style: 'efficient', customInstructions: '只给结论' }
    }
  }
  const first = applyImportToConfig(base, payload)
  assert.deepEqual(first.added, ['新增'])
  assert.deepEqual(first.conflicts, ['已有'])
  assert.deepEqual(first.unchanged, [])
  assert.equal(first.config.nickname, '张三', '导入不得改动「关于你」')
  assert.equal(first.config.style, 'roast', '导入不得改动活动配置')
  assert.deepEqual(first.config.personas['已有'], { style: 'casual' }, '同名预设不得被覆盖')
  assert.equal(first.config.personas['新增'].style, 'efficient')
  assert.ok(first.config.personas['新增'].updatedAt)

  const again = applyImportToConfig(first.config, payload)
  assert.deepEqual(again.added, [])
  assert.deepEqual(again.conflicts, ['已有'])
  assert.deepEqual(again.unchanged, ['新增'], '重复导入同一份包应识别为无变化')
  assert.equal(base.personas['新增'], undefined, '纯函数不得原地修改入参')
  for (const key of Object.keys(first.config.personas['新增'])) {
    assert.ok(PERSONA_FIELDS.includes(key) || key === 'updatedAt', `预设只含白名单字段：${key}`)
  }
})

console.log('HTTP 路由闭环（真挂载 index.mjs）')

const copy = join(tmp, 'pkg')
mkdirSync(copy, { recursive: true })
for (const f of ['index.mjs', 'package.json']) cpSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), f), join(copy, f))
for (const d of ['lib', 'locale']) {
  cpSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), d), join(copy, d), { recursive: true })
}
const nm = join(copy, 'node_modules', '@deepseek-ai', 'dsh-llm')
mkdirSync(nm, { recursive: true })
writeFileSync(join(nm, 'package.json'), '{"name":"@deepseek-ai/dsh-llm","version":"0.0.0","type":"module","main":"index.mjs"}')
writeFileSync(join(nm, 'index.mjs'), 'export function createUserMessage(){return {}}')
const dshHome = join(tmp, 'home')
process.env.DSH_HOME = dshHome
mkdirSync(dshHome, { recursive: true })

const mod = await import(pathToFileURL(join(copy, 'index.mjs')).href)
const routes = new Map()
const ctx = {
  systemPrompt: { section() { return () => {} }, context() { return () => {} } },
  webServer: { register(route) { routes.set(route.path, route.handler) } },
  logger: { warn() {}, error() {}, info() {} },
  get() { return undefined },
  inject(names, cb) {
    const list = Array.isArray(names) ? names : [names]
    if (list.length && list.every((n) => n === 'systemPrompt' || n === 'webServer')) cb(ctx)
  },
  provide() {}, effect(fn) { return fn() }, on() {}, emit() {}
}
await mod.apply(ctx)

const call = async (path, body, method = 'POST', headers = {}) => {
  const handler = routes.get(path)
  assert.ok(handler, `路由未注册：${path}`)
  let out
  let status
  const res = { writeHead(code) { status = code }, end(text) { out = text } }
  const req = {
    method,
    url: path,
    headers: method === 'POST' ? { 'content-type': 'application/json', ...headers } : headers
  }
  if (method === 'POST') {
    req[Symbol.asyncIterator] = async function* () {
      yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    }
  }
  await handler(req, res)
  return { status, body: JSON.parse(out) }
}

await check('导出 / 导入路由的方法校验与 CSRF 防线', async () => {
  assert.equal((await call('/api/soul/export', null, 'POST')).status, 405)
  assert.equal((await call('/api/soul/import', null, 'GET')).status, 405)
  const pack = { version: EXPORT_VERSION, personas: { A: { style: 'casual' } } }
  assert.equal((await call('/api/soul/import', pack, 'POST', { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await call('/api/soul/import', JSON.stringify(pack), 'POST', { 'content-type': 'text/plain' })).status, 415)
})

await check('导出 → 导入 → 预设落盘与审计留痕，撤销导入可回退', async () => {
  const saved = await call('/api/soul/personas/save', {
    name: '迁移预设',
    draft: { style: 'efficient', customInstructions: '只给结论，不写铺垫。' }
  })
  assert.equal(saved.status, 200)
  const exported = await call('/api/soul/export', null, 'GET')
  assert.equal(exported.status, 200)
  assert.equal(exported.body.version, EXPORT_VERSION)
  assert.equal(exported.body.ok, undefined, '导出是纯包，下载即可再导入（不带 HTTP 信封）')
  assert.deepEqual(Object.keys(exported.body.personas), ['迁移预设'])
  assert.equal(exported.body.personas['迁移预设'].customInstructions, '只给结论，不写铺垫。')

  const deleted = await call('/api/soul/personas/delete', { name: '迁移预设' })
  assert.equal(deleted.status, 200)
  const imported = await call('/api/soul/import', exported.body)
  assert.equal(imported.status, 200)
  assert.deepEqual(imported.body.added, ['迁移预设'])
  assert.equal(imported.body.conflicts.length, 0)
  const onDisk = JSON.parse(readFileSync(join(dshHome, 'soul-config.json'), 'utf8'))
  assert.equal(onDisk.personas['迁移预设'].style, 'efficient')
  assert.equal(onDisk.nickname, '', '导入不得改动活动配置与「关于你」')

  const history = await call('/api/soul/history', null, 'GET')
  const entry = history.body.entries[0]
  assert.equal(entry.action, 'import')
  assert.equal(entry.source, 'web')
  assert.deepEqual(entry.personas.added, ['迁移预设'])
  assert.equal(Object.keys(entry.before || {}).length, 0)

  const rollback = await call('/api/soul/history/rollback', { id: entry.id })
  assert.equal(rollback.status, 200, JSON.stringify(rollback.body))
  const after = JSON.parse(readFileSync(join(dshHome, 'soul-config.json'), 'utf8'))
  assert.equal(after.personas['迁移预设'], undefined, '撤销导入应撤掉它新增的预设')
})

await check('同名预设不覆盖、重复导入幂等', async () => {
  const pack = { version: EXPORT_VERSION, personas: { 包内预设: { style: 'casual', customInstructions: '轻松聊。' } } }
  const first = await call('/api/soul/import', pack)
  assert.deepEqual(first.body.added, ['包内预设'])
  const second = await call('/api/soul/import', pack)
  assert.deepEqual(second.body.added, [])
  assert.deepEqual(second.body.unchanged, ['包内预设'])
  const overwritten = await call('/api/soul/personas/save', {
    name: '包内预设',
    draft: { style: 'roast', customInstructions: '轻松聊。' }
  })
  assert.equal(overwritten.status, 200)
  const third = await call('/api/soul/import', pack)
  assert.deepEqual(third.body.conflicts, ['包内预设'])
  assert.equal(third.body.personas['包内预设'].style, 'roast', '同名内容不同时不得覆盖')
})

await check('非法导入包整单拒绝（400）且不改动磁盘配置', async () => {
  const before = readFileSync(join(dshHome, 'soul-config.json'), 'utf8')
  const bad = {
    version: EXPORT_VERSION,
    personas: { 坏包: { style: '不存在' }, 好包: { style: 'casual' } }
  }
  const res = await call('/api/soul/import', bad)
  assert.equal(res.status, 400)
  assert.ok(res.body.errors['personas.坏包'])
  assert.equal(readFileSync(join(dshHome, 'soul-config.json'), 'utf8'), before)
})

await check('HTTP 闭环：插画随包导出 → 导入落盘 → 撤销导入清掉，且不覆盖同名插画', async () => {
  const artDir = join(dshHome, 'soul-art')
  const artPath = (name, ext = '.png') => join(artDir, artKeyOf(name) + ext)
  const upload = await call('/api/soul/persona-art', { name: '带图预设', dataUrl: dataUrlOf(pngBuf) })
  assert.equal(upload.status, 200)
  assert.equal((await call('/api/soul/personas/save', { name: '带图预设', draft: { style: 'efficient' } })).status, 200)

  const exported = await call('/api/soul/export', null, 'GET')
  assert.equal(exported.status, 200)
  assert.equal(exported.body.art['带图预设'], dataUrlOf(pngBuf))
  assert.equal(exported.body.art['迁移预设'], undefined, '无插画的预设不进 art')
  assert.equal(exported.body.art['包内预设'], undefined, '无插画的预设不进 art')

  // 删预设 + 清插画，模拟换机后的空环境
  assert.equal((await call('/api/soul/personas/delete', { name: '带图预设' })).status, 200)
  rmSync(artPath('带图预设'), { force: true })
  assert.equal(existsSync(artPath('带图预设')), false)

  const imported = await call('/api/soul/import', exported.body)
  assert.equal(imported.status, 200)
  assert.ok(imported.body.added.includes('带图预设'), '导入应新增带图预设')
  assert.equal(readFileSync(artPath('带图预设')).equals(pngBuf), true, '导入应把插画落盘')

  // 同名预设的内容或插画都不应被重复导入覆盖
  assert.equal((await call('/api/soul/persona-art', { name: '带图预设', dataUrl: dataUrlOf(jpgBuf, 'image/jpeg') })).status, 200)
  const again = await call('/api/soul/import', exported.body)
  assert.ok(again.body.unchanged.includes('带图预设'), '重复导入应识别为内容相同')
  assert.equal(readFileSync(artPath('带图预设', '.jpg')).equals(jpgBuf), true, '重复导入不得覆盖现有插画')

  // 撤销导入应把随包落盘、且已无预设引用的插画一并清掉
  const history = await call('/api/soul/history', null, 'GET')
  const entry = history.body.entries.find((e) => e.action === 'import' && e.personas?.added?.includes('带图预设'))
  assert.ok(entry, '找不到导入记录')
  assert.equal((await call('/api/soul/history/rollback', { id: entry.id })).status, 200)
  assert.equal(existsSync(artPath('带图预设', '.jpg')), false)
  assert.equal(existsSync(artPath('带图预设', '.png')), false)
})

console.log('\n全部通过：' + passed + ' 项检查')
if (!assertCount('verify-transfer', passed, EXPECTED_ASSERTIONS)) process.exit(1)
