// tests/legacy-model-config.test.mjs —— 0.2.21 配置合并策略回归锁
//
// 背景：0.2.21 的 mergeModels 只保留能归一进 defaults（TABLE）的条目，
//   把所有 defaults 外的条目一律删除。但严格审核确认 app-auto / file-auto /
//   computer-auto / browser-auto 这些旧真实槽位**上游仍返回 200**，它们只是
//   不在对外展示目录里。无差别删除会误伤用户已有的可用槽位。
//
// 新规则（不可用 denylist + 其余保留）—— 不是「所有未知都无脑保留」：
//   · 只有 `isUnavailableModel`（context.mjs）明确判为不可用的条目被删除
//     （当前只有 `kimi-k2.5`）
//   · 候选值先 **trim** 再归一：手工配置里常见的 `"main-auto "` / `" kimi-k2.5"` 不能
//     因为首尾空白绕过归一或绕过 denylist；`isUnavailableModel` 对大小写不敏感
//   · 合并必须**幂等**：`mergeModels(defaults, mergeModels(defaults, user))` 与原结果一致
//     （否则第二次合并会把第一次留下的键再归一一次，用户看到模型漂移）
//   · 目录里没有、别名表里也没有的条目**原样保留**：键 / id / name 不改写成别的模型
//   · 旧槽位名（`main-auto` 等）现在**升级**：并进当前实测槽位的那条目录条目，
//     用户的字段（limit 等）保留，apiId 换成当前实测槽位名
//   · `staticModels()` / `providerModels()` 对外只有实测在跑的 8 个模型；
//     已离开目录的旧槽位名（`main-auto` 等）不得出现在 key / id / name
//   · 用户改过的字段优先，插件只补缺
//
// ⚠ 2026-12-23：对外目录换成实测在跑的 8 个模型。
//   `main-auto` 等旧槽位**不再进对外目录**，但用户的旧配置里那些条目照旧**被认出来**，
//   并进当前实测槽位的那条 —— 这就是升级路径（旧路由不回归，模型不漂移）。

import test from "node:test"
import assert from "node:assert/strict"

import {
  staticModels,
  providerModels,
  UNAVAILABLE_MODEL_IDS,
  isUnavailableModel,
  canonicalModelId,
} from "../src/context.mjs"
import { mergeModels } from "../src/hooks/config.mjs"

const defaults = staticModels()
const defaultKeys = Object.keys(defaults).sort()

/** 2026-12-23 实测后的对外目录：恰好这 9 个 */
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

/** 旧真实槽位：已离开展示目录，但上游仍认它们（现在会升级到当前实测槽位） */
const LEGACY_REAL_SLOTS = ["app-auto", "file-auto", "computer-auto", "browser-auto"]

/** 旧真实槽位各自升级到的当前实测目录条目 */
const LEGACY_SLOT_TARGET = {
  "app-auto": "deepseek-v4.1-flash-official",
  "file-auto": "deepseek-v4.1-flash-external",
  "computer-auto": "deepseek-v4.1-flash-external",
  "browser-auto": "deepseek-v4.1-flash-external",
}

/** 造一条旧真实槽位的配置（形状与 staticModels 的条目一致） */
function legacyModel(slot, context = 1_000_000) {
  return {
    id: slot,
    apiId: slot,
    name: slot,
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
    tool_call: true,
    reasoning: true,
    limit: { context, output: 32_000 },
  }
}

// ── 1. 旧真实槽位被认出来，并进当前实测槽位（对象形态）────────────────

test("对象形态：旧槽位 app-auto 并进当前实测槽位的目录条目", () => {
  const user = { ...defaults, "app-auto": legacyModel("app-auto", 640_000) }
  const merged = mergeModels(defaults, user)

  // 升级路径：旧键不再是独立的一条，而是并进当前实测在跑的那条
  assert.equal(merged["app-auto"], undefined, "旧槽位键不再单独留在目录里")
  const entry = merged[LEGACY_SLOT_TARGET["app-auto"]]
  assert.ok(entry, "旧槽位条目不许被丢")
  assert.equal(entry.id, LEGACY_SLOT_TARGET["app-auto"], "id 是当前实测显示名")
  assert.equal(entry.name, LEGACY_SLOT_TARGET["app-auto"], "name 是当前实测显示名")
  assert.equal(entry.apiId, "deepseek-v4.1-flash-official", "apiId 是上游真正认的槽位名")
  assert.equal(entry.limit.context, 640_000, "用户字段原样保留")
  // 绝不被并到**不相关**的模型上
  assert.equal(merged["deepseek-v4-flash-volcengine"].limit.context, 1_000_000, "不许被并到别的模型")
})

test("对象形态：四个旧真实槽位各自并入对应条目，默认 8 条一条不少", () => {
  const user = Object.fromEntries(LEGACY_REAL_SLOTS.map((s) => [s, legacyModel(s)]))
  const merged = mergeModels(defaults, user)

  for (const slot of LEGACY_REAL_SLOTS) {
    assert.equal(merged[slot], undefined, `${slot} 不再以旧键留在目录里`)
    const target = LEGACY_SLOT_TARGET[slot]
    assert.ok(merged[target], `${slot} 必须并进 ${target}`)
    assert.equal(merged[target].id, target)
    assert.equal(merged[target].name, target)
    assert.equal(merged[target].apiId, canonicalModelId(target))
  }
  for (const key of defaultKeys) {
    assert.ok(merged[key], `默认模型 ${key} 不能被旧槽位挤掉`)
  }
  assert.deepEqual(
    Object.keys(merged).sort(),
    [...defaultKeys].sort(),
    "可见键集合 = 默认表（旧槽位全部并入其中，不新增旧键）",
  )
})

// ── 2. 旧真实槽位被认出来，并进当前实测槽位（数组形态）────────────────

test("数组形态：末尾的旧槽位并进当前实测槽位，不被丢弃", () => {
  const user = [...Object.values(defaults), legacyModel("app-auto", 640_000)]
  const merged = mergeModels(defaults, user)

  assert.equal(merged["app-auto"], undefined, "数组形态的旧槽位也不留旧键")
  const entry = merged[LEGACY_SLOT_TARGET["app-auto"]]
  assert.ok(entry, "数组形态的旧槽位也必须被认出来")
  assert.equal(entry.id, LEGACY_SLOT_TARGET["app-auto"])
  assert.equal(entry.apiId, "deepseek-v4.1-flash-official")
  assert.equal(entry.limit.context, 640_000, "用户字段原样保留")
  assert.deepEqual(
    Object.keys(merged).sort(),
    [...defaultKeys].sort(),
  )
})

// ── 3. 不可用 denylist 仍然生效 ───────────────────────────────────

test("denylist：对象形态的 kimi-k2.5 仍被删除", () => {
  assert.deepEqual([...UNAVAILABLE_MODEL_IDS], ["kimi-k2.5"], "denylist 当前只有 kimi-k2.5")
  const user = { ...defaults, "kimi-k2.5": legacyModel("kimi-k2.5", 128_000) }
  const merged = mergeModels(defaults, user)

  assert.equal(merged["kimi-k2.5"], undefined, "不可用模型必须被删除")
  assert.deepEqual(Object.keys(merged).filter((k) => /kimi/i.test(k)), [], "不得残留任何 kimi 条目")
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
})

test("denylist：数组形态的 kimi-k2.5 仍被删除", () => {
  const user = [...Object.values(defaults), legacyModel("kimi-k2.5", 128_000)]
  const merged = mergeModels(defaults, user)

  assert.equal(merged["kimi-k2.5"], undefined)
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
})

test("denylist：不可用条目不得被改写成 app-auto 或其他模型", () => {
  const merged = mergeModels(defaults, { "kimi-k2.5": legacyModel("kimi-k2.5") })
  assert.equal(merged["app-auto"], undefined, "kimi 不能借 app-auto 的形状活下来")
  assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
})

test("denylist 与保留共存：混合输入下 kimi 走、app-auto 留", () => {
  const user = {
    ...defaults,
    "app-auto": legacyModel("app-auto"),
    "file-auto": legacyModel("file-auto"),
    "kimi-k2.5": legacyModel("kimi-k2.5"),
  }
  const merged = mergeModels(defaults, user)
  assert.equal(merged["kimi-k2.5"], undefined, "denylist 条目必须走")
  // 旧槽位被认出来，并进当前实测槽位的那条
  assert.equal(merged["app-auto"], undefined)
  assert.equal(merged["file-auto"], undefined)
  assert.ok(merged[LEGACY_SLOT_TARGET["app-auto"]], "app-auto 必须并进实测条目")
  assert.ok(merged[LEGACY_SLOT_TARGET["file-auto"]], "file-auto 必须并进实测条目")
  assert.deepEqual(
    Object.keys(merged).sort(),
    [...defaultKeys].sort(),
  )
})

// ── 4. 旧数字下标仍归一到真实显示名 ────────────────────────────────

/**
 * 旧版（0.2.x）落盘的形状：键是数组下标，条目带旧 apiId。
 *
 * ⚠ 必须带 `apiId` —— 旧存档里就有这一项，它是上游真正认的槽位名；
 *   少了它，下标键（纯数字）没有可用的名字，条目就保不住。
 *
 * ⚠ "4" / "5" / "6" 原本是三个付费槽位（claude-sonnet-4-6 / claude-opus-4-6 /
 *   gpt-5.4）。实测两个免费账号调它们一律回上游「无效模型id」，Marvis 没有付费
 *   套餐 ⇒ 它们从表里删掉了，也**不做任何归一**：条目保留在旧名字上，
 *   发给上游由上游给明确报错，而不是被悄悄改指到某个不相关的模型。
 */
const OLD_PERSISTED = [
  ["0", "main-auto"],
  ["1", "deepseek-v4-pro-external"],
  ["2", "hy3-preview-agent"],
  ["3", "hy3-preview-agent-real"],
  ["4", "claude-sonnet-4-6"],
  ["5", "claude-opus-4-6"],
  ["6", "gpt-5.4"],
  ["7", "hunyuan-turbos-vision"],
]

test("旧数字下标归一到真实显示名，apiId 保留槽位名", () => {
  const user = Object.fromEntries(
    OLD_PERSISTED.map(([index, slot]) => [
      index,
      { id: index, name: index, apiId: slot, limit: { context: 1_000_000, output: 32_000 } },
    ]),
  )
  const merged = mergeModels(defaults, user)

  assert.deepEqual(Object.keys(merged).filter((k) => /^\d+$/.test(k)), [], "输出不得残留纯数字键")

  // 旧下标归一成当前实测的显示名，apiId 保留上游槽位名
  assert.ok(merged["HY-Vision-2.0-instruct"], "旧下标必须归一成真实显示名")
  assert.equal(merged["HY-Vision-2.0-instruct"].id, "HY-Vision-2.0-instruct")
  assert.equal(merged["HY-Vision-2.0-instruct"].name, "HY-Vision-2.0-instruct")
  assert.equal(
    merged["HY-Vision-2.0-instruct"].apiId,
    "hunyuan-turbos-vision",
    "apiId 保留上游槽位名",
  )

  // "0" 走升级路径：并进当前实测在跑的那条，不再以旧键留在目录里
  assert.equal(merged["main-auto"], undefined, "升级后不再以旧键留在目录里")
  const official = merged["deepseek-v4.1-flash-official"]
  assert.ok(official, "旧下标 0 必须并进当前实测条目")
  assert.equal(official.id, "deepseek-v4.1-flash-official")
  assert.equal(official.apiId, "deepseek-v4.1-flash-official", "apiId 是当前实测槽位名")
  assert.equal(official.limit.context, 1_000_000, "用户字段原样保留")

  // 付费槽位（"4" / "5" / "6"）：条目保留在旧名字上，绝不被改指到别的模型
  for (const paid of ["claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.4"]) {
    assert.ok(merged[paid], `付费条目 ${paid} 不许被静默丢掉`)
    assert.equal(merged[paid].id, paid, `${paid} 不许被改名成别的模型`)
    assert.equal(merged[paid].apiId, paid, `${paid} 的 apiId 保留原样，交给上游判`)
  }

  // 对外目录的 8 条一条不少，且 key / id / name 三者一致
  for (const key of defaultKeys) {
    assert.ok(merged[key], `默认模型 ${key} 不能被旧配置挤掉`)
    assert.equal(merged[key].id, key, `${key} 的 id 必须是真实显示名`)
    assert.equal(merged[key].name, key, `${key} 的 name 必须是真实显示名`)
  }
})

test("旧槽位名 main-auto 被认出来，并入当前实测槽位的目录条目", () => {
  const merged = mergeModels(defaults, {
    "main-auto": { id: "main-auto", name: "main-auto", limit: { context: 2_000_000 } },
  })
  // 旧路由里写着槽位名的条目仍要能用：并进当前实测条目，条目不许被丢
  assert.equal(merged["main-auto"], undefined, "旧槽位名不再以旧键留在目录里")
  const entry = merged["deepseek-v4.1-flash-official"]
  assert.ok(entry, "旧槽位条目不许被删")
  assert.equal(entry.id, "deepseek-v4.1-flash-official", "id 是当前实测显示名")
  assert.equal(entry.name, "deepseek-v4.1-flash-official", "name 是当前实测显示名")
  assert.equal(entry.apiId, "deepseek-v4.1-flash-official", "apiId 是当前实测槽位名")
  assert.equal(entry.limit.context, 2_000_000, "用户改过的 context 必须保留")
  // 并进目录条目后，缺失的字段由默认值补上
  assert.equal(entry.limit.output, 32_000, "并进目录条目后缺字段要补默认值")
  // 但它不再是对外目录里的模型
  assert.equal(defaults["main-auto"], undefined, "main-auto 不再是对外目录里的模型")
  assert.equal(defaults["deepseek-v4-1-flash-261017"], undefined, "main-auto 的旧显示名也不再对外")
})

// ── 5. 对外目录不暴露旧内部槽位名 ──────────────────────────────────

test("对外目录里的条目不暴露旧内部槽位名（key / id / name 都是真实模型名）", () => {
  const merged = mergeModels(defaults, {})
  for (const [key, model] of Object.entries(merged)) {
    assert.equal(model.id, key, `id 必须等于真实显示名（${key}）`)
    assert.equal(model.name, key, `name 必须等于真实显示名（${key}）`)
    // ⚠ 只查「显示名与槽位名不同」的那批旧内部槽位：新实测的 5 个模型槽位名与显示名同名
    assert.notEqual(key, "main-auto", "键不能是内部槽位名")
    assert.notEqual(key, "hunyuan-turbos-vision", "键不能是内部槽位名")
    assert.notEqual(model.id, "main-auto", "id 不能是内部槽位名")
    assert.notEqual(model.name, "main-auto", "name 不能是内部槽位名")
  }
})

test("用户自己的旧槽位条目被认出来，并入对应的新目录条目", () => {
  // 挑两个升级到**不同**实测条目的旧名（app-auto → official、file-auto → external），
  //   这样两条用户条目不会落到同一个键上互相覆盖。
  const user = {
    ...defaults,
    "app-auto": legacyModel("app-auto"),
    "file-auto": legacyModel("file-auto"),
  }
  const merged = mergeModels(defaults, user)
  // 旧槽位名不再以旧键留在目录里
  assert.equal(merged["app-auto"], undefined, "旧槽位名不再以旧键留在目录里")
  assert.equal(merged["file-auto"], undefined, "旧槽位名不再以旧键留在目录里")
  // 但都被认出来，并进当前实测的目录条目 —— 条目没丢，也没被改成无关的模型
  assert.ok(merged[LEGACY_SLOT_TARGET["app-auto"]], "旧槽位条目不许被删")
  assert.equal(merged[LEGACY_SLOT_TARGET["app-auto"]].id, LEGACY_SLOT_TARGET["app-auto"])
  assert.equal(merged[LEGACY_SLOT_TARGET["app-auto"]].apiId, "deepseek-v4.1-flash-official")
  assert.ok(merged[LEGACY_SLOT_TARGET["file-auto"]], "旧槽位条目不许被删")
  assert.equal(merged[LEGACY_SLOT_TARGET["file-auto"]].id, LEGACY_SLOT_TARGET["file-auto"])
  assert.equal(merged[LEGACY_SLOT_TARGET["file-auto"]].apiId, "deepseek-v4.1-flash-external")
})

test("staticModels() / providerModels() 只列实测在跑的 8 个模型，且不暴露旧槽位名", () => {
  const statics = staticModels()
  const providers = providerModels()
  assert.deepEqual(
    Object.keys(statics).sort(),
    [...CATALOG].sort(),
    "对外静态目录只有实测在跑的 8 条",
  )
  assert.deepEqual(
    Object.keys(providers).sort(),
    [...CATALOG].sort(),
    "provider 模型目录同样只有 8 条",
  )

  for (const [key, model] of [...Object.entries(statics), ...Object.entries(providers)]) {
    assert.notEqual(key, "main-auto")
    assert.notEqual(key, "hunyuan-turbos-vision")
    assert.notEqual(model.id, "main-auto")
    assert.notEqual(model.name, "main-auto")
    assert.ok(LEGACY_REAL_SLOTS.includes(key) === false, "展示目录不包含旧真实槽位")
  }
  // apiId 是上游槽位名：HY-Vision、external、hy4.1-flash 的槽位名与显示名不同
  assert.equal(statics["HY-Vision-2.0-instruct"].apiId, "hunyuan-turbos-vision")
  assert.equal(providers["HY-Vision-2.0-instruct"].api.id, "hunyuan-turbos-vision")
  // 2026-12-24：external 与防降级槽位合并，用 pro-official 保住固定映射
  assert.equal(statics["deepseek-v4.1-flash-external"].apiId, "deepseek-v4.1-flash-external")
  assert.equal(providers["deepseek-v4.1-flash-external"].api.id, "deepseek-v4.1-flash-external")
  for (const name of [
    "deepseek-v4.1-flash-official",
    "deepseek-v4-flash-official",
    "deepseek-v4-flash-volcengine",
    "hy4",
  ]) {
    assert.equal(statics[name].apiId, name, `${name} 的 apiId 是它自己的上游槽位名`)
    assert.equal(providers[name].api.id, name, `${name} 的 api.id 是它自己的上游槽位名`)
  }
  // hy4.1-flash 是显示名，上游槽位名仍是 hy4-flash（2026-12-24 升级后不变）
  assert.equal(statics["hy4.1-flash"].apiId, "hy4-flash")
  assert.equal(providers["hy4.1-flash"].api.id, "hy4-flash")
})

// ── 6. 用户字段优先 ──────────────────────────────────────────────

test("用户字段优先：保留条目的用户值不被默认值覆盖", () => {
  const user = {
    "app-auto": {
      ...legacyModel("app-auto"),
      limit: { context: 640_000, output: 16_000 },
      reasoning: false,
    },
  }
  const merged = mergeModels(defaults, user)
  // 旧槽位并进当前实测条目后，用户改过的值仍在
  const entry = merged[LEGACY_SLOT_TARGET["app-auto"]]
  assert.ok(entry, "旧槽位条目不许被丢")
  assert.equal(entry.limit.context, 640_000)
  assert.equal(entry.limit.output, 16_000)
  assert.equal(entry.reasoning, false)
})

test("用户字段优先：默认条目的用户值保留，没改的字段被补缺", () => {
  const merged = mergeModels(defaults, {
    "deepseek-v4.1-flash-official": {
      id: "deepseek-v4.1-flash-official",
      name: "我的 V4.1 Flash",
      limit: { context: 2_000_000 },
    },
  })
  const model = merged["deepseek-v4.1-flash-official"]
  assert.equal(model.name, "我的 V4.1 Flash", "自定义 name 保留")
  assert.equal(model.id, "deepseek-v4.1-flash-official")
  assert.equal(model.limit.context, 2_000_000)
  assert.equal(typeof model.limit.output, "number", "用户没改的 output 不能被吃掉")
  assert.equal(model.apiId, "deepseek-v4.1-flash-official")
})

test("自定义显示名只去掉首尾空白，不退回模型 id", () => {
  // "hy3" 现在归一到当前实测的 hy4-flash；自定义显示名照旧保留（只 trim 空白）
  const merged = mergeModels(defaults, {
    hy3: { id: "hy3", name: "  我的模型  " },
  })
  assert.equal(merged["hy3"], undefined, "旧键不再留在目录里")
  const entry = merged["hy4.1-flash"]
  assert.ok(entry, "旧键必须并进当前实测条目")
  assert.equal(entry.name, "我的模型", "自定义显示名保留，只去掉首尾空白")
  assert.equal(entry.id, "hy4.1-flash", "id 是当前实测显示名")
  assert.equal(entry.apiId, "hy4-flash", "apiId 仍是上游槽位名")
})

// ── 7. 首尾空白：归一 + 不泄漏槽位名（F1）────────────────────────

/** 带首尾空白的候选写法：手工配置里最常见的形态 */
const PADDED_MAIN = ["main-auto ", " main-auto", "\tmain-auto\n", "main-auto\t"]

test("带首尾空白的 main-auto 归一到同一个实测条目（trim 后并入），但不再进对外目录", () => {
  for (const key of PADDED_MAIN) {
    const merged = mergeModels(defaults, {
      [key]: { id: key, name: key, limit: { context: 2_000_000 } },
    })
    assert.equal(merged[key], undefined, `键 ${JSON.stringify(key)} 不能保留空白形态`)
    assert.equal(merged["main-auto "], undefined)
    assert.equal(merged[" main-auto"], undefined)
    assert.equal(merged["\tmain-auto\n"], undefined)

    // trim 后归一到当前实测在跑的那条
    const model = merged["deepseek-v4.1-flash-official"]
    assert.ok(model, `${JSON.stringify(key)} 必须归一到同一个实测条目`)
    assert.equal(model.apiId, "deepseek-v4.1-flash-official", "apiId 是当前实测槽位名")
    assert.equal(model.limit.context, 2_000_000, "用户改过的 context 必须保留")
    // 并进目录条目后，缺失的字段由默认值补上
    assert.equal(model.limit.output, 32_000, "并进目录条目后缺字段要补默认值")

    // 但它不再是对外目录里的模型
    assert.equal(defaults["main-auto"], undefined, "main-auto 不再是对外目录里的模型")
    assert.equal(defaults["deepseek-v4-1-flash-261017"], undefined, "旧显示名也不再对外")
  }
})

test("二次合并幂等：带空白的主观配置不会在第二次合并里漂移", () => {
  // 两个旧名分别升级到**不同**的实测条目（main-auto → official、file-auto → external），
  //   这样第二次合并时它们不会互相抢同一个键。
  const user = {
    "main-auto ": { id: "main-auto", name: "main-auto", limit: { context: 2_000_000 } },
    "file-auto ": { id: "file-auto", name: "file-auto", limit: { context: 500_000 } },
    "kimi-k2.5 ": legacyModel("kimi-k2.5 "),
  }
  const once = mergeModels(defaults, user)

  assert.equal(once["main-auto "], undefined, "一次合并后就不能残留带空白的键")
  assert.equal(once["file-auto "], undefined, "一次合并后就不能残留带空白的键")
  assert.ok(once["deepseek-v4.1-flash-official"], "旧槽位条目一次合并后并进实测条目")
  assert.equal(once["deepseek-v4.1-flash-official"].apiId, "deepseek-v4.1-flash-official")
  assert.equal(once["deepseek-v4.1-flash-official"].limit.context, 2_000_000, "用户改过的值保留")
  assert.ok(once["deepseek-v4.1-flash-external"], "旧槽位条目一次合并后并进实测条目")
  assert.equal(once["deepseek-v4.1-flash-external"].apiId, "deepseek-v4.1-flash-external")
  assert.equal(once["deepseek-v4.1-flash-external"].limit.context, 500_000, "用户改过的值保留")
  assert.equal(once["kimi-k2.5"], undefined, "denylist 的空白变体一次合并就删掉")

  const twice = mergeModels(defaults, once)
  assert.deepEqual(twice, once, "第二次合并必须与第一次完全一致（不许键 / id / name 漂移）")

  const thrice = mergeModels(defaults, twice)
  assert.deepEqual(thrice, twice, "第三次合并同样稳定")
})

// ── 8. denylist 对空白 / 大小写不敏感（F2）──────────────────────

test("isUnavailableModel 对首尾空白 / 大小写不敏感，且不误伤旧槽位", () => {
  const variants = [
    "kimi-k2.5 ",
    " kimi-k2.5",
    "\tkimi-k2.5\n",
    "Kimi-K2.5",
    "KIMI-K2.5",
    "Kimi-K2.5 ",
  ]
  for (const model of variants) {
    assert.equal(isUnavailableModel(model), true, `${JSON.stringify(model)} 必须判为不可用`)
  }
  for (const model of ["", "app-auto", "file-auto", "main-auto", "deepseek-v4-1-flash-261017", "HY-Vision-2.0-instruct", "0", "7"]) {
    assert.equal(isUnavailableModel(model), false, `${JSON.stringify(model)} 不能被误判为不可用`)
  }
})

test("denylist 变体（对象形态）：空白 / 大小写 kimi 全部删除", () => {
  const variants = [
    "kimi-k2.5 ",
    " kimi-k2.5",
    "\tkimi-k2.5\n",
    "Kimi-K2.5",
    "KIMI-K2.5",
    "Kimi-K2.5 ",
  ]
  for (const key of variants) {
    const merged = mergeModels(defaults, { ...defaults, [key]: legacyModel(key) })
    assert.deepEqual(
      Object.keys(merged).filter((k) => /kimi/i.test(k)),
      [],
      `${JSON.stringify(key)} 必须被 denylist 拦下`,
    )
    assert.deepEqual(Object.keys(merged).sort(), defaultKeys, `${JSON.stringify(key)} 不应改变其余键`)
  }
})

test("denylist 变体（数组形态）：空白 / 大小写 kimi 全部删除", () => {
  for (const variant of ["kimi-k2.5 ", "Kimi-K2.5", "\tKIMI-K2.5\n"]) {
    const user = [...Object.values(defaults), legacyModel(variant)]
    const merged = mergeModels(defaults, user)
    assert.deepEqual(
      Object.keys(merged).filter((k) => /kimi/i.test(k)),
      [],
      `${JSON.stringify(variant)} 必须被 denylist 拦下`,
    )
    assert.deepEqual(Object.keys(merged).sort(), defaultKeys)
  }
})