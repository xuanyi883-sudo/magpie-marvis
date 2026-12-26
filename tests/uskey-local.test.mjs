// uskey 本地签名 —— 与 6 组真实抓包样本逐字节对照（原生格式，长度随 TLV 变化）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mintUskey, parseUskey, defaultEnvJson } from '../src/marvis/uskey.mjs'

const VECTORS = JSON.parse(readFileSync(new URL('./uskey-vectors-544.json', import.meta.url), 'utf8'))

function vectorArgs(v, patch = {}) {
  return {
    busId: v.busId,
    busInfo: v.busInfo,
    qimei36: v.qimei36,
    qimei36_1: v.qimei36_1,
    nowMs: v.ts_ms,
    tsSec: Math.floor(v.ts_ms / 1000),
    rand8: Buffer.from(v.rand8, 'hex'),
    fp15: Buffer.from(v.fp15, 'hex'),
    envJson: v.envJson,
    prefix: Buffer.from(v.prefix, 'hex'),
    ...patch,
  }
}

for (const v of VECTORS) {
  test(`抓包向量逐字节一致：${v.name}`, () => {
    const out = mintUskey(vectorArgs(v))
    assert.equal(out, v.expected)
    assert.equal(out.length, v.expected.length)
  })
}

const BASE = VECTORS[0]

test('model 改一个字符就改变签名', () => {
  const a = mintUskey(vectorArgs(BASE))
  const b = mintUskey(vectorArgs(BASE, {
    busInfo: BASE.busInfo.replace('model=app-auto', 'model=app-autp'),
  }))
  assert.notEqual(a, b)
})

test('nonce 不复用时签名不同', () => {
  const a = mintUskey(vectorArgs(BASE))
  const b = mintUskey(vectorArgs(BASE, {
    busInfo: BASE.busInfo.replace('nonce=797d66e3', 'nonce=797d66e4'),
  }))
  assert.notEqual(a, b)
})

test('parseUskey 能读回 TLV 原始字段', () => {
  const { tlv, g } = parseUskey(BASE.expected)
  assert.equal(g.length % 8, 0)
  assert.equal(tlv.subarray(0, 4).toString('hex'), '00000459')
  let p = 4
  const read = () => {
    const len = tlv.readUInt16BE(p)
    const val = tlv.subarray(p + 2, p + 2 + len)
    p += 2 + len
    return val.toString('utf8')
  }
  assert.equal(read(), '0WIN06Y06DKV1IUQ')
  assert.equal(read(), '1.60.38.12')
  assert.equal(read(), BASE.busId)
})

test('默认 envJson 对齐官方 broker 快照（137 字节）', () => {
  const old = process.env.MAGPIE_https_proxy
  process.env.MAGPIE_https_proxy = 'http://127.0.0.1:7890'
  try {
    const env = defaultEnvJson(1798209863).toString('utf8')
    assert.equal(env.length, 137)
    assert.equal(env, '{"1":19,"10":0,"11":1,"12":0,"13":0,"14":"127.0.0.1:7890","15":0,"2":1798209863,"3":3,"4":1,"5":0,"6":0,"7":0,"8":"sandbox_launcher.exe"}')
  } finally {
    if (old === undefined) delete process.env.MAGPIE_https_proxy
    else process.env.MAGPIE_https_proxy = old
  }
})

test('envJson 的 "14" 取当前进程 MAGPIE_https_proxy 的 host（不写死）', () => {
  const old = process.env.MAGPIE_https_proxy
  process.env.MAGPIE_https_proxy = 'http://10.0.0.9:8888'
  try {
    assert.ok(defaultEnvJson(1798209863).toString('utf8').includes('"14":"10.0.0.9:8888"'))
  } finally {
    if (old === undefined) delete process.env.MAGPIE_https_proxy
    else process.env.MAGPIE_https_proxy = old
  }
})
