// 设备级 4100404 风控冷却。
// 上游按设备判定风控，同一 guid 的多个账号共享冷却。
// 冷却期内直接本地返回 403 risk_blocked，不再向任何上游发请求。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

export const DEFAULT_COOLDOWN_MS = 10 * 60_000
const MAX_COOLDOWN_MS = 120 * 60_000
const BACKOFF_MS = [10, 20, 40, 80, 120].map((m) => m * 60_000)

function stateFile() {
  return String(process.env.MARVIS_COOLDOWN_FILE ?? "").trim() ||
    join(tmpdir(), process.env.NODE_TEST_CONTEXT
      ? `magpie-marvis-risk-cooldown-${process.pid}.json`
      : "magpie-marvis-risk-cooldown.json")
}

function readState() {
  try {
    const parsed = JSON.parse(readFileSync(stateFile(), "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeState(state) {
  try {
    const file = stateFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

export function deviceKey(guid, qimei36) {
  const g = String(guid ?? "").trim()
  if (g) return `device:${g}`
  const q = String(qimei36 ?? "").trim()
  if (q) return `qimei:${q}`
  return "device:unknown"
}

export function cooldownRemainingMs(guid, qimei36, now = Date.now()) {
  if (String(process.env.MARVIS_COOLDOWN_DISABLE ?? "").trim() === "1") return 0
  const entry = readState()[deviceKey(guid, qimei36)]
  if (!entry || typeof entry !== "object") return 0
  const until = Number(entry.until)
  return Number.isFinite(until) && until > now ? until - now : 0
}

export function recordRiskBlock(guid, qimei36, now = Date.now()) {
  if (String(process.env.MARVIS_COOLDOWN_DISABLE ?? "").trim() === "1") {
    return { remainingMs: 0, persisted: true }
  }
  const state = readState()
  const key = deviceKey(guid, qimei36)
  const prev = state[key] && typeof state[key] === "object" ? state[key] : {}
  const round = Number.isInteger(prev.round) && prev.round >= 0 ? prev.round : 0
  const active = Number(prev.until) > now
  const nextRound = active ? round : Math.min(round + 1, BACKOFF_MS.length - 1)
  const duration = active ? DEFAULT_COOLDOWN_MS : BACKOFF_MS[nextRound]
  const until = active ? Number(prev.until) : now + Math.min(duration, MAX_COOLDOWN_MS)
  state[key] = { until, round: nextRound }
  const persisted = writeState(state)
  return { remainingMs: Math.max(0, until - now), persisted }
}

export function clearRiskCooldown(guid, qimei36) {
  const state = readState()
  const key = deviceKey(guid, qimei36)
  if (!(key in state)) return
  delete state[key]
  writeState(state)
}
