import { icon } from './icons.js';
import { saveRecord, state } from './store.js';
import { openModal, toast } from './ui.js';
import { VEHICLE_ICON_OPTIONS, VEHICLE_TONE_OPTIONS } from './vehicle-model.js';
import {
  MANUFACTURER_STATUSES, PRIORITIES, PROJECT_STATUSES, REIMB_STATUSES, SPONSOR_STATUSES,
  TASK_CATEGORIES, TASK_STATUSES, VEHICLE_STATUSES, VEHICLE_TYPES, byOrderThenId, escapeHTML, num, todayISO, uid,
} from './utils.js';

const members = () => [...(state.data.members || [])].sort(byOrderThenId);
const vehicles = () => [...(state.data.vehicles || [])].sort(byOrderThenId);
const budgets = () => [...(state.data.budgets || [])].sort(byOrderThenId);
const sponsors = () => [...(state.data.sponsors || [])].sort(byOrderThenId);
const manufacturers = () => [...(state.data.manufacturers || [])].sort(byOrderThenId);

const memberOptions = () => members().map((m) => ({ value: m.id, label: `${m.name}${m.role ? ` · ${m.role}` : ''}` }));
const vehicleOptions = () => vehicles().map((v) => ({ value: v.id, label: `${v.name}${v.code ? ` #${v.code}` : ''}` }));
const moduleOptions = () => {
  const list = [];
  for (const vehicle of vehicles()) {
    for (const module of Array.isArray(vehicle.modules) ? vehicle.modules : []) {
      if (!module || !module.id) continue;
      list.push({ value: module.id, label: `${vehicle.name} · ${module.name || module.id}` });
    }
  }
  return list;
};
const budgetOptions = () => budgets().map((b) => ({ value: b.id, label: b.name }));
const sponsorOptions = () => sponsors().map((s) => ({ value: s.id, label: s.name || s.id }));
const manufacturerOptions = () => manufacturers().map((m) => ({ value: m.id, label: m.name || m.id }));
const simple = (values) => values.map((value) => ({ value, label: value }));

const SCHEMAS = {
  vehicles: {
    entity: '车辆', icon: 'car', prefix: 'veh',
    defaults: () => ({
      name: '', code: '', type: '重装', blueprint: 'generic', status: '设计中', ownerId: '', ownerIds: [], modules: [],
      dueDate: '', order: 99, description: '', budget: 0, icon: '', tone: '',
      standardParts: [], machinedParts: [], batchQuoteTotal: 0, batchQuoteNote: '',
      progress: { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 },
    }),
    fields: [
      { key: 'name', label: '车辆名称', type: 'text', required: true, placeholder: '例如：英雄 H2' },
      { key: 'code', label: '车号', type: 'text', placeholder: '例如：01 / H2', maxlength: 12 },
      { key: 'type', label: '车型', type: 'select', options: simple(VEHICLE_TYPES) },
      { key: 'icon', label: '车辆图标', type: 'select', options: [
        { value: '', label: '按车型默认' },
        ...VEHICLE_ICON_OPTIONS.map((item) => ({ value: item.id, label: item.name })),
      ] },
      { key: 'tone', label: '图标主题色', type: 'select', options: [
        { value: '', label: '按车型默认' },
        ...VEHICLE_TONE_OPTIONS.map((item) => ({ value: item.id, label: item.name })),
      ] },
      { key: 'blueprint', label: '默认原理图', type: 'select', options: [
        { value: 'hero', label: '英雄' }, { value: 'infantry', label: '步兵' }, { value: 'sentry', label: '哨兵' },
        { value: 'engineer', label: '工程' }, { value: 'air', label: '空中' }, { value: 'generic', label: '通用' },
      ] },
      { key: 'status', label: '当前阶段', type: 'select', options: simple(VEHICLE_STATUSES) },
      { key: 'budget', label: '车辆预算（元）', type: 'number', min: 0, step: 100, placeholder: '例如：20000' },
      { key: 'ownerIds', label: '负责人（可多人）', type: 'multiselect', options: memberOptions, hint: '可多选，第一位作为主负责人' },
      { key: 'dueDate', label: '目标节点', type: 'date' },
      { key: 'order', label: '显示顺序（数字越小越靠前）', type: 'number', min: 1, step: 1 },
      { key: 'mechanical', label: '机械进度', type: 'range', nested: 'progress', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'electrical', label: '电控进度', type: 'range', nested: 'progress', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'algorithm', label: '算法进度', type: 'range', nested: 'progress', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'hardware', label: '硬件进度', type: 'range', nested: 'progress', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'description', label: '车辆说明', type: 'textarea', full: true, placeholder: '设计目标、当前迭代重点、风险……' },
    ],
  },
  tasks: {
    entity: '任务', icon: 'kanban', prefix: 'tsk',
    defaults: () => ({
      title: '', vehicleId: '', moduleId: '', category: '机械', ownerId: '', assigneeIds: [], status: '待开始',
      priority: '中', progress: 0, dueDate: '', description: '',
    }),
    fields: [
      { key: 'title', label: '任务名称', type: 'text', required: true, full: true, placeholder: '要交付什么？' },
      { key: 'vehicleId', label: '关联车辆', type: 'select', options: vehicleOptions, optional: true, optionalLabel: '公共 / 不关联车辆' },
      { key: 'moduleId', label: '所属模块（模块进度）', type: 'select', options: moduleOptions, optional: true, optionalLabel: '未指定模块（不计入模块进度）', hint: '选择车辆下的进度模块（如 底盘 / 云台 / 导航 / 镖架 / 镖体）' },
      { key: 'category', label: '组别', type: 'select', options: simple(TASK_CATEGORIES) },
      { key: 'assigneeIds', label: '负责人（可多人协作）', type: 'multiselect', options: memberOptions, hint: '类似飞书任务：可多选负责人，共同推进' },
      { key: 'status', label: '状态', type: 'select', options: simple(TASK_STATUSES) },
      { key: 'progress', label: '完成度', type: 'range', min: 0, max: 100, step: 5, suffix: '%' },
      { key: 'priority', label: '优先级', type: 'select', options: simple(PRIORITIES) },
      { key: 'dueDate', label: '截止日期', type: 'date' },
      { key: 'description', label: '验收标准 / 备注', type: 'textarea', full: true, placeholder: '补充交付物、依赖与验收口径……' },
    ],
  },
  members: {
    entity: '队员', icon: 'users', prefix: 'mem',
    defaults: () => ({
      name: '', studentId: '', group: '机械', role: '组员', status: '在队',
      order: 99, skills: '', contact: '', note: '',
    }),
    fields: [
      { key: 'name', label: '姓名', type: 'text', required: true, placeholder: '真实姓名或常用昵称' },
      { key: 'studentId', label: '学号', type: 'text', placeholder: '如 B25050807', maxlength: 16 },
      { key: 'group', label: '组别', type: 'select', options: simple(TASK_CATEGORIES) },
      { key: 'role', label: '角色', type: 'text', placeholder: '如 机械组长 / 视觉算法' },
      { key: 'status', label: '状态', type: 'select', options: simple(['在队', '休假', '离队']) },
      { key: 'skills', label: '技能标签', type: 'text', placeholder: 'SolidWorks、STM32、自瞄……' },
      { key: 'contact', label: '联系方式', type: 'text', placeholder: 'QQ / 微信 / 手机（仅本地保存）' },
      { key: 'note', label: '备注', type: 'textarea', full: true, placeholder: '分工、培养计划、当前关注点……' },
    ],
  },
  budgets: {
    entity: '预算分类', icon: 'wallet', prefix: 'bud',
    defaults: () => ({ name: '', amount: 0, order: 99, note: '' }),
    fields: [
      { key: 'name', label: '分类名称', type: 'text', required: true, placeholder: '如 机械加工' },
      { key: 'amount', label: '预算额度（元）', type: 'number', required: true, min: 0, step: 100, placeholder: '0' },
      { key: 'note', label: '说明', type: 'textarea', full: true, placeholder: '这笔钱主要花在哪里……' },
    ],
  },
  transactions: {
    entity: '流水', icon: 'receipt', prefix: 'txn',
    defaults: () => ({
      title: '', amount: 0, type: '支出', budgetId: '', date: todayISO(),
      handlerId: '', vehicleId: '', sponsorId: '', manufacturerId: '', note: '',
    }),
    fields: [
      { key: 'title', label: '事项', type: 'text', required: true, full: true, placeholder: '如 英雄底盘 CNC 加工（首批）' },
      { key: 'type', label: '收支类型', type: 'select', options: simple(['支出', '收入']) },
      { key: 'amount', label: '金额（元）', type: 'number', required: true, min: 0.01, step: 0.01, placeholder: '0' },
      { key: 'budgetId', label: '预算分类', type: 'select', options: budgetOptions, optional: true, optionalLabel: '不指定（收入可不填）' },
      { key: 'date', label: '发生日期', type: 'date', required: true },
      { key: 'handlerId', label: '经办人', type: 'select', options: memberOptions, optional: true, optionalLabel: '未指定' },
      { key: 'vehicleId', label: '关联车辆', type: 'select', options: vehicleOptions, optional: true, optionalLabel: '不关联' },
      { key: 'sponsorId', label: '赞助商（可选）', type: 'select', options: sponsorOptions, optional: true, optionalLabel: '不关联赞助商' },
      { key: 'manufacturerId', label: '加工商（可选）', type: 'select', options: manufacturerOptions, optional: true, optionalLabel: '不关联加工商' },
      { key: 'note', label: '备注', type: 'textarea', full: true, placeholder: '发票、合同或转账信息……' },
    ],
  },
  reimbursements: {
    entity: '报销单', icon: 'receipt', prefix: 'reimb',
    defaults: () => ({
      title: '', applicantId: '', amount: 0, budgetId: '', status: '待审核',
      submittedAt: todayISO(), invoiceCount: 1, vehicleId: '', note: '',
    }),
    fields: [
      { key: 'title', label: '报销事项', type: 'text', required: true, full: true, placeholder: '如 英雄云台 CNC 加急件' },
      { key: 'applicantId', label: '申请人', type: 'select', options: memberOptions, optional: true, optionalLabel: '未指定' },
      { key: 'amount', label: '金额（元）', type: 'number', required: true, min: 0.01, step: 0.01, placeholder: '0' },
      { key: 'budgetId', label: '预算分类', type: 'select', options: budgetOptions, optional: true, optionalLabel: '未指定' },
      { key: 'vehicleId', label: '关联车辆（可选）', type: 'select', options: vehicleOptions, optional: true, optionalLabel: '不关联车辆' },
      { key: 'status', label: '报销状态', type: 'select', options: simple(REIMB_STATUSES) },
      { key: 'submittedAt', label: '提交日期', type: 'date' },
      { key: 'invoiceCount', label: '发票张数', type: 'number', min: 0, step: 1 },
      { key: 'note', label: '备注', type: 'textarea', full: true, placeholder: '缺票、加急原因、打款信息……' },
    ],
  },
  projects: {
    entity: '额外项目', icon: 'rocket', prefix: 'prj',
    defaults: () => ({
      name: '', ownerId: '', status: '规划中', progress: 0, budget: 0, spent: 0,
      dueDate: '', description: '',
    }),
    fields: [
      { key: 'name', label: '项目名称', type: 'text', required: true, full: true, placeholder: '如 飞镖系统预研' },
      { key: 'ownerId', label: '负责人', type: 'select', options: memberOptions, optional: true, optionalLabel: '未指定' },
      { key: 'status', label: '状态', type: 'select', options: simple(PROJECT_STATUSES) },
      { key: 'progress', label: '项目进度', type: 'range', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'dueDate', label: '目标日期', type: 'date' },
      { key: 'budget', label: '项目预算（元）', type: 'number', min: 0, step: 100 },
      { key: 'spent', label: '已花费（元）', type: 'number', min: 0, step: 100 },
      { key: 'description', label: '项目说明', type: 'textarea', full: true, placeholder: '目标、交付物、独立核算说明……' },
    ],
  },
  manufacturers: {
    entity: '加工商', icon: 'factory', prefix: 'mfr',
    defaults: () => ({
      name: '', processes: '', contact: '', phone: '', rating: 4.5, onTimeRate: 90,
      leadTimeDays: 3, status: '合作中', orderCount: 0, totalAmount: 0, favorite: false, note: '',
    }),
    fields: [
      { key: 'name', label: '加工商名称', type: 'text', required: true, full: true, placeholder: '如 星轨精密制造' },
      { key: 'processes', label: '工艺能力', type: 'text', placeholder: 'CNC 加工, 车铣复合, 阳极氧化……' },
      { key: 'contact', label: '联系人', type: 'text', placeholder: '王工' },
      { key: 'phone', label: '联系电话', type: 'text', placeholder: '138****5621' },
      { key: 'status', label: '合作状态', type: 'select', options: simple(MANUFACTURER_STATUSES) },
      { key: 'favorite', label: '收藏为优质供应商', type: 'checkbox', checkLabel: '收藏 · 采购与报价时优先展示', hint: '在标准件/加工件采购与报价清单中优先展示' },
      { key: 'rating', label: '综合评分（0–5）', type: 'number', min: 0, max: 5, step: 0.1 },
      { key: 'onTimeRate', label: '准时交付率（%）', type: 'number', min: 0, max: 100, step: 1 },
      { key: 'leadTimeDays', label: '平均交期（天）', type: 'number', min: 0, step: 1 },
      { key: 'orderCount', label: '累计订单数', type: 'number', min: 0, step: 1 },
      { key: 'totalAmount', label: '累计加工额（元）', type: 'number', min: 0, step: 100 },
      { key: 'note', label: '合作备注', type: 'textarea', full: true, placeholder: '擅长工艺、报价习惯、踩坑记录……' },
    ],
  },
  sponsors: {
    entity: '赞助商', icon: 'handshake', prefix: 'spo',
    defaults: () => ({
      name: '', type: '现金', amount: 0, received: 0, status: '洽谈中',
      contact: '', benefits: '', signedAt: '', dueDate: '', note: '',
    }),
    fields: [
      { key: 'name', label: '赞助商名称', type: 'text', required: true, full: true, placeholder: '企业或品牌名称' },
      { key: 'type', label: '赞助类型', type: 'select', options: simple(['现金', '物资', '技术']) },
      { key: 'status', label: '合作状态', type: 'select', options: simple(SPONSOR_STATUSES) },
      { key: 'amount', label: '承诺金额 / 折价（元）', type: 'number', min: 0, step: 100 },
      { key: 'received', label: '已到账 / 已交付（元）', type: 'number', min: 0, step: 100 },
      { key: 'contact', label: '对接人', type: 'text', placeholder: '姓名 / 职务' },
      { key: 'signedAt', label: '签约日期', type: 'date' },
      { key: 'dueDate', label: '权益 / 款项截止', type: 'date' },
      { key: 'benefits', label: '权益回报', type: 'textarea', full: true, placeholder: '队服 LOGO、机体贴纸、直播口播……' },
      { key: 'note', label: '备注', type: 'textarea', full: true, placeholder: '回款节点、待办、风险……' },
    ],
  },
  settings: {
    entity: '队伍信息', icon: 'flag', prefix: 'team',
    defaults: () => ({
      teamName: 'RoboMaster 战队', season: '2027 赛季', operationsProgress: 58,
      goal: '区域赛 · 八强', motto: '', competitionDate: '',
    }),
    fields: [
      { key: 'teamName', label: '队伍名称', type: 'text', required: true, placeholder: '例如：XX 大学 RoboMaster 战队' },
      { key: 'season', label: '赛季', type: 'text', placeholder: '2027 赛季' },
      { key: 'goal', label: '赛季目标', type: 'text', placeholder: '区域赛 · 八强' },
      { key: 'competitionDate', label: '比赛日 / 倒计时目标日期', type: 'date' },
      { key: 'operationsProgress', label: '队伍运营进度', type: 'range', min: 0, max: 100, step: 1, suffix: '%' },
      { key: 'motto', label: '战队口号', type: 'textarea', full: true, placeholder: '一句话写给整个赛季……' },
    ],
  },
};

function getValue(data, field) {
  if (field.nested) return data?.[field.nested]?.[field.key];
  return data?.[field.key];
}

function setValue(target, field, value) {
  if (field.nested) {
    if (!target[field.nested] || typeof target[field.nested] !== 'object') target[field.nested] = {};
    target[field.nested][field.key] = value;
  } else {
    target[field.key] = value;
  }
}

function renderOptions(field, current) {
  let list = typeof field.options === 'function' ? field.options() : (field.options || []);
  list = list.map((item) => (typeof item === 'string' ? { value: item, label: item } : item));
  if (field.optional && !list.some((item) => item.value === '')) {
    list = [{ value: '', label: field.optionalLabel || '不指定' }, ...list];
  }
  const value = current === undefined || current === null ? '' : String(current);
  if (value && !list.some((item) => String(item.value) === value)) {
    list.push({ value, label: `${value}（当前值）` });
  }
  return list.map((item) => `<option value="${escapeHTML(item.value)}" ${String(item.value) === value ? 'selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
}

function fieldHTML(field, data) {
  const raw = getValue(data, field);
  const value = raw === undefined || raw === null ? '' : raw;
  const id = `f-${field.nested ? `${field.nested}-` : ''}${field.key}`;
  const full = field.full ? ' full' : '';
  const req = field.required ? '<span class="req">*</span>' : '';
  const hint = field.hint ? `<span class="hint">${escapeHTML(field.hint)}</span>` : '';
  const attrs = `id="${id}" data-field="${escapeHTML(field.key)}" data-type="${escapeHTML(field.type || 'text')}"${field.nested ? ` data-nested="${escapeHTML(field.nested)}"` : ''}${field.required ? ' data-required="1"' : ''}`;
  let control = '';
  if (field.type === 'textarea') {
    control = `<textarea class="textarea" ${attrs} rows="${field.rows || 3}" placeholder="${escapeHTML(field.placeholder || '')}"${field.required ? ' required' : ''}>${escapeHTML(value)}</textarea>`;
  } else if (field.type === 'select') {
    control = `<select class="select" ${attrs}>${renderOptions(field, value)}</select>`;
  } else if (field.type === 'range') {
    const min = field.min ?? 0;
    const max = field.max ?? 100;
    const step = field.step ?? 1;
    const n = Math.min(max, Math.max(min, num(value, min)));
    control = `<div class="range-field"><input type="range" ${attrs} min="${min}" max="${max}" step="${step}" value="${n}"><output class="range-output" data-output-for="${id}">${n}${escapeHTML(field.suffix || '')}</output></div>`;
  } else if (field.type === 'checkbox') {
    control = `<label class="check-field" for="${id}"><input type="checkbox" class="checkbox" id="${id}" data-field="${escapeHTML(field.key)}" data-type="checkbox"${value ? ' checked' : ''}><span class="check-track" aria-hidden="true"></span><span class="check-text">${escapeHTML(field.checkLabel || '启用')}</span></label>`;
  } else if (field.type === 'multiselect') {
    const rawList = typeof field.options === 'function' ? field.options() : (field.options || []);
    const items = rawList.map((item) => (typeof item === 'string' ? { value: item, label: item } : item));
    const selected = new Set((Array.isArray(value) ? value : (value ? [value] : [])).map((item) => String(item)));
    control = `<div class="multi-field" ${attrs} role="group" aria-label="${escapeHTML(field.label)}">${items.length ? items.map((item) => `<label class="multi-opt"><input type="checkbox" value="${escapeHTML(item.value)}"${selected.has(String(item.value)) ? ' checked' : ''}><span>${escapeHTML(item.label)}</span></label>`).join('') : '<span class="dim micro">暂无可选项</span>'}</div>`;
  } else {
    const type = field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text';
    const extras = [];
    if (field.placeholder) extras.push(`placeholder="${escapeHTML(field.placeholder)}"`);
    if (field.min !== undefined) extras.push(`min="${field.min}"`);
    if (field.max !== undefined) extras.push(`max="${field.max}"`);
    if (field.step !== undefined) extras.push(`step="${field.step}"`);
    if (field.maxlength) extras.push(`maxlength="${field.maxlength}"`);
    if (field.type === 'number') extras.push('inputmode="decimal"');
    control = `<input class="input" type="${type}" ${attrs} value="${escapeHTML(value)}" ${extras.join(' ')}${field.required ? ' required' : ''} autocomplete="off">`;
  }
  return `<div class="field${full}" data-field-wrap="${escapeHTML(field.key)}" data-label="${escapeHTML(field.label)}"><label class="field-label" for="${id}"><span>${escapeHTML(field.label)}${req}</span>${hint}</label>${control}<div class="field-error">请填写有效的${escapeHTML(field.label)}</div></div>`;
}

export function openRecordForm(collection, options = {}) {
  const schema = SCHEMAS[collection];
  if (!schema) throw new Error(`没有为 ${collection} 定义表单`);
  const opts = typeof options === 'string' ? { id: options } : (options || {});
  const list = state.data[collection] || [];
  const existing = opts.record || (opts.id ? list.find((item) => item.id === opts.id) : null);
  const id = existing?.id || opts.id || uid(schema.prefix);
  const base = { ...schema.defaults(), ...(existing || {}), ...(opts.defaults || {}) };
  if (base.progress && typeof base.progress === 'object') base.progress = { ...base.progress };
  const isEdit = Boolean(existing);
  const title = opts.title || `${isEdit ? '编辑' : '新增'}${schema.entity}`;
  const subtitle = opts.subtitle || (isEdit ? '修改后立即生效，并进入同步队列' : `新建${schema.entity} · 数据保存在本地`);
  const body = `<form id="entity-form" novalidate><div class="form-grid">${schema.fields.map((field) => fieldHTML(field, base)).join('')}</div></form>`;
  const footer = `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="entity-form" class="btn primary" data-form-submit>${icon('save', 15)}保存</button>`;
  let modal;
  modal = openModal({
    title,
    subtitle,
    iconName: schema.icon,
    size: opts.size || (schema.fields.length > 9 ? 'lg' : ''),
    body,
    footer,
    onMount(el) {
      const form = el.querySelector('#entity-form');
      form.addEventListener('input', (event) => {
        const target = event.target;
        if (target.matches('input[type="range"]')) {
          const output = el.querySelector(`[data-output-for="${target.id}"]`);
          if (output) output.textContent = `${target.value}${target.dataset.suffix || ''}`;
        }
        const wrap = target.closest('.field');
        if (wrap) wrap.classList.remove('invalid');
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        await submitForm({ collection, schema, base, id, modal, el, opts });
      });
    },
  });
  // Range outputs need the field suffix on each input
  for (const field of schema.fields) {
    if (field.type !== 'range') continue;
    const input = modal.querySelector(`[data-field="${field.key}"]${field.nested ? `[data-nested="${field.nested}"]` : ''}`);
    if (input) input.dataset.suffix = field.suffix || '';
  }
  return modal;
}

async function submitForm({ collection, schema, base, id, modal, el, opts }) {
  const form = el.querySelector('#entity-form');
  const submit = el.querySelector('[data-form-submit]');
  const next = { ...base, id };
  let firstInvalid = null;
  for (const field of schema.fields) {
    const selector = `[data-field="${field.key}"]${field.nested ? `[data-nested="${field.nested}"]` : ''}`;
    const input = form.querySelector(selector);
    if (!input) continue;
    const wrap = input.closest('.field');
    if (wrap) wrap.classList.remove('invalid');
    let value;
    if (field.type === 'range') value = Math.round(num(input.value, field.min ?? 0));
    else if (field.type === 'checkbox') value = Boolean(input.checked);
    else if (field.type === 'multiselect') {
      value = Array.from(input.querySelectorAll('input[type="checkbox"]:checked')).map((item) => item.value);
    }
    else if (field.type === 'number') {
      value = input.value === '' ? '' : Number(input.value);
      if (input.value !== '' && !Number.isFinite(value)) value = NaN;
    } else {
      value = String(input.value ?? '').trim();
    }
    let invalid = false;
    if (field.required && field.type !== 'checkbox' && field.type !== 'multiselect') {
      if (value === '' || value === null || value === undefined || Number.isNaN(value)) invalid = true;
    }
    if (field.type === 'multiselect' && field.required && Array.isArray(value) && value.length === 0) invalid = true;
    if (!invalid && field.type === 'number' && value !== '' && value !== undefined) {
      if (Number.isNaN(value)) invalid = true;
      if (field.min !== undefined && value < field.min) invalid = true;
      if (field.max !== undefined && value > field.max) invalid = true;
      if (field.min !== undefined && field.min > 0 && value === 0) invalid = true;
    }
    if (!invalid && field.required && (field.type === 'text' || field.type === 'textarea') && !value) invalid = true;
    if (invalid) {
      if (wrap) wrap.classList.add('invalid');
      if (!firstInvalid) firstInvalid = input;
      continue;
    }
    if (field.type === 'number') {
      value = value === '' || value === undefined ? 0 : value;
    }
    setValue(next, field, value);
  }
  if (firstInvalid) {
    firstInvalid.focus();
    toast('还有必填项未完成，请检查标红的字段', 'warning');
    return;
  }
  if (collection === 'tasks' && next.status === '已完成') next.progress = 100;
  if (collection === 'tasks') {
    const assignees = Array.isArray(next.assigneeIds) ? next.assigneeIds.filter(Boolean) : [];
    next.assigneeIds = assignees;
    next.ownerId = assignees[0] || '';
    // moduleId 选项值格式为 vehicleId::moduleId；保存为纯 moduleId
    if (typeof next.moduleId === 'string' && next.moduleId.includes('::')) {
      next.moduleId = next.moduleId.split('::')[1] || '';
    }
  }
  if (collection === 'vehicles') {
    const owners = Array.isArray(next.ownerIds) ? next.ownerIds.filter(Boolean) : [];
    next.ownerIds = owners;
    next.ownerId = owners[0] || '';
  }
  if (collection === 'transactions' || collection === 'reimbursements') {
    next.amount = Math.round(num(next.amount) * 100) / 100;
  }
  submit.disabled = true;
  submit.classList.add('is-loading');
  const original = submit.innerHTML;
  submit.innerHTML = `${icon('refresh', 15)}保存中…`;
  try {
    await saveRecord(collection, id, next);
    toast(`${schema.entity}已保存`, 'success');
    modal.close();
    if (typeof opts.onSaved === 'function') opts.onSaved(next);
  } catch (error) {
    toast(error?.message || '保存失败，请稍后再试', 'error');
    submit.disabled = false;
    submit.classList.remove('is-loading');
    submit.innerHTML = original;
  }
}

export function hasForm(collection) {
  return Boolean(SCHEMAS[collection]);
}
