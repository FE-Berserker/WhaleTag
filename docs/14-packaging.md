← 返回 [plan.md](../plan.md)

# 14. Windows 打包与验收

## 1. 生成产物

从仓库根目录运行。首次安装和 Electron 升级后的准备见 [README](../README.md#development)。关闭正在运行的测试版和打包进程，确保输出目录可写。

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run package:win -- --dir
```

- 快速验收用上面的命令。它生成 `release/build/win-unpacked/WhaleTag.exe`，跳过安装器。
- 需要 x64 NSIS 安装器时执行 `npm run package:win`。检查 `release/build/` 下的安装包和更新清单，见[发布核对](./18-auto-update.md)。
- 两条命令都会先执行 `npm run build`，再按 [builder.json](../resources/builder.json)打包。仅运行 `npm start` 使用本地 Electron 加载已有 `dist`，不能验证 ASAR 和安装包。

## 2. 下载和离线环境

- 配置使用 `node_modules/electron/dist`。缺失时可运行 `node node_modules/electron/install.js`，核对 `dist/version` 与项目依赖版本。网络受限时，按本地环境为这次安装设置 `ELECTRON_MIRROR`，例如 `https://npmmirror.com/mirrors/electron/`。
- 当前构建工具使用 `nsis-resources-3.4.1.7z`。先核对锁定版本对应的资源，再将 `ELECTRON_BUILDER_NSIS_RESOURCES_DIR` 指向**已解压目录**，例如下方路径。在线构建无需设置。
- NSIS 编译器、资源与可执行文件编辑工具分别缓存。检查 `%LOCALAPPDATA%/electron-builder/Cache` 和具体下载报错，不能假定另一台机器已有缓存。

```powershell
$env:ELECTRON_BUILDER_NSIS_RESOURCES_DIR = (Resolve-Path './tools/nsis-resources-3.4.1').Path
npm run package:win
```

## 3. 验收入口

先确认待测对象。`npm run dev` 会覆盖开发产物，验证生产版本前需重新构建。以下命令本身不会重新打包。

| 待测对象 | 命令 | 检查范围 |
|---|---|---|
| `win-unpacked` | `node scripts/packaged-smoke.js` | 主进程、工作进程和原生依赖 |
| `win-unpacked` | `node scripts/packaged-gui-smoke.js` | 实际窗口与基本交互 |
| `win-unpacked` | `npm run test:gui`、`npm run test:visual:packaged` | [界面回归与视觉巡检](../scripts/packaged-gui-regression.js) |
| `win-unpacked` | `node scripts/packaged-drawio-smoke.js`、`node scripts/packaged-excalidraw-smoke.js` | 两种图表编辑器及 Mermaid |
| 本地生产 `dist` | `npm run test:gui:current`、`npm run test:visual` | 复用当前构建，不经过打包程序 |
| 本地生产 `dist` | `npm run test:gui:drop`、`npm run test:gui:kg` | [拖放落点](../scripts/packaged-gui-drop-check.js)和[知识图谱](../scripts/knowledge-graph-gui-check.cjs) |
| 交互式 Windows 桌面 | `npm run test:gui:drop:explorer`、`node scripts/receipt-recycle-smoke.cjs` | 资源管理器拖入和回执文件回收站验证 |

[常规 CI](../.github/workflows/ci.yml)运行静态检查、全量测试和构建。手动触发的[打包工作流](../.github/workflows/packaged-smoke.yml)先生成 `--dir` 产物再执行对应冒烟。两者均不能替代实际安装、升级和卸载验证。

## 4. 常见失败

| 症状 | 核查顺序 |
|---|---|
| `EBUSY` 或 `app.asar` 被锁 | 先保存工作并退出占用该产物的应用，再确认文件句柄已释放。无需按进程名强制结束所有实例或清空构建目录。 |
| `NODE_MODULE_VERSION` 不匹配 | 清除 `ELECTRON_RUN_AS_NODE`，按项目 Electron 版本执行 `npx electron-rebuild -f -o better-sqlite3`。 |
| 卡在 NSIS 或 winCodeSign 下载 | 区分缺失的工具和资源，检查网络及缓存。编辑图标所需的工具与签名证书是两件事。 |
| 打包后出现 `DOMMatrix is not defined` | 核对 [PDF 与原生依赖加载](../src/main/lazy-native.ts)、canvas 和解包资源，重跑工作进程冒烟。 |
| 扩展全部加载失败 | 检查生产 HTML 的 CSP 属性引号与 [injectMetaCsp](../scripts/build-extensions.js)，用已打包应用实际打开文件。 |
| 更新下载返回 404 | 逐项比较发布附件名称和 `latest.yml` 中的路径，注意空格与连字符。 |

## 5. 文件白名单与解包

- [打包配置](../resources/builder.json)包括 `dist/**/*` 和应用清单，排除 source map、扩展构建暂存目录及未列入白名单的运行时依赖。保留英语、简体中文、繁体中文、日语和韩语的 Electron 语言资源。
- 添加外部依赖时，同时核对主进程 Webpack 配置、[动态加载器](../src/main/lazy-native.ts)、`files` 与 `asarUnpack`。原生模块的传递依赖、二进制和运行时读取的数据文件均要核对。
- 核心检查项包括 SQLite、Sharp 及平台包、FFmpeg、canvas、PDF 字体和 CMap、文本编码与 EXIF 解析。Windows 目录属性模块由[独立脚本](../scripts/build-directory-native.cjs)构建并解包。
- 图表编辑器使用随包发布的离线资源。更新过滤规则后实际打开模板、插入图形并验证保存和重开。

## 6. 版本与发布

[根清单](../package.json)和[应用清单](../release/app/package.json)保持同一版本。发布时同步维护[中英文更新日志](../CHANGELOG.md)，发布附件规则见[自动更新](./18-auto-update.md)。

## 7. Electron 升级核对

1. 核对锁文件与本地 Electron 版本，重建原生依赖，检查沙箱预加载、剪贴板和 MCP 凭据存储接口。
2. 运行 `npm run check`，用开发模式确认启动，再构建 Windows 产物并执行上面的验收。
3. 核对升级前的用户配置、旧库读取、原生文件协议、预览和可选服务。其他平台分别在对应系统验证。
