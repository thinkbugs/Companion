# M16.2 节目编辑器验收报告

日期：2026-12-11 · 控制面 v0.16.0 · 对应 M16 产品蓝图「节目编辑器」缺口

## 1. 目标

把节目库从「只读流程 + 固定模板」升级为可运营的自定义节目编辑器：

- 新建 / 编辑自定义节目，系统节目只能复制后编辑，避免误改旗舰节目。
- 步骤支持播报、字幕、动作、行为、表情、音频六类；时间轴可视化。
- 保存前校验目录 ID、文本、时长、电量门槛；未知 ID 拒绝保存，已知不可执行 ID 给出警告。
- 每次保存生成版本；可回滚为草稿；删除仅限无排期的自定义节目。
- 所有写操作进入审计。

## 2. 数据与 API

- 表：`performance_program_versions`（program_id / version / snapshot / status / note / created_by / created_at）。
- `performance_programs` 新增 `source`（seed/custom）与 `version`。
- API：
  - `POST /api/performances/programs` 新建自定义节目（默认草稿）。
  - `PUT /api/performances/programs/:id` 保存并递增版本。
  - `GET /api/performances/programs/:id` 节目 + 版本。
  - `GET /api/performances/programs/:id/versions`
  - `POST /api/performances/programs/:id/validate` 保存前校验（不写库）。
  - `POST /api/performances/programs/:id/duplicate` 复制为自定义草稿。
  - `POST /api/performances/programs/:id/rollback` 回滚为草稿并生成新版本。
  - `DELETE /api/performances/programs/:id` 删除自定义节目（有排期返回 409）。
- 权限：`orchestrations:write`；读取 `orchestrations:read`；审计动作 `performance.program.create/update/duplicate/rollback/delete`。

## 3. 校验规则

- 名称、受众、分类必填；受众仅 `b/c`。
- 步骤 1–60 个；`at` 0–30 分钟；同刻按顺序执行并提示。
- 文本：播报 ≤300 字、字幕 ≤40 字；动作/行为/表情 ID 必须在合并目录中存在，未知 ID 拒绝。
- 已知但 `executable=false`（如 AIControl-only、未发布的 UBX）给出警告，不阻止保存；开演失败会在演出记录中如实体现。
- 音频必须选择媒体库资源；音量 0–1。
- 时长小于步骤所需时自动延长并警告；保存后返回最终时长。

## 4. 后台 UI

`节目库 → 新建节目` / 行内 `更多 → 编辑节目 / 复制 / 版本历史 / 上下架 / 删除`：

- 980px 编辑抽屉：基础信息、封面、受众、时长、电量门槛、需要空间、状态。
- 可视化时间轴 + 步骤表；六类步骤动态表单；动作远程搜索合并 Companion 可执行目录与已发布 UBX 动作包。
- 本地预览（不驱动机器人）、校验、保存草稿、保存并发布。
- 发布前先校验；存在警告必须二次确认；新节目先落草稿，避免把警告内容直接上架。
- 版本历史抽屉；回滚生成新版本并置为草稿。
- 系统节目不可直接修改/删除；复制后变为自定义。

## 5. 验证

- API：`node tools/verify-performance-editor.mjs` **21/21 PASS**。
  - 新建、未知 ID 拒绝、UBX 警告、未知变量警告、family/policy/weather 步骤校验、更新递增版本、版本历史、回滚、发布、种子保护、复制、审计、清理。
- UI：`node tools/verify-performance-editor-ui.mjs` **17/17 PASS**，0 控制台错误。
  - 列表 → 更多 → 编辑 → 抽屉/时间轴/步骤/变量提示/家人留言/政策/天气步骤渲染 → 修改名称 → 保存草稿 → v2 → API 持久化。
- 截图：`data/shots/program-editor.png`。
- 未执行：真机试播/排期（按用户要求暂不做设备测试）；拖拽排序（当前以时间输入 + 时间轴定位）；多机同演沿用既有底座。
