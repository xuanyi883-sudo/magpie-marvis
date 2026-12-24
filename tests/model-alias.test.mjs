// tests/model-alias.test.mjs —— 旧数字模型 ID 的兼容映射
//
// 0.2.x 的 config.models 是数组，magpie 持久化成下标 "0"…"7"；
// 旧路由组仍引用 marvis/0，请求体就是 model:"0"，上游 400 无效模型 id。
// loader 必须把它归一成真正的槽位名。
//
// ⚠ 表在 2026-12-23 换成实测在跑的 9 条（TABLE 重排成 9 条），
//   所以数字别名分成两段：
//   · "8"…"16" = 新表的位置（下标 = TABLE 位置 + 8）
//   · "0"…"3" 与 "7" = **冻结**的旧位置含义（不跟新表顺序走）：
//     "0" → deepseek-v4.1-flash-official、"1" → deepseek-v4-pro-official、
//     "2" → deepseek-v4-flash-volcengine、"3" → hy4-flash、
//     "7" → hunyuan-turbos-vision
//   · "4" / "5" / "6" 原本是三个付费槽位（claude-sonnet-4-6 / claude-opus-4-6 / gpt-5.4），
//     实测上游一律回「无效模型id」，Marvis 没有付费套餐 ⇒ 它们从表里删掉了，
//     也**不做任何归一**（identity）：原样发给上游，由上游给明确报错。

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { MODEL_ALIASES, canonicalModelId, displayModelId, DISPLAY_BY_SLOT } from "../src/context.mjs"

test("数字 ID 按新表顺序映射到槽位名（下标 8..16）", () => {
  assert.equal(canonicalModelId("8"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("9"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("11"), "deepseek-v4-pro-official")
  assert.equal(canonicalModelId("15"), "hunyuan-turbos-vision")
  assert.equal(canonicalModelId("16"), "venus-vision-llm")
  // 真实模型名也要归一成上游槽位
  assert.equal(canonicalModelId("deepseek-v4-1-flash-261017"), "deepseek-v4.1-flash-official")
  // 别名表的数字键 = 新表下标 8..16 + 冻结的旧下标 0..3 / 7
  const numericKeys = Object.keys(MODEL_ALIASES)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
  assert.deepEqual(numericKeys, ["0", "1", "2", "3", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"])
})

test("旧数字下标保持冻结的旧含义，指向当前实测槽位", () => {
  // 旧存档里的 "0"…"3" / "7" 是老位置，不是新表的位置
  assert.equal(canonicalModelId("0"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("1"), "deepseek-v4-pro-official")
  assert.equal(canonicalModelId("2"), "deepseek-v4-flash-volcengine")
  assert.equal(canonicalModelId("3"), "hy4-flash")
  assert.equal(canonicalModelId("7"), "hunyuan-turbos-vision")
})

test("旧付费下标 4 / 5 / 6 原样返回（不归一成任何模型）", () => {
  // 实测这三个模型上游一律回「无效模型id」⇒ 删表 + 不归一，
  //   让上游给明确报错，而不是被悄悄改指到某个不相关的模型
  for (const index of ["4", "5", "6"]) {
    assert.equal(canonicalModelId(index), index, `下标 ${index} 必须是 identity`)
  }
})

test("真实槽位名 / 未知 ID 原样返回", () => {
  // 已经是当前实测槽位名的，原样返回
  for (const slot of Object.keys(DISPLAY_BY_SLOT)) {
    assert.equal(canonicalModelId(slot), slot, `槽位 ${slot} 应当原样返回`)
  }
  assert.equal(canonicalModelId("not-a-model"), "not-a-model")
  assert.equal(canonicalModelId(undefined), "")
})

test("旧槽位名升级到当前实测槽位（不再原样返回）", () => {
  // 旧路由写着的名字仍然发得出去，但**不再停在旧槽位** ——
  //   升级到当前实测在跑的那个模型。
  assert.equal(canonicalModelId("main-auto"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("app-auto"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("file-auto"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("computer-auto"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("browser-auto"), "deepseek-v4.1-flash-external")
  assert.equal(canonicalModelId("hy3"), "hy4-flash")
  assert.equal(canonicalModelId("hy3-preview-agent"), "deepseek-v4-flash-volcengine")
  assert.equal(canonicalModelId("hy3-preview-agent-real"), "hy4-flash")
  // 2026-12-24：显示名改成 hy4.1-flash 后，老路由里的 hy4-flash 仍归一到同一个上游槽位
  assert.equal(canonicalModelId("hy4-flash"), "hy4-flash")
  assert.equal(canonicalModelId("hy4.1-flash"), "hy4-flash")
  assert.equal(displayModelId("hy4-flash"), "hy4.1-flash")
})

test("loader 确实调用了归一函数（改回不调用会 400）", () => {
  const source = readFileSync(new URL("../src/hooks/loader.mjs", import.meta.url), "utf8")
  assert.match(source, /canonicalModelId/)
  assert.match(source, /json\.model = canonical/)
})

test("旧显示名 deepseek-v4-pro-202606 仍能归一（改名不打断已有路由）", () => {
  // 0.2.22 及以前该槽位的展示名就是它；用户路由组里可能还写着这个名字。
  // 现在它指向当前实测在跑的防降级那条（deepseek-v4-pro-official）。
  assert.equal(canonicalModelId("deepseek-v4-pro-202606"), "deepseek-v4-pro-official")
})

test("两条 4.1f 条目并存，但归一到不同槽位", () => {
  // 官方那条：deepseek-v4.1-flash-official；防降级那条：deepseek-v4-pro-official
  assert.equal(canonicalModelId("deepseek-v4-1-flash-261017"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("deepseek-v4-1-flash-261017-antidowngrade"), "deepseek-v4-pro-official")
  assert.notEqual(
    canonicalModelId("deepseek-v4-1-flash-261017"),
    canonicalModelId("deepseek-v4-1-flash-261017-antidowngrade"),
    "两条条目不能塌成同一个槽位（塌了就不是替代路由了）",
  )
  // 防降级那条的显示名带我们加的后缀，槽位名是 deepseek-v4-pro-official
  assert.equal(displayModelId("deepseek-v4-pro-official"), "deepseek-v4.1-flash-external-antidowngrade")
})

test("0.2.23/0.2.24 的中文后缀显示名仍能归一（改名不打断已有路由）", () => {
  assert.equal(canonicalModelId("deepseek-v4-1-flash-261017 (防降级)"), "deepseek-v4-pro-official")
})

test("模型显示名必须是纯 ASCII —— 非 ASCII 会让部分客户端（Copilot）在回复阶段卡死", () => {
  // issue #15：显示名带全角括号与空格时，VS Code Copilot 选它会一直停在回复中，DSH 下正常。
  for (const [slot, name] of Object.entries(DISPLAY_BY_SLOT)) {
    assert.match(name, /^[\x20-\x7e]+$/, `槽位 ${slot} 的显示名含非 ASCII 字符：${name}`)
  }
})
