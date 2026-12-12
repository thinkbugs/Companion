# M6 验收报告：8002 完全并入，统一后端接管

日期：2026-12-10 · 版本：v0.6.0

## 1. 结论

原 `xiaozhi-server`（8002）已停止运行，其运行时整体迁入统一后端 `wukong-console` 的同一个 Node 进程：

- 管理台、OTA、WebSocket v1、实时语音、ASR/TTS、MCP、知识、记忆、TTS 缓存、固件、日志全部由 `:8801` 提供。
- 公网入口改为 `<PUBLIC_ENTRY> → 127.0.0.1:8801`；AIControl OTA 已切到该地址。
- 8002 端口不再监听，不再需要单独启动、单独后台或单独 frp 隧道。
- 真机已在新入口完成 OTA、WS 重连、MCP 就绪、实时语音自动招呼与连续真实对话。

## 2. 迁移内容

| 能力 | 原 8002 | 现统一后端 | 状态 |
|---|---|---|---|
| OTA / 激活 / 固件 | `:8002/xiaozhi/ota/` | `:8801/xiaozhi/ota/` | 已迁 |
| WebSocket v1 / MQTT / UDP | `ws-server` / broker / UDP | 同一进程挂载，MQTT/UDP 由配置开关 | 已迁（当前 WS 生效） |
| 实时语音 | Qwen Realtime `qwen-audio-3.1-realtime-flash` | 同模型 | 已实测 |
| ASR / TTS | qwen3-asr-flash / qwen-audio-3.1-tts-plus | 同模型 | 已迁 |
| MCP 工具 | `self.system_controller` / `self.play_action` | 同工具 | 已实测 |
| 知识 / 记忆 / 对话 | knowledge/memory/conversations | 同一数据目录，后台可管理 | 已迁 |
| 设备设置 / 激活 / 删除 | admin API | 设备详情页 | 已迁 |
| 配置 / 测试 / TTS 缓存 / 日志 | 8002 管理页 | 系统设置内嵌 | 已迁 |
| 独立管理页 | `/admin/` | 已关闭（404） | 已移除 |

## 3. 自动化验收

`npm run verify:aicontrol`：**19/19 PASS**

新增覆盖：8801 OTA 返回 `ws://…:20003/xiaozhi/v1/`、旧 8002 端口无监听、`/admin/` 旧管理页 404；原有设备在线、MCP 工具、设置往返、记忆增删、知识检索与 25/25 关联继续通过。

## 4. 真机证据

- OTA（公网）：`POST http://<PUBLIC_ENTRY>/xiaozhi/ota/` 返回
  `ws://<PUBLIC_ENTRY>/xiaozhi/v1/`，token 正常。
- 设备重启后日志：
  - `WS 连接 c5:71:81:19:ac:42 version=1 ... ip=127.0.0.1`
  - `会话建立 transport=ws`
  - `MCP 就绪，设备工具 2 个`
  - `实时语音已连接 voice=longanhuan_v3.1`
  - `实时语音会话已创建 model=qwen-audio-3.1-realtime-flash`
- 真实对话（摘录）：
  - 自动招呼：“哎，战友来了，快坐快坐，今天气色不错啊！”
  - 用户连续说话后：“哈哈，那必须的，咱当兵的人说话就是干脆！”
- 停掉 8002 后设备仍在线；后台 MCP 调用返回电量 76%、充电中、音量 67。
- `:8002` 已无 LISTENING。

## 5. 数据

- 运行时数据迁移到 `wukong-console/data/runtime/`：`config.json`、`knowledge.json`（25 篇）、`devices.json`、`memory.json`、`conversations/`、`firmware/`。
- 控制面 SQLite 继续保存设备、知识、对话与记忆；同步周期 20 秒。
- 实时对话同步时保留 `qwen-audio-3.1-realtime-flash` 模型、知识来源与首帧时延，历史轮次自动回填。
- 知识 `xa_doc_id` 与运行时文档 ID 保持一致，发布/归档/删除仍双向生效。
- 运行时管理 API 口令已从旧的 8 位数字轮换为随机 `wc-xz-…`，控制面与运行时配置保持一致。

## 6. 回滚

旧目录 `xiaozhi-server/` 暂未删除，作为只读回滚源；不再启动、不再被新后台读取。确认稳定后可整体归档或删除。

## 7. 边界

- 公网 `20002` 的旧 frp 映射仍留在 Nexgate 配置中，但本地 8002 已无进程，属于死映射；可在确认后删除该条代理。
- MQTT/UDP 当前配置为关闭；如需启用，改运行时配置后重启统一后端。
- 原 8002 独立管理页 `/admin/` 已返回 404，所有管理统一走 8801。
