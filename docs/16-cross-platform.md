← 返回 [plan.md](../plan.md)

# 16. 跨平台构建与验证范围

[打包脚本](../package.json)与[构建配置](../resources/builder.json)声明了三个平台的目标。仓库的[打包冒烟工作流](../.github/workflows/packaged-smoke.yml)只在 Windows 上运行。常规 CI 的 Ubuntu 作业检查运行时依赖，不构建 Linux 安装包。

| 平台 | 命令与产物 | 仍需核对 |
|---|---|---|
| Windows | `npm run package:win`，x64 NSIS | [安装器与已打包应用验收](./14-packaging.md) |
| macOS | `npm run package:mac`，DMG | 实机打包、架构选择、应用图标、签名、公证和升级流程。配置未指定通用二进制。 |
| Linux | `npm run package:linux`，AppImage | 实机打包、桌面集成、权限、监听资源上限和升级流程。 |

## 已实现的平台分支

- ✅ [路径比较](../src/main/path-fold.ts)按平台处理大小写，[命令引号](../src/main/shell-quote.ts)分别适配 Windows 与 POSIX。
- ✅ [目录监听](../src/main/dir-watcher.ts)优先尝试递归模式。不支持时使用逐目录监听，上限 4,096 个。详细的过滤和重连规则见[索引与监听](./04-search-index.md)。
- ✅ [Linux 桌面集成](../src/main/desktop-linux.ts)提供有序候选方案，具体可用性取决于目标桌面环境。
- ✅ [Windows 文件夹共享](./22-win-share.md)依赖本机 SMB、PowerShell 与 UAC。其他平台不提供这套系统管理能力。

## 实机验收清单

- [ ] 在目标系统安装依赖并重建适配该平台与架构的原生模块。检查 `electronDist`、应用图标、SQLite、Sharp、FFmpeg、canvas 与 ASAR 解包。
- [ ] 启动打包程序，在隔离测试库验证大小写不同的路径、文件关联、回收站、标签写入、预览、索引监听和配置恢复。
- [ ] 对公开分发的 macOS 产物核验签名和公证。逐平台验证[更新清单、下载与重启](./18-auto-update.md)，记录实际系统和架构。
