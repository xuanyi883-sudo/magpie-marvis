// Marvis-Model-Level / Marvis-Experiment-Id —— 从上游响应头学到的路由元信息
//
// 官方客户端在发起模型请求前先问路由服务，拿到 model_level / experiment_id 才写进
// 请求头 `Marvis-Model-Level` / `Marvis-Experiment-Id`；拿不到就不带，绝不编值。
// 插件没有可用的路由服务，退而求其次：模型网关的 200 响应头会回传服务端实际使用的
// `marvis-model-level`（以及 `marvis-experiment-id`），从响应里学到真值后，下次
// **同一模型**请求原样带回。
//
// ⚠ 按模型槽位分开存：档位可能随模型不同，不能把 A 模型的档位套到 B 模型上。
// ⚠ 只存进程内存，不落盘；重启后等下一次响应重新学。

/** @type {Map<string, { modelLevel: string, experimentId: string }>} */
const learned = new Map()

const clean = (value) => String(value ?? "").trim().slice(0, 128)

/**
 * 从上游响应头记下服务端给的档位 / 实验号；只认成功响应，拿不到就不动旧值。
 *
 * @param {string} model 本次请求的模型槽位
 * @param {Headers | undefined | null} headers 上游响应头
 */
export function rememberRouteMeta(model, headers) {
  const key = String(model ?? "")
  if (!key || !headers || typeof headers.get !== "function") return
  const modelLevel = clean(headers.get("marvis-model-level"))
  const experimentId = clean(headers.get("marvis-experiment-id"))
  if (!modelLevel && !experimentId) return
  const prev = learned.get(key) ?? { modelLevel: "", experimentId: "" }
  learned.set(key, {
    modelLevel: modelLevel || prev.modelLevel,
    experimentId: experimentId || prev.experimentId,
  })
}

/**
 * 某个模型槽位当前学到的值（没学到都是空串）。
 *
 * @param {string} model
 * @returns {{ modelLevel: string, experimentId: string }}
 */
export function learnedRouteMeta(model) {
  return { ...(learned.get(String(model ?? "")) ?? { modelLevel: "", experimentId: "" }) }
}

/** 测试用：清空学到的值 */
export function resetRouteMeta() {
  learned.clear()
}
