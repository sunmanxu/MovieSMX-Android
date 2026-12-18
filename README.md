# MovieSMX 安卓手机版

MovieSMX 影视的安卓手机端，基于桌面版（Electron + React + TypeScript）改造，
用 Capacitor 8 打包成原生 App。目标是一台竖屏手机上的沉浸式播放器：海报墙、聚合搜索、
多片源自动换源、HLS 播放、弹幕。

从平板版 `smx-hall-mobile`（`MovieSMX-Android-HD` 仓库）fork 出来：数据层、弹幕链路、
系统栏处理整套复用，**只重做布局层**。两个工程包名不同，可以同时装在一台机器上。

| 工程 | 包名 | 仓库 |
| --- | --- | --- |
| 平板版 | `cn.sunmanxu.moviesmx.tablet` | `MovieSMX-Android-HD` |
| 手机版（本仓库） | `cn.sunmanxu.moviesmx.phone` | `MovieSMX-Android` |

## 和桌面版的关系

| 层 | 做法 |
| --- | --- |
| 渲染层 `src/renderer` | 原样复用桌面版的 React 页面，只补触摸/尺寸适配（`styles/phone.css`） |
| 契约层 | 沿用桌面版 `window.api` 的形状，页面代码基本不用改 |
| 数据层 `src/native` | 重写：网络走 CapacitorHttp（原生 OkHttp，绕开 WebView 的 CORS 和防盗链），存储走 Filesystem 私有目录 |
| 桌面专属能力 | 窗口控制、应用内更新、本地文件订阅等已移除或降级 |

## 环境

- Node 20+、JDK 21、Android SDK（compileSdk 36、minSdk 24）
- 手机开启「USB 调试」**和「USB 安装」**（HyperOS：开发者选项 → USB 安装，默认是关的，
  不开会报 `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`）

路径按本机习惯写在环境变量里即可：

```powershell
$env:ANDROID_HOME = "E:\AI相关\工具\android-sdk"
$env:JAVA_HOME    = "E:\AI相关\工具\jdk-21"
$env:Path         = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

## 构建与安装

一条命令搞定（构建 → 同步 → 装到手机 → 冷启动）：

```powershell
.\scripts\install-debug.ps1
```

脚本会一边装一边轮询界面，HyperOS 弹出 `USB 安装提示` 时自动点「继续安装」——
不点掉就是 `INSTALL_FAILED_USER_RESTRICTED`。手动等价步骤：

```powershell
npm install
npx vite build                 # 产物在 www/
npx cap sync android           # 同步到 android/app/src/main/assets/public
cd android
.\gradlew.bat assembleDebug    # 产物 android/app/build/outputs/apk/debug/app-debug.apk
adb install -r app\build\outputs\apk\debug\app-debug.apk
adb shell pm clear cn.sunmanxu.moviesmx.phone   # 界面没更新时清一次 WebView 缓存
```

包名 `cn.sunmanxu.moviesmx.phone`，应用名「MovieSMX 手机版」。

> `scripts\install-debug.ps1 -SkipBuild` 只装现成 APK，**不会**重跑 `vite build` / `cap sync`：
> 改了前端又想看到效果，别带这个参数，否则装上去的还是旧界面。

## WebView 远程调试

```powershell
$appPid = (adb shell "pidof cn.sunmanxu.moviesmx.phone").Trim()
adb forward tcp:9333 localabstract:webview_devtools_remote_$appPid
(Invoke-WebRequest "http://127.0.0.1:9333/json").Content   # 取 webSocketDebuggerUrl
```

端口用 **9333**（9222 被桌面版 Electron 占着）。每次重启应用 forward 都会失效，必须重做。

## 系统栏与横竖屏

约定：**系统状态栏 / 任务栏透明沉浸覆盖在内容上，背景一路铺到屏幕最边上，只在可交互容器内部留白**
（参照 MusicSMX 安卓版，以后所有安卓项目都按这套来）。这样不会出现一条纯色的白条 / 灰条。

具体做法（`MainActivity.java`）：

1. **真 edge-to-edge**：`setDecorFitsSystemWindows(false)`，状态栏和导航栏都设 `TRANSPARENT`，
   并关掉系统的对比度遮罩（`setNavigationBarContrastEnforced(false)`、`setNavigationBarDividerColor(TRANSPARENT)`）——
   那条灰带就是这层系统遮罩垫出来的；DecorView 和 WebView 背景也设透明，露出网页自己的底色。
2. **让位交给网页**：DecorView 的 padding 清零（原生加 padding 就是色条的来源），
   只把真实 insets 换算成 CSS 变量 `--inset-top / -bottom / -left / -right` 推给渲染层。
3. **CSS 只在容器内部留白**：`.app` 不加 padding（背景铺满），insets 加在
   `.topbar`（高度 + padding-top）、`.sidebar`（上下 padding）、`.app-content`（padding-bottom）上。
4. **播放页收起系统栏**：`Player` 页挂载时调 `Shell.setImmersive(true)`，
   原生 `hide(systemBars())` + `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`，离开时 `show()` 恢复。
   收起后 insets 归零，播放页自然全屏；顶栏保留 `max(--inset-top, 18px)` 避开竖屏摄像头挖孔。

> 手机版补的一个坑：`systemBars()` 收起后会归零，但 `displayCutout()` 不会——
> 挖孔那条约 43px 的停靠区会一直算进 `--inset-top`，表现就是播放页顶部永远有一条黑边、画面顶不到最上沿。
> `MainActivity` 现在记一个 `immersive` 状态，沉浸时四个 inset 一律按 0 推。

方向**跟随系统不干预**（`android:screenOrientation="fullUser"`），竖屏为主：导航是左上角抽屉，
海报墙 3 列，详情页海报居中、文字在下，播放页控制条按 369px 宽重排。

## 版本检查与发版

顶栏右边那个下载图标，**每次启动自动查**（`src/native/update.ts`）：

- 有更新 → 绿色「有更新版本」样式的图标，点开更新弹窗
- 已最新 → 绿色勾（弹窗里写「已经是最新版本」）
- 查不到（断网）→ 灰色，点一下重试

数据源是公开仓库的 GitHub API（不用 token、不限速到 60 次/小时）：
优先取最新 Release 的 tag，没有 Release 就退回最新 tag，跟本地 `APP_VERSION` 做语义版本比较。
Release 里的 APK 资产（`browser_download_url` + `size`）一并取回来，给下面的 App 内下载用。

发版步骤（三处版本号必须一致）：

1. 改 `src/native/version.ts` 的 `APP_VERSION`、`package.json`、`android/app/build.gradle`（`versionName` 和 `versionCode`，后者每次 +1）
2. `npx vite build && npx cap sync android`，再 `cd android && gradlew.bat assembleRelease`
3. 生成增量补丁（可选，推荐）：
   `python scripts/make-delta.py dist\MovieSMX-Android-v旧版本.apk dist\MovieSMX-Android-v新版本.apk dist\MovieSMX-Android-v旧版本-to-v新版本.patch`
   （需要 `python -m pip install bsdiff4`）
4. `git tag vX.Y.Z` 并推送
5. GitHub 建 Release，正文写本版改动，附件传 APK（`MovieSMX-Android-vX.Y.Z.apk`）；
   同版本如有上一版补丁，一起传 `MovieSMX-Android-v旧-to-v新.patch`
6. 装老版本的手机下次打开就会显示橙色「有更新版本」

### 发布签名

release 包用 `apksigner` 之外的普通签名配置，凭据在 `android/keystore.properties`（**已 gitignore，不进仓库**）：

```
storeFile=E:\\Projects\\_keys\\moviesmx-phone.jks
storePassword=***
keyAlias=moviesmx
keyPassword=***
```

- keystore 本体在 `E:\Projects\_keys\moviesmx-phone.jks`，**要备份**：换了它以后所有机器都得先卸载才能装新版。
- `build.gradle` 读不到 `keystore.properties` 时会退化成未签名 release 包（能编出来但装不上），不会静默用 debug key。
- 校验：`apksigner verify --print-certs app-release.apk`，证书应为 `CN=SunManxu, OU=MovieSMX, O=SMX`。
- 装的时候如果报 `INSTALL_FAILED_USER_RESTRICTED`，是 HyperOS 的「USB 安装」没开；
  也可以 `adb shell settings put global adb_install_need_confirm 0` 之后再装。

## App 内更新（不跳站外）

点「立即更新」就在 App 里下，下完直接拉系统安装器，全程不用开浏览器。三块东西拼起来：

**1. 多线路下载（`src/native/appUpdate.ts` + `UpdatePlugin.java`）**

国内直连 GitHub release 资产经常只有几十 KB/s，所以准备五条线，顺序就是优先级：

| 顺序 | 线路 | 拼法 |
| --- | --- | --- |
| 1 | GitHub 直连 | 原始 `browser_download_url` |
| 2 | gh-proxy | `https://gh-proxy.com/<原地址>` |
| 3 | ghfast | `https://ghfast.top/<原地址>` |
| 4 | ghproxy.net | `https://ghproxy.net/<原地址>` |
| 5 | moeyy | `https://github.moeyy.xyz/<原地址>` |

规则：

- 同一条线路 8 秒后平均还不到 200KB/s，且后面还有线 → 掐掉换下一条
- **换线不清零**：已经下的字节留着，下一条带 `Range: bytes=N-` 续传；镜像回 200（不支持续传）才从头下
- 首字节必须是 `PK`，镜像回网页 / 错误页会被判「不是安装包」直接跳过
- 五条都嫌慢 → 挑「下得最多」的那条死磕三次，最后一次不再按速度换线
- 每条线路失败自动重试一次（镜像偶发断流），再不行才换线
- 下完比对 Release 里的 `size`，不一致就删掉换线重下，避免装个半截包
- 点「换线路」= 从下一条开始重来，仍然续传

**1.5 增量更新（APK 差分升级）**

- Release 里存在 `MovieSMX-Android-v当前版本-to-v最新版本.patch`，且补丁小于完整包 55% 时，
  更新弹窗显示「增量更新 X MB（完整包 Y MB）」，点「立即更新（增量）」只下补丁
- 补丁由 `scripts/make-delta.py` 生成（`bsdiff4` 做差分，转成 Android 标准库可直接解的 zlib 流，
  格式 `SMXDIF01`）；合成后必须通过包名、签名、更高 versionCode 和完整包大小校验
- 原生 `UpdateService` 在当前进程用 `applicationInfo.sourceDir`（已安装 APK）合成新包，
  输出仍落到 `cache/updates/MovieSMX-Android-vX.Y.Z.apk`，后续装包流程不变
- 差分包下载失败、合成失败、校验失败，或当前版本没有对应补丁时，自动回退到五线路完整包下载，
  界面提示「已自动改用完整包」
- 上次版本已安装后，`restoreDownloaded()` 会清掉旧的「已下载」记录，不再每次启动弹安装条

**2. 进度条（`components/UpdateBar.tsx`）**

- App 内：底部浮条，钉在系统手势条上方，跨页面常驻；**播放页不显示**（全屏别挡控制条）
- 横屏收到右下角一条 340px 宽，避开挖孔
- 关掉更新弹窗下载照走，浮条还在；下完变「安装」按钮
- 下完的记录写进 localStorage（`mx.update.lastApk`），App 被杀掉重开、缓存里的包还在，浮条自己挂回来；
  点「稍后」才清掉这条记录
- 系统通知栏：进度 + 百分比 + 当前线路，下完那条通知点一下就进安装界面
- Android 13+ 第一次下载会弹通知权限，拒绝只影响通知栏，App 内浮条照常

**3. 装包**

- `UpdatePlugin.download()` 落到 `cache/updates/MovieSMX-Android-vX.Y.Z.apk`
- `install()` 用 `FileProvider`（`${applicationId}.fileprovider`，`file_paths.xml` 已含 `cache-path`）发 `ACTION_VIEW`
- 第一次装要系统「安装未知应用」开关：`install()` 返回 `needPermission`，弹窗/浮条给「去允许安装」按钮，跳到本应用的开关页
- 清单里要 `REQUEST_INSTALL_PACKAGES`（装包）和 `POST_NOTIFICATIONS`（通知栏进度），少一个对应功能就哑

排查：`adb logcat -s MovieSMX-Upd`。

## 片源可达性

采集站背后的播放 CDN 会按出口 IP / 区域限制，同一个站不同片子可能挂在不同域名上。
所以播放前会实测一次播放列表（`src/native/mediaCheck.ts`），
播放不了就并发挑一个能播的源（`src/native/pickSource.ts`），而不是让用户对着黑屏等。

`src/native/siteRank.ts` 记录了一轮实测结论，只用来排先后顺序，不做过滤。

## 漫威 / DC 分类（片池与封面）

漫威、DC 这两个分类不是固定作品表，而是按作品名去各采集站扫片子（`src/native/ipfeed.ts`，
移植自桌面版同名文件，逻辑保持一致：12 小时缓存、每次扫 4 站、每站取前 6 条、
按站权重排先后、站点拉黑、去重后按系列名归类）。所以新增片子不用改代码，扫到就出现。

封面走「内置封面池」：`src/renderer/public/ipcovers/` 里放着缓存过的海报，
`manifest.json` 记 `sha1(原图 URL) → 扩展名`。运行时算出 pa 图 URL 的 sha1 去查表，
命中就直接用本地文件，不走网络、也不受图站挂掉影响。没命中的才回落到线上图，
线上也没图时由 `lib/picFix.ts` 去别站捞一张，最后都没有才显示首字占位。

要补封面：把图按 `sha1(URL)` 命名丢进 `public/ipcovers/`，重跑一次 manifest 生成即可。

## 播放器控制条与桌面版对齐

控制条右下角只有两个弹幕按钮，跟桌面版同一套画法：都是「弹」字，靠右下角一枚小圆徽章区分身份。

- 开关（蓝渐变圆 `#5FA0FF→#3B82F6` + 白色对勾）：开启才挂徽章；关掉时**整个徽章不渲染**，只把按钮整体压到 42% 不透明度，仍然点得动，不出现灰勾或斜杠。
- 设置（`#3A4150` 圆底 + `#EEF3FB` 实心齿轮）：徽章 13.5px，压在字右下角 `right -4 / bottom -3`，外面一圈 1.5px `rgba(12,13,16,0.85)` 描边不能省，否则深色画面上会糊成一坨。齿轮按下转 90°，320ms。
- 桌面版原来第三个「搜弹幕」按钮不单独占位，功能并进设置面板「播放」标签底部的「片名对不上？手动搜一次弹幕」，点开是独立小面板，改片名重搜一次。
- 两个弹幕按钮左边还有一行小字：`本集共有 1284 条弹幕（来源为 B站）`。字号 11.5px、不透明度 0.66，没有底色边框；点它等于打开弹幕设置。取不到时显示具体原因（弹幕库里没这部 / 连不上弹幕服务），弹幕开关关掉时降到 0.36 提示"现在没在飘"。

收起动效：顶部标题栏向上滑出画面、底部控制条向下滑出画面，位移和淡出同一条曲线（240ms，只有 `translateY`，不带任何缩放）。Artplayer 原生是「控件自己下移 49.5px + 整层淡出」两段各走各的计时，收的瞬间会看着抽一下，所以平板这边把两段接管成一条，靠 `body.mx-idle` 统一控制。

控制条里手机只有 369px 宽，按钮顺序是：上一集 / 暂停 / 下一集 / 时间 / 弹幕统计 / 弹✓ / 弹设 / 设置 / 选集。
音量条和「选集」的文字标签在手机上隐藏（选集只留图标）；弹幕统计那行字绝对定位到进度条上方右侧，
不再挤进按钮行。选集抽屉和弹幕设置面板互斥——开一个自动收另一个，否则两块浮层在手机上会互相盖住。

### 手机上删掉的按钮和布局

- **小窗**：Electron 的窗口缩小置顶，安卓没有对应动作，连挂载一起删了。
- **全屏**：WebView 的 `requestFullscreen` 不生效，播放页本来就铺满整屏；`fullscreen: false` 关掉之后，Artplayer 双击画面也不会再切全屏（它原本双击就是切全屏，一进全屏控制条图标会按 `--art-control-icon-scale: 1.3` 整体变大，看着像「按钮缩放」，这是之前那个现象的根因）。
- 左右两组按钮默认带 `-10px` 负 margin 让 hover 底色贴边，会把第一个/最后一个按钮顶出屏幕，这里归零，控制条左右各留 10~12px。
- 进度条轨道 4px、端点半圆；`.art-progress` 原来的 `overflow: hidden` 会把播放位置的指示点裁成一条，改成 `overflow: visible`。
- 按压缩放全部去掉（含 Artplayer 图标自带的 `scale(.8)`）：手机上点一下按钮整排缩一下，观感很差。

### 手机布局怎么落的（`styles/phone.css`）

| 位置 | 手机做法 |
| --- | --- |
| 顶栏 | 高 52px + `--inset-top`；左侧汉堡按钮开抽屉，搜索框吃剩余宽度，更新检查收成 34px 图标态 |
| 导航 | 整页抽屉：宽 `min(86vw, 340px)`，遮罩点击关闭、右上角 ×、选中后自动收起；**按住往左滑跟手收起**（`lib/swipe.ts`），完整文字，不退化成图标条 |
| 海报墙 | `repeat(3, minmax(0,1fr))`，手机竖屏只放得下 3 列；卡片按下缩到 0.975 给反馈 |
| 分类 / 排序 | 胶囊换行，不再横向滚动藏内容 |
| 详情页 | 全屏背板 + 叠层海报（见下节），顶栏在详情页直接不渲染 |
| 直播页 | 分组胶囊换行，频道 2 列 |
| 设置页 | 订阅条目换行，按钮落到第二行右对齐；键盘快捷键那行（`.kv-keys`）隐藏 |
| 分页容器 | `.page` padding `14 / 12 / 34`，底部给手势条留位 |

### 详情页（参照豆瓣 / 爱奇艺手机版）

- **顶部不留顶栏**：`App.tsx` 里 `/detail` 不渲染 `TopBar`，背板从状态栏底下开始铺满整屏，
  返回键是**固定在**左上角的 34px 半透明圆形按钮（`position: fixed`，`--inset-top + 8px`），
  页面往下滚它不跟着跑；顶上再压一层 `.app-detail::after` 的固定渐变（高度 `--inset-top + 26px`），
  否则滚起来片名会钻到状态栏图标底下，糊成一团。
- **背板 + 叠层海报**：`.detail-bg` 铺满宽度、高 360px，`.detail-page::before` 用渐变收进页面底色
  （不然正文压在花画面上看不清）；海报 96×144 压在背板下沿，标题/副信息/评分贴在海报右边。
- **一行副信息**：`年份 · 地区 · 类型 · 片长`，放不下就两行截断；更新状态（TC / 第22集）做成小胶囊跟在后面。
- **评分**：豆瓣 / 烂番茄做成小胶囊横排（分数 + 星级 + 来源），没有豆瓣时才退到「站点评分」。
- **演职员**：默认两行截断，超过 6 人给「全部演职员」展开；站点给的逗号名直接换成 ` / `，不再糊成一坨。
- **简介**：折叠 4 行 + 「展开全部」，行高 1.68。
- **底部常驻操作条**：`立即播放 / 继续播放 · 第N集` 整行主按钮 + 收藏 / 短评两个图标按钮，
  半透明毛玻璃 + 上边框，页面底部留 `96px + --inset-bottom` 不被盖住。

### 播放页浮层

选集、换片源、弹幕设置都从「右侧面板 / 浮空卡片」改成**底部抽屉**（圆角 16px、带顶部小把手、
`max-height 62vh / 72vh`）：手机上看得到后面在放什么，也不会把画面中间挡死。
下滑关闭只认顶部那条把手（`.sheet-grab`），内容区的滚动、滑杆不受影响。

### 关于「左边缘右滑开抽屉」

试过，做不了：安卓全面屏手势把屏幕左右边缘都归系统（左侧边缘 = 返回），
WebView 在边缘那十几像素收不到 `touchstart`，实机一划就是直接退出应用。
所以抽屉只保留**往左滑收起**，打开靠左上角汉堡按钮 / 系统返回键。

### 返回键（Android 15+ 的坑，已解决）

手机上按返回键必须是「先关抽屉 → 再关浮层 → 再退一层页面 → 最后才退出应用」。
走了不少弯路，结论写在这儿，别再踩：

- `@capacitor/app` 的 `backButton` 事件在这套 Android 17 / targetSdk 36 上**根本不触发**，
  logcat 里连 `backButton` 都不会出现，只有 `No listeners found for event pause/appStateChange`。
- 在 `MainActivity` 里 `@Override onBackPressed()` 也**收不到**；用
  `getOnBackInvokedDispatcher().registerOnBackInvokedCallback(...)` 注册同样收不到。
- 真正接住返回键的是 **androidx 的 `OnBackPressedDispatcher`**（Capacitor 8 / AppCompat 已经把返回键
  接管到这儿，最后注册的回调优先）：

  ```java
  getOnBackPressedDispatcher().addCallback(this,
      new androidx.activity.OnBackPressedCallback(true) {
          @Override public void handleOnBackPressed() { handleBack(); }
      });
  ```

- `handleBack()` 只做一件事：把决定权交给网页——
  `evaluateJavascript("(window.__mxBack && window.__mxBack()) || '0'")`，
  网页返回 `"1"` 表示它处理掉了（关抽屉 / 关底部抽屉 / 退一层路由），返回 `"0"` 才 `finish()`。
- 网页侧 `App.tsx` 里挂 `window.__mxBack`：先 `dispatchEvent(new CustomEvent('mx:back', { cancelable: true }))`
  让当前页（播放页）有机会 `preventDefault()` 关掉自己的浮层，再依次看抽屉开没开、`history.state.idx > 0`。
- 顺手把 `AndroidManifest.xml` 里试过的 `android:enableOnBackInvokedCallback="false"` 删了，不用它。
- 从外部深链直接进 `#/play/...` / `#/detail/...` 时 history 里没有上一页，这种情况退到首页，
  而不是把应用关掉。

### 横屏（`@media (orientation: landscape) and (max-height: 560px)`）

手机横屏约 821×369 CSS，竖屏那套「三列大卡 + 52px 顶栏 + 全宽底部抽屉」在这么矮的高度里会挤成一团，
所以横屏单独收一遍（只有详情页改成了真两栏，其余只改尺寸）：

| 位置 | 竖屏 | 横屏 |
| --- | --- | --- |
| 顶栏 | 52px | 42px，搜索框 30px |
| 海报墙 | 固定 3 列 | `auto-fill minmax(96px, 1fr)`，821px 里约 7–8 列 |
| 分类 / 排序 | 两行、胶囊 32px | 一行、胶囊 28px、隐藏「排序」二字 |
| 侧栏（抽屉） | 340 宽、行高 46、底部脚注 | 300 宽、行高 38、脚注让位（369 高塞不下） |
| 详情页 | 竖排、背板 360px 高 | 两栏：左海报 116（跨两行）+ 右标题/演职员/简介/选集；背板铺满高 0.5 + 横向渐变，底部条压到 76px 内 |
| 选集抽屉 | 全宽底抽屉 | 居中 520 宽卡片 |
| 弹幕设置 | 全宽底抽屉 | 右侧 322px 浮层、上下各留 8px、五条滑杆一屏看完 |
| 控制条 | 46px、选集只留图标 | 40px、图标 20px、选集把文字放回来、左右各 16px |
| 加载 / 报错卡片 | `min(430px, 88vw)` | 430px / 70vw，不再顶满屏宽 |

横屏的弹幕位置单独说一句：弹幕层原来是写死的 `top: 56px`，在 369px 高的横屏里等于往下压了 15%，
所以看起来「贴在下半屏」。现在改成百分比 + 可调（见下）。

### 横屏的挖孔避让（`--cut-*`）

小米 15 的挖孔在**自然方向顶部中间**，竖屏时只是顶上一条 43px；横屏之后它变成屏幕**左（或右）侧
一条 43px 的竖条**，哪一侧取决于往哪边转：

| 屏幕旋转 | `screen.orientation.angle` | 挖孔位置 | `--cut-left` / `--cut-right` |
| --- | --- | --- | --- |
| `user_rotation=1` | 90 | 左 | 43px / 0 |
| `user_rotation=3` | 270 | 右 | 0 / 43px |

系统是 edge-to-edge（WebView 铺到屏幕最边上），所以这一条会直接压住界面。原来的 `--inset-*`
有两个问题：一是竖屏语义（top），二是播放页沉浸全屏时被清零。所以 `MainActivity` 额外把
**displayCutout 单独**推一套 `--cut-top/right/bottom/left`，它不受沉浸影响。

用到它的地方（都在横屏媒体查询里）：

- `.topbar` —— 汉堡按钮 / 下载按钮的左右内边距
- `.page` / `.cat-bar` / `.detail-page` / `.detail-bar` —— 内容区与底栏的左右留白
- `.player-top` / `.art-controls` —— 播放页返回键与控制条两端（沉浸下也生效，这条最关键）
- `.detail-page > .back-link` —— 详情页返回键
- `.sidebar` —— 抽屉面板宽度与左内边距（挖孔在左时整块右移）
- `.dmx-panel` —— 弹幕设置卡的右侧偏移

竖屏时 `--cut-left/right` 恒为 0，所以这些写的都是 `calc(原值 + var(--cut-*))`，不影响竖屏。

### 弹幕位置与显示区域（设置 → 弹幕设置 → 外观）

- **显示区域**：10%–100%（原来最低 25%）。数值是「弹幕层高度」占画面的比例，乘 0.74 之后落成实际高度。
- **垂直位置**：0%–40%，默认 8%，是弹幕层顶边距画面顶部的百分比。
  竖屏 8% ≈ 原来那 56px；横屏同一个 8% 只等于 30px，所以横屏天然更靠上，还嫌低就往 0–4% 调。
- 轨道数按弹幕层实际高度算（`Math.max(1, floor(h/laneH))`），不再硬塞 3 条——
  显示区域调到 10% 时一屏就 1–2 条，不会出现「第 3 条整条落在层外被裁掉」。


## 弹幕从哪来
手机自己不跑弹幕服务（没有 Node 主进程），弹幕走家里 PC 上那套 danmu-api：

1. PC 上的 MovieSMX 启动时会拉起 `resources/danmu/danmu-api/danmu_api/server.js`，监听 `127.0.0.1:9321`（只绑回环）。
2. 为了让手机能取到，在 PC 上用 netsh 把局域网 9322 转到本机 9321：

   ```bat
   netsh interface portproxy add v4tov4 listenport=9322 listenaddress=0.0.0.0 connectport=9321 connectaddress=127.0.0.1
   ```

   同时放行入站 9322（防火墙 `MovieSMX 弹幕服务（任意网络 9322）`）。
3. 手机侧 `src/native/danmaku.ts` 直接 `fetch http://<PC-IP>:9322/api/v2/...`，逻辑和桌面版 `src/main/danmaku.ts` 一致（自动匹配、同名条目并查、手动指定记在 localStorage）；
4. 地址在「设置 → 弹幕服务」里改，默认 `http://192.168.31.144:9322`；路由器重新分配 IP 之后在这儿改一下就行，旁边有「测试」按钮直接试连通。

> **别动 danmu-api 的监听地址**（`server-listen-util.js` 里的 `127.0.0.1`）：MovieSMX 桌面版启动时会把它还原回去，
> 改了也白改。让它继续绑回环、由 PC 侧 portproxy 对外，平板版就是在这上面绕过弯路的。

### 弹幕太少时跨站补齐

danmu-api 搜一集的时候会同时给出 B站 / 爱奇艺 / 腾讯 / 360 / 人人 / aiyifan / animeko / 弹弹play 等站的同名条目。手机这边的取数规则：

- **先等第一个有内容的源**，够 500 条就直接用（热门片这一步就结束了，不用陪慢站等）。
- 不到 500 条就把其它站的**同一季同一集**都拉过来，按时间轴合并去重（0.5 秒 + 文字相同算同一条），弹幕才不至于冷清。
- 只收「同一季」：季号不同直接排除，季号相同再比剧名主干（容一个字的译名差，比如「哥谭镇 第一季」能并进「哥谭 第一季」，「哥谭 第二季」「哥谭骑士」不会串进来）。
- 控制条那行字会写清来源：单源是「（来源为 B站）」，合并了多站就是「（来源为 B站 + 爱奇艺 等 4 个站）」。
- 首次请求要走上游，冷门集可能要几秒；danmu-api 有 12 小时缓存，同一集再看基本是秒开。

弹幕必须和 PC 在同一个 Wi-Fi 下、PC 开着 MovieSMX 才有；PC 没开机时播放页那行字会写"连不上弹幕服务"。

## 当前进度（v1.0.2）

已完成：首页海报墙、分类、详情页、聚合搜索、多片源列表、播放页、HLS 播放、
自动换源、继续观看、收藏、设置里的订阅管理、启动自动检查新版本、
漫威 / DC 分类与内置封面池、播放器控制条与桌面版对齐、弹幕接入（含控制条统计与手动搜弹幕）。

手机端布局已重做并装机验证：抽屉导航（左滑收起）、3 列海报墙、详情页竖排（固定返回键 + 顶部压暗）、
播放页控制条重排、播放页浮层改底部抽屉、沉浸全屏修黑边、
设置 / 直播 / 继续观看 / 收藏 / 豆瓣 / 选集抽屉 / 弹幕设置面板逐页核对；
返回键接上 androidx `OnBackPressedDispatcher`，能逐层关浮层、退页面，最后才退出应用；
搜索页空态会列「最近搜索」（localStorage 存最近 8 条，可一键清空）。

横屏整套：详情页两栏、侧栏压缩、弹幕设置收到右侧窄卡、海报墙 7 列、挖孔左右避让；
弹幕「垂直位置」可调（0–40%），显示区域下限降到 10%。

未做：豆瓣登录与评分同步、电视直播真正点开播放的回归、搜索页真机键盘输入流程、
屏幕常亮。

v1.0.1：App 内更新闭环（多线路 + 断点续传、前台服务保后台下完、通知栏与 App 内双进度、
FileProvider 装包与「允许安装未知应用」引导、杀进程重开还能从浮条接着装）、
侧栏 logo 与设置页项目主页统一指向手机版仓库。

v1.0.2：顶栏改成「搜索框 + 右端版本/更新胶囊」（`.upd-chip`，绿色已为最新、橙色有更新），
搜索框不再吃满整行；侧边栏竖屏 340→286、横屏 300→268。
