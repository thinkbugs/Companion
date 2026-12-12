# M16.3 节目个性化基础验收报告

日期：2026-12-11 · 控制面 v0.16.0 · 对应产品蓝图「个性化节目」基础层

## 1. 本次落地

- **家人留言 / 原声节目步骤**：新增 `family` 步骤类型。
  - 开演时取该设备最新一条 `pending` 家人留言；有原声先播原声（`play-audio`），音频失败或没有音频时用文字 TTS（`家人留言，{from}说：{text}`）；播放成功标记 `played/played_at`，没有留言则步骤 `skipped` 并在轨迹写明。
  - 支持指定 `messageId`，但编辑器提示“仅对拥有该留言的设备有效”。
  - 节目编辑器新增“家人留言”类型；提示原声优先、无音频回退、没有则跳过。
  - 与既有真机音频播放一样，原声真实出声仍需设备听检；本次以 mock Hub 验证选择/回退/状态/轨迹链路。
- **政策播报步骤**：新增 `policy` 步骤类型。
  - 编辑器填写政策主题；开演时从平台**已发布且未过期**的知识库检索，取标题+摘要播报，轨迹记录来源部门/日期；未命中则 `skipped`，不编造政策。
  - 仅用平台内部知识库，无外部网络；与政策数据源“实时”差异：内容由知识库运营更新决定。
- **天气播报步骤**：新增 `weather` 步骤类型。
  - 用户确认方案：Open-Meteo（免费无 Key）+ 机构所在城市。
  - 城市解析：优先机构 region/名称内置城市表（信阳/浉河等），否则 Open-Meteo geocoding（仅接受中国结果）；无城市则跳过。
  - 开演时取当日实况/最高最低温，播报“今天是{date}，{城市}今天{天气}，气温{min}~{max}℃，当前{temp}℃”；15 分钟缓存；服务失败/无城市 `skipped` 并写明，不伪造。
  - 只发送机构城市/坐标，不采集设备精确定位；外部依赖为 Open-Meteo。
- **家人声音复刻**（把家人音色用于文字留言）：
  - 小程序 `pages/voice`：设备主人/家人录 20 秒 **WAV 16k**，明确授权后上传；后端异步调用 Qwen voice-enrollment（仅 TTS 音色），`app_user_voices` 记录 `enrolling/active/failed`；页面轮询状态，支持试听与删除。
  - 文字留言播放顺序：**原声录音优先** → 发送人已复刻则用其克隆音色 `/tts` 生成 MP3 后 `play-audio` → 再回退云班长音色；每次结果如实返回 `voiceUsed`/轨迹标注（原声/家人音色/云班长音色）。
  - 匿名/访客不能复刻；仅设备主人或家人；删除时立即解绑并清理本地样本，同时尽力请求 provider 删除音色（失败不影响本地删除，边界如实说明）。
  - 小程序入口：我的 → 我的声音；家人留言页顶部“我的声音”；发送文字留言返回 `voiceUsed=family` 时提示“已用你的声音转达”。
- 节目播报/字幕支持变量：`{{name}}`、`{{date}}`、`{{greeting}}`、`{{weekday}}`、`{{festival}}`、`{{org}}`、`{{device}}`、`{{viewer}}`、`{{title}}`、`{{years}}`。
- 变量来源：
  - `name`：设备主人（`devices.owner_app_user_id` → `app_users.nickname`）；无主或昵称为空时回退「老班长」。
  - `org` / `device`：设备所属机构与设备名。
  - `viewer`：小程序操作人昵称；`date/greeting/weekday/festival` 按服务端时间计算（固定公历节日）。
  - `title/years`：纪念日定时节目传入。
- 注入位置：
  - `performance.preview/start` 统一合并 `defaultVars(device)` 与调用方覆盖；小程序、定时节目、多机同演、纪念日自动获得默认变量。
  - 小程序不再用操作人昵称冒充被称呼人；家庭/员工操作时默认称呼设备主人。
  - 后台试播/预览支持显式 `name` 覆盖（控制台 `{deviceId, preview, name}`）。
- 编辑器：
  - 新增「可用变量」提示条；文本输入占位提示变量。
  - 保存/校验时扫描 `{{var}}`，未知变量给出警告（例如 `{{weather}}`），开演时会如实替换为空，不伪造天气/政策数据。
  - 本地预览用示例值渲染变量，不驱动机器人。
- 未做：真实天气/政策实时数据源（需要外部天气服务与政策知识选择策略）；当前不伪造，编辑器明确警告。

## 2. 验证

- `node tools/verify-family-voice.mjs` **10/10 PASS**（mock Hub，真实 DB/文件）：
  - 文字留言命中家人克隆音色 `/tts`；MP3 走 `play-audio`；标记 played；节目 family 步骤轨迹标注“家人音色”；解绑后清空/profile 软删。
- `node tools/verify-family-voice-api.mjs` **10/10 PASS**（真实 8801 API）：
  - 小程序 dev 登录；家人音色绑定可见；**provider voiceId 对客户端隐藏**；未授权/非 WAV/立体声 44.1k 拒绝；删除后绑定清空；试听需 active；试听 6 次/分钟后 429。
- `node tools/verify-family-voice-recovery.mjs` **10/10 PASS**：
  - 重录失败恢复旧 active 音色；成功才软删旧 profile；stale enrolling 可重试；新用户失败如实 failed；WAV fmt 深度校验。
- 小程序页面：由“Companion小程序端开发”会话在微信开发者工具复测，`active/enrolling/failed/denied` 四态 **console 无 error**；修复了真实卸载 `InnerAudioContext.destroy()` 异常；补“重录失败已恢复原音色”提示与“最多 60 字 / 每分钟 6 次”试听提示；页面确认不依赖 `profile.voiceId`；入口正常。截图：`m25-voice-final4.png`、`m25-voice-recovered.png`、`m25-voice-active-note.png`、`m25-voice-preview-error.png`、`m25-voice-enrolling-fixed.png`、`m25-voice-failed-fixed.png`、`m25-voice-denied.png`。**真实录音 + Qwen 复刻仍 NOT-RUN**；429 UI toast 未用真实音色主动触发，限流由 API 测试覆盖。
- 测试账号 `验证用户A/B/C`（id 130/131/132）已按精确 ID 清理；device1 仅剩真实 user 50（owner），user 50 无音色绑定、无样本。
- `node tools/verify-family-program.mjs` **11/11 PASS**：原声优先、文字兜底、无留言跳过、指定留言警告。
- `node tools/verify-policy-program.mjs` **8/8 PASS**（mock Hub，真实知识库）：
  - 已发布知识命中后播报标题+摘要，轨迹记录来源；空主题拒绝；无命中 skipped。
- `node tools/verify-weather-program.mjs` **8/8 PASS**（真实 Open-Meteo）：
  - 机构「信阳浉河」解析为信阳·浉河区；实况 8℃、3~9℃、大致晴朗；缓存复用；无机构城市诚实跳过；轨迹记录 Open-Meteo。
- `node tools/verify-personalization.mjs` **7/7 PASS**：
  - 预览 `personal_morning` 显式 `name=王老兵` → `王老兵，早上好。今天是12月11日…`。
  - 无覆盖 → 默认称呼「老班长」；无未解析 `{{`。
  - `personal_morning` C 端节目可读取。
- `node tools/verify-performance-editor.mjs` **21/21 PASS**（含 `{{weather}}` 未知变量警告、family/policy/weather 步骤校验）。
- `node tools/verify-performance-editor-ui.mjs` **17/17 PASS**，0 控制台错误；编辑器显示「可用变量」「家人留言」「政策播报」「天气播报」步骤。
- 既有节目回归：`node tools/verify-performances.mjs` **8/8 PASS**（设备真实开演按环境变量跳过）。
- 截图：`data/shots/program-editor.png`。

## 3. 边界

- 家人音色页面已在微信开发者工具编译并完成空态/授权/active/enrolling/failed/受限态与入口验收；**真实录音上传 + Qwen 复刻未执行**（NOT-RUN），需真人声与麦克风权限时再做一次短样本验收。
- provider 实际复刻沿用 P0 已验证的 Qwen voice-enrollment；本轮以 mock Hub 与真实 8801 API 验证绑定/校验/回滚/试听限流链路。
- 删除会解绑并删本地样本，provider 音色采用 best-effort 删除；若 provider 拒绝，本地不再使用，但远端留存边界如实说明。
- 天气依赖 Open-Meteo 外部服务；服务不可用/无机构城市时如实跳过，不伪造。城市按机构 region/名称解析，未做设备 GPS。
- 政策内容来自平台已发布知识库，运营更新节奏决定“实时性”；不接外部政策接口。
- 设备真实开演、纪念日实际触发仍需真机/时间窗验收；家人留言原声真实出声遵循既有 Hub/SDK 通道，需设备听检。
