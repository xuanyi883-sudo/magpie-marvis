// 签名上下文必须与最终请求头一字不差
import test from 'node:test'
import assert from 'node:assert/strict'
import { llmHeadersSigned } from '../src/marvis/protocol.mjs'

const acct = { openid: '0'.repeat(32), accessToken: 'tok', guid: 'g'.repeat(32), loginType: '1' }
const ctx = {
  scene: 'agent_chat', agentTag: 'auto_discovery',
  conversationId: 'conv-123', responseId: 'resp-456',
  model: 'main-auto', nonce: 'nonce-789',
}

test('签名头与 bus_info 七字段完全一致', () => {
  const h = llmHeadersSigned(acct, ctx)
  assert.equal(h['Marvis-AgentTag'], ctx.agentTag)
  assert.equal(h['Marvis-Conversation-ID'], ctx.conversationId)
  assert.equal(h['Marvis-Response-ID'], ctx.responseId)
  assert.equal(h['Marvis-Scene'], ctx.scene)
  const ext = JSON.parse(h['Ual-Access-MarvisExt'])
  assert.equal(ext.nonce, ctx.nonce)
  assert.equal(ext.qimei36.length, 36)
})

test('model 参与签名：改 model 后 uskey 变化', () => {
  const a = llmHeadersSigned(acct, ctx)['Ual-Access-MarvisExt']
  const b = llmHeadersSigned(acct, { ...ctx, model: 'main-autp' })['Ual-Access-MarvisExt']
  assert.notEqual(JSON.parse(a).uskey, JSON.parse(b).uskey)
})

test('缺少 model 时明确报错，不退回随机 uskey', () => {
  assert.throws(() => llmHeadersSigned(acct, { ...ctx, model: '' }), /model/)
})

test('真 qimei36 参与签名，请求头与 TLV 使用同一个值', () => {
  const real = '0123456789abcdef012345673000deadbeef' // 合成夹具，不是真实设备
  const a = llmHeadersSigned(acct, { ...ctx, qimei36: real })
  const b = llmHeadersSigned(acct, { ...ctx, qimei36: 'f'.repeat(36) })
  assert.equal(JSON.parse(a['Ual-Access-MarvisExt']).qimei36, real)
  assert.notEqual(
    JSON.parse(a['Ual-Access-MarvisExt']).uskey,
    JSON.parse(b['Ual-Access-MarvisExt']).uskey,
  )
})

test('正常 llmHeadersSigned 默认签出的 uskey 是 544 字符', () => {
  const old = process.env.MAGPIE_https_proxy
  process.env.MAGPIE_https_proxy = 'http://127.0.0.1:7890'
  try {
    const ext = JSON.parse(llmHeadersSigned(acct, ctx)['Ual-Access-MarvisExt'])
    assert.equal(ext.uskey.length, 544, '默认 envJson 要按抓包完整版走 544，不是 504')
  } finally {
    if (old === undefined) delete process.env.MAGPIE_https_proxy
    else process.env.MAGPIE_https_proxy = old
  }
})
