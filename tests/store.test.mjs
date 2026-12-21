import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.mjs';
import { SEED_UPDATED_AT } from '../src/seed.mjs';
import { AppError } from '../src/util.mjs';
import { cleanDir, makeTempDir, quietLogger } from './helpers.mjs';

function openStore(extra = {}) {
  const dir = extra.dir || makeTempDir('rmm-store-');
  const store = new Store({
    dbPath: path.join(dir, 'rmmonitor.sqlite'),
    backupDir: path.join(dir, 'backups'),
    logger: quietLogger,
    ...extra,
  });
  return { dir, store };
}

test('Store：local 首次为空时写入种子（dirty=1、固定旧时间），非空不重复写入', () => {
  const { dir, store } = openStore({ seed: true });
  try {
    assert.equal(store.countRecords(), 77);
    assert.equal(store.countDirty(), 77);
    const collections = store.getCollections();
    assert.deepEqual(Object.keys(collections), [
      'settings', 'vehicles', 'tasks', 'members', 'budgets', 'transactions',
      'reimbursements', 'projects', 'manufacturers', 'sponsors', 'printJobs', 'printers',
    ]);
    assert.equal(collections.vehicles.length, 5);
    assert.equal(collections.tasks.length, 20);
    const row = store.getRow('vehicles', 'veh-hero');
    assert.equal(row.updatedAt, SEED_UPDATED_AT);
    assert.equal(row.dirty, true);
    assert.equal(row.deleted, false);
    assert.equal(row.rev, 0);
    // 再次 seed 不覆盖已有记录
    assert.equal(store.seedIfEmpty(), 0);
    assert.equal(store.countRecords(), 77);
    // 记录 id 被保持
    assert.ok(collections.vehicles.every((v) => typeof v.id === 'string' && v.id));
    // local 模式默认不创建 server_id（留给远端服务器 ID），client_id 以 dev- 开头
    assert.equal(store.metaGet('server_id'), null);
    assert.match(store.getClientId(), /^dev-[0-9a-f]{16}$/);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('Store：server 身份 srv- 前缀且持久化；server 模式不自动 seed', () => {
  const { dir, store } = openStore({ mode: 'server' });
  try {
    const serverId = store.metaGet('server_id');
    assert.match(serverId, /^srv-[0-9a-f]{16}$/);
    assert.equal(store.getServerId(), serverId);
    assert.equal(store.countRecords(), 0);
    assert.equal(store.seedIfEmpty(), 77); // 显式调用才会 seed
    assert.equal(store.metaGet('server_id'), serverId, 'seed 不应改变 server_id');
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('Store：PUT/DELETE 本地记录、tombstone、dirty 队列与逻辑删除', () => {
  const { dir, store } = openStore();
  const fixedNow = () => new Date('2026-12-20T06:00:00.000Z');
  const store2 = new Store({
    dbPath: path.join(dir, 'second.sqlite'),
    backupDir: path.join(dir, 'backups2'),
    logger: quietLogger,
    now: fixedNow,
  });
  try {
    const saved = store2.putLocalRecord('vehicles', 'veh-x', { name: '测试车', progress: { mechanical: 10 } });
    assert.equal(saved.data.id, 'veh-x');
    assert.equal(saved.updatedAt, '2026-12-20T06:00:00.000Z');
    assert.equal(saved.dirty, true);
    assert.equal(saved.deleted, false);
    assert.equal(store2.countDirty(), 1);
    assert.equal(store2.getCollections().vehicles[0].name, '测试车');
    assert.equal(store2.putLocalRecord('vehicles', 'veh-x', { id: 'veh-x', name: '改名' }).data.name, '改名');
    assert.equal(store2.countDirty(), 1, '同一记录再次写入仍只有 1 条 dirty');

    // 删除：tombstone 保留行，bootstrap/snapshot 不包含
    store2.deleteLocalRecord('vehicles', 'veh-x');
    const row = store2.getRow('vehicles', 'veh-x');
    assert.equal(row.deleted, true);
    assert.deepEqual(row.data, {});
    assert.equal(row.dirty, true);
    assert.equal(row.updatedAt, '2026-12-20T06:00:00.000Z');
    assert.equal(store2.getCollections().vehicles.length, 0);
    const dirty = store2.dirtyRecords();
    assert.deepEqual(dirty, [{ collection: 'vehicles', id: 'veh-x', data: {}, updatedAt: '2026-12-20T06:00:00.000Z', deleted: true }]);

    // 删除不存在的记录也写 tombstone（以便同步到已有服务器）
    store2.deleteLocalRecord('tasks', 'tsk-missing');
    assert.equal(store2.getRow('tasks', 'tsk-missing').deleted, true);

    // 非法输入
    assert.throws(() => store2.putLocalRecord('unknown', 'x', {}), AppError);
    assert.throws(() => store2.putLocalRecord('vehicles', '', {}), AppError);
    assert.throws(() => store2.putLocalRecord('vehicles', 'x', null), AppError);
    assert.throws(() => store2.deleteLocalRecord('vehicles', 'a'.repeat(201)), AppError);
  } finally {
    store2.close();
    store.close();
    cleanDir(dir);
  }
});

test('Store：markCleanIfUnchanged、upsertSyncedRecord 与 dirty 清理', () => {
  const { dir, store } = openStore();
  try {
    store.putLocalRecord('tasks', 't1', { title: '任务', ownerId: 'm1' }, { updatedAt: '2026-12-20T06:00:00.000Z' });
    assert.equal(store.markCleanIfUnchanged('tasks', 't1', '2026-12-19T00:00:00.000Z', { data: { title: 'x' }, updatedAt: '2026-12-20T06:00:00.000Z', rev: 5 }), false);
    assert.equal(store.countDirty(), 1);
    const ok = store.markCleanIfUnchanged('tasks', 't1', '2026-12-20T06:00:00.000Z', {
      data: { title: '任务', ownerId: 'm1' },
      updatedAt: '2026-12-20T06:00:00.000Z',
      deleted: false,
      rev: 7,
    });
    assert.equal(ok, true);
    const row = store.getRow('tasks', 't1');
    assert.equal(row.dirty, false);
    assert.equal(row.rev, 7);
    assert.equal(store.countDirty(), 0);

    // 应用远端 tombstone
    store.upsertSyncedRecord('tasks', 't1', { data: {}, updatedAt: '2026-12-21T00:00:00.000Z', deleted: true, dirty: false, rev: 8 });
    const tomb = store.getRow('tasks', 't1');
    assert.equal(tomb.deleted, true);
    assert.deepEqual(tomb.data, {});
    assert.equal(tomb.rev, 8);
    assert.equal(store.getCollections().tasks.length, 0);
    assert.equal(store.rowsSinceRev(7, 10).length, 1);
    assert.equal(store.rowsSinceRev(8, 10).length, 0);
    // 新记录 rev 单调
    store.upsertSyncedRecord('tasks', 't2', { data: { title: 'B' }, updatedAt: '2026-12-22T00:00:00.000Z', rev: 9 });
    assert.deepEqual(store.rowsSinceRev(8, 10).map((r) => r.id), ['t2']);
    assert.equal(store.maxRev(), 9);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('Store：事务回滚、本地设置、导出与排序', () => {
  const { dir, store } = openStore({ seed: true });
  try {
    // 事务回滚
    assert.throws(() => {
      store.withTransaction(() => {
        store.putLocalRecord('tasks', 'tsk-rollback', { title: '应回滚' });
        throw new Error('boom');
      });
    }, /boom/);
    assert.equal(store.getRow('tasks', 'tsk-rollback'), null);

    // 本地设置存储
    store.setLocalSettings({ theme: 'dark', syncToken: 'tok-local-secret' });
    const stored = store.getStoredLocalSettings();
    assert.equal(stored.theme, 'dark');
    assert.equal(stored.syncToken, 'tok-local-secret');

    // 导出：12 集合、无 tombstone、无本地设置/密钥
    store.deleteLocalRecord('vehicles', 'veh-air');
    const exported = store.exportData({ mode: 'local' });
    assert.equal(exported.ok, true);
    assert.equal(exported.collections.vehicles.length, 4);
    assert.equal(JSON.stringify(exported).includes('tok-local-secret'), false);
    assert.equal(JSON.stringify(exported).includes('syncToken'), false);
    assert.equal(JSON.stringify(exported).includes('localSettings'), false);
    assert.equal(JSON.stringify(exported).includes('"deleted":true'), false);

    // 集合内排序
    const snap = store.getCollections();
    assert.deepEqual(snap.vehicles.map((v) => v.id), ['veh-hero', 'veh-infantry', 'veh-sentry', 'veh-engineer']);
    assert.equal(snap.transactions[0].id, 'txn-001');
    assert.equal(snap.transactions[snap.transactions.length - 1].id, 'txn-013');
    assert.deepEqual(snap.settings.map((s) => s.id), ['team']);
    assert.equal(snap.tasks[0].dueDate <= snap.tasks[snap.tasks.length - 1].dueDate, true);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('Store：close 幂等；数据库文件为合法 SQLite', () => {
  const { dir, store } = openStore({ seed: true });
  store.close();
  store.close();
  const db = new DatabaseSync(path.join(dir, 'rmmonitor.sqlite'));
  try {
    const row = db.prepare('SELECT COUNT(*) AS c FROM records').get();
    assert.equal(Number(row.c), 77);
    assert.ok(db.prepare("SELECT value FROM meta WHERE key = 'client_id'").get());
  } finally {
    db.close();
    cleanDir(dir);
  }
});
