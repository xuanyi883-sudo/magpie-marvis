// uskey 本地签名 —— 与 MiraiHub PR #55 参考实现逐字节对照
import test from 'node:test'
import assert from 'node:assert/strict'
import { mintUskey } from '../scripts/uskey-local.mjs'

const FIX_Q = '0123456789abcdef012345673000deadbeef' // 合成夹具，不是真实设备
const BUS = [
  'marvisAgentTag=main&marvisConversationID=conv_' + 'a'.repeat(32),
  '&marvisResponseID=11111111-2222-3333-4444-555555555555',
  '&marvisScene=agent_chat&model=main-auto',
  '&nonce=66666666-7777-8888-9999-aaaaaaaaaaaa',
  '&originOpenID=' + '0'.repeat(32),
].join('')
// Python uskey_local.mint_uskey 用固定输入产出的参考值。
const KAT = 'CsDVDCERCDEhO0RXZqdHpao9xP2v/sCRYVHyH0fNbYXTKK39fwIAqE1m5h3WiAuz+AylN7lXBUwleeqgCYPg9CVAKx7amqD28u5ZT55OPIy8LrXxRZXf1gW8nJYXcT0/OCHsCRaYAn6Fut4V3ryziwg3EzaUpSsyGzcXRXxbjMmIKj9TBXlB/sYUGptveAyYJWNWzPqrVOg2psyr5gHSfAz6g9FJdABgjsmJw/FDh964IZljjYLlOMsY5rC9BfggJ3RrgoiHVX9zhmNGzCFVTsI/PfeRY9jn9BRweHFVI+JdEO/4ykRBYM3Na//HGfdAGF/hWUi1ytsTyvy/o1L5cMd4kBc+Bau9taKR9fwH3YoBGL+Gk7SUqGVFlOX4VVffxzT8G8wPWIuax90IkMLvGs/UK5Bi4mWGrEB4FsF1Ii+mAUyjd1L8RZyMZ9sZQNXiSe7GsCN9TnpxosOTdXLHiQVuTUp9Ni9QELCmWOcsSjS1u4wzqovMUi=='

const fixed = { qimei36: FIX_Q, busInfo: BUS,
  dev18: Buffer.from('00112233445566778899aabbccddeeff001122', 'hex').subarray(0, 18),
  nowMs: 1700000000000, rnd8: Buffer.alloc(8), head8: Buffer.alloc(8),
  blob: Buffer.concat([Buffer.from([0x17, 0, 0, 0, 0]), Buffer.alloc(10)]), anchorSec: 1700000000 }

test('uskey 与 Python 参考实现逐字节一致（KAT）', () => {
  const out = mintUskey(fixed)
  assert.equal(out.length, 504)
  assert.equal(out, KAT)
})

test('model 改一个字符就改变签名', () => {
  const a = mintUskey(fixed)
  const b = mintUskey({ ...fixed, busInfo: fixed.busInfo.replace('model=main-auto', 'model=main-autp') })
  assert.notEqual(a, b)
})

test('nonce 不复用时签名不同', () => {
  const a = mintUskey({ ...fixed, busInfo: fixed.busInfo.replace('nonce=66666666', 'nonce=66666667') })
  assert.notEqual(a, mintUskey(fixed))
})
