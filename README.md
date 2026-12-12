# 云班长 Companion

桌面机器人「云班长」的全栈项目单仓：Android 手机壳 App、机器人端 Companion App、微信小程序用户端、管理中心后台与机器人 CLI。

- 设备：优必选 Alpha Mini（Shell / SDK / Companion 三条设备通道）
- 账号、设备、内容、会话与审计：同一套后端
- 后台：控制面 `:8801` + 数据面 `:8802`

> 本仓库是公开快照，已移除运行数据、真实配置、签名证书与构建产物。示例配置中的账号、令牌与设备信息均为占位值，使用前请自行替换。

## 组成

| 目录 | 组件 | 技术 | 文档 / 入口 |
|---|---|---|---|
| `ubt-app/` | Android 手机壳 App（小程序运行时容器） | Java / WebView / JSBridge | [构建与验证](ubt-app/docs/ANDROID_SHELL_TEST.md) |
| `ubt-companion/` | 机器人端 Companion App（0.9.102） | Java / Android / WebSocket / sherpa-onnx | [App 说明](ubt-companion/README.md) |
| `ubt-miniprogram/` | 微信小程序用户端 | 原生 WXML / WXSS / JS | [小程序说明](ubt-miniprogram/README.md) |
| `wukong-console/` | 后台控制面 + Hub 数据面 | Node 24 / 内置 SQLite / Vue3 + Vite | [后台说明](wukong-console/README.md) |
| `ubt/` | Alpha Mini 开发 CLI | Python / websockets | [CLI 说明](ubt/README.md) |

### 架构

```text
Android 手机壳 App（WebView） ─┐
微信小程序 ────────────────────┼─▶ wukong-console :8801
管理台（Vue3） ────────────────┘        │ 控制面 API / RBAC / 审计 / 内容
                                        ▼
                                 wukong-hub :8802
                          设备轮询 / LLM / TTS / 知识 / 记忆
                                        │ 局域网
                                 Alpha Mini
                     Companion App（机器人端，语音/动作/屏幕）
                     Shell 8801 / SDK 8800 / Companion 8081
ubt CLI ────────────────────────────────┘
```

## 快速开始

### 0. 环境

- Node.js **24.x**（后台使用内置 `node:sqlite`）
- Python **3.10+**（`ubt` CLI）
- Android SDK 35 + JDK 17 + Gradle 8.7.3（构建机器人端 App / 手机壳 App；脚本默认 SDK 路径为 `D:\AndroidSdk`，可按需修改）
- 微信开发者工具（小程序）

### 1. 后台（wukong-console）

```bash
cd wukong-console
cp console.config.example.json console.config.json
# 编辑 console.config.json：管理员口令、Hub/AIControl 令牌、机器人地址
npm install --registry=https://registry.npmmirror.com
cd web && npm install --registry=https://registry.npmmirror.com && npm run build && cd ..
node server/index.js     # 控制面 8801
node hub/index.js        # 数据面 8802
```

Windows 也可以直接运行 `start-all.bat`；停止使用 `stop-all.sh` 或关闭终端。

- 管理台：`http://127.0.0.1:8801/`
- 健康检查：`http://127.0.0.1:8802/health`
- 管理员口令：使用环境变量 `WC_ADMIN_PASSWORD`，或在 `console.config.json` 的 `admin.password` 中设置
- 仓库不包含真实 `console.config.json`；不要把它提交到 Git

### 2. 微信小程序（ubt-miniprogram）

1. 启动后台（8801 / 8802）。
2. 微信开发者工具导入 `ubt-miniprogram/`。
3. `project.config.json` 中的 AppID 为现有项目 AppID；公开复用时请替换为你自己的 AppID，或使用测试号 / 游客模式。
4. 登录页可切换服务器地址：模拟器用 `http://127.0.0.1:8801`，真机用电脑的局域网地址。
5. 未配置微信 AppID 时，后端提供开发登录；配置 `WX_APPID` / `WX_SECRET` 后走 `code2session`。

小程序默认 API 地址指向作者部署环境；复用时请在登录页改为你的后端。

### 3. 机器人端 Companion App（ubt-companion）

```bash
cd ubt-companion
# local.properties 或 ANDROID_HOME 指向 Android SDK 35
gradle :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

运行配置通过机器人端 Web Console / Intent / SharedPreferences（`ubt_companion`）写入；仓库中的 SN、IP 与 token 均为示例。Agent Hub 与 ubx 联调配置见 [ubt-companion/README.md](ubt-companion/README.md)。

### 4. Android 手机壳 App（ubt-app）

```bash
cd ubt-app/android
KEYSTORE_PASS='set-a-local-keystore-password' bash build.sh
adb install -r dist/*.apk
```

构建流程：编译小程序前端 → `aapt2` → `javac` → `d8` → `zipalign` → `apksigner`。首次构建会在本地生成自签名 keystore；仓库不包含签名证书。

### 5. 机器人 CLI（ubt）

```bash
cp config.example.json config.json   # 修改机器人 IP / 端口 / SN
python -m ubt scan
python -m ubt status
python -m ubt say "你好"
```

CLI 需要 `websockets`，并依赖优必选 Alpha Mini 的厂商 Python SDK（`mini`）。厂商 SDK 不在本仓库内，请按你的设备环境安装或放置到 Python 路径。

## 配置与安全

- 运行配置（`console.config.json`、根目录 `config.json`）、SQLite / 媒体 / 音色 / 备份 / 截图等运行数据、APK / keystore / `node_modules` 均不入仓。
- 机器人端 App 的 `local.properties`、Agent Hub 运行配置、设备密钥与日志同样不入仓。
- 示例配置中的口令、令牌、SN、IP 均为占位值；请勿直接用于生产。
- 若你从早期版本复用管理员口令，请在本次部署中更换。
- 仓库未附带开源许可证，默认保留所有权利；如需开源请补充 `LICENSE`。

## 文档与验证

- 后台能力、接口与已知边界：`wukong-console/README.md`
- 小程序页面与角色约定：`ubt-miniprogram/README.md`
- 机器人端 App：`ubt-companion/README.md`
- 手机壳 App 构建与真机矩阵：`ubt-app/docs/ANDROID_SHELL_TEST.md`
- 后台测试脚本：`wukong-console/tools/`（需先启动控制面与数据面，并设置 `WC_ADMIN_PASSWORD`）

## 当前版本

- Android 手机壳 App：0.20.0
- 机器人端 Companion App：0.9.102
- 后台：0.16.0
- 快照日期：2026-12-12
