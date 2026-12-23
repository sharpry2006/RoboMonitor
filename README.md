# RoboMonitor

> 把一支 RoboMaster 战队的**研发进度、预算健康、队员负荷、采购报销、加工/赞助、3D 原理图、出赛检录与打印机状态**放进一个本地优先的「RoboMonitor」。
>
> 界面默认采用 Obsidian-Slate 深色 / Alabaster-Paper 浅色现代工作台风格，并内置 5 套可实时切换的艺术风格皮肤（锋墨机甲 / 赛博霓虹 / 手绘手账 / 重彩工坊 / 现代工作台）；**零 npm 依赖、零构建步骤**，3D 渲染完全留在本机浏览器。

![总览（深色主题）](docs/screenshots/dashboard-dark.png)

## 亮点

- **本地优先，服务器只做同步与备份**：界面、SQLite、3D 渲染、快捷启动、打印机采集全部运行在本机 `local` 进程；Docker 里的 `server` 模式只有 JSON API，不托管前端，资源占用低（Compose 限制 256 MB）。
- **一屏战情**：队伍总进度（机械 / 电控 / 算法 / 硬件 / 运营五组等权）、单车四维进度、预算检测、最新流水、报销进度、额外项目、任务脉冲、队员负荷、加工商、赞助商与打印机。
- **单源任务 + 实时大屏 + 文档归档**：`#/tasks`（飞书式两态轻量列表）与 `#/progress`（五态看板与详细视图）共用 **SQLite `tasks` 唯一权威源**（旧浏览器 Vault 任务提供安全迁入/导出）；`#/display` 对外展示大屏直连**只读脱敏 `GET /api/display`**（免登录可看、15s 自动刷新，含比赛倒计时与检录完成度）；`#/docs` 专注 Markdown Vault 文档与归档（IndexedDB / localStorage / 本地文件夹），详见 [docs/V2-PROPOSAL.md](docs/V2-PROPOSAL.md)。
- **WYSIWYG 所见即所得块编辑器（飞书级体验）**：直接操作渲染后的正文，不显示 Markdown 源码；支持段落 / 标题 / 无序与有序列表 / 待办 / 引用 / 代码块 / 表格（表格上方 ＋行 / ＋列 / －行 / －列 实时增删，焦点自动落位）/ 分割线。选区浮出格式工具栏（加粗 / 斜体 / 删除线 / 行内代码 / 链接 / 文字颜色 / 背景高亮 / 清除格式），块左侧 `+` 打开 13 类插入菜单（含图片、文件）、`⋮⋮` 拖拽排序或打开块菜单（上移 / 下移 / 复制 / 在下方插入 / 删除），大纲随滚动高亮当前章节；支持 **文字颜色与背景高亮调色板**（顶部工具栏 / 选区浮动工具栏 / 右键菜单，Markdown 以 `<span style="color:…;background-color:…">` 安全白名单持久化）、**右键上下文菜单**（格式 / 颜色 / 剪切复制粘贴 / 块操作 / 表格行列操作）、**本地图片与文件附件**（工具栏按钮、`+` 插入菜单、斜杠命令、粘贴图片、拖拽文件；附件保存在 Vault `attachments/`，Markdown 使用相对路径引用，可在本地文件夹 Vault 中成为真实文件，重新打开自动恢复显示并支持下载）；支持 Markdown 快捷输入、斜杠菜单、块级键盘操作、粘贴纯文本自动拆段、HTML 白名单转义。**无缝自动保存**：输入停顿 600ms 自动落盘，切换文档 / 新建 / 导入 / 离开页面 / 切换存储前自动补存最新修改，不再弹出「放弃未保存的修改」确认框；空标题自动回退为标题/首行/未命名文档；仅在保存失败或发生外部修改冲突时中止切换并提示。
- **用户认证与角色权限**：可选启用登录（全新本地库默认免登录直接进入，可通过顶栏 `⋯` 菜单「启用登录保护」或 `/api/auth/setup` 初始化首个管理员）；`admin` / `lead` / `member` / `viewer` 四级角色与组别（机械 / 电控 / 算法 / 硬件 / 运营），支持个人页面配置与角色模板；密码使用 `scrypt` 加盐哈希、HttpOnly 会话 Cookie、连续失败锁定。未初始化用户时行为与未启用认证完全一致。
- **赛季与归档**：`#/seasons` 支持新建赛季、归档旧赛季并填写归档说明、只读回看历史赛季快照（车辆 / 任务 / 预算 / 队员统计）。
- **车辆 3D 整车设计临时预览**：主要接受 `.step/.stp` 与 `.sldprt/.sldasm`——STEP 在浏览器本地解析并**按真实曲线采样**（`LINE` / `CIRCLE` / `ELLIPSE` / `B_SPLINE_CURVE_WITH_KNOTS` / `POLYLINE`；整圆、圆弧 `same_sense`、样条控制点与 knots 求值）后生成密集线框，再用 Canvas 2D 做实时 3D 投影（拖动旋转、滚轮缩放、自动旋转、视角复位）；可见几何边界框自动剔除未引用控制点与轴心点，齿轮齿形/圆孔/圆角/样条轮廓都能正确显示。SLDPRT 识别 OLE 复合文档并提取内嵌 PNG/JPEG 缩略图，没有缩略图时给出文件信息与一键用 SolidWorks 打开；同时保留 PNG / JPG / WebP / GIF / SVG 图片兜底。文件只存在浏览器内存（Blob URL），**不上传、不入库**；不导入时显示内置参考原理图。
- **标准件 / 加工件采购与整批报价**：每台车下都有标准件清单与加工件清单（名称/规格、数量、单价、小计、供应商/加工商），按供应商分组小计，支持填写整批议价总价与说明、计算节省额并一键复制询价清单；加工商可收藏为「优质供应商」在采购中优先展示；内置铨洲智造、XCNC 极限智造、嘉立创 CNC、魔猴网、裕禾智造、CNC71 等在线 CNC 报价入口。
- **正式开赛、导入恢复与跨页闭环**：设置页提供**一键清空示例数据**（可填队名/赛季/目标/比赛日）、**JSON 导出文件合并/覆盖导入**、**历史快照一键恢复**（所有高危操作前强制自动 `VACUUM INTO` 备份并执行 `PRAGMA quick_check`）。采购清单可一键**发起报销**并回写零件 `reimbId` 防重复；现金赞助商到账可一键同步 `spo-<id>` 收入流水；在编车辆维护与失败打印任务可一键**转待办**；总览置顶**本周焦点行动条**与**赛前倒计时**，在编车辆支持 12 项**出赛检录清单**。
- **All-in-One 总控层**：顶栏提醒中心铃铛（自动汇总逾期任务、待处理报销、预算预警、维护中车辆、打印异常、赞助/项目节点等）、快捷操作面板（新建 / 导入 / 分析 / CNC 报价入口）、一键 Markdown 队伍战报（复制/下载）、全局 Ctrl+K 搜索扩展到加工商/赞助商/预算分类/采购零件/在编车辆，以及全车队「采购与报价中心」（`#/procurement`）。
- **文档 / 表格智能导入**：顶栏 `⋯` 菜单及快捷操作面板、以及任务、队员、车辆、财务、加工商、赞助商、车辆零件等列表页均支持上传 CSV / TSV / Markdown / JSON / Excel(.xlsx) / Word(.docx) 或粘贴文本，自动识别目标、智能列映射（中英文别名、枚举同义词、日期/金额/关联记录解析）、预览校验后批量写入；文件只在浏览器本地解析，不上传服务器。
- **AI 分析 API（多 Agent 协作）**：`/api/ai/manifest`、`/api/ai/snapshot`（ETag/304、compact）、`/api/ai/report`（Markdown 战报）、`/api/ai/query`（意图 + 回答 + 数据切片）、`/api/ai/apply`（`baseUpdatedAt/baseRev` 条件批量写、冲突 409、单事务 ≤500 条、server 模式分配 rev）；支持 `X-Agent-Id` 标识与 `RM_AI_TOKEN` 鉴权，具体见 [docs/API.md](docs/API.md)。
- **外观与个性化（5 套可切换艺术风格 + 105 枚专属视觉资产）**：支持 **锋墨机甲**（暖白碎墨剪影 · 藏青重装 · 猩红 `!` 警示 · 融合本地碎墨主视觉）、**赛博霓虹**（多彩全息光效 · 45° 斜切玻璃 HUD · 机甲机库主视觉）、**手绘手账**（暖米速写纸 · 钢笔描边 · 荧光笔与和纸胶带 · 爆炸图线稿）、**重彩工坊**（亚麻画布厚涂 · 烫金浮雕画框 · 古典油画机甲 · 火漆印章）、**现代工作台**（默认深/浅 Obsidian-Slate / Alabaster-Paper）；每套皮肤配有 15 枚彩色导航图标、侧边栏吉祥物、品牌微徽记、页面标题徽记、装饰分割条、角标与空态场景插画（共 105 枚纯内联 SVG，[skin-art.js](web/js/skin-art.js)）；可通过顶栏 `⋯` 菜单、外观弹窗（含色卡条与徽记预览）或 `Ctrl K` 命令面板一键实时切换，另含 6 套背景预设 / 本地背景图上传、6 种强调色与舒适 / 紧凑两档密度（背景图仅存本机浏览器 `localStorage['rm.appearance.v1']`、永不上传；登录用户的皮肤/强调色/密度偏好可防抖同步至 `/api/me/prefs`；`rm-skin` 提供首屏防闪烁镜像）。
- **车辆图标 / 主题色 / 负责人自定义**：每台车可单独选择图标（16 种）与主题色（6 种），或按车型自动映射（英雄=盾牌、步兵=准星、哨兵=雷达、工程=扳手、空中=火箭）；车辆选择、详情、进度矩阵、维护页、采购中心与命令面板统一生效；车辆详情页可直接下拉切换负责人、调整显示顺序、一键打开图标样式弹窗。
- **快捷启动**：顶部与车辆页一键打开 SolidWorks、Bambu Studio、RoboMaster 论坛；自动探测常见安装位置、注册表与开始菜单，也可以在设置中填写路径。
- **打印机接入**：直接复用 `bambu-auto-notify` 的 `data/`（`print_log.csv` 与 `config.json`），读取 CSV 历史并连接局域网 MQTT 获取实时状态、进度与错误；支持页面刷新 CSV 与粘贴导入。
- **QQ 机器人**：内置 `/api/bot/query` 纯文本查询与 OneBot 11 webhook（`/api/bot/onebot`），支持群内 @ 或 `/rm` 前缀；可查进度、车辆、财务、打印、队员、项目、赞助、加工。
- **Local-First 混合同步与备份**：升级为 **HLC 混合逻辑时钟 + 字段级 LWW + 数组按子项 `id` 并集合并 + `sync_conflicts` 冲突留痕**（100% 兼容老客户端）；支持**多 Peer 同步目标**（可同时连接中心 Docker Hub 与局域网队友直连，配置 `RM_PEER_SYNC_TOKEN` 即可启用本地直连 `push/pull`），配合 `VACUUM INTO` 快照备份与 JSON 导入导出。
- **零依赖**：Node.js 24 内置 `node:sqlite`、`fetch`、`WebSocket`；没有第三方 npm 包，没有外部 CDN、在线字体或图片。

## 界面预览

| 总览 · 提醒中心 | 车辆维护 · 在编管理 |
| --- | --- |
| ![总览](docs/screenshots/dashboard-dark.png) | ![车辆维护](docs/screenshots/maintenance-dark.png) |

| 采购与报价中心 | 车辆与 3D 整车设计 |
| --- | --- |
| ![采购与报价中心](docs/screenshots/procurement-dark.png) | ![车辆与 3D](docs/screenshots/vehicles-dark.png) |

| 财务预算 | 进度跟踪 |
| --- | --- |
| ![财务预算](docs/screenshots/finance-dark.png) | ![进度跟踪](docs/screenshots/progress-dark.png) |

| 队员进度 | 打印机与制造 |
| --- | --- |
| ![队员进度](docs/screenshots/members-dark.png) | ![打印机](docs/screenshots/printers-dark.png) |

| 加工商汇总 | 赞助商汇总 |
| --- | --- |
| ![加工商](docs/screenshots/manufacturers-dark.png) | ![赞助商](docs/screenshots/sponsors-dark.png) |

> 截图由 `scripts/ui-audit.mjs` 在本机临时服务上生成（2026-12-23，1480×1020 视口，深色主题；`docs/screenshots/*-light.png` 为浅色主题）。浅色主题可在右上角切换。

## 快速开始

### 环境要求

- **Node.js 24 或更高版本**（必须；依赖内置 `node:sqlite`）
- 现代浏览器：Edge / Chrome（推荐最新版）
- Windows 10/11 可获得完整的快捷启动体验；Linux/macOS 也可运行本地服务与界面（快捷启动以论坛外链为主）
- 可选：Docker Desktop / Docker Engine（仅用于部署无界面同步服务）

### 方式一：Windows 一键本地启动（推荐）

```powershell
# 在仓库根目录执行；会自动打开默认浏览器
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1

# 或者双击
scripts\start-local.cmd
```

也可以直接：

```powershell
npm run start:local
# 等价于 node src/server.mjs --mode=local
```

打开 <http://127.0.0.1:8787>。首次启动会在 `data/` 创建 SQLite 数据库并写入一份**可展示的示例数据**（5 台车、9 名队员、20 项任务、7 个预算分类、14 笔流水、6 张报销单、5 个额外项目、5 家加工商、5 家赞助商）。之后所有修改都会保存在 `data/rmmonitor.sqlite`。

首次启动默认**未启用登录**；可通过顶栏 `⋯` 菜单「启用登录保护」或 `/api/auth/setup` 初始化管理员账号。`#/tasks` 与 `#/progress` 共用 SQLite 权威任务源；`#/display` 读取只读脱敏 `GET /api/display`（认证启用后仍免登录可看）；`#/docs` 使用浏览器 Markdown Vault（IndexedDB / localStorage / 本地文件夹）。

> **正式开赛 / 恢复数据**：直接进入「设置 → 备份与导出 → 正式开赛 · 数据初始化与恢复」使用一键清空示例、导入 JSON 或恢复历史快照（所有操作前都会自动备份），**无需手动停服或删除数据库文件**。

### 方式二：Linux / macOS 本地运行

```bash
node src/server.mjs --mode=local --port 8787
# 浏览器打开 http://127.0.0.1:8787
```

local 模式默认只监听 `127.0.0.1`；未初始化用户时不需要登录，初始化首个管理员后界面与受保护接口需要登录（仍只监听本机，请不要直接暴露到公网）。

### 方式三：Docker 部署同步服务（无界面）

同步服务负责多台设备之间的数据同步、数据更新（QQ 机器人 / 打印机上报）与定时备份。它**不托管前端、不执行 3D 渲染**。

```bash
cp .env.example .env
# 编辑 .env：至少把 RM_SYNC_TOKEN 改成一个足够长的随机字符串
docker compose up -d --build

# 验证
curl http://127.0.0.1:8787/api/health
docker compose logs -f rm-sync
```

- 服务名 `rm-sync`，命名卷 `rm_data` 挂载到容器 `/data`（SQLite 与备份都在这里）。
- 端口映射 `${RM_PORT:-8787}:8787`；如果本机 8787 已被 local 模式占用，请在 `.env` 里改 `RM_PORT`（例如 `RM_PORT=8790`）。
- 镜像基于 `node:24-alpine`，只复制 `package.json` 与 `src/`；不需要 `npm install`，也不包含 `web/`。
- 资源限制：`mem_limit: 256m`，带健康检查与 `restart: unless-stopped`；适合树莓派 / 小主机 / NAS。
- **本构建环境没有运行 Docker 守护进程**，因此镜像的 `build/up` 未在本机实际执行；`docker compose config` 已校验，Dockerfile 与 Compose 文件已按 `node:24-alpine` 编写。请在有 Docker 的机器上执行上面的命令。

#### 连接本地应用与同步服务器

1. 启动本地应用（方式一/二），打开右上角「设置」。
2. 在「数据同步」填写：
   - **同步服务器地址**：如 `http://192.168.1.10:8787`（Docker 所在机器地址；本机则 `http://127.0.0.1:8787`，若端口改了请对应修改）
   - **同步令牌**：与 `.env` 中的 `RM_SYNC_TOKEN` 一致
   - **同步间隔**：默认 20 秒（最小 5 秒）
3. 保存后点击「立即同步」。状态会显示待推送条数、最近同步时间、错误（如有）。
4. 第二台电脑重复以上步骤即可共享同一份队伍数据；冲突按 LWW 合并，删除会以 tombstone 传播。

> 若 local 与 server 跑在同一台机器，两者默认都用 8787 会冲突。可以让 Docker 用 `RM_PORT=8790`，或者本地 local 用 `--port 8788`，并在设置里填写对应地址。

## 功能地图

| 页面 | 路由 | 能做什么 |
| --- | --- | --- |
| 大屏展示 | `#/display` | 只读对外展示：实时时钟、队伍与车辆 / 模块进度、任务总览（日 / 周 / 月 / 赛季）、队员任务、文档归档数量、全屏与自动刷新；登录启用后未登录也可打开（读取浏览器本地 Vault） |
| 任务协作 | `#/tasks` | 轻量任务：仅未完成 / 完成两态，日 / 周 / 月 / 赛季，多负责人，按时间 / 按负责人 / 按车辆三视图，智能快捷输入（`@` `#` `!` `/` 日期），乐观勾选、已完成折叠、快捷键 `N` `/` `1/2/3` |
| 文档归档 | `#/docs` | Markdown 文档：6 类模板新建、WYSIWYG 所见即所得编辑（文字颜色/高亮、图片/文件附件、右键菜单、选区浮动工具栏、块插入/拖拽菜单、表格增删、无缝自动保存）、冲突副本与外部变更提示、文件夹 / 标签 / 搜索、导入导出、存储切换（IndexedDB / localStorage / 本地文件夹）、滚动联动大纲、阅读模式、旧数据 seed |
| 总览 | `#/dashboard` | 队伍总进度、五组进度、车辆四维进度、预算检测、最新流水、报销、额外项目、任务、队员、加工商、赞助商、打印机；顶部快捷启动 |
| 车辆与 3D | `#/vehicles` | 车辆卡片（自定义图标/主题色、负责人快速切换）、单车四维进度与预算/任务直达、3D 全息整车设计预览（STEP 曲线采样 + SLDPRT 缩略图 + 图片兜底，导入/拖拽/缩放/自转/复位）、标准件与加工件采购清单、整批报价与询价清单、在线 CNC 报价入口、快捷启动、车辆增删改、车队进度矩阵 |
| 车辆维护 | `#/maintenance` | 正式在编车辆状态实时管理（待命中 / 调试中 / 维护中 / 退役）与状态历史、预算与采购摘要、研发中车辆进度跟进 |
| 采购报价 | `#/procurement` | 全车队标准件/加工件汇总、按供应商比价与收藏优先、筛选/搜索、整批报价与节省额、按车辆汇总与复制询价清单、导出 CSV、CNC 在线报价入口 |
| 进度跟踪 | `#/progress` | 任务 KPI、看板/列表视图、组别/车辆/负责人筛选、搜索、拖拽或快捷改状态、任务增删改、逾期提醒 |
| 财务预算 | `#/finance` | 总预算/已用/可用、分类预算检测（健康/预警/超支）、流水、报销进度与状态流转、额外项目进度；报销打款自动生成联动流水 |
| 队员进度 | `#/members` | 队员卡片/列表、任务负荷、平均完成度、组别筛选、队员增删改与详情 |
| 加工商 | `#/manufacturers` | 工艺能力、评分、准时率、交期、订单与累计金额、状态筛选、对比与增删改 |
| 赞助商 | `#/sponsors` | 承诺/到账/待回款、到账率、权益、状态与类型筛选、增删改 |
| 打印机 | `#/printers` | 实时打印机卡片、MQTT 状态、打印任务记录、成功率/耗时/耗材、CSV 刷新与导入、QQ 查询测试 |
| 赛季与归档 | `#/seasons` | 新建赛季、切换当前赛季、归档旧赛季与归档说明，只读回看历史赛季快照（车辆 / 任务 / 预算 / 队员统计） |
| 设置 | `#/settings` | 队伍信息、主题、外观与个性化（背景图/强调色/密度）、同步、快捷启动路径、Bambu 数据目录、QQ 机器人测试台、备份列表/导出、Docker 说明、用户与权限管理（admin）、个人账号与修改密码 |

其他交互：

- `Ctrl + K`（macOS 为 `⌘ + K`）打开全局命令面板：搜索页面、车辆、队员、任务、项目、加工商、赞助商、预算分类、采购零件、在编车辆，或直接触发导入表格、生成战报、导出采购 CSV、快捷启动等动作。
- 右上角主题按钮在深色 / 浅色之间切换；首次默认跟随系统。
- 顶栏同步胶囊显示「本地模式 / 已同步 / 同步中 / 同步异常」，点击可配置或立即同步。
- 顶栏精简为高频控件：全局搜索、快捷操作 `+`、提醒中心铃铛、同步状态胶囊、主题切换与 `⋯` 更多菜单（收纳导入表格、一键战报、5 套皮肤即时切换、外观与个性化，以及「启用登录保护」/「我的账号」等账户入口）。

## 架构

```text
┌──────────────────────────── 本机（local 模式）────────────────────────────┐
│ 浏览器 UI（原生 ESM）                                                      │
│  · 5 套可切换艺术风格皮肤      · 车辆 3D 全息预览（本机 CSS/GPU 变换）       │
│  · 导入原理图 → Blob URL 临时预览，不上传、不入库                          │
│                              │ /api（仅 127.0.0.1）                         │
│ Node 本地进程（零 npm 依赖）                                               │
│  · HTTP 服务 + 静态前端        · SQLite（data/rmmonitor.sqlite）            │
│  · 记录 CRUD + tombstone      · 同步客户端（推送脏记录、按游标拉取）        │
│  · Bambu CSV 自动导入 + MQTT  · SolidWorks/Bambu Studio/论坛快捷启动        │
│  · /api/bot/query 测试台       · 本地 VACUUM INTO 备份 / JSON 导出          │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTPS /api/sync/push、/api/sync/pull
                                   │ Authorization: Bearer <RM_SYNC_TOKEN>
┌──────────────────────────── Docker（server 模式）──────────────────────────┐
│ Node 同步服务（无界面，无 web/ 静态资源）                                   │
│  · /api/sync/push、/api/sync/pull（LWW、单调 rev、游标）                    │
│  · /api/printers/ingest（外部桥接上报实时快照，自动清洗敏感字段）           │
│  · /api/bot/query、/api/bot/onebot（QQ 机器人查询）                         │
│  · /api/backup、/api/backups、/api/backups/:file（SQLite 快照备份）         │
│  · 单进程 SQLite，卷 /data，mem_limit 256m，健康检查                        │
└────────────────────────────────────────────────────────────────────────────┘
```

> 补充：V2 三支柱由浏览器端的 `web/js/markdown.js`、`web/js/vault.js`、`web/js/rich-editor.js` 实现，数据存 IndexedDB / localStorage / 本地文件夹，不依赖中心数据库；用户认证、角色权限与会话由 `src/auth.mjs` 提供（`/api/auth/*`、`/api/me/prefs`）；`/api/ai/*` 提供多 Agent 只读快照、战报与条件写回。

### 数据流与冲突规则

- 12 个同步集合：`settings`、`vehicles`、`tasks`、`members`、`budgets`、`transactions`、`reimbursements`、`projects`、`manufacturers`、`sponsors`、`printJobs`、`printers`。
- 本地写入标 `dirty`，推送时携带 `updatedAt` 与 `data`；服务端按 `(updatedAt, canonicalJSON(data))` 字典序比较，较大者胜出；相同内容重复推送幂等。
- 删除是逻辑删除（tombstone），会随同步传播；删除不存在记录也安全。
- 本地客户端记住 `server_cursor` 与 `server_id`；服务器更换后自动全量重拉。被服务端拒绝的本地记录会用权威值覆盖。
- `localSettings`（同步地址/令牌、快捷启动路径、Bambu 数据目录、主题）只保存在本地 SQLite，**不进入同步集合、不进入 JSON 导出**。
- 用户与会话保存在本地 SQLite 的 `users` / `sessions` 表，**不进入 12 个同步集合、不参与同步与 `/api/export`**，但包含在 SQLite 备份中。
- V2 三支柱（`#/display` / `#/tasks` / `#/docs`）读写浏览器 Markdown Vault（IndexedDB / localStorage / 本地文件夹），与 SQLite 的 12 个集合相互独立；可在文档页用「从现有平台数据生成」一次性导入种子。
- 首次启动的示例数据带固定的旧时间戳，因此接入已有真实数据的服务器时不会覆盖较新的记录。

### 进度与预算口径

- 单车总进度 = 机械、电控、算法、硬件四个维度的算术平均（四舍五入）。
- 队伍各组进度：机械/电控/算法/硬件为所有车辆对应维度的平均；运营取队伍设置里的「队伍运营进度」。
- 队伍总进度 = 五个组进度等权平均。
- 预算：`总预算 = Σ 预算分类额度`；`已花 = Σ 支出流水`；`在途 = Σ 状态为待审核/审核中/已批准的报销`；`已用 = 已花 + 在途`；`可用 = 总预算 − 已用`；执行率 ≥ 85% 预警，> 100% 超支。
- 报销状态推进到「已打款」时，前端 store 自动生成一条 `id = reimb-<报销单id>` 的支出流水（分类、金额、日期、经办人联动）；改为其他状态或删除报销单时自动移除该联动流水。该逻辑由本地 store 在调用记录接口时完成，因此同步后其他端也会看到流水。
- 任务状态：待开始 / 进行中 / 待验收 / 已完成 / 受阻；`已完成` 的任务进度自动为 100%。

## 配置

### 本地设置（界面「设置」页）

| 设置 | 说明 |
| --- | --- |
| 主题 | 跟随系统 / 浅色 / 深色；主题切换即时生效 |
| 同步服务器地址 / 令牌 / 间隔 / 自动同步 | 对应 `syncServerUrl` / `syncToken` / `syncIntervalSec` / `autoSync` |
| SolidWorks 路径 / Bambu Studio 路径 / 论坛 URL | 留空时自动探测；路径只在本机保存 |
| Bambu 数据目录 | 默认留空（自动回退到仓库内 `integrations/bambu-auto-notify/data`）；可在设置页填写或通过 `RM_BAMBU_DATA_DIR` 指定 |
| 自动导入 CSV / 启用 MQTT | 控制 `print_log.csv` 轮询与局域网打印机实时连接 |

### 环境变量

完整示例见 [`.env.example`](.env.example)。常用变量：

| 变量 | 适用模式 | 默认 / 说明 |
| --- | --- | --- |
| `RM_MODE` | 两者 | `local`（默认）或 `server`；命令行 `--mode` 优先 |
| `PORT` / `HOST` | 两者 | local 默认 `8787` / `127.0.0.1`；server 默认 `8787` / `0.0.0.0` |
| `RM_DATA_DIR` | 两者 | 默认 `./data`；Docker 中为 `/data` |
| `RM_DB_PATH` / `RM_BACKUP_DIR` | 两者 | 默认由 `RM_DATA_DIR` 推导 |
| `RM_BACKUP_INTERVAL_MIN` | 两者 | 定时备份间隔分钟数，默认 720；0 关闭定时（仍可手动备份） |
| `RM_BACKUP_KEEP` | 两者 | 备份保留数量，默认 14 |
| `RM_SYNC_TOKEN` | server | 同步接口 Bearer 令牌；**server 模式务必设置** |
| `RM_BOT_TOKEN` | server | `/api/bot/query` 独立令牌；未设回退 `RM_SYNC_TOKEN` |
| `RM_ONEBOT_API_URL` | server | OneBot 11 HTTP API 地址，如 `http://127.0.0.1:3001` |
| `RM_ONEBOT_TOKEN` | server | 调用 OneBot HTTP API 的 Bearer 令牌 |
| `RM_ONEBOT_WEBHOOK_TOKEN` | server | OneBot webhook 鉴权令牌；未设回退 `RM_BOT_TOKEN` / `RM_SYNC_TOKEN` |
| `RM_SYNC_SERVER_URL` / `RM_SYNC_TOKEN` | local | 同步客户端默认地址/令牌（也可在设置页保存） |
| `RM_BAMBU_DATA_DIR` / `RM_BAMBU_AUTO_IMPORT` / `RM_BAMBU_MQTT` | local | Bambu 数据目录、CSV 自动导入（1/0）、MQTT 开关（1/0） |
| `RM_SOLIDWORKS_PATH` / `RM_BAMBU_STUDIO_PATH` / `RM_FORUM_URL` | local | 快捷启动路径与论坛地址 |
| `RM_THEME` | local | `system` / `light` / `dark` |
| `RM_TZ` | 两者 | 默认 `Asia/Shanghai` |

> 本地应用不会自动读取 `.env` 文件：`.env` 主要供 Docker Compose 做变量替换；直接运行 `node src/server.mjs` 时请使用系统环境变量、命令行参数，或在设置页保存（保存在 SQLite 的本地设置）。Docker 容器内环境变量由 Compose 注入。

## 打印机接入（Bambu / 拓竹）

可复用本地的 `bambu-auto-notify` 数据目录（在设置页或 `RM_BAMBU_DATA_DIR` 指定）：

- `data/print_log.csv`：`机器名称, 任务名称, 开始时间, 完成时间, 结果`
- `data/config.json`：机器人凭据与 `printers[]`（`name` / `ip` / `access_code` / `serial`）

本项目的接入方式：

1. **历史任务**：local 模式启动时导入 `print_log.csv`，之后每 60 秒检查文件 mtime，变化才重新导入；CSV 被整表替换时，来源为 `bambu-auto-notify` 的旧任务会被软删除，其他来源（手动导入）不受影响。
2. **任务解析**：任务名开头的「学号 + 姓名」（如 `B25061234张三-...`）会解析为负责人；`1h57m`、`12min42s`、`38m` 与 `58g` 等会解析为预估时长与耗材重量。
3. **实时状态**：读取 `config.json` 的 `printers[]`，连接每台打印机 `ip:8883` 的 MQTT over TLS（用户名 `bblp`，密码为 `access_code`），订阅 `device/<serial>/report`。状态映射为打印中 / 已暂停 / 空闲 / 已完成 / 故障 / 准备中 / 离线 / 未知；进度、剩余时间、任务名、错误码（`print_error` 与 `hms`）写入 `printers` 集合，供界面与机器人查询。
4. **安全**：`access_code` 只在 local 进程内存中使用，不写入 SQLite、不同步、不出现在接口或日志；`printers` 快照只包含名称、型号、序列号前缀、状态、进度、问题等非敏感字段。server 模式的 `/api/printers/ingest` 会清洗掉 `ip`、`access_code`、`app_secret` 等字段。
5. **手动导入**：打印机页面「导入 CSV」可粘贴 CSV 文本或选择 `.csv` 文件，仅合并、不删除旧记录（来源默认 `csv-upload`）。
6. **CSV 不可用 / 无 config**：不会删除已有任务；会根据 CSV 里出现过的机器名生成离线设备记录，界面仍可查看历史。

> 当前机器上真实 CSV 有 39 条历史任务；如果某条历史任务缺少完成时间且结果为「打印中」，它会按 CSV 原样显示。MQTT 是否在线取决于打印机局域网可达性；离线时界面显示离线并保留上次快照。参考项目目录不会被本项目修改。

## QQ 机器人查询

### 指令

在群里 `@机器人` 并发送以下文本（或直接发送，取决于接入方式），也可以私聊：

| 指令 | 回复内容 |
| --- | --- |
| `/rm` 或 `帮助` | 指令列表与当前赛季目标 |
| `/rm 进度` / `进度` / `总览` / `状态` | 队伍总进度、五组进度、车辆进度、任务与预算摘要 |
| `/rm 车辆` / `车辆` | 每台车的四维进度与总进度 |
| `/rm 财务` / `财务` / `预算` / `报销` / `流水` | 总预算、已用/可用、执行率、预算预警、在途报销、最新流水 |
| `/rm 打印` / `打印` / `打印机` | 各打印机实时状态 + 打印任务统计（完成/失败/打印中、成功率、耗时、耗材、最近任务） |
| `/rm 队员` / `队员` / `成员` | 队员任务数、进行中、平均完成度、高负荷提醒 |
| `/rm 项目` / `项目` / `额外` | 额外项目进度与预算花费 |
| `/rm 赞助` / `赞助` | 赞助承诺/到账/待回款、到账率与赞助商列表 |
| `/rm 加工` / `加工` | 加工商数量、评分、准时率、累计金额与列表 |

回复为纯文本、最多 1800 字符（超出截断并加 `…`）；数据直接读取同步数据库，不依赖前端页面是否打开。

### 接入方式 A：官方 QQ 机器人 / 自建适配器（HTTP 查询）

server 模式提供：

```http
POST /api/bot/query
Authorization: Bearer <RM_BOT_TOKEN 或 RM_SYNC_TOKEN>
Content-Type: application/json

{ "text": "/rm 打印", "user": "12345", "channel": "group" }
```

响应：

```json
{ "ok": true, "intent": "printers", "reply": "【RoboMonitor · 打印机】\n……" }
```

local 模式的 `/api/bot/query` 不需要令牌，设置页的「QQ 机器人测试台」就是调用它。把官方机器人（如 `qq-botpy`）收到的群 @ 消息文本转给该接口，再把 `reply` 发回群即可；如果使用参考项目 `bambu-auto-notify` 的官方机器人，可在其 `on_message` 里增加一次 HTTP 调用，将 `reply` 作为被动回复发送。官方 QQ 机器人群主动推送受平台权限限制，被动回复不受影响。

### 接入方式 B：OneBot 11（NapCat / Lagrange / LLOneBot 等）

在 `.env` 中配置：

```dotenv
RM_ONEBOT_API_URL=http://127.0.0.1:3001
RM_ONEBOT_TOKEN=你的 OneBot HTTP API 令牌
RM_ONEBOT_WEBHOOK_TOKEN=你的 webhook 令牌
```

把 OneBot 实现的 HTTP 事件上报地址指向：

```text
http://<同步服务器地址>:8787/api/bot/onebot
```

- 请求体为 OneBot 11 `message` 事件；webhook 鉴权使用 `RM_ONEBOT_WEBHOOK_TOKEN`（或回退令牌），按 OneBot 的 `Authorization: Bearer` 头传递。
- 群聊仅当消息 @ 机器人自身（`self_id`）或以 `/rm` / `rm ` 开头时响应；私聊直接响应。CQ 码与 `[CQ:at,...]` 会被去除。
- 回复通过 OneBot HTTP API `POST <RM_ONEBOT_API_URL>/send_group_msg` 或 `/send_private_msg` 发送，携带 `Authorization: Bearer <RM_ONEBOT_TOKEN>`。
- 发送失败只记录日志，不影响其他消息；OneBot webhook 需要从 QQ 接入端能访问到同步服务器。

> 本项目不内置 QQ 登录协议实现，只提供查询接口与 OneBot webhook 适配；QQ 机器人本身需由你按平台要求部署与授权。

## 数据、备份与恢复

- **数据库**：`data/rmmonitor.sqlite`（WAL 模式；同目录下 `-wal` / `-shm` 为运行时文件）。
- **JSON 导出**：设置页「导出 JSON」或 `GET /api/export`，下载全部 12 个集合的业务记录（不含本地设置/令牌/路径）。
- **备份**：`POST /api/backup`（或设置页「立即备份」）使用 `VACUUM INTO` 生成 `data/backups/rmmonitor-YYYYMMDD-HHmmss.sqlite`（同秒重名追加序号）；按 `RM_BACKUP_KEEP` 清理最旧文件。启动时若距上次备份超过 `RM_BACKUP_INTERVAL_MIN` 会补做一次；local 与 server 都启用，server 是重点。
- **远端备份**：本地设置页「请求服务器备份」会调用同步服务器的 `POST /api/backup`，备份文件保存在服务器的 `/data/backups`（命名卷 `rm_data`）。
- **一键恢复与导入（推荐）**：
  - 在设置页「备份与导出」点击任意历史快照的 **「恢复」** 按钮（`POST /api/backups/:file/restore`）：自动先校验 `PRAGMA quick_check`、再备份当前库、随后在单事务内恢复 `records`（保留当前账号/会话/本地设置）。
  - 点击 **「导入 JSON 恢复」**（`POST /api/import`）：预览各集合条数后选择「合并导入」或「覆盖恢复」，同样先自动备份。
- **手动恢复（容器/离线场景）**：停止进程后把 `rmmonitor-*.sqlite` 复制为 `data/rmmonitor.sqlite`，删除 `-wal`/`-shm` 后重启。
- **建议**：定期把 `data/backups` 或导出的 JSON 复制到另一块磁盘 / NAS；`.env` 与本地 `data/` 已被 `.gitignore` 排除，不要提交到版本库。

## 安全说明

- local 模式默认只监听 `127.0.0.1`；未初始化用户时无登录，初始化首个管理员（`/api/auth/setup` 或登录页）后启用用户认证：写接口按 `admin` / `lead` / `member` / `viewer` 角色校验，会话为 HttpOnly `rm_session` Cookie（30 天），密码以 `scrypt` 加盐哈希保存，登录连续失败锁定 30 秒。请设置足够强的密码，且不要直接暴露到公网；若需跨机访问，请放在可信内网或加一层反向代理/认证。
- 认证启用后的 local 模式，静态资源、`/api/health`、`/api/auth/*` 公开接口与 `/api/ai/*` 仍免用户会话（`/api/ai/*` 依赖本机 Host 校验且只读/条件写；多人共用本机请留意）；其余 `/api/**` 需要已登录会话。
- server 模式除 `/api/health` 与 `/` 外均要求 Bearer 令牌（若未配置 `RM_SYNC_TOKEN` 将跳过鉴权并在启动日志发出 WARN，请务必配置强随机令牌）；Docker Compose 中未设置 `RM_SYNC_TOKEN` 会直接报错。
- 打印机 `access_code`、QQ 机器人 `app_secret` 等只存在你本机的参考项目中；本项目不读取、不输出、不同步这些字段。
- 同步通道在 Docker 部署下默认是明文 HTTP；跨公网请使用 HTTPS 反向代理（Caddy / Nginx / Cloudflare Tunnel 等）或内网 VPN。
- 3D 导入图片在浏览器本地解析；本项目不提供图片上传接口。仍建议只导入可信来源的图片文件。

## 项目结构

```text
RoboMasterMonitor/
├─ src/                    # Node 后端（零依赖 ESM）
│  ├─ server.mjs           # local/server 双模式 HTTP 服务、静态文件、路由
│  ├─ db.mjs               # SQLite Store、记录/软删/备份
│  ├─ domain.mjs           # 进度/预算/统计口径与 AI 快照/战报构建
│  ├─ seed.mjs             # 首次启动示例数据
│  ├─ sync.mjs             # 服务端 LWW 同步 + 客户端同步器
│  ├─ bot.mjs              # QQ 查询与 OneBot 11
│  ├─ printers.mjs         # CSV 导入、任务解析、打印机服务
│  ├─ bambu-mqtt.mjs       # 最小 MQTT 3.1.1 over TLS 客户端
│  ├─ auth.mjs             # 用户/会话/角色权限（scrypt、Cookie、页面模板）
│  ├─ launcher.mjs         # SolidWorks/Bambu Studio/论坛探测与启动
│  └─ config.mjs / util.mjs
├─ web/                    # 本地前端（原生 HTML/CSS/ESM，无构建）
│  ├─ index.html
│  ├─ css/                 # 设计令牌、布局、组件、各页面样式
│  ├─ js/                  # app、store、ui、forms、icons、domain、pages/*（15 个路由页面）
│  │  ├─ markdown.js       # frontmatter 解析/序列化 + 安全 Markdown 渲染
│  │  ├─ vault.js          # Markdown Vault（IndexedDB/localStorage/本地文件夹/冲突副本/导入导出/seed）
│  │  ├─ rich-editor.js    # WYSIWYG 块编辑器内核（Markdown ↔ 块模型）
│  │  ├─ table-import.js / import-dialog.js  # CSV/TSV/Markdown/JSON/XLSX/DOCX 本地解析与导入向导
│  │  ├─ cad-viewer.js     # STEP 曲线采样 / SLDPRT 缩略图本地 3D 预览
│  │  ├─ insights.js / charts.js / dashboard-layout.js / appearance.js / auth.js / vehicle-model.js
│  │  └─ ...
│  └─ assets/blueprints/   # 5 类内置参考原理图 + 通用图
├─ scripts/                # 启动脚本、前端检查、UI 审计/交互冒烟
├─ tests/                  # node:test 自动化测试（29 个文件）
├─ docs/                   # CONTRACT.md、API.md、QQ-BOT.md、V2-PROPOSAL.md、screenshots/
├─ data/                   # 运行时生成（已忽略）：SQLite、备份、日志
├─ Dockerfile / docker-compose.yml / .env.example
└─ package.json
```

## 开发与测试

```bash
# 后端 + 同步（HLC/字段级合并/多 Peer）+ 数据生命周期 + 打印机 + 机器人 + 认证 + AI API + V2 Vault/编辑器等自动化测试（零依赖，当前 302 项）
node --test
# 或
npm test

# 前端静态检查：所有 JS 语法、相对导入、index.html 资源
npm run check:web

# 端到端同步集成测试（临时 local + server 实例、随机端口与临时数据目录）
npm run test:integration

# 可选的 UI 审计（需要先启动 local 服务；会通过 Chrome CDP 截图并收集控制台错误）
node scripts/ui-audit.mjs --base http://127.0.0.1:8787 --routes dashboard,vehicles --theme dark --out docs/screenshots --prefix audit
# 3D 预览台交互冒烟：拖拽旋转、正视按钮、导入/还原原理图
node scripts/ui-smoke.mjs --base http://127.0.0.1:8787
```

- 后端测试使用临时目录与临时端口，不访问真实打印机、不读取真实 `config.json`，不会发送 QQ 消息。
- 前端是原生 ESM，没有打包步骤；修改 `web/` 后刷新浏览器即可（静态文件 `Cache-Control: no-cache`）。
- 当前基线（2026-12-23）：`tests/` 29 个文件 **302** 项全通过；`check:web` 39 个 JS 模块、162 个相对导入（含路由级与大弹窗动态 `import()`）、27 个 `index.html` 资源；`test:integration` 19/19 通过；静态资源支持内存缓存、预压缩 gzip 与弱 `ETag` / `304`（含 `Vary: Accept-Encoding`）；`app.js` 静态启动图 15 个模块（446.7 KiB）；4 张主题主视觉压缩至 **0.40 MB**。同步层已升级为 **HLC 混合逻辑时钟 + 字段级 LWW + 数组按子项 `id` 并集合并 + `sync_conflicts` 冲突留痕 + 多 Peer 直连/中心统一协议**；`#/tasks` 与 `#/progress` 共用 SQLite 权威源，`#/display` 直连只读脱敏 `GET /api/display`。
- 接口与数据模型细节见 [`docs/API.md`](docs/API.md) 与 [`docs/CONTRACT.md`](docs/CONTRACT.md)；QQ 机器人接入细节见 [`docs/QQ-BOT.md`](docs/QQ-BOT.md)。

## 已知限制与说明

- **3D 预览**：STEP / STP 由本地轻量解析器提取线框边与三角网格（AP242 三角面或 BREP 点/边/面），并对 `CIRCLE`/`ELLIPSE`（整圆 32 段、圆弧按角度自适应）与 `B_SPLINE_CURVE_WITH_KNOTS`（de Boor 采样 8–48 点）做曲线采样，用 Canvas 2D 做实时 3D 正交投影，适合预览零件/整车轮廓与结构；不包含曲面填充/三角化（线框无实体面）、`TRIMMED_CURVE` 等复杂曲线回退直线，有理 B 样条忽略权重；SLDPRT / SLDASM 为 SolidWorks 专有格式，仅提取内嵌缩略图或文件信息，完整几何请在 SolidWorks 中打开或另存为 STEP 再导入。导入文件不持久化是设计选择（「临时预览」）。
- **外观个性化存储**：背景图（dataURL）仅保存在本机浏览器 `localStorage['rm.appearance.v1']`，绝不上传服务器、不同步、不进 JSON 导出与备份；登录用户的皮肤/强调色/密度及背景预设参数（不含图片）会防抖同步到 `/api/me/prefs`。清理浏览器站点数据或点击「恢复默认」即可重置。
- **SolidWorks / Bambu Studio 快捷启动**在 Windows 上通过路径探测 + `spawn` 实现；未检测到时可在设置中填写路径。Linux/macOS 上自动探测与启动能力有限，论坛外链仍可用。
- **Docker 镜像未在本环境实际构建**（Docker 守护进程未运行）；Compose 变量与配置已校验。请在有 Docker 的环境执行 `docker compose up -d --build`，首次启动后查看健康检查。
- **MQTT 为自实现最小客户端**，只读订阅、不控制打印机；拓竹固件字段如有变化可能需要调整解析（`src/printers.mjs` / `src/bambu-mqtt.mjs`）。未收到上报时状态显示「已连接 / 未知」或「离线」。
- **同步服务是单节点 SQLite**，不是分布式数据库；LWW 适合小团队多端使用，但不提供字段级合并或用户级权限。多端同时修改同一条记录时，时间戳较新的一方生效。
- **V2 三支柱数据独立**：`#/display`、`#/tasks`、`#/docs` 读写浏览器 Markdown Vault（IndexedDB / 本地文件夹），不使用 SQLite，也不参与 12 集合同步与 `/api/export`；换浏览器或清理站点数据前请导出或绑定本地文件夹。未登录时 `#/display` 读取浏览器本地 Vault。
- **WYSIWYG 编辑器限制**：支持标题 / 列表 / 待办 / 引用 / 代码 / 表格（行列增删）/ 分割线 / 链接 / 文字颜色 / 背景高亮 / 图片 / 文件附件 / 加粗 / 斜体 / 删除线 / 行内代码，块拖拽排序、选区浮动工具栏、块插入菜单、块操作菜单与右键上下文菜单；附件限制为单张图片 ≤10MB、单文件 ≤30MB，保存在浏览器 Vault（IndexedDB 单独 `attachments` 存储 / localStorage）或本地文件夹 `attachments/`，暂不支持「导出全部」打包二进制附件、删除文档时自动清理孤儿附件；仍不支持下划线、wiki 链接语法、表格行列拖拽 / 列宽调整、版本历史、评论、分栏 / 高亮块 / 多维表格等飞书专属块。
- **V2 页面截图未更新**：`docs/screenshots/` 仍只有早期主数据页面（深/浅主题各 11 张），大屏 / 任务 / 文档 / 赛季页面截图待补。
- **QQ 机器人**只提供查询与 OneBot webhook 适配，不包含 QQ 登录协议；官方机器人主动推送受平台权限限制。OneBot 事件发送失败只记日志、不重试。
- **示例数据**仅用于首次展示；真实赛季数据请自行录入或通过同步服务器获取。示例数据中的姓名、金额、供应商均为演示内容。
- Bambu 数据目录默认留空（存在时自动回退至 `<repo>/integrations/bambu-auto-notify/data`，也可在设置页填写或通过 `RM_BAMBU_DATA_DIR` 指定）；在 Linux/macOS 或 Docker 中不使用 Windows 路径。

## 文档

- [`docs/CONTRACT.md`](docs/CONTRACT.md)：工程契约（数据模型、API、计算口径、打印机、同步、备份、测试要求）
- [`docs/API.md`](docs/API.md)：后端接口与实现说明
- [`docs/QQ-BOT.md`](docs/QQ-BOT.md)：QQ 机器人 / OneBot 11 接入步骤与示例
- [`docs/V2-PROPOSAL.md`](docs/V2-PROPOSAL.md)：Markdown 三支柱（大屏 / 任务 / 文档）需求、持久化设计与验收清单
- [`docs/screenshots/`](docs/screenshots/)：界面截图
