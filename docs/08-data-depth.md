← 返回 [plan.md](../plan.md)

# 08. 数据层与全局递归深度

> `DirectoryContentContextProvider` 单一数据源、全局 `viewDepth`、path-keyed 投影、截断、防抖。

## 1. 单一数据源

[src/renderer/hooks/DirectoryContentContextProvider.tsx](../src/renderer/hooks/DirectoryContentContextProvider.tsx) 是所有视角消费的同一份数据，拆成**两个 context**，让只读数据的消费者不被 loading/sort/视角等 UI 字段变化连带重渲染（反之亦然）：

- **`DirectoryContentContext`(meta)** —— 只在 entries / sidecar 投影内容变化时变（重新扫描或成功写盘后的本地 patch），单纯排序不变。hook:`useDirectoryContent()`。
- **`DirectoryUIContext`(ui)** —— 只在**加载/排序/视角/尺寸/用户动作**时变。hook:`useDirectoryUI()`。
- 合并 hook `useDirectoryContentContext()`(读两片,给 FileList / TagMetaContext 等同时要数据和 UI 的用)。

```ts
interface DirectoryContentMetaValue {
  entries: DirEntry[];                   // 文件 + 目录混合(viewDepth 内所有可见)
  dirs: DirEntry[];                      // 仅目录(FolderViz 重建树用)
  tagsByName: Map<string, string[]>;     // path → tags
  descByName: Map<string, string>;       // path → description
  geoByName: Map<string, { lat: number; lng: number } | null>; // path → geo
  recursiveTruncated: boolean;            // 递归扫描被 MAX_RECURSIVE_ENTRIES 截断
  flatTruncated?: boolean;                // 平铺列表实际超过 MAX_DIRECTORY_ENTRIES
  sidecarIssues?: SidecarIssue[];        // 损坏、读不出的 wsd.json 或待核对的标签归属
}
interface DirectoryUIValue {
  loading: boolean;
  error: string | null;
  sort: SortState;
  setSort: (sort: SortState) => void;
  refresh: () => Promise<void>;          // 触发重新扫描
  applySidecarUpdates: (updates: readonly { path: string; meta: SidecarMeta }[]) => void;
  // 仅在调用方确认写盘成功后本地补丁；不重扫目录，也不负责失败回滚
  viewMode: ViewMode;                    // per-folder 视角(wsm.json 覆盖 ?? 全局默认)
  entrySize: number;                     // per-folder 网格单元边长(px)
  setViewMode: (mode: ViewMode) => void;
  setEntrySize: (px: number) => void;
}
// 合并(legacy,读两片):
type DirectoryContentContextValue = DirectoryContentMetaValue & DirectoryUIValue;
```

三个 Map 由**单趟遍历未排序 entries**产出。`entries` / `dirs` 的排序只改变显示数组；标签、描述、地理三张 Map 依赖未排序条目与 `sidecarsByPath`，因此翻转排序不会重建这些内容投影。

**保存后的局部更新**由 `TagMetaContextProvider` 调用 `applySidecarUpdates` 完成。[标签编辑](./03-tagging.md) 只把主进程确认保存的标签写回 `sidecarsByPath`，批量操作一次更新全部成功路径。失败项保留原样，上抛的错误携带 `updatedCount` 和完整的 `errors`。条目数组和对象引用保持不变，递归视图无需重新扫描目录或重读全部 sidecar。

仅在读取目录期间保留本次读取的补丁表。读取完成前，同一路径收到的标签和说明补丁按字段合并，显式清空也保留。当前读取完成时把补丁覆盖到读回的快照并释放补丁表。新读取使用独立的表，能看到保存之后的外部修改。序号过期的读取整份丢弃。

**Map 全部以 `entry.path` 作 key**,同名跨目录文件互不污染。`FileList`、`PropertiesTray`、`EntryCard`、`GridCell`、`MapiqueView`、`TagCloudView`、`KnowledgeGraphView`、`kanban.ts` 的 `bucketEntries` 等所有消费方都用 `e.path` 查。

**图谱数据与列表筛选分离**：`FileList` 同时把 Provider 的原始 `entries` 放进 `FileCellData.knowledgeGraph.entries`，把经过 `activeTag` 过滤的数组留在 `FileCellData.entries`。新版知识图谱只从 `knowledgeGraph.entries` 构图；点击普通标签 chip、切走再切回图视角或显式从图内应用列表筛选，都不会缩小图的数据全集。旧版图也读取这份原始 entries，避免回退后行为反转。

`aggregateRecursiveEntries(visible, sidecars)` 纯函数保留在 [src/renderer/domain/recursive-entries.ts](../src/renderer/domain/recursive-entries.ts)，仅供测试；生产投影由 Provider 创建。

## 2. 全局递归深度 `viewDepth`

[src/renderer/reducers/settings/browser.ts](../src/renderer/reducers/settings/browser.ts)(`settings` 已按域拆分:接口在 [settings/types.ts](../src/renderer/reducers/settings/types.ts),拆分说明见 [docs/01 §13](./01-architecture.md)):

- `viewDepth: number`,clamp `[1, 5]`,默认 `1`(`DEFAULT_VIEW_DEPTH = 1`)(等同"只看当前目录",向后兼容)
- `SET_VIEW_DEPTH` + `setViewDepth(n)` action
- redux-persist 持久化(全局,不分位置 / 不分文件夹)
- 迁移兜底:`if (base.viewDepth === undefined) base = { ...base, viewDepth: DEFAULT_VIEW_DEPTH }`

**视图消费**:

- 深度为 1 时，主列表通过 `directorySnapshot` 按 `limit: MAX_DIRECTORY_ENTRIES + 1` 和 `showHiddenFiles` 请求当前目录。主进程按 `Dirent` 类型和名称筛出前 10,001 项，短时间返回目录可复用经校验的名称顺序，重新读取属性和侧车。符合条件的大目录先发布[渐进快照](./02-file-io.md)，渲染层按下标替换待补属性的条目，复用已完成的条目和标签、描述、地理位置映射。预览与各批次共用一次侧车读取，达到 512 项时走 [JSON 快照](./03-tagging.md)，小目录使用 `readSidecarsDetailed`，回退完整读取时若名称不一致再重读。中途更新至少间隔 150 ms，到达末批后直接提交。按名称升序时沿用主进程顺序，增量刷新和其他排序仍按当前列排序。链接需要查明实际类型，整批读取后按需重排。
- 手动刷新会强制重新枚举目录，保留已有行直到新属性和侧车都就绪。平铺主列表在无预览时请求[紧凑完整快照](./02-file-io.md)，同时兼容完整条目数组。渐进读取丢批时仍用默认的完整数组恢复。
- 文件属性先完成时，主列表仍等待对应的侧车读取再显示新目录。渲染层只保留最近一次健康的大目录映射，条件为 JSON 不超过 2,097,152 个 UTF-16 码元，没有待合并的本地修改。返回时重新请求侧车，逐字比较响应并核对目录、路径和顺序。完全相同才复用标签、描述和坐标，文件大小和修改时间均来自新一轮扫描。
- 深度为 2 至 5 时，`listDirectoryRecursive` 接收 `maxDepth`、`showHiddenFiles` 和 `force`。主进程先列出本层条目，再依次扫描排好序的子树。每次扫描共用一份剩余条数，最多同时查 16 项文件属性，额度用完就停止进入新分支。界面按完整路径批量调用 `readSidecardsForPathsDetailed`。
- 深度大于 1 时，[列表行](../src/renderer/components/Row.tsx)在文件名下标明相对**当前浏览目录**的父目录，直属项显示 `.`。长路径优先显示末端，悬停和读屏均能获取完整路径。只为已挂载行计算来源，沿用 32 / 56 / 72 px 固定行高。返回深度 1 后恢复单行名称。[搜索结果](./04-search-index.md)以索引根为基准，两处共用 [relativeParentPath](../src/renderer/services/path-util.ts)。

**性能护栏**:

- 平铺和递归的显示上限均为 10,000 项，定义见 [recursive-limits.ts](../src/shared/recursive-limits.ts)。主进程先排除 `.whale` 和设置要求隐藏的条目，最多多返回 1 项。只有收到第 10,001 项时才提示截断，这项不参与渲染、标签统计或元数据读取。
- 切换目录时，`DirectoryContentContextProvider` 在当前路径与已加载路径不同时提供空列表和加载状态，避免操作上个目录的文件。刷新同一目录时保留当前行，列表返回后即可使用，说明与标签随后补齐。
- `filterRecursiveEntries` 按相对 root 的完整路径剪枝:`showHiddenFiles=false` 时,隐藏目录及其所有后代不进入 entries 或 sidecar 批量读取,避免出现无父行的文件/幽灵图节点;`.whale` 在任何设置下都剔除(主进程扫描本就跳过它,这里用同一个 `isListedEntryName` 钉住不变量)。平铺列表(`showHiddenFiles=true`)走同一判定
- `DirectoryContentContextProvider` 内 `useEffect` 200ms 防抖(`setTimeout` + `debouncedDepth` 守卫),拖动 1→5 只触发 1 次递归 IPC
- 工具栏和文件操作触发的 `refresh()` 保留原有行并完整重读当前目录，递归时强制重扫。监听事件在平铺模式等待 24 ms，递归模式等待 300 ms，最多合并 1 秒。若仍在读取，先完成当前加载，再合并检查期间的变化。
- [directory-changes.ts](../src/renderer/domain/directory-changes.ts) 将同一批通知按直接子项去重。健康且未截断的平铺列表复用未变条目和标签，只为改动项读取属性和标签。文件夹的直接子项变更也会触发文件夹时间更新。更深的事件不影响当前视图。丢失文件名、目录本身变更、超过 128 项、数量不符、截断或读取异常时回退到完整扫描。
- 每次 `load` 带单调序号:慢的前一次目录 / 深度请求返回后直接丢弃,不覆盖新目录的 entries、也不清新加载的 loading 态;`SearchBar.runSearch` 同规则(旧查询晚到不得覆盖新查询的结果或错误)

## 3. 批量 sidecar 读取 IPC

发现[改名与旧名复用](./03-tagging.md#改名与标签归属)时，增量刷新立即撤下冲突旧名的元数据并完整复查。平铺和递归读取都保留同目录健康条目。已发出的本地写入稍后返回时，不得将原标签重新覆盖到待核对路径上。

[src/main/ipc/meta.ts](../src/main/ipc/meta.ts) 注册 `sidecar:readForPathsDetailed` handler；入参逐个过 `assertWithinAllowedRoot`，任一路径在已配置位置之外整批拒绝。主进程 [src/main/sidecar.ts](../src/main/sidecar.ts) 的 `readSidecardsForPathsDetailed(paths)` 采用**单趟按目录读取**：

1. 按 `path.dirname` 分组，记录每个目录要查询的 basename。
2. 通过 `Promise.allSettled` 对每个目录调用一次 `readSidecarsDetailed(dir, names)`；单目录失败不影响其他目录，错误进入 `issues`。
3. 目录没有 `wsd.json` 时，[readAfterMiss](../src/main/sidecar.ts) 先检查旧版逐文件 sidecar。只有存在待迁移文件且位置可写、路径未重定向时，才取得跨进程目录锁，重读后按需合并到 `wsd.json`。只读位置或链接目录只在内存中读取，空目录不会创建 `.whale`。

整个批量只走一次 IPC，并保留目录级 `wsd.json` 读取的摊销与 legacy 兼容。

## 4. IPC 注册与命名约束

`readSidecardsForPathsDetailed` 定义在 `sidecar.ts`，handler 在 [src/main/ipc/meta.ts](../src/main/ipc/meta.ts) 注册，由 [src/main/ipc/index.ts](../src/main/ipc/index.ts) 调用 `registerMetaHandlers()`。新增 IPC 模块必须同步两处：在 `src/main/ipc/index.ts` 调用注册函数，并在 `src/main/ipc.test.ts` 的 `IPC_MODULE_SPECS`（每个用例前清 require 缓存的模块清单）登记。

`preload.ts` 暴露的桥名是 `readSidecardsForPathsDetailed`（`cards`，沿用现有拼写，**不改名**）。主进程函数 `readSidecars` / `readSidecarsDetailed` 用 `cars`，而 `readSidecardsForPaths` / `readSidecardsForPathsDetailed` 用 `cards`；改名必须同时修改渲染层、preload、共享类型与文档。

## 5. 排序行为

`compareEntries(a, b, sort)` 在 `DirectoryContentContextProvider` 内:

- **depth-blind**:不接收 `viewDepth` 参数,深度 > 1 仍按 `a.name.localeCompare(b.name, …)` 比较;没有按完整路径排序
- size / modified / extension 语义不变

标签点击后的过滤按 `entry.name` 匹配文件名；path-keyed Map 只保证同名文件的元数据互不污染，不代表按完整路径过滤（生产投影见 §1）。

## 6. 目录 / 文件分离

context 暴露:

- `entries`:深度内**所有可见条目**(文件 + 目录)—— List/Grid/Gallery/Kanban/Calendar/Matrix/Mapique/TagCloud/KnowledgeGraph 用
- `dirs`:仅目录的辅助投影
- FolderViz 直接复用 context 的 `entries`,以 `useMemo` 重建嵌套树;filter 变化不重扫文件系统。

## 7. loading / error / 截断 UI

- 工具栏 Refresh 按钮旁 spinner(loading 状态)
- FileList 容器半透明 Backdrop(loading 期间)
- **FileList 内容区顶部 `<Alert severity="warning">`**([FileListBanners.tsx](../src/renderer/components/file-list/FileListBanners.tsx) 的 `recursiveTruncated` 分支):**在 header 之上、各视角 body 之上，对所有视角统一显示**；各视角根组件无需重复渲染 Alert。
- Mapique 的 in-flight loading 经 FileList 的 `loading` prop 透传

## 8. 工具栏 Slider

[src/renderer/components/FileToolbar.tsx](../src/renderer/components/FileToolbar.tsx) 顶部全局深度 Slider:

- 70px (`sx={{ width: 70 }}`),无 marks,`valueLabelDisplay="auto"`,`min=1, max=5, step=1`
- 拖动直接 `dispatch(setViewDepth)` —— **不在 toolbar 做防抖**(200ms 防抖在 Provider 内,见 §2 性能护栏)

只有这一个深度滑块,各视图不自带。

## 9. 空 / 边界

- `currentDirectoryPath === ''`(无 location 选中)提前 return 清空状态,不进 IPC
- 单层空子目录场景下深度 1 ≡ 深度 2 的 `entries` / `tagsByName` / `visible`，目前没有专门的等价性测试；深度切换关键路径由 [DirectoryContentContextProvider.test.tsx](../src/renderer/hooks/DirectoryContentContextProvider.test.tsx) 覆盖（空递归扫描回读根 wsd、递归 sidecar 保留、隐藏后代剪枝、过期结果丢弃）。
- 深度 5 的大工程目录(`node_modules`)有 200-500ms 扫描延迟 + 截断 + loading 反馈,可感知但不卡死

## 10. 深度设置存储

全局 `viewDepth` 是唯一的深度设置,不分视角、不分位置(`vizType` 在 FolderViz 仍按位置保存);旧版本写进 localStorage 的 `whale.folderViz.<id>` / `whale.tagCloud.<id>` / `whale.kg.<id>` 里的 `maxDepth` 字段启动时不清理、也不再读取,无害。

## 11. 已知取舍

- **递归扫描缓存**由 [recursive-cache.ts](../src/main/recursive-cache.ts) 管理。`.whale/index-recursive/d<深度>.json` 保存含隐藏项的扫描，`d<深度>-visible.json` 保存过滤后的扫描，均不缓存 sidecar。读取校验目录路径、修改时间和扫描时间。通过链接到达的缓存不读写，位置只读时不写缓存。
- **缓存失效**由文件操作和 [目录监听](./04-search-index.md) 触发。监听广播前按变更所在目录更新相关祖先与深度的失效时间，丢失文件名时标记整个位置。主进程最多记录 4,096 个目录，超出后让更早的缓存全部失效。普通请求可以共享同一份在途扫描，强制刷新会跳过磁盘缓存和早先的请求。旧扫描不能覆盖新缓存，刷新失败后下次会重新扫描。
- 不支持按文件夹覆盖深度；如确有需求，再考虑与视角、尺寸一样写入 `wsm.json`。
