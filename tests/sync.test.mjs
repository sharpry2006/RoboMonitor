import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/db.mjs';
import {
  PULL_MAX_LIMIT,
  applyPulledRecord,
  ingestPrinters,
  normalizePushEntry,
  requestRemoteBackup,
  runSyncClient,
  sanitizeErrorMessage,
  serverPull,
  serverPush,
} from '../src/sync.mjs';
import { startMonitorServer } from './../src/server.mjs';
import { AppError, canonicalJSON } from '../src/util.mjs';
import { cleanDir, cleanEnv, httpJson, makeTempDir, memoryLogger, quietLogger, sendFakeJson, startFakeServer } from './helpers.mjs';

function makeServerStore(prefix = 'rmm-sync-') {
  const dir = makeTempDir(prefix);
  const store = new Store({
    dbPath: path.join(dir, 'server.sqlite'),
    backupDir: path.join(dir, 'backups'),
    mode: 'server',
    logger: quietLogger,
  });
  return { dir, store };
}

const T1 = '2026-12-20T06:00:00.000Z';
const T2 = '2026-12-20T06:00:01.000Z';
const T3 = '2026-12-20T06:00:02.000Z';

test('serverPush：LWW 接受/拒绝、幂等、rev 单调、tombstone、非法条目不 500', () => {
  const { dir, store } = makeServerStore();
  try {
    const res1 = serverPush(store, {
      clientId: 'dev-test',
      records: [
        { collection: 'vehicles', id: 'veh-a', data: { name: '甲' }, updatedAt: T1, deleted: false },
        { collection: 'vehicles', id: 'veh-b', data: { id: 'veh-b', name: '乙' }, updatedAt: T1, deleted: false },
      ],
    });
    assert.equal(res1.ok, true);
    assert.match(res1.serverId, /^srv-[0-9a-f]{16}$/);
    assert.equal(res1.cursor, 2);
    assert.deepEqual(res1.results.map((r) => r.accepted), [true, true]);
    assert.equal(res1.results[0].record.rev, 1);
    assert.equal(res1.results[1].record.rev, 2);
    assert.equal(res1.results[0].record.data.id, 'veh-a', 'data 缺少 id 时强制补齐');
    assert.equal(res1.results[1].record.updatedAt, T1);

    // 幂等：相同内容重复推送 → accepted、不增加 rev（缺 id 的 data 归一化后也幂等）
    const res2 = serverPush(store, {
      records: [
        { collection: 'vehicles', id: 'veh-a', data: { name: '甲' }, updatedAt: T1, deleted: false },
        { collection: 'vehicles', id: 'veh-b', data: { name: '乙', id: 'veh-b' }, updatedAt: T1, deleted: false },
      ],
    });
    assert.deepEqual(res2.results.map((r) => r.accepted), [true, true]);
    assert.deepEqual(res2.results.map((r) => r.record.rev), [1, 2]);
    assert.equal(res2.cursor, 2, '幂等推送不增加 rev');

    // 较旧 updatedAt 被拒绝并返回服务端权威记录
    const res3 = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '旧名' }, updatedAt: '2026-12-19T00:00:00.000Z', deleted: false }],
    });
    assert.equal(res3.results[0].accepted, false);
    assert.equal(res3.results[0].record.data.name, '甲');
    assert.equal(res3.results[0].record.rev, 1);
    assert.equal(res3.cursor, 2);

    // 同时间戳：canonicalJSON(data) 较大者胜（'{"id":"veh-a","name":"甲甲"}' > '{"id":"veh-a","name":"甲"}'）
    const res4 = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '甲甲' }, updatedAt: T1, deleted: false }],
    });
    assert.equal(res4.results[0].accepted, true);
    assert.equal(res4.results[0].record.rev, 3);
    assert.equal(res4.results[0].record.data.name, '甲甲');
    // 反向再推较小数据 → 拒绝
    const res5 = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '甲' }, updatedAt: T1, deleted: false }],
    });
    assert.equal(res5.results[0].accepted, false);
    assert.equal(res5.results[0].record.data.name, '甲甲');
    assert.equal(store.getRow('vehicles', 'veh-a').updatedAt, T1);

    // tombstone：较新时间戳删除胜出，data 返回 {}；旧记录再推被拒
    const res6 = serverPush(store, { records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '乙' }, updatedAt: T2, deleted: true }] });
    assert.equal(res6.results[0].accepted, true);
    assert.equal(res6.results[0].record.deleted, true);
    assert.deepEqual(res6.results[0].record.data, {});
    assert.equal(res6.results[0].record.rev, 4);
    const stale = serverPush(store, { records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '丙' }, updatedAt: T2, deleted: false }] });
    assert.equal(stale.results[0].accepted, false);
    assert.equal(stale.results[0].record.deleted, true);
    // 同时间戳 tombstone vs live：tombstone 胜出（同 data {} 时 deleted 兜底）
    const tieTomb = serverPush(store, { records: [{ collection: 'vehicles', id: 'veh-b', data: {}, updatedAt: T1, deleted: true }] });
    assert.equal(tieTomb.results[0].accepted, true);
    assert.equal(tieTomb.results[0].record.deleted, true);
    assert.equal(tieTomb.results[0].record.rev, 5);
    // 删除后可重新创建（更新 updatedAt）
    const recreate = serverPush(store, { records: [{ collection: 'vehicles', id: 'veh-a', data: { name: '新甲' }, updatedAt: T3, deleted: false }] });
    assert.equal(recreate.results[0].accepted, true);
    assert.equal(recreate.results[0].record.deleted, false);
    assert.equal(recreate.results[0].record.data.name, '新甲');
    assert.equal(recreate.results[0].record.rev, 6);
    assert.equal(recreate.cursor, 6);

    // 支持 +08:00 时间戳 → 归一化为 UTC ISO
    const tzPush = serverPush(store, { records: [{ collection: 'tasks', id: 'tsk-tz', data: { title: '时区' }, updatedAt: '2026-12-21T08:00:00+08:00', deleted: false }] });
    assert.equal(tzPush.results[0].record.updatedAt, '2026-12-21T00:00:00.000Z');
    assert.equal(tzPush.results[0].record.rev, 7);

    // 非法条目：逐条 accepted:false + error，不抛 500，不影响其他条目
    const mixed = serverPush(store, {
      records: [
        { collection: 'bad', id: 'x', data: {}, updatedAt: T1, deleted: false },
        { collection: 'vehicles', id: '', data: {}, updatedAt: T1, deleted: false },
        { collection: 'vehicles', id: 'y', data: {}, updatedAt: 'not-a-date', deleted: false },
        { collection: 'vehicles', id: 'z', data: 'not-object', updatedAt: T1, deleted: false },
        { collection: 'vehicles', id: 'w', data: {}, updatedAt: T1, deleted: 'yes' },
        'not-an-object',
        { collection: 'vehicles', id: 'ok-one', data: { name: '有效' }, updatedAt: T1, deleted: false },
      ],
    });
    assert.equal(mixed.results.length, 7);
    for (let i = 0; i < 6; i += 1) {
      assert.equal(mixed.results[i].accepted, false, `第 ${i} 条应拒绝`);
      assert.equal(typeof mixed.results[i].error, 'string');
      assert.ok(mixed.results[i].error.length > 0);
    }
    assert.equal(mixed.results[6].accepted, true);
    assert.equal(mixed.results[6].record.rev, 8);
    assert.equal(store.getRow('bad', 'x'), null);

    // 顶层校验
    assert.throws(() => serverPush(store, null), AppError);
    assert.throws(() => serverPush(store, { records: 'x' }), AppError);
    const tooMany = Array.from({ length: 501 }, (_, i) => ({ collection: 'tasks', id: `t-${i}`, data: {}, updatedAt: T1, deleted: false }));
    assert.throws(() => serverPush(store, { records: tooMany }), (err) => err instanceof AppError && err.status === 400);
    // 500 条整批可接受
    const ok500 = serverPush(store, { records: tooMany.slice(0, 500) });
    assert.equal(ok500.results.length, 500);
    assert.equal(ok500.results.every((r) => r.accepted), true);
    assert.equal(ok500.cursor, 508);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('serverPull：rev 升序、分页游标、hasMore/latest、tombstone 返回、参数校验', () => {
  const { dir, store } = makeServerStore();
  try {
    // 空库
    let pull = serverPull(store, {});
    assert.deepEqual(pull.records, []);
    assert.equal(pull.cursor, 0);
    assert.equal(pull.hasMore, false);
    assert.equal(pull.latest, 0);
    assert.match(pull.serverId, /^srv-/);

    // 写入 5 条 rev 1..5，然后更新 rev 2 的记录 → rev 6，删除 rev 3 的记录 → rev 7
    serverPush(store, {
      records: [1, 2, 3, 4, 5].map((n) => ({ collection: 'tasks', id: `t-${n}`, data: { n }, updatedAt: T1, deleted: false })),
    });
    serverPush(store, { records: [{ collection: 'tasks', id: 't-2', data: { n: 2, v: 2 }, updatedAt: T2, deleted: false }] });
    serverPush(store, { records: [{ collection: 'tasks', id: 't-3', data: {}, updatedAt: T2, deleted: true }] });
    assert.equal(store.maxRev(), 7);

    pull = serverPull(store, { since: '0', limit: '500' });
    assert.equal(pull.latest, 7);
    assert.equal(pull.hasMore, false);
    assert.equal(pull.cursor, 7);
    // t-1@1, t-4@4, t-5@5, t-2@6（更新后）, t-3@7（删除后）；旧 rev 2/3 被覆盖后不再出现
    assert.deepEqual(pull.records.map((r) => r.rev), [1, 4, 5, 6, 7], '旧 rev 被更新覆盖后不再返回；按 rev 升序');
    const t3 = pull.records.find((r) => r.id === 't-3');
    assert.equal(t3.deleted, true);
    assert.deepEqual(t3.data, {});
    assert.equal(pull.records.find((r) => r.id === 't-2').data.v, 2);

    // 分页：limit=2
    const page1 = serverPull(store, { since: '0', limit: '2' });
    assert.deepEqual(page1.records.map((r) => r.rev), [1, 4]);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.cursor, 4);
    assert.equal(page1.latest, 7);
    const page2 = serverPull(store, { since: String(page1.cursor), limit: '2' });
    assert.deepEqual(page2.records.map((r) => r.rev), [5, 6]);
    assert.equal(page2.hasMore, true);
    assert.equal(page2.cursor, 6);
    const page3 = serverPull(store, { since: String(page2.cursor), limit: '2' });
    assert.deepEqual(page3.records.map((r) => r.rev), [7]);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.cursor, 7, '最后一页 cursor = latest');

    // since 超过 latest → 空页，cursor = latest
    pull = serverPull(store, { since: '999' });
    assert.deepEqual(pull.records, []);
    assert.equal(pull.cursor, 7);
    assert.equal(pull.hasMore, false);
    assert.equal(pull.latest, 7);

    // limit 上限 2000（会被夹取）；默认 500
    assert.equal(serverPull(store, { since: '0', limit: '99999' }).records.length, 5);
    assert.equal(PULL_MAX_LIMIT, 2000);
    assert.equal(serverPull(store, {}).records.length, 5);

    // 非法参数
    assert.throws(() => serverPull(store, { since: '-1' }), AppError);
    assert.throws(() => serverPull(store, { since: 'abc' }), AppError);
    assert.throws(() => serverPull(store, { since: '1.5' }), AppError);
    assert.throws(() => serverPull(store, { limit: '0' }), AppError);
    assert.throws(() => serverPull(store, { limit: 'abc' }), AppError);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('normalizePushEntry：逐字段校验', () => {
  const ok = normalizePushEntry({ collection: 'tasks', id: 't1', data: { title: 'x' }, updatedAt: '2026-12-20T06:00:00Z', deleted: false });
  assert.equal(ok.ok, true);
  assert.equal(ok.entry.updatedAt, '2026-12-20T06:00:00.000Z');
  assert.equal(ok.entry.data.id, 't1');
  assert.equal(ok.entry.deleted, false);

  const del = normalizePushEntry({ collection: 'tasks', id: 't1', updatedAt: T1, deleted: true, data: { ignored: true } });
  assert.equal(del.ok, true);
  assert.equal(del.entry.deleted, true);
  assert.deepEqual(del.entry.data, {});

  const bad = [
    null,
    [],
    {},
    { collection: 'nope', id: 'x', data: {}, updatedAt: T1 },
    { collection: 'tasks', id: '', data: {}, updatedAt: T1 },
    { collection: 'tasks', id: '   ', data: {}, updatedAt: T1 },
    { collection: 'tasks', id: 'x'.repeat(201), data: {}, updatedAt: T1 },
    { collection: 'tasks', id: 'x', data: {}, updatedAt: '2026-12-20' },
    { collection: 'tasks', id: 'x', data: {}, updatedAt: 123 },
    { collection: 'tasks', id: 'x', data: [], updatedAt: T1 },
    { collection: 'tasks', id: 'x', data: null, updatedAt: T1 },
    { collection: 'tasks', id: 'x', data: {}, updatedAt: T1, deleted: 1 },
  ];
  for (const entry of bad) {
    const res = normalizePushEntry(entry);
    assert.equal(res.ok, false, JSON.stringify(entry));
    assert.equal(typeof res.error, 'string');
  }
});

test('applyPulledRecord：本地干净覆盖、本地脏且更新则保留、tombstone、非法跳过', () => {
  const { dir, store } = makeServerStore('rmm-apply-');
  try {
    // 本地不存在 → 插入标净
    assert.equal(
      applyPulledRecord(store, { collection: 'vehicles', id: 'v1', data: { name: '远端' }, updatedAt: T2, deleted: false, rev: 10 }),
      'applied',
    );
    let row = store.getRow('vehicles', 'v1');
    assert.equal(row.dirty, false);
    assert.equal(row.rev, 10);
    assert.equal(row.updatedAt, T2);

    // 本地干净：即使远端较旧也直接覆盖
    store.upsertSyncedRecord('vehicles', 'v1', { data: { name: '本地新' }, updatedAt: T3, deleted: false, dirty: false, rev: 11 });
    assert.equal(
      applyPulledRecord(store, { collection: 'vehicles', id: 'v1', data: { name: '远端旧' }, updatedAt: T1, deleted: false, rev: 9 }),
      'applied',
    );
    assert.equal(store.getRow('vehicles', 'v1').data.name, '远端旧');
    assert.equal(store.getRow('vehicles', 'v1').dirty, false);

    // 本地脏且更大 → 保留本地（下轮再推）
    store.putLocalRecord('vehicles', 'v1', { name: '本地更新' }, { updatedAt: T3 });
    assert.equal(
      applyPulledRecord(store, { collection: 'vehicles', id: 'v1', data: { name: '远端较旧' }, updatedAt: T2, deleted: false, rev: 12 }),
      'kept',
    );
    row = store.getRow('vehicles', 'v1');
    assert.equal(row.data.name, '本地更新');
    assert.equal(row.dirty, true);
    assert.equal(row.rev, 9, '保留时不应覆盖本地已有 rev');

    // 本地脏但远端更大 → 覆盖并标净
    assert.equal(
      applyPulledRecord(store, { collection: 'vehicles', id: 'v1', data: { name: '远端更新' }, updatedAt: '2026-12-21T00:00:00.000Z', deleted: false, rev: 13 }),
      'applied',
    );
    row = store.getRow('vehicles', 'v1');
    assert.equal(row.data.name, '远端更新');
    assert.equal(row.dirty, false);
    assert.equal(row.rev, 13);

    // 同时间戳本地脏、canonical 更大 → 保留
    store.putLocalRecord('vehicles', 'v2', { name: 'B' }, { updatedAt: T2 });
    assert.equal(
      applyPulledRecord(store, { collection: 'vehicles', id: 'v2', data: { name: 'A' }, updatedAt: T2, deleted: false, rev: 14 }),
      'kept',
    );

    // 远端 tombstone：本地脏且更旧 → 覆盖为 tombstone 并标净
    store.putLocalRecord('vehicles', 'v3', { name: '将被删' }, { updatedAt: T1 });
    assert.equal(applyPulledRecord(store, { collection: 'vehicles', id: 'v3', data: {}, updatedAt: T2, deleted: true, rev: 15 }), 'applied');
    row = store.getRow('vehicles', 'v3');
    assert.equal(row.deleted, true);
    assert.deepEqual(row.data, {});
    assert.equal(row.dirty, false);
    assert.equal(store.getCollections().vehicles.some((v) => v.id === 'v3'), false);

    // 本地脏且比 tombstone 更新 → 保留
    store.putLocalRecord('vehicles', 'v4', { name: '重新创建' }, { updatedAt: T3 });
    assert.equal(applyPulledRecord(store, { collection: 'vehicles', id: 'v4', data: {}, updatedAt: T2, deleted: true, rev: 16 }), 'kept');

    // 非法远端记录 → skipped
    assert.equal(applyPulledRecord(store, null), 'skipped');
    assert.equal(applyPulledRecord(store, { collection: 'nope', id: 'x', data: {}, updatedAt: T1 }), 'skipped');
    assert.equal(applyPulledRecord(store, { collection: 'vehicles', id: '', data: {}, updatedAt: T1 }), 'skipped');
    assert.equal(applyPulledRecord(store, { collection: 'vehicles', id: 'x', data: 'bad', updatedAt: T1 }), 'skipped');
    assert.equal(applyPulledRecord(store, { collection: 'vehicles', id: 'x', data: {}, updatedAt: 'bad' }), 'skipped');
    assert.equal(store.getRow('vehicles', 'x'), null);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('ingestPrinters：字段白名单清洗（丢弃 ip/access_code/app_secret）、LWW、rev 递增', () => {
  const { dir, store } = makeServerStore('rmm-ingest-');
  try {
    const res = ingestPrinters(
      store,
      {
        printers: [
          {
            name: 'X1C-一号机',
            model: 'X1C',
            serialPrefix: '00M',
            connected: true,
            state: 'printing',
            stateLabel: '打印中',
            taskName: '任务',
            percentage: 42.6,
            remainingMinutes: 63.2,
            issues: [{ code: 'HMS_1', message: '告警', source: 'hms', severity: 2, secret: 'x' }, '纯字符串告警'],
            ip: '192.0.2.10',
            access_code: 'SECRET-ACCESS',
            app_secret: 'SECRET-APP',
            lastSeen: '2026-12-20T06:00:00.000Z',
            source: 'bambu-mqtt',
          },
          { id: 'prt-custom', name: 'P1S zqc', connected: false, state: 'offline' },
          { name: '', state: 'x' },
          'bad',
        ],
      },
      { logger: quietLogger, now: () => new Date('2026-12-20T06:00:00.000Z') },
    );
    assert.equal(res.ok, true);
    assert.equal(res.ingested, 2);
    assert.equal(res.updated, 2);
    assert.equal(res.skipped, 2);
    assert.equal(res.ids.length, 2);

    const p1 = store.getRow('printers', res.ids[0]).data;
    assert.equal(p1.id, res.ids[0]);
    assert.match(res.ids[0], /^prt-[0-9a-f]{12}$/, '未提供 id 时按 name 生成 prt-<hash>');
    assert.equal(p1.name, 'X1C-一号机');
    assert.equal(p1.percentage, 43);
    assert.equal(p1.remainingMinutes, 63);
    assert.equal(p1.lastSeen, '2026-12-20T06:00:00.000Z');
    assert.equal(p1.issues.length, 2);
    assert.deepEqual(Object.keys(p1.issues[0]).sort(), ['code', 'message', 'severity', 'source']);
    assert.equal(p1.stateLabel, '打印中');
    const text = JSON.stringify(store.getCollections());
    for (const forbidden of ['SECRET-ACCESS', 'SECRET-APP', '192.0.2.10', 'access_code', '"ip"']) {
      assert.equal(text.includes(forbidden), false, `ingest 不应保存 ${forbidden}`);
    }
    // 第二台：显式 id；未给 stateLabel 时按 state 推导；默认 source bridge
    const p3 = store.getRow('printers', 'prt-custom').data;
    assert.equal(p3.name, 'P1S zqc');
    assert.equal(p3.id, 'prt-custom');
    assert.equal(p3.connected, false);
    assert.equal(p3.state, 'offline');
    assert.equal(p3.stateLabel, '离线');
    assert.equal(p3.source, 'bridge');
    assert.equal(store.maxRev(), 2);

    // 相同内容重复上报 → 不增加 rev
    const again = ingestPrinters(store, { printers: [{ id: 'prt-custom', name: 'P1S zqc', connected: false, state: 'offline' }] }, {
      logger: quietLogger,
      now: () => new Date('2026-12-20T06:00:00.000Z'),
    });
    assert.equal(again.updated, 0);
    assert.equal(store.maxRev(), 2);

    // 较新的快照 → 接受并递增 rev
    const newer = ingestPrinters(store, { printers: [{ id: 'prt-custom', name: 'P1S zqc', connected: true, state: 'idle', stateLabel: '空闲', lastSeen: '2026-12-20T06:05:00.000Z' }] }, {
      logger: quietLogger,
      now: () => new Date('2026-12-20T06:05:00.000Z'),
    });
    assert.equal(newer.updated, 1);
    assert.equal(store.getRow('printers', 'prt-custom').data.state, 'idle');
    assert.equal(store.maxRev(), 3);

    // 非法请求
    assert.throws(() => ingestPrinters(store, null), AppError);
    assert.throws(() => ingestPrinters(store, { printers: 'x' }), AppError);
    assert.throws(() => ingestPrinters(store, { printers: Array(201).fill({}) }), AppError);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('同步客户端往返：真实临时 HTTP 服务（非 8787）推送种子、编辑、删除、远端更新与冲突拒绝', async () => {
  const dir = makeTempDir('rmm-roundtrip-');
  const serverDir = path.join(dir, 'server');
  const localDir = path.join(dir, 'local');
  const local = new Store({
    dbPath: path.join(localDir, 'local.sqlite'),
    backupDir: path.join(localDir, 'backups'),
    mode: 'local',
    logger: quietLogger,
    seed: true,
  });
  const serverApp = await startMonitorServer({
    mode: 'server',
    dataDir: serverDir,
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env: cleanEnv({ RM_SYNC_TOKEN: 'roundtrip-token', RM_TZ: 'Asia/Shanghai' }),
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
  });
  const settings = { syncServerUrl: serverApp.url, syncToken: 'roundtrip-token', autoSync: true, syncIntervalSec: 20 };
  const logger = memoryLogger();
  try {
    assert.notEqual(serverApp.port, 8787);
    // 1) 首次同步：推送 77 条种子 + 拉取
    let result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.pushed, 77);
    assert.equal(result.pulled, 77);
    assert.equal(local.countDirty(), 0);
    assert.equal(local.metaGet('last_sync_ok'), true);
    assert.equal(local.metaGet('last_sync_pushed'), 77);
    assert.equal(local.metaGet('last_sync_pulled'), 77);
    assert.equal(local.metaGet('last_sync_error'), '');
    assert.ok(local.metaGet('last_sync_at'));
    assert.equal(local.metaGet('server_id'), serverApp.store.getServerId());
    assert.equal(local.metaGet('server_cursor'), 77);
    const serverPullAll = await httpJson(serverApp.url, 'GET', '/api/sync/pull?since=0&limit=2000', { token: 'roundtrip-token' });
    assert.equal(serverPullAll.json.records.length, 77);
    assert.equal(serverPullAll.json.latest, 77);
    assert.equal(serverPullAll.json.records.find((r) => r.id === 'veh-hero').data.name, '英雄 H1');

    // 2) 无本地变更再同步 → 不推送不拉取
    result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true);
    assert.equal(result.pushed, 0);
    assert.equal(result.pulled, 0);

    // 3) 本地编辑 → 推送并拉回（清洁对齐）
    local.putLocalRecord('tasks', 'tsk-001', { title: '本地编辑后的任务', ownerId: 'mem-lin', status: '进行中' });
    assert.equal(local.countDirty(), 1);
    result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true);
    assert.equal(result.pushed, 1);
    assert.equal(result.pulled, 1);
    assert.equal(local.countDirty(), 0);
    assert.equal(serverApp.store.getRow('tasks', 'tsk-001').data.title, '本地编辑后的任务');
    assert.equal(local.metaGet('server_cursor'), 78);

    // 4) 本地删除 → tombstone 推送；服务端记录 deleted:true；本地快照不含
    local.deleteLocalRecord('vehicles', 'veh-air');
    result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true);
    assert.equal(result.pushed, 1);
    const serverTomb = serverApp.store.getRow('vehicles', 'veh-air');
    assert.equal(serverTomb.deleted, true);
    assert.deepEqual(serverTomb.data, {});
    assert.equal(local.getCollections().vehicles.some((v) => v.id === 'veh-air'), false);
    assert.equal(local.getRow('vehicles', 'veh-air').deleted, true);
    assert.equal(local.getRow('vehicles', 'veh-air').dirty, false);

    // 5) 远端更新（较新）→ 下次同步本地覆盖
    const external = await httpJson(serverApp.url, 'POST', '/api/sync/push', {
      token: 'roundtrip-token',
      body: { records: [{ collection: 'vehicles', id: 'veh-hero', data: { id: 'veh-hero', name: '远端英雄 H1', status: '测试中' }, updatedAt: '2026-12-25T00:00:00.000Z', deleted: false }] },
    });
    assert.equal(external.json.results[0].accepted, true);
    result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true);
    assert.equal(result.pushed, 0);
    assert.equal(result.pulled, 1);
    assert.equal(local.getRow('vehicles', 'veh-hero').data.name, '远端英雄 H1');

    // 6) 互相冲突：本地脏但更旧，服务端已有更新的权威记录 → 被拒后本地覆盖为权威并标净
    local.putLocalRecord('members', 'mem-chen', { name: '陈昊', role: '旧角色' }, { updatedAt: '2026-06-01T00:00:00.000Z' });
    const authoritative = await httpJson(serverApp.url, 'POST', '/api/sync/push', {
      token: 'roundtrip-token',
      body: { records: [{ collection: 'members', id: 'mem-chen', data: { id: 'mem-chen', name: '陈昊', role: '服务端新角色' }, updatedAt: '2026-12-26T00:00:00.000Z', deleted: false }] },
    });
    assert.equal(authoritative.json.results[0].accepted, true);
    result = await runSyncClient({ store: local, settings, logger });
    assert.equal(result.ok, true);
    assert.equal(result.pushed, 0, '被拒记录不计入 pushed');
    assert.equal(result.pulled, 1);
    const memRow = local.getRow('members', 'mem-chen');
    assert.equal(memRow.data.role, '服务端新角色');
    assert.equal(memRow.dirty, false);
    assert.equal(memRow.updatedAt, '2026-12-26T00:00:00.000Z');

    // 7) 令牌错误 → 401，记录失败状态但不抛异常、不泄露令牌
    const bad = await runSyncClient({ store: local, settings: { ...settings, syncToken: 'wrong-token' }, logger });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /401/);
    assert.equal(bad.error.includes('wrong-token'), false);
    assert.equal(local.metaGet('last_sync_ok'), false);
    assert.ok(local.metaGet('last_sync_error').includes('401'));

    // 8) 无法连接 → 失败状态、错误信息脱敏（令牌替换为 ***）
    const badToken = 'super-secret-sync-token';
    const failed = await runSyncClient({
      store: local,
      settings: { syncServerUrl: 'http://127.0.0.1:9', syncToken: badToken },
      logger,
      fetchImpl: async () => {
        throw new Error(`connect failed token=${badToken}`);
      },
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.includes(badToken), false);
    assert.ok(failed.error.includes('***'));
    assert.equal(local.metaGet('last_sync_ok'), false);
    assert.equal(local.metaGet('last_sync_error').includes(badToken), false);

    // 9) 未配置 / 非法 URL
    const skipped = await runSyncClient({ store: local, settings: { syncServerUrl: '' }, logger });
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.ok, false);
    const invalid = await runSyncClient({ store: local, settings: { syncServerUrl: 'ftp://example.com' }, logger });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /http\(s\)/);

    // 日志中不得出现令牌
    assert.equal(logger.lines.join('\n').includes('roundtrip-token'), false);
  } finally {
    await serverApp.close();
    local.close();
    cleanDir(dir);
  }
});

test('同步客户端：serverId 变化时重置游标并从 0 全量拉取（临时 HTTP fake server）', async () => {
  const dir = makeTempDir('rmm-serverid-');
  const store = new Store({
    dbPath: path.join(dir, 'local.sqlite'),
    backupDir: path.join(dir, 'backups'),
    mode: 'local',
    logger: quietLogger,
  });
  let phase = 'A';
  const server = await startFakeServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/sync/push') {
      sendFakeJson(res, 200, { ok: true, serverId: phase === 'A' ? 'srv-aaaaaaaaaaaaaaaa' : 'srv-bbbbbbbbbbbbbbbb', cursor: 0, results: [] });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/sync/pull') {
      const since = Number(url.searchParams.get('since') || 0);
      if (phase === 'A') {
        sendFakeJson(res, 200, {
          ok: true,
          serverId: 'srv-aaaaaaaaaaaaaaaa',
          records: [{ collection: 'tasks', id: 't-a', data: { id: 't-a', title: 'A 服务器记录' }, updatedAt: T1, deleted: false, rev: 1 }],
          cursor: 1,
          hasMore: false,
          latest: 1,
        });
        return;
      }
      // 服务器 B：旧游标 1 请求先返回 serverId 变化；重置后 since=0 返回全量
      if (since === 0) {
        sendFakeJson(res, 200, {
          ok: true,
          serverId: 'srv-bbbbbbbbbbbbbbbb',
          records: [
            { collection: 'tasks', id: 't-b1', data: { id: 't-b1', title: 'B1' }, updatedAt: T2, deleted: false, rev: 1 },
            { collection: 'tasks', id: 't-b2', data: { id: 't-b2', title: 'B2' }, updatedAt: T3, deleted: false, rev: 2 },
          ],
          cursor: 2,
          hasMore: false,
          latest: 2,
        });
        return;
      }
      sendFakeJson(res, 200, {
        ok: true,
        serverId: 'srv-bbbbbbbbbbbbbbbb',
        records: [{ collection: 'tasks', id: 't-should-not-apply', data: { id: 't-should-not-apply' }, updatedAt: T2, deleted: false, rev: 9 }],
        cursor: 9,
        hasMore: false,
        latest: 9,
      });
      return;
    }
    sendFakeJson(res, 404, { ok: false, error: 'not found' });
  });
  try {
    const settings = { syncServerUrl: server.url, syncToken: '', autoSync: true };
    // 第一轮：连接服务器 A
    let result = await runSyncClient({ store, settings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.serverId, 'srv-aaaaaaaaaaaaaaaa');
    assert.equal(store.metaGet('server_id'), 'srv-aaaaaaaaaaaaaaaa');
    assert.equal(store.metaGet('server_cursor'), 1);
    assert.equal(store.getRow('tasks', 't-a').data.title, 'A 服务器记录');
    assert.deepEqual(server.requests.map((r) => r.url), ['/api/sync/pull?since=0&limit=500']);

    // 第二轮：服务器换成 B；先以 since=1 请求 → 发现 serverId 变化 → 重置 cursor=0 → 再请求 since=0
    phase = 'B';
    server.requests.length = 0;
    result = await runSyncClient({ store, settings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.serverId, 'srv-bbbbbbbbbbbbbbbb');
    assert.equal(store.metaGet('server_id'), 'srv-bbbbbbbbbbbbbbbb');
    assert.equal(store.metaGet('server_cursor'), 2);
    const pullUrls = server.requests.filter((r) => r.url.startsWith('/api/sync/pull')).map((r) => r.url);
    assert.deepEqual(pullUrls, ['/api/sync/pull?since=1&limit=500', '/api/sync/pull?since=0&limit=500']);
    assert.equal(store.getRow('tasks', 't-b1').data.title, 'B1');
    assert.equal(store.getRow('tasks', 't-b2').data.title, 'B2');
    assert.equal(store.getRow('tasks', 't-should-not-apply'), null, 'serverId 变化响应中的记录不应被应用');
    // A 服务器记录仍保留（客户端不删除服务端没有的记录）
    assert.equal(store.getRow('tasks', 't-a').data.title, 'A 服务器记录');

    // 第三轮：同一服务器 B，从 cursor=2 拉取 → 只有 t-should-not-apply（rev 9）
    result = await runSyncClient({ store, settings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.pulled, 1);
    assert.equal(store.metaGet('server_cursor'), 9);
    assert.equal(store.getRow('tasks', 't-should-not-apply').data.id, 't-should-not-apply');
  } finally {
    await server.close();
    store.close();
    cleanDir(dir);
  }
});

test('requestRemoteBackup：本地未配置 400、远端成功返回 backup、远端失败 502 且脱敏', async () => {
  const dir = makeTempDir('rmm-remotebak-');
  await assert.rejects(() => requestRemoteBackup({ settings: { syncServerUrl: '' } }), (err) => err instanceof AppError && err.status === 400);
  await assert.rejects(() => requestRemoteBackup({ settings: { syncServerUrl: 'ftp://x' } }), (err) => err instanceof AppError && err.status === 400);

  const serverApp = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(dir, 'srv'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env: cleanEnv({ RM_SYNC_TOKEN: 'remote-tok', RM_TZ: 'Asia/Shanghai' }),
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
  });
  try {
    const ok = await requestRemoteBackup({ settings: { syncServerUrl: serverApp.url, syncToken: 'remote-tok' } });
    assert.equal(ok.ok, true);
    assert.match(ok.backup.file, /^rmmonitor-\d{8}-\d{6}\.sqlite$/);
    assert.ok(ok.backup.bytes > 0);
    // 远端确实生成了备份
    const list = await httpJson(serverApp.url, 'GET', '/api/backups', { token: 'remote-tok' });
    assert.equal(list.json.backups.some((b) => b.file === ok.backup.file), true);

    // 令牌错误 → 502，错误信息不含令牌
    await assert.rejects(
      () => requestRemoteBackup({ settings: { syncServerUrl: serverApp.url, syncToken: 'bad-remote-token' } }),
      (err) => err instanceof AppError && err.status === 502 && !err.message.includes('bad-remote-token'),
    );
    // 网络失败脱敏
    await assert.rejects(
      () =>
        requestRemoteBackup({
          settings: { syncServerUrl: 'http://127.0.0.1:9', syncToken: 'tok-xyz' },
          fetchImpl: async () => {
            throw new Error('boom tok-xyz');
          },
        }),
      (err) => err instanceof AppError && err.status === 502 && !err.message.includes('tok-xyz'),
    );
  } finally {
    await serverApp.close();
    cleanDir(dir);
  }
});

test('sanitizeErrorMessage：替换令牌、URL 凭据、压缩空白并截断', () => {
  const msg = sanitizeErrorMessage('请求 https://user:pass@example.com/x?token=abc 失败 tok-123\n换行', { syncToken: 'tok-123' });
  assert.equal(msg.includes('tok-123'), false);
  assert.equal(msg.includes('user:pass'), false);
  assert.ok(msg.includes('https://***@example.com'));
  assert.equal(msg.includes('\n'), false);
  assert.ok(sanitizeErrorMessage('x'.repeat(800)).length <= 500);
  assert.equal(canonicalJSON({ b: 1, a: 2 }), '{"a":2,"b":1}');
});
