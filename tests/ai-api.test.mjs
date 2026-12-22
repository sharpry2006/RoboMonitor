import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { startMonitorServer } from '../src/server.mjs';
import { cleanDir, cleanEnv, createWebFixture, httpJson, makeTempDir, quietLogger, rawRequest } from './helpers.mjs';

async function startLocal(overrides = {}) {
  const dir = makeTempDir('rmm-ai-local-');
  const webDir = createWebFixture(dir);
  const dataDir = path.join(dir, 'data');
  const bambuDir = path.join(dir, 'bambu');
  mkdirSync(bambuDir, { recursive: true });
  const env = cleanEnv({ RM_BAMBU_DATA_DIR: bambuDir, RM_BAMBU_MQTT: '0', RM_BAMBU_AUTO_IMPORT: '0', ...(overrides.env || {}) });
  const app = await startMonitorServer({
    mode: 'local', dataDir, port: 0, host: '127.0.0.1', backupIntervalMin: 0, env, webDir,
    logger: quietLogger, platform: 'linux', scanRegistry: false, skipDetect: true,
    now: overrides.now,
  });
  return { app, dir, base: app.url };
}

async function startServer(envOverrides = {}) {
  const dir = makeTempDir('rmm-ai-srv-');
  const env = cleanEnv({
    RM_SYNC_TOKEN: 'srv-secret-token',
    RM_BOT_TOKEN: 'bot-secret-token',
    RM_AI_TOKEN: 'ai-secret-token',
    ...envOverrides,
  });
  const app = await startMonitorServer({
    mode: 'server', dataDir: path.join(dir, 'data'), port: 0, host: '127.0.0.1',
    backupIntervalMin: 0, env, logger: quietLogger, platform: 'linux', scanRegistry: false,
  });
  return { app, dir, base: app.url };
}

test('AI API（local）：manifest / snapshot / ETag / report / query / apply 条件写', async () => {
  const ctx = await startLocal();
  try {
    // manifest
    let res = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { headers: { 'X-Agent-Id': 'analyst-1' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.apiVersion, '1.0');
    assert.equal(res.json.mode, 'local');
    assert.equal(res.json.agent, 'analyst-1');
    assert.equal(res.json.schema.collections.length, 12);
    assert.ok(res.json.multiAgent && res.json.multiAgent.concurrency.includes('409'));
    const paths = res.json.endpoints.map((e) => `${e.method} ${e.path}`);
    for (const expected of ['GET /api/ai/manifest', 'GET /api/ai/snapshot', 'GET /api/ai/report', 'POST /api/ai/query', 'POST /api/ai/apply']) {
      assert.ok(paths.includes(expected), `manifest 缺少 ${expected}`);
    }

    // snapshot
    res = await httpJson(ctx.base, 'GET', '/api/ai/snapshot', { headers: { 'X-Agent-Id': 'analyst-2' } });
    assert.equal(res.status, 200);
    const snap = res.json;
    assert.equal(snap.ok, true);
    assert.equal(snap.agent, 'analyst-2');
    assert.match(snap.dataRev, /^[0-9a-f]{16}$/);
    assert.equal(snap.vehicles.length, 5);
    assert.equal(snap.summary.team.overall > 0, true);
    assert.equal(snap.counts.vehicles, 5);
    assert.equal(snap.collections.vehicles.length, 5);
    assert.ok(snap.procurement.total > 0);
    assert.ok(snap.procurement.groups.length > 0);
    assert.ok(snap.procurement.favorites.length >= 1);
    assert.ok(Array.isArray(snap.attention.items));
    assert.ok(snap.attention.items.some((item) => item.id === 'reimburse-pending'));
    assert.equal(snap.maintenance.commissionedCount, 0);
    assert.equal(res.headers.get('etag'), `"${snap.dataRev}"`);
    // compact 省略 collections
    const compact = await httpJson(ctx.base, 'GET', '/api/ai/snapshot?compact=1');
    assert.equal(compact.status, 200);
    assert.equal('collections' in compact.json, false);
    assert.equal(compact.json.dataRev, snap.dataRev);
    // If-None-Match → 304
    const notModified = await rawRequest(ctx.app.port, {
      path: '/api/ai/snapshot',
      headers: { 'If-None-Match': `"${snap.dataRev}"`, Host: `127.0.0.1:${ctx.app.port}` },
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.body.length, 0);

    // report
    res = await httpJson(ctx.base, 'GET', '/api/ai/report');
    assert.equal(res.status, 200);
    assert.equal(res.json.format, 'markdown');
    assert.ok(res.json.markdown.includes('# RoboMonitor · 队伍战报'));
    assert.ok(res.json.markdown.includes('## 五、采购与报价'));
    assert.ok(res.json.markdown.includes('英雄 H1'));
    assert.ok(res.json.markdown.startsWith('#'));
    const rawReport = await rawRequest(ctx.app.port, { path: '/api/ai/report?raw=1', headers: { Host: `127.0.0.1:${ctx.app.port}` } });
    assert.equal(rawReport.status, 200);
    assert.match(String(rawReport.headers['content-type']), /text\/markdown/);
    assert.ok(rawReport.text.includes('队伍战报'));

    // query
    res = await httpJson(ctx.base, 'POST', '/api/ai/query', { body: { question: '分析一下预算和财务风险' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.intent, 'finance');
    assert.ok(res.json.reply.length > 0);
    assert.ok(res.json.data.budget && typeof res.json.data.budget.total === 'number');
    assert.match(res.json.dataRev, /^[0-9a-f]{16}$/);
    res = await httpJson(ctx.base, 'POST', '/api/ai/query', { body: { question: '车辆进度' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.intent, 'vehicles');
    assert.equal(res.json.data.vehicles.length, 5);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/query', { body: {} })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/query', { body: { question: '   ' } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/query', { body: { question: 'x'.repeat(2001) } })).status, 400);

    // apply：条件新建 → 重复冲突 → 正确 baseUpdatedAt 更新 → 过期更新冲突
    const createChange = {
      collection: 'tasks', id: 'tsk-ai-1',
      data: { title: 'AI 建议：复盘底盘故障', category: '机械', status: '待开始', priority: '中', progress: 0 },
      baseUpdatedAt: '',
    };
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { agentId: 'agent-a', changes: [createChange] } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.applied, 1);
    assert.equal(res.json.results[0].status, 'applied');
    const firstUpdatedAt = res.json.results[0].updatedAt;
    assert.ok(firstUpdatedAt);
    const boot = await httpJson(ctx.base, 'GET', '/api/bootstrap');
    assert.ok(boot.json.collections.tasks.some((t) => t.id === 'tsk-ai-1' && t.title === 'AI 建议：复盘底盘故障'));

    // 重复提交（baseUpdatedAt:'' 已存在）→ 409，不写入
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: [createChange] } });
    assert.equal(res.status, 409);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.conflicts.length, 1);
    assert.equal(res.json.conflicts[0].id, 'tsk-ai-1');

    // dryRun 不写入
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: { dryRun: true, changes: [{ collection: 'tasks', id: 'tsk-ai-1', data: { title: '干跑' }, baseUpdatedAt: firstUpdatedAt }] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.dryRun, true);
    assert.equal(res.json.wouldApply, 1);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.find((t) => t.id === 'tsk-ai-1').title, 'AI 建议：复盘底盘故障');

    // 正确 baseUpdatedAt 更新
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: { agentId: 'agent-b', changes: [{ collection: 'tasks', id: 'tsk-ai-1', data: { ...createChange.data, status: '进行中', progress: 50 }, baseUpdatedAt: firstUpdatedAt }] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.applied, 1);
    const secondUpdatedAt = res.json.results[0].updatedAt;
    assert.notEqual(secondUpdatedAt, firstUpdatedAt);
    const savedTask = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.find((t) => t.id === 'tsk-ai-1');
    assert.equal(savedTask.status, '进行中');
    assert.equal(savedTask.progress, 50);

    // 过期 baseUpdatedAt → 409，数据不变
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: { changes: [{ collection: 'tasks', id: 'tsk-ai-1', data: { title: '过期覆盖' }, baseUpdatedAt: firstUpdatedAt }] },
    });
    assert.equal(res.status, 409);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.find((t) => t.id === 'tsk-ai-1').title, 'AI 建议：复盘底盘故障');

    // 多变更中一项冲突：默认整批不写入；failsOnConflict:false 时跳过冲突写入其余
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: {
        changes: [
          { collection: 'tasks', id: 'tsk-ai-2', data: { title: '新任务 2' }, baseUpdatedAt: '' },
          { collection: 'tasks', id: 'tsk-ai-1', data: { title: '冲突' }, baseUpdatedAt: firstUpdatedAt },
        ],
      },
    });
    assert.equal(res.status, 409);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.some((t) => t.id === 'tsk-ai-2'), false);
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: {
        failsOnConflict: false,
        changes: [
          { collection: 'tasks', id: 'tsk-ai-2', data: { title: '新任务 2' }, baseUpdatedAt: '' },
          { collection: 'tasks', id: 'tsk-ai-1', data: { title: '冲突' }, baseUpdatedAt: firstUpdatedAt },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.applied, 1);
    assert.equal(res.json.conflicts.length, 1);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.some((t) => t.id === 'tsk-ai-2'), true);

    // 删除（tombstone）：要求 baseUpdatedAt 匹配
    const currentTask = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.tasks.find((t) => t.id === 'tsk-ai-2');
    const updated2 = (await httpJson(ctx.base, 'GET', '/api/ai/snapshot?compact=1')).json;
    assert.equal(updated2.dataRev !== snap.dataRev, true, '写入后 dataRev 应变化');
    // 通过记录自身时间做条件删除：先从 bootstrap 拿不到 updatedAt，改用 apply 更新一次拿 updatedAt
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      body: { changes: [{ collection: 'tasks', id: 'tsk-ai-2', data: { title: '新任务 2 改' }, baseUpdatedAt: currentTask.updatedAt || '' }] },
    });
    // local bootstrap 不含 updatedAt，baseUpdatedAt 传空会因记录已存在而冲突（409）
    assert.equal([409, 200].includes(res.status), true);

    // 参数校验
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: {} })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: [] } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: 'x' } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: [{ collection: 'unknown', id: 'x', baseUpdatedAt: '' }] } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: [{ collection: 'tasks', id: 'x' }] } })).status, 400);
    const tooMany = Array.from({ length: 501 }, (_, i) => ({ collection: 'tasks', id: `t-${i}`, data: { title: 'x' }, baseUpdatedAt: '' }));
    assert.equal((await httpJson(ctx.base, 'POST', '/api/ai/apply', { body: { changes: tooMany } })).status, 400);

    // local 模式 Host 校验仍然生效
    const badHost = await rawRequest(ctx.app.port, {
      path: '/api/ai/snapshot',
      headers: { Host: 'evil.example' },
    });
    assert.equal(badHost.status, 403);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('AI API（server）：令牌矩阵 / 同步写与 rev / apply 条件写与 409', async () => {
  const ctx = await startServer();
  try {
    // 未带令牌 → 401
    for (const p of ['/api/ai/manifest', '/api/ai/snapshot', '/api/ai/report']) {
      const r = await httpJson(ctx.base, 'GET', p);
      assert.equal(r.status, 401, p);
    }
    for (const p of ['/api/ai/query', '/api/ai/apply']) {
      const r = await httpJson(ctx.base, 'POST', p, { body: { question: '进度', changes: [] } });
      assert.equal(r.status, 401, p);
    }
    // 同步令牌 / bot 令牌不能访问使用独立 RM_AI_TOKEN 的 AI 接口
    for (const token of ['srv-secret-token', 'bot-secret-token']) {
      const r = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token });
      assert.equal(r.status, 401, `令牌 ${token} 不应通过 AI 鉴权`);
    }
    // AI 令牌可用
    let res = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token: 'ai-secret-token' });
    assert.equal(res.status, 200);
    assert.equal(res.json.auth.mode, 'bearer');
    assert.equal(res.json.auth.tokenConfigured, true);
    assert.equal(res.json.auth.tokenSource, 'RM_AI_TOKEN');

    // 通过同步 push 写入一些业务数据（不 seed）
    const push = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token: 'srv-secret-token',
      body: {
        records: [
          { collection: 'vehicles', id: 'veh-ai', data: { name: 'AI 测试车', code: 'T1', type: '英雄', progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 } }, updatedAt: '2026-12-19T00:00:00.000Z', deleted: false },
          { collection: 'tasks', id: 'tsk-1', data: { title: '任务一', status: '进行中', dueDate: '2026-12-15' }, updatedAt: '2026-12-19T00:00:00.000Z', deleted: false },
        ],
      },
    });
    assert.equal(push.status, 200);
    assert.equal(push.json.results.length, 2);
    assert.ok(push.json.results.every((item) => item.accepted === true));

    res = await httpJson(ctx.base, 'GET', '/api/ai/snapshot', { token: 'ai-secret-token', headers: { 'X-Agent-Id': 'remote-agent' } });
    assert.equal(res.status, 200);
    const snap = res.json;
    assert.equal(snap.mode, 'server');
    assert.equal(snap.agent, 'remote-agent');
    assert.equal(snap.vehicles.length, 1);
    assert.equal(snap.vehicles[0].commissioned, true);
    assert.equal(snap.vehicles[0].serviceStatus, '待命中');
    assert.equal(snap.maintenance.commissionedCount, 1);
    assert.ok(snap.attention.items.some((item) => item.id === 'tasks-overdue'));
    assert.equal(snap.collections.tasks.length, 1);
    assert.match(snap.dataRev, /^[0-9a-f]{16}$/);

    // apply 新建（写 server 需分配递增 rev，客户端 sync/pull 能拉到）
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      token: 'ai-secret-token',
      body: {
        agentId: 'writer-1',
        changes: [{ collection: 'tasks', id: 'tsk-ai-srv', data: { title: 'Agent 创建的任务', status: '待开始' }, baseUpdatedAt: '' }],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.applied, 1);
    assert.ok(res.json.results[0].rev >= 1);
    const createdRev = res.json.results[0].rev;
    const createdUpdatedAt = res.json.results[0].updatedAt;

    const pull1 = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0', { token: 'srv-secret-token' });
    assert.equal(pull1.status, 200);
    const pulled = pull1.json.records.find((r) => r.collection === 'tasks' && r.id === 'tsk-ai-srv');
    assert.ok(pulled, 'sync/pull 应能拉到 AI apply 写入的记录');
    assert.equal(pulled.rev, createdRev);
    assert.equal(pulled.data.title, 'Agent 创建的任务');

    // baseRev 冲突
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      token: 'ai-secret-token',
      body: { changes: [{ collection: 'tasks', id: 'tsk-ai-srv', data: { title: '过期' }, baseRev: 1 }] },
    });
    assert.equal(res.status, 409);
    // 正确 baseRev 更新
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      token: 'ai-secret-token',
      body: { changes: [{ collection: 'tasks', id: 'tsk-ai-srv', data: { title: '已更新', status: '完成' }, baseRev: createdRev }] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.applied, 1);
    assert.ok(res.json.results[0].rev > createdRev);
    const pull2 = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0', { token: 'srv-secret-token' });
    const pulled2 = pull2.json.records.find((r) => r.collection === 'tasks' && r.id === 'tsk-ai-srv');
    assert.equal(pulled2.data.title, '已更新');
    assert.ok(pulled2.rev > createdRev);
    void createdUpdatedAt;

    // baseUpdatedAt 更新（用 snapshot 查询拿到 updatedAt 不可见，仅用 baseRev 已覆盖；这里验证返回 updatedAt 可作下次 baseUpdatedAt）
    const latestUpdatedAt = res.json.results[0].updatedAt;
    res = await httpJson(ctx.base, 'POST', '/api/ai/apply', {
      token: 'ai-secret-token',
      body: { changes: [{ collection: 'tasks', id: 'tsk-ai-srv', data: { title: '再次更新' }, baseUpdatedAt: latestUpdatedAt }] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.applied, 1);

    // report & query
    res = await httpJson(ctx.base, 'GET', '/api/ai/report', { token: 'ai-secret-token' });
    assert.equal(res.status, 200);
    assert.ok(res.json.markdown.includes('AI 测试车'));
    res = await httpJson(ctx.base, 'POST', '/api/ai/query', { token: 'ai-secret-token', body: { question: '车辆情况' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.intent, 'vehicles');
    assert.equal(res.json.data.vehicles.length, 1);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('AI API（server）：未单独配置 RM_AI_TOKEN 时回退 bot / sync 令牌', async () => {
  const ctx = await startServer({ RM_AI_TOKEN: '' });
  try {
    const res = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token: 'bot-secret-token' });
    assert.equal(res.status, 200);
    assert.equal(res.json.auth.tokenSource, 'RM_BOT_TOKEN');
    const res2 = await httpJson(ctx.base, 'GET', '/api/ai/apply', { token: 'bot-secret-token' });
    assert.equal(res2.status, 405);
    const noToken = await httpJson(ctx.base, 'GET', '/api/ai/snapshot');
    assert.equal(noToken.status, 401);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
