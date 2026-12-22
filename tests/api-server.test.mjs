import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { startMonitorServer } from '../src/server.mjs';
import { COLLECTIONS } from '../src/util.mjs';
import { cleanDir, cleanEnv, httpJson, makeTempDir, memoryLogger, quietLogger, rawRequest } from './helpers.mjs';

async function startServer(envOverrides = {}, extra = {}) {
  const dir = extra.dir || makeTempDir('rmm-srv-');
  const env = cleanEnv({
    RM_SYNC_TOKEN: 'srv-secret-token',
    RM_BOT_TOKEN: 'bot-secret-token',
    RM_ONEBOT_WEBHOOK_TOKEN: 'hook-secret-token',
    RM_ONEBOT_TOKEN: 'onebot-api-secret',
    RM_ONEBOT_API_URL: '',
    ...envOverrides,
  });
  const logger = extra.logger || quietLogger;
  const app = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(dir, 'data'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: extra.backupIntervalMin ?? 0,
    env,
    logger,
    fetchImpl: extra.fetchImpl,
    platform: 'linux',
    scanRegistry: false,
  });
  return { app, dir, env, base: app.url, logger };
}

test('server API：仅 JSON 服务说明与接口，不托管 web/、不写种子数据', async () => {
  const ctx = await startServer();
  try {
    // 根路径：JSON 服务说明，不含 HTML
    let res = await httpJson(ctx.base, 'GET', '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'server');
    assert.equal(res.json.version, '1.0.0');
    assert.equal(typeof res.json.message, 'string');
    assert.equal(res.json.auth.required, true);
    assert.equal(res.json.endpoints.syncPush, 'POST /api/sync/push');
    assert.equal(res.json.endpoints.syncPull, 'GET /api/sync/pull?since=0&limit=500');
    assert.equal(res.json.endpoints.printersIngest, 'POST /api/printers/ingest');
    assert.equal(/<html|<!doctype|text\/html/i.test(res.text), false, '不得返回 HTML 前端资源');

    // 健康检查公开
    res = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'server');
    assert.equal(res.json.syncConfigured, true);
    assert.equal(res.json.backupLastAt, null);
    assert.equal(res.json.service, 'robo-master-monitor');
    assert.equal(res.json.brand, 'RoboMonitor');
    assert.equal(typeof res.json.uptimeSec, 'number');

    // 不托管静态文件：即使 web/ 存在也 404/405；未知路径 404 JSON
    for (const p of ['/index.html', '/css/app.css', '/js/app.js', '/manifest.webmanifest', '/assets/logo.svg', '/favicon.ico', '/foo/bar']) {
      const r = await rawRequest(ctx.app.port, { path: p });
      assert.equal(r.status, 404, p);
      assert.match(String(r.headers['content-type']), /^application\/json/);
      assert.equal(r.text.includes('<html'), false, p);
    }
    res = await httpJson(ctx.base, 'POST', '/', { body: {} });
    assert.equal(res.status, 405);

    // server 模式不 seed：数据库为空
    assert.equal(ctx.app.store.countRecords(), 0);
    const pull = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0', { token: 'srv-secret-token' });
    assert.equal(pull.status, 200);
    assert.deepEqual(pull.json.records, []);
    assert.equal(pull.json.latest, 0);
    assert.equal(pull.json.cursor, 0);
    assert.equal(pull.json.hasMore, false);
    assert.match(pull.json.serverId, /^srv-[0-9a-f]{16}$/);

    // local-only 路由在 server 模式不存在（带令牌 → 404）
    const localOnly = [
      ['GET', '/api/bootstrap'],
      ['PUT', '/api/records/vehicles/x'],
      ['DELETE', '/api/records/vehicles/x'],
      ['GET', '/api/local-settings'],
      ['PUT', '/api/local-settings'],
      ['POST', '/api/launch'],
      ['POST', '/api/local/detect'],
      ['GET', '/api/printers/refresh'],
      ['POST', '/api/printers/refresh'],
      ['POST', '/api/printers/import-csv'],
      ['GET', '/api/export'],
      ['GET', '/api/sync/status'],
      ['POST', '/api/sync/now'],
      ['POST', '/api/sync/backup'],
    ];
    for (const [method, p] of localOnly) {
      const r = await httpJson(ctx.base, method, p, { token: 'srv-secret-token', body: method === 'GET' || method === 'DELETE' ? undefined : {} });
      assert.equal(r.status, 404, `${method} ${p}`);
      assert.equal(r.json.ok, false);
    }
    // GET /api/printers/ingest → 405（仅 POST）
    res = await httpJson(ctx.base, 'GET', '/api/printers/ingest', { token: 'srv-secret-token' });
    assert.equal(res.status, 405);
    assert.ok(res.headers.get('allow').includes('POST'));
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server API：鉴权矩阵（同步令牌 / bot 令牌 / OneBot webhook 令牌 / 未授权）', async () => {
  const ctx = await startServer();
  try {
    const pushBody = { records: [] };

    // 公开接口无需令牌
    assert.equal((await httpJson(ctx.base, 'GET', '/')).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/health')).status, 200);

    // 需要同步令牌的接口
    const syncProtected = [
      ['GET', '/api/backups'],
      ['POST', '/api/backup'],
      ['GET', '/api/sync/pull?since=0'],
      ['POST', '/api/sync/push'],
      ['POST', '/api/printers/ingest'],
      ['GET', '/api/unknown'],
    ];
    for (const [method, p] of syncProtected) {
      let r = await httpJson(ctx.base, method, p, { body: method === 'POST' ? pushBody : undefined });
      assert.equal(r.status, 401, `${method} ${p} 无令牌`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.length > 0, true);
      r = await httpJson(ctx.base, method, p, { token: 'wrong-token', body: method === 'POST' ? pushBody : undefined });
      assert.equal(r.status, 401, `${method} ${p} 错误令牌`);
      r = await httpJson(ctx.base, method, p, { token: 'Bot-Secret-Token', body: method === 'POST' ? pushBody : undefined });
      assert.equal(r.status, 401, `${method} ${p} 大小写不同的令牌`);
      r = await httpJson(ctx.base, method, p, { token: 'srv-secret-token', body: method === 'POST' ? pushBody : undefined });
      assert.notEqual(r.status, 401, `${method} ${p} 正确同步令牌应通过鉴权`);
    }
    // 非 Bearer 格式 / 空 Bearer
    let raw = await rawRequest(ctx.app.port, { path: '/api/backups', headers: { Authorization: 'srv-secret-token' } });
    assert.equal(raw.status, 401);
    raw = await rawRequest(ctx.app.port, { path: '/api/backups', headers: { Authorization: 'Bearer ' } });
    assert.equal(raw.status, 401);
    raw = await rawRequest(ctx.app.port, { path: '/api/backups', headers: { Authorization: 'Basic abc' } });
    assert.equal(raw.status, 401);

    // /api/bot/query：使用 RM_BOT_TOKEN（独立令牌，不接受同步令牌）
    let res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' } });
    assert.equal(res.status, 401);
    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' }, token: 'srv-secret-token' });
    assert.equal(res.status, 401, '配置了独立 bot 令牌时同步令牌不应通过');
    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' }, token: 'bot-secret-token' });
    assert.equal(res.status, 200);
    assert.equal(res.json.intent, 'progress');
    assert.ok(res.json.reply.includes('【RoboMonitor · 队伍总览】'));
    assert.equal(res.json.reply.includes('undefined'), false);

    // /api/bot/onebot：使用 RM_ONEBOT_WEBHOOK_TOKEN（独立令牌）
    const onebotBody = { post_type: 'message', message_type: 'private', self_id: 999, user_id: 7, raw_message: '/rm 帮助' };
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: onebotBody });
    assert.equal(res.status, 401);
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: onebotBody, token: 'srv-secret-token' });
    assert.equal(res.status, 401);
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: onebotBody, token: 'bot-secret-token' });
    assert.equal(res.status, 401);
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: onebotBody, token: 'hook-secret-token' });
    assert.equal(res.status, 200);
    assert.equal(res.json.handled, true);
    assert.ok(res.json.reply.includes('【RoboMonitor · 帮助】'));
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server API：同步 push/pull 与打印机 ingest（HTTP 层校验、分页、脱敏）', async () => {
  const ctx = await startServer();
  const token = 'srv-secret-token';
  try {
    // 空 records 推送
    let res = await httpJson(ctx.base, 'POST', '/api/sync/push', { token, body: { clientId: 'dev-a', records: [] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.results, []);
    assert.equal(res.json.cursor, 0);
    assert.match(res.json.serverId, /^srv-/);

    // 推入混合记录：合法 / 幂等 / 旧版本 / 非法
    const T1 = '2026-12-20T06:00:00.000Z';
    res = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token,
      body: {
        clientId: 'dev-a',
        records: [
          { collection: 'vehicles', id: 'veh-1', data: { name: '英雄' }, updatedAt: T1, deleted: false },
          { collection: 'tasks', id: 't-1', data: { title: '任务 1' }, updatedAt: T1, deleted: false },
          { collection: 'nope', id: 'x', data: {}, updatedAt: T1, deleted: false },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.results.map((r) => r.accepted), [true, true, false]);
    assert.equal(typeof res.json.results[2].error, 'string');
    assert.equal(res.json.cursor, 2);

    // 较旧版本被拒并返回权威记录
    res = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token,
      body: { records: [{ collection: 'vehicles', id: 'veh-1', data: { name: '旧英雄' }, updatedAt: '2026-12-19T00:00:00.000Z', deleted: false }] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.results[0].accepted, false);
    assert.equal(res.json.results[0].record.data.name, '英雄');
    assert.equal(res.json.results[0].record.rev, 1);

    // 删除（tombstone）
    res = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token,
      body: { records: [{ collection: 'tasks', id: 't-1', data: {}, updatedAt: '2026-12-20T06:00:01.000Z', deleted: true }] },
    });
    assert.equal(res.json.results[0].accepted, true);
    assert.equal(res.json.results[0].record.deleted, true);
    assert.equal(res.json.cursor, 3);

    // 拉取：含 tombstone，分页
    res = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0&limit=1', { token });
    assert.equal(res.status, 200);
    assert.equal(res.json.records.length, 1);
    assert.equal(res.json.records[0].id, 'veh-1');
    assert.equal(res.json.hasMore, true);
    assert.equal(res.json.cursor, 1);
    assert.equal(res.json.latest, 3);
    res = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=1&limit=10', { token });
    assert.deepEqual(res.json.records.map((r) => r.id), ['t-1']);
    assert.equal(res.json.records[0].deleted, true);
    assert.deepEqual(res.json.records[0].data, {});
    assert.equal(res.json.hasMore, false);
    assert.equal(res.json.cursor, 3);
    assert.deepEqual(Object.keys(res.json.records[0]).sort(), ['collection', 'data', 'deleted', 'id', 'rev', 'updatedAt']);

    // 参数/顶层校验
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/pull?since=abc', { token })).status, 400);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/pull?limit=0', { token })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/sync/push', { token, body: [] })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/sync/push', { token, body: { records: 'x' } })).status, 400);
    const tooMany = { records: Array.from({ length: 501 }, (_, i) => ({ collection: 'tasks', id: `t-${i}`, data: {}, updatedAt: T1, deleted: false })) };
    let r = await httpJson(ctx.base, 'POST', '/api/sync/push', { token, body: tooMany });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /500/);
    // 非法 JSON
    let raw = await rawRequest(ctx.app.port, {
      method: 'POST',
      path: '/api/sync/push',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{bad',
    });
    assert.equal(raw.status, 400);
    assert.equal(JSON.parse(raw.text).ok, false);

    // 打印机 ingest（HTTP）：丢弃 ip / access_code / app_secret
    res = await httpJson(ctx.base, 'POST', '/api/printers/ingest', {
      token,
      body: {
        printers: [
          {
            id: 'prt-x1c',
            name: 'X1C-一号机',
            model: 'X1C',
            serialPrefix: '00M',
            connected: true,
            state: 'printing',
            stateLabel: '打印中',
            taskName: '任务',
            percentage: 42,
            remainingMinutes: 63,
            issues: [],
            lastSeen: '2026-12-20T06:00:00.000Z',
            source: 'bambu-mqtt',
            ip: '192.0.2.55',
            access_code: 'SECRET-CODE',
            app_secret: 'SECRET-APP',
          },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.ingested, 1);
    assert.equal(res.json.updated, 1);
    assert.equal(res.json.ids[0], 'prt-x1c');
    const pulled = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=3&limit=100', { token });
    const printerRec = pulled.json.records.find((x) => x.collection === 'printers');
    assert.ok(printerRec);
    assert.equal(printerRec.data.name, 'X1C-一号机');
    assert.equal(printerRec.data.state, 'printing');
    assert.equal(printerRec.data.stateLabel, '打印中');
    assert.equal('ip' in printerRec.data, false);
    assert.equal('access_code' in printerRec.data, false);
    assert.equal('app_secret' in printerRec.data, false);
    assert.equal(JSON.stringify(pulled.json).includes('SECRET-CODE'), false);
    assert.equal(JSON.stringify(pulled.json).includes('192.0.2.55'), false);

    // ingest 参数校验
    assert.equal((await httpJson(ctx.base, 'POST', '/api/printers/ingest', { token, body: [] })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/printers/ingest', { token, body: { printers: 'x' } })).status, 400);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server API：备份创建/列表/下载需鉴权，备份可独立打开且含 serverId，防穿越', async () => {
  const ctx = await startServer();
  const token = 'srv-secret-token';
  try {
    // 推入一条数据后备份
    await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token,
      body: { records: [{ collection: 'vehicles', id: 'veh-1', data: { name: '英雄' }, updatedAt: '2026-12-20T06:00:00.000Z', deleted: false }] },
    });
    let res = await httpJson(ctx.base, 'POST', '/api/backup', { token, body: {} });
    assert.equal(res.status, 200);
    const backup = res.json.backup;
    assert.match(backup.file, /^rmmonitor-\d{8}-\d{6}\.sqlite$/);
    assert.ok(backup.bytes > 0);
    const backupPath = path.join(ctx.dir, 'data', 'backups', backup.file);
    assert.ok(existsSync(backupPath));
    const content = readFileSync(backupPath);
    assert.equal(content.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
    // 备份含 meta server_id 与业务数据（恢复后 serverId/rev 自洽）
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(backupPath);
    try {
      const serverIdRow = db.prepare("SELECT value FROM meta WHERE key = 'server_id'").get();
      assert.equal(JSON.parse(serverIdRow.value), ctx.app.store.getServerId());
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM records').get().c), 1);
      assert.equal(db.prepare('SELECT rev FROM records WHERE id = ?').get('veh-1').rev, 1);
    } finally {
      db.close();
    }

    // 列表与下载
    res = await httpJson(ctx.base, 'GET', '/api/backups', { token });
    assert.equal(res.json.backups.length, 1);
    const download = await rawRequest(ctx.app.port, { path: `/api/backups/${backup.file}`, headers: { Authorization: `Bearer ${token}` } });
    assert.equal(download.status, 200);
    assert.match(String(download.headers['content-disposition']), /attachment; filename="rmmonitor-/);
    assert.equal(download.body.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
    // 无令牌下载 → 401
    const noAuth = await rawRequest(ctx.app.port, { path: `/api/backups/${backup.file}` });
    assert.equal(noAuth.status, 401);
    // 穿越 → 404（带令牌）
    for (const bad of ['/api/backups/..%2F..%2Fpackage.json', '/api/backups/..%2Frmmonitor.sqlite', '/api/backups/evil.sqlite']) {
      const r = await rawRequest(ctx.app.port, { path: bad, headers: { Authorization: `Bearer ${token}` } });
      assert.equal(r.status, 404, bad);
    }
    // health 反映最近备份时间
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.json.backupLastAt, backup.createdAt);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server API：bot 接口（空数据不崩溃；OneBot 发送走注入 fetch 且不泄露令牌）', async () => {
  const sent = [];
  const ctx = await startServer(
    { RM_ONEBOT_API_URL: 'http://onebot.invalid', RM_ONEBOT_TOKEN: 'onebot-api-secret' },
    {
      fetchImpl: async (url, init) => {
        sent.push({ url, init, body: JSON.parse(init.body) });
        return { ok: true, status: 200 };
      },
    },
  );
  try {
    // 空数据 query
    for (const [text, intent] of [['/rm 打印', 'printers'], ['/rm 财务', 'finance'], ['/rm 车辆', 'vehicles'], ['/rm 进度', 'progress'], ['', 'help'], ['/rm 赞助', 'sponsors']]) {
      const res = await httpJson(ctx.base, 'POST', '/api/bot/query', { token: 'bot-secret-token', body: { text } });
      assert.equal(res.status, 200);
      assert.equal(res.json.intent, intent);
      assert.ok(res.json.reply.length > 0 && res.json.reply.length <= 1800);
      assert.equal(res.json.reply.includes('undefined'), false);
      assert.equal(res.json.reply.includes('NaN'), false);
      assert.equal(res.json.reply.includes('**'), false);
    }

    // OneBot 群聊 @ → 发送 send_group_msg，带 OneBot API 令牌
    const res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      token: 'hook-secret-token',
      body: {
        post_type: 'message',
        message_type: 'group',
        self_id: 999,
        group_id: 24680,
        user_id: 13579,
        raw_message: '[CQ:at,qq=999] /rm 赞助',
        message: [{ type: 'at', data: { qq: '999' } }, { type: 'text', data: { text: ' /rm 赞助' } }],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.handled, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'http://onebot.invalid/send_group_msg');
    assert.equal(sent[0].init.headers.Authorization, 'Bearer onebot-api-secret');
    assert.equal(sent[0].body.group_id, 24680);
    assert.equal(sent[0].body.message, res.json.reply);
    // 群聊未触发 → 不发送
    const res2 = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      token: 'hook-secret-token',
      body: { post_type: 'message', message_type: 'group', self_id: 999, group_id: 24680, user_id: 1, raw_message: '你好' },
    });
    assert.deepEqual(res2.json, { ok: true, handled: false });
    assert.equal(sent.length, 1);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server API：未配置 RM_SYNC_TOKEN 时启动警告、接口不鉴权；webhook 回退链正确', async () => {
  const logger = memoryLogger();
  const ctx = await startServer({ RM_SYNC_TOKEN: '', RM_BOT_TOKEN: '', RM_ONEBOT_WEBHOOK_TOKEN: '', RM_ONEBOT_API_URL: '' }, { logger });
  try {
    // 启动日志包含警告（且不包含任何令牌）
    const logText = logger.lines.join('\n');
    assert.ok(logger.lines.some((l) => l.includes('[WARN]') && l.includes('RM_SYNC_TOKEN 未配置')), logText);
    assert.ok(logText.includes('[INFO]') && logText.includes('server'));
    assert.equal(logText.includes('srv-secret-token'), false);

    // 未配置令牌 → 不要求鉴权
    assert.equal((await httpJson(ctx.base, 'GET', '/api/backups')).status, 200);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/backup', { body: {} })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0')).status, 200);
    const res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' } });
    assert.equal(res.status, 200);
    const onebot = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      body: { post_type: 'message', message_type: 'private', self_id: 1, user_id: 2, raw_message: '/rm 进度' },
    });
    assert.equal(onebot.status, 200);
    assert.equal(onebot.json.handled, true);
    const root = await httpJson(ctx.base, 'GET', '/');
    assert.equal(root.json.auth.required, false);
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.json.syncConfigured, false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }

  // 只设置 RM_SYNC_TOKEN：bot/query 与 webhook 回退到同步令牌
  const ctx2 = await startServer({ RM_SYNC_TOKEN: 'only-sync-token', RM_BOT_TOKEN: '', RM_ONEBOT_WEBHOOK_TOKEN: '', RM_ONEBOT_API_URL: '' });
  try {
    let res = await httpJson(ctx2.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' } });
    assert.equal(res.status, 401);
    res = await httpJson(ctx2.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度' }, token: 'only-sync-token' });
    assert.equal(res.status, 200);
    res = await httpJson(ctx2.base, 'POST', '/api/bot/onebot', {
      body: { post_type: 'message', message_type: 'private', self_id: 1, user_id: 2, raw_message: '/rm 进度' },
    });
    assert.equal(res.status, 401);
    res = await httpJson(ctx2.base, 'POST', '/api/bot/onebot', {
      token: 'only-sync-token',
      body: { post_type: 'message', message_type: 'private', self_id: 1, user_id: 2, raw_message: '/rm 进度' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.handled, true);
  } finally {
    await ctx2.app.close();
    cleanDir(ctx2.dir);
  }
});

test('server API：导出与本地设置接口在 server 模式下不可用；集合白名单常量一致', async () => {
  const ctx = await startServer();
  try {
    assert.equal(COLLECTIONS.length, 12);
    const res = await httpJson(ctx.base, 'GET', '/api/export', { token: 'srv-secret-token' });
    assert.equal(res.status, 404);
    // 即便带令牌，server 的未知 /api 也返回 JSON
    assert.equal(res.json.ok, false);
    assert.match(res.headers.get('content-type'), /application\/json/);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
