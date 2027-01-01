// tests/qimei-regen.test.mjs —— 4100404 自动换机器凭证（学 pigman18/magpie-marvis）
//
// 全离线：fetch 全部 mock；新凭证由 deps.generate 注入，不碰 snowflake。
// 锁四件事：
//   1. 4100404 → 申请新 qimei36 → 写生成缓存 → 用新凭证重试一次 → 200；之后请求都用新凭证
//   2. 新凭证重试仍 4100404 → 403 risk_blocked，且这枚新凭证记进旧凭证池
//   3. 10 分钟最多自动申请 3 枚，用尽不再申请；成功后计数清零
//   4. 开关关掉 / 显式设了 MARVIS_QIMEI36 → 不换凭证
//   5. 池里超过 24 小时的旧凭证，验证通过就切回去（不占自动申请次数）

import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loaderHook } from "../src/hooks/loader.mjs"
import { resetRegen, regenCount } from "../src/marvis/cooldown.mjs"
import { readGeneratedQimei } from "../src/marvis/fingerprint.mjs"
import { readQimeiPool } from "../src/marvis/qimei-pool.mjs"

// 这组用例锁的是旧 HTTP 路径的行为；Observation 模板入口见 legacy-entry 相关测试
process.env.MARVIS_LEGACY_ENTRY = "0"

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const GUID = "d".repeat(32)
/** offline-guard 假 SDK 的 getQimei() 返回值（= 本机"原生"指纹） */
const NATIVE_Q = "0123456789abcdef012345673000deadbeef"
const GEN_Q = "c".repeat(36)
const OLD_Q = "b".repeat(36)
const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: { openid: "fedcba9876543210fedcba9876543210", guid: GUID, loginType: "1" },
})

function chatInit() {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash-official", messages: [{ role: "user", content: "ping" }] }),
  }
}
const jsonRes = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } })
const riskRes = () => jsonRes({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }, 403)
const okRes = () => jsonRes({ ok: true })

function stubFetch(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(calls.length, input, init)
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}

/** 每个用例独立的凭证缓存 / 池文件路径，别碰真机 */
function withFiles(fn) {
  const dir = mkdtempSync(join(tmpdir(), "marvis-regen-test-"))
  const saved = {
    q: process.env.MAGPIE_MARVIS_QIMEI_FILE,
    p: process.env.MAGPIE_MARVIS_QIMEI_POOL_FILE,
    q36: process.env.MARVIS_QIMEI36,
    max: process.env.MARVIS_REGEN_MAX,
    recycle: process.env.MARVIS_QIMEI_RECYCLE_MS,
  }
  process.env.MAGPIE_MARVIS_QIMEI_FILE = join(dir, "qimei.json")
  process.env.MAGPIE_MARVIS_QIMEI_POOL_FILE = join(dir, "qimei.pool.json")
  delete process.env.MARVIS_QIMEI36
  delete process.env.MARVIS_REGEN_MAX
  delete process.env.MARVIS_QIMEI_RECYCLE_MS
  resetRegen()
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      for (const [k, v] of [
        ["MAGPIE_MARVIS_QIMEI_FILE", saved.q],
        ["MAGPIE_MARVIS_QIMEI_POOL_FILE", saved.p],
        ["MARVIS_QIMEI36", saved.q36],
        ["MARVIS_REGEN_MAX", saved.max],
        ["MARVIS_QIMEI_RECYCLE_MS", saved.recycle],
      ]) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(dir, { recursive: true, force: true })
    })
}

const extOf = (call) => JSON.parse(new Headers(call.init.headers).get("Ual-Access-MarvisExt"))

test("4100404 → 申请新凭证并重试一次 → 200；之后请求都用新凭证", async () => {
  await withFiles(async () => {
    let gen = 0
    const l = await loaderHook({}, {}, { generate: async () => { gen += 1; return GEN_Q } })(async () => AUTH)
    const s = stubFetch((n) => (n === 1 ? riskRes() : okRes()))
    try {
      const res = await l.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 200, "换凭证重试后应当成功")
      assert.equal(s.calls.length, 2, "原请求 + 换凭证重试一次")
      assert.equal(gen, 1, "只申请一枚新凭证")
      assert.equal(extOf(s.calls[0]).qimei36, NATIVE_Q, "首发仍用本机原生指纹")
      assert.equal(extOf(s.calls[1]).qimei36, GEN_Q, "重试用的是新凭证")
      assert.notEqual(extOf(s.calls[1]).uskey, extOf(s.calls[0]).uskey, "新凭证对应新 uskey")
      assert.ok(!extOf(s.calls[1]).uskey.startsWith("MOCK_NATIVE_USKEY"), "换来的凭证走纯 JS 524 uskey，不用原生 SDK")
      assert.equal(readGeneratedQimei(), GEN_Q, "新凭证写进生成缓存")
      assert.equal(regenCount(GUID), 0, "成功后自动申请计数清零")

      const again = await l.fetch(CHAT_URL, chatInit())
      assert.equal(again.status, 200)
      assert.equal(extOf(s.calls[2]).qimei36, GEN_Q, "之后的请求直接读生成缓存里的新凭证")
    } finally {
      s.restore()
    }
  })
})

test("换来的新凭证重试仍 4100404 → 403 risk_blocked，新凭证记进旧凭证池", async () => {
  await withFiles(async () => {
    const l = await loaderHook({}, {}, { generate: async () => GEN_Q })(async () => AUTH)
    const s = stubFetch(() => riskRes())
    try {
      const res = await l.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 403)
      assert.equal((await res.json()).error.code, "risk_blocked")
      assert.equal(s.calls.length, 2, "首发 + 换凭证重试")
      const pool = readQimeiPool().items
      assert.ok(pool.some((x) => x.qimei36 === GEN_Q), "被拒的新凭证也要进池，24 小时后可再验证")
      assert.ok(pool.some((x) => x.qimei36 === NATIVE_Q), "原凭证同样进池")
    } finally {
      s.restore()
    }
  })
})

test("10 分钟最多自动申请 3 枚：用尽后 403，不再申请", async () => {
  await withFiles(async () => {
    let gen = 0
    const l = await loaderHook({}, {}, { generate: async () => { gen += 1; return String(gen).repeat(36) } })(async () => AUTH)
    const s = stubFetch(() => riskRes())
    try {
      for (let i = 0; i < 5; i++) {
        const res = await l.fetch(CHAT_URL, chatInit())
        assert.equal(res.status, 403)
        assert.equal((await res.json()).error.code, "risk_blocked")
      }
      assert.equal(gen, 3, "10 分钟内最多申请 3 枚新凭证")
      assert.equal(s.calls.length, 3 + 3 + 2, "每次申请后都重试一次；用尽后只发首发")
    } finally {
      s.restore()
    }
  })
})

test("开关关掉或显式设了 MARVIS_QIMEI36 → 不换凭证", async () => {
  await withFiles(async () => {
    let gen = 0
    const offInput = { magpie: { option: (_p, k) => (k === "regen_qimei_on_risk" ? false : undefined) } }
    const lOff = await loaderHook(offInput, {}, { generate: async () => { gen += 1; return GEN_Q } })(async () => AUTH)
    let s = stubFetch(() => riskRes())
    try {
      const res = await lOff.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 403)
      assert.equal(s.calls.length, 1, "开关关掉：不申请、不重试")
      assert.equal(gen, 0)
    } finally {
      s.restore()
    }

    process.env.MARVIS_QIMEI36 = OLD_Q
    const lEnv = await loaderHook({}, {}, { generate: async () => { gen += 1; return GEN_Q } })(async () => AUTH)
    s = stubFetch(() => riskRes())
    try {
      const res = await lEnv.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 403)
      assert.equal(gen, 0, "显式 MARVIS_QIMEI36 是用户自己的选择，不自动覆盖")
      assert.equal(extOf(s.calls[0]).qimei36, OLD_Q)
    } finally {
      s.restore()
    }
  })
})

test("池里超过 24h 的旧凭证验证通过 → 直接切回，不占自动申请次数", async () => {
  await withFiles(async (dir) => {
    const poolFile = join(dir, "qimei.pool.json")
    writeFileSync(poolFile, JSON.stringify({
      version: 1,
      items: [{ qimei36: OLD_Q, blockedAt: 1, guid: GUID, preset: "lenovo", mac: "aa:bb:cc:dd:ee:ff" }],
    }))
    let gen = 0
    const l = await loaderHook({}, {}, { generate: async () => { gen += 1; return GEN_Q } })(async () => AUTH)
    let n = 0
    const s = stubFetch(() => {
      n += 1
      // 1: 原生凭证被风控；2: 旧凭证验证成功
      return n === 1 ? riskRes() : okRes()
    })
    try {
      const res = await l.fetch(CHAT_URL, chatInit())
      assert.equal(res.status, 200, "旧凭证验证成功直接 200")
      assert.equal(gen, 0, "没申请新凭证，不占次数")
      assert.equal(extOf(s.calls[1]).qimei36, OLD_Q)
      assert.equal(readGeneratedQimei(), OLD_Q, "切回的旧凭证写进生成缓存")
      assert.ok(!readQimeiPool().items.some((x) => x.qimei36 === OLD_Q), "验证通过后从池里移除")
    } finally {
      s.restore()
    }
  })
})
