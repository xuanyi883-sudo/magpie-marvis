// uskey 本地签名 —— MiraiHub PR #55 算法的 JS 移植
// 仅用于离线对照测试；生成结果必须与 Python uskey_local.mint_uskey 逐字节一致。
import { createCipheriv, createHash, randomBytes } from "node:crypto"

const K_AES = Buffer.from("b3641ea93bf54cf4338bcd6c20121641", "hex")
const K_TEA = Buffer.from("b3641ea93bf54cf4338bcd6c20164178", "hex")
const C_CONST = Buffer.from("b3641e533bf54534358bcd6520111645", "hex")
const ALPHA = "CDABEFIJHGKLOPMNQRSTWXUVYZabecdfighlmjpqknouyzvrstwx0312546978+/"
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const REV = Object.fromEntries([...STD].map((c, i) => [c, ALPHA[i]]))
const INV = Object.fromEntries([...ALPHA].map((c, i) => [c, STD[i]]))

const DELTA = 0x9e3779b9
const M32 = 0xffffffff
const TLV_BYTES = 320
const PAYLOAD_BYTES = 336
const STREAM_FLAG = 0x5a
const OFF = { LEN: 0, BUSID: 8, SDK: 26, APPID: 38, QIMEI1: 47, MD5: 67, MS: 87,
  BLOB: 97, RND: 114, VER2: 124, PROC: 135, QIMEI2: 152, PRODUCT: 174, JSON: 189 }
const JSON_BYTES = 113
const WEEK_EXE = "Marvis.exe"
const BUSID = "0WIN06Y06DKV1IUQ"
const TLV_TEMPLATE = Buffer.from(
  "013e0000045900103057494e3036593036444b5631495551000a312e36302e" +
  "33342e313000073738303032353500120123456789abcdef012345673000de" +
  "adbeef001050ff06148d833a5e72813bad5ee9ba8200000003000001a1e9f0" +
  "847c000f179492450109739ef1cc1bc86f31d0000867a9ff9fb81ae1170007" +
  "352e312e342e320000000f4d61727669734167656e742e6578650012012345" +
  "6789abcdef012345673000deadbeef0000000954582047616d696e67000000" +
  "0200717b2231223a31392c223130223a302c223131223a302c223132223a30" +
  "2c223133223a302c223134223a22222c223135223a302c2232223a31373934" +
  "3932343530312c2233223a332c2234223a312c2235223a302c2236223a302c" +
  "2237223a302c2238223a224d61727669732e657865227d0010d41d8cd98f00" +
  "b204e9800998ecf8427e", "hex")

function teaBlock(block, key, decrypt = false) {
  const k = [0, 4, 8, 12].map(i => key.readUInt32BE(i))
  let w0 = block.readUInt32BE(0), w1 = block.readUInt32BE(4)
  let s = decrypt ? (DELTA * 16) >>> 0 : DELTA
  if (!decrypt) {
    for (let i = 0; i < 16; i++) {
      w0 = (w0 + (((((w1 << 4) >>> 0) + k[0]) >>> 0) ^ ((w1 + s) >>> 0) ^ (((w1 >>> 5) + k[1]) >>> 0))) >>> 0
      w1 = (w1 + (((((w0 << 4) >>> 0) + k[2]) >>> 0) ^ ((w0 + s) >>> 0) ^ (((w0 >>> 5) + k[3]) >>> 0))) >>> 0
      s = (s + DELTA) >>> 0
    }
  } else {
    for (let i = 0; i < 16; i++) {
      w1 = (w1 - (((((w0 << 4) >>> 0) + k[2]) >>> 0) ^ ((w0 + s) >>> 0) ^ (((w0 >>> 5) + k[3]) >>> 0))) >>> 0
      w0 = (w0 - (((((w1 << 4) >>> 0) + k[0]) >>> 0) ^ ((w1 + s) >>> 0) ^ (((w1 >>> 5) + k[1]) >>> 0))) >>> 0
      s = (s - DELTA) >>> 0
    }
  }
  const out = Buffer.allocUnsafe(8)
  out.writeUInt32BE(w0 >>> 0, 0); out.writeUInt32BE(w1 >>> 0, 4)
  return out
}
function xor(a, b) { return Buffer.from(a.map((x, i) => x ^ b[i % b.length])) }
function teaDual(data) {
  const out = Buffer.allocUnsafe(data.length)
  let prevS = Buffer.alloc(8), prevC = Buffer.alloc(8)
  for (let i = 0; i < data.length; i += 8) {
    const s = xor(data.subarray(i, i + 8), prevC)
    const c = xor(teaBlock(s, K_TEA), prevS)
    c.copy(out, i); prevS = s; prevC = c
  }
  return out
}
function bcdSeconds(sec) {
  const s = String(sec).padStart(10, "0")
  if (!/^\d{10}$/.test(s)) throw new Error("bad seconds")
  return Buffer.from(Array.from({ length: 5 }, (_, i) => (Number(s[i * 2]) << 4) | Number(s[i * 2 + 1])))
}
function weekJson(sec, count = 19) {
  const text = `{"1":${String(count).padStart(2, "0")},"10":0,"11":0,"12":0,"13":0,"14":"","15":0,"2":${sec},"3":3,"4":1,"5":0,"6":0,"7":0,"8":"${WEEK_EXE}"}`
  const b = Buffer.from(text)
  if (b.length !== JSON_BYTES) throw new Error(`week json length ${b.length}`)
  return b
}
function buildTlv(busId, busInfo, qimei36, nowMs, rnd8, blob, weekCount, anchorSec) {
  const qb = Buffer.from(qimei36, "hex")
  if (qb.length !== 18) throw new Error("qimei36 must be 36 hex chars")
  const ts = nowMs, sec = anchorSec ?? Math.floor(ts / 1000)
  const tlv = Buffer.from(TLV_TEMPLATE)
  tlv.writeUInt16BE(TLV_BYTES - 2, OFF.LEN)
  Buffer.from(busId).copy(tlv, OFF.BUSID)
  qb.copy(tlv, OFF.QIMEI1); qb.copy(tlv, OFF.QIMEI2)
  createHash("md5").update(busInfo).digest().copy(tlv, OFF.MD5)
  tlv.writeBigUInt64BE(BigInt(ts), OFF.MS)
  ;(blob ?? Buffer.concat([bcdSeconds(sec), randomBytes(10)])).copy(tlv, OFF.BLOB)
  ;(rnd8 ?? randomBytes(8)).copy(tlv, OFF.RND)
  weekJson(sec, weekCount).copy(tlv, OFF.JSON)
  return tlv
}
function buildPayload(stream, dev18) {
  const ks = xor(dev18.subarray(2, 18), C_CONST)
  return xor(teaDual(stream), ks)
}
function b64Custom(raw) {
  return Buffer.from(raw.toString("base64"), "ascii").toString("latin1")
    .split("").map(c => REV[c] ?? c).join("")
}
export function mintUskey({ qimei36, busInfo, busId = BUSID, dev18 = randomBytes(18),
  nowMs = Date.now(), rnd8 = randomBytes(8), blob, head8 = randomBytes(8),
  weekCount = 19, anchorSec }) {
  if (dev18.length !== 18) throw new Error("dev18 must be 18 bytes")
  const tlv = buildTlv(busId, busInfo, qimei36, nowMs, rnd8, blob, weekCount, anchorSec)
  const head = Buffer.from(head8); head[0] = (head[0] & 0xf8) | 0x06
  const stream = Buffer.concat([head, Buffer.from([STREAM_FLAG]), tlv, Buffer.alloc(7)])
  if (stream.length !== PAYLOAD_BYTES) throw new Error(`stream length ${stream.length}`)
  const header = Buffer.concat([Buffer.from("030057040111", "hex"), dev18])
  const cipher = createCipheriv("aes-128-cbc", K_AES, K_AES)
  const enc = Buffer.concat([cipher.update(buildPayload(stream, dev18)), cipher.final()])
  return b64Custom(Buffer.concat([header, enc]))
}

// 按账号派生 qimei36（合成值，结构合法但不是真机指纹）。同一账号恒定。
export function deriveQimei36(accountKey) {
  const key = String(accountKey || "").trim()
  if (!key) throw new Error("qimei36 需要账号标识")
  const h = createHash("sha256").update("mh-qimei:" + key).digest("hex")
  return h.slice(0, 24) + "3000" + h.slice(24, 32)
}

// 按账号+qimei 派生稳定的 dev18（不每次随机，保证同账号签名稳定）
export function deriveDev18(accountKey, qimei36) {
  const key = String(accountKey || "").trim().toUpperCase()
  if (!key) throw new Error("dev18 需要账号标识")
  const qb = Buffer.from(qimei36, "hex")
  if (qb.length !== 18) throw new Error("dev18 需要合法 qimei36")
  return createHash("sha256").update(Buffer.concat([
    Buffer.from("marvis-dev18-v1\0"), Buffer.from(key), Buffer.from("\0"), qb,
  ])).digest().subarray(0, 18)
}
