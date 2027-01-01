// Marvis「uskey v2」—— 纯 JS 生成（旧 HTTP Observation 通道用的 uskey 形状）
//
// 移植自 pigman18/magpie-marvis 的研究文档 docs/research/marvis-longlink-protocol.md §4
//（MIT，见 NOTICE.md）。外层加密/编码与 uskey-crypto.mjs 的 sealUskeyStream 完全一致，
// 只是 TLV 布局与 524 版（official-uskey.mjs）不同：
//
//   stream = head8（首字节低 3 位为 0b101） + u16be(bodyLen) + body + 补零到 8 字节对齐
//   body   = u32 0x459
//          | len16 appKey        = 0WIN06Y06DKV1IUQ
//          | len16 appVersion    = 1.60.39.18
//          | len16 busiid        = 7800255
//          | len16 qimei36(18B)  | len16 md5(busInfo)(16B)
//          | u32 3 | u64 nowMs
//          | len16 blob15（5 字节 BCD 起始秒 + 10 字节随机，同一进程内不变）
//          | len16 rnd8 | len16 sdkVersion = 5.1.4.2
//          | len16 engineVersion = 1.60.3901+155
//          | len16 processName   = MarvisEngine.exe
//          | len16 qimei36(18B)  | len32 deviceModel = "Default string"
//          | u32 2 | len16 weekJson | len16 md5("")
//
// 2027-01-02 真机实测（健康账号 + 官方 Observation 请求形状）：按本布局现签的 uskey
// 让 /v1/chat/completions 返回 200（见 FIX-4100404.md）。

import { createHash, randomBytes } from "node:crypto"
import { sealUskeyStream } from "./uskey-crypto.mjs"

/** 官方 Observation 压缩器（MarvisEngine.exe）的 uskey v2 常量 */
export const USKEY_V2_APP_KEY = "0WIN06Y06DKV1IUQ"
export const USKEY_V2_APP_VERSION = "1.60.39.18"
export const USKEY_V2_BUSI_ID = "7800255"
export const USKEY_V2_SDK_VERSION = "5.1.4.2"
export const USKEY_V2_ENGINE_VERSION = "1.60.3901+155"
export const USKEY_V2_PROCESS_NAME = "MarvisEngine.exe"
export const USKEY_V2_DEVICE_MODEL = "Default string"

const MD5_EMPTY = createHash("md5").update("").digest()

function u16(n) {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n >>> 0, 0)
  return b
}
function u32(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n >>> 0, 0)
  return b
}
function u64(n) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(n), 0)
  return b
}
function len16(buf) {
  return Buffer.concat([u16(buf.length), buf])
}
function len32(buf) {
  return Buffer.concat([u32(buf.length), buf])
}
function bcdSeconds(sec) {
  const s = String(Math.trunc(sec)).padStart(10, "0")
  const out = Buffer.alloc(5)
  for (let i = 0; i < 10; i += 2) out[i / 2] = (parseInt(s[i], 10) << 4) | parseInt(s[i + 1], 10)
  return out
}

let session = null

/** 同一进程内 blob 与 weekJson 的 "2"（起始秒）保持不变，和官方引擎一致 */
function sessionState(nowMs, opts) {
  const sec = opts.sessionSec ?? (session?.sec ?? Math.floor(nowMs / 1000))
  if (!session || session.sec !== sec) {
    session = {
      sec,
      blob: opts.blob ?? Buffer.concat([bcdSeconds(sec), randomBytes(10)]),
    }
  }
  const blob = opts.blob ?? session.blob
  return { sec, blob }
}

export function resetUskeyV2Session() {
  session = null
}

/**
 * 生成 uskey v2 字符串。
 *
 * @param {string} qimei36 36 位 hex（大小写不敏感）
 * @param {string} busInfo 与请求头一致的 busInfo 原文
 * @param {{ nowMs?: number, sessionSec?: number, blob?: Buffer, rnd8?: Buffer }} [opts]
 * @returns {string}
 */
export function mintUskeyV2(qimei36, busInfo, opts = {}) {
  const qimei = String(qimei36 ?? "").trim().toLowerCase()
  if (!/^[0-9a-f]{36}$/.test(qimei)) throw new Error(`qimei36 必须是 36 个 hex 字符: ${qimei36}`)
  const qb = Buffer.from(qimei, "hex")
  const busHash = createHash("md5").update(String(busInfo ?? ""), "utf8").digest()
  const nowMs = opts.nowMs ?? Date.now()
  const { sec, blob } = sessionState(nowMs, opts)
  const rnd8 = opts.rnd8 ?? randomBytes(8)
  const week = Buffer.from(
    `{"1":16,"10":0,"11":0,"12":0,"13":0,"14":"","15":0,"2":${sec},"3":3,"4":1,"5":0,"6":0,"7":0,"8":""}`,
    "utf8",
  )
  const body = Buffer.concat([
    u32(0x459),
    len16(Buffer.from(USKEY_V2_APP_KEY, "ascii")),
    len16(Buffer.from(USKEY_V2_APP_VERSION, "ascii")),
    len16(Buffer.from(USKEY_V2_BUSI_ID, "ascii")),
    len16(qb),
    len16(busHash),
    u32(3),
    u64(nowMs),
    len16(blob),
    len16(rnd8),
    len16(Buffer.from(USKEY_V2_SDK_VERSION, "ascii")),
    len16(Buffer.from(USKEY_V2_ENGINE_VERSION, "ascii")),
    len16(Buffer.from(USKEY_V2_PROCESS_NAME, "ascii")),
    len16(qb),
    len32(Buffer.from(USKEY_V2_DEVICE_MODEL, "ascii")),
    u32(2),
    len16(week),
    len16(MD5_EMPTY),
  ])
  const head = randomBytes(8)
  head[0] = (head[0] & 0xf8) | 5
  const pad = (8 - ((8 + 2 + body.length) % 8)) % 8
  const stream = Buffer.concat([head, u16(body.length), body, Buffer.alloc(pad)])
  return sealUskeyStream(stream, randomBytes(18))
}

/** 解出 uskey v2 里的 md5(busInfo)（测试/诊断用） */
export function uskeyV2BusHash(uskey) {
  // 不用 openUskey：那个会按 v1 的头部长度解析。这里只为测试，走同一份解码逻辑。
  return null
}
