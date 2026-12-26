// tests/cooldown-backoff.test.mjs —— 设备级 4100404 冷却的退避序列
//
// 2026-12-23 实测发现的错：第一次风控给了 **20 分钟**，而 README 写的是「首次 10 分钟」。
//   根因：round 从 0 开始，代码按 `round + 1` 取时长 → 第一次就取到 BACKOFF[1]（20 分钟），
//   BACKOFF[0]（10 分钟）永远用不上。
//
// 期望序列（每轮都在冷却结束后再触发下一次）：
//   10 → 20 → 40 → 80 → 120 → 120 → …
//
// 另两条不变的行为：
//   · 冷却期内的重复命中**不延长**冷却（并发请求撞上同一次风控，不该把冷却越拖越长）
//   · 不同设备（guid 不同）各记各的

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const MIN = 60_000

/** 每个测试用独立的状态文件，别碰真机上的冷却状态 */
function withStateFile(fn) {
  const dir = mkdtempSync(join(tmpdir(), "marvis-cooldown-test-"))
  const file = join(dir, "cooldown.json")
  const old = process.env.MARVIS_COOLDOWN_FILE
  process.env.MARVIS_COOLDOWN_FILE = file
  delete process.env.MARVIS_COOLDOWN_DISABLE
  return Promise.resolve()
    .then(() => fn(file))
    .finally(() => {
      if (old === undefined) delete process.env.MARVIS_COOLDOWN_FILE
      else process.env.MARVIS_COOLDOWN_FILE = old
      rmSync(dir, { recursive: true, force: true })
    })
}

test("退避序列是 10 → 20 → 40 → 80 → 120 → 120 分钟", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const guid = "a".repeat(32)
    const openid = "b".repeat(32)

    const expected = [10, 20, 40, 80, 120, 120]
    let now = 1_700_000_000_000
    for (const [i, minutes] of expected.entries()) {
      const r = recordRiskBlock(guid, openid, now)
      assert.equal(
        Math.round(r.remainingMs / MIN),
        minutes,
        `第 ${i + 1} 次风控应冷却 ${minutes} 分钟，实际 ${Math.round(r.remainingMs / MIN)}`,
      )
      // 下一轮：等到冷却结束之后再触发
      now += r.remainingMs + 1_000
      // 冷却结束后不该还有残留
      assert.equal(cooldownRemainingMs(guid, openid, now), 0, "冷却结束后不应还有残留")
    }
  })
})

test("冷却期内的重复命中不延长冷却", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const guid = "c".repeat(32)
    const openid = "d".repeat(32)
    const now = 1_700_000_000_000

    const first = recordRiskBlock(guid, openid, now)
    assert.equal(Math.round(first.remainingMs / MIN), 10)
    // 冷却期内再撞一次（并发请求 / 重试）
    const second = recordRiskBlock(guid, openid, now + 60_000)
    assert.equal(second.remainingMs, first.remainingMs - 60_000, "冷却期内重复命中不应把 until 往后推")
    assert.equal(
      Math.round(cooldownRemainingMs(guid, openid, now + 60_000) / MIN),
      9,
      "剩余时间应随时间自然减少",
    )
  })
})

test("不同设备各记各的冷却", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const now = 1_700_000_000_000
    const r1 = recordRiskBlock("1".repeat(32), "x", now)
    const r2 = recordRiskBlock("2".repeat(32), "y", now)
    assert.ok(r1.remainingMs > 0 && r2.remainingMs > 0)
    assert.equal(cooldownRemainingMs("1".repeat(32), "x", now), r1.remainingMs)
    assert.equal(cooldownRemainingMs("2".repeat(32), "y", now), r2.remainingMs)
    // 没有 guid 时退回按 qimei36 记
    const r3 = recordRiskBlock("", "0123456789abcdef0123456789abcdef", now)
    assert.ok(r3.remainingMs > 0)
    assert.equal(
      cooldownRemainingMs("", "0123456789abcdef0123456789abcdef", now),
      r3.remainingMs,
    )
  })
})

test("冷却状态写在 MARVIS_COOLDOWN_FILE 指定的文件里", async () => {
  await withStateFile(async (file) => {
    const { recordRiskBlock } = await import("../src/marvis/cooldown.mjs")
    recordRiskBlock("e".repeat(32), "z", Date.now())
    const raw = JSON.parse((await import("node:fs")).readFileSync(file, "utf8"))
    assert.ok(Object.keys(raw).some((k) => k.startsWith("device:")), "状态应落在指定文件里")
  })
})

test("冷却到期后 2 小时内再撞风控，退避继续升级而非从 10 分钟重来", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const guid = "f".repeat(32)
    const qimei = "0123456789abcdef012345673000deadbeef"
    let now = 1_700_000_000_000
    for (const minutes of [10, 20, 40]) {
      const r = recordRiskBlock(guid, qimei, now)
      assert.equal(Math.round(r.remainingMs / MIN), minutes, `应冷却 ${minutes} 分钟`)
      now += r.remainingMs + 1000 // 冷却结束只隔 1 秒又撞上
      assert.equal(cooldownRemainingMs(guid, qimei, now), 0, "此时不在冷却中")
    }
  })
})

test("超过 2 小时保留窗口后，退避轮次归零回到 10 分钟", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const guid = "e".repeat(32)
    const qimei = "0123456789abcdef012345673000deadbeef"
    let now = 1_700_000_000_000
    assert.equal(Math.round(recordRiskBlock(guid, qimei, now).remainingMs / MIN), 10)
    now += 10 * MIN + 1000
    assert.equal(Math.round(recordRiskBlock(guid, qimei, now).remainingMs / MIN), 20)
    now += 20 * MIN + 1000
    // 再等 3 小时，超过 until + 2 小时保留窗口
    now += 3 * 60 * MIN
    assert.equal(cooldownRemainingMs(guid, qimei, now), 0)
    assert.equal(Math.round(recordRiskBlock(guid, qimei, now).remainingMs / MIN), 10)
  })
})
