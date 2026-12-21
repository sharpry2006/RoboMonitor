# RoboMaster 战情台 V2 · Markdown 三支柱方案

> 本文件先把用户口语化需求整理为可执行的产品需求（优化后的提示词），再给出信息架构、Markdown 持久化、去中心化疑点解决方案、路线图与验收清单。

## 1. 优化后的提示词（Refined Prompt）

**背景**：RoboMaster 战队现有战情台功能繁杂（车辆、采购、财务、打印、维护、登录权限等），但日常真正高频的是「给大屏看进度」「队员之间派活/打卡」「把资料按规范沉淀归档」。本轮希望平台**整体以 Markdown 作为持久化载体**，轻量、可移植、可离线，不再强依赖中心服务器。

**目标用户**：战队队长/组负责人（布置任务、看全局）、队员（领取并完成自己的任务、写文档）、参观者/赞助商/指导老师（看大屏）、运营/宣传（维护归档资料）。

**三大支柱**

1. **对外展示大屏 `#/display`**：只读、高对比、大字号的展示模式，适合 1920×1080 及以上屏幕。展示队伍当前赛季、整体进度、各车辆/模块进度、任务总览（按日/周/月/赛季完成情况）、每位队员负责的任务及完成状态、最近完成/逾期重点、文档归档数量；支持实时时钟、自动刷新、全屏与退出；空数据时一键从现有平台数据生成 Markdown 种子。
2. **对内任务协作 `#/tasks`**：轻量飞书任务式体验。任务**只有「未完成 / 完成」两种状态**；支持**日 / 周 / 月 / 赛季**四种时间颗粒度；一个任务可指派**多位负责人**；支持优先级、组别、车辆/模块、截止日期、描述；提供按时间、按负责人、按车辆三种视图与筛选搜索；勾选即完成、取消即回到未完成；所有任务保存为 Markdown 文件。
3. **文档与归档 `#/docs`**：Markdown 文档的规范化保存与归档。支持新建（空白/会议纪要/赛季归档/复盘/规范/任务清单模板）、**WYSIWYG 所见即所得块编辑**（直接操作渲染后的正文，不暴露 Markdown 源码；替代最初的源码编辑与编辑/预览/分栏）、标题/文件夹/赛季/标签/状态（草稿/定稿/已归档）、导入 `.md`（多选 + 拖拽）、导出单篇或全部、搜索与文件夹/标签筛选、重命名/移动/删除；所有文件可存浏览器本地或用户选择的本地文件夹，支持冲突副本，保证多人协商时不丢数据。

**数据与持久化要求**：文件即数据（Markdown + YAML frontmatter），人类可读、Git/网盘友好；浏览器本地存储为默认（无服务器可用），可选绑定本地文件夹读写真实 `.md` 文件；支持从现有平台数据一次性生成种子；支持导入/导出迁移；文件变更需可检测、冲突不得静默覆盖。

**非功能要求**：零 npm 依赖、严格 CSP（禁止内联脚本）、暗/亮主题均可读、大屏优先清晰易读、关键操作可键盘完成、断网可用、移动端可用、数据可随时导出。

**歧义澄清**

| 疑点 | 结论 |
| --- | --- |
| 「不需要严格服务器」怎么实现 | 前端仍是纯静态文件，可由本机 Node 进程（现有 `local` 模式）或任意静态托管提供页面；**数据存浏览器 IndexedDB 或用户本地文件夹**，无需中心数据库。现有旧模块（SQLite/打印/同步）继续作为可选增强保留。 |
| 大屏是否需要登录 | `#/display` 在未启用账号或未登录时也可打开（纯 Vault 渲染）；启用登录后默认仍要求登录，后续可加「公开只读展示接口」供电视免登录。 |
| 两状态如何兼容旧 5 状态 | Vault 任务统一 `todo/done`；旧数据 seed 时「已完成→done，其余→todo」，原始状态保存在 `legacyStatus` 便于回溯。旧页面继续使用原 SQLite 任务。 |
| 归档规范化如何保证 | 固定 frontmatter 字段 + 6 类模板 + 文件夹约定（archive/docs/meeting/retro/spec/season）+ 状态字段；预览安全渲染，不执行 HTML。 |
| 一致性谁来解决 | 单写者正常覆盖；检测到外部修改（rev 变化）时不覆盖，写入 `*.conflict-<时间>.md` 冲突副本并提示，由成员协商合并；网盘/Git 负责传输与历史。 |

**验收标准**：见第 6 节。

## 2. 三支柱信息架构

- **工作台**（导航置顶）：大屏展示、任务协作、文档归档。
- **数据模块**（保留）：总览、车辆与 3D、维护、进度、财务、采购、加工商、赞助商、打印机、队员、赛季与归档、设置。
- **数据来源边界**：三支柱新页面读取 Markdown Vault（`web/js/vault.js`）；旧模块读取 SQLite API。Vault 首次使用可「从现有平台数据生成」（team/members/vehicles/tasks + 赛季归档文档），此后新三支柱以 Vault 为准，不双写。
- **任务模型**：`{ id, title, status:'todo'|'done', granularity:'day'|'week'|'month'|'season', due, assignees[], vehicle, module, category, priority, tags[], description, createdAt, updatedAt, completedAt, completedBy }`。
- **展示口径**：任务完成率 = done/total；队员任务 = assignees 包含该成员；车辆模块进度 = 该车辆该模块任务 done/total（无任务模块回退手填进度，旧车无 modules 回退四维）；整车 = 模块均值。

## 3. Markdown 持久化设计

**目录布局**

```
team.md
members/<memberId>.md
vehicles/<vehicleId>.md
tasks/<taskId>.md
docs/… 或 archive/…  （文档：按 folder 字段/路径分目录）
```

**Frontmatter 规范**

- 通用：`type`、`id`、`title/name`、`tags`、`createdAt`、`updatedAt`、`updatedBy`、`rev`。
- `team`：`teamName, season, goal, motto`。
- `member`：`id, name, role, group, order`。
- `vehicle`：`id, name, code, type, status, owners[], modules[{id,name}], progress(旧四维可选), order`。
- `task`：`id, title, status, granularity, due, assignees[], vehicle, module, category, priority, tags[], description, createdAt, updatedAt, completedAt, completedBy, legacyStatus?`。
- `doc`：`type:doc, title, folder, tags[], status:'draft'|'final'|'archived', season, createdAt, updatedAt`，正文即 Markdown。

**命名与冲突**：成员/车辆/任务用稳定 id 作文件名（改名不改路径）；文档用 `safeFileName` 标题；路径统一 `/`、禁止 `..` 逃逸。每个文件记录内容 hash `rev`；保存时若调用方持有的 `baseRev` 与磁盘/存储中的 rev 不同，则将新内容写入 `<name>.conflict-<YYYYMMDD-HHmmss>.md`（frontmatter 记 `conflictOf`），原文件保持不变，由 UI 弹窗让用户协商处理。

**导入导出**：导入 `.md/.markdown/.txt` 自动补 frontmatter、重名加 `-2/-3`；导出支持单篇下载/复制、全部导出（少量逐个下载，多于 15 篇合并为单一 Markdown 包）。

**与旧数据**：`seedFromLegacy(rawData)` 生成 team/members/vehicles/tasks 文件与一篇赛季归档文档；幂等、不覆盖已有同 id 记录。

## 4. 去中心化与「不需要严格服务器」方案

**三层存储**

1. **浏览器本地 Vault（默认）**：IndexedDB（失败回退 localStorage）；刷新/重开仍在，零服务器、零配置。
2. **本地文件夹 Vault（推荐日常）**：File System Access API 选择任意文件夹，直接读写真实 `.md`；把文件夹放进 OneDrive / 坚果云 / Git / Syncthing 即可多端同步与版本历史。需要 Chromium 浏览器与安全上下文（`http://127.0.0.1` 满足）。
3. **导出/导入**：任意设备迁移与冷备份；旧平台 SQLite 可一键生成种子。

**疑点与解决方案**

| 疑点 | 方案 |
| --- | --- |
| 多人同时改同一篇文档/任务 | 单文件原子写 + rev 校验；检测到外部变化时生成冲突副本并提示，绝不静默覆盖；配合 Git/网盘历史人工合并。 |
| 大屏设备没有本地文件权限 | 同机浏览器绑定同一文件夹；或导出只读快照；后续可加局域网只读接口/静态导出单页。 |
| 浏览器存储被清理/容量限制 | 推荐绑定本地文件夹（真实文件）；定期导出；浏览器存储仅作默认兜底。 |
| 无服务器如何共享任务 | 共享同步盘（OneDrive/坚果云）+ 冲突副本协商；可选后续用 Git 或轻量局域网 Node 服务增强。 |
| 身份与权限弱化 | Vault 是共享事实源，权限交给共享文件夹/Git 控制；旧登录系统继续服务旧 SQLite 模块，不强行套到纯 Markdown 模式。 |
| Markdown 规范化 | 模板 + 固定 frontmatter + 状态字段 + 文件夹约定；预览严格转义 HTML，拒绝不安全链接协议。 |
| 二进制/打印/3D 无法 Markdown | 保持为可选旧模块，不强行迁移；Vault 只承载文本型协作与归档。 |

**推荐默认路径**：日常使用「本地文件夹 Vault + 网盘/Git 同步」，大屏用同机浏览器打开 `#/display`；没有条件时用浏览器 Vault + 导出备份。不做实时 CRDT、不做自建中心数据库。

## 5. 实施路线图

- **P0（已交付，2026-12-21 验收）**：Markdown 解析/安全渲染引擎、Vault 存储层（浏览器/文件夹/冲突/导入导出/旧数据 seed）、三支柱页面（大屏、任务协作、文档归档 + WYSIWYG 块编辑器 + 自动保存）、路由与导航接入、单元测试（当前 263 项）、Chrome CDP 冒烟。
- **P1（建议下一轮）**：公开只读大屏接口/免登录快照导出、文件夹 Vault 外部变更实时监测与差异对比、文档版本历史/回收站、Markdown 规范校验与批量重命名、全局搜索索引、任务提醒与周报导出为 Markdown。
- **P2**：Git 集成（提交/拉取）、P2P/局域网同步、任务与旧车辆/财务数据双向映射、只读分享链接、多语言。

## 6. 验收清单

- [x] 无账号、断网时 `#/tasks`、`#/docs`、`#/display` 可用（浏览器 Vault）。
- [x] 新建任务默认未完成，勾选即完成并记录 completedAt/completedBy；取消完成恢复未完成；支持日/周/月/赛季颗粒度与多负责人。
- [x] 文档模板创建、WYSIWYG 所见即所得编辑（原「编辑/预览/分栏」已由块编辑器取代）、保存、重命名/移动、删除、搜索与筛选正常。
- [x] 导入多个 `.md` 成功且重名自动编号；导出全部可下载。
- [x] 同一文档带旧 rev 保存时生成 `.conflict-*.md` 且原文件未被覆盖。
- [x] 从旧数据生成种子后，大屏与任务页有内容，且重复执行不重复创建。
- [x] 大屏在 1920×1080 下主要信息一屏可读，时钟/自动刷新/全屏/退出正常，暗亮主题对比清晰。
- [x] 严格 CSP 下无控制台错误、无内联事件；旧有 222 个测试与前端检查继续通过（现共 263 项全部通过，`check-web` 38 模块/157 导入/26 资源通过）。

> 交付备注（2026-12-21）：P0 全部完成；WYSIWYG 编辑器（`web/js/rich-editor.js`）替换了原正文 Markdown 源码编辑；表格行列增删（`＋行/＋列/－行/－列` 工具栏与 `insertTableRow/removeTableRow/insertTableColumn/removeTableColumn` 纯函数）与块拖拽排序（左侧手柄、`moveBlock` 纯函数）已交付并通过浏览器验证。随后按飞书体验完成编辑器体验优化：文档切换 / 新建 / 导入 / 离页 / 切换存储改为无缝 `flushPendingSave` 自动保存（移除「放弃未保存的修改」确认框，保存失败或冲突才中止，空标题回退标题/首行/未命名文档）、保存状态收敛为头部单一轻量提示、选区浮动格式工具栏（B/I/S/代码/链接/清除/文字颜色/背景高亮）、块左侧 `+` 插入菜单（11 类块 + 图片/文件）与 `⋮⋮` 块操作菜单（上移/下移/复制/在下方插入/删除）、大纲滚动联动高亮。进一步补齐接近飞书 Markdown 编辑器的核心能力：文字颜色/背景高亮调色板（Markdown `<span style="…">` 白名单持久化）、图片与文件附件（Vault `attachments/` 存储 + Markdown 相对路径 + 粘贴/拖拽/工具栏/斜杠菜单/`+` 菜单 + 重新打开恢复 + 下载）、自定义右键上下文菜单（格式/颜色/剪切复制粘贴/块操作/表格行列）与编辑器 `onTouch` 变更桥接；公开大屏未登录只读浏览器 Vault；表格行列拖拽 / 列宽调整、版本历史、评论、下划线、分栏/高亮块等飞书专属块列为后续 P1。
