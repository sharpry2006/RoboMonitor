# 现状

## 项目概况
RoboMaster Monitor 1.0.0 · Node 24 零依赖 + 原生 ESM 前端 + node:sqlite。local 模式 127.0.0.1:8787（已重启最新代码）；live 库已启用用户认证（bootstrap 需登录，`#/display` 未登录可看）。Git 仓库 `main`：`387dd98` 初始提交（含文档同步）→ `6052690`/`1a7198b` 记忆 → `fc44bf7` 表格行列增删 → `0082dcc` 块拖拽排序。

## V2 三支柱（Markdown Vault）
- `docs/V2-PROPOSAL.md`：优化后的提示词、三支柱架构、Markdown 持久化与去中心化/冲突方案、路线图与验收清单（P0 已勾选验收）。
- `web/js/markdown.js`：frontmatter 解析/序列化 + 安全 Markdown 渲染；`tests/markdown.test.mjs` 12 项。
- `web/js/vault.js`：Markdown Vault（IndexedDB/localStorage/File System Access；team/members/vehicles/tasks/docs；冲突副本；模板；导入导出；seedFromLegacy；`tests/vault.test.mjs` 13 项）。
- 三支柱页面：`#/display` 大屏展示（时钟/指标/车辆模块/任务总览/队员任务/全屏/自动刷新/未登录可看）、`#/tasks` 轻量任务（仅未完成/完成，日/周/月/赛季，多负责人，三视图，智能快捷输入，乐观更新，已完成折叠，键盘快捷键）、`#/docs` 文档归档（文件列表/搜索/文件夹/标签/模板/导入导出/存储切换/自动保存/冲突/大纲/阅读模式）。

## 所见即所得（WYSIWYG）文档编辑器
- `web/js/rich-editor.js`（rich-editor-core）：块编辑器内核，用户直接操作渲染后的正文，不看见 Markdown 语法。Block 模型：`paragraph/h1/h2/h3/bullet/numbered/todo/quote/code/divider/table`；`{id,type,html,text?,checked?,indent?,lang?,rows?,align?}`。导出 markdownToBlocks/blocksToMarkdown/inlineMarkdownToHtml/inlineHtmlToMarkdown/makeBlock/normalizeBlocks/splitBlockAt/mergeBlockIntoPrevious/indentBlock/moveBlock/createRichEditor/mountRichEditor/BLOCK_TYPES/BLOCK_META 及表格增删纯函数。
- 编辑器行为：块级 contenteditable；Enter 拆块/空列表退出/表格换格；Shift+Enter 换行；Backspace 合并/删块；Delete 合并；Tab 列表缩进 0..2/代码缩进/表格换格；方向键跨块；Markdown 快捷转换（# / - / 1. / [ ] / > / ``` / ---）；粘贴纯文本多行拆段、URL 包链接、拒绝富文本注入、图片提示；斜杠菜单（正文/标题/列表/待办/引用/代码/表格/分割线/链接）；工具栏 setBlockType/toggleInline/insertLink；只读/IME/undo-friendly；安全转义与白名单内联 HTML；类名 `.re-editor/.re-block[data-block-id]/.re-content/.re-list[data-list]/re-todo/re-code/re-table/re-divider/.re-slash/.re-link-pop`。
- `web/js/pages/docs.js` + `docs.css`（docs-wysiwyg-integration）：移除正文 textarea 与编辑/预览/分栏模式，改为 WYSIWYG 编辑面；大标题/元信息/属性抽屉；sticky 工具栏（块类型下拉+B/I/S/代码/链接+阅读/大纲/专注）；快捷键 Ctrl+B/I/K、Ctrl+1/2/3、Ctrl+Shift+7/8/9、Ctrl+S/Ctrl+Enter；自动保存 1200ms（带 baseRev，保存成功局部更新列表/状态，不重建编辑器/不丢光标）；冲突弹窗/外部变更/导入导出/模板/存储/seed 全保留；大纲 focusHeading/scrollToHeading；阅读模式只读；`tests/rich-editor.test.mjs` 16 项。
- 任务页（tasks-lite-pro）：精简统计条、智能快捷输入（@ # ! / 日期）、乐观勾选/局部更新、已完成折叠、N / / 1/2/3 快捷键、紧凑弹窗；`web/js/pages/tasks-lite.js` + CSS。
- 全局防闪屏：store.js bootstrap 数据签名比较（`auto` 刷新无变化不 emit/不重渲染）、app.js 同路由重渲染加 `.no-enter` 取消 pageIn 动画、主题按钮直接 PUT 不整页刷新、display.js 数据签名相同不重绘。

## P1 编辑器增强（2026-12-21）
- **表格行列增删（已交付 `fc44bf7`）**：纯函数 `insertTableRow/removeTableRow/insertTableColumn/removeTableColumn`（不可变、保持矩形与对齐、最少 1 行 1 列、最多 32 列、非法返回 null）；表格 DOM 为 `.re-table-wrap > .re-table-tools + .re-table-scroll > table`，工具条 `data-table-action`（add-row/add-col/del-row/del-col）以当前单元格为基准（下方插行/右侧插列/删当前行列），mousedown preventDefault 保留选区，操作后重建并聚焦目标单元格；只读隐藏工具条；`docs.css` 新增 `.re-table-tool*`；测试第 15 项；Chrome CDP 通过。
- **块拖拽排序（已交付 `0082dcc`）**：纯函数 `moveBlock(blocks, blockId, toIndex)`（返回新数组、越界钳制、不修改入参）；每个 `.re-block` 左侧有 `.re-block-drag` 手柄（draggable，`⋮⋮`，只读隐藏），事件 dragstart/dragover/drop/dragend 支持跨块上下移动（.is-dragging、.is-drop-before/after 指示线），移动后 `ensureTrailingEditable` 维护末尾可编辑段落；`docs.css` `.re-blocks` 左侧留 24px 与手柄/指示线样式；测试第 16 项；Chrome CDP 通过（A→C 之后、表格→B 之前、自拖无变化、只读、无控制台错误）。
- 待做：图片粘贴/附件、表格行列拖拽/列宽调整、版本历史；V2 页面截图补拍；任务提醒/周报；大屏公开只读快照。

## 文档与仓库（2026-12-21 完成）
- README 已对齐现状：V2 三支柱、WYSIWYG（含表格行列增删、块拖拽排序）、用户认证与角色权限、赛季与归档、15 路由功能地图、架构/项目结构、测试基线、已知限制与 V2 独立存储说明。
- `docs/V2-PROPOSAL.md` 验收清单全部勾选并注 P0 交付；`docs/CONTRACT.md` §2/§3/§9/§11 更新；`AGENTS.md` 与 `spec/collaboration.md` 改为单主控。
- Git：`.gitignore` 新增 `.vibeboss/`、`.tmp_analog/`、`.vault-check.out`；删除空文件 `.vault-check.out`；`.tmp_analog/`（44MB 无关 PDF/截图/脚本）保留且忽略，待用户决定是否删除；`.vibeboss-memory/` 已纳入 Git 跟踪。

## 验证
- `check-web`：38 个 JS 模块、157 个相对导入、26 个资源通过。
- 全量测试 **263/263 通过**（26 个测试文件，rich-editor 16 项）；`integration-sync.mjs` **19/19 通过**。
- Chrome CDP 实测 WYSIWYG：6/6；任务页 9/9；表格行列增删与只读、块拖拽排序验证通过。
- live 数据：7 车（1 正式在编）、21 任务、9 队员、7 预算、15 流水、6 报销、5 项目、5 加工商、5 赞助商、39 打印任务、4 打印机；同步未配置、MQTT 开启、最近备份 2026-12-21 10:37。
- 已知限制：旧数据 seed 车辆有 modules 但任务未归模块时进度显示 0%；公开大屏未登录只读浏览器 Vault；编辑器暂不支持图片上传/附件、wiki 链接语法、表格行列拖拽/列宽调整、版本历史；V2 页面截图未补；`node`/`git` 在沙箱内需放宽执行（danger-full-access）。
