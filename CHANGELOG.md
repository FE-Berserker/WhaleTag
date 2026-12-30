# Changelog

All notable changes to this project will be documented in this file.
本项目所有重要变更均记录于此文件。

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),并遵循[语义化版本](https://semver.org/spec/v2.0.0.html)。

Only the unreleased work and the current minor series (0.9.x) are kept here. Releases up to **0.8.7** live in [CHANGELOG-archive.md](CHANGELOG-archive.md); when a minor series is superseded, its sections move there unchanged.
这里只保留未发布的改动与当前次版本系列（0.9.x）。截至 **0.8.7** 的版本记录在 [CHANGELOG-archive.md](CHANGELOG-archive.md)；次版本系列被取代后，各段原样移过去。

## [Unreleased]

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
