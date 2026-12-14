← 返回 [plan.md](../plan.md)

# 08. 数据层与全局递归深度

> `DirectoryContentContextProvider` 单一数据源、全局 `viewDepth`、path-keyed 投影、截断、防抖。

## 1. 单一数据源

[src/renderer/hooks/DirectoryContentContextProvider.tsx](../src/renderer/hooks/DirectoryContentContextProvider.tsx) 是**所有 9 个有效视角**消费的同一份数据。L11 起拆成**两个 context**,让只读数据的消费者不被 loading/sort/视角等 UI 字段变化连带重渲染(反之亦然):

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
  recursiveTruncated: boolean;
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

三个 Map 由**单趟遍历未排序 entries**产出(M8,曾三趟独立 useMemo)。`entries` / `dirs` 的排序只改变显示数组；标签、描述、地理三张 Map 依赖未排序条目与 `sidecarsByPath`，因此翻转排序不会重建这些内容投影。

**保存后的本地 patch**：`TagMetaContextProvider` 的 `save` / `saveMany` 仍先经过原有写盘与全部 settled 合同；单文件保存成功、或批量中的每个成功路径，才调用 `applySidecarUpdates` 局部更新 `sidecarsByPath`。条目的数组与对象引用保持不变，递归视图也不会为标签保存再跑 `listDirectoryRecursive` / sidecar 全量 IPC；失败路径不 patch，完整错误与 `updatedCount` 仍按原合同上抛。补丁记录保存完成时的 load 序号：此前已经在途的读取会用本地补丁覆盖旧快照，保存完成后才启动的读取则以磁盘为准，让其他程序的外部更新正常生效。最新 load 无论成功或失败，settle 后都会清理已终结的补丁；由单调 load 序号判定为过期的请求整份丢弃，不能覆盖新目录或新补丁。外部 watcher 事件之后仍按 §2 的合并规则做最终磁盘对账。

**Map 全部以 `entry.path` 作 key**(取代 basename),同名跨目录文件互不污染。`FileList`、`PropertiesTray`、`EntryCard`、`GridCell`、`MapiqueView`、`TagCloudView`、`KnowledgeGraphView`、`kanban.ts` 的 `bucketEntries` 等所有消费方都用 `e.path` 查。

`aggregateRecursiveEntries(visible, sidecars)` 纯函数保留在 [src/renderer/domain/recursive-entries.ts](../src/renderer/domain/recursive-entries.ts),可单测。

## 2. 全局递归深度 `viewDepth`

[src/renderer/reducers/settings/browser.ts](../src/renderer/reducers/settings/browser.ts)(`settings` 已按域拆分:接口在 [settings/types.ts](../src/renderer/reducers/settings/types.ts),拆分说明见 [docs/01 §13](./01-architecture.md)):

- `viewDepth: number`,clamp `[1, 5]`,默认 `1`(`DEFAULT_VIEW_DEPTH = 1`)(等同"只看当前目录",向后兼容)
- `SET_VIEW_DEPTH` + `setViewDepth(n)` action
- redux-persist 持久化(全局,不分位置 / 不分文件夹)
- 迁移兜底:`if (base.viewDepth === undefined) base = { ...base, viewDepth: DEFAULT_VIEW_DEPTH }`

**视图消费**:

- 深度 = 1:走现有 `listDirectory` + 单 `ipcApi.readSidecarsDetailed(dir, names)`,行为等同历史(逐像素一致承诺)
- 深度 > 1:走 `listDirectoryRecursive(currentDirectoryPath, { maxDepth: viewDepth })` + 批量 `ipcApi.readSidecardsForPathsDetailed(allPaths)`;`aggregateRecursiveEntries`([recursive-entries.ts](../src/renderer/domain/recursive-entries.ts))已无生产调用,只剩测试在用

**性能护栏**:

- `MAX_RECURSIVE_ENTRIES = 10000` —— 主进程 `listDirectoryRecursive` 切片截断(剩余配额递归)
- `filterRecursiveEntries` 按相对 root 的完整路径剪枝:`showHiddenFiles=false` 时,隐藏目录及其所有后代不进入 entries 或 sidecar 批量读取,避免出现无父行的文件/幽灵图节点;`.whale` 在任何设置下都剔除(主进程扫描本就跳过它,这里用同一个 `isListedEntryName` 钉住不变量)。平铺列表(`showHiddenFiles=true`)走同一判定
- `DirectoryContentContextProvider` 内 `useEffect` 200ms 防抖(`setTimeout` + `debouncedDepth` 守卫),拖动 1→5 只触发 1 次递归 IPC
- `recursiveTruncated: boolean` 在 context 中暴露,由各消费者决定是否展示
- 每次 `load` 带单调序号:慢的前一次目录 / 深度请求返回后直接丢弃,不覆盖新目录的 entries、也不清新加载的 loading 态;`SearchBar.runSearch` 同规则(旧查询晚到不得覆盖新查询的结果或错误)

## 3. 批量 sidecar 读取 IPC

[src/main/ipc/meta.ts](../src/main/ipc/meta.ts) 注册 `sidecar:readForPathsDetailed` handler(入参逐个过 `assertWithinAllowedRoot`,任一路径在已配置位置之外整批拒绝);主进程侧 [src/main/sidecar.ts](../src/main/sidecar.ts) 的 `readSidecardsForPathsDetailed(paths)` 并行执行两遍:

- **Pass 1**(并行 `Promise.all`):按父目录分组,每个目录 bulk 读 `wsd.json`
- **Pass 2**(并行 `Promise.all`,仅当 Pass 1 后仍有 `missing` 时):凡 wsd.json 没命中的 path,逐个调 `readSidecar(filePath)`(内部已经实现"先试 wsd.json → 失败就 withLock(loadFilesOrMigrate) 读 legacy per-file")

**性能**:深度 = 5 + 50 子目录实测从 50 IPC → 1 IPC,2.5-10s → 100-300ms。

**回归**:旧 `.whale/<file>.json` legacy per-file sidecar 在新加 tag 之前 dir 没有 `wsd.json`,Pass 2 仍正确读出。

## 4. IPC 注册教训

`readSidecardsForPathsDetailed` 定义在 `sidecar.ts`,handler **必须** 真正注册——现在在 `src/main/ipc/meta.ts`(`ipcMain.handle('sidecar:readForPathsDetailed', ...)`,由 `src/main/ipc/index.ts` 调用 `registerMetaHandlers()`;出 N12 bug 时注册点还在 `ipc.ts`)。N12 教训:曾因主进程漏注册,深度≥2 时所有 tag 静默丢失。新增 IPC 模块时记得同步两处:`src/main/ipc/index.ts` 里调用它的注册函数,`src/main/ipc.test.ts` 的 `IPC_MODULE_SPECS`(每个用例前清 require 缓存的模块清单)里加上它。

`preload.ts` 暴露的桥名是 `readSidecardsForPathsDetailed`(`cards`,沿用早期 `sidecar.ts` 的拼写混乱,**不纠**:改名要同时动渲染层调用点、preload 与文档)。注意拼写并不统一——主进程函数 `readSidecars` / `readSidecarsDetailed` 是 `cars`,而 `readSidecardsForPaths` / `readSidecardsForPathsDetailed` 是 `cards`。

## 5. 排序行为

`compareEntries(a, b, sort)` 在 `DirectoryContentContextProvider` 内:

- **depth-blind**:不接收 `viewDepth` 参数,深度 > 1 仍按 `a.name.localeCompare(b.name, …)` 比较
- **不存在**"深度 > 1 改 path-based sort"与 `sortByPathHint` i18n 键 —— 该行为目前**未实现**
- size / modified / extension 语义不变

**已知 bug / 缺口**(代码层面):点击 TagCloud / KG 标签 → 切到列表可能要看完整个递归集才能过滤到对应文件,但**当前按 basename 过滤**,同名跨目录会正确命中(走 path-keyed map)。**H.22 根治**:`aggregateRecursiveEntries` 已是 path-keyed。

## 6. 目录 / 文件分离

context 暴露:

- `entries`:深度内**所有可见条目**(文件 + 目录)—— List/Grid/Gallery/Kanban/Calendar/Matrix/Mapique/TagCloud/KnowledgeGraph 用
- `dirs`:仅目录的辅助投影
- FolderViz 直接复用 context 的 `entries`,以 `useMemo` 重建嵌套树;filter 变化不重扫文件系统。

## 7. loading / error / 截断 UI

- 工具栏 Refresh 按钮旁 spinner(loading 状态)
- FileList 容器半透明 Backdrop(loading 期间)
- **FileList 内容区顶部 `<Alert severity="warning">`**([FileList.tsx](../src/renderer/components/FileList.tsx) 第 943 行起):context `recursiveTruncated` 触发,**在 header 之上、各视角 body 之上,对所有视角都显**(unconditional on viewMode——list / grid / gallery / Kanban / Matrix / Gantt / Calendar / Mapique / TagCloud / KG / FolderViz 全覆盖;各视角根组件不需要自带 Alert,因为它在共享的 FileList 容器顶部)。
- Mapique 的 in-flight loading 经 FileList 新增 `loading` prop 透传

## 8. 工具栏 Slider

[src/renderer/components/FileToolbar.tsx](../src/renderer/components/FileToolbar.tsx) 顶部全局深度 Slider:

- 70px (`sx={{ width: 70 }}`),无 marks,`valueLabelDisplay="auto"`,`min=1, max=5, step=1`
- 拖动直接 `dispatch(setViewDepth)` —— **不在 toolbar 做防抖**(200ms 防抖在 Provider 内,见 §2 性能护栏)

各视图自带深度滑块已删除(原 TagCloud / KG / Mapique 各自维护,localStorage 清理见 §10)。

## 9. 空 / 边界

- `currentDirectoryPath === ''`(无 location 选中)提前 return 清空状态,不进 IPC
- 单层空子目录场景下深度 1 ≡ 深度 2 的 `entries` / `tagsByName` / `visible` —— 目前没有专门的等价性测试(本文曾引用的 `viewDepthEquivalence.test.ts` 不存在);深度切换的关键路径由 [DirectoryContentContextProvider.test.tsx](../src/renderer/hooks/DirectoryContentContextProvider.test.tsx) 覆盖(空递归扫描回读根 wsd、递归 sidecar 保留、隐藏后代剪枝、过期结果丢弃)
- 深度 5 的大工程目录(`node_modules`)有 200-500ms 扫描延迟 + 截断 + loading 反馈,可感知但不卡死

## 10. 历史清理

老的 per-view 深度设置已废弃并迁到全局 `viewDepth`。`whale.folderViz.<id>` / `whale.tagCloud.<id>` / `whale.kg.<id>` 里遗留的 `maxDepth` 字段**没有启动清理**:三个视图启动时只读各自其余字段(`vizType` 等),遗留字段留在 localStorage 里无害。`vizType` 在 folderviz 仍保留 per-location localStorage。

## 11. 已知取舍

- **结果缓存** ✅ 已做(2026-07-14,P1-3)—— `listDirectoryRecursive` 的 `DirEntry[]` 现缓存到 `<dir>/.whale/index-recursive/d<depth>.json`([recursive-cache.ts](../src/main/recursive-cache.ts))。**只缓存 scan**(sidecar 读留后续)。失效:读时 `dirPath`+`folderMtime` 双守卫 + 6 个 fs-op 钩子(delete/rename/move/copy/importExternal/mkdir)清祖先。对 renderer 透明(IPC 仍返 `DirEntry[]`)。详见 [docs/15 P1-3](./15-perf-audit.md)。
- 每文件夹深度覆盖(像视角 / 尺寸存 `wsm.json`)—— 不做,真需要再补 per-folder override
- `useRecursiveEntries` hook(老)已删除,4 个原使用方(TagCloud / KG / Mapique / FolderViz)grep 不到 import(R4,2026-07-01)
