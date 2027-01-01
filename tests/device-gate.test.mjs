// tests/device-gate.test.mjs —— 设备级发起点闸门（并发不打在同一毫秒）

import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"

import { loaderHook } from "../src/hooks/loader.mjs"
import { createDeviceGate } from "../src/marvis/cooldown.mjs"

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const QIMEI = "0123456789abcdef012345673000deadbeef"

function authOf(i) {
  return {
    access: "fake",
    uid: `u${i}`,
    metadata: { openid: `o${i}`, guid: `g${i}`.padEnd(32, "0"), loginType: "2" },
  }
}

test("设备级闸门：并发 8 个模型不会同一瞬间一起出网", async () => {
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

test("createDeviceGate：相邻发起点至少隔 minIntervalMs，释放后不阻塞", async () => {
  const gate = createDeviceGate(40)
  const stamps = []
  const first = await gate.acquire()
  stamps.push(Date.now())
  first()
  const second = await gate.acquire()
  stamps.push(Date.now())
  second()
  assert.ok(stamps[1] - stamps[0] >= 35, `相邻发起点间隔不足：${stamps[1] - stamps[0]}ms`)
})

test("本地暂停已移除：4100404 之后第二次请求仍会出网", async () => {
  let calls = 0
  const real = globalThis.fetch
  globalThis.fetch = async () => {
    calls += 1
    return new Response(JSON.stringify({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    })
  }
  try {
    // 这组只测「本地暂停已移除」：换凭证的生成函数桩成失败，避免多打一次 snowflake
    const l = await loaderHook({}, {}, { generate: async () => { throw new Error("offline") } })(async () => authOf(0))
    const req = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-official", messages: [{ role: "user", content: "hi" }] }),
    }
    const first = await l.fetch(CHAT_URL, req)
    assert.equal(first.status, 403)
    assert.equal((await first.json()).error.code, "risk_blocked")
    const second = await l.fetch(CHAT_URL, req)
    assert.equal(second.status, 403)
    assert.equal((await second.json()).error.code, "risk_blocked")
    assert.equal(calls, 2, "不再有本地暂停：第二次请求仍应出网")
    assert.ok(QIMEI)
  } finally {
    globalThis.fetch = real
  }
})
