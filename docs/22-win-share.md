← 返回 [plan.md](../plan.md)

# 22. Windows 文件夹共享

> WhaleTag 不自带 HTTP 服务,而是直接驱动 Windows 自己的 SMB 共享——想共享几个文件夹都行,每个有自己的共享名和访问地址;所有共享共用一份用户名单,每个用户是一个 Windows 账户加密码。局域网里的其他设备用资源管理器的 `\\计算机名\共享名` 访问,与 Windows「属性 › 共享」做出来的是同一种共享。
>
> 两端都装了 WhaleTag 时,共享的文件夹还能以**位置**的形式出现在对方的应用里:对方用「添加网络位置」发现并连上共享(§6.3),两边各有自己的**共享看板**——界面上的「工作台」视图(§6.2)。

## 1. 一句话与动机

用户要的是「把几个文件夹按 Windows 系统的配置共享出去,并决定谁能打开哪个」。这些 Windows 本来就会做,WhaleTag 只提供界面与一次性应用,不维护第二套文件服务。界面分两处:

| 在哪 | 管什么 |
|---|---|
| **设置 › 文件夹共享**(§6.1) | **共享文件夹**:加 / 删,每个一个共享名,各自显示访问地址。**共享用户**:一份名单——加用户(用户名 + 密码)、改密码、删用户、复制登录信息 |
| **共享文件夹的工作台**(§6.2) | 这个共享文件夹的**访问表**:名单里的谁能打开它、只读还是可读写;改完点一次「应用」 |

名单只有一份,因为 Windows 账户是整台电脑一份。由此得到几条必然结果:新加的用户默认进不了任何共享,要到工作台里加进去;在设置里删用户就是删他的 Windows 账户,他会失去所有共享的访问;改密码对所有共享生效;只想收回某一个文件夹的访问,在那个文件夹的工作台里把他移出,不要删用户。

## 2. 模块地图

| 文件 | 职责 |
|---|---|
| [src/shared/win-share-types.ts](../src/shared/win-share-types.ts) | 契约:`WinShareConfig`(意图态:共享用户名单 `users` + 共享文件夹列表 `shares`,每个共享带自己的访问表;可选的 `keepAwake` 是「保持电脑不休眠」开关,§3.7)、`WinShareApplyRequest`(三种请求,§3.2)/ `WinShareApplyResult`、`WinShareStatus` 快照、`ShareBoard` |
| [src/shared/win-share-rules.ts](../src/shared/win-share-rules.ts) | 纯校验(§4):共享名 / 账户名的合法字符与长度、保留名、`suggestShareName(folderPath)`;渲染层即时提示与主进程权威校验**共用同一份函数** |
| [src/main/win-share/config.ts](../src/main/win-share/config.ts) | 意图态 `<userData>/win-share.json`(原子 tmp+rename,`0600`);只存用户名、共享文件夹、共享名与每个共享的访问表(用户名 + 权限),**不存密码**;读入时规范化,并把旧版的单共享布局迁移成新布局(§4);`keepAwake` 只有为 true 时才随配置写出,关掉即从文件里消失 |
| [src/main/win-share/keep-awake.ts](../src/main/win-share/keep-awake.ts) | 「保持电脑不休眠」开关在主进程的那一半:`powerSaveBlocker.start('prevent-app-suspension')` 的启停(只挡系统自己进入睡眠,不挡屏幕关闭,不改 Windows 电源计划;§3.7) |
| [src/main/win-share/scripts.ts](../src/main/win-share/scripts.ts) | Windows PowerShell 5.1 脚本源码(`String.raw`,只含 ASCII):`STATUS_SCRIPT` 只读、`APPLY_SCRIPT` 提权执行、`ELEVATE_SCRIPT` UAC 启动器、`LIST_SHARES_SCRIPT` 列出别的计算机的共享、`CONNECT_SCRIPT` 用账号密码连接共享(§5),以及拼进 `APPLY_SCRIPT` 的 `NAME_RULES_SCRIPT`(§4 名称规则的 PowerShell 一份) |
| [src/main/win-share/run.ts](../src/main/win-share/run.ts) | 在私有临时目录里落 `input.json` + 脚本,启动 `powershell.exe`,读回 `result.json`,`finally` 里整目录删除(输入里有密码,不能留;§3.2);以及不提权脚本共用的常驻 PowerShell 会话(§3.6:`SESSION_HOST_SCRIPT` 逐行读脚本路径并用 `&` 运行,空闲 2 分钟自己结束) |
| [src/main/win-share/share.ts](../src/main/win-share/share.ts) | `parseApplyRequest`(不可信载荷的校验矩阵)、`getWinShareStatus`、`applyWinShare`(三种请求,`withLock` 串行,含同步 `.whale/wss.json`;不可共享目录的判定问 [allowed-roots.ts](../src/main/allowed-roots.ts) 的 `isProtectedDir` / `containsProtectedDir` / `systemRootAtOrBelow`)、`setWinShareKeepAwake`(不休眠开关,§3.7)、`describeShareLocation` / `getShareBoard`(看板数据),以及留言通道共用的位置定位 `assertLocationPath` / `reachableLocationPath`(配置过位置的词法闸) |
| [src/main/win-share/board.ts](../src/main/win-share/board.ts) | 共享说明文件 `<文件夹>/.whale/wss.json` 的读 / 写 / 删,`classifyShareLocation`(位置与共享的关系:本机共享优先于文件夹自带的说明)、`shareRoleOf`(读说明 + 判定,`share:describeLocation` / `share:getBoard` / 留言通道共用的唯一入口)、`relatedShares`(与一个位置相关的共享,看板按它出卡片),`probeFolderWritable`(只读共享的判定,结果经 `rememberedWritable` 复用一分钟) |
| [src/main/win-share/network.ts](../src/main/win-share/network.ts) | 局域网里开着 SMB 端口的计算机的发现(纯 TCP 探测 445 端口 + 反向解析名字)、`listRemoteShares`、`connectShare` |
| [src/main/ipc/win-share.ts](../src/main/ipc/win-share.ts) | `share:*` 的 13 个 handler:`share:getStatus` / `share:apply` / `share:setKeepAwake` / `share:describeLocation` / `share:getBoard` / `share:discoverHosts` / `share:listRemoteShares` / `share:connectShare`,以及留言的 `share:getMessages` / `share:postMessage` / `share:readMessages` / `share:deleteMessage` / `share:setMessageIdentity`(§8) |
| [src/renderer/components/WinShareSection.tsx](../src/renderer/components/WinShareSection.tsx) | 设置 › 文件夹共享面板的外壳与编排(内部模块见下一行):共享文件夹与共享用户两块,草稿编辑 + Apply;底下的「保持电脑不休眠」开关(§3.7)即时生效,不走 Apply |
| [src/renderer/components/win-share-settings/](../src/renderer/components/win-share-settings/) | 文件夹共享面板的内部,按职责分开:`draft.ts`(草稿模型:带稳定 key 的行、文件夹的规范化键、与线上配置的逐项比较、名称查重与校验、`buildApplyRequest`)、`text.ts`(问题文案、Apply 旁的状态行、按位置命名的文件夹标签、共享地址)、`useCopyFeedback.ts`(每个按钮各计时的「已复制」反馈)、`useWinShareDraft.ts`(读取快照、草稿增删改、Apply、不休眠开关、错误行)、`ShareFoldersGroup.tsx`(共享文件夹列表与添加表单)、`ShareUsersGroup.tsx`(共享用户列表、添加与改密码表单)、`RemoveUserDialog.tsx`(移除还能打开文件夹的用户前的确认) |
| [src/renderer/hooks/useShareRole.ts](../src/renderer/hooks/useShareRole.ts) | 当前位置与共享有没有关系(本机共享的、或别人的共享);监听 `SHARE_CHANGED_EVENT` 重新询问 |
| [src/renderer/hooks/useShareParticipants.ts](../src/renderer/hooks/useShareParticipants.ts) | 侧边栏「共享用户」芯片用的名单:位置参与共享时取一次 `getShareMessages().participants`,共享变化时重问 |
| [src/renderer/components/ShareUserChips.tsx](../src/renderer/components/ShareUserChips.tsx) | 侧边栏智能标签下的共享用户芯片(`@用户名`,可拖) |
| [src/renderer/components/ShareBoard.tsx](../src/renderer/components/ShareBoard.tsx) | 主区域「工作台」视图里的共享看板页:共享者一侧一个共享文件夹一张卡(访问表、「+」挑人、Apply),使用者一侧是信息卡;入口是文件列表头部的视图切换器([ViewSwitcher](../src/renderer/components/file-list-header/ViewSwitcher.tsx))里多出的一项 |
| [src/renderer/components/AddNetworkLocationDialog.tsx](../src/renderer/components/AddNetworkLocationDialog.tsx) | 「添加网络位置」:发现计算机 → 列出共享 → 用账号密码连接 → 加为位置 |
| [src/renderer/domain/share-network.ts](../src/renderer/domain/share-network.ts) | 纯渲染层域逻辑:`\\计算机\共享` 地址拼装与解析、主机排序、Windows 错误码到提示的分类;窗口事件 `SHARE_CHANGED_EVENT` 的名字也在这里 |
| [src/main/win-share/messages.ts](../src/main/win-share/messages.ts) | 留言:位置重新定位并确认它参与共享、`.whale\messages\` 下逐文件的读写与校验、删除权限、本机的留言状态文件 `<userData>/share-messages.json` |
| [src/shared/share-messages.ts](../src/shared/share-messages.ts) | 留言的形状与校验(schema `whaletag-share-message/1`、正文 / `@` / 名单的规则、`canDeleteShareMessage`),渲染层与主进程共用同一份 |
| [src/renderer/components/ShareMessages.tsx](../src/renderer/components/ShareMessages.tsx) | 留言面板的组装本体(工作台与属性托盘共用):hook 编排、错误行、标题与两种外壳的拼装;输入、候选列表、账号选择、标签页、看板等各个部分在 `share-messages/` 里 |
| [src/renderer/components/share-messages/](../src/renderer/components/share-messages/) | 留言面板的各个部分,一个文件一个:`Composer`(输入框、`@` 按钮与发送)、`MentionList`(输入到一半的 `@` 下面的候选列表)、`IdentityChip` / `IdentityChooser`(「以 xx 留言」标签与选账号)、`MessageTabs`(未读 / 已读 / 已发送)、`MessageBoard`(一个标签页的卡片分批布局)、`TrayNotes`(属性托盘里的紧凑形态)、`ChipDropHint`(拖芯片进来时的虚线提示);四个 hook:`useShareMessagesView`(读取、5 秒轮询、窗口焦点/可见性恢复读取、变更与读的先后)、`useShareMessageActions`(发送 / 标已读 / 删除 / 选账号)、`useMentionComposer`(`@` 查询与补全)、`useChipDrop`(拖放接收) |
| [src/renderer/components/ShareMessageNotes.tsx](../src/renderer/components/ShareMessageNotes.tsx) | 便签看板:一个文件一张卡片、便签折叠与「显示更多」、文件还在不在的查询(经 [share-listing-cache.ts](../src/renderer/services/share-listing-cache.ts),一个文件夹 30 秒内只读一次目录) |
| [src/renderer/domain/share-mentions.ts](../src/renderer/domain/share-mentions.ts) | 纯渲染层域逻辑:`@` 的识别与边界、输入到一半的 `@` 查询(`mentionQueryAt` / `mentionCandidates`)、补全(`insertMention` 只在名字后面需要分隔时才补空格) |
| [src/renderer/domain/share-credentials.ts](../src/renderer/domain/share-credentials.ts) | 纯渲染层域逻辑:用户名 / 密码的自动生成;本次运行里记住的密码(模块级 Map,不落盘) |
| [src/renderer/domain/shared-folder.ts](../src/renderer/domain/shared-folder.ts) | 纯渲染层域逻辑:`sharedFolderSegments`(共享文件夹在位置里的「位置名 › 子 › 孙」显示) |

IPC 契约在 [ipc-types.ts](../src/shared/ipc-types.ts) 的 `IpcChannels` / `WhaleApi`,preload 暴露 `getWinShareStatus()` / `applyWinShare(req)` / `setShareKeepAwake(enabled)` / `describeShareLocation(path)` / `getShareBoard(path)` / `discoverShareHosts()` / `listRemoteShares(host)` / `connectShare(req)`,以及留言的 `getShareMessages(req)` / `postShareMessage(req)` / `readShareMessages(req)` / `deleteShareMessage(req)` / `setShareMessageIdentity(req)`;类型在 [win-share-types.ts](../src/shared/win-share-types.ts) 与 [share-messages.ts](../src/shared/share-messages.ts)。

## 3. 两个通道

### 3.1 `share:getStatus` → `WinShareStatus`

- 只读、不提权。非 Windows,或共享文件夹与共享用户都为空时**不启动 PowerShell**,直接返回默认意图态。
- 否则以普通用户运行 `STATUS_SCRIPT`:对每个共享名 `Get-SmbShare -Name` + `Get-SmbShareAccess`,得到 `actual`(与 `config.shares` 同序;Windows 里已经没有这个共享则是 `null`);对名单里每个用户 `Get-LocalUser`,得到 `accounts`(与 `config.users` 同序;`exists` / `enabled` / `managed`——`managed` 为 true 表示账户的 Description 带 marker,是 WhaleTag 自己建的)。
- 查询失败不抛,放进 `status.error`,快照其余字段照常填——面板据此提示「无法读取状态」但仍能编辑。
- 同一时刻问同一组共享名与账户名的调用共用一次 `STATUS_SCRIPT` 运行(`runStatusScript` 按提问内容记下在途的那一次,问题不同就另起一次),面板与看板同时刷新只付一次代价。

### 3.2 `share:apply` → `WinShareApplyResult`

一个通道、三种请求(`WinShareApplyRequest` 的 `kind`):

| `kind` | 谁发 | 载荷 | 做什么 |
|---|---|---|---|
| `shares` | 设置面板的「应用」 | `shares`:完整的共享文件夹列表(文件夹 + 共享名);`users`(可选):完整的用户名单,带密码的项表示新建账户或改密码 | 让 Windows 的共享与这个列表一致。名单只在改动时随请求发出。留在列表里的文件夹**保留原来的访问表**——先按文件夹找(改了共享名),找不到再按共享名找(换了文件夹);新加进来的文件夹访问表为空。被删掉的用户从**所有**共享的访问表里去掉 |
| `access` | 工作台里某张共享卡片的「应用」 | `folderPath`:一个共享文件夹;`users`:它的完整访问表(不带密码) | 只换这一个共享的访问表,共享列表与名单不动 |
| `users` | 契约里有,现在的界面不用 | `users`:完整的名单 | 只改名单;被删掉的用户从所有共享的访问表里去掉 |

步骤(`applyWinShare` 经 [dir-lock.ts](../src/main/dir-lock.ts) 的 `withLock` 串行化,同一时刻只跑一个:两块面板同时点「应用」时,后一个等前一个落盘后再读旧配置,访问表的继承基准不会算在过时的列表上):

1. `parseApplyRequest` 拒绝一切畸形载荷(见 §4)。`shares` 与 `access` 两种请求的 `folderPath` 还必须是本机路径:UNC(`\\主机\共享…`,两种分隔符都算)与设备命名空间(`\\?\` / `\\.\`)直接拒绝(`Only a folder on this computer can be shared: …` / `Invalid sharing request`)——不触盘,也不会先用当前登录身份向载荷指名的主机开一次 SMB 会话。
2. 主进程先算出这份请求之后的意图态(上表的继承规则),再问 Windows。
3. `shares` 请求里的每个文件夹经 `fs.realpathSync.native` 解析,以下情况直接抛、**不弹 UAC**:
   - 文件夹不存在或不是目录;
   - 是应用数据目录(`setProtectedDirs` 登记的 `userData`)、在它里面,或是包含它的上级目录(共享上级目录等于把 `userData` 也共享出去)→ `Refused: … is or contains the app's own data folder, which may not be shared`;
   - 是或包含 Windows 目录、`Program Files`、`Program Files (x86)` → `Refused: … is or contains …, which may not be shared`(`systemRootAtOrBelow`;这几个目录自己的子文件夹可以共享)。

   共享名留空则 `suggestShareName` 补上。`access` 请求的 `folderPath` 必须是列表里已有的共享(按拼写路径与真实路径各比一次),否则 `This folder is not shared`;它同样经 `checkedShareFolder` 重新解析与拒绝(列表里存下的文件夹日后被换成链接或包住数据目录时,和 `shares` 请求一样在 UAC 之前抛)。
4. 非提权预检:对**带密码**的用户跑一次 `STATUS_SCRIPT`,若 Windows 里已存在同名账户、且它的 Description 不带 marker(不是 WhaleTag 建的账户——只看 marker,不看它在不在已保存的名单里),拒绝——绝不改别人的密码,也不让用户为一个注定失败的请求去点 UAC。
5. 没有任何事要问 Windows(共享列表还是空的,名单与访问表也没改)时**不弹 UAC**,直接保存并返回。
6. 提权运行 `APPLY_SCRIPT`(`ELEVATE_SCRIPT` → `Start-Process -Verb RunAs`),一次 UAC 做完这次请求的全部改动。脚本在动任何东西之前先按 §4 再校验一遍名称,并从每个要共享的文件夹向上查链接(§5 第 1 步):UAC 提示框期间被换成 junction / symlink / 挂载点的文件夹让整次运行 `ok: false`、什么都不改。脚本中途失败时把这次运行改过的东西撤回(§5),错误信息末尾注明这次改动已撤销(`…the changes this attempt had made were undone again`),或列出撤不回的步骤。用户在 UAC 上点「否」→ `result.cancelled = true`,返回 `{ cancelled: true, status, warning: null }`,**不算错误、不落盘**;两处面板都保留草稿,再点一次「应用」即可。
7. 脚本 `ok` 为 true 后才 `saveWinShareConfig`(不含密码),让写探测的缓存失效,重新取快照,再把每个共享文件夹的 `.whale/wss.json` 同步成新配置(§3.3);同步失败的错误作为 `warning` 返回,不影响共享本身。

超时:普通运行 30 s;提权运行 5 分钟(UAC 自己约 2 分钟后放弃)。

临时目录:每次运行新建 `whaletag-winshare-<随机>` 目录放脚本与 `input.json`,`finally` 里删掉——删不掉就先把 `input.json` 覆写成 `{}` 再删一次(带重试),所以密码不会比这次运行活得久;上次崩溃留下的目录(超过一小时、不在运行中)在下次运行前清掉,**应用启动时也清一次**([main.ts](../src/main/main.ts) 调 `sweepStaleFolders`):崩溃或被杀的那次留下的 `input.json` 可能还带着密码,以前要等用户下一次用到共享才会被清,不再用共享的人会一直留着。

### 3.3 `.whale/wss.json` 与 `share:getBoard` → `ShareBoard | null`

- Apply 成功后,`syncShareDescriptors` 在**每个共享的文件夹**里写 `.whale/wss.json`(`WinShareDescriptor`:schema `whaletag-share/1`、共享名、计算机名、地址 `\\计算机名\共享名`、共享者 `os.userInfo().username`、这个共享的访问用户名单、创建 / 更新时间);不再共享的文件夹里、由本机写的那份随之删掉。写失败不影响共享本身,错误作为 `WinShareApplyResult.warning` 返回,面板显示为警告。文件里没有任何密码。
- `describeShareLocation(path)`:
  - 位置路径必须是绝对路径、不含 `.whale` 段、不是设备命名空间(`\\?\` / `\\.\`),且落在某个配置过的位置里——`assertLexicallyWithinAllowedRoot` 只比字符串、不触盘(§7「不信任渲染层」);经「添加网络位置」打开的 UNC 位置是配置过的位置,照常可用;
  - `\\计算机\…` 先用 `isSmbReachable`(TCP 445,2 s)判断对方在不在线,离线直接返回 null,**不碰 `fs`**(否则会卡在 SMB 超时上);
  - 再经 `fs.realpath.native`(异步,不占主线程)解析后交给 `board.ts` 的 `shareRoleOf`(读位置自己的说明,再 `classifyShareLocation`;`getShareBoard` 与留言通道的 `locate` 走同一个函数,三处判定不会分叉):
    - 本机有共享,且位置与其中某个共享文件夹相关——位置就是它、包含它或在它里面 → `{ kind: 'admin', folderPath }`(两边都符合时以本机共享为准)。`folderPath` 是留言归属的那一个共享文件夹:包着位置的里面最靠里的一个;位置比它们都大(共享文件夹在位置里面)时取位置里最上面的一个;
    - 位置自己的 `.whale/wss.json` 能读出合法说明 → `{ kind: 'member', descriptor }`;
    - 其余 → null。
- `getShareBoard(path)`:
  - `admin` → `{ role, status: getWinShareStatus(), shares }`。`shares` 是与这个位置相关的每个共享一条(`relatedShares`:包着位置的,最靠里的在前;位置里面的,最上面的在前),各带 `index`(在 `status.config.shares` 里的序号)、`folderPath`、`relativePath`(共享文件夹在位置里面的相对段;位置就是它或在它里面时为 `null`)与 `descriptor`;
  - `member` → `{ role, descriptor, canWrite: probeFolderWritable() }`——在位置的 `.whale` 里建一个空的临时文件再删,建不了就是只读共享(探测的边界见 §7)。

### 3.4 `share:listRemoteShares` → `RemoteShareList`

- 主机名先过 `isValidHostName`,然后 `LIST_SHARES_SCRIPT` 以普通用户运行,P/Invoke `NetShareEnum`(level 1)列出 `\\host` 的磁盘共享(按共享类型过滤:`C$` / `ADMIN$` / `IPC$` 这类特殊共享不列;用户自建的 `名字$` 隐藏共享类型仍是磁盘共享,照常列出),每项带 `name` / `comment`;主进程再用 `isValidRemoteShareName` 过滤一遍。
- 读不到时返回 `{ ok: false, code, needsCredentials }`,`needsCredentials` 对应 Windows 错误 1326 / 5 / 86 / 1330 / 1331 / 1385 / 1907(账号或密码不对、被拒绝、账户过期 / 禁用 / 须改密——对方先要一个能用的账号)。

### 3.5 `share:connectShare` → `ShareConnectResult`

- `CONNECT_SCRIPT` 以普通用户运行(超时 45 s):`WNetAddConnection2W`(临时、不分配盘符)用给定账号密码打开 `\\host\share` 的会话;Windows 回 1219(这台计算机已经用别的身份连着对方)时,断开到该共享与 `IPC$` 的会话再连一次,`force` 为 true 时即使上面有文件打开也断。
- **真正加为文件夹位置前先由主进程取得原生确认**:`ipc/win-share.ts` 对合法的 `\\host\share`(不含只用于登录列共享的 `IPC$`)先弹「添加位置 / 取消」,默认与 Esc 都是取消;取消时不发起 SMB 连接,返回 `{ ok: false, code: 0, cancelled: true }`。连接成功后同一个 UNC 地址由主进程 `rememberPickedRoot` 写入位置来历并等待落盘,渲染层随后推送的位置根才会通过 `fs:setAllowedRoots`;连接失败不登记。这样被注入的渲染层不能只凭一次 `connectShare` 调用就把任意共享注册成位置。
- `force` 不只凭渲染层的入参:主进程先用 `dialog.showMessageBox` 问一次(「关闭它们并连接」/「取消」,默认与 Esc 都是取消;`ipc/win-share.ts` 的 `confirmForceConnect`),用户不确认就不跑脚本,返回 `{ ok: false, code: 1219, cancelled: true }`,对话框照旧留着 1219 的提示与那个按钮。
- `remember` 为 true 且密码非空时,先用 `CredReadW` 看 **Windows 凭据管理器**是否已经为这台计算机存着凭据:
  - 存的是**别的**账户 → 不覆盖,返回 `credentialConflict`(已存的账户)与一句 `message`;
  - 否则经 `CredWriteW` 存进去(目标为主机名,账户写成 `主机\用户`,除非用户名里已带 `\` 或 `@`),返回 `remembered: true`。
- 没给账户名时连接用的是当前登录身份,没有新凭据可存,`remembered` 为 false 并带一句 `message`。密码不进 WhaleTag 的任何文件。
- 请求先过 `parseConnectRequest`(规则见 §7)。

### 3.6 PowerShell 会话

- `run.ts` 维持一个常驻的 `powershell.exe`(普通用户,不提权;`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File <host>`):`STATUS_SCRIPT` / `LIST_SHARES_SCRIPT` / `CONNECT_SCRIPT` 都交给它跑——主进程每行写一个脚本路径,`SESSION_HOST_SCRIPT` 用 `&` 运行那个文件(`$PSScriptRoot` 仍是脚本自己的目录,脚本不必知道自己不是独占进程),无论脚本怎样结束都回一行 done 标记;脚本加载过的东西留在进程里(SmbShare 模块、`Add-Type` 编译出来的 `WhaleShareEnum` / `WhaleShareConnect`,`scripts.ts` 里两处 `Add-Type` 都先 `if (-not ('…' -as [type]))`),所以首个请求付一次启动与编译(约 600 ms),之后每次状态读取约 100 ms。
- 空闲 2 分钟自己结束(`SESSION_IDLE_MS`),到期定时器与子进程句柄都 `unref`,不拖住主进程的事件循环;一条命令超时就结束整个会话(挂住的进程不再复用),下一条命令起新的;会话起不来(`SESSION_START_TIMEOUT_MS` 内没有 READY)则 10 分钟内退回每次新起进程。`APPLY_SCRIPT` / `ELEVATE_SCRIPT` 要提权,仍每次各起一个进程。
- 退出时 `main.ts` 的 `before-quit` 调 `stopPowerShellSession()`。[run.test.ts](../src/main/win-share/run.test.ts) 用真实 PowerShell 盖住:类型留在进程里、抛错不换进程、超时换进程、停会话后换进程。

### 3.7 `share:setKeepAwake` → `WinShareStatus`

- 「保持电脑不休眠」开关(`shareKeepAwake`)。开着时,只要 WhaleTag 在运行,Windows 就不会因为闲置自己进入睡眠,共享的文件夹一直可以访问——用软件的人通常不碰电脑,闲置睡眠是共享掉线最常见的原因。**不弹 UAC、不走 Apply**:扳动开关立即生效,与共享列表的草稿无关。
- 主进程 `setWinShareKeepAwake(enabled)`(share.ts,经 `withLock` 与 Apply 串行):参数必须是布尔值,否则抛 `Keep-awake must be on or off`;非 Windows 抛 `Folder sharing is only available on Windows`。开关与已保存的值不同时才 `saveWinShareConfig({ ...previous, keepAwake })`,然后调 [keep-awake.ts](../src/main/win-share/keep-awake.ts) 的 `setKeepAwake(enabled)`:
  - 开:`powerSaveBlocker.start('prevent-app-suspension')`,同一时刻只持有一个 blocker(已经是开的就不重复起);
  - 关:`powerSaveBlocker.stop(id)`;
  - 返回 `getWinShareStatus()` 快照(`config.keepAwake` 跟着变),面板据此重画,自己不留一份开关状态。
- 挡住的只是**系统因闲置而睡眠**:屏幕照常关闭;合上盖子、手动睡眠、关机或退出 WhaleTag 仍会让共享离线;WhaleTag 不改 Windows 的电源计划。
- 启动时 `main.ts` 注册完 IPC handler 后调 `restoreKeepAwake()`:已保存的开关为 true 才起 blocker;读不到配置只写一条 `console.warn`,不影响启动。`before-quit` 里 `stopKeepAwake()` 放掉它。`applyWinShare` 保存新的意图态时原样带上 `keepAwake`——一次 Apply 不决定开关。
- 配置文件里 `keepAwake` 只有为 true 时才写出(`withKeepAwake`),关掉后这个键从 `win-share.json` 里消失;读入时不是 `true` 的一律当作关。

## 4. 校验规则(渲染层、主进程与提权脚本同一套)

- **共享名**:1–80 字符,不含 `` \ / ] [ : | < > + = ; , * ? " `` 与控制字符(C0 / DEL / C1),不以 `$` 结尾(`$` 结尾是隐藏共享),不得是 `admin$` / `c$` / `ipc$` / `print$`。
- **账户名**:1–20 字符,不含 `"/\[]:;|=,+*?<>`,也不含空白、`@` 与控制字符(用户以 `@名字` 被点名,带空格的名字永远点不到;控制字符是表单能输入、PowerShell 却会出错的东西),不以 `.` 结尾,不得是 `con` / `prn` / `aux` / `nul` / `com1–9` / `lpt1–9`;同一份名单里不区分大小写唯一。
- **权限**(`permission`):只能是 `read` 或 `change`。主进程 `parseApplyRequest` 对缺失或别的值直接报 `Invalid permission for "用户名"`,不再悄悄当成只读;读回已保存配置时未知值退到 `read`。
- **共享列表**(`shares` 请求):每项的 `folderPath` 必须是绝对路径(否则 `Choose a folder to share`),且必须是本机路径——UNC 与设备命名空间(`\\?\` / `\\.\`)一律拒绝(`Only a folder on this computer can be shared: …`);共享名可以留空(主进程补建议值),非空必须合法;文件夹不重复(`"…" is listed twice`)、共享名不重复(`The share name "…" is used twice`),两种比较都不分大小写。
- **用户名单**(`users`):用户名合法、不区分大小写唯一(`User "…" is listed twice`);密码最多 127 字符、不含 NUL,可以不填(不填表示这个账户已经存在,见 §7)。
- **访问表**(`access` 请求):`folderPath` 必须是已共享的文件夹(网络与设备命名空间路径同样拒绝,`Invalid sharing request`);表里每项的用户名合法、权限合法、不重复。表可以是空的——一个共享可以暂时没有人能打开。
- **读回配置时的规范化**(`normalizeWinShareConfig`):用户名去重,共享按文件夹与共享名各去重一次,访问表里不在名单中的人被丢掉。文件里有 `shares` 数组(或有 `users` 数组而没有旧字段)按新布局读;否则按**旧版的单共享布局**迁移:`enabled` 为 true 的那一条变成列表里的第一个共享,原来的访问用户变成名单,权限不变;没启用的变成空配置。读不出或不是 JSON 对象时按空配置处理并打一条 `console.warn`,不覆盖文件。
- `suggestShareName`:取路径最后一段,非法字符换 `_`,截到 80,去掉结尾的 `$` / 空格 / `.`,空则 `Share`。
- **提权脚本里的第三份**:`APPLY_SCRIPT` 不信任交给它的名字,把上面两条规则用 PowerShell 正则再写一遍(`NAME_RULES_SCRIPT` 的 `Test-ShareName` / `Test-AccountName`:同一字符集、同一批保留名、尾 `$` / 尾点、全空白)。.NET 与 JS 的 `\s` 不是同一个集合(`\uFEFF` 只有 JS 当空白),所以差异处显式写进字符集;[scripts.test.ts](../src/main/win-share/scripts.test.ts) 把全部可打印 ASCII 单字与夹在字母间的写法、长度边界、保留名的大小写变体、以及 `\uFEFF` / `\u0085` / `\u200b` 这类两边分类不同的字符同时喂给两份实现,结论必须逐一一致——两份实现不能悄悄漂开。

## 5. PowerShell 脚本做什么

每段脚本从自身目录读 `input.json`,写 `result.json`;脚本文件与输入都带 UTF-8 BOM,PowerShell 5.1 才不会按 ANSI 读。

- **`STATUS_SCRIPT`**:见 §3.1。
- **`APPLY_SCRIPT`**(提权),按请求给的 `shares` / `removeShares` / `users` / `removeUsers` / `share` 分四步,哪一步没有事做就跳过:
  1. **先全部校验**(这段脚本以管理员运行,不信任交给它的东西):按 §4 的同一套规则再校验一次账户名与共享名;带密码的用户若已存在且不是 WhaleTag 建的 → 记错(密码不动);不带密码的用户必须已存在;列表里每个共享的文件夹必须存在,**且从它向上到盘符根都不经过重解析点**(`Get-LinkAbove`:junction / symlink / 挂载点都算)——主进程交进来的是 native realpath,脚本运行时链上出现链接只可能是 UAC 提示框期间被调包,记错 `Folder changed since it was checked: … is reached through a link now (…)`,整次运行不落任何改动;访问表里的账户若不是这次新建的,必须已存在(否则 `Account … does not exist; add it under share users first`)。只做移除的方向(`removeShares` 的旧文件夹、`keptShares[].path` 的授权回收、`$leaving` 清理)不整次拒绝:到第 2 / 3 步真要去动它时再查一次(`Test-RemovalFolder`,同一套 `Get-LinkAbove`),从它向上经过链接的**跳过不动**,把 `<文件夹> is reached through a link now (<链接>); its grants were left as they are` 记进结果的 `skipped`(同一条只记一次),主进程把它并进 `WinShareApplyResult.warning`,面板顶部出一条 warning(§6.1);共享的增删照常生效。
  2. **账户**:带密码的用户——账户不存在 → `New-LocalUser`(`-PasswordNeverExpires -AccountNeverExpires -UserMayNotChangePassword -Description <marker>`,并在 `HKLM\…\Winlogon\SpecialAccounts\UserList` 下写 `DWORD 0` 让它不出现在登录界面);账户存在且 Description 以 marker 开头 → `Set-LocalUser` 改密码。`removeUsers`:先在留下来的每个共享上 `Revoke-SmbShareAccess` 并收回其文件夹上的 NTFS 授权,再**仅当** Description 以 marker 开头才 `Remove-LocalUser`(连同登录界面隐藏项);不是 WhaleTag 建的账户只收权不删。
  3. **共享**(仅当 `shares` 或 `removeShares` 非空):`removeShares` 里的共享存在才 `Remove-SmbShare -Force`;「不再共享的文件夹」= 被移除共享的文件夹 + 被改指向的旧文件夹(仍是留下来的共享的文件夹除外),对它们收回**整个名单**的 NTFS 授权——移出列表之前,名单里可能有人在其上留着授权;然后列表里每个共享:不存在 → `New-SmbShare -Description <marker>`,路径不同 → `Set-SmbShare`,再跑一遍 `Sync-ShareAccess`(下文)。
  4. **访问表**(仅当 `share` 非空,工作台的请求):对这一个共享跑 `Sync-ShareAccess`。
- **`Sync-ShareAccess`**(让一个共享的授权与它的访问表一致):共享上已有、但不在表里的账户一律 `Revoke-SmbShareAccess`(是名单里的人则同时收回他在这个文件夹上的 NTFS 授权;`New-SmbShare` 默认带上的 Everyone 只读也在这里撤掉,所以新建的共享不会对所有人可读);表里每人 `Grant-SmbShareAccess`(Read / Change)与 `icacls /grant:r 计算机\用户:(OI)(CI)R|M`。授权一律写成 `计算机名\用户名`:域环境里光写用户名可能解析到同名的域账户。
- 每一步经 `Invoke-Step` 执行,失败只记录到 `errors` 继续做其余步骤,最后 `ok = (errors 为空)`;`dryRun = true` 时只生成 `plan`(步骤描述),用于测试。
- **失败即回滚**:`errors` 非空且这次运行新建过共享 / 账户或改过共享指向时,把这次改动撤回——新建的共享删掉,改过指向的共享指回原文件夹,新建的账户连同它在共享与文件夹上的授权、登录界面隐藏项一起删掉;结果带 `rolledBack: true`,撤不回的步骤列在 `rollbackErrors`(不隐藏)。被移除的共享、账户不恢复。
- **`ELEVATE_SCRIPT`**(普通用户):先对 `apply.ps1` 与 `input.json` 各算一次 SHA-256,写进一段以 `-EncodedCommand` 交给 `Start-Process powershell.exe -Verb RunAs -Wait` 的守卫;守卫在提权一侧**重新核对两个哈希**后才运行 `apply.ps1`(临时目录对当前用户可写,提示框开着期间文件可能被换掉;对不上就写 `{ ok: false }` 并以 3 退出,什么都不做)。两侧算哈希都用脚本自带的 `Get-Sha256`:`Get-FileHash` 加载得了就用它,加载不了就退回 .NET 的 `SHA256`([docs/09](./09-known-issues.md) §40)。`Start-Process` 抛错(用户点否)且没有 `result.json` 时写 `{ ok: false, cancelled: true }`;别的启动失败照实报错。
- **`LIST_SHARES_SCRIPT`** / **`CONNECT_SCRIPT`**(普通用户,见 §3.4 / §3.5):两段都用 `Add-Type` 内嵌一段 C# P/Invoke(`netapi32!NetShareEnum`、`mpr!WNetAddConnection2W` / `WNetCancelConnection2W`、`advapi32!CredReadW` / `CredWriteW`)。

`Test-ManagedUser` 的 marker 就是共享与账户 Description 里的 `WhaleTag folder share`:WhaleTag 只改写 / 删除自己创建的东西。

## 6. 设置面板

### 6.1 面板

「设置 › 文件夹共享」(分类 key `share`,标签 `settingsSectionShare`,排在 MCP 服务器之后)分两块,编辑的都是**草稿**,最后点一次 `Apply`:

- **共享文件夹**(`shareFolders`):
  - 右上「添加文件夹」按钮(`shareAddFolder`)打开应用内的选择器;选一个已在列表里的文件夹时提示「这个文件夹已经在列表里了」,不重复加。
  - 每行:共享名输入框、只读的访问地址 `\\计算机名\共享名` + 复制按钮(共享名不合法时不显示地址)、移除这一行的按钮。空列表显示「还没有共享的文件夹」。
  - 行内即时校验:没选文件夹 / 共享名非法 / 文件夹重复 / 共享名被另一个共享占用,红字标在那一行。
- **共享用户**(`shareUsers`):所有共享文件夹共用的一份名单。
  - 「添加用户」(`shareAddUser`)展开内联表单:用户名、密码、`ShareGenerate` 按钮、「添加」/「取消」。用户名非法或与名单里的人重复时红字提示;密码不为空、用户名没问题才能添加。已应用的行还有 `Change password` 与 `Remove`;改密码的输入行画在它所属的用户行里。
  - 移除一个**已应用、且现在能打开至少一个共享**的用户时先问一句:对话框列出他会打不开的那些共享(`shareRemoveUserTitle` / `shareRemoveUserBody` / `shareRemoveUserKeep`),因为移除 = 删 Windows 账户;还没应用过的用户、或谁都打不开的用户直接移除。对话框开着时 `Apply` 不可用。
- `ShareWindowsOnly`:非 Windows 上整块只读,顶部一条「仅 Windows 可用」。
- 选文件夹走应用内的选择器([`WinShareFolderPicker`](../src/renderer/components/WinShareFolderPicker.tsx)),不弹 Windows 原生目录对话框:
  - 面板行上显示「位置 › 子文件夹 › …」;点「添加文件夹」打开对话框,`Use this folder` 选中当前层,`Cancel` 不改草稿。
  - 对话框里:位置 `Select` 切换位置、点子文件夹逐级进入、「上一级」按钮或点面包屑里的祖先段(含位置自己的顶层文件夹)回到该层。
  - 每次打开都落在第一个位置的顶层(列表里可以有好几个文件夹,没有「当前这个」可言);落位等位置列表到手后做、只做一次(列表还在加载时不会落空,之后刷新不会把用户拉回起点)。
  - 目录经 `ipcApi.listDirectory` 读取(先等 `waitForAllowedRoots()`),只列非隐藏的文件夹并按名称排序;空位置显示「没有子文件夹」,读取失败显示 `errorMessage()` 原文。
- 文件夹只应在某个位置之内:位置里选的文件夹在面板上显示为「位置名 › 子 › 孙」([`sharedFolderSegments`](../src/renderer/domain/shared-folder.ts),位置名取最内层匹配的位置);位置之外的路径原样显示完整路径,仍可共享。
- 共享名跟着文件夹走:新加的文件夹默认用 `suggestShareName(路径)`;同一行里用户手改过的共享名不会被覆盖。
- **`Apply` 只在**草稿有改动(共享列表变了、名单变了或有待设置的密码;或者 Windows 里少了某个共享——原样再应用一次即可重建)且没有错误、没有半填的用户表单、没有待确认的移除时可用。一次 Apply = 一次 UAC。发出的请求是 `shares` 列表,名单只在改动时随请求带上(§3.2)。
- **自动生成**([`share-credentials.ts`](../src/renderer/domain/share-credentials.ts),纯渲染层域逻辑,随机源 `crypto.getRandomValues` + 拒绝采样):只填进表单。
  - 用户名「词-词-两位数字」(如 `calm-falcon-48`):全小写、≤ 16 字符、过 `isValidAccountName`,跳过名单里已有的用户名(不管大小写);50 次都撞名时改用「词-四个字母-两位数字」再试 100 次,同样跳过已占用的名字,全被占用才报错(按词表的大小实际不会发生)。
  - 密码 12 位:字母 + 数字、不含 `0/o`、`1/l`,保证至少一个小写、一个大写、一个数字。
- **一键复制**:每个共享文件夹行的复制按钮复制它的访问地址;每个用户行一个复制按钮,写入剪贴板的文本是 `shareCopyHeading` 标题 + `用户名: x` + `密码: y`,这个用户**恰好只能打开一个**共享时再带上那一行的 `地址: \\计算机名\共享名`(能打开多个或一个都不能时不带地址,免得指错;地址或密码未知时省略那一行)。点击后该按钮的提示变为 `Copied` 1.5 秒(地址与每个用户行各用自己的计时,面板卸载时一并清掉)。
- **密码不落盘,只在本次运行里记得**:密码只在草稿内存里,Apply 成功后草稿重建,但带密码设置过的用户名与密码留在渲染层内存([`share-credentials.ts`](../src/renderer/domain/share-credentials.ts) 的模块级 Map,键为小写用户名),复制按钮因此仍能给出完整登录信息;用户被移除时对应密码随即忘掉。应用重启后密码未知,复制按钮只复制用户名(提示「密码不会保存,重新设置后才能复制」),改一次密码即可重新拿到。
- 状态行:`Sharing is set up.` / `Cancelled: no administrator approval.` / 「共享在 Windows 中已不存在」(列表里有共享但 `actual` 里对应的是 `null`)/ 默认提示「Windows 将请求管理员确认」。UAC 被拒时草稿原样保留。
- 失败展示沿用 [docs/10 §11](./10-ui.md):`errorMessage()` 的原始信息进 `Alert`,不静默。
- **共享说明同步失败**同样是警告:`WinShareApplyResult.warning` 非空时面板顶部出一条 warning `Alert`(共享本身已生效,只是别人那边的 WhaleTag 暂时认不出它),并在成功后派发 `SHARE_CHANGED_EVENT`,当前位置的共享角色与看板随之重新询问。
- **保持电脑不休眠**(`shareKeepAwake` / `shareKeepAwakeHint`):Apply 那一行底下的一个 `SettingsRow` + `Switch`(搜索锚点 `settings-anchor-share-keep-awake`,设置搜索里也登记为 `share-keep-awake`)。它不是草稿:扳动即调 `setShareKeepAwake(开/关)`(§3.7),不弹 UAC、不需要 Apply,共享文件夹的未保存改动原样留着;开关的状态只来自 `status.config.keepAwake`。非 Windows、或正在 Apply / 正在切换时开关不可用;切换失败时顶部出一条 `shareKeepAwakeError` 的 `Alert`(`errorMessage()` 原文),开关留在原来的位置。默认关。

### 6.2 共享看板

- **入口**:主区域的视图切换器。与共享有关的位置(本机某个共享文件夹、包含它或在它里面的位置,或别人的共享)比其它位置多一个「工作台」视图(`viewMode = 'workbench'`,与列表 / 网格 / 画廊并列,无障碍名称「工作台」;窄窗口时和其它视图一样收进溢出菜单);它和其它视角一样记在文件夹的 `.whale` 元数据里,选中时看板页 [`ShareBoard`](../src/renderer/components/ShareBoard.tsx) 顶替文件行,切回列表 / 网格即回到文件。
- **谁有看板**由 [`useShareRole`](../src/renderer/hooks/useShareRole.ts) 决定:只对**当前位置**调一次 `describeShareLocation`(查询失败按「无关」处理)。这一问先等 Root 把位置根登记给主进程([allowed-roots 服务](../src/renderer/services/allowed-roots.ts) 的 `waitForAllowedRoots`):`describeShareLocation` 的位置路径闸要求路径落在某个已配置的位置里,而应用启动或位置刚加进来时,这条 IPC 完全可能比 `fs:setAllowedRoots` 先到主进程,被按「未配置任何位置」拒绝——那次拒绝会被当成「无关」,而位置不变就再没有人重问,看板、「共享用户」芯片与留言面板就一直不出现;等待期间角色是「待定」(调用方按「可能有」处理),位置在等待中换掉则旧问题作废。收到 `SHARE_CHANGED_EVENT`(设置面板或工作台 Apply 成功后派发)时重问,从重问起到新答案到手之前一律按「可能有」处理(上一次的答案不再算数,已在路上的旧回答丢弃,不会把空结果写回);与共享无关的位置没有「工作台」这一项,确认无关后若正停在工作台则自动回到列表;没有当前位置时不留答案。
- **共享者看板**(`role = admin`):
  - 头部:「工作台 · 位置名」、「管理员」标签和「共享设置」按钮(直接打开「设置 › 文件夹共享」)。状态读不到(`status.error`)时是一条警告。
  - **与这个位置相关的每个共享文件夹一张卡**([`relatedShares`](../src/main/win-share/board.ts),§3.3),上下排开,每张卡管自己那一个共享(卡与卡之间一条分隔线,好让每张卡的警告条、信息卡和访问表看成一体):
    - 告警:Windows 里这个共享已不存在(`actual === null`)、说明文件缺失(「再应用一次共享即可写出」)、这次应用的失败或警告;
    - 三张信息卡:「共享文件夹」(位置就是共享文件夹时显示位置名,否则显示位置里的相对段「位置 › 子 › …」,或完整路径)、状态三态(`shareBoardNoShare` / `shareBoardInUse` / `shareBoardWorksOnly`)、访问地址 `\\计算机名\共享名` + 复制;
    - **访问用户列表**(`shareAccessUsers`,只列名单里能打开这个共享的人,不是整份名单):每人一行——用户名、账户不存在(这里没有密码框,提示去「设置 › 文件夹共享」里改密码重建)/ 已禁用的提示、权限下拉框(「只读」/「可读写」,菜单项各带一句说明)、复制登录信息(密码仅在本次运行里记得时才带上;恰好只能打开这一个共享时带地址)、移出按钮。空表显示「现在没有人能打开这个共享文件夹」;
    - 右上「+」(`shareAddUser`)打开挑人对话框:列出**名单里有、但还没加进这个共享**的用户,勾选后定一个权限(默认只读),「添加」把他们加进草稿。候选为空时说明原因——名单是空的(给一个去「共享设置」的按钮)/ 名单里的人都已经在这个共享里。对话框开着期间名单变了(别处刚删了人)或某人已被加进来时,确认那一刻再过滤一遍;
    - 卡片底下一句提示(应用成功 / 被取消 / 「Windows 将请求管理员确认」)和「应用」按钮:访问表有改动、或这个共享 / 它的说明已不在 Windows 里(上面的警告条正叫人点「应用」)时才能点,只发这一个共享的 `access` 请求(§3.2),一次 UAC;UAC 被拒时草稿保留,再点一次即可。已应用的访问表变了(设置里删了人)时草稿跟着重置。
- **使用者看板**(`role = member`):头部是「工作台 · 位置名」和「使用者」标签,没有设置按钮;三张信息卡——访问地址 `\\计算机名\共享名` + 复制、「共享者 · 时间」(来自对方的 `.whale/wss.json`)、本账户对这个位置可读写 / 只读(`canWrite`,由主进程的写探测得出;探测不出结果时这张卡不显示),以及一句「权限请找共享者修改」的提示。
- 看板页自己调 `getShareBoard(位置路径)` 取数,同样监听 `SHARE_CHANGED_EVENT` 重读(位置没变时保留旧页面直到新数据到);位置与共享无关 → 「这个位置不参与共享」;读取失败 → `errorMessage()` 原文。
- **两种看板之下都是留言面板**([`ShareMessages`](../src/renderer/components/ShareMessages.tsx)):共享者页与使用者页下面的那一块相同,见 §8。共享者页的留言归属 `role.folderPath` 那一个共享文件夹(§3.3);位置里有不止一个共享文件夹时,面板上方用一行字说明留言属于哪一个(`shareBoardMessagesOf`),其余共享的留言在它们各自的工作台里。

### 6.3 添加网络位置

- **入口**:侧栏「添加位置」旁的局域网图标按钮(悬停提示「添加网络位置」),以及位置列表空白处右键菜单的「添加网络位置」。对话框是 [`AddNetworkLocationDialog`](../src/renderer/components/AddNetworkLocationDialog.tsx)。
- **发现**(`discoverShareHosts()` → `discoverSmbHosts()`):
  - 对本机每块 IPv4 网卡所在的网段做一次 TCP 连接扫描——子网掩码先收窄到 /22–/24 之间,跳过 169.254.x.x 与回环,128 并发,450 ms 内 445 端口连得上的即在线;
  - 再对在线地址反向解析计算机名(1.5 s,取不到或非法就只有地址);
  - 对话框显示「正在搜索局域网…」,有结果的按「有名字的在前、各组按名称排序」列出(没解析出名字的只显示 IP),一台都没有时提示直接输入地址。
- **列出共享**:选中一台计算机即调 `listRemoteShares(host)` 列出它的磁盘共享(名称 + 备注);对方先要账号(`needsCredentials`)时显示提示,填好账号密码后点「列出共享」会先用这组账号登录它的 `IPC$` 再列一次。
- **地址**:也可以直接在地址框里输入 `\\计算机\共享`(或点列表里的共享带出来);名称默认取共享名,可改。地址解析、主机名与共享名的合法性由渲染层 `connectRequestFor` 先判一遍,主进程再判一遍。
- **连接**:账号、密码(可显示 / 隐藏)、「记住账户」(默认勾选,存进 **Windows 凭据管理器**,WhaleTag 不存);点「添加」后主进程先弹一个原生确认,明确列出将添加的 UNC 地址;同意才连接,成功后主进程登记位置来历,渲染层再 `addLocation(名称, \\计算机\共享, false)` 并关闭对话框,位置与本地位置一样使用。原生确认取消时不连接也不新增位置。勾了「记住账户」而 Windows 凭据管理器里已经为这台计算机存着**别的**账户时,WhaleTag 不覆盖它、也不另存(§3.5):共享照样连上并加为位置,对话框随之关闭,所以这件事用一条应用通知说明——留的是哪个账户的凭据、没有记住任何新内容。
- **旧网络位置恢复**:已经保存到位置列表、但没有进入主进程位置来历记录的合法 UNC 共享根,只在启动后的首次位置同步弹一次批量原生确认(同批去重、最多 8 个),默认取消;同意才把共享根写进 `known-roots.json` 并立即放行,不用删除位置重新走 SMB 连接。取消或首次同步之后才出现的未知地址保持未授权且不再提示;之后仍可通过「添加网络位置」显式连接。UNC 子路径、`IPC$` 登录与本地未知目录不进入这条恢复通道。
- **失败按 Windows 错误码提示**(`classifyConnectCode`):账号或密码错误 / 这台计算机已用别的身份连着对方(1219,此时额外给一个「断开旧会话并重试」按钮,以 `force` 再连——主进程会先弹系统对话框说明「其他程序里正开着的该计算机上的文件连接会中断」,确认才连,见 §3.5)/ 无权访问 / 找不到共享或计算机 / 对方不可达 / 账户被禁用、过期或须改密 / 其他错误码。`-1` 表示 PowerShell 自己没能完成脚本、没有取得 Windows 网络错误码;未知错误码会把脚本返回的 `message`(缺少该信息时回退到 stderr,最多 1000 字符)附在通用提示后,不再只剩一个无法排查的 `-1`。
- 对方的 WhaleTag 写过 `.whale/wss.json` 时,加进来的位置立刻有使用者看板(主区域视图切换器里多出「工作台」视图,§6.2)。

## 7. 安全边界

- 没有应用自带的 HTTP / 端口 / token:共享由 Windows 的 SMB 服务提供,传输与认证全部交给系统。
- 渲染层只经 preload 的 `window.whale` 桥调用 §3 与 §8 列出的通道;所有写操作在主进程各自过一遍校验(`parseApplyRequest` / `parseConnectRequest` / 留言请求的整体校验),再到提权脚本里按 §4 的同一套规则(字符集、保留名、尾 `$` / 尾点)校验一次——两份实现由同一组测试向量锁定。
- 密码经 IPC 到主进程内存 → 临时目录 `input.json` → 提权进程读取 → `finally` 删除(删不掉就先把内容覆写成 `{}`,§3.2);不进 redux-persist、不进 `win-share.json`、不进日志。渲染层为「一键复制」保留的密码只在内存里,应用退出即消失。
- 只接管 Description 带 marker 的账户与共享;Windows 里已有的同名账户(如用户自己的登录账户)可以**被授权**访问共享(名单里不带密码的项;设置界面加用户时总要求密码,所以这只可能来自直接调用 IPC),但密码永不由 WhaleTag 改写,也永不被删除——带密码的项在弹 UAC 之前就被拒(§3.2 第 4 步)。
- 应用自己的数据目录(`%APPDATA%\WhaleTag`)不可共享,包含它的上级目录、Windows 目录与 `Program Files` 也不可共享(§3.2 第 3 步):否则被注入的渲染层可以用自己起的密码把 persist 存储与配置暴露给局域网,绕过 [docs/13 §2](./13-security.md) 的保护。
- **连接别人共享时输入的密码**只经 IPC → `CONNECT_SCRIPT` 的 `input.json`(临时目录,`finally` 整目录删除);勾选「记住账户」时由 Windows 凭据管理器保存(已有别的账户的凭据时不覆盖,见 §3.5),WhaleTag 的任何文件都不存。发现计算机只是 TCP 连接 445 端口,不发送任何凭据、不猜测密码,而且只对本机网段里的私网地址(RFC 1918)发起。
- **提权脚本防调包**:`apply.ps1` 与 `input.json` 写进临时目录后立刻算 SHA-256,提权一侧核对一致才运行(§5 `ELEVATE_SCRIPT`);同一用户的另一个进程在 UAC 提示框期间换掉文件,结果是「什么都不做」。这只绑定两个载荷文件——共享文件夹的路径本身没有被绑定,所以脚本在动任何东西之前从每个要共享的文件夹向上查一遍链接(§5 第 1 步):UAC 期间被换成链接的文件夹整次拒绝。`share:apply` 另经 `withLock` 串行化(§3.2),两次应用不会交错读写意图态。
- **`.whale/wss.json`** 只有共享名、计算机名、地址、共享者、这个共享的访问用户名单与时间,没有密码:
  - 说明文件按元数据目录的规则校验(`assertRealMetaPath` / `metaPathIsReal`),经链接读到的不认;
  - 文件名登记在 [src/main/sidecar.ts](../src/main/sidecar.ts) 的 `RESERVED_META_FILES`(`FOLDER_SHARE_FILE`,[src/shared/whale-meta.ts](../src/shared/whale-meta.ts)),否则旧版逐文件 sidecar 的迁移会把它当成 `<name>.json` 并进 `wsd.json` 再删掉,使用者一打开这个文件夹看板就没了;
  - `probeFolderWritable` 只创建并立即删除一个空的临时文件,位置不存在时不会把它建出来。
- **不信任渲染层**:`listRemoteShares` 与 `connectShare` 的入参在主进程再校验一遍(主机名 `isValidHostName`、共享名 `isValidRemoteShareName`、含 `IPC$`、用户名 ≤ 104 且不含控制字符、密码 ≤ 256);`describeShareLocation` / `getShareBoard` 与五个留言通道的位置路径必须是绝对路径、不含 `.whale` 段、不是设备命名空间,且落在某个配置过的位置里——[allowed-roots.ts](../src/main/allowed-roots.ts) 的 `assertLexicallyWithinAllowedRoot` 只比字符串,位置之外的路径(含没打开过的 UNC)在 `realpath` / SMB 之前就拒绝,校验不会先触发一次 SMB 会话(Windows 自动认证 = 凭据哈希外泄,与 [docs/02](./02-file-io.md) 的两阶段路径闸同一口径)。
- **留言同样不信任渲染层**:
  - `share:getMessages` / `share:postMessage` / `share:readMessages` / `share:deleteMessage` / `share:setMessageIdentity` 在主进程重新定位位置(`reachableLocationPath`)并确认它参与共享;
  - 留言关于的文件必须在该位置内且不含 `.whale` 段;
  - 草稿经 `shareMessageProblem` 整体校验(作者与每个 @ 名字 1–64 字符、不含控制字符与 `@`、@ 至少一个且其中至少一个不是作者、正文 ≤ 2000 字符);有访问用户名单时,主进程还核对当前身份与每个 @ 的账号,已移出或不存在的不发;旧版说明文件没有名单时保留任意非共享者身份与合法 @ 名字;写入前再做一次共享文件夹的写探测;
  - 读到的留言文件逐个按 schema 校验(≤ 32 KB、文件名与 id 一致、每个字段合格),不合格的不显示、不报错。
  - **留言不改,删除先只对本人隐藏**:一条留言写成一个文件后,WhaleTag 没有改写它的路径;`share:deleteMessage` 先为当前身份写一个 `.whale\messages\<id>.<身份摘要>.delete` 空标记,自己的列表随即不再显示,其他参与者仍能看到。仍在共享名单中的作者与所有被 @ 的接收者都留下删除标记后,才删掉共享的留言 JSON 与这些身份标记,内容自此无法恢复;已移出共享的账号不再阻塞清理。最后一次 unlink 若崩溃或失败,后续任何一次可写读取会重试,不会把正文永远留在所有人都看不见的角落;重试失败只记录警告,不会拖垮整个留言面板,也不会把已经成功发送的新留言报告成失败。带删除标记的旧留言即使已经超出最新 2000 条的展示窗口也会参与回收。
  - 谁能删:作者与每个接收者都能删除自己视图里的这条留言;只是共享者、但不是参与者也不能替别人删除;只读账号不能写删除标记——渲染层决定按钮给不给,主进程落笔前再按同一套规则(`canDeleteShareMessage`)判一遍。
  - 删除按 id 定位文件,id 先过 `isShareMessageId`(它就是文件名,别的一律不认);身份用大小写不敏感的 SHA-256 摘要写进标记文件名,标记按身份分开,切换账号、刷新或重启都不会串;摘要只是避免直接写账号名,不是匿名化。永久删除后标记一并清理;若进程在正文删除后、标记清理前退出,后续可写读取会清掉没有对应 JSON 的孤儿标记。已经不在了的留言再删一次不报错(可能所有参与者刚删完),读不出内容的文件不动。删掉一条留言时顺带去掉本账号对它的已读标记。若所有参与者都被移出共享,仍按原参与者名单等待已有删除标记,不会仅因配置变更就物理删除留言;没有当前参与者可代为删除时,需恢复原参与者或由共享方手工清理。进程硬崩溃可能留下不含正文的 `.delete.<pid>.<counter>.tmp` 临时标记,下一次对同一标记的原子写会先清扫旧临时文件。
  - `.whale\messages\` 是子目录,不会被旧版 sidecar 迁移当成 `<name>.json` 并进 `wsd.json`。
- **本机的留言状态不含机密**:`<userData>/share-messages.json` 只记「这台电脑在别人的共享里用哪个账号留言」与已读的留言 id(按位置的解析路径区分),不含密码;删除标记放在共享里,否则另一台电脑上的参与者删除状态无法汇合。
- **使用者一侧的留言身份只能是这份共享的访问用户**:`.whale/wss.json` 带名单时,`share:setMessageIdentity` 只接受名单里的名字(存成共享者写的拼写),共享者本人的名字不行;旧版说明文件没有名单时不限。这个身份仍是本机自选的合作标识,不是经过密码验证的 Windows 主体:有写权限的人可以切换身份,也可以直接写 SMB 文件夹,所以“全员删除”不是密码学多方签名,不能抵抗恶意共享成员。`share:readMessages` 的 id 只留拼写像留言 id 的(一次最多 5000 个),别的条目丢弃不报错。

## 8. 留言看板

共享里的人用 `@用户名` 给别人留言。面板是 [`ShareMessages`](../src/renderer/components/ShareMessages.tsx)(各个部分在 [`share-messages/`](../src/renderer/components/share-messages/) 下),主进程在 [`messages.ts`](../src/main/win-share/messages.ts),@ 的识别在渲染层 [`share-mentions.ts`](../src/renderer/domain/share-mentions.ts),留言的形状与校验在 [`share-messages.ts`](../src/shared/share-messages.ts)(校验规则见 §7)。

- **存在哪**:每条留言是共享文件夹里 `.whale\messages\<id>.json` 的一个文件(schema `whaletag-share-message/1`:作者、@ 了谁、正文、关于哪个文件、时间),写一次不再改。一条一文件,两个人同时留言不会互相覆盖,大家都读到同一份。
- **谁能被 @**:共享者一侧是共享者(本机的 Windows 账户)加留言归属的那个共享文件夹的访问用户(`messages.ts` 的 `participantsOf`:按 `role.folderPath` 在配置里找这个共享,不是整份共享用户名单);使用者一侧是 `.whale/wss.json` 里的共享者与访问用户名单。名单随共享写进说明文件(不含密码),旧版说明文件没有名单时使用者只能 @ 共享者。
- **我是谁**:管理员一侧固定以本机的 Windows 账户留言,不能改。使用者一侧第一次打开面板时先选一次「这台电脑用哪个账号」(下拉里是访问用户,没有共享者),选过记在本机 `share-messages.json`,之后面板头部显示「以 xx 留言」;这个标签可以点开重新选(可取消),已读记录跟着位置走、不跟账号走。
- **面板**(工作台里,管理员页或使用者页之下):
  - 输入框 + 「@」按钮(列出除自己以外的所有人,点一个在光标处插入 `@名字`)+ 发送;`Ctrl+Enter` 发送,输入法组合期不提交。从按钮的菜单里选完人,等菜单关掉后焦点才回到输入框、光标停在插入的名字后面(菜单开着时它会把焦点拉回自己);Esc 关掉菜单时焦点照常回到按钮。
  - 输入 `@` 时输入框下方自动弹出可选用户(`share-mentions.ts` 的 `mentionQueryAt` / `mentionCandidates`):
    - 什么时候算点名:`@` 前面是开头、空白、汉字 / 假名 / 谚文 / 注音这类不隔词书写的文字或宽标点(`，。：「」（）、！？` 等)——「请@张三 看一下」「你好，@张三」「（@张三）」都认,生僻字(占两个码元的汉字)后面的也认;前面是字母、数字或另一个 `@` 的不弹,那是词中或邮箱。
    - 候选顺序:名字以已输入部分开头的排前面,再是包含它的,最多 8 个;↑↓ 选择。
    - 名字边界:到一个宽标点为止,收尾的句读与闭合的括号 / 引号(`）】」』"'` 等)不算名字的一部分。
    - 补全:Enter 或 Tab 补全成规范拼写的名字——光标停在已有的 @ 词中间也行,`@al|ice` 补成 `@Alice` 而不是 `@Alice ice`;Esc 关闭且正在输入的这个 @ 不再弹;点离开输入框关闭。
    - 从「@」按钮的菜单里选人或把芯片拖进来时,正在输入的这个 @ 的候选列表随之关闭(它记的位置已经作废),Enter / Tab 不会再去补全它;列表开着时名单变短(刷新、换账号),高亮收在名单之内。
    - 鼠标点候选同样补全,焦点始终留在输入框:候选列表虽挂在 `<body>` 下,鼠标按下事件仍会沿组件树冒到文件列表(它一收到就把焦点抢给自己),所以列表根节点拦下这个事件。
  - 上限:正文最多 2000 字符,@ 最多 20 个。
  - 发送需要至少 @ 一位其他用户:没有 @、或只 @ 了自己时发送禁用并提示「用 @ 点名至少一位其他用户」;输入框里出现名单之外的 `@名字` 时发送同样禁用,并点名是哪几个不在共享里。
- **三个标签页**:**未读**是别人留给这个账号的留言——@ 了这个账号的,或者一个名字都没 @ 的(读到的旧数据才可能有这种),带未读数;**已读**是点过「标为已读」的;**已发送**是这个账号自己发出去的留言——不管 @ 了谁,发件人靠它回看给谁留过什么(@ 了别人的留言不进未读 / 已读)。从工作台面板发出一条留言后自动切到「已发送」,发送的人当场看到它落下;属性托盘里的面板没有标签页,不受影响。在别人的共享里换了账号,「已发送」跟着换:列出的是新账号发的。每条留言是一张便签:作者(自己的显示「我」)、时间、正文(@ 的名字高亮成标签)和「标为已读」(只在「未读」上有;「已发送」上没有);作者与接收者可以删的便签右上角还有一个删除按钮,删除先只隐藏自己的视图(§7)。卡片上「关于这个文件的 N 条留言」数的是这个账号在三个标签页上看得到的便签,自己发的也算。
- **共享用户芯片(侧边栏「智能标签」下)**:
  - 位置参与共享时,侧边栏 [TagGroups](../src/renderer/components/TagGroups.tsx) 的智能标签下面多出一行「共享用户」,共享里的每个账号一枚芯片 [`ShareUserChips`](../src/renderer/components/ShareUserChips.tsx),写着 `@用户名`;名单来自 [`useShareParticipants`](../src/renderer/hooks/useShareParticipants.ts)(只对参与共享的位置问一次,`SHARE_CHANGED_EVENT` 时重问;读不到名单时整行不出现)。
  - 芯片只能拖,没有点击动作,拖的载荷是普通标签 `@用户名` 外加 `mention: 用户名`:拖到文件上就是给文件打上 `@用户名` 标签(与智能标签同一条拖放通道,`DND_TYPE_TAG`)。
  - 拖到留言面板上(工作台的或属性托盘里的)面板盖一层虚线提示「松开,给 xx 留言」,松手在光标处插入 `@用户名 ` 并聚焦输入框([`useChipDrop`](../src/renderer/components/share-messages/useChipDrop.ts) 的 `useDrop`:只认名单内的 `mention`,普通标签、名单外的人、只读或还没选定账号的面板都不接)。
- **便签看板,一个文件一张卡**:
  - 布局:面板铺满工作台宽度,标签页下面按文件分成一张张卡片——卡片头是这个文件(缩略图、文件名、大小与修改时间、所在文件夹、关于这个文件的留言数,只数关于这个文件的),下面贴着这个文件的每一条留言便签,几条留言就是几张便签,并排放不下就换行,一个文件有几条留言一眼就看得出。
  - 折叠:每张卡片先露最新的 4 张便签,其余收起,卡片底下一行「还有 N 条留言」点开全部(再点「收起」折回去);一条留言的正文超过 6 行也先折着,便签里点「展开」。
  - 分批与排布:卡片一次排 20 张,底下的「显示更多」再出下一批,切换标签页从头排起;卡片高矮不一,按高度逐列紧排,矮卡片下面不留整行空白。
  - 卡片右上有「打开」(系统默认方式)与「在列表中查看」(切到这个位置的列表视图,进到文件所在的文件夹)。
  - 文件在它的文件夹里查:一个文件夹 30 秒内只读一次目录,读过的清单全窗口共用(切标签页、切视图再回来都不重读、不闪骨架屏);被移动或删除了的显示「文件不在了」,两个按钮都不给。
  - 留言里的文件路径是共享文件夹里的相对路径:拼成完整路径后必须仍在共享文件夹之内(整段路径比较,中途不含 `..`,不带第二个盘符),否则不查它、也不给两个按钮——主进程读入留言时已经把这样的留言丢掉(§7),这是渲染层的第二道锁。
  - 没有关联文件的留言合成一张单独的卡片。
- **已读是读者自己的事**:已读的留言 id 记在本机 `share-messages.json`(每个共享最多留最新的 5000 个),不写回共享文件夹;「标为已读」只影响这台电脑上的这个账号。
- **文件的详细面板**:在共享位置里只选中**一个**文件时,右侧「文件属性」托盘的描述框下面多一节「留言」([`PropertiesTray`](../src/renderer/components/PropertiesTray.tsx) 里同一个 `ShareMessages` 的紧凑形态,小标题 `msgFileTitle`):
  - 列出关于这个文件、且当前身份没有删除的全部留言(便签一张张纵向排开,超过 4 张先露 4 张,底下一行点开全部),不分未读 / 已读、没有「标为已读」;在这里发的留言自动带上这个文件;自己发出或收到的留言在这里也可以删(便签右上角的删除按钮)。
  - 多选、位置不参与共享、或者选中的文件不在共享文件夹里(位置比共享文件夹大时,按拼写路径判断,认不出来就交给主进程)没有这一节。
  - 工作台里对一条留言点「在列表中查看」、再选中那个文件,看到的就是这一节。
- **只读账号只能看**:这个位置写不进去(主进程的写探测,结果复用一分钟)时面板没有输入框,只显示一句「只读」;发留言和删除留言的请求在主进程同样被拒。
- **只读共享里的视图偏好**:在只读的共享位置里切换视图、改条目大小只对本次会话有效——文件夹的 `.whale/wsm.json` 写不进去,主进程按「位置只读」拒绝;这个每次都会发生的拒绝不是故障,不提示也不记日志(别的写盘失败仍然提示,见 [docs/05](./05-perspectives.md))。
- **刷新**:面板打开期间每 5 秒重读一次(窗口可见时),窗口重新获得焦点或变为可见、收到 `SHARE_CHANGED_EVENT` 时也重读——`.whale` 下的变化不上报目录事件([`dir-watcher.ts`](../src/main/dir-watcher.ts) 的 `WATCH_SKIP_DIRS`),所以别人的新留言最迟约 5 秒后出现;发出留言、标为已读或删除留言后用返回的结果直接刷新。改动(发留言 / 标已读 / 删除)带着它发起时的位置与文件:
  - 面板换了位置或文件,旧改动的回答不写进新面板;几个改动同时在路上时只有最后一个的回答生效;
  - 被越过的回答、以及改动在路上时发起的读,都等最后一个改动落地后补读一次;
  - 读取失败显示 `errorMessage()` 原文,下一次读成功即清除。
- **上限**:只读最新的 2000 条;更大的共享不会被当成留言板一条条翻旧账。

## 9. 已知取舍 / 遗留

- 每次 Apply 都是一次 UAC;Windows 没有「记住」选项,这是系统行为。
- 共享启用后 Windows 的「密码保护共享」(网络发现与文件共享设置)仍由用户自己决定;WhaleTag 不改这些全局开关。
- 「保持电脑不休眠」(§3.7)只在 WhaleTag 运行期间挡住系统因闲置而睡眠:合上盖子、手动睡眠、关机或退出 WhaleTag 都会让共享离线;它也不改 Windows 的电源计划(合盖睡眠、睡眠超时等设置由用户在系统里决定)。默认关,由每个用户自己打开。
- 文件夹 NTFS 授权用 `icacls` 直接加 ACE,不会触碰该文件夹上其他用户已有的授权(`/grant:r` 只替换同名账户的条目);移除用户或更换共享文件夹时,WhaleTag 给出的授权按 `计算机名\用户名` 精确收回。
- 共享者一侧的留言面板只属于 `role.folderPath` 那一个共享文件夹:一个位置里套着好几个共享时,能被 @ 的是这一个共享的访问用户,别的共享的人不在名单里;要给另一个共享的人留言,进到那个文件夹再打开工作台。
- 访问表的继承规则是定死的:改了共享名的共享按文件夹继承原访问表,换了文件夹的按共享名继承。同一请求里既改了 A 的共享名、又把 A 的旧共享名给了别的文件夹时,两边都会带着 A 的访问表,要在工作台里手动收拾。
- 一个共享可以暂时没有人能打开(访问表为空):设置面板不提醒,工作台的那张卡片会写明。
- `users` 请求(只改名单)在契约与主进程里都有,但现在的界面不发它——设置面板总是发 `shares`,名单有改动时把 `users` 一并带上。
- 仅 Windows;macOS / Linux 面板显示不可用,IPC 返回 `supported: false`,`share:apply` 直接抛错。「添加网络位置」与看板同样只在 Windows 上提供。
- 发现是对本机网段的 TCP 扫描:几百台主机在 450 ms 内扫完,但掩码小于 /22 的大网段只扫本机所在的 /22;隔在路由器或 VPN 后面的共享找不到——仍可在地址框里直接输入 `\\计算机\共享`。
- 反向解析没有记录的计算机只显示 IP;名称解析最多等 1.5 s、最多 16 个名字同时解析,所以计算机多时列表会晚一点补上名字。
- 使用者看板依赖对方的 WhaleTag 写过 `.whale/wss.json`;用 Windows 自己的「高级共享」或旧版 WhaleTag 共享出来的文件夹能加成位置,但不会有看板。
- Windows 对同一台计算机只认一种身份:连接时若系统已用别的身份连着对方(1219),对话框让用户选择「断开旧会话并重试」,这会让其他程序里正开着的该计算机上的文件连接中断;不点它就不动已有会话。
- 留言不能在 WhaleTag 里改(可以删,见 §7);没有回复、附件与系统通知,新留言靠面板上的未读数发现。
- 点名的边界是定死的:`@` 前面是字母、数字或另一个 `@` 时不算点名(邮箱与词中的 `@` 不会被人名顶替);名字到第一个宽标点为止,所以账户名里可以有 ASCII 的 `)` `.`,带全角 / 中文标点的名字却点不到。
- 使用者一侧「这台电脑用哪个账号留言」是手选的:WhaleTag 不去问 Windows 当前连接用的是哪个账号(`Get-SmbConnection` 需要管理员权限);选错只影响自己发出去的留言署名。
- 留言的作者一栏取自留言文件本身,没有签名校验:能写这个共享文件夹的人可以用任何署名留言。
- 提权脚本里的链接检查只守「要共享的文件夹」这一个方向:UAC 期间被换成链接的文件夹整次拒绝(§5),但只做移除的方向(`removeShares` 的旧文件夹、`keptShares[].path` 的授权回收、`$leaving` 清理)不整次拒绝,而是到真要动它时再查一次,经链接抵达的跳过并作为警告报告(§5 第 1 步)——被调包时什么都不会动,也不会多共享出任何东西。不整次拒绝是因为纯移除的请求会为同一个拒绝再弹一次 UAC;按 NTFS file-id 对账能连「同一个文件夹换了路径」和「完全另一个文件夹」都分清,但要 `fsutil` / `Add-Type`,没有做——现在的口径是只要链上有链接就一律不动。
- **2026-12-19 架构审阅登记的待修项**(逐条证据与建议见 [docs/19](./19-code-audit.md)「2026-12-19 全仓架构审阅」):已实施 11 项——`share:apply` 互斥与提权脚本里的链接复查、位置路径闸门、系统目录单一来源、名称规则的两份实现同一组向量、裸 `ipcMain.handle` 棘轮(见 [docs/19 P3-20](./19-code-audit.md)),以及常驻 PowerShell 会话(§3.6)、同一提问共用一次状态读取(§3.1)、`force` 断开先经系统对话框确认(§3.5)、只读探测记忆换成有上限的 Map(§3.3 的 `probeFolderWritable`,最多 16 条)、「位置 → 归属共享」收敛为 `board.ts` 的 `shareRoleOf`(§3 的 `describeShareLocation`,三处判定共用一个函数)。有意不做:网络发现的取消(一次发现是有界的——扫描 450 ms 一轮、128 并发,名称解析 16 个一批,几十台主机总在十秒内返回,为它加一条取消通道不值);主进程定时推送共享状态(有了会话,一次状态读取约 100 ms,共用一次已够);参与者名单读失败的 Retry(读失败只在 IPC 被 reject 时发生,离线位置走的是 `null` 的空视图路径,见 §8)。
