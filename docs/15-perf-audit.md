← 返回 [plan.md](../plan.md)

# 15. 性能审计与复测

已完成的审计项按运行路径归并。实际耗时受硬件、数据集和缓存状态影响，复测时保留两版原始结果。

## 已完成的检查

| 范围 | 当前行为与代码入口 |
|---|---|
| ✅ P0-1、P0-2 | [索引工作进程](../src/main/index-worker-host.ts)负责 SQLite 操作，按文件变化更新。索引与原件的关系见[搜索与索引](./04-search-index.md)。 |
| ✅ P0-3、P0-4 | [地图与任务视图](./05-perspectives.md)复用标记和卡片，按可见范围渲染长列表。 |
| ✅ P1-1–5 | 二进制探测、[配置持久化](./02-file-io.md)、[递归缓存](./08-data-depth.md)、甘特图行与[文件夹缩略图](./06-thumbnails.md)分别限制重复工作。 |
| ✅ P2-1–6 | 缩略图缓存、索引计数与查询复用、稳定选择器及看板分组减少重复读取和渲染。 |
| ✅ P2-7–10 | 原生依赖按需加载，[文件协议](../src/main/protocol/whale-file.ts)按请求传输，扩展嵌图在主进程编码，拖动设置避免逐次持久化。 |
| ✅ P2-11–15 | 目录可视化复用数据，时间标签按需订阅，甘特图与属性栏复用投影，递归遍历提前排除隐藏目录。 |
| ✅ P3 与目录浏览 | [目录工作线程](../src/main/directory-worker-host.ts)返回渐进快照。列表与网格按需渲染，缩略图请求由[调度器](../src/renderer/services/thumbnail-requests.ts)合并与管理。 |
| ✅ 构建与加载 | [生产分块](../.erb/configs/webpack.config.renderer.prod.ts)、[内置语言包](../src/renderer/i18n.ts)和[扩展构建](../scripts/build-extensions.js)将可延迟加载的资源与入口分开。 |

<a id="bench"></a>

## 复测方法

使用同一台机器、相同依赖、相同样本量和缓存条件。准备完整的基线 `dist`，放在仓库内独立的 `artifacts/<批次>/baseline-dist` 下，以便 Electron 解析运行时依赖。执行 `npm run build` 生成候选版本。

```powershell
node scripts/bench-directory.cjs "<基线dist>" 3 10000
node scripts/bench-electron.cjs list 3 2 fast "<基线dist>"
node scripts/bench-electron.cjs grid 3 2 fast "<基线dist>"
```

- [目录对照](../scripts/bench-directory.cjs)核对首批可见、属性完成、返回目录、替换同数量文件和单独改标签。
- [实窗滚动](../scripts/bench-electron.cjs)分别记录列表和网格的可见内容、掉帧与缩略图。对比中位数，同时检查各轮离散程度。
- [隔离基准](../scripts/bench-performance.js)和[全文分阶段测量](../scripts/bench-fulltext-phases.js)用于定位开销。只读对照无法精确分解所有耗时。

## 取舍

- 递归深度全局共享。深目录有加载成本和条目上限，达到上限时需要显示截断状态。
- 标签变化不一定改变原文件的修改时间，不能只用原文件时间判断元数据是否有效。索引可重建，不作为写入成功的凭据。
- 大型 PDF 的全文提取有大小上限。未嵌入字体的 PDF 缩略图可能缺字，详见[格式限制](./06-thumbnails.md)。
- 测量前先确认数据、选区和标签正确。双机共享的验证条件见[文件整理验收](./23-file-workflows.md#a4-smb)。
