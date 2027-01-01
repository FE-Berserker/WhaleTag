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
  <b>English</b> · <a href="#zh">中文</a>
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

WhaleTag organizes local folders and network shares. Tagging preserves filenames and stores metadata in the adjacent `.whale/` directory. Keep that directory with your files when moving or backing up a library. The core app works offline without a cloud account and collects no telemetry.

### Get started

1. Add a folder in the sidebar, or press **F1** to open the tutorial and create a sample library. Mark a location read-only if you want to prevent writes from WhaleTag.
2. Browse in list, grid, gallery, task, calendar, map, folder visualization, tag cloud or knowledge graph view. Task view includes Kanban, matrix and Gantt layouts. Shared locations also have a workbench.
3. Apply tags and descriptions, search names, paths, tags or indexed text, and save searches as smart collections. If a file operation succeeds but its tags fail to sync, retry the metadata from the notification bar. Repeating the move or copy is unnecessary.

### Optional connections

- **MCP** is off by default. Enable it in Settings → MCP Server and use the displayed loopback endpoint and Bearer token with a [Streamable HTTP client](docs/21-mcp.md#client). Start with `whale_roots`. Read-only mode blocks writes, including index builds. With writes enabled, writable locations allow edits without individual prompts. Deleting files and adding locations require approval.
- **Windows folder sharing** uses Windows SMB. Manage users and access in Settings → Folder sharing, or join a share from the sidebar. Shared folders support file messages with `@name` mentions. Passwords can appear in temporary PowerShell input files during setup or connection. WhaleTag excludes them from saved configuration. The Remember account option uses Windows Credential Manager. See [sharing and cleanup](docs/22-win-share.md).

See [development commands](#development), the [documentation index](plan.md) and [release notes](CHANGELOG.md).

<a id="zh"></a>
## 🐳 中文

WhaleTag 管理本地文件夹和网络共享。打标签不会改名，标签、颜色和说明保存在文件旁的 `.whale/` 目录。迁移或备份文件库时请一并保留该目录。核心功能可离线使用，无需云端账号，无遥测。

### 快速上手

1. 在侧栏添加文件夹，或按 **F1** 打开教程并创建示例位置。可将位置设为只读，限制应用写入。
2. 在列表、网格、画廊、任务、日历、地图、目录可视化、标签云和知识图谱之间切换。任务支持看板、矩阵、甘特图，参与共享的位置还可以打开工作台。
3. 添加标签和描述，按名称、路径、标签或已索引的正文搜索，保存为智能集合。文件操作成功但标签未同步时，在提示栏单独重试标签，避免重复移动或复制。[文件操作与恢复](docs/02-file-io.md)说明了跨卷移动中断和旧版说明的处理方式。

### 可选连接

- **本机 MCP** 默认关闭。打开「设置 → MCP 服务器」，将实际回环地址与 Bearer 令牌填入[客户端配置](docs/21-mcp.md#client)，先调用 `whale_roots`。默认只读，建索引也需要开启写入。开启后可在可写位置直接整理文件。删除文件和添加位置仍需批准。
- **Windows 文件夹共享** 通过系统 SMB 提供。在「设置 → 文件夹共享」管理用户和权限，或在侧栏添加网络位置。共享成员可以在文件上用 `@用户名` 留言。配置或连接时，密码可能短暂出现在 PowerShell 输入文件中，不写入应用的长期配置。勾选「记住账户」时由 Windows 凭据管理器保存。详见[共享与清理](docs/22-win-share.md)。

<a id="development"></a>
## Development · 开发

Use npm and Node.js `^22.13.0 || >=24.0.0`. 从仓库根目录执行。安装依赖或升级 Electron 后，重新编译 `better-sqlite3` 以匹配 Electron ABI。

```bash
npm ci
npx electron-rebuild -f -o better-sqlite3
unset ELECTRON_RUN_AS_NODE
npm run dev
```

In PowerShell use `$env:ELECTRON_RUN_AS_NODE = $null` in place of `unset`. 开发服务器使用端口 4002。渲染层热更新，主进程改动后重启。扩展重新构建完成后，在已打开的扩展页按 `Ctrl+R`。

| Command / 命令 | Purpose / 用途 |
|---|---|
| `npm run check` | Lint, type checks and full tests · 全量检查 |
| `npm test` | Type checks and Electron tests · 类型检查和测试 |
| `npm run audit` | Runtime dependency audit · 运行时依赖审计 |
| `npm run build` → `npm start` | Build and run · 构建并启动生产版本 |
| `npm run package:win` | Windows x64 NSIS installer · 输出到 `release/build/` |

[All scripts](package.json) · [Windows packaging and GUI checks](docs/14-packaging.md) · [macOS / Linux status](docs/16-cross-platform.md)

### Architecture · 架构

Electron + React + TypeScript. Main handles filesystem access and coordinates SQLite and thumbnail workers. Preload exposes `window.whale` to the isolated renderer. 主进程校验路径与权限，渲染层通过预加载桥访问受控能力。扩展在沙箱内运行。

[模块索引 / Guide](plan.md) · [架构 / Architecture](docs/01-architecture.md) · [安全 / Security](docs/13-security.md) · [更新日志 / Releases](CHANGELOG.md) · [历史版本 / Archive](CHANGELOG-archive.md)

### License · 许可证

[MITNC-1.0](LICENSE) (MIT + NO CLAUDE). Source available, with restrictions on Anthropic and text and data mining. 源码可用，许可范围和限制以许可证原文为准。See [third-party notices / 第三方声明](LICENSES/), including [FFmpeg](LICENSES/ffmpeg.md).
