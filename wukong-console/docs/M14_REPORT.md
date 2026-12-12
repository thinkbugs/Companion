# M14 验收报告：ubt-Companion 小程序端（用户端管理）

日期：2026-12-10 · 版本：v0.14.0

## 1. 交付范围

| 交付物 | 路径 | 状态 |
|---|---|---|
| 用户端 API | `server/app-api.js`（挂载 `/api/app/v1`） | 完成 |
| 数据库 schema v12 | `server/db.js`（app_users/app_sessions/app_device_members/app_bind_codes） | 完成 |
| Companion 指令扩展 | `hub/mini/companion-http.js`、`hub/devices.js`（提醒/人脸/传感器/音量/移动） | 完成 |
| 每用户对话上下文 | `hub/devices.js`、`hub/ai.js`、`hub/index.js`（`historyKey`） | 完成 |
| 告警自愈 | `server/api.js`（低电量恢复/设备上线自动消解） | 完成 |
| 小程序工程 | `ubt-miniprogram/`（原生，10 页） | 完成 |
| 后台管理页 | `web/src/views/AppAccess.vue` + 路由/导航 | 完成 |
| 验证脚本 | `tools/verify-app-api.mjs`、`ubt-miniprogram/tools/verify-client.cjs` | 完成 |
| 规划 | `docs/M14_MINIPROGRAM_PLAN.md` | 完成 |

## 2. 功能清单

### 2.1 用户端（小程序）

| 页面 | 能力 |
|---|---|
| 登录 | 微信 code2session；无 AppID 时开发登录；隐私同意；服务器地址 |
| 首页 | 设备状态（在线/电量/充电/固件/角色/场景）、快捷动作、最近对话、提醒/家人入口、告警 |
| 对话 | 文本对话、知识来源、快捷问题、可选机器人同步播报、本地历史 |
| 遥控 | 移动/步数/停止、音量、屏幕字幕、表情网格 610 项、动作库 91 项 |
| 我的 | 资料编辑、设备切换/解绑、隐私记忆撤回、TTS 偏好、服务器地址、退出 |
| 绑定 | 6 位绑定码 |
| 提醒 | 列表/新增/删除（设备本机执行） |
| 人脸 | 列表/录入/删除（机器人摄像头三姿态） |
| 家人与访客 | 成员列表、家人/访客邀请码、移除成员、有效期 |
| 服务站 | 本站设备/告警/转人工、发放主人/家人/访客码、跳转控制 |

### 2.2 管理端

- 「小程序用户」页：用户列表、角色（用户/员工）、机构、设备数、状态、最近登录、停用/启用。
- 「签发绑定码」：设备 + 主人/家人/临时访客 + 备注；绑定码只显示一次；记录列表可撤销。
- 权限：列表 `devices:read`；角色变更 `users:write`；发码/撤销 `devices:write`；站长仅见本站。

### 2.3 安全与隐私

- app token（30 天，可撤销）与管理员 Cookie 完全分离；app token 调管理接口 401。
- 成员/机构双重校验；访客仅可播报、字幕、停止；跨用户访问 403。
- 绑定码一次性、10 分钟、错误限流；访客到期自动失效。
- 记忆仅注入 `person_key=appu_<id>`；对话上下文按用户隔离（`historyKey`）。
- 设备指令与对话审计写入 `audit_logs`（`app.command` / `app.turn`）。

## 3. 验证结果

### 3.1 API 端到端（`node tools/verify-app-api.mjs`）

**33/33 PASS**（含真实对话一次）：

- 匿名 401；管理员登录/CSRF；开发登录；app token 越权 401。
- 生成绑定码、错误码拒绝、绑定成功、一次性复用拒绝。
- 设备列表/详情/动作 91/表情 610/提醒/传感器。
- 跨用户访问与指令 403；非员工工作台 403。
- 管理员设置员工+机构 → 员工工作台/工单 200 → 恢复用户。
- 主人生成家人码 → 家人绑定；访客码 → 访客绑定；访客移动 403。
- 真实对话返回 reply/sources；记忆/成员/管理列表正常。

### 3.2 小程序客户端层（`node ubt-miniprogram/tools/verify-client.cjs`）

**14/14 PASS**：配置、开发登录、绑定、资料、设备、动作、表情、提醒、传感器、成员、访客码、告警、记忆、退出清理。

### 3.3 微信开发者工具可视化

| 页面 | 证据 |
|---|---|
| 首页（空） | 开发登录后空状态 |
| 绑定页 | `data/shots/m14-bind.png` |
| 首页（真实设备） | `data/shots/m14-home.png` |
| 对话（真实回复+来源） | `data/shots/m14-chat.png` |
| 遥控 | `data/shots/m14-control.png` |
| 我的 | `data/shots/m14-mine.png` |
| 家人与访客 | `data/shots/m14-members.png` |
| 提醒 | `data/shots/m14-reminders.png` |
| 人脸 | `data/shots/m14-faces.png` |
| 服务站工作台 | `data/shots/m14-staff.png` |
| 后台小程序用户页 | 浏览器实机页面 `/app-access`，统计/用户表/绑定码表渲染正常 |

控制台：仅 `WeChatLib 3.18.0` 一条 info，无运行时 error。网络：`/api/app/v1/*` 200。

### 3.4 真实设备

- Companion 0.9.10 在线，WebConsole 8081 / WS 7788；首页显示 19% 充电中、伴侣在线。
- 对话“服务站今天上班吗？”返回 09:00–17:00、周末预约、浉河区地址与 3 条来源。
- 低电量（<20%）时动作/表情会被设备拒绝，接口如实返回，UI 提示失败。

## 4. NOT-RUN / 边界

| 项 | 原因 |
|---|---|
| 真机动作/表情/移动 | 电量 17–19%，系统低电量保护拒绝 |
| 小程序内“让机器人念出” | 未做声学确认，避免低电量/环境干扰 |
| 微信正式登录 | 无 AppID；当前为开发登录 |
| HTTPS/备案域名 | 生产资源未就绪；当前 LAN `192.168.0.23:8801` |
| 订阅消息 | 需正式 AppID + 模板 ID（P2） |
| 访客到期自然失效 | 未做时间跨越测试；到期过滤逻辑已实现 |
| 员工处理转人工/告警 | 小程序只读展示；处理仍在后台 |
| 对话审计按人过滤 | `turns` 仍为设备级；后续可加 app user 映射 |
| AIControl 抢占 | 重启后仍需 `ensure:companion` 复查 |

## 5. 部署与配置

- 开发：开发者工具打开 `ubt-miniprogram`（游客 AppID），关闭域名校验；登录页填写 `http://<LAN IP>:8801`。
- 生产：设置 `WX_APPID` / `WX_SECRET`（不要入库），HTTPS 反代 + 备案域名，小程序合法域名配置；订阅消息模板走环境变量。
- 管理端：`npm run build` 后由 8801 同源提供；新增页 `/app-access`。

## 6. 后续（P2）

1. 微信正式 AppID + 登录/手机号授权 + 订阅消息（离线/低电量/告警）。
2. 对话按用户映射与家属隐私视图。
3. 访客到期通知、临时访客使用记录。
4. 相册/视频通话（Companion MJPEG/WebRTC）与远程看护。
5. 生产 HTTPS、多机构部署与灰度。
