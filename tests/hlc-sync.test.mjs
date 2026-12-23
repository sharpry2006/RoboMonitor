import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.mjs';
import {
  SyncClient,
  applyPulledRecord,
  mergeRecordFields,
  normalizePushEntry,
  normalizeSyncPeers,
  runSyncClient,
  serverPull,
  serverPush,
} from '../src/sync.mjs';
import { startMonitorServer } from '../src/server.mjs';
import {
  AppError,
  compareHlc,
  formatHlc,
  parseHlc,
  receiveHlc,
  tickHlc,
} from '../src/util.mjs';
import {
  cleanDir,
  cleanEnv,
  createWebFixture,
  httpJson,
  makeTempDir,
  quietLogger,
  rawRequest,
} from './helpers.mjs';

const FAKE_LAUNCHER = {
  detectApps: () => ({ solidworks: { found: false, path: '' }, bambustudio: { found: false, path: '' } }),
  launchTarget: ({ target }) => ({ ok: true, message: `已启动 ${target}`, target }),
};

async function startLocalApp(overrides = {}) {
  const dir = overrides.dir || makeTempDir('rmm-hlc-local-');
  const webDir = overrides.webDir || createWebFixture(dir);
  const dataDir = path.join(dir, 'data');
  const bambuDir = overrides.bambuDir || path.join(dir, 'bambu');
  mkdirSync(bambuDir, { recursive: true });
  const env = cleanEnv({
    RM_BAMBU_DATA_DIR: bambuDir,
    RM_BAMBU_MQTT: '0',
    RM_BAMBU_AUTO_IMPORT: '0',
    ...(overrides.env || {}),
  });
  const app = await startMonitorServer({
    mode: 'local',
    dataDir,
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env,
    webDir,
    logger: quietLogger,
    launcher: FAKE_LAUNCHER,
    platform: 'linux',
    scanRegistry: false,
    skipDetect: true,
    fetchImpl: overrides.fetchImpl,
  });
  return { app, dir, base: app.url };
}

async function startServerApp(prefix = 'rmm-hlc-server-', token = 'peer-token') {
  const dir = makeTempDir(prefix);
  const app = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(dir, 'data'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env: cleanEnv({ RM_SYNC_TOKEN: token, RM_TZ: 'Asia/Shanghai' }),
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
  });
  return { app, dir, token, base: app.url };
}

function makeServerStore(prefix = 'rmm-hlc-store-') {
  const dir = makeTempDir(prefix);
  const store = new Store({
    dbPath: path.join(dir, 'server.sqlite'),
    backupDir: path.join(dir, 'backups'),
    mode: 'server',
    logger: quietLogger,
  });
  return { dir, store };
}

function makeLocalStore(prefix = 'rmm-hlc-localstore-', extra = {}) {
  const dir = extra.dir || makeTempDir(prefix);
  const store = new Store({
    dbPath: path.join(dir, 'local.sqlite'),
    backupDir: path.join(dir, 'backups'),
    mode: 'local',
    logger: quietLogger,
    ...extra,
  });
  return { dir, store };
}

test('HLC：格式/解析、时钟倒退仍单调、因果推进、counter 进位与确定性平局', () => {
  assert.equal(formatHlc({ ts: 1700000000123, counter: 7, node: 'dev-a' }), '1700000000123-0007-dev-a');
  assert.deepEqual(parseHlc('1700000000123-0007-dev-a'), { ts: 1700000000123, counter: 7, node: 'dev-a' });
  assert.deepEqual(parseHlc(' 1000-0000-node.with-dash  '), { ts: 1000, counter: 0, node: 'node.with-dash' });
  for (const bad of ['', '   ', null, undefined, 123, 'not-hlc', '1000-00-a', '1000-0000-', '-1-0000-a', '1000-10000-a']) {
    assert.equal(parseHlc(bad), null, `非法 HLC 应返回 null：${String(bad)}`);
  }
  // 空值/非法值不抛异常
  assert.ok(parseHlc(formatHlc({})));
  assert.ok(parseHlc(formatHlc()));
  assert.ok(parseHlc(formatHlc({ ts: 'bad', counter: -5, node: '' })));

  // 比较：ts 数值优先（非字典序）、counter 数值、node 字典序；非法/空值排后
  assert.ok(compareHlc('999-0000-a', '1000-0000-a') < 0);
  assert.ok(compareHlc('1000-0002-a', '1000-0010-a') < 0);
  assert.ok(compareHlc('1000-0000-a', '1000-0000-b') < 0);
  assert.equal(compareHlc('1000-0000-a', '1000-0000-a'), 0);
  const valid = '1000-0000-a';
  assert.ok(compareHlc(valid, '') < 0, '空值应排在合法值之后');
  assert.ok(compareHlc('', valid) > 0);
  assert.ok(compareHlc('bad', valid) > 0);
  assert.equal(compareHlc('', ''), 0);

  // tickHlc：首次、同毫秒递增、系统时钟倒退仍严格递增
  const first = tickHlc('', 1000, 'node-a');
  assert.equal(first, '1000-0000-node-a');
  const second = tickHlc(first, 1000, 'node-a');
  assert.equal(second, '1000-0001-node-a');
  assert.ok(compareHlc(second, first) > 0);
  const rolledBack = tickHlc(second, 500, 'node-a');
  assert.equal(rolledBack, '1000-0002-node-a', '时钟倒退仍保持单调递增');
  assert.ok(compareHlc(rolledBack, second) > 0);
  const jumped = tickHlc(rolledBack, 5000, 'node-b');
  assert.equal(jumped, '5000-0000-node-b', '物理时钟领先时重置 counter');

  // counter 上限进位：9998 -> 9999 进位为 ts + 1, counter = 0
  const nearMax = formatHlc({ ts: 1000, counter: 9998, node: 'node-a' });
  assert.equal(tickHlc(nearMax, 1000, 'node-a'), '1001-0000-node-a');
  assert.equal(formatHlc({ ts: 1000, counter: 9999, node: 'node-a' }), '1001-0000-node-a');
  assert.equal(parseHlc('1001-0000-node-a').counter, 0);

  // receiveHlc：严格大于本地、远端与 nowMs
  const local = '1000-0002-node-a';
  const remote = '1200-0003-node-b';
  const recv = receiveHlc(local, remote, 500, 'node-c');
  assert.equal(recv, '1200-0004-node-c');
  assert.ok(compareHlc(recv, local) > 0);
  assert.ok(compareHlc(recv, remote) > 0);
  assert.equal(receiveHlc(local, remote, 2000, 'node-c'), '2000-0000-node-c');
  assert.equal(receiveHlc('1200-0005-node-a', '1200-0008-node-b', 100, 'node-c'), '1200-0009-node-c');
  assert.equal(receiveHlc('', '', 1500, 'node-c'), '1500-0000-node-c');
  assert.ok(parseHlc(receiveHlc(undefined, null, undefined, undefined)));

  // 确定性平局裁决
  const a = '1000-0000-node-a';
  const b = '1000-0000-node-b';
  assert.equal(compareHlc(a, b), compareHlc(a, b));
  assert.ok(compareHlc(a, b) < 0);
  assert.ok(compareHlc(b, a) > 0);
});

test('mergeRecordFields：veh-hero 并发改 progress.mechanical 与 progress.electrical 无损合并（0 冲突）', () => {
  const baseHlc = formatHlc({ ts: 1000, counter: 0, node: 'base' });
  const hlcA = formatHlc({ ts: 2000, counter: 0, node: 'dev-a' });
  const hlcB = formatHlc({ ts: 3000, counter: 0, node: 'dev-b' });
  const baseProgress = { mechanical: 86, electrical: 78, algorithm: 64, hardware: 72 };
  const baseData = {
    id: 'veh-hero',
    name: '英雄 H1',
    status: '联调中',
    progress: baseProgress,
    standardParts: [{ id: 'part-1', name: '电机', qty: 4 }],
  };
  const baseFieldMeta = {
    id: baseHlc,
    name: baseHlc,
    status: baseHlc,
    progress: baseHlc,
    'progress.mechanical': baseHlc,
    'progress.electrical': baseHlc,
    'progress.algorithm': baseHlc,
    'progress.hardware': baseHlc,
    standardParts: baseHlc,
  };
  const local = {
    collection: 'vehicles',
    id: 'veh-hero',
    updatedAt: '2026-12-20T00:00:02.000Z',
    deleted: false,
    hlc: hlcA,
    data: { ...baseData, progress: { ...baseProgress, mechanical: 90 } },
    fieldMeta: { ...baseFieldMeta, progress: hlcA, 'progress.mechanical': hlcA },
  };
  const remote = {
    collection: 'vehicles',
    id: 'veh-hero',
    updatedAt: '2026-12-20T00:00:03.000Z',
    deleted: false,
    hlc: hlcB,
    data: { ...baseData, progress: { ...baseProgress, electrical: 85 } },
    fieldMeta: { ...baseFieldMeta, progress: hlcB, 'progress.electrical': hlcB },
  };

  const merged = mergeRecordFields(local, remote);
  assert.equal(merged.conflicts.length, 0, '改不同叶子字段不应产生冲突');
  assert.deepEqual(merged.data.progress, { mechanical: 90, electrical: 85, algorithm: 64, hardware: 72 });
  assert.equal(merged.data.name, '英雄 H1');
  assert.equal(merged.winner, 'merged');
  assert.equal(merged.updatedAt, '2026-12-20T00:00:03.000Z');
  assert.equal(merged.fieldMeta['progress.mechanical'], hlcA);
  assert.equal(merged.fieldMeta['progress.electrical'], hlcB);
  assert.equal(merged.fieldMeta['progress.algorithm'], baseHlc);
  // 反序调用同样无损且 0 冲突
  const reversed = mergeRecordFields(remote, local);
  assert.equal(reversed.conflicts.length, 0);
  assert.deepEqual(reversed.data.progress, merged.data.progress);

  // Store 级别双设备并发编辑 + serverPush 融合（merged: true、权威 record 回传）
  const server = makeServerStore('rmm-hlc-push-');
  const deviceA = makeLocalStore('rmm-hlc-dev-a-', { seed: true, now: () => new Date('2026-12-21T10:00:00.000Z') });
  const deviceB = makeLocalStore('rmm-hlc-dev-b-', { seed: true, now: () => new Date('2026-12-21T11:00:00.000Z') });
  try {
    const baseRowA = deviceA.store.getRow('vehicles', 'veh-hero');
    deviceA.store.putLocalRecord(
      'vehicles',
      'veh-hero',
      { ...baseRowA.data, progress: { ...baseRowA.data.progress, mechanical: 90 } },
      { updatedAt: '2026-12-21T10:00:00.000Z' },
    );
    const baseRowB = deviceB.store.getRow('vehicles', 'veh-hero');
    deviceB.store.putLocalRecord(
      'vehicles',
      'veh-hero',
      { ...baseRowB.data, progress: { ...baseRowB.data.progress, electrical: 85 } },
      { updatedAt: '2026-12-21T11:00:00.000Z' },
    );
    const recA = deviceA.store.dirtySyncRecords().find((r) => r.collection === 'vehicles' && r.id === 'veh-hero');
    const recB = deviceB.store.dirtySyncRecords().find((r) => r.collection === 'vehicles' && r.id === 'veh-hero');
    assert.ok(recA.hlc && recA.fieldMeta['progress.mechanical']);
    assert.ok(recB.hlc && recB.fieldMeta['progress.electrical']);
    // 未修改字段保留原 HLC（seed 旧时间转换的 legacy HLC），仅变更叶子推进新 HLC
    assert.notEqual(recA.fieldMeta['progress.mechanical'], recA.fieldMeta['progress.electrical']);
    assert.equal(recA.fieldMeta['progress.algorithm'], recA.fieldMeta['progress.hardware']);

    const pushA = serverPush(server.store, { clientId: 'dev-a', records: [recA] });
    assert.equal(pushA.results[0].accepted, true);
    assert.equal(pushA.results[0].merged, undefined);
    const pushB = serverPush(server.store, { clientId: 'dev-b', records: [recB] });
    assert.equal(pushB.results[0].accepted, true);
    assert.equal(pushB.results[0].merged, true, '字段融合时应返回 merged: true');
    assert.equal(pushB.results[0].record.data.progress.mechanical, 90);
    assert.equal(pushB.results[0].record.data.progress.electrical, 85);
    assert.ok(pushB.results[0].record.hlc);
    assert.ok(pushB.results[0].record.fieldMeta);
    assert.equal(server.store.listSyncConflicts().length, 0);
    const serverRow = server.store.getRow('vehicles', 'veh-hero');
    assert.equal(serverRow.data.progress.mechanical, 90);
    assert.equal(serverRow.data.progress.electrical, 85);
    assert.equal(JSON.stringify(server.store.getCollections()).includes('mechanical'), true);
  } finally {
    server.store.close();
    deviceA.store.close();
    deviceB.store.close();
    cleanDir(server.dir);
    cleanDir(deviceA.dir);
    cleanDir(deviceB.dir);
  }
});

test('mergeRecordFields：standardParts / checklist 双端各新增子项合并保留全部子项', () => {
  const baseHlc = formatHlc({ ts: 1000, counter: 0, node: 'base' });
  const hlcA = formatHlc({ ts: 2000, counter: 0, node: 'dev-a' });
  const hlcB = formatHlc({ ts: 3000, counter: 0, node: 'dev-b' });
  const baseData = {
    id: 'veh-arr',
    name: '数组测试车',
    standardParts: [
      { id: 'part-1', name: 'M3508', qty: 4 },
      { id: 'part-2', name: 'C620', qty: 4 },
    ],
    checklist: [{ id: 'chk-1', label: '底盘检查', done: false }],
  };
  const baseMeta = {
    id: baseHlc,
    name: baseHlc,
    standardParts: baseHlc,
    checklist: baseHlc,
  };
  const local = {
    collection: 'vehicles',
    id: 'veh-arr',
    updatedAt: '2026-12-20T00:01:00.000Z',
    deleted: false,
    hlc: hlcA,
    data: {
      ...baseData,
      standardParts: [...baseData.standardParts, { id: 'part-a', name: '本地新增电机', qty: 1 }],
      checklist: [...baseData.checklist, { id: 'chk-a', label: '本地检录项', done: false }],
    },
    fieldMeta: { ...baseMeta, standardParts: hlcA, checklist: hlcA },
  };
  const remote = {
    collection: 'vehicles',
    id: 'veh-arr',
    updatedAt: '2026-12-20T00:02:00.000Z',
    deleted: false,
    hlc: hlcB,
    data: {
      ...baseData,
      standardParts: [...baseData.standardParts, { id: 'part-b', name: '远端新增电机', qty: 2 }],
      checklist: [...baseData.checklist, { id: 'chk-b', label: '远端检录项', done: true }],
    },
    fieldMeta: { ...baseMeta, standardParts: hlcB, checklist: hlcB },
  };
  const merged = mergeRecordFields(local, remote);
  assert.equal(merged.conflicts.length, 0);
  assert.deepEqual(merged.data.standardParts.map((item) => item.id), ['part-1', 'part-2', 'part-a', 'part-b']);
  assert.deepEqual(merged.data.checklist.map((item) => item.id), ['chk-1', 'chk-a', 'chk-b']);
  assert.equal(merged.data.checklist.find((item) => item.id === 'chk-b').done, true);

  // 同一子项 id 内容并发冲突：取 HLC 较新者并输出冲突条目
  const sameIdLocal = {
    ...local,
    data: {
      ...local.data,
      standardParts: baseData.standardParts.map((item) =>
        item.id === 'part-1' ? { ...item, name: '本地改名的 M3508' } : item,
      ),
    },
  };
  const sameIdRemote = {
    ...remote,
    data: {
      ...remote.data,
      standardParts: baseData.standardParts.map((item) =>
        item.id === 'part-1' ? { ...item, name: '远端改名的 M3508' } : item,
      ),
    },
  };
  const conflictMerge = mergeRecordFields(sameIdLocal, sameIdRemote);
  const part1 = conflictMerge.data.standardParts.find((item) => item.id === 'part-1');
  assert.equal(part1.name, '远端改名的 M3508', 'HLC 较新的远端胜出');
  assert.equal(conflictMerge.conflicts.length, 1);
  assert.equal(conflictMerge.conflicts[0].field, 'standardParts.part-1');
  assert.equal(conflictMerge.conflicts[0].winner, 'remote');
});

test('同字段冲突：serverPush 写入 sync_conflicts、GET /api/sync/conflicts、apply_loser/dismiss 与权限', async () => {
  const ctx = await startLocalApp();
  try {
    const store = ctx.app.store;
    const baseRow = store.putLocalRecord(
      'vehicles',
      'veh-conflict',
      {
        name: '冲突测试车',
        progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 50 },
        standardParts: [],
      },
      { updatedAt: '2026-12-20T00:00:00.000Z' },
    );
    const baseHlc = baseRow.hlc;
    assert.ok(parseHlc(baseHlc));
    const baseData = baseRow.data;
    const baseMeta = baseRow.fieldMeta;
    assert.ok(baseMeta['progress.mechanical']);
    assert.ok(baseMeta.name);

    const makePeerRecord = ({ node, ts, dataPatch, metaPatch }) => {
      const hlc = formatHlc({ ts, counter: 0, node });
      const updatedAt = new Date(ts).toISOString();
      return {
        collection: 'vehicles',
        id: 'veh-conflict',
        data: { ...baseData, ...dataPatch },
        updatedAt,
        deleted: false,
        hlc,
        fieldMeta: { ...baseMeta, ...metaPatch },
      };
    };

    const tsA = Date.parse('2026-12-21T00:00:00.000Z');
    const tsB = Date.parse('2026-12-21T01:00:00.000Z');
    const recA = makePeerRecord({
      node: 'dev-a',
      ts: tsA,
      dataPatch: { progress: { ...baseData.progress, mechanical: 90 } },
      metaPatch: { progress: formatHlc({ ts: tsA, counter: 0, node: 'dev-a' }), 'progress.mechanical': formatHlc({ ts: tsA, counter: 0, node: 'dev-a' }) },
    });
    const recB = makePeerRecord({
      node: 'dev-b',
      ts: tsB,
      dataPatch: { progress: { ...baseData.progress, mechanical: 95 } },
      metaPatch: { progress: formatHlc({ ts: tsB, counter: 0, node: 'dev-b' }), 'progress.mechanical': formatHlc({ ts: tsB, counter: 0, node: 'dev-b' }) },
    });
    const pushA = serverPush(store, { records: [recA] });
    assert.equal(pushA.results[0].accepted, true);
    assert.equal(store.listSyncConflicts().length, 0);
    const pushB = serverPush(store, { records: [recB] });
    assert.equal(pushB.results[0].accepted, true);
    assert.equal(pushB.results[0].record.data.progress.mechanical, 95);
    assert.equal(store.getRow('vehicles', 'veh-conflict').data.progress.mechanical, 95);

    const conflicts = store.listSyncConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(store.countUnresolvedConflicts(), 1);
    const conflict = conflicts[0];
    assert.equal(conflict.collection, 'vehicles');
    assert.equal(conflict.recordId, 'veh-conflict');
    assert.equal(conflict.field, 'progress.mechanical');
    assert.equal(conflict.localVal, '90');
    assert.equal(conflict.remoteVal, '95');
    assert.equal(conflict.localHlc, recA.hlc);
    assert.equal(conflict.remoteHlc, recB.hlc);
    assert.equal(conflict.winner, 'remote');
    assert.equal(conflict.resolved, false);

    // GET /api/sync/conflicts + 同步状态未解决冲突数
    let res = await httpJson(ctx.base, 'GET', '/api/sync/conflicts');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.items.length, 1);
    assert.equal(res.json.unresolvedCount, 1);
    assert.equal(res.json.items[0].id, conflict.id);
    const status = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(status.json.status.conflictCount, 1);

    // apply_loser：败方（本地 90）写回对应字段，标 dirty=1 并推进新 HLC
    const beforeApplyHlc = store.getRow('vehicles', 'veh-conflict').hlc;
    res = await httpJson(ctx.base, 'POST', `/api/sync/conflicts/${conflict.id}/resolve`, {
      body: { choice: 'apply_loser' },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.conflict.resolved, true);
    assert.equal(res.json.record.data.progress.mechanical, 90);
    assert.equal(res.json.record.dirty, true);
    const rowAfterApply = store.getRow('vehicles', 'veh-conflict');
    assert.equal(rowAfterApply.data.progress.mechanical, 90);
    assert.equal(rowAfterApply.dirty, true);
    assert.ok(compareHlc(rowAfterApply.hlc, beforeApplyHlc) > 0, 'apply_loser 应推进新 HLC');
    assert.equal(store.countUnresolvedConflicts(), 0);
    res = await httpJson(ctx.base, 'GET', '/api/sync/conflicts');
    assert.equal(res.json.items.length, 0);
    assert.equal(res.json.unresolvedCount, 0);
    res = await httpJson(ctx.base, 'GET', '/api/sync/conflicts?includeResolved=true');
    assert.equal(res.json.items.length, 1);
    assert.equal(res.json.items[0].resolved, true);
    // 非法 choice / 不存在 id
    assert.equal((await httpJson(ctx.base, 'POST', `/api/sync/conflicts/${conflict.id}/resolve`, { body: { choice: 'bogus' } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/sync/conflicts/999999/resolve', { body: { choice: 'keep' } })).status, 404);

    // 第二处冲突：同一顶层字段 name 双边并发修改
    const currentRow = store.getRow('vehicles', 'veh-conflict');
    const tsC = Date.parse('2026-12-22T00:00:00.000Z');
    const tsD = Date.parse('2026-12-22T01:00:00.000Z');
    const hlcC = formatHlc({ ts: tsC, counter: 0, node: 'dev-c' });
    const hlcD = formatHlc({ ts: tsD, counter: 0, node: 'dev-d' });
    const peerC = {
      collection: 'vehicles',
      id: 'veh-conflict',
      data: { ...currentRow.data, name: '名称 C' },
      updatedAt: new Date(tsC).toISOString(),
      deleted: false,
      hlc: hlcC,
      fieldMeta: { ...currentRow.fieldMeta, name: hlcC },
    };
    const peerD = {
      collection: 'vehicles',
      id: 'veh-conflict',
      data: { ...currentRow.data, name: '名称 D' },
      updatedAt: new Date(tsD).toISOString(),
      deleted: false,
      hlc: hlcD,
      fieldMeta: { ...currentRow.fieldMeta, name: hlcD },
    };
    assert.equal(serverPush(store, { records: [peerC] }).results[0].accepted, true);
    assert.equal(serverPush(store, { records: [peerD] }).results[0].accepted, true);
    assert.equal(store.getRow('vehicles', 'veh-conflict').data.name, '名称 D');
    const second = store.listSyncConflicts();
    assert.equal(second.length, 1);
    assert.equal(second[0].field, 'name');
    assert.equal(second[0].winner, 'remote');

    // 启用认证：冲突读取需登录、解决仅 admin/lead；dismiss 仅标记已解决
    const setup = await httpJson(ctx.base, 'POST', '/api/auth/setup', {
      body: { username: 'admin', password: 'admin-pass-123', displayName: '管理员' },
    });
    assert.equal(setup.status, 200, setup.text);
    const adminToken = setup.json.token;
    const createUser = async (username, role) => {
      const r = await httpJson(ctx.base, 'POST', '/api/auth/users', {
        token: adminToken,
        body: { username, password: `${username}-pass-123`, role },
      });
      assert.equal(r.status, 200, r.text);
      return r.json.user;
    };
    await createUser('member01', 'member');
    await createUser('lead01', 'lead');
    const login = async (username) => {
      const r = await httpJson(ctx.base, 'POST', '/api/auth/login', {
        body: { username, password: `${username}-pass-123` },
      });
      assert.equal(r.status, 200, r.text);
      return r.json.token;
    };
    const memberToken = await login('member01');
    const leadToken = await login('lead01');

    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/conflicts')).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/conflicts', { token: memberToken })).status, 200);
    let r = await httpJson(ctx.base, 'POST', `/api/sync/conflicts/${second[0].id}/resolve`, {
      token: memberToken,
      body: { choice: 'dismiss' },
    });
    assert.equal(r.status, 403);
    r = await httpJson(ctx.base, 'POST', `/api/sync/conflicts/${second[0].id}/resolve`, {
      token: leadToken,
      body: { choice: 'dismiss' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.conflict.resolved, true);
    assert.equal('record' in r.json, false, 'dismiss 不写回败方值');
    assert.equal(store.getRow('vehicles', 'veh-conflict').data.name, '名称 D');
    assert.equal(store.countUnresolvedConflicts(), 0);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('向后兼容：无 hlc/fieldMeta 的老客户端推送仍走 compareLww，旧 envelope 字段不变', () => {
  const { dir, store } = makeServerStore('rmm-hlc-legacy-');
  const T1 = '2026-12-20T06:00:00.000Z';
  const T2 = '2026-12-20T06:00:01.000Z';
  try {
    // 老客户端首推（无 hlc/fieldMeta）
    const first = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-old', data: { name: '老客户端' }, updatedAt: T1, deleted: false }],
    });
    assert.equal(first.results[0].accepted, true);
    assert.deepEqual(Object.keys(first.results[0].record).sort(), [
      'collection', 'data', 'deleted', 'id', 'rev', 'updatedAt',
    ]);
    // 幂等重复推送
    const second = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-old', data: { name: '老客户端' }, updatedAt: T1, deleted: false }],
    });
    assert.equal(second.results[0].accepted, true);
    assert.equal(second.cursor, 1);
    // 旧数据被拒
    const stale = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-old', data: { name: '更旧' }, updatedAt: '2026-12-19T00:00:00.000Z', deleted: false }],
    });
    assert.equal(stale.results[0].accepted, false);
    assert.equal(stale.results[0].record.data.name, '老客户端');

    // 新客户端推送带 hlc/fieldMeta
    const hlcNew = formatHlc({ ts: Date.parse(T2), counter: 0, node: 'dev-new' });
    const newPush = serverPush(store, {
      records: [{
        collection: 'vehicles',
        id: 'veh-new',
        data: { name: '新客户端' },
        updatedAt: T2,
        deleted: false,
        hlc: hlcNew,
        fieldMeta: { name: hlcNew },
      }],
    });
    assert.equal(newPush.results[0].accepted, true);
    assert.equal(newPush.results[0].record.hlc, hlcNew);
    assert.deepEqual(newPush.results[0].record.fieldMeta, { name: hlcNew });
    const pulled = serverPull(store, { since: 0 });
    const pulledOld = pulled.records.find((r) => r.id === 'veh-old');
    const pulledNew = pulled.records.find((r) => r.id === 'veh-new');
    assert.deepEqual(Object.keys(pulledOld).sort(), ['collection', 'data', 'deleted', 'id', 'rev', 'updatedAt']);
    assert.equal(pulledNew.hlc, hlcNew);
    assert.deepEqual(pulledNew.fieldMeta, { name: hlcNew });

    // 老客户端以更新 updatedAt 覆盖新记录 → 接受并清空元数据
    const legacyNewer = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-new', data: { name: '老客户端覆盖' }, updatedAt: '2026-12-21T00:00:00.000Z', deleted: false }],
    });
    assert.equal(legacyNewer.results[0].accepted, true);
    assert.equal(legacyNewer.results[0].record.data.name, '老客户端覆盖');
    const overwritten = store.getRow('vehicles', 'veh-new');
    assert.equal(overwritten.hlc, '');
    assert.deepEqual(overwritten.fieldMeta, {});
    // 老客户端以更旧 updatedAt 推送被拒（记录级 compareLww）
    const legacyStale = serverPush(store, {
      records: [{ collection: 'vehicles', id: 'veh-new', data: { name: '老客户端更旧' }, updatedAt: T1, deleted: false }],
    });
    assert.equal(legacyStale.results[0].accepted, false);

    // normalizePushEntry：可选字段校验
    const okLegacy = normalizePushEntry({ collection: 'tasks', id: 't1', data: {}, updatedAt: T1, deleted: false });
    assert.equal(okLegacy.ok, true);
    assert.equal(okLegacy.entry.hlc, '');
    assert.deepEqual(okLegacy.entry.fieldMeta, {});
    const okMeta = normalizePushEntry({
      collection: 'tasks',
      id: 't1',
      data: {},
      updatedAt: T1,
      deleted: false,
      hlc: hlcNew,
      fieldMeta: { title: hlcNew },
    });
    assert.equal(okMeta.ok, true);
    assert.equal(okMeta.entry.hlc, hlcNew);
    assert.deepEqual(okMeta.entry.fieldMeta, { title: hlcNew });
    const tooManyKeys = {};
    for (let i = 0; i < 201; i += 1) tooManyKeys[`k${i}`] = hlcNew;
    const badEntries = [
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, hlc: 123 },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, hlc: 'not-hlc' },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, hlc: '1'.repeat(130) },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, fieldMeta: [] },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, fieldMeta: { title: 'bad' } },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, fieldMeta: { title: 42 } },
      { collection: 'tasks', id: 't1', data: {}, updatedAt: T1, fieldMeta: tooManyKeys },
    ];
    for (const entry of badEntries) {
      const res = normalizePushEntry(entry);
      assert.equal(res.ok, false, JSON.stringify(entry).slice(0, 120));
      assert.equal(typeof res.error, 'string');
    }
    const mixed = serverPush(store, {
      records: [
        ...badEntries,
        { collection: 'vehicles', id: 'veh-old', data: { name: '老客户端' }, updatedAt: T1, deleted: false },
      ],
    });
    assert.equal(mixed.results.length, badEntries.length + 1);
    for (let i = 0; i < badEntries.length; i += 1) {
      assert.equal(mixed.results[i].accepted, false);
      assert.match(mixed.results[i].error, /hlc|fieldMeta/);
    }
    assert.equal(mixed.results[badEntries.length].accepted, true);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('applyPulledRecord：本地脏 + 远端带 HLC 时字段融合保留 dirty，同字段冲突留痕', () => {
  const dir = makeTempDir('rmm-hlc-pull-');
  const store = new Store({
    dbPath: path.join(dir, 'local.sqlite'),
    backupDir: path.join(dir, 'backups'),
    mode: 'local',
    logger: quietLogger,
    now: () => new Date('2026-12-21T10:00:00.000Z'),
  });
  try {
    const baseRow = store.putLocalRecord(
      'vehicles',
      'veh-pull',
      { name: '拉取车', progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 50 } },
      { updatedAt: '2026-12-20T00:00:00.000Z' },
    );
    const baseMeta = baseRow.fieldMeta;
    const baseData = baseRow.data;
    store.putLocalRecord(
      'vehicles',
      'veh-pull',
      { ...baseData, progress: { ...baseData.progress, mechanical: 90 } },
      { updatedAt: '2026-12-21T10:00:00.000Z' },
    );
    const localRow = store.getRow('vehicles', 'veh-pull');
    assert.equal(localRow.dirty, true);
    assert.ok(localRow.fieldMeta['progress.mechanical']);

    // 远端并发改 electrical：本地脏 + 远端带元数据 → 无损融合且保持 dirty 待推送
    const hlcB = formatHlc({ ts: Date.parse('2026-12-21T11:00:00.000Z'), counter: 0, node: 'dev-remote' });
    const remoteFuse = {
      collection: 'vehicles',
      id: 'veh-pull',
      data: { ...baseData, progress: { ...baseData.progress, electrical: 85 } },
      updatedAt: '2026-12-21T11:00:00.000Z',
      deleted: false,
      rev: 5,
      hlc: hlcB,
      fieldMeta: { ...baseMeta, progress: hlcB, 'progress.electrical': hlcB },
    };
    assert.equal(applyPulledRecord(store, remoteFuse), 'applied');
    const fused = store.getRow('vehicles', 'veh-pull');
    assert.equal(fused.data.progress.mechanical, 90);
    assert.equal(fused.data.progress.electrical, 85);
    assert.equal(fused.dirty, true, '融合结果应保留 dirty 等待推送');
    assert.equal(store.listSyncConflicts().length, 0);

    // 远端并发改同一字段 mechanical（HLC 较新）：远端胜出并写入冲突
    const hlcC = formatHlc({ ts: Date.parse('2026-12-21T12:00:00.000Z'), counter: 0, node: 'dev-remote2' });
    const remoteConflict = {
      collection: 'vehicles',
      id: 'veh-pull',
      data: { ...baseData, progress: { ...baseData.progress, mechanical: 95, electrical: 85 } },
      updatedAt: '2026-12-21T12:00:00.000Z',
      deleted: false,
      rev: 6,
      hlc: hlcC,
      fieldMeta: { ...baseMeta, progress: hlcC, 'progress.mechanical': hlcC },
    };
    assert.equal(applyPulledRecord(store, remoteConflict), 'applied');
    const conflicted = store.getRow('vehicles', 'veh-pull');
    assert.equal(conflicted.data.progress.mechanical, 95);
    assert.equal(conflicted.data.progress.electrical, 85);
    const conflicts = store.listSyncConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].field, 'progress.mechanical');
    assert.equal(conflicts[0].localVal, '90');
    assert.equal(conflicts[0].remoteVal, '95');
    assert.equal(conflicts[0].winner, 'remote');
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('旧数据库迁移与旧快照 restoreBackup 兼容（无 hlc/field_meta 列）', () => {
  const dir = makeTempDir('rmm-hlc-migrate-');
  const dbPath = path.join(dir, 'old.sqlite');
  const backupDir = path.join(dir, 'backups');
  const snapshotName = 'rmmonitor-20200101-000000.sqlite';
  try {
    // 1) 旧库（records 无 hlc/field_meta，无 sync_conflicts）打开自动迁移
    {
      const db = new DatabaseSync(dbPath);
      try {
        db.exec(`
          CREATE TABLE records (
            collection TEXT NOT NULL,
            id TEXT NOT NULL,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 0,
            rev INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (collection, id)
          );
          CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE local_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev)
          VALUES ('vehicles', 'veh-legacy', '{"id":"veh-legacy","name":"旧库车辆"}', '2026-01-01T00:00:00.000Z', 0, 1, 0);
        `);
      } finally {
        db.close();
      }
      const store = new Store({ dbPath, backupDir, logger: quietLogger, mode: 'local' });
      try {
        const columns = new Set(store.db.prepare('PRAGMA table_info(records)').all().map((c) => c.name));
        assert.equal(columns.has('hlc'), true);
        assert.equal(columns.has('field_meta'), true);
        const tables = new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
        assert.equal(tables.has('sync_conflicts'), true);
        const oldRow = store.getRow('vehicles', 'veh-legacy');
        assert.equal(oldRow.data.name, '旧库车辆');
        assert.equal(oldRow.hlc, '');
        assert.deepEqual(oldRow.fieldMeta, {});
        // 迁移后继续写入会生成 HLC 元数据
        const saved = store.putLocalRecord('vehicles', 'veh-legacy', { ...oldRow.data, name: '旧库车辆改名' });
        assert.ok(parseHlc(saved.hlc));
        assert.ok(parseHlc(saved.fieldMeta.name));
        assert.equal(store.listSyncConflicts().length, 0);
      } finally {
        store.close();
      }
    }

    // 2) 旧快照（无 hlc/field_meta 列）restoreBackup 自动回退 '' / '{}'
    mkdirSync(backupDir, { recursive: true });
    const snapshotPath = path.join(backupDir, snapshotName);
    {
      const snap = new DatabaseSync(snapshotPath);
      try {
        snap.exec(`
          CREATE TABLE records (
            collection TEXT NOT NULL,
            id TEXT NOT NULL,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 0,
            rev INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (collection, id)
          );
        `);
        snap.prepare('INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev) VALUES (?, ?, ?, ?, 0, 1, 0)').run(
          'vehicles',
          'veh-old-snap',
          JSON.stringify({ id: 'veh-old-snap', name: '旧快照车辆' }),
          '2026-02-02T00:00:00.000Z',
        );
      } finally {
        snap.close();
      }
    }
    const store = new Store({ dbPath, backupDir, logger: quietLogger, mode: 'local' });
    try {
      const result = store.restoreBackup(snapshotName);
      assert.equal(result.ok, true);
      assert.equal(result.restored, 1);
      assert.ok(result.backup && result.backup.file);
      assert.equal(store.getRow('vehicles', 'veh-legacy'), null);
      const restored = store.getRow('vehicles', 'veh-old-snap');
      assert.equal(restored.data.name, '旧快照车辆');
      assert.equal(restored.deleted, false);
      assert.equal(restored.dirty, true);
      assert.equal(restored.hlc, '');
      assert.deepEqual(restored.fieldMeta, {});
    } finally {
      store.close();
    }
  } finally {
    cleanDir(dir);
  }
});

test('多 Peer 同步：依次与两个临时 peer server 同步，各自独立游标/serverId 与状态', async () => {
  const peer1 = await startServerApp('rmm-hlc-peer1-', 'peer-one-token');
  const peer2 = await startServerApp('rmm-hlc-peer2-', 'peer-two-token');
  const local = makeLocalStore('rmm-hlc-multipeer-');
  try {
    assert.notEqual(peer1.app.port, peer2.app.port);
    const saved = local.store.putLocalRecord(
      'vehicles',
      'veh-mp',
      { name: '多 Peer 车', status: '设计中', progress: { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 } },
      { updatedAt: '2026-12-20T00:00:00.000Z' },
    );
    assert.ok(parseHlc(saved.hlc));

    const settings = {
      syncServerUrl: '',
      syncToken: '',
      autoSync: true,
      syncPeers: [
        { id: 'peer1', name: '一号 Peer', url: peer1.base, token: 'peer-one-token', enabled: true },
        { id: 'peer2', name: '二号 Peer', url: peer2.base, token: 'peer-two-token', enabled: true },
        { id: 'disabled', name: '禁用 Peer', url: 'http://127.0.0.1:9', token: 'never-used', enabled: false },
      ],
    };
    // 归一化工具
    assert.deepEqual(
      normalizeSyncPeers(settings.syncPeers).map((p) => [p.id, p.enabled]),
      [['peer1', true], ['peer2', true], ['disabled', false]],
    );

    let result = await runSyncClient({ store: local.store, settings, logger: quietLogger });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.peers.length, 2);
    assert.deepEqual(result.peers.map((p) => p.ok), [true, true]);
    assert.equal(result.peers[0].pushed, 1);
    assert.equal(result.peers[1].pushed, 1);
    assert.equal(local.store.countDirty(), 0);

    // 两个 peer 都实际收到了数据与 HLC 元数据
    for (const peer of [peer1, peer2]) {
      const row = peer.app.store.getRow('vehicles', 'veh-mp');
      assert.equal(row.data.name, '多 Peer 车');
      assert.ok(parseHlc(row.hlc));
      assert.ok(row.fieldMeta.name);
    }
    // 独立游标与 serverId
    const serverId1 = peer1.app.store.getServerId();
    const serverId2 = peer2.app.store.getServerId();
    assert.notEqual(serverId1, serverId2);
    assert.equal(local.store.metaGet('peer_server_id:peer1'), serverId1);
    assert.equal(local.store.metaGet('peer_server_id:peer2'), serverId2);
    assert.equal(local.store.metaGet('peer_cursor:peer1'), 1);
    assert.equal(local.store.metaGet('peer_cursor:peer2'), 1);
    assert.equal(local.store.metaGet('server_id'), null, '单服务器兼容 meta 不应被 peer 同步污染');
    assert.equal(Number(local.store.metaGet('server_cursor', 0)) || 0, 0);
    assert.equal(JSON.stringify(result).includes('peer-one-token'), false);
    assert.equal(JSON.stringify(result).includes('peer-two-token'), false);

    // 本地编辑后再次同步：两个 peer 都收到更新，游标独立前进
    local.store.putLocalRecord(
      'vehicles',
      'veh-mp',
      { ...local.store.getRow('vehicles', 'veh-mp').data, name: '多 Peer 车 v2' },
      { updatedAt: '2026-12-21T00:00:00.000Z' },
    );
    result = await runSyncClient({ store: local.store, settings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.peers.every((p) => p.pushed === 1), true);
    assert.equal(peer1.app.store.getRow('vehicles', 'veh-mp').data.name, '多 Peer 车 v2');
    assert.equal(peer2.app.store.getRow('vehicles', 'veh-mp').data.name, '多 Peer 车 v2');
    assert.equal(local.store.metaGet('peer_cursor:peer1'), 2);
    assert.equal(local.store.metaGet('peer_cursor:peer2'), 2);

    // 只在一个 peer 上写入远端新记录 → 本地只从该 peer 拉取，另一个 peer 游标不变
    const remoteId = 'prj-from-peer1';
    const remotePush = await httpJson(peer1.base, 'POST', '/api/sync/push', {
      token: 'peer-one-token',
      body: {
        clientId: 'dev-other',
        records: [{
          collection: 'projects',
          id: remoteId,
          data: { id: remoteId, name: '来自 Peer1 的项目' },
          updatedAt: '2026-12-22T00:00:00.000Z',
          deleted: false,
        }],
      },
    });
    assert.equal(remotePush.json.results[0].accepted, true);
    result = await runSyncClient({ store: local.store, settings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.peers[0].pulled, 1);
    assert.equal(result.peers[1].pulled, 0);
    assert.equal(local.store.getRow('projects', remoteId).data.name, '来自 Peer1 的项目');
    assert.equal(local.store.metaGet('peer_cursor:peer1'), 3);
    assert.equal(local.store.metaGet('peer_cursor:peer2'), 2);
    assert.equal(peer2.app.store.getRow('projects', remoteId), null);

    // syncStatus：peers[] 最近状态 + conflictCount，且不泄露令牌
    const client = new SyncClient({ store: local.store, settings, logger: quietLogger });
    const status = client.status();
    assert.equal(status.configured, true);
    assert.equal(status.peers.length, 3);
    const p1Status = status.peers.find((p) => p.id === 'peer1');
    const p2Status = status.peers.find((p) => p.id === 'peer2');
    const offStatus = status.peers.find((p) => p.id === 'disabled');
    assert.equal(p1Status.configured, true);
    assert.equal(p1Status.lastOk, true);
    assert.equal(p1Status.serverId, serverId1);
    assert.equal(p1Status.cursor, 3);
    assert.equal(p2Status.cursor, 2);
    assert.equal(offStatus.configured, false);
    assert.equal(status.conflictCount, 0);
    assert.equal(JSON.stringify(status).includes('peer-one-token'), false);
    assert.equal(JSON.stringify(status).includes('never-used'), false);

    // 单 syncServerUrl 与 syncPeers 同时配置时也会依次执行
    const bothSettings = { ...settings, syncServerUrl: peer1.base, syncToken: 'peer-one-token' };
    result = await runSyncClient({ store: local.store, settings: bothSettings, logger: quietLogger });
    assert.equal(result.ok, true);
    assert.equal(result.peers.length, 2);
    assert.equal(typeof result.serverId, 'string');
    assert.equal(local.store.metaGet('server_id'), serverId1);
  } finally {
    await peer1.app.close();
    await peer2.app.close();
    local.store.close();
    cleanDir(peer1.dir);
    cleanDir(peer2.dir);
    cleanDir(local.dir);
  }
});

test('syncPeers 配置校验/非 admin 脱敏，以及 local 模式 RM_PEER_SYNC_TOKEN 直连端点', async () => {
  const ctx = await startLocalApp({ env: { RM_PEER_SYNC_TOKEN: 'lan-peer-secret-token' } });
  const plain = await startLocalApp();
  try {
    const peerEntry = (id, extra = {}) => ({
      id,
      name: `Peer ${id}`,
      url: `http://127.0.0.1:${ctx.app.port}/sync-${id}`,
      token: `token-${id}`,
      enabled: true,
      ...extra,
    });
    // 校验：合法保存；非法 patch 400
    let res = await httpJson(ctx.base, 'PUT', '/api/local-settings', {
      body: { syncPeers: [peerEntry('p1'), peerEntry('p2', { enabled: false })] },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.settings.syncPeers.length, 2);
    assert.equal(res.json.settings.syncPeers[0].token, 'token-p1');
    const tooMany = Array.from({ length: 17 }, (_, i) => peerEntry(`p-${i}`));
    const invalidPeers = [
      { syncPeers: 'not-array' },
      { syncPeers: tooMany },
      { syncPeers: [null] },
      { syncPeers: [{ ...peerEntry('p1'), id: '' }] },
      { syncPeers: [peerEntry('dup'), peerEntry('dup')] },
      { syncPeers: [{ ...peerEntry('p1'), url: 'ftp://example.com' }] },
      { syncPeers: [{ ...peerEntry('p1'), url: 'not-a-url' }] },
      { syncPeers: [{ ...peerEntry('p1'), enabled: 'yes' }] },
      { syncPeers: [{ ...peerEntry('p1'), token: 123 }] },
      { syncPeers: [{ ...peerEntry('p1'), name: 42 }] },
    ];
    for (const patch of invalidPeers) {
      const r = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: patch });
      assert.equal(r.status, 400, JSON.stringify(patch).slice(0, 100));
      assert.equal(r.json.ok, false);
    }
    // 非法更新不应覆盖已保存的合法值
    res = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(res.json.settings.syncPeers.length, 2);
    assert.equal(res.json.settings.syncPeers[0].token, 'token-p1');

    // sync/status 返回 peers[] 且不含令牌/未解决冲突数
    res = await httpJson(ctx.base, 'GET', '/api/sync/status');
    assert.equal(res.status, 200);
    assert.equal(res.json.status.peers.length, 2);
    assert.deepEqual(
      res.json.status.peers.map((p) => [p.id, p.enabled, p.configured]),
      [['p1', true, true], ['p2', false, false]],
    );
    assert.equal(res.json.status.conflictCount, 0);
    assert.equal(JSON.stringify(res.json).includes('token-p1'), false);
    assert.equal(JSON.stringify(res.json).includes('token-p2'), false);

    // 非 admin 脱敏：syncPeers[].token 清空（键保留），admin 可读原值
    const setup = await httpJson(ctx.base, 'POST', '/api/auth/setup', {
      body: { username: 'admin', password: 'admin-pass-123', displayName: '管理员' },
    });
    assert.equal(setup.status, 200, setup.text);
    const adminToken = setup.json.token;
    let r = await httpJson(ctx.base, 'POST', '/api/auth/users', {
      token: adminToken,
      body: { username: 'member01', password: 'member-pass-123', role: 'member' },
    });
    assert.equal(r.status, 200, r.text);
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'member01', password: 'member-pass-123' } });
    assert.equal(r.status, 200, r.text);
    const memberToken = r.json.token;
    const memberSettings = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: memberToken });
    assert.equal(memberSettings.status, 200);
    assert.equal(memberSettings.json.settings.syncPeers[0].token, '');
    assert.equal(memberSettings.json.settings.syncPeers[1].token, '');
    assert.equal(memberSettings.json.localSettings.syncPeers[0].token, '');
    assert.equal('token' in memberSettings.json.settings.syncPeers[0], true, '脱敏保留 token 键');
    const adminSettings = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: adminToken });
    assert.equal(adminSettings.json.settings.syncPeers[0].token, 'token-p1');
    const memberBoot = await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: memberToken });
    assert.equal(memberBoot.json.localSettings.syncPeers[0].token, '');

    // ---- local 模式对等直连端点（配置了 RM_PEER_SYNC_TOKEN 才开放） ----
    const pushBody = {
      clientId: 'dev-peer-caller',
      records: [{
        collection: 'tasks',
        id: 'tsk-peer-direct',
        data: { title: '直连推送任务' },
        updatedAt: '2026-12-20T00:00:00.000Z',
        deleted: false,
      }],
    };
    // 认证已启用但 peer 端点跳过会话要求，只要求 Bearer peer token
    r = await httpJson(ctx.base, 'POST', '/api/sync/push', { body: pushBody });
    assert.equal(r.status, 401);
    r = await httpJson(ctx.base, 'POST', '/api/sync/push', { token: 'wrong-token', body: pushBody });
    assert.equal(r.status, 401);
    r = await httpJson(ctx.base, 'POST', '/api/sync/push', { token: 'lan-peer-secret-token', body: pushBody });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.results[0].accepted, true);
    r = await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0', { token: 'lan-peer-secret-token' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.records.some((rec) => rec.id === 'tsk-peer-direct'), true);
    // 非本机 Host 头在普通端点被拒绝，但对等端点跳过 Host/Origin 校验（仍需令牌）
    const peerPull = await rawRequest(ctx.app.port, {
      path: '/api/sync/pull?since=0',
      headers: { Host: '192.168.10.20:8787', Authorization: 'Bearer lan-peer-secret-token' },
    });
    assert.equal(peerPull.status, 200, peerPull.text);
    const peerPush = await rawRequest(ctx.app.port, {
      method: 'POST',
      path: '/api/sync/push',
      headers: {
        Host: '192.168.10.20:8787',
        Origin: 'http://192.168.10.99:8787',
        Authorization: 'Bearer lan-peer-secret-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ records: [] }),
    });
    assert.equal(peerPush.status, 200, peerPush.text);
    const normalWithBadHost = await rawRequest(ctx.app.port, {
      path: '/api/health',
      headers: { Host: '192.168.10.20:8787' },
    });
    assert.equal(normalWithBadHost.status, 403);

    // 默认未配置 RM_PEER_SYNC_TOKEN 的 local 实例不开放 push/pull
    r = await httpJson(plain.base, 'POST', '/api/sync/push', { body: pushBody });
    assert.equal(r.status, 404);
    r = await httpJson(plain.base, 'GET', '/api/sync/pull?since=0');
    assert.equal(r.status, 404);
  } finally {
    await ctx.app.close();
    await plain.app.close();
    cleanDir(ctx.dir);
    cleanDir(plain.dir);
  }
});

test('复查回归：原型污染防护、嵌套数组写回、同节点顺序编辑不误报、多Peer失败保留脏记录、lead不能apply_loser改settings', async () => {
  const ctx = await startLocalApp();
  try {
    const store = ctx.app.store;

    // 1) 原型污染防护：mergeRecordFields 忽略危险键，applyConflictFieldValue 拒绝危险路径
    const badRemote = {
      collection: 'vehicles',
      id: 'veh-proto',
      data: JSON.parse('{"id":"veh-proto","progress":{"__proto__":{"rm_test_polluted":"pwned"},"mechanical":80}}'),
      updatedAt: '2026-12-22T01:00:00.000Z',
      deleted: false,
      hlc: formatHlc({ ts: Date.parse('2026-12-22T01:00:00.000Z'), counter: 1, node: 'evil' }),
      fieldMeta: { 'progress.mechanical': formatHlc({ ts: Date.parse('2026-12-22T01:00:00.000Z'), counter: 1, node: 'evil' }) },
    };
    const baseLocal = {
      collection: 'vehicles',
      id: 'veh-proto',
      data: { id: 'veh-proto', progress: { mechanical: 50 } },
      updatedAt: '2026-12-22T00:00:00.000Z',
      deleted: false,
      hlc: formatHlc({ ts: Date.parse('2026-12-22T00:00:00.000Z'), counter: 1, node: 'local' }),
      fieldMeta: { 'progress.mechanical': formatHlc({ ts: Date.parse('2026-12-22T00:00:00.000Z'), counter: 1, node: 'local' }) },
    };
    const mergedProto = mergeRecordFields(baseLocal, badRemote);
    assert.equal(mergedProto.conflicts.some((c) => c.field.includes('__proto__')), false);
    store.putLocalRecord('vehicles', 'veh-proto', { id: 'veh-proto', progress: { mechanical: 50 } });
    const badConflict = store.addSyncConflict({
      collection: 'vehicles',
      recordId: 'veh-proto',
      field: 'progress.__proto__.rm_test_polluted',
      localVal: 'null',
      remoteVal: '"pwned"',
      localHlc: '',
      remoteHlc: '',
      winner: 'local',
    });
    assert.throws(() => store.resolveSyncConflict(badConflict.id, { choice: 'apply_loser' }), /非法/);
    assert.equal(({}).rm_test_polluted, undefined);

    // 2) 嵌套 id 对象数组写回不破坏数组结构
    store.putLocalRecord('projects', 'prj-nested', { id: 'prj-nested', cfg: { items: [{ id: 'i1', n: 1 }] } });
    const arrConflict = store.addSyncConflict({
      collection: 'projects',
      recordId: 'prj-nested',
      field: 'cfg.items.i1',
      localVal: JSON.stringify({ id: 'i1', n: 1 }),
      remoteVal: JSON.stringify({ id: 'i1', n: 99 }),
      localHlc: '',
      remoteHlc: '',
      winner: 'local',
    });
    const arrRes = store.resolveSyncConflict(arrConflict.id, { choice: 'apply_loser' });
    assert.equal(Array.isArray(arrRes.record.data.cfg.items), true);
    assert.equal(arrRes.record.data.cfg.items[0].id, 'i1');
    assert.equal(arrRes.record.data.cfg.items[0].n, 99);

    // 3) 同节点顺序编辑不产生误报冲突
    const t0 = Date.parse('2026-12-22T00:00:00.000Z');
    const h0 = formatHlc({ ts: t0, counter: 0, node: 'dev-same' });
    const h1 = formatHlc({ ts: t0 + 1000, counter: 0, node: 'dev-same' });
    const h2 = formatHlc({ ts: t0 + 2000, counter: 0, node: 'dev-same' });
    const seqMerge = mergeRecordFields(
      { collection: 'tasks', id: 'tsk-seq', data: { id: 'tsk-seq', title: 'A', status: '进行中' }, updatedAt: new Date(t0 + 1000).toISOString(), deleted: false, hlc: h1, fieldMeta: { id: h0, title: h0, status: h1 } },
      { collection: 'tasks', id: 'tsk-seq', data: { id: 'tsk-seq', title: 'A', status: '已完成' }, updatedAt: new Date(t0 + 2000).toISOString(), deleted: false, hlc: h2, fieldMeta: { id: h0, title: h0, status: h2 } },
    );
    assert.equal(seqMerge.conflicts.length, 0);
    assert.equal(seqMerge.data.status, '已完成');

    // 4) 多 Peer 中 Peer 2 失败时，已推给 Peer 1 的记录仍保持 dirty=1
    store.putLocalRecord('tasks', 'tsk-peer-keep', { id: 'tsk-peer-keep', title: '双节点任务' });
    const fakeFetch = async (url) => {
      if (String(url).startsWith('http://peer-ok.test')) {
        if (String(url).includes('/push')) {
          return new Response(JSON.stringify({ ok: true, results: [{ collection: 'tasks', id: 'tsk-peer-keep', accepted: true, record: { collection: 'tasks', id: 'tsk-peer-keep', data: { id: 'tsk-peer-keep', title: '双节点任务' }, updatedAt: store.getRow('tasks', 'tsk-peer-keep').updatedAt, deleted: false, rev: 1 } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true, serverId: 'srv-ok', records: [], cursor: 1, hasMore: false, latest: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('Peer 2 offline');
    };
    const multiRes = await runSyncClient({
      store,
      settings: {
        syncServerUrl: '',
        syncPeers: [
          { id: 'p1', name: 'P1', url: 'http://peer-ok.test', token: '', enabled: true },
          { id: 'p2', name: 'P2', url: 'http://peer-down.test', token: '', enabled: true },
        ],
      },
      fetchImpl: fakeFetch,
    });
    assert.equal(multiRes.ok, false);
    assert.equal(store.getRow('tasks', 'tsk-peer-keep').dirty, true);

    // 5) 认证启用后 lead 不能借 apply_loser 覆盖 settings
    const setupRes = await httpJson(ctx.base, 'POST', '/api/auth/setup', {
      body: { username: 'admin1', password: 'password123', displayName: '管理员' },
    });
    assert.equal(setupRes.status, 200, setupRes.text);
    const adminToken = setupRes.json.token;
    const leadCreate = await httpJson(ctx.base, 'POST', '/api/auth/users', {
      token: adminToken,
      body: { username: 'lead1', password: 'password123', displayName: '组长', role: 'lead', group: '机械' },
    });
    assert.equal(leadCreate.status, 200, leadCreate.text);
    const leadLogin = await httpJson(ctx.base, 'POST', '/api/auth/login', {
      body: { username: 'lead1', password: 'password123' },
    });
    const leadToken = leadLogin.json.token;
    const setConflict = store.addSyncConflict({
      collection: 'settings',
      recordId: 'team',
      field: 'teamName',
      localVal: '"原队名"',
      remoteVal: '"被篡改队名"',
      localHlc: '',
      remoteHlc: '',
      winner: 'local',
    });
    const forbidden = await httpJson(ctx.base, 'POST', `/api/sync/conflicts/${setConflict.id}/resolve`, {
      token: leadToken,
      body: { choice: 'apply_loser' },
    });
    assert.equal(forbidden.status, 403, forbidden.text);
    assert.equal(store.getRow('settings', 'team').data.teamName, '示例战队');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
