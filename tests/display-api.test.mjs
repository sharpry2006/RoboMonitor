import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { startMonitorServer } from '../src/server.mjs';
import { buildDisplayPayload } from '../src/domain.mjs';
import { cleanDir, cleanEnv, createWebFixture, httpJson, makeTempDir, quietLogger, rawRequest } from './helpers.mjs';

const FORBIDDEN_KEY_RE = /^(?:amount|budget|spent|used|received.*|income|transactions?|reimbursements?|sponsors?|manufacturers?|localSettings|password.*|.*token.*|phone|studentId|contact|note|description|skills)$/i;
const FORBIDDEN_SECRET_VALUES = [
  'SECRET-TEAM-TOKEN', 'SECRET-PASSWORD', 'SECRET-VEHICLE', 'SECRET-QUOTE', 'SECRET-PART', 'SECRET-LOG',
  'SECRET-TASK', 'SECRET-SID', 'SECRET-CONTACT', '13800000000', 'SECRET-MEMBER', 'SECRET-SKILL',
  'SECRET-BUDGET', 'SECRET-TXN', 'SECRET-REIMB', 'SECRET-PROJECT', 'SECRET-MFR', 'SECRET-SPONSOR',
  'SECRET-JOB', 'SECRET-IP', 'SECRET-CODE',
];

function collectKeys(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      collectKeys(item, out);
    }
  }
  return out;
}

function assertNoSensitiveKeys(payload) {
  const keys = collectKeys(payload);
  const badKeys = keys.filter((key) => FORBIDDEN_KEY_RE.test(key));
  assert.deepEqual(badKeys, [], `载荷中出现敏感字段：${badKeys.join(', ')}`);
  const json = JSON.stringify(payload);
  for (const secret of FORBIDDEN_SECRET_VALUES) {
    assert.equal(json.includes(secret), false, `载荷泄露敏感值：${secret}`);
  }
}

function assertDisplayShape(payload) {
  assert.ok(payload && typeof payload === 'object');
  assert.ok(payload.team && typeof payload.team === 'object');
  assert.ok(Array.isArray(payload.vehicles));
  assert.ok(payload.tasks && Array.isArray(payload.tasks.items));
  assert.ok(Array.isArray(payload.members));
  assert.ok(payload.printers && Array.isArray(payload.printers.items));
  assert.match(String(payload.updatedAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assertNoSensitiveKeys(payload);
}

async function startLocalDisplay(overrides = {}) {
  const dir = makeTempDir('rmm-display-local-');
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
    mode: 'local',
    dataDir,
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env,
    webDir,
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
    skipDetect: true,
    now: overrides.now,
  });
  return { app, dir, base: app.url };
}

async function startServerDisplay(envOverrides = {}, extra = {}) {
  const dir = extra.dir || makeTempDir('rmm-display-srv-');
  const env = cleanEnv({
    RM_SYNC_TOKEN: 'srv-secret-token',
    RM_BOT_TOKEN: 'bot-secret-token',
    RM_AI_TOKEN: 'ai-secret-token',
    ...envOverrides,
  });
  const app = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(dir, 'data'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env,
    logger: quietLogger,
    platform: 'linux',
    scanRegistry: false,
    now: extra.now,
  });
  return { app, dir, base: app.url };
}

function richCollections() {
  return {
    settings: [{
      id: 'team',
      teamName: '测试战队',
      season: '2027 赛季',
      goal: '区域赛 · 四强',
      motto: '稳扎稳打',
      operationsProgress: 60,
      competitionDate: '',
      syncToken: 'SECRET-TEAM-TOKEN',
      localSettings: { password: 'SECRET-PASSWORD' },
    }],
    vehicles: [
      {
        id: 'veh-a',
        name: '英雄 A',
        code: '01',
        type: '英雄',
        icon: 'rocket',
        tone: 'cyan',
        status: '联调中',
        order: 1,
        budget: 12345,
        spent: 999,
        description: 'SECRET-VEHICLE-DESC',
        batchQuoteTotal: 888,
        batchQuoteNote: 'SECRET-QUOTE-NOTE',
        standardParts: [{ id: 'p1', name: 'SECRET-PART', qty: 1, unitPrice: 123 }],
        machinedParts: [],
        progress: { mechanical: 90, electrical: 80, algorithm: 70, hardware: 60 },
        checklist: [
          { id: 'a', label: '项A', group: '机械', done: true },
          { id: 'b', label: '项B', group: '电控', done: false },
          { id: 'c', label: '项C', group: '运营', done: true },
        ],
        statusLog: [{ at: '2026-12-01T00:00:00.000Z', status: '维护中', note: 'SECRET-LOG' }],
        ownerId: 'mem-a',
        ownerIds: ['mem-a'],
        dueDate: '2027-01-01',
      },
      {
        id: 'veh-b',
        name: '步兵 B',
        code: '02',
        type: '步兵',
        order: 2,
        progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 },
        modules: [
          { id: 'chassis', name: '底盘', progress: 100 },
          { id: 'gimbal', name: '云台', progress: 100 },
        ],
        checklist: [{ id: 'x', done: false }],
        budget: 5000,
        standardParts: [],
        machinedParts: [],
        serviceStatus: '维护中',
      },
    ],
    tasks: [
      {
        id: 'tsk-1', title: '低优先级任务', vehicleId: 'veh-a', category: '机械', ownerId: 'mem-a',
        assigneeIds: ['mem-a', 'mem-b'], status: '待开始', priority: '低', progress: 0,
        dueDate: '2026-12-19', granularity: 'day', description: 'SECRET-TASK-DESC', tags: ['secret'], source: 'x',
      },
      {
        id: 'tsk-2', title: '高优先级晚截止', vehicleId: 'veh-a', category: '电控', ownerId: 'mem-b',
        assigneeIds: ['mem-b'], status: '进行中', priority: '高', progress: 55,
        dueDate: '2027-01-10', granularity: 'week',
      },
      {
        id: 'tsk-3', title: '高优先级早截止', vehicleId: 'veh-a', category: '算法',
        assigneeIds: ['mem-a'], status: '已完成', priority: '高', progress: 100,
        dueDate: '2026-12-01', granularity: 'month',
      },
      {
        id: 'tsk-4', title: '中优先级无截止', vehicleId: '', category: '运营', ownerId: 'mem-a',
        status: '受阻', priority: '中', progress: 30, dueDate: '', granularity: 'bogus',
      },
      {
        id: 'tsk-5', title: '高优先级最晚', ownerId: 'mem-b', status: '待验收', priority: '高',
        progress: 90, dueDate: '', granularity: 'season',
      },
    ],
    members: [
      {
        id: 'mem-a', name: '陈昊', group: '机械', role: '组长', status: '在队', order: 1,
        studentId: 'SECRET-SID', contact: 'SECRET-CONTACT', phone: '13800000000',
        note: 'SECRET-MEMBER-NOTE', skills: 'SECRET-SKILL',
      },
      { id: 'mem-b', name: '王子昕', group: '电控', role: '组员', status: '在队', order: 2, contact: 'SECRET-CONTACT' },
    ],
    budgets: [{ id: 'bud-1', name: 'SECRET-BUDGET', amount: 50000 }],
    transactions: [{ id: 'txn-1', title: 'SECRET-TXN', amount: 1234, type: '支出', vehicleId: 'veh-a' }],
    reimbursements: [{ id: 'r-1', title: 'SECRET-REIMB', amount: 500, status: '已批准', vehicleId: 'veh-a' }],
    projects: [{ id: 'prj-1', name: 'SECRET-PROJECT', budget: 1000 }],
    manufacturers: [{ id: 'mfr-1', name: 'SECRET-MFR', phone: '13900000000' }],
    sponsors: [{ id: 'spo-1', name: 'SECRET-SPONSOR', amount: 99999, received: 88888, contact: 'SECRET-CONTACT' }],
    printJobs: [{ id: 'job-1', taskName: 'SECRET-JOB' }],
    printers: [
      {
        id: 'prt-1', name: '打印机 1', state: 'printing', stateLabel: '打印中',
        percentage: 42.6, remainingMinutes: 15.4, ip: 'SECRET-IP', access_code: 'SECRET-CODE', connected: true,
      },
      {
        id: 'prt-2', name: '打印机 2', state: 'offline', stateLabel: '离线',
        percentage: null, remainingMinutes: null, connected: false,
      },
    ],
  };
}

test('buildDisplayPayload：严格白名单脱敏、字段与任务排序', () => {
  const fixedNow = new Date('2026-12-20T08:30:00.000Z');
  const payload = buildDisplayPayload(richCollections(), { today: '2026-12-20', now: fixedNow });
  const empty = buildDisplayPayload({}, { today: '2026-12-20', now: fixedNow });
  assertNoSensitiveKeys(empty);
  assert.equal(empty.vehicles.length, 0);
  assert.equal(empty.tasks.total, 0);
  assert.equal(empty.members.length, 0);
  assert.equal(empty.printers.total, 0);
  assert.equal(empty.updatedAt, '2026-12-20T08:30:00.000Z');

  assert.deepEqual(Object.keys(payload).sort(), ['members', 'printers', 'tasks', 'team', 'updatedAt', 'vehicles']);
  assert.deepEqual(
    Object.keys(payload.team).sort(),
    ['competitionDate', 'goal', 'groups', 'motto', 'operations', 'overall', 'season', 'teamName'],
  );
  assert.equal(payload.team.teamName, '测试战队');
  assert.equal(payload.team.season, '2027 赛季');
  assert.equal(payload.team.goal, '区域赛 · 四强');
  assert.equal(payload.team.motto, '稳扎稳打');
  assert.equal(payload.team.competitionDate, '');
  assert.equal(payload.team.operations, 60);
  assert.equal(payload.team.overall, 82);
  assert.deepEqual(payload.team.groups, { mechanical: 95, electrical: 90, algorithm: 85, hardware: 80 });
  assert.equal(payload.updatedAt, '2026-12-20T08:30:00.000Z');
  assertNoSensitiveKeys(payload);

  assert.equal(payload.vehicles.length, 2);
  const hero = payload.vehicles.find((v) => v.id === 'veh-a');
  assert.deepEqual(Object.keys(hero).sort(), [
    'checklistDone', 'checklistTotal', 'code', 'commissioned', 'icon', 'id', 'modules', 'name',
    'overall', 'progress', 'serviceStatus', 'status', 'tone', 'type',
  ]);
  assert.equal(hero.overall, 75);
  assert.deepEqual(hero.progress, { mechanical: 90, electrical: 80, algorithm: 70, hardware: 60 });
  assert.equal(hero.commissioned, false);
  assert.equal(hero.serviceStatus, '');
  assert.equal(hero.icon, 'rocket');
  assert.equal(hero.tone, 'cyan');
  assert.equal(hero.checklistDone, 2);
  assert.equal(hero.checklistTotal, 3);
  assert.deepEqual(hero.modules, []);

  const infantry = payload.vehicles.find((v) => v.id === 'veh-b');
  assert.equal(infantry.overall, 100);
  assert.equal(infantry.commissioned, true);
  assert.equal(infantry.serviceStatus, '维护中');
  assert.equal(infantry.modules.length, 2);
  assert.deepEqual(Object.keys(infantry.modules[0]).sort(), [
    'doneCount', 'drivenByTasks', 'id', 'manualProgress', 'name', 'progress', 'taskCount',
  ]);
  assert.equal(infantry.modules[0].progress, 100);
  assert.equal(infantry.checklistDone, 0);
  assert.equal(infantry.checklistTotal, 1);

  assert.deepEqual(
    Object.keys(payload.tasks).sort(),
    ['blocked', 'completionRate', 'doing', 'done', 'items', 'overdue', 'review', 'todo', 'total'],
  );
  assert.equal(payload.tasks.total, 5);
  assert.equal(payload.tasks.todo, 1);
  assert.equal(payload.tasks.doing, 1);
  assert.equal(payload.tasks.review, 1);
  assert.equal(payload.tasks.done, 1);
  assert.equal(payload.tasks.blocked, 1);
  assert.equal(payload.tasks.overdue, 1);
  assert.equal(payload.tasks.completionRate, 20);
  // 优先级（高→中→低）+ 到期日升序（无截止排后）
  assert.deepEqual(payload.tasks.items.map((task) => task.id), ['tsk-3', 'tsk-2', 'tsk-5', 'tsk-4', 'tsk-1']);
  const firstTask = payload.tasks.items[0];
  assert.deepEqual(Object.keys(firstTask).sort(), [
    'assigneeIds', 'category', 'dueDate', 'granularity', 'id', 'ownerId', 'ownerName',
    'priority', 'progress', 'status', 'title', 'vehicleId',
  ]);
  assert.equal(firstTask.ownerId, 'mem-a');
  assert.equal(firstTask.ownerName, '陈昊');
  assert.deepEqual(firstTask.assigneeIds, ['mem-a']);
  assert.equal(payload.tasks.items.find((task) => task.id === 'tsk-4').granularity, '');
  assert.equal(payload.tasks.items.find((task) => task.id === 'tsk-5').ownerName, '王子昕');

  assert.equal(payload.members.length, 2);
  const chen = payload.members.find((m) => m.id === 'mem-a');
  assert.deepEqual(Object.keys(chen).sort(), [
    'activeCount', 'avgProgress', 'doneCount', 'group', 'id', 'name', 'role', 'status', 'taskCount', 'workloadPct',
  ]);
  assert.equal(chen.avgProgress, 43);
  assert.equal(chen.taskCount, 3);
  assert.equal(chen.activeCount, 1);
  assert.equal(chen.doneCount, 1);
  assert.equal(chen.workloadPct, 25);
  const wang = payload.members.find((m) => m.id === 'mem-b');
  assert.equal(wang.taskCount, 3);
  assert.equal(wang.activeCount, 2);
  assert.equal(wang.avgProgress, 48);
  assert.equal(wang.workloadPct, 50);

  assert.deepEqual(Object.keys(payload.printers).sort(), ['items', 'online', 'printing', 'total']);
  assert.equal(payload.printers.total, 2);
  assert.equal(payload.printers.online, 1);
  assert.equal(payload.printers.printing, 1);
  assert.deepEqual(Object.keys(payload.printers.items[0]).sort(), [
    'id', 'name', 'percentage', 'remainingMinutes', 'state', 'stateLabel',
  ]);
  assert.deepEqual(payload.printers.items[0], {
    id: 'prt-1', name: '打印机 1', state: 'printing', stateLabel: '打印中', percentage: 43, remainingMinutes: 15,
  });
  assert.equal(payload.printers.items[1].percentage, null);
  assert.equal(payload.printers.items[1].remainingMinutes, null);
});

test('buildDisplayPayload：按当前活跃赛季过滤并回退 competitionDate', () => {
  const base = {
    settings: [{
      id: 'team',
      teamName: '赛季战队',
      season: '',
      operationsProgress: 40,
      activeSeasonId: 'season-2027',
      seasons: [
        { id: 'season-2026', name: '2026 赛季', status: 'archived', startDate: '2025-09-01', endDate: '2026-08-31' },
        { id: 'season-2027', name: '2027 赛季', status: 'active', startDate: '2026-09-01', endDate: '2027-08-31' },
      ],
    }],
    vehicles: [
      { id: 'v-old', name: '旧赛季车', seasonId: 'season-2026', progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 } },
      { id: 'v-legacy', name: '无赛季车', progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 } },
      { id: 'v-cur', name: '当前赛季车', seasonId: 'season-2027', budget: 9999, progress: { mechanical: 80, electrical: 60, algorithm: 40, hardware: 20 } },
    ],
    tasks: [
      { id: 't-old', title: '旧任务', seasonId: 'season-2026', status: '已完成', priority: '高', dueDate: '2026-01-01' },
      { id: 't-legacy', title: '无赛季任务', status: '待开始', priority: '高', dueDate: '2026-01-01' },
      { id: 't-cur', title: '当前任务', seasonId: 'season-2027', status: '进行中', priority: '中', dueDate: '2027-03-01' },
    ],
    members: [
      { id: 'm-old', name: '旧队员', seasonId: 'season-2026' },
      { id: 'm-cur', name: '现队员', seasonId: 'season-2027', group: '电控' },
    ],
    budgets: [
      { id: 'b-old', amount: 1000, seasonId: 'season-2026' },
      { id: 'b-cur', amount: 500, seasonId: 'season-2027' },
    ],
    transactions: [
      { id: 'tx-old', amount: 300, seasonId: 'season-2026' },
      { id: 'tx-cur', amount: 100, seasonId: 'season-2027' },
    ],
    reimbursements: [
      { id: 'r-old', amount: 200, seasonId: 'season-2026' },
      { id: 'r-cur', amount: 50, seasonId: 'season-2027' },
    ],
    printers: [
      { id: 'prt-a', name: '打印机A', state: 'idle', stateLabel: '空闲', percentage: 0, remainingMinutes: 0, connected: true },
    ],
    printJobs: [],
  };
  const payload = buildDisplayPayload(base, { today: '2026-12-20', now: new Date('2026-12-20T00:00:00.000Z') });
  assertNoSensitiveKeys(payload);
  assert.deepEqual(payload.vehicles.map((v) => v.id), ['v-cur']);
  assert.deepEqual(payload.tasks.items.map((t) => t.id), ['t-cur']);
  assert.equal(payload.tasks.total, 1);
  assert.deepEqual(payload.members.map((m) => m.id), ['m-cur']);
  assert.equal(payload.printers.total, 1, '打印机为非赛季集合，不受过滤影响');
  assert.equal(payload.team.season, '2027 赛季', '赛季名为空时回退当前活跃赛季名称');
  assert.equal(payload.team.competitionDate, '2027-08-31', '未设比赛日时回退当前赛季 endDate');
  assert.deepEqual(payload.team.groups, { mechanical: 80, electrical: 60, algorithm: 40, hardware: 20 });

  // team.competitionDate 优先于赛季 endDate
  const withDate = structuredClone(base);
  withDate.settings[0].competitionDate = '2027-05-20';
  assert.equal(
    buildDisplayPayload(withDate, { today: '2026-12-20' }).team.competitionDate,
    '2027-05-20',
  );

  // 未配置 seasons / activeSeasonId 时不做过滤
  const noSeason = structuredClone(base);
  delete noSeason.settings[0].seasons;
  delete noSeason.settings[0].activeSeasonId;
  noSeason.settings[0].season = '2027 赛季';
  const unfiltered = buildDisplayPayload(noSeason, { today: '2026-12-20' });
  assert.equal(unfiltered.vehicles.length, 3);
  assert.equal(unfiltered.tasks.total, 3);
  assert.equal(unfiltered.members.length, 2);
  assert.equal(unfiltered.team.competitionDate, '');
});

test('GET /api/display（local）：认证启用后免登录可读、Host 校验保留、按当前赛季过滤', async () => {
  const ctx = await startLocalDisplay();
  try {
    const setup = await httpJson(ctx.base, 'POST', '/api/auth/setup', {
      body: { username: 'admin', password: 'admin-pass-123', displayName: '管理员' },
    });
    assert.equal(setup.status, 200, setup.text);
    // 其他业务接口未登录仍 401
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap')).status, 401);

    const res = await httpJson(ctx.base, 'GET', '/api/display');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assertDisplayShape(res.json);
    assert.ok(res.json.vehicles.length > 0);
    assert.ok(res.json.tasks.items.length > 0);
    assert.ok(res.json.members.length > 0);
    assert.ok(res.json.team.teamName);

    // 本机 Host 校验仍然生效
    const badHost = await rawRequest(ctx.app.port, { path: '/api/display', headers: { Host: 'evil.example' } });
    assert.equal(badHost.status, 403);

    // 写入赛季配置与跨赛季记录：大屏只展示当前活跃赛季
    const team = ctx.app.store.getCollections().settings.find((item) => item.id === 'team');
    ctx.app.store.putLocalRecord('settings', 'team', {
      ...team,
      teamName: '赛季战队',
      season: '2027 赛季',
      activeSeasonId: 'season-2027',
      competitionDate: '2027-05-20',
      seasons: [
        { id: 'season-2026', name: '2026 赛季', status: 'archived', startDate: '2025-09-01', endDate: '2026-08-31' },
        { id: 'season-2027', name: '2027 赛季', status: 'active', startDate: '2026-09-01', endDate: '2027-08-31' },
      ],
    });
    ctx.app.store.putLocalRecord('vehicles', 'veh-2026', {
      id: 'veh-2026', name: '旧赛季车', seasonId: 'season-2026', budget: 9999,
      progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 },
    });
    ctx.app.store.putLocalRecord('vehicles', 'veh-2027', {
      id: 'veh-2027', name: '现役英雄', seasonId: 'season-2027', type: '英雄', icon: 'shield', tone: 'accent',
      budget: 8888, progress: { mechanical: 90, electrical: 80, algorithm: 70, hardware: 60 },
      checklist: [{ id: 'a', done: true }, { id: 'b', done: false }],
    });
    ctx.app.store.putLocalRecord('tasks', 'tsk-2027', {
      id: 'tsk-2027', title: '现役任务', seasonId: 'season-2027', status: '进行中', priority: '高',
      dueDate: '2027-03-01', ownerId: 'mem-2027', description: 'SECRET-TASK-DESC',
    });
    ctx.app.store.putLocalRecord('members', 'mem-2027', {
      id: 'mem-2027', name: '现役队员', seasonId: 'season-2027', group: '电控', contact: 'SECRET-CONTACT',
    });

    const seasonRes = await httpJson(ctx.base, 'GET', '/api/display');
    assert.equal(seasonRes.status, 200, seasonRes.text);
    assertDisplayShape(seasonRes.json);
    assert.equal(seasonRes.json.team.competitionDate, '2027-05-20');
    assert.deepEqual(seasonRes.json.vehicles.map((v) => v.id), ['veh-2027']);
    assert.equal(seasonRes.json.vehicles[0].checklistDone, 1);
    assert.equal(seasonRes.json.vehicles[0].checklistTotal, 2);
    assert.equal(seasonRes.json.tasks.total, 1);
    assert.deepEqual(seasonRes.json.tasks.items.map((t) => t.id), ['tsk-2027']);
    assert.equal(seasonRes.json.tasks.items[0].ownerName, '现役队员');
    assert.deepEqual(seasonRes.json.members.map((m) => m.id), ['mem-2027']);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('GET /api/display（server）：机器令牌鉴权（与 /api/ai/snapshot 一致）与脱敏数据', async () => {
  const fixedNow = () => new Date('2026-12-20T08:30:00.000Z');
  const ctx = await startServerDisplay({}, { now: fixedNow });
  try {
    const unauth = await httpJson(ctx.base, 'GET', '/api/display');
    assert.equal(unauth.status, 401);
    assert.match(String(unauth.headers.get('www-authenticate') || ''), /Bearer/i);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/display', { token: 'wrong-token' })).status, 401);
    // 配置了独立 RM_AI_TOKEN 时，同步 / bot 令牌不能访问（与 AI 接口约定一致）
    assert.equal((await httpJson(ctx.base, 'GET', '/api/display', { token: 'srv-secret-token' })).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/display', { token: 'bot-secret-token' })).status, 401);

    const push = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token: 'srv-secret-token',
      body: {
        records: [
          {
            collection: 'settings', id: 'team',
            data: { id: 'team', teamName: '远程战队', season: '2027 赛季', goal: '八强', motto: '冲', operationsProgress: 50, syncToken: 'SECRET-TEAM-TOKEN' },
            updatedAt: '2026-12-19T00:00:00.000Z', deleted: false,
          },
          {
            collection: 'vehicles', id: 'veh-r',
            data: {
              id: 'veh-r', name: '远程英雄', code: 'R1', type: '英雄', status: '测试中',
              budget: 20000, spent: 5000, description: 'SECRET-VEHICLE-DESC',
              progress: { mechanical: 80, electrical: 70, algorithm: 60, hardware: 50 },
              checklist: [{ id: 'a', done: true }],
            },
            updatedAt: '2026-12-19T00:00:00.000Z', deleted: false,
          },
          {
            collection: 'tasks', id: 'tsk-r',
            data: {
              id: 'tsk-r', title: '远程任务', vehicleId: 'veh-r', category: '机械', ownerId: 'mem-r',
              status: '进行中', priority: '高', progress: 60, dueDate: '2026-12-19', granularity: 'week',
              description: 'SECRET-TASK-DESC',
            },
            updatedAt: '2026-12-19T00:00:00.000Z', deleted: false,
          },
          {
            collection: 'members', id: 'mem-r',
            data: {
              id: 'mem-r', name: '远程队员', group: '机械', role: '组员', status: '在队',
              phone: '13800000000', contact: 'SECRET-CONTACT', studentId: 'SECRET-SID',
            },
            updatedAt: '2026-12-19T00:00:00.000Z', deleted: false,
          },
          {
            collection: 'transactions', id: 'txn-r',
            data: { id: 'txn-r', title: 'SECRET-TXN', amount: 5000, type: '支出', vehicleId: 'veh-r' },
            updatedAt: '2026-12-19T00:00:00.000Z', deleted: false,
          },
        ],
      },
    });
    assert.equal(push.status, 200, push.text);
    assert.ok(push.json.results.every((item) => item.accepted === true));

    const res = await httpJson(ctx.base, 'GET', '/api/display', { token: 'ai-secret-token' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assertDisplayShape(res.json);
    assert.equal(res.json.team.teamName, '远程战队');
    assert.equal(res.json.updatedAt, '2026-12-20T08:30:00.000Z');
    assert.equal(res.json.vehicles.length, 1);
    assert.equal(res.json.vehicles[0].name, '远程英雄');
    assert.equal(res.json.vehicles[0].checklistDone, 1);
    assert.equal(res.json.vehicles[0].checklistTotal, 1);
    assert.equal(res.json.tasks.total, 1);
    assert.equal(res.json.tasks.overdue, 1);
    assert.equal(res.json.tasks.items[0].ownerName, '远程队员');
    assert.equal(res.json.members.length, 1);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('GET /api/display（server）：未配置 RM_AI_TOKEN 时回退 bot 令牌', async () => {
  const ctx = await startServerDisplay({ RM_AI_TOKEN: '' });
  try {
    assert.equal((await httpJson(ctx.base, 'GET', '/api/display')).status, 401);
    const withBot = await httpJson(ctx.base, 'GET', '/api/display', { token: 'bot-secret-token' });
    assert.equal(withBot.status, 200, withBot.text);
    assertDisplayShape(withBot.json);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/display', { token: 'srv-secret-token' })).status, 401);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});
