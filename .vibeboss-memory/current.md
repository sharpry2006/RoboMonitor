# 现状

## 项目概况
RoboMaster Monitor 1.0.0 · Node 24 零依赖 + 原生 ESM 前端 + node:sqlite。local 模式 127.0.0.1:8787；live 库已启用用户认证（bootstrap 需登录，`#/display` 未登录可看）。Git 仓库 `main`：`387dd98` 初始 → `fc44bf7` 表格增删 → `0082dcc` 块拖拽 → `d89cbe0` 无缝自动保存/飞书交互 → `c2f5093` 颜色/图片/文件附件/右键菜单。

## V2 三支柱（Markdown Vault）
- `docs/V2-PROPOSAL.md`：三支柱架构、Markdown 持久化/冲突方案、验收清单（P0 已勾选）。
- `web/js/markdown.js`：frontmatter + 安全渲染（支持颜色 span 白名单、附件图片/链接）；`tests/markdown.test.mjs` 13 项。
- `web/js/vault.js`：Markdown Vault（浏览器 IndexedDB/localStorage + 本地文件夹；team/members/vehicles/tasks/docs；冲突副本；模板；导入导出；seedFromLegacy；**附件 API `saveAttachment/getAttachment`，IDB v2 `attachments` store / localStorage `rm.vault.attachments.v1` / 文件夹 `attachments/` 真实文件**）；`tests/vault.test.mjs` 14 项。
- 三支柱页面：`#/display` 大屏、`#/tasks` 轻量任务、`#/docs` 文档归档。

## 所见即所得（WYSIWYG）块编辑器（`web/js/rich-editor.js` + `pages/docs.js`）
- Block 模型 `paragraph/h1/h2/h3/bullet/numbered/todo/quote/code/divider/table`；导出 markdownToBlocks/blocksToMarkdown/inlineMarkdownToHtml/inlineHtmlToMarkdown/makeBlock/normalizeBlocks/splitBlockAt/mergeBlockIntoPrevious/indentBlock/moveBlock/表格行列增删纯函数/createRichEditor/mountRichEditor/TEXT_COLOR_PALETTE/HIGHLIGHT_COLOR_PALETTE 等。
- 基础行为：块级 contenteditable；Enter/Shift+Enter/Backspace/Delete/Tab/方向键；Markdown 快捷输入；粘贴纯文本拆段；斜杠菜单（现 14 项含图片/文件）；只读/IME；`onTouch` 在 scheduleChange 时通知宿主标记 touched；`resolveMedia(path)` 把 `attachments/...` 解析为 dataURL 注入 DOM，`serializeEditableHtml` 用 `data-attach` 回写相对路径。
- **颜色与高亮**：`TEXT_COLOR_PALETTE`（自动/灰/红/橙/黄/绿/蓝/紫/粉/青）、`HIGHLIGHT_COLOR_PALETTE`（无/红/橙/黄/绿/蓝/紫/粉/灰 rgba）；Markdown 持久化为 `<span style="color:…;background-color:…">…</span>`；`sanitizeCssColor/sanitizeInlineStyle` 仅允许 hex/rgb/rgba 的 color/background-color，其他样式与属性剔除；顶部工具栏 A/▨ 按钮、选区浮动工具栏 A/▨ 按钮和右键子菜单共用 `openColorPicker/applyColor/toggleInlineColor`；移除颜色选择“自动/无”只解包对应样式 span。
- **图片与文件附件**：Vault `attachments/att-<time>-<rand>-<safeName>`；`saveAttachment({name,mime,size,dataUrl})`、`getAttachment(path)`；docs.js `mediaUrls` 缓存 + `preloadMedia` 在打开/外部更新文档前加载；`hydrateMedia` 将 `<img data-attach>`/`a.rm-attachment-link` 的 src/href 设为 dataURL 并保留 `data-attach` 供 Markdown 回写；图片/文件通过工具栏按钮、`+` 插入菜单（13 项）、斜杠命令、粘贴图片（`onPasteFiles` + `captureInsertPoint`）、拖拽到编辑器（docs onDrop 按类型分流）、`insertImage/insertAttachment`（选择区外/工具栏默认以 `block:true` 新段落插入，避免替换已选文字）；限制图片 ≤10MB、文件 ≤30MB；Markdown `![alt](attachments/…)`、`[name](attachments/…)`。
- **右键上下文菜单**：`.re-ctx-menu` + `.re-ctx-sub`（fixed 定位，mousedown preventDefault 保留选区）；格式（加粗/斜体/删除线/行内代码/清除格式）、文字颜色/背景高亮子菜单、链接、剪切/复制/粘贴、块操作（上移/下移/复制/下方插入/删除）、表格行列操作；点击外部/Esc/滚动/resize 关闭；只读时仅保留复制。
- **飞书式交互（前轮）**：选区浮动工具栏 `.re-sel-tools`；块左侧 `+`/`⋮⋮` 菜单（`.re-block-menu`）与原生拖拽；大纲滚动联动（70ms 防抖、视口 32% 阈值、触底最后标题）；表格工具条 `.re-table-tools`；无缝自动保存 `flushPendingSave()`（切换文档/wiki/新建/导入/seed/存储切换/离开路由/visibilitychange/pagehide 自动补存，无「放弃未保存的修改？」确认框；保存失败/冲突才中止；空标题回退首个大纲标题/首行/未命名文档；`AUTOSAVE_MS=600`；标题行单一轻量保存状态）。

## 文档与仓库（2026-12-21）
- README/V2-PROPOSAL/CONTRACT §2/§3/§9/§11 已同步（V2、认证、颜色/附件/右键菜单、测试基线 266）；`AGENTS.md`、`spec/collaboration.md` 单主控；新增 `spec/editor-ux.md`。
- Git：`.gitignore` 忽略 `.vibeboss/`、`.tmp_analog/`、`.vault-check.out`、`data/`；已删除空 `.vault-check.out`；`.tmp_analog/`（44MB 无关文件）保留且忽略待定；`.vibeboss-memory/` 跟踪。

## 验证
- `check-web`：38 JS 模块、157 相对导入、26 资源通过。
- 全量测试 **266/266 通过**（26 文件；rich-editor 17、markdown 13、vault 14）；`integration-sync` 19/19 通过。
- Chrome CDP（临时 local + 独立临时 DB/Chrome profile）验证：无缝自动保存/空标题回退/选区工具栏/块菜单/大纲滚动全部通过；本轮新增验证全部通过：工具栏文字颜色（红 `rgb(245,74,69)`）、背景高亮（`rgba(255,214,10,0.28)`）、Markdown span 持久化与重新打开恢复、右键菜单（16 项 + 颜色子菜单蓝色应用）、图片/文件通过隐藏 input 插入并持久化+重新打开恢复+下载属性、合成 ClipboardEvent 粘贴图片、`+` 菜单 13 项含图片/文件、选区工具栏含颜色/高亮按钮，0 控制台错误。
- 已知限制：seed 模块进度 0%；公开大屏只读浏览器 Vault；附件暂不参与「导出全部」打包且删除文档不清理孤儿附件；不支持下划线、wiki 链接语法、表格拖拽/列宽、版本历史、评论、分栏/高亮块/多维表格；V2 页面截图未补；node/git 在沙箱需放宽执行。

## 后续建议
- 编辑器：下划线、附件导出/清理、表格行列拖拽/列宽、版本历史/回收站、评论、分栏/高亮块。
- 任务提醒/周报、按人默认视图；大屏公开只读快照；V2 截图补拍。
