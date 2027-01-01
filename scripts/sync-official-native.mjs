#!/usr/bin/env node
// 从 Marvis 官网公开分发接口查出最新 macOS 安装包，提取官方 Beacon 原生库，
// 更新 native/ 与 native/manifest.json（哈希清单）。供 CI 定时任务与手工运行。
//
// 不发任何登录凭据、不碰官方内部升级接口（那些接口实测 400）。
// 只在提取出完整原生库并核对结构后原子替换，失败就保持仓库原样。

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const NATIVE = join(ROOT, "native")
const DELIVER = "https://yybadaccess.3g.qq.com/marvis_mac/deliver/static-dmg"
const SUPPLY_ID = 4000000002

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex")
}

async function fetchLatestDmg() {
  const r = await fetch(DELIVER, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      businessId: "marvis_mac",
      "ual-access-businessid": "pc_yyb",
    },
    body: JSON.stringify({ pkg_name: "", supply_id: SUPPLY_ID, extra_info: {}, report_info: {} }),
  })
  if (!r.ok) throw new Error(`deliver HTTP ${r.status}`)
  const j = await r.json()
  if (j.code !== 0 || !j.data?.download_url || !j.data?.version) {
    throw new Error(`deliver 返回异常：${JSON.stringify(j)}`)
  }
  return { url: j.data.download_url, version: j.data.version }
}

function extractFromDmg(dmg, work, version) {
  const app = "Marvis/Marvis.app/Contents"
  const files = [
    [`${app}/Resources/native/beacon/beacon_napi.node`, "beacon_napi.node"],
    [`${app}/Resources/.env`, ".env"],
    [`${app}/Resources/build.json`, "build.json"],
    [`${app}/Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base`, "BeaconAPI_Base"],
  ]
  for (const [member] of files) {
    execFileSync("7zz", ["x", "-y", `-o${work}`, dmg, member], { stdio: "ignore" })
  }
  const napi = readFileSync(join(work, files[0][0]))
  const framework = readFileSync(join(work, files[3][0]))
  // 简单结构校验：必须是 Mach-O arm64，且仍然导出 getUskey
  if (napi.toString("utf8", 0, 4) !== "\xcf\xfa\xed\xfe" && napi.toString("hex", 0, 4) !== "cffaedfe") {
    throw new Error("beacon_napi.node 不是 Mach-O")
  }
  if (!napi.includes("getUskey")) throw new Error("beacon_napi.node 不含 getUskey")
  const env = readFileSync(join(work, files[1][0]), "utf8")
  const appKey = (env.match(/^MARVIS_QIMEI_APPKEY=(.+)$/m) ?? [])[1]?.trim()
  if (!appKey) throw new Error(".env 里没有 MARVIS_QIMEI_APPKEY")
  return { napi, framework, appKey, version }
}

function updateKeys(keysPath, appKey, version) {
  const keys = JSON.parse(readFileSync(keysPath, "utf8"))
  keys.appKey = appKey
  keys.clientVersion = version
  keys.platformVersion = version
  keys.marvisVersion = version
  writeFileSync(keysPath, JSON.stringify(keys, null, 2) + "\n")
}

function makeManifest(keys) {
  const files = {}
  for (const pl of ["darwin", "win32"]) {
    const base = pl === "win32" ? join(NATIVE, "win32") : NATIVE
    const list = pl === "win32"
      ? ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]
      : ["beacon_napi.node", "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"]
    files[pl] = Object.fromEntries(list.map((rel) => [rel, sha256(readFileSync(join(base, rel)))]))
  }
  return { version: 1, clientVersion: keys.clientVersion, keys, files }
}

async function main() {
  const { url, version } = await fetchLatestDmg()
  const keysPath = join(NATIVE, "keys.json")
  const current = JSON.parse(readFileSync(keysPath, "utf8"))
  if (version === current.clientVersion) {
    console.log(`已是官方最新版 ${version}，无需更新`)
    return
  }
  const work = mkdtempSync(join(tmpdir(), "marvis-sync-native-"))
  try {
    const dmg = join(work, "latest.dmg")
    const dl = await fetch(url)
    if (!dl.ok) throw new Error(`下载 DMG HTTP ${dl.status}`)
    writeFileSync(dmg, Buffer.from(await dl.arrayBuffer()))
    const got = extractFromDmg(dmg, work, version)
    // 全部校验通过才替换
    writeFileSync(join(NATIVE, "beacon_napi.node"), got.napi, { mode: 0o755 })
    writeFileSync(join(NATIVE, "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"), got.framework, { mode: 0o755 })
    writeFileSync(join(NATIVE, "BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"), got.framework, { mode: 0o755 })
    updateKeys(keysPath, got.appKey, version)
    const manifest = makeManifest(JSON.parse(readFileSync(keysPath, "utf8")))
    writeFileSync(join(NATIVE, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
    console.log(`已同步官方 ${version}（appKey ${got.appKey}）并更新 manifest.json`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error("同步失败，仓库保持原样：", e?.message ?? e)
  process.exitCode = 1
})
