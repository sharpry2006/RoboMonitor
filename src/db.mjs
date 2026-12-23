/**
 * src/db.mjs — 基于内置 node:sqlite 的零依赖 Store。
 *
 * 表结构（契约 §8）：
 *   records(collection,id,data JSON,updated_at,deleted,dirty,rev) 主键 (collection,id)
 *   meta(key,value)
 *   local_settings(key,value)
 *
 * local 模式：本地写入 dirty=1、updatedAt=nowIso()；server 模式：dirty 无意义、每次变更分配单调 rev。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import {
  AppError,
  COLLECTIONS,
  backupStamp,
  canonicalJSON,
  compareHlc,
  formatHlc,
  isCollection,
  isPlainObject,
  normalizeIsoTimestamp,
  nowIso,
  parseHlc,
  randomHex,
  receiveHlc,
  safeJsonParse,
  tickHlc,
  VERSION,
} from './util.mjs';
import { buildSeedRecords, SEED_UPDATED_AT } from './seed.mjs';

const BACKUP_FILE_RE = /^rmmonitor-\d{8}-\d{6}(?:-\d{1,4})?\.sqlite$/;
const MAX_ID_LEN = 200;

/** 同一秒内多次备份（-1、-2…）按时间戳与序号自然倒序，避免 mtime 相同时误删最新备份。 */
function compareBackupNamesDesc(a, b) {
  const parse = (name) => {
    const m = /^rmmonitor-(\d{8}-\d{6})(?:-(\d{1,4}))?\.sqlite$/.exec(name);
    return m ? { stamp: m[1], seq: m[2] ? Number(m[2]) : 0 } : { stamp: '', seq: 0 };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.stamp !== pb.stamp) return pa.stamp < pb.stamp ? 1 : -1;
  return pb.seq - pa.seq;
}

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sameIsoTimestamp(a, b) {
  const na = normalizeIsoTimestamp(a);
  const nb = normalizeIsoTimestamp(b);
  if (na && nb) return na === nb;
  return String(a ?? '') === String(b ?? '');
}

function validHlcOrEmpty(value) {
  return parseHlc(value) ? String(value).trim() : '';
}

function normalizeFieldMeta(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || key === '' || key.length > 200) continue;
    if (!parseHlc(value)) continue;
    out[key] = String(value).trim();
  }
  return out;
}

function legacyHlcFromIso(iso, node = 'legacy') {
  const ms = Date.parse(typeof iso === 'string' ? iso : '');
  if (!Number.isFinite(ms)) return '';
  return formatHlc({ ts: Math.max(0, Math.floor(ms)), counter: 0, node });
}

function sameJsonValue(a, b) {
  return canonicalJSON(a) === canonicalJSON(b);
}

const UNSAFE_CONFLICT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeConflictKey(key) {
  if (!key || UNSAFE_CONFLICT_KEYS.has(key)) {
    throw new AppError('冲突字段路径非法', 400);
  }
}

/** 把冲突中的败方值写回记录数据（支持顶层字段、嵌套叶子路径与任意层级 id 对象数组）。 */
function applyConflictFieldValue(data, field, value) {
  const segments = String(field ?? '').split('.');
  if (!segments.length || segments.some((s) => !s)) {
    throw new AppError('冲突字段路径非法', 400);
  }
  for (const seg of segments) assertSafeConflictKey(seg);

  let cursor = data;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (Array.isArray(cursor)) {
      const idx = cursor.findIndex((item) => isPlainObject(item) && item.id === seg);
      if (idx >= 0) {
        cursor[idx] = isPlainObject(cursor[idx]) ? { ...cursor[idx] } : {};
        cursor = cursor[idx];
      } else {
        const nextObj = { id: seg };
        cursor.push(nextObj);
        cursor = nextObj;
      }
      continue;
    }
    if (Array.isArray(cursor[seg])) {
      cursor[seg] = cursor[seg].slice();
      cursor = cursor[seg];
      continue;
    }
    if (!isPlainObject(cursor[seg])) cursor[seg] = {};
    else cursor[seg] = { ...cursor[seg] };
    cursor = cursor[seg];
  }

  const last = segments[segments.length - 1];
  if (Array.isArray(cursor)) {
    const idx = cursor.findIndex((item) => isPlainObject(item) && item.id === last);
    if (isPlainObject(value)) {
      const next = { ...value };
      if (typeof next.id !== 'string' || next.id === '') next.id = last;
      if (idx >= 0) cursor[idx] = next;
      else cursor.push(next);
    } else if (idx >= 0) {
      cursor[idx] = value;
    } else {
      cursor.push(value);
    }
    return;
  }
  cursor[last] = value;
}

function rowToRecord(row) {
  if (!row) return null;
  const parsedMeta = safeJsonParse(row.field_meta, {});
  return {
    collection: row.collection,
    id: row.id,
    data: safeJsonParse(row.data, {}) ?? {},
    updatedAt: row.updated_at,
    deleted: Number(row.deleted) === 1,
    dirty: Number(row.dirty) === 1,
    rev: Number(row.rev) || 0,
    hlc: validHlcOrEmpty(row.hlc),
    fieldMeta: isPlainObject(parsedMeta) ? normalizeFieldMeta(parsedMeta) : {},
  };
}

function rowToConflict(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    collection: row.collection,
    recordId: row.record_id,
    field: row.field,
    localVal: row.local_val,
    remoteVal: row.remote_val,
    localHlc: row.local_hlc || '',
    remoteHlc: row.remote_hlc || '',
    winner: row.winner,
    resolved: Number(row.resolved) === 1,
    createdAt: row.created_at,
  };
}

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    group: row.group_name || '',
    memberId: row.member_id || '',
    active: Number(row.active) === 1,
    prefs: safeJsonParse(row.prefs, {}) ?? {},
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at ?? null,
  };
}

function textCompare(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function cmpOrderId(a, b) {
  const ao = Number.isFinite(Number(a?.order)) && a?.order !== null && a?.order !== '' ? Number(a.order) : Number.MAX_SAFE_INTEGER;
  const bo = Number.isFinite(Number(b?.order)) && b?.order !== null && b?.order !== '' ? Number(b.order) : Number.MAX_SAFE_INTEGER;
  if (ao !== bo) return ao - bo;
  return textCompare(a?.id, b?.id);
}

function sortCollectionItems(collection, items) {
  const arr = items.slice();
  switch (collection) {
    case 'settings':
    case 'vehicles':
    case 'members':
    case 'budgets':
    case 'projects':
    case 'manufacturers':
    case 'sponsors':
      return arr.sort(cmpOrderId);
    case 'tasks':
      return arr.sort((a, b) => textCompare(a.dueDate, b.dueDate) || textCompare(a.id, b.id));
    case 'transactions':
      return arr.sort((a, b) => textCompare(b.date, a.date) || textCompare(a.id, b.id));
    case 'reimbursements':
      return arr.sort((a, b) => textCompare(b.submittedAt, a.submittedAt) || textCompare(a.id, b.id));
    case 'printJobs':
      return arr.sort((a, b) => textCompare(b.startedAt, a.startedAt) || textCompare(a.id, b.id));
    case 'printers':
      return arr.sort((a, b) => {
        const an = String(a.name ?? '');
        const bn = String(b.name ?? '');
        let cmp = 0;
        try {
          cmp = an.localeCompare(bn, 'zh-Hans-CN');
        } catch {
          cmp = textCompare(an, bn);
        }
        return cmp !== 0 ? cmp : textCompare(a.id, b.id);
      });
    default:
      return arr.sort((a, b) => textCompare(a.id, b.id));
  }
}

export function validateRecordId(id) {
  if (typeof id !== 'string') throw new AppError('记录 id 必须是字符串', 400);
  if (id.trim() === '') throw new AppError('记录 id 不能为空', 400);
  if (id.length > MAX_ID_LEN) throw new AppError(`记录 id 过长（最多 ${MAX_ID_LEN} 字符）`, 400);
  if (id.includes('\u0000')) throw new AppError('记录 id 含有非法字符', 400);
  return id;
}

export class Store {
  constructor({
    dbPath,
    backupDir,
    mode = 'local',
    logger = null,
    now = () => new Date(),
    backupKeep = 14,
    seed = false,
  } = {}) {
    if (!dbPath) throw new Error('Store 需要 dbPath');
    this.dbPath = path.resolve(dbPath);
    this.backupDir = path.resolve(backupDir || path.join(path.dirname(this.dbPath), 'backups'));
    this.mode = mode;
    this.logger = logger;
    this.nowFn = typeof now === 'function' ? now : () => new Date(now);
    this.backupKeep = Number.isInteger(backupKeep) && backupKeep >= 1 ? backupKeep : 14;
    this._txDepth = 0;
    this._closed = false;

    mkdirSync(path.dirname(this.dbPath), { recursive: true });
    mkdirSync(this.backupDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS records (
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted INTEGER NOT NULL DEFAULT 0,
          dirty INTEGER NOT NULL DEFAULT 0,
          rev INTEGER NOT NULL DEFAULT 0,
          hlc TEXT NOT NULL DEFAULT '',
          field_meta TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY (collection, id)
        );
        CREATE INDEX IF NOT EXISTS idx_records_rev ON records(rev);
        CREATE INDEX IF NOT EXISTS idx_records_dirty ON records(dirty);
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      this.ensureSyncSchema();
      this.ensureAuthTables();
    } catch (err) {
      try {
        this.db.close();
      } catch {
        /* ignore */
      }
      throw err;
    }

    this._stmt = {
      getRow: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta FROM records WHERE collection = ? AND id = ?'),
      allRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta FROM records ORDER BY collection ASC, id ASC'),
      liveRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta FROM records WHERE deleted = 0 ORDER BY collection ASC, id ASC'),
      dirtyRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta FROM records WHERE dirty = 1 ORDER BY updated_at ASC, collection ASC, id ASC'),
      dirtyCount: this.db.prepare('SELECT COUNT(*) AS c FROM records WHERE dirty = 1'),
      countLive: this.db.prepare('SELECT COUNT(*) AS c FROM records WHERE deleted = 0'),
      maxRev: this.db.prepare('SELECT COALESCE(MAX(rev), 0) AS m FROM records'),
      rowsSinceRev: this.db.prepare(
        'SELECT collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta FROM records WHERE rev > ? ORDER BY rev ASC LIMIT ?',
      ),
      countAll: this.db.prepare('SELECT COUNT(*) AS c FROM records'),
      putLocal: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta)
        VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)
        ON CONFLICT(collection, id) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at,
          deleted = 0,
          dirty = excluded.dirty,
          hlc = excluded.hlc,
          field_meta = excluded.field_meta
      `),
      deleteLocal: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta)
        VALUES (?, ?, '{}', ?, 1, 1, 0, ?, '{}')
        ON CONFLICT(collection, id) DO UPDATE SET
          data = '{}',
          updated_at = excluded.updated_at,
          deleted = 1,
          dirty = 1,
          hlc = excluded.hlc,
          field_meta = '{}'
      `),
      upsertSynced: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev, hlc, field_meta)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection, id) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted,
          dirty = excluded.dirty,
          rev = excluded.rev,
          hlc = excluded.hlc,
          field_meta = excluded.field_meta
      `),
      cleanIfUnchanged: this.db.prepare(`
        UPDATE records
        SET data = ?, updated_at = ?, deleted = ?, dirty = 0, rev = ?, hlc = ?, field_meta = ?
        WHERE collection = ? AND id = ? AND updated_at = ? AND dirty = 1
      `),
      insertSeed: this.db.prepare(`
        INSERT OR IGNORE INTO records (collection, id, data, updated_at, deleted, dirty, rev)
        VALUES (?, ?, ?, ?, 0, 1, 0)
      `),
      getMeta: this.db.prepare('SELECT value FROM meta WHERE key = ?'),
      setMeta: this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      getLocalSetting: this.db.prepare('SELECT key, value FROM local_settings'),
      setLocalSetting: this.db.prepare('INSERT INTO local_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    };
    this._conflictStmt = {
      insertConflict: this.db.prepare(`
        INSERT INTO sync_conflicts (collection, record_id, field, local_val, remote_val, local_hlc, remote_hlc, winner, resolved, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `),
      getConflictById: this.db.prepare('SELECT * FROM sync_conflicts WHERE id = ?'),
      findDuplicateConflict: this.db.prepare(`
        SELECT * FROM sync_conflicts
        WHERE resolved = 0 AND collection = ? AND record_id = ? AND field = ? AND local_val = ? AND remote_val = ?
          AND local_hlc = ? AND remote_hlc = ? AND winner = ?
        ORDER BY id ASC LIMIT 1
      `),
      listUnresolved: this.db.prepare('SELECT * FROM sync_conflicts WHERE resolved = 0 ORDER BY id DESC LIMIT ?'),
      listAll: this.db.prepare('SELECT * FROM sync_conflicts ORDER BY id DESC LIMIT ?'),
      countUnresolved: this.db.prepare('SELECT COUNT(*) AS c FROM sync_conflicts WHERE resolved = 0'),
      markResolved: this.db.prepare('UPDATE sync_conflicts SET resolved = 1 WHERE id = ?'),
    };
    this._authStmt = {
      countUsers: this.db.prepare('SELECT COUNT(*) AS c FROM users'),
      listUsers: this.db.prepare('SELECT * FROM users ORDER BY created_at ASC, id ASC'),
      getUserById: this.db.prepare('SELECT * FROM users WHERE id = ?'),
      getUserByUsername: this.db.prepare('SELECT * FROM users WHERE username_lower = ?'),
      insertUser: this.db.prepare(`
        INSERT INTO users (id, username, username_lower, display_name, role, group_name, member_id, active, prefs, password_hash, password_salt, created_at, updated_at, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateUser: this.db.prepare(`
        UPDATE users SET
          display_name = ?, role = ?, group_name = ?, member_id = ?, active = ?, prefs = ?,
          password_hash = ?, password_salt = ?, updated_at = ?, last_login_at = ?
        WHERE id = ?
      `),
      deleteUser: this.db.prepare('DELETE FROM users WHERE id = ?'),
      insertSession: this.db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)'),
      getSession: this.db.prepare('SELECT token, user_id, created_at, expires_at, last_seen_at FROM sessions WHERE token = ?'),
      deleteSession: this.db.prepare('DELETE FROM sessions WHERE token = ?'),
      deleteUserSessions: this.db.prepare('DELETE FROM sessions WHERE user_id = ?'),
      deleteUserSessionsExcept: this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?'),
      deleteExpiredSessions: this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    };

    this._ensureIdentity();
    if (seed) this.seedIfEmpty();
  }

  /** 创建认证相关本地表（users / sessions）。不进入 12 个同步集合，不参与同步/业务导出。 */
  ensureAuthTables() {
    if (this._closed) throw new Error('数据库已关闭');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_lower TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL,
        group_name TEXT NOT NULL DEFAULT '',
        member_id TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        prefs TEXT NOT NULL DEFAULT '{}',
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    `);
  }

  /** 幂等升级同步相关 schema：records 增加 hlc/field_meta 列（旧库 ALTER TABLE），并建 sync_conflicts 表。 */
  ensureSyncSchema() {
    if (this._closed) throw new Error('数据库已关闭');
    const columns = new Set(this.db.prepare('PRAGMA table_info(records)').all().map((row) => row.name));
    if (!columns.has('hlc')) {
      this.db.exec("ALTER TABLE records ADD COLUMN hlc TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.has('field_meta')) {
      this.db.exec("ALTER TABLE records ADD COLUMN field_meta TEXT NOT NULL DEFAULT '{}'");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_conflicts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        collection TEXT NOT NULL,
        record_id TEXT NOT NULL,
        field TEXT NOT NULL,
        local_val TEXT NOT NULL,
        remote_val TEXT NOT NULL,
        local_hlc TEXT NOT NULL DEFAULT '',
        remote_hlc TEXT NOT NULL DEFAULT '',
        winner TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sync_conflicts_resolved ON sync_conflicts(resolved, id);
      CREATE INDEX IF NOT EXISTS idx_sync_conflicts_record ON sync_conflicts(collection, record_id);
    `);
  }

  _ensureIdentity() {
    // server 模式：本机就是同步服务端，拥有 server_id；local 模式：meta.server_id 留给远端服务器 ID（同步客户端维护）。
    if (this.mode === 'server') {
      if (!this.metaGet('server_id')) this.metaSet('server_id', `srv-${randomHex(8)}`);
    }
    if (!this.metaGet('client_id')) this.metaSet('client_id', `dev-${randomHex(8)}`);
  }

  getServerId() {
    let id = this.metaGet('server_id');
    if (typeof id !== 'string' || !id) {
      id = `srv-${randomHex(8)}`;
      this.metaSet('server_id', id);
    }
    return id;
  }

  getClientId() {
    let id = this.metaGet('client_id');
    if (typeof id !== 'string' || !id) {
      id = `dev-${randomHex(8)}`;
      this.metaSet('client_id', id);
    }
    return id;
  }

  // ---- meta ----

  metaGet(key, fallback = null) {
    const row = this._stmt.getMeta.get(String(key));
    if (!row) return fallback;
    const parsed = safeJsonParse(row.value, undefined);
    return parsed === undefined ? fallback : parsed;
  }

  metaSet(key, value) {
    this._stmt.setMeta.run(String(key), JSON.stringify(value === undefined ? null : value));
    return value;
  }

  metaDel(key) {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(String(key));
  }

  // ---- 认证：用户（仅本地 SQLite，绝不进入同步集合/业务导出） ----

  authCountUsers() {
    const row = this._authStmt.countUsers.get();
    return Number(row?.c) || 0;
  }

  authListUsers() {
    return this._authStmt.listUsers.all().map(rowToUser);
  }

  authGetUserById(id) {
    return rowToUser(this._authStmt.getUserById.get(String(id)));
  }

  authGetUserByUsername(username) {
    const key = String(username ?? '').trim().toLowerCase();
    if (!key) return null;
    return rowToUser(this._authStmt.getUserByUsername.get(key));
  }

  authInsertUser(user) {
    const prefs = JSON.stringify(isPlainObject(user.prefs) ? user.prefs : {});
    this._authStmt.insertUser.run(
      String(user.id),
      String(user.username),
      String(user.username).toLowerCase(),
      String(user.displayName ?? user.username),
      String(user.role),
      String(user.group ?? ''),
      String(user.memberId ?? ''),
      user.active === false ? 0 : 1,
      prefs,
      String(user.passwordHash),
      String(user.passwordSalt),
      String(user.createdAt),
      String(user.updatedAt),
      user.lastLoginAt ? String(user.lastLoginAt) : null,
    );
    return this.authGetUserById(user.id);
  }

  authUpdateUser(user) {
    const prefs = JSON.stringify(isPlainObject(user.prefs) ? user.prefs : {});
    this._authStmt.updateUser.run(
      String(user.displayName ?? user.username),
      String(user.role),
      String(user.group ?? ''),
      String(user.memberId ?? ''),
      user.active === false ? 0 : 1,
      prefs,
      String(user.passwordHash),
      String(user.passwordSalt),
      String(user.updatedAt),
      user.lastLoginAt ? String(user.lastLoginAt) : null,
      String(user.id),
    );
    return this.authGetUserById(user.id);
  }

  authDeleteUser(id) {
    const result = this._authStmt.deleteUser.run(String(id));
    return Number(result.changes) > 0;
  }

  // ---- 认证：会话 ----

  authCreateSession({ token, userId, createdAt, expiresAt }) {
    this._authStmt.insertSession.run(String(token), String(userId), String(createdAt), String(expiresAt), null);
  }

  authGetSession(token) {
    const row = this._authStmt.getSession.get(String(token));
    if (!row) return null;
    return {
      token: row.token,
      userId: row.user_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeenAt: row.last_seen_at ?? null,
    };
  }

  authDeleteSession(token) {
    const result = this._authStmt.deleteSession.run(String(token));
    return Number(result.changes) > 0;
  }

  authDeleteUserSessions(userId, exceptToken = null) {
    if (typeof exceptToken === 'string' && exceptToken) {
      const result = this._authStmt.deleteUserSessionsExcept.run(String(userId), exceptToken);
      return Number(result.changes) || 0;
    }
    const result = this._authStmt.deleteUserSessions.run(String(userId));
    return Number(result.changes) || 0;
  }

  authDeleteExpiredSessions(nowIsoText) {
    const result = this._authStmt.deleteExpiredSessions.run(String(nowIsoText));
    return Number(result.changes) || 0;
  }

  // ---- 本地设置（仅 local 使用，不进入同步集合） ----

  getStoredLocalSettings() {
    const rows = this._stmt.getLocalSetting.all();
    const out = {};
    for (const row of rows) {
      const value = safeJsonParse(row.value, undefined);
      if (value !== undefined) out[row.key] = value;
    }
    return out;
  }

  setLocalSettings(values) {
    if (!isPlainObject(values)) return;
    this.withTransaction(() => {
      for (const [key, value] of Object.entries(values)) {
        this._stmt.setLocalSetting.run(String(key), JSON.stringify(value));
      }
    });
  }

  // ---- 事务 ----

  withTransaction(fn) {
    if (this._closed) throw new Error('数据库已关闭');
    if (this._txDepth > 0) {
      this._txDepth += 1;
      try {
        return fn();
      } finally {
        this._txDepth -= 1;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this._txDepth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
      throw err;
    } finally {
      this._txDepth = 0;
    }
  }

  // ---- 记录读取 ----

  getRow(collection, id) {
    if (!isCollection(collection)) return null;
    return rowToRecord(this._stmt.getRow.get(collection, String(id)));
  }

  /** 返回 12 个白名单集合（无记录为 []，不含 tombstone），按展示顺序排序。 */
  getCollections({ includeDeleted = false } = {}) {
    const result = {};
    for (const collection of COLLECTIONS) result[collection] = [];
    const rows = includeDeleted ? this._stmt.allRows.all() : this._stmt.liveRows.all();
    for (const row of rows) {
      const collection = row.collection;
      if (!isCollection(collection)) continue;
      if (!includeDeleted && Number(row.deleted) === 1) continue;
      const data = safeJsonParse(row.data, {}) ?? {};
      const item = isPlainObject(data) ? { ...data, id: row.id } : { id: row.id };
      result[collection].push(item);
    }
    for (const collection of COLLECTIONS) {
      result[collection] = sortCollectionItems(collection, result[collection]);
    }
    return result;
  }

  snapshot() {
    return this.getCollections();
  }

  listCollection(collection) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    return this.getCollections()[collection];
  }

  /** 导出全部业务记录（不含 tombstone、不含 local_settings）。 */
  exportData({ mode = this.mode } = {}) {
    return {
      ok: true,
      service: 'robo-master-monitor',
      version: VERSION,
      mode,
      exportedAt: nowIso(this.nowFn()),
      collections: this.getCollections(),
    };
  }

  // ---- 本地写入（dirty=1） ----

  _currentNowMs() {
    try {
      const value = this.nowFn();
      const date = value instanceof Date ? value : new Date(value);
      const ms = date.getTime();
      return Number.isFinite(ms) ? ms : Date.now();
    } catch {
      return Date.now();
    }
  }

  /** 读取节点 HLC 与 meta['hlc_last']，为本次写入推进记录级 HLC 并维护逐字段 fieldMeta。 */
  _computeLocalWriteMeta(existing, cleanData, { deleted = false, at, nowMs } = {}) {
    const clientId = this.getClientId();
    const prevMetaHlc = this.getHlc();
    const existingHlc = existing ? validHlcOrEmpty(existing.hlc) : '';
    let baseHlc = prevMetaHlc;
    if (existingHlc && (!baseHlc || compareHlc(existingHlc, baseHlc) > 0)) baseHlc = existingHlc;
    const rawAtMs = Number.isFinite(nowMs) ? nowMs : Date.parse(at);
    const tickMs = Number.isFinite(rawAtMs) ? Math.floor(rawAtMs) : this._currentNowMs();
    const nextHlc = tickHlc(baseHlc, tickMs, clientId);
    if (deleted) return { hlc: nextHlc, fieldMeta: {} };

    const oldLive = existing && !existing.deleted && isPlainObject(existing.data) ? existing.data : {};
    const oldMeta = existing && !existing.deleted ? normalizeFieldMeta(existing.fieldMeta) : {};
    const oldHlc = existing && !existing.deleted ? existingHlc || legacyHlcFromIso(existing.updatedAt) : '';
    const fallbackOldHlc = oldHlc || formatHlc({ ts: 0, counter: 0, node: 'legacy' });
    const data = isPlainObject(cleanData) ? cleanData : {};
    const fieldMeta = {};
    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    for (const key of Object.keys(data)) {
      const value = data[key];
      if (key === 'progress' && isPlainObject(value)) {
        const hadOldProgress = isPlainObject(oldLive.progress);
        const oldProgress = hadOldProgress ? oldLive.progress : {};
        for (const leaf of Object.keys(value)) {
          const path = `progress.${leaf}`;
          const prevPathHlc = validHlcOrEmpty(oldMeta[path]) || validHlcOrEmpty(oldMeta.progress) || fallbackOldHlc;
          if (hasOwn(oldProgress, leaf) && sameJsonValue(oldProgress[leaf], value[leaf])) {
            fieldMeta[path] = prevPathHlc;
          } else {
            fieldMeta[path] = nextHlc;
          }
        }
        if (hadOldProgress && sameJsonValue(oldProgress, value)) {
          fieldMeta.progress = validHlcOrEmpty(oldMeta.progress) || fallbackOldHlc;
        } else {
          fieldMeta.progress = nextHlc;
        }
        continue;
      }
      const prevFieldHlc = validHlcOrEmpty(oldMeta[key]) || fallbackOldHlc;
      if (hasOwn(oldLive, key) && sameJsonValue(oldLive[key], value)) {
        fieldMeta[key] = prevFieldHlc;
      } else {
        fieldMeta[key] = nextHlc;
      }
    }
    return { hlc: nextHlc, fieldMeta };
  }

  putLocalRecord(collection, id, data, { updatedAt, dirty = true } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    if (!isPlainObject(data)) throw new AppError('记录必须是 JSON 对象', 400);
    const cleanData = { ...data, id };
    const at = updatedAt || nowIso(this.nowFn());
    const existing = this.getRow(collection, id);
    const atMs = Date.parse(at);
    const { hlc, fieldMeta } = this._computeLocalWriteMeta(existing, cleanData, {
      deleted: false,
      at,
      nowMs: Number.isFinite(atMs) ? atMs : undefined,
    });
    this.withTransaction(() => {
      this._stmt.putLocal.run(collection, id, JSON.stringify(cleanData), at, dirty ? 1 : 0, hlc, JSON.stringify(fieldMeta));
      this.metaSet('hlc_last', hlc);
    });
    return this.getRow(collection, id);
  }

  deleteLocalRecord(collection, id, { updatedAt } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    const at = updatedAt || nowIso(this.nowFn());
    const existing = this.getRow(collection, id);
    const atMs = Date.parse(at);
    const { hlc } = this._computeLocalWriteMeta(existing, {}, {
      deleted: true,
      at,
      nowMs: Number.isFinite(atMs) ? atMs : undefined,
    });
    this.withTransaction(() => {
      this._stmt.deleteLocal.run(collection, id, at, hlc);
      this.metaSet('hlc_last', hlc);
    });
    return this.getRow(collection, id);
  }

  /**
   * 覆盖写入一条已同步记录（客户端应用远端 / 服务端 ingest / 服务端 push 接受）。
   * data 原样写入（tombstone 存 {}），dirty/rev 由调用方决定。
   */
  upsertSyncedRecord(collection, id, { data = {}, updatedAt, deleted = false, dirty = false, rev = 0, hlc = '', fieldMeta = {} } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    const at = updatedAt || nowIso(this.nowFn());
    const normalized = deleted ? {} : { ...(isPlainObject(data) ? data : {}), id };
    const hlcText = validHlcOrEmpty(hlc);
    const metaObj = deleted ? {} : normalizeFieldMeta(fieldMeta);
    this._stmt.upsertSynced.run(
      collection,
      id,
      JSON.stringify(normalized),
      at,
      deleted ? 1 : 0,
      dirty ? 1 : 0,
      Number(rev) || 0,
      hlcText,
      JSON.stringify(metaObj),
    );
    return this.getRow(collection, id);
  }

  /** 仅当本地 updated_at 仍等于推送时的值（ISO 归一化后比较）时，才把被接受记录标净并同步权威 updatedAt/rev。 */
  markCleanIfUnchanged(collection, id, expectedUpdatedAt, { data, updatedAt, deleted = false, rev = 0, hlc, fieldMeta }) {
    const current = this._stmt.getRow.get(collection, String(id));
    if (!current || Number(current.dirty) !== 1) return false;
    if (!sameIsoTimestamp(current.updated_at, expectedUpdatedAt)) return false;
    const normalized = deleted ? {} : { ...(isPlainObject(data) ? data : {}), id };
    const currentMeta = safeJsonParse(current.field_meta, {});
    const nextHlc = hlc === undefined ? validHlcOrEmpty(current.hlc) : validHlcOrEmpty(hlc);
    const nextMeta = deleted
      ? {}
      : fieldMeta === undefined
        ? normalizeFieldMeta(currentMeta)
        : normalizeFieldMeta(fieldMeta);
    const result = this._stmt.cleanIfUnchanged.run(
      JSON.stringify(normalized),
      updatedAt,
      deleted ? 1 : 0,
      Number(rev) || 0,
      nextHlc,
      JSON.stringify(nextMeta),
      collection,
      id,
      current.updated_at,
    );
    return Number(result.changes) > 0;
  }

  // ---- dirty 队列 ----

  dirtyRecords() {
    const rows = this._stmt.dirtyRows.all();
    return rows.map((row) => {
      const rec = rowToRecord(row);
      return {
        collection: rec.collection,
        id: rec.id,
        data: rec.deleted ? {} : rec.data,
        updatedAt: rec.updatedAt,
        deleted: rec.deleted,
      };
    });
  }

  /** 同步客户端推送用：在 dirtyRecords 基础上附带记录级 HLC 与逐字段 fieldMeta（非空时）。 */
  dirtySyncRecords() {
    return this._stmt.dirtyRows.all().map((row) => {
      const rec = rowToRecord(row);
      const out = {
        collection: rec.collection,
        id: rec.id,
        data: rec.deleted ? {} : rec.data,
        updatedAt: rec.updatedAt,
        deleted: rec.deleted,
      };
      if (rec.hlc) out.hlc = rec.hlc;
      if (Object.keys(rec.fieldMeta).length > 0) out.fieldMeta = rec.fieldMeta;
      return out;
    });
  }

  countDirty() {
    const row = this._stmt.dirtyCount.get();
    return Number(row?.c) || 0;
  }

  // ---- HLC 与时序元数据 ----

  getHlc() {
    const raw = this.metaGet('hlc_last', '');
    return typeof raw === 'string' ? validHlcOrEmpty(raw) : '';
  }

  /** 收到远端 HLC 后推本地因果时钟（严格大于本地与远端）；返回推进后的 HLC。 */
  advanceHlc(remoteHlc) {
    const remote = validHlcOrEmpty(remoteHlc);
    const current = this.getHlc();
    if (!remote) return current;
    const next = receiveHlc(current, remote, this._currentNowMs(), this.getClientId());
    this.metaSet('hlc_last', next);
    return next;
  }

  // ---- 同步冲突留痕 ----

  addSyncConflict(entry) {
    if (!isPlainObject(entry)) throw new AppError('冲突条目必须是对象', 400);
    const collection = String(entry.collection ?? '');
    if (!isCollection(collection)) throw new AppError('冲突条目集合无效', 400);
    const recordId = String(entry.recordId ?? entry.record_id ?? '');
    if (!recordId || recordId.length > MAX_ID_LEN) throw new AppError('冲突条目记录 id 无效', 400);
    const field = String(entry.field ?? '');
    if (!field || field.length > 200) throw new AppError('冲突条目字段无效', 400);
    const toText = (value) => {
      if (typeof value === 'string') return value;
      if (value === undefined) return 'null';
      return JSON.stringify(value);
    };
    const localVal = entry.localVal !== undefined ? toText(entry.localVal) : toText(entry.local_val);
    const remoteVal = entry.remoteVal !== undefined ? toText(entry.remoteVal) : toText(entry.remote_val);
    const localHlc = validHlcOrEmpty(entry.localHlc ?? entry.local_hlc);
    const remoteHlc = validHlcOrEmpty(entry.remoteHlc ?? entry.remote_hlc);
    const winnerRaw = String(entry.winner ?? '');
    if (winnerRaw !== 'local' && winnerRaw !== 'remote') {
      throw new AppError("冲突 winner 必须是 local 或 remote", 400);
    }
    const existing = this._conflictStmt.findDuplicateConflict.get(
      collection,
      recordId,
      field,
      localVal,
      remoteVal,
      localHlc,
      remoteHlc,
      winnerRaw,
    );
    if (existing) return rowToConflict(existing);
    const createdAtRaw = entry.createdAt ?? entry.created_at;
    const createdAt = typeof createdAtRaw === 'string' && createdAtRaw ? createdAtRaw : nowIso(this.nowFn());
    const result = this._conflictStmt.insertConflict.run(
      collection,
      recordId,
      field,
      localVal,
      remoteVal,
      localHlc,
      remoteHlc,
      winnerRaw,
      createdAt,
    );
    return rowToConflict(this._conflictStmt.getConflictById.get(Number(result.lastInsertRowid)));
  }

  listSyncConflicts({ includeResolved = false, limit = 100 } = {}) {
    const rawLimit = Number(limit);
    const safeLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(500, Math.floor(rawLimit)) : 100;
    const stmt = includeResolved ? this._conflictStmt.listAll : this._conflictStmt.listUnresolved;
    return stmt.all(safeLimit).map(rowToConflict);
  }

  countUnresolvedConflicts() {
    return Number(this._conflictStmt.countUnresolved.get()?.c) || 0;
  }

  getSyncConflict(id) {
    const conflictId = Number(id);
    if (!Number.isInteger(conflictId) || conflictId <= 0) return null;
    const row = this._conflictStmt.getConflictById.get(conflictId);
    return row ? rowToConflict(row) : null;
  }

  resolveSyncConflict(id, { choice } = {}) {
    const conflictId = Number(id);
    if (!Number.isInteger(conflictId) || conflictId <= 0) throw new AppError('冲突 id 无效', 400);
    const choiceRaw = String(choice ?? '').trim();
    if (choiceRaw !== 'keep' && choiceRaw !== 'apply_loser' && choiceRaw !== 'dismiss') {
      throw new AppError('choice 必须是 keep、apply_loser 或 dismiss', 400);
    }
    const row = this._conflictStmt.getConflictById.get(conflictId);
    if (!row) throw new AppError('冲突不存在', 404);
    let record = null;
    this.withTransaction(() => {
      if (choiceRaw === 'apply_loser') {
        const loserText = row.winner === 'local' ? row.remote_val : row.local_val;
        let loserValue;
        try {
          loserValue = JSON.parse(loserText);
        } catch {
          loserValue = loserText;
        }
        const current = this.getRow(row.collection, row.record_id);
        if (!current || current.deleted) throw new AppError('关联记录不存在或已删除', 404);
        const data = { ...(isPlainObject(current.data) ? current.data : {}), id: row.record_id };
        applyConflictFieldValue(data, row.field, loserValue);
        record = this.putLocalRecord(row.collection, row.record_id, data, { dirty: true });
      }
      this._conflictStmt.markResolved.run(conflictId);
    });
    const conflict = rowToConflict(this._conflictStmt.getConflictById.get(conflictId));
    return { ...conflict, conflict, record: record || null };
  }

  // ---- 服务端 rev ----

  maxRev() {
    const row = this._stmt.maxRev.get();
    return Number(row?.m) || 0;
  }

  /** 拉取 rev > since 的记录（按 rev 升序，最多 limit 条），供 /api/sync/pull 使用。 */
  rowsSinceRev(since, limit) {
    return this._stmt.rowsSinceRev.all(Number(since) || 0, Number(limit) || 500).map(rowToRecord);
  }

  countRecords() {
    const row = this._stmt.countAll.get();
    return Number(row?.c) || 0;
  }

  // ---- 种子 ----

  seedIfEmpty() {
    if (this.countRecords() > 0) return 0;
    const records = buildSeedRecords();
    let inserted = 0;
    this.withTransaction(() => {
      for (const rec of records) {
        const result = this._stmt.insertSeed.run(
          rec.collection,
          rec.id,
          JSON.stringify(rec.data),
          rec.updatedAt || SEED_UPDATED_AT,
        );
        inserted += Number(result.changes) || 0;
      }
      if (inserted > 0) this.metaSet('seeded_at', nowIso(this.nowFn()));
    });
    return inserted;
  }

  // ---- 数据生命周期：清理示例 / 导入快照 / 恢复备份 ----

  _createSafetyBackup() {
    try {
      return this.createBackup();
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(`创建安全备份失败，已中止操作：${err?.message || err}`, 500);
    }
  }

  _normalizeTeamPatch(team) {
    if (team === undefined || team === null) return null;
    if (!isPlainObject(team)) throw new AppError('team 必须是 JSON 对象', 400);
    const limits = { teamName: 200, season: 200, goal: 500, endDate: 40 };
    const out = {};
    for (const key of Object.keys(team)) {
      if (!Object.prototype.hasOwnProperty.call(limits, key)) continue;
      const value = team[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') throw new AppError(`team.${key} 必须是字符串`, 400);
      if (value.includes('\u0000')) throw new AppError(`team.${key} 含有非法字符`, 400);
      const trimmed = value.trim();
      if (trimmed.length > limits[key]) throw new AppError(`team.${key} 过长（最多 ${limits[key]} 字符）`, 400);
      out[key] = trimmed;
    }
    return out;
  }

  _resolveImportMode(payload, mode) {
    if (mode !== undefined && mode !== null && mode !== '') {
      if (mode !== 'merge' && mode !== 'replace') throw new AppError('mode 必须是 merge 或 replace', 400);
      return mode;
    }
    const payloadMode = isPlainObject(payload) ? payload.mode : undefined;
    if (payloadMode === undefined || payloadMode === null || payloadMode === '' || payloadMode === 'local' || payloadMode === 'server') {
      return 'merge';
    }
    if (payloadMode === 'merge' || payloadMode === 'replace') return payloadMode;
    throw new AppError('mode 必须是 merge 或 replace', 400);
  }

  /** 校验并展开导入数据为 [{collection, id, data}]；任何非法项在写入前抛 400。 */
  _normalizeImportPayload(payload) {
    if (!isPlainObject(payload)) throw new AppError('导入数据必须是 JSON 对象', 400);
    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
    let source;
    let explicit = false;
    if (hasOwn(payload, 'data') && payload.data !== undefined) {
      if (!isPlainObject(payload.data)) throw new AppError('data 必须是 JSON 对象', 400);
      if (hasOwn(payload.data, 'collections')) {
        source = payload.data.collections;
        explicit = true;
      } else if (hasOwn(payload, 'collections') && payload.collections !== undefined) {
        source = payload.collections;
        explicit = true;
      } else {
        throw new AppError('导入数据缺少 collections', 400);
      }
      if (!isPlainObject(source)) throw new AppError('collections 必须是 JSON 对象', 400);
    } else if (hasOwn(payload, 'collections') && payload.collections !== undefined) {
      source = payload.collections;
      explicit = true;
      if (!isPlainObject(source)) throw new AppError('collections 必须是 JSON 对象', 400);
    } else {
      source = payload;
    }
    if (!isPlainObject(source)) throw new AppError('collections 必须是 JSON 对象', 400);
    const metadataKeys = new Set(['ok', 'service', 'version', 'mode', 'exportedAt']);
    const names = [];
    for (const key of Object.keys(source)) {
      if (isCollection(key)) names.push(key);
      else if (!explicit && metadataKeys.has(key)) continue;
      else throw new AppError(`未知集合：${key}`, 400);
    }
    if (names.length === 0) throw new AppError('导入数据不能为空（至少包含一个集合）', 400);
    const items = [];
    for (const collection of names) {
      const list = source[collection];
      if (!Array.isArray(list)) throw new AppError(`集合 ${collection} 必须是数组`, 400);
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!isPlainObject(item)) throw new AppError(`${collection}[${i}] 必须是 JSON 对象`, 400);
        let id;
        try {
          id = validateRecordId(item.id);
        } catch (err) {
          throw new AppError(`${collection}[${i}]：${err?.message || 'id 无效'}`, 400);
        }
        items.push({ collection, id, data: item });
      }
    }
    return items;
  }

  /**
   * 清理示例 / 全部业务数据：
   * - mode='seed'：仅软删除 updatedAt 严格等于 SEED_UPDATED_AT 的示例记录，保留 settings.team；
   * - mode='all'：软删除全部业务记录，保留 settings.team；
   * - team 对象会合并进 settings.team 并标 dirty=1；
   * - 永远先创建安全备份，备份失败则中止且不改动任何记录。
   */
  clearSeedData({ mode = 'seed', team = null } = {}) {
    if (this._closed) throw new Error('数据库已关闭');
    if (this._txDepth > 0) throw new AppError('不能在事务中执行清理', 400);
    const resolvedMode = mode === undefined || mode === null || mode === '' ? 'seed' : mode;
    if (resolvedMode !== 'seed' && resolvedMode !== 'all') throw new AppError('mode 必须是 seed 或 all', 400);
    const teamPatch = this._normalizeTeamPatch(team);
    const backup = this._createSafetyBackup();
    const at = nowIso(this.nowFn());
    const result = this.withTransaction(() => {
      let cleared = 0;
      for (const row of this._stmt.liveRows.all()) {
        if (!isCollection(row.collection)) continue;
        if (row.collection === 'settings' && row.id === 'team') continue;
        if (resolvedMode === 'seed' && row.updated_at !== SEED_UPDATED_AT) continue;
        this.deleteLocalRecord(row.collection, row.id, { updatedAt: at });
        cleared += 1;
      }
      const existingTeam = this.getRow('settings', 'team');
      const hasLiveTeam = Boolean(existingTeam && !existingTeam.deleted && isPlainObject(existingTeam.data));
      if (teamPatch || resolvedMode === 'all') {
        const merged = { ...(hasLiveTeam ? existingTeam.data : {}), ...(teamPatch || {}), id: 'team' };
        this.putLocalRecord('settings', 'team', merged, { updatedAt: at, dirty: true });
      }
      const kept = Number(this._stmt.countLive.get()?.c) || 0;
      return { cleared, kept };
    });
    return { ok: true, mode: resolvedMode, cleared: result.cleared, kept: result.kept, backup };
  }

  /**
   * 导入快照（兼容导出 JSON 的 collections / data.collections / 直接集合映射三种形状）。
   * - merge：upsert 导入记录，不动其它现有记录；
   * - replace：先软删除不在导入集合中的现存业务记录，再 upsert 导入记录；
   * - 永远先创建安全备份，且所有校验在备份与写入前完成；写入在单个事务中。
   */
  importSnapshot(payload, options = {}) {
    if (this._closed) throw new Error('数据库已关闭');
    if (this._txDepth > 0) throw new AppError('不能在事务中执行导入', 400);
    const opts = isPlainObject(options) ? options : {};
    const resolvedMode = this._resolveImportMode(payload, opts.mode);
    const items = this._normalizeImportPayload(payload);
    const backup = this._createSafetyBackup();
    const at = nowIso(this.nowFn());
    const counts = this.withTransaction(() => {
      let deleted = 0;
      const keyOf = (collection, id) => `${collection}\u0000${id}`;
      const importedKeys = new Set(items.map((item) => keyOf(item.collection, item.id)));
      if (resolvedMode === 'replace') {
        for (const row of this._stmt.liveRows.all()) {
          if (!isCollection(row.collection)) continue;
          if (importedKeys.has(keyOf(row.collection, row.id))) continue;
          this.deleteLocalRecord(row.collection, row.id, { updatedAt: at });
          deleted += 1;
        }
      }
      let imported = 0;
      let skipped = 0;
      let rev = this.mode === 'server' ? this.maxRev() : 0;
      for (const item of items) {
        if (this.mode === 'local') {
          this.putLocalRecord(item.collection, item.id, item.data, { updatedAt: at, dirty: true });
        } else {
          rev += 1;
          this.upsertSyncedRecord(item.collection, item.id, {
            data: item.data,
            updatedAt: at,
            deleted: false,
            dirty: false,
            rev,
          });
        }
        imported += 1;
      }
      return { imported, skipped, deleted };
    });
    return {
      ok: true,
      mode: resolvedMode,
      imported: counts.imported,
      skipped: counts.skipped,
      deleted: counts.deleted,
      backup,
    };
  }

  /**
   * 从备份快照恢复 records 表（保留当前 users / sessions / local_settings）。
   * 非法文件名 → 400；不存在 → 404；快照 quick_check 或结构校验失败 → 400（均不改当前库）。
   */
  restoreBackup(fileName) {
    if (this._closed) throw new Error('数据库已关闭');
    if (this._txDepth > 0) throw new AppError('不能在事务中执行恢复', 400);
    if (
      typeof fileName !== 'string' ||
      fileName === '' ||
      fileName !== path.basename(fileName) ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      fileName.includes('..') ||
      fileName.includes('\u0000') ||
      !BACKUP_FILE_RE.test(fileName)
    ) {
      throw new AppError('备份文件名不合法', 400);
    }
    const backupRoot = path.resolve(this.backupDir);
    const target = path.resolve(backupRoot, fileName);
    if (path.dirname(target) !== backupRoot) throw new AppError('备份文件名不合法', 400);
    let st;
    try {
      st = statSync(target);
    } catch {
      throw new AppError('备份文件不存在', 404);
    }
    if (!st.isFile()) throw new AppError('备份文件不存在', 404);

    // 打开快照前先做只读完整性校验。
    try {
      this._verifyBackupSnapshot(target);
    } catch (err) {
      throw new AppError(`备份快照校验失败：${err?.message || err}`, 400);
    }

    // 用只读连接读取快照 records 表并校验结构（不 unlink / rename 任何文件）。
    let restoredRows = null;
    let snapDb = null;
    try {
      snapDb = new DatabaseSync(target, { readOnly: true });
      const snapshotColumns = new Set(snapDb.prepare('PRAGMA table_info(records)').all().map((col) => col.name));
      const hlcExpr = snapshotColumns.has('hlc') ? 'hlc' : "'' AS hlc";
      const fieldMetaExpr = snapshotColumns.has('field_meta') ? 'field_meta' : "'{}' AS field_meta";
      const rows = snapDb
        .prepare(`SELECT collection, id, data, updated_at, deleted, dirty, rev, ${hlcExpr}, ${fieldMetaExpr} FROM records`)
        .all();
      restoredRows = rows.map((row) => {
        const collection = String(row.collection ?? '');
        if (!isCollection(collection)) throw new Error(`未知集合：${collection}`);
        const id = validateRecordId(typeof row.id === 'string' ? row.id : '');
        if (typeof row.updated_at !== 'string' || row.updated_at === '') {
          throw new Error(`记录 ${collection}/${id} 的 updated_at 无效`);
        }
        const parsed = typeof row.data === 'string' ? safeJsonParse(row.data, undefined) : undefined;
        if (!isPlainObject(parsed)) throw new Error(`记录 ${collection}/${id} 的 data 不是合法 JSON 对象`);
        const parsedMeta = typeof row.field_meta === 'string' ? safeJsonParse(row.field_meta, {}) : {};
        return {
          collection,
          id,
          data: parsed,
          updatedAt: row.updated_at,
          deleted: Number(row.deleted) === 1,
          dirty: Number(row.dirty) === 1,
          rev: Number(row.rev) || 0,
          hlc: validHlcOrEmpty(row.hlc),
          fieldMeta: normalizeFieldMeta(parsedMeta),
        };
      });
    } catch (err) {
      throw new AppError(`备份快照校验失败：${err?.message || err}`, 400);
    } finally {
      if (snapDb) {
        try {
          snapDb.close();
        } catch {
          /* ignore */
        }
      }
    }

    const backup = this._createSafetyBackup();
    let maxRestoredHlc = '';
    for (const row of restoredRows) {
      if (row.hlc && (!maxRestoredHlc || compareHlc(row.hlc, maxRestoredHlc) > 0)) maxRestoredHlc = row.hlc;
    }
    this.withTransaction(() => {
      this.db.exec('DELETE FROM records');
      for (const row of restoredRows) {
        this.upsertSyncedRecord(row.collection, row.id, {
          data: row.data,
          updatedAt: row.updatedAt,
          deleted: row.deleted,
          dirty: row.dirty,
          rev: row.rev,
          hlc: row.hlc,
          fieldMeta: row.fieldMeta,
        });
      }
    });
    if (maxRestoredHlc) {
      const current = this.getHlc();
      if (!current || compareHlc(maxRestoredHlc, current) > 0) this.metaSet('hlc_last', maxRestoredHlc);
    }
    return { ok: true, file: fileName, restored: restoredRows.length, backup };
  }

  // ---- 备份 ----

  _backupEntries() {
    let names = [];
    try {
      names = readdirSync(this.backupDir);
    } catch {
      return [];
    }
    const entries = [];
    for (const name of names) {
      if (!BACKUP_FILE_RE.test(name)) continue;
      const full = path.join(this.backupDir, name);
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        entries.push({
          file: name,
          path: full,
          bytes: st.size,
          mtimeMs: st.mtimeMs,
          createdAt: new Date(st.mtimeMs).toISOString(),
        });
      } catch {
        /* 文件可能被并发清理，忽略 */
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || compareBackupNamesDesc(a.file, b.file));
    return entries;
  }

  listBackups() {
    return this._backupEntries().map(({ file, bytes, createdAt }) => ({ file, bytes, createdAt }));
  }

  latestBackups(limit = 10) {
    return this.listBackups().slice(0, Math.max(0, limit));
  }

  getBackupLastAt() {
    const nowValue = this.nowFn();
    const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue);
    const nowMs = nowDate.getTime();
    const nowAt = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : null;
    const clampFuture = (text) => {
      if (typeof text !== 'string' || !text || !nowAt) return text;
      const ms = Date.parse(text);
      if (Number.isFinite(ms) && ms > nowMs) return nowAt;
      return text;
    };
    const meta = this.metaGet('backup_last_at');
    if (typeof meta === 'string' && meta) return clampFuture(meta);
    const latest = this.listBackups();
    return latest.length > 0 ? clampFuture(latest[0].createdAt) : null;
  }

  cleanupBackups(keep = this.backupKeep) {
    const limit = Number.isInteger(keep) && keep >= 1 ? keep : this.backupKeep;
    const entries = this._backupEntries();
    let removed = 0;
    for (const entry of entries.slice(limit)) {
      try {
        unlinkSync(entry.path);
        removed += 1;
      } catch (err) {
        this.logger?.warn(`清理旧备份失败：${entry.file}（${err?.code || err?.message || '未知错误'}）`);
      }
    }
    return removed;
  }

  /** 校验备份快照可独立打开且通过 PRAGMA quick_check；不通过返回错误。 */
  _verifyBackupSnapshot(target) {
    let checkDb;
    try {
      checkDb = new DatabaseSync(target, { readOnly: true });
      const rows = checkDb.prepare('PRAGMA quick_check').all();
      if (!Array.isArray(rows) || rows.length !== 1) {
        throw new Error('PRAGMA quick_check 返回异常结果');
      }
      const values = Object.values(rows[0] || {});
      if (values.length !== 1 || String(values[0]).toLowerCase() !== 'ok') {
        throw new Error(`PRAGMA quick_check 未通过：${values.map((v) => String(v)).join(' ').slice(0, 200)}`);
      }
      return;
    } finally {
      if (checkDb) {
        try {
          checkDb.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  createBackup() {
    if (this._closed) throw new Error('数据库已关闭');
    if (this._txDepth > 0) throw new Error('不能在事务中执行备份');
    mkdirSync(this.backupDir, { recursive: true });
    const nowValue = this.nowFn();
    const nowDate = nowValue instanceof Date && Number.isFinite(nowValue.getTime()) ? nowValue : new Date(nowValue);
    const safeNow = Number.isFinite(nowDate.getTime()) ? nowDate : new Date();
    const stamp = backupStamp(safeNow);
    const base = `rmmonitor-${stamp}`;
    // 同一秒内序号单调递增（即使旧备份已被清理也不回退），避免 mtime 相同时新备份被误判为最旧。
    let maxSeq = -1;
    let names = [];
    try {
      names = readdirSync(this.backupDir);
    } catch {
      names = [];
    }
    const sameSecond = new RegExp(`^rmmonitor-${stamp}(?:-(\\d{1,4}))?\\.sqlite$`);
    for (const name of names) {
      const m = sameSecond.exec(name);
      if (!m) continue;
      const seq = m[1] ? Number(m[1]) : 0;
      if (seq > maxSeq) maxSeq = seq;
    }
    let target;
    if (maxSeq < 0) {
      target = path.join(this.backupDir, `${base}.sqlite`);
    } else {
      let next = maxSeq + 1;
      while (existsSync(path.join(this.backupDir, `${base}-${next}.sqlite`))) next += 1;
      if (next > 9999) throw new Error('备份文件名冲突过多');
      target = path.join(this.backupDir, `${base}-${next}.sqlite`);
    }
    // VACUUM INTO 生成一致性快照（含 meta 与 local_settings 之外的业务数据；local_settings 也会包含，但备份只保存在本机）。
    this.db.exec(`VACUUM INTO ${sqlQuote(target)}`);
    if (!existsSync(target)) throw new Error('备份文件生成失败');
    try {
      this._verifyBackupSnapshot(target);
    } catch (err) {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          const candidate = `${target}${suffix}`;
          if (existsSync(candidate)) unlinkSync(candidate);
        } catch {
          /* 删除损坏快照失败不掩盖原始错误 */
        }
      }
      throw new Error(`备份完整性校验失败：${err?.message || err}`);
    }
    // 备份时间以 Store 时钟为准（与文件名戳一致，便于测试注入与避免 mtime 时钟偏差）。
    try {
      utimesSync(target, safeNow, safeNow);
    } catch {
      /* 忽略 mtime 设置失败 */
    }
    const st = statSync(target);
    const createdAt = new Date(st.mtimeMs).toISOString();
    this.metaSet('backup_last_at', createdAt);
    this.cleanupBackups(this.backupKeep);
    return { file: path.basename(target), bytes: st.size, createdAt };
  }

  /** 解析备份文件名并防目录穿越；非法/不存在返回 null。 */
  resolveBackupFile(file) {
    if (typeof file !== 'string' || file === '') return null;
    let decoded = file;
    try {
      decoded = decodeURIComponent(file);
    } catch {
      return null;
    }
    if (decoded !== path.basename(decoded)) return null;
    if (!BACKUP_FILE_RE.test(decoded)) return null;
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('..') || decoded.includes('\u0000')) return null;
    const backupRoot = path.resolve(this.backupDir);
    const target = path.resolve(backupRoot, decoded);
    if (path.dirname(target) !== backupRoot) return null;
    try {
      const st = statSync(target);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    return target;
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }
}

export { SEED_UPDATED_AT };
