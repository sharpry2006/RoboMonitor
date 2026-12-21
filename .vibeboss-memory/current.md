# 现状

## 项目概况
RoboMaster Monitor 1.0.0 · Node 24 零依赖 + 原生 ESM 前端 + node:sqlite。local 模式 127.0.0.1:8787；live 库已启用用户认证（bootstrap 需登录，`#/display` 未登录可看）。Git 仓库 `main`：`387dd98` 初始 → `fc44bf7` 表格增删 → `0082dcc` 块拖拽 → `d89cbe0` 无缝自动保存 → `c2f5093` 颜色/附件/右键 → `04a6b0b` 文档自动切换修复。

## V2 三支柱（Markdown Vault）
- `web/js/markdown.js`：frontmatter + 安全渲染（颜色 span 白名单、附件图片/链接）；13 项测试。
- `web/js/vault.js`：Markdown Vault（IndexedDB/localStorage + 本地文件夹；team/members/vehicles/tasks/docs；冲突副本；模板；导入导出；seedFromLegacy；附件 API `saveAttachment/getAttachment`，IDB v2 `attachments` store / localStorage `rm.vault.attachments.v1` / 文件夹 `attachments/`）；14 项测试。
- 三支柱页面：`#/display` 大屏、`#/tasks` 轻量任务、`#/docs` 文档归档；三者均自行监听 `onVaultChange`，不依赖 store 数据重建。

## 所见即所得（WYSIWYG）块编辑器（`web/js/rich-editor.js` + `pages/docs.js`）
- Block 模型 `paragraph/h1/h2/h3/bullet/numbered/todo/quote/code/divider/table`；导出 markdownToBlocks/blocksToMarkdown/inlineMarkdownToHtml/inlineHtmlToMarkdown/makeBlock/normalizeBlocks/splitBlockAt/mergeBlockIntoPrevious/indentBlock/moveBlock/表格行列增删纯函数/createRichEditor/mountRichEditor/TEXT_COLOR_PALETTE/HIGHLIGHT_COLOR_PALETTE 等。
- 基础行为：块级 contenteditable；Enter/Shift+Enter/Backspace/Delete/Tab/方向键；Markdown 快捷输入；粘贴纯文本拆段；斜杠菜单 14 项；富文本/浮层操作通过 `scheduleChange` → `onTouch` 标记宿主 `editorTouched`；`resolveMedia(path)` 把 `attachments/...` 解析为 dataURL 注入 DOM，序列化时用 `data-attach` 回写相对路径。
- **颜色/高亮**：`TEXT_COLOR_PALETTE`（自动/灰/红/橙/黄/绿/蓝/紫/粉/青）、`HIGHLIGHT_COLOR_PALETTE`（无/红/橙/黄/绿/蓝/紫/粉/灰 rgba）；Markdown `<span style="color:…;background-color:…">`；`sanitizeCssColor/sanitizeInlineStyle` 仅允许 hex/rgb/rgba 的 color/background-color，其他样式/属性剔除；顶部工具栏 A/▨、选区浮动工具栏、右键子菜单共用；默认色解包 span。
- **图片/文件附件**：Vault `attachments/att-<time>-<rand>-<safeName>`；`saveAttachment/getAttachment`；`mediaUrls` + `preloadMedia` + `resolveMedia`；`hydrateMedia` 将 `<img data-attach>`/`a.rm-attachment-link` 的 src/href 设为 dataURL 并保留 data-attach 供回写；工具栏按钮、`+` 菜单（13 项）、斜杠命令、粘贴图片、拖拽文件；`insertImage/insertAttachment` 默认以 `block:true` 插新段落，不替换选中文字；图片 ≤10MB、文件 ≤30MB；文件链接可下载。
- **右键菜单**：`.re-ctx-menu/.re-ctx-sub`（格式/颜色子菜单/链接/剪切复制粘贴/块操作/表格行列/只读仅复制）；mousedown preventDefault 保留选区，外点/Esc/滚动/resize 关闭。
- **飞书式交互（前轮）**：选区浮动工具栏、块左侧 `+`/`⋮⋮` 菜单与拖拽、大纲滚动联动（70ms、32% 阈值、触底最后标题）、表格工具条、无缝自动保存 `flushPendingSave()`（切换文档/wiki/新建/导入/seed/存储切换/离开路由/visibilitychange/pagehide 自动补存，无「放弃未保存的修改？」确认框；保存失败/冲突才中止；空标题回退大纲标题/首行/未命名文档；`AUTOSAVE_MS=600`；标题行单一轻量保存状态）。

## 文档自动切换根因与修复（2026-12-21，04a6b0b）
- **根因**：app.js 全局每 30s `refreshData('auto')` 在 store 数据有变化时（例如打印机 MQTT 进度/状态写入 printers/printJobs，或车辆自动在编写回）派发 `rm:data`，`rm:data` 监听器无条件 `renderRoute({preserveScroll:true})` 重建当前页面；`#/docs` 页面重挂载后 boot 会 `openDoc(S.docs[0])`（按 updatedAt 最近编辑的文档），导致停在旧文档一段时间后被切到最近更新的文档。CDP 复现：打开旧文档 A（clean、body 带换行）后 dispatch `rm:data`，页面被替换且 active 变为 B。
- **修复**：app.js `rm:data` 对 Vault 自管理页面（`docs/tasks/display`）只 `applyTheme/updateChrome`，不重建路由（这些页面已有 `onVaultChange`）。docs.js `flushPendingSave` 增加「未编辑且 clean」快速返回，避免切换/离开时因编辑器末尾换行规范化而产生无意义保存、改写 updatedAt/排序。CDP 复测：同一场景 active 保持 A、页面不替换；全量 266/266 + check-web 通过；提交 `04a6b0b`。

## 文档与仓库（2026-12-21）
- README/V2-PROPOSAL/CONTRACT §2/§3/§9/§11 已同步；AGENTS.md、spec/collaboration.md 单主控；新增 spec/editor-ux.md；测试基线 266（rich-editor 17、markdown 13、vault 14）。
- Git：`.gitignore` 忽略 `.vibeboss/`、`.tmp_analog/`、`.vault-check.out`、`data/`；空 `.vault-check.out` 已删除；`.tmp_analog/`（44MB 无关文件）保留且忽略待定；`.vibeboss-memory/` 跟踪。

## 验证
- `check-web` 38 JS 模块/157 相对导入/26 资源；全量 **266/266**；integration **19/19**。
- Chrome CDP：无缝自动保存/空标题回退/选区工具栏/块菜单/大纲滚动；颜色/高亮持久化与重开恢复、右键菜单/颜色子菜单、图片/文件插入/持久化/重开/下载、粘贴图片、`+` 菜单 13 项、自动切换复现与修复验证；0 控制台错误。
- live 数据：7 车（1 在编）、21 任务、9 队员、7 预算、15 流水、6 报销、5 项目、5 加工商、5 赞助商、39 打印任务、4 打印机；同步未配置、MQTT 开启、最近备份 2026-12-21 10:37。
- 已知限制：seed 模块进度 0%；公开大屏只读浏览器 Vault；附件不参与「导出全部」打包且删除文档不清理孤儿附件；不支持下划线/wiki 链接/表格拖拽/列宽/版本历史/评论/分栏/高亮块/多维表格；V2 截图未补；node/git 沙箱需放宽执行。

## 后续建议
- 编辑器：下划线、附件导出/清理、表格行列拖拽/列宽、版本历史/回收站、评论、分栏/高亮块；V2 截图补拍。
- 任务提醒/周报、按人默认视图；大屏公开只读快照。
