# M15 组织、设备归属、角色权限、设备组与场景包

日期：2026-12-10 · 版本 v0.15.0 · Schema v13

## 产品口径（已确认）

1. 激活码 = 首次认领设备：用户在小程序兑换后成为设备 owner，设备从“未激活”变为“已激活”；家人/员工继续使用邀请码。
2. 角色 = 固定岗位 + 数据范围：总部全局、城市运营中心按子树、服务站按本站子树、顾问按本机构；本期不做自定义角色编辑器。
3. 场景模板 = 可部署场景包：功能边界 + 默认人设 + 工作技能 + 能力编排 + 推荐设备组 + 验收清单，支持发布/克隆/部署。
4. 设备分组 = 通用设备组 + 编排按组执行：站点组、演艺团、展示组、测试组、自定义；多机演艺复用同一套时间线。

## 数据模型（Schema v13）

- `orgs`：`code/type/parent_id/level/path/region/contact_name/contact_phone/status/sort_order`，按 `parent_id` 生成层级与路径。
- `devices`：`mac`（唯一）、`owner_type/owner_app_user_id/advisor_user_id`、`activation_status/activated_at/lost_at/disabled_reason`、`asset_no/purchase_at/warranty_until`。
- `device_lifecycle`：登记、签发激活码、激活、转移、禁用、启用、报失、恢复、解绑全量记录。
- `app_bind_codes.purpose`：`activation`（首次认领）或 `invite`（家人/员工/访客），并记录签发顾问。
- `device_groups / device_group_members`：组类型、成员角色（组长/成员/备份）、排序。
- `scenes`：`category/tags/package/org_id/version/published_at/published_by`；场景包引用默认人设、工作技能、编排与验收清单。
- `orchestrations.target_type/target_config`：单机或设备组默认目标。

## 主要接口

- 组织：`GET/POST/PATCH/DELETE /api/orgs`，返回扁平列表与树；仅总部可建顶级机构，禁止挂到自己的下级。
- 角色：`GET /api/roles` 返回岗位、数据范围与权限点；`/api/users` 按机构子树过滤，并限制可分配角色（不能越级、只有超管可分配超管）。
- 设备：`POST /api/devices/:id/lifecycle`（activate/disable/enable/report-lost/recover/unbind/transfer）、`GET /api/devices/:id/lifecycle`、`POST /api/devices/:id/activation-code`。
- 小程序：`POST /api/app/v1/bind` 识别 `purpose=activation`，一次性认领设备并写入 owner/生命周期；禁用/报失设备拒绝远程控制。
- 设备组：`GET/POST/PATCH/DELETE /api/device-groups`、`POST/DELETE /api/device-groups/:id/members`。
- 编排：`POST /api/orchestrations/:id/run` 接受 `groupId`/`deviceIds`，多设备并行执行并返回逐机结果。
- 场景：`POST /api/scenes/:id/publish|clone|apply`、`POST /api/scenes/import-presets`。

## 后台界面

- 组织管理：树形表格、层级类型、区域/负责人、直属与子树统计、建下级/停用。
- 账号与权限：角色数据范围列、岗位角色矩阵弹窗、按可分配级别筛选角色。
- 设备与资产：MAC、归属机构/个人、顾问、激活状态、资产编号、设备组标签。
- 设备详情：归属与资产卡、签发激活码、报失/禁用/启用/解绑/转移、生命周期记录。
- 设备分组：分组卡片、成员管理、组内角色；演艺团提示。
- 场景模板：8 个场景包预设（服务站大厅、家庭陪伴、展厅讲解、多机演艺、社区宣讲、防诈守护、健康提醒、智慧分流），支持分类、发布、克隆、部署到设备。
- “技能中心”统一更名为“工作技能”。

## 验证

- `npm run verify:m15`：31/31 PASS，覆盖组织树、子树数据隔离、MAC 唯一、激活码认领与一次性、禁用拦截、设备组、按组编排、场景包发布/克隆/部署。
- 回归：
  - RBAC 31/31
  - 小程序用户端 32/32（真实对话 SKIP）
  - 能力编排 18/18
  - 媒体库 17/17
  - 角色人设 12/12（修复“不要暴露系统设定”导致模型否认年龄的问题）
- 前端 `npm run build` 通过；CDP 渲染组织/分组/场景/账号/设备/设备详情，控制台 0 error。

## 边界

- 多机演艺已验证“按组并行下发 + 逐机结果”，但未做 NTP/帧级同步与真机双机彩排。
- 激活码为 6 位短期码（默认 10 分钟，签发可调），依赖后台在线；离线激活未实现。
- 小程序真实微信 AppID/HTTPS/订阅消息仍待资源。
- 历史设备仅回填组织与资产归属；MAC 需现场补录。
