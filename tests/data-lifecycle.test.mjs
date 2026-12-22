import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.mjs';
import { SEED_UPDATED_AT } from '../src/seed.mjs';
import { COLLECTIONS } from '../src/util.mjs';
import { startMonitorServer } from '../src/server.mjs';
import { cleanDir, cleanEnv, createWebFixture, httpJson, makeTempDir, quietLogger, rawRequest } from './helpers.mjs';

const FAKE_LAUNCHER = {
  detectApps: () => ({ solidworks: { found: false, path: '' }, bambustudio: { found: false, path: '' } }),
  launchTarget: ({ target }) => ({ ok: true, message: `已启动 ${target}`, target }),
};

async function startLocal(overrides = {}) {
  const dir = overrides.dir || makeTempDir('rmm-life-');
  const webDir = createWebFixture(dir);
  const dataDir = path.join(dir, 'data');
  const bambuDir = path.join(dir, 'bambu');
  mkdirSync(bambuDir, { recursive: true });
  const env = cleanEnv({
    RM_BAMBU_DATA_DIR: bambuDir,
    RM_BAMBU_MQTT: '0',
    RM_BAMBU_AUTO_IMPORT: '0',
    ...(overrides.env || {}),
  });
  const app = await startMonitorServer({
    mode: overrides.mode || 'local',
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
  });
  return { app, dir, dataDir, webDir, env, base: app.url };
}

function backupPath(dataDir, file) {
  return path.join(dataDir, 'backups', file);
}

function backupCount(dataDir) {
  try {
    return readdirSync(path.join(dataDir, 'backups')).filter((f) => /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/.test(f)).length;
  } catch {
    return 0;
  }
}

function readBackup(dataDir, file, fn) {
  const target = backupPath(dataDir, file);
  assert.ok(existsSync(target), `备份文件不存在：${file}`);
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function sumCollectionLengths(collections) {
  return COLLECTIONS.reduce((sum, name) => sum + (Array.isArray(collections[name]) ? collections[name].length : 0), 0);
}

function sortById(items) {
  return items.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

async function setupAdmin(base, body = {}) {
  const res = await httpJson(base, 'POST', '/api/auth/setup', {
    body: { username: 'admin', password: 'admin-pass-123', displayName: '管理员', ...body },
  });
  assert.equal(res.status, 200, res.text);
  return { token: res.json.token, user: res.json.user };
}

async function createUser(base, adminToken, body) {
  const res = await httpJson(base, 'POST', '/api/auth/users', { token: adminToken, body });
  assert.equal(res.status, 200, res.text);
  return res.json.user;
}

async function login(base, username, password) {
  const res = await httpJson(base, 'POST', '/api/auth/login', { body: { username, password } });
  assert.equal(res.status, 200, res.text);
  return res.json.token;
}

test('Store：备份失败时 clearSeedData / importSnapshot / restoreBackup 均中止且不改动记录', () => {
  const dir = makeTempDir('rmm-life-store-');
  const store = new Store({
    dbPath: path.join(dir, 'rmmonitor.sqlite'),
    backupDir: path.join(dir, 'backups'),
    logger: quietLogger,
    seed: true,
    now: () => new Date('2026-12-20T06:00:00.000Z'),
  });
  try {
    const before = JSON.stringify(store.getCollections());
    const beforeRows = store.countRecords();
    const backup = store.createBackup();
    assert.equal(store.listBackups().length, 1);

    const realBackup = store.createBackup.bind(store);
    store.createBackup = () => {
      throw new Error('磁盘已满');
    };
    assert.throws(() => store.clearSeedData({ mode: 'seed' }), /安全备份失败|磁盘已满/);
    assert.throws(() => store.importSnapshot({ collections: { vehicles: [{ id: 'veh-x', name: 'X' }] } }), /安全备份失败|磁盘已满/);
    assert.throws(() => store.restoreBackup(backup.file), /安全备份失败|磁盘已满/);
    store.createBackup = realBackup;

    assert.equal(JSON.stringify(store.getCollections()), before, '失败的清理/导入/恢复不得改动业务数据');
    assert.equal(store.countRecords(), beforeRows);
    assert.equal(store.listBackups().length, 1, '失败的调用不得生成额外备份');
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('Store：clearSeedData seed/all 语义、保留 settings.team、有效 team 合并与更新', () => {
  const dir = makeTempDir('rmm-life-store2-');
  const store = new Store({
    dbPath: path.join(dir, 'rmmonitor.sqlite'),
    backupDir: path.join(dir, 'backups'),
    logger: quietLogger,
    seed: true,
    now: () => new Date('2026-12-20T06:00:00.000Z'),
  });
  try {
    // 一条真实记录 + 一条被用户编辑过的示例记录（updatedAt 已变）
    store.putLocalRecord('vehicles', 'veh-real', { name: '真实车' }, { updatedAt: '2026-12-19T00:00:00.000Z' });
    store.putLocalRecord('vehicles', 'veh-hero', { name: '改过的英雄' }, { updatedAt: '2026-12-19T01:00:00.000Z' });

    const res = store.clearSeedData({ mode: 'seed' });
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'seed');
    assert.equal(res.cleared, 75, '76 条示例业务记录中 veh-hero 已被编辑保留');
    assert.equal(res.kept, 3, 'settings.team + 编辑过的 veh-hero + veh-real');
    assert.ok(existsSync(path.join(dir, 'backups', res.backup.file)));

    let collections = store.getCollections();
    assert.deepEqual(collections.vehicles.map((v) => v.id).sort(), ['veh-hero', 'veh-real']);
    assert.equal(collections.tasks.length, 0);
    assert.equal(collections.members.length, 0);
    assert.equal(collections.settings.length, 1);
    assert.equal(collections.settings[0].teamName, '示例战队');
    // 未传 team 且为 seed 模式：settings.team 保持原样（仍是旧的示例时间戳）
    assert.equal(store.getRow('settings', 'team').updatedAt, SEED_UPDATED_AT);

    // tombstone 为 dirty=1、data 为 {}
    const tomb = store.getRow('vehicles', 'veh-air');
    assert.equal(tomb.deleted, true);
    assert.equal(tomb.dirty, true);
    assert.deepEqual(tomb.data, {});

    // all 模式：清理剩余 live 记录但保留 settings.team
    const all = store.clearSeedData({ mode: 'all', team: { teamName: ' 全部清空后 ', endDate: '2028-01-01' } });
    assert.equal(all.ok, true);
    assert.equal(all.mode, 'all');
    assert.equal(all.cleared, 2);
    assert.equal(all.kept, 1);
    collections = store.getCollections();
    assert.equal(collections.vehicles.length, 0);
    assert.equal(collections.settings.length, 1);
    assert.equal(collections.settings[0].teamName, '全部清空后');
    assert.equal(collections.settings[0].endDate, '2028-01-01');
    assert.equal(collections.settings[0].season, '2027 赛季');
    const teamRow = store.getRow('settings', 'team');
    assert.equal(teamRow.deleted, false);
    assert.equal(teamRow.dirty, true);
    assert.notEqual(teamRow.updatedAt, SEED_UPDATED_AT);

    // 非法 mode / team 在备份前失败
    const backupsBefore = store.listBackups().length;
    assert.throws(() => store.clearSeedData({ mode: 'bogus' }), /mode 必须是 seed 或 all/);
    assert.throws(() => store.clearSeedData({ team: 'bad' }), /team 必须是 JSON 对象/);
    assert.throws(() => store.clearSeedData({ team: { teamName: 42 } }), /team\.teamName 必须是字符串/);
    assert.equal(store.listBackups().length, backupsBefore, '校验失败不应创建备份');
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('local API：clear-seed(mode=seed) 只清示例、保留真实记录、合并队名并自动备份', async () => {
  const ctx = await startLocal();
  try {
    const boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.settings[0].teamName, '示例战队');
    const editedTask = boot.collections.tasks[0];
    const editedTaskId = editedTask.id;

    // 真实记录 1：编辑一条示例任务（updatedAt 变化）
    let res = await httpJson(ctx.base, 'PUT', `/api/records/tasks/${editedTaskId}`, {
      body: { ...editedTask, title: '用户真实任务' },
    });
    assert.equal(res.status, 200);
    // 真实记录 2：新增车辆
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-real', {
      body: {
        name: '真实车 R1', code: '06', type: '自定义', blueprint: 'generic', status: '设计中',
        ownerId: 'mem-chen', order: 6, progress: { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 },
      },
    });
    assert.equal(res.status, 200);

    res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', {
      body: {
        mode: 'seed',
        team: { teamName: ' 新战队 ', season: '2028 赛季', goal: '全国赛', endDate: '2027-06-01', ignored: 'x' },
      },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'seed');
    assert.equal(res.json.cleared, 75);
    assert.equal(res.json.kept, 3);
    assert.match(res.json.backup.file, /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/);
    assert.ok(res.json.backup.bytes > 0);

    // 安全备份包含清理前的 78 条记录（含 settings.team 与真实记录）
    assert.equal(
      readBackup(ctx.dataDir, res.json.backup.file, (db) => Number(db.prepare('SELECT COUNT(*) AS c FROM records').get().c)),
      78,
    );
    const backedUpTeam = readBackup(ctx.dataDir, res.json.backup.file, (db) => {
      const row = db.prepare("SELECT data FROM records WHERE collection = 'settings' AND id = 'team'").get();
      return JSON.parse(row.data);
    });
    assert.equal(backedUpTeam.teamName, '示例战队');

    const after = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.deepEqual(after.collections.vehicles.map((v) => v.id).sort(), ['veh-real']);
    assert.deepEqual(after.collections.tasks.map((t) => t.id), [editedTaskId]);
    assert.equal(after.collections.tasks[0].title, '用户真实任务');
    const team = after.collections.settings[0];
    assert.equal(team.teamName, '新战队');
    assert.equal(team.season, '2028 赛季');
    assert.equal(team.goal, '全国赛');
    assert.equal(team.endDate, '2027-06-01');
    assert.equal(team.motto, '把每一次迭代，变成赛场上的确定性。');
    assert.equal(team.operationsProgress, 58);
    assert.equal('ignored' in team, false);
    for (const name of ['members', 'budgets', 'transactions', 'reimbursements', 'projects', 'manufacturers', 'sponsors', 'printJobs', 'printers']) {
      assert.equal(after.collections[name].length, 0, `${name} 应已清空示例`);
    }

    // 清理是软删除：tombstone、dirty=1、data={}
    const store = ctx.app.store;
    const tomb = store.getRow('vehicles', 'veh-air');
    assert.equal(tomb.deleted, true);
    assert.equal(tomb.dirty, true);
    assert.deepEqual(tomb.data, {});
    const teamRow = store.getRow('settings', 'team');
    assert.equal(teamRow.dirty, true);
    assert.equal(teamRow.deleted, false);

    // 自动备份已出现在备份列表与 health 中
    const backups = (await httpJson(ctx.base, 'GET', '/api/backups')).json.backups;
    assert.equal(backups.some((b) => b.file === res.json.backup.file), true);
    const health = (await httpJson(ctx.base, 'GET', '/api/health')).json;
    assert.equal(health.backupLastAt, res.json.backup.createdAt);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：clear-seed(mode=all) 需 confirm 且保留用户/会话/本地设置与 settings.team', async () => {
  const ctx = await startLocal();
  try {
    // 先保存本地设置（local_settings）与新增业务记录
    let res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { body: { theme: 'dark' } });
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-x', { body: { name: '待清空车' } });
    assert.equal(res.status, 200);

    // 启用认证：admin + member 会话
    const admin = await setupAdmin(ctx.base);
    const member = await createUser(ctx.base, admin.token, {
      username: 'member01', password: 'member-pass-123', role: 'member', group: '机械',
    });
    const memberToken = await login(ctx.base, 'member01', 'member-pass-123');

    const backupsBefore = backupCount(ctx.dataDir);
    // 未登录 401
    res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', { body: { mode: 'all', confirm: 'CLEAR_ALL' } });
    assert.equal(res.status, 401);
    // 非 admin 403
    res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', { token: memberToken, body: { mode: 'all', confirm: 'CLEAR_ALL' } });
    assert.equal(res.status, 403);
    // 缺少或错误 confirm → 400，不改库、不备份
    for (const body of [{ mode: 'all' }, { mode: 'all', confirm: 'clear_all' }, { mode: 'all', confirm: 'RESTORE' }]) {
      res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', { token: admin.token, body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', { token: admin.token, body: { mode: 'bogus' } });
    assert.equal(res.status, 400);
    assert.equal(backupCount(ctx.dataDir), backupsBefore);
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: admin.token })).json;
    assert.equal(boot.collections.vehicles.length, 6);

    res = await httpJson(ctx.base, 'POST', '/api/data/clear-seed', {
      token: admin.token,
      body: { mode: 'all', confirm: 'CLEAR_ALL', team: { teamName: '清空后战队' } },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'all');
    assert.equal(res.json.cleared, 77, '78 条 live 记录中保留 settings.team');
    assert.equal(res.json.kept, 1);
    assert.equal(backupCount(ctx.dataDir), backupsBefore + 1);
    assert.equal(
      readBackup(ctx.dataDir, res.json.backup.file, (db) => Number(db.prepare('SELECT COUNT(*) AS c FROM records WHERE deleted = 0').get().c)),
      78,
    );

    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: admin.token })).json;
    for (const name of COLLECTIONS) {
      if (name === 'settings') continue;
      assert.equal(boot.collections[name].length, 0, `${name} 应已清空`);
    }
    assert.equal(boot.collections.settings.length, 1);
    assert.equal(boot.collections.settings[0].teamName, '清空后战队');
    assert.equal(boot.collections.settings[0].season, '2027 赛季');
    assert.equal(boot.collections.settings[0].motto, '把每一次迭代，变成赛场上的确定性。');

    // 用户、会话、本地设置完好
    res = await httpJson(ctx.base, 'GET', '/api/auth/me', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.user.username, 'admin');
    res = await httpJson(ctx.base, 'GET', '/api/auth/me', { token: memberToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.user.username, 'member01');
    res = await httpJson(ctx.base, 'GET', '/api/auth/users', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.users.length, 2);
    assert.equal(res.json.users.some((u) => u.id === member.id), true);
    res = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'dark');
    // 再次登录仍然可用
    assert.equal((await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'member01', password: 'member-pass-123' } })).status, 200);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：import 兼容导出 JSON / data.collections / 直接集合；merge 与 replace 往返一致并自动备份', async () => {
  const ctx = await startLocal();
  try {
    const store = ctx.app.store;
    const exportedRes = await httpJson(ctx.base, 'GET', '/api/export');
    assert.equal(exportedRes.status, 200);
    const exported = exportedRes.json;
    assert.equal(exported.ok, true);
    assert.equal(exported.mode, 'local');
    assert.equal(exported.service, 'robo-master-monitor');

    // 改动当前库：删除 veh-air、新增 veh-extra
    let res = await httpJson(ctx.base, 'DELETE', '/api/records/vehicles/veh-air');
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-extra', { body: { name: '额外车' } });
    assert.equal(res.status, 200);

    // 1) 直接提交 GET /api/export 的完整输出（顶层 mode: 'local' 是元数据，不应被当成非法导入模式）
    res = await httpJson(ctx.base, 'POST', '/api/import', { body: exported });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'merge');
    assert.equal(res.json.imported, 77);
    assert.equal(res.json.skipped, 0);
    assert.equal(res.json.deleted, 0);
    assert.match(res.json.backup.file, /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/);
    // 备份是导入前状态：veh-air 墓碑、veh-extra 存在
    const preImport = readBackup(ctx.dataDir, res.json.backup.file, (db) => ({
      air: Number(db.prepare("SELECT deleted FROM records WHERE collection = 'vehicles' AND id = 'veh-air'").get().deleted),
      extra: Number(db.prepare("SELECT deleted FROM records WHERE collection = 'vehicles' AND id = 'veh-extra'").get().deleted),
    }));
    assert.equal(preImport.air, 1);
    assert.equal(preImport.extra, 0);
    // merge：veh-air 复活且 dirty=1，veh-extra 保留
    assert.equal(store.getRow('vehicles', 'veh-air').deleted, false);
    assert.equal(store.getRow('vehicles', 'veh-air').dirty, true);
    assert.equal(store.getRow('vehicles', 'veh-extra').deleted, false);
    let boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.vehicles.some((v) => v.id === 'veh-air'), true);
    assert.equal(boot.collections.vehicles.some((v) => v.id === 'veh-extra'), true);

    // 2) { data: { collections } } 形状
    res = await httpJson(ctx.base, 'POST', '/api/import', {
      body: { data: { collections: { tasks: [{ id: 'tsk-import-1', title: '导入任务', status: '进行中' }] } } },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.mode, 'merge');
    assert.equal(res.json.imported, 1);
    assert.equal(res.json.skipped, 0);
    assert.equal(res.json.deleted, 0);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.tasks.some((t) => t.id === 'tsk-import-1'), true);

    // 3) 直接集合映射形状
    res = await httpJson(ctx.base, 'POST', '/api/import', {
      body: { vehicles: [{ id: 'veh-direct', name: '直接导入车' }] },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.mode, 'merge');
    assert.equal(res.json.imported, 1);
    assert.equal(res.json.deleted, 0);
    boot = (await httpJson(ctx.base, 'GET', '/api/bootstrap')).json;
    assert.equal(boot.collections.vehicles.some((v) => v.id === 'veh-direct'), true);
    assert.equal(boot.collections.vehicles.length, 7, '5 示例 + extra + direct');

    // 4) replace 往返：当前完整集合去掉一个车辆、加一条任务、改队名
    const beforeReplace = (await httpJson(ctx.base, 'GET', '/api/export')).json;
    const payload = JSON.parse(JSON.stringify(beforeReplace.collections));
    const payloadVehicleCount = payload.vehicles.length;
    payload.vehicles = payload.vehicles.filter((v) => v.id !== 'veh-extra');
    payload.tasks.push({ id: 'tsk-replace-new', title: '替换导入任务', status: '待开始' });
    payload.settings = payload.settings.map((s) => (s.id === 'team' ? { ...s, teamName: '替换战队' } : s));
    const payloadCount = sumCollectionLengths(payload);
    assert.equal(payload.vehicles.length, payloadVehicleCount - 1);

    res = await httpJson(ctx.base, 'POST', '/api/import', { body: { collections: payload, mode: 'replace' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, 'replace');
    assert.equal(res.json.imported, payloadCount);
    assert.equal(res.json.skipped, 0);
    assert.equal(res.json.deleted, 1, '仅不在导入集合中的 veh-extra 被软删除');
    assert.match(res.json.backup.file, /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/);
    // 备份是替换前状态（veh-extra live）
    assert.equal(
      readBackup(ctx.dataDir, res.json.backup.file, (db) =>
        Number(db.prepare("SELECT deleted FROM records WHERE collection = 'vehicles' AND id = 'veh-extra'").get().deleted),
      ),
      0,
    );
    assert.equal(store.getRow('vehicles', 'veh-extra').deleted, true);
    assert.equal(store.getRow('vehicles', 'veh-extra').dirty, true);
    assert.equal(store.getRow('tasks', 'tsk-replace-new').deleted, false);

    // 替换后的导出与 payload 按集合逐一一致
    const afterReplace = (await httpJson(ctx.base, 'GET', '/api/export')).json.collections;
    for (const name of COLLECTIONS) {
      assert.deepEqual(sortById(afterReplace[name]), sortById(payload[name]), `集合 ${name} 应与导入 payload 一致`);
    }
    assert.equal(afterReplace.settings[0].teamName, '替换战队');
    assert.equal(store.getRow('vehicles', 'veh-extra').deleted, true);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：import 非法输入返回 400 且数据库与备份完全不变', async () => {
  const ctx = await startLocal();
  try {
    const store = ctx.app.store;
    const before = JSON.stringify(store.getCollections());
    const beforeRows = store.countRecords();
    const beforeBackups = backupCount(ctx.dataDir);

    const badBodies = [
      {},
      { collections: [] },
      { collections: null },
      { collections: {} },
      { collections: { evil: [] } },
      { collections: { vehicles: {} } },
      { collections: { vehicles: 'not-array' } },
      { collections: { vehicles: [null] } },
      { collections: { vehicles: ['x'] } },
      { collections: { vehicles: [[1, 2]] } },
      { collections: { vehicles: [{ id: '' }] } },
      { collections: { vehicles: [{ id: '   ' }] } },
      { collections: { vehicles: [{ id: 42 }] } },
      { collections: { vehicles: [{ id: 'x'.repeat(201) }] } },
      { collections: { vehicles: [{ id: 'ok\u0000bad' }] } },
      { collections: { vehicles: [{ id: 'ok' }], unknown: [] } },
      { data: { collections: null } },
      { data: { collections: { vehicles: 'x' } } },
      { data: { foo: [] } },
      { vehicles: [], unknown: [] },
      { collections: { vehicles: [] }, mode: 'bogus' },
      { collections: { vehicles: [] }, mode: 123 },
    ];
    for (const body of badBodies) {
      const r = await httpJson(ctx.base, 'POST', '/api/import', { body });
      assert.equal(r.status, 400, `应拒绝：${JSON.stringify(body)} → ${r.status} ${r.text}`);
      assert.equal(r.json.ok, false);
    }
    // 非对象顶层 JSON
    for (const raw of ['[]', '123', '"text"', 'null', '{not json']) {
      const r = await rawRequest(ctx.app.port, {
        method: 'POST',
        path: '/api/import',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      });
      assert.equal(r.status, 400, `应拒绝原始请求体：${raw}`);
    }

    assert.equal(JSON.stringify(store.getCollections()), before, '非法导入不得改动数据');
    assert.equal(store.countRecords(), beforeRows);
    assert.equal(backupCount(ctx.dataDir), beforeBackups, '非法导入不应创建备份');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：restore 需 confirm、校验快照、恢复前自动备份、防穿越并保留当前账号/会话/本地设置', async () => {
  const ctx = await startLocal();
  try {
    const store = ctx.app.store;
    // 认证关闭时建立状态 A：新增 veh-a 后备份（此快照中还没有任何用户）
    let res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-a', { body: { name: 'A 车' } });
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'POST', '/api/backup', { body: {} });
    assert.equal(res.status, 200);
    const backupA = res.json.backup;
    assert.equal(
      readBackup(ctx.dataDir, backupA.file, (db) => Number(db.prepare('SELECT COUNT(*) AS c FROM records').get().c)),
      78,
    );

    // 启用认证，建立状态 B：admin + member、会话、本地设置、修改业务数据
    const admin = await setupAdmin(ctx.base);
    await createUser(ctx.base, admin.token, {
      username: 'member01', password: 'member-pass-123', role: 'member', group: '机械',
    });
    const memberToken = await login(ctx.base, 'member01', 'member-pass-123');
    res = await httpJson(ctx.base, 'PUT', '/api/local-settings', { token: admin.token, body: { theme: 'dark' } });
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-b', { token: admin.token, body: { name: 'B 车' } });
    assert.equal(res.status, 200);
    res = await httpJson(ctx.base, 'PUT', '/api/records/settings/team', {
      token: admin.token,
      body: { teamName: 'B 队', season: '2027 赛季', goal: 'B 目标', motto: 'B', operationsProgress: 10 },
    });
    assert.equal(res.status, 200);
    const stateB = (await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: admin.token })).json;
    assert.equal(stateB.collections.settings[0].teamName, 'B 队');
    assert.equal(stateB.collections.vehicles.some((v) => v.id === 'veh-b'), true);
    const backupsBefore = backupCount(ctx.dataDir);
    const fingerprintB = JSON.stringify(store.getCollections());

    // confirm 校验
    for (const body of [{}, { confirm: 'restore' }, { confirm: 'RESTORE ' }, []]) {
      res = await httpJson(ctx.base, 'POST', `/api/backups/${backupA.file}/restore`, { token: admin.token, body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    // 文件名防护：非法格式 400；格式合法但不存在 404；穿越编码 400
    res = await httpJson(ctx.base, 'POST', '/api/backups/evil.sqlite/restore', { token: admin.token, body: { confirm: 'RESTORE' } });
    assert.equal(res.status, 400);
    res = await httpJson(ctx.base, 'POST', '/api/backups/rmmonitor-19990101-000000.sqlite/restore', { token: admin.token, body: { confirm: 'RESTORE' } });
    assert.equal(res.status, 404);
    for (const badPath of [
      `/api/backups/..%2F..%2Frmmonitor.sqlite/restore`,
      `/api/backups/..%5C..%5Crmmonitor.sqlite/restore`,
      `/api/backups/%2e%2e%2f%2e%2e%2fpackage.json/restore`,
    ]) {
      const raw = await rawRequest(ctx.app.port, {
        method: 'POST',
        path: badPath,
        headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESTORE' }),
      });
      assert.equal(raw.status, 400, badPath);
    }

    // 损坏快照与缺少 records 表的合法 SQLite → 400，且在备份前中止（不产生安全备份）
    writeFileSync(backupPath(ctx.dataDir, 'rmmonitor-20200101-000000.sqlite'), 'not a sqlite file');
    res = await httpJson(ctx.base, 'POST', '/api/backups/rmmonitor-20200101-000000.sqlite/restore', {
      token: admin.token, body: { confirm: 'RESTORE' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /备份快照校验失败/);
    const noRecordsFile = backupPath(ctx.dataDir, 'rmmonitor-20200101-000001.sqlite');
    {
      const db = new DatabaseSync(noRecordsFile);
      try {
        db.exec('CREATE TABLE foo (x INTEGER); INSERT INTO foo (x) VALUES (1);');
      } finally {
        db.close();
      }
    }
    res = await httpJson(ctx.base, 'POST', '/api/backups/rmmonitor-20200101-000001.sqlite/restore', {
      token: admin.token, body: { confirm: 'RESTORE' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /备份快照校验失败/);
    assert.equal(backupCount(ctx.dataDir), backupsBefore + 2, '快照校验失败不应创建安全备份（只多了两个测试文件）');
    assert.equal(JSON.stringify(store.getCollections()), fingerprintB, '失败的恢复不得改动当前数据');

    // 合法恢复：从状态 B 恢复到备份 A 时的业务数据
    res = await httpJson(ctx.base, 'POST', `/api/backups/${backupA.file}/restore`, {
      token: admin.token,
      body: { confirm: 'RESTORE' },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.file, backupA.file);
    assert.equal(res.json.restored, 78);
    assert.match(res.json.backup.file, /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/);
    assert.notEqual(res.json.backup.file, backupA.file);
    assert.equal(backupCount(ctx.dataDir), backupsBefore + 3);

    // 安全备份保存的是恢复前的状态 B（含 veh-b、B 队与当时用户）
    const safety = readBackup(ctx.dataDir, res.json.backup.file, (db) => ({
      vehB: Number(db.prepare("SELECT COUNT(*) AS c FROM records WHERE collection = 'vehicles' AND id = 'veh-b'").get().c),
      team: JSON.parse(db.prepare("SELECT data FROM records WHERE collection = 'settings' AND id = 'team'").get().data).teamName,
      users: Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c),
    }));
    assert.equal(safety.vehB, 1);
    assert.equal(safety.team, 'B 队');
    assert.equal(safety.users, 2);

    // 恢复到备份 A 时的业务数据
    const after = (await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: admin.token })).json;
    assert.equal(after.collections.settings[0].teamName, '示例战队');
    assert.deepEqual(after.collections.vehicles.map((v) => v.id).sort(), ['veh-a', 'veh-air', 'veh-engineer', 'veh-hero', 'veh-infantry', 'veh-sentry']);
    assert.equal(store.getRow('vehicles', 'veh-b'), null, '恢复后不应残留备份之后写入的记录（含墓碑）');

    // 当前用户、会话、本地设置均被保留（备份 A 中没有任何用户）
    res = await httpJson(ctx.base, 'GET', '/api/auth/me', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.user.username, 'admin');
    res = await httpJson(ctx.base, 'GET', '/api/auth/me', { token: memberToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.user.username, 'member01');
    res = await httpJson(ctx.base, 'GET', '/api/auth/users', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.users.length, 2);
    res = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.settings.theme, 'dark');
    assert.equal((await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'member01', password: 'member-pass-123' } })).status, 200);

    // 原备份文件与主库文件均未被移动/删除
    assert.equal(existsSync(backupPath(ctx.dataDir, backupA.file)), true);
    assert.equal(existsSync(path.join(ctx.dataDir, 'rmmonitor.sqlite')), true);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('local API：认证启用后 3 个数据生命周期接口仅 admin 可用；health/manifest 保持兼容', async () => {
  const ctx = await startLocal();
  try {
    const admin = await setupAdmin(ctx.base);
    await createUser(ctx.base, admin.token, { username: 'member01', password: 'member-pass-123', role: 'member', group: '机械' });
    await createUser(ctx.base, admin.token, { username: 'viewer01', password: 'viewer-pass-123', role: 'viewer' });
    const memberToken = await login(ctx.base, 'member01', 'member-pass-123');
    const viewerToken = await login(ctx.base, 'viewer01', 'viewer-pass-123');
    const before = JSON.stringify(ctx.app.store.getCollections());

    const endpoints = [
      ['/api/data/clear-seed', { mode: 'seed' }],
      ['/api/import', { collections: { vehicles: [{ id: 'veh-blocked', name: '不应写入' }] } }],
      ['/api/backups/rmmonitor-19990101-000000.sqlite/restore', { confirm: 'RESTORE' }],
    ];
    for (const [pathname, body] of endpoints) {
      assert.equal((await httpJson(ctx.base, 'POST', pathname, { body })).status, 401, `未登录 ${pathname}`);
      for (const token of [memberToken, viewerToken]) {
        const r = await httpJson(ctx.base, 'POST', pathname, { token, body });
        assert.equal(r.status, 403, `非 admin ${pathname}`);
        assert.equal(r.json.error, '没有权限执行此操作');
      }
    }
    assert.equal(JSON.stringify(ctx.app.store.getCollections()), before, '未授权请求不得改动数据');
    assert.equal(backupCount(ctx.dataDir), 0, '未授权请求不得创建备份');

    // health：service 保持兼容并新增 brand
    let res = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.service, 'robo-master-monitor');
    assert.equal(res.json.brand, 'RoboMonitor');

    // AI manifest：认证启用后的 local 模式仍公开可用，内容保持既有契约
    res = await httpJson(ctx.base, 'GET', '/api/ai/manifest');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.service, 'robo-master-monitor');
    assert.equal(res.json.apiVersion, '1.0');
    assert.equal(res.json.auth.mode, 'local-only');
    assert.ok(Array.isArray(res.json.endpoints));
    assert.ok(res.json.endpoints.some((e) => e.path === '/api/ai/snapshot'));
    assert.equal(JSON.stringify(res.json).includes('rmmonitor-'), false, 'manifest 不应泄露备份文件名/路径');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server 模式：不暴露 clear-seed / import / restore；health 与 AI manifest 仍正常', async () => {
  const ctx = await startLocal({ mode: 'server', env: { RM_SYNC_TOKEN: 'srv-secret-token' } });
  try {
    const endpoints = [
      ['/api/data/clear-seed', { mode: 'seed' }],
      ['/api/import', { collections: { vehicles: [{ id: 'veh-x', name: 'X' }] } }],
      ['/api/backups/rmmonitor-19990101-000000.sqlite/restore', { confirm: 'RESTORE' }],
    ];
    for (const [pathname, body] of endpoints) {
      assert.equal((await httpJson(ctx.base, 'POST', pathname, { body })).status, 401, `无令牌 ${pathname}`);
      assert.equal((await httpJson(ctx.base, 'POST', pathname, { token: 'srv-secret-token', body })).status, 404, `server 模式不暴露 ${pathname}`);
    }
    assert.equal(ctx.app.store.countRecords(), 0);

    let res = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.service, 'robo-master-monitor');
    assert.equal(res.json.brand, 'RoboMonitor');
    assert.equal(res.json.mode, 'server');

    res = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token: 'srv-secret-token' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.service, 'robo-master-monitor');
    assert.equal(res.json.auth.mode, 'bearer');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
