/**
 * src/sync.mjs — 同步服务端（push/pull/ingest）、本地同步客户端、定时同步与备份调度。
 *
 * 合并规则（契约 §4.3 / §8）：LWW，按 (updatedAt, canonicalJSON(data)) 字典序较大者胜，
 * tombstone 的 data 视为 {}；相同内容重复推送 accepted 且不增加 rev。
 */
import {
  AppError,
  canonicalJSON,
  compareLww,
  isCollection,
  isPlainObject,
  normalizeIsoTimestamp,
  nowIso,
  randomId,
  sha1Hex,
  toFiniteNumber,
  clamp,
  round,
} from './util.mjs';

export const PUSH_MAX_RECORDS = 500;
export const PUSH_BATCH_SIZE = 200;
export const PULL_DEFAULT_LIMIT = 500;
export const PULL_MAX_LIMIT = 2000;
export const PULL_BATCH_SIZE = 500;
export const MAX_ID_LEN = 200;

const PRINTER_STATES = new Set(['printing', 'paused', 'idle', 'finished', 'failed', 'preparing', 'offline', 'unknown']);
const PRINTER_STATE_LABELS = Object.freeze({
  printing: '打印中',
  paused: '已暂停',
  idle: '空闲',
  finished: '已完成',
  failed: '故障',
  preparing: '准备中',
  offline: '离线',
  unknown: '未知',
});

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** 校验并归一化一条 push 记录；非法条目返回 {ok:false,error}，不让请求整体 500。 */
export function normalizePushEntry(entry) {
  if (!isPlainObject(entry)) return { ok: false, error: '记录必须是对象' };
  const collection = entry.collection;
  if (!isCollection(collection)) return { ok: false, error: `未知集合：${String(collection ?? '')}` };
  const id = entry.id;
  if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_ID_LEN || id.includes('\u0000')) {
    return { ok: false, error: `id 必须是非空字符串且不超过 ${MAX_ID_LEN} 字符` };
  }
  const updatedAt = normalizeIsoTimestamp(entry.updatedAt);
  if (!updatedAt) return { ok: false, error: 'updatedAt 必须是合法的 ISO 时间字符串' };
  if (entry.deleted !== undefined && typeof entry.deleted !== 'boolean') {
    return { ok: false, error: 'deleted 必须是布尔值' };
  }
  const deleted = entry.deleted === true;
  let data = {};
  if (!deleted) {
    if (!isPlainObject(entry.data)) return { ok: false, error: 'data 必须是对象' };
    // 统一强制 id，保证本地/服务端 canonicalJSON 口径一致（幂等比较不因缺 id 漂移）。
    data = { ...entry.data, id };
  }
  return { ok: true, entry: { collection, id, data, updatedAt, deleted } };
}

function recordEnvelope(rec) {
  return {
    collection: rec.collection,
    id: rec.id,
    data: rec.deleted ? {} : rec.data,
    updatedAt: rec.updatedAt,
    deleted: rec.deleted === true,
    rev: Number(rec.rev) || 0,
  };
}

// ---------------------------------------------------------------------------
// 服务端：push / pull / ingest
// ---------------------------------------------------------------------------

/**
 * POST /api/sync/push 的核心逻辑。整个请求在一个 SQLite 事务内完成。
 * @returns {{ok:true, serverId:string, cursor:number, results:Array<object>}}
 */
export function serverPush(store, body) {
  if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
  if (!Array.isArray(body.records)) throw new AppError('records 必须是数组', 400);
  if (body.records.length > PUSH_MAX_RECORDS) {
    throw new AppError(`一次最多推送 ${PUSH_MAX_RECORDS} 条记录`, 400);
  }
  const clientId = typeof body.clientId === 'string' ? body.clientId.slice(0, 200) : '';
  const serverId = store.getServerId();

  const results = store.withTransaction(() => {
    let rev = store.maxRev();
    const out = [];
    for (const raw of body.records) {
      const normalized = normalizePushEntry(raw);
      const rawCollection = isPlainObject(raw) && typeof raw.collection === 'string' ? raw.collection : '';
      const rawId = isPlainObject(raw) && typeof raw.id === 'string' ? raw.id : '';
      if (!normalized.ok) {
        out.push({ collection: rawCollection, id: rawId, accepted: false, error: normalized.error });
        continue;
      }
      const incoming = normalized.entry;
      const existing = store.getRow(incoming.collection, incoming.id);
      if (!existing) {
        rev += 1;
        const saved = store.upsertSyncedRecord(incoming.collection, incoming.id, {
          data: incoming.data,
          updatedAt: incoming.updatedAt,
          deleted: incoming.deleted,
          dirty: false,
          rev,
        });
        out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(saved) });
        continue;
      }
      const existingEnv = { updatedAt: existing.updatedAt, data: existing.data, deleted: existing.deleted };
      const cmp = compareLww(incoming, existingEnv);
      if (cmp > 0) {
        rev += 1;
        const saved = store.upsertSyncedRecord(incoming.collection, incoming.id, {
          data: incoming.data,
          updatedAt: incoming.updatedAt,
          deleted: incoming.deleted,
          dirty: false,
          rev,
        });
        out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(saved) });
      } else if (cmp === 0) {
        // 幂等：内容完全相同，accepted 但不增加 rev。
        out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(existing) });
      } else {
        out.push({ collection: incoming.collection, id: incoming.id, accepted: false, record: recordEnvelope(existing) });
      }
    }
    return out;
  });

  if (clientId) {
    try {
      store.metaSet('last_push_client_id', clientId);
    } catch {
      /* meta 写入失败不影响 push 结果 */
    }
  }
  return { ok: true, serverId, cursor: store.maxRev(), results };
}

function parseNonNegativeInt(raw, name, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new AppError(`${name} 必须是非负整数`, 400);
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new AppError(`${name} 超出范围`, 400);
  return n;
}

/**
 * GET /api/sync/pull 的核心逻辑。
 * @param {object|URLSearchParams} query
 */
export function serverPull(store, query = {}) {
  const get = (name) => (typeof query?.get === 'function' ? query.get(name) : query?.[name] ?? null);
  const since = parseNonNegativeInt(get('since'), 'since', 0);
  let limit = parseNonNegativeInt(get('limit'), 'limit', PULL_DEFAULT_LIMIT);
  if (limit < 1) throw new AppError('limit 必须大于 0', 400);
  if (limit > PULL_MAX_LIMIT) limit = PULL_MAX_LIMIT;

  const rows = store.rowsSinceRev(since, limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const latest = store.maxRev();
  const records = page.map(recordEnvelope);
  const cursor = hasMore ? records[records.length - 1].rev : latest;
  return { ok: true, serverId: store.getServerId(), records, cursor, hasMore, latest };
}

/** 外部桥接上报打印机快照时的字段白名单清洗：绝不保留 ip / access_code / app_secret。 */
export function sanitizePrinterRecord(input, { now = nowIso() } = {}) {
  if (!isPlainObject(input)) return null;
  let id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : '';
  const nameRaw = typeof input.name === 'string' ? input.name.trim() : '';
  if (!id && nameRaw) id = `prt-${sha1Hex(nameRaw).slice(0, 12)}`;
  if (!id || id.length > MAX_ID_LEN) return null;
  const name = nameRaw || id;
  const state = PRINTER_STATES.has(input.state) ? input.state : 'unknown';
  const percentage =
    typeof input.percentage === 'number' && Number.isFinite(input.percentage)
      ? clamp(round(input.percentage), 0, 100)
      : null;
  const remainingMinutes =
    typeof input.remainingMinutes === 'number' && Number.isFinite(input.remainingMinutes) && input.remainingMinutes >= 0
      ? round(input.remainingMinutes)
      : null;
  const issues = [];
  if (Array.isArray(input.issues)) {
    for (const item of input.issues.slice(0, 20)) {
      if (typeof item === 'string') {
        if (item.trim()) issues.push({ code: '', message: item.trim().slice(0, 300), source: '' });
      } else if (isPlainObject(item)) {
        const issue = {
          code: String(item.code ?? '').slice(0, 120),
          message: String(item.message ?? '').slice(0, 300),
          source: String(item.source ?? '').slice(0, 60),
        };
        if (typeof item.severity === 'number' && Number.isFinite(item.severity)) issue.severity = item.severity;
        issues.push(issue);
      }
    }
  }
  const lastSeen = normalizeIsoTimestamp(input.lastSeen) || now;
  const stateLabelRaw = typeof input.stateLabel === 'string' ? input.stateLabel.trim() : '';
  const data = {
    id,
    name,
    model: String(input.model ?? '').slice(0, 60),
    serialPrefix: String(input.serialPrefix ?? '').slice(0, 12),
    connected: input.connected === true,
    state,
    stateLabel: (stateLabelRaw || PRINTER_STATE_LABELS[state] || '未知').slice(0, 40),
    taskName: String(input.taskName ?? '').slice(0, 300),
    percentage,
    remainingMinutes,
    issues,
    lastSeen,
    source: typeof input.source === 'string' && input.source.trim() ? input.source.trim().slice(0, 60) : 'bridge',
  };
  return data;
}

/**
 * POST /api/printers/ingest（server）：外部桥接上报 {printers:[...]}，写入实时快照集合并分配 rev。
 */
export function ingestPrinters(store, body, { logger = null, now = () => new Date() } = {}) {
  if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
  if (!Array.isArray(body.printers)) throw new AppError('printers 必须是数组', 400);
  if (body.printers.length > 200) throw new AppError('一次最多上报 200 台打印机', 400);
  const at = nowIso(now());
  const ids = [];
  let changed = 0;
  let skipped = 0;
  store.withTransaction(() => {
    let rev = store.maxRev();
    for (const raw of body.printers) {
      const cleaned = sanitizePrinterRecord(raw, { now: at });
      if (!cleaned) {
        skipped += 1;
        continue;
      }
      ids.push(cleaned.id);
      const existing = store.getRow('printers', cleaned.id);
      const incoming = { updatedAt: at, data: cleaned, deleted: false };
      if (existing) {
        const existingEnv = { updatedAt: existing.updatedAt, data: existing.data, deleted: existing.deleted };
        if (compareLww(incoming, existingEnv) <= 0) continue; // 旧/相同快照，不重复写
      }
      rev += 1;
      store.upsertSyncedRecord('printers', cleaned.id, {
        data: cleaned,
        updatedAt: at,
        deleted: false,
        dirty: false,
        rev,
      });
      changed += 1;
    }
  });
  logger?.info(`收到打印机快照上报：${ids.length} 台（更新 ${changed} 台，忽略 ${skipped} 条无效数据）`);
  return { ok: true, ingested: ids.length, updated: changed, skipped, ids, updatedAt: at };
}

// ---------------------------------------------------------------------------
// 同步客户端
// ---------------------------------------------------------------------------

export function sanitizeErrorMessage(message, settings = {}) {
  let text = String(message ?? '未知错误');
  const token = String(settings?.syncToken ?? '');
  if (token) text = text.split(token).join('***');
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1***@');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 500) text = `${text.slice(0, 499)}…`;
  return text;
}

const REQUEST_RETRY_LIMIT = 2;
const REQUEST_RETRY_BASE_DELAY_MS = 50;

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function comparableTimestamp(value) {
  return normalizeIsoTimestamp(value) || String(value ?? '');
}

function sameIsoTimestamp(a, b) {
  const na = normalizeIsoTimestamp(a);
  const nb = normalizeIsoTimestamp(b);
  if (na && nb) return na === nb;
  return String(a ?? '') === String(b ?? '');
}

/**
 * 请求同步服务端 JSON。对瞬时网络错误或 5xx 做最多 2 次短指数退避重试；
 * 4xx/解析错误不重试。最终失败仍抛出带 httpStatus 的错误。
 */
async function requestJson(
  fetchImpl,
  url,
  { method = 'GET', token = '', body, timeoutMs = 15000, retryLimit = REQUEST_RETRY_LIMIT, retryBaseDelayMs = REQUEST_RETRY_BASE_DELAY_MS } = {},
) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('当前运行环境不支持 fetch');
  const requestBody = body === undefined ? undefined : JSON.stringify(body);

  const attemptOnce = async () => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
    let response;
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body: requestBody,
        signal,
      });
    } catch (err) {
      const error = new Error(`无法连接同步服务器：${err?.message || '网络错误'}`);
      error.retryable = true;
      throw error;
    }
    let payload = null;
    let rawText = '';
    try {
      if (typeof response.text === 'function') {
        rawText = await response.text();
        payload = rawText ? JSON.parse(rawText) : null;
      } else if (typeof response.json === 'function') {
        payload = await response.json();
      }
    } catch {
      payload = null;
    }
    const ok = response.ok !== undefined ? response.ok : response.status >= 200 && response.status < 300;
    if (!ok) {
      const message = payload && typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`;
      const error = new Error(`同步服务器返回错误（${response.status}）：${message}`);
      error.httpStatus = response.status;
      error.retryable = Number(response.status) >= 500 && Number(response.status) <= 599;
      throw error;
    }
    if (!isPlainObject(payload)) throw new Error('同步服务器响应不是合法 JSON');
    return payload;
  };

  let lastError;
  for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
    try {
      return await attemptOnce();
    } catch (err) {
      lastError = err;
      if (!err?.retryable || attempt >= retryLimit) throw err;
      await delayMs(retryBaseDelayMs * 2 ** attempt);
    }
  }
  throw lastError;
}

/**
 * 应用一条远端记录到本地（契约 §8 步骤 5）：
 * - 本地干净：直接覆盖并标净；
 * - 本地脏：若本地 (updated_at, canonicalJSON(data)) 更大则保留（下轮再推），否则覆盖并标净；
 * - 本地不存在：插入并标净。
 * @returns {'applied'|'kept'|'skipped'}
 */
export function applyPulledRecord(store, remote) {
  if (!isPlainObject(remote)) return 'skipped';
  const collection = remote.collection;
  const id = typeof remote.id === 'string' ? remote.id : '';
  if (!isCollection(collection) || !id || id.length > MAX_ID_LEN) return 'skipped';
  const deleted = remote.deleted === true;
  if (!deleted && !isPlainObject(remote.data)) return 'skipped';
  const updatedAt = normalizeIsoTimestamp(remote.updatedAt);
  if (!updatedAt) return 'skipped';
  // 与本地存储口径对齐：live data 始终带 id，保证 LWW 比较不会因缺 id 偏向远端。
  const data = deleted ? {} : { ...remote.data, id };
  const rev = Number(remote.rev) || 0;
  const remoteEnv = { updatedAt, data, deleted };
  const local = store.getRow(collection, id);
  if (local && local.dirty) {
    const localEnv = { updatedAt: comparableTimestamp(local.updatedAt), data: local.data, deleted: local.deleted };
    if (compareLww(localEnv, remoteEnv) > 0) return 'kept';
  }
  store.upsertSyncedRecord(collection, id, { data, updatedAt, deleted, dirty: false, rev });
  return 'applied';
}

function applyPushRejection(store, envelope) {
  if (!isPlainObject(envelope)) return;
  const collection = envelope.collection;
  const id = typeof envelope.id === 'string' ? envelope.id : '';
  if (!isCollection(collection) || !id || id.length > MAX_ID_LEN) return;
  const deleted = envelope.deleted === true;
  const updatedAt = normalizeIsoTimestamp(envelope.updatedAt);
  if (!updatedAt) return;
  if (!deleted && !isPlainObject(envelope.data)) return;
  const remoteEnv = {
    updatedAt,
    data: deleted ? {} : { ...envelope.data, id },
    deleted,
    rev: Number(envelope.rev) || 0,
  };
  const local = store.getRow(collection, id);
  if (local && local.dirty) {
    const localEnv = { updatedAt: comparableTimestamp(local.updatedAt), data: local.data, deleted: local.deleted };
    // 正常情况下服务端权威记录胜出；若本地在推送期间又产生了更大的新编辑，则保留本地，下轮再推，避免丢失用户输入。
    if (compareLww(localEnv, remoteEnv) > 0) return;
  }
  store.upsertSyncedRecord(collection, id, {
    data: remoteEnv.data,
    updatedAt: remoteEnv.updatedAt,
    deleted: remoteEnv.deleted,
    dirty: false,
    rev: remoteEnv.rev,
  });
}

/**
 * 执行一轮完整同步：推送 dirty → 拉取自 server_cursor → 更新 meta。
 * 永远不抛异常；失败写入 last_sync_* 并返回 {ok:false,error}。
 */
export async function runSyncClient({ store, settings, fetchImpl = globalThis.fetch, logger = null, now = () => new Date() } = {}) {
  if (!store) throw new Error('runSyncClient 需要 store');
  const baseUrl = String(settings?.syncServerUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { ok: false, skipped: true, error: '未配置同步服务器', pushed: 0, pulled: 0 };
  }
  const token = String(settings?.syncToken ?? '');
  let pushed = 0;
  let pulled = 0;
  let storedServerId = store.metaGet('server_id', null);
  let cursor = Number(store.metaGet('server_cursor', 0)) || 0;

  const setMetaSafe = (key, value) => {
    try {
      store.metaSet(key, value);
    } catch {
      /* 关闭过程中的写入失败忽略 */
    }
  };

  try {
    let parsedUrl;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      throw new Error('同步服务器地址不是合法 URL');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('同步服务器地址必须是 http(s) 地址');
    }

    // 1) 推送全部 dirty 记录（≤200/批）
    const dirty = store.dirtyRecords();
    const clientId = store.getClientId();
    for (let offset = 0; offset < dirty.length; offset += PUSH_BATCH_SIZE) {
      const batch = dirty.slice(offset, offset + PUSH_BATCH_SIZE);
      const payload = await requestJson(fetchImpl, `${baseUrl}/api/sync/push`, {
        method: 'POST',
        token,
        body: { clientId, records: batch },
      });
      if (!Array.isArray(payload.results)) throw new Error('推送响应格式不正确');
      const byKey = new Map(batch.map((item) => [`${item.collection}\u0000${item.id}`, item]));
      for (const result of payload.results) {
        if (!isPlainObject(result)) continue;
        const key = `${result.collection}\u0000${result.id}`;
        const pushedRec = byKey.get(key);
        if (result.accepted === true) {
          pushed += 1;
          if (!pushedRec) continue;
          const local = store.getRow(result.collection, result.id);
          if (!local || !local.dirty || !sameIsoTimestamp(local.updatedAt, pushedRec.updatedAt)) continue;
          const auth = isPlainObject(result.record)
            ? result.record
            : { data: pushedRec.data, updatedAt: pushedRec.updatedAt, deleted: pushedRec.deleted, rev: 0 };
          const authDeleted = auth.deleted === true;
          const authUpdatedAt = normalizeIsoTimestamp(auth.updatedAt) || pushedRec.updatedAt;
          const authData = authDeleted ? {} : isPlainObject(auth.data) ? auth.data : pushedRec.data;
          store.markCleanIfUnchanged(result.collection, result.id, pushedRec.updatedAt, {
            data: authData,
            updatedAt: authUpdatedAt,
            deleted: authDeleted,
            rev: Number(auth.rev) || 0,
          });
        } else if (isPlainObject(result.record)) {
          // 被拒：用服务端权威记录覆盖本地
          applyPushRejection(store, result.record);
        } else if (typeof result.error === 'string') {
          logger?.warn(`推送条目被拒绝（${result.collection || '?'}/${result.id || '?'}）：${result.error}`);
        }
      }
    }

    // 2) 拉取远端变更（≤500/页），serverId 变化时重置游标全量拉取
    let resets = 0;
    for (let page = 0; page < 5000; page += 1) {
      const pageStartCursor = cursor;
      const payload = await requestJson(
        fetchImpl,
        `${baseUrl}/api/sync/pull?since=${encodeURIComponent(cursor)}&limit=${PULL_BATCH_SIZE}`,
        { method: 'GET', token },
      );
      if (!Array.isArray(payload.records)) throw new Error('拉取响应格式不正确');
      const remoteServerId = typeof payload.serverId === 'string' && payload.serverId ? payload.serverId : storedServerId;
      if (remoteServerId && storedServerId && remoteServerId !== storedServerId && resets < 3) {
        // 服务端身份变化（换服务器/恢复备份）：重置游标，从 0 全量拉取。
        resets += 1;
        storedServerId = remoteServerId;
        cursor = 0;
        setMetaSafe('server_id', storedServerId);
        setMetaSafe('server_cursor', 0);
        continue;
      }
      if (remoteServerId && !storedServerId) {
        storedServerId = remoteServerId;
        setMetaSafe('server_id', storedServerId);
      }
      // 每页远端记录写入包在一个事务内，避免逐条隐式提交。
      pulled += store.withTransaction(() => {
        let applied = 0;
        for (const remote of payload.records) {
          if (!isPlainObject(remote)) continue;
          const outcome = applyPulledRecord(store, remote);
          if (outcome !== 'skipped') applied += 1;
        }
        return applied;
      });
      const rawCursor = Number(payload.cursor);
      const hasMore = payload.hasMore === true;
      // 游标只前进不后退：服务端重建/恢复旧备份导致 cursor 变小时保持客户端已有游标。
      cursor = Number.isFinite(rawCursor) ? Math.max(pageStartCursor, rawCursor) : cursor;
      setMetaSafe('server_cursor', cursor);
      if (!hasMore) break;
      if (cursor <= pageStartCursor) break; // 防御服务端游标不前进导致死循环
    }

    const at = nowIso(now());
    setMetaSafe('last_sync_at', at);
    setMetaSafe('last_sync_ok', true);
    setMetaSafe('last_sync_error', '');
    setMetaSafe('last_sync_pushed', pushed);
    setMetaSafe('last_sync_pulled', pulled);
    return { ok: true, pushed, pulled, serverId: storedServerId, cursor, at };
  } catch (err) {
    const message = sanitizeErrorMessage(err?.message || err, settings);
    const at = nowIso(now());
    setMetaSafe('last_sync_at', at);
    setMetaSafe('last_sync_ok', false);
    setMetaSafe('last_sync_error', message);
    setMetaSafe('last_sync_pushed', pushed);
    setMetaSafe('last_sync_pulled', pulled);
    logger?.warn(`同步失败：${message}`);
    return { ok: false, error: message, pushed, pulled };
  }
}

/**
 * 本地同步调度器：启动后延迟 2 秒首次触发；按 syncIntervalSec（最小 5 秒）轮询；
 * 同一时刻不并发；autoSync=false 时只在手动 runOnce（/api/sync/now）时触发。
 */
export class SyncClient {
  constructor({ store, getSettings, settings = null, logger = null, fetchImpl = null, now = () => new Date() } = {}) {
    if (!store) throw new Error('SyncClient 需要 store');
    this.store = store;
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => settings || {};
    this.logger = logger;
    this.fetchImpl = fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    this.now = now;
    this._current = null;
    this._again = false;
    this._interval = null;
    this._startupTimer = null;
    this._stopped = true;
    this._started = false;
  }

  status() {
    const settings = this.getSettings() || {};
    const configured = String(settings.syncServerUrl ?? '').trim() !== '';
    return {
      configured,
      enabled: settings.autoSync !== false,
      running: Boolean(this._current),
      lastSyncAt: this.store.metaGet('last_sync_at', null),
      lastOk: this.store.metaGet('last_sync_ok', null),
      lastError: this.store.metaGet('last_sync_error', null),
      pushed: Number(this.store.metaGet('last_sync_pushed', 0)) || 0,
      pulled: Number(this.store.metaGet('last_sync_pulled', 0)) || 0,
      pending: this.store.countDirty(),
    };
  }

  _intervalMs() {
    const settings = this.getSettings() || {};
    const sec = Number(settings.syncIntervalSec);
    // 契约：默认 20 秒，最小 5 秒；非法/缺失回退默认 20。
    const safe = Number.isFinite(sec) ? Math.min(86400, Math.max(5, Math.floor(sec))) : 20;
    return safe * 1000;
  }

  _restartInterval() {
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    if (this._stopped) return;
    this._interval = setInterval(() => {
      this.trigger('timer');
    }, this._intervalMs());
    if (typeof this._interval.unref === 'function') this._interval.unref();
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._stopped = false;
    this._startupTimer = setTimeout(() => {
      this._startupTimer = null;
      this.trigger('startup');
    }, 2000);
    if (typeof this._startupTimer.unref === 'function') this._startupTimer.unref();
    this._restartInterval();
  }

  /** 触发一次同步（不并发）。autoSync=false 时定时/启动/设置触发都会被跳过。 */
  trigger(reason = 'timer') {
    if (this._stopped) return Promise.resolve(null);
    const settings = this.getSettings() || {};
    if (String(settings.syncServerUrl ?? '').trim() === '') return Promise.resolve(null);
    if (settings.autoSync === false) return Promise.resolve(null);
    if (this._current) {
      this._again = true;
      return this._current;
    }
    return this.runOnce(reason).catch((err) => ({
      ok: false,
      error: sanitizeErrorMessage(err?.message || err, settings),
      pushed: 0,
      pulled: 0,
    }));
  }

  /** 手动/立即同步：等待本次完成并返回结果；若已有同步在跑则等待它完成。 */
  async runOnce(reason = 'manual') {
    if (this._current) return this._current;
    if (this._stopped && reason !== 'manual') return null;
    const settings = this.getSettings() || {};
    const run = (async () => {
      try {
        const result = await runSyncClient({
          store: this.store,
          settings,
          fetchImpl: this.fetchImpl,
          logger: this.logger,
          now: this.now,
        });
        if (result?.ok) {
          this.logger?.info(`同步完成：推送 ${result.pushed} 条，拉取 ${result.pulled} 条`);
        } else if (!result?.skipped) {
          this.logger?.warn(`同步失败：${result?.error || '未知错误'}`);
        }
        return result;
      } catch (err) {
        const message = sanitizeErrorMessage(err?.message || err, settings);
        this.logger?.warn(`同步异常：${message}`);
        return { ok: false, error: message, pushed: 0, pulled: 0 };
      }
    })();
    this._current = run;
    try {
      return await run;
    } finally {
      this._current = null;
      if (this._again && !this._stopped) {
        this._again = false;
        const latest = this.getSettings() || {};
        if (String(latest.syncServerUrl ?? '').trim() !== '' && latest.autoSync !== false) {
          this.trigger('timer');
        }
      }
    }
  }

  /** PUT /api/local-settings 更新后调用：重启定时器，并在启用自动同步时立即尝试一次。 */
  reloadSettings() {
    if (this._stopped) return;
    this._restartInterval();
    const settings = this.getSettings() || {};
    if (String(settings.syncServerUrl ?? '').trim() !== '' && settings.autoSync !== false) {
      this.trigger('settings');
    }
  }

  stop() {
    this._stopped = true;
    this._started = false;
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    if (this._startupTimer) {
      clearTimeout(this._startupTimer);
      this._startupTimer = null;
    }
  }

  /** 优雅退出时等待在途同步结束（最多 timeoutMs）。 */
  async waitIdle(timeoutMs = 3000) {
    if (!this._current) return;
    await Promise.race([
      this._current.catch(() => {}),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  }
}

/** 请求远端服务器创建备份（POST /api/sync/backup）。 */
export async function requestRemoteBackup({ settings, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const baseUrl = String(settings?.syncServerUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new AppError('未配置同步服务器，无法请求远端备份', 400);
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new AppError('同步服务器地址无效', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('同步服务器地址必须是 http(s) 地址', 400);
  }
  try {
    const payload = await requestJson(fetchImpl, `${baseUrl}/api/backup`, {
      method: 'POST',
      token: String(settings?.syncToken ?? ''),
      body: {},
      timeoutMs: 30000,
    });
    if (!isPlainObject(payload.backup)) throw new Error('远端响应缺少 backup 字段');
    return { ok: true, backup: payload.backup, remote: payload, at: nowIso(now()) };
  } catch (err) {
    throw new AppError(`远端备份失败：${sanitizeErrorMessage(err?.message || err, settings)}`, 502);
  }
}

// ---------------------------------------------------------------------------
// 定时备份
// ---------------------------------------------------------------------------

/**
 * 备份调度器（local 与 server 都用）：
 * - 启动时若距上次备份超过 intervalMin 分钟（或从未备份过）则补一次；
 * - 之后每 intervalMin 分钟创建一次；intervalMin=0 禁用定时（仍可手动 POST /api/backup）。
 */
export class BackupScheduler {
  constructor({ store, intervalMin = 720, keep = 14, logger = null, now = () => new Date() } = {}) {
    if (!store) throw new Error('BackupScheduler 需要 store');
    this.store = store;
    this.intervalMin = Number.isFinite(Number(intervalMin)) && Number(intervalMin) >= 0 ? Number(intervalMin) : 720;
    this.keep = Number.isInteger(keep) && keep >= 1 ? keep : 14;
    this.logger = logger;
    this.now = typeof now === 'function' ? now : () => new Date();
    this._timer = null;
    this._startupHandle = null;
    this._stopped = true;
    this._started = false;
  }

  start({ deferStartup = false } = {}) {
    if (this._started) return;
    this._started = true;
    this._stopped = false;
    try {
      this.store.cleanupBackups(this.keep);
    } catch {
      /* 清理失败不影响启动 */
    }
    if (this.intervalMin <= 0) return;
    const lastAt = this.store.getBackupLastAt();
    const lastMs = lastAt ? Date.parse(lastAt) : NaN;
    const nowMs = this.now().getTime();
    const due = !Number.isFinite(lastMs) || nowMs - lastMs >= this.intervalMin * 60000;
    if (due) {
      const runStartupBackup = () => {
        if (this._stopped) return;
        try {
          this.backupNow('startup');
        } catch (err) {
          this.logger?.warn(`启动补备份失败：${err?.message || err}`);
        }
      };
      if (deferStartup) {
        // listen() 完成后调用时延后到下一轮事件循环，避免同步 VACUUM INTO 阻塞监听响应。
        this._startupHandle = setImmediate(() => {
          this._startupHandle = null;
          runStartupBackup();
        });
      } else {
        runStartupBackup();
      }
    }
    const ms = this.intervalMin * 60000;
    this._timer = setInterval(() => {
      try {
        this.backupNow('timer');
      } catch (err) {
        this.logger?.warn(`定时备份失败：${err?.message || err}`);
      }
    }, ms);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  backupNow(reason = 'manual') {
    const backup = this.store.createBackup();
    this.logger?.info(`已创建备份：${backup.file}（${backup.bytes} 字节${reason === 'manual' ? '' : `，触发：${reason}`}）`);
    return backup;
  }

  stop() {
    this._stopped = true;
    this._started = false;
    if (this._startupHandle) {
      clearImmediate(this._startupHandle);
      this._startupHandle = null;
    }
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

/** 供测试/调试：生成一个随机 client id（与 Store 的 dev- 前缀一致）。 */
export function randomClientId() {
  return randomId('dev-');
}

// 保留给未来扩展：打印任务幂等统计（不参与同步逻辑）。
export function summarizePrinterPayloadGrams(printers = []) {
  if (!Array.isArray(printers)) return 0;
  return printers.reduce((sum, p) => sum + toFiniteNumber(p?.materialGrams, 0), 0);
}

export { canonicalJSON };
