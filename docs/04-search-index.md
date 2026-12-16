← 返回 [plan.md](../plan.md)

# 04. 搜索与索引

> SQLite FTS5 即时搜索、目录索引、全文索引、高级查询、保存的搜索。

## 1. 索引层

每个 root 下生成 `<root>/.whale/index.db`(SQLite)。[src/main/index-db.ts](../src/main/index-db.ts):

- `files` 表:path / name / is_dir / size / mtime / ext / tags(标签文本存在 `tags` 列,没有单独的 sidecar 列;`files_fts` 是 `content='files'` 的外部内容 FTS5 表)
- `files_fts`:FTS5 virtual table + trigram tokenizer(filename + tags 模糊匹配)
- `fulltext_fts`:FTS5 virtual table(全文 snippet)
- `exif_processed`:已抽 GPS 的文件缓存(防止 N 次扫描重抽)
- 触发器同步 `files` ↔ `files_fts`
- **只读连接**:局域网只读访问的查询走 `getReadOnlyDb()`——`readonly: true, fileMustExist: true` 打开并 `PRAGMA query_only = ON`,用完立即关闭。桌面路径的 `getDb()` 会设 WAL 模式并执行 SCHEMA(两者都是写),所以 Web 端**刻意**不走它;索引库不存在时返回 `null`,调用方据此报 `indexUnavailable`,浏览不会创建 `.whale/` 或 `index.db`(见 [docs/22](./22-lan-access.md))。

**增量重建**:`buildFulltextIndex` 只 select `path + mtime + size`(**不把全文 content load 进内存**);mtime 与 size 都未变的行原样留在表里(不重抽、不重插),改动 / 新增才抽 → `insertFulltext`,消失的 path → `deleteFulltextPaths`。size 签名另存在 `fulltext_sig` 表(FTS5 虚表不能 `ALTER`),与 `fulltext_fts` 同事务写入、随行删除;只有 mtime 一个维度时,"同秒内截短再写回 / 替换成同 mtime 的另一份"会被当成未改动而继续留着旧正文。升级前建好的旧行没有签名(`fulltextPrior` 报 `size: null`),仍只按 mtime 判断,不为此强制重抽;调度在 [src/main/fulltext.ts](../src/main/fulltext.ts) 的 `buildFulltextIndex`,这两个批量写函数本身定义在 [src/main/index-db.ts](../src/main/index-db.ts)。(取代旧的全量重写策略 —— 大语料下须把每个文件正文搬进内存,冻结数秒。) **读取失败 ≠ 文件被删**:遍历中打不开的目录 / 条目、以及超过 128 MiB 的 PDF 记入 `skipped`,它们既有的行**保留**(仍然可搜索,等下一次构建成功再刷新),绝不算进 removed —— 瞬时权限错误不会把已索引内容清空。读取失败与"空文件"在 `extractText` 内部用 `unreadable` 标志区分。

**分批提交**:文件名索引 `INGEST_BATCH = 1000`,批间 `setImmediate` yield;全文新增 / 改动另按 `FULLTEXT_UPSERT_BATCH = 100` 批写,避免首建把所有抽取正文同时驻留内存。每批在一个事务里先 delete 本批路径再 insert;只有完整 walk 且末批成功后才删除消失路径。中途失败时当前批回滚,已成功的前批保留,`upsertFailure` 阻止残余抽取 worker 继续提交;下一次增量重建按 prior mtime 重试未落盘项,不伪造完整构建。`QUERY_LIMIT = 50` / `ADV_LIMIT = 300`。

**MCP 子目录范围**:`queryFiles`、`advancedQuery` / `advancedQueryReadOnly` 与 `queryFulltext` 可接收独立的可选 `pathPrefix`(不属于 renderer 的 `SearchQuery`)。反斜杠先归一为索引使用的 `/`;SQL 以 `path = prefix OR (path >= prefix/ AND path < prefix0)` 匹配目录自身与后代,边界区分 `project` 和 `project-old`,范围条件位于 `LIMIT` 之前。范围使用 BINARY 比较,大小写敏感。普通 FTS、短关键词 LIKE、高级过滤、全文 MATCH 与 CJK LIKE 分支使用同一语义;高级查询还可利用 `files(path)` 索引。绝对路径、`.` / `..` 段和 NUL 会被拒绝。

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

`TaskReminder` 启动时总是重 build 索引,确保子目录新打的 pending workflow tag 能被检索到。

**渲染层只认领自己的构建结果**:[LocationIndexContextProvider.tsx](../src/renderer/hooks/LocationIndexContextProvider.tsx) 在 `buildLocationIndex` 的 await 前领取单调递增的请求序号,并在位置切换、新构建、卸载时让序号前进;await 后只有「序号仍是自己的 + 组件仍挂载」才写 `status/count`。过期成功与过期失败都被丢弃,快速切换位置不会把上一个根目录的构建结果写进当前 UI。

**后台建好的索引自动生效**:同一个 Provider 只在位置变化时探测一次 `indexStatus`,所以别处建好的索引原本要切换一次位置才被搜索栏认可。现在它监听 `index:build` 的进度事件,收到**当前位置**的 `done` 事件、且不是自己发起的构建时,重新探测一次 `indexStatus`(同一位置重探不闪 loading)——MCP 的 `whale_build_index` 或 TaskReminder 这类后台重建完成后立即可用。别的位置的事件、以及 `fulltext:build` 的完成事件不触发重探。

**侧车读失败不擦标签**:遍历时若某个目录的 `wsd.json` 读不出(损坏 / 权限),`buildIndex` 仍会返回该目录的文件,但每条带 `tagsUnreadable: true`——此时 `tags` 只有文件名里解析出的标签。`ingestFiles` 对带该标记的行**保留数据库里已有的 tags**(`ON CONFLICT ... tags=CASE WHEN @keep_tags THEN files.tags ELSE excluded.tags END`),并且不做"签名未变就跳过"的优化(partial 视图永远算不上未变)。这样一次瞬时读失败不会把位置里的标签从搜索/标签过滤里抹掉;下次读取成功时仍以侧车为准(清空标签会真正清空)。

**根目录不可读 ≠ 全部删除**：删除 pass 只在 `complete` 时运行。根目录读取失败与子目录一样进入 `unreadable`（`dir === rootPath || !isVanished(error)`），因此网络盘 / 外接盘未挂载时 `complete=false`，不会删除该位置的全部索引行；盘恢复后仍可重建。

## 3. 即时搜索(UI 行为)

- 顶部 SearchBar:输入关键字(文件名 + 标签)模糊匹配,**Enter 触发**(`SQLite FTS5 trigram`),非逐键
- 命中关键字高亮
- 文件名 / 标签命中的结果行 = 文件类型图标 + 高亮名称 + 路径;snippet 只出现在全文结果行

## 4. 全文搜索

- `searchFulltext(rootPath, query, pathPrefix = '')`(IPC `fulltext:search`):snippet 形式展示匹配上下文;MCP 可用第三个参数限定子目录
- 大目录下流式返回,不爆内存
- `fulltext_fts` 保持默认 unicode61 分词器。查询里含 CJK 时额外跑一遍 `content LIKE '%…%'` 子串扫描(unicode61 把一整段连续 CJK 当成**一个** token,句子里的词 MATCH 不到),与 MATCH 命中按 path 去重合并(MATCH 命中在前),上限 `FULLTEXT_LIMIT = 100` 条。两字 CJK 查询放行;单字 CJK 与不足 3 字符的 ASCII 查询仍然拒绝。
- LIKE 命中由主进程手写 snippet(`SNIPPET_RADIUS = 60`,命中处包 `<mark>`,两端超出加 `…`),因为 FTS5 的 `snippet()` 只服务 MATCH。
- **片段里的 `<mark>` 按高亮渲染**:[SearchBar.tsx](../src/renderer/components/SearchBar.tsx) 的 `SnippetWithMarks` 只按 `<mark>` / `</mark>` 切分文本并为区间套高亮样式,不走 `dangerouslySetInnerHTML` —— 文件正文中的 HTML 标签仍按纯文本显示。
- **设置页新增路径保持「构建中」**:全文路径清单刷新状态时只丢弃已不在列表里的条目,仍存在的条目原样保留;刚加入的路径在构建返回前不会被刷新抹掉状态(见 [advanced.tsx](../src/renderer/components/settings/advanced.tsx) 的 `FulltextSettings`)。

## 5. 高级查询

[src/renderer/components/AdvancedSearchDialog.tsx](../src/renderer/components/AdvancedSearchDialog.tsx) 按 **SearchQuery** 类型([src/shared/search-query.ts](../src/shared/search-query.ts))组合:

- 类型 / 扩展名 / 大小 / 日期 / 标签(含 / 排除)
- AND / ANY 逻辑
- 多个 condition 组合

`SearchQuery` 定义于 [search-query.ts](../src/shared/search-query.ts)：`text, tags, tagMatch, excludeTags, type, extensions, sizeMinBytes, sizeMaxBytes, modifiedAfter, modifiedBefore`。renderer 经 `services/search-filter` 薄 shim（[search-filter.ts](../src/renderer/services/search-filter.ts)）转发到 shared，不额外加工。

结果在主进程拼 SQL → 返回带 snippet 的条目列表。`text` 不足 3 字符时不走 `files_fts`(trigram 至少要 3 字符),改用 `name LIKE ? ESCAPE '\'` 的子串扫描 —— 转义符必须是单引号字面量,写成 `ESCAPE "\\"` 会被 SQLite 当标识符解析,每个 1–2 字符的查询都会抛 `no such column`。

**只读副本**:同一套 SQL 有两条入口——`advancedQuery(rootPath, q, pathPrefix = '')`(桌面,`getDb()`)与 `advancedQueryReadOnly(rootPath, q, pathPrefix = '')`(LAN,`getReadOnlyDb()` + 立即关闭);标签同理 `distinctTags` / `distinctTagsReadOnly`。worker 侧对应 op 是 `index:readonly-advanced` / `index:readonly-tags`,结果都带 `indexUnavailable` 标记(索引库不存在时为 `true`,查询返回空集而不报错)。

**局域网查询的约束**(详见 [docs/22 §5](./22-lan-access.md)):Web 端只发 `text` + `tags`,固定 `tagMatch: 'all'`、`type: 'any'`,其余字段留空;`q` ≤ 512 字符,标签 ≤ 16 个且每个 ≤ 128 字符。命中结果会再逐个落盘复核(必须在 root 内、`.whale` 之外、仍然存在),已删除或越界的条目丢弃。

## 6. 保存的搜索

[src/renderer/reducers/savedsearches.ts](../src/renderer/reducers/savedsearches.ts):

- state 形状是 `savedsearches: { items: SavedSearch[] }`,整个 slice 走 redux-persist
- Save / 调用 / 列表管理 UI

## 7. 文本抽取

[src/main/fulltext.ts](../src/main/fulltext.ts) 覆盖:

- 纯文本 / Markdown / HTML / 代码类(直接读)
- PDF(`pdfjs-dist`,在索引 worker 内抽取,经 `getPdfjs()` 惰性 load,见 [docs/01 §4](./01-architecture.md));专用 utilityProcess 在 load 前调用 `ensurePdfjsNodeRuntime()`,避免 Electron 的 `process.type === 'utility'` 让 pdfjs 误选 DOM factories。单文件超过 `MAX_PDF_BYTES = 128 MiB` **直接跳过并保留旧索引行**——pdfjs 必须把整个文件读进内存,不设上限时一个多 GB 的 PDF 会打爆索引 worker;MCP 的 `whale_extract_text` 对超限 PDF 返回明确错误。`readFile` 的 Buffer 以精确 `byteOffset / byteLength` 视图交给 pdfjs:大文件复用原 ArrayBuffer、不再复制第二份 128 MiB,也不直接传 pdfjs 会拒绝的 Node Buffer 或暴露共享 pool 的底层整块内存。
- **并发抽取**:`buildFulltextIndex` 的目录 walk 仍用各目录的 `mapWithConcurrency(8)` 让子目录递归与文件抽取重叠,但非 PDF `extractTextDetailed` 统一经过模块级 `Semaphore(8)`,嵌套目录及同 worker 的并发构建不再叠乘提取压力;PDF 不占非 PDF 许可,只走原有 PDF 2 路专用闸门,避免 PDF 排队饿死文本,直接 MCP 抽取路径不变。PDF 从 readFile 到 `loadingTask.destroy()` 另受模块级 `Semaphore(2)` 约束,覆盖首建 / 增量 / 直接 `extractText`,防止多层目录并发与大 Buffer 叠加。10s PDF 超时结算后页循环在 `getPage` / `getTextContent` 前后检查并停止后续抽取；异常路径的 `loadingTask.destroy()` 最多等待 1 秒，即使 pdfjs 销毁 Promise 永不 settle 也会结算调用并释放许可，正常完成仍等待销毁以回收 worker 与解析缓冲。共享的 `seen` / `count` / 100 条 batch queue 只在 `await` 之间同步变异,JS 单线程下无竞态。FTS5 的 `DELETE WHERE path = ?` 已实测可用,支持增量 upsert / delete。删除集合由纯函数 `selectRemoved(prior, seen, skipped)` 计算:跳过路径按**路径边界**豁免(`a/b` 覆盖 `a/b/c`,不覆盖 `a/bc`;`''` 表示根目录本身不可读 → 一条都不删)

媒体(binary)不参与全文索引。

**解码与截断**:抽取正文统一走 [src/main/text-decode.ts](../src/main/text-decode.ts) 的 `decodeTextBuffer`(UTF-8 BOM → 合法 UTF-8 快路径 → jschardet + iconv-lite 兜底),与文本查看器、MCP `whale_extract_text` 是同一个解码器,所以 GBK / Shift-JIS / Windows-1252 文本按查看器里显示的样子进索引。`readCappedText` 只读前 `MAX_FULLTEXT_BYTES = 2 MiB`,截断点落在多字节字符中间时丢掉那个残字,不会把半个字符当成 U+FFFD 索引进去。

## 8. EXIF / GPS

[src/main/exif.ts](../src/main/exif.ts):

- `extractGps(filePath)`(IPC `exif:extractGps`;入参是路径不是 buffer,主进程读完整个文件字节再解析)—— 渲染层唯一的 EXIF 入口
- 已抽过 GPS 的文件写入 `exif_processed` 缓存,下次跳过;**Mapique 批量抽 GPS 时攒满 25 条或 batch 结束才 `markExifProcessedMany` 落盘**(一个事务 + 一次 fsync,以前每张图一个 fsync)
- Mapique 用 `geoByName` map(O(1) 查)渲染 marker

## 9. 已知坑

- 首次索引大目录(数 GB / 数十万文件)虽已分批 yield,但仍耗时 —— UI 用 loading + spinner 反馈
- 索引丢失单事务原子性(可接受,缓存可重建)
- **`fulltext_fts` 不换 trigram 分词器(已知取舍)**:trigram 能让 CJK 子串查询走索引,但每份已有索引都要重建一次、索引体积约 3.5×,而且它同样答不了 2 字查询;现在的 `content LIKE` 扫描在索引 worker 里约 1 ms/MB 正文,凑满 100 条即提前收手。
- **`index.db` 还没有 schema 版本号 / 迁移(已知取舍)**:至今 schema 未变过,改表结构时需要靠"索引可重建"这条兜底(删 `.whale/index.db` 重建),没有版本检测。
- **SQLite 在 worker 中执行**：索引 / 全文 / EXIF 管线位于 `utilityProcess`（`serviceName: 'whale-index'`，入口 `src/main/index-worker.ts`，宿主 `index-worker-host.ts`），同步 DB 调用不阻塞主进程。better-sqlite3 的 `openDbs` 缓存 scoped 到该子进程；批让步（`INGEST_BATCH=1000` / `setImmediate` / `mapWithConcurrency`）也在子进程内执行。`assertWithinAllowedRoot` 仍在主进程校验，不信任 renderer、不在下游重复。**等就绪的请求不等满超时**：spawn 之后 worker 若在报 `ready` 之前就 `exit`，挂着的请求立刻以 `index worker exited unexpectedly (code=N)` 拒绝，而不是坐满 10 s 的 `READY_TIMEOUT_MS`；下一次请求照常重新拉起 worker。设计 / 排坑见 [docs/15 P0-2](./15-perf-audit.md)。

## 10. 索引一致性与边界

> 本节列出当前实现的关键约束；实现细节见 §1 / §2 / §3，历史证据见 [docs/19](./19-code-audit.md)。

- **DB 连接生命周期**：`index:close` 关连接、`index:shutdown` 干净 close（WAL checkpoint）;`before-quit` 两段式先 `shutdownIndexWorker()`（1s 超时兜底）。
- **变更 → 重建**：仅当 `index:status.exists` 为真才重建（1.5s 去抖、per-root in-flight、dirty 补跑、失败按 1.5s 起翻倍到 60s 退避）;fulltext 仅当 `fulltext:has` 为真;`.whale/**` 回声过滤;Linux 无 recursive 时 per-dir 监听（上限 4096）。**监听句柄按位置的规范拼写打开**（`fs.realpathSync.native`:展开 8.3 短名与链接）——`fs.watch` 报的名字相对于交给它的路径,libuv 在 Windows 上还按该路径的长度从规范路径里截名字;位置用短名拼写（GitHub runner 的 `os.tmpdir()` 即 `C:\Users\RUNNER~1\…`）时报回的全是长路径的尾巴,广播里是不存在的路径、正文索引永远等不到自己的重建。监听表、广播的 `rootPath` 与发给索引的路径仍用配置里的拼写（[docs/09](./09-known-issues.md) §39）。退避期间持续到来的变更不会把定时器重置回 1.5s 去抖 —— 已排队的重试按原退避继续,反复抖动的目录不会把退避永久压平。`whenIndexSettled(rootPath, timeoutMs, kind)` 让调用方等这段去抖与进行中的重建结束(返回 `idle` / `timeout` / `error` / `unwatched`:上一次重建失败、只剩退避重试时为 `error`,不让人白等),`indexSyncState(rootPath, kind)` 只查不等;`kind` 为 `'files'`(默认,文件/标签索引)或 `'fulltext'`(位置内的正文索引根),两种索引各等各的——正文重建再慢也不拖住文件/标签搜索,反之亦然;增量正文构建要读文件清单,所以文件/标签索引欠着重建时 `'fulltext'` 也算未就绪,两者任一在失败即为 `error`。MCP 的文件/标签搜索在查询前用它,查询不再抢在去抖窗口内已排队的重建之前读到旧结果(见 [docs/21](./21-mcp.md) §5)。**手动全量重建撤销失败态**:不带 `paths` 的 `index:build`(界面 Build index、MCP `whale_build_index`)成功后调 `noteManualRebuild(rootPath)`,`fulltext:build` 成功后调 `noteManualFulltextRebuild(rootPath)`——清掉失败计数,并把还挂着的退避重试提前到普通去抖(失败之后攒下的变更照常落地)。不清的话,重建已经成功的位置还会在最长一分钟里继续报 `error`、继续劝客户端重建。失败计数同样跟着配置走:`setFulltextRoots` 对不再配置全文索引的根清掉它的失败计数与退避定时器,重新添加该位置时不会一上来就报 `error`、也不沿用上次的退避。
- **小批量变更走定向重建**：watcher 把自上次成功重建以来 flush 出的相对路径攒进 `reindexPaths`,`planReindex` 判定这批 ≤ 1000 条、不含溢出标记 `''`、且上一次重建没有失败时,发 `index:refreshPaths { rootPath, paths }` 而不是 `index:build`。MCP 的 `whale_build_index { paths }` 与写工具返回前的刷新走同一条 op(最多 1000 条、路径按磁盘真实大小写),与 watcher 的重建在同一条 per-root 串行链上排队。worker 端 `indexer.buildTouchReport` 只列这些路径:文件 → 单条行;目录 → 以它为根走一遍(`replaced`,连同目录自身一行);已不存在 → `removed`;`node_modules` / `.git` / `.whale` 下的路径跳过;经过位置内符号链接 / junction 目录的路径不跟随,进 `unreadable`(与全量 walk 不下降进链接目录同一规则);打不开的路径进 `unreadable`。`index-db.ingestTouchedPaths` 在一个事务里删掉 `removed` / `replaced` 前缀下的旧行（`unreadable` 之下的行原样保留,与不完整 walk 同一规则）,再按签名跳过后批量 upsert,最后重数 `files_count`。任一条件不满足——溢出、超过上限、上一次重建失败——退回 `index:build` 全量,失败后的重试一定是全量。
- **定向刷新的读取成本**：`buildTouchReport` 把同批触及的文件按父目录分组，每个目录只调一次 `readSidecars(dir, names)` 并回填同组条目的 tags；目录级读取失败仍按原合同把该组标成 `tagsUnreadable`，不会丢掉已读出的其他目录。`ingestTouchedPaths` 的 prior 查询只取 `report.entries` 涉及的路径，按 `files.path` 主键 `IN` 查询、每批最多 900 个绑定变量并自动去重；不再为了少量变更把整张 `files` 表 materialize 成 Map。全量 `ingestFiles` 仍保留整表 prior 路径。
- **静默失效防线**：worker 请求看门狗（`WorkerRequestTimeout`，60s / 30s / 5s）、watcher 自愈退避、走查不完整只冻结不可读子树。
- **并发与遍历边界**：`index:build` / `fulltext:build` 按 root 串行;符号链接文件跟随、目录不下降;500 条/批突发改「下一 tick 续 drain」+ 5s 强制 flush。
- **索引库自己的边界**:`index.db` 落在 `<root>/.whale/`,而 worker 里没有 allowed roots,所以 `index-db.ts` 打开库之前(`getDb` / `getReadOnlyDb`)先过 `assertRealMetaPath`([meta-dir.ts](../src/main/meta-dir.ts),[docs/13](./13-security.md) §2):`<root>/.whale`(或 `index.db` 本身)是符号链接 / junction 时拒绝打开——否则位置里一个 junction 就能把索引库重定向到位置之外,或者读进一个别人的库。此时 `indexStatus` 返回 `{ count: 0, ready: false, exists: false, error }`,`hasFulltext` 返回 `false`:dir-watcher 按"未建索引"处理,不重建、也不进退避重试;界面的 Build index、MCP 的 `whale_build_index`(在遍历之前)与 `fulltext:build`(建 `.whale` 之前)都以同一条明确信息失败,不会悄悄写到别处。
