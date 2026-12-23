<p align="center">
  <img src="resources/logo.png" width="140" alt="WhaleTag logo" />
</p>

<h1 align="center">WhaleTag / 鲸鱼标签 🐳</h1>

<p align="center">
  A local-first, offline, privacy-respecting desktop app for managing files and tagging them.<br/>
  本地优先、离线、隐私安全的文件管理与打标签桌面应用。<br/>
  Built on Electron + React + TypeScript. <a href="LICENSE">MITNC-1.0</a> licensed (source-available), all features free.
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
telemetry, or forced cloud: apart from the optional loopback MCP server it opens no network
port, and folder sharing rides on Windows' own SMB service. Tags, perspectives, colors, and other metadata live in a
portable `.whale/` sidecar folder beside your files; filenames and folder structure are
never modified, so the whole library stays movable.

### Highlights

| Area | What it does |
|------|--------------|
| Locations | Local folders and network shares, read-only flags, and recent access |
| Browsing | Directory tree, breadcrumbs, virtual scrolling, and global recursion depth |
| Perspectives | List, grid, gallery, task (Kanban / Matrix / Gantt), calendar, mapique, folderviz, tagcloud, and knowledge graph |
| Tagging | Aggregate `wsd.json` sidecar, mutually exclusive smart-tag families, inline editing, and color fallback |
| Search | SQLite FTS5 over names, paths, tags, and full text; advanced filters and saved searches |
| Thumbnails | Image, SVG, video, PDF, and font thumbnails, plus folder thumbnails and fallback icons |
| Themes | System / light / dark and eight curated themes |
| Extensions | Five built-in viewers/editors, revision history, and Open With |
| AI / MCP | Optional loopback MCP server with 22 tools for search, reading, tagging, organization, and packaging |
| Folder sharing | Share as many folders as you like through Windows' own SMB sharing (one share-user list, an access list per share) from Settings, with one UAC prompt |
| LAN collaboration | Discover shared computers, add their shares as locations, and leave `@name` messages on files with unread state |

### Tech stack

| Layer | Technology |
|-------|------------|
| Desktop shell | **Electron** 42 |
| UI | **React** 18, **TypeScript** 5.9, **MUI** 9 + Emotion |
| State | **Redux** + react-redux + **redux-persist** |
| Persistence | Main-process IPC with atomic file writes; per-location **SQLite FTS5** indexes |
| i18n | **i18next** + react-i18next (English, Chinese, Traditional Chinese, Japanese, Korean) |
| Build | **Webpack** 5 + ts-loader, with separate main / renderer / extensions targets |
| Packaging | **electron-builder** |

### Architecture

WhaleTag follows the Electron React Boilerplate three-process model:

```text
Main (src/main/)       File IO, SQLite indexes, workers, protocols, MCP service, Windows sharing
  ↕ IPC
Preload (preload.ts)   Exposes the curated window.whale bridge
  ↕
Renderer (React)       UI and front-end domain logic

src/shared/       Types and pure logic shared by main and renderer
src/extensions/   Five sandboxed viewers/editors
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

### Folder sharing and LAN collaboration (Windows)

- **Share folders**: Settings › Folder sharing turns folders into Windows SMB shares — as many as
  you like, each with its own share name and address, and one list of share users (name + password)
  for all of them. Who may open which folder, read-only or read / write, is decided on each shared
  folder's workbench; apply once (one UAC prompt). Other devices open `\\COMPUTER\ShareName` in
  Explorer. Passwords are never written to disk and WhaleTag only touches shares and accounts it
  created itself.
- **Join a share**: *Add network location* in the sidebar discovers the computers on the LAN
  that publish shares, lists their shares, and connects with the account an admin gave you,
  adding it as a location.
- **Share board**: the shared folder's location (admin side) and the network location (user
  side) each get a board — switch the main toolbar to *Workbench*. Admins get one card per related
  share with the address, share status and that share's access list (pick people with the card's
  "+", change permissions, apply); users see the address, the sharer, and their own permission.
- **Messages**: people of a share address each other with `@name` from the workbench view or a
  file's properties (unread / read). Messages are stored per file in the shared folder's
  `.whale\messages\`, so everyone in the share sees them. While a location takes part in a
  share, the sidebar also lists an `@username` chip for each account under *Smart tags* — drop
  it on a file to tag it, or on the message panel to write to that person.

WhaleTag opens no listening port for any of this; LAN access is provided by Windows' SMB
service. See [docs/22-win-share.md](docs/22-win-share.md).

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

This builds the main process and the extensions (as development builds), watches main and
extensions, serves the renderer on `http://localhost:4002`, and launches Electron through
`electronmon`. Renderer changes hot-reload; main-process changes restart Electron; extension
changes rebuild automatically, and an open extension tab picks them up on `Ctrl+R`.

### Build and package

```bash
npm run build        # main + extensions + renderer → release/app/dist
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
| `npm run build` | Production build for main, extensions, and renderer |
| `npm start` | Run the production build |
| `npm run package` | Build and package an installer |
| `npm test` | Full test suite; `pretest` runs type checking first |
| `npm run test:serial` | Run tests serially |
| `npm run lint` | ESLint |
| `npm run type-check` | Check the Node and web TypeScript projects |
| `npm run check` | Lint and test |
| `npm run clean` | Remove build output |
| `npm run test:gui` | GUI regression against a packaged build (`test:gui:current` reuses the existing build) |
| `npm run test:gui:drop` | File-drop acceptance on every drop target against the existing build (`test:gui:drop:explorer` also drags from Windows Explorer and needs an interactive desktop) |
| `npm run test:visual` | Visual walkthrough of the existing build (`test:visual:packaged` runs on a fresh package) |
| `npm run audit` | `npm audit` over runtime dependencies only |

### Documentation

[plan.md](plan.md) indexes the module documentation. Each document under `docs/` describes
**current code behavior**, not historical changes. Layout and design tokens are covered in
[docs/10-ui.md](docs/10-ui.md). Release history is in [CHANGELOG.md](CHANGELOG.md), which keeps
only the unreleased work and the current 0.8.x series; releases up to 0.7.1 are in
[CHANGELOG-archive.md](CHANGELOG-archive.md).

### License

[MITNC-1.0](https://github.com/the-shop/mitnc) (MIT + NO CLAUDE) — the licence text is in
[LICENSE](LICENSE). It is source-available, not OSI-approved open source: MIT-style terms for
everyone except Anthropic, PBC, its affiliates, personnel acting on its behalf, and its
crawlers/models/pipelines, with text-and-data-mining rights reserved. Third-party notices,
including bundled FFmpeg under GPL-3.0, are in [LICENSES/](LICENSES/).

---

## 🐳 中文

**WhaleTag** 是一个本地优先、离线的文件管理与打标签应用，无后端、无遥测、无强制云：
除可选的回环 MCP 服务外不监听任何网络端口，文件夹共享由 Windows 自带的 SMB 服务提供。
标签、视角、颜色等元数据保存在文件旁的 `.whale/` sidecar 目录中，**不修改文件名和
文件夹结构**，整个库可以整体迁移。

### 核心能力

| 域 | 功能 |
|---|---|
| 位置管理 | 本地文件夹与网络共享、只读标记与最近访问 |
| 浏览 | 目录树、面包屑、虚拟滚动与全局递归深度 |
| 视角 | 列表、网格、画廊、任务（看板 / 矩阵 / 甘特图）、日历、地图、目录可视化、标签云与知识图谱 |
| 标签 | `wsd.json` 聚合 sidecar、智能标签互斥族、内联编辑与颜色回退 |
| 搜索 | SQLite FTS5 文件名 / 路径 / 标签 / 全文搜索，高级筛选与保存搜索 |
| 缩略图 | 图片、SVG、视频、PDF、字体与文件夹缩略图，以及类型回退图标 |
| 主题 | 跟随系统、明暗主题与 8 套策划主题 |
| 扩展 | 5 个内置查看器 / 编辑器、修订历史与 Open With |
| AI / MCP | 可选本机 MCP 服务器，22 个工具覆盖搜索、读取、打标、整理与打包 |
| 文件夹共享 | 在「设置 › 文件夹共享」里通过 Windows 自带的 SMB 共享把文件夹共享出去，想共享几个都行（每个有自己的共享名，所有共享共用一份共享用户名单），一次 UAC 确认 |
| 局域网协作 | 「添加网络位置」发现局域网里共享的计算机并加为位置；每个共享有看板，文件上可以 `@用户名` 留言（未读 / 已读 / 已发送） |

### 技术栈

| 层 | 技术 |
|---|---|
| 桌面外壳 | **Electron** 42 |
| UI | **React** 18、**TypeScript** 5.9、**MUI** 9 + Emotion |
| 状态 | **Redux** + react-redux + **redux-persist** |
| 持久化 | 主进程 IPC 原子写盘；每个位置使用独立的 **SQLite FTS5** 索引 |
| 国际化 | **i18next** + react-i18next（英 / 简中 / 繁中 / 日 / 韩） |
| 构建 | **Webpack** 5 + ts-loader，独立构建主进程、渲染层与扩展 |
| 打包 | **electron-builder** |

### 架构与安全

应用采用三进程模型：主进程负责全部文件 IO、SQLite 索引、worker、自定义协议、
MCP 服务与 Windows 文件夹共享；preload 只暴露受控的 `window.whale` 桥；React 渲染层负责 UI 与前端
域逻辑。`src/shared/` 保存双方共享的类型与纯函数，`src/extensions/` 是沙箱扩展。

渲染层不能直接使用 Node，必须保持 `contextIsolation: true`、`nodeIntegration: false`、
`sandbox: true`；文件 IO 由主进程的 allowed roots 约束。详见
[docs/01-architecture.md](docs/01-architecture.md) 与
[docs/13-security.md](docs/13-security.md)。

### 通过 MCP 接入 AI 客户端

可选的 **Streamable HTTP MCP 服务器**把已打开的位置提供给外部 AI 客户端。服务器
**默认关闭且只读**，只监听 `127.0.0.1`，并要求 Bearer token。只需要搜索和读取时请保持
只读；移动、复制、打包与新建文件在已配置位置内无需逐项批准，删除文件和添加位置
需要在 WhaleTag 中批准。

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

### 文件夹共享与局域网协作（Windows）

- **共享文件夹**：「设置 › 文件夹共享」通过 Windows 自带的 SMB 共享把文件夹共享出去，想共享几个都行：从位置里挑
  文件夹、每个起自己的共享名，所有共享共用一份共享用户名单（用户名 + 密码）；谁能打开哪个文件夹、只读还是可读写，
  在那个文件夹的工作台里定。一次应用（一次 UAC 确认）。其他设备在资源管理器打开
  `\\计算机名\共享名` 即可访问。密码不会写入磁盘，WhaleTag 只改动自己创建的共享与账户。
- **加入共享**：对方在侧栏点「添加网络位置」，就能发现局域网里共享的计算机、列出其共享，
  用管理员给的账号密码连上并加为位置。
- **共享看板**：共享文件夹所在的「位置」（管理员）和加进来的网络位置（使用者）各有一个**共享看板**——
  主区域工具栏上切到「工作台」就能看到。管理员一侧与这个位置相关的每个共享文件夹一张卡：访问地址、共享状态、
  这个共享的访问用户与权限，卡片右上「+」从名单里挑人，改完点卡片上的「应用」；使用者看到访问地址、共享者和自己的权限。
- **留言**：共享里的人可以在工作台里或某个文件的属性面板里用 `@用户名` 互留留言（未读 / 已读 / 已发送）；
  留言按文件存在共享文件夹的 `.whale\messages\` 里，共享里的每个人都能看到。位置参与共享时，
  侧边栏「智能标签」下还有共享里每个账号的 `@用户名` 芯片，拖到文件上打标签，拖到留言面板上给 TA 留言。

这些都不需要 WhaleTag 自己开端口，局域网访问由 Windows 的 SMB 服务提供。
见 [docs/22-win-share.md](docs/22-win-share.md)。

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

该命令先构建主进程与扩展（扩展为 development 构建），再 watch 主进程与扩展，在
`http://localhost:4002` 启动渲染层 dev server，并通过 `electronmon` 启动 Electron。渲染层保存后热重载，
主进程改动会重启 Electron，扩展改动会自动重建——已打开的扩展标签需按 `Ctrl+R` 才会加载新产物。

### 构建与打包

```bash
npm run build        # 主进程 + 扩展 + 渲染层 → release/app/dist
npm start            # 运行生产构建

npm run package      # 当前平台安装包
npm run package:win  # Windows（nsis）
npm run package:mac  # macOS（dmg）
npm run package:linux  # Linux（AppImage）
```

安装包输出到 `release/build/`。

### 文档

模块文档入口是 [plan.md](plan.md)。`docs/` 描述**当前代码行为**，不记录历史变更；布局与
设计 token 见 [docs/10-ui.md](docs/10-ui.md)。版本历史见 [CHANGELOG.md](CHANGELOG.md)（只留
未发布的改动与当前 0.8.x 系列），截至 0.7.1 的版本在 [CHANGELOG-archive.md](CHANGELOG-archive.md)。

### 许可证

[MITNC-1.0](https://github.com/the-shop/mitnc)（MIT + NO CLAUDE）——正文见 [LICENSE](LICENSE)。
它是源码可用（source-available）许可，而非 OSI 认可的开源许可：除 Anthropic, PBC 及其关联方、
代表其行事的个人与由其运营的爬虫/模型/管线外，其他人享有 MIT 式宽松授权，文本与数据挖掘权利被保留。
第三方声明（包括 GPL-3.0 的内置 FFmpeg）见 [LICENSES/](LICENSES/)。
