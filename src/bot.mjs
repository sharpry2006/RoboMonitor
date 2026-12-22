/**
 * src/bot.mjs — QQ 机器人：指令/自然语言意图解析、纯文本回复、OneBot 11 事件处理。
 *
 * 数据口径：调用方传入 store.snapshot()（或等价 collections），用 src/domain.mjs 的 computeSummary 计算。
 * 回复纯文本，\n 换行，不使用 Markdown 粗体；总长度 ≤ 1800 字符（超出截断并加 …）。
 */
import { computeSummary } from './domain.mjs';
import { formatMoney, isPlainObject, round, toFiniteNumber } from './util.mjs';

export const MAX_REPLY_LENGTH = 1800;

const HEALTH_LABEL = { good: '健康', warn: '预警', over: '超支' };

/**
 * 意图优先级（契约 §4.4）：
 * 打印/打印机 → 财务/预算/报销/流水 → 车辆 → 队员/成员 → 项目/额外 → 赞助 → 加工 → 进度/总览/状态/概览 → 帮助。
 */
const INTENT_RULES = [
  ['printers', ['打印', '打印机']],
  ['finance', ['财务', '预算', '报销', '流水', '账目', '经费', '开支']],
  ['vehicles', ['车辆', '车', '英雄', '步兵', '哨兵', '工程', '空中', '机器人']],
  ['members', ['队员', '成员', '人员', '队友', '名单']],
  ['projects', ['项目', '额外']],
  ['sponsors', ['赞助']],
  ['manufacturers', ['加工', '供应商', '制造商', '外协']],
  ['progress', ['进度', '总览', '状态', '概览', '总结']],
  ['help', ['帮助', 'help', '菜单', '指令', '怎么用', '使用说明']],
];

/** 从消息文本解析意图；空文本/未识别返回 'help'。 */
export function detectIntent(text) {
  let body = String(text ?? '').trim();
  if (!body) return 'help';
  body = body.replace(/^\/rm\s*/i, '').replace(/^rm\s+/i, '').trim();
  if (!body) return 'help';
  const lower = body.toLowerCase();
  for (const [intent, keywords] of INTENT_RULES) {
    for (const keyword of keywords) {
      if (lower.includes(keyword.toLowerCase())) return intent;
    }
  }
  return 'help';
}

export function truncateReply(text, maxLength = MAX_REPLY_LENGTH) {
  const value = String(text ?? '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function formatNumber(value) {
  const num = Math.round(toFiniteNumber(value, 0) * 100) / 100;
  const fixed = num.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart === '00' ? grouped : `${grouped}.${decPart.replace(/0$/, '')}`;
}

function pct(value) {
  return `${round(toFiniteNumber(value, 0))}%`;
}

function healthLabel(health) {
  return HEALTH_LABEL[health] || '健康';
}

function memberMaps(summary) {
  const byId = new Map();
  for (const member of summary.members || []) byId.set(member.id, member);
  return byId;
}

function ownerName(memberById, id) {
  if (!id) return '未指派';
  const m = memberById.get(id);
  return m ? m.name || m.id : String(id);
}

function dateOrDash(value) {
  return typeof value === 'string' && value ? value : '未定';
}

function listLine(prefix, items, emptyText, max = 6) {
  if (!items.length) return `${prefix}${emptyText}`;
  const lines = items.slice(0, max).map((item) => `· ${item}`);
  if (items.length > max) lines.push(`· …另有 ${items.length - max} 项`);
  return lines.join('\n');
}

export function renderHelp() {
  return [
    '【RoboMonitor · 帮助】',
    '可用指令（也可直接发送关键词）：',
    '/rm 进度 —— 队伍与车辆总览',
    '/rm 车辆 —— 各车进度与负责人',
    '/rm 财务 —— 预算执行、报销与流水',
    '/rm 打印 —— 打印机状态与打印统计',
    '/rm 队员 —— 队员任务与负载',
    '/rm 项目 —— 额外项目进展',
    '/rm 赞助 —— 赞助金额与到账',
    '/rm 加工 —— 加工商合作情况',
    '群聊请 @机器人 或使用 /rm 开头；私聊可直接发送关键词。',
  ].join('\n');
}

export function renderProgress(summary) {
  const team = summary.team;
  const groups = team.groups;
  const tasks = summary.tasks;
  const budget = summary.budget;
  const lines = ['【RoboMonitor · 队伍总览】'];
  lines.push(`队伍：${team.teamName || '未命名队伍'}${team.season ? `（${team.season}）` : ''}`);
  lines.push(`目标：${team.goal || '未设置'}`);
  if (team.motto) lines.push(`格言：${team.motto}`);
  lines.push(`总进度：${pct(team.overall)}`);
  lines.push(
    `分组：机械 ${pct(groups.mechanical)}｜电控 ${pct(groups.electrical)}｜算法 ${pct(groups.algorithm)}｜硬件 ${pct(groups.hardware)}｜运营 ${pct(team.operations)}`,
  );
  if (summary.vehicles.length > 0) {
    lines.push(`车辆：${summary.vehicles.map((v) => `${v.name} ${pct(v.overall)}`).join('｜')}`);
  } else {
    lines.push('车辆：暂无车辆数据');
  }
  if (tasks.total > 0) {
    lines.push(
      `任务：共 ${tasks.total} 项｜进行中 ${tasks.doing}｜待验收 ${tasks.review}｜已完成 ${tasks.done}｜受阻 ${tasks.blocked}｜逾期 ${tasks.overdue}｜完成率 ${pct(tasks.completionRate)}`,
    );
  } else {
    lines.push('任务：暂无任务数据');
  }
  lines.push(
    `预算：已用 ${formatMoney(budget.used)} / ${formatMoney(budget.total)}（${pct(budget.executionRate)}）｜待报销 ${formatMoney(budget.pending)}｜健康度：${healthLabel(budget.health)}`,
  );
  return lines.join('\n');
}

export function renderVehicles(summary) {
  const memberById = memberMaps(summary);
  const lines = ['【RoboMonitor · 车辆进度】'];
  const groups = summary.team.groups;
  lines.push(
    `队伍总进度 ${pct(summary.team.overall)}（机械 ${pct(groups.mechanical)}｜电控 ${pct(groups.electrical)}｜算法 ${pct(groups.algorithm)}｜硬件 ${pct(groups.hardware)}）`,
  );
  if (summary.vehicles.length === 0) {
    lines.push('暂无车辆数据。');
    return lines.join('\n');
  }
  for (const v of summary.vehicles) {
    lines.push(`${v.name}（${v.status || '未知状态'}）总进度 ${pct(v.overall)}`);
    lines.push(
      `  机械 ${v.progress.mechanical}｜电控 ${v.progress.electrical}｜算法 ${v.progress.algorithm}｜硬件 ${v.progress.hardware}`,
    );
    lines.push(`  负责人：${ownerName(memberById, v.ownerId)}｜节点：${dateOrDash(v.dueDate)}`);
  }
  return lines.join('\n');
}

export function renderFinance(summary) {
  const b = summary.budget;
  const memberById = memberMaps(summary);
  const catName = new Map((b.categories || []).map((c) => [c.id, c.name || c.id]));
  const lines = ['【RoboMonitor · 财务】'];
  lines.push(`预算总额：${formatMoney(b.total)}`);
  lines.push(
    `已用：${formatMoney(b.used)}（入账支出 ${formatMoney(b.spent)} + 在途报销 ${formatMoney(b.pending)}），执行率 ${pct(b.executionRate)}`,
  );
  lines.push(`可用：${formatMoney(b.available)}｜健康度：${healthLabel(b.health)}`);
  lines.push(`赞助到账：${formatMoney(b.incomeReceived)}`);
  if (b.categories.length > 0) {
    lines.push('分类执行：');
    for (const c of b.categories) {
      lines.push(
        `· ${c.name}：${formatMoney(c.used)} / ${formatMoney(c.amount)}（${pct(c.rate)}，${healthLabel(c.health)}）`,
      );
    }
  } else {
    lines.push('分类执行：暂无预算分类。');
  }
  lines.push(
    `报销：共 ${b.counts.total} 张｜在途 ${b.counts.pendingCount} 张（${formatMoney(b.pending)}）｜已打款 ${b.counts.paidCount} 张｜已驳回 ${b.counts.rejectedCount} 张`,
  );
  const pending = b.reimbursements.filter((r) => r.pending);
  lines.push(
    listLine(
      '待处理报销：',
      pending.map(
        (r) => `${r.title} ${formatMoney(r.amount)}（${r.status}，${ownerName(memberById, r.applicantId)}）`,
      ),
      '无',
      5,
    ),
  );
  const recent = b.transactions.slice(0, 3);
  lines.push(
    listLine(
      '最近流水：',
      recent.map((t) => {
        const sign = t.type === '收入' ? '+' : '-';
        const cat = t.budgetId ? catName.get(t.budgetId) || t.budgetId : '未分类';
        const date = typeof t.date === 'string' && t.date.length >= 10 ? t.date.slice(5) : '';
        return `${date} ${t.title} ${sign}${formatMoney(t.amount)}（${t.type}｜${cat}）`;
      }),
      '暂无流水记录。',
      3,
    ),
  );
  return lines.join('\n');
}

export function renderPrinters(summary) {
  const p = summary.printers;
  const jobs = summary.printJobs;
  const lines = ['【RoboMonitor · 打印机】'];
  lines.push(`设备：共 ${p.total} 台，在线 ${p.online} 台，打印中 ${p.printing} 台`);
  if (p.items.length === 0) {
    lines.push('暂无打印机数据（可在本机通过 CSV 导入或 MQTT 采集）。');
  } else {
    for (const printer of p.items) {
      const stateLabel = printer.stateLabel || '未知';
      let line = `· ${printer.name || printer.id}：${stateLabel}`;
      if (printer.connected) line += '（在线）';
      else if (stateLabel !== '未连接' && stateLabel !== '离线') line += '（离线）';
      if (printer.state === 'printing') {
        const progress = typeof printer.percentage === 'number' ? `${printer.percentage}%` : '进度未知';
        line += `｜${progress}`;
        if (typeof printer.remainingMinutes === 'number') line += `｜剩余约 ${printer.remainingMinutes} 分钟`;
        if (printer.taskName) line += `｜任务：${printer.taskName}`;
      }
      lines.push(line);
    }
  }
  if (jobs.total === 0) {
    lines.push('打印任务：暂无打印记录。');
  } else {
    lines.push(
      `打印任务：共 ${jobs.total} 条｜完成 ${jobs.done}｜失败 ${jobs.failed}｜已结束 ${jobs.ended}｜打印中 ${jobs.printing}`,
    );
    const hours = jobs.totalMinutes / 60;
    lines.push(
      `成功率：${pct(jobs.successRate)}｜累计耗时 ${formatNumber(hours)} 小时｜耗材 ${formatNumber(jobs.totalGrams)}g`,
    );
    if (jobs.items.length > 0) {
      lines.push('最近任务：');
      for (const job of jobs.items.slice(0, 3)) {
        const time = typeof job.startedAt === 'string' && job.startedAt.length >= 16 ? job.startedAt.slice(5) : dateOrDash(job.startedAt);
        const taskName = String(job.taskName || '未命名任务').slice(0, 40);
        lines.push(`· ${time} ${job.printerName || '未知机器'}｜${taskName}｜${job.result || '未知结果'}`);
      }
    }
  }
  return lines.join('\n');
}

export function renderMembers(summary) {
  const members = summary.members;
  const lines = ['【RoboMonitor · 队员】'];
  if (members.length === 0) {
    lines.push('暂无队员数据。');
    return lines.join('\n');
  }
  const onDuty = members.filter((m) => m.status === '在队').length;
  const avgLoad = round(members.reduce((sum, m) => sum + toFiniteNumber(m.workloadPct, 0), 0) / members.length);
  lines.push(`共 ${members.length} 人｜在队 ${onDuty} 人｜平均负载 ${pct(avgLoad)}`);
  for (const m of members) {
    const tags = [m.role, m.group, m.status && m.status !== '在队' ? m.status : ''].filter(Boolean).join('｜');
    lines.push(
      `· ${m.name}${tags ? `（${tags}）` : ''}：${m.taskCount} 项任务，活跃 ${m.activeCount}，完成 ${m.doneCount}，平均进度 ${pct(m.avgProgress)}，负载 ${pct(m.workloadPct)}`,
    );
  }
  return lines.join('\n');
}

export function renderProjects(summary) {
  const p = summary.projects;
  const memberById = memberMaps(summary);
  const lines = ['【RoboMonitor · 额外项目】'];
  lines.push(
    `共 ${p.count} 个｜平均进度 ${pct(p.avgProgress)}｜预算合计 ${formatMoney(p.totalBudget)}｜已支出 ${formatMoney(p.totalSpent)}`,
  );
  if (p.items.length === 0) {
    lines.push('暂无额外项目。');
    return lines.join('\n');
  }
  for (const project of p.items) {
    lines.push(
      `· ${project.name}（${project.status || '未知状态'}）${pct(project.progress)}｜预算 ${formatMoney(project.budget)}｜已花 ${formatMoney(project.spent)}｜负责人：${ownerName(memberById, project.ownerId)}｜截止 ${dateOrDash(project.dueDate)}`,
    );
  }
  return lines.join('\n');
}

export function renderSponsors(summary) {
  const s = summary.sponsors;
  const lines = ['【RoboMonitor · 赞助】'];
  lines.push(
    `承诺总额：${formatMoney(s.committed)}｜已到账：${formatMoney(s.received)}｜到账率 ${pct(s.collectionRate)}`,
  );
  lines.push(`有效赞助：${s.activeCount} 家｜洽谈中：${s.negotiatingCount} 家`);
  if (s.items.length === 0) {
    lines.push('暂无赞助数据。');
    return lines.join('\n');
  }
  for (const sponsor of s.items) {
    lines.push(
      `· ${sponsor.name}（${sponsor.type || '未分类'}｜${sponsor.status || '未知状态'}）：承诺 ${formatMoney(sponsor.amount)}，已到账 ${formatMoney(sponsor.received)}`,
    );
  }
  return lines.join('\n');
}

export function renderManufacturers(summary) {
  const m = summary.manufacturers;
  const lines = ['【RoboMonitor · 加工商】'];
  lines.push(
    `共 ${m.count} 家｜平均评分 ${m.avgRating}｜平均准时率 ${pct(m.avgOnTime)}｜累计订单 ${m.orderCount} 单｜累计金额 ${formatMoney(m.totalAmount)}`,
  );
  if (m.items.length === 0) {
    lines.push('暂无加工商数据。');
    return lines.join('\n');
  }
  for (const item of m.items) {
    lines.push(
      `· ${item.name}（${item.status || '未知状态'}）：评分 ${item.rating}｜准时率 ${pct(item.onTimeRate)}｜交期 ${item.leadTimeDays} 天｜${item.orderCount} 单｜${formatMoney(item.totalAmount)}`,
    );
  }
  return lines.join('\n');
}

export function renderReply(intent, summary) {
  switch (intent) {
    case 'printers':
      return renderPrinters(summary);
    case 'finance':
      return renderFinance(summary);
    case 'vehicles':
      return renderVehicles(summary);
    case 'members':
      return renderMembers(summary);
    case 'projects':
      return renderProjects(summary);
    case 'sponsors':
      return renderSponsors(summary);
    case 'manufacturers':
      return renderManufacturers(summary);
    case 'progress':
      return renderProgress(summary);
    case 'help':
    default:
      return renderHelp();
  }
}

/**
 * 构造回复。空数据集合也能安全返回帮助/暂无数据文案。
 * @param {string} text 用户消息
 * @param {object} collections store.snapshot()（12 个集合）
 * @param {{today?:string, now?:Date}} [options]
 * @returns {{intent:string, reply:string}}
 */
export function buildReply(text, collections = {}, options = {}) {
  const intent = detectIntent(text);
  const summary = computeSummary(collections || {}, options);
  const reply = truncateReply(renderReply(intent, summary));
  return { intent, reply };
}

// ---------------------------------------------------------------------------
// OneBot 11 HTTP 事件上报
// ---------------------------------------------------------------------------

/** 从 OneBot 11 message 事件中提取纯文本：raw_message 或 message 数组；去掉 CQ 码与首尾空白。 */
export function extractOneBotText(event) {
  const msg = event?.message;
  let text = '';
  if (typeof msg === 'string') {
    text = msg;
  } else if (Array.isArray(msg)) {
    text = msg
      .map((seg) => {
        if (typeof seg === 'string') return seg;
        if (isPlainObject(seg) && seg.type === 'text' && isPlainObject(seg.data) && typeof seg.data.text === 'string') {
          return seg.data.text;
        }
        return '';
      })
      .join('');
  }
  if (text === '' && typeof event?.raw_message === 'string') text = event.raw_message;
  text = text.replace(/\[CQ:[^\]]*\]/g, '');
  return text.trim();
}

/** 群聊消息是否 @ 了机器人自身。 */
export function isAtSelf(event) {
  const selfId = event?.self_id !== undefined && event?.self_id !== null ? String(event.self_id) : '';
  if (!selfId) return false;
  const msg = event?.message;
  if (Array.isArray(msg)) {
    return msg.some(
      (seg) => isPlainObject(seg) && seg.type === 'at' && isPlainObject(seg.data) && String(seg.data.qq) === selfId,
    );
  }
  const raw = typeof event?.raw_message === 'string' ? event.raw_message : typeof msg === 'string' ? msg : '';
  const escaped = selfId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\[CQ:at,qq=${escaped}(?:,[^\\]]*)?\\]`).test(raw)) return true;
  return new RegExp(`@${escaped}(?:\\s|$)`).test(raw);
}

/** 是否以 `/rm` 或 `rm ` 开头（群聊免 @ 触发的指令前缀）。 */
export function startsWithRmCommand(text) {
  const value = String(text ?? '').trim();
  return /^\/rm/i.test(value) || /^rm\s+/i.test(value);
}

/**
 * 处理 OneBot 11 message 事件，必要时调用 OneBot HTTP API 发送回复。
 * 失败只记录日志，不抛异常；返回 {ok:true, handled, reply?}。
 */
export async function handleOneBotEvent(event, { config = {}, store, logger = null, fetchImpl = null, now = () => new Date() } = {}) {
  if (!isPlainObject(event) || event.post_type !== 'message') return { ok: true, handled: false };
  const messageType = event.message_type;
  if (messageType !== 'group' && messageType !== 'private') return { ok: true, handled: false };
  const text = extractOneBotText(event);
  if (messageType === 'group') {
    if (!(isAtSelf(event) || startsWithRmCommand(text))) return { ok: true, handled: false };
  }
  let reply = '';
  try {
    const collections = store.snapshot();
    reply = buildReply(text, collections, { now: now() }).reply;
  } catch (err) {
    logger?.warn(`机器人生成回复失败：${err?.message || err}`);
    reply = '【RoboMonitor】暂时无法读取数据，请稍后再试。';
  }
  await sendOneBotReply(event, reply, { config, logger, fetchImpl });
  return { ok: true, handled: true, reply };
}

async function sendOneBotReply(event, reply, { config = {}, logger = null, fetchImpl = null } = {}) {
  const apiUrl = String(config.onebotApiUrl ?? '').trim().replace(/\/+$/, '');
  if (!apiUrl) return false;
  const messageType = event.message_type;
  let path;
  let body;
  if (messageType === 'group') {
    if (event.group_id === undefined || event.group_id === null) return false;
    path = '/send_group_msg';
    body = { group_id: event.group_id, message: reply };
  } else {
    if (event.user_id === undefined || event.user_id === null) return false;
    path = '/send_private_msg';
    body = { user_id: event.user_id, message: reply };
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const token = String(config.onebotToken ?? '');
  if (token) headers.Authorization = `Bearer ${token}`;
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    logger?.warn('OneBot 发送失败：当前运行环境不支持 fetch');
    return false;
  }
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined;
    const response = await fetchFn(`${apiUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (response && response.ok === false) {
      logger?.warn(`OneBot 发送失败：HTTP ${response.status}`);
      return false;
    }
    return true;
  } catch (err) {
    logger?.warn(`OneBot 发送失败：${err?.message || '网络错误'}`);
    return false;
  }
}
