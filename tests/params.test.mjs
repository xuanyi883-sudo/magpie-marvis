// tests/params.test.mjs —— OpenAI 参数形状归一
import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { normalizeParams } from "../src/marvis/params.mjs"

// 这组用例锁的是旧 HTTP 路径的行为；Observation 模板入口见 legacy-entry 相关测试
process.env.MARVIS_LEGACY_ENTRY = "0"

test("developer 角色归一成 system", () => {
  const body = { messages: [{ role: "developer", content: "hi" }, { role: "user", content: "yo" }] }
  const out = normalizeParams(body)
  assert.equal(out.messages[0].role, "system")
  assert.equal(body.messages[0].role, "developer", "不原地改调用方对象")
})

test("max_completion_tokens 与 reasoningEffort 归一", () => {
  const body = { max_completion_tokens: 100, reasoningEffort: "high" }
  const out = normalizeParams(body)
  assert.equal(out.max_tokens, 100)
  assert.equal(out.reasoning_effort, "high")
  assert.ok(!("max_completion_tokens" in out))
  assert.ok(!("reasoningEffort" in out))
})

test("已有 max_tokens 时不被 max_completion_tokens 覆盖", () => {
  const out = normalizeParams({ max_tokens: 50, max_completion_tokens: 100 })
  assert.equal(out.max_tokens, 50)
  assert.ok(!("max_completion_tokens" in out))
})

test("stream_options 会被删掉，且不改调用方原对象", () => {
  const body = { stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "hi" }] }
  const out = normalizeParams(body)
  assert.ok(!("stream_options" in out), "上游见到 stream_options 会回 403 4100404")
  assert.ok("stream_options" in body, "不原地改调用方对象")
})

test("无需改动时返回原引用", () => {
  const body = { stream: true, messages: [{ role: "user", content: "hi" }] }
  assert.equal(normalizeParams(body), body)
})

test("normalizeParams 改过的请求体会在首发请求里落盘", async () => {
  const { loaderHook } = await import("../src/hooks/loader.mjs")
  const real = globalThis.fetch
  let sent = ""
  globalThis.fetch = async (_url, init) => {
    sent = init.body
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const old = process.env.MARVIS_COOLDOWN_FILE
  process.env.MARVIS_COOLDOWN_FILE = "/tmp/marvis-params-test-cooldown.json"
  try {
    const l = await loaderHook({}, {})(async () => ({
      access: "fake",
      uid: "u1",
      metadata: { openid: "o1", guid: "g1".padEnd(32, "0"), loginType: "2" },
    }))
    await l.fetch("https://yybadaccess.3g.qq.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash-official",
        messages: [{ role: "developer", content: "hi" }],
        reasoningEffort: "high",
        stream_options: { include_usage: true },
      }),
    })
    const body = JSON.parse(sent)
    assert.equal(body.messages[0].role, "system")
    assert.equal(body.reasoning_effort, "high")
    assert.ok(!("reasoningEffort" in body))
    assert.ok(!("stream_options" in body), "stream_options 必须被删掉")
  } finally {
    globalThis.fetch = real
    if (old === undefined) delete process.env.MARVIS_COOLDOWN_FILE
    else process.env.MARVIS_COOLDOWN_FILE = old
  }
})
