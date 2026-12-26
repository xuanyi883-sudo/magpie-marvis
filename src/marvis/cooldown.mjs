// 设备级 4100404 风控冷却。
// 上游按设备判定风控，同一 guid 的多个账号共享冷却。
// 冷却期内直接本地返回 403 risk_blocked，不再向任何上游发请求。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

export const DEFAULT_COOLDOWN_MS = 10 * 60_000
const MAX_COOLDOWN_MS = 120 * 60_000
/** 退避轮次保留窗口：冷却到期后 2 小时内再撞风控不从头算，直接进下一档 */
const RETENTION_MS = 2 * 60 * 60_000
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

/**
 * 冷却键。**上游按 qimei36 设备指纹判 4100404**，同一台机器的所有账号共用一枚，
 * 所以只要拿得到真指纹就一律按 `qimei:` 记 —— 多账号共享同一条冷却，
 * 一个账号冷却到期就放行、其余账号接着撞风控把封禁顶长的循环由此断掉。
 * 没有指纹时才退回按 guid 记（仅供老测试 / 拿不到指纹的场景）。
 */
export function deviceKey(guid, qimei36) {
  const q = String(qimei36 ?? "").trim()
  if (q && /^[0-9a-f]{36}$/i.test(q)) return `qimei:${q.toLowerCase()}`
  const g = String(guid ?? "").trim()
  if (g) return `device:${g}`
  return "device:unknown"
}

export function cooldownRemainingMs(guid, qimei36, now = Date.now()) {
  if (String(process.env.MARVIS_COOLDOWN_DISABLE ?? "").trim() === "1") return 0
  const state = readState()
  const key = deviceKey(guid, qimei36)
  const entry = state[key]
  if (!entry || typeof entry !== "object") return 0
  // 超过保留窗口的条目清掉，让退避轮次重新从 10 分钟起算
  if (Number(entry.until) + RETENTION_MS <= now) {
    delete state[key]
    writeState(state)
    return 0
  }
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
  // `round` = 已经完整走完几轮冷却；只在保留窗口（until + 2 小时）内有效。
  const retained = Number(prev.until) + RETENTION_MS > now
  const round = retained && Number.isInteger(prev.round) && prev.round >= 0 ? prev.round : 0
  const active = Number(prev.until) > now
  // 冷却期内的重复命中：不延长、不改轮次（并发请求撞上同一次风控不该把冷却越拖越长）。
  const nextRound = active ? round : Math.min(round + 1, BACKOFF_MS.length - 1)
  // ⚠ 时长按**当前轮次**取，不是按下一轮取 —— 否则第一次就用 BACKOFF[1]（20 分钟），
  //   BACKOFF[0]（10 分钟）永远用不上，README 写的「首次 10 分钟」与实际不符。
  const duration = active ? DEFAULT_COOLDOWN_MS : BACKOFF_MS[Math.min(round, BACKOFF_MS.length - 1)]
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

/**
 * 设备级请求闸门：同一进程里所有账号共享，把发往上游的请求串行化并留间隔。
 *
 * 为什么需要：上游按 qimei36 判 4100404，而 magpie 的「测试全部模型」会在同一毫秒
 * 并发打 8 个模型（2026-12-25 22:31:21 实测 8 发 / 0.267 秒）。冷却检查在并发时
 * 全部读到「未冷却」，于是 8 发一起出网，第一发撞风控就把设备重新封上。
 * 串行 + 间隔把瞬时突发压成平稳流量，配合宿主 maxRPM=20 防止再次触发设备级风控。
 */
export function createDeviceGate(minIntervalMs = 1000) {
  let tail = 0
  let chain = Promise.resolve()
  return function schedule(fn) {
    const run = chain.then(async () => {
      const wait = tail + minIntervalMs - Date.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      tail = Date.now()
      return fn()
    })
    chain = run.catch(() => {})
    return run
  }
}
