# M18 内容市场（第一期）验收报告

日期：2026-12-11 · 控制面 v0.16.0 · 对应 M18「内容市场与商业化」第一期

## 1. 范围（本期）

- **授权/免费内容包**：节目 + 音频绑定；授权名称/说明/凭证/到期日必填；支付未接入，价格固定 0（付费/订阅留到下一期，不伪造订单）。
- **审核上架**：草稿 → 提交审核 → 运营 `content:review` 通过上架 / 驳回；已上架可下架；内容包版本随编辑递增。
- **机构领取**：内容包可全平台或指定机构；机构领取后获得授权；机构可撤销/重新领取；领取记录含版本与授权到期。
- **节目门禁**：进入已上架内容包的节目变为授权内容；未领取机构在 App 节目列表看不到，直接试播/预览/下载返回 403；领取后可见、可预览、可下载。内容包下架后重新隐藏。
- **后台页**：配置 → 内容市场；内容包 / 待审核 / 机构授权三 Tab；新建/编辑抽屉（节目、音频、授权、范围）；审核/上架/下架/为机构领取/撤销；截图 `content-market.png`、`content-market-editor.png`。
- **小程序端**：App API 已就绪，门店/机构用户可在小程序内容市场页领取；页面由“Companion小程序端开发”会话继续实现。

## 2. 数据与 API

- 表：`content_packages`、`content_package_items`、`content_entitlements`。
- 后台 API（`content:read/write/review`）：
  - `GET /api/content-packages?status=&q=&orgId=`
  - `GET/POST/PUT /api/content-packages[/:id]`
  - `POST /api/content-packages/:id/submit|review|offline|claim`
  - `GET /api/content-entitlements?orgId=&packageId=`
  - `POST /api/content-entitlements/:id/revoke`
- App API：
  - `GET /api/app/v1/market/packages?deviceId=`（按设备机构返回已上架包 + claimed）
  - `GET /api/app/v1/market/packages/:id`
  - `POST /api/app/v1/market/packages/:id/claim {deviceId}`（仅 owner/staff）
  - `GET /api/app/v1/market/claimed?deviceId=`
- 节目门禁：`content_market.canUseProgram(code, orgId)` 用于 App 列表、预览、试播、下载；后台节目库不受影响。
- 审计：`content.package.create/update/submit/approve/reject/offline/claim`、`content.entitlement.revoke`、`app.market.claim`。

## 3. 验证

- `node tools/verify-content-market.mjs` **20/20 PASS**：
  - 付费包拒绝（支付未接入）、缺授权拒绝、未知节目引用拒绝；
  - 节目+音频内容包草稿 → 提交 → 审核上架；
  - 未领取：App 列表隐藏、预览 403；领取后：claimed、列表可见、预览成功；
  - 机构领取列表、后台可见领取；下架后列表再次隐藏、预览 403。
- `node tools/verify-content-market-ui.mjs` **9/9 PASS**，0 控制台错误；截图 `content-market.png`、`content-market-editor.png`。
- 测试数据按精确 ID 清理（内容包/条目/授权、测试节目/版本/运行、音频、测试设备/App 用户）。

## 4. 边界

- 支付、订单、订阅、分成未实现；内容包价格固定 0，UI 明确“支付未接入”。
- 节目门禁覆盖 App 列表/预览/试播/下载；后台管理与内容运营不受限。
- 音频作为内容包条目绑定与授权展示；媒体库/节目编辑器中的细粒度音频门禁未在本期加锁，节目门禁已覆盖其使用路径。
- 小程序内容市场页、领取与下载入口由小程序端会话实现；后端 API 与门禁已就绪。
- 内容包下架后已领取机构的授权记录保留但节目立即不可用；重新上架后恢复（仍以有效授权与未过期授权为准）。
