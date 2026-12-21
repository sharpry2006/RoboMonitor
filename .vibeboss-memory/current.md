# 现状

## 项目概况
RoboMaster Monitor 1.0.0 · Node 24 零依赖 + 原生 ESM 前端 + node:sqlite。local 模式 127.0.0.1:8787（已重启最新代码）。

## V2 三支柱（Markdown Vault）
- `docs/V2-PROPOSAL.md`：优化后的提示词、三支柱架构、Markdown 持久化与去中心化/冲突方案、路线图与验收清单。
- `web/js/markdown.js`：frontmatter 解析/序列化 + 安全 Markdown 渲染；`tests/markdown.test.mjs` 12 项。
- `web/js/vault.js`：Markdown Vault（IndexedDB/localStorage/File System Access；team/members/vehicles/tasks/docs；冲突副本；模板；导入导出；seedFromLegacy；`tests/vault.test.mjs` 13 项）。
- 三支柱页面：`#/display` 大屏展示（时钟/指标/车辆模块/任务总览/队员任务/全屏/自动刷新/未登录可看）、`#/tasks` 轻量任务（仅未完成/完成，日/周/月/赛季，多负责人，三视图，智能快捷输入，乐观更新，已完成折叠，键盘快捷键）、`#/docs` 文档归档（文件列表/搜索/文件夹/标签/模板/导入导出/存储切换/自动保存/冲突/大纲/阅读模式）。

## 本轮：所见即所得（WYSIWYG）文档编辑器（用户纠正 Markdown 源码编辑）
- `web/js/rich-editor.js`（141KB，rich-editor-core）：块编辑器内核，用户直接操作渲染后的正文，不看见 Markdown 语法。Block 模型：`paragraph/h1/h2/h3/bullet/numbered/todo/quote/code/divider/table`；`{id,type,html,text?,checked?,indent?,lang?,rows?,align?}`。导出 markdownToBlocks/blocksToMarkdown/inlineMarkdownToHtml/inlineHtmlToMarkdown/makeBlock/normalizeBlocks/splitBlockAt/mergeBlockIntoPrevious/indentBlock/createRichEditor/mountRichEditor/BLOCK_TYPES/BLOCK_META。
- 编辑器行为：块级 contenteditable；Enter 拆块/空列表退出/表格换格；Shift+Enter 换行；Backspace 合并/删块；Delete 合并；Tab 列表缩进 0..2/代码缩进/表格换格；方向键跨块；Markdown 快捷转换（# / - / 1. / [ ] / > / ``` / ---）；粘贴纯文本多行拆段、URL 包链接、拒绝富文本注入、图片提示；斜杠菜单（正文/标题/列表/待办/引用/代码/表格/分割线/链接）；工具栏 setBlockType/toggleInline/insertLink；只读/IME/undo-friendly；安全转义与白名单内联 HTML；类名 `.re-editor/.re-block[data-block-id]/.re-content/.re-list[data-list]/re-todo/re-code/re-table/re-divider/.re-slash/.re-link-pop`。
- `web/js/pages/docs.js` + `docs.css`（docs-wysiwyg-integration）：移除正文 textarea 与编辑/预览/分栏模式，改为 WYSIWYG 编辑面；大标题/元信息/属性抽屉；sticky 工具栏（块类型下拉+B/I/S/代码/链接+阅读/大纲/专注）；快捷键 Ctrl+B/I/K、Ctrl+1/2/3、Ctrl+Shift+7/8/9、Ctrl+S/Ctrl+Enter；自动保存 1200ms（带 baseRev，保存成功局部更新列表/状态，不重建编辑器/不丢光标）；冲突弹窗/外部变更/导入导出/模板/存储/seed 全保留；大纲 focusHeading/scrollToHeading；阅读模式只读；`tests/rich-editor.test.mjs` 14 项。
- 任务页（tasks-lite-pro）：精简统计条、智能快捷输入（@ # ! / 日期）、乐观勾选/局部更新、已完成折叠、N / / 1/2/3 快捷键、紧凑弹窗；`web/js/pages/tasks-lite.js` + CSS。
- 全局防闪屏：store.js bootstrap 数据签名比较（`auto` 刷新无变化不 emit/不重渲染）、app.js 同路由重渲染加 `.no-enter` 取消 pageIn 动画、主题按钮直接 PUT 不整页刷新、display.js 数据签名相同不重绘。

## 验证
- `check-web`：38 个 JS 模块、157 个相对导入、26 个资源通过。
- 全量测试 **261/261 通过**（含 markdown 12、vault 13、rich-editor 14、既有 222）。
- Chrome CDP 实测最终 WYSIWYG：6/6 通过（无 textarea、直接编辑正文、回车新建块、工具栏加粗生效、斜杠菜单 12 项、自动保存 Markdown `**加粗**` 且编辑面不显示 Markdown 星号、无控制台错误）；此前任务页 9/9（智能快捷输入、乐观勾选、防闪屏、编辑器工具栏/斜杠/自动保存）。
- 已知限制：旧数据 seed 车辆有 modules 但任务未归模块时进度显示 0%；公开大屏未登录只读浏览器 Vault；编辑器不支持图片上传/wiki 链接语法；`check-web` 在沙箱内需放宽执行。

## 后续建议
- 文档：图片粘贴/附件、表格行列增删与拖拽、块拖拽排序、版本历史、Markdown 规范校验、Git 集成；任务：提醒/周报、按人默认视图、跨赛季归档视图；大屏：公开只读快照/免登录接口。
