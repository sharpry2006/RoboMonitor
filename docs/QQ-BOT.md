# QQ 机器人接入指南

RoboMonitor 内置了**纯文本查询接口**和 **OneBot 11 webhook 适配**。它不负责 QQ 登录本身：你需要一个已经能收发群消息的 QQ 机器人（官方机器人 SDK、NapCat、Lagrange、LLOneBot 等），把消息转给 RoboMonitor，再把 RoboMonitor 返回的 `reply` 发回 QQ。

> 查询读取的是**同步服务器 / 本地数据库中的最新业务数据**，不依赖前端页面是否打开。建议把机器人接到 Docker 同步服务（server 模式）的地址上，这样多台电脑同步的数据都能被查询到。

## 1. 支持的指令

触发词按以下优先级匹配：打印 → 财务 → 车辆 → 队员 → 项目 → 赞助 → 加工 → 进度/总览 → 帮助。

| 输入（示例） | 意图 `intent` | 返回内容 |
| --- | --- | --- |
| `/rm 打印`、`打印`、`打印机` | `printers` | 各打印机连接/状态/任务/进度/问题 + 打印任务统计、成功率、耗时、耗材、最近任务 |
| `/rm 财务`、`财务`、`预算`、`报销`、`流水` | `finance` | 总预算、已花/在途/可用、执行率、超预算分类、待处理报销、最新流水 |
| `/rm 车辆`、`车辆` | `vehicles` | 每台车机械/电控/算法/硬件进度与总进度 |
| `/rm 队员`、`队员`、`成员` | `members` | 队员任务数、进行中、已完成、平均完成度、负荷提醒 |
| `/rm 项目`、`项目`、`额外` | `projects` | 额外项目进度、负责人、预算/已花费 |
| `/rm 赞助`、`赞助` | `sponsors` | 承诺/到账/待回款、到账率、赞助商状态 |
| `/rm 加工`、`加工` | `manufacturers` | 加工商数量、评分、准时率、累计金额与列表 |
| `/rm 进度`、`进度`、`总览`、`状态` | `progress` | 队伍总进度、五组进度、车辆进度、任务、预算等摘要 |
| `/rm`、`帮助`、空文本 | `help` | 指令列表与当前赛季目标 |

- 回复为纯文本，使用 `\n` 换行，**最长 1800 字符**，超出会截断并追加 `…`。
- 数据为空时也会给出可读提示（不会抛错）。
- 机器人不会解析 @ 之外的富文本 / 图片 / 文件消息。

## 2. 方式 A：HTTP 查询（官方 QQ 机器人 / 自建适配器）

### 接口

```http
POST /api/bot/query
Content-Type: application/json
Authorization: Bearer <令牌>        # local 模式不需要；server 模式需要
```

请求体：

```json
{ "text": "/rm 打印", "user": "12345", "channel": "group" }
```

响应：

```json
{ "ok": true, "intent": "printers", "reply": "【RoboMonitor · 打印机】\n……" }
```

- `text`：用户消息原文（可包含 `/rm` 前缀）；空字符串返回帮助。
- `user` / `channel`：可选，仅透传/记录，不参与权限判断。
- **local 模式**（`http://127.0.0.1:8787`）：无需鉴权，适合本机适配器或设置页测试台。
- **server 模式**：要求 `Authorization: Bearer <RM_BOT_TOKEN>`；如果没有设置 `RM_BOT_TOKEN`，回退使用 `RM_SYNC_TOKEN`。如果服务器未配置任何令牌，接口不鉴权（启动日志会警告，仅适合可信内网）。
- 请求体上限 4 MB；错误返回 `{ "ok": false, "error": "中文说明" }` 和相应 HTTP 状态码。

### 接入官方 QQ 机器人（qq-botpy 示例）

参考项目 `bambu-auto-notify` 使用 `qq-botpy` 接收群 @ 消息。可以在它的 `Application.on_message` 回调里增加一次 HTTP 请求，把战情台回复作为被动回复发回群：

```python
import json
import urllib.request

RM_BOT_URL = "http://192.168.1.10:8787/api/bot/query"   # server 模式地址
RM_BOT_TOKEN = "与 RM_BOT_TOKEN 或 RM_SYNC_TOKEN 相同"

def query_rm_monitor(text: str) -> str | None:
    body = json.dumps({"text": text, "channel": "group"}).encode("utf-8")
    req = urllib.request.Request(
        RM_BOT_URL, data=body, method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {RM_BOT_TOKEN}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        return payload.get("reply") if payload.get("ok") else None
    except Exception as exc:
        print(f"RoboMonitor 查询失败: {exc}", flush=True)
        return None
```

在原来的 `on_message(message)` 中，先调用 `query_rm_monitor(原始文本)`；拿到回复后用 `self.client.send(reply, message.group_openid, msg_id=message.msg_id)` 发送。原始 `qq-botpy` 事件对象里通常可以从 `message.content` 或事件文本中取到用户输入；具体字段以你使用的 SDK 版本为准。如果原项目不解析文字，也可以约定任何群 @ 都默认查询打印状态（`text="/rm 打印"`）。

> 官方 QQ 机器人自 2025-04-21 起不再默认提供群主动推送；被动回复（带 `msg_id`）不受影响。参考项目的 README 也说明了这一点。

## 3. 方式 B：OneBot 11 webhook（NapCat / Lagrange / LLOneBot）

### 环境变量（写入 `.env` 后 `docker compose up -d`）

```dotenv
# OneBot 实现的 HTTP API 地址（用于发送回复）
RM_ONEBOT_API_URL=http://127.0.0.1:3001
# 调用 OneBot HTTP API 时的 Bearer 令牌（若 OneBot 未开启鉴权可留空）
RM_ONEBOT_TOKEN=
# 你的 OneBot 实现向本服务上报事件时使用的 Bearer 令牌
RM_ONEBOT_WEBHOOK_TOKEN=请替换为随机令牌
```

### 事件上报地址

在 OneBot 实现的 HTTP 事件上报 / Webhook 配置中填写：

```text
http://<同步服务器 IP 或域名>:8787/api/bot/onebot
```

鉴权头：`Authorization: Bearer <RM_ONEBOT_WEBHOOK_TOKEN>`（如果未设置 `RM_ONEBOT_WEBHOOK_TOKEN`，会回退到 `RM_BOT_TOKEN` / `RM_SYNC_TOKEN`）。

### 行为

- 接受 OneBot 11 `message` 事件（`post_type: "message"`）。
- 群聊（`message_type: "group"`）仅当消息 @ 了机器人自身（`self_id`）或以 `/rm`、`rm ` 开头时响应；仅 @ 他人且没有 `/rm` 的消息忽略。
- 私聊（`message_type: "private"`）直接响应。
- 从 `raw_message` 或 `message` 数组拼接纯文本，去除 `[CQ:at,...]`、`[CQ:...]` 与首尾空白。
- 调用 OneBot HTTP API：
  - 群聊：`POST <RM_ONEBOT_API_URL>/send_group_msg`，body `{ "group_id": ..., "message": "回复文本" }`
  - 私聊：`POST <RM_ONEBOT_API_URL>/send_private_msg`，body `{ "user_id": ..., "message": "回复文本" }`
  - 若配置了 `RM_ONEBOT_TOKEN`，附带 `Authorization: Bearer <RM_ONEBOT_TOKEN>`。
- 发送失败只写日志，不重试；webhook 响应 `{ "ok": true, "handled": true, "reply": "..." }` 或 `{ "ok": true, "handled": false }`。

### 示例事件

```json
{
  "post_type": "message",
  "message_type": "group",
  "group_id": 123456789,
  "user_id": 10001,
  "self_id": 20002,
  "raw_message": "[CQ:at,qq=20002] /rm 打印",
  "message": [
    { "type": "at", "data": { "qq": "20002" } },
    { "type": "text", "data": { "text": " /rm 打印" } }
  ]
}
```

战情台会回复一条纯文本群消息，内容形如：

```text
【RoboMonitor · 打印机】
设备：共 4 台，在线 4 台，打印中 0 台
· P1S zqc：未知（在线）
· X1C-二号机：已完成（在线）
……
打印任务：共 39 条｜完成 23｜失败 11｜已结束 3｜打印中 2
成功率：62%｜累计耗时 202.37 小时｜耗材 582.35g
最近任务：
· ……
```

> 以上数值来自本机示例数据；实际内容取决于你的数据库。

### 本地模式测试

不经过 QQ 也可以直接测试查询接口：

```powershell
$body = @{ text = "/rm 打印"; user = "web"; channel = "local" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/api/bot/query" `
  -ContentType "application/json; charset=utf-8" `
  -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

或在界面「设置 → QQ 机器人」里输入指令点击测试。

## 4. 常见问题

**Q：机器人在群里不回复？**
- 确认消息满足触发条件：群聊需要 @ 机器人自身或以 `/rm` / `rm ` 开头；私聊直接响应。
- 检查 OneBot 的 HTTP 上报是否已开启，以及服务器 8787 端口是否从 QQ 所在机器可达。
- 查看 `docker compose logs -f rm-sync`，确认 webhook 返回 401（令牌不匹配）还是 200。
- OneBot HTTP API 地址需指向 OneBot 的 HTTP 服务（不是 WS 端口）；若 OneBot 只开了 WebSocket，请改开 HTTP API。

**Q：返回 401？**
- server 模式的 `/api/bot/query` 需要 `Authorization: Bearer <RM_BOT_TOKEN 或 RM_SYNC_TOKEN>`。
- `/api/bot/onebot` 的 webhook 令牌是 `RM_ONEBOT_WEBHOOK_TOKEN`（未设则回退）；这两个令牌不要混用。

**Q：回复被截断？**
- 单条回复上限 1800 字符；列表较长时请用更具体的指令（如 `/rm 打印` 只查打印，而不是 `/rm 进度` 总览）。

**Q：机器人能修改数据吗？**
- 不能。`/api/bot/query` 与 `/api/bot/onebot` 都是只读查询；数据修改请通过界面或同步接口。

**Q：本地模式没有 `RM_ONEBOT_API_URL`？**
- 本地模式也接受 `/api/bot/onebot`（如配置了 `RM_ONEBOT_API_URL`）；但同步服务是长期在线、适合被 QQ 接入端访问的推荐部署位置。local 的 `/api/bot/query` 不需要令牌，便于设置页测试。

**Q：如何确认机器人查到的是最新数据？**
- 机器人查询的是当前数据库；本地模式下数据由界面/打印机直接写入。server 模式下由各本地端定时同步（默认 20 秒）或手动「立即同步」后更新；也可以在同步服务上设置更短的同步间隔。
