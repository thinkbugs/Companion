# 云班长后台管理中心（Alpha Mini 独立线）

面向优必选 Alpha Mini 的独立后台管理中心。与「云班长云平台」（小程序、Coze 运营端、伴侣 App）**分两条线运行**：

- **Line A 云班长云平台**：保持现状，不改造。
- **Line B 本仓库**：统一后端（账号/场景/角色/知识/记忆/审计 + AIControl OTA/WS 实时语音）+ Alpha Mini SDK/Shell 数据面。

```
┌─────────────────────────────┐
│ Line A  云班长云平台（不动） │
└─────────────────────────────┘

┌──────────────────────────────────────────────┐
│ wukong-console  统一后端  :8801              │
│ Vue3 + Vite + Element Plus + ECharts          │
│ SQLite · RBAC · 审计 · 知识/记忆/配置          │
│ AIControl OTA/WS · 实时语音 · MCP · 固件       │
└──────────────┬───────────────────────────────┘
               │ 内部 API + 配置快照 + 事件流
┌──────────────▼───────────────────────────────┐
│ wukong-hub  Alpha Mini 数据面  :8802          │
│ 设备轮询 · Shell 8801 · SDK 8800/动态端口     │
│ 知识检索 · LLM · Qwen TTS · WAV 媒体服务      │
└──────────────┬───────────────────────────────┘
               │ 局域网
      ┌────────▼────────┐
      │ Alpha Mini 192.168.1.100 │
      │ fw 2.2.5.917 · 14 舵机  │
      └─────────────────┘
```

原 `xiaozhi-server`（8002）已整体迁入 8801：OTA、WebSocket v1、Qwen 实时语音/ASR/TTS、MCP、知识、记忆、设备配置、TTS 缓存、固件与日志都由同一个 Node 进程和同一套后台管理。公网入口 `<PUBLIC_ENTRY> → 127.0.0.1:8801`；8002 不再监听，也不再需要单独启动。

## 快速开始

要求：Windows + Node.js **24.x**（使用内置 `node:sqlite`，无原生依赖）；首次构建前端需要 npm 可联网（默认 npmmirror）。

```bat
:: 一条命令启动（首次会自动安装并构建前端）
start-all.bat
```

或手动：

```bat
npm install --registry=https://registry.npmmirror.com
cd web
npm install --registry=https://registry.npmmirror.com
npm run build
cd ..
node server/index.js     :: 统一后端 + AIControl 运行时 8801
node hub/index.js        :: Alpha Mini 数据面 8802
```

- 管理台：<http://127.0.0.1:8801/>
- AIControl OTA：<http://127.0.0.1:8801/xiaozhi/ota/>
- 公网入口：`http://<PUBLIC_ENTRY>/xiaozhi/ota/`（frp → 8801）
- 数据面健康检查：<http://127.0.0.1:8802/health>
- 初始账号：`admin` / 你在 `WC_ADMIN_PASSWORD` 或 `console.config.json` 中设置的口令（首次登录会强制提示改密）
- 停止：关闭两个终端，或 Git Bash 执行 `bash stop-all.sh`

> 首次启动会生成 `console.config.json`（控制面配置、Hub 令牌、初始账号）。该文件含密钥配置，已加入 `.gitignore`。

> 本仓库不包含真实配置；请先复制 `console.config.example.json` 为 `console.config.json`，并设置管理员口令与令牌。

## 机器人接入

| 通道 | 地址 | 用途 | 现状 |
|---|---|---|---|
| Shell | `ws://<IP>:8801` | 电量、固件、型号、终端命令 | **可用**（已实测） |
| SDK | `ws://<IP>:<mDNS端口>` | TTS、动作、表情、ASR、人脸、音量 | **服务未启动时为降级态** |
| mDNS | `_Mini_mini_channel_server._tcp.local` | 自动解析 SDK 动态端口（实测 51482） | 可用 |

SDK 控制服务未启动时：
- 设备仍显示**网络在线**（Shell 可用），SDK 标记「未启动」；
- 语音/动作指令返回 `409 sdk_offline` 并给出提示，不伪装成功；
- AI 试跑仍可完成检索、LLM 与 TTS 合成（生成 WAV 地址），只是不会在机器人上播放。

启动 SDK 服务（需现场 USB）：

1. USB 连接机器人，`adb devices` 确认设备；
2. 启动机器人的 PC 助手 / 伴侣服务（或重启进入编程模式）；
3. 管理台「设备详情 → 刷新状态」，SDK 变为「在线」后即可下发 `say / action / expression / listen / face`。

## M1 / M2 / M3 / M4 / M5 / M6 / M7 / M8 / M9 / M10 / M11 / M12 / M13 功能（已实现）

- **运营工作台**：设备在线/低电量、对话轮次、知识命中率、首字/单轮时延、趋势图、告警、最近对话；工具调用/主备切换/向量轮次统计。
- **设备与资产**：Alpha Mini 台账、实时状态（电量/固件/在线/SDK）、分组、发现、同步、远程指令、AI 试跑、发布绑定。
- **场景与角色**：场景模板（功能边界、主动视觉策略）、角色人设（Prompt/音色/语速/音量/开场白/动作绑定）、发布版本与回滚依据。
- **知识与内容**：知识资料（来源部门/发布日期/适用地区/有效期必填）、草稿→待审→发布→归档、话术库、检索测试；发布即同步数据面。
- **混合检索（M2）**：中文 bigram 字面 + `text-embedding-v4` 向量，可调权重/阈值，Embedding 不可用时自动降级。
- **供应商主备（M2）**：LLM/TTS 主备自动切换、逐个连通性测试；Embedding 独立配置。
- **技能中心（M2）**：内置/HTTP/动作三类技能；模型 function calling 自主调用；HTTP 主机白名单。
- **编排（M2）**：关键词触发 → 技能 → 模板回复的确定性流程；内置「转人工」「服务时间」流程。
- **动作包（M2）**：`.ubx` 上传、SHA-256、发布到数据面清单、离线试播诚实报错。
- **人脸身份（M2）**：人脸名称/ID → 当事人映射与授权记忆注入；注册与真人识别待端侧 SDK。
- **CRM 线索（M3）**：手工/设备工具/转人工自动建线索；意向分级、负责人、状态流转；电话仅授权后落库。
- **合规抽检（M3）**：从真实对话抽样，合规/违规判定（违规必填原因），违规率统计。
- **通信规则与记录（M3）**：紧急联系人、白/黑名单、自动接听、静默阈值；4G/VoIP 通话记录、MOS/丢包/抖动。
- **拨号网关（M3）**：未接网关/VoIP 明确 501；配置网关后派发拨号请求并落库，真实拨号待网关/设备能力。
- **静默联动（M3）**：定时检查 + 模拟检查；超时告警、30 分钟去重、可处理。
- **告警外发（M3）**：企微/Webhook、可选 HMAC 签名、主机白名单、投递日志。
- **业务看板（M3）**：线索、工单、通话、抽检、投递失败。
- **组织隔离（M4）**：机构 CRUD、账号/设备归属；站长仅见本机构设备/线索/对话/抽检/通话/告警。
- **多机防抢话（M4）**：中央发言租约、同组互斥、TTL/释放；Hub 播放前申请、播放后释放。
- **分块向量（M4）**：360 字/60 重叠分块、chunk 级 embedding 缓存，注入最相关片段。
- **备份/恢复/升级（M4）**：在线 SQLite 备份、清单/SHA-256、重启自动恢复、恢复前副本；版本与 schema 可查。
- **性能基线（M4）**：关键索引；300 线索 + 400 轮对话下列表 P95 17–21ms、看板 34ms、搜索 419ms。
- **对话审计**：真实轮次与试跑的问答、时延、模型、知识来源、工具调用、错误；导出 NDJSON；清空（权限控制）。
- **用户与记忆**：身份/情节记忆、授权标记、撤回、遗忘此人；**默认不向设备注入任何记忆**，仅显式选择当事人时注入其已授权记忆。
- **账号与权限**：5 类角色、CSRF、登录限流、密码策略、会话失效。
- **操作审计**：追加写、不可修改、可筛选；覆盖登录、配置发布、知识状态、记忆遗忘、指令下发、技能/编排/动作/人脸/供应商变更、数据导出。
- **系统设置**：LLM/TTS/ASR/Embedding 供应商、主备、密钥只写不读、连通性测试、媒体地址、机器人登记、检索权重与技能白名单。
- **AIControl 运行时内置（M6，原 8002 已并入）**：OTA、WebSocket v1、Qwen 实时语音/ASR/TTS、MCP 工具、知识、记忆、设备配置、TTS 缓存、固件与 SSE 日志全部运行在 8801 同一进程；设备、对话、记忆与知识在统一后台管理，8002 不再监听。
- **全量动作库（M7）**：65 个机器人内置动作 + 38 个 UBX 动作包统一编目，10 类别 / 41 分组；支持别名、标签、描述、时长/帧、搜索筛选、编辑、内置动作一键刷新、真机试播；编排动作技能直接从动作库选择。导入命令 `npm run import:actions`，详见 [M7_REPORT.md](docs/M7_REPORT.md)。
- **完整角色人设（M8）**：身份、性格、星座、学历、职业、经历、兴趣、专长、对话风格、8 项能力画像（认知/情商/共情/亲和/引领/对话/记忆/主动关怀）、服务边界、对话示例；编译为最终 Prompt 注入 Mini、AIControl 云对话与实时语音，编辑后自动同步绑定设备。详见 [M8_REPORT.md](docs/M8_REPORT.md)。
- **10 个可选角色库（M9）**：老班长、卫生员、政策通、就业顾问、心理咨询师、讲解员、调解员、活动策划、法律顾问、数字助老员；可查看 Prompt、使用角色、改场景、立即绑定设备，也可从空白自建。详见 [M9_REPORT.md](docs/M9_REPORT.md)。
- **能力编排（M10）**：独立一级模块，触发器/条件/状态分支/多模态动作/技能/转人工/告警/冷却/优先级/版本/运行轨迹；内置主动感知、单机日常、情感疗愈、顾问 SOP、知心好友、防诈守护、多机演艺、BPM 编舞 8 个能力包；支持递归节点编辑、时间轴编辑、真机/推演试跑。详见 [M10_REPORT.md](docs/M10_REPORT.md)。
- **开放 API 与多密钥（M11）**：后台可创建多个 API Key，限定权限（设备读取/指令/事件/编排/对话）、设备范围、有效期；密钥只显示一次、仅存哈希，支持启用/禁用/撤销/删除和调用记录；`/openapi/v1` 供其他设备接入。详见 [M11_REPORT.md](docs/M11_REPORT.md)。
- **媒体库（M12）**：46 个基础表情 + Companion 604 个设备表情、自定义表情上传/预览/试播；音乐音频上传、试听、时长/授权元数据、机器人音频导入；表情/音频均可作为能力编排节点。详见 [M12_REPORT.md](docs/M12_REPORT.md)。
- **切换 Companion（M13）**：真机禁用 AIControl、启动 Companion；控制面进入 `companion` 模式，隐藏 AIControl 设备与运行设置，关闭 OTA/旧管理接口；Companion 状态/播报/动作/表情/音乐接入，604 个设备表情已同步。详见 [M13_REPORT.md](docs/M13_REPORT.md)。
- **组织与资产治理（M15）**：总部→城市→县区→服务站组织树与子树数据权限；设备 SN+MAC、机构/个人归属、顾问、激活码首次认领、报失/禁用/解绑/转移与生命周期；固定岗位角色矩阵；通用设备组与按组编排；8 个可部署场景包预设；“技能中心”更名“工作技能”。详见 [M15_REPORT.md](docs/M15_REPORT.md)。
- **内容分页分类与工作技能库（M16）**：资料库/话术库 20 条分页、搜索、分类侧栏与分类管理、同步到机器人；工作技能扩展到 25 个/9 类并接入真实运行时；能力编排扩展到 20 个场景包，支持模板变量与按组执行。详见 [M16_REPORT.md](docs/M16_REPORT.md)。
- **P0 实时语音/克隆音色/目录/OTA/MCP**：Companion Realtime WS 代理 Qwen（PCM16 16k 上行、PCM24 下行、server_vad、工具、回退）；声音复刻 TTS+Realtime 双 voice_id、试听/发布/回退；401/536/604 目录合并与差异 API；多设备四角色；APK manifest/SHA/灰度/回滚；MCP 工具注册/权限/审计。详见 [P0_REALTIME_VOICE_CATALOG_OTA_MCP.md](docs/P0_REALTIME_VOICE_CATALOG_OTA_MCP.md)。

## AIControl 运行时（原 8002，当前已禁用）

> 当前控制模式为 **Companion**：AIControl 已 `disable-user`，OTA/WS 与管理接口关闭；设备控制、播报、表情、动作与音乐走 Companion。以下 AIControl 说明仅作为历史/回滚参考。

1. 启动 `node server/index.js`，OTA 地址为 `http://<host>:8801/xiaozhi/ota/`；公网入口为 `http://<PUBLIC_ENTRY>/xiaozhi/ota/`（frp → 8801）。
2. AIControl 的“自定义服务器 → OTA 地址”填公网入口；修改后长按头部重启 AIControl，设备即连接 8801 并建立 WS v1 会话。
3. 「设备与资产」会出现 `AIControl` 设备，详情页管理运行设置、工具、播报、AI 试验与记忆。
4. 「知识与内容」发布/归档/删除直接写入内置运行时；「同步到 AIControl」可全量补齐。
5. 「系统设置 → AIControl 运行时」维护供应商、实时语音、MCP、知识/长记忆/TTS 缓存、固件并查看日志。
6. 验收：`npm run verify:aicontrol`（含 OTA、设备在线、MCP 工具调用、记忆写入/删除、知识检索与全量同步）。

## RBAC

| 角色 | 主要权限 |
|---|---|
| `super_admin` 超级管理员 | 全部，含账号、设置、删除设备/已发布资料 |
| `ops_admin` 运营管理员 | 设备/指令、场景/角色、发布绑定、对话/记忆/告警/话术、系统只读 |
| `kb_editor` 知识运营 | 知识编写/提交/发布/删除、话术、对话只读、试跑 |
| `station_manager` 服务站站长 | 设备/对话/记忆/告警只读、知识与场景只读 |
| `auditor` 审计员 | 审计、对话、设备、知识只读 |

接口层同时校验会话、CSRF 与权限；越权请求写入 `auth.denied` 审计。

## 数据与隐私

- 控制面：`data/console.db`（SQLite，WAL）。
- 数据面：`data/snapshot.json`（已发布配置快照）、`data/media/*.wav`（合成语音，24 小时清理）。
- 发布模型：控制面生成不可变快照 → Hub 落盘 → 设备/试跑使用最新快照；控制面短时不可用不影响 Hub 使用最后快照。
- 记忆：身份/情节/当事人维度；撤回与遗忘都会同步 Hub 并写审计。
- 密钥：`console.config.json`、`data/hub.config.json` 不进入版本库；管理台只返回掩码。

## 目录

```
wukong-console/
  server/            控制面（零运行时依赖）
    api.js           路由与权限/审计
    db.js            SQLite schema 与种子
    auth.js          会话/CSRF/RBAC
    hub-client.js    控制面→数据面
  hub/               数据面（仅 ws 依赖）
    mini/            Shell/SDK/mDNS/Protobuf
    ai/              LLM/TTS 供应商与主备路由
    ai.js            对话链路（编排→话术→混合检索→工具调用→TTS→播放）
    skills.js        内置/HTTP/动作技能执行
    workflows.js     确定性编排
    embedding.js     text-embedding-v4 向量缓存与相似度
  web/               Vue3 前端（工作台/设备/知识/技能/动作/CRM/通信/记忆/审计/设置）
  tools/             CDP UI 验证、M1–M4 端到端/恢复/性能脚本、演示复位
  docs/              规划、M1–M4 测试报告、升级/恢复手册
  data/              运行期数据（已忽略）
```

## 测试

```bash
# 前置：控制面与数据面已启动
node tools/verify-rbac.mjs     # RBAC/CSRF/限流/知识/绑定/记忆/试跑/导出/审计
node tools/verify-m2.mjs       # 主备路由/混合检索/技能/工具调用/编排/动作/人脸/审计
node tools/verify-m3.mjs       # 线索/抽检/通信规则/拨号网关/静默/告警外发/看板
node tools/verify-m4.mjs       # 组织隔离/分块向量/发言租约/备份下载
node tools/verify-app-api.mjs  # 小程序登录/绑定/隔离/设备/对话/员工权限
node tools/verify-performances.mjs  # 节目开演/进度/停止/电量闸门
node tools/verify-b-suite.mjs  # B 端排期/多机/服务台/旅程
node tools/verify-downloads.mjs # 我的下载快照/下架仍可预览/转向参数校验
node tools/verify-mine.mjs     # 我的页聚合：身份/设备/预约/排队/员工概览
node tools/verify-app-account.mjs # 小程序账号密码登录/改密/微信重置/会话管理
node tools/verify-app-account-admin.mjs # 后台账号列表/重置密码/强制退出/停用原因/注销申请
node tools/verify-restore.mjs  # 隔离实例备份→恢复→重启
node tools/perf-m4.mjs         # 性能基线
node tools/cdp-verify.mjs      # 无头 Chrome 真实登录 + 全页面截图 + UI 试跑
```

结果见 [docs/TEST_REPORT.md](docs/TEST_REPORT.md)、[docs/M2_REPORT.md](docs/M2_REPORT.md)、[docs/M3_REPORT.md](docs/M3_REPORT.md)、[docs/M4_REPORT.md](docs/M4_REPORT.md)、[docs/UPGRADE.md](docs/UPGRADE.md)。

## 已知边界（诚实清单）

- **SDK 语音/动作/ASR/人脸**：本次验证时机器人 SDK 服务未启动，相关指令标记 NOT-RUN；Shell 状态、混合检索、LLM 工具调用、TTS 合成与媒体服务已实测。
- **动作播放**：动作包上传/发布/清单已实测；把 `.ubx` 推送到机器人并播放依赖 ADB/SDK 端侧通道，当前 NOT-RUN。
- **4G 原生通话 / 小程序 VoIP**：M3 只做规则、记录与网关派发；真实拨号需 Alpha Mini 电话栈或电话网关，VoIP 需媒体服务，未接入时明确 501。
- **告警外发**：企微/Webhook 已用本地回声验证投递与日志；真实企微群机器人未验证（无密钥）。
- **组织隔离边界**：运营数据（设备/线索/对话/抽检/通话/告警）已按机构隔离；知识库/技能/动作/人脸为全局共享配置。
- **静默联动**：控制面每 60 秒检查；以最近轮次/心跳为最后交互，真实无人值守周期未做长跑。
- **人脸注册与真人识别**：SDK 未提供注册写入接口；后台已完成身份映射与识别调用，真人识别等待端侧 SDK。
- **唤醒词 / 打断**：依赖端侧持续音频与 AEC/VAD，M2 未接管；`listen` 为指令式录音识别。
- **向量检索**：已接入 `text-embedding-v4`（文档级向量，非分块）；分块细粒度检索可在 M4 升级。
- **编排**：当前为确定性关键词流程；模型自主多步规划通过技能工具调用实现，未做可视化图编排。
- **HTTP 技能安全**：默认仅允许 `127.0.0.1/localhost`，生产需显式加入可信主机。
- **多机真实播放**：租约互斥已用双 SN 验证；真实双机同时播放需第二台在线设备（NOT-RUN）。
- **备份安全**：备份为本地明文 SQLite，含 PII；生产需加密与异地存储。
- **试点长跑**：未做 20–50 台、多日稳定性和告警值班演练。
- **部署**：当前为内网 HTTP；公网部署需反代 + HTTPS + 仅内网暴露管理端口。
