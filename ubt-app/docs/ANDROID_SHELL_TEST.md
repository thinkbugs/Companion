# 云班长 Android App（小程序运行时容器）测试记录

日期：2026-12-12
产物：`ubt-app/android/dist/yunbanzhang-0.23.0.apk`（882 KB，release 签名）
包名：`com.ubt.companion.app`；版本 0.23.0（versionCode 23）；minSdk 29 / targetSdk 34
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

签名证书：`android/keystore/ubt-app.jks`（自签名，口令见 build.sh 内 `PASS`）。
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
| 7 | 绑定设备（6 位码） | PASS | 首页显示云班长01 在线/电量/最近对话 |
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



## 2026-12-28 同步小程序新增功能（APP 0.23.0，35 页）

小程序本轮新增（源码版本号仍 0.22.0，APP 独立升到 0.23.0 并在壳内统一显示）：

- 新增设备 WiFi 配置页 `pages/wifi/index`：当前网络卡、在线配置（扫描/连接/忘记，按后端权限）、
  **纯本地 WiFi 二维码**（`utils/qrcode.js` + `utils/wifi-qr.js`，`<canvas type="2d">` 绘制，2 分钟倒计时，onHide/成功清除）。
- 新增无权限页 `pages/forbidden/index`；首页/我的/控制页/岗位中心/审批/排班/技能市场/留言/服务站工作台等有更新
  （角色 IA 收敛，岗位/技能/审批新增顾问角色限制）。
- 新增工具模块：`utils/qrcode.js`、`utils/wifi-qr.js`、`utils/role.js`、`utils/staff-home.js`（均随 bundle 编译）。
- 运行时新增能力：
  - `<canvas>` 组件映射为真实 `<canvas>`（保留 id/class/style，可供 2D 绘制）。
  - `wx.createSelectorQuery()` 完整实现：`.in()`、`select/selectAll/selectViewport`、`fields({node,size,rect,id,dataset,scrollOffset,properties,context,computedStyle})`、`boundingClientRect`、`scrollOffset`、`exec`。
  - `wx.getWindowInfo()`（pixelRatio/windowWidth/windowHeight/screenWidth/screenHeight/safeArea）。
- 版本：`ubt-app/VERSION`（0.23.0）驱动 bundle、关于页、我的页版本号；APK versionCode 23 / versionName 0.23.0；UA `UbtCompanionShell/0.23.0`。
- 登录页壳定制保持生效（无页签、默认账号密码、微信一键登录、应用 LOGO、隐藏服务器地址）。

### 验证

| 项 | 结果 | 证据 |
|---|---|---|
| 编译 35 页 / bundle 1028 KB | PASS | `compiler/build.mjs` 输出 |
| 全部 35 页渲染（本地 8801 开发登录） | PASS | `screens/tour/*.png`，console 仅版本日志 |
| WiFi 页面（owner 绑定后）渲染：当前网络/在线配置/无屏扫码配网 | PASS | `screens/tour23/wifi-qr.png` |
| `<canvas type="2d">` + SelectorQuery 绘制二维码 | PASS | canvas 480×480（240 CSS × dpr2），33×33 模块，579 墨/510 白，**与 qrMatrix 逐模块比对 mism=0** |
| WiFi 负载转义（SSID `QA;Net,1`、密码含 `;:, "`） | PASS | payload `WIFI:T:WPA;S:QA\;Net\,1;P:…\;word\:1\"x;H:false;;` |
| 二维码 2 分钟倒计时 | PASS | 01:59 → 01:57（2.2s 后） |
| 凭证清理 | PASS | 本地测试用户 #275/#276 及成员/会话已精确删除 |
| 真机 APK 安装（Honor X50 无线 adb，0.20.0 → 0.23.0，versionCode 23） | PASS | `dumpsys package` 0.23.0 |
| 真机启动：已登录账号进入首页 + 我的页显示 v0.23.0 | PASS | `screens/h23-login.png`、uiautomator 文本含 v0.23.0 |
| 我的 → 家庭与设备 → 网络设置（owner 可见）进入 WiFi 页 | PASS | `screens/h23-wifi.png` |
| 真机 WiFi 页真实缓存数据（SSID 河南军地中心 / 192.168.1.101 / -67 dBm / 最近上报 / Companion 不可直连提示 / 在线配置禁用） | PASS | `screens/h23-wifi.png` |
| 真机 `<canvas type="2d">` 生成二维码：显示 SSID、加密、倒计时 01:54，无 qrError | PASS | uiautomator 文本；含真实凭证的截图已删除，未入库 |
| 真机 `<canvas>` 逐像素校验 | 以 Chrome 结果为准 | 移动视口 33×33 模块 mism=0（`screens/tour23/wifi-qr.png`） |

注：真机测试期间该机同时被人（或另一条测试线）操作（WiFi 密码框出现真实网络密码，返回键后页面栈变为家人留言），为避免互相干扰已停止该机自动化；含明文密码的截图已从 `screens/` 删除。

## 2026-12-17 同步小程序 0.22.0（33 页）

- 小程序新增 7 个页面：岗位中心 `pages/jobs/index`、岗位详情 `jobs/detail`、执行会话 `jobs/session`、
  审批 `jobs/approvals`、执行记录 `jobs/reports`、排班 `jobs/schedule`、技能市场 `pages/skills/market`；
  控制页新增语音状态/静音开关/隐私审计，首页/我的/音乐/人物档案/节目页有更新。
- 运行时新增两个桥接：
  - `wx.previewImage({current, urls})`：全屏黑底预览、页码、左右切换按钮与滑动切换，点击关闭。
  - `wx.downloadFile({url, header, timeout})`：走原生二进制请求写入虚拟文件（按魔数识别 jpg/png/gif/webp/pdf/mp4/wav/mp3），
    返回 `tempFilePath`；用于岗位证据图片下载与保留 `downloadJobArtifact` 契约。
- 版本：bundle/关于页 0.22.0，APK versionCode 22 / versionName 0.22.0，UA `UbtCompanionShell/0.22.0`。
- 登录页壳定制保持生效（无页签、默认账号密码、微信一键登录、应用 LOGO、隐藏服务器地址）。

### 验证

| 项 | 结果 | 证据 |
|---|---|---|
| 编译 33 页 / bundle 878 KB | PASS | `compiler/build.mjs` 输出 |
| 全部 33 页渲染（浏览器，本地 8801 开发登录） | PASS | `screens/tour/*.png`，console 仅版本日志 |
| 绑定设备后真实数据：控制页语音/隐私、技能市场 26 项、岗位中心 | PASS | `screens/tour22/04-control.png`、`05-skills.png`、`06-jobs.png` |
| `wx.previewImage` 打开/计数/关闭 | PASS | `screens/tour22/08-preview.png` |
| `wx.downloadFile` 二进制 → 虚拟文件 | PASS | 本地 CORS 图片：status 200，`wxfile://tmp/dl-1.png`，130392 字节，PNG 魔数 |
| 本地测试用户 #224 清理 | PASS | 精确删除成员 1 / 会话 1 / 用户 1 |
| APK 安装到 PHB110（Android 16 / versionName 0.22.0） | PASS | 机主完成 OPPO 安装验证后安装成功 |
| 启动图 | PASS | `screens/p16-splash.png` |
| 登录页定制（LOGO/默认密码/微信一键登录/无服务器地址/文案） | PASS | `screens/p16-login.png` |
| 点击账号框聚焦+软键盘弹出+输入账号密码 | PASS | `screens/p16-keyboard.png`、`p16-before-submit.png` |
| 账号密码登录错误提示 | PASS | toast“登录账号或密码不正确”，`p16-login-toast.png` |
| 微信一键登录（公网 devMode）→ 首页 + 原生 Tab | PASS | `screens/p16-home.png` |
| 我的 → 岗位中心（公网真实岗位列表） | PASS | `screens/p16-jobs.png` |
| 我的 → 技能市场（未绑定设备空态，不伪造） | PASS | `screens/p16-skills.png` |
| 关于云班长显示 v0.22.0 | PASS | `screens/p16-about.png` |
| 对话/遥控/表演/首页 Tab + 返回退出 | PASS | `screens/p16-tab-*.png` |
| 真机绑定设备后的新增语音/隐私/技能数据页 | NOT-RUN（真机） | 公网 dev 账号未绑定设备；本地绑定链路已在 Chrome 验证（`screens/tour22/`） |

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
