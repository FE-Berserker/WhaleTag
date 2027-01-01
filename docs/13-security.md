← 返回 [plan.md](../plan.md)

# 13. 安全模型

> 当前代码的安全边界、隔离策略、已知保护措施。位置级加密(AES-256-GCM)未实现,见 §9。

## 1. 进程与渲染层隔离

- `contextIsolation: true` `nodeIntegration: false` `sandbox: true`
- 渲染层**永不**直接碰 Node,只经 `window.whale`([src/main/preload.ts](../src/main/preload.ts) 经 `contextBridge.exposeInMainWorld`)
- 用户数据交给会渲染 HTML 的第三方组件时**必须在 sink 转义**:ECharts tooltip 默认 `renderMode: 'html'`(innerHTML),而标签名经 `.whale/wsd.json` 或 MCP 工具可被任意字符串污染 → 统一走 [escape-html.ts](../src/renderer/services/escape-html.ts)。只转义 HTML sink,标签显示值(React 文本节点)保持原样,否则界面会显示 `&lt;`
- 详细内容见 [docs/01-architecture.md §7](./01-architecture.md)

## 2. 写路径保护(allowedRoots)

[src/main/allowed-roots.ts](../src/main/allowed-roots.ts):

- `setAllowedRoots(roots)` 注册可写根目录(只有这些目录里的文件可被修改)
- `assertWithinAllowedRoot(filePath)` 校验路径是否落在某个 root 下
- `assertLexicallyWithinAllowedRoot(filePath)` 是**任何系统调用之前**的纯字符串闸:`path.resolve` + 前缀比较,不碰磁盘。位置外的路径直接拒,连 `stat` / `realpath` 都不会发生——对 `\\attacker.example\s\x` 这类 UNC 路径,`realpathSync` 本身就会让 Windows 发起 SMB 认证(NetNTLMv2 哈希外泄),`\\host@port\s\` 形式在 WebDAV 客户端服务运行时还能经它连到任意 host:port,错误文本与延迟都是内网探测口。`assertWithinAllowedRoot` / `isConfiguredRoot` / `isReadOnlyPath` 都以它为先手;`whale-file://` 协议处理器在 `stat` 前过它,`shell:revealPath` / `shell:revealAndSelect` 这两个"只读手势"也过它。
- **空集合 = 拒绝所有写**(fail-closed)
- `fs.realpathSync` 解析目标(不存在递归父目录再拼尾部),防 symlink 逃逸;目录的 realpath 按目录缓存,命中前每次重新 `stat` 比对 `(dev, ino)`(目录或任一祖先被换成链接 → 身份必变 → miss),链接本身仍完整解析,无 TTL([docs/15](./15-perf-audit.md))
- 大小写按平台归一:win32/darwin 折叠、linux 精确(与 [path-fold.ts](../src/main/path-fold.ts) 一致)
- 目录锁与原子写的键共用 `canonicalPathKey`([path-fold.ts](../src/main/path-fold.ts):`path.resolve` → `realpathSync` → 大小写折叠,失败时退回父目录 realpath + 文件名,永不抛),所以 junction / symlink 别名指向同一目录时仍只有一条写队列,不会两条队列各自"独占"却交错写同一批文件
- `assertWritableResolved(target)`(只给主进程自己选出的位置外路径用):`isReadOnlyPath` 只对词法上位于某个位置内的目标解析真实路径,位置外的路径直接判"非只读"且不触盘(见上面的 UNC 约束)。写入口都先过 `assertWithinAllowedRoot`,所以唯一能带着位置外路径走到写入的是原生对话框交给主进程的路径——`fs:writeBinaryFile` / `fs:writeTextFile` 对它改用本函数,解析后(含经 junction)落进只读位置照样拒绝。这条授权分支不经过 `assertWithinAllowedRoot`,所以应用自身的数据目录由导出目标的 realpath 复检(`fs-write.ts` 的 `assertExportTargetAllowed` → `assertNotProtectedDir`)另行兜住,见下文「另存」。不得用于渲染层提供的路径

**位置来历(provenance)**:`fs:setAllowedRoots` 只接受主进程记录在案的目录——用户在原生文件夹对话框里选过的(处理器在返回路径前用 [known-roots.ts](../src/main/known-roots.ts) 的 `rememberPickedRoot` 记录,持久化到 `<userData>/known-roots.json`),或「添加网络位置」经主进程原生确认且 SMB 连接成功后登记的 UNC 地址(`share:connectShare` 等待记录落盘;`IPC$` 登录不登记),或升级/首装后第一次推送时的一次性种子(TOFU,写入记录后再以记录为准)。持久化 UNC 根若缺主进程记录,只在启动后的首次位置同步对准确的共享根提供一次批量原生恢复确认(去重、最多 8 个),默认取消;首次同步之后或拒绝后不再提示,渲染层不能靠反复推送制造弹窗,首次 seed 也不会静默接受未知 UNC。UNC 信任键是纯词法 `path.resolve` + 大小写折叠,不做 realpath、不触发 SMB,因而共享可达性不会改变信任判定。其它未知目录记 `console.warn` 后丢弃,不进入 `allowedRoots`——渲染层即使被注入,也无法把 `/` 或未经原生确认的共享注册成位置。记录文件损坏或不可读时按"未 seed"重来,而不是把用户锁在门外(若该路径被目录占用,先把目录改名为 `known-roots.json.corrupt-<时间戳>` 再重新记录,否则之后每次写入都会失败);位置目录改名后旧路径不再是已知目录,需重新添加。

**只读位置**:仍会注册进 `allowedRoots` 以允许读取；`allowedRoots` 只界定“哪些位置可访问”，不等同于只读权限。**只读权限由主进程强制**：`Root.tsx` 推送 `setAllowedRoots(roots, readOnlyRoots)`，`allowed-roots.ts` 的 `isReadOnlyPath` / `assertWritable` 在文件写入、建目录、删除、移动/复制目的端、打包、sidecar 写入与删除、目录元数据、标签库描述、修订备份/恢复/清理、目录缩略图与背景的设置/清除等入口统一抛 ``Refused: the location containing this path is read-only``；MCP 变更工具复用同一批函数，因此同样被拒。渲染层 IOActions / FileList / useListCommands 守卫是第一道闸。**例外**：索引缓存(`.whale/index.db`)与缩略图缓存属可重建缓存，仍可写；legacy sidecar 迁移在只读位置直接跳过且不改名(`migrateLegacySidecars` 早返回)，避免"读一下就写盘"；日期标签迁移同样跳过只读根，不在那里写 `_migration-state.json` 标记，根目录不可读时也不重建文件夹(`migrate-date-tags.ts` 只在 `readdir` 成功后才把根算作走过)；lat/lng 旧 sidecar 的原地迁移在只读目录只在内存里返回结果(`sidecar.ts` 的 `migrateLatLngInPlace`)。

修订历史 IPC(`ext:listRevisions` / `ext:restoreRevision` / `ext:deleteRevision`)过同一闸;`restoreRevision` / `deleteRevision` 把 revision 路径绑定到所属文件的 `<dir>/.whale/revisions/` 下(revision id 只能是它的直接子项),而且**逐段 `lstat`**:[src/main/revisions.ts](../src/main/revisions.ts) 的 `assertRevisionFolderIsReal` / `resolveRevisionPath` 要求 `.whale`、`revisions`、`<id>` 三段与 revision 文件本身都不是符号链接 / junction(`InvalidRevisionPathError`)——只比较 `startsWith` 前缀时,`.whale/revisions/<id>/` 里预置的 junction 可以把"恢复"变成读任意文件、把 `rm --force`(不进回收站)变成强删任意文件。`listRevisions` 同样跳过链接条目。`ext:cleanupRevisions` 只接受有限、非负的 number，非法天数在删除前 reject。`ext:writeFile` 与 `ext:restoreRevision` 的目标文件另过 `assertNotMetaDirPath`:路径含 `.whale` 段时与其它文件操作一样被拒(`Refused: <路径> is WhaleTag's metadata folder (.whale) or lies inside it, which no file operation may change`)——此前编辑器保存通道只校验"在位置内且可写",被注入的渲染层可以借它把任意内容写进 `.whale/` 里的 `wsd.json` 等元数据文件。`ext:deleteRevision` 不在此列:它操作的 revision 路径本来就在 `.whale` 之内。详见 [docs/07-extensions.md](./07-extensions.md)。

**`.whale` 元数据目录守卫**([src/main/meta-dir.ts](../src/main/meta-dir.ts)):用户文件的路径过得了 `assertWithinAllowedRoot` / `assertWritable`,不代表由它派生的 `<dir>/.whale/…` 也过得了。位置里一个指向位置外的 junction(或符号链接目录)`<dir>/.whale` 会让 WhaleTag 把自己的元数据写到别处——索引库、sidecar、目录元数据、标签库、缩略图、递归扫描缓存、迁移标记、修订备份——而且完全绕开只读位置的闸,因为写入口校验的是用户文件的路径,不是元数据的路径。每个元数据写入漏斗在落盘前调用 `assertRealMetaPath(owner, target)`:从 `owner`(目录或位置根)起对目标的每一段 `lstat`,遇到符号链接 / junction 即抛 `MetaDirRedirectedError`(`<link> is a symbolic link or junction: WhaleTag would write its metadata outside <owner>. Replace the link with a real folder.`);某段不存在(下方尚未创建)即通过,其他 `lstat` 错误原样上抛(fail-closed)。检查从 owner 起走、不看 owner 之上的目录:位置根本身或中间目录是链接属于合法布局(重定向的"文档"、经符号链接添加的位置),那一层已由用户路径的 allowed-root 校验兜底。索引库在 worker 里打开,那里没有 allowed roots,这是它唯一的边界(`index-db.ts` 的 `getDb` / `getReadOnlyDb` 打开前都查)。

读不变、只拒写:sidecar / 目录元数据 / 标签库的读取照旧(把 `.whale` 挪到别处的极少见布局下标签仍然看得见)。索引库与递归扫描缓存是派生数据,经链接的一律当"不存在":`indexStatus` 返回 `exists: false` 并带 `error`,dir-watcher 因此不重建、也不进退避重试([docs/04](./04-search-index.md) §10)。缩略图与递归缓存的自动生成静默跳过;用户显式的设置目录缩略图 / 背景则响亮拒绝。清理类操作(`removeThumbnail`、`clearFolderThumbnail`、`invalidateRecursiveScan`、`cleanupRevisionsForLocation`)经链接不删——递归 `rm` 会删到被指向目录里的同名文件。`backupRevision` 同样拒绝,所以 `.whale` 被重定向时内置编辑器存不了盘(与恢复的既有取舍一致)。MCP 的 `whale_build_index` 在遍历之前就拒绝,`whale_roots` 把 `error` 解释成"索引不可用"而不是"未建索引"([docs/21](./21-mcp.md) §5)。

读取入口也遵守同一位置边界：`fs:readTextFile` / `fs:readFileBase64` / `fs:listDirectory` / `fs:directorySnapshot` / `fs:directoryChanges` / `fs:listDirectoryRecursive` / `folderMeta:read` 都过 `assertWithinAllowedRoot`——目录枚举同样能揭示位置外路径，递归扫描还会写 `<dir>/.whale/` 缓存，所以不能只防"读内容"；不提供无校验的 `fs:pathExists` 一类通道。目录缩略图与背景加载都会校验目录（缩略图缺图时可能自动生成并写 `.whale`），设置/清除目录缩略图与背景会校验目标目录并拒绝只读位置；source 图片由原生对话框选出、可以位于位置外，但主进程只认**自己刚交出去的那个路径**：对话框处理器在返回前用 [picked-sources.ts](../src/main/picked-sources.ts) 的 `rememberPickedFile` 记一条十分钟内有效且绑定 `image-source` / `image-export` / `text-export` 用途的凭据（错误用途的通道既不能消费也不能升级它），`setFolderThumbnail` / `setFolderBackground` 用 `isPickedFile` 消费它（一次性），渲染层自报的路径一律 `Refused: image source was not picked by the user`。"图片另存"同理：`dialog:saveImage` 选中的位置外路径授权 `fs:writeBinaryFile` 写入恰好一次，其余位置外写入照旧被拒;选中的路径本身仍过 `assertWritableResolved`,途中经 junction 落进只读位置的一律拒绝(见本节开头)。知识图谱 JSON 导出采用同一授权模型：`dialog:saveText` 只返回 `.json` 目标并授权 `fs:writeTextFile` 原子写入恰好一次（没填扩展名、或名字只以一个句点结尾时会补成 `.json`）；取消、错误扩展、`.whale`、未授权越界与只读目标均在写盘前拒绝。应用自身的数据目录（`<userData>`，由 `setProtectedDirs` 登记）对另存通道同样关闭：`dialog:saveImage` / `dialog:saveText` 在弹出前就用 `assertNotProtectedDir` 拒绝指向它的 `defaultPath`——否则系统提示框会让用户"确认覆盖"自己的位置信任记录或持久化状态；用户在对话框里另行导航进去时，`fs:writeTextFile` / `fs:writeBinaryFile` 的授权分支同样拒绝，因为该分支跳过了 `assertWithinAllowedRoot`，这一检查落在解析后的导出目标上（经 junction 进入也算）。文本与图片导出还会 realpath 目标父目录，防止 junction 把词法上普通的导出路径重定向进 `.whale` 或数据目录；`atomicWrite` 在临时文件落盘后的同步 `beforePublish` 中再检一次，失败会清理临时文件并保留旧目标。单文件缩略图(`thumbnail:get`：缓存命中直接返回，否则生成后再返回——单条 IPC，省去各自都要重跑一遍校验的两次往返)同样先校验文件路径；`fs:zipEntries` 的归档目标也校验(名字是渲染层拼的用户输入，`..\..\x.zip` 不得越界)，`fs:zipDirectory` 的目标由主进程从源路径推导、保持豁免。调系统 `zip` 时以 `-` 开头的源名一律传成 `./-name`——直接传 `-name` 会被 zip 当成命令行选项(option injection)。`index:query` / `index:advanced` / `index:advancedPage` / `index:tags` / `index:status` / `fulltext:search` / `fulltext:has` 均在访问索引前校验 root。侧车批量读（`sidecar:readManyDetailed` / `sidecar:directorySnapshot` / `sidecar:readForPathsDetailed`）同样校验——目录参数过 `assertWithinAllowedRoot`，路径列表逐个先过不触盘的词法校验，再按父目录去重、每个目录各做一次 realpath 校验（递归视图一次可读上万条路径，而真正的边界是目录：这批读取只会打开 `<dir>/.whale/` 下的文件），任一路径越界整批拒绝。

`fs:importExternal`(从系统拖入文件)的**源路径来自 preload,不来自页面**(渲染层能传任意字符串就等于把 `~/.ssh/id_rsa` 复制进位置再读回):[src/main/preload.ts](../src/main/preload.ts) 的 `importExternalFiles(files, destDir)` 对每个 `File` 调 `webUtils.getPathForFile`,只把真实拖入项的路径交给主进程(页面自造的 Blob 没有路径,被跳过,渲染层会提示跳过了几项);`WhaleApi` 上没有接收字符串路径的 `importExternal` / `getPathForFile`。主进程仍校验 `sources` 形状(非空字符串数组,否则 `Refused: import sources must be non-empty paths`)与**目标目录**的 `assertWithinAllowedRoot`。

[跨卷复制](../src/main/services/cross-volume-move.ts)在首次创建目标前保存源清单。版本 5 在最后一个文件的主数据写入前保存目标根身份、与源清单一一对应的身份摘要和该文件的相对路径。加载时拒绝身份缺失、清单数量不符、路径不匹配或混入其他写入阶段的记录。目标身份必须来自复制时的主进程，不能通过列表核对补录。加载队列时不解析磁盘上的任务路径。读取列表时，须通过两端位置与父目录身份检查才读取内容。只有原始归属凭据和两端内容均通过核验才可请求清理。提交清理清单失败时停止删除。缺少身份凭据的记录既不能调用清理，也不能通过标签重试写入。

[跨卷清理](../src/main/services/cross-volume-move.ts)只能由 `fs:resumeMoveCleanup` 按单个任务 ID 和工作流值发起。两端路径、身份和摘要全部来自主进程。清单只接受单根、父项在前、相对路径不重复的树，拒绝越界路径和链接父项。当前会话须有两端写权限，且要在[原生对话框](../src/main/move-cleanup-prompt.ts)中明确确认。恢复重新核对父目录、两端对象和内容，只按清单删除已验证的源项，目录须为空。启动、队列补存、标签重试和移除记录都不会触发文件删除。

[元数据重试](../src/main/services/metadata-retry.ts)的 `sidecar:retry` 仅接受任务 ID 列表和工作流标签值。任务由主进程写入受保护的应用数据目录，使用本地 JSON 和 `0600` 模式，Windows 依赖用户目录权限。队列读取时校验版本、路径、任务结构和身份字段，拒绝链接与多硬链接文件，提交前复查应用目录和队列文件。外部导入已取得快照时不保存来源路径。若仍需重读，拖放或剪贴板授予的读取资格不跨进程保留，重启后须先通过当前已登记位置的读取检查。重试重新校验位置与只读权限，在目录锁内和原子提交前核对文件身份。目标被替换、移动后的原名被占用或需要重读的源文件无法确认时，保留失败项。并发请求不会重复提交同一任务。中断记录只接受固定格式的临时文件名和摘要，只在目标的 `.whale/` 下核对临时文件身份，不从队列指定的位置读取或发布临时文件内容。主进程拒绝重试结果待核对的任务。

Windows 文件剪贴板保持同一边界:[file-clipboard.ts](../src/main/ipc/file-clipboard.ts) 的 `clipboard:writeFiles` 只接受绝对、存在且位于 allowedRoots 内的非 `.whale` 路径;`clipboard:hasFiles` 只返回布尔值,不向页面泄露系统路径;`clipboard:importFiles` 不接收任何源路径参数,由主进程读取系统 `FileDrop`。外部来源不是 renderer 提供路径,但普通 IPC 调用本身也不能证明真实粘贴手势,因此主进程先用原生确认框列出源名称和目标目录,只有用户确认才调用上述 `importExternal`;取消时只返回 `cancelled`,不返回来源数量或名称。页面只能选择目标目录,目标仍过 `assertWithinAllowedRoot` / `assertWritable`。系统来源与 WhaleTag 自有剪贴板都允许位于位置外,因为它们来自用户主动复制,但只有既有外部导入通道能把它们复制进位置;返回给渲染层的 `importedPaths` 全部是位置内目标路径,外部 `.whale` 条目与相对路径 / 驱动器或共享根同样被拒绝。[services/file-clipboard.ts](../src/main/services/file-clipboard.ts) 用固定 PowerShell 脚本和编码后的命令操作 Windows `FileDrop`,用户路径只以 JSON 经 stdin 传入,不拼接进脚本或命令行;子进程有 10s 超时与 32MiB 输出上限,JSON 形状异常、进程失败或平台不符均响亮失败。应用内所有权只在主进程记录最近一次成功写入的路径集合,不写磁盘。

**应用数据目录不可触碰**:位置里恰好包含 `%APPDATA%\WhaleTag`(或其它平台等价目录)时,`allowed-roots.ts` 的 `setProtectedDirs([userData])`(启动时登记;同一目录按两种拼写各登记一次——native `realpath`(展开 8.3 短名与链接,文件夹共享解析路径后用它询问)与 JS `realpath`(保留短名原样,`assertWithinAllowedRoot` 用它询问),见 [docs/09](./09-known-issues.md) §39)让 `assertLexicallyWithinAllowedRoot` / `assertWithinAllowedRoot` 对其下任何路径抛 ``Refused: … is inside the app's own data folder, which no file channel may touch``——persist 存储、`known-roots.json`(位置来历)、`approved-command-templates.json`(命令审批)都不是"被注入的渲染层可改写的文件";指向它的 junction 同样被拒。把它共享到局域网(§14)同样被拒。

写入侧还有一条同等重要的边界：`fs:move` / `fs:copy` 的源与目的地都过 `assertWithinAllowedRoot`（[fs-write.ts](../src/main/services/fs-write.ts)），与 `fs:rename` 对齐。`fs:importExternal` 的 `cp` 使用 `force: false`，避免覆盖 readdir 快照之后才出现的同名文件。批量标签写入 `sidecar:writeMany` 在提交任何目录之前先校验完整数组的每个 `filePath`（allowedRoots、位置根、只读）与元数据形状，再调用按父目录分组的聚合写；混入一个越界路径或非法元数据不会让排在其前的合法更新先落盘。

交互式打标走 `sidecar:editTags`。主进程在写入前校验整个批次的结构、路径类型、增删标签及工作流值的字符串数组。随后逐项执行与 `sidecar:write` 相同的位置边界、位置根和只读检查。拒绝的路径只返回错误，其他合规路径按目录提交，只有成功路径参与索引刷新。

`assertNotOwnSubtree(sourcePath, destPath)` 另拒"把文件夹搬进 / 复制进自己":`dest` 落在 `source` 子树内直接抛(`fs:rename` / `fs:move` / `fs:copy`,MCP 的 `whale_rename` / `whale_move` / `whale_copy` 共用同一检查)。否则会先建目标目录再搬源,留下一半副本或无限递归;`a` → `A` 这种同条目大小写改名仍交给"目标已存在"检查。

**`.whale` 元数据目录对所有文件操作关闭**：[meta-dir.ts](../src/main/meta-dir.ts) 的 `hasMetaDirSegment` 在 [fs-write.ts](../src/main/services/fs-write.ts) 的每个写入口（create / delete / rename / move / copy / import / zip，源与目标两端）做纯词法检查，在 `assertWithinAllowedRoot` 之前运行。列表与搜索都不显示该目录：把文件搬进去等于让它消失（同名 `index.db` 还会翻转 MCP 的索引判断），改名或删除目录本身则连同整目录标签与修订备份的唯一副本一起丢。`fs.cp` 统一传 `verbatimSymlinks: true`：默认行为会把树内的相对链接解析成指向**旧树**的绝对路径，跨盘移动后旧树随即被删，链接就断了。

**位置根本身不是条目**：[allowed-roots.ts](../src/main/allowed-roots.ts) 的 `assertNotLocationRoot` 拒绝把已配置的位置根当成待操作对象，IPC（`fs:delete` / `fs:rename` / `fs:move` / `fs:copy` / `sidecar:write` / `sidecar:writeMany` / `sidecar:editTags`）与 MCP 工具共用这一检查——删除/移动/改名整块位置是界面从不提供的"整套工作区"动作，且根的 sidecar 会写到 `dirname(root)/.whale/`（边界外）。`fs:rename` 与 `fs:move` 对**目标端**同样拒绝：位置仍已配置但目录暂时不在（盘未挂载、上级目录在应用外改名）时，"目标已存在"预检看不到任何东西，不拒绝就会把条目放到工作区路径本身。`fs:zipDirectory` 保持豁免：它把归档放在源的兄弟目录，正是"打包整个位置"的正常语义（见 [fs-write.ts](../src/main/services/fs-write.ts) 注释）。

详见 [docs/02-file-io.md §6](./02-file-io.md)。

**示例位置**　[首次启动处理器](../src/main/ipc/onboarding.ts) 通过原生选择框获取父目录并解析物理路径。主进程逐段检查示例根、`.whale` 及内容包派生的路径，遇到符号链接或 Windows 目录联接即拒绝。已存在的库通过检查后才登记为可信位置。补齐时重新检查父目录、语言包和库标记，创建、补齐和清理均遵守应用数据目录保护和只读位置设置。

## 3. CSP

[src/main/main.ts](../src/main/main.ts) 主进程:

- `onHeadersReceived` 设 renderer CSP(`default-src 'self'; img-src 'self' https: http: data: blob: ...;` 等)。**策略只有一份**:[src/shared/shell-csp.ts](../src/shared/shell-csp.ts) 的 `buildShellCsp({ development })` 同时生成这个响应头与 webpack 烤进 `dist/renderer/index.html` 的 `<meta>`(浏览器取两者交集,而 meta 才是生产环境真正生效的那份);`shell-csp.test.ts` 守住三个投递点都从这个函数取值。
- **跳过 `whale-extension://` 响应** —— 不叠加主窗口策略(对扩展过严),但扩展页也不是裸奔:见下一条

`whale-extension://` 协议:

- `registerSchemesAsPrivileged([{ scheme: 'whale-extension', privileges: { standard: true, secure: true } }])` 在 `app.ready` 之前（[protocol/privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts)）
- 没这条 → origin opaque → `document.cookie` 抛 `SecurityError`,drawio/excalidraw 等双层 iframe 加载失败
- `protocol.handle('whale-extension', ...)` 对 `text/html` 响应下发 **per-extension CSP 响应头**(来源仍是 [src/extensions/shared/csp-policy.json](../src/extensions/shared/csp-policy.json),构建期生成 `dist/extensions/csp-policy.generated.json`,主进程经 [src/main/extension-csp.ts](../src/main/extension-csp.ts) 读取并替换 `__APP_ORIGIN__`)。这是 `frame-ancestors` 唯一可执行通道:生产父级 origin 为 `file:`(scheme source;`file://` 非法被忽略),开发为 `http://localhost:4002`,策略为 `'self' <app-origin>`——`'self'` 供 drawio 同源内层 iframe,app-origin 供 Whale 壳页,其它页面无法嵌入扩展
- **fail-closed**:清单缺失/损坏 → `console.warn` 后用内置 baseline 继续服务;未知扩展 id 回退 baseline 且每 id 只 warn 一次(宁可白屏也不静默放行);能成为文档的响应(`text/html`,以及被直接导航时的 `image/svg+xml`,见 `isScriptableDocumentMime`)带该头,脚本 / 样式 / worker 响应不带(浏览器本就忽略,限制性策略还会掐断 worker 自己的 fetch)
- 协议错误体不含本机路径:`resolveExtensionRequest` 的 500 只回错误码(`whale-extension realpath failed: EACCES`),Node 错误消息里的绝对安装路径不出主进程

`whale-file://` 协议:

- 每个响应都带 `X-Content-Type-Options: nosniff` 与文档策略 CSP `default-src 'none'; style-src 'unsafe-inline'; sandbox`([whale-file-headers.ts](../src/main/whale-file-headers.ts))。这个协议只为给 `<img>` / `<video>` / `fetch()` 喂字节,不该成为页面,而渲染层 CSP 不该是唯一的一道:前者阻止文本类型被内容嗅探提升成可脚本化的文档(`mimeForPath` 按扩展名标注 `text/html` 等类型,所以缺扩展名的图片仍是 `application/octet-stream`、照常嗅探成图片显示),后者只在响应被当作文档加载时生效——届时文档无 origin、无脚本、无表单。子资源加载忽略 `sandbox` 指令,Range 逻辑([protocol-range.ts](../src/main/protocol-range.ts))不受影响
- 特权注册含 `corsEnabled`([privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts)):渲染层 `fetch('whale-file://…')`(灯箱图片的 Blob + object URL 缓存)需要它,否则 Chromium 以「Cross origin requests are only supported for protocol schemes…」直接拒绝。该授权对所有能发请求的文档生效,边界由 CSP 把关——壳页 `connect-src` 含 `whale-file:`,而扩展 baseline 与所有扩展策略的 `connect-src` 都不含([csp-policy.json](../src/extensions/shared/csp-policy.json)),所以扩展 iframe 仍不能 fetch 文件字节(只能经 postMessage 拿 data URL,见 [docs/20 §3](./20-relative-links.md))

## 4. 扩展 iframe 沙箱

- `sandbox = 'allow-same-origin allow-scripts allow-modals allow-downloads'`
- 主进程只接受 `event.source === iframe.contentWindow` **且 `event.origin === whale-extension://<extId>`** 的消息([extension-types.ts](../src/shared/extension-types.ts) `extensionOrigin`):frame 永远可以导航自己,而它的 WindowProxy 在导航后不变——只比 `source`,一个把自己重定向到远程站点的扩展仍能冒充自己向宿主发消息
- 主进程 `will-frame-navigate`([frame-navigation.ts](../src/main/frame-navigation.ts))把子 frame 钉在 CSP `frame-src` 已允许的 scheme 上(`whale-extension:` / `about:` / `blob:`),其它目标 `preventDefault`。CSP `frame-src` 与这份列表都不含 `data:`:没有任何扩展需要 `data:` frame,它是唯一一条与扩展协议无关的"任意内容"通道;两份列表分别由 `shell-csp.test.ts` 与 `frame-navigation.test.ts` 守住
- 每个扩展 HTML 自带严格 CSP meta(`script-src 'self' whale-extension://*`,不内联 handler);`frame-ancestors` 不在 meta 里(该指令经 meta 被浏览器忽略且每次加载打 console error),只由协议响应头下发(含生效的 `frame-ancestors 'self' <app-origin>`,见 §3)

## 5. 数据层

- **示例说明恢复**　[主进程](../src/main/sample-guide-migration.ts)根据示例库根和内置语言包推导两个文件名。自动恢复仅处理已登记且当前授权的示例位置，待只读列表生效后再执行。私有记录以路径摘要命名，校验记录完整性并拒绝链接及多硬链接记录。每次发布和移除前复核目录、权限、两端文件和标签，不接受渲染层提交的清理路径。详见[中断恢复](./02-file-io.md#guide-recovery)。
- **旧说明手动核对**　`onboarding:listLegacyGuides` 不接收路径。[核对会话](../src/main/guide-review.ts)按请求窗口隔离，返回五分钟内有效的一次性随机凭据。重新扫描会撤销旧凭据。`onboarding:confirmLegacyGuide` 只接收凭据，主进程在发起窗口显示由真实路径生成的原生确认框，默认取消。关闭窗口、文件替换、权限撤销或两端标签变更都会阻止继续清理。已持久化的迁移由原恢复流程处理。
- **配置与回执**　[主进程 IPC](../src/main/ipc/persist.ts) 在映射文件名之前校验键名。渲染层仅可向 `persist:whale-root` 写入字符串。读和删除也接受 `collection-` 加 32 位小写十六进制编号，供恢复和确认回执。只有主进程的集合日志可以创建或更新回执。其他键名一律拒绝。
- 配置、备份及回执使用应用数据目录下的真实 `persist` 子目录和单链接普通文件。读取异常会暂停持久化，写入时先同步临时文件，再核对原文件是否变化并发布。详见[文件读写 §8](./02-file-io.md)。
- **sidecar**:标签 / 描述 / 颜色走 `.whale/wsd.json` 目录级聚合,不嵌入文件名
- 路径存储为相对路径(便于整体迁移)

## 6. 外部链接

- 扩展内的 `<a href="https://...">` 点击 → `window.whaleExt.postMessage({ type: 'openLinkExternally', url })` → 主进程 `shell.openExternal`
- 不在应用内导航,不在扩展内直接跳转
- 主窗口 `will-navigate` 锁定:渲染层无法把窗口导航到任意外部页面——preload 桥(`window.whale`)会随导航留在新页面,等同于把全套 IPC 交给目标页。dev 仅放行 dev server origin(HMR reload 不触发 will-navigate),生产全部 `preventDefault`;外链仍走 `setWindowOpenHandler` → `shell.openExternal`。

## 7. Trash

- 删除默认走 `shell.trashItem`(系统回收站),可恢复
- 设置 `deleteToTrash: false`(redux-persist 设置项)才走 `fs.rm` 永久删除
- 永久删除在主进程再过一道**原生确认**([permanent-delete.ts](../src/main/permanent-delete.ts)):应用内的确认框只是第一道,主进程不信任渲染层的"已确认"。`fs:delete` 在 `useTrash=false` 时没有有效授权就 `dialog.showMessageBox`(默认按钮与取消按钮都是 Cancel),取消抛 `DELETE_CANCELLED`、一个字节不动;授权按 `(sender, 规范化路径)` 记,5 分钟过期,用一次即焚,别的窗口、别的路径用不了。渲染层的应用内确认通过后先调 `fs:confirmPermanentDelete` 登记授权,随后的 `fs:delete` 才不弹框。唯一会连问两次的情形是"移到回收站意外失败后回退永久删除"(原因写在应用内那一道,主进程那一道兜底)
- Windows 上没有回收站的卷(UNC 共享、映射网络盘、U 盘 / SD 卡等可移动盘、光驱)上 `shell.trashItem` 会永久删除却照样报成功;主进程 `deletePath` 在这些卷上抛 `TRASH_UNAVAILABLE` 且不删除任何东西,渲染层删除前经 `fs:trashAvailable` 得知后不弹应用内确认框,直接走上面那道原生"永久删除"确认(见 [docs/02](./02-file-io.md))。卷类型查询失败或未知时按"有回收站"处理,不缓存
- toast 提供"打开回收站"按钮

## 8. 用户自定义 shell 命令(设置 → 命令)

用户在设置里录入命令行模板(如 `python process.py ${path}`),右键文件/文件夹 → "命令" 子菜单运行,弹**新终端窗口**显示输出。本地优先 power-user 能力,安全模型见 [src/main/shell-command.ts](../src/main/shell-command.ts):

- **菜单形态**:"命令"是右键菜单里**单项父条目**(Terminal 图标 + 右侧 ▸),悬停/点击在其右缘开**飞窗子菜单**列出全部适用命令(各带 Terminal 图标,模板作原生 tooltip)——命令再多也不撑长主菜单。实现在 [EntryContextMenu.tsx](../src/renderer/components/EntryContextMenu.tsx)(flyout 复用 GanttEntryMenu 的兄弟 `<Menu anchorEl>` 模式,悬停开 + 250ms 关窗宽限计时器防斜线误关;flyout Modal root 须设 `pointer-events:none`(paper 恢复 `auto`),否则全屏 root 层盖住父菜单项 → 幻影 mouseLeave/Enter 循环 = 飞窗闪烁)。

- **opt-in**:模板存 redux-persist `settings.userCommands`(默认空 `[]`),未配置则右键菜单不显示"命令"子菜单。
- **路径不可信,模板可信**:模板是用户显式录入;被替换进去的**文件路径**不可信(文件名可能含 `&` `|` `"` `%` 元字符 → 命令注入)。"可信"的前提是它确实来自设置——主进程只执行被推送过的模板(见下一条)。不过"来自设置"只是必要条件:首次运行某个模板时主进程还会弹一次原生确认(见下一条)。
- **主进程做替换 + 引号**:renderer 只传 `{ template, targetPath }`;主进程 `runUserCommand` 把 `${path}` / `${dir}` / `${name}` 替换成**加好引号的值**再拼命令。renderer 永不构造 shell 字符串。
- **引号复用** [shell-quote.ts](../src/main/shell-quote.ts) 的 `quotePathForShell` —— win32 走 cmd 双引号 + 内嵌 `"` 翻倍,POSIX 单引号 close-reopen。
- **`assertWithinAllowedRoot(targetPath)` 在 IPC 入口**(`shell:runCommand`,[shell.ts](../src/main/ipc/shell.ts))—— 拒配置位置外的路径 / symlink 逃逸 / 未注册根(fail-closed),对齐 `fs:rename` / `fs:delete`。
- **模板白名单 + 主进程一次性授权**:渲染层在启动(`PersistGate` 之后)与设置变更时把 `settings.userCommands` 的模板串推给主进程(`shell:setCommandTemplates`,[UserCommandTemplateSync.tsx](../src/renderer/components/UserCommandTemplateSync.tsx));但"渲染层说这是用户配置的"**不构成**授权——被注入的渲染层可以推任意模板。因此 `shell:runCommand` 在真正 spawn 前由**主进程**弹原生对话框展示完整命令并等待用户 Allow;批准按模板串持久化到 `<userData>/approved-command-templates.json`(tmp + rename 原子写),同一模板只问一次,编辑模板即重新询问。拒绝或对话框不可用 → 抛 `COMMAND_NOT_APPROVED`(fail-closed,[shell-types.ts](../src/shared/shell-types.ts))。两层合起来:名单负责"不越出设置",对话框负责"用户真的点了同意"([shell.ts](../src/main/ipc/shell.ts))。`runUserCommand` 自身仍只执行名单内模板,其余抛 `COMMAND_NOT_ALLOWED`([shell-command.ts](../src/main/shell-command.ts))。
- **Windows `%` 拒绝**:cmd 默认下 `"..."` 内的 `%VAR%` 仍展开(`%%` 只在 .bat 内有效,`cmd /k` 内不可靠转义)→ 路径含 `%` 直接拒,renderer toast 报 `commandPathBlocked`。`!`(delayed expansion 关)放行。详见 [docs/09 §22](./09-known-issues.md)。
- **`spawn` + `detached` + `child.unref()`**(fire-and-forget,新终端窗口归用户);永不 `exec`。macOS 走 `osascript`,脚本字符串**先双写 `\` 再转义 `"`**(顺序反了会让命令里的反斜杠吃掉转义);终端进程 spawn 失败(`error` 事件)reject 到渲染层,不返回 `{ ok: true }` 假装启动成功。**macOS 还等真实退出码**:Automation 权限被拒 / 终端缺失 / AppleScript 报错都发生在 spawn 之后,非 0 退出 reject 并附 stderr 末尾(最多 4KB);Windows 的 `cmd /k` 窗口常驻不退出,仍只等 `spawn`。
- **不按只读位置拒绝**:命令是用户显式 opt-in 的外部进程(可能只读分析),只保留 `assertWithinAllowedRoot` 这道基础闸。

## 9. 已知不在范围

| 项 | 状态 | 说明 |
|---|---|---|
| **位置级加密**(AES-256-GCM + scrypt) | ❌ 不实现 | 主进程 `crypto:` 模块未写;只在调研阶段;生产用户没强需求 |
| **云存储加密** | 🚫 不实现 | 云存储本身(S3 / WebDAV)不在范围 |
| **导入 / 导出** | 🚫 不实现 | 配置 / 标签库 / 位置 JSON 备份 与 `.ts → .whale` 迁移工具均不做 |
| **安全审计日志** | ⏳ 未做 | 用户没强需求 |
| **应用自带的局域网文件服务** | 🚫 不实现 | 不内置 HTTP 文件服务;局域网访问由 Windows 自己的 SMB 共享提供(§14),传输与认证交给系统 |

> 任何"安全加强"需求先列到对应模块文档的"已知取舍 / 遗留"或新章节,不开"未来加密"段。

## 10. 读侧边界

<a id="collection-root"></a>

**智能集合的位置检查**　[`fs:checkLocationRoot`](../src/main/ipc/fs-read.ts) 仅接受与注册时完全一致的根路径。[主进程](../src/main/allowed-roots.ts)在文件系统访问前先检查注册记录、路径范围与受保护目录，异步解析真实路径后再核对该位置原先的目标及受保护目录。即使链接改指另一个已注册根也拒绝。通过后只打开并关闭目录，返回时再次核对注册状态。检查结果不授予权限，查询与写入仍各自校验。

**智能集合写入**　[`collection:canEdit`、`collection:editTags` 与 `collection:refreshIndex`](../src/main/collection-tags.ts)各自核对已注册真实根、写入权限及卷类型。Windows 重新查询盘符类型，拒绝 UNC、设备路径、映射盘和无法识别的卷。POSIX 只接受可识别的本机挂载源。Whale 共享角色、共享标记、跨设备目录、链接、只读位置与位置根条目均受限制。界面隐藏编辑入口不能替代主进程校验。

批次中的路径必须在绑定根内且唯一，不得进入 `.whale`。以[索引阶段取得的文件标识](./04-search-index.md)为准，同时核对类型、大小、毫秒修改时间和有效标签。取目录锁后复核[标签归属](./03-tagging.md)和文件状态。每次发布元数据前再次核对身份，包括 Windows 占用退避后的每次重试。缺少标识、同名对象已更换、已有元数据绑定其他标识时拒绝该项。编辑器原子保存也可能改变标识，需在原目录核对标签归属后重新选择。目录锁协调 Whale 的写入，外部应用仍可能在最终检查与元数据替换之间改动原文件。

[旧索引补全](../src/main/collection-page.ts)只从集合当前页命中提取路径。主进程检查本机可写根、目录、共享标记和条目边界，工作进程再次检查链接、卷、路径拼写和归属。仅补全经核实的现有行，不接收渲染层指定的任意补全路径。无法核实的项仍不能打标。重试不会采用补全得到的新身份。

[写入前检查](../src/main/collection-journal.ts)核对磁盘中的集合、位置、操作编号、路径与原文件标识。每次操作使用新的随机编号，回执文件名只接受 32 位小写十六进制编号。[启动时](../src/renderer/store/collection-journal.ts)校验回执与原记录的编号、位置、集合、路径和数量。待核对项的凭据只取自写入前记录。手动重试使用原始文件快照，主进程仍执行全部写入检查。

[自动核对](../src/main/collection-tags.ts)经 `collection:verifyTags` 重查本机可写位置、路径边界、链接与共享限制。提交摘要只用于识别对应操作，不能代替访问检查。`collection:reviewTags` 对旧记录采用相同的位置和路径约束，一次读取最多 20 条，拒绝重复路径。只读核对不获取写锁、不迁移元数据，不会自动打标。状态不明或仅索引失败的路径不进入写入队列。旧记录的定向刷新不删除子树。普通手动刷新可从索引中清理已确认缺失的文件和子目录，仍须核对位置根、现存祖先目录和访问边界。

[回执临时文件清理](./02-file-io.md#collection-receipt)限持有单实例锁的本机配置，自动清理仅依据启动快照中能核实的在途操作。人工核对经 `persist:listReceiptTemps` 取得摘要和可执行操作，`persist:manageReceiptTemp` 只接收最近一轮扫描发放的一次性随机令牌和指定动作。渲染层不能传入路径、读取回执正文或指定移动目的地。主进程串行执行，操作前复查本机目录、进程、文件身份、内容摘要及来源。确认前被替换的文件或失效令牌须重新核对。无法确认归属的文件不允许移到回收站，普通临时文件、正式回执、配置备份和共享目录不参与移动。

[中断移动的恢复](./02-file-io.md#collection-receipt)只允许当前配置目录的原名与受控隔离目录内唯一同名项构成双链接。启动时只读取单链接普通文件中的[操作意图](../src/main/collection-move-intent.ts)，上限 512 字节。逐项复核记录格式、校验值、会话边界、方向、目录和文件身份及内容摘要。文件名摘要只能阻止误清理，不能授权移动。缺失、损坏或冲突的意图不能自动决定方向，核实安全的双链接只向人工核对提供 `keepOriginal` 与 `keepIsolated`。第三条链接、额外目录项或身份不符时停止。自动恢复不调用回收站，启动清理和正式回执校验仍要求单链接。

读操作与写操作一样受 `assertWithinAllowedRoot` 约束（§2），默认拒绝位置外路径：

- `fs:readTextFile` / `fs:readFileBase64` 在 handler 入口校验（[fs-read.ts](../src/main/ipc/fs-read.ts)；返回二进制的 `fs:readFile` 通道已移除——渲染层没有调用方，媒体一律走 `whale-file://` 流，其余用 base64）；打开文件、灯箱、搜索命中与扩展嵌图都只能读位置内文件。
- `fs:openNative` 使用同一位置闸；扩展的 `openLinkExternally` 与 `openNative` 消息也汇入这里。扩展的 `file://` 链接先经 `fileURLToPath` 还原，再校验真实路径。
- **启动类文件先问用户**（[executable-launch.ts](../src/main/executable-launch.ts)）：位置闸不能替代执行审批。`fs:openNative` 按平台扩展名、`PATHEXT` / 执行位，以及 Win32 尾随点 / 空格和 NTFS 备用数据流识别程序或脚本；命中后由主进程弹原生对话框，默认按钮与 Esc 都是 Cancel，用户同意才调用 `shell.openPath`。取消是静默 no-op，普通文档仍直接打开。
- `exif:extractGps` / `exif:load-processed` / `exif:mark-processed-many` / `exif:clear-processed` 同样过闸（[search-index.ts](../src/main/ipc/search-index.ts)）。
- **遗留**：扩展能力是“全有或全无”，manifest 尚无 permissions / capabilities 字段，所有内置扩展共享宿主能力面。引入第三方 / 用户扩展前，必须按 manifest 声明的能力白名单放行 `request*` 消息类型。

## 11. 本地 MCP 服务器(0.5.0)

外部 AI 客户端的文件操作入口(详见 [./21-mcp.md](./21-mcp.md)):

- 只监听 `127.0.0.1`,默认关闭;每个请求必须携带 Bearer token(`timingSafeEqual` 比较,设置页可再生成);token 优先经 OS 密钥库(`safeStorage`)加密落盘,无可用密钥库时回退明文并在配置里标记(`tokenStorage`),旧明文配置下次写入自动迁移;Host 头必须是回环自身(先于 401 返回 403,防 DNS rebinding)。
- 所有工具路径过 `assertWithinAllowedRoot`;rename/move/copy 的源与目的地都必须在 roots 内(`assertBothEndsInside`),与渲染层 IPC 一致。
- 写操作分级:sidecar 级(标签/描述)与全部文件级操作(rename/move/copy/zip/create)免审批——它们不会移除已有数据,且仍在 allowedRoots 等守卫之内;只有**删除文件(`whale_delete_files`)**与**添加位置**(`whale_add_location`,它决定免审批写入能落在哪些目录)显示原生右下角系统 Toast 并同步推送应用内弹窗,主窗口最小化、未聚焦或已关闭(应用仍运行)时请求仍可见。Windows/macOS 的 Toast 动作 0=拒绝、1=允许,**只有显式允许动作可放行**;**添加位置的 Toast 不带按钮**——路径不在 Toast 里,一键放行等于批准一个用户没见过的目录,只能在点击正文打开的详情窗口里作答(删除到回收站保留快捷按钮,永久删除另有原生确认);Toast 正文只含工具与摘要,不含路径,避免锁屏和通知中心历史泄露;点击正文仅打开非置顶详情窗口查看完整路径。**手动消除 Toast / 通知投递失败 / 关闭详情 / 加载或 preload 失败 / 渲染进程崩溃 / 60s 超时 / 拒绝一律视为拒绝**(fail-closed);Toast 转入通知中心不提前结算,60s 队列时钟仍是唯一超时依据。系统通知不可用时回退应用内弹窗,两者都不可用立即拒绝。详情窗口保持安全三件套,专用 preload 只暴露接收请求与提交作答两个方法;不可信参数经 IPC 传递并写入 `textContent`,不插值进 HTML,导航与新窗口均被拒绝。任一界面作答后同步关闭通知、详情与应用内副本,重复作答无效;只有应用窗口与当前详情窗口可调用审批作答/读取 IPC,主进程同时校验 sender 与参数类型。免审批与审批一样不绕过 allowedRoots、位置 root、只读、禁止覆盖或禁止移入自身等守卫——allowedRoots 围栏是唯一边界,审批不是文件操作的第二道防线。弹窗里展示的 `summary` 与每条 `details` 都先过 `visibleApprovalText`(控制字符与 bidi 覆盖字符换成 U+FFFD)——否则文件名里的双向覆盖符能把"允许 / 拒绝"的显示顺序翻过来。
- 只读模式(默认开)拒绝一切变更工具;删除默认仅回收站。`whale_delete_files` 的可选 `permanent: true` 是客户端对不可恢复删除的显式请求,不是失败时的自动回退:正常 MCP 审批之外,主进程还调用 `confirmPermanentDelete` 弹出列出条目、默认取消的原生确认;任一道拒绝或取消都不删。原生确认后及每一项删除前都检查全局只读,逐项删除仍由 `deletePath` 复查 allowedRoots、位置只读、`.whale` 与位置 root;原生框只选未销毁的应用窗口作父窗口,审批详情窗口除外,没有可用窗口时独立显示。原生框中的条目名与 MCP 审批一样替换控制字符和 bidi 覆盖符。
- JSON-RPC batch 元素数上限 32(`MAX_BATCH_ELEMENTS`,[mcp-http.ts](../src/main/mcp/mcp-http.ts)):4 MiB body 上限单独不足以阻止单请求塞入十万条小调用串行占用主线程;超限 413。
- MCP 配置在 POSIX 上以 `0o600` 落盘(见 §12):无可用密钥库时该文件含明文 bearer token,不能让同机其他用户读到。

## 12. 进程权限与敏感文件模式

- **权限默认拒绝、按真实用途精确放行**:[permissions.ts](../src/main/permissions.ts) 的 `createApplicationPermissionHandlers` 让 permission request / check 共用 fail-closed 策略。只有主界面的 `clipboard-sanitized-write`、`image-viewer` 的 `fullscreen` 可放行,而且必须同时满足:请求来自当前主窗口的 `webContents`、顶层页面是开发服务器或打包后的精确 renderer URL、frame URL / origin 与主界面或对应扩展精确匹配;扩展 iframe 还校验 `embeddingOrigin`。摄像头 / 麦克风 / 定位 / 通知 / MIDI、外站与相似域、任意 `file://`、其他扩展及异常路径一律拒绝。
- **敏感文件 0600 与日志保留上界**:`<userData>/crash.log` 与 MCP 配置(`mcp-config.json`,可能含明文 bearer token)在 POSIX 上以 `0o600` 落盘([crash-guard.ts](../src/main/crash-guard.ts)、[mcp-config.ts](../src/main/mcp/mcp-config.ts) 经 [atomic-write.ts](../src/main/atomic-write.ts) 的 `AtomicWriteOptions.mode`)。crash.log 先打开 fd,**写前** `fchmodSync(fd, 0o600)` 收紧已存在的宽权限文件,再追加并关闭;chmod 失败时不写入本次敏感内容,外层 best-effort 崩溃处理仍继续。活动日志追加后若将超过 1 MiB 会先轮换为唯一 `crash.log.1`,不截断单条记录;轮换失败会警告并继续保留当前记录。MCP 配置经 atomic-write 在同一 fd 上 `chmod(mode)`,并于 datasync、close 与 rename 前完成;权限强化失败会上抛、清理 tmp 且不替换原文件,不静默以宽权限发布。Windows 跳过 POSIX mode。
- **崩溃日志脱敏**:主进程致命异常与 renderer 上报都先过 `sanitizeErrorDetail` 再写盘 / 弹窗:任意详情归一为字符串、去控制字符、截断到 4000 字符,并把 home 目录前缀替换成 `~`——崩溃报告常被贴进 issue,原始 stack 的绝对路径会把账号名一起带出去。
- **已接受取舍与边界**：① CSP `img-src` 保留 `http(s)`，供 Mapique 加载 OSM / 用户自建瓦片；扩展 iframe 另受自身 CSP 约束。② 目录缩略图 / 背景的 source 必须由 `dialog:openImageFile` 登记为用户真正选中的路径，`setFolderThumbnail` / `setFolderBackground` 只接受一次。③ `whale-file://` 的单字母 host 按 Windows 盘符解析，因为 Chromium 会把 `whale-file:///C:/…` 归一为 `whale-file://c/…`；多字母 host 才按 UNC 服务器名处理。该歧义来自 URL 空间，解析后仍须过位置闸。

## 13. 第三方依赖审计与残余告示

- 直接依赖钉在 `electron@42.11.18`、`electron-builder@26.18.0`、`concurrently@9.2.5`、`rimraf@6.1.4`、`webpack-dev-server@5.2.7`，兼容的传递补丁经不带 `--force` 的 `npm audit fix` 更新；overrides 只做窄覆盖：`electron-updater` 内嵌的 `semver@7.8.5` 用嵌套 override `"electron-updater": { "semver": "^7.8.6" }` 修掉（不顶替顶层 semver，避免波及 semver 5 / 6 的消费者），Excalidraw 传递链见下一条。
- **窄范围传递覆盖与实际共享面**：[package.json](../package.json) 只在 `chevrotain`、`@chevrotain/gast`、`@chevrotain/cst-dts-gen` 三条依赖边上声明 `lodash-es@4.18.1`，但 npm 析取后全树共享同一份 4.18.1，因此实际消费者还包括 `chevrotain-allstar` 和 Mermaid 的 `dagre-d3-es`，不能把它们排除在验证范围外。4.18.0 被上游标为坏版本，未采用。
- Excalidraw 直接使用 `nanoid@3.3.20`，只在 `@excalidraw/mermaid-to-excalidraw` 下面覆盖成 `5.1.16`。转换器使用 ESM 命名导入和无参数的 `nanoid()`。检查这条依赖时应同时验证 `npm ls nanoid --omit=dev` 和实际的 Mermaid 插入、保存、回读。锁文件将 Mermaid、更新器及 MCP 使用的传递依赖分别固定在 `es-toolkit@1.54.0`、`js-yaml@4.3.3` 和 `hono@4.13.28`。
- **翻译资源**　[i18next 安全公告](https://github.com/advisories/GHSA-6jcc-5g8w-32mx)涉及翻译包的递归合并。应用使用 `i18next@26.7.2` 和 `react-i18next@13.5.0`。[语言加载器](../src/renderer/i18n.ts)只注册随应用发布的词典，使用支持列表选择加载函数，注册整个命名空间时不启用深度合并。用户文件和扩展内容不提供翻译资源。
- **公式渲染**　[KaTeX 安全公告](https://github.com/advisories/GHSA-238p-pmpm-9mq7)涉及渲染选项受到原型污染等外部条件。Excalidraw 的 Mermaid 预览可触发公式渲染。Mermaid 的 `mermaid.core.mjs` 路径动态导入 KaTeX，[依赖配置](../package.json)仅在 Mermaid 下指定修复版 `katex@0.18.10`。核对依赖树后，还需用带公式的图验证实际加载的扩展分块、插入及保存回读。
- **可达性边界**：mte 2.2.2 的发布代码没有引用其顶层 `@mermaid-js/parser@0.6.3` 声明；Mermaid 自身按需图类型使用另一套嵌套 parser。对覆盖后的实际共享消费者——chevrotain、gast、cst-dts-gen、chevrotain-allstar 与 dagre-d3-es——检查其 `lodash-es` 导入，未命中告示要求的危险 template/unset/omit/pullAt 调用，因此该覆盖属于深度防御，不宣称已修复已证明可远程利用的 high。上游 TTD/粘贴路径仍用 `import()` 条件执行；生产扩展是每扩展独立 compiler、`dynamicImportMode='lazy'` 且 `splitChunks={chunks:'async'}`，代码进入随包本地 `<extId>/chunks/` 异步 chunk，不是从公网按需下载独立网络 chunk。真实 Excalidraw/Mermaid 冒烟负责验证这些 URL 与 CSP。
- **ECharts 与词云**　[上游公告](https://github.com/advisories/GHSA-fgmj-fm8m-jvvx)涉及 `lines` 系列默认提示框处理数据名称的方式。运行时审计在 ECharts 和依赖它的词云插件上各报告一次。[渲染层](../src/renderer/services/echarts-setup.ts)只注册实际使用的系列，知识图谱使用 `graph`，没有注册 `LinesChart`。[注册表测试](../src/renderer/services/echarts-setup.test.ts)检查这一边界。名称进入自定义 HTML 提示框前仍经 [escapeHtml](../src/renderer/services/escape-html.ts) 转义。`echarts-wordcloud@2.1.0` 要求 `echarts@^5.0.1`，与上游修复版 6.1.0 的依赖解析冲突。当前保留 5.6.0，新增系列或改动注册方式时须重新核对。
- 其余完整树节点来自 drawio-offline 的旧 electron-updater、electron-builder / typescript-eslint 的 minimatch、webpack-dev-server / sockjs 的 uuid 等开发或构建链。它们不进入运行时白名单；对构建配置受信、dev server 仅本机使用的当前模型，不采用跨 major 降级或强制 overrides。后续上游出现同线修复时再收敛。
- 审计数量按受影响依赖节点计，不等于独立漏洞数量，且随依赖解析结果变化，本文不固定记录总数。当前结果以 `npm audit` 与 `npm run audit` 的实际输出为准；CI 的 `runtime-audit` 作业只检查运行时依赖，只报告、不拦截。

## 14. Windows 文件夹共享

设置里可以把若干个文件夹交给 Windows 自己的 SMB 服务共享出去(共享文件夹列表 / 所有共享共用的一份共享用户名单 / 每个共享的访问表 / 密码),功能行为见 [./22-win-share.md](./22-win-share.md)。应用没有任何网络监听参与其中——传输与认证由系统提供;这一节只记 WhaleTag 这一侧的边界:

- **一次 UAC,一次应用**:共享配置与系统共享 / 账户的写操作只有 `share:apply`,主进程把一份请求(改共享列表、只改名单,或只改某一个共享的访问表)交给一段提权 PowerShell 一次做完;UAC 被拒即取消,不保存共享配置(载荷在此之前已写进一次性临时目录,见下面的「密码不持久保存」)。
- **载荷不可信**:主进程 `parseApplyRequest` 重新校验形状、字符集与长度(与渲染层共用 [win-share-rules.ts](../src/shared/win-share-rules.ts)),文件夹必须 `realpathSync.native` 后存在且是目录;路径还必须不是 UNC 或设备命名空间(`isNetworkOrDevicePath`,在触盘之前拒绝)——解析网络路径本身就会用当前登录身份向载荷指名的主机开一次 SMB 会话,而 Windows 只能共享本机的文件夹;提权脚本里对共享名 / 账户名再按同一套规则(字符集、保留名、尾 `$` / 尾点)校验一次——两份实现由 [scripts.test.ts](../src/main/win-share/scripts.test.ts) 的同一组测试向量锁定,并从每个要共享的文件夹向上查一遍链接(junction / symlink / 挂载点):主进程校验与 UAC 之间被换成链接的文件夹整次拒绝,什么都不改。`share:apply` 同一时刻只跑一个(`withLock`),两次应用不会交错读写共享列表。
- **应用数据目录与系统目录不可共享**:`shares` 请求里的每个文件夹 `realpathSync.native` 之后,是应用数据目录(`setProtectedDirs` 登记的目录)、在它里面或包含它,直接拒绝(`Refused: … is or contains the app's own data folder, which may not be shared`)——否则被注入的渲染层可以用自己起的密码把 persist 存储、`known-roots.json`、`approved-command-templates.json` 整个暴露给局域网,绕过上文的保护;是或包含 Windows 目录、`Program Files` 的同样拒绝。这些都在弹 UAC 之前。
- **只托管自己创建的东西**:共享与账户的 Description 带 `WhaleTag folder share` 标记;没有标记的同名账户不会被改密码、不会被删除;带密码的用户若撞上 Windows 里已有、且没有标记的同名账户,在非提权预检就拒绝,不弹 UAC。
- **密码不持久保存**:只在 IPC 载荷、主进程内存、一次性临时目录(`input.json`,`finally` 整目录删除)与提权进程里存在;`win-share.json` 与 redux-persist 都不含密码。崩溃留下的临时目录(超过一小时的)在下次运行前**以及应用启动时**清理。
- **连接别人的共享,WhaleTag 不替用户存密码**:「添加网络位置」里输入的账号密码走同一条路——IPC → `CONNECT_SCRIPT` 的 `input.json`(同一套临时目录,`finally` 删除);只有用户勾选「记住账户」时才交给 **Windows 凭据管理器**保存。真正添加文件夹位置前,主进程用原生确认绑定准确的 UNC 地址,取消则不发连接,成功后才写入位置来历;因此这个通道不能被注入的渲染层用来静默扩张 allowed roots。发现局域网里的计算机只是主进程主动发起的出站 TCP 连接(本机网段各地址的 445 端口),不监听端口、不发送凭据、不猜测密码。
- **共享说明文件不含机密**:`.whale/wss.json` 只有共享名 / 计算机名 / 地址 / 共享者 / 这个共享的访问用户名单 / 时间;按元数据目录的规则校验,经链接读到的不认。`share:listRemoteShares` / `share:connectShare` / 看板查询的入参在主进程再校验一遍(主机名、共享名、凭据长度与字符),与 `share:apply` 一样不信任渲染层;看板与五个留言通道的位置路径必须是绝对路径、不含 `.whale` 段、不是设备命名空间,且词法上落在某个配置过的位置里(§2 的 `assertLexicallyWithinAllowedRoot`)——越界的路径在 `realpath` / SMB 之前就拒绝,校验本身不会先替攻击者开一次 SMB 认证。
- **留言与留言请求同样不信任渲染层**:[docs/22 §8](./22-win-share.md)——五个留言 IPC 在主进程重新定位位置并确认它参与共享,草稿经 `shareMessageProblem` 整体校验,@ 的账号还会对照当前共享名单,写入前做写探测;读到的留言文件逐个按 schema 校验,不合格的不显示。留言不可改写;删除走 `share:deleteMessage`,单次请求只能给当前身份写删除标记,只读共享不能删除;仍在共享名单中的作者与全部接收者都删除后才移除共享留言文件与身份标记。共享账号是本机自选身份、不是独立认证主体,恶意写用户可以切换身份或伪造 SMB 文件,因此该机制是协作语义而非抗抵赖授权边界。本机的 `share-messages.json` 只有账号名与已读 id,不含密码。
- **已接受取舍**:① UAC 提示不显示将共享哪个文件夹,同意门就是 UAC 本身;② Windows 的「密码保护共享」、防火墙、网络发现等全局开关不碰;③ 文件夹的 NTFS 授权直接用 `icacls` 加 ACE,不做继承之外的权限整理;④ 连接别人的共享遇到 1219(本机已用别的身份连着那台计算机)时,只有用户点「断开旧会话并重试」才会断开现有会话,否则不动。
- **已知缺口**(待修,余项登记在 [docs/19](./19-code-audit.md)「2026-12-19 全仓架构审阅」):提权脚本里的链接复查只守「要共享的文件夹」这一个方向,只做移除的方向(被移除共享的旧文件夹、授权回收)不查链接——被调包时最坏是替一个受管账户在别处撤掉授权,不会多共享出任何东西([docs/22 §9](./22-win-share.md))。同一轮审阅里的其余项已关闭:`share:connectShare` 的 `force` 不再直达脚本,主进程先用 `dialog.showMessageBox` 问一次([ipc/win-share.ts](../src/main/ipc/win-share.ts) `confirmForceConnect`:「关闭它们并连接」/「取消」,默认与 Esc 都是取消),拒绝则返回 `{ ok: false, code: 1219, cancelled: true }`、不跑 `CONNECT_SCRIPT`;apply 互斥、UAC 期间的链接调包与看板 / 留言通道的位置闸门见 docs/19 P3-20。
