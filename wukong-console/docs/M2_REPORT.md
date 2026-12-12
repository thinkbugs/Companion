# M2 交付报告：AI 能力中枢与可编排执行

- 日期：2026-12-10
- 版本：`wukong-console v0.2.0`
- 验收脚本：`node tools/verify-m2.mjs`
- 最近结果：**22/22 PASS**
- 设备：Alpha Mini `EAA000UBT00000000`（Shell 在线；SDK 服务未启动）

## 1. M2 链路总览

```
[控制面 8801]
 技能/编排/动作/人脸/供应商配置
        │ 发布快照（技能、编排、动作清单、人脸档案、知识）
        ▼
[数据面 8802]
 ① 供应商路由：LLM 主→备；TTS 主→备；Embedding
 ② 混合检索：bigram 字面 + text-embedding-v4 向量 → 融合
 ③ 编排命中：关键词 → 技能步骤 → 模板回复（确定性）
 ④ 技能工具：模型 function calling → 执行技能 → 回填结果 → 再生成
 ⑤ 动作清单：SHA-256 → 发布 → 设备清单 → custom-action
 ⑥ 人脸映射：识别返回 name/id → 当事人 → 授权记忆
        │
        ▼
 语音合成（主/备）→ WAV → 同源媒体 → 机器人播放（SDK 在线时）
```

## 2. 节点逐层验收

### 2.1 供应商主备路由

- 配置：`providers.llm.backups[]`、`providers.tts.backups[]`、`providers.embedding`。
- 行为：主供应商请求失败且未产生有效增量时，自动切换备用；记录 `provider` 与 `failover`。
- 连通性：控制面可逐个测试主/备（`/api/settings/test`，`index` 区分）。
- 实测：
  - 主 LLM 指向 `127.0.0.1:9` 故障地址 → 回复由 `qwen-backup` 完成，`failover=1`；备用测试 1654ms 通过。
  - 主 TTS 指向故障地址 → `qwen-tts-backup` 合成成功，返回可播放 WAV；`failover=1`。
  - Embedding `text-embedding-v4` 1024 维，探测 92–144ms。

### 2.2 混合检索（真实向量）

- 模型：`text-embedding-v4`（OpenAI 兼容 `/embeddings`），文档级向量缓存到 `data/embeddings.json`。
- 融合：`score = 0.6 × 向量余弦 + 0.4 × 字面归一化`；向量低于 `0.35` 不入选；标题命中在字面分中加权。
- 降级：Embedding 不可用时自动退回纯字面检索，不阻塞回答。
- 实测：
  - 查询「退役老兵证件怎么申请」→ 模式 `hybrid`，向量 `0.732`、字面 `1`、融合 `0.839`。
  - 设备试跑同样走 `hybrid`，来源含 mode/vector/lexical 字段。
  - 管理台「检索测试」展示模式与三项分数。

### 2.3 技能中心（内置 / HTTP / 动作）

- 数据：`skills`（code、type、描述、参数 Schema、配置、模型可见、启用）。
- 内置：
  - `service_hours`：返回服务时间与地址。
  - `handoff_staff`：生成工单号并写入转人工工单。
- HTTP：URL/方法/请求体模板；**主机白名单**（默认 `127.0.0.1,localhost`），不在白名单直接拒绝，避免任意出站。
- 动作：绑定内置或自定义动作名，SDK 离线时返回明确错误给模型。
- 工具暴露：仅 `expose=1` 的技能进入模型 tools；参数 Schema 直接作为 function parameters。
- 实测：
  - 内置技能测试返回 9:00–17:00 与地址。
  - HTTP 回声技能真实请求数据面 `/test/echo`，返回 `input.msg=hello-m2`。
  - 模型在「服务站什么时候开门？」中自主调用 `service_hours`，回复包含 9:00–17:00，轮次记录工具成功与耗时。

### 2.4 编排（确定性流程）

- 数据：`workflows`（触发关键词、步骤、启用）。
- 步骤：`skill`（参数 JSON）→ `reply`（模板）；模板支持 `{{input}}`、`{{steps.N.field}}`。
- 顺序：编排命中优先于话术与模型，适合合规固定流程。
- 内置编排：
  - 「转人工」→ `handoff_staff` → 回复工单号。
  - 「上班 + 几点」→ `service_hours` → 回复服务时间。
- 实测：输入「我要转人工」→ 工单 `H-MXH6EM7C`，回复带工单号；工单列表可标记处理。

### 2.5 动作包

- 上传：原始 `.ubx`（≤4MB），服务器计算 SHA-256，元数据（显示名/标签）URL 编码后传输。
- 发布：草稿 → 已发布 → 进入数据面动作清单 `/actions`。
- 试播：调用 `custom-action`；SDK 离线返回 `409 sdk_offline`，不伪装成功。
- 实测：
  - 上传 2467B `cer_wave.ubx` → SHA `d4190eae…`；发布后清单包含。
  - 动作试播 409；管理台展示哈希、标签、状态。
- 限制：把 `.ubx` 推送到机器人 `/sdcard/customize/actions` 仍需 ADB/SDK 端侧通道，M2 只做资产与清单。

### 2.6 人脸身份映射

- 数据：`face_profiles`（当事人标识、显示名、机器人人脸 name/id、授权、状态）。
- 数据面：`face-recognise` 调用 SDK 人脸识别任务，返回 `id/name`，按档案映射当事人；映射成功后可注入该当事人的授权记忆。
- 实测：档案新增/删除通过；识别调用在 SDK 离线时返回 409；**未做真人识别验收**。
- 限制：SDK 未提供人脸注册写入接口；注册需端侧方案。

### 2.7 唤醒 / 打断

- 本次未实现：需要端侧持续音频流（麦克风采集、AEC、VAD、打断控制），当前 SDK 服务与音频链路未启动，无法真实验收。
- 现有能力：`listen` 为按键/指令式录音识别；`stop` 可停止 TTS/音频/动作。M3 再评估唤醒与打断。

## 3. 安全与合规

- 写操作：会话 + CSRF + RBAC + 审计。
- HTTP 技能：主机白名单；协议仅 http/https；超时；响应截断。
- 工具调用：只暴露启用且允许模型调用的技能；工具结果写入轮次审计。
- 密钥：控制面只写不读；数据面配置落盘在忽略目录；接口返回掩码。
- 记忆：仅显式当事人注入；人脸映射必须授权。

## 4. 验收矩阵（`verify-m2.mjs`）

| 节点 | 用例 | 结果 |
|---|---|---|
| 基座 | 管理台登录 | PASS |
| Embedding | 模型可用、1024 维 | PASS |
| 快照 | 技能已同步数据面 | PASS |
| 检索 | 语义查询 hybrid + 向量分 | PASS |
| 技能 | 内置技能测试 | PASS |
| 技能 | HTTP 技能真实调用 | PASS |
| 工具 | 模型自主调用 service_hours | PASS |
| 编排 | 转人工流程 + 工单 | PASS |
| 工单 | 工单落库 | PASS |
| 路由 | 备用 LLM 测试 | PASS |
| 路由 | LLM 主备切换 | PASS |
| 路由 | TTS 主备切换 + 音频 | PASS |
| 路由 | Embedding 连通性 | PASS |
| 恢复 | 主供应商恢复 | PASS |
| 动作 | 上传 + SHA-256 | PASS |
| 动作 | 清单同步 | PASS |
| 动作 | 离线试播 409 | PASS |
| 人脸 | 档案新增 | PASS |
| 人脸 | 识别离线 409 | PASS |
| 人脸 | 档案删除 | PASS |
| 清理 | 测试资产清理 | PASS |
| 审计 | M2 动作全覆盖 | PASS |

## 5. UI 证据

- 混合检索：`data/shots/kb-search-hybrid.png`（模式 hybrid、字面 1、向量 0.732、融合 0.839）
- 技能中心：`data/shots/skills.png`
- 编排列表：`data/shots/skills-workflows.png`
- 编排真实测试：`data/shots/workflow-test.png`（工单号）
- 动作包：`data/shots/actions.png`（SHA、已发布）
- 设置（主备/Embedding/权重/白名单）：`data/shots/settings.png`
- 人脸身份：`data/shots/faces.png`
- 设备试跑（工具调用）：`data/shots/device-turn-tab.png`（`工具 service_hours · 成功`）

## 6. 复跑

```bash
# 控制面与数据面已启动
node tools/verify-m2.mjs
node tools/verify-rbac.mjs      # M1 回归
node tools/cdp-verify.mjs       # UI 截图与交互
```

注意：
- 验收会临时改写供应商主备配置，脚本在 finally 中恢复；若中断，请检查「系统设置」中的主地址与备用列表。
- 动作包、人脸、HTTP 技能测试资产会自动清理；转人工工单与对话按审计设计保留。
- SDK 离线时，动作播放、真人识别、唤醒/打断均为 NOT-RUN，不以模拟结果替代。
