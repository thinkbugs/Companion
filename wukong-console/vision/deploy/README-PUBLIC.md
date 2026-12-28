# P0 公网部署方案（视觉 + 机器人通路）

本目录只包含可部署代码与脚本，**未在公网执行**。由主控经腾讯云控制台上传/执行。

## 1. 目标链路

```
小程序/Admin
   ↓ HTTPS
公网后台 server 127.0.0.1:8801
   ├─ Hub 127.0.0.1:8802
   │     └─ Companion HTTP 127.0.0.1:8081（反向隧道 → 机器人 192.168.1.100:8081）
   │           ├─ /api/health、/api/say、/api/action、/api/face/who、/api/ask ...
   │           └─ /api/vision/frame（Companion ≥ 0.9.137；0.9.135 缺失需升级）
   └─ Vision 127.0.0.1:8090（本机 CPU YOLOv8n，不暴露 Nginx）
         └─ settings.vision.endpoint = http://127.0.0.1:8090
```

- **sdkOnline=0 正常**：Companion 模式使用 Companion HTTP/WS，不需要 Mini SDK 8800 在线；健康判断以 `companionOnline` 与 8081 `/api/health` 为准。
- 公网设备行 `ip` 应为 `127.0.0.1`（或 console.config.json `robots[0].ip`），`companionPort=8081`，`companionToken` 与机器人 Companion WebConsole 一致。

## 2. 文件清单

- `vision/app.py`、`vision/requirements.txt`、`vision/yolov8n.pt`（6,549,796B，sha256 `f59b3d83…`）
- `vision/deploy/install-vision.sh`：建 venv、装 CPU torch/ultralytics、装 systemd、跑健康、写 settings
- `vision/deploy/provision-model.sh`：本地/镜像校验模型，拒绝错误 sha
- `vision/deploy/yunbanzhang-vision.service`
- `vision/deploy/set-vision-endpoint.mjs`
- `vision/deploy/check-paths.mjs`
- `vision/deploy/frpc.toml.example`
- `server/{db,job-tools,job-runtime,job-vision,job-mock,api,app-api,auth}.js`
- `tools/{v25-rollback,job-e2e-mock,job-app-e2e,job-tools-timeouts}.mjs`
- `web/dist/**`（P0 Admin 页面构建，如公网 Admin 尚未更新则随包更新）
- `JOB_AGENT_P0_VERIFY.md`

## 3. 公网部署步骤（主控操作）

1. 备份：`cd /www/wwwroot/yunbanzhang && mkdir -p backups/p0-$(date +%Y%m%d-%H%M%S) && cp -r server web/dist backups/p0-.../ && sqlite3 data/console.db ".backup backups/p0-.../console.db"`（schema v25 迁移在首次启动时还会自动生成 `data/backups/pre-v25-*.db`）。
2. 解压上传包到 `/www/wwwroot/yunbanzhang/`（保留现有 `data/`、`console.config.json`）。
3. 安装视觉服务：`bash vision/deploy/install-vision.sh`（需 root；要求 Python ≥3.10，推荐 3.11/3.12；磁盘约 2–3GB）。脚本会启动 `yunbanzhang-vision.service` 并写入 `settings.vision`。
4. 重启后台：`systemctl restart --no-block yunbanzhang-server`；若 realtime 会话阻塞，用 `SIGKILL + reset-failed + start`。等待 `/api/health` 200。
5. 机器人通路：
   - 若现有 frp/Nexgate 隧道已在公网 `127.0.0.1:8081` 暴露机器人 WebConsole，只需核对 `console.config.json` 的 `robots[0].ip=127.0.0.1`、`companionPort=8081`、`companionToken`。
   - 若无隧道：在机器人侧 PC 建立反向隧道（任选其一）：
     - SSH：`ssh -N -R 127.0.0.1:8081:192.168.1.100:8081 <user>@203.0.113.10`（加 `ServerAliveInterval=30`；Windows 可用任务计划/NSSM 常驻）
     - frpc：复制 `frpc.toml.example`，设置 `FRP_TOKEN`；公网 frps 需存在并仅绑定 `proxyBindAddr=127.0.0.1`。
6. 路径健康：`node vision/deploy/check-paths.mjs`，期望 `server/hub/vision/companion` 全部 ok；`sdkOnline=0` 不影响。另可用 Admin `GET /api/vision/path-health` 查看同一组状态。
7. 视觉验证：`curl http://127.0.0.1:8090/health`（<2s，`status=loading|ready`），等待 `ready=true` 后用样本图调 `POST /api/vision/detect`。
8. 真机 `see`：要求机器人 Companion 提供 `/api/vision/frame`（源码已加，需安装 0.9.137+；当前设备 0.9.135 会返回 `vision_frame_endpoint_missing`，属诚实失败，升级 Companion 后恢复）。

## 3.1 ORT 辅助模型部署（phone_stand，主控操作；未在公网执行）

1. 上传 `vision/app_ort.py`、`vision/models/phone_stand_yolov8n.onnx`、`vision/models/phone_stand_classes.json` 到 `/www/wwwroot/yunbanzhang/vision/` 对应路径（模型不进默认打包，需单独上传并核对 sha256：onnx `d5a5773e36926a1952b42bc11c728aa1f9d80e805d6a4ab6b0ebfc43b874a9a5`）。
2. 在 `yunbanzhang-vision-ort.service`（或 `yunbanzhang-vision-ort.service.example`）补充环境变量后重启 8090：
   - `YOLO_ONNX_MODEL=/www/wwwroot/yunbanzhang/vision/yolov8n.onnx`
   - `YOLO_ONNX_MODEL_AUX=/www/wwwroot/yunbanzhang/vision/models/phone_stand_yolov8n.onnx`
   - `YOLO_ONNX_CLASSES_AUX=/www/wwwroot/yunbanzhang/vision/models/phone_stand_classes.json`
3. `systemctl daemon-reload && systemctl restart yunbanzhang-vision-ort`；`curl http://127.0.0.1:8090/health` 检查 `ready=true`、`auxReady=true`、`auxClasses=["phone_stand"]`；`/detect` 应同时返回 COCO 与 `phone_stand`，`find 手机支架` supported=true。
4. 回滚：移除 aux 环境变量（或设 `YOLO_ONNX_MODEL_AUX_DISABLE=1`）并重启 ORT，主 COCO 模型不受影响；模型文件保留。

## 4. 回滚

- 视觉：`systemctl disable --now yunbanzhang-vision`；可选 `sqlite3 data/console.db "DELETE FROM settings WHERE key='vision'"`，清除 endpoint。
- 后端：恢复备份的 `server/`、`web/dist/`，`systemctl restart --no-block yunbanzhang-server`；schema v25 为新增表，不需要 DROP。
- 不改公网 owner 密码/账号数据。

## 5. 安全

- 8090 仅监听 `127.0.0.1`，禁止加入 Nginx 公开路由。
- 部署脚本不打印 `companionToken`/`hubToken`/owner 密码；`check-paths.mjs` 只输出状态字段。
- `/api/vision/path-health` 需 Admin 登录与 `vision:read` 权限。
