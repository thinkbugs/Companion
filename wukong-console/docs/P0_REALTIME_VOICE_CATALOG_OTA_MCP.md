# P0 后台交付：Realtime、克隆音色、目录合并、多设备、OTA、MCP

日期：2026-12-11 · 版本 v0.16.0 · Schema v18

## A. Companion Realtime WS（P0）

- URL：`ws://<host>:8801/robot/v1/devices/:sn/realtime?token=<wck_...>`，也支持 `Authorization: Bearer <wck>`。
- 鉴权：现有 `wck` OpenAPI Key + SN 设备权限 + 激活/禁用状态校验。
- 代理：Qwen Realtime `qwen-audio-3.1-realtime-flash`，后端代理，不暴露 provider key。
- 上行：PCM16LE 16kHz 单声道，JSON `input_audio_buffer.append {audio:base64}` 或二进制帧。
- 下行：PCM16LE 24kHz，`response.audio.delta {delta:base64, sample_rate:24000}`。
- 事件：`session.ready`、`stt`、`input_audio_buffer.speech_started/stopped`、`response.created`、`response.audio.delta`、`response.audio_transcript.delta/done`、`tool.call`、`response.done`、`session.fallback`。
- 工具：`search_platform_knowledge`、`get_current_time`、`get_device_status`、`run_skill`（内部路由 25 个工作技能）。
- 超时/额度：上游握手 10s，12s 未 ready → `session.fallback {mode:'turn'}` 并关闭；会话最长 30 分钟；空闲 5 分钟关闭；上行缓存 16s；provider 账户额度决定并发/用量，后端未额外扣减。
- 失败回退：发送 `session.fallback`，Companion 应改用 `/chat` 回合制。
- 实测（`C:/temp/rt_single.pcm`，2.45s）：
  - STT：`优待证怎么申领？`
  - 工具：`search_platform_knowledge`
  - 下行：30 个 delta / 576,000 字节 PCM24
  - 首帧音频：4.6s，总 7.8s
  - 克隆 Realtime 音色复测：40 个 delta / 752,640 字节，首帧 4.4s

## B. 克隆音色 enroll

- 后台 API：
  - `POST /api/voices/enroll` `{name,audioBase64|dataURL,createRealtime}`（WAV ≤30MB、≤60s）
  - `POST /api/voices/:id/audition {text}` → MP3 base64
  - `POST /api/voices/:id/publish {personaId|deviceId}`
  - `POST /api/voices/fallback {personaId|deviceId}`
  - `GET /api/voices`、`DELETE /api/voices/:id`
- 设备 API（Companion 录音入口可直接用）：
  - `POST /robot/v1/devices/:sn/voice/enroll`，raw `audio/wav` 或 JSON `{audioBase64,name}`，wck 鉴权，自动绑定当前设备角色。
- Provider：Qwen voice-enrollment，TTS `qwen-audio-3.1-tts-plus`，Realtime `qwen-audio-3.1-realtime-flash`；同一段音频生成两个 voice_id。
- 实测（合成 48.1s 中文样本，用于验证链路上限；用户真声待 Companion 0.9.17 现场录）：
  - TTS：`qwen-audio-3.1-tts-plus-wcibbt0e-d9ea4f480af242298013fc27c8088d94`
  - Realtime：`qwen-audio-3.1-realtime-flash-wcibbt0er-37782511e0e5465794defe9db9c0cd37`
  - 试听 MP3：74,491 字节，1,449ms
  - 发布/回退：11/11 PASS；Realtime 克隆音色会话已通过。
- 后台：角色人设页新增“克隆音色”弹窗，支持 WAV 上传、复刻、试听、发布到角色、回退默认。

## C. 目录合并与差异

- API：`GET /api/catalog?kind=action|behavior|expression&q=&source=aicontrol|companion|backend&executable=0|1&danger=0|1&page=&pageSize=`、`GET /api/catalog/diff`、`POST /api/catalog/sync`、`POST /api/catalog/test`。
- 同步来源：Companion 401 动作 / 536 行为 / 604 表情 + 后台 103 动作 / 610 表情 + **AIControl 6.6.8 全量参考目录**（`server/data/aicontrol/{action,behavior,expression}.json`，来自 AIControl probe）。
- AIControl 参考目录：
  - UI 展示计数：动作 500 / 行为 568 / 表情 604。
  - 去重唯一 ID：动作 433 / 行为 537 / 表情 604；重复展示行：67 / 31 / 0。
  - Companion 原生：401 / 536 / 604。
  - 行数差：99 / 32 / 0；**去重真实 ID 缺口：32 / 1 / 0**，`gapIdsKnown=true`。
  - 动作缺口为 `cus/*` 自定义/维护动作（`cus/aging`、`cus/balance`、`cus/current`、`cus/jointcheck`、`cus/cer_*` 等）；行为缺口仅 `store_show`；表情缺口 0。
- 合并结果：
  - 动作：467 条（AIControl 去重 433 + 后台独有 34），可执行 397，危险 29；仅参考 32。
  - 行为：537 条（Companion 536 + 参考 1），危险 33。
  - 表情：610 条（Companion 604 + 后台独有 6）。
- 后台新增“配置 → 全量目录”页：来源标签（AIControl/设备原生/后台）、可执行/不可执行、通道、真实缺口、复制 ID；默认仅把 Companion/SDK 可下发的条目标为可执行，AIControl-only 条目不伪装可执行。
- 验证：`tools/verify-catalog-aicontrol.mjs` **18/18 PASS**；`tools/verify-catalog-ui.mjs` **8/8 PASS**，0 控制台错误，截图 `data/shots/catalog.png`。
- 真机抽测（此前）：
  - 首轮：行为 `0010_photograph` PASS、表情 `001blink` PASS；动作 `011` 502 `code -1`。
  - 多轮动作探测后 Companion 状态变为“PC 已断开”，行为/表情也返回 `-1/1005`，失败回传结构化。动作通道问题归因在 Companion/机器人 PC 状态，不是目录数据。
  - 非法表情：502 `code 1001`，失败回传正常。

## D. 多设备 / 四角色

- `verify:multidevice` **17/17 PASS**：
  - 后台登记第二台模拟设备；Web 控制台看到 2 台。
  - 老兵（owner）激活并绑定第二台，同时邀请绑定真机，可见 2 台并切换。
  - 员工（staff）按机构可见 2 台。
  - 访客（visitor）绑定后可读，但移动指令 403。
  - 管理员（web admin）为第二台发布场景/角色绑定。
  - 测试数据已清理，真机归属未改。

## E. OTA 发布管线

- API/源：
  - `POST /api/releases/register`（sourcePath 或 apkBase64，SHA-256）
  - `POST /api/releases/:id/publish {gray,channel}`
  - `POST /api/releases/:id/rollback {reason}`
  - 公网 manifest：`http://<host>:8801/robot/v1/update/manifest?sn=<SN>&channel=stable`
  - APK：`/robot/v1/update/apk/<file>`，响应头 `X-APK-SHA256`
- 实测 `verify:release` **9/9 PASS**：
  - 注册 Companion APK 0.9.18/code24：32,779,852 bytes，SHA `0752a20c...`，signer `e622bf...`（debug 证书）。
  - 100% 发布 → manifest 返回 code24 + SHA + 下载 URL；APK 下载头 `PK..`。
  - 0% 灰度 → manifest `versionCode=0, reason=gray_skip, bucket=45`。
  - 回滚 → `no release`，不再下发。
- 公网方案：frp 已将 `<PUBLIC_ENTRY>` 映射到 8801，manifest 可直接用该域名；本轮只验证内网 manifest/下载。
- Companion 侧已有 `Updater`（versionCode/SHA/签名校验、grayscale、InstallHelperService 无屏安装）与 `adb install -r` 兜底；**本轮未在真机安装/回滚**，避免打断 0.9.15 联调。
- 同证书陷阱：当前候选是 debug 证书，与已安装正式包证书不同，系统安装会拒绝；正式发布必须用同一 release keystore，紧急替换用 adb `install -r`。

## F. MCP / 智能体工具

- 端点：`POST /mcp`，JSON-RPC 2.0；`Authorization: Bearer wck`。
- 方法：`initialize`、`ping`、`tools/list`、`tools/call`。
- 已注册工具 7 个：`device.status`、`device.command`、`skill.run`、`kb.search`、`orchestration.run`、`catalog.list`、`release.status`。
- 权限：按 API Key scopes 过滤 tools/list；tools/call 再次校验。
- 审计：每次调用写入 `audit_logs`，含 key、工具、参数、耗时、结果。
- 自定义 HTTP 工具注册：`POST /api/mcp/tools`，仅允许 allowHosts。
- `verify:mcp` **12/12 PASS**：状态、知识检索、工作技能、编排试跑、设备表情、scope 过滤/拒绝、自定义 HTTP 工具、审计。
- Mock/OpenAI 主链沿用现有 agent/MCP 会话；WorkBuddy/Codex 端点等待用户提供后接入。

## 测试矩阵

| 项 | 结果 |
| --- | --- |
| Realtime sim PCM + tool + audio | PASS（多次） |
| Voice enroll/audition/publish/fallback | PASS 11/11 |
| Catalog sync/list/diff | PASS |
| Catalog AIControl reference import + API | PASS 18/18 |
| Catalog UI (CDP) | PASS 8/8，0 error，`data/shots/catalog.png` |
| Catalog action playback | FAIL（设备 code -1） |
| Catalog behavior/expression | 首轮 PASS；后续设备忙 FAIL |
| Catalog invalid failure | PASS code 1001 |
| Multi-device 4 roles | PASS 17/17 |
| Release manifest/gray/rollback | PASS 9/9 |
| OTA 真机安装/回滚 | NOT-RUN |
| MCP tools/permissions/audit | PASS 12/12 |
| Web build + CDP console | PASS，0 error |
| Companion 0.9.17 集成 | NOT-RUN（等待应用侧） |
| 第二台物理机器人 | NOT-RUN（使用模拟设备） |
