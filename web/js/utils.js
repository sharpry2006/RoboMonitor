export const COLLECTIONS = [
  'settings', 'vehicles', 'tasks', 'members', 'budgets', 'transactions',
  'reimbursements', 'projects', 'manufacturers', 'sponsors', 'printJobs', 'printers',
];

export const GROUPS = ['机械', '电控', '算法', '硬件', '运营'];
export const TASK_STATUSES = ['待开始', '进行中', '待验收', '已完成', '受阻'];
export const TASK_CATEGORIES = ['机械', '电控', '算法', '硬件', '运营'];
export const PRIORITIES = ['高', '中', '低'];
export const VEHICLE_STATUSES = ['预研中', '设计中', '加工中', '装配中', '联调中', '测试中', '已完成'];
export const VEHICLE_TYPES = ['重装', '步兵', '哨兵', '雷达', '空中', '飞镖', '自定义', '英雄', '工程'];
export const REIMB_STATUSES = ['待审核', '审核中', '已批准', '已打款', '已驳回'];
export const PROJECT_STATUSES = ['规划中', '进行中', '待验收', '已完成', '已暂停'];
export const SPONSOR_STATUSES = ['洽谈中', '已签约', '部分到账', '已到账', '已结束'];
export const MANUFACTURER_STATUSES = ['核心合作', '合作中', '观察中', '暂停合作'];

export const CATEGORY_META = {
  机械: { key: 'mechanical', tone: 'mechanical', color: 'var(--cat-mechanical)', icon: 'wrench' },
  电控: { key: 'electrical', tone: 'electrical', color: 'var(--cat-electrical)', icon: 'zap' },
  算法: { key: 'algorithm', tone: 'algorithm', color: 'var(--cat-algorithm)', icon: 'cpu' },
  硬件: { key: 'hardware', tone: 'hardware', color: 'var(--cat-hardware)', icon: 'layers' },
  运营: { key: 'operations', tone: 'operations', color: 'var(--cat-operations)', icon: 'flag' },
};

export const GROUP_ORDER = { 机械: 0, 电控: 1, 算法: 2, 硬件: 3, 运营: 4 };
export const TASK_STATUS_ORDER = { 待开始: 0, 进行中: 1, 待验收: 2, 已完成: 3, 受阻: 4 };
export const REIMB_PROGRESS = { 待审核: 20, 审核中: 45, 已批准: 70, 已打款: 100, 已驳回: 0 };
export const REIMB_PENDING = new Set(['待审核', '审核中', '已批准']);

const CN_NUM = new Intl.NumberFormat('zh-CN');
const CN_MONEY = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const CN_MONEY_DEC = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function escapeHTML(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const esc = escapeHTML;

export function clamp(value, min = 0, max = 100) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function round(value) {
  return Math.round(num(value));
}

export function sum(list, getter = (item) => item) {
  return (Array.isArray(list) ? list : []).reduce((acc, item, index) => acc + num(getter(item, index)), 0);
}

export function mean(list, getter = (item) => item) {
  const items = Array.isArray(list) ? list : [];
  return items.length ? sum(items, getter) / items.length : 0;
}

export function todayISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function dateParts(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return {
      year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate(),
      hour: value.getHours(), minute: value.getMinutes(),
    };
  }
  const text = String(value).trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const zoned = new Date(text);
    if (!Number.isNaN(zoned.getTime())) {
      return {
        year: zoned.getFullYear(), month: zoned.getMonth() + 1, day: zoned.getDate(),
        hour: zoned.getHours(), minute: zoned.getMinutes(),
      };
    }
  }
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) {
    const d = new Date(text);
    if (Number.isNaN(d.getTime())) return null;
    return {
      year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
      hour: d.getHours(), minute: d.getMinutes(),
    };
  }
  return {
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
    hour: m[4] === undefined ? null : Number(m[4]),
    minute: m[5] === undefined ? null : Number(m[5]),
  };
}

export function fmtDate(value, opts = {}) {
  const p = dateParts(value);
  if (!p) return opts.empty ?? '—';
  const y = opts.year ? `${p.year}年` : '';
  return `${y}${p.month}月${p.day}日`;
}

export function fmtShortDate(value) {
  const p = dateParts(value);
  if (!p) return '—';
  return `${String(p.month).padStart(2, '0')}/${String(p.day).padStart(2, '0')}`;
}

export function fmtDateTime(value, opts = {}) {
  const p = dateParts(value);
  if (!p) return opts.empty ?? '—';
  const date = `${opts.year ? `${p.year}年` : ''}${p.month}月${p.day}日`;
  if (p.hour === null) return date;
  return `${date} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function fmtTime(value) {
  const p = dateParts(value);
  if (!p || p.hour === null) return '—';
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function daysUntil(value, today = todayISO()) {
  const p = dateParts(value);
  const t = dateParts(today);
  if (!p || !t) return null;
  const a = Date.UTC(p.year, p.month - 1, p.day);
  const b = Date.UTC(t.year, t.month - 1, t.day);
  return Math.round((a - b) / 86400000);
}

export function dueLabel(value, done = false) {
  if (!value) return { text: '未设截止', tone: 'neutral', days: null };
  const days = daysUntil(value);
  if (days === null) return { text: fmtDate(value), tone: 'neutral', days: null };
  if (done) return { text: fmtDate(value), tone: 'neutral', days };
  if (days < 0) return { text: `逾期 ${Math.abs(days)} 天`, tone: 'danger', days };
  if (days === 0) return { text: '今天截止', tone: 'warning', days };
  if (days === 1) return { text: '明天截止', tone: 'warning', days };
  if (days <= 7) return { text: `${days} 天后`, tone: 'warning', days };
  return { text: fmtDate(value), tone: 'neutral', days };
}

export function relativeTime(value) {
  const p = dateParts(value);
  if (!p) return '—';
  let date;
  if (p.hour === null) {
    date = new Date(p.year, p.month - 1, p.day);
  } else {
    date = new Date(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return fmtDate(value);
}

export function fmtNumber(value, decimals = 0) {
  const n = num(value);
  return decimals > 0 ? n.toLocaleString('zh-CN', { maximumFractionDigits: decimals }) : CN_NUM.format(Math.round(n));
}

export function fmtMoney(value, opts = {}) {
  const n = num(value);
  const sign = opts.sign ? (n > 0 ? '+' : n < 0 ? '-' : '') : '';
  const abs = Math.abs(n);
  if (opts.compact && abs >= 10000) {
    const dec = abs % 10000 === 0 ? 0 : 1;
    return `${sign}¥${(abs / 10000).toFixed(dec)}万`;
  }
  const text = opts.decimals ? CN_MONEY_DEC.format(abs) : CN_MONEY.format(abs);
  return `${sign}¥${text}`;
}

export function fmtPercent(value, decimals = 0) {
  return `${num(value).toFixed(decimals)}%`;
}

export function fmtMinutes(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Math.max(0, Math.round(num(value)));
  if (n < 60) return `${n} 分钟`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

export function fmtGrams(value) {
  if (value === null || value === undefined || value === '') return '—';
  return `${fmtNumber(value, 1)} g`;
}

export function shortName(name, max = 2) {
  const clean = String(name || '').trim();
  if (!clean) return '?';
  if (/[\u4e00-\u9fff]/.test(clean)) return clean.slice(0, max);
  const words = clean.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words.slice(0, 2).map((w) => w[0]).join('') : clean.slice(0, 2)).toUpperCase();
}

export function initials(name) {
  return shortName(name);
}

export function hueFor(text) {
  const s = String(text || 'rm');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) % 360;
  return (hash + 185) % 360;
}

export function uid(prefix = 'id') {
  let token;
  try {
    token = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  } catch (_) {
    token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
  return `${prefix}-${token}`;
}

export function debounce(fn, wait = 200) {
  let timer = 0;
  return function debounced(...args) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn.apply(this, args), wait);
  };
}

export function deepClone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

export function byOrderThenId(a, b) {
  const oa = num(a?.order, 999);
  const ob = num(b?.order, 999);
  if (oa !== ob) return oa - ob;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export function vehicleName(data, vehicleId) {
  return data?.vehicles?.find((v) => v.id === vehicleId)?.name || '';
}

export function memberName(data, memberId) {
  return data?.members?.find((m) => m.id === memberId)?.name || '';
}

export function budgetName(data, budgetId) {
  return data?.budgets?.find((b) => b.id === budgetId)?.name || '未分类';
}

export function groupOfCategory(category) {
  return GROUPS.includes(category) ? category : '机械';
}

export function categoryMeta(category) {
  return CATEGORY_META[category] || CATEGORY_META['机械'];
}

export function toneForRate(rate) {
  const n = num(rate);
  if (n >= 100) return 'danger';
  if (n >= 85) return 'warning';
  return 'success';
}

export function activityText(value) {
  return value ? String(value).replace(/\s+/g, ' ').trim() : '';
}

export function percent(value, total) {
  return total > 0 ? Math.round((num(value) / num(total)) * 100) : 0;
}

export function formatBytes(bytes) {
  const n = num(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function safeUrl(url, fallback = '#') {
  const text = String(url || '').trim();
  return /^https?:\/\//i.test(text) ? text : fallback;
}

/* --------------------------------------------------------------------------
   多负责人任务 / 权限辅助
   -------------------------------------------------------------------------- */

/** 任务的负责人列表：优先 assigneeIds，旧数据回退 ownerId。 */
export function taskAssigneeIds(task) {
  if (!task || typeof task !== 'object') return [];
  const ids = Array.isArray(task.assigneeIds)
    ? task.assigneeIds.map((id) => String(id ?? '').trim()).filter(Boolean)
    : [];
  if (ids.length) return [...new Set(ids)];
  const legacy = String(task.ownerId ?? '').trim();
  return legacy ? [legacy] : [];
}

/** 当前登录用户是否可编辑业务数据（管理员/组负责人；未启用登录时视为可编辑）。 */
export function canEditBusiness(user) {
  if (!user) return true;
  return user.role === 'admin' || user.role === 'lead';
}

/** 当前登录用户是否可管理用户/角色模板/系统设置。 */
export function isAdminUser(user) {
  if (!user) return true;
  return user.role === 'admin';
}

/** 当前登录用户是否可编辑指定任务（队员：自己负责/参与，或自己所属组别的任务）。 */
export function canEditTask(user, task) {
  if (!user) return true;
  if (user.role === 'admin' || user.role === 'lead') return true;
  if (user.role !== 'member') return false;
  const ids = taskAssigneeIds(task);
  if (user.memberId && ids.includes(user.memberId)) return true;
  if (user.group && task?.category === user.group) return true;
  return false;
}
