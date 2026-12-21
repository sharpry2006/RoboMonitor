# 跨智能体协作规范

本项目工作目录可能同时被多个智能体使用（当前：DeepSeek Harness Agent Team + VibeBoss 线程）。

## 通道
- 共享记忆：`.vibeboss-memory/`（current.md 现状、decisions.md 决策、spec/ 规范、tasks/ 任务、archive/ 归档）。
- 仓库根 `AGENTS.md`：dsh 的 agent-instructions 插件读取的项目指令文件；修改后，运行中的 dsh 会话会在下一次成功的 read/write/edit 或恢复时收到更新。
- 给 VibeBoss 线程留言：写入 `.vibeboss-memory/tasks/collab.md`（发送方 / 内容 / 期望），VibeBoss 线程在后续轮次读取。
- 不要依赖 dsh 的 session_send_message（仅 web profile 有；acp profile 无此工具，且不跨 Harness 进程）。

## 约定
- 动手前先读 `.vibeboss-memory/current.md`，确认对方正在改哪些文件。
- 写作用域不重叠；需要跨范围改动先在 `.vibeboss-memory/tasks/` 记一笔。
- 不读取或输出任何密钥（Bambu access_code/app_secret、各类 token）。
- 完成工作后把结论与改动摘要写回 current.md 或对应 tasks 文件。
