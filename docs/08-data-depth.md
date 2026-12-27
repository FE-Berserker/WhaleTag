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
  flatTruncated?: boolean;                // 平铺列表触到 MAX_DIRECTORY_ENTRIES(可能只是大目录的采样)
  sidecarIssues?: SidecarIssue[];        // 最近一次加载里损坏 / 读不出的 wsd.json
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

**保存后的本地 patch**：`TagMetaContextProvider` 的 `save` / `saveMany` 仍先经过原有写盘与全部 settled 合同；单文件保存成功、或批量中的每个成功路径，才调用 `applySidecarUpdates` 局部更新 `sidecarsByPath`。条目的数组与对象引用保持不变，递归视图也不会为标签保存再跑 `listDirectoryRecursive` / sidecar 全量 IPC；失败路径不 patch，完整错误与 `updatedCount` 仍按原合同上抛。补丁记录保存完成时的 load 序号：此前已经在途的读取会用本地补丁覆盖旧快照，保存完成后才启动的读取则以磁盘为准，让其他程序的外部更新正常生效。最新 load 无论成功或失败，settle 后都会清理已终结的补丁；由单调 load 序号判定为过期的请求整份丢弃，不能覆盖新目录或新补丁。外部 watcher 事件之后仍按 §2 的合并规则做最终磁盘对账。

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

- 深度 = 1：走 `listDirectory(dirPath, { limit: MAX_DIRECTORY_ENTRIES })` + 单 `ipcApi.readSidecarsDetailed(dir, names)`，只读取当前目录；返回条数达到上限时 context 的 `flatTruncated` 为 true(见性能护栏)。
- 深度 > 1:走 `listDirectoryRecursive(currentDirectoryPath, { maxDepth: viewDepth })` + 批量 `ipcApi.readSidecardsForPathsDetailed(allPaths)`

**性能护栏**:

- `MAX_RECURSIVE_ENTRIES = 10000` —— 主进程 `listDirectoryRecursive` 切片截断(剩余配额递归)
- `MAX_DIRECTORY_ENTRIES = 10000`(与递归上限同在 [recursive-limits.ts](../src/shared/recursive-limits.ts))—— 单层 `listDirectory` 的 `options.limit`:主进程只对按名排好序的前 `limit` 个名字做 `stat`,IPC 不再返回整个巨型目录;渲染层以 `entries.length >= MAX_DIRECTORY_ENTRIES` 判定 `flatTruncated`,与 `recursiveTruncated` 并列暴露,`FileList` 用 `flatEntriesTruncated` 文案提示(按名称显示前 N 个,其余用搜索或打开子文件夹)
- `filterRecursiveEntries` 按相对 root 的完整路径剪枝:`showHiddenFiles=false` 时,隐藏目录及其所有后代不进入 entries 或 sidecar 批量读取,避免出现无父行的文件/幽灵图节点;`.whale` 在任何设置下都剔除(主进程扫描本就跳过它,这里用同一个 `isListedEntryName` 钉住不变量)。平铺列表(`showHiddenFiles=true`)走同一判定
- `DirectoryContentContextProvider` 内 `useEffect` 200ms 防抖(`setTimeout` + `debouncedDepth` 守卫),拖动 1→5 只触发 1 次递归 IPC
- `recursiveTruncated: boolean` 在 context 中暴露,由各消费者决定是否展示
- 每次 `load` 带单调序号:慢的前一次目录 / 深度请求返回后直接丢弃,不覆盖新目录的 entries、也不清新加载的 loading 态;`SearchBar.runSearch` 同规则(旧查询晚到不得覆盖新查询的结果或错误)

## 3. 批量 sidecar 读取 IPC

[src/main/ipc/meta.ts](../src/main/ipc/meta.ts) 注册 `sidecar:readForPathsDetailed` handler；入参逐个过 `assertWithinAllowedRoot`，任一路径在已配置位置之外整批拒绝。主进程 [src/main/sidecar.ts](../src/main/sidecar.ts) 的 `readSidecardsForPathsDetailed(paths)` 采用**单趟按目录读取**：

1. 按 `path.dirname` 分组，记录每个目录要查询的 basename。
2. 通过 `Promise.allSettled` 对每个目录调用一次 `readSidecarsDetailed(dir, names)`；单目录失败不影响其他目录，错误进入 `issues`。
3. 目录没有 `wsd.json` 时，由 `withLock(dirPath, () => loadFilesOrMigrate(dirPath))` 慢路径读取并折叠 legacy per-file sidecar；可写位置可迁移到 `wsd.json`，只读位置只合并到内存。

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

- **递归扫描缓存**：`listDirectoryRecursive` 把 `DirEntry[]` 缓存到 `<dir>/.whale/index-recursive/d<depth>.json`（[recursive-cache.ts](../src/main/recursive-cache.ts)），只缓存 scan，不缓存 sidecar。读取时以 `dirPath` + `folderMtime` 双守卫校验；delete / rename / move / copy / importExternal / mkdir 六类 fs-op 钩子清理祖先缓存。对 renderer 透明，IPC 仍返回 `DirEntry[]`。同一 `(dirPath, depth)` 的并发扫描经 `inflight` 去重;缓存的读取、写入与失效清理都先过 `metaPathIsReal`，`.whale/index-recursive` 经链接到达时按缓存未命中处理——不读、不写、不删。
- 不支持按文件夹覆盖深度；如确有需求，再考虑与视角、尺寸一样写入 `wsm.json`。
