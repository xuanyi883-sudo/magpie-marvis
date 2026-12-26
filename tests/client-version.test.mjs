// tests/client-version.test.mjs —— 运行时自动读本机客户端版本
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const VERSION_RE = /^\d+(?:\.\d+){2,}$/

/** 从模块源码抽出纯函数逻辑，用临时目录验证 Windows 读路径 */
test("installedClientVersions：macOS 读 build.json 的 version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marvis-ver-mac-"))
  const oldApp = process.env.MARVIS_APP
  const oldPlatform = Object.getOwnPropertyDescriptor(process, "platform")
  process.env.MARVIS_APP = dir
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
  try {
    mkdirSync(join(dir, "Contents", "Resources"), { recursive: true })
    writeFileSync(join(dir, "Contents", "Resources", "build.json"), JSON.stringify({ version: "1.60.3111" }))
    const { installedClientVersions } = await import("../src/marvis/client-version.mjs")
    assert.deepEqual(installedClientVersions(), { clientVersion: "1.60.3111", platformVersion: "1.60.3111" })
  } finally {
    if (oldApp === undefined) delete process.env.MARVIS_APP; else process.env.MARVIS_APP = oldApp
    if (oldPlatform) Object.defineProperty(process, "platform", oldPlatform)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("installedClientVersions：Windows 读日志与 Application 目录（版本号最大，而非 mtime 最新）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marvis-ver-win-"))
  const oldTemp = process.env.TEMP
  const oldRoot = process.env.MARVIS_CLIENT_ROOT
  const oldPlatform = Object.getOwnPropertyDescriptor(process, "platform")
  process.env.TEMP = dir
  process.env.MARVIS_CLIENT_ROOT = dir
  Object.defineProperty(process, "platform", { value: "win32", configurable: true })
  try {
    const logs = join(dir, "Tencent", "Marvis", "logs")
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, "MarvisHost.log"), '{"clientVersion":"1.60.3800.870"}\n{"clientVersion":"1.60.3800.999"}')
    const appDir = join(dir, "Application")
    mkdirSync(join(appDir, "1.60.3800.92"), { recursive: true })
    mkdirSync(join(appDir, "1.60.3800.108"), { recursive: true })
    const now = Date.now()
    // 故意让老版本目录 mtime 更新，验证按版本号而非 mtime 选择
    utimesSync(join(appDir, "1.60.3800.92"), new Date(now), new Date(now))
    utimesSync(join(appDir, "1.60.3800.108"), new Date(now - 1000), new Date(now - 1000))
    const { installedClientVersions } = await import("../src/marvis/client-version.mjs")
    const got = installedClientVersions()
    assert.equal(got.clientVersion, "1.60.3800.999", "取日志里最后一个 clientVersion")
    assert.equal(got.platformVersion, "1.60.3800.108", "取版本号最高的目录，不被 mtime 误导")
    assert.match(got.platformVersion, VERSION_RE)
  } finally {
    if (oldTemp === undefined) delete process.env.TEMP; else process.env.TEMP = oldTemp
    if (oldRoot === undefined) delete process.env.MARVIS_CLIENT_ROOT; else process.env.MARVIS_CLIENT_ROOT = oldRoot
    if (oldPlatform) Object.defineProperty(process, "platform", oldPlatform)
    rmSync(dir, { recursive: true, force: true })
  }
})
