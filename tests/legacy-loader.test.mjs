// tests/legacy-loader.test.mjs —— /v1/chat/completions 默认走旧 HTTP Observation 模板入口
//
// 2027-01-01 起上游的 /v1/chat/completions 只放行 5 个官方 Observation 压缩器模板（system 精确匹配），
// 任何自定义 system / tools 都回 403 4100406。插件因此把 chat 请求改成：
//   · system = 官方 web_fetch 模板（observation-template.mjs）
//   · 原始 system / 工具定义 / 历史 / 工具结果全部折进 user 文本
//   · 响应里的 <tool_call> 文本还原成 OpenAI tool_calls（legacy-entry.mjs）
//   · 头部换成 observation 形状（scene=observation_compressor、空 AgentTag、6 键 MarvisExt、uskey v2）
// 全部离线：fetch 全 mock；deps.generate 注入新凭证，不碰 snowflake 也不碰真实上游。

import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { OBSERVATION_WEB_FETCH_SYSTEM } from "../src/marvis/observation-template.mjs"
import { LEGACY_ROLE_EXPLANATION } from "../src/marvis/legacy-entry.mjs"
import { resetRegen } from "../src/marvis/cooldown.mjs"

delete process.env.MARVIS_LEGACY_ENTRY

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const MESSAGES_URL = "https://yybadaccess.3g.qq.com/v1/messages"
const GUID = "e".repeat(32)
const GEN_Q = "f".repeat(36)
const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: { openid: "fedcba9876543210fedcba9876543210", guid: GUID, loginType: "1" },
})

const WEATHER_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "天气",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  },
]

function chatInit(extra = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "deepseek-v4.1-flash-official",
      stream: false,
      max_tokens: 128,
      temperature: 0.5,
      tools: WEATHER_TOOLS,
      messages: [
        { role: "system", content: "原始系统提示" },
        { role: "user", content: "你好" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"city":"北京"}' } }],
        },
        { role: "tool", tool_call_id: "c1", content: "晴 25 度" },
        { role: "user", content: "继续" },
      ],
      ...extra,
    }),
  }
}

const jsonRes = (b, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } })
const okJson = (content = "pong") =>
  jsonRes({
    id: "chatcmpl-test",
    object: "chat.completion",
    model: "deepseek-v4.1-flash-official",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  })
const riskRes = () => jsonRes({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }, 403)
const illegalRes = () => jsonRes({ code: 4100406, msg: "非法请求" }, 403)

function stubFetch(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(calls.length, input, init)
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}

const headerOf = (call, name) => new Headers(call.init.headers).get(name)
const extOf = (call) => JSON.parse(headerOf(call, "Ual-Access-MarvisExt"))

function withFiles(fn) {
  const dir = mkdtempSync(join(tmpdir(), "marvis-legacy-test-"))
  const saved = {
    q: process.env.MAGPIE_MARVIS_QIMEI_FILE,
    p: process.env.MAGPIE_MARVIS_QIMEI_POOL_FILE,
    q36: process.env.MARVIS_QIMEI36,
  }
  process.env.MAGPIE_MARVIS_QIMEI_FILE = join(dir, "qimei.json")
  process.env.MAGPIE_MARVIS_QIMEI_POOL_FILE = join(dir, "qimei.pool.json")
  delete process.env.MARVIS_QIMEI36
  resetRegen()
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      for (const [k, v] of [
        ["MAGPIE_MARVIS_QIMEI_FILE", saved.q],
        ["MAGPIE_MARVIS_QIMEI_POOL_FILE", saved.p],
        ["MARVIS_QIMEI36", saved.q36],
      ]) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(dir, { recursive: true, force: true })
    })
}

test("chat 请求默认走 Observation 模板通道：system=官方模板，工具/历史折进 user，头部是 observation 形状", async () => {
  const l = await loaderHook({}, {})(async () => AUTH)
  const s = stubFetch(() => okJson())
  try {
    const res = await l.fetch(CHAT_URL, chatInit())
    assert.equal(res.status, 200)
    assert.equal(s.calls.length, 1)

    const sent = JSON.parse(s.calls[0].init.body)
    assert.equal(sent.model, "deepseek-v4.1-flash-official", "槽位名原样保留")
    assert.equal(sent.stream, false)
    assert.equal(sent.max_tokens, 4096, "max_tokens 保底 4096")
    assert.equal("tools" in sent, false, "上游见到 tools 字段就 4100406，必须删掉")
    assert.equal(sent.messages.length, 2, "只剩 system + 一条折叠后的 user")
    assert.equal(sent.messages[0].role, "system")
    assert.equal(sent.messages[0].content, OBSERVATION_WEB_FETCH_SYSTEM, "system 必须是官方 web_fetch 模板原文")
    const folded = sent.messages[1].content
    assert.equal(sent.messages[1].role, "user")
    assert.match(folded, /【原始 system 提示】\n原始系统提示/)
    assert.match(folded, /【可用工具（OpenAI JSON Schema）】/)
    assert.match(folded, /"name":"get_weather"/)
    assert.match(folded, /【对话记录】/)
    assert.match(folded, /<tool_call>\{"name":"get_weather","arguments":\{"city":"北京"\}\}<\/tool_call>/, "历史 tool_calls 折回 <tool_call> 文本")
    assert.match(folded, /【工具结果 call_id=c1】\n晴 25 度/)
    assert.ok(folded.includes(LEGACY_ROLE_EXPLANATION), "末尾带身份重构的覆盖句")

    assert.equal(headerOf(s.calls[0], "Marvis-Scene"), "observation_compressor")
    assert.equal(headerOf(s.calls[0], "Marvis-AgentTag"), "", "官方 observation 请求的 AgentTag 是空串")
    assert.match(headerOf(s.calls[0], "Marvis-Conversation-ID"), /^conv_[0-9a-f]{32}$/)
    assert.match(headerOf(s.calls[0], "Marvis-Response-ID"), /^resp_[0-9a-f]{32}$/)
    assert.equal(headerOf(s.calls[0], "Ual-Access-Requestid"), headerOf(s.calls[0], "Marvis-Response-ID"))
    assert.equal(headerOf(s.calls[0], "Marvis-Protocol-Version"), "1000")
    assert.equal(headerOf(s.calls[0], "Ual-Access-Login-Appid"), "102033112")
    assert.equal(headerOf(s.calls[0], "Marvis-Nonce"), null, "observation 形状不带 Marvis-Nonce")

    const ext = extOf(s.calls[0])
    assert.deepEqual(Object.keys(ext), ["guid", "uskey", "nonce", "reqScene", "taskType", "clientVersion"])
    assert.equal(ext.guid, GUID)
    assert.equal(ext.reqScene, 1)
    assert.equal(ext.taskType, "user")
    assert.equal(ext.clientVersion, "1.60.3901+155")
    assert.equal(ext.uskey.length, 504, "uskey v2 504 字符")
    assert.ok(!ext.uskey.startsWith("MOCK_NATIVE_USKEY"), "走纯 JS uskey v2，不用原生 SDK")
  } finally {
    s.restore()
  }
})

test("流式响应里的 <tool_call> 文本还原成 OpenAI tool_calls（SSE）", async () => {
  const l = await loaderHook({}, {})(async () => AUTH)
  const sse = [
    'data: {"choices":[{"index":0,"delta":{"content":"我来查一下 "},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"<tool_call>{\\"name\\":\\"get_weather\\",\\"arguments\\":{\\"city\\":\\"北京\\"}}</tool_call>"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n',
    "data: [DONE]\n\n",
  ].join("")
  const s = stubFetch(
    () => new Response(sse, { status: 200, headers: { "content-type": "text/plain" } }),
  )
  try {
    const res = await l.fetch(CHAT_URL, chatInit({ stream: true }))
    assert.equal(res.status, 200)
    assert.match(res.headers.get("content-type") ?? "", /event-stream/, "SSE 的 content-type 归一")
    const text = await res.text()
    assert.match(text, /"tool_calls":\[\{"index":0,"id":"call_[0-9a-f]+","type":"function","function":\{"name":"get_weather","arguments":"\{\\"city\\":\\"北京\\"\}"\}\}\]/)
    assert.match(text, /"finish_reason":"tool_calls"/)
    assert.match(text, /\[DONE\]/)
  } finally {
    s.restore()
  }
})

test("非流式响应里的 <tool_call> 文本也会还原成 tool_calls", async () => {
  const l = await loaderHook({}, {})(async () => AUTH)
  const s = stubFetch(() =>
    okJson('<tool_call>{"name":"get_weather","arguments":{"city":"上海"}}</tool_call>'),
  )
  try {
    const res = await l.fetch(CHAT_URL, chatInit())
    assert.equal(res.status, 200)
    const out = await res.json()
    const msg = out.choices[0].message
    assert.equal(msg.tool_calls[0].function.name, "get_weather")
    assert.equal(JSON.parse(msg.tool_calls[0].function.arguments).city, "上海")
    assert.equal(out.choices[0].finish_reason, "tool_calls")
  } finally {
    s.restore()
  }
})

test("4100406（模板通道也被拒）→ 不重试，提示账号可能被上游标记", async () => {
  const l = await loaderHook({}, {})(async () => AUTH)
  const s = stubFetch(() => illegalRes())
  try {
    const res = await l.fetch(CHAT_URL, chatInit())
    assert.equal(res.status, 403)
    const out = await res.json()
    assert.equal(out.error.code, "content_filtered")
    assert.match(out.error.message, /4100406/)
    assert.match(out.error.message, /账号/, "要指路：换个账号（实测同请求健康账号 200 / 被标记账号 4100406）")
    assert.equal(s.calls.length, 1, "不再折叠 system 重试（会破坏官方模板）")
  } finally {
    s.restore()
  }
})

test("4100404 → 换凭证重试：两次都是模板请求体，第二次也是 observation 头部", async () => {
  await withFiles(async () => {
    const l = await loaderHook({}, {}, { generate: async () => GEN_Q })(async () => AUTH)
    const s = stubFetch((n) => (n === 1 ? riskRes() : okJson()))
    try {
      const res = await l.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 200)
      assert.equal(s.calls.length, 2)
      const b0 = JSON.parse(s.calls[0].init.body)
      const b1 = JSON.parse(s.calls[1].init.body)
      assert.deepEqual(b1, b0, "换凭证重试沿用同一份模板请求体")
      assert.equal(b1.messages[0].content, OBSERVATION_WEB_FETCH_SYSTEM)
      assert.equal(headerOf(s.calls[1], "Marvis-Scene"), "observation_compressor")
      assert.equal(headerOf(s.calls[1], "Marvis-AgentTag"), "")
      assert.notEqual(extOf(s.calls[0]).uskey, extOf(s.calls[1]).uskey, "新凭证对应新 uskey")
    } finally {
      s.restore()
    }
  })
})

test("/v1/messages 不走 Observation 入口（保持旧路径）", async () => {
  const l = await loaderHook({}, {})(async () => AUTH)
  const s = stubFetch(() => okJson())
  try {
    await l.fetch(MESSAGES_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-official", system: "顶层 system", messages: [{ role: "user", content: "hi" }] }),
    })
    const sent = JSON.parse(s.calls[0].init.body)
    assert.equal(sent.system, "顶层 system", "非 chat 协议不改")
    assert.notEqual(headerOf(s.calls[0], "Marvis-Scene"), "observation_compressor")
  } finally {
    s.restore()
  }
})
