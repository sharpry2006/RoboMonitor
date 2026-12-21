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
  isCollection,
  isPlainObject,
  normalizeIsoTimestamp,
  nowIso,
  randomHex,
  safeJsonParse,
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

function rowToRecord(row) {
  if (!row) return null;
  return {
    collection: row.collection,
    id: row.id,
    data: safeJsonParse(row.data, {}) ?? {},
    updatedAt: row.updated_at,
    deleted: Number(row.deleted) === 1,
    dirty: Number(row.dirty) === 1,
    rev: Number(row.rev) || 0,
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
      getRow: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev FROM records WHERE collection = ? AND id = ?'),
      allRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev FROM records ORDER BY collection ASC, id ASC'),
      liveRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev FROM records WHERE deleted = 0 ORDER BY collection ASC, id ASC'),
      dirtyRows: this.db.prepare('SELECT collection, id, data, updated_at, deleted, dirty, rev FROM records WHERE dirty = 1 ORDER BY updated_at ASC, collection ASC, id ASC'),
      dirtyCount: this.db.prepare('SELECT COUNT(*) AS c FROM records WHERE dirty = 1'),
      maxRev: this.db.prepare('SELECT COALESCE(MAX(rev), 0) AS m FROM records'),
      rowsSinceRev: this.db.prepare(
        'SELECT collection, id, data, updated_at, deleted, dirty, rev FROM records WHERE rev > ? ORDER BY rev ASC LIMIT ?',
      ),
      countAll: this.db.prepare('SELECT COUNT(*) AS c FROM records'),
      putLocal: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev)
        VALUES (?, ?, ?, ?, 0, ?, 0)
        ON CONFLICT(collection, id) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at,
          deleted = 0,
          dirty = excluded.dirty
      `),
      deleteLocal: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev)
        VALUES (?, ?, '{}', ?, 1, 1, 0)
        ON CONFLICT(collection, id) DO UPDATE SET
          data = '{}',
          updated_at = excluded.updated_at,
          deleted = 1,
          dirty = 1
      `),
      upsertSynced: this.db.prepare(`
        INSERT INTO records (collection, id, data, updated_at, deleted, dirty, rev)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection, id) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted,
          dirty = excluded.dirty,
          rev = excluded.rev
      `),
      cleanIfUnchanged: this.db.prepare(`
        UPDATE records
        SET data = ?, updated_at = ?, deleted = ?, dirty = 0, rev = ?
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

  putLocalRecord(collection, id, data, { updatedAt, dirty = true } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    if (!isPlainObject(data)) throw new AppError('记录必须是 JSON 对象', 400);
    const cleanData = { ...data, id };
    const at = updatedAt || nowIso(this.nowFn());
    this._stmt.putLocal.run(collection, id, JSON.stringify(cleanData), at, dirty ? 1 : 0);
    return this.getRow(collection, id);
  }

  deleteLocalRecord(collection, id, { updatedAt } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    const at = updatedAt || nowIso(this.nowFn());
    this._stmt.deleteLocal.run(collection, id, at);
    return this.getRow(collection, id);
  }

  /**
   * 覆盖写入一条已同步记录（客户端应用远端 / 服务端 ingest / 服务端 push 接受）。
   * data 原样写入（tombstone 存 {}），dirty/rev 由调用方决定。
   */
  upsertSyncedRecord(collection, id, { data = {}, updatedAt, deleted = false, dirty = false, rev = 0 } = {}) {
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    const at = updatedAt || nowIso(this.nowFn());
    const normalized = deleted ? {} : { ...(isPlainObject(data) ? data : {}), id };
    this._stmt.upsertSynced.run(
      collection,
      id,
      JSON.stringify(normalized),
      at,
      deleted ? 1 : 0,
      dirty ? 1 : 0,
      Number(rev) || 0,
    );
    return this.getRow(collection, id);
  }

  /** 仅当本地 updated_at 仍等于推送时的值（ISO 归一化后比较）时，才把被接受记录标净并同步权威 updatedAt/rev。 */
  markCleanIfUnchanged(collection, id, expectedUpdatedAt, { data, updatedAt, deleted = false, rev = 0 }) {
    const current = this._stmt.getRow.get(collection, String(id));
    if (!current || Number(current.dirty) !== 1) return false;
    if (!sameIsoTimestamp(current.updated_at, expectedUpdatedAt)) return false;
    const normalized = deleted ? {} : { ...(isPlainObject(data) ? data : {}), id };
    const result = this._stmt.cleanIfUnchanged.run(
      JSON.stringify(normalized),
      updatedAt,
      deleted ? 1 : 0,
      Number(rev) || 0,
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

  countDirty() {
    const row = this._stmt.dirtyCount.get();
    return Number(row?.c) || 0;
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
