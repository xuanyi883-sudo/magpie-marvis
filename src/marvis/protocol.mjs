// Marvis 上游协议 —— 请求头与签名
//
// 两个上游，两套鉴权，**不能混**：
//   /v1/chat/completions  模型网关 → 只要 Ual-Access-Openid/Access-Token/Login-Type/Guid
//                                       + Ual-Access-MarvisExt（uskey 指纹）。**不要**签名。
//   /v3/*                 业务接口 → 要 md5(query + timestamp + accessKey + nonce) 签名。
//
// 把签名头加到模型网关上是**错**的：会从 403 风控变成 401 登录态过期（实测）。
//
// ⚠ 模型网关的 UA 必须是 `AsyncOpenAI/Python 2.32.0`（Marvis agent 自己的）。
//   换成浏览器 UA 或 magpie 自己的 UA 都会被风控拦（4100404）。

import { createHash, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { release as osRelease } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { ACCESS_KEY, BUSINESS_ID, CLIENT, BROWSER_UA, BASE } from "../context.mjs"
import { nativeUskey, qimei36, USKEY_BUS_ID } from "./fingerprint.mjs"
import { mintOfficialUskey } from "./official-uskey.mjs"
import { mintUskeyV2 } from "./uskey-v2.mjs"
import { deriveDev18 } from "./uskey.mjs"
import { activeKeysPath } from "./native-updater.mjs"
import { installedClientVersions } from "./client-version.mjs"
import { learnedRouteMeta } from "./route-meta.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))

/** 聊天请求形状对齐 Marvis 1.60.3218 Mac 客户端观察值 */
const CHAT_SCENE = "agent_chat"
const CHAT_AGENT_TAG = "main"
const CHAT_LOGIN_TYPE = "6"
const CHAT_REQ_SCENE = 0

/** 官方引擎内嵌配置 `yybadaccess.login_appid`（biz_id 同为 marvis_client） */
const DEFAULT_LOGIN_APPID = "102033112"

/** X-Stainless-Arch 用真实芯片架构，不能再在 arm64 mac 上报 amd64 */
function stainlessArchOf(arch) {
  if (arch === "arm64") return "arm64"
  if (arch === "x64") return "x64"
  return `other:${arch}`
}

/**
 * 平台协议常量。macOS 的 appKey / 版本号来自官方 Marvis 1.60.3218 安装包；env 可覆盖。
 *
 * ⚠ 平台画像必须自洽（2026-12-31 4100404 排查）：
 *   · MarvisExt.clientPlatform 与 X-Stainless-OS 同源（mac 都是 Darwin，Windows 都是 Windows）；
 *   · osVersion 取自真实系统（mac 是 `Darwin-<内核版本>`，来自 os.release()）；
 *   · X-Stainless-Arch 在 mac 上与真实芯片架构一致。
 *   官方 mac 主聊天请求由安装包外的进程拼装，精确字面量未能静态确认；
 *   这里只消除「一边报 Darwin 一边报 Windows」的自相矛盾，不宣称单独治好 4100404。
 * Windows 版本号沿用现有值（没有本次 Mac 安装包证据可替换），Windows 画像保持原样。
 */
const PROTOCOL = process.platform === "darwin" ? {
  appKey: "0MAC06Y3ZMNM1MH4",
  clientVersion: "1.60.3218",
  platformVersion: "1.60.3218",
  clientPlatform: "Darwin",
  osVersion: `Darwin-${osRelease()}`,
  stainlessOS: "Darwin",
  stainlessArch: stainlessArchOf(process.arch),
} : {
  appKey: "0WIN06Y06DKV1IUQ",
  // Windows 版本对齐 pigman18 2026-12-25 实测：Application 1.60.3800.108 /
  // MarvisAgent 1.60.3800.870；实际随本机客户端日志与安装目录再动态覆盖。
  clientVersion: "1.60.3800.870",
  platformVersion: "1.60.3800.92",
  clientPlatform: "Windows",
  osVersion: "Windows-10-10.0.26200",
  stainlessOS: "Windows",
  stainlessArch: "other:amd64",
}

/**
 * 官方安装包同步过来的常量（`scripts/install-native.sh` 写的 native/keys.json）。
 *
 * ⚠ 官方 Marvis 升级后 appKey 和版本号都会变。重跑一次 install-native.sh 就同步过来了，
 *   不用改代码。文件不存在时退回上面的内置默认值。
 */
function installedKeys() {
  try {
    const file = activeKeysPath()
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object") return {}
    // Windows 用户用 native/win32/keys.json 里的值；macOS 用顶层
    const platformKeys = process.platform === "win32" ? (parsed.win32 ?? {}) : parsed
    return platformKeys
  } catch {
    return {}
  }
}

function envOr(name, fallback) {
  const value = process.env[name]
  return value ? String(value) : fallback
}

let cachedInstalled = null

export function protocolConfig() {
  const keys = installedKeys()
  // 本机客户端实测版本优先于 keys.json 里的默认值；环境变量最高优先。
  if (!cachedInstalled) cachedInstalled = installedClientVersions()
  return {
    ...PROTOCOL,
    appKey: envOr("MARVIS_QIMEI_APPKEY", keys.appKey ?? PROTOCOL.appKey),
    clientVersion: envOr(
      "MARVIS_CLIENT_VERSION",
      cachedInstalled.clientVersion || keys.clientVersion || PROTOCOL.clientVersion,
    ),
    platformVersion: envOr(
      "MARVIS_PLATFORM_VERSION",
      cachedInstalled.platformVersion || keys.platformVersion || PROTOCOL.platformVersion,
    ),
    osVersion: envOr("MARVIS_OS_VERSION", PROTOCOL.osVersion),
  }
}

/**
 * 模型网关要求的 `Ual-Access-MarvisExt` 值。
 *
 * 字段顺序按 MarvisHost 里观察到的字段表固定：
 *   qimei36 / osVersion / guid / uskey / nonce / reqScene / taskType /
 *   clientVersion / clientPlatform / clientPlatformVersion / isIoa
 *
 * @param {{ guid: string, clientVersion?: string }} acct
 * @param {{ nonce?: string, qimei36?: string, uskey?: string }} [opts]
 * @returns {string} 紧凑 JSON（不能有空格，服务端按原文字符串校验）
 */
export function marvisExt(acct, opts = {}) {
  const qimei = String(opts.qimei36 ?? qimei36() ?? "")
  const cfg = protocolConfig()
  return JSON.stringify({
    ...(qimei ? { qimei36: qimei } : {}),
    osVersion: cfg.osVersion,
    guid: acct.guid ?? "",
    uskey: opts.uskey ?? nativeUskey(`businessId=${BUSINESS_ID}`),
    nonce: String(opts.nonce ?? randomUUID()),
    reqScene: CHAT_REQ_SCENE,
    taskType: "user",
    clientVersion: acct.clientVersion ?? cfg.clientVersion,
    clientPlatform: cfg.clientPlatform,
    clientPlatformVersion: cfg.platformVersion,
    isIoa: false,
  })
}

/**
 * 模型网关的完整请求头。
 *
 * 字段名与字段顺序对齐 Marvis 1.60.3218 Mac 安装包 `MarvisHost` 里观察到的集合：
 *   Ual-Access-Openid / Access-Token / Login-Type / Login-Appid / Requestid / MarvisExt
 *   Marvis-Scene / AgentTag / Conversation-ID / Response-ID / Gateway-Version / Nonce
 *
 * 另外三个官方引擎白名单里存在的头：
 *   · `Ual-Access-Login-Appid`：官方配置 `yybadaccess.login_appid = 102033112`，默认发送，
 *     `MARVIS_LOGIN_APPID` 可覆盖；
 *   · `Marvis-Experiment-Id` / `Marvis-Model-Level`：**有值才发** —— 显式入参、
 *     `MARVIS_EXPERIMENT_ID` / `MARVIS_MODEL_LEVEL`，或从上游 200 响应头学到的同账号同模型值
 *     （见 route-meta.mjs）。没有值就不带，不编默认值。
 *
 * @param {{ openid: string, accessToken: string, guid: string, loginType?: string }} acct
 * @param {{ scene?: string, agentTag?: string, conversationId?: string, responseId?: string,
 *           nonce?: string, ext?: string, model?: string, modelLevel?: string | number,
 *           experimentId?: string }} [opts]
 * @returns {Record<string, string>}
 */
export function llmHeaders(acct, opts = {}) {
  const nonce = String(opts.nonce ?? randomUUID())
  const responseId = String(opts.responseId ?? randomUUID())
  const cfg = protocolConfig()
  const loginAppid = String(process.env.MARVIS_LOGIN_APPID ?? "").trim() || DEFAULT_LOGIN_APPID
  const gatewayVersion = process.env.MARVIS_GATEWAY_VERSION
  const learned = learnedRouteMeta(acct.openid ?? "", opts.model ?? "")
  const modelLevel =
    String(opts.modelLevel ?? process.env.MARVIS_MODEL_LEVEL ?? "").trim() || learned.modelLevel
  const experimentId =
    String(opts.experimentId ?? process.env.MARVIS_EXPERIMENT_ID ?? "").trim() || learned.experimentId
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": CLIENT,
    "X-Stainless-Lang": "python",
    "X-Stainless-Package-Version": "2.32.0",
    "X-Stainless-OS": cfg.stainlessOS,
    "X-Stainless-Arch": cfg.stainlessArch,
    "X-Stainless-Runtime": "CPython",
    "X-Stainless-Runtime-Version": "3.11.9",
    "X-Stainless-Async": "async:asyncio",
    "X-Stainless-Raw-Response": "true",
    Authorization: "Bearer placeholder",
    "Ual-Access-Openid": acct.openid,
    "Ual-Access-Access-Token": acct.accessToken,
    "Ual-Access-Login-Type": CHAT_LOGIN_TYPE,
    "Ual-Access-Login-Appid": loginAppid,
    "Ual-Access-Guid": acct.guid ?? "",
    "Ual-Access-Requestid": responseId,
    "Marvis-AgentTag": opts.agentTag ?? CHAT_AGENT_TAG,
    "Marvis-Conversation-ID": opts.conversationId ?? "",
    "Marvis-Response-ID": responseId,
    "Marvis-Scene": opts.scene ?? CHAT_SCENE,
    ...(experimentId ? { "Marvis-Experiment-Id": experimentId } : {}),
    ...(modelLevel ? { "Marvis-Model-Level": modelLevel } : {}),
    "Marvis-Nonce": nonce,
    ...(gatewayVersion ? { "Marvis-Gateway-Version": gatewayVersion } : {}),
    "Marvis-Protocol-Version": "1000",
    "X-Device-GUID": acct.guid ?? "",
    "Ual-Access-MarvisExt": opts.ext ?? marvisExt(acct, { nonce }),
  }
}

/**
 * `/v3/*` 业务接口的签名。
 *
 * 逆向自 Marvis 主进程：`md5(query + timestamp + accessKey + nonce)`，
 * accessKey 硬编码在渲染层（`fpzkeTlcGLVP37qiOWd29MyaOqaJYxMi`）。
 * 实测重放真实请求返回 200。
 *
 * @param {string} query 签名原文 —— GET 是查询串（不含 `?`），POST 是 JSON body
 * @param {string} timestamp 毫秒时间戳
 * @param {string} nonce 4 位随机数
 * @returns {string} 32 位小写 hex
 */
export function ualSignature(query, timestamp, nonce) {
  return createHash("md5").update(query + timestamp + ACCESS_KEY + nonce).digest("hex")
}

/**
 * `/v3/*` 业务接口的完整请求头。
 *
 * @param {{ openid: string, accessToken: string, guid: string, loginType?: string }} acct
 * @param {{ query: string, method?: string }} opts
 * @returns {Record<string, string>}
 */
export function businessHeaders(acct, { query, method = "GET" }) {
  const timestamp = String(Date.now())
  const nonce = String(1000 + Math.floor(Math.random() * 9000))
  return {
    Accept: "*/*",
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": BROWSER_UA,
    "Ual-Access-Businessid": BUSINESS_ID,
    "Ual-Access-Timestamp": timestamp,
    "Ual-Access-Nonce": nonce,
    "Ual-Access-Signature": ualSignature(query, timestamp, nonce),
    "Ual-Access-Guid": acct.guid ?? "",
    "Ual-Access-Access-Token": acct.accessToken,
    "Ual-Access-Login-Type": acct.loginType ?? "1",
    "Ual-Access-Openid": acct.openid,
    ...(method === "POST" ? {} : {}),
  }
}

/** 模型网关地址 */
export const CHAT_URL = `${BASE}/v1/chat/completions`


/**
 * 签名版请求头（2026-11-18 上游 uskey 门禁后必需）。
 *
 * 与 llmHeaders() 的区别：uskey 由官方 Beacon SDK 按本次请求的 busInfo 现签，
 * 六字段（对齐官方 MarvisEngine 的模板）与最终请求头/请求体一字不差。nonce /
 * responseId 只生成一次，由调用方透传，保证签名与请求头一致。macOS 与 Windows
 * 走同一个 nativeUskey()。
 *
 * @param {object} acct 账号 { openid, accessToken, guid, loginType }
 * @param {{ scene, agentTag, conversationId, responseId, model, nonce,
 *           qimei36?, clientVersion?, modelLevel?, experimentId? }} ctx 签名上下文
 */
export function llmHeadersSigned(acct, ctx = {}) {
  const openid = String(acct.openid ?? "")
  const agentTag = String(ctx.agentTag ?? CHAT_AGENT_TAG)
  const conversationId = String(ctx.conversationId ?? "")
  const responseId = String(ctx.responseId ?? "")
  const scene = String(ctx.scene ?? CHAT_SCENE)
  const model = String(ctx.model ?? "")
  const nonce = String(ctx.nonce ?? randomUUID())
  if (!model) throw new Error("签名需要请求体里的 model")

  const qimei = String(ctx.qimei36 ?? "")
  if (!/^[0-9a-f]{36}$/.test(qimei)) {
    throw new Error("签名需要真实 qimei36（由官方 Beacon SDK 或配置文件提供）")
  }
  // 对齐官方 MarvisEngine 的 busInfo 形状（6 段，无 marvisConversationID）：
  // marvisAgentTag=main&marvisResponseID=…&marvisScene=…&model=…&nonce=…&originOpenID=…
  const busInfo = [
    "marvisAgentTag=" + agentTag,
    "marvisResponseID=" + responseId,
    "marvisScene=" + scene,
    "model=" + model,
    "nonce=" + nonce,
    "originOpenID=" + openid,
  ].join("&")
  // uskey 必须和这枚 qimei36 配对：
  //   · 本机原生 qimei（Beacon SDK getQimei）→ 官方 SDK 现签（getUskey）；
  //   · 换来的机器凭证（4100404 自动申请 / MARVIS_QIMEI36 / 配置文件）→ 纯 JS 524 uskey，
  //     因为原生 SDK 只会用它自己的硬件 qimei，配不上新凭证。
  const nativeQimei = qimei36().toLowerCase()
  const uskey = nativeQimei && nativeQimei === qimei
    ? nativeUskey(busInfo, USKEY_BUS_ID)
    : mintOfficialUskey(qimei, busInfo, {
        dev18: deriveDev18(openid, qimei),
        appKey: protocolConfig().appKey,
        appVersion: protocolConfig().clientVersion,
      })
  const ext = marvisExt(acct, { nonce, qimei36: qimei, uskey })

  return {
    ...llmHeaders(acct, {
      scene, agentTag, conversationId, responseId, nonce, ext,
      model, modelLevel: ctx.modelLevel, experimentId: ctx.experimentId,
    }),
    "Marvis-AgentTag": agentTag,
    "Marvis-Conversation-ID": conversationId,
    "Marvis-Response-ID": responseId,
    "Marvis-Scene": scene,
    "Marvis-Nonce": nonce,
    "Ual-Access-Requestid": responseId,
    "Ual-Access-MarvisExt": ext,
  }
}


/**
 * 旧 HTTP Observation 模板通道的请求头（2027-01-02 真机实测 200 的那套形状）。
 *
 * 与 llmHeadersSigned 的差别（逐项都是实测出来的）：
 *   · scene 固定 `observation_compressor`，`Marvis-AgentTag` 为空串；
 *   · conversationId / responseId 用 `conv_<32hex>` / `resp_<32hex>`；
 *   · `Ual-Access-MarvisExt` 只有 6 个键：guid / uskey / nonce / reqScene:1 / taskType / clientVersion；
 *   · uskey 用 v2 布局（uskey-v2.mjs），busInfo 不含 marvisAgentTag 段：
 *       marvisConversationID=…&marvisResponseID=…&marvisScene=observation_compressor&model=…&nonce=…&originOpenID=…
 *   · 不带 Marvis-Nonce / Model-Level / Experiment-Id 头。
 *
 * @param {{ openid: string, accessToken: string, guid: string }} acct
 * @param {{ model: string, qimei36: string, conversationId?: string, responseId?: string, nonce?: string }} ctx
 */
export function llmHeadersLegacy(acct, ctx = {}) {
  const model = String(ctx.model ?? "")
  if (!model) throw new Error("Observation 通道需要请求体里的 model")
  const qimei = String(ctx.qimei36 ?? "").trim().toLowerCase()
  if (!/^[0-9a-f]{36}$/.test(qimei)) {
    throw new Error("Observation 通道需要真实 qimei36（由官方 Beacon SDK 或配置文件提供）")
  }
  const openid = String(acct.openid ?? "")
  const nonce = String(ctx.nonce ?? randomUUID())
  const conversationId = String(ctx.conversationId ?? `conv_${randomUUID().replace(/-/g, "")}`)
  const responseId = String(ctx.responseId ?? `resp_${randomUUID().replace(/-/g, "")}`)
  const busInfo = [
    "marvisConversationID=" + conversationId,
    "marvisResponseID=" + responseId,
    "marvisScene=observation_compressor",
    "model=" + model,
    "nonce=" + nonce,
    "originOpenID=" + openid,
  ].join("&")
  const uskey = mintUskeyV2(qimei, busInfo)
  const ext = JSON.stringify({
    guid: acct.guid ?? "",
    uskey,
    nonce,
    reqScene: 1,
    taskType: "user",
    clientVersion: "1.60.3901+155",
  })
  const cfg = protocolConfig()
  const loginAppid = String(process.env.MARVIS_LOGIN_APPID ?? "").trim() || DEFAULT_LOGIN_APPID
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": CLIENT,
    "X-Stainless-Lang": "python",
    "X-Stainless-Package-Version": "2.32.0",
    "X-Stainless-OS": cfg.stainlessOS,
    "X-Stainless-Arch": cfg.stainlessArch,
    "X-Stainless-Runtime": "CPython",
    "X-Stainless-Runtime-Version": "3.11.9",
    "X-Stainless-Async": "async:asyncio",
    "X-Stainless-Raw-Response": "true",
    Authorization: "Bearer placeholder",
    "Ual-Access-Openid": acct.openid,
    "Ual-Access-Access-Token": acct.accessToken,
    "Ual-Access-Login-Type": CHAT_LOGIN_TYPE,
    "Ual-Access-Login-Appid": loginAppid,
    "Ual-Access-Guid": acct.guid ?? "",
    "Ual-Access-Requestid": responseId,
    "Marvis-AgentTag": "",
    "Marvis-Conversation-ID": conversationId,
    "Marvis-Response-ID": responseId,
    "Marvis-Scene": "observation_compressor",
    "Marvis-Protocol-Version": "1000",
    "X-Device-GUID": acct.guid ?? "",
    "Ual-Access-MarvisExt": ext,
  }
}
