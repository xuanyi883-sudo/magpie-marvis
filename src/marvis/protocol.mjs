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
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { mintUskey, deriveQimei36, BUS_ID } from "./uskey.mjs"
import { ACCESS_KEY, BUSINESS_ID, CLIENT, BROWSER_UA, BASE } from "../context.mjs"
import { uskeyOf, qimei36 } from "./fingerprint.mjs"
import { installedClientVersions } from "./client-version.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))

/** 聊天请求形状对齐 Marvis 1.60.3111 Mac 客户端观察值 */
const CHAT_SCENE = "agent_chat"
const CHAT_AGENT_TAG = "main"
const CHAT_LOGIN_TYPE = "6"
const CHAT_REQ_SCENE = 0
const CHAT_CLIENT_PLATFORM = "Windows"

/**
 * 平台协议常量。macOS 的默认值来自官方 Marvis 1.60.3111 安装包；env 可覆盖。
 * Windows 版本号沿用现有值（没有本次 Mac 安装包证据可替换）。
 */
const PROTOCOL = process.platform === "darwin" ? {
  appKey: "0MAC06Y3ZMNM1MH4",
  clientVersion: "1.60.3111",
  platformVersion: "1.60.3111",
  osVersion: "Windows-10-10.0.26200",
  stainlessOS: "Darwin",
} : {
  appKey: "0WIN06Y06DKV1IUQ",
  // Windows 版本对齐 pigman18 2026-12-25 实测：Application 1.60.3800.108 /
  // MarvisAgent 1.60.3800.870；实际随本机客户端日志与安装目录再动态覆盖。
  clientVersion: "1.60.3800.870",
  platformVersion: "1.60.3800.92",
  osVersion: "Windows-10-10.0.26200",
  stainlessOS: "Windows",
}

/**
 * 官方安装包同步过来的常量（`scripts/install-native.sh` 写的 native/keys.json）。
 *
 * ⚠ 官方 Marvis 升级后 appKey 和版本号都会变。重跑一次 install-native.sh 就同步过来了，
 *   不用改代码。文件不存在时退回上面的内置默认值。
 */
function installedKeys() {
  try {
    const file = join(HERE, "..", "..", "native", "keys.json")
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object") return {}
    // macOS 用顶层；Windows / Linux 用 win32 节点（对齐真实 MarvisAgent 协议）
    const platformKeys = process.platform === "darwin" ? parsed : (parsed.win32 ?? parsed)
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
    uskey: opts.uskey ?? uskeyOf(BUSINESS_ID),
    nonce: String(opts.nonce ?? randomUUID()),
    reqScene: CHAT_REQ_SCENE,
    taskType: "user",
    clientVersion: acct.clientVersion ?? cfg.clientVersion,
    clientPlatform: CHAT_CLIENT_PLATFORM,
    clientPlatformVersion: cfg.platformVersion,
    isIoa: false,
  })
}

/**
 * 模型网关的完整请求头。
 *
 * 字段名与字段顺序对齐 Marvis 1.60.3111 Mac 安装包 `MarvisHost` 里观察到的集合：
 *   Ual-Access-Openid / Access-Token / Login-Type / Login-Appid / Requestid / MarvisExt
 *   Marvis-Scene / AgentTag / Conversation-ID / Response-ID / Gateway-Version / Nonce
 *
 * @param {{ openid: string, accessToken: string, guid: string, loginType?: string }} acct
 * @param {{ scene?: string, agentTag?: string, conversationId?: string, responseId?: string,
 *           nonce?: string, ext?: string }} [opts]
 * @returns {Record<string, string>}
 */
export function llmHeaders(acct, opts = {}) {
  const nonce = String(opts.nonce ?? randomUUID())
  const responseId = String(opts.responseId ?? randomUUID())
  const cfg = protocolConfig()
  const loginAppid = process.env.MARVIS_LOGIN_APPID
  const gatewayVersion = process.env.MARVIS_GATEWAY_VERSION
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": CLIENT,
    "X-Stainless-Lang": "python",
    "X-Stainless-Package-Version": "2.32.0",
    "X-Stainless-OS": cfg.stainlessOS,
    "X-Stainless-Arch": "other:amd64",
    "X-Stainless-Runtime": "CPython",
    "X-Stainless-Runtime-Version": "3.11.9",
    "X-Stainless-Async": "async:asyncio",
    "X-Stainless-Raw-Response": "true",
    Authorization: "Bearer placeholder",
    "Ual-Access-Openid": acct.openid,
    "Ual-Access-Access-Token": acct.accessToken,
    "Ual-Access-Login-Type": CHAT_LOGIN_TYPE,
    ...(loginAppid ? { "Ual-Access-Login-Appid": loginAppid } : {}),
    "Ual-Access-Guid": acct.guid ?? "",
    "Ual-Access-Requestid": responseId,
    "Marvis-AgentTag": opts.agentTag ?? CHAT_AGENT_TAG,
    "Marvis-Conversation-ID": opts.conversationId ?? "",
    "Marvis-Response-ID": responseId,
    "Marvis-Scene": opts.scene ?? CHAT_SCENE,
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
 * 与 llmHeaders() 的区别：uskey 按本次请求的 bus_info 现签，七字段与
 * 最终请求头/请求体一字不差。nonce / conversationId / responseId 只生成
 * 一次，由调用方透传，保证签名与请求头一致。
 *
 * @param {object} acct 账号 { openid, accessToken, guid, loginType }
 * @param {{ scene, agentTag, conversationId, responseId, model, nonce,
 *           qimei36?, clientVersion? }} ctx 签名上下文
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

  const accountKey = String(acct.openid ?? acct.guid ?? "")
  const qimei = String(ctx.qimei36 ?? deriveQimei36(accountKey))
  const cfg = protocolConfig()

  const busInfo = [
    "marvisAgentTag=" + agentTag,
    "marvisConversationID=" + conversationId,
    "marvisResponseID=" + responseId,
    "marvisScene=" + scene,
    "model=" + model,
    "nonce=" + nonce,
    "originOpenID=" + openid,
  ].join("&")
  const uskey = mintUskey({ qimei36: qimei, busInfo, busId: BUS_ID, appKey: cfg.appKey })
  console.log(`[marvis] uskey: ${uskey.length} 字符`)
  const ext = marvisExt(acct, { nonce, qimei36: qimei, uskey })

  return {
    ...llmHeaders(acct, { scene, agentTag, conversationId, responseId, nonce, ext }),
    "Marvis-AgentTag": agentTag,
    "Marvis-Conversation-ID": conversationId,
    "Marvis-Response-ID": responseId,
    "Marvis-Scene": scene,
    "Marvis-Nonce": nonce,
    "Ual-Access-Requestid": responseId,
    "Ual-Access-MarvisExt": ext,
  }
}
