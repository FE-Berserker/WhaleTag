← 返回 [plan.md](../plan.md)

# 09. 已知坑与已修复的关键 bug

> 跨模块的实战教训。新增 / 排查时先看这里;模块专属坑留在对应模块文档。

---

## 1. dev 启动黑魔法:`ELECTRON_RUN_AS_NODE=1` 残留

**症状速查**(出现任一组合,先查这个,不要怀疑版本):

- `electron .` 启动报 `Cannot read properties of undefined (reading 'registerSchemesAsPrivileged')`(或 `app` / `BrowserWindow` / `ipcMain`)
- 主进程里 `require('electron')` 拿到的是**字符串**(electron.exe 路径),不是模块
- 脚本开头 `process.type === undefined`
- electronmon 抛 `TypeError: Cannot use 'in' operator to search for 'name' in undefined`(hook.js:82)后 `app exited with code 7`

**根因**:shell 残留 `ELECTRON_RUN_AS_NODE=1` —— 上次跑测试 `cross-env ... ELECTRON_RUN_AS_NODE=1 electron --test ...` 留下的。这个变量让 electron.exe 退化为纯 Node 解释器,不进 Chromium 主进程上下文,`process.type` 永远是 `undefined`。

**修复 + 预防**:

```bash
unset ELECTRON_RUN_AS_NODE
echo "ELECTRON_RUN_AS_NODE=$ELECTRON_RUN_AS_NODE"   # 确认已清
netstat -ano | grep ":4002"
cmd //c "taskkill /F /PID <pid>"
npm run dev
```

永远不要从这里去查"是不是 Electron 42 / Node 24 不兼容" —— 用户机器一直能跑,问题永远在 shell 环境。

---

## 2. redux-persist "恢复默认值" (H.25, 2026-07-04)

✅ 改了 settings 关闭重启后全部回到 `themeMode: 'light'` / `viewDepth: 1` / `language: 'en'` 等默认。根因是 **`autoMergeLevel1` reconciler 跳过整个 settings slice 的 rehydration**(不是写盘丢失),叠加三层 bug:

1. **rehydration 核心**:[`src/renderer/reducers/settings/system.ts`](../src/renderer/reducers/settings/system.ts) 的 keybindings 迁移 `base = { ...base, keybindings: sanitizeKeybindings(base.keybindings) }` —— `sanitizeKeybindings` 总返回**新对象**;`autoMergeLevel1` 见 `originalState[key] !== reducedState[key]` 跳过整个 slice 合并
2. **userData 路径分裂**:开发期直接 `electron.exe main.js` 启动时,`app.getName()` 退化为 `"Electron"`,userData 落到 `%APPDATA%/Electron/`,与打包应用两套入口互不感知
3. **写盘非原子 + 错误静默**:`persistWrite` 用 `writeFileSync` 直写主文件,部分写入 + `JSON.parse` 抛错被吞

**守住它的代码**:

- `pinUserDataToProductName()` 在 `whenReady` 之前 pin 到 `%APPDATA%/<productName>`
- 字段级迁移(sanitize / migrate)逐键比较,**真改了才分配新对象**
- 经异步 IPC 调用 `atomicWriteText`：唯一临时文件 + `datasync` + `rename`，失败 re-throw
- `storage.ts` IPC 全部 try-catch,失败 `Promise.reject`
- 首次检查缺少配置文件时允许初始化。读途中丢失、链接重定向或其他读取错误会暂停保存并提示。首次覆盖已有配置前尝试[原子备份](./02-file-io.md)，失败保留旧 `.json.bak`。

守住 rehydration 身份的测试是 [settings.test.ts](../src/renderer/reducers/settings.test.ts) 的 H.25 用例;详见 [docs/02-file-io.md §8](./02-file-io.md)。

---

## 3. MUI 9 API 迁移

- `<Stack alignItems="center">` → `<Stack sx={{ alignItems: 'center' }}>`
- `<TextField InputProps={{...}}>` → `<TextField slotProps={{ input: {...} }}>`
- `<Checkbox inputProps={{...}}>` → `<Checkbox slotProps={{ input: {...} }}>`
- `<ListItemText *TypographyProps>` → `<ListItemText slotProps={{...}}>`
- `<Dialog PaperProps>` → `<Dialog slotProps={{ paper: {...} }}>`
- **例外**:`<InputBase inputProps={{ 'data-tag-input': true }}>` **仍可用**(MUI 9 保留此 API)

---

## 4. 原生模块 ABI(better-sqlite3 不是 N-API)

依赖树里只有 **better-sqlite3** 是 V8/ABI 绑定模块,其余(`sharp` / `@napi-rs/canvas` / `ffmpeg-static`)是 N-API 或纯二进制,不受运行时 ABI 影响。所以:

- `npm ci` / `npm install` 装的是**跑 npm 的那个 Node** 的 prebuilt 二进制——Electron 42 的模块 ABI 是 146,Node 24 是 137、Node 22 是 127。直接拿去跑 Electron,首次用到索引就报 `NODE_MODULE_VERSION` 不匹配,`npm test` 里所有索引相关用例会一起失败,而纯前端测试照旧通过(容易误判成"只有索引坏了")。
- 修法:`npx electron-rebuild -f -o better-sqlite3`,把二进制重编译到当前 Electron 的 ABI。
- 门禁:[scripts/check-native-abi.cjs](../scripts/check-native-abi.cjs) 在 Electron 里真实 `require('better-sqlite3')` 探一次模块 ABI,失败时打印一条错误与上面的修法;它挂在 `predev`(`npm run dev` 前)与 `scripts/run-tests.cjs` 开头,所以不匹配只在入口报一次且带修法,不会散落到几十个用例里。CI 在 `npm ci` 之后同样先跑 rebuild。
- webpack externals(主进程)需要标注;`builder.json` 的 `asarUnpack` 含二进制。

---

## 5. 写文件时 grep 报"binary file matches"(2026-07-01, kanban.ts 中招)

Edit 工具在 Windows 偶发写入 `\0` null 字节。修法:用 Write 重写干净。改纯函数后注意 grep 确认非 binary。

---

## 6. drawio 双层 iframe 拓扑的四件套

(任何想用 Electron 套第三方 webapp 的扩展都受这条影响,如 excalidraw / drawio)

1. `protocol.registerSchemesAsPrivileged({standard, secure})` 必须在 `app.ready` **之前**
2. **不要**给 `whale-extension://` 响应套主进程 CSP;`onHeadersReceived` 跳过,用各扩展 meta CSP 治理
3. build 第三方 webapp 时**不要**自作聪明过滤子目录;drawio `App.main` 同步等子资源 200,失败不发 `init`
4. 第三方 webapp 的 embed 协议经常有"遗留字符串握手"和"结构化 JSON"两套;drawio 是 `proto=json` URL 参数切换

详见 [docs/01-architecture.md §3](./01-architecture.md)、[docs/07-extensions.md §6](./07-extensions.md)。

---

## 7. drawio H.17 五个 bug(已修,踩坑教训)

- `#1` `BINARY_EXT` 误加 drawio/dio(mxfile 是 UTF-8 文本)
- `#2` `readFirstDiagramXml` 对无 `%` 前缀的 body 盲目 inflate → "invalid bit length repeat"
- `#3` `useNewDrawio` 占位符是缩进格式(`<diagram>\n  <mxGraphModel/>`),drawio `parseDiagramNode` 拿空白文本当 documentElement 失败 → 改成单行零空白占位符
- `#4` drawio save 实测走 `export` action event,**不是** `autosave`/`save`;bridge 必须三事件统一映射到 `{kind: 'xml', xml}`
- `#5` drawio `editor.modified` 默认 false;Save 按钮不能依赖 dirty
- 加上 drawio `parent.postMessage('ready', '*')` 字符串握手 → 加 `?proto=json` 切到结构化协议

详见 [docs/07-extensions.md §8](./07-extensions.md)。

---

## 8. PDF 渲染与 CJK 字体

应用内不提供 PDF 浏览扩展(pdf-viewer 已移除,见 §15),`.pdf` 双击走系统默认应用。PDF 只走**主进程侧的 `pdfjs-dist` Node 构建**,两处调用:[thumb-render.ts](../src/main/thumb-render.ts) 的 `renderPdfThumb(srcPath)`(跑在 whale-thumb utilityProcess,画到 `@napi-rs/canvas`)与 [fulltext.ts](../src/main/fulltext.ts) 的文本抽取。

**`pdfjs-dist` 主进程路径**([thumb-render.ts:24-37](../src/main/thumb-render.ts#L24-L37) 的 `cMapUrl` / `standardFontDataUrl` / `wasmUrl`;[fulltext.ts:28-32](../src/main/fulltext.ts#L28-L32) 只配 `standardFontDataUrl`):

- `thumb-render.ts` 的三个必须是**纯文件系统路径 + 结尾 `/`**(不是 `file://` URL):pdfjs 用 `fs.readFile` 读它们,`file://` 会 ENOENT 并悄悄丢掉标准字体 / CJK 字形;缺 `wasmUrl` 时 JBIG2 / JPEG 2000 的图片不解码、整页空白(见下文)
- 也不能用 `path.sep` 反斜杠 —— pdfjs 强制结尾 `/`
- [fulltext.ts](../src/main/fulltext.ts) 只抽文本,只配 `standardFontDataUrl`,交给 pdfjs 的是 `file://` URL(`pathToFileURL(...).href + '/'`),不配 `cMapUrl` / `wasmUrl`
- `builder.json` 必须带上 `pdfjs-dist` 的 `cmaps/` `standard_fonts/` `wasm/` 三目录:收进包里的 `files` 条目在 [builder.json:29](../resources/builder.json#L29),解包到磁盘的 `asarUnpack` 三行在 [builder.json:46-48](../resources/builder.json#L46-L48),改打包配置时别删

**仍然成立的限制**:Node 端**没有 CJK 字体替换表** —— 非嵌入字体(如 CAJ 导出 PDF 里的黑体/宋体标题)在缩略图里只能画成 notdef 方框(已接受的取舍,见 [docs/15](./15-perf-audit.md)「已接受的取舍」);文本型 PDF 的全文抽取不受影响。扫描型图片 PDF(JPEG 2000 / JBIG2 / CCITT 传真)的图片解码依赖 `pdfjs-dist/wasm/`:`renderPdfThumb` 缺 `wasmUrl` 时 pdfjs 丢弃图片后仍完成渲染,整页空白;由 JPEG 2000 / CCITT G4 样本回归([thumb-render.test.ts](../src/main/thumb-render.test.ts))守住。

---

## 9. 路径处理(macOS / Windows / 云)

- 三形态归一：macOS/Linux `/`、Windows `\`、云 `/`（无盘符）
- 比较前两侧统一去尾分隔符
- 大小写按平台归一:win32/darwin 折叠、linux 精确;平台策略只此一份:共享 [src/shared/path-fold.ts](../src/shared/path-fold.ts) 定义 `isCaseInsensitivePlatform` / `foldPath` / `isSameOrDescendantPath`(`caseInsensitive` 参数可显式覆盖),主进程 [path-fold.ts](../src/main/path-fold.ts) 用 `process.platform` 绑定默认参数,渲染层 [path-util.ts](../src/renderer/services/path-util.ts) 镜像同一策略(platform 优先、UA 兜底),dir-watcher 的全文索引根判断也用它
- Path 把 basename 解析反函数 `parentDir` 在 [src/renderer/services/path-util.ts](../src/renderer/services/path-util.ts)

---

## 10. allowedRoots / symlink 逃逸

`sync` symlink 让 allowedRoots 校验看似通过实际写入旁路:必须用 `fs.realpathSync` 解析目标(不存在则递归解析存在的父目录再拼尾部);`setAllowedRoots` 也对 root 做 `realpathSync`(不可达 fallback `path.resolve`)。注意 JS 的 `realpathSync` **不展开** 8.3 短名,而 `fsp.realpath` / `realpathSync.native` 会展开——两边的 realpath 结果不能直接互比;`setProtectedDirs` 因此把同一目录按两种拼写各登记一次(见 §39)。

**派生的元数据路径另有自己的闸**([src/main/meta-dir.ts](../src/main/meta-dir.ts),[docs/13](./13-security.md) §2):用户文件的路径过了 `realpath` 校验,不代表 `<dir>/.whale/…` 也过得了——位置里一个 `.whale` junction 就能把索引库、sidecar、缩略图等写到位置之外。元数据写入前从所属目录起逐段 `lstat`,遇到链接一律拒绝并提示把链接换成真实文件夹。**已知取舍**:用户自己把 `.whale` 做成链接(想把元数据挪到别处)的布局无法写入——标签 / 目录元数据 / 标签库仍读得到但改不了;索引算"未建",Build index 与 `whale_build_index` 报同样的错;缩略图不生成;内置编辑器因写不了修订备份而无法保存。把链接换成真实文件夹即恢复。位置根本身或中间目录是链接不受影响(那是合法布局,仍由用户路径的校验兜底)。

---

## 11. Mapique 瓦片加载 / CSP

底图灰屏的真凶是**两道独立 CSP**(主进程 `onHeadersReceived` header 和 `index.html` `<meta>`),浏览器取**交集**。两处 `img-src` 都须含 `https: http:`。

- OSM 瓦片国内不可达 → 默认高德(`mapTileUrl` 在 Settings → Mapique 可改)
- Leaflet 在 flex 布局里需根容器 `height:'100%'` + `AutoResize`
- 坐标系:存储 WGS-84;高德 WGS→GCJ、点图打标 GCJ→WGS(`src/renderer/domain/gcj02.ts` 迭代反算);OSM 不转

---

## 12. ThumbIcon 快速滚动卡 Skeleton

IO 回调 `observed` 标志必须**双向同步**:`isIntersecting: true` 复位 true,`false` 翻 false。否则快速滚过的 cell 永远停在 Skeleton,滚回视口也不会再填充。详见 [docs/06-thumbnails.md §4](./06-thumbnails.md)。

---

## 13. CAJ 文件

`CAJ\0` 子型内嵌 PDF 的对象流本身就不规范(不止 xref 坏,对象顺序、压缩、引用都可能异常),pdfjs 自动恢复解不出来 → `Invalid PDF structure`。CAJ 缩略图 / CAJ viewer 不实现,记录的根因是不把 GPL 的解析代码链接进应用——运行时依赖里 GPL 许可的只有内置 FFmpeg,而它是按进程调用的独立可执行文件(见 [LICENSES/ffmpeg.md](../LICENSES/ffmpeg.md))。`.caj` 双击走系统默认应用(CAJViewer / 浏览器);[docs/06-thumbnails.md](./06-thumbnails.md) 的 `caj` 条目同此。

---

## 14. allowedRoots 启动竞态 — TaskReminder / LocationIndex 触发"Refused: no configured locations"(2026-07-05)

✅ **症状**:启动期 console 固定报 `Task reminder check failed: Error: Error invoking remote method 'index:build': Error: Refused: no configured locations, cannot write C:\Whale\Test`,紧接着 `tagLibrary:read` 同样报一次。任务提醒永远不弹;HMR / 重启前都不恢复。

**根因**(顺序):

1. React **子 → 父** 触发 `useEffect`。`TaskReminder`(Root 的子树)在 `Root.tsx:108-116` 之前挂载并跑自己的 effect,把 `index:build(<Test>)` IPC 立刻发出去。
2. 同一帧稍后 `Root` 的 effect 跑,把 `setAllowedRoots([<Test>])` IPC 发出去。
3. 两个 IPC 在 renderer→main 通道里按发送顺序排队。**`index:build` 先到**,主进程 `allowedRoots.size === 0` → 抛 "Refused"(`src/main/allowed-roots.ts` 的 fail-closed 防御 `assertLexicallyWithinAllowedRoot`,见 [docs/02-file-io.md §6](./02-file-io.md))。
4. `setAllowedRoots` 接着到,把 `<Test>` 注册进 allowedRoots,但 `TaskReminder` 的 deps `[enabled, location, pendingTags]` 没变,**不会重跑**。
5. `TaskReminder.tsx:143` 的 `console.warn` 把错误吞掉,UI 不报。

[LocationIndexContextProvider.tsx](../src/renderer/hooks/LocationIndexContextProvider.tsx) 的 `build` 回调有同样的依赖,但只在用户点击"重建索引"时触发,通常晚于 Root 的 effect,所以表现不明显 —— 不修也不会出问题。

**守住它的代码**([src/renderer/services/allowed-roots.ts](../src/renderer/services/allowed-roots.ts)):

- `setAllowedRootsAndWait(roots)` 在 `Root.tsx` 调用,把 in-flight promise 记到模块级变量
- `waitForAllowedRoots()` 返回那个 promise;调用那一刻还没有登记在途时,先让出一个微任务再看一次(React 先跑子组件的 effect,首次挂载时子组件查 `inFlight` 早于 `Root` 推入 roots),仍没有才返回 `Promise.resolve()`。`TaskReminder` 在 `await ipcApi.buildLocationIndex(root)` **之前**先 `await waitForAllowedRoots()`
- `LocationTagLibraryContextProvider` 在 `await ipcApi.readTagLibrary(root)` **之前**同样先 `await waitForAllowedRoots()`(首次 Add Location 时 `tagLibrary:read` 同样早于根目录登记,会被拒绝并弹红条)

子 effect 已经把 IPC 排队了,await 的是**同一个** in-flight promise,不是新发一次,所以不增加一次 round trip。空 allowedRoots 的合法场景(用户没配 location)同样安全 —— TaskReminder 的 `!location` 短路,不会到 `buildLocationIndex`。

**替代方案未取**:`useLayoutEffect` 仍是子→父顺序;`setAllowedRoots` 提到 store 订阅层会让 `configureStore.ts` 依赖 `window.whale`;`ipcRenderer.sendSync` 同步 IPC 要扩 preload + main 且无硬需求。

**fail-closed 是预期行为**:没注册根目录就调写 IPC 本就该被 `assertWithinAllowedRoot` 拒(否则等于绕过安全护栏);只在 renderer 层把"发 IPC 的时机"对齐到"根目录到位"。

---

## 15. 已移除模块的归档教训(media-player / office-viewer / pdf-viewer / md-editor / html-viewer / json-viewer / font-viewer)

✅ 前四个扩展随 0.4.9 瘦身移除;html-viewer / json-viewer / font-viewer 随 2026-12-23 的 `fd83fc1` 移除(内置扩展只剩 drawio-editor、excalidraw-editor、heic-viewer、image-viewer、text-editor)。各自的历史坑清单随代码删除归档,只留仍然有效的通用教训:

- **media-player**:Chromium `<video>` / `<audio>` 的 native controls 栏(含画中画图标)是 shadow DOM,与 React 工具栏无关;排查"用户报告的按钮"先看 `tagName`,抑制单个按钮用 `controlsList` / `disablePictureInPicture` / `disableRemotePlayback`。
- **office-viewer**:通用资产(pdfjs 会话工厂、`computeDisplayScale` 三档缩放、a11y 模式)后随 pdf-viewer 一并移除;多页内容容器的高度管理走"溢出 + 滚动"而非"flex 平均压缩"——用户报"每页被挤成 1/N"几乎一定是子项默认 `flex-shrink: 1` 被压扁。
- **pdf-viewer**:pdfjs 的 API 同型异名(`PDFDocumentProxy.cleanup(): Promise` vs `PDFPageProxy.cleanup(): boolean`)照 `.d.ts` 抄,别凭记忆。**PDF 支持没丢**:缩略图(`thumb-render.ts`)与全文索引(`fulltext.ts`)仍走 pdfjs-dist,见 [docs/06](./06-thumbnails.md) / [docs/04](./04-search-index.md)。
- **md-editor**:postMessage 沙箱须校验 `e.source === contentWindow` 且 shape 匹配(规则见 [docs/07-extensions.md §9](./07-extensions.md));DOMPurify 放行属性要配 `FORBID_ATTR`;扩展 `applyTheme` 必须接受并解析 `'system'`(AGENTS.md 坑 #4)。
- **html-viewer / json-viewer / font-viewer**(2026-12-23,审阅记录 [docs/19 P3-40](./19-code-audit.md)):打包后的资源路径必须按**构建产物的 main 目录**解析、与扩展注册表同一算法——[ipc/extensions.ts](../src/main/ipc/extensions.ts) 的 `heicWasmPathFor(mainDir)` = `path.join(mainDir, '..', 'extensions', 'heic-viewer', 'libheif.wasm')`;主进程 bundle 是 `dist/main/` 下的单文件,源码里 `ipc/` 的目录层级打包后不存在,按源码层级再多退一层就 `ENOENT`。
- **dev 模式的扩展产物是 development 构建**:`npm run dev` 用 `build:extensions:dev` 出一次产物,`watch:extensions:dev` 盯着 `src/extensions/`(400 ms 去抖,整棵树原子替换,见 [docs/07 §1](./07-extensions.md));改完等 `Built N extension(s)` 再 `Ctrl+R` 刷新 iframe,已打开的 iframe 不会热替换。dev 产物未压缩、带 `.map`,第三方包仍解析到 production 入口(Excalidraw 不会切到 `dist/dev`);要验证压缩 / 分 chunk 或跑针对现有 `dist` 的冒烟之前先 `npm run build:extensions`。

## 19. webpack `module: 'esnext'` 把主进程 `createRequire` stub 成 undefined (2026-07-09)

> 编号说明:原 §16–§18(office-viewer / pdf-viewer / md-editor 的历史坑清单)已并入 §15 并删除;编号不重排,以免源码注释里的章节引用错位。

✅ **症状**:`npm run dev` / `npm start` 主进程启动即崩,electron 退出码 1,electronmon 崩溃循环,报 `App threw an error during load` → `TypeError: Cannot read properties of undefined (reading 'resolve')`(栈顶 [fulltext.ts](../src/main/fulltext.ts),经 `__webpack_require__` 被 IPC 模块拉起——当时是单文件 `src/main/ipc.ts`,现已拆为 [ipc/search-index.ts](../src/main/ipc/search-index.ts) 等按域文件,`fulltext.ts` 则由 [index-worker.ts](../src/main/index-worker.ts) 引入、在索引 worker 产物里运行)。

**根因**:为让 renderer 的 `React.lazy` 能 code-split,给 ts-loader 加了 `compilerOptions.module: 'esnext'`(让动态 `import()` 成为分割点)。这条**不能进主进程**:ESM 下 webpack 的 node-plugin 识别出 `import { createRequire } from 'module'` 的 `createRequire` 绑定,把 `createRequire(__filename)` **stub 成 `undefined`**(build 时无法解析 `__filename` 路径)。产物里 literally 是:

```js
const nodeRequire = /* createRequire() */ undefined;
```

随后 `nodeRequire.resolve('pdfjs-dist/...')` 当场炸。CommonJS 下 `import { createRequire } from 'module'` 编成普通 `require('module').createRequire`,webpack 不特殊识别,正常。

**守住它的代码**:[webpack.config.base.ts](../.erb/configs/webpack.config.base.ts) 的 `createBase({ esnext })` 函数:**只有 renderer 传 `esnext: true`**([renderer.dev](../.erb/configs/webpack.config.renderer.dev.ts) / [renderer.prod](../.erb/configs/webpack.config.renderer.prod.ts)),**主进程 + 扩展用 CommonJS**(`createBase()`,不传)。base 文件头部注释写有这条约束;产物应为 `const nodeRequire = (0, module_1.createRequire)(__filename);` —— 真 createRequire。

**教训**:

- stub 只出现在**运行时主进程 webpack 产物**里:`tsc --noEmit`、ts-node 单测(直接读 tsconfig)、prod `build:main`(只编译不跑)都不执行产物,**只有真跑起来才暴露**。webpack 配置改动(尤其 `module` / `target` / `node`)必须**真跑 `npm run dev` 验证主进程启动**,不能只靠 build / test。
- 主进程用 `nodeRequire`(`createRequire(__filename)`)的地方:[fulltext.ts](../src/main/fulltext.ts) / [thumb-render.ts](../src/main/thumb-render.ts) / [lazy-native.ts](../src/main/lazy-native.ts) —— 任何让它们走 ESM 的改动都会复现这个 stub。

## 20. 工具链硬化:测试自动发现 + pretest 类型闸门 (2026-07-09)

✅ **问题 A — 测试脚本漏跑**(数字为当时口径):`package.json` 的 `test` 曾是硬编码 91 个文件的手维护列表,磁盘 98 个 `.test.ts(x)` 里**8 个从未跑过**(含 [EntryContextMenu.test.tsx](../src/renderer/components/EntryContextMenu.test.tsx) / [PeriodTagDialog.test.tsx](../src/renderer/components/PeriodTagDialog.test.tsx) / gantt hooks / [locations.test.ts](../src/renderer/reducers/locations.test.ts) / [migrate-date-tags.test.ts](../src/main/migrate-date-tags.test.ts) / 2 个 drawio 脚本测试),外加 1 个幽灵条目指向不存在的 `text-viewer/text-stats.test.ts`。[TaskView.test.tsx](../src/renderer/components/TaskView.test.tsx) 虽在列表里但 12 个 case 全失败(缺 `IOActionsContextProvider` 包裹),`npm test` 一直是红的 —— 只是没被当硬闸门。

**守住它的代码**:[scripts/run-tests.cjs](../scripts/run-tests.cjs) 用 glob 自动发现 `src` + `scripts` 下全部测试交给 `electron --test`,新增测试无需改 package.json;2 个测试文件补全了 provider 包裹(对照一直绿着的 [KanbanView.test.tsx](../src/renderer/components/KanbanView.test.tsx))。当前规模见 [docs/01 §10](./01-architecture.md)。

✅ **问题 B — 构建全链路不做类型检查**:所有 `build:*` 带 `TS_NODE_TRANSPILE_ONLY` + ts-loader `transpileOnly`,无 pretest 钩子。`src/main` 里曾有一处类型导入路径错(`../../../shared/whale-meta`,多一层 `../`):运行时是 type-position 被擦除所以不崩,但 `tsc` 报错 —— transpileOnly 构建下不会被发现。

**守住它的代码**:`"pretest": "npm run type-check"`。`npm test` 先跑 `tsc --noEmit` 再跑测试;pretest 拦下过 `markExifProcessedMany` 漏改 `WhaleApi` 接口([ipc-types.ts](../src/shared/ipc-types.ts))。

**教训**:`transpileOnly` 下 pretest 是**唯一**的类型校验点;给桥(`window.whale` / `WhaleApi`)加方法必须三处同步改:[preload.ts](../src/main/preload.ts)(实现)+ [ipc-types.ts](../src/shared/ipc-types.ts)(接口)+ [ipc-api.ts](../src/renderer/services/ipc-api.ts)(renderer 侧)—— pretest 会拦下漏改。

## 21. dev 缺 `splitChunks` → React.lazy 视图 chunk 带第二份 React → "Expected static flag was missing" (2026-07-10)

✅ **症状**:dev 下切到 lazy 视角(Gallery / Calendar / Mapique / KnowledgeGraph 等)时控制台抛 `Internal React error: Expected static flag was missing. Please notify the React team.`(栈 `at GalleryCell ... at GalleryView ... at Suspense ... at FileList ...`,react-dom 开发模式);prod 不报。

**根因**:[webpack.config.renderer.dev.ts](../.erb/configs/webpack.config.renderer.dev.ts) 缺 `splitChunks` 时,webpack 默认(async-only)会把 **React 打第二份进每个 `React.lazy` 视图 chunk**。lazy 组件的 JSX(用它自己那份 `react/jsx-runtime` 实例生成)交给入口的 React 渲染时,JSX 静态 flag 对不上 → react-dom dev 抛错。prod 的 `splitChunks: { chunks: 'all' }` 把 React 去重成一份,所以只有 dev 漏配才出问题。

**守住它的代码**:dev 配置的 `optimization: { splitChunks: { chunks: 'all' } }`,和 prod([webpack.config.renderer.prod.ts](../.erb/configs/webpack.config.renderer.prod.ts))对齐 —— React 去重成单个共享 vendor chunk,所有 lazy 视图共用同一份。配置改动需重启 dev server(HMR 不重载配置)。

**教训**:给 renderer 加 `React.lazy` 拆包(见 [docs/01 §8](./01-architecture.md))后,**dev 配置也要同步 `splitChunks`**,否则 dev 下多份 React 触发这个内部错。和 §19(createRequire)一样,这类 webpack 配置问题只有真跑起来才暴露 —— dev / smoke test 验证不可省。

## 22. 自定义命令:Windows 路径含 `%` 被拒(2026-07-12)

**症状**:右键一个文件名含 `%` 的文件(如 `data%20file.csv`)→ "命令" 子菜单跑用户命令 → toast `commandPathBlocked`,命令不运行。

**根因**(设计取舍,非 bug):cmd.exe 默认下,双引号 `"..."` 内的 `%VAR%` 仍会展开成环境变量(如 `%PATH%`)。`%%` 转义**只在 .bat 批处理内有效**,`cmd /k "<cmd>"` 单条命令内无法可靠转义 `%`。文件名里的 `%` 因此可能注入环境变量内容 → 命令注入面。

**处理**:[runUserCommand](../src/main/shell-command.ts) 在替换前检测 `targetPath.includes('%')` → 直接拒,renderer 映射到 `commandPathBlocked` 文案。`!`(cmd 默认 delayed expansion 关)放行。99.99% 文件名不含 `%`。用户解法:重命名文件去掉 `%`,或改用不含 `${path}` 的命令。

**通用教训**:任何"用户模板 + 文件路径替换进 cmd"的功能,`%` 是 cmd 引号套不住的唯一元字符 —— 要么拒(当前方案)、要么改走 PowerShell(`psQuote` 单引号全安全,见 [fs-write.ts runOsZip](../src/main/services/fs-write.ts))、要么写临时 .bat(批处理内 `%%` 生效)。详见 [docs/13 §8](./13-security.md)。

---

## 23. utilityProcess 子进程:`parentPort` 在 `process` 上不在 `electron` 导出上;且 fork 能直读 app.asar(2026-07-13,P0-2 索引迁出主进程)

✅ **症状**:SQLite / FTS5 / EXIF 管线迁进 `utilityProcess`([index-worker.ts](../src/main/index-worker.ts))后,type-check 过、dev 不报错,但 worker **一启动就 `exit code 1`**,所有 `index:*` / `fulltext:*` / `exif:*` IPC 全 reject「index worker exited unexpectedly」。worker 惰性 spawn(首次索引请求才拉起),dev 下不触发索引就不暴露。

**根因(三个独立坑,前两个打包才触发,第三个 dev 才触发)**:

1. **`parentPort` 取错地方**:utilityProcess 子进程里写 `import { parentPort } from 'electron'`(运行时即 `require('electron').parentPort`)是 `undefined` —— Electron 42 的 `parentPort` **只在 `process.parentPort` 上**(Electron 的 `.d.ts` 把类型挂在 electron 导出上 → TS 不报错,值却不在)→ `if (!parentPort) throw` → 启动即崩。探针实证:`{ hasProcessParentPort: true, hasElectronParentPort: false }`。
2. **`utilityProcess.fork` 能直读 asar**:utilityProcess 是 Electron 原生进程、asar 感知(不同于 `child_process.fork`,见 electron#2708);worker entry **不在 `asarUnpack`**(只原生 node_modules 解包了)。`index-worker-spawn.ts` 若把「外部 node 读不了 asar」的教训套到它身上、做 `app.asar → app.asar.unpacked` 重写,路径就不存在 → 打包版 fork ENOENT。dev 无 asar,不触发。
3. **dev 下 `app.getAppPath()` 是项目根**:用 `path.join(app.getAppPath(), 'dist', 'main', ...)` 拼 worker 路径,打包时 `getAppPath()` = `app.asar`,拼出来对;但 **dev(electronmon 跑 `.`)`getAppPath()` 返回项目根 `c:\WhaleTag`**,拼出 `c:\WhaleTag\dist\main\index-worker.js`(不存在,真文件在 `release/app/dist/main/`)→ dev fork `ERR_MODULE_NOT_FOUND`。打包不触发。

**守住它的代码**:
- [index-worker.ts](../src/main/index-worker.ts):`const parentPort = process.parentPort`(主进程里 `process.parentPort` 为 `null`,守卫仍挡得住误从主进程加载)。
- [index-worker-spawn.ts](../src/main/index-worker-spawn.ts):**锚定 `__dirname`**(worker 和 main.js 同目录;webpack `node.__dirname:false` dev+prod 都开着 → dev=`release/app/dist/main`、打包=`app.asar/dist/main` 都对),不用 `app.getAppPath()`;不做 asar 重写(fork 直读 app.asar)。
- [index-db.ts](../src/main/index-db.ts) 生产守卫同样用 `!process.parentPort`(Electron 类型:非 utility 进程为 `null`,不是 `undefined`)。

**冒烟验证**:打包版 `utilityProcess.fork('…/app.asar/dist/main/index-worker.js')` → `ready` → `index:status` / `index:build` 往返 OK(`better-sqlite3` 从 app.asar 正常加载);dev 版 fork `release/app/dist/main/index-worker.js` 同样 OK。三个坑 type-check 全过、dev 只触发第 3 个、打包只触发前两个。

**通用教训**:
- utilityProcess 子进程的 parent port 用 `process.parentPort`,**不要** `import from 'electron'`——类型在、运行时值不在。Electron 类型声明误导的高发区。
- `utilityProcess.fork`(Electron 原生)≠ `child_process.fork`(纯 Node)。前者 asar 感知,后者读不了 asar(electron#2708)—— 对 asar 内 entry 做 `app.asar → app.asar.unpacked` 重写只对外部 node 子进程成立,utilityProcess 反而会 ENOENT。
- **`app.getAppPath()` 在 dev 和打包返回值不同**(dev = 启动目录/项目根,打包 = `app.asar`)。要拿「和 main.js 同目录的文件」,锚定 `__dirname`(前提 webpack `node.__dirname:false`),别用 `getAppPath()` 拼。
- utilityProcess / 打包相关改动,type-check 发现不了;dev 和打包各自的坑只有各自冒烟才暴露。**`npm run dev` 触发一次索引 + `npm run package` fork 冒烟,两个都要做**。详见 [docs/15 P0-2](./15-perf-audit.md)。

## 24. 启动时序:主进程 bootstrap 早于渲染层 roots 推送,启动迁移静默空跑(2026-07-18)

✅ **症状**:`wsd.json` / `wsm.json` 里的老前缀日期标签(`today-YYYYMMDD` 等)从未被迁移;启动日志恒为 `scanned=0 migrated=0`。

**根因**:`bootstrap()`([main.ts](../src/main/main.ts))当时在 `createWindow()` **之前**调 `runMigration(getAllowedRoots())`,而 allowedRoots 只能由渲染层挂载后经 `fs:setAllowedRoots` 推送([Root.tsx](../src/renderer/containers/Root.tsx) → [fs-roots.ts](../src/main/ipc/fs-roots.ts))—— 启动时集合必为空,`runMigration` 对空数组直接 early-return。type-check / 单测全绿(单测直接传 roots 调 `runMigration`,不经启动路径),只有全链路审阅才暴露。

**守住它的代码**:触发点在 `fs:setAllowedRoots` handler —— 首次**非空**推送时 `triggerStartupMigration(getAllowedRoots())`([migrate-date-tags.ts](../src/main/migrate-date-tags.ts));模块级 once-guard 防后续 location 增删的重推送重跑,空推送不消耗 guard(渲染层 rehydration 前可能先推一次 `[]`)。守住它的是 [migrate-date-tags.test.ts](../src/main/migrate-date-tags.test.ts) 的 `triggerStartupMigration` once-guard 用例。

**教训**:主进程 `bootstrap()` 里任何依赖**渲染层推送状态**(allowedRoots / settings)的逻辑,启动时拿到的都是初始空值 —— 这类"启动即跑"的任务必须挂到首次推送之后,或像 `TaskReminder` 那样 `waitForAllowedRoots()`。详见 [docs/03 §11](./03-tagging.md)。

## 25. console.* 写死管道 → EPIPE 未捕获异常(2026-07-19)

✅ **症状**:dev 长时间运行 + electronmon 多轮重启后,打开地图视角触发 `Uncaught Exception: EPIPE: broken pipe, write`,栈顶停在 `extractGps` 的 per-file `console.debug`。

**根因**:主进程 `console.*` 写的是父进程(electronmon / concurrently)持有的 stdout/stderr 管道;父进程死了管道即断 —— dev 多实例堆积(docs/01 §8)时必现。此后任何一次 console 写入都 EPIPE 并冒成未捕获异常。地图视角只是触发点:它给每张图调 `extractGps`。

**守住它的代码**:① [exif.ts](../src/main/exif.ts) 不打 per-file `console.debug`(批量扫描下本来就是刷屏);② [main.ts](../src/main/main.ts) 顶部的全局 EPIPE 守卫 —— `process.stdout/stderr.on('error')` 只吞 EPIPE、其余上抛;GUI 应用丢日志好过崩溃。

**教训**:主进程任何 `console.*`(含 `process.stdout.write` 直写)都是潜在 EPIPE 崩溃点;per-file 调试日志不进库。清场重启(docs/01 §8)只缓解,守卫才是根治。

## 26. 组件在 hooks 之前 early-return → 条件态切换时 hooks 数变化,React 整树崩溃(2026-07-22)

✅ **症状**:Kanban 视角打开 `WorkflowManagerDialog` 删掉最后一个阶段(或反过来,空阶段配置下新增首个),整个视角被 ErrorBoundary 接管,报 `Rendered fewer hooks than expected`。

**根因**:[KanbanView.tsx](../src/renderer/components/KanbanView.tsx) 的 `if (stages.length === 0) return <空态/>` 若写在全部 `useMemo`/`useState`/`useCallback` **之前**,`stages.length` 0↔N 切换就改变 hooks 数,违反 Rules of Hooks。

**守住它的代码**:空态 return 在所有 hooks 之后(空态下 `WorkflowManagerDialog` 保持挂载,用户可就地补回阶段);回归测试 `KanbanView.test.tsx #2b` 锁住 empty→populated→empty 双向切换。

**教训**:任何"空态提前 return"都必须放在组件 hooks 链末尾(或改为 JSX 条件分支)。MatrixView 本来就是对的;新写视角组件时把空态当一等分支审。

> 同类陷阱(已修):悬停打开的 MUI 嵌套子菜单,**子 Menu 的 ModalRoot 是 fixed inset-0 全屏层**,会盖住父菜单项制造幻影 mouseLeave/Enter 循环(飞窗闪烁)——flyout root 须 `pointer-events:none`(paper 恢复 `auto`)。详见 [docs/13 §8](./13-security.md) 菜单形态条。

## 27. 用本地化文案前缀匹配推断 toast 严重度 → 五种语言全部误判(2026-07-22)

✅ **症状**:ja/ko 界面下所有 toast(包括真错误)显示绿色"成功";en/zh 下"移动/打包成功"反而显示红色错误。

**根因**:FileList 的 Snackbar 拿 notice 文本去 `startsWith(t('tagsApplied',{count:0}).split('0')[0])` 等判断 severity。ja/ko 译文以 `{{count}}` 开头 → 前缀为空串,`startsWith('')` 恒真(全绿);`movedItems`/`packaged` 不在白名单 → 成功消息落到默认 error(全红)。

**守住它的代码**:notice 结构化 `{ text, severity, openTrash? }`,严重度由产生处显式携带(`showNotice(msg, severity?, opts?)`,默认 error;`useListCommands` 同步)。**语义绝不从展示文案反推** —— 尤其文案是多语言可变的。

**同类陷阱**(已修):DirectoryTree 删除确认固定用 `confirmDelete`("不可撤销")而底层默认走回收站,文案与行为不符 —— 文案必须与 `deleteToTrash` 实际行为分支一致。

## 28. MUI Snackbar 关闭时仍渲染子元素 + 项目级 strictNullChecks 未开 → 空引用崩溃编译期不可见(2026-07-22)

✅ **症状**:FileList 渲染即崩 `TypeError: Cannot read properties of null (reading 'severity')`,整树被 ErrorBoundary 接管。

**根因**:两条叠加 —— ① MUI `Snackbar` 为了退出过渡,**`open=false` 时也保持子元素挂载**,子元素内的任何表达式都会在 `notice === null` 时执行;notice 结构化时把 `notice?.severity` 写成了 `notice.severity`。② 当时项目 `tsconfig.json` **未开启 `strict` / `strictNullChecks`**,`T | null` 上直接读属性编译不报错 —— 这类崩溃在 `npm run type-check` 下完全不可见。

**守住它的代码**:Snackbar 子元素内的可选链(`notice?.severity ?? 'info'` / `notice?.text ?? ''` / `notice?.openTrash`),并有注释说明子元素常驻挂载。

**教训**:① Snackbar 的子元素是"常驻渲染"的,任何读状态的表达式都必须 null-safe(或把条件判断挪到 Snackbar 外面,代价是失去退出动画)。② 评审 `| null` 状态的渲染路径时要主动找 naked property access。

`tsconfig.json` 现已开启 `strict`(含 `strictNullChecks`),`scripts/` 也在 `tsc` include 内(见 [docs/19](./19-code-audit.md) P1-25):② 的"编译器看不见"前提已不成立,但 ① 的结构性风险仍在。

## 29. pdfjs 自定义 range transport 必须 `extends PDFDataRangeTransport` —— 鸭子类型被 `instanceof` 静默吞掉(2026-07-25)

✅ 消费方 pdf-viewer 已随 0.4.9 瘦身移除,`WhaleRangeTransport` 与 `fs:readFileRange` 桥随之删除,本条归档。通用教训仍然有效:第三方库的"鸭子类型接口"一律先查源码有没有 `instanceof` 品牌检查(pdfjs 尤甚);命中检查时不会报"类型不对",而是报一个误导性的"参数缺失"(如 `getDocument` 的 `expected either 'data', 'range', or 'url'`)。

## 30. 测试在 jsdom 之前静态加载 MUI → Emotion 选到 SSR 包装,出现 ref / Grow 告警(2026-11-22)

✅ **症状**:`CalendarView.test.tsx` / `EntryContextMenu.test.tsx` 在 `globalJsdom()` 之前就静态 `import` 被测组件,组件链带入 MUI;测试输出 `Function components cannot be given refs` / `Expected an element that can hold a ref` 以及 Grow / 过渡相关告警。生产构建与真实窗口没有这些告警。还有**不指向原因**的一种(2026-12-21,[TagCloudToolbar.test.tsx](../src/renderer/components/tag-cloud/TagCloudToolbar.test.tsx) 与 [TagCloudContextMenu.test.tsx](../src/renderer/components/tag-cloud/TagCloudContextMenu.test.tsx) 的头一版):`fireEvent.mouseDown` 按在 MUI `Select` 的组合框上,候选列表始终不打开——`SelectInput` 里那个带 ref 的 styled 元素没拿到 ref(`displayRef.current` 为 null),`handleMouseDown` 调过 `preventDefault()` 之后就地返回,什么都不报。

**根因**:Emotion 在模块求值时根据 `typeof document` 选择实现;测试文件顶部的静态 import 先于 `before()` 里的 `globalJsdom()` 执行,于是选中 SSR 版 `withEmotionCache`(非 `forwardRef` 包装),之后 Tooltip / Menu / Select 再传 ref 就告警。这是测试装载顺序问题,不是组件实现问题。

**守住它的代码**:测试把被测组件声明成 `let` 类型(`CalendarView` 另含被间接带入的 `IOActionsContextProvider`),在 `before()` 里 `globalJsdom()` 之后 `await import(...)`;并断言 `console.error` 捕获的上述两类 ref 告警在渲染后为空。生产组件不改 —— 浏览器 / Electron 中 DOM 始终先于 MUI 模块求值。[TagCloudToolbar.test.tsx](../src/renderer/components/tag-cloud/TagCloudToolbar.test.tsx) 与 [TagCloudContextMenu.test.tsx](../src/renderer/components/tag-cloud/TagCloudContextMenu.test.tsx) 同样到 `before()` 里才加载组件(`createRequire(__filename)` 加 `require_('./…')`,与动态 `import` 等价)。

**教训**:jsdom 测试的契约是"先建 DOM,再加载 MUI";文件顶部的静态 `import` 会绕过 `before()` 的时序。新增涉及 MUI 过渡组件的测试时,沿用动态 import,别为了 import 好看把顺序改回去。

## 31. 多 entry 的 `[runtime]/chunks` 会让扩展 chunk URL 变成 `_/chunks`(2026-11-22)

✅ **症状**:磁盘上 chunk 正确落在 `excalidraw-editor/chunks/`,但 Excalidraw 的动态 import 请求 `_/chunks/<id>.<hash>.js`,真实扩展 404;只检查文件名、bundle 体积或不打开扩展的 GUI 回归会误判通过。

**根因**:webpack 多 entry 构建在 chunk 加载运行时的 `data.runtime` 不是字符串,`TemplatedPathPlugin` 会把 `[runtime]` 替换成字面 `_`;资源落盘与 URL 生成走了不同的 runtime 取值。直接删掉 `[runtime]` 又会把多扩展 chunk 写到共同根目录,按 `whale-extension://<extId>/` 解析仍找不到,跨扩展 splitChunks 还会破坏自包含边界。

**守住它的代码**:[webpack.config.extensions.ts](../.erb/configs/webpack.config.extensions.ts) 让每个扩展使用独立 compiler 与 `output.path=<outRoot>/<extId>/`(`outRoot` 默认 `dist/extensions`,构建脚本可经 `WHALE_EXTENSIONS_OUT` 指到暂存目录),统一 `chunkFilename='chunks/[id].[contenthash].js'`、`publicPath=''`;`splitChunks:{chunks:'async'}` 只在当前扩展内去重。验收必须执行真实 Excalidraw/Mermaid 冒烟,并把 `requestfailed` / `pageerror` / console error / 404 纳入断言,不能只看构建产物存在。

## 32. Excalidraw 0.18.1 的 API 早于 initializeScene,首份 fileContent 会被空场景覆盖(2026-11-22)

✅ **症状**:打开已有 `.excalidraw` 时偶发空白画布;宿主已下发 fileContent,扩展也没有报错,但编辑器停在空场景,此时保存会把空场景写回磁盘。

**根因**:Excalidraw 0.18.1 在异步 `initializeScene` 完成前就暴露命令式 API;扩展收到首份 fileContent 后立刻 `updateScene`,初始化完成的空场景又把它覆盖。把内容暂存到 `pending` 再等 API ready 仍有同样的时序窗口。

**守住它的代码**:首份 fileContent resolve 进一次性 `initialData` Promise,由 `<Excalidraw initialData={loadInitialData}>` 在初始化阶段原子恢复 `{elements, appState, files}`;`consumed` 之后的 fileContent 才走 `applyScene`。上游 `restore` 是 total 函数,所以非空 JSON 先经 `parseExcalidrawScene` 验证 `type==='excalidraw'` 且 `elements` 缺省或为数组,拒绝 `{}`、library export 等 fail-open 输入。解析/形状/恢复失败向宿主 post `{type:'error',fatal:true,path}` 并重新抛出(不静默 `restore({})`);只有恢复成功才设置文件路径,扩展内部和宿主 Save 均被阻断。失败时关闭保存立即返回 false(不等 15 秒);宿主显示可 Retry 的错误界面,Retry 同时清空旧 revision 与自写回读快照,成功恢复后强制 dirty=false 对账,因此失败后的空画布不能覆盖源文件。

**教训**:第三方编辑器的命令式 API “已出现”不等于“初始化已完成”;场景/文档类数据优先走组件提供的 initialData 入口,而不是抢在初始化前 update。

## 33. 保存后的 fs.watch 回读会把编辑器重载回去(2026-11-22)

✅ **症状**:Excalidraw 保存成功、宿主 dirty 已清,但紧接着 Mermaid 插入的预览或内容消失/标签被重载;外部编辑器修改同一文件时又必须刷新。

**根因**:主进程 `fs.watch` 把本次写盘也当外部变化回读,ExtensionHost 收到与刚写入内容完全相同的 `fileContent` 后重新下发,编辑器按“外部刷新”重建场景。

**守住它的代码**:宿主用 `lastWrittenContentRef` 记录最近一次成功 `writeFileWithRevision` 的内容([useHostEnvelopes.ts](../src/renderer/components/extension-host/useHostEnvelopes.ts) 下发前比较,[useExtensionSave.ts](../src/renderer/components/extension-host/useExtensionSave.ts) 写盘成功后更新,[useExtensionBoot.ts](../src/renderer/components/extension-host/useExtensionBoot.ts) 在 `retryExtensionLoad` 时清空);仅当 `ready` 且新 `fileContent` 与记录不相等时才下发。出现不同内容时先作废旧自写快照再刷新,避免 B(自写)→C(外部)→B(外部) 把最后的 B 错当重复回读;切换文件或 `retryExtensionLoad` 时也会清空记录与旧 revision,重试后即使内容逐字相同也会重新下发。

**教训**:自写回读抑制要按“内容相等”而不是按路径或时间窗口:路径比较会漏掉同一文件的外部真实修改,时间窗口则依赖 fs 事件延迟;同时自写快照不能永久粘性,第一份不同内容必须将其作废,否则后续外部改回旧字节会被误吞。

## 34. React.lazy 的 import 被拒后不会自愈,需要重建 lazy 组件(2026-11-22)

✅ **症状**:开发态或打包态某次 chunk 请求失败(404 / 网络 / CSP)后,高级搜索或扩展页一直停在错误态;再点按钮也不会重新请求。

**根因**:`React.lazy` 会把 rejected import 缓存在组件类型上;同一个 lazy 组件再次渲染仍抛同一错误,只清 ErrorBoundary 的 error state 不够。

**守住它的代码**:SearchBar / MainLayout / [PerspectiveErrorBoundary.tsx](../src/renderer/components/file-list/PerspectiveErrorBoundary.tsx) 用 `attempt` 计数 + `useMemo(() => lazy(loader), [attempt])` 在重试时创建新的 lazy;[ErrorBoundary.tsx](../src/renderer/components/ErrorBoundary.tsx) 的 `resetKey` / `onError` / `fallback`,重试时同时清错误态并递增 attempt(回归测试 [ErrorBoundary.test.tsx](../src/renderer/components/ErrorBoundary.test.tsx))。MainLayout 的 fallback 保留 `ExtensionTabBar`(可切 tab/关闭),SearchBar 的 fallback 提供错误提示与重试按钮;Suspense fallback 使用不透明背景。正常 tab 切换仍复用同一 lazy 组件,不重挂 iframe。

**教训**:lazy chunk 失败恢复要同时处理“错误边界状态”和“lazy 组件身份”;只 reset boundary 会立刻再次抛错。

## 35. editState 改 tabId 键后,关闭/监听/LRU 仍按 filePath 查询(2026-11-22)

✅ **症状**:文本编辑器已显示 dirty `•`,关闭后台标签却不出现保存确认;外部文件刷新可能覆盖未保存内容,达到 8 个标签上限时 dirty 标签也可能被 LRU 静默驱逐。

**根因**:`extensions.editState` 为支持同一文件在不同扩展中独立编辑,键是 `makeTabId(filePath, manifestId)`;关闭确认、保存后复查、fs.watch dirty 检查和 `pickLruEvict` 若仍按 `filePath` 查询,全部读取不到对应 dirty 状态。

**守住它的代码**:`isTabDirty(editState, tabId)`([extension-tabs.ts](../src/renderer/hooks/extension-tabs.ts),用例见 [extension-tabs.test.ts](../src/renderer/hooks/extension-tabs.test.ts))统一关闭/保存/监听/flush 查询;LRU 接收 `dirtyTabIds` 并用 `tab.id` 判断。共置测试覆盖同一路径两个扩展互不影响及 dirty LRU 保护;真实 packaged GUI 冒烟覆盖后台脏标签 Cancel 后焦点恢复与内容保留。

**教训**:修改状态键是跨读写双方的契约变更;必须 grep 所有读取点和淘汰策略,不能只改 reducer 与写入端。

## 36. Windows 文件夹共享的已知边界与取舍(2026-12)

功能行为见 [./22-win-share.md](./22-win-share.md),安全保证见 [./13-security.md §14](./13-security.md)。这一节只记"决定不做 / 暂时这样"的部分:

- **每次应用都是一次 UAC**:Windows 没有"记住"选项;面板只在草稿有改动时才允许点「应用」,避免无谓的提权。
- **不改系统全局开关**:Windows「密码保护共享」、网络发现、防火墙规则都由用户自己在系统里决定,WhaleTag 只创建 / 修改这一个共享。
- **只托管自己创建的东西**:共享与账户的 Description 里带 `WhaleTag folder share` 标记;没有标记的同名账户可以**被授权**访问,但密码永不由 WhaleTag 改写、账户永不被删除——这类账户要走「不带密码」的行。
- **密码不落盘**:只在 Apply 的内存与一次性临时目录(进程退出前删除)里存在;改密码必须每次重新输入。
- **仅 Windows**:macOS / Linux 没有对应实现,面板显示不可用。
- **使用者看板只认 WhaleTag 写过的说明**:对方用 Windows 自己的「高级共享」或旧版 WhaleTag 共享出来的文件夹能通过「添加网络位置」加成位置,但不会有看板——看板靠共享文件夹里的 `.whale/wss.json`。
- **发现只扫本机所在的网段**:子网掩码收窄到 /22–/24,隔在路由器或 VPN 后面的共享找不到,需要在地址框里手输 `\\计算机\共享`;反向解析不出名字的计算机只显示 IP。
- **「记住账户」= Windows 凭据管理器**:勾选后账号密码存在系统里(不是 WhaleTag),资源管理器与其他程序也能直接用这份凭据;不勾则只对本次连接有效,重启后位置可能要重新登录。
- **一台计算机一种身份**:Windows 不允许同一台计算机同时用两个账号连接;遇到 1219 由用户选择是否断开旧会话,这会中断其他程序里正开着的该计算机上的文件。
- **留言不能改,可以删**([docs/22 §8](./22-win-share.md)):一条留言写成一个文件后 WhaleTag 没有改写它的路径;`share:deleteMessage` 先给当前身份写共享删除标记并只隐藏自己的视图,作者与全部接收者都删除后才永久移除留言文件;只读共享不能写标记。没有回复、附件与系统通知,新留言靠面板上的未读数发现,最迟约 5 秒后出现(`.whale` 下的变化不上报目录事件,面板可见时每 5 秒重读一次,窗口重新获得焦点或变为可见时也立即重读)。
- **使用者一侧的留言账号是手选的**:WhaleTag 不去问 Windows 当前连接用的是哪个账号(`Get-SmbConnection` 需要管理员权限),选错只影响自己发出去的留言署名;留言的作者一栏取自文件本身,没有签名校验。
- **提权期间的链接复查只守「要共享的文件夹」**:`APPLY_SCRIPT` 动手之前从每个要共享的文件夹向上查一遍链接(junction / symlink / 挂载点),UAC 提示框期间被调包的文件夹整次拒绝;只做移除的方向(被移除共享的旧文件夹、被移除用户的授权回收)不查——最坏是替一个受管账户在别处撤掉授权,不会多共享出任何东西。按 NTFS file-id 对账能连这一半也守住,但要 `fsutil` / `Add-Type`,没有做([docs/22 §9](./22-win-share.md))。

---

## 37. 旧编辑器标签页保存会把已改名文件"复活"(2026-11-23)

✅ **症状**:在扩展编辑器打开文件后,用文件区(或编辑器自身)把文件重命名 / 删除,再回到旧标签页保存:保存"成功",但旧文件名被重新创建出来,目录里出现重复文件。

**根因**:`ext:writeFile` → `writeFileWithRevision` 若只做 allowedRoots 校验 + 修订备份 + 原子写、不校验目标文件是否仍存在,而 `atomicWriteText` 的 tmp + rename 只要求父目录存在,旧路径就会被重新创建。

**守住它的代码**:`writeFileWithRevision` 在备份前用 `existsSync` 校验父目录与目标,缺失抛带路径的 `ENOENT`;渲染层 [useExtensionSave.ts](../src/renderer/components/extension-host/useExtensionSave.ts) 的 `handleSave` 捕获后以 `extensionSaveError` 提示并保持 dirty。渲染层重命名成功后先关闭旧标签页(P1),主进程守卫兜住其他旧标签页 / 竞态路径。

**教训**:凡是"用户给定路径"的写入口,都要先确认该路径仍指向用户以为的对象——"写成功 = 文件存在"不成立于被删 / 被改名的路径。检查与写入之间的 TOCTOU 窗口无法完全消除,但把静默复活变成可见失败已经消灭了数据语义错误。

## 38. 目录树落后于主列表:Windows 下 watcher 路径分隔符错配 + 刷新缺口(2026-11-25)

✅ **症状**:主文件列表已经显示新建 / 导入 / 打包出来的文件,左侧目录树要等很久才出现,有时一直不出现;在资源管理器里往子目录里放文件,目录树永远不变;耗时操作(导入、批量移动、打包)结束后主列表偶尔跳回旧目录。

**根因**(多条叠加):

1. **键错配(Windows 主因)**:目录树缓存键是主进程 `path.join` 拼出的反斜杠路径(`C:\Data\a`),而 watcher 事件被渲染层拼成「位置根路径 + `/` + 相对路径」的**混合分隔符**路径(`C:\Data\a/x.txt`),`parentDir()` 遇到混合路径按正斜杠切分得到 `C:/Data/a`,再与缓存键做精确字符串比对 → 永远不相等 → 外部变更从不触发重读,根目录那一层也一样(`C:\root/x.txt` 算出的父目录是 `C:/root`,而根的缓存键是 `C:\root`)。混合分隔符夹具见 [directory-tree-refresh.test.ts](../src/renderer/components/directory-tree-refresh.test.ts)。
2. **显式刷新缺口**:主列表在操作后 `refresh()`,目录树却只靠 watcher 兜底。`createFile`、带标签新建的文件分支、`importExternalFiles`、打包(`zipEntries` / `zipDirectory`)若都不调 `refreshTree`,而目录树列出文件(`showFiles = true`),这些正是看得见的不一致;兜底通道本身慢(主进程 500 ms 去抖 + 渲染层 300 ms 去抖),又在第 1 条下整个失效。
3. **"整棵树都可能变了"被当成普通路径**:主进程对 `filename == null` 广播 `paths: ['']`,目录树只把 `paths.length === 0` 当溢出,`''` 被拼成根路径本身,算出的父目录匹配不到任何已加载键 → 什么都不重读。
4. **没有过期响应保护**:同一文件夹两次 `listDirectory` 在途时谁后返回谁赢,旧快照可能盖掉新快照。
5. **主列表 `refresh` 的闭包过期**:`useCallback(() => load(currentDirectoryPath), [currentDirectoryPath, load])` 捕获发起时的目录,耗时操作在用户导航走之后才结束,调用旧闭包 → 列表被拉回旧目录,而目录树 / 面包屑停在新目录。
6. **去抖会被无限推迟**:两处渲染层 watcher 去抖都是"每来一个事件就重置定时器",没有最长等待。

**守住它的代码**:加载 / 缓存 / 刷新逻辑在无头 hook [useDirectoryTreeModel.ts](../src/renderer/components/useDirectoryTreeModel.ts)(reducer + 请求令牌表;`DirectoryTree.tsx` 经它驱动),规则见 [docs/10-ui.md §17](./10-ui.md);路径匹配统一走 [directory-tree-refresh.ts](../src/renderer/components/directory-tree-refresh.ts) 的 `foldDirKey`(分隔符归一,仅大小写不敏感的文件系统才折叠大小写),`changedParentsToReload` 返回**缓存键的原拼写**;`['']` 与 `[]` 都按"重读全部已加载目录"处理;每个文件夹的响应只在它仍是该文件夹最新请求时落地;所有改目录内容的 IO 入口显式 `refreshTree(path)`,`refreshTree()` = 重读整棵已加载的树(手动刷新同步使用);主列表 `refresh` 在调用时读 ref;两处去抖共用 [change-coalescer.ts](../src/renderer/domain/change-coalescer.ts)(300 ms 静默 + 1000 ms 最长等待)。回归测试:[useDirectoryTreeModel.test.tsx](../src/renderer/components/useDirectoryTreeModel.test.tsx)、[directory-tree-refresh.test.ts](../src/renderer/components/directory-tree-refresh.test.ts)。

**教训**:跨进程传来的路径没有"规范形式"——`path.join`、原生对话框返回值、`rootPath + '/' + rel` 各有各的拼写。凡是拿路径当 Map 键或做集合比对,都要先过同一个归一化函数,并且比对命中后用**缓存里的键**而不是调用方传入的拼写去写缓存;单测必须包含混合分隔符的真实输入,只用单一分隔符的夹具会把这类错配全放过。另外同一份数据有两个视图时,"刷新 A"的每个入口都要同时刷新 B:不能靠 B 自己的兜底通道,它天然更慢,而且可能整个失效而没人发现。

## 39. 8.3 短名拼写:GitHub runner 上 4 个测试一直失败(2026-12-06)

✅ **症状**:GitHub Actions 的 Windows runner 上恒定 4 条测试失败、本地全绿:`dir-watcher.test.ts` 的"全文根的变更触发 `fulltext:build`"、"最后一次全文重建"、"嵌套目录的事件与新子树"(都是超时等不到事件),`lan/server.test.ts` 的"应用数据目录返回 404"(实际 200;LAN 只读服务已整体移除,这条测试不复存在)。

**根因**:runner 的 `os.tmpdir()` 是 `C:\Users\RUNNER~1\AppData\Local\Temp`(8.3 短名拼写),测试的临时目录都建在它下面,于是位置根不是规范拼写。两处代码默认了"路径只有一种拼写":

1. **`fs.watch` 报的名字相对于交给它的路径,而 libuv 在 Windows 上按这个路径的字符长度、从规范长路径里截出名字**。根用短名拼写(比长名短)时,截出来的是长路径中间一段的尾巴(如 `l-long-directory-name\p-k1A3jC\sub\a.txt`)——既不是绝对路径,也不相对于根。recursive 模式把它当相对路径广播(广播里是不存在的路径),`isFulltextRootTouched` 永远不匹配 → 正文索引不重建;per-dir 模式 `path.join` 出不存在的路径 → 事件被丢弃,新增的子树不再被跟随。
2. **JS 的 `fs.realpathSync` 不展开 8.3 短名**(`…\RUNNER~1\…` 原样返回),而 `fsp.realpath` / `realpathSync.native` 返回长名。`setProtectedDirs` 用前者登记,而其他调用方按 `realpathSync.native` 规范化后的长名来询问,`isProtectedDir` 只比拼写 → 永远比不上,应用数据目录保护失效。

不只影响 CI:位置路径本身用短名拼写的用户会遇到同样的"外部改了文件、索引不更新"。

**守住它的代码**:

- [dir-watcher.ts](../src/main/dir-watcher.ts):监听句柄按规范路径打开(`watchablePath` = `fs.realpathSync.native`,失败回退原拼写);监听表、广播的 `rootPath`、发给索引的路径仍用配置里的拼写。Windows 把被删 / 被改名的目录本身报成绝对路径时,按根的两种拼写转回相对路径(per-dir 模式再按配置拼写回填,watcher 表的键才对得上)。
- [allowed-roots.ts](../src/main/allowed-roots.ts):`setProtectedDirs` 同一目录登记两种拼写——native realpath(展开短名与链接)与 JS realpath(保留短名原样)——两种询问方各得其所。**仍未覆盖**:按长名登记、按短名原样询问的路径(不每次查询都做 syscall 就做不到);这种路径仍会被位置校验拒掉,除非位置根本身也用同样的短名拼写。
- 回归测试:`dir-watcher.test.ts` 用 8.3 短名拼写的根覆盖两种监听模式;`allowed-roots.test.ts` 有短名登记用例;卷不生成短名时跳过。本机复现 CI 条件:把 `TEMP` 指向一个长名目录的短名再跑测试。

**教训**:"同一条路径"在 Windows 上至少有三种拼写(长名、8.3 短名、经链接),JS 的 `fs.realpathSync` 与 `realpathSync.native` 对它们的回答不一样。凡是把路径交给会**回报路径**的 API(`fs.watch`),或把 realpath 的结果跨模块比较,都要先把两侧归到同一种规范形式。测试只在开发者机器的 `os.tmpdir()` 上跑不够——它恰好是规范拼写时,这类问题全部隐身。

## 40. 文件夹共享:13 条测试在 GitHub runner 上恒红,其中一条是产品缺陷(2026-12-20)

✅ **症状**:Windows CI 的 `npm test` 在 GitHub 的 Windows runner(Windows Server 2025,镜像 `windows-2025-vs2026`)上恒定 13 条失败、本地全绿:`win-share` 的 `messages.test.ts` 10 条(`Refused: path is outside any configured location (…\runneradmin\…)`)、`scripts.test.ts` 2 条(`APPLY_SCRIPT checks everything before anything…` 与 `ELEVATE_SCRIPT runs the apply script only while both hashes still hold`)、`share.test.ts` 1 条。§39 修过的 4 条没有复发。

**根因**:两件事叠在一起。

1. **短名拼写(12 条)**:§39 的修正只落到了 `dir-watcher` 与 `allowed-roots`,这三个测试文件仍把 `os.tmpdir()`(runner 上是 `C:\Users\RUNNER~1\…`)原样登记为位置根;被测代码对同一路径做 `realpathSync.native` 拿到长名(`C:\Users\runneradmin\…`),一核对就不在任何位置里。
2. **`Get-FileHash` 并非到处都有(1 条,产品缺陷)**:`ELEVATE_SCRIPT` 用 `Get-FileHash` 给 `apply.ps1` 与 `input.json` 算 SHA-256。它在 Windows PowerShell 5.1 里不是编译好的 cmdlet,而是 `Microsoft.PowerShell.Utility` 模块 **psm1 里的脚本函数**,要靠模块自动加载才找得到;那台镜像上的 Windows PowerShell 找不到它(`ConvertTo-Json` 这类编译 cmdlet 由引擎启动时预加载,照常可用;至于是 `PSModulePath` 还是模块文件被改坏,没有在 runner 上查证)。launcher 在算哈希那一行就抛错,落到 `catch` 里写下 `{ ok: false, errors: ['The term ''Get-FileHash'' is not recognized …'] }`——在这类机器上,0.8.1 的「应用」建不出共享。

**守住它的代码**:

- `messages.test.ts` / `share.test.ts` / `scripts.test.ts` 统一在 `fs.realpathSync.native(os.tmpdir())` 下建临时目录并登记位置;这条约定写进了仓库根目录 `AGENTS.md` 的测试约定。
- [scripts.ts](../src/main/win-share/scripts.ts) 的 `ELEVATE_SCRIPT` 自带 `Get-Sha256`(launcher 与提权一侧的守卫各定义一份):`Get-FileHash` 找得到就用它,找不到或调用抛错就退回 .NET 的 `SHA256`,两种算法出的十六进制一致(大写)。先试 `Get-FileHash` 而不是只用 .NET,是因为受限语言模式(ConstrainedLanguage)下 cmdlet 还能用、.NET 方法调用反而被禁。
- 回归测试:`scripts.test.ts` 的守卫用例多一段——把 `Get-FileHash` 换成一调用就抛错的函数(两侧都换),守卫仍要核对得上并放行。

**教训**:"内置命令"分两种:编译进 DLL 的由引擎预加载,哪里都在;写在 psm1 里的脚本函数要靠模块自动加载,环境一坏就没了。交给用户机器上的 Windows PowerShell 去跑的脚本,只用编译 cmdlet 与 .NET,或者像 `Get-Sha256` 这样先试后补。测试这边:把实际结果写进断言消息,一条本地永远复现不了的失败才在 CI 日志里自己说出了原因;§39 的路径拼写教训要按"所有把临时目录登记为位置根的测试"整类排查,而不是只修当时红的那几条。

## 41. jsdom 测试里的"假卡死"与测试进程末尾的游离报错(2026-12-20)

✅ **症状**:三种,用例本身都没有问题。①一条渲染层测试"卡"了约 35 秒后以 `RangeError: Array buffer allocation failed` 失败,没有任何断言消息,看起来像组件陷入了渲染循环;②`npm test` 的输出里,`FileListHeader — workbench perspective` 与 `WinShareFolderPicker` 两个套件通过之后各挂着一条 `ReferenceError: window is not defined`(栈在 react-dom 的 `extractEvents$1`);③text-editor 的测试之间夹着 `TypeError: textRange(...).getClientRects is not a function`。

**根因**:

1. **是断言失败了,不是卡死**:`assert.equal(view.queryByRole('button', { name: 'Grid' }), null)` 在元素其实存在时,`node:assert` 会把"实际值"格式化进错误消息——对 jsdom 节点做 `util.inspect`,经 `ownerDocument.defaultView` 把整个 window 对象图都走一遍,字符串涨到内存耗尽。当时真实的原因只是写错了预期(折叠时 list / grid / gallery 本来就留在行内)。
2. **定时器比 jsdom 活得久**:用例在点掉 MUI `Menu` / 关着 `Dialog` 的最后一步之后立刻结束,`after()` 拆掉 jsdom 的 `window`;菜单的退场过渡与还原焦点跑在定时器上,之后才触发一次 focus 事件,而 React 挂在(已卸载的)容器上的根监听还在,`extractEvents` 读全局 `window` 就抛了。报错落在套件之外,所以用例照样通过。
3. **jsdom 没有布局**:`Range.prototype.getClientRects` 不存在。CodeMirror 在每次编辑后的测量请求里调它,异常被它自己的 `logException` 记下来(所以只在输出里多一行)。

**守住它的代码**:

- 断言"不存在"一律用布尔形式:`assert.ok(view.queryByRole(…) === null, '说明')`([FileListHeader.test.tsx](../src/renderer/components/FileListHeader.test.tsx) 的 `absent()` 帮手),失败时打印的是那句说明。
- 打开过 MUI `Menu` / `Dialog` 的用例,结束前(或 `afterEach` 里)等它离开 DOM 再拆 jsdom:[FileListHeader.workbench.test.tsx](../src/renderer/components/FileListHeader.workbench.test.tsx)、[WinShareFolderPicker.test.tsx](../src/renderer/components/WinShareFolderPicker.test.tsx) 用 `await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')))`。
- [text-editor/index.test.ts](../src/extensions/text-editor/index.test.ts) 在 `before` 里给 `Range.prototype.getClientRects` 补一个返回空列表的实现。
- 记录调用的测试替身只断言次数。`assert.deepEqual(calls.focus, [[]])` 里那个"空数组"其实装着 React 的 focus 事件:断言失败时事件对象连同 DOM 被格式化进错误消息,又是症状①那 35 秒的 `RangeError`([DescriptionField.test.tsx](../src/renderer/components/properties-tray/DescriptionField.test.tsx) 改成 `assert.equal(calls.focus?.length, 1)`)。
- 带 `autoFocus` 输入框的组件,`after()` 拆 jsdom 之前先让定时器落地(`await new Promise((resolve) => setTimeout(resolve, 20))`):jsdom 的 `focus()` 会挂一个 0 ms 的选区更新定时器([EntryHeader.test.tsx](../src/renderer/components/properties-tray/EntryHeader.test.tsx) 的重命名框),用例结束后它才触发,就是根因 2 那条游离报错——哪怕用例里没开过菜单。只靠 `renderHook` 的 hook 测试也一样,[useMentionComposer.test.tsx](../src/renderer/components/share-messages/useMentionComposer.test.tsx) 与 [Composer.test.tsx](../src/renderer/components/share-messages/Composer.test.tsx) 的 `after()` 原先直接拆 jsdom,三条用例里 `focus()` 挂上的 `select` / `selectionchange` 定时器要等整个文件跑完才触发,套件通过之后挂着同样的报错,拆之前同样先 `await new Promise((resolve) => setTimeout(resolve, 0))`。

**教训**:jsdom 测试"超时 + 分配失败",先把它当成一条消息格式化失败的断言——换成布尔断言重跑,真正的原因立刻出现,不要先去怀疑渲染循环。测试进程末尾的游离报错不是噪音的"无害背景":它们和真正的未捕获异常在日志里长得一样,出现一条就该就地清掉。

## 42. 以 memo 对象为依赖的 effect 会在每次 push 之后清空撤销栈(2026-12-21)

✅ **症状**:地图视角里拖动 marker 或点地图改位置之后,提示条上的「撤销」一直是灰的,按下没有反应。拆分 `MapiqueView.tsx`(docs/19 P3-30)给 [useGeoUndo.ts](../src/renderer/components/mapique/useGeoUndo.ts) 写测试时暴露;不是拆分引入的——原文件里就是这个写法,只是此前没有任何测试按过撤销。

**根因**:[useUndoStack.ts](../src/renderer/hooks/useUndoStack.ts) 返回的对象带着 `canUndo` 这个快照,所以**栈长度一变它就换一个新对象**(否则按钮不会随压栈变亮)。「换目录时清空撤销栈」的 effect 写成了依赖 `undoStack` 这个对象:每次 `push` → 新对象 → effect 重跑 → `clear()`。栈在压入的同一轮提交里就被清掉,撤销永远弹不出东西。

**守住它的代码**:effect 只依赖引用稳定的 `clear` 与 `currentDirectoryPath`([useGeoUndo.ts](../src/renderer/components/mapique/useGeoUndo.ts) `:66-68`);`useUndoStack.ts` 的头注释写明 effect 可以依赖单个函数、不能依赖对象本身。[useGeoUndo.test.tsx](../src/renderer/components/mapique/useGeoUndo.test.tsx) 按「改 → 撤销」整条链验证恢复旧坐标(原先没有坐标的则清除),[useUndoStack.hook.test.tsx](../src/renderer/hooks/useUndoStack.hook.test.tsx) 守住对象身份的规则。

**教训**:把状态连同操作打包成一个 memo 对象返回时,对象身份会随状态变化——**effect 的依赖数组里只放其中引用稳定的函数**。一个「只在 X 变化时清空」的 effect,依赖里一旦混进会随每次写入变化的东西,清空就跟着每次写入走,而现象(按钮灰着)看起来完全像是压栈没生效。给搬出来的模块补的第一批测试,应该把「写入 → 撤销」这类跨两次渲染的链走一遍:单看每一步都对的代码,连起来可能是空的。

## 43. 测试文件顶部的静态 import 抢先初始化了应用自己的 i18n(2026-12-21)

✅ **症状**:给留言面板拆出来的 `TrayNotes` / `MessageBoard`(docs/19 P3-31)写共置测试,两条用例报 `Unable to find an element with the text: 2 more messages`——「显示更多」那一行渲染出来了,文案却不是测试给的那一句。测试自己在 `before()` 里的 `i18next.init({ resources: … })` 跑了,没有任何报错。

**根因**:两个测试文件顶部为了读常量写了 `import { CARD_NOTES_SHOWN } from '../ShareMessageNotes'`。`ShareMessageNotes.tsx` 引 `-/services/format`,后者引应用自己的 [i18n.ts](../src/renderer/i18n.ts)——它在模块求值时就对 i18next 的默认实例调 `init()`(`lng: 'en'`、`defaultNS: 'common'`)。测试文件的静态 import 先于 `before()` 执行;对一个已初始化的实例再 `init`,传进去的 `resources` 不会被采用,于是组件里的 `t()` 用的是应用那一次装进去的英文 `common`(找不到的键回落成键名),而不是测试准备的那一份文案。

**守住它的代码**:渲染层测试里,凡会(经任何一层)带入 `-/i18n` 的模块都不在顶部静态 import——声明成 `let`,在 `before()` 里测试自己的 i18n 初始化之后再 `await import(...)`;或者在模块边界把 `-/i18n` 换成测试用的实例(`inject('-/i18n', { __esModule: true, default: i18next })`,见 [useGanttExport.test.tsx](../src/renderer/components/gantt/useGanttExport.test.tsx))。[TrayNotes.test.tsx](../src/renderer/components/share-messages/TrayNotes.test.tsx) 与 [MessageBoard.test.tsx](../src/renderer/components/share-messages/MessageBoard.test.tsx) 现在这样取 `CARD_NOTES_SHOWN` / `BOARD_CARDS_SHOWN`。

**教训**:这是 §30(Emotion 在 `globalJsdom()` 之前被求值)同一类问题的另一面——**模块求值时的副作用跟着 import 顺序走**,而 `init()` 这类"第二次调用悄悄不生效"的 API 不会报错。jsdom 测试里"文案不对 / 是键名"先查 import 顺序,不要去改组件。

## 44. 给拆出来的模块写共置测试:模块命名空间、类型写法与 global-jsdom 的全局(2026-12-21)

✅ **症状**:给目录树拆出来的模块([docs/19](./19-code-audit.md) P3-35)写共置测试时接连踩到五类问题:(1) `<TreeDialogs />` 报 `Error: Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: object`;(2) `typeof import('./useDirectoryTreeActions').DirectoryTreeActionsOptions` 报 `TS2694 … has no exported member`,而单文件运行器里这些测试全绿;(3) 行上的原生拖拽用例什么都没发生,也没有报错;(4) MUI `Dialog` / `Snackbar` 关掉之后,断言"已经不在 DOM 里"失败;(5) 断言 `MuiAlert-standardSuccess`、`MuiFolderOpenIcon-root` 找不到元素。

**根因**:(1) `require_('./TreeDialogs')` 拿到的是模块命名空间对象,不是组件;(2) `typeof import('x')` 是模块命名空间**对象**的类型,上面只有导出的值——interface / type alias 不在它上面;而 `scripts/run-tests.cjs` 和照它写的单文件运行器都是 `TS_NODE_TRANSPILE_ONLY=true`,类型错不会让测试变红;(3) `globalJsdom()` 之后裸写的 `CustomEvent` 仍是 Node 自己的那个(`globalThis.CustomEvent === window.CustomEvent` 为 false),行组件的处理函数里 `window.dispatchEvent(new CustomEvent(…))` 抛出的错被 React 与 jsdom 吞掉;(4) 关闭有退出过渡,`rerender` 之后那一帧元素还在;(5) `Alert` 在 `variant="filled"` 下 class 是 `MuiAlert-colorSuccess` / `MuiAlert-colorError`(没有 `standard*`),MUI 图标没有按图标名分的 class,只有 `data-testid="FolderOpenIcon"` 这样的 test id。

**守住它的代码**:

- 模块用 `require_('./X')` 或 `await import('./X')` 取到之后,JSX 里写 `<X.Component />`。要模块里的**类型**写 `import('./X').TypeName`,要**值**的类型写 `typeof import('./X').valueName`;`typeof import('./X').TypeName` 与 `type A = typeof import('./X'); A['TypeName']` 都会报错。
- 要在测试里触发 `new CustomEvent(…)` 的组件,`globalJsdom()` 之后写 `globalThis.CustomEvent = window.CustomEvent`,`after` 里还原([TreeRows.test.tsx](../src/renderer/components/directory-tree/TreeRows.test.tsx))。
- 断言"已经离开 DOM"一律写成 `await rtl.waitFor(() => { assert.ok(screen.queryByRole('dialog') === null, '说明'); })`(§41 的可照抄写法,[TreeDialogs.test.tsx](../src/renderer/components/directory-tree/TreeDialogs.test.tsx)、[TreeNotice.test.tsx](../src/renderer/components/directory-tree/TreeNotice.test.tsx))。
- `rtl` 上没有 `getComputedStyle` 与 `createEvent.doubleClick`:用 `window.getComputedStyle` 与 `rtl.fireEvent.doubleClick`。
- 共置测试写完先跑 `npx tsc -p tsconfig.web.json --noEmit`,再算绿。

**教训**:`transpile-only` 下测试通过只说明运行时对,类型是另一条门。模块命名空间既不是组件、也不是类型空间——两种取法固定成上面的写法,不要靠试。

## 45. react-dnd 对指针下的整条目标链从内到外各调一次 `drop`(2026-12-21)

✅ **症状**:往看板某一列上拖文件,主进程一次拖放收到**两遍** `fs:importExternal`,两遍的源文件与目标目录完全相同,只是一遍带着列的标签、一遍带着任务视角的周期标签;两边各自写同一个 `.whale` 侧车,最后留下哪个标签看先后。原来的单元测试与 GUI 回归全绿——`FileList` 与看板各自有测试,但两层是套在一起的,没有谁把它们套在一起测;GUI 回归只在页面内部合成点击,不做拖放。同一处还有第二个症状:指针明明悬停在列上,不透明的「拖放到此处以复制进当前文件夹」遮罩照样弹出来,盖住了列上"会盖上哪个标签"的高亮。

**根因**:列表 / 网格的兜底目标 [useExternalFileDrop.ts](../src/renderer/components/file-list/useExternalFileDrop.ts) 的原生文件目标包裹着所有视角,看板列、矩阵象限与托盘、甘特收件箱与时间轴、日历格的原生文件目标都嵌在它里面。dnd-core 结束一次拖放(`node_modules/dnd-core/dist/actions/dragDrop/drop.js`)时把命中的目标链反转后**逐个**调用 `target.drop(monitor, targetId)`,每调完一个就派发一次 `DROP`(reducer 把 `didDrop` 置真)——不是只调最内层。内层列的 `drop` 调了 `importExternalFiles(...)`,紧接着外层兜底的 `drop` 又调了一次,两个 Promise 各自跑到主进程,互相不知道对方的存在,也没有先后保证。兜底目标的 `isFileOver` 原来用的是不带 `shallow` 的 `monitor.isOver()`,它对链上**所有**目标都为真,所以遮罩与列高亮同时出现。

**守住它的代码**:

- 兜底目标的 `drop` 第一句是 `if (monitor.didDrop()) return;`——最内层目标的 `drop` 执行时还没有 `DROP` 被派发,`didDrop()` 为假;轮到外层时内层那一次已经派发过,`didDrop()` 为真,与内层的处理器返回什么无关。兜底因此只处理真正落到自己身上的拖放(工具栏、切换行、属性托盘旁的空隙、列表 / 网格的空白处)。
- `isFileOver: monitor.isOver({ shallow: true }) && monitor.canDrop()`:遮罩只在兜底目标自己就是最内层目标时出现。
- [useExternalFileDrop.board.test.tsx](../src/renderer/components/file-list/useExternalFileDrop.board.test.tsx) 用真实的 `DndProvider` + `HTML5Backend` 把一个内层列目标套在兜底目标里,从 `dragStart` 一路推到 `drop`,断言 `importExternalFiles` 只被调用一次、带着列的标签,悬停在列上时兜底的 `isFileOver` 为假。
- 真实拖放复核:`npm run test:gui:drop`([packaged-gui-drop-check.js](../scripts/packaged-gui-drop-check.js))用带真实文件路径的拖放事件逐个落点走一遍,每一步在主进程里数 `fs:importExternal` 的调用次数,再核对磁盘与侧车([docs/19](./19-code-audit.md) P3-38)。

**教训**:react-dnd 的目标可以嵌套,一次拖放**整条链**都会收到 `drop`;外层兜底目标必须用 `monitor.didDrop()` 让位,只测一层的测试永远看不到这件事。拖放这类跨层的行为,要么把两层套在一起测,要么拿真实事件在成品里走一遍。

## 46. sidecar 写入是 patch:属性面板只存一次描述,标签就没了(2026-12-26)

✅ **症状**:在属性面板里给一个带标签的文件改描述(或颜色),保存之后它的标签全部消失;只改标签时描述同样丢失。打标本身、单独改描述,各自的测试都是绿的。

**根因**:`sidecar:write` / `sidecar:writeMany` 把载荷当成**整份替换**:`{ description }` 进来,存好的 `tags` 就不在结果里了。而界面上每个入口都只发自己改的那一个字段(类型 `SidecarMeta` 的每个成员本来就是可选的),渲染层的内存镜像 `DirectoryContentContextProvider` 用的是同一种"发什么就剩什么"的合并。两边各自看都自洽,连起来就是互相抹。

**守住它的代码**:合并只有一份实现——[whale-meta.ts](../src/shared/whale-meta.ts) 的 `mergeSidecarPatch`:补丁里**出现**的字段才替换,`''` / `[]` 表示清除,`undefined` 表示这次没发;主进程落盘([sidecar.ts](../src/main/sidecar.ts))与渲染层镜像都调它([docs/03](./03-tagging.md) §2)。[whale-meta.test.ts](../src/shared/whale-meta.test.ts) 钉住合并规则,[sidecar.test.ts](../src/main/sidecar.test.ts) 与 [DirectoryContentContextProvider.test.tsx](../src/renderer/hooks/DirectoryContentContextProvider.test.tsx) 各自钉住"只发描述,标签还在"。

**教训**:一个"可选字段"的写入类型有两种读法——整份替换,还是补丁——只要有两个调用方就得写明是哪一种。凡是"读-改-写"的入口收到的是调用方**只装了自己改的字段**的对象,它就是补丁;把它当整份,丢的是用户没碰的数据。给这类入口写测试时,第一步永远是"只改一个字段,另一个字段还在吗"。

## 47. trigram 把整句当一个短语:多词搜索必须按词 AND(2026-12-26)

✅ **症状**:搜索框输入 `年度 报告`,文件名是 `2026 年度总结报告.docx` 的文件搜不到;输入 `年度` 或 `报告` 单独都能搜到。标签同理:`报告` 在文件名里、`年度` 在标签里时更是永远搜不到。

**根因**:FTS5 的 trigram 分词器把一段**连续字符**(空格也是字符)切成三元组,所以一个 MATCH 短语匹配的是一段连续文本:`"年度 报告"` 要求这四个字(含空格)连着出现。它不按空白分词,`年度` 与 `报告` 之间隔着"总结"或隔着一列就对不上。全文索引用的 unicode61 是按词分的,没有这个问题,两个索引不能套同一条查询构造。

**守住它的代码**:[index-db.ts](../src/main/index-db.ts) 的 `ftsWords`:只给 `files_fts` 用,按空白拆词、每词一个引号短语、词间 `AND`;任一词不足 3 个字符时 trigram 拆不动,退回整句短语。[index-db.test.ts](../src/main/index-db.test.ts) 用真实的内存库钉住"跨分隔符、跨列、顺序无关"([docs/04](./04-search-index.md) §1)。

**教训**:换分词器就是换"一个词"的定义。trigram 解决的是子串匹配与 CJK,代价是没有词边界——凡拿用户输入直接拼 MATCH 的地方,都要先问一句"这里的空格对用户意味着什么"。实测比推断可靠:这类行为用内存库十条记录就能验,不要凭文档印象写查询。

## 48. 起不来的监听整个会话都没人再试;接回来之后还得补一次对账(2026-12-26)

✅ **症状**:应用启动时某个位置所在的盘没插、共享没连上,或者启动之后监听报错——位置随后恢复了,列表却不再自动刷新,搜索索引也停在旧内容上,直到重启应用。前者比后者更隐蔽:连一条日志都没有。

**根因**:自愈只覆盖"监听**死掉**"这一条路径(`handleWatcherError` → `scheduleReconnect`);`syncWatchedRoots` 里 `startWatch` 返回空(位置此刻不可达)时只是跳过,没有任何重试。另一个方向:即使监听接回来了,停摆期间发生的变化没有任何人报告过——接回来之后的一次变化只会定向重建它自己那条路径,别处的变化永远进不了索引,`stopWatch` 还顺手清空了出错前攒下的变更队列。

**守住它的代码**:`syncWatchedRoots` 对起不来的位置同样 `scheduleReconnect`;监听恢复时(重连定时器到期,或某次位置推送自己建起了监听)发一次溢出标记 `''`——广播根级变更、排一次走查重建,没建过索引的位置只刷新列表([docs/04](./04-search-index.md) §10)。每个位置每分钟至多补一次,反复掉线的共享不会按重试节奏反复走查。[dir-watcher.test.ts](../src/main/dir-watcher.test.ts) 的 `dir-watcher self-heal` 用一个先不存在、再创建的目录走完这两步。

**教训**:"失败后重试"要数清楚**所有**会失败的入口,不只是运行中出错的那一个——首次建立失败往往走的是另一条路径,而且最安静。重连也不是终点:一段没人看着的窗口期之后,消费者需要的是一次全量对账,而不是"从现在起继续"。
