← 返回 [plan.md](../plan.md)

# 18. 应用更新与发布核对

「设置 → 关于」提供启动时检查更新的开关和手动检查入口。检查、下载和重启安装分开执行。生产构建通过 [electron-updater 封装](../src/main/auto-update.ts)访问 `FE-Berserker/WhaleTag` 的 GitHub Releases。

## 运行时行为

| 阶段 | 行为与边界 |
|---|---|
| 启动 | [主进程](../src/main/main.ts)安排一次延迟检查，默认延迟 5 秒。关闭自动检查会取消未触发的计时器，已发出的请求会完成。重新开启可以再安排一次检查。 |
| 检查 | 检查请求共享进行中的任务。返回 `no-update`、`update-available`、`error` 或 `unsupported`。 |
| 下载 | 用户主动发起。`autoDownload` 与 `autoInstallOnAppQuit` 均关闭。并发下载请求复用进行中的任务。 |
| 安装 | [IPC 处理器](../src/main/ipc/app.ts)收到下载完成事件后才接受重启安装请求。只有退出流程通过后才调用 `quitAndInstall()`。 |
| 未打包运行 | `app.isPackaged` 为假时不安排启动检查，检查和下载返回不支持，安装请求不执行。`npm start` 也属于这一类。 |

[更新面板](../src/renderer/components/UpdateSection.tsx)经预加载桥接收可用版本、进度、完成与错误事件。主进程通过 `setFeedURL` 指定仓库，修改发布源时同时核对[打包配置](../resources/builder.json)的 `publish` 字段。

## 重启前的数据保护

主进程通知渲染层提交编辑器、集合与配置写入。等待渲染层回执有 8 秒兜底，该时限不适用于[未保存元数据队列的退出确认](../src/main/services/metadata-retry-exit.ts)。用户取消退出时清除安装请求。继续退出时先停止后台服务，再销毁窗口并交给安装程序。

## Windows 发布核对

1. 同步 [package.json](../package.json) 和 [release/app/package.json](../release/app/package.json) 的版本，将本次发布内容按中英文配对写入 [CHANGELOG.md](../CHANGELOG.md)。
2. 按[打包步骤](./14-packaging.md)生成完整 NSIS 安装包。核对 `release/build/latest.yml` 的版本、路径、大小和摘要。仅生成 `--dir` 无法验证安装包更新。
3. 核对 GitHub Release 的安装包、对应 `.exe.blockmap` 和 `latest.yml`。若本地安装包名含空格而清单使用连字符，发布附件名要与清单匹配。不能用只上传源码或仅创建 Git 标签代替发布附件。
4. 从已安装的旧版本检查更新，验证下载、取消退出、重启安装和配置恢复。更新清单的摘要用于核对内容，仓库默认配置未指定 Windows 发布者证书，不能把摘要当作发行者签名。

[更新单元测试](../src/main/auto-update.test.ts)覆盖请求合并、事件与未打包分支。实际分发通道和安装器仍需实机验收。[macOS 与 Linux](./16-cross-platform.md)分别核对各自的产物和更新链路。
