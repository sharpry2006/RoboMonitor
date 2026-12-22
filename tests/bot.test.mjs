import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_REPLY_LENGTH,
  buildReply,
  detectIntent,
  extractOneBotText,
  handleOneBotEvent,
  isAtSelf,
  renderReply,
  startsWithRmCommand,
  truncateReply,
} from '../src/bot.mjs';
import { computeSummary } from '../src/domain.mjs';
import { buildSeedCollections } from '../src/seed.mjs';
import { memoryLogger } from './helpers.mjs';

const seed = buildSeedCollections();

const samplePrint = {
  ...buildSeedCollections(),
  printJobs: [
    {
      id: 'job-1', printerName: 'X1C-一号机', taskName: 'B25050807王子昕-1h57m-58g',
      studentId: 'B25050807', ownerName: '王子昕', startedAt: '2026-10-19 12:27',
      completedAt: '2026-10-19 13:13', result: '完成', estimatedMinutes: 117,
      materialGrams: 58, durationMinutes: 46, source: 'bambu-auto-notify',
    },
    {
      id: 'job-2', printerName: 'X1C-二号机', taskName: '小船 3D Benchy',
      studentId: null, ownerName: null, startedAt: '2026-10-19 14:13',
      completedAt: '', result: '打印中', estimatedMinutes: null,
      materialGrams: null, durationMinutes: null, source: 'bambu-auto-notify',
    },
    {
      id: 'job-3', printerName: 'X1C-三号机', taskName: '保护罩',
      studentId: null, ownerName: null, startedAt: '2026-10-19 14:13',
      completedAt: '2026-10-19 15:00', result: '失败', estimatedMinutes: null,
      materialGrams: 10, durationMinutes: 47, source: 'bambu-auto-notify',
    },
  ],
  printers: [
    {
      id: 'prt-1', name: 'X1C-一号机', model: 'X1C', serialPrefix: '00M',
      connected: true, state: 'printing', stateLabel: '打印中', taskName: 'B25050807王子昕-1h57m-58g',
      percentage: 42, remainingMinutes: 63, issues: [], lastSeen: '2026-12-20T06:00:00.000Z', source: 'bambu-mqtt',
    },
    {
      id: 'prt-2', name: 'X1C-二号机', model: 'X1C', serialPrefix: '',
      connected: false, state: 'offline', stateLabel: '离线', taskName: '',
      percentage: null, remainingMinutes: null, issues: [], lastSeen: null, source: 'bambu-csv',
    },
  ],
};

test('detectIntent：优先级与自然语言触发词', () => {
  const cases = [
    ['', 'help'],
    ['   ', 'help'],
    ['/rm', 'help'],
    ['/rm ', 'help'],
    ['帮助', 'help'],
    ['你好呀', 'help'],
    ['/rm 帮助', 'help'],
    ['/rm 打印', 'printers'],
    ['打印机', 'printers'],
    ['打印机状态怎么样', 'printers'],
    ['打印进度', 'printers'],
    ['打印财务', 'printers'],
    ['rm 打印', 'printers'],
    ['财务', 'finance'],
    ['预算还剩多少', 'finance'],
    ['报销单', 'finance'],
    ['最近的流水', 'finance'],
    ['/rm 财务', 'finance'],
    ['财务车辆', 'finance'],
    ['车辆', 'vehicles'],
    ['英雄进度怎么样', 'vehicles'],
    ['步兵和哨兵', 'vehicles'],
    ['车辆队员', 'vehicles'],
    ['队员', 'members'],
    ['成员名单', 'members'],
    ['队员项目', 'members'],
    ['项目', 'projects'],
    ['额外项目', 'projects'],
    ['项目进度', 'projects'],
    ['项目赞助', 'projects'],
    ['赞助', 'sponsors'],
    ['赞助加工', 'sponsors'],
    ['加工', 'manufacturers'],
    ['加工进度', 'manufacturers'],
    ['供应商情况', 'manufacturers'],
    ['进度', 'progress'],
    ['总览', 'progress'],
    ['状态', 'progress'],
    ['概览', 'progress'],
    ['进度帮助', 'progress'],
  ];
  for (const [text, expected] of cases) {
    assert.equal(detectIntent(text), expected, `文本：${JSON.stringify(text)}`);
  }
});

test('buildReply：种子数据各意图回复包含关键数值，纯文本且 ≤1800', () => {
  const expectations = {
    printers: ['【RoboMonitor · 打印机】', '暂无打印机数据', '暂无打印记录'],
    vehicles: ['【RoboMonitor · 车辆进度】', '英雄 H1', '总进度 75%', '步兵 I1', '82%', '负责人：陈昊', '节点：2027-01-20'],
    finance: ['【RoboMonitor · 财务】', '预算总额：¥86,000', '已用：¥46,320', '执行率 54%', '机械加工：¥23,950 / ¥26,000（92%，预警）', '待处理报销', '英雄云台 CNC 加急件 ¥1,200（审核中，陈昊）', '赞助到账：¥23,000'],
    members: ['【RoboMonitor · 队员】', '陈昊', '机械组长', '负载 25%', '沈星', '共 9 人'],
    projects: ['【RoboMonitor · 额外项目】', '飞镖系统预研', '平均进度 56%', '预算合计 ¥26,500', '已支出 ¥11,300', '负责人：周予安'],
    sponsors: ['【RoboMonitor · 赞助】', '承诺总额：¥36,000', '已到账：¥27,000', '到账率 75%', '洽谈中：1 家', '星轨精密'],
    manufacturers: ['【RoboMonitor · 加工商】', '平均评分 4.4', '平均准时率 90%', '累计订单 44 单', '¥61,600', '星轨精密制造'],
    progress: ['【RoboMonitor · 队伍总览】', '示例战队（2027 赛季）', '总进度：60%', '机械 68%', '已完成 5', '逾期 2', '完成率 25%', '健康度：健康'],
    help: ['【RoboMonitor · 帮助】', '/rm 进度', '/rm 打印', '/rm 财务'],
  };
  for (const [text, needles] of Object.entries({
    printers: '/rm 打印', vehicles: '车辆', finance: '财务', members: '队员',
    projects: '项目', sponsors: '赞助', manufacturers: '加工', progress: '进度', help: '/rm',
  })) {
    const { intent, reply } = buildReply(text, seed, { today: '2026-12-20' });
    assert.equal(intent, text === '/rm' ? 'help' : text === '车辆' ? 'vehicles' : text === '财务' ? 'finance' : text === '队员' ? 'members' : text === '项目' ? 'projects' : text === '赞助' ? 'sponsors' : text === '加工' ? 'manufacturers' : text === '进度' ? 'progress' : text === '/rm 打印' ? 'printers' : 'help');
    assert.ok(reply.length <= MAX_REPLY_LENGTH, `${intent} 回复长度 ${reply.length}`);
    assert.equal(reply.includes('**'), false, `${intent} 不应使用 Markdown 粗体`);
    assert.equal(reply.includes('\r'), false);
    for (const needle of needles) assert.ok(reply.includes(needle), `${intent} 回复缺少「${needle}」\n${reply}`);
  }
});

test('buildReply：空数据集合下所有意图不崩溃、无 undefined/NaN', () => {
  const intents = ['printers', 'finance', 'vehicles', 'members', 'projects', 'sponsors', 'manufacturers', 'progress', 'help'];
  const texts = ['/rm 打印', '/rm 财务', '/rm 车辆', '/rm 队员', '/rm 项目', '/rm 赞助', '/rm 加工', '/rm 进度', '/rm 帮助'];
  for (let i = 0; i < intents.length; i += 1) {
    const { intent, reply } = buildReply(texts[i], {});
    assert.equal(intent, intents[i]);
    assert.ok(reply.length > 0 && reply.length <= MAX_REPLY_LENGTH);
    assert.equal(reply.includes('undefined'), false, `${intent} 出现 undefined\n${reply}`);
    assert.equal(reply.includes('NaN'), false, `${intent} 出现 NaN\n${reply}`);
    assert.ok(reply.includes('【RoboMonitor'));
  }
  // 完全缺失字段时的 summary 也可渲染
  const summary = computeSummary({}, { today: '2026-12-20' });
  for (const intent of intents) {
    const reply = renderReply(intent, summary);
    assert.ok(reply.length > 0 && reply.length <= MAX_REPLY_LENGTH);
    assert.equal(reply.includes('NaN'), false);
  }
});

test('buildReply：打印机详情（在线/离线/打印中/成功率/耗时/耗材）', () => {
  const { intent, reply } = buildReply('/rm 打印', samplePrint, { today: '2026-12-20' });
  assert.equal(intent, 'printers');
  assert.ok(reply.includes('设备：共 2 台，在线 1 台，打印中 1 台'));
  assert.ok(reply.includes('X1C-一号机：打印中（在线）｜42%｜剩余约 63 分钟｜任务：B25050807王子昕-1h57m-58g'));
  assert.ok(reply.includes('X1C-二号机：离线'));
  assert.equal(reply.includes('离线（离线）'), false);
  assert.ok(reply.includes('打印任务：共 3 条｜完成 1｜失败 1｜已结束 0｜打印中 1'));
  assert.ok(reply.includes('成功率：50%'));
  assert.ok(reply.includes('累计耗时 1.55 小时'), reply); // (46+47)/60 = 1.55
  assert.ok(reply.includes('耗材 68g'));
  assert.ok(reply.includes('最近任务：'));
  assert.ok(reply.length <= MAX_REPLY_LENGTH);
  assert.equal(reply.includes('**'), false);
});

test('buildReply：超长回复截断到 1800 并以 … 结尾', () => {
  const collections = buildSeedCollections();
  collections.projects = Array.from({ length: 90 }, (_, i) => ({
    id: `prj-x${i}`,
    name: `超长额外项目名称-${'很长'.repeat(20)}-${i}`,
    ownerId: 'mem-zhou',
    status: '进行中',
    progress: 50,
    budget: 1000,
    spent: 500,
    dueDate: '2027-02-20',
    description: 'x',
  }));
  const { intent, reply } = buildReply('项目', collections, { today: '2026-12-20' });
  assert.equal(intent, 'projects');
  assert.equal(reply.length, MAX_REPLY_LENGTH);
  assert.equal(reply.endsWith('…'), true);
  assert.equal(reply.includes('**'), false);
  assert.equal(truncateReply('abc', 10), 'abc');
  assert.equal(truncateReply('abcdef', 4), 'abc…');
  assert.equal(truncateReply('x'.repeat(2000)).length, 1800);
});

test('extractOneBotText / isAtSelf / startsWithRmCommand', () => {
  assert.equal(extractOneBotText({ raw_message: '[CQ:at,qq=999] /rm 打印' }), '/rm 打印');
  assert.equal(extractOneBotText({ message: '[CQ:at,qq=999]  财务  [CQ:face,id=1]' }), '财务');
  assert.equal(
    extractOneBotText({
      message: [
        { type: 'at', data: { qq: '999' } },
        { type: 'text', data: { text: ' /rm 打印 ' } },
        { type: 'image', data: { file: 'a.png' } },
      ],
    }),
    '/rm 打印',
  );
  assert.equal(extractOneBotText({ message: [{ type: 'text', data: { text: '进度' } }] }), '进度');
  assert.equal(extractOneBotText({ message: [{ type: 'at', data: { qq: '1' } }], raw_message: '[CQ:at,qq=1] /rm 车辆' }), '/rm 车辆');
  assert.equal(extractOneBotText({}), '');
  assert.equal(extractOneBotText(null), '');

  assert.equal(isAtSelf({ self_id: 999, message: [{ type: 'at', data: { qq: '999' } }, { type: 'text', data: { text: 'hi' } }] }), true);
  assert.equal(isAtSelf({ self_id: 999, message: [{ type: 'at', data: { qq: 999 } }] }), true);
  assert.equal(isAtSelf({ self_id: 999, message: [{ type: 'at', data: { qq: '888' } }] }), false);
  assert.equal(isAtSelf({ self_id: 999, raw_message: '[CQ:at,qq=999] 进度' }), true);
  assert.equal(isAtSelf({ self_id: 999, raw_message: '[CQ:at,qq=999,name=bot] 进度' }), true);
  assert.equal(isAtSelf({ self_id: 999, raw_message: '[CQ:at,qq=888] 进度' }), false);
  assert.equal(isAtSelf({ self_id: 999, raw_message: '@999 进度' }), true);
  assert.equal(isAtSelf({ self_id: 999, raw_message: '@888 进度' }), false);
  assert.equal(isAtSelf({ raw_message: '[CQ:at,qq=999]' }), false, '缺少 self_id 无法判断');

  assert.equal(startsWithRmCommand('/rm 打印'), true);
  assert.equal(startsWithRmCommand('/rm'), true);
  assert.equal(startsWithRmCommand('/RM 进度'), true);
  assert.equal(startsWithRmCommand('rm 进度'), true);
  assert.equal(startsWithRmCommand('rm'), false);
  assert.equal(startsWithRmCommand('rm打印'), false);
  assert.equal(startsWithRmCommand('请 /rm 打印'), false);
  assert.equal(startsWithRmCommand(''), false);
});

function makeFakeStore() {
  return { snapshot: () => buildSeedCollections() };
}

test('handleOneBotEvent：群聊仅 @ 或 /rm 前缀响应；私聊直接响应；非消息事件忽略', async () => {
  const store = makeFakeStore();
  // 非 message 事件
  assert.deepEqual(await handleOneBotEvent({ post_type: 'notice' }, { store }), { ok: true, handled: false });
  // 群聊未触发
  let res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, group_id: 12345, user_id: 1, raw_message: '今天吃什么' },
    { store },
  );
  assert.deepEqual(res, { ok: true, handled: false });
  // 群聊 @ 了别人
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, group_id: 12345, user_id: 1, raw_message: '[CQ:at,qq=888] 进度' },
    { store },
  );
  assert.deepEqual(res, { ok: true, handled: false });
  // 群聊 @ 机器人（数组消息）→ 处理
  res = await handleOneBotEvent(
    {
      post_type: 'message',
      message_type: 'group',
      self_id: 999,
      group_id: 12345,
      user_id: 1,
      raw_message: '[CQ:at,qq=999] /rm 进度',
      message: [{ type: 'at', data: { qq: '999' } }, { type: 'text', data: { text: ' /rm 进度' } }],
    },
    { store },
  );
  assert.equal(res.ok, true);
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 队伍总览】'));
  // 群聊 /rm 开头（无需 @）
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, group_id: 12345, user_id: 1, raw_message: '/rm 财务' },
    { store },
  );
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 财务】'));
  // 群聊 rm 开头
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, group_id: 12345, user_id: 1, raw_message: 'rm 车辆' },
    { store },
  );
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 车辆进度】'));
  // 私聊直接响应（无需 @ 或 /rm），空文本返回帮助
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '打印' },
    { store },
  );
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 打印机】'));
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '' },
    { store },
  );
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 帮助】'));
  // 其他消息类型（如 discuss）不处理
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'discuss', self_id: 999, raw_message: '/rm 打印' },
    { store },
  );
  assert.equal(res.handled, false);
  // 非对象请求体
  assert.deepEqual(await handleOneBotEvent(null, { store }), { ok: true, handled: false });
});

test('handleOneBotEvent：调用 OneBot HTTP API 发送群聊/私聊消息，携带令牌，失败只记日志', async () => {
  const store = makeFakeStore();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  const config = { onebotApiUrl: 'http://127.0.0.1:3001', onebotToken: 'ob-secret-token' };
  const logger = memoryLogger();

  // 群聊
  let res = await handleOneBotEvent(
    {
      post_type: 'message',
      message_type: 'group',
      self_id: 999,
      group_id: 12345,
      user_id: 1,
      raw_message: '[CQ:at,qq=999] /rm 进度',
    },
    { config, store, fetchImpl, logger },
  );
  assert.equal(res.handled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:3001/send_group_msg');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ob-secret-token');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(calls[0].body, { group_id: 12345, message: res.reply });
  assert.ok(res.reply.length <= MAX_REPLY_LENGTH);
  assert.equal(res.reply.includes('**'), false);
  assert.equal(logger.lines.join('\n').includes('ob-secret-token'), false, '日志不得包含令牌');

  // 私聊
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '/rm 赞助' },
    { config, store, fetchImpl, logger },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'http://127.0.0.1:3001/send_private_msg');
  assert.deepEqual(calls[1].body, { user_id: 555, message: res.reply });
  assert.ok(res.reply.includes('【RoboMonitor · 赞助】'));

  // 未配置令牌 → 不带 Authorization
  calls.length = 0;
  await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '进度' },
    { config: { onebotApiUrl: 'http://127.0.0.1:3001' }, store, fetchImpl, logger },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, undefined);

  // 未配置 API URL → 不发送但依然返回回复
  let called = 0;
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '/rm 项目' },
    { config: {}, store, fetchImpl: async () => { called += 1; return { ok: true }; }, logger },
  );
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 额外项目】'));
  assert.equal(called, 0);

  // 发送失败：不抛异常，仍返回回复，记录 WARN
  const failLogger = memoryLogger();
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'private', self_id: 999, user_id: 555, raw_message: '/rm 打印' },
    {
      config,
      store,
      logger: failLogger,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.handled, true);
  assert.ok(res.reply.includes('【RoboMonitor · 打印机】'));
  assert.ok(failLogger.lines.some((l) => l.includes('[WARN]') && l.includes('OneBot 发送失败')));
  assert.equal(failLogger.lines.join('\n').includes('ob-secret-token'), false);

  // 非 2xx 响应也只记录日志
  const failLogger2 = memoryLogger();
  res = await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, group_id: 1, user_id: 2, raw_message: '/rm 打印' },
    { config, store, logger: failLogger2, fetchImpl: async () => ({ ok: false, status: 500 }) },
  );
  assert.equal(res.handled, true);
  assert.ok(failLogger2.lines.some((l) => l.includes('OneBot 发送失败：HTTP 500')));

  // 缺失 group_id/user_id 时跳过发送
  let calledSkip = 0;
  await handleOneBotEvent(
    { post_type: 'message', message_type: 'group', self_id: 999, raw_message: '/rm 打印' },
    { config, store, logger, fetchImpl: async () => { calledSkip += 1; return { ok: true }; } },
  );
  assert.equal(calledSkip, 0);
});
