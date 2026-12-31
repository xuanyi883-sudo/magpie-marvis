// 所有 loader 测试共用：把 HOME 指到一个带合法夹具指纹的临时目录。
// 生产代码在缺配置时 fail-closed；测试必须显式提供假配置，不能依赖开发机的真配置。
// 先装原生库加载拦截：隔离不靠环境变量开关单独兜底（见 offline-guard.mjs）。
import "./offline-guard.mjs"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "marvis-test-home-"))
mkdirSync(join(home, ".config", "magpie-trae"), { recursive: true })
writeFileSync(
  join(home, ".config", "magpie-trae", "marvis-qimei.json"),
  JSON.stringify({ qimei36: "0123456789abcdef012345673000deadbeef" }),
)
process.env.HOME = home
// 原生签名现在走官方 SDK 入口：离线测试用加载层假 SDK（见 offline-guard.mjs），
// 既不加载真实 .node，也不改生产代码的开关语义。
delete process.env.MARVIS_NATIVE_FINGERPRINT
process.env.MARVIS_OFFLINE_NATIVE_MOCK = "1"
// 离线测试不碰真实网络更新器
process.env.MARVIS_NATIVE_AUTO_UPDATE = "0"
process.on("exit", () => {
  try { rmSync(home, { recursive: true, force: true }) } catch {}
})
