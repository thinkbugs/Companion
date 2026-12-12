# 云班长 · 小智本地服务端

给 AIControl（小智协议）设备使用的**本地完整后台**：一台 PC 上跑起 OTA、WebSocket、MQTT/UDP 音频、Qwen 语音识别/合成、大模型对话、MCP 设备工具，以及知识库、长期记忆和管理台。AIControl 把「自定义服务器」指过来即可完整对话，不依赖 tenclass / 云班长公网。

```
AIControl ──OTA(http)──▶ 本服务
          ──WS 或 MQTT──▶ 本服务 ──ASR──▶ DashScope qwen3-asr-flash
          ──UDP/WS 音频─▶ 本服务 ──LLM──▶ OpenAI 兼容接口（DeepSeek / Qwen / Ollama）
                          本服务 ──TTS──▶ DashScope qwen-audio-3.1-tts-plus
                          本服务 ──MCP──▶ 设备动作插件（self.AIControl 等）
                          本服务 ──检索──▶ 本地知识库 / 长期记忆
```

## 功能

- **OTA**：`GET/POST /xiaozhi/ota/`，下发 WebSocket 与 MQTT 两套连接参数、服务器时间、固件信息；可选 6 位激活码（激活后不再下发）。
- **WebSocket**：协议 v1（裸 Opus）/ v2（16 字节头）/ v3（4 字节头）自适应，hello、listen（auto/manual/realtime）、abort、goodbye 全支持；可选访问令牌。
- **MQTT + UDP**：内置轻量 MQTT Broker，UDP 音频 AES-128-CTR 加密、序号防重放、`udp_probe` HMAC-SHA256 探测包；可选签名校验。
- **语音链路**：两种引擎可切换。**实时语音**（当前启用）：Qwen `qwen-audio-3.1-realtime-flash` 直接听/说，`server_vad` 断句，支持插话打断、连续对话、情绪语气；**级联**：设备 Opus → PCM → 能量 VAD → Qwen ASR → LLM → 分段 TTS → 16k Opus。实时引擎失败会自动回退级联。
- **实时对话能力**：可被用户随时打断（`speech_started` / `abort`），回答带自然追问；政策类问题先调用云班长知识库 `search_platform_knowledge`，必要时再调用 `ask_platform_assistant`；设备动作直接调用 MCP 工具（跳舞/敬礼/音量/停止等），避免“说做不到”。
- **前台招呼**：前台模式下由实时语音主动、自然地打招呼；连接未就绪时先挂起，就绪后再用同一音色招呼。
- **TTS 双引擎**：DashScope `qwen-audio-3.1-tts-plus`，或 Windows 本地 `System.Speech`（Huihui 中文音色，离线可用，适合无 Key 联调）。
- **回声保护**：TTS 播放期间忽略设备自唤醒产生的 `listen start`，结束后保留 1.2s 静音保护；真实打断走设备 `abort`，避免“自己念唤醒词→再次唤醒”的循环。
- **MCP**：握手 `initialize / notifications/initialized / tools/list / tools/call`，支持工具变更通知；把设备 `self.AIControl` 等工具转成 OpenAI function tools 交给大模型。
- **知识库**：本地导入 txt/md，自动分块；中文 bigram + BM25 检索，命中片段注入提示词，对话轮次记录来源。
- **长期记忆**：模型可通过 `remember_memory` 工具记住用户事实，管理台可增删；每次对话按条数注入提示词。
- **设备级配置**：每台设备的启用开关、人格补充、专属音色、开场白；远程播报、MCP 工具调用、激活状态重置。
- **对话记录**：按设备持久化为 JSONL（含 ASR、首字、首帧、总耗时、知识来源），管理台查看、导出、清空；会话重启后自动载入最近历史。
- **TTS 缓存**：相同文本/音色命中缓存，跳过厂商合成；管理台显示命中率并可清空。
- **管理台**：总览指标、设备抽屉、知识库、对话记录、配置、实时日志；Key 掩码、配置热更新、固件上传。
- **运维**：管理口令、WS 令牌、MQTT 签名、日志环形缓冲、`healthz`、UDP 闲置通道回收、MQTT 心跳。

## 快速开始

1. 安装 Node.js 18+（推荐 20/22/24），进入本目录：
   ```bash
   npm install
   start.bat
   ```
2. 控制台会打印本机地址、管理口令，例如：
   ```
   OTA : http://192.168.0.23:8002/xiaozhi/ota/
   管理台: http://192.168.0.23:8002/admin/
   管理口令: 482913
   ```
3. AIControl 设置 → 自定义服务器：填 OTA 地址 `http://<PC-IP>:8002/xiaozhi/ota/`，
   传输选 **WebSocket** 或 **MQTT**（两者都已实现），保存后重启应用/唤醒设备。
4. 若设备连不上：确认机器人与 PC 在同一局域网、Windows 防火墙放行 TCP 8002、TCP 1883、UDP 8884；
   多网卡时在管理台「对设备广播的本机地址」手动填对 IP。管理员权限下可执行：
   ```bat
   netsh advfirewall firewall add rule name="Xiaozhi Local Server" dir=in action=allow protocol=TCP localport=8002,1883
   netsh advfirewall firewall add rule name="Xiaozhi Local Server UDP" dir=in action=allow protocol=UDP localport=8884
   ```
5. 如果 AIControl 的 MQTT 实现强制 TLS（mqtts）而不接受明文 1883，直接改用 WebSocket 传输即可。

> 首次启动自动生成 `data/config.json` 与 6 位管理口令。Key 可直接在管理台填写，也可用环境变量
> `DASHSCOPE_API_KEY`（ASR/TTS）、`LLM_API_KEY` / `DEEPSEEK_API_KEY`（LLM）。

### 真机联调（USB，机器人无局域网时）

```bash
adb -s <机器人序列号> reverse tcp:8002 tcp:8002
```

- AIControl →「手机扫码控制」页面或设置中把自定义服务器 OTA 填成 `http://127.0.0.1:8002/xiaozhi/ota/`，关闭 MQTT 协议。
- 管理台把「对设备广播的本机地址」设为 `127.0.0.1`（走 USB 反代）；恢复局域网时改回 PC 的 LAN IP。
- 先停掉占用麦克风/8081 的 Companion（`adb shell am force-stop com.ubt.companion`），否则 AIControl 拿不到麦克风、8081 也会被它的 WebConsole 占用。
- 机器人屏幕出现「开启：聆听」后，说唤醒词即可；服务端日志会打印 `WS 连接 / MCP 就绪 / 唤醒词 / ASR / TTS`。

## 云班长 Open API 网关模式（兼容 AIControl）

云班长后台本身不直接承载 AIControl 的 WebSocket（Coze/Next.js 环境不适合长连接）。本网关新增了一个**云端对话上游**，不改动云班长任何现有接口：

```
AIControl ──OTA/WS/MCP──▶ 本网关
                           ├─ ASR / TTS：本地千问（qwen3-asr-flash / qwen-audio-3.1-tts-plus）
                           ├─ 知识/角色/来源：云班长 Open API `/chat`（SSE）+ `/knowledge/search`
                           └─ 动作：本地 Qwen4-Max 解析意图 → MCP 调设备动作
```

- 管理台「配置 → 对话来源」选 **云班长 Open API**，填 `https://www.rongyaohui.com.cn/api/robot/open/v1`、`ryh_…` Key、角色模板（服务顾问/国防宣讲员/老兵陪伴员）。
- 知识/政策问题走云端，回答内容与云班长一致，并在对话记录里保留来源文章；动作命令走「动作快路径」：本地生成确认话术并调用设备 MCP，避免云端回答“我不会跳舞”这类矛盾。
- 云班长侧无需改代码；网关可以跑在本机，也可以部署到反代服务器，由 nginx 把 `/xiaozhi` 转发过来。
- 当前 Open API 不暴露访客/会员记忆与设备 skills，这部分仍由本地记忆或后续设备 API 补充；语音音色使用本地 TTS 配置。

## 配置说明

| 配置 | 默认值 | 说明 |
|---|---|---|
| LLM Base URL / 模型 | `https://maas.qianwenaiapi.com/compatible-mode/v1` · `qwen4-max` | 任意 OpenAI 兼容接口；Qwen4-Max 建议关闭深度思考降低首字延迟 |
| ASR | `…/multimodal-generation/generation` · `qwen3-asr-flash` | 与 TTS 共用一把 DashScope Key；约 0.4–0.7s |
| TTS | `wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference` · `qwen-audio-3.1-tts-plus` | 默认内置 4 个官方音色，可在管理台添加自定义/复刻音色 ID |
| TTS 引擎 | `dashscope` | 可切 `sapi`：使用 Windows 本地音色（默认 `Microsoft Huihui Desktop`），无需 Key |
| 音色 | `longanhuan_v3.1` | 龙安欢 / 龙安灵心 / 龙安风悦 / 许南川；音色列表可增删，支持复刻 ID |
| 对话来源 | `local` | 可切 `cloud`：云班长 Open API `/chat`，内容/知识/来源与云班长一致 |
| 云端角色 | `service_consultant` | 服务顾问 / 国防宣讲员 / 老兵陪伴员 |
| 动作规划 | 开 | 云端对话时由本地 Qwen4-Max 解析动作并调 MCP |
| 端口 | 8002 / 1883 / 8884 | HTTP+WS / MQTT / UDP；改动后重启进程 |
| 管理口令 | 随机 | 请求头 `x-admin-token` 或 `?token=`；公网部署请使用强口令 |
| WS 访问令牌 | 空 | 填写后设备必须带 `Authorization: Bearer <token>`（OTA 自动下发） |
| MQTT 签名校验 | 关 | 填写后 Broker 校验 OTA 下发的 HMAC 密码 |
| 激活码 | 关 | 开启后未激活设备 OTA 下发 6 位码；`/activate` 后停止下发，可在设备抽屉重置 |
| 知识库 | 开 · TopK 3 · 最低分 0.8 | 低于最低分的检索结果不注入 |
| 长期记忆 | 开 · 注入 20 条 | 关闭后不再注入，`remember_memory` 工具也隐藏 |
| TTS 缓存 | 开 | 进程内 LRU（默认 80 条 / 12MB），重启清空 |

ASR/TTS 使用 `pcm` 输出（24k 单声道），服务端重采样到 16k 后再编码 Opus 60ms 帧。

## 管理台

`http://<PC-IP>:8002/admin/`（可直接带 `?token=口令` 打开；支持 `#devices` 等锚点）
- **总览**：在线/总数/OTA 次数/24h 轮次/运行时长，ASR、首字、首帧、单轮耗时均值，知识库与缓存状态，最近对话。
- **设备**：在线状态、传输、当前状态、记忆数；抽屉内可改启用开关、人格、专属音色、开场白，管理记忆，查看/调用 MCP 工具，播报、改名、重置激活、导出/清空对话。
- **知识库**：粘贴或导入 txt/md，自动分块；资料列表；检索测试显示片段与分数。
- **对话**：按设备筛选、查看完整问答与知识来源、导出 NDJSON、清空。
- **配置**：模型与语音 Key（掩码）、端口、广播地址、传输开关、WS 令牌、MQTT 签名、激活码、知识/记忆/缓存参数、全局提示词、连通性测试、音色试听、固件上传。
- **日志**：SSE 实时推送，含 ASR 文本、TTS 耗时与缓存命中、工具调用、知识命中、错误。

## 测试

```bash
npm test
```

- `test/unit.test.mjs`：WS 三种分帧、MQTT 变长长度与 CONNECT 解析、VAD、知识检索、记忆、对话持久化、TTS 缓存。
- `test/integration.test.mjs`：独立临时数据与端口启动服务，跑 OTA → WS 语音轮次 → 记忆工具 → 知识检索/注入 → 设备禁用 → MQTT/UDP 轮次 → 对话导出。
- 当前结果 **10/10 通过**，详细矩阵见 [TEST_REPORT.md](TEST_REPORT.md)。

手工模拟设备：

```bash
node tools/ota-probe.js 127.0.0.1 c5:71:81:19:ac:42
node tools/sim-ws-device.js --version 1 --tail 900
node tools/sim-ws-device.js --version 3 --tail 900 --token <WS令牌>
node tools/sim-mqtt-device.js
# 实时语音（需要真实 Qwen Key；KEY 可直接用 TTS Key）
KEY=sk-... node tools/qwen-realtime-probe.js C:/temp/q16.wav longanhuan_v3.1
node tools/sim-greet-device.js --port 8012 --token <WS令牌> --out C:/temp/greet.wav
node tools/sim-continuous-device.js --port 8012 --token <WS令牌> --wav1 C:/temp/qjob16.wav --wav2 C:/temp/qfollow16.wav
```

无 Key 时使用 `start-mock.bat`（或 `XIAOZHI_MOCK_PROVIDERS=1 node server.js`）：ASR 返回固定文本、
LLM 返回固定回复、TTS 生成测试音。管理台会显示「模拟模式」横幅，**不要用于真实演示**。

## 已验证 / 未验证

已在本机验证（2026-12-09，真实千问模型 + 真机，详见 [TEST_REPORT.md](TEST_REPORT.md)）：
- **真实模型**：Qwen4-Max（关闭思考）对话、qwen-audio-3.1-tts-plus 四个官方音色、qwen3-asr-flash 识别；真机通过公网 IP 走 4G 连接，真机千问 TTS 已播报。
- **云班长网关**：Open API `/chat`（SSE）+ `/knowledge/search` 实测；政策问题返回 5 条来源，动作命令走本地快路径；云班长原接口未改动。
- **实时语音（Qwen Realtime）**：模拟设备实测语音结束后首帧约 0.9s；自我介绍 3 句 / 10.3s；政策问题先自然过渡再调用知识检索，只依据资料作答；设备动作调用 MCP（`self.AIControl`）成功；前台招呼 4.98s；服务端已切换到实时引擎。**真机真实用户已连续多轮对话**（“最近有什么活动”“你能够感受客户的情绪吗”“你觉得自己够专业吗”），首帧约 0.6–2.7s，会共情、克制承诺，并主动把话题交回用户。
- **Alpha Mini 真机**：AIControl 6.6.8 经 USB `adb reverse` 指向 `http://127.0.0.1:8002/xiaozhi/ota/`，成功 OTA、建立 WS v1 会话，MCP 工具 `self.system_controller` / `self.play_action` 就绪；实测读取电量、点头动作、唤醒→录音→对话→本地 SAPI 语音播报全链路。
- 回声保护：回复不再自触发唤醒循环；TTS 播放期间的 `listen start` 被忽略，回复完整播完。
- OTA（WS/MQTT 双配置、激活码、固件、WS 令牌）与设备入库。
- WS v1/v2/v3、20/60ms 帧长、VAD 端点；MQTT/UDP 探测 HMAC 与双向 AES 音频。
- MCP 工具发现/调用、模型主动调用设备动作、管理台远程调用。
- 长期记忆工具与管理、知识库导入/检索/注入/来源、对话持久化/历史载入/导出。
- 设备禁用拦截、多设备并发、TTS 缓存、管理口令、WS 令牌、MQTT 签名。
- 管理台各页渲染与主要 API；日志 SSE。

未验证（缺少条件）：
- 真机真人语音的 ASR 主观验收：自动外放的问题被识别成“嗯”，需要用户近场说话确认；模拟器与 WAV 测试均正确。
- 真机实时语音的主观听感（笑意、情绪、打断）需要用户近场说话确认；实时链路已在模拟设备和服务端真机会话上验证。
- AIControl 装到手机：受厂商保护壳/设备绑定限制，启动即被 SIGKILL 循环，无法在手机运行（机器人上正常）。
- 真实音色、音量、回声与打断体验——真机已能播报，主观听感需人工确认。

## 已知限制

- OTA / WebSocket / MQTT / UDP 均为**明文**，只适合局域网；公网部署需自行加 TLS 反向代理（wss/mqtts）与访问控制。
- 固件 OTA 只负责托管与下发文件，不做签名校验和回滚；请只上传可信固件。
- 同一设备同一时刻只保留一个活跃会话（新连接会替换旧连接）。
- 对话记录保存在 `data/conversations/<mac>.jsonl`，长期记忆在 `data/memory.json`，知识库在 `data/knowledge.json`；删除对应文件即可清空。
- 知识库是**关键词检索**（中文 bigram + BM25），不是向量语义检索；同义改写可能检索不到。
- TTS 缓存只在内存中，重启后清空。
- LLM 失败时播报兜底话术，**没有**自动切换备用模型。
- 实时语音使用 Qwen Realtime 云端音频模型，断网时会回退级联；实时引擎的上下文只保留配置的 `maxHistoryTurns` 轮，长期事实仍由设备历史/知识库补充。
- 级联语音链路仍是「整句识别 + 流式生成 + 分段合成」；实时引擎才支持连续对话与插话打断。

## 实时语音

- 管理台 → **配置 → 语音引擎** 选「实时语音（连续对话，推荐）」，保存后立即生效（设备重连后新会话使用）。
- 默认 `wss://maas.qianwenaiapi.com/api-ws/v1/realtime` + `qwen-audio-3.1-realtime-flash`，音色 `longanhuan_v3.1`，语速 1.06；Realtime API Key 留空时沿用 TTS Key。
- 断句默认 `server_vad`（响应快）；想更自然、少误打断可切 `smart_turn_v2`（更慢）。
- 实时模式下的用户文本来自模型 ASR；助手字幕来自 `response.audio_transcript`；政策事实通过工具 `search_platform_knowledge` 从云班长知识库取，不用本地知识库。
- 连接失败或断线会自动回退级联（ASR + 云对话 + TTS），管理台设备抽屉显示 `voiceEngine`。
- 前台自动招呼依赖 AIControl 的「前台模式 + 距离检测」：设备上报 `随机说和执行前台闲聊` 时，网关用实时语音主动招呼；若人不走近，先检查 AIControl 的唤醒距离阈值。

## 公网反代（当前环境）

- 当前把本机 8002 反代到 `<PUBLIC_HOST>:20002`；域名 `nexgate.yunti.uno` 被 DNSPod 拦截（302 webblock），请直接用 IP。
- OTA 填 `http://<PUBLIC_HOST>:20002/xiaozhi/ota/`，WS 由 OTA 下发；公网只暴露 HTTP/WS，MQTT/UDP 未暴露。
- 管理口令与 WS 访问令牌均为强随机值；公网为明文 HTTP，建议后续加 TLS。

## 安全

- 默认只适合局域网使用；不要直接暴露到公网。公网访问请在反向代理上加 HTTPS/WSS/TLS 并限制来源。
- 管理口令、厂商 Key 以明文保存在 `data/config.json`；请限制目录权限，Key 泄露后立即轮换。
- 生产环境建议开启 WS 访问令牌与 MQTT 签名校验；两者开启后 OTA 会自动下发设备所需凭据。
- MQTT Broker 默认接受任意客户端，开启签名后才校验；公网部署前必须开启并配合 TLS。

## 目录

```
server.js              入口：HTTP/WS/OTA/管理路由
src/ota.js             OTA 契约、激活状态与设备注册
src/ws-server.js       WebSocket 传输与 v1/v2/v3 分帧（可选令牌）
src/mqtt-broker.js     轻量 MQTT 3.1.1 Broker（直推设备，可选签名）
src/udp-audio.js       UDP AES-CTR 音频与 PING/PONG
src/session.js         会话状态机：聆听→识别→检索→对话→合成；记忆与指标
src/mcp.js             MCP 客户端（工具发现/刷新/调用）
src/knowledge.js       知识库分块、中文 bigram + BM25 检索、提示词拼装
src/memory.js          长期记忆存取
src/conversations.js   对话持久化、历史载入、导出与统计
src/tts-cache.js       TTS 音频 LRU 缓存
src/providers/         DashScope ASR/TTS、OpenAI 兼容 LLM、模拟实现
src/admin.js           管理 API 与 SSE 日志
public/index.html      管理台（总览/设备/知识库/对话/配置/日志）
tools/                 OTA/WS/MQTT 模拟设备
test/                  单元与集成测试
data/                  配置、设备、记忆、知识、对话、固件（不入库）
```

协议依据：xiaozhi-esp32 的 [WebSocket](https://github.com/78/xiaozhi-esp32/blob/main/main/protocols/websocket_protocol.cc) / [MQTT-UDP](https://github.com/78/xiaozhi-esp32/blob/main/docs/mqtt-udp_zh.md) / [UDP 探测](https://github.com/78/xiaozhi-esp32/blob/main/docs/mqtt-udp-probe_zh.md) 与 [OTA 契约](https://github.com/78/xiaozhi-esp32/blob/main/docs/ota.md)。
