#!/usr/bin/env node
// 从 Marvis 官网公开分发接口查出最新 macOS 版本，更新配置与（仅在 appKey 变化时）原生库。
//
// 设计取舍（2027-01-01 修正）：
//   · Beacon 原生库是「算本机指纹 / 签名」的算法本体，不随客户端版本频繁变化；
//   · 只有官方 appKey 变了才下载 680 MB 安装包并替换原生二进制；
//   · 版本号变了但 appKey 没变，只更新 keys.json / protocol 默认值 / manifest.json 的版本字段，
//     秒级完成，不下载安装包；
//   · 任何失败都保持仓库原样。

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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

async function fetchLatest() {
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

function extractFromDmg(dmg, work) {
  const app = "Marvis/Marvis.app/Contents"
  const members = [
    `${app}/Resources/native/beacon/beacon_napi.node`,
    `${app}/Resources/.env`,
    `${app}/Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base`,
  ]
  for (const m of members) {
    execFileSync("7zz", ["x", "-y", `-o${work}`, dmg, m], { stdio: "ignore" })
  }
  const napi = readFileSync(join(work, members[0]))
  if (napi.toString("hex", 0, 4) !== "cffaedfe") throw new Error("beacon_napi.node 不是 Mach-O")
  if (!napi.includes("getUskey")) throw new Error("beacon_napi.node 不含 getUskey")
  const framework = readFileSync(join(work, members[2]))
  const env = readFileSync(join(work, members[1]), "utf8")
  const appKey = (env.match(/^MARVIS_QIMEI_APPKEY=(.+)$/m) ?? [])[1]?.trim()
  if (!appKey) throw new Error(".env 里没有 MARVIS_QIMEI_APPKEY")
  return { napi, framework, appKey }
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

function syncVersionTexts(version) {
  const p = join(ROOT, "src", "marvis", "protocol.mjs")
  const s = readFileSync(p, "utf8")
  const out = s.replace(/1\.\d+\.\d+(?=["'`])/g, (m, off) => {
    // 只改 macOS 协议常量段（PROTOCOL 的前半段），不动 Windows 版本
    return off < s.indexOf('appKey: "0WIN06Y06DKV1IUQ"') ? version : m
  })
  if (out !== s) writeFileSync(p, out)
}

async function main() {
  const { url, version } = await fetchLatest()
  const keysPath = join(NATIVE, "keys.json")
  const keys = JSON.parse(readFileSync(keysPath, "utf8"))
  if (version === keys.clientVersion) {
    console.log(`已是官方最新版 ${version}，无需更新`)
    return
  }

  let replacedNative = false
  // 只有 appKey 真的变了才替换原生库。appKey 藏在安装包 .env 里，仍需下载 DMG 读一次；
  // 但版本没变时上面已直接返回，不会天天下载。
  const work = mkdtempSync(join(tmpdir(), "marvis-sync-native-"))
  try {
    const dmg = join(work, "latest.dmg")
    const dl = await fetch(url)
    if (!dl.ok) throw new Error(`下载 DMG HTTP ${dl.status}`)
    writeFileSync(dmg, Buffer.from(await dl.arrayBuffer()))
    const got = extractFromDmg(dmg, work)
    if (got.appKey !== keys.appKey) {
      writeFileSync(join(NATIVE, "beacon_napi.node"), got.napi, { mode: 0o755 })
      writeFileSync(join(NATIVE, "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"), got.framework, { mode: 0o755 })
      writeFileSync(join(NATIVE, "BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base"), got.framework, { mode: 0o755 })
      keys.appKey = got.appKey
      replacedNative = true
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }

  keys.clientVersion = version
  keys.platformVersion = version
  keys.marvisVersion = version
  writeFileSync(keysPath, JSON.stringify(keys, null, 2) + "\n")
  syncVersionTexts(version)
  writeFileSync(join(NATIVE, "manifest.json"), JSON.stringify(makeManifest(keys), null, 2) + "\n")
  console.log(`已同步官方 ${version}（appKey ${keys.appKey}，原生库${replacedNative ? "已替换" : "未变，跳过替换"}）`)
}

main().catch((e) => {
  console.error("同步失败，仓库保持原样：", e?.message ?? e)
  process.exitCode = 1
})
