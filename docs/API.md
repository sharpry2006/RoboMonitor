# RoboMonitor · 后端 API 文档

> 对应契约：[docs/CONTRACT.md](./CONTRACT.md)（版本 1.0.0）。  
> 运行环境：Node.js 24+，ESM，零 npm 依赖，内置 `node:sqlite`。

## 1. 启动与模式

```bash
# local：本机完整应用（默认 http://127.0.0.1:8787）
node src/server.mjs
node src/server.mjs --mode=local --port=8787

# server：无界面同步服务（默认 0.0.0.0:8787，不托管 web/）
RM_SYNC_TOKEN=*** node src/server.mjs --mode=server
node src/server.mjs --mode=server --port=8787 --host=0.0.0.0

# 测试（全部使用临时目录/临时端口，不占用 8787）
node --test

# Docker（server 模式）
cp .env.example .env   # 至少填写 RM_SYNC_TOKEN
docker compose up -d --build
```

- 环境变量见 [.env.example](../.env.example) 与契约 §9；命令行 `--mode/--port/--host` 优先于环境变量。
- 数据默认在 `./data`（`RM_DATA_DIR`）：`rmmonitor.sqlite` 与 `backups/`。
- 优雅退出：`SIGINT`/`SIGTERM` 会停止同步定时器、打印机连接、备份定时器，关闭 HTTP 与数据库。
- 日志格式：`[2026-12-20T06:00:00.000Z] [INFO] ...`。**不会**输出 `RM_SYNC_TOKEN`、`RM_BOT_TOKEN`、OneBot 令牌、Bambu `access_code` / `app_secret`。

## 2. 通用约定

- 响应统一 JSON：成功 `{ok:true, ...}`；非 2xx 为 `{ok:false, error:"中文可读信息"}`。
- 请求体上限 **4 MB**（超出返回 `413`）；`POST/PUT/PATCH` 请求体须为合法 JSON（空体视为 `{}`，按接口校验）。
- API 响应带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。
- 错误状态：`400` 参数/校验错误，`401` 未授权，`403` 本机 Host/Origin 防护拦截，`404` 不存在，`405` 方法不允许，`413` 请求体过大，`500` 内部错误，`502` 远端同步服务失败。
- 集合白名单（12 个）：`settings` `vehicles` `tasks` `members` `budgets` `transactions` `reimbursements` `projects` `manufacturers` `sponsors` `printJobs` `printers`。
- 记录 id：非空字符串，≤ 200 字符；路由中 id 需 URL 编码。请求体 `id` 与路径不一致时返回 `400`。

### 鉴权

| 模式 | 规则 |
| --- | --- |
| local | 默认不需要鉴权（无用户时认证不启用）；**默认只监听 127.0.0.1**，请勿直接暴露到公网。所有请求校验 `Host`（仅允许 `127.0.0.1`、`localhost`、`[::1]` 及实际端口，缺失或非本机 Host → `403` JSON）；状态变更请求（POST/PUT/PATCH/DELETE）若带 `Origin` 必须为本机同源 origin，否则 `403` JSON；无 `Origin` 的 curl/Node fetch 调用不受影响。通过 `/api/auth/setup` 初始化首个用户后认证启用，见下方「用户认证与角色权限」。 |
| server | `GET /api/health`、`GET /` 公开；其余 `/api/**` 要求 `Authorization: Bearer <RM_SYNC_TOKEN>`（未配置令牌时不鉴权，启动日志会 WARN）。 |

server 模式特殊令牌（独立配置时**不**接受同步令牌）：

- `POST /api/bot/query`：`RM_BOT_TOKEN`，未设回退 `RM_SYNC_TOKEN`。
- `POST /api/bot/onebot`：`RM_ONEBOT_WEBHOOK_TOKEN`，未设回退 `RM_BOT_TOKEN` / `RM_SYNC_TOKEN`。
- `/api/ai/*`：`RM_AI_TOKEN`，未设回退 `RM_BOT_TOKEN` → `RM_SYNC_TOKEN`（`local` 模式仅本机可访问、无需令牌）。

### 用户认证与角色权限（`/api/auth/*`、`/api/me/prefs`，local / server 均可用）

系统默认**未启用认证**（`users` 表为空）：所有既有接口行为与响应保持不变。首个用户通过 `POST /api/auth/setup` 创建（成为 `admin`）后认证启用：

- 用户与会话存本地 SQLite 表 `users` / `sessions`（不进入 12 个同步集合，不参与同步与 `/api/export`；SQLite 备份自然包含）。
- 密码使用 `scryptSync`（16 字节随机盐、64 字节哈希、`timingSafeEqual` 比较），只存 hash/salt hex；响应绝不返回 `passwordHash` / `passwordSalt`，日志不记录密码/令牌/Cookie。
- 会话令牌为 `randomBytes(32)` hex，有效期 30 天；Cookie `rm_session=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`，也支持 `Authorization: Bearer <session-token>`（`RM_SYNC_TOKEN` 等机器令牌不作为用户会话）。
- 角色：`admin`（管理员，全部权限）、`lead`（组负责人，除 `settings` 集合与本地设置/备份/同步/用户/模板外的业务记录读写删，可 `POST /api/launch`）、`member`（队员，读全部；仅可按归属规则写 `tasks`；不可删除）、`viewer`（只读）。组别：`机械` `电控` `算法` `硬件` `运营`。
- 未登录访问受保护 API → `401 {"ok":false,"error":"未登录或会话已过期"}`；权限不足 → `403 {"ok":false,"error":"没有权限执行此操作"}`。

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/auth/status` | 公开 | `{ok, authEnabled, needsSetup, user, roles, roleLabels, groups}`（带 Cookie/Bearer 时识别用户，`user` 脱敏） |
| `POST /api/auth/setup` | 公开（仅无用户时） | `{username,password,displayName?,group?}` → 创建首个 `admin` 并返回 `{ok,user,token}` + Set-Cookie；已有用户 → `409 系统已初始化`；用户名 3–32 位 `[A-Za-z0-9_-]`，密码 6–128 位 |
| `POST /api/auth/login` | 公开 | `{username,password}` → `{ok,user,token}` + Set-Cookie；失败统一 `401 用户名或密码错误`；连续失败 5 次锁定 30 秒（内存） |
| `POST /api/auth/logout` | 公开 | 删除会话并清 Cookie（`Max-Age=0`），始终 `{ok:true}` |
| `GET /api/auth/me` | 已登录 | `{ok, user}` |
| `POST /api/auth/password` | 已登录 | `{currentPassword,newPassword}`（新密码 6–128 位）；注销其它会话、保留当前会话 |
| `GET /api/me/prefs` | 已登录 | `{ok, prefs, own}`：解析顺序 内置默认 → 角色模板 → 组模板（仅 `lead` 且匹配其 `group`）→ 用户自身 prefs（深合并；数组/原始值后者覆盖） |
| `PUT /api/me/prefs` | 已登录 | 任意对象，仅保留 `appearance`（前端会过滤 `background.image`，仅同步 `{skin, accent, density, background:{preset, blur, dim}}`）`dashboardLayout` `nav` `homeRoute` `defaults` `filters` `views` 等允许键，未知键忽略；`dashboardLayout` 须为 `null` 或含 `version:1` 的对象；深合并保存；整体 JSON ≤ 4 MB（超出 400） |
| `GET /api/auth/role-presets` | 已登录 | `{ok, presets:{byRole, byGroup}}` |
| `PUT /api/auth/role-presets` | admin | `{byRole?, byGroup?}` 深合并保存到 SQLite `meta` 的 `auth_role_presets` |
| `GET /api/auth/users` | admin | `{ok, users}`（脱敏，无 hash/salt） |
| `POST /api/auth/users` | admin | `{username,password,displayName?,role?,group?,memberId?,active?}` → `{ok,user}`（默认角色 `member`） |
| `PUT /api/auth/users/:id` | admin | 可改 `displayName/role/group/memberId/active/prefs/password`（重置）；不得降级/禁用最后一个 active admin（400） |
| `DELETE /api/auth/users/:id` | admin | 不能删自己与最后一个 active admin（400） |

权限矩阵（认证启用后）：

- `local` 模式：静态资源、`GET /api/health`、`/api/ai/*` 与上述公开认证接口无需登录；其余 `/api/**` 均需有效用户会话。读接口（bootstrap、export、backups、local-settings GET、sync/status、printers/refresh GET 等）任意已登录角色可用。
- 写记录 `PUT/DELETE /api/records/:collection/:id`：`admin` 任意集合；`lead` 除 `settings` 外；`member` 仅 `tasks` 的 PUT——现有记录或提交数据满足 `assigneeIds` 含其 `memberId`、`category` 等于其 `group`、或 `ownerId` 等于其 `memberId` 之一即可；`viewer` 不可写。
- admin 限定：`PUT /api/local-settings`、`POST /api/backup`、`POST /api/local/detect`、`POST /api/printers/refresh`、`POST /api/printers/import-csv`、`POST /api/sync/now`、`POST /api/sync/backup`、`PUT /api/auth/role-presets`、`/api/auth/users*`；`POST /api/launch` 允许 admin/lead。`local` 模式的 `/api/bot/*` 在认证启用后也需登录（任意角色）。
- 认证启用后，`GET /api/bootstrap` 与 `GET /api/local-settings` 对非 admin 用户脱敏：`syncToken` 等令牌类字段置空（保留键），保留 theme/forumUrl/路径等非敏感项；admin 返回原值。
- `server` 模式：机器接口（`/api/sync/*`、`/api/printers/ingest`、`/api/bot/*`、`/api/ai/*`、`/api/backups*`、`/api/backup`、`GET /`）继续按原 `RM_SYNC_TOKEN` / `RM_BOT_TOKEN` / `RM_AI_TOKEN` 校验，不要求用户会话；`/api/auth/*` 与 `/api/me/prefs` 不走机器令牌，按用户会话/公开逻辑处理。

## 3. 通用接口（两种模式）

### `GET /api/health`

```json
{
  "ok": true, "service": "robo-master-monitor", "mode": "local", "version": "1.0.0",
  "time": "2026-12-20T06:00:00.000Z", "uptimeSec": 123, "syncConfigured": false,
  "backupLastAt": "2026-12-20T05:00:00.000Z"
}
```

`syncConfigured`：local 表示已配置 `syncServerUrl`；server 表示已配置 `RM_SYNC_TOKEN`。`backupLastAt` 为最近一次本地备份时间，无则为 `null`。

### `GET /`（仅 server）

返回 JSON 服务说明（`service`、`endpoints`、`auth.required` 等），**绝不返回 HTML 或任何前端资源**。local 模式的 `/` 提供 `web/index.html`。

### `GET /api/backups`（两者；server 需鉴权）

```json
{"ok":true,"backups":[{"file":"rmmonitor-20261220-140000.sqlite","bytes":61440,"createdAt":"2026-12-20T06:00:00.000Z"}]}
```

按 `mtime` 倒序（同秒备份按序号自然倒序）。

### `POST /api/backup`（两者；server 需鉴权）

立即执行 `VACUUM INTO` 生成 `backups/rmmonitor-YYYYMMDD-HHmmss.sqlite`（同秒重名追加 `-1`、`-2`…，序号单调递增），按 `RM_BACKUP_KEEP`（默认 14）清理最旧文件，并更新 meta `backup_last_at`。

创建后会用只读连接执行 `PRAGMA quick_check` 校验快照完整性；校验失败会删除损坏文件并返回 `500`（`backup_last_at` 不更新）。

```json
{"ok":true,"backup":{"file":"rmmonitor-20261220-140000.sqlite","bytes":61440,"createdAt":"2026-12-20T06:00:00.000Z"}}
```

### `GET /api/backups/:file`（两者；server 需鉴权）

下载 SQLite 备份（`application/octet-stream`、`Content-Disposition: attachment`）。文件名必须匹配 `^rmmonitor-\d{8}-\d{6}(-\d+)?\.sqlite$` 且位于备份目录内；目录穿越/非法名/不存在一律 `404`。

## 4. local 模式接口

### `GET /api/bootstrap`

首屏快照（结构见契约 §4.2）：

- `collections`：12 个白名单集合（无记录为 `[]`，不含 tombstone；记录 data 为纯数据对象，不含 `updatedAt/dirty/rev`）。
- `localSettings`：合并默认值/环境变量/已保存值后的全部本地设置。
- `capabilities`：`{ui:true, launch:true, printers:true, sync:true, backup:true}`。
- `status`：
  - `sync`：`{configured, enabled, running, lastSyncAt, lastOk, lastError, pushed, pulled, pending}`；`pending` 为当前 dirty 记录数。
  - `launch`：`{solidworks:{found,path,source}, bambustudio:{found,path,source}}`，`source` 为 `settings | env | detected | missing`。
  - `printers`：`{dataDir, csvPath, configPath, csvExists, configExists, mqttEnabled, csvImportedAt, lastError}`；`dataDir` 为实际使用目录（配置不存在时回退 `<repo>/integrations/bambu-auto-notify/data`）。
  - `backups`：`{dir, latest:[...最多 10 条]}`。
  - `bot`：`{queryEnabled:true, onebot:Boolean(RM_ONEBOT_API_URL)}`。

集合排序（后端读取时；前端 domain 仍会自行排序）：`vehicles/members/budgets/settings/projects/manufacturers/sponsors` 按 `order, id`；`tasks` 按 `dueDate, id`；`transactions` 按 `date` 降序、`id` 升序；`reimbursements` 按 `submittedAt` 降序；`printJobs` 按 `startedAt` 降序；`printers` 按 `name.localeCompare(name, 'zh-Hans-CN')`。

### `PUT /api/records/:collection/:id`

请求体为记录数据对象（可省略 `id`；带 `id` 时必须与路径一致）。保存后 `updatedAt = nowIso()`、`dirty = 1`。

```json
// 响应：record 为保存后的纯数据对象（含 id），另附 updatedAt/rev 供调试
{"ok":true,"record":{"id":"veh-hero","name":"英雄 H1"},"updatedAt":"2026-12-20T06:00:00.000Z","rev":0,"deleted":false}
```

校验：未知集合 → 400；id 为空/超长 → 400；body 非对象 → 400；body 与路径 id 不一致 → 400。

### `DELETE /api/records/:collection/:id`

逻辑删除（写 tombstone：`deleted=1, data={}, dirty=1`，用于同步传播），返回 `{"ok":true}`。重复删除幂等；删除不存在的 id 也会写 tombstone。

### `GET /api/local-settings`

返回 `{ok:true, ...全部设置平铺, settings:{...}, localSettings:{...}}`（前端优先读 `res.settings`）。包含 `syncToken` 等本地设置，仅限本机 local 接口，**不会**进入同步集合或 `/api/export`。

### `PUT /api/local-settings`

局部合并保存；顶层未知键忽略；已知键类型错误返回 400 且不写入。响应形状同 GET。即时生效：

- 变更 `bambuDataDir` / `bambuAutoImport` / `bambuMqttEnabled` → 立即重载打印机服务（CSV 导入、定时器、MQTT 连接）；
- 变更 `syncServerUrl` / `syncToken` / `syncIntervalSec` / `autoSync` → 重启同步定时器；`autoSync=true` 且已配置地址时立即触发一次同步（`autoSync=false` 时仅手动 `/api/sync/now`）；
- 变更 `solidworksPath` / `bambuStudioPath` / `forumUrl` → 重新计算快捷启动探测状态。

校验规则：`theme ∈ {system, light, dark}`；`syncServerUrl` / `forumUrl` 为空或 `http(s)` URL；`syncToken` 字符串；`syncIntervalSec` 非负整数（≤86400，运行时最小按 5 秒生效）；`autoSync`/`bambuAutoImport`/`bambuMqttEnabled` 布尔；路径字符串（≤2048，不允许 NUL）；`dashboardLayout` 为 `null` 或合法看板布局对象（见下）。

`dashboardLayout`（本机看板布局与自定义组件配置，只保存于 `local_settings`，不进入同步集合）：

- 允许 `null`，或 `{version: 1, activePresetId, presets: [{id, name, widgets: [...]}]}`；
- `activePresetId` 非空字符串；`presets` 数组长度 1–6；
- 每个 preset 含非空字符串 `id`/`name` 与 `widgets` 数组（长度 ≤ 40）；
- 每个 widget 为普通对象且 `span ∈ {3, 4, 5, 6, 8, 12}`；
- 整体 JSON 序列化 UTF-8 字节数 ≤ 32768；类型非法或超限返回 `400`。
- 读取已存储值时若为脏数据，安全回退为 `null`。

### `POST /api/launch`

```json
// 请求
{"target":"solidworks"}   // solidworks | bambustudio | forum
// 响应
{"ok":true,"target":"solidworks","message":"已启动 SolidWorks"}
```

- 应用：设置路径存在则用；否则自动探测（env → 常见安装位置 → 注册表/开始菜单）。Windows 使用 `spawn(exe, [], {detached:true, stdio:"ignore"})` + `unref()`。
- 论坛：仅允许 `http(s)`；Windows `cmd /c start "" <url>`，macOS `open`，Linux `xdg-open`。
- 找不到路径/目标非法/URL 非法 → `400 {ok:false, error:"中文说明"}`。server 模式无此接口（404）。

### `POST /api/local/detect`

重新探测 SolidWorks / Bambu Studio；返回 `{ok:true, apps:{solidworks:{found,path,source}, bambustudio:{...}}}`，并仅在原设置为空或路径无效时把探测到的路径写回本地设置。

### 打印机接口（local）

- `GET /api/printers/refresh` 或 `POST /api/printers/refresh`：立即整表导入 `print_log.csv`（失败写入 `status.lastError`，不抛异常），返回 `{ok:true, status:{...同 bootstrap.status.printers}}`。
- `POST /api/printers/import-csv`：`{csv:"...", source?}` 手动导入 CSV 文本，**仅合并、不删除**未出现记录；`source` 缺省 `csv-upload`。返回 `{ok:true, imported, inserted, updated}`；CSV 为空/表头不符 → `400`。
- CSV 自动导入（`bambuAutoImport=true`）：启动时立即一次，此后每 60 秒检查 mtime/size，变化才重新导入；整表以 CSV 为准，软删除来源为 `bambu-auto-notify` 且已不在 CSV 中的旧任务，**不触碰**其他来源（如 `csv-upload`）的任务。CSV 文件缺失/不可读时不删除既有任务。`printJobs.source`：自动导入为 `bambu-auto-notify`，手动为传入值或 `csv-upload`。
- MQTT：读取 `bambuDataDir/config.json` 的 `printers[]`（仅 `name/ip/access_code/serial`，`app_secret` 等绝不保留/输出）；连接 `ip:8883` TLS（`rejectUnauthorized:false`），用户名 `bblp`、密码 `access_code`，订阅 `device/<serial>/report`；启动时记录离线（`未连接`），CONNACK 后 `connected:true, state:"unknown"`，首次上报后更新；断线变为 `connected:false, state:"offline", stateLabel:"离线"` 并保留上次任务/进度。无 `config.json` 或关闭 MQTT 时，至少按 CSV 中出现的机器名生成离线记录（`source:"bambu-csv"`）。
- 打印机快照记录字段：`id, name, model, serialPrefix, connected, state, stateLabel, taskName, percentage, remainingMinutes, issues, lastSeen, source`。`issues` 为对象数组 `{code, message, source}`（`source` 为 `print_error` 或 `hms`）；不含 IP、`access_code`。
- 去抖：仅当快照变化才写库；`percentage` / `remainingMinutes` / `lastSeen` 的高频变化最多每 2 秒写一次（状态、任务、连接变化立即写）。
- `POST /api/printers/ingest` 仅 server 模式提供（local → 404）。

### `GET /api/export`

返回附件 `rmmonitor-export-YYYYMMDD-HHmmss.json`：

```json
{"ok":true,"service":"robo-master-monitor","version":"1.0.0","mode":"local","exportedAt":"...","collections":{...}}
```

包含全部 12 个集合的业务记录（不含 tombstone、不含 `localSettings`/令牌/路径）。

### 同步客户端接口（local）

- `GET /api/sync/status` → `{ok:true, status:{...同 bootstrap.status.sync}, lastBackupAt, backups:[...最多 10 条]}`。
- `POST /api/sync/now` → 等待本轮同步完成：`{ok:true, result:{ok, pushed, pulled, serverId?, cursor?, at?, error?}}`；未配置服务器时 `result = {ok:false, skipped:true, error:"未配置同步服务器", pushed:0, pulled:0}`。失败不抛 500，`result.ok=false` 且 `status.lastError` 记录脱敏后的信息。
- `POST /api/sync/backup` → 请求远端 `POST <syncServerUrl>/api/backup` 并返回 `{ok:true, backup:{file,bytes,createdAt}, remote:{...}}`；未配置 → `400`；远端失败 → `502`。

同步规则（契约 §8）：本地写 `dirty=1`；推送 ≤200 条/批；被接受且本地 `updatedAt`（ISO 归一化后）未变的记录标净；被拒绝用服务端权威记录覆盖（若本地在推送期间又产生更大的新编辑则保留本地）；从 `server_cursor` 拉取 ≤500 条/页，每页远端记录写入包在一个 `store.withTransaction(...)` 事务内；游标只前进不后退（`Math.max(pageStartCursor, rawCursor)`）；`serverId` 变化时重置游标从 0 全量拉取；应用远端记录时本地脏且本地 `(updatedAt, canonicalJSON(data))` 更大则保留，否则覆盖并标净；`serverId` 变化/恢复备份后自动全量重拉。调用同步服务器时对瞬时网络错误或 5xx 响应做最多 2 次短指数退避重试（4xx 不重试）。

## 5. server 模式接口

### `POST /api/sync/push`（需鉴权）

请求/响应见契约 §4.3，补充约定：

- 一次最多 500 条；超出/`records` 非数组/请求体非对象 → `400`。
- 每条校验：集合白名单、id 非空 ≤200、`updatedAt` 为带时区 ISO 字符串（归一化为 UTC `toISOString()`）、`deleted` 布尔、live `data` 为对象。非法条目返回 `accepted:false, error`，不中断整批。
- LWW：按 `(updatedAt, canonicalJSON(data))` 字典序较大者胜；tombstone 的 data 视为 `{}`；同时间戳同 data 时 tombstone 胜出。live data 会强制补齐/覆盖 `id`。
- 幂等：相同内容重复推送 `accepted:true` 且不增加 `rev`；`rev` 仅在本条内容变化时分配 `当前最大 rev + 1`。
- 被拒时返回 `accepted:false` + 服务端权威 `record`（`deleted:true` 的 `data` 为 `{}`）。
- 整个请求在一个 SQLite 事务内；`cursor` = 处理后的最大 rev。

### `GET /api/sync/pull?since=<rev>&limit=500`（需鉴权）

- `since` 非负整数（默认 0）；`limit` 默认 500、最大 2000（超出夹取，`<1` → 400）。
- 返回 `rev > since` 的记录（按 rev 升序，含 tombstone）；`cursor` 有更多时为该页最后 rev，否则为 `latest`；`hasMore` 表示是否还有下一页。
- 响应：`{ok:true, serverId, records:[{collection,id,data,updatedAt,deleted,rev}], cursor, hasMore, latest}`。

### `POST /api/printers/ingest`（需鉴权）

外部桥接上报打印机实时快照：`{printers:[{id?, name, model?, serialPrefix?, connected?, state?, stateLabel?, taskName?, percentage?, remainingMinutes?, issues?, lastSeen?, source?}]}`（≤200 台）。服务端按白名单清洗（**丢弃** `ip`、`access_code`、`app_secret` 等任何其他字段；`issues` 仅保留 `code/message/source/severity`；未提供 `id` 时按 `prt-<sha1(name)[0..12]>` 生成；未提供 `stateLabel` 时按 `state` 推导；`lastSeen` 缺省为服务端当前时间；`source` 缺省 `bridge`）。按 LWW 写入 `printers` 集合并分配 rev，返回 `{ok:true, ingested, updated, skipped, ids, updatedAt}`。`GET /api/printers/ingest` 返回 `405`。

## 6. QQ 机器人（两种模式；server 需鉴权）

### `POST /api/bot/query`

```json
// 请求
{"text":"/rm 打印","user":"12345","channel":"group"}
// 响应
{"ok":true,"intent":"printers","reply":"【RoboMonitor · 打印机】\n……"}
```

- 意图：`printers` `finance` `vehicles` `members` `projects` `sponsors` `manufacturers` `progress` `help`；空文本/未识别为 `help`。优先级：打印/打印机 → 财务/预算/报销/流水 → 车辆 → 队员/成员 → 项目/额外 → 赞助 → 加工 → 进度/总览/状态/概览 → 帮助。
- 数据来自 `store.snapshot()` + `src/domain.mjs` 的 `computeSummary`；回复纯文本（`\n` 换行、无 Markdown 粗体），≤1800 字符（超出截断并加 `…`）；空数据集合不崩溃。
- `text` 非字符串 → 400；请求体非对象 → 400。

### `POST /api/bot/onebot`

OneBot 11 `message` 事件上报。群聊仅当 @ 机器人自身（`self_id`）或（去除 CQ 码后的）文本以 `/rm` / `rm ` 开头时响应；私聊直接响应；其他事件/消息类型返回 `{ok:true, handled:false}`。取 `raw_message` 或 `message` 数组文本，去除 `[CQ:...]`。配置 `RM_ONEBOT_API_URL` 时调用 `<url>/send_group_msg`（`{group_id, message}`）或 `/send_private_msg`（`{user_id, message}`），可选 `Authorization: Bearer <RM_ONEBOT_TOKEN>`；发送失败只记 WARN，不影响响应，也不泄露令牌。响应 `{ok:true, handled:true, reply}`。

## 6.1 AI 分析接口（多 Agent 协作，两种模式；server 需 `RM_AI_TOKEN` / 回退令牌）

供外部 AI / 多 Agent 读取整队情况、生成战报并做条件写回。全部响应为 JSON（`report?raw=1` 可返回 `text/markdown`），`local` 模式沿用 `Host`/`Origin` 本机校验，`server` 模式使用 `Authorization: Bearer <RM_AI_TOKEN || RM_BOT_TOKEN || RM_SYNC_TOKEN>`（独立配置 `RM_AI_TOKEN` 时不接受同步令牌）。所有接口兼容可选请求头 `X-Agent-Id: <agent-name>`（响应 `agent` 字段与日志回显，不参与鉴权）。

### `GET /api/ai/manifest`

返回接口清单、数据集合与枚举、派生口径、多 Agent 协作约定（`multiAgent`：写入用 `POST /api/ai/apply` + `baseUpdatedAt/baseRev` 条件写、冲突 409 重读重试、共享清单写 `tasks`/`projects`、上限 500 条）、`auth`（模式/令牌来源/是否已配置，不暴露令牌）与 `schema`。

### `GET /api/ai/snapshot`

整队完整快照：

```json
{
  "ok": true, "apiVersion": "1.0", "mode": "local", "generatedAt": "2026-12-20T10:00:00.000Z",
  "dataRev": "a1b2c3d4e5f60718", "etag": "a1b2c3d4e5f60718", "agent": "analyst-1",
  "counts": {"settings": 1, "vehicles": 5, "tasks": 20},
  "team": {"overall": 65, "groups": {"mechanical": 71, "electrical": 66, "algorithm": 55, "hardware": 61}, "operations": 58},
  "summary": {"team": {}, "vehicles": [], "tasks": {}, "members": [], "budget": {}, "projects": {}, "manufacturers": {}, "sponsors": {}, "printJobs": {}, "printers": {}},
  "vehicles": [{"id": "veh-hero", "name": "英雄 H1", "overall": 75, "progress": {}, "commissioned": false, "serviceStatus": "", "budget": 26000, "commissionedAt": ""}],
  "maintenance": {"commissionedCount": 0, "counts": {"待命中": 0, "调试中": 0, "维护中": 0, "退役": 0}, "vehicles": [], "inDevelopment": []},
  "attention": {"items": [{"id": "tasks-overdue", "level": "danger", "category": "tasks", "title": "…", "detail": "…", "action": {"type": "route", "route": "progress"}}], "counts": {"danger": 1, "warning": 2, "info": 1, "total": 4}},
  "procurement": {"totalStandard": 2214, "totalMachined": 1520, "total": 3734, "quotedTotal": 2080, "savings": 1654, "groups": [], "favorites": []},
  "schema": {},
  "collections": {"settings": [], "vehicles": [], "…": []},
  "agentGuide": {}
}
```

- `dataRev` 为 12 集合内容的 SHA-1 前 16 位；响应头带 `ETag: "<dataRev>"`，请求带 `If-None-Match: "<dataRev>"`（或 `W/"..."`）且未变化时返回 `304`（空响应体）。
- `?compact=1` 时省略原始 `collections` 数组（其余字段保留），减少 Token 消耗。
- 快照不含 `local_settings`、令牌、Bambu `access_code`/`app_secret` 等敏感信息。

### `GET /api/ai/report`

返回 `{ok:true, apiVersion, generatedAt, dataRev, etag, format:"markdown", agent, markdown, attention}`；`markdown` 为九节队伍战报（队伍概览、车辆进度、任务、预算与报销、采购与报价、在编维护、打印机、赞助与项目、待关注提醒）。`?raw=1` 直接返回 `text/markdown; charset=utf-8` 纯文本。该构建逻辑在 `src/domain.mjs` 中实现，不依赖 `web/` 目录（Docker 镜像同样可用）。

### `POST /api/ai/query`

```json
// 请求（question 必填，1–2000 字符；也可用 text / prompt 别名；include 可选）
{"question": "分析队伍进度与预算风险", "include": ["attention", "procurement"]}
// 响应
{"ok":true,"apiVersion":"1.0","generatedAt":"…","dataRev":"…","agent":"","question":"…","intent":"progress","reply":"【RoboMonitor · 进度总览】…","data":{"team":{},"tasks":{},"budget":{},"vehicles":[],"attention":{}}}
```

- `intent` 与 `reply` 复用 QQ 机器人 `buildReply` 的意图识别（`printers` / `finance` / `vehicles` / `members` / `projects` / `sponsors` / `manufacturers` / `progress` / `help`）。
- `data` 按意图返回对应结构化切片（如 `finance` → `budget`，`vehicles` → `vehicles + maintenance + attention`）；`include` 可追加 `collections` / `attention` / `procurement` / `maintenance` / `team` 等。
- 空/非字符串/超长 `question` → `400`；请求体非对象 → `400`。

### `POST /api/ai/apply`（多 Agent 条件批量写入）

```json
// 请求（changes 1–500 条）
{
  "agentId": "analyst-1",
  "failsOnConflict": true,
  "dryRun": false,
  "changes": [
    {"collection": "tasks", "id": "tsk-ai-1", "data": {"title": "AI 建议：复盘底盘故障", "status": "待开始"}, "baseUpdatedAt": ""},
    {"collection": "tasks", "id": "tsk-ai-2", "deleted": true, "baseRev": 12}
  ]
}
```

- 每条变更必须提供 `baseUpdatedAt`（字符串；`""` 表示预期记录不存在/新建）或 `baseRev`（整数；`0` 表示预期不存在）做乐观并发控制；缺少则 `400`。
- 校验失败（非对象、未知集合、非法 id、`deleted=true` 且带非空 `data`、超过 500 条）→ `400` 且不写入。
- 任一变更与当前记录不一致：默认整批返回 `409 {ok:false, error:"存在 N 项并发冲突…", conflicts:[{index,collection,id,reason,current?}]}` 且**不写入任何记录**；`failsOnConflict:false` 时跳过冲突项继续应用其余，响应 `200 {ok:true, applied, conflicts, results}`。
- `dryRun:true` 只校验与返回 `wouldApply`，不写入。
- 写入在单事务内执行：`local` 模式写本地记录（`dirty=1`，更新 `updatedAt`）；`server` 模式使用已同步写并逐条分配递增 `rev`（客户端 `GET /api/sync/pull` 可拉到）。返回 `{ok:true, apiVersion, agent, applied, conflicts, results:[{collection,id,status,updatedAt,rev,deleted}]}`。
- 重复提交同一 `baseUpdatedAt` 会因版本变化返回 `409`（表示已应用或已过期），客户端应重新 `GET /api/ai/snapshot` 再重试。

推荐多 Agent 用法：`GET /api/ai/manifest` → `GET /api/ai/snapshot?compact=1`（本地缓存 `ETag`，后续用 `If-None-Match` 轮询）→ `POST /api/ai/query` 取针对性数据 → 结论/待办通过 `POST /api/ai/apply` 写入 `tasks` 或 `projects`（避免并发覆盖 `settings.team` 整条记录）。

### 6.2 数据初始化、导入恢复与大屏只读接口（v1.1 新增）

| 方法 | 路径 | 模式 / 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/display` | local 公开免登录 / server 机器令牌 | 返回当前活跃赛季的**只读脱敏**大屏数据 `{ok, team, vehicles, tasks, members, printers, updatedAt}`，不含金额/预算/报销/赞助/加工/电话/学号/令牌等敏感字段 |
| `POST` | `/api/data/clear-seed` | local · admin | `{mode?: 'seed' \| 'all', confirm?: 'CLEAR_ALL', team?: {teamName?, season?, goal?, endDate?}}`；先强制 `VACUUM INTO` 自动备份再执行软删除（保留 `users`/`sessions`/`local_settings`） |
| `POST` | `/api/import` | local · admin | 兼容 `GET /api/export` 输出、`{collections, mode}`、`{data:{collections}, mode}` 或直接 `{vehicles:[…]}`；严格白名单校验、先自动备份、单事务 `merge` / `replace` |
| `POST` | `/api/backups/:file/restore` | local · admin | `{confirm: 'RESTORE'}`；校验文件名防穿越 → 只读 `PRAGMA quick_check` → 先自动备份当前库 → 单事务恢复 `records`（保留当前 `users`/`sessions`/`local_settings`） |

### 6.3 HLC 字段级同步、冲突记录与多 Peer 接口（v1.1 新增）

- `POST /api/sync/push` 与 `GET /api/sync/pull` 现可选携带 `hlc`（`${tsMs}-${counter}-${nodeId}`）与 `fieldMeta`（逐字段 HLC 映射）；无 `hlc` 的老客户端请求继续走原有 `compareLww`，100% 向后兼容。
- 合并策略：双方带 HLC 时按顶层字段与 `progress.*` 叶子字段逐字段 LWW 合并，对象数组（`standardParts`/`machinedParts`/`checklist`/`statusLog`/`modules`/`seasons`）按子项 `id` 并集合并；并发同字段冲突保留胜者并写入 `sync_conflicts`。
- `local` 模式配置 `RM_PEER_SYNC_TOKEN` 后，亦开放局域网直连 `POST /api/sync/push` 与 `GET /api/sync/pull`（严格要求 `Authorization: Bearer <RM_PEER_SYNC_TOKEN>`，未配置时不开放）。
- `GET /api/sync/conflicts`（local 已登录可见）：返回 `{ok, items, unresolvedCount}`。
- `POST /api/sync/conflicts/:id/resolve`（local · admin/lead）：`{choice: 'keep' \| 'apply_loser' \| 'dismiss'}`，`apply_loser` 会把败方值写回对应记录字段并标 `dirty=1`、推进新 HLC。
- `GET /api/sync/status` 新增 `peers[]`（多 Peer 最近状态）与 `conflictCount`（未解决冲突数）；`localSettings` 新增 `syncPeers: [{id, name, url, token, enabled}]`（非 admin 自动脱敏清空 `token`）。

## 7. 静态文件（仅 local）

仅允许以下路径；其余非 `/api` 路径一律 `404` JSON（`/favicon.ico`、`/sw.js` 等均 404）：

- `/`、`/index.html` → `web/index.html`
- `/manifest.webmanifest` → `web/manifest.webmanifest`
- `/css/*`、`/js/*`、`/assets/*` → `web/` 下对应文件

规则：只接受 `GET`/`HEAD`（其余 405）；严格防止目录穿越（`..`、反斜杠、编码斜杠、目录请求一律 404）；`index.html`、JS、CSS、manifest 使用 `Cache-Control: no-cache`，图片/字体可缓存（`public, max-age=86400`）；服务端内存缓存静态文件（128 项、按 `mtimeMs/size` 失效）并生成弱 `ETag`（命中 `If-None-Match` 返回 `304`，可压缩资源同时带 `Vary: Accept-Encoding`）；文本类文件（HTML/CSS/JS/JSON/SVG 等）>1KB 且 `Accept-Encoding` 含 `gzip` 时 gzip 压缩（`Content-Encoding: gzip`、`Vary: Accept-Encoding`）；所有静态响应带 `X-Content-Type-Options: nosniff`。`/api/*` 永远返回 JSON。

## 8. 数据与计算口径入口

- 统计口径实现：`src/domain.mjs` 的 `computeSummary(collections, {today})`，与契约 §5 及前端 `web/js/domain.js` 保持一致（后端额外提供 `members[].workload` 原始负载值）。
- AI 分析数据构建：`src/domain.mjs` 导出 `buildAiSnapshot`、`buildAiReport`、`buildAiManifest`、`computeAttention`、`computeFleetProcurementSummary`、`describeDataSchema`、`aiQuerySlice`（与前端 `web/js/insights.js` 提醒/战报/采购口径一致）。
- 前端表格/文档导入解析：`web/js/table-import.js`（CSV/TSV/Markdown/JSON/XLSX/DOCX 纯函数解析 + 列映射 + 规范化，本地解析不上传）与 `web/js/import-dialog.js`（导入向导）。
- 种子数据：`src/seed.mjs`（首次启动 local 且数据库为空时写入 77 条；`updatedAt = 2026-01-01T00:00:00.000Z`、`dirty=1`）。
- 打印机解析：`src/printers.mjs` 导出 `parseBambuCsv`、`parseTaskOwner`、`parseTaskMeta`、`parseBambuReport`、`PrinterService` 等；MQTT 纯函数在 `src/bambu-mqtt.mjs`。

## 9. 与契约的实现说明 / 偏差记录

1. **响应兼容**：`GET/PUT /api/local-settings` 同时提供 `settings`、`localSettings` 与顶层平铺；`PUT /api/records/:c/:id` 的 `record` 为保存后的纯数据对象（含 `id`），另附 `updatedAt`/`rev`/`deleted`。
2. **printers.issues**：契约仅要求字段存在，未定义元素结构；前端约定为对象数组 `{code, message, source}`（不加 `severity`；`source` 为 `print_error` 或 `hms`）。HMS 数值/`0x` 字符串格式化为 `HMS_XXXX_XXXX_XXXX_XXXX`。
3. **打印机排序**：`computeSummary.printers.items` 与 bootstrap 一致使用 `zh-Hans-CN` 拼音 `localeCompare`（与前端默认中文环境行为一致，例如 `X1C-二号机` 在 `X1C-一号机` 前）；同一秒多次备份采用序号单调递增 + 自然倒序，避免 mtime 相同误删。
4. **`syncConfigured`**：local 表示已配置 `syncServerUrl`；server 表示已配置 `RM_SYNC_TOKEN`。
5. **`autoSync=false`**：定时/启动/设置变更均不自动触发，仅 `POST /api/sync/now` 执行；`PUT /api/local-settings` 变更同步配置时的“立即尝试”同样遵守该开关（默认 `autoSync=true`，因此默认行为满足契约）。
6. **同步 `pushed`/`pulled` 计数**：`pushed` 为本轮服务端 `accepted:true` 的条数；`pulled` 为本轮实际处理（应用/保留）的远端记录数。被拒（`accepted:false`）不计入 `pushed`。
7. **LWW 细节**：在 `(updatedAt, canonicalJSON(data))` 相同且 data 均为 `{}` 时以 `deleted` 兜底（tombstone 胜出）；客户端应用远端记录前将 live data 补齐 `id` 再比较，避免本地（带 id）因缺 id 误判。
8. **CSV 文件缺失/损坏**：不执行整表删除（避免误删）；损坏时 `status.printers.lastError` 记录原因，下次成功导入后清空。切换到仅含表头的合法 CSV 目录时，旧 `bambu-auto-notify` 任务会被软删除。
9. **MQTT 连接状态**：CONNACK 成功即 `connected:true, state:"unknown"`（沿用“首次成功上报后更新具体状态”）；断线保留任务/进度并置 `offline/离线`。
10. **`/api/sync/now` 失败语义**：HTTP 仍返回 `200 {ok:true, result:{ok:false,error}}`；失败细节写入 `status.sync.lastError`（令牌/URL 凭据脱敏）。
11. **`GET /api/printers/ingest`**：server 模式返回 `405`（仅 `POST` 有效）；local 模式无此路径（404）。
12. **额外安全**：`/api/export` 不含本地设置/令牌；同步/备份错误信息会替换令牌与 URL 凭据；`GET /api/local-settings` 与 `/api/bootstrap` 含本地令牌，仅绑定 `127.0.0.1` 的 local 模式可访问。
13. **`POST /api/bot/onebot` 群聊触发**：去除 CQ 码后的文本以 `/rm` 或 `rm ` 开头即响应（即使消息中同时 @ 了其他人）；仅 @ 他人且无 `/rm` 前缀不响应。
14. **本机请求防护**：local 模式所有请求校验 `Host` 头（`127.0.0.1` / `localhost` / `[::1]`，可带实际监听端口），缺失或非本机 Host 返回 `403` JSON；状态变更请求若带 `Origin` 头，须为本机同源 origin（`http(s)://<(127.0.0.1|localhost|[::1]):<实际端口>>`），否则 `403` JSON 且不产生写入；无 `Origin` 的合法脚本调用不受影响。
15. **备份与调度细节**：备份创建后执行只读 `PRAGMA quick_check` 校验，失败删除损坏快照并抛错；`backup_last_at` 若晚于当前 Store 时钟则钳制到当前时间；服务 `listen()` 完成后通过 `setImmediate` 延后启动补备份，避免阻塞监听；`rowsSinceRev` 使用预编译语句。
16. **用户认证**：无用户时认证不启用，既有接口行为完全不变。`lead` 不可写 `settings` 集合（队伍/赛季设置仅 admin），`POST /api/launch` 允许 admin/lead；`local` 模式 `/api/bot/*` 在认证启用后需登录（任意角色）。`PUT /api/me/prefs` 请求体上限放宽到 8 MB，以便对合并后超过 4 MB 的配置返回 400（其它接口仍 4 MB → 413）。
17. **会话与密码**：`scryptSync`（16 字节盐、64 字节哈希）；会话 30 天过期并自动清理；连续 5 次登录失败锁定 30 秒（仅内存）；修改/重置密码注销该用户其它会话（保留操作者当前会话）；禁用用户立即失效既有会话。
