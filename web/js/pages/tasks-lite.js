/* ==========================================================================
   Tasks Lite · 轻量任务协作（飞书式「未完成 / 完成」）
   数据层：SQLite state.data.tasks（唯一权威源，经 store.js 读写）
   --------------------------------------------------------------------------
   页面结构：
   - 页头（标题/副标题 + 迁入旧本地任务 / 刷新 / 新建任务）+ 紧凑统计条 + 智能快捷添加栏
   - 单行工具栏：视图切换 / 状态 / 颗粒度 / 负责人 / 搜索 / 匹配计数
   - 内容区三种视图：按时间（日/周/月/赛季分组）、按负责人、按车辆
   - 勾选完成 → status: '已完成', progress: 100；取消完成 → status: '进行中', progress: 0
   - 保护旧 Vault 数据：仅在检测到 Vault 中仍存在旧 type === 'task' 文件时显示迁入入口，
     支持一键迁入 SQLite（按标题 + 负责人去重跳过）与下载 Markdown 备份，绝不静默删除旧文件
   - 仅读视角 / 归档赛季禁用写入并提示
   - 外部 rm:data 刷新只做局部更新，保留搜索框焦点、筛选与滚动位置
   ========================================================================== */

import { icon } from '../icons.js';
import {
  avatarHTML, confirmDialog, emptyHTML, openModal, pageHead, progressHTML, toast,
} from '../ui.js';
import { createLinkedTask, deleteRecord, onData, saveRecord } from '../store.js';
import {
  GROUPS, PRIORITIES, byOrderThenId, daysUntil, escapeHTML, fmtDate, percent,
  taskAssigneeIds, todayISO, uid,
} from '../utils.js';
import {
  deleteFile, downloadText, initVault, listFiles, listMembers as listVaultMembers, parseTaskFile,
} from '../vault.js';

/* --------------------------------------------------------------------------
   Constants & module-level view state
   -------------------------------------------------------------------------- */

const GRANULARITIES = [
  { value: 'day', label: '日', full: '今日', icon: 'clock' },
  { value: 'week', label: '周', full: '本周', icon: 'calendar' },
  { value: 'month', label: '月', full: '本月', icon: 'calendar' },
  { value: 'season', label: '赛季', full: '赛季', icon: 'flag' },
];
const GRAN_MAP = Object.fromEntries(GRANULARITIES.map((item) => [item.value, item]));
const PRIORITY_RANK = { 高: 0, 中: 1, 低: 2 };
const PRIORITY_TONE = { 高: 'danger', 中: 'warning', 低: 'neutral' };
const STATUS_META = {
  待开始: { label: '待开始', tone: 'neutral' },
  进行中: { label: '进行中', tone: 'accent' },
  待验收: { label: '待验收', tone: 'warning' },
  受阻: { label: '受阻', tone: 'danger' },
  已完成: { label: '已完成', tone: 'success' },
};
const VIEW_VALUES = ['time', 'owner', 'vehicle'];
const STATUS_VALUES = ['all', 'todo', 'done'];
const QUICK_GRAN_TOKENS = {
  日: 'day', 周: 'week', 月: 'month', 赛季: 'season',
  今日: 'day', 本周: 'week', 本月: 'month',
  day: 'day', week: 'week', month: 'month', season: 'season',
};
const BARE_GRAN_TOKENS = new Set(['日', '周', '月', '赛季']);
/* 中文输入法可能产生全角标记字符：仅在 token 开头归一化，避免误伤标题正文标点 */
const FULLWIDTH_MARKERS = { '＠': '@', '＃': '#', '！': '!', '／': '/' };

/* 纯函数导出：便于单元测试与复用 */
export const SHORTCUT_VIEWS = { 1: 'time', 2: 'owner', 3: 'vehicle' };

/* 页面级视图状态：在同一页签内切换路由 / 外部数据刷新后仍保留筛选与折叠状态 */
const ui = {
  view: 'time',
  status: 'all',
  granularity: 'all',
  assignee: 'all',
  q: '',
  quickGran: 'week',
};

/* 已完成任务分组展开状态：默认折叠；key 形如 time:week / owner:<id> / veh:<vid>:mod:<mid> */
const expandedDone = new Set();

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function errorMessage(error, fallback = '操作失败') {
  if (!error) return fallback;
  if (typeof error === 'string') return error || fallback;
  const text = String(error.message || error.error || '').trim();
  return text || fallback;
}

function normalizeList(value) {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : [];
}

function truncate(text, max = 20) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isDone(task) {
  return task?.status === '已完成' || task?.status === 'done';
}

function taskDue(task) {
  return String(task?.dueDate ?? task?.due ?? '').trim();
}

function taskVehicleId(task) {
  return String(task?.vehicleId ?? task?.vehicle ?? '').trim();
}

function taskModuleId(task) {
  return String(task?.moduleId ?? task?.module ?? '').trim();
}

function endOfWeekISO(today) {
  const base = new Date(`${today}T00:00:00`);
  if (Number.isNaN(base.getTime())) return today;
  const date = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const weekday = date.getDay();
  const offset = weekday === 0 ? 0 : 7 - weekday;
  date.setDate(date.getDate() + offset);
  return todayISO(date);
}

function endOfMonthISO(today) {
  const base = new Date(`${today}T00:00:00`);
  if (Number.isNaN(base.getTime())) return today;
  return todayISO(new Date(base.getFullYear(), base.getMonth() + 1, 0));
}

/**
 * 颗粒度：优先 task.granularity；为空时按 dueDate 智能归组：
 * 已逾期 / 今天 / 明天 → day；本周内 → week；本月内 → month；更远 → season；无截止 → week。
 */
function granOf(task, today = todayISO()) {
  const value = String(task?.granularity || '').trim();
  if (GRAN_MAP[value]) return value;
  const due = taskDue(task);
  if (!due) return 'week';
  const days = daysUntil(due, today);
  if (days === null) return 'week';
  if (days <= 1) return 'day';
  if (due <= endOfWeekISO(today)) return 'week';
  if (due <= endOfMonthISO(today)) return 'month';
  return 'season';
}

function statusMeta(task) {
  const raw = String(task?.status ?? '').trim();
  if (STATUS_META[raw]) return STATUS_META[raw];
  return { label: raw || '待开始', tone: 'neutral' };
}

function memberSignature(members) {
  return JSON.stringify((members || []).map((m) => [String(m.id ?? ''), String(m.name ?? ''), String(m.role ?? ''), String(m.group ?? '')]));
}

function sortedMembers(members) {
  return [...(members || [])].sort(byOrderThenId);
}

function assigneesOf(task) {
  return taskAssigneeIds(task);
}

function resolvedAssignees(S, task) {
  const ids = assigneesOf(task);
  if (!ids.length) return [];
  const map = new Map(S.members.map((member) => [String(member.id), member]));
  return ids.map((id) => map.get(id)).filter(Boolean);
}

function isUnassigned(S, task) {
  return resolvedAssignees(S, task).length === 0;
}

function findVehicleById(S, id) {
  const key = String(id ?? '').trim();
  if (!key) return null;
  return S.vehicles.find((vehicle) => String(vehicle.id) === key) || null;
}

function findVehicleForTask(S, task) {
  const key = taskVehicleId(task);
  if (!key) return null;
  return S.vehicles.find((vehicle) => String(vehicle.id) === key
    || String(vehicle.name ?? '') === key
    || String(vehicle.code ?? '') === key) || null;
}

function findModuleForTask(vehicle, task) {
  const key = taskModuleId(task);
  if (!key || !vehicle || !Array.isArray(vehicle.modules)) return null;
  return vehicle.modules.find((mod) => mod && typeof mod === 'object'
    && (String(mod.id) === key || String(mod.name ?? '') === key)) || null;
}

function dueMeta(task, today) {
  const dueRaw = taskDue(task);
  if (!dueRaw) {
    return { tone: 'none', text: '未设截止', icon: 'calendar', overdue: false, title: '未设截止日期' };
  }
  const full = fmtDate(dueRaw, { year: true });
  if (isDone(task)) {
    return { tone: 'done', text: fmtDate(dueRaw), icon: 'calendar', overdue: false, title: `截止日期：${full}` };
  }
  const days = daysUntil(dueRaw, today);
  if (days === null) {
    return { tone: 'neutral', text: fmtDate(dueRaw), icon: 'calendar', overdue: false, title: `截止日期：${full}` };
  }
  if (days < 0) {
    const late = Math.abs(days);
    return {
      tone: 'danger', text: `${fmtDate(dueRaw)} · 逾期 ${late} 天`, icon: 'alert', overdue: true, title: `截止日期：${full}（已逾期 ${late} 天）`,
    };
  }
  if (days === 0) {
    return { tone: 'warning', text: '今天截止', icon: 'clock', overdue: false, title: `截止日期：${full}（今天）` };
  }
  if (days === 1) {
    return { tone: 'warning', text: '明天截止', icon: 'clock', overdue: false, title: `截止日期：${full}（明天）` };
  }
  if (days <= 7) {
    return { tone: 'warning', text: `${fmtDate(dueRaw)} · ${days} 天后`, icon: 'clock', overdue: false, title: `截止日期：${full}（${days} 天后）` };
  }
  return { tone: 'neutral', text: fmtDate(dueRaw), icon: 'calendar', overdue: false, title: `截止日期：${full}` };
}

/** 未完成在前；然后 due 升序（无截止排最后）；再 priority 高→中→低；最后按标题。 */
function compareTasks(a, b) {
  const doneA = isDone(a) ? 1 : 0;
  const doneB = isDone(b) ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  const dueA = taskDue(a) || '9999-12-31';
  const dueB = taskDue(b) || '9999-12-31';
  if (dueA !== dueB) return dueA < dueB ? -1 : 1;
  const priA = PRIORITY_RANK[a?.priority] ?? 9;
  const priB = PRIORITY_RANK[b?.priority] ?? 9;
  if (priA !== priB) return priA - priB;
  return String(a?.title ?? '').localeCompare(String(b?.title ?? ''), 'zh-CN');
}

function computeStats(tasks, today) {
  const stats = {
    total: tasks.length, done: 0, todo: 0, rate: 0,
    overdue: 0, dueToday: 0, attention: 0,
    byGran: { day: 0, week: 0, month: 0, season: 0 },
  };
  for (const task of tasks) {
    const done = isDone(task);
    if (done) stats.done += 1;
    else stats.todo += 1;
    stats.byGran[granOf(task, today)] += 1;
    const due = taskDue(task);
    if (!done && due) {
      const days = daysUntil(due, today);
      if (days === null) continue;
      if (days < 0) stats.overdue += 1;
      else if (days === 0) stats.dueToday += 1;
    }
  }
  stats.rate = percent(stats.done, stats.total);
  stats.attention = stats.overdue + stats.dueToday;
  return stats;
}

function currentUserName(ctx) {
  const user = ctx?.state?.user;
  return String(user?.displayName || user?.username || '').trim() || '本机';
}

/** 切换颗粒度时的默认截止日期：日=今天、周=本周日、月=本月最后一天、赛季=空。 */
function dueDefaultFor(granularity) {
  const now = new Date();
  if (granularity === 'day') return todayISO(now);
  if (granularity === 'week') {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekday = date.getDay(); // 0 = 周日
    const offset = weekday === 0 ? 0 : 7 - weekday;
    date.setDate(date.getDate() + offset);
    return todayISO(date);
  }
  if (granularity === 'month') {
    return todayISO(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  }
  return '';
}

function sanitizeUI(members) {
  if (!VIEW_VALUES.includes(ui.view)) ui.view = 'time';
  if (!STATUS_VALUES.includes(ui.status)) ui.status = 'all';
  if (ui.granularity !== 'all' && !GRAN_MAP[ui.granularity]) ui.granularity = 'all';
  if (!GRAN_MAP[ui.quickGran]) ui.quickGran = 'week';
  ui.q = String(ui.q ?? '').slice(0, 80);
  const validAssignee = ui.assignee === 'all'
    || ui.assignee === 'none'
    || (members || []).some((member) => String(member.id) === String(ui.assignee));
  if (!validAssignee) ui.assignee = 'all';
}

function hasFilters() {
  return Boolean(ui.q.trim() || ui.status !== 'all' || ui.granularity !== 'all' || ui.assignee !== 'all');
}

function parseDateInput(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

/* --------------------------------------------------------------------------
   Smart quick-add parser (pure, exported for tests)
   -------------------------------------------------------------------------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function validYMD(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function shiftISO(iso, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function dateTokenToISO(token, today) {
  if (token === '今天') return today;
  if (token === '明天') return shiftISO(today, 1);
  if (token === '后天') return shiftISO(today, 2);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(token);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    return validYMD(y, mo, d) ? `${m[1]}-${pad2(mo)}-${pad2(d)}` : '';
  }
  m = /^(\d{1,2})[-/](\d{1,2})$/.exec(token);
  if (m) {
    const y = Number(String(today || '').slice(0, 4)) || new Date().getFullYear();
    const mo = Number(m[1]);
    const d = Number(m[2]);
    return validYMD(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : '';
  }
  return '';
}

function normText(value) {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * 解析快捷输入：
 *   @姓名（可多个，匹配成员名 / id）  #组别 / 车辆名 / 模块名（车辆 > 模块 > 组别）
 *   !高 / !中 / !低                  /日 / /周 / /月 / /赛季（也接受 day/week/month/season）
 *   也接受直接输入 日 / 周 / 月 / 赛季 作为颗粒度标记
 *   今天 / 明天 / 后天 / YYYY-MM-DD / M-D（或 M/D）
 * 其余文本合并为标题；仅由标记组成（无标题）时 title 为空，由调用方提示。
 * 无法匹配的 @ # ! / 标记会被忽略（不进入标题）。
 */
export function parseQuickInput(raw, { members = [], vehicles = [], today = todayISO() } = {}) {
  const result = {
    title: '',
    assignees: [],
    vehicle: '',
    module: '',
    category: '',
    priority: '',
    granularity: '',
    due: '',
  };
  const source = String(raw ?? '').replace(/\u00a0/g, ' ').trim();
  if (!source) return result;
  const memberList = Array.isArray(members) ? members : [];
  const vehicleList = Array.isArray(vehicles) ? vehicles : [];
  const assigneeSet = new Set();
  const titleParts = [];
  const tokens = source.split(/\s+/).filter(Boolean);

  const matchMembers = (key) => {
    const needle = normText(key);
    if (!needle) return [];
    return memberList.filter((m) => m && (normText(m.name) === needle || normText(m.id) === needle));
  };
  const findVehicle = (key) => {
    const needle = normText(key);
    if (!needle) return null;
    return vehicleList.find((v) => v && (normText(v.name) === needle || normText(v.code) === needle || normText(v.id) === needle)) || null;
  };
  const findModule = (key, preferredVehicleId) => {
    const needle = normText(key);
    if (!needle) return null;
    const preferred = preferredVehicleId ? String(preferredVehicleId) : '';
    const ordered = preferred
      ? [
        ...vehicleList.filter((v) => String(v?.id ?? '') === preferred),
        ...vehicleList.filter((v) => String(v?.id ?? '') !== preferred),
      ]
      : vehicleList;
    for (const vehicle of ordered) {
      const mods = Array.isArray(vehicle?.modules) ? vehicle.modules : [];
      const mod = mods.find((m) => m && typeof m === 'object'
        && (normText(m.name) === needle || normText(m.id) === needle));
      if (mod) return { vehicle, module: mod };
    }
    return null;
  };

  for (const rawToken of tokens) {
    const firstChar = rawToken.charAt(0);
    const token = FULLWIDTH_MARKERS[firstChar] ? `${FULLWIDTH_MARKERS[firstChar]}${rawToken.slice(1)}` : rawToken;
    if (token.startsWith('@')) {
      const key = token.slice(1);
      if (key) {
        for (const member of matchMembers(key)) assigneeSet.add(String(member.id));
      }
      continue;
    }
    if (token.startsWith('#')) {
      const key = token.slice(1);
      if (key) {
        const vehicle = findVehicle(key);
        if (vehicle) {
          result.vehicle = String(vehicle.id ?? '');
          result.module = '';
        } else {
          const found = findModule(key, result.vehicle);
          if (found) {
            result.vehicle = String(found.vehicle.id ?? '');
            result.module = String(found.module.id ?? '');
          } else if (GROUPS.includes(key)) {
            result.category = key;
          }
        }
      }
      continue;
    }
    if (token.startsWith('!')) {
      const key = token.slice(1);
      if (PRIORITIES.includes(key)) result.priority = key;
      continue;
    }
    if (token.startsWith('/')) {
      const key = normText(token.slice(1));
      const gran = QUICK_GRAN_TOKENS[key];
      if (gran) result.granularity = gran;
      continue;
    }
    if (BARE_GRAN_TOKENS.has(token)) {
      result.granularity = QUICK_GRAN_TOKENS[token];
      continue;
    }
    const due = dateTokenToISO(token, today);
    if (due) {
      result.due = due;
      continue;
    }
    titleParts.push(token);
  }

  result.assignees = [...assigneeSet];
  result.title = titleParts.join(' ').trim();
  return result;
}

/**
 * 乐观 toggle：勾选完成 → status: '已完成', progress: 100；
 * 取消完成 → status: '进行中', progress: 0（纯函数，导出供测试）。
 */
export function optimisticToggle(task, doneBy = '', now = new Date().toISOString()) {
  if (!task || typeof task !== 'object') return null;
  const nextDone = !isDone(task);
  return {
    ...task,
    status: nextDone ? '已完成' : '进行中',
    progress: nextDone ? 100 : 0,
    updatedAt: now,
  };
}

/* --------------------------------------------------------------------------
   Option builders
   -------------------------------------------------------------------------- */

function assigneeFilterOptionsHTML(members) {
  const list = sortedMembers(members);
  return `<option value="all">全部负责人</option><option value="none">未指派</option>${list.map((member) => `<option value="${escapeHTML(String(member.id ?? ''))}">${escapeHTML(member.name || '未命名成员')}</option>`).join('')}`;
}

function granularityOptionsHTML(selected) {
  return GRANULARITIES.map((item) => `<option value="${item.value}"${item.value === selected ? ' selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
}

function categoryOptionsHTML(selected) {
  const values = [...GROUPS];
  if (selected && !values.includes(selected)) values.push(selected);
  return `<option value="">未分组</option>${values.map((value) => `<option value="${escapeHTML(value)}"${value === selected ? ' selected' : ''}>${escapeHTML(value)}</option>`).join('')}`;
}

function priorityOptionsHTML(selected) {
  return `<option value="">未设置</option>${PRIORITIES.map((value) => `<option value="${escapeHTML(value)}"${value === selected ? ' selected' : ''}>${escapeHTML(value)}</option>`).join('')}`;
}

function vehicleOptionsHTML(vehicles, selectedId, legacy = '') {
  const options = ['<option value="">不关联车辆</option>'];
  if (legacy && !vehicles.some((vehicle) => String(vehicle.id) === legacy)) {
    options.push(`<option value="${escapeHTML(legacy)}"${selectedId === legacy ? ' selected' : ''}>${escapeHTML(legacy)}（未匹配车辆）</option>`);
  }
  for (const vehicle of vehicles) {
    const value = String(vehicle.id ?? '');
    const label = `${vehicle.name || '未命名车辆'}${vehicle.code ? `（${vehicle.code}）` : ''}`;
    options.push(`<option value="${escapeHTML(value)}"${value === selectedId ? ' selected' : ''}>${escapeHTML(label)}</option>`);
  }
  return options.join('');
}

function moduleOptionsHTML(vehicle, selectedId = '', legacy = '') {
  if (!vehicle) return '<option value="">请先选择车辆</option>';
  const modules = (Array.isArray(vehicle.modules) ? vehicle.modules : []).filter((mod) => mod && typeof mod === 'object');
  const options = ['<option value="">不指定模块</option>'];
  if (legacy && !modules.some((mod) => String(mod.id) === legacy)) {
    options.push(`<option value="${escapeHTML(legacy)}"${selectedId === legacy ? ' selected' : ''}>${escapeHTML(legacy)}（未匹配模块）</option>`);
  }
  for (const mod of modules) {
    const value = String(mod.id ?? '');
    options.push(`<option value="${escapeHTML(value)}"${value === selectedId ? ' selected' : ''}>${escapeHTML(mod.name || '未命名模块')}</option>`);
  }
  return options.join('');
}

/* --------------------------------------------------------------------------
   HTML builders · stats / quick bar / task row
   -------------------------------------------------------------------------- */

function statsBarHTML(stats) {
  const attnTone = stats.overdue > 0 ? 'danger' : (stats.dueToday > 0 ? 'warning' : 'neutral');
  const attnTitle = `今日到期 ${stats.dueToday} · 逾期 ${stats.overdue}`;
  const granTitle = `日 ${stats.byGran.day} · 周 ${stats.byGran.week} · 月 ${stats.byGran.month} · 赛季 ${stats.byGran.season}`;
  return `<div class="tl-stats-pills">
    <span class="tl-pill tl-pill-todo">未完成 <b>${stats.todo}</b></span>
    <span class="tl-stats-sep" aria-hidden="true">·</span>
    <span class="tl-pill tl-pill-done">已完成 <b>${stats.done}</b></span>
    <span class="tl-stats-sep" aria-hidden="true">·</span>
    <span class="tl-pill tl-pill-rate">完成率 <b>${stats.rate}%</b></span>
    <span class="tl-stats-sep" aria-hidden="true">·</span>
    <span class="tl-pill tl-pill-attn tone-${attnTone}" title="${escapeHTML(attnTitle)}">今日/逾期 <b>${stats.attention}</b></span>
    <span class="tl-stats-sep" aria-hidden="true">·</span>
    <span class="tl-pill tl-pill-total" title="${escapeHTML(granTitle)}">共 <b>${stats.total}</b> 项</span>
  </div>
  <div class="tl-stats-bar" title="完成率 ${stats.rate}%">${progressHTML(stats.rate, { tone: 'success', size: 'thin', label: '任务完成率' })}</div>`;
}

function quickPreviewHTML(S, raw) {
  const source = String(raw ?? '').trim();
  if (!source) return '';
  const parsed = parseQuickInput(source, { members: S.members, vehicles: S.vehicles, today: todayISO() });
  const chips = [];
  if (parsed.title) chips.push(`<span class="tl-qp-chip tl-qp-title">${escapeHTML(truncate(parsed.title, 28))}</span>`);
  else chips.push(`<span class="tl-qp-chip tl-qp-warn">${icon('alert', 11)}缺少标题</span>`);
  if (parsed.assignees.length) {
    const names = parsed.assignees
      .map((id) => S.members.find((member) => String(member.id) === String(id))?.name || id)
      .map((name) => `@${name}`)
      .join(' ');
    chips.push(`<span class="tl-qp-chip">${escapeHTML(names)}</span>`);
  }
  if (parsed.vehicle) {
    const vehicle = S.vehicles.find((item) => String(item.id) === String(parsed.vehicle));
    const mod = vehicle && Array.isArray(vehicle.modules)
      ? vehicle.modules.find((item) => String(item.id) === String(parsed.module))
      : null;
    const label = `${vehicle?.name || '车辆'}${mod ? ` / ${mod.name || '模块'}` : ''}`;
    chips.push(`<span class="tl-qp-chip tl-qp-veh">${icon('car', 11)}${escapeHTML(label)}</span>`);
  }
  if (parsed.category) chips.push(`<span class="tl-qp-chip">#${escapeHTML(parsed.category)}</span>`);
  if (parsed.priority) chips.push(`<span class="tl-qp-chip">!${escapeHTML(parsed.priority)}</span>`);
  if (parsed.granularity && GRAN_MAP[parsed.granularity]) {
    chips.push(`<span class="tl-qp-chip">/${escapeHTML(GRAN_MAP[parsed.granularity].label)}</span>`);
  }
  if (parsed.due) chips.push(`<span class="tl-qp-chip">${icon('calendar', 11)}${escapeHTML(fmtDate(parsed.due))}</span>`);
  return `<span class="tl-qp-lead">将添加</span>${chips.join('')}`;
}

function avatarStackHTML(resolved) {
  if (!resolved.length) {
    return '<span class="tl-unassigned" title="未指派负责人">未指派</span>';
  }
  const shown = resolved.slice(0, 2);
  const rest = resolved.length - shown.length;
  const names = resolved.map((member) => member.name || '未命名成员');
  const stack = `<span class="avatar-overlap tl-avatar-stack">${shown.map((member) => avatarHTML(member.name || '成员', {
    size: 'sm',
    title: [member.name || '成员', member.role].filter(Boolean).join(' · '),
  })).join('')}${rest > 0 ? `<span class="avatar sm avatar-more" title="${escapeHTML(names.slice(2).join('、'))}">+${rest}</span>` : ''}</span>`;
  return `<span class="tl-assignees" title="负责人：${escapeHTML(names.join('、'))}">${stack}</span>`;
}

function taskRowHTML(S, task, today, opts = {}) {
  const done = isDone(task);
  const due = dueMeta(task, today);
  const resolved = resolvedAssignees(S, task);
  const vehicle = findVehicleForTask(S, task);
  const mod = findModuleForTask(vehicle, task);
  const id = escapeHTML(String(task.id ?? ''));
  const title = String(task.title || '未命名任务');
  const titleEsc = escapeHTML(title);
  const readOnly = Boolean(S.readOnly);

  const tags = [];
  if (!done) {
    const meta = statusMeta(task);
    tags.push(`<span class="tl-tag tl-status tone-${meta.tone}" title="当前状态：${escapeHTML(meta.label)}">${escapeHTML(meta.label)}</span>`);
  }
  if (opts.showGran) {
    const gran = GRAN_MAP[granOf(task, today)];
    tags.push(`<span class="tl-tag tl-gran tone-${gran.value}" title="时间颗粒度：${escapeHTML(gran.label)}">${icon(gran.icon, 10)}<span>${escapeHTML(gran.label)}</span></span>`);
  }
  if (task.priority) {
    const prio = String(task.priority);
    tags.push(`<span class="tl-tag tl-prio ${PRIORITY_TONE[prio] || 'neutral'}" title="优先级：${escapeHTML(prio)}">${escapeHTML(prio)}</span>`);
  }
  if (task.category) {
    tags.push(`<span class="tl-tag tl-tag-cat" title="组别：${escapeHTML(String(task.category))}">${escapeHTML(String(task.category))}</span>`);
  }
  const vehicleText = vehicle ? (vehicle.name || '未命名车辆') : taskVehicleId(task);
  if (vehicleText && !opts.hideVehicle) {
    tags.push(`<span class="tl-tag tl-tag-vehicle" title="关联车辆">${icon('car', 10)}<span>${escapeHTML(vehicleText)}</span></span>`);
  }
  const moduleText = mod ? (mod.name || '未命名模块') : taskModuleId(task);
  if (moduleText) {
    tags.push(`<span class="tl-tag tl-tag-module" title="所属模块">${icon('layers', 10)}<span>${escapeHTML(moduleText)}</span></span>`);
  }
  if (Array.isArray(task.tags)) {
    for (const rawTag of task.tags.slice(0, 2)) {
      const tag = String(rawTag ?? '').trim();
      if (tag) tags.push(`<span class="tl-tag tl-tag-extra" title="标签">#${escapeHTML(tag)}</span>`);
    }
  }
  const tagsHTML = tags.length ? `<span class="tl-task-tags">${tags.join('')}</span>` : '';

  const dueHTML = due.tone !== 'none'
    ? `<span class="tl-due tone-${due.tone}" title="${escapeHTML(due.title)}">${icon(due.icon, 10)}<span>${escapeHTML(due.text)}</span></span>`
    : '';
  const assigneeHTML = opts.hideAssignees ? '' : avatarStackHTML(resolved);
  const metaHTML = (dueHTML || assigneeHTML)
    ? `<span class="tl-task-meta">${dueHTML}${assigneeHTML}</span>`
    : '';
  const roAttr = readOnly ? ' disabled' : '';
  const toggleTitle = readOnly ? '只读视图不可修改' : (done ? '标记为未完成' : '标记为完成');
  const editTitle = readOnly ? '只读视图不可修改' : '编辑任务';
  const deleteTitle = readOnly ? '只读视图不可修改' : '删除任务';

  return `<article class="tl-task${done ? ' is-done' : ''}${due.overdue && !done ? ' is-overdue' : ''}" data-task-id="${id}">
    <button type="button" class="tl-check${done ? ' is-done' : ''}" role="checkbox" aria-checked="${done}" data-action="toggle-task" data-id="${id}" title="${toggleTitle}" aria-label="${done ? '标记为未完成' : '标记为已完成'}：${titleEsc}"${roAttr}>
      <span class="tl-check-box">${done ? icon('check', 12) : ''}</span>
    </button>
    <div class="tl-task-main">
      <button type="button" class="tl-task-title${done ? ' is-done' : ''}" data-action="edit-task" data-id="${id}" title="${titleEsc} · ${editTitle}"${roAttr}>${titleEsc}</button>
      ${tagsHTML}
      ${metaHTML}
    </div>
    <div class="tl-task-actions">
      <button type="button" class="icon-btn sm tl-task-act" data-action="edit-task" data-id="${id}" title="${editTitle}" aria-label="编辑任务：${titleEsc}"${roAttr}>${icon('edit', 14)}</button>
      <button type="button" class="icon-btn sm tl-task-act tl-act-danger" data-action="delete-task" data-id="${id}" title="${deleteTitle}" aria-label="删除任务：${titleEsc}"${roAttr}>${icon('trash', 14)}</button>
    </div>
  </article>`;
}

function forceExpandDone() {
  return ui.status === 'done' || Boolean(ui.q.trim());
}

function doneSectionHTML(key, rowsHTML, count) {
  if (!count) return '';
  if (forceExpandDone()) {
    return `<div class="tl-done">
      <div class="tl-done-head is-static">${icon('checkCircle', 12)}<span>已完成 ${count} 项</span></div>
      <div class="tl-done-list">${rowsHTML}</div>
    </div>`;
  }
  const expanded = expandedDone.has(key);
  return `<div class="tl-done${expanded ? ' is-open' : ''}">
    <button type="button" class="tl-done-head" data-action="toggle-done" data-collapse-key="${escapeHTML(key)}" aria-expanded="${expanded}" title="${expanded ? '折叠已完成任务' : '展开已完成任务'}">${icon(expanded ? 'chevronDown' : 'chevronRight', 12)}<span>已完成 ${count} 项</span><span class="tl-done-hint">${expanded ? '收起' : '展开'}</span></button>
    ${expanded ? `<div class="tl-done-list">${rowsHTML}</div>` : ''}
  </div>`;
}

/* --------------------------------------------------------------------------
   HTML builders · views (time / owner / vehicle)
   -------------------------------------------------------------------------- */

function timeGroupHTML(S, gran, items, today) {
  const todoItems = items.filter((task) => !isDone(task));
  const doneItems = items.filter(isDone);
  const total = items.length;
  const done = doneItems.length;
  const todo = todoItems.length;
  const rate = percent(done, total);
  const key = `time:${gran.value}`;
  const roAttr = S.readOnly ? ' disabled' : '';
  const todoHTML = todoItems.length
    ? `<div class="tl-task-list">${todoItems.map((task) => taskRowHTML(S, task, today)).join('')}</div>`
    : '';
  const emptyBlockHTML = total === 0
    ? `<div class="tl-group-empty">${icon('inbox', 15)}<span>暂无${escapeHTML(gran.label)}颗粒度任务</span><button type="button" class="btn sm subtle" data-action="new-task" data-granularity="${gran.value}"${roAttr}>${icon('plus', 13)}新建</button></div>`
    : '';
  const doneHTML = doneSectionHTML(key, doneItems.map((task) => taskRowHTML(S, task, today)).join(''), done);
  return `<section class="card tl-group tl-group-${gran.value}" data-block="${escapeHTML(key)}" aria-label="${escapeHTML(gran.full)}任务">
    <header class="tl-group-head">
      <div class="tl-group-head-main">
        <span class="tl-group-ico" aria-hidden="true">${icon(gran.icon, 14)}</span>
        <h2 class="tl-group-title">${escapeHTML(gran.full)}</h2>
        <span class="tl-group-counts" title="未完成 ${todo} · 已完成 ${done}"><b>${todo}</b> 未完成${done ? ` · <span class="done">${done}</span> 已完成` : ''}</span>
        <span class="tl-group-rate" title="完成率 ${rate}%">${rate}%</span>
        <button type="button" class="icon-btn sm tl-group-add" data-action="new-task" data-granularity="${gran.value}" title="在「${escapeHTML(gran.full)}」新建任务" aria-label="在「${escapeHTML(gran.full)}」新建${escapeHTML(gran.label)}任务"${roAttr}>${icon('plus', 14)}</button>
      </div>
      ${progressHTML(rate, { tone: rate >= 100 && total > 0 ? 'success' : '', size: 'thin', label: `${gran.full}完成率` })}
    </header>
    <div class="tl-group-body">${todoHTML}${emptyBlockHTML}${doneHTML}</div>
  </section>`;
}

function timeViewHTML(S, list, today) {
  const columns = GRANULARITIES.map((gran) => {
    const items = list.filter((task) => granOf(task, today) === gran.value);
    return timeGroupHTML(S, gran, items, today);
  });
  return `<div class="tl-time-grid">${columns.join('')}</div>`;
}

function ownerBlocks(S, list) {
  const members = sortedMembers(S.members);
  const blocks = [];
  if (ui.assignee === 'none') {
    blocks.push({ key: 'owner:none', member: null, items: list });
  } else if (ui.assignee !== 'all') {
    const member = members.find((item) => String(item.id) === String(ui.assignee));
    if (member) {
      blocks.push({
        key: `owner:${String(member.id)}`,
        member,
        items: list.filter((task) => assigneesOf(task).includes(String(member.id))),
      });
    } else {
      blocks.push({ key: 'owner:none', member: null, items: list.filter((task) => isUnassigned(S, task)) });
    }
  } else {
    for (const member of members) {
      blocks.push({
        key: `owner:${String(member.id)}`,
        member,
        items: list.filter((task) => assigneesOf(task).includes(String(member.id))),
      });
    }
    blocks.push({ key: 'owner:none', member: null, items: list.filter((task) => isUnassigned(S, task)) });
  }
  return blocks;
}

function ownerCardHTML(S, member, items, today) {
  const isNone = !member;
  const total = items.length;
  const todoItems = items.filter((task) => !isDone(task));
  const doneItems = items.filter(isDone);
  const done = doneItems.length;
  const rate = percent(done, total);
  const filterKey = isNone ? 'none' : String(member.id ?? '');
  const blockKey = `owner:${filterKey}`;
  const active = ui.assignee === filterKey;
  const displayName = isNone ? '未指派' : String(member.name || '未命名成员');
  const sub = isNone
    ? '暂未分配负责人'
    : ([member.role, member.group].filter(Boolean).join(' · ') || '成员');
  const avatar = isNone
    ? `<span class="tl-owner-ico" aria-hidden="true">${icon('inbox', 17)}</span>`
    : avatarHTML(displayName, { size: 'md', title: displayName });
  const title = active ? `取消筛选「${displayName}」` : `点击筛选「${displayName}」的任务`;
  const rowOpts = { hideAssignees: true, showGran: true };
  let body = '';
  if (total === 0) {
    body = `<div class="tl-card-empty">${isNone ? '暂无未指派任务' : '该成员暂无任务'}</div>`;
  } else {
    if (todoItems.length) {
      body += `<div class="tl-task-list">${todoItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join('')}</div>`;
    }
    body += doneSectionHTML(blockKey, doneItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join(''), done);
  }
  return `<section class="card tl-owner-card${active ? ' is-active' : ''}${isNone ? ' is-unassigned' : ''}" data-block="${escapeHTML(blockKey)}" data-owner="${escapeHTML(filterKey)}">
    <button type="button" class="tl-owner-head" data-action="filter-assignee" data-assignee="${escapeHTML(filterKey)}" title="${escapeHTML(title)}" aria-pressed="${active}">
      ${avatar}
      <span class="tl-owner-info">
        <span class="tl-owner-name-row"><span class="tl-owner-name">${escapeHTML(displayName)}</span>${active ? '<span class="tl-owner-active-tag">筛选中</span>' : ''}</span>
        <span class="tl-owner-sub">${escapeHTML(sub)}</span>
        ${progressHTML(rate, { tone: rate >= 100 && total > 0 ? 'success' : '', size: 'thin', label: `${displayName}完成率` })}
      </span>
      <span class="tl-owner-count" title="已完成 / 总数"><b>${done}</b><span class="tl-owner-count-sep">/</span>${total}<small>${rate}%</small></span>
    </button>
    <div class="tl-owner-body">${body}</div>
  </section>`;
}

function ownerViewHTML(S, list, today) {
  const members = sortedMembers(S.members);
  const blocks = ownerBlocks(S, list);
  const parts = [];
  if (ui.assignee === 'all' && !members.length) parts.push(membersNoticeHTML(S));
  for (const block of blocks) parts.push(ownerCardHTML(S, block.member, block.items, today));
  return `<div class="tl-owner-grid">${parts.join('')}</div>`;
}

function vehicleBuckets(S, list) {
  const buckets = new Map(S.vehicles.map((vehicle) => [String(vehicle.id), []]));
  const unlinked = [];
  for (const task of list) {
    const vehicle = findVehicleForTask(S, task);
    if (vehicle && buckets.has(String(vehicle.id))) buckets.get(String(vehicle.id)).push(task);
    else unlinked.push(task);
  }
  return { buckets, unlinked };
}

function moduleSectionHTML(S, key, label, tasks, today, opts = {}) {
  const total = tasks.length;
  const todoItems = tasks.filter((task) => !isDone(task));
  const doneItems = tasks.filter(isDone);
  const done = doneItems.length;
  const rate = percent(done, total);
  const rowOpts = { hideVehicle: true, hideAssignees: false, showGran: true };
  const body = total === 0
    ? `<div class="tl-card-empty tl-card-empty-sm">${escapeHTML(opts.emptyText || '暂无任务')}</div>`
    : `${todoItems.length ? `<div class="tl-task-list">${todoItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join('')}</div>` : ''}${doneSectionHTML(key, doneItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join(''), done)}`;
  return `<section class="tl-mod${opts.loose ? ' tl-mod-loose' : ''}" aria-label="${escapeHTML(opts.ariaLabel || label)}">
    <div class="tl-mod-head">
      <span class="tl-mod-name">${icon(opts.iconName || 'layers', 12)}<span>${escapeHTML(label)}</span></span>
      <span class="tl-mod-meta"><b>${done}</b>/${total} · ${rate}%</span>
      <span class="tl-mod-bar">${progressHTML(rate, { tone: rate >= 100 && total > 0 ? 'success' : '', size: 'thin', label: `${label}模块进度` })}</span>
    </div>
    <div class="tl-mod-body">${body}</div>
  </section>`;
}

function vehicleCardHTML(S, vehicle, items, today) {
  const total = items.length;
  const done = items.filter(isDone).length;
  const rate = percent(done, total);
  const name = vehicle.name || '未命名车辆';
  const vehicleId = String(vehicle.id ?? '');
  const modules = (Array.isArray(vehicle.modules) ? vehicle.modules : []).filter((mod) => mod && typeof mod === 'object');
  const head = `<header class="tl-veh-head">
    <span class="tl-veh-ico" aria-hidden="true">${icon('car', 17)}</span>
    <div class="tl-veh-title-wrap">
      <div class="tl-veh-title-row">
        <h2 class="tl-veh-name">${escapeHTML(name)}</h2>
        ${vehicle.code ? `<span class="tl-veh-code">${escapeHTML(vehicle.code)}</span>` : ''}
        ${vehicle.type ? `<span class="tl-tag tl-tag-type">${escapeHTML(vehicle.type)}</span>` : ''}
      </div>
      <div class="tl-veh-stats"><span>整车进度</span><b>${done}/${total}</b><span class="tl-veh-rate">${rate}%</span></div>
      ${progressHTML(rate, { tone: rate >= 100 && total > 0 ? 'success' : '', size: 'thin', label: `${name}整车进度` })}
    </div>
  </header>`;

  let body = '';
  if (modules.length) {
    const buckets = new Map(modules.map((mod) => [String(mod.id), []]));
    const loose = [];
    for (const task of items) {
      const key = taskModuleId(task);
      const mod = key
        ? modules.find((item) => String(item.id) === key || String(item.name ?? '') === key)
        : null;
      if (mod) buckets.get(String(mod.id)).push(task);
      else loose.push(task);
    }
    const blocks = modules.map((mod) => {
      const modId = String(mod.id ?? '');
      const mItems = buckets.get(modId) || [];
      const mName = mod.name || '未命名模块';
      return moduleSectionHTML(S, `veh:${vehicleId}:mod:${modId}`, mName, mItems, today, { ariaLabel: `模块：${mName}` });
    }).join('');
    const looseHTML = loose.length
      ? moduleSectionHTML(S, `veh:${vehicleId}:loose`, '未归模块', loose, today, {
        loose: true, iconName: 'inbox', ariaLabel: '未归模块任务',
      })
      : '';
    body = `<div class="tl-veh-mods">${blocks}${looseHTML}</div>`;
  } else {
    const todoItems = items.filter((task) => !isDone(task));
    const doneItems = items.filter(isDone);
    const rowOpts = { hideVehicle: true, showGran: true };
    const flat = total === 0
      ? '<div class="tl-card-empty">暂无关联任务</div>'
      : `${todoItems.length ? `<div class="tl-task-list">${todoItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join('')}</div>` : ''}${doneSectionHTML(`veh:${vehicleId}:flat`, doneItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join(''), doneItems.length)}`;
    body = `<div class="tl-veh-flat">${flat}</div>`;
  }
  return `<section class="card tl-veh-card" data-block="vehicle:${escapeHTML(vehicleId)}" data-vehicle="${escapeHTML(vehicleId)}">
    ${head}
    <div class="tl-veh-body">${body}</div>
  </section>`;
}

function unlinkedCardHTML(S, items, today) {
  const total = items.length;
  const todoItems = items.filter((task) => !isDone(task));
  const doneItems = items.filter(isDone);
  const done = doneItems.length;
  const rate = percent(done, total);
  const rowOpts = { hideVehicle: true, showGran: true };
  const body = `${todoItems.length ? `<div class="tl-task-list">${todoItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join('')}</div>` : ''}${doneSectionHTML('veh:unlinked:flat', doneItems.map((task) => taskRowHTML(S, task, today, rowOpts)).join(''), done)}`;
  return `<section class="card tl-veh-card tl-veh-unlinked" data-block="vehicle:unlinked" data-vehicle="">
    <header class="tl-veh-head">
      <span class="tl-veh-ico tl-veh-ico-none" aria-hidden="true">${icon('inbox', 17)}</span>
      <div class="tl-veh-title-wrap">
        <div class="tl-veh-title-row"><h2 class="tl-veh-name">未关联车辆</h2><span class="tl-tag">公共任务</span></div>
        <div class="tl-veh-stats"><span>完成进度</span><b>${done}/${total}</b><span class="tl-veh-rate">${rate}%</span></div>
        ${progressHTML(rate, { tone: rate >= 100 && total > 0 ? 'success' : '', size: 'thin', label: '未关联车辆任务进度' })}
      </div>
    </header>
    <div class="tl-veh-body"><div class="tl-veh-flat">${body}</div></div>
  </section>`;
}

function vehicleViewHTML(S, list, today) {
  const { buckets, unlinked } = vehicleBuckets(S, list);
  const parts = [];
  if (!S.vehicles.length) parts.push(vehiclesNoticeHTML(S));
  for (const vehicle of S.vehicles) {
    parts.push(vehicleCardHTML(S, vehicle, buckets.get(String(vehicle.id)) || [], today));
  }
  if (unlinked.length) parts.push(unlinkedCardHTML(S, unlinked, today));
  return `<div class="tl-veh-grid">${parts.join('')}</div>`;
}

/* --------------------------------------------------------------------------
   HTML builders · notices / onboarding / empty states
   -------------------------------------------------------------------------- */

function membersNoticeHTML(S) {
  return `<div class="card tl-notice-card">
    <span class="tl-notice-ico" aria-hidden="true">${icon('users', 17)}</span>
    <div class="tl-notice-main"><b>还没有成员数据</b><span>可以先前往「队员进度」添加队员，再为任务分配负责人；当前仍可在「未指派」中管理任务。</span></div>
    <a class="btn sm subtle" href="#/members">前往队员进度</a>
  </div>`;
}

function vehiclesNoticeHTML(S) {
  return `<div class="card tl-notice-card">
    <span class="tl-notice-ico" aria-hidden="true">${icon('car', 17)}</span>
    <div class="tl-notice-main"><b>还没有车辆数据</b><span>先在「车辆与 3D」中创建车辆，之后为任务关联车辆与模块；这里会自动按整车 / 模块汇总任务进度。</span></div>
    <a class="btn sm subtle" href="#/vehicles">前往车辆与 3D</a>
  </div>`;
}

function onboardingHTML(S) {
  const legacyBtn = S.legacy.length
    ? `<button type="button" class="btn subtle" data-action="open-legacy">${icon('upload', 15)}<span>迁入旧本地任务（${S.legacy.length}）</span></button>`
    : '';
  const roAttr = S.readOnly ? ' disabled' : '';
  return `<div class="card tl-onboard">
    <div class="tl-onboard-art" aria-hidden="true">${icon('kanban', 24)}</div>
    <h2 class="tl-onboard-title">还没有任务</h2>
    <p class="tl-onboard-text">任务统一保存在本地 SQLite 数据源，并会实时同步到进度跟踪、队员进度与对外大屏。可以在上方快捷输入栏直接输入任务（如 <code>@陈昊 #机械 !高 /周 明天 完成云台自检</code>），或新建任务。</p>
    <div class="tl-onboard-actions">
      <button type="button" class="btn primary" data-action="new-task"${roAttr}>${icon('plus', 15)}<span>新建任务</span></button>
      ${legacyBtn}
    </div>
  </div>`;
}

function errorStateHTML(S) {
  return `<div class="card tl-onboard">
    <div class="tl-onboard-art is-danger" aria-hidden="true">${icon('alert', 24)}</div>
    <h2 class="tl-onboard-title">读取任务失败</h2>
    <p class="tl-onboard-text">${escapeHTML(S.loadError || '无法读取任务数据，请稍后重试。')}</p>
    <div class="tl-onboard-actions">
      <button type="button" class="btn primary" data-action="refresh">${icon('refresh', 15)}<span>重新加载</span></button>
      <button type="button" class="btn subtle" data-action="new-task"${S.readOnly ? ' disabled' : ''}>${icon('plus', 15)}<span>新建任务</span></button>
    </div>
  </div>`;
}

function errorNoticeHTML(S) {
  return `<div class="notice tl-error-notice" role="status">${icon('alert', 15)}<div><span>读取任务失败：${escapeHTML(S.loadError || '未知错误')}，当前显示的是上次读取的数据。</span><button type="button" class="btn sm subtle" data-action="refresh">${icon('refresh', 13)}重试</button></div></div>`;
}

function filteredEmptyHTML() {
  const action = `<div class="tl-empty-actions"><button type="button" class="btn subtle" data-action="clear-filters">${icon('refresh', 14)}清除筛选</button><button type="button" class="btn primary" data-action="new-task">${icon('plus', 14)}新建任务</button></div>`;
  return `<div class="card tl-empty-card">${emptyHTML({
    iconName: 'filter',
    title: '当前筛选下没有任务',
    text: '试试调整状态、颗粒度、负责人或搜索关键词；也可以直接新建一个任务。',
    action,
  })}</div>`;
}

/* --------------------------------------------------------------------------
   HTML builders · page shell & task form
   -------------------------------------------------------------------------- */

function shellHTML(S) {
  const sig = escapeHTML(memberSignature(S.members));
  const roAttr = S.readOnly ? ' disabled' : '';
  const legacyCount = S.legacy.length;
  const quickHint = `<span class="tl-quick-hint-label">快捷语法</span>
    <span class="tl-qh-item"><code>@陈昊</code>负责人</span>
    <span class="tl-qh-item"><code>#机械</code>组别/车辆/模块</span>
    <span class="tl-qh-item"><code>!高</code>优先级</span>
    <span class="tl-qh-item"><code>/周</code>颗粒度</span>
    <span class="tl-qh-item"><code>明天</code>截止</span>`;
  return `<div class="tl-page">
    ${pageHead({
      eyebrow: 'WORKFLOW · TASKS',
      title: '任务协作',
      subtitle: '轻量飞书式任务：只有「未完成 / 完成」两种状态；按日 / 周 / 月 / 赛季颗粒度布置，多负责人协作；所有任务统一保存在本地 SQLite 数据源，并实时同步到进度跟踪、队员进度与大屏。',
      actions: `<button class="btn subtle tl-legacy-btn" type="button" data-action="open-legacy" id="tl-legacy-btn"${legacyCount ? '' : ' hidden'}>${icon('upload', 15)}<span>迁入旧本地任务（<b id="tl-legacy-count">${legacyCount}</b>）</span></button><button class="btn subtle" type="button" data-action="refresh" title="从服务端重新读取任务">${icon('refresh', 15)}<span>刷新</span></button><button class="btn primary" type="button" data-action="new-task" title="新建任务（N）"${roAttr}>${icon('plus', 15)}<span>新建任务</span></button>`,
    })}
    <div class="tl-readonly" id="tl-readonly" role="status" hidden></div>
    <div class="tl-stats" id="tl-stats"></div>
    <form class="card tl-quick" id="tl-quick-form" autocomplete="off" novalidate>
      <div class="tl-quick-row">
        <span class="tl-quick-ico" aria-hidden="true">${icon('sparkles', 16)}</span>
        <div class="tl-quick-input-wrap">
          <input class="input tl-quick-input" id="tl-quick-title" name="title" type="text" maxlength="160" placeholder="输入任务标题，可带 @负责人 #组别/车辆 !优先级 /颗粒度 日期，如：完成云台自检 @陈昊 #机械 !高 /周 明天" aria-label="快速添加任务（支持 @负责人 #组别或车辆 !优先级 /颗粒度 日期）" autocomplete="off" spellcheck="false"${roAttr}>
        </div>
        <label class="tl-quick-field" title="时间颗粒度">
          ${icon('layers', 13)}
          <select class="select tl-quick-select" id="tl-quick-granularity" name="granularity" aria-label="时间颗粒度"${roAttr}>${granularityOptionsHTML(ui.quickGran)}</select>
        </label>
        <button class="btn primary tl-quick-btn" type="submit"${roAttr}>${icon('plus', 14)}<span>添加</span></button>
      </div>
      <div class="tl-quick-foot">
        <div class="tl-quick-hint">${quickHint}</div>
        <div class="tl-quick-preview" id="tl-quick-preview"></div>
        <span class="tl-quick-keys"><kbd>N</kbd>新建 <kbd>/</kbd>聚焦 <kbd>1/2/3</kbd>视图 <kbd>Esc</kbd>清空</span>
      </div>
    </form>
    <div class="card tl-toolbar" id="tl-toolbar">
      <div class="segmented tl-view-seg" role="group" aria-label="视图切换">
        <button type="button" class="seg-btn" data-action="set-view" data-view="time" aria-pressed="false" title="按时间（快捷键 1）">${icon('calendar', 14)}<span>按时间</span></button>
        <button type="button" class="seg-btn" data-action="set-view" data-view="owner" aria-pressed="false" title="按负责人（快捷键 2）">${icon('users', 14)}<span>按负责人</span></button>
        <button type="button" class="seg-btn" data-action="set-view" data-view="vehicle" aria-pressed="false" title="按车辆（快捷键 3）">${icon('car', 14)}<span>按车辆</span></button>
      </div>
      <span class="tl-toolbar-sep" aria-hidden="true"></span>
      <div class="segmented tl-status-seg" role="group" aria-label="状态筛选">
        <button type="button" class="seg-btn" data-action="set-status" data-status="all" aria-pressed="false">全部</button>
        <button type="button" class="seg-btn" data-action="set-status" data-status="todo" aria-pressed="false">未完成</button>
        <button type="button" class="seg-btn" data-action="set-status" data-status="done" aria-pressed="false">已完成</button>
      </div>
      <label class="tl-filter" title="按颗粒度筛选">
        ${icon('layers', 13)}
        <select class="select tl-filter-select" id="tl-filter-granularity" data-filter="granularity" aria-label="颗粒度筛选">
          <option value="all">全部颗粒度</option>
          ${GRANULARITIES.map((item) => `<option value="${item.value}">${escapeHTML(item.label)}</option>`).join('')}
        </select>
      </label>
      <label class="tl-filter" title="按负责人筛选">
        ${icon('users', 13)}
        <select class="select tl-filter-select tl-filter-owner" id="tl-filter-assignee" data-filter="assignee" aria-label="负责人筛选" data-sig="${sig}">${assigneeFilterOptionsHTML(S.members)}</select>
      </label>
      <button type="button" class="btn subtle sm tl-clear-filters" data-action="clear-filters" title="清除所有筛选条件" hidden>${icon('refresh', 13)}清除筛选</button>
      <div class="tl-toolbar-spacer"></div>
      <div class="search-field tl-search">
        ${icon('search', 15)}
        <input class="input" id="tl-search" type="search" maxlength="80" placeholder="搜索任务、描述、车辆、负责人…" aria-label="搜索任务" autocomplete="off" value="${escapeHTML(ui.q)}">
        <button type="button" class="tl-search-clear" data-action="clear-search" aria-label="清空搜索" title="清空搜索" hidden>${icon('close', 13)}</button>
      </div>
      <div class="tl-result" id="tl-result" aria-live="polite"></div>
    </div>
    <div class="tl-content" id="tl-content"></div>
  </div>`;
}

function taskFormHTML(S, init) {
  const members = sortedMembers(S.members);
  const vehicles = [...S.vehicles].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'));
  const selectedVehicle = findVehicleById(S, init.vehicleId);
  const assigneesHTML = members.length
    ? `<div class="multi-field tl-assignee-field">${members.map((member) => {
      const id = String(member.id ?? '');
      const title = [member.role, member.group].filter(Boolean).join(' · ') || member.name || '';
      return `<label class="multi-opt" title="${escapeHTML(title)}"><input type="checkbox" name="assignees" value="${escapeHTML(id)}"${init.selected.has(id) ? ' checked' : ''}><span>${escapeHTML(member.name || '未命名成员')}</span></label>`;
    }).join('')}</div>`
    : `<div class="tl-form-empty">${icon('users', 14)}<span>暂无可选成员，可先留空；保存后可在成员数据就绪时再分配负责人。</span></div>`;

  return `<form id="tl-task-form" class="form-grid tl-form" novalidate autocomplete="off">
    <div class="field full" data-field="title">
      <label class="field-label" for="tl-f-title"><span>任务标题<span class="req">*</span></span><span class="hint">必填 · Ctrl/⌘ + Enter 保存</span></label>
      <input class="input" id="tl-f-title" name="title" type="text" maxlength="120" placeholder="例如：完成步兵云台装配自检" value="${escapeHTML(init.title)}" autofocus>
      <div class="field-error" data-error>请输入任务标题</div>
    </div>
    <div class="field">
      <label class="field-label" for="tl-f-granularity"><span>时间颗粒度</span></label>
      <select class="select" id="tl-f-granularity" name="granularity">${granularityOptionsHTML(init.granularity)}</select>
    </div>
    <div class="field">
      <label class="field-label" for="tl-f-due"><span>截止日期</span></label>
      <input class="input" id="tl-f-due" name="due" type="date" value="${escapeHTML(init.due)}">
    </div>
    <div class="field">
      <label class="field-label" for="tl-f-priority"><span>优先级</span></label>
      <select class="select" id="tl-f-priority" name="priority">${priorityOptionsHTML(init.priority)}</select>
    </div>
    <div class="field">
      <label class="field-label" for="tl-f-category"><span>组别</span></label>
      <select class="select" id="tl-f-category" name="category">${categoryOptionsHTML(init.category)}</select>
    </div>
    <div class="field full">
      <div class="field-label"><span>负责人</span><span class="hint">可多选${members.length ? '' : '（暂无成员数据，可留空）'}</span></div>
      ${assigneesHTML}
    </div>
    <div class="field tl-col-2">
      <label class="field-label" for="tl-f-vehicle"><span>关联车辆</span><span class="hint">可选</span></label>
      <select class="select" id="tl-f-vehicle" name="vehicle">${vehicleOptionsHTML(vehicles, init.vehicleId, init.legacyVehicle)}</select>
    </div>
    <div class="field tl-col-2">
      <label class="field-label" for="tl-f-module"><span>所属模块</span><span class="hint">随车辆联动</span></label>
      <select class="select" id="tl-f-module" name="module"${selectedVehicle ? '' : ' disabled'}>${moduleOptionsHTML(selectedVehicle, init.moduleId, init.legacyModule)}</select>
    </div>
    <div class="field full">
      <label class="field-label" for="tl-f-desc"><span>描述 / 备注</span><span class="hint">支持 Markdown，可留空</span></label>
      <textarea class="textarea tl-desc" id="tl-f-desc" name="description" rows="3" maxlength="4000" placeholder="补充任务目标、验收标准、注意事项…（保存到 SQLite 任务记录）">${escapeHTML(init.description)}</textarea>
    </div>
  </form>`;
}

/* ==========================================================================
   Page render
   ========================================================================== */

export async function render(root, ctx) {
  const S = {
    tasks: [],
    members: [],
    vehicles: [],
    legacy: [],
    readOnly: false,
    loadError: '',
    disposed: false,
    refreshing: false,
    quickBusy: false,
    composing: false,
    modalOpen: false,
    pendingSync: false,
    internalWrite: 0,
    searchTimer: 0,
    busy: new Set(),
    deleting: new Set(),
    migratingLegacy: false,
    unsubscribe: null,
  };
  const controller = new AbortController();
  const listenOpts = { signal: controller.signal };

  /* ---------------- SQLite state sync ---------------- */

  function readOnlyReason() {
    if (ctx?.state?.viewingArchive) {
      return `正在查看归档赛季「${ctx.state.viewSeasonName || '历史赛季'}」，任务视图为只读`;
    }
    if (ctx?.state?.user?.role === 'viewer') return '当前账号为只读成员，不能修改任务';
    return '';
  }

  function syncFromState() {
    const state = ctx?.state || {};
    const data = state.data || {};
    S.tasks = normalizeList(data.tasks).map((task) => ({ ...task }));
    S.members = normalizeList(data.members);
    S.vehicles = normalizeList(data.vehicles);
    S.readOnly = Boolean(state.viewingArchive) || state.user?.role === 'viewer';
    S.loadError = '';
  }

  /** 扫描浏览器 Vault 中仍残留的旧 type === 'task' 文件（只读检测，不删任何文件）。 */
  async function scanLegacyVault() {
    if (S.disposed) return;
    let files = [];
    try {
      await initVault();
      if (S.disposed) return;
      files = listFiles();
    } catch (_) {
      S.legacy = [];
      if (!S.disposed) syncToolbar();
      return;
    }
    const legacy = [];
    for (const entry of Array.isArray(files) ? files : []) {
      if (!entry || !/\.md$/i.test(String(entry.path || ''))) continue;
      const type = String(entry.data?.type || '').toLowerCase();
      const isTaskFile = String(entry.path || '').startsWith('tasks/') || type === 'task';
      if (!isTaskFile) continue;
      try {
        const parsed = parseTaskFile(entry.path, entry.content);
        legacy.push({
          path: String(entry.path),
          id: String(parsed.id || ''),
          data: parsed,
          content: String(entry.content || ''),
        });
      } catch (_) { /* 单个旧任务文件解析失败不影响其它文件 */ }
    }
    if (S.disposed) return;
    S.legacy = legacy;
    syncToolbar();
  }

  function subscribeData() {
    try {
      const unsubscribe = onData(() => {
        if (S.disposed) return;
        if (S.internalWrite > 0) return;
        if (hasOverlay() || S.modalOpen) {
          S.pendingSync = true;
          return;
        }
        S.pendingSync = false;
        syncFromState();
        sanitizeUI(S.members);
        paint({ preserveContentFocus: true });
      });
      S.unsubscribe = typeof unsubscribe === 'function' ? unsubscribe : null;
    } catch (error) {
      console.warn('订阅任务数据变更失败', error);
    }
  }

  function scrollerEl() {
    return root.closest?.('.content') || document.getElementById('content');
  }

  function hasOverlay() {
    if (S.modalOpen) return true;
    try {
      return Boolean(document.querySelector('#modal-root .modal-backdrop, .cmd-backdrop'));
    } catch (_) {
      return false;
    }
  }

  function flushDeferredSync() {
    if (S.disposed || !S.pendingSync) return;
    if (S.internalWrite > 0 || hasOverlay() || S.modalOpen) return;
    S.pendingSync = false;
    syncFromState();
    sanitizeUI(S.members);
    paint({ preserveContentFocus: true });
  }

  /* ---------------- Filtering & block lookup ---------------- */

  function filteredTasks() {
    const query = ui.q.trim().toLowerCase();
    const today = todayISO();
    const memberName = new Map(S.members.map((member) => [String(member.id), String(member.name || '').toLowerCase()]));
    return S.tasks.filter((task) => {
      if (ui.status === 'todo' && isDone(task)) return false;
      if (ui.status === 'done' && !isDone(task)) return false;
      if (ui.granularity !== 'all' && granOf(task, today) !== ui.granularity) return false;
      const ids = assigneesOf(task);
      if (ui.assignee === 'none') {
        if (!isUnassigned(S, task)) return false;
      } else if (ui.assignee !== 'all') {
        if (!ids.includes(String(ui.assignee))) return false;
      }
      if (!query) return true;
      const vehicle = findVehicleForTask(S, task);
      const mod = findModuleForTask(vehicle, task);
      const haystack = [
        task.title, task.description, task.category, task.priority, task.status, taskDue(task),
        taskModuleId(task), mod?.name, vehicle?.name, vehicle?.code, vehicle?.type,
        ...(Array.isArray(task.tags) ? task.tags : []),
        ...ids, ...ids.map((id) => memberName.get(id) || ''),
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(query);
    }).sort(compareTasks);
  }

  function contentHTML(list, today) {
    if (S.loadError && !S.tasks.length) return errorStateHTML(S);
    const notice = S.loadError ? errorNoticeHTML(S) : '';
    if (!S.tasks.length) return notice + onboardingHTML(S);
    if (!list.length) return notice + filteredEmptyHTML();
    let view = '';
    if (ui.view === 'owner') view = ownerViewHTML(S, list, today);
    else if (ui.view === 'vehicle') view = vehicleViewHTML(S, list, today);
    else view = timeViewHTML(S, list, today);
    return notice + view;
  }

  /** 当前视图下，某任务展示在哪些可独立替换的区块中。 */
  function blockKeysForTask(task) {
    if (!task || typeof task !== 'object') return [];
    if (ui.view === 'time') return [`time:${granOf(task)}`];
    if (ui.view === 'owner') {
      const members = resolvedAssignees(S, task);
      if (!members.length) return ['owner:none'];
      return members.map((member) => `owner:${String(member.id)}`);
    }
    if (ui.view === 'vehicle') {
      const vehicle = findVehicleForTask(S, task);
      return [vehicle ? `vehicle:${String(vehicle.id)}` : 'vehicle:unlinked'];
    }
    return [];
  }

  function affectedKeysForEdit(oldTask, newTask) {
    const keys = new Set();
    for (const task of [oldTask, newTask]) {
      for (const key of blockKeysForTask(task)) keys.add(key);
    }
    return [...keys];
  }

  function blockHTMLForKey(key, list, today) {
    if (!key) return '';
    if (key.startsWith('time:')) {
      if (ui.view !== 'time') return '';
      const granValue = key.slice(5);
      const gran = GRAN_MAP[granValue];
      if (!gran) return '';
      const items = list.filter((task) => granOf(task, today) === granValue);
      return timeGroupHTML(S, gran, items, today);
    }
    if (key.startsWith('owner:')) {
      if (ui.view !== 'owner') return '';
      const block = ownerBlocks(S, list).find((item) => item.key === key);
      return block ? ownerCardHTML(S, block.member, block.items, today) : '';
    }
    if (key.startsWith('vehicle:')) {
      if (ui.view !== 'vehicle') return '';
      const id = key.slice(8);
      const { buckets, unlinked } = vehicleBuckets(S, list);
      if (id === 'unlinked') return unlinked.length ? unlinkedCardHTML(S, unlinked, today) : '';
      const vehicle = S.vehicles.find((item) => String(item.id) === id);
      if (!vehicle) return '';
      return vehicleCardHTML(S, vehicle, buckets.get(id) || [], today);
    }
    return '';
  }

  function findBlockEl(contentEl, key) {
    for (const node of contentEl.querySelectorAll('[data-block]')) {
      if (node.dataset.block === key) return node;
    }
    return null;
  }

  function paintContent() {
    if (S.disposed) return;
    const contentEl = root.querySelector('#tl-content');
    if (!contentEl) return;
    contentEl.innerHTML = contentHTML(filteredTasks(), todayISO());
  }

  /** 只替换受影响的区块（更轻量）；结构变化（空态/新块出现）时回退为内容区重绘。 */
  function refreshBlocks(keys) {
    if (S.disposed) return;
    const contentEl = root.querySelector('#tl-content');
    if (!contentEl) return;
    const list = filteredTasks();
    if (!list.length || !S.tasks.length) {
      paintContent();
      return;
    }
    if (!contentEl.querySelector('[data-block]')) {
      paintContent();
      return;
    }
    const today = todayISO();
    for (const key of new Set(keys)) {
      const el = findBlockEl(contentEl, key);
      const html = blockHTMLForKey(key, list, today);
      if (!el) {
        if (html) {
          paintContent();
          return;
        }
        continue;
      }
      if (!html) {
        el.remove();
        continue;
      }
      el.outerHTML = html;
    }
    if (!contentEl.querySelector('[data-block]')) paintContent();
  }

  function captureContentFocus() {
    const active = document.activeElement;
    if (!active || !root.contains(active)) return null;
    const contentEl = root.querySelector('#tl-content');
    if (!contentEl || !contentEl.contains(active)) return null;
    if (typeof active.closest !== 'function') return null;
    const el = active.closest('[data-action]');
    if (!el) return null;
    return {
      action: el.dataset.action || '',
      id: el.dataset.id || '',
      collapseKey: el.dataset.collapseKey || '',
      assignee: el.dataset.assignee || '',
    };
  }

  function restoreContentFocus(info) {
    if (!info) return;
    const contentEl = root.querySelector('#tl-content');
    if (!contentEl) return;
    for (const node of contentEl.querySelectorAll('[data-action]')) {
      if ((node.dataset.action || '') !== info.action) continue;
      if (info.id && (node.dataset.id || '') !== info.id) continue;
      if (info.collapseKey && (node.dataset.collapseKey || '') !== info.collapseKey) continue;
      if (info.assignee && (node.dataset.assignee || '') !== info.assignee) continue;
      try { node.focus({ preventScroll: true }); } catch (_) { try { node.focus(); } catch (__) { /* ignore */ } }
      return;
    }
  }

  /* ---------------- Painting ---------------- */

  function paintStats() {
    const el = root.querySelector('#tl-stats');
    if (!el) return;
    const today = todayISO();
    el.innerHTML = statsBarHTML(computeStats(S.tasks, today));
  }

  function paintResult() {
    const el = root.querySelector('#tl-result');
    if (!el) return;
    const list = filteredTasks();
    const filtered = hasFilters();
    el.innerHTML = `<span>共 <b>${S.tasks.length}</b> 项</span>${filtered ? `<span class="tl-result-dot">·</span><span>筛选后 <b>${list.length}</b> 项</span>` : ''}`;
  }

  function paint(opts = {}) {
    if (S.disposed) return;
    sanitizeUI(S.members);
    syncToolbar();
    paintStats();
    paintResult();
    if (!opts.preserveContentFocus) {
      paintContent();
      return;
    }
    const focusInfo = captureContentFocus();
    const scroller = scrollerEl();
    const scrollTop = scroller ? scroller.scrollTop : null;
    paintContent();
    if (scroller && scrollTop !== null) scroller.scrollTop = scrollTop;
    restoreContentFocus(focusInfo);
  }

  /** 局部更新：替换受影响区块 + 同步统计 / 结果数 / 工具栏状态，保留滚动与内容区焦点。 */
  function refreshBlocksAndMeta(keys, { preserveContentFocus = true } = {}) {
    if (S.disposed) return;
    const focusInfo = captureContentFocus();
    const scroller = scrollerEl();
    const scrollTop = scroller ? scroller.scrollTop : null;
    refreshBlocks(keys);
    syncToolbar();
    paintStats();
    paintResult();
    if (scroller && scrollTop !== null) scroller.scrollTop = scrollTop;
    if (preserveContentFocus) restoreContentFocus(focusInfo);
  }

  function paintFiltered() {
    if (S.disposed) return;
    syncToolbar();
    paintResult();
    paintContent();
  }

  function syncToolbar() {
    root.querySelectorAll('[data-action="set-view"]').forEach((btn) => {
      const active = btn.dataset.view === ui.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    root.querySelectorAll('[data-action="set-status"]').forEach((btn) => {
      const active = btn.dataset.status === ui.status;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const granSel = root.querySelector('#tl-filter-granularity');
    if (granSel) granSel.value = ui.granularity;

    const sig = memberSignature(S.members);
    const ownerSel = root.querySelector('#tl-filter-assignee');
    if (ownerSel) {
      if (ownerSel.dataset.sig !== sig) {
        ownerSel.innerHTML = assigneeFilterOptionsHTML(S.members);
        ownerSel.dataset.sig = sig;
      }
      ownerSel.value = ui.assignee;
      if (ownerSel.value !== ui.assignee) {
        ui.assignee = 'all';
        ownerSel.value = 'all';
      }
    }
    const quickGran = root.querySelector('#tl-quick-granularity');
    if (quickGran) {
      if (quickGran.value !== ui.quickGran) quickGran.value = ui.quickGran;
      quickGran.disabled = Boolean(S.readOnly);
    }

    const clearBtn = root.querySelector('.tl-clear-filters');
    if (clearBtn) clearBtn.hidden = !hasFilters();
    const clearSearch = root.querySelector('.tl-search-clear');
    if (clearSearch) clearSearch.hidden = !ui.q;
    const searchInput = root.querySelector('#tl-search');
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== ui.q) {
      searchInput.value = ui.q;
    }

    const refreshBtn = root.querySelector('[data-action="refresh"]');
    if (refreshBtn) {
      refreshBtn.classList.toggle('is-loading', Boolean(S.refreshing));
      refreshBtn.disabled = Boolean(S.refreshing);
      refreshBtn.setAttribute('aria-busy', S.refreshing ? 'true' : 'false');
    }

    const roEl = root.querySelector('#tl-readonly');
    if (roEl) {
      const reason = S.readOnly ? readOnlyReason() : '';
      roEl.hidden = !reason;
      if (reason) roEl.innerHTML = `${icon('alert', 15)}<span>${escapeHTML(reason)}，已禁用新建、编辑、勾选与删除操作。</span>`;
      else roEl.innerHTML = '';
    }

    const legacyBtn = root.querySelector('#tl-legacy-btn');
    if (legacyBtn) {
      const count = S.legacy.length;
      legacyBtn.hidden = count === 0;
      const countEl = legacyBtn.querySelector('#tl-legacy-count');
      if (countEl) countEl.textContent = String(count);
    }

    const quickInput = root.querySelector('#tl-quick-title');
    if (quickInput) quickInput.disabled = Boolean(S.readOnly);
    const quickBtn = root.querySelector('.tl-quick-btn');
    if (quickBtn) {
      quickBtn.disabled = Boolean(S.quickBusy || S.readOnly);
      quickBtn.classList.toggle('is-loading', Boolean(S.quickBusy));
      quickBtn.innerHTML = `${icon(S.quickBusy ? 'refresh' : 'plus', 14)}<span>${S.quickBusy ? '添加中…' : '添加'}</span>`;
    }
    root.querySelectorAll('[data-action="new-task"]').forEach((btn) => {
      btn.disabled = Boolean(S.readOnly);
    });
  }

  function clearFilters() {
    ui.status = 'all';
    ui.granularity = 'all';
    ui.assignee = 'all';
    ui.q = '';
    window.clearTimeout(S.searchTimer);
    S.searchTimer = 0;
    const searchInput = root.querySelector('#tl-search');
    if (searchInput) searchInput.value = '';
    paint();
  }

  /* ---------------- Event binding (delegated) ---------------- */

  function bindEvents() {
    root.addEventListener('click', onClick, listenOpts);
    root.addEventListener('change', onChange, listenOpts);
    root.addEventListener('input', onInput, listenOpts);
    root.addEventListener('keydown', onKeydown, listenOpts);
    root.addEventListener('submit', onSubmit, listenOpts);
    root.addEventListener('compositionstart', () => { S.composing = true; }, listenOpts);
    root.addEventListener('compositionend', (event) => {
      S.composing = false;
      const target = event.target;
      if (target instanceof Element && target.id === 'tl-quick-title') updateQuickPreview(target.value);
    }, listenOpts);
    document.addEventListener('keydown', onDocKeydown, listenOpts);
  }

  function setView(view) {
    if (!VIEW_VALUES.includes(view) || ui.view === view) return;
    ui.view = view;
    paint();
  }

  function setStatus(status) {
    if (!STATUS_VALUES.includes(status) || ui.status === status) return;
    ui.status = status;
    paintFiltered();
  }

  function focusQuickInput() {
    const input = root.querySelector('#tl-quick-title');
    if (!input || input.disabled) return;
    try { input.focus(); } catch (_) { /* ignore */ }
    const len = String(input.value || '').length;
    try { input.setSelectionRange(len, len); } catch (_) { /* ignore */ }
  }

  function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const el = target.closest('[data-action]');
    if (!el || !root.contains(el)) return;
    if (el.disabled) return;
    const action = el.dataset.action || '';
    if (action === 'new-task') {
      event.preventDefault();
      void openTaskModal('', { granularity: el.dataset.granularity || '', assignee: ui.assignee });
    } else if (action === 'edit-task') {
      event.preventDefault();
      void openTaskModal(el.dataset.id || '');
    } else if (action === 'delete-task') {
      event.preventDefault();
      event.stopPropagation();
      void handleDelete(el.dataset.id || '');
    } else if (action === 'toggle-task') {
      event.preventDefault();
      event.stopPropagation();
      void handleToggle(el.dataset.id || '');
    } else if (action === 'toggle-done') {
      event.preventDefault();
      const key = el.dataset.collapseKey || '';
      if (!key) return;
      if (expandedDone.has(key)) expandedDone.delete(key);
      else expandedDone.add(key);
      const blockEl = el.closest('[data-block]');
      const blockKey = blockEl?.dataset.block || '';
      if (blockKey) refreshBlocksAndMeta([blockKey]);
    } else if (action === 'filter-assignee') {
      event.preventDefault();
      const key = el.dataset.assignee || 'all';
      ui.assignee = ui.assignee === key ? 'all' : key;
      sanitizeUI(S.members);
      paint({ preserveContentFocus: true });
    } else if (action === 'refresh') {
      event.preventDefault();
      void handleRefresh();
    } else if (action === 'open-legacy') {
      event.preventDefault();
      void openLegacyModal();
    } else if (action === 'set-view') {
      setView(el.dataset.view || '');
    } else if (action === 'set-status') {
      setStatus(el.dataset.status || '');
    } else if (action === 'clear-filters') {
      event.preventDefault();
      clearFilters();
    } else if (action === 'clear-search') {
      event.preventDefault();
      ui.q = '';
      window.clearTimeout(S.searchTimer);
      S.searchTimer = 0;
      const searchInput = root.querySelector('#tl-search');
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      paintFiltered();
    }
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === 'tl-filter-granularity') {
      const value = target.value === 'all' || GRAN_MAP[target.value] ? target.value : 'all';
      if (ui.granularity === value) return;
      ui.granularity = value;
      paintFiltered();
    } else if (target.id === 'tl-filter-assignee') {
      const value = target.value;
      const next = value === 'none' || S.members.some((member) => String(member.id) === value) ? value : 'all';
      if (ui.assignee === next) return;
      ui.assignee = next;
      paintFiltered();
    } else if (target.id === 'tl-quick-granularity') {
      if (GRAN_MAP[target.value]) ui.quickGran = target.value;
    }
  }

  function onInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === 'tl-search') {
      ui.q = String(target.value || '').slice(0, 80);
      const clearBtn = root.querySelector('.tl-search-clear');
      if (clearBtn) clearBtn.hidden = !ui.q;
      window.clearTimeout(S.searchTimer);
      S.searchTimer = window.setTimeout(() => {
        S.searchTimer = 0;
        if (!S.disposed) paintFiltered();
      }, 110);
      return;
    }
    if (target.id === 'tl-quick-title') {
      if (event.isComposing) return;
      updateQuickPreview(target.value);
    }
  }

  function updateQuickPreview(raw) {
    const el = root.querySelector('#tl-quick-preview');
    if (el) el.innerHTML = quickPreviewHTML(S, raw);
  }

  function onKeydown(event) {
    if (event.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter' && event.target instanceof Element && event.target.id === 'tl-quick-title') {
        event.preventDefault();
      }
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === 'tl-search' && event.key === 'Escape') {
      event.preventDefault();
      if (ui.q) {
        ui.q = '';
        target.value = '';
        window.clearTimeout(S.searchTimer);
        S.searchTimer = 0;
        paintFiltered();
      } else {
        target.blur();
      }
      return;
    }
    if (target.id === 'tl-quick-title' && event.key === 'Escape') {
      event.preventDefault();
      if (target.value) {
        target.value = '';
        updateQuickPreview('');
      } else {
        target.blur();
      }
    }
  }

  function onDocKeydown(event) {
    if (S.disposed || event.defaultPrevented) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (hasOverlay()) return;
    if (event.repeat) return;
    const target = event.target instanceof Element ? event.target : null;
    const tag = target ? target.tagName.toLowerCase() : '';
    const editable = tag === 'input' || tag === 'textarea' || tag === 'select'
      || (target && target.isContentEditable === true);
    if (editable) return;
    const key = event.key;
    if (key === 'n' || key === 'N') {
      event.preventDefault();
      void openTaskModal('', {
        granularity: ui.granularity !== 'all' ? ui.granularity : '',
        assignee: ui.assignee,
      });
    } else if (key === '/') {
      if (S.readOnly) return;
      event.preventDefault();
      focusQuickInput();
    } else if (key === '1' || key === '2' || key === '3') {
      const view = SHORTCUT_VIEWS[key];
      if (view && ui.view !== view) {
        event.preventDefault();
        setView(view);
      }
    }
  }

  function onSubmit(event) {
    const form = event.target;
    if (!form || form.id !== 'tl-quick-form') return;
    event.preventDefault();
    if (S.composing) return;
    void handleQuickAdd();
  }

  /* ---------------- Quick add (smart parse + optimistic insert) ---------------- */

  async function handleQuickAdd() {
    if (S.quickBusy) return;
    if (S.readOnly) {
      toast(readOnlyReason() || '当前为只读视图，不能新增任务', 'warning');
      return;
    }
    const input = root.querySelector('#tl-quick-title');
    const granSel = root.querySelector('#tl-quick-granularity');
    const raw = String(input?.value || '').trim();
    if (!raw) {
      toast('请输入任务标题', 'warning');
      input?.focus();
      return;
    }
    const today = todayISO();
    const parsed = parseQuickInput(raw, { members: S.members, vehicles: S.vehicles, today });
    if (!parsed.title) {
      toast('请输入任务标题（@ # ! / 等标记之外还需要标题文字）', 'warning');
      input?.focus();
      return;
    }
    const granularity = parsed.granularity
      || (GRAN_MAP[granSel?.value] ? granSel.value : ui.quickGran);
    const assigneeIds = parsed.assignees.filter((id) => S.members.some((member) => String(member.id) === String(id)));
    const payload = {
      title: parsed.title,
      granularity,
      assigneeIds,
      ownerId: assigneeIds[0] || '',
      vehicleId: parsed.vehicle || '',
      moduleId: parsed.module || '',
      category: parsed.category || '机械',
      priority: parsed.priority || '中',
      dueDate: parsed.due || '',
      tags: [],
      description: '',
    };
    const tempId = `tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const optimistic = {
      ...payload,
      id: tempId,
      status: '待开始',
      progress: 0,
      createdAt: now,
      updatedAt: now,
    };
    S.quickBusy = true;
    syncToolbar();
    const draft = raw;
    if (input) {
      input.value = '';
      input.focus();
    }
    updateQuickPreview('');
    S.tasks.push(optimistic);
    refreshBlocksAndMeta(blockKeysForTask(optimistic));
    S.internalWrite += 1;
    try {
      const createdId = await createLinkedTask({
        title: payload.title,
        granularity: payload.granularity,
        assigneeIds: payload.assigneeIds,
        ownerId: payload.ownerId,
        vehicleId: payload.vehicleId,
        category: payload.category,
        priority: payload.priority,
        dueDate: payload.dueDate,
        tags: payload.tags,
        description: payload.description,
      });
      if (!S.disposed && payload.moduleId) {
        const created = normalizeList(ctx?.state?.data?.tasks || []).find((item) => String(item.id) === String(createdId));
        if (created) await saveRecord('tasks', createdId, { ...created, moduleId: payload.moduleId });
      }
      if (S.disposed) return;
      syncFromState();
      const created = S.tasks.find((item) => String(item.id) === String(createdId));
      const merged = created || { ...optimistic, id: String(createdId) };
      S.tasks = S.tasks.filter((item) => String(item.id) !== tempId);
      refreshBlocksAndMeta(affectedKeysForEdit(optimistic, merged));
      const shortTitle = truncate(parsed.title, 18);
      const extras = [];
      if (assigneeIds.length) {
        const names = assigneeIds
          .map((id) => S.members.find((member) => String(member.id) === String(id))?.name || id)
          .join('、');
        extras.push(`@${names}`);
      }
      toast(`已添加任务「${shortTitle}」${extras.length ? `（${extras.join(' ')}）` : ''}`, 'success');
    } catch (error) {
      if (S.disposed) return;
      syncFromState();
      if (input && !input.value) {
        input.value = draft;
        updateQuickPreview(draft);
      }
      paint({ preserveContentFocus: true });
      toast(`创建任务失败：${errorMessage(error, '未知错误')}`, 'error');
    } finally {
      S.internalWrite = Math.max(0, S.internalWrite - 1);
      S.quickBusy = false;
      if (!S.disposed) {
        syncToolbar();
        const activeInput = root.querySelector('#tl-quick-title');
        if (activeInput && !activeInput.disabled && document.activeElement !== activeInput && !hasOverlay()) activeInput.focus();
        flushDeferredSync();
      }
    }
  }

  /* ---------------- Toggle / delete / refresh (optimistic + rollback) ---------------- */

  async function handleToggle(taskId) {
    if (!taskId || S.busy.has(taskId)) return;
    if (S.readOnly) {
      toast(readOnlyReason() || '当前为只读视图，不能修改任务', 'warning');
      return;
    }
    const idx = S.tasks.findIndex((item) => String(item.id) === String(taskId));
    if (idx < 0) {
      toast('任务不存在或已被删除', 'warning');
      syncFromState();
      paint({ preserveContentFocus: true });
      return;
    }
    const prev = S.tasks[idx];
    const wasDone = isDone(prev);
    const next = optimisticToggle(prev, currentUserName(ctx));
    if (!next) return;
    const keys = affectedKeysForEdit(prev, next);
    S.busy.add(taskId);
    S.internalWrite += 1;
    // 乐观：先改内存缓存并立即局部更新 DOM（勾选 / 删除线 / 移入已完成折叠区 / 统计条）
    S.tasks[idx] = next;
    refreshBlocksAndMeta(keys);
    try {
      await saveRecord('tasks', taskId, next);
      if (S.disposed) return;
      syncFromState();
      const cur = S.tasks.find((item) => String(item.id) === String(taskId)) || next;
      refreshBlocksAndMeta(affectedKeysForEdit(prev, cur));
      const shortTitle = truncate(prev.title || '未命名任务', 18);
      toast(wasDone ? `已恢复为未完成：「${shortTitle}」` : `已完成：「${shortTitle}」`, 'success');
    } catch (error) {
      if (S.disposed) return;
      const curIdx = S.tasks.findIndex((item) => String(item.id) === String(taskId));
      if (curIdx >= 0) S.tasks[curIdx] = prev;
      else S.tasks.push(prev);
      refreshBlocksAndMeta(keys);
      toast(`更新任务状态失败：${errorMessage(error, '未知错误')}`, 'error');
    } finally {
      S.busy.delete(taskId);
      S.internalWrite = Math.max(0, S.internalWrite - 1);
      flushDeferredSync();
    }
  }

  async function handleDelete(taskId) {
    if (!taskId || S.deleting.has(taskId)) return;
    if (S.readOnly) {
      toast(readOnlyReason() || '当前为只读视图，不能删除任务', 'warning');
      return;
    }
    const found = S.tasks.find((item) => String(item.id) === String(taskId));
    const shortTitle = truncate(found?.title || '未命名任务', 24);
    const ok = await confirmDialog({
      title: `删除任务「${shortTitle}」？`,
      message: '删除后，该任务会从本地 SQLite 数据源中移除，并同步从负责人 / 车辆统计、进度跟踪与对外大屏中消失。此操作无法撤销。',
      confirmText: '删除任务',
      cancelText: '取消',
      iconName: 'trash',
      danger: true,
    });
    if (!ok || S.disposed) return;
    if (S.readOnly) {
      toast(readOnlyReason() || '当前为只读视图，不能删除任务', 'warning');
      return;
    }
    const idx = S.tasks.findIndex((item) => String(item.id) === String(taskId));
    if (idx < 0) {
      toast('任务不存在或已被删除', 'warning');
      syncFromState();
      paint({ preserveContentFocus: true });
      return;
    }
    const prev = S.tasks[idx];
    const keys = blockKeysForTask(prev);
    S.deleting.add(taskId);
    S.internalWrite += 1;
    S.tasks.splice(idx, 1);
    refreshBlocksAndMeta(keys);
    try {
      await deleteRecord('tasks', taskId);
      if (S.disposed) return;
      syncFromState();
      const list = filteredTasks();
      if (!list.length || !S.tasks.length) paintContent();
      else refreshBlocksAndMeta(keys);
      toast(`已删除任务「${shortTitle}」`, 'success');
    } catch (error) {
      if (S.disposed) return;
      if (!S.tasks.some((item) => String(item.id) === String(taskId))) {
        S.tasks.splice(Math.min(idx, S.tasks.length), 0, prev);
      }
      refreshBlocksAndMeta(keys);
      toast(`删除任务失败：${errorMessage(error, '未知错误')}`, 'error');
    } finally {
      S.deleting.delete(taskId);
      S.internalWrite = Math.max(0, S.internalWrite - 1);
      flushDeferredSync();
    }
  }

  async function handleRefresh() {
    if (S.refreshing) return;
    S.refreshing = true;
    syncToolbar();
    try {
      if (typeof ctx?.refresh === 'function') await ctx.refresh('manual');
      if (S.disposed) return;
      syncFromState();
      sanitizeUI(S.members);
      S.refreshing = false;
      syncToolbar();
      paint({ preserveContentFocus: true });
      void scanLegacyVault();
      if (!S.loadError) toast('已刷新任务列表', 'success');
    } catch (error) {
      if (S.disposed) return;
      S.refreshing = false;
      syncToolbar();
      toast(`刷新失败：${errorMessage(error, '读取任务失败')}`, 'error');
    }
  }

  /* ---------------- Legacy Vault tasks: migration / backup ---------------- */

  function buildLegacyBackup(legacy) {
    const header = [
      '# RoboMonitor 旧本地任务备份',
      '',
      `- 导出时间：${new Date().toISOString()}`,
      `- 任务数量：${legacy.length}`,
      '',
      '---',
      '',
    ].join('\n');
    const parts = legacy.map((item, index) => {
      const title = String(item.data?.title || '未命名任务');
      return `<!-- ${index + 1}/${legacy.length} · ${item.path} · ${title} -->\n${item.content || ''}`;
    });
    return `${header}${parts.join('\n\n---\n\n')}\n`;
  }

  function downloadLegacyBackup() {
    if (!S.legacy.length) {
      toast('没有可备份的旧本地任务', 'info');
      return;
    }
    const stamp = todayISO().replaceAll('-', '');
    const ok = downloadText(`rm-legacy-tasks-${stamp}.md`, buildLegacyBackup(S.legacy));
    if (ok) toast(`已下载 ${S.legacy.length} 项旧任务的 Markdown 备份`, 'success');
    else toast('下载失败：当前浏览器不支持文件下载', 'error');
  }

  function legacyOwnerKey(ids, sqliteMembers, sqliteNameById) {
    return [...new Set((Array.isArray(ids) ? ids : []).map((rawId) => {
      const id = String(rawId ?? '').trim();
      if (!id) return '';
      return sqliteNameById.get(id) || id.toLowerCase();
    }).filter(Boolean))].sort().join('|');
  }

  function dedupKey(title, ownerKey) {
    return `${String(title || '未命名任务').trim().toLowerCase()}::${ownerKey}`;
  }

  async function migrateLegacyTasks(legacy, remove) {
    let vaultMembers = [];
    try {
      await initVault();
      vaultMembers = normalizeList(listVaultMembers());
    } catch (_) {
      vaultMembers = [];
    }
    syncFromState();
    const sqliteMembers = S.members.map((member) => ({
      id: String(member.id),
      name: String(member.name || '').trim(),
    }));
    const sqliteNameById = new Map();
    for (const member of S.members) {
      const id = String(member.id);
      sqliteNameById.set(id, String(member.name || '').trim().toLowerCase() || id.toLowerCase());
    }
    const vaultNameById = new Map();
    for (const member of vaultMembers) {
      vaultNameById.set(String(member.id), String(member.name || '').trim());
    }
    const resolveAssignees = (ids) => {
      const out = [];
      for (const rawId of Array.isArray(ids) ? ids : []) {
        const id = String(rawId ?? '').trim();
        if (!id) continue;
        let matched = sqliteMembers.find((member) => member.id === id);
        if (!matched) {
          const legacyName = vaultNameById.get(id) || id;
          matched = sqliteMembers.find((member) => member.name === legacyName);
        }
        out.push(matched ? matched.id : id);
      }
      return [...new Set(out)];
    };
    const resolveVehicleId = (raw) => {
      const key = String(raw ?? '').trim();
      if (!key) return '';
      const vehicle = S.vehicles.find((item) => String(item.id) === key
        || String(item.name ?? '') === key
        || String(item.code ?? '') === key);
      return vehicle ? String(vehicle.id) : key;
    };
    const resolveModuleId = (vehicleId, raw) => {
      const key = String(raw ?? '').trim();
      if (!key) return '';
      const vehicle = S.vehicles.find((item) => String(item.id) === vehicleId);
      const modules = Array.isArray(vehicle?.modules) ? vehicle.modules : [];
      const mod = modules.find((item) => item && (String(item.id) === key || String(item.name ?? '') === key));
      return mod ? String(mod.id) : key;
    };

    const existingKeys = new Set(S.tasks.map((task) => dedupKey(task.title, legacyOwnerKey(taskAssigneeIds(task), sqliteMembers, sqliteNameById))));
    let migrated = 0;
    let skipped = 0;
    const migratedPaths = [];

    for (const item of legacy) {
      const data = item.data || {};
      const title = String(data.title || '未命名任务').trim() || '未命名任务';
      const assigneeIds = resolveAssignees(data.assignees);
      const key = dedupKey(title, legacyOwnerKey(assigneeIds, sqliteMembers, sqliteNameById));
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(key);
      const vehicleId = resolveVehicleId(data.vehicle);
      const moduleId = resolveModuleId(vehicleId, data.module);
      const dueRaw = String(data.due || '').trim();
      const record = {
        title,
        category: String(data.category || '').trim() || '机械',
        vehicleId,
        moduleId,
        ownerId: assigneeIds[0] || '',
        assigneeIds,
        priority: PRIORITIES.includes(data.priority) ? data.priority : '中',
        dueDate: /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) ? dueRaw : '',
        tags: Array.isArray(data.tags) ? data.tags : [],
        description: String(data.description || ''),
        status: data.status === 'done' ? '已完成' : '待开始',
        progress: data.status === 'done' ? 100 : 0,
        source: 'vault',
        sourceId: String(data.id || item.id || item.path),
      };
      if (GRAN_MAP[data.granularity]) record.granularity = data.granularity;
      const id = uid('tsk');
      await saveRecord('tasks', id, record);
      migrated += 1;
      migratedPaths.push(item.path);
    }

    let removed = 0;
    if (remove && migratedPaths.length) {
      for (const path of migratedPaths) {
        try {
          if (await deleteFile(path)) removed += 1;
        } catch (_) { /* 单个旧文件移除失败不阻塞迁移结果 */ }
      }
    }
    return { migrated, skipped, removed };
  }

  function openLegacyModal() {
    if (S.modalOpen) return;
    if (!S.legacy.length) {
      toast('未发现旧本地任务文件', 'info');
      return;
    }
    const legacy = [...S.legacy];
    const preview = legacy.slice(0, 8).map((item) => {
      const status = item.data?.status === 'done' ? '已完成' : '未完成';
      return `<li class="tl-legacy-item"><span class="tl-legacy-title" title="${escapeHTML(item.path)}">${escapeHTML(String(item.data?.title || '未命名任务'))}</span><span class="tl-legacy-meta">${escapeHTML(status)} · ${escapeHTML(item.path)}</span></li>`;
    }).join('');
    const more = legacy.length > 8 ? `<div class="tl-legacy-more">另有 ${legacy.length - 8} 个旧任务文件…</div>` : '';
    const body = `<div class="tl-legacy-modal">
      <div class="tl-legacy-summary">检测到浏览器 Vault 中仍有 <b>${legacy.length}</b> 个旧本地任务文件。任务现在统一保存在 SQLite；迁入时会按「标题 + 负责人」去重跳过，且不会静默删除旧 Vault 文件。</div>
      <ul class="tl-legacy-list">${preview}</ul>${more}
      <label class="tl-legacy-option"><input type="checkbox" id="tl-legacy-remove"><span>迁入成功后从 Vault 移除已迁入的旧任务文件（仅移除本次成功迁入项，重复跳过项保留；建议先下载 Markdown 备份）</span></label>
      ${S.readOnly ? `<div class="tl-legacy-warn">${icon('alert', 14)}<span>${escapeHTML(readOnlyReason() || '当前为只读视图')}，暂时只能下载备份；迁入需先切回当前赛季或使用可写账号。</span></div>` : ''}
    </div>`;
    const footer = `<button type="button" class="btn subtle foot-left" data-legacy-action="backup">${icon('download', 14)}<span>下载 Markdown 备份</span></button><button type="button" class="btn subtle" data-modal-close>关闭</button><button type="button" class="btn primary" data-legacy-action="migrate"${S.readOnly ? ' disabled' : ''}>${icon('upload', 14)}<span>一键迁入 SQLite</span></button>`;

    openModal({
      title: '迁入旧本地任务',
      subtitle: `旧 Vault 文件 ${legacy.length} 个 · 按标题 + 负责人去重跳过`,
      iconName: 'upload',
      size: 'lg',
      className: 'tl-legacy-modal-wrap',
      body,
      footer,
      onClose() {
        S.modalOpen = false;
        flushDeferredSync();
      },
      onMount(el, close) {
        const backupBtn = el.querySelector('[data-legacy-action="backup"]');
        const migrateBtn = el.querySelector('[data-legacy-action="migrate"]');
        backupBtn?.addEventListener('click', () => downloadLegacyBackup());
        migrateBtn?.addEventListener('click', async () => {
          if (S.migratingLegacy || S.readOnly) {
            if (S.readOnly) toast(readOnlyReason() || '当前为只读视图，不能迁入任务', 'warning');
            return;
          }
          const remove = Boolean(el.querySelector('#tl-legacy-remove')?.checked);
          S.migratingLegacy = true;
          S.internalWrite += 1;
          if (migrateBtn) {
            migrateBtn.disabled = true;
            migrateBtn.classList.add('is-loading');
            migrateBtn.innerHTML = `${icon('refresh', 14)}<span>正在迁入…</span>`;
          }
          if (backupBtn) backupBtn.disabled = true;
          try {
            const result = await migrateLegacyTasks(legacy, remove);
            if (S.disposed) return;
            syncFromState();
            await scanLegacyVault();
            if (S.disposed) return;
            sanitizeUI(S.members);
            paint({ preserveContentFocus: true });
            try { close(); } catch (_) { /* 弹窗可能已关闭 */ }
            const parts = [];
            if (result.migrated > 0) parts.push(`已迁入 ${result.migrated} 项旧任务到 SQLite`);
            if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 项重复`);
            if (result.removed > 0) parts.push(`移除 ${result.removed} 个旧 Vault 文件`);
            const message = parts.length ? parts.join('，') : '没有可迁入的旧任务';
            toast(message, result.migrated > 0 ? 'success' : 'info');
          } catch (error) {
            if (!S.disposed) {
              toast(`迁入旧任务失败：${errorMessage(error, '未知错误')}`, 'error');
              await scanLegacyVault();
              if (!S.disposed) {
                syncFromState();
                paint({ preserveContentFocus: true });
              }
            }
          } finally {
            S.migratingLegacy = false;
            S.internalWrite = Math.max(0, S.internalWrite - 1);
            if (!S.disposed) {
              if (migrateBtn?.isConnected) {
                migrateBtn.disabled = Boolean(S.readOnly);
                migrateBtn.classList.remove('is-loading');
                migrateBtn.innerHTML = `${icon('upload', 14)}<span>一键迁入 SQLite</span>`;
              }
              if (backupBtn?.isConnected) backupBtn.disabled = false;
              flushDeferredSync();
            }
          }
        });
      },
    });
    S.modalOpen = true;
  }

  /* ---------------- Create / edit modal (compact form + optimistic save) ---------------- */

  async function openTaskModal(taskId = '', defaults = {}) {
    if (S.readOnly) {
      toast(readOnlyReason() || '当前为只读视图，不能编辑任务', 'warning');
      return;
    }
    let existing = null;
    if (taskId) {
      existing = S.tasks.find((item) => String(item.id) === String(taskId)) || null;
      if (S.disposed) return;
      if (!existing) {
        toast('任务不存在或已被删除', 'warning');
        syncFromState();
        paint({ preserveContentFocus: true });
        return;
      }
    }

    const isEdit = Boolean(existing);
    const taskKey = isEdit ? String(existing.id || taskId || '') : '';
    const members = sortedMembers(S.members);
    const initialGran = isEdit
      ? granOf(existing)
      : (GRAN_MAP[defaults.granularity] ? defaults.granularity : 'week');
    const autoDue = dueDefaultFor(initialGran);
    const rawDue = isEdit ? taskDue(existing) : '';
    const initialDue = isEdit
      ? (/^\d{4}-\d{2}-\d{2}/.test(rawDue) ? rawDue.slice(0, 10) : '')
      : (defaults.due !== undefined ? parseDateInput(defaults.due) : autoDue);
    const selected = new Set(isEdit ? resolvedAssignees(S, existing).map((member) => String(member.id)) : []);
    if (!isEdit && defaults.assignee && members.some((member) => String(member.id) === defaults.assignee)) {
      selected.add(String(defaults.assignee));
    }
    const matchedVehicle = isEdit ? findVehicleForTask(S, existing) : null;
    const rawVehicle = isEdit ? taskVehicleId(existing) : '';
    const legacyVehicle = !matchedVehicle && rawVehicle ? rawVehicle : '';
    const initialVehicleId = matchedVehicle ? String(matchedVehicle.id) : legacyVehicle;
    const matchedModule = matchedVehicle && isEdit ? findModuleForTask(matchedVehicle, existing) : null;
    const rawModule = isEdit ? taskModuleId(existing) : '';
    const legacyModule = matchedVehicle && !matchedModule && rawModule ? rawModule : '';
    const initialModuleId = matchedModule ? String(matchedModule.id) : legacyModule;
    const init = {
      title: isEdit ? String(existing.title ?? '') : '',
      granularity: initialGran,
      due: initialDue,
      selected,
      vehicleId: initialVehicleId,
      legacyVehicle,
      moduleId: initialModuleId,
      legacyModule,
      category: isEdit ? String(existing.category ?? '') : '',
      priority: isEdit ? String(existing.priority ?? '') : '中',
      description: isEdit ? String(existing.description ?? '') : '',
    };

    const footer = isEdit
      ? `<button type="button" class="btn ghost foot-left tl-modal-delete" data-modal-action="delete">${icon('trash', 14)}<span>删除任务</span></button><button type="button" class="btn subtle" data-modal-close>取消</button><button type="submit" form="tl-task-form" class="btn primary" data-modal-action="save">${icon('save', 14)}<span>保存</span></button>`
      : `<button type="button" class="btn subtle" data-modal-close>取消</button><button type="submit" form="tl-task-form" class="btn primary" data-modal-action="save">${icon('save', 14)}<span>保存</span></button>`;

    let modalGone = false;
    try {
      openModal({
        title: isEdit ? '编辑任务' : '新建任务',
        subtitle: isEdit
          ? `任务 ID：${taskKey} · 当前状态：${isDone(existing) ? '已完成' : (existing.status || '待开始')}`
          : '填写任务信息；标题必填，其余可稍后补充（Ctrl/⌘ + Enter 保存）',
        iconName: isEdit ? 'edit' : 'plus',
        size: 'lg',
        className: 'tl-task-modal',
        body: taskFormHTML(S, init),
        footer,
        onClose() {
          modalGone = true;
          S.modalOpen = false;
          flushDeferredSync();
        },
        onMount(el, close) {
          const form = el.querySelector('#tl-task-form');
          const titleInput = el.querySelector('#tl-f-title');
          const titleField = el.querySelector('[data-field="title"]');
          const granSel = el.querySelector('#tl-f-granularity');
          const dueInput = el.querySelector('#tl-f-due');
          const vehicleSel = el.querySelector('#tl-f-vehicle');
          const moduleSel = el.querySelector('#tl-f-module');
          const categorySel = el.querySelector('#tl-f-category');
          const prioritySel = el.querySelector('#tl-f-priority');
          const descInput = el.querySelector('#tl-f-desc');
          const saveBtn = el.querySelector('[data-modal-action="save"]');
          const deleteBtn = el.querySelector('[data-modal-action="delete"]');
          let lastAutoDue = autoDue;
          let saving = false;

          granSel?.addEventListener('change', () => {
            const nextGran = GRAN_MAP[granSel.value] ? granSel.value : 'week';
            const nextDefault = dueDefaultFor(nextGran);
            const current = String(dueInput?.value || '');
            if (dueInput && (!current || current === lastAutoDue)) dueInput.value = nextDefault;
            lastAutoDue = nextDefault;
          });

          vehicleSel?.addEventListener('change', () => {
            if (!moduleSel) return;
            const vehicle = findVehicleById(S, vehicleSel.value);
            const prevModule = moduleSel.value;
            moduleSel.innerHTML = moduleOptionsHTML(vehicle);
            moduleSel.disabled = !vehicle;
            if (prevModule && [...moduleSel.options].some((opt) => opt.value === prevModule)) {
              moduleSel.value = prevModule;
            } else {
              moduleSel.value = '';
            }
          });

          titleInput?.addEventListener('input', () => {
            titleField?.classList.remove('invalid');
          });

          titleInput?.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (!saving) void submit();
          });

          el.addEventListener('keydown', (event) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              if (!saving) void submit();
            }
          });

          form?.addEventListener('submit', (event) => {
            event.preventDefault();
            void submit();
          });

          deleteBtn?.addEventListener('click', () => {
            if (!isEdit || saving) return;
            void handleDelete(taskKey);
          });

          function setSaving(busy) {
            if (saveBtn) {
              saveBtn.disabled = busy;
              saveBtn.classList.toggle('is-loading', busy);
              saveBtn.innerHTML = `${icon(busy ? 'refresh' : 'save', 14)}<span>${busy ? '保存中…' : '保存'}</span>`;
            }
            if (deleteBtn) deleteBtn.disabled = busy;
            el.querySelectorAll('[data-modal-close]').forEach((btn) => { btn.disabled = busy; });
          }

          async function submit() {
            if (saving) return;
            if (S.readOnly) {
              toast(readOnlyReason() || '当前为只读视图，不能保存任务', 'warning');
              return;
            }
            const title = String(titleInput?.value || '').trim();
            if (!title) {
              titleField?.classList.add('invalid');
              toast('请输入任务标题', 'warning');
              titleInput?.focus();
              return;
            }
            const dueValue = String(dueInput?.value || '').trim();
            if (dueValue && !/^\d{4}-\d{2}-\d{2}$/.test(dueValue)) {
              toast('截止日期格式不正确，请使用日期选择器重新选择', 'warning');
              dueInput?.focus();
              return;
            }
            const assignees = [...el.querySelectorAll('input[name="assignees"]:checked')]
              .map((input) => input.value)
              .filter((id) => members.some((member) => String(member.id) === id));
            const categoryOptions = [...(categorySel?.options || [])].map((opt) => opt.value);
            const categoryValue = String(categorySel?.value || '');
            const categoryOut = categoryOptions.includes(categoryValue) ? categoryValue : '';
            const priorityValue = String(prioritySel?.value || '');
            const priorityOut = PRIORITIES.includes(priorityValue) ? priorityValue : '';
            const vehicleRaw = String(vehicleSel?.value || '');
            const vehicle = findVehicleById(S, vehicleRaw);
            let vehicleOut = '';
            let moduleOut = '';
            if (vehicle) {
              vehicleOut = String(vehicle.id);
              const moduleRaw = String(moduleSel?.value || '');
              const mods = Array.isArray(vehicle.modules) ? vehicle.modules : [];
              const matched = mods.find((mod) => mod && String(mod.id) === moduleRaw);
              if (matched) moduleOut = String(matched.id);
              else if (legacyModule && moduleRaw === legacyModule) moduleOut = legacyModule;
            } else if (legacyVehicle && vehicleRaw === legacyVehicle) {
              vehicleOut = legacyVehicle;
            }
            const payload = {
              title,
              granularity: GRAN_MAP[granSel?.value] ? granSel.value : 'week',
              dueDate: dueValue,
              assigneeIds: assignees,
              ownerId: assignees[0] || '',
              vehicleId: vehicleOut,
              moduleId: moduleOut,
              category: categoryOut,
              priority: priorityOut,
              description: String(descInput?.value || ''),
            };
            saving = true;
            setSaving(true);

            const now = new Date().toISOString();
            let optimisticTask = null;
            let previousTask = null;
            let tempId = '';
            if (isEdit) {
              const oldIdx = S.tasks.findIndex((item) => String(item.id) === taskKey);
              previousTask = oldIdx >= 0 ? S.tasks[oldIdx] : null;
              optimisticTask = {
                ...(previousTask || existing || {}),
                ...payload,
                id: taskKey,
                updatedAt: now,
              };
              if (oldIdx >= 0) S.tasks[oldIdx] = optimisticTask;
              else S.tasks.push(optimisticTask);
              refreshBlocksAndMeta(affectedKeysForEdit(previousTask || existing, optimisticTask));
            } else {
              tempId = `tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
              optimisticTask = {
                ...payload,
                id: tempId,
                status: '待开始',
                progress: 0,
                tags: [],
                createdAt: now,
                updatedAt: now,
              };
              S.tasks.push(optimisticTask);
              refreshBlocksAndMeta(blockKeysForTask(optimisticTask));
            }
            S.internalWrite += 1;
            try {
              if (isEdit) {
                await saveRecord('tasks', taskKey, optimisticTask);
                if (S.disposed) return;
                syncFromState();
                const curIdx = S.tasks.findIndex((item) => String(item.id) === taskKey);
                const curTask = curIdx >= 0 ? S.tasks[curIdx] : optimisticTask;
                saving = false;
                if (!modalGone && el.isConnected) {
                  try { close(); } catch (_) { /* 弹窗可能已被关闭 */ }
                }
                toast(`已保存任务「${truncate(title, 18)}」`, 'success');
                refreshBlocksAndMeta(affectedKeysForEdit(previousTask || existing, curTask));
              } else {
                const newId = uid('tsk');
                await saveRecord('tasks', newId, {
                  ...payload,
                  status: '待开始',
                  progress: 0,
                  tags: [],
                });
                if (S.disposed) return;
                syncFromState();
                const created = S.tasks.find((item) => String(item.id) === String(newId)) || { ...optimisticTask, id: newId };
                S.tasks = S.tasks.filter((item) => String(item.id) !== tempId);
                saving = false;
                if (!modalGone && el.isConnected) {
                  try { close(); } catch (_) { /* 弹窗可能已被关闭 */ }
                }
                toast(`已创建任务「${truncate(title, 18)}」`, 'success');
                refreshBlocksAndMeta(affectedKeysForEdit(optimisticTask, created));
              }
            } catch (error) {
              if (S.disposed) return;
              saving = false;
              setSaving(false);
              syncFromState();
              if (isEdit) {
                const curIdx = S.tasks.findIndex((item) => String(item.id) === taskKey);
                if (previousTask) {
                  if (curIdx >= 0) S.tasks[curIdx] = previousTask;
                  else S.tasks.push(previousTask);
                } else if (curIdx >= 0) {
                  S.tasks.splice(curIdx, 1);
                }
                refreshBlocksAndMeta(affectedKeysForEdit(previousTask || existing, optimisticTask));
              } else {
                const curIdx = S.tasks.findIndex((item) => String(item.id) === tempId);
                if (curIdx >= 0) S.tasks.splice(curIdx, 1);
                paint({ preserveContentFocus: true });
              }
              toast(`${isEdit ? '保存' : '创建'}任务失败：${errorMessage(error, '未知错误')}`, 'error');
            } finally {
              S.internalWrite = Math.max(0, S.internalWrite - 1);
              flushDeferredSync();
            }
          }
        },
      });
      S.modalOpen = true;
    } catch (error) {
      S.modalOpen = false;
      toast(`打开任务弹窗失败：${errorMessage(error, '缺少弹窗容器')}`, 'error');
    }
  }

  /* ---------------- Init & cleanup ---------------- */

  syncFromState();
  sanitizeUI(S.members);
  root.innerHTML = shellHTML(S);
  paint();
  bindEvents();
  subscribeData();
  void scanLegacyVault();

  return cleanup;

  function cleanup() {
    if (S.disposed) return;
    S.disposed = true;
    window.clearTimeout(S.searchTimer);
    S.searchTimer = 0;
    controller.abort();
    if (typeof S.unsubscribe === 'function') {
      try { S.unsubscribe(); } catch (_) { /* 忽略取消订阅异常 */ }
    }
    S.unsubscribe = null;
  }
}
