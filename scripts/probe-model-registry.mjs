#!/usr/bin/env node
// 逐条实测**客户端配置里的模型注册表** —— 那些槽位到底哪些真能用
//
// 这个脚本解决什么问题：
//   官方 Marvis 客户端的 `_internal/CONFIG`（Fernet 加密的 config_defaults.yaml）里
//   有一份**静态模型注册表**（几十条）。插件对外目录只收了其中「实测在跑 + 云端下发」
//   的那几条，注册表里其余的（记忆/压缩/判定/内部工具用的那些）从没被逐个验过。
//   这个脚本把注册表逐条打一遍，告诉你每条：能不能用、实际服务的是哪个模型。
//
// ⚠⚠ 为什么要这么小心（2026-12-23 踩过的坑）：
//   4100404 是**设备级**风控 —— 按 qimei36 判，同一台机器的所有账号一起被封，
//   **官方客户端会跟着一起用不了**。触发条件之一就是「同一枚指纹短时间内打太密」。
//   所以这个脚本：
//     · 只用**一个**账号（不乘以账号数）
//     · 每条之间隔 5 秒（--interval 可调，别调小）
//     · 发之前先读插件自己的设备冷却状态，冷却中就**一个请求都不发**
//     · 撞到 4100404 立刻停，绝不继续打
//
// 用法：
//   node scripts/probe-model-registry.mjs                     # 全部注册表槽位
//   node scripts/probe-model-registry.mjs --slots a,b         # 只测指定的
//   node scripts/probe-model-registry.mjs --interval 8000     # 放慢（更保险）
//   node scripts/probe-model-registry.mjs --json              # 机器可读
//
// 退出码：0 = 全部测完；3 = 撞到风控提前停；1 = 没有可用账号 / 读不到配置

import { randomUUID } from "node:crypto"
import { readFileSync, existsSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { llmHeadersSigned } from "../src/marvis/protocol.mjs"
import { qimei36Ready } from "../src/marvis/fingerprint.mjs"
import { cooldownRemainingMs } from "../src/marvis/cooldown.mjs"

/**
 * 客户端注册表里的槽位（2026-12-23 从官方客户端 1.0.0.10530 的 config_defaults.yaml 解出）。
 *
 * ⚠ 只收**能当聊天模型用**的条目；下面几个是内部用的，不测：
 *   · profile-request-placeholder / local_model / warmup_model —— 占位与本地模板
 *   · default / memory-default / ark_* / memory-* / observation-compress-model
 *     · hy3-preview-agent-real —— 客户端内部判定/记忆用，走的是专用流程
 *   · claude-opus-4-6-thinking —— 与 claude-opus-4-6 同模型，只是多一个 thinking 参数
 */
const REGISTRY_SLOTS = [
  "main-auto",
  "app-auto",
  "file-auto",
  "computer-auto",
  "browser-auto",
  "deepseek-v4-pro-external",
  "hy3-preview-agent",
  "hunyuan-2.0-instruct-20251111",
  "kimi-k2.5",
  "claude-sonnet-4-6",
  "claude-opus-4-6",
  "gpt-5.4",
  "hunyuan-turbos-vision",
  "venus-vision-llm",
  "glm-5v-turbo",
  "grounder-model",
  "record-model",
  "qwen-memory-compression-int8",
  "memory-episode-rewrite",
  "memory-episode-filing",
  "memory-episode-content",
  "observation-compress-model",
]

const DEFAULT_INTERVAL_MS = 5_000
const TIMEOUT_MS = 45_000

function parseArgs(argv) {
  const out = { slots: REGISTRY_SLOTS, json: false, intervalMs: DEFAULT_INTERVAL_MS }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--json") out.json = true
    else if (a === "--interval") out.intervalMs = Number(argv[++i] ?? DEFAULT_INTERVAL_MS)
    else if (a.startsWith("--interval=")) out.intervalMs = Number(a.slice(11))
    else if (a === "--slots") out.slots = String(argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    else if (a.startsWith("--slots=")) out.slots = a.slice(8).split(",").map((s) => s.trim()).filter(Boolean)
    else if (a === "-h" || a === "--help") {
      console.log("用法: node scripts/probe-model-registry.mjs [--slots a,b] [--interval 5000] [--json]")
      console.log("  --interval  每条之间的毫秒间隔（默认 5000；别调小，会触发设备级风控）")
      process.exit(0)
    }
  }
  if (out.slots.length === 0) out.slots = REGISTRY_SLOTS
  if (!Number.isFinite(out.intervalMs) || out.intervalMs < 0) out.intervalMs = DEFAULT_INTERVAL_MS
  return out
}

/** magpie 的配置目录：优先 MAGPIE_CONFIG，其次 ~/.config/magpie */
function configDir() {
  return process.env.MAGPIE_CONFIG || join(homedir(), ".config", "magpie")
}

/** 读出本机所有 marvis 账号（只读） */
function accounts() {
  const file = join(configDir(), "plugin-auth.json")
  if (!existsSync(file)) return { file, list: [] }
  let json = null
  try {
    json = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return { file, list: [] }
  }
  const list = []
  for (const [key, v] of Object.entries(json ?? {})) {
    if (!(key === "marvis" || key.startsWith("marvis#")) || !v || typeof v !== "object") continue
    const meta = v.metadata ?? {}
    list.push({
      key,
      accountId: v.accountId || meta.nickname || key,
      acct: { openid: meta.openid, accessToken: v.access, guid: meta.guid, loginType: meta.loginType },
    })
  }
  return { file, list }
}

/** 打一次上游，从**流式首帧**里读实际服务的模型名 */
async function servedModel(acct, slot, qimei) {
  const res = await fetch("https://yybadaccess.3g.qq.com/v1/chat/completions", {
    method: "POST",
    headers: llmHeadersSigned(acct, {
      scene: "agent_chat",
      agentTag: "main",
      conversationId: randomUUID(),
      responseId: randomUUID(),
      nonce: randomUUID(),
      model: slot,
      qimei36: qimei,
    }),
    body: JSON.stringify({
      model: slot,
      stream: true,
      max_tokens: 8,
      messages: [{ role: "user", content: "hi" }],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) {
    return { status: res.status, served: null, error: (await res.text()).replace(/\s+/g, " ").slice(0, 140) }
  }
  const actual = res.headers.get("marvis-actual-model") || ""
  const reader = res.body?.getReader()
  const decoder = new TextDecoder()
  let text = ""
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
      if (/"model"\s*:/.test(text)) break
    }
  } finally {
    await reader?.cancel().catch(() => {})
  }
  const served = actual || (/"model"\s*:\s*"([^"]+)"/.exec(text) ?? [])[1] || null
  return { status: res.status, served, error: null }
}

const args = parseArgs(process.argv.slice(2))
const { file, list } = accounts()

if (list.length === 0) {
  console.error(`没有找到 marvis 账号：${file}`)
  console.error("先在 magpie 里登录一个账号，或用 MAGPIE_CONFIG 指向配置目录。")
  process.exit(1)
}

// ⚠ 只用**一个**账号：注册表有二十多条，乘以账号数就是几十发密集请求 —— 那正是
//   把设备打进 4100404 的做法。哪个账号被冷却了就换下一个。
let picked = null
for (const a of list) {
  const remaining = cooldownRemainingMs(a.acct.guid, a.acct.openid)
  if (remaining > 0) {
    console.error(`⏸ ${a.accountId}：设备冷却中（约 ${Math.ceil(remaining / 60_000)} 分钟后解禁），换下一个`)
    continue
  }
  picked = a
  break
}
if (!picked) {
  console.error("所有账号都在 4100404 冷却里 —— 现在发任何请求都会让封禁更久。等冷却过去再来。")
  process.exit(3)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const qimei = await qimei36Ready()
if (!/^[0-9a-f]{36}$/.test(qimei)) {
  console.error(`拿不到真指纹（${qimei || "空"}）。请检查 native/ 里的 Beacon SDK 或配置文件。`)
  process.exit(1)
}

if (!args.json) {
  console.log(`\n注册表逐条实测 · 账号「${picked.accountId}」· 间隔 ${args.intervalMs}ms · 共 ${args.slots.length} 条\n`)
}

const rows = []
let riskBlocked = false
for (const slot of args.slots) {
  const t0 = Date.now()
  let r
  try {
    r = await servedModel(picked.acct, slot, qimei)
  } catch (err) {
    r = { status: 0, served: null, error: String(err?.message ?? err).slice(0, 140) }
  }
  const row = { slot, status: r.status, served: r.served, error: r.error, ms: Date.now() - t0 }
  rows.push(row)
  if (!args.json) {
    const mark = r.status === 200 ? "✅" : r.status === 403 && /4100404/.test(r.error ?? "") ? "⛔" : "❌"
    console.log(`${mark} ${slot.padEnd(34)} ${String(r.status).padEnd(4)} ${r.served ?? ""} ${r.error ?? ""}`)
  }
  // 撞到设备级风控就**立刻停**：再打只会把封禁拖得更久，官方客户端也一起被封。
  if (r.status === 403 && /4100404|风控拦截/.test(r.error ?? "")) {
    riskBlocked = true
    break
  }
  if (args.intervalMs > 0) await sleep(args.intervalMs)
}

const summary = {
  account: picked.accountId,
  total: args.slots.length,
  probed: rows.length,
  ok: rows.filter((r) => r.status === 200).map((r) => r.slot),
  failed: rows.filter((r) => r.status !== 200).map((r) => ({ slot: r.slot, status: r.status, error: r.error })),
  riskBlocked,
  rows,
}

if (args.json) {
  console.log(JSON.stringify(summary, null, 2))
} else {
  console.log()
  if (riskBlocked) {
    console.log("⛔ 撞到 4100404（设备级风控）—— 已立刻停止。等冷却过去再来，别继续打。")
  }
  console.log(`✅ 能用 ${summary.ok.length} 条：${summary.ok.join("、") || "（无）"}`)
  console.log(`❌ 不能用 ${summary.failed.length} 条`)
  for (const f of summary.failed) console.log(`   ${f.slot} → HTTP ${f.status} ${f.error ?? ""}`)
  console.log()
}

process.exit(riskBlocked ? 3 : 0)
