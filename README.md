# 腾讯 Marvis for magpie

把腾讯 Marvis 的模型接进 [magpie](https://usemagpie.ai) 的非官方供应商插件。不用 API key，用 QQ 或微信登录。

本仓库基于 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)，上游已停更。Marvis 是腾讯的产品，本插件与腾讯无关。

## 安装

```bash
magpie plugin add github:xuanyi883-sudo/magpie-marvis
```

装完在 magpie 里打开 **供应商 → 添加 → 腾讯 Marvis**。

## 登录

| 方式 | 说明 |
| --- | --- |
| QQ 登录 / 微信登录 | 打开一个独立的浏览器窗口，授权完窗口自己关掉 |
| 从本机 Marvis 导入 | 需要本机装着并登录了 Marvis 客户端。**Windows 专属** |
| QQ / 微信登录（粘贴回调地址） | 给没有浏览器的机器用。在别处登录后，把地址栏里 `…marvis_oauth?login_type=QC&code=…` 整条粘回来 |

每个账号会分到一个独立的设备 guid，所以多个号能并存。**guid 换掉就会掉登录态**。

## 设备指纹

必需。上游从 2026-11-18 起要求每个请求带一枚真 qimei36，随机串和合成值一律返回 `4100404`。

这枚值**不是我们算的，是官方 Marvis 客户端在它的 Beacon SDK 里算的**，而且和这台机器、这个登录态绑定。所以能拿到它的路子只有一条：**用官方客户端生成，然后用它的结果**。

三条实测结论（2026-12-23，两个账号对照）：

| 请求形状 | 指纹 | 结果 |
| --- | --- | --- |
| 旧形状（`preload_summary` / `auto_discovery`） | 官方那枚 | 4100404 |
| 新形状（`agent_chat` / `main` / `login_type=6` / `reqScene=0`） | 第三方脚本申请的 | 4100404 |
| 新形状 | 官方那枚 | **200** |

也就是说：**请求形状和指纹值缺一不可**。第三方仓库脚本申请的指纹过不了门禁，README 里那条路是无效的。

### 拿到官方那枚指纹

macOS 上装一次官方 Marvis 客户端，登录，然后：

```sh
sh scripts/install-native.sh
```

它做两件事：把官方的 Beacon SDK 搬进插件 `native/`，并用 SDK 在这台机器上算出真 qimei36 写进 `~/.config/magpie-trae/marvis-qimei.json`。

| 官方来源 | 搬到插件哪 | 是什么 |
| --- | --- | --- |
| `Marvis.app/Contents/Resources/.env` | `native/keys.json` 的 `appKey` | `MARVIS_QIMEI_APPKEY` |
| `Marvis.app/Contents/Resources/build.json` | `native/keys.json` 的 `clientVersion` / `platformVersion` | 应用版本号 |
| `Marvis.app/Contents/Resources/native/beacon/beacon_napi.node` + `~/Library/Application Support/com.tencent.mac.marvis/services/BeaconAPI_Base.framework` | `native/` 下 | Beacon SDK 本体 |

跑完官方客户端可以卸载。**但那枚指纹要留着** —— 它和这台机器绑定，删了就又回到 4100404。

**官方客户端升级后重跑一次这个脚本**：`src/marvis/protocol.mjs` 和 `src/marvis/fingerprint.mjs` 优先读 `native/keys.json`，读不到才退回内置默认值。三个文件是一套，别只换一半。

### 不用原生 SDK 行不行

行，但要**自己把那枚官方指纹写进配置**：

```json
// ~/.config/magpie-trae/marvis-qimei.json
{ "qimei36": "官方客户端算出来的那 36 位十六进制值" }
```

实测：纯 JS 签名 + 这枚指纹，不装原生文件也能返回 200。插件优先用 `native/` 里的官方 SDK 算，算不出来就用这份配置。

第三方仓库 [Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 的 `tools/qimei36_gen.py` 申请的指纹**实测过不了门禁**，别用。

配置文件缺失或格式不对时，插件在本地报错，不会拿合成值去发请求。

### Windows

Windows 没有官方安装脚本。自行把 `beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll` 四个文件放进 `native/`，并手写 `native/keys.json`（`appKey` 用 `0WIN06Y06DKV1IUQ`）。凑不齐就退回配置文件那条路，但指纹得是官方客户端在**这台 Windows 机器**上算出来的那枚。

## 模型

2026-12-23 实测能用的 8 个（官方客户端用量表 + 直连上游两个账号确认）：

| 显示名 | 实际模型 | 能力 |
| --- | --- | --- |
| deepseek-v4.1-flash-official | DeepSeek V4.1 Flash 官方版 | 思考、工具、看图 |
| deepseek-v4.1-flash-external | DeepSeek V4.1 Flash 外部版 | 思考、工具、看图 |
| deepseek-v4-flash-official | DeepSeek V4 Flash 官方版 | 思考、工具、看图 |
| deepseek-v4.1-flash-external-antidowngrade | DeepSeek V4.1 Flash 外部版（防降级路由） | 思考、工具、看图，不受账号级改路由影响 |
| deepseek-v4-flash-volcengine | DeepSeek V4 Flash 火山引擎版 | 思考、工具 |
| hy4 | 混元 Hy4 | 思考、工具、看图 |
| hy4-flash | 混元 Hy4 Flash | 思考、工具、看图 |
| HY-Vision-2.0-instruct | HY-Vision 2.0 | 看图、OCR，上下文 32,000，不生图 |

`hy4` 和 `hy4-flash` 是腾讯自己的模型。

auto 家族（`main-auto`、`app-auto`、`file-auto` 等）按账号改路由、落点会漂，所以不在列表里。旧路由里写着的这些名字会自动改指向上表对应的模型，升级后不用手动改。

Claude 和 GPT 那几个槽位已经从代码里删干净了：实测免费账号一律返回 `4130001 无效模型id`，Marvis 本身没有付费套餐。

这份清单是实测结果，不是上游的完整注册表 —— 上游的注册表是加密下发的，读不到。上游上新模型后要重测。

## 计费

免费个人账号每天 1000 万计费 token，缓存读取免费，输入和输出各打五折，实际可用约 2000 万到 5000 万 token。

计费公式：`计费 token = 缓存读取 × 0 +（输入 + 输出）× 0.5`。一次 10,000 token 的对话，缓存命中 6,000，实际只扣 2,000。

额度用完后上游返回 403，magpie 按路由策略切到别的账号。

## 首行改写

上游有时会拦 system 提示词的第一行。供应商卡片上有两个开关：

- 被上游拒绝时改写首行（默认开）：403 时换成你写的那句重试一次
- 每个请求都改写首行（默认关，打开前会确认）

替换文本写在 magpie 的插件选项里：

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

只换 system 消息的第一行，第二行起原样。别写任何 agent 产品名，那正是上游拦的东西。开关点一下立刻生效，不用重启。

## 风控

上游返回 `4100404` 表示按设备指纹或出口拦了。插件会记一次设备级暂停（首次 10 分钟，之后按 10 / 20 / 40 / 80 / 120 分钟退避），暂停期内所有账号的请求都在本地拒绝，不再出网。

所以看到这条提示时别连发重试 —— 一次拒绝被放大成十几次，只会让冷却更长。等提示里的时间到了再试。

## 已知边界

- 非官方插件。Marvis 随时可能改协议。
- 登录态约 30 天，插件串行刷新 token。在 Marvis 客户端同时登录同一个号，两边会互相打掉登录态。
- 真 qimei36 必须自己提供：原生 Beacon 或配置文件，二选一。第三方脚本申请的指纹实测无效。
- 上游的模型注册表加密下发，插件里的清单靠实测维护，会滞后。

## 开发

```bash
npm test                              # 语义测试
npm run check                         # 合规检查
npm run maintenance                  # 发布前检查（版本、tag、CHANGELOG）
node --test tests/e2e-live.test.mjs   # 真实网关端到端，需要有效登录态
node scripts/probe-served-model.mjs  # 查账号实际被路由到哪个模型，退出码 2 = 有账号被降级
node scripts/probe-vision.mjs        # 查模型「说自己能收图」是不是真的
```

## 许可

MIT。详见 [LICENSE](./LICENSE)；来源与归属说明见 [NOTICE.md](./NOTICE.md)。
