// Marvis / qimei uskey 本地签名（原生 544 字符格式；长度随 TLV 动态变化）
//
// 逆向自 qimei.dll 5.1.4.2 的核心函数（0x1800170b0），已用 6 组抓包样本逐字节验证，
// 向量见 Marvis/capture/uskey_vectors_544.json，Python 对照实现见
// Marvis/capture/uskey_offline.py。
//
// 结构：
//   raw    = 24 字节 header + AES-128-CBC(掩码(XTEA 链(G)))
//   header = 0300 5704 0111 || X(16) || BE16(crc32(X) >> 16)
//   X      = busInfo 派生（MD5(md5(busInfo) || A161) 交织后 MD5，再与固定 RC4 流异或）
//   G      = prefix(random) || BE16(len(TLV)) || TLV || 7 个 0
//   其中 S = BE16(len(TLV)) || TLV，
//        esi = (8 - ((len(S) + 10) & 7)) & 7，
//        prefix 长度 R = esi + 3，prefix[0] & 7 = esi，且 len(G) % 8 == 0。
//
// 与旧版 504 字符算法不同：头部 18 字节不再来自 dev18，而是由 busInfo 算出 X +
// crc 校验；TLV 为变长字段，appKey 与 busId 分开存放。
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

const K_AES = Buffer.from("b3641ea93bf54cf4338bcd6c20121641", "hex")
const K_XTEA = Buffer.from("b3641ea93bf54cf4338bcd6c20164178", "hex")
const K_MASK = Buffer.from("b3641e533bf54534358bcd6520111645", "hex")
const A161 = Buffer.from("a1618789f2b7d597117b6c589c6ec33c", "hex")

const ALPHA = "CDABEFIJHGKLOPMNQRSTWXUVYZabecdfighlmjpqknouyzvrstwx0312546978+/"
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const REV = Object.fromEntries([...STD].map((c, i) => [c, ALPHA[i]]))
const INV = Object.fromEntries([...ALPHA].map((c, i) => [c, STD[i]]))

const DELTA = 0x9e3779b9

const BUS_ID = "7800255"
const APP_KEY = "0WIN06Y06DKV1IUQ"
const APP_VER = "1.60.38.12"
const QVER = "5.1.4.2"
const PROC_NAME = "MarvisAgent.exe"
const MODEL_NAME = "103C_5335M7 HP OMEN"

// 官方 MarvisAgent broker 两次出票里不变的设备快照（同 busInfo）：
//   envJson 137 字节：{"1":19,...,"14":"<当前代理 host>","15":0,"2":1798209863,
//                     "3":3,"4":1,"5":0,"6":0,"7":0,"8":"sandbox_launcher.exe"}
//   fp15 = 1798209863672cdef52a768d026580
// ts / rand8 每次随机；这两项是快照，两次出票一致。
// "14" 不写死：取当前进程环境里代理变量的 host（magpie 给 plugin host 的是
// MAGPIE_https_proxy / MAGPIE_http_proxy / MAGPIE_all_proxy，普通 shell 是 HTTPS_PROXY）。
const SNAPSHOT_ENV_SEC = 1798209863
const SNAPSHOT_ENV_PARENT = "sandbox_launcher.exe"
const SNAPSHOT_FP15 = Buffer.from("1798209863672cdef52a768d026580", "hex")

function envProxy() {
  for (const name of [
    "MAGPIE_https_proxy", "MAGPIE_http_proxy", "MAGPIE_all_proxy",
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy",
  ]) {
    const raw = String(process.env[name] ?? "").trim()
    if (!raw) continue
    try {
      const u = new URL(raw.includes("://") ? raw : "http://" + raw)
      if (u.host) return u.host
    } catch {}
    return raw
  }
  return ""
}

export { BUS_ID, APP_KEY, APP_VER }

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[i] = c >>> 0
  }
  return t
})()

function crc32Top16(buf) {
  let c = 0xffffffff
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)) >>> 0
  c = (c ^ 0xffffffff) >>> 0
  return (c >>> 16) & 0xffff
}

function xorBuffers(a, b) {
  const out = Buffer.allocUnsafe(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i % b.length]
  return out
}

function rc4Stream(key, n) {
  const s = Array.from({ length: 256 }, (_, i) => i)
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff
    ;[s[i], s[j]] = [s[j], s[i]]
  }
  const out = Buffer.allocUnsafe(n)
  let i = 0
  j = 0
  for (let k = 0; k < n; k++) {
    i = (i + 1) & 0xff
    j = (j + s[i]) & 0xff
    ;[s[i], s[j]] = [s[j], s[i]]
    out[k] = s[(s[i] + s[j]) & 0xff]
  }
  return out
}

const X_STREAM_MASK = (() => {
  const rot = Buffer.concat([A161.subarray(14, 16), A161.subarray(0, 14)])
  const k8 = rot.subarray(0, 8)
  return xorBuffers(k8, rc4Stream(k8, 8))
})()

function md5(buf) {
  return createHash("md5").update(buf).digest()
}

/** 头部 X：只依赖 busInfo 与固定 A161。 */
export function deriveX(busInfo) {
  const bi = Buffer.isBuffer(busInfo) ? busInfo : Buffer.from(String(busInfo ?? ""), "utf8")
  const s = Buffer.concat([md5(bi), A161])
  const interleaved = Buffer.alloc(32)
  for (let i = 0; i < 16; i++) {
    interleaved[2 * i] = s[i]
    interleaved[2 * i + 1] = s[31 - i]
  }
  const digest = md5(interleaved)
  return Buffer.concat([xorBuffers(digest.subarray(0, 8), X_STREAM_MASK), digest.subarray(8, 16)])
}

function teaBlock(block, key, decrypt = false) {
  const k = [0, 4, 8, 12].map((i) => key.readUInt32BE(i))
  let w0 = block.readUInt32BE(0)
  let w1 = block.readUInt32BE(4)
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
  out.writeUInt32BE(w0 >>> 0, 0)
  out.writeUInt32BE(w1 >>> 0, 4)
  return out
}

function teaDual(data, decrypt = false) {
  if (data.length % 8) throw new Error(`XTEA 链需要 8 字节对齐：${data.length}`)
  const out = Buffer.allocUnsafe(data.length)
  let prevS = Buffer.alloc(8)
  let prevC = Buffer.alloc(8)
  for (let i = 0; i < data.length; i += 8) {
    const chunk = data.subarray(i, i + 8)
    if (!decrypt) {
      const s = xorBuffers(chunk, prevC)
      const c = xorBuffers(teaBlock(s, K_XTEA), prevS)
      c.copy(out, i)
      prevS = s
      prevC = c
    } else {
      const s = teaBlock(xorBuffers(chunk, prevS), K_XTEA, true)
      xorBuffers(s, prevC).copy(out, i)
      prevS = s
      prevC = chunk
    }
  }
  return out
}

function bcdSeconds(sec) {
  const s = String(sec).padStart(10, "0")
  if (!/^\d{10}$/.test(s)) throw new Error(`秒数必须是 10 位：${sec}`)
  return Buffer.from(Array.from({ length: 5 }, (_, i) => (Number(s[i * 2]) << 4) | Number(s[i * 2 + 1])))
}

/** 与官方快照一致的 137 字节环境 JSON（键按字符串字典序）。 */
export function defaultEnvJson(sec, { proxy = envProxy(), parent = SNAPSHOT_ENV_PARENT, count = 19 } = {}) {
  const text =
    `{"1":${count},"10":0,"11":1,"12":0,"13":0,"14":${JSON.stringify(proxy)},"15":0,` +
    `"2":${Math.trunc(sec)},"3":3,"4":1,"5":0,"6":0,"7":0,"8":${JSON.stringify(parent)}}`
  return Buffer.from(text, "utf8")
}

function tlvField(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8")
  if (buf.length > 0xffff) throw new Error(`TLV 字段过长：${buf.length}`)
  const head = Buffer.allocUnsafe(2)
  head.writeUInt16BE(buf.length, 0)
  return Buffer.concat([head, buf])
}

function qimeiBytes(value) {
  if (Buffer.isBuffer(value)) {
    if (value.length !== 18) throw new Error(`qimei36 必须是 18 字节，收到 ${value.length}`)
    return value
  }
  const hex = String(value ?? "").trim().toLowerCase()
  if (!/^[0-9a-f]{36}$/.test(hex)) throw new Error("qimei36 必须是 36 位 hex")
  return Buffer.from(hex, "hex")
}

function fieldBytes(value) {
  if (Buffer.isBuffer(value)) return value
  const hex = String(value ?? "").trim()
  if (hex.length % 2) throw new Error("hex 字段长度必须是偶数")
  return Buffer.from(hex, "hex")
}

function buildTlv({
  busId, busInfo, qimei36, qimei36First, appKey, appVer, tsMs, rand8, fp15, envJson, proc, model,
}) {
  const body = Buffer.allocUnsafe(8)
  body.writeBigUInt64BE(BigInt(Math.trunc(tsMs)), 0)
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x04, 0x59]),
    tlvField(appKey),
    tlvField(appVer),
    tlvField(busId),
    tlvField(qimei36First ?? qimei36),
    tlvField(md5(busInfo)),
    Buffer.from([0, 0, 0, 3]),
    body,
    tlvField(fp15),
    tlvField(rand8),
    tlvField(Buffer.from(QVER, "ascii")),
    tlvField(Buffer.alloc(0)),
    tlvField(proc),
    tlvField(qimei36),
    tlvField(Buffer.alloc(0)),
    tlvField(model),
    Buffer.from([0, 0, 0, 2]),
    tlvField(envJson),
    tlvField(md5(Buffer.alloc(0))),
  ])
}

function b64Custom(raw) {
  const std = raw.toString("base64")
  let out = ""
  for (const ch of std) out += REV[ch] ?? ch
  return out
}

/**
 * 生成一张本地 uskey。
 *
 * @param {object} opts
 * @param {string|Buffer} opts.qimei36 36 位 hex 或 18 字节 Buffer（写入 TLV 末尾 q36）
 * @param {string|Buffer} opts.busInfo 请求上下文原文
 * @param {string} [opts.busId] TLV busId，默认 7800255
 * @param {string} [opts.appKey] TLV appKey，默认 0WIN06Y06DKV1IUQ
 * @param {string} [opts.appVer] TLV appVer，默认 1.60.38.12
 * @param {string|Buffer} [opts.qimei36_1] TLV 首个 q36 字段（默认与 qimei36 相同）
 * @param {number} [opts.nowMs] 毫秒时间，默认 Date.now()
 * @param {number} [opts.tsSec] 秒级时间，默认 floor(nowMs/1000)
 * @param {number} [opts.anchorSec] tsSec 的旧别名
 * @param {Buffer} [opts.rand8] 8 字节随机数（测试向量用）
 * @param {Buffer} [opts.rnd8] rand8 的旧别名
 * @param {Buffer} [opts.fp15] 15 字节设备指纹（默认 BCD 秒 + 10 随机字节）
 * @param {Buffer|string} [opts.envJson] 环境 JSON（默认按 sec/proxy/parent 生成）
 * @param {string} [opts.proxy] 默认环境 JSON 的代理字段
 * @param {string} [opts.parent] 默认环境 JSON 的父进程名
 * @param {number} [opts.weekCount] 默认环境 JSON 的 "1" 计数
 * @param {Buffer} [opts.prefix] 固定 G 前缀（测试向量用）
 * @returns {string}
 */
export function mintUskey({
  qimei36,
  busInfo,
  busId = BUS_ID,
  appKey = APP_KEY,
  appVer = APP_VER,
  qimei36_1,
  nowMs = Date.now(),
  tsSec,
  anchorSec,
  rand8,
  rnd8,
  fp15,
  envJson,
  proxy = envProxy(),
  parent = SNAPSHOT_ENV_PARENT,
  weekCount = 19,
  proc = PROC_NAME,
  model = MODEL_NAME,
  prefix,
} = {}) {
  const qb = qimeiBytes(qimei36)
  const bi = Buffer.isBuffer(busInfo) ? busInfo : Buffer.from(String(busInfo ?? ""), "utf8")
  const ts = Number(nowMs)
  if (!Number.isFinite(ts)) throw new Error("nowMs 必须是数字")
  const sec = tsSec ?? anchorSec ?? Math.floor(ts / 1000)
  const rand = rand8 ?? rnd8 ?? randomBytes(8)
  if (rand.length !== 8) throw new Error(`rand8 必须是 8 字节，收到 ${rand.length}`)
  const fp = fp15 ?? Buffer.from(SNAPSHOT_FP15)
  if (fp.length !== 15) throw new Error(`fp15 必须是 15 字节，收到 ${fp.length}`)
  const env =
    envJson === undefined
      ? defaultEnvJson(SNAPSHOT_ENV_SEC, { proxy, parent, count: weekCount })
      : Buffer.isBuffer(envJson)
        ? envJson
        : Buffer.from(String(envJson), "utf8")
  const first = qimei36_1 === undefined ? qb : fieldBytes(qimei36_1)
  const tlv = buildTlv({
    busId, busInfo: bi, qimei36: qb, qimei36First: first, appKey, appVer,
    tsMs: ts, rand8: rand, fp15: fp, envJson: env, proc, model,
  })
  const s = Buffer.allocUnsafe(2 + tlv.length)
  s.writeUInt16BE(tlv.length, 0)
  tlv.copy(s, 2)

  const esi = (8 - ((s.length + 10) & 7)) & 7
  const r = esi + 3
  let head
  if (prefix !== undefined) {
    head = Buffer.from(prefix)
    if (head.length !== r) throw new Error(`prefix 长度应为 ${r}，收到 ${head.length}`)
    if ((head[0] & 7) !== esi) throw new Error(`prefix[0]&7 应为 ${esi}，收到 ${head[0] & 7}`)
  } else {
    head = Buffer.from(randomBytes(r))
    head[0] = (head[0] & 0xf8) | esi
  }
  const g = Buffer.concat([head, s, Buffer.alloc(7)])
  if (g.length % 8) throw new Error(`G 未按 8 字节对齐：${g.length}`)

  const x = deriveX(bi)
  const crc = Buffer.allocUnsafe(2)
  crc.writeUInt16BE(crc32Top16(x), 0)
  const header = Buffer.concat([Buffer.from("030057040111", "hex"), x, crc])
  const mask = xorBuffers(K_MASK, header.subarray(8, 24))
  const encrypted = teaDual(g)
  const payload = Buffer.allocUnsafe(encrypted.length)
  for (let i = 0; i < encrypted.length; i++) payload[i] = encrypted[i] ^ mask[i & 15]
  const cipher = createCipheriv("aes-128-cbc", K_AES, K_AES)
  const ct = Buffer.concat([cipher.update(payload), cipher.final()])
  return b64Custom(Buffer.concat([header, ct]))
}

/** 解码刚生成的 uskey（供测试 / 诊断；不校验 server 侧策略）。 */
export function parseUskey(uskey) {
  const std = [...String(uskey)].map((c) => INV[c] ?? c).join("")
  const raw = Buffer.from(std, "base64")
  const header = raw.subarray(0, 24)
  const decipher = createDecipheriv("aes-128-cbc", K_AES, K_AES)
  const pt = Buffer.concat([decipher.update(raw.subarray(24)), decipher.final()])
  const mask = xorBuffers(K_MASK, header.subarray(8, 24))
  const masked = Buffer.allocUnsafe(pt.length)
  for (let i = 0; i < pt.length; i++) masked[i] = pt[i] ^ mask[i & 15]
  const g = teaDual(masked, true)
  const esi = g[0] & 7
  const prefixLen = esi + 3
  const tlvLen = g.readUInt16BE(prefixLen)
  return {
    raw,
    header,
    x: header.subarray(6, 22),
    g,
    esi,
    prefixLen,
    tlvLen,
    tlv: g.subarray(prefixLen + 2, prefixLen + 2 + tlvLen),
  }
}

// 按账号派生 qimei36（合成值，结构合法但不是真机指纹）。同一账号恒定。
export function deriveQimei36(accountKey) {
  const key = String(accountKey || "").trim()
  if (!key) throw new Error("qimei36 需要账号标识")
  const h = createHash("sha256").update("mh-qimei:" + key).digest("hex")
  return h.slice(0, 24) + "3000" + h.slice(24, 32)
}

// 保留旧导出供兼容；新 544 格式不再使用 dev18 生成头部。
export function deriveDev18(accountKey, qimei36) {
  const key = String(accountKey || "").trim().toUpperCase()
  if (!key) throw new Error("dev18 需要账号标识")
  const qb = Buffer.from(String(qimei36), "hex")
  if (qb.length !== 18) throw new Error("dev18 需要合法 qimei36")
  return createHash("sha256").update(Buffer.concat([
    Buffer.from("marvis-dev18-v1\0"), Buffer.from(key), Buffer.from("\0"), qb,
  ])).digest().subarray(0, 18)
}
