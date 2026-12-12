# 测试报告：云班长后台管理中心 M1

- 日期：2026-12-10
- 环境：Windows 11 · Node v24.20.0 · Chrome Headless 1440×1000 · 局域网
- 控制面：`http://127.0.0.1:8801`；数据面：`http://127.0.0.1:8802`
- 设备：Alpha Mini `EAA000UBT00000000` · `192.168.1.100` · 固件 `Alpha_Mini-LTE-V2.2.5.917` · 电量 100%
- 证据目录：`data/shots/`（设备/AIControl/知识/对话/设置等）、`data/rbac-verify.json`、`data/m2-verify.json`、`data/m3-verify.json`、`data/m4-verify.json`、`data/m4-restore-verify.json`、`data/perf-m4.json`、`data/aicontrol-integration-verify.json`

## 1. 结论

- 控制面 + 数据面 + 真机 Shell + LLM + TTS + 知识检索 + 审计链路已跑通。
- 权限/CSRF/限流/负向路径 **31/31 通过**（脚本可复跑）。
- M2 增量（主备路由、混合检索、技能/工具调用、编排、动作包、人脸映射）**22/22 通过**，详见 [M2_REPORT.md](M2_REPORT.md)。
- M3 增量（线索、抽检、通信规则、拨号网关、静默联动、告警外发、业务看板）**34/34 通过**，详见 [M3_REPORT.md](M3_REPORT.md)。
- M4 增量（组织隔离、分块向量、发言租约、备份下载）**26/26 通过**；备份恢复 **12/12**；性能 **7/7**，详见 [M4_REPORT.md](M4_REPORT.md)。
- M5 增量（AIControl 8002 并入统一后台）**16/16 通过**，详见 [M5_REPORT.md](M5_REPORT.md)。
- M6 完全合并：OTA/WS/实时语音迁入 8801，8002 已停止，真机经公网 20003 重连并完成连续对话；`verify:aicontrol` **19/19**，详见 [M6_REPORT.md](M6_REPORT.md)。
- M7 动作库：65 个内置动作 + 38 个 UBX 动作包，10 类别 / 41 分组；`verify:actions` **15/15**，详见 [M7_REPORT.md](M7_REPORT.md)。
- M8 角色人设：完整身份/性格/能力/边界画像，Prompt 注入 Mini、AIControl 云对话与实时语音；`verify:personas` **12/12**，详见 [M8_REPORT.md](M8_REPORT.md)。
- M9 角色库：10 个可选角色，可克隆到我的角色并绑定设备；`verify:presets` **11/11**，详见 [M9_REPORT.md](M9_REPORT.md)。
- M10 能力编排：独立模块、8 个能力包、状态流/时间轴、触发器/条件/优先级/冷却/运行轨迹；`verify:orchestrations` **18/18**，详见 [M10_REPORT.md](M10_REPORT.md)。
- M11 开放 API：多密钥、权限/设备范围/有效期、一次性明文、撤销与调用记录；`verify:apikeys` **16/16**，详见 [M11_REPORT.md](M11_REPORT.md)。
- M12 媒体库：610 个表情、自定义表情上传、音乐音频上传/试听/授权、编排媒体节点；`verify:media` **17/17**，详见 [M12_REPORT.md](M12_REPORT.md)。
- M13 Companion 切换：AIControl 真机禁用、Companion 0.9.10 接管、AIControl 设备/OTA/旧页隐藏；`verify:companion` **14/14**，详见 [M13_REPORT.md](M13_REPORT.md)。
- 登录页 + 17 个后台页面通过真实登录 + 无头浏览器截图验证；设备详情内完成一次 UI 试跑。
- SDK 语音/动作/ASR/人脸在 SDK 服务未启动时 **如实返回 409 / sdk_offline**；M5 复跑时 SDK 探针在线但实际连接可能被其他客户端占用，接口返回 `sdk_error`，不伪装成功。

## 2. 自动化验证（`node tools/verify-rbac.mjs`）

最近一次结果：**31/31 PASS**。

| # | 用例 | 结果 | 说明 |
|---|---|---|---|
| 1 | 管理员登录 | PASS | HttpOnly 会话 + CSRF |
| 2 | 匿名访问 | PASS | 401 |
| 3 | 缺 CSRF 写请求 | PASS | 403 |
| 4 | 5 类角色登录 | PASS | 运行后测试账号已清理 |
| 5 | 运营可读设备 | PASS | |
| 6 | 运营不可管账号 | PASS | 403 |
| 7 | 知识运营不可管账号 | PASS | 403 |
| 8 | 站长不可建知识 | PASS | 403 |
| 9 | 审计员可读审计 | PASS | |
| 10 | 审计员不可写知识 | PASS | 403 |
| 11 | 知识运营不可读设置 | PASS | 403 |
| 12 | 知识草稿创建 | PASS | 合规字段校验 |
| 13 | 提交待审 | PASS | |
| 14 | 发布 | PASS | 同步数据面 |
| 15 | 检索命中新资料 | PASS | 2 hits |
| 16 | 运营设备状态指令 | PASS | 真机 Shell |
| 17 | SDK 离线时 say | PASS | 409 `sdk_offline` + 提示 |
| 18 | 运营发布绑定 | PASS | v4→v5 递增 |
| 19 | 绑定版本持久化 | PASS | |
| 20 | 版本列表 | PASS | |
| 21 | 记忆新增 | PASS | 需显式授权标记 |
| 22 | 记忆查询 | PASS | |
| 23 | 遗忘此人 | PASS | revoked=1 |
| 24 | 真实 AI 试跑 | PASS | 2.5–2.8s |
| 25 | 回复带知识来源 | PASS | 新资料 score 3.592 |
| 26 | 对话入库 | PASS | turns 递增 |
| 27 | NDJSON 导出 | PASS | |
| 28 | 审计覆盖关键动作 | PASS | binding.publish / kb.publish / memory.forget / device.command |
| 29 | 知识归档+删除 | PASS | |
| 30 | 登录限流 | PASS | 第 6 次 429 |
| 31 | 匿名/越权审计 | PASS | auth.denied 入库 |

> 说明：验证产生的 `test_*` 账号、测试知识、测试记忆已清理；绑定已恢复为「老班长（严谨）/ 服务站大厅」v5。

## 3. 真实设备与 AI 链路

| 项 | 结果 | 证据 |
|---|---|---|
| Shell 通道（8801） | PASS | 序列号、固件、电量 100%、uptime |
| mDNS 解析 SDK 端口 | PASS | `51482`（服务当前未监听） |
| SDK 控制服务 | NOT-RUN | 端口拒绝；需 USB 启动 PC 助手/伴侣服务 |
| 设备状态入库/展示 | PASS | 工作台、设备台账、详情 |
| 知识检索（bigram） | PASS | 命中示例资料 score 1.087 |
| LLM（Qwen4-max） | PASS | 首字 1.1–2.3s，单轮 2.5–8.3s |
| TTS（qwen-audio-3.1-tts-plus） | PASS | WAV 1,012,364 B；TTS 1.78–5.43s |
| 媒体同源代理 | PASS | `GET /api/media/...` 200 `audio/wav` |
| 机器人播放 | NOT-RUN | SDK 离线；返回 `spoken:false` 并保留音频地址 |
| UI 内试跑 | PASS | 截图 `device-turn-tab.png` |
| 配置快照下发 | PASS | 控制面启动即推送；Hub 落盘 `snapshot.json` |

## 4. UI 验证（无头 Chrome，真实登录）

| 页面 | 结果 | 截图 |
|---|---|---|
| 登录 | PASS | `login.png` |
| 工作台 | PASS | `dashboard.png`（设备 1/1、对话 2、知识命中 50%、首字 1541ms） |
| 设备与资产 | PASS | `devices.png` |
| 设备详情 | PASS | `device-detail.png` |
| AI 试跑结果 | PASS | `device-turn-tab.png` |
| 知识与内容 | PASS | `knowledge.png` |
| 对话审计 | PASS | `conversations.png` |
| 场景模板 | PASS | `scenes.png` |
| 角色人设 | PASS | `personas.png` |
| 用户与记忆 | PASS | `memories.png` |
| 账号与权限 | PASS | `users.png` |
| 操作审计 | PASS | `audit.png` |
| 系统设置（含主备/Embedding/权重） | PASS | `settings.png` |
| 技能中心 | PASS | `skills.png` |
| 编排列表 | PASS | `skills-workflows.png` |
| 编排真实测试 | PASS | `workflow-test.png` |
| 动作包 | PASS | `actions.png` |
| 混合检索测试 | PASS | `kb-search-hybrid.png` |
| 人脸身份 | PASS | `faces.png` |
| CRM 线索 | PASS | `crm.png` |
| 合规抽检 | PASS | `crm-reviews.png` |
| 通信规则 | PASS | `calls.png` |
| 通话记录 | PASS | `calls-records.png` |
| 告警通道 | PASS | `calls-channels.png` |
| 多机协同 | PASS | `calls-cluster.png` |
| 组织管理 | PASS | `orgs.png` |
| 备份与升级 | PASS | `maintenance.png` |

说明：
- 登录页首次 `/api/auth/me` 401 是预期的未登录探测，浏览器控制台会出现 1 条网络 401；不影响功能。
- 管理台 CSP 默认 `default-src 'self'`；试跑音频通过控制面同源代理播放，避免跨端口媒体被拦截。

## 5. 验证中发现并修复的问题

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| 1 | 工作台 500 `reading 'get'` | 路由未注入 `req.query` | 统一在分发器挂载 URLSearchParams |
| 2 | 设备页显示 Hub 离线 | 数据面 `/devices` 无 `ok` 字段 | 客户端归一化 `{ok:true,...}` |
| 3 | 知识/绑定/记忆写入 500 | 无路径参数路由把 `params` 当 `session` | 统一处理签名 `(req,res,params,session)` |
| 4 | 设备页首屏 4–15s | 每次请求都同步探测 SDK | Hub `/devices` 默认返回缓存，`?force=1` 才刷新；首屏 100ms |
| 5 | 中文检索 curl 无结果 | Windows curl 把 `-d` 中文转 GBK | 客户端问题；Node/浏览器 UTF-8 正常，文档记录 |
| 6 | 版本表为空 | 种子绑定未写 config_versions | 种子与存量自动回填 v1 |
| 7 | 满电显示“充电中” | Full 被当成 charging | 仅 `charging` 视为充电 |
| 8 | Hub 进程在一次验证中退出 | 未捕获异常日志缺失 | 增加 `unhandledRejection`/`uncaughtException` 日志；改用 detached 启动；35s+ 稳定观察 |

## 6. 未验证 / 未实现（NOT-RUN）

| 项 | 原因 | 下一步 |
|---|---|---|
| SDK `say/action/expression/behavior/volume/listen/face` | SDK 服务未启动（Shell 在线） | USB 启动 PC 助手/伴侣服务后复测 |
| 真机语音播放/打断/唤醒 | 同上 | USB 后复测，唤醒/打断需端侧音频 |
| 人脸注册与真人识别 | SDK 无注册写入接口；映射已完成 | 端侧方案 |
| 4G 原生通话 / 小程序 VoIP | 规则/记录/网关派发已验证；真实拨号与媒体未接入 | 电话网关/媒体服务 |
| 动作包真机播放 | 上传/发布/清单已验证；推送与播放未接 | ADB/SDK 端侧通道 |
| 真实企微群机器人告警 | 本地 Webhook 投递已验证；无企微密钥 | 配置企微机器人后复测 |
| 组织级数据隔离 | 有字段未做行级隔离 | M4 |
| 公网 HTTPS/反代 | 当前内网 HTTP | 部署阶段 |
| 多机协同防抢话 | 未做 | M4 |
| 静默联动长跑 | 规则/模拟检查已验证；未做无人值守长周期 | M4 试点 |

## 7. 复跑方式

```bash
# 1) 启动（或在两个终端分别 node server/index.js / node hub/index.js）
start-all.bat

# 2) 接口与权限
node tools/verify-rbac.mjs

# 3) UI 截图与 UI 试跑
node tools/cdp-verify.mjs
```

复跑注意：
- 每次复跑会新建测试知识/对话/绑定版本；验证脚本会清理知识，但对话与审计会保留（审计按设计不可删）。
- 登录限流为内存态，重启控制面即重置。
- 运行 `verify-rbac.mjs` 前确保 Hub 已启动，否则绑定发布与试跑会返回 502。
