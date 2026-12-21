import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter } from '../web/js/markdown.js';
import {
  VAULT_DIRS,
  makeId,
  hashContent,
  serializeTask,
  parseTaskFile,
  serializeDoc,
  parseDocFile,
  serializeMember,
  parseMemberFile,
  serializeVehicle,
  parseVehicleFile,
  serializeTeam,
  parseTeamFile,
  computeTaskStats,
  resolveVehicleProgress,
  createMemoryAdapter,
  createVault,
  vault,
  isFolderSupported,
  listDocs,
  getStorageInfo,
  listFiles,
  searchFiles,
  getDoc,
  getTask,
  listTasks,
  listMembers,
  listVehicles,
  getTeam,
  onVaultChange,
  downloadText,
} from '../web/js/vault.js';

/* --------------------------------------------------------------------------
   测试辅助
   -------------------------------------------------------------------------- */

function localDate(y, m, d, h = 12, mi = 0, s = 0) {
  return new Date(y, m - 1, d, h, mi, s);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days, 12, 0, 0);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

// 固定时钟：本地时间 2026-12-20 12:00:00（today = '2026-12-20'）
function fixedNow() {
  return localDate(2026, 12, 20, 12, 0, 0);
}

function makeClock(start = localDate(2026, 12, 20, 9, 0, 0)) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advance(ms = 1000) {
      current += ms;
      return new Date(current);
    },
    set(date) {
      current = (date instanceof Date ? date : new Date(date)).getTime();
    },
  };
}

async function makeVault(options = {}) {
  const adapter = options.adapter || createMemoryAdapter(options.seed || {});
  const v = createVault(adapter, {
    now: options.now || fixedNow,
    ...(options.onChange ? { onChange: options.onChange } : {}),
  });
  const info = await v.init();
  return { vault: v, adapter, info };
}

function isInsideVaultPath(p) {
  if (typeof p !== 'string' || !p) return false;
  if (p.startsWith('/') || p.includes('\\')) return false;
  if (p.endsWith('/')) return false;
  return !p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..');
}

/* --------------------------------------------------------------------------
   1. 序列化 / 解析 roundtrip
   -------------------------------------------------------------------------- */

test('1. 序列化/解析 roundtrip：task / doc / member / vehicle / team，hash 与 makeId', () => {
  // --- task（多负责人、中文、描述换行） ---
  const task = {
    id: 'task-roundtrip',
    title: '英雄底盘装配与走线（中文标题）',
    status: 'done',
    granularity: 'month',
    due: '2026-12-31',
    assignees: ['mem-chen', 'mem-lin'],
    vehicle: 'veh-hero',
    module: 'chassis',
    category: '机械',
    priority: '高',
    tags: ['装配', '走线'],
    createdAt: '2026-12-01T01:02:03.000Z',
    updatedAt: '2026-12-10T04:05:06.000Z',
    completedAt: '2026-12-09T08:00:00.000Z',
    completedBy: '陈昊',
    description: '第一行说明：装配底盘\n第二行说明：整理走线\n第三行：复检',
  };
  const taskText = serializeTask(task);
  const taskFm = parseFrontmatter(taskText);
  assert.equal(taskFm.data.type, 'task');
  assert.equal(taskFm.data.id, task.id);
  assert.deepEqual(taskFm.data.assignees, task.assignees);
  assert.equal(taskFm.data.description, task.description);
  const parsedTask = parseTaskFile('tasks/task-roundtrip.md', taskText);
  assert.equal(parsedTask.path, 'tasks/task-roundtrip.md');
  for (const key of ['id', 'title', 'status', 'granularity', 'due', 'vehicle', 'module', 'category', 'priority', 'createdAt', 'updatedAt', 'completedAt', 'completedBy', 'description']) {
    assert.equal(parsedTask[key], task[key], `task.${key}`);
  }
  assert.deepEqual(parsedTask.assignees, task.assignees);
  assert.deepEqual(parsedTask.tags, task.tags);

  // --- doc（frontmatter + 正文） ---
  const docData = {
    title: '赛季技术总结',
    folder: 'docs',
    tags: ['总结', '技术'],
    status: 'final',
    season: '2027 赛季',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    updatedBy: '队长',
  };
  const docBody = '## 概览\n\n本赛季完成 **5** 台车。\n\n- 底盘\n- 云台\n\n```js\nconst a = 1;\n```';
  const docText = serializeDoc(docData, docBody);
  const docFm = parseFrontmatter(docText);
  assert.equal(docFm.data.type, 'doc');
  assert.equal(docFm.data.title, docData.title);
  assert.deepEqual(docFm.data.tags, docData.tags);
  const parsedDoc = parseDocFile('docs/赛季技术总结.md', docText);
  assert.equal(parsedDoc.path, 'docs/赛季技术总结.md');
  assert.equal(parsedDoc.data.type, 'doc');
  for (const key of ['title', 'folder', 'status', 'season', 'createdAt', 'updatedAt', 'updatedBy']) {
    assert.equal(parsedDoc.data[key], docData[key], `doc.${key}`);
  }
  assert.deepEqual(parsedDoc.data.tags, docData.tags);
  assert.equal(parsedDoc.body.trim(), docBody);

  // --- member ---
  const member = { id: 'mem-001', name: '陈昊', role: '机械组长', group: '机械', order: 2 };
  const memberText = serializeMember(member);
  assert.equal(parseFrontmatter(memberText).data.type, 'member');
  const parsedMember = parseMemberFile('members/mem-001.md', memberText);
  assert.equal(parsedMember.path, 'members/mem-001.md');
  assert.deepEqual(
    { id: parsedMember.id, name: parsedMember.name, role: parsedMember.role, group: parsedMember.group, order: parsedMember.order },
    member,
  );

  // --- vehicle（modules 数组对象 + owners + progress + 旧 type） ---
  const vehicle = {
    id: 'veh-sentry',
    name: '哨兵 S1',
    code: '03',
    type: '哨兵',
    status: '装配中',
    owners: ['mem-chen', 'mem-lin'],
    modules: [
      { id: 'chassis', name: '底盘' },
      { id: 'gimbal', name: '云台', manualProgress: 60 },
      { id: 'navigation', name: '导航' },
    ],
    progress: { mechanical: 70, electrical: 68, algorithm: 58, hardware: 64 },
    order: 3,
  };
  const vehicleText = serializeVehicle(vehicle);
  const vehicleFm = parseFrontmatter(vehicleText);
  assert.equal(vehicleFm.data.type, 'vehicle');
  assert.equal(vehicleFm.data.vehicleType, '哨兵');
  assert.equal(vehicleFm.data.modules.length, 3);
  assert.equal(vehicleFm.data.modules[0].id, 'chassis');
  assert.equal(vehicleFm.data.owners.length, 2);
  const parsedVehicle = parseVehicleFile('vehicles/veh-sentry.md', vehicleText);
  assert.equal(parsedVehicle.path, 'vehicles/veh-sentry.md');
  assert.deepEqual(
    {
      id: parsedVehicle.id, name: parsedVehicle.name, code: parsedVehicle.code, type: parsedVehicle.type,
      status: parsedVehicle.status, owners: parsedVehicle.owners, modules: parsedVehicle.modules,
      progress: parsedVehicle.progress, order: parsedVehicle.order,
    },
    vehicle,
  );
  // 旧车无 modules、旧 type 保留
  const oldVehicle = parseVehicleFile('vehicles/veh-old.md', serializeVehicle({ id: 'veh-old', name: '英雄 H1', type: '英雄', owners: ['mem-a'] }));
  assert.equal(oldVehicle.type, '英雄');
  assert.deepEqual(oldVehicle.modules, []);
  assert.equal(oldVehicle.progress, null);
  assert.equal(oldVehicle.order, 0);

  // --- team ---
  const team = {
    teamName: 'RoboMaster 测试战队',
    season: '2027 赛季',
    goal: '区域赛八强',
    motto: '稳定压倒一切',
    updatedAt: '2026-12-01T00:00:00.000Z',
    updatedBy: '队长',
  };
  const teamText = serializeTeam(team);
  assert.equal(parseFrontmatter(teamText).data.type, 'team');
  const parsedTeam = parseTeamFile('team.md', teamText);
  assert.equal(parsedTeam.path, 'team.md');
  assert.deepEqual(
    {
      teamName: parsedTeam.teamName, season: parsedTeam.season, goal: parsedTeam.goal,
      motto: parsedTeam.motto, updatedAt: parsedTeam.updatedAt, updatedBy: parsedTeam.updatedBy,
    },
    team,
  );

  // --- hash / makeId ---
  assert.equal(hashContent('hello'), hashContent('hello'));
  assert.notEqual(hashContent('hello'), hashContent('hello!'));
  assert.match(hashContent('hello'), /^[0-9a-f]+$/);
  assert.equal(hashContent(''), hashContent(''));
  const ids = new Set();
  for (let i = 0; i < 100; i += 1) ids.add(makeId('task'));
  assert.equal(ids.size, 100);
  for (const id of ids) assert.match(id, /^task-[a-z0-9]+$/);
  assert.match(makeId(), /^id-/);
});

/* --------------------------------------------------------------------------
   2. 任务 CRUD 与过滤
   -------------------------------------------------------------------------- */

test('2. 任务 CRUD：create/get/list/update/toggle/delete 与 status/granularity/assignee/vehicle/query 过滤', async () => {
  const clock = makeClock();
  const { vault: v, adapter } = await makeVault({ now: clock.now });

  const t1 = await v.createTask({
    title: '英雄底盘装配',
    granularity: 'week',
    due: '2026-12-25',
    assignees: ['mem-a', 'mem-b', 'mem-a'],
    vehicle: 'veh-hero',
    module: 'chassis',
    category: '机械',
    priority: '高',
    tags: ['装配', '底盘'],
    description: '第一行\n第二行',
  });
  assert.match(t1.id, /^task-/);
  assert.equal(t1.path, `tasks/${t1.id}.md`);
  assert.equal(t1.status, 'todo');
  assert.equal(t1.granularity, 'week');
  assert.equal(t1.due, '2026-12-25');
  assert.deepEqual(t1.assignees, ['mem-a', 'mem-b']);
  assert.deepEqual(t1.tags, ['装配', '底盘']);
  assert.equal(t1.vehicle, 'veh-hero');
  assert.equal(t1.module, 'chassis');
  assert.equal(t1.category, '机械');
  assert.equal(t1.priority, '高');
  assert.equal(t1.description, '第一行\n第二行');
  assert.equal(t1.completedAt, '');
  assert.equal(t1.completedBy, '');
  assert.ok(t1.createdAt);
  assert.equal(t1.createdAt, t1.updatedAt);
  assert.equal(t1.rev, hashContent(v.getFile(t1.path).content));
  const storedTask = parseFrontmatter(v.getFile(t1.path).content).data;
  assert.equal(storedTask.type, 'task');
  assert.equal(storedTask.id, t1.id);

  clock.advance();
  const t2 = await v.createTask({ title: '默认任务' });
  assert.match(t2.id, /^task-/);
  assert.equal(t2.status, 'todo');
  assert.equal(t2.granularity, 'week');
  assert.equal(t2.priority, '中');
  assert.equal(t2.due, '');
  assert.deepEqual(t2.assignees, []);
  assert.deepEqual(t2.tags, []);
  assert.equal(t2.vehicle, '');
  assert.equal(t2.module, '');
  assert.equal(t2.category, '');
  assert.equal(t2.description, '');

  clock.advance();
  const t3 = await v.createTask({ title: '每日站会', granularity: 'day', assignees: ['mem-c'], due: '2026-12-21' });

  // get
  const fetched = v.getTask(t1.id);
  assert.equal(fetched.path, t1.path);
  assert.equal(fetched.title, '英雄底盘装配');
  assert.equal(fetched.rev, t1.rev);
  assert.equal(v.getTask('task-missing'), null);

  // list + filters
  assert.equal(v.listTasks().length, 3);
  assert.equal(v.listTasks({ status: 'todo' }).length, 3);
  assert.equal(v.listTasks({ granularity: 'day' }).length, 1);
  assert.equal(v.listTasks({ granularity: 'week' }).length, 2);
  assert.equal(v.listTasks({ assignee: 'mem-b' }).length, 1);
  assert.equal(v.listTasks({ assignee: 'mem-b' })[0].id, t1.id);
  assert.equal(v.listTasks({ vehicle: 'veh-hero' }).length, 1);
  assert.equal(v.listTasks({ vehicle: 'veh-hero' })[0].id, t1.id);
  assert.equal(v.listTasks({ query: '第一行' }).length, 1);
  assert.equal(v.listTasks({ query: '第一行' })[0].id, t1.id);
  assert.equal(v.listTasks({ query: '装配 底盘' }).length, 1);
  assert.equal(v.listTasks({ query: '装配 不存在' }).length, 0);
  assert.equal(v.listTasks({ module: 'chassis' }).length, 1);

  // toggle done → completedAt/completedBy
  clock.advance();
  const done = await v.toggleTask(t2.id, '张三');
  assert.equal(done.status, 'done');
  assert.ok(done.completedAt);
  assert.equal(done.completedBy, '张三');
  assert.equal(v.listTasks({ status: 'done' }).length, 1);
  assert.equal(v.listTasks({ status: 'done' })[0].id, t2.id);
  assert.equal(v.listTasks({ includeDone: false }).length, 2);
  assert.ok(v.listTasks({ includeDone: false }).every((task) => task.status === 'todo'));
  assert.equal(v.listTasks({ includeDone: true }).length, 3);

  // toggle back todo → clear completedAt/completedBy
  clock.advance();
  const reopened = await v.toggleTask(t2.id, '李四');
  assert.equal(reopened.status, 'todo');
  assert.equal(reopened.completedAt, '');
  assert.equal(reopened.completedBy, '');
  const rawReopened = parseFrontmatter(v.getFile(t2.path).content).data;
  assert.equal(rawReopened.status, 'todo');
  assert.equal(rawReopened.completedAt, '');
  assert.equal(rawReopened.completedBy, '');
  assert.equal(v.listTasks({ status: 'done' }).length, 0);

  // toggle without doneBy
  const doneNoBy = await v.toggleTask(t2.id);
  assert.equal(doneNoBy.status, 'done');
  assert.ok(doneNoBy.completedAt);
  assert.equal(doneNoBy.completedBy, '');

  // updateTask direct status done with doneBy
  clock.advance();
  const doneByPatch = await v.updateTask(t2.id, { status: 'done', doneBy: '王五' });
  assert.equal(doneByPatch.status, 'done');
  assert.equal(doneByPatch.completedBy, '王五');
  assert.ok(doneByPatch.completedAt);
  const todoAgain = await v.updateTask(t2.id, { status: 'todo' });
  assert.equal(todoAgain.status, 'todo');
  assert.equal(todoAgain.completedAt, '');
  assert.equal(todoAgain.completedBy, '');

  // updateTask fields
  clock.advance();
  const beforeT1 = v.getTask(t1.id);
  const updated = await v.updateTask(t1.id, {
    title: '英雄底盘装配（改）',
    priority: '低',
    assignees: ['mem-c'],
    due: '2026-12-31',
    description: '改后的描述',
  });
  assert.equal(updated.id, t1.id);
  assert.equal(updated.path, t1.path);
  assert.equal(updated.title, '英雄底盘装配（改）');
  assert.equal(updated.priority, '低');
  assert.deepEqual(updated.assignees, ['mem-c']);
  assert.equal(updated.due, '2026-12-31');
  assert.equal(updated.description, '改后的描述');
  assert.equal(updated.createdAt, beforeT1.createdAt);
  assert.ok(updated.updatedAt > beforeT1.updatedAt);
  assert.equal(updated.rev, hashContent(v.getFile(t1.path).content));
  assert.notEqual(updated.rev, beforeT1.rev);
  assert.equal(v.getTask(t1.id).title, '英雄底盘装配（改）');
  await assert.rejects(() => v.updateTask('task-missing', { title: 'x' }), /任务不存在/);
  await assert.rejects(() => v.toggleTask('task-missing'), /任务不存在/);

  // delete
  assert.equal(v.listFiles().filter((f) => f.path.startsWith('tasks/')).length, 3);
  assert.equal(await v.deleteTask(t3.id), true);
  assert.equal(v.getTask(t3.id), null);
  assert.equal(await v.deleteTask(t3.id), false);
  assert.equal(v.listFiles().filter((f) => f.path.startsWith('tasks/')).length, 2);
  assert.equal(await adapter.read(t3.path), null);
});

/* --------------------------------------------------------------------------
   3. computeTaskStats
   -------------------------------------------------------------------------- */

test('3. computeTaskStats：byGranularity / byMember / overdue / completionRate，空任务不除零', () => {
  const today = '2026-12-20';
  const tasks = [
    { status: 'done', granularity: 'day', due: '2026-12-19', assignees: ['m1'] },
    { status: 'todo', granularity: 'day', due: '2026-12-19', assignees: ['m1', 'm2'] },
    { status: 'todo', granularity: 'week', due: '2026-12-20', assignees: ['m2'] },
    { status: 'done', granularity: 'week', due: '2026-12-25', assignees: ['m3'] },
    { status: 'todo', granularity: 'month', due: '2027-01-10', assignees: [] },
    { status: 'todo', granularity: 'season', due: '', assignees: ['m1'] },
  ];
  const stats = computeTaskStats(tasks, today);
  assert.equal(stats.total, 6);
  assert.equal(stats.done, 2);
  assert.equal(stats.todo, 4);
  assert.equal(stats.overdue, 1); // 仅 12-19 的 todo；已完成逾期不计
  assert.equal(stats.completionRate, 33); // round(2/6*100)
  assert.deepEqual(stats.byGranularity, {
    day: { total: 2, done: 1 },
    week: { total: 2, done: 1 },
    month: { total: 1, done: 0 },
    season: { total: 1, done: 0 },
  });
  assert.deepEqual(stats.byMember, {
    m1: { total: 3, done: 1 },
    m2: { total: 2, done: 0 },
    m3: { total: 1, done: 1 },
  });

  // 不同 today：due === today 不算逾期；due < today 才算
  assert.equal(computeTaskStats(tasks, '2026-12-18').overdue, 0);
  assert.equal(computeTaskStats(tasks, '2026-12-21').overdue, 2);

  // 空任务：不除零
  const empty = computeTaskStats([], today);
  assert.equal(empty.total, 0);
  assert.equal(empty.done, 0);
  assert.equal(empty.todo, 0);
  assert.equal(empty.overdue, 0);
  assert.equal(empty.completionRate, 0);
  assert.deepEqual(empty.byGranularity, {
    day: { total: 0, done: 0 },
    week: { total: 0, done: 0 },
    month: { total: 0, done: 0 },
    season: { total: 0, done: 0 },
  });
  assert.deepEqual(empty.byMember, {});
  assert.equal(computeTaskStats(undefined, today).total, 0);
  assert.equal(computeTaskStats(null, today).completionRate, 0);

  // today 缺省使用本地今天：很久以前的任务必逾期
  const old = computeTaskStats([{ status: 'todo', granularity: 'day', due: '2000-01-01', assignees: [] }]);
  assert.equal(old.overdue, 1);
  const future = computeTaskStats([{ status: 'todo', granularity: 'day', due: '2999-01-01', assignees: [] }]);
  assert.equal(future.overdue, 0);
});

/* --------------------------------------------------------------------------
   4. resolveVehicleProgress
   -------------------------------------------------------------------------- */

test('4. resolveVehicleProgress：模块 done/total、manualProgress 回退、无 modules 四维回退、整车=模块均值', () => {
  const vehicle = {
    id: 'veh-1',
    modules: [
      { id: 'chassis', name: '底盘' },
      { id: 'gimbal', name: '云台', manualProgress: 40 },
      { id: 'navigation', name: '导航' },
      { id: 'extra', name: '扩展', progress: 75 },
      { id: 'empty', name: '空模块' },
    ],
    progress: { mechanical: 10, electrical: 10, algorithm: 10, hardware: 10 },
  };
  const tasks = [
    { vehicle: 'veh-1', module: 'chassis', status: 'done' },
    { vehicle: 'veh-1', module: 'chassis', status: 'todo' },
    { vehicle: 'veh-1', module: 'navigation', status: 'todo' },
    { vehicle: 'veh-2', module: 'navigation', status: 'done' }, // 其它车辆忽略
    { vehicle: 'veh-1', module: '', status: 'done' }, // 未归模块忽略
  ];
  const resolved = resolveVehicleProgress(vehicle, tasks);
  assert.equal(resolved.modules.length, 5);
  assert.deepEqual(resolved.modules[0], { id: 'chassis', name: '底盘', progress: 50, total: 2, done: 1 });
  assert.deepEqual(resolved.modules[1], { id: 'gimbal', name: '云台', progress: 40, total: 0, done: 0 });
  assert.deepEqual(resolved.modules[2], { id: 'navigation', name: '导航', progress: 0, total: 1, done: 0 });
  assert.deepEqual(resolved.modules[3], { id: 'extra', name: '扩展', progress: 75, total: 0, done: 0 });
  assert.deepEqual(resolved.modules[4], { id: 'empty', name: '空模块', progress: 0, total: 0, done: 0 });
  // (50 + 40 + 0 + 75 + 0) / 5 = 33
  assert.equal(resolved.overall, 33);

  // 全完成模块 → 100
  const allDone = resolveVehicleProgress(
    { id: 'veh-2', modules: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] },
    [
      { vehicle: 'veh-2', module: 'a', status: 'done' },
      { vehicle: 'veh-2', module: 'b', status: 'done' },
    ],
  );
  assert.equal(allDone.modules[0].progress, 100);
  assert.equal(allDone.modules[1].progress, 100);
  assert.equal(allDone.overall, 100);

  // 无 modules 旧车 → 四维均值
  const oldVehicle = {
    id: 'veh-old',
    modules: [],
    progress: { mechanical: 80, electrical: 60, algorithm: 40, hardware: 20 },
  };
  const oldResolved = resolveVehicleProgress(oldVehicle, tasks);
  assert.deepEqual(oldResolved.modules, []);
  assert.equal(oldResolved.overall, 50);

  // 无 modules 且无 progress → 0
  assert.deepEqual(resolveVehicleProgress({ id: 'veh-none' }, []), { modules: [], overall: 0 });
  assert.deepEqual(resolveVehicleProgress({}, undefined), { modules: [], overall: 0 });

  // 单模块均值：module.manualProgress 优先于车辆四维
  const single = resolveVehicleProgress(
    { id: 'veh-3', modules: [{ id: 'chassis', name: '底盘', manualProgress: 80 }], progress: { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 } },
    [],
  );
  assert.equal(single.overall, 80);
});

/* --------------------------------------------------------------------------
   5. 文档 CRUD、模板与过滤
   -------------------------------------------------------------------------- */

test('5. 文档：createDoc 各模板、saveDoc 修改/移动路径、listDocs 过滤排序、deleteDoc/getDoc、排除结构化文件', async () => {
  const clock = makeClock();
  const { vault: v } = await makeVault({ now: clock.now });

  const templateChecks = {
    blank: [],
    meeting: ['会议信息', '日期', '参会人', '议题', '结论', '待办', '- [ ]'],
    'season-archive': ['概览', '车辆', '成员', '任务', '复盘', '附件清单'],
    retro: ['做得好', '待改进', '行动项'],
    spec: ['目的', '适用范围', '条款', '变更记录'],
    tasklist: ['每日', '每周', '每月', '赛季', '- [ ]'],
  };
  const createdPaths = {};
  for (const [template, keywords] of Object.entries(templateChecks)) {
    clock.advance();
    const created = await v.createDoc({ title: `模板-${template}`, template, tags: ['tpl'], season: '2027 赛季' });
    assert.equal(created.path, `docs/模板-${template}.md`);
    assert.equal(created.folder, 'docs');
    createdPaths[template] = created.path;
    const doc = v.getDoc(created.path);
    assert.equal(doc.data.type, 'doc');
    assert.equal(doc.data.title, `模板-${template}`);
    assert.equal(doc.data.folder, 'docs');
    assert.equal(doc.data.status, 'draft');
    assert.deepEqual(doc.data.tags, ['tpl']);
    assert.equal(doc.data.season, '2027 赛季');
    assert.ok(doc.data.createdAt);
    assert.equal(doc.data.createdAt, doc.data.updatedAt);
    assert.equal(doc.rev, created.rev);
    assert.equal(doc.rev, hashContent(v.getFile(created.path).content));
    for (const keyword of keywords) {
      assert.ok(doc.body.includes(keyword), `${template} 正文应包含 ${keyword}`);
    }
    if (template === 'blank') assert.equal(doc.body.trim(), '');
    const fm = parseFrontmatter(v.getFile(created.path).content).data;
    assert.equal(fm.type, 'doc');
    assert.equal(fm.folder, 'docs');
  }

  // 重名自动 -2
  clock.advance();
  const dup = await v.createDoc({ title: '模板-blank', template: 'blank' });
  assert.equal(dup.path, 'docs/模板-blank-2.md');

  // 自定义内容与 folder/status
  clock.advance();
  const custom = await v.createDoc({
    title: '自定义文档',
    content: '# 我的正文\n\n- a\n- b',
    status: 'final',
    tags: ['x', 'y'],
    folder: 'notes',
  });
  assert.equal(custom.path, 'notes/自定义文档.md');
  const customDoc = v.getDoc(custom.path);
  assert.equal(customDoc.data.folder, 'notes');
  assert.equal(customDoc.data.status, 'final');
  assert.deepEqual(customDoc.data.tags, ['x', 'y']);
  assert.ok(customDoc.body.includes('# 我的正文'));
  assert.ok(customDoc.body.includes('- a'));

  // 结构化文件不出现在 listDocs
  const task = await v.createTask({ title: '不该出现在文档里' });
  await v.saveMember({ id: 'mem-a', name: '甲' });
  await v.saveVehicle({ id: 'veh-a', name: '车' });
  await v.saveTeam({ teamName: '队' });
  const allDocs = v.listDocs();
  assert.ok(allDocs.every((item) => item.path.endsWith('.md')));
  assert.ok(allDocs.every((item) => !item.path.startsWith('tasks/') && !item.path.startsWith('members/') && !item.path.startsWith('vehicles/') && item.path !== 'team.md'));
  assert.ok(!allDocs.some((item) => item.path === task.path));
  assert.equal(v.listDocs({ folder: 'tasks' }).length, 0);
  assert.equal(v.listDocs({ folder: 'members' }).length, 0);
  assert.equal(v.listDocs({ folder: 'vehicles' }).length, 0);

  // saveDoc 同目录修改
  const meetingPath = createdPaths.meeting;
  const before = v.getDoc(meetingPath);
  clock.advance();
  const saved = await v.saveDoc(meetingPath, {
    title: '周会纪要',
    tags: ['会议'],
    status: 'final',
    body: '## 议题\n- 新议题',
  }, { baseRev: before.rev });
  assert.equal(saved.conflict, false);
  assert.equal(saved.path, meetingPath);
  const after = v.getDoc(meetingPath);
  assert.equal(after.data.title, '周会纪要');
  assert.deepEqual(after.data.tags, ['会议']);
  assert.equal(after.data.status, 'final');
  assert.equal(after.data.createdAt, before.data.createdAt);
  assert.ok(after.updatedAt > before.updatedAt);
  assert.ok(after.data.updatedAt > before.data.updatedAt);
  assert.equal(after.data.season, '2027 赛季');
  assert.ok(after.body.includes('新议题'));
  assert.ok(!after.body.includes('参会人'));
  assert.notEqual(after.rev, before.rev);
  const savedFm = parseFrontmatter(v.getFile(meetingPath).content).data;
  assert.equal(savedFm.type, 'doc');
  assert.equal(savedFm.title, '周会纪要');
  assert.equal(savedFm.status, 'final');

  // saveDoc folder 改变 → 移动到新路径
  const retroPath = createdPaths.retro;
  const retroBefore = v.getDoc(retroPath);
  clock.advance();
  const moved = await v.saveDoc(retroPath, { folder: 'archive' });
  assert.equal(moved.conflict, false);
  assert.equal(moved.path, 'archive/模板-retro.md');
  assert.equal(moved.moved, true);
  assert.equal(moved.oldPath, retroPath);
  assert.equal(v.getDoc(retroPath), null);
  const movedDoc = v.getDoc('archive/模板-retro.md');
  assert.equal(movedDoc.data.folder, 'archive');
  assert.equal(movedDoc.data.title, '模板-retro');
  assert.equal(movedDoc.body.trim(), retroBefore.body.trim());
  assert.equal(v.listFiles().some((f) => f.path === retroPath), false);
  assert.ok(v.listDocs({ folder: 'archive' }).some((item) => item.path === 'archive/模板-retro.md'));

  // 移动到已有同名文件的目录 → 自动 -2
  await v.saveDoc(createdPaths.spec, { folder: 'archive' });
  const specMoved = v.getDoc('archive/模板-spec.md');
  assert.ok(specMoved);
  clock.advance();
  const movedCollision = await v.saveDoc(createdPaths['season-archive'], { folder: 'archive' });
  assert.equal(movedCollision.path, 'archive/模板-season-archive.md');
  // 前面只移动了 retro / spec，不冲突；再造一个同名冲突
  const archiveDup = await v.createDoc({ title: '模板-tasklist', folder: 'archive' });
  assert.equal(archiveDup.path, 'archive/模板-tasklist.md');
  clock.advance();
  const movedCollision2 = await v.saveDoc(createdPaths.tasklist, { folder: 'archive' });
  assert.equal(movedCollision2.conflict, false);
  assert.equal(movedCollision2.path, 'archive/模板-tasklist-2.md');
  assert.ok(v.getDoc('archive/模板-tasklist.md'));
  assert.ok(v.getDoc('archive/模板-tasklist-2.md'));
  assert.equal(v.getDoc(createdPaths.tasklist), null);

  // listDocs 过滤：folder / tag / status / query
  assert.deepEqual(v.listDocs({ folder: 'notes' }).map((d) => d.path), ['notes/自定义文档.md']);
  assert.deepEqual(v.listDocs({ tag: '会议' }).map((d) => d.path), [meetingPath]);
  assert.ok(v.listDocs({ status: 'draft' }).every((d) => d.status === 'draft'));
  assert.ok(v.listDocs({ status: 'draft' }).every((d) => d.path !== meetingPath && d.path !== custom.path));
  assert.deepEqual(v.listDocs({ status: 'final', folder: 'docs' }).map((d) => d.path), [meetingPath]);
  assert.equal(v.listDocs({ query: '新议题' }).length, 1);
  assert.equal(v.listDocs({ query: '新议题' })[0].path, meetingPath);
  assert.equal(v.listDocs({ query: '不存在的关键词' }).length, 0);
  // 已移入 archive 的文档仍可按标题查询命中
  assert.ok(v.listDocs({ query: '模板-retro' }).some((d) => d.path === 'archive/模板-retro.md'));

  // 排序：updatedAt 倒序（上面断言若逻辑正确可命中；此处另建三篇验证严格倒序）
  clock.advance(5000);
  const sortA = await v.createDoc({ title: '排序A', template: 'blank' });
  clock.advance(5000);
  const sortB = await v.createDoc({ title: '排序B', template: 'blank' });
  clock.advance(5000);
  const sortC = await v.createDoc({ title: '排序C', template: 'blank' });
  const listed = v.listDocs();
  const times = listed.map((d) => d.updatedAt);
  const sortedTimes = times.slice().sort((a, b) => String(b).localeCompare(String(a)));
  assert.deepEqual(times, sortedTimes);
  const indexOf = (path) => listed.findIndex((d) => d.path === path);
  assert.ok(indexOf(sortC.path) < indexOf(sortB.path));
  assert.ok(indexOf(sortB.path) < indexOf(sortA.path));
  assert.equal(listed[0].path, sortC.path);
  const sample = listed.find((d) => d.path === sortC.path);
  assert.equal(sample.title, '排序C');
  assert.equal(sample.folder, 'docs');
  assert.equal(sample.status, 'draft');
  assert.equal(sample.updatedBy, '');
  assert.equal(typeof sample.excerpt, 'string');

  // getDoc / deleteDoc
  assert.equal(v.getDoc('docs/not-exist.md'), null);
  assert.equal(await v.deleteDoc(custom.path), true);
  assert.equal(v.getDoc(custom.path), null);
  assert.equal(await v.deleteDoc(custom.path), false);
  assert.equal(v.listDocs({ folder: 'notes' }).length, 0);
});

/* --------------------------------------------------------------------------
   6. importMarkdownFiles
   -------------------------------------------------------------------------- */

test('6. importMarkdownFiles：自动补 frontmatter/title、重名 -2、中文文件名、frontmatter 保留、skipped', async () => {
  const { vault: v } = await makeVault();
  const res = await v.importMarkdownFiles([
    { name: '会议纪要.md', text: '# 周会记录\n\n讨论底盘进度与云台装配' },
    { name: '会议纪要.md', text: '# 第二次周会\n内容' },
    { name: 'plain-note.md', text: '只有正文没有标题' },
    { name: '赛季总结.md', text: '# 赛季总结\n\n## 亮点\n- 稳定' },
    { name: 'with-fm.md', text: '---\ntitle: 已有标题\ntags: [a, b]\nstatus: final\nseason: 2027 赛季\n---\n# 正文\n已有 frontmatter 的内容' },
    { name: '重复.md', text: '第一份' },
    { name: '重复.md', text: '第二份' },
    { name: '', text: '' },
  ]);
  assert.deepEqual(res.imported, [
    'docs/会议纪要.md',
    'docs/会议纪要-2.md',
    'docs/plain-note.md',
    'docs/赛季总结.md',
    'docs/with-fm.md',
    'docs/重复.md',
    'docs/重复-2.md',
  ]);
  assert.equal(res.skipped.length, 1);

  // 无 frontmatter：自动补 title / frontmatter（type=doc、folder=docs）
  const first = v.getDoc('docs/会议纪要.md');
  assert.equal(first.data.type, 'doc');
  assert.equal(first.data.title, '周会记录');
  assert.equal(first.data.folder, 'docs');
  assert.equal(first.data.status, 'draft');
  assert.deepEqual(first.data.tags, []);
  assert.ok(first.body.includes('# 周会记录'));
  assert.ok(first.body.includes('云台装配'));
  const firstFile = v.getFile('docs/会议纪要.md');
  assert.ok(firstFile.content.trimStart().startsWith('---'));
  const firstFm = parseFrontmatter(firstFile.content).data;
  assert.equal(firstFm.type, 'doc');
  assert.equal(firstFm.title, '周会记录');
  assert.equal(firstFm.folder, 'docs');
  assert.ok(firstFm.createdAt);
  assert.ok(firstFm.updatedAt);

  // 重名 -2
  const second = v.getDoc('docs/会议纪要-2.md');
  assert.equal(second.data.title, '第二次周会');
  assert.ok(second.body.includes('第二次周会'));

  // 无标题：title 用文件名
  const plain = v.getDoc('docs/plain-note.md');
  assert.equal(plain.data.title, 'plain-note');
  assert.ok(plain.body.includes('只有正文没有标题'));

  // 中文文件名
  const cn = v.getDoc('docs/赛季总结.md');
  assert.equal(cn.data.title, '赛季总结');
  assert.ok(cn.body.includes('## 亮点'));

  // 已有 frontmatter：保留 title/tags/status/season，type 归一为 doc、folder=docs
  const withFm = v.getDoc('docs/with-fm.md');
  assert.equal(withFm.data.title, '已有标题');
  assert.deepEqual(withFm.data.tags, ['a', 'b']);
  assert.equal(withFm.data.status, 'final');
  assert.equal(withFm.data.season, '2027 赛季');
  assert.equal(withFm.data.type, 'doc');
  assert.equal(withFm.data.folder, 'docs');
  assert.ok(withFm.body.includes('# 正文'));
  assert.ok(withFm.body.includes('已有 frontmatter 的内容'));

  // 同批次重名
  assert.ok(v.getDoc('docs/重复.md').body.includes('第一份'));
  assert.ok(v.getDoc('docs/重复-2.md').body.includes('第二份'));

  // 再次导入同名文件 → -3
  const again = await v.importMarkdownFiles([{ name: '会议纪要.md', text: '# 第三次\n内容' }]);
  assert.deepEqual(again.imported, ['docs/会议纪要-3.md']);
  assert.deepEqual(again.skipped, []);

  // 导出内容包含全部导入文档
  const exported = await v.exportAllFiles();
  for (const p of [...res.imported, ...again.imported]) {
    const item = exported.find((f) => f.path === p);
    assert.ok(item, `exportAllFiles 应包含 ${p}`);
    assert.equal(item.content, v.getFile(p).content);
  }
  assert.equal(v.listFiles().length, exported.length);
});

/* --------------------------------------------------------------------------
   7. 冲突处理
   -------------------------------------------------------------------------- */

test('7. 冲突：saveFile / saveDoc 带旧 baseRev 不覆盖原文件、生成 .conflict- 副本并含 conflictOf', async () => {
  const clock = makeClock();
  const { vault: v } = await makeVault({ now: clock.now });

  // --- saveFile ---
  clock.advance();
  const created = await v.createDoc({ title: '冲突演示', template: 'blank', content: '版本一' });
  const path = created.path;
  assert.equal(path, 'docs/冲突演示.md');
  const rev1 = created.rev;
  assert.equal(rev1, v.getFile(path).rev);

  // baseRev 匹配 → 正常覆盖
  clock.advance();
  const content2 = v.getFile(path).content.replace('版本一', '版本二');
  const r2 = await v.saveFile(path, content2, { baseRev: rev1 });
  assert.equal(r2.conflict, false);
  assert.equal(r2.path, path);
  assert.equal(r2.entry.path, path);
  const rev2 = r2.entry.rev;
  assert.notEqual(rev2, rev1);
  assert.ok(v.getFile(path).content.includes('版本二'));

  // baseRev 过期 → 不覆盖原文件，写冲突副本
  clock.advance();
  const content3 = v.getFile(path).content.replace('版本二', '版本三-外部');
  const r3 = await v.saveFile(path, content3, { baseRev: rev1 });
  assert.equal(r3.conflict, true);
  assert.notEqual(r3.savedPath, path);
  assert.equal(r3.entry.path, r3.savedPath);
  assert.match(r3.savedPath, /^docs\/冲突演示\.conflict-\d{8}-\d{6}\.md$/);
  assert.equal(r3.current.path, path);
  assert.equal(r3.current.rev, rev2);
  assert.ok(r3.current.content.includes('版本二'));
  // 原文件未被覆盖
  assert.equal(v.getFile(path).rev, rev2);
  assert.ok(v.getFile(path).content.includes('版本二'));
  assert.ok(!v.getFile(path).content.includes('版本三-外部'));
  // 冲突副本内容 + frontmatter conflictOf
  assert.ok(r3.entry.content.includes('版本三-外部'));
  const conflictFm = parseFrontmatter(r3.entry.content).data;
  assert.equal(conflictFm.conflictOf, path);
  assert.equal(conflictFm.type, 'doc');
  assert.equal(conflictFm.title, '冲突演示');
  assert.equal(conflictFm.folder, 'docs');
  // 冲突副本进入缓存与列表
  assert.ok(v.getFile(r3.savedPath));
  assert.ok(v.listFiles().some((f) => f.path === r3.savedPath));
  const listedConflict = v.listDocs().find((d) => d.path === r3.savedPath);
  assert.ok(listedConflict);
  assert.equal(listedConflict.conflictOf, path);
  assert.equal(listedConflict.isConflict, true);

  // 同一秒内再次冲突 → 副本路径仍唯一
  const r4 = await v.saveFile(path, '版本四-无 frontmatter', { baseRev: rev1 });
  assert.equal(r4.conflict, true);
  assert.notEqual(r4.savedPath, r3.savedPath);
  assert.match(r4.savedPath, /^docs\/冲突演示\.conflict-\d{8}-\d{6}(-\d+)?\.md$/);
  assert.equal(parseFrontmatter(r4.entry.content).data.conflictOf, path);
  assert.ok(r4.entry.content.includes('版本四-无 frontmatter'));
  // r4 的副本不影响原文件
  assert.equal(v.getFile(path).rev, rev2);

  // 不带 baseRev → 正常覆盖
  clock.advance();
  const r5 = await v.saveFile(path, '裸内容覆盖', {});
  assert.equal(r5.conflict, false);
  assert.equal(r5.path, path);
  assert.equal(v.getFile(path).content, '裸内容覆盖');
  assert.equal(r5.entry.rev, hashContent('裸内容覆盖'));

  // --- saveDoc ---
  clock.advance();
  const d1 = await v.createDoc({ title: '文档冲突', template: 'blank', content: '原始正文' });
  const docPath = d1.path;
  const revA = d1.rev;
  clock.advance();
  const d2 = await v.saveDoc(docPath, { body: '第一次修改' }, { baseRev: revA });
  assert.equal(d2.conflict, false);
  assert.equal(d2.path, docPath);
  const revB = d2.entry.rev;
  assert.notEqual(revB, revA);
  assert.ok(v.getDoc(docPath).body.includes('第一次修改'));

  clock.advance();
  const d3 = await v.saveDoc(docPath, { title: '文档冲突-改名', body: '过期修改内容' }, { baseRev: revA });
  assert.equal(d3.conflict, true);
  assert.equal(d3.path, d3.savedPath);
  assert.notEqual(d3.savedPath, docPath);
  assert.match(d3.savedPath, /^docs\/文档冲突\.conflict-\d{8}-\d{6}\.md$/);
  assert.equal(d3.current.path, docPath);
  assert.equal(d3.current.rev, revB);
  assert.equal(v.getDoc(docPath).rev, revB);
  // 原文档未被覆盖
  assert.ok(v.getDoc(docPath).body.includes('第一次修改'));
  assert.ok(!v.getDoc(docPath).body.includes('过期修改内容'));
  assert.equal(v.getDoc(docPath).data.title, '文档冲突');
  // 冲突副本结构
  const conflictDoc = v.getDoc(d3.savedPath);
  assert.ok(conflictDoc);
  assert.ok(conflictDoc.body.includes('过期修改内容'));
  assert.equal(conflictDoc.data.conflictOf, docPath);
  assert.equal(conflictDoc.data.folder, 'docs');
  assert.equal(conflictDoc.data.title, '文档冲突-改名');
  const savedConflictFm = parseFrontmatter(v.getFile(d3.savedPath).content).data;
  assert.equal(savedConflictFm.conflictOf, docPath);
  assert.equal(savedConflictFm.type, 'doc');

  // saveDoc 改 folder 且 baseRev 过期 → 冲突，不移动原文件
  clock.advance();
  const d4 = await v.saveDoc(docPath, { folder: 'archive', body: '移动冲突内容' }, { baseRev: revA });
  assert.equal(d4.conflict, true);
  assert.ok(v.getDoc(docPath));
  assert.equal(v.getDoc(docPath).data.folder, 'docs');
  assert.ok(v.getDoc(docPath).body.includes('第一次修改'));
  assert.equal(v.getDoc(d4.savedPath).data.folder, 'docs');
  assert.ok(v.getDoc(d4.savedPath).body.includes('移动冲突内容'));
  assert.equal(v.getDoc(d4.savedPath).data.conflictOf, docPath);
  assert.ok(!v.listFiles().some((f) => f.path === 'archive/文档冲突.md'));
});

/* --------------------------------------------------------------------------
   8. seedFromLegacy
   -------------------------------------------------------------------------- */

test('8. seedFromLegacy：team/members/vehicles（哨兵 modules + 旧车无 modules）/tasks（旧 5 状态）/归档文档、幂等、getDisplayData', async () => {
  const today = '2026-12-20';
  const clock = makeClock(localDate(2026, 12, 20, 12, 0, 0));
  const { vault: v } = await makeVault({ now: clock.now });

  const legacy = {
    settings: [{
      id: 'team',
      teamName: '测试战队',
      season: '2027 赛季',
      goal: '区域赛八强',
      motto: '稳定压倒一切',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }],
    members: [
      { id: 'mem-a', name: '陈昊', role: '机械组长', group: '机械', order: 1, skills: 'SolidWorks' },
      { id: 'mem-b', name: '林可', role: '电控组员', group: '电控', order: 2 },
    ],
    vehicles: [
      {
        id: 'veh-old', name: '英雄 H1', code: '01', type: '英雄', status: '联调中',
        ownerId: 'mem-a',
        progress: { mechanical: 80, electrical: 60, algorithm: 40, hardware: 20 },
        order: 1,
      },
      {
        id: 'veh-sentry', name: '哨兵 S1', code: '03', type: '哨兵', status: '装配中',
        ownerIds: ['mem-a', 'mem-b'],
        modules: [
          { id: 'chassis', name: '底盘', progress: 70 },
          { id: 'gimbal', name: '云台', progress: 60 },
          { id: 'navigation', name: '导航', progress: 50 },
        ],
        order: 2,
      },
      {
        id: 'veh-dart', name: '飞镖 D1', code: '05', type: '飞镖', status: '设计中',
        ownerId: 'mem-b',
        order: 3,
      },
    ],
    tasks: [
      {
        id: 'tsk-done', title: '哨兵底盘验收', status: '已完成', ownerId: 'mem-a',
        vehicleId: 'veh-sentry', moduleId: 'chassis', category: '机械', priority: '高',
        dueDate: today, completedAt: '2026-12-18T08:00:00.000Z', description: '验收通过',
      },
      {
        id: 'tsk-doing', title: '哨兵云台联调', status: '进行中', assigneeIds: ['mem-a', 'mem-b'],
        vehicleId: 'veh-sentry', moduleId: 'gimbal', category: '电控', priority: '中',
        dueDate: addDays(today, 7), description: '联调中',
      },
      {
        id: 'tsk-month', title: '月度算法迭代', status: '待验收', assigneeIds: ['mem-b'],
        priority: '低', dueDate: addDays(today, 20),
      },
      {
        id: 'tsk-season', title: '赛季总结', status: '受阻', ownerId: 'mem-b',
        dueDate: '', description: '',
      },
      {
        id: 'tsk-past', title: '逾期任务', status: '待开始', ownerId: 'mem-a',
        dueDate: addDays(today, -3), priority: '高',
      },
    ],
  };

  const res = await v.seedFromLegacy(legacy);
  const archivePath = 'archive/2027 赛季-archive.md';
  assert.deepEqual(res.created, [
    'team.md',
    'members/mem-a.md',
    'members/mem-b.md',
    'vehicles/veh-old.md',
    'vehicles/veh-sentry.md',
    'vehicles/veh-dart.md',
    'tasks/tsk-done.md',
    'tasks/tsk-doing.md',
    'tasks/tsk-month.md',
    'tasks/tsk-season.md',
    'tasks/tsk-past.md',
    archivePath,
  ]);
  assert.deepEqual(res.skipped, []);

  // team.md
  const team = v.getTeam();
  assert.equal(team.teamName, '测试战队');
  assert.equal(team.season, '2027 赛季');
  assert.equal(team.goal, '区域赛八强');
  assert.equal(team.motto, '稳定压倒一切');
  assert.equal(team.updatedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(team.updatedBy, 'legacy');
  assert.equal(parseFrontmatter(v.getFile('team.md').content).data.type, 'team');

  // members
  const members = v.listMembers();
  assert.equal(members.length, 2);
  assert.deepEqual(
    members.map((m) => ({ id: m.id, name: m.name, role: m.role, group: m.group, order: m.order, path: m.path })),
    [
      { id: 'mem-a', name: '陈昊', role: '机械组长', group: '机械', order: 1, path: 'members/mem-a.md' },
      { id: 'mem-b', name: '林可', role: '电控组员', group: '电控', order: 2, path: 'members/mem-b.md' },
    ],
  );

  // vehicles
  const vehicles = v.listVehicles();
  assert.equal(vehicles.length, 3);
  const oldVeh = vehicles.find((x) => x.id === 'veh-old');
  assert.equal(oldVeh.type, '英雄');
  assert.deepEqual(oldVeh.owners, ['mem-a']);
  assert.deepEqual(oldVeh.modules, [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }]);
  assert.deepEqual(oldVeh.progress, { mechanical: 80, electrical: 60, algorithm: 40, hardware: 20 });
  assert.equal(oldVeh.order, 1);
  assert.equal(oldVeh.path, 'vehicles/veh-old.md');

  const sentry = vehicles.find((x) => x.id === 'veh-sentry');
  assert.equal(sentry.type, '哨兵');
  assert.deepEqual(sentry.owners, ['mem-a', 'mem-b']);
  assert.deepEqual(sentry.modules, [
    { id: 'chassis', name: '底盘', manualProgress: 70 },
    { id: 'gimbal', name: '云台', manualProgress: 60 },
    { id: 'navigation', name: '导航', manualProgress: 50 },
  ]);
  assert.equal(sentry.progress, null);
  assert.equal(sentry.order, 2);

  const dart = vehicles.find((x) => x.id === 'veh-dart');
  assert.equal(dart.type, '飞镖');
  assert.deepEqual(dart.owners, ['mem-b']);
  assert.deepEqual(dart.modules, [{ id: 'dart-frame', name: '镖架' }, { id: 'dart-body', name: '镖体' }]);

  // tasks
  const tasks = v.listTasks();
  assert.equal(tasks.length, 5);
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  assert.equal(byId['tsk-done'].status, 'done');
  assert.equal(byId['tsk-done'].granularity, 'day');
  assert.equal(byId['tsk-done'].due, today);
  assert.deepEqual(byId['tsk-done'].assignees, ['mem-a']);
  assert.equal(byId['tsk-done'].vehicle, 'veh-sentry');
  assert.equal(byId['tsk-done'].module, 'chassis');
  assert.equal(byId['tsk-done'].category, '机械');
  assert.equal(byId['tsk-done'].priority, '高');
  assert.equal(byId['tsk-done'].completedAt, '2026-12-18T08:00:00.000Z');
  assert.equal(byId['tsk-done'].description, '验收通过');
  assert.equal(byId['tsk-done'].path, 'tasks/tsk-done.md');

  assert.equal(byId['tsk-doing'].status, 'todo');
  assert.equal(byId['tsk-doing'].granularity, 'week');
  assert.equal(byId['tsk-doing'].due, addDays(today, 7));
  assert.deepEqual(byId['tsk-doing'].assignees, ['mem-a', 'mem-b']);
  assert.equal(byId['tsk-doing'].vehicle, 'veh-sentry');
  assert.equal(byId['tsk-doing'].module, 'gimbal');
  assert.equal(byId['tsk-doing'].category, '电控');
  assert.equal(byId['tsk-doing'].priority, '中');

  assert.equal(byId['tsk-month'].status, 'todo');
  assert.equal(byId['tsk-month'].granularity, 'month');
  assert.deepEqual(byId['tsk-month'].assignees, ['mem-b']);
  assert.equal(byId['tsk-month'].priority, '低');

  assert.equal(byId['tsk-season'].status, 'todo');
  assert.equal(byId['tsk-season'].granularity, 'season');
  assert.equal(byId['tsk-season'].due, '');

  assert.equal(byId['tsk-past'].status, 'todo');
  assert.equal(byId['tsk-past'].granularity, 'day');
  assert.equal(byId['tsk-past'].due, addDays(today, -3));
  assert.equal(byId['tsk-past'].completedAt, '');

  // 归档文档
  assert.ok(v.getFile(archivePath));
  const archive = v.getDoc(archivePath);
  assert.ok(archive);
  assert.equal(archive.data.type, 'doc');
  assert.equal(archive.data.title, '2027 赛季归档');
  assert.equal(archive.data.folder, 'archive');
  assert.equal(archive.data.status, 'archived');
  assert.deepEqual(archive.data.tags, ['赛季归档']);
  assert.equal(archive.data.season, '2027 赛季');
  for (const heading of ['团队信息', '车辆', '成员', '任务统计', '复盘', '附件清单']) {
    assert.ok(archive.body.includes(heading), `归档正文应包含 ${heading}`);
  }
  assert.ok(archive.body.includes('| --- |'));
  assert.ok(archive.body.includes('测试战队'));
  assert.ok(archive.body.includes('哨兵 S1'));
  assert.ok(archive.body.includes('陈昊'));
  assert.ok(archive.body.includes('任务总数：5'));
  assert.ok(archive.body.includes('完成率：20%'));
  assert.equal(v.listDocs({ folder: 'archive', status: 'archived' }).length, 1);
  assert.equal(v.listDocs({ folder: 'archive' })[0].path, archivePath);

  // getDisplayData
  const display = v.getDisplayData();
  assert.equal(display.team.teamName, '测试战队');
  assert.equal(display.members.length, 2);
  assert.equal(display.vehicles.length, 3);
  assert.equal(display.tasks.length, 5);
  assert.equal(display.docsCount, 1);
  assert.equal(display.stats.total, 5);
  assert.equal(display.stats.done, 1);
  assert.equal(display.stats.todo, 4);
  assert.equal(display.stats.overdue, 1);
  assert.equal(display.stats.completionRate, 20);
  assert.deepEqual(display.stats.byGranularity.day, { total: 2, done: 1 });
  assert.deepEqual(display.stats.byGranularity.week, { total: 1, done: 0 });
  assert.deepEqual(display.stats.byGranularity.month, { total: 1, done: 0 });
  assert.deepEqual(display.stats.byGranularity.season, { total: 1, done: 0 });
  assert.deepEqual(display.stats.byMember['mem-a'], { total: 3, done: 1 });
  assert.deepEqual(display.stats.byMember['mem-b'], { total: 3, done: 0 });
  assert.ok(display.updatedAt);
  assert.ok(!Number.isNaN(new Date(display.updatedAt).getTime()));

  const dvSentry = display.vehicles.find((x) => x.id === 'veh-sentry');
  assert.deepEqual(dvSentry.modules, [
    { id: 'chassis', name: '底盘', progress: 100, total: 1, done: 1 },
    { id: 'gimbal', name: '云台', progress: 0, total: 1, done: 0 },
    { id: 'navigation', name: '导航', progress: 50, total: 0, done: 0 },
  ]);
  assert.equal(dvSentry.overall, 50);
  const dvOld = display.vehicles.find((x) => x.id === 'veh-old');
  assert.equal(dvOld.modules.length, 2);
  assert.equal(typeof dvOld.overall, 'number');
  assert.equal(dvOld.overall, 0);

  // 幂等：重复调用不重复创建
  const beforeCount = v.listFiles().length;
  const again = await v.seedFromLegacy(legacy);
  assert.deepEqual(again.created, []);
  assert.ok(again.skipped.includes('team.md'));
  assert.ok(again.skipped.includes('members/mem-a.md'));
  assert.ok(again.skipped.includes('tasks/tsk-done.md'));
  assert.ok(again.skipped.includes(archivePath));
  assert.equal(v.listFiles().length, beforeCount);
  assert.equal(v.listTasks().length, 5);
  assert.equal(v.listDocs({ folder: 'archive' }).length, 1);

  // 部分新增：只创建缺失文件
  const legacy2 = {
    ...legacy,
    tasks: [...legacy.tasks, { id: 'tsk-new', title: '新增任务', status: '待开始', dueDate: addDays(today, 10) }],
  };
  const third = await v.seedFromLegacy(legacy2);
  assert.deepEqual(third.created, ['tasks/tsk-new.md']);
  assert.ok(third.skipped.includes('team.md'));
  assert.equal(v.listTasks().length, 6);
  const newTask = v.getTask('tsk-new');
  assert.equal(newTask.granularity, 'month');
  assert.equal(newTask.granularity, 'month');

  // 空 data 也生成 team.md 与空模板归档文档
  const { vault: emptyVault } = await makeVault({ now: clock.now });
  const emptyRes = await emptyVault.seedFromLegacy({});
  assert.deepEqual(emptyRes.created, ['team.md', 'archive/未命名赛季-archive.md']);
  assert.deepEqual(emptyRes.skipped, []);
  const emptyTeam = emptyVault.getTeam();
  assert.equal(emptyTeam.teamName, 'RoboMaster 战队');
  assert.equal(emptyTeam.season, '');
  const emptyArchive = emptyVault.getDoc('archive/未命名赛季-archive.md');
  assert.ok(emptyArchive);
  assert.equal(emptyArchive.data.folder, 'archive');
  assert.equal(emptyArchive.data.status, 'archived');
  for (const heading of ['团队信息', '车辆', '成员', '任务统计', '复盘', '附件清单']) {
    assert.ok(emptyArchive.body.includes(heading));
  }
  assert.ok(emptyArchive.body.includes('| --- |'));
  assert.equal(emptyVault.getDisplayData().vehicles.length, 0);
  assert.equal(emptyVault.getDisplayData().stats.total, 0);
});

/* --------------------------------------------------------------------------
   9. saveTeam / saveMember / saveVehicle 及删除
   -------------------------------------------------------------------------- */

test('9. saveTeam / saveMember / deleteMember / saveVehicle / deleteVehicle', async () => {
  const clock = makeClock();
  const { vault: v } = await makeVault({ now: clock.now });

  // team：无文件返回默认四字段
  assert.deepEqual(v.getTeam(), { teamName: 'RoboMaster 战队', season: '', goal: '', motto: '' });
  const savedTeam = await v.saveTeam({ teamName: '新战队', season: '2028 赛季', goal: '夺冠' });
  assert.equal(savedTeam.teamName, '新战队');
  assert.equal(savedTeam.season, '2028 赛季');
  assert.equal(savedTeam.goal, '夺冠');
  assert.equal(savedTeam.motto, '');
  assert.ok(savedTeam.updatedAt);
  assert.equal(savedTeam.updatedBy, '');
  assert.equal(v.getFile('team.md').data.type, 'team');
  assert.equal(v.getFile('team.md').data.teamName, '新战队');
  clock.advance();
  const patchedTeam = await v.saveTeam({ motto: '冲', updatedBy: '队长' });
  assert.equal(patchedTeam.teamName, '新战队');
  assert.equal(patchedTeam.season, '2028 赛季');
  assert.equal(patchedTeam.goal, '夺冠');
  assert.equal(patchedTeam.motto, '冲');
  assert.equal(patchedTeam.updatedBy, '队长');
  assert.ok(patchedTeam.updatedAt > savedTeam.updatedAt);
  const team = v.getTeam();
  assert.equal(team.motto, '冲');
  assert.equal(team.updatedBy, '队长');

  // members
  const m1 = await v.saveMember({ name: '张三', role: '机械组员', group: '机械' });
  assert.match(m1.id, /^mem-/);
  assert.equal(m1.path, `members/${m1.id}.md`);
  assert.equal(m1.order, 1);
  assert.equal(v.getFile(m1.path).data.type, 'member');
  const m2 = await v.saveMember({ id: 'mem-custom', name: '李四', role: '算法组长', group: '算法', order: 2 });
  assert.equal(m2.path, 'members/mem-custom.md');
  assert.equal(m2.id, 'mem-custom');
  const m1patched = await v.saveMember({ id: m1.id, role: '机械组长' });
  assert.equal(m1patched.name, '张三');
  assert.equal(m1patched.role, '机械组长');
  assert.equal(m1patched.group, '机械');
  assert.equal(m1patched.order, 1);
  assert.equal(v.listMembers().length, 2);
  assert.deepEqual(v.listMembers().map((m) => m.id), [m1.id, 'mem-custom']);
  assert.equal(v.listMembers()[0].name, '张三');
  assert.equal(await v.deleteMember(m1.id), true);
  assert.equal(await v.deleteMember(m1.id), false);
  assert.equal(await v.deleteMember('mem-not-exist'), false);
  assert.equal(v.listMembers().length, 1);
  assert.equal(v.listMembers()[0].id, 'mem-custom');
  assert.equal(v.listFiles().some((f) => f.path === `members/${m1.id}.md`), false);

  // vehicles
  const v1 = await v.saveVehicle({
    name: '步兵 I1',
    code: '02',
    type: '步兵',
    status: '设计中',
    owners: ['mem-custom'],
    modules: [{ id: 'chassis', name: '底盘', manualProgress: 30 }, { id: 'gimbal', name: '云台' }],
    progress: { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 },
  });
  assert.match(v1.id, /^veh-/);
  assert.equal(v1.path, `vehicles/${v1.id}.md`);
  assert.equal(v1.order, 1);
  assert.deepEqual(v1.owners, ['mem-custom']);
  assert.deepEqual(v1.modules, [{ id: 'chassis', name: '底盘', manualProgress: 30 }, { id: 'gimbal', name: '云台' }]);
  assert.deepEqual(v1.progress, { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 });
  assert.equal(v.getFile(v1.path).data.type, 'vehicle');
  const v1patched = await v.saveVehicle({ id: v1.id, status: '测试中' });
  assert.equal(v1patched.name, '步兵 I1');
  assert.equal(v1patched.code, '02');
  assert.equal(v1patched.type, '步兵');
  assert.equal(v1patched.status, '测试中');
  assert.deepEqual(v1patched.owners, ['mem-custom']);
  assert.deepEqual(v1patched.modules, [{ id: 'chassis', name: '底盘', manualProgress: 30 }, { id: 'gimbal', name: '云台' }]);
  assert.deepEqual(v1patched.progress, { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 });

  const v2 = await v.saveVehicle({ id: 'veh-dart-1', name: '飞镖 D1', type: '飞镖' });
  assert.equal(v2.path, 'vehicles/veh-dart-1.md');
  assert.equal(v2.order, 2);
  assert.deepEqual(v2.modules, []);
  assert.equal(v2.progress, null);
  assert.equal(v2.code, '');
  assert.equal(v2.status, '');
  assert.deepEqual(v2.owners, []);
  assert.equal(v.listVehicles().length, 2);
  assert.equal(v.listVehicles()[0].id, v1.id);
  assert.equal(v.listVehicles()[1].id, 'veh-dart-1');

  // 局部更新：清空 owners / progress
  const v2b = await v.saveVehicle({ id: 'veh-dart-1', owners: ['mem-custom'], progress: { mechanical: 5, electrical: 5, algorithm: 5, hardware: 5 } });
  assert.deepEqual(v2b.owners, ['mem-custom']);
  assert.deepEqual(v2b.progress, { mechanical: 5, electrical: 5, algorithm: 5, hardware: 5 });
  const v2c = await v.saveVehicle({ id: 'veh-dart-1', owners: [], progress: null });
  assert.deepEqual(v2c.owners, []);
  assert.equal(v2c.progress, null);
  assert.equal(v2c.name, '飞镖 D1');

  assert.equal(await v.deleteVehicle(v1.id), true);
  assert.equal(await v.deleteVehicle(v1.id), false);
  assert.equal(await v.deleteVehicle('veh-missing'), false);
  assert.equal(v.listVehicles().length, 1);
  assert.equal(v.listFiles().some((f) => f.path === v1.path), false);
});

/* --------------------------------------------------------------------------
   10. searchFiles / listFiles / exportAllFiles / renameFile 冲突重命名
   -------------------------------------------------------------------------- */

test('10. searchFiles/listFiles/exportAllFiles/renameFile 冲突重命名', async () => {
  const clock = makeClock();
  const { vault: v } = await makeVault({ now: clock.now });

  clock.advance();
  await v.saveFile('docs/a.md', '---\ntitle: A\ntype: doc\nfolder: docs\n---\n云台内容 alpha');
  clock.advance();
  await v.saveFile('archive/old.md', '---\ntitle: 旧归档\ntype: doc\nfolder: archive\nstatus: archived\n---\n历史资料 Beta');

  // listFiles
  const files = v.listFiles();
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => f.path), ['archive/old.md', 'docs/a.md']);
  for (const file of files) {
    assert.equal(typeof file.path, 'string');
    assert.equal(typeof file.content, 'string');
    assert.ok(file.updatedAt);
    assert.equal(file.rev, hashContent(file.content));
    assert.equal(typeof file.data, 'object');
  }
  assert.equal(files[1].data.title, 'A');
  // getFile 支持反斜杠路径规范化
  assert.equal(v.getFile('docs\\a.md').path, 'docs/a.md');
  assert.equal(v.getFile('docs/a.md').content, files[1].content);
  assert.equal(v.getFile('docs/missing.md'), null);

  // searchFiles
  assert.deepEqual(v.searchFiles('云台').map((f) => f.path), ['docs/a.md']);
  assert.deepEqual(v.searchFiles('ALPHA').map((f) => f.path), ['docs/a.md']);
  assert.deepEqual(v.searchFiles('历史').map((f) => f.path), ['archive/old.md']);
  assert.deepEqual(v.searchFiles('beta').map((f) => f.path), ['archive/old.md']);
  assert.deepEqual(v.searchFiles('docs a').map((f) => f.path), ['docs/a.md']);
  assert.deepEqual(v.searchFiles('不存在的词'), []);
  assert.deepEqual(v.searchFiles(''), []);
  assert.deepEqual(v.searchFiles('   '), []);

  // exportAllFiles
  const exported = await v.exportAllFiles();
  assert.deepEqual(exported.map((f) => f.path), ['archive/old.md', 'docs/a.md']);
  assert.deepEqual(Object.keys(exported[0]).sort(), ['content', 'path']);
  assert.equal(exported[1].content, files[1].content);

  // renameFile
  const originalRev = v.getFile('docs/a.md').rev;
  clock.advance();
  const renamed = await v.renameFile('docs/a.md', 'docs/b.md');
  assert.equal(renamed.path, 'docs/b.md');
  assert.equal(renamed.oldPath, 'docs/a.md');
  assert.equal(renamed.entry.path, 'docs/b.md');
  assert.equal(renamed.renamed, true);
  assert.equal(renamed.entry.rev, originalRev);
  assert.ok(renamed.entry.content.includes('云台内容 alpha'));
  assert.equal(v.getFile('docs/a.md'), null);
  assert.ok(v.getFile('docs/b.md'));
  assert.ok(v.listFiles().some((f) => f.path === 'docs/b.md'));
  assert.ok(!v.listFiles().some((f) => f.path === 'docs/a.md'));

  // 重命名到已存在路径 → 自动 -2
  await v.saveFile('docs/c.md', '---\ntitle: C\ntype: doc\nfolder: docs\n---\nC 内容');
  clock.advance();
  const renamedConflict = await v.renameFile('docs/b.md', 'docs/c.md');
  assert.equal(renamedConflict.path, 'docs/c-2.md');
  assert.equal(renamedConflict.oldPath, 'docs/b.md');
  assert.equal(v.getFile('docs/b.md'), null);
  assert.ok(v.getFile('docs/c.md').content.includes('C 内容'));
  assert.ok(v.getFile('docs/c-2.md').content.includes('云台内容 alpha'));
  assert.equal(v.listFiles().filter((f) => f.path.startsWith('docs/c')).length, 2);

  // 跨目录重命名
  const crossed = await v.renameFile('docs/c.md', 'archive/c.md');
  assert.equal(crossed.path, 'archive/c.md');
  assert.equal(v.getFile('docs/c.md'), null);
  assert.ok(v.getFile('archive/c.md'));

  // 源不存在报错
  await assert.rejects(() => v.renameFile('docs/nope.md', 'docs/x.md'), /文件不存在/);

  // 重命名为自身：不变、不报错
  const same = await v.renameFile('archive/c.md', 'archive/c.md');
  assert.equal(same.path, 'archive/c.md');
  assert.equal(same.renamed, false);
});

/* --------------------------------------------------------------------------
   11. 路径安全
   -------------------------------------------------------------------------- */

test('11. 路径安全：../、docs/../../、反斜杠与非法字符被规范化，不逃逸 Vault', async () => {
  const { vault: v } = await makeVault();

  const r1 = await v.saveFile('../evil.md', 'bad');
  assert.equal(r1.conflict, false);
  assert.equal(r1.path, 'evil.md');
  assert.equal(v.getFile('evil.md').content, 'bad');
  assert.equal(v.getFile('../evil.md').path, 'evil.md');
  assert.equal(v.getFile('../../evil.md').path, 'evil.md');

  const r2 = await v.saveFile('docs/../../x.md', 'x');
  assert.equal(r2.path, 'x.md');
  assert.ok(v.getFile('x.md'));

  const r3 = await v.saveFile('docs\\sub\\note.md', 'win');
  assert.equal(r3.path, 'docs/sub/note.md');
  assert.ok(v.getFile('docs/sub/note.md'));
  assert.ok(v.getFile('docs\\sub\\note.md'));
  assert.equal(v.getFile('docs/sub/note.md').content, 'win');

  const r4 = await v.saveFile('docs/a<b>c:d|e?f*.md', 'illegal');
  assert.ok(r4.path.startsWith('docs/'));
  assert.equal(/[<>:"|?*]/.test(r4.path), false);
  assert.equal(r4.path.split('/').some((seg) => seg === '..' || seg === '.'), false);
  assert.ok(v.getFile(r4.path));

  // 前导斜杠、绝对路径与 Windows 盘符
  const r5 = await v.saveFile('/docs/lead.md', 'lead');
  assert.equal(r5.path, 'docs/lead.md');
  const r6 = await v.saveFile('C:\\vault\\docs\\drive.md', 'drive');
  assert.equal(r6.path, 'vault/docs/drive.md');
  assert.ok(v.getFile(r6.path));

  // 空/纯 .. 路径被拒绝
  await assert.rejects(() => v.saveFile('../../', 'x'), /路径无效/);
  await assert.rejects(() => v.saveFile('', 'x'), /路径无效/);

  // createDoc：标题与 folder 中的遍历/非法字符被清理
  const created = await v.createDoc({ title: '../../危险 文件名?.md', folder: '../docs', template: 'blank' });
  assert.ok(created.path.startsWith('docs/'));
  assert.equal(created.path.split('/').length, 2);
  assert.equal(created.path.split('/')[0], 'docs');
  assert.ok(created.path.endsWith('.md'));
  assert.equal(/[<>:"|?*]/.test(created.path), false);
  assert.equal(created.path.includes('..'), false);
  assert.equal(created.data.folder, 'docs');
  assert.ok(v.getFile(created.path));
  assert.ok(created.data.title.includes('危险'));

  const created2 = await v.createDoc({ title: '根目录文档', folder: '../../', template: 'blank' });
  assert.equal(created2.path, 'docs/根目录文档.md');

  // 移动/重命名到遍历路径被限制在根内
  const renamed = await v.renameFile('docs/sub/note.md', '../../../escape.md');
  assert.equal(renamed.path, 'escape.md');
  assert.ok(v.getFile('escape.md'));
  assert.equal(v.getFile('docs/sub/note.md'), null);

  // saveDoc folder 遍历被清理
  const doc = await v.createDoc({ title: '移动文档', template: 'blank' });
  const moved = await v.saveDoc(doc.path, { folder: '../../archive/../docs' });
  assert.equal(moved.path, 'docs/移动文档.md');

  // 所有缓存路径都在 Vault 内
  for (const file of v.listFiles()) {
    assert.ok(isInsideVaultPath(file.path), `非法路径: ${file.path}`);
    assert.equal(file.path.includes('..'), false, `路径不应包含 ..: ${file.path}`);
    assert.equal(file.path.includes('\\'), false);
  }
  // 适配器里也没有逃逸路径
  const adapterPaths = (await v.exportAllFiles()).map((f) => f.path);
  assert.ok(adapterPaths.every(isInsideVaultPath));
  assert.ok(adapterPaths.includes('evil.md'));
  assert.ok(adapterPaths.includes('x.md'));
  assert.ok(adapterPaths.includes('escape.md'));
});

/* --------------------------------------------------------------------------
   12. onChange / 多监听 / seed 适配器
   -------------------------------------------------------------------------- */

test('12. onChange 多监听、取消订阅与 createMemoryAdapter 初始 seed 可读', async () => {
  const seed = {
    'docs/seed.md': '---\ntitle: 预置文档\ntype: doc\nfolder: docs\ntags: [预置]\n---\n# 预置文档\n正文含独特词 蓝鲸',
    'notes/raw.md': '没有 frontmatter 的笔记',
  };
  const adapter = createMemoryAdapter(seed);
  const clock = makeClock();
  const optionCalls = [];
  const v = createVault(adapter, { now: clock.now, onChange: (payload) => optionCalls.push(payload) });
  const info = await v.init();
  assert.equal(info.kind, 'memory');
  assert.equal(info.label, '内存 Vault');
  assert.equal(info.supportsFolder, false);

  // 初始 seed 可读
  const files = v.listFiles();
  assert.equal(files.length, 2);
  const seedFile = files.find((f) => f.path === 'docs/seed.md');
  assert.ok(seedFile);
  assert.equal(seedFile.data.title, '预置文档');
  assert.equal(seedFile.rev, hashContent(seedFile.content));
  assert.ok(seedFile.updatedAt);
  assert.equal(v.getFile('docs/seed.md').content.includes('蓝鲸'), true);
  const docs = v.listDocs();
  assert.equal(docs.length, 2);
  const seedDoc = docs.find((d) => d.path === 'docs/seed.md');
  assert.equal(seedDoc.title, '预置文档');
  assert.deepEqual(seedDoc.tags, ['预置']);
  assert.ok(seedDoc.excerpt.includes('蓝鲸'));
  const rawDoc = docs.find((d) => d.path === 'notes/raw.md');
  assert.equal(rawDoc.title, 'raw');
  assert.equal(rawDoc.folder, 'notes');
  assert.equal(rawDoc.status, 'draft');
  assert.deepEqual(v.searchFiles('蓝鲸').map((f) => f.path), ['docs/seed.md']);

  // 订阅/多监听
  const listenerCalls = [];
  const off = v.onChange((payload) => listenerCalls.push(payload));
  assert.equal(typeof off, 'function');

  clock.advance();
  const created = await v.createDoc({ title: '监听测试' });
  assert.equal(optionCalls.length, 1);
  assert.equal(optionCalls[0].reason, 'create');
  assert.equal(optionCalls[0].path, created.path);
  assert.equal(listenerCalls.length, 1);
  assert.equal(listenerCalls[0].reason, 'create');

  clock.advance();
  await v.saveFile('docs/other.md', '内容');
  assert.equal(optionCalls.length, 2);
  assert.equal(listenerCalls.length, 2);
  assert.equal(optionCalls[1].reason, 'create');

  clock.advance();
  await v.saveFile('docs/other.md', '内容2');
  assert.equal(optionCalls.length, 3);
  assert.equal(optionCalls[2].reason, 'save');

  clock.advance();
  await v.createTask({ title: '监听任务' });
  assert.equal(optionCalls.length, 4);
  assert.equal(optionCalls[3].reason, 'create');

  // 取消订阅后不再收到
  off();
  clock.advance();
  await v.createTask({ title: '取消后任务' });
  assert.equal(optionCalls.length, 5);
  assert.equal(listenerCalls.length, 4);

  // 多监听同时触发
  const multi = [];
  const offA = v.onChange((p) => multi.push(`A:${p.reason}`));
  const offB = v.onChange((p) => multi.push(`B:${p.reason}`));
  clock.advance();
  await v.saveFile('docs/multi.md', 'm');
  assert.deepEqual(multi, ['A:create', 'B:create']);
  offA();
  clock.advance();
  await v.saveFile('docs/multi.md', 'm2');
  assert.deepEqual(multi, ['A:create', 'B:create', 'B:save']);
  offB();

  // 监听器抛错不影响写入
  const offBad = v.onChange(() => { throw new Error('listener boom'); });
  clock.advance();
  const still = await v.saveFile('docs/after-bad-listener.md', 'ok');
  assert.equal(still.conflict, false);
  assert.ok(v.getFile('docs/after-bad-listener.md'));
  offBad();

  // 内存适配器 seed 支持对象记录与 updatedAt
  const seeded = createMemoryAdapter({
    'docs/obj.md': { content: '---\ntitle: 对象\ntype: doc\n---\n内容', updatedAt: '2026-01-02T03:04:05.000Z' },
  });
  const v2 = createVault(seeded);
  await v2.init();
  assert.equal(v2.getFile('docs/obj.md').updatedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(v2.getFile('docs/obj.md').rev, hashContent(v2.getFile('docs/obj.md').content));
  assert.equal(v2.getDoc('docs/obj.md').data.title, '对象');
});

/* --------------------------------------------------------------------------
   13. createFile 与默认单例 API 形状 / refresh 外部修改
   -------------------------------------------------------------------------- */

test('13. createFile、refresh 重读适配器外部修改、默认单例与便捷导出形状', async () => {
  const adapter = createMemoryAdapter();
  const clock = makeClock();
  const v = createVault(adapter, { now: clock.now });
  await v.init();

  const f1 = await v.createFile({ title: '导入文件', folder: 'docs', content: '正文', data: { tags: ['x'] } });
  assert.equal(f1.path, 'docs/导入文件.md');
  assert.equal(f1.data.type, 'doc');
  assert.equal(f1.data.title, '导入文件');
  assert.equal(f1.data.folder, 'docs');
  assert.deepEqual(f1.data.tags, ['x']);
  assert.ok(v.getDoc('docs/导入文件.md').body.includes('正文'));

  const f2 = await v.createFile({ path: 'docs/导入文件.md', title: '同名', content: '第二份' });
  assert.equal(f2.path, 'docs/导入文件-2.md');
  assert.equal(v.getDoc(f2.path).data.title, '同名');

  const f3 = await v.createFile({ path: 'notes/fm.md', content: '---\ntitle: 已有\ntype: doc\n---\n正文' });
  assert.equal(f3.path, 'notes/fm.md');
  assert.equal(v.getDoc('notes/fm.md').data.title, '已有');
  assert.equal(v.getDoc('notes/fm.md').data.folder, 'notes');
  assert.ok(v.getDoc('notes/fm.md').body.includes('正文'));

  // refresh：重新读取外部修改（直接改适配器）
  const raw = await adapter.read('docs/导入文件.md');
  await adapter.write('docs/导入文件.md', `${raw.content}\n\n外部追加内容`, { updatedAt: '2026-12-31T00:00:00.000Z' });
  assert.ok(!v.getFile('docs/导入文件.md').content.includes('外部追加内容'));
  const refreshed = await v.refresh();
  assert.ok(Array.isArray(refreshed));
  assert.ok(v.getFile('docs/导入文件.md').content.includes('外部追加内容'));
  assert.equal(v.getFile('docs/导入文件.md').updatedAt, '2026-12-31T00:00:00.000Z');
  assert.equal(v.getFile('docs/导入文件.md').rev, hashContent(v.getFile('docs/导入文件.md').content));

  // 外部新增/删除文件也通过 refresh 同步
  await adapter.write('docs/external.md', '---\ntitle: 外部新增\ntype: doc\n---\n外部');
  await v.refresh();
  assert.equal(v.getDoc('docs/external.md').data.title, '外部新增');
  await adapter.remove('docs/external.md');
  await v.refresh();
  assert.equal(v.getDoc('docs/external.md'), null);

  // 默认单例实例方法完整
  const methods = [
    'init', 'getStorageInfo', 'isFolderSupported', 'chooseFolder', 'useBrowser', 'refresh', 'onChange',
    'listFiles', 'getFile', 'searchFiles', 'saveFile', 'createFile', 'deleteFile', 'renameFile',
    'importMarkdownFiles', 'exportAllFiles', 'listDocs', 'getDoc', 'createDoc', 'saveDoc', 'deleteDoc',
    'listTasks', 'getTask', 'createTask', 'updateTask', 'toggleTask', 'deleteTask',
    'getTeam', 'saveTeam', 'listMembers', 'saveMember', 'deleteMember',
    'listVehicles', 'saveVehicle', 'deleteVehicle', 'getDisplayData', 'seedFromLegacy',
  ];
  for (const name of methods) assert.equal(typeof vault[name], 'function', `vault.${name}`);
  assert.equal(VAULT_DIRS.team, 'team.md');
  assert.equal(VAULT_DIRS.members, 'members/');
  assert.equal(VAULT_DIRS.vehicles, 'vehicles/');
  assert.equal(VAULT_DIRS.tasks, 'tasks/');
  assert.equal(typeof isFolderSupported(), 'boolean');
  assert.equal(isFolderSupported(), false);
  assert.equal(typeof getStorageInfo(), 'object');
  assert.equal(typeof listDocs, 'function');
  assert.equal(typeof listFiles, 'function');
  assert.equal(typeof searchFiles, 'function');
  assert.equal(typeof getDoc, 'function');
  assert.equal(typeof getTask, 'function');
  assert.equal(typeof listTasks, 'function');
  assert.equal(typeof listMembers, 'function');
  assert.equal(typeof listVehicles, 'function');
  assert.equal(typeof getTeam, 'function');
  assert.equal(typeof onVaultChange, 'function');
  const offDefault = onVaultChange(() => {});
  assert.equal(typeof offDefault, 'function');
  offDefault();
  assert.equal(downloadText('x.md', 'x'), false); // Node 无 window：no-op
  // 单例在 Node 中未 init 时同步读取安全返回空集合
  assert.deepEqual(listFiles(), []);
  assert.equal(getTask('x'), null);
  assert.equal(listTasks().length, 0);
  assert.equal(listMembers().length, 0);
  assert.equal(listVehicles().length, 0);
  assert.equal(getTeam().teamName, 'RoboMaster 战队');
});

test('14. 附件：saveAttachment / getAttachment 持久化、路径安全、校验与文档列表隔离', async () => {
  const { vault, adapter } = await makeVault();
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';
  const saved = await vault.saveAttachment({ name: '测试 图片 #1?.PNG', mime: 'image/png', dataUrl });
  assert.ok(saved.path.startsWith('attachments/att-'));
  assert.ok(saved.path.endsWith('.png'));
  assert.equal(saved.name, '测试 图片 #1?.PNG');
  assert.equal(saved.mime, 'image/png');
  assert.ok(saved.size > 0);
  const fileName = saved.path.split('/').pop();
  assert.ok(!/[#?%()[\]{}&+;, ]/.test(fileName), '附件文件名应去除 URL/路径敏感字符');
  const got = await vault.getAttachment(saved.path);
  assert.equal(got.dataUrl, dataUrl);
  assert.equal(got.name, saved.name);
  const gotDot = await vault.getAttachment('./' + saved.path);
  assert.equal(gotDot.path, saved.path);
  // 附件不进入文档列表 / 不干扰 docs，refresh 后仍可读取
  assert.equal(vault.listDocs().length, 0);
  await vault.refresh();
  const gotAfterRefresh = await vault.getAttachment(saved.path);
  assert.equal(gotAfterRefresh.dataUrl, dataUrl);
  // 不存在或非 attachments 路径返回 null
  assert.equal(await vault.getAttachment('docs/foo.md'), null);
  assert.equal(await vault.getAttachment('attachments/missing.png'), null);
  // 非法 dataURL 抛错
  await assert.rejects(() => vault.saveAttachment({ name: 'bad.txt', dataUrl: 'not-a-data-url' }), /附件数据无效/);
  // 适配器支持二进制读取接口形状
  assert.equal(typeof adapter.writeAttachment, 'function');
  assert.equal(typeof adapter.readAttachment, 'function');
});
