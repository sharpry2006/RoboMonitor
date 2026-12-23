import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { startMonitorServer } from '../src/server.mjs';
import { COLLECTIONS } from '../src/util.mjs';
import { cleanDir, cleanEnv, createWebFixture, httpJson, makeTempDir, memoryLogger, quietLogger, rawRequest } from './helpers.mjs';

const SAMPLE_CSV =
  '机器名称,任务名称,开始时间,完成时间,结果\n' +
  'X1C-一号机,B25050807王子昕-1h57m-58g,2026-10-19 12:27,2026-10-19 13:13,完成\n' +
  'X1C-二号机,小船 3D Benchy,2026-10-19 14:13,,打印中\n';

async function startLocal(overrides = {}) {
  const dir = overrides.dir || makeTempDir('rmm-api-');
  const webDir = overrides.webDir || createWebFixture(dir);
  const dataDir = path.join(dir, 'data');
  const bambuDir = overrides.bambuDir || path.join(dir, 'bambu');
  mkdirSync(bambuDir, { recursive: true });
  const env = cleanEnv({
    RM_BAMBU_DATA_DIR: bambuDir,
    RM_BAMBU_MQTT: '0',
    RM_BAMBU_AUTO_IMPORT: '1',
    ...(overrides.env || {}),
  });
  const app = await startMonitorServer({
    mode: 'local',
    dataDir,
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: overrides.backupIntervalMin ?? 0,
    backupKeep: overrides.backupKeep,
    env,
    webDir,
    logger: overrides.logger || quietLogger,
    launcher: overrides.launcher,
    fetchImpl: overrides.fetchImpl,
    platform: overrides.platform || 'linux',
    scanRegistry: false,
    skipDetect: overrides.skipDetect,
    printerOptions: overrides.printerOptions,
    now: overrides.now,
  });
  return { app, dir, webDir, dataDir, bambuDir, env, base: app.url };
}

function rawSocketHttp(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(requestText));
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const [head, ...rest] = raw.split('\r\n\r\n');
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(head);
      resolve({ status: match ? Number(match[1]) : 0, text: rest.join('\r\n\r\n'), raw });
    });
    socket.on('error', reject);
  });
}

test('local API：health 与 bootstrap 结构、种子数据、默认设置与能力声明', async () => {
  const ctx = await startLocal({ env: { RM_SYNC_TOKEN: 'local-secret-token' } });
  try {
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.mode, 'local');
    assert.equal(health.json.version, '1.0.0');
    assert.equal(health.json.syncConfigured, false);
    assert.equal(health.json.backupLastAt, null);
    assert.equal(typeof health.json.uptimeSec, 'number');
    assert.match(health.json.time, /^\d{4}-\d{2}-\d{2}T/);

    const res = await httpJson(ctx.base, 'GET', '/api/bootstrap');
    assert.equal(res.status, 200);
    const boot = res.json;
    assert.equal(boot.ok, true);
    assert.equal(boot.mode, 'local');
    assert.equal(boot.version, '1.0.0');
    assert.match(boot.now, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(Object.keys(boot.collections).sort(), [...COLLECTIONS].sort());
    assert.equal(boot.collections.settings.length, 1);
    assert.equal(boot.collections.vehicles.length, 5);
    assert.equal(boot.collections.tasks.length, 20);
    assert.equal(boot.collections.members.length, 9);
    assert.equal(boot.collections.budgets.length, 7);
    assert.equal(boot.collections.transactions.length, 14);
    assert.equal(boot.collections.reimbursements.length, 6);
    assert.equal(boot.collections.projects.length, 5);
    assert.equal(boot.collections.manufacturers.length, 5);
    assert.equal(boot.collections.sponsors.length, 5);
    assert.deepEqual(boot.collections.printJobs, []);
    assert.deepEqual(boot.collections.printers, []);
    assert.equal(boot.collections.settings[0].teamName, '示例战队');
    assert.deepEqual(boot.collections.vehicles.map((v) => v.id), ['veh-hero', 'veh-infantry', 'veh-sentry', 'veh-engineer', 'veh-air']);
    // 种子记录不含 updatedAt 等内部字段
    assert.equal('updatedAt' in boot.collections.vehicles[0], false);
    assert.equal('dirty' in boot.collections.vehicles[0], false);

    // 本地设置：默认值 + env 覆盖（bambuDataDir 指向临时目录，mqtt 关闭）
    assert.equal(boot.localSettings.theme, 'system');
    assert.equal(boot.localSettings.syncServerUrl, '');
    assert.equal(boot.localSettings.syncToken, 'local-secret-token', 'local 模式 bootstrap 可返回本地令牌（仅本机）');
    assert.equal(boot.localSettings.syncIntervalSec, 20);
    assert.equal(boot.localSettings.autoSync, true);
    assert.equal(boot.localSettings.forumUrl, 'https://bbs.robomaster.com');
    assert.equal(boot.localSettings.bambuDataDir, ctx.bambuDir);
    assert.equal(boot.localSettings.bambuAutoImport, true);
    assert.equal(boot.localSettings.bambuMqttEnabled, false);
    assert.deepEqual(boot.capabilities, { ui: true, launch: true, printers: true, sync: true, backup: true });

    // status
    assert.deepEqual(boot.status.sync, {
      configured: false,
      enabled: true,
      running: false,
      lastSyncAt: null,
      lastOk: null,
      lastError: null,
      pushed: 0,
      pulled: 0,
      pending: 77,
      peers: [],
      conflictCount: 0,
    });
    assert.deepEqual(boot.status.launch, {
      solidworks: { found: false, path: '', source: 'missing' },
      bambustudio: { found: false, path: '', source: 'missing' },
    });
    assert.equal(boot.status.printers.dataDir, ctx.bambuDir);
    assert.equal(boot.status.printers.csvExists, false);
    assert.equal(boot.status.printers.configExists, false);
    assert.equal(boot.status.printers.mqttEnabled, false);
    assert.equal(boot.status.printers.csvImportedAt, null);
    assert.equal(boot.status.printers.lastError, null);
    assert.equal(boot.status.backups.dir, path.join(ctx.dataDir, 'backups'));
    assert.deepEqual(boot.status.backups.latest, []);
    assert.deepEqual(boot.status.bot, { queryEnabled: true, onebot: false });
    // 本地接口不需要鉴权：带/不带令牌都可用
    const noAuth = await httpJson(ctx.base, 'GET', '/api/records/vehicles/veh-hero');
    assert.equal(noAuth.status, 405);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：records PUT/DELETE、标脏、tombstone、校验与错误响应', async () => {
  const ctx = await startLocal();
  try {
    // PUT 新记录（无 id）→ record 为纯数据对象（含 id），另附 updatedAt/rev
    let res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-new', {
      body: { name: '新车', code: '09', type: '自定义', blueprint: 'generic', status: '设计中', ownerId: 'mem-chen', order: 9, progress: { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.record.id, 'veh-new');
    assert.equal(res.json.record.name, '新车');
    assert.match(res.json.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(res.json.deleted, false);
    assert.equal(res.json.rev, 0);

    // bootstrap 中出现，pending 增加
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.vehicles.some((v) => v.id === 'veh-new'), true);
    assert.equal(boot.status.sync.pending, 78);

    // PUT 已有记录（body 带相同 id）
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-hero', { body: { id: 'veh-hero', name: '英雄 H1 改', progress: { mechanical: 90, electrical: 80, algorithm: 70, hardware: 80 } } });
    assert.equal(res.status, 200);
    assert.equal(res.json.record.id, 'veh-hero');
    assert.equal(res.json.record.name, '英雄 H1 改');

    // 更新 settings/team
    res = await httpJson(ctx.base, 'PUT', '/api/records/settings/team', { body: { teamName: 'RM 新队名', season: '2027 赛季', operationsProgress: 66, goal: '区域赛 · 四强', motto: '' } });
    assert.equal(res.status, 200);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.settings[0].teamName, 'RM 新队名');
    assert.equal(boot.collections.settings[0].operationsProgress, 66);

    // 校验：id 不一致 / 未知集合 / 非对象 / 空 id / 超长 id
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-x', { body: { id: 'other', name: 'x' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
    assert.ok(res.json.error.length > 0);
    res = await httpJson(ctx.base, 'PUT', '/api/records/unknown/x', { body: {} });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-arr', { body: [1, 2] });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'PUT', `/api/records/vehicles/${encodeURIComponent('a'.repeat(201))}`, { body: { name: 'x' } });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'PUT', `/api/records/vehicles/${encodeURIComponent('   ')}`, { body: { name: 'x' } });
    assert.equal(res.status, 400);
    // 非法 JSON
    let raw = await rawRequest(ctx.app.port, {
      method: 'PUT',
      path: '/api/records/vehicles/veh-badjson',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(raw.status, 400);
    assert.equal(JSON.parse(raw.text).ok, false);

    // 请求体上限 4MB → 413
    const huge = Buffer.alloc(4 * 1024 * 1024 + 1024, 0x20);
    raw = await rawRequest(ctx.app.port, {
      method: 'PUT',
      path: '/api/records/vehicles/veh-huge',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(huge.length) },
      body: huge,
    });
    assert.equal(raw.status, 413);
    assert.equal(JSON.parse(raw.text).ok, false);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).json.collections.vehicles.some((v) => v.id === 'veh-huge'), false);

    // DELETE → 逻辑删除（tombstone），bootstrap 不返回；重复删除幂等
    res = await httpJson(ctx.base, 'DELETE', '/api/records/vehicles/veh-new');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true });
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.vehicles.some((v) => v.id === 'veh-new'), false);
    const tombRow = ctx.app.store.getRow('vehicles', 'veh-new');
    assert.equal(tombRow.deleted, true);
    assert.equal(tombRow.dirty, true);
    assert.deepEqual(tombRow.data, {});
    res = await httpJson(ctx.base, 'DELETE', '/api/records/vehicles/veh-new');
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'DELETE', '/api/records/unknown/veh-new');
    assert.equal(res.status, 400);
    // 删除后可重新创建
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-new', { body: { name: '重生的车' } });
    assert.equal(res.status, 200);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.vehicles.find((v) => v.id === 'veh-new').name, '重生的车');
    // 方法不允许 / 路由不存在
    res = await httpJson(ctx.base, 'GET', '/api/records/vehicles/veh-hero');
    assert.equal(res.status, 405);
    assert.ok(res.headers.get('allow').includes('PUT'));
    res = await httpJson(ctx.base, 'GET', '/api/unknown');
    assert.equal(res.status, 404);
    assert.equal(res.json.ok, false);
    res = await httpJson(ctx.base, 'POST', '/api/health', { body: {} });
    assert.equal(res.status, 405);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：local-settings 形状、校验、局部合并与环境覆盖', async () => {
  const ctx = await startLocal({ env: { RM_FORUM_URL: 'https://forum.example.com', RM_THEME: 'light' } });
  try {
    let res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.theme, 'light');
    assert.equal(res.json.settings.theme, 'light');
    assert.equal(res.json.localSettings.theme, 'light');
    assert.equal(res.json.settings.forumUrl, 'https://forum.example.com');
    assert.equal(res.json.settings.bambuDataDir, ctx.bambuDir);
    for (const key of Object.keys(res.json.settings)) {
      assert.deepEqual(res.json[key], res.json.settings[key], `顶层平铺 ${key}`);
    }

    // 局部合并 + 未知键忽略
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { theme: 'dark', unknownKey: 'ignored', solidworksPath: 'D:\\SW\\SLDWORKS.exe' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'dark');
    assert.equal(res.json.theme, 'dark');
    assert.equal(res.json.settings.solidworksPath, 'D:\\SW\\SLDWORKS.exe');
    assert.equal(res.json.settings.forumUrl, 'https://forum.example.com', '未提交字段保持不变');
    assert.equal('unknownKey' in res.json.settings, false);
    assert.equal('unknownKey' in res.json, false);

    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.json.settings.theme, 'dark');
    assert.equal(res.json.settings.solidworksPath, 'D:\\SW\\SLDWORKS.exe');
    assert.equal(ctx.app.store.getStoredLocalSettings().theme, 'dark');

    // 非法值 → 400 且不写入
    const invalid = [
      { theme: 'neon' },
      { syncServerUrl: 'ftp://example.com' },
      { syncIntervalSec: '20' },
      { syncIntervalSec: -5 },
      { autoSync: 'yes' },
      { bambuMqttEnabled: 1 },
      { solidworksPath: 123 },
      { forumUrl: 'javascript:alert(1)' },
    ];
    for (const patch of invalid) {
      const r = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: patch });
      assert.equal(r.status, 400, JSON.stringify(patch));
      assert.equal(r.json.ok, false);
      assert.equal(typeof r.json.error, 'string');
    }
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.json.settings.theme, 'dark');
    assert.equal(res.json.settings.syncIntervalSec, 20);
    assert.equal(res.json.settings.autoSync, true);

    // 非对象 body
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: [] });
    assert.equal(res.status, 400);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：PUT local-settings 修改 bambu* 后即时重载打印机服务', async () => {
  const ctx = await startLocal();
  const secondDir = path.join(ctx.dir, 'bambu-second');
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(path.join(secondDir, 'print_log.csv'), SAMPLE_CSV, 'utf8');
  try {
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.status.printers.csvExists, false);
    assert.equal(boot.collections.printJobs.length, 0);

    const res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { bambuDataDir: secondDir } });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.bambuDataDir, secondDir);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.status.printers.dataDir, secondDir);
    assert.equal(boot.status.printers.csvExists, true);
    assert.equal(boot.status.printers.csvImportedAt !== null, true);
    assert.equal(boot.collections.printJobs.length, 2);
    assert.deepEqual(boot.collections.printers.map((p) => p.name).sort(), ['X1C-一号机', 'X1C-二号机'].sort());
    assert.ok(boot.collections.printers.every((p) => p.state === 'offline' && p.connected === false));
    assert.ok(boot.collections.printJobs.every((j) => j.source === 'bambu-auto-notify'));

    // 切换到仅含表头的 CSV 目录 → 整表以 CSV 为准，旧目录的 auto 任务被软删除
    const thirdDir = path.join(ctx.dir, 'bambu-third');
    mkdirSync(thirdDir, { recursive: true });
    writeFileSync(path.join(thirdDir, 'print_log.csv'), '机器名称,任务名称,开始时间,完成时间,结果\n', 'utf8');
    await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { bambuDataDir: thirdDir } });
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.printJobs.length, 0);
    assert.equal(boot.status.printers.csvExists, true);
    assert.equal(boot.status.printers.dataDir, thirdDir);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：dashboardLayout 校验（合法保存、非法/超大 400、仅存 local_settings）', async () => {
  const ctx = await startLocal();
  const validLayout = {
    version: 1,
    activePresetId: 'preset-main',
    presets: [
      {
        id: 'preset-main',
        name: '默认看板',
        widgets: [
          { id: 'w-overview', type: 'overview', span: 12 },
          { id: 'w-budget', type: 'budget', span: 6 },
          { id: 'w-printers', type: 'printers', span: 4 },
        ],
      },
      { id: 'preset-mech', name: '机械组', widgets: [] },
    ],
  };
  try {
    let res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.dashboardLayout, null);

    // 合法保存：settings / 顶层平铺 / localSettings 与 GET、bootstrap 均反映
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { dashboardLayout: validLayout } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.settings.dashboardLayout, validLayout);
    assert.deepEqual(res.json.localSettings.dashboardLayout, validLayout);
    assert.deepEqual(res.json.dashboardLayout, validLayout);
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.deepEqual(res.json.settings.dashboardLayout, validLayout);
    const boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.deepEqual(boot.localSettings.dashboardLayout, validLayout);
    assert.deepEqual(ctx.app.store.getStoredLocalSettings().dashboardLayout, validLayout);

    // 只存 local_settings：不进入同步集合与导出
    res = await httpJson(ctx.base, 'GET', '/api/export');
    assert.equal(res.status, 200);
    assert.equal(res.json.collections.dashboardLayout, undefined);
    assert.equal(res.text.includes('activePresetId'), false);
    assert.equal(res.text.includes('dashboardLayout'), false);

    // 非法结构 / 类型 / 超限 → 400 且不覆盖已保存值
    const oversized = {
      version: 1,
      activePresetId: 'preset-main',
      presets: [
        {
          id: 'preset-main',
          name: '超大布局',
          widgets: Array.from({ length: 40 }, (_, i) => ({ id: `w-${i}`, span: 4, note: 'x'.repeat(1000) })),
        },
      ],
    };
    const invalid = [
      { dashboardLayout: 'bad' },
      { dashboardLayout: [] },
      { dashboardLayout: { ...validLayout, version: 2 } },
      { dashboardLayout: { ...validLayout, activePresetId: '' } },
      { dashboardLayout: { ...validLayout, presets: [] } },
      { dashboardLayout: { ...validLayout, presets: [{ id: 'p', name: 'P', widgets: [{ span: 7 }] }] } },
      { dashboardLayout: { ...validLayout, presets: [{ id: 'p', name: 'P', widgets: Array.from({ length: 41 }, () => ({ span: 4 })) }] } },
      { dashboardLayout: oversized },
    ];
    for (const body of invalid) {
      const r = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body });
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 120));
      assert.equal(r.json.ok, false);
      assert.equal(typeof r.json.error, 'string');
    }
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.deepEqual(res.json.settings.dashboardLayout, validLayout, '非法更新不应覆盖旧布局');

    // 显式清空回 null
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { dashboardLayout: null } });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.dashboardLayout, null);
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.json.settings.dashboardLayout, null);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：local 模式 Host 校验（防 DNS rebinding）与状态变更 Origin 校验', async () => {
  const ctx = await startLocal();
  const port = ctx.app.port;
  try {
    // 允许的本机 Host（含实际端口）
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, 'localhost']) {
      const r = await rawRequest(port, { path: '/api/health', headers: { Host: host } });
      assert.equal(r.status, 200, `Host: ${host}`);
      assert.equal(JSON.parse(r.text).ok, true, `Host: ${host}`);
    }

    // 缺失 Host、明显非本机 Host（含子域/后缀欺骗/错误端口）→ 403 JSON；静态请求同样拦截
    const badHosts = [`evil.example:${port}`, `127.0.0.1.evil.example:${port}`, `localhost.evil.example:${port}`, `127.0.0.1:${port === 65535 ? 1 : port + 1}`, 'undefined'];
    for (const host of badHosts) {
      const r = await rawRequest(port, { path: '/api/health', headers: { Host: host } });
      assert.equal(r.status, 403, `Host: ${JSON.stringify(host)}`);
      assert.match(String(r.headers['content-type']), /application\/json/);
      const json = JSON.parse(r.text);
      assert.equal(json.ok, false);
      assert.equal(typeof json.error, 'string');
    }
    // 真正的“缺失 Host”请求（原始 HTTP/1.1，无 Host 头）
    const noHost = await rawSocketHttp(port, 'GET /api/health HTTP/1.1\r\nConnection: close\r\n\r\n');
    assert.equal(noHost.status, 403);
    assert.equal(JSON.parse(noHost.text).ok, false);
    let r = await rawRequest(port, { path: '/', headers: { Host: `evil.example:${port}` } });
    assert.equal(r.status, 403);
    assert.equal(JSON.parse(r.text).ok, false);
    assert.equal(r.text.includes('RM Monitor'), false);

    // 无 Origin 的状态变更请求照常可用（curl / node fetch）
    let res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { theme: 'dark' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'dark');

    // 本机 Origin（127.0.0.1 / localhost）→ 允许状态变更
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', {
      body: { theme: 'light' },
      headers: { Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'light');
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', {
      body: { theme: 'dark' },
      headers: { Origin: `http://localhost:${port}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'dark');
    res = await httpJson(ctx.base, 'POST', '/api/sync/now', { body: {}, headers: { Origin: `http://[::1]:${port}` } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    // 非本机 / null / 端口不符 Origin → 403 且不写入
    const badOrigins = ['http://evil.example', 'http://127.0.0.1.evil.example', 'null', `http://127.0.0.1:${port === 65535 ? 1 : port + 1}`, 'http://localhost', 'file://'];
    for (const origin of badOrigins) {
      const r2 = await httpJson(ctx.base, 'PUT', '/api/local-settings', {
        body: { theme: 'light' },
        headers: { Origin: origin },
      });
      assert.equal(r2.status, 403, `Origin: ${origin}`);
      assert.equal(r2.json.ok, false);
      assert.equal(typeof r2.json.error, 'string');
    }
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.json.settings.theme, 'dark', '非法 Origin 的写请求不得生效');

    // GET 请求不受 Origin 限制（无状态变更）
    res = await httpJson(ctx.base, 'GET', '/api/health', { headers: { Origin: 'http://evil.example' } });
    assert.equal(res.status, 200);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

function fakeResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => payload,
  };
}

test('local API：变更同步配置后立即尝试同步（fake fetch），/api/sync/now 与 autoSync=false 行为', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method || 'GET', headers: init?.headers || {}, body: init?.body ? JSON.parse(init.body) : null });
    if (url.includes('/api/sync/push')) return fakeResponse({ ok: true, serverId: 'srv-fake000000000000', cursor: 0, results: [] });
    return fakeResponse({ ok: true, serverId: 'srv-fake000000000000', records: [], cursor: 0, hasMore: false, latest: 0 });
  };
  const ctx = await startLocal({ fetchImpl, env: { RM_SYNC_SERVER_URL: '', RM_SYNC_TOKEN: '' } });
  try {
    // 未配置时手动同步：返回 ok:true + result.skipped
    let res = await httpJson(ctx.base, 'POST', '/api/sync/now', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.result.skipped, true);
    assert.equal(res.json.result.ok, false);
    assert.equal(calls.length, 0);

    // 配置同步地址与令牌 → 立即触发一次同步
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { syncServerUrl: 'http://sync.invalid', syncToken: 'fake-sync-token' } });
    assert.equal(res.status, 200);
    for (let i = 0; i < 100 && calls.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(calls.length >= 1, '应触发同步');
    const pushCall = calls.find((c) => c.url === 'http://sync.invalid/api/sync/push');
    assert.ok(pushCall, '应先推送 dirty 记录');
    assert.equal(pushCall.method, 'POST');
    assert.equal(pushCall.headers.Authorization, 'Bearer fake-sync-token');
    assert.equal(pushCall.body.clientId, ctx.app.store.getClientId());
    assert.equal(Array.isArray(pushCall.body.records), true);
    assert.ok(pushCall.body.records.length <= 200);
    assert.ok(calls.some((c) => c.url.startsWith('http://sync.invalid/api/sync/pull?since=')));

    // 等待本轮结束后查看状态
    for (let i = 0; i < 100; i += 1) {
      const st = await httpJson(ctx.base, 'GET', '/api/sync/status');
      if (st.json.status.lastSyncAt) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    let st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.status, 200);
    assert.equal(st.json.ok, true);
    assert.equal(st.json.status.configured, true);
    assert.equal(st.json.status.lastOk, true);
    assert.equal(st.json.status.lastSyncAt !== null, true);
    assert.equal(st.json.lastBackupAt, null);
    assert.deepEqual(st.json.backups, []);
    assert.equal(JSON.stringify(st.json).includes('fake-sync-token'), false, 'sync/status 不应返回令牌');

    // autoSync=false 时，修改 sync 配置不再自动触发；手动 /api/sync/now 仍执行
    await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { autoSync: false } });
    const before = calls.length;
    await new Promise((r) => setTimeout(r, 50));
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { syncIntervalSec: 30 } });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(calls.length, before, 'autoSync=false 时设置变更不应自动同步');
    res = await httpJson(ctx.base, 'POST', '/api/sync/now', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.result.ok, true);
    assert.ok(calls.length > before, '手动同步应执行');
    st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.json.status.enabled, false);
    assert.equal(st.json.status.running, false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：launch / local/detect（注入 launcher，不真正启动应用）', async () => {
  const launcherDir = makeTempDir('rmm-launcher-');
  const swExe = path.join(launcherDir, 'SLDWORKS.exe');
  const bsExe = path.join(launcherDir, 'bambu-studio.exe');
  const swExe2 = path.join(launcherDir, 'SLDWORKS-2.exe');
  for (const f of [swExe, bsExe, swExe2]) writeFileSync(f, 'fake');
  const detectCalls = [];
  let detectMode = 'none';
  const launchCalls = [];
  const launcher = {
    detectApps: (args) => {
      detectCalls.push(args);
      if (detectMode === 'found') {
        return {
          solidworks: { found: true, path: swExe, source: 'detected' },
          bambustudio: { found: true, path: bsExe, source: 'detected' },
        };
      }
      if (detectMode === 'found2') {
        return {
          solidworks: { found: true, path: swExe2, source: 'detected' },
          bambustudio: { found: true, path: bsExe, source: 'detected' },
        };
      }
      return {
        solidworks: { found: false, path: '', source: 'missing' },
        bambustudio: { found: false, path: '', source: 'missing' },
      };
    },
    launchTarget: (args) => {
      launchCalls.push(args);
      if (args.target === 'solidworks') return { ok: true, target: 'solidworks', message: '已启动 SolidWorks', path: swExe };
      if (args.target === 'bambustudio') throw new Error('未找到 Bambu Studio 的安装路径，请在本地设置中手动指定，或先执行自动检测');
      if (args.target === 'forum') return { ok: true, target: 'forum', message: '已打开 RoboMaster 论坛' };
      throw new Error('unsupported');
    },
  };
  const ctx = await startLocal({ launcher });
  try {
    // 启动时已探测一次
    assert.ok(detectCalls.length >= 1);
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.deepEqual(boot.status.launch, {
      solidworks: { found: false, path: '', source: 'missing' },
      bambustudio: { found: false, path: '', source: 'missing' },
    });

    // launch forum
    let res = await httpJson(ctx.base, 'POST', '/api/launch', { body: { target: 'forum' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, target: 'forum', message: '已打开 RoboMaster 论坛' });
    assert.equal(launchCalls[0].target, 'forum');
    assert.equal(launchCalls[0].settings.forumUrl, 'https://bbs.robomaster.com');
    assert.equal(launchCalls[0].platform, 'linux');

    // launch solidworks 成功
    res = await httpJson(ctx.base, 'POST', '/api/launch', { body: { target: 'solidworks' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.target, 'solidworks');
    assert.match(res.json.message, /SolidWorks/);

    // launch bambustudio 失败 → 400 中文错误
    res = await httpJson(ctx.base, 'POST', '/api/launch', { body: { target: 'bambustudio' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /未找到 Bambu Studio/);

    // 非法 target / 非对象
    res = await httpJson(ctx.base, 'POST', '/api/launch', { body: { target: 'calc' } });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/launch', { body: {} });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/launch', { body: [] });
    assert.equal(res.status, 400);

    // 自动探测：写入空路径；再次探测不覆盖仍有效的路径
    detectMode = 'found';
    res = await httpJson(ctx.base, 'POST', '/api/local/detect', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.deepEqual(res.json.apps.solidworks, { found: true, path: swExe, source: 'detected' });
    assert.deepEqual(res.json.apps.bambustudio, { found: true, path: bsExe, source: 'detected' });
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.localSettings.solidworksPath, swExe);
    assert.equal(boot.localSettings.bambuStudioPath, bsExe);
    assert.equal(boot.status.launch.solidworks.found, true);

    detectMode = 'found2';
    res = await httpJson(ctx.base, 'POST', '/api/local/detect', { body: {} });
    assert.equal(res.status, 200);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.localSettings.solidworksPath, swExe, '原路径有效时不应被覆盖');
    assert.equal(boot.localSettings.bambuStudioPath, bsExe);

    // 原路径失效（指向不存在文件）→ 自动探测覆盖
    await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { solidworksPath: path.join(launcherDir, 'gone.exe') } });
    res = await httpJson(ctx.base, 'POST', '/api/local/detect', { body: {} });
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.localSettings.solidworksPath, swExe2);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
    cleanDir(launcherDir);
  }
});

test('local API：printers/import-csv 合并、refresh、错误处理与 bootstrap 反映', async () => {
  const ctx = await startLocal();
  try {
    // 缺文件 refresh → 200 {ok,status}
    let res = await httpJson(ctx.base, 'POST', '/api/printers/refresh', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.status.csvExists, false);
    res = await httpJson(ctx.base, 'GET', '/api/printers/refresh');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    // 手动导入（默认 csv-upload，只合并不删除）
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: { csv: SAMPLE_CSV } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.imported, 2);
    assert.equal(res.json.inserted, 2);
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.printJobs.length, 2);
    assert.ok(boot.collections.printJobs.every((j) => j.source === 'csv-upload'));
    assert.equal(boot.collections.printers.length, 2);
    assert.ok(boot.collections.printers.every((p) => p.state === 'offline' && p.source === 'bambu-csv'));

    // 自定义 source + 指定 id 去重：再次上传相同 CSV → 不新增（同 id，但 source 变化时会更新）
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: { csv: SAMPLE_CSV, source: 'bambu-auto-notify' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.imported, 2);
    assert.equal(res.json.updated, 2);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.printJobs.length, 2);
    assert.ok(boot.collections.printJobs.every((j) => j.source === 'bambu-auto-notify'));

    // 手动导入不删除未出现的任务
    const oneRow = '机器名称,任务名称,开始时间,完成时间,结果\nX1C-一号机,新增件,2026-12-20 09:00,2026-12-20 09:30,完成\n';
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: { csv: oneRow } });
    assert.equal(res.status, 200);
    assert.equal(res.json.inserted, 1);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.printJobs.length, 3);

    // 校验错误
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: { csv: 'bad,header\n1,2\n' } });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /CSV 表头/);
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: { csv: 123 } });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/printers/import-csv', { body: {} });
    assert.equal(res.status, 400);

    // 放文件后 refresh → 整表以 CSV 为准（source 为 bambu-auto-notify 的手动行被清理；csv-upload 保留）
    writeFileSync(path.join(ctx.bambuDir, 'print_log.csv'), SAMPLE_CSV, 'utf8');
    res = await httpJson(ctx.base, 'POST', '/api/printers/refresh', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.status.csvExists, true);
    assert.equal(res.json.status.csvImportedAt !== null, true);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    // 第二次导入已把 2 条同 id 任务改为 auto 来源（内容与 CSV 一致，整表刷新后仍为 2 条）；
    // 手动新增件是 csv-upload 来源，不得被整表导入删除 → 共 3 条
    assert.equal(boot.collections.printJobs.filter((j) => j.source === 'csv-upload').length, 1);
    assert.equal(boot.collections.printJobs.filter((j) => j.source === 'bambu-auto-notify').length, 2);
    assert.equal(boot.collections.printJobs.length, 3);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：export 不泄露本地设置/令牌；备份创建、列表、下载与路径穿越防护', async () => {
  const ctx = await startLocal({ env: { RM_SYNC_TOKEN: 'export-secret-token', RM_SYNC_SERVER_URL: 'https://sync.example.com' } });
  try {
    // export
    let res = await httpJson(ctx.base, 'GET', '/api/export');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="rmmonitor-export-\d{8}-\d{6}\.json"$/);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const exported = res.json;
    assert.equal(exported.ok, true);
    assert.equal(exported.mode, 'local');
    assert.deepEqual(Object.keys(exported.collections).sort(), [...COLLECTIONS].sort());
    assert.equal(exported.collections.vehicles.length, 5);
    assert.equal(res.text.includes('export-secret-token'), false, 'export 不得包含同步令牌');
    assert.equal(res.text.includes('syncToken'), false);
    assert.equal(res.text.includes('localSettings'), false);
    assert.equal(res.text.includes('sync.example.com'), false, 'export 不得包含本地设置');
    assert.equal(res.text.includes('"deleted":true'), false);

    // 未备份时列表为空
    res = await httpJson(ctx.base, 'GET', '/api/backups');
    assert.deepEqual(res.json, { ok: true, backups: [] });

    // 创建备份
    res = await httpJson(ctx.base, 'POST', '/api/backup', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    const backup = res.json.backup;
    assert.match(backup.file, /^rmmonitor-\d{8}-\d{6}\.sqlite$/);
    assert.ok(backup.bytes > 0);
    assert.match(backup.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(existsSync(path.join(ctx.dataDir, 'backups', backup.file)));

    // 列表
    res = await httpJson(ctx.base, 'GET', '/api/backups');
    assert.equal(res.json.ok, true);
    assert.equal(res.json.backups.length, 1);
    assert.equal(res.json.backups[0].file, backup.file);

    // 下载（二进制 SQLite）
    const download = await rawRequest(ctx.app.port, { path: `/api/backups/${backup.file}` });
    assert.equal(download.status, 200);
    assert.match(String(download.headers['content-disposition']), /attachment; filename="rmmonitor-/);
    assert.match(String(download.headers['content-type']), /application\/octet-stream/);
    assert.equal(download.body.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');

    // 路径穿越与非法文件名 → 404
    for (const bad of [
      '/api/backups/..%2F..%2Fpackage.json',
      '/api/backups/..%2Frmmonitor.sqlite',
      '/api/backups/%2e%2e%2f%2e%2e%2fpackage.json',
      '/api/backups/evil.sqlite',
      '/api/backups/rmmonitor-19990101-000000.sqlite',
      '/api/backups/..%5C..%5Cpackage.json',
    ]) {
      const r = await rawRequest(ctx.app.port, { path: bad });
      assert.equal(r.status, 404, bad);
      assert.equal(r.text.includes('"ok":false'), true, bad);
    }
    // 直接多段路径（如 /api/backups/../../x）不匹配路由 → 404
    const r2 = await rawRequest(ctx.app.port, { path: '/api/backups/../../package.json' });
    assert.equal(r2.status, 404);

    // 备份包含 meta 与数据（恢复后 serverId/rev 自洽）
    const filePath = path.join(ctx.dataDir, 'backups', backup.file);
    assert.ok(readFileSync(filePath).length === backup.bytes);
    // 状态中最近备份
    const boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.status.backups.latest[0].file, backup.file);
    const health = (await httpJson(ctx.base, 'GET', '/api/health')).json;
    assert.equal(health.backupLastAt, backup.createdAt);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：bot/query 与 OneBot webhook（注入 fetchImpl，不访问真实网络）', async () => {
  const onebotCalls = [];
  const fetchImpl = async (url, init) => {
    onebotCalls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  const ctx = await startLocal({ fetchImpl, env: { RM_ONEBOT_API_URL: 'http://onebot.invalid', RM_ONEBOT_TOKEN: 'ob-local-token' } });
  try {
    // query：进度 / 空文本 / 非字符串
    let res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '/rm 进度', user: '12345', channel: 'group' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.intent, 'progress');
    assert.ok(res.json.reply.includes('【RoboMonitor · 队伍总览】'));
    assert.ok(res.json.reply.includes('总进度：60%'));
    assert.ok(res.json.reply.length <= 1800);
    assert.equal(res.json.reply.includes('**'), false);

    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: '' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.intent, 'help');
    assert.ok(res.json.reply.includes('【RoboMonitor · 帮助】'));

    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: { text: 123 } });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: [] });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/bot/query', { body: {} });
    assert.equal(res.json.intent, 'help');

    // OneBot：群聊未 @ 不响应，不调用发送 API
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      body: { post_type: 'message', message_type: 'group', self_id: 999, group_id: 100, user_id: 7, raw_message: '随便聊聊' },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, handled: false });
    assert.equal(onebotCalls.length, 0);

    // OneBot：私聊 → 回复并调用 send_private_msg
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      body: { post_type: 'message', message_type: 'private', self_id: 999, user_id: 777, raw_message: '/rm 财务' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.handled, true);
    assert.ok(res.json.reply.includes('【RoboMonitor · 财务】'));
    assert.equal(onebotCalls.length, 1);
    assert.equal(onebotCalls[0].url, 'http://onebot.invalid/send_private_msg');
    assert.equal(onebotCalls[0].init.headers.Authorization, 'Bearer ob-local-token');
    assert.equal(onebotCalls[0].body.user_id, 777);
    assert.equal(onebotCalls[0].body.message, res.json.reply);

    // 群聊 @ 机器人 → send_group_msg
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', {
      body: {
        post_type: 'message',
        message_type: 'group',
        self_id: 999,
        group_id: 100,
        user_id: 7,
        raw_message: '[CQ:at,qq=999] /rm 打印',
        message: [{ type: 'at', data: { qq: '999' } }, { type: 'text', data: { text: ' /rm 打印' } }],
      },
    });
    assert.equal(res.json.handled, true);
    assert.ok(res.json.reply.includes('【RoboMonitor · 打印机】'));
    assert.equal(onebotCalls.length, 2);
    assert.equal(onebotCalls[1].url, 'http://onebot.invalid/send_group_msg');
    assert.deepEqual(onebotCalls[1].body, { group_id: 100, message: res.json.reply });

    // 非 message 事件 → handled false
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: { post_type: 'meta_event', meta_event_type: 'heartbeat' } });
    assert.deepEqual(res.json, { ok: true, handled: false });
    // 非法请求体（数组）→ 不崩溃，handled false
    res = await httpJson(ctx.base, 'POST', '/api/bot/onebot', { body: [] });
    assert.equal(res.status, 200);
    assert.equal(res.json.handled, false);

    // bootstrap 中 bot 状态：onebot 已配置
    const boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.deepEqual(boot.status.bot, { queryEnabled: true, onebot: true });
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：静态文件、gzip、缓存头、目录穿越与未知路径 404', async () => {
  const ctx = await startLocal();
  try {
    // / → index.html，no-cache，HTML
    let res = await rawRequest(ctx.app.port, { path: '/' });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^text\/html/);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.ok(res.text.includes('RM Monitor'));
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    // 小文件不 gzip（即使客户端支持）
    assert.equal(res.headers['content-encoding'], undefined);

    // 直接 /index.html
    res = await rawRequest(ctx.app.port, { path: '/index.html' });
    assert.equal(res.status, 200);

    // CSS > 1KB：接受 gzip 时压缩，缓存 no-cache
    res = await rawRequest(ctx.app.port, { path: '/css/app.css', headers: { 'Accept-Encoding': 'gzip, deflate' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.match(String(res.headers['content-type']), /^text\/css/);
    assert.match(String(res.headers.vary || ''), /Accept-Encoding/i);
    assert.ok(Number(res.headers['content-length']) < 4000);
    assert.equal(res.body.subarray(0, 2).toString('hex'), '1f8b', 'gzip magic');

    // 不接受 gzip → 原文，Content-Length 为原大小
    res = await rawRequest(ctx.app.port, { path: '/css/app.css', headers: { 'Accept-Encoding': 'br' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.ok(res.text.includes('.app{color:#fff}'));
    assert.ok(Number(res.headers['content-length']) > 1024);

    // JS
    res = await rawRequest(ctx.app.port, { path: '/js/app.js', headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^text\/javascript/);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers['cache-control'], 'no-cache');

    // manifest
    res = await rawRequest(ctx.app.port, { path: '/manifest.webmanifest' });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^application\/manifest\+json/);
    assert.equal(res.headers['cache-control'], 'no-cache');

    // 图片/静态资源可缓存
    res = await rawRequest(ctx.app.port, { path: '/assets/favicon.svg' });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^image\/svg\+xml/);
    assert.match(String(res.headers['cache-control']), /max-age=/);
    res = await rawRequest(ctx.app.port, { path: '/assets/logo.png' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'image/png');

    // HEAD 静态文件：无 body
    res = await rawRequest(ctx.app.port, { method: 'HEAD', path: '/index.html' });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 0);
    assert.ok(Number(res.headers['content-length']) > 0);

    // 未知非 API 路径 404（JSON，不泄露文件）
    for (const p of ['/favicon.ico', '/sw.js', '/unknown', '/package.json', '/src/server.mjs', '/docs/API.md', '/css/', '/assets/missing.png']) {
      const r = await rawRequest(ctx.app.port, { path: p });
      assert.equal(r.status, 404, p);
      assert.equal(r.text.includes('"ok":false'), true, p);
      assert.equal(r.text.includes('createMonitorServer'), false, p);
    }

    // 目录穿越（原始 HTTP，避免 fetch 规范化）
    const traversals = [
      '/css/../index.html',
      '/css/%2e%2e/index.html',
      '/css/..%2f..%2fpackage.json',
      '/css/%2e%2e%2f%2e%2e%2fpackage.json',
      '/css/..%5c..%5cpackage.json',
      '/assets/../../package.json',
      '/js/%2e%2e/%2e%2e/src/server.mjs',
      '/assets/..%2f..%2f..%2fweb/index.html',
    ];
    for (const p of traversals) {
      const r = await rawRequest(ctx.app.port, { path: p });
      assert.equal(r.status, 404, p);
      assert.equal(r.text.includes('"ok":false'), true, p);
    }

    // 非 GET/HEAD 的静态路径 → 405
    res = await rawRequest(ctx.app.port, { method: 'POST', path: '/index.html', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 405);

    // 非法百分号编码 → 400
    res = await rawRequest(ctx.app.port, { path: '/css/%E0%A4%A' });
    assert.equal(res.status, 400);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：与真实临时同步服务器对接（POST /api/sync/now、/api/sync/backup、状态）', async () => {
  const rootDir = makeTempDir('rmm-api-sync-');
  const serverApp = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(rootDir, 'srv'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env: cleanEnv({ RM_SYNC_TOKEN: 'pair-token', RM_TZ: 'Asia/Shanghai' }),
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
  });
  const ctx = await startLocal({
    dir: path.join(rootDir, 'local'),
    env: { RM_SYNC_SERVER_URL: serverApp.url, RM_SYNC_TOKEN: 'pair-token' },
  });
  try {
    let st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.json.status.configured, true);
    assert.equal(st.json.status.pending, 77);
    assert.deepEqual(st.json.backups, []);

    // 手动同步：等待完成并返回结果
    let res = await httpJson(ctx.base, 'POST', '/api/sync/now', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.result.ok, true);
    assert.equal(res.json.result.pushed, 77);
    assert.equal(res.json.result.pulled, 77);
    assert.equal(typeof res.json.result.at, 'string');

    st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.json.status.lastOk, true);
    assert.equal(st.json.status.lastError, '');
    assert.equal(st.json.status.pushed, 77);
    assert.equal(st.json.status.pulled, 77);
    assert.equal(st.json.status.pending, 0);
    assert.equal(st.json.status.running, false);
    assert.equal(typeof st.json.status.lastSyncAt, 'string');

    // 服务器端确实有 77 条
    const pulled = await httpJson(serverApp.url, 'GET', '/api/sync/pull?since=0&limit=2000', { token: 'pair-token' });
    assert.equal(pulled.json.records.length, 77);

    // 远端备份：请求服务器创建备份并返回结果
    res = await httpJson(ctx.base, 'POST', '/api/sync/backup', { body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.match(res.json.backup.file, /^rmmonitor-\d{8}-\d{6}\.sqlite$/);
    assert.ok(res.json.backup.bytes > 0);
    const serverBackups = await httpJson(serverApp.url, 'GET', '/api/backups', { token: 'pair-token' });
    assert.equal(serverBackups.json.backups.some((b) => b.file === res.json.backup.file), true);
    // 本地 sync/status 显示最近备份（本地 backups 目录仍为空，lastBackupAt 为本地备份时间）
    st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.json.lastBackupAt, null);

    // 本地立即备份
    const localBackup = await httpJson(ctx.base, 'POST', '/api/backup', { body: {} });
    assert.equal(localBackup.status, 200);
    st = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(st.json.lastBackupAt, localBackup.json.backup.createdAt);
    assert.equal(st.json.backups.length, 1);
  } finally {
    await ctx.app.close();
    await serverApp.close();
    cleanDir(rootDir);
  }
});

test('local API：启动时自动备份（backupIntervalMin>0）与 graceful close 幂等', async () => {
  const ctx = await startLocal({ backupIntervalMin: 60 });
  try {
    // 首次启动无备份 → 补一次
    const backups = await httpJson(ctx.base, 'GET', '/api/backups');
    assert.equal(backups.json.backups.length, 1);
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.json.backupLastAt, backups.json.backups[0].createdAt);
    const boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.status.backups.latest.length, 1);
    assert.equal(boot.status.backups.dir, path.join(ctx.dataDir, 'backups'));
  } finally {
    await ctx.app.close();
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
  assert.equal(ctx.app.server.listening, false);
});

test('local API：静态资源弱 ETag、If-None-Match 304/不匹配 200 与缓存失效', async () => {
  const ctx = await startLocal();
  try {
    const baseCssFile = path.join(ctx.webDir, 'css', 'base.css');
    const source =
      ':root{--rm-cache-probe:#58a6ff}\n' +
      '/* 静态缓存与条件请求回归：非 ASCII 内容，确认 ETag/304 不改变响应语义 */\n' +
      '.rm-cache-probe{color:#0c0e12;background:#11141a;border:1px solid rgba(255,255,255,.08)}\n'.repeat(60);
    writeFileSync(baseCssFile, source, 'utf8');
    const sourceBuf = readFileSync(baseCssFile);
    assert.ok(sourceBuf.length > 1024, '夹具应大于 gzip 阈值');

    // 首次 GET：200、弱 ETag、nosniff、Cache-Control 与源文件字节一致
    let res = await rawRequest(ctx.app.port, { path: '/css/base.css' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.match(String(res.headers['content-type']), /^text\/css/);
    const etag = String(res.headers.etag || '');
    assert.match(etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/, '应为弱 ETag：W/"<sizeHex>-<mtimeHex>"');
    assert.equal(Number(res.headers['content-length']), sourceBuf.length);
    assert.deepEqual(res.body, sourceBuf);

    // 匹配 If-None-Match（逗号列表包含当前 ETag）→ 304 且响应体为空
    res = await rawRequest(ctx.app.port, {
      path: '/css/base.css',
      headers: { 'If-None-Match': `W/"other-tag", ${etag}` },
    });
    assert.equal(res.status, 304);
    assert.equal(res.body.length, 0);
    assert.equal(res.text, '');
    assert.equal(res.headers.etag, etag);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');

    // 不匹配的 If-None-Match → 200 正常返回完整内容
    for (const mismatch of ['W/"deadbeef-0"', '"strong-tag"']) {
      res = await rawRequest(ctx.app.port, {
        path: '/css/base.css',
        headers: { 'If-None-Match': mismatch },
      });
      assert.equal(res.status, 200, mismatch);
      assert.equal(res.headers.etag, etag, mismatch);
      assert.deepEqual(res.body, sourceBuf, mismatch);
    }

    // 修改临时夹具文件（改变大小）→ 缓存按 mtimeMs/size 失效，旧 ETag 不再命中
    const updated = `${source}.rm-cache-probe-updated{opacity:.9}\n`;
    writeFileSync(baseCssFile, updated, 'utf8');
    const updatedBuf = readFileSync(baseCssFile);
    res = await rawRequest(ctx.app.port, {
      path: '/css/base.css',
      headers: { 'If-None-Match': etag },
    });
    assert.equal(res.status, 200);
    assert.notEqual(res.headers.etag, etag, '文件大小变化后 ETag 应变化');
    assert.deepEqual(res.body, updatedBuf);

    // 新 ETag 命中 → 304
    res = await rawRequest(ctx.app.port, {
      path: '/css/base.css',
      headers: { 'If-None-Match': String(res.headers.etag) },
    });
    assert.equal(res.status, 304);
    assert.equal(res.body.length, 0);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：静态资源 gzip 预压缩字节一致、Vary 头与 HEAD 空响应体', async () => {
  const ctx = await startLocal();
  try {
    const baseCssFile = path.join(ctx.webDir, 'css', 'base.css');
    const source =
      ':root{--rm-gzip-probe:#58a6ff}\n' +
      '/* gzip 回归：中文注释与重复规则，解压后必须与磁盘源文件逐字节一致 */\n' +
      '.rm-gzip-probe{display:grid;gap:8px;color:#0c0e12;background:#11141a}\n'.repeat(70);
    writeFileSync(baseCssFile, source, 'utf8');
    const sourceBuf = readFileSync(baseCssFile);
    assert.ok(sourceBuf.length > 1024);

    // 基准身份响应获取 ETag
    let plain = await rawRequest(ctx.app.port, { path: '/css/base.css', headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    const etag = String(plain.headers.etag);
    assert.deepEqual(plain.body, sourceBuf);

    // Accept-Encoding: gzip → 预压缩响应、Vary、解压字节一致
    let res = await rawRequest(ctx.app.port, {
      path: '/css/base.css',
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers.vary, 'Accept-Encoding');
    assert.equal(res.headers.etag, etag);
    assert.match(String(res.headers['content-type']), /^text\/css/);
    assert.equal(Number(res.headers['content-length']), res.body.length);
    assert.ok(res.body.length < sourceBuf.length, '重复文本应被压缩');
    assert.equal(res.body.subarray(0, 2).toString('hex'), '1f8b');
    assert.deepEqual(gunzipSync(res.body), sourceBuf, '解压后应与源文件字节完全一致');

    // 小文本（<1KB）即使接受 gzip 也不压缩
    res = await rawRequest(ctx.app.port, {
      path: '/index.html',
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.deepEqual(res.body, readFileSync(path.join(ctx.webDir, 'index.html')));

    // 非文本资源即使接受 gzip 也不压缩
    res = await rawRequest(ctx.app.port, {
      path: '/assets/logo.png',
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['content-type'], 'image/png');

    // HEAD 静态资源：200、带 ETag/Content-Length、无响应体
    res = await rawRequest(ctx.app.port, { method: 'HEAD', path: '/css/base.css' });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 0);
    assert.equal(res.headers.etag, etag);
    assert.equal(Number(res.headers['content-length']), sourceBuf.length);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：静态资源路径穿越/编码穿越 404 与 POST 方法 405 回归', async () => {
  const ctx = await startLocal();
  try {
    writeFileSync(path.join(ctx.webDir, 'css', 'base.css'), '.rm{color:#fff}\n', 'utf8');
    const traversals = [
      '/js/../src/server.mjs',
      '/js/%2e%2e/src/server.mjs',
      '/js/%2e%2e/%2e%2e/src/server.mjs',
      '/css/..%2fsrc%2fserver.mjs',
      '/assets/..%5c..%5cpackage.json',
      '/js/..%5csrc%5cserver.mjs',
    ];
    for (const requestPath of traversals) {
      const res = await rawRequest(ctx.app.port, { path: requestPath });
      assert.equal(res.status, 404, requestPath);
      const json = JSON.parse(res.text);
      assert.equal(json.ok, false, requestPath);
      assert.equal(res.text.includes('createMonitorServer'), false, requestPath);
      assert.equal(res.text.includes('serveStatic'), false, requestPath);
    }

    // 非 GET/HEAD 的静态资源请求 → 405（JSON，Allow 声明 GET, HEAD）
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await rawRequest(ctx.app.port, { method, path: '/css/base.css' });
      assert.equal(res.status, 405, method);
      const json = JSON.parse(res.text);
      assert.equal(json.ok, false, method);
      assert.match(String(res.headers.allow || ''), /GET/, method);
      assert.match(String(res.headers.allow || ''), /HEAD/, method);
    }
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
