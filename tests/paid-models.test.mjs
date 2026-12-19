// 免费账号看不到付费套餐模型，但内部路由表与数字别名保持完整
import test from 'node:test'
import assert from 'node:assert/strict'
import { staticModels, providerModels, MODEL_ALIASES, canonicalModelId, PAID_SLOTS } from '../src/context.mjs'

test('付费模型不出现在对外目录', () => {
  const statics = staticModels()
  const providers = providerModels()
  for (const slot of PAID_SLOTS) {
    // 槽位本身不是显示名；用显示名 key 判断
    assert.equal(statics[slot] ?? statics[`${slot}`], undefined)
    assert.equal(providers[slot] ?? providers[`${slot}`], undefined)
  }
  assert.equal(Object.keys(statics).length, 5)
  assert.equal(Object.keys(providers).length, 5)
  assert.ok(statics['deepseek-v4-1-flash-261017'])
  assert.ok(statics['HY-Vision-2.0-instruct'])
})

test('数字别名仍基于完整表，老路由不断', () => {
  assert.equal(Object.keys(MODEL_ALIASES).length, 8)
  assert.equal(canonicalModelId('7'), 'hunyuan-turbos-vision')
})
