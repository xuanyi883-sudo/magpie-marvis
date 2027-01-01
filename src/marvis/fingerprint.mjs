// 设备指纹 —— uskey / qimei36 的来源
//
// 这两个值都是 Marvis 客户端在本地生成的设备标识，随每个请求放进
// `Ual-Access-MarvisExt` 头里。本模块负责给出符合上游格式的值。
//
// 实现分两条路：
//   1. 装了 Marvis 客户端并保留 `native/` 目录时 —— 用客户端自带的 Beacon SDK 现签；
//   2. 否则 —— 按上游要求的格式本地生成。
//
// `native/` 目录是可选的：存在且能加载时优先使用，否则按同样的格式在本地生成。
// 那 4 个文件是与平台相关的二进制，不随本仓库分发。
//
// ⚠ `qimei36` 取不到真值时返回空串，由调用方整个不发该字段 ——
//   这个字段上游要求与设备一致，不适合用占位值冒充。

import { randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { protocolConfig } from "./protocol.mjs"
import { activeNativeDir, activeKeysPath, checkNativeUpdate } from "./native-updater.mjs"

const require = createRequire(import.meta.url)

const HERE = dirname(fileURLToPath(import.meta.url))
/** 插件根目录下的 native/ —— 可选 */
export const NATIVE_DIR = join(HERE, "..", "..", "native")

/** Windows 四个文件一起才工作（beacon_napi.node 靠同目录兄弟 DLL 动态加载） */
const REQUIRED_WIN = ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]
/** Windows 版 SDK 也随仓库分发，放在 native/win32/ 下 */
const WIN32_DIR = join(NATIVE_DIR, "win32")
/** macOS 只带 beacon_napi.node + Frameworks/BeaconAPI_Base.framework，符号链接由安装脚本创建 */
const REQUIRED_MAC = ["beacon_napi.node", "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"]

/**
 * Windows 原生 SDK 的 appVersion —— 沿用旧值（没有官方 Windows 安装包证据可核对）。
 * macOS 用 native/keys.json 里同步过来的版本号：官方 Marvis 升级后重跑
 * scripts/install-native.sh 就同步过来了，不用改代码。
 */
const APP_VERSION_WIN = "1.60.3300.408"

/** uskey 的字节长度 */
export const USKEY_BYTES = 376

/**
 * 官方 uskey 业务号 —— 来自官方 MarvisEngine 配置 `uskey_busi_id: "7800255"`。
 * 旧的本地自签把它错填成 qimei 的 appKey，两个平台都一样。
 */
export const USKEY_BUS_ID = "7800255"

/** 上一次 uskey 是从官方 SDK 出的，还是退回本地自签的（诊断用） */
let uskeySource = "unset"

/** 当前生效的 keys.json（缓存高版本优先，否则内置） */
function keysJson() {
  const platform = process.platform
  try {
    const file = activeKeysPath(platform)
    const parsed = JSON.parse(readFileSync(file, "utf8")) ?? {}
    return platform === "win32" ? (parsed.win32 ?? parsed) : parsed
  } catch {
    return {}
  }
}

/** Windows 的 appVersion —— 本机客户端版本优先，其次 keys.json，最后内置默认 */
function winAppVersion() {
  const installed = protocolConfig().clientVersion
  if (installed && installed !== "1.60.3800.870") return installed
  const v = keysJson().clientVersion
  return typeof v === "string" && v.trim() ? v.trim() : APP_VERSION_WIN
}

/** macOS 的 appVersion —— 从生效的 keys.json 读；没有就用协议层的默认版本 */
function macAppVersion() {
  const v = keysJson().clientVersion
  return typeof v === "string" && v.trim() ? v.trim() : protocolConfig().clientVersion
}

/** @type {{ getUskey: Function, getQimei: Function } | null} */
let beacon = null
let beaconTried = false
/** tryBeacon 失败的原因，供 qimei36Option 报错时带上 —— 静默失败会让用户摸不着头脑 */
let beaconFailReason = ""

/**
 * 尝试加载**可选**的 Beacon SDK。失败不抛、不阻塞 —— 返回 null 即走本地生成。
 * @returns {{ getUskey: Function, getQimei: Function } | null}
 */
function tryBeacon() {
  // 环境变量关闭必须对所有入口生效：qimei36Option() 在开关为 0 时仍会经
  // nativeFailReason() 走到这里，旧实现会在此悄悄加载原生 SDK 并联网上报。
  if (process.env.MARVIS_NATIVE_FINGERPRINT === "0") {
    beaconFailReason = "已通过环境变量 MARVIS_NATIVE_FINGERPRINT=0 禁用原生指纹"
    return null
  }
  if (beaconTried) return beacon
  beaconTried = true
  const isMac = process.platform === "darwin"
  // 缓存里有更高版本就用缓存，否则用随插件分发的自带库。
  const dir = activeNativeDir()
  const required = isMac ? REQUIRED_MAC : REQUIRED_WIN
  try {
    const missing = required.filter((f) => !existsSync(join(dir, f)))
    if (missing.length > 0) {
      beaconFailReason = `native/ 缺文件：${missing.join("、")}`
      return null
    }
    const mod = require(join(dir, "beacon_napi.node"))
    const appVersion = isMac ? macAppVersion() : winAppVersion()
    // protocolConfig().appKey 已按平台读 native/keys.json（mac 顶层 / win32 节点），且 env 可覆盖。
    // 官方 Beacon SDK 在 init 时读环境变量 BEACON_APP_VERSION（init 的 appVersion 参数不生效），
    // 按官方约定设置后 SDK 会自动取到真实版本，无需手工补写。
    if (appVersion) process.env.BEACON_APP_VERSION ||= appVersion
    const initCode = mod.init({ appKey: protocolConfig().appKey, appVersion })
    if (initCode !== 0) {
      beaconFailReason = `Beacon SDK init 失败（返回 ${initCode}）`
      return null
    }
    // Windows 版 SDK 是否读该环境变量未实测，保留 setCommonParams 兜底，确保两平台一致。
    if (typeof mod.setCommonParams === "function" && appVersion) {
      try {
        const r = mod.setCommonParams({ app_version: appVersion })
        if (r && typeof r.catch === "function") r.catch(() => {})
      } catch {
        /* 同步失败不阻塞加载 */
      }
    }
    beacon = mod
    beaconFailReason = ""
    return mod
  } catch (err) {
    beaconFailReason = `加载 ${dir}/beacon_napi.node 失败：${err?.message ?? err}`
    return null
  }
}

/**
 * 用官方 Beacon SDK 现签一个 uskey。
 *
 * 两个平台的 `beacon_napi.node` 都导出 `getUskey(busId, busInfos?)`，两个参数都必须是字符串：
 * 第 1 个是官方业务号 `7800255`，第 2 个是本次请求的 busInfo 原文（不是对象）。
 * 拿不到官方值时**明确抛错**，不退回本地伪造签名 —— 合成值只会换来 4100404，
 * 而且悄悄退回会掩盖原生库加载失败。
 *
 * @param {string} busInfo 本次请求的 busInfo 原文
 * @param {string} [busId]
 * @returns {string}
 */
export function nativeUskey(busInfo, busId = USKEY_BUS_ID) {
  const info = String(busInfo ?? "")
  if (!info) throw new Error("官方 uskey 签名需要 busInfo")
  const b = tryBeacon()
  if (!b) throw new Error(`官方 Beacon SDK 不可用：${nativeFailReason()}`)
  let real
  try {
    real = String(b.getUskey(String(busId), info) ?? "")
  } catch (err) {
    throw new Error(`官方 Beacon SDK getUskey 失败：${err?.message ?? err}`)
  }
  if (!real || real === "null") {
    throw new Error("官方 Beacon SDK 返回空 uskey（通常是 qimei 尚未就绪或初始化失败）")
  }
  uskeySource = "native"
  return real
}

/** 上一次 uskey 来源：`native` / `local` / `unset`（诊断用） */
export function uskeySourceOf() {
  return uskeySource
}

/**
 * 一个 uskey。保留旧入口，供不使用 busInfo 的调用方；
 * 模型网关必须走 nativeUskey(busInfo) 才能与请求头六字段一致。
 *
 * @param {string} [businessId]
 * @returns {string}
 */
export function uskeyOf(businessId = "marvis_client") {
  try {
    return nativeUskey(`businessId=${businessId}`)
  } catch {
    uskeySource = "local"
    return localUskey()
  }
}

/**
 * 本地生成 uskey：与上游格式一致的 base64 串。
 * @returns {string}
 */
export function localUskey() {
  return randomBytes(USKEY_BYTES).toString("base64")
}

/**
 * `localUskey()` 的别名，保留旧名字方便迁移。
 * @returns {string}
 */
export function syntheticUskey() {
  return localUskey()
}

/**
 * 设备 qimei36 —— **取不到真值就返回空串**。
 * 调用方据此决定要不要把该字段放进请求。
 * @returns {string} 真值或空串
 */
export function qimei36() {
  const b = tryBeacon()
  if (!b) return ""
  try {
    return String(b.getQimei() ?? "")
  } catch {
    return ""
  }
}

/** qimei36 的格式：36 位十六进制 */
const QIMEI36_RE = /^[0-9a-f]{36}$/

/**
 * 等 qimei36 就绪。
 *
 * Windows 版 Beacon SDK 的 qimei 是异步算的：init 后第一次 getQimei() 返回 null，
 * 同时注册异步回调；约 1 秒后再取才有真值。所以这里轮询等它，最多等 timeoutMs。
 * macOS 上同步就有值，会立刻返回。
 *
 * @param {number} [timeoutMs]
 * @returns {Promise<string>} 36 位十六进制真值或空串
 */
export async function qimei36Ready(timeoutMs = 5000) {
  let v = qimei36()
  if (QIMEI36_RE.test(v)) return v
  if (!usingNativeFingerprint()) return v
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
    v = qimei36()
    if (QIMEI36_RE.test(v)) {
      beaconFailReason = ""
      return v
    }
  }
  beaconFailReason = `等待 ${Math.round(timeoutMs / 1000)} 秒仍没有算出 qimei36`
  return v
}

/** 当前是否在用 SDK 签指纹（诊断用） */
export function usingNativeFingerprint() {
  return tryBeacon() !== null
}

/** tryBeacon 失败的原因；成功时为空串 */
export function nativeFailReason() {
  tryBeacon()
  return beaconFailReason
}

/** 给用户看的说明 */
export function fingerprintHint() {
  return usingNativeFingerprint()
    ? "使用 native/ 里的 Beacon SDK 现签设备指纹与 uskey"
    : "官方 Beacon SDK 不可用：无法签出 uskey，请先安装官方客户端或同步 native/ 目录"
}

// ── 自动换来的机器凭证（4100404 → 申请新 qimei36）────────────────────────────
//
// 学 pigman18/magpie-marvis：4100404 说明现在这枚 qimei36 被设备级风控挡住了。
// 换一枚新凭证（整份虚拟但自洽的台式机设备画像 → snowflake 申请）并重试一次。
// 生成缓存（~/.cache/magpie/marvis-qimei36.json）优先于本机原生指纹：
// 否则换出来的新凭证会被原生旧值盖回去，等于没换。
// 凭证池（24 小时旧凭证复用）见 qimei-pool.mjs。

/** 生成凭证缓存文件（MAGPIE_MARVIS_QIMEI_FILE 可覆盖，测试用） */
export function generatedQimeiFile() {
  const custom = String(process.env.MAGPIE_MARVIS_QIMEI_FILE ?? "").trim()
  return custom || join(homedir(), ".cache", "magpie", "marvis-qimei36.json")
}

/** 保存生成好的 qimei36（并写成缓存，下一个请求生效） */
export function saveGeneratedQimei(qimei36, meta = {}) {
  const v = String(qimei36 || "").trim().toLowerCase()
  if (!/^[0-9a-f]{36}$/.test(v)) throw new Error("qimei36 必须是 36 位 hex")
  const file = generatedQimeiFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ qimei36: v, ...meta, savedAt: Date.now() }, null, 2) + "\n", "utf8")
  return v
}

/** 读生成缓存里的 qimei36；没有/不合法返回空串 */
export function readGeneratedQimei() {
  try {
    const j = JSON.parse(readFileSync(generatedQimeiFile(), "utf8"))
    const v = String(j?.qimei36 ?? "").trim().toLowerCase()
    return /^[0-9a-f]{36}$/.test(v) ? v : ""
  } catch {
    return ""
  }
}

/** 申请一枚新的 qimei36（随机预设的虚拟设备画像）并写入生成缓存 */
export async function generateQimeiForUskey(preset) {
  const { generateFullFakeQimei, PRESET_NAMES } = await import("./qimei-fullfake.mjs")
  const cfg = JSON.parse(readFileSync(join(HERE, "qimei-default.json"), "utf8"))
  const name = preset && PRESET_NAMES.includes(preset)
    ? preset
    : PRESET_NAMES[Math.floor(Math.random() * PRESET_NAMES.length)]
  const r = await generateFullFakeQimei(cfg, { preset: name })
  const v = String(r?.qimei36 ?? "").trim().toLowerCase()
  if (!/^[0-9a-f]{36}$/.test(v)) throw new Error(`返回的 qimei36 不合法: ${JSON.stringify(r?.qimei36)}`)
  saveGeneratedQimei(v, { preset: name, mac: r.mac })
  return v
}
