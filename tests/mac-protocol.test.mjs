import "./offline-home.mjs"
import { nativeGuard, nativeMockCalls } from "./offline-guard.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { createDecipheriv } from "node:crypto"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { llmHeadersSigned } from "../src/marvis/protocol.mjs"
import { rememberRouteMeta, resetRouteMeta } from "../src/marvis/route-meta.mjs"
import { deriveDev18 } from "../src/marvis/uskey.mjs"

// 这组用例锁的是旧 HTTP 路径的行为；Observation 模板入口见 legacy-entry 相关测试
process.env.MARVIS_LEGACY_ENTRY = "0"

const K_AES = Buffer.from("b3641ea93bf54cf4338bcd6c20121641", "hex")
const K_TEA = Buffer.from("b3641ea93bf54cf4338bcd6c20164178", "hex")
const C_CONST = Buffer.from("b3641e533bf54534358bcd6520111645", "hex")
const ALPHA = "CDABEFIJHGKLOPMNQRSTWXUVYZabecdfighlmjpqknouyzvrstwx0312546978+/"
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const INV = Object.fromEntries([...ALPHA].map((c, i) => [c, STD[i]]))
const DELTA = 0x9e3779b9

function xor(a, b) {
  return Buffer.from(a.map((x, i) => x ^ b[i % b.length]))
}

function teaBlock(block) {
  const k = [0, 4, 8, 12].map((i) => K_TEA.readUInt32BE(i))
  let w0 = block.readUInt32BE(0), w1 = block.readUInt32BE(4)
  let s = (DELTA * 16) >>> 0
  for (let i = 0; i < 16; i++) {
    w1 = (w1 - (((((w0 << 4) >>> 0) + k[2]) >>> 0) ^ ((w0 + s) >>> 0) ^ (((w0 >>> 5) + k[3]) >>> 0))) >>> 0
    w0 = (w0 - (((((w1 << 4) >>> 0) + k[0]) >>> 0) ^ ((w1 + s) >>> 0) ^ (((w1 >>> 5) + k[1]) >>> 0))) >>> 0
    s = (s - DELTA) >>> 0
  }
  const out = Buffer.allocUnsafe(8)
  out.writeUInt32BE(w0 >>> 0, 0)
  out.writeUInt32BE(w1 >>> 0, 4)
  return out
}

// 从公开接口返回的 uskey 里读出 TLV[8:24]，验证真正写进签名的 BUSID
function tlvBusId(uskey, dev18) {
  const raw = Buffer.from([...uskey].map((c) => INV[c] ?? c).join(""), "base64")
  const decipher = createDecipheriv("aes-128-cbc", K_AES, K_AES)
  decipher.setAutoPadding(false)
  const dec = Buffer.concat([decipher.update(raw.subarray(24)), decipher.final()])
  const ks = xor(dev18.subarray(2, 18), C_CONST)
  const cipherText = xor(dec, ks)
  let prevS = Buffer.alloc(8), prevC = Buffer.alloc(8)
  const stream = Buffer.alloc(cipherText.length)
  for (let i = 0; i < cipherText.length; i += 8) {
    const c = cipherText.subarray(i, i + 8)
    const s = teaBlock(xor(c, prevS))
    xor(s, prevC).copy(stream, i)
    prevS = s
    prevC = c
  }
  return stream.subarray(9 + 8, 9 + 24).toString("ascii")
}

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const TEST_QIMEI = "0123456789abcdef012345673000deadbeef"
const PROTOCOL_ENV = [
  "MARVIS_QIMEI_APPKEY", "MARVIS_CLIENT_VERSION", "MARVIS_PLATFORM_VERSION",
  "MARVIS_OS_VERSION", "MARVIS_LOGIN_APPID", "MARVIS_GATEWAY_VERSION",
  "MARVIS_MODEL_LEVEL", "MARVIS_EXPERIMENT_ID",
]

test.before(() => {
  for (const name of PROTOCOL_ENV) delete process.env[name]
})
const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: {
    openid: "fedcba9876543210fedcba9876543210",
    guid: "0".repeat(32),
    loginType: "1",
  },
})

function withTempHome(fn) {
  const home = mkdtempSync(join(tmpdir(), "marvis-protocol-test-"))
  const oldNative = process.env.MARVIS_NATIVE_FINGERPRINT
  const oldHome = process.env.HOME
  const oldDisable = process.env.MARVIS_COOLDOWN_DISABLE
  process.env.HOME = home
  process.env.MARVIS_COOLDOWN_DISABLE = "1"
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => {
      if (oldNative === undefined) delete process.env.MARVIS_NATIVE_FINGERPRINT
      else process.env.MARVIS_NATIVE_FINGERPRINT = oldNative
      if (oldHome === undefined) delete process.env.HOME
      else process.env.HOME = oldHome
      if (oldDisable === undefined) delete process.env.MARVIS_COOLDOWN_DISABLE
      else process.env.MARVIS_COOLDOWN_DISABLE = oldDisable
      rmSync(home, { recursive: true, force: true })
    })
}

function stubFetch(handler = () => new Response(JSON.stringify({ ok: true }), {
  status: 200,
  headers: { "content-type": "application/json" },
})) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(input, init ?? {})
  }
  return {
    calls,
    restore: () => { globalThis.fetch = real },
  }
}

async function fetchOnce() {
  // 换凭证生成函数桩成失败：这些用例锁的是请求头/风控分流，不测 snowflake 申请
  const describe = await loaderHook({}, {}, { generate: async () => { throw new Error("offline") } })(async () => AUTH)
  return describe.fetch(CHAT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "deepseek-v4-1-flash-261017",
      messages: [{ role: "user", content: "ping" }],
    }),
  })
}

test("请求头形状对齐 MarvisHost 观察到的字段", async () => {
  await withTempHome(async (home) => {
    const dir = join(home, ".config", "magpie-trae")
    const { mkdirSync } = await import("node:fs")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "marvis-qimei.json"), JSON.stringify({ qimei36: TEST_QIMEI }))
    const s = stubFetch()
    try {
      const res = await fetchOnce()
      assert.equal(res.status, 200)
      const h = new Headers(s.calls[0].init.headers)
      assert.equal(h.get("Marvis-Scene"), "agent_chat")
      assert.equal(h.get("Marvis-AgentTag"), "main")
      assert.equal(h.get("Ual-Access-Login-Type"), "6")
      assert.equal(h.get("Ual-Access-Requestid"), h.get("Marvis-Response-ID"))
      assert.ok(h.get("Marvis-Nonce"), "Marvis-Nonce 必须有值")
      assert.equal(h.get("Ual-Access-Login-Appid"), "102033112", "官方引擎配置的登录 AppID")
      assert.equal(h.has("Ual-Access-Login-Appid"), true)
      assert.equal(h.has("Marvis-Model-Level"), false, "没有路由值时不得编造档位头")
      assert.equal(h.has("Marvis-Experiment-Id"), false, "没有路由值时不得编造实验号头")
      assert.equal(h.has("Marvis-Gateway-Version"), false)
      const expectedPlatform = process.platform === "darwin" ? "Darwin" : "Windows"
      assert.equal(h.get("X-Stainless-OS"), expectedPlatform)

      const ext = JSON.parse(h.get("Ual-Access-MarvisExt"))
      assert.deepEqual(Object.keys(ext), [
        "qimei36", "osVersion", "guid", "uskey", "nonce", "reqScene",
        "taskType", "clientVersion", "clientPlatform", "clientPlatformVersion", "isIoa",
      ], "字段顺序与 MarvisHost 观察一致")
      assert.equal(ext.qimei36, TEST_QIMEI)
      assert.equal(ext.reqScene, 0)
      assert.equal(ext.nonce, h.get("Marvis-Nonce"))
      assert.equal(ext.clientPlatform, expectedPlatform, "MarvisExt 平台必须与 X-Stainless-OS 一致")
      if (process.platform === "darwin") {
        assert.match(ext.osVersion, /^Darwin-/, "mac 上 osVersion 必须来自真实系统")
        assert.ok(!ext.osVersion.startsWith("Windows"), "mac 上不得再发 Windows osVersion")
      }
      assert.equal(ext.clientVersion, "1.60.3218", "keys.json 随仓库分发，版本以它为准")
      assert.equal(ext.clientPlatformVersion, "1.60.3218", "keys.json 随仓库分发，版本以它为准")
      assert.equal(nativeGuard.attempts.length, 0, "离线测试不得加载真实原生库")
      const lastCall = nativeMockCalls.getUskey.at(-1)
      assert.equal(lastCall.busId, "7800255", "uskey 业务号必须是官方 uskey_busi_id")
      assert.match(lastCall.busInfo, /model=deepseek-v4\.1-flash-official/, "busInfo 与请求体一致")
      assert.match(ext.uskey, /^MOCK_NATIVE_USKEY:/, "uskey 必须来自官方 SDK")
    } finally {
      s.restore()
    }
  })
})

test("签名经官方 SDK、业务号为 7800255", () => {
  const acct = {
    openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32),
  }
  const qimei36 = "0123456789abcdef012345673000deadbeef"
  const before = nativeMockCalls.getUskey.length
  const h = llmHeadersSigned(acct, { model: "main-auto", nonce: "nonce-1", qimei36 })
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  assert.equal(ext.clientVersion, "1.60.3218", "keys.json 随仓库分发，版本以它为准")
  assert.equal(ext.clientPlatformVersion, "1.60.3218", "keys.json 随仓库分发，版本以它为准")
  assert.match(ext.uskey, /^MOCK_NATIVE_USKEY:/, "不得再本地自签 uskey")
  const call = nativeMockCalls.getUskey[before]
  assert.equal(call.busId, "7800255", "官方 uskey_busi_id，不是 qimei appKey")
  assert.equal(call.busInfo, "marvisAgentTag=main&marvisResponseID=&marvisScene=agent_chat&model=main-auto&nonce=nonce-1&originOpenID=" + acct.openid)
})

test("连续风控不再做本地暂停：每次请求都实打实出网并返回 403 risk_blocked", async () => {
  await withTempHome(async (home) => {
    const dir = join(home, ".config", "magpie-trae")
    const { mkdirSync } = await import("node:fs")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "marvis-qimei.json"), JSON.stringify({ qimei36: TEST_QIMEI }))
    const s = stubFetch(() => new Response(JSON.stringify({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    }))
    try {
      const first = await fetchOnce()
      assert.equal(first.status, 403)
      assert.equal((await first.json()).error.code, "risk_blocked")
      assert.equal(s.calls.length, 1)
      const second = await fetchOnce()
      assert.equal(second.status, 403)
      assert.equal((await second.json()).error.code, "risk_blocked")
      assert.equal(s.calls.length, 2, "本地暂停已移除：第二次请求仍会出网")
    } finally {
      s.restore()
    }
  })
})

test("Ual-Access-Login-Appid 默认官方 102033112，MARVIS_LOGIN_APPID 可覆盖", () => {
  const acct = {
    openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32),
  }
  const ctx = { model: "deepseek-v4.1-flash-official", nonce: "nonce-loginappid", qimei36: TEST_QIMEI }
  assert.equal(llmHeadersSigned(acct, ctx)["Ual-Access-Login-Appid"], "102033112")
  process.env.MARVIS_LOGIN_APPID = "1903794758"
  try {
    assert.equal(llmHeadersSigned(acct, ctx)["Ual-Access-Login-Appid"], "1903794758")
  } finally {
    delete process.env.MARVIS_LOGIN_APPID
  }
})

test("Marvis-Model-Level / Marvis-Experiment-Id 有值才带，显式入参优先于环境变量，不改变 busInfo 六段", () => {
  const acct = {
    openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32),
  }
  const ctx = { model: "hy4", nonce: "nonce-route", qimei36: TEST_QIMEI }
  process.env.MARVIS_MODEL_LEVEL = "2"
  process.env.MARVIS_EXPERIMENT_ID = "exp-env"
  try {
    const before = nativeMockCalls.getUskey.length
    const h = llmHeadersSigned(acct, ctx)
    assert.equal(h["Marvis-Model-Level"], "2")
    assert.equal(h["Marvis-Experiment-Id"], "exp-env")
    const call = nativeMockCalls.getUskey[before]
    assert.equal(
      call.busInfo,
      "marvisAgentTag=main&marvisResponseID=&marvisScene=agent_chat&model=hy4&nonce=nonce-route&originOpenID=" + acct.openid,
      "这两个头不参与 uskey 签名，busInfo 仍是官方六段",
    )
    const h2 = llmHeadersSigned(acct, { ...ctx, modelLevel: "3", experimentId: "exp-opt" })
    assert.equal(h2["Marvis-Model-Level"], "3", "显式入参优先于环境变量")
    assert.equal(h2["Marvis-Experiment-Id"], "exp-opt")
  } finally {
    delete process.env.MARVIS_MODEL_LEVEL
    delete process.env.MARVIS_EXPERIMENT_ID
  }
})

test("从上游 200 响应头学到档位/实验号：只对同账号同模型生效，空值清掉旧值", () => {
  const acct = {
    openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32),
  }
  const otherAcct = { ...acct, openid: "1".repeat(32) }
  const ctx = { model: "learned-model", nonce: "nonce-learn", qimei36: TEST_QIMEI }
  resetRouteMeta()
  try {
    const before = llmHeadersSigned(acct, ctx)
    assert.equal(before["Marvis-Model-Level"], undefined, "没学到之前不发")
    assert.equal(before["Marvis-Experiment-Id"], undefined)
    rememberRouteMeta(acct.openid, "learned-model", new Headers({
      "marvis-model-level": "2",
      "marvis-experiment-id": "exp-42",
    }))
    const after = llmHeadersSigned(acct, ctx)
    assert.equal(after["Marvis-Model-Level"], "2")
    assert.equal(after["Marvis-Experiment-Id"], "exp-42")
    const otherModel = llmHeadersSigned(acct, { ...ctx, model: "other-model" })
    assert.equal(otherModel["Marvis-Model-Level"], undefined, "档位按模型槽位分开存")
    assert.equal(otherModel["Marvis-Experiment-Id"], undefined)
    const otherAccount = llmHeadersSigned(otherAcct, ctx)
    assert.equal(otherAccount["Marvis-Model-Level"], undefined, "别的账号不继承")
    assert.equal(otherAccount["Marvis-Experiment-Id"], undefined)
    process.env.MARVIS_MODEL_LEVEL = "7"
    try {
      assert.equal(
        llmHeadersSigned(acct, ctx)["Marvis-Model-Level"], "7",
        "环境变量优先于学到的值",
      )
    } finally {
      delete process.env.MARVIS_MODEL_LEVEL
    }
    rememberRouteMeta(acct.openid, "learned-model", new Headers({ "marvis-experiment-id": "" }))
    const cleared = llmHeadersSigned(acct, ctx)
    assert.equal(cleared["Marvis-Experiment-Id"], undefined, "响应显式回空值就清掉实验号")
    assert.equal(cleared["Marvis-Model-Level"], "2", "缺席的头保留旧值")
  } finally {
    resetRouteMeta()
  }
})
