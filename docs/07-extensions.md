← 返回 [plan.md](../plan.md)

# 07. 扩展系统

> 8 个内置扩展、manifest + iframe 沙箱 + postMessage 桥、按扩展名分发、修订历史、双层 iframe 套第三方 webapp 拓扑。

## 1. 架构总览

**目录**:

```
src/extensions/
  shared/                       # 公共共享
    extension-api.js            # i18n / onLocale / postMessage 桥
    theme.ts                    # 共享主题:detectInitialTheme + applyThemeToDocument
    i18n.ts                     # 共享语言:pickStrings / syncDocumentLocale / onLocaleChange
    csp-policy.json             # CSP 单一来源(baseline + 每扩展追加项),构建期合成 meta 与响应头策略
    format-bytes.ts             # 共享字节格式化(formatBytes)
    zoom.ts                     # 共享缩放逻辑
    keymap.ts                   # 共享按键映射
    relpath.ts                  # 相对路径工具(嵌入链接跨文件移动时重算)
    viewer-prefs.ts             # font/html 共享的带前缀偏好读写
    whale-ext.d.ts              # 扩展端全局类型
  json-viewer/ html-viewer/
  text-editor/
  image-viewer/
  heic-viewer/
  excalidraw-editor/ drawio-editor/
  font-viewer/
```

> 协议类型(`ExtensionManifest` / `HostMessage` / `ExtensionMessage` 等)统一在 [src/shared/extension-types.ts](../src/shared/extension-types.ts),不在 `shared/` 目录内。

构建产物 = `release/app/dist/extensions/<id>/`,生成 `registry.json`(主进程读,renderer 经 `ext:getRegistry` 取)与 `csp-policy.generated.json`(每扩展已预合并的 CSP 响应头策略,主进程 `protocol.handle` 读,见 §1.5)。注册表缺失 = 合法的空安装;文件存在但读取或 `JSON.parse` 失败时主进程抛错,renderer 置错误态并 `notifyApp` 提示。

**Manifest**(`ExtensionManifest`):

```ts
{
  id: string;                   // 'text-editor'
  name: string;                 // 'Text Editor'
  type: 'viewer' | 'editor';
  color: string;                // 主题色
  fileTypes: string[];          // ['txt','log','csv','tsv','json','js','ts','css','html','xml','yaml','yml']
  entryPoint: string;           // 相对目录的 index.html
  enabled: boolean;             // 必填
  isDefault: boolean;           // 必填;用户未指定时该扩展默认打开
}
```

**发现与注册**:[scripts/build-extensions.js](../scripts/build-extensions.js) 扫描 `src/extensions/*/manifest.json`,Webpack 打包,生成 `registry.json`。

**构建脚本**([scripts/build-extensions.js](../scripts/build-extensions.js)):每次构建都在 `release/app/dist/` 下 `mkdtemp` 出 `.extensions-build-<pid>-XXXX/`,webpack 输出到其中的 `staging/`,CSP / manifest 注入与 `registry.json` 都写完后才**整棵树替换** `dist/extensions`:先把现有的 `dist/extensions` rename 到 `old/`,再把 `staging/` rename 进位(Windows 不能 rename 覆盖已存在的目录,所以是「挪开 → 进位」,进位失败就把 `old/` 挪回去;连挪回去也失败时暂存目录保留,因为 `old/` 是上一次产物仅存的一份——终端会打印它的位置,到下一次成功发布之后才清掉),最后删掉暂存目录。运行中的应用在替换瞬间只会读到旧树或新树,重建期间 `registry.json` 不再长时间缺失(只在两次 rename 之间不存在,重试时最长约 1 秒);构建失败时 live 树原封不动。暂存目录与 live 树同在一个卷上(每一步都是 rename),每次构建开始时清掉属主进程已不在的暂存目录(Ctrl+C 打断的那一次);rename 遇到杀毒 / 索引器 / 打开句柄造成的瞬时 `EPERM` / `EBUSY` / `EACCES` / `ENOTEMPTY` 按 50 ms × 20 次重试。[builder.json](../resources/builder.json) 把 `dist/.extensions-build-*/**` 排除在安装包之外([docs/14 §5](./14-packaging.md))。

| 命令 | 产物 | 用途 |
|---|---|---|
| `npm run build:extensions` | production | `npm run build` 与打包前用;构建完把 production 树换进 live 树 |
| `npm run build:extensions:dev`(`--dev`) | development | `npm run dev` 的首建:不压缩、`devtool: 'source-map'` |
| `npm run watch:extensions`(`--watch`) | production | 盯 `src/extensions/`(递归,400 ms 去抖),失败保留上一次产物并继续盯 |
| `npm run watch:extensions:dev`(`--watch --dev --skip-initial`) | development | `npm run dev` 的 concurrently 成员;`--skip-initial` 只与 `--watch` 搭配,避免与首建重复(live 树不存在时照样先建一次) |

dev 模式的两处约束都来自扩展 iframe 的 CSP:**devtool 不能用 eval 系**——除 drawio-editor 与 heic-viewer 外扩展 CSP 没有 `'unsafe-eval'`,eval 出来的模块会被直接拦掉,所以用旁置 `.map`(`whale-extension://` 照常提供,`mimeForPath` 含 `map`);**第三方包按 production 条件解析**(`resolve.conditionNames` 去掉 webpack 在 development 模式下默认追加的 `development` 条件)——否则 Excalidraw 的 exports 会把它解析到 `dist/dev`,与随包发布的是另一份代码。开发 / 生产各用一份 webpack 持久缓存(`ext-dev-<id>` / `ext-<id>`),交替跑不互相作废。

**代码分割与产物布局**:[webpack.config.extensions.ts](../.erb/configs/webpack.config.extensions.ts) 为 8 个扩展分别创建 compiler;每个 compiler 的 `output.path` 是 `<outRoot>/<extId>/`——`outRoot` 默认 `dist/extensions`,构建脚本经 `WHALE_EXTENSIONS_OUT` 指到暂存目录、经 `WHALE_EXTENSIONS_MODE=development` 切到 dev 模式——`output.chunkFilename` 是 `chunks/[id].[contenthash].js`、`publicPath: ''`,并使用 `parser.javascript.dynamicImportMode: 'lazy'` 与 `optimization.splitChunks: { chunks: 'async' }`。动态依赖因此留在异步 chunk 中,chunk 文件和运行时 URL 都以所属扩展的 `index.html` 为根解析到 `<extId>/chunks/`;独立 compiler 同时保证 splitChunks 只在单个扩展内去重,不会把共享 chunk 写到产物根目录。不能用多 entry + `[runtime]/chunks` 替代:webpack 的加载运行时会把它坍缩成字面 `_`,造成磁盘路径与请求 URL 不一致。扩展 TS 走 `createBase()` 的 CommonJS 编译,CSP、`whale-extension://` 协议与 manifest 契约不受影响;`text-editor` 没有 async chunk。具体入口与 chunk 体积以当前构建输出为准；验收不能只数文件，必须让真实 packaged Excalidraw / Mermaid 跑通，并断言 requestfailed / pageerror / console error / 404 为空。

**Host ↔ Extension 协议**:统一 envelope `ExtensionEnvelope<T> { protocolVersion: 1, source: 'host' | 'extension', message }`,走 `window.postMessage`。

**Host → Ext 全部消息类型**([extension-types.ts](../src/shared/extension-types.ts) 的 `HostMessage` 联合):

| 消息 | 用途 |
|---|---|
| `fileContent` | 文件内容(含可选 `size`、`dirPath` 与 `force`)——html-viewer 用 `dirPath` 把正文里的相对图片解析为 `whale-file://`;`force: true` 表示宿主已确认要替换文档(revision 恢复),脏编辑器必须丢弃缓冲区并清 dirty |
| `savingFile` | 写盘完成回执,UI 反馈；revision-aware 编辑器回显内容版本 |
| `setTheme` / `setReadOnly` / `setLocale` | 主题 / 只读 / 语言切换 |
| `requestSave` | 触发扩展保存 |
| `heicWasm` | HEIC wasm 经 host IPC 供给(绕 iframe CSP) |
| `externalDrag` / `fileEmbed` / `siblings` | 文件夹拖入 / 嵌入 / 同级条目 |

`fileEmbed` 回传请求里的 `requestId`(老扩展不发 id,回执里也不带);`siblings` 的 `paths` 可以是空数组——宿主总是发送,空数组表示"同级里没有可导航目标",viewer 必须据此禁用上一张/下一张。

**Ext → Host 全部消息类型**(`ExtensionMessage` 联合,`src/shared/extension-types.ts`):

核心生命周期 / 编辑:`ready` / `parentSaveDocument` / `contentChangedInEditor`

资产请求:`requestHeicWasm`(heic-viewer wasm 经 host IPC 读取)

图片编辑:`requestFileEmbed` / `requestFile` / `openLinkExternally` / `error`

`requestFileEmbed` 可带 `requestId`:宿主把它登记为在途请求(60s 超时),生成完缩略图后在 `fileEmbed` 里原样回传;重复 id 直接拒绝。扩展侧只在 id 匹配时落位(无 id 回执仅在没有任何在途请求时接受,否则 warn 后丢弃),因此并发/迟到的回执不会互相顶掉坐标。`requestFile` 的 `requestId` 只用于宿主丢弃重放请求——它的"回答"是另开一个 tab,不回传 id。因此 image-viewer 的上一张 / 下一张**不做乐观更新**:它只发 `requestFile`,自己的位置只由宿主推来的 `siblings` / `fileContent` 移动(乐观更新会被宿主的去重打断:重复的 `requestFile` 被当重放丢掉,提前挪过去的序号纠正不回来)。

`KNOWN_MESSAGE_TYPES` 与上面两个联合保持同步。

宿主把拖入图片转为 data URL 时走 `fs:readFileBase64`:Main 先过 allowedRoots,再用 `Buffer.toString('base64')`;二进制查看器/编辑器(如 heic-viewer、font-viewer)打开文件同样走 `fs:readFileBase64`:renderer 直接拿到 base64 字符串,不返回 `ArrayBuffer`,文件大小由 base64 长度换算。

**安全**:iframe sandbox = `allow-same-origin allow-scripts allow-modals allow-downloads`;Host 只接受 `event.source === iframe.contentWindow` 且 `event.origin === whale-extension://<extId>` 的消息;每个扩展 HTML 自带 CSP meta,协议响应另下发同一策略的 CSP 响应头(见下)。

CSP 不手抄在 8 份 `index.html` 里,而是由 [src/extensions/shared/csp-policy.json](../src/extensions/shared/csp-policy.json) 单一维护,分两条通道下发同一份策略:

1. **meta(兼容/声明式)**:[scripts/build-extensions.js](../scripts/build-extensions.js) 读取 baseline + 该扩展的追加项(只追加不替换),合成后替换模板里的 `content="__WHALE_CSP__"`;模板缺占位符、策略缺 baseline 或某扩展没有条目时构建直接失败,避免 dist 里留下未替换的占位符被 Chromium 当作无 CSP 丢弃。meta 强制 `object-src 'none'` / `base-uri 'none'`,并保留其余 baseline 指令(`default-src 'self'`、`img-src` 含 `whale-extension://*` 与 `whale-file:`,各扩展只在真实需要处追加 unsafe-eval 等例外);**`frame-ancestors` 由构建期从 meta 里剔除**(`META_OMITTED_DIRECTIVES`),因为 Chromium 对 meta 传递的该指令每次加载都会打印 `The Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta> element.`,而真机 smoke 对 console error 零容忍——它只由下一节的响应头下发。
2. **响应头(真实生效)**:`frame-ancestors`(以及 `sandbox`)经 meta 传递会被浏览器忽略,只能由响应头生效。构建期同时生成 `dist/extensions/csp-policy.generated.json`([src/main/extension-csp.ts](../src/main/extension-csp.ts) 的 `CSP_MANIFEST_FILENAME`),其中每个扩展的指令已合并好,只留 `"__APP_ORIGIN__"` 占位符;主进程 `protocol.handle('whale-extension', ...)` 启动时 `loadCspManifest` 读一次,对可脚本化文档(`text/html` 与 `image/svg+xml`,`isScriptableDocumentMime`)的响应按 host(=扩展 id)取策略,把占位符替换成**应用壳页的真实 origin**——生产父页是 `loadFile` 的 `file://`(scheme source 写作 `file:`,实测 `file://` 不是合法 host-source 会被忽略),开发是 `http://localhost:4002`——并设置 `Content-Security-Policy` 响应头。header 里的 `frame-ancestors` 为 `'self' <app-origin>`:`'self'` 保留给 drawio/excalidraw 同源内层 iframe,app-origin 允许 Whale 自己嵌扩展页。
3. **fail-closed**:清单缺失/损坏 → `console.warn` 后按内置 baseline 继续服务(不静默放行);未知扩展 id 同样回退 baseline,且每个 id 只 warn 一次;脚本 / 样式 / 字体 / 图片等非文档响应(静态资源、chunk)不带 CSP:响应头上的策略只对被当作文档加载的响应生效,加在这些响应上不起作用。

实证依据(Electron 42.11.18,独立探针):`protocol.handle` 返回的 CSP 响应头对 `whale-extension://` 文档生效(`frame-ancestors 'none'` 会以 `Framing ... violates ...` 拦下 iframe),`file:` scheme source 匹配 `file://` 父页,`*` 不匹配 file scheme。响应头策略与主窗口 CSP 仍是两套:[main.ts](../src/main/main.ts) 的 `onHeadersReceived` 继续跳过 `whale-extension://`(§6 硬约束 2),扩展页不会叠加主窗口策略。校验见 [build-extensions.test.ts](../scripts/build-extensions.test.ts) 的 "extension CSP policy" / "extension CSP header manifest" 组与 [extension-csp.test.ts](../src/main/extension-csp.test.ts)。

## 2. 8 个内置扩展清单

**确认清单**(每个 manifest 直接读出):

| id | type | fileTypes | isDefault |
|---|---|---|---|
| json-viewer | viewer | json | ✅ |
| html-viewer | viewer | html/htm | ✅ |
| text-editor | editor | txt/log/csv/tsv/json/js/ts/css/html/xml/yaml/yml | ✅ |
| image-viewer | viewer | jpg/jpeg/png/gif/webp/bmp/avif/tiff/tif/ico/svg(**11 种**) | ✅ |
| heic-viewer | viewer | heic/heif | ✅ |
| excalidraw-editor | editor | excalidraw | ✅ |
| drawio-editor | editor | drawio/dio | ✅ |
| font-viewer | viewer | ttf/otf/woff/woff2(`.eot` 不被打开) | ✅ |

**CAJ 文件**:没有 viewer。`.caj / .kdh / .nh / .caa / .teb`(`file-icon.ts:CAJ_EXT`)显示 `SchoolIcon`,双击走 `shell.openPath`(系统 CAJViewer / 浏览器),Whale 不出渲染路径。

## 3. 通用扩展行为

**打开流程**([src/renderer/services/extension-dispatch.ts](../src/renderer/services/extension-dispatch.ts)):

1. 用户双击文件 → `handleOpen`([file-list/useFileListOpenEntry.ts](../src/renderer/components/file-list/useFileListOpenEntry.ts))
2. 目录条目 → 进入
3. 图片 / 视频 → Lightbox(非扩展)
4. 其它调 `selectExtension(entry, registry, userDefaults)` → **用户默认 > isDefault > 任意匹配 > 回退系统应用**
5. 无匹配 → `openNative`(系统默认应用)

右键菜单含「Open With…」子菜单;Settings → Extensions 可设置某扩展类型的用户默认。

**文件打开 iframe 生命周期**:

- `ExtensionHost.tsx` iframe 宿主，只做组装（跨 hook 共享的几个 ref、hook 编排、重命名对话框与 JSX）；职责按模块放在 [extension-host/](../src/renderer/components/extension-host/)：出站信封在 [useHostEnvelopes.ts](../src/renderer/components/extension-host/useHostEnvelopes.ts)（`postToExtension` 带固定的 `targetOrigin`，`fileContent` / `setReadOnly` / `siblings` / `setTheme` / `setLocale` 自发发送，`request* → reply` 类 RPC 交给 `rpc-cases.ts`），入站 `message` 监听在 [useInboundMessages.ts](../src/renderer/components/extension-host/useInboundMessages.ts)（source / origin 校验，再按消息类型分发），保存流程在 [useExtensionSave.ts](../src/renderer/components/extension-host/useExtensionSave.ts)，重命名在 [useExtensionRename.ts](../src/renderer/components/extension-host/useExtensionRename.ts)，拖入文件的嵌入在 [useFileEmbed.ts](../src/renderer/components/extension-host/useFileEmbed.ts) 与 [embed-media.ts](../src/renderer/components/extension-host/embed-media.ts)，外部拖入的转发在 [useExternalDragForward.ts](../src/renderer/components/extension-host/useExternalDragForward.ts)，工具栏与 iframe 本体是 [ExtensionHostToolbar.tsx](../src/renderer/components/extension-host/ExtensionHostToolbar.tsx) 与 [ExtensionFrame.tsx](../src/renderer/components/extension-host/ExtensionFrame.tsx)。**启动看门狗**（[useExtensionBoot.ts](../src/renderer/components/extension-host/useExtensionBoot.ts)）：iframe 12s 内未 post `ready` 就显示可重试失败态，ready 前显示加载遮罩，重试通过 `retryKey` 重挂 iframe。
- 扩展页本身是懒加载边界：`ExtensionViewPanel` 的 chunk 加载失败时，ErrorBoundary 保留 `ExtensionTabBar`（可切换/关闭标签）和重试按钮，重试会重建被拒绝的 lazy 组件；`Suspense` fallback 用不透明背景而不是空白。`SearchBar` 的高级搜索对话框同样在加载失败后由工具栏按钮或错误提示重试；扩展页的正常 tab 切换仍复用同一个 lazy 组件，不重挂已有 iframe
- **常驻 iframe 有上限**：[tab-mount-policy.ts](../src/renderer/components/extension-host/tab-mount-policy.ts) 的 `selectMountedTabIds` 最多保留 `MAX_MOUNTED_TABS = 4` 个宿主：活动标签必挂，dirty 标签无条件挂载（可超过上限），其余名额按 `ExtensionTab.lastAccessed` 给最近的干净标签。未挂载标签保留外层占位，再次激活时从 `tab.fileContent` 重建；扩展自身的滚动位置、undo 历史和未提交表单会丢失，活动与 dirty 标签不受影响。
- 保存成功后 [useExtensionSave.ts](../src/renderer/components/extension-host/useExtensionSave.ts) 的 `handleSave` 调用 `markTabSavedContent(tabId, content)` 同步缓存与磁盘字节，避免标签重建后用过期内容覆盖新保存的数据。面板用 dirty 标签 id 串选择器判断固定集合，连续打字不会导致面板重复重渲染。
- 编辑器脏状态经 `contentChangedInEditor` 上报;Save 触发 `parentSaveDocument` → `writeFileWithRevision`。脏状态按**标签 id**（`makeTabId(filePath, extensionId)`）存放，不按文件路径：同一文件可以同时用两个扩展打开（文本编辑器 + JSON 查看器），按路径存放时两个标签会互相清除 dirty/saving，关闭其一时看起来"没有未保存修改"而丢内容。关闭确认、保存后复查、fs.watch 刷新与 flush 统一经 `isTabDirty(editState, tabId)` 读取；`pickLruEvict` 同样接收 `dirtyTabIds` 并按 `tab.id` 跳过 dirty 标签，写入端、淘汰与监听逻辑都按标签 id。淘汰对象是除新标签与 dirty 标签之外 `lastAccessed` 最早的那个(真按访问时间,不按列表位置;时间戳相同时偏向更早打开的标签),激活标签只更新 `lastAccessed`、不重排列表。关窗前的 flush(`extension-save-flush.ts`)永不上抛,也不把失败吞进 console:flush 自身的 rejection 与 5s 内未 ack 的标签都会 `notifyApp` 报"保存未完成、修改仍在标签里"
- dirty 上报是**边沿触发**：text-editor 只在 `false→true` / `true→false` 时发 `contentChangedInEditor`；保存进行中继续敲键时补发一次 revision 快照，保证宿主看到的 revision 不落后，写盘回执（`savingFile`）仍能区分 stale 与当前。宿主用 `editState[tabId]?.dirty === true` 布尔派生 selector 订阅并跳过重复 dirty 报告（不 dispatch），标签栏拆成每个 tab 单独订阅 `dirty` 的按钮组件，打字不会让整条标签栏或宿主重渲染。状态栏查找计数在文档或查询变化后 debounce 200ms 重算,不每键 `doc.toString()` + 全文正则
- text / drawio / Excalidraw 的保存消息带内容 `revision`，宿主在 `savingFile` 回显实际写盘版本；旧回执不能清除写盘期间新产生的 dirty，stale 写盘即使已落盘也返回 false 并明确提示最新编辑仍未保存。写盘串行：写盘进行中又收到 `parentSaveDocument`（工具栏 Save 与关闭保存交叠、或扩展对两次 `requestSave` 各回一条）时排在当前写入之后依次落盘——被后一条取代的写入不报"已过期"，只由链上最后一条回执；关闭保存的等待者（`saveCurrent` 的调用方：关闭标签、批量刷新、关窗 flush）按标签存成集合而不是单槽，所有等待者都由链上最后一次写盘的结果一次性答复(并发调用共用这次结果,不会各自等满 15 秒超时)；`requestSave` 在途时新等待者只入队不重复发请求，宿主卸载时把等待者按失败结清并停掉定时器；宿主报告成功后 provider 还会从 store 复查权威 dirty，仍有新编辑就取消关闭并恢复焦点。Excalidraw 每次完成写入都把比较基线推进到实际快照，再按当前 scene 重算 dirty，编辑后撤销回该快照也可正确变干净；缺省 revision 的旧扩展保留原行为。dirty 边沿触发,编辑器不逐键上报 revision，宿主把 `parentSaveDocument` 携带的 revision 也纳入保存基线（取最大值），保存期间漏掉的中间 revision 不会让当前回执被误判为 stale
- `fileContent` 用于真实文件切换/外部刷新，只读切换走独立 `setReadOnly`；text 同路径仍有未保存修改时不重灌旧磁盘内容，drawio 只读用 iframe `inert` 阻止继续编辑。text-editor 在同路径外部刷新（缓冲区干净、内容被替换）时也会重建 undo 历史：否则 Ctrl+Z 能撤回重载前的旧文本，下一次保存把过期内容写回刚被外部修改的文件。ExtensionHost 还记录最近一次成功写盘的内容：`fs.watch` 回读若与之逐字相同就跳过 `fileContent`，避免保存后重载编辑器（例如关掉刚插入的 Mermaid 预览）；不同内容的外部修改仍会刷新并立即作废旧自写快照（因此 B→C→B 的最后一次外部 B 不会被吞），切换文件或重试加载时也会清空这条记录；唯一的强制例外是 `fileContent.force`(revision 恢复):缓冲区再脏也重灌并清 dirty
- 多标签记录所属 `locationId`，位置只读状态变化只同步该位置的标签，其他位置的后台标签保持原权限与对象身份；关闭前直接从 store 读取权威 dirty，不依赖 effect 镜像。后台脏标签的确认框会临时聚焦目标，取消、保存失败或保存/放弃成功关闭后都恢复此前活动标签（目标已关闭时自然不再选中它）。重命名走同一套关闭路径：改名成功后先关闭旧路径的标签再打开新路径，否则旧标签仍指向旧路径，之后再保存会把旧文件名写回磁盘（`ext:writeFile` 不校验目标是否仍存在），并留下新旧两个标签
- 写盘异常、初始或请求后切换的只读状态、15 秒未收到保存响应都由 ExtensionHost 各通知一次；普通保存统一使用通用保存错误并附上具体原因，超时会明确较晚写盘仍可能完成，关闭/重试前需确认标签状态。provider 在已注册 handler 返回 false 时只恢复焦点，handler 缺失或保存成功后权威 dirty 仍为 true 时才发关闭专用通知(不叠加 blocking alert 与 snackbar)。工具栏 Save 与关闭保存交叠时关闭保存会等到两次写入都落盘再答复，不会把未确认内容视为已保存
- 外部刷新优先精确路径，只有大小写/分隔符归一化后唯一匹配才回退，大小写不同且结果有歧义时绝不重载错误标签；未保存编辑仍优先于磁盘重载
- 编辑器保存前**自动备份**到 `.whale/revisions/<basename>/<timestamp>.<ext>`；文件名用单调毫秒时间戳(同毫秒的两次保存各留一份,不互相覆盖),列表按源文件自身扩展名还原时间戳(无扩展名文件不被最后一个点截断)。备份与恢复按**字节**读写(`Buffer` + `atomicWriteBytes`,不经过 utf8 解码):GBK / 二进制文件若按 utf8 往返,非法序列会被替换成 U+FFFD,恢复时就把损坏内容写回原文件;清理遍历的根 / 子目录失败只 warn,一个坏目录不会让整批 reject。
- 启动清理 30 天前的旧 revision(`Root.tsx` 调 `cleanupRevisions(30)`)；IPC 只接受有限、非负的 number，非法或负天数会在任何删除发生前 reject

**修订历史**:

- IPC `ext:writeFile` / `ext:listRevisions` / `ext:restoreRevision` / `ext:deleteRevision`——均过 `assertWithinAllowedRoot`(备份没有独立 IPC:保存路径直接调用主进程函数 `backupRevision`);`deleteRevision` 把 revision 路径绑定到所属文件的 `.whale/revisions/` 前缀(与 restore 相同),拒绝删除任意路径
- **恢复会先自备份**:`restoreRevision` 覆盖前先 `backupRevision(filePath)` 把当前内容写进同一修订列表(写不成就拒绝恢复并上抛)——恢复本身因此可回退,误点不会永久丢掉最新版本;UI 侧 `RevisionHistoryDialog` 的恢复按钮还带二次确认(`danger`,显示所选版本时间)
- **脏标签恢复**:标签有未保存修改时,同一条二次确认会额外说明"恢复会覆盖未保存修改";确认后 provider 重新读文件并把 `fileContent.force` 发给编辑器(text-editor 的 `shouldLoadContent` 因此为 true,丢弃缓冲区并清 dirty),读盘失败会 `notifyApp` 报错(否则下一次保存会把旧缓冲写回、覆盖刚恢复的版本)
- **恢复保留文件权限**:覆盖用的是 `atomicWriteBytes`(tmp + rename),临时文件带的是默认 mode;恢复前先 `fsp.stat(filePath).mode & 0o777`,有值就作为 `atomicWriteBytes` 的 `{ mode }` 传入,否则一次 `chmod 0600` 的敏感文件会被恢复动作悄悄放宽回 umask 默认(stat 失败只回退默认 mode,不阻断恢复)
- UI:`RevisionHistoryDialog`

**i18n**:host `setLocale` 推送,机制见 §8;全局类型抽到 `src/extensions/shared/whale-ext.d.ts`(扩展不各自 `declare global`)。

## 4. 文本查看器 / 编辑器实现要点

| 扩展 | 引擎 | 关键功能 |
|---|---|---|
| json-viewer | 自研 | 折叠树 + Ctrl-F + Copy Pretty/Minified + Tree/Raw 切换 + 大文件保护(>50000 节点锁 Raw) + JSONPath 复制 |
| html-viewer | DOMPurify（注入自身 document，非 iframe） | zoom + fit-width + 源码/预览 + 打印 + 图片开关 + 远程图片开关（默认关） + 相对图片解析 + 状态栏 |
| text-editor | CodeMirror 6 | 查找/替换 + 字体缩放 + Wrap + 状态栏 + 代码折叠(白名单语言) + **接管 txt/log/csv/tsv**|

**没有独立的 text-viewer**:txt/log/csv/tsv 全部由 text-editor 打开。CSV 没有表格视图;log 大文件没有 banner / 虚拟化(交给 CM 自管)。CodeMirror 自己能撑住 100k+ 行的 buffer;但 100MB+ 纯文本 `.log` 没有 banner 防御,直接打开可能 OOM —— 真遇到大 log 请用 `openNative` 让系统应用打开。

**跨文件切换要重置 undo**:text-editor 复用同一个 CodeMirror `view`。`fileContent` 消息换文件时若不清历史,`Ctrl+Z` 会把上一个文件的内容写进当前文件(保存即串写);程序化 `setContent` 还会把"加载"记成一笔可撤销编辑。所以 history 放进独立 `Compartment`,换文件时 `reconfigure` 成新历史,`setContent` 用 `Transaction.addToHistory.of(false)` 排除出撤销栈。

**行尾与字节格式原样回写**:text-editor 在 `setContent` 时按内容判定行尾(CRLF 比 LF 多则 CRLF,否则 LF),内部统一用 `\n` 编辑,`documentText()` 再用文件的原始分隔符拼回去(否则保存会把 CRLF 文件整篇改成 LF)。主进程按文件现有 BOM 决定写盘编码:`readTextByteFormat` 读出 `utf8` / `utf8-bom` / `utf16le` / `utf16be`,`ext:writeFile` 对非纯 UTF-8 走 `encodeTextAs` + `atomicWriteBytes`(否则带 BOM 的文件存一次就丢 BOM,UTF-16 文件被写成 UTF-8);GBK 等 legacy 编码仍按解码后的文本存成 UTF-8。干净缓冲区被重载后编辑器把 revision 归 0 上报宿主,下一次保存不会被误判成"基于过期版本"。

**解码器共用**:查看器读盘、`ext:writeFile` 的字节格式判定与全文索引抽取都走 [src/main/text-decode.ts](../src/main/text-decode.ts) 的 `decodeTextBuffer`(UTF-8 BOM → 合法 UTF-8 快路径 → jschardet + iconv-lite 兜底),所以查看器里看到的 GBK / Shift-JIS 文本与索引里的是同一份解码结果。

**用户 CSS 不得绕过图片开关**:html-viewer 的图片开关同时约束 `<style>` 里的外链——关掉远程图片时,`url(https://…)`(background / cursor / `@font-face` 都会触发)与 `@import` 仍会发请求并拉取任意 CSS。`stripRemoteCssRefs` 移除 `@import` 并把非 `data:` 的 `url()` 替成 `none`,开图片时才原样注入。DOMPurify 只管 HTML,管不到 `<style>` 文本,这是它之外必须单独做的一层。正文元素上的行内 `style` 走同一条清理:关图时对 sanitize 后的 `[style]` 元素逐个剥掉远程 `url()`/`@import`,local 声明(颜色、字号)保留。

**远程图片默认不加载**:打开一个 HTML 文件不应连接互联网——保存下来的网页常带 `<img src="https://tracker…/pixel.gif?user=…">`、`url(https://…)` 与 `@import`, 光预览就把"文件被打开、从哪打开、何时打开"发给了对方,与本地优先、离线、隐私的定位矛盾。工具栏有 **"远程图片: 关 / 开"**(持久化偏好 `html-viewer.remoteImages`,缺省即关):关着时指向网络的 `<img>`(`http(s):`、协议相对 `//host/…`、`ftp:`、`file:` 等一切带 scheme 且非 `data:` / `blob:` 的引用;Windows 盘符路径 `C:\…` 仍视为本地)被换成写着主机名的占位块([remote-images.ts](../src/extensions/html-viewer/remote-images.ts) 的 `blockRemoteImages`,`title` 保留完整 URL、`alt` 作文字),不发起任何请求;`<style>` 与行内 `style` 里的远程 `url()` / `@import` 同样剥掉。文档相对的本地图片(`./pic.png` → `whale-file://`)不受影响。显式打开后恢复原行为。CSP 的 `img-src` 仍含 `https:`,只对这个开关服务。

**用户 CSS 作用域**:`<style>` 挂在扩展页面 `document.head`,不作用域会命中工具栏与弹窗(`body{display:none}` 会把整个 UI 一起干掉)。注入后按 `CSSStyleSheet.cssRules` 改写选择器:按 `,` 拆分,`html`/`body`/`:root` 映射为 `#content`、以其开头的选择器换前缀,其余统一前置 `#content `;`@media`/`@supports` 递归处理,非 `CSSStyleRule` 分组(如 `@keyframes`)原样跳过;访问 `cssRules` 被浏览器拒绝时保留未作用域文本而不是丢掉整张表。切到没有 `<style>` 的文档时注入空串会把 `#whale-user-style` 整条移除,上一份文档的样式不会跟着新文档继续生效。

各查看器/编辑器共享 `src/extensions/shared/zoom.ts` 与 `keymap.ts`。

**相对图片解析**:html-viewer 把 sanitize 后的 HTML 直接注入自身 `document` 的 `#content`(不是 iframe);host 在 `fileContent` 里带 `dirPath`(文件所在目录),viewer 在注入后把 `img[src]` 的相对路径解析到 `dirPath` 下,再经 `encodeWhaleFileUrl` 生成 `whale-file://`,因此 CSP 的 `img-src` 增加 `whale-file:`。解析只接受 `dirPath` 内的相对路径:绝对路径、`//` / `\\` 前缀、带 scheme 的 URL、`..` 以及 `%2e%2e` 等编码后的越界一律返回 null 并保持原 src;图片开关关闭时不解析。`whale-file://` 请求由主进程 `assertWithinAllowedRoot` 守卫,只服务已配置 location roots 内的文件。

**文档相对链接**:同一套越界判定(`resolveRelativeHref`)也用于 `<a href>`:`./notes.pdf` 这类相对引用按文档目录解析成 `file://` URL(UNC 形如 `file://server/share/…`,否则 `file:///C:/…`)再交给宿主 `openNative`;绝对路径、带 scheme 的 URL 与 `..` 越界原样转发,`#anchor` 留在预览内滚动。

## 5. 媒体与文档类

| 扩展 | 后端 |
|---|---|
| image-viewer | 原生 `<img>` + Lightbox 缩放 / pan / 旋转 / `flipH` / `flipV`;`<` `>` `Space` 等快捷键。图像经 Blob URL 挂到 `<img>`(`object-url.ts` 跟踪当前 URL),换文件/出错/iframe 卸载时 `revokeObjectURL`(否则看过的每张图都会在 iframe 生命周期内常驻内存)。CSP `img-src` 含 `blob:` |
| heic-viewer | libheif-js wasm 解码;大文件同步阻塞 → iframe 显示 "Decoding…"。每次解码出的 `Image` 都在 `finally` 里 `free()`(被后续加载顶掉、主图解码失败时同样释放),反复切换 HEIC 不会把 wasm 堆越吃越大 |

**PDF 支持**：内置扩展中不包含 pdf-viewer；PDF 仍由主进程提供页 1 缩略图（`thumb-render.ts`）与全文索引（`fulltext.ts`），因此保留 `pdfjs-dist` 依赖及相应的 `builder.json` asarUnpack 配置。

## 6. 双层 iframe 套第三方 webapp

`excalidraw-editor` 与 `drawio-editor` 共享这条拓扑:`ExtensionHost` (外层 iframe) → 内层 iframe 加载第三方 webapp。

**四件硬约束**(缺一不可):

1. **`registerSchemesAsPrivileged([{scheme:'whale-extension', privileges:{standard:true, secure:true}}])`** 必须在 `app.ready` 之前调用（声明在 [protocol/privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts) 的 `PRIVILEGED_SCHEMES`，main.ts 模块顶层调 `registerPrivilegedSchemes()`；`privileged-schemes.test.ts` 钉死特权形状）；否则 origin 是 opaque,`document.cookie` 抛 `SecurityError`
2. **不要**给 `whale-extension://` 响应套**主窗口** CSP;`onHeadersReceived` 跳过该协议。扩展页的安全性由 `protocol.handle` 响应里的 per-extension CSP 头 + 各扩展 meta 治理(见 §1 "安全"/CSP 段),主窗口策略对 drawio 过严(会阻断 unsafe-eval/worker)
3. build 第三方 webapp 时**不要**过滤子目录;drawio `App.main` 同步等子资源 200,失败不发 `init`
4. 第三方 webapp 的 embed 协议经常"遗留字符串握手"+"结构化 JSON"两套;drawio 是 `proto=json` URL 参数切换

Draw.io 的本地 Link/Lightbox 会请求 `drawio-assets` 目录 URL。`extension-protocol.ts` 仅把 `drawio-editor/drawio-assets` 精确根路径（含尾斜杠变体）映射到该目录的 `index.html`,其他扩展目录仍保持 EISDIR/404,不开放通用目录索引。构建时 base/lightbox 使用无尾斜杠 URL,viewer/base/lightbox 都由独立赋值固定到本地,避免 vendor `PreConfig.js` 重置与赋值顺序影响。

**Excalidraw 字体**：字体随包放在 `dist/prod/fonts`，画布通过 `FontFace` + `url()` 从 `whale-extension://excalidraw-editor/fonts/…` 加载，并按 unicode-range 只取所需子集；具体文件数量与体积以构建产物为准。注意三点：
- `whale-extension://` 未开启 `supportFetchAPI`，导出 SVG 时 `generateFontFaceDeclarations` 通过 `fetch()` 内嵌字体的路径受此限制，但不影响画布渲染。
- 字体源同时包含本地 URL 和上游 esm.sh 回退 URL；浏览器会对回退 URL 做 CSP 求值，即使字体未使用也可能记录 `font-src` 违规，不能据此判断本地字体加载失败。
- 打包冒烟只按消息形状归类这组已知 CSP 报告，不把源列表写死；其他 console error、pageerror、requestfailed 和 404 仍零容忍，不能全局忽略字体或 console 错误。

上游 `drawio-offline` 包不包含 `embed-static.min.js` 或 `embed.js`(只有 `embed.dev.js`),所以 `EditorUi.getHtml` 的 HTML-embed 仍有上游资源缺口；本地 Link/Lightbox 与 viewer-static 可服务不等于 HTML-embed 已修复。不要简单把 `embed.dev.js` 改名冒充正式 bundle。

**excalidraw**:直接 `@excalidraw/excalidraw` 嵌入,scene restore + dirty 跟踪 + 从目录树拖文件嵌入(图片经原生嵌入;非图片插入带链接的缩略图,点击用系统程序打开)。0.18.1 的 API 可能早于异步 `initializeScene` 暴露,此时立刻 `updateScene` 会被随后初始化的空场景覆盖;首份 `fileContent` 不直接写 API,而是 resolve 进一次性 Promise,由 `<Excalidraw initialData>` 参与初始化并原子恢复,`consumed` 之后的刷新才走 `applyScene`。非空内容先经 `parseExcalidrawScene` 验证 `type==='excalidraw'` 且 `elements` 缺省或为数组,避免上游 total `restore` 把 `{}`、library export 等合法 JSON fail-open 成空场景。恢复失败会向宿主 post `{type:'error',fatal:true,path}` 后重新抛出(不静默 `restore({})` 用空白场景吞掉错误);扩展不设置可保存路径且内部 Save 被 `restoreFailedRef` 阻断,宿主同时禁用 Save 并显示带 Retry 的错误界面,避免空场景覆盖源文件。失败时关闭保存立即返回 false(不等 15 秒超时);Retry 重挂 iframe 时清空旧 revision 与自写回读快照,成功恢复后强制上报 dirty=false 对账。

**drawio**(`useWhaleBridge.ts` + `drawio-bridge.ts`):

- `drawio-offline` webapp + `?proto=json` 结构化协议
- `EMPTY_DRAWIO` 单行占位符(`<diagram>` 紧跟 `<mxGraphModel>`,零空白),避免 `parseDiagramNode` children 分支失败
- Drawio 保存实测走 `export` action event(不是 `autosave`/`save`);bridge 只对 `export` 调用 `getXml` 并映射为 `{kind:'xml',xml}`，`autosave`/`save` 仅触发 `onChange`，不额外生成 XML 保存消息
- drawio `editor.modified` 默认 false(画了 shape + 1.5s autosave timer 后才翻 true),工具栏 Save 不依赖 dirty 直接允许(未修改 = no-op 写盘)
- unmount 会注销 save/message handler、清 XML timer 并 reject pending requests；销毁后不再 postMessage，异步保存与图片插入也不得继续更新已卸载组件。`fileContent` 刷新只重绑 handler，不取消已经开始的保存或图片插入；若切换到另一文档，尚未完成的图片插入会在写 XML 前中止，避免把旧文档的拖入内容写进新文档。图片插入是 read→append→loadXml 的读改写：**读不到当前图表时中止并提示，不加载任何替换文档**(否则一个单 cell 文档会覆盖整张图)。并发拖入走 promise 链**串行**(in-flight 早退会静默丢掉第二个文件:调用方收不到错误,文件就是不出现)。非图片 drop 的标签在 `html=1` 下按 HTML 渲染，文件名先做 HTML 转义再做 XML 转义（双层是刻意的：XML 解码后仍是 `&lt;…&gt;` 文本），否则名为 `<img src=x onerror=…>` 的文件会被 drawio 当标记渲染。
- 同路径 `fileContent` 带**新内容**会重载图表(外部编辑 / 文件夹监听的刷新路径);`file.force`(revision 恢复)连逐字相同的字节也重载并清 dirty,而相同字节且无 `force` 不重载——否则每次保存后的回读都会把图表重灌一遍、丢掉刚拖进来的编辑状态。

**文件链接按相对路径存储**(共享的纯路径工具 [src/extensions/shared/relpath.ts](../src/extensions/shared/relpath.ts),来龙去脉见 [docs/20](./20-relative-links.md)):drawio 的 `<UserObject link="…">`(以及 drawio 自己写出的 `<mxCell link="…">`)和 excalidraw 的 `element.link` 在盘上都存成相对图表文件所在目录的 `./sub/foo.png`(一律正斜杠加 `./` 前缀,与操作系统无关);只有目标落在图表目录**之内**才转相对,需要 `..` 的、指向目录外的、外部 URL(http / mailto …)保持原样。盘符 / UNC 路径判断「在不在目录内」时不分大小写,POSIX 路径分大小写,对不上就不转、保持绝对(哪边都安全)。

- drawio:加载时 `rewriteDrawioLinksToAbsolute`([drop-xml.ts](../src/extensions/drawio-editor/drop-xml.ts))把相对链接还原成绝对 `file://` URL 再交给 drawio,运行时与旧的绝对链接世界逐字节一致,宿主的点击转发(`openLinkExternally` → `openPath`)不用改;保存时 `rewriteDrawioLinksToRelative` 把目录内的绝对 `file://` 链接转回相对,老图里仍是绝对链接的打开再保存就自动迁移。重写用 `DOMParser` 按属性 `[link]` 匹配,XML 解析失败时原样返回。
- excalidraw:场景里的 `element.link` 加载时**不**改写,保持相对;点击时 `onLinkOpen` 用 `linkToAbsolute` 就地解析成绝对路径再 `openLinkExternally`([app.tsx](../src/extensions/excalidraw-editor/app.tsx))。保存时 `rewriteExcalidrawJsonToRelative` 做一遍迁移(插入文件时也直接写相对链接),JSON 解析失败时原样返回、不因链接重写挡住保存。

真机端到端(拖文件 → 存盘 → 移动目录 → 重开点击)尚未验证,见 docs/20 §12。

## 7. 扩展 i18n 与主题

- host 语言变化 → push `setLocale` → `extension-api.js` 集中 `onLocale()` + `t(I18N)` → 工具栏 / 状态栏 / 菜单文案刷新
- 6 个 DOM 型 viewer/editor 统一走 [src/extensions/shared/i18n.ts](../src/extensions/shared/i18n.ts):`pickStrings(I18N)` 取当前语言文案、`syncDocumentLocale()` 设 `document.documentElement.lang`、`onLocaleChange(handler)` 包装 `window.whaleExt.onLocale`;各扩展只保留自己的 `interface Strings + I18N: Record<string, Strings> + applyLocale()` 文案表(文案不同,不合并)。html-viewer / text-editor 的 locale 回调还要刷新状态栏与 CM 里已渲染的 UI,所以传的是本地包装函数
- 扩展文案表目前只有 `en` / `zh` 两套:6 个 DOM 扩展的 `I18N` 都只有这两个键,`extension-api.js` 的 `t()` 按「当前 locale → 基础语言(`zh-TW` → `zh`)→ `en`」回落,所以 zh-TW 看到简体、ja / ko 看到英文;drawio 桥同样只传 `zh` / `en`(`drawio-bridge.ts` 的 `lang: lang.startsWith('zh') ? 'zh' : 'en'`)。主应用的 5 语言不覆盖扩展内部文案
- 主题同样收口到 [src/extensions/shared/theme.ts](../src/extensions/shared/theme.ts):`detectInitialTheme()`(首帧 matchMedia,失败兜底 light)+ `applyThemeToDocument(theme)`(设 body `data-theme`)。text-editor 的本地 `applyTheme` 只保留必需的 CodeMirror `themeCompartment.reconfigure`,body 属性仍交给共享函数;drawio / excalidraw 是 React 应用、不用 `data-theme`,仅用 `detectInitialTheme()` 作为 theme state 的初值(运行时仍由 `setTheme` 驱动)

## 8. 已知坑(在本模块反复踩)

详见 [docs/09-known-issues.md](./09-known-issues.md)。重点:

- `BINARY_EXT` 误加 `drawio` / `dio` → host 按 base64 注入 → `loadXml` 报 "Start tag expected"(mxfile 是 UTF-8 文本)
- drawio `readFirstDiagramXml` 对无 `%` 前缀的 body 盲目 inflate → "invalid bit length repeat"
- drawio `export` action event(不是 `autosave`/`save`)才调用 `getXml`；`autosave`/`save` 只触发 `onChange`
- drawio `editor.modified` 默认 false → Save 按钮不能依赖 dirty
- drawio embed 默认 `parent.postMessage('ready', '*')` 字符串握手 → 加 `?proto=json` 切到结构化协议
- `pdfjs-dist` `cMapUrl` / `standardFontDataUrl` 必须是**纯文件系统路径 + 结尾 `/`**(主进程路径,不是 `file://` URL;缩略图 / 全文索引管线同样适用)
- `pdfjs-dist` `cmaps/ standard_fonts/ wasm/` 已加进 `builder.json` `asarUnpack`
- 编辑器(CodeMirror) Compartment 切换不触发 `contentChangedInEditor`(vs. drawio 教训)；dirty 为边沿触发，宿主在 `parentSaveDocument` 携带 revision 时以其为保存基线，不依赖逐键消息
- Edit 工具在 Windows 偶发写入 `\0` null 字节 → grep 报 binary file → 用 Write 重写干净

## 9. 宿主结构与消息边界

- **RPC 分发**:`request* → reply` 消息由 [extension-host/rpc-cases.ts](../src/renderer/components/extension-host/rpc-cases.ts) 处理；`forwardRpc` 统一调用 ipcApi 并构造成功 / 错误回包，`createRpcHandler` 返回“是否处理”，非 RPC 消息回落 [useInboundMessages.ts](../src/renderer/components/extension-host/useInboundMessages.ts) 的 switch。当前该通道仅用于 `requestHeicWasm`；测试见 [rpc-cases.test.ts](../src/renderer/components/extension-host/rpc-cases.test.ts)。
- **消息来源**：接收端 `ExtensionHost` 同时校验 `event.source === iframe.contentWindow` 与 `event.origin === whale-extension://<extId>`（[extension-types.ts](../src/shared/extension-types.ts) `extensionOrigin`），防止导航后的 frame 冒充原扩展。主进程 `will-frame-navigate`（[frame-navigation.ts](../src/main/frame-navigation.ts)）把子 frame 限定在 `whale-extension:` / `about:` / `blob:` / `data:`；宿主 → iframe 的 `targetOrigin` 使用具体 origin。**遗留**：扩展 → 宿主的 `window.parent.postMessage` 仍为 `'*'`，因为生产 `file:` 与开发 dev server 没有可用的固定 origin 字面量；接收端的 source + origin 校验是实际执行面。
- **CSP 两条通道**:`frame-ancestors` / `sandbox` 只能经响应头生效，由 `csp-policy.generated.json` 与 `extension-csp.ts` 执行；meta 保留其余指令，不带 `frame-ancestors`。清单缺失或扩展 id 未知时 **fail-closed** 到内置 baseline 并 `console.warn`：drawio / HEIC 所需追加项可能缺失并导致加载失败，不静默放行嵌入。dist 扩展产物与主进程必须同版本发布。
