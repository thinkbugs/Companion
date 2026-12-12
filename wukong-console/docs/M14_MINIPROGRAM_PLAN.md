# M14 规划：ubt-Companion 小程序端（用户端管理）

日期：2026-12-10 · 版本目标：v0.14.0

## 1. 目标与边界

把 8801 控制面从“后台管理员使用”扩展到“终端用户与服务站员工使用”：

- 终端用户（老兵/家属）：微信扫码登录 → 绑定机器人 → 查看状态 → 与云班长对话 → 遥控动作/表情/移动 → 提醒 → 人脸记忆 → 家人/访客授权 → 记忆与隐私管理。
- 服务站员工：登录后查看本站设备总览、告警、转人工工单，生成绑定码/临时访客码。
- 不做：VIP 直播/激活、酒店模式、舵机微调、任意 APK 商店；不做 4G/VoIP 真实通话（沿用后台既有 501 边界）。

决策（已确认）：

| 决策 | 选择 |
|---|---|
| 技术栈 | 原生微信小程序（零构建，开发者工具直接打开） |
| 角色范围 | 双角色：终端用户 + 服务站员工 |
| 后端载体 | wukong-console 新增 `/api/app/v1`，复用 Hub/Companion/对话/记忆/告警 |
| 微信资源 | 暂无 AppID，先游客 AppID + 开发登录；拿到 AppID 后只换配置 |

## 2. 现状盘点（模块清单）

### 2.1 Companion（`D:\codeX\ubt-companion`，0.9.10 / code 16）

| 模块 | 职责 | 用户端可用能力 |
|---|---|---|
| CompanionService / DisplayActivity | 前台服务、全屏助手、启动与守护 | 设备在线/播报/字幕 |
| MiniChannel / MiniProto | 8800 SDK 协议：动作/表情/音量/表情库/人脸 | 动作、表情、音量 |
| WebConsole（8081，6 位 token） | 本机 HTTP 控制面 40+ 接口 | 状态/播报/动作/库/提醒/音乐/人脸/移动/安全 |
| CloudAgent | 4 线程云端代理：心跳、指令、语音环、记忆注入 | （后台已有，小程序走 8801 不直连） |
| VoiceEngine / KwsEngine | 连续录音、AEC/VAD、本地唤醒 | 语音唤醒状态 |
| Reminder* | 提醒解析/存储/AlarmManager | 提醒列表/新增/删除 |
| MusicPlayer | files/music + LRC 动作编排 | 音乐播放/停止 |
| VisionService / VisionWatcher / FaceStore | 拍照、人脸检测、注册/识别、迎宾 | 人脸库、注册、遗忘 |
| SafetyMonitor | 红外避障、姿态、自动站起 | 移动、安全状态 |
| ResourceLibrary / Market / PluginManager | 动作/行为/表情库、插件市场与签名门禁 | 表情库 610 项、动作库 |
| Updater / InstallHelperService | OTA、无障碍辅助静默安装 | 版本查询（升级走后台） |
| WebRtcServer / MjpegCamera | 局域网视频/拍照 | 预留（相册/视频后续） |
| AgentHubClient | 机器人本机 Agent 网关 | 预留 |

已核实的空缺陷：超时/低电量会如实失败；TTS ack 缺失但音频可达；AIControl 重启可能抢占 8081/摄像头（M13 已切换 Companion，需复查）。

### 2.2 后台（wukong-console 8801 + Hub 8802）

| 模块 | 主要接口 | 小程序复用方式 |
|---|---|---|
| 认证/RBAC/审计 | `/api/auth/*`，5 角色 | 新增 app token 体系，管理员仍用 Cookie |
| 设备与资产 | `/api/devices*`、`/command`、`/turn` | `/api/app/v1/devices*` 代理并做成员校验 |
| 场景/角色 | `/api/scenes`、`/personas` | 设备详情只读展示 |
| 知识/话术/技能/编排 | `/api/kb`、`/phrases`、`/skills`、`/orchestrations` | 对话链自动生效，小程序不暴露配置 |
| 对话审计 | `/api/turns*` | 用户查看本设备近期对话（脱敏） |
| 记忆/隐私 | `/api/memories*` | `person_key=appu_<id>` 注入/查询/撤回 |
| 人脸档案 | `/api/faces*` | 设备侧注册 + 后台档案双向 |
| CRM/抽检/通信/告警 | `/api/leads`、`/reviews`、`/calls`、`/alerts` | 员工端只读告警/工单 |
| 动作/媒体库 | `/api/actions`、`/expressions`、`/audio-assets` | 遥控页动作/表情网格 |
| 开放 API | `/openapi/v1`（API Key） | 不复用；app token 独立 |
| Hub | `/devices/:sn/command`、`/turn`、`/media` | 后端内部调用 |

### 2.3 数据面通道优先级

`Companion HTTP(8081) → Companion WS(7788) → Mini SDK(8800)`；低电量/离线如实返回错误，不伪造成功。

## 3. 目标架构

```
微信小程序（原生）
   │ Bearer app_token（30 天，可撤销）
   ▼
wukong-console 8801  /api/app/v1  ── 成员/角色/绑定码/限流/审计
   │ 内部复用
   ├─ db(console.db)：app_users / app_sessions / app_device_members / app_bind_codes
   ├─ hub-client → Hub 8802 → Companion 8081/7788 → Mini SDK
   └─ 业务表：devices/device_state/turns/memories/alerts/handoffs/expressions/actions
管理员（Vue3 后台）── Cookie + CSRF ── /api/app-users、/api/app-codes
```

原则：

1. 小程序永不持有管理员口令、设备密钥、Hub token；
2. 所有设备指令经成员校验 + 每分钟限流 + 审计；
3. 用户只能看到自己绑定设备；员工只能看到本站（org）设备；
4. 绑定码一次性、默认 10 分钟、可撤销；
5. 记忆默认不注入，只有 `person_key` 对应本人且已授权才注入。

## 4. 数据模型（schema v12）

```sql
app_users(id, openid UNIQUE, unionid, nickname, avatar, phone, role owner|staff,
          org_id, status active|disabled, consent_at, created_at, last_login)
app_sessions(id, user_id, token_hash UNIQUE, expires_at, ip, ua, created_at)
app_device_members(id, user_id, device_id, relation owner|family|visitor,
                   expires_at, created_at, UNIQUE(user_id, device_id))
app_bind_codes(id, code UNIQUE, device_id, org_id, created_by, created_by_name,
               relation, ttl_seconds, expires_at, status active|used|revoked,
               used_by, used_at, attempts, note, created_at)
```

辅助：`memories.person_key = 'appu_<app_user.id>'`；员工可见本 org 设备；访客成员到期自动失效。

## 5. 接口面（/api/app/v1，Bearer）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | /auth/login | 微信 code2session；无 AppID 时开发登录 |
| POST | /auth/logout | 撤销 token |
| GET/PATCH | /me | 资料、同意记录 |
| GET | /devices | 我的设备（成员 + 员工 org） |
| POST | /bind | 6 位绑定码绑定 |
| GET | /devices/:id | 状态/角色/成员数/绑定信息 |
| POST | /devices/:id/command | say/action/behavior/expression/stop/screen/volume/move |
| POST | /devices/:id/turns | 文本对话（可选设备播报） |
| GET | /devices/:id/turns | 近期对话（脱敏） |
| GET | /devices/:id/actions | 已发布动作包 |
| GET | /devices/:id/expressions | 已发布表情（分页） |
| GET/POST/DELETE | /devices/:id/reminders | 设备提醒 |
| GET/POST/DELETE | /devices/:id/faces | 人脸库/注册/遗忘 |
| GET | /devices/:id/sensor | 电量/充电/姿态/避障 |
| GET/POST/DELETE | /devices/:id/members | 家人/访客成员与授权码 |
| GET | /alerts | 我的设备告警 |
| GET | /handoffs | 员工：本站转人工 |
| GET/DELETE | /memories | 本人记忆查看/撤回 |
| GET | /staff/overview | 员工工作台汇总 |

管理端（Cookie）：

| 方法 | 路径 | 权限 |
|---|---|---|
| GET | /api/app-users | devices:read |
| PATCH | /api/app-users/:id | users:write（角色/状态/机构） |
| GET | /api/app-codes | devices:read |
| POST | /api/devices/:id/app-code | devices:write |
| DELETE | /api/app-codes/:id | devices:write |

## 6. 小程序页面

| 页面 | 内容 |
|---|---|
| login | 品牌、微信登录、开发登录、服务器地址 |
| home (tab) | 设备卡片（电量/在线/角色/场景）、快捷动作、提醒/家人入口、员工工作台卡 |
| chat (tab) | 对话气泡、来源、快捷问题、是否让机器人念出 |
| control (tab) | 方向/步数、停止、音量、表情网格、动作库、屏幕字幕 |
| mine (tab) | 资料、我的设备、隐私记忆、设置、退出 |
| bind | 6 位码绑定、说明 |
| reminders | 列表 + 新增/删除 |
| faces | 人脸列表 + 注册/遗忘 |
| members | 家人/访客成员、生成码、撤销 |
| staff | 本站设备、告警、转人工、发码 |

视觉：延续后台墨绿 `#12241f`/`#2f6b57` + 铜金 `#a8732f` + 沙色 `#f4f0e6`；卡片圆角 20rpx，弱阴影，无廉价渐变。

## 7. 里程碑与工作量

| 阶段 | 内容 | 预估 | 状态 |
|---|---|---|---|
| P0 后端骨架 | 表结构、app token、登录/绑定、设备/指令/对话、限流审计 | 1 天 | 完成 |
| P0 小程序骨架 | 10 页 + API 客户端 + 设计系统 | 1 天 | 完成 |
| P0 管理端 | 小程序用户/绑定码页 + 路由/导航 | 0.5 天 | 完成 |
| P1 设备能力 | 提醒/人脸/移动/音量/动作表情网格、员工工作台 | 0.5 天 | 完成 |
| P1 联调 | 开发者工具、API/客户端自动验证、跨用户隔离 | 0.5 天 | 完成（真机动作受低电量限制） |
| P2 上线 | AppID + HTTPS 备案域名、订阅消息、真机验收 | 待资源 | 待开始 |

风险：微信正式域名/备案未就绪（先用开发模式）；机器人 15% 低电量会拒绝动作（需充电后真机验收）；AIControl 重启抢占 8081（需 `ensure:companion` 复查）。

## 8. 验收标准

- 匿名访问 app 接口 401；管理员 Cookie 不能当 app token；app token 不能调管理接口。
- 用户 A 不能读取/控制用户 B 的设备；员工只能看到本 org。
- 绑定码一次性、过期/撤销后 401；连续错误触发限流。
- 设备离线/低电量时返回真实错误码，不显示“成功”。
- 对话返回 reply/sources，`person_key` 记忆只在本人同意后注入。
- 小程序开发者工具可登录、绑定、查看状态、对话、遥控、提醒、人脸、成员、退出。
- 后台可查看小程序用户、生成/撤销绑定码；审计有记录。

## 9. 部署与配置

- 开发：`http://<PC LAN IP>:8801`，开发者工具关闭域名校验。
- 生产：`WX_APPID` / `WX_SECRET` 环境变量（勿入库），HTTPS 反代 + 备案域名；小程序 `request` 合法域名配置。
- 订阅消息（P2）：告警/离线/电量模板 ID 走环境变量，发送失败不影响主链。

## 10. 实现状态（2026-12-10）

已落地并验收：`server/app-api.js`、schema v12、小程序 `ubt-miniprogram/`、后台 `/app-access`。

验证证据：

- `node tools/verify-app-api.mjs` → **33/33 PASS**（含真实对话）。
- `node ubt-miniprogram/tools/verify-client.cjs` → **14/14 PASS**。
- 微信开发者工具 10 页截图：`data/shots/m14-*.png`。
- 详细矩阵与边界：`docs/M14_REPORT.md`。

已增强：低电量/离线告警恢复后自动消解；告警在用户端不再显示陈旧状态；小程序对话上下文按用户隔离（`historyKey`）。

待资源：正式 AppID、HTTPS 备案域名、订阅消息；低电量充满后复测动作/表情真机播放。
