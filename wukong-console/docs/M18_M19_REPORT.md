# M18/M19/M20 验收报告：B 服务台/预约 + C 家人连接 + 真实表情

日期：2026-12-10 · 在 M16 节目系统之上增量交付

## 0. M20 增量（2026-12-10 深夜）

- **预约/窗口分诊**：`service_windows` + `service_appointments`；12 个时段（09:00–11:30、14:00–16:30，每段 5 人）；业务类型自动映射窗口；预约→确认→签到自动生成现场号→办结；`verify-appointments` **14/14**。截图 `m20-appointment*.png`、`m20-staff-appointments.png`。
- **家人回复/纪念日**：留言支持 `parent_id` 回复；`family_anniversaries` 支持生日/入伍/结婚/家庭纪念，按日调度并调用 `anniversary_memory` 节目（个性化称呼/标题/周年）；`verify-c-family` 扩到 **17/17**。截图 `m20-rituals-anniversary.png`。
- **真实表情图**：Companion 0.9.15 新增 `/api/library/file`（0.9.16 构建完成，OTA 待系统确认）；后台 `/api/app/v1/expression-assets/:id` 按需缓存机器人 `/system/files/expresss`，遥控页显示真实眼睛 GIF/PNG，并有“暂无预览”的诚实回退（288 个 Lottie JSON 无直接位图）。截图 `m20-control-real-expressions.png`。
- 节目库扩到 **35 个 / 20 类**（新增专属早安、纪念日回忆）。

## 1. M18 B 端服务台（取号 / 满意度 / 访客旅程）

### 1.1 数据与接口

- 表：`service_tickets`、`service_reviews`、`app_events`（`server/db.js`）。
- 业务模块：`server/service-desk.js`。
- 用户端：
  - `POST /api/app/v1/devices/:id/tickets`（A/B/C/D 前缀、重复取号返回当前号）
  - `GET  .../tickets/current`（当前号 + 最近已办结号）
  - `POST .../tickets/:id/cancel`
  - `POST .../reviews`（1–5 分 + 标签 + 文字，同工单不可重复）
  - `GET  .../reviews/mine`
- 员工端：
  - `GET  /api/app/v1/staff/tickets`（本机构，含等待/叫号/办理中）
  - `POST .../staff/tickets/:id/call|serve|done|miss`（叫号可同步机器人播报/字幕）
  - `GET  .../staff/reviews`、`GET .../staff/journey`
- 管理端：`GET /api/service-tickets|service-reviews|service-journey`、`POST /api/service-tickets/:id/:action`。

### 1.2 体验

- 用户：小程序“现场取号”→ 大号票号/前面人数/当前等待 → 叫号提示窗口 → 办结后出现 5 星评价与标签。
- 员工：服务站工作台显示近 7 天旅程、排队列表、叫号/完成/过号、最近评价。
- 管理：新增“服务旅程”页：访客→取号→叫号→办结→评价漏斗、转化率、每日服务量、评分分布、最近事件。

### 1.3 验证

`node tools/verify-service-desk.mjs` **16/16 PASS**：

- 取号 A001、重复取号返回当前号、排队位、员工可见。
- 叫号（announce=false）→ 用户端同步 called + 窗口；办结后当前号清空。
- 5 星评价、重复评价 400、员工评价统计 5 分。
- 员工/管理端服务旅程、管理端工单、B 前缀、取消排队。

UI 实机：`m18-ticket-form.png`、`m18-ticket-issued.png`、`m18-ticket-called.png`、`m18-ticket-review.png`、`m18-ticket-reviewed.png`、`m18-staff-desk.png`、`m18-staff-called.png`。

## 2. M19 C 端家人连接

### 2.1 家人留言 / 声音

- 表：`family_messages`；服务端 `server/family.js`。
- 文字留言由机器人 TTS 播报；录音（mp3/wav/m4a/aac/amr，≤3MB）保存到 `data/audio`，通过 Hub `play-audio` 播放；失败回退文字播报。
- 机器人离线时先保存，状态“待播放”，上线后可“再播一次”。
- 小程序：`pages/messages/index`，支持文字、录音、重播；聊天加号面板直达留言。
- 验证：`verify-c-family.mjs` 文字/语音保存、列表、播放接口；音频文件落盘。

### 2.2 每日仪式

- 复用 `performance_schedules`：个人早安（07:30）、老兵故事（15:00）、用药提醒（20:00）、睡前放松（21:30）。
- 用户端 API：`GET/POST/DELETE /devices/:id/rituals`、`POST .../toggle`；仅主人/家人可管理，C 端节目限制。
- 小程序：`pages/rituals/index`，预设/时间/星期/启停/删除；到点由统一调度器执行，低电量记录“未开演”。
- 验证：创建/停用/删除、非 C 端节目拒绝、列表可读。

### 2.3 个性化节目

- 节目引擎支持 `{{name}} / {{date}} / {{greeting}}` 变量，按用户昵称与时间替换。
- 新增 `personal_morning` 专属早安（纯语音，门槛 5%）；预览轨迹显示替换后的真实口播。
- 验证：预览标签/详情含“C端验证”、日期与问候语。

### 2.4 验证

`node tools/verify-c-family.mjs` **11/11 PASS**：

- 文字/语音留言保存与列表、音频落盘。
- 仪式列表、创建专属早安、非 C 节目拒绝、停用/删除。
- 专属早安节目可见、变量替换为本人称呼、留言写入设备频道。

UI 实机：`m19-messages.png`、`m19-rituals.png`。

## 3. M20 边界（新增）

| 项 | 状态 |
|---|---|
| 真机动作链 | 38% 电量；迎宾节目 say/表情/字幕成功，军礼动作 ack 超时（>50s），动作/音乐同步仍 NOT-RUN |
| Companion 0.9.16 | 构建完成，OTA 下载/校验通过，但系统安装确认未自动完成；0.9.15 已支持真实表情文件接口 |
| 表情位图覆盖 | 212 GIF + 104 PNG 有真实预览；288 个 Lottie JSON 显示“暂无预览”（不伪造图标） |
| 管理员服务旅程截图 | 页面/API 通过；管理员浏览器截图未取，员工端已实机 |

## 4. 边界与未完成

| 项 | 状态 |
|---|---|
| 机器人真实播放家人录音 | API/落盘/回退已完成；Hub/SDK 音频真实出声未做人工听检 |
| 真人声音复刻（克隆音色） | 未实现；当前是“录下的原声播放 + 文字 TTS” |
| 节目动作/音乐同步真机验收 | 电量 25%，动作类门槛 30–50%，NOT-RUN；纯语音节目可演 |
| 后台服务旅程页视觉 | 页面构建与 API 通过；本次未截取管理员浏览器截图（员工端旅程已实机） |
| 取号叫号机器人播报 | 接口支持 announce=true；测试用 false 避免夜间出声，真实播报未听检 |
| 多机同步 | 底座完成，双物理机 NOT-RUN |

## 4. 下一步

1. 充电 ≥50%：真机验收军体拳/律动、叫号播报、家人录音播放。
2. 音色复刻：DashScope voice-enrollment + 家人声纹授权/撤回。
3. 服务台增强：窗口/队列分诊、预约取号、到号短信/订阅消息。
4. 管理端服务旅程截图与导出报表。
5. C 端：家人语音回复、纪念日节目、健康/睡眠长期数据。
