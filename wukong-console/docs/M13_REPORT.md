# M13 验收报告：禁用 AIControl，切换到 Companion

日期：2026-12-10 · 版本：v0.13.0

## 1. 设备切换结果

已对真机执行：

- `am force-stop com.xiaofang.aicontrol`
- `pm disable-user --user 0 com.xiaofang.aicontrol` → `disabled-user`
- 停止 `com.ubtrobot.mini.pcassistant`
- `pm enable com.ubt.companion`
- 启动 `com.ubt.companion/.DisplayActivity`

当前设备：

- Companion `0.9.10` 前台运行
- WebSocket `7788` 监听
- WebConsole `8081` 监听，token 已写入控制面与 Hub 配置
- AIControl 进程已停止，包状态 `disabled-user`
- 电量 16–18%，充电中

## 2. 后台切换

控制面进入 `controlMode=companion`：

- AIControl 设备从设备台账隐藏（软删除），Mini 成为唯一设备。
- AIControl OTA `/xiaozhi/ota` 返回 404。
- `/admin/` 旧页、`/admin/api/*` 关闭。
- AIControl 同步循环不再启动。
- 统一后端重启后不再挂载 AIControl WS/OTA。
- 系统设置显示运行模式：
  - `AIControl` → 显示“禁用 AIControl，切换 Companion”按钮
  - `Companion` → 显示“已使用 Companion”
- AIControl 运行设置卡在 Companion 模式下隐藏。

## 3. Companion 接入

新增 `CompanionHttp`：

- 端口/Token 来自 `companionPort` / `companionToken`。
- 状态：`/api/status` → 电量、充电、版本、运行状态。
- 播报：`/api/say`。
- 动作：`/api/action`。
- 表情：`/api/library/play?type=expression&id=...`。
- 舞蹈：`/api/library/play?type=behavior&id=...`。
- 停止：`/api/stop`。
- 音乐：`/api/music/list|play|stop`。
- 视觉/人脸/任务等接口保留扩展。

Hub 优先级：Companion HTTP → Companion WS → SDK（仅未支持的通道）。

## 4. 表情库同步

- 已从 Companion WebConsole 拉取 **604 个设备表情资源**。
- 与原有 46 个基础表情 Key 合并更新，最终 **610 个表情**。
- 新增类别：组合与表演、系统状态、设备反馈、其他。
- 保留时长、帧数、资源 ID；后台分页 24/页。
- 「同步 Companion 表情库」按钮可重复拉取。

## 5. 验证

`verify:companion`：**14/14 PASS**

- Companion 模式、WebConsole 可达、错误 token 401。
- AIControl 设备隐藏、OTA 404、旧管理页 404。
- Mini 显示 `Companion 在线`。
- 状态、播报、音乐列表、表情结构化返回。
- 610 个表情与分类。
- 旧 8002 运行时关闭。

`verify:media`：**17/17 PASS**

- 610 个表情、导入/上传/编辑/删除。
- 音频上传/试听/Hub 服务/编排节点。

真实结果：
- Companion 播报“已切换到 Companion 通道”成功。
- Companion 状态返回电量 16–18%、充电中、版本 0.9.10。
- 音乐列表为空。
- 表情/动作调用返回 `code -2`；当前低电量保护，**动作/表情真机播放 NOT-RUN**，接口如实返回失败。

## 6. 边界

- AIControl 使用 `disable-user` 禁用；设备重启后可能被系统/守护重新启用，需要重新执行切换（设置页按钮或 `npm run ensure:companion`）。
- Companion WebConsole token 为 6 位数字，仅适合局域网；对外需 HTTPS/反代。
- Companion 音乐读取 app 私有 `files/music`，后台上传的音频尚未自动推送到该目录；当前音乐列表来自 Companion 自身。
- 低电量（当前 16–18%）会阻止动作/表情，需充电后复测。
- Companion 表情资源名称多为 `express_id`，除已有中文映射外，其余以 ID 展示。
