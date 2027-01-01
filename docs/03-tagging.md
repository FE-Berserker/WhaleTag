← 返回 [plan.md](../plan.md)

# 03. 标签系统

> `wsd.json` 聚合 sidecar、标签库、标签组、互斥家族(评分/工作流/象限/smart date/期间)、颜色三级回退、`InlineTagInput`、`tagDisplayLabel`。

## 1. 存储:纯 sidecar,不做文件名嵌入

**只用 `wsd.json`**:标签、描述、颜色写在这里。**不嵌入文件名**(`name[tag1 tag2].ext` 形式),打标绝不改动文件名 / 文件夹结构,便于迁移、版本控制、同步工具不被污染。

`src/shared/tags.ts` 保留 `extractTags` 的读侧兼容(识别已有 `[tag]` 文件名),**只作为读取语义,不作为写入手段**。

## 2. 聚合 sidecar `.whale/wsd.json`

同目录所有带元数据的文件合并到一个目录级 JSON,形如 `{ version: 1, files: { [basename]: { tags?, color?, description?, created?, modified? } } }`,key 为 basename,**稀疏存储**(`tags` 为空且 color / description / created / modified 全空的文件不占条目——只有描述、颜色或时间戳的文件同样占条目)。首次写入元数据时才创建。

[src/main/sidecar.ts](../src/main/sidecar.ts):

- `readSidecars(dir, names)` 读取聚合文件并筛选名称。发现旧经纬度字段时才复制文件映射，迁移到 `geo:` 标签并在同一次迁移中移除旧字段。可写目录在锁内重读合并，只读目录只在内存转换。
- 平铺目录达到 512 项时，`sidecar:directorySnapshot` 通过 JSON 字符串传输文件名和读取结果。主进程每次重读 `wsd.json`。没有身份记录时，目录、请求名称和文件字节完全相同才复用健康读取结果。最多缓存一份，原始字节和两个字符串合计按 8 MiB 限制。有身份记录的目录每次重新核实对象。迁移、缺失和读取异常不写入缓存，写操作不使用该缓存。
- `readSidecar(filePath)` 单文件读 —— 优先 wsd.json,缺失回退老 per-file `<file>.json`(搬迁兼容)
- `readSidecardsForPaths(paths)` 按父目录分组，通过 `Promise.allSettled` 对每个目录调用一次 `readSidecarsDetailed`。聚合文件缺失时，`readAfterMiss` 按需迁移旧版逐文件元数据。
- `writeSidecar`、`removeSidecar`、`moveSidecar` 和 `copySidecar` 在各自的写入目录内加锁，再读取、修改并提交。标签族、归属合并与增量计算集中在 [sidecar-tags.ts](../src/main/sidecar-tags.ts)。外部导入先按目录复制元数据，再用与普通打标相同的增量规则应用落点标签。
- 写盘统一经 `persistWsd` → `atomicWriteJson`。写前通过 `assertRealMetaPath` 检查，拒绝链接形式的 `.whale`。`files` 为空且没有旧版逐文件元数据和提交摘要时删除 `wsd.json`。存在旧版元数据时保留空聚合，防止读回已清除的标签。只读位置或 `.whale` 为链接时，经纬度迁移仅在内存完成，保留旧版文件。
- 智能集合写入和[文件操作后的元数据重试](./02-file-io.md)共用顶层 `collectionCommits`。重试编号带 `retry/` 前缀，与集合操作编号分开。键为按平台处理大小写后的文件名摘要，值为操作编号、文件名、对象标识与实际提交的元数据（清空时为 `null`）组成的 JSON 数组的 SHA-256 摘要。每个名称只保留最近一次集合或重试提交的摘要，清空最后一个标签也不在此字段中保留明文文件名、操作编号或标签。普通编辑使对应摘要失效，同目录其他文件的摘要保留。单独追加标签失败时，若已读到旧标签便一并保存。重试只在旧标签仍一致时替换同组互斥值，缺少原值时保留目标已有的选择。
- **写入是 patch 语义**(`writeSidecar` / `writeSidecars`):补丁里**出现**的字段才替换已存值——`tags: [...]` 整体替换标签集合;字符串字段(`color` / `description` / `created` / `modified`)给出非空值即替换,给出 `''`(或 `tags: []`)即清除;`undefined` 表示"这次没发",已存值原样保留。合并只有一份实现:[whale-meta.ts](../src/shared/whale-meta.ts) 的 `mergeSidecarPatch`,主进程落盘与渲染层内存镜像(`DirectoryContentContextProvider`)共用,所以属性面板只保存描述不会再把标签抹掉,批量写里对同一项的两次更新也依次叠加;合并后什么都不剩的条目从聚合里删除

**按目录写锁**　[进程内队列](../src/main/dir-lock.ts) 先按目录排队。[跨进程锁](../src/main/sidecar-lock.ts) 在同一 `.whale` 内准备一个带唯一持有者标记的非空目录，原子改名为 `wsd.lock` 后才读取、合并并提交。打标、清空、描述更新、恢复、旧版迁移及移动和复制的目标写入共用这把锁。不同目录可并行。跨目录移动先写目标，再回到来源核对旧值，只有未变时才移除。复制来源不会因为读取创建锁或迁移旧文件。

出现争用时，进程退避等待约 5 秒，仍然忙则返回可重试的 `EBUSY`。只有平台和主机名摘要匹配且系统明确报告原进程已退出，才移除对应的随机标记。释放锁仅移除自己的标记和空目录，文件年龄不能作为抢锁依据。等待者也可能同时清理空目录。遇到 `EPERM`、`EACCES` 或 `EBUSY` 时，分别等待 10、30、90 ms，再次校验路径并尝试非递归 `rmdir`。目录已消失或已有后继持有者时结束清理，持续权限错误上抛。清理重试不会重放写入。普通读取无需争锁，发现旧格式需要持久化时会在锁内重读。[并发回归测试](../src/main/sidecar.test.ts)核对实际争锁、写入返回值和最终磁盘内容，[锁测试](../src/main/sidecar-lock.test.ts)覆盖清理竞争与失败。参见[原子写入](./02-file-io.md#7-原子写)。

该机制依赖文件系统禁止用重命名覆盖非空目录，写入方都需要遵守协议。主机名相同、PID 复用和远端断线后的状态无法仅靠本机可靠判定。双机 SMB 验收前，建议同一共享目录只由一台设备写入。

### 改名与标签归属

- 文件与子目录的标签存在父目录的 `wsd.json`。明确写入元数据、应用内移动或复制时，主进程将可用的[身份摘要](../src/main/sidecar-identity.ts)与 `files` 一起提交到可选的 `identities` 映射。摘要使用对象类型、卷和完整文件编号，非 Windows 还加入出生时间。Windows 改名可能继承目标旧创建时间，因此不依赖它。链接不跟随，原文件不写入标识。子目录内部的标签及其 `wsm.json` 仍随目录本身移动。
- [读取](../src/main/sidecar.ts)发现原名缺失、被替换或大小写改变时，在同一目录查找原对象。能定位到其他名称时，旧记录保留在磁盘，正常读取不返回它，详细读取报告 `ownership`。单个目录内其他条目照常显示。多个硬链接候选或交换名称的冲突只提示，不提供直接合并。旧数据没有身份记录、卷不提供可靠编号、原对象已离开本目录时无法定位，不靠同名、大小、时间或相邻监听事件推断新归属。编辑器原子替换且没有原对象候选时保留按名读取，下一次明确写入才更新身份。
- 旧名有争议时，标签和描述写入、复制或移动该条元数据以及删除清理都会拒绝。用户在[提示条](../src/renderer/components/file-list/SidecarIssuesAlert.tsx)核对原名、候选和原标签后才可确认。只读位置不允许合并。主进程在目录写锁内复核名称、对象身份和元数据版本，先独占创建并同步 `wsd.json.ownership-*.bak`，再校验并原子提交。备份是合并前的完整原字节。目标已有描述、颜色、时间字段及互斥家族优先，其余普通标签去重合并，删除旧键。记录变动时须重新核对。成功后刷新目录和[新旧两条索引](./04-search-index.md)。

[归属回归](../src/main/sidecar-ownership.test.ts)覆盖文件、文件夹、旧名复用、重启、大小写改名、原子保存、缓存、只读及备份。

**位置级语义关系 `.whale/wrel.json`**:用户创建的语义关系保存在 `<locationRoot>/.whale/wrel.json`(`{ version: 2, relations: [...] }`;端点可以是标签、文件或文件夹,文件端点以位置相对路径保存),与逐文件 `wsd.json`、可重建索引和界面偏好分离。缺文件读取为空且不创建文件;损坏、不可读或版本 / 结构不符会在图谱中显示错误,不会伪装成"没有关系"。version 1 的纯标签文档只读兼容,读取时不改写;下一次创建 / 编辑 / 删除在同一位置锁内重新读取并只修改目标记录,再经 `atomicWriteJson` 以 version 2 原子升级落盘。文件损坏时创建、编辑、删除一律失败并原样保留文件——不隔离、不覆盖(比 `wsd.json` 的"确认后恢复"更保守),因为它可能是用户唯一可读的恢复来源。最后一条删除后移除稀疏存储;`.whale` 为链接、位置只读或路径越界时主进程拒绝写入。实现 [src/main/semantic-relations.ts](../src/main/semantic-relations.ts),契约 [src/shared/semantic-relations.ts](../src/shared/semantic-relations.ts)。`wrel.json` 与 `wtaglib.json` 均登记在 legacy sidecar 保留名单,不会被折叠进 `wsd.json`。

## 3. 标签库 / 标签组

- **侧栏标签库**([src/renderer/components/TagLibrary.tsx](../src/renderer/components/TagLibrary.tsx)):可拖、可点击筛选
- **标签组**([src/renderer/components/TagGroups.tsx](../src/renderer/components/TagGroups.tsx)):组有自己的颜色,组内 tag 自动继承;支持新建、重命名、删除(带确认)、加/删 tag——重命名只改组的本地显示名(`taglibrary` slice 的 `title`,随 redux-persist 落盘),不动 tag 字符串、文件与 `.whale/` sidecar
- **per-location 标签库描述**:`.whale/wtaglib.json` —— 每 tag 一条描述文字;写入是读-改-写(只改目标 tag),基底经 [merge-read.ts](../src/main/merge-read.ts) 读取:文件损坏时先隔离为 `wtaglib.json.corrupt-<时间戳>` 再从空开始,一次编辑不会丢掉其余 tag 的描述;IO 错误上抛而不是当空覆盖。文件格式 `{ version: 1, descriptions: { [tag]: string } }`;空 / 纯空白描述即删除该条,删掉最后一条时删除 `wtaglib.json`,删除失败则写入显式的空文档,避免旧描述复活
- **编辑现有文件的标签**时，[TagMetaContextProvider](../src/renderer/hooks/TagMetaContextProvider.tsx) 根据操作时可见的标签计算每个文件的新增和移除项。单选和多选都只发一次 `sidecar:editTags`，不回传旧说明，也不把未改动的文件名标签复制到 sidecar。说明编辑独立走 `sidecar:write`。
- [主进程](../src/main/ipc/meta.ts) 按父目录分组，最多并行处理 4 个目录。[editDirectoryTags](../src/main/sidecar.ts) 在目录锁内读取最新内容，按输入顺序合并，最后通过 `persistWsd` 一次提交该目录的改动。移除只影响明确指定的标签。新增评分、工作流阶段、四象限、日期、时间段或坐标时，各自同类互斥。普通增删保留未读到的标签和其他字段。
- 主进程按输入顺序返回标签或错误，汇总去重后的成功路径，按位置刷新已有索引。单项校验失败只跳过该项，读写失败只影响所在目录。渲染层对涉及同一路径的操作排队，按回执更新界面，详见 [目录数据](./08-data-depth.md)。
- **智能集合**　在[本机可写位置](./13-security.md#collection-root)使用 `collection:editTags`，随增删项发送选中时的索引快照和文件标识。[集合写入](../src/main/collection-tags.ts)按父目录分组，最多并行处理 4 个目录。锁内核对身份、归属和有效标签，与普通目录共用互斥及合并规则。不能移除文件名标签。每次发布前再次核对身份，若期间有文件被替换，则丢弃本次临时内容，保留被拒项原有字段，仅重新提交通过检查的同目录项。
- [目录回执](../src/main/collection-tags.ts)按绝对路径匹配。每个目录释放写锁后报告结果，待所有目录处理完再同步已保存项的索引。若记录进度时出错，其他目录照常结束，最终结果仍区分实际成功和失败。[强退恢复](./02-file-io.md#collection-receipt)通过提交摘要核对缺少回执的写入，仅明确失败的项可按原始快照和增删意图手动重试。无提交凭据的旧记录可以查看磁盘当前标签，人工确认或放弃只移除本机对应提醒。详见[索引与重查](./04-search-index.md#smart-collections)。

## 4. 互斥家族(同源规则)

| 家族 | 形态 | 互斥规则 | 颜色 |
|---|---|---|---|
| 评分 rating | `1star` `2star` `3star` `4star` `5star` | 1 文件至多 1 个 | 统一金 `#ffcc24`(不被 per-tag / group 覆盖) |
| 工作流 workflow | 阶段名(由 WorkflowManager 配置) | 1 文件至多 1 个 | 按阶段颜色,fallback 绿 `#008000` |
| 象限 quadrant | `urgent-important` 等 4 值 | 1 文件至多 1 个 | red / amber / blue / grey |
| smart date | `20260704` 等 7 种日期紧凑形 | 1 文件至多 1 个 | 无内置色,按 group / per-tag |
| 期间 period | `20260704-20260710` | 1 文件至多 1 个 | 紫 `#8b5cf6`(可被 per-tag / group 覆盖) |
| 坐标 geo | `geo:lat,lng` | 多份 | 无边框的 `<LocationOnIcon>` 图钉;颜色按坐标哈希取 `GEO_MARKER_PALETTE`(与地图标记同色),解析不出坐标时回落蓝 `#1976d2`(`GEO_TAG_COLOR`);可被 per-tag / group 覆盖 |

**实现位置**:`[src/shared/smart-tags.ts](../src/shared/smart-tags.ts)` 暴露:

- `withSingleRating(tags)` / `withSingleWorkflow(tags)` / `withSingleQuadrant(tags)` / `withSingleDateTag(tags)` / `withSinglePeriodTag(tags)`
- `isStaleDateTag(tag, now?)`
- `isAnyDateShapeTag(tag)`(主进程迁移 + 渲染层 PropertiesTray 用)
- UI / MCP 的标签变更在调用侧用 `normalizeSmartTags(tags)` 收敛 —— 同族"last wins",跨族不动;`writeSidecar` / `updateFileTags` 是通用底层 API,不自行归一化(`updateFileTags` 只做字符串过滤与去重)

**smartFunctions 验鲜**:`smartFunctionalityOfTag(tag, now)` 对过期日期(`now` 视角下不再鲜)返回 null,降级为 `日期` chip 折叠(见 §6)。

## 5. 颜色三级回退

[src/renderer/domain/tag-colors.ts](../src/renderer/domain/tag-colors.ts) `getTagColor(tag, tagColors, groups)` 优先级:

1. `isRatingTag(tag)` → `RATING_COLOR = '#ffcc24'`(永远统一金,**不允许覆盖**)
2. `tagColors[tag]` —— 用户自定义 per-tag 色(`''` = 用户显式清过色,见下)
3. 组内 → 继承组色
4. `isPeriodTag(tag)` → `PERIOD_COLOR = '#8b5cf6'`(可被 per-tag / group 覆盖)
5. workflow / quadrant → `WORKFLOW_COLORS[tag]` / `QUADRANT_COLORS[tag]` 各自专用色
6. geo → 按坐标哈希取 `GEO_MARKER_PALETTE`,解析不出坐标时回落 `GEO_TAG_COLOR`
7. `undefined` → 使用默认 outlined

[tag-colors.test.ts](../src/renderer/domain/tag-colors.test.ts) 覆盖 rating、per-tag / group、period、geo 与普通 tag 的默认分支;workflow、quadrant、解析不出坐标时的 geo 回退与清色标记(`TAG_COLOR_CLEARED`)目前没有逐项单测。

**清色标记**:用户在 TagMetaDialog 里点「清除颜色」时,[appearance.ts](../src/renderer/reducers/settings/appearance.ts) 写入 `TAG_COLOR_CLEARED`(`''`,见 [tag-colors.ts](../src/renderer/domain/tag-colors.ts)),而不是 `delete tagColors[tag]`。原因:自动上色用「这个 tag 有没有 key」判断新 tag,删 key 会被下一帧重新染色,清色按钮等于无效。`getTagColor` 对 `''` 仍按未上色处理(落到组色 / 内置色),展示端(TagMetaDialog / PropertiesTray)用 `||` 取值;两处自动上色(TagMetaContextProvider 的批量、TagGroups 加标签)用 `tag in tagColors` 判定。

**自动上色**由 [TagMetaContextProvider](../src/renderer/hooks/TagMetaContextProvider.tsx) 按标签展示顺序调用 [missingTagColors](../src/renderer/domain/tag-colors.ts)。遇到首个新标签时统计一次已有颜色数，再按 `TAG_PALETTE` 轮转。手动清空的颜色保留空字符串并计入起始位置，重复标签不占新位置。每批最多派发一次 `setTagColors`。

## 6. Smart Date 与 `日期` 折叠

[src/shared/smart-tags.ts](../src/shared/smart-tags.ts) 7 个日期类 functionality 的存储值与鲜度窗口:

| functionality | 存储值(紧凑) | 鲜度判定(`now` 视角) | 过期降级 |
|---|---|---|---|
| `now` | `20260704T1430` | **同一分钟内**(`now` 降级前为默认)—— 严格 ≈ 60s | 折叠到 `日期` chip |
| `today` | `20260704` | `now` 的本地日期 ≡ 存储值 | 折叠到 `日期` chip |
| `yesterday` | `20260703` | `now` 的前一天 ≡ 存储值 | 折叠到 `日期` chip |
| `tomorrow` | `20260705` | `now` 的后一天 ≡ 存储值 | 折叠到 `日期` chip |
| `nextWeek` | `20260713` | 指向下周一;当 `now` ≥ 该周一 → stale | 折叠到 `日期` chip |
| `currentMonth` | `202607` | `now` 的本地年月 ≡ 存储值 | 折叠到 `日期` chip |
| `currentYear` | `2026` | `now` 的本地年 ≡ 存储值 | 折叠到 `日期` chip |

**鲜度谓词**内联在 `smartFunctionalityOfTag` 内，通过 `resolveSmartTag(fn, now)` 直接比较。

`useNow()` hook([src/renderer/hooks/useNow.ts](../src/renderer/hooks/useNow.ts))每分钟 tick 提供 `now`(共享单定时器 + `useSyncExternalStore`)。唯一直挂调用点是 `file-list/useVisibleEntries.ts`(经 `FROZEN_NOW` 门控,仅 `date:`/`smart:*` 过滤消费 tick);`TagMetaContextProvider` 仅在存在日期族标签时用 `subscribeNow` / `getNowSnapshot` 条件订阅,`PropertiesTray` 只在 addTag 动作时取 `new Date()`。

**chip 标签鲜度**：[useTagDisplayLabels](../src/renderer/hooks/useTagDisplayLabels.ts) 批量包装 `tagDisplayLabel`，仅当展示标签包含日期形 tag（`isAnyDateShapeTag`）时订阅每分钟 tick；label 数组按 index 对齐。已接入 InlineTagInput、EntryTagChips（含 overflow popover）、PropertiesTray、GanttRow tooltip、GalleryCell 角标 + tooltip。TaskReminder 的 workflow 分组与 `now` 无关，不订阅；菜单和对话框打开时即取最新值。

**降级展示**:过期日期不再显示具体值,统一折叠进 **`日期` chip`,显示文本 "日期 (n)"(en/zh 同),`STALE_DATE_FOLD_COLOR = '#9e9e9e'` 中性灰,`HistoryIcon` 图标。在 `TagLibrary` 渲染时位于标签库"日期组"簇内最后一项。

**标签库"日期组"视觉**:

```
┌─ 日期 ──────────────────────────┐
│ [今天(5)] [本月(12)] [今年(8)] │
│ [📅 期间(3)]                   │  ← period: 折叠(深紫)
│ [🕘 日期(17)]                  │  ← date: 折叠(中性灰,过期聚合)
└────────────────────────────────┘
```

`smart:` 簇 / `period:` chip / `date:` chip 共享外框 + 浅底色 + 顶部 overline "日期"。每个 chip 仍独立 clickable / draggable(数据模型独立)。

`tagDisplayLabel(tag, t, now = new Date())` 返回:

- active smart date → i18n 模板名("今天" / "本月" 等)
- active `now` → 紧凑时间戳字符串 `YYYY-MM-DD HH:MM`(**非** i18n 模板)
- 过期 → 落回紧凑字符串(由 `date:` 折叠 chip 接管显示)
- period → `t('tagPeriodRange', { start, end })` 紧凑短格式

## 7. 期间标签拖拽

用户从标签库拖 `period:` chip 到文件行 / 文件夹行 / 多选 selection:

1. Row visual fade to `opacity: 0.5`(drop accept)
2. drop 时**不立即写**,弹 [src/renderer/components/PeriodTagDialog.tsx](../src/renderer/components/PeriodTagDialog.tsx)
3. 对话框含 起始日 / 截止日 两个原生 `<input type="date">`(不引 MUI X DatePicker);`end >= start` 校验(允许单日)
4. 确认 → 写 `YYYYMMDD-YYYYMMDD` 紧凑形;取消 / Esc / 关闭均不写

日历 DayCell **不接** `period:` drop(期间属"跨日",日历单格无自然落入)。

> **遮罩**：`NoopBackdrop` 使用真实无过渡 scrim（`position:fixed; inset:0; rgba(0,0,0,0.5)`），点击外部正常关闭，并保留 Modal 的焦点陷阱。

对话框的 Provider、状态与 hook 都住在 [src/renderer/components/PeriodTagDialog.tsx](../src/renderer/components/PeriodTagDialog.tsx),`usePeriodTagDialog()` 暴露:

```ts
type DialogState = {
  defaultStart?: string;
  defaultEnd?: string;
  anchorPosition?: { top: number; left: number };  // Gantt 点击时弹,跟着锚点
  onConfirm?: (period: string, start: string, end: string) => void;
}
openDialog(state: DialogState): void;  // 注意:无 entry,dialog target-agnostic
closeDialog(): void;
```

`onConfirm(period, start, end)` 拿到紧凑 `YYYYMMDD-YYYYMMDD` 与起止日期串。

## 8. `InlineTagInput` 编辑器

[src/renderer/components/InlineTagInput.tsx](../src/renderer/components/InlineTagInput.tsx) chip 编辑器:

- **chip 渲染**:已有标签渲染为可删除 MUI `Chip`,使用 `chipSx(getTagColor(...), false, tagShape)` 着色
- **提交语义**:`Enter` / `Space` / `Blur` 任一触发 `commit()`,把 `input.trim()` 推给 `onAdd` 并清空输入框。**避开逗号**(geo `geo:lat,lng` 含逗号)。输入法组合期(候选框里的 Enter / Space)一律早退,不提交 —— `isImeComposing(e)` 见 [docs/10 §15](./10-ui.md),行内重命名、搜索框、PromptDialog 等所有 Enter 语义都用同一守卫
- **Backspace + 空输入** → 删除最后一个可见 chip(token-input 标准 affordance)
- **点容器空白自动 focus** 到 input(`data-tag-input` 选择器);点 chip 的 `×`(`MuiChip-deleteIcon`)不抢焦点
- **geo 标签隐藏**:`visibleTags = withoutGeoTags(tags)`,由 Mapique 写
- **只读模式**:`readOnly` 时不渲染 `InputBase`,chip 不带 `×`;无标签时显示 `t('noTagsYet')` 占位
- **MUI 9 API**:`InputBase` 的 `inputProps={{ 'data-tag-input': true }}` 仍可用;无需 `slotProps` 迁移

`PropertiesTray` 接管单文件 + 多选两路标签编辑流。Mapique 详情面板的 chip 行为不变。

## 9. `TagMetaDialog`

在 chip 上右键打开,编辑**单个标签的元数据**:

- 改颜色(per-tag override;色板为 `<button>` 可键盘聚焦,`aria-pressed` 标示选中)
- 重命名
- 保存失败内联显示错误(Alert,对话框保持打开可重试)

不影响侧栏 / 标签库其它 chip。

## 10. 标签库合簇

`TagLibrary.tsx` `TagGroups.tsx` 把以下折叠键渲染为独立 chip(cluster 视觉,数据仍独立):

- `geo:`(Location 簇,独立)
- `smart:<fn>` × 7(日期组,模板名 + count)
- `period:`(日期组内)
- `date:`(日期组内最后一项,过期聚合)
- 其它普通 tag(可拖,按 group 分组)

`TagMetaContextProvider.allTags` 注入折叠键的 `count`(纯渲染辅助,不写入 sidecar)。 同一次统计里，每个不同的标签只分类一次，时间更新或目录标签变动时重新计算。周期与过期日期各按文件计数，坐标按出现次数计数。

分组折叠按钮带 `aria-expanded` 与 `aria-label`(`${展开 / 收起}: {组名}`)—— 图标按钮只有 Tooltip 时对读屏是匿名的,约定见 [docs/10 §15](./10-ui.md)。

## 11. 存量数据迁移(主进程启动后台扫描)

[src/main/migrate-date-tags.ts](../src/main/migrate-date-tags.ts) 一次性迁移老前缀格式:

```ts
migrateSidecarTags(tags): { tags: string[]; changed: boolean }
  // 纯函数:剥离 (today|yesterday|tomorrow|now|week|month|year)- 前缀
  // + 用 isAnyDateShapeTag 收敛 date + period 家族 last-wins

runMigration(allowedRoots): Promise<MigrationResult>
  // 启动后台 scan 所有 .whale/wsd.json / .whale/wsm.json,per-file 原子写
  // 首次备份生成 <file>.bak-dateprefix + .whale/_migration-state.json 标志
  // 二次运行幂等(只看 changed)
```

迁移 `wsd.json` 时，在同一把跨进程写锁内重读、备份并提交。首次扫描遇到 `EBUSY` 会报告失败，继续处理其他目录，并暂缓写入该位置的完成标志。下次启动时，仍会为上次未取得锁的文件备份原始内容。

**触发时机**:首次**非空** `fs:setAllowedRoots` 推送时 —— [fs-roots.ts](../src/main/ipc/fs-roots.ts) handler 里 `triggerStartupMigration(getAllowedRoots())`(once-guard 防 location 增删的重推送重跑;空推送不消耗 guard,渲染层 rehydration 前可能先推一次 `[]`)。不能放在 `bootstrap()` 里:那时 roots 必为空(渲染层尚未挂载),迁移会空跑 —— 见 [docs/09 §24](./09-known-issues.md)。

## 12. 已知取舍

- `tagDisplayLabel` 不在 `now` 状态下显示 i18n 模板名(因为精度到分钟,显示原 `2026-07-04 14:30` 比"此刻"更有信息量)
- 期间家族"过期"无专门折叠(与 `date:` 共用 `isAnyDateShapeTag` 边界,但通过 `isPeriodTag` 排除)
- 文件夹元数据(`.whale/wsm.json` 的 `tags`)也对日期家族做互斥收敛,批量子目录打标时每个子目录各自互斥
- 裸 4 位(`2026`)/ 6 位(`202606`)数字既是 year/month smart tag 的**规范存储形式**([migrate-date-tags.ts](../src/main/migrate-date-tags.ts) 把 `year-2026` / `month-202606` 重写成裸串),"单日期"收敛也必须认得它们;但用户自建的编码标签(`2019`、`123456`)与之一模一样,收敛时会被当成旧日期清掉。字符串无法区分 provenance,属已知取舍;根治需改为带前缀存储 + 数据迁移
- `nextWeek` 在它指向的那个**周一**就会 stale(过了当日 0:00 立刻降级)
- `NOW_TAG_FRESH_WINDOW_MS` + `isNowTagFresh()` 定义 `now` smart tag 的鲜度窗口，与分钟截断比较严格等价。
- `TagLibrary.tsx` 使用 react-window：cluster（`smart:` / `period:` / `date:`）是 `List` 第 0 行，普通标签由 [tag-library-pack.ts](../src/renderer/components/tag-library-pack.ts) 按容器宽度贪心打包，行级 `useDynamicRowHeight` 测量高度；大库只挂载可视窗 + overscan。`geo:` 留在普通标签流，DnD 仅作用于可见行内已挂载的 chip。
