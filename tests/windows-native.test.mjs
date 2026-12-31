// Windows 原生指纹冒烟 —— 只在真实 Windows 上跑（其他平台自动跳过）。
//
// 目的：验证 native/win32/ 的官方 Beacon SDK 四件套在 Windows 上真能加载、
// init 成功、算出 36 位 qimei36 和非空 uskey。
// 注意：Windows 的 qimei 是异步算的（init 后约 1 秒才出值），要等 qimei36Ready()。
// CI 的 windows-native 任务会跑它；macOS 上的 `npm test` 看到的是跳过。

import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

import { qimei36, qimei36Ready, nativeUskey, USKEY_BUS_ID, usingNativeFingerprint, nativeFailReason } from "../src/marvis/fingerprint.mjs"

const skip = process.platform === "win32" ? false : `非 Windows 平台跳过（当前 ${process.platform}）`
const winMod = skip ? null : createRequire(import.meta.url)("../native/win32/beacon_napi.node")

test("Windows 原生 Beacon SDK 能加载并算出 36 位 qimei36", { skip }, async () => {
  assert.equal(usingNativeFingerprint(), true, `原生 SDK 没加载起来：${nativeFailReason()}`)
  const q = await qimei36Ready()
  assert.match(q, /^[0-9a-f]{36}$/, `qimei36 不是 36 位十六进制（长度 ${q.length}）`)
  assert.equal(qimei36(), q, "同一台机器两次调用应得到同一个 qimei36")
})

test("Windows 原生 Beacon SDK 能按官方业务号与字符串 busInfo 签出 uskey", { skip }, async () => {
  await qimei36Ready()
  assert.equal(USKEY_BUS_ID, "7800255")
  const busInfo = "marvisAgentTag=main&marvisScene=agent_chat&model=deepseek-v4.1-flash-official"
  const u = nativeUskey(busInfo)
  assert.ok(u && u !== "null", "SDK 的 getUskey 返回空")
  const direct = String(winMod.getUskey(USKEY_BUS_ID, busInfo) ?? "")
  assert.ok(direct && direct !== "null", "SDK 直接调用返回空")
})
