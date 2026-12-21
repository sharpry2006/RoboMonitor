/**
 * web/js/dashboard-layout.js — 看板视角预设与自定义组件数据模型
 * 纯函数 + 本地缓存镜像，Node 可直接导入做单元测试；权威值持久化于 localSettings.dashboardLayout。
 */

export const DASHBOARD_CACHE_KEY = 'rm.dashboard.v1';
export const VALID_SPANS = Object.freeze([3, 4, 5, 6, 8, 12]);
export const MAX_PRESETS = 6;
export const MAX_WIDGETS_PER_PRESET = 40;
export const MAX_LAYOUT_BYTES = 32768;

export const WIDGET_TYPES = Object.freeze({
  native: { label: '内置业务卡片', desc: '原有战情台核心业务模块', icon: 'dashboard', defaultSpan: 4 },
  kpi: { label: '关键指标卡', desc: '单个核心数字 + 快捷跳转', icon: 'target', defaultSpan: 3 },
  donut: { label: '环形图', desc: '占比构成 + 中心汇总值', icon: 'pieChart', defaultSpan: 4 },
  pie: { label: '饼图', desc: '实心扇区占比 + 扁平图例', icon: 'pieChart', defaultSpan: 4 },
  bars: { label: '分组柱状图', desc: '多维度对比与零基线柱图', icon: 'barChart', defaultSpan: 6 },
  radar: { label: '五维雷达图', desc: '五组进度对比目标线', icon: 'radar', defaultSpan: 4 },
  list: { label: '筛选列表', desc: '自动过滤高优先级或待办清单', icon: 'list', defaultSpan: 4 },
  todo: { label: '自定义待办', desc: '本机轻量勾选清单与截止标签', icon: 'checkCircle', defaultSpan: 3 },
});

export const CUSTOM_WIDGET_TYPE_ORDER = Object.freeze(['kpi', 'donut', 'pie', 'bars', 'radar', 'list', 'todo']);

export const NATIVE_WIDGET_META = Object.freeze({
  overview: { label: '队伍总进度', defaultSpan: 12, icon: 'dashboard' },
  vehicles: { label: '车辆总进度', defaultSpan: 5, icon: 'car' },
  transactions: { label: '最新流水', defaultSpan: 4, icon: 'receipt' },
  budgetRing: { label: '预算检测', defaultSpan: 3, icon: 'wallet' },
  projects: { label: '额外项目进度', defaultSpan: 4, icon: 'rocket' },
  tasks: { label: '任务脉冲', defaultSpan: 4, icon: 'kanban' },
  members: { label: '队员进度', defaultSpan: 4, icon: 'users' },
  reimbursements: { label: '报销进度', defaultSpan: 3, icon: 'clock' },
  manufacturers: { label: '加工商汇总', defaultSpan: 4, icon: 'factory' },
  sponsors: { label: '赞助商汇总', defaultSpan: 5, icon: 'handshake' },
  printers: { label: '打印机状态', defaultSpan: 12, icon: 'printer' },
});

export const SOURCE_REGISTRY = Object.freeze({
  kpi: [
    { value: 'tasksRate', label: '任务完成率', href: '#/progress' },
    { value: 'budgetRate', label: '预算执行率', href: '#/finance' },
    { value: 'sponsorRate', label: '赞助到账率', href: '#/sponsors' },
    { value: 'printRate', label: '打印成功率', href: '#/printers' },
    { value: 'teamOverall', label: '队伍总进度', href: '#/vehicles' },
  ],
  donut: [
    { value: 'taskStatus', label: '任务状态分布' },
    { value: 'budgetCats', label: '预算分类 · 已用构成' },
    { value: 'sponsorStatus', label: '赞助商状态分布' },
    { value: 'printResults', label: '打印任务结果分布' },
    { value: 'memberGroups', label: '队员组别分布' },
  ],
  pie: [
    { value: 'taskStatus', label: '任务状态分布' },
    { value: 'budgetCats', label: '预算分类 · 已用构成' },
    { value: 'sponsorStatus', label: '赞助商状态分布' },
    { value: 'printResults', label: '打印任务结果分布' },
    { value: 'memberGroups', label: '队员组别分布' },
  ],
  bars: [
    { value: 'budgetCompare', label: '预算分类 · 已支出 vs 在途' },
    { value: 'vehicleProgress', label: '车辆四维进度对比' },
    { value: 'groupProgress', label: '五组当前进度' },
    { value: 'sponsorCompare', label: '赞助商 · 承诺 vs 已到账' },
  ],
  radar: [
    { value: 'teamGroups', label: '队伍五组进度 vs 目标线' },
  ],
  list: [
    { value: 'overdueTasks', label: '逾期与紧急任务' },
    { value: 'pendingReimb', label: '待处理报销单' },
    { value: 'highLoad', label: '高负荷队员' },
    { value: 'pendingSponsors', label: '待回款赞助商' },
  ],
  todo: [
    { value: 'manual', label: '本机手动勾选清单' },
  ],
});

function defaultTodoItems() {
  return [
    { text: '核对本周在途报销与发票', due: '今天', done: false },
    { text: '检查英雄与哨兵联调任务', due: '本周', done: false },
    { text: '确认 CNC 加工交期与验收', due: '待定', done: false },
  ];
}

export function createDefaultLayout() {
  return {
    version: 1,
    activePresetId: 'captain',
    presets: [
      {
        id: 'captain',
        name: '队长总览',
        builtin: true,
        widgets: [
          { id: 'cap-overview', type: 'native', key: 'overview', title: '队伍总进度', span: 12, visible: true, options: {} },
          { id: 'cap-radar', type: 'radar', source: 'teamGroups', title: '队伍五维雷达', span: 4, visible: true, custom: true, options: { target: 85 } },
          { id: 'cap-task-donut', type: 'donut', source: 'taskStatus', title: '任务状态分布', span: 4, visible: true, custom: true, options: {} },
          { id: 'cap-budget-pie', type: 'pie', source: 'budgetCats', title: '预算分类构成', span: 4, visible: true, custom: true, options: {} },
          { id: 'cap-vehicles', type: 'native', key: 'vehicles', title: '车辆总进度', span: 5, visible: true, options: {} },
          { id: 'cap-tx', type: 'native', key: 'transactions', title: '最新流水', span: 4, visible: true, options: {} },
          { id: 'cap-budget', type: 'native', key: 'budgetRing', title: '预算检测', span: 3, visible: true, options: {} },
          { id: 'cap-tasks', type: 'native', key: 'tasks', title: '任务脉冲', span: 4, visible: true, options: {} },
          { id: 'cap-members', type: 'native', key: 'members', title: '队员进度', span: 4, visible: true, options: {} },
          { id: 'cap-todo', type: 'todo', source: 'manual', title: '本周备赛待办', span: 4, visible: true, custom: true, options: { items: defaultTodoItems() } },
          { id: 'cap-projects', type: 'native', key: 'projects', title: '额外项目进度', span: 4, visible: true, options: {} },
          { id: 'cap-reimb', type: 'native', key: 'reimbursements', title: '报销进度', span: 4, visible: true, options: {} },
          { id: 'cap-mfr', type: 'native', key: 'manufacturers', title: '加工商汇总', span: 4, visible: true, options: {} },
          { id: 'cap-spo', type: 'native', key: 'sponsors', title: '赞助商汇总', span: 5, visible: true, options: {} },
          { id: 'cap-printers', type: 'native', key: 'printers', title: '打印机状态', span: 12, visible: true, options: {} },
        ],
      },
      {
        id: 'rd',
        name: '研发视角',
        builtin: true,
        widgets: [
          { id: 'rd-radar', type: 'radar', source: 'teamGroups', title: '五组研发雷达', span: 4, visible: true, custom: true, options: { target: 85 } },
          { id: 'rd-bars', type: 'bars', source: 'vehicleProgress', title: '车辆四维对比', span: 8, visible: true, custom: true, options: {} },
          { id: 'rd-vehicles', type: 'native', key: 'vehicles', title: '车辆总进度', span: 5, visible: true, options: {} },
          { id: 'rd-tasks', type: 'native', key: 'tasks', title: '任务脉冲', span: 4, visible: true, options: {} },
          { id: 'rd-overdue', type: 'list', source: 'overdueTasks', title: '逾期与紧急任务', span: 3, visible: true, custom: true, options: { limit: 6 } },
          { id: 'rd-members', type: 'native', key: 'members', title: '队员进度', span: 6, visible: true, options: {} },
          { id: 'rd-projects', type: 'native', key: 'projects', title: '额外项目进度', span: 6, visible: true, options: {} },
        ],
      },
      {
        id: 'finance',
        name: '财务经营',
        builtin: true,
        widgets: [
          { id: 'fin-donut', type: 'donut', source: 'budgetCats', title: '预算分类占比', span: 4, visible: true, custom: true, options: {} },
          { id: 'fin-bars', type: 'bars', source: 'budgetCompare', title: '预算已支出 vs 在途', span: 8, visible: true, custom: true, options: {} },
          { id: 'fin-ring', type: 'native', key: 'budgetRing', title: '预算检测', span: 4, visible: true, options: {} },
          { id: 'fin-tx', type: 'native', key: 'transactions', title: '最新流水', span: 4, visible: true, options: {} },
          { id: 'fin-reimb', type: 'native', key: 'reimbursements', title: '报销进度', span: 4, visible: true, options: {} },
          { id: 'fin-spo-bars', type: 'bars', source: 'sponsorCompare', title: '赞助承诺 vs 到账', span: 6, visible: true, custom: true, options: {} },
          { id: 'fin-spo', type: 'native', key: 'sponsors', title: '赞助商汇总', span: 6, visible: true, options: {} },
          { id: 'fin-mfr', type: 'native', key: 'manufacturers', title: '加工商汇总', span: 12, visible: true, options: {} },
        ],
      },
      {
        id: 'fab',
        name: '智造运维',
        builtin: true,
        widgets: [
          { id: 'fab-pie', type: 'pie', source: 'printResults', title: '打印结果分布', span: 4, visible: true, custom: true, options: {} },
          { id: 'fab-kpi', type: 'kpi', source: 'printRate', title: '打印成功率', span: 4, visible: true, custom: true, options: {} },
          { id: 'fab-mfr-list', type: 'list', source: 'highLoad', title: '高负荷队员', span: 4, visible: true, custom: true, options: { limit: 5 } },
          { id: 'fab-printers', type: 'native', key: 'printers', title: '打印机与队列', span: 12, visible: true, options: {} },
          { id: 'fab-mfr', type: 'native', key: 'manufacturers', title: '加工商汇总', span: 6, visible: true, options: {} },
          { id: 'fab-vehicles', type: 'native', key: 'vehicles', title: '车辆总进度', span: 6, visible: true, options: {} },
        ],
      },
    ],
  };
}

function clampSpan(value, fallback = 4) {
  const n = Number(value);
  return VALID_SPANS.includes(n) ? n : fallback;
}

function sanitizeId(raw, fallback) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  return cleaned || fallback;
}

function sanitizeTitle(raw, fallback = '未命名组件') {
  const text = String(raw || '').trim().slice(0, 28);
  return text || fallback;
}

function sanitizeWidget(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const type = Object.hasOwn(WIDGET_TYPES, raw.type) ? raw.type : null;
  if (!type) return null;
  if (type === 'native' && !Object.hasOwn(NATIVE_WIDGET_META, raw.key)) return null;

  const fallbackMeta = type === 'native' ? NATIVE_WIDGET_META[raw.key] : WIDGET_TYPES[type];
  const widget = {
    id: sanitizeId(raw.id, `w_${index + 1}`),
    type,
    title: sanitizeTitle(raw.title, fallbackMeta.label),
    span: clampSpan(raw.span, fallbackMeta.defaultSpan),
    visible: raw.visible !== false,
    options: raw.options && typeof raw.options === 'object' && !Array.isArray(raw.options) ? { ...raw.options } : {},
  };
  if (type === 'native') {
    widget.key = raw.key;
  } else {
    const validSources = SOURCE_REGISTRY[type]?.map((s) => s.value) || [];
    const source = validSources.includes(raw.source) ? raw.source : (validSources[0] || 'manual');
    widget.source = source;
    widget.custom = Boolean(raw.custom ?? true);
  }
  if (type === 'todo') {
    const items = Array.isArray(widget.options.items) ? widget.options.items : [];
    widget.options.items = items.slice(0, 20).map((it) => ({
      text: String(it?.text || '').trim().slice(0, 80),
      due: String(it?.due || '').trim().slice(0, 16),
      done: Boolean(it?.done),
    })).filter((it) => it.text);
  }
  if (type === 'list') {
    const limit = Number(widget.options.limit);
    widget.options.limit = Number.isInteger(limit) ? Math.min(12, Math.max(3, limit)) : 5;
  }
  if (type === 'radar') {
    const target = Number(widget.options.target);
    widget.options.target = Number.isFinite(target) ? Math.min(100, Math.max(0, Math.round(target))) : 85;
  }
  return widget;
}

export function normalizeDashboardLayout(raw) {
  const fallback = createDefaultLayout();
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.presets) || !raw.presets.length) {
    return fallback;
  }
  try {
    if (JSON.stringify(raw).length > MAX_LAYOUT_BYTES) return fallback;
  } catch {
    return fallback;
  }

  const seenPresetIds = new Set();
  const presets = [];
  for (let i = 0; i < raw.presets.length && presets.length < MAX_PRESETS; i += 1) {
    const p = raw.presets[i];
    if (!p || typeof p !== 'object') continue;
    let id = sanitizeId(p.id, `preset_${i + 1}`);
    if (seenPresetIds.has(id)) id = `${id.slice(0, 26)}_${i + 1}`;
    seenPresetIds.add(id);

    const rawWidgets = Array.isArray(p.widgets) ? p.widgets : [];
    const seenWidgetIds = new Set();
    const widgets = [];
    for (let j = 0; j < rawWidgets.length && widgets.length < MAX_WIDGETS_PER_PRESET; j += 1) {
      const w = sanitizeWidget(rawWidgets[j], j);
      if (!w) continue;
      if (seenWidgetIds.has(w.id)) w.id = `${w.id.slice(0, 26)}_${j + 1}`;
      seenWidgetIds.add(w.id);
      widgets.push(w);
    }
    presets.push({
      id,
      name: sanitizeTitle(p.name, `视角 ${presets.length + 1}`),
      builtin: Boolean(p.builtin),
      widgets,
    });
  }

  if (!presets.length) return fallback;
  const activePresetId = presets.some((p) => p.id === raw.activePresetId) ? raw.activePresetId : presets[0].id;
  return { version: 1, activePresetId, presets };
}

export function readDashboardCache() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const text = localStorage.getItem(DASHBOARD_CACHE_KEY);
    if (!text) return null;
    return normalizeDashboardLayout(JSON.parse(text));
  } catch {
    return null;
  }
}

export function writeDashboardCache(layout) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(normalizeDashboardLayout(layout)));
  } catch (_) {}
}

export function loadDashboardLayout(localSettings) {
  if (localSettings?.dashboardLayout && typeof localSettings.dashboardLayout === 'object') {
    return normalizeDashboardLayout(localSettings.dashboardLayout);
  }
  return readDashboardCache() || createDefaultLayout();
}
