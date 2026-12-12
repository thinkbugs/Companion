# 云班长 Android App（小程序运行时容器）测试记录

> 注：QA 截图（`screens/`）与 APK 构建产物未随公开仓库发布。

日期：2026-12-12
产物：`ubt-app/android/dist/yunbanzhang-0.20.0.apk`（798 KB，release 签名）
包名：`com.ubt.companion.app`；版本 0.20.0（versionCode 20）；minSdk 29 / targetSdk 34
测试机：Honor X50（`ALI-AN00`），1200×2652，Android 15

## 架构

```
ubt-miniprogram (WXML/WXSS/JS)
        │  compiler/build.mjs（构建期编译，源目录不改）
        ▼
ubt-app/www  bundle.js + app.css + runtime.js + chrome.css + assets
        │  aapt2 打进 APK assets
        ▼
Android WebView（file:///android_asset/www/index.html）
        │  JSBridge（HTTP、录音、分享、头像、剪贴板、Tab、导航栏）
        ▼
wukong-console /api/app/v1
```

- `runtime.js` 实现 `App/Page/getApp/getCurrentPages/setData`、WXML 指令（`wx:if/elif/else`、`wx:for`、`wx:key`）、组件（`view/text/image/input/textarea/button/switch/slider/picker/scroll-view`）和 `wx.*` 兼容层。
- 网络走原生 HttpURLConnection（无 CORS、支持二进制与 LAN http），录音为 16k 单声道 16bit PCM WAV。
- 原生导航栏与底部 Tab（图标取自小程序 assets）。

## 构建 / 安装

```bash
cd ubt-app/android
bash build.sh            # 编译小程序 → aapt2 → javac → d8 → zipalign → apksigner
adb install -r dist/yunbanzhang-0.20.0.apk
```

签名证书：本地自签名 keystore（仓库不包含；首次构建自动生成）。签名口令通过 `KEYSTORE_PASS` 环境变量提供。
正式 release 下 WebView 远程调试自动关闭；需要调试时在 Manifest 临时加 `android:debuggable="true"` 再构建。

## 验证矩阵

| # | 项目 | 结果 | 证据 |
|---|---|---|---|
| 1 | 安装、冷启动、原生导航栏/状态栏 | PASS | `screens/final-login.png` |
| 2 | 登录页渲染、服务器地址切换 | PASS | `screens/device-01.png` |
| 3 | 开发模式登录（本地后端，adb reverse） | PASS | `screens/device-home.png` |
| 4 | 账号密码登录字段绑定与 401 错误提示 | PASS | 提示“登录账号或密码不正确”，停留登录页 |
| 5 | 26 个页面渲染巡游（无 JS 异常） | PASS | `screens/tour/*.png`、`report.json` |
| 6 | 原生 Tab 切换 + 返回到达同一页 | PASS | 首页/对话/遥控/表演/我的 route 断言 |
| 7 | 绑定设备（6 位码） | PASS | 首页显示示例机器人 在线/电量/最近对话 |
| 8 | 首页真实数据（设备、关怀、最近对话） | PASS | `screens/device-home.png` |
| 9 | 遥控页实时画面（二进制响应→内存文件→图片） | PASS | 画面“最近更新：刚刚” |
| 10 | 表演页节目库、电量门槛提示 | PASS | `screens/device-shows.png` |
| 11 | 音乐页曲库/可播标记/播放状态空态 | PASS | `screens/device/12-music.png` |
| 12 | 原生返回键：二级页→Tab 页；根页→退出 | PASS | `dumpsys` 回到桌面 |
| 13 | 选择器面板（重复规则）与日期选择面板 | PASS | `screens/device/20-picker-sheet.png`、`31-date-sheet.png` |
| 14 | 麦克风权限申请 + 录音（WAV 上传） | PASS | 系统权限弹窗→录音→后端生成 `family_*.wav` |
| 15 | 录音过短保护（<800ms 不上传） | PASS | 页面 toast“录音太短了” |
| 16 | 修复：无 key 节点复用导致旧 class/style 残留 | PASS | 提醒页标题由竖排恢复 |
| 17 | 下拉刷新动画 | NOT-RUN | 代码就绪，未在真机观测到指示器 |
| 18 | 聊天发送 / 机器人动作 / 播放音乐 | NOT-RUN | 避免触发真实机器人动作与播报 |
| 19 | 家人音色复刻全流程（20s 录音→供应商） | NOT-RUN | 避免产生供应商侧音色数据 |
| 20 | 微信一键登录 | NOT-RUN | 壳内暂不接微信 SDK；密码/开发登录可用 |

## 2026-12-12 登录页与启动图定制（第二轮）

| # | 需求 | 结果 | 实现 |
|---|---|---|---|
| 1 | 指定图片作为启动界面 | PASS | `res/drawable-nodpi/splash.png` 覆盖层，最短 1.3s + 320ms 淡出；状态栏同步浅蓝深色图标 |
| 2 | 默认账号密码登录；下方增加“微信一键登录”；移除微信登录界面 | PASS | 编译期删除 tabs 与 `mode==='wechat'` 表单，密码块上提；新增 `.wx-login-alt` 调用现有 `doWechatLogin` |
| 3 | 登录页 LOGO 换为应用 LOGO | PASS | 品牌位改为 `image /assets/app-logo.png`（136rpx 圆角） |
| 4 | 隐藏服务器地址且不可修改 | PASS | 登录页移除 `server-toggle/server-box`；壳启动时清除 `apiBase`，固定使用编译进 `utils/api.js` 的地址 |
| 5 | 删除“请先用微信登录”文案 | PASS | 改为“忘记密码？可在“账号与安全”中重置，或联系服务站协助。” |

证据：`screens/splash-2.png`、`screens/splash-3.png`、`screens/login-final3.png`。

说明：
- 当前服务端 `devMode=true`，点“微信一键登录”走开发身份登录；配置 `WX_APPID` 后需接入微信 SDK 才能真实 OAuth（壳内 `wx.login` 会如实提示暂未开放）。
- 安装/重装后 Honor 系统会弹一次“云班长正在自动升级，需要关闭应用”，这是系统应用市场提示，不属于 App 界面。

## 2026-12-12 登录页无法点击/输入（已修复）

- 现象：登录页账号、密码输入框点击无反应，整页按钮也无响应。
- 根因：启动图 `ImageView` 的淡出动画使用了 `fillAfter`，动画结束后视图虽然 `GONE`，但 Android 的
  `ViewGroup.canReceivePointerEvents()` 对“仍挂着 Animation 的视图”仍按可接收触摸处理，导致整屏触摸
  被这层透明启动图吞掉。WebView / 页面 / 输入框本身正常（CDP 注入触摸时聚焦、键盘、输入均正常）。
- 修复：淡出开始时立即 `setClickable(false)`；动画结束（并带 420ms 兜底）执行
  `clearAnimation()` + `setVisibility(GONE)` + `removeView()`，彻底移出视图树。
- 验证：Release 包点击“账号密码登录”弹出“请输入登录账号和密码” toast；输入框出现光标。

### 该测试机输入法说明（非 App 问题）

Honor X50 当前默认输入法为 `com.tencent.wetype/.plugin.hld.WxHldService`（微信输入法的 HLD 服务）。
它会让系统报告 `mInputShown=true`，但**不绘制软键盘**；在系统设置的原生 EditText（设备名称）里同样
弹不出键盘。需在“设置 → 系统 → 语言和输入法 → 默认输入法”中切换到可用的软键盘（本机已装
`百度输入法荣耀版`）才能屏幕输入。排查期间临时切换的输入法已恢复为原先状态。

## 已发现的上游问题（非 App 壳）

- 语音留言上传成功（`family_messages.audio_format='wav'`），但 companion 控制模式下 Hub 把
  `play-audio` 映射为 Companion 曲库 `musicPlay(name)`，家人留言音频未先下发到机器人曲库，
  返回“音频播放失败”。需要后台在播放前 `POST /api/music/fetch`（或回退 SDK URL 播放）。
  文字留言不受影响。

## 测试数据清理

已按精确 ID 删除本次 QA 产生的本地后端数据：app_users 176/177、对应 app_sessions /
app_device_members / family_messages(id 45) 及 `data/audio/family_mxjysgnb_svx42.wav`；
手机端已清空本地存储、移除 `adb reverse`，App 回到登录页、默认公网地址。
