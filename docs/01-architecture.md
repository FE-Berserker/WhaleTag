← 返回 [plan.md](../plan.md)

# 01. 架构

> 三进程模型、`window.whale` 桥、`.whale/` 元数据、安全模型、构建/打包与启动踩坑。

## 1. 三进程模型

```
┌────────────────────────────────────────────────────┐
│ MAIN 进程 (Node/Electron, src/main/)                │
│   - BrowserWindow、CSP、生命周期                     │
│   - 所有文件 IO(ipc/ 域模块 / sidecar.ts / thumbnail.ts) │
│   - 缩略图、索引、扩展转换                           │
│   - 注册 whale-extension:// + whale-file:// 协议    │
└────────────────────────────────────────────────────┘
                       ↕ ipcMain.handle / event.sender.send
┌────────────────────────────────────────────────────┐
│ PRELOAD (src/main/preload.ts)                       │
│   contextBridge.exposeInMainWorld('whale', whaleApi) │
│   ~100 个方法 + 事件订阅 + persist 同步通道         │
└────────────────────────────────────────────────────┘
                       ↕ window.whale.* + 推送
┌────────────────────────────────────────────────────┐
│ RENDERER (React/MUI, src/renderer/)                 │
│   - web target,webpack 5 多目标                     │
│   - Redux + redux-persist + i18next + react-window  │
│   - Path alias `-/*` → src/renderer/*              │
└────────────────────────────────────────────────────┘
                       ↕ postMessage + whale-extension:// 协议
┌────────────────────────────────────────────────────┐
│ 扩展 (src/extensions/<id>/) 沙箱 iframe            │
│   8 个内置扩展(viewer / editor)                      │
└────────────────────────────────────────────────────┘
```

**Shared 层** (`src/shared/`):纯逻辑 + 类型,与进程无关,可以直跑 node:test。共 18 个模块:ipc-types、whale-meta、smart-tags、tags、extension-types、extension-requests、lan-types、mcp-types、shell-types、shell-csp、path-fold、search-query、date-utils、dedupe-name、name-collator、recursive-limits、whale-file-url、ipc-contract.typecheck;视角 / 领域纯逻辑(kanban、calendar、mapique、tag-colors、recursive-entries、knowledge-graph、tagcloud、gantt、lunar、gcj02 等)在 `src/renderer/domain/`(见 §13)。

## 2. 元数据目录 `.whale/`

每个被管理的目录下建 `.whale/`,所有元数据文件走相对路径存储,便于整体迁移。

```
folder/
├── my-file.txt
└── .whale/
    ├── wsm.json                # 文件夹元数据(viewMode / entrySize / 颜色 / 视角)
    ├── wsd.json                # 目录级聚合 sidecar(keyed by basename,只存有标签的文件)
    ├── wtaglib.json            # per-location 标签库描述
    ├── index.db                # SQLite FTS5 索引(files + files_fts + fulltext_fts + exif_processed)
    ├── thumbs/                 # 单文件缩略图(256px JPEG)
    ├── wst.jpg                 # 文件夹缩略图
    ├── wsb.jpg                 # 文件夹背景(1024px)
    ├── revisions/              # 修订历史备份(<basename>/<ts>.<ext>)
    └── _migration-state.json   # 一次性数据迁移标志
```

## 3. 自定义协议

| 协议 | 用法 |
|---|---|
| `whale-extension://<ext-id>/...` | 沙箱扩展 iframe 资源;`registerSchemesAsPrivileged({standard, secure})` 在 `app.ready` **之前** 调用,否则 origin 是 opaque,`document.cookie` 抛 `SecurityError`。各扩展自己 meta CSP 治理,主进程 CSP **跳过** 该协议 |
| `whale-file://<encoded-path>` | 支持 Range 的流式文件服务,渲染层 `<video>` / `<audio>` / `<img>` 直接用;Node stream 经 Web Stream `pull()` 驱动,慢消费者下只有有界预读,不整份入队 |

## 4. 主进程入口

[src/main/main.ts](../src/main/main.ts) 的关键钩子:

- **`pinUserDataToProductName()`**:`app.whenReady()` **之前** 调 `app.setPath('userData', ...)` + `app.setName(...)`,强制 `userData` 落到 `%APPDATA%/WhaleTag/`。直接 `electron .` 不经 npm 时不调这条会让 `app.getPath('userData')` 退化为 `AppData/Roaming/Electron/`,跟打包应用分两套 userData,"无法保存"的错觉根因
- **单实例锁**:紧跟其后 `app.requestSingleInstanceLock()`;拿不到锁的第二个进程 `app.quit()` 且**不进入** `bootstrap()`,避免重复注册 IPC handler、并发写同一个 `index.db` / `wsd.json`、抢 MCP 端口;持锁实例收到 `second-instance` 就把窗口 `restore/show/focus`(窗口已销毁则重建)。锁文件在 `userData` 内,所以必须在 `pinUserDataToProductName()` 之后取
- **CSP**:`onHeadersReceived` 设 renderer CSP(`default-src 'self'; img-src 'self' https: http: data: blob: ...`;`whale-extension://` 响应跳过,见 §3)
- **whale-file 网关**:`protocol.handle('whale-file')` 经 `assertWithinAllowedRoot` 后从磁盘 Range 读;Range 逻辑抽到 `protocol-range.ts`(`createFileRangeResponse`)
- **冷启动惰性加载**:pdfjs-dist(~1MB+)与 ffmpeg-static **不在** main.ts 顶层 import——pdfjs 经 `nodeRequire`(`createRequire(__filename)`)在首次 PDF 缩略图 / 全文抽取时才 load([src/main/fulltext.ts](../src/main/fulltext.ts) 与 [src/main/thumb-render.ts](../src/main/thumb-render.ts) 的 `getPdfjs()`),ffmpeg-static 只为诊断日志惰性 `import()`([src/main/main.ts](../src/main/main.ts))。sharp / better-sqlite3 / @napi-rs/canvas 仍随 `./ipc` eager 加载(IPC handler 启动即要用)。

## 5. 渲染层桥

[src/main/preload.ts](../src/main/preload.ts) 暴露 `window.whale`:

- **所有 FS 操作** = `invoke('fs:*' | 'sidecar:*' | 'thumbnail:*' | ...)`
- **主进程 → 渲染层事件**:`index:progress` / `fs:dirChanged` / `window:maximizeChange` / `app:update-*` / `app:request-flush`,preload 各自暴露 `onX(cb)` 返回 unsubscribe。**均为固定通道,不泛化整桥**
- **redux-persist**:`persistRead/persistWrite/persistDelete` 异步 IPC(主进程 `writeFile(.tmp) + rename` + `datasync`;Chromium localStorage 异步 flush 在 OS 强杀 / 3s close-fallback 时会丢数据)。读失败上抛并暂停自动保存,写盘每会话保留一份 `.bak`;详见 [docs/02-file-io.md §8](./02-file-io.md)

## 6. 状态管理

**Redux + redux-persist**(不用 Toolkit,plain reducer)。`configureStore` 加载 7 个 slice:

- `locations` `settings` `taglibrary` `workflow` `recent` `savedsearches` `extensions`

**Context Providers**(挂在 [src/renderer/containers/Root.tsx](../src/renderer/containers/Root.tsx)):

```
CurrentLocation → DirectoryContent → DirectoryTreeRefresh
  → ConfirmDialog → IOActions → LocationIndex → TagMeta → LocationTagLibrary → ExtensionContext
```

`DirectoryContentContextProvider` 是**单一数据源**,统一供给所有 9 视角,详见 [docs/08-data-depth.md](./08-data-depth.md)。

## 7. 安全模型

- `contextIsolation: true` `nodeIntegration: false` `sandbox: true`
- 渲染层**永不**直接碰 Node,只经 `window.whale`
- 文件 IO 的 IPC 入口在 [src/main/ipc/](../src/main/ipc/)(按域拆分:fs-read / fs-write / fs-roots / dialogs / shell / search-index / meta / thumbnails / extensions / window / persist / lan / app);读写**核心**在 [src/main/services/](../src/main/services/)(`fs-read.ts` / `fs-write.ts`,桌面 IPC 与 MCP 工具共用同一实现,写侧的 `assertWithinAllowedRoot` / 只读 / 自身子树守卫留在核心函数内)。通道的参数 / 返回值契约试点在 [ipc-types.ts](../src/shared/ipc-types.ts) 的 `IpcChannels`(`fs:listDirectory` / `fs:readTextFile` / `app:getVersion`):主进程用 [typed.ts](../src/main/ipc/typed.ts) 的 `typedHandle` 注册、preload 用 `invokeChannel` 调用,渲染层 `WhaleApi` 的同名方法引用同一份类型;`ipc-contract.typecheck.ts` 在 `npm run type-check` 里钉住传错参数 / 写错返回值的反例
- 扩展 iframe sandbox = `allow-same-origin allow-scripts allow-modals allow-downloads`;渲染层宿主只接受 `event.source === iframe.contentWindow` **且** `event.origin === whale-extension://<extId>` 的消息(共享层 `extensionOrigin`),主进程 `will-frame-navigate` 把子 frame 钉在 `whale-extension:` / `about:` / `blob:` / `data:`
- 外部链接走 `shell.openExternal` / 系统浏览器,不在扩展内跳转
- 局域网只读访问(docs/22)是**另一个**网络面:主进程在临时端口上开 HTTP 服务,只接受私网来源与字面 IP 的 Host,只提供只读 API 与 `dist/mobile` 静态资源;它不复用 `whale-file://` 协议、也不经过 `window.whale` 桥,写 / 删 / 打标路径一概不存在

## 8. 构建 / 打包

```bash
npm install          # 原生模块还需 npx electron-rebuild -f -o better-sqlite3(见 docs/09 §4)
npm run dev          # main watch + 渲染层 dev server(:4002) + mobile watch + electronmon
npm run build        # 生产构建 → release/app/dist/{main,renderer,extensions,mobile}
npm start            # 跑生产构建
npm run package      # electron-builder 当前平台
npm run package:win  # NSIS / :mac DMG / :linux AppImage
npm run lint         # ESLint
npm run type-check   # tsc --noEmit
npm test             # node:test 经 electron
```

`.erb/configs/webpack.config.{main,renderer,mobile}.{dev,prod}.ts` 多目标;原生模块靠 webpack externals + builder `asarUnpack`。基础配置在 [`webpack.config.base.ts`](../.erb/configs/webpack.config.base.ts) 的 `createBase({ esnext })`——**renderer 与 mobile 传 `esnext: true`**(让动态 `import()` 成为分割点);**主进程 / 扩展必须 CommonJS**(ESM 下 webpack 会把 `createRequire(__filename)` stub 成 undefined,详见 [docs/09 §19](./09-known-issues.md))。移动端是独立的浏览器 bundle(target `web`、入口 `src/mobile/main.tsx` → `dist/mobile`),由主进程的局域网服务同源提供,没有独立 dev server;`npm run build` 与 `npm run dev` 都已包含它的构建 / watch(见 [docs/22](./22-lan-access.md))。dev / prod 两份配置只在真正不同的地方分叉:`webpack.config.{main,mobile}.dev.ts` 都是 `merge(prod, { mode, devtool, output: { clean: false } })`,prod 文件是 entries / output / externals 的唯一来源(renderer 的 dev / prod 因 style-loader / HMR / devServer 与 MiniCss / contenthash / CSP 而有意分开)。类型检查不走 webpack:`npm run type-check` 跑 `tsconfig.node.json`(主进程 + shared + scripts + `.erb/configs`,只加载 ECMAScript 库)与 `tsconfig.web.json`(renderer + extensions + mobile + shared,`moduleResolution: bundler`)两个 project;根 `tsconfig.json` 只给 ts-node(测试)与 ts-loader(transpileOnly)用。lint 是 ESLint 9 flat config(`eslint.config.js`),非测试源码开着 type-aware 规则,同样以这两个 project 为准。

**renderer 代码分割**:`FileList` / `TaskView` / `SettingsDialogProvider` / `MainLayout` 里的视角组件 `React.lazy` + `<Suspense>`;`SearchBar` 的 `AdvancedSearchDialog` 首次点击才 `lazy` 加载,`advancedEverOpened` 让它在首次打开后保持挂载(关闭再开保留已填输入);`MainLayout` 的 `ExtensionViewPanel` 仅在 `activeView` 为扩展页时加载。这些 lazy 边界都有失败恢复:高级搜索加载失败时工具栏按钮改为重试,扩展页加载失败时保留 `ExtensionTabBar` 并可切换标签或点重试,设置页加载失败时在弹窗内给出重试/关闭(重试会重新创建 lazy 组件,失败不缓存);`Suspense` 的 fallback 不铺白屏,避免一次 chunk 404 把主界面卡死。echarts(Calendar / TagCloud / FolderViz)、leaflet(Mapique)、@xyflow(KnowledgeGraph)各自独立异步 chunk,`FileList` 视角与这些既有边界不变;初始 JS 只含 `main` 435,963 B + 单个 vendor 669,591 B = 1,105,554 B(≈1.05 MiB,本轮前 1,151,343 B,减少 45,789 B)。`webpack.config.renderer.prod.ts` 的 `output.clean: true` 每次构建清掉旧 contenthash chunk,不累积进安装包。

**dev 启动硬约束**(反复踩过的坑,先看完):

```bash
unset ELECTRON_RUN_AS_NODE              # 必须清,残留会让 Electron 退化为 Node 解释器
netstat -ano | grep ":4002"             # 杀光堆积旧进程(electronmon + electron + dev server)
cmd //c "taskkill /F /PID <pid>"
npm run dev
```

**症状速查**:见到 `Cannot read properties of undefined (reading 'registerSchemesAsPrivileged')`、或 `process.type === undefined`、或 `require('electron')` 拿到字符串 —— 90% 是 `ELECTRON_RUN_AS_NODE=1` 残留,**先 unset 再查版本兼容**。

**扩展 dist 同步警告**:Electron 在运行时加载的是 `release/app/dist/extensions/<id>/`(见 [`src/main/ipc/extensions.ts`](../src/main/ipc/extensions.ts) `loadExtensionRegistry` 路径),**不是 `src/extensions/<id>/`**。改任何 `src/extensions/*/` 下的 **HTML / CSS / 静态资源**,必须重跑:

```bash
npm run build:extensions       # 重新生成 release/app/dist/extensions/<id>/
```

否则 iframe 会加载过期的 HTML/CSS,新的 TS 引用会找不到 DOM 节点 → `applyLocale()` / `setTextContent` 抛 NPE → viewer / editor 静默死锁,主窗口看到的是"打不开"的白屏。**`npm run dev` 只 watch main bundle,HTML/CSS 不会自动复制** —— 必须显式跑一次 `build:extensions`,然后**重启所有 Whale 窗口**(iframe 不热替换 HTML)。

如果只是改了 `index.ts`,webpack 重新打 `bundle.js` 后 iframe 也要刷新一次(`Ctrl+R` 或重启窗口)。

## 9. 扩展加载失败的可见化

每个扩展的 `index.ts` 顶层应该包一层 try/catch,捕获 `applyLocale()` / DOM 引用 / first-paint 任意时点抛出的异常,统一经 `window.whaleExt.postMessage({ type: 'error', path, message })` 通知 host([`ExtensionHost.tsx:764`](../src/renderer/components/ExtensionHost.tsx) 接收并 console.error + toast,避免"白屏无解释")。**`extension-api.js` 已经把 `onMessage` / `onLocale` handler 包了 try/catch**(`src/extensions/shared/extension-api.js:44-48, 77-81`),但**模块顶层 + init 阶段抛出的同步异常不在它的保护范围内** —— 那种异常会一路冒到 `window.onerror`,主窗口看到一个死 iframe 不知道原因。

最小写法:

```ts
try {
  applyTheme(detectInitialTheme());
  state.fontSize = loadFontSize(window.localStorage);
  // ...
  applyLocale();
  renderFile('');
  // ...
  window.whaleExt.postMessage({ type: 'ready' });
} catch (err) {
  window.whaleExt.postMessage({
    type: 'error',
    path: 'init',
    message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  });
}
```

## 10. 测试命令

`electron --test`(Node test runner,经 ts-node)跑 `src` + `scripts` 下所有 `*.test.ts(x)`;规模随迭代增长,以 `npm test` 输出的 suites / tests 计数为准(不在此处写死数字,免得过期)。

- **自动发现**:[scripts/run-tests.cjs](../scripts/run-tests.cjs) 用 glob 枚举全部测试文件交给 `electron --test`——**新增测试无需改 package.json**。
- **默认并行**:`--test-concurrency = min(6, ceil(cpu/2))`(留一半 CPU 给机器,套件里相当一部分用例在等定时器,2 个 worker 也有收益);`WHALE_TEST_CONCURRENCY` 覆盖(上限 64,`1` = 严格串行)。并行意味着**测试之间不得共享进程级状态**:端口用 `listen(0)`,临时目录用 `mkdtemp`。
- **看门狗兜底**:某个 worker 4 分钟无输出(`WHALE_TEST_STALL_MS` 可调)即杀掉整棵进程树,并自动按 `WHALE_TEST_CONCURRENCY=1` 串行重跑一次——早期的 node:test 死锁曾靠钉死 `--test-concurrency=1` 绕过,现在由看门狗接住;整套另有 30 分钟硬上限,reporter 用 `spec`。
- **ABI 前置检查**:runner 启动前先调 `scripts/check-native-abi.cjs`,`better-sqlite3` 无法被当前 Electron 加载就直接退出并打印修法(见 [docs/09 §4](./09-known-issues.md)),不让几十个索引用例各报一次 `NODE_MODULE_VERSION`。
- **`pretest` 闸门**:`npm test` 先跑 `tsc --noEmit`;类型回归当场红。`build:*` 都带 `transpileOnly`,pretest 是唯一的类型校验点。
- **静态检查口径**:除 `strict` 外,`tsconfig.json` 还开 `noImplicitReturns` / `noFallthroughCasesInSwitch` / `forceConsistentCasingInFileNames` / `noImplicitOverride`;ESLint 的 `@typescript-eslint/no-explicit-any` 对**生产源码**报错(测试文件豁免,只剩带注释说明的显式 disable)。`scripts/check-version-sync.test.ts` 守住 `package.json` 与 `release/app/package.json` 的版本号一致。

## 11. 设置面板

[src/renderer/components/SettingsDialog.tsx](../src/renderer/components/SettingsDialog.tsx) = 左侧分类导航 + 右侧分类面板双栏布局(类 VS Code Preferences)。**分类**(代码 `SECTIONS` 数组顺序):

| 分类 | key | Section 组件 |
|---|---|---|
| 通用 | `general` | `GeneralSection` |
| 视图 | `view` | `ViewSection` |
| 键盘 | `keyboard` | `KeyboardSection` |
| 地图 | `mapique` | `MapSection` |
| 标签与工作流 | `tags` | `TagsSection`(内嵌 `WorkflowManagerDialog`) |
| 通知 | `notifications` | `NotificationsSection` |
| MCP 服务器 | `mcp` | `McpSection`(本地 MCP 服务,docs/21) |
| 局域网 | `lan` | `LanSettings`(只读局域网访问,docs/22) |
| 命令 | `commands` | `UserCommandsSection` |
| 关于 | `about` | `UpdateSection` |
| 高级 | `advanced` | `AdvancedSection`(内嵌 `ExtensionsSection` + `FulltextSection`) |

侧栏(`Sidebar.tsx`)底栏只剩 4 个图标:回收站 / 新建 Excalidraw / 新建 Drawio / 设置。`WorkflowManagerDialog` 由 SettingsDialog 在 `tags` 分类 stateful 渲染。

## 12. 渲染层重渲染优化 + 响应式布局

**重渲染优化(Track C)**:

- **Context 拆分(L11)**:`DirectoryContentContext` 拆成 meta(entries / sidecar 投影内容变化才变，包括重扫与成功写盘后的本地 patch)+ UI(loading/sort/视角，动作才变)两个 context，单片消费者互不连带重渲染；单纯排序不会重建标签、描述和地理 Map。详见 [docs/08 §1](./08-data-depth.md)。
- **FileListHeader memo(M6)**:[FileListHeader](../src/renderer/components/FileListHeader.tsx) `React.memo` + 稳定 `useCallback`(列宽 / 可见性 / 密度 handler)+ `setSort` 直传;选行 / 滚动时表头跳过重渲染(曾每次 FileList 重渲染都连带)。
- **useNow 共享与按需订阅(M10)**:[useNow](../src/renderer/hooks/useNow.ts) 用 `useSyncExternalStore` + 模块级 store 共享一个 `setInterval`;FileList 唯一直挂且经 `FROZEN_NOW` 门控,TagMeta 仅在存在日期族标签时条件订阅,PropertiesTray 只在 addTag 动作时取当前时间。
- **TagMeta 批量上色(M9)**:新 tag 的色攒成一个 `setTagColors` 一次 dispatch(1 次 persist 写,曾 N 次)。详见 [docs/03 §5](./03-tagging.md)。

**响应式布局(窄窗口)**:

- **视角切换器折叠**:[FileListHeader](../src/renderer/components/FileListHeader.tsx) `ResizeObserver` 测宽——workspace ≥ 720 时 9 个视角全 inline;< 720 时 list/grid/gallery inline + 其余 6 个进 `⋯` 溢出菜单(当前专门视角的图标显示在触发按钮上,活动视角不丢)。
- **左栏标签页**:[MainLayout](../src/renderer/containers/MainLayout.tsx) viewport ≤ 1400px(`useMediaQuery('(max-width: 1400px)')`)时,Sidebar(位置)+ DirectoryTree(目录树)合成**单个标签页面板**(位置 / 目录树 切换 + `+` 加位置),省 ~260px 给工作区;> 1400px 恢复并排。两组件各加 `embedded` 模式(去标题栏、宽度 100%)。

## 13. 架构审阅遗留(2026-07-18)

> 2026-07-18 全仓架构审阅发现的结构项(性能项见 docs/15,不重复)已全部修复,以下记录修复后的当前结构与防复发 gotcha。模块级遗留记在各模块文档:索引生命周期 → [docs/04 §10](./04-search-index.md);扩展宿主 → [docs/07 §9](./07-extensions.md);读侧边界 → [docs/13 §10](./13-security.md)。审阅发现的迁移时序 bug 与 persist 同步链路已修,分别见 [docs/09 §24](./09-known-issues.md) / [docs/02 §10](./02-file-io.md)。

**主进程结构**

- `src/main/ipc/` 按域拆分(清单见 §7),各域只持有自己的 handler;[index.ts](../src/main/ipc/index.ts) 是薄注册器 `registerIpcHandlers(appDeps)`,`import './ipc'` 经目录解析到 index。**所有 `ipcMain.handle` / `ipcMain.on` 都经它注册**——包括 2026-12 从 main.ts 收拢进 [ipc/app.ts](../src/main/ipc/app.ts) 的 `app:*` 家族(版本 / 自动更新 / 关窗握手;关窗需要的三样东西由 main.ts 经 `AppHandlerDeps` 传入,窗口生命周期仍归 main.ts)。业务逻辑不放 ipc/:读写核心在 [src/main/services/](../src/main/services/)(`fs-read.ts` / `fs-write.ts`),桌面 IPC 与 MCP 工具共用。**测试坑**:`ipc.test.ts` 的 require.cache 失效必须枚举 `./ipc` + 各域模块(含 `./ipc/app`、`./ipc/typed`)+ 被 `ipc/fs-write` 引用的 `./executable-launch` 与 `./services/fs-write`(它们加载时读 `electron` stub;当前不含 `./ipc/lan` 与 `../mcp/ipc-mcp`;只清 `./ipc` 会让域模块钉在旧 stub 上)。**路径坑**:`readHeicWasm` 的 `__dirname/../../extensions/heic-viewer/libheif.wasm` 是双层 `..`,`loadExtensionRegistry` 的 `__dirname/../extensions/registry.json` 仍是单层。
- 缩略图无 drawio / excalidraw kind 分支(`thumbnail.ts` 不处理这两类),`.drawio` / `.excalidraw` 在列表里走 `FileTypeIcon` 的品牌图标,不生成缩略图。
- index / thumb 两个 worker host 的 reqId 关联 / spawn 生命周期同构,公共层在 [worker-protocol.ts](../src/main/worker-protocol.ts)(newRequest / completeRequest / failRequest / rejectAllPending);spawn / 传输层各写一遍是有意的(utilityProcess vs 外部子进程)。

**状态管理(§6)**

- redux-thunk 已删注册(`configureStore.ts` 不再 `applyMiddleware`;全库零 thunk action)。异步 IPC 经 ipcApi 直调留在组件 / Provider —— 这是既定模式,真需要编排时再往 services 收敛。
- `reducers/settings.ts` god-slice 已按**同形状拆分**成 [reducers/settings/](../src/renderer/reducers/settings/) 4 个域模块 —— `appearance`(主题/标签色/字体/列/tray)、`browser`(默认视图/回收站/隐藏文件/lunar/viewDepth/fulltext)、`integrations`(地图 + 用户命令)、`system`(默认位置/自动更新/keybindings/任务提醒 + REMOVE_LOCATION/REMOVE_STAGE 跨 slice 反应);各域自持字段接口 / 初始值 / 迁移 / reduce;主文件是 ~110 行组合层(接口 extends 组合 + initialState 展开 + migrate/reduce 链 + `export *` 全量再导出),链上顺带丢弃持久化遗留的 `ai*` 键。**state 形状零变化**(新键不会凭空出现):selector / redux-persist 不受影响;keybindings sanitize 的 `autoMergeLevel1` 敏感段原注释随迁。

**渲染层桥(§5)**

- `src/renderer/services/ipc-api.ts` = 42 行类型化代理(`export const ipcApi: WhaleApi = window.whale ?? makeThrowingProxy()`,无 preload 环境首次调用才抛错);`WhaleApi` 单一事实源在 `src/shared/ipc-types.ts`。

**构建(§8)**

- echarts 按需注册(`echarts/core`,共享 [services/echarts-setup.ts](../src/renderer/services/echarts-setup.ts))。`GraphicComponent`(FolderViz 中心标签 `graphic:` 元素)与 `TreeChart`(FolderViz tree / radial 模式)容易漏注册,已踩过;`echarts-wordcloud` 经 `echarts/lib/echarts` 深路径与 `echarts/core` 共享注册表,实例同一性无问题。当前对齐 `echarts@^5.6.0`:`echarts-wordcloud@2.1.0` 的 peer 仅支持 `^5.0.1`,升到 6.x 会得到 npm invalid 依赖树;两者必须共享同一 5.x 实例,不能只给 wordcloud 嵌套另一版本。

**重渲染(§12)**

- `ExtensionContextProvider.tsx` 的 context `value` 已包 `useMemo`(成员本已稳定 —— useSelector 引用 / useState 值 / useCallback),MainLayout 无关渲染不再级联到 FileList 等消费者。`FileSelectionContextProvider`(只被 FileList 单向镜像写入、没有任何读者)已删除,选择集的来源仍是 `useFileListSelection`。
- `FileList.tsx` 的分钟 tick 已门控:`useNowWhen(freshnessFilter)` 只在 `date:` / `smart:*` 鲜度过滤下才订阅时钟,其余过滤根本不订阅(以前是订阅后再把 live `now` 换成冻结哨兵 `FROZEN_NOW`)—— 普通标签 / `geo:` / `period:` 过滤下,每分钟 tick 不再触发任何渲染;`smartFunctionalityOfTag` 显式传 `now`。`useFileListTagActions.handleAddTag` 在调用时读 `getNowSnapshot()`,`now` 不再进依赖数组(以前每分钟换一次 `handleAddTag` 身份,连带整袋 cellData)。
- `FileToolbar.tsx` 用 `useDirectoryUI()` 单片订阅(combined hook 会连数据片一起订,每次 rescan 白重渲工具栏)。

**Shared 层(§1)**

- 21 个视角 / 领域模块已迁入 `src/renderer/domain/`;contracts(ipc-types / whale-meta / extension-types 等)留 shared;smart-tags 因 main 仍引用故留下。
- period 解析(`isPeriodTag` / `dateTagRangeKey` / `DateTagRange` / `parseYyyymmdd`)在 [smart-tags.ts](../src/shared/smart-tags.ts)(main 的日期标签迁移要用),[calendar.ts](../src/renderer/domain/calendar.ts) import + re-export,渲染层调用点零改动;全库不再有 shared → renderer/domain 反向依赖。

## 14. 崩溃与恢复

两类崩溃此前都是"用户看不到原因":渲染进程死掉 → 窗口永久白屏,只能杀进程重开;主进程未捕获异常 → 打包版里窗口直接消失,stderr 没人看得到。策略在 [crash-guard.ts](../src/main/crash-guard.ts)(纯函数,不依赖 Electron),接线在 [main.ts](../src/main/main.ts)。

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

- React 错误边界只覆盖 root 之下的渲染错误。[boot-guard.ts](../src/renderer/services/boot-guard.ts) 在 `createRoot` 之前安装全局 `error` / `unhandledrejection` 监听与启动看门狗:`Root` 渲染期抛错、`PersistGate` 卡在 rehydrate、React 之外的异步错误,都不再只是 DevTools 里一行字。
- 边界说明:bundle 自身的静态 `import` 在 `index.tsx` 执行之前就会求值,那一层的抛错这层兜底覆盖不到(要覆盖得在 HTML 里内联脚本,当前未做)。
- 就绪前(以 `BootReady` 的 effect 调用 `markReady` 为准)发生错误、或 15 秒内始终未就绪(`BOOT_WATCHDOG_MS`),会在 `#root` 上覆盖一层纯 DOM 的恢复界面——inline style,不依赖 React / MUI / i18n / theme,因为出错的可能正是其中任意一个——显示原因与 `Reload / 重载` 按钮;`markReady` 只取消启动看门狗,已显示的恢复覆盖层不会因此移除。就绪之后的错误只上报,不遮挡界面。
- 上报经 preload 的 `reportRendererError` → IPC `app:report-renderer-error` → 主进程 `sanitizeErrorDetail`(任意类型转字符串、逐行保留、去控制字符、上限 4000 字符)写入同一个 `crash.log`。渲染层用滑动窗口限制每分钟最多 20 条(`MAX_REPORTS_PER_MINUTE`),防止错误循环把日志撑爆。错误边界 `componentDidCatch` 也走这条通道,附带 component stack。

**测试**

- [crash-guard.test.ts](../src/main/crash-guard.test.ts) 24 例:reload 预算递增 / 窗口边界(恰好 60 秒仍算窗口内)/ 超窗重置 / `clean-exit` 不动作、日志格式与追加、小阈值轮换与唯一备份、恰好阈值不轮换、rotation 失败仍保留当前记录并警告、POSIX 写前 0600 与 chmod 失败不追加、致命路径的调用顺序(`log → append → box → exit`)、日志与弹窗同时失败时仍然 `exit(1)`、`sanitizeErrorDetail` 的类型归一 / 控制字符 / 截断与主进程 detail/summary 脱敏。
- [boot-guard.test.ts](../src/renderer/services/boot-guard.test.ts) 15 例:错误详情归一、滑动窗口限流与窗口回填、覆盖层的标题/详情/Reload/幂等与移除、`error` 与 `unhandledrejection` 的就绪前上报+遮罩、`markReady` 后只上报不遮罩、看门狗超时触发、就绪后不触发、`dispose` 后静默。
- [main.test.ts](../src/main/main.test.ts):权限只绑定当前主窗口与预期顶层/frame origin;主界面/json-viewer 剪贴板写、image-viewer fullscreen 放行,其余及异常 fail closed。

