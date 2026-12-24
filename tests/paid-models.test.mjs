// 付费套餐模型 —— 2026-12-23 实测后的终态
//
// 实测（两个免费账号）：claude-sonnet-4-6 / claude-opus-4-6 / gpt-5.4 三个名字
// 一律回上游 4130001「无效模型id」—— 不是余额问题，是上游不认这个账号能调它们。
// Marvis 本身没有付费套餐，这三个名字来自老插件抄的上游注册表，抄的时候没验证权限。
//
// 新契约（与「藏起来」不同，是**彻底删掉**）：
//   · 三个名字不在 TABLE、不在 LEGACY_SLOTS、不在对外目录
//   · 所以 canonicalModelId 不认它们 —— 原样返回，发给上游由上游给明确报错，
//     而不是被我们悄悄改指到某个不相关的模型
//   · 旧存档里的数字下标 "4" / "5" / "6" 原本指向这三个付费槽位；
//     它们同样不做任何归一（identity），请求原样发给上游
//
// 目录之外还有实测在跑的 9 个模型：它们的数字下标是新表的位置 "8"…"16"。

import test from "node:test"
import assert from "node:assert/strict"
import { staticModels, providerModels, MODEL_ALIASES, canonicalModelId, PAID_SLOTS } from "../src/context.mjs"

// 2026-12-23 实测后的对外目录：只列实测在跑的 9 个模型
const CATALOG = [
  "HY-Vision-2.0-instruct",
  "deepseek-v4.1-flash-official",
  "deepseek-v4.1-flash-external",
  "deepseek-v4-flash-official",
  "deepseek-v4-flash-volcengine",
  "hy4",
  "hy4.1-flash",
  "qwen3-vision",
]

test("付费模型不出现在对外目录", () => {
  const statics = staticModels()
  const providers = providerModels()
  for (const slot of PAID_SLOTS) {
    // 槽位本身不是显示名；用显示名 key 判断
    assert.equal(statics[slot] ?? statics[`${slot}`], undefined)
    assert.equal(providers[slot] ?? providers[`${slot}`], undefined)
  }
  // ⚠ 付费模型的**显示名**也不许出现（gpt-5.4 的显示名是 gpt-5.4-2026-03-05，
  //   只查槽位名会漏掉「换个名字照样列出来」这种漏网）
  for (const name of ["claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.4-2026-03-05"]) {
    assert.equal(statics[name], undefined, `付费模型 ${name} 不许出现在对外目录`)
    assert.equal(providers[name], undefined, `付费模型 ${name} 不许出现在对外目录`)
  }
  // 对外目录恰好是实测在跑的这 9 个
  assert.deepEqual(Object.keys(statics).sort(), [...CATALOG].sort())
  assert.deepEqual(Object.keys(providers).sort(), [...CATALOG].sort())
})

test("付费模型连别名表里都没有：原样发给上游，不被改指到别的模型", () => {
  for (const name of PAID_SLOTS) {
    // 不做归一 = 名字原样送到上游，上游回明确的「无效模型id」
    assert.equal(canonicalModelId(name), name, `${name} 不许被归一到别的模型`)
    assert.equal(MODEL_ALIASES[name], undefined, `${name} 不许留在别名表里`)
    assert.equal(
      Object.values(MODEL_ALIASES).includes(name),
      false,
      `${name} 不许作为别名表的目标出现（否则等于偷偷换了个模型）`,
    )
  }
})

test("旧下标 4 / 5 / 6 是 identity：原样发给上游，不归一成任何模型", () => {
  // 这三个下标原本就是那三个付费槽位。付费槽位不存在了 ⇒ 没有可指的新模型，
  //   硬指一个就是骗用户（用户以为在用 A，实际在跑 B）。
  //   所以保持 identity，让上游自己回「无效模型id」。
  for (const index of ["4", "5", "6"]) {
    assert.equal(canonicalModelId(index), index, `下标 ${index} 不许被归一`)
    assert.equal(MODEL_ALIASES[index], undefined, `下标 ${index} 不许留在别名表里`)
  }
  // 顺带锁住：旧下标 0..3 / 7 仍在别名表里（它们有实测在跑的新模型可指）
  for (const index of ["0", "1", "2", "3", "7"]) {
    assert.notEqual(MODEL_ALIASES[index], undefined, `下标 ${index} 仍要有归一目标`)
  }
})

test("数字别名：新下标 8..15 是 8 个新槽位，旧下标 0..3 / 7 保留旧含义", () => {
  // 新表 8 条 → 下标 "8"…"15"
  assert.equal(canonicalModelId("8"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("9"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("10"), "deepseek-v4-flash-official")
  assert.equal(canonicalModelId("11"), "deepseek-v4-flash-volcengine")
  assert.equal(canonicalModelId("14"), "hunyuan-turbos-vision")
  assert.equal(canonicalModelId("15"), "venus-vision-llm")
  // 旧存档里的下标是**冻结**的旧位置含义，不跟新表顺序走
  assert.equal(canonicalModelId("0"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("1"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("2"), "deepseek-v4-flash-volcengine")
  assert.equal(canonicalModelId("3"), "hy4-flash")
  assert.equal(canonicalModelId("7"), "hunyuan-turbos-vision")
  // 别名表的数字键就这些
  const numericKeys = Object.keys(MODEL_ALIASES)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
  assert.deepEqual(numericKeys, ["0", "1", "2", "3", "7", "8", "9", "10", "11", "12", "13", "14", "15"])
})
