← 返回 [plan.md](../plan.md)

# 01. 架构

## 1. 进程与预加载桥

| 入口 | 职责 |
|---|---|
| [主进程](../src/main/main.ts) | 窗口、协议、授权、文件 IO 和后台任务。目录快照交给工作线程，索引与部分缩略图任务交给独立工作进程。 |
| [预加载脚本](../src/main/preload.ts) | 在隔离上下文中通过 `contextBridge` 向当前渲染进程暴露 `window.whale`。 |
| [渲染层](../src/renderer/containers/Root.tsx) | React 组件、状态、视角和操作编排，通过桥请求受控能力。 |
| [扩展](../src/extensions/) | 在沙箱 iframe 中运行，通过宿主收发消息，见[扩展系统](./07-extensions.md)。 |
| [共享层](../src/shared/) | 进程间共用的类型与纯逻辑。仅前端使用的逻辑放在 [domain](../src/renderer/domain/)。 |

## 2. 元数据目录 `.whale/`

按需创建。备份或迁移文件库时保留各级目录内的 `.whale/`。应用偏好和待恢复操作另存在本机用户数据目录。

| 范围 | 文件与用途 |
|---|---|
| 当前目录 | [`wsm.json`](./03-tagging.md) 保存目录自身的设置和元数据。`wsd.json` 按文件名聚合标签、描述、颜色及身份等信息。 |
| 位置根 | `wtaglib.json` 标签库、`wrel.json` 语义关系、[`index.db`](./04-search-index.md) 搜索索引、`_migration-state.json` 迁移标记。 |
| 缓存与修订 | [`index-recursive/`](./08-data-depth.md) 递归列表、[`thumbs/`、`wst.jpg`、`wsb.jpg`](./06-thumbnails.md) 缩略图与背景、[`revisions/`](./07-extensions.md) 编辑修订。 |
| 共享 | [`wss.json` 与 `messages/`](./22-win-share.md) 保存共享说明和留言。 |

## 3. 自定义协议

- [`whale-file`](../src/main/protocol/whale-file.ts) 按访问权限提供文件流，支持 Range 请求。
- [`whale-extension`](../src/main/protocol/whale-extension.ts) 提供扩展资源。两者的特权在 [app ready 前登记](../src/main/protocol/privileged-schemes.ts)。

## 4. 主进程入口

[main.ts](../src/main/main.ts) 固定用户数据目录并申请单实例锁。只有持锁实例进入启动流程。

1. 初始化已知位置和旧说明恢复，保护应用数据目录，加载[元数据重试队列](../src/main/services/metadata-retry-store.ts)，再注册 IPC。
2. 设置协议、[权限策略](../src/main/permissions.ts)和 CSP，建立主窗口。位置恢复后按权限检查未完成的迁移。
3. 关闭时请求渲染层提交编辑器、集合和配置，等待回执有 8 秒兜底。未保存的重试任务与跨卷源文件清理分别处理，详见[恢复和退出](./02-file-io.md)。

## 5. 渲染层桥

[IPC 契约](../src/shared/ipc-types.ts)定义通道和参数，[预加载](../src/main/preload.ts)逐项暴露方法和事件订阅，[前端代理](../src/renderer/services/ipc-api.ts)供组件调用。新增能力时同步检查主进程处理器、参数校验和[边界测试](../src/main/ipc/boundary-guards.test.ts)。

## 6. 状态管理

[configureStore](../src/renderer/store/configureStore.ts) 持久化位置、设置、标签库、工作流、最近访问、保存的搜索与扩展偏好。扩展注册表在启动时重新加载。配置读写通过异步 IPC，恢复失败会暂停保存。

[Root](../src/renderer/containers/Root.tsx) 组合位置、目录、操作、索引、标签、智能集合和扩展等 Provider。常规视角共用[目录数据源](./08-data-depth.md)，共享工作台按位置角色显示。

[SmartCollectionProvider](../src/renderer/hooks/SmartCollectionContext.tsx) 在内存中保留当前会话的绑定，从状态树读取最新展示偏好。侧栏按需加载[集合窗口](../src/renderer/components/collection/CollectionDialog.tsx)，列表和画廊共用查询结果。关闭时释放结果、选区与游标。[集合定义和待处理记录](./04-search-index.md#smart-collections)分别随 `savedsearches` 持久化。重启后由用户核对并发起重试。

智能集合和普通目录的标签改动按[文件路径排队](../src/renderer/hooks/TagMetaContextProvider.tsx)。集合编辑先[持久化](../src/renderer/components/collection/useCollectionTags.ts)操作编号、路径与文件标识。[主进程](../src/main/collection-journal.ts)核对磁盘记录，随标签原子保存提交摘要，再按目录保存进度和最终回执。重启时先在后台按[隔离与还原意图](../src/main/collection-move-intent.ts)核对中断的移动，再[清理](../src/main/collection-receipt-cleanup.ts)与移动无关且可核实归属的临时回执。加载配置时先[合并回执](../src/renderer/store/collection-journal.ts)，位置注册后再[自动核对](../src/renderer/hooks/useCollectionRecoveryCheck.ts)有凭据的提交并刷新索引。没有凭据的旧项由用户[逐项核对](../src/renderer/components/collection/CollectionTagFeedbackLegacy.tsx)。正常关闭窗口时仍会[等待在途操作](../src/renderer/services/collection-save-flush.ts)，详见[持久化与强退恢复](./02-file-io.md#collection-receipt)。在设置中发起的[临时回执核对](../src/main/collection-receipt-review.ts)由主进程串行处理，隔离、还原及中断后选择保留位置均不会更新标签或恢复记录。

## 7. 安全边界

保持渲染层隔离、禁用 Node 集成并启用沙箱。主进程负责校验调用、真实路径、可写性及保护目录。协议、外部链接、MCP 和 Windows 共享各自的边界见[安全模型](./13-security.md)。

## 8. 构建与打包

[开发命令](../README.md#development)由 [package.json](../package.json) 编排。主进程与渲染层使用 [Webpack 配置](../.erb/configs/)，扩展由[独立脚本](../scripts/build-extensions.js)构建。开发时扩展修改后等待构建完成，再用 `Ctrl+R` 重载已打开的页面。生产产物位于 `release/app/dist/`，打包验证见 [Windows 打包](./14-packaging.md)。

## 9. 扩展初始化错误上报

扩展 `index.ts` 的顶层与初始化代码应包 try/catch，把 `applyLocale()`、DOM 引用、首屏渲染等同步异常经 `window.whaleExt.postMessage({ type: 'error', path, message })` 发给宿主；`ExtensionHost` 接收后记录 `console.error` 并显示 toast，避免白屏无解释。

`extension-api.js` 已捕获 `onMessage` / `onLocale` handler 内异常，但覆盖不到模块顶层和初始化阶段。消息字段与宿主处理见 [docs/07 §1](./07-extensions.md)。

## 10. 测试命令

| 命令 | 执行范围 |
|---|---|
| `npm run check` | 依次执行 ESLint 和 `npm test`。 |
| `npm run type-check` | 检查 [Node](../tsconfig.node.json) 与 [Web](../tsconfig.web.json) 两个项目。 |
| `npm test` | `pretest` 先运行类型检查，然后由 [runner](../scripts/run-tests.cjs) 发现 `src/` 和 `scripts/` 中的 `*.test.ts(x)`，检查原生模块 ABI 后通过 Electron 执行。 |
| `npm run test:serial` | 直接串行运行测试，单独调用时不会触发 `pretest`。 |

测试文件按仓库相对路径传给 Electron。Windows 下，运行器将包含程序名、参数和引号的命令限制在 32,000 个 UTF-16 码元内。超出时按原顺序分批，每批内并行，批次间共享 30 分钟上限。任一批的测试失败都会使本轮失败。见[运行器回归测试](../scripts/run-tests.test.ts)。

默认并发为 `min(8, ceil(cpu/2))`。整轮测试连续 4 分钟无输出时，运行器结束进程树并串行重试。可用 `WHALE_TEST_CONCURRENCY` 和 `WHALE_TEST_STALL_MS` 调整。Windows [CI](../.github/workflows/ci.yml) 另跑生产构建，运行时审计仅报告。

## 11. 设置面板

[设置入口](../src/renderer/components/SettingsDialogProvider.tsx)管理分类和快捷键。F1 打开[教程](./10-ui.md#tutorial)，支持创建和更新示例库、核对旧说明及重置上手提示。

## 12. 视角与布局

[目录数据](./08-data-depth.md)与 UI 状态分开订阅。[MainLayout](../src/renderer/containers/MainLayout.tsx) 控制窄窗口下的位置与目录树布局，[ViewSwitcher](../src/renderer/components/file-list-header/ViewSwitcher.tsx) 按可用空间和位置角色提供视角。

## 13. 结构约束与实现注意事项

> 模块细节见：索引生命周期 → [docs/04 §10](./04-search-index.md)；扩展宿主 → [docs/07 §9](./07-extensions.md)；读侧边界 → [docs/13 §10](./13-security.md)；迁移时序与 persist 链路 → [docs/09 §24](./09-known-issues.md) / [docs/02 §10](./02-file-io.md)。

**主进程结构**

- `src/main/ipc/` 按域持有 handler，[index.ts](../src/main/ipc/index.ts) 只负责 `registerIpcHandlers(appDeps)`；所有 `ipcMain.handle` / `ipcMain.on` 都经它注册。[ipc/app.ts](../src/main/ipc/app.ts) 处理版本、更新与关窗握手，窗口生命周期仍归 main.ts。业务读写放在 [src/main/services/](../src/main/services/)，供桌面 IPC 与 MCP 共用。
- **测试坑**:`ipc.test.ts` 清理 require.cache 时要同时覆盖 `./ipc`、各域模块，以及加载时读取 Electron stub 的 `./executable-launch` 和 `./services/fs-write`；只清入口会留下旧 stub。**路径坑**:webpack 把主进程统一打到 `dist/main/`，源码 `ipc/` 的层级不会保留；`readHeicWasm`（`heicWasmPathFor(__dirname)`）与 `loadExtensionRegistry` 都从 `__dirname/..` 解析，分别指向 `extensions/heic-viewer/libheif.wasm` 与 `extensions/registry.json`。
- 缩略图无 drawio / excalidraw kind 分支(`thumbnail.ts` 不处理这两类),`.drawio` / `.excalidraw` 在列表里走 `FileTypeIcon` 的品牌图标,不生成缩略图。
- index / thumb 两个 worker host 的 reqId 关联 / spawn 生命周期同构,公共层在 [worker-protocol.ts](../src/main/worker-protocol.ts)(newRequest / completeRequest / failRequest / rejectAllPending);spawn / 传输层各写一遍:两者都以 `utilityProcess.fork` 启动各自的入口(`index-worker.ts` / `thumb-worker.ts`,入口路径分别由 [index-worker-spawn.ts](../src/main/index-worker-spawn.ts) / [thumb-worker-spawn.ts](../src/main/thumb-worker-spawn.ts) 解析)。
- 桌面平铺快照与目录树使用 [directory-worker-host.ts](../src/main/directory-worker-host.ts) 管理的单个 Node 工作线程。注册文件读取处理器时预热，空闲 60 秒释放，下次请求重新启动。每个请求有独立编号和进度回调，完成后移除。线程异常退出时主进程重新检查位置权限，整批重读替换未完成的流。正常读盘错误直接返回给调用方。目录线程不加载索引或缩略图模块。

## 14. 崩溃与恢复

崩溃处理同时覆盖渲染进程异常退出与主进程未捕获异常，并提供可见的恢复入口和脱敏日志。策略在 [crash-guard.ts](../src/main/crash-guard.ts)（纯函数，不依赖 Electron），接线在 [main.ts](../src/main/main.ts)。

**渲染进程崩溃**

- [main.ts](../src/main/main.ts) 的 `attachRendererCrashGuard` 监听 `webContents.on('render-process-gone')`;`reason === 'clean-exit'` 是正常关窗(退出流程里的 `destroy()` 也会走到),**不 reload**,否则会把正在关闭的窗口复活。
- 其余原因(GPU 崩溃 / renderer OOM / 被外部杀掉)走 `planReload`:60 秒窗口内最多自动 reload 2 次(`MAX_AUTO_RELOADS` / `RELOAD_WINDOW_MS`);距上次 reload 超过窗口则预算重置(一周崩一次仍能自愈)。
- 预算用尽后弹 `Restart interface / Quit` 原生对话框:`Restart` 重置预算并 reload,`Quit` 走 `app.quit()`;窗口已销毁或弹窗本身抛错时直接退出,不再尝试 reload(避免 reload 一个不存在的窗口)。

**崩溃日志**

- 每次崩溃追加一条完整记录到 `<userData>/crash.log`:`[ISO 时间] renderer|main crash: <详情>`;主进程 stack 与 renderer 上报都先过 `sanitizeErrorDetail`(控制字符清洗、4000 字截断、原生与正斜杠 home 路径替换为 `~`),保留诊断堆栈但不泄露账号路径。`appendCrashLog` 首次写入时创建目录(`mkdirSync(recursive)`),追加会使活动文件超过 1 MiB 时先轮换为唯一 `crash.log.1` 备份;单条记录不截断,rotation/stat/备份失败会警告并继续保留当前记录。POSIX 上先打开 fd、写前 `fchmodSync(fd, 0o600)` 再追加,修正历史宽权限文件。
- 日志写入是 best-effort:目录不可写 / 磁盘满 / chmod 失败时只吞掉异常,不阻断 reload 或退出——崩溃处理路径自己再抛异常会把一次崩溃变成"无响应进程";chmod 失败时本次敏感内容不会追加。

**主进程未捕获异常**

- `process.on('uncaughtException')` → `handleFatalError`:先 `console.error`,再尽力写 `crash.log`,再 `dialog.showErrorBox`,最后 `app.exit(1)`。
- 三步各自 try/catch:用户数据目录不可用(未 ready)、窗口服务器已消失时,仍然必须退出——否则半死进程会一直占着单实例锁,用户重开也起不来。
- `unhandledRejection` 维持原行为:只记日志、不退出(第三方异步回调里的误伤不应终止整个应用)。

**渲染层启动失败与全局错误**

- React 错误边界只覆盖 root 之下的渲染错误。[boot-guard.ts](../src/renderer/services/boot-guard.ts) 在 `createRoot` 之前安装全局 `error` / `unhandledrejection` 监听与启动看门狗:`Root` 渲染期抛错、`PersistGate` 卡在 rehydrate、React 之外的异步错误,都会被捕获并上报。
- 边界说明:bundle 自身的静态 `import` 在 `index.tsx` 执行之前就会求值,那一层的抛错这层兜底覆盖不到(要覆盖得在 HTML 里内联脚本,当前未做)。
- 就绪前(以 `BootReady` 的 effect 调用 `markReady` 为准)发生错误、或 15 秒内始终未就绪(`BOOT_WATCHDOG_MS`),会在 `#root` 上覆盖一层纯 DOM 的恢复界面——inline style,不依赖 React / MUI / i18n / theme,因为出错的可能正是其中任意一个——显示原因与 `Reload / 重载` 按钮;`markReady` 只取消启动看门狗,已显示的恢复覆盖层不会因此移除。就绪之后的错误只上报,不遮挡界面。
- 上报经 preload 的 `reportRendererError` → IPC `app:report-renderer-error` → 主进程 `sanitizeErrorDetail`(任意类型转字符串、逐行保留、去控制字符、上限 4000 字符)写入同一个 `crash.log`。渲染层用滑动窗口限制每分钟最多 20 条(`MAX_REPORTS_PER_MINUTE`),防止错误循环把日志撑爆。错误边界 `componentDidCatch` 也走这条通道,附带 component stack。

**测试**

- [crash-guard.test.ts](../src/main/crash-guard.test.ts) 覆盖 reload 预算递增 / 窗口边界（恰好 60 秒仍算窗口内）/ 超窗重置 / `clean-exit` 不动作、日志格式与追加、小阈值轮换与唯一备份、恰好阈值不轮换、rotation 失败仍保留当前记录并警告、POSIX 写前 0600 与 chmod 失败不追加、致命路径的调用顺序（`log → append → box → exit`）、日志与弹窗同时失败时仍然 `exit(1)`、`sanitizeErrorDetail` 的类型归一 / 控制字符 / 截断与主进程 detail/summary 脱敏。
- [boot-guard.test.ts](../src/renderer/services/boot-guard.test.ts) 覆盖错误详情归一、滑动窗口限流与窗口回填、覆盖层的标题/详情/Reload/幂等与移除、`error` 与 `unhandledrejection` 的就绪前上报+遮罩、`markReady` 后只上报不遮罩、看门狗超时触发、就绪后不触发、`dispose` 后静默。
- [main.test.ts](../src/main/main.test.ts):权限只绑定当前主窗口与预期顶层/frame origin;主界面剪贴板写、image-viewer fullscreen 放行,其余及异常 fail closed。
