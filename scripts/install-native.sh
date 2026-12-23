#!/bin/sh
# 从已安装的官方 Marvis 客户端取原生 Beacon 文件与协议常量到插件 native/。
#
# 只需运行一次；之后插件不依赖官方客户端。
#
# ⚠ 官方 Marvis 升级后要重跑一次本脚本 —— 它会重新读官方安装包里的
#   appKey / 版本号 / 原生二进制，三个文件一起换掉，别只换一半。
#
# 读的三处（官方客户端 → 插件）：
#   1. Resources/.env 的 MARVIS_QIMEI_APPKEY  → native/keys.json 的 appKey
#   2. Resources/build.json 的 version 与 MarvisAgent/MarvisGateway 组件版本
#                                              → native/keys.json 的 clientVersion / platformVersion
#   3. Resources/native/beacon/beacon_napi.node + 客户端 services/ 下的
#      BeaconAPI_Base.framework                → native/ 下的两个原生文件
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${MARVIS_APP:-/Applications/Marvis.app}/Contents/Resources"
SVC="$HOME/Library/Application Support/com.tencent.mac.marvis/services"

[ -d "$APP" ] || { echo "未找到官方 Marvis 客户端：$APP" >&2; exit 1; }
[ -f "$APP/.env" ] || { echo "未找到 $APP/.env" >&2; exit 1; }
[ -f "$APP/build.json" ] || { echo "未找到 $APP/build.json" >&2; exit 1; }
[ -f "$APP/native/beacon/beacon_napi.node" ] || { echo "未找到 $APP/native/beacon/beacon_napi.node" >&2; exit 1; }
[ -f "$SVC/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base" ] || { echo "未找到 $SVC/BeaconAPI_Base.framework" >&2; exit 1; }

mkdir -p "$ROOT/native/Frameworks"
cp "$APP/native/beacon/beacon_napi.node" "$ROOT/native/beacon_napi.node"
cp -R "$SVC/BeaconAPI_Base.framework" "$ROOT/native/Frameworks/"
ln -sfn Frameworks/BeaconAPI_Base.framework "$ROOT/native/BeaconAPI_Base.framework"

node - "$ROOT" "$APP" <<'EOF'
const fs = require("node:fs")
const path = require("node:path")
const [root, app] = process.argv.slice(2)

const env = fs.readFileSync(path.join(app, ".env"), "utf8")
const appKey = (env.match(/^MARVIS_QIMEI_APPKEY=(.+)$/m) ?? [])[1]?.trim()
const build = JSON.parse(fs.readFileSync(path.join(app, "build.json"), "utf8"))
const component = (name) => (build.components ?? []).find((c) => c.name === name)?.version ?? ""

if (!appKey) throw new Error(".env 里没有 MARVIS_QIMEI_APPKEY")

// ⚠ MarvisExt 里的 clientVersion / clientPlatformVersion 用的是**应用版本**
//   （官方 MarvisHost.log:584 两者都是 1.60.3111），不是 MarvisAgent / MarvisGateway
//   的组件版本 —— 组件版本另存一份备查。
const keys = {
  appKey,
  clientVersion: build.version,
  platformVersion: build.version,
  marvisVersion: build.version,
  agentComponentVersion: component("MarvisAgent"),
  gatewayComponentVersion: component("MarvisGateway"),
}
fs.writeFileSync(path.join(root, "native", "keys.json"), JSON.stringify(keys, null, 2) + "\n")
console.log("已写入 native/keys.json：", JSON.stringify(keys))
EOF

node - "$ROOT" <<'EOF'
const fs = require("node:fs")
const path = require("node:path")
const root = process.argv[2]
const keys = JSON.parse(fs.readFileSync(path.join(root, "native", "keys.json"), "utf8"))
const { createRequire } = require("node:module")
const m = createRequire(path.join(root, "native", "loader.cjs"))(path.join(root, "native", "beacon_napi.node"))
if (m.init({ appKey: keys.appKey, appVersion: keys.clientVersion }) !== 0) {
  console.error("原生 Beacon 初始化失败")
  process.exit(1)
}
const q = m.getQimei()
const p = JSON.parse(m.getCommonParams())
const out = path.join(process.env.HOME, ".config", "magpie-trae", "marvis-qimei.json")
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify({ qimei36: q }) + "\n", { mode: 0o600 })
console.log("已写入", out, "· qimei36 长度", q.length, "· guid 与 qimei36 一致：", p.guid === q)
EOF

echo "完成：native/ 下的三个文件（beacon_napi.node、BeaconAPI_Base.framework、keys.json）已与官方客户端同步。"
