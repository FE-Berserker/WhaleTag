← 返回 [plan.md](../plan.md)

# 19 · 代码质量审计与改进清单

> **2026-07-28** 起的代码质量审计追踪清单（plan.md §D「不做未来计划」的**经确认例外**，同 [docs/15](./15-perf-audit.md) / [docs/16](./16-cross-platform.md)）。
>
> **形态**：每项完成后只留 1–2 行结论——「修了什么 + 关键坑」；逐条证据（文件行号、测试断言、基线数字）留在共置测试与 git 历史里，不回填过程细节。历史轮次的测试计数是当时口径，当前门禁以 `npm test` 输出为准。
>
> **范围与边界**：本篇聚焦**正确性 bug + 测试缺口 + 类型/可维护性**；**不重复** [docs/09](./09-known-issues.md)（已知坑主档）、[docs/13](./13-security.md)（安全模型）、[docs/15](./15-perf-audit.md)（性能）、[docs/16](./16-cross-platform.md)（跨平台）。评估后**不做**的项集中在文末「已接受的取舍」。
>
> **现状**：P0–P3 全部闭环；唯一未完成项是文末「⬜ 超大文件待拆」，要所有者先做决定。2026-12-19 全仓架构审阅（文件夹协作专项，P3-20 与第二批至第五批）已全部实施归档；2026-12-20 起按所有者指示逐个拆分超大文件（P3-24 ～ P3-36）。

---

## 🔴 P0 — 真实正确性 bug

- ✅ **P0-1 redux-persist 落盘补 `datasync`**：`persist-storage.ts` 的 `persistWrite` 改调 `atomicWriteText`（原手写 `writeFile`+`rename` 缺 `datasync` 与唯一 tmp 名）。
- ✅ **P0-2 扩展场景恢复与 dirty 保护（2026-11-22）**：Excalidraw 首份内容走 `initialData` Promise、非空 JSON 先验证场景形状（拒绝 fail-open）；恢复失败标 fatal 并阻断 Save + Retry；`editState` 的关闭/监听/LRU 统一按 `tabId`。
- ✅ **P0-3 示例库补齐与旧说明迁移（2027-01-01）** [迁移前后](./10-ui.md)核对目录、两端文件和标签。目标标签先落盘，源文件被替换时停止清理，默认标签只在锁内补缺。[故障测试](../src/main/ipc/onboarding.test.ts)
- ✅ **P0-4 旧说明迁移中断恢复（2027-01-01）** [建链接前持久化记录](./02-file-io.md#guide-recovery)，授权恢复后核验文件和标签再清理。[进程退出测试](../src/main/sample-guide-migration.test.ts)覆盖五个中断点及后续编辑冲突。
- ✅ **P0-5 无记录的旧说明硬链接（2027-01-01）** [手动核对](./10-ui.md)提供两端路径及标签对照，原生确认后重新核验并保存决定。未确认、冲突及编辑后保留两端。[故障测试](../src/main/guide-review.test.ts)

---

## 🔴 P1 — 高优先级

- ✅ **P1-1 文件写操作契约与回归网**：`fs-write.ts` 确立「失败必 reject」契约；IPC rig 覆盖 rename 越界、目标已存在不覆盖、源缺失、mkdir；读侧补 `allowedRoots` 守卫。
- ✅ **P1-2 日期标签迁移的幂等与隔离**：`migrate-date-tags.ts` 的 `migrateIfPresent` 只把 ENOENT 视为「不存在」，其它错误进 `errors`；备份幂等、坏 JSON 不覆写。
- ✅ **P1-3 目录锁语义**：`dir-lock.ts`：同 key 串行（高水位 1）、不同 key 并行、reject 隔离、返回值正确传播、长链保序。
- ✅ **P1-4 shell 引号对抗输入**：`shell-quote.test.ts` 覆盖 POSIX 元字符、CJK、NUL、单引号 close-reopen；Windows `%VAR%` 加引号但 `%` 原样。
- ✅ **P1-5 读入口边界、原子写与 worker 失败**：读入口与 `ext:listRevisions` 补 `allowedRoots`；原子写独占创建随机临时文件，只清理本实例失败的写入；`createTextFile` 用 `flag:'wx'`；worker `postMessage` 失败 reject 并清 pending。
- ✅ **P1-6 sidecar 损坏的显式恢复**：detailed read 上报 corrupt/unreadable，用户确认后按 SHA-256 + `allowedRoots` + 目录锁：排他备份原字节 → 合并 legacy → 原子写；冲突/非损坏/失败一律不覆盖。
- ✅ **P1-7 MCP 与自动更新回归网**：端点精确 `/mcp`、未知会话 404、体 4 MiB 超限 413；会话 `lastSeen` + `unref()` sweeper；`mcp-server` 监听成功才发布 core、停止先 `close()` 再 `closeAllConnections()`；`downloadUpdate()` in-flight 共享。
- ✅ **P1-8 工具面守卫**：`renameEntry`/`moveEntry`/`copyEntry` 改 `withLock(目标目录)` 包「检查+写入」且 `cp{force:false,errorOnExist}`；只读两道闸（审批返回后再查）；`whale_read_text` 先 `stat` 限 16 MiB。
- ✅ **P1-9 读-改-写不再把「读失败」当空**：`folder-meta`/`tag-library` 改用 `readJsonForMerge`（损坏隔离为 `.corrupt-<ts>`）；`persistDelete` 非 ENOENT 重新抛出；watcher 失败置 dirty 并退避重试（1.5s 起翻倍到 60s）。
- ✅ **P1-10 渲染层 15 处失败不可见**：新增 `errorMessage()`、`app-notice.ts` + `AppNoticeHost`，打标、搜索、DirectoryTree、McpSection、各对话框与 ExtensionContextProvider 全部接错误态；行展开规则抽 `directory-tree-rows.ts` 便于单测。
- ✅ **P1-11 审批 FIFO、退出顺序与打包**：审批改 FIFO（`MAX_PENDING_APPROVALS = 8`，超限 fail-closed）；`before-quit` 等 `shutdownMcpServer()`；新增 `commonParentDir` 修跨目录打包。
- ✅ **P1-12 全文索引读失败不删行**：`skipped` + 纯函数 `selectRemoved(prior, seen, skipped)`（`a/b` 覆盖 `a/b/c` 但不覆盖 `a/bc`；根不可读则一条不删）；`readCappedText()` 区分空文件与读失败；PDF 上限 128 MiB。
- ✅ **P1-13 Linux per-dir watcher**：`rename` 时 `attachDirTree`/`detachTree`；Windows 删目录回调含 `\\?\C:\...` 绝对路径；`.whale`/`node_modules`/`.git` 不下降；`MAX_DIR_WATCHERS = 4096`。
- ✅ **P1-14 Linux 桌面 fallback**：`linuxTerminalCandidates` 必须等 `spawn` 才知失败；reveal 走 D-Bus `ShowItems` → nautilus/dolphin `--select` → `xdg-open`；`zip` 缺失时退 `python3` + `zipfile`。
- ✅ **P1-15 崩溃守卫**：`render-process-gone` 60s 窗口内自动 reload ≤2 次、用尽弹 Restart/Quit；`uncaughtException` → `handleFatalError`（log → `crash.log` → `showErrorBox` → `app.exit(1)`，三步各自 try/catch）。
- ✅ **P1-16 渲染层启动守卫**：`index.tsx` 在 `createRoot` 前装 `error`/`unhandledrejection` 监听 + 15s 看门狗，未就绪时盖纯 DOM 恢复层；`sanitizeErrorDetail` 去控制字符、上限 4000；限流 20 次/分。
- ✅ **P1-17 MCP bearer token 加密落盘**：有密钥库时 `safeStorage.encryptString` 加密后 base64 落盘；无密钥库回退明文（标 `plain`）、密文解不开先退回同文件明文、两者都无才重发 token。Linux 无 keyring 时 `basic_text` 只有混淆强度（[docs/13](./13-security.md)）。
- ✅ **P1-18 MCP 审批弹窗「乐观移除」**：`mcpResolveApproval` 返回 `{ ok, settled }`，只有 `settled` 才关弹窗；IPC 失败保留弹窗 + 重新拉取待办；倒计时与主进程 60s 自动拒绝对齐。
- ✅ **P1-19 目录枚举越界**：`fs:listDirectory`、`fs:listDirectoryRecursive`、`folderMeta:read` 补 `assertWithinAllowedRoot`；删死 API `fs:pathExists`；`waitForAllowedRoots()` 无 in-flight 注册时先让出微任务，列目录前 `await`。
- ✅ **P1-20 位置边界可被渲染层「自我登记」绕过**：新增 `known-roots.ts`（记录存 `<userData>/known-roots.json`，在位置边界之外）；`fs:setAllowedRoots` 只放行记录里的目录；首次推送一次性 seed（**空的也关闭窗口**），记录损坏改名 `.corrupt-<ts>` 后重 seed。首装那一次推送仍属 TOFU（[docs/13 §2](./13-security.md)）。
- ✅ **P1-21 MCP「放行」路径与工具端到端**：`mcp-http.test.ts` 用 `bindApprovalTransport` 自动放行 + 真实审批队列逐工具断言副作用；依赖 `utilityProcess` 的索引类工具由「mcp tool index consistency」组覆盖（[docs/21 §5](./21-mcp.md)）。
- ✅ **P1-22 侧车读失败 → 索引把标签整批擦掉**：`IndexEntry` 增 `tagsUnreadable` 标记 partial 视图；`ingestFiles` 用 `CASE WHEN @keep_tags THEN files.tags ELSE excluded.tags END` 保留库内标签，该标记行不做「签名未变就跳过」。
- ✅ **P1-23 全仓六通道复核**：条件式 hook 上移、ESLint 启用 `react-hooks`；`fs:move`/`fs:copy` 补目的端校验；indexer 根 ENOENT 记为 `unreadable`；sidecar 跨目录改「先写目标、内容未变才删源」；去掉未声明的 `glob` 依赖。评估不改：smart-tags 的裸 4/6 位数字（[docs/03 §12](./03-tagging.md)）。
- ✅ **P1-24 P2 数据正确性批**：`index:build`/`fulltext:build` 按 root 串行、遍历用 `lstat`（避免 Windows junction 回环把 `complete` 永久锁死）；watcher 500 条/批由「截断丢弃」改为「下一 tick 续 drain」；修订改 `Buffer` + `atomicWriteBytes`（utf8 读 GBK 会写回 U+FFFD）；`insertFulltext` 同事务先删后插（FTS5 无 UNIQUE）。
- ✅ **P1-25 门禁硬化**：`strict` 收到 0 错；`scripts/**/*.ts` 纳入 tsc；lint 加 `--max-warnings 0`。`no-explicit-any` 后由 P2-4 转 error，`no-console` 由 P1-26 启用。
- ✅ **P1-26 安全收尾：权限全拒 + 敏感文件 0600 + 日志单一入口**：`configurePermissions()` 一律 `false`；MCP 配置与 crash.log 用 `0600`、`sanitizeErrorDetail` 把 home 前缀换成 `~`；新增 `log.ts`（唯一 `eslint-disable no-console`）。复核后不改：目录缩略图/背景源图可在位置外、CSP `img-src` 保留 `http(s)`（[docs/13 §12](./13-security.md)）。
- ✅ **P1-27 正确性、资源边界与发布门禁**：拖拽在 drag-start 读当前选择；批量 move/delete 聚合刷新、只清成功项选择；编辑器保存带 revision；全文首建每 100 条批写、失败批回滚、PDF 全局 2 路；新增 Windows CI 与手动 fresh packaged-smoke。
- ✅ **P1-28 资源边界、依赖一致性与 GUI 冒烟**：PowerShell/zip/python3 统一 120s + SIGKILL + 1 MiB 输出，归档先写 staging 再 rename；目录背景的 sharp 纳入 4 路信号量；新增 `packaged-gui-smoke.js`；整读边界记 [docs/02 §6](./02-file-io.md)。
- ✅ **P1-29 依赖安全审计**：直接依赖补丁 + 不带 `--force` 的传递包升级；剩余节点只在 Excalidraw/Mermaid 固定传递链与 ECharts 5（[docs/13 §13](./13-security.md)）。
- ✅ **P1-30 扩展关闭边界、Lightbox 清理与崩溃日志上界**：扩展多标签在取消关闭/保存失败后恢复此前活动标签、只同步所属 location 的 readOnly；`media-pan.ts` 返回幂等 disposer（旧 disposer 不能误删新手势）；crash.log 超 1 MiB 轮换为唯一 `crash.log.1`。
- ✅ **P1-31 保存最终一致性与 Draw.io 离线闭环**：ExtensionHost 单点通知写异常、动态 readOnly、15s 无响应、并发保存与 stale ack；Draw.io patch `PreConfig.js` 修复 viewer/base 被重置为 null 后回退公网 CDN。
- ✅ **P1-32 全文提取调度与同目录加载合并**：`buildFulltextIndex` 的非 PDF 提取走 worker 级 `Semaphore(8)`，消除各目录 8 路 walk 的递归叠乘，PDF 仍走 2 路专用闸；thumbnail 合并未 settle 的同目录加载，失败传播给全部等待方。
- ✅ **P1-33 可复现性能基线与参数停止条件**：新增 `bench-performance.js` / `bench-fulltext-phases.js` / `bench-fulltext-batches.js` / `bench-stats.js`（真实 utilityProcess + renderer→preload IPC）；结果不支持扩大驻留，保留生产参数（[docs/15](./15-perf-audit.md)）。
- ✅ **P1-34 批量刷新去重与 Draw.io 保存验收**：`IOActionOptions` 分离 `refresh` 与 `treeRefresh`，批量 move/delete 抑制逐项刷新、批后只对成功项去重刷新；packaged smoke 点真实宿主 Save 后由 Node 轮询磁盘验证。
- ✅ **P1-35 批量失败反馈与自动化可靠性**：`composeBatchNotice` 统一全成功/部分失败/全失败文案（前 3 条 + `andMoreFailures`），完整错误留给 `console.error`；`refreshTree` 改必填；多目标 sidecar 写改 `allSettled`。
- ✅ **P1-36 Excalidraw/Mermaid 真实验收与依赖窄覆盖**：新增 `packaged-excalidraw-smoke.js`（canvas 非空像素 → 宿主 Save 与磁盘读回 → Mermaid lazy preview）；只为 chevrotain 的三条依赖边补最小覆盖（[docs/13](./13-security.md)）。
- ✅ **P1-37 五个高收益修复**：关窗 flush 补 `try/finally`（一次写盘失败不再让每次关窗被 8s `closeFallback` 强杀）；`addMonthsClamped` 修 `Date#setMonth` 溢出跳月；Mapique 选区锚点由**下标**改**路径**（tray 重排后 `tray[i].path` 抛 TypeError）；`indexStatus` 增 `exists` 作增量闸门。
- ✅ **P1-38 修订恢复可回退 / 单实例锁 / 位置根守卫**：`restoreRevision` 覆盖前先 `backupRevision`（失败即拒绝恢复）；`requestSingleInstanceLock()` 拿不到锁即 `quit()` 且不注册 `bootstrap`（否则第二个实例重复注册 IPC、并发写 index.db/wsd.json、抢 MCP 端口）；`assertNotLocationRoot` 接入全部路径写入口与 `sidecar:write`（根的 sidecar 会落到 `dirname(root)/.whale/`）。
- ✅ **P1-39 位置只读下推主进程**：`allowed-roots.ts` 增 `readOnlyRoots`/`isReadOnlyPath`/`assertWritable`，`fs:setAllowedRoots` 收第二参（只接受已认可 root 的子集）；`assertWritable` 接入全部写入口，MCP 走同一批函数；`migrateLegacySidecars` 在只读位置不写盘。
- ✅ **P1-40 P1-B 功能缺陷批次**：DirectoryTree 文件行不再出现「新建文件夹/新建文件/打包」；`ingestFiles` 接受 `{complete:false, unreadable}`，只冻结不可读子树、其余照删（此前一个永久 EPERM 目录让删除 pass 永远跳过）；`editState` 键改 `makeTabId(filePath, extensionId)`（同一文件两个扩展不再互清 dirty）；text-editor 同路径外部刷新重建 undo 历史。（html-viewer 一条已随该扩展于 2026-12-23 移除。）
- ✅ **P1-41 P2 批次（24 条）**：缩略图缓存加 `THUMB_CACHE_LIMIT = 800`、ffmpeg 加 10s SIGKILL；生产构建隐藏 reload/DevTools、bootstrap 失败弹 `showErrorBox`；`run-tests.cjs` 加 30 分钟上限；新增 `TAG_COLOR_CLEARED` 修「清色被立刻重新染色」。暂缓：win32 打包入口不走 `commonParentDir`。
- ✅ **P1-42 P3 批次（6 条）**：`atomic-write` 的并发键先 `realpath` 再折叠（符号链接/8.3 短名的两条队列会各自 rename 同一 inode）；`restoreRevision` 保留 POSIX `mode`（tmp+rename 会把 `0600` 悄悄放宽）；MCP 会话上限 32、按 `lastSeen` 驱逐。（html-viewer 用户 CSS 作用域一条已随该扩展于 2026-12-23 移除。）
- ✅ **P1-43 无障碍、主题健壮性与选择计数（2026-11）**：`theme/mode.ts` 的 `isThemeMode` 做唯一校验（`__proto__` / `constructor` 不算合法），`useResolvedTheme` 对损坏值回落 `{light, whale}`；13 套预设浅色主色与次要文字压到 WCAG AA；选择计数拆成可见批量目标 + 被筛选隐藏（隐藏项永不进批量命令）；IME 组合期 Enter 由 `ime-guard.ts` 早退。
- ✅ **P1-44 全仓并行复审第 44 轮（2026-11-24）**：`advancedQuery` 短文本分支把 `ESCAPE` 写成双引号标识符（`SQLITE_DQS=0` 下 1–2 字符查询抛 `no such column`）；unicode61 分词把连续 CJK 当一个词，含 CJK 的查询补 `content LIKE` 子串扫描（[docs/04](./04-search-index.md) §9）；索引抽取与查看器共用 `text-decode.ts`（GBK / Shift-JIS / CP1252）；text-editor 保存按原字节格式回写 BOM / UTF-16、保留 CRLF。
- ✅ **P1-45 边界加固：词法闸门与只读位置（2026-11-24）**：新增 `assertLexicallyWithinAllowedRoot`（纯 `path.resolve` + 前缀判断先于 `realpath`，位置之外含 UNC 的路径不再被触碰），`shell:revealPath` 补上校验（[docs/13](./13-security.md) §2）；只读位置不再被数据迁移写入；`canonicalPathKey` 统一目录锁与原子写的键（junction / 符号链接别名不再开出第二条写队列）。
- ✅ **P1-46 第 46 轮全仓审阅：审批前不碰 UNC、无回收站卷上的删除、`.whale` 闸门、打包竞态（2026-12-16）**：`whale_add_location` 在 `realpath` 之前就拒绝 `\\`、`//`、`\\?\`、`\\.\` 前缀路径；`deletePath` 在没有 Recycle Bin 的卷（`shell.trashItem` 在那里**不报错、永久删除并 resolve**）上先抛 `TRASH_UNAVAILABLE`（[trash.ts](../src/shared/trash.ts)；卷类型由 [trash-support.ts](../src/main/services/trash-support.ts) 按盘符缓存，**查询失败一律放行且不缓存**）；渲染层先问 `fs:trashAvailable`，无回收站时直接弹「永久删除」确认；`assertNotMetaDirPath` 在 delete / rename / move / copy / import 两端做词法检查（此前 MCP 可以把文件搬进 `<root>\.whale\`）；`zipEntries` 的「目标已存在」检查移入 `withLock`；跨盘 `fsp.cp` 加 `verbatimSymlinks: true`；各视角包一层 [PerspectiveErrorBoundary](../src/renderer/components/file-list/PerspectiveErrorBoundary.tsx)。（html-viewer 一条已随该扩展于 2026-12-23 移除。）
- ✅ **P1-47 知识图谱审阅：导出的授权分支绕过位置边界（2026-12-25）**：`fs:writeTextFile` / `fs:writeBinaryFile` 的 picked 分支只认 `text-export` / `image-export` 一次性授权、不查位置边界——一次合法的「另存为」授权就能覆盖 `<userData>` 下的 `known-roots.json`。现在 [dialogs.ts](../src/main/ipc/dialogs.ts) 弹窗前拒绝指向数据目录的 `defaultPath`，[fs-write.ts](../src/main/services/fs-write.ts) 对导出目标调用 `assertNotProtectedDir` 同样拒绝。
- ✅ **P1-48 示例库、配置恢复与文件标签（2026-12-31）** 示例库拒绝目录链接和只读写入，旧说明迁移先核对两端元数据。配置损坏暂停保存，移动、改名、复制后的标签同步失败分别反馈给界面和 MCP。
- ✅ **P1-49 运行时依赖复核（2026-12-31）** 更新 i18next 和 Mermaid 使用的 KaTeX。ECharts 告警涉及的 `lines` 未注册，已加回归检查，兼容限制见 [docs/13 §13](./13-security.md)。
- ✅ **P1-50 文件操作后的元数据重试（2026-12-31）** [失败项](./02-file-io.md)可跨重启逐项重试，核对文件身份、权限和提交摘要。中断后跳过已写入步骤，保留后续编辑。队列写入失败后[自动补存并在退出前确认](../src/main/services/metadata-retry-autosave.test.ts)。
- ✅ **P1-51 跨卷移动中断恢复（2027-01-01）** 清理前保存[两端核验清单](./02-file-io.md)，重启后单项确认，只清理仍匹配的源项。[故障测试](../src/main/services/cross-volume-move.test.ts)覆盖中途退出、同名替换、权限撤销和写盘失败。
- ✅ **P1-52 跨卷复制前持久化（2027-01-01）** 创建目标前先保存源树和摘要。重启后[只读辨别副本完整性](../src/main/services/cross-volume-intent.test.ts)，没有原目标身份时禁止重放复制或清理。
- ✅ **P1-53 跨卷移动目标归属（2027-01-01）** 在最后一个文件的主数据写入前[保存身份凭据](./02-file-io.md)。进程中断后重新核验全部文件并单独确认，拒绝同名替换和后续编辑。
- ✅ **P1-54 配置、备份与集合回执（2027-01-01）** [持久化服务](./02-file-io.md)拒绝链接重定向和读写期间的文件替换，原子更新备份。[IPC](./13-security.md)仅允许写入配置，集合回执由主进程生成。[验证](../src/main/persist-storage.test.ts)

---

## 🟡 P2 — 类型逃逸

- ✅ **P2-1 ECharts 回调集群**：`folderviz.ts` 定义 `EChartsFolderVizNode` 并被三个 `toECharts*` 透传；顺带修掉 `echartsData.size`→`value` 的真 bug（`any` 下拿不到 rootSize）。
- ✅ **P2-2 `DirectoryTree.tsx` 节点类型逃逸**：定义 `TreeFolderNode`/`TreeFileNode`/`TreeNode` 判别联合；仅 react-window v2 的 `rowProps` 保留一处 `as any`（库类型 `ExcludeForbiddenKeys` 反向要求 index/style）。
- ✅ **P2-3 第 44 轮 P2 批次（2026-11-24）**：目录缩略图跳过损坏候选文件（[docs/06](./06-thumbnails.md) §2）；失败重建的退避期间新变更不再重置退避（[docs/04](./04-search-index.md) §10）；知识图谱拖动不再重跑力导向布局（[docs/05](./05-perspectives.md)）；HEIC 查看器释放全部解码图像（[docs/07](./07-extensions.md)）。（html-viewer 一条已随该扩展于 2026-12-23 移除。）评估后**不做**：`setFolderThumbnail` / `setFolderBackground` 的 `sourcePath` 位于位置外（同 P1-26）。
- ✅ **P2-4 `no-explicit-any` 转为 error（2026-11-24）**：`eslint.config.js` 对生产源码开启 `@typescript-eslint/no-explicit-any`（测试保持关闭）；drawio-bridge 的消息索引签名改 `unknown`（解析自 iframe 的 JSON 在收窄前不可信）；Excalidraw 的 5 处集中在文件级 disable（imperative API 类型在 `moduleResolution: node` 下解析不出）。
- ✅ **P2-5 EXIF 缓存读与懒提取的竞态（2026-12-21）**：[useLazyExif.ts](../src/renderer/components/mapique/useLazyExif.ts) 里懒提取同步读 `processedRef` 时 `loadExifProcessed` 还在路上，位置里已持久化的「无 GPS」记录被整体绕过——每次打开 Mapique 视角没有 GPS 的照片全部重新提取。现在提取等缓存读落定（`cacheSettledRef`），换目录 / 刷新用 `cacheGenerationRef` 作废在途读取。
- ✅ **P2-6 知识图谱审阅批次：孤立标签抽稀、关系管理器选不到标签、筛选清空选择、导出误报失败、截断图不可复现（2026-12-25）**：`effectiveIsolateHiding` 让保存的隐藏偏好只作用于共现模式（[networkViewState.ts](../src/renderer/components/knowledge-graph/networkViewState.ts)）；关系管理器的标签建议改取当前位置全量标签，筛选不再清空已选；导出写盘即报成功，随后的刷新失败不再改写成导出失败；共现对扫描按条目路径排序，截断点与列表顺序无关、权重标为下界（[knowledge-network.ts](../src/renderer/domain/knowledge-network.ts)）。

> **类型现状**：`src/shared`、`src/main/ipc`、`allowed-roots.ts`、`shell-quote.ts` 严密；主进程生产代码零 `: any`；`as unknown as` 集中在 worker 消息与 canvas 互操作边界（主进程另有 `auto-update.ts` / `desktop-linux.ts` / `thumbnail.ts` 各 1 处），范围窄且不暴露不可信输入。全仓零 `@ts-ignore` / `@ts-nocheck`。

---

## 🟡 P3 — 重复模板 & 超大组件（可维护性）

- ✅ **P3-1 localStorage 读写模板**：FolderVizView 复用 `perspective-prefs.ts` 的 `readPrefs`/`writePrefs`，key、白名单、默认值与「永不抛出」语义不变。
- ✅ **P3-2 `clampFontSize` 双胞胎**：md-editor 的副本随 0.4.9 删除，只剩 `text-editor/editor-stats.ts` 一份，不需要共享模块。
- ✅ **P3-3 超大组件低风险拆分**：FileList 的 visible 标签过滤抽为 `file-list-filter.ts` 纯函数；SettingsDialog 的 `ExtensionsSection` 机械移到独立文件。
- ✅ **P3-4 extension viewer `getPref/setPref` 拷贝**：曾抽成共享的 `createViewerPrefs(prefix)` 统一 font-viewer / html-viewer 的偏好读写；这两个扩展已于 2026-12-23 移除，该共享模块随之删除。
- ✅ **P3-5 `drawio-editor` iframe 销毁**：`drawio-bridge.ts` 统一清理 XML timer / pending requests / 主题与内部状态，销毁后拒绝新请求；`useWhaleBridge.ts` 提供幂等的 save-handler 注销；`app.tsx` 区分 effect 重跑与真实卸载。
- ✅ **P3-6 代码清理轮（死导出 / 重复实现）**：删 20 个死导出；`todayIsoLocal` / `formatBytes` / `pad2,ymd,addDays` 各收敛到 `domain/calendar.ts`、`extensions/shared/format-bytes.ts`、`shared/date-utils.ts`。反向守卫 `scripts/check-unused-locale-keys.test.ts`：每个 en 键必须在非测试 `src/**` 源码中有字面量引用，动态建键走显式 allowlist（evidence 缺失即失败）。
- ✅ **P3-7 审计债清理第二轮（2026-11-24）**：`removeSidecar` 与目录缩略图/背景的 set / clear 补只读拒绝；`sidecar:readManyDetailed` 等补 `assertWithinAllowedRoot`（一个越界整批拒绝）；净删 6 个零调用的 preload API；`mcp-config` setter 落盘失败回滚缓存；扩展页签淘汰改为真 LRU（按 `lastAccessed`）。
- ✅ **P3-8 审计债清理第三轮（2026-11-24）**：属性托盘的描述 / 重命名编辑缓冲只跟随「当前选中的条目」，目录刷新不再回填描述或关掉重命名框；补测试 `ipc/fs-roots`、`useFileListTagActions`、`PropertiesTray`。
- ✅ **P3-9 构建验证与扫描版 PDF 修复（2026-11-24）**：`renderPdfThumb` 补上 `wasmUrl`，修复 JPEG 2000 / JBIG2 / CCITT 图像被 pdfjs 丢弃后仍返回全白缩略图；新增 JPEG 2000 与 CCITT G4 二进制样本作回归。
- ✅ **P3-10 第 44 轮 P3 批次与工程化（2026-11-24）**：`scripts/run-tests.cjs` 默认并行（`min(8, ceil(cpu/2))`），4 分钟无输出树杀并自动改串行重跑；新增 `scripts/check-native-abi.cjs` 在 `npm run dev` 与测试前验证 `better-sqlite3`（V8 / ABI 绑定，不是 N-API）；tsconfig 开 `noImplicitReturns` / `noFallthroughCasesInSwitch` / `noImplicitOverride`。renderer 测试约定：`@testing-library/react` 必须在 `globalJsdom()` 之后动态引入（静态 import 让 react-dom 按 IE8 分支处理按键，报 `attachEvent is not a function`）。未做：`index.db` 无 schema 版本（表结构从未变过，[docs/04](./04-search-index.md) §9）。
- ✅ **P3-11 清理一次性脚本（2026-11-25）**：删除 `scripts/` 下 7 个无引用的一次性脚本（其中 `verify-settings-persist.ts` 会强杀本机全部 electron.exe）与仅被它们引用的 `ws` 开发依赖；`piexifjs` 被 `exif.test.ts` 使用，保留。
- ✅ **P3-12 安装包体积：文件级白名单与语言包（2026-11-25）**：`resources/builder.json` 的 `files` 从整包通配改为按文件放回运行时真正加载的那部分，`electronLanguages` 只保留 5 个 `.pak`；对 `app.asar` 里每个运行时包做真实 `require`（逐包表与维护规则见 [docs/14](./14-packaging.md) §5）。Excalidraw 手写字体在打包版按 unicode-range 子集从本地按需加载（[docs/07](./07-extensions.md) §6）。
- ✅ **P3-13 代码审阅收口：安全 / 性能 / 架构 / 工程化（2026-12-06）**：安全项见 [docs/13](./13-security.md) §2 / §3 / §4 / §10，性能项见 [docs/15](./15-perf-audit.md)「2026-12 代码审阅收口」。架构：读写核心下沉到 `src/main/services/`（桌面 IPC 与 MCP 共用）、带类型的 IPC 通道契约试点（[docs/01](./01-architecture.md) §7 / §12）；评估后**不做**状态全搬 Redux、按行数机械拆 `sidecar.ts` / `index-db.ts`。工程化：ESLint 9 flat config + type-aware 规则；`npm run type-check` 拆成 `tsconfig.node.json` / `tsconfig.web.json`。`moduleResolution` 只切了 web 侧（`bundler`）：node 侧保持 `moduleResolution: node`——`.erb/configs/*.ts` 是 CJS 却依赖 ESM-only 的 `webpack-merge` 6，且主进程 bundle 必须是 CJS（[docs/01](./01-architecture.md) §5）。
- ✅ **P3-14 2026-12-07 全仓审阅：死代码 / 日期收口 / 文档漂移 / CI / 依赖（2026-12-07）**：删 `tags.ts` 的 `generateFileName` / `parseTagsInput`（把标签写进文件名，与红线 5 冲突）及只被它消费的 `TAG_SEPARATOR`；日期键改用 `ymdLocal`——**保留** `gantt/` 下三处 UTC 变体（语义是 UTC 日期，合并不是去重而是改行为）；[ci.yml](../.github/workflows/ci.yml) 给 `npm test` 加 `WHALE_TEST_CONCURRENCY: 4`；`runtime-audit` 作业不再为一次 `npm audit` 跑 `npm ci`。
- ✅ **P3-15 2026-12-07 第二轮：审批闸门测试 / overrides 死配置 / 递归上限单一来源（2026-12-07）**：新增 [shell.test.ts](../src/main/ipc/shell.test.ts) 覆盖 `shell:runCommand` 审批闸门（**拒绝不被记住**；用例间要 `delete require_.cache[...]` 重新 require `./shell`，否则模块级 `approvedTemplates` 跨用例泄漏）；删 overrides 里零效果的 nanoid 条目（转换器的 nanoid 覆盖和验证见 [docs/13 §13](./13-security.md)）；新建 [recursive-limits.ts](../src/shared/recursive-limits.ts) 作 `MAX_RECURSIVE_ENTRIES` 的单一来源。
- ✅ **P3-16 2026-12-07 第三轮：测试地板时间 / webpack 持久缓存 / main source map（2026-12-07）**：[dir-watcher.test.ts](../src/main/dir-watcher.test.ts) 的字面 `await sleep(N)` 改成「轮询到可观察条件 + deadline」，新增 `letDueTimersRun()` 让负向断言不假通过；webpack 持久缓存：`createBase(opts)` 新增**必填** `cacheName`（共用 `node_modules/.cache/webpack` 的每个 compilation 必须有独立命名空间），新增 `npm run clean:cache`；main source map 改 `hidden-source-map` 且不进安装包（**minify 是用户明确选择保留的**）。
- ✅ **P3-17 第 46 轮工程收口：依赖钉版、peer 校验、import 规则（2026-12-16）**：`@eslint/js` 钉到 `^9.39.5`；**删除 `.npmrc`**，`npm ci` 恢复严格 peer 校验。lint 展开 `eslint-plugin-import` 的 `configs.recommended.rules`（不取它的 languageOptions——ecmaVersion 2018 会覆盖 2022）并接入 `eslint-import-resolver-typescript`；**`import/no-cycle` 直接以 error 开启**——renderer 引 main、扩展引 renderer 内部、devDependency 流进运行时从此有人管。
- ✅ **P3-18 第 47 轮：安全纵深与状态健壮性（2026-12-16）**：`whale-file://` 每个响应带 `X-Content-Type-Options: nosniff` 与文档策略 CSP（[whale-file-headers.ts](../src/main/whale-file-headers.ts)）——位置内 HTML / SVG 不能以应用 scheme 跑成文档；CSP `frame-src` 与 `will-frame-navigate` 白名单一起删掉 `data:`；永久删除的主进程原生确认（[permanent-delete.ts](../src/main/permanent-delete.ts)：授权按 `(sender, 规范化路径)` 记、5 分钟过期、用一次即焚）；打包不跟随越界链接（`assertNoEscapingLinks`）；redux-persist 旧 localStorage blob 在迁移写盘成功后 `removeItem`。
- ✅ **P3-19 第 48 轮：灯箱加载竞态、正文索引签名、worker 等待与失败态（2026-12-16）**：[MediaLightbox.tsx](../src/renderer/components/MediaLightbox.tsx) 的相邻预加载按文件去重、每次加载带会话号（过期结果直接释放不落地；缓存逻辑自 P3-26 起在 [useImageObjectUrlCache.ts](../src/renderer/components/media-lightbox/useImageObjectUrlCache.ts)）；正文索引新增 `fulltext_sig` 表，`{ mtime, size }` 签名都未变才跳过（[docs/04](./04-search-index.md)）；索引 worker 在报 `ready` 之前退出时 `exit` 立刻结清等待、下次请求重新拉起（[index-worker-host.ts](../src/main/index-worker-host.ts)）。
- ✅ **P3-20 2026-12-19 全仓架构审阅第一批：文件夹共享加固（2026-12-19）**：`share:apply` 串行（`withLock('win-share/apply', …)`）+ 文件夹在提权脚本里复查——[scripts.ts](../src/main/win-share/scripts.ts) 的 `APPLY_SCRIPT` 从自身向上逐级查 `FileAttributes.ReparsePoint`，UAC 期间被换成 junction / symlink 的一律在改任何东西之前退出（选链接链检查而非 NTFS file-id 对账，因为后者要 `fsutil` / `Add-Type`）；`assertLocationPath` 先拒绝设备命名空间再过 `assertLexicallyWithinAllowedRoot`；[typed.test.ts](../src/main/ipc/typed.test.ts) 新增 `BARE_HANDLE_BASELINE`，裸 `ipcMain.handle('…'` 的数量只能降不能升。
- ✅ **P3-21 2026-12-20 扩展构建：暂存目录 + 原子替换 + dev 模式 + watch 接入（2026-12-20）**：[build-extensions.js](../scripts/build-extensions.js) 先编译进 `dist/.extensions-build-<pid>-*/staging` 再整棵树替换 `dist/extensions`——Windows 不能 rename 覆盖已存在的目录，所以是「live 挪到 `old/` → staging 进位 → 失败把 `old/` 挪回去」；瞬时 `EPERM` / `EBUSY` 按 50 ms × 20 次重试；`--dev` 经 `WHALE_EXTENSIONS_MODE` / `WHALE_EXTENSIONS_OUT` 交给 [webpack.config.extensions.ts](../.erb/configs/webpack.config.extensions.ts)：development 模式 + `source-map`（**devtool 不能用 eval 系**，扩展 CSP 没有 `'unsafe-eval'`），`resolve.conditionNames` 去掉 `development` 条件（否则 Excalidraw 解析到另一份 `dist/dev`）。**遗留**：已打开的扩展 iframe 不会热替换，要 `Ctrl+R`；`npm run dev` 之后 `dist/extensions` 是 development 产物，跑针对现有 `dist` 的冒烟前先 `npm run build:extensions`。
- ✅ **P3-22 2026-12-20 文档遗留项清理：Actions 钉 SHA、drawio 插入失败提示、列头分隔线、文件夹缩略图缓存、移除方向的链接检查（2026-12-20）**：① [ci.yml](../.github/workflows/ci.yml) 与 [packaged-smoke.yml](../.github/workflows/packaged-smoke.yml) 的 Actions 由 `@v4` 浮动标签改钉到完整提交 SHA；② drawio 编辑器的插入失败提示由阻塞的 `window.alert()` 换成 iframe 内的瞬时提示 [`useTransientNotice`](../src/extensions/drawio-editor/useTransientNotice.ts)（[docs/10 §10](./10-ui.md)）；③ 列头列宽热区正中加常驻 1 px 分隔线（[docs/05 §6a](./05-perspectives.md)）；④ `loadFolderThumbnail` 加进程内 LRU（`FOLDER_THUMB_CACHE_MAX = 200`，失效信号 = `wst.jpg` 的 `{mtimeMs, size}`；[docs/06 §3](./06-thumbnails.md)）；⑤ `APPLY_SCRIPT` 的链接检查补上只做移除的方向——碰到经链接抵达的文件夹就跳过并写进 `skipped`，而非整次拒绝（纯移除会为同一个拒绝再弹一次 UAC；[docs/22 §5 / §9](./22-win-share.md)），P3-20 的遗留随之关闭。
- ✅ **P3-23 2026-12-20 所有者定下的两项：移除 `UI_Design/` 设计稿、补上根目录 `LICENSE`**：删除 19 个入库设计稿文件并从 `eslint.config.js` 的忽略表里去掉（[docs/10 §14.7](./10-ui.md) 给出从 git 历史取回的命令）；补上标准 MIT 文本，版权行与「关于」面板、`package.json` 的 `author` 一致。
- ✅ **P3-24 2026-12-20 `FileListHeader` 拆分（2026-12-20）**：[FileListHeader.tsx](../src/renderer/components/FileListHeader.tsx) 只留工具栏本体，其余按职责落到 [file-list-header/](../src/renderer/components/file-list-header/)；对外接口不变。顺带清掉测试输出里的游离报错：MUI Menu 关闭后的 focus 事件落在 jsdom 拆除之后会挂一条 `ReferenceError: window is not defined`（[docs/09 §41](./09-known-issues.md)）。
- ✅ **P3-25 2026-12-20 `FileList` 主体拆分（2026-12-20）**：[FileList.tsx](../src/renderer/components/FileList.tsx) 只留组装（hook 调用顺序、`commandsDeps`、`cellData`、JSX），其余按职责**原样**搬进 [file-list/](../src/renderer/components/file-list/)；外部依赖一律在模块边界换桩。
- ✅ **P3-26 2026-12-20 `MediaLightbox` 拆分（2026-12-20）**：[MediaLightbox.tsx](../src/renderer/components/MediaLightbox.tsx) 只留加载编排、键盘与组装，其余**原样**搬进 [media-lightbox/](../src/renderer/components/media-lightbox/)；行为描述见 [docs/10 §13](./10-ui.md)。
- ✅ **P3-27 2026-12-21 `FolderVizView` 拆分**：[FolderVizView.tsx](../src/renderer/components/FolderVizView.tsx) 只留数据投影、hook 编排与组装，其余**原样**搬进 [folder-viz/](../src/renderer/components/folder-viz/)；视角行为见 [docs/05 §1](./05-perspectives.md)。
- ✅ **P3-28 2026-12-21 `GanttView` 拆分**：[GanttView.tsx](../src/renderer/components/GanttView.tsx) 只留派生数据、hook 编排与组装，其余**原样**搬进 [gantt/](../src/renderer/components/gantt/)；[perf-render-discipline.test.ts](../src/renderer/components/perf-render-discipline.test.ts) 的「热路径查条目走宿主 Map」守卫改指 `gantt/useGanttTriage.ts`。行为只修一处：Triage 托盘的呼吸描边在条件翻转时立即停止（[docs/05 §2c](./05-perspectives.md)）。
- ✅ **P3-29 2026-12-21 `ExtensionHost` 拆分**：[ExtensionHost.tsx](../src/renderer/components/ExtensionHost.tsx) 只留组装，其余**原样**搬进 [extension-host/](../src/renderer/components/extension-host/)（沙箱 iframe / 信封 / 保存 / 重命名 / 启动看门狗 / 文件嵌入 / 拖放转发）；结构见 [docs/07 §9](./07-extensions.md)。
- ✅ **P3-30 2026-12-21 `MapiqueView` 拆分**：[MapiqueView.tsx](../src/renderer/components/MapiqueView.tsx) 只留 hook 编排与组装，其余**原样**搬进 [mapique/](../src/renderer/components/mapique/)；补测试时暴露的两个缺陷另记 P2-5 与 [docs/09 §42](./09-known-issues.md)（撤销栈被依赖数组清空，Undo 一直是灰的）。
- ✅ **P3-31 2026-12-21 `ShareMessages` 拆分**：[ShareMessages.tsx](../src/renderer/components/ShareMessages.tsx) 只留派生状态与面板外壳，其余落到 [share-messages/](../src/renderer/components/share-messages/)；写测试时踩到的 i18n 初始化顺序问题记在 [docs/09 §43](./09-known-issues.md)。
- ✅ **P3-32 2026-12-21 `TagCloudView` 拆分**：[TagCloudView.tsx](../src/renderer/components/TagCloudView.tsx) 只留 hook 编排与组装，其余落到 [tag-cloud/](../src/renderer/components/tag-cloud/)。写组件测试时又踩了一次 [docs/09 §30](./09-known-issues.md)（组件在 `globalJsdom()` 之前被加载，MUI `Select` 的列表打不开且不报错）。
- ✅ **P3-33 2026-12-21 `WinShareSection` 拆分**：[WinShareSection.tsx](../src/renderer/components/WinShareSection.tsx) 只留 hook 编排与面板外壳，其余落到 [win-share-settings/](../src/renderer/components/win-share-settings/)（草稿模型 / 文案 / 读取与 Apply / 文件夹组 / 用户组 / 移除确认）。
- ✅ **P3-34 2026-12-21 `PropertiesTray` 拆分**：[PropertiesTray.tsx](../src/renderer/components/PropertiesTray.tsx) 只留组装，其余落到 [properties-tray/](../src/renderer/components/properties-tray/)（头部 / 动作 / 标签区 / 多选 / 描述 / 留言 + 编辑缓冲、标签动作、分隔条三个 hook）。
- ✅ **P3-35 2026-12-21 `DirectoryTree` 拆分**：[DirectoryTree.tsx](../src/renderer/components/DirectoryTree.tsx) 只留组装，其余落到 [directory-tree/](../src/renderer/components/directory-tree/)；空文件夹行去掉无作用的「展开」按钮。
- ✅ **P3-36 2026-12-21 `GanttTimeline` 拆分**：[GanttTimeline.tsx](../src/renderer/components/gantt/GanttTimeline.tsx) 只留组装，其余落到 [gantt/](../src/renderer/components/gantt/)（含 `timelineTicks.ts`（UTC 日期算法所在）/ `timelineLayout.ts`）；顺手收紧 `computeRenderRange`——列表变短时窗口起点可能落到终点之后，时间轴会空一帧。
- ✅ **P3-37 2026-12-21 拖入文件失败不再静默**：看板列、矩阵象限、甘特收件箱与时间轴、日历格的 `drop` 处理器不能 await，原来一律 `.catch(() => undefined)`——只读位置、IPC 失败、复制出错都没有提示。现在 [IOActionsContextProvider.tsx](../src/renderer/hooks/IOActionsContextProvider.tsx) 用纯函数 `importOutcomeNotices` / `runImportWithNotices` 固定策略（全部失败 → 错误；部分成功 → 警告；干净成功不提示），拒绝先报到应用级通知条再原样上抛。
- ✅ **P3-38 2026-12-21 一次拖放只导入一遍、失败原因说人话（真实拖放复核）**：[packaged-gui-drop-check.js](../scripts/packaged-gui-drop-check.js) 在真实看板列上发现 dnd-core 结束一次拖放时对指针下的整条目标链从内到外各调一次 `drop`——看板列接过之后 [useExternalFileDrop.ts](../src/renderer/components/file-list/useExternalFileDrop.ts) 的兜底目标又导入了一遍，两边抢着写同一个侧车（[docs/09](./09-known-issues.md) §45）；现在兜底目标的 `drop` 先看 `monitor.didDrop()`。失败原因由 [import-failure.ts](../src/renderer/domain/import-failure.ts) 的 `describeImportFailure` 按错误码翻成人话；`npm run test:gui:drop` 已接入手动 `packaged-smoke.yml`（[docs/14](./14-packaging.md)）。
- ✅ **P3-39 2026-12-23 图片灯箱恢复显示：`whale-file://` 补 `corsEnabled`**：灯箱用 `fetch('whale-file://…')` 取图片字节，该 scheme 只注册了 `supportFetchAPI + stream` 没有 `corsEnabled`，Chromium 在跨源 scheme 允许列表处直接拒绝（`Failed to fetch`）；修复：[privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts) 给 `whale-file` 加 `corsEnabled: true`，文件字节边界不变（[docs/13 §3](./13-security.md)）。
- ✅ **P3-40 2026-12-23 扩展巡检：HEIC 查看器找不到 wasm**：`readHeicWasm` 从打包后的 `dist/main/` 向上多退了一层目录，`ext:getHeicWasm` 一直报 ENOENT；现在 [extensions.ts](../src/main/ipc/extensions.ts) 的 `heicWasmPathFor(mainDir)` 与 `loadExtensionRegistry` 一样只退一层（相对构建产物主目录解析）。真实 GUI 探针逐个打开内置扩展（现 5 个）时，Draw.io 内层 webapp 需等 `.geDiagramContainer` 可见，否则误判为「卡在 Loading」。（font-viewer 一条已随该扩展于 2026-12-23 移除。）
- ✅ **P3-41 文档漂移：docs/02 语义关系段落写的是 version 1 与「损坏先备份」（2026-12-25）**：代码早已是 `RELATIONS_VERSION = 2`，且损坏的 `wrel.json` 上创建 / 编辑 / 删除一律失败、原样保留文件、不隔离不备份；[docs/02 §7](./02-file-io.md) 已按现行行为改写。

---

## ⬜ 待办 — 2026-12-07 全仓审阅（剩余 1 项，待所有者决定）

> 2026-12-07 全仓审阅已实施 13 条（压成 P3-14 / P3-15 / P3-16），2026-12-20 ～ 12-21 的拆分与修复压成 P3-21 ～ P3-38；做完一项就按本篇惯例压成 1–2 行 ✅ 并从本节移走。〔已复核〕表示已逐行读源码确认。当前 395 个测试文件，门禁以 `npm test` 输出为准。

### ⬜ 超大文件待拆（唯一未完成项）

- ⬜ **超大文件待拆**〔已复核〕：`src/` 下 1000 行以上的非测试源文件共 5 个——主进程 [mcp/mcp-tools.ts](../src/main/mcp/mcp-tools.ts) 1511、[index-db.ts](../src/main/index-db.ts) 1395、[dir-watcher.ts](../src/main/dir-watcher.ts) 1076、[sidecar.ts](../src/main/sidecar.ts) 1014 与渲染层 [KnowledgeNetworkView.tsx](../src/renderer/components/knowledge-graph/KnowledgeNetworkView.tsx) 1349；800–999 行：主进程 [services/fs-write.ts](../src/main/services/fs-write.ts) 926、扩展 [text-editor/index.ts](../src/extensions/text-editor/index.ts) 910、渲染层 [FileList.tsx](../src/renderer/components/FileList.tsx) 901 与 [ExtensionContextProvider.tsx](../src/renderer/hooks/ExtensionContextProvider.tsx) 844、shared [ipc-types.ts](../src/shared/ipc-types.ts) 835（扩展侧 ≥800 只有 text-editor）；另有 [scripts/packaged-gui-regression.js](../scripts/packaged-gui-regression.js) 1600（不进产物的 GUI 回归脚本）。行数按 `wc -l` 口径。渲染层的大组件已由 P3-24 ～ P3-36 拆过一轮；主进程文件牵涉扩展契约、IPC 契约与索引数据面，动之前先单独评估边界（按行数机械拆 `sidecar.ts` / `index-db.ts` 评估后不做，见 P3-13）。

### 本轮核查过、结论为干净的方向（勿重复排查）

依赖面除 `@emotion/*` 为 MUI peer 无直接 import 外均有真实 import；未使用的 `dompurify` / `opentype.js` 已移除。`WhaleApi` ↔ preload 120 vs 120 零差异（疑似缺失的均为 `webContents.send` 广播，如 `fs:dirChanged`、`index:progress`）；renderer 无 node / electron 直用；shared 无反向依赖、main 不 import renderer；原子写唯一 `renameSync` 旁路是 `crash-guard.ts` 的崩溃日志轮转；并发限流共用 [concurrency.ts](../src/main/concurrency.ts)（renderer 的 `thumb-load-queue.ts` 是语义不同的合理平行实现）；i18n key 五语言齐平（`scripts/check-locales.test.ts` + `scripts/check-unused-locale-keys.test.ts`）；docs/04 的索引参数与代码一致；docs/13 的安全红线全在位（`contextIsolation: true` `main.ts:116`、`nodeIntegration: false` `:117`、`sandbox: true` `:120`）。

---

## ✅ 已完成 — 2026-12-19 全仓架构审阅（文件夹协作专项）

> 本轮为只读审阅，重点是 `76e0bab` / `59671e8` 两个提交加入的 [src/main/win-share/](../src/main/win-share/) 与渲染层的共享代码。全部由主控逐行读源码确认；第一批（P3-20，见上）与第二批至第五批均已实施；定下的行为与取舍以 [docs/22 §9](./22-win-share.md) 与 [docs/09 §36](./09-known-issues.md) 为准，这里不重复。

- ✅ **2026-12-19 第二批（架构审阅同日实施）**：不提权的三段脚本改走常驻 PowerShell 会话（[run.ts](../src/main/win-share/run.ts) `SESSION_HOST_SCRIPT`，空闲 2 分钟自退、超时换进程）；同一提问共用一次状态读取；写探测记忆改按路径键的 `Map`；`force` 断开改由主进程确认后再执行（[docs/22 §3.1 / §3.5 / §3.6](./22-win-share.md)）。
- ✅ **「位置 → 归属共享」收敛成一处（2026-12-19 第三批）**：[board.ts](../src/main/win-share/board.ts) 新增 `shareRoleOf(locationPath, config)`，`share:describeLocation` / `share:getBoard` 与留言通道都经它判定；参与者名单读失败**有意不加** Retry（[docs/22 §8](./22-win-share.md)）。
- 已接受的取舍（见文末表）：网络发现不可取消；主进程不按节拍轮询并推送共享状态。

### 全仓

- ✅ **带类型的 IPC 契约覆盖全部 `invoke` 通道，裸注册归零**（第三、四批，2026-12-19）：[ipc-types.ts](../src/shared/ipc-types.ts) 的 `IpcChannels` 列出应用每一个 `invoke` 通道（现 129 个），主进程全部经 `typedHandle` 注册、[preload.ts](../src/main/preload.ts) 经 `invokeChannel`，`WhaleApi` 对应方法都是 `IpcInvoke<'…'>`（现 113 处）；[typed.test.ts](../src/main/ipc/typed.test.ts) 断言 `src/main` 下裸 `ipcMain.handle('…'` 为 0。迁移中顺带修掉 3 处契约错（如 `fs:readFile` 声明返回 `ArrayBuffer` 实际给 `Uint8Array`）。**测试桩注意**：`typed.ts` 在模块加载时绑定 `ipcMain`，用 require 缓存换桩的测试必须连 `./typed` 一起忘掉。
- ✅ **`main.ts` 协议拆分**（2026-12-19，第五批）：权限策略抽成 [permissions.ts](../src/main/permissions.ts)，两个自定义 scheme 的特权声明与处理函数抽成 [protocol/](../src/main/protocol/)（`whale-file.ts` / `whale-extension.ts` / `privileged-schemes.ts`），URL 解析收敛为 `parseExtensionUrl`（空 host / 凭据 / 端口一律拒绝）；`main.ts` 只剩窗口、CSP、崩溃守卫与启动编排。
- ✅ **`folderMeta.perspective` 对未知值的处理**〔复核，干净〕：读取端 [whale-meta.ts](../src/shared/whale-meta.ts) `migrateViewMode` 把旧名迁到新名、联合之外的值一律回 `undefined`（回落全局默认视图），写入端 [folder-meta.ts](../src/main/folder-meta.ts) 不按键校验但没有读者信任原值。不改。

### 本轮核查过、结论为干净的方向（勿重复排查）

`parseApplyRequest` 与渲染层共用 `win-share-rules.ts`；`admin.shares` 与 `role.folderPath` 同出 `relatedShares(locationPath, config)`；`FOLDER_SHARE_FILE` 已登记在 [sidecar.ts](../src/main/sidecar.ts) 的 `RESERVED_META_FILES`；[config.ts](../src/main/win-share/config.ts) 只读一次配置；`probeFolderWritable` 不会把不存在的位置建出来；[run.ts](../src/main/win-share/run.ts) 的 `removePrivateFolder` 失败返回 `false` 不记日志是**有意为之**（`input.json` 已先覆写成 `{}`）；密码链路不落盘；[dnd-testing.ts](../src/renderer/services/dnd-testing.ts) 只被测试引用。子智能体给出、经核对**不成立**的两条：「win-share 的 types.ts re-export 渲染层 share-network」（文件不存在）与「`admin.shares[0]` 与 `role.folderPath` 在嵌套共享下可能不一致」（两者同源）。

### 本轮未覆盖

CI 工作流、各 `*.test.tsx` 的内部（Actions 钉 SHA 已由 P3-22 覆盖）。

---

## ✅ 已记录在 docs、不在本篇重复

| 项 | 出处 |
|---|---|
| 位置级 AES-256-GCM 加密 / 安全审计日志未做；扩展能力「全有或全无」；postMessage `targetOrigin:'*'` 收窄 | [docs/13](./13-security.md) §1/§9/§10、[docs/07 §9](./07-extensions.md) |
| mac 代码签名硬阻塞；图标资源构建(C-3)、mac 架构(C-4，可选)。Linux DE fallback 链(C-2)与递归目录监听(C-5)已于 2026-11-12 解决 | [docs/16](./16-cross-platform.md) B-1 / C-2~C-5 |
| `readSidecars` 每目录重读；`extractPdfText` 整 PDF 读内存已于 2026-11 由 `MAX_PDF_BYTES` 关闭，`loadFolderThumbnail` 的进程内缓存已于 2026-12-20 补上（P3-22） | [docs/15](./15-perf-audit.md) 已接受的取舍 / P2-1 |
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
| drawio 的厂商 stencils、侧栏图与模板全量随包（压缩后约 12 MB） | 2026-11-25 第 45 轮评估（P3-12）；所有者决定全部保留 | 删掉就少掉对应的图形库 / 模板（AWS、Cisco、网络设备等），离线场景没有别的来源；保留哪些是产品决定（`math/` 与核心 js 必须保留，`App.main()` 启动即依赖） |
| `ffmpeg-static` 整包 77.4 MB（压缩后约 19 MB）只用于视频缩略图抽帧 | 2026-11-25 第 45 轮评估（P3-12）；所有者决定保留 | 换成渲染层 `<video>` 抓帧要改缩略图架构；没有明显更小的现成分发 |
| 网络发现（`share:discoverHosts`）没有取消通道，对话框关掉后扫描照常跑完 | 2026-12-19 架构审阅（docs/22 §9） | 一次发现是有界的：TCP 扫描 450 ms 一轮、128 并发（/22 最多 1024 个地址，最多 8 轮），名称解析 16 个一批、每个最多 1.5 s，几十台主机的网段总在十秒内返回，结果不留状态；为它加一条可撤销的请求 id 要改 IPC 契约与渲染层两处，收益只是省下这几秒的一次后台扫描 |
| 共享状态没有主进程侧的轮询 / 推送，只在挂载与 `SHARE_CHANGED_EVENT` 时重问 | 2026-12-19 架构审阅（docs/22 §9） | 有了常省会话，一次状态读取约 100 ms，且同一提问共用一次；主进程定时轮询会让一个空闲的应用每几秒起一次 PowerShell 读 SMB，换来的是「用户在 Windows 里手动改了共享」这一罕见情形更快被发现，不值 |
