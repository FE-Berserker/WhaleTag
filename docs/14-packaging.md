← 返回 [plan.md](../plan.md)

# 14. Windows 打包流程与排坑

> `npm run package:win` 的完整流程,以及在打包调试过程中踩过的坑(症状 → 根因 → 修法)。国内网络环境特有。

## 1. 打包命令

```bash
# 1) 杀残留进程(避免 EBUSY 锁 app.asar)
taskkill //F //IM WhaleTag.exe 2>/dev/null

# 2) 清理上次产物(含隐藏的 .icon-ico / win-unpacked)
find release/build -mindepth 1 -delete

# 3) 打包 —— 关键:离线 nsis-resources + unset ELECTRON_RUN_AS_NODE
unset ELECTRON_RUN_AS_NODE
export ELECTRON_BUILDER_NSIS_RESOURCES_DIR="C:/WhaleTag/tools/nsis-resources-3.4.1"
npm run package:win > package.log 2>&1
```

产物:`release/build/WhaleTag Setup <ver>.exe` + `release/build/win-unpacked/`(免安装版,可直接跑 `WhaleTag.exe`)。

`npm run package:win` 先跑 `npm run build`(`main` + `extensions` + `renderer` → `release/app/dist`);产物随 `dist/**/*` 一起进 `app.asar`,不需要额外配置(见 §5)。

生产环境的[渲染层构建](../.erb/configs/webpack.config.renderer.prod.ts)将至少两个异步视图共用、合计达到 5 KiB 的模块组提取为共享分块，启动入口保持独立。开发和生产 HTML 都使用 `resources/logo-32.png` 作为页面图标。Windows 程序和安装器仍使用 `resources/icon.ico`。统计渲染层总大小时计入 `release/app/dist/renderer/` 的全部文件，首屏脚本则只统计 `index.html` 直接引用的 JS。

## 2. 前置(一次性)

- **nsis-resources 离线**(国内必做):下载 `nsis-resources-3.4.1.7z`(`github.com/electron-userland/electron-builder-binaries`),用系统 7-Zip(或任意 `7za`)解压到 `tools/nsis-resources-3.4.1/`,打包时设 `ELECTRON_BUILDER_NSIS_RESOURCES_DIR` 指向它,绕过 GitHub 下载(electron-builder 源码 `nsisUtil.js` 优先读这个 env)。SHA-512:`Dqd6g+2buwwvoG1Vyf6BHR1b+25QMmPcwZx40atOT57gH27rkjOei1L0JTldxZu4NFoEmW4kJgZ3DlSWVON3+Q==`。
- `node_modules` 完整(`npm install`)。Electron 42.11 的 npm 包可在首次启动时按需下载二进制；若 `node_modules/electron/dist` 缺失，先运行 `node node_modules/electron/install.js`。国内直连 GitHub 下载失败时，可只对这一次命令设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`，完成后用 `node_modules/electron/dist/version` 核对与 `package.json` 一致；不要把其他包的镜像配置当成 Electron 二进制已落盘的证明。
- `nsis-3.0.4.1` 编译器、`winCodeSign` 通常已在 `%LOCALAPPDATA%/electron-builder/Cache` 缓存,不用重下(winCodeSign 缺失时的后果见坑 5/6)。

## 3. 验证打包成功

- exe 大小以实际产物为准(打包日志会打印);PE `MZ` 头 OK(`node -e "console.log(require('fs').readFileSync('...').slice(0,2))"`)。
- 日志收尾有 `building block map`(electron-builder 最后一步)。
- `grep -c "file:///C:/Whale" release/app/dist/main/main.js` = 0(无 import.meta.url 硬编码,见坑 4)。
- **白名单检查**(见 §5):`npx asar list release/build/win-unpacked/resources/app.asar | grep -o 'node_modules/[^/]*' | sort -u` 顶层只剩 §5 表里的运行时白名单包,不应出现 `electron-updater` 或任何嵌套 `node_modules`。白名单改动后除了下面的冒烟,还要对 `app.asar` 里每个运行时包做一次真实 `require`(Electron 42 自带 Node 24.19、`ELECTRON_RUN_AS_NODE=1`,直接给 `app.asar` 路径),因为打包日志不会告诉你少复制了一个文件。
- **扩展 HTML 的 CSP meta 必须带引号**(见坑 8):`grep -o 'Content-Security-Policy content="[^"]*"' release/app/dist/extensions/*/index.html` 每个查看器恰好命中一次,并以 `default-src 'self'` 开头(同一个文件里 viewport 的 `content=` 是另一个属性,别把它算进来)。只要有一个文件里是 `grep -c 'Content-Security-Policy content=default-src'` 大于 0,也就是不带引号的 `content=default-src 'self'; …`,打包版的**全部**扩展查看器 / 编辑器都会停在 "The extension failed to load."。构建脚本写坏即构建失败,这两条检查用于复核产物。
- **扩展产物必须是 production 构建**:`npm run dev` 之后 `release/app/dist/extensions/` 是 development 产物(未压缩、带 `.map`,见 [docs/07 §1](./07-extensions.md))。`npm run build` / `npm run package:win` 会自己重跑 `build:extensions`,但 `npm run test:gui:current` 这类直接用现有 `dist` 的脚本不会;跑它们之前确认 `find release/app/dist/extensions -name '*.map' | wc -l` 为 0,否则测的是另一份代码。
- **启动冒烟(必做)**:真启动一次 `release/build/win-unpacked/WhaleTag.exe`,确认主窗口出现且**没有** "A JavaScript error occurred in the main process" 弹窗——dev/test 在 `NODE_ENV≠production` 下全绿不能证明打包版能启动(mcp-tools 一类的值导入链会把 index-db 守卫这类主进程专属代码打进 main.js,只有打包版启动才暴露)。注意冒烟 shell 必须先清 `ELECTRON_RUN_AS_NODE`(坑 3)——不清的话 exe 退化成纯 Node 秒退 exit 0,看起来"正常退出",实际什么都没测到。
- **主进程自动冒烟**:`node scripts/packaged-smoke.js`(Windows,先完成 `--dir` 打包)用 Playwright 启动现有 `win-unpacked`,隔离 `APPDATA` / `LOCALAPPDATA` 与临时文本 fixture;校验 `isPackaged` / 窗口就绪 / 版本,再显式 fork asar 内真实的 `index-worker.js` 跑全文 build → search → has → shutdown,并检查隔离持久化 JSON。脚本不依赖生产环境测试 IPC,`finally` 关闭 Electron 并清理临时目录。
- **首次启动入口**　实窗测试使用独立的空白配置。GUI 回归先核对首次启动对话框，再通过 `first-run-skip` 退出，验证欢迎页的「添加位置」。拖放、图谱、基准和编辑器冒烟通过 `first-run-add-location` 直接打开添加位置对话框。两处标题相同，定位时区分对话框和页面。
- **真实 GUI 冒烟**:`node scripts/packaged-gui-smoke.js` 在一次性 Electron 主进程里把原生目录选择器的返回值替换为临时 fixture,走真实 Add Location → Browse 进入生产 known-roots / persist / 文件列表链路;真实点击 Copy Path 并由主进程读回剪贴板,Image Viewer 进出 fullscreen,Text Editor 输入、Ctrl+S 并校验磁盘字节;从后台关闭带未保存编辑的文本标签时,确认目标获得焦点、取消后恢复原活动标签且脏标签仍打开。OS 剪贴板不能靠隔离 `APPDATA` 隔离:只在空剪贴板或单独 `text/plain` 时执行 Copy Path(写前快照、结构化 write 恢复、有界 read-back 校验),遇 HTML / RTF 组合、图片、`FileNameW`、`URI` 等不能可靠恢复的格式时跳过该项并继续其余验证(干净 CI 仍执行完整 clipboard 断言)。无生产后门或测试 IPC。
- **可复跑 GUI 回归**:`scripts/packaged-gui-regression.js` 默认对 `release/build/win-unpacked/WhaleTag.exe` 运行(`npm run test:gui`),`npm run test:gui:current` 经 `WHALETAG_GUI_USE_CURRENT_BUILD=1` 对当前 `npm run build` 产物运行、不重新打包。每次运行在独立临时目录中隔离 Windows profile 与 fixture,结束写 `result.json` 并在关键步骤截图。覆盖 cold start、真实 Add Location、六个图标按钮的可访问名、设置页、快捷键搜索与焦点环、三套主题、高级搜索、简体中文 `html lang` 与日期、属性托盘键盘调宽、1024×640 / 720×480 无横向溢出,以及 console warning / error、pageerror、requestfailed、404 为空;与界面结构强绑定的步骤:view-cycle(11 个视角逐个可见且不新增 pageerror,Mapique 瓦片由本地确定性 SVG 代替公网请求)、tab-focus-not-trapped、gallery-arrow-single-step、gallery-selection-scope（从列表带入隐藏项、重复全选、反向连选，实际打标后读取 `wsd.json` 核对目标并切回列表）、extension-open(双击文本文件加载 Text Editor iframe)、rename-no-stale-tab。已接入手动 `packaged-smoke.yml`;是否通过以当次实际运行结果为准,不因脚本存在或接入流程而视为已通过。
- **外部改名验收**　同一回归中的 `external-rename-ownership` 用属性栏打标，在应用外改名并新建同名文件，检查[待核对](./03-tagging.md#改名与标签归属)时的列表与 SQLite 标签查询。取消时核对元数据原件不变，确认后核对新旧两行、查询路径和完整备份字节。
- **高级搜索验收**　`advanced-search-result-limit` 核对 299、300、301、315 条命中的[结果提示](./04-search-index.md#结果范围)、已加载行数与收窄条件后的单项命中。`advanced-search-load-more` 用键盘从第 300 项跨到第 301 项并定位到第 315 项。另在分页中途将末项改名移到首位并重建索引，确认旧页清空且可刷新。视觉巡检另在 720 × 480 简中窗口验证提示和「继续加载」按钮可见，并点击加载到末页。
- **同名文件与窄窗**　`recursive-list-and-search-origins` 在两个项目目录内创建同名文件，核对普通搜索、高级搜索与深度 2 列表的来源、完整路径和单项选择。`recursive-list-width-and-selection` 在 720、1024、1366 px 简中窗口中测量工具条、选区计数、列头与列表内部宽度，核对行高、属性入口及 End / Home 跳转后复用行的来源。
- **智能集合验收**　`smart-collection-pin` 在画廊按名称与扩展名固定「待审图片」，再新增匹配图片、排除项和另一个位置。`smart-collection-restart` 关闭并重新启动 Electron，核对磁盘定义、位置绑定和新命中项。`smart-collection-order-and-pages` 用 308 项检查跨页排序、索引变化、刷新、全选和列表/画廊切换。`smart-collection-reveal-with-draft` 再次重启，核对集合偏好、跨位置定位后的文件行与编辑器草稿。`smart-collection-relink-delete` 移除原位置，核对手动重绑和确认删除前后的文件、文件夹设置。
- **集合打标验收**　`smart-collection-tag-and-retry` 在独立位置创建同名图片和文本，验证同大小、同时间和同标签的替换件被拒。应用关闭后用 Node 内置 SQLite 移除测试索引的标识列并设置过时命中。再次打开集合时断言从 4 条旧命中恢复为 3 条，画廊只处理两张图片。
- **强退与重试**　[回归脚本](../scripts/packaged-gui-regression.js)在专属配置下核对进程关系后仅终止测试主进程。用目录锁阻塞 B，分别在 A 的目录回执发布前、发布后强退。另测只写 A 且在回执发布前强退。验证首次重启未打开集合时 A 已自动确认并更新索引、B 仍待核对，单独 A 时记录清空。再次重启核对结果和元数据字节、标识及时间。另用正常超时制造明确失败，验证重启后的同名替换拦截、原件归位后单项重试、成功后清理、隐藏文本、文件原字节、目录设置及只读重开。
- **回执清理与人工核对**　强退前记录被阻塞的回执临时路径，重启后核对两份专用临时文件以及一份匹配的旧格式回执已移除。保留普通临时文件、无关旧文件、操作编号不匹配的回执和活跃进程的临时文件。测试进程全部退出后，仅在隔离配置写入两条无凭据的旧记录。重新启动、刷新索引，检查旧项仍在，按完整路径逐项复核，分别重启验证只剩另一项和全部完成。对比操作前后的文件与标签，确认没有写入。
- **临时回执维护**　`receipt-temp-maintenance` 在隔离配置中检查无法绑定的旧回执及超过 32 MiB 的专用回执。检查取消、确认前内容被替换时拒绝操作，以及隔离、重启、原位还原后的文件标识、内容和修改时间。保护活跃及异常文件，不调用真实回收站。跨重启的模拟样本使用预先核实不存在的进程号，避免旧进程号复用影响检查。活跃样本使用测试驱动进程号，强退清理仍检查真实写入进程留下的文件。在隔离和还原各自建立第二条硬链接后共四次终止专属测试进程。有完整意图时验证两种方向均在打开设置前恢复，再次重启无重复操作。另模拟缺少意图与损坏意图，验证合并显示、取消、人工选择、损坏记录保留和再次启动结果。
- **Windows 真实回收站验收**　生产构建完成后，在交互式 Windows 桌面运行 `node scripts/receipt-recycle-smoke.cjs --confirm-real-bin`。该[手动脚本](../scripts/receipt-recycle-smoke.cjs)仅使用本机固定 NTFS 卷上的新临时配置及两份合成数据，不接受路径参数。应用通过实际 IPC 隔离临时回执并移入回收站，保留空隔离目录。脚本按唯一随机文件名及原始目录定位本次测试项，核实文件标识、大小、修改时间与摘要后单项还原。重启再用应用恢复到原位置，检查正式回执及原件。遇到核对失败时停止，保留临时配置供检查。此脚本不进入 `npm test` 或常规实窗回归。
- **图片预览缩放**　`image-lightbox-open` 在图片上发送真实滚轮事件，核对 115% 与 100% 的显示和图像尺寸，再放大后检查第一次 Esc 还原、第二次 Esc 关闭。
- **拖放落点验收**:`scripts/packaged-gui-drop-check.js`(`npm run test:gui:drop`)对当前 `npm run build` 产物运行,隔离 profile 与一次性夹具的做法与 GUI 回归相同:用带真实文件路径的拖放事件(CDP `Input.dispatchDragEvent`,经 preload 的 `webUtils` 与主进程的真实复制)把文件拖到看板列、甘特收件箱、列表空白处,每一步在主进程里数 `fs:importExternal` 的调用次数,再核对磁盘落盘与 `.whale` 侧车里的标签(每次拖放只导入一次。把 `alpha.txt` 拖到进行中时，将 `not-started` 替换为 `in-progress`，保留 `client` 标签和原始描述),并检查全部失败 / 部分成功 / 成功三种通知条;夹具是三个普通文本文件和一个被另一个进程占住的 `locked.txt`。`npm run test:gui:drop:explorer` 另加一步,由 [packaged-gui-drop-explorer.ps1](../scripts/packaged-gui-drop-explorer.ps1) 从 Windows 资源管理器发出真实的鼠标拖动(OLE 拖放),注入被拒或用户一直在操作鼠标键盘时记为跳过、不算失败。默认模式已接入手动 `packaged-smoke.yml`;产物在 `artifacts/drop-check-*`。
- **全界面视觉巡检**:`npm run test:visual` 对当前 `npm run build` 的 production build 运行完整 GUI 回归,并额外逐一截取 List / Grid / Gallery / Board / Matrix / Gantt / Calendar / Mapique / Tag cloud / Folder visualization / Knowledge graph 十一个界面与十一个设置分区;`npm run test:visual:packaged` 改为检查默认 `win-unpacked` 包。两者都要求对应产物已存在,不会隐式重新 build / package;每次创建独立的 `artifacts/visual-audit-*`(全分辨率 PNG、`result.json` 和可离线打开的 `index.html`,按视角 / 设置分区 / 回归检查点分组并列出累计 console 错误计数)。截图前等待 webfont 与两次 paint 并禁用 CSS 动画;Mapique 激活期间仅把 HTTP(S) image 请求替换为本地确定性 SVG,因此不证明公网 / 自定义瓦片服务可用;最小隔离 fixture 只覆盖真实容器、控件及空态 / 少量文件,不是 populated-data 矩阵;报告没有像素基线或自动「看起来正常」判定,由人或 agent 逐张审查。手动 `packaged-smoke.yml` 成功时只上传 PNG、`index.html`、`result.json` 为 `visual-inspection-report`。
- **Draw.io 资源与运行冒烟**:`node scripts/packaged-drawio-smoke.js` 走同样的隔离与真实 Add Location 链路,打开最小 `.drawio`:确认内层 webapp 的 viewer / base / lightbox URL 都是非空的扩展协议同源地址,以不执行的 `<link rel="preload" as="script">` 验证懒加载的 `js/viewer-static.min.js` 可加载,由主进程真实请求 Lightbox 目录文档,再做 `mxCellEditor` 图形 label 编辑、点击宿主 toolbar 的真实 Save 按钮,由 Node 轮询磁盘 XML 确认 label 已改且 mtime 严格前进。构建侧:扩展构建的 `shouldCopyDrawioAsset` 只排除可证明未使用的 `drawio-offline/node_modules`、source map、独立 `viewer.min.js` 和孤儿 workbox,`app.min.js` 实际引用的 `viewer-static.min.js`、math、stencils / templates 与 ElectronApp 均保留;构建同时 patch 复制后的 `index.html` 与 `js/PreConfig.js`(后者会把 viewer / base 重置为 `null`,patch 后固定到本地 viewer / base / lightbox,防止运行时回退公网 CDN);扩展协议只对 `drawio-editor/drawio-assets` 精确根路径映射 `index.html`。上游 `drawio-offline` 本身不提供 `embed-static.min.js` / `embed.js`,HTML-embed 仍是有明确边界的上游能力缺口。总 watchdog 为 300 秒,超时错误带当前阶段。
- **Excalidraw / Mermaid 运行冒烟**:`node scripts/packaged-excalidraw-smoke.js` 同样只替换原生目录选择结果,走真实 Add Location 与 Excalidraw UI:读取 canvas 实际像素确认 fixture 非空(覆盖首份 fileContent 经 `initialData` 恢复的路径,不抢在 `initializeScene` 前 `updateScene`);双击进入绑定文本编辑,宿主标签 dirty 后点击 Save,磁盘读回后确认恢复 clean;再从 extra-tools 打开 Mermaid to Excalidraw(只在这个隔离 iframe origin 的编辑器 localStorage 预置最小 `flowchart TD`),等 lazy preview 出现真实非空像素且无 conversion error,以 Ctrl+Enter 执行 Insert 后二次 Save,校验磁盘文本、元素与 mtime。全程收集 console error / pageerror / requestfailed / 404(已知的 Excalidraw 字体 CSP 降级单独归类计数),诊断写入 `artifacts/packaged-excalidraw-smoke-*/diagnostics.json`;没有生产测试后门,300 秒 watchdog。
- **CI 门禁**:`.github/workflows/ci.yml` 在 Windows / Node 22 上跑 `npm ci` → `npx electron-rebuild -f -o better-sqlite3`(npm 装的是纯 Node ABI 的预编译包,见 [docs/09 §4](./09-known-issues.md))→ `npm run lint` → `npm test`(`pretest` 先跑 type-check)→ `npm run build`(全部 bundle 都编译,坏掉的 webpack 配置在 PR 上就会暴露);超时 35 分钟(测试运行器上限 30 分钟)。`.github/workflows/packaged-smoke.yml` 仅手动触发,执行 fresh unpacked 构建、主进程/全文 worker、真实 GUI、Draw.io、Excalidraw/Mermaid 冒烟,以及可复跑 GUI 回归与全界面视觉巡检,避免每个 PR 都付打包成本；任一步失败时上传 `artifacts/**` 诊断并保留 7 天。工作流本身是否已在 GitHub 跑通仍以 Actions 记录为准,本地通过不等于远端通过。
- **冒烟脚本与界面同步**:这些脚本按可访问名 / testid 定位控件,界面重构后必须跟着改,否则下一个运行的人会把"脚本过期"误当成"打包坏了"。当前定位方式:主题选择是 tile 单选组(`selectTheme`,不是 `Theme` 下拉框)、对话框标题是带样式的 `span` 而非 heading(用 `#settings-dialog-title` 断言文案)、Excalidraw 字体的 CSP 提示按消息形状匹配(不写死 `font-src` 源列表)。
- **基准 CLI**:`scripts/bench-performance.js`、`scripts/bench-fulltext-phases.js`、`scripts/bench-fulltext-batches.js` 只接受已知参数,未知参数、`--output` 缺值或非法 `--rounds` 会在创建 fixture 前失败;phase / batch 导出 `runCli(argv)` 供测试覆盖真实参数解析与失败报告链。报告带 `generatedAt` 与 `completedAt`,测量或清理失败也写同一份报告(`error` / `cleanupError` / `tempRootRemoved`)并以退出码 1 结束,不把失败 JSON 当成功 stdout。
- **本机冒烟结果的边界**:四类冒烟在 `npm run package:win -- --dir` 产物上跑通的结果只对应当次本机构建与隔离 profile,不代表 GitHub Actions 或 fresh 最终安装包已通过;本机剪贴板已有 `text/plain` + `text/html` 组合时 GUI 冒烟按安全策略跳过 Copy Path 且不触碰原数据(干净 CI 仍执行该项);NSIS 安装包本身未覆盖。

## 4. 排坑(按踩坑顺序)

### 坑 1:打包卡在 "downloading nsis-resources-3.4.1"
- **症状**:electron-builder 卡在从 GitHub 下载 nsis-resources,最终超时失败。**根因**:国内访问 GitHub 慢/失败。
- **修法**:见前置 §2,用 `ELECTRON_BUILDER_NSIS_RESOURCES_DIR` 离线方案。

### 坑 2:EBUSY "resource busy or locked" unlink app.asar
- **症状**:`find` 删 app.asar,或 electron-builder 复制时报 `EBUSY`。
- **根因**:之前跑过的 `WhaleTag.exe`(或 dev 模式、或诊断时手动跑的 win-unpacked/WhaleTag.exe)进程残留,锁着 app.asar。
- **修法**:打包前 `taskkill //F //IM WhaleTag.exe` + `find release/build -mindepth 1 -delete`。

### 坑 3:@electron/rebuild 异常 / ELECTRON_RUN_AS_NODE
- **症状**:native 依赖(better-sqlite3 / sharp / @napi-rs)rebuild 失败,或 electron 子进程行为异常。
- **根因**:shell 里残留 `ELECTRON_RUN_AS_NODE=1`(跑过 Electron 测试后常见,见 [docs/09 §1](./09-known-issues.md))会让 electron 退化为纯 Node 解释器。
- **修法**:打包命令前 `unset ELECTRON_RUN_AS_NODE`。

### 坑 4:别机主进程崩 "ReferenceError: DOMMatrix is not defined"
- **症状**:打包版在别的电脑启动即弹错误对话框,开发机正常。
- **根因**:`.erb/configs/webpack.config.main.{dev,prod}.ts` 的 externals 用对象式 `'pdfjs-dist': 'commonjs pdfjs-dist'`,**只匹配裸名,不匹配子路径** `pdfjs-dist/legacy/build/pdf.mjs`(`thumbnail.ts` / `fulltext.ts` 用的)。子路径被 webpack 打进 bundle,`import.meta.url` 被硬编码成构建机绝对路径 `file:///C:/Whale/...`,别机不存在 → pdfjs 的 DOMMatrix polyfill 找不到 `@napi-rs/canvas` → 主进程顶层用 `DOMMatrix` 即崩。
- **修法**:externals 改数组 + 函数匹配子路径,让 pdfjs 运行时从 node_modules 加载(`import.meta.url` 是真实路径):
  ```js
  externals: [ { /* 原对象 */ }, ({ request }, cb) => {
    if (/^pdfjs-dist(\/|$)/.test(request)) return cb(null, `commonjs ${request}`);
    cb();
  } ]
  ```
  验证:`node -e "require('pdfjs-dist/legacy/build/pdf.mjs')"` 在 Electron 42(内置 Node 24.19)可行。

### 坑 5/6:任务栏显示 Electron 默认图标 / rcedit 下载 winCodeSign 卡 GitHub(✅ 已解决)
- **根因**:rcedit(app-builder 的 `pkg/rcedit`)需要 `winCodeSign` 包,从 GitHub 下载,国内卡(`Get https://github.com/.../winCodeSign-2.6.0.7z: ... wsarecv: ... timeout` → `ERR_ELECTRON_BUILDER_CANNOT_EXECUTE`);把 `win.signAndEditExecutable` 设 `false` 可绕开 rcedit,代价是 exe 保留 Electron 默认图标(任务栏/Alt+Tab 不显示蓝色 W)。
- **现状**:`winCodeSign-2.6.0` 离线缓存在 `%LOCALAPPDATA%/electron-builder/Cache/winCodeSign/winCodeSign-2.6.0/`,`resources/builder.json` 不带 `signAndEditExecutable: false`(默认 `true`)→ rcedit 把 `resources/icon.ico`(蓝色 W,多分辨率)嵌进 exe;从打包后的 `win-unpacked/WhaleTag.exe` 抽出的图标 MD5 与 Electron 默认图标不同 → 自定义 W 已嵌入。
- **迁移注意**:换机器/清缓存后需重新落 `winCodeSign-2.6.0`(下载 `winCodeSign-2.6.0.7z` 解压到上述 Cache 目录);否则 `signAndEditExecutable:true` 会在 editResources 卡 GitHub,或临时回退 `false`(图标退回默认)。

### 坑 7:latest.yml 的 url 与产物文件名不一致(连字符 vs 空格)
- **症状**:自动更新按 latest.yml 的 `url: WhaleTag-Setup-0.5.1.exe` 找文件,而 NSIS 实际产物是 `WhaleTag Setup 0.5.1.exe`(空格名)——三件套原样上传的话 electron-updater 下载 404。
- **根因**:electron-builder 写 latest.yml 时按 artifactName 模板把空格规范化成连字符,NSIS 输出文件却保留空格。
- **修法**:发布前把 exe 与 `.exe.blockmap` 重命名成 yml 里 `url` 的名字再一起上传(yml 里的 sha512/size 描述内容,重命名不影响校验);别反向改 yml 去迁就空格名。

### 坑 8:打包版所有扩展查看器停在 "The extension failed to load."(CSP meta 丢了属性引号)
- **症状**:主界面一切正常,但双击任何文件,Text Editor / Image Viewer / Draw.io 等都显示 "The extension failed to load."。`npm run test:gui` 在 extension-open 一步超时,`result.json` 的 `requestFailed` 里该扩展的 `extension-api.js` / `bundle.js` / `styles.css` 都是 `errorText: "csp"`,`extensionConsole` 报 `violates the following Content Security Policy directive: "default-src "`——一条没有任何来源的 default-src。`npm run build`、`npm test` 与 CI 全绿:它们都不加载扩展文档。
- **根因**:扩展 HTML 分两步生成——webpack 先按模板输出 `index.html`(`content="__WHALE_CSP__"`),`scripts/build-extensions.js` 再把占位符替换成策略串。webpack 5.113.0 会重新序列化模板并去掉它认为不必要的属性引号,占位符变成无引号的 `content=__WHALE_CSP__`;带空格的策略串被文本替换进去后,HTML 解析器在第一个空格处截断属性值,meta CSP 就只剩 `default-src`,扩展自己的脚本、样式和 API 全被拦掉。dev 模式同样受影响(走同一个 `build:extensions`)。渲染层外壳不受影响:EJS 在序列化之前就代入完整策略,值里有空格,引号被保留。
- **修法**:`scripts/build-extensions.js` 的 `injectMetaCsp(html, placeholder, metaCsp)` 改写整个 `content` 属性并统一输出双引号形式,不依赖 webpack 给占位符加不加引号;占位符必须恰好作为 `content` 的值出现一次、策略不得含双引号、写回后必须能原样读出,否则构建失败。`scripts/build-extensions.test.ts` 的 "extension CSP meta injection" 用无引号 / 双引号 / 单引号三种输入钉住这一点。
- **教训**:`npm run build` 成功不代表扩展能加载。升级 webpack 或任何会重新序列化 HTML 的依赖之后,必须跑一次 `npm run test:gui`:extension-open 是唯一会在真实打包版里加载扩展文档的门禁。

## 5. `files` 白名单与语言包

- **目录属性加速**由 [构建脚本](../scripts/build-directory-native.cjs) 在 Windows 的 `build:main` 和 `build:main:dev` 之后编译。使用项目的 `node-gyp`、本地 Visual C++ 工具链和 `~/.electron-gyp/<Electron 版本>` 的头文件与导入库，不另行下载。产物 `dist/main/directory_attributes.node` 经 `asarUnpack` 解包，桌面目录工作线程按需加载。缺少编译环境会显示提示，应用仍可走通用属性读取。

- **背景**:electron-builder 默认把根 `package.json` 的整棵生产依赖树打进 `app.asar`(约 500MB:echarts / @mui / @excalidraw / codemirror 等与 webpack bundle 重复,mermaid 链只服务一个懒加载功能),而渲染层与扩展 bundle 运行时根本不读 node_modules。
- **现状**:`resources/builder.json` 的 `files` 先 `!**/node_modules/**/*` 整体排除,再按**文件**放回运行时真正会加载的那部分(`!**/*.map` 同时把 source map 全部挡在 asar 外)。main webpack externals(`.erb/configs/webpack.config.main.{dev,prod}.ts`)与 `lazy-native.ts` 的 createRequire 清单是唯一依据;`electron-updater` 已由 webpack 打进 `main.js`(本仓库不依赖 electron-log / d3-dsv / ajv),asar 里不留副本。

  | 包 | 放回内容 | 运行时谁在用 |
  |---|---|---|
  | `better-sqlite3` | `package.json`、`LICENSE`、`lib/**`、`build/Release/*.node` | `index-db.ts` 直接 `import`(主进程与 `index-worker.js`);`deps/`(SQLite C 源码,~10MB)与 `src/` 不带 |
  | `bindings`、`file-uri-to-path` | 入口脚本 + 许可证 | better-sqlite3 12 仍用 `require('bindings')` 定位 `.node` |
  | `pdfjs-dist` | `legacy/build/pdf.mjs`、`legacy/build/pdf.worker.mjs`、`cmaps/**`、`standard_fonts/**`、`wasm/**`、`iccs/**` | 缩略图与全文抽取(`thumb-render.ts` / `fulltext.ts` 设 `cMapUrl` / `standardFontDataUrl` / `wasmUrl`);非 legacy `build/`、`web/`、`image_decoders/`(已编进 worker)、source map、`types/` 都不带 |
  | `sharp`、`@img` | sharp 的 `dist/**`、`lib/**`、`src/**`;`@img/**/*` 整体 | `lazy-native.ts`;`@img/sharp-win32-x64` 是原生二进制 |
  | `@napi-rs` | `@napi-rs/**/*` 整体 | 字体缩略图与 pdfjs 的 DOMMatrix polyfill;原生二进制 |
  | `ffmpeg-static` | `index.js`、`ffmpeg.exe`(及非 Windows 的 `ffmpeg`)与许可证 | 视频缩略图抽帧;`install.js` 与其嵌套依赖不带 |
  | `exifr` | `dist/full.umd.js` | EXIF 读取;umd 包自包含 |
  | `jschardet` | `index.js` + `src/**` | `index.js` 只是 `require('./src')`;`dist/` 不带 |
  | `iconv-lite`、`safer-buffer` | `lib/**`、`encodings/**`、入口脚本 | 旧编码文本解码(`text-decode.ts`) |
  | `semver`、`detect-libc` | 入口脚本 + `lib/**`、`classes/**` 等 | sharp 的运行时依赖 |

  列表**末尾**的 `!**/node_modules/*/node_modules/**` 兜底排除一切嵌套 `node_modules`(electron-builder 按顺序求值,后出现的排除项优先):顶层 `node_modules` 只剩上表条目。
- **扩展构建的暂存目录**:[scripts/build-extensions.js](../scripts/build-extensions.js) 先把整棵树编译进 `dist/.extensions-build-<pid>-*/staging` 再 rename 进 `dist/extensions`(见 [docs/07 §1](./07-extensions.md)),正常情况下构建结束即删(回滚失败的构建会留着 `old/`,到下一次成功发布之后才清掉);`files` 里紧跟 `dist/**/*` 的 `!dist/.extensions-build-*/**` 兜住「打包时恰有一次构建在跑」的半成品。
- **`electronLanguages`**:`builder.json` 顶层 `electronLanguages: ["en-US", "zh-CN", "zh-TW", "ja", "ko"]` 与应用 i18n 的 5 种语言一致,只保留这 5 个 `.pak`(47.2MB → 3.1MB)。应用界面文案走 renderer `locales/*.json`,不受影响;`.pak` 只管 Chromium 自带文案(右键菜单、滚动条提示等)。
- **维护规则**:main webpack externals 与 `lazy-native.ts` createRequire 清单里的每个包都必须出现在白名单;native 包的传递依赖(bindings / file-uri-to-path / detect-libc / semver / safer-buffer)也要带上。新增外部包时先 `grep -r "require('<pkg>" release/app/dist/main/` 确认运行时真的会加载,再进白名单,并按 §3 冒烟 + 对 asar 做真实 `require`。
- **原生模块 rebuild**:`npm run package:win` 打包前会让 `@electron/rebuild` 处理原生依赖;对 better-sqlite3 这类 prebuild-install 模块它**每次**都重新下载并解压 Electron ABI 的预编译包,不认已经正确的 `.node`。所以打包前先关掉所有 WhaleTag / 开发版 Electron 实例(含 `npm run dev`、跑测试的实例),否则 `better_sqlite3.node` 被占用会报 `EPERM: operation not permitted, unlink …`。`scripts/check-native-abi.cjs` 已通过而本机确有进程占着文件时,可临时用 `npx electron-builder --win --x64 --config resources/builder.json '-c.npmRebuild=false'` 跳过(PowerShell 下该参数必须加引号)。
- **压缩**:NSIS 负载是一个 7z solid 包,electron-builder 默认就用最高档 `-mx=9`;再写 `"compression": "maximum"` 不会更小。
- **效果**:文件级白名单 + 5 语言后,安装包 265.2MB → 182.6MB(`app.asar` 496.8MB / 59,928 文件 → 132.2MB / 4,003 文件),功能与界面无变化。剩余体积主要是 Electron 本体(压缩后约 80MB)、drawio 资源(约 24MB)、`ffmpeg.exe`(约 19MB)、Excalidraw 字体(12.5MB,运行时按 unicode-range 子集从本地按需加载)与 `@napi-rs/canvas` / sharp 原生模块;再往下减都要改产品能力或依赖,取舍记在 [docs/19](./19-code-audit.md) 的取舍表。

## 6. 关键文件

| 文件 | 作用 |
|---|---|
| `resources/builder.json` | electron-builder 配置(icon / asarUnpack / 文件级 `files` 白名单 / `electronLanguages` / win.target) |
| `.erb/configs/webpack.config.main.{dev,prod}.ts` | main bundle webpack(externals,与 files 白名单联动,见 §5) |
| `scripts/build-extensions.js` | 扩展独立构建;整棵树经 `dist/.extensions-build-<pid>-*` 暂存目录原子替换 live 树,`--dev` 出 development 构建、`--watch` 盯 `src/extensions/`;manifest 占位符未命中会立即抛错,drawio 只剔除经 copy-filter 与真实冒烟核对的未使用资源;传给 webpack 的配置路径带引号,检出目录含空格也能构建 |
| `scripts/packaged-smoke.js` | 隔离用户数据的 win-unpacked 启动 + 真实全文 worker 冒烟 |
| `scripts/packaged-gui-smoke.js` | 真实 Add Location、Copy Path、Image Viewer fullscreen 与 Text Editor 保存冒烟 |
| `scripts/packaged-gui-regression.js` | 默认 win-unpacked / 当前 production build 的可复跑 GUI 可访问性、布局与全视角回归；`WHALETAG_GUI_VISUAL_AUDIT=1` 时增加全视角/设置分区截图与 HTML 索引 |
| `scripts/packaged-gui-drop-check.js` / `packaged-gui-drop-explorer.ps1` | 带真实文件路径的拖放落点验收(每个落点数主进程的导入次数、核对磁盘与侧车标签、通知条文案);`--explorer` 时另加一步从 Windows 资源管理器出发的真实鼠标拖动 |
| `scripts/visual-audit-report.cjs` / `visual-audit-report.test.ts` | 无新增依赖的离线视觉报告渲染器（HTML 转义、分组图片索引、步骤/诊断汇总）及共置单元测试 |
| `scripts/packaged-drawio-smoke.js` | 真实 Draw.io init/render/label edit、宿主 Save 与磁盘新 label 读回冒烟 |
| `scripts/packaged-excalidraw-smoke.js` | 真实 Excalidraw canvas/edit/Save 与 Mermaid lazy preview/Insert/二次磁盘读回冒烟 |
| `.github/workflows/ci.yml` / `packaged-smoke.yml` | Windows 三件套 + 完整 `build` 门禁(含 better-sqlite3 rebuild,35 分钟超时)/ 手动 fresh unpacked 构建、四类冒烟、可复跑 GUI 回归、拖放落点检查与全界面视觉巡检。`ci.yml` 带 `concurrency`(同一 PR / 分支的新推送取消旧的一跑)和一个**只报告不拦截**的 `runtime-audit` 作业(ubuntu,`npm run audit` = `npm audit --omit=dev`) |
| `tools/nsis-resources-3.4.1/` | 离线 nsis-resources(由 `nsis-resources-3.4.1.7z` 解压;`tools/` 整体不入库,见 §2) |

## 7. Electron 大版本升级清单(42 → 45 评估,2026-12-06)

当前 pin `electron@42.11.18`;45.x 只做过**静态**评估(逐条对照 Electron 官方 breaking changes 与本仓库代码),未实际升级:换 Electron 大版本必须重新 `npx electron-rebuild -f -o better-sqlite3`(ABI 变了)并跑完 §3 的打包冒烟,而 `npm test` 全部在 Electron 内运行——新二进制或对应的 better-sqlite3 预编译包没就位时整套门禁都会失败。所以升级要单独做一次,在网络与打包验证都可用的环境里完成。

| Electron 变更 | 本仓库 | 处理 |
|---|---|---|
| 45:沙箱 preload 不再有 `events` / `timers` / `url` shim 与 `Buffer` / `setImmediate` 全局 | `src/main/preload.ts` 都不使用 | 无 |
| 45:`ipcRenderer` / preload 的 `process` 改用原生 EventEmitter | 只用 `on` / `once` / `off` / `invoke` / `send` | 无 |
| 45:子 frame 创建的 Worker 需 `nodeIntegrationInSubFrames` 才有 Node 集成 | 未开启任何 nodeIntegration | 无 |
| 45:ASAR 内文件的 fd 只能经 `fs` 使用,写模式打开报 `EACCES` | 运行时只读 asar 内的文件 | 无 |
| 45:`contentTracing` 改 Perfetto 格式、`enableHeapProfiling()` 删除 | 未使用 | 无 |
| 45:`safeStorage.isEncryptionAvailable()` / `encryptString()` / `decryptString()` **弃用,46 删除** | [mcp-config.ts](../src/main/mcp/mcp-config.ts) 的 `electronCipher`(MCP bearer token 加密)用的是这三个同步方法 | **升到 46 之前的必做项**:改成 `isAsyncEncryptionAvailable()` / `encryptStringAsync()` / `decryptStringAsync()`(42.11.18 的类型声明里已有这三个方法;旧密文可被异步方法解密)。`TokenCipher` 与首次 `loadMcpConfig()` 因此要变 async,调用方在 `mcp-server.ts` / `mcp-tools.ts` 与 `mcp-config.test.ts` / `mcp-http.test.ts` |
| 44:Windows ia32 / Linux armv7l 不再发布 | 只打 x64 / AppImage | 无 |
| 44:macOS 12 不再支持(需 macOS 13+) | mac 尚未正式发布([docs/16](./16-cross-platform.md)) | 文档 |
| 44:`clipboard` 模块重构(`readText` / `writeText` / `has` 返回 Promise,`readHTML` / `writeHTML` / `readBuffer` 等删除),渲染进程不可用 | `src/main` 未使用 `clipboard` | 无 |

届时的步骤:① `npm install --save-exact electron@45.x`(二进制下载见 §2 的镜像说明)② `npx electron-rebuild -f -o better-sqlite3`(没有对应 ABI 的预编译包时需要本机 C++ 工具链)③ 先完成上表的 safeStorage 迁移 ④ `npm run check` + `npm run build` ⑤ §3 的打包冒烟 ⑥ 同批核对 `electron-builder` / `electron-updater` 的兼容版本。
