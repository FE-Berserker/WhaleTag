# AGENTS.md — 子智能体工作约定

> 所有子智能体（architect / code-reviewer / debugger / test-runner / lint-guard / security-auditor / docs-writer / commit-helper / judge）在本仓库工作时遵循本文件。
> 项目原则、架构细节、已知坑的**权威来源是 [plan.md](plan.md) 与 [docs/](docs/) 目录**，本文件只固化"动手时必须知道的操作约定"。

## 项目一句话

Whale：本地优先、离线、隐私安全的 Electron 文件管理与打标应用（Electron + React + TypeScript，MITNC-1.0 源码可用许可）。三进程模型：Main（全部 FS IO / SQLite 索引 / 缩略图 / 扩展转换）→ Preload（`window.whale` 唯一桥）→ Renderer（React）。

## 常用命令

| 命令 | 作用 | 备注 |
|---|---|---|
| `npm run dev` | 开发模式（main / 扩展 watch + 渲染层 dev server + electronmon） | 环境残留 `ELECTRON_RUN_AS_NODE` 会让 Electron 退化成 Node，见 plan.md §C.1。扩展产物是 development 构建（未压缩、带 `.map`），改 `src/extensions/` 后等 `Built N extension(s)` 再 `Ctrl+R`；跑针对现有 `dist` 的冒烟前先 `npm run build:extensions` |
| `npm run lint` | ESLint 全量（flat config `eslint.config.js`，ESLint 9） | 非测试源码开了 type-aware 规则（`no-floating-promises` / `no-misused-promises` / `unbound-method`）：即发即弃的 Promise 要 `void` 并补 `.catch`，脱离接收者传递的方法要改成函数属性。`eslint-plugin-import` 的 recommended 规则 + `import/no-cycle`（error）已开，解析器同时认 `tsconfig.node.json` / `tsconfig.web.json`：同一模块只 import 一次、不引成环、renderer 不引 main |
| `npm run type-check` | `tsc -p tsconfig.node.json && tsc -p tsconfig.web.json` | **注意脚本名是 `type-check` 不是 `typecheck`**；根 `tsconfig.json` 只服务 ts-node / ts-loader / IDE，**不在** `npm run type-check` 里 |
| `npm test` | 全量测试（默认并行，约 1 分钟） | `pretest` 自动先跑 type-check；`WHALE_TEST_CONCURRENCY=1` 或 `npm run test:serial` 强制串行；测试失败先看是类型错还是断言错 |
| `npm run check` | `lint` + 全量 `test`（提交前一条命令） | CI 的 Windows 门禁跑的就是这两步 + `build` |
| `npm run audit` | 只看运行时依赖的 `npm audit --omit=dev` | CI 的 `runtime-audit` 作业只报告、不拦截 |
| `npx electron-rebuild -f -o better-sqlite3` | 把原生模块重编译到当前 Electron 的 ABI | `npm ci` 之后必跑一次（见"已知坑"第 7 条） |
| `npm run build` | 产出 main + extensions + renderer | |
| `npm run package:win` | Windows 打包（electron-builder） | 打包排坑见 docs/14 |

任何代码改动在宣布完成前必须通过 `lint` / `type-check` / `test` 三件套（由 test-runner / lint-guard 执行）；GitHub Actions 的 `ci.yml` 在 PR/main push 跑同样的 Windows 门禁（外加完整 `build` 与一个只报告的运行时依赖审计作业），`packaged-smoke.yml` 提供手动 fresh 打包与六条冒烟（主进程/worker、真实 GUI、GUI 回归、视觉巡检、Draw.io、Excalidraw/Mermaid），外加一步拖放落点验收（`npm run test:gui:drop`）。

## 测试约定

- 框架：Node 内建 `node:test`（`import { describe, it } from 'node:test'`），断言用 `node:assert/strict`，经 Electron `--test` 执行。
- **共置**：测试文件 `foo.test.ts` 放在被测文件旁边，不集中建 tests/ 目录。
- **自动发现 + 并行**：`scripts/run-tests.cjs` 扫描 `src/` 与 `scripts/` 下所有 `*.test.ts(x)`，新增测试文件**无需登记清单**（旧的手工清单曾漏 8 个文件，勿走回头路）。runner 默认 `--test-concurrency = min(8, ceil(cpu/2))`，4 分钟无输出即树杀并自动改串行重跑（30 分钟硬上限）；测试之间不要共享进程级状态（端口用 `listen(0)`，临时目录用 `mkdtemp`）。临时目录的路径会被 realpath 后比较、或登记为位置根时，要建在 `fs.realpathSync.native(os.tmpdir())` 之下：GitHub runner 的 `os.tmpdir()` 是 8.3 短名拼写，按它登记、按长名核对，CI 上恒红而本地全绿（docs/09 §39）。
- 现状 434 个测试文件（2026-12），覆盖 main/renderer/shared/extensions/scripts 五层；具体 suites / tests 数以 `npm test` 输出为准。
- **renderer 测试**：jsdom 在 `before` 里用 `globalJsdom()` 创建的测试文件，必须在其后**动态** `await import('@testing-library/react')`（静态 import 会让 react-dom 在 DOM 出现前加载，按键事件走 IE8 兼容分支并报 `attachEvent is not a function`）。
- **断言"不存在"用布尔形式**：`assert.ok(view.queryByRole(…) === null, '说明')`，不要写 `assert.equal(domNode, null)`——失败时 node 会打印整个 jsdom 节点，看起来像卡死（docs/09 §41）。打开过 MUI Menu / Dialog 的用例要等它离开 DOM 再结束，否则测试进程末尾会挂一条 `ReferenceError: window is not defined`。

## 目录职责

- `src/main/`：Electron 主进程——FS IO、SQLite FTS5 索引（utilityProcess worker）、缩略图 worker、自定义协议（`whale-file://` 文件流、`whale-extension://` 扩展）、IPC handlers、原子写盘。
- `src/renderer/`：React 渲染层——components、redux、domain（**纯前端域逻辑放这里**）、hooks、services、theme、locales（i18n 5 语言）。
- `src/shared/`：main、renderer、extensions 共享的契约层（ipc-types、tags、extension-types 等类型与纯函数）。
- `src/extensions/`：5 个内置扩展查看器/编辑器（双层 iframe 拓扑），由 `scripts/build-extensions.js` 独立构建。
- `src/main/win-share/`：Windows 文件夹共享（驱动系统 SMB 共享的 PowerShell 脚本、校验与 IPC；docs/22）；只托管自己创建的共享与账户，密码不得落盘。
- `src/main/mcp/`：本地 MCP 服务器（默认关闭的可选子系统，docs/13、docs/21）；改动必须保持只读 / 审批边界。
- `scripts/`：扩展构建、测试运行器、locale 守卫、打包冒烟与基准脚本；其中的 `*.test.ts` 同样被自动发现。

## 红线（security-auditor / 所有改代码的智能体）

1. **数据神圣**：任何 IO/删除操作 merge 优先于 wipe；错误必须上抛，绝不静默吞。
2. 路径必须过 `fs.realpathSync` 校验才能进 `setAllowedRoots`（symlink 逃逸，plan.md §C.3）。
3. 安全三件套不动摇：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；渲染层只经 `window.whale` 桥。
4. 持久化写盘必须经异步 IPC + `atomicWriteText`（唯一临时文件、`datasync`、`rename`）原子落盘；不得新增 `sendSync`，窗口关闭前必须完成 `persistor.flush()`。
5. 元数据只写 `.whale/` sidecar（JSON），**不改动用户文件名与文件夹结构**。

## 文档维护约定（docs-writer 重点）

- 编号文档 `docs/0X-*.md` 只描述**当前代码行为**，不写历史变更；**改代码就同步改对应模块文档**。
- `plan.md` 只做导航与跨模块原则，不写未来计划；索引摘要或原则与代码失配时也要同步校正，roadmap 落到对应 docs 的“已知取舍/遗留”章节。
- 新增模块文档：头部加 `← 返回 [plan.md](../plan.md)`，并登记进 plan.md 索引表。
- 跨文档引用格式：plan.md → `./docs/0X.md`；docs 互引 → `./0X.md`；docs 指源码 → `../src/...`。
- 审计追踪类文档（docs/15、19、20）遵守"完成即压缩成 ✅ 1-2 行"的闭环约定。
- `CHANGELOG.md`：Keep a Changelog 风格，**中文段落 + 英文段落成对**，按 Added/Changed/Fixed/Removed 分节。**发版时补齐**：bump 版本号的同一提交里新增 `## [x.y.z] - 日期` 段并把已冻结的条目从 Unreleased 移入，不打 tag 也照样补段。**版本号要同时改 `package.json` 和 `release/app/package.json` 两处**。只保留 Unreleased 与当前次版本系列（现为 0.9.x）；次版本系列被取代后，各段**原样**移到 `CHANGELOG-archive.md`（两个文件头部互相链接，不改写历史条目）。

## 提交约定（commit-helper 重点）

- Conventional Commits，scope 用模块名，描述用英文：如 `feat(extensions): requestListDirectory + requestDeleteFiles RPC`、`fix(office-viewer): timeout the three pending request Maps`、`feat(drawio,excalidraw): relative file links for diagram embeds`、`release: 0.4.5`。
- commit-helper **只生成提交信息，从不执行 git commit**；实际提交由用户决定。

## 已知坑速查（进新模块前必读）

权威列表在 [plan.md §C](plan.md) 与 [docs/09-known-issues.md](docs/09-known-issues.md)，最常踩的七条：

1. `unset ELECTRON_RUN_AS_NODE` 是 dev 启动硬约束。
2. `autoMergeLevel1` reconciler 比较引用——返回新对象的纯函数会跳过 slice rehydration。
3. 路径须过 `fs.realpathSync` 才能进 `setAllowedRoots`。
4. `'system'` 与预设主题模式绝不能直接流入 `createTheme.palette.mode`。
5. drawio/excalidraw 双层 iframe：扩展协议 + CSP + 协议注册三件套缺一不可。
6. redux-persist 写盘走异步 IPC + `atomicWriteText`（tmp + rename，见红线 4）。
7. `better-sqlite3` 是 V8/ABI 绑定模块（不是 N-API）：`npm ci` 装的是纯 Node 版，Electron 加载会报 `NODE_MODULE_VERSION` 不匹配——跑 `npx electron-rebuild -f -o better-sqlite3`；`npm run dev` 与 `npm test` 开头会自动做这项检查（`scripts/check-native-abi.cjs`）。

## 平台备注

- 开发机 Windows + Git Bash；仓库文本文件为 LF，勿引入 CRLF。
- 国内网络环境：打包依赖下载有镜像与离线方案，排坑记录在 docs/14。
