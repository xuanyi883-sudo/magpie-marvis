// 设备级发起点闸门（原来的本地 4100404 暂停功能已按用户要求移除）。
//
// 同一进程里所有账号共享一道闸门，把发往上游的请求串行化并保留约 1 秒间隔，
// 避免 magpie「测试全部模型」这类瞬时并发同时出网。
// 闸门只占住「发起点」这一刻，不包住完整响应 —— 非流式请求可能等几十秒，
// 包住整个 fetch 会让所有账号队头阻塞。

/**
 * 设备级发起点闸门。
 *
 * @param {number} [minIntervalMs] 相邻发起点最小间隔（默认 1000ms）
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

// ── 4100404 自动换机器凭证的次数限制（学 pigman18/magpie-marvis）──────────────
//
// 10 分钟内最多自动申请 3 枚新 qimei36；重试成功后计数清零。
// 只在进程内记（重启即清零），不落盘。

const REGEN_WINDOW_MS = 10 * 60_000
const REGEN_MAX = 3
/** @type {Map<string, { windowStart: number, count: number }>} */
const regenWindows = new Map()

function regenWindowMs() {
  const v = Number(process.env.MARVIS_REGEN_WINDOW_MS)
  return Number.isFinite(v) && v > 0 ? v : REGEN_WINDOW_MS
}

/** 窗口内允许自动申请的枚数（MARVIS_REGEN_MAX 可覆盖，测试用） */
export function regenMax() {
  const v = Number(process.env.MARVIS_REGEN_MAX)
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : REGEN_MAX
}

export function regenCount(key, now = Date.now()) {
  const e = regenWindows.get(key)
  if (!e || now - e.windowStart >= regenWindowMs()) return 0
  return e.count
}

export function recordRegen(key, now = Date.now()) {
  const e = regenWindows.get(key)
  const cur = e && now - e.windowStart < regenWindowMs() ? e : { windowStart: now, count: 0 }
  cur.count += 1
  regenWindows.set(key, cur)
  return cur.count
}

export function clearRegen(key) {
  regenWindows.delete(key)
}

/** 测试用：清空自动申请计数 */
export function resetRegen() {
  regenWindows.clear()
}
