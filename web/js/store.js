import { api } from './api.js';
import { computeSummary } from './domain.js';
import {
  checklistStats, defaultModulesForType, ensureChecklist, normalizeChecklist, normalizeModules,
  normalizeVehicleExtended, vehicleOverallWithTasks,
} from './vehicle-model.js';
import {
  COLLECTIONS, clamp, num, round, taskAssigneeIds, todayISO, uid,
} from './utils.js';

const SEASON_SCOPED = ['vehicles', 'tasks', 'members', 'budgets', 'transactions', 'reimbursements', 'projects', 'manufacturers', 'sponsors'];
const TASK_GRANULARITIES = ['day', 'week', 'month', 'season'];
export const DEFAULT_SEASON_ID = 'season-default';

function normalizeTags(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))];
  }
  if (typeof value === 'string' && value.trim()) {
    return [...new Set(value.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean))];
  }
  return [];
}

function emptyCollections() {
  return Object.fromEntries(COLLECTIONS.map((name) => [name, []]));
}

export const state = {
  mode: 'local',
  version: '',
  now: null,
  rawData: emptyCollections(),
  data: emptyCollections(),
  localSettings: {},
  capabilities: {},
  status: {},
  summary: computeSummary({}),
  loaded: false,
  user: null,
  userPrefs: {},
  auth: null,
  seasons: [],
  activeSeasonId: DEFAULT_SEASON_ID,
  viewSeasonId: '',
  viewSeasonName: '',
  viewingArchive: false,
};

let lastActiveSeasonId = '';
let lastBootstrapSig = '';

function stableSig(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, (item) => (item === undefined ? 'null' : stableSig(item))).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSig(value[k])}`).join(',')}}`;
}

function normalizeBootstrap(res) {
  if (!res || typeof res !== 'object') throw new Error('服务返回了无法识别的数据');
  const data = emptyCollections();
  const source = res.collections || res.data || {};
  for (const name of COLLECTIONS) {
    const list = source[name];
    if (Array.isArray(list)) {
      data[name] = list.filter((item) => item && typeof item === 'object').map((item) => ({ ...item }));
    }
  }
  return data;
}

/* --------------------------------------------------------------------------
   赛季归档与视图过滤
   -------------------------------------------------------------------------- */

export function getSeasonsFromSettings(rawData) {
  const data = rawData || state.rawData || {};
  const team = (data.settings || []).find((item) => item.id === 'team') || {};
  const rawList = Array.isArray(team.seasons) ? team.seasons : [];
  let seasons = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    seasons.push({
      id,
      name: String(item.name || '').trim() || `第 ${seasons.length + 1} 赛季`,
      status: item.status === 'archived' ? 'archived' : 'active',
      startDate: String(item.startDate || ''),
      endDate: String(item.endDate || ''),
      archivedAt: String(item.archivedAt || ''),
      archiveNote: String(item.archiveNote || ''),
      summary: item.summary && typeof item.summary === 'object' ? item.summary : null,
    });
  }
  if (!seasons.length) {
    seasons = [{
      id: DEFAULT_SEASON_ID,
      name: String(team.season || '2027 赛季'),
      status: 'active',
      startDate: '',
      endDate: '',
      archivedAt: '',
      archiveNote: '',
      summary: null,
    }];
  }
  const fieldActiveId = String(team.activeSeasonId || '');
  let active = seasons.find((item) => item.id === fieldActiveId);
  if (!active) active = seasons.find((item) => item.status === 'active') || seasons[seasons.length - 1];
  seasons = seasons.map((item) => ({ ...item, status: item.id === active.id ? 'active' : 'archived' }));
  return {
    seasons,
    activeSeasonId: active.id,
    activeSeason: active,
    firstSeasonId: seasons[0].id,
    team,
  };
}

export function seasonRecordMatches(record, seasonId, firstSeasonId) {
  const sid = String(record?.seasonId || '').trim();
  return (sid || firstSeasonId) === seasonId;
}

export function filterForSeason(rawData, seasonId, firstSeasonId) {
  const raw = rawData || emptyCollections();
  const out = emptyCollections();
  for (const name of COLLECTIONS) {
    const list = raw[name] || [];
    if (name === 'settings' || !SEASON_SCOPED.includes(name)) {
      out[name] = list.map((item) => ({ ...item }));
    } else {
      out[name] = list
        .filter((item) => seasonRecordMatches(item, seasonId, firstSeasonId))
        .map((item) => ({ ...item }));
    }
  }
  return out;
}

function recomputeView() {
  const raw = state.rawData || emptyCollections();
  const info = getSeasonsFromSettings(raw);
  state.seasons = info.seasons;
  state.activeSeasonId = info.activeSeasonId;
  if (!state.viewSeasonId || !info.seasons.some((item) => item.id === state.viewSeasonId)) {
    state.viewSeasonId = info.activeSeasonId;
  }
  const viewSeason = info.seasons.find((item) => item.id === state.viewSeasonId) || info.activeSeason;
  state.viewSeasonId = viewSeason.id;
  state.viewSeasonName = viewSeason.name;
  state.viewingArchive = viewSeason.id !== info.activeSeasonId;
  state.data = filterForSeason(raw, viewSeason.id, info.firstSeasonId);
  const userLayout = state.userPrefs && state.userPrefs.dashboardLayout;
  if (userLayout !== undefined && userLayout !== null) {
    state.localSettings = { ...state.localSettings, dashboardLayout: userLayout };
  }
  state.summary = computeSummary(state.data);
  if (state.summary?.team) state.summary.team.season = state.viewSeasonName;
}

function applyBootstrap(res) {
  const raw = normalizeBootstrap(res);
  const nextSettings = res.localSettings || res.settings || {};
  const sig = stableSig([raw, nextSettings, res.capabilities || {}, res.mode || 'local']);
  const changed = sig !== lastBootstrapSig;
  lastBootstrapSig = sig;
  state.mode = res.mode || 'local';
  state.version = res.version || state.version || '1.0.0';
  state.now = res.now || new Date().toISOString();
  state.localSettings = nextSettings;
  state.capabilities = {
    ui: true, launch: false, printers: false, sync: false, backup: false,
    ...(res.capabilities || {}),
  };
  state.status = res.status || {};
  state.rawData = raw;
  const info = getSeasonsFromSettings(raw);
  if (lastActiveSeasonId && state.viewSeasonId === lastActiveSeasonId && info.activeSeasonId !== lastActiveSeasonId) {
    state.viewSeasonId = info.activeSeasonId;
  }
  lastActiveSeasonId = info.activeSeasonId;
  recomputeView();
  state.loaded = true;
  if (changed) void ensureCommissioned();
  return changed;
}

export function emitData(reason = 'refresh') {
  window.dispatchEvent(new CustomEvent('rm:data', { detail: { reason } }));
}

export function onData(handler) {
  const listener = (event) => handler(event.detail || {});
  window.addEventListener('rm:data', listener);
  return () => window.removeEventListener('rm:data', listener);
}

export function setUserContext({ user = null, prefs = {} } = {}) {
  state.user = user || null;
  state.userPrefs = prefs && typeof prefs === 'object' ? prefs : {};
}

export async function loadBootstrap() {
  const res = await api.get('/api/bootstrap');
  applyBootstrap(res);
  return state;
}

export async function refreshData(reason = 'refresh') {
  const res = await api.get('/api/bootstrap');
  const changed = applyBootstrap(res);
  // 后台自动刷新在数据无变化时不触发整页重渲染，避免周期性闪屏
  if (changed || reason !== 'auto') emitData(reason);
  return state;
}

function recordPath(collection, id) {
  return `/api/records/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`;
}

async function putRecord(collection, id, data) {
  return api.put(recordPath(collection, id), data);
}

function normalizeRecord(collection, id, data) {
  const next = { ...(data || {}), id };
  if (SEASON_SCOPED.includes(collection) && !next.seasonId) next.seasonId = state.activeSeasonId;
  if (collection === 'tasks') {
    next.progress = clamp(round(num(next.progress)), 0, 100);
    if (next.status === '已完成') next.progress = 100;
    const assignees = taskAssigneeIds(next);
    next.assigneeIds = assignees;
    next.ownerId = assignees[0] || '';
    const granularity = String(next.granularity ?? '').trim();
    if (TASK_GRANULARITIES.includes(granularity)) next.granularity = granularity;
    else delete next.granularity;
    if (next.tags !== undefined) next.tags = normalizeTags(next.tags);
    if (next.source !== undefined) next.source = String(next.source ?? '').trim();
    if (next.sourceId !== undefined) next.sourceId = String(next.sourceId ?? '').trim();
    if (!Array.isArray(next.updates)) delete next.updates;
  } else if (collection === 'vehicles') {
    const progress = { ...(next.progress || {}) };
    for (const key of ['mechanical', 'electrical', 'algorithm', 'hardware']) {
      progress[key] = clamp(round(num(progress[key])), 0, 100);
    }
    next.progress = progress;
    next.modules = normalizeModules(next.modules);
    const rawOwners = Array.isArray(next.ownerIds)
      ? next.ownerIds.map((item) => String(item ?? '').trim()).filter(Boolean)
      : (next.ownerId ? [String(next.ownerId).trim()] : []);
    next.ownerIds = [...new Set(rawOwners)];
    next.ownerId = next.ownerIds[0] || '';
    next.checklist = normalizeChecklist(next.checklist);
    return normalizeVehicleExtended(next, undefined, state.data.tasks || []);
  } else if (collection === 'members') {
    next.order = num(next.order, 99);
  } else if (collection === 'reimbursements') {
    next.vehicleId = String(next.vehicleId ?? '').trim();
  } else if (collection === 'transactions') {
    for (const key of ['sponsorId', 'manufacturerId', 'source']) {
      if (next[key] !== undefined && next[key] !== null) next[key] = String(next[key]).trim();
    }
  } else if (collection === 'settings') {
    if (id === 'team') next.operationsProgress = clamp(round(num(next.operationsProgress)), 0, 100);
    if (next.competitionDate !== undefined) next.competitionDate = String(next.competitionDate ?? '').trim();
  } else if (collection === 'projects') {
    next.progress = clamp(round(num(next.progress)), 0, 100);
  }
  return next;
}

let commissioning = false;

/**
 * 进度达成 100% 的车辆自动转为正式在编（模块车辆按模块/任务进度计算）。
 */
export async function ensureCommissioned() {
  if (commissioning) return 0;
  if (state.mode !== 'local') return 0;
  if (state.viewingArchive) return 0;
  const tasks = state.data.tasks || [];
  const changes = [];
  for (const vehicle of state.data.vehicles || []) {
    const normalized = normalizeVehicleExtended(vehicle, undefined, tasks);
    if (!normalized.commissioned) continue;
    const needsWrite = !vehicle.commissioned
      || !vehicle.commissionedAt
      || normalized.serviceStatus !== (vehicle.serviceStatus || '');
    if (needsWrite) changes.push(normalized);
  }
  if (!changes.length) return 0;
  commissioning = true;
  try {
    for (const vehicle of changes) await putRecord('vehicles', vehicle.id, vehicle);
    await refreshData('commission');
    return changes.length;
  } catch (_) {
    return 0;
  } finally {
    commissioning = false;
  }
}

async function saveReimbursement(id, data) {
  const previous = state.data.reimbursements.find((item) => item.id === id);
  const next = normalizeRecord('reimbursements', id, data);
  if (next.status === '已打款') {
    if (!next.paidAt) next.paidAt = todayISO();
  } else {
    delete next.paidAt;
  }
  const saved = await putRecord('reimbursements', id, next);
  const linkedId = `reimb-${id}`;
  const hasLinked = previous?.status === '已打款'
    || state.data.transactions.some((item) => item.id === linkedId);
  if (next.status === '已打款') {
    const transaction = {
      id: linkedId,
      title: `报销 · ${next.title || '未命名报销'}`,
      amount: num(next.amount),
      type: '支出',
      budgetId: next.budgetId || '',
      date: next.paidAt || todayISO(),
      handlerId: next.applicantId || '',
      vehicleId: next.vehicleId || '',
      note: next.note || '',
      source: 'reimbursement',
      reimbursementId: id,
      seasonId: next.seasonId || state.activeSeasonId,
    };
    await putRecord('transactions', linkedId, transaction);
  } else if (hasLinked) {
    await api.del(recordPath('transactions', linkedId));
  }
  return saved;
}

function assertWritable() {
  if (state.viewingArchive) throw new Error('归档赛季为只读视图，请先切回当前赛季再修改');
  if (state.user && state.user.role === 'viewer') throw new Error('只读账号不能修改数据');
}

export async function saveRecord(collection, id, data) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`未知的数据集合：${collection}`);
  if (!id) throw new Error('记录缺少 id');
  assertWritable();
  if (collection === 'reimbursements') {
    await saveReimbursement(id, data);
  } else {
    await putRecord(collection, id, normalizeRecord(collection, id, data));
  }
  await refreshData('save');
  if (collection === 'tasks') await ensureCommissioned();
  return id;
}

export async function deleteRecord(collection, id) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`未知的数据集合：${collection}`);
  assertWritable();
  if (collection === 'reimbursements') {
    const previous = state.data.reimbursements.find((item) => item.id === id);
    const linkedId = `reimb-${id}`;
    const hasLinked = previous?.status === '已打款'
      || state.data.transactions.some((item) => item.id === linkedId);
    await api.del(recordPath(collection, id));
    if (hasLinked) {
      try {
        await api.del(recordPath('transactions', linkedId));
      } catch (_) {
        // 联动流水可能已经不存在，不阻塞报销单删除
      }
    }
  } else {
    await api.del(recordPath(collection, id));
  }
  await refreshData('delete');
}

async function saveDashboardLayoutPref(layout) {
  if (!state.user) return;
  try {
    const res = await api.put('/api/me/prefs', { dashboardLayout: layout });
    if (res && res.prefs) state.userPrefs = res.prefs;
    else state.userPrefs = { ...state.userPrefs, dashboardLayout: layout };
  } catch (_) {
    /* 个人布局保存失败不阻塞本地设置保存 */
  }
}

export async function saveLocalSettings(patch) {
  const onlyLayout = patch && Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, 'dashboardLayout');
  if (state.user && onlyLayout) {
    await saveDashboardLayoutPref(patch.dashboardLayout);
    state.localSettings = { ...state.localSettings, ...patch };
    return state.localSettings;
  }
  if (state.user && patch && Object.prototype.hasOwnProperty.call(patch, 'dashboardLayout')) {
    await saveDashboardLayoutPref(patch.dashboardLayout);
  }
  const res = await api.put('/api/local-settings', patch);
  const next = res?.settings || res?.localSettings || null;
  if (next) {
    state.localSettings = { ...state.localSettings, ...next };
  }
  await refreshData('settings');
  return state.localSettings;
}

export async function updateLocalSettings(patch, opts = {}) {
  const onlyLayout = patch && Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, 'dashboardLayout');
  if (state.user && onlyLayout) {
    await saveDashboardLayoutPref(patch.dashboardLayout);
    state.localSettings = { ...state.localSettings, ...patch };
    if (opts.refresh) await refreshData(opts.reason || 'settings');
    return state.localSettings;
  }
  if (state.user && patch && Object.prototype.hasOwnProperty.call(patch, 'dashboardLayout')) {
    await saveDashboardLayoutPref(patch.dashboardLayout);
  }
  const res = await api.put('/api/local-settings', patch);
  const next = res?.settings || res?.localSettings || null;
  if (next) {
    state.localSettings = { ...state.localSettings, ...next };
  }
  if (opts.refresh) await refreshData(opts.reason || 'settings');
  return state.localSettings;
}

export async function syncNow() {
  const res = await api.post('/api/sync/now', {});
  await refreshData('sync');
  return res;
}

export async function listBackups() {
  const res = await api.get('/api/backups');
  return Array.isArray(res?.backups) ? res.backups : [];
}

export function findRecord(collection, id) {
  return (state.data[collection] || []).find((item) => item.id === id) || null;
}

/* --------------------------------------------------------------------------
   赛季管理（供 seasons 页面与顶栏使用）
   -------------------------------------------------------------------------- */

function assertAdmin(actionLabel = '此操作') {
  if (state.user && state.user.role !== 'admin') throw new Error(`仅管理员可执行${actionLabel}`);
}

function computeSeasonStats(raw, seasonId, firstSeasonId) {
  const filtered = filterForSeason(raw, seasonId, firstSeasonId);
  const summary = computeSummary(filtered);
  const vehicles = summary.vehicles || [];
  const top = [...vehicles].sort((a, b) => num(b.overall) - num(a.overall))[0];
  return {
    vehicleCount: vehicles.length,
    taskTotal: summary.tasks?.total || 0,
    taskDone: summary.tasks?.done || 0,
    taskCompletion: summary.tasks?.completionRate || 0,
    averageProgress: vehicles.length ? Math.round(vehicles.reduce((sum, item) => sum + num(item.overall), 0) / vehicles.length) : 0,
    budgetTotal: summary.budget?.total || 0,
    spent: summary.budget?.spent || 0,
    memberCount: (summary.members || []).length,
    topVehicleName: top?.name || '',
    checkedAt: new Date().toISOString(),
  };
}

export function getSeasonSnapshot(seasonId) {
  const raw = state.rawData || emptyCollections();
  const info = getSeasonsFromSettings(raw);
  const season = info.seasons.find((item) => item.id === seasonId);
  if (!season) return null;
  return {
    season,
    stats: season.summary && typeof season.summary === 'object'
      && season.status === 'archived' && season.summary.vehicleCount !== undefined
      ? season.summary
      : computeSeasonStats(raw, season.id, info.firstSeasonId),
  };
}

export function setViewSeason(seasonId) {
  const info = getSeasonsFromSettings(state.rawData);
  const target = info.seasons.find((item) => item.id === seasonId);
  if (!target) return false;
  state.viewSeasonId = target.id;
  recomputeView();
  emitData('season');
  return true;
}

export function setActiveSeason(seasonId) {
  assertAdmin('切换当前赛季');
  return (async () => {
    const raw = state.rawData || emptyCollections();
    const info = getSeasonsFromSettings(raw);
    const target = info.seasons.find((item) => item.id === seasonId);
    if (!target) throw new Error('赛季不存在');
    const now = new Date().toISOString();
    const seasons = info.seasons.map((item) => {
      if (item.id === seasonId) {
        return { ...item, status: 'active', endDate: '', archivedAt: '', archiveNote: item.archiveNote || '' };
      }
      return {
        ...item,
        status: 'archived',
        archivedAt: item.archivedAt || now,
        summary: item.summary || computeSeasonStats(raw, item.id, info.firstSeasonId),
      };
    });
    const team = {
      ...info.team,
      id: 'team',
      season: target.name,
      seasons,
      activeSeasonId: seasonId,
    };
    await putRecord('settings', 'team', team);
    state.viewSeasonId = seasonId;
    await refreshData('season');
    return target;
  })();
}

export async function createSeason(options = {}) {
  assertAdmin('新建赛季');
  const name = String(options.name || '').trim();
  if (!name) throw new Error('请填写新赛季名称');
  if (name.length > 40) throw new Error('赛季名称过长（最多 40 字）');
  const startDate = String(options.startDate || todayISO());
  const archiveNote = String(options.archiveNote || '').trim().slice(0, 2000);
  const copyMembers = options.copyMembers !== false;
  const copyManufacturers = options.copyManufacturers !== false;
  const raw = state.rawData || emptyCollections();
  const info = getSeasonsFromSettings(raw);
  if (info.seasons.some((item) => item.name === name && item.status === 'active')) throw new Error('新赛季名称不能与当前赛季相同');
  const now = new Date().toISOString();
  let newId = `season-${Date.now().toString(36)}`;
  while (info.seasons.some((item) => item.id === newId)) newId += 'x';
  const archivedSeason = {
    ...info.activeSeason,
    status: 'archived',
    endDate: startDate,
    archivedAt: now,
    archiveNote: archiveNote || info.activeSeason.archiveNote || '',
    summary: computeSeasonStats(raw, info.activeSeason.id, info.firstSeasonId),
  };
  const newSeason = {
    id: newId,
    name,
    status: 'active',
    startDate,
    endDate: '',
    archivedAt: '',
    archiveNote: '',
    summary: null,
  };
  const seasons = [...info.seasons.map((item) => (item.id === archivedSeason.id ? archivedSeason : { ...item, status: 'archived' })), newSeason];
  const team = {
    ...info.team,
    id: 'team',
    season: name,
    seasons,
    activeSeasonId: newId,
  };
  await putRecord('settings', 'team', team);
  if (copyMembers) {
    const members = (raw.members || []).filter((item) => seasonRecordMatches(item, info.activeSeason.id, info.firstSeasonId));
    for (const member of members) {
      const clone = { ...member, id: uid('mem'), seasonId: newId };
      await putRecord('members', clone.id, clone);
    }
  }
  if (copyManufacturers) {
    const manufacturers = (raw.manufacturers || []).filter((item) => seasonRecordMatches(item, info.activeSeason.id, info.firstSeasonId));
    for (const mfr of manufacturers) {
      const clone = { ...mfr, id: uid('mfr'), seasonId: newId };
      await putRecord('manufacturers', clone.id, clone);
    }
  }
  state.viewSeasonId = newId;
  await refreshData('season');
  return { ok: true, season: newSeason, archived: archivedSeason };
}

export async function updateSeasonArchive(seasonId, archiveNote) {
  if (state.user && state.user.role !== 'admin' && state.user.role !== 'lead') {
    throw new Error('仅管理员或组负责人可编辑归档内容');
  }
  const raw = state.rawData || emptyCollections();
  const info = getSeasonsFromSettings(raw);
  const target = info.seasons.find((item) => item.id === seasonId);
  if (!target) throw new Error('赛季不存在');
  const now = new Date().toISOString();
  const seasons = info.seasons.map((item) => {
    if (item.id !== seasonId) return item;
    const next = { ...item, archiveNote: String(archiveNote || '').trim().slice(0, 2000) };
    if (next.status === 'archived') {
      if (!next.archivedAt) next.archivedAt = now;
      if (!next.summary) next.summary = computeSeasonStats(raw, next.id, info.firstSeasonId);
    }
    return next;
  });
  const team = { ...info.team, id: 'team', seasons, activeSeasonId: info.activeSeasonId };
  await putRecord('settings', 'team', team);
  await refreshData('season');
}

/* --------------------------------------------------------------------------
   跨页业务联动辅助（供 Batch 2B 页面一行调用）
   -------------------------------------------------------------------------- */

/**
 * 赞助到账 → 收入流水：仅在用户点击时调用；确定性 ID `spo-<sponsorId>`，重复调用即更新。
 * 仅支持 type === '现金' 且 received > 0。
 */
export async function syncSponsorTransaction(sponsor) {
  if (!sponsor || typeof sponsor !== 'object' || !String(sponsor.id ?? '').trim()) {
    throw new Error('缺少赞助商信息，无法生成到账流水');
  }
  if (sponsor.type !== '现金') {
    throw new Error('仅「现金」类赞助可以生成到账流水');
  }
  const amount = num(sponsor.received, 0);
  if (!(amount > 0)) {
    throw new Error('请先填写已到账金额（需大于 0）再生成收入流水');
  }
  const sponsorId = String(sponsor.id).trim();
  const id = `spo-${sponsorId}`;
  const existing = (state.data.transactions || []).find((item) => item.id === id) || {};
  const sponsorName = String(sponsor.name ?? '').trim() || '未命名赞助商';
  const record = {
    ...existing,
    title: existing.title || `赞助到账 · ${sponsorName}`,
    amount,
    type: '收入',
    budgetId: existing.budgetId || '',
    date: String(sponsor.receivedAt ?? '').trim() || todayISO(),
    handlerId: existing.handlerId || '',
    vehicleId: existing.vehicleId || '',
    note: existing.note || '',
    sponsorId,
    source: 'sponsor',
  };
  await saveRecord('transactions', id, record);
  return id;
}

/**
 * 创建 SQLite tasks 记录（关联来源/待办）并返回新任务 id。
 * 支持 title, category, vehicleId, ownerId, assigneeIds, priority, dueDate, granularity, tags, source, sourceId, description。
 */
export async function createLinkedTask(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const title = String(source.title ?? '').trim();
  if (!title) throw new Error('任务标题不能为空');
  const id = String(source.id ?? '').trim() || uid('tsk');
  const assigneeIds = [...new Set(
    (Array.isArray(source.assigneeIds) ? source.assigneeIds : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean),
  )];
  const ownerId = String(source.ownerId ?? '').trim() || assigneeIds[0] || '';
  if (ownerId && !assigneeIds.includes(ownerId)) assigneeIds.unshift(ownerId);
  const priorityRaw = String(source.priority ?? '').trim();
  const priority = ['高', '中', '低'].includes(priorityRaw) ? priorityRaw : '中';
  const granularityRaw = String(source.granularity ?? '').trim();
  const record = {
    title,
    category: String(source.category ?? '').trim() || '机械',
    vehicleId: String(source.vehicleId ?? '').trim(),
    ownerId,
    assigneeIds,
    priority,
    dueDate: String(source.dueDate ?? '').trim(),
    tags: normalizeTags(source.tags),
    description: String(source.description ?? '').trim(),
    status: '待开始',
    progress: 0,
  };
  if (TASK_GRANULARITIES.includes(granularityRaw)) record.granularity = granularityRaw;
  const sourceTag = String(source.source ?? '').trim();
  const sourceId = String(source.sourceId ?? '').trim();
  if (sourceTag) record.source = sourceTag;
  if (sourceId) record.sourceId = sourceId;
  await saveRecord('tasks', id, record);
  return id;
}

/**
 * 由车辆零件创建报销单并回写对应零件的 reimbId（防止重复发起），返回报销单 id。
 * 未指定 parts/partIds 时默认选取仍未关联报销/流水的全部零件。
 */
export async function createReimbursementFromParts({
  vehicle,
  supplierName = '',
  amount,
  title = '',
  budgetId = '',
  parts = null,
  partIds = null,
  note = '',
} = {}) {
  const inputVehicle = vehicle && typeof vehicle === 'object' ? vehicle : {};
  const vehicleId = String(inputVehicle.id ?? '').trim();
  if (!vehicleId) throw new Error('缺少车辆信息，无法发起零件报销');
  const normalized = normalizeVehicleExtended(inputVehicle);
  const allParts = [...normalized.standardParts, ...normalized.machinedParts];
  const isLinked = (part) => Boolean(String(part.reimbId ?? '').trim() || String(part.txnId ?? '').trim());
  const requestedRaw = [];
  if (Array.isArray(parts) && parts.length) {
    for (const part of parts) requestedRaw.push(String(typeof part === 'string' ? part : part?.id ?? '').trim());
  } else if (Array.isArray(partIds) && partIds.length) {
    for (const id of partIds) requestedRaw.push(String(id ?? '').trim());
  }
  const requested = [...new Set(requestedRaw.filter(Boolean))];
  let selected;
  if (requested.length) {
    const requestedSet = new Set(requested);
    const candidates = allParts.filter((part) => requestedSet.has(String(part.id ?? '').trim()));
    if (!candidates.length) throw new Error('未找到所选零件，请先保存车辆零件清单');
    selected = candidates.filter((part) => !isLinked(part));
    if (!selected.length) throw new Error('所选零件已关联报销或采购流水，请勿重复发起');
  } else {
    selected = allParts.filter((part) => !isLinked(part));
    if (!selected.length) throw new Error('该车辆没有可发起报销的零件（可能已关联报销或采购流水）');
  }
  let finalAmount = num(amount, 0);
  if (!(finalAmount > 0)) {
    finalAmount = selected.reduce((sum, part) => sum + num(part.qty, 0) * num(part.unitPrice, 0), 0);
  }
  finalAmount = Math.round(finalAmount * 100) / 100;
  if (!(finalAmount > 0)) throw new Error('报销金额必须大于 0');

  const supplier = String(supplierName ?? '').trim();
  const vehicleName = String(normalized.name ?? '').trim() || vehicleId;
  const id = uid('reimb');
  const partIdsSelected = selected.map((part) => String(part.id ?? '').trim()).filter(Boolean);
  const record = {
    title: String(title ?? '').trim() || `零件报销 · ${vehicleName}${supplier ? ` · ${supplier}` : ''}`,
    applicantId: '',
    amount: finalAmount,
    budgetId: String(budgetId ?? '').trim(),
    status: '待审核',
    submittedAt: todayISO(),
    invoiceCount: 1,
    note: String(note ?? '').trim(),
    vehicleId,
    supplierName: supplier,
    partIds: partIdsSelected,
    source: 'parts',
  };
  await saveRecord('reimbursements', id, record);

  const selectedIds = new Set(partIdsSelected);
  const markParts = (list) => (Array.isArray(list) ? list : []).map((part) => (
    part && selectedIds.has(String(part.id ?? '').trim()) ? { ...part, reimbId: id } : part
  ));
  await saveRecord('vehicles', vehicleId, {
    ...normalized,
    standardParts: markParts(normalized.standardParts),
    machinedParts: markParts(normalized.machinedParts),
  });
  return id;
}

/**
 * 为车辆补齐/合并出赛检录清单（按 id 去重并保留已有勾选状态）；已有完整模板时不重复写入。
 * 返回 { id, changed, checklist, stats }。
 */
export async function ensurePreMatchChecklist(vehicle) {
  const source = vehicle && typeof vehicle === 'object' ? vehicle : {};
  const id = String(source.id ?? '').trim();
  if (!id) throw new Error('缺少车辆信息，无法补齐出赛检录清单');
  const current = (state.data.vehicles || []).find((item) => item.id === id) || {};
  const base = {
    ...current,
    ...source,
    checklist: Array.isArray(source.checklist)
      ? source.checklist
      : (Array.isArray(current.checklist) ? current.checklist : []),
  };
  const before = normalizeChecklist(base.checklist);
  const merged = ensureChecklist(base);
  const changed = JSON.stringify(before) !== JSON.stringify(merged.checklist);
  if (changed) await saveRecord('vehicles', id, merged);
  return {
    id,
    changed,
    checklist: merged.checklist,
    stats: checklistStats(merged.checklist),
  };
}
