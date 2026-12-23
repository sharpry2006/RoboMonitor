# 现状

## 项目概况
**RoboMonitor**（Node 24 零依赖 + 原生 ESM 前端 + node:sqlite，MIT 许可证）。local 模式 127.0.0.1:8787；远程仓库 `origin = https://github.com/sharpry2006/RoboMonitor.git`。已完成全部三批升级（品牌统一 + 开赛/容灾闭环 + 减法瘦身 + 单源任务/脱敏大屏/跨页闭环 + HLC 字段级合并/多 Peer 同步）并通过独立最终复查与全量回归。

## 核心架构与功能
- **统一品牌 `RoboMonitor`**：全部前端/后端/Bot/战报/文档/启动脚本已统一，保留向后兼容技术标识（`data/rmmonitor.sqlite`、`rmmonitor-*.sqlite`、`RM_*`、`rm_session`、`rm.*`/`rm-*`、`rm-sync`/`rm_data`、`service: 'robo-master-monitor'` + 新增 `brand: 'RoboMonitor'`、`/rm` 指令）。
- **视觉与主题**：Obsidian-Slate / Alabaster-Paper 默认界面 + 5 套可切换艺术风格皮肤 + 105 枚全部挂载的纯内联 SVG 视觉资产；4 张主题主视觉已压缩至 **0.40 MB**（-83%，已剥离 C2PA/EXIF）。总览默认 `captain` 预设 **7 张核心卡**、侧栏 **4 组**。
- **开赛与容灾闭环**：`POST /api/data/clear-seed`（`seed`/`all`）、`POST /api/import`（`merge`/`replace`，兼容 `/api/export`）、`POST /api/backups/:file/restore`（`quick_check` + 自动备份 + 保留账号会话），设置页全量接入。
- **单源数据、大屏与跨页闭环**：
  - `#/tasks` 与 `#/progress` 共用 **SQLite `tasks` 唯一权威源**（旧浏览器 Vault 任务提供安全迁入/导出，默认不删旧文件）；`#/docs` 专注 Markdown Vault。
  - `GET /api/display` 只读脱敏（local 免登录可看、server 走机器令牌），`#/display` 15s 自动刷新，含比赛倒计时与检录完成度。
  - 报销补 `vehicleId`、车辆财务防双计（`remaining` 与 `estimatedRemaining` 分离）、采购/车辆一键发起报销回写 `reimbId`、现金赞助商一键同步 `spo-<id>` 收入流水、维护/打印失败一键转待办、12 项出赛检录清单、顶栏/总览倒计时与本周焦点行动条。
- **Local-First 混合同步**：HLC 混合逻辑时钟 + 顶层/`progress.*` 字段级 LWW + 对象数组按子项 `id` 合并 + `sync_conflicts` 冲突留痕与解决（`GET /api/sync/conflicts`、`POST /api/sync/conflicts/:id/resolve`）+ 多 Peer `syncPeers[]`（全目标成功才清脏，支持可选 `RM_PEER_SYNC_TOKEN` 局域网直连）；老客户端无 HLC 完全兼容。
- **复查修复（2026-12-23）**：阻断原型污染（`__proto__`/`constructor`/`prototype`）、修复嵌套 `id` 数组冲突写回、多 Peer 失败保留脏记录、禁止 `lead` 借 `apply_loser` 越权改 `settings`、前端纯 `syncPeers` 模式识别、消除同节点顺序编辑误报冲突。

## 文档与验证基线
- `LICENSE`（MIT）、`README.md`、`docs/API.md`、`docs/CONTRACT.md`、`docs/QQ-BOT.md` 已同步为最新实现；`docs/screenshots/` 已刷新最新 `RoboMonitor` 截图（深/浅各 10 张，无本机用户名）。
- `node scripts/check-web.mjs`：**39 JS 模块 / 162 相对导入 / 27 `index.html` 资源**（`app.js` 静态启动图 15 模块 / 446.7 KiB）。
- `node --test`：**29 个测试文件 / 302/302 通过**。
- `node scripts/integration-sync.mjs`：**19/19 通过**。
