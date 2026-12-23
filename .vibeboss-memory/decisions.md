# 决策

## 2026-12-20 · 接手全项目与 Magpie 扁平标签化重构
- **接手决策**：dsh 团队停止后由 VibeBoss 线程主控全权接手项目收尾与升级；因项目无 `.git` 仓库且未经授权不初始化仓库，并行派发严格按互不重叠文件写作用域拆分。
- **视觉体系（深度参考 Magpie / WinUI 3）**：采用 `--bg / --surface-1..4` 五级实色分层表面与 1px 描边建立层次，去除页面径向渐变、卡片 `backdrop-filter` 模糊与投影/glow，圆角收敛为 `3/4/6/8/10`，统一 Pivot 2px 实色下划线与 3px 扁平语义 Tag；车辆 3D 全息舞台保留景深与所有 `ui-smoke.mjs` 选择器及变换契约。
- **自定义组件与持久化**：看板布局与自定义组件通过 `localSettings.dashboardLayout`（v1，4 个内置视角 + 最多 2 个自定义视角，7 类自定义组件 + `native` 内置卡片）持久化于本机 SQLite `local_settings` 并以 `localStorage['rm.dashboard.v1']` 作首屏镜像，绝不进入 12 个业务同步集合；更新布局使用 `updateLocalSettings(..., { refresh: false })` 避免整页重渲染丢失编辑态。
- **零依赖 SVG 可视化**：新增 `web/js/charts.js` 纯函数输出 SVG，读取 CSS 变量配色并兼容严格 CSP（`script-src 'self'`），在总览及各业务页实现扇区/柱体/顶点联动筛选。
- **本机安全与同步健壮性**：`local` 模式启用 `Host` 与状态变更 `Origin` 本机白名单校验防 DNS rebinding；pull 页级事务化与游标防回退；备份后执行 `PRAGMA quick_check`。

## 2026-12-20 · 车辆 3D 预览、标准件/加工件采购与在编维护（用户新需求）
- **SLDPRT / STEP 整车预览**：车辆预览台主要接受 `.sldprt/.sldasm` 与 `.step/.stp`（保留图片兜底）；STEP 在浏览器本地解析为点/边/三角面并用 Canvas 2D 做实时 3D 线框/网格投影（随现有拖拽/缩放/自转视角），SLDPRT 识别 OLE 容器并提取内嵌 PNG/JPEG 缩略图展示，无缩略图时给出文件信息与一键用 SolidWorks 打开；文件仍只在本机内存预览、不上传。
- **车辆采购栏目**：每辆车记录内嵌 `standardParts`（标准件）与 `machinedParts`（加工件）列表（id/name/spec/qty/unitPrice/supplierId/supplierName/link/note），新增 `budget`、`batchQuoteTotal`、`batchQuoteNote`；按供应商分组生成小计与整批询价清单（可复制），支持整批议价后总价与节省额；加工商新增 `favorite` 优质供应商收藏，采购下拉与分组中优先展示；新增在线 CNC 报价入口：铨洲智造、XCNC 极限智造、嘉立创 CNC、魔猴网、裕禾智造、CNC71。
- **在编与维护**：车辆四维进度平均达到 100% 时自动转为「正式在编」（`commissioned=true`、`commissionedAt`、默认 `serviceStatus='待命中'`），之后不再自动撤销；新增车辆维护页 `#/maintenance` 实时管理在编车辆状态（待命中 / 调试中 / 维护中 / 退役）并记录 `statusLog` 状态变更历史；研发中车辆（未达 100%）列在同一页只读跟进。
- **数据契约**：新字段全部挂在既有 `vehicles` / `manufacturers` 集合记录上，不新增同步集合、不改 `src/` 模块白名单与后端 API；同步、备份与 12 集合契约保持不变。

## 2026-12-20 · All-in-One 总控层、AI 分析 API 与文档/表格导入（用户新需求）
- **All-in-One 总控层**：提醒/战报/全车队采购纯函数放在 `web/js/insights.js`（可单测）；顶栏新增提醒中心铃铛（实时计算，不做已读持久化）、快捷操作面板、导入入口；一键队伍战报（弹窗预览 + 复制/下载 Markdown）；命令面板扩展搜索加工商/赞助商/预算分类/采购零件/在编车辆；新增采购与报价中心页 `#/procurement`（供应商比价、收藏优先、车辆汇总、复制询价、CSV 导出、CNC 入口）。
- **AI 分析 API（多 Agent 协作）**：不新增 `src/` 模块（保持部署白名单），构建函数放 `src/domain.mjs`（不依赖 `web/`，Docker server 镜像可用）；提供 `GET /api/ai/manifest|snapshot|report`、`POST /api/ai/query|apply`；`snapshot` 带 `dataRev/ETag` 并支持 `If-None-Match` 304 与 `compact=1`；`apply` 用 `baseUpdatedAt` / `baseRev` 条件写，冲突默认整批 409 不写入，单事务 ≤500 条，server 模式逐条递增 `rev` 供 sync/pull 拉取；`X-Agent-Id` 回显便于多 Agent 识别；server 模式鉴权 `RM_AI_TOKEN` → `RM_BOT_TOKEN` → `RM_SYNC_TOKEN`，local 模式沿用本机 Host/Origin 校验免令牌；多 Agent 共享清单约定写入 tasks/projects，避免并发覆盖 settings.team。
- **文档/表格智能导入**：坚持浏览器端纯函数解析（不上传、CSP 友好、可 Node 单测）：`web/js/table-import.js` 解析 CSV/TSV/Markdown/JSON/Excel(.xlsx)/Word(.docx) 表格并提供目标识别、列映射、规范化与记录转换；`web/js/import-dialog.js` 为导入向导 UI；支持任务/车辆/队员/预算/流水/报销/项目/加工商/赞助商/标准件/加工件 11 个目标；自动识别阈值设为 35%（低信息量表也可由用户手动选择）；零件导入直接合并到对应车辆记录的 `standardParts/machinedParts`，不新增集合。
- **体验数据**：为用户现有的 live 数据库（data/rmmonitor.sqlite）回填了新种子字段（车辆 budget/standardParts/machinedParts/batchQuoteTotal/batchQuoteNote、加工商 favorite）并新增 1 台「英雄 H1 正式机（示例）」100% 在编车辆用于体验维护状态切换与采购汇总（可在界面删除）。
- **待办候选（思考鱼 P1/P2）**：备赛日历/时间线、快捷键与快捷新建增强、备份恢复体验（restore 脚本 + JSON 导入）、耗材库存、值班/比赛 checklist、电池/机位、复盘记录、PWA 只读离线。

## 2026-12-20 · STEP 真实曲线修复、外观个性化与全站排版优化（用户反馈 + 新需求）
- **STEP 显示修复**：根因是原解析器只连 `EDGE_CURVE` 端点直线，整圆边（起止顶点相同）被丢、圆弧变弦、B 样条变控制多边形，且 bbox 被未引用控制点/轴心撑偏。改造 `web/js/cad-viewer.js`：新增 `DIRECTION/VECTOR/AXIS2_PLACEMENT_3D/LINE/CIRCLE/ELLIPSE/POLYLINE/B_SPLINE_CURVE(_WITH_KNOTS/_BEZIER)` 收集与曲线采样（整圆 32 段、圆弧按角度与 `same_sense` 自适应 2–48 段、B 样条 de Boor 8–48 点、有理样条权重忽略）；bbox 只统计边/三角形引用点；投影 fit 改用 bbox 8 角点旋转范围并扁平化缓冲；绘制仍 16 桶批量 path。用 Downloads 里 14 个真实 SolidWorks STEP 验证：大 yaw 齿轮 629→9857 边、R6-Lower 3330→12272 边、摩擦轮 42→462 边（圆孔/齿轮齿形恢复），tests/cad-viewer 26/26。
- **外观与个性化**：新增 `web/js/appearance.js` + `web/css/pages/appearance.css`；配置存浏览器 `localStorage['rm.appearance.v1']`（不走后端、不同步/导出）：6 套纯 CSS 背景预设（极光深空/工程网格/工程蓝图/碳纤维/等距网格/无背景）+ 本地图片上传（Canvas 压缩、dataURL、模糊 0–16px、暗化 0–80%、体积上限 12MB）+ 6 种强调色（天蓝/星云紫/极光绿/熔岩橙/霓虹粉/深海青，深浅主题各一套 token）+ 舒适/紧凑密度；通过 `html[data-accent]/[data-density]` 与 `body.has-app-bg` 发光层生效；入口：快捷操作面板、设置页「外观与个性化」按钮、命令面板动作。
- **车辆自定义**：`vehicles.icon`（16 种内置图标）+ `vehicles.tone`（6 种主题色）可选；`vehicle-model.js` 新增 `VEHICLE_ICON_OPTIONS / VEHICLE_TONE_OPTIONS / vehicleVisual`（缺省按车型映射：英雄 shield/accent、步兵 target/cyan、哨兵 radar/violet、工程 wrench/amber、空中 rocket/pink）；车辆页支持弹窗自定义图标与颜色、负责人下拉快速切换、表单增加显示顺序 `order`；选择器/详情/进度矩阵/维护页/采购中心/命令面板统一生效。
- **全站排版优化（依据 layout-audit 审计）**：`.widget-grid` 改 stretch 使图表卡片等高；表格表头 11px；表单恢复 `:focus-visible` 2px 焦点环；`.quick-action.disabled` 样式；顶栏新增响应式规则（≤1240 隐藏日期、≤640 隐藏快捷启动、390px 无横向溢出）；车辆选择栏改为可换行 + 新增车辆按钮 primary；维护页 `.ms-grid` 改 auto-fit 单卡铺满、刷新降为次按钮；加工商 5 个 KPI 在 3 列时末卡跨 2 列；成员卡单列断点 900→820；打印设备 ID 字号/对比度提升。未做项（审计建议留后续）：导航顺序/隐藏、表格列显隐、日期/金额格式、顶栏快捷项自定义、备份恢复 UI、PWA 离线。

## 2026-12-21 · 文档同步、Git 初始化与仓库卫生（用户确认按步骤推进）
- **文档同步**：README 全面对齐现状（V2 三支柱 / WYSIWYG / 认证角色 / 赛季与归档 / 15 路由功能地图 / 架构与项目结构 / 测试基线 / 已知限制）；`docs/V2-PROPOSAL.md` 验收清单勾选并注明 P0 交付；`docs/CONTRACT.md` §2 文件所有权改为单主控、§3 说明 Vault 独立性、§9 补 `RM_AI_TOKEN`、§11 补认证/AI/V2 测试覆盖；`AGENTS.md` 与 `spec/collaboration.md` 清理已结束的 dsh 团队协作说明。
- **Git 与忽略规则**：用户授权后初始化 Git 仓库（默认分支 `main`，初始提交 `387dd98`，130 文件）。跟踪项目源码、文档、测试与 `.vibeboss-memory/`；忽略 `data/`、`.env`、`*.sqlite*`、`.vibeboss/`、`.tmp_analog/`、`.vault-check.out`。空文件 `.vault-check.out` 已删除；`.tmp_analog/`（44 MB 无关 PDF/截图/脚本）仅忽略不删除，是否删除待用户确认。
- **文档同步纪律**：每次页面、接口、环境变量或测试基线变化都同步更新 `README.md`、`docs/API.md`、`docs/CONTRACT.md`（必要时 `docs/V2-PROPOSAL.md`）；文档不写密钥/真实令牌。当前基线保持 261 项测试 / `check-web` 38 模块·157 导入·26 资源 / `integration-sync` 19/19。

## 2026-12-21 · P1 编辑器增强：表格行列增删（逐步推进 C）
- **纯函数与测试**：`web/js/rich-editor.js` 导出 `insertTableRow/removeTableRow/insertTableColumn/removeTableColumn`：返回新 table block、不修改入参，保持矩形与列对齐，最少 1 行 1 列、最多 32 列，非法操作返回 null；`tests/rich-editor.test.mjs` 新增第 15 项，全量 262/262 通过。
- **表格工具条**：表格块 DOM 改为 `.re-table-wrap > .re-table-tools + .re-table-scroll > table`；工具条按钮 `data-table-action`（add-row/add-col/del-row/del-col）以当前单元格为基准（下方插行/右侧插列/删除当前行列）；`mousedown` preventDefault 保留单元格选区，操作后重建表格并聚焦目标单元格；只读隐藏工具条并拒绝操作；`docs.css` 新增 `.re-table-tool*` 样式。
- **验证**：无头 Chrome CDP 实测通过（＋行/＋列/－行/－列、Markdown 对齐保留、焦点落位、onChange、只读不改变内容、无控制台错误）；提交 `fc44bf7`。

## 2026-12-21 · P1 编辑器增强：块拖拽排序
- **纯函数与测试**：`web/js/rich-editor.js` 导出 `moveBlock(blocks, blockId, toIndex)`：返回新数组、越界钳制到首尾、未知 id / 非法入参安全返回等值副本、不修改入参；`tests/rich-editor.test.mjs` 新增第 16 项，全量 263/263 通过。
- **拖拽交互**：每个 `.re-block` 左侧渲染 `.re-block-drag` 手柄（draggable、`⋮⋮`、只读隐藏）；dragstart/dragover/drop/dragend 处理跨块移动，`.is-dragging` 与 `.is-drop-before/after` 提供状态与指示线，drop 后调用 `moveBlock` + `ensureTrailingEditable` 维护末尾可编辑段落并触发 onChange/emitOutline；`docs.css` 为 `.re-blocks` 左侧留 24px 并新增手柄、指示线样式。
- **验证**：无头 Chrome CDP 实测通过（A 拖到 C 之后、表格拖到 B 之前、自拖无变化、只读隐藏且不可拖、无控制台错误）；提交 `0082dcc`。

## 2026-12-21 · 编辑器体验优化：无缝自动保存与飞书式交互（用户反馈 + 参考飞书）
- **无缝自动保存**：根据用户反馈「修改到一半切换文档弹出放弃未保存确认框」与飞书自动保存体验，新增 `flushPendingSave()` 并接入切换文档/wiki、新建、导入、seed、存储切换、离开 `/docs` 路由（app.js cleanup async）、`visibilitychange=hidden`、`pagehide`；移除 `guardUnsaved` 与「放弃未保存的修改？」弹窗；保存失败/冲突才中止切换并保留当前文档；空标题自动回退首个大纲标题/首行/未命名文档；`AUTOSAVE_MS` 1200→600ms；保存状态收敛为标题行单一轻量按钮，移除主保存按钮与底栏重复状态；破坏性删除/横幅显式重新加载仍保留确认。
- **飞书式交互**：`rich-editor.js` 新增选区浮动工具栏（B/I/S/行内代码/链接/清除格式，fixed 定位，mousedown preventDefault 保留选区）；块左侧 `+` 打开 11 类块插入菜单（`.re-block-menu`，`insertBlock(type,{afterBlockId,after:true})`），`⋮⋮` 可拖拽并在点击时打开块操作菜单（上移/下移/复制块/在下方插入/删除块）；`docs.js` 大纲增加滚动监听与 70ms 防抖的滚动高亮（视口 32% 阈值、触底选最后标题）；`docs.css` 新增相关样式并把 `.re-blocks` 左侧留白扩为 44px。
- **验证与规则**：无头 Chrome CDP 全流程通过（切换文档/新建/离开路由自动保存无确认框、空标题回退、选区加粗 `**测试加粗**`、`+` 插入 h2 保存、块菜单复制/删除、大纲滚动 activeIndex=2、0 控制台错误）；`tests/` 263/263、`check-web` 38/157/26；规则沉淀到 `spec/editor-ux.md`；提交 `d89cbe0`。

## 2026-12-21 · 编辑器深度优化：字体颜色、图片/文件附件、右键菜单（用户指出差距）
- **颜色/高亮**：`TEXT_COLOR_PALETTE` / `HIGHLIGHT_COLOR_PALETTE`；Markdown 使用 `<span style="color:…;background-color:…">`，`sanitizeCssColor/sanitizeInlineStyle` 只允许 hex/rgb/rgba 的 color/background-color；顶部工具栏、选区浮动工具栏、右键子菜单统一入口；resolve 默认色解包对应 span；rich-editor 与 markdown.js 渲染/解析/序列化均支持（XSS 属性/危险 CSS 被剔除；`data:image` 仍被 Markdown 解析拒绝）。
- **图片与文件附件**：`vault.js` 新增附件 API（`saveAttachment/getAttachment`），路径 `attachments/att-<time>-<rand>-<safeName>`；浏览器 Vault 升级 IDB_VERSION=2 新建 `attachments` store（localStorage 回退 `rm.vault.attachments.v1`），本地文件夹写真实二进制文件；附件不进文档列表/同步集合/export；`docs.js` `mediaUrls` 缓存 + `preloadMedia` + `resolveMedia` 注入 dataURL，DOM 以 `data-attach` 回写相对路径；工具栏按钮、`+` 菜单（13 项）、斜杠命令（14 项）、隐藏 input、粘贴图片（`onPasteFiles` + `captureInsertPoint`）、拖拽文件（按类型分流）；`insertImage/insertAttachment` 默认 `block:true` 新段落不替换选区；附件链接 `.rm-attachment-link` 可点击下载；图片 ≤10MB、文件 ≤30MB。
- **右键菜单与桥接**：`.re-ctx-menu/.re-ctx-sub`（格式/颜色子菜单/链接/剪切复制粘贴/块操作/表格行列/只读仅复制），mousedown preventDefault 保留选区，外点/Esc/滚动/resize 关闭；`rich-editor` 新增 `onTouch` 在 `scheduleChange` 时通知宿主，修复浮层点击（颜色选择/右键）不触发 docs `editorTouched` 导致不保存的问题；`docs.js` 侧边栏摘要改用 `markdownToPlainText(doc.excerpt)` 去除 span 标签。
- **验证**：新增单测 rich-editor 17、markdown 13、vault 14（全量 266/266），check-web 38/157/26，integration 19/19；Chrome CDP 全流程通过（颜色/高亮 DOM+Markdown 持久化+重开恢复、右键菜单 16 项+颜色子菜单、图片与文件插入/持久化/重开恢复/下载属性、合成粘贴图片、`+` 菜单 13 项、选区工具栏含颜色/高亮，0 控制台错误）；提交 `c2f5093`。

## 2026-12-22 · 全站 UI 视觉升级与核心痛点修复（用户反馈继续审视优化）
- **视觉体系升级**：将灰闷厚描边深色与偏平浅色重构为 Linear / Raycast 风格的 Obsidian-Slate（深色 `#0c0e12 / #11141a / #161a22` + hairline 半透明描边）与 Alabaster-Paper（浅色 `#f5f6f8 / #ffffff`），主按钮独立 `--accent-fill` 保证白字对比度，同步更新 5 套强调色预设；弱化刺眼彩虹 KPI 边条与收藏供应商整框黄边，保留 3D 预览舞台契约。
- **图表 bug 与精致化**：修复 `barsSVG` 小范围整数按 4 等分导致刻度 `0/1/3/4/5` 错位（`niceScale` 整数步长 + 回归单测），升级为顶部圆角柱体与虚线网格；财务柱图 Y 轴统一 `¥0 / ¥6k / ¥12k` 格式。
- **性能与稳定性**：`src/server.mjs` `serveStatic()` 增加内存缓存（128 项、按 `mtimeMs/size` 失效）、预压缩 gzip 与弱 `ETag`/`304`；`web/js/app.js` 增加 `renderSeq` 防路由并发竞态，并在页面内输入框聚焦时暂缓 `rm:data` 重建、失焦后补刷。
- **文案与冗余清理**：总览 Hero 去重并去 inline style；赛季页去重「新建赛季」按钮；设置/赛季去除内部开发术语；打印机 0 台在线不再显示绿点；任务页补齐 eyebrow；初始化界面去除左右重复文案。
- **验证**：`check-web` 38/157/26、`npm test` **267/267**、`integration-sync` **19/19**、ETag/304 实测通过、深浅双主题 Chrome CDP 截图复核 0 错误 0 溢出。

## 2026-12-22 · 首屏精简、路由懒加载与 4 套可切换艺术风格全量落地（用户确认「全都落实，写成可切换」）
- **首屏冗余压缩与顶栏收纳**：财务页左卡仅聚焦「可用余额 + 总体执行率 + 分段条」，右 2×2 KPI 去重为「预算总额 / 已发生支出 / 在途报销 / 收入已到账（含净现金流）」；成员页去掉 `ROSTER` 角标与 6 人头像堆叠改为状态分段条；维护页新增横向紧凑空态 `.ms-empty-compact`；顶栏精简为 7 个高频控件并把次要入口收纳进 `⋯` 更多菜单。
- **路由级与弹窗动态 `import()`**：`web/js/app.js` 全部 15 个页面模块与 `import-dialog.js` 按需加载（静态启动图降至 14 模块 / 324.9 KB），`scripts/check-web.mjs` 支持动态 `import()` 静态校验。
- **4 套可切换艺术风格皮肤**：经 `@思考的哈基米` 评审去扁平化并完成 Demo 面板 3 个独立世界观槽位后，按用户指示全部落入正式项目：新增 `web/css/skins.css` 与本地 `/assets/themes/{cyberpunk,sketch,impasto}-hero.jpg`，扩展 `web/js/appearance.js`（`SKIN_PRESETS`）、`web/js/theme-init.js`（`rm-skin` 防闪烁）、外观弹窗 4 卡片选择器、顶栏 `⋯` 菜单即时切换与 `Ctrl K` 命令面板动作；保持零外链与严格 CSP。

## 2026-12-22 · 发布 v1.0.0 至 GitHub（用户确认「全留，加 MIT，直接推」）
- **质量把关**：完成全量 15 路由/5 皮肤/认证/API 实测（@测试鱼）、代码优雅度/安全/发布卫生审计（@调研鱼）、一次性修复与精简（@代码鱼）、独立最终边界复查（@思考的哈基米）及主控 3 处收尾修复。
- **关键隐私与体验决定**：全新本地库默认免登录进入主界面（可选从顶栏 `⋯` 启用登录保护）；背景图片（dataURL）严格仅存浏览器本地、绝不上传 `/api/me/prefs`；彻底移除硬编码本机路径；`RM_AI_TOKEN` 接入 `docker-compose.yml`；105 枚纯内联 SVG 视觉资产全部真实挂载。
- **开源发布决定**：保留 `.vibeboss-memory/` 在仓库中，新增 MIT `LICENSE`（`package.json` 同步 `"license": "MIT"`），配置 `origin = https://github.com/sharpry2006/RoboMonitor.git`，提交并推送 `main` 与标签 `v1.0.0`。

## 2026-12-23 · 统一品牌 RoboMonitor 与三批实用化 + Local-First 同步升级
- **品牌统一策略**：全部用户可见品牌与对外文案统一为 `RoboMonitor`；保留向后兼容技术标识（`data/rmmonitor.sqlite`、`rmmonitor-*.sqlite`、`RM_*`、`rm_session`、`rm.*`/`rm-*`、`rm-sync`/`rm_data`、`service: 'robo-master-monitor'` + 新增 `brand: 'RoboMonitor'`、`/rm` 指令）。
- **同期方案决策（反对区块链/1/2 投票）**：面向 5–30 人弱网/离线战队采用 Local-First + HLC 混合逻辑时钟 + 字段级 LWW + 数组按子项 `id` 合并 + `sync_conflicts` 冲突留痕 + 多 Peer `push/pull` 统一协议（支持中心 Hub 与可选 `RM_PEER_SYNC_TOKEN` 局域网直连）。
- **三批落地**：
  - Batch 1（`3dfc8da`）：品牌统一、压缩主题图（2.33→0.40 MB）、总览 15→7 卡/侧栏 6→4 组、`clear-seed`/`import`/`backups/:file/restore` API 与 UI。
  - Batch 2（`bcb9a54`）：SQLite 单源 `#/tasks` + 脱敏免登录 `GET /api/display` + 跨页一键闭环（报销 `vehicleId`/防双计/发起报销/赞助同步/转待办）+ 倒计时/本周焦点/12 项出赛检录清单。
  - Batch 3 + 复查修复：HLC/字段级合并/冲突留痕/多 Peer API & 设置 UI；修复原型污染、嵌套 `id` 数组写回、多 Peer 失败保留脏记录、`lead` 越权改 `settings`、前端纯 `syncPeers` 模式识别与同节点顺序编辑误报冲突；全量 `302/302`、`19/19`、`check-web 39/162/27`。
