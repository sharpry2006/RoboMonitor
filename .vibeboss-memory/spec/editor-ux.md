# 编辑器体验规范（飞书式 WYSIWYG）

## 自动保存（不可回归）
- 所有编辑相关的文档切换/离开动作必须先 `await flushPendingSave()` 再继续：`openDoc`（含 wiki 链接）、新建文档、导入 Markdown、从现有数据 seed、存储切换、离开 `/docs` 路由（`app.js` cleanup 必须 await）、`visibilitychange=hidden`、`pagehide`。
- 正常切换文档禁止弹出「放弃未保存的修改？」确认框；仅在保存失败或检测到外部修改冲突（生成冲突副本并弹冲突弹窗）时中止切换、保留当前文档并提示；保存失败必须可重试（点击保存状态按钮 / Ctrl+S）。
- 自动保存防抖 `AUTOSAVE_MS = 600`；空标题自动回退：首个大纲标题 → 首行正文 → `未命名文档`；保存成功只局部更新列表/状态，不重建编辑器 DOM，不丢光标/选区/滚动位置。
- `flushPendingSave` 对「未编辑且 clean」快速返回（`!editorTouched && !S.saving && !isDirty()`），避免编辑器末尾换行规范化触发无意义保存、改写 updatedAt/排序。
- 富文本/浮层变更必须经 rich-editor `scheduleChange` → `onTouch` 桥接使宿主 `editorTouched=true`（弹窗/浮层在 mount 外部点击也能保存）。
- 破坏性显式操作保留确认：删除文档、横幅「重新加载当前文档」；保存状态 UI 仅标题行一个轻量按钮。

## 页面生命周期与全局数据事件（踩坑）
- `rm:data` 是全局 store 数据事件（后台 `refreshData('auto')` 在数据变化时派发，例如打印机 MQTT 进度/状态、自动在编写回）。
- Vault 自管理页面 `docs` / `tasks` / `display` **不得因 `rm:data` 调用 renderRoute 重建**：docs 重挂载 boot 会 `openDoc(S.docs[0])`（按 updatedAt 最近编辑）导致用户停在旧文档一段时间后被自动切换。app.js 对这三条路由仅 `applyTheme/updateChrome`，不重建。
- Vault 页面数据更新走各自 `onVaultChange`；store 自有页面才响应 `rm:data` 重渲染。

## 编辑器交互（WYSIWYG）
- 选区非空时浮出 `.re-sel-tools`（加粗/斜体/删除线/行内代码/链接/文字颜色/背景高亮/清除格式），fixed 定位在选区上方或下方；`mousedown` preventDefault 保留选区；只读、代码块、斜杠菜单、链接弹窗、块菜单、取色器打开时隐藏；滚动/resize 隐藏。
- 每个 `.re-block` 左侧有 `+`（`.re-block-add`，打开 `.re-block-menu` 插入菜单：11 类块 + 图片/文件，插入到当前块下方）与 `⋮⋮`（`.re-block-drag`，原生拖拽排序；点击打开块操作菜单：上移/下移/复制块/在下方插入/删除块）；只读时两者隐藏并禁止操作。
- 表格块 `.re-table-tools`：＋行/＋列/－行/－列；以当前单元格为基准；至少 1 行 1 列、最多 32 列。
- 大纲默认展开；滚动时 70ms 防抖同步当前章节（视口约 32% 阈值；触底选最后标题）；点击大纲项跳转并高亮。
- 右键上下文菜单 `.re-ctx-menu` + `.re-ctx-sub`：格式、文字颜色/背景高亮子菜单、链接、剪切/复制/粘贴、块操作、表格行列操作；mousedown preventDefault 保留选区；点击外部/Esc/滚动/resize 关闭；只读仅复制。

## 颜色 / 图片 / 附件
- 颜色用 Markdown `span`：`<span style="color:#hex|rgb|rgba;background-color:…">`；入参只允许 `color`/`background-color` + hex/rgb/rgba；其他 CSS/属性（onclick/url/expression 等）剔除；默认色为解包对应样式 span。
- 附件路径固定 `attachments/att-<time>-<rand>-<safeName>`；`saveAttachment({name,mime,size,dataUrl})` / `getAttachment(path)`；浏览器 Vault 存 IndexedDB `attachments` object store（IDB_VERSION=2）或 localStorage `rm.vault.attachments.v1`；本地文件夹 Vault 写真实二进制文件到 `attachments/`；附件不进入 `listDocs` / 同步集合 / `export`；图片引用 `![alt](attachments/…)`，文件引用 `[name](attachments/…)`。
- 编辑态由 `hydrateMedia` 通过 `resolveMedia(path)` 注入 dataURL 并写 `data-attach`；序列化时只用 `data-attach` 回写相对路径，禁止把 `data:`/`blob:` 持久化到 Markdown；`data:image` 仍被 Markdown 解析拒绝；附件大小限制图片 10MB、文件 30MB；工具栏插入默认 `block:true` 新段落，不替换已选文字，粘贴图片按插入点内联。
- 安全边界：所有插入/转换仍走 `sanitizeInlineHtml` 白名单；CSP 保持 `script-src 'self'`，无内联事件处理器。

## 验证要求
- 每次编辑器改动跑 `node scripts/check-web.mjs` 与 `node --test`（当前基线 266/266）。
- 页面交互用无头 Chrome CDP 验证：自动保存无弹窗、选区工具栏、块菜单、表格增删/拖拽、大纲滚动、颜色/高亮与 Markdown span 持久化、右键菜单与子菜单、图片/文件附件插入/持久化/重开恢复/下载属性、粘贴图片、`rm:data` 不切文档、只读、0 控制台错误。
- 临时验证脚本放 `data/`（已忽略），验证完删除；不提交截图/临时脚本。
