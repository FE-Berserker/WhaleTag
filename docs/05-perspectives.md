← 返回 [plan.md](../plan.md)

# 05. 视角系统

> 9 个常规文件视角 + Task 第三档(子视图)、全部受全局 `viewDepth` 控制、单一数据源;位置参与 Windows 文件夹共享时另有位置级的 `workbench` 工作台([docs/22 §6](./22-win-share.md))。
> 数据层详见 [docs/08-data-depth.md](./08-data-depth.md)。

## 1. ViewMode 联合类型

[src/shared/whale-meta.ts](../src/shared/whale-meta.ts) `ViewMode`(TS 联合 11 个字面量,`migrateViewMode` 认其中 10 个,`workbench` 不是常规文件视角):

| literal | 性质 | 组件 | 说明 |
|---|---|---|---|
| `list` | active | [FileList](../src/renderer/components/FileList.tsx) | 虚拟滚动行列表(react-window v2) |
| `grid` | active | FileList + GridCell | 卡片网格 |
| `gallery` | active | GalleryView | 仅图片和视频，等高网格与灯箱，按媒体顺序选择（§5） |
| `task` | active | TaskView | 第三档子视图:Kanban / Matrix / Gantt |
| `calendar` | active | CalendarView | 5 档子视图:month / week / year / agenda / week-timeline(year 另有 tiles / heatmap 两种变体) |
| `mapique` | active | MapiqueView | Leaflet 地图 + 右侧详情托盘 |
| `folderviz` | active | FolderVizView | 4 图:tree / radial / treemap / sunburst(复用 Provider 递归结果,前端重建嵌套树);图表数据、图表选项、工具栏、节点右键菜单与各个 hook 在 [folder-viz/](../src/renderer/components/folder-viz/) 下,`FolderVizView.tsx` 只做数据投影、编排与组装(292 行) |
| `tagcloud` | active | TagCloudView | echarts-wordcloud,字号按文件数 sqrt;字号自适应跟随**当前**图表容器(回调 ref + `ResizeObserver`,加载 / 空态 / matrix 互换时重新挂到新元素),prefs 每次变化只写一次(200ms 防抖),切位置 / 卸载时立即 flush;数据、两套 option、偏好、字号、图片动作、事件、工具栏与右键菜单在 [tag-cloud/](../src/renderer/components/tag-cloud/) 下,`TagCloudView.tsx` 只做编排与组装(270 行) |
| `knowledge-graph` | active | KnowledgeGraphView | ECharts `series-graph` 标签共现网络与手工语义关系视图；共现节点大小表示覆盖条目数、边宽表示共同条目数，语义视图以标签 / 文件 / 文件夹为端点，显示有向 / 对称关系并支持创建、编辑、删除、缺失重连与条目定位。语义探索支持关系 / 端点筛选、1–3 跳邻里、有向或忽略方向的最短路径与步骤、关联条目列表；命名视图保存探索意图，当前显示图可导出 JSON / 2× PNG。保留搜索、详情与显式列表筛选；名称默认全部显示并按节点错开方位，过长的名称悬停或选中后查看，设置里的「精简标签」可只保留重要标签 |
| `workbench` | active(条件) | [ShareBoard](../src/renderer/components/ShareBoard.tsx) | 位置级工作台:位置参与 Windows 文件夹共享时才提供([docs/22 §6](./22-win-share.md)),不是文件视角 |
| `mindmap` | **legacy** | (无对应视图) | 旧 `ViewMode = 'mindmap'` 迁移为 `knowledge-graph` |
| `kanban` / `matrix` | **legacy 字面量** | (无对应视图) | 通过 `migrateViewMode` 映射为 `task` |

**legacy 迁移**(`whale-meta.ts:migrateViewMode`):

- `'mindmap'` → `'knowledge-graph'`
- `'kanban' | 'matrix'` → `'task'`

未识别的字面量走 `undefined`,UI fallback 到全局默认视角(由 `settings.defaultViewMode` 决定)。

每个文件夹的 `viewMode` / `entrySize` 持久化到 `.whale/wsm.json`，切走切回时恢复。目录加载时经 `migrateViewMode` 自动迁移。通过搜索或[智能集合](./04-search-index.md#smart-collections)定位原文件时，[目录状态](../src/renderer/hooks/DirectoryContentContextProvider.tsx)保留列表或网格。若记住的是画廊、任务、图谱等视图，本次定位暂用列表，并保留原设置。显式切换视图或离开当前定位后解除临时显示。

写盘失败时界面上的切换照常生效,只是下次进入回到已保存的值:渲染层记一条日志,并在这次挂载里提示一次「无法保存此文件夹的视图偏好。」(`folderMetaWriteFailed`,拖动缩放连着失败也不重复提示)。**只读的拒绝不算失败**:只读位置、只读共享里主进程按「位置只读」拒绝每次都会发生,不提示也不记日志,视图保持到离开这个文件夹([DirectoryContentContextProvider.tsx](../src/renderer/hooks/DirectoryContentContextProvider.tsx) 的 `reportFolderMetaWriteFailure`,判定在 [errors.ts](../src/renderer/services/errors.ts) 的 `isReadOnlyRefusal`)。

## 2. Task 第三档:三套子视图

`viewMode = 'task'` 时,`TaskView` 内部 ToggleButton 三选一:**Kanban**(默认) / Matrix / Gantt。

**子视图持久化**:`localStorage.whale-task-subview`(非 `.whale/wsm.json`,**全局不 per-folder**)。

### 2a. Kanban

按 workflow 阶段分组,卡片 40×40 缩略图 + 文件名 + tag chips:

- 列头右键:新建文件夹 / 文件(自动打该阶段标签) + 管理阶段(打开 `WorkflowManagerDialog`)
- 卡片右键:`KanbanEntryMenu` 领域菜单(移动阶段 / 优先级 / 期间 / 编辑标签 / 打开 / 删除 / 更多文件操作)
- 多选拖拽:一组选中一起移动到目标阶段(拖拽开始才构造携带所有选中 path 的载荷)
- 列体用 `EntryCardStack` 纵向虚拟化;Matrix 未打标托盘与 Gantt 收件箱用 `EntryCardStrip` 横向虚拟化,只挂载视口附近卡片
- 拖 `period:` chip 到卡片 → 弹 `PeriodTagDialog`
- 无阶段空态（`kanbanNoStages`）在**所有 hooks 之后**渲染，避免删光最后一个 stage 时 hooks 数变化；空态下 `WorkflowManagerDialog` 保持挂载，可就地补回阶段。

### 2b. Matrix

Eisenhower 2×2 四象限 + 底部未分类托盘。托盘常显，空时显示 `matrixUntaggedEmpty`，保留“拖回未标记”的放置目标；托盘与象限一样接受系统文件拖入，`tagToApply: null` 表示不盖章：

- 卡片拖拽到不同象限写互斥 quadrant 智能标签
- 卡片右键:`MatrixEntryMenu`(同 KanbanEntryMenu 三段式,只是 "Move to stage" 那一段的工作流值从 props 传入)

### 2c. Gantt

**技术栈**:**纯 DOM**(无 ECharts,无 dataZoom)。不用 ECharts 的原因:它的自定义系列在 `mouseup` / `mouseout` 时调用 `getDataParams`,子元素没有 data hookup 时 `dataIndex` 为 undefined 会抛错。实现是 `GanttTimeline` 子组件 + `useBarDrag` hook,DOM 节点直接挂载。

主要机制:

- **缩放方式**:**浏览器原生水平滚动**(无 dataZoom 滑块)
- **缩放档位**:工具栏 `Select`(Day / Week / Month),`useGanttZoom` hook,持久化 `whale-task-gantt-zoom` localStorage
- **快捷区间**:工具栏 `ToggleButtonGroup`(`1w / 2w / 1m / 1q`,再次点击已选项清除),[useGanttRange.ts](../src/renderer/components/gantt/useGanttRange.ts);`GanttRangePreset = '1w' | '2w' | '1m' | '1q'`,`ganttRangeToBounds(range, anchorKey=today)` 以锚点日期(默认今天)为中心生成 `[startKey, endKey]`;持久化 `whale-task-gantt-range` localStorage,shape `{ range?: GanttRangePreset }`,清空写 `{}`,非法 localStorage 值有 sanitize 不崩。选中时固定跨度,未选中回退自然任务区间;range(可见跨度)与 zoom(px-per-day)正交
- **拖拽改时间**：整体平移 + 左右边缘 resize（`useBarDrag` hook）。位移以按下时的起始 period 为基准计算，避免周 / 月档位按上次落点累加；右边缘 resize 使用独占边界，不多算一天。
- **键盘导航**:[useGanttKeyboardNavigation.ts](../src/renderer/components/gantt/useGanttKeyboardNavigation.ts) 持有 `focusedPath` + `tabIndexFor` + scroller-level keydown(scroller `tabIndex={-1}` + `outline: none`,集中处理避免 per-bar listener thrash);`↑↓` 切柱(跨 swim lane,环回)/ `← →` 移柱 ±1 天(走 `onCommit` 持久化,同拖拽)/ `Space` 弹 PeriodTagDialog / `T` 跳 today / `Esc` 清 focus。只有 focused bar 可 tab(其余 `tabIndex={-1}`);focus ring = `outline: 2px solid #1976d2; outline-offset: 2px; box-shadow: 0 0 0 4px rgba(25,118,210,0.25)`(a11y 底线,Chrome 默认 1px dotted 在 28px bar 上看不清);Ctrl/Meta/Alt + 任意键 no-op(不抢浏览器快捷键);readOnly 下焦点仍可移动,但 ← → / Space / commit 全跳过。`Shift+←→` 调长度**不做**(双轴反馈与单轴 ±1 天混在同一 hook 会让 state machine 复杂化)
- **泳道分组**:`groupRowsByWorkflow`（[gantt.ts](../src/renderer/domain/gantt.ts)）按 workflow stage 分 lane;每 lane 第一行上方有 18px header(stage 颜色圆点 + `tagDisplayLabel` 本地化名,`gantt-lane-divider-<i>` / `gantt-lane-chip-<i>` testid；每个 lane 都画，含第一个）；无 stage 行落入"未分类" lane(`ganttNoStageLane`);行底色 = stage 色 10% alpha(`#XXXXXX1A`,经 `GanttRow.laneTintColor` prop 只改 `bgcolor`);日期 tick 行 `zIndex: 3` > lane header `zIndex: 2`(否则 header 的 top 定位遮挡日期);整 lane 全被过滤时显示 `gantt-hidden-lane-placeholder`("已隐藏 N 个阶段",`ganttLaneHidden`)。边界:`stages = []` → 全部行落入唯一 "no stage" lane、无分隔线;单 lane → 无分隔线;仅 1 行 → 走 vertical windowing slice
- **筛选器**:工具栏两个多选 `Select`(workflow / quadrant),默认全选(=不过滤);未选中的行 `opacity: 0.3` + `pointer-events: none`(比 `display: none` 保留空间感)。共用 [useGanttTagFilter.ts](../src/renderer/components/gantt/useGanttTagFilter.ts)(generic over `T extends string`,quadrant 侧为 `useGanttTagFilter<string>('quadrant', QUADRANT_VALUES)`,两筛选器独立、交集生效);状态存 localStorage `whale-task-gantt-filter`,shape `{ workflow: string[]; quadrant: string[] }`,per-字段独立:写盘只改被改动的那个字段——`writePrefs` 是整键覆盖,所以 `persistSelection` 先读出同一键下另一字段已有的值合并再写,动 workflow 不会抹掉 quadrant 的持久化。**`passes` 语义**：有已知 tag 的行须该 tag ∈ `selected` 才通过;无相关 tag 的行仅当中性状态(`isSelectionNeutral(selected, knownValues)`:`knownValues` 里每个值都在 `selected` 里)时通过——用户一旦 un-select 任何值,tag-less 行立即隐藏(否则"只看 in-progress"会把没在任何阶段的行也露出来);stale / 已删除的值(`knownValues` 不含)忽略,残留在 `selected` 里的旧值也不参与中性判断(按集合大小比较会把这种残留永远算成「已收窄」:无 tag 行隐藏、Reset 提示常驻)。`seenValuesRef` 区分"新出现的值"(auto-include)与"用户主动 un-select"(保持),避免 `useEffect([knownValues])` 重渲染把 un-selected 塞回。菜单项文本经 `tagDisplayLabel(value, t)` 本地化(直接 `{value}` 会显示 `not-started` 等原始英文 token)。多选含被过滤项时 `hasFilteredSource` prop 传入 menu,所有写动作(Move to stage / Set priority / Set period / Clear period / Delete / Edit tags)统一 `writesDisabled = readOnly || hasFilteredSource`,**Open 与 More actions 保持可用**;多选 toggle 用 `setAll` 一次写(避免逐值触发 localStorage 写入)。所有 scheduled 行都被过滤时,toolbar 下方显示橙色 Alert `ganttFilteredEmpty` + "Reset" 按钮(`gantt-filtered-empty`)
- **PNG 导出**:工具栏 save / save-as / copy-to-clipboard 三按钮,复用 [useImageExport](../src/renderer/hooks/useImageExport.ts) + `modern-screenshot`(Calendar / TagCloud / KG 同款;`dynamic import('modern-screenshot')` 只在点击导出时加载,与 test bundle 解耦):capture → base64 PNG → `ipcApi.writeBinaryFile`(save / save-as,经 `saveImageDialog`)/ `navigator.clipboard.write`(copy),捕获目标 = inner chart-content Box(`gantt-chart-content`,scroller 内 `<Box ref={exportRef}>`),不抓 scroller 本身(避免把 scrollbar 烤进图)。copy 走 `navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])`,失败回退 `writeText(data:image/png;base64,...)`,Snackbar 区分 `ganttExportCopied` / `ganttExportCopiedAsBase64`;保存失败 tooltip 切 `ganttExportFail`;空 Gantt(`scheduled.length === 0`)不渲染 chart-content → capture 返回 null → `useImageExport` 抛已本地化的 `imageExportCaptureFailed` → Gantt 仍统一显示 `ganttExportFail`
- **视觉状态**:`GanttBar` 根据 `periodStatus(period, todayKey)`(renderer/domain/gantt.ts)分 `overdue | inProgress | normal`;`overdue`(`endKey < today`)柱加红色描边 `outline: 2px solid #ef4444; outlineOffset: 1px`(用 `outline` 不用 `border`,不撑开内容盒、避免 drag 数学依赖的 `width` 被吃掉);`inProgress`(`startKey ≤ today ≤ endKey`)柱左侧加绿色 `PlayArrowIcon` 角标(14×14,`pointer-events: none`)+ `ganttInProgress` tooltip；today 竖线单独绘制
- **空态引导**:无 scheduled 且 Triage 非空时,空态文案显示 `ganttNoTasksHint`(“把 Triage 卡片拖到时间轴任意一天开始排期”);时间轴为空而 Triage 有卡片时,Triage 托盘有至多 3 秒的呼吸描边(`@keyframes whale-gantt-breath` 1.2s × 3 次),**每次应用运行只提示一次**——标志位 `sessionStorage['whale-gantt-triage-hint-shown']`,在应用内切换视角不会重置,重启才会;排期一旦不再为空、或托盘被清空,描边立即停止,不会把剩下的次数播完([useGanttTriage.ts](../src/renderer/components/gantt/useGanttTriage.ts) 的 `useTriageBreathingHint`)
- **柱颜色**：固定 fallback 蓝 `#3b82f6`，不读取 tag；`colorFor: (entry: DirEntry) => string` 签名保留，但不使用 entry。这样柱色不受标签顺序影响，也不会与 workflow lane 底色重复；overdue / inProgress 状态由描边和角标表达。
- **数据源** = period 标签(`YYYYMMDD-YYYYMMDD`),**不发明新元数据**
- **Triage drop** = `onRemoveEntryDateTags(entries)`(一次批量清 period;host 内部走**一次** `saveMany`,legacy host 才回退逐条 `onRemoveEntryDateTag`)
- **底部 Triage** 沿用 Matrix `UntaggedTray` 模式并常显；空时显示 `ganttTriageEmpty`，保留“拖回取消排期”的放置目标。
- **模块划分**([docs/19 P3-28](./19-code-audit.md)):[GanttView.tsx](../src/renderer/components/GanttView.tsx)(334 行)只做派生数据与组装;时间轴本体 [gantt/GanttTimeline.tsx](../src/renderer/components/gantt/GanttTimeline.tsx),工具栏与「所有行都被过滤」提示 [gantt/GanttToolbar.tsx](../src/renderer/components/gantt/GanttToolbar.tsx),底部托盘 [gantt/GanttTriage.tsx](../src/renderer/components/gantt/GanttTriage.tsx);状态与动作在 `gantt/` 的 hook 里——缩放档位 / 快捷区间 / 可见跨度 / Today 滚动 [useGanttScale.ts](../src/renderer/components/gantt/useGanttScale.ts),两个筛选维度与行判定 [useGanttRowFilter.ts](../src/renderer/components/gantt/useGanttRowFilter.ts),PNG 导出与提示 [useGanttExport.ts](../src/renderer/components/gantt/useGanttExport.ts),右键菜单状态 [useGanttEntryMenu.ts](../src/renderer/components/gantt/useGanttEntryMenu.ts),落到某天 / 拖拽提交 / 单击改期 [useGanttTimelineActions.ts](../src/renderer/components/gantt/useGanttTimelineActions.ts),Triage 放置目标与呼吸提示 [useGanttTriage.ts](../src/renderer/components/gantt/useGanttTriage.ts)
- **时间轴本体的内部划分**([docs/19 P3-36](./19-code-audit.md)):[gantt/GanttTimeline.tsx](../src/renderer/components/gantt/GanttTimeline.tsx)(373 行)只做组装(滚轮转横向滚动、刻度与今天线的位置、四个 hook 的接线、空态分支、滚动容器与窗口内的行);刻度行与今天线 [GanttTimelineTicks.tsx](../src/renderer/components/gantt/GanttTimelineTicks.tsx),每条泳道顶部的标签条 [GanttTimelineLaneHeaders.tsx](../src/renderer/components/gantt/GanttTimelineLaneHeaders.tsx),被过滤泳道的占位行 [GanttTimelineHiddenLanePlaceholder.tsx](../src/renderer/components/gantt/GanttTimelineHiddenLanePlaceholder.tsx),空态 [GanttTimelineEmptyState.tsx](../src/renderer/components/gantt/GanttTimelineEmptyState.tsx);泳道分组与压平后的行列表 [useTimelineLanes.ts](../src/renderer/components/gantt/useTimelineLanes.ts),渲染窗口 [useTimelineWindow.ts](../src/renderer/components/gantt/useTimelineWindow.ts),键盘操作 [useTimelineKeyboard.ts](../src/renderer/components/gantt/useTimelineKeyboard.ts),放置目标 [useTimelineDropTarget.ts](../src/renderer/components/gantt/useTimelineDropTarget.ts);纯函数 [timelineTicks.ts](../src/renderer/components/gantt/timelineTicks.ts) / [timelineLayout.ts](../src/renderer/components/gantt/timelineLayout.ts)

## 3. 共享渲染三件套

[src/renderer/components/perspective/](../src/renderer/components/perspective/):

- `LoadingOverlay` —— 加载中半透明遮罩
- `EmptyHint` —— 空态提示
- `ErrorBanner` —— 错误展示

**实际只在 3 个视角**用:`KnowledgeGraphView` / `MapiqueView` / `TagCloudView`。

其他视角各自实现 loading/empty 状态(Gallery / Kanban / Matrix / Gantt / Calendar / Task / FolderViz)。

### 3a. MapiqueView 模块

Mapique 的数据、marker、工具条与详情模块位于 [src/renderer/components/mapique/](../src/renderer/components/mapique/)：

| 文件 | 职责 |
|---|---|
| `useMapiqueData.ts` | 数据层 hook：sidecar / geo 候选 / 已定位集合 / marker 颜色 / tray 排序与筛选，并导出 `visibleTrayEntriesRef` / `allTrayEntriesRef` / `trayIndexByPathRef` 保持引用稳定 |
| `tray-data.ts` | 纯函数:`haversineKm` / `buildSidecars` / `sortTrayEntries` / `filterTrayEntries`(node:test 单测,不依赖 React) |
| `constants.ts` | 瓦片 URL / attribution、`PANEL_WIDTH` / `PREVIEW_HEIGHT`、空 `tagColors` / `groups`、`TrayFilter` / `TraySort` / `MapiquePrefs` |
| `GeoMarker.tsx` | 唯一 `React.memo` 边界（Leaflet marker），避免无关更新重渲染 marker |
| `MapPopup.tsx` / `pin-icon.ts` | marker 弹窗与 pin DOM 图标(含 `escapeAttr` / `cssAttrValue`) |
| `MapInterop.tsx` | 命令式 Leaflet 互操作组件:`MapContextMenuHandler` / `MapMoveTracker` / `MapClickHandler` / `AutoResize` / `InvalidateOnChange` / `FitBounds` |
| `BatchPanel.tsx` | 多选时的批量打标面板 |
| `MapiqueToolbar.tsx` / `MapiqueFilterBar.tsx` / `MapiqueDetailPanel.tsx` | 顶部工具条 / 侧栏筛选条 / 详情内容(空态、批量、单条预览 + 坐标 + inline tags) |
| `MapiqueMap.tsx` / `MapiqueSidePanel.tsx` | 地图那一半（Leaflet 容器、聚合 marker、进度角标、重新展开侧栏的按钮、空态提示）/ 右侧面板（筛选条、托盘、详情）；JSX 原样自 `MapiqueView.tsx` 搬出（[docs/19 P3-30](./19-code-audit.md)） |
| `useMapDatum.ts` | 当前 `mapProvider` 的瓦片 URL / 子域 / attribution，以及 `toDisplay` / `fromDisplay` 坐标换算（只有高德做 WGS-84 ↔ GCJ-02 偏移） |
| `useMapiquePrefs.ts` | 按位置读取侧栏开关 / 托盘筛选 / 排序偏好，变化后 200 ms 防抖写回 localStorage |
| `useTraySelection.ts` | 托盘与 marker 共用的选区：shift 区间 / ctrl 切换、三态全选；筛选、搜索或目录列表变化后清掉已看不见的选中项 |
| `useMarkerHandlers.ts` | 地图平面交互：空白点击给选中项（或当前条目）落点、marker 点击选中、marker 拖拽结束写入新坐标 |
| `useGeoUndo.ts` | 每次坐标修改前把旧坐标压入撤销栈；撤销、给选区批量设置 / 清除位置 |
| `useLazyExif.ts` | 当前目录照片的 EXIF 懒提取（每批 8 张）与按位置的「已探测」缓存；提取等缓存读回再开始（[docs/19 P2-5](./19-code-audit.md)） |
| `useMapExport.ts` | 地图保存 / 另存 / 复制到剪贴板、复制当前坐标，以及对应的提示 |
| `useMapiqueContextMenu.ts` | 右键菜单的单一状态与四个入口（地图空白处、托盘行、marker、视角根节点） |
| `useHoveredPinBounce.ts` | 托盘行悬停时让对应 marker 弹跳 |

`MapiqueView.tsx`（457 行，[docs/19 P3-30](./19-code-audit.md)）只做 hook 编排与组装：按固定顺序调用上表的 hook，把结果拼成 `MapiqueMap` 与 `MapiqueSidePanel` 的 props，并挂 Snackbar。相关测试：`mapique/` 下 11 个（`tray-data`、`MapiqueToolbar` 与九个 hook 的共置测试）和 `MapiqueView.test.tsx`。

### 3a1. KnowledgeGraph 共现网络

- **图数据**：稀疏共现计数、邻接查询与按标签 / 边查条目在 [knowledge-network.ts](../src/renderer/domain/knowledge-network.ts)，不再为图视图分配完整 T×T 矩阵。同一文件重复出现的标签先去重；无向边规范化为一次，零权边与自环不进入图。默认排除 category 标签，类别开关、最小共同条目数和节点上限只改变图投影，不改元数据。
- **默认关系**：默认只画标签共现，不再把每个文件 / 文件夹都塞进主图。选择标签后可显式展开带该标签的条目，最多展开 200 个并显示剩余数量；展开边是虚线 assignment 关系，不与实线共现边混淆。
- **显示投影**：`projectKnowledgeNetwork` 与原始图数据分离。「完整网络 / 一阶邻里」可切换；点选或搜索标签设置焦点，选择与焦点相连的边不会丢失邻里上下文。「隐藏孤立标签」只移除当前投影中无可见关系的标签，选中 / 展开节点保留；这个开关只在共现模式出现，按位置保存的值也不作用于语义模式（那里没有开关，不能让用户无从撤销）。无标签、类别全排除、孤立节点全隐藏分别显示对应空态；因孤立节点被隐藏而空的画布，空态直接给「显示孤立标签」按钮。节点和边详情都基于当前显示网络，只有「应用到列表」按钮才调用外部 `activeTag` 过滤；搜索选择、图内点击和返回列表本身不改文件筛选。
- **大图收敛**：超过 120 个标签且孤立标签占多数时，默认自动隐藏孤立标签并显示数量，避免把大量无关节点画成无意义圆环；共现与语义模式都在该提示旁提供「显示孤立标签」按钮（切换模式会重置这一临时选择），点击开关可显式展开。大图内选择节点或关系会自动聚焦有效的一阶邻里，工具栏同时提供「仍显示完整网络」入口；这些临时展开 / 完整网络选择不改写按位置保存的用户偏好。
- **视觉与交互**：[chartOptions.ts](../src/renderer/components/knowledge-graph/chartOptions.ts) 把节点覆盖数映射为 sqrt 大小、把共同条目数映射为边宽；小图中选择只强调邻接，不删除节点，大图则使用上述局部聚焦。展开的文档使用带折角与文字线条的文档轮廓、浅色填充和描边，文件名统一位于图标下方；所有名称带纸色文字光晕，避免穿过连线时难以辨认。名称默认尽量全显示：不超过 120 个标签时每个节点都显示名称，标签与文件夹名称按节点顺序轮流放在下 / 上 / 右 / 左四个方位，避免相邻节点的文字叠在一起；过长的名称（宽 / 中 / 窄画布分别以 12 / 10 / 8 em 为上限，汉字等全宽字符计 1、其余计 0.55）不直接绘制，悬停或选中节点后查看，画布左下角的提示给出未显示的数量。打开「精简标签」后，36–120 个标签的图只按覆盖度保留最多 12 个重要标签；超过 120 个标签的大图默认沿用这条规则且只给有连线的核心标签命名，并在画布左下角提供「显示全部名称」，选中节点 / 选中边端点的名称始终显示。画布支持缩放、平移和按当前显示节点自动适配；「重新布局」重建布局，「适应视图」只调整视口。标记尺寸随画布面积缩放（以 700×700 为基准，下限 0.6 倍；标签 13.5–28px、文件 14–17px、文件夹 12px），未选中的节点不绘制阴影，悬停与平移重绘不再为每个节点付出阴影代价。力导向图安静下来后（`finished` 事件）不再只是缩放视口，而是在画布像素里做一次纯函数的防重叠松弛（[graphRelax.ts](../src/renderer/components/knowledge-graph/graphRelax.ts)）：把当前像素按单一比例等比放大 / 缩小到画布减去四周 120px 的区域（放大不超过缩放上限 3 倍），每个节点的标记半径加名称占位作为占地，重叠的互相推开、每个节点被拉回力导向给它的位置以保留簇与离群点的形状，最后几轮不带回拉把残余重叠清掉；名称放不下的先缩小名称占位再挤标记。松弛结果直接作为数据坐标写回：视口设在布局框中心、缩放 1，此时坐标就是像素，所以不管力导向自己把节点甩出了多远，适配都不会在松弛背后再逐轴拉伸一次。图表安静前若已缩放 / 平移，钉住时每个节点保持屏幕上的位置（视口同样归一到缩放 1，画面不变）；但有节点因此落在布局框外时坐标不再一一对应像素，改用适配。钉住后力导向结束（`layout: none`），此后的缩放、已存视图与定位只改视口，力导向不会再次漂移，拖动也只移动被拖的节点（[graphRuntime.ts](../src/renderer/components/knowledge-graph/graphRuntime.ts) 以回写带 `fixed` 的原数据项实现，不改写选项里的 x/y——ECharts 用它们确定坐标系包围盒）。固定坐标以 `layout: none` 渲染时，[graphViewBox.ts](../src/renderer/components/knowledge-graph/graphViewBox.ts) 在布局框对角放两个不可见的锚点项，把 ECharts `view` 坐标系的包围盒钉在布局框上，数据坐标因此等于缩放 1 时的画布像素，钉住前后看到的位置与保存的视口一致。「重新布局」或数据变化会清除钉住；容器尺寸变化会重建图表并重新适配 / 钉住。固定坐标的图（Worker 返回、已钉住）没有动画，`finished` 在它自己的首次渲染内就发出，来不及绑定事件，按坐标适配改由 `onChartReady` 触发。
- **独立数据**：`FileCellData.knowledgeGraph.entries` 是不受 `activeTag` 影响的 Provider 原始 entries，见 [docs/08 §1](./08-data-depth.md)。因此用户在标签库点选 x 后，图仍包含 x / y / z 及其关系；普通列表与图内显式筛选仍按原行为收窄。
- **性能与布局**：默认最多 80 个标签，可选 20 / 50 / 80 / 150 / 全部（安全上限 1000）；最小共同条目数可选 1 / 2 / 3 / 5。超限与裁掉的节点 / 边数显示在工具栏。稠密输入的共现对扫描上限为 50000，达到上限会显示明确警告。扫描按条目路径顺序进行，截断点与目录列表到达的顺序无关（刷新不会改变截断后的图）；截断后每条共现边的权重只是真实共同条目数的下界，警告文案会说明这一点。不超过 120 个标签由 ECharts force 布局；更大的图按需启动 AntV ForceAtlas2 Worker，计算期间卸载图并禁用缩放、适配和导出。Worker 对不超过 250 个节点开启防重叠；更大的图先用 Barnes–Hut 计算完整图，再对最多 60 个有边核心节点做小范围防重叠布局，避免对所有孤立节点执行二次复杂度碰撞。返回坐标以 `layout: none` 渲染（图表在容器量出尺寸后才挂载，并带上 graphViewBox.ts 的锚点；Worker 坐标按单一比例等比放进布局框，不再被包围盒逐轴拉伸），孤立节点使用屏幕尺寸小点，选中或搜索时自动切回局部 force 图。坐标到达后由 `onChartReady` 触发一次按坐标自动适配；容器尺寸变化会重建图表并重新适配。
- **工具栏与设置面板**：工具栏固定一行（标签搜索、图谱数据、管理关系、已存视图、重新布局、清除聚焦、缩小 / 放大、适应视图、更多、设置齿轮），控件不再换行挤占画布；复制图片、保存图片、另存为、导出图谱 JSON 收在「更多」菜单。最小共同条目数、标签上限、类别 / 视图范围、隐藏孤立标签、精简标签（两种图谱模式都可用，按位置保存）与语义探索（关系 / 端点筛选、邻里深度、查找路径、重置探索）集中在齿轮控制的「图谱设置」面板（[KnowledgeGraphSidePanel.tsx](../src/renderer/components/knowledge-graph/KnowledgeGraphSidePanel.tsx)）。宽度 ≥ 1200px 时它是画布右侧 300px 的常驻栏，默认打开；没有选中任何节点 / 边时右栏始终显示图谱设置，不再挂一个空白的详情占位；选中节点 / 边或得到路径结果后右栏改显示详情或路径面板，并提供「图谱设置 / 详情」页签，齿轮一次点击即可回到设置，设置已在显示时再点才收起（状态机在 [networkViewState.ts](../src/renderer/components/knowledge-graph/networkViewState.ts)）。被筛掉的节点 / 关系数、自动隐藏孤立标签、大图只显示核心标签、邻里状态、扫描截断与 AntV 布局等提示不进设置面板：窄窗口放在工具栏下的提示行，宽屏作为画布左下角的叠层，右栏切到详情或路径面板时提示和其中的动作（如「仍显示完整网络」）仍然可见。窄窗口不显示右栏，齿轮改为弹出面板，选中后的详情覆盖在画布右上角。每个位置的开关、阈值、邻里、孤立节点与精简标签偏好保存到 `whale.kg.network.<locationId>`。
- **可访问性**：Canvas 之外的标签搜索、关系列表、条目列表和全部动作都是可聚焦 DOM 控件，图标按钮有可访问名称，ECharts aria 与标签防重叠模块已注册。文件列表空白区的焦点转移不会抢输入框、按钮、组合框选项或列表框焦点。
- **导出**：导出为带当前缩放、平移和主题背景的 ECharts 2× PNG，支持保存与复制；JSON 契约见 §3a4。失败 Snackbar 可关闭。
- **巡检**：[knowledge-graph-gui-check.cjs](../scripts/knowledge-graph-gui-check.cjs) 在隔离 userData 与临时位置启动真实 Electron:默认跑完整交互(1440×900 / 1024×640 / 720×480、明暗主题、搜索 / 展开 / 边查询 / 显式筛选 / 导出、精简标签开关的持久化、压力图;`--baseline` 只跑视觉基线,`--stress` 跑自动收敛压力图,`--stress-full-1000` 跑完整 1000 节点的孤立点展开 / 核心布局 / Worker 加载态,`--stress-matrix` 在同一 1000 标签夹具上依次按 80 / 150 / 全部三档标签上限检查自动隐藏孤立点、展开与适配),并支持两组针对本地 `Test/` 目录的模式:`--depth-real`(只读,深度 1–5 与窗口缩放)与 `--viewport-real`(深度 3 的选中、缩放按钮与适配,会改写该目录的图谱偏好)。另有六组验收 flag:`--semantic-acceptance`(真实 Test 只读空态、关系 CRUD / 刷新持久化 / 删除确认 / 损坏重试、超限语义文档)、`--mixed-acceptance`(混合端点与缺失重连)、`--explore-acceptance`(关系 / 端点筛选、0–3 跳邻里、路径、关联条目、偏好持久化、压力查询)、`--saved-views-acceptance`(命名视图 CRUD / Apply / 导入导出 / 20 项上限 / JSON 与 2× PNG 落盘及共现回归)、`--p1-acceptance`(真实 Test 的深度 1–5 基线、根节点一跳 / 4star 与边聚焦、隐藏孤立点、刷新后偏好,再加隔离位置与窄窗设置;`--p1-synthetic-only` 跳过真实目录只跑后一部分)与 `--relations-bulk-acceptance`(240 条关系的隔离夹具:管理面板 50 / 100 / 200 分页与排序、跨页选择后一次原子批量过滤、图谱联动与刷新持久化、批量之后单条增改删);`--semantic-stress-only` / `--mixed-stress-only` 只跑对应模式的 1200 端点 / 3600 关系压力步。涉及 `Test/` 的模式里只有 `--p1-acceptance` 与 `--viewport-real` 会临时写入图谱 / 列表视角(跑完清理,标签与文件不动),其余全部只读。`--baseline` 对应 `npm run test:gui:kg`。

### 3a2. KnowledgeGraph 手工语义关系

- **独立语义层**：工具栏「图谱数据」在「标签共现 / 语义关系」之间切换，按位置保存模式。语义层只展示用户明确创建的陈述，不从共现自动推断关系；共现算法、类别 / 权重 / 标签上限均不改变。
- **关系类型**：`related` 是无方向的对称关系；`broader`、`part-of`、`depends-on`、`references` 按 source → target 绘制箭头。类型分别使用稳定颜色，依赖为虚线、引用为点线；同端点的反向或平行陈述使用不同曲率，详情与悬停显示完整谓词。标签使用圆形、文件使用圆角矩形、文件夹使用菱形；不超过 35 个路径端点的混合图默认显示全部端点名称，更大的路径集合只保留选中 / 关联标签并依靠悬停查看，避免文字遮蔽拓扑。
- **管理闭环**：空态、工具栏和图谱设置面板均可打开关系管理器。源 / 目标可分别选择标签、文件或文件夹；标签支持已有建议与新名称——建议列表是当前位置条目上的**全部**标签加已有关系的标签端点（不受共现图的标签上限与类别筛选影响），按条目与关系变化 memo，不随每次渲染重建；路径支持原生选择器和位置相对路径输入。创建、编辑、删除都经主进程确认后更新图；删除有二次确认，只删除关系，不改标签或文件。关系列表对**全部筛选结果**排序并按 50 / 100 / 200 条分页，可选择当前页或全部筛选结果；改变筛选文本回到第一页，批量选择遵循"所选即所见"——被筛选隐藏或已不存在的关系自动从选择里剔除，其余保持选中（「清空选择」仍由用户显式触发），所以批量删除永远不会作用于列表里看不见的关系；最多 5000 条所选关系经一次主进程锁定、read/merge/write 原子删除，取消确认不会写盘，已不存在的 id 会明确报告，不会自动清理端点缺失的关系。只读位置可查看但不能管理；加载损坏或失败会显示错误与重试，共现视图仍可使用。
- **版本化存储**：关系属于整个 location，保存在位置根 `.whale/wrel.json`。v1 的 `sourceTag / targetTag` 文档读取时只在内存升级为 v2 的 `source / target` 端点，不为只读操作写盘；下一次成功变更再以 v2 原子合并写回并保留关系 id / 时间戳。即使当前目录没有对应标签文件也保留标签端点（计数为 0）。读取前先 fail-closed 检查 `.whale` 与 `wrel.json` 路径不是符号链接 / junction；重定向或检查失败只显示可重试错误，不读取或返回外部内容。损坏文档上的保存直接失败并保留原文件，不把自动隔离当作普通保存流程。
- **路径与生命周期**：文件 / 文件夹端点保存为相对位置根的 `/` 分隔路径；写入时进行词法、realpath、类型与 allowed-root 校验，位置根、`.whale` 和跨位置路径不能成为端点。rename / move / delete 不会级联删除或猜测重写关系，后续检查把缺失、越界或类型变化节点显示为虚线缺失态；用户在编辑器中显式选择新目标完成重连。检查随关系、图条目刷新或「重新布局」更新，不承诺任意目录的实时 watch。
- **关系驱动探索**：文件 / 文件夹节点详情显示相对路径和语义邻接；Reveal 对文件先读取父目录再经现有打开流程定位，对文件夹直接导航。语义边不表示共同文件，也不自动过滤文件列表。跨位置关系、自动本体 / inverse 推理和任意语义查询语言不在当前范围。
- **规模保护**：最多将 1000 个端点、3000 条语义边送入布局，超出的节点 / 关系在工具栏显示数量；路径检查由渲染层按每批最多 2000 个唯一相对路径顺序发送，主进程再以 32 个一批执行；超过 2000 不会静默漏检，失败显示可重试警告，未确认状态的节点不能 Reveal。存储本身最多 10000 条且不超过 16 MiB。关系管理器先筛选完整文档再排序 / 分页，只渲染当前页（每页最多 200 条），避免大文档生成无界 DOM；批量删除最多选择 5000 条。

### 3a3. KnowledgeGraph 语义探索

- **本地查询流水线**：完整 wrel 先经现有上限与路径检查构成网络，再在 renderer 内按「关系 / 端点筛选 → 邻里或最短路径 → display projection」计算；这些查询不改 IPC、Redux、wrel 或全局 `activeTag`，也不因筛选重跑路径检查。关系类型取并集，端点筛选只保留两端类型都入选的边，孤立端点仍保留；空态按原因给动作：没有任何关系 → 创建关系，筛选后为空 → Reset，剩下的都是被自动隐藏的孤立标签 → 显示孤立标签。
- **多跳邻里**：选中任意标签 / 文件 / 文件夹后可选择 1、2、3 跳；邻里遍历忽略箭头，按已加载且通过筛选的语义边扩展。最外层节点之间的横边不加入，避免深度增加时边数突然膨胀。关系 / 端点类型和邻里深度按位置保存；普通路径查询只是会话状态，只有显式保存命名视图时才持久化其查询意图（§3a4）。
- **最短路径**：显式选择起点和终点后按跳数执行确定性 BFS。默认遵循有向边方向，`related` 可双向；「忽略方向」允许反向通过有向边，并在步骤中显示反向箭头，但不改写原关系。找到路径时只投影路径节点与边，步骤面板支持节点详情与长路径分段展开；无路径保留筛选后的图，并在原始网络触及加载上限时明确提示结果可能不完整。
- **关联条目**：节点详情可显式展开关联条目：标签对应带该标签的已加载条目，文件对应自身，文件夹对应当前已加载的自身及后代条目，不进行新的递归磁盘扫描；最多显示前 200 条并报告总数。打开条目沿用现有导航，图内查询与选择始终不会隐式改变文件列表筛选。

### 3a4. KnowledgeGraph 命名视图与结构化导出

- **命名视图**：每个位置最多保存 20 个视图到 `whale.kg.network.views.<locationId>` 的 version 1 localStorage envelope，总序列化上限 256 KiB；名称按 NFKC 与大小写折叠去重，最长 80 字符。视图包含完整 `NetworkPrefs`、展开标签、邻里焦点和路径查询意图，不包含 AntV 坐标、ECharts 视口或 BFS 结果。保存、重命名、删除只有本地存储成功后才更新 UI；它们是界面偏好，不写入 `.whale`，也不会随目录搬迁。
- **可移植恢复**：焦点与路径端点保存为标签或位置相对的 file / directory endpoint，不保存含绝对根的 runtime node id。应用时等待语义关系加载完成，在当前关系和筛选结果上重新解析端点并重跑查询；缺失焦点 / 端点只清 session 查询并明确警告，不删除或改写已保存视图。普通会话修改不会反向更新命名视图，关系 CRUD 与命名视图 CRUD 完全独立。
- **更新与便携迁移**：「更新」用当前探索快照替换某个视图，保留名称、id 和创建时间，只有显式点击才覆盖该偏好快照。「导出视图」把当前位置全部命名视图写为同一 version 1 portable JSON；「导入视图」通过用户选择的 `File.text()` 读取，不新增任意文件读取 IPC。导入始终 merge-over-wipe：新 id、按 NFKC 冲突生成唯一名称、共享 20 项 / 256 KiB 上限，无效和溢出项计入明确提示；原视图与 wrel 均不被覆盖。相对端点可在另一位置重新解析，不存在的焦点 / 路径仍按上述规则警告。
- **JSON 导出**：只导出最终 `displayNetwork` 与当前路径步骤，格式为 `whale-knowledge-graph-view` version 1，UTF-8 上限 16 MiB。内部节点 / 边 / 路径 id 全部映射为文档局部 `n0001` / `e0001` 形式，文件路径统一为位置相对 `/` 分隔形式；不导出 location root、绝对 node path 或 picked destination。原生 `dialog:saveText` 只接受 `.json`，`fs:writeTextFile` 在 allowed-root / `text-export` picked 一次性授权、只读、`.whale` 与应用数据目录守卫后原子覆盖写；导出父目录 realpath 及 rename 前复检阻止 junction 重定向进元数据目录或数据目录，指向数据目录的 `defaultPath` 在弹窗前即被拒绝。JSON 与命名视图两种导出都在写盘成功的那一刻提示导出成功，随后的目录刷新只是为了显示新文件：刷新失败由文件列表自己的错误提示报告，不会被写成"导出失败"。
- **PNG 边界**：现有 ECharts `getDataURL({ pixelRatio: 2 })` 只捕获当前 Canvas 的图与路径高亮，不包含工具栏或路径步骤 DOM；有序步骤由 JSON 提供。计算 ForceAtlas2 布局或空图时禁用导出。

### 3b. CalendarView 模块

Calendar 的共享类型、工具条与五档周期视图位于 [src/renderer/components/calendar/](../src/renderer/components/calendar/)：

| 文件 | 职责 |
|---|---|
| `types.ts` | `CalendarViewMode` / `GroupingSource` / `SubViewProps`(周期子视图共享 props) |
| `constants.ts` | `CELL_MIN_HEIGHT` / `ENTRY_THUMB` / 共享 `EMPTY_ENTRIES` / `HOURS`(memo 稳定性依赖模块级恒等) |
| `prefs.ts` | `PREFS_KEY_PREFIX` / `CalendarPrefs` / `loadCalendarPrefs`(localStorage,per-location) |
| `CalendarToolbar.tsx` | 顶部工具条三段(日期导航 / grouping + range 筛选 / 视图模式 + year 变体 + PNG 导出),range 变化经 `onRangeChange` 交给宿主做 cursor 跳转 |
| `MonthView.tsx` / `WeekView.tsx` / `TimelineView.tsx` / `AgendaView.tsx` / `YearView.tsx` | 五档周期视图;`YearView` 内含 `YearMonthTile` |
| `YearCharts.tsx` | 切到年视图的热力图时才加载 `YearHeatmap` 与 `YearTrendChart`。月历、周历和年历平铺都无需为此加载 ECharts。 |
| `LunarLabel.tsx` | 仅在中文界面开启农历的月历与周历中加载 `lunar-typescript`。同一日历的日期格共用一个懒加载组件，每格按日期缓存结果。 |
| `DayCell.tsx` | 日格：drop 目标（内部拖拽走批量日期回调）、左键空区新建、右键新建菜单；`CalendarEntryItem.tsx` 为格内条目行 |
| `DatePickerPopover.tsx` | 跳转日期弹层 |

`CalendarView.tsx` 仍持有状态与派生数据（`bucketsAll` / range 过滤 `buckets` / `hourBuckets` / `entryTimeLabel`）、prefs hydrate/persist、`shouldJumpCursor`（命名导出，测试依赖）、工具栏接线、视图切换、`CalendarEntryMenu` 与 Snackbar。相关测试：`calendar/DayCell.test.tsx`、`CalendarView.test.tsx`。

年热力图为 53 列;闰年 1 月 1 日落在周尾时是 **54** 列(`yearHeatmapGrid` 用 `Math.ceil((offset + 当年天数) / 7)` 算列数,否则 12 月 31 日会被丢掉),`YearCharts` 里所有网格都从 `grid.length / 7` 推出列数,不写死 53。

## 4. 全局递归深度 `viewDepth`

9 个常规文件视角共用 `viewDepth ∈ [1, 5]`，默认 1；设置全局持久化，不按位置或文件夹覆盖。深度 1 只读当前目录，深度大于 1 走递归扫描，最多 10000 条。单一数据源、path-keyed 投影、200ms 防抖与工具栏 Slider 的实现见 [docs/08 §1–4](./08-data-depth.md)。

**FolderViz 数据复用**：从 Provider 读取 `entries` / `loading` / `error` / `refresh`，用 `useMemo` 重建嵌套树；`filterMode` 切换只是前端投影，不再次扫描。隐藏文件遵循 Provider 规则。`whale.folderViz.<id>` localStorage 只使用 `vizType`，`hiddenFilesInFolders` / `filterMode` 仍是视图局部状态。

## 5. 拖拽打标一致性

### 画廊选区与操作范围

[useVisibleEntries](../src/renderer/components/file-list/useVisibleEntries.ts) 在排序和标签筛选后生成媒体序列。[画廊](../src/renderer/components/GalleryView.tsx)、灯箱、路径查找和区间选择共用这份顺序。滚动到屏幕外的媒体仍在范围内，文档和文件夹不在范围内。

- 单击选中一项。复选框或 Ctrl/Cmd 单击切换单项，Shift 按当前顺序双向扩选。锚点随路径移动，被筛掉后 Shift 单击退化为单选。Ctrl/Cmd+A 选中当前画廊全部媒体，重复按不会清空。
- 从列表带入的已选文档单独计为隐藏项。属性栏、批量打标、复制、移动、删除、打包和反选以当前视图为限。拖标签到已选瓦片时只作用于选中的媒体。返回列表后，仍在选区内的文档重新显示。
- 焦点按路径跟随排序与切换视图。方向键移动焦点，空格切换选择，F2 通过对话框重命名聚焦的媒体。图谱仍探索全局标签筛选前的目录数据。

### 各视角拖放

9 个常规文件视角的拖拽打标行为统一如下。

- 从标签库 chip 拖到 entry(行 / 卡片 / tile / node / marker)→ 调 `onDropTag`
- 单文件 / 多选 / 文件夹三种落点都支持
- 多文件落到**日期维度**（Calendar 日格 `onSetEntryDateTags`、Gantt Triage `onRemoveEntryDateTags`）时走一次批量回调，host 内部只发一次 `saveMany`；逐条 `onSetEntryDateTag` / `onRemoveEntryDateTag` 仅作兼容兜底。
- `period:` chip 落 → 弹 `PeriodTagDialog`（详见 [docs/03-tagging.md §7](./03-tagging.md)）
- 只读位置：`canDrop: false` + 工具条 disabled。

## 6. 排序行为

工具栏 Sort 控件在 List / Grid / Gallery / Kanban / Matrix / Calendar / Mapique 有效；TagCloud / KnowledgeGraph 不显示 Sort 控件，避免无效入口。排序的 depth-blind 语义与 `compareEntries` 实现见 [docs/08 §5](./08-data-depth.md)。

<a id="list-columns"></a>

### 6a. 列表列头（`file-list-header/RowColumnLabels`）

**来源与空间分配**　[递归列表](./08-data-depth.md#2-全局递归深度-viewdepth)在名称下显示相对父目录。[useListSpace](../src/renderer/components/file-list/useListSpace.ts) 测量含属性栏的整个工作区。宽度不足 600 px 时，列头末端的「显示属性」按钮按需打开临时抽屉，列表保留名称和标签。空间足够时，属性栏在右侧展开，拖动与键盘调整都为列表至少留出 340 px。工作区再变宽时恢复已保存的属性栏宽度。

列头和虚拟行采用同一组显示宽度，先为复选框、缩略图、标签和滚动条预留空间，再按需收起修改时间、大小并限制名称宽度。右键菜单勾选的是用户偏好，自动收起列不会修改偏好，也不会打开用户手动隐藏的列。已选数、视图外的选中数及操作入口见[界面布局](./10-ui.md)。

名称、大小、修改时间三列的右缘各有 6 px 宽的拖拽热区（`data-testid="column-resize-<列>"`），标签列自动填充剩余空间。[RowColumnLabels.tsx](../src/renderer/components/file-list-header/RowColumnLabels.tsx) 在热区中间画一条 1 px 分隔线（`data-testid="column-divider-<列>"`），上下各留 20% 空白。鼠标悬停或拖动时，分隔线用 120 ms 从主题 `divider` 色过渡到 `primary` 色。最右侧可调整列的分隔线仅在悬停或拖动时出现。[useColumnResizeGesture.ts](../src/renderer/components/file-list-header/useColumnResizeGesture.ts) 处理拖拽，列宽的本地预览与一次提交见 [docs/15 P2-10](./15-perf-audit.md)。

## 7. 内置上下文菜单(领域菜单)

每个视角有自己的 entry 右键菜单:

- `KanbanEntryMenu` —— Task / Kanban 专用
- `MatrixEntryMenu` —— Matrix 专用
- `GanttEntryMenu` —— Gantt 专用
- `CalendarEntryMenu` —— Calendar 专用；条目单击选中、双击打开，与其它视角一致
- `MapiqueView` 内嵌 marker / tray 菜单，含置底且由 `canEdit` 门控的 **Delete**
- Gallery 瓦片右键走通用 `EntryContextMenu`。每张已挂载的瓦片独立订阅焦点与选中状态，点击已聚焦的图片、清空选择或批量选择时，勾选标记与属性托盘同步，无需重建整份选中路径集合。
- 目录树节点 + 位置条目用不同的菜单(不与 entry 菜单共用)
- 通用 `EntryContextMenu` 共用基础项

## 8. 已知取舍

- Mapique / TagCloud / KG 的 `preferences` 仍走 `whale.<view>.<id>` localStorage(非 redux-persist)
- FolderViz 自带的 hidden / filter 等局部状态不受全局 viewDepth 影响
- 9 个常规文件视角共用 `sort.key + sort.order`,但 TagCloud / KG 无 sort UI

## 9. 当前限制与地图约束

- Gantt 不包含依赖箭头、里程碑节点、撤销重做、资源泳道分组和打印视图。
- 若实现地名搜索，必须经 main 进程 IPC，处理输入防抖与服务限频；坐标统一经过 `toDisplay` / `fromDisplay`，内部与存储使用 WGS-84，GCJ-02 只用于高德显示层。
- `mapProvider` 只有 `'gaode' | 'osm'`（默认 gaode）；组件没有 `flyTo`，只有 `FitBounds`；`nameQuery` 是文件名筛选，不是地名搜索。
