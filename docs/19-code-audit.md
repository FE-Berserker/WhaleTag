← 返回 [plan.md](../plan.md)

# 19 · 代码质量审计与改进清单

> **2026-07-28** 起的代码质量审计追踪清单（plan.md §F「不做未来计划」的**经确认例外**，同 [docs/15](./15-perf-audit.md) / [docs/16](./16-cross-platform.md)）。
>
> **形态**：每轮结束后只留 1–2 行结论——「修了什么 + 关键坑」；逐条证据（文件行号、测试断言、基线数字）留在共置测试与 git 历史里，不再回填过程细节。历史轮次的测试计数是当时口径，当前门禁以 `npm test` 输出为准。
>
> **范围与边界**：本篇聚焦**正确性 bug + 测试缺口 + 类型/可维护性**；**不重复** [docs/09](./09-known-issues.md)（已知坑主档）、[docs/13](./13-security.md)（安全模型）、[docs/15](./15-perf-audit.md)（性能）、[docs/16](./16-cross-platform.md)（跨平台）。评估后**不做**的项集中在文末「已接受的取舍」。

---

## 🔴 P0 — 真实正确性 bug

### P0-1. redux-persist 落盘跳过 `datasync` ✅
`persist-storage.ts` 的 `persistWrite` 曾手写 `writeFile`+`rename`，缺 `datasync` 与唯一 tmp 名；改调 `atomicWriteText`，删掉 dead 的 `tmpPathForKey`。

### P0-2. 扩展场景恢复与 dirty 保护 ✅（2026-11-22）
Excalidraw 首份内容改走 `initialData` Promise，避免初始化空场景覆盖；非空 JSON 先验证场景形状，拒绝上游 total restore 的 fail-open；恢复失败标记 fatal、阻断扩展/宿主 Save 并提供 Retry，失败时关闭保存立即失败，重试清旧 revision/自写回读快照，成功恢复强制 dirty 对账。`editState` 的关闭/监听/LRU 读取统一为 `tabId`，不再跳确认、覆盖未保存编辑或误淘汰 dirty 标签。真实 Excalidraw/Mermaid 与脏标签 GUI 冒烟作回归门。

---

## 🔴 P1 — 高优先级

### P1-1. 文件写操作契约与回归网 ✅
`fs-write.ts` 确立「失败必 reject」契约；IPC rig 覆盖 rename 越界、目标已存在不覆盖、源缺失必 reject、mkdir；读侧补 `allowedRoots` 守卫。

### P1-2. 日期标签迁移的幂等与隔离 ✅
`migrate-date-tags.ts` 覆盖纯函数变换、备份幂等、坏 JSON 不覆写、startup once-guard；`migrateIfPresent` 只把 ENOENT 视为「不存在」，其它错误进 `errors`。

### P1-3. 目录锁语义 ✅
`dir-lock.ts` 同 key 串行（高水位 1）、不同 key 并行、reject 隔离、返回值/拒绝正确传播、长链保序。

### P1-4. shell 引号对抗输入 ✅
`shell-quote.test.ts` 覆盖 POSIX 元字符、CJK、NUL、单引号 close-reopen；Windows `%VAR%` 加引号但 `%` 原样。

### P1-5. 读入口边界、原子写与 worker 失败 ✅
缩略图目录入口、六个索引/全文读入口、`ext:listRevisions` 补 `allowedRoots`；原生选择器只写目标 `.whale/`；原子写 stale tmp 只匹配 `.<pid>.<counter>.tmp`；`createTextFile` 用 `flag:'wx'`；重建期变更置 dirty；worker `postMessage` 失败 reject 并清 pending。

### P1-6. sidecar 损坏的显式恢复 ✅
detailed read 上报 corrupt/unreadable，用户确认后按 SHA-256 + `allowedRoots` + 目录锁：排他备份原字节 → 合并 legacy → 原子写；冲突/非损坏/失败一律不覆盖。

### P1-7. MCP 与自动更新回归网 ✅
端点精确 `/mcp`、`/mcp/`；未知会话 404；体 4 MiB 超限 413；会话 `lastSeen` + `unref()` sweeper（30 min）；`mcp-server` 监听成功才发布 core、停止先 `close()` 再 `closeAllConnections()`；`normalizeMcpConfig()` 归一坏配置；`downloadUpdate()` in-flight 共享、`quitAndInstall()` try/catch。

### P1-8. 工具面守卫 ✅
`renameEntry`/`moveEntry`/`copyEntry` 改 `withLock(目标目录)` 包「检查+写入」且 `cp{force:false,errorOnExist}`；`isConfiguredRoot`/`assertNotLocationRoot`；只读两道闸（审批返回后再查）；`whale_read_text` 先 `stat` 限 16 MiB；批量全失败带 `isError`；字节数用 `Buffer.byteLength`。

### P1-9. 读-改-写不再把「读失败」当空 ✅
`folder-meta`/`tag-library` 改用 `readJsonForMerge`（损坏隔离为 `.corrupt-<ts>`）；legacy 只删解析成功的路径，坏文件改名；`persistDelete` 非 ENOENT 重新抛出；watcher 失败置 dirty 并按 1.5s 起翻倍到 60s 退避重试。

### P1-10. 渲染层 15 处失败不可见 ✅
新增 `errorMessage()`、`app-notice.ts` + `AppNoticeHost`；打标、搜索、DirectoryTree（`childrenError` + 错误行 + Retry）、McpSection、RevisionHistoryDialog、AddLocationDialog、SettingsDialog、ExtensionContextProvider、TitleBar、Sidebar、Root 全部接错误态；行展开规则抽 `directory-tree-rows.ts` 便于单测。

### P1-11. 审批 FIFO、退出顺序与打包 ✅
审批改 FIFO（`MAX_PENDING_APPROVALS = 8`，超限 fail-closed）；`before-quit` 等 `shutdownMcpServer()`（2s）；新增 `commonParentDir` 修跨目录打包；删除后的 sidecar/thumbnail/scan-cache 与修订清理失败改 `warn`。

### P1-12. 全文索引读失败不删行 ✅
`skipped` + 纯函数 `selectRemoved(prior, seen, skipped)`（`a/b` 覆盖 `a/b/c` 但不覆盖 `a/bc`；根不可读则一条不删）；`readCappedText()`/`extractTextDetailed()` 区分空文件与读失败；PDF 上限 128 MiB。

### P1-13. Linux per-dir watcher ✅
`rename` 时 `attachDirTree`/`detachTree`；事件路径换算；Windows 删目录回调绝对路径（含 `\\?\C:\...`）；`.whale`/`node_modules`/`.git` 不下降；`MAX_DIR_WATCHERS = 4096`；测试用 `_startWatchForcedPerDirForTest` 强制该路径。

### P1-14. Linux 桌面 fallback ✅
`linuxTerminalCandidates`（`$TERMINAL` → `x-terminal-emulator` → gnome-terminal/konsole/xfce4-terminal/tilix/kitty/alacritty → xterm，必须等 `spawn`）；reveal 走 D-Bus `ShowItems` → nautilus/dolphin `--select` → `xdg-open`；`zip` 缺失时退 `python3` + `zipfile`。

### P1-15. 崩溃守卫 ✅
`render-process-gone` 在 60s 窗口内自动 reload ≤2 次、用尽弹 Restart/Quit；`uncaughtException` → `handleFatalError`（log → append `<userData>/crash.log` → `showErrorBox` → `app.exit(1)`，三步各自 try/catch）。

### P1-16. 渲染层启动守卫 ✅
`index.tsx` 在 `createRoot` 前装 `error`/`unhandledrejection` 监听 + 15s 看门狗，未就绪时盖纯 DOM 恢复层；`reportRendererError` → `sanitizeErrorDetail`（去控制字符、上限 4000）；限流 20 次/分；`ErrorBoundary.componentDidCatch` 也上报。

### P1-17. MCP bearer token 明文落盘 ✅
`mcp-config.ts` 增 `tokenStorage`/`tokenEncrypted`，有密钥库时 `safeStorage.encryptString` 加密后 base64 落盘；无密钥库回退明文（标 `plain`）、密文解不开先退回同文件明文、两者都无才重发 token；旧明文下次写入自动迁移。Linux 无 keyring 时 `basic_text` 只有混淆强度（[docs/13](./13-security.md)）。

### P1-18. MCP 审批弹窗「乐观移除」✅
`mcpResolveApproval` 返回 `{ ok, settled }`，只有 `settled` 才关弹窗；IPC 失败保留弹窗 + 提示 + 重新拉取待办；在途禁用两个按钮；每秒显示「剩余 N 秒」，与主进程 60s 自动拒绝对齐。

### P1-19. 目录枚举越界 ✅
`fs:listDirectory`、`fs:listDirectoryRecursive`、`folderMeta:read` 补 `assertWithinAllowedRoot`；删除死 API `fs:pathExists`；`waitForAllowedRoots()` 在无 in-flight 注册时先让出微任务，目录树与内容 provider 列目录前 `await`；`sidecar:readMany*` 保留例外（无法枚举目录）。

### P1-20. 位置边界可被渲染层「自我登记」绕过 ✅
新增 `known-roots.ts`（记录存 `<userData>/known-roots.json`，在位置边界之外）；`fs:setAllowedRoots` 只放行记录里的目录，未知目录 `warn` 后丢弃；首次推送做一次性 seed（**空的也关闭窗口**），记录损坏或被目录占用时改名 `.corrupt-<ts>` 后重 seed。首装/升级那一次推送仍属 TOFU（[docs/13 §2](./13-security.md)）。

### P1-21. MCP「放行」路径与 9 个工具端到端 ✅
`mcp-http.test.ts` 新增 tool surface 组：`bindApprovalTransport` 自动放行 + 真实审批队列，逐工具断言副作用（列目录 / 元数据回读 / 描述覆盖 / 创建目录与文本文件 / 复制 / 移动 / 删除 / 打包）；electron stub 的 `shell` 补 `trashItem`。依赖 `utilityProcess` 的 5 个索引类工具仍只有只读拒绝用例。

### P1-22. 侧车读失败 → 索引把标签整批擦掉 ✅
`IndexEntry` 增 `tagsUnreadable` 标记 partial 视图；`ingestFiles` 用 `CASE WHEN @keep_tags THEN files.tags ELSE excluded.tags END` 保留库内标签，且该标记行不做「签名未变就跳过」；下一轮读成功时正常清空。

### P1-23. 全仓六通道复核 ✅
条件式 hook 三处（CalendarView / DirectoryTree / GalleryCell）上移、`.eslintrc.js` 启用 `react-hooks`；`fs:move`/`fs:copy` 补目的端校验、`importExternal` 的 `cp` 补 `force:false`；indexer 根 ENOENT 记为 `unreadable`；sidecar 跨目录改「先写目标、内容未变才删源」；shell 模板改主进程一次性授权；依赖补丁 + JSON-RPC batch 32 上限 + 15 个 i18n key + 去掉未声明的 `glob` 依赖。评估不改：smart-tags 的裸 4/6 位数字（见 [docs/03 §12](./03-tagging.md)）。

### P1-24. P2 数据正确性批 ✅
`index:build`/`fulltext:build` 按 root 串行、遍历用 `lstat`（符号链接目录不下降，避免 Windows junction 回环把 `complete` 永久锁死）；watcher 500 条/批由「截断丢弃」改为「下一 tick 续 drain」+ 5s 最大等待；清空失败写显式空文档、legacy `rm` 失败改改名 `.migrated-<stamp>`；修订改 `Buffer` + `atomicWriteBytes`（utf8 读 GBK 会写回 U+FFFD）；协议加类型白名单、heic wasm 15s 超时、drop-xml 双重转义、drawio 并发串行、html-viewer 剥 `@import`/`url()`；`insertFulltext` 同事务先删后插（FTS5 无 UNIQUE）。

### P1-25. 门禁硬化 ✅
`strict` 从 112 错收到 0（先修 helper 的可空 ref，再按错误类型逐条收窄）；`scripts/**/*.ts` 纳入 tsc；lint 加 `--max-warnings 0`、清 29 条 `exhaustive-deps` 与 88 条针对已关闭规则的死抑制指令。`no-explicit-any` 仍关闭（现存 `as any` 非测试代码 6 处、测试 21 处，留专项），`no-console` 由 P1-26 以「只允许 warn/error + 单一入口」启用。

### P1-26. 安全收尾：权限全拒 + 敏感文件 0600 + 日志单一入口 ✅
`configurePermissions()` 的请求/检查 handler 一律 `false`；`AtomicWriteOptions.mode` + MCP 配置与 crash.log 用 `0600`、`sanitizeErrorDetail` 把 home 前缀换成 `~`；新增 `log.ts`（唯一 `eslint-disable no-console`）承接 9 处 `console.log/info/debug`，`scripts/**` 用 override 关闭。复核后不改：目录缩略图/背景源图可在位置外（只读源、只写目标 `.whale/`）、CSP `img-src` 保留 `http(s)`（[docs/13 §12](./13-security.md)）。

### P1-27. 正确性、资源边界与发布门禁 ✅
拖拽在 drag-start 读当前选择；批量 move/delete 聚合并只刷新一次、只清成功项选择，Gallery 多目标走 `saveMany`；编辑器保存带 revision、readOnly 不再重灌旧内容；全文首建每 100 条批写、失败批回滚、PDF 全局 2 路且异常 destroy 有 1s 有界等待；权限收窄为主界面/json-viewer 剪贴板与 image-viewer fullscreen 白名单；新增 Windows CI 与手动 fresh packaged-smoke。

### P1-28. 资源边界、依赖一致性与 GUI 冒烟 ✅
PowerShell/zip/python3 统一 120s + SIGKILL + 1 MiB 输出，归档先写 staging 再 rename；目录背景的 sharp 读取/编码纳入 4 路信号量；`echarts-wordcloud` 与 ECharts 5.6 对齐；新增 `packaged-gui-smoke.js`（Add Location → Copy Path → Image fullscreen → Text Ctrl+S）；通用整读边界记 [docs/02 §6](./02-file-io.md)。

### P1-29. 依赖安全审计 ✅
直接依赖补丁 + 不带 `--force` 的 18 个传递包升级；完整 `npm audit` 49 → 27 项（0 critical / 17 high），`--omit=dev` 20 → 12。剩余节点只在 Excalidraw/Mermaid 固定传递链与 ECharts 5，理由记 [docs/13 §13](./13-security.md)。

### P1-30. 扩展关闭边界、Lightbox 清理与崩溃日志上界 ✅
扩展多标签在取消关闭/保存失败后恢复此前活动标签、只同步所属 location 的 readOnly、保存失败提示；`media-pan.ts` 返回幂等 disposer（旧 disposer 不能误删新手势）；crash.log 超 1 MiB 轮换为唯一 `crash.log.1`（Windows 先移除旧备份再 rename）；删掉无引用的 png-to-ico/png2icns。

### P1-31. 保存最终一致性与 Draw.io 离线闭环 ✅
ExtensionHost 单点通知写异常、动态 readOnly、15s 无响应、并发保存与 stale ack；Draw.io 只剔无引用资源（138 文件 / 3.0 MB）、patch `PreConfig.js` 修复 viewer/base 被重置为 null 后回退公网 CDN；smoke 清理异常不覆盖原错误，剪贴板只对空或单独 `text/plain` 执行 Copy Path。

### P1-32. 全文提取调度与同目录加载合并 ✅
`buildFulltextIndex` 的非 PDF 提取走 worker 级 `Semaphore(8)`，消除各目录 8 路 walk 的递归叠乘，PDF 仍走 2 路专用闸；thumbnail 以 target path 合并未 settle 的同目录加载，settle 后清 Map、失败传播给全部等待方且下次可重试。

### P1-33. 可复现性能基线与参数停止条件 ✅
新增 `bench-performance.js` / `bench-fulltext-phases.js` / `bench-fulltext-batches.js` / `bench-stats.js`（真实 utilityProcess + renderer→preload IPC）；1000×4KiB cold 1235.5ms / no-op 11.9ms / 1% 增量 21.7ms / 查询 0.57ms，24 目录缩略图 cold 152.7ms / warm 4.3ms；结果不支持扩大驻留，保留生产参数（[docs/15](./15-perf-audit.md)）。

### P1-34. 批量刷新去重与 Draw.io 保存验收 ✅
`IOActionOptions` 分离 `refresh` 与 `treeRefresh`：批量 move/delete 抑制逐项刷新，批后只对成功项的源 parentDir 与移动目标去重刷新；packaged smoke 点真实宿主 Save 后由 Node 轮询磁盘，验证新 label 存在、旧 label 消失、XML 改变且 mtime 不倒退。

### P1-35. 批量失败反馈与自动化可靠性 ✅
`composeBatchNotice` 统一全成功/部分失败/全失败文案（前 3 条 + 五语言 `andMoreFailures`），完整错误数组留给 `console.error`，批量删除带真实成功 count；`refreshTree` 改必填；benchmark 严格拒绝未知参数与缺值、失败也写带时间戳的报告；多目标 sidecar 写改 `allSettled` 后统一刷新并携带 `errors`。

### P1-36. Excalidraw/Mermaid 真实验收与依赖窄覆盖 ✅
新增 `packaged-excalidraw-smoke.js`（canvas 非空像素 → 绑定文本 → 宿主 Save 与磁盘 version/mtime 读回 → 最小 Mermaid flowchart 的 lazy preview 与二次 Save）；只为 chevrotain 的三条依赖边补 `lodash-es 4.18.1` 等最小覆盖，`npm audit` 27 → 21（production 12 → 6），残余风险记 [docs/13](./13-security.md)。

### P1-37. 第 37 轮：五个高收益修复 ✅
关窗 flush 补 `try/finally`（一次写盘失败不再等于每次关窗被 8s `closeFallback` 强杀）；新增 `addMonthsClamped` 修日历翻月跳月（`Date#setMonth` 溢出让 1/31「下个月」跳到 3/3）；Mapique 选区锚点由**下标**改**路径**（tray 重排后 `tray[i].path` 抛 TypeError 崩视图）；`indexStatus` 增 `exists`（db 文件存在即真）替代 `ready = count > 0` 作增量闸门，全文侧加 `meta.fulltext_initialized` 标记；`importExternal` 的 sidecar/缩略图同步空 catch 改 `console.warn`。

### P1-38. 修订恢复可回退 / 单实例锁 / 位置根守卫 ✅
`restoreRevision` 覆盖前先 `backupRevision`（失败即拒绝恢复），对话框加 `danger` 二次确认并显示所选版本时间；`app.requestSingleInstanceLock()` 拿不到锁即 `quit()` 且不注册 `bootstrap`，`second-instance` 只 `restore/show/focus`（否则第二个实例重复注册 IPC、并发写 index.db/wsd.json、抢 MCP 端口）；新增 `assertNotLocationRoot` 接入 delete/rename/move/copy 与 `sidecar:write`（根的 sidecar 会落到 `dirname(root)/.whale/`），`zipDirectory` 保留「打包根」豁免。

### P1-39. 位置只读下推主进程 ✅
`allowed-roots.ts` 增 `readOnlyRoots`/`setReadOnlyRoots`/`isReadOnlyPath`/`assertWritable`，`fs:setAllowedRoots` 收第二参（只接受已认可 root 的子集）；`assertWritable` 接入 fs-write（含 zipEntries、importExternal 目的目录）、meta、extensions、sidecar 的全部写入口，MCP 走同一批函数；`migrateLegacySidecars` 在只读位置直接返回 legacy 标签、不写盘也不改名——此前「只打开看一眼」就会触发迁移写盘。

### P1-40. P1-B 功能缺陷批次 ✅
DirectoryTree 的 `ctxMenu` 增 `isDirectory`（文件行不再出现「新建文件夹/新建文件/打包」，「打开」改走 `openEntryInTab`）；`ingestFiles` 接受 `{complete:false, unreadable}`，只冻结不可读子树、其余照删（此前一个永久 EPERM 目录让删除 pass 永远跳过）；`editState` 键改 `makeTabId(filePath, extensionId)`（同一文件两个扩展不再互清 dirty）；macOS 开终端等真实 `exit` 并带 stderr（Windows `/k` 仍只等 spawn）；新增 `app:update-set-auto-check` 下发；text-editor 同路径外部刷新也重建 undo 历史；html-viewer 关图时剥行内 `style` 的远程引用；FileList 加 `listRef`/`gridRef` 让键盘焦点自动滚动。复核为误报：Gantt 拖拽阈值双计数（两个监听器都按绝对位移、且状态互斥）——**2026-11-24 第 44 轮更正：属实**，dragging 监听器的基准是 pending 监听器已经位移过的 `lastPeriodRef`，见 P1-44。

### P1-41. P2 批次（24 条）✅
缩略图渲染层缓存加 `THUMB_CACHE_LIMIT = 800`、ffmpeg 加 10s SIGKILL、复用判据改 `{mtimeMs,size}`；生产构建隐藏 reload/DevTools、bootstrap 失败弹 `showErrorBox`；whale-file 改先 `await fsp.stat`；`shell:openTrash`/`drag:startFile` 错误不再吞；`whale_list_directory` 加 `limit`；`run-tests.cjs` 加 30 分钟上限；`recent` 按 `(path, locationId)` 去重且只记当前 location 下目录；`dateTagDayKey` 认 `week-YYYYMMDD`；扩展 `case 'error'` 走 `notifyApp` 并对 5 条消息补 payload 形状守卫；sidecar 读失败报 `unreadable` issue；新增 `TAG_COLOR_CLEARED` 修「清色被立刻重新染色」；全文索引路径校验绝对路径与重复；Mapique `FitBounds` 比对坐标集合。暂缓：win32 打包入口不走 `commonParentDir`。

### P1-42. P3 批次（6 条）✅
`atomic-write` 的并发键先 `realpath` 再折叠（符号链接/8.3 短名的两条队列会各自 rename 同一 inode）；`restoreRevision` 保留 POSIX `mode`（tmp+rename 会把 `0600` 悄悄放宽）；MCP 会话上限 32、新建前按 `lastSeen` 驱逐最久未用；`SortableHeader` 提到模块作用域（组件体内定义每帧产生新身份）；Mapique 用未过滤 tray 回查路径，被筛选隐藏的 marker 仍可点选；html-viewer 用户 CSS 按 `cssRules` 作用域到 `#content`（`html`/`body`/`:root` 映射，`@media`/`@supports` 递归）。

### P1-43. 无障碍、主题健壮性与选择计数（2026-11）✅
主题：新增 `theme/mode.ts` 的 `isThemeMode` 做唯一校验（只认 11 个自身键，`__proto__` / `constructor` 不算合法），`useResolvedTheme` 对损坏值回落 `{light, whale}`、`migrateAppearance` 归一成 `light` 且只在非法时分配；13 套预设的浅色主色与次要文字压暗到 WCAG AA（`primary` / `textSecondary` 对两个背景均 ≥4.5:1，focus outline 取 `primary` ≥3:1，`presets.test.ts` 逐变体断言）；`ThemeQuickToggle` 切回经典模式显式重置 `whale`。交互：选择计数拆成可见批量目标 + 被筛选隐藏（`SelectionSummary` + 五语言 `nSelectedHidden`，隐藏项永不进批量命令）；PropertiesTray 分隔条补 `role=separator` / `aria-value*` 与 `←`/`→` ±10 px 键盘拖宽；IME 组合期 Enter 语义统一由 `ime-guard.ts` 早退（7 处调用点）；设置页去掉恒显 "Enabled" 文案、快捷键搜索框补名字与主题色 focus ring；图标按钮补 `aria-label`，"新建图表 / 在文件管理器中显示"与重命名失败改走 notice 通道；`html lang` 与绝对日期跟随 `i18n.language`。

### P1-44. 全仓并行复审第 44 轮（2026-11-24）✅
检索：`advancedQuery` 短文本分支把 `ESCAPE` 写成双引号标识符（`SQLITE_DQS=0` 下 1–2 字符查询必然抛 `no such column`）；`fulltext_fts` 的 unicode61 分词把连续 CJK 当作一个词，句中短语永远搜不到——含 CJK 的查询补 `content LIKE` 子串扫描并与 MATCH 结果合并去重、放开两字查询（trigram 方案需重建全部索引且索引体积 3.5×，取舍见 [docs/04](./04-search-index.md) §9）；索引抽取与查看器共用 `text-decode.ts`，GBK / Shift-JIS / CP1252 文本按显示内容建索引。交互：Shift 范围选择改按路径记锚点（锚点被筛掉时退化为普通点击，此前越界抛错并留下半应用的选区）；灯箱或对话框打开时列表快捷键暂停、灯箱自身的方向 / 缩放键不再漏到列表（`←` 曾在灯箱后面切目录）；拖放导入取当前视图模式（`useDrop` 闭包过期，任务视角丢的文件拿不到周期标签）；Gantt 拖拽跨过阈值的首段位移被记两次（周 / 月视图下日期偏移）、右缘拉伸多出一天；设置搜索框里的 Escape 直接关掉整个对话框；drawio 对同路径的新内容不重载（外部修改 / 修订恢复后，下一次保存把旧图写回去）；text-editor 保存把 CRLF 改写成 LF 并丢掉 UTF-8 BOM（主进程现按原字节格式回写 BOM / UTF-16）、干净缓冲区同路径重载后误报「保存已过期」。

### P1-45. 边界加固：词法闸门与只读位置（2026-11-24）✅
新增 `assertLexicallyWithinAllowedRoot`：先做纯 `path.resolve` + 前缀判断再 `realpath`，位置之外的路径（含会触发 SMB / NTLM 认证的 UNC 路径）不再被触碰；`shell:revealPath` / `revealAndSelect` 此前零校验，现已补上（[docs/13](./13-security.md) §2）。只读位置不再被数据迁移写入：日期标签迁移跳过只读根、不写标记文件、不重建离线或已删除的根目录，经纬度迁移只做内存换算。同批：rename / move / copy 的自身子树守卫（MCP 的 move / copy 同受限）、zip 源名 `-` 前缀的 `./` 转义、MCP 审批文本的控制字符 / 双向覆盖字符归一化、`canonicalPathKey` 统一目录锁与原子写的键（junction / 符号链接别名不再开出第二条写队列）。

### P1-46. 第 46 轮全仓审阅：审批前不碰 UNC、无回收站卷上的删除、`.whale` 闸门、打包竞态（2026-12-16）✅
**主进程写入边界**：`whale_add_location` 的顺序是 `ensureWritable → realpath → stat → approve`，agent 给的 UNC / WebDAV / 设备路径会在用户看到审批框之前就触发 SMB 认证（NetNTLMv2 可被收集），失败时 `e.message` 原样回给客户端还能当内网探针——现在 `realpath` 之前就拒绝 `\\`、`//`、`\\?\`、`\\.\` 前缀（[mcp-tools.ts](../src/main/mcp/mcp-tools.ts)），错误文本经 `sanitizeErrorDetail` 脱敏。`deletePath` 在没有 Recycle Bin 的卷（Windows 网络共享、U 盘 / 可移动盘、光盘；`shell.trashItem` 在那里**不报错、永久删除并 resolve**）上改为先抛 `TRASH_UNAVAILABLE`（[trash.ts](../src/shared/trash.ts)），任何东西都不碰：卷类型由新模块 [trash-support.ts](../src/main/services/trash-support.ts) 用一次 CIM 查询（`Win32_LogicalDisk.DeviceType` 2 / 4 / 5 拒绝，3 / 6 放行；0 / 1 与查询失败一律**放行且不缓存**——查询失败若当成「没有回收站」，那台机器上的每次删除都会变成真删），按盘符缓存，UNC 直接拒绝，非 Windows 恒为 `true`。渲染层删除确认改为先问新 IPC `fs:trashAvailable`（[ipc/fs-write.ts](../src/main/ipc/fs-write.ts)）：没有回收站时直接弹「永久删除」确认（`confirmDeleteTrashUnavailable` / `confirmDeleteManyNoTrash`，5 语言），不再先承诺「移到回收站」再失败；侧栏目录树（[DirectoryTree.tsx](../src/renderer/components/DirectoryTree.tsx)）、列表批量删除（[useListCommands.ts](../src/renderer/hooks/useListCommands.ts)）与看板（[KanbanView.tsx](../src/renderer/components/KanbanView.tsx)）三处同一口径；MCP 的 `whale_delete_files` 把该拒绝作为错误回给客户端。

**`.whale` 闸门下沉到 services 层**：[fs-write.ts](../src/main/services/fs-write.ts) 的 `assertNotMetaDirPath` 在 delete / rename / move / copy / import 的**源与目标两端**做词法检查（`hasMetaDirSegment`）。此前只有 IPC 层拦渲染层：MCP 可以把文件搬进 `<root>\.whale\`（列表、搜索、LAN 都不显示，同名 `index.db` 还会翻转 `fileIndexExists`），删除或改名 `.whale` 本身会让整目录标签与修订备份的唯一副本一起消失。`whale_add_location` 同样拒绝 sidecar 目录。

**打包 / 移动**：`zipEntries` 的「目标已存在」检查此前在 `withLock` 之外——打包最长 120 s，期间用户创建的同名文件会被发布时的 `rename` 静默替换；检查移入锁内，发布改为 `COPYFILE_EXCL`（`ArchiveNameTakenError`）。`renameEntry` 补 `assertNotLocationRoot(newPath)`（与 `moveEntry` 对齐）。跨盘移动的三处 `fsp.cp` 加 `verbatimSymlinks: true`，树内相对链接不再变成指向旧树的绝对路径。

**渲染层 / 扩展**：html-viewer 默认不加载远程图片（新模块 [remote-images.ts](../src/extensions/html-viewer/remote-images.ts)：关着时网络 `<img>` 换成写主机名的占位块、CSS 远程引用剥掉；工具栏「远程图片: 关 / 开」持久化，默认关）——见 [docs/07](./07-extensions.md)。透视视图（日历 / 甘特 / 看板 / Mapique / 知识图谱 / 矩阵）各自包一层 [PerspectiveErrorBoundary](../src/renderer/components/file-list/PerspectiveErrorBoundary.tsx)（带「返回列表」），此前只有扩展面板有局部边界，任一视图渲染抛错整个应用退到根边界。ExtensionHost 的保存回执从单槽改为等待队列（`saveWaitersRef`）：并发 `requestSave` 每个调用方都收到回执，卸载时统一 settle 并清定时器，此前先到的调用方等满 15 s 被判失败（实际已保存）。text-editor 的 `Extension` 改为 type-only import（prosemirror-state 只导出这个类型，原写法把它当值导入，只是从未在运行时取用）。

**验证**：`npm run lint` 0 warning、`npm run type-check` 通过、`npm test` exit 0 —— `tests 2882 / suites 668 / pass 2878 / fail 0 / skipped 4`（78.3 s；审阅基线 2839 / 656 → 本轮 +43 用例 / +12 suite，多出的 1 个 skip 是 trash-support 的非 Windows 分支）：新增 trash-support.test.ts（卷类型语义、失败 / 未知不缓存、UNC 不查询）、remote-images.test.ts（占位块、CSS 剥离、本地图片不受影响、往返切换）、PerspectiveErrorBoundary.test.tsx，以及 fs-write / ipc / mcp-http / DirectoryTree / ExtensionHost 的回归用例。

---

## 🟡 P2 — 类型逃逸

### P2-1. ECharts 回调集群 ✅
`folderviz.ts` 定义 `EChartsFolderVizNode` 并被三个 `toECharts*` 透传；FolderVizView 走该类型并顺带修掉 `echartsData.size`→`value` 的真 bug（`any` 下拿不到 rootSize）；TagCloudView 补 wordCloud/heatmap 两套 param 类型；CalendarView 用 formatter union。共消除约 26 处生产 `any`。

### P2-2. `DirectoryTree.tsx` 节点类型逃逸 ✅
定义 `TreeFolderNode`/`TreeFileNode`/`TreeNode` 判别联合，`nodes`/`renderFolder`/`renderFile` 全类型化、去掉 3 个 eslint-disable；仅 react-window v2 的 `rowProps` 保留一处 `as any`（库类型 `ExcludeForbiddenKeys` 反向要求 index/style）。

> **类型现状**：`src/shared`、`src/main/ipc`、`allowed-roots.ts`、`shell-quote.ts` 严密；主进程生产代码零 `: any`；`as unknown as` 集中在 worker 消息与 canvas 互操作边界（主进程另有 `auto-update.ts` / `desktop-linux.ts` / `thumbnail.ts` 各 1 处），范围窄且不暴露不可信输入。全仓零 `@ts-ignore` / `@ts-nocheck`。

### P2-3. 第 44 轮 P2 批次（2026-11-24）✅
目录缩略图跳过损坏的候选文件（最多 8 个，全部失败的目录记 30 s，[docs/06](./06-thumbnails.md) §2）；失败重建的退避期间新到的变更不再把退避重置回 1.5 s（[docs/04](./04-search-index.md) §10）；Mapique 的 sidecar 查找改按路径、年视图热力图补足第 54 周、知识图谱拖动不再重跑力导向布局（[docs/05](./05-perspectives.md)）；HEIC 查看器释放全部解码图像、html-viewer 不再沿用上一份样式表并把文档相对链接解析成 `file://`（[docs/07](./07-extensions.md)）；`closeIndexDb` 失败不再静默。评估后**不做**：`thumbnail:setFolderThumbnail` / `setFolderBackground` 的 `sourcePath` 位于位置外（见文末取舍表）。

### P2-4. `no-explicit-any` 转为 error（2026-11-24）✅
`.eslintrc.js` 对生产源码开启 `@typescript-eslint/no-explicit-any`（测试文件保持关闭）。剩余 10 处清理：Root 的 `DndAny` 改回带类型的 `DndProvider`，TagCloud tooltip 回调改 `unknown` + 收窄，drawio-bridge 的消息索引签名改 `unknown`（解析自 iframe 的 JSON 在收窄前不可信），Excalidraw 的 5 处集中在文件级 disable（imperative API 类型在 `moduleResolution: node` 下解析不出），DirectoryTree 的 react-window `rowProps` 保留一处块级 disable（理由同 P2-2）。

---

## 🟡 P3 — 重复模板 & 超大组件（可维护性）

### P3-1. localStorage 读写模板 ✅
FolderVizView 复用 `perspective-prefs.ts` 的 `readPrefs`/`writePrefs`，key、白名单、默认值与「永不抛出」语义不变。

### P3-2. `clampFontSize` 双胞胎 ✅
md-editor 的副本随 0.4.9 删除，只剩 `text-editor/editor-stats.ts` 一份，不需要共享模块。

### P3-3. 超大组件低风险拆分 ✅
FileList 的 visible 标签过滤抽为 `file-list-filter.ts` 纯函数（6 条共置测试）；SettingsDialog 的 `ExtensionsSection` 机械移到独立文件。

### P3-4. extension viewer `getPref/setPref` 拷贝 ✅
`shared/viewer-prefs.ts` 的 `createViewerPrefs(prefix)` 统一 font-viewer / html-viewer 的偏好读写，key 与失败语义不变。

### P3-5. `drawio-editor` iframe 销毁 ✅
`drawio-bridge.ts` 统一清理 XML timer / pending requests / 主题与内部状态，销毁后拒绝新请求；`useWhaleBridge.ts` 提供幂等的 save-handler 注销；`app.tsx` 区分 effect 重跑与真实卸载（刷新不取消已开始的保存）。

### P3-6. 代码清理轮（死导出 / 重复实现）✅
清理已完成：删 20 个「声明即唯一出现」的死导出（`KNOWN_LANG_EXTENSIONS`、`WhaleExtApi`、`WORKFLOW_TAGS`、`TAG_OPEN/TAG_CLOSE`、`GanttDragState`、`CuratedThemeMode`、`ThumbWorkerResult`、`RunCommandResult`、`WhaleGlobal`、5 个 `*_STEP` 常量、3 个测试钩子等，`+27/−198`）；`todayIsoLocal` 7 份组件本地拷贝收敛到 `domain/calendar.ts` 的单一实现（`ymd(new Date())`）、`formatBytes` 4 份扩展拷贝收敛到 `extensions/shared/format-bytes.ts`（`RevisionHistoryDialog` 舍入语义不同，保留）；3 处指向已删 `docs/UI.md` 的注释指针改指 `docs/10-ui.md` §14；U+FFFD 破损注释 16 文件 91 处按上下文重建（`fs-read.ts` 3 处检测字面量改 `\uFFFD` 转义，语义不变）；5 语言各删 49–50 个无引用 locale 键（en 770→720、其余 752→703，共 −246 行；`nFilesSelected_*` 为 `nSelected` 重命名遗留，`smartTag*` 经 `smartTagI18nKey()` 动态生成故保留）。新增反向守卫 `scripts/check-unused-locale-keys.test.ts`：每个 en 键必须在非测试 `src/**` 源码中有字面量引用，`shape_*`／`tagShape*`／`smartTag*` 这类动态建键走显式 allowlist（evidence 缺失即失败，防 allowlist 腐化），复数基名按 `t('base', { count })` 调用点判定；守卫还借此暴露并清掉 4 个此前被同名标识符与测试夹具掩盖的漏网死键（`appearance`、`themePreset`、`home`、`confirmTagLocation_*`，5 语言共 −21 行；en 720→715、其余 703→699）：`PENDING_CLEANUP` 现为空数组，守卫在零债务下运行，新增条目必须「键仍存在且仍未被引用」，防债务清单腐化。
- 后续进展（2026-11-24，见 P3-7）：`MapiqueContextMenu` 自带的 `NoTransition/NoBackdrop` 已删、改用 `MenuNoTransition`；`pad2/ymd/addDays` 早已收敛到 `shared/date-utils.ts`（`domain/calendar.ts:12` 导入、`:37-39` 只留 `ymd` 薄包装），此条为误记——**但 2026-12-07 复核发现只对了一半**：`domain/gantt.ts:75 todayKey()` / `:91 dateToKey()` 是第二套活实现，被 `FileList` / `GanttView` / `GanttTimeline` / `useGanttRange` / `useExternalFileDrop` 使用，`calendar.ts:41-45` 那句「kept here so the format only exists once」在仓库范围内并不成立——**2026-12-07 已收口**：`gantt.ts` / `PeriodTagDialog.tsx` / `AdvancedSearchDialog.tsx` 全部改用 `ymdLocal`，见本篇 P3-14；死 preload API 最终净删 6 个（目录背景读取随后为文件列表接线而恢复）；`CalendarView` 已拆到 491 行，`MapiqueView`（1191 行）与 `FileList`（1181 行）的拆分仍不在本篇范围。

### P3-7. 审计债清理第二轮（2026-11-24）✅

- 主进程边界：`removeSidecar` 与目录缩略图 / 背景的 set / clear 四个通道补上只读拒绝；`sidecar:readManyDetailed` / `sidecar:readForPathsDetailed` 补上 `assertWithinAllowedRoot`（此前批量读不设防；路径列表逐个校验，一个越界整批拒绝）；本轮曾删 7 个渲染层零调用的 preload API 及其 handler，随后为文件列表背景显示恢复 `loadFolderBackground`，最终净删 6 个（`homeDir`、`getExifSummary`、`markExifProcessed`、`readSidecars`、`readSidecarsForPaths`、`backupRevision`），preload API 104 → 98。
- 落盘：`mcp-config` 三个 setter 落盘失败时回滚缓存（此前内存与磁盘分歧）；`known-roots.json` 改走 `atomicWriteJson`（补 datasync 与残留 `.tmp` 清扫）。
- 渲染层缺陷：只读位置上 Map 视角的 EXIF 懒提取不再逐文件弹「只读」提示；Gantt 筛选的中性态改按「已知值全部选中」判断（残留的已删值曾让无 tag 行永久隐藏、Reset 常驻），workflow / quadrant 共用一个 prefs key 时先合并再写（此前互相抹掉持久化）；Knowledge Graph 拖拽只持久化被拖动的节点（此前一次拖动钉死全图坐标）；带标签新建时标签写失败不再让已建好的条目「消失」；只读位置上的拖放改为提示而非静默；扩展页签淘汰改为真 LRU（按 `lastAccessed`）。
- 清理：渲染层 `path-util` 委托 `shared/path-fold.ts`（多尾斜杠语义与主进程一致）；删 `perspective-prefs` 的 `DEPTH_*` 死代码与 4 个零引用导出；`EntryContextMenu` 的关闭计时器补卸载清理；图片导出失败文案本地化（`imageExportCaptureFailed`）。
- 文本卫生：BOM 2 个、行尾空白 7 行、末尾换行 46 个文件；`CHANGELOG.md` 两处 PowerShell 转义泄漏（U+0008）与 3 处 U+FFFD 字面量（改 `\uFFFD` 转义）；`MapiqueView.tsx` 注释里 23 处 GBK 误解码乱码还原。
- 工程化：`tsconfig-paths` 显式进 devDependencies（`npm test` 此前靠传递依赖）；lint 覆盖 `.cjs`；缩略图测试夹具路径由未入库的 `Test/` 改指已入库的 `samples/`（新克隆 / CI 不再 ENOENT）；`run-tests.cjs` 过期的「no CI」注释更正。
- 文档：docs/01–08、10、13、19、21 与 AGENTS.md 的失效引用、过期数字与本轮行为同步。

### P3-8. 审计债清理第三轮（2026-11-24）✅

- 渲染层缺陷：属性托盘的描述 / 重命名编辑缓冲只跟随「当前选中的条目」——此前同一条目的任何一次目录刷新（保存、外部改动）都会回填描述、关掉重命名框，正在输入的内容丢失。
- 测试补齐：`ipc/fs-roots`（位置推送的播种、只读子集、换序 / 换拼写不关库不停 LAN、移除位置关库）、`useFileListTagActions`（只读闸门、GPS / geo 标签、日期标签、列移动、批量失败提示）、`PropertiesTray` 跨刷新保留编辑，3 个文件共 36 例；5 个关键断言做过变异验证（临时改坏源码确认用例会失败）。
- 注释清理：英文注释与测试标题里夹生的「互斥」38 处改为 exclusion / exclusive family；6 处源码注释的章节号对齐现状（docs/09 §24/§25、docs/13 §10）。
- 文档：docs/09、10、13–16、18、20 完成语义审计并修复（docs/09 §8 的 PDF iframe 方案归档、docs/10 的过期数字与引用、docs/20 的行号与 excalidraw 加载 / 保存描述、docs/15/16/18 的过期计数与章节号）。

### P3-9. 构建验证与扫描版 PDF 修复（2026-11-24）✅

- 构建验证：前两轮的 7 个提交在隔离 worktree 中逐个通过 type-check；最终树通过 lint、2478 个测试（2475 pass / 3 skipped / 0 fail）与 `npm run build`，main / extensions / renderer / mobile 四路产物均成功生成。
- 扫描版 PDF：`renderPdfThumb` 补上 `wasmUrl`，修复 JPEG 2000 / JBIG2 / CCITT 图像被 pdfjs 丢弃后仍返回全白缩略图的问题；新增 JPEG 2000 与 CCITT G4 两个二进制样本及 2 个回归测试，并验证移除该配置后两例都会失败。

### P3-10. 第 44 轮 P3 批次与工程化（2026-11-24）✅

- 运行器：`run-tests.cjs` 默认并行（`min(6, ceil(cpu/2))`，本机 252 s → 64 s；并发 2 / 4 / 6 / 8 / 12 五档全绿，原注释所称的「并行死锁」未能复现），4 分钟无输出树杀并自动改串行重跑；新增 `check-native-abi.cjs` 在 `npm run dev` 与测试前验证 `better-sqlite3`（V8 / ABI 绑定，不是 N-API）能被 Electron 加载；CI 增 electron-rebuild 与完整 `npm run build`、超时 35 分钟；`engines.node` → `^22.13.0 || >=24.0.0`；`@types/node` 20.6 → 24.19（20.6 配 TS 5.9 会把 `Buffer` 判成不兼容 `Uint8Array`）；tsconfig 开启 `noImplicitReturns` / `noFallthroughCasesInSwitch` / `forceConsistentCasingInFileNames` / `noImplicitOverride`；`build-extensions.js` 给配置路径加引号；新增版本同步守卫测试（[docs/01](./01-architecture.md) §10、[docs/09](./09-known-issues.md) §4）。
- 缺陷：标签云的 ResizeObserver 跟随当前显示的容器、偏好不再每次写两遍；设置页全文索引新增路径后保留「构建中」、MCP 复制按钮在状态加载前禁用、搜索跳转的定时器归组件所有；全文搜索片段里的 `<mark>` 渲染为高亮；设置搜索框的 Escape 语义与搜索跳转定时器（[docs/10](./10-ui.md) §15）。
- 测试基建：`SettingsDialog.test.tsx` 静态引入 `@testing-library/react`，react-dom 在 jsdom 建好前加载并按 IE8 分支处理按键事件（`attachEvent is not a function`）；约定改为在 `globalJsdom()` 之后动态引入。
- 未做（已登记）：`index.db` 无 schema 版本（表结构从未变过，[docs/04](./04-search-index.md) §9）；`builder.json` 无用负载已于 P3-12 清理；仓库根目录缺 LICENSE 文件（见文末取舍表）。

### P3-11. 清理一次性脚本（2026-11-25）✅

- 删除 `scripts/` 下 7 个无引用的一次性脚本：`cdp-inspect.js`、`cdp-test-drawio.js`、`gen-bigfile-test.cjs`、`gen-image-fixture.cjs`、`generate-exif-samples.js`、`migrate-localstorage-persist.ts`、`verify-settings-persist.ts`（最后一个会强杀本机全部 electron.exe，并在仓库根写未忽略的临时目录）。删除前逐个 grep 确认没有 package.json 脚本、文档、工作流或测试引用；连带移除仅被它们引用的 `ws` 开发依赖（仍是 jsdom / webpack-dev-server 的传递依赖）。`piexifjs` 被 `exif.test.ts` 使用，保留。

### P3-12. 安装包体积：文件级白名单与语言包（2026-11-25）✅

- `resources/builder.json` 的 `files` 从整包通配改为按文件放回运行时真正加载的那部分：`better-sqlite3` 只留 `lib/` 与 `.node`（C 源码 `deps/` 不带）；`pdfjs-dist` 只留 legacy 的 `pdf.mjs` / `pdf.worker.mjs` 与 `cmaps` / `standard_fonts` / `wasm` / `iccs`（非 legacy 构建、viewer、source map 不带）；`jschardet` / `exifr` / `iconv-lite` / `semver` / `sharp` 只留入口与实现；去掉 `ajv` / `ajv-formats`（`main.js` 打进去的是 `@modelcontextprotocol/sdk` 依赖链里的 ajv 8.20，asar 里那份是从 eslint 提升上来的 ajv 6.15，运行时无人加载）；末尾的 `!**/node_modules/*/node_modules/**` 清掉嵌套残留。新增 `electronLanguages`，只保留与应用 i18n 一致的 5 个 `.pak`。
- 验证：对 `app.asar` 里每个运行时包做真实 `require`（Electron 自带 Node 24.19，含扫描版 PDF 走 wasm 渲染），六条打包冒烟全绿。效果：安装包 196.85 MB → 182.6 MB（−14.2 MB，−7.2%），`app.asar` 161.5 MB / 4,731 文件 → 132.2 MB / 4,003 文件，`win-unpacked` 668.4 MB → 585.2 MB（逐包表与维护规则见 [docs/14](./14-packaging.md) §5）。
- 顺带修复三条过期的打包冒烟脚本（设置页重建后主题改成 tile 单选、标题不再是 heading、LAN Base URL 拆成两个文本节点；Excalidraw 字体 CSP 提示的源列表多了 `blob:`；LAN 停止后移动端的 list / tags 请求一起失败）。先在 HEAD 的干净工作树上复现同样的三条失败再修，确认不是白名单改动引起的。
- 安装包剩余体积以 Electron 本体（压缩后约 80 MB）为主，其次 drawio 资源约 24 MB（其中厂商 stencils / 侧栏图 / 模板约 12 MB）与 `ffmpeg.exe` 约 19 MB；这两项所有者已决定保留（见文末取舍表）。Excalidraw 手写字体 12.5 MB 属于正常功能体积：打包版实测中英文手写体都从本地按 unicode-range 子集按需加载（[docs/07](./07-extensions.md) §6）；本轮评估时「运行时加载不到」的说法被实测推翻，相应注释与文档已更正。

### P3-13. 代码审阅收口：安全 / 性能 / 架构 / 工程化（2026-12-06）✅

- 安全：`fs:openNative` 启动类文件先确认、`fs:importExternal` 只认真实拖入的 `File`、原生对话框选中路径的一次性凭据（缩略图 source / 图片另存）、revisions 链接防护、`userData` 受保护目录、扩展消息 origin 双检 + `will-frame-navigate`、壳页 CSP 单一来源、MCP 标签与 sidecar 键上限——逐条见 [docs/13](./13-security.md) §2 / §3 / §4 / §10 与 CHANGELOG 的 Security 段。
- 性能：排序 Collator、sidecar 批量守卫按目录去重、去掉逐文件回退、SQLite `synchronous = NORMAL`、watcher 定向重建（`index:refreshPaths`）、焦点 store、缩略图三合一 + 共享 `IntersectionObserver`、`useNowWhen`、ExtensionContext 拆分、灯箱走协议 `fetch`——见 [docs/15](./15-perf-audit.md)「2026-12 代码审阅收口」。评估后**保留**的：画廊 / 网格自带的 `ResizeObserver`（与 react-window 的 `onResize` 并存，删掉后列数能否在托盘开合时即时更新无法在没有 GUI 的情况下验证）、每格的 MUI `Tooltip`。
- 架构：读写核心下沉到 `src/main/services/`（桌面 IPC 与 MCP 共用）、`app:*` 收拢进 `ipc/app.ts`、带类型的 IPC 通道契约试点（`IpcChannels` / `typedHandle` / `invokeChannel`）——见 [docs/01](./01-architecture.md) §7 / §12。评估后**不做**的：三传输强推同一实现（LAN 的只读 / opaque id / root 快照语义是有意为之）、状态全搬 Redux、一次性生成整个 preload 桥、按行数机械拆 `sidecar.ts` / `index-db.ts`、合并扩展的独立 compiler。
- 工程化：ESLint 9 flat config（`eslint.config.js` 取代 `.eslintrc.js`）+ `@typescript-eslint` 8 + 非测试源码的 type-aware 规则（`no-floating-promises` / `no-misused-promises` / `unbound-method`）；`npm run type-check` 拆成 `tsconfig.node.json` / `tsconfig.web.json`（node 侧只加载 ECMAScript 库、`.erb/configs` 纳入检查）；`main.dev` = `merge(prod, …)`、main 输出 `clean`、`npm run dev` 去掉 `build:mobile:dev`；CI 加 `concurrency` 与只报告的 `runtime-audit`；新增 `npm run check` / `audit` / `test:serial`；`.gitattributes`（`* text=auto eol=lf`）与 `.editorconfig`。范围内依赖升级后审计 37 → 34（运行时 9 → 7，0 critical，[docs/13 §13](./13-security.md)）。
- 关于 `moduleResolution`：只切了 web 侧（`bundler`）。node 侧保持 `module: CommonJS` + `moduleResolution: node`——`.erb/configs/*.ts` 是 CJS 文件却依赖 ESM-only 的 `webpack-merge` 6（运行时靠 Node ≥ 22.12 的 `require(esm)`），`node16` 解析下报 TS1479；主进程 bundle 必须是 CJS（[docs/01](./01-architecture.md) §5），换成 `Node16` 只多出一层 `.cjs` / `.mjs` 后缀约定而没有运行时收益。

### P3-14. 2026-12-07 全仓审阅：死代码 / 日期收口 / 文档漂移 / CI / 依赖（2026-12-07）✅

- 死代码：[log.ts](../src/main/log.ts) 的 `logDebug` 删除（ripgrep 全 `src/` 唯一命中就是定义处），文件头「唯一 sanctioned console 入口」对剩下的 `logInfo` 仍成立。[tags.ts](../src/shared/tags.ts) 的 `generateFileName` / `parseTagsInput` 连同 [tags.test.ts](../src/shared/tags.test.ts) 对应 4 个用例一并删除——前者把标签写进文件名 `base[tag1 tag2].ext`，与红线 5「元数据只写 `.whale/` sidecar，**不改动用户文件名与文件夹结构**」直接冲突；随之移除 [whale-meta.ts](../src/shared/whale-meta.ts) 里只被它消费的 `TAG_SEPARATOR`。`extractTags` / `mergeTags` / `stripTagsFromName` / `splitNameExt` 有真实生产调用方（indexer、LAN server、DirectoryContentContextProvider、PropertiesTray、Row、GridCell、EntryCard、FileListDialogs），保留。
- 日期格式：[gantt.ts](../src/renderer/domain/gantt.ts) 的 `todayKey` / `dateToKey`、[PeriodTagDialog.tsx](../src/renderer/components/PeriodTagDialog.tsx) 的 `todayIso`、[AdvancedSearchDialog.tsx](../src/renderer/components/AdvancedSearchDialog.tsx) 的 `msToDateInput` 全部改用 [date-utils.ts](../src/shared/date-utils.ts) 的 `ymdLocal`（本地 `YYYY-MM-DD`；原实现都是手写 `getFullYear` + `padStart(2)`，行为等价）。**保留** `gantt/useGanttRange.ts:124-130`、`gantt/useBarDrag.ts:376-381`、`gantt/GanttTimeline.tsx:892-899` 三处 **UTC** 变体——语义是 UTC 日期，合并不是去重而是改行为。
- 文档漂移：[docs/01](./01-architecture.md) `:37` 的 shared 模块数 14 → 17，补 `shell-csp` / `name-collator` / `ipc-contract.typecheck`；[fs-read.ts](../src/main/services/fs-read.ts) `:88` 注释里 `MAX_RECURSIVE_ENTRIES` 的来源路径从 `src/shared/recursive-entries.ts` 订正为实际的 `src/renderer/domain/recursive-entries.ts`。
- CI：[ci.yml](../.github/workflows/ci.yml) 给 `npm test` 加 `WHALE_TEST_CONCURRENCY: 4`（公开 `windows-latest` 4 vCPU；私有 2 核 runner 改 2），避免 `run-tests.cjs` 按宿主 CPU 推导出 1–2 并发跑成准串行；`runtime-audit` 作业删掉「只为读 lockfile 的 `npm ci --ignore-scripts`」，不再为一次 `npm audit` 下载约 250 MB Electron 二进制。
- 依赖：`package.json` 删掉未使用的 `@cfworker/json-schema`（388.7 KB；ripgrep 在 `src/` 与 `scripts/` **0 命中**）。它是 `@modelcontextprotocol/sdk` 的 optional peerDependency，只在 SDK 的 `dist/esm/validation/cfworker-provider.js` 被引用，而本项目只用 `server/mcp.js` / `server/streamableHttp.js` / `types.js` / `client/index.js` / `client/streamableHttp.js`（[mcp-http.ts](../src/main/mcp/mcp-http.ts) `:4-6`）。
- 验证：`npm run check`（lint + 全量 test）exit 0 —— `tests 2773 / suites 649 / pass 2770 / fail 0 / skipped 3`（85.3 s；2777 → 2773 的 −4 用例 / −1 suite 正是删掉的 `tags.test.ts`）。性能类 3 条（LAN 比较器、MCP limit 下推、右键菜单早退）见 [docs/15](./15-perf-audit.md)「2026-12 代码审阅收口」。

### P3-15. 2026-12-07 第二轮：审批闸门测试 / overrides 死配置 / 递归上限单一来源（2026-12-07）✅

- 安全闸门：新增 [shell.test.ts](../src/main/ipc/shell.test.ts)（8 个用例，约 0.3 s）覆盖 `shell:runCommand` 的审批闸门——未批准抛 `COMMAND_NOT_APPROVED` 且 `runUserCommand` 零调用、dialog 的 `detail` 必须是完整命令行（不是摘要）、批准后才执行、同模板会话内不再问、不同模板重新问、**拒绝不被记住**（下一次仍问）、`win` 为 `null` 时 `dialog.showMessageBox` 走单参数降级、批准持久化到 `approved-command-templates.json` 且新进程读回后不再问、空模板不弹窗直接拒。每个用例都先 `rmSync` 掉批准文件再 `delete require_.cache[...]` 重新 require `./shell`，否则模块级 `approvedTemplates` 会跨用例泄漏（首版就是这么红的）。`../atomic-write` 不 mock，持久化走真文件。
- 依赖：`package.json` overrides 删掉 `@excalidraw/mermaid-to-excalidraw` → `nanoid 4.0.2`——上游自己声明精确 `4.0.2`（`node_modules/@excalidraw/mermaid-to-excalidraw/package.json`），实测已装 4.0.2，override 零效果；`npm install --package-lock-only` 后 `package-lock.json` **零变化**（嵌套 `node_modules/@excalidraw/mermaid-to-excalidraw/node_modules/nanoid` 仍是 4.0.2）。**遗留**：`npm audit --omit=dev` 仍报 nanoid high（range 4.0.0–5.1.15）——修复要把传递依赖跨大版本推到 5.x（ESM-only），属运行时行为变更，需在打包冒烟里验证 Excalidraw / Mermaid 链路，不在本轮范围。
- 递归上限：新建 [recursive-limits.ts](../src/shared/recursive-limits.ts) 作为 `MAX_RECURSIVE_ENTRIES` 的单一来源；渲染层 [recursive-entries.ts](../src/renderer/domain/recursive-entries.ts) 改为 re-export（`DirectoryContentContextProvider.tsx` `:28` / `:596` 与 `recursive-entries.test.ts` `:7` 的导入路径不变），主进程 [fs-read.ts](../src/main/services/fs-read.ts) 改为 import——原先「不 import 是因为会把渲染层依赖（`extractTags` via `-/services/tags`）拖进主进程 bundle」的理由不再成立，shared 模块零依赖，两层从此不可能各写一个数。5 个 locale 的 `recursiveEntriesTruncated` 改成 `{{limit}}` 插值，[FileList.tsx](../src/renderer/components/FileList.tsx) `:958` 传 `new Intl.NumberFormat(i18n.language).format(MAX_RECURSIVE_ENTRIES)`（顺带让 zh / zh-TW 也带上千分位，与 en / ja / ko 一致）。
- 文档：[docs/01](./01-architecture.md) `:37` shared 模块数 17 → 18，补 `recursive-limits`。
- 验证：`npm run check`（lint + `pretest` type-check + 全量 test）exit 0 —— `tests 2781 / suites 650 / pass 2778 / fail 0 / skipped 3`（85.6 s；2773 → 2781 的 +8 用例 / +1 suite 正是新增的 `shell.test.ts`）。

### P3-16. 2026-12-07 第三轮：测试地板时间 / webpack 持久缓存 / main source map（2026-12-07）✅

- 测试地板时间：[dir-watcher.test.ts](../src/main/dir-watcher.test.ts) 的字面 `await sleep(N)` 从 21 处 / 32495 ms 降到 9 处 / 12295 ms（12 处改成「轮询到可观察条件 + deadline」，例：`sleep(3600)` → `waitFor(requestCalls 含 'fulltext:build', …, 8000)`、`sleep(1700)` → `waitFor(_reindexDirtyForTest(root) === true, …, 8000)`）。单文件 3 次全绿（28 tests / 8 suites / 0 fail）：`duration_ms` 80725 → 71737 / 71639 / 71679（≈ −9.0 s / −11%）。新增 `letDueTimersRun()`（`setImmediate`），让负向断言不会因为同 deadline 的兄弟 timer 还没跑而假通过；`waitFor` 本身未改（超时已抛 `timed out waiting for: <what>`）。**保留**唯一断言真实墙钟的用例（`sleep(2_500)` + `sleep(6_000)`，断言 `< 12 s`）与 5 处负向断言 sleep；不缩 `_setRetryBaseDelayForTest` / `_setReconnectBaseDelayForTest`（会削弱真实 back-off 覆盖）。审计里「约 24 秒」高估：真实可删约 20 s、实际省 9 s；settle-hook suite 20.7 s 与 retry 5.1 s 由真实生产时序主导（500 ms flush / 1500 ms reindex debounce / `retryDelay(1)` 3000 ms），不是可删的 sleep。
- webpack 持久缓存：[webpack.config.base.ts](../.erb/configs/webpack.config.base.ts) 的 `createBase(opts: BaseOptions)` 新增**必填** `cacheName`（共用 `node_modules/.cache/webpack` 的每个 compilation 必须有独立命名空间，否则互相覆盖 pack 条目）与 `cacheBuildDependencies()`（`.erb/configs/*.ts` 全部 + 存在的 `tsconfig.json` / `tsconfig.node.json` / `tsconfig.web.json`），返回 `cache: { type: 'filesystem', name: opts.cacheName, buildDependencies: { config: … } }`；7 个调用点分别是 `main-prod` / `main-dev` / `renderer-prod` / `renderer-dev` / `mobile-prod` / `mobile-dev` / `ext-${id}`（extensions 8 个 compiler）。默认目录已被 `.gitignore:2 node_modules/` 覆盖，无需改 `.gitignore`；新增 `npm run clean:cache`（`rimraf node_modules/.cache/webpack`）作逃生阀。实测 `clean && clean:cache` 后：冷 45.8 s（main 8.9 / extensions 19.1 / renderer 12.5 / mobile 4.9）→ 热 11.8 s（1.5 / 5.6 / 2.5 / 1.8），**3.9×**；缓存体积 401.2 MB。冷热产物全量 MD5 比对**只差** `extensions/registry.json` 与 `extensions/csp-policy.generated.json` 的 `generatedAt` 时间戳（`scripts/build-extensions.js` 本来就写，且 `release/app/dist` 未被 git 跟踪）→ 缓存不改变任何产物。CI 每次 `npm ci` 都会清掉缓存，门禁永远冷启动，不受影响。
- main source map：用户选择「加 hidden-source-map 并在打包时排除 `*.map`」→ [webpack.config.main.prod.ts](../.erb/configs/webpack.config.main.prod.ts) `devtool: false` → `'hidden-source-map'`；[builder.json](../resources/builder.json) 的 `files` 在 `dist/**/*` 之后加 `!**/*.map`（否则 4.81 MB 的 map 会被打进安装包）。实测 `release/app/dist/main/main.js.map` 存在、`main.js` 无 `sourceMappingURL`；`main.js` 仍被 Terser 压成 8 行（**minify 是用户明确选择保留的**，不属遗留）。dev 构建仍用 `inline-source-map`。
- 验证：`npm run check`（lint + `pretest` type-check + 全量 test）exit 0 —— `tests 2781 / suites 650 / pass 2778 / fail 0 / skipped 3`（80.2 s）；单文件层面 dir-watcher 省 9.0 s，整套 85.6 → 80.2 s 的 −5.4 s 里其余是 run-to-run 噪声。构建侧另跑 `clean && clean:cache` → 冷 45.8 s / 热 11.8 s 并全量比对产物 MD5（见上）。

### P3-17. 第 46 轮工程收口：依赖钉版、peer 校验、import 规则、文档漂移（2026-12-16）✅

- 依赖：`@eslint/js` 从 `^10.0.1` 钉到 `^9.39.5`（此前 ESLint 9 跑在为 10 写的 `js` 包上，靠 `.npmrc` 的 `legacy-peer-deps=true` 遮住 ERESOLVE）；**`.npmrc` 删除**，`npm ci` 恢复严格 peer 校验（`npm install` 不带 `--legacy-peer-deps` 通过）；`eslint-plugin-import` 的声明从 `^2.28.1` 改为 lock 实际解析的 `^2.32.0`；overrides 新增 `"electron-updater": { "semver": "^7.8.6" }`，`npm audit --omit=dev` 9 → 8（剩 1 high / 5 moderate / 2 low：echarts、i18next、katex、mermaid、两个 @excalidraw 包、nanoid，都要跨大版本升级，不在本轮），残留表见 [docs/13 §13](./13-security.md)。
- lint：`eslint-plugin-import` 此前只展开了 `configs.typescript`（只有 settings、零规则）。现在展开 `configs.recommended.rules`（不取它的 languageOptions——ecmaVersion 2018 会覆盖 2022）并接入 `eslint-import-resolver-typescript`（`project: [tsconfig.node.json, tsconfig.web.json]`，`-/` 别名与两套 tsconfig 都能解析）。首轮 7 errors / 63 warnings，修完 0：`import/named` 1（text-editor 的 `Extension` 是 type-only 导出）、`import/no-duplicates` 25（合并重复 import：三个 EntryMenu、TaskReminder、MainLayout、DirectoryContentContextProvider 与 5 个测试文件）。有意关闭 `import/no-named-as-default-member`（36 条是测试与 i18n.ts 故意的 `import i18next from 'i18next'; i18next.use()` 模式，其余是 `opentype.parse`）；`import/no-unresolved` 忽略 `\.css$` 与 `^@modelcontextprotocol/sdk/`（SDK 的 exports `"./*"` 把 `types` 映射到不存在的 `.d.ts`，unrs-resolver 不像 tsc / Node 那样落到 import / require 条件）；**`import/no-cycle` 直接以 error 开启**——实测全仓 0 环。renderer 引 main、扩展引 renderer 内部、devDependency 流进运行时从此有人管。
- 文档漂移：本篇「待拆文件」清单的行数按 `22348a0` 之后的现状刷新；[AGENTS.md](../AGENTS.md) 的测试文件数 227 → 237。

### P3-18. 第 47 轮：安全纵深与状态健壮性（2026-12-16）✅

- `whale-file://` 响应头（[whale-file-headers.ts](../src/main/whale-file-headers.ts)）：每个响应带 `X-Content-Type-Options: nosniff` 与文档策略 CSP（`default-src 'none'; style-src 'unsafe-inline'; sandbox`）——协议只给 `<img>` / `<video>` / `fetch()` 喂字节，但渲染层 CSP 不该是唯一阻止位置内一个 HTML / SVG 文件以应用 scheme 跑成文档的东西；`nosniff` 只拦文本类型被嗅探成文档，缺扩展名的图片（`application/octet-stream`）照常显示。CSP `frame-src` 与 `will-frame-navigate` 白名单一起删掉 `data:`（[shell-csp.ts](../src/shared/shell-csp.ts)、[frame-navigation.ts](../src/main/frame-navigation.ts)），没有扩展需要 `data:` frame。
- 永久删除的主进程原生确认（[permanent-delete.ts](../src/main/permanent-delete.ts)）：此前 `deleteToTrash: false` 或无回收站卷上的「永久删除」只有渲染层应用内 confirm，主进程 `fs:delete` 对任何 `useTrash=false` 调用照删不误。现在主进程自己弹 `dialog.showMessageBox`（默认与取消按钮都是 Cancel），授权按 `(sender, 规范化路径)` 记、5 分钟过期、用一次即焚；取消抛 `DELETE_CANCELLED`。应用内 confirm 通过后先 `fs:confirmPermanentDelete` 登记，用户仍只看到一道框（唯一例外：移到回收站意外失败后的回退，应用内那一道说明原因、主进程那一道兜底）。删掉不再引用的 `confirmDeleteManyNoTrash`（5 语言）。
- 打包不跟随越界链接（[fs-write.ts](../src/main/services/fs-write.ts) `assertNoEscapingLinks`）：`Compress-Archive` / `zip -r` 会把符号链接 / junction 指向的内容打进归档，而 `assertWithinAllowedRoot` 只看链接自身的路径——树内链接指向位置之外（或指回自己的文件夹树）时，打包在外部工具启动前整体拒绝。
- 设置恢复清洗（[appearance.ts](../src/renderer/reducers/settings/appearance.ts) `migrateAppearance` + [supported-languages.ts](../src/renderer/supported-languages.ts)）：redux-persist 恢复出的 `language` 不在清单内回退默认、`tagColors` 只丢不可用条目；`SET_LANGUAGE` 载荷过 `isSupportedLanguage`。语言清单的单一来源同时喂 `i18n.ts` 资源表、i18next `supportedLngs` 与设置类型。
- redux-persist 旧 localStorage blob：迁移写盘成功后 `removeItem`（[storage.ts](../src/renderer/store/storage.ts)）——留着它，「一次性」迁移会在文件日后单独丢失时再跑一遍，把设置退回迁移那天。
- image-viewer 上一张 / 下一张不再乐观更新 `currentPath`（[index.ts](../src/extensions/image-viewer/index.ts)）：`requestFile` 的回答是另开一个 tab，本 iframe 变成后台页却挂着邻居的序号，且宿主把请求当重放丢弃时永远纠正不回来。
- 验证：`npm run lint` 0 warning、`npm run type-check` 通过、`npm test` 2904 个用例（671 个 suite，2900 通过、0 失败、4 个跳过——全部是只在 POSIX 上有意义的 mode bits / 路径拼写用例，与本轮无关）。

### P3-19. 第 48 轮：灯箱加载竞态、正文索引签名、worker 等待与失败态（2026-12-16）✅

- 灯箱加载竞态（[MediaLightbox.tsx](../src/renderer/components/MediaLightbox.tsx)）：相邻预加载里同一个文件被重复读；快速翻页或关闭时，先发起的加载晚到会盖掉当前图片、把已切走的槽位重写一遍，关闭后才到的预加载结果没人释放；HTTP 404 只在控制台打一行、界面停在加载态。现在预加载按文件去重（在途的读复用）、每次加载与关闭各带会话号，过期结果直接释放不落地；`whale-file.ts` 的 `fetchWhaleFileBlob` 对非 2xx 抛带状态码的错误，灯箱原样显示。图片仍按原分辨率解码（8× 缩放范围有意不降采样），`<img>` 改 `decoding="async"`。测试见 `MediaLightbox.load.test.tsx`。
- 正文索引的 size 签名（[index-db.ts](../src/main/index-db.ts) / [fulltext.ts](../src/main/fulltext.ts)）：增量重建只比 mtime，同一 mtime 刻度内被改写（截短、替换）的文件永远不会重抽。新增 `fulltext_sig` 表与 `fulltextPrior` 的 `{ mtime, size }` 签名，两者都未变才跳过；旧行无签名时只信 mtime，不强制全量重抽（[docs/04](./04-search-index.md)）。
- 索引 worker 等待（[index-worker-host.ts](../src/main/index-worker-host.ts)）：spawn 后 worker 在报 `ready` 之前就退出时，挂着的请求此前要白等满 10 s 的 `READY_TIMEOUT_MS` 才拒绝；现在 `exit` 立刻结清等待，下一次请求重新拉起。
- dir-watcher 失败态（[dir-watcher.ts](../src/main/dir-watcher.ts)）：从配置里移除的全文根不再保留失败计数——此前重新添加该位置会立刻报 `error` 并沿用旧的退避。
- 验证：`npm run lint` 0 warning、`npm run type-check` 通过、`npm test` 2914 个用例（673 个 suite，2910 通过、0 失败、4 个跳过——全部是只在 POSIX 上有意义的 mode bits / 路径拼写用例，与本轮无关）。

## ⬜ 待办 — 2026-12-07 全仓审阅（部分已实施）

> 本轮审阅基线：`npm run lint` 0 warning、`npm run type-check` 干净、`npm test` 2777 个测试 2774 通过 / 0 失败 / 3 跳过（103 s）。**2026-12-07 已实施 13 条**（第一轮 7 条压成 P3-14：死代码 2、日期收口、docs/01 漂移、CI 并发、runtime-audit、@cfworker/json-schema；第二轮 3 条压成 P3-15：审批闸门测试、overrides 死配置、递归上限单一来源；第三轮 3 条压成 P3-16：dir-watcher 测试地板时间、webpack 持久缓存、main source map），并从本节移走；下面每条**尚未实施**，做完一项就按本篇惯例压成 1–2 行 ✅ 并从本节移走。性能类另见 [docs/15](./15-perf-audit.md)「2026-12-07 审阅待办」。
>
> **复核状态**：标〔已复核〕的条目已由主控逐行读源码确认；标〔待复核〕的来自子智能体给的文件:行号证据，动手前先抽查。

### CI / 依赖 / 构建

- ⬜ **`npm run dev` 扩展仍走完整 production 构建**〔待复核〕：`package.json:19`（`build:main:dev && build:extensions && concurrently watch:main dev:renderer watch:mobile`）、`:25` `build:extensions` → [build-extensions.js](../scripts/build-extensions.js) `:586-590` `execSync` 走 `NODE_ENV=production` webpack（extensions 配置 `mode: 'production'` + `:121-122` `minimize: true`）、`:26` `watch:extensions` 存在但没接进 dev。**「main 编译两遍」已由 P3-16 的持久缓存摊平**（`watch:main` 的首次构建变成 cache hit，实测 main 热构建 1.5 s），所以本轮不动 `dev` 脚本：删 `build:main:dev` 的前提是 electronmon 启动时 `main.js` 已存在，而 `wait-on tcp:4002` 通过并不保证这一点。剩下可做的是接 `watch:extensions`（需先确认扩展的 dev 构建能跑通）。

- ⬜ **`UI_Design/` 约 3.5 MB 设计稿入库无引用**〔已复核〕：`git ls-files UI_Design` 19 个文件合计 3,598,148 B（≈ 3513.8 KB）——`Whale_UI.pen` 811.3 KB、`Whale_Page.pen` 139.7 KB、`exports/` 13 张 PNG + 2 个 HTML ≈ 1819.0 KB、`images/` 2 张 PNG ≈ 744.0 KB。仓库内只有 `eslint.config.js:43,47` 提到 `UI_Design/` 与 `samples/`（作为 lint 忽略目录）；`git check-ignore UI_Design/Whale_UI.pen` 无输出，即 `.gitignore` **并未**忽略它。建议 `exports/` 与 `images/` 移出 + gitignore，或走 LFS。

- ⬜ **`watch:extensions` 接入 dev 之前要先改产物替换方式**〔已复核〕（2026-12-16）：[build-extensions.js](../scripts/build-extensions.js) 的每次重建先清空整个 `dist/extensions`，重建期间 `registry.json` 短暂缺失——正在运行的 `npm run dev` 会在这段时间里读不到任何扩展。改成「每个扩展写进临时目录再 rename、`registry.json` 最后原子替换」之后，才能把 `watch:extensions` 接进 `dev` 脚本。

### 超大组件（可维护性）

- ⬜ **超大文件待拆（2026-12-16 刷新行数）**〔已复核〕：`22348a0` 已拆过三个——[EntryContextMenu.tsx](../src/renderer/components/EntryContextMenu.tsx) 994 → 377、[PropertiesTray.tsx](../src/renderer/components/PropertiesTray.tsx) 964 → 766、[useListCommands.ts](../src/renderer/hooks/useListCommands.ts) 845 → 565。仍待拆：[MapiqueView.tsx](../src/renderer/components/MapiqueView.tsx) 1123 行（选择模型、地理标记批处理、导出）、[ExtensionHost.tsx](../src/renderer/components/ExtensionHost.tsx) 1027、[GanttView.tsx](../src/renderer/components/GanttView.tsx) 994（派生数据、导出 / 截图、右键菜单）。本篇 P3-3 已做过一轮低风险拆分，P3-6 line 199 记的「`MapiqueView` 与 `FileList` 的拆分仍不在本篇范围」仍然成立。

---

### 本轮核查过、结论为干净的方向（勿重复排查）

依赖面除 `@cfworker/json-schema` 外全部有真实 import（逐个 grep 验证）；`WhaleApi` ↔ preload 96 key vs 96 key 零差异（6 个疑似缺失均为 `webContents.send` 广播：`dir-watcher.ts:12,56` 的 `fs:dirChanged`、`index-worker-host.ts:18` 的 `index:progress`）；renderer 无 node / electron 直用（唯一命中是 `perf-render-discipline.test.ts:20` 读源码文本）；shared 无反向依赖、main 不 import renderer；原子写无旁路（唯一 `renameSync` 旁路是 `crash-guard.ts:118` 的崩溃日志轮转）；路径折叠无旁路（`main/path-fold.ts:7` 与 `renderer/services/path-util.ts:12` 都 import shared）；并发限流共用 [concurrency.ts](../src/main/concurrency.ts)（`:10` `mapWithConcurrency` / `:40` `Semaphore`），renderer 的 `thumb-load-queue.ts:31 MAX_CONCURRENT = 4` 是语义不同的合理平行实现；i18n key 五语言齐平（mobile 侧 `src/mobile/i18n.ts:49-50,156` 类型强制 + `i18n.test.ts:6-11`，renderer 侧 `scripts/check-locales.test.ts` + `scripts/check-unused-locale-keys.test.ts`）；docs/22 的只读边界与 [lan/server.ts](../src/main/lan/server.ts) 逐项一致；docs/04 的索引参数与代码一致；docs/13 的安全红线全在位（`contextIsolation: true` `main.ts:127`、`nodeIntegration: false` `:128`、`sandbox: true` `:131`）。

---

## ✅ 已记录在 docs、不在本篇重复

| 项 | 出处 |
|---|---|
| 位置级 AES-256-GCM 加密 / 安全审计日志未做；扩展能力「全有或全无」；postMessage `targetOrigin:'*'` 收窄 | [docs/13](./13-security.md) §1/§9/§10、[docs/07 §9](./07-extensions.md) |
| mac 代码签名硬阻塞；图标资源构建(C-3)、mac 架构(C-4，可选)。Linux DE fallback 链(C-2)与递归目录监听(C-5)已于 2026-11-12 解决 | [docs/16](./16-cross-platform.md) B-1 / C-2~C-5 |
| `readSidecars` 每目录重读；`loadFolderThumbnail` 无 LRU（`extractPdfText` 整 PDF 读内存已于 2026-11 由 `MAX_PDF_BYTES` 关闭） | [docs/15](./15-perf-audit.md) 已接受的取舍 / P2-1 |
| macOS notarization 阻塞自动更新 | [docs/18](./18-auto-update.md) |
| Mapique 地名搜索已尝试并回退（勿照原样重试） | [docs/05 §9](./05-perspectives.md) |

---

## 已接受的取舍

| 项 | 出处 | 理由 |
|---|---|---|
| 抽 `execFileBuffer` / `onUtilityProcessError` 消除主进程 `as unknown as` | 本篇 P2-2（2026-07-28 评估） | 会牵连 ffmpeg 的 10s 超时 fallback 重试路径，风险 > 收益；helper 只能消 2 处 cast，ROI 低 |
| 单字母 UNC 服务器名的 `whale-file://` URL 解成盘符（`\\w\share\a.mp4` → `W:/share/a.mp4`） | 2026-11-24 第 44 轮评估 | URL 空间本身歧义（`whale-file://w/…` 与盘符 `w:` 无法区分），单字母 SMB 服务器名罕见；收窄需要改 URL 编码格式并迁移已保存的链接（[docs/13](./13-security.md) §12 ③） |
| 扩展 → 宿主方向 `postMessage` 仍是 `targetOrigin: '*'`（`extension-api.js` 的 `window.parent.postMessage`） | 2026-12-06 评估 | 宿主父级在生产是 `file:`、开发是 dev server,扩展侧拿不到可用的 origin 字面量;宿主侧的 `event.source` + `event.origin` 双检是真正的执行面（[docs/07](./07-extensions.md) §9） |
| Windows 构建未做代码签名 | 2026-12-06 评估 | 无代码签名证书;`electron-updater` 因此跳过 Authenticode 校验,只靠 `latest.yml` 的 sha512 + GitHub HTTPS;取得证书后在 `resources/builder.json` 补 `win.publisherName` / 证书配置即可 |
| Electron 42 → 45 本轮未升级 | 2026-12-06 评估 | 代码面只差 `safeStorage` 异步化,真正的门槛是 ABI 重建 + 打包冒烟,而 `npm test` 全在 Electron 内运行;逐条核对与升级清单记在 [docs/14](./14-packaging.md) §7 |
| React 19 链（react-redux 9 / redux 5 / react-leaflet 5 / redux-persist 6）暂缓 | 2026-12-06 评估 | `redux-persist` 没有不换主版本的升级路径,而 reconciler 与 persist 形状是数据面;先在分支上 spike,验证旧 persist 能 rehydrate 再动 |
| GitHub Actions 未固定到提交 SHA | 2026-12-06 评估 | 本机离线无法解析 SHA;`ci.yml` 已加 `concurrency` 与只读审计作业,SHA 固定留到有网络的会话里一次做完 |
| drawio 的厂商 stencils、侧栏图与模板全量随包（压缩后约 12 MB） | 2026-11-25 第 45 轮评估（P3-12）；所有者决定全部保留 | 删掉就少掉对应的图形库 / 模板（AWS、Cisco、网络设备等），离线场景没有别的来源；保留哪些是产品决定（`math/` 与核心 js 必须保留，`App.main()` 启动即依赖） |
| `ffmpeg-static` 整包 77.4 MB（压缩后约 19 MB）只用于视频缩略图抽帧 | 2026-11-25 第 45 轮评估（P3-12）；所有者决定保留 | 换成渲染层 `<video>` 抓帧要改缩略图架构；没有明显更小的现成分发 |
| 仓库根目录没有 LICENSE 文件（README 声明 MIT，仓库内只有 `LICENSES/ffmpeg.md` 与两个扩展的 NOTICE） | 2026-11-24 第 44 轮评估 | 许可证文本应由所有者确认后添加 |
