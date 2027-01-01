// OpenAI 请求体参数形状归一 —— 上游只认 OpenAI 的子集，校验严格。
//
// 下面几种是客户端合法、上游会拒的写法，转发前就地归一（不改其它字段）：
//   · `role: "developer"` —— OpenAI 新版 system 的别名，上游回 400 invalid parameter
//   · 同时传 `max_tokens` 与 `max_completion_tokens` —— 上游只认 max_tokens
//   · 驼峰 `reasoningEffort` —— 统一成 `reasoning_effort`
//   · `stream_options` —— 2027-01-01 起上游见到它会直接回 403 4100404 风控
//     （社区同日实测；magpie 每个请求体都带它）。代价是流式响应不再带 usage 帧。

/**
 * @param {any} body JSON.parse 后的请求体
 * @returns {any} 有改动时返回新对象；没改动返回原对象（调用方靠引用判「有没有改」）
 */
export function normalizeParams(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let out = body
  let changed = false

  if (Array.isArray(out.messages)) {
    let messagesChanged = false
    const messages = out.messages.map((message) => {
      if (!message || typeof message !== "object" || message.role !== "developer") return message
      messagesChanged = true
      return { ...message, role: "system" }
    })
    if (messagesChanged) {
      out = { ...out, messages }
      changed = true
    }
  }

  if (Object.prototype.hasOwnProperty.call(out, "max_completion_tokens")) {
    const next = { ...out }
    if (next.max_tokens == null && next.max_completion_tokens != null) {
      next.max_tokens = next.max_completion_tokens
    }
    delete next.max_completion_tokens
    out = next
    changed = true
  }

  if (Object.prototype.hasOwnProperty.call(out, "stream_options")) {
    const next = { ...out }
    delete next.stream_options
    out = next
    changed = true
  }

  if (Object.prototype.hasOwnProperty.call(out, "reasoningEffort")) {
    const next = { ...out }
    if (next.reasoning_effort == null && next.reasoningEffort != null) {
      next.reasoning_effort = next.reasoningEffort
    }
    delete next.reasoningEffort
    out = next
    changed = true
  }

  return changed ? out : body
}
