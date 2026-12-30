// tests/cooldown-backoff.test.mjs —— 设备级 4100404 短冷却
//
// 2026-12-29→30 实测：命中 4100404 后停 20 小时 40 分钟，第一发仍是上游 4100404。
// 上游封禁以小时/天计，旧的 10→20→40→80→120 分钟本地退避挡不住，只会在每个
// 到期点再发一发、把退避轮次顶高。现在改为固定 2 分钟突发吸收，不升级、无轮次。

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs"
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

test("固定短冷却：首次与冷却到期后再次命中时长相同，不升级", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs, DEFAULT_COOLDOWN_MS } = await import("../src/marvis/cooldown.mjs")
    const guid = "a".repeat(32)
    const qimei = "0123456789abcdef012345673000deadbeef"

    let now = 1_700_000_000_000
    for (let i = 0; i < 4; i++) {
      const r = recordRiskBlock(guid, qimei, now)
      assert.equal(r.remainingMs, DEFAULT_COOLDOWN_MS, `第 ${i + 1} 次风控应固定冷却 ${DEFAULT_COOLDOWN_MS / MIN} 分钟`)
      assert.equal(Math.round(r.remainingMs / MIN), 2)
      now += r.remainingMs + 1000
      assert.equal(cooldownRemainingMs(guid, qimei, now), 0, "冷却结束后不应还有残留")
    }
  })
})

test("冷却期内的重复命中不延长冷却", async () => {
  await withStateFile(async () => {
    const { recordRiskBlock, cooldownRemainingMs } = await import("../src/marvis/cooldown.mjs")
    const guid = "c".repeat(32)
    const qimei = "0123456789abcdef012345673000deadbeef"
    const now = 1_700_000_000_000

    const first = recordRiskBlock(guid, qimei, now)
    assert.equal(Math.round(first.remainingMs / MIN), 2)
    // 冷却期内再撞一次（并发请求 / 重试）
    const second = recordRiskBlock(guid, qimei, now + 30_000)
    assert.equal(second.remainingMs, first.remainingMs - 30_000, "冷却期内重复命中不应把 until 往后推")
    assert.equal(
      Math.round(cooldownRemainingMs(guid, qimei, now + 30_000) / 1000),
      90,
      "剩余时间应随时间自然减少",
    )
  })
})

test("冷却状态写在 MARVIS_COOLDOWN_FILE 指定的文件里", async () => {
  await withStateFile(async (file) => {
    const { recordRiskBlock } = await import("../src/marvis/cooldown.mjs")
    recordRiskBlock("e".repeat(32), "z", Date.now())
    const raw = JSON.parse(readFileSync(file, "utf8"))
    assert.ok(Object.keys(raw).some((k) => k.startsWith("device:")), "状态应落在指定文件里")
  })
})

test("旧版长退避状态文件升级后不会继续锁住用户", async () => {
  await withStateFile(async (file) => {
    const { cooldownRemainingMs, DEFAULT_COOLDOWN_MS } = await import("../src/marvis/cooldown.mjs")
    const qimei = "0123456789abcdef012345673000deadbeef"
    const now = Date.now()
    // 旧版写下的 120 分钟冷却 + round=4
    writeFileSync(file, JSON.stringify({
      [`qimei:${qimei}`]: { until: now + 120 * MIN, round: 4 },
    }))
    // 旧长状态直接清除，不续锁
    assert.equal(cooldownRemainingMs("any-guid", qimei, now), 0)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {}, "旧状态应写回清除")

    // 再命中时从 2 分钟重新开始，且不会因旧 round 滚动续锁
    const { recordRiskBlock } = await import("../src/marvis/cooldown.mjs")
    assert.equal(recordRiskBlock("any-guid", qimei, now).remainingMs, DEFAULT_COOLDOWN_MS)
    const saved = JSON.parse(readFileSync(file, "utf8"))[`qimei:${qimei}`]
    assert.ok(!("round" in saved), "新状态不应带 round")
    assert.equal(saved.until, now + DEFAULT_COOLDOWN_MS)
  })
})
