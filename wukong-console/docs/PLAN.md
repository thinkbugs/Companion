# 规划：云班长后台管理中心（独立线）

> 依据《优必选 Alpha Mini 机器人 PRD V5.0》《云班长·云平台后台功能规划 V2.0》与现有 xiaozhi-server 代码，面向 Alpha Mini 的独立控制面规划。
>
> 决策（已确认）：仅纳管 Alpha Mini；独立进程 + Vue3/Vite；SQLite + RBAC + 审计；首版核心闭环优先。

## 1. 两份文档要什么

| 文档 | 本质 | 对后台的硬要求 |
|---|---|---|
| PRD V5.0 | 云-端-小程序协同，16 个 FR，双通信通道，一整套 KPI | 设备全生命周期、场景/角色/音色/知识配置下发、记忆与隐私、4G/VoIP、多机协同、可观测指标 |
| 后台 V2.0 | 9 大模块 + “AI 中台化” | 工作台、设备资产、场景角色、AI 能力中枢、知识内容、用户记忆、CRM、通信、权限审计 |

合并后的四个核心问题：

1. 这台机器人现在是什么人？（场景 + 角色 + 音色 + 知识 + 动作）
2. 它刚才说了什么、答得对不对？（对话审计 + 来源 + 合规）
3. 它现在活着吗、哪儿坏了？（在线/电量/固件/告警）
4. 谁改的、能不能回滚、能不能一键抹掉？（版本 + 审计 + 隐私）

## 2. 照抄会踩的 9 个坑

| # | 文档写法 | 现实 | 处理 |
|---|---|---|---|
| 1 | VoIP 视频端到端 ≤300ms | 小程序-媒体云-机器人-摄像头四段，玻璃到玻璃 300ms 不现实 | 拆“媒体 RTT / 首帧 / 接通时延”三档 |
| 2 | 4G 原生通话 P0 | 需要 Android 电话栈 + SIM；后台只能配置与记录 | M3，能力分级；真实拨号由设备/电话网关执行 |
| 3 | 动作包（14 舵机）通用 | 不同设备能力不同 | capability profile 控制模块显隐 |
| 4 | 记忆模型冲突 | PRD 身份全局/情节按 bot_sn；V2 未提隔离 | 身份 / 情节（设备）/ 临时访客三层 |
| 5 | 远程 ADB 一键开关 | Alpha Mini USB-only，网络 ADB 不稳定 | 只做桥接 App 受控命令，不直连 5555 |
| 6 | 自动向量化 RAG | 现有为 bigram 字面检索 | M1 字面+标题加权；M2 embedding 可开关 |
| 7 | 中台化/微服务 | 单机试点，微服务是运维负担 | 模块化单体 + 清晰边界，预留拆分点 |
| 8 | 后台 = 配置页 | 单口令后台不满足合规 | 账号 + RBAC + 追加写审计 |
| 9 | KPI 表 | 现有只采集对话时延 | 先定事件协议，指标从事件算 |

另有 PRD 自身风险：KPI（唤醒率、动作失败率、人脸转化）需要端侧事件上报；4G/VoIP 与人脸注册在 Alpha Mini SDK 上受硬件/服务限制。

## 3. 现有能力与缺口

已有（xiaozhi-server）：OTA/激活、设备注册、WS/MQTT/UDP、实时语音、ASR/TTS/LLM、本地知识、对话 JSONL、记忆、MCP、SSE 日志、固件上传、单口令后台。

缺口：组织/分组、场景/角色库、AI 供应商路由、技能中心、知识合规字段与审核、话术库、动作包、用户画像/同意、CRM、通信、RBAC/审计/API Key、指标事件、告警规则、可回滚发布、专业前端。

## 4. 目标架构（两条线）

- **Line A 云班长云平台**：保持不动。
- **Line B 控制面（8801）**：账号/RBAC、组织、场景、角色、知识、话术、记忆、审计、指标、告警、发布。
- **Line B 数据面（8802）**：设备轮询、Shell/SDK 双通道、检索、LLM、TTS、媒体服务、事件流。
- 控制面 → 数据面：内部 API + 配置快照；数据面落盘最后快照，控制面短时不可用不影响设备对话。
- 设备适配：Alpha Mini SDK（动态端口）/ Shell（8801）/ 仿真器。
- 存储：SQLite（控制面）+ `snapshot.json`/`media`（数据面）。
- 前端：Vue3 + Vite + Element Plus + ECharts，hash 路由，零 SSR。

五条原则：

1. 控制面不可用不阻塞对话；
2. 配置版本化与可回滚；
3. 单一事实源（控制面管配置/审计，数据面管会话/在线态）；
4. 能力分级（无 SDK 时明确降级，不伪装成功）；
5. 单机可部署（无原生依赖，除 `ws`）。

## 5. 信息架构与四条主链

模块：工作台、设备与资产、场景、角色、知识与内容（含话术）、对话审计、用户与记忆、账号与权限、操作审计、系统设置。

**A 新设备上线**：登记/发现 → 状态轮询 → 绑定场景+角色 → 发布快照 → Hub 落盘 → 设备/试跑生效。

**B 知识上新**：导入/粘贴 → 合规字段必填 → 草稿 → 提交审核 → 发布 → 同步 Hub → 检索 → 对话带来源 → 审计。

**C 角色调优**：编辑 Prompt/音色/语速/音量/动作 → 试听/试跑 → 发布新版本 → 回滚依据（config_versions）。

**D 隐私**：查看记忆 → 撤回/遗忘 → 同步 Hub → 审计 tombstone；默认不注入记忆，仅显式当事人。

## 6. 数据模型（M1 已落地）

```
orgs, users, sessions
devices, device_state
scenes, personas, bindings, config_versions
kb_docs, phrases
turns
memories
alerts
audit_logs
settings
```

数据面：`snapshot.json`（devices/persona/scene/memories/kb/phrases）、`media/*.wav`。

## 7. 接口与事件

- 控制面 API：`/api/auth/*`、`/api/dashboard`、`/api/devices*`、`/api/scenes`、`/api/personas`、`/api/bindings`、`/api/kb*`、`/api/turns*`、`/api/memories*`、`/api/phrases*`、`/api/users`、`/api/audit`、`/api/alerts`、`/api/settings`、`/api/events`、`/api/aicontrol/*`（8002 代理）。
- 数据面 API：`/health`、`/devices`、`/devices/:sn/command`、`/devices/:sn/turn`、`/config`、`/settings`、`/events`、`/media/*`。
- 上报：Hub → 控制面 `/api/internal/ingest`（`x-hub-token`），写入 turns/states/alerts。
- 指令：`say / action / expression / behavior / volume / stop / listen / face`；SDK 离线统一 `409 sdk_offline`。

## 8. 安全与合规

管理端口内网/本机；登录 scrypt；HttpOnly Cookie + SameSite=Lax；写操作 CSRF；登录失败限流；5 类角色最小权限；审计追加写；密钥只写不读；CSP；媒体经控制面同源代理；PII 脱敏与遗忘。

## 9. 里程碑

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 基座 | 双进程骨架、SQLite、RBAC/审计、内部 API/事件流、适配器 | 完成 |
| M1 核心闭环 | 工作台、设备、场景/角色、知识审核、对话审计、记忆隐私、发布/版本 | 完成 |
| M2 大脑增强 | AI 供应商主备路由、text-embedding-v4 混合检索、技能中心 + function calling、确定性编排、动作包清单、人脸身份映射 | 完成（唤醒/打断与真人识别依赖端侧 SDK，另列） |
| M3 业务与通信 | CRM 线索（工具/转人工/后台）、合规抽检、通信规则与记录、拨号网关、静默联动、告警外发、业务看板 | 完成（真实 4G/VoIP 依赖电话/媒体网关，明确 501） |
| M4 硬化 | 组织级数据隔离、多机发言租约、分块向量、备份/恢复/升级、性能基线、试点验收 | 完成（真实双机/电话/SDK 与长跑另列） |
| M5 AIControl 接管 | 8002 运行时并入 8801：设备/设置/指令/工具/知识/对话/记忆/配置/日志，8002 仅作数据面 | 完成（M6 进一步取消 8002） |
| M6 完全合并 | OTA/WS/实时语音/ASR/TTS/MCP/固件/日志迁入 8801 同一进程，8002 停止，公网切 20003 | 完成（MQTT/UDP 保持配置开关） |
| M7 动作库 | 65 个内置动作 + 38 个 UBX 包编目，10 类别/41 分组，动作库供编排选择 | 完成（UBX 真机试播依赖 Mini SDK 在线） |
| M8 完整人设 | 身份/性格/兴趣/专长/对话风格/8 项能力/服务边界/示例；Prompt 注入 Mini、云对话、实时语音 | 完成（动作触发词保留为数据） |
| M9 角色库 | 10 个可选角色原型，支持查看 Prompt、克隆、选场景、立即绑定设备，也可自建 | 完成（静态原型，克隆后可编辑） |
| M10 能力编排 | 独立模块：触发器/条件/状态分支/多模态节点/优先级/冷却/版本/轨迹；8 个能力包 + 时间轴 | 完成（视觉触发与多机同步依赖端侧事件源） |
| M11 开放 API | 多 API Key、权限/设备范围/有效期、一次性明文、撤销、调用记录、`/openapi/v1` 设备接入 | 完成（Bearer Key，HTTPS/IP 白名单后续） |
| M12 媒体库 | 46 个基础表情、Companion 604 个设备表情、自定义表情、音乐音频上传/试听/授权、Hub 音频播放、编排节点 | 完成（真机表情/动作受低电量限制） |
| M13 Companion 切换 | 真机禁用 AIControl、启动 Companion；控制面 companion 模式、AIControl 隐藏、Companion 状态/播报/动作/表情/音乐接入 | 完成（重启后需复查 AIControl 禁用状态） |

## 10. 验证方法

- 真实角色剧本：超管/运营/知识运营/站长/审计。
- 真实设备：Shell 状态（已通过）、SDK 指令（NOT-RUN，待 USB 启动服务）。
- 真实 UI：无头 Chrome 登录、全页面截图、UI 内试跑。
- 负向：匿名 401、缺 CSRF 403、越权 403、登录限流 429、SDK 离线 409。
- 证据：`docs/TEST_REPORT.md`、`data/shots/*.png`、`data/rbac-verify.json`。

## 11. 开放问题

1. 生产部署是否走 HTTPS 反代与独立内网段？
2. 4G/VoIP 采用设备电话栈还是第三方电话网关（成本/合规）？
3. 人脸注册的端侧写入路径（SDK 无注册接口）。
4. 告警外发渠道（企微/短信/电话）与值班规则。
5. 多机构数据隔离与站长账号的机构范围。
