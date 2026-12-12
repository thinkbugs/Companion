# ubt-Companion 小程序（云班长用户端）

原生微信小程序，对接 `wukong-console` 的 `/api/app/v1`。支持终端用户（主人/家人/访客）与服务站员工两种角色；5 个 Tab：首页/对话/遥控/表演/我的。

## 运行

1. 启动后台（仓库根 `wukong-console`）：`node server/index.js`（8801），数据面 `node hub/index.js`（8802）。
2. 微信开发者工具 → 导入项目 → 选择本目录 `ubt-miniprogram`。
3. `project.config.json` 中的 AppID 为现有项目 AppID；公开复用时请替换为你自己的 AppID，或使用测试号 / 游客模式（已关闭域名校验）。
4. 登录页可修改服务器地址：模拟器用 `http://127.0.0.1:8801`，真机预览用 `http://<电脑 LAN IP>:8801`。
   > 小程序默认 API 地址指向作者部署环境；复用时请在登录页改为你的后端。
5. 未配置微信 AppID 时，服务端为开发登录（按本机随机 openid 建用户）；配置 `WX_APPID` / `WX_SECRET` 后自动走 `code2session`。

## 页面

| 页面 | 路径 | 说明 |
|---|---|---|
| 首页 | `pages/home/index` | 按身份分流：主人/家人/访客/员工；今日关怀、直接办事、推荐节目、设备健康、员工工作台 |
| 对话 | `pages/chat/index` | 微信手机端风格：时间分隔、绿/白气泡、来源、语音/加号面板、同步播报 |
| 遥控 | `pages/control/index` | 移动/停止、音量、字幕、610 表情、91 动作 |
| 表演 | `pages/shows/index` | 35 节目库、预览、开演进度、停止、电量安全闸门 |
| 我的 | `pages/mine/index` | 资料、设备、记忆隐私、TTS 偏好、服务器地址、退出 |
| 登录 | `pages/login/index` | 开发/微信登录、隐私同意 |
| 绑定 | `pages/bind/index` | 6 位绑定码 |
| 提醒 | `pages/reminders/index` | 设备本机提醒的增删查 |
| 人脸 | `pages/faces/index` | 录入/删除/列表 |
| 家人与访客 | `pages/members/index` | 成员、邀请码、有效期 |
| 服务站 | `pages/staff/index` | 本站设备/告警/工单、发码、今日节目单/立即开演、排队叫号、旅程/评价 |

## 关键约定

- 认证：`Authorization: Bearer <app_token>`，30 天；401 自动清除并回登录页。
- 绑定：管理员在后台 `/app-access` 或员工在小程序内生成 6 位码；一次性、默认 10 分钟。
- 角色：主人/家人可控制；访客仅播报、字幕、停止；员工可见本机构设备。
- 设备链路：8801 → Hub 8802 → Companion 8081/7788 → Mini SDK；失败如实返回，不伪造成功。
- 低电量（<20%）动作/表情会被设备拒绝，属预期保护。

## 首页身份

- 主人：设备状态、今日关怀（仪式/提醒/最近对话）、直接办事、快捷动作、推荐节目、家人照护、设备健康。
- 家人：以关怀为主，不显示成员管理。
- 访客：对话/节目预览，隐藏动作与仪式，显示有效期。
- 员工：服务站工作台（在线/告警/转人工/今日对话、今日节目单、本站设备、发码与告警处理）。

| 预约 | `pages/appointment/index` | 日期/时段/业务预约、我的预约、签到取号 |
| 取号 | `pages/ticket/index` | 现场取号、排队进度、叫号提示、取消、5 星评价 |
| 留言 | `pages/messages/index` | 家人文字/录音留言/回复、机器人转达、重播 |
| 仪式 | `pages/rituals/index` | 专属早安/故事/用药/睡前、纪念日，时间与星期、启停 |

## 图标

- 使用 Lucide 官方图标，按需生成 64/81px PNG（jade/ink/copper/white/muted）。
- 5 个 Tab（48px）、首页快捷动作、节目卡、遥控方向/停止/音量/字幕、我的/员工页、对话输入栏均使用统一图标。
- 资源目录：`assets/icons/`；按实际使用生成，不打包全量图标。

## 节目系统

- 节目库 35 个 / 20 类：迎宾、分流、政策、优待证、招聘、军体拳、仪式、讲解、反诈、等候、满意度、活动暖场、日常陪伴、节日、生日、睡眠、健康、助老、亲子、合影等。
- B 端：后台节目排期（HH:MM + 星期）到点自动开演；低电量/离线记录“未开演”；多机同演最多 8 台；员工工作台显示今日节目单并可立即开演。
- 开演前检查在线与电量门槛；不满足时只能预览。
- 预览不下发设备动作；开演返回 runId，小程序 1.2s 轮询进度，可随时停止。
- 设备链路失败如实显示“部分完成/失败”，不伪造成功。
- 相关接口：`GET /api/app/v1/performances?deviceId=`、`POST .../performances/:code/preview|start`、`GET .../performances/runs/:id`、`POST .../performances/stop`。

## 验证

```bash
# 后端 API（仓库 wukong-console）
node tools/verify-app-api.mjs          # 32 项（不含对话）
CHAT=1 node tools/verify-app-api.mjs   # 33 项（含真实对话）

# 小程序客户端层（模拟 wx.request，跑真实后端）
node ubt-miniprogram/tools/verify-client.cjs

# 节目系统与 B 端（仓库 wukong-console）
node tools/verify-performances.mjs
node tools/verify-b-suite.mjs
node tools/verify-service-desk.mjs
node tools/verify-c-family.mjs
node tools/verify-appointments.mjs
```

UI 证据：`wukong-console/data/shots/m14-*.png`；完整矩阵见 `wukong-console/docs/M14_REPORT.md`。

## 正式上线前

- 配置 `WX_APPID` / `WX_SECRET`（环境变量，不入库），HTTPS 反代 + 备案域名，并在小程序后台配置 request 合法域名。
- 订阅消息模板（离线/低电量/告警）与隐私协议审核。
- `project.config.json` 的 `appid` 替换为正式 AppID。
