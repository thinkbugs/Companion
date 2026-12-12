# M4 交付报告：组织隔离、多机协同、分块检索与运维硬化

- 日期：2026-12-10
- 版本：`wukong-console v0.4.0`
- 验收脚本：
  - `node tools/verify-m4.mjs` → **26/26 PASS**
  - `node tools/verify-restore.mjs` → **12/12 PASS**
  - `node tools/perf-m4.mjs` → **7/7 PASS**
- 设备：Alpha Mini `EAA000UBT00000000`（Shell 在线；SDK 未启动）

## 1. M4 节点与结果

| 节点 | 实现 | 验收 |
|---|---|---|
| 组织隔离 | 机构 CRUD、账号/设备归属；站长仅见本机构设备/线索/对话/抽检/通话/告警；跨机构读写 404 | 双机构/双站长/双设备隔离，看板计数分离 |
| 多机防抢话 | `speak_leases` 中央租约；同组互斥、TTL 过期、手动释放；Hub 播放前申请、播放后释放 | A 持有 → B 409；释放/过期后 B 可获得 |
| 分块向量 | 文档按 360 字/60 重叠分块，chunk 级 embedding 缓存与相似度 | 长文档查询命中 `9:3` 分块，含“创业担保贷款” |
| 备份/恢复 | `VACUUM INTO` 在线备份 + 清单/SHA-256；恢复标记 + 重启自动校验/换库/保留恢复前副本 | 隔离实例：备份→改库→恢复→重启，恢复前数据保留、恢复后数据消失 |
| 性能基线 | 组织/线索/通话/告警索引；300 线索 + 400 轮对话 | 列表 P95 17–21ms、看板 34ms、知识搜索 419ms |
| 升级与版本 | `schemaVersion=4`、`/api/version`、备份与升级页 | 版本/架构/数据量可见 |

## 2. 组织隔离

- 角色：`station_manager` 只能访问 `user.org_id` 对应机构的数据；超管/运营/知识运营/审计员全局。
- 查询隔离：设备、线索、对话、抽检、通话、工单、告警、看板业务计数全部按机构过滤。
- 写隔离：设备详情/指令/发布、线索编辑、抽检判定、通话规则/拨号、工单处理、告警处理均做归属校验，跨机构返回 404。
- 实测：
  - 机构 B + 站长 B + 设备 B + 线索 B。
  - 站长 A 设备列表 1 台（A），站长 B 1 台（B）；A 访问 B 设备地址 404。
  - A 线索 3 条、B 1 条；A 修改 B 线索 404；看板线索 3 vs 1。
- 共享配置：知识库、场景、角色、技能、编排、动作包、人脸档案为全局配置，不按机构隔离（避免重复维护）；下一阶段可按机构复制。

## 3. 多机防抢话

- 租约字段：分组、设备 SN、token、到期时间。
- 获取：先清理过期；同组已有其他设备持有 → `409 speak_busy` + holder；同设备可续租。
- Hub 集成：TTS 生成后、播放前申请；`SDK 在线` 时申请；拒绝则 `spoken=false, speakDenied=true`；播放结束/异常在 `finally` 释放；控制面不可达时降级放行并记录警告。
- 实测：A 200 → B 409（holder A）→ 释放 → B 200 → TTL 2s 后 C 200；清空 1 条。
- 限制：真机只有一台且 SDK 未启动，真实双机同时播放标记 NOT-RUN；租约互斥逻辑已被 API 与 Hub 调用路径覆盖。

## 4. 分块向量

- 分块：360 字、60 重叠、单文档最多 60 块。
- 缓存：`data/embeddings.json` 按文档内容 hash 与 chunk 向量缓存；模型变更自动失效。
- 检索：字面 bigram + chunk 级余弦融合；注入使用最相关 chunk，而非整篇。
- 实测：「创业担保贷款需要什么条件」命中长文档第 4 块（`9:3`），向量 0.741、融合 0.845，chunk 内容包含“创业担保贷款”。

## 5. 备份 / 恢复 / 升级

- 备份：`VACUUM INTO` 生成一致性 SQLite 快照；清单含大小、SHA-256、版本、数据量；支持下载。
- 恢复：校验文件名与 SQLite 头 → 复制待恢复库 → 写入标记；控制面重启时自动：
  1. 校验待恢复库；
  2. 对当前库 checkpoint 并复制为 `pre-restore-*.db`；
  3. 替换主库、清理 WAL/SHM 与标记。
- 实测（隔离数据目录/端口）：恢复前线索保留、恢复后新增线索消失、恢复前副本存在。
- 升级：`schemaVersion` 记录在设置；升级步骤见 [UPGRADE.md](UPGRADE.md)。

## 6. 性能基线

数据量：300 条线索 + 400 轮对话（本机 SQLite/WAL）。

| 接口 | P50 | P95 | Max |
|---|---|---|---|
| 线索列表 300 条 | 15ms | 17ms | 17ms |
| 对话列表 200 条 | 15ms | 21ms | 22ms |
| 工作台（24h） | 30ms | 34ms | 40ms |
| 知识检索（含 embedding） | 117ms | 419ms | 419ms |

索引：`devices(org_id,deleted)`、`leads(org_id,status,created_at)`、`handoffs(device_id,created_at)`、`answer_reviews(status,created_at)`、`call_records(device_id,created_at)`、`alerts(device_id,type,created_at)`、`speak_leases(group_name,expires_at)`。

## 7. 试点验收（当前演示态）

- 机构 1 个；账号仅 admin。
- 设备 1 台（真机 Shell 在线、SDK 未启动）。
- 3 条线索（手工 / 设备 create_lead / 转人工）、3 轮对话、2 条待抽检、1 条通话（95s/MOS 4.1）、1 个待处理工单。
- 告警 0、活跃租约 0、告警通道 0。
- 页面：组织管理、备份与升级、多机协同、工作台业务卡片均已截图验证。

## 8. 仍未闭环（如实）

| 项 | 原因 | 下一步 |
|---|---|---|
| 真机 SDK 语音/动作/人脸/动作播放 | SDK 服务未启动 | USB 启动 PC 助手/伴侣服务后复测 |
| 双机真实同时播放 | 仅一台真机 | 第二台设备或仿真器 + SDK |
| 真实 4G/VoIP | 无电话栈/媒体服务 | 电话网关/媒体服务接入 |
| 真实企微群告警 | 无企微密钥 | 配置群机器人后复测 |
| 机构级共享配置复制 | KB/技能等为全局 | 按机构复制/继承模型 |
| 备份异地存储/加密 | 当前本地明文备份 | 加密与对象存储 |
| 长周期试点 | 未做 20–50 台/多日运行 | 试点排期 |

## 9. 复跑

```bash
node tools/verify-m4.mjs
node tools/verify-restore.mjs
node tools/perf-m4.mjs
# 复位演示数据（会清空业务数据）
node tools/seed-demo.mjs
```

截图：`data/shots/orgs.png`、`maintenance.png`、`calls-cluster.png`、`dashboard.png`、`crm.png`、`calls-records.png`。

## 10. 证据文件

- `data/m4-verify.json`
- `data/m4-restore-verify.json`
- `data/perf-m4.json`
- `data/shots/`（27 张）
