← 返回 [plan.md](../plan.md)

# 16 · macOS / Linux 跨平台打包可行性

> 跨平台(macOS / Linux)打包可行性评估,覆盖 `src/main` + `src/shared` 的平台相关代码、`resources/builder.json`、webpack 配置、原生模块。
>
> ⚠️ **文档定位**:同 [docs/15](./15-perf-audit.md),是 plan.md §D「文档维护约定」第 4 条的**经确认例外**——一份评估 + 可勾选追踪清单。每项完成后勾 `- [x]`、压成一两行并回写对应模块 doc;评估**不做**的移到文末「已接受的取舍」。
>
> **验证边界**:基于静态代码分析,**尚未实际在 mac / linux 上跑过** `package:mac` / `package:linux`(打包冒烟 workflow 只跑 Windows)。结论需一次冒烟构建验证。

---

## 总体结论:🟢 可行性高

源码本身基本就是跨平台的——几乎所有平台敏感路径都已有正确的 `win32` / `darwin` / `linux` 分支。真正的工作量在**构建配置 + 签名 + CI 矩阵**,不在应用代码。**无架构改动。**

---

## ✅ 已就绪、无需改(代码层面)

| 项 | 位置 | 状态 |
|---|---|---|
| ffmpeg | [thumbnail.ts](../src/main/thumbnail.ts) | `ffmpeg-static` 包自带各平台二进制,asarUnpack 已含(视频首帧缩略图) |
| shell-quote | [shell-quote.ts](../src/main/shell-quote.ts) | 路径引号按平台分:win32 cmd 双引号 + 内嵌 `"` 翻倍,POSIX 单引号 close-reopen |
| userData / 菜单 / 回收站 / reveal | [main.ts](../src/main/main.ts) / [menu.ts](../src/main/menu.ts) / [shell.ts](../src/main/ipc/shell.ts) | 三分支齐全;mac「关窗不退出」行为正确 |
| webpack externals | [.erb/configs/](../.erb/configs/) | [docs/14](./14-packaging.md) 的 pdfjs 子路径修是 OS 无关正则,无 `file:///C:/` 泄漏 |
| asarUnpack globs | [builder.json](../resources/builder.json) | `@img/**` / `@napi-rs/**` 覆盖 mac / linux prebuild 路径 |
| 原生模块 rebuild | better-sqlite3 / sharp / @napi-rs/canvas | electron-builder 26 打包时自动按 Electron ABI rebuild;`occt-import-js` 是 WASM 全便携 |

---

## 🔴 硬阻塞(仅影响 mac 公开分发)

### B-1. mac 代码签名 + 公证
- **现状**:[builder.json](../resources/builder.json) 无 `mac.identity` / `notarize` / `hardenedRuntime`。
- **影响**:未签名 `.dmg` 触发 Gatekeeper(「WhaleTag 已损坏 / 无法打开」),用户得右键→打开 或 `xattr -dr com.apple.quarantine`。
- **自用 / 内部分发**:可忍(带上手动步骤)。
- **公开发布**:需 Apple Developer ID 证书($99/年)+ `afterSign` 公证脚本(`CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`)。
- **Linux 无此问题**(AppImage 不强制签名)。

- [ ] 自用可跳过;公开发布时补签名 + 公证

---

## 🟠 需要改的代码(都不大)

### C-1. Linux 大小写敏感路径守卫过宽(安全相关)✅ 已解决
- 路径比较统一走 [path-fold.ts](../src/main/path-fold.ts) 的 `foldPath(p)`:`win32` / `darwin` 小写、linux 原样。[allowed-roots.ts](../src/main/allowed-roots.ts) 的全部路径比较位点与 [extension-protocol.ts](../src/main/extension-protocol.ts) 的 `isWithinRoot` 都用它——linux 上注册 `/home/u/Photos` 不会把 `/home/u/photos/...` 也放进写白名单。darwin 也折叠:mac 默认 APFS 大小写不敏感,折叠与精确比较结果一致,只在罕见的大小写敏感 mac 上略宽(可接受)。
- 渲染层不另写一份:[path-util.ts](../src/renderer/services/path-util.ts) 的 `isSameOrDescendant` 直接委托 [shared/path-fold.ts](../src/shared/path-fold.ts) 的 `isSameOrDescendantPath`(主进程包装的也是它),两侧不可能漂移;测试见 [path-fold.test.ts](../src/main/path-fold.test.ts)、[path-util.test.ts](../src/renderer/services/path-util.test.ts)。

### C-2. Linux 桌面环境 fallback 链 ✅ 已解决
- [desktop-linux.ts](../src/main/desktop-linux.ts) 把三处桌面知识收敛成可单测的「有序候选链」,调用方只负责执行与报错:**终端** `$TERMINAL` → `x-terminal-emulator` → `gnome-terminal` → `konsole` → `xfce4-terminal` → `tilix` → `kitty` → `alacritty` → `xterm`(`launchLinuxTerminal()` 逐个 spawn 并等待 `spawn` 事件——ENOENT 是异步到达的,不能看返回值;窗口用 `; exec bash` 保持打开);**reveal** D-Bus `org.freedesktop.FileManager1.ShowItems` → `nautilus --select` → `dolphin --select` → `xdg-open 父目录`;**打包** [fs-write.ts](../src/main/services/fs-write.ts) 的 POSIX 分支在 `zip` 报 ENOENT 时退回 `python3` + 内置 `zipfile`(唯一差异是空目录不入包)。
- 测试:[desktop-linux.test.ts](../src/main/desktop-linux.test.ts)(候选顺序与 argv 形状、跳过缺失终端、全失败时的错误清单、D-Bus URI 编码、跨目录相对路径映射)。

### C-3. 图标资源(构建)
- **现状**:[resources/](../resources/) 只有 `icon.ico` + png,无 `.icns`。[builder.json](../resources/builder.json) 顶层 `icon` 指向 `.ico`,mac / linux 会忽略各自原生图标需求,fallback 到 Electron 默认图标(能跑,只是丑,且 electron-builder 会 warning)。
- **修法**:用 `logo.svg` / `logo-512.png` 生成 `.icns`(推荐在 mac 上用 `iconutil`,比无人维护的 `png2icns` 可靠)并补 `mac.icon`。~1 小时。

- [ ] 生成 `.icns` + 补 `mac.icon`

### C-4. mac 架构(可选)
- **现状**:[package.json](../package.json) `package:mac` 未 pin arch,默认跟宿主(M1→arm64,Intel→x64)。
- **修法**:要 universal dmg 需 `mac.target: [{ target: "dmg", arch: ["x64", "arm64"] }]`,或 CI 分别出 arm64 / x64 两个 dmg。

- [ ] 按分发策略定 arch

### C-5. Linux 无递归目录监听(功能性)✅ 已解决
- Linux 的 `fs.watch { recursive: true }` 抛 `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`,此时切 **per-dir 递归监听**:启动遍历目录树逐目录 `fs.watch`,新目录出现补挂、删除 / 改名释放其下 watcher;`.whale` / `node_modules` / `.git` 不下降(自写回声 + inotify 预算),上限 4096 个 watcher(到顶警告一次)。没有引入 chokidar:省掉一个大依赖,POSIX 上语义等价;Windows / macOS 仍走 single recursive watcher。完整机制与 test seam 见 [docs/04](./04-search-index.md) §10。

---

## 🟢 零碎 / 纯装饰(可不改)

- [ ] [ipc-types.ts](../src/shared/ipc-types.ts):JSDoc 举例 Windows 路径,无运行时影响。
- [ ] [thumbnail.ts](../src/main/thumbnail.ts) 的 `loadFolderThumbnail`:EBUSY 重试循环在 mac / linux 是死代码(读取不会 EBUSY),无害。
- [ ] [webpack.config.renderer.prod.ts](../.erb/configs/) `favicon: icon.ico`:`.ico` 在 mac / linux Chromium 也认,纯风格问题,可换 `.png`。

---

## 📋 推进路径与工作量

| 步骤 | 工作量 | 必要性 |
|---|---|---|
| **CI 矩阵**:macos-latest(arm64 + x64)+ ubuntu-latest(x64)各跑 `package:{mac,linux}` | 配置活,半天 | **必须**(原生模块不能从 Windows 交叉编译,须在目标 OS 上 `npm install` + 打包) |
| 生成 `.icns` + 补 `mac.icon`(C-3) | 1-2 小时 | 想要正经图标就得做;否则 fallback Electron 图标 |
| mac 签名 + 公证(B-1) | 1 天(证书到手后)+ $99/年 | 仅公开分发需要 |
| 运行时前置文档(可选外部工具) | 文档 | 同 Windows 现状([docs/14](./14-packaging.md)),照搬一节 |

**最短可跑路径**(dev / 自用即达标,不用签名):加 `.icns`(C-3)+ 在 mac 和 linux 各跑一次 `package:mac` / `package:linux` 冒烟,验证无崩。

**注意**:打包前同样要 `unset ELECTRON_RUN_AS_NODE`([docs/14 坑3](./14-packaging.md)),env 残留与 OS 无关。

---

## ✅ 已接受的取舍

| 项 | 理由 |
|---|---|
| mac 不签名自用 | Gatekeeper 手动绕过可忍;公开分发再补(B-1) |
