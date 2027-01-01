# WhaleTag 开发文档

[使用与开发入门](./README.md) · [发布记录](./CHANGELOG.md) · [仓库工作约定](./AGENTS.md)

## 模块文档索引

| 要查的问题 | 文档 |
|---|---|
| 进程、预加载桥、启动和退出 | [01 架构](./docs/01-architecture.md) · [13 安全边界](./docs/13-security.md) |
| 文件操作、标签补写、跨卷移动和旧说明恢复 | [02 文件 IO](./docs/02-file-io.md) · [23 整理流程与验收](./docs/23-file-workflows.md) |
| 标签存储、互斥规则、批量操作与查询 | [03 标签](./docs/03-tagging.md) · [04 搜索、索引与智能集合](./docs/04-search-index.md) |
| 视角、目录数据与缩略图 | [05 常规视角与共享工作台](./docs/05-perspectives.md) · [08 数据源与递归深度](./docs/08-data-depth.md) · [06 缩略图](./docs/06-thumbnails.md) |
| 界面、主题、快捷键与首次使用 | [10 UI 与教程](./docs/10-ui.md) |
| 扩展、协议、修订与图表文件 | [07 扩展](./docs/07-extensions.md) · [20 相对链接](./docs/20-relative-links.md) |
| 外部客户端与局域网协作 | [21 本机 MCP](./docs/21-mcp.md) · [22 Windows 共享](./docs/22-win-share.md) |
| 构建、打包与分发 | [14 Windows 打包](./docs/14-packaging.md) · [16 跨平台状态](./docs/16-cross-platform.md) · [18 自动更新](./docs/18-auto-update.md) |
| 排错与审计 | [09 常见问题](./docs/09-known-issues.md) · [15 性能审计](./docs/15-perf-audit.md) · [19 代码审计](./docs/19-code-audit.md) |

## A. 设计原则

- 本地优先，核心功能离线可用，无遥测和联网鉴权。MCP 默认关闭、只读。文件夹共享由用户启用，通过 Windows SMB 提供。
- 优先保留用户数据。写入前核对身份和权限，合并已有元数据，操作失败要报告。打标签不改文件名，位置元数据随 `.whale/` 迁移。
- 路径使用对应平台的分隔符、大小写和根目录规则。路径比较与实际文件身份校验各有用途，不能相互替代。

## B. 架构速览

主进程负责文件访问并协调索引、缩略图等工作进程。预加载脚本通过 `contextBridge` 暴露 `window.whale`，React 渲染层只使用这座桥。保持 `contextIsolation: true`、`nodeIntegration: false` 和 `sandbox: true`。跨层契约与纯函数放在 `src/shared/`，仅服务前端的域逻辑放在 `src/renderer/domain/`。

## C. 已知坑速查

1. 启动开发环境前清除 `ELECTRON_RUN_AS_NODE`，避免 Electron 以 Node 模式启动。
2. `autoMergeLevel1` 按引用比较，恢复时无故返回新对象会让对应 slice 跳过恢复。
3. 位置注册时校验真实路径，访问时仍须检查链接、受保护目录与只读权限。
4. 将系统主题和预设解析为 `light` 或 `dark` 后再传给 MUI。
5. 修改图表扩展时同时核对双层 iframe、协议注册与 CSP。
6. Redux 持久化通过异步 IPC 和 `atomicWriteText` 写入 `userData/persist/`。关闭前等待 `persistor.flush()`，禁止新增 `sendSync`。
7. `npm ci` 后执行 `npx electron-rebuild -f -o better-sqlite3`。开发和测试入口均检查 ABI。

## D. 文档维护约定

- 模块行为与代码同步，发布历史写入更新日志。此页只保留索引和跨模块原则。
- 新增模块文档时在页首链接回本页，并登记至上表。文档互引使用 `./NN-name.md`，引用源码使用 `../src/…`。
- 已知限制和验证缺口留在所属模块。审计与评估文档 15、16、19、20 保留状态和取舍，完成项只写结论与复核入口。
