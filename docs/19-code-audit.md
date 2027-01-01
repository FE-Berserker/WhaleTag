← 返回 [plan.md](../plan.md)

# 19. 代码审计与复核入口

下列编号用于查找原审计项。按风险和行为归并已完成的修复，未验证场景与已接受的限制分开列出。这里的完成状态仅覆盖列出的检查范围。

## 尚待验证与决策

| 状态 | 事项 | 验证或决策依据 |
|---|---|---|
| 待实机验证 | 双机 SMB 并发与断线 | [S0–S6](./23-file-workflows.md#a4-smb) 区分服务端原件、客户端缓存和索引。单机多进程结果不能证明断线后的行为。 |
| 待实机验证 | 图表连同目录移动 | [相对链接回归](./20-relative-links.md)包含两个编辑器和旧绝对链接。 |
| 待平台验证 | macOS 和 Linux 分发 | [平台清单](./16-cross-platform.md)区分目标配置和实际产物。 |
| 保留观察 | ECharts 与词云插件 | 两条依赖告警对应同一上游问题。核查当前注册的图表类型与提示框配置，见[依赖审计](./13-security.md)。 |
| 待维护者决定 | 大文件拆分 | [索引](../src/main/index-db.ts)、[sidecar](../src/main/sidecar.ts)、[MCP 工具](../src/main/mcp/mcp-tools.ts)、[目录监听](../src/main/dir-watcher.ts)和[知识图谱](../src/renderer/components/knowledge-graph/KnowledgeNetworkView.tsx)涉及多种职责。拆分前先确认契约和独立测试边界，行数本身不代表故障。 |

## 数据保护与中断恢复

- ✅ P0-1、P1-48、P1-54　[配置读写](./02-file-io.md)串行提交。恢复失败时暂停保存，备份失败保留原件，集合回执由主进程管理。
- ✅ P0-2　[扩展](./07-extensions.md)按标签页跟踪未保存状态。Excalidraw 初始场景解析失败时阻止覆盖保存。
- ✅ P0-3、P0-4　[示例库迁移](./02-file-io.md#guide-recovery)只补缺失文件。先记下迁移意图，重启后重新核验文件与标签。[中断回归](../src/main/sample-guide-migration.test.ts)
- ✅ P0-5　[无记录的旧说明](../src/main/guide-review.test.ts)要求逐项确认。文件或元数据发生变化时保留两端。
- ✅ P1-50　[元数据重试](../src/main/services/metadata-retry-crash.test.ts)不重做文件操作。首次保存失败会[自动补存并在退出前提示](../src/main/services/metadata-retry-autosave.test.ts)。
- ✅ P1-51–53　[跨卷移动](../src/main/services/cross-volume-intent.test.ts)在复制前保存清单，跟踪目标身份。重启后核实两端内容与归属，再由用户确认清理。

## 已完成的其他审计项

| 编号 | 复核入口与结论 |
|---|---|
| ✅ P1-1–9 | [文件 IO](./02-file-io.md)区分读取失败与空数据，覆盖写锁、非覆盖式创建、损坏恢复和原子发布。[安全模型](./13-security.md)记录路径及命令边界。 |
| ✅ P1-10–18 | [错误提示](./10-ui.md)、[崩溃恢复](./01-architecture.md)、[MCP 审批和令牌](./21-mcp.md)及[索引与监听回退](./04-search-index.md)有独立处理路径。 |
| ✅ P1-19–29 | [位置授权](./13-security.md)由主进程执行。索引区分元数据缺失与暂时不可读，测试、打包和依赖检查纳入[工作流](../.github/workflows/)。 |
| ✅ P1-30–38 | [扩展保存与修订](./07-extensions.md)、[批量写入反馈](./23-file-workflows.md)、[资源上限与基准](./15-perf-audit.md)覆盖关闭、重试与部分失败。 |
| ✅ P1-39–47 | 只读位置在主进程阻止写入。[视角](./05-perspectives.md)及[界面](./10-ui.md)记录选择范围、知识图谱、可访问性与主题处理。 |
| ✅ P1-49 | [运行时依赖](./13-security.md)记录翻译词典、公式渲染、Mermaid 转换器的实际使用路径与剩余告警。 |
| ✅ P2-1–6 | 限制隐式类型逃逸，保留第三方边界的局部适配。P2-5 处理 [EXIF](./04-search-index.md) 缓存与按需提取的竞态。 |
| ✅ P3-1–19 | 清理重复工具、无效代码和语言键。统一[测试发现](../scripts/run-tests.cjs)、[构建及验收](./14-packaging.md)。 |
| ✅ P3-20 | [Windows 共享](./22-win-share.md)串行应用配置，复核路径、管理标记和位置权限。连接冲突需原生确认，撤权遇到链接会跳过并报告。 |
| ✅ P3-21–23 | [扩展构建](../scripts/build-extensions.js)支持暂存发布、开发构建与监听。CI 固定 Actions 版本，许可证见[仓库根目录](../LICENSE)。 |
| ✅ P3-24–36 | 拆分文件列表、灯箱、甘特图、地图、扩展、共享面板和目录树。职责见[视角](./05-perspectives.md)与[界面](./10-ui.md)。 |
| ✅ P3-37–41 | 拖放按落点处理，灯箱使用受控协议，内置查看器按[扩展清单](./07-extensions.md)加载。 |

## 保留的取舍

- 单字母 UNC 主机名与盘符在 `whale-file://` 编码上存在歧义。更改编码需要兼容既有链接。
- 扩展向父窗口发送消息时需兼容生产 `file:` 与开发服务器。宿主校验发送窗口和消息内容，详见[消息边界](./07-extensions.md)。
- [打包](./14-packaging.md)保留离线 Draw.io 模板和视频缩略图所需的 FFmpeg。Windows 更新的签名限制见[自动更新](./18-auto-update.md)。
- React 与状态管理依赖升级需要验证旧配置恢复。Electron 升级还要验证原生模块 ABI 和实际安装包。
- 网络发现没有单独的取消通道。共享状态按需刷新，外部改动可能延迟显示，见[共享限制](./22-win-share.md)。
