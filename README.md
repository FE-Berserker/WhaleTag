<p align="center">
  <img src="resources/logo.png" width="140" alt="WhaleTag logo" />
</p>

<h1 align="center">WhaleTag / 鲸鱼标签 🐳</h1>

<p align="center">
  A local-first, offline, privacy-respecting desktop app for managing files and tagging them.<br/>
  本地优先、离线、隐私安全的文件管理与打标签桌面应用。<br/>
  Built on Electron + React + TypeScript. MIT licensed, all features free.
</p>

<p align="center">
  <b>English</b> · <a href="#-中文">中文</a>
</p>

---

## 📸 Screenshots

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/01_main.png" alt="Main interface"/><br/><sub>主界面 · Main file browser</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/02_grid.png" alt="Grid"/><br/><sub>网格视角 · Grid</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/03_gallery.png" alt="Gallery"/><br/><sub>画廊视角 · Gallery</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/04_mapique.png" alt="Mapique"/><br/><sub>地图视角 · Mapique</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/05_kanban.png" alt="Kanban"/><br/><sub>看板视角 · Kanban (Task)</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/06_gantt.png" alt="Gantt"/><br/><sub>甘特图视角 · Gantt (Task)</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/07_calendar.png" alt="Calendar"/><br/><sub>日历视角 · Calendar</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/08_tagcloud.png" alt="Tag cloud"/><br/><sub>标签云视角 · Tag cloud</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/09_knowledge-graph.png" alt="Knowledge graph"/><br/><sub>知识图谱视角 · Knowledge graph</sub></td>
  </tr>
</table>

---

## English

**WhaleTag** is a local-first, offline file manager and tagging tool. It has no backend,
telemetry, or forced cloud. Tags, perspectives, colors, and other metadata live in a
portable `.whale/` sidecar folder beside your files; filenames and folder structure are
never modified, so the whole library stays movable.

### Highlights

| Area | What it does |
|------|--------------|
| Locations | Local folders, read-only flags, and recent access |
| Browsing | Directory tree, breadcrumbs, virtual scrolling, and global recursion depth |
| Perspectives | List, grid, gallery, task (Kanban / Matrix / Gantt), calendar, mapique, folderviz, tagcloud, and knowledge graph |
| Tagging | Aggregate `wsd.json` sidecar, mutually exclusive smart-tag families, inline editing, and color fallback |
| Search | SQLite FTS5 over names, paths, tags, and full text; advanced filters and saved searches |
| Thumbnails | Image, SVG, video, PDF, and font thumbnails, plus folder thumbnails and fallback icons |
| Themes | System / light / dark and eight curated themes |
| Extensions | Eight built-in viewers/editors, revision history, and Open With |
| AI / MCP | Optional loopback MCP server with 21 tools for search, reading, tagging, organization, and packaging |
| LAN access | Optional, session-only read-only browsing, search, preview, and download from mobile browsers |

### Tech stack

| Layer | Technology |
|-------|------------|
| Desktop shell | **Electron** 42 |
| UI | **React** 18, **TypeScript** 5.9, **MUI** 9 + Emotion |
| State | **Redux** + react-redux + **redux-persist** |
| Persistence | Main-process IPC with atomic file writes; per-location **SQLite FTS5** indexes |
| i18n | **i18next** + react-i18next (English, Chinese, Traditional Chinese, Japanese, Korean) |
| Build | **Webpack** 5 + ts-loader, with separate main / renderer / extensions / mobile targets |
| Packaging | **electron-builder** |

### Architecture

WhaleTag follows the Electron React Boilerplate three-process model:

```text
Main (src/main/)       File IO, SQLite indexes, workers, protocols, MCP and LAN services
  ↕ IPC
Preload (preload.ts)   Exposes the curated window.whale bridge
  ↕
Renderer (React)       UI and front-end domain logic

src/shared/       Types and pure logic shared by main and renderer
src/extensions/   Eight sandboxed viewers/editors
src/mobile/       Read-only LAN web client
```

The renderer cannot access Node directly. `contextIsolation`, `sandbox`, and the
`window.whale` bridge are mandatory; file IO stays in the main process and is constrained
by allowed roots. See [docs/01-architecture.md](docs/01-architecture.md) and
[docs/13-security.md](docs/13-security.md).

### MCP for AI clients

The optional **Streamable HTTP MCP server** exposes opened locations to external AI
clients. It is **disabled and read-only by default**, listens only on `127.0.0.1`, and
requires a Bearer token. Keep read-only enabled unless writes are necessary; moving,
copying, zipping and creating files runs without approval inside configured locations,
while deleting files and adding locations require approval in WhaleTag.

1. Open **Settings → MCP Server**, enable the server, and copy the actual endpoint and token.
2. Add WhaleTag to a Streamable HTTP client such as ZCode or Claude Desktop:

```json
{
  "mcpServers": {
    "whaletag": {
      "type": "http",
      "url": "http://127.0.0.1:7433/mcp",
      "headers": {
        "Authorization": "Bearer <token copied from WhaleTag settings>"
      }
    }
  }
}
```

Port `7433` is the default; WhaleTag chooses a free port if it is occupied, so the Settings
endpoint is authoritative. Keep WhaleTag running while the client uses MCP, reconnect after
an app restart, and update the client when the endpoint or token changes.

Agents should call `whale_roots` first and follow each location's `hint` for index building.
Call `whale_smart_tag_catalog` before semantic tagging. See
[docs/21-mcp.md](docs/21-mcp.md) for all tools, write rules, approvals, and lifecycle details.

### Prerequisites

- **Node.js** ≥ 22.13 (`^22.13.0 || >=24.0.0`)
- **npm**

### Install

```bash
cd WhaleTag
npm ci
npx electron-rebuild -f -o better-sqlite3
```

The first install downloads the Electron binary. `better-sqlite3` is V8/ABI-bound rather
than N-API, so rerun `electron-rebuild` after every install and Electron upgrade to avoid
`NODE_MODULE_VERSION` errors. `npm run dev` and the test runner also check the ABI; see
[docs/09-known-issues.md](docs/09-known-issues.md) §4.

### Run in development

```bash
unset ELECTRON_RUN_AS_NODE  # required; a leftover value turns Electron into plain Node
npm run dev
```

This builds the main process and extensions, watches main and mobile, serves the renderer
on `http://localhost:4002`, and launches Electron through `electronmon`. Renderer changes
hot-reload; main-process changes restart Electron.

### Build and package

```bash
npm run build        # main + extensions + renderer + mobile → release/app/dist
npm start            # run the production build

npm run package      # installer for the current platform
npm run package:win  # Windows (nsis)
npm run package:mac  # macOS (dmg)
npm run package:linux  # Linux (AppImage)
```

Installers are written to `release/build/`.

### Scripts

| Script | What it does |
|--------|--------------|
| `npm run dev` | Development mode with watchers and Electron |
| `npm run build` | Production build for main, extensions, renderer, and mobile |
| `npm start` | Run the production build |
| `npm run package` | Build and package an installer |
| `npm test` | Full test suite; `pretest` runs type checking first |
| `npm run test:serial` | Run tests serially |
| `npm run lint` | ESLint |
| `npm run type-check` | Check the Node and web TypeScript projects |
| `npm run check` | Lint and test |
| `npm run clean` | Remove build output |

### Documentation

[plan.md](plan.md) indexes the module documentation. Each document under `docs/` describes
**current code behavior**, not historical changes. Layout and design tokens are covered in
[docs/10-ui.md](docs/10-ui.md).

### License

MIT. Third-party notices, including bundled FFmpeg under GPL-3.0, are in
[LICENSES/](LICENSES/).

---

## 🐳 中文

**WhaleTag** 是一个本地优先、离线的文件管理与打标签应用，无后端、无遥测、无强制云。
标签、视角、颜色等元数据保存在文件旁的 `.whale/` sidecar 目录中，**不修改文件名和
文件夹结构**，整个库可以整体迁移。

### 核心能力

| 域 | 功能 |
|---|---|
| 位置管理 | 本地文件夹、只读标记与最近访问 |
| 浏览 | 目录树、面包屑、虚拟滚动与全局递归深度 |
| 视角 | 列表、网格、画廊、任务（看板 / 矩阵 / 甘特图）、日历、地图、目录可视化、标签云与知识图谱 |
| 标签 | `wsd.json` 聚合 sidecar、智能标签互斥族、内联编辑与颜色回退 |
| 搜索 | SQLite FTS5 文件名 / 路径 / 标签 / 全文搜索，高级筛选与保存搜索 |
| 缩略图 | 图片、SVG、视频、PDF、字体与文件夹缩略图，以及类型回退图标 |
| 主题 | 跟随系统、明暗主题与 8 套策划主题 |
| 扩展 | 8 个内置查看器 / 编辑器、修订历史与 Open With |
| AI / MCP | 可选本机 MCP 服务器，21 个工具覆盖搜索、读取、打标、整理与打包 |
| 局域网 | 可选的会话级只读访问，手机浏览器可浏览、搜索、预览与下载 |

### 技术栈

| 层 | 技术 |
|---|---|
| 桌面外壳 | **Electron** 42 |
| UI | **React** 18、**TypeScript** 5.9、**MUI** 9 + Emotion |
| 状态 | **Redux** + react-redux + **redux-persist** |
| 持久化 | 主进程 IPC 原子写盘；每个位置使用独立的 **SQLite FTS5** 索引 |
| 国际化 | **i18next** + react-i18next（英 / 简中 / 繁中 / 日 / 韩） |
| 构建 | **Webpack** 5 + ts-loader，独立构建主进程、渲染层、扩展与移动端 |
| 打包 | **electron-builder** |

### 架构与安全

应用采用三进程模型：主进程负责全部文件 IO、SQLite 索引、worker、自定义协议以及
MCP / 局域网服务；preload 只暴露受控的 `window.whale` 桥；React 渲染层负责 UI 与前端
域逻辑。`src/shared/` 保存双方共享的类型与纯函数，`src/extensions/` 和 `src/mobile/`
分别是沙箱扩展与局域网只读客户端。

渲染层不能直接使用 Node，必须保持 `contextIsolation: true`、`nodeIntegration: false`、
`sandbox: true`；文件 IO 由主进程的 allowed roots 约束。详见
[docs/01-architecture.md](docs/01-architecture.md) 与
[docs/13-security.md](docs/13-security.md)。

### 通过 MCP 接入 AI 客户端

可选的 **Streamable HTTP MCP 服务器**把已打开的位置提供给外部 AI 客户端。服务器
**默认关闭且只读**，只监听 `127.0.0.1`，并要求 Bearer token。只需要搜索和读取时请保持
只读；文件级变更和添加位置需要在 WhaleTag 中明确批准。

1. 打开 **设置 → MCP 服务器**，开启服务并复制实际 endpoint 与 token。
2. 在 ZCode、Claude Desktop 等 Streamable HTTP 客户端中添加：

```json
{
  "mcpServers": {
    "whaletag": {
      "type": "http",
      "url": "http://127.0.0.1:7433/mcp",
      "headers": {
        "Authorization": "Bearer <从 WhaleTag 设置页复制的 token>"
      }
    }
  }
}
```

默认端口为 `7433`，被占用时会选择空闲端口，因此以设置页为准。客户端使用 MCP 期间
WhaleTag 必须保持运行；应用重启后需要重连，endpoint 或 token 变化后也要更新配置。

Agent 应先调用 `whale_roots` 并按各位置的 `hint` 建索引；语义打标前调用
`whale_smart_tag_catalog`。完整工具、写入规则、审批与生命周期见
[docs/21-mcp.md](docs/21-mcp.md)。

### 前置要求

- **Node.js** ≥ 22.13（`^22.13.0 || >=24.0.0`）
- **npm**

### 安装

```bash
cd WhaleTag
npm ci
npx electron-rebuild -f -o better-sqlite3
```

首次安装会下载 Electron 二进制。`better-sqlite3` 是 V8/ABI 绑定模块而非 N-API，每次安装
及升级 Electron 后都要重跑 `electron-rebuild`，否则会出现 `NODE_MODULE_VERSION` 不匹配。
`npm run dev` 与测试运行器也会检查 ABI；详见
[docs/09-known-issues.md](docs/09-known-issues.md) §4。

### 开发模式

```bash
unset ELECTRON_RUN_AS_NODE  # 必须清理，否则 Electron 会退化成纯 Node
npm run dev
```

该命令先构建主进程与扩展，再 watch 主进程和移动端，在 `http://localhost:4002` 启动渲染层
dev server，并通过 `electronmon` 启动 Electron。渲染层保存后热重载，主进程改动会重启
Electron。

### 构建与打包

```bash
npm run build        # 主进程 + 扩展 + 渲染层 + 移动端 → release/app/dist
npm start            # 运行生产构建

npm run package      # 当前平台安装包
npm run package:win  # Windows（nsis）
npm run package:mac  # macOS（dmg）
npm run package:linux  # Linux（AppImage）
```

安装包输出到 `release/build/`。

### 文档

模块文档入口是 [plan.md](plan.md)。`docs/` 描述**当前代码行为**，不记录历史变更；布局与
设计 token 见 [docs/10-ui.md](docs/10-ui.md)。

### 许可证

MIT。第三方声明（包括 GPL-3.0 的内置 FFmpeg）见 [LICENSES/](LICENSES/)。
