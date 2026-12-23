/**
 * src/sync.mjs — 同步服务端（push/pull/ingest）、本地同步客户端、定时同步与备份调度。
 *
 * 合并规则（契约 §4.3 / §8）：LWW，按 (updatedAt, canonicalJSON(data)) 字典序较大者胜，
 * tombstone 的 data 视为 {}；相同内容重复推送 accepted 且不增加 rev。
 */
import {
  AppError,
  canonicalJSON,
  compareHlc,
  compareLww,
  formatHlc,
  isCollection,
  isPlainObject,
  normalizeIsoTimestamp,
  nowIso,
  parseHlc,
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
export const MAX_FIELD_META_KEYS = 200;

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
  let hlc = '';
  if (entry.hlc !== undefined && entry.hlc !== null && entry.hlc !== '') {
    if (typeof entry.hlc !== 'string') return { ok: false, error: 'hlc 必须是字符串' };
    const text = entry.hlc.trim();
    if (text.length > 120) return { ok: false, error: 'hlc 过长（最多 120 字符）' };
    if (!parseHlc(text)) return { ok: false, error: 'hlc 必须是合法的 HLC 字符串' };
    hlc = text;
  }
  let fieldMeta = {};
  if (entry.fieldMeta !== undefined && entry.fieldMeta !== null) {
    if (!isPlainObject(entry.fieldMeta)) return { ok: false, error: 'fieldMeta 必须是对象' };
    const keys = Object.keys(entry.fieldMeta);
    if (keys.length > MAX_FIELD_META_KEYS) {
      return { ok: false, error: `fieldMeta 键过多（最多 ${MAX_FIELD_META_KEYS} 项）` };
    }
    for (const key of keys) {
      if (typeof key !== 'string' || key === '' || key.length > MAX_ID_LEN) {
        return { ok: false, error: 'fieldMeta 键无效' };
      }
      const value = entry.fieldMeta[key];
      if (typeof value !== 'string' || value.length > 120 || !parseHlc(value)) {
        return { ok: false, error: 'fieldMeta 值必须是合法的 HLC 字符串' };
      }
      fieldMeta[key] = value.trim();
    }
  }
  return { ok: true, entry: { collection, id, data, updatedAt, deleted, hlc, fieldMeta } };
}

function recordEnvelope(rec) {
  const env = {
    collection: rec.collection,
    id: rec.id,
    data: rec.deleted ? {} : rec.data,
    updatedAt: rec.updatedAt,
    deleted: rec.deleted === true,
    rev: Number(rec.rev) || 0,
  };
  const hlc = parseHlc(rec?.hlc) ? String(rec.hlc).trim() : '';
  const meta = isPlainObject(rec?.fieldMeta) ? normalizeFieldMetaMap(rec.fieldMeta) : {};
  if (hlc) {
    env.hlc = hlc;
    env.fieldMeta = meta;
  } else if (Object.keys(meta).length > 0) {
    env.fieldMeta = meta;
  }
  return env;
}

// ---------------------------------------------------------------------------
// 字段级 LWW / 数组按子项 id 合并 / 冲突留痕
// ---------------------------------------------------------------------------

function normalizeFieldMetaMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || key === '' || key.length > MAX_ID_LEN) continue;
    if (!parseHlc(value)) continue;
    out[key] = String(value).trim();
  }
  return out;
}

function legacyHlcFromIso(iso, node = 'legacy') {
  const ms = Date.parse(typeof iso === 'string' ? iso : '');
  if (!Number.isFinite(ms)) return formatHlc({ ts: 0, counter: 0, node });
  return formatHlc({ ts: Math.max(0, Math.floor(ms)), counter: 0, node });
}

function toMergeSide(rec) {
  const deleted = rec?.deleted === true;
  const data = deleted ? {} : isPlainObject(rec?.data) ? rec.data : {};
  const updatedAt = normalizeIsoTimestamp(rec?.updatedAt) || (typeof rec?.updatedAt === 'string' ? rec.updatedAt : '');
  const hlc = parseHlc(rec?.hlc) ? String(rec.hlc).trim() : '';
  const fieldMeta = normalizeFieldMetaMap(rec?.fieldMeta ?? rec?.field_meta);
  const collection = typeof rec?.collection === 'string' ? rec.collection : '';
  const id = typeof rec?.id === 'string' ? rec.id : typeof data.id === 'string' ? data.id : '';
  return { data, updatedAt, deleted, hlc, fieldMeta, collection, id };
}

function sideHasMeta(side) {
  return Boolean(side.hlc) || Object.keys(side.fieldMeta).length > 0;
}

function effectiveFieldHlc(side, path, topKey) {
  const direct = side.fieldMeta[path] || (topKey ? side.fieldMeta[topKey] : '');
  if (direct && parseHlc(direct)) return direct;
  if (side.hlc) return side.hlc;
  return legacyHlcFromIso(side.updatedAt);
}

function maxHlcText(a, b) {
  if (!a) return b || '';
  if (!b) return a;
  return compareHlc(a, b) >= 0 ? a : b;
}

function isIdObjectArray(arr) {
  if (!Array.isArray(arr)) return false;
  return arr.every((item) => isPlainObject(item) && typeof item.id === 'string' && item.id.trim() !== '');
}

function serializeConflictValue(value) {
  if (value === undefined) return 'null';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function makeConflictEntry(ctx, field, localVal, remoteVal, localHlc, remoteHlc, winner) {
  return {
    collection: ctx.collection || '',
    recordId: ctx.recordId || '',
    field,
    localVal: serializeConflictValue(localVal),
    remoteVal: serializeConflictValue(remoteVal),
    localHlc: localHlc || '',
    remoteHlc: remoteHlc || '',
    winner,
  };
}

function inferConcurrencyBase(localSide, remoteSide, excludePath) {
  let min = '';
  for (const side of [localSide, remoteSide]) {
    for (const [key, value] of Object.entries(side.fieldMeta)) {
      if (key === excludePath) continue;
      if (!parseHlc(value)) continue;
      if (!min || compareHlc(value, min) < 0) min = value;
    }
  }
  return min;
}

const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 同一字段两边都有有效 HLC 且来自不同节点、且都相对公共基线发生过修改时，视为并发冲突。 */
function isConcurrentFieldEdit(localSide, remoteSide, path, localHlc, remoteHlc) {
  if (!sideHasMeta(localSide) || !sideHasMeta(remoteSide)) return false;
  const parsedLocal = parseHlc(localHlc);
  const parsedRemote = parseHlc(remoteHlc);
  if (!parsedLocal || !parsedRemote) return false;
  if (parsedLocal.node && parsedRemote.node && parsedLocal.node === parsedRemote.node) return false;
  const base = inferConcurrencyBase(localSide, remoteSide, path);
  if (base) {
    return compareHlc(localHlc, base) > 0 && compareHlc(remoteHlc, base) > 0;
  }
  // 没有任何其他字段元数据可推断公共基线：双方均带 HLC 且同字段值不同，按并发冲突留痕。
  return true;
}

function pickFieldWinner(localVal, remoteVal, localHlc, remoteHlc, defaultWinner) {
  let cmp = compareHlc(localHlc, remoteHlc);
  if (cmp === 0) {
    if (defaultWinner === 'local') cmp = 1;
    else if (defaultWinner === 'remote') cmp = -1;
    else {
      const lc = canonicalJSON(localVal);
      const rc = canonicalJSON(remoteVal);
      cmp = lc === rc ? 0 : lc < rc ? -1 : 1;
    }
  }
  return { winner: cmp >= 0 ? 'local' : 'remote', cmp };
}

function laterIsoTimestamp(a, b) {
  const na = normalizeIsoTimestamp(a) || (typeof a === 'string' ? a : '');
  const nb = normalizeIsoTimestamp(b) || (typeof b === 'string' ? b : '');
  if (na && nb) return na >= nb ? na : nb;
  return na || nb || '';
}

function buildMergeResult({ data, updatedAt, deleted, hlc, fieldMeta, conflicts, localSide, remoteSide }) {
  const cleanData = deleted ? {} : isPlainObject(data) ? data : {};
  const mergedCanon = canonicalJSON({ data: cleanData, deleted });
  const localCanon = canonicalJSON({ data: localSide.deleted ? {} : localSide.data, deleted: localSide.deleted });
  const remoteCanon = canonicalJSON({ data: remoteSide.deleted ? {} : remoteSide.data, deleted: remoteSide.deleted });
  let winner;
  if (mergedCanon === localCanon && mergedCanon === remoteCanon) winner = 'same';
  else if (mergedCanon === localCanon) winner = 'local';
  else if (mergedCanon === remoteCanon) winner = 'remote';
  else winner = 'merged';
  return {
    data: cleanData,
    merged: cleanData,
    updatedAt,
    deleted,
    hlc: hlc || '',
    fieldMeta: deleted ? {} : fieldMeta || {},
    conflicts: conflicts || [],
    winner,
    record: {
      data: cleanData,
      updatedAt,
      deleted,
      hlc: hlc || '',
      fieldMeta: deleted ? {} : fieldMeta || {},
    },
  };
}

/**
 * 纯函数字段级合并：
 * - 任一方 tombstone / 双方均无 HLC 元数据 → 记录级 LWW（兼容老客户端）；
 * - 双方存活且至少一方带有效 hlc/fieldMeta → 顶层标量逐字段 HLC、一层普通对象按叶子路径、
 *   对象数组按子项 id 并集合并；同字段并发冲突写入 conflicts[] 并保留 HLC 胜者。
 */
export function mergeRecordFields(local, remote, { defaultWinner } = {}) {
  const localSide = toMergeSide(local);
  const remoteSide = toMergeSide(remote);
  const ctx = {
    collection: localSide.collection || remoteSide.collection || '',
    recordId: localSide.id || remoteSide.id || '',
  };

  // 1) tombstone 记录级比较（无 HLC 回退 updatedAt）
  if (localSide.deleted || remoteSide.deleted) {
    const localHlc = localSide.hlc || legacyHlcFromIso(localSide.updatedAt);
    const remoteHlc = remoteSide.hlc || legacyHlcFromIso(remoteSide.updatedAt);
    let cmp = compareHlc(localHlc, remoteHlc);
    if (cmp === 0) {
      const lww = compareLww(localSide, remoteSide);
      if (lww !== 0) cmp = lww;
      else if (localSide.deleted !== remoteSide.deleted) cmp = localSide.deleted ? 1 : -1;
    }
    const chosen = cmp >= 0 ? localSide : remoteSide;
    return buildMergeResult({
      data: chosen.deleted ? {} : chosen.data,
      updatedAt: chosen.updatedAt,
      deleted: chosen.deleted,
      hlc: chosen.hlc,
      fieldMeta: chosen.fieldMeta,
      conflicts: [],
      localSide,
      remoteSide,
    });
  }

  // 2) 双方都无任何 HLC 元数据 → 原有 compareLww（100% 老客户端兼容）
  if (!sideHasMeta(localSide) && !sideHasMeta(remoteSide)) {
    const cmp = compareLww(localSide, remoteSide);
    const chosen = cmp >= 0 ? localSide : remoteSide;
    return buildMergeResult({
      data: chosen.data,
      updatedAt: chosen.updatedAt,
      deleted: false,
      hlc: chosen.hlc,
      fieldMeta: chosen.fieldMeta,
      conflicts: [],
      localSide,
      remoteSide,
    });
  }

  const conflicts = [];
  const mergedMeta = {};
  const mergedData = {};

  function mergeIdArrayAt({ path, topKey, fieldLabel, localArr, remoteArr }) {
    const lHlc = effectiveFieldHlc(localSide, path, topKey);
    const rHlc = effectiveFieldHlc(remoteSide, path, topKey);
    const lMap = new Map();
    const rMap = new Map();
    for (const item of localArr) if (!lMap.has(item.id)) lMap.set(item.id, item);
    for (const item of remoteArr) if (!rMap.has(item.id)) rMap.set(item.id, item);
    const ids = [];
    const seen = new Set();
    for (const item of localArr) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        ids.push(item.id);
      }
    }
    for (const item of remoteArr) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        ids.push(item.id);
      }
    }
    const out = [];
    for (const itemId of ids) {
      const inLocal = lMap.has(itemId);
      const inRemote = rMap.has(itemId);
      if (inLocal && !inRemote) {
        out.push(lMap.get(itemId));
        continue;
      }
      if (!inLocal && inRemote) {
        out.push(rMap.get(itemId));
        continue;
      }
      const lItem = lMap.get(itemId);
      const rItem = rMap.get(itemId);
      if (canonicalJSON(lItem) === canonicalJSON(rItem)) {
        out.push(lItem);
        continue;
      }
      const { winner } = pickFieldWinner(lItem, rItem, lHlc, rHlc, defaultWinner);
      if (isConcurrentFieldEdit(localSide, remoteSide, path, lHlc, rHlc)) {
        conflicts.push(
          makeConflictEntry(ctx, `${fieldLabel}.${itemId}`, lItem, rItem, lHlc, rHlc, winner),
        );
      }
      out.push(winner === 'local' ? lItem : rItem);
    }
    return { value: out, hlc: maxHlcText(lHlc, rHlc) };
  }

  function mergeLeafAt({ path, topKey, fieldLabel, localHas, localVal, remoteHas, remoteVal }) {
    if (!localHas && !remoteHas) return { has: false };
    if (localHas && !remoteHas) {
      const lHlc = effectiveFieldHlc(localSide, path, topKey);
      const rHlc = effectiveFieldHlc(remoteSide, path, topKey);
      const keep = compareHlc(lHlc, rHlc) >= 0;
      return keep ? { has: true, value: localVal, hlc: lHlc } : { has: false, hlc: rHlc };
    }
    if (!localHas && remoteHas) {
      const lHlc = effectiveFieldHlc(localSide, path, topKey);
      const rHlc = effectiveFieldHlc(remoteSide, path, topKey);
      const keep = compareHlc(rHlc, lHlc) >= 0;
      return keep ? { has: true, value: remoteVal, hlc: rHlc } : { has: false, hlc: lHlc };
    }
    if (canonicalJSON(localVal) === canonicalJSON(remoteVal)) {
      const lHlc = effectiveFieldHlc(localSide, path, topKey);
      const rHlc = effectiveFieldHlc(remoteSide, path, topKey);
      return { has: true, value: localVal, hlc: maxHlcText(lHlc, rHlc) };
    }
    const lHlc = effectiveFieldHlc(localSide, path, topKey);
    const rHlc = effectiveFieldHlc(remoteSide, path, topKey);
    const { winner } = pickFieldWinner(localVal, remoteVal, lHlc, rHlc, defaultWinner);
    if (isConcurrentFieldEdit(localSide, remoteSide, path, lHlc, rHlc)) {
      conflicts.push(
        makeConflictEntry(ctx, fieldLabel, localVal, remoteVal, lHlc, rHlc, winner),
      );
    }
    return { has: true, value: winner === 'local' ? localVal : remoteVal, hlc: winner === 'local' ? lHlc : rHlc };
  }

  const localKeys = Object.keys(localSide.data);
  const allKeys = [...localKeys];
  for (const key of Object.keys(remoteSide.data)) {
    if (!allKeys.includes(key)) allKeys.push(key);
  }
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  for (const key of allKeys) {
    if (UNSAFE_MERGE_KEYS.has(key)) continue;
    const lHas = hasOwn(localSide.data, key);
    const rHas = hasOwn(remoteSide.data, key);
    const lVal = localSide.data[key];
    const rVal = remoteSide.data[key];

    if (lHas && rHas && isPlainObject(lVal) && isPlainObject(rVal)) {
      const leafKeys = Object.keys(lVal).filter((k) => !UNSAFE_MERGE_KEYS.has(k));
      for (const leaf of Object.keys(rVal)) {
        if (!UNSAFE_MERGE_KEYS.has(leaf) && !leafKeys.includes(leaf)) leafKeys.push(leaf);
      }
      const mergedObj = {};
      for (const leaf of leafKeys) {
        const path = `${key}.${leaf}`;
        const leafLocalHas = hasOwn(lVal, leaf);
        const leafRemoteHas = hasOwn(rVal, leaf);
        if (
          leafLocalHas &&
          leafRemoteHas &&
          isIdObjectArray(lVal[leaf]) &&
          isIdObjectArray(rVal[leaf])
        ) {
          const arr = mergeIdArrayAt({
            path,
            topKey: key,
            fieldLabel: path,
            localArr: lVal[leaf],
            remoteArr: rVal[leaf],
          });
          mergedObj[leaf] = arr.value;
          mergedMeta[path] = arr.hlc;
          continue;
        }
        const leafRes = mergeLeafAt({
          path,
          topKey: key,
          fieldLabel: path,
          localHas: leafLocalHas,
          localVal: lVal[leaf],
          remoteHas: leafRemoteHas,
          remoteVal: rVal[leaf],
        });
        if (leafRes.has) {
          mergedObj[leaf] = leafRes.value;
          mergedMeta[path] = leafRes.hlc;
        }
      }
      mergedData[key] = mergedObj;
      const lTopHlc = effectiveFieldHlc(localSide, key, '');
      const rTopHlc = effectiveFieldHlc(remoteSide, key, '');
      mergedMeta[key] = maxHlcText(lTopHlc, rTopHlc);
      continue;
    }

    if (lHas && rHas && isIdObjectArray(lVal) && isIdObjectArray(rVal)) {
      const arr = mergeIdArrayAt({
        path: key,
        topKey: key,
        fieldLabel: key,
        localArr: lVal,
        remoteArr: rVal,
      });
      mergedData[key] = arr.value;
      mergedMeta[key] = arr.hlc;
      continue;
    }

    const res = mergeLeafAt({
      path: key,
      topKey: key,
      fieldLabel: key,
      localHas: lHas,
      localVal: lVal,
      remoteHas: rHas,
      remoteVal: rVal,
    });
    if (res.has) {
      mergedData[key] = res.value;
      mergedMeta[key] = res.hlc;
    }
  }

  let mergedHlc = '';
  const candidates = [localSide.hlc, remoteSide.hlc, ...Object.values(mergedMeta)];
  for (const candidate of candidates) {
    if (!candidate || !parseHlc(candidate)) continue;
    if (!mergedHlc || compareHlc(candidate, mergedHlc) > 0) mergedHlc = candidate;
  }
  const mergedUpdatedAt = laterIsoTimestamp(localSide.updatedAt, remoteSide.updatedAt);
  return buildMergeResult({
    data: mergedData,
    updatedAt: mergedUpdatedAt,
    deleted: false,
    hlc: mergedHlc,
    fieldMeta: mergedMeta,
    conflicts,
    localSide,
    remoteSide,
  });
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

  const txResult = store.withTransaction(() => {
    let rev = store.maxRev();
    const out = [];
    let maxAcceptedHlc = '';
    const trackHlc = (value) => {
      if (value && parseHlc(value) && (!maxAcceptedHlc || compareHlc(value, maxAcceptedHlc) > 0)) {
        maxAcceptedHlc = value;
      }
    };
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
          hlc: incoming.hlc,
          fieldMeta: incoming.fieldMeta,
        });
        trackHlc(incoming.hlc);
        out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(saved) });
        continue;
      }
      const incomingHasMeta = Boolean(incoming.hlc) || Object.keys(incoming.fieldMeta).length > 0;
      if (!incomingHasMeta) {
        // 无 hlc/fieldMeta 的纯老客户端请求：100% 沿用原有 compareLww 逻辑（并清空旧元数据）。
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
            hlc: '',
            fieldMeta: {},
          });
          out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(saved) });
        } else if (cmp === 0) {
          // 幂等：内容完全相同，accepted 但不增加 rev。
          out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(existing) });
        } else {
          out.push({ collection: incoming.collection, id: incoming.id, accepted: false, record: recordEnvelope(existing) });
        }
        continue;
      }

      // 双方存活且至少一方带 HLC 元数据：字段级合并 + 冲突留痕。
      const existingRecord = {
        collection: existing.collection,
        id: existing.id,
        data: existing.deleted ? {} : existing.data,
        updatedAt: existing.updatedAt,
        deleted: existing.deleted,
        hlc: existing.hlc,
        fieldMeta: existing.fieldMeta,
      };
      const incomingRecord = {
        collection: incoming.collection,
        id: incoming.id,
        data: incoming.deleted ? {} : incoming.data,
        updatedAt: incoming.updatedAt,
        deleted: incoming.deleted,
        hlc: incoming.hlc,
        fieldMeta: incoming.fieldMeta,
      };
      const merge = mergeRecordFields(existingRecord, incomingRecord);
      for (const conflict of merge.conflicts) {
        try {
          store.addSyncConflict({
            collection: incoming.collection,
            recordId: incoming.id,
            field: conflict.field,
            localVal: conflict.localVal,
            remoteVal: conflict.remoteVal,
            localHlc: conflict.localHlc,
            remoteHlc: conflict.remoteHlc,
            winner: conflict.winner,
          });
        } catch {
          /* 冲突留痕失败不应影响同步结果 */
        }
      }
      const incomingCanon = canonicalJSON({
        data: incoming.deleted ? {} : incoming.data,
        deleted: incoming.deleted,
      });
      const existingCanon = canonicalJSON({
        data: existing.deleted ? {} : existing.data,
        deleted: existing.deleted,
      });
      const mergedCanon = canonicalJSON({
        data: merge.deleted ? {} : merge.data,
        deleted: merge.deleted,
      });
      if (mergedCanon === existingCanon) {
        if (mergedCanon === incomingCanon) {
          // 内容相同：幂等 accepted，不增加 rev。
          out.push({ collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(existing) });
        } else {
          // incoming 全败：拒绝并返回服务端权威记录。
          out.push({ collection: incoming.collection, id: incoming.id, accepted: false, record: recordEnvelope(existing) });
        }
        continue;
      }
      rev += 1;
      const saved = store.upsertSyncedRecord(incoming.collection, incoming.id, {
        data: merge.data,
        updatedAt: merge.updatedAt,
        deleted: merge.deleted,
        dirty: false,
        rev,
        hlc: merge.hlc,
        fieldMeta: merge.fieldMeta,
      });
      trackHlc(merge.hlc);
      const entry = { collection: incoming.collection, id: incoming.id, accepted: true, record: recordEnvelope(saved) };
      if (mergedCanon !== incomingCanon && mergedCanon !== existingCanon) {
        entry.merged = true;
      }
      out.push(entry);
    }
    return { out, maxAcceptedHlc };
  });
  const results = txResult.out;
  if (txResult.maxAcceptedHlc) {
    try {
      store.advanceHlc(txResult.maxAcceptedHlc);
    } catch {
      /* meta 写入失败不影响 push 结果 */
    }
  }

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
 * - 本地脏且远端带 HLC 元数据：字段级合并（无损融合，冲突写入 sync_conflicts）；
 * - 本地脏且远端为老格式：原有 compareLww，本地更大则保留，否则覆盖并标净；
 * - 本地不存在：插入并标净。
 * @returns {'applied'|'kept'|'skipped'}
 */
function normalizeOptionalSyncMeta(obj) {
  const hlc = parseHlc(obj?.hlc) ? String(obj.hlc).trim() : '';
  const fieldMeta = isPlainObject(obj?.fieldMeta) ? normalizeFieldMetaMap(obj.fieldMeta) : {};
  return { hlc, fieldMeta, hasMeta: Boolean(hlc) || Object.keys(fieldMeta).length > 0 };
}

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
  const { hlc, fieldMeta, hasMeta } = normalizeOptionalSyncMeta(remote);
  const local = store.getRow(collection, id);
  if (local && local.dirty) {
    if (hasMeta) {
      const localRecord = {
        collection,
        id,
        data: local.deleted ? {} : local.data,
        updatedAt: local.updatedAt,
        deleted: local.deleted,
        hlc: local.hlc,
        fieldMeta: local.fieldMeta,
      };
      const remoteRecord = {
        collection,
        id,
        data,
        updatedAt,
        deleted,
        hlc,
        fieldMeta,
      };
      const merge = mergeRecordFields(localRecord, remoteRecord);
      for (const conflict of merge.conflicts) {
        try {
          store.addSyncConflict({
            collection,
            recordId: id,
            field: conflict.field,
            localVal: conflict.localVal,
            remoteVal: conflict.remoteVal,
            localHlc: conflict.localHlc,
            remoteHlc: conflict.remoteHlc,
            winner: conflict.winner,
          });
        } catch {
          /* 冲突留痕失败不影响同步 */
        }
      }
      const localCanon = canonicalJSON({ data: local.deleted ? {} : local.data, deleted: local.deleted });
      const remoteCanon = canonicalJSON({ data: deleted ? {} : data, deleted });
      const mergedCanon = canonicalJSON({ data: merge.deleted ? {} : merge.data, deleted: merge.deleted });
      if (mergedCanon === localCanon) return 'kept';
      const remoteWins = mergedCanon === remoteCanon;
      store.upsertSyncedRecord(collection, id, {
        data: merge.data,
        updatedAt: merge.updatedAt,
        deleted: merge.deleted,
        dirty: !remoteWins,
        rev,
        hlc: merge.hlc,
        fieldMeta: merge.fieldMeta,
      });
      if (merge.hlc) {
        try {
          store.advanceHlc(merge.hlc);
        } catch {
          /* ignore */
        }
      }
      return 'applied';
    }
    const localEnv = { updatedAt: comparableTimestamp(local.updatedAt), data: local.data, deleted: local.deleted };
    if (compareLww(localEnv, remoteEnv) > 0) return 'kept';
  }
  store.upsertSyncedRecord(collection, id, { data, updatedAt, deleted, dirty: false, rev, hlc, fieldMeta });
  if (hlc) {
    try {
      store.advanceHlc(hlc);
    } catch {
      /* ignore */
    }
  }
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
  const { hlc, fieldMeta, hasMeta } = normalizeOptionalSyncMeta(envelope);
  const remoteData = deleted ? {} : { ...envelope.data, id };
  const remoteEnv = {
    updatedAt,
    data: remoteData,
    deleted,
    rev: Number(envelope.rev) || 0,
  };
  const local = store.getRow(collection, id);
  if (local && local.dirty) {
    if (hasMeta) {
      const localHlc = local.hlc || legacyHlcFromIso(comparableTimestamp(local.updatedAt));
      const remoteHlc = hlc || legacyHlcFromIso(updatedAt);
      if (compareHlc(localHlc, remoteHlc) > 0) return;
    } else {
      const localEnv = { updatedAt: comparableTimestamp(local.updatedAt), data: local.data, deleted: local.deleted };
      // 正常情况下服务端权威记录胜出；若本地在推送期间又产生了更大的新编辑，则保留本地，下轮再推，避免丢失用户输入。
      if (compareLww(localEnv, remoteEnv) > 0) return;
    }
  }
  store.upsertSyncedRecord(collection, id, {
    data: remoteEnv.data,
    updatedAt: remoteEnv.updatedAt,
    deleted: remoteEnv.deleted,
    dirty: false,
    rev: remoteEnv.rev,
    hlc,
    fieldMeta,
  });
  if (hlc) {
    try {
      store.advanceHlc(hlc);
    } catch {
      /* ignore */
    }
  }
}

/** 归一化同步 Peer 列表：忽略非法项与重复 id；enabled 默认 true。 */
export function normalizeSyncPeers(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    const url = typeof item.url === 'string' ? item.url.trim().replace(/\/+$/, '') : '';
    out.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      url,
      token: typeof item.token === 'string' ? item.token : '',
      enabled: item.enabled !== false,
    });
  }
  return out;
}

/** 是否存在已启用的 syncPeers（带 http(s) 地址）。 */
export function hasEnabledSyncPeers(settings = {}) {
  return normalizeSyncPeers(settings?.syncPeers).some((peer) => peer.enabled && peer.url !== '');
}

/** 是否配置了任意同步目标（单 syncServerUrl 或已启用 syncPeers）。 */
export function hasConfiguredSyncTargets(settings = {}) {
  if (String(settings?.syncServerUrl ?? '').trim() !== '') return true;
  return hasEnabledSyncPeers(settings);
}

/** 对单个同步目标执行 push（≤200/批）+ pull（≤500/页），使用独立 meta 游标键。 */
async function syncSingleTarget({
  store,
  baseUrl,
  token,
  fetchImpl,
  logger,
  now,
  dirtySnapshot,
  serverIdKey,
  cursorKey,
  setMetaSafe,
  deferClean = false,
}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error('同步服务器地址不是合法 URL');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('同步服务器地址必须是 http(s) 地址');
  }

  let pushed = 0;
  let pulled = 0;
  const acceptedClean = [];
  let storedServerId = store.metaGet(serverIdKey, null);
  let cursor = Number(store.metaGet(cursorKey, 0)) || 0;

  // 1) 推送全部 dirty 记录（≤200/批）
  const dirty = Array.isArray(dirtySnapshot) ? dirtySnapshot : [];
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
        const patch = {
          data: authData,
          updatedAt: authUpdatedAt,
          deleted: authDeleted,
          rev: Number(auth.rev) || 0,
        };
        if (auth.hlc !== undefined) {
          const meta = normalizeOptionalSyncMeta(auth);
          patch.hlc = meta.hlc;
          patch.fieldMeta = meta.fieldMeta;
        }
        if (deferClean) {
          acceptedClean.push({
            key,
            collection: result.collection,
            id: result.id,
            updatedAt: pushedRec.updatedAt,
            patch,
          });
        } else {
          store.markCleanIfUnchanged(result.collection, result.id, pushedRec.updatedAt, patch);
        }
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
      setMetaSafe(serverIdKey, storedServerId);
      setMetaSafe(cursorKey, 0);
      continue;
    }
    if (remoteServerId && !storedServerId) {
      storedServerId = remoteServerId;
      setMetaSafe(serverIdKey, storedServerId);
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
    setMetaSafe(cursorKey, cursor);
    if (!hasMore) break;
    if (cursor <= pageStartCursor) break; // 防御服务端游标不前进导致死循环
  }

  const at = nowIso(now());
  return { pushed, pulled, serverId: storedServerId || null, cursor, at, acceptedClean };
}

/**
 * 执行一轮完整同步：既兼容原有单 syncServerUrl，也支持依次遍历已启用的 syncPeers
 * （每个 peer 使用独立的 peer_cursor:<id> / peer_server_id:<id> 游标）。
 * 永远不抛异常；失败写入 last_sync_* 并返回 {ok:false,error}。
 */
export async function runSyncClient({ store, settings, fetchImpl = globalThis.fetch, logger = null, now = () => new Date() } = {}) {
  if (!store) throw new Error('runSyncClient 需要 store');
  const legacyUrl = String(settings?.syncServerUrl ?? '').trim().replace(/\/+$/, '');
  const legacyToken = String(settings?.syncToken ?? '');
  const legacyConfigured = legacyUrl !== '';
  const peers = normalizeSyncPeers(settings?.syncPeers);
  const enabledPeers = peers.filter((peer) => peer.enabled && peer.url !== '');
  if (!legacyConfigured && enabledPeers.length === 0) {
    return { ok: false, skipped: true, error: '未配置同步服务器', pushed: 0, pulled: 0 };
  }
  const setMetaSafe = (key, value) => {
    try {
      store.metaSet(key, value);
    } catch {
      /* 关闭过程中的写入失败忽略 */
    }
  };
  const dirtySnapshot = typeof store.dirtySyncRecords === 'function' ? store.dirtySyncRecords() : store.dirtyRecords();
  const targets = [];
  if (legacyConfigured) {
    targets.push({ kind: 'legacy', id: '', name: '', url: legacyUrl, token: legacyToken });
  }
  for (const peer of enabledPeers) {
    targets.push({ kind: 'peer', id: peer.id, name: peer.name, url: peer.url, token: peer.token });
  }

  let totalPushed = 0;
  let totalPulled = 0;
  let firstError = '';
  const targetResults = [];
  const peerResults = [];

  const deferClean = targets.length > 1;
  const acceptedCountByKey = new Map();
  const latestCleanByKey = new Map();

  for (const target of targets) {
    const isLegacy = target.kind === 'legacy';
    const serverIdKey = isLegacy ? 'server_id' : `peer_server_id:${target.id}`;
    const cursorKey = isLegacy ? 'server_cursor' : `peer_cursor:${target.id}`;
    try {
      const res = await syncSingleTarget({
        store,
        baseUrl: target.url,
        token: target.token,
        fetchImpl,
        logger,
        now,
        dirtySnapshot,
        serverIdKey,
        cursorKey,
        setMetaSafe,
        deferClean,
      });
      if (deferClean && Array.isArray(res.acceptedClean)) {
        for (const item of res.acceptedClean) {
          acceptedCountByKey.set(item.key, (acceptedCountByKey.get(item.key) || 0) + 1);
          latestCleanByKey.set(item.key, item);
        }
      }
      totalPushed += res.pushed;
      totalPulled += res.pulled;
      targetResults.push({ target, res });
      if (!isLegacy) {
        const peerStatus = {
          id: target.id,
          name: target.name,
          url: target.url,
          lastSyncAt: res.at,
          lastOk: true,
          lastError: '',
          pushed: res.pushed,
          pulled: res.pulled,
          serverId: res.serverId ?? null,
          cursor: res.cursor ?? 0,
        };
        setMetaSafe(`peer_status:${target.id}`, peerStatus);
        peerResults.push({
          id: target.id,
          name: target.name,
          url: target.url,
          ok: true,
          pushed: res.pushed,
          pulled: res.pulled,
          serverId: res.serverId ?? null,
          cursor: res.cursor ?? 0,
          at: res.at,
        });
      }
    } catch (err) {
      const rawMessage = err?.message || err;
      const message = sanitizeErrorMessage(
        sanitizeErrorMessage(rawMessage, { syncToken: legacyToken }),
        { syncToken: target.token },
      );
      if (!firstError) firstError = message;
      targetResults.push({ target, failure: true, message });
      if (!isLegacy) {
        const failedAt = nowIso(now());
        const failedStatus = {
          id: target.id,
          name: target.name,
          url: target.url,
          lastSyncAt: failedAt,
          lastOk: false,
          lastError: message,
          pushed: 0,
          pulled: 0,
          serverId: store.metaGet(serverIdKey, null),
          cursor: Number(store.metaGet(cursorKey, 0)) || 0,
        };
        setMetaSafe(`peer_status:${target.id}`, failedStatus);
        peerResults.push({
          id: target.id,
          name: target.name,
          url: target.url,
          ok: false,
          error: message,
          pushed: 0,
          pulled: 0,
          serverId: failedStatus.serverId,
          cursor: failedStatus.cursor,
          at: failedAt,
        });
      }
      logger?.warn(`同步失败${isLegacy ? '' : `（Peer ${target.name || target.id}）`}：${message}`);
    }
  }

  const at = nowIso(now());
  const allOk = targetResults.every((item) => !item.failure);
  if (deferClean && allOk) {
    for (const [key, item] of latestCleanByKey.entries()) {
      if ((acceptedCountByKey.get(key) || 0) === targets.length) {
        store.markCleanIfUnchanged(item.collection, item.id, item.updatedAt, item.patch);
      }
    }
  }
  setMetaSafe('last_sync_at', at);
  setMetaSafe('last_sync_ok', allOk);
  setMetaSafe('last_sync_error', allOk ? '' : firstError);
  setMetaSafe('last_sync_pushed', totalPushed);
  setMetaSafe('last_sync_pulled', totalPulled);

  if (targets.length === 1 && targets[0].kind === 'legacy') {
    const item = targetResults[0];
    if (item.failure) {
      return { ok: false, error: item.message, pushed: totalPushed, pulled: totalPulled };
    }
    return {
      ok: true,
      pushed: totalPushed,
      pulled: totalPulled,
      serverId: item.res.serverId ?? null,
      cursor: item.res.cursor ?? 0,
      at,
    };
  }

  const legacyResult = targetResults.find((item) => item.target.kind === 'legacy');
  const out = { ok: allOk, pushed: totalPushed, pulled: totalPulled, at, peers: peerResults };
  if (firstError) out.error = firstError;
  if (legacyResult && !legacyResult.failure) {
    out.serverId = legacyResult.res.serverId ?? null;
    out.cursor = legacyResult.res.cursor ?? 0;
  }
  return out;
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
    const configured = hasConfiguredSyncTargets(settings);
    const peers = normalizeSyncPeers(settings.syncPeers).map((peer) => {
      const stored = this.store.metaGet(`peer_status:${peer.id}`, null);
      const meta = isPlainObject(stored) ? stored : {};
      const serverId = this.store.metaGet(`peer_server_id:${peer.id}`, meta.serverId ?? null);
      const cursor = Number(this.store.metaGet(`peer_cursor:${peer.id}`, meta.cursor ?? 0)) || 0;
      return {
        id: peer.id,
        name: peer.name,
        url: peer.url,
        enabled: peer.enabled,
        configured: Boolean(peer.enabled && peer.url),
        lastSyncAt: meta.lastSyncAt ?? null,
        lastOk: meta.lastOk ?? null,
        lastError: meta.lastError ?? null,
        pushed: Number(meta.pushed) || 0,
        pulled: Number(meta.pulled) || 0,
        serverId: serverId || null,
        cursor,
      };
    });
    const conflictCount =
      typeof this.store.countUnresolvedConflicts === 'function' ? this.store.countUnresolvedConflicts() : 0;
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
      peers,
      conflictCount,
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
    if (!hasConfiguredSyncTargets(settings)) return Promise.resolve(null);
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
        if (hasConfiguredSyncTargets(latest) && latest.autoSync !== false) {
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
    if (hasConfiguredSyncTargets(settings) && settings.autoSync !== false) {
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
