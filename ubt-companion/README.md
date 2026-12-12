# 云班长 Companion（机器人端）

运行在优必选 Alpha Mini 上的机器人端 App（包名 `com.ubt.companion`，版本 **0.9.102** / versionCode 108）。

它负责机器人本体的「在场」能力：唤醒与 KWS、实时语音、TTS / 音乐、动作与表情、屏幕与字幕、相机、提醒、人脸、插件与远程升级，并作为手机壳 App、小程序与后台之间的设备侧执行端。

> 与 `ubt-app/`（Android 手机壳 App，小程序运行时容器）和 `ubt-miniprogram/`（微信小程序用户端）不是同一个应用。

## 模块

| 目录 | 说明 |
|---|---|
| `app/` | 机器人端 Android App（Java，arm64-v8a） |
| `agent-hub/` | 可选的 Agent Hub / Relay 联调网关（Python） |
| `pc/` | PC 侧联调脚本 |
| `plugindemo/` | 插件示例模块 |
| `ubx/` | 动作 / 节目资源与部署、验证脚本 |
| `tools/` | 辅助脚本（如音色相关） |

## 构建

要求：

- JDK 17
- Android SDK 35
- Gradle 8.7.3（AGP 8.7.3；仓库未附带 Gradle Wrapper）
- 设备：arm64-v8a（Alpha Mini）

```bash
# 1. 在 local.properties 中写入 SDK 路径，或设置 ANDROID_HOME
# sdk.dir=/path/to/Android/Sdk

# 2. 构建
gradle :app:assembleDebug

# 3. 安装
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

模型与原生库已随仓库提供（`app/src/main/assets/kws/`、`app/src/main/jniLibs/arm64-v8a/`、`app/libs/`），包括 sherpa-onnx、ONNX Runtime 与 WebRTC 相关组件。第三方组件与模型仍归其各自许可证所有。

## 运行配置

设备侧配置保存在 Android SharedPreferences（`ubt_companion`），主要字段：

| 字段 | 说明 |
|---|---|
| `cloud_base` | 控制面 / 实时语音入口（默认指向作者部署环境） |
| `robot_sn` | 机器人序列号（仓库中为示例值） |
| `device_key` | 设备密钥（运行时配置，不入仓） |
| `agent_hub_url` / `agent_hub_token` | 可选 Agent Hub |
| `wukong_base` / `wukong_key` / `wukong_device` | 可选云班长 OpenAPI |
| `update_url` | 可选升级包地址 |

通过机器人端 Web Console、`MainActivity` Intent 或 adb 写入自己的配置。**公开默认值是示例/作者环境，不是你的生产凭据。**

### Agent Hub / Relay（可选）

仓库只提供示例配置，真实 token 不入仓：

```bash
cd agent-hub
cp hub.example.json hub.json
cp relay.example.json relay.json
cp relay_client.example.json relay_client.json
# 修改其中的 token / 地址后再启动
```

### ubx 联调脚本（可选）

```bash
cd ubx
cp cloud_agent.example.json cloud_agent.json
# 修改 base / sn / robot_ip / device_key 后运行
```

## 安全与边界

- 机器人端 App 会控制移动、动作、音量与屏幕；请在地面、周围有空间的环境测试，并遵守充电 / 低电安全闸门。
- 仓库不包含运行日志、APK、签名材料、真实设备密钥、Agent Hub 运行配置与构建产物。
- 设备序列号、局域网 IP、默认 Agent Hub token 已替换为示例；请勿把真实配置提交到 Git。
- 端侧能力失败时应如实返回，不伪造成功；移动/动作在充电、低电或权限不足时会被拒绝。

## 相关

- 仓库总览：`../README.md`
- 手机壳 App：`../ubt-app/`
- 小程序：`../ubt-miniprogram/`
- 后台：`../wukong-console/`
