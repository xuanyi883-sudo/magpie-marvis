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
