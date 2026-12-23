← 返回 [plan.md](../plan.md)

# 15 · 性能审计与待办清单

> 2026-07-12 全量性能审计的追踪清单(plan.md §D「文档维护约定」第 4 条的**例外**)。每项完成后压成 1–2 行 ✅(保留「做了什么 + 关键坑」,细节在 git/code);评估不做的移到文末「已接受的取舍」。审计方法:`src/main` + `src/renderer` 代码扫描 + docs(01/04/06/08/09)遗留提取(代码内无 TODO/FIXME 标记)。
>
> **现状**:Tier 0–3 全部闭环;单层 `listDirectory` 的条目上限、`assertWithinAllowedRoot` 的目录级 realpath 缓存与 i18n 语言包按需加载均已于 2026-12-20 接上,同日「2026-12-07 审阅待办」的最后一条(高级搜索的标签过滤)也已实施——当前没有未实施的性能项。0.4.9 瘦身移除的 office / CAD / 电子书 / 压缩包 / pdf-viewer / md-editor / AI 助手模块,其专属性能项已随代码删除、不再追踪,通用教训见「可复用范式」。
>
> **2026-11-23 GUI 审核 P2 视图性能**(已完成):稳定 `columnLabels`/`commandsDeps`/`cellData` 引用以恢复 memo;目录树缓存原始列表、把隐藏过滤下沉到行构建;MediaLightbox 键盘监听不再随缩放重绑;Mapique 删多余 forceRender;Calendar 的 DayCell/常量数组 memo 化;KnowledgeGraph 的 prefs 写入只在切位置/卸载各一次;四视图的新增/删除/拖拽统一走 `lookupEntry`/`lookupEntryIndex` 的 O(1) 查找;GridCell/PropertiesTray 与 Row 统一 `listDateFormat`。实现细节见对应组件注释。

---

## 🔴 Tier 0 — 最大收益

### P0-1. files 索引增量 ✅
[index-db.ts](../src/main/index-db.ts) `ingestFiles` 增量:`filesPrior(rootPath)` + 签名 `mtime|size|tags` 命中即跳过 upsert(不碰 `files_au` FTS 触发器),删除 = `prior` 里不在 `seen` 的逐条删。**tags 必须进签名**——sidecar 改标签不改 mtime,漏了标签编辑就不重索引。

### P0-2. 索引进 utilityProcess 沙箱 ✅
[index-worker.ts](../src/main/index-worker.ts) + [index-worker-host.ts](../src/main/index-worker-host.ts)(惰性 spawn / 崩溃重 spawn / before-quit kill)+ [index-protocol.ts](../src/main/index-protocol.ts)(op 判别联合);`ipc.ts` handler 转 `request()` 转发,`assertWithinAllowedRoot` 留主进程。**打包三坑**:`utilityProcess.fork` 是 asar 原生(别做 asar→unpacked 重写);worker 用 `process.parentPort`(不是 `import { parentPort }`);entry 锚 `__dirname`(dev 的 `getAppPath` 是项目根)。详见 [docs/04 §9](./04-search-index.md) / [docs/09 §23](./09-known-issues.md)。

### P0-3. Mapique marker 不重建 ✅
[mapique/MapiqueMap.tsx](../src/renderer/components/mapique/MapiqueMap.tsx) 抽 `React.memo<GeoMarker>`(组件在 [mapique/GeoMarker.tsx](../src/renderer/components/mapique/GeoMarker.tsx)),传原始 `state` 字面量(非整 `selected` Set);`selectRow`([mapique/useTraySelection.ts](../src/renderer/components/mapique/useTraySelection.ts))与 marker 点击([mapique/useMarkerHandlers.ts](../src/renderer/components/mapique/useMarkerHandlers.ts))改读 `useMapiqueData` 的 `visibleTrayEntriesRef` + `allTrayEntriesRef` + `trayIndexByPathRef`——闭包捕获的 `visibleTrayEntries` 在 `distance` 排序下每次 `moveend` 都换身份,会让所有 marker memo 失效(顺带 `findIndex` O(n)→O(1))。

### P0-4. Kanban/Matrix/Gantt 卡片 memo + 虚拟化 ✅
① `EntryCard = memo(EntryCardBase)`,拖拽载荷延迟到 drag start 构造,选中集合经 `entryIndex` O(1) 解析,不再让每张选中卡片遍历整个目录。② [EntryCardStack.tsx](../src/renderer/components/EntryCardStack.tsx) 用 react-window v2 `List` + `useDynamicRowHeight` 接 Kanban 列体与 Matrix 象限体;[EntryCardStrip.tsx](../src/renderer/components/EntryCardStrip.tsx) 用单行 `Grid` 接 Matrix 未打标托盘与 Gantt 收件箱,固定 220px 卡宽 / 148px 行高。**坑**:row / cell 不能 `memo`(v2 要函数);纵向 row 包 flex-column 让卡片 `mb:1` 算进测量高;DnD 不受影响(drop target 是包裹 Box)。

---

## 🟠 Tier 1 — 高收益小改

### P1-1. 异步二进制探测 ✅
外部转换二进制探测走异步 `execFile` + `_inflight` 去重、返 `Promise<string|null>`;原 office/CAD/电子书转换栈已随 0.4.9 删除,现存同形实现只有 HEIC wasm 读取(`requestHeicWasm` → `forwardRpc`)与主进程内联能力,`execFile` 的 callback 化原则仍适用于任何新增外部二进制。

### P1-2. persist 删 console.log ✅
[persist-storage.ts](../src/main/persist-storage.ts) 删 3 条 debug `console.log` + 多余 eslint-disable,保留 catch 分支的 `console.error`(真 IO 失败诊断)。见 [docs/02 §8](./02-file-io.md)。

### P1-3. viewDepth>1 递归聚合缓存 ✅
[recursive-cache.ts](../src/main/recursive-cache.ts):按 `<dir>/.whale/index-recursive/d<depth>.json` 缓存 scan 结果;**双守卫失效**(`dirPath` 挡文件夹移动 + `folderMtime` 挡子项增删),`invalidateRecursiveScan` 清祖先 ≤5 层,挂 6 个 fs-op 钩(含原先无钩的 mkdir)。sidecar 读更便宜,故未纳入。

### P1-4. GanttRow memo 解锁 ✅
GanttView→GanttTimeline 的 6 个内联闭包稳定为纯转发 / `useCallback`。原先的 spoiler(per-row `onCommit` adapter 每行新函数)已消除:[GanttTimeline.tsx](../src/renderer/components/gantt/GanttTimeline.tsx) 把 `onClick` / `onCommit` 直传给 GanttRow,entry 绑定在 GanttRow 内。

### P1-5. 文件夹缩略图并发上限 ✅
[concurrency.ts](../src/main/concurrency.ts) 加 `thumbnailSemaphore = Semaphore(4)`,`doGenerateThumbnail` 只把 encode+write 包进 `run`(便宜的 kind/stat/reuse 短路留 permit 外)。所有调用方自动覆盖。

---

## 🟡 Tier 2 — 中等收益

### P2-1. 缩略图内存缓存 ✅
[thumbnail.ts](../src/main/thumbnail.ts) `loadThumbnail` 加进程内 LRU(`Map<path,{mtimeMs,dataUrl}>`,cap 500);失效信号 = thumb 文件 `mtimeMs`(重生成必换 mtime → 自动 miss),`fsp.stat` 兼存在检查。`loadFolderThumbnail` 的结果缓存 2026-12-20 补上(进程内 `folderThumbCache`,上限 200,`wst.jpg` 的 `{mtimeMs, size}` 变了才重读,`null` 不缓存;行为见 [docs/06 §3](./06-thumbnails.md),记录见 [docs/19 P3-22](./19-code-audit.md));`whale-file://` 直传是更彻底退路。

### P2-2. count(*) 轮询 → O(1) ✅
[index-db.ts](../src/main/index-db.ts) 加 `meta(key,value)` 表,`files_count` 每次 ingest 末尾写 `seen.size`(自愈);老库回退一次 `count(*)`;`hasFulltext` 改 `SELECT 1 ... LIMIT 1`。

### P2-3. prepared statement 缓存 ✅
`prepareCached(db, sql)` + `WeakMap<DB, Map<sql, Statement>>`(按 DB 实例 key,关连接自动回收),只缓存热路径(文件查询 / 高级查询 / distinctTags / 全文查询)。

### P2-4. selector 稳定化 ✅
[Sidebar.tsx](../src/renderer/components/Sidebar.tsx) 整 slice → 窄字段。新建 [constants.ts](../src/renderer/constants.ts) 的 `EMPTY_OBJ`/`EMPTY_ARR`(`never` 通配),harden TagGroups/TagLibrary/TaskReminder/AdvancedSearchDialog 的 `?? {}`/`?? []`——reducer 其实早已初始化这些字段,属 defense-in-depth。

### P2-5. EntryTagChips/ThumbIcon memo ✅
各包 `memo(Base)`;调用点把内联 `containerSx` hoist 成模块常量、tagless `?? []` → `EMPTY_ARR`(否则 memo 永不命中)。ThumbIcon 的 props 全 primitive/稳定 Map,调用点直接生效。

### P2-6. KanbanView bucketEntries memo ✅
`stageValues`/`buckets`/`columnKeys` 全 `useMemo`;`stageValues` 来自 `stages.map`,必须先 memo 否则 buckets 永不命中。

### P2-7. 重型原生依赖惰性加载 ✅
[lazy-native.ts](../src/main/lazy-native.ts):`getSharp`/`getCanvas`/`getExifr`/`getChardet`/`getIconv`(`createRequire(__filename)` + 缓存),thumbnail/exif/ipc/font-thumb 去静态 import,webpack externals 加 exifr/jschardet/iconv-lite。**sharp 类型坑**:`typeof import('sharp')['default']`(namespace 不可调用)。原列本项的 `drawio-thumb.ts` / `excalidraw-thumb.ts` 是未接入主流程的死代码(缩略图走品牌图标,没有 drawio/excalidraw kind 分支),已删([docs/06 §3](./06-thumbnails.md))。

### P2-8. 文件协议真实背压 ✅
[protocol-range.ts](../src/main/protocol-range.ts) 用 Web Stream `pull()` 驱动暂停/恢复 Node stream;每 chunk 入队即 pause,cancel/error/destroy 均清理。保留 Range/headers,慢消费者下仅 Node highWaterMark + 单 chunk 的有界预读。

### P2-9. 扩展嵌图 base64 移到 Main ✅
`fs:readFileBase64` 过 allowedRoots 后用 `Buffer.toString('base64')`;ExtensionHost 删除逐字节十六进制拼装/btoa,保留 MIME 与失败回退。

### P2-10. 拖动设置不再逐 mousemove 持久化 ✅
列表列头的列宽([useColumnResizeGesture](../src/renderer/components/file-list-header/useColumnResizeGesture.ts))、PropertiesTray 宽度改本地预览 + pointer capture,pointerup 只提交一次最终值;cancel/lost capture/unmount 清理,不改 redux-persist flush/原子写。

### P2-11. FolderViz 消除重复递归扫描 ✅
FolderVizView 复用 DirectoryContentProvider 的 `entries/loading/error/refresh`,以 `useMemo` 建树;filterMode 只改纯前端投影,不再重复 `listDirectoryRecursive`。

### P2-12. 日期标签按需订阅分钟 ticker ✅
TagMetaProvider 仅在存在日期族标签时订阅共享 now store;普通/评分/period 标签不再每分钟重算 allTags/自动配色/context,日期进入/退出会正确订阅/退订。

### P2-13. Gantt 泳道查找预索引 ✅
[useTimelineLanes.ts](../src/renderer/components/gantt/useTimelineLanes.ts)(P3-36 前在 `GanttTimeline.tsx` 内)预计算 `scheduledByPath`(保留每 path 首项,等同 Array.find),displayRows 与 hiddenLaneCount 两处查找由 O(N·T) 降为 O(N+T);chooseLane 与折叠语义不变。

### P2-14. PropertiesTray 移除闲置订阅/重复投影 ✅
日期输入仅在 addTag 动作时取 `new Date()`,不再为输入框常驻订阅分钟 ticker;workflow `stageValues` 改 useMemo,避免每次 render 新建数组。

### P2-15. 递归隐藏路径按祖先剪枝 ✅
`filterRecursiveEntries` 过滤隐藏目录的全部后代,Provider 的 entries 与 sidecar 读取使用同一可见集;修复 FolderViz 幽灵节点和 FileList 深度>1的隐藏子项泄漏。列宽拖动预览与提交共享 LIST_COLUMN_BOUNDS;嵌图补齐 avif/tiff/ico MIME。

---

## 🟢 Tier 3 — 较小 / 长期

### P3-1. 零碎项
- ~~`firstThumbnailableFile`~~ — **评估不做**:find-first + 早返回,首候选即中(1 stat),并发反而过度取数。
- ~~`distinctTags` 计数表~~ — **评估不做**:非热点(高级搜索才开一次),多对多 trigger 复杂易漂移。
- ✅ `importExternal` 串行 cp → `mapWithConcurrency(4)`(name dedup 无竞态:同步在首 await 前)。
- ✅ [atomic-write.ts](../src/main/atomic-write.ts) 每写扫残留 temp → per-target `sweptTargets: Set`;同 target 串行、跨 target 并行,失败写不毒化队列(详见 [docs/02 §7](./02-file-io.md))。
- ✅ `readHeicWasm` 缓存源 Buffer(仍返新拷贝)。
- ✅ `extractPdfText` 内存上限:单文件超过 `MAX_PDF_BYTES = 128 MiB` 直接跳过(保留既有索引行 + 警告),不再整文件读进 worker;N 个超大 PDF 并发也不会叠加成 OOM。
- ✅ renderer:[FileToolbar](../src/renderer/components/FileToolbar.tsx) `recents` memo + RO 守卫;[GanttTimeline](../src/renderer/components/gantt/GanttTimeline.tsx) 删 no-op RO;[GalleryView](../src/renderer/components/GalleryView.tsx) RO 守卫。
- ✅ renderer 留言看板:[share-listing-cache.ts](../src/renderer/services/share-listing-cache.ts) 缓存目录清单(30 秒新鲜、64 个文件夹、在途请求共用、失败保留旧清单),`useFileLookups` 按文件夹并发读、父目录用纯函数算、清单没变不重渲染;缩略图缓存提到模块级。见 [docs/10](./10-ui.md)。

---

## ✅ 已接受的取舍(决定不做,勿重复提)

| 项 | 出处 | 理由 |
|---|---|---|
| depth-5 node_modules 200–500ms | [docs/08](./08-data-depth.md) §9 | 有截断 + loading 反馈;P1-3 缓存是退路 |
| PDF 缩略图 CJK `notdef` | [docs/06](./06-thumbnails.md) §7 | canvas 缺 CJK 字表,内嵌字体代价过高;读者可用系统阅读器 |
| 缩略图无大文件保护 | [docs/06](./06-thumbnails.md) §7 | 仅 video 有首帧捷径;非 video 大文件全解码 |
| per-folder depth override | [docs/08](./08-data-depth.md) §11 | 「不做,真需要再补」 |
| 首次索引大语料慢 | [docs/04](./04-search-index.md) §9 | loading spinner 缓解;P0-2 已消除主进程阻塞 |
| index.db 无单事务原子性 | [docs/04](./04-search-index.md) §9 | 缓存可重建,correctness 取舍 |
| `whale-file://` handler 走 `statSync` | [protocol-range.ts](../src/main/protocol-range.ts) | `<video>` range 热路径,异步化会伤 seek |
| buildIndex 每目录重读 wsd.json | [sidecar.ts](../src/main/sidecar.ts) `readSidecars` | 标签不改 mtime,mtime 缓存会错 |

---

## 🔧 可复用范式

- **缓存形状**:mtime 失效 + 原子 `.tmp`+rename + `inflight: Map<key,Promise>` 去重 + fs-op 钩([recursive-cache.ts](../src/main/recursive-cache.ts) 是现存范本)。
- **惰性原生 require**:`createRequire(__filename)`(`getSharp`/`getPdfjs`/...);注意 [docs/09 §19](./09-known-issues.md) CommonJS 硬约束。
- **批量让步**:`INGEST_BATCH=1000` + `setImmediate`、`mapWithConcurrency(8)`。
- **长任务不占主线程**:重 CPU/重 IO 一律进 utilityProcess 或 worker,主进程只留路由与校验(P0-2 的教训)。
- **memo 先修 spoiler**:先查闭包/内联对象身份,再谈 `memo`——P0-3 / P1-4 都是 spoiler 先死、memo 才生效。

---

## 剩余

Tier 0–3 全部闭环(P3-1 的 `extractPdfText` 整读内存也已由 `MAX_PDF_BYTES = 128 MiB` 关闭);「2026-12-07 审阅待办」的最后一条(高级搜索的标签过滤)已于 2026-12-20 实施,见下方「2026-12 代码审阅收口」。当前没有未实施的性能项。

### 2026-12-23 双击打开扩展页提速 ✅
- ✅ **扩展页乐观挂载**:`openWithExtension` 在读盘前插入并激活 `contentPending` 标签，`ExtensionHost` 立即挂载，让扩展 iframe 冷启动与文件读取并行；`useHostEnvelopes` 在读盘完成前扣住占位 `fileContent`，读回后用真实字节更新同一标签。读盘失败回退活动标签，Symbol token 防关闭/淘汰后的旧读盘写进复用 id 的标签，`reloadContent` / `reloadTabByPath` 跳过 pending 标签。见 [docs/07](./07-extensions.md)。
- ✅ **切换标签不再重渲布局与文件列表**:`ExtensionContextProvider` 删除每次打开都翻转的 `loading` 状态，新增布尔 context `useExtensionHasActiveView`；`MainLayout` 拆出 `ExtensionStage`（标签栏 + `ErrorBoundary` + `Suspense` + 懒加载 `ExtensionViewPanel`），只订阅 `hasActiveView`。`FileList` 自身 memo 挡住外壳重渲，`DirectoryTree` 只订阅 actions context。见 [docs/01](./01-architecture.md) §12。

### 2026-12 代码审阅收口(资源开销与渲染边界)✅
- ✅ **目录排序**:`localeCompare` 带 options 每次比较新建 `Collator`(10k 条 ≈ 395ms),主进程 `fs:listDirectory` 与渲染层 `compareEntries` 改用 [name-collator.ts](../src/shared/name-collator.ts) 的模块级 Collator(≈ 7ms,排序结果逐项相同)。
- ✅ **深度视图的 sidecar 批量守卫**:`sidecar:readForPathsDetailed` 逐个词法校验 + 按父目录去重各做一次 realpath 校验([ipc/meta.ts](../src/main/ipc/meta.ts)),该批读只从路径派生 `<dir>/.whale/`,目录才是真边界。
- ✅ **旧版 sidecar 回退不再跑第二遍**:`readSidecardsForPathsDetailed` 删除逐文件 Pass 2——Pass 1 的 `readSidecarsCore` 在无 `wsd.json` 时本就走迁移路径把旧版逐文件 sidecar 折进结果,第二遍只是对「确实没有标签」的文件再各做 3 次失败 IO + 一次目录锁。
- ✅ **SQLite `synchronous = NORMAL`**:`index.db` 是可重建缓存,WAL 下断电只丢最后几次提交、下次扫描重灌;`FULL` 让每批 ingest 与每条 EXIF 写都 fsync。
- ✅ **watcher 小批量变更走定向重建**:≤ 1000 条且上次未失败时发 `index:refreshPaths` 只重扫被触碰的路径,溢出 / 超限 / 上次失败退回 `index:build` 全量([docs/04 §10](./04-search-index.md))。
- ✅ **键盘光标不再重渲全部行/格**:`focusIndex` 改为稳定身份的 store([focus-store.ts](../src/renderer/components/focus-store.ts)),行 / 格各自用 `useSyncExternalStore` 订阅,移动光标只渲染失焦与得焦的两个 cell;列表行与网格卡片的 ref 回调、静态 `sx` 片段提为模块常量。
- ✅ **缩略图三次 IPC 合一 + 共享 IntersectionObserver**:见 [docs/06 §4](./06-thumbnails.md)。
- ✅ **`FileList` 的时钟订阅按需开关**:只在 `date:` / `smart:*` 过滤激活时才订阅分钟 ticker(`useNowWhen`),其余过滤根本不订阅;`handleAddTag` 改读 `getNowSnapshot()`,不再把 `now` 经 cellData 传给每一行。
- ✅ **ExtensionContext 拆成 actions / tabs 两个 context**:`DirectoryTree`、`FileList`、`FileListEntryContextMenu` 等只要动作的消费者不再随 tab 切换 / loading / error 重渲;`FileList` 自身包 `memo`(无 props),挡住 `MainLayout` 在 tab 切换时的重渲。
- ✅ **灯箱图片经 `whale-file://` 取字节**:保留 Blob + object URL 的 LRU,字节由协议 `fetch` 流式返回([whale-file.ts](../src/renderer/services/whale-file.ts);协议注册含 `corsEnabled`,见 [docs/13](./13-security.md) §3),不经 IPC 结构化克隆;`Content-Type` 不可用时按扩展名推断 MIME;仍按原分辨率解码(8× 缩放范围有意不降采样);相邻预加载按文件去重,关闭灯箱或切换目录时作废未落地的加载并释放已到的 Blob URL;`<img decoding="async">`;HTTP 错误直接显示在灯箱(`Could not read file (HTTP 404): name`)。
- ✅ **启动语言在挂载前同步**:`redux-persist` 门控放行前就把 i18n 切到持久化的语言([configureStore.ts](../src/renderer/store/configureStore.ts)),首帧不再先渲染英文再切换。
- ✅ **删除死代码 `FileSelectionContextProvider`**:唯一使用者是 `FileList` 写回去的 effect;选择集仍以 `useFileListSelection` 为准。`FolderViz.buildTree` 的子节点查找由线性 `find` 改为每节点 `Map`;`GalleryView` 的 `selected ?? new Set()` 改为模块级空集。
- **评估保留**:列表 / 画廊各自自带的 `ResizeObserver`(与 react-window 的 `onResize` 并存,两个写入者宽度一致;注释写明是为属性托盘开合时列数即时更新而加,无 GUI 无法验证删除后 `onResize` 覆盖同一时机);网格卡片上的 MUI `Tooltip`(可访问性需要,替换成原生 `title` 是样式变更)。
- ✅ [fulltext.ts](../src/main/fulltext.ts) 首建按 100 条批写、PDF 全局 2 路、超时停止页循环且异常 destroy 有界等待不泄漏许可;[useListCommands.ts](../src/renderer/hooks/useListCommands.ts) 批量 IO 单次 refresh;[useFileListOpenEntry.ts](../src/renderer/components/file-list/useFileListOpenEntry.ts) playlist memo + [LightboxFilmstrip.tsx](../src/renderer/components/media-lightbox/LightboxFilmstrip.tsx) 41-cell 可翻页胶片条。实现与恢复语义见 [docs/04](./04-search-index.md) / [docs/10](./10-ui.md)。
- ✅ [fs-write.ts](../src/main/services/fs-write.ts) 的 OS ZIP 进程统一 120 秒 / 1 MiB 输出边界,并用 staging→rename 避免失败半成品;[thumbnail.ts](../src/main/thumbnail.ts) 的目录背景 sharp 编码纳入共享 4 路信号量。通用 readFile/base64 的无上限整读经调用面复核保留为兼容边界,详见 [docs/02](./02-file-io.md)。
- ✅ [build-extensions.js](../scripts/build-extensions.js) 的 drawio copy-filter 只带运行时需要的资源(剔 vendor node_modules、source map、未使用 viewer bundle 与孤儿 workbox,随包源数据 −138 文件 / 3,050,820 bytes);复制后的 index 与 `PreConfig.js` 把 HTML viewer/lightbox/base 固定到本地 viewer-static(base/lightbox 独立赋值为无尾斜杠目录 URL),避免 PreConfig 重置 null、赋值顺序与公网 CDN 回退;扩展协议只对 Draw.io assets 精确根路径映射 index,保留 math/stencils 与 OPEN_FORM 仍引用的 open.html。冒烟与资源保留测试见 [docs/14 §3](./14-packaging.md);上游未随包提供 embed-static/embed.js 的 HTML-embed 缺口单独保留。
- ✅ **递归全文提取与目录加载在飞行边界**:`buildFulltextIndex` 的非 PDF 提取共享 worker 级 `Semaphore(8)`(目录各自 8 路遍历不再叠乘),PDF 不占非 PDF 许可、只走原有 2 路专用闸门(避免 PDF 队列饿死文本),直接 MCP 路径不变;目录 thumbnail/background 以 target path 只合并尚未 settle 的同目录加载(不同目录隔离,失败后立即可重试),成功/失败都清 Map、不持久缓存结果或 `null`(避免陈旧空目录遮蔽新增文件)。见 [docs/04](./04-search-index.md) 与 [docs/06](./06-thumbnails.md)。
- ✅ **可复现基准与停止条件**:[bench-performance.js](../scripts/bench-performance.js) 用隔离临时 fixture 测全文 cold/no-op/1% 增量/search 与目录缩略图 cold/warm/同目录 burst,≥3 轮取中位数并校验命中、陈旧清理、JPEG 与内存快照,测量前断言缩略图全部不存在,报告 `coldVerified` / `tempRootRemoved`。median:全文 cold 1235.507ms / no-op 11.882ms / incremental 21.727ms / search 0.567ms;目录 cold 152.7ms / warm 4.3ms / same-dir burst 11.8ms(内存字段 = phase 后 resident 与共享 worker 累计 peak,不作泄漏结论)。
- ✅ **phase / batch / stats 基准**:[bench-fulltext-phases.js](../scripts/bench-fulltext-phases.js) 以相同内容/树形对照真实读取与 no-read 估计,断言 synthetic 分支每轮真实执行 1000 次(real median 320.522ms / synthetic 285.057ms / 每轮配对差中位数 41.041ms,仅为归因估计);[bench-fulltext-batches.js](../scripts/bench-fulltext-batches.js) 比较真实 `insertFulltext` 的 50/100/200/500/1000 条事务(median 289.187/285.782/263.147/216.770/477.422ms,波动大且无稳定排序,不支持扩大大文本驻留,保留生产参数);[bench-stats.js](../scripts/bench-stats.js) 共享统计与非法样本拒绝,加载主进程模块的脚本显式设 `NODE_ENV=test`。phase/batch 拒绝未知参数与缺值、支持有界 `--rounds`,失败后先 `closeAllDbs`/`rm` 再写出带 `generatedAt`/`completedAt`/`cleanupError`/`tempRootRemoved` 的报告(指定 `--output` 时失败也覆盖旧报告);合成小样本、未清 OS page cache 的测量不是普遍性能承诺。
- ✅ **目录列举比较器 `compareNames` 与「排两遍」**(原 LAN 列表项;LAN 只读服务随后整体移除,比较器本身仍在):[name-collator.ts](../src/shared/name-collator.ts) 的 `compareNames`(模块级 Collator,本篇实测 10k 条 395 ms → 7 ms)是目录列举(`listDirectory` / `listDirectoryLimited`)与渲染层排序共用的比较器;**第二次排序必须保留**——第一遍只按 `readdir` 的 Dirent 类型决定谁进前 `limit`,第二遍再按 `stat` 的权威结果重排(symlink 指向目录时 `readdir` 报 `isDirectory() === false`,两遍的分类依据不同,删掉会改顺序语义),截断语义不变。
- ✅ **MCP `whale_list_directory` 的 `limit` 下推到列举层**:[fs-read.ts](../src/main/services/fs-read.ts) `listDirectoryLimited(dirPath, limit)`(`:100-128`)——`readdir` 后按 Dirent 类型 + `compareNames` 排一遍、**只对前 `limit` 个名字**做 `buildEntry`(`stat`)、再按权威 `isDirectory` 重排,返回 `{ entries, total }`(`total` 是隐藏噪声之外的真实条目数);[mcp-tools.ts](../src/main/mcp/mcp-tools.ts) `:981-984` 改用它,`count` = `total`、`truncated = total > limit`。10 万文件目录从 10 万次 `stat` 降到 `limit` 次。
- ✅ **单层 `listDirectory` 接上条目上限**(原 2026-12-07 待办第 1 条):IPC `fs:listDirectory` 新增可选 `options.limit`([ipc-types.ts](../src/shared/ipc-types.ts)),渲染层 `DirectoryContentContextProvider` 的 depth ≤ 1 路径固定传 `MAX_DIRECTORY_ENTRIES`(= 10000,与递归路径的 `MAX_RECURSIVE_ENTRIES` 同在 [recursive-limits.ts](../src/shared/recursive-limits.ts)、同值),超限时 `flatTruncated` 为 true,[FileListBanners.tsx](../src/renderer/components/file-list/FileListBanners.tsx) 在递归截断提示下方再出一条 `flatEntriesTruncated` 警告(五语言);非有限 `limit`(NaN / ±Infinity)抛错,负数 / 小数 / 0 钳到 1;preload 在无 options 时省略第二个参数,无上限调用的 wire 形态不变。
- ✅ **右键菜单关闭时不再挂载**:[EntryContextMenu.tsx](../src/renderer/components/EntryContextMenu.tsx) 与 [entry-menu/TagChipContextMenu.tsx](../src/renderer/components/entry-menu/TagChipContextMenu.tsx) 两个组件都在**所有 hook 之后**加 `if (ctx === null) return null`(默认导出 `EntryContextMenu` 在 `cancelCmdClose` 的 cleanup effect 之后;`TagChipContextMenu` 在 `bulk` 计算之后)。`FileList` 侧仍无条件挂载,但关闭态从此不再跑 2×`useSelector` / `applicableCommands` / flyout effect;`EntryContextMenu.test.tsx` 的「closed state」断言仍成立。**必须放在所有 hook 之后**(docs/09 §26),且该 Menu 走 `noTransitionMenuSlotProps`,早退不丢退出动画。
- ✅ **`assertWithinAllowedRoot` 的目录级 realpath 缓存**(原 2026-12-07 待办第 4 条):[allowed-roots.ts](../src/main/allowed-roots.ts) `realpathOfDir` 把 `realpathSync(dir)` 的结果按目录记在 LRU 里(上限 1024),键是 `path.resolve(dir)`,**命中条件是每次重新 `statSync(dir)` 得到的 `(dev, ino)` 与记录一致**——`stat` 跟随链接,目录本身或**任一祖先**被换成指向别处的链接后,stat 报告的是新目标的身份,必然 miss、重新 realpath;指向同一物理目录(同 inode)的链接殊途同归,命中无害。没有 TTL,不是时间缓存。`resolveGuardPath` 现在先 `lstat`:链接仍走完整 `realpathSync`,普通目录走 `realpathOfDir`,普通文件 = 父目录缓存 realpath + 自身文件名;不存在路径仍按原逻辑递归到最近的存在父目录。位置 / 只读位置 / 受保护目录任一变化都清空缓存。**取舍**:`ino` 为 0 的文件系统(FAT、部分网络盘)永不缓存;文件级的 8.3 短名不再由守卫展开(目录级仍展开;文件不会是 root,前缀比较不受影响)。缩略图与索引通道对同一目录下成千上万个文件从每格一次完整 realpath 降到每目录一次 + 每格一次 `lstat` + 一次 `stat`。
- ✅ **i18n 语言包按需加载**(原 2026-12-07 待办第 2 条):[i18n.ts](../src/renderer/i18n.ts) 只静态内联 `en`,`zh` / `zh-TW` / `ja` / `ko` 改为带 `webpackChunkName` 的动态 `import()`,首次切到某语言时 `ensureLanguageBundle(language)` 拉取该语言 chunk 并 `addResourceBundle`(**不加 magic comment 四个包会被 webpack 合成一个 63 KB 的 chunk**);[configureStore.ts](../src/renderer/store/configureStore.ts) 的启动切语言改经 `ensureLanguageBundle`,进行中的切换记在 `pendingSwitches`,新导出的 `whenLanguageSettled()` 作为 `PersistGate` 的 `onBeforeLift`——非 `en` 用户的组件树**等语言包就位后才挂载**,不会先渲染英文再切换;[Root.tsx](../src/renderer/containers/Root.tsx) 的语言 effect 同样先 `ensureLanguageBundle`,任何路径都不会把 i18next 切到未注册的语言。chunk 加载失败时 `console.error` 并留在 `en`(本会话不重试)。实测 `main.*.js` 556.0 KB → 385.2 KB(−171 KB);四个语言 chunk 各 38–51 KB,只下载当前用户的那一个。
- ✅ **高级搜索的标签过滤走标签索引**(原 2026-12-07 待办最后一条,2026-12-20):[index-db.ts](../src/main/index-db.ts) 新增按需建的 `file_tags`(`(tag, path)` 每个 token 一行,`WITHOUT ROWID` 主键即索引;不加 path 二级索引——删除改走主键、按旧 tags 重新切分,首建少一次 B-tree 写入),三个触发器随 `files` 同步;`tagDrive` 用 `LIMIT N+1` 的 `count` 探测每个标签的候选数,≤ 4000(`TAG_DRIVE_LIMIT`)时改为「`file_tags` 取候选 → 按主键回 `files`」,`all` 取最稀有的标签、`any` 要求全部可查且集合之和 ≤ 上限,否则保持原查询。驱动查询保留原 WHERE(候选只需是超集),两种计划逐行相同;`ORDER BY` 补 `rowid` 决胜,否则 300 条截断会落在同名并列组的不同行上。文档里的第一条建议(`tags` 落库时前后补空格,查询不再拼接)实测只有 −14%(32.7 → 28.1 ms),没有采用。实测(20 万行,真实 `advancedQuery`):100 候选 53 ms → 0.11 ms(474×),2000:6.1 → 1.0 ms,4000:3.2 → 1.9 ms;超过上限的标签只多 ≤ 0.2 ms 探测。代价:升级后第一次按标签搜索回填一次(20 万行 150–180 ms,在索引 worker 内),带标签行的首次全量入库 +22%(合成 20 万行、43% 行带标签);表建不出来时回退扫描。`index-db.test.ts` 用两个内容相同的根(一个建索引、一个被同名残留表挡住)对 26 种查询组合做逐行逐序对照,并盖住候选超限与布局版本重建。见 [docs/04 §5 / §9](./04-search-index.md)。

---

### 2026-12-07 审阅待办（已全部实施）

> 当天列出的 7 条已全部实施:前 6 条(目录列举比较器、MCP `limit` 下推、右键菜单早退、单层 `listDirectory` 上限、目录级 realpath 缓存、i18n 语言包按需加载)见上方「2026-12 代码审阅收口」的 ✅ 条目;最后一条「高级搜索的过滤条件仍逐行求值」于 2026-12-20 实施并同样移入该节。本节留作索引,不再有待办。
