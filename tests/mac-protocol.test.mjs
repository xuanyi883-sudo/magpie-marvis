import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { llmHeadersSigned } from "../src/marvis/protocol.mjs"
import { parseUskey } from "../src/marvis/uskey.mjs"

// native/keys.json：macOS 用顶层，Windows / Linux 用 win32 节点
const PLATFORM = process.platform === "darwin"
  ? { appKey: "0MAC06Y3ZMNM1MH4", clientVersion: "1.60.3111" }
  : { appKey: "0WIN06Y06DKV1IUQ", clientVersion: "1.60.3800.108" }

// 从 uskey 的 TLV 里读回前三个字段（appKey / appVer / busId）
function tlvFields(uskey) {
  const { tlv } = parseUskey(uskey)
  let p = 4
  const out = {}
  for (const name of ["appKey", "appVer", "busId"]) {
    const len = tlv.readUInt16BE(p)
    out[name] = tlv.subarray(p + 2, p + 2 + len).toString("utf8")
    p += 2 + len
  }
  return out
}

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const TEST_QIMEI = "0123456789abcdef012345673000deadbeef"
const PROTOCOL_ENV = [
  "MARVIS_QIMEI_APPKEY", "MARVIS_CLIENT_VERSION", "MARVIS_PLATFORM_VERSION",
  "MARVIS_OS_VERSION", "MARVIS_LOGIN_APPID", "MARVIS_GATEWAY_VERSION",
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
  process.env.MARVIS_NATIVE_FINGERPRINT = '0'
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
  const describe = await loaderHook({}, {})(async () => AUTH)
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
      assert.equal(h.has("Ual-Access-Login-Appid"), false)
      assert.equal(h.has("Marvis-Gateway-Version"), false)
      assert.equal(h.get("X-Stainless-OS"), process.platform === "darwin" ? "Darwin" : "Windows")

      const ext = JSON.parse(h.get("Ual-Access-MarvisExt"))
      assert.deepEqual(Object.keys(ext), [
        "qimei36", "osVersion", "guid", "uskey", "nonce", "reqScene",
        "taskType", "clientVersion", "clientPlatform", "clientPlatformVersion", "isIoa",
      ], "字段顺序与 MarvisHost 观察一致")
      assert.equal(ext.qimei36, TEST_QIMEI)
      assert.equal(ext.reqScene, 0)
      assert.equal(ext.nonce, h.get("Marvis-Nonce"))
      assert.equal(ext.clientPlatform, "Windows")
      assert.equal(ext.clientVersion, PLATFORM.clientVersion, "keys.json 随仓库分发，版本以它为准")
      assert.equal(ext.clientPlatformVersion, PLATFORM.clientVersion, "keys.json 随仓库分发，版本以它为准")
    } finally {
      s.restore()
    }
  })
})

test("签名使用平台默认 appKey 和版本号", () => {
  const acct = {
    openid: "0".repeat(32), accessToken: "tok", guid: "g".repeat(32),
  }
  const qimei36 = "0123456789abcdef012345673000deadbeef"
  const h = llmHeadersSigned(acct, { model: "main-auto", nonce: "nonce-1", qimei36 })
  const ext = JSON.parse(h["Ual-Access-MarvisExt"])
  assert.equal(ext.clientVersion, PLATFORM.clientVersion, "keys.json 随仓库分发，版本以它为准")
  assert.equal(ext.clientPlatformVersion, PLATFORM.clientVersion, "keys.json 随仓库分发，版本以它为准")
  const fields = tlvFields(ext.uskey)
  assert.equal(fields.appKey, PLATFORM.appKey, "appKey 以 keys.json 为准")
  assert.equal(fields.busId, "7800255", "busId 固定 7800255")
})

test("连续风控只出网一次，冷却期内本地 403 不再发请求", async () => {
  await withTempHome(async (home) => {
    const dir = join(home, ".config", "magpie-trae")
    const { mkdirSync } = await import("node:fs")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "marvis-qimei.json"), JSON.stringify({ qimei36: TEST_QIMEI }))
    delete process.env.MARVIS_COOLDOWN_DISABLE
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
      assert.equal(s.calls.length, 1, "冷却期内不得再出网")
    } finally {
      s.restore()
      process.env.MARVIS_COOLDOWN_DISABLE = "1"
    }
  })
})
