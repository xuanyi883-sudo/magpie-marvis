// Windows 原生指纹诊断（只在 Windows 上跑）。
// 打印 Beacon SDK 每一步的返回值，看 getQimei() 是同步出值还是需要等异步回调。

if (process.platform !== "win32") {
  console.log("非 Windows 平台，跳过")
  process.exit(0)
}

import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const here = dirname(fileURLToPath(import.meta.url))
const dir = join(here, "..", "native", "win32")
const mod = createRequire(import.meta.url)(join(dir, "beacon_napi.node"))

console.log("exports:", Object.keys(mod).join(","))
console.log("typeof getQimei:", typeof mod.getQimei, "typeof getUskey:", typeof mod.getUskey)

const initCode = mod.init({ appKey: "0WIN06Y06DKV1IUQ", appVersion: "1.60.3800.870" })
console.log("init ->", initCode)

for (let i = 0; i < 20; i++) {
  let q
  try {
    q = mod.getQimei()
  } catch (e) {
    q = `ERR:${e?.message ?? e}`
  }
  console.log(`t=${i}s getQimei -> ${typeof q} ${JSON.stringify(q)?.slice(0, 80)}`)
  if (typeof q === "string" && /^[0-9a-f]{36}$/.test(q)) break
  await new Promise((r) => setTimeout(r, 1000))
}

try {
  const u = mod.getUskey("7800255", "marvisAgentTag=main&marvisScene=agent_chat&model=deepseek-v4.1-flash-official")
  console.log("getUskey len ->", String(u).length)
} catch (e) {
  console.log("getUskey ERR:", e?.message ?? e)
}
