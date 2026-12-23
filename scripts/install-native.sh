#!/bin/sh
# 从已安装的官方 Marvis 1.60.3111 取原生 Beacon 文件到插件 native/。
# 只需运行一次；之后插件不依赖官方客户端。
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="/Applications/Marvis.app/Contents/Resources"
SVC="$HOME/Library/Application Support/com.tencent.mac.marvis/services"
[ -d "$APP/native/beacon" ] || { echo "未找到官方 Marvis 客户端：$APP" >&2; exit 1; }
[ -f "$SVC/BeaconAPI_Base.framework/Versions/A/BeaconAPI_Base" ] || { echo "未找到 BeaconAPI_Base.framework" >&2; exit 1; }
mkdir -p "$ROOT/native/Frameworks"
cp "$APP/native/beacon/beacon_napi.node" "$ROOT/native/beacon_napi.node"
cp -R "$SVC/BeaconAPI_Base.framework" "$ROOT/native/Frameworks/"
ln -sfn Frameworks/BeaconAPI_Base.framework "$ROOT/native/BeaconAPI_Base.framework"
echo "已装好 native/，现在可从官方 SDK 读取本机真指纹。"
node -e "
const { createRequire } = require('node:module');
const m = require('$ROOT/native/beacon_napi.node');
if (m.init({ appKey: '0MAC06Y3ZMNM1MH4', appVersion: '1.60.3111' }) !== 0) process.exit(1);
const q = m.getQimei();
const p = JSON.parse(m.getCommonParams());
const fs = require('node:fs');
fs.writeFileSync('$HOME/.config/magpie-trae/marvis-qimei.json', JSON.stringify({ qimei36: q }) + '\n', { mode: 0o600 });
console.log('已写入 ~/.config/magpie-trae/marvis-qimei.json，qimei36 长度', q.length, 'guid 与 qimei36 一致：', p.guid === q);
" 2>/dev/null
