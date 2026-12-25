// tests/device-cooldown.test.mjs —— 设备级冷却按 qimei36 共享
//
// 2026-12-25 实测定位：上游按 qimei36 判 4100404，同一台机器的 5 个账号共用一枚指纹。
// 旧实现把 openid 传进 cooldownRemainingMs/recordRiskBlock 的 qimei36 参数，
// 于是冷却按 guid 各记各的：一个账号冷却到期就发一发，5 个账号轮流把同一枚指纹的封禁顶长。
// 修后按真指纹记一条冷却，任意账号命中后其余账号一次都不出网。

import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { deviceKey, createDeviceGate } from "../src/marvis/cooldown.mjs"

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const QIMEI = "0123456789abcdef012345673000deadbeef"

function authOf(i) {
  return {
    access: "fake",
    uid: `u${i}`,
    metadata: { openid: `o${i}`, guid: `g${i}`.padEnd(32, "0"), loginType: "2" },
  }
}

function requestFor() {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash-official", messages: [{ role: "user", content: "hi" }] }),
  }
}

function withCooldownFile(fn) {
  const dir = mkdtempSync(join(tmpdir(), "marvis-device-cool-"))
  const old = process.env.MARVIS_COOLDOWN_FILE
  const oldDisable = process.env.MARVIS_COOLDOWN_DISABLE
  process.env.MARVIS_COOLDOWN_FILE = join(dir, "cooldown.json")
  delete process.env.MARVIS_COOLDOWN_DISABLE
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      if (old === undefined) delete process.env.MARVIS_COOLDOWN_FILE
      else process.env.MARVIS_COOLDOWN_FILE = old
      if (oldDisable === undefined) delete process.env.MARVIS_COOLDOWN_DISABLE
      else process.env.MARVIS_COOLDOWN_DISABLE = oldDisable
      rmSync(dir, { recursive: true, force: true })
    })
}

test("deviceKey：有真 qimei36 时一律按设备指纹共用一个键", () => {
  assert.equal(deviceKey("g1", QIMEI), `qimei:${QIMEI}`)
  assert.equal(deviceKey("g2", QIMEI), `qimei:${QIMEI}`, "同一台机器的不同账号必须共享冷却键")
  assert.equal(deviceKey("g1", ""), "device:g1", "没指纹时才退回 guid")
})

test("5 个账号共用一枚指纹：命中一次 4100404 后其余账号零出网", async () => {
  await withCooldownFile(async () => {
    const calls = []
    const real = globalThis.fetch
    globalThis.fetch = async (...args) => {
      calls.push(args)
      return new Response(JSON.stringify({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    }
    try {
      for (let i = 0; i < 5; i++) {
        const l = await loaderHook({}, {})(async () => authOf(i))
        const res = await l.fetch(CHAT_URL, requestFor())
        assert.equal(res.status, 403)
        assert.equal((await res.json()).error.code, "risk_blocked")
        assert.equal(calls.length, 1, `账号 ${i} 在设备冷却期内不得再出网（实际 ${calls.length} 次）`)
      }
    } finally {
      globalThis.fetch = real
    }
  })
})

test("设备级闸门：并发 8 个模型不会同一瞬间一起出网", async () => {
  await withCooldownFile(async () => {
    const calls = []
    const real = globalThis.fetch
    globalThis.fetch = async (...args) => {
      calls.push(Date.now())
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
    }
    try {
      const l = await loaderHook({}, {})(async () => authOf(0))
      await Promise.all(
        ["deepseek-v4.1-flash-official", "deepseek-v4.1-flash-external", "hy4", "hy4-flash", "HY-Vision-2.0-instruct", "qwen3-vision"].map((model) =>
          l.fetch(CHAT_URL, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
          }),
        ),
      )
      assert.equal(calls.length, 6)
      const gaps = calls.slice(1).map((t, i) => t - calls[i])
      assert.ok(Math.min(...gaps) >= 900, `相邻两次出网至少隔约 1 秒，实际最小 ${Math.min(...gaps)}ms`)
    } finally {
      globalThis.fetch = real
    }
  })
})

test("createDeviceGate：任一任务抛错不卡住后续排队", async () => {
  const gate = createDeviceGate(0)
  const out = await Promise.all([
    gate(() => Promise.reject(new Error("boom"))).catch((e) => e.message),
    gate(() => Promise.resolve("ok")),
  ])
  assert.deepEqual(out, ["boom", "ok"])
})
