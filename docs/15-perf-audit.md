← 返回 [plan.md](../plan.md)

# 15 · 性能审计与待办清单

> 2026-07-12 全量性能审计的追踪清单(plan.md §D「文档维护约定」第 4 条的**例外**)。每项完成后压成 1–2 行 ✅(保留「做了什么 + 关键坑」,细节在 git/code);评估不做的移到文末「已接受的取舍」。

**审计方法**:`src/main` + `src/renderer` 代码扫描 + docs(01/04/06/08/09)遗留提取。代码内无 TODO/FIXME 标记——发现均来自代码本身。

> **归档**:0.4.9 瘦身移除的 office / CAD / 电子书 / 压缩包 / pdf-viewer / md-editor / AI 助手模块,其专属性能项(soffice·ebook·dwg2dxf 异步探测、office→PDF 字节桥、office-viewer 冷转码占位与滚动同步、LibreOffice UNO 常驻进程、pdf-viewer 字节桥、AI 流式去重)已随代码一并删除,不再追踪,通用教训保留在文末「可复用范式」。

> **2026-11-23 GUI 审核 P2 视图性能修复**:稳定 `columnLabels`/`commandsDeps`/`cellData` 引用以恢复 memo,目录树缓存原始列表、把隐藏过滤下沉到行构建,MediaLightbox 键盘监听不再随缩放重绑,Mapique 删除多余 forceRender,Calendar 的 DayCell/常量数组 memo 化,KnowledgeGraph 的 prefs 写入只在切位置/卸载各一次,四视图的新增/删除/拖拽统一走 `lookupEntry`/`lookupEntryIndex` 的 O(1) 查找;GridCell/PropertiesTray 与 Row 统一 `listDateFormat`。实现细节见对应组件注释。

---

## 🔴 Tier 0 — 最大收益

### P0-1. files 索引增量 ✅
[index-db.ts](../src/main/index-db.ts) `ingestFiles` 增量:`filesPrior(rootPath)` + 签名 `mtime|size|tags` 命中即跳过 upsert(不碰 `files_au` FTS 触发器),删除 = `prior` 里不在 `seen` 的逐条删。**tags 必须进签名**——sidecar 改标签不改 mtime,漏了标签编辑就不重索引。

### P0-2. 索引进 utilityProcess 沙箱 ✅
[index-worker.ts](../src/main/index-worker.ts) + [index-worker-host.ts](../src/main/index-worker-host.ts)(惰性 spawn / 崩溃重 spawn / before-quit kill)+ [index-protocol.ts](../src/main/index-protocol.ts)(op 判别联合);`ipc.ts` handler 转 `request()` 转发,`assertWithinAllowedRoot` 留主进程。**打包三坑**:`utilityProcess.fork` 是 asar 原生(别做 asar→unpacked 重写);worker 用 `process.parentPort`(不是 `import { parentPort }`);entry 锚 `__dirname`(dev 的 `getAppPath` 是项目根)。详见 [docs/04 §9](./04-search-index.md) / [docs/09 §23](./09-known-issues.md)。

### P0-3. Mapique marker 不重建 ✅
[MapiqueView.tsx](../src/renderer/components/MapiqueView.tsx) 抽 `React.memo <GeoMarker>`,传原始 `state` 字面量(非整 `selected` Set)。**真 spoiler**:`selectRow` 闭包捕获 `visibleTrayEntries`,`distance` 排序下每次 `moveend` 都换身份 → 废掉所有 marker memo;改 ref(`visibleTrayEntriesRef` + `trayIndexByPathRef`,顺带 O(n) `findIndex`→O(1))。

### P0-4. Kanban/Matrix/Gantt 卡片 memo + 虚拟化 ✅
① `EntryCard = memo(EntryCardBase)`,3 个 prop 全 ref-stable;`renderContextMenu` 各视图 `useCallback`(选择仍生效:`isSelected` 挂 `selectedTick`)。② 新增 [EntryCardStack.tsx](../src/renderer/components/EntryCardStack.tsx):react-window v2 `List` + `useDynamicRowHeight`,接 Kanban 列体 + Matrix 象限体。**坑**:row 不能 `memo`(v2 要函数);row 包 flex-column 让卡片 `mb:1` 算进测量高;横向 tray 不虚拟化。DnD 不受影响(drop target 是包裹 Box)。

---

## 🟠 Tier 1 — 高收益小改

### P1-1. 异步二进制探测 ✅
外部转换二进制探测改异步 `execFile` + `_inflight` 去重、返 `Promise<string|null>` 的历史改造已随 office/CAD/电子书转换栈删除;同一模式现在只剩 HEIC wasm 读取(`requestHeicWasm` → `forwardRpc`)与主进程内联能力,`execFile` 的 callback 化原则仍适用于任何新增外部二进制。

### P1-2. persist 删 console.log ✅
[persist-storage.ts](../src/main/persist-storage.ts) 删 3 条 debug `console.log` + 多余 eslint-disable,保留 catch 分支的 `console.error`(真 IO 失败诊断)。见 [docs/02 §8](./02-file-io.md)。

### P1-3. viewDepth>1 递归聚合缓存 ✅
[recursive-cache.ts](../src/main/recursive-cache.ts):按 `<dir>/.whale/index-recursive/d<depth>.json` 缓存 scan 结果;**双守卫失效**(`dirPath` 挡文件夹移动 + `folderMtime` 挡子项增删),`invalidateRecursiveScan` 清祖先 ≤5 层,挂 6 个 fs-op 钩(含原先无钩的 mkdir)。sidecar 读更便宜,故未纳入。

### P1-4. GanttRow memo 解锁 ✅
GanttView→GanttTimeline 的 6 个内联闭包稳定为纯转发 / `useCallback`。**真 spoiler**:GanttTimeline 的 per-row `onCommit` adapter 每行新函数 → 把 entry-binding 下沉进 GanttRow(同 `onClick` 模式),Timeline 直传。

### P1-5. 文件夹缩略图并发上限 ✅
[concurrency.ts](../src/main/concurrency.ts) 加 `thumbnailSemaphore = Semaphore(4)`,`doGenerateThumbnail` 只把 encode+write 包进 `run`(便宜的 kind/stat/reuse 短路留 permit 外)。所有调用方自动覆盖。

---

## 🟡 Tier 2 — 中等收益

### P2-1. 缩略图内存缓存 ✅
[thumbnail.ts](../src/main/thumbnail.ts) `loadThumbnail` 加进程内 LRU(`Map<path,{mtimeMs,dataUrl}>`,cap 500);失效信号 = thumb 文件 `mtimeMs`(重生成必换 mtime → 自动 miss),`fsp.stat` 兼存在检查。**未做**:`loadFolderThumbnail` 同形但频率低;`whale-file://` 直传是更彻底退路。

### P2-2. count(*) 轮询 → O(1) ✅
[index-db.ts](../src/main/index-db.ts) 加 `meta(key,value)` 表,`files_count` 每次 ingest 末尾写 `seen.size`(自愈);老库回退一次 `count(*)`;`hasFulltext` 改 `SELECT 1 ... LIMIT 1`。

### P2-3. prepared statement 缓存 ✅
`prepareCached(db, sql)` + `WeakMap<DB, Map<sql, Statement>>`(按 DB 实例 key,关连接自动回收),只缓存热路径(文件查询 / 高级查询 / distinctTags / 全文查询)。

### P2-4. selector 稳定化 ✅
[Sidebar.tsx](../src/renderer/components/Sidebar.tsx) 整 slice → 窄字段。新建 [constants.ts](../src/renderer/constants.ts) 的 `EMPTY_OBJ`/`EMPTY_ARR`(`never` 通配),harden TagGroups/TagLibrary/TaskReminder/AdvancedSearchDialog 的 `?? {}`/`?? []` —— reducer 其实早已初始化这些字段,属 defense-in-depth。

### P2-5. EntryTagChips/ThumbIcon memo ✅
各包 `memo(Base)`;调用点把内联 `containerSx` hoist 成模块常量、tagless `?? []` → `EMPTY_ARR`(否则 memo 永不命中)。ThumbIcon 的 props 全 primitive/稳定 Map,调用点直接生效。

### P2-6. KanbanView bucketEntries memo ✅
`stageValues`/`buckets`/`columnKeys` 全 `useMemo`;`stageValues` 来自 `stages.map`,必须先 memo 否则 buckets 永不命中。

### P2-7. 重型原生依赖惰性加载 ✅
[lazy-native.ts](../src/main/lazy-native.ts):`getSharp`/`getCanvas`/`getExifr`/`getChardet`/`getIconv`(`createRequire(__filename)` + 缓存),thumbnail/exif/ipc/font-thumb 去静态 import,webpack externals 加 exifr/jschardet/iconv-lite。**sharp 类型坑**:`typeof import('sharp')['default']`(namespace 不可调用)。冒烟:4 个模块不再进 bundle 依赖图。

> `drawio-thumb.ts` / `excalidraw-thumb.ts` 原列本项,后核实为**未接入主流程**的死代码(缩略图走品牌图标,没有 drawio/excalidraw kind 分支),已于 2026-07 删除,详见 [docs/06 §3](./06-thumbnails.md)。

### P2-8. 文件协议真实背压 ✅
[protocol-range.ts](../src/main/protocol-range.ts) 用 Web Stream `pull()` 驱动暂停/恢复 Node stream;每 chunk 入队即 pause,cancel/error/destroy 均清理。保留 Range/headers,慢消费者下仅 Node highWaterMark + 单 chunk 的有界预读。

### P2-9. 扩展嵌图 base64 移到 Main ✅
`fs:readFileBase64` 过 allowedRoots 后用 `Buffer.toString('base64')`;ExtensionHost 删除逐字节十六进制拼装/btoa,保留 MIME 与失败回退。

### P2-10. 拖动设置不再逐 mousemove 持久化 ✅
FileListHeader 列宽、PropertiesTray 宽度改本地预览 + pointer capture,pointerup 只提交一次最终值;cancel/lost capture/unmount 清理,不改 redux-persist flush/原子写。

### P2-11. FolderViz 消除重复递归扫描 ✅
FolderVizView 复用 DirectoryContentProvider 的 `entries/loading/error/refresh`,以 `useMemo` 建树;filterMode 只改纯前端投影,不再重复 `listDirectoryRecursive`。

### P2-12. 日期标签按需订阅分钟 ticker ✅
TagMetaProvider 仅在存在日期族标签时订阅共享 now store;普通/评分/period 标签不再每分钟重算 allTags/自动配色/context,日期进入/退出会正确订阅/退订。

### P2-13. Gantt 泳道查找预索引 ✅
GanttTimeline 预计算 `scheduledByPath`(保留每 path 首项,等同 Array.find),displayRows 与 hiddenLaneCount 两处查找由 O(N·T) 降为 O(N+T);chooseLane 与折叠语义不变。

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
- **memo 先修 spoiler**:先查闭包/内联对象身份,再谈 `memo` —— P0-3 / P1-4 都是 spoiler 先死、memo 才生效。

---

## 剩余

无 Tier 0–3 未完成项(2026-07-12 ~ 07-18 全部闭环)。2026-12-07 审阅新增的未实施项见文末「2026-12-07 审阅待办(未实施)」。P3-1 最后一项 `extractPdfText` 整读内存已于 2026-11 关闭:超过 `MAX_PDF_BYTES = 128 MiB` 的 PDF 在读取前跳过并保留旧索引行。

### 2026-12 代码审阅收口(资源开销与渲染边界)✅
- ✅ **目录排序**:带 options 的 `localeCompare` 每次比较新建 `Collator`(10k 条 ≈ 395ms),主进程 `fs:listDirectory` 与渲染层 `compareEntries` 改用 [name-collator.ts](../src/shared/name-collator.ts) 的模块级 Collator(≈ 7ms,排序结果逐项相同)。
- ✅ **深度视图的 sidecar 批量守卫**:`sidecar:readForPathsDetailed` 原先对最多 1 万个路径逐个 `realpath`;改为逐个词法校验 + 按父目录去重各做一次 realpath 校验([ipc/meta.ts](../src/main/ipc/meta.ts)),该批读只从路径派生 `<dir>/.whale/`,目录才是真边界。
- ✅ **旧版 sidecar 回退不再跑第二遍**:`readSidecardsForPathsDetailed` 删除逐文件 Pass 2 —— Pass 1 的 `readSidecarsCore` 在无 `wsd.json` 时本就走迁移路径把旧版逐文件 sidecar 折进结果,第二遍只是对「确实没有标签」的文件再各做 3 次失败 IO + 一次目录锁。
- ✅ **SQLite `synchronous = NORMAL`**:`index.db` 是可重建缓存,WAL 下断电只丢最后几次提交、下次扫描重灌;`FULL` 让每批 ingest 与每条 EXIF 写都 fsync。
- ✅ **watcher 小批量变更走定向重建**:见 [docs/04 §10](./04-search-index.md);≤ 1000 条且上次未失败时发 `index:refreshPaths` 只重扫被触碰的路径,溢出 / 超限 / 上次失败退回 `index:build` 全量。
- ✅ **键盘光标不再重渲全部行/格**:`focusIndex` 改为稳定身份的 store([focus-store.ts](../src/renderer/components/focus-store.ts)),行 / 格各自用 `useSyncExternalStore` 订阅;移动光标只渲染失焦与得焦的两个 cell。列表行与网格卡片的 ref 回调、静态 `sx` 片段提为模块常量。
- ✅ **缩略图三次 IPC 合一 + 共享 IntersectionObserver**:见 [docs/06 §4](./06-thumbnails.md)。
- ✅ **`FileList` 的时钟订阅按需开关**:只在 `date:` / `smart:*` 过滤激活时才订阅分钟 ticker(`useNowWhen`),其余过滤根本不订阅;`handleAddTag` 改读 `getNowSnapshot()`,不再把 `now` 经 cellData 传给每一行。
- ✅ **ExtensionContext 拆成 actions / tabs 两个 context**:`DirectoryTree`、`FileList`、`FileListEntryContextMenu` 等只要动作的消费者不再随 tab 切换 / loading / error 重渲;`FileList` 自身包 `memo`(无 props),挡住 `MainLayout` 在 tab 切换时的重渲。
- ✅ **灯箱图片经 `whale-file://` 取字节**:保留 Blob + object URL 的 LRU,但字节改由协议 `fetch` 流式返回([whale-file.ts](../src/renderer/services/whale-file.ts)),不再把整张图经 IPC 结构化克隆;协议 `Content-Type` 不可用时回退到按扩展名推断的 MIME。图片仍按原分辨率解码(8× 缩放范围有意不降采样);相邻预加载按文件去重(同一张在途的读不重复发起,翻过去直接复用),关闭灯箱或切换目录时作废还没落地的加载并释放它已到的 Blob URL,`<img>` 用 `decoding="async"` 不让解码占住交互帧;HTTP 错误直接显示在灯箱里(`Could not read file (HTTP 404): name`),不再卡在加载态。
- ✅ **启动语言在挂载前同步**:`redux-persist` 门控放行前就把 i18n 切到持久化的语言([configureStore.ts](../src/renderer/store/configureStore.ts)),首帧不再先渲染英文再切换。
- ✅ **删除死代码 `FileSelectionContextProvider`**:唯一使用者是 `FileList` 写回去的 effect;选择集仍以 `useFileListSelection` 为准。`FolderViz.buildTree` 的子节点查找由线性 `find` 改为每节点 `Map`;`GalleryView` 的 `selected ?? new Set()` 改为模块级空集。
- **评估保留**:列表 / 画廊各自自带的 `ResizeObserver`(与 react-window 的 `onResize` 并存,两个写入者宽度一致;注释写明是为属性托盘开合时列数即时更新而加,无 GUI 无法验证删除后 `onResize` 覆盖同一时机);网格卡片上的 MUI `Tooltip`(可访问性需要,替换成原生 `title` 是样式变更)。
- ✅ [fulltext.ts](../src/main/fulltext.ts) 首建按 100 条批写、PDF 全局 2 路、超时停止页循环且异常 destroy 有界等待不泄漏许可；[useListCommands.ts](../src/renderer/hooks/useListCommands.ts) 批量 IO 单次 refresh；[MediaLightbox.tsx](../src/renderer/components/MediaLightbox.tsx) playlist memo + 41-cell 可翻页胶片条。实现与恢复语义见 [docs/04](./04-search-index.md) / [docs/10](./10-ui.md)。
- ✅ [fs-write.ts](../src/main/services/fs-write.ts) 的 OS ZIP 进程统一 120 秒 / 1 MiB 输出边界，并用 staging→rename 避免失败半成品；[thumbnail.ts](../src/main/thumbnail.ts) 的目录背景 sharp 编码纳入共享 4 路信号量。通用 readFile/base64 的无上限整读经调用面复核保留为兼容边界，详见 [docs/02](./02-file-io.md)。
- ✅ [build-extensions.js](../scripts/build-extensions.js) 的 drawio copy-filter 只剔除 vendor node_modules、source map、未使用 viewer bundle 与孤儿 workbox；复制后的 index 与 `PreConfig.js` 将 HTML viewer/lightbox/base 固定到本地 viewer-static，base/lightbox 独立赋值为无尾斜杠目录 URL，避免 PreConfig 重置 null、赋值顺序与公网 CDN 回退；扩展协议只对 Draw.io assets 精确根路径映射 index，保留 math/stencils 与 OPEN_FORM 仍引用的 open.html。随包源数据减少 138 文件 / 3,050,820 bytes，真实包 init/render/edit、viewer 与 Lightbox 文档可服务性冒烟和资源保留测试通过（[docs/14 §3](./14-packaging.md)）。上游未随包提供 embed-static/embed.js 的 HTML-embed 缺口单独保留，未混入本项完成声明。
- ✅ 递归全文提取与目录加载在飞行边界：`buildFulltextIndex` 的非 PDF 实际提取共享 worker 级 `Semaphore(8)`，目录各自 8 路遍历不再叠乘压力；PDF 不占非 PDF 许可，只走原有 PDF 2 路专用闸门，避免 PDF 队列饿死文本，直接 MCP 路径不变。4 个嵌套目录 × 4 个真实文本的阻塞回归验证 `maxActive=8`、16 项全部写入并可搜索，另有 8 个 PDF 阻塞时兄弟目录文本仍能提取的回归。目录 thumbnail/background 以各自 target path 只合并尚未 settle 的同目录加载，同目录 8/6 路并发分别只做一次底层加载，不同目录隔离，失败传播后立即可重试；成功/失败都清 Map，不持久缓存结果或 `null`，避免陈旧空目录遮蔽新增文件。见 [docs/04](./04-search-index.md) 与 [docs/06](./06-thumbnails.md)。
- ✅ **可复现基准与停止条件**：[bench-performance.js](../scripts/bench-performance.js) 用隔离临时 fixture 测全文 cold/no-op/1% 增量/search 与目录缩略图 cold/warm/同目录 burst，至少 3 轮取中位数并校验命中、陈旧清理、JPEG 与内存快照；Add Location 后先排空真实 per-root 索引队列，测量前断言全部目录/文件缩略图不存在，报告 `coldVerified` 与 `tempRootRemoved`。最终自检版全文 median 为 cold 1235.507ms / no-op 11.882ms / incremental 21.727ms / search 0.567ms；目录为 cold 152.7ms / warm 4.3ms / same-dir burst 11.8ms。内存字段明确为 phase 后 resident 与共享 worker 累计 peak，不作泄漏结论；同目录只声称结果一致，单次生成由单元测试证明。核心 fulltext/thumbnail/cold validator 及两个全文 benchmark 的 CLI/失败报告也有隔离测试，统计、核心断言与报告契约共 11/11 通过。
- ✅ [bench-fulltext-phases.js](../scripts/bench-fulltext-phases.js) 用相同内容/树形对照真实读取与 no-read 估计，并断言 synthetic 分支每轮真实执行 1000 次；最新 real median 320.522ms、synthetic 285.057ms，每轮配对差的中位数 41.041ms（与“两个 median 相减”的 35.465ms 分开报告），仅为归因估计。[bench-fulltext-batches.js](../scripts/bench-fulltext-batches.js) 比较真实 `insertFulltext` 的 50/100/200/500/1000 条事务，并用 10 组各 100 行查询证明全部 1000 行写入；最新 median 分别 289.187/285.782/263.147/216.770/477.422ms，波动大且无稳定排序，不支持扩大大文本驻留，保留生产参数。[bench-stats.js](../scripts/bench-stats.js) 共享统计与非法样本拒绝，加载主进程模块的脚本显式设置 `NODE_ENV=test`；phase/batch 都拒绝未知参数与缺值、支持有界 `--rounds`，成功/失败报告带 generatedAt/completedAt，指定 --output 时失败会覆盖旧报告。合成小样本、现有 unpacked、未清 OS page cache 的测量不是普遍性能承诺，跨 harness 的绝对耗时也不直接比较。phase/batch 在测量/校验失败后先完成 closeAllDbs/rm，再统一写出保留原错误、cleanupError、tempRootRemoved 与 completedAt 的报告；真实 CLI 双失败路径已由受控 hook 覆盖。
- ✅ **LAN 列表比较器，以及「排两遍」其实不是冗余**（2026-12-07 实施）：[server.ts](../src/main/lan/server.ts) `:354-358` 的裸 `a.name.localeCompare(b.name)` 换成 [name-collator.ts](../src/shared/name-collator.ts) 的 `compareNames`（模块级 Collator，本篇实测 10k 条 395 ms → 7 ms）。**第二次排序保留**：`:352-358` 那遍只按 `readdir` 的 Dirent 类型决定谁进前 `limit`，`:404-407` 再按 `stat` 的权威结果重排——symlink 指向目录时 `readdir` 报 `isDirectory() === false`，两遍的分类依据不同，删掉会改顺序语义。截断语义不变（`truncated = visible.length > limit`）。
- ✅ **MCP `whale_list_directory` 的 `limit` 下推到列举层**（2026-12-07 实施）：新增 [fs-read.ts](../src/main/services/fs-read.ts) `listDirectoryLimited(dirPath, limit)`（`:100-128`）——`readdir` 后按 Dirent 类型 + `compareNames` 排一遍、**只对前 `limit` 个名字**做 `buildEntry`（`stat`）、再按权威 `isDirectory` 重排，返回 `{ entries, total }`（`total` 是隐藏噪声之外的真实条目数）。[mcp-tools.ts](../src/main/mcp/mcp-tools.ts) `:953-956` 改用它，`count` = `total`、`truncated = total > limit`。10 万文件目录从 10 万次 `stat` 降到 `limit` 次。下一条「单层 `listDirectory` 无上限」仍待办：IPC 侧 [ipc/fs-read.ts](../src/main/ipc/fs-read.ts) 仍走全量 `listDirectory`，本轮只改 MCP 这一个调用方。
- ✅ **右键菜单关闭时不再挂载**（2026-12-07 实施）：[EntryContextMenu.tsx](../src/renderer/components/EntryContextMenu.tsx) 两个组件都在**所有 hook 之后**加 `if (ctx === null) return null`（默认导出 `EntryContextMenu` 在 `cancelCmdClose` 的 cleanup effect 之后；`TagChipContextMenu` 在 `bulk` 计算之后）。`FileList` 侧仍无条件挂载，但关闭态从此不再跑 2×`useSelector` / `applicableCommands` / flyout effect；`EntryContextMenu.test.tsx` 的「closed state」断言仍成立。**必须放在所有 hook 之后**（docs/09 §26），且该 Menu 走 `noTransitionMenuSlotProps`，早退不丢退出动画。

---

### 2026-12-07 审阅待办（4 条未实施）

> 本轮审阅基线：`npm run lint` 0 warning、`npm run type-check` 干净、`npm test` 2777 个测试 2774 通过 / 0 失败 / 3 跳过（103 s）。**2026-12-07 已实施 3 条**（LAN 比较器、MCP limit 下推、右键菜单早退，见上方「2026-12 代码审阅收口」的 ✅ 条目）；下面每条**尚未实施**，做完一项就按本篇惯例压成 1–2 行 ✅ 并从本节移走。
>
> **复核状态**：标〔已复核〕的条目已由主控逐行读源码确认；标〔待复核〕的来自子智能体给的文件:行号证据，动手前先抽查。

- ⬜ **单层 `listDirectory` 没有条目上限**〔已复核〕：[fs-read.ts](../src/main/services/fs-read.ts) `:66-84`——`:67` 全量 `readdir` + HIDDEN 过滤 → `:70-72` `mapWithConcurrency(names, 16, buildEntry)`（每条一次 `fsp.stat`）→ `:76-81` 排序 → `:83` 全量返回；整批经 [ipc/fs-read.ts](../src/main/ipc/fs-read.ts) `:26-29` 过 IPC。递归扫描有 `MAX_RECURSIVE_ENTRIES = 10000`（`:96`，`:86-95` 注释说明镜像 [recursive-entries.ts](../src/renderer/domain/recursive-entries.ts) `:30`——**该注释原本把来源路径写成 `src/shared/recursive-entries.ts`，本轮已订正为实际路径**），单层没有。机制：十万文件目录 = 十万次 `stat` + 一个巨型结构化克隆 payload；`:68-69` 的注释只考虑了「10k 并发 stat」这一面，没考虑 payload。建议加 `limit` + `truncated`（或 cursor），与递归路径共用同一个上限常量，超限时渲染层复用现有 `<ErrorBanner>` / `recursiveEntriesTruncated` 提示。

- ⬜ **高级搜索没有二级索引支撑**〔已复核〕：[index-db.ts](../src/main/index-db.ts) `:661` 是 `SELECT * FROM files ${where} ORDER BY is_dir DESC, name LIMIT ?`，而 `files` 表只有 `path TEXT PRIMARY KEY`（`:82-90`），**一个二级索引都没有**；标签过滤 `:651` / `:656` 用 `(' ' || tags || ' ') LIKE ? ESCAPE '\'`，扩展名 `:630-632`、大小 / 时间 `:634-649` 同理。机制：每次高级查询都是全表扫 + 全量排序，`(' ' || tags || ' ')` 的拼接让 `tags` 列上的任何索引都失效；本篇 P2-2 只把 `count(*)` 轮询改成 O(1)，没覆盖这条查询。建议加 `(is_dir, name)` 复合索引；`tags` 落库时规范化成前后各一个空格（查询侧就不用再拼），或给标签建 FTS / 关系表。附带事实：`pathPrefix` 过滤目前 IPC 从不传（[ipc/search-index.ts](../src/main/ipc/search-index.ts) `:65-74` → [index-worker.ts](../src/main/index-worker.ts) `:252-260` 恒 `undefined`），可作为后续下推手段。

- ⬜ **i18n 五个语言包全进首屏 chunk**〔已复核〕：[i18n.ts](../src/renderer/i18n.ts) `:4-8` 五个静态 import（`en` / `zh` / `zh-TW` / `ja` / `ko`）、`:21-27` `resources` 全量内联；[webpack.config.renderer.prod.ts](../.erb/configs/webpack.config.renderer.prod.ts) `:63-68` 只有 `splitChunks: { chunks: 'all' }`。机制：实测 `release/app/dist/renderer/main.*.js` = 456.4 KB，其中五语言 JSON 合计 168.6 KB（36.9%），**137.3 KB 是当前用户根本不用的 4 种语言**。建议按 `lng` 动态 `import()` 语言包再 `addResourceBundle`。**必须保住** [configureStore.ts](../src/renderer/store/configureStore.ts) `:87-103` 在 `PersistGate` 放行前**同步**切语言的时序（`:93-94` 注释、`:102`）——本篇「2026-12 收口」已把「启动语言在挂载前同步」列为完成项，异步化不能让它回退成首帧英文再切换。

- ⬜ **`assertWithinAllowedRoot` 的同步 `realpathSync` 上了缩略图热路径**〔待复核〕：[allowed-roots.ts](../src/main/allowed-roots.ts) `:34-46`（`:36` `realpathSync`）、`:125-142`（`:129`）；高频调用点 [ipc/thumbnails.ts](../src/main/ipc/thumbnails.ts) `:30-33`（每格缩略图一次）、[ipc/search-index.ts](../src/main/ipc/search-index.ts) `:65-74`。机制：每个可见单元格都要同步解析一次真实路径，主线程上按格数线性叠加；docs/19 P1-45 只拦了「位置外路径不 realpath」，没解决同一路径被反复解析。建议加按（路径, 父目录 mtime）失效的 LRU，或改异步 `fsp.realpath`；**必须保住** [allowed-roots.test.ts](../src/main/allowed-roots.test.ts) `:237-293` 的「位置外路径绝不 realpath」语义与 [docs/09 §10](./09-known-issues.md) 的 symlink 逃逸保证。
