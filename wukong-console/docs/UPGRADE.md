# 升级与恢复手册

## 1. 升级前

1. 记录当前版本：`GET /api/version`（应用版本、数据库 schemaVersion、数据量）。
2. 在「备份与升级」页点击「立即备份」，或 `POST /api/backups`。
3. 下载备份到另一台机器（备份包含账号与业务数据，注意保密）。
4. 确认当前无大量写入/试点进行中。

## 2. 升级步骤

1. 停止控制面与数据面：
   - Windows：关闭两个启动窗口；或 Git Bash `bash stop-all.sh`。
2. 替换代码（保留 `console.config.json`、`data/`）。
3. 如前端有变更：
   ```bash
   cd web
   npm install
   npm run build
   ```
4. 启动：
   ```bash
   start-all.bat
   ```
5. 启动时数据库会执行幂等建表/补列/索引；`schemaVersion` 写入设置。
6. 验证：
   - `GET /api/version` 版本与 schema 正确；
   - 登录、设备列表、工作台、知识检索、组织隔离各查一次；
   - 查看控制面日志无报错。

## 3. 从备份恢复

### 方式 A：页面/接口（推荐）

1. 在「备份与升级」选择备份 → 「恢复」→ 输入 `RESTORE`。
2. 系统写入 `data/restore-pending.json` 与 `data/console.restore.db`，提示重启。
3. 停止并重启控制面。
4. 启动时自动：
   - 校验备份 SQLite 头；
   - 将当前库 checkpoint 并复制为 `data/backups/pre-restore-<时间>.db`；
   - 替换主库、清理 WAL/SHM 与标记。
5. 登录核对数据；恢复前副本可用于回退。

### 方式 B：手工（无控制面）

1. 停止控制面。
2. 将备份文件复制为 `data/console.restore.db`。
3. 写入 `data/restore-pending.json`：
   ```json
   { "name": "console-YYYYMMDDHHmmss.db", "requestedBy": "manual", "requestedAt": 0 }
   ```
4. 启动控制面，自动完成校验与换库。

## 4. 回退

- 若恢复后发现问题：停止控制面，将 `data/backups/pre-restore-*.db` 复制为 `data/console.db`，删除 `data/console.db-wal`、`-shm`，启动。
- 代码回退：替换为上一版本目录，保留 `data/`；数据库结构向后兼容由幂等迁移保证，若新版本写过新列，旧版本可能忽略这些列。

## 5. 安全与注意

- 备份文件是完整数据库，含账号、手机号、对话，按敏感数据管理；不要提交到版本库。
- `data/backups/` 默认不加密、不异地；生产建议加密后同步到对象存储。
- 恢复会覆盖当前业务数据，必须先备份。
- 恢复期间不要写入数据；恢复后立即验证登录与租户隔离。
- 升级前记录版本、备份名、SHA-256，写入变更记录。
