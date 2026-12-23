# RoboMonitor · 工程契约

> 版本：1.0.0  
> 运行环境：Node.js 24+（`node:sqlite` 内置，零 npm 依赖），现代浏览器（Edge / Chrome）。  
> 进程模式：`local`（本机完整应用）与 `server`（Docker 无界面同步服务）。

## 1. 目标与边界

- **local 模式**：提供界面、3D 临时预览、本机应用快捷启动、局域网打印机采集（Bambu MQTT）、离线 SQLite、可选向同步服务器同步。
- **server 模式**：只提供同步、数据更新（机器人 / 打印机上报）、定时备份。**不托管前端资源**，不执行 3D 渲染与桌面启动。
- 不引入任何第三方 npm 包；不依赖外部 CDN、字体或在线图片。
- 渲染与临时原理图始终留在浏览器本地，不上传服务器、不写入数据库。
- 严禁把 `bambu-auto-notify/data/config.json` 里的 `access_code`、`app_secret` 写入同步数据、日志、接口返回值或测试夹具。

## 2. 文件所有权

| 范围 | 所有者 | 说明 |
| --- | --- | --- |
| `src/**`、`tests/**`、`package.json`、`Dockerfile`、`docker-compose.yml`、`.env.example`、`.dockerignore`、`.gitignore`、`docs/API.md`、`docs/CONTRACT.md` | 项目主控（VibeBoss 线程 lead） | 后端、测试、部署、契约 |
| `web/**`、`scripts/**`、`README.md`、截图、`docs/V2-PROPOSAL.md` | 项目主控 / 前端协作者 | 界面与本地启动脚本 |

> 原 dsh Agent Team（backend / fe-* / settings 子代理）的协作阶段已结束，仓库现由 VibeBoss 线程 lead 主控；共享记忆见 `.vibeboss-memory/`。

## 3. 数据集合（同步范围）

所有业务记录都是带 `id` 的普通 JSON 对象，字符串状态使用下列中文枚举。集合白名单：

`settings` `vehicles` `tasks` `members` `budgets` `transactions` `reimbursements` `projects` `manufacturers` `sponsors` `printJobs` `printers`

> V2 三支柱（`#/display`、`#/tasks`、`#/docs`）使用浏览器 Markdown Vault（IndexedDB / localStorage / File System Access 本地文件夹），与上述 SQLite 同步集合相互独立，不参与同步与 `/api/export`；认证相关的 `users` / `sessions` 表同样只存本地 SQLite。文档图片与文件附件通过 Vault 的 `attachments/` 存储（IndexedDB 单独 `attachments` object store / localStorage `rm.vault.attachments.v1` / 本地文件夹 `attachments/`），Markdown 中以相对路径引用，不进入 SQLite 同步集合与文档列表。详见 `docs/V2-PROPOSAL.md`。

### 3.1 settings（仅一条 `id: "team"`，可同步）

```json
{
  "id": "team", "teamName": "示例战队", "season": "2027 赛季",
  "operationsProgress": 58, "goal": "区域赛 · 八强",
  "motto": "把每一次迭代，变成赛场上的确定性。"
}
```

### 3.2 vehicles

```json
{
  "id": "veh-hero", "name": "英雄 H1", "code": "01", "type": "英雄",
  "icon": "", "tone": "",
  "blueprint": "hero", "status": "联调中", "ownerId": "mem-chen",
  "dueDate": "2027-01-20", "order": 1, "description": "……",
  "budget": 26000,
  "standardParts": [
    {"id":"part-hero-s1","name":"M3508 无刷电机","spec":"官方 P19 减速箱 · 底盘驱动",
     "qty":4,"unitPrice":299,"supplierId":"mfr-005","supplierName":"",
     "link":"https://www.robomaster.com/zh-CN","note":"备件多买 1 台"}
  ],
  "machinedParts": [
    {"id":"part-hero-m1","name":"云台底板","spec":"6061-T6 · 阳极氧化黑",
     "qty":1,"unitPrice":680,"supplierId":"mfr-001","supplierName":"","link":"",
     "note":"CNC 三轴 + 表面处理"}
  ],
  "batchQuoteTotal": 2080, "batchQuoteNote": "星轨精密整批议价 · 含阳极氧化",
  "commissioned": false, "commissionedAt": "", "serviceStatus": "", "statusLog": [],
  "progress": {"mechanical": 86, "electrical": 78, "algorithm": 64, "hardware": 72}
}
```

- `type`：英雄 / 步兵 / 哨兵 / 工程 / 空中 / 自定义
- `icon` / `tone`：可选的外观个性化字段——自定义车辆图标（`car`/`shield`/`target`/`rocket`/`wrench`/`cpu`/`zap`/`cube`/`layers`/`radar`/`flag`/`star`/`pin`/`activity`/`printer`/`globe`）与主题色（`accent`/`violet`/`cyan`/`amber`/`pink`/`success`）；为空时按车型自动映射（英雄=shield/accent、步兵=target/cyan、哨兵=radar/violet、工程=wrench/amber、空中=rocket/pink、自定义=car/accent），见 `web/js/vehicle-model.js` 的 `vehicleVisual`。
- `order`：车辆显示顺序（数字越小越靠前）。
- `blueprint`：hero / infantry / sentry / engineer / air / generic
- `status`：预研中 / 设计中 / 加工中 / 装配中 / 联调中 / 测试中 / 已完成
- `progress.*`：0–100 整数，四舍五入后使用
- `budget`：车辆预算（元，≥0，默认 0）。
- `standardParts` / `machinedParts`：标准件 / 加工件采购清单；每条字段 `{id,name,spec,qty,unitPrice,supplierId,supplierName,link,note}`。`supplierId` 指向 `manufacturers.id`（匹配不到时展示 `supplierName` 自定义供应商/加工商）；`qty` 取整 ≥1，`unitPrice` 两位小数 ≥0，小计 = `qty × unitPrice`。
- `batchQuoteTotal` / `batchQuoteNote`：整批议价后总价（0 表示未填写）与议价说明；整批询价按供应商/加工商分组小计，`savings = 明细合计 − 整批报价`。
- `commissioned` / `commissionedAt` / `serviceStatus`：四维进度平均达到 100 时自动转为「正式在编」（`commissioned=true`、`commissionedAt=YYYY-MM-DD`、默认 `serviceStatus='待命中'`），在编后不因进度回落自动撤销；`serviceStatus`：待命中 / 调试中 / 维护中 / 退役。
- `statusLog`：在编车辆状态变更历史 `[{at,status,note}]`（旧→新，最多保留 30 条）。
- 车辆采购、预算与在编状态的纯函数口径见 `web/js/vehicle-model.js`（前端同构模块，不新增同步集合）。

### 3.3 tasks

```json
{
  "id": "tsk-001", "title": "英雄底盘装配与走线", "vehicleId": "veh-hero",
  "category": "机械", "ownerId": "mem-lin", "status": "进行中",
  "priority": "高", "progress": 70, "dueDate": "2026-12-28", "description": "……"
}
```

- `category` / `group`：机械 / 电控 / 算法 / 硬件 / 运营
- `status`：待开始 / 进行中 / 待验收 / 已完成 / 受阻
- `priority`：高 / 中 / 低
- `vehicleId` 可为空字符串（运营等公共任务）

### 3.4 members

```json
{
  "id": "mem-chen", "name": "陈昊", "studentId": "", "group": "机械",
  "role": "机械组长", "status": "在队", "order": 1,
  "skills": "SolidWorks、CNC 跟进", "contact": "", "note": ""
}
```

- `group`：机械 / 电控 / 算法 / 硬件 / 运营
- `status`：在队 / 休假 / 离队

### 3.5 budgets、transactions、reimbursements

```json
// budgets
{"id":"bud-mech","name":"机械加工","amount":26000,"order":1,"note":"CNC、钣金、表面处理"}
// transactions
{"id":"txn-001","title":"英雄底盘 CNC 加工（首批）","amount":6800,"type":"支出",
 "budgetId":"bud-mech","date":"2026-12-18","handlerId":"mem-chen",
 "vehicleId":"veh-hero","note":""}
// reimbursements
{"id":"reimb-001","title":"英雄云台 CNC 加急件","applicantId":"mem-chen","amount":1200,
 "budgetId":"bud-mech","status":"审核中","submittedAt":"2026-12-17",
 "invoiceCount":1,"note":""}
```

- `transactions.type`：支出 / 收入；收入记录的 `budgetId` 可为空字符串。
- `reimbursements.status`：待审核 / 审核中 / 已批准 / 已打款 / 已驳回。
- **联动规则（前端 store 负责，后端只存）**：
  - 报销单保存为 `已打款` 时，创建/更新流水 `id = "reimb-" + 报销单 id`，字段为
    `{title: "报销 · " + title, amount, type: "支出", budgetId, date: paidAt || 今天, handlerId: applicantId, vehicleId: "", note}`；
    `paidAt` 不存在时由 store 写为当天（`YYYY-MM-DD`）。
  - 报销单改成其他状态或删除时，删除对应联动流水。

### 3.6 projects（额外项目）

```json
{"id":"prj-001","name":"飞镖系统预研","ownerId":"mem-zhou","status":"进行中",
 "progress":42,"budget":8000,"spent":2600,"dueDate":"2027-02-20","description":"……"}
```

- `status`：规划中 / 进行中 / 待验收 / 已完成 / 已暂停
- 独立核算，不占队伍预算额度。

### 3.7 manufacturers

```json
{"id":"mfr-001","name":"星轨精密制造","processes":"CNC 加工, 车铣复合","contact":"王工",
 "phone":"138****5621","rating":4.8,"onTimeRate":96,"leadTimeDays":5,
 "status":"核心合作","orderCount":12,"totalAmount":28600,"note":"……"}
```

- `status`：核心合作 / 合作中 / 观察中 / 暂停合作
- `favorite`：boolean，是否收藏为「优质供应商」，在标准件/加工件采购与整批报价中优先展示

### 3.8 sponsors

```json
{"id":"spo-001","name":"星轨精密","type":"现金","amount":15000,"received":15000,
 "status":"已到账","contact":"王工","benefits":"队服 LOGO、机体贴纸、直播口播",
 "signedAt":"2026-11-20","dueDate":"2027-06-30","note":""}
```

- `type`：现金 / 物资 / 技术
- `status`：洽谈中 / 已签约 / 部分到账 / 已到账 / 已结束

### 3.9 printJobs 与 printers（由打印机服务写入）

```json
// printJobs
{"id":"job-<sha1>","printerName":"X1C-一号机","taskName":"B25050807王子昕-1h57m-58g-xxx",
 "studentId":"B25050807","ownerName":"王子昕","startedAt":"2026-10-19 12:27",
 "completedAt":"2026-10-19 13:13","result":"完成","estimatedMinutes":117,
 "materialGrams":58,"durationMinutes":46,"source":"bambu-auto-notify"}
// printers（实时快照，不含 IP / access_code）
{"id":"prt-<hash>","name":"X1C-一号机","model":"X1C","serialPrefix":"00M",
 "connected":true,"state":"printing","stateLabel":"打印中","taskName":"……",
 "percentage":42,"remainingMinutes":63,"issues":[],"lastSeen":"2026-12-20T06:00:00.000Z",
 "source":"bambu-mqtt"}
```

- `printJobs.result`：完成 / 失败 / 已结束 / 打印中（沿用 CSV 原文）。
- `printJobs.durationMinutes`：有完成时间时按时间差计算，否则为 `null`。
- `printers.state`：`printing | paused | idle | finished | failed | preparing | offline | unknown`。
- 打印机服务仅在 local 模式运行；server 模式通过同步或 `POST /api/printers/ingest` 获取快照。

## 4. HTTP API

统一 JSON 响应 `{ok:true,...}` 或非 2xx `{ok:false,error:"中文可读信息"}`。请求体上限 4 MB。  
local 模式默认监听 `127.0.0.1:8787`，server 模式监听 `0.0.0.0:8787`（环境变量 `PORT` / `HOST` 可覆盖，也支持 `--mode=server --port=8787`）。

### 4.1 通用接口

| 方法 | 路径 | 模式 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 两者 | `{ok,service,mode,version,time,uptimeSec,syncConfigured,backupLastAt}`，不需要鉴权 |
| GET | `/`（server） | server | 返回 JSON 服务说明；**不得返回任何 HTML 前端资源** |
| GET | `/api/bootstrap` | local | 首屏快照，结构见 §4.2 |
| PUT | `/api/records/:collection/:id` | local | 请求体为记录对象（可无 id）；保存并标脏；返回 `{ok,record}` |
| DELETE | `/api/records/:collection/:id` | local | 逻辑删除（tombstone）；返回 `{ok}` |
| GET | `/api/local-settings` | local | 返回全部本地设置（含默认值合并） |
| PUT | `/api/local-settings` | local | 局部合并保存；返回合并后的全部设置；更新后即时生效（主题、同步、快捷启动、打印机服务） |
| POST | `/api/launch` | local | `{target:"solidworks"|"bambustudio"|"forum"}`；返回 `{ok,message,target}` |
| POST | `/api/local/detect` | local | 重新自动探测 SolidWorks / Bambu Studio；返回 `{ok,apps:{solidworks,bambustudio}}`，并写入本地设置路径（仅当原值为空或无效时） |
| GET | `/api/printers/refresh` 或 POST | local | 立即导入 CSV 并返回 `{ok,status}`（打印机状态从 `/api/bootstrap` 读取） |
| POST | `/api/printers/import-csv` | local | `{csv, source?}` 手动导入 CSV 文本，合并（不删除未出现行）；返回 `{ok,imported}` |
| GET | `/api/printers/ingest` | - | - |
| POST | `/api/printers/ingest` | server | 外部桥接上报 `{printers:[…]}` 到实时快照集合；鉴权 |
| GET | `/api/export` | local | 下载全部业务记录 JSON 备份（附件） |
| GET | `/api/backups` | 两者 | 备份列表 `{ok,backups:[{file,bytes,createdAt}]}`；server 需鉴权 |
| POST | `/api/backup` | 两者 | 立即创建 SQLite 快照备份；返回 `{ok,backup:{file,bytes,createdAt}}`；server 需鉴权 |
| GET | `/api/backups/:file` | 两者 | 下载备份文件；server 需鉴权 |
| GET | `/api/sync/status` | local | 同步状态、待推送变更数、最近备份 |
| POST | `/api/sync/now` | local | 立即同步；返回 `{ok,result}` |
| POST | `/api/sync/backup` | local | 请求远端服务器创建备份并返回结果（未配置返回 400） |

local 模式不需要鉴权，必须默认只监听 127.0.0.1。  
local 模式启用本机请求防护：所有请求的 `Host` 必须为 `127.0.0.1`、`localhost`、`[::1]`（可带实际监听端口），缺失或非本机 Host 返回 `403` JSON；状态变更请求（POST/PUT/PATCH/DELETE）若携带 `Origin`，必须为本机同源 origin，否则返回 `403` JSON（无 `Origin` 的 curl/Node fetch 调用不受影响）。
server 模式除 `/api/health`、`/` 外，所有 `/api/**` 都要求 `Authorization: Bearer <RM_SYNC_TOKEN>`（若配置了令牌；未配置时启动日志必须警告）。OneBot webhook 使用 `RM_ONEBOT_WEBHOOK_TOKEN`，未配置时回退到同步令牌。

### 4.2 `GET /api/bootstrap` 响应

```json
{
  "ok": true, "mode": "local", "version": "1.0.0", "now": "2026-12-20T06:00:00.000Z",
  "collections": {
    "settings": [], "vehicles": [], "tasks": [], "members": [], "budgets": [],
    "transactions": [], "reimbursements": [], "projects": [], "manufacturers": [],
    "sponsors": [], "printJobs": [], "printers": []
  },
  "localSettings": {"theme": "system", "syncServerUrl": "", "...": "..."},
  "capabilities": {"ui": true, "launch": true, "printers": true, "sync": true, "backup": true},
  "status": {
    "sync": {"configured": false, "enabled": true, "running": false, "lastSyncAt": null,
             "lastOk": null, "lastError": null, "pushed": 0, "pulled": 0, "pending": 0},
    "launch": {"solidworks": {"found": true, "path": "D:\\...\\SLDWORKS.exe", "source": "detected"},
               "bambustudio": {"found": true, "path": "D:\\...\\bambu-studio.exe", "source": "detected"}},
    "printers": {"dataDir": "...", "csvPath": "...", "configPath": "...", "csvExists": true,
                 "configExists": true, "mqttEnabled": true, "csvImportedAt": null, "lastError": null},
    "backups": {"dir": "...", "latest": [{"file": "...", "bytes": 1234, "createdAt": "..."}]},
    "bot": {"queryEnabled": true, "onebot": false}
  }
}
```

`collections` 必须包含全部 12 个白名单集合（没有记录则为 `[]`），不包含 tombstone。

### 4.3 同步接口（仅 server 模式）

**POST `/api/sync/push`**

```json
// 请求
{"clientId":"dev-xxx","records":[{"collection":"vehicles","id":"veh-hero",
  "data":{...},"updatedAt":"2026-12-20T06:00:00.000Z","deleted":false}]}
// 响应
{"ok":true,"serverId":"srv-xxx","cursor":128,
 "results":[{"collection":"vehicles","id":"veh-hero","accepted":true,
   "record":{"collection":"vehicles","id":"veh-hero","data":{...},
             "updatedAt":"2026-12-20T06:00:00.000Z","deleted":false,"rev":128}}]}
```

- 一次最多 500 条。合并规则 LWW：按 `(updatedAt, canonicalJSON(data))` 字典序比较，**较大者胜**；`deleted` 状态同样参与比较，用 `data:{}` 表示。相同内容重复推送视为 accepted（幂等，不增加 rev）。
- 被拒绝时 `accepted:false`，并返回服务端权威 `record`，客户端用它覆盖本地。
- 每接受一条（或内容变化）`rev = 当前最大 rev + 1`；所有变更分配单调递增 rev。整个请求在一个 SQLite 事务内。
- 校验 collection 白名单、id 非空 ≤ 200 字符、updatedAt 为 ISO 字符串、data 为对象。不合法条目返回 `accepted:false` + `error`，不要 500。

**GET `/api/sync/pull?since=<rev>&limit=500`**

```json
{"ok":true,"serverId":"srv-xxx","records":[
  {"collection":"tasks","id":"tsk-001","data":{...},"updatedAt":"...","deleted":false,"rev":42}
],"cursor":42,"hasMore":false,"latest":130}
```

- 返回 `rev > since` 的记录，按 rev 升序，最多 `limit`（默认 500，最大 2000）。
- `cursor`：有更多时为本页最后一条 rev；否则为 `latest`（当前最大 rev）。客户端用它作为下一次 `since`。
- tombstone 也会返回（`deleted:true,data:{}`）。

### 4.4 QQ 机器人接口

**POST `/api/bot/query`**（两者可用；server 需鉴权，local 不需要）

```json
// 请求
{"text":"/rm 打印","user":"12345","channel":"group"}
// 响应
{"ok":true,"intent":"printers","reply":"【RoboMonitor · 打印机】\n……"}
```

- 支持指令：`/rm`（帮助）、`进度`、`车辆`、`财务`、`打印`、`队员`、`项目`、`赞助`、`加工`。
- 触发词自然语言匹配，优先级：打印/打印机 → 财务/预算/报销/流水 → 车辆 → 队员/成员 → 项目/额外 → 赞助 → 加工 → 进度/总览/状态/概览 → 帮助。空文本返回帮助。
- 回复纯文本，使用 `\n` 换行，不超过 1800 字符（超出截断并加 `…`），不要使用 Markdown 粗体。
- 数据取 `store.snapshot()` 后用 `src/domain.mjs` 的 `computeSummary` 计算。

**POST `/api/bot/onebot`**（OneBot 11 HTTP 事件上报，server 和 local 均可）

- 请求体是 OneBot 11 `message` 事件（`post_type:"message"`）。
- 群聊仅在 @ 机器人自身（`self_id`）或以 `/rm` / `rm ` 开头时响应；私聊直接响应。
- 用 `raw_message` 或 `message` 数组拼接纯文本，去掉 `[CQ:at,...]`、`[CQ:...]` 与首尾空白。
- 根据 `message_type` 调用 OneBot HTTP API：`RM_ONEBOT_API_URL`（如 `http://127.0.0.1:3001`）+ `/send_group_msg` 或 `/send_private_msg`，`Authorization: Bearer <RM_ONEBOT_TOKEN>`（若配置），消息字段用 `message` 字符串；发送失败仅记录日志。
- webhook 响应 `{ok:true,handled:boolean,reply?}`。

### 4.5 本地设置默认值（localSettings）

```json
{
  "theme": "system",
  "syncServerUrl": "",
  "syncToken": "",
  "syncIntervalSec": 20,
  "autoSync": true,
  "solidworksPath": "",
  "bambuStudioPath": "",
  "forumUrl": "https://bbs.robomaster.com",
  "bambuDataDir": "",
  "bambuAutoImport": true,
  "bambuMqttEnabled": true,
  "dashboardLayout": null,
  "syncPeers": []
}
```

- 允许环境变量覆盖：`RM_SYNC_SERVER_URL`、`RM_SYNC_TOKEN`、`RM_BAMBU_DATA_DIR`、`RM_BAMBU_AUTO_IMPORT=0/1`、`RM_BAMBU_MQTT=0/1`、`RM_SOLIDWORKS_PATH`、`RM_BAMBU_STUDIO_PATH`、`RM_FORUM_URL`、`RM_THEME`。
- `bambuDataDir` 不存在时回退尝试 `<repo>/integrations/bambu-auto-notify/data`。
- `dashboardLayout`：本机看板布局与自定义组件配置，只保存于本地 `local_settings`，不进入任何同步集合。允许 `null` 或 `{version:1, activePresetId, presets:[{id, name, widgets:[...]}]}`：`activePresetId` 非空字符串；`presets` 为非空数组且长度 1–6；每个 preset 含非空字符串 `id`/`name` 与 `widgets` 数组（长度 ≤ 40）；每个组件为对象且 `span ∈ {3,4,5,6,8,12}`；整体 JSON 序列化 UTF-8 字节 ≤ 32768。类型非法或超限返回 `400`；解析已存脏值时非法则回退 `null`。
- `PUT /api/local-settings` 要校验类型：端口式字段非负整数、URL 可空 http(s)、路径字符串；未知键忽略。变更 `bambu*` 后调用打印机服务 `reload()`；变更同步配置后立即尝试同步。
- 路径/密钥只在本地库保存，不进入任何同步集合。
- 外观个性化（5 套艺术风格皮肤 `standard`/`shinkawa`/`cyberpunk`/`sketch`/`impasto` 及 105 枚纯内联 SVG 视觉资产、背景预设/本地背景图、强调色、界面密度）保存在浏览器 `localStorage['rm.appearance.v1']`（另有 `rm-skin` 首屏防闪烁镜像）；**上传的背景图片（dataURL）绝不离开浏览器、不进入任何后端接口**；登录用户的非图片偏好（皮肤/强调色/密度/背景预设参数）会防抖同步至 `/api/me/prefs`。清理站点数据或「恢复默认」可重置。

### 4.6 AI 分析接口（多 Agent 协作，local/server 均可用）

详细字段见 `docs/API.md` §6.1。约束：

- `GET /api/ai/manifest`：接口清单、数据字段/枚举、派生口径与多 Agent 协作约定；不得返回任何令牌。
- `GET /api/ai/snapshot`：整队快照 `{ok, apiVersion, mode, generatedAt, dataRev, etag, agent, counts, team, summary, vehicles, maintenance, attention, procurement, schema, collections?, agentGuide}`；`dataRev = sha1(canonicalJSON(12 集合)).slice(0,16)`，响应头 `ETag:"<dataRev>"`，`If-None-Match` 命中返回 `304`；`?compact=1` 省略 `collections`；快照不含 `local_settings`、令牌与 Bambu 密钥。
- `GET /api/ai/report`：返回 `{ok, apiVersion, generatedAt, dataRev, etag, format:"markdown", agent, markdown, attention}`；`?raw=1` 返回 `text/markdown`。构建逻辑位于 `src/domain.mjs`，不依赖 `web/`（Docker server 镜像可用）。
- `POST /api/ai/query`：`{question}`（1–2000 字符，`text`/`prompt` 为别名）→ `{ok, intent, reply, data, dataRev, ...}`，`intent/reply` 复用 `buildReply`，`data` 为按意图切片，`include` 可追加 `attention/procurement/maintenance/collections` 等。
- `POST /api/ai/apply`：条件批量写入，`changes` 1–500 条，每条必须带 `baseUpdatedAt`（`""` 表示新建）或 `baseRev`（`0` 表示新建）；任一冲突默认整批 `409` 且不写入（`failsOnConflict:false` 跳过冲突项）；`dryRun:true` 只校验；单事务执行；local 写本地记录（dirty=1），server 写已同步记录并逐条递增 `rev`；返回 `{ok, applied, conflicts, results}`。
- 鉴权：`local` 沿用本机 `Host/Origin` 校验免令牌；`server` 使用 `Authorization: Bearer <RM_AI_TOKEN || RM_BOT_TOKEN || RM_SYNC_TOKEN>`（独立配置 `RM_AI_TOKEN` 时不接受同步令牌）。请求头 `X-Agent-Id` 可选，回显于响应 `agent` 字段。
- 前端提醒/战报/全车队采购口径在 `web/js/insights.js`，与服务端 `computeAttention` / `computeFleetProcurementSummary` 保持一致；文档/表格导入在浏览器端由 `web/js/table-import.js` + `web/js/import-dialog.js` 完成（CSV/TSV/Markdown/JSON/XLSX/DOCX，纯本地解析不上传）。

### 4.7 用户认证、角色权限与个人页面配置（local / server 均可用）

详细接口见 `docs/API.md`。约束：

- **默认不启用**：系统无用户时认证不启用，既有接口行为与测试完全不变。首个用户经 `POST /api/auth/setup` 创建为 `admin` 后启用；`users` / `sessions` 存本地 SQLite 表，不进入 12 个同步集合、不参与同步与 `/api/export`（备份自然包含）。
- **安全**：密码 `scryptSync`（16 字节随机盐、64 字节哈希、`timingSafeEqual`），只存 hash/salt hex，任何响应/日志不得出现明文、hash、salt、会话令牌或 Cookie；会话 token `randomBytes(32)` hex，30 天有效，Cookie `rm_session`（`Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`），同时支持 `Authorization: Bearer <session-token>`（机器令牌不作为用户会话）。
- **角色**：`admin`（管理员，全部权限）；`lead`（组负责人，除 `settings` 集合与本地设置/备份/同步/用户/模板外的业务记录读写删，可 `POST /api/launch`）；`member`（队员，读全部；仅可按归属规则 PUT `tasks`——现有记录或提交数据的 `assigneeIds` 含其 `memberId`、`category` 等于其 `group` 或 `ownerId` 等于其 `memberId`；不可删除）；`viewer`（只读）。组别：机械/电控/算法/硬件/运营。
- **保护范围**：`local` 模式公开接口仅 `GET /api/health`、`GET /api/auth/status`、`POST /api/auth/setup|login|logout`、`/api/ai/*` 与静态资源；其余 `/api/**` 需有效会话（未登录 401 `未登录或会话已过期`，权限不足 403 `没有权限执行此操作`）。`PUT /api/local-settings`、`POST /api/backup`、`POST /api/local/detect`、`POST /api/printers/refresh`、`POST /api/printers/import-csv`、`POST /api/sync/now|backup`、`/api/auth/users*`、`PUT /api/auth/role-presets` 仅 admin。`server` 模式机器接口继续按原机器令牌校验，不要求用户会话；`/api/auth/*` 与 `/api/me/prefs` 按用户会话/公开逻辑处理。
- **设置脱敏**：认证启用后，`GET /api/bootstrap` 与 `GET /api/local-settings` 对非 admin 用户把 `syncToken` 等令牌类字段置空（保留键），保留 theme/forumUrl/路径等非敏感项；admin 返回原值。
- **个人配置**：`GET/PUT /api/me/prefs`，解析顺序 内置默认 → 角色模板（`meta.auth_role_presets.byRole[role]`）→ 组模板（仅 `lead` 且 `byGroup[group]`）→ 用户自身 `prefs`（深合并，数组/原始值后者覆盖）；`PUT` 仅保留允许键（`appearance/dashboardLayout/nav/homeRoute/defaults/filters/views` 等），未知键忽略，`dashboardLayout` 须为 `null` 或含 `version:1` 的对象，整体 JSON ≤ 4 MB（超出 400）。
- **角色模板**：`GET /api/auth/role-presets`（已登录可读）、`PUT /api/auth/role-presets`（admin，深合并保存到 SQLite `meta` 的 `auth_role_presets`，结构 `{byRole:{admin,lead,member,viewer}, byGroup:{机械,电控,算法,硬件,运营}}`）。
- **用户管理**：`/api/auth/users`（admin）：列表/创建/更新/删除；响应脱敏；不得降级/禁用/删除最后一个 active admin，不能删除自己（400）；支持管理员重置密码（注销该用户其它会话）。

## 5. 计算口径（前后端必须一致）

1. **单车总进度** = `round(mean(mechanical, electrical, algorithm, hardware))`。
2. **队伍各组进度**：
   - 机械/电控/算法/硬件 = 所有车辆对应维度的算术平均，四舍五入取整；
   - 运营 = `settings.team.operationsProgress`。
3. **队伍总进度** = 五个组进度（机械、电控、算法、硬件、运营）的等权平均，四舍五入取整。
4. **预算**：
   - `total = Σ budgets.amount`
   - `spent = Σ transactions where type=="支出" && amount>0`（入账流水，含报销联动流水）
   - `pending = Σ reimbursements where status ∉ {"已打款","已驳回"}`
   - `used = spent + pending`；`available = total - used`；`executionRate = total > 0 ? round(used/total*100) : 0`
   - 分类：`catSpent`、`catPending`、`catUsed`、`catRate = round(catUsed/amount*100)`（amount<=0 时为 0）。
   - 分类健康度：`rate >= 100 → "over"`，`rate >= 85 → "warn"`，否则 `"good"`。总体：`used > total → "over"`，`executionRate >= 85 → "warn"`，否则 `"good"`。
   - 收入流水不计入 `spent`；`incomeReceived = Σ transactions where type=="收入"`。
5. **报销进度**：待审核 20、审核中 45、已批准 70、已打款 100、已驳回 0（用于进度条展示；已驳回用危险色）。
6. **队员统计**：按 `tasks.ownerId == member.id` 聚合；`avgProgress = round(mean(task.progress))`（无任务为 0）；`activeCount` = 进行中 + 待验收 + 受阻；`doneCount`；`workload = 进行中*1.5 + 待验收*1 + 受阻*1 + 待开始*0.5`，`workloadPct = min(100, round(workload / 6 * 100))`。
7. **任务统计**：total / 各状态数量 / 逾期（`dueDate` 早于今天本地日期且未完成）/ completionRate = `round(done/total*100)`。
8. **额外项目**：`avgProgress = round(mean(progress))`，`budget = Σ budget`，`spent = Σ spent`。
9. **赞助**：`committed = Σ amount`，`received = Σ received`，`activeCount = status ∉ {"已结束"}`，`negotiatingCount = status=="洽谈中"`。
10. **加工商**：`count`，`avgRating`（1 位小数），`avgOnTime`（整数），`totalAmount = Σ totalAmount`，`orderCount = Σ orderCount`。
11. **打印任务**：total，按 `result` 计数，成功率 = `完成 / (完成+失败+已结束)`（分母 0 时为 0，四舍五入），`totalMinutes = Σ durationMinutes`，`totalGrams = Σ materialGrams`。`打印中` 不计入成功率分母。
12. **“今天”** 一律使用服务端/浏览器本地时区的 `YYYY-MM-DD`（Asia/Shanghai 环境约定），不做 UTC 日期截断。

### `computeSummary(collections)` 返回结构（后端 `src/domain.mjs`，前端 `web/js/domain.js` 同构）

```js
{
  team: { teamName, season, goal, motto, operations, overall,
          groups: { mechanical, electrical, algorithm, hardware } },
  vehicles: [{ ...vehicle, overall, progress }], // 按 order, id 排序
  tasks: { total, todo, doing, review, done, blocked, overdue, completionRate },
  members: [{ ...member, tasks: [...], taskCount, activeCount, doneCount, avgProgress, workloadPct }],
  budget: { total, spent, pending, used, available, executionRate, health,
            incomeReceived, categories: [{ ...budget, spent, pending, used, rate, health }],
            reimbursements: [{ ...reimbursement, progress, pending }],
            transactions: [...按 date 降序、id 升序],
            counts: { total, pendingCount, paidCount, rejectedCount } },
  projects: { items: [{ ...project }], count, avgProgress, totalBudget, totalSpent },
  manufacturers: { items: [...], count, avgRating, avgOnTime, totalAmount, orderCount },
  sponsors: { items: [...], committed, received, activeCount, negotiatingCount, collectionRate },
  printJobs: { items: [...按 startedAt 降序], total, done, failed, ended, printing,
               successRate, totalMinutes, totalGrams },
  printers: { items: [...按 name 排序], total, online, printing }
}
```

## 6. 打印机接入（local）

- 数据目录来自 `bambuDataDir`，读取 `print_log.csv` 与 `config.json`（只读）。
- CSV 列：`机器名称,任务名称,开始时间,完成时间,结果`，需正确处理 UTF-8 BOM、CRLF、引号、字段内逗号。
- 任务名解析沿用参考项目 `task_owner.py`：`^([A-Za-z]\d{8})([\u4e00-\u9fff]{2,8})(?=$|[^\u4e00-\u9fff])`；另解析形如 `1h57m`、`12min42s`、`38m` 的预估时长与 `58g` 的耗材重量（仅作参考，取不到则 `null`）。
- job id：`job-` + sha1(`printerName|taskName|startedAt|completedAt|result`)。来源固定 `bambu-auto-notify`。
- 自动导入：启动时立即一次，此后每 60 秒检查文件 mtime，变化才重新导入。整表以 CSV 为准：新增/更新，并软删除来源为 `bambu-auto-notify` 但已不在 CSV 中的旧任务。不得删除 `source` 不是 `bambu-auto-notify` 的任务。
- 手动 `POST /api/printers/import-csv`：仅合并，不删除旧记录；`source` 缺省 `csv-upload`。
- MQTT：从 `config.json` 读取 `printers[]` 的 `name/ip/access_code/serial`。每台建立到 `ip:8883` 的 TLS（`rejectUnauthorized:false`）MQTT 3.1.1 连接，用户名 `bblp`、密码 `access_code`、clientId 随机；订阅 `device/<serial>/report`。自实现最小 MQTT 编解码，支持 CONNECT/CONNACK/SUBSCRIBE/SUBACK/PUBLISH(QoS0/1 入站)/PUBACK/PINGREQ/PINGRESP/DISCONNECT，剩余长度变长编码与分片累积。断线 10 秒起指数退避重连（上限 120 秒），定时 PING（30 秒）。
- 解析 `payload.print`，字段与上次合并后取值：`gcode_state`、`mc_percent`（回退 `percent`）、`mc_remaining_time`、`subtask_name`（回退 `gcode_file`）、`print_error`、`hms`。状态映射：
  `RUNNING→printing`、`PAUSE→paused`、`IDLE→idle`、`FINISH→finished`、`FAILED→failed`、`PREPARE→preparing`，其余 `unknown`。中文 `stateLabel`：打印中/已暂停/空闲/已完成/故障/准备中/离线/未知。
- 每台打印机在 `printers` 集合里维护一条记录：连接前 `connected:false,state:"offline",stateLabel:"未连接"`，首次成功上报后更新；断线改为 `connected:false,state:"offline"` 并保留上次任务与进度。无 `config.json` 或关闭 MQTT 时至少根据 CSV 中出现的机器名生成离线记录，保证界面有内容。
- 去抖/省资源：仅当快照变化时写库；`percentage`/温度类高频变化最多每 2 秒写一次。后台服务需支持 `stop()` 清理全部定时器和 socket。
- 报错只写日志，不崩溃主进程，不泄露 access_code。
- 模块导出（便于单测）：`parseBambuCsv(text)`、`parseTaskOwner(taskName)`、`parseTaskMeta(taskName)`、`parseBambuReport(prev, payload, now)`、`PrinterService`（含 `start/stop/reload/refresh/status`）；`encodeMqtt*`/`decodeMqttPackets` 等 MQTT 纯函数放在 `src/bambu-mqtt.mjs`。

## 7. 快捷启动

- `src/launcher.mjs` 导出 `detectApps({settings})` 与 `launchTarget({target, settings, platform})`。
- 检测顺序：本地设置显式路径（存在才用）→ 环境变量 → 常见安装位置（扫描盘符 C–H: `\Program Files\SOLIDWORKS Corp\SOLIDWORKS\SLDWORKS.exe`、`\Software\SW\SOLIDWORKS\SLDWORKS.exe`、`\Program Files\Bambu Studio\bambu-studio.exe`、`\Software\Bambu Studio\bambu-studio.exe`、`%LOCALAPPDATA%\Programs\Bambu Studio\bambu-studio.exe` 等）→ Windows 注册表卸载项 / 开始菜单 `.lnk`（可调用一次 PowerShell 解析，失败静默忽略）。
- `launchTarget("solidworks"|"bambustudio")`：Windows 用 `spawn(exe, [], {detached:true, stdio:"ignore"})` 后 `unref()`；路径缺失返回中文错误（抛 Error 或 `{ok:false}` 由 server 转 400）。
- `launchTarget("forum")`：仅允许 `http://` / `https://`，Windows `cmd /c start "" <url>`，macOS `open`，Linux `xdg-open`。
- server 模式不加载本模块能力，`/api/launch` 不存在。

## 8. 同步客户端与备份

- 本地表 `records(collection,id,data JSON,updated_at,deleted,dirty,rev)`，`meta(key,value)`，`local_settings(key,value)`；server 模式复用同一 Store（`dirty` 无意义）。
- 本地写入：`updatedAt = nowIso()`、`dirty=1`；同步冲突失败被拒时用服务端权威记录覆盖并 `dirty=0`。
- 种子记录 `updatedAt` 使用固定旧时间 `2026-01-01T00:00:00.000Z` 且 `dirty=1`，这样接入已有服务器时不会覆盖真实新数据；空服务器则自然接收种子。
- 客户端同步流程（每次 `runSyncClient`）：
  1. 读取本地设置；没有 `syncServerUrl` 则跳过。
  2. 分批推送全部 `dirty` 记录（≤200/批）。
  3. 被拒记录用权威记录覆盖；被接受记录若本地 `updated_at` 未变则 `dirty=0`。
  4. 从 `server_cursor` 拉取（≤500/页）直到 `hasMore=false`；每页记录的写入包在一个 `store.withTransaction(...)` 事务内；若 `serverId` 变化，先把 `server_cursor` 重置为 0 并全量拉取。游标推进使用 `Math.max(pageStartCursor, rawCursor)`，服务端重建导致游标变小时不前进（只前进不后退）。
  5. 应用远端记录：若本地干净直接覆盖；若本地脏且本地 `(updated_at, canonicalJSON)` 更大则保留（下轮再推），否则覆盖并标净。标净比对 `updated_at` 前统一做 ISO 归一化比较（`+08:00` 与 `Z` 表示的同一时刻视为相等）。
  6. 更新 meta：`server_cursor`、`server_id`、`last_sync_at`、`last_sync_ok`、`last_sync_error`、`last_sync_pushed`、`last_sync_pulled`。
- 同步客户端调用服务端的 `requestJson` 对瞬时网络错误或 5xx 响应最多做 2 次短指数退避重试；4xx/解析错误不重试。
- 定时器：`syncIntervalSec` 秒（默认 20，最小 5），启动后延迟 2 秒执行一次；同一时刻不并发；`autoSync=false` 时仅手动 `/api/sync/now` 触发。失败只更新状态与日志，不抛崩。
- `POST /api/sync/now` 必须等待本次同步完成并返回 `{ok,result}`。`/api/sync/backup` 调用远端 `POST /api/backup` 并返回远端结果。
- 备份：`VACUUM INTO` 生成 `backups/rmmonitor-YYYYMMDD-HHmmss.sqlite`（重名加序号），创建后以只读连接执行 `PRAGMA quick_check` 校验快照，失败则删除损坏快照并抛错；按保留数量（`RM_BACKUP_KEEP`，默认 14）清理最旧文件；服务启动时若距上次备份超过 `RM_BACKUP_INTERVAL_MIN`（默认 720 分钟，0 禁用定时）则补一次，并在服务 `listen()` 后通过 `setImmediate` 延后执行以避免阻塞监听。local 与 server 都启用备份，server 更关键。meta 记录 `backup_last_at`（读取时若晚于当前时间则钳制到当前时间）。备份列表按 mtime 倒序。下载路径必须防目录穿越。
- 身份：`serverId = "srv-" + 随机 hex`，持久化在 meta `server_id`；本地 `client_id` 同理放在 meta。`VACUUM INTO` 备份包含 meta，因此恢复后 serverId/rev 保持自洽。

## 9. 启动与环境变量

```text
RM_MODE=local|server           默认 local；CLI --mode 可覆盖
PORT=8787  HOST=（local 默认 127.0.0.1，server 默认 0.0.0.0）
RM_DATA_DIR=./data             Docker 中为 /data
RM_DB_PATH=<dataDir>/rmmonitor.sqlite
RM_BACKUP_DIR=<dataDir>/backups
RM_BACKUP_INTERVAL_MIN=720
RM_BACKUP_KEEP=14
RM_SYNC_TOKEN=                  server 接口令牌
RM_PEER_SYNC_TOKEN=             可选，local 模式局域网直连 P2P push/pull 令牌（未配置时不开放）
RM_BOT_TOKEN=                   可选，/api/bot/query 独立令牌，未设时回退 RM_SYNC_TOKEN
RM_AI_TOKEN=                    可选，/api/ai/* 独立令牌，未设时回退 RM_BOT_TOKEN / RM_SYNC_TOKEN
RM_ONEBOT_API_URL=              可选
RM_ONEBOT_TOKEN=                可选
RM_ONEBOT_WEBHOOK_TOKEN=        可选，未设时回退 RM_BOT_TOKEN / RM_SYNC_TOKEN
RM_TZ=Asia/Shanghai
```

- 静态文件：local 模式从 `web/` 提供 `/`（`index.html`）、`/css/*`、`/js/*`、`/assets/*`、`/manifest.webmanifest`。防目录穿越；未知非 API 路径返回 404；`/api/*` 永远 JSON。设置 `Content-Type`，内存缓存（128 项、按 `mtimeMs/size` 失效），输出弱 `ETag` 支持 `If-None-Match` → `304`（可压缩资源均带 `Vary: Accept-Encoding`），文本启用 gzip（`Accept-Encoding` 含 gzip 且 > 1KB 时）。`index.html`、JS、CSS 使用 `Cache-Control: no-cache`，图片可缓存。
- 优雅退出：`SIGINT`/`SIGTERM` 停止定时器、打印机连接、同步，关闭数据库。
- 日志：`[2026-12-20T06:00:00.000Z] [INFO] ...`；不得打印 token、access_code、app_secret。
- 未捕获异常和未处理 Promise 拒绝需记录并保持服务可用（除非数据库无法打开）。

## 10. 部署

- `Dockerfile`：`node:24-alpine`，复制 `package.json` 与 `src/`（不需要 `web/`），`ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=192 RM_MODE=server RM_DATA_DIR=/data PORT=8787 HOST=0.0.0.0 TZ=Asia/Shanghai`，`VOLUME /data`，`EXPOSE 8787`，非 root 用户 `node`，HEALTHCHECK 调 `/api/health`，`CMD ["node","src/server.mjs"]`。
- `docker-compose.yml`：服务 `rm-sync`，`build: .`，`restart: unless-stopped`，端口 `${RM_PORT:-8787}:8787`，环境变量（同步令牌必填 `${RM_SYNC_TOKEN:?…}`、备份参数、OneBot 配置），命名卷 `rm_data:/data`，`mem_limit: 256m`，`logging` 使用 `json-file`（`max-size: "10m"`、`max-file: "3"`），健康检查；资源受限场景友好。
- `.env.example` 列出全部部署变量与说明；`.dockerignore` 排除 `web/ data/ backups/ tests/ docs/ *.png *.md .git .vibeboss-memory` 等无关文件；`.gitignore` 排除 `data/` `backups/` `node_modules/` `.env` `*.log` `screenshots/` 等（`screenshots/` 若需保留截图，用 `docs/screenshots/`）。

## 11. 测试要求

- `node --test` 全绿。至少覆盖：
  - 计算口径（车辆/队伍/预算/报销/队员/打印统计）。
  - Store 读写、删除 tombstone、LWW push/pull、幂等、serverId 重置、客户端同步往返（起临时 HTTP 服务，不占 8787）。
  - 备份创建、清理、防穿越。
  - bot 意图解析与回复（含空数据不崩溃、1800 截断）。
  - CSV 解析（BOM/引号/耗时/耗材/owner）、结果映射、job id 稳定、无秘密泄露。
  - MQTT 剩余长度编解码、CONNECT/SUBSCRIBE/PUBLISH 分片解析、报告状态映射。
  - 本地 API 冒烟：bootstrap、records PUT/DELETE、local-settings、静态文件（可用临时端口 + 临时数据目录）。
  - 用户认证与角色权限（setup/login/logout、会话 Cookie、角色写权限、密码哈希、锁定、个人配置）。
  - AI 分析接口（manifest/snapshot/ETag/304、report/query、apply 条件写与 409 冲突）。
  - V2 纯前端模块：Markdown frontmatter/安全渲染、Vault（冲突副本/导入导出/seed）、WYSIWYG 块编辑器（Markdown ↔ 块模型）、表格导入解析、STEP 曲线采样、图表与布局。
  - 编辑器增强：颜色/高亮 span 白名单与往返、图片/附件 Markdown 语法安全过滤、Vault 附件保存/读取/刷新持久化、右键菜单与快捷键/选区交互（Chrome CDP 冒烟）。
- 测试不得访问真实网络/真实打印机，不得读取真实 `config.json`；使用临时目录与合成数据。
