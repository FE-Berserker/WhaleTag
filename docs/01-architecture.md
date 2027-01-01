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
│   129 个 invoke 通道 + 9 个事件订阅                  │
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
│   5 个内置扩展(viewer / editor)                      │
└────────────────────────────────────────────────────┘
```

**Shared 层** (`src/shared/`):纯逻辑 + 类型,与进程无关,可以直跑 node:test。共 25 个模块:ipc-types、whale-meta、smart-tags、tags、trash、extension-types、extension-requests、mcp-types、win-share-types、win-share-rules、share-messages、shell-types、shell-csp、path-fold、search-query、date-utils、dedupe-name、name-collator、recursive-limits、semantic-relations、whale-file-url、directory-stream(目录快照预览与流式回传的类型)、collection-receipts(智能集合批量打标的回执与校验)、ipc-contract.typecheck、sample-library(首次启动「创建示例位置」的五语言示例内容包,见 [docs/10 §18](./10-ui.md));视角 / 领域纯逻辑(kanban、calendar、mapique、tag-colors、recursive-entries、knowledge-graph、tagcloud、gantt、lunar、gcj02 等)在 `src/renderer/domain/`(见 §13)。

## 2. 元数据目录 `.whale/`

每个被管理的目录下建 `.whale/`,所有元数据文件走相对路径存储,便于整体迁移。

```
folder/
├── my-file.txt
└── .whale/
    ├── wsm.json                # 文件夹元数据(viewMode / entrySize / 颜色 / 视角)
    ├── wsd.json                # 目录级聚合 sidecar(keyed by basename,只存有标签的文件)
    ├── wtaglib.json            # per-location 标签库描述
    ├── wrel.json               # per-location v2 手工语义关系(标签/文件/文件夹端点,仅位置根)
    ├── index.db                # SQLite FTS5 索引(files + files_fts + fulltext_fts + exif_processed + file_tags + fulltext_sig,详见 [docs/04](./04-search-index.md))
    ├── thumbs/                 # 单文件缩略图(256px JPEG)
    ├── wst.jpg                 # 文件夹缩略图
    ├── wsb.jpg                 # 文件夹背景(1024px)
    ├── revisions/              # 修订历史备份(<basename>/<ts>.<ext>)
    ├── wss.json                # 共享说明(共享这个文件夹的 WhaleTag 写的,见 docs/22)
    ├── messages/              # 共享文件夹的留言(一条一个 json,见 docs/22 §8)
    └── _migration-state.json   # 一次性数据迁移标志
```

## 3. 自定义协议

| 协议 | 用法 |
|---|---|
| `whale-extension://<ext-id>/...` | 沙箱扩展 iframe 资源;`registerSchemesAsPrivileged({standard, secure})` 在 `app.ready` **之前** 调用,否则 origin 是 opaque,`document.cookie` 抛 `SecurityError`。各扩展自己 meta CSP 治理,主进程 CSP **跳过** 该协议 |
| `whale-file://<encoded-path>` | 支持 Range 的流式文件服务,渲染层 `<video>` / `<audio>` / `<img>` 直接用;Node stream 经 Web Stream `pull()` 驱动,慢消费者下只有有界预读,不整份入队;每个响应带 `nosniff` 与文档沙箱 CSP,不会成为可脚本化的页面([docs/13 §3](./13-security.md)) |

## 4. 主进程入口

[src/main/main.ts](../src/main/main.ts) 的关键钩子:

- **`pinUserDataToProductName()`**:`app.whenReady()` **之前** 调 `app.setPath('userData', ...)` + `app.setName(...)`,强制 `userData` 落到 `%APPDATA%/WhaleTag/`。少了这一步 `app.getPath('userData')` 会退化为 `AppData/Roaming/Electron/`,跟打包应用分两套 userData,"无法保存"的错觉根因
- **单实例锁**:紧跟其后 `app.requestSingleInstanceLock()`;拿不到锁的第二个进程 `app.quit()` 且**不进入** `bootstrap()`,避免重复注册 IPC handler、并发写同一个 `index.db` / `wsd.json`、抢 MCP 端口;持锁实例收到 `second-instance` 就把窗口 `restore/show/focus`(窗口已销毁则重建)。锁文件在 `userData` 内,所以必须在 `pinUserDataToProductName()` 之后取
- **跨卷移动恢复**　[文件服务](../src/main/services/fs-write.ts)在复制前将[源清单](../src/main/services/cross-volume-move.ts)写入待处理队列。在最后一个文件的数据写完前独占创建目标，保存该文件的身份和其他目标项的状态摘要。即使还没提交清理清单就退出，重启后也能用这些凭据核验归属。只有源清单时，位置授权后读取列表可核对副本完整性。只有两端身份都已记录，才能通过独立 IPC 与原生确认逐项继续清理。清理完成后同一任务转为标签同步，见 [docs/02](./02-file-io.md)。
- **元数据重试**　主进程取得单实例锁并保护应用数据目录后，在注册 IPC 前读取[待处理队列](../src/main/services/metadata-retry-store.ts)。启动时不访问任务中的文件路径，用户重试时按本次会话的位置权限核验。队列逐项保存写入前的状态，目标元数据与提交摘要一起原子替换。确认写入后才移除任务，无法确认的项目暂停等待核对。队列写入失败后，主进程定时补存。退出前等待正在进行的文件操作和队列保存，仍有未保存的改动时在销毁窗口、停止服务前[提醒用户](../src/main/services/metadata-retry-exit.ts)，见 [docs/02](./02-file-io.md)。
- **CSP**:`onHeadersReceived` 设 renderer CSP(`default-src 'self'; img-src 'self' https: http: data: blob: ...`;`whale-extension://` 响应跳过,见 §3)
- **权限策略**:permission request / check 的默认拒绝、按真实用途精确放行策略在 [src/main/permissions.ts](../src/main/permissions.ts)(`createApplicationPermissionHandlers`,只 import `type { WebContents }`,可脱离 Electron 直测);main.ts 的 `configurePermissions` 只负责把它接到 `session` 上,细节见 [docs/13 §12](./13-security.md)
- **whale-file 网关**:[src/main/protocol/whale-file.ts](../src/main/protocol/whale-file.ts) 的 `handleWhaleFileRequest` 依次过不触盘的词法闸 `assertLexicallyWithinAllowedRoot`、异步 `stat`、完整的 `assertWithinAllowedRoot`,再从磁盘按 Range 读(只认单段 `bytes=` 范围);Range 逻辑在 [protocol-range.ts](../src/main/protocol-range.ts)(`createFileRangeResponse`),统一响应头在 [whale-file-headers.ts](../src/main/whale-file-headers.ts);细节见 [docs/02 §3](./02-file-io.md)
- **自定义 scheme 特权**:`whale-extension`(standard + secure)与 `whale-file`(另加 `supportFetchAPI` + `stream` + `corsEnabled`,后者供渲染层灯箱 `fetch()` 图片字节)只在 [src/main/protocol/privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts) 声明一次,main.ts 模块顶层调 `registerPrivilegedSchemes()`,必须早于 `app.ready`
- **whale-extension 协议**:[src/main/protocol/whale-extension.ts](../src/main/protocol/whale-extension.ts) 的 `createExtensionRequestHandler` 把 `resolveExtensionRequest`([extension-protocol.ts](../src/main/extension-protocol.ts))的结果包成 `Response`,只给可脚本化文档加 per-extension CSP 头;host 的合法性由 [protocol/whale-extension-url.ts](../src/main/protocol/whale-extension-url.ts) 的 `parseExtensionUrl` 统一判定(权限策略与 CSP 取策略共用),见 [docs/07 §6](./07-extensions.md)
- **冷启动惰性加载**:pdfjs-dist(~1MB+)与 ffmpeg-static **不在** main.ts 顶层 import——pdfjs 经 `nodeRequire`(`createRequire(__filename)`)在首次 PDF 缩略图 / 全文抽取时才 load([src/main/fulltext.ts](../src/main/fulltext.ts) 与 [src/main/thumb-render.ts](../src/main/thumb-render.ts) 的 `getPdfjs()`);ffmpeg-static 在 [src/main/thumbnail.ts](../src/main/thumbnail.ts) 顶层引入、随该域模块(经 `./ipc`)加载,`main.ts` 另有一处诊断用的惰性 `import()`;sharp / @napi-rs/canvas / exifr / jschardet / iconv-lite 经 [src/main/lazy-native.ts](../src/main/lazy-native.ts) 在首次使用时 `nodeRequire`,better-sqlite3 只在索引 utilityProcess 内加载([index-worker.ts](../src/main/index-worker.ts) → [index-db.ts](../src/main/index-db.ts))——这两类都不随主进程 `./ipc` eager 加载。

## 5. 渲染层桥

[src/main/preload.ts](../src/main/preload.ts) 暴露 `window.whale`:

- **所有 FS 操作** = `invoke('fs:*' | 'sidecar:*' | 'thumbnail:*' | ...)`;Windows 文件剪贴板另有固定的 `clipboard:writeFiles` / `clipboard:hasFiles` / `clipboard:importFiles`,分别只接受位置内路径、返回布尔存在性,或由主进程校验系统来源、经原生确认与快照复核后直接交给既有外部导入实现
- **主进程 → 渲染层事件**:`index:progress` / `fs:dirChanged` / `window:maximizeChange` / `app:update-*` / `app:request-flush`,preload 各自暴露 `onX(cb)` 返回 unsubscribe。**均为固定通道,不泛化整桥**
- **redux-persist** 通过异步 IPC 读写。渲染层在恢复失败或超时时暂停保存，按顺序等待写入和回执确认。主进程按配置文件串行执行备份、原子写入和删除，详见 [docs/02 §8](./02-file-io.md)。

## 6. 状态管理

**Redux + redux-persist**(不用 Toolkit,plain reducer)。`configureStore` 加载 7 个 slice:

- `locations` `settings` `taglibrary` `workflow` `recent` `savedsearches` `extensions`

**Context Providers**(挂在 [src/renderer/containers/Root.tsx](../src/renderer/containers/Root.tsx)):

```
CurrentLocation → DirectoryContent → DirectoryTreeRefresh
  → ConfirmDialog → IOActions → LocationIndex → TagMeta → LocationTagLibrary → ExtensionContext
    → SmartCollection（MainLayout）
```

[SmartCollectionProvider](../src/renderer/hooks/SmartCollectionContext.tsx) 在内存中保留当前会话的绑定，从状态树读取最新展示偏好。侧栏按需加载[集合窗口](../src/renderer/components/collection/CollectionDialog.tsx)，列表和画廊共用查询结果。关闭时释放结果、选区与游标。[集合定义和待处理记录](./04-search-index.md#smart-collections)分别随 `savedsearches` 持久化。重启后由用户核对并发起重试。

智能集合和普通目录的标签改动按[文件路径排队](../src/renderer/hooks/TagMetaContextProvider.tsx)。集合编辑先[持久化](../src/renderer/components/collection/useCollectionTags.ts)操作编号、路径与文件标识。[主进程](../src/main/collection-journal.ts)核对磁盘记录，随标签原子保存提交摘要，再按目录保存进度和最终回执。重启时先在后台按[隔离与还原意图](../src/main/collection-move-intent.ts)核对中断的移动，再[清理](../src/main/collection-receipt-cleanup.ts)与移动无关且可核实归属的临时回执。加载配置时先[合并回执](../src/renderer/store/collection-journal.ts)，位置注册后再[自动核对](../src/renderer/hooks/useCollectionRecoveryCheck.ts)有凭据的提交并刷新索引。没有凭据的旧项由用户[逐项核对](../src/renderer/components/collection/CollectionTagFeedbackLegacy.tsx)。正常关闭窗口时仍会[等待在途操作](../src/renderer/services/collection-save-flush.ts)，详见[持久化与强退恢复](./02-file-io.md#collection-receipt)。在设置中发起的[临时回执核对](../src/main/collection-receipt-review.ts)由主进程串行处理，隔离、还原及中断后选择保留位置均不会更新标签或恢复记录。

`DirectoryContentContextProvider` 是**单一数据源**,统一供给所有 9 个常规文件视角,详见 [docs/08-data-depth.md](./08-data-depth.md)。

## 7. 安全模型

- `contextIsolation: true` `nodeIntegration: false` `sandbox: true`
- 渲染层**永不**直接碰 Node,只经 `window.whale`
- 文件 IO 的 IPC 入口在 [src/main/ipc/](../src/main/ipc/)(按域拆分:fs-read / fs-write / fs-roots / clipboard / dialogs / shell / search-index / meta / thumbnails / extensions / window / persist / win-share / app / onboarding(创建示例位置及核对旧说明,docs/10 §18)/ mcp([src/main/mcp/ipc-mcp.ts](../src/main/mcp/ipc-mcp.ts)));`fs-roots` 在 `setAllowedRoots` 之前先经 known-roots(`acceptRootsFromRenderer`)过滤,只有用户实际选取过的目录才成为位置 root;读写**核心**在 [src/main/services/](../src/main/services/)(`fs-read.ts` / `fs-write.ts`,桌面 IPC 与 MCP 工具共用同一实现,写侧的 `assertWithinAllowedRoot` / 只读 / 自身子树守卫留在核心函数内)。通道的参数 / 返回值契约在 [ipc-types.ts](../src/shared/ipc-types.ts) 的 `IpcChannels`(129 个通道,即应用的全部 `invoke` 通道):主进程用 [typed.ts](../src/main/ipc/typed.ts) 的 `typedHandle` 注册、preload 一律用 `invokeChannel` 调用,渲染层 `WhaleApi` 的对应方法都是 `IpcInvoke<'…'>`(仍手写的只剩事件订阅、即发即弃调用,以及渲染层签名不同于线上的 `importExternalFiles` / `setUserCommandTemplates`);`ipc-contract.typecheck.ts` 在 `npm run type-check` 里钉住传错参数 / 写错返回值的反例,`typed.test.ts` 断言 `src/main` 下裸 `ipcMain.handle('…'` 的注册数为 0——新通道只能从契约表开始
- 扩展 iframe sandbox = `allow-same-origin allow-scripts allow-modals allow-downloads`;渲染层宿主只接受 `event.source === iframe.contentWindow` **且** `event.origin === whale-extension://<extId>` 的消息(共享层 `extensionOrigin`),主进程 `will-frame-navigate` 把子 frame 钉在 `whale-extension:` / `about:` / `blob:` / `data:`
- 外部链接走 `shell.openExternal` / 系统浏览器,不在扩展内跳转
- Windows 文件夹共享([docs/22](./22-win-share.md))不是应用自带的网络面:主进程只在用户点「应用」时以 UAC 提权跑一段 PowerShell,把文件夹交给 Windows 自己的 SMB 服务共享(共享名 / 访问用户 / 密码),局域网访问由系统提供;WhaleTag 自身除回环地址上的本地 MCP 服务外没有任何网络监听(「添加网络位置」的计算机发现是主进程主动发起的出站 TCP 连接——本机网段各地址的 445 端口,只连不监听)

## 8. 构建 / 打包

```bash
npm ci
npx electron-rebuild -f -o better-sqlite3  # 安装及 Electron 升级后执行（docs/09 §4）
npm run dev          # main watch + 渲染层 dev server(:4002) + 扩展 dev 构建及其 watch + electronmon
npm run build        # 生产构建 → release/app/dist/{main,renderer,extensions}
npm start            # 跑生产构建
npm run package      # electron-builder 当前平台
npm run package:win  # NSIS / :mac DMG / :linux AppImage
npm run lint         # ESLint
npm run type-check   # tsc -p tsconfig.node.json && tsc -p tsconfig.web.json
npm test             # pretest 先跑 type-check，再由 electron 执行 node:test
```

`.erb/configs/` 下 main / renderer / extensions 各一份 webpack 配置,main 与 renderer 再分 dev / prod;原生模块靠 webpack externals + builder `asarUnpack`。基础配置在 [`webpack.config.base.ts`](../.erb/configs/webpack.config.base.ts) 的 `createBase({ esnext })`——**renderer 传 `esnext: true`**(让动态 `import()` 成为分割点;`\.md$` 走 `asset/source`,`CHANGELOG.md` 以文本打进包里供「关于 › 本版本更新内容」读取,见 [docs/10 §18](./10-ui.md));**主进程 / 扩展必须 CommonJS**(ESM 下 webpack 会把 `createRequire(__filename)` stub 成 undefined,详见 [docs/09 §19](./09-known-issues.md))。dev / prod 两份配置只在真正不同的地方分叉:`webpack.config.main.dev.ts` 是 `merge(prod, { mode, devtool, output: { clean: false } })`,prod 文件是 entries / output / externals 的唯一来源(renderer 的 dev / prod 因 style-loader / HMR / devServer 与 MiniCss / contenthash / CSP 而有意分开)。类型检查不走 webpack:`npm run type-check` 跑 `tsconfig.node.json`(主进程 + shared + scripts + `.erb/configs`,只加载 ECMAScript 库)与 `tsconfig.web.json`(renderer + extensions + shared,`moduleResolution: bundler`)两个 project;根 `tsconfig.json` 只给 ts-node(测试)与 ts-loader(transpileOnly)用。lint 是 ESLint 9 flat config(`eslint.config.js`),非测试源码开着 type-aware 规则,同样以这两个 project 为准。

**renderer 代码分割**:`FileList` / `TaskView` / `SettingsDialogProvider` / `MainLayout` 里的视角组件 `React.lazy` + `<Suspense>`;`SearchBar` 的 `AdvancedSearchDialog` 首次点击才 `lazy` 加载,`advancedEverOpened` 让它在首次打开后保持挂载(关闭再开保留已填输入);`MainLayout` 的 `ExtensionViewPanel` 仅在 `activeView` 为扩展页时加载。这些 lazy 边界都有失败恢复:高级搜索加载失败时工具栏按钮改为重试,扩展页加载失败时保留 `ExtensionTabBar` 并可切换标签或点重试,设置页加载失败时在弹窗内给出重试/关闭(重试会重新创建 lazy 组件,失败不缓存);`Suspense` 的 fallback 不铺白屏,避免一次 chunk 404 把主界面卡死。echarts(Calendar / TagCloud / FolderViz / KnowledgeGraph)、leaflet(Mapique)各自独立异步 chunk；KnowledgeGraph 大图再按需加载 `@antv/layout` 的 ForceAtlas2 Worker chunk。`webpack.config.renderer.prod.ts` 的 `output.clean: true` 每次构建清掉旧 contenthash chunk,不累积进安装包。

**dev 启动硬约束**:`npm run dev` 前必须 `unset ELECTRON_RUN_AS_NODE`(残留会让 Electron 退化为 Node 解释器;症状速查与清理步骤见 [docs/09 §1](./09-known-issues.md))。

**扩展 dist 同步**:Electron 运行时加载的是 `release/app/dist/extensions/<id>/`([`src/main/ipc/extensions.ts`](../src/main/ipc/extensions.ts) `loadExtensionRegistry`),**不是 `src/extensions/<id>/`**;dev 模式下等终端打出 `Built N extension(s)` 再 `Ctrl+R`,已打开的 iframe 不会热替换。dev 产物是未压缩、带 `.map` 的 development 构建,验证压缩 / 分 chunk 或跑针对现有 `dist` 的冒烟前先手动出一次 production 产物(原子替换机制与 dev 取舍见 [docs/07 §1](./07-extensions.md)):

```bash
npm run build:extensions       # 重新生成 release/app/dist/extensions/<id>/
```

## 9. 扩展初始化错误上报

扩展 `index.ts` 的顶层与初始化代码应包 try/catch，把 `applyLocale()`、DOM 引用、首屏渲染等同步异常经 `window.whaleExt.postMessage({ type: 'error', path, message })` 发给宿主；`ExtensionHost` 接收后记录 `console.error` 并显示 toast，避免白屏无解释。

`extension-api.js` 已捕获 `onMessage` / `onLocale` handler 内异常，但覆盖不到模块顶层和初始化阶段。消息字段与宿主处理见 [docs/07 §1](./07-extensions.md)。

## 10. 测试命令

`electron --test`(Node test runner,经 ts-node)跑 `src` + `scripts` 下所有 `*.test.ts(x)`;规模随迭代增长,以 `npm test` 输出的 suites / tests 计数为准。

- **自动发现**:[scripts/run-tests.cjs](../scripts/run-tests.cjs) 用 glob 枚举全部测试文件交给 `electron --test`——**新增测试无需改 package.json**。
- **默认并行**:`--test-concurrency = min(8, ceil(cpu/2))`(留一半 CPU 给机器);`WHALE_TEST_CONCURRENCY` 覆盖(上限 64,`1` = 严格串行);测试进程在 `scripts/test-mui-lazy.cjs` 预载下按需加载 `@mui/material` 的导出(只影响测试,不改生产打包)。并行意味着**测试之间不得共享进程级状态**:端口用 `listen(0)`,临时目录用 `mkdtemp`。
- **看门狗兜底**：某个 worker 4 分钟无输出（`WHALE_TEST_STALL_MS` 可调）即杀掉整棵进程树，并自动按 `WHALE_TEST_CONCURRENCY=1` 串行重跑一次；整套另有 30 分钟硬上限，reporter 用 `spec`。
- **ABI 前置检查**:runner 启动前先调 `scripts/check-native-abi.cjs`,`better-sqlite3` 无法被当前 Electron 加载就直接退出并打印修法(见 [docs/09 §4](./09-known-issues.md)),不让几十个索引用例各报一次 `NODE_MODULE_VERSION`。
- **`pretest` 闸门**:`npm test` 先跑 `npm run type-check`；类型回归当场红。`build:*` 都带 `transpileOnly`,pretest 是唯一的类型校验点。
- **静态检查口径**:除 `strict` 外,`tsconfig.json` 还开 `noImplicitReturns` / `noFallthroughCasesInSwitch` / `forceConsistentCasingInFileNames` / `noImplicitOverride`;ESLint 的 `@typescript-eslint/no-explicit-any` 对**生产源码**报错(测试文件豁免,只剩带注释说明的显式 disable)。`scripts/check-version-sync.test.ts` 守住 `package.json` 与 `release/app/package.json` 的版本号一致。

## 11. 设置面板

[src/renderer/components/SettingsDialog.tsx](../src/renderer/components/SettingsDialog.tsx) 是左侧分类导航 + 右侧面板的双栏布局。分类元数据在 [settings/meta.ts](../src/renderer/components/settings/meta.ts)：`SECTIONS` 决定下列顺序及 Arrow/Home/End 键盘导航，`NAV_GROUPS` 把导航分为 5 组；新增或调整分类时两处必须同步。

| 分类 | key | Section 组件 |
|---|---|---|
| 通用 | `general` | `GeneralSection` |
| 视图 | `view` | `ViewSection` |
| 地图 | `mapique` | `MapSection` |
| 键盘 | `keyboard` | `KeyboardSection` |
| 通知 | `notifications` | `NotificationsSection` |
| 标签与工作流 | `tags` | `TagsSection`(内嵌 `WorkflowManagerDialog`) |
| MCP 服务器 | `mcp` | `McpSection`(本地 MCP 服务,docs/21) |
| 文件夹共享 | `share` | `WinShareSection`(Windows 文件夹共享,docs/22) |
| 命令 | `commands` | `UserCommandsSection` |
| 高级 | `advanced` | `AdvancedSection`(内嵌 `ExtensionsSection` + `FulltextSection`) |
| 教程 | `tutorial` | `TutorialSection`(纯静态文案,无 IO / redux;"接下来"按钮经 `selectTab` 跳分类) |
| 关于 | `about` | `UpdateSection` |

侧栏(`Sidebar.tsx`)底栏有 4 个图标:回收站 / 新建 Excalidraw / 新建 Drawio / 设置。`WorkflowManagerDialog` 由 SettingsDialog 在 `tags` 分类 stateful 渲染。

尚无位置时主区域显示 [WelcomePanel.tsx](../src/renderer/components/WelcomePanel.tsx):添加位置按钮 + 「创建示例位置」+ 三步首次指引 + 「打开教程」。它通过 `useOptionalSettingsDialog()`(provider 外返回 `null`,按钮不渲染)打开设置对话框的 `tutorial` 分类,通过 `useCreateSampleLocation()` 调 `onboarding:createSampleLocation`,细节见 [docs/10 §18](./10-ui.md)。

## 12. 渲染层重渲染优化 + 响应式布局

**重渲染优化**:

- **Context 拆分**:`DirectoryContentContext` 分为 meta(entries / sidecar 投影，包括重扫与写盘后的本地 patch)和 UI(loading / sort / 视角)两个 context，避免单片变化连带重渲染；单纯排序不会重建标签、描述和地理 Map。详见 [docs/08 §1](./08-data-depth.md)。
- **表头 memo**:[FileListHeader](../src/renderer/components/FileListHeader.tsx) 使用 `React.memo`、稳定的 `useCallback` 和直传的 `setSort`，选行或滚动时不随 FileList 重渲染。
- **共享时钟**:[useNow](../src/renderer/hooks/useNow.ts) 用 `useSyncExternalStore` + 模块级 store 共享一个 `setInterval`。FileList 的 `visible` 过滤（[file-list/useVisibleEntries.ts](../src/renderer/components/file-list/useVisibleEntries.ts)）经 `FROZEN_NOW` 门控，TagMeta 仅在有日期族标签时订阅，PropertiesTray 只在 addTag 时读取当前时间。
- **批量上色**:TagMeta 将新标签颜色合并为一次 `setTagColors` dispatch 和一次 persist 写盘。详见 [docs/03 §5](./03-tagging.md)。

**响应式布局(窄窗口)**:

- **视角切换器折叠**:[ViewSwitcher](../src/renderer/components/file-list-header/ViewSwitcher.tsx)（[FileListHeader](../src/renderer/components/FileListHeader.tsx) 的一部分，工具栏的其余部件同在 [file-list-header/](../src/renderer/components/file-list-header/)）`ResizeObserver` 测宽——workspace ≥ 720(带 workbench 视角的位置 ≥ 760)时 9 个视角全 inline;低于阈值时 list/grid/gallery inline + 其余 6 个进 `⋯` 溢出菜单(当前专门视角的图标显示在触发按钮上,活动视角不丢)。
- **左栏标签页**:[MainLayout](../src/renderer/containers/MainLayout.tsx) viewport ≤ 1400px(`useMediaQuery('(max-width: 1400px)')`)时,Sidebar(位置)+ DirectoryTree(目录树)合成**单个标签页面板**(位置 / 目录树 切换 + `+` 加位置),省 ~260px 给工作区;> 1400px 恢复并排。两组件各加 `embedded` 模式(去标题栏、宽度 100%)。

## 13. 结构约束与实现注意事项

> 模块细节见：索引生命周期 → [docs/04 §10](./04-search-index.md)；扩展宿主 → [docs/07 §9](./07-extensions.md)；读侧边界 → [docs/13 §10](./13-security.md)；迁移时序与 persist 链路 → [docs/09 §24](./09-known-issues.md) / [docs/02 §10](./02-file-io.md)。

**主进程结构**

- `src/main/ipc/` 按域持有 handler，[index.ts](../src/main/ipc/index.ts) 只负责 `registerIpcHandlers(appDeps)`；所有 `ipcMain.handle` / `ipcMain.on` 都经它注册。[ipc/app.ts](../src/main/ipc/app.ts) 处理版本、更新与关窗握手，窗口生命周期仍归 main.ts。业务读写放在 [src/main/services/](../src/main/services/)，供桌面 IPC 与 MCP 共用。
- **测试坑**:`ipc.test.ts` 清理 require.cache 时要同时覆盖 `./ipc`、各域模块，以及加载时读取 Electron stub 的 `./executable-launch` 和 `./services/fs-write`；只清入口会留下旧 stub。**路径坑**:webpack 把主进程统一打到 `dist/main/`，源码 `ipc/` 的层级不会保留；`readHeicWasm`（`heicWasmPathFor(__dirname)`）与 `loadExtensionRegistry` 都从 `__dirname/..` 解析，分别指向 `extensions/heic-viewer/libheif.wasm` 与 `extensions/registry.json`。
- 缩略图无 drawio / excalidraw kind 分支(`thumbnail.ts` 不处理这两类),`.drawio` / `.excalidraw` 在列表里走 `FileTypeIcon` 的品牌图标,不生成缩略图。
- index / thumb 两个 worker host 的 reqId 关联 / spawn 生命周期同构,公共层在 [worker-protocol.ts](../src/main/worker-protocol.ts)(newRequest / completeRequest / failRequest / rejectAllPending);spawn / 传输层各写一遍:两者都以 `utilityProcess.fork` 启动各自的入口(`index-worker.ts` / `thumb-worker.ts`,入口路径分别由 [index-worker-spawn.ts](../src/main/index-worker-spawn.ts) / [thumb-worker-spawn.ts](../src/main/thumb-worker-spawn.ts) 解析)。
- 桌面平铺快照与目录树使用 [directory-worker-host.ts](../src/main/directory-worker-host.ts) 管理的单个 Node 工作线程。注册文件读取处理器时预热，空闲 60 秒释放，下次请求重新启动。每个请求有独立编号和进度回调，完成后移除。线程异常退出时主进程重新检查位置权限，整批重读替换未完成的流。正常读盘错误直接返回给调用方。目录线程不加载索引或缩略图模块。

**状态管理(§6)**

- 不使用 redux-thunk；异步 IPC 由组件 / Provider 经 ipcApi 直调，复杂编排再收敛到 services。
- [reducers/settings/](../src/renderer/reducers/settings/) 按 `appearance`、`browser`、`integrations`、`system` 四个域保存字段、初始值、迁移与 reducer；主文件只组合接口、initialState、migrate/reduce 链并再导出。**保持原 state 形状**，避免影响 selector 与 redux-persist；keybindings sanitize 仍需注意 `autoMergeLevel1` 的引用比较。

**渲染层桥(§5)**

- `src/renderer/services/ipc-api.ts` 是类型化代理：`typeof window !== 'undefined' && window.whale ? window.whale : makeThrowingProxy()`，无 preload 环境在首次访问方法时抛错；`WhaleApi` 单一事实源在 `src/shared/ipc-types.ts`。

**构建(§8)**

- echarts 按需注册(`echarts/core`,共享 [services/echarts-setup.ts](../src/renderer/services/echarts-setup.ts))。`GraphicComponent`(FolderViz 中心标签 `graphic:` 元素)与 `TreeChart`(FolderViz tree / radial 模式)容易漏注册;`echarts-wordcloud` 经 `echarts/lib/echarts` 深路径与 `echarts/core` 共享注册表,实例同一性无问题。当前对齐 `echarts@^5.6.0`:`echarts-wordcloud@2.1.0` 的 peer 仅支持 `^5.0.1`,升到 6.x 会得到 npm invalid 依赖树;两者必须共享同一 5.x 实例,不能只给 wordcloud 嵌套另一版本。

**重渲染(§12)**

- `ExtensionContextProvider.tsx` 的 context `value` 使用 `useMemo`；选择集由 `useFileListSelection` 管理，不要再引入无读者的镜像 context。
- `ExtensionContextProvider.tsx` 额外发布 `useExtensionHasActiveView` 布尔值。切换扩展页和文件浏览区才会改变它。`MainLayout` 据此切换可见区域，`ExtensionStage` 管理标签栏与懒加载的 `ExtensionViewPanel`。未关闭的编辑器在文件浏览区显示期间保持挂载。标签间切换与内容更新无需重新渲染文件列表和目录树。[扩展页生命周期](./07-extensions.md)另述。
- `file-list/useVisibleEntries.ts` 仅在 `date:` / `smart:*` 鲜度过滤下通过 `useNowWhen(freshnessFilter)` 订阅分钟时钟；其他过滤使用 `FROZEN_NOW`，`smartFunctionalityOfTag` 显式接收 `now`。`useFileListTagActions.handleAddTag` 在调用时读取 `getNowSnapshot()`，避免把 `now` 放进回调依赖。
- `FileToolbar.tsx` 用 `useDirectoryUI()` 单片订阅(combined hook 会连数据片一起订,每次 rescan 白重渲工具栏)。

**Shared 层(§1)**

- 视角与前端领域模块放在 `src/renderer/domain/`；IPC / 元数据等 contracts 和主进程仍引用的 smart-tags 留在 `src/shared/`。
- period 解析(`isPeriodTag` / `dateTagRangeKey` / `DateTagRange` / `parseYyyymmdd`)位于 [smart-tags.ts](../src/shared/smart-tags.ts)，供主进程日期标签迁移使用；[calendar.ts](../src/renderer/domain/calendar.ts) 只做 import + re-export。禁止新增 shared → renderer/domain 反向依赖。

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
