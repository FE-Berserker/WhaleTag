← 返回 [plan.md](../plan.md)

# 02. 文件浏览与 IO

> 位置管理、目录浏览、文件操作(重命名 / 移动 / 复制 / 删除 / 新建 / 打开)、回收站、redux-persist 主进程异步 IO、allowedRoots 写保护、原子写。

## 1. 位置管理

- **集合位置检查**　打开或重新关联[智能集合](./04-search-index.md#smart-collections)前，侧栏等候注册完成，再由 [`fs:checkLocationRoot`](../src/main/ipc/fs-read.ts) 确认根目录仍能打开。只核对已注册位置，不枚举文件。删除位置时保留集合，用户可以手动重新关联。
- **本地文件夹位置**(本地路径,CRUD:`createLocation` / `updateLocation` / `removeLocation`)
- **切换最近**:LRU([reducers/recent.ts](../src/renderer/reducers/recent.ts)),前进 / 后退栈
- **只读位置**:**两道闸**。渲染层 `IOActionsContextProvider.runAndRefresh` 早 throw + FileList/useListCommands 守卫 + 写按钮 disabled;主进程同批接收只读子集(`Root.tsx` 经 `setAllowedRootsAndWait(roots, readOnlyRoots)` 推送,只读子集走 IPC `fs:setAllowedRoots` 的第二个参数;主进程 handler 先过 known-roots 过滤,再分别调用 `setAllowedRoots` / `setReadOnlyRoots`,见 [fs-roots.ts](../src/main/ipc/fs-roots.ts)),`assertWritable(target)` 对只读位置内的**任何**用户数据 / 可见元数据写入抛 ``Refused: the location containing this path is read-only``——文件创建、改写、删除、移动/复制目的端、建目录、打包、sidecar/标签/目录元数据/标签库描述/语义关系、修订备份与恢复都在内。MCP 变更工具走同一批函数,因此同样被拒。Whale 自身的索引缓存(`.whale/index.db`)与缩略图缓存不在此闸内(纯缓存,删了可重建)。

云存储(S3 / WebDAV)、导入导出、`.ts → .whale` 迁移工具均**不在范围**。详见 [docs/09-known-issues.md](./09-known-issues.md)。

## 2. 目录浏览

- **目录快照**由 [fs:directorySnapshot](../src/main/ipc/fs-read.ts) 校验位置根。[后台线程](../src/main/directory-worker.ts)完成枚举、排序、属性填充和 JSON 序列化，主列表按可见条目限额取得完整属性，目录树使用轻量条目，仅为链接补查实际类型。两者都用 JSON 字符串穿过隔离桥，渲染层先检查请求是否仍有效，再解析条目。
- **限额排序**由 [directory-selection.ts](../src/main/services/directory-selection.ts) 遍历 `readdir` 的全部结果并统计可见项。先按目录优先和共享名称比较器排好前 k 项，后续只收集排在第 k 项之前的候选。候选满 k 项或到达末尾时稳定排序并截取前 k 项。同名次保留枚举顺序。候选数组最多容纳 2k 项，系统枚举仍返回整个目录。完全倒序时每批都会替换旧候选，可能慢于引擎对单个逆序序列的自适应排序。
- **快速重入**仅允许桌面渐进请求复用名称。桌面完整快照先清除旧数据并重新枚举，和渐进扫描一样可以为下次预览保留入选名称、类型及总数。仅限本地绝对路径，跳过 UNC、递归扫描和 MCP。最多保留 3 个目录、每份 10 秒，上限须为 10,001，入选至少 512 项且均为普通文件或目录。枚举前后和复用前核对设备、文件标识、修改及状态变化时间，复用时还要核对隐藏设置和读权限。小目录只做枚举前的目录状态检查。监听变更、增量校验、子项消失或类型不符都会使相关缓存失效。扫描过程中收到失效通知也不回填。
- **目录树复用枚举**只对符合快速重入条件、实际发生枚举的渐进请求生效。包含隐藏项的原始枚举最多 120,000 项、可展示名称合计最多 2,097,152 个 UTF-16 码元且无特殊条目时，后台线程为紧接着加载的树保留一份名称和目录下标。该结果最多保留 3 秒，只能取一次，使用前重新核对目录标识、时间和读权限。文件监听、主动刷新、目录变化或超限都会使树回到独立枚举。树不受主列表 10,000 项展示限额约束。
- **文件属性**每次列举重新读取。渐进预览前 96 项沿用 `stat`，其余条目或非渐进快照中一次至少 256 项时，[桌面读取服务](../src/main/services/fs-read.ts)可调用 [Windows 批量读取](../src/main/native/directory/directory_attributes.cc)。它在固定磁盘上通过 `FindFirstFileExW` 和 `FindNextFileW` 获取大小和修改时间，按选中的原始名称精确匹配，保持原有顺序。一次最多检查目标数的 8 倍加 1,024 条记录。
- **属性回退**覆盖可选模块缺失、目录过于分散、未找到全部名称、类型变化、重解析点、离线条目和无效时间等情形。放弃不完整的批次，用最多 16 路异步 `stat` 重读，失败时尝试 `lstat`。小目录、非 Windows 环境和 MCP 继续使用通用读取路径。
- **渐进快照**供按名称升序打开的平铺列表和网格使用。入选范围达到 512 项且只含普通文件和目录时，主进程先读取前 96 项完整属性。首条 `fs:directoryPreview` 包含这 96 项、公共路径前缀、尾部名称和尾部目录数，随后每批最多 2,048 项，仅传起始下标、大小和修改时间。原生批量读取成功时，后台线程先校验全部属性，再直接切分大小和时间数组，省去逐项构造完整路径和扩展名。详见[传输格式](../src/shared/directory-stream.ts)。
- **紧凑完整快照**由平铺主列表在不请求预览时通过 `compact: true` 启用。原生批量读取成功后只传一次父路径、名称序列、目录数、大小和修改时间。渲染层校验数组长度和目录数后还原各行。未启用、条目不足 256、含特殊项或原生读取不可用时仍返回完整条目数组。
- **完整性**由[渲染层](../src/renderer/domain/directory-stream.ts)核对批次连续性和最终条数。正常结束只回传条目总数和消息数。若完成通知先到，预加载层会等本次请求的进度消息收齐，最长等待 250 ms。主进程发现子项消失或类型变化时用本轮已读结果返回完整数组。渲染层发现缺批、错序或条数不符时，重新请求不带预览的完整快照。消息只发往请求帧，预加载层按调用编号分发，操作结束时注销监听。
- **增量刷新**通过 `fs:directoryChanges` 核对目录下的可见名称和总数。主进程按平台大小写规则匹配最多 128 个直接子项，仅对匹配者查询属性。所有路径由磁盘上的实际文件名构造，忽略已经删除的名称。回退策略见 [数据深度](./08-data-depth.md)。
- **目录树**`[DirectoryTree](../src/renderer/components/DirectoryTree.tsx)` — 懒加载,展开/折叠;加载 / 缓存 / 与主列表同步刷新的规则见 [docs/10-ui.md §17](./10-ui.md)(实现在同目录的无头 hook [useDirectoryTreeModel.ts](../src/renderer/components/useDirectoryTreeModel.ts))
- **面包屑**`BreadcrumbNav` — 点各级跳转
- **虚拟滚动**`react-window` v2(列表行级别)
- **排序**列头点击 `sort.key + sort.dir` 升 / 降

每个文件夹的视觉状态(viewMode / entrySize / 列配置等)持久化到 `.whale/wsm.json`,per-folder 恢复;切走切回保持。

写失败时界面照常切换并提示一次(`folderMetaWriteFailed`);只读位置 / 只读共享上的拒绝不提示,见 [docs/05](./05-perspectives.md)。

## 3. 文件操作

**有归属争议的条目**　[文件操作服务](../src/main/services/fs-write.ts)在删除或跨目录移动前核对父目录中的标签记录。操作会使[待核对](./03-tagging.md#改名与标签归属)记录失去原对象时拒绝执行。同目录正常改名仍按已知的新旧路径同步元数据，复制后独立登记目标身份。

| 操作 | 实现路径 |
|---|---|
| 重命名 | `fs:rename` → 先 rename 文件 / 目录;sidecar 与缩略图随后 best-effort 跟随(跨目录的 sidecar 先写目的端、再按旧值守卫删源条目),同步失败只告警,不让已完成的 rename 失败 |
| 移动 | `fs:move` 优先 rename;**跨卷 EXDEV** 回退 `fsp.cp(recursive) + fsp.rm`(确保不静默失败) |
| 复制 | `fs:copy` 二进制复制;sidecar 单独 follow-up 写 |
| 删除 | 默认走 **`shell.trashItem`**(系统回收站);设置 `deleteToTrash: false` 走 `fs.rm` 永久删除;toast 附"打开回收站"按钮。**没有回收站的卷**先拒绝再删除:[trash-support.ts](../src/main/services/trash-support.ts) 用 `Get-CimInstance Win32_LogicalDisk` 按盘符缓存 DriveType,UNC 路径、映射网络盘(4)、可移动盘(2)与光驱(5)上 `shell.trashItem` 会**永久删除却照样报成功**,所以 `deletePath(…, true)` 在这些卷上抛 `TRASH_UNAVAILABLE`、一个字节都不动;查询失败或类型未知按"有"处理且不缓存(误判成"无"会让每次删除都变成真永久删除)。渲染层删除前先问 `fs:trashAvailable(paths)`,确认框按实际能力选文案。永久删除(`useTrash=false`)在主进程再过一道原生确认([permanent-delete.ts](../src/main/permanent-delete.ts),见 [docs/13 §7](./13-security.md)):应用内确认通过后先 `fs:confirmPermanentDelete` 登记,`fs:delete` 才不弹框;没有回收站的卷上不弹应用内框,直接由主进程弹原生"永久删除"确认。MCP 的 `whale_delete_files` 默认同样只回收站;只有客户端显式传 `permanent: true`,且 MCP 审批与主进程列出条目的原生"永久删除"确认都通过后,才走 `fs.rm`,取消任一道都不删。非 Windows 平台恒视为可用 |
| 打包 | `zipEntries` → Windows 用 PowerShell `Compress-Archive`,其余平台 `zip -r`(未安装时退回 `python3` + 内置 `zipfile`,布局相同、空目录不入包);POSIX 从**所有源的最近公共父目录**(`commonParentDir`)执行,多选跨目录时条目仍保留相对路径。三种外部进程统一 `timeout=120s`、`killSignal=SIGKILL`、`maxBuffer=1MiB`,超时 / 失败直接上抛,错误不回显整段 argv 与源路径。OS 工具先写目标旁唯一 `.tmp-….zip` staging,完整成功后以**不覆盖**方式发布(`copyFile` + `COPYFILE_EXCL`;`rename` 会静默替换 120 秒窗口内新出现的同名文件),失败清理 staging,不留阻断同名重试的半个 ZIP;多选撞名报"已存在",整文件夹打包自动改用下一个空闲名。**不跟随越界链接**:`Compress-Archive` / `zip -r` 会把符号链接 / junction 指向的内容打进归档,而 `assertWithinAllowedRoot` 只校验链接自身的路径——打包前 [fs-write.ts](../src/main/services/fs-write.ts) 的 `assertNoEscapingLinks` 递归 `lstat` 全部源,目标在位置之外、或指回自己的文件夹树(会让遍历无限展开)的链接让整个打包在外部工具启动前拒绝;指向位置内的链接与悬空链接照常处理 |
| 新建 | `createTextFile` / `createDirectory` —— **不覆盖已有**(不可变偏好);文本创建用 `writeFile(..., { flag: 'wx' })` 原子拒绝已存在目标,不靠 `existsSync` 预检查;`createDirectory` 先逐级补齐父目录,再对末一级用不带 `recursive` 的 `mkdir`:已存在即报 `File already exists: <路径>`(此前静默当作成功,带标签新建同名文件夹时会把标签写进**已有**文件夹的 sidecar) |
| 打开 | 优先内置扩展(dispatch 选 `selectExtension`);无匹配走 `shell.openPath`;程序 / 脚本 / 安装包 / 快捷方式(exe、bat、cmd、msi、ps1、js、lnk、url…,按扩展名 + Windows `PATHEXT` + 尾随点空格 / ADS 伪装判定,见 [executable-launch.ts](../src/main/executable-launch.ts))先弹原生确认框,取消则不打开 |
| 从外部拖入 | `importExternalFiles(files, destDir)`:preload 用 `webUtils.getPathForFile` 取真实拖入项的路径,页面不能传字符串源路径;目标目录过 `assertWithinAllowedRoot`,同名不覆盖:同名项经 [`nextAvailableName`](../src/shared/dedupe-name.ts) 自动改名为 `名字 (n).扩展名`,每个主进程批次的复制并发上限 4;渲染层首批固定为 8 个拖入项,后续批量随已处理数递增,兼顾早期可见反馈与目标目录去重快照的扫描次数;每批完成就更新进度并刷新,不再等数百项全部复制完才有反馈;没有路径的拖入项在 preload 被跳过,渲染层按拖入数与结果数之差提示跳过了几项([docs/10](./10-ui.md))。去重按平台的大小写规则比较(`CASE_INSENSITIVE_FS`):大小写只差一点的同名项同样得到 ` (n)` 后缀(此前被当成两个名字,复制时才撞上已有文件而报错)。**源不得是目标目录自身或其子树**(`assertNotOwnSubtree`):把文件夹拖进自己(或自己的下级)会在复制前整项报错,同批其余项照常导入——此前会递归复制到磁盘 / 路径耗尽 |

**链接测试**　[文件操作测试](../src/main/ipc/fs-write.test.ts)和[语义关系测试](../src/main/semantic-relations.test.ts)优先创建真实文件符号链接。仅在 Windows 的 [symlink 夹具](../src/main/test-support/file-symlink.ts)返回 `EPERM` 时输出诊断，改用目录联接验证越界、悬空和元数据末级路径。复制测试仍实际复制目录，检查 `verbatimSymlinks` 和目标内容独立性。支持文件链接的环境另核对相对链接文本和解析结果。产品调用和断言中的权限错误照常失败。

**批量导入的缓存失效**：`importExternal` 对每个文件并行复制 sidecar / 缩略图，整批结束后只要至少一个文件复制成功，就用首个导入文件路径执行一次 `invalidateRecursiveScan(importedPaths[0])`；该路径的目标父目录与其他成功项相同，因此一次调用会清理目标目录自身及其祖先缓存。系统拖放与 Windows 文件剪贴板导入共用这条路径。全部失败时不新增失效；失效自身失败只记录警告并上抛原有逐文件结果，不会把已复制成功的数据改算成失败。

**批量导入的标签写入**：任务视角给每个拖入项补同一张标签时，渲染层按复制批次调用一次 `sidecar:writeMany`，不再为每个文件单独执行一次 `wsd.json` 的读改写。主进程先校验完整批次的路径与元数据形状，再按父目录分组；同目录在同一目录锁内只加载一次聚合、逐项使用与单写相同的 **patch 语义**(补丁里出现的字段才替换，见 [docs/03 §2](./03-tagging.md))，同一批次里对同一项的两次更新依次叠加，最后仍经 `persistWsd` 原子落盘。批写失败会逐文件重试以保留部分成功并报告实际失败数；不同目录不组成一个全局事务，沿用单写 API 的独立提交边界。

> **Toast 严重度**:FileList 的 notice([file-list/useFileListNotice.ts](../src/renderer/components/file-list/useFileListNotice.ts))是结构化 `{ text, severity, openTrash? }`,严重度由产生处显式携带(`showNotice(msg, severity?)`,默认 error),不从本地化文本前缀匹配推断(前缀匹配在 ja/ko 下恒真 → 错误显示成成功;en/zh 下 moved/packaged 成功反显示红色)。成功:movedToTrash / deletedPermanently(warning) / tagsApplied / movedItems / packaged / importedItems / folderThumbnail·Background Set·Cleared。

**写路径必须经过 `assertWithinAllowedRoot`**(见 §6),保证只能修改已注册位置。

**主进程 IO 性能**(防 UI 冻结):

- `readTextFile`:解码与采样策略见 §10(在主线程执行,大型 legacy 编码文件仍可能长占用)
- `readFileBase64`:Main 用 `Buffer.toString('base64')` 一次编码,供扩展嵌图;避免 Renderer 对大 `Uint8Array` 逐字节转字符串。入口同样过 `assertWithinAllowedRoot`
- `readFile` / `readTextFile` / `readFileBase64` 仍是**无统一字节上限的整文件读取**:合法大 TIFF / 图片与任意扩展二进制都依赖这条兼容路径,不能用一个武断的小阈值把它们一并拒绝。超大日志应使用 `openNative`;大小限制由具体消费者定义(例如 MCP 文本 16 MiB、全文 PDF 128 MiB),不在这里假装有全局流式保护

**`whale-file://` 文件流协议**:渲染层的 `<img>` / `<video>` / `fetch()` 取文件内容不走 `fs:readFileBase64` 的 base64 往返,而由 [protocol/whale-file.ts](../src/main/protocol/whale-file.ts) 的 `handleWhaleFileRequest`(`registerWhaleFileProtocol` 接到 `protocol.handle('whale-file')` 上)直接以流响应。URL 解码失败回 400;随后**先过不触盘的词法闸** `assertLexicallyWithinAllowedRoot`,再异步 `stat`(只服务普通文件,否则 404;先异步 stat 是为了让不可达的 SMB 共享或卡住的设备节点不会把主线程冻结数秒),最后过完整的 `assertWithinAllowedRoot`(解析 symlink,指向位置外的链接同样被拒);错误消息以 `Refused` 开头时回 403,其余 404。支持单段 `Range: bytes=START-END` / `bytes=START-`(回 206 + `Content-Range` + `Accept-Ranges`),后缀范围、多段范围、越界或格式非法一律回退完整的 200(与 nginx 一致);Node 的 `createReadStream` 经 [protocol-range.ts](../src/main/protocol-range.ts) 适配成带背压、可取消的 Web Stream。MIME 由 [extension-protocol.ts](../src/main/extension-protocol.ts) 的 `mimeForPath` 按扩展名给出(未知为 `application/octet-stream`);每个响应统一带 `Cache-Control: no-cache`、`X-Content-Type-Options: nosniff` 与 `sandbox` CSP([whale-file-headers.ts](../src/main/whale-file-headers.ts)),这样位置里的 HTML / SVG 即使被当作文档加载也不能在同源下执行脚本。协议以 `standard + secure + supportFetchAPI + stream + corsEnabled` 注册([privileged-schemes.ts](../src/main/protocol/privileged-schemes.ts)):`corsEnabled` 是渲染层 `fetch('whale-file://…')`(灯箱图片的 Blob + object URL 缓存)能跨源读取的必要条件;扩展 iframe 仍被自己的 CSP `connect-src` 拦住,见 [docs/13 §3](./13-security.md)。

## 4. 右键菜单

`EntryContextMenu.tsx` 聚合已有操作,场景分类:

- 行 / 多选 / 空白 / 目录树节点 / 位置条目 — 各自适用的子集
- 「在资源管理器中打开」 = `shell.showItemInFolder` / macOS `open -R <path>`(Win10+ 会高亮 + 选中文件)
- 「Open With…」子菜单列出所有匹配扩展 + 系统应用
- 「复制 / 粘贴」= 应用内文件 / 文件夹剪贴板 + Windows 系统文件剪贴板:[useFileListClipboard.ts](../src/renderer/components/file-list/useFileListClipboard.ts) 的「复制」记录全部源条目、不弹命名框,Windows 上同时经 `clipboard:writeFiles` 写入系统 `FileDrop`(可直接在资源管理器等应用里粘贴;系统写入失败只警告,应用内复制仍可继续)。在 WhaleTag 目标文件夹或当前目录空白处「粘贴」:主进程仍认得自己刚写入且未变化的剪贴板时走 `fs:copy`,目标目录先经 `fs:listDirectory` 读取,同目录粘贴或目标同名时用 `copySuffix` + `nextAvailableName` 生成空闲名,不覆盖已有条目,源条目保留可重复粘贴;系统里复制的文件则经 `clipboard:importFiles` 在粘贴时读取——原生确认框列出规范化完整来源路径与目标目录(同一窗口只开一个),确认后再次读取并核对剪贴板快照未变化,再复用拖拽的 `fs:importExternal`,不会与 `copySuffix` 混成双重后缀,递归复制会过滤源内嵌的 `.whale`。复制在只读位置可用,粘贴受目标位置只读闸约束;源已消失、目标是任一源文件夹自身子树、越界或重名竞态时主进程错误原样上报且不覆盖;系统剪贴板探测 / 读写 / 导入失败不会抹掉可用的应用内回退
- 「复制路径」 = `navigator.clipboard.writeText(entry.path)`(OS-native 绝对路径;粘贴到 Finder / 资源管理器 / 终端均可) —— 主列表 [EntryContextMenu](../src/renderer/components/EntryContextMenu.tsx) 单文件分支与目录树 [DirectoryTree](../src/renderer/components/DirectoryTree.tsx) 的节点右键菜单（实现在 [directory-tree/](../src/renderer/components/directory-tree/) 的 `TreeMenus.tsx` 与 `useDirectoryTreeActions.ts`）都提供;目录树的菜单额外挂本地 Snackbar(底部左侧)反馈成功 / 失败,使用 i18n key `copyPathDone` / `clipboardUnavailable`

## 5. 目录导航历史

前进 / 后退按钮 + LRU 最近目录列表。

## 6. allowedRoots 写保护

[src/main/allowed-roots.ts](../src/main/allowed-roots.ts):

- `setAllowedRoots(roots: string[])` 注册可写根目录
- `assertWithinAllowedRoot(filePath)` 校验路径位于某个 root 下；**空集合 = 拒绝所有写**（fail-closed）
- **两阶段路径闸**:`assertWithinAllowedRoot` 先走不触盘的词法闸 `assertLexicallyWithinAllowedRoot`(只归一化字符串:拒绝不在任何 root 下的路径,也拒绝落在应用自身数据目录 `protectedDirs` 里的路径),再解析 symlink 做 realpath 比较。先词法后 realpath 是为了让渲染层传来的 UNC 路径在校验通过前不会先触发 `realpathSync` 打开 SMB 会话(Windows 自动认证 = 凭据哈希外泄);`whale-file://` 协议处理器与 shell reveal 在 `stat` 之前也先过这道词法闸。win-share 的看板 / 留言通道对位置路径走同一道词法闸(`assertLocationPath`),并先以 `isDeviceNamespacePath` 拒绝 `\\?\` / `\\.\`。`setProtectedDirs` 注册应用自身数据目录(持久化存储、已批准命令清单、known-roots 记录都在里面),任何文件通道都不得读写其中——即使某个位置包含它、或经位置内的链接指进去。`isProtectedDir` / `containsProtectedDir` / `systemRootAtOrBelow`(Windows 目录与 `Program Files` 及其子目录)都不触盘,同一份清单另供 win-share 拒绝共享数据目录本身或它的祖先(共享的 NTFS 授权可继承,见 [docs/22](./22-win-share.md))
- 对称路径用 `fs.realpathSync` 解析目标；不存在时递归解析最近的存在父目录再拼尾部，防止 symlink 逃逸。`setAllowedRoots` 也对 root 做 `realpathSync`，不可达时回退 `path.resolve`。进入集合比较前，realpath 结果与回退结果都再经一次 `path.resolve`：Windows 的 UNC 共享根在 realpath 成功时是 `\\host\share`、失败回退时是 `\\host\share\`，不统一尾斜杠会把已登记的根自身误判为位置外；位置、只读位置与目标检查共用这一归一规则。目录的 realpath 结果按目录缓存(LRU 1024),命中条件是每次重新 `statSync` 得到的 `(dev, ino)` 与记录一致——目录本身或任一祖先被换成链接后身份必变、必然 miss,没有 TTL;链接本身仍走完整 `realpathSync`,普通文件 = 父目录缓存 realpath + 文件名;位置 / 只读位置 / 受保护目录变化时清空(`realpathOfDir`,见 [docs/15](./15-perf-audit.md))。
- 大小写按平台归一:win32/darwin 折叠、linux 精确。平台判定与包含检查只有一份实现:[../src/shared/path-fold.ts](../src/shared/path-fold.ts);主进程包装是 [path-fold.ts](../src/main/path-fold.ts),渲染层 [path-util.ts](../src/renderer/services/path-util.ts) 的 `isSameOrDescendant` 只负责解析平台(`process.platform`,浏览器环境下退回 `navigator.userAgent`)再调用同一个 `isSameOrDescendantPath`,所以两侧的多重尾斜杠 / 根路径语义不会漂移
- **只读位置**(`isReadOnly=true`)由主进程强制:`fs:setAllowedRoots` 的第二个参数携带只读子集,`allowed-roots.ts` 的 `isReadOnlyPath` / `assertWritable` 在写入口(含 sidecar、folderMeta、tagLibrary、修订 API)统一拒绝,渲染层守卫只是第一道闸
- **读取也受限**:`fs:listDirectory` / `fs:listDirectoryRecursive` / `folderMeta:read` 与文件读取一样过 `assertWithinAllowedRoot` —— 目录枚举能揭示位置外有哪些文件,递归扫描还会把缓存写进 `<dir>/.whale/`,所以不能只防"读内容"。`fs:pathExists` 这类无校验通道不存在(`ipc.test.ts` 钉住不再暴露,暴露面只减不增)。渲染层首次挂载时子 effect 早于 Root 的 `setAllowedRoots`,因此列目录前先 `await waitForAllowedRoots()`(见下文 helper)。侧车批量读(`sidecar:readManyDetailed` / `sidecar:readForPathsDetailed`)同样受限:目录参数过 `assertWithinAllowedRoot`,路径列表逐个校验,任一路径在位置之外整批拒绝。
- **位置必须来自用户的选择**:`fs:setAllowedRoots` 不直接信任渲染层传来的数组。[known-roots.ts](../src/main/known-roots.ts) 在 `<userData>/known-roots.json` 记录"用户真的在原生对话框里选过的目录"(`dialog:openDirectory` 处理器用 `rememberPickedRoot` 记),或主进程在「添加网络位置」原生确认且连接成功后登记的 UNC 地址;推送时只放行已知目录。持久化里若还有主进程记录缺失的合法 UNC 共享根,主进程只在启动后的首次位置同步列出准确地址并给一次默认取消的批量原生恢复确认(最多 8 个,同批去重);之后推送的未知 UNC、拒绝的地址、子路径、`IPC$` 与本地未知目录仍只丢弃并记 `console.warn`,不再弹窗。UNC 信任键只做词法归一与大小写折叠,不随共享暂时可达/不可达改变,也不在批准前触盘。升级/首装第一次推送做一次性 seed(TOFU)并落盘,首次推送即使是空的也会关闭 seed 窗口(否则首装无位置时被注入者还能后手以 `/` 完成 seed);记录损坏/不可读时按未 seed 重来,路径被目录占用时先改名为 `.corrupt-<时间戳>` 再记录。这样渲染层即使被注入也注册不了 `/` 或未经确认的共享。
- **move / copy 两端都校验**：`fs:move` 的 `oldPath` ↔ `newPath`、`fs:copy` 的 `sourcePath` ↔ `destPath` 都过 `assertWithinAllowedRoot`，与 `fs:rename` 对齐。`fs:importExternal` 的 `cp` 使用 `force:false`，避免覆盖 readdir 快照之后出现的同名文件。
- **元数据目录与位置根不可当作操作对象**:所有文件操作拒绝路径里含 `.whale` 段的用户路径(`assertNotMetaDirPath`);删除 / 重命名 / 移动 / 复制都拒绝 location root 本身(`assertNotLocationRoot`),避免把整个位置当作一个条目挪走。sidecar、folderMeta、tagLibrary、semanticRelations、缩略图与递归缓存这些**派生路径**写入前另过 [meta-dir.ts](../src/main/meta-dir.ts) 的 `assertRealMetaPath`:从所属目录到目标逐段 `lstat`,途中有 symlink / junction 就拒绝写入(抛 `MetaDirRedirectedError`);读取与清理用不抛错的 `metaPathIsReal`,经链接到达的索引或缓存按不存在处理。

**renderer 侧 await helper**(`src/renderer/services/allowed-roots.ts`):

`setAllowedRoots` 走异步 `ipcRenderer.invoke`，而 React 子 → 父的 effect 顺序会让子组件先发出写 IPC（`index:build` / `tagLibrary:read`）；若此时 roots 尚未注册，请求会被 fail-closed 拒绝且 effect 不重跑。因此 `LocationTagLibraryContextProvider` 读取标签库前也必须 `await waitForAllowedRoots()`。

为对齐"何时发写 IPC"和"何时根目录到位",提供两个 module-scope helper:

- `setAllowedRootsAndWait(roots, readOnlyRoots)` — `Root.tsx` 用它推送根目录(记下 in-flight promise;第二个参数是只读子集,见 §1)
- `waitForAllowedRoots()` — 子组件在发写 IPC / 列目录前 `await` 它;没有 in-flight 注册时先让出一个 microtask,让同一轮 commit 里父 effect 的注册先落地(Root 的 effect 在子之后同步执行)

不要新增同步 IPC(`sendSync`);`await` 的是已经 in-flight 的同一个 promise,不增加 round trip。完整原因 + 替代方案评估见 [docs/09-known-issues.md §14](./09-known-issues.md)。

## 7. 原子写

[src/main/atomic-write.ts](../src/main/atomic-write.ts):

```
atomicWriteText(path, data, options) / atomicWriteJson(path, value, options) / atomicWriteBytes(path, buffer, options)
  → 都落到内部的 atomicWrite(path, write, options):
  tmp = 同目录下的 .whale-<128 位随机数的十六进制表示>.tmp
  集合回执专用名称 = .whale-collection-<操作编号>-<写入进程 PID>-<同长度随机数>.tmp
  fd = open(tmp, 'wx', mode?)
  await write(fd)        # 调用方通过 fd.writeFile / fd.write 写入
  if mode: fd.chmod(mode) # 敏感文件先强化权限;失败则中止,不发布 tmp
  fd.datasync()          # fsync
  fd.close()
  beforePublish?.(path)  # 每次尝试 rename 前同步校验，抛错即取消发布
  rename(tmp, path)      # atomic on same fs
```

- 每次写入都在目标目录中独占创建新的临时文件。即使不同进程、不同主机的 PID 相同，或候选路径已经存在，也不会截断、删除别人的文件。
- 写入失败时只清理本次创建的临时文件。如果删除也失败，当前实例会记录路径和文件身份。下次写同一目标时，先核对设备号、文件 ID、创建与修改时间及长度，全部一致才重试删除。缩略图按目录重试。通用写入器不扫描崩溃残留。本机持久化目录的[集合回执](#collection-receipt)另有启动检查。
- **同一进程内**，模块级 `Map<string, Promise>` 让同一目标的写入排队，不同目标可以并行。前一次写入失败不阻塞下一次写入。
- **跨进程写入**　[原子写测试](../src/main/atomic-write.test.ts)在 A 同步并关闭临时文件后让 B 写入同一目标，确认 A 的临时文件仍完整，A 可以继续发布。普通原子替换以最后一次发布的内容为准。涉及读取、合并的 `wsd.json` 写入还使用[跨进程目录锁](./03-tagging.md#2-聚合-sidecar-whalewsdjson)。
- **队列键按 realpath 归一**:`targetKey` 先 `realpathSync` 再 `foldPath`(目标不存在时只 realpath 父目录 + 拼 basename,都失败才退回 `resolve`)。否则同一文件经符号链接 / 8.3 短名有两个键,两条队列各自 rename 同一 inode——Windows 报 `EPERM`,POSIX 上后写覆盖先写且不报错(静默丢一次写)
- **重命名失败重试**　遇到 Windows 常见的瞬时错误 `EPERM`、`EBUSY`、`EACCES`，依次等待 20、40、80、160 毫秒，之后每次等 160 毫秒。最多重试 8 次，合计不足 1 秒。耗尽次数或遇到其他错误时保留原文件，尝试清理本次临时文件并向调用方报告失败。
- 递归缓存 `loadRecursiveScan` 在入口重新校验 IPC depth:非有限值回退 3,其余取整并限制在 1–5,避免异常 depth 影响缓存路径或扫描工作量
- 用于 sidecar、索引迁移标志、known-roots.json、redux-persist 写盘
- **扩展编辑器保存前校验目标仍存在**:`writeFileWithRevision`([src/main/ipc/extensions.ts](../src/main/ipc/extensions.ts))在做修订备份 + 原子写之前用 `existsSync` 校验父目录与目标文件;文件已被重命名 / 移动 / 删除时抛带路径的 `ENOENT`(渲染层 [useExtensionSave.ts](../src/renderer/components/extension-host/useExtensionSave.ts) 的 `handleSave` 捕获并以 `extensionSaveError` 提示),避免旧标签页的保存把用户刚改名掉的文件重新创建出来。存在性检查与写入之间仍有极小竞态窗口(检查后被删除),属已知取舍。

**读语义:`ENOENT` 与空白文件视为"没有已保存数据",损坏 ≠ 空**。`wsd.json` 的读取入口 `loadWsd(dirPath)` 只在文件缺失或内容为空白时返回 `null`(空白文件可由后续写入重建);非空的非法 JSON、结构不合法(`Invalid aggregated sidecar format: <path>`)与非 ENOENT 的 IO 错误(权限 / EIO / 共享冲突)一律上抛,绝不会被当成"空数据"覆盖——防止把读失败误判为不存在 → 迁移或覆盖写回时抹掉真实元数据。写入 / 修改遇到损坏或 IO 错误同样直接向调用者报错并保留原件;只有两条**读取**路径降级:索引器 `readSidecars` 对坏目录记 warning、以无 stored tags 继续索引,批量展示 `readSidecardsForPathsDetailed` 用 `Promise.allSettled` 跳过失败目录返回其余健康结果,不让一个坏目录拖垮整个 location 或视图。

**损坏可见、恢复需确认**:UI 用 detailed read,报告 `corrupt`(非法 JSON / 结构,含 SHA-256)或 `unreadable`(IO)并保留持久 warning;只有用户确认后 Main 才在 allowedRoots 与目录锁内重读并核对指纹,以 `wx` 排他写 `wsd.json.corrupt-<时间>-<指纹>.bak` 保存原字节,再把可读取的 legacy 标签合并进新的有效聚合(legacy 原文件不删不改);指纹变化、已合法 / 空白 / 缺失均零写,失败保留原件和备份。恢复时若保留 legacy 原文件,删除最后一个标签会保留空聚合作屏障,避免下次读取重新导入 legacy;无 legacy 的空目录仍删除空聚合。**legacy 迁移只删"确实解析成功"的文件**:[sidecar.ts](../src/main/sidecar.ts) 的 `readLegacySidecars` 把非法 JSON / 非对象文档归入 `corrupt`,迁移时只 `rm` 已解析路径,坏文件改名为 `<name>.json.corrupt-<时间戳>`(字节原样保留,改名后不再匹配 `.json` 扫描);改名失败留在原地记 warning、下次再试,绝不删除。

**读-改-写路径的宽松度分档**:`wsm.json`(folder-meta)展示读取宽松——缺失 / 非法都返回空(`folder-meta.ts`),它只是视图偏好;`wtaglib.json`(per-location 标签库)只把**缺失**当空(`tag-library.ts` 的 `readTagLibrary`),不可读 / JSON 损坏 / 外形不符一律带路径抛错,渲染层 `LocationTagLibraryContextProvider` 捕获后清空展示并提示 `tagLibraryLoadFailed`,不把损坏的标签库伪装成"没有描述"。**写入路径不复用宽松读取**:`writeFolderMeta` / `setTagLibraryDescription` / `clearTagLibraryDescription` 经 [merge-read.ts](../src/main/merge-read.ts) 的 `readJsonForMerge` 取合并基底——缺失返回 `null` 从空开始;损坏 / 外形不符时把原文件**隔离**为同目录 `<name>.corrupt-<ISO 时间戳>`(字节原样保留,永不删除)后从空开始,一次单字段修改不会把其余 tags / color / description / perspective 一起抹掉;非 ENOENT 的 IO 错误直接上抛。`wsd.json` 承载文件级标签,沿用上面最严格的一档(损坏上抛 + UI 确认恢复),不容许任何降级。

**位置级语义关系**(`.whale/wrel.json` v2)属打标域,存储格式与损坏处理语义见 [docs/03 §2](./03-tagging.md)。

## 8. redux-persist(主进程 IO)

**位置**：`%APPDATA%/WhaleTag/persist/whale-root.json`。redux-persist 的 root key = `whale-root`（[configureStore.ts](../src/renderer/store/configureStore.ts)），文件名由 `persistDir() + sanitize(key) + '.json'` 拼出，特殊字符替换为 `_`。

**为什么走主进程异步 IO**：localStorage 由 Chromium 异步 flush，OS 强杀或 close-fallback 可能丢掉最后的写入；同步 `sendSync` 又会同时阻塞 renderer 与主进程。当前链路使用 async `invoke` + async fs，`setItem` resolve 时字节已落盘。rehydration 由 `PersistGate` 管理，退出时必须完成 flush 握手。

**旧 localStorage 迁移是一次性的**：`storage.getItem` 在持久化文件不存在时才回退读 localStorage 里的旧 blob；文件写盘成功后同一处紧接着 `removeItem` 旧键（[storage.ts](../src/renderer/store/storage.ts)）。旧 blob 留着不会"多一份备份"——只会在文件日后单独丢失时让迁移再跑一遍，把设置退回迁移那一天；每会话写盘保留的 `.bak` 才是回退点。

**调用链**：renderer `storage.getItem/setItem` → `window.whale.persistRead / persistWrite` → `ipcRenderer.invoke('persist:read' / 'write')` → main `persistRead / persistWrite`。

主进程按需解析 `persistDir()`，读取用 `fsp.readFile`，写入走 `atomicWriteText`（tmp + datasync + rename）；除 `ENOENT` 外的错误均上抛（`.bak` 见下文）。

**日志与删除**：`persist-storage.ts` 不为每次 read/write 打日志，真实 IO 失败保留 `console.error`。`persistDelete` 只把 `ENOENT` 视为已删除；EPERM / EBUSY / EIO 等错误记录后重新抛出，避免 redux-persist 误判 purge 成功、下次启动复活旧状态。

**读失败 ≠ 首次运行**：`persistRead` 只把 `ENOENT` 返回为 `null`，权限 / EIO / 共享冲突等错误记录后上抛；renderer [storage.ts](../src/renderer/store/storage.ts) 也把 IPC 异常和非字符串返回值转为 reject。否则 redux-persist 在 reject 或 5 秒 rehydrate 超时后会采用默认 state，`conditionalUpdate` 可能把默认值写回并覆盖真实文件。

`configureStore` 注册 `createPersistFailureReporter`（[persist-failure.ts](../src/renderer/store/persist-failure.ts)）：读失败时 `persistor.pause()` 并通过 `notifyApp(t('persistReadFailed'))` 提示；写 / 删失败提示 `persistWriteFailed`，30 秒内至多一次。窗口出现前的通知由 [app-notice.ts](../src/renderer/services/app-notice.ts) 暂存，最多 4 条，首个订阅者挂载时补发。

**一次性 `.bak`**:`persistWrite` 在本次会话第一次成功写盘前,若主文件已存在则 `fsp.copyFile` 到同目录 `<key>.json.bak`(每进程每 key 只做一次;备份失败只 warn,不阻塞写)。这给"读到损坏 JSON"或误覆盖留一个最近可用的副本;`.bak` 不参与读取,也不自动恢复。

**写盘节流**:`persistConfig.throttle = 1000`(毫秒),把连续 dispatch(打字、拖拽)合并进一次 `setItem`;`extensions` reducer 的 `SET_FILE_EDIT_STATE` 在 dirty/saving 未变化时返回原 state,避免无意义的 slice 更新。

**白名单**(`configureStore.ts`):`locations` / `settings` / `taglibrary` / `workflow` / `recent` / `savedsearches` / `extensions`。`extensions` 走 `createTransform` 只持久化 `userDefaults` + `enabledOverrides`,运行时 `registry` 重新加载。

**关闭时写盘**　窗口拦截 `close` 事件，主进程发出 `app:request-flush`。[渲染层](../src/renderer/store/configureStore.ts)并行处理两类保存。

- [集合和持久化状态](../src/renderer/services/collection-save-flush.ts)先执行 `persistor.flush()`。正在写入的路径标为待核对，避免下次直接重写。如果还有集合操作，等回执更新状态后再执行一次 `persistor.flush()`。
- [扩展编辑器](../src/renderer/hooks/ExtensionContextProvider.tsx)对有未保存改动的标签页逐个调用 `requestSave`。每页最多等 5 秒，失败时保留未保存标记并报告错误。

渲染层完成处理后发送 `app:flush-complete`，主进程销毁窗口。若 8 秒内未收到回应，`closeFallback` 会强制关闭。

<a id="collection-receipt"></a>
**集合打标的强退恢复**

1. [提交与重试](../src/renderer/components/collection/useCollectionTags.ts)每次生成独立的 128 位随机编号。先将本次路径标为待核对，在 `proofs` 中保存每条路径、原文件标识和操作编号，保留其他失败项，立即调用 `persistor.flush()`。[主进程](../src/main/collection-journal.ts)从磁盘重读 `persist_whale-root.json`。找不到匹配的集合、位置、操作编号、路径或标识时，拒绝本批次写入。
2. 在目录锁内，[标签与提交摘要](./03-tagging.md)随同一份 `wsd.json` 原子替换。即使删除了最后一个标签，也可核对这次提交。
3. 每个目录释放写锁后，串行更新 `userData/persist/collection-<操作编号>.json`。通过[原子写](../src/main/persist-storage.ts)持久化，短期回执不生成额外的 `.bak`。已写入项先归为待刷新，尚未收到回执的路径保留待核对状态。索引同步结束后再写最终回执，随后返回 IPC。
4. [配置读取](../src/renderer/store/collection-journal.ts)按操作编号、集合与位置绑定、路径和数量校验回执。仅明确失败的项可手动重试。仍待核对的路径沿用写入前的凭据。回执缺失或损坏时保留原记录中的凭据，读取遇到 I/O 错误时暂停持久化。合并后的用户配置成功替换磁盘原件后才清理对应的有效回执。未发布的临时文件不参与核对。
5. 位置注册后，[启动核对](../src/renderer/hooks/useCollectionRecoveryCheck.ts)在后台逐个处理本机可写集合。[只读核对](../src/main/collection-tags.ts)校验当前对象身份、归属和提交摘要，在读取期间再次比对聚合文件字节。匹配的路径只计入一次成功，连同先前已保存但索引滞后的路径[定向刷新索引](./04-search-index.md#smart-collections)。结果立即保存。途中再次退出时可重复核对，不会重新打标。
6. 未收到回执且缺少凭据的旧记录、同名换件、元数据变化或暂不可读的路径继续待核对。即使标签恰好相同也不能推断成功。旧记录按路径[逐项人工核对](./10-ui.md)，刷新索引不会清除它们。

**启动维护**　[持久化服务](../src/main/persist-storage.ts)在首次读取根配置或收到人工核对请求时启动一次后台维护。先[恢复中断的移动](../src/main/collection-receipt-review.ts)，再按启动快照[清理临时回执](../src/main/collection-receipt-cleanup.ts)。即使没有在途打标记录或根配置文件，仍可恢复移动。读取配置无需等待维护，人工核对和操作则会等待。维护失败记录警告，临时内容永远不能替代正式回执。

- 常规清理只检查当前应用持有单实例锁的本机 `userData/persist` 直属文件。要求目录真实、未重定向，启动配置中有唯一有效的在途操作，集合、位置和根路径匹配。保留链接、多硬链接、非普通文件、启动后创建或变更的文件以及超过 32 MiB 的候选文件。
- 专用文件名中的操作编号必须匹配，且能确定原进程已退出。完整内容必须符合回执结构，并有实际处理进度。专用临时文件只写了部分头部时，全部已写字节必须是预期头部的前缀。无法解析且写入内容已超过已知头部时保留，避免忽略后面的编号冲突或无关内容。旧 `.whale-<32 位十六进制随机数>.tmp` 还必须有完整且匹配的紧凑 JSON，不能单凭名称或文件年龄清理。
- 打开前后核对文件身份。删除前复核单实例锁、目录、设备号、文件 ID、链接数、时间和大小。无法核实归属、活跃进程持有的文件、正式 `.json` 回执和 `.bak` 备份均保留。

**人工核对与隔离**　在「设置 → 高级 → 智能集合临时回执」选择「核对文件」才触发[人工检查](../src/main/collection-receipt-review.ts)。检查只扫描上述目录及本功能的单文件隔离目录。专用名中的进程必须已退出，启动后写入的文件和链接受保护。普通临时文件与没有回执特征的旧式随机名不展示。

- [来源核对](../src/main/collection-receipt-inspect.ts)只读当前配置及会话前备份中可安全读取的记录（每份上限 32 MiB）。小于等于 32 MiB 的临时回执须为已知格式的紧凑 JSON，有实际进度。可核对的在途操作必须与进度匹配。没有在途记录时，可由同一操作独立存在、逐字节一致的正式回执确认来源。集合名称只作提示。
- 超过 32 MiB 的候选取首尾各 64 KiB 辨识头部和结尾，按 256 KiB 分块查找数组字段并计算全文摘要。只有与独立的同操作正式回执逐字节一致才算核实来源。大文件不做整份 JSON 解析，识别到格式特征不能证明标签已提交。
- 能辨识但无法绑定操作的文件只能隔离与还原。隔离区采用独占创建的同卷目录，目录名含随机数及绑定原名、设备、文件标识、修改时间与内容的摘要。重启后复核这些信息。隔离和还原都用硬链接排他地占用目标名，复查两处指向同一对象且仅有这两处链接后才解除来源链接。同名冲突、文件系统不支持硬链接或检查失败时保留文件。解除来源链接失败时，只有两处仍是刚才核实的同一对象才撤回新链接。
- **先记录方向**　确认后，主进程在建立硬链接前将[操作意图](../src/main/collection-move-intent.ts)原子写入本机 `.whale-move-*.json`，回读核对后才继续。记录包含版本、隔离或还原方向、受限文件名与隔离目录名、来源变更时间、身份摘要和校验值。身份摘要绑定方向、两处目录、文件身份、时间、大小和内容。记录不含绝对路径、标签或回执正文。写入失败不建立链接。
- **重启恢复**　启动时对每份回执只接受一条能唯一核实的意图。仅来源存在且变更时间未变时继续移动。两条链接并存时复核后只解除来源链接。仅目标存在时只收尾。确认目标身份一致、只剩一条链接且来源已消失后，才移除未变的意图。正常失败且确认未移动或已回滚时撤销意图。涉及移动的原名跳过本轮清理。损坏记录的文件名摘要只能用于保护相应文件。若该摘要仍与新意图中的原名相符，也会暂停自动移动，保留现场供核对。
- **人工核对**　意图缺失、损坏、重复或无法安全续做时不猜测方向。核实为同一份回执的双链接交给用户选择。用户确认保留位置后，先撤销能重新核实的对应旧意图，再解除另一条链接，避免下次启动重复执行旧选择。建链接前还原意图已损坏时，用户可重新确认还原，新意图用独立随机标识保存，保留损坏记录。
- 自动恢复与人工核对共用[双链接检查](../src/main/collection-receipt-review.ts)。要求配置目录下的原名与隔离目录内唯一一项完全同名，恰好两个链接，设备、文件标识、创建时间、修改时间、变更时间和大小一致。核验两处目录、会话边界、写入进程、回执内容及隔离目录摘要。只在该分支允许双链接读取。需要人工选择时列表合并成一项，确认时复查证据与令牌，仅解除未选位置的链接。出现第三个链接、同名替换、额外目录项、活跃进程或无法确认身份时停止。解除链接失败不再尝试解除另一条，刷新后重新核对。
- 仅对已隔离、再次核实来源且通过[回收站检查](../src/main/services/trash-support.ts)的文件提供移入系统回收站操作。Windows 先确认本机固定磁盘，查询完成后再复核操作归属与文件。失败不改用永久删除。移入回收站后保留空隔离目录，供系统按原路径还原。系统还原后可重新核对并在应用中还原到配置目录。完成应用内还原或选择保留原位后，只尝试移除已核对且为空的隔离目录，绝不递归删除。

**`autoMergeLevel1` reconciler 行为**:每个 slice key 单独处理 —— `originalState[key] !== reducedState[key]` 时**跳过该 slice 的 rehydration**。所以 sanitize / migrate 这类函数必须**逐键比较,真改了才替换 `base`**;否则 reconciler 看到引用变化 → 整个 slice 落回默认(典型症状:`themeMode` / `viewDepth` 关闭重启后回到默认值)。

## 9. 已知坑(本模块反复踩过)

`pinUserDataToProductName`、atomic-write 的 `datasync`、redux-persist 跳过 rehydration 见 [docs/09 §2](./09-known-issues.md),`assertWithinAllowedRoot` 的 symlink 逃逸见 [docs/09 §10](./09-known-issues.md),`autoMergeLevel1` 根因见 §8。本模块独有的一条:Windows `explorer /select,path` 用 `child_process.execFile` 加引号会被 comma 拆分 → 改用 `shell.showItemInFolder`。

## 10. 持久化与 IO 边界

- **persist 写入**：写频率与 flush 握手见 §8；flush 时每次仍整包重写，当前以可靠落盘优先，不做内容级去重。
- **`fs:readTextFile` 主线程解码**（[text-decode.ts](../src/main/text-decode.ts) 的 `decodeTextBuffer`）：整文件先按 UTF-8 解码，结果里没有 U+FFFD、没有 NUL 就直接返回；需要回退时 jschardet 只采样前 256 KiB（不扫整个 buffer），iconv 解码整文件，U+FFFD 只在要比较两种解码时才计数，且用 `indexOf` 循环（不建百万级 `match` 数组）。这些都在主事件循环，大型 legacy 编码文件仍可能造成长占用。
- **目录锁**　[进程内队列](../src/main/dir-lock.ts) 用 `canonicalPathKey` 统一路径别名，任务结束后移除空队列。所有 `wsd.json` 写入还在队列内取得[文件系统锁](../src/main/sidecar-lock.ts)，从重新读取到发布结束都持有锁。
