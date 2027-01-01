# Changelog

All notable changes to this project will be documented in this file.
本项目所有重要变更均记录于此文件。

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),并遵循[语义化版本](https://semver.org/spec/v2.0.0.html)。

Only the unreleased work and the current minor series (0.9.x) are kept here. Releases up to **0.8.7** live in [CHANGELOG-archive.md](CHANGELOG-archive.md); when a minor series is superseded, its sections move there unchanged.
这里只保留未发布的改动与当前次版本系列（0.9.x）。截至 **0.8.7** 的版本记录在 [CHANGELOG-archive.md](CHANGELOG-archive.md)；次版本系列被取代后，各段原样移过去。

## [Unreleased]

### Added

- 在「设置 → 教程」新增「核对旧版说明」。可对照没有迁移记录的旧说明硬链接及两端标签，逐项确认移除旧名称。遇到文件变化或标签冲突时保留两端。
  Added “Review old guides” to Settings → Tutorial. Compare legacy hard links and their tags before confirming removal of an old name. File changes or conflicting metadata leave both names intact.

- **跨卷移动恢复**　应用在复制前保存源清单，并在最后一个文件写完前记录目标身份。若副本刚写完应用就退出，重启后仍可核对文件归属和内容，确认「继续清理」后只清理匹配的源文件。不会重复复制。副本不完整、身份不明或文件发生变化时，两端文件都会保留。
  **Resume cross-volume moves**　WhaleTag saves a source manifest before copying and records destination identities before the final file finishes writing. If the app exits just after the copy completes, it can verify ownership and contents after restart. Choose Resume cleanup to remove only matching originals. No copy is replayed. Incomplete copies, missing proof or changes to either file stop cleanup.

- **单独重试标签同步**　移动、重命名、复制、导入或带标签新建成功后，如果标签或描述未能同步，可在标题栏下方逐项或全部重试。待处理项保存在本机，重启后可继续手动重试。写入前重新检查文件身份和位置权限，不会再次移动或复制文件。重试中断后会跳过已确认的写入。若结果无法确认，会保留任务并提示核对，保护后来修改的标签和描述。
  **Retry metadata sync**　After a successful move, rename, copy, import or tagged creation, retry failed tags and descriptions individually or together below the title bar. Pending items are saved locally for manual retry after a restart. Each attempt checks file identity and location permissions again and leaves files in place. After an interruption, confirmed writes are skipped. Uncertain items stay on the list for review to protect later edits to tags and descriptions.

- **首次启动指引与内置教程**：尚无位置时的欢迎页新增三步指引（添加文件夹 → 浏览并打标签 → 以后再找到它）和「打开教程」入口；设置对话框在「系统与帮助」分组新增「教程」分类——首屏是四步快速上手的卡片（每张只有一行说明，进度随上手清单同步），位置 / 标签与工作流阶段 / 视图 / `.whale` 元数据四个核心概念、隐私说明与默认快捷键（含 F1 打开教程、Ctrl/⌘+, 打开设置）默认折叠，并可一键跳到视图、标签与工作流、键盘、高级四个相关分类。教程是纯静态文案，不做任何 IO，也进入设置搜索（关键词：帮助 / 教程 / 入门 / guide / onboarding）。
  **First-run guidance and an in-app tutorial**: the empty welcome screen now shows three steps (add a folder → browse and tag → find it later) plus an Open tutorial link, and Settings gains a Tutorial section in the System & help group — the first screen is a grid of four quick-start cards (one line each, progress shared with the getting-started checklist), while the four core concepts (locations, tags & workflow stages, views, `.whale` metadata), the privacy model and the default shortcuts (starting with F1 to open the tutorial and Ctrl/⌘+, for Settings) start folded; buttons jump to the related View, Tags & Workflow, Keyboard and Advanced sections. The tutorial is static copy with no IO and is reachable from the settings search (keywords such as help / guide / onboarding).
- **创建示例位置**：欢迎页与「设置 › 教程」都可以一键创建一个示例位置，让教程里的每一步都能亲手试一遍。先弹原生对话框选一个父目录，示例内容写进其中**新建**的 `WhaleTag 示例`（英文界面为 `WhaleTag Sample`，其他语言同理）文件夹——12 个都带标签的示例文件，其中含有颜色、描述、工作流阶段、评分与优先级的用例，两个项目文件夹演示文件夹标签，两份入门说明直接放在示例根目录（一打开位置，列表、网格、画廊与知识图谱里就有带标签的文件），内容随界面语言在英文 / 简体 / 繁体 / 日文 / 韩文之间切换。创建后自动添加为位置；同名文件夹已存在且是示例内容时原样复用，不合并、不覆盖；写入失败会清理刚建的空文件夹并提示。渲染层不能指定任何路径或文件名。在教程里创建后，结果提示带「打开示例库」：切到该位置并关掉设置，直接落在示例文件里练手。
  **Create a sample location**: the welcome screen and Settings › Tutorial offer a one-click sample location so every step of the tutorial can be tried by hand. A native dialog picks the parent folder and the content is written into a **new** `WhaleTag Sample` (localized per language) subfolder — 12 sample files, all tagged, with examples of colors, descriptions, workflow stages, ratings and priorities, plus two project folders that demonstrate folder tags; the two getting-started notes sit at the sample root, so the list, grid, gallery and knowledge graph show tagged files the moment the location opens. Content is in English / Simplified / Traditional Chinese, Japanese or Korean to match the UI language. The folder is added as a location automatically; an existing folder that already holds the sample content is reused as-is, never merged or overwritten; a failed write reports the error and removes only empty folders. The renderer cannot name any path or file. Created from the tutorial, the outcome offers Open sample library: it switches to that location and closes Settings so you land right in the sample files.
- **首次提示条与「再次显示提示」**：主列表上方会出现一行 36 px 的提示条，按顺序介绍视图、属性托盘、搜索与快捷键；切到任务看板、日历或知识图谱时，各多一条只在该视图下出现的提示（拖卡片改阶段 / 日期标签落在哪天 / 共用文件的标签靠在一起）。可以「下一条」逐个看，或「不再显示」永久关闭（记录在 `settings.tipsDismissed`）。全部关闭后不再占空间；「设置 › 教程 › 再次显示提示」一键全部恢复。
  **First-run tips banner and Show tips again**: a 36 px banner above the file list introduces views, the properties tray, search and shortcuts in turn; switching to the task board, the calendar or the knowledge graph adds one tip that only shows in that view (drag cards to change stage / where date tags land / tags that share files pull together). Step through them with Next tip or dismiss any of them for good (kept in `settings.tipsDismissed`). Once every tip is dismissed the banner takes no space, and Settings › Tutorial › Show tips again brings them all back.
- **「关于 › 本版本更新内容」**：关于页以折叠面板展示当前版本的更新摘要，内容直接读自构建时打进渲染层的 `CHANGELOG.md`（不依赖磁盘文件）；每条按「中文段 + 英文段」的约定只显示与界面语言一致的一段，并按 Added / Changed / Fixed 分组。当前版本号在变更日志里没有段落时整块不显示。
  **About › What's new in this version**: the About page shows a collapsible summary of the current release read from the `CHANGELOG.md` bundled into the renderer at build time (no file on disk); each entry, written as a Chinese paragraph followed by an English one, shows only the paragraph matching the UI language, grouped as Added / Changed / Fixed. When the current version has no section yet the block is not rendered.
- **「带我看」聚光灯**：首次提示条、上手清单和教程快速上手的每一步都多了一个「带我看」按钮——屏幕压暗、只留出它说的那个控件（视图切换、属性托盘、搜索框、添加位置按钮），旁边浮出带标题和正文的气泡与「知道了」按钮；点任意处、按 Esc 或点按钮关闭，滚动和缩放窗口时跟着走。教程里的「带我看」会先关掉设置对话框，再聚光主窗口里的对应控件；快捷键那条提示直接打开「设置 › 键盘」。按钮只在对应控件确实在屏幕上时出现（尚无位置时只有「添加位置」一步有）。
  **Show me spotlights**: every first-run tip, checklist step and quick-start step of the tutorial gains a Show me button — the window dims, a cut-out with a theme-coloured ring isolates the control it describes (view switcher, properties tray, search box, add-location button) and a callout with the step's title, body and a Got it button floats beside it; click anywhere, press Esc or use the button to close, and it repositions on scroll and resize. From the tutorial, Show me first closes the settings dialog and then spotlights the matching control in the main window; the shortcuts tip opens Settings › Keyboard instead. The button only appears while that control is actually on screen (with no location yet only the add-location step has one).
- **上手清单**：添加第一个位置后，工具栏下方会出现一行「上手清单 · 已完成 n/5」：添加位置 → 打开文件 → 给文件打标签 → 保存智能集合 → 启用全文索引，三步直接从现有状态推导，打开文件与打标签在真正发生时记录（扩展标签页、系统默认应用、灯箱，以及成功写入带标签的 sidecar）。中间显示「下一步」并给出对应动作（添加位置 / 带我看 / 打开「高级」设置），点标题展开全部步骤；「不再显示清单」持久化关闭；全部完成后清单变成一行「五步全部完成」的收尾（带「教程」按钮），关闭后才消失，不再无声退场。「设置 › 教程 › 再次显示上手清单」恢复并清空进度。教程的快速上手与清单共用同一份步骤清单，顺序一致，清单的「下一步」永远是教程解释过的一步。
  **Getting-started checklist**: once the first location exists, a "Getting started · n of 5 done" strip appears under the toolbar — add a location, open a file, tag a file, save a smart collection, enable full-text indexing. Three steps derive from existing state; opening a file and tagging are recorded when they actually happen (extension tabs, the native open, the lightbox, and sidecar writes that really carry tags). The strip shows the next step with a matching action (add a location / Show me / open Advanced settings), expands to the full list on click, and "Hide the checklist" persists the dismissal; once everything is done the strip turns into a single all-done row (with a Tutorial button) that only disappears when closed, instead of vanishing silently. Settings › Tutorial › Show the checklist again restores it and clears the progress. The tutorial's quick start and the checklist share one step list in the same order, so the strip's next step is always one the tutorial explains.
- **首次启动对话框**：全新配置第一次打开应用（尚无任何位置）时弹出一个对话框，只问一个问题——「创建示例位置」还是「添加我自己的文件夹」，底部有「阅读教程」和「先随便看看」。任何一种离开方式都算作已看过，之后不再出现；教程里的「再次显示上手清单」不会把它带回来。示例库已经存在时，结果直接在对话框里反馈，并提供「更新示例内容」和「打开」。已有位置的老用户升级后看不到它。
  **First-run dialog**: a fresh profile with no location sees a one-question dialog on first launch — create the sample location or add your own folder, with Read the tutorial and Look around first at the bottom. Leaving it any way counts as seen and it never comes back; Show the checklist again in the tutorial does not bring it back either. If the sample library already exists the outcome is shown inside the dialog together with Update sample content and Open. Upgrading users who already have locations never see it.
- **教程直达示例库**：示例位置添加后，「设置 › 教程」快速上手里的「浏览并打开」「打标签」「搜索并保存集合」三步各多一个「在示例库中试一试」按钮——关掉设置并直接跳进示例库里对应的文件夹（打标签一步落在「待读」目录），教程里说的操作可以立刻在带标签的示例文件上练一遍。示例库按文件夹名识别，位置改过名或在别的语言下创建的都能认出。
  **Jump from the tutorial into the sample library**: once the sample location exists, the Browse & open, Tag a file and Search & save collection steps of the tutorial's quick start gain a Try it in the sample library button — it closes Settings and jumps straight to the matching folder of the sample library (the tagging step lands in the Reading list folder), so what the step describes can be practised on tagged sample files right away. The library is recognised by its folder name, so a renamed location or one created under another UI language still counts.
- **更新示例内容**：早期版本把两份入门说明写在示例库的子文件夹（`Getting started/`、`入门/` 等）里，现在的示例内容把它们放在根目录；示例库里缺文件时，欢迎页、教程、首次启动对话框的结果提示多一个「更新示例内容」按钮，补齐缺的文件。没改过的旧说明连标签、颜色一起移到根目录；改过的原样保留，根目录另写一份新的；其余缺失文件重新写入，但被删文件留下的 sidecar 不动。已存在的文件永远不重写，用户改过的内容不会被覆盖。和创建一样，渲染层不能指定路径。
  **Update sample content**: earlier builds kept the two getting-started notes in a sub-folder of the sample library (`Getting started/`, `入门/`, …); the sample content now puts them at the root. When a sample library lacks files, the outcome shown by the welcome screen, the tutorial and the first-run dialog gains an Update sample content button that fills in what is missing. Untouched old notes are moved to the root together with their tags and colours; edited ones are left alone and a fresh copy is written at the root; other missing files are rewritten, while sidecars left behind by deleted files are kept. Existing files are never rewritten, so nothing the user edited is overwritten. As with creation, the renderer cannot name a path.

- **F1 打开教程，教程与上手清单进度同源**：任何地方按 F1 都直接打开「设置 › 教程」（设置已经停在别的分类时同样跳过去）；教程快速上手的四步现在跟着上手清单的进度走——完成的步骤换成绿色对勾并标「已完成」，第一个未完成的标「下一步」，两边读的是同一份状态，不再各说各话。
  **F1 opens the tutorial and it shares the checklist's progress**: F1 opens Settings › Tutorial from anywhere (also while Settings sits on another section), and the tutorial's four quick-start steps now follow the getting-started checklist — finished steps turn into green ticks marked Done and the first unfinished one is marked Next up, both read from the same state so the two never disagree.

### Changed

- 网格首次显示时按容器实际宽度直接排成多列，减少屏幕外的卡片。网格和属性栏同时需要同一张缩略图时会共用一次请求。
  The grid uses its measured width for the first layout and mounts fewer offscreen cards. The grid and properties tray now share requests for the same thumbnail.

- 浏览大目录时，列表和网格只在画廊或灯箱需要时生成媒体播放列表。少量多选复用路径索引，文件顺序与界面一致。
  Lists and grids build the media playlist only when the gallery or lightbox needs it. Small selections reuse the path index and preserve display order.
- 共享工作台和文件留言按需加载，面板加载失败时可单独重试。日历仅在使用年热力图或中文农历时加载相应依赖。渲染层构建复用多个视图的公共代码，并采用小尺寸页面图标。
  The shared workspace and file messages load on demand and can be retried independently. The calendar loads chart and lunar data only when those features are used. The renderer shares code across views and uses a smaller page icon.

### Fixed

- 旧版示例说明迁移中断后，应用重启并恢复位置权限时会核对文件和标签，安全清理已确认的旧名称。无法确认归属或发现后续修改时保留两端。
  After an interrupted sample guide migration, WhaleTag checks the files and tags once location permissions are restored on restart. It removes the old name only when ownership is verified and preserves both names if changes are detected.

- 补齐示例库时保留用户刚修改的标签和说明。迁移旧说明时，如果有文件被替换或目标标签保存失败，会保留旧文件及其标签。
  Sample updates preserve recent tag and description edits. Guide migration keeps the original file and tags if either file is replaced or the destination tags cannot be saved.

- 配置备份失败时保留旧备份。应用会拒绝重定向的配置路径，并在读写期间文件被替换时中止操作。集合回执只能由主进程写入。
  Failed profile backups leave the previous backup intact. WhaleTag rejects redirected storage paths and stops if a file is replaced during a read or save. Only the main process can write collection receipts.

- **标签同步队列保存失败**　磁盘空间不足或写入权限受限时，应用会保留待处理任务，定期尝试保存队列。退出前仍未保存时会提醒，可留在应用中或重试保存。自动补存不会再次移动、复制文件或写入标签。
  **Unsaved tag sync queue**　WhaleTag keeps pending tasks in memory and retries saving the queue when disk space or permissions are unavailable. If changes remain unsaved at exit, you can stay open or retry saving. Background saves leave files and tags untouched.

- 升级了翻译引擎和 Mermaid 使用的公式渲染库。语言包只从随应用发布的词典加载，并关闭了翻译资源的深度合并。
  Updated the translation engine and Mermaid’s math renderer. Language loading uses only bundled dictionaries and no longer merges translation resources recursively.
- 更新了 Mermaid 转换器、自动更新和本地 MCP 服务使用的传递依赖，修复运行时依赖审计报告的高危项。
  Updated transitive dependencies used by Mermaid conversion, the app updater and the local MCP service to resolve high-severity runtime audit findings.
- 示例库创建和更新会拒绝通过链接写入其他目录，并遵守只读位置设置。旧说明迁移前会检查两端的标签文件，避免文件与原有标签分离。
  Sample libraries respect read-only locations and reject redirected paths. Guide migration checks metadata at both ends before moving a note.
- 恢复配置时会检查数据结构。旧配置损坏时保留原副本并暂停保存。
  Profile recovery validates stored data before migration. A damaged legacy profile stays in place and saving pauses.
- 移动、重命名或复制完成后，如果标签或描述未同步，界面会提示检查目标位置，MCP 也会列出受影响的路径。
  When a move, rename or copy completes without syncing tags or descriptions, the app warns you to check the destination and MCP lists the affected paths.

- Windows 上，浏览图片后，缩略图解码缓存可能让其他应用无法立即覆盖保存原图。现在缩略图生成结束后会释放该缓存对原图的占用。
  On Windows, the thumbnail decoder could keep photos locked after browsing. Other apps can now overwrite the original image once thumbnail generation finishes.

- **文件移动与示例库** 跨卷移动会在清理前核对源和副本，遇到变更就停止。示例库创建或补齐失败时保留已有文件。
  **Moves and sample libraries** Cross-volume moves verify the source and copy before cleanup and stop if they detect changes. Creating or updating a sample library preserves existing files on failure.
- **配置恢复** 读取或解析失败、恢复超时时暂停保存，防止默认设置覆盖原文件。连续保存按顺序完成。
  **Settings recovery** Failed reads, invalid JSON and recovery timeouts pause saving to protect the original profile. Consecutive saves finish in order.
- **标签、搜索与上手清单** 拖入任务视图保留原有的其他标签。索引区分含空格的标签和多个标签，刷新目录时保留暂时读不到的标签，并区分路径大小写。取消或未能打开文件时，上手清单保持未完成。
  **Tags, search and onboarding** Task drops preserve unrelated tags. The index distinguishes multiword tags from separate tags, preserves temporarily unreadable tags and respects path case when refreshing folders. Cancelled and failed opens leave the checklist step incomplete.

## [0.9.0] - 2026-12-30

### Added

- **智能集合**：把任意一条保存搜索「固定为智能集合」，它会出现在侧栏的「智能集合」区，绑定一个位置，并连同搜索条件、视图与排序偏好一起持久保存，重启后仍在。打开集合即可浏览命中项：列表与画廊两种视图，按名称 / 类型 / 大小 / 修改时间对**全部结果**排序（文件夹在前），每页 300 条并可「继续加载」；「全选已加载项」/「全选已加载的媒体」只覆盖已加载且当前可见的条目；「定位原文件」会跳回文件所在位置，扩展编辑器里未保存的草稿不会丢。位置被移除或暂时无法访问时提示「重新关联位置」，也可以「删除集合」（原文件与标签保留）；尚未建立索引的位置会提示先在工具栏「构建索引」。普通保存搜索仍然跨位置可用；侧栏入口可以在设置里隐藏，已保存的集合会保留。集合只记录查询与显示偏好——不复制文件、不生成虚拟目录、不改写 `.whale` 元数据。
  **Smart collections**: pin any saved search as a smart collection and it appears in the sidebar's Smart collections section, bound to one location and persisting its query, view and sort preferences across restarts. Open a collection to browse its matches in list or gallery view, sort the **full result set** by name / type / size / modification time (folders first), page through 300 items at a time with Load more, and use Select all loaded items / Select all loaded media, which only cover loaded, currently visible entries; Locate original jumps back to the file's folder without discarding unsaved drafts in extension editors. When the location is removed or unavailable the collection offers Relink location, and Delete collection keeps the original files and tags; a location without an index asks you to build one from the toolbar first. Ordinary saved searches still work across locations, the sidebar entry can be hidden in settings while keeping saved collections, and a collection stores only its query and display preferences — no file copies, no virtual folders, no writes to `.whale` metadata.
- **可恢复的集合批量打标**：在智能集合结果里「批量打标」，同一个对话框既能「添加标签」也能「移除标签」（工作流阶段、评分、象限、日期和时间段每类只能添加一个）。只对本机可写的位置开放，共享位置只读。每个文件在写入前都重新核对身份并持有目录锁：同大小、同时间、同标签的替换件会被拒绝并提示先到原目录核对标签归属，其他进程正在写同一目录时提示稍后重试。进度以日志与回执落盘，应用被强行结束后下次启动自动核对——已写入的自动确认并更新索引，只有明确失败的项才留在「重试失败项」里，结果汇总为「已保存 N 项，失败 M 项」。
  **Recoverable bulk tagging from collections**: Edit tags from a smart collection's results in one dialog that both adds and removes tags (only one workflow stage, rating, quadrant, date or period can be added per category). It is limited to writable local locations; shared locations stay read-only. Every file is re-identified under a folder lock before anything is written: a replacement with the same size, time and tags is rejected with a prompt to check tag ownership in the original folder, and a folder another process is updating asks you to retry later. Progress is journaled with receipts, so after a forced quit the next start reconciles automatically — completed writes are confirmed and indexed, only explicit failures remain under Retry failed, and the summary reads Saved N · Failed M.
- **高级搜索分页**：命中不超过 300 条时显示精确的「N 个结果」；从 301 条起显示「已显示前 300 条结果，还有更多匹配项」并提供「继续加载」。结果按稳定顺序（文件夹优先、名称、行号）分页，用键盘可以从第 300 项一路走到第 10,000 项；翻页途中索引变化时旧页清空并提示「索引已变化，请刷新结果后继续」。MCP 搜索工具的返回形态与上限不变。
  **Paginated advanced search**: up to 300 hits show the exact result count; from 301 on, the header reads Showing the first 300 results and offers Load more. Pages come from a stable order (folders first, name, row id), so the keyboard can walk from item 300 all the way to item 10,000; when the index changes mid-way, stale pages are cleared with a prompt to refresh. The MCP search tools keep their array return shape and limits.
- **同名文件的来源列**：递归列表与搜索结果里，文件名下方显示相对父目录（直接子级显示 `.`），悬停与读屏器读出完整路径，同名文件不再难以区分。窄窗口（720 / 1024 / 1366 px）下工具条、选区计数、列头与列表不再横向溢出，行高 32 / 56 / 72 px 下「属性」入口与 End / Home 跳转后复用的行都带来源。
  **Origin column for same-name files**: recursive lists and search results show the relative parent folder under the file name (`.` for direct children), with the full path on hover and for screen readers, so same-name files are no longer indistinguishable. At 720 / 1024 / 1366 px the toolbar, selection count, column headers and list no longer overflow horizontally, and at 32 / 56 / 72 px row heights the properties affordance and rows reused after End / Home keep their origin.
- **临时回执维护**：设置 › 高级 › 「智能集合临时回执」›「核对文件」列出写入中断留下的临时文件，逐项「移入隔离区」「还原到原位置」，只有已核实来源的隔离文件才能「移到回收站」（移动失败不会改为永久删除）。可能仍在写入的、格式无法核实或无法确认所属操作的文件只展示、保留不动；上次移动中断的记录会要求选择一个位置保留。只检查本机配置目录，不改动标签或待核对记录。
  **Receipt maintenance**: Settings › Advanced › Smart collection receipt files › Review files lists temporary files left by interrupted writes and isolates or restores them one by one; only isolated files with a verified source can be moved to the trash, and a failed move never falls back to a permanent delete. Files that may still be written, cannot be verified or cannot be tied to an operation are listed but left untouched, and an interrupted move asks which location to keep. Only the local profile is inspected; tags and pending reviews are never touched.

### Changed

- **目录浏览更快**：目录快照与元数据改为流式返回，枚举移到独立的工作线程；Windows 上由随构建编译的原生模块批量读取文件属性（缺少编译环境时回退到通用读取器，功能不变）。已校验的目录数据会被复用，文件列表只渲染可见行，缩略图按可见度排队，可选的启动工作延后执行；文件变化时丢弃过期的搜索并刷新递归视图。
  **Faster directory browsing**: directory snapshots and metadata stream in and enumeration moved to a worker thread; on Windows a native module compiled with the build reads file attributes in batches (without a toolchain it falls back to the portable reader with no functional change). Validated directory data is reused, file lists render only visible rows, thumbnails are queued by visibility and optional startup work is deferred; file changes discard stale searches and refresh recursive views.

### Fixed

- **画廊选区与批量操作一致**：画廊里 Shift 连选两张图片后从属性托盘打标，之前会把被过滤掉的隐藏文本文件一并写入（选中 2 项却写了 3 项）；现在画廊选区按媒体顺序计算，批量命令忽略隐藏文档。
  **Gallery selection matches bulk actions**: Shift-selecting two images in the gallery and tagging from the properties tray used to write the hidden text file as well (two selected, three written); gallery selection now follows media order and bulk commands ignore hidden documents.
- **多进程同时写同一目录不再丢更新**：两个独立进程对同一目录交替写标签，之前 10 轮里有 9 轮双方都报「成功」却只剩一方的更新，另有 1 轮临时文件 rename 报 ENOENT；现在 `.whale` 元数据的「重读 → 合并 → 提交」全程持有跨进程目录锁（清空、恢复、迁移与移动走同一把锁），原子写盘只清理自己实例失败留下的临时文件。6 个进程 × 40 轮共 240 次写入全部读回。
  **Concurrent writers no longer lose sidecar updates**: two independent processes tagging the same folder used to report success on both sides in 9 of 10 rounds while only one side's update survived, plus one round failing with ENOENT on the temporary-file rename; the re-read → merge → commit of `.whale` metadata now holds a cross-process folder lock (shared by clear, restore, migrate and move), and atomic writes only clean up temporary files left by their own failed instance. Six processes × 40 rounds, 240 writes in total, all read back.
- **改名后的标签归属**：给文件打标、在应用外改名、再新建一个同名文件，新文件不再带着旧标签出现。有身份记录且能在同一目录找到原件时，提示确认标签归属，只有改名后的原件保留标签，没有证据时不做猜测；两次并发确认只有一方提交，另一方收到冲突提示。
  **Tag ownership after external renames**: tag a file, rename it outside the app and create a new file with the old name — the new file no longer shows the old tags. When an identity record exists and the original is found in the same folder, you are asked to confirm ownership and only the renamed original keeps the tags; without evidence nothing is guessed, and of two concurrent confirmations only one commits while the other gets a conflict.
