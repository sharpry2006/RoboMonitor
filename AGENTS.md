# 协作说明

本仓库由 VibeBoss 线程 lead 主控。项目共享记忆位于 `.vibeboss-memory/`：

- `current.md` 现状、`decisions.md` 决策、`spec/` 项目规范、`tasks/` 进行中任务、`archive/` 归档。

## 约定

1. 动手前先读 `.vibeboss-memory/current.md` 与相关 `spec/`、`tasks/` 文件。
2. 记忆变更通过 VibeBoss 的 `project_memory_write` 写入，不要直接覆盖记忆文件；任务完成后用 `project_memory_archive` 归档。
3. 不读取或输出任何密钥（Bambu `access_code` / `app_secret`、各类 token、密码等）。
4. 新增或修改页面、接口、环境变量、测试基线时，同步更新 `README.md`、`docs/API.md`、`docs/CONTRACT.md`（必要时 `docs/V2-PROPOSAL.md`）。
5. 原 dsh Agent Team 的协作阶段已结束，其成员不再修改本仓库。
