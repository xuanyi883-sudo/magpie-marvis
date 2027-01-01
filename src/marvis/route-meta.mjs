// Marvis-Model-Level / Marvis-Experiment-Id —— 从上游响应头学到的路由元信息
//
// 官方客户端在发起模型请求前先问路由服务，拿到 model_level / experiment_id 才写进
// 请求头 `Marvis-Model-Level` / `Marvis-Experiment-Id`；拿不到就不带，绝不编值。
// 插件没有可用的路由服务，退而求其次：模型网关的 200 响应头会回传服务端实际使用的
// `marvis-model-level`（以及 `marvis-experiment-id`），从响应里学到真值后，下次
// **同一账号、同一模型**请求原样带回。
//
// ⚠ 按账号 + 模型槽位分开存：宿主同进程跑所有账号（AGENTS 坑 16），档位 / 实验号
//   可能随账号或模型不同，不能把 A 的值套到 B 上。
// ⚠ 响应显式回了空值（头存在但为空）时清掉那一项；头整个缺席才保留旧值。
// ⚠ 只存进程内存，不落盘；重启后等下一次响应重新学。

/** @type {Map<string, { modelLevel: string, experimentId: string }>} */
const learned = new Map()

const clean = (value) => String(value ?? "").trim().slice(0, 128)
const keyOf = (account, model) => `${String(account ?? "")}\u0000${String(model ?? "")}`

/**
 * 从上游响应头记下服务端给的档位 / 实验号。
 * 头缺席保留旧值；头存在但为空串则清掉那一项；两项都空就删掉这条记录。
 *
 * @param {string} account 账号标识（openid）
 * @param {string} model 本次请求的模型槽位
 * @param {Headers | undefined | null} headers 上游响应头
 */
export function rememberRouteMeta(account, model, headers) {
  if (!String(model ?? "") || !headers || typeof headers.get !== "function") return
  const key = keyOf(account, model)
  const prev = learned.get(key) ?? { modelLevel: "", experimentId: "" }
  const rawLevel = headers.get("marvis-model-level")
  const rawExperiment = headers.get("marvis-experiment-id")
  if (rawLevel === null && rawExperiment === null) return
  const modelLevel = rawLevel === null ? prev.modelLevel : clean(rawLevel)
  const experimentId = rawExperiment === null ? prev.experimentId : clean(rawExperiment)
  if (!modelLevel && !experimentId) learned.delete(key)
  else learned.set(key, { modelLevel, experimentId })
}

/**
 * 某个账号的某个模型槽位当前学到的值（没学到都是空串）。
 *
 * @param {string} account
 * @param {string} model
 * @returns {{ modelLevel: string, experimentId: string }}
 */
export function learnedRouteMeta(account, model) {
  return { ...(learned.get(keyOf(account, model)) ?? { modelLevel: "", experimentId: "" }) }
}

/** 测试用：清空学到的值 */
export function resetRouteMeta() {
  learned.clear()
}
