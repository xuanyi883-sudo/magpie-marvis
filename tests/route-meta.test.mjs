// tests/route-meta.test.mjs —— 从上游 200 响应头学 Marvis-Model-Level / Marvis-Experiment-Id
//
// 锁四件事：
//   1. 第一次请求没学到值时不带这两个头，绝不编默认值；
//   2. 200 响应头带回的值会被记住，下一次**同一账号同一模型**请求自动带上；
//   3. 非 200（如 4100404 风控）响应头不学，别的模型 / 别的账号都不继承；
//   4. 响应显式回空值时清掉那一项，别的头缺席则保留旧值。
import "./offline-home.mjs"
import test from "node:test"
import assert from "node:assert/strict"

import { loaderHook } from "../src/hooks/loader.mjs"
import { resetRouteMeta } from "../src/marvis/route-meta.mjs"

// 这组用例锁的是旧 HTTP 路径的行为；Observation 模板入口见 legacy-entry 相关测试
process.env.MARVIS_LEGACY_ENTRY = "0"

for (const name of ["MARVIS_MODEL_LEVEL", "MARVIS_EXPERIMENT_ID", "MARVIS_LOGIN_APPID"]) {
  delete process.env[name]
}

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"
const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: {
    openid: "fedcba9876543210fedcba9876543210",
    guid: "0".repeat(32),
    loginType: "1",
  },
})
const AUTH2 = Object.freeze({
  access: "mv_test_offline_only_2",
  uid: "abcdef0123456789abcdef0123456789",
  metadata: {
    openid: "1234567890abcdef1234567890abcdef",
    guid: "1".repeat(32),
    loginType: "1",
  },
})

function stubFetch(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(input, init ?? {})
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}

const bodyOf = (model) => JSON.stringify({ model, messages: [{ role: "user", content: "ping" }] })

test("200 响应头学到的档位/实验号：同账号同模型下次带上，403 不学，别的模型/账号不继承", async () => {
  resetRouteMeta()
  let mode = "ok"
  const s = stubFetch(() => {
    if (mode === "ok") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "marvis-model-level": "2",
          "marvis-experiment-id": "exp-42",
        },
      })
    }
    if (mode === "clear") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json", "marvis-experiment-id": "" },
      })
    }
    return new Response(JSON.stringify({ code: 4100404, msg: "客户端通用错误:请求被风控拦截" }), {
      status: 403,
      headers: {
        "content-type": "application/json",
        "marvis-model-level": "9",
        "marvis-experiment-id": "exp-bad",
      },
    })
  })
  try {
    // 换凭证生成函数桩成失败：这里只锁 403 响应头不学，别多打 snowflake
    const noRegen = { generate: async () => { throw new Error("offline") } }
    const l = await loaderHook({}, {}, noRegen)(async () => AUTH)
    const l2 = await loaderHook({}, {}, noRegen)(async () => AUTH2)
    const call = (loader, model) => loader.fetch(CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyOf(model),
    })

    assert.equal((await call(l, "learn-slot")).status, 200)
    let h = new Headers(s.calls[0].init.headers)
    assert.equal(h.has("Marvis-Model-Level"), false, "还没学到时不带")
    assert.equal(h.has("Marvis-Experiment-Id"), false, "还没学到时不带")
    assert.equal(h.get("Ual-Access-Login-Appid"), "102033112", "登录 AppID 始终默认带")

    assert.equal((await call(l, "learn-slot")).status, 200)
    h = new Headers(s.calls[1].init.headers)
    assert.equal(h.get("Marvis-Model-Level"), "2")
    assert.equal(h.get("Marvis-Experiment-Id"), "exp-42")

    mode = "fail"
    assert.equal((await call(l, "learn-slot")).status, 403)
    mode = "ok"
    assert.equal((await call(l, "learn-slot")).status, 200)
    h = new Headers(s.calls[3].init.headers)
    assert.equal(h.get("Marvis-Model-Level"), "2", "403 响应头不学，旧值保持")
    assert.equal(h.get("Marvis-Experiment-Id"), "exp-42")

    assert.equal((await call(l, "other-slot")).status, 200)
    h = new Headers(s.calls[4].init.headers)
    assert.equal(h.has("Marvis-Model-Level"), false, "别的模型不继承")
    assert.equal(h.has("Marvis-Experiment-Id"), false)

    assert.equal((await call(l2, "learn-slot")).status, 200)
    h = new Headers(s.calls[5].init.headers)
    assert.equal(h.has("Marvis-Model-Level"), false, "别的账号不继承")
    assert.equal(h.has("Marvis-Experiment-Id"), false)

    mode = "clear"
    assert.equal((await call(l, "learn-slot")).status, 200)
    assert.equal((await call(l, "learn-slot")).status, 200)
    h = new Headers(s.calls[7].init.headers)
    assert.equal(h.has("Marvis-Experiment-Id"), false, "响应显式回空值就清掉实验号")
    assert.equal(h.get("Marvis-Model-Level"), "2", "缺席的头保留旧值")
  } finally {
    s.restore()
    resetRouteMeta()
  }
})
