// tests/incident-4100404.test.mjs —— 2026-12-31 4100404 排查的回归锁
//
// 锁三件事（旧代码必挂）：
//   1. mac 上请求画像不能自相矛盾：MarvisExt.clientPlatform 必须与 X-Stainless-OS 一致，
//      osVersion 来自真实系统（Darwin-…），X-Stainless-Arch 与真实芯片一致，不再报 Windows。
//   2. 带结尾斜杠的补全地址（…/chat/completions/、/messages/、/responses/ 以及带 query 的写法）
//      也必须进签名 / 冷却守卫，不能从放行分支裸出网。
//   3. 离线测试真的拦住原生 Beacon 库：MARVIS_NATIVE_FINGERPRINT=0 必须对所有入口生效，
//      模块加载层拦截自证有效，整个用例零真实网络。
//
// ⚠ 隔离不靠环境变量开关单独兜底：offline-home 先装 offline-guard 的加载拦截，
//   再导入被测模块；每个用例都断言原生加载尝试为 0。

import "./offline-home.mjs"
import { nativeGuard, nativeMockCalls } from "./offline-guard.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { release as osRelease, tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { llmHeadersSigned, protocolConfig } from "../src/marvis/protocol.mjs"
import { NATIVE_DIR, USKEY_BUS_ID, nativeUskey } from "../src/marvis/fingerprint.mjs"

for (const name of [
  "MARVIS_QIMEI_APPKEY", "MARVIS_CLIENT_VERSION", "MARVIS_PLATFORM_VERSION",
  "MARVIS_OS_VERSION", "MARVIS_LOGIN_APPID", "MARVIS_GATEWAY_VERSION",
]) {
  delete process.env[name]
}

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const QIMEI = "0123456789abcdef012345673000deadbeef"
const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: {
    openid: "fedcba9876543210fedcba9876543210",
    guid: "0".repeat(32),
    loginType: "1",
  },
})

function bodyOf(model = "deepseek-v4.1-flash-official") {
  return JSON.stringify({ model, messages: [{ role: "user", content: "ping" }] })
}

/** 所有被桩接住的出网都必须指向模拟上游；真实网络请求数为 0 */
function assertOnlyMockUpstream(calls) {
  assert.ok(calls.length > 0, "应当有被桩接住的模拟请求")
  for (const call of calls) {
    assert.equal(new URL(call.url).host, "yybadaccess.3g.qq.com", `不得有其它真实网络请求：${call.url}`)
  }
}

test.after(() => {
  assert.equal(nativeGuard.attempts.length, 0, "整个测试文件不得有原生库加载尝试")
})

/** 替换 globalThis.fetch：只返回模拟响应，绝不委托给真实 fetch；记录每次出网 */
function stubFetch(handler = () => new Response(JSON.stringify({ ok: true }), {
  status: 200,
  headers: { "content-type": "application/json" },
})) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init: init ?? {} })
    return handler(input, init ?? {})
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}

test("隔离自证：原生 Beacon 加载会被模块加载层拦截", () => {
  const before = nativeGuard.attempts.length
  const req = createRequire(import.meta.url)
  globalThis.__MARVIS_OFFLINE_SELFTEST__ = true
  try {
    assert.throws(
      () => req(join(NATIVE_DIR, "beacon_napi.node")),
      /offline guard: blocked/,
      "模块加载拦截必须真的拦住原生 .node",
    )
  } finally {
    delete globalThis.__MARVIS_OFFLINE_SELFTEST__
  }
  assert.equal(nativeGuard.attempts.length, before + 1, "拦截必须留下一次记录")
  nativeGuard.attempts.length = before // 自证用例自己的记录不计入被测代码
})

test("MARVIS_NATIVE_FINGERPRINT=0 真正关闭原生库：所有入口都不再尝试加载 .node", async () => {
  const before = nativeGuard.attempts.length
  const saved = process.env.MARVIS_OFFLINE_NATIVE_MOCK
  delete process.env.MARVIS_OFFLINE_NATIVE_MOCK
  process.env.MARVIS_NATIVE_FINGERPRINT = "0"
  globalThis.__MARVIS_OFFLINE_SELFTEST__ = true
  let fp
  try {
    fp = await import(`../src/marvis/fingerprint.mjs?switch-off-${before}`)
    assert.equal(fp.usingNativeFingerprint(), false)
    assert.equal(fp.qimei36(), "", "关闭原生后取不到指纹，返回空串")
    assert.match(fp.nativeFailReason(), /MARVIS_NATIVE_FINGERPRINT=0/, "失败原因要说明是被环境变量关闭")
    assert.throws(() => fp.nativeUskey("a=b"), /MARVIS_NATIVE_FINGERPRINT=0/, "关闭后不得退回本地自签")
    assert.throws(
      () => createRequire(import.meta.url)(join(NATIVE_DIR, "beacon_napi.node")),
      /offline guard: blocked/,
      "关闭后任何入口都不得尝试加载原生库",
    )
  } finally {
    delete globalThis.__MARVIS_OFFLINE_SELFTEST__
    delete process.env.MARVIS_NATIVE_FINGERPRINT
    if (saved !== undefined) process.env.MARVIS_OFFLINE_NATIVE_MOCK = saved
  }
  nativeGuard.attempts.length = before // 自证用例自己的记录不计入被测代码
})

test("mac 平台画像自洽：MarvisExt 与 X-Stainless-OS 一致，不再报 Windows", () => {
  const acct = { openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32) }
  const h = llmHeadersSigned(acct, {
    model: "deepseek-v4.1-flash-official",
    nonce: "nonce-a1",
    qimei36: QIMEI,
  })
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  const cfg = protocolConfig()

  assert.equal(ext.clientPlatform, h["X-Stainless-OS"], "MarvisExt 平台必须与 X-Stainless-OS 一致")
  assert.equal(cfg.clientPlatform, cfg.stainlessOS, "协议配置里的平台画像必须同源")

  if (process.platform === "darwin") {
    assert.equal(h["X-Stainless-OS"], "Darwin")
    assert.equal(ext.clientPlatform, "Darwin", "mac 上不得再报 Windows")
    assert.equal(ext.osVersion, `Darwin-${osRelease()}`, "osVersion 必须来自真实系统")
    assert.ok(!ext.osVersion.startsWith("Windows"), "mac 上不得再发 Windows osVersion")
    const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : `other:${process.arch}`
    assert.equal(h["X-Stainless-Arch"], arch, "X-Stainless-Arch 必须与真实芯片架构一致")
  }
})

test("带尾斜杠的补全地址也进签名守卫（旧代码会裸放行）", async () => {
  const before = nativeGuard.attempts.length
  const s = stubFetch()
  try {
    const l = await loaderHook({}, {})(async () => AUTH)
    const targets = [
      `${CHAT_URL}/`,
      new URL(`${CHAT_URL}/?trace=1`),
      "https://yybadaccess.3g.qq.com/v1/messages/",
      "https://yybadaccess.3g.qq.com/v1/responses/",
    ]
    for (const target of targets) {
      const res = await l.fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bodyOf(),
      })
      assert.equal(res.status, 200, `${String(target)} 应正常通过模拟上游`)
    }
    assert.equal(s.calls.length, targets.length)
    assertOnlyMockUpstream(s.calls)
    for (const call of s.calls) {
      const h = new Headers(call.init.headers)
      assert.equal(h.get("Marvis-AgentTag"), "main", `${call.url} 必须进签名守卫`)
      assert.equal(h.get("Marvis-Scene"), "agent_chat", `${call.url} 必须带签名场景`)
      assert.ok(h.get("Marvis-Nonce"), `${call.url} 必须带签名 nonce`)
      const ext = JSON.parse(h.get("Ual-Access-MarvisExt") ?? "{}")
      assert.ok(ext.uskey, `${call.url} 必须带现签 uskey`)
      assert.equal(ext.nonce, h.get("Marvis-Nonce"), `${call.url} 的 MarvisExt.nonce 必须与头一致`)
    }
    assert.equal(nativeGuard.attempts.length, before, "整个用例不得尝试加载原生库")
  } finally {
    s.restore()
  }
})

test("非补全子路径仍原样放行：/models 与 /chat/completions/extra 不签名", async () => {
  const s = stubFetch(() => new Response(JSON.stringify({ data: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }))
  try {
    const l = await loaderHook({}, {})(async () => AUTH)
    for (const url of ["https://yybadaccess.3g.qq.com/v1/models", `${CHAT_URL}/extra`]) {
      const res = await l.fetch(url, { method: "GET", headers: { "x-custom": "1" } })
      assert.equal(res.status, 200)
    }
    assert.equal(s.calls.length, 2)
    assertOnlyMockUpstream(s.calls)
    for (const call of s.calls) {
      const h = new Headers(call.init.headers)
      assert.equal(h.has("Marvis-AgentTag"), false, `${call.url} 不应被当成补全请求`)
      assert.equal(h.has("Ual-Access-MarvisExt"), false)
      assert.equal(h.get("x-custom"), "1", "放行的请求要原样透传调用方请求头")
    }
  } finally {
    s.restore()
  }
})

test("带尾斜杠的请求同样进入设备冷却：命中 4100404 后第二次不再出网", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marvis-trailing-slash-cool-"))
  const oldFile = process.env.MARVIS_COOLDOWN_FILE
  const oldDisable = process.env.MARVIS_COOLDOWN_DISABLE
  process.env.MARVIS_COOLDOWN_FILE = join(dir, "cooldown.json")
  delete process.env.MARVIS_COOLDOWN_DISABLE
  const before = nativeGuard.attempts.length
  const s = stubFetch(() => new Response(
    JSON.stringify({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }),
    { status: 403, headers: { "content-type": "application/json" } },
  ))
  try {
    const l = await loaderHook({}, {})(async () => AUTH)
    const req = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyOf(),
    }
    const first = await l.fetch(`${CHAT_URL}/`, req)
    assert.equal(first.status, 403)
    assert.equal((await first.json()).error.code, "risk_blocked", "尾斜杠请求必须走风控分流")
    assert.equal(s.calls.length, 1)

    const second = await l.fetch(`${CHAT_URL}/`, req)
    assert.equal(second.status, 403)
    assert.equal((await second.json()).error.code, "risk_blocked")
    assert.equal(s.calls.length, 1, "冷却期内尾斜杠请求也不得出网")
    assertOnlyMockUpstream(s.calls)
    assert.equal(nativeGuard.attempts.length, before, "整个用例不得尝试加载原生库")
  } finally {
    s.restore()
    if (oldFile === undefined) delete process.env.MARVIS_COOLDOWN_FILE
    else process.env.MARVIS_COOLDOWN_FILE = oldFile
    if (oldDisable === undefined) delete process.env.MARVIS_COOLDOWN_DISABLE
    else process.env.MARVIS_COOLDOWN_DISABLE = oldDisable
    rmSync(dir, { recursive: true, force: true })
  }
})

test("uskey 交给官方 SDK：busId=7800255，busInfo 是字符串且与请求头七字段一致", () => {
  const acct = { openid: "fedcba9876543210fedcba9876543210", accessToken: "tok", guid: "g".repeat(32) }
  const ctx = {
    model: "deepseek-v4.1-flash-official",
    scene: "agent_chat",
    agentTag: "main",
    conversationId: "conv-1",
    responseId: "resp-1",
    nonce: "nonce-1",
    qimei36: QIMEI,
  }
  const before = nativeMockCalls.getUskey.length
  const h = llmHeadersSigned(acct, ctx)
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  assert.equal(USKEY_BUS_ID, "7800255")
  assert.match(ext.uskey, /^MOCK_NATIVE_USKEY:/)
  const call = nativeMockCalls.getUskey[before]
  assert.equal(call.busId, "7800255", "不得把 qimei appKey 当业务号")
  assert.equal(typeof call.busInfo, "string", "SDK 第二参数必须是字符串，不是对象")
  assert.equal(
    call.busInfo,
    "marvisAgentTag=main&marvisConversationID=conv-1&marvisResponseID=resp-1&marvisScene=agent_chat&model=deepseek-v4.1-flash-official&nonce=nonce-1&originOpenID=" + acct.openid,
  )
  assert.equal(ext.nonce, ctx.nonce, "签名 nonce 与请求头一致")
  // 第二次现签必须重新调 SDK，不复用旧 uskey
  const h2 = llmHeadersSigned(acct, { ...ctx, nonce: "nonce-2" })
  assert.notEqual(JSON.parse(h2["Ual-Access-MarvisExt"]).uskey, ext.uskey)
})

test("官方 SDK 用对应平台的 appKey 初始化：mac 顶层 / win32 节点", () => {
  const keys = JSON.parse(readFileSync("native/keys.json", "utf8"))
  assert.equal(keys.appKey, "0MAC06Y3ZMNM1MH4")
  assert.equal(keys.win32.appKey, "0WIN06Y06DKV1IUQ")
  assert.ok(nativeMockCalls.init.length > 0, "Beacon SDK 必须已初始化")
  const expected = process.platform === "win32" ? keys.win32.appKey : keys.appKey
  assert.equal(
    nativeMockCalls.init[0].appKey,
    expected,
    "必须用对应平台的官方 appKey 初始化 Beacon SDK",
  )
})

test("官方 SDK 的 app_version 与上报 clientVersion 一致（init 不会自动同步）", () => {
  const params = nativeMockCalls.setCommonParams
  assert.ok(params, "必须调用 setCommonParams 同步内部 app_version")
  assert.equal(params.app_version, protocolConfig().clientVersion, "原生库内部版本与 MarvisExt.clientVersion 必须一致")
})
