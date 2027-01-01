# 更新记录

> 每个版本一节，**一条一行**，说用户能感知的变化。
> 格式与规矩见 [UPDATING.md](./UPDATING.md)。

## 0.2.103 — 2027-01-02

**修（/v1/chat/completions 改走官方 Observation 模板通道，恢复对话与工具调用；学 pigman18/magpie-marvis）**

- chat 请求默认改走旧 HTTP Observation 模板通道：system 固定为官方 `web_fetch` 模板（2364 字，逐字取自 Marvis 1.60.3218 安装包的 ActionTools），原始 system / 工具定义 / 历史 / 工具结果折进 user 文本
- 上游拒绝 `tools` 字段，模型改为输出 `<tool_call>{"name":…,"arguments":…}</tool_call>` 文本；插件在流式 / 非流式响应里还原成标准 OpenAI `tool_calls`（`hy4-flash` 走 Observation JSON 包装策略再解包）
- 头部换成该通道的 observation 形状：`Marvis-Scene: observation_compressor`、空 `Marvis-AgentTag`、6 键 `Ual-Access-MarvisExt`、`conv_…`/`resp_…` 形式的会话 / 响应 ID；uskey 改用纯 JS 的 v2 布局（`uskey-v2.mjs`，504 字符）
- 4100406（模板通道也被拒）不再折叠 system 重试，直接提示「账号可能被上游标记」：2027-01-02 实测同一条请求健康账号 200、被标记的账号 4100406，换账号或稍后再试
- 旧路径保留：`MARVIS_LEGACY_ENTRY=0` 可切回；`/v1/messages`、`/v1/responses` 仍走旧路径
- 移植 pigman18/magpie-marvis 的 `legacy-entry.mjs`、`observation-template.mjs` 与 uskey v2 布局（MIT，见 NOTICE）

> 起因：2027-01-01 起上游 `/v1/chat/completions` 只放行官方 Observation 压缩器模板（5 个固定模板，system 精确匹配），自定义 system 或带 `tools` 一律 403 4100406。官方 Mac 1.60.3218 安装包里拿到了模板原文和官方 Observation 请求的形状；2027-01-02 真机实测：同一请求健康账号 200、被风控标记过的账号 4100406。

## 0.2.102 — 2027-01-02

**修（4100404 时自动换机器凭证）**

- 新增插件选项「被风控时自动换机器凭证（4100404）」（默认开）：命中 4100404 时申请一枚新 qimei36 并重试一次；10 分钟最多 3 枚；成功后计数清零
- 旧凭证池：被拒的凭证记入 `~/.cache/magpie/marvis-qimei36.pool.json`，超过 24 小时的旧凭证可验证复用（不占自动申请次数）
- qimei36 来源优先级：`MARVIS_QIMEI36` 环境变量 → 生成缓存 `~/.cache/magpie/marvis-qimei36.json` → 本机原生 Beacon 指纹 → 配置文件
- 非原生（换来的 / 环境变量 / 配置文件）qimei36 的 uskey 改由纯 JS 524 算法按这枚 qimei 现签；原生 qimei 仍走官方 Beacon SDK `getUskey`
- 移植 pigman18/magpie-marvis 的 qimei 申请协议（qimei-fullfake 等模块，MIT，见 NOTICE）

> 起因：2026-12-31 起的 4100404 是设备级封禁，停 40 多小时也没解。学 pigman18 的「4100404 自动换机器凭证」。2027-01-02 实测：换上新凭证后，用插件原来的 Mac 请求形状仍是 4100404；换成 pigman18 的 Windows 请求形状则变成 4100406（非法请求）—— 对应上游 2027-01-01 起「/v1/chat/completions 只放行官方 Observation 压缩器模板」的新门槛，那部分（legacy-entry）还没移植。

## 0.2.101 — 2027-01-01

**修（去掉会触发 4100404 的 stream_options）**

- 转发上游前删除请求体里的 `stream_options`：2027-01-01 起上游见到它会直接回 403 4100404 风控（社区同日实测，magpie 每个请求体都带它）；代价是流式响应不再带 usage 帧
- 说明：本机自 2026-12-31 00:16 起的 4100404 经排查是设备 / 账号组 / 出口层的风控（各种请求形状、全部账号、IPv4/IPv6 都被立刻 403），不是请求头或参数问题，需要停止触达等待解封

## 0.2.100 — 2027-01-01

**修（代码审查发现的问题）**

- `Marvis-Experiment-Id` / `Marvis-Model-Level` 的已学值改为按账号 + 模型分开记，不再跨账号共享；响应显式回空值时清掉那一项
- 修复图片 URL SSRF 守卫可被 `[::ffff:127.0.0.1]` 等 IPv4-mapped / NAT64 / 6to4 IPv6 写法绕过；DNS 解析集混进内网地址（`0.0.0.0` / `::` sinkhole 除外）时整体拒绝
- 修复钱包读取失败诊断在 ESM 里误用 `require` 导致现场文件从不落盘
- 补跨账号隔离、空值清理与 SSRF 回归测试

## 0.2.99 — 2027-01-01

**改（补齐官方引擎白名单里的三个请求头）**

- `Ual-Access-Login-Appid` 默认发官方配置值 `102033112`（`MARVIS_LOGIN_APPID` 可覆盖）
- `Marvis-Experiment-Id` / `Marvis-Model-Level` 有值才带：`MARVIS_EXPERIMENT_ID` / `MARVIS_MODEL_LEVEL`，或从上游 200 响应头的 `marvis-experiment-id` / `marvis-model-level` 学到同模型值后下次带回；没有值就不带，不编默认值
- 三个头都不参与 uskey 签名，busInfo 保持官方六段

## 0.2.98 — 2027-01-01

**改（按用户要求删除本地暂停功能）**

- 命中 4100404 后不再做本地 2 分钟暂停：删掉冷却记录与本地拦截，后续请求直接出网，仍返回 403 risk_blocked 并附原始返回
- 保留设备级 1 秒发起点闸门；同步清理测试与文档

## 0.2.97 — 2027-01-01

**改（busInfo 对齐官方六段形状）**

- uskey 的 busInfo 从 7 段（含 marvisConversationID）改成官方 MarvisEngine 模板的 6 段：marvisAgentTag / marvisResponseID / marvisScene / model / nonce / originOpenID
- 请求头仍照常带 Marvis-Conversation-ID，只改签名原文

## 0.2.96 — 2027-01-01

**修（按官方约定自动传入应用版本）**

- 改用官方 Beacon SDK 原生识别的 `BEACON_APP_VERSION` 环境变量传版本，初始化时自动生效，不再依赖手工 `setCommonParams` 补写（仅保留 Windows 兜底）

## 0.2.95 — 2027-01-01

**修（原生 SDK 内部 app_version 与上报版本不一致）**

- 实测发现 `init({appVersion})` 不会更新原生库内部公共参数 `app_version`（仍是 `1.0.0`），而 uskey 签名与事件上报都使用它；初始化后显式调用 `setCommonParams({app_version})` 对齐到真实客户端版本
- 补离线回归测试锁定 `setCommonParams` 必须被调用且版本一致

## 0.2.94 — 2027-01-01

**改（自动同步改轻并自动合并）**

- 定时任务改为只在 appKey 真变化时才替换 Beacon 原生库，版本变化只更新 keys.json / 默认版本 / 清单，不再无谓替换指纹算法文件
- 同步 PR 改为自动合并（仓库已启用 allow_auto_merge）

## 0.2.93 — 2027-01-01

**改（官方原生库自动同步，打通最后一环）**

- 新增 `scripts/sync-official-native.mjs`：调用 Marvis 官网公开分发接口查出最新 macOS 版本与 dmg 地址，下载后提取官方 Beacon 原生库、更新 `native/keys.json` 与 `native/manifest.json` 哈希清单；失败保持仓库原样
- 新增 GitHub Actions 定时任务（每日），检测到官方有新版本自动生成同步 PR，无需人工盯版本

## 0.2.92 — 2027-01-01

**改（原生模块在线静默自更新）**

- 新增 `native/manifest.json` 哈希清单与 `src/marvis/native-updater.mjs`：运行时静默检查仓库清单，有更高版本且每个文件 sha256 全通过才下载并缓存到 `~/.cache/magpie/marvis-native/` 生效
- 离线、超时、哈希不符或权限不足一律安静退回仓库自带的那套原生库，绝不阻塞或打断请求；`MARVIS_NATIVE_AUTO_UPDATE=0` 可关闭
- 同步官方 1.60.3218 的 macOS Beacon 原生二进制（`beacon_napi.node` 与 `BeaconAPI_Base.framework`），与 `keys.json` 版本一致

## 0.2.91 — 2027-01-01

**改（随仓库自带的官方原生模块版本对齐）**

- `native/keys.json` 与协议默认值同步到官方 macOS `1.60.3218`（`appKey` 未变，仍是 `0MAC06Y3ZMNM1MH4`），不再上报旧版本 `1.60.3111`
- 插件继续自带 mac / Windows 两套官方 Beacon SDK，装上即用，不需要安装官方 Marvis 客户端；指纹与 uskey 都由这套原生模块现算

## 0.2.90 — 2027-01-01

**修（4100404 官方签名回归）**

- ⚠ **破坏性**：macOS 与 Windows 的 uskey 一律改由官方 Beacon SDK 现签（`getUskey("7800255", busInfo)`），不再用 Windows 抓包模板本地伪造；签名拿不到时直接报错，不会拿合成值发请求
- 业务号从 qimei appKey 更正为官方引擎配置的 `uskey_busi_id=7800255`，SDK 两参数均为字符串；按平台分别用 `native/keys.json` 的 appKey 初始化 Beacon SDK
- mac 上报的平台与架构与 `X-Stainless-OS` 同源，不再一边报 Darwin 一边报 Windows；补全地址先去尾斜杠再匹配守卫，堵住绕过签名与冷却的入口
- `MARVIS_NATIVE_FINGERPRINT=0` 对所有原生入口生效；离线测试改为加载层假 SDK，全程零真实 `.node`、零 Beacon 遥测
- 更正文档「403 不放大」的说法：插件 fail-fast 不重试，但宿主对 403 仍跨账号轮询，防放大靠设备级本地暂停

> 起因：2026-12-31 4100404 排查。指纹是真值，但每次请求的 uskey 绕开了自带的官方签名库，且请求画像自相矛盾；两个平台的签名路径现已统一到官方 SDK。

## 0.2.89 — 2026-12-30

**修（4100406 内容过滤折叠重试）**

- 上游 `403 + 4100406 非法请求`（不接受 system 角色里的非空白文本）时把 system / developer 折叠成 user 重试一次，仍失败给 4100406 专属诊断，不再误报「首句身份指纹」
- 重试前复查设备级冷却，重试撞 4100404 记冷却并返回 `403 risk_blocked`，不再吞成内容过滤

## 0.2.88 — 2026-12-30

**修（4100404 风控防放大与本地暂停）**

- 本地设备暂停从 10→20→40→80→120 分钟递增退避改为固定 2 分钟，只吸收突发；旧版长冷却状态在升级后读取时清掉并写回，不会继续锁住老用户
- 设备级闸门提升为进程内单例，且只占住「发起点」而不等待完整响应，避免慢请求造成队头阻塞
- 首行兜底重试撞上 4100404 时记录设备暂停，不再吞成内容过滤；风控判断提到 401 之前，避免误报登录失效
- 冷却键与签名使用同一枚 qimei36，避免两次取值分叉；过滤入站 `x-magpie-*` 头，归一 `developer` / `max_completion_tokens` / `reasoningEffort` 参数形状
- 同步更新 README 与 FIX-4100404.md 的实测记录和排错顺序

## 0.2.87 — 2026-12-26

**修（Windows 自动读版本更可靠）**

- 安装根目录优先从 Windows 卸载项 `DisplayIcon` 反推（静默升级不改路径），再扫常见路径与 `MARVIS_CLIENT_ROOT`
- `Application\<版本>\` 按版本号数字大小选最高版本，不再按目录 mtime（静默升级可能改旧目录时间）
- README 里补上 Windows 实际路径示例

## 0.2.86 — 2026-12-26

**改（清理上一手作者留下的过期信息）**

- `package.json` 的 repository / bugs / homepage 改回本仓库 `xuanyi883-sudo/magpie-marvis`；选项说明与面板里的旧兜底句同步为当前实际值
- 内容过滤诊断的报错入口从上一位作者的 QQ 群改为本仓库 issue
- 关闭已由 PR #17 解决的旧 PR #16

## 0.2.85 — 2026-12-26

**改（运行时自动读本机客户端版本）**

- 新增 `src/marvis/client-version.mjs`：Windows 从 `%TEMP%/Tencent/Marvis/logs/MarvisHost.log` 等日志读最后一个 `clientVersion`，从安装目录 `Application\<版本>\` 读最近更新的平台版本；macOS 从 `Contents/Resources/build.json` 读
- 优先级：环境变量 > 本机客户端实测版本 > `native/keys.json` 默认值；官方客户端静默升级后插件自动跟上，不用再手动同步版本号
- 新增 `tests/client-version.test.mjs` 两条用例

## 0.2.84 — 2026-12-26

**改（同步 Windows 客户端版本）**

- `native/keys.json` 的 `win32` 节点与 `src/marvis/protocol.mjs`、`scripts/win-native-diag.mjs` 对齐 2026-12-25 实测值：`clientVersion 1.60.3800.870`（Agent）、`platformVersion 1.60.3800.92`、`applicationVersion 1.60.3800.108`
- README 补上 Windows 版本说明与环境变量覆盖方式

## 0.2.83 — 2026-12-26

**改（对齐 pigman18 的退避轮次保留）+ 文档（风控与实测说明）**

- 冷却到期后 2 小时内再触发 4100404，退避轮次继续往上走（10 → 20 → 40 → 80 → 120），不再每次从 10 分钟重来；超过 2 小时窗口才归零
- 新增 `FIX-4100404.md`：请求形状、真指纹与 uskey、4100404 触发条件、实测案例与排错顺序
- 新增 `tests/cooldown-backoff.test.mjs` 两条保留窗口用例

## 0.2.82 — 2026-12-25

**修（设备级串行闸门，压掉同一瞬间的并发突发）**

- 病因：magpie 的「测试全部模型」会在同一毫秒并发打 8 个模型（2026-12-25 22:31:21 实测 8 发 / 0.267 秒）。冷却检查在并发时全部读到「未冷却」，8 发一起出网，其中第一发撞 4100404 就把设备重新封上，表现为「不管换什么模型都风控」
- 修：`createDeviceGate()` 让同一进程所有账号与模型的请求串行排队、相邻两次间隔约 1 秒；排在后面的请求再读冷却，一旦前面撞风控就直接本地拦住，不再出网
- 本地复现：修前 8 并发 / 2ms 出网 8 次；修后同样 8 并发，第一发撞风控后累计出网 1 次、全部本地 risk_blocked；全成功场景 8 发出网跨度 7 秒
- 新增 `tests/device-cooldown.test.mjs` 两条闸门用例

## 0.2.81 — 2026-12-25

**修（设备级冷却按 qimei36 共享，不再按账号各算各的）**

- 根因：`loader.mjs` 三处调用冷却函数时把 `openid` 传进了 `qimei36` 参数，导致 `deviceKey()` 退回按 `guid` 记。上游按 qimei36 设备指纹判 4100404，5 个账号共用一枚指纹，却各自记冷却；一个账号冷却到期就发一发，轮流把同一枚指纹的封禁顶长，表现为「说两句话就被风控」
- 修：`deviceKey()` 优先按真 qimei36 记键，loader 传入真指纹；任意账号命中 4100404 后本机所有账号一起暂停，冷却期内零出网
- 新增 `tests/device-cooldown.test.mjs`：5 账号共享指纹场景，命中一次后累计出网必须恒为 1

## 0.2.80 — 2026-12-24

**改（按实测名字发请求）**

- `deepseek-v4.1-flash-external` 的 `apiId` 从 `deepseek-v4-pro-official` 改回同名 `deepseek-v4.1-flash-external`：两条槽位实测都回同一个模型，没必要让选 external 的用户发 pro 的名字
- 所有旧名字（含 `deepseek-v4-pro-official`、`deepseek-v4.1-flash-external-antidowngrade`、`file-auto` 等）归一到 `deepseek-v4.1-flash-external`；目录仍是 8 个，显示名与实测模型名一一对应

## 0.2.79 — 2026-12-24

**修（纠正 0.2.78 的过度合并）+ 改（只合并真重复的一对）**

- 0.2.78 把 V4.1 Flash 官方版、外部版/4pro 防降级、上一代 V4 Flash 揉成一条，是误判：实测这三者响应体里的模型名各不相同；本版恢复 `deepseek-v4.1-flash-official`（V4.1 官方版）、`deepseek-v4.1-flash-external`（V4.1 外部版，底层用固定防降级槽位 `deepseek-v4-pro-official`）、`deepseek-v4-flash-official`（上一代 V4 Flash）三条独立入口
- `deepseek-v4-flash-official` 与 `deepseek-v4-flash-volcengine` 同为上一代 V4 Flash 但通道不同：实测前者能看图、后者纯文本，各自保留
- 仅合并实测同一模型的 `deepseek-v4.1-flash-external-antidowngrade` 与 `deepseek-v4-pro-official`；对外目录 9 → 8 条，旧名字与下标全部保留归一映射

## 0.2.77 — 2026-12-24

**改（hy4-flash 显示名跟上 Hy4.1 flash 升级）**

- 2026-12-24 腾讯混元发布 Hy4.1 flash，腾讯云文档确认「Hy4 flash 已升级为 Hy4.1 flash，调用方式保持不变」；实测上游槽位仍是 `hy4-flash`，直接传 `hy4.1-flash` 会 4130001 无效模型id
- 对外显示名由 `hy4-flash` 改为 `hy4.1-flash`，实际请求的 `apiId` 仍为 `hy4-flash`；老路由里写 `hy4-flash` 照旧归一到这个槽位，升级不打断在用配置
- README 模型表与相关测试同步

## 0.2.76 — 2026-12-24

**改（登录方式只剩 QQ 登录与微信登录）**

- 删掉「从本机 Marvis 导入」入口（读客户端进程内存，Windows 专属）及其实现在 `src/marvis/desktop.mjs`
- 连带清理：几条错误提示原本让用户「改用从本机 Marvis 导入」—— 那条路已经没了，改成提示换一个 Chromium 内核浏览器；README 登录表与 `index.mjs` 注释同步
- 附带好处：插件**不再需要装官方 Marvis 客户端**（指纹算法来自仓库自带的 `native/`，与客户端无关）

## 0.2.75 — 2026-12-24

**改（把社区实测的风控规则写进提示与文档）**

- 冷却提示补上真实情况：这是**设备级**封禁，官方 Marvis 客户端会一起被拦（同一枚指纹、同一批账号）；社区实测上游封禁 **24 小时起步**（再次触发约 48 小时，严重的 1–3 天），插件的本地冷却只有 10~120 分钟，比上游短得多
- README 风控章节补上触发条件（同一账号约 **20 次/分钟**就会吃 4100404；共享出口 IP、刚登录的号也容易触发）与预防：在 magpie 里给本供应商把「每分钟请求数」设成 20
- 命中 4100404 后停手：别重试、别换号、别换 IP（继续打只会延长限制），先在本机官方客户端确认恢复

## 0.2.74 — 2026-12-24

**修（探测脚本不再把设备打进风控）+ 修（首次冷却 10 分钟）+ 新增（注册表逐条实测工具）**

- `scripts/probe-served-model.mjs`：发请求前先读插件自己的设备冷却状态，冷却中的账号**一个请求都不发**；两次请求之间默认隔 3 秒；撞到 4100404 立刻停止后续探测（退出码 3）
- 首次风控冷却从 20 分钟改回 **10 分钟**（`round` 索引错一格，`BACKOFF[0]` 永远用不上，与 README 不符）；新增 `tests/cooldown-backoff.test.mjs` 锁住退避序列 10 → 20 → 40 → 80 → 120
- 新增 `scripts/probe-model-registry.mjs`：把官方客户端配置里的模型注册表逐条实测（单账号、限速、冷却检查、撞风控即停），用来回答「注册表里那些槽位到底哪些能用」
- 起因：2026-12-23 晚连续探测把设备打进了 4100404 设备级风控 —— 官方客户端与插件一起用不了（客户端显示「当前环境有误」）

## 0.2.73 — 2026-12-24

**增（实测补上 qwen3-vision 模型 + 模型说明写清楚）**

- 实测补上第 9 个可用模型 `qwen3-vision`（上游槽位 `venus-vision-llm`）：能看图、能调工具，不思考，32k 上下文；上游响应里的模型名是 `server:279790`。`qwen3-vision` 直接当 model 传会 4130001 无效模型id，只能走槽位
- README「模型」一节重写：每个模型的显示名 / 上游槽位 / 是什么 / 能力 / 上下文，并解释 official / external / volcengine 这些名字的意思
- registry-entry 的模型摘要同步成当前 9 个实测模型

## 0.2.72 — 2026-12-24

**改（登录方式精简：只留 QQ 登录、微信登录、从本机 Marvis 导入）**

- 删掉「QQ 登录（粘贴回调地址）」「微信登录（粘贴回调地址）」两条入口（无头 / NAS 用的手动粘贴），登录列表只保留 QQ 登录、微信登录、从本机 Marvis 导入
- 删掉只被粘贴登录用到的 `pastedInputOf` 及对应测试
- README 同步：登录表去掉粘贴那行；Windows 指纹说明改成当前实际情况（官方 SDK 已随仓库打包进 `native/win32/`，不用自己拷 DLL）

## 0.2.71 — 2026-12-24

**修（Windows 指纹能用了：等异步 qimei36 出值）**

- 真 Windows 上实测发现：Windows 版 Beacon SDK 的 qimei 是异步算的 —— `init` 后立刻 `getQimei()` 返回 `null`，约 1 秒后再取才有 36 位真值（macOS 是同步立即出值）
- 新增 `qimei36Ready()` 轮询等待，`loader.mjs` 构造请求头前 `await` 它（最多等 5 秒，等不到会给出原因）；配置回退路径的 home 目录加 `os.homedir()` 兜底（Windows 没有 `HOME`）
- CI 新增 `windows-latest` 任务：真加载 `native/win32/` 的 Beacon SDK，验证 qimei36 是 36 位十六进制且两次一致、SDK uskey 非空；修复前实测 qimei 为空，修复后通过
- 顺手去掉 CHANGELOG 里 0.2.69 / 0.2.68 各重复一行的标题

## 0.2.70 — 2026-12-24

**修（新设备秒用：框架目录不再用符号链接，报错带真实原因）**

- `native/BeaconAPI_Base.framework` 里的 6 个符号链接全部换成真实文件 —— bun 安装时可能破坏 symlink，导致新设备上原生 SDK 加载失败、用户只看到误导性的「缺少指纹配置」
- 原生 SDK 加载失败不再静默：失败原因（缺文件 / init 返回码 / dlopen 错误）会写进报错信息，用户一眼看出问题在哪
- 判据：新设备装上插件、登录、直接发消息，无需任何手工步骤

## 0.2.69 — 2026-12-24

**改（Windows 也开箱即用：官方 Windows 版 Beacon SDK 随仓库分发）**

- 逆向 Windows 版安装器，找到组件下载接口（`/v3/marvis_client_update`，`scene: 2`），从官方服务器拿到 Windows 版 Beacon SDK 四件套（`beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll`）
- 四件套随仓库分发到 `native/win32/`，Windows 用户装上插件就自动算本机真指纹，不再需要手凑文件或写配置
- `keys.json` 加 `win32` 节点（Windows appKey `0WIN06Y06DKV1IUQ`、版本 `1.60.3800.108`）；`protocol.mjs` 和 `fingerprint.mjs` 按平台读取对应节点

## 0.2.68 — 2026-12-24

**改（仓库自带 macOS 版 Beacon SDK，装上就能算指纹）**

- `native/` 下的官方 macOS 版 Beacon SDK（`beacon_napi.node`、`BeaconAPI_Base.framework`、`keys.json`）随仓库分发：macOS 用户装上插件就自动算本机真指纹，不用装官方客户端、不用跑脚本、不用手填配置
- 实测确认：这三个文件里不含任何用户的指纹或账号信息，只是算法本体；拷到别的机器算出的是那台机器自己的指纹
- README 按此更新：macOS 开箱即用，Windows 仍需自行取四件套或用配置文件

## 0.2.67 — 2026-12-24

**改（README 说清指纹的真实来源）**

- README 的「设备指纹」一节按 2026-12-23 的对照实测重写：请求形状和指纹值缺一不可，旧形状配官方指纹、第三方脚本指纹配新形状，两个都被 4100404 拦
- 删掉「用 Marvis-proxy-public 的脚本申请指纹」这条无效路径 —— 实测那枚指纹过不了门禁；改成「必须用官方客户端算出来的那枚」
- 写清这枚值和机器、登录态绑定：官方客户端可以卸载，指纹要留着

## 0.2.66 — 2026-12-23

**改（README 按实测重写）**

- README 按当前实际状态重写：登录方式改成表、指纹分「原生 Beacon」与「配置文件」两条路、模型表换成实测的 8 个、补上设备级暂停的退避说明
- 修正 `scripts/probe-served-model.mjs` 的默认槽位（原来还是已删除的 `main-auto` / `deepseek-v4-pro-external`）
- 修正 `tests/e2e-live.test.mjs` 头部的跑法说明（文件已改名为 `.test.mjs`）

## 0.2.65 — 2026-12-23

**改（模型目录换成实测清单，官方升级后重跑脚本即可）**

- 对外模型目录换成 2026-12-23 实测在跑的 8 个：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4-flash-official`、`deepseek-v4.1-flash-external-antidowngrade`、`deepseek-v4-flash-volcengine`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`
- 旧槽位（`main-auto`、`deepseek-v4-pro-external`、`hy3-preview-agent`、`hy3-preview-agent-real`）从表里删掉，但老路由里的名字和旧数字下标会自动改指向上面这些新槽位，升级不用手工改路由
- 删掉 `claude-sonnet-4-6` / `claude-opus-4-6` / `gpt-5.4`：两个免费账号实测都回 `4130001 无效模型id`，Marvis 本身没有付费套餐，这三个名字来自老插件抄的上游注册表
- `scripts/install-native.sh` 改成从官方安装包自动读 `MARVIS_QIMEI_APPKEY` 与版本号，写入 `native/keys.json`；官方 Marvis 升级后重跑一次脚本即可同步三个文件（`beacon_napi.node`、`BeaconAPI_Base.framework`、`keys.json`），不必改代码
- 默认模型改为 `deepseek-v4.1-flash-official`

## 0.2.64 — 2026-12-23

**修（4100404：对齐官方 Mac 客户端身份与请求形状，不再依赖客户端运行）**

- macOS 上可按平台识别官方 Marvis 1.60.3111 的 `beacon_napi.node` 与 `BeaconAPI_Base.framework`，直接用原生 Beacon 生成并读取本机真 `qimei36`；`sh scripts/install-native.sh` 运行一次后即可卸载官方客户端，不再需要手填 `marvis-qimei.json`
- 请求头与 `MarvisExt` 对齐官方 Mac 客户端观察值：`agent_chat` / `main` / `login_type=6` / `reqScene=0` / `clientVersion` 与 `clientPlatformVersion` 为 `1.60.3111` / `X-Stainless-OS: Darwin`，并补上 `Marvis-Nonce`、`Ual-Access-Requestid`、`clientPlatform`、`clientPlatformVersion`
- 签名使用官方 Mac `MARVIS_QIMEI_APPKEY=0MAC06Y3ZMNM1MH4`，Windows 平台默认值与 Python KAT 保持不变
- `qimei36` 配置缺失或格式错时本地报错，不再发合成指纹；`4100404` 改为 `403` + 设备级暂停，不再让宿主把一次拒绝放大成十几次
- `scripts/probe-served-model.mjs` 兼容本机账号格式与签名版请求头，优先读取原生指纹

## 0.2.63 — 2026-12-20

**改（发布流程）**

- 删掉 release 工作流里的 npm 发布步骤：没有配 NPM_TOKEN，每次发版本都会红；插件从 GitHub 安装，不受影响
- 同步去掉自检里对应的两条 npm 检查，check 恢复全绿

## 0.2.62 — 2026-12-20

**改（显示名去掉 TENCENT 后缀）**

- 供应商显示名从「腾讯 Marvis TENCENT」改为「腾讯 Marvis」，与 pigman18 的做法一致
- 功能不变，只改显示文案

## 0.2.61 — 2026-12-20

**改（仓库改名）**

- 仓库改名为 `xuanyi883-sudo/magpie-marvis`，README 安装命令同步更新
- 功能不变

## 0.2.60 — 2026-12-20

**改（发布包清理）**

- 删除 `scripts/uskey-local.mjs` 重复副本，测试改为引用正式模块 `src/marvis/uskey.mjs`
- 用户可感知行为不变

## 0.2.59 — 2026-12-20

**改（免费账号不再看到用不了的付费模型）**

- 免费个人账号实测 `claude-sonnet-4-6` / `gpt-5.4-2026-03-05` 回 4130001「无效模型id」（套餐未授权），但这两个模型列在默认清单里，菜单里一直显示却用不了
- 新增 `PAID_SLOTS`，把 Claude Sonnet / Claude Opus / GPT-5.4 从对外模型目录隐藏；对外目录从 8 条减到 5 条，只留免费账号能用的 DeepSeek / HY / 视觉模型
- 内部 TABLE 与数字别名保持完整，`canonicalModelId("7")` 仍映射到 `hunyuan-turbos-vision`，老路由不受影响
- 有套餐的用户仍可在 magpie 里自行添加对应槽位

## 0.2.58 — 2026-12-20

**修（4100404：uskey 必须按请求现签，且需要真设备指纹）**

- 上游在 2026-11-18 加了 uskey 门禁：随机串一律 `4100404 请求被风控拦截`。本插件此前发的是本地合成随机串，因此对话持续 503
- 把 MiraiHub PR #55 的 uskey 算法移植成 JS，与 Python 参考实现逐字节一致（KAT）。uskey 按本次请求的七个字段现签，model / nonce / 会话 ID 只生成一次，签名与请求头同源
- 支持从本机 `~/.config/magpie-trae/marvis-qimei.json` 读真 qimei36；没有真指纹时才退回按账号派生的合成值。真指纹不进仓库
- 本分支实机验证：真指纹接入后真实对话返回 200 并正常出字。没有真指纹时仍会 4100404

## 0.2.57 — 2026-11-17

**改（4100404 风控的提示说清区别，issue #68）**

- 原来的文案只说「通常是一次性 uskey 用完了，重试即可」，但实测会出现**持续**的 4100404：同一设备/出口的
  4 个账号、11 个模型全部 `{"code":4100404,"msg":"客户端通用错误:请求被风控拦截"}`，换账号、换 UA 都一样
- 新的文案把两种情形分开：偶发一次 = 宿主重试即可；连续每次都这样 = 设备/出口被风控，停几分钟、别并发、或换出口（换账号没用）
- 状态码仍是 503 + `risk_blocked`（可重试语义不变，宿主重试逻辑不受影响）

## 0.2.56 — 2026-11-17

**修（发给上游的 UA 可能变成 `magpie/0.1.4342, AsyncOpenAI/Python 2.32.0`）**

- 模型网关要求 UA 是 Marvis agent 自己的 `AsyncOpenAI/Python 2.32.0`（换成浏览器/magpie 的 UA 会被 4100404 风控）
- 合并 magpie 传进来的头时按**原样**赋值，magpie 若用小写 `user-agent` 传自己的 UA，两处同名头会被 Headers 用逗号连成一条
- 改成**按小写判重**后再覆盖（Headers 实例 / 键值数组 / 普通对象三种形状都处理），本次实测三种形状的最终 UA 都是 `AsyncOpenAI/Python 2.32.0`

## 0.2.55 — 2026-11-17

**改（内置兜底首行换成 Marvis 自己的首句）**

- 默认首行 `You are a helpful assistant.` → `You are Marvis, Tencent's AI assistant.`：
  前者用的人太多，2026-11-17 实测已被上游 403；用厂商自己的身份句，黑名单不会反噬它自己的产品
- 同一批直打实测（只换 system 首行，其余不变）：
  `You are a helpful assistant.` → **403**；
  `You are Marvis, Tencent's AI assistant.` / `You are Marvis.` / `You are an AI assistant.` / `你是腾讯 Marvis 智能助手。` → **200**
- 这个句子只是**默认值**：`提示词首行替换` 留空时才用，用户写了就用用户的

## 0.2.54 — 2026-11-17

**修（首行改写只认 chat 的 `messages[]`：Anthropic / Responses 协议下等于空操作，issue #62 —— 由 @zhey80 用 `up_bytes` 差值定位）**

- 新增 `withFirstLineInBody` / `firstLineInBody`：一处按协议取/放 system 文本，always 与 403 兜底两条路共用
  - chat：`messages[]` 里第一条 `role: system`
  - **Anthropic（`/v1/messages`）：顶层 `system`** —— 字符串直接换；数据块数组只换**第一个** `text` 块，其余块与 `cache_control` 原样
  - Responses：顶层 `instructions`
- 门禁从「只认 `/chat/completions`」放宽到 `/messages`、`/responses`：不放行的话那两种协议会被整个短路，改写一次都跑不到
- **内置兜底句换成 `You are an AI assistant.`**：2026-11-17 直打实测 `You are a helpful assistant.` 已经是 403，
  也就是说旧默认值让 `first_line_fallback` 变成空操作；同批实测 `You are an AI assistant.` / `You are an assistant.` /
  `You are a coding assistant.` 都是 200
- 用例 +4：顶层 `system`（字符串）、顶层 `system`（数据块，带 `cache_control`）、顶层 `instructions`、403 兜底认顶层 `system`

## 0.2.53 — 2026-11-17

**改（不再自动猜「哪句首行能过」：白名单改写整套删掉，首行只由用户自己写）**

- 删掉 `IDENTITY_SENTENCES`（DSH / Claude Code / Codex / ZCode 等「已知身份句 → 等价句」表）、
  `IDENTITY_PHRASE_TEST` 与两个改写函数：合并一句新首行进白名单，很快也会被上游拉黑，跟着猜只是军备竞赛
- 现在插件只做两件事：`first_line_always` 把每个请求的 system 首行换成**你写的那句**；
  `first_line_fallback` 在被 403 拦下后换成那句重试一次（首行已经是那句就不再白试）
- 403 文案改成「首行请自己写」：指向 设置 → 插件 → 本插件「选项」的 `提示词首行替换`，并保留进群反馈
- 用例同步：删掉 11 条白名单改写用例，新增「200 时任何身份句都不改写」「403 时首行已是那句则不重试」
- README 的「首行改写」一节重写（旧版还写着「两个都关 = 只走内置白名单」）

## 0.2.52 — 2026-11-17

**修（中文界面下选项开关折行压到「模型」行）+ 保留「在哪改文本」的指向**

- 采纳 @pawamamama 的 #59：magpie 的 `label ≤ 60` 是**按字符数**校验，中文能过；
  但一个汉字约两列宽，40 字≈80 列 —— 窄窗口就折行，而选项行只预留一行高度，第二行直接压到「模型」区块上
- 两条 `labels.zh` 收到一行放得下的长度，并在 always 上留了个短指向：`每个请求都改写首行（文本在「选项」里）`
- 用例加一条「中文 label ≤ 24 字」的显示宽度上限（原来只查 magpie 的 60 字符上限）

## 0.2.51 — 2026-11-17

**改（选项的键名换成中文：`提示词首行替换`）**

- 那个键是我们自己起的名字（magpie 只要求选项的值是一个对象），所以直接改成中文：
  `{ "提示词首行替换": "You are a helpful assistant." }` —— 设置 → 插件 → 本插件「选项」框里
  看到的就是这一句，把引号里换成自己的话、保存即可，不用猜 `text` 是什么
- 默认值仍然写在这（示例即默认）；老版本存过的 `{"text": …}`（0.2.50）与
  `{"firstLine": {"text": …}}`（≤0.2.49）继续读，不用手动迁移
- 面板写回同一个键，并顺手收掉老的 `text` / `firstLine`

## 0.2.50 — 2026-11-17

**改（首行文本改成在「设置 → 插件」那一行的选项框里改：一个键 `text`，默认值就写在那）**

- 插件选项从 `{ "firstLine": { "mode": "blocked", "text": "" } }` 瘦成一个键：`{ "text": "You are a helpful assistant." }`
  —— 那个框是 magpie 的通用 JSON 编辑器（值必须是对象，写字符串会被拒），键越少越好改；
  示例就是**默认值**，点「选项」看到的那句就是要用的那句，把引号里换成自己的话、保存即可
- loader 优先读 `options.text`；老版本存下的 `{ "firstLine": { "text": … } }` 继续读（不用手动迁移）
- `mode` 不再写进 JSON：改不改由卡片上那两个开关决定（`first_line_fallback` / `first_line_always`）
- 面板（供应商编辑器里的「首行文本」）同步读写 `text`，保存时把老的 `firstLine` 键收掉
- 开关的 label 加长到 43 字：magpie 的选项行按内容宽度排，太短整行会缩到中间

## 0.2.49 — 2026-11-17

**修复（选项的第二行还是压到「模型」上：一条开关只能占一行）**

- 两条开关的 `description` 全部删掉，说明并进 `label`（≤60 字符）。magpie 的 `.plugin-options`
  是 flex 的 `.stack`，但每个选项**只预留一行高度**：多画一行 description，那一行就压到下一个
  field（模型列表）上 —— 0.2.47 / 0.2.48 的两次缩短都只是把溢出变短，没消除
- 插件的渲染改不了（`pluginOptionsField` 在 magpie 里），能改的只有「一条只占一行」
- 用例改成锁这条：任一开关出现 `description` / `descriptions` 就失败

## 0.2.48 — 2026-11-17

**修复（说明文字压到模型行）+ 改版（首行文本：点按钮弹输入框）**

- 两条开关的 `description` 缩短到**一行画得完**（zh ≤48 字符、en ≤120）：magpie 按一行算行高，
  第二行不会撑高，会直接压在下面的「模型」区块上（实测截图）。用例加了这条上限防回归。
- 首行文本面板改成**一行 + 按钮**：`首行文本  当前值  [设置…]`，点「设置…」弹出原生 `<dialog>`，
  里面是输入框和「取消 / 保存」两个按钮；保存时才写一次 `firstLine.text`（`options.set` 是整份替换、
  一秒最多一次，仍然整份展开写回）。面板本身只有一行高，不再把编辑器撑高。
- 面板用例同步：写回挂在「保存」按钮的 submit 上，禁止边打字边写（原来是 1.2s 防抖）。

## 0.2.47 — 2026-11-17

**修复（开关没置顶：漏了 `placement: "top"`）**

- 我上一版说「插件侧无法置顶」是**错的**：magpie 早就支持 `auth.options[i].placement: "top"`，
  写了就画在**账号下面、路由上面**（magpie 仓库 issue 5269；渲染侧 `pluginOptionsField(sub, top)`
  按 `o.placement === "top"` 分组，Go 侧字段 `json:"placement,omitempty"`）
- 两条开关（`first_line_fallback` / `first_line_always`）都加上 `placement: "top"`
- README 更正对应的错误说法；用例加一条断言「每条都必须 top」，防止以后新增开关漏掉
- ⚠ 面板（首行文本输入框）**没有**位置字段，仍只能追加在编辑器末尾 —— 想让输入框也置顶需要上游支持
- 验收：测试 185 项中 181 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.46 — 2026-11-17

**新增（首行文本的输入框：供应商卡片里的面板）**

- 开关已经由 magpie 原生渲染（`auth.options`，只支持布尔）；**文本没有原生控件**，
  所以补一个 `magpie.panels`（slot: provider）面板：一个输入框 + 回车/失焦自动保存，
  写的是同一份 `firstLine.text`，与「每个请求都改写首行」开关配套
- 位置由 magpie 决定：`app.js` 里 `ed.append(slot)` 在**编辑器末尾、取消/保存之上**，
  开关那两行在它的上方（`pluginOptionsField` 固定插在「高级」之前）—— 两者都无法置顶
- 面板只在 provider 编辑器里出现；`options.set` 是整份替换 + 一秒最多一次，
  所以写回展开读到的整份 opts，输入防抖 1.2s
- 新增 `tests/panel-manifest.test.mjs`（5 项）：清单形状 / files 白名单带面板文件（漏了就是空白）/
  必须加载 bridge 且用 options.get+set / 写回保留别的键 / 面板不许自己 fetch
- 验收：测试 184 项中 180 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过；
  `npm pack --dry-run` 里能看到 `panel/first-line.{html,js,css}`

## 0.2.45 — 2026-11-17

**修复（开关放错层：0.2.44 的 provider 面板换成 magpie 自带的 `auth.options` 开关）**

- 0.2.44 用 `magpie.panels` 在供应商编辑器里开了个 iframe 面板 —— 机制没写错，但对这件事是**绕远路**：
  面板清单要窗口重载才刷新，装完看不出变化；而且它要维护一套 HTML/JS。
- magpie 本来就有这个扩展点（`auth.options`，#2038，`internal/plugin/host.js` 的 `optionsOf`）：
  插件声明 `{key, label, description?, default?, confirm?, labels?, descriptions?, confirms?}`，
  magpie 在**供应商编辑器**里每条画一行 Off/On，点一下立刻保存，插件用
  `input.magpie.option("marvis", key)` 现读 —— **不用重启、不用窗口重载**
- 两个开关：`first_line_fallback`（默认开，被 403 拦下时换兜底句重试一次）、
  `first_line_always`（默认关，每个请求都改写；开了先弹一次确认）
- 自定义首行文本仍在插件选项 JSON 里（`firstLine.text`，留空 = 内置兜底句）
- 删掉 `magpie.panels` / `panel/*` / 对应的 4 个面板用例；新增 `tests/plugin-options.test.mjs`（4 项），
  按 magpie 的校验规则锁住开关形状（key 正则、label ≤60、default 布尔、zh 文案、最多 16 条）
- 验收：测试 179 项中 175 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.44 — 2026-11-17

**新增（provider 编辑器里的「首行改写」面板：开关 + 输入框，不用手写 JSON）**

- `magpie.panels` 声明一个 `provider` 槽的面板（`panel/first-line.html`），它会出现在**每个 provider 编辑器**里：
  一个 `mode` 下拉（off / blocked / always）+ 一个「首行文本」输入框，改完自动保存
- 面板通过 `_magpie/bridge.js` 的 `magpie.options.get()/.set()` 读写**本插件自己的**选项 ——
  与 JSON 编辑框改的是同一份 `firstLine`，两条路等价
- `options.set` 是整份替换 + 一秒最多一次：写回时展开读到的整份 opts（不抹掉别的键），输入防抖 1.2s
- 新增 `tests/panel-manifest.test.mjs`（4 项）：面板清单形状 / `files` 白名单里必须带面板文件（漏了就是一块空白）/
  provider 槽必须走 bridge 且覆盖三档 / 写回必须保留别的键
- 验收：测试 179 项中 175 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过；
  `npm pack --dry-run` 里能看到 `panel/first-line.{html,js,css}`

## 0.2.43 — 2026-11-17

**新增（降级自查探针）+ 文档更正（降级落点不是固定值）**

- `node scripts/probe-served-model.mjs`：绕开 magpie、用插件自己的 `llmHeaders()` 直连上游，
  逐账号打印 `main-auto` / 防降级槽位的**实际服务模型**；有账号与声明不一致时退出码 2。
  只读本机账号文件、不写任何配置，供应商关着也能跑（issue #43 的建议 3）
- 文档更正：被改路由的号会落到**某个旧快照**，而旧快照的名字**不固定** ——
  已知出现过 `deepseek-v4-flash-ga-260731`（#13）与 `deepseek-v4-flash-202605`（#43）。
  #15 里把落点写成固定值的那句不再成立；判定只认响应体里的 `model`
- 新增 `expectedServedModel()`：比之前先剥掉我们自己的 `-antidowngrade` 显示后缀 ——
  第一版探针直接拿显示名比，把 4 个正常账号全判成「被降级」（实测踩到的坑，用用例锁住）
- 新增 1 个用例；README 增加「你的号被降级了没有」一节
- 验收：测试 175 项中 171 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过；
  本机 4 账号 × 2 槽位实跑 8/8 与声明一致

## 0.2.42 — 2026-11-17

**新增（首行兜底开关：`firstLine.mode` / `firstLine.text`）**

- 整句白名单只覆盖「已知客户端的默认首句」；用户改过的首句、新客户端、没见过的写法仍然 403。
  新增插件选项（设置页里的 JSON）：`{"firstLine": {"mode": "blocked", "text": ""}}`
  - `off`：只走白名单（等于 0.2.41 的行为）
  - `blocked`（默认）：先按原样发；被 403「非法请求」拦下时，把 system 首行换成兜底句**重试一次**
  - `always`：每个请求都把首行换成 `text`（优先级高于白名单，适合「提示词根本改不了」的客户端）
- `text` 留空 = 内置兜底 `You are a helpful assistant.`（不含任何 agent 产品名，实测 200）；
  选项写坏（未知 mode / 非字符串 / 整个 options 是坏 JSON）一律退回默认，绝不让请求失败
- 重试**每次重新签 uskey** —— 它是一次性的，复用会直接撞风控，看起来像另一类故障
- 只换 system 消息的**第一行**，第二行起原样；没有 system 消息就不重试（不凭空插一条）
- 新增 5 个用例：默认 retry（两次都被拦仍给诊断）/ retry 成功直通 200 / off 不重试 /
  always 直改且优先于白名单 / 选项写坏退回默认
- 验收：测试 174 项中 170 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.41 — 2026-11-17

**变更（身份句改写：正则形状匹配 → 整句白名单）**

- 只对**主流客户端的默认首句**做整句替换（表里 11 条，逐条实测 403 → 200）；
  **用户自己改过的首句一个字节都不动** —— 不跟用户的修改打架，也不可能被二次改写
- 前缀稳定：同一客户端每次替换结果相同 ⇒ 上游前缀缓存照常命中。
  正则那种「形状像就改」在用户微调首句后仍然改写，前缀反复变、缓存反复失效（本次要解决的问题之一）
- 中文身份句实测原样就 200 ⇒ 从改写表移除（之前会做无谓的连字符替换，纯属让前缀变化）
- 403 文案改口径：默认首句走白名单自动换；改过首句的请求不动，仍被拦就把 system 首行贴出来加一行
- 新增 4 个用例：改过的首句不动 / 整句精确匹配（大小写、改词都不动）/ 句末标点归一 / 只替换第一句
- 验收：测试 169 项中 165 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.40 — 2026-11-17

**修复（Claude / Codex 的改写规则已经变成空转：产物照样 403）**

- 2026-11-17 复测 0.2.32 起的连字符改写产物：`You are Claude-Code, …` /
  `You are a coding agent running in the Codex-CLI, …` **仍然 403** —— 规则在跑，
  改完上游照样拦，用户看到的现象和没装插件一样（issue #36 / #41 的表里都记着）
- 上游认的是**第一句的形状**：`You are <产品名>` 当主语就拦，插字符不管用；**拆主语**才放行。
  实测（同一分钟、只换 system 首行）：`You are a coding agent, running in the Codex CLI, …` → 200、
  `You are an agent, Claude Code, …` → 200、`You are an agent, Claude-Code, …` → 200、
  `You are an agent, Claude.` → 200
- 改写改成「插一个逗号 + 泛指名词」：**名字一个字符都不删**，模型仍然知道自己是哪个客户端；
  老形态（`Codex-CLI` / `Claude-Code` / 裸 `You are Claude.`）继续被救回来
- 新增 2 个用例（老形态救回 / 幂等），改写产物与用例期望一起更新
- 验收：测试 166 项中 162 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.39 — 2026-11-17

**修复（ZCode 的身份句没被覆盖，整个客户端 403）**

- 2026-11-17 实测（同一分钟、只换 system 首行）：`You are ZCode, …` / `You are ZCode.` → 403，
  `You are Z-Code, …` → 200，`You are Zed, …` / `You are a helpful assistant.` → 200
  —— 这条的判据仍是字面量 `ZCode`，插连字符有效（**与 0.2.38 那条 DSH 的结论不是一回事**，别混）
- `IDENTITY_PHRASES` 补 `You are ZCode → You are Z-Code`，`IDENTITY_PHRASE_TEST` 同步补
  `You are\s+ZCode\b`；ZCode 的系统提示词**不可配置**，插件不改写就等于这个客户端完全不能用（issue #38）
- 403 文案改成「常见身份句插件已自动改写；仍被拦说明这句还没覆盖，把首行带到群里」——
  原来只教 `powered by → running in`，对 ZCode 这类提示词改不动的客户端是空建议
- 新增 4 个用例：长短两种 ZCode 写法改写 / 无关首句不误伤 / 已写成 `Z-Code` 不再动 / 诊断与改写同集合
- 验收：测试 165 项中 161 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.38 — 2026-11-16

**修复（连字符形态失效，改成换句式；报错文案写明根因与修法）**

- 2026-11-16 实测：`DeepSeek-Harness` / `Claude-Code` 这些**连字符形态也被拦了** ——
  上游把判据从「词对之间插字符就不认」收紧成「`You are an AI agent` + `DeepSeek`」，插字符不再管用
- 改写改成**换句式**：`powered by` → `running in`（等长、语义不变），
  `You are an AI agent running in DeepSeek Harness.` 实测 200；倒装/`inside` 也放行
- 报错文案写明**根因与修法**：「系统提示词首句被当成身份指纹（不是密钥或登录问题）」+ 具体改法
  + QQ 群 451129479，让用户那边的 agent 看了报错就能自己动手修
- 验收：测试 162 项中 158 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.37 — 2026-11-16

**修复（URL 图片：DNS 里混一条 0.0.0.0 就把整个域名拒掉）**

- `assertPublicHttpUrl()` 原来对 DNS 记录**逐条否决** —— 开了 DNS 过滤 / sinkhole 的机器上，
  `cdn.jsdelivr.net` 会解析成「3 条 Cloudflare IPv6 + 2 条 `0.0.0.0`」，于是整条外链图被拦
  （issue #34：curl 走 IPv6 取图 200，插件回 `400 invalid_image`）
- 改成：**只要还有一条公网记录就放行**，一条不剩才拒；字面 IP 那条分支仍然严格拒绝，SSRF 面不变
- 新增 2 个用例：混合记录（IPv6 + `0.0.0.0`）放行 / 全保留地址仍拒
- 验收：测试 162 项中 158 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.36 — 2026-11-16

**修复（`deepseek-v4-pro-external` 漏了识图能力声明）**

- 该槽位上游回的是 `deepseek-v4-1-flash-261017`，与 `main-auto` 同一个模型；0.2.26 给 `main-auto`
  补了 `vision: true`，这条漏了 —— 结果选中它时 `attachment` / `modalities.input` 全为假，传不了图
  （贡献：@xxhhlk，PR #32）
- 作者实测：两个槽位对同一张带字 PNG 都读出 `MAGPIE-VISION-TEST 42`
- 验收：测试 160 项中 156 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.35 — 2026-11-15

**修复（403 一律指引到群，不再按指纹判定）**

- 报错分流从「命中已知身份句才算内容过滤」改成「**403 + 非法请求就给统一提示**」
- 理由：上游指纹在持续扩大（英文 → 中文 → 还没见过的写法），按指纹判定永远漏
  —— 0.2.34 刚给中文补了一条规则，下一版还会有别的。而 403 + 这个组合目前只出现在
  内容过滤上（模型无权限是 400「无效模型id」）
- **改写仍按指纹精确执行**（避免改无关内容），只有**诊断**放宽：宁可多给一句「进群」，
  也不把人甩回宿主那句「API 密钥无效」
- 验收：测试 160 项中 156 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.34 — 2026-11-16

**修复（中文 / 本地化身份句既不自动改写、也不给诊断）**

- 触发：system 首行是中文身份句（如 `你是一个由 DeepSeek Harness 驱动的 AI 智能体。`）时，上游同样回
  403 `4100406 非法请求`；但 0.2.29 起的三条改写规则都是英文整句模板，中文一句都不匹配 ——
  于是既不自动改写（用户照旧撞墙），也不进 `content_filtered` 诊断（宿主照旧显示「API 密钥无效」）
- 判据统一成「system 首行 + 词对 + 单个空格」：改写与诊断共用同一个集合，中文规则一并补上；
  顺带补上 Codex 身份句的诊断分支（此前只有 DSH 与 Claude 两条），改写限定在 system 角色的第一行
- 验收：`node --test` 157 项全过（新增 5 项：中文改写 / 中文诊断 / 非首行与 user 角色零改动 /
  全小写与句末叹号 / Codex 诊断）

## 0.2.33 — 2026-11-15

**修复（内容过滤的报错改成一句话，并指向 QQ 群）**

- 文案从两段式（点名 `You are an AI agent powered by DeepSeek Harness.` / `You are Claude Code…`）
  改成统一一句：**「上游内容过滤拦截（非密钥或登录问题），修复方法见 QQ 群 451129479。」**
- 为什么不点名具体 agent：被拦的可能是很多家，写死一家会在别家命中时把人带偏；而且 0.2.32 起
  身份句已在本地自动改写，走到报错这一步时已经不能断定就是那两句 —— 原来的说法是推断冒充结论
- 两个 403 分支合并成一个，以后新增指纹不用再加分支
- 验收：测试 156 项中 152 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.32 — 2026-11-15

**修复（Codex / Claude Desktop 的新会话 403）+ 补齐 DeepSeek 推理挡位**

- 身份句改写扩到三家：`DeepSeek Harness`、`Codex CLI`、`Claude Code` 都换成连字符形态
  （`DeepSeek-Harness` / `Codex-CLI` / `Claude-Code`）—— 2026-11-15 直打上游实测：
  原句 403「非法请求」，连字符 200；只改身份短语里的一个空格，其余字节不动（贡献：@BangShou1st）
- 背景：Marvis 的内容过滤按「产品身份」定点拦截；新会话会把身份句放在 system prompt 开头，
  老会话续聊不会 —— 所以表现是「老会话能用、新会话全 403」
- DeepSeek 两条 4.1f 条目补 `variants: low/high/max`：不声明时 DSH 接入页的 `reasoningEfforts`
  会缺这组挡位，Codex 目录则生成 low/medium/high/ultra（缺 max）（贡献：@BangShou1st）
- 保留 0.2.31 的兜底诊断：改写生效后若仍 403，错误信息仍会指出命中哪句身份声明
- 验收：测试 158 项中 154 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.31 — 2026-11-15

**修复（Claude Code 的身份句被上游拦时，错误信息能指路）**

- 触发：上游 403 + 请求体含 `You are Claude Code, Anthropic's official CLI for Claude.`
  （2026-11-15 实测，错误码 `4100406`，issue #26）
- 命中时返回 `content_filtered` 并给出可执行改写（`Claude Code` → `Claude-Code`，实测放行）；
  **只诊断、不替第三方工具改 prompt** —— 改不改是调用方自己的决定
- 顺带测到：`You are a Claude agent, built on Anthropic's Claude Agent SDK.` 这句**不触发**
- 验收：测试 150 项中 146 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.30 — 2026-11-15

**测试（锁住「门禁」语义：只改会被拦的形态，用户已修好的一个字节都不动）**

- 新增用例覆盖三种「用户自己已经修过」的形态：连字符 `DeepSeek-Harness`、破折号 `DeepSeek — Harness`、
  以及整句已被移出 —— 这些都必须**原样发出**
- 背景：0.2.29 的改写用的是精确正则 `(…DeepSeek)\s+(Harness)`，本来就只命中「单个空格」的原始形态；
  但当时没有测试锁住，以后谁放宽正则就会变成「无差别替换」，跟用户自己在 DSH 侧的修复打架
- 验收：测试 149 项中 145 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.29 — 2026-11-15

**新增（自动改写会被上游内容过滤拦下的那句 system prompt）**

- 请求体里出现 `You are an AI agent powered by DeepSeek Harness.` 时，自动把两个词之间的空格换成
  连字符（`DeepSeek-Harness`）—— **语义不变，但能过内容过滤**（issue #22 实测：连字符与破折号都放行；
  加在句末的感叹号 / 逗号、双空格、纯小写、后置括号**全都还是 403**）
- 用户**不用改 DSH 配置**：不用关 `includeHarnessIdentity`，也不用动 profile
- 只动这一处，其余消息一个字符都不碰；改写后若仍 403，0.2.28 的诊断文案照旧生效
- 验收：测试 148 项中 144 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.28 — 2026-11-15

**修复（403「非法请求」时给出能指路的错误，而不是让宿主显示「API 密钥无效」）**

- 触发条件：上游 403 + 请求体里含 `You are an AI agent powered by DeepSeek Harness.`。
  2026-11-15 实测：这句会被 Marvis 内容过滤**精确**拦下（少一个词就不触发），见 issue #22
- 命中时返回 `content_filtered` 并写明解法（关掉 DSH 的 `includeHarnessIdentity` 或改写开场白）；
  **不拦请求、不改 prompt** —— 只把错误文案从误导改成可执行
- 没命中标识句的 403 仍然原样透出，不误判
- 验收：测试 146 项中 142 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.27 — 2026-11-15

**新增（卡片上显示额度重置时间）**

- `auth.usage` 的主窗口补 `resetsAt`：按**北京时间每天 0 点**推算（issue #12 确认的规则）。
  上游 `/v3/marvis_get_wallet` 不返回重置时间，所以这里是固定规则推算，规则变了只改 `nextResetAt()`
- ⚠ 它**只影响卡片显示**：路由排序只读 `used`，给 `resetsAt` 不会让这个号排得更前
  （排序是 magpie 按剩余额度算的，插件给不了优先级）
- 验收：测试 144 项中 140 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.26 — 2026-11-15

**修复（`main-auto` 被声明成不收图，贴图直接 400）**

- `main-auto` 补 `vision: true`：上游 `deepseek-v4-1-flash-261017` 本来能识图，但 TABLE 里没标能力
  ⇒ 默认槽位被声明成 text-only ⇒ magpie 在入口就把带图请求 400 掉（定位来自 @ATCThunder，issue #8）
- 图片输入归一：http(s) 图片 URL 下载后转 `data:` URI（含 SSRF 防护、禁重定向）、裸 base64 补成
  data URI、Anthropic `image/source` 显式转换 —— 转不了时本地 400，不再静默丢图
- README 的模型清单去掉已不存在的「DeepSeek V4 Pro」，并注明两条 V4.1 Flash 路由都能识图
- 验收：测试 143 项中 139 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.25 — 2026-11-15

**修复（0.2.23 的「防降级」条目会让部分客户端卡死）**

- 该条目的显示名从 `deepseek-v4-1-flash-261017 (防降级)` 改为
  `deepseek-v4-1-flash-261017-antidowngrade` —— **纯 ASCII，不带空格与全角括号**
- 原因：显示名带非 ASCII 字符时，VS Code Copilot 里选中它会一直停在回复阶段（同一条在 DSH 下正常），
  模型名会被客户端拿去做 header / URL 处理，非 ASCII 在那一层会出问题（issue #15）
- 旧显示名保留归一映射：已经写好它的路由组升级后照常工作，不会 `400 无效模型id`
- 新增回归测试：**所有模型的显示名必须是纯 ASCII** —— 防止再有人给它加中文后缀
- 验收：测试 128 项中 124 通过、4 项因未注入 live 凭据跳过；合规检查 42 项全过

## 0.2.24 — 2026-11-13

**新增（无头宿主：粘贴回调地址登录）**

- 新增两条登录方式「QQ 登录（粘贴回调地址）」「微信登录（粘贴回调地址）」：宿主把授权页交给用户自己的浏览器，
  登录完把地址栏里那条 `…marvis_oauth?login_type=…&code=…&state=…` 粘贴回来即可换登录态
- 适用于 magpie 跑在无浏览器、无显示的容器/服务器上（原「隔离浏览器」路需要 Chromium 与显示，
  「从本机 Marvis 导入」只认 Windows 客户端）
- `guid` 仍与授权那次相同（按 OAuth state 暂存，手动流程 TTL 放宽到 30 分钟）；
  `callback` 的单参 / 两参调用形态都兼容
- 换取成功才消费这次登录：空输入、换取失败都能原样重试
- 原有三条登录方式行为不变
- 贡献者：@Yandre97（[#9](https://github.com/MYCF711/magpie-marvis/pull/9)）

## 0.2.23 — 2026-11-13

**修复（`deepseek-v4-pro-external` 的显示名与实际模型不符）+ 加一条防降级槽位**

- 该槽位实测回的是 `deepseek-v4-1-flash-261017`（不是名字暗示的 pro），显示名改为
  `deepseek-v4-1-flash-261017 (防降级)` —— 与 `main-auto` 那条同时出现在模型列表里，名字上能区分
- 为什么两条并存：`main-auto` 属 auto 家族（`main-auto` / `file-auto` / `computer-auto` / `browser-auto`
  是同一族，服务端会**按账号**改路由，被改到的号会落到旧快照），而 `deepseek-v4-pro-external`
  是独立固定映射、不受影响 —— 账号被改路由时它可用来拿到同一个模型
- 旧显示名 `deepseek-v4-pro-202606` 保留归一映射：已经写好它的路由组升级后照常工作，
  不会把旧名字原样发给上游变成 `400 无效模型id`
- 验收：新增 2 项回归测试（抽掉别名映射会红）；全量 116 项中 112 通过、4 项因未注入 live 凭据跳过；
  合规检查 42 项全过

## 0.2.22 — 2026-11-08

**修复（保留仍可用的旧模型槽位）**

- 0.2.21 的 TABLE allowlist 会误伤 `app-auto` / `file-auto` / `computer-auto` / `browser-auto` 等旧槽位；
  改为只拦截已确认持续 500 的 `kimi-k2.5`，其他旧槽位继续由上游判定
- 配置合并同样改为不可用名单，不再丢弃所有目录外的手工或旧模型条目
- Magpie 可见模型键、`id`、`name` 仍只使用真实模型名；`main-auto` 不作为用户可见模型名
- 验收：全量 114 项中 110 通过、4 项因未注入 live 凭据跳过；真实当前 8 模型与旧 4 槽位全部 200，
  `kimi-k2.5` 流式/非流式均在本地 404 且上游调用为 0

## 0.2.21 — 2026-11-08

**修复（失效模型导致持续 500）+ 锁定真实模型显示名**

- 配置合并不再保留无法归一到当前目录的失效或手工模型 ID，避免继续调用已下线槽位
- `loader` 对不支持的模型直接返回 404 `model_unavailable`，不再发上游并触发多轮 500 重试；
  上游 `4130001 / 无效模型id` 也归为模型级 404
- Magpie 的模型键、`id`、`name` 继续显示真实模型名；`main-auto` 只作为内部上游槽位，不作为用户可见模型名
- README、npm 描述与 Discover 注册摘要同步为真实 8 个模型，删除 Kimi K2.5 与“18 个槽位”等失效宣传
- 验收：新增回归测试均先红后绿；全量 83 项中 79 通过、4 项因未注入 live 凭据跳过；
  真实 8 模型全部 200，`kimi-k2.5` 流式/非流式均在本地 404 且上游调用为 0

## 0.2.20 — 2026-11-08

**去掉对 `native/` 二进制的依赖（不再需要那 4 个 Windows 文件）**

- 新增 `src/marvis/fingerprint.mjs`：设备指纹改成本地生成，格式与上游一致；
  `native/` 变成**可选**——目录在且能加载就优先用它，不在也不影响使用
- 删除 `src/native.mjs`（原来要求 4 个 DLL 齐全，缺一个就返回 null）
- `MarvisExt` 的 `qimei36` 改成条件展开：取不到真值就整个字段不发，
  不要用占位值代替（该字段要求与设备一致）
- `loader` 的错误码 `native_unavailable` → `header_unavailable`
- README：「为什么需要 native/」改写为「设备指纹（不需要任何二进制）」，
  「只支持 Windows」改为跨平台说明
- 验收：无 `native/` 目录时走完整插件链路打真实网关 → 200；
  测试 59 通过、合规全过

> 0.2.16 ~ 0.2.19 是内部迭代版本，未公开发布；本次合并发布为 0.2.20。

## 0.2.15 — 2026-11-07

**文档（计费口径改写成计费公式）**

- README「计费 / 额度」从「字段含义 + 占比公式」改成**计费公式**：
  `计费 token = 缓存读取 × 0 +（输入 + 输出）× 0.5`，一个号每天 **1000 万计费 token**
- 并说明 1000 万是**计费** token，实际可用量远高于它 —— 缓存命中全免、输入输出打五折，
  按例子 `实际 : 计费 = 5 : 1`，1000 万计费 ≈ **5000 万实际 token**（全无缓存也有 2 : 1）
- 顶部「它能给你什么」的额度行同步成「1000 万计费 token（缓存免费 + 输入输出五折，实际能跑 2000 万～5000 万+）」
- 字段表里 `total_tokens` / `used_tokens` 标注「**计费** token」，避免与实际 token 混读

## 0.2.14 — 2026-11-07

**修复（微信账号登录态被踢下线）**

> 五个根因叠在一起，缺一个都修不好。前四条让续期「调不通」，第五条让续期「根本进不去」。

- **`auth.refresh` 的签名写错了（最致命）**：magpie 的续期钩子是
  `refresh(auth, provider)` —— 第一个参数是**账号对象**；只有
  `loader` / `usage` / `checkin` 才收 `getAuth` 函数。
  0.2.13 及以前写成 `async (getAuth) => getAuth()`，magpie 实测报
  `plugin [error]: auth.refresh: getAuth is not a function.
  (In 'getAuth()', 'getAuth' is an instance of Object)` ——
  **续期一次都没跑起来过**，30 秒重试、无限循环。现在两种传法都认
- **续期端点调错了**：以前调 `GET /v3/marvis_refresh_token?refresh_token=…`，
  该端点恒定回 `-109 RefreshToken missing required param (openid, guid, token)` ——
  **续期从来没成功过**。真实端点是 `POST /marvis_client_login/marvis_refresh_token`，
  body `{"userInfo":{openId,refreshToken,accessToken,loginType:"Marvis"}}`
- **微信 token 只有 2 小时**（`expires_in=7200`，QQ 是 ≈30 天 = `2591962`）：
  旧代码把 `expires_in` 当成「不是绝对时间戳」直接回退 30 天，于是**从不主动续期**。
  微信账号登录完几小时就 401「登录态过期/未登录」，QQ 只是 30 天没走完所以看不出来
- **`refresh_token` 空串覆盖**：续期响应里 `refresh_token` 回 `""`，`??` 不回退，
  存成空串后下次 `if (!refreshToken) return {}` 直接短路 —— 即使端点对了也永不续期
- **`-109` 被误判成登录失效**：它表示「参数检查未通过」（插件自身问题），
  标 `signIn: "expired"` 会让 magpie 把好账号标成「需要重新登录」。
  现在只有 `-107`（`RC_NO_AUTH_ERR`）/ `-101`（会话不存在）才标
- `refreshLead` 从 **24 小时**改为 **5 分钟**：24 小时对 2 小时的微信 token 意味着
  「从登录那刻起就永远该刷新」
- 新增 `src/marvis/expiry.mjs` 统一「绝对秒 / 绝对毫秒 / 相对秒 / 兜底」四分支，
  登录（`login.mjs`）、导入（`desktop.mjs`）、续期（`refresh.mjs`）三处共用

**修复（登录类型兜底）**

- `Ual-Access-Login-Type` 只认 **`1`（QQ）/ `2`（微信）** —— 渲染层
  `yct={QC:"1",WX:"2",WXAPP:"2"}`。五处兜底默认值 `6` 改成 `1`：
  `protocol.mjs` 两处（`llmHeaders` / `businessHeaders`）、`loader.mjs`、`usage.mjs`、
  `desktop.mjs` 的 JSON 形态。写 6 会让「拿不到 loginType 的账号」在后续请求里
  带错类型（`Ual-Access-Login-Type: 6` 不存在）→ 401

**文档**

- README 新增「**计费 / 额度**」小节：`total_tokens` / `used_tokens` / `avail_tokens` /
  `frozen_tokens` 四个字段的含义与占比公式
- README 登录说明改成「自动打开隔离浏览器、授权完自己关掉，不用复制 URL」——
  浏览器登录从 0.2.2 起就自动抓回调了

**实测（2026-11-07）**

- 五个账号（3 QQ + 2 微信）全部续期 `code:0`，续期后打 `/v1/chat/completions` 全部 **200**
- 续期**不换** `access_token`（响应与请求同值），只重置有效期；
  `metadata.openid` / `guid` / `refresh_token` 全部保留
- 修复前：两个微信账号 401 `{"code":4100403,"msg":"客户端通用错误:登录态过期/未登录"}`
- 修复后在**运行中的 magpie** 上复验：把过期账号的 `expires` 拨到过去 → 发一次请求 →
  magpie 自动续期并写回 `plugin-auth.json`（`expires` 变成 +2 小时），请求 **200**；
  五个账号现在全部有效
- 顺带：`auth.refresh` 的错误不再污染 magpie 日志（此前每 30 秒一条 `getAuth is not a function`）

## 0.2.13 — 2026-11-06

**修复（工具调用 400 invalid parameter）**

- Marvis 要求每个 `tools[].function.parameters` 显式带 `type: "object"`；
  DSH 的部分工具（如 `bash`）省略了它，**只要有一个工具缺 type，整次请求就 400**
- `loader` 现在递归补齐缺失的 `type:"object"`，不动 `properties` / `required` /
  `additionalProperties`；不改变工具名和行为
- 已用 DSH 当时的完整请求（57 个工具 + `reasoning_effort` + 流式）复放：
  修复前 400 `invalid parameter`，修复后 **200 流式工具调用**

## 0.2.12 — 2026-11-06

**修复（路由显示真实模型名）**

- 模型条目的 `id` 改成**真实模型名**（`deepseek-v4-1-flash-261017` 等），
  `apiId` 保留上游槽位名（`main-auto`）—— 路由/卡片不再显示 `0` 或 `main-auto`
- `loader` 同时认三种写法：真实模型名、旧槽位名、旧数字下标，统一映射到上游槽位；
  已实测 `model:"0"` 与 `model:"deepseek-v4-1-flash-261017"` 都返回 200
- 旧路由由升级脚本迁移 `marvis/0 → marvis/main-auto → marvis/<真实模型名>`；
  不迁移时 loader 仍兼容旧引用

## 0.2.11 — 2026-11-06

**修复（模型目录真正按槽位名）**

- `config.models` / `provider.models` 改成**对象表，键是槽位名**（`main-auto` 等），
  并给 `provider.models` 补上 `api.id`。此前是数组，magpie 会存成下标 `"0"…"7"`，
  路由里只显示 `0`，请求发 `model:"0"` 上游 400
- 旧数组形态在 `config` 合并时按 TABLE 顺序自动认回槽位名，用户改过的名字/上下文/能力保留
- `loader` 的数字 ID 兼容映射保留：即使路由组里还写着 `marvis/0`，也能正常调用
- 账号名继续带 `QQ·` / `微信·` 前缀（旧账号点刷新或重登后生效）

**升级提示**

- 安装后点一次「重新获取模型」，路由里把旧的 `0` 重新选成
  `deepseek-v4.1-flash-261017`，之后显示真实名称；不重选时 `0` 仍可用（loader 已兼容）

## 0.2.10 — 2026-11-06

**修复**

- **旧路由 `model:"0"` 报 `400 无效模型 id`**：0.2.x 的 `config.models` 是数组，
  magpie 把它持久化成下标 `"0"…"7"`，路由组引用 `marvis/0`，请求体就发 `"0"`。
  `loader` 现在把纯数字 ID 按 TABLE 顺序归一成槽位名（`0 → main-auto`），
  **旧路由不改配置即可继续用**
- **账号名前缀**：卡片名变成 `QQ·昵称` / `微信·昵称`，同名的 QQ/微信账号可以直接区分；
  旧账号点一次刷新（或重登）后生效
- 昵称/头像在登录、本机导入、刷新时统一通过签名 POST 获取，拿不到就留空

**说明**

- 路由页仍显示 `0`，是 0.2.x 数组模型 ID 的历史存量。本次优先保兼容、**不迁移路由组**
  （迁移要把 `marvis/0` 改成 `marvis/main-auto`，会动到用户现有路由）。
  需要显示真实名称时再做单独迁移。

## 0.2.9 — 2026-11-06

**新增（多账号并行）**

- **每个账号独立设备 `guid`（虚拟设备）**：扫码登录时生成新的 32 位 guid 并随账号保存，
  后续请求、刷新、额度查询都用该账号自己的 guid。此前所有账号共用本机 `svid`，
  上游同一 guid 只保留一个有效登录态，**新号登录会把旧号顶掉**（旧号随后 401）
- 登录过程中用 OAuth `state` 关联本次 guid，按 state 分开暂存，并发登录不会串号
- 本机导入仍使用客户端自己的 `svid`，保持与本机 Marvis 一致
- **账号名显示 QQ 昵称**：登录、本机导入、刷新时用签名 POST 取 `nick_name` / 头像并落盘；
  拿不到就留空，不编造。QQ 号拿不到（`openid` 是应用内 ID，不是 QQ 号）

**实测依据**

- 同一 token：原 guid → 200；随机 guid → 401；随机 `qimei36` / `nonce`（guid 不变）→ 200
  —— 绑定的是 guid，不是其他指纹

## 0.2.8 — 2026-11-06

**修复（根因，已实机验证）**

- **浏览器扫码登录 `-109 RC_PARAMS_INVALID` 的根因是换取时没带设备 `guid`**。
  实测：缺 guid → 恒定 `-109`；补 `Ual-Access-Guid`（或 `.qq.com` 的 `guid` cookie）后，
  死码立即变 `-107 RC_NO_AUTH_ERR` —— 参数检查发生在 code 校验之前。
  0.2.2～0.2.7 里「redirect_uri / 两次请求 / code 已消费 / UA / TLS」的解释均不成立，以本节为准
- **成功响应是 302 + Set-Cookie，不是 JSON**：改为 `redirect: "manual"`，
  从 `openid / accesstoken / refreshtoken / logintype / nickname / head_img_url /
  access_token_expire_time / appid / scope / is_locked` 还原账号
- **CDP 在 Request 阶段拦截回调**（`Fetch.requestPaused` + `Fetch.fulfillRequest` 静态完成页），
  浏览器不再把 code 发出去；监听器与钩子全部在 `Page.navigate` 之前安装
- **修正 `Network.responseReceived` 的资源类型读取位置**：类型在 `msg.params.type`，
  不在 `response.type`；原条件永不成立
- **回调 `state` 原样保留**并随换取请求回传；`guid` 不再在兜底路径变成 `undefined`
- **`-109` / `-107` 文案按实测更正**：`-109` = 参数检查未通过（最常见缺 guid），
  `-107` = 参数已通过但 code 无效/过期/已消费，都不是账号密码错误

**实机验证**

- QQ 扫码 → 隔离浏览器拦截 → Node 带 guid 换取成功：`uid=<已脱敏>`，拿到 access + refresh
- 用新凭据调用 `main-auto`：HTTP 200，`model=deepseek-v4-1-flash-261017`，内容 `"OK"`

## 0.2.7 — 2026-11-06

**修复**

- **UA 换回客户端自己的 Electron UA**（`Marvis/1.60.3300.408 ... Electron/44.7.0`）。
  之前为了「伪装成普通浏览器」用的是纯 Chrome UA —— 服务端很可能就是按这个区分调用方
- **去掉 `--disable-blink-features=AutomationControlled`**：它会在地址栏下面挂一条
  「你使用的是不受支持的命令行标记」黄色警告条。`navigator.webdriver` 改用 CDP 抹掉

**修复**

- **`state` 格式与客户端不一致**：app 是 `state=${Math.random()*100}`（**小数**，如 `31.1177412`），
  我写成了 `Math.floor(Math.random()*1e9)`（整数）。抓包确认服务端收到的是 `845583851` 这种
- **`loginType` 映射错了**：渲染层 `yct={QC:"1",WX:"2",WXAPP:"2"}`，
  `Ual-Access-Login-Type` 应该是 `1`/`2`，我写的是 `6`/`5`

**修复（`-109` 的最终根因）**

- **`marvis_oauth` 会被请求两次**：QQ 的 `self_redirect` + 页面自身重载，
  让同一个 code 打两遍 —— 第一次成功返回 token，第二次因为 code 已消耗而回
  `-109 RC_PARAMS_INVALID`。我之前读的是**页面最终状态**，拿到的正是第二次。
  客户端主进程用 `[oauth-dedup]`（"reuse first request"）处理这件事；
  插件改成监听 `Network.responseReceived`，**只认第一个响应体**，抓到立刻返回
- **`authorize()` 阻塞 1.4 秒**：里面调了 `findBrowser()`（15 次注册表查询），
  违反 HOOKS 四·陷阱 1。挪进 `callback()`

**修复**

- **响应解析对格式不敏感**：浏览器渲染 `application/json` 会加缩进/包装，
  原来只看 `startsWith("{")` 会漏判。改成「抠第一个 `{` 到最后一个 `}`」再解析

**修复**

- **授权页卡在「正在完成授权…」，magpie 加不进号**：上一版用 `Fetch.fulfillRequest`
  把回调换成静态页再在页面里 `fetch` 换取 —— 但执行上下文会随导航销毁，`Runtime.evaluate`
  拿不到结果。改成**完全不拦截**：让浏览器自己走完换取（TLS 指纹 / Cookie / Referer 天然齐全），
  只轮询 `location.href` 等它跳到回调地址，再读 `document.body.innerText`

**变更**

- **上下文窗口声明改为 1,000,000**（除 `hunyuan-turbos-vision` 仍 32k）。
  依据：实测 `main-auto` 发 **400,000 字符 = 190,511 tokens** 返回 200，
  远超 `config_defaults.yaml` 声明的 128k —— 那个 128k 是客户端自己的保守值
- **用户设置优先**：`config()` 不再整块覆盖 provider。改成**逐模型、逐字段合并** ——
  用户在 magpie 设置里改过的 `limit.context` / `limit.output` / `name` / `api` 一律保留，
  插件只补缺失字段和新增模型

**修复（逆向客户端主进程后对齐）**

- **换取请求改在页面上下文里发**：`yybadaccess` 的 WAF 做 TLS 指纹校验，
  Node 的 undici（OpenSSL）和 Chromium（BoringSSL）指纹不同 ——
  带头的请求从 Node 发出去一律 **400 空响应**。
- **补 `Referer`**：客户端重放时会把原始请求头整份复制（`reqHeaders` / `cookies` / `referer`），
  缺 referer 服务端判来源不合法。
- **去掉 `Ual-Access-Businessid`**：实测它会让 WAF 直接 400（这是我这轮踩的最大坑——
  加头反而更糟，不加头时至少还能拿到 `-109` JSON）。
- 浏览器先开 `about:blank`、装好钩子再 `Page.navigate` —— 否则首次请求漏过去，拦截永远不触发。

**修复（这是 `-109` 的真正根因）**

- **`redirect_uri` 少了 `?login_type=QC`**。Marvis 渲染层的 `Bpe(e)` 返回的是
  `.../marvis_oauth?login_type=${e}`，我写成了 `.../marvis_oauth`。
  服务端靠这个参数知道「用哪个 app 的 `client_secret` 去换 code」——
  少了它，**哪怕 code 是真的也一律 `-109 RC_PARAMS_INVALID`**（是参数无效，不是 code 无效）。
- 浏览器登录改为**正常走完回调请求**（带 Cookie、带正确 `redirect_uri`），
  只读第一个响应体；不再拦截后用 Node 重放（重放丢 Cookie，同样 `-109`）
- 微信登录同步修正

- **浏览器登录「授权码已被使用过」（`-109`）**：根因是 **QQ 会把 `redirect_uri` 的查询串整个丢掉** ——
  落地页收到的是 `?code=...&state=...`，**没有 `login_type`**，服务端因此判参数无效。
  改成用 CDP `Fetch.requestPaused` 在**跳转前**拦下回调，自己从 URL 取 `code` 再带 `login_type` 换。
  页面同时显示「授权完成」，用户不用对着 `-109` 的 JSON 发愣
- **换 token 带了鉴权头**：`marvis_oauth` 是**免鉴权**端点，带 `Ual-Access-*` 签名头会直接 400 空响应
- **`deviceGuid()` 永远取不到注册表**：JS 里 `\S` `\T` 是无效转义，反斜杠被吃掉，
  `reg` 收到 `HKCUSOFTWARETencentMarvisEnv` → 「无效参数」。改用 `String.raw`
- **本机导入的 guid 与 token 不同源**：服务端按 `(openid, guid, token)` 三元组校验，
  现在优先从**同一段内存**里取 `guid=`
- 去掉 `--disable-blink-features=AutomationControlled`（Edge 会弹「不受支持的命令行标记」警告条），
  改用 CDP `Page.addScriptToEvaluateOnNewDocument` 抹掉 `navigator.webdriver`

