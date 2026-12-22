# RoboMonitor 改名与三步实用化升级

用户已确认：**「稳步推进，三步稳步推进，然后更新同步全项目文档，推送git」**。

## 分批进度
- **Batch 1 · 品牌统一 + 开赛/容灾底线 + 减法瘦身**（进行中）
  - 主题图压缩已完成：`web/assets/themes/*.jpg` 2.33 MB → 0.40 MB（-83%，已剥离 C2PA/EXIF）。
  - Batch 1A（后端/Docker/bot/seed/测试）已完成：品牌统一为 `RoboMonitor`（保留 `rmmonitor.sqlite`、`RM_*`、`rm_session`、`rm-sync`、`rm_data`、`service` 兼容），新增 `POST /api/data/clear-seed`、`POST /api/import`、`POST /api/backups/:file/restore` 及 9 项单测（280/280、19/19）。
  - Batch 1B（前端改名、总览 15→7 卡、侧栏 6→4 组、设置页恢复 UI）运行中。
- **Batch 2 · 单源数据 + 业务闭环 + 备赛刚需**（待开始）
  - 以 SQLite `tasks` 为唯一权威源（`#/tasks` 与 `#/progress` 同源双视图，Vault 专注 `#/docs` + 迁移/导出旧任务）。
  - 新增只读脱敏 `GET /api/display` 供大屏实时显示真实数据。
  - 报销补 `vehicleId` + 修复车辆结余双计 + 采购→报销/支出 + 赞助到账→`spo-<id>` 收入流水 + 维护/打印异常→待办任务。
  - 赛季 `endDate` 倒计时 + 本周焦点行动条 + 在编车辆 `checklist[]` 出赛检录清单。
- **Batch 3 · Local-First 混合同步升级**（待开始）
  - HLC 混合逻辑时钟 + 字段级 LWW（数组按子项 id 合并）+ 冲突留痕 + 多 Peer `peers[]` 局域网直连/中心 Hub 统一 `push/pull` 协议。
- **收尾**（待开始）
  - 独立复查 + 全量回归 + 同步 `README.md` / `docs/API.md` / `docs/CONTRACT.md` / `docs/QQ-BOT.md` / `docs/V2-PROPOSAL.md` + 刷新最新截图 + 推送 `origin/main`。
