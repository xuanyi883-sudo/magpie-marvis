// tests/model-catalog-support.test.mjs —— 配置合并的展示目录 / 归一化回归锁
//
// 背景：用户配置可能因手工配置或陈旧路由包含 `kimi-k2.5`；该槽位实测上游
// 返回 500，属于 `context.mjs` 的 `isUnavailableModel` 明确判死的**不可用名单**。
//
// 合并策略（0.2.22 起，**不可用 denylist + 其余保留**）：
//   · 删 = 只有 `isUnavailableModel` 判为不可用的条目（当前只有 `kimi-k2.5`）
//   · 留 = 其余默认表（TABLE）外条目原样保留 —— TABLE 是**对外展示目录**，
//     不是上游可用性全集；手工槽位上游仍可能可用，不能误删
//     （见 tests/legacy-model-config.test.mjs）
//   · 归一 = 能落进目录的（旧数字下标 / 旧槽位名 / 真实显示名）仍归一成真实显示名
//
// 硬要求（用户指定，不许妥协）：
//   1. **插件自己的对外目录**里，模型键 / id / name 必须是真实模型名，
//      绝不能出现内部槽位名（`main-auto` / `hunyuan-turbos-vision`）
//   2. 用户自己配置里的条目不许被删、不许被改名成**不相关**的模型
//      （归一进当前实测槽位是允许的 —— 那正是升级路径）
//   3. denylist 条目必须被清除，不得静默改成 main-auto 或其他模型
//   4. 旧数组 / 数字下标 / 槽位名 → 真实显示名的兼容不能回归
//
// ⚠ 2026-12-23：对外目录换成实测在跑的 8 个模型。`main-auto` 等旧槽位
//   **不再进对外目录**（仍可路由、仍能归一），所以要求 1 只管目录自己那部分。
//   旧槽位名现在**升级**到当前实测槽位：用户配置里写着 `main-auto` 的那条，
//   合并后并进 `deepseek-v4.1-flash-official`，不再以旧键留在目录里。

import test from "node:test"
import assert from "node:assert/strict"

import {
  staticModels,
  providerModels,
  canonicalModelId,
  displayModelId,
  expectedServedModel,
} from "../src/context.mjs"
import { mergeModels } from "../src/hooks/config.mjs"

const defaults = staticModels()
const defaultKeys = Object.keys(defaults).sort()

// ── 1. denylist 条目清除 ─────────────────────────────────────────

test("mergeModels 删除 denylist 中的不可用条目 kimi-k2.5（对象形态）", () => {
  const user = {
    ...defaults,
    "kimi-k2.5": {
      id: "kimi-k2.5",
      name: "kimi-k2.5",
      apiId: "kimi-k2.5",
      limit: { context: 128_000, output: 32_000 },
      tool_call: true,
      reasoning: true,
    },
  }
  const merged = mergeModels(defaults, user)
  assert.equal(merged["kimi-k2.5"], undefined, "失效模型 kimi-k2.5 必须被清除")
  assert.deepEqual(
    Object.keys(merged).filter((k) => /kimi/i.test(k)),
    [],
    "输出里不应残留任何 kimi 条目",
  )
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys, "输出键集合应等于默认表")
})

test("mergeModels 删除数组形态末尾多出来的 denylist 条目", () => {
  // 旧数组带多一条 kimi：denylist 命中，必须丢弃
  const user = [...Object.values(defaults), { id: "kimi-k2.5", name: "kimi-k2.5", apiId: "kimi-k2.5" }]
  const merged = mergeModels(defaults, user)
  assert.equal(merged["kimi-k2.5"], undefined, "数组末尾的 denylist 条目也必须被清除")
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
})

test("denylist 条目不会被静默改写成 main-auto 或其他真实模型", () => {
  const user = { "kimi-k2.5": { id: "kimi-k2.5", name: "kimi-k2.5" } }
  const merged = mergeModels(defaults, user)
  // 不能凭空多出一个指向 main-auto 的伪造条目
  assert.equal(Object.keys(merged).includes("kimi-k2.5"), false)
  assert.equal(Object.keys(merged).includes("main-auto"), false, "kimi 不得被换成 main-auto")
  assert.equal(
    Object.keys(merged).includes("deepseek-v4-1-flash-261017"),
    false,
    "kimi 不得被换成 main-auto 的旧显示名",
  )
  // 目录里那 6 条只能是默认自带的，不能被当成 kimi 的替身多出来
  assert.equal(merged["deepseek-v4.1-flash-official"].apiId, "deepseek-v4.1-flash-official")
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
})

test("denylist 之外的手工槽位保留：TABLE 是展示目录，不是可用性全集", () => {
  // 一个目录里没有、也不在任何别名表里的**手工槽位** —— 上游可能仍然认它，
  // 所以不许删、不许改名。
  const user = {
    "my-manual-slot": {
      id: "my-manual-slot",
      name: "my-manual-slot",
      apiId: "my-manual-slot",
      tool_call: true,
      reasoning: true,
      limit: { context: 1_000_000, output: 32_000 },
    },
  }
  const merged = mergeModels(defaults, user)
  assert.ok(merged["my-manual-slot"], "不在 denylist 里的手工槽位不能删")
  assert.equal(merged["my-manual-slot"].id, "my-manual-slot", "原条目不能被改名成默认模型")
  assert.equal(merged["my-manual-slot"].name, "my-manual-slot")
  assert.equal(merged["my-manual-slot"].apiId, "my-manual-slot")
  assert.equal(merged["my-manual-slot"].limit.context, 1_000_000)
  // 展示目录本身不因用户配置变大
  assert.deepEqual(Object.keys(defaults).sort(), defaultKeys)
})

// ── 2. 真实显示名 / 槽位归一保留 ──────────────────────────────────

test("真实显示名保留：默认合并后 key、id、name 三者一致且是真实模型名", () => {
  const merged = mergeModels(defaults, {})
  for (const [key, model] of Object.entries(merged)) {
    assert.equal(model.id, key, `id 必须等于真实显示名（${key}）`)
    assert.equal(model.name, key, `name 必须等于真实显示名（${key}）`)
    assert.notEqual(key, "main-auto", "键不能是内部槽位名 main-auto")
    assert.notEqual(model.id, "main-auto", "id 不能是内部槽位名 main-auto")
    assert.notEqual(model.name, "main-auto", "name 不能是内部槽位名 main-auto")
  }
  assert.equal(
    merged["HY-Vision-2.0-instruct"].apiId,
    "hunyuan-turbos-vision",
    "apiId 才允许是上游槽位名",
  )
})

test("旧槽位名 main-auto 被认出来，并入当前实测槽位的目录条目", () => {
  const user = {
    "main-auto": {
      id: "main-auto",
      name: "main-auto", // 即使是槽位名，也不能显示到别的模型上
      limit: { context: 2_000_000 },
    },
  }
  const merged = mergeModels(defaults, user)
  // 升级路径：旧键不再是独立的键，而是并进当前实测在跑的那条
  assert.equal(merged["main-auto"], undefined, "旧槽位名不再以旧键留在目录里")
  const entry = merged["deepseek-v4.1-flash-official"]
  assert.ok(entry, "旧槽位条目不许被丢")
  assert.equal(entry.id, "deepseek-v4.1-flash-official", "id 是当前实测槽位名")
  assert.equal(entry.name, "deepseek-v4.1-flash-official", "name 是当前实测槽位名")
  assert.equal(entry.apiId, "deepseek-v4.1-flash-official", "apiId 是上游真正认的槽位名")
  assert.equal(entry.limit.context, 2_000_000, "用户改过的 context 必须保留")
  // 并进目录条目后，缺失的字段由默认值补上（不再是「目录外没有默认值可补」）
  assert.equal(entry.limit.output, 32_000, "并入目录条目后缺字段要补默认值")
  // 但它不再是对外目录里的模型
  assert.equal(staticModels()["main-auto"], undefined, "main-auto 不再是对外目录里的模型")
  assert.equal(
    staticModels()["deepseek-v4-1-flash-261017"],
    undefined,
    "main-auto 的旧显示名也不再对外",
  )
})

test("用户自定义 name 保留，不会被改回默认显示名", () => {
  const user = {
    "deepseek-v4.1-flash-official": { id: "deepseek-v4.1-flash-official", name: "我的 V4.1 Flash" },
  }
  const merged = mergeModels(defaults, user)
  assert.equal(merged["deepseek-v4.1-flash-official"].name, "我的 V4.1 Flash")
  assert.equal(merged["deepseek-v4.1-flash-official"].id, "deepseek-v4.1-flash-official")
})

// ── 3. 对外目录可见面不含旧内部槽位名 ─────────────────────────────

test("staticModels() 可见 key/id/name 均不含旧内部槽位名；main-auto 已不在目录里", () => {
  const models = staticModels()
  for (const [key, model] of Object.entries(models)) {
    assert.notEqual(key, "main-auto")
    assert.notEqual(model.id, "main-auto")
    assert.notEqual(model.name, "main-auto")
    assert.notEqual(key, "hunyuan-turbos-vision", "显示名与槽位名不同的旧槽位也不许露出来")
    assert.notEqual(model.id, "hunyuan-turbos-vision")
    assert.notEqual(model.name, "hunyuan-turbos-vision")
    assert.equal(typeof model.apiId, "string", "apiId 是上游槽位名")
    assert.ok(model.apiId, "apiId 不能为空")
  }
  assert.equal(
    Object.keys(models).includes("main-auto"),
    false,
    "main-auto 已不在对外目录里（但仍可路由、仍能归一）",
  )
})

test("providerModels() 可见 key/id/name 均不含旧内部槽位名；main-auto 已不在目录里", () => {
  const models = providerModels()
  for (const [key, model] of Object.entries(models)) {
    assert.notEqual(key, "main-auto")
    assert.notEqual(model.id, "main-auto")
    assert.notEqual(model.name, "main-auto")
    assert.notEqual(key, "hunyuan-turbos-vision", "显示名与槽位名不同的旧槽位也不许露出来")
    assert.notEqual(model.id, "hunyuan-turbos-vision")
    assert.notEqual(model.name, "hunyuan-turbos-vision")
    assert.equal(model.id, model.name, "对外 id 与 name 都应是真实模型名")
    assert.equal(typeof model.api?.id, "string", "api.id 是上游槽位名")
    assert.ok(model.api?.id, "api.id 不能为空")
  }
  assert.equal(
    Object.keys(models).includes("main-auto"),
    false,
    "main-auto 已不在对外目录里（但仍可路由、仍能归一）",
  )
})

// ── 4. 旧数字映射不回归 ──────────────────────────────────────────

test("旧数字下标对象键归一成真实显示名（旧路由不回归）", () => {
  // 旧版把模型表持久化成 {"0":..,"1":..}，且 id 也是数字；条目带旧 apiId
  const oldPersisted = [
    ["0", "main-auto"],
    ["1", "deepseek-v4-pro-external"],
    ["2", "hy3-preview-agent"],
    ["3", "hy3-preview-agent-real"],
    ["4", "claude-sonnet-4-6"],
    ["5", "claude-opus-4-6"],
    ["6", "gpt-5.4"],
    ["7", "hunyuan-turbos-vision"],
  ]
  const user = Object.fromEntries(
    oldPersisted.map(([index, slot]) => [
      index,
      { id: index, name: index, apiId: slot, limit: { context: 1_000_000, output: 32_000 } },
    ]),
  )
  const merged = mergeModels(defaults, user)
  assert.deepEqual(
    Object.keys(merged).filter((k) => /^\d+$/.test(k)),
    [],
    "输出不应残留纯数字键",
  )
  // 旧下标归一成当前实测的显示名，apiId 保留上游槽位名
  assert.equal(merged["HY-Vision-2.0-instruct"].id, "HY-Vision-2.0-instruct")
  assert.equal(merged["HY-Vision-2.0-instruct"].name, "HY-Vision-2.0-instruct")
  assert.equal(merged["HY-Vision-2.0-instruct"].apiId, "hunyuan-turbos-vision")
  // "0" 走升级路径：并进当前实测在跑的那条，不再以旧键留在目录里
  assert.equal(merged["main-auto"], undefined, "旧下标升级后不再以旧键留在目录里")
  assert.equal(merged["deepseek-v4.1-flash-official"].apiId, "deepseek-v4.1-flash-official")
  assert.equal(merged["deepseek-v4.1-flash-official"].limit.context, 1_000_000, "用户字段原样保留")
  // 付费槽位（"4" / "5" / "6"）没有实测在跑的新模型可指 —— 条目保留在旧名字上，
  //   但绝不被改指到某个不相关的模型（上游会自己回「无效模型id」）
  for (const paid of ["claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.4"]) {
    assert.ok(merged[paid], `付费条目 ${paid} 不许被静默丢掉`)
    assert.equal(merged[paid].id, paid, `${paid} 不许被改名成别的模型`)
    assert.equal(merged[paid].apiId, paid, `${paid} 的 apiId 保留原样，交给上游判`)
  }
  // 目录里的 8 条一条不少，key / id / name 三者一致
  for (const key of defaultKeys) {
    assert.ok(merged[key], `默认模型 ${key} 不能被旧配置挤掉`)
    assert.equal(merged[key].id, key)
    assert.equal(merged[key].name, key)
  }
})

test("canonicalModelId / displayModelId 的数字与槽位映射不回归", () => {
  // 旧数字下标 → 当前实测槽位名
  assert.equal(canonicalModelId("0"), "deepseek-v4.1-flash-official")
  assert.equal(canonicalModelId("7"), "hunyuan-turbos-vision")
  assert.equal(canonicalModelId("deepseek-v4-1-flash-261017"), "deepseek-v4.1-flash-official")
  // displayModelId 只认**当前目录里**的槽位名 → 显示名
  assert.equal(displayModelId("hunyuan-turbos-vision"), "HY-Vision-2.0-instruct")
  assert.equal(displayModelId("deepseek-v4-pro-official"), "deepseek-v4.1-flash-external-antidowngrade")
  assert.equal(displayModelId("deepseek-v4.1-flash-official"), "deepseek-v4.1-flash-official")
  // 2026-12-23 实测：venus-vision-llm 槽位的显示名 qwen3-vision
  assert.equal(displayModelId("venus-vision-llm"), "qwen3-vision")
  assert.equal(canonicalModelId("qwen3-vision"), "venus-vision-llm")
})

// ── 推理挡位：metadata 必须声明，否则 DSH / Codex 的选择器会缺项 ──────────
//
// 2026-11-15：DSH 接入页给 DeepSeek 的挡位映射就是 low / high / max
// （对比 workbuddy 的 `reasoningEfforts: {off, low, high, max}`）。插件不声明
// `variants` 时，Magpie 只能落到客户端默认值 —— DSH 里 Marvis 的 4.1f 条目
// 直接没有这组挡位，Codex 目录则生成 low/medium/high/ultra（缺 max）。
// 直打上游实测：low / high / max 三挡都 200，且推理 token 随挡位递增。

test("实测在跑的 DeepSeek 条目声明 low/high/max 三挡（config 形状）", () => {
  for (const name of ["deepseek-v4.1-flash-official", "deepseek-v4.1-flash-external"]) {
    const model = defaults[name]
    assert.ok(model, `缺少模型：${name}`)
    assert.deepEqual(Object.keys(model.variants).sort(), ["high", "low", "max"])
    for (const effort of ["low", "high", "max"]) {
      assert.equal(model.variants[effort].reasoningEffort, effort, `${name} 的 ${effort} 要映射到自身`)
    }
  }
})

test("实测在跑的 DeepSeek 条目在 provider.models 里也带 variants（Codex 目录来源）", () => {
  const models = providerModels()
  for (const name of ["deepseek-v4.1-flash-official", "deepseek-v4.1-flash-external"]) {
    assert.deepEqual(Object.keys(models[name].variants).sort(), ["high", "low", "max"])
  }
})

test("非推理模型不凭空声明 variants", () => {
  assert.equal(defaults["HY-Vision-2.0-instruct"].variants, undefined)
  assert.equal(providerModels()["HY-Vision-2.0-instruct"].variants, undefined)
  assert.equal(defaults["qwen3-vision"].variants, undefined)
  assert.equal(providerModels()["qwen3-vision"].variants, undefined)
})

// ─────────────────────────────────────────────────────────────
// 自查探针的「应该服务哪个上游模型」（issue #43）
//
// 显示名里有**我们加的后缀**（`-antidowngrade`），上游回的 model 从来没有它。
// 探针若直接拿 DISPLAY_BY_SLOT 比，会把正常的号全判成「被降级」—— 这条锁住那个错误。
// ─────────────────────────────────────────────────────────────

test("expectedServedModel：剥掉我们加的显示后缀，未知槽位原样返回", () => {
  // 当前实测在跑的槽位 → 上游真正回的名字
  assert.equal(expectedServedModel("deepseek-v4.1-flash-official"), "deepseek-v4.1-flash-official")
  assert.equal(expectedServedModel("hunyuan-turbos-vision"), "HY-Vision-2.0-instruct")
  // 2026-12-23 实测：venus-vision-llm 的响应体 model 是内部号 server:279790（不是显示名 qwen3-vision）
  assert.equal(expectedServedModel("venus-vision-llm"), "server:279790")
  // 2026-12-23 实测：pro-official 服务的是 deepseek-v4.1-flash-external，
  // 显示名带我们加的后缀，剥掉才是上游回的名字
  assert.equal(expectedServedModel("deepseek-v4-pro-official"), "deepseek-v4.1-flash-external")
  // 旧槽位名已经不在当前目录里 —— expectedServedModel 只认当前槽位，
  //   拿不到就原样返回（不许拿旧名去猜上游模型）
  assert.equal(expectedServedModel("main-auto"), "main-auto")
  assert.equal(expectedServedModel("not-a-slot"), "not-a-slot")
})
