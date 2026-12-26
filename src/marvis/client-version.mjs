// 运行时从本机官方 Marvis 客户端读取实际版本。
//
// 上游在 Ual-Access-MarvisExt 里校验 clientVersion / clientPlatformVersion；
// 官方客户端静默升级后，写死在 keys.json 里的默认值会过期。本模块按
// 「环境变量 → 本机客户端 → keys.json 默认值」的优先级取版本号，
// 只读本机文件，不发任何网络请求。
//
// Windows 读取两处（与 pigman18 的实测路径一致）：
//   · clientVersion       ← %TEMP%/Tencent/Marvis/logs/MarvisHost.log 等日志里最后一个
//                           clientVersion":"<版本>"
//   · clientPlatformVersion ← 安装目录 Application\<版本>\ 里最新的版本目录
// macOS 读取 Resources/build.json 的 version。

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"

const VERSION_RE = /^\d+(?:\.\d+){2,}$/
const WIN_LOG_CANDIDATES = () => [
  process.env.TEMP,
  process.env.APPDATA,
  process.env.LOCALAPPDATA,
]
  .filter(Boolean)
  .map((base) => join(base, "Tencent", "Marvis", "logs", "MarvisHost.log"))

const WIN_CLIENT_ROOTS = () => [
  process.env.MARVIS_CLIENT_ROOT,
  process.env.MARVIS_NATIVE_DIR,
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Marvis"),
  "C:\\Program Files\\Tencent\\Marvis",
  "C:\\Program Files\\Marvis",
  "C:\\Program Files (x86)\\Tencent\\Marvis",
  "D:\\Program Files\\Tencent\\Marvis",
  "E:\\Program Files\\Tencent\\Marvis",
].filter(Boolean)

function validVersion(v) {
  return typeof v === "string" && VERSION_RE.test(v.trim()) ? v.trim() : ""
}

function macBuildVersion() {
  const app = process.env.MARVIS_APP || "/Applications/Marvis.app"
  try {
    const build = JSON.parse(readFileSync(join(app, "Contents", "Resources", "build.json"), "utf8"))
    return validVersion(build?.version)
  } catch {
    return ""
  }
}

/** Windows 客户端日志里的最后一个 clientVersion（Agent 版本） */
function winClientVersionFromLogs() {
  for (const file of WIN_LOG_CANDIDATES()) {
    try {
      if (!existsSync(file)) continue
      const text = readFileSync(file, "utf8")
      const all = [...text.matchAll(/clientVersion"\s*:\s*"([0-9][0-9.]{2,})"/g)]
      const last = all.at(-1)?.[1]
      if (validVersion(last)) return validVersion(last)
    } catch {
      /* 读不了就换下一个 */
    }
  }
  return ""
}

/** 从 Windows 卸载项 DisplayIcon 反推安装根目录；静默升级不会改这个路径 */
let registryRootsCache = null
function winRegistryRoots() {
  if (registryRootsCache) return registryRootsCache
  if (process.platform !== "win32") {
    registryRootsCache = []
    return registryRootsCache
  }
  const keys = [
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Marvis",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Marvis",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Marvis",
  ]
  const roots = new Set()
  for (const key of keys) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", "DisplayIcon"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
      })
      const match = /DisplayIcon\s+REG_SZ\s+(.+)/i.exec(out)
      if (!match) continue
      const icon = match[1].trim().replace(/^"|"$/g, "").replace(/,\d+$/, "")
      const idx = icon.toLowerCase().lastIndexOf("\\application\\")
      roots.add(idx > 0 ? icon.slice(0, idx) : dirname(icon))
    } catch {
      /* 没有这个卸载项就跳过 */
    }
  }
  registryRootsCache = [...roots]
  return registryRootsCache
}

/** 版本号按数字段比较，避免 1.60.3800.100 排在 1.60.3800.92 前面 */
function versionParts(v) {
  return v.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : -1))
}

function compareVersions(a, b) {
  const pa = versionParts(a)
  const pb = versionParts(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? -1) - (pb[i] ?? -1)
    if (d !== 0) return d
  }
  return 0
}

/** 安装目录 Application\<版本>\ 里版本号最高的目录（不按 mtime，静默升级可能改旧目录时间） */
function winPlatformVersionFromInstall() {
  const roots = [...winRegistryRoots(), ...WIN_CLIENT_ROOTS()]
  let best = ""
  for (const root of roots) {
    try {
      const appDir = join(root, "Application")
      if (!existsSync(appDir)) continue
      for (const name of readdirSync(appDir)) {
        if (!validVersion(name)) continue
        if (!best || compareVersions(name, best) > 0) best = name
      }
    } catch {
      /* 安装目录不存在或不可读 */
    }
  }
  return best
}

/**
 * 读本机实际客户端版本；读不到时返回空串（由调用方退回 keys.json 默认值）。
 * @returns {{ clientVersion: string, platformVersion: string }}
 */
export function installedClientVersions() {
  if (process.platform === "win32") {
    return {
      clientVersion: winClientVersionFromLogs(),
      platformVersion: winPlatformVersionFromInstall(),
    }
  }
  const v = macBuildVersion()
  return { clientVersion: v, platformVersion: v }
}
