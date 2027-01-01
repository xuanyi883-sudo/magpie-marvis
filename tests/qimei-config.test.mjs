import "./offline-home.mjs"
import { nativeGuard } from "./offline-guard.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"

// 这组用例锁的是旧 HTTP 路径的行为；Observation 模板入口见 legacy-entry 相关测试
process.env.MARVIS_LEGACY_ENTRY = "0"

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const TEST_QIMEI = "0123456789abcdef012345673000deadbeef"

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
  const home = mkdtempSync(join(tmpdir(), "marvis-qimei-test-"))
  const oldNative = process.env.MARVIS_NATIVE_FINGERPRINT
  const oldConfigOnly = process.env.MARVIS_OFFLINE_CONFIG_ONLY
  const oldHome = process.env.HOME
  // 这组用例专门验证配置文件分支：假 SDK 不出指纹，只能读配置文件
  process.env.MARVIS_OFFLINE_CONFIG_ONLY = "1"
  process.env.HOME = home
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => {
      if (oldNative === undefined) delete process.env.MARVIS_NATIVE_FINGERPRINT
      else process.env.MARVIS_NATIVE_FINGERPRINT = oldNative
      if (oldConfigOnly === undefined) delete process.env.MARVIS_OFFLINE_CONFIG_ONLY
      else process.env.MARVIS_OFFLINE_CONFIG_ONLY = oldConfigOnly
      if (oldHome === undefined) delete process.env.HOME
      else process.env.HOME = oldHome
      rmSync(home, { recursive: true, force: true })
    })
}

function writeConfig(home, text) {
  const dir = join(home, ".config", "magpie-trae")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "marvis-qimei.json"), text)
}

function stubFetch(handler = () => {
  throw new Error("invalid config must not reach upstream")
}) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(input, init ?? {})
  }
  return {
    calls,
    restore: () => {
      globalThis.fetch = real
    },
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

async function assertConfigBlocked(home, label) {
  const s = stubFetch()
  try {
    const res = await withTempHome(() => fetchOnce())
    assert.equal(res.status, 503, `${label}: 配置错误要在本地拦住`)
    const body = await res.json()
    assert.equal(body.error.code, "header_unavailable", `${label}: 复用请求头构造失败通道`)
    assert.match(body.error.message, /marvis-qimei\.json/, `${label}: 文案要指出配置文件`)
    assert.equal(s.calls.length, 0, `${label}: 合成指纹不能发出去`)
  } finally {
    s.restore()
  }
}

test("qimei36 配置文件缺失 → 本地 503，fetch 0 次", async () => {
  await withTempHome((home) => assertConfigBlocked(home, "缺文件"))
})

test("qimei36 配置 JSON 非法 → 本地 503，fetch 0 次", async () => {
  await withTempHome((home) => {
    writeConfig(home, "{ not json")
    return assertConfigBlocked(home, "坏 JSON")
  })
})

test("qimei36 字段缺失 → 本地 503，fetch 0 次", async () => {
  await withTempHome((home) => {
    writeConfig(home, JSON.stringify({}))
    return assertConfigBlocked(home, "缺字段")
  })
})

test("qimei36 不是 36 位 hex → 本地 503，fetch 0 次", async () => {
  await withTempHome((home) => {
    writeConfig(home, JSON.stringify({ qimei36: "not-a-real-fingerprint" }))
    return assertConfigBlocked(home, "格式错")
  })
})

test("有效 qimei36 配置 → 正常出网，请求头使用夹具指纹", async () => {
  await withTempHome(async (home) => {
    writeConfig(home, JSON.stringify({ qimei36: TEST_QIMEI }))
    const s = stubFetch(() => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }))
    try {
      const res = await fetchOnce()
      assert.equal(res.status, 200)
      assert.equal(s.calls.length, 1)
      const ext = JSON.parse(new Headers(s.calls[0].init.headers).get("Ual-Access-MarvisExt"))
      assert.equal(ext.qimei36, TEST_QIMEI, "实际发出的头必须用配置里的真指纹")
      assert.equal(nativeGuard.attempts.length, 0, "离线测试不得加载真实原生库")
      assert.ok(typeof ext.uskey === "string" && ext.uskey.length > 0, "实际发出的头必须带 uskey")
    } finally {
      s.restore()
    }
  })
})
