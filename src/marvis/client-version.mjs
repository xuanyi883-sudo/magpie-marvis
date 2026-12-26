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

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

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

/** 安装目录 Application\<版本>\ 里最近更新的版本目录 */
function winPlatformVersionFromInstall() {
  const candidates = []
  for (const root of WIN_CLIENT_ROOTS()) {
    try {
      const appDir = join(root, "Application")
      if (!existsSync(appDir)) continue
      for (const name of readdirSync(appDir)) {
        if (!validVersion(name)) continue
        const full = join(appDir, name)
        try {
          candidates.push({ name, mtime: statSync(full).mtimeMs })
        } catch {
          /* 目录不可读就跳过 */
        }
      }
    } catch {
      /* 安装目录不存在或不可读 */
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  return candidates[0]?.name ?? ""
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
