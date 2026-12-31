// 原生 Beacon SDK 静默自动更新器
//
// 目标：用户不需要安装官方 Marvis 客户端，也不需要在官方升级后手动拷文件。
// 插件自带一套完整原生库（native/ 与 native/win32/）作为兜底；本模块从本仓库的
// 公开原生清单（native/manifest.json）读取官方同步过来的版本与 sha256，
// 只在清单版本比本地新、且每个文件哈希都核对通过时，把文件原子放进用户缓存目录。
//
// 设计边界：
//   · 不碰插件安装目录（只读），写入 ~/.cache/magpie/marvis-native/<platform>/；
//   · 全程静默，任何失败都安静退回仓库自带的那套，绝不阻塞或打断模型请求；
//   · 单次进程最多检查一次，失败有短缓存，不重试轰炸；
//   · 不请求官方内部升级接口（实测 400「not allow request this interface」），
//     只依赖本仓库随版本发布的清单与二进制，来源可校验。

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
export const BUNDLED_NATIVE_DIR = join(HERE, "..", "..", "native")
/** 公开清单 URL —— 跟随插件仓库默认分支；可用 MARVIS_NATIVE_MANIFEST_URL 覆盖 */
export const MANIFEST_URL = "https://raw.githubusercontent.com/xuanyi883-sudo/magpie-marvis/main/native/manifest.json"
/** 仓库 raw 文件前缀 */
export const RAW_BASE = "https://raw.githubusercontent.com/xuanyi883-sudo/magpie-marvis/main/native"

export function cacheRoot() {
  return process.env.MARVIS_NATIVE_CACHE_DIR || join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "magpie", "marvis-native",
  )
}

const CHECK_TIMEOUT_MS = 4000
const VERSION_RE = /^\d+(?:\.\d+){2,}$/

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex")
}

function validVersion(v) {
  return typeof v === "string" && VERSION_RE.test(v.trim()) ? v.trim() : ""
}

function cmpVersion(a, b) {
  const pa = String(a).split(".").map(Number)
  const pb = String(b).split(".").map(Number)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0, y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

function bundledKeys() {
  try {
    return JSON.parse(readFileSync(join(BUNDLED_NATIVE_DIR, "keys.json"), "utf8")) ?? {}
  } catch {
    return {}
  }
}

/** 当前随插件分发的版本（mac 顶层 / win32 节点） */
export function bundledVersion(platform = process.platform) {
  const k = bundledKeys()
  return validVersion(platform === "win32" ? k.win32?.clientVersion : k.clientVersion) || ""
}

function cacheDir(platform) {
  return join(cacheRoot(), platform)
}

function cacheKeysPath(platform) {
  return join(cacheDir(platform), "keys.json")
}

/** 缓存的版本（读不到就是空串，不猜） */
export function cachedVersion(platform = process.platform) {
  try {
    return validVersion(JSON.parse(readFileSync(cacheKeysPath(platform), "utf8"))?.clientVersion) || ""
  } catch {
    return ""
  }
}

/**
 * 实际应使用的原生模块目录：缓存版本高于自带版本时返回缓存目录，否则返回自带目录。
 * 同步、零网络、零失败 —— 任何时候都能安全调用。
 */
export function activeNativeDir(platform = process.platform) {
  const b = bundledVersion(platform), c = cachedVersion(platform)
  if (c && (!b || cmpVersion(c, b) > 0)) {
    const dir = cacheDir(platform)
    const files = platform === "win32"
      ? ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]
      : ["beacon_napi.node", "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"]
    // 缓存必须整套齐全才切换，缺一个 DLL 也不能当成可用目录
    if (files.every((f) => existsSync(join(dir, f)))) return dir
  }
  // 非 macOS 一律用 win32 子目录（与 fingerprint.mjs 的原有选择一致，Linux CI 也走这条）
  return platform === "darwin" ? BUNDLED_NATIVE_DIR : join(BUNDLED_NATIVE_DIR, "win32")
}

/** keys.json 的有效路径：缓存高版本用缓存，否则用自带 */
export function activeKeysPath(platform = process.platform) {
  const dir = activeNativeDir(platform)
  const direct = join(dir, "keys.json")
  if (existsSync(direct)) return direct
  return join(BUNDLED_NATIVE_DIR, "keys.json")
}

let checked = false

/**
 * 静默检查并应用一次更新。每个进程最多跑一次；失败一律吞掉并返回 false。
 * 供 loader 在首次请求前 fire-and-forget 调用，不 await 也不影响请求链路。
 *
 * @param {{ platform?: string, fetchImpl?: Function, timeoutMs?: number }} [opts]
 * @returns {Promise<boolean>} 是否安装到了新版本
 */
export async function checkNativeUpdate(opts = {}) {
  if (checked) return false
  checked = true
  if (process.env.MARVIS_NATIVE_AUTO_UPDATE === "0") return false
  const platform = opts.platform || process.platform
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== "function") return false
  const timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let manifest
    try {
      const res = await fetchImpl(MANIFEST_URL, { signal: controller.signal })
      if (!res.ok) return false
      manifest = await res.json()
    } finally {
      clearTimeout(timer)
    }
    if (!manifest || typeof manifest !== "object") return false
    const remoteVersion = validVersion(manifest.clientVersion)
    const localVersion = cachedVersion(platform) || bundledVersion(platform)
    if (!remoteVersion || (localVersion && cmpVersion(remoteVersion, localVersion) <= 0)) return false

    const files = manifest.files?.[platform]
    if (!files || typeof files !== "object" || !Object.keys(files).length) return false
    const prefix = process.env.MARVIS_NATIVE_RAW_BASE || RAW_BASE

    // 先把全部文件下载并逐一校验 sha256，全通过才落地，避免半套二进制
    const staged = []
    for (const [rel, expected] of Object.entries(files)) {
      if (!/^[0-9a-f]{64}$/i.test(String(expected || ""))) return false
      if (rel.includes("..") || rel.startsWith("/")) return false
      const url = `${prefix}/${platform}/${rel}`
      const c = new AbortController()
      const t = setTimeout(() => c.abort(), timeoutMs)
      let buf
      try {
        const r = await fetchImpl(url, { signal: c.signal })
        if (!r.ok) return false
        buf = Buffer.from(await r.arrayBuffer())
      } finally {
        clearTimeout(t)
      }
      if (sha256(buf).toLowerCase() !== expected.toLowerCase()) return false
      staged.push({ rel, buf })
    }

    const dir = cacheDir(platform)
    mkdirSync(dir, { recursive: true })
    for (const { rel, buf } of staged) {
      const target = join(dir, rel)
      mkdirSync(dirname(target), { recursive: true })
      const tmp = `${target}.tmp`
      try {
        writeFileSync(tmp, buf, { mode: 0o755 })
        renameSync(tmp, target)
      } catch (e) {
        try { rmSync(tmp, { force: true }) } catch {}
        throw e
      }
    }
    const keys = platform === "win32" ? manifest.keys?.win32 : manifest.keys
    if (keys) {
      writeFileSync(cacheKeysPath(platform), JSON.stringify({ ...keys, clientVersion: remoteVersion }, null, 2) + "\n")
    }
    return true
  } catch {
    // 离线、超时、哈希不符、权限不足 —— 一律静默退回自带原生库
    return false
  }
}
