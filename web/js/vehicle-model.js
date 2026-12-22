// 车辆采购、预算、在编维护的纯函数模型（零依赖，可在 Node 与浏览器直接 import）

export const VEHICLE_SERVICE_STATUSES = ['待命中', '调试中', '维护中', '退役'];

export const SERVICE_STATUS_META = {
  待命中: {
    tone: 'success',
    icon: 'checkCircle',
    label: '待命中',
    desc: '车辆已完成在编，可随时投入训练或比赛',
  },
  调试中: {
    tone: 'info',
    icon: 'activity',
    label: '调试中',
    desc: '正在联调参数、测试性能或排查问题',
  },
  维护中: {
    tone: 'warning',
    icon: 'wrench',
    label: '维护中',
    desc: '正在进行检修、更换零件或升级改造',
  },
  退役: {
    tone: 'neutral',
    icon: 'power',
    label: '退役',
    desc: '已退出当前赛季或停止使用',
  },
};

export const CNC_QUOTE_SITES = [
  {
    id: 'quanzhou',
    name: '铨洲智造',
    url: 'https://www.gy2025.com/',
    tag: '5 秒在线报价',
    desc: 'CNC 精密零件 / 车削自动化零件在线定制',
  },
  {
    id: 'xcnc',
    name: 'XCNC 极限智造',
    url: 'https://www.x-cnc.com/',
    tag: '上传 STEP 自动报价',
    desc: 'CNC 机加 / 钣金在线报价',
  },
  {
    id: 'jlc',
    name: '嘉立创 CNC',
    url: 'https://www.jlc-cnc.com/cncOrder/',
    tag: '一件起订',
    desc: 'CNC / 钣金 / 3D 打印快速打样',
  },
  {
    id: 'mohou',
    name: '魔猴网',
    url: 'https://www.mohou.com/cnc',
    tag: '即时估价',
    desc: '在线 CNC 加工与报价',
  },
  {
    id: 'yuhe',
    name: '裕禾智造',
    url: 'https://yungc.com/zh-cn/quote/cnc-machining/',
    tag: 'STEP/STP 估价',
    desc: '上传图纸获取价格、交期与 DFM 建议',
  },
  {
    id: 'cnc71',
    name: 'CNC71',
    url: 'https://services.cnc71.com/zh/quote/online',
    tag: '浏览器内建模报价',
    desc: '在线绘制零件并查看参考价格',
  },
];

// 图标名均来自 web/js/icons.js（link / wrench 均为现有图标）
export const PART_KINDS = {
  standard: {
    key: 'standard',
    label: '标准件',
    field: 'standardParts',
    icon: 'link',
    desc: '轴承、螺栓、电机等外购标准件',
  },
  machined: {
    key: 'machined',
    label: '加工件',
    field: 'machinedParts',
    icon: 'wrench',
    desc: 'CNC、钣金等定制加工件',
  },
};

const SERVICE_STATUS_SET = new Set(VEHICLE_SERVICE_STATUSES);
const VEHICLE_DIMENSIONS = ['mechanical', 'electrical', 'algorithm', 'hardware'];

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  if (value === null || value === undefined) return '';
  try {
    return String(value).trim();
  } catch (_) {
    return '';
  }
}

function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

// 两位小数四舍五入（按绝对值处理负数，避免 1.005 这类二进制浮点尾差）
function round2(value) {
  const n = toFiniteNumber(value, 0);
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  let shifted = Number(`${abs}e2`);
  if (!Number.isFinite(shifted)) shifted = abs * 100;
  const rounded = Math.round(shifted);
  let result = Number(`${rounded}e-2`);
  if (!Number.isFinite(result)) result = rounded / 100;
  if (result === 0) return 0;
  return sign * result;
}

function formatLocalDate(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveToday(value = '') {
  if (value instanceof Date) return formatLocalDate(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  } else if (value && typeof value === 'object') {
    const nested = text(value.today);
    if (nested) return nested;
  }
  return formatLocalDate(new Date());
}

function hashText(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

function formatMoney(value) {
  const n = round2(value);
  const sign = n < 0 ? '-' : '';
  return `${sign}¥${Math.abs(n).toFixed(2)}`;
}

function compareLocale(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  try {
    return sa.localeCompare(sb, 'zh-Hans-CN');
  } catch (_) {
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
}

function normalizeStatusLog(value) {
  const result = [];
  for (const item of asArray(value)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const status = text(item.status);
    if (!SERVICE_STATUS_SET.has(status)) continue;
    result.push({
      at: text(item.at),
      status,
      note: text(item.note),
    });
  }
  return result.slice(-30);
}

function normalizePartList(value, kind) {
  const result = [];
  const list = asArray(value);
  for (let index = 0; index < list.length; index += 1) {
    const raw = list[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    result.push(normalizePart(raw, kind, { index }));
  }
  return result;
}

// 车辆四维进度平均（四舍五入，0-100）；若车辆已配置模块则取模块手工进度均值（任务驱动请用 vehicleOverallWithTasks）
export function vehicleOverall(vehicle) {
  const source = asObject(vehicle);
  const modules = normalizeModules(source.modules);
  if (modules.length) {
    const sum = modules.reduce((acc, item) => acc + item.progress, 0);
    return Math.round(sum / modules.length);
  }
  const progress = asObject(source.progress);
  let sum = 0;
  for (const key of VEHICLE_DIMENSIONS) {
    const value = toFiniteNumber(progress[key], 0);
    sum += Math.min(100, Math.max(0, value));
  }
  return Math.round(sum / VEHICLE_DIMENSIONS.length);
}

// 规范化单个零件（标准件/加工件通用）
export function normalizePart(raw, kind = 'standard', options = {}) {
  const source = asObject(raw);
  const opts = asObject(options);
  const kindKey = text(kind) || 'standard';

  const qtyRaw = toFiniteNumber(source.qty, NaN);
  const qty = Number.isFinite(qtyRaw) ? Math.max(0, Math.round(qtyRaw)) : 1;
  const unitPriceRaw = toFiniteNumber(source.unitPrice, 0);
  const unitPrice = round2(Math.max(0, unitPriceRaw));

  const part = {
    id: text(source.id),
    name: text(source.name) || '未命名零件',
    spec: text(source.spec),
    qty,
    unitPrice,
    supplierId: text(source.supplierId),
    supplierName: text(source.supplierName),
    link: text(source.link),
    note: text(source.note),
    reimbId: text(source.reimbId),
    txnId: text(source.txnId),
    purchased: source.purchased === true,
  };

  if (!part.id) {
    const indexPart = opts.index === undefined || opts.index === null ? '' : String(opts.index);
    const signature = [
      kindKey,
      part.name,
      part.spec,
      part.qty,
      part.unitPrice,
      part.supplierId,
      part.supplierName,
      part.link,
      part.note,
      indexPart,
    ].join('|');
    const prefix = text(opts.idPrefix) || 'part-';
    part.id = text(opts.id) || `${prefix}${hashText(signature)}`;
  }

  return part;
}

// 规范化车辆扩展字段（返回新对象，不修改入参）
export function normalizeVehicleExtended(vehicle, today = '', tasks = undefined) {
  const source = asObject(vehicle);
  const day = resolveToday(today);
  const overall = tasks === undefined || tasks === null
    ? vehicleOverall(source)
    : vehicleOverallWithTasks(source, tasks);

  const budget = round2(Math.max(0, toFiniteNumber(source.budget, 0)));
  const standardParts = normalizePartList(source.standardParts, 'standard');
  const machinedParts = normalizePartList(source.machinedParts, 'machined');
  const batchQuoteTotal = round2(Math.max(0, toFiniteNumber(source.batchQuoteTotal, 0)));
  const batchQuoteNote = text(source.batchQuoteNote);

  const wasCommissioned = source.commissioned === true;
  const reachedFullProgress = overall >= 100;
  const commissioned = wasCommissioned || reachedFullProgress;

  let commissionedAt = text(source.commissionedAt);
  if (reachedFullProgress && !commissionedAt) commissionedAt = day;

  const rawStatus = text(source.serviceStatus);
  const validStatus = SERVICE_STATUS_SET.has(rawStatus) ? rawStatus : '';
  const serviceStatus = commissioned ? (validStatus || '待命中') : validStatus;

  const statusLog = normalizeStatusLog(source.statusLog);
  const legacyOwnerId = text(source.ownerId);
  const hasOwnerIds = Array.isArray(source.ownerIds);
  const rawOwnerIds = hasOwnerIds ? source.ownerIds.map((id) => text(id)).filter(Boolean) : [];
  const ownerIds = hasOwnerIds ? [...new Set(rawOwnerIds)] : (legacyOwnerId ? [legacyOwnerId] : []);
  const ownerId = hasOwnerIds ? (ownerIds[0] || '') : legacyOwnerId;
  const modules = normalizeModules(source.modules);
  const checklist = normalizeChecklist(source.checklist);

  return {
    ...source,
    ownerId,
    ownerIds,
    modules,
    checklist,
    budget,
    standardParts,
    machinedParts,
    batchQuoteTotal,
    batchQuoteNote,
    commissioned,
    commissionedAt,
    serviceStatus,
    statusLog,
  };
}

// 记录一次状态变更（仅正式在编车辆允许）
export function recordStatusChange(vehicle, nextStatus, note = '', at = '') {
  const normalized = normalizeVehicleExtended(vehicle);
  const status = text(nextStatus);
  if (!normalized.commissioned || !SERVICE_STATUS_SET.has(status)) {
    return { vehicle, changed: false, log: null };
  }

  const stamp = text(at) || new Date().toISOString();
  const entry = { at: stamp, status, note: text(note) };
  const statusLog = [...normalized.statusLog, entry].slice(-30);

  return {
    vehicle: {
      ...normalized,
      serviceStatus: status,
      statusChangedAt: stamp,
      statusLog,
    },
    changed: true,
    log: entry,
  };
}

// 解析零件供应商/加工商
export function resolvePartSupplier(part, manufacturers = []) {
  const source = asObject(part);
  const supplierId = text(source.supplierId);
  const fallbackName = text(source.supplierName);
  const list = asArray(manufacturers);

  let matched = null;
  if (supplierId) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (text(item.id) === supplierId) {
        matched = item;
        break;
      }
    }
  }

  if (matched) {
    return {
      id: text(matched.id),
      name: text(matched.name) || fallbackName || '未指定供应商',
      favorite: matched.favorite === true,
      rating: toFiniteNumber(matched.rating, 0),
      status: text(matched.status),
      matched: true,
    };
  }

  return {
    id: supplierId,
    name: fallbackName || '未指定供应商',
    favorite: false,
    rating: 0,
    status: '',
    matched: false,
  };
}

function buildPartBucket(parts, kind, manufacturers) {
  const items = [];
  const entries = [];
  let qty = 0;
  let total = 0;

  for (const part of parts) {
    const supplier = resolvePartSupplier(part, manufacturers);
    const subtotal = round2(part.qty * part.unitPrice);
    const item = {
      ...part,
      supplierId: supplier.id,
      supplierName: supplier.name,
      supplierFavorite: supplier.favorite,
      subtotal,
    };
    items.push(item);
    entries.push({ kind, item, supplier });
    qty += item.qty;
    total += subtotal;
  }

  return {
    bucket: { items, count: items.length, qty, total: round2(total) },
    entries,
  };
}

// 采购汇总
export function partsSummary(vehicle, manufacturers = []) {
  const normalized = normalizeVehicleExtended(vehicle);
  const list = asArray(manufacturers);

  const standardBuilt = buildPartBucket(normalized.standardParts, 'standard', list);
  const machinedBuilt = buildPartBucket(normalized.machinedParts, 'machined', list);
  const standard = standardBuilt.bucket;
  const machined = machinedBuilt.bucket;

  const standardTotal = standard.total;
  const machinedTotal = machined.total;
  const total = round2(standardTotal + machinedTotal);
  const qty = standard.qty + machined.qty;

  const groupMap = new Map();
  for (const entry of [...standardBuilt.entries, ...machinedBuilt.entries]) {
    const { kind, item, supplier } = entry;
    const key = supplier.id || supplier.name || '未指定供应商';
    let group = groupMap.get(key);
    if (!group) {
      group = {
        key,
        supplierId: supplier.id,
        name: supplier.name,
        favorite: supplier.favorite,
        rating: supplier.rating,
        status: supplier.status,
        standardTotal: 0,
        machinedTotal: 0,
        total: 0,
        qty: 0,
        items: [],
      };
      groupMap.set(key, group);
    }
    if (kind === 'standard') {
      group.standardTotal = round2(group.standardTotal + item.subtotal);
    } else {
      group.machinedTotal = round2(group.machinedTotal + item.subtotal);
    }
    group.qty += item.qty;
    group.items.push({ kind, ...item });
  }

  const groups = [...groupMap.values()];
  for (const group of groups) {
    group.total = round2(group.standardTotal + group.machinedTotal);
  }
  groups.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (b.total !== a.total) return b.total - a.total;
    const byName = compareLocale(a.name, b.name);
    if (byName !== 0) return byName;
    return compareLocale(a.key, b.key);
  });

  const favorites = list.filter((item) => item && typeof item === 'object' && item.favorite === true);
  const batchQuoteTotal = normalized.batchQuoteTotal > 0 ? normalized.batchQuoteTotal : 0;
  const batchQuoteNote = normalized.batchQuoteNote;
  const quotedTotal = batchQuoteTotal > 0 ? batchQuoteTotal : total;
  const savings = round2(total - quotedTotal);

  return {
    standard,
    machined,
    standardTotal,
    machinedTotal,
    total,
    qty,
    groups,
    favorites,
    batchQuoteTotal,
    batchQuoteNote,
    quotedTotal,
    savings,
  };
}

/* --------------------------------------------------------------------------
   出赛检录清单（挂在 vehicles.checklist[]，按模板补齐、不新增同步集合）
   -------------------------------------------------------------------------- */

export const PRE_MATCH_CHECKLIST_TEMPLATE = Object.freeze([
  { id: 'battery-ready', label: '电池满电并携带备用电池', group: '电控' },
  { id: 'power-wiring', label: '电源线束与急停开关检查正常', group: '电控' },
  { id: 'motor-test', label: '底盘电机与轮组运转测试通过', group: '机械' },
  { id: 'fastener-check', label: '整车螺丝紧固与防松检查完成', group: '机械' },
  { id: 'gimbal-limit', label: '云台限位与机械干涉检查通过', group: '机械' },
  { id: 'shooter-test', label: '发射机构与供弹测试通过', group: '机械' },
  { id: 'armor-referee', label: '装甲板与裁判系统模块固定牢靠', group: '硬件' },
  { id: 'referee-link', label: '裁判系统供电、灯效与连接正常', group: '硬件' },
  { id: 'vision-calibration', label: '视觉自瞄参数与相机标定复核', group: '算法' },
  { id: 'serial-link', label: '主控与视觉串口通信联调通过', group: '算法' },
  { id: 'spare-kit', label: '备件、工具与耗材打包齐备', group: '运营' },
  { id: 'match-docs', label: '证件、检录表与赛程确认完成', group: '运营' },
].map((item) => Object.freeze(item)));

// 规范化检录清单：忽略非法项、按 id 去重合并勾选状态
export function normalizeChecklist(list) {
  const result = [];
  const byId = new Map();
  const usedIds = new Set();
  for (const raw of asArray(list)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rawId = text(raw.id);
    const label = text(raw.label);
    if (!rawId && !label) continue;
    let id = rawId;
    if (!id) {
      let n = result.length + 1;
      while (usedIds.has(`item-${n}`)) n += 1;
      id = `item-${n}`;
    }
    const done = raw.done === true || raw.checked === true;
    const group = text(raw.group);
    const existing = byId.get(id);
    if (existing) {
      if (done) existing.done = true;
      if (!existing.label && label) existing.label = label;
      if (!existing.group && group) existing.group = group;
      continue;
    }
    const item = { id, label: label || '检查项', group, done };
    usedIds.add(id);
    byId.set(id, item);
    result.push(item);
  }
  return result;
}

// 为车辆补齐/合并出赛检录模板：保留已有勾选状态并追加模板外自定义项（不修改入参）
export function ensureChecklist(vehicle) {
  const source = asObject(vehicle);
  const existing = normalizeChecklist(source.checklist);
  const byId = new Map(existing.map((item) => [item.id, item]));
  const merged = [];
  const seen = new Set();
  for (const tpl of PRE_MATCH_CHECKLIST_TEMPLATE) {
    const prev = byId.get(tpl.id);
    merged.push({
      id: tpl.id,
      label: tpl.label,
      group: tpl.group,
      done: prev ? prev.done === true : false,
    });
    seen.add(tpl.id);
  }
  for (const item of existing) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push({ ...item });
  }
  return { ...source, checklist: merged };
}

export function checklistStats(list) {
  const items = normalizeChecklist(list);
  const total = items.length;
  const done = items.filter((item) => item.done).length;
  const pending = total - done;
  const rate = total > 0 ? Math.round((done / total) * 100) : 0;
  return { total, done, pending, rate, complete: total > 0 && done === total };
}

function isLinkedPurchasePart(part) {
  if (!part || typeof part !== 'object') return false;
  return part.purchased === true || text(part.reimbId) !== '' || text(part.txnId) !== '';
}

function isPendingReimbursementStatus(status) {
  const value = text(status);
  return value !== '已打款' && value !== '已驳回';
}

// 车辆预算汇总：已用 = 支出流水 + 在途报销；采购预估剔除已采购/已关联报销或流水的零件，避免重复计入
export function vehicleFinance(vehicle, transactions = [], reimbursements = []) {
  const source = asObject(vehicle);
  const summary = partsSummary(source);
  const budget = round2(Math.max(0, toFiniteNumber(source.budget, 0)));
  const vehicleId = text(source.id);

  let spentRaw = 0;
  if (vehicleId) {
    for (const transaction of asArray(transactions)) {
      if (!transaction || typeof transaction !== 'object') continue;
      if (text(transaction.type) !== '支出') continue;
      if (text(transaction.vehicleId) !== vehicleId) continue;
      spentRaw += toFiniteNumber(transaction.amount, 0);
    }
  }

  const spent = round2(spentRaw);

  let pendingRaw = 0;
  if (vehicleId) {
    for (const reimbursement of asArray(reimbursements)) {
      if (!reimbursement || typeof reimbursement !== 'object') continue;
      if (text(reimbursement.vehicleId) !== vehicleId) continue;
      if (!isPendingReimbursementStatus(reimbursement.status)) continue;
      pendingRaw += toFiniteNumber(reimbursement.amount, 0);
    }
  }
  const pending = round2(pendingRaw);
  const used = round2(spent + pending);

  const estimateParts = (bucket) => {
    let total = 0;
    for (const item of asArray(bucket?.items)) {
      if (isLinkedPurchasePart(item)) continue;
      total += toFiniteNumber(item.subtotal, 0);
    }
    return round2(total);
  };
  const partsStandard = estimateParts(summary.standard);
  const partsMachined = estimateParts(summary.machined);
  const partsTotal = round2(partsStandard + partsMachined);
  const committed = round2(used + partsTotal);
  const remaining = round2(budget - used);
  const estimatedRemaining = round2(budget - committed);
  const usageRate = budget > 0 ? Math.round((committed / budget) * 100) : 0;

  return {
    budget,
    spent,
    pending,
    used,
    partsStandard,
    partsMachined,
    partsTotal,
    committed,
    remaining,
    estimatedRemaining,
    usageRate,
  };
}

// 车辆关联任务统计
export function vehicleTaskStats(vehicle, tasks = [], today = '') {
  const source = asObject(vehicle);
  const vehicleId = text(source.id);
  const result = { total: 0, done: 0, doing: 0, overdue: 0, completionRate: 0 };
  if (!vehicleId) return result;

  const todayText = resolveToday(today);
  for (const task of asArray(tasks)) {
    if (!task || typeof task !== 'object') continue;
    if (text(task.vehicleId) !== vehicleId) continue;
    result.total += 1;
    const status = text(task.status);
    if (status === '已完成') {
      result.done += 1;
    } else if (status === '进行中') {
      result.doing += 1;
    }
    if (status !== '已完成') {
      const dueDate = text(task.dueDate);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate < todayText) result.overdue += 1;
    }
  }

  result.completionRate = result.total > 0 ? Math.round((result.done / result.total) * 100) : 0;
  return result;
}

// 生成可直接复制发送的整批询价清单文本
export function quoteText(vehicle, summary) {
  const source = asObject(vehicle);
  const vehicleName = text(source.name) || '未命名车辆';
  const data = summary && typeof summary === 'object' && Array.isArray(summary.groups)
    ? summary
    : partsSummary(source);
  const groups = asArray(data.groups);
  const lines = [`${vehicleName} · 整批询价清单`, ''];

  let summedQty = 0;
  let summedTotal = 0;

  if (!groups.length) {
    lines.push('（暂无零件明细）', '');
  }

  groups.forEach((rawGroup, groupIndex) => {
    const group = asObject(rawGroup);
    const supplierName = text(group.name) || '未指定供应商';
    const favoriteTag = group.favorite === true ? '（优质供应商）' : '';
    lines.push(`${groupIndex + 1}. ${supplierName}${favoriteTag}`);

    const items = asArray(group.items);
    let groupQty = 0;
    let groupAmount = 0;

    if (!items.length) {
      lines.push('  （暂无零件）');
    } else {
      items.forEach((rawItem, itemIndex) => {
        const item = asObject(rawItem);
        const kindKey = text(item.kind);
        const kindLabel = PART_KINDS[kindKey]?.label || kindKey || '零件';
        const partName = text(item.name) || '未命名零件';
        const spec = text(item.spec);
        const qty = Math.max(0, Math.round(toFiniteNumber(item.qty, 0)));
        const unitPrice = round2(Math.max(0, toFiniteNumber(item.unitPrice, 0)));
        const rawSubtotal = toFiniteNumber(item.subtotal, NaN);
        const subtotal = Number.isFinite(rawSubtotal) ? round2(rawSubtotal) : round2(qty * unitPrice);

        let line = `  ${itemIndex + 1}) [${kindLabel}] ${partName}`;
        if (spec) line += `（规格：${spec}）`;
        line += ` 数量 ${qty} × 单价 ${formatMoney(unitPrice)} = ${formatMoney(subtotal)}`;
        const note = text(item.note);
        if (note) line += ` · 备注：${note}`;
        lines.push(line);

        groupQty += qty;
        groupAmount += subtotal;
      });
    }

    const groupQtyRaw = toFiniteNumber(group.qty, NaN);
    const shownGroupQty = Number.isFinite(groupQtyRaw) ? Math.max(0, Math.round(groupQtyRaw)) : groupQty;
    const groupTotalRaw = toFiniteNumber(group.total, NaN);
    const shownGroupTotal = Number.isFinite(groupTotalRaw) ? round2(groupTotalRaw) : round2(groupAmount);

    lines.push(`  本组小计：数量 ${shownGroupQty} 件 · ${formatMoney(shownGroupTotal)}`);
    lines.push('');
    summedQty += shownGroupQty;
    summedTotal += shownGroupTotal;
  });

  const qtyRaw = toFiniteNumber(data.qty, NaN);
  const totalQty = Number.isFinite(qtyRaw) ? Math.max(0, Math.round(qtyRaw)) : summedQty;
  const totalRaw = toFiniteNumber(data.total, NaN);
  const total = Number.isFinite(totalRaw) ? round2(totalRaw) : round2(summedTotal);

  lines.push(`整车合计：数量 ${totalQty} 件 · ${formatMoney(total)}`);

  const batchQuoteTotal = Math.max(0, round2(toFiniteNumber(data.batchQuoteTotal, 0)));
  if (batchQuoteTotal > 0) {
    const savings = round2(total - batchQuoteTotal);
    lines.push(`议价总价：${formatMoney(batchQuoteTotal)}`);
    lines.push(`节省额：${formatMoney(savings)}`);
  }

  return lines.join('\n');
}

/* --------------------------------------------------------------------------
   车辆外观个性化：图标与主题色（自定义每辆车图标）
   -------------------------------------------------------------------------- */

export const VEHICLE_ICON_OPTIONS = [
  { id: 'car', name: '赛车' },
  { id: 'shield', name: '盾牌' },
  { id: 'target', name: '准星' },
  { id: 'rocket', name: '火箭' },
  { id: 'wrench', name: '扳手' },
  { id: 'cpu', name: '芯片' },
  { id: 'zap', name: '闪电' },
  { id: 'cube', name: '立方体' },
  { id: 'layers', name: '层叠' },
  { id: 'radar', name: '雷达' },
  { id: 'flag', name: '旗帜' },
  { id: 'star', name: '星标' },
  { id: 'pin', name: '定位' },
  { id: 'activity', name: '脉冲' },
  { id: 'printer', name: '打印' },
  { id: 'globe', name: '地球' },
];

export const VEHICLE_TONE_OPTIONS = [
  { id: 'accent', name: '天青蓝', color: 'var(--accent)' },
  { id: 'violet', name: '星云紫', color: 'var(--violet)' },
  { id: 'cyan', name: '极光青', color: 'var(--cyan)' },
  { id: 'amber', name: '熔岩橙', color: 'var(--amber)' },
  { id: 'pink', name: '霓虹粉', color: 'var(--pink)' },
  { id: 'success', name: '极光绿', color: 'var(--success)' },
];

const VEHICLE_TYPE_VISUALS = {
  重装: { icon: 'shield', tone: 'amber' },
  英雄: { icon: 'shield', tone: 'accent' },
  步兵: { icon: 'target', tone: 'cyan' },
  哨兵: { icon: 'radar', tone: 'violet' },
  雷达: { icon: 'activity', tone: 'success' },
  飞镖: { icon: 'flag', tone: 'accent' },
  工程: { icon: 'wrench', tone: 'amber' },
  空中: { icon: 'rocket', tone: 'pink' },
  自定义: { icon: 'car', tone: 'accent' },
};

// 返回车辆展示用图标/主题色/颜色值：优先车辆自定义 icon/tone，缺省按车型映射
export function vehicleVisual(vehicle) {
  const source = asObject(vehicle);
  const rawIcon = text(source.icon);
  const rawTone = text(source.tone);
  const iconOption = VEHICLE_ICON_OPTIONS.find((item) => item.id === rawIcon);
  const toneOption = VEHICLE_TONE_OPTIONS.find((item) => item.id === rawTone);
  const fallback = VEHICLE_TYPE_VISUALS[text(source.type)] || { icon: 'car', tone: 'accent' };
  const tone = toneOption ? toneOption.id : fallback.tone;
  const toneMeta = VEHICLE_TONE_OPTIONS.find((item) => item.id === tone) || VEHICLE_TONE_OPTIONS[0];
  return {
    icon: iconOption ? iconOption.id : fallback.icon,
    tone,
    color: toneMeta.color,
  };
}

/* --------------------------------------------------------------------------
   车辆进度模块（底盘 / 云台 / 导航 / 镖架 / 镖体，可自定义）与多负责人任务
   -------------------------------------------------------------------------- */

export const VEHICLE_MODULE_TEMPLATES = {
  重装: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  步兵: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  哨兵: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }, { id: 'navigation', name: '导航' }],
  雷达: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  空中: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  飞镖: [{ id: 'dart-frame', name: '镖架' }, { id: 'dart-body', name: '镖体' }],
  自定义: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  英雄: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
  工程: [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }],
};

export function defaultModulesForType(type) {
  const list = VEHICLE_MODULE_TEMPLATES[text(type)] || VEHICLE_MODULE_TEMPLATES.自定义;
  return list.map((item) => ({ id: item.id, name: item.name, progress: 0 }));
}

export function normalizeModules(value) {
  const result = [];
  const seen = new Set();
  const list = asArray(value);
  for (let index = 0; index < list.length && result.length < 12; index += 1) {
    const raw = list[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    let id = text(raw.id) || `mod-${index + 1}`;
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    result.push({
      id,
      name: text(raw.name) || `模块 ${index + 1}`,
      progress: Math.min(100, Math.max(0, Math.round(toFiniteNumber(raw.progress, 0)))),
    });
  }
  return result;
}

export function taskAssigneeIds(task) {
  const source = asObject(task);
  const ids = asArray(source.assigneeIds).map((id) => text(id)).filter(Boolean);
  if (ids.length) return [...new Set(ids)];
  const legacy = text(source.ownerId);
  return legacy ? [legacy] : [];
}

// 某任务所属车辆 = task.vehicleId；模块 = task.moduleId
export function vehicleModuleRows(vehicle, tasks = []) {
  const source = asObject(vehicle);
  const modules = normalizeModules(source.modules);
  if (!modules.length) return [];
  const list = asArray(tasks).filter((task) => task && task.vehicleId === source.id);
  return modules.map((module) => {
    const moduleTasks = list
      .filter((task) => text(task.moduleId) === module.id)
      .slice()
      .sort((a, b) => {
        const order = { 进行中: 0, 待验收: 1, 受阻: 2, 待开始: 3, 已完成: 4 };
        const rank = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        if (rank) return rank;
        return String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));
      });
    const taskProgress = moduleTasks.length
      ? Math.round(moduleTasks.reduce((sum, task) => sum + Math.min(100, Math.max(0, toFiniteNumber(task.progress, 0))), 0) / moduleTasks.length)
      : null;
    return {
      id: module.id,
      name: module.name,
      manualProgress: module.progress,
      progress: taskProgress === null ? module.progress : taskProgress,
      drivenByTasks: taskProgress !== null,
      taskCount: moduleTasks.length,
      doneCount: moduleTasks.filter((task) => task.status === '已完成').length,
      tasks: moduleTasks,
    };
  });
}

export function vehicleOverallWithTasks(vehicle, tasks = []) {
  const source = asObject(vehicle);
  const rows = vehicleModuleRows(source, tasks);
  if (!rows.length) return vehicleOverall(source);
  return Math.round(rows.reduce((sum, row) => sum + row.progress, 0) / rows.length);
}

// 用于队伍/看板四维口径：模块车辆按任务组别（机械/电控/算法/硬件）派生；旧车辆沿用 progress 四维
export function vehicleCategoryDims(vehicle, tasks = []) {
  const source = asObject(vehicle);
  const modules = normalizeModules(source.modules);
  if (!modules.length) {
    const progress = asObject(source.progress);
    const out = {};
    for (const key of VEHICLE_DIMENSIONS) out[key] = Math.min(100, Math.max(0, Math.round(toFiniteNumber(progress[key], 0))));
    return out;
  }
  const dimCategories = {
    mechanical: '机械', electrical: '电控', algorithm: '算法', hardware: '硬件',
  };
  const vehicleTasks = asArray(tasks).filter((task) => task && task.vehicleId === source.id);
  const fallback = vehicleOverallWithTasks(source, tasks);
  const out = {};
  for (const key of VEHICLE_DIMENSIONS) {
    const category = dimCategories[key];
    const matched = vehicleTasks.filter((task) => text(task.category) === category);
    out[key] = matched.length
      ? Math.round(matched.reduce((sum, task) => sum + Math.min(100, Math.max(0, toFiniteNumber(task.progress, 0))), 0) / matched.length)
      : fallback;
  }
  return out;
}
