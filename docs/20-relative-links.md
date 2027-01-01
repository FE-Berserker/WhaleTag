← 返回 [plan.md](../plan.md)

# 20. Draw.io 与 Excalidraw 文件链接

## 存储规则

[路径工具](../src/extensions/shared/relpath.ts)以图表所在目录为基准。假设图表在 `project/plan.drawio`，目标在 `project/assets/logo.png`，盘上链接为 `./assets/logo.png`。将整个 `project/` 一起移动，内部相对关系仍然有效。

- 只转换同目录或子目录的文件链接。目录外目标保持绝对形式，移动后可能失效。网页链接保持原样。
- 保存时才转换符合条件的旧绝对链接。打开文件不会批量改写图库。
- 链接字段与图像内容分开处理。嵌入图像仍使用编辑器自己的数据格式，不能把嵌入数据直接替换为相对 URL。

## 两种编辑器如何解析

| 编辑器 | 打开与点击 | 保存 |
|---|---|---|
| [Draw.io](../src/extensions/drawio-editor/app.tsx) | 对解码后的 XML 调用 [rewriteDrawioLinksToAbsolute](../src/extensions/drawio-editor/drop-xml.ts)，将本地相对链接还原为 `file://`，避免相对 iframe 地址打开。 | `rewriteDrawioLinksToRelative` 转换目录内的 `UserObject` 和 `mxCell` 链接。 |
| [Excalidraw](../src/extensions/excalidraw-editor/app.tsx) | 场景保留 `element.link`，点击时由 `onLinkOpen` 调用 [linkToAbsolute](../src/extensions/excalidraw-editor/excalidraw-links.ts) 后转给宿主。 | 处理场景中的文件链接，保留目录外地址。 |

两者都由[扩展宿主](./07-extensions.md)转发打开请求，受[主进程访问边界](./13-security.md)约束。

## 验证范围

- ✅ [路径转换](../src/extensions/shared/relpath.test.ts)、[Draw.io XML](../src/extensions/drawio-editor/drop-xml.test.ts) 和 [Excalidraw 场景](../src/extensions/excalidraw-editor/excalidraw-links.test.ts)有单元测试。
- [ ] 实机移动目录回归。在隔离样例中分别拖入目录内外文件，保存检查链接，整体移动后重新授权并打开，点击确认目标。再用旧的绝对链接文件验证保存时的转换。
