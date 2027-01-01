← 返回 [plan.md](../plan.md)

# 09. 常见问题与回归检查

按症状查找。保留已有编号，便于从源码注释和其他文档定位。模块的完整行为见[开发索引](../plan.md)。

## 启动、构建与运行环境

| 编号 | 症状 | 检查与处理 |
|---|---|---|
| 1 | Electron 以 Node 模式启动，`app` 不可用 | 开发前在 PowerShell 执行 `$env:ELECTRON_RUN_AS_NODE = $null`，Bash 使用 `unset ELECTRON_RUN_AS_NODE`。[测试运行器](../scripts/run-tests.cjs)会为测试子进程单独打开该变量。 |
| 4 | `better-sqlite3` 提示 `NODE_MODULE_VERSION` 不匹配 | 从项目根目录执行 `npx electron-rebuild -f -o better-sqlite3`。安装依赖或升级 Electron 后重新检查 [ABI](../scripts/check-native-abi.cjs)。 |
| 5 | 文本被 Git 或 grep 当作二进制 | 检查生成的源码是否混入 NUL 字节。需要分隔符时写转义字面量，生成脚本也要正确转义。 |
| 19 | 主进程中 `createRequire` 不可用 | 分开核对主进程与渲染层的 [Webpack 配置](../.erb/configs/)。主进程的原生模块解析与渲染层动态导入采用各自的编译设置。 |
| 20 | 新测试未执行或测试前即退出 | 文件须在 `src/` 或 `scripts/`，扩展名为 `.test.ts` 或 `.test.tsx`。`npm test` 先检查类型，再检查 ABI。详见[测试入口](./01-architecture.md)。 |
| 21 | 切换懒加载视角时 React 报错 | 检查[开发分块](../.erb/configs/webpack.config.renderer.dev.ts)与实际加载的 React 副本。开发和生产构建分别验证。 |
| 23 | 索引工作进程收不到消息或找不到入口 | [utilityProcess 子进程](../src/main/index-worker.ts)使用 `process.parentPort`。同目录的[工作进程入口](../src/main/index-worker-spawn.ts)从 `__dirname` 解析。开发目录与打包 ASAR 都要冒烟。 |
| 25 | 开发重启后报 `EPIPE` | 检查父进程输出管道和[主进程](../src/main/main.ts)的 stdout、stderr 错误处理。避免逐文件打印扫描日志。 |

## 配置、路径和数据一致性

| 编号 | 症状 | 检查与处理 |
|---|---|---|
| 2 | 重启后配置回到默认值 | `autoMergeLevel1` 比较引用。检查 reducer 对无关 action 是否复用原对象，再检查[恢复与写入保护](./02-file-io.md)。恢复失败时保留原文件和备份。 |
| 9、10 | 相似前缀路径或链接越界 | [路径比较](../src/main/path-fold.ts)遵守平台大小写和分段边界。检查[已授权根](../src/main/allowed-roots.ts)、真实路径及不存在目标的现有祖先，不能只做字符串前缀判断。 |
| 14 | 首次打开位置时标签或索引读取被拒绝 | 确认根目录同步已完成。依赖根授权的调用先等待 `waitForAllowedRoots()`，再读取位置数据。 |
| 22 | Windows 自定义命令拒绝含 `%` 的路径 | `cmd.exe` 会在双引号中展开环境变量。[命令入口](../src/main/shell-command.ts)限制这类参数，不能用额外一层引号绕过。 |
| 24 | 启动迁移没有处理任何位置 | 主进程启动时渲染层尚未同步位置。[根目录处理器](../src/main/ipc/fs-roots.ts)在有效位置到达后触发[日期迁移](../src/main/migrate-date-tags.ts)。核对只读位置和迁移标记。 |
| 36 | Windows 共享显示与实际权限不一致 | 检查[共享配置和系统状态](./22-win-share.md)、管理标记、UAC 结果与 `skipped`。切勿用不受管账户做删除测试。 |
| 38 | 目录树落后于主列表 | 校验监听根、相对路径、分隔符及目录刷新顺序。父目录变化后丢弃失效的子目录缓存和过期响应，见[目录树同步](./10-ui.md)。 |
| 46 | 只改描述却影响标签 | [mergeSidecarPatch](../src/shared/whale-meta.ts)只替换本次提交的字段。省略字段表示保留，显式空字符串或空数组表示清除相应内容。检查磁盘、渲染层投影和索引是否一致。 |
| 47 | 多词搜索与预期不符 | [ftsWords](../src/main/index-db.ts)对可用的 trigram 词分别生成短语并按 AND 组合。含不足三个字符的词时保留整句匹配，整个查询短于三个字符时走 LIKE。区分[即时搜索和高级筛选](./04-search-index.md)。 |
| 48 | 磁盘或共享重新上线后列表仍旧 | [监听器](../src/main/dir-watcher.ts)对启动失败和运行中断都安排重连。恢复后检查根级刷新、索引补扫和冷却窗口。手动核验文件时以原件为准。 |

## 扩展、预览和保存

| 编号 | 症状 | 检查与处理 |
|---|---|---|
| 6、7 | Draw.io 空白、资源加载失败或点击无响应 | 检查[协议特权](../src/main/protocol/privileged-schemes.ts)、两层 iframe 的来源与沙箱、[扩展 CSP](../src/extensions/shared/csp-policy.json)和宿主消息转发。文件链接另见[相对路径](./20-relative-links.md)。 |
| 8、13、29 | PDF 缩略图缺字或生成失败 | 检查 PDF 资源、字体嵌入和页面内容。自定义范围读取须继承 `PDFDataRangeTransport`。CAJ 没有内置解析路径，详见[缩略图](./06-thumbnails.md)。 |
| 12 | 快速滚动后缩略图停在占位状态 | 核对[缩略图请求](../src/renderer/services/thumbnail-requests.ts)的订阅、取消与复用。条目路径或版本变化时忽略旧请求结果。 |
| 15 | 找不到旧版查看器 | 以[内置扩展清单](./07-extensions.md)和文件类型匹配规则为准。缩略图、正文抽取与编辑器支持范围彼此独立。 |
| 31 | 资源 URL 出现 `_/chunks` | [扩展配置](../.erb/configs/webpack.config.extensions.ts)为每个扩展分配独立输出目录。核对动态分块地址及构建后的 HTML。 |
| 32 | Excalidraw 首次打开出现空画布 | 第一份内容通过 `initialData` 提供，命令式 API 可用不代表场景初始化结束。解析失败时禁止用空场景覆盖原件。 |
| 33、35 | 保存后重载、关闭时未提示未保存改动 | 对照写入内容过滤监听回声。关闭、监听和缓存淘汰均按扩展标签页 ID 核对编辑状态，避免混用文件路径。 |
| 37 | 编辑期间原文件被移动或改名 | 保存前重新校验原路径与文件状态，冲突时保留编辑内容。不要在旧名下自动重建文件。见[编辑和修订](./07-extensions.md)。 |

## 界面与测试

| 编号 | 症状 | 检查与处理 |
|---|---|---|
| 3 | MUI 属性类型错误 | 布局优先用 `sx`，输入框、复选框与对话框按组件类型使用 `slotProps`。详见[界面约定](./10-ui.md)。 |
| 11 | 地图空白或位置偏移 | 检查瓦片源、CSP、容器高度和尺寸变化。存储使用 WGS-84，高德显示与写入时双向转换，OSM 无需转换。 |
| 26 | 空列表切换后 Hook 顺序错误 | 在所有条件返回之前调用 Hook，或把需要状态的分支拆成独立组件。 |
| 27、28 | 通知颜色错误或关闭时空引用 | 用结构化状态传递严重度。Snackbar 在退出动画期间仍会渲染子元素，消息清空后也要安全。 |
| 30 | jsdom 中出现 ref、Grow 或输入事件错误 | 在 `globalJsdom()` 之后动态导入 Testing Library、MUI 和被测组件，避免在无 DOM 环境初始化 React DOM 或 Emotion。 |
| 34 | 视角加载失败后重试仍报原错误 | `React.lazy` 会缓存失败结果。重试时同时重建懒加载组件和错误边界状态，见[面板加载](../src/renderer/components/file-list/lazyPanel.tsx)。 |
| 39 | Windows CI 上位置根比对失败 | `os.tmpdir()` 可能是 8.3 短名。在 `fs.realpathSync.native(os.tmpdir())` 下用 `mkdtemp` 建测试目录，登记和比较统一使用长路径。 |
| 40 | 共享脚本只在部分 Windows 环境失败 | 先排除短路径问题，再验证[提权脚本](../src/main/win-share/scripts.ts)中 `Get-FileHash` 不可用时的 .NET 回退。 |
| 41 | jsdom 断言卡住或退出后报 `window is not defined` | 检查不存在时用 `assert.ok(view.queryByRole(…) === null, '说明')`，避免打印整个 DOM。等菜单和对话框离开 DOM 后再销毁环境。 |
| 42 | 地图操作后撤销栈被重置 | [useUndoStack](../src/renderer/hooks/useUndoStack.ts)的返回对象随状态变化。重置逻辑依赖稳定方法及业务标识，避免每次 push 后触发清空。 |
| 43、44 | 单测提前初始化翻译或找不到导出 | 避免在文件顶部通过组件间接导入应用 i18n。纯常量单独导出，动态导入时区分默认导出和具名导出。 |
| 45 | 一次拖放触发两次操作 | 嵌套的 react-dnd 目标由内向外依次接收 drop。外层检查 `monitor.didDrop()` 再决定是否处理。用 `npm run test:gui:drop` 验证实际落点。 |
