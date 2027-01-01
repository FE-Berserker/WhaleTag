← 返回 [plan.md](../plan.md)

# 23. 文件整理流程与数据一致性

## 1. 从浏览到落盘

| 环节 | 已有能力 | 需要守住的边界 |
|---|---|---|
| 浏览 | [目录数据源](./08-data-depth.md)提供渐进快照、排序和按路径查找。[虚拟列表](../src/renderer/components/file-list/VirtualFileList.tsx)只渲染部分行 | 滚动到屏幕外的条目仍可参与选择。画廊排除的文档和未加载的搜索结果不应参与画廊操作 |
| 选区 | [可见条目](../src/renderer/components/file-list/useVisibleEntries.ts)先筛选标签，再为画廊提取媒体。[选区逻辑](../src/renderer/components/file-list/useFileListSelection.ts)按同一序列计算范围和命令目标 | 视图外的已选路径单独计数，不能成为画廊的批量操作目标 |
| 写入 | [标签 IPC](../src/main/ipc/meta.ts)按目录分组，最多并发处理 4 个目录。[sidecar](../src/main/sidecar.ts) 在[目录写锁](../src/main/sidecar-lock.ts)内重读、合并并[原子提交](../src/main/atomic-write.ts) `.whale/wsd.json` | 本机遵守同一协议的进程可安全排队。跨目录独立提交。暂未验收双机 SMB 与断线恢复 |
| 再查找 | [索引同步](../src/main/index-write-sync.ts)更新派生数据。[保存搜索与智能集合](./04-search-index.md#smart-collections)共用同一套条件，普通保存搜索使用当前位置，智能集合绑定单个位置 | 标签落盘成功与索引刷新成功是两件事。[高级搜索](./04-search-index.md#结果范围)每页最多 300 条，支持继续加载。续页时若索引版本不一致，清除旧结果并提示刷新 |

<a id="development-plan"></a>
<a id="a4-local"></a>
<a id="a4-windows"></a>

## 2. 本机回归要点

在隔离目录中验证。以原件和 `.whale/wsd.json` 的实际内容为准，再分别检查界面刷新、重启和搜索结果。

| 场景 | 预期与复核入口 |
|---|---|
| A1 画廊选区 | 图像之间夹一个文本文件，范围选择和全选只操作[画廊可见媒体](./05-perspectives.md#画廊选区与操作范围)。 |
| A2–A4 并发写入 | [同目录写锁](../src/main/sidecar-lock.ts)覆盖重读、合并和提交。并发修改不同文件与同文件不同字段都应保留。持锁者中断时验证锁、临时文件和原件，双机检查见下文。 |
| B1 改名和旧名复用 | 外部改名后在旧路径创建新文件，按[文件身份](./03-tagging.md#改名与标签归属)确认新文件没有继承旧标签。 |
| B2–B4 来源与范围 | 在不同子目录放同名文件，窄窗检查[来源列](./05-perspectives.md#list-columns)。超过一页时核对[总数、继续加载和索引变化](./04-search-index.md#结果范围)。 |
| C1–C2 智能集合 | 验证[集合绑定、偏好和定位](./04-search-index.md#smart-collections)。检查全结果排序与过滤，切换视角不改变普通目录的展示偏好。 |
| C3 集合打标 | 只对符合身份和权限条件的本机文件提交。中断后核对[操作回执](./02-file-io.md#collection-receipt)，旧记录不确定时保留并允许人工检查。 |
| 文件操作与标签分离 | 移动或复制已成功时，[元数据重试](../src/main/services/metadata-retry.test.ts)只补写标签和说明。重启、写盘失败和用户后续编辑须分别覆盖。 |
| 中断清理 | [跨卷移动](../src/main/services/cross-volume-move.test.ts)核对两端身份与内容。[无迁移记录的旧说明](./02-file-io.md#guide-recovery)须手动确认。 |

[实窗回归](../scripts/packaged-gui-regression.js)覆盖界面流程，执行方式见[打包与验收](./14-packaging.md)。出现越权写入、已确认修改丢失或操作超出选区时，停止写入并保留原始元数据与失败样例。

<a id="a4-performance"></a>

大目录复核的脚本和对照方法见[性能审计](./15-perf-audit.md#bench)。

<a id="a4-smb"></a>

## 3. A4 双机 SMB 验收（实机待验证）

**验收边界**　[目录写锁](../src/main/sidecar-lock.ts)保护 `wsd.json`，不覆盖其他文件或索引。平台和主机名摘要相同且本机明确报告 PID 已退出时，才会回收对应标记。远端持锁者失联时应保留锁。约 5 秒是检测到锁争用后的退避预算，单次 SMB 调用还可能阻塞更久。禁止凭时间戳或另一台机器上的 PID 删除锁。

**环境**　准备两台主机名不同的 Windows 设备 A、B，用相同构建、独立配置、同一测试 UNC 路径和专用空目录。记录系统版本、构建摘要、SMB 方言、共享服务端、缓存策略、有效权限与时钟偏差。固定一个服务端观察点。两机条件下可由 A 托管共享，断线只隔离 B 的测试连接；反向断线需交换服务端角色或使用独立服务器。每组新建样例，保留原文件哈希、初始标签、描述及 `wsd.json` 原字节。不得对真实库做故障注入。

**先隔离标签写入**　两端在本机相同版本的仓库根目录运行 [CLI](../scripts/smb-a4.ts)，使用已安装的开发依赖。脚本直接调用真实的标签和描述写入服务，不启动 Electron、变更网络、创建账户或更改 ACL。每次生成独立的 `whale-a4-<16 位 ID>`。两端对照[清单](../scripts/smb-a4/fixture.ts)中的源码摘要、主机身份和样例 ID，检查原始字节、链接、临时文件及索引污染。每次启动使用相同的运行目录拼写，代码改变或验证失败后另建样例。切勿把共享测试目录作为应用位置打开。

**本机演练**　`npm run --silent test:smb -- --help` 显示命令。用 `init-local 10` 或 `hold-local temp` 可在系统临时目录创建独立样例，在同一主机的不同终端执行后续命令。此时 `local` 为 `true`，不计入双机结果。演练进程退出后本机可以回收本机锁，不能据此推断远端行为。自动化覆盖见[进程演练](../scripts/smb-a4.test.ts)、[样例校验](../scripts/smb-a4/fixture.test.ts)和[暂停点测试](../scripts/smb-a4/operations.test.ts)。

#### S0–S2 · 正常并发

1. 两端使用 PowerShell。A 将下方示例替换为已存在的专用 UNC 子目录。共享根、映射盘和真实库均不适用。保留 `created` 事件输出的 `root`。JSON 字符串中的反斜杠经过转义，以下命令会自动还原路径。

```powershell
$lab = '\\server\share\whale-test'
$record = npm run --silent test:smb -- init $lab 10
if ($LASTEXITCODE -ne 0) { throw '初始化失败，请检查上方错误' }
$run = ($record | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object event -eq 'created').root
$run
```

2. 将 A 输出的路径原样复制给 B。两端各执行自己的一行，先后相隔不超过 90 秒。保留本机日志，避免把日志写回被断开的共享。下方文件名为示例，每次运行使用新名称。

```powershell
# A
npm run --silent test:smb -- pair $run A | Tee-Object -FilePath "$env:TEMP\$(Split-Path -Leaf $run)-A.jsonl"
# B 在自己的终端设置 $run 后执行
$run = '\\server\share\whale-test\whale-a4-替换为实际ID'
npm run --silent test:smb -- pair $run B | Tee-Object -FilePath "$env:TEMP\$(Split-Path -Leaf $run)-B.jsonl"
```

3. [两端协调](../scripts/smb-a4/pair.ts)在数据目录外完成。四类合并逐轮交换先后，首轮还检查其他目录能独立提交。每次必须看到真实争锁。最后一组等到第二位写入者收到 `EBUSY`，核对第一笔落盘后再补写。两端均须退出码 0，末条为 `verified` 且 `local` 为 `false`。随后两端各运行 `npm run --silent test:smb -- verify $run` 复核。若出现超时，检查两端 `waiting` 和 `rejected` 的耗时、共享目录可见性及服务端状态，保留失败样例。
4. 初始化已检查应用内只读位置。另在具有实际 SMB 只读权限的独立会话执行 `npm run --silent test:smb -- readonly $run`。只有写入被拒绝且独立样例字节未变，才会记录 `read-only-confirmed`。未执行这一命令时，实际共享权限仍待验。

#### S3–S5 · 断线、未知结果与进程退出

每个暂停点、每种操作用一份新样例，实机各做至少 3 轮。有独立服务端时再交换两台客户端角色。B 在本机终端执行以下命令，每轮选择一个[暂停点](../scripts/smb-a4/operations.ts)。`read` 表示持锁读取后，`temp` 表示临时件同步关闭后、改名前，`published` 表示改名成功后、解锁前。

```powershell
# B，$lab 与前文相同。把 temp 换为 read 或 published 测另外两个暂停点
npm run --silent test:smb -- hold $lab temp
```

1. 等到 `paused`。在 A、B 的其他终端将 `$fault` 设为本次新运行目录。可从日志中的 ID 拼出路径，例如 `$fault = Join-Path $lab 'whale-a4-实际ID'`。记录服务端 `fault\.whale` 原件、锁名及临时件哈希。人工隔离 B 的专用测试连接，保持 A 与服务端可用，并独立核实 B 已断线。不要中断其他业务连接。
2. A 执行 `npm run --silent test:smb -- probe $fault`。须有 `waiting`、明确的 `EBUSY` 和最后的 `busy`，核对前后原件、持锁者和临时件均不变。服务端不可达或一般 I/O 错误不能代替忙冲突。
3. 在 B 的原终端输入 `resume` 让真实 I/O 继续，记录返回或阻塞时间，再恢复连接。也可另起一轮先恢复再继续。输入 `crash` 会立即退出当前测试写入进程（退出码 86），此时 A 再执行一次 `probe`，确认没有按超时回收远端锁。输入 `fail` 会抛出模拟错误（退出码 1），用于演练未知返回。它不能证明真实断线或服务端响应丢失。
4. 恢复网络，确认 B 旧进程已经结束，先从 A、B 分别执行 `inspect` 并与服务端原件对照。两端不一致、旧操作未结束或结果无法判定时，在此停止。按以下顺序执行，每步检查退出码及日志。

```powershell
# A、B 分别只读检查
npm run --silent test:smb -- inspect $fault
# B，确认旧请求已结束后才运行
npm run --silent test:smb -- recover $fault --confirmed-stopped
# A，补交等待时未成功的写入
npm run --silent test:smb -- finish $fault
# A、B 均须核对
npm run --silent test:smb -- verify $fault
```

恢复仅在原主机进行，原始标签和描述完整且缺少本次修改时才补写。已提交时 `replayed` 为 `false`，已发布版本丢失须停止。与预期不一致的内容不能自动覆盖。锁回收走产品协议。崩溃遗留的已同步临时件需保留同名、同哈希，脚本不手工删锁或清理现场。

#### S6 · 本机副本

两端在停写后各执行 `npm run --silent test:smb -- export $run`，故障组则换为 `$fault`。验证通过后只复制 `a.txt`、`b.txt` 和 `.whale/wsd.json` 到本机新目录，输出 `copy`。用隔离配置打开此副本，核对两个原标签、描述和各自的新增标签，在本机重建索引并按完整标签搜索。记录刷新、重启和检索耗时。共享监听、断线后的自动刷新和双机实时搜索须另行验收。

| 编号 | 操作与观察点 | 通过条件 |
|---|---|---|
| S0 排他与权限 | A 持锁读完后暂停，B 尝试同目录提交，另测不同目录及只读账户 | B 有实际等待或明确失败，不能覆盖 A 的非空锁目录。不同目录可独立完成，只读请求无落盘 |
| S1 合并 | 两端同时给不同文件打标，再分别测试同文件加普通标签、改描述与加标签、两种互斥状态 | 两端确认的独立修改都在，原字段保留，互斥状态只留最后提交的一项 |
| S2 忙与重试 | A 暂停越过等待预算，B 记录错误。A 完成后 B 读盘并补写缺失项 | 可用连接下 B 收到可重试冲突，不误报成功。重试无重复、无旧值覆盖 |
| S3 发布前断线 | 分别在持锁读取后、临时文件已同步且关闭但未改名时隔离持锁端。另一端读盘并尝试提交，再恢复连接 | 发布前原件完整，另一端不抢锁、不删活跃临时文件。重连后按实际提交状态核对并重试 |
| S4 发布后失联 | 在目标改名成功、解锁与返回前断开写入端。另测客户端未收到应答 | 允许调用报错但内容已落盘。先读服务器原件，已存在的修改不重放，未提交的只补差异 |
| S5 持锁者退出 | 在 S3 和 S4 的暂停点分别终止隔离写入进程。先从另一台机器重试，再让原主机恢复写入 | 异机不按超时删锁。原主机确认旧 PID 不存在后可继续。原主机不可恢复或身份不明时停止写入并留证，标记恢复受阻 |
| S6 展示和搜索 | 在隔离副本上记录自动更新、手动刷新、重启和搜索结果。另测短时反复断开及恢复稳定后再断开 | 区分原件正确、对端界面刷新和索引可见。分别计时，记录是否需要人工刷新或重建，未验证项不判通过 |

[目录监听器](../src/main/dir-watcher.ts)忽略 `.whale` 内的变更，重挂后的补扫有 60 秒冷却。不能以自动显示代替磁盘验证。[索引实现](../src/main/index-db.ts) 在位置根目录打开 `.whale/index.db` 并请求 WAL。[SQLite 官方说明](https://sqlite.org/wal.html)要求同一 WAL 数据库的使用者位于同一台主机。双机不得同时打开同一份共享 WAL 索引。先在停写后把原文件及 sidecar 分别复制到两台机器的本机目录，避免复制数据库，独立建索引并按标签核对路径。该结果仅验证索引重建。实时共享搜索需先解决索引隔离或单主机访问，当前列为阻塞项。

**记录与停止条件**　每轮记录样例 ID、操作者、请求、暂停点、实际等待、断线和恢复时刻、返回值或错误码、服务端及两端的文件摘要与解析内容、锁及临时文件、界面和搜索结果。若确认的独立修改消失、JSON 损坏、出现双持有者、误删或越权写入，立即停写并保留副本。网络结果不明时先确认旧请求已经结束，重新打开服务端原件，核对唯一标记和互斥状态后再决定是否补写。双机验收完成前，同一共享目录维持单写者建议。
