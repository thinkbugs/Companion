# 测试记录 · 云班长小智本地服务端

日期：2026-12-09
环境：Windows 10.0.26300 / Node.js v24.20.0 / 模拟厂商（XIAOZHI_MOCK_PROVIDERS=1）；真机 Alpha Mini（SN EXAMPLE00000000000，USB adb）；真实 Qwen Key + 云班长 Open API Key。
自动化：`npm test` → **10/10 通过**（unit + integration，约 4.7s）
手工联调：临时数据目录 `XIAOZHI_DATA_DIR=…`、端口 18002/11883/18884，模拟设备 WS v1–v3 + MQTT/UDP；真机通过 `adb reverse tcp:8002` 接入。实时语音补充测试使用隔离数据目录 `C:/temp/xz-rt-data` + 端口 8012/18832/18833，避免改动正式配置。

## 结果矩阵

| # | 用例 | 方式 | 结果 | 证据 |
|---|---|---|---|---|
| 1 | OTA 下发 WebSocket + MQTT 配置、固件空 URL | curl / 集成测试 | PASS | 响应含 `websocket.url`、`mqtt.endpoint`、`firmware.url=""` |
| 2 | WS v1 裸 Opus 分帧 | 模拟设备 | PASS | 一轮 STT→TTS，71 帧 / 4.26s WAV |
| 3 | WS v2 16 字节头 | 模拟设备 | PASS | 同上 |
| 4 | WS v3 4 字节头 | 模拟设备 | PASS | 同上 |
| 5 | 20ms / 60ms 输入帧长自适应 | 模拟设备 | PASS | 两种帧长均完成一轮 |
| 6 | 服务端 VAD 自动端点 | 模拟设备（800–900ms 静音尾） | PASS | 日志 `语音结束 source=vad duration=1860ms` |
| 7 | MQTT Broker 握手 / SUBACK / PUBACK | 模拟设备（mqtt.js） | PASS | 收到 hello 并建立通道 |
| 8 | UDP `udp_probe` PING/PONG + HMAC | 模拟设备 | PASS | 日志 `PONG HMAC 校验通过` |
| 9 | UDP AES-128-CTR 双向音频 | 模拟设备 | PASS | 设备日志 `probe=ok`，TTS 4.26s WAV |
| 10 | MCP initialize / tools/list | 模拟设备 | PASS | `MCP 就绪，设备工具 1 个: self.AIControl` |
| 11 | MCP tools/call（LLM 发起） | 模拟模型 + 模拟设备 | PASS | `执行工具: self_AIControl` → 返回 → 继续 TTS |
| 12 | 管理台远程调用 MCP 工具 | `/admin/api/tool-call` | PASS | `{"ok":true,"result":"…executed","latencyMs":1}` |
| 13 | 长期记忆工具写入 | 模拟模型调用 `remember_memory` | PASS | `memory.json` 出现事实，后续提示词注入日志 |
| 14 | 长期记忆管理 CRUD | 管理 API / 抽屉 | PASS | 列表 1 条、删除后 0 条 |
| 15 | 知识库导入 / 分块 / 关键词检索 | 管理 API / 界面 | PASS | 命中《优抚金申领指南》score 2.11 |
| 16 | 知识注入对话 + 来源记录 | 模拟对话 | PASS | 日志 `知识库命中 1 条`，轮次写入 `knowledge` 字段 |
| 17 | 设备级人格 / 音色 / 启用开关 | 管理 API / 抽屉 | PASS | 设置持久化；禁用后新连接收到 `goodbye(device_disabled)` |
| 18 | 对话持久化 / 历史加载 | 重启服务 + 模拟设备 | PASS | 日志 `载入历史 6 条`，JSONL 轮次含 ASR/首字/首帧/总耗时 |
| 19 | 对话导出 / 清空 | 管理 API | PASS | 导出 NDJSON 200，清空后列表为空 |
| 20 | TTS 缓存 | 同一进程连续两轮相同回复 | PASS | 第二轮日志 `TTS [缓存] 0ms` |
| 21 | 管理口令鉴权 | 未带头 / 错误口令 | PASS | HTTP 401；正确口令 200 |
| 22 | WS 访问令牌 | 开启 `ota.wsToken` | PASS | 无 token 握手 401；带 Bearer token 成功 |
| 23 | MQTT 签名校验 | 开启 `mqtt.requireSignature` | PASS | OTA 下发的签名密码通过；错误密码返回 CONNACK 0x05 |
| 24 | 激活码流程 | 开启 `ota.activation` | PASS | 首次 OTA 下发 6 位码；`/activate` 后 OTA 不再下发 |
| 25 | 多设备并发 | 两个不同 MAC 同时 WS | PASS | 两个会话/两份对话文件均生成 |
| 26 | 固件上传与下发 | 管理台 | PASS | OTA 返回 `firmware.version/url`，文件可下载 |
| 27 | 指标统计 | 管理台总览 | PASS | 近 24h ASR/首字/首帧/总耗时均值正常 |
| 28 | 管理台各页渲染 | headless Chrome 截图 | PASS | 总览 / 设备抽屉 / 知识库 / 对话 / 配置 |
| 29 | 实时日志 SSE | curl `text/event-stream` | PASS | 首屏回放 + 心跳；浏览器 UI 在真实浏览器待人工浏览 |
| 30 | 真实 Qwen3-ASR / qwen TTS | 需要 DashScope Key | NOT-RUN | 本机无 Key；管理台「连通性测试」可一键验收 |
| 31 | 真实 DeepSeek / Qwen LLM | 需要 LLM Key | NOT-RUN | 同上 |
| 32 | 真机 AIControl 端到端 | 需要机器人在同一局域网 | NOT-RUN | 按要求暂不连真机 |
| 33 | 真机音色 / 音量 / 回声主观验收 | 人工听 | NOT-RUN | 无真机 |
| 34 | LLM 失败自动切换备用模型 | — | 未实现 | 当前失败时播报兜底话术；备用模型未做 |
| 35 | MQTT over TLS（mqtts） | — | NOT-RUN | 服务端只提供明文，文档注明用 WS 替代 |
| 36 | 长时稳定性（24h+） | — | NOT-RUN | 未做长时间压测 |
| 37 | 真机 OTA（AIControl 6.6.8） | Alpha Mini + USB adb reverse | PASS | 服务端日志 `OTA c5:71:81:19:ac:42 app=1.3.0 board=ESP32S3 ws=true mqtt=false` |
| 38 | 真机 WS v1 会话 | 真机直连 `ws://127.0.0.1:8002/xiaozhi/v1/` | PASS | `WS 连接 … version=1`、`会话建立 transport=ws` |
| 39 | 真机 MCP 工具发现 | initialize/tools/list | PASS | 工具 `self.system_controller`、`self.play_action` |
| 40 | 真机 MCP 读取状态 / 动作 | 管理台工具调用 | PASS | `get_device_status` 返回电量 45%/音量 67；`play_action 011` 返回 `action_in_progress` |
| 41 | 真机管理台播报 | 服务端 SAPI TTS → Opus | PASS | 机器人屏幕出现字幕并播报；日志 `TTS 1018ms 363900B` |
| 42 | 真机完整语音回合（模拟 ASR/LLM + 本地 SAPI） | 唤醒 → 录音 → 回复 | PASS | 日志 `唤醒词`→`开始聆听`→`语音结束`→`ASR`→`self.play_action`→`TTS`，对话落盘 3 轮 |
| 43 | 回声/自唤醒保护 | 回复含唤醒词场景 | PASS | 播放期间 `listen start` 被忽略，回复完整播完；未再循环 |
| 44 | 本地 SAPI TTS | Windows Huihui zh-CN | PASS | `/api/test-tts` 返回 224KB WAV，平均 ~1s/句 |
| 45 | AIControl 安装到 HONOR 手机 | adb install + 启动 | FAIL | 保护壳 `ProxyApplication` 反复 SIGKILL（reason=2 status=9），手机无法运行；机器人正常 |
| 46 | 真机真实 DashScope ASR / DeepSeek LLM | 需要 Key | NOT-RUN | 本轮用模拟 ASR/LLM；填入 Key 后同一链路即生效 |
| 47 | 真机主观听感/回声质量 | 人工听 | PARTIAL | 机器人已播报并显示字幕；音色/音量主观确认待用户 |
| 48 | Qwen4-Max 对话（关闭思考） | 新 Key 实测 | PASS | 200，1.4s，无 reasoning_content |
| 49 | qwen-audio-3.1-tts-plus 四音色 | 新 Key 实测 | PASS | 4/4 音色均返回 24k PCM，约 800ms/句 |
| 50 | qwen3-asr-flash 识别 | 新 Key + 16k WAV | PASS | “请介绍一下你自己。”，418–653ms |
| 51 | 公网 IP OTA/WS | `<PUBLIC_HOST>:20002` | PASS | HTTP/WS 均通；域名被 DNSPod 拦截，IP 正常 |
| 52 | 公网 WS 令牌 | OTA 下发 token | PASS | 无 token 401；带 token 成功 |
| 53 | 真机 4G 公网连接 | 移除 adb reverse 后重启 AIControl | PASS | OTA + WS 会话建立，MCP 2 工具 |
| 54 | 真机千问 TTS 播报 | 管理台 say | PASS | 真机字幕 + 播报；TTS 1.7s/294KB |
| 55 | 真机真人语音 ASR | 近场说话 | NOT-RUN | 自动外放被识别为“嗯”；需用户近场说一句确认 |
| 56 | Qwen4-Max 输出格式治理 | Markdown/长度限制 | PASS | 清洗 Markdown/emoji，最多 4 句/260 字，回复 3 句 |
| 57 | qwen-audio-3.1-realtime-flash 全双工 | 真实 Key + 模拟设备 | PASS | 连接/session.updated/24k 音频/ASR/回复/24k→16k Opus 全部正常 |
| 58 | 云班长 Open API 健康/身份/角色 | `ryh_…` Key | PASS | `/health`、`/me`（chat/knowledge/profiles）、3 个角色模板 |
| 59 | 云班长知识检索 | `/knowledge/search?q=优抚金` | PASS | 43 篇，返回来源摘要 |
| 60 | 云班长 `/chat` JSON（UTF-8） | service_consultant | PASS | 政策回答 + 5 条来源，约 2.6s |
| 61 | 云班长 `/chat` SSE | stream=true | PASS | meta/sources/delta/done 事件格式确认 |
| 62 | 网关云端对话（模拟设备） | 公网 WS + 真实 ASR/TTS | PASS | ASR 468ms，5 条来源，回答按 6 句/420 字截断，来源入库 |
| 63 | 网关动作快路径 | “跳个舞吧” | PASS | 本地确认“好嘞，我这就给你来一段！”+ MCP 动作，无云端矛盾回答 |
| 64 | 真机云端政策问答 | 真人语音 | NOT-RUN | 网关已就绪，待用户在机器人上问一句政策问题 |
| 65 | 云班长原接口影响 | 只读/chat 调用 | PASS | 未修改云班长代码或接口 |
| 66 | 实时语音自我介绍 | 模拟设备 + 真实 Realtime | PASS | 3 句 / 10.32s；首帧 2.85s；带追问“您今天想了解哪方面” | 
| 67 | 实时语音 + 云班长知识工具 | “退役军人就业服务怎么申请” | PASS | 先说“我帮您看一下”，调用 `search_platform_knowledge`，依据资料回答并追问 | 
| 68 | 实时语音 + 设备动作工具 | “跳个舞吧” | PASS | 调用 `self.AIControl {action_type:7}`，说“好嘞，给您跳一段”“怎么样，这舞步还行吧” | 
| 69 | 实时语音前台招呼 | `listen detect 随机说和执行前台闲聊` | PASS | “您好呀，需要了解政策咨询、就业服务还是站内活动？” 4.98s | 
| 70 | 实时断句与延迟 | server_vad 500ms | PASS | 3.4s 问句结束后约 0.9s 出首帧；回答 12.06s | 
| 71 | 真机实时会话 | Alpha Mini 4G 重连 | PASS | 服务端日志 `实时语音已连接`、`实时语音引擎就绪`、补发缓冲 1.38s；同一会话持续多轮 |
| 72 | 真机实时多轮对话 | 真实用户近场 | PASS | 11:19–11:21 连续 8 轮，首帧 0.6–2.7s；回答含“哈哈”、共情与追问，无重连 |
| 73 | 真机实时知识检索 | “最近有什么活动” | PASS | 先“我帮您看一下”，调用 `search_platform_knowledge`，无资料时明确说没查到并建议联系服务站 |
| 74 | 真机实时情绪/能力提问 | “能感受客户情绪吗”“够专业吗” | PASS | 共情回答“听您语气…挺放松”；能力回答克制“具体政策还得看官方文件” |
| 75 | 真机打断/笑意主观验收 | 真人近场 | PARTIAL | 多轮对话与情绪语感已实测；主动打断与“笑意”强弱仍需用户主观确认 |

## 复现命令

```bash
npm install
npm test
# 手工联调（模拟模式）
XIAOZHI_MOCK_PROVIDERS=1 node server.js
node tools/sim-ws-device.js --version 1 --tail 900
node tools/sim-ws-device.js --version 3 --tail 900
node tools/sim-mqtt-device.js
node tools/ota-probe.js 127.0.0.1 c5:71:81:19:ac:42
```

## 说明

- 集成测试使用独立临时数据目录与端口（19002/19883/19884），不会污染正式数据；结束后自动删除。
- 模拟 TTS 为 640Hz 测试音，不代表真实音色；模拟 LLM 为固定文本。
- 所有 PASS 项的证据来自本机日志、落盘文件或自动化断言；NOT-RUN 项没有用推测代替验证。
