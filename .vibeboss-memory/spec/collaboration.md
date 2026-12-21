# 项目协作规范

本仓库由 VibeBoss 线程 lead 主控；原 dsh Agent Team 协作阶段已结束，其成员不再修改本仓库。

## 通道与记忆
- 共享记忆：`.vibeboss-memory/`（`current.md` 现状、`decisions.md` 决策、`spec/` 规范、`tasks/` 进行中任务、`archive/` 归档）。
- 记忆变更只通过 VibeBoss `project_memory_write` 写入（用户可见、可撤销）；任务完成后用 `project_memory_archive` 归档。
- 动手前先读 `current.md` 与相关 `spec/`、`tasks/`，确认当前状态与写作用域。

## 约定
- 不读取或输出任何密钥（Bambu `access_code` / `app_secret`、各类 token、密码等）；`.env`、`data/`、`*.sqlite*` 永不入库。
- 文档同步纪律：新增或修改页面、接口、环境变量、测试基线时，同步更新 `README.md`、`docs/API.md`、`docs/CONTRACT.md`（必要时 `docs/V2-PROPOSAL.md`）。
- 每次文档或代码提交前运行 `node scripts/check-web.mjs` 与 `node --test`；当前基线：262/262 通过，`check-web` 38 模块 / 157 相对导入 / 26 资源，`scripts/integration-sync.mjs` 19/19。
- 沙箱内 `node`/`git` 因命名管道受限失败时，用 `danger-full-access` 放宽执行。
- Git：默认分支 `main`；忽略 `.vibeboss/`、`.tmp_analog/`、`.vault-check.out`、`data/`；`.vibeboss-memory/` 跟踪；提交前检查暂存列表不含密钥或运行产物。
- 并发协作按互不重叠文件拆分写作用域；跨范围改动先记 `.vibeboss-memory/tasks/`。
