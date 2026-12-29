← 返回 [plan.md](../plan.md)

# 04. 搜索与索引

> SQLite FTS5 即时搜索、目录索引、全文索引、高级查询、保存的搜索。

## 1. 索引层

每个 root 下生成 `<root>/.whale/index.db`(SQLite)。[src/main/index-db.ts](../src/main/index-db.ts):

- `files` 表:path / name / is_dir / size / mtime / ext / tags(标签文本存在 `tags` 列,没有单独的 sidecar 列;`files_fts` 是 `content='files'` 的外部内容 FTS5 表)
- `files_fts`:FTS5 virtual table + trigram tokenizer(filename + tags 模糊匹配)。trigram 把一段连续字符(空格也算)当成一个整体短语,所以**多词查询按空白拆词、每词一个短语、词间 AND**(`ftsWords`):`年度 报告` 命中 `2026 年度总结报告.docx`,也可以跨列命中(文件名含"年度"、标签含"报告");任一词不足 3 个字符时 trigram 拆不动,退回整句短语匹配。`fulltext_fts`(unicode61 分词)不拆,仍按整句 MATCH
- `fulltext_fts`:FTS5 virtual table(全文 snippet)
- `exif_processed`:已抽 GPS 的文件缓存(防止 N 次扫描重抽)
- 触发器同步 `files` ↔ `files_fts`
- `file_tags`:高级搜索的标签索引,`(tag, path)` 每个 `files.tags` 的空格分隔 token 一行(`WITHOUT ROWID`,`tag` 列 `COLLATE NOCASE`),三个触发器随 `files` 的插入 / 改标签或路径 / 删除同步。**不在固定 schema 里、按需建**:第一次带标签的高级查询才建表、装触发器并从 `files` 一次性回填(20 万行 150–180 ms);建不出来(只读库、形状对不上的同名残留对象)就 `console.warn` 并继续用全表扫描,搜索照常可用。见 §5。

**增量重建**:`buildFulltextIndex` 只 select `path + mtime + size`(**不把全文 content load 进内存**);mtime 与 size 都未变的行原样留在表里(不重抽、不重插),改动 / 新增才抽 → `insertFulltext`,消失的 path → `deleteFulltextPaths`。size 签名另存在 `fulltext_sig` 表(FTS5 虚表不能 `ALTER`),与 `fulltext_fts` 同事务写入、随行删除;只有 mtime 一个维度时,"同秒内截短再写回 / 替换成同 mtime 的另一份"会被当成未改动而继续留着旧正文。升级前建好的旧行没有签名(`fulltextPrior` 报 `size: null`),仍只按 mtime 判断,不为此强制重抽;调度在 [src/main/fulltext.ts](../src/main/fulltext.ts) 的 `buildFulltextIndex`,这两个批量写函数本身定义在 [src/main/index-db.ts](../src/main/index-db.ts)。**读取失败 ≠ 文件被删**:遍历中打不开的目录 / 条目、以及超过 128 MiB 的 PDF 记入 `skipped`,它们既有的行**保留**(仍然可搜索,等下一次构建成功再刷新),绝不算进 removed —— 瞬时权限错误不会把已索引内容清空。读取失败与"空文件"在 `extractText` 内部用 `unreadable` 标志区分。

**分批提交**时，文件名索引每 1,000 行让出一次事件循环，全文索引每 100 条提交一次。同一位置的构建在索引 worker 中串行执行。只有旧库与本轮先前批次中均不存在的路径才直接插入，每条路径只可跳过一次删除。已存在、重复或来源不明的路径在同一事务中先删后插，签名随正文更新。整次遍历及最后一批成功后才清理消失路径。失败批次回滚，先前成功的批次可供重试复用。`QUERY_LIMIT = 50`，`ADV_LIMIT = 300`。

**MCP 子目录范围**:`queryFiles`、`advancedQuery` 与 `queryFulltext` 可接收独立的可选 `pathPrefix`(不属于 renderer 的 `SearchQuery`)。反斜杠先归一为索引使用的 `/`;SQL 以 `path = prefix OR (path >= prefix/ AND path < prefix0)` 匹配目录自身与后代,边界区分 `project` 和 `project-old`,范围条件位于 `LIMIT` 之前。范围使用 BINARY 比较,大小写敏感。普通 FTS、短关键词 LIKE、高级过滤、全文 MATCH 与 CJK LIKE 分支使用同一语义;高级查询还可利用 `files(path)` 索引。绝对路径、`.` / `..` 段和 NUL 会被拒绝。

## 2. 索引构建 / 重建

```ts
// IPC 入口(src/main/ipc/search-index.ts → index utilityProcess)与对应的 preload API
index:build        → buildLocationIndex(rootPath)    // 全量重建:目录遍历(目录并发 8 / 条目并发 16)
index:refreshPaths → (无渲染层 IPC)                   // 定向重建:只重扫一批路径——dir-watcher 的小批量变更(§10)与 MCP 的 whale_build_index { paths } / 写后刷新(见 docs/21 §5)
fulltext:build → buildFulltextIndex(rootPath)    // 全文增量重建(遍历 + 抽取,每批 100 条)

// 以下是 index-db.ts 的内部函数,不是 IPC(渲染层不可见)
ingestFiles(rootPath)                       // 增量
insertFulltext / deleteFulltextPaths        // 增量 delta 的两半
markFulltextInitialized(rootPath)           // 标记空索引也已完成构建
markExifProcessed(rootPath, record)         // 单条标记已抽 GPS(只有 index worker 内部调用,没有对应 IPC)
markExifProcessedMany(rootPath, records[])  // 批量(一个事务 + fsync)—— Mapique 抽 GPS 用(IPC `exif:mark-processed-many`)
loadExifProcessed(rootPath)                 // 查询(IPC `exif:load-processed`)
```

`TaskReminder` 在功能启用、已配置位置且有待办阶段 tag 时先探测 `indexStatus`:已有索引直接查询,不为每次启动检查重 build;从未建过索引的位置首次检查会构建一次,保证待办提醒不依赖用户预先手动建索引。这些依赖变化后会重跑,功能关闭时不构建。

**渲染层只认领自己的构建结果**:[LocationIndexContextProvider.tsx](../src/renderer/hooks/LocationIndexContextProvider.tsx) 在 `buildLocationIndex` 的 await 前领取单调递增的请求序号,并在位置切换、新构建、卸载时让序号前进;await 后只有「序号仍是自己的 + 组件仍挂载」才写 `status/count`。过期成功与过期失败都被丢弃,快速切换位置不会把上一个根目录的构建结果写进当前 UI。

**后台建好的索引自动生效**:同一个 Provider 只在位置变化时探测一次 `indexStatus`,此外它监听 `index:build` 的进度事件,收到**当前位置**的 `done` 事件、且不是自己发起的构建时,重新探测一次 `indexStatus`(同一位置重探不闪 loading)——MCP 的 `whale_build_index` 或 TaskReminder 这类后台重建完成后立即可用。别的位置的事件、以及 `fulltext:build` 的完成事件不触发重探。

**侧车读失败不擦标签**:遍历时若某个目录的 `wsd.json` 读不出(损坏 / 权限),`buildIndex` 仍会返回该目录的文件,但每条带 `tagsUnreadable: true`——此时 `tags` 只有文件名里解析出的标签。`ingestFiles` 对带该标记的行**保留数据库里已有的 tags**(`ON CONFLICT ... tags=CASE WHEN @keep_tags THEN files.tags ELSE excluded.tags END`),并且不做"签名未变就跳过"的优化(partial 视图永远算不上未变)。这样一次瞬时读失败不会把位置里的标签从搜索/标签过滤里抹掉;下次读取成功时仍以侧车为准(清空标签会真正清空)。

**根目录不可读 ≠ 全部删除**：删除 pass 只在 `complete` 时运行。根目录读取失败与子目录一样进入 `unreadable`（`dir === rootPath || !isVanished(error)`），因此网络盘 / 外接盘未挂载时 `complete=false`，不会删除该位置的全部索引行；盘恢复后仍可重建。

## 3. 即时搜索(UI 行为)

- 顶部 SearchBar:输入关键字(文件名 + 标签)模糊匹配,**Enter 触发**(`SQLite FTS5 trigram`),非逐键;空白分隔的多个词**每个都要出现**,顺序不限,可以分别落在文件名和标签里(§1 `ftsWords`)
- 修改输入、清空、按 Esc、关闭结果弹层、切换搜索模式或位置、更改全文搜索目录、打开高级搜索时，[SearchBar](../src/renderer/components/SearchBar.tsx) 立即使在途请求失效，并清除本次查询的忙碌和错误状态。后台查询可能继续执行，旧请求的成功或失败都不能重新打开弹层。只有当前查询的结果可以触发后续导航。
- 普通搜索与高级搜索都直接进入命中的文件夹。点击文件会进入其父目录，并按完整路径[定位结果](../src/renderer/components/file-list/useSearchResultReveal.ts)。全文搜索可跨位置定位，未配置位置的结果沿用系统打开方式。
- 列表与网格等目录加载完成后滚动、选中并聚焦。重复点击同一文件可以再次定位。刷新和前进、后退不重复选中。筛选隐藏、目录截断、文件不可见或视图不支持定位时，提示原因并提供系统文件管理器定位按钮。
- 文件名 / 标签命中的结果行 = 文件类型图标 + 高亮名称 + 路径;snippet 只出现在全文结果行

## 4. 全文搜索

- `searchFulltext(rootPath, query, pathPrefix = '')`(IPC `fulltext:search`):snippet 形式展示匹配上下文;MCP 可用第三个参数限定子目录
- 单次查询经一次 IPC 返回结果数组(最多 100 条,见下),不是流式响应
- `fulltext_fts` 保持默认 unicode61 分词器。查询里含 CJK 时额外跑一遍 `content LIKE '%…%'` 子串扫描(unicode61 把一整段连续 CJK 当成**一个** token,句子里的词 MATCH 不到),与 MATCH 命中按 path 去重合并(MATCH 命中在前),上限 `FULLTEXT_LIMIT = 100` 条。两字 CJK 查询放行;单字 CJK 与不足 3 字符的 ASCII 查询仍然拒绝。
- LIKE 命中由主进程手写 snippet(`SNIPPET_RADIUS = 60`,命中处包 `<mark>`,两端超出加 `…`),因为 FTS5 的 `snippet()` 只服务 MATCH。
- **片段里的 `<mark>` 按高亮渲染**:[SearchBar.tsx](../src/renderer/components/SearchBar.tsx) 的 `SnippetWithMarks` 只按 `<mark>` / `</mark>` 切分文本并为区间套高亮样式,不走 `dangerouslySetInnerHTML` —— 文件正文中的 HTML 标签仍按纯文本显示。
- **设置页新添加的路径保持「构建中」**:全文路径清单刷新状态时只丢弃已不在列表里的条目,仍存在的条目原样保留;刚加入的路径在构建返回前不会被刷新抹掉状态(见 [advanced.tsx](../src/renderer/components/settings/advanced.tsx) 的 `FulltextSettings`)。

## 5. 高级查询

[src/renderer/components/AdvancedSearchDialog.tsx](../src/renderer/components/AdvancedSearchDialog.tsx) 按 **SearchQuery** 类型([src/shared/search-query.ts](../src/shared/search-query.ts))组合:

- 类型 / 扩展名 / 大小 / 日期 / 标签(含 / 排除)
- AND / ANY 逻辑
- 多个 condition 组合

`SearchQuery` 定义于 [search-query.ts](../src/shared/search-query.ts)：`text, tags, tagMatch, excludeTags, type, extensions, sizeMinBytes, sizeMaxBytes, modifiedAfter, modifiedBefore`。renderer 经 `services/search-filter` 薄 shim（[search-filter.ts](../src/renderer/services/search-filter.ts)）转发到 shared，不额外加工。

结果在主进程拼 SQL → 返回文件 / 文件夹条目列表(名称、路径等;不含全文 snippet——snippet 只由全文搜索返回,对话框结果行也只显示名称和路径)。`text` 不足 3 字符时不走 `files_fts`(trigram 至少要 3 字符),改用 `name LIKE ? ESCAPE '\'` 的子串扫描 —— 转义符必须是单引号字面量,写成 `ESCAPE "\\"` 会被 SQLite 当标识符解析,每个 1–2 字符的查询都会抛 `no such column`。

**标签过滤的两种计划(结果逐行相同)**:`files.tags` 是一整个字符串,标签条件 `(' ' || tags || ' ') LIKE '% tag %'` 只能对扫描到的每一行求值——命中稀疏时要把 20 万行的排序索引走完(实测 53 ms)。带标签的查询先看 `file_tags`([src/main/index-db.ts](../src/main/index-db.ts) 的 `tagDrive`):

- 每个可查标签(非空且不含空格)用 `LIMIT N+1` 的 `count` 探测候选数,任何探测都不会读过上界。候选数不大时改为「`file_tags` 按主键取候选路径 → 逐个按主键回 `files` 查行」:`all` 取最稀有的那个标签驱动(探测上界随之收紧),`any` 要求全部标签可查且各集合之和也在上限内(重复给出的标签只算一个集合)。
- 上限 `TAG_DRIVE_LIMIT = 4000`。驱动成本只跟候选数有关(约 0.4 µs/行),全表扫描最好情况约 0.27 µs/行、最坏走完整张表。实测(20 万行,真实 `advancedQuery`,箭头为「改动前 → 改动后」):100 候选 53 ms → 0.11 ms,2000:6.1 → 1.0 ms,4000:3.2 → 1.9 ms;超过上限的标签保持原查询,只多一次有界探测(8000 候选:1.7 → 1.9 ms)。所以上限取 4000:命中稀疏时省下最多约 50 ms,命中全排在排序索引最前面(扫描的最好情况,4000 候选约 1.1 ms)时最多慢不到 1 ms。
- 驱动查询**保留原 WHERE 的全部条件**(含标签 LIKE 本身),候选集只需是超集:两种计划返回同一批行;`file_tags` 里残留的过期行会被 WHERE 滤掉,只有缺行才会让结果变少(触发器与 `files` 的写入在同一事务里;`files` 的写路径只有一处 upsert 和两处按路径删除,更新触发器同时盯着 `tags` 与 `path`,以后即使出现就地改路径也不会留下旧行)。写成 `path IN (子查询)` 时优化器会把它翻回 `files` 的扫描(42.8 ms,驱动写法 0.026 ms),所以用 `CROSS JOIN` 钉住循环顺序。
- `ORDER BY is_dir DESC, name, rowid`:末尾的 `rowid` 让同名条目(不同文件夹里的同名文件)固定按写入顺序排列。两种计划访问 `files` 的顺序不同,没有它时 `ADV_LIMIT` 的截断可能落在并列组的不同行上;`files_dir_name` 对相等键本来就按 rowid 排,执行计划与耗时不变。
- 不驱动的情形:无标签;标签含空格(`"a b"` 对 LIKE 的含义是「token a 和 b 相邻」——可能是两个相邻的标签,也可能是一个带空格的标签,而 `file_tags` 只有逐 token 的行,查不了这一对;`all` 下只要另有一个可查标签即可驱动,`any` 下则必须全部可查);候选过多;标签索引建不出来。

## 6. 保存的搜索

[src/renderer/reducers/savedsearches.ts](../src/renderer/reducers/savedsearches.ts):

- state 形状是 `savedsearches: { items: SavedSearch[] }`,整个 slice 走 redux-persist
- Save / 调用 / 列表管理 UI

## 7. 文本抽取

[src/main/fulltext.ts](../src/main/fulltext.ts) 覆盖:

- 纯文本 / Markdown / HTML / 代码类(直接读)
- PDF(`pdfjs-dist`,在索引 worker 内抽取,经 `getPdfjs()` 惰性 load,见 [docs/01 §4](./01-architecture.md));专用 utilityProcess 在 load 前调用 `ensurePdfjsNodeRuntime()`,避免 Electron 的 `process.type === 'utility'` 让 pdfjs 误选 DOM factories。单文件超过 `MAX_PDF_BYTES = 128 MiB` **直接跳过并保留旧索引行**——pdfjs 必须把整个文件读进内存,不设上限时一个多 GB 的 PDF 会打爆索引 worker;MCP 的 `whale_extract_text` 对超限 PDF 返回明确错误。`readFile` 的 Buffer 以精确 `byteOffset / byteLength` 视图交给 pdfjs:大文件复用原 ArrayBuffer、不复制第二份 128 MiB,也不直接传 pdfjs 会拒绝的 Node Buffer 或暴露共享 pool 的底层整块内存。
- **并发抽取**:`buildFulltextIndex` 的目录 walk 仍用各目录的 `mapWithConcurrency(8)` 让子目录递归与文件抽取重叠,但非 PDF `extractTextDetailed` 统一经过模块级 `Semaphore(8)`,嵌套目录及同 worker 的并发构建不叠乘提取压力;PDF 不占非 PDF 许可,只走 PDF 2 路专用闸门,避免 PDF 排队饿死文本,直接 MCP 抽取路径不变。PDF 从 readFile 到 `loadingTask.destroy()` 另受模块级 `Semaphore(2)` 约束,覆盖首建 / 增量 / 直接 `extractText`,防止多层目录并发与大 Buffer 叠加。10s PDF 超时结算后页循环在 `getPage` / `getTextContent` 前后检查并停止后续抽取；异常路径的 `loadingTask.destroy()` 最多等待 1 秒，即使 pdfjs 销毁 Promise 永不 settle 也会结算调用并释放许可，正常完成仍等待销毁以回收 worker 与解析缓冲。共享的 `seen` / `count` / 100 条 batch queue 只在 `await` 之间同步变异,JS 单线程下无竞态。删除集合由纯函数 `selectRemoved(prior, seen, skipped)` 计算:跳过路径按**路径边界**豁免(`a/b` 覆盖 `a/b/c`,不覆盖 `a/bc`;`''` 表示根目录本身不可读 → 一条都不删)

媒体(binary)不参与全文索引。

**解码与截断**:抽取正文统一走 [src/main/text-decode.ts](../src/main/text-decode.ts) 的 `decodeTextBuffer`(UTF-8 BOM → 合法 UTF-8 快路径 → jschardet + iconv-lite 兜底),与文本查看器、MCP `whale_extract_text` 是同一个解码器,所以 GBK / Shift-JIS / Windows-1252 文本按查看器里显示的样子进索引。`readCappedText` 只读前 `MAX_FULLTEXT_BYTES = 2 MiB`,截断点落在多字节字符中间时丢掉那个残字,不会把半个字符当成 U+FFFD 索引进去。

## 8. EXIF / GPS

[src/main/exif.ts](../src/main/exif.ts):

- `extractGps(filePath)`(IPC `exif:extractGps`;入参是路径不是 buffer,主进程读完整个文件字节再解析)—— 渲染层唯一的 EXIF 入口
- 已抽过 GPS 的文件写入 `exif_processed` 缓存,下次跳过;**Mapique 批量抽 GPS 时攒满 25 条或 batch 结束才 `markExifProcessedMany` 落盘**(一个事务 + 一次 fsync)
- Mapique 用 `geoByName` map(O(1) 查)渲染 marker

## 9. 已知坑

- 首次索引大目录(数 GB / 数十万文件)虽已分批 yield,但仍耗时 —— UI 用 loading + spinner 反馈
- 索引丢失单事务原子性(可接受,缓存可重建)
- **`fulltext_fts` 不换 trigram 分词器(已知取舍)**:trigram 能让 CJK 子串查询走索引,但每份已有索引都要重建一次、索引体积约 3.5×,而且它同样答不了 2 字查询;现在的 `content LIKE` 扫描在索引 worker 里约 1 ms/MB 正文,凑满 100 条即提前收手。
- **`index.db` 没有 schema 版本号 / 迁移(已知取舍)**:改表结构时靠"索引可重建"这条兜底(删 `.whale/index.db` 重建),没有版本检测。唯一的例外是标签索引 `file_tags`:它自带布局版本(`meta.tag_index_built`),版本不符时在下一个连接的第一次按标签搜索里整表重建——因为它是可选加速,错了只会让搜索变慢,而重建只需要 `files` 自己。
- **标签索引是可选加速,不是依赖**:建不出来时只 `console.warn` 一次(每个连接)并回退全表扫描,搜索照常可用。代价两处:升级后第一次按标签搜索多一次回填(20 万行 150–180 ms,在索引 worker 内);带标签的行首次全量入库每行多一次 `file_tags` 主键插入(43% 行带标签的合成 20 万行上 +22%)。
- **SQLite 在 worker 中执行**：索引 / 全文 / EXIF 管线位于 `utilityProcess`（`serviceName: 'whale-index'`，入口 `src/main/index-worker.ts`，宿主 `index-worker-host.ts`），同步 DB 调用不阻塞主进程。better-sqlite3 的 `openDbs` 缓存 scoped 到该子进程；批让步（`INGEST_BATCH=1000` / `setImmediate` / `mapWithConcurrency`）也在子进程内执行。`assertWithinAllowedRoot` 仍在主进程校验，不信任 renderer、不在下游重复。**等就绪的请求不等满超时**：spawn 之后 worker 若在报 `ready` 之前就 `exit`，挂着的请求立刻以 `index worker exited unexpectedly (code=N)` 拒绝，而不是坐满 10 s 的 `READY_TIMEOUT_MS`；下一次请求照常重新拉起 worker。设计 / 排坑见 [docs/15 P0-2](./15-perf-audit.md)。

## 10. 索引一致性与边界

> 本节列出当前实现的关键约束；实现细节见 §1 / §2 / §3，历史证据见 [docs/19](./19-code-audit.md)。

- **DB 连接生命周期**：`index:close` 关连接、`index:shutdown` 干净 close（WAL checkpoint）;`before-quit` 两段式先 `shutdownIndexWorker()`（1s 超时兜底）。
- **目录监听与列表缓存**在索引开关之外独立生效。[dir-watcher.ts](../src/main/dir-watcher.ts) 收到事件时先让对应父目录及其子树的[平铺名称缓存](./02-file-io.md)失效，路径缺失时覆盖整个根。广播 `fs:dirChanged` 前按父目录合并事件并标记受影响的[递归扫描缓存](./08-data-depth.md)。尚未建立索引的位置也会收到刷新。
- **变更 → 重建**:仅当 `index:status.exists` 为真才重建(1.5s 去抖、per-root in-flight、dirty 补跑、失败按 1.5s 起翻倍到 60s 退避;退避期间持续到来的变更不把定时器重置回 1.5s 去抖);fulltext 仅当 `fulltext:has` 为真;`.whale/**` 回声过滤;Linux 无 recursive 时 per-dir 监听(上限 4096)。**监听句柄按位置的规范拼写打开**(`fs.realpathSync.native` 展开 8.3 短名与链接——`fs.watch` 报的名字相对于交给它的路径,位置用短名拼写时报回的全是长路径的尾巴、索引永远等不到自己的重建;监听表、广播的 `rootPath` 与发给索引的路径仍用配置里的拼写,见 [docs/09 §39](./09-known-issues.md))。`whenIndexSettled(rootPath, timeoutMs, kind)` 让调用方等去抖与进行中的重建结束(返回 `idle` / `timeout` / `error` / `unwatched`;上一次重建失败、只剩退避重试时为 `error`,不让人白等),`indexSyncState(rootPath, kind)` 只查不等;`kind` 为 `'files'`(默认,文件/标签索引)或 `'fulltext'`(位置内的正文索引根),两种索引各等各的,但增量正文构建要读文件清单,文件/标签索引欠着重建时 `'fulltext'` 也算未就绪。MCP 的文件/标签搜索在查询前用它,不再抢在去抖窗口内已排队的重建之前读到旧结果([docs/21 §5](./21-mcp.md))。**手动全量重建撤销失败态**:不带 `paths` 的 `index:build`(界面 Build index、MCP `whale_build_index`)与 `fulltext:build` 成功后分别调 `noteManualRebuild` / `noteManualFulltextRebuild`——清掉失败计数,并把还挂着的退避重试提前到普通去抖;`setFulltextRoots` 对不再配置全文索引的根同样清掉失败计数与退避定时器。实现见 [dir-watcher.ts](../src/main/dir-watcher.ts)。
- **监听起不来也重试,恢复后补一次对账**：`syncWatchedRoots` 对 `startWatch` 返回空的位置(盘没挂上、共享还没连上)同样挂上重连退避(5 s 起翻倍到 5 min)——此前这种位置整个会话都不被监听,直到下次应用启动。监听恢复时(重连定时器到期,或某次位置推送自己把监听建了起来)发一次溢出标记 `''`:广播一条根级变更让列表刷新,并排一次走查重建(文件/标签索引与正文索引各走各的;没建过索引的位置只刷新列表、不写盘),因为监听不在的那段时间里没人报告过变更,而之后的一次变更只会定向重建它自己那条路径。每个位置每分钟至多补一次,反复掉线的共享不会按重试节奏反复走查;位置离开配置时取消重试与这条记录。
- **小批量变更走定向重建**：watcher 把自上次成功重建以来 flush 出的相对路径攒进 `reIndexPaths`;`planReindex` 判定这批 ≤ 1000 条、不含溢出标记 `''`、且上一次重建没有失败时,发 `index:refreshPaths { rootPath, paths }` 而不是 `index:build`(任一条件不满足即退回全量,失败后的重试一定是全量)。MCP 的 `whale_build_index { paths }`、MCP 写工具与 GUI sidecar 写入后的刷新走同一条 op,由 [index-write-sync.ts](../src/main/index-write-sync.ts) 按真实允许根归组、过滤越界路径、每根最多 1000 条并复用同一条 per-root 串行链;sidecar 已原子落盘后,派生索引刷新失败只记录错误,不把成功的元数据写入反报为失败。worker 端 `indexer.buildTouchReport` 只列这些路径:文件 → 单条行;目录 → 以它为根走一遍(`replaced`,连同目录自身一行);已不存在 → `removed`;`node_modules` / `.git` / `.whale` 下的路径跳过;经过位置内符号链接 / junction 目录的路径不跟随、打不开的路径进 `unreadable`(与全量 walk 同一规则);`index-db.ingestTouchedPaths` 在一个事务里删掉 `removed` / `replaced` 前缀下的旧行(`unreadable` 之下的行原样保留),再按签名跳过后批量 upsert,最后重数 `files_count`。
- **定向刷新的读取成本**：`buildTouchReport` 把同批触及的文件按父目录分组,每个目录只调一次 `readSidecars(dir, names)` 并回填同组条目的 tags(目录级读取失败仍把该组标成 `tagsUnreadable`,不丢其他目录已读出的结果);`ingestTouchedPaths` 的 prior 查询只取 `report.entries` 涉及的路径,按 `files.path` 主键 `IN` 查询、每批最多 900 个绑定变量并自动去重,不会为少量变更把整张 `files` 表 materialize 成 Map;全量 `ingestFiles` 仍用整表 prior 路径。
- **静默失效防线**：worker 请求看门狗（`WorkerRequestTimeout`，60s / 30s / 5s）、watcher 自愈退避、走查不完整只冻结不可读子树。
- **并发与遍历边界**　`index:build` 和 `fulltext:build` 按根目录串行。跟随文件链接，跳过链接目录。每个根目录按去重后的路径数合并系统通知，最多 8 条时等待 80 ms，更多时等待 250 ms，持续写入最多等待 1 秒。每次最多广播 500 条，余下路径在下一轮事件循环继续发送。索引重建有独立的 1.5 秒去抖和失败退避。
- **构建进度推送**:worker 按请求节流地回报进度,主进程转发并广播到所有窗口的 `index:progress`([`IndexProgressEvent`](../src/shared/ipc-types.ts):`op` 为 `index:build` / `fulltext:build`、`rootPath`、`phase` 为 `scan` / `ingest` / `extract` / `delete`、`processed`、`total`(未知时为 `null`),收尾事件带 `done: true`);搜索框旁的进度提示、设置页的索引状态与位置索引上下文都按 `rootPath` 过滤后显示。
- **索引库自己的边界**:`index.db` 落在 `<root>/.whale/`,而 worker 里没有 allowed roots,所以 `index-db.ts` 打开库之前(`getDb`)先过 `assertRealMetaPath`([meta-dir.ts](../src/main/meta-dir.ts),[docs/13](./13-security.md) §2):`<root>/.whale`(或 `index.db` 本身)是符号链接 / junction 时拒绝打开——否则位置里一个 junction 就能把索引库重定向到位置之外,或者读进一个别人的库。此时 `indexStatus` 返回 `{ count: 0, ready: false, exists: false, error }`,`hasFulltext` 返回 `false`:dir-watcher 按"未建索引"处理,不重建、也不进退避重试;界面的 Build index、MCP 的 `whale_build_index`(在遍历之前)与 `fulltext:build`(建 `.whale` 之前)都以同一条明确信息失败,不会悄悄写到别处。
