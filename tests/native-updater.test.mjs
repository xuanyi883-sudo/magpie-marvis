// 原生模块静默自动更新器的行为锁（全程离线，不碰真实网络与真实缓存目录）
import "./offline-home.mjs"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"

import {
  BUNDLED_NATIVE_DIR,
  bundledVersion,
  cachedVersion,
  activeNativeDir,
  activeKeysPath,
  checkNativeUpdate,
} from "../src/marvis/native-updater.mjs"

const FAKE = Buffer.from("fake-native-binary-for-test")
const FAKE_SHA = createHash("sha256").update(FAKE).digest("hex")

function fakeFetch(map) {
  return async (url) => {
    if (Object.hasOwn(map, url)) {
      return new Response(map[url], { status: 200 })
    }
    throw new Error("unexpected URL " + url)
  }
}

function withCache(fn) {
  const dir = mkdtempSync(join(tmpdir(), "marvis-native-updater-"))
  const saved = process.env.MARVIS_NATIVE_CACHE_DIR
  const savedAuto = process.env.MARVIS_NATIVE_AUTO_UPDATE
  process.env.MARVIS_NATIVE_CACHE_DIR = dir
  delete process.env.MARVIS_NATIVE_AUTO_UPDATE
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    if (saved === undefined) delete process.env.MARVIS_NATIVE_CACHE_DIR
    else process.env.MARVIS_NATIVE_CACHE_DIR = saved
    if (savedAuto === undefined) delete process.env.MARVIS_NATIVE_AUTO_UPDATE
    else process.env.MARVIS_NATIVE_AUTO_UPDATE = savedAuto
    rmSync(dir, { recursive: true, force: true })
  })
}

test("自带清单与二进制 sha256 一一对应", () => {
  const manifest = JSON.parse(readFileSync(join(BUNDLED_NATIVE_DIR, "manifest.json"), "utf8"))
  assert.equal(manifest.clientVersion, bundledVersion("darwin"))
  for (const [platform, files] of Object.entries(manifest.files)) {
    for (const [rel, expected] of Object.entries(files)) {
      const base = platform === "win32" ? join(BUNDLED_NATIVE_DIR, "win32") : BUNDLED_NATIVE_DIR
      const actual = createHash("sha256").update(readFileSync(join(base, rel))).digest("hex")
      assert.equal(actual, expected, `${platform}/${rel} 清单哈希不符`)
    }
  }
})

test("新版本全部文件校验通过后原子落地，并切换 activeNativeDir / activeKeysPath", () => withCache(async (dir) => {
  const base = "https://example.invalid/native"
  const remote = "9.9.9"
  const manifest = {
    clientVersion: remote,
    keys: { appKey: "0MAC06Y3ZMNM1MH4", clientVersion: remote, platformVersion: remote },
    files: {
      darwin: {
        "beacon_napi.node": FAKE_SHA,
        "Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base": FAKE_SHA,
      },
    },
  }
  const fetchImpl = fakeFetch({
    "https://raw.githubusercontent.com/xuanyi883-sudo/magpie-marvis/main/native/manifest.json": JSON.stringify(manifest),
    [`${base}/darwin/beacon_napi.node`]: FAKE,
    [`${base}/darwin/Frameworks/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base`]: FAKE,
  })

  const savedRaw = process.env.MARVIS_NATIVE_RAW_BASE
  process.env.MARVIS_NATIVE_RAW_BASE = base
  try {
    assert.equal(await checkNativeUpdate({ platform: "darwin", fetchImpl }), true)
  } finally {
    if (savedRaw === undefined) delete process.env.MARVIS_NATIVE_RAW_BASE
    else process.env.MARVIS_NATIVE_RAW_BASE = savedRaw
  }

  assert.equal(cachedVersion("darwin"), remote)
  assert.equal(activeNativeDir("darwin"), join(dir, "darwin"))
  assert.equal(activeKeysPath("darwin"), join(dir, "darwin", "keys.json"))
  assert.equal(readFileSync(join(dir, "darwin", "beacon_napi.node")).equals(FAKE), true)
}))

test("哈希不符时整批拒绝，不落任何文件，也不切换版本", () => withCache(async (dir) => {
  const base = "https://example.invalid/native"
  const manifest = {
    clientVersion: "9.9.9",
    keys: { clientVersion: "9.9.9" },
    files: { darwin: { "beacon_napi.node": "0".repeat(64) } },
  }
  const fetchImpl = fakeFetch({
    "https://raw.githubusercontent.com/xuanyi883-sudo/magpie-marvis/main/native/manifest.json": JSON.stringify(manifest),
    [`${base}/darwin/beacon_napi.node`]: FAKE,
  })
  const savedRaw = process.env.MARVIS_NATIVE_RAW_BASE
  process.env.MARVIS_NATIVE_RAW_BASE = base
  try {
    assert.equal(await checkNativeUpdate({ platform: "darwin", fetchImpl }), false)
  } finally {
    if (savedRaw === undefined) delete process.env.MARVIS_NATIVE_RAW_BASE
    else process.env.MARVIS_NATIVE_RAW_BASE = savedRaw
  }
  assert.equal(existsSync(join(dir, "darwin")), false)
  assert.equal(activeNativeDir("darwin"), BUNDLED_NATIVE_DIR)
}))

test("版本不比自带新时不下文件；离线/失败静默退回自带库", () => withCache(async () => {
  const manifest = { clientVersion: bundledVersion("darwin"), files: { darwin: { "beacon_napi.node": FAKE_SHA } } }
  const fetchImpl = fakeFetch({
    "https://raw.githubusercontent.com/xuanyi883-sudo/magpie-marvis/main/native/manifest.json": JSON.stringify(manifest),
  })
  assert.equal(await checkNativeUpdate({ platform: "darwin", fetchImpl }), false)
  assert.equal(await checkNativeUpdate({ platform: "darwin", fetchImpl: async () => { throw new Error("offline") } }), false)
  assert.equal(activeNativeDir("darwin"), BUNDLED_NATIVE_DIR)
}))
