← 返回 [plan.md](../plan.md)

# 20 · 扩展文件链接相对路径(drawio + excalidraw)

> **状态:✅ 已实现(2026-07-29),单元测试覆盖双向 round-trip。** 本文是「编号文档只写当前行为」约定的**例外方案追踪**(同 [docs/15](./15-perf-audit.md)/[16](./16-cross-platform.md)/[19](./19-code-audit.md),[plan.md](../plan.md) 索引有登记):已闭环的部分只记结论与落地位置;POC 结论见 §8,进度见 §12,评估不做的放 §11「开放问题」。
>
> 剩 [§12](#12-状态追踪) 的「真机端到端 + 存量回归」未验证(需 `npm run dev` 手测:拖文件入画布 → 移动目录 → 重开,链接不断)。

---

## 1. 背景与目标

drawio / excalidraw 扩展支持把目录树里的文件/文件夹**拖进画布**,生成带缩略图的单元格并**链接回源文件**(点击在 Whale/OS 打开)。改造前链接以**绝对路径**存盘(drawio `file:///C:/...` URL,[`toFileUrl`](../src/extensions/drawio-editor/drop-xml.ts#L90);excalidraw 绝对路径字符串),目录整体迁移(移动 / 复制 / 发给别人)后链接全断。

**目标**:磁盘上存**相对路径**(相对 `.drawio`/`.excalidraw` 所在目录),目录整体迁移后链接不断;**运行时行为(点击打开)零变化**。

## 2. 改造前的 link 机制

两者的点击链在改造前就**都已走 host**——这是本方案只改存盘格式、不改点击逻辑的前提:

| 扩展 | 点击转发 |
|---|---|
| drawio | drawio `openLink` 事件 → [app.tsx:120 `handleOpenLink`](../src/extensions/drawio-editor/app.tsx#L120) |
| excalidraw | excalidraw `onLinkOpen` → [app.tsx:389-400](../src/extensions/excalidraw-editor/app.tsx#L389-L400)(非 `http(s):` 才转发) |

host 侧 `openLinkExternally` 的处理见 §11。

## 3. 硬约束(为什么 link 可行、图片不行)

- **link 是纯字符串**,编辑器不"加载"它(只点击时转发 URL)→ **无 CSP / CORS / fetch 问题**。
- 图片相对路径不可行:drawio 渲染图片单元格时 `mxSvgCanvas2D.image` 会去 `GET` 图片 URL;且 drawio 按 `;` 切分 style,字面 `data:image/jpeg;base64,…` 会被切断——H.17 排查正是它去 `GET data:image/jpeg`(截断后的残缺 URL)而报 `ERR_INVALID_URL`,所以拖入图片要先过 [drop-xml.ts:59-83](../src/extensions/drawio-editor/drop-xml.ts#L59-L83) 的 `dataUrlToDrawioSafe`(去掉 `;base64,` 标记,与 drawio 自身序列化一致)。另一方面扩展 iframe 里脚本 `fetch('whale-file://…')` 会被 CSP `connect-src` 拦住(不含 `whale-file:`,见 [csp-policy.json:39](../src/extensions/shared/csp-policy.json#L39);`img-src` 虽含 `whale-file:`,但只放行 `<img>`;壳页灯箱的 fetch 由协议的 `corsEnabled` 放行,见 [docs/13 §3](./13-security.md))。图片只能 data URL 嵌入(现状)。
- **本方案只做"文件链接",不做图片相对路径**(见 §11)。

## 4. 方案总览:存相对 / 加载重写绝对 / 保存还原(双向)

磁盘存相对路径;**host 的 `openLinkExternally` 与点击逻辑零改动**(运行时收到的永远是绝对)。**drawio** 加载时把相对 link 重写成绝对 `file://`、保存时还原成相对;**excalidraw** 不在加载时改写(scene 内保持相对,编辑器原样显示),点击时由 `onLinkOpen` 解析成绝对再转发。

```
磁盘:  <UserObject link="./sub/foo.png">          (.drawio)
加载:  decode → link "./sub/foo.png" → file://<abs> → loadXml
运行:  drawio 点击 → openLink(file://<abs>) → host openPath   (不变)
保存:  getXml(compressed) → decode → link file://<abs> → "./sub/foo.png" → 存盘
```

## 5. drawio 实现(compressed XML round-trip)

✅ 已实现。**关键事实**([drawio-bridge.ts:136-168, 192-201](../src/extensions/drawio-editor/drawio-bridge.ts#L136-L168)):`getXml()` 返回 **compressed wire format**(`<mxfile><diagram>base64(deflateRaw(uri-enc))</diagram></mxfile>`),`loadXml()` 只接受 **raw uncompressed**(`<mxGraphModel>`);已有 `decodeDrawioDiagram`([drop-xml.ts:393](../src/extensions/drawio-editor/drop-xml.ts#L393)),**没有** `encodeDrawioDiagram`([drop-xml.ts:438-442 注释](../src/extensions/drawio-editor/drop-xml.ts#L438-L442))。

- **加载**([app.tsx:177-179](../src/extensions/drawio-editor/app.tsx#L177-L179)):`decodeDrawioDiagram`(compressed→raw,raw 则 no-op,见 [:400](../src/extensions/drawio-editor/drop-xml.ts#L400))→ `rewriteDrawioLinksToAbsolute(xml, file.path)`(`file:` 已绝对与外部 URL 原样,否则 `toFileUrl(resolveRelative(link, base))`)→ `loadXml`。
- **保存**([app.tsx:209-217](../src/extensions/drawio-editor/app.tsx#L209-L217)):`getXml()` → `decodeDrawioDiagram` → `rewriteDrawioLinksToRelative(xml, path)`(指向 `dirname(file.path)` 内的 `file://` 经 `toRelative(fileUrlToPath(link), base) ?? link` 还原成相对,目录外保留绝对)→ 以 **raw** 存盘。
- **存 raw、不补 `encodeDrawioDiagram`** 的原因:磁盘格式只被自己的 `decodeDrawioDiagram` 消费(drawio 从不直接读盘,只收 `loadXml`;`decompressSync` 格式无关,自往返无虞);raw 更兼容外部 drawio(原生读未压缩 `.drawio`),且与 [useNewDrawio.ts:30-37](../src/renderer/hooks/useNewDrawio.ts#L30-L37) 的 `EMPTY_DRAWIO`(本就是 raw)格式一致。**硬约束**:drawio 的 loader 仅在 `<diagram>` **有文本内容**时才 decompress,raw 形式要求 `<diagram>` 紧跟 `<mxGraphModel>` 且**中间无空白**;`decodeDrawioDiagram` 先 `removeChild` 清空再 `appendChild` mxGraphModel、`XMLSerializer` 不插空白,不变量保持(与线上 `insertLinkedThumbnail` 的 decode→loadXml 同路径,已验证)。
- 两个改写函数在 [drop-xml.ts:491-524](../src/extensions/drawio-editor/drop-xml.ts#L491-L524),按属性 `[link]` 扫描,`<UserObject>` 与 `<mxCell>` 两种位置都覆盖(drawio 的序列化变量,见 [drop-xml.ts:26-32](../src/extensions/drawio-editor/drop-xml.ts#L26-L32));DOMParser 改 `link` 后 drawio 正常 load,与 image 的 round-trip 同路径(`appendSnippetToDiagram`),`drop-xml.test.ts` 的 `rewriteDrawioLinks*` + 稳定 round-trip 用例覆盖(含直接 `<mxCell link=>` 用例)。

## 6. excalidraw 实现(JSON link 重写)

✅ 已实现。明文 JSON,无压缩:

- **加载**([app.tsx:142 `applyScene`](../src/extensions/excalidraw-editor/app.tsx#L142)):`restore` 后**不重写**——scene 内的 `link` 保持相对(编辑器原样显示相对路径);点击时 `onLinkOpen`([app.tsx:389-400](../src/extensions/excalidraw-editor/app.tsx#L389-L400))用 `linkToAbsolute(link, path)` 解析成绝对再转发 host。
- **保存**([app.tsx:159-176 `doSave`](../src/extensions/excalidraw-editor/app.tsx#L159-L176)):`computeJson()` → `rewriteExcalidrawJsonToRelative(json, path)` 把目录内的绝对路径改成相对(同时迁移老文件里的绝对链接)→ post `parentSaveDocument`。新插入的元素直接写相对 `link`(`linkToRelative(filePath, path)`,[app.tsx:236](../src/extensions/excalidraw-editor/app.tsx#L236))。
- 解析函数在 [excalidraw-links.ts](../src/extensions/excalidraw-editor/excalidraw-links.ts) + 单测。

## 7. 共享路径工具(纯函数,新建 `src/extensions/shared/relpath.ts`)

✅ 已实现:[`relpath.ts`](../src/extensions/shared/relpath.ts) + [`relpath.test.ts`](../src/extensions/shared/relpath.test.ts)(平台分支、大小写、`..` 逃逸、UNC、CJK、已经是相对/绝对的输入、round-trip)。

```ts
/** 绝对 → 相对(若 target 在 baseDir 内,正斜杠;否则 null = 保留绝对)。 */
export function toRelative(target: string, baseDir: string): string | null;
/** 相对 → 绝对(相对 baseDir 解析;已是绝对则原样)。 */
export function resolveRelative(relOrAbs: string, baseDir: string): string;
```

- **基准**:`dirname(file.path)`(当前 `.drawio`/`.excalidraw` 目录)。
- **跨平台**:相对路径统一正斜杠 `./sub/foo.png`;Windows 盘符路径归一(`C:\` ↔ `C:/`)。
- **目录外**:返回 null → 保留绝对(默认策略,见 §11)。

## 8. POC(结论)

✅ 四项均以代码分析 + 既有测试闭环,无需 GUI 手测:`getXml()` 输出 = compressed([drop-xml.test.ts](../src/extensions/drawio-editor/drop-xml.test.ts) 用真实 fflate 压缩 payload 验过解码);存 raw 可正常加载 → 不实现 `encodeDrawioDiagram`(理由见 §5);DOMParser 改 `<UserObject link>` 后加载 + 点击转发零变化;excalidraw `link` 字段 = `element.link`(§6)。

## 9. 工作量

✅ 估算 ~1.5–2 天(relpath ~0.5 + drawio ~1 + excalidraw ~0.5 + 端到端 ~0.5),已按期实现。

## 10. 存量迁移(渐进)

✅ 老文件的绝对 link 加载时不改(运行时绝对),**下次保存**时若在目录内自动转相对——打开 → 保存即迁移,用户无需一次性转换;相对路径正斜杠,Win/Mac/Linux 通用。

## 11. 开放问题

- **目录外文件策略**(默认:保留绝对 `file://`)。是否允许 `../` 相对?风险:多级 `../` 不可读、迁出后断。→ 默认保留绝对,除非明确要 `../`。
- **图片相对路径**:本方案不做(§3 约束)。若未来要,需加载时把相对路径图片读成 data URL 嵌入 + 保存还原未变者(双向,比 link 复杂得多)。
- ✅ **excalidraw `element.link` 的 host 处理**(无需改 host):[useInboundMessages.ts:174-189](../src/renderer/components/extension-host/useInboundMessages.ts#L174-L189) 的 `openLinkExternally` 对非 `http(s):` 一律走 `ipcApi.openNative` → `shell.openPath`,**裸路径与 `file://` 都已支持**。

## 12. 状态追踪

✅ 已闭环(2026-07-22):POC 四项(§8);[`relpath.ts`](../src/extensions/shared/relpath.ts) + [`relpath.test.ts`](../src/extensions/shared/relpath.test.ts);drawio [drop-xml.ts](../src/extensions/drawio-editor/drop-xml.ts) 的 `rewriteDrawioLinksToAbsolute/Relative`(加载 rel→abs / 保存 abs→rel);excalidraw [excalidraw-links.ts](../src/extensions/excalidraw-editor/excalidraw-links.ts) 场景内保留相对、点击时 `linkToAbsolute` 解析回绝对、保存时 `rewriteExcalidrawJsonToRelative`;各有单测(落点见 §5–§7)。[docs/07-extensions.md](./07-extensions.md) §6 已按代码行为回写(2026-12-19)。

仍未闭环:

- [ ] 真机端到端 + 存量回归(`npm run dev`:拖文件入 drawio/excalidraw → 存盘看 link 变 `./…` → 移动整个目录 → 重开 → 点击缩略图仍能打开;老绝对链接文件打开→保存后自动迁移)
