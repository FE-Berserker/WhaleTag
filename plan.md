# Whale 开发文档(入口)

> Whale = 本地优先、离线、隐私安全的文件管理与打标签桌面应用。
> 项目基于 Electron + React + TS,代码 MITNC-1.0（源码可用,非 OSI 开源）,全部功能免费。
> 本文档只做导航与原则,细节一律在 `docs/` 下按域拆分。

---

## 模块文档索引

每篇文档描述**当前代码行为**,不写历史变更;改代码就改对应模块文档。本文的索引摘要或跨模块原则与实际行为失配时也必须同步校正,但不写未来计划。

| 文档 | 主题 |
|---|---|
| [docs/01-architecture.md](./docs/01-architecture.md) | 三进程模型、`window.whale` 桥、`.whale/` 元数据目录、安全模型、构建/打包、关键踩坑 |
| [docs/02-file-io.md](./docs/02-file-io.md) | 位置、目录浏览、文件操作、回收站、redux-persist 异步 IO |
| [docs/03-tagging.md](./docs/03-tagging.md) | `wsd.json` 聚合 sidecar、标签库/组、互斥家族、颜色回退、InlineTagInput |
| [docs/04-search-index.md](./docs/04-search-index.md) | SQLite FTS5 即时搜索、目录与全文索引、高级查询分页、标签索引、保存搜索和智能集合 |
| [docs/05-perspectives.md](./docs/05-perspectives.md) | 9 类有效视角 + Task 第三档(Kanban/Matrix/Gantt)与全局递归深度 |
| [docs/06-thumbnails.md](./docs/06-thumbnails.md) | 缩略图管线(5 种 ThumbKind)、文件夹缩略图、回退图标 |
| [docs/07-extensions.md](./docs/07-extensions.md) | 扩展协议、5 个内置扩展、构建脚本（暂存目录原子替换、dev / watch）、修订历史、双层 iframe 拓扑 |
| [docs/08-data-depth.md](./docs/08-data-depth.md) | `DirectoryContentContextProvider` 单一数据源、全局 `viewDepth`、path-keyed 投影 |
| [docs/09-known-issues.md](./docs/09-known-issues.md) | 已修关键 bug 与反复踩过的坑(冷启动黑魔法、redux-persist 引用一致性等) |
| [docs/10-ui.md](./docs/10-ui.md) | 11 种主题模式、13 套 `PRESETS` token、`'system'` 必须解析、设置面板、首次启动指引与教程（欢迎页 / 教程分类 / 创建示例位置 / 提示条 / 本版本更新内容） |
| [docs/13-security.md](./docs/13-security.md) | 当前安全模型(隔离/沙箱/CSP/allowedRoots)+ 不在范围的能力 |
| [docs/14-packaging.md](./docs/14-packaging.md) | `npm run package:win` 流程、nsis 离线、打包排坑(国内网络) |
| [docs/15-perf-audit.md](./docs/15-perf-audit.md) | 性能审计与待办清单(§D 例外:追踪文档)|
| [docs/16-cross-platform.md](./docs/16-cross-platform.md) | macOS / Linux 打包可行性(§D 例外:评估文档)|
| [docs/18-auto-update.md](./docs/18-auto-update.md) | 应用自动更新(electron-updater + GitHub Releases) |
| [docs/19-code-audit.md](./docs/19-code-audit.md) | 代码质量审计与改进清单(§D 例外:追踪文档)|
| [docs/20-relative-links.md](./docs/20-relative-links.md) | drawio/excalidraw 文件链接相对路径方案(§D 例外:方案追踪)|
| [docs/21-mcp.md](./docs/21-mcp.md) | 本地 MCP 服务器（默认关闭、只读、仅回环地址 + Bearer token）:外部 AI 搜索/读取/整理已打开的位置;写操作在已配置位置内免审批,删除文件与添加位置需用户批准 |
| [docs/22-win-share.md](./docs/22-win-share.md) | Windows 文件夹共享:系统 SMB 共享托管(共用一份共享用户名单、一次 UAC、密码不落盘、可选「保持电脑不休眠」)、共享看板与「添加网络位置」、成员之间按文件存的 `@` 留言 |
| [docs/23-file-workflows.md](./docs/23-file-workflows.md) | 文件整理流程与数据一致性，涵盖视图选区、标签写入、搜索结果、智能集合及已知取舍 |

> 找不到某模块的现状?直接从对应 `docs/0X-*.md` 入口找,不必翻 git 历史。

---

## A. 设计原则

1. **本地优先 / 离线**:无云端后端、无遥测、无强制云;本地 MCP 服务可选且默认关闭,文件夹共享只在用户显式开启后存在且由 Windows 自己的 SMB 服务提供。
2. **数据神圣**:任何 IO/删除操作 merge 优先于 wipe;错误必须上抛,绝不静默吞。
3. **安全默认**:`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`;渲染层只经 `window.whale`。
4. **可移植元数据**:标签统一存 sidecar JSON(`.whale/`),不改动文件名与文件夹结构。
5. **平台一致**:路径按平台归一(macOS/Linux `/`、Windows `\`、云路径 `/` 且无盘符),比较前统一处理尾分隔符与大小写。
6. **免费优先**:无功能阉割、无试用倒计时、不联网鉴权。

## B. 架构速览

三进程 ERB 模型:**Main**(全部 FS IO / 缩略图 / 索引 / 扩展宿主协议)→ **Preload**(`contextBridge` 暴露 `window.whale`,渲染层唯一桥)→ **Renderer**(React,web target)。`src/shared/` 放 main、renderer、extensions 共享的契约与纯函数;只服务渲染层的域逻辑放 `src/renderer/domain/`。Redux 持久化经主进程异步 IPC 写入 `userData/persist/`(tmp+rename);视图偏好、扩展设置等非 Redux 数据仍可使用 localStorage/sessionStorage。位置元数据存 `.whale/`(sidecar + 索引 + 缩略图 + 修订),递归视图另有 `.whale/index-recursive/` 下按深度和隐藏项设置区分的目录缓存;相对路径存储便于整体迁移。

详见 [docs/01-architecture.md](./docs/01-architecture.md)。

## C. 已知坑速查(进入新模块前请读)

1. `unset ELECTRON_RUN_AS_NODE` 是 dev 启动硬约束(残留会让 Electron 退化成 Node)。
2. `autoMergeLevel1` reconciler 比较引用 —— 返回新对象的纯函数会跳过 slice rehydration。
3. 路径须过 `fs.realpathSync` 校验才能进 `setAllowedRoots`(symlink 逃逸)。
4. `'system'` 与预设主题模式绝不能直接流入 `createTheme.palette.mode`。
5. drawio/excalidraw 双层 iframe 拓扑:扩展协议 + CSP + 协议注册三件套缺一不可。
6. redux-persist 使用异步 IPC + `atomicWriteText`(唯一临时文件、`datasync`、`rename`);不得新增 `sendSync`,窗口关闭前必须完成 `persistor.flush()`。
7. `better-sqlite3` 是 V8/ABI 绑定模块:`npm ci` 后运行 `npx electron-rebuild -f -o better-sqlite3`;dev 与测试入口会检查 ABI。

完整列表见 [docs/09-known-issues.md](./docs/09-known-issues.md);性能、测试、i18n 等横切关注点见各模块文档。

## D. 文档维护约定

- **代码 / bug / 改 API** → 更新对应 `docs/0X-*.md`;若本文索引摘要或跨模块原则失配,同步校正 `plan.md`。
- **新增模块** → `docs/0X-name.md`,头部加 `← 返回 [plan.md](../plan.md)`,并加到本文件"模块文档索引"表。
- **跨文档引用**:`plan.md` → `./docs/0X.md`;docs 互引 → `./0X.md`;docs 指源码 → `../src/...`。
- **不做未来计划**:roadmap 与待办落进相应 `docs/0X-*.md` 的"已知取舍 / 遗留"或开新章节,不在 plan.md 与 docs 主体保留"未来做 X"段落。
- **例外**:docs/15、16、19、20 是审计 / 评估追踪文档,待办与取舍状态留在各自文件里;其余编号文档只写当前行为。
