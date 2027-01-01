← 返回 [plan.md](../plan.md)

# 21. 本地 MCP 服务器

## 1. 使用顺序

「设置 → MCP 服务器」默认关闭服务，首次启用为只读。保持 WhaleTag 运行，使用设置页显示的实际地址和令牌[连接客户端](#client)。服务只在本机监听。

1. 首先调用 `whale_roots`，读取每个位置的 `rootPath`、只读标志、索引状态及 `hint`。
2. 搜索前检查所需索引。无索引时可以直接列目录。建索引会写盘，必须同时满足 MCP 和位置可写条件。
3. 语义打标先读取 `whale_smart_tag_catalog`。`whale_list_tags` 返回位置里已有的标签，含义与内置目录不同。
4. 批量修改后核对成功项、`errors` 和 `metadataFailures`。不要向客户端重发已经完成的文件操作。

## 2. 模块入口

| 模块 | 职责 |
|---|---|
| [配置](../src/main/mcp/mcp-config.ts)、[服务生命周期](../src/main/mcp/mcp-server.ts) | 开关、只读模式、令牌、端口和服务启停。 |
| [HTTP](../src/main/mcp/mcp-http.ts)、[工具注册](../src/main/mcp/mcp-tools.ts) | 请求验证、会话、参数、文件与索引操作。 |
| [审批队列](../src/main/mcp/mcp-approval.ts)、[原生通知](../src/main/mcp/mcp-approval-notification.ts)、[详情窗口](../src/main/mcp/mcp-approval-window.ts) | 串行审批、多界面同步和超时取消。 |
| [IPC](../src/main/mcp/ipc-mcp.ts)、[位置请求](../src/main/mcp/mcp-location-requests.ts) | 设置同步、审批答复与添加位置确认。 |

## 3. 工具与权限

| 类别 | 工具 | 调用限制 |
|---|---|---|
| 只读 | `whale_roots`、`whale_list_directory` | 列目录默认 1,000 项，上限 5,000 项。 |
| 只读 | `whale_search`、`whale_advanced_search`、`whale_fulltext_search` | 单次分别最多 50、300、100 条。`pathPrefix` 使用相对位置根的目录路径，按路径段匹配。 |
| 只读 | `whale_list_tags`、`whale_smart_tag_catalog`、`whale_get_meta` | 元数据查询一次最多 200 个路径。 |
| 只读 | `whale_read_text`、`whale_extract_text` | 文本按字符分页，整文件上限 16 MiB。PDF 抽取上限 128 MiB，不支持 Office 文档正文抽取。 |
| 写入 | `whale_build_index`、`whale_build_fulltext` | 前者构建文件和标签索引，可传最多 1,000 个 `paths` 定向刷新。后者构建正文索引。 |
| 写入 | `whale_apply_tags`、`whale_write_description` | 标签增删每次最多 500 个路径。描述最长 10,000 字符。 |
| 写入 | `whale_rename`、`whale_move_files`、`whale_copy_files` | 每次最多 200 项。改名只接受同目录内的单一名称。 |
| 写入 | `whale_create_folder`、`whale_create_text_file`、`whale_zip_files` | 拒绝覆盖现有目标。文本内容上限 1,000,000 字符，归档最多 500 项。 |
| 写入且需审批 | `whale_delete_files` | 最多 200 项，默认回收站。显式永久删除还需主进程原生确认，回收失败不自动升级为永久删除。 |
| 写入且需审批 | `whale_add_location` | 请求已存在目录的绝对路径。未配置的 UNC 和设备路径在真实路径解析前被拒绝。添加成功不自动建索引。 |

### 智能标签

- **看板工作流**:默认 `not-started` / `in-progress` / `completed` / `abandoned` / `planned`,这五个内置值由 MCP 自动保持同族互斥;用户可在 Workflow Manager 自定义阶段,但主进程无法取得实时阶段清单,因此只要变更涉及自定义阶段,就应在同一次 `whale_apply_tags` 调用中把所有旧工作流阶段放入 `remove`。默认值不等于永远完整的实时列清单。
- **任务象限**:`urgent-important` / `urgent-unimportant` / `noturgent-important` / `noturgent-unimportant`,同族互斥;**评分**:`1star`…`5star`,同族互斥。
- **动态日期与周期**:目录列出 `today` / `now` / `nextWeek` 等 UI 别名对应的 `YYYYMMDD`、`YYYYMM`、`YYYYMMDDTHHMM` 等存储形式,以及 `YYYYMMDD-YYYYMMDD` 周期格式。`whale_apply_tags` **不解析 UI 别名**,例如必须写 `5star` 而不是 `star5`、写 `in-progress` 而不是 `workflowInProgress`;动态日期需先计算成规范存储值。
- **地图**:`geo:<latitude>,<longitude>` 是 WGS-84 十进制坐标,纬度 −90…90、经度 −180…180,不属于互斥族,sidecar 中可并存多个坐标标签;Mapique 只显示首个有效坐标,地图 / EXIF 界面编辑会把旧坐标替换为单个新值。若要通过 MCP 改变地图显示点,应在添加新 `geo:` 标签的同一次 `whale_apply_tags` 调用中移除旧 `geo:` 标签。不同智能标签族可以共存;除上述自定义工作流限制外,受支持的互斥族由 `normalizeSmartTags` 保留新值并淘汰旧值。

## 4. 安全模型

1. 服务绑定 `127.0.0.1`。HTTP 层仅接受指向 `127.0.0.1`、`localhost` 或 `[::1]` 的 Host，再校验 Bearer 令牌。
2. 配置保存在 `<userData>/mcp-config.json`。可用时通过 Electron `safeStorage` 保存 `tokenEncrypted`，否则可回退到 `tokenStorage: "plain"`。Linux 的 `basic_text` 后端只提供混淆。保护配置目录，不要将真实令牌提交到仓库或日志。
3. 只读模式拒绝所有变更工具。开启写入后，表中的普通写入无需逐项批准，仍受位置只读、路径、保护目录及目标冲突检查限制。位置根本身不能作为文件条目改名、删除、移动或打标。
4. 审批按 FIFO 排队，最多 8 个请求。队首展示后开始 60 秒计时。拒绝、超时或关停时未获批准的操作不执行。通过审批后重新核对写入权限。
5. 文件操作和授权范围详见[安全边界](./13-security.md)。批准添加位置会改变后续可访问的范围，应核对目录与只读选项。

## 5. 会话、部分成功与索引

- 每个请求体最多 4 MiB，每批最多 32 项。最多同时保留 32 个会话，达到上限时回收最久未用的会话，空闲 30 分钟后可回收。应用重启后需重新初始化会话。
- 添加位置串行执行。渲染层确认超时后先用 `whale_roots` 核对实际结果，避免重复添加。
- 文件改名、移动或复制成功但元数据写入失败时，`metadataFailures` 列出相应目标路径。回到[同步提示栏](./10-ui.md)单独补写。MCP 不提供跨卷移动的清理确认，请在应用中[核对两端文件](./02-file-io.md)。
- 文件和标签索引、正文索引独立报告状态。等待后台同步超时或重建失败时，查询可返回 `indexSyncPending: true` 与 `note`。先检查文件索引，再检查正文索引。位置没有监听时，外部变化可能需要手动重建。
- 完整重建成功后可清除相应失败状态，定向刷新不会清除整个位置的失败状态。索引不可用与目录为空须区分。详见[搜索与索引](./04-search-index.md)。

<a id="client"></a>

## 6. 外部客户端接入示例

默认端口为 7433，端口占用时服务可改用其他端口。以下为 Streamable HTTP 配置示例。复制设置页的实际 endpoint 与 token，端口或令牌变动后同步更新客户端。

```json
{
  "mcpServers": {
    "whaletag": {
      "type": "http",
      "url": "http://127.0.0.1:7433/mcp",
      "headers": { "Authorization": "Bearer <设置页复制的 token>" }
    }
  }
}
```

## 7. 验证入口

[HTTP 与工具测试](../src/main/mcp/mcp-http.test.ts)覆盖请求和访问限制，[配置测试](../src/main/mcp/mcp-config.test.ts)核对令牌存储与异常恢复，[审批测试](../src/main/mcp/mcp-approval.test.ts)核对排队和拒绝路径。实际批量写入、删除与审批应在隔离位置验证。
