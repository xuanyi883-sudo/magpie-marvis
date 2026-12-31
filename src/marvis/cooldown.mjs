// 设备级 4100404 风控冷却。
// 上游按 qimei36 设备指纹判 4100404，同一台机器的所有账号共用一枚，
// 所以冷却按真指纹记，命中后所有账号共享；冷却期内本地直接返回 403 risk_blocked。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

/**
 * 本地突发吸收窗口：2 分钟，固定、不升级。
 *
 * 2026-12-29 16:15 命中 4100404 后，本机停了 20 小时 40 分钟没有 marvis 流量，
 * 12-30 12:56 第一发仍然拿到真实上游 4100404。可见上游封禁以小时/天计，
 * 旧的 10→20→40→80→120 分钟退避拦不住它，只会在每个到期点再发一发、
 * 把退避轮次往上顶（用户看到的「恢复后仍被锁死」）。
 *
 * 2 分钟只用来吸收 magpie 命中 403 后的几秒重试与「测试全部模型」的连续探测，
 * 同时保证上游真放行后最多只被本地挡 2 分钟。设备级防放大靠
 * 本地冷却（暂停期内宿主跨账号重试全部本地拒绝、零出网）+ 串行闸门
 * （createDeviceGate），不靠长时间本地锁；403 本身不会让宿主停止重试。
 */
export const DEFAULT_COOLDOWN_MS = 2 * 60_000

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

/**
 * 旧的 10~120 分钟退避残留：升级后截断并**写回**状态文件。
 * 只截断返回值不写回会让 recordRiskBlock 读到旧长 until，每次调用都刷新 2 分钟，变成滚动锁。
 */
function migrateEntry(state, key, now) {
  const entry = state[key]
  if (!entry || typeof entry !== "object") return 0
  const until = Number(entry.until)
  if (!Number.isFinite(until) || until <= now || "round" in entry || until > now + DEFAULT_COOLDOWN_MS) {
    delete state[key]
    writeState(state)
    return 0
  }
  return until - now
}

export function cooldownRemainingMs(guid, qimei36, now = Date.now()) {
  if (String(process.env.MARVIS_COOLDOWN_DISABLE ?? "").trim() === "1") return 0
  const state = readState()
  const key = deviceKey(guid, qimei36)
  return migrateEntry(state, key, now)
}

export function recordRiskBlock(guid, qimei36, now = Date.now()) {
  if (String(process.env.MARVIS_COOLDOWN_DISABLE ?? "").trim() === "1") {
    return { remainingMs: 0, persisted: true }
  }
  const state = readState()
  const key = deviceKey(guid, qimei36)
  // 先迁移旧状态：清掉 round 与超长 until，避免把旧长冷却当成「仍在冷却」而反复续锁
  const activeMs = migrateEntry(state, key, now)
  const until = activeMs > 0 ? now + activeMs : now + DEFAULT_COOLDOWN_MS
  state[key] = { until }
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
 * 串行 + 间隔把瞬时突发压成平稳流量，配合宿主限流防止再次触发设备级风控。
 *
 * 模块级单例：所有 loaderHook 实例、所有账号共用同一道闸门，避免多 loader
 * 各自建闸门导致同一设备同时出网。
 */
/**
 * 设备级发起点闸门。
 *
 * `acquire()` 拿到释放函数就立即放行后续排队，只占住「发起点」这一刻，
 * 不包住完整 fetch —— 非流式请求可能等几十秒，包住全响应会让所有账号队头阻塞。
 * 相邻发起点仍至少隔 `minIntervalMs`，足以压住「测试全部模型」的同瞬并发。
 */
export function createDeviceGate(minIntervalMs = 1000) {
  let tail = 0
  let chain = Promise.resolve()
  return {
    async acquire() {
      const run = chain.then(async () => {
        const wait = tail + minIntervalMs - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        tail = Date.now()
        let released = false
        return () => {
          if (released) return
          released = true
          chain = chain.catch(() => {})
        }
      })
      chain = run.catch(() => {})
      return run
    },
  }
}

/** 进程内所有账号、所有模型共享的一道发起点闸门 */
export const deviceGate = createDeviceGate()
