// 钱包读取失败时的诊断现场必须真的落盘（ESM 里误用 require 会让 recordFailure 永远静默失败）
import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { usageHook } from "../src/hooks/usage.mjs"

test("钱包读取失败时把现场写到 ~/.cache/magpie/marvis-wallet-error.json", async () => {
  const home = mkdtempSync(join(tmpdir(), "marvis-usage-diag-"))
  const oldHome = process.env.HOME
  const realFetch = globalThis.fetch
  process.env.HOME = home
  globalThis.fetch = async () => { throw new Error("boom-diagnostic") }
  try {
    const out = await usageHook()(async () => ({
      access: "mv_test_offline_only",
      metadata: { openid: "o".repeat(32), guid: "g".repeat(32), loginType: "1" },
    }))
    assert.equal(out.windows.length, 0)
    assert.match(out.error, /读取令牌钱包失败/)
    const file = join(home, ".cache", "magpie", "marvis-wallet-error.json")
    assert.equal(existsSync(file), true, "失败现场应写入文件")
    assert.match(readFileSync(file, "utf8"), /boom-diagnostic/)
  } finally {
    globalThis.fetch = realFetch
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  }
})
