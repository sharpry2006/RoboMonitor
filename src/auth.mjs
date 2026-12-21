/**
 * src/auth.mjs — 用户认证、角色权限、每用户页面配置与角色模板。
 *
 * - 用户/会话存 SQLite 本地表（users / sessions，由 Store 建表），不进入 12 个同步集合。
 * - 密码：scryptSync（随机 16 字节盐，64 字节哈希），timingSafeEqual 比较；只存 hash/salt hex，绝不记录明文。
 * - 会话：randomBytes(32) hex token，30 天有效；Cookie `rm_session`（HttpOnly / SameSite=Strict）或
 *   `Authorization: Bearer <session-token>`。
 * - 角色：admin（管理员）/ lead（组负责人）/ member（队员）/ viewer（只读）。
 * - 系统无用户时认证不启用（由 server.mjs 判定），本模块只负责已启用后的逻辑。
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AppError, isPlainObject, nowIso, randomHex } from './util.mjs';

export const ROLES = Object.freeze(['admin', 'lead', 'member', 'viewer']);
export const ROLE_LABELS = Object.freeze({ admin: '管理员', lead: '组负责人', member: '队员', viewer: '只读' });
export const GROUPS = Object.freeze(['机械', '电控', '算法', '硬件', '运营']);

export const SESSION_COOKIE = 'rm_session';
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
export const SESSION_MAX_AGE_SEC = SESSION_TTL_DAYS * 24 * 60 * 60; // 2592000

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 30 * 1000;

export const ROLE_PRESETS_META_KEY = 'auth_role_presets';
export const MAX_PREFS_BYTES = 4 * 1024 * 1024;

const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/;
const MAX_DISPLAY_NAME_LEN = 64;
const MAX_MEMBER_ID_LEN = 200;

/** 个人页面配置允许的顶层键（其余未知键忽略）。 */
export const PREFS_ALLOWED_KEYS = Object.freeze([
  'appearance',
  'dashboardLayout',
  'nav',
  'homeRoute',
  'defaults',
  'filters',
  'views',
  'tables',
  'tableColumns',
  'columns',
  'notifications',
  'shortcuts',
  'quickActions',
  'widgets',
]);

/** 内置默认个人配置（最低优先级）。 */
export const DEFAULT_PREFS = Object.freeze({
  appearance: {},
  dashboardLayout: null,
  nav: {},
  homeRoute: '',
  defaults: {},
  filters: {},
  views: {},
});

/** local_settings 中的令牌/密钥类字段：对非 admin 用户置空但保留键。 */
export const SENSITIVE_SETTING_KEYS = Object.freeze([
  'syncToken',
  'onebotToken',
  'onebotWebhookToken',
  'botToken',
  'aiToken',
  'accessCode',
  'access_code',
  'appSecret',
  'app_secret',
]);

/** 对非 admin 用户脱敏本地设置：敏感键置空（保持键存在），其余非敏感项原样保留。 */
export function sanitizeLocalSettings(settings) {
  if (!isPlainObject(settings)) return settings;
  const out = { ...settings };
  for (const key of SENSITIVE_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(out, key)) out[key] = '';
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cookie / 会话令牌辅助
// ---------------------------------------------------------------------------

export function buildSessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE_SEC}`;
}

export function buildClearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      /* 保留原始值 */
    }
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = value;
  }
  return out;
}

function cookieValue(header, name) {
  const cookies = parseCookies(header);
  return Object.prototype.hasOwnProperty.call(cookies, name) ? cookies[name] : null;
}

// ---------------------------------------------------------------------------
// 密码哈希
// ---------------------------------------------------------------------------

function createPasswordRecord(password) {
  const saltHex = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const hashHex = scryptSync(String(password), Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN).toString('hex');
  return { passwordHash: hashHex, passwordSalt: saltHex };
}

function verifyPassword(password, user) {
  try {
    const expected = Buffer.from(String(user?.passwordHash ?? ''), 'hex');
    const salt = Buffer.from(String(user?.passwordSalt ?? ''), 'hex');
    if (expected.length !== SCRYPT_KEYLEN || salt.length === 0) return false;
    const actual = scryptSync(String(password), salt, SCRYPT_KEYLEN);
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 输入校验 / 深合并
// ---------------------------------------------------------------------------

export function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

export function validateUsername(username) {
  if (typeof username !== 'string') throw new AppError('用户名必须是 3–32 位字母、数字、下划线或短横线', 400);
  const text = username.trim();
  if (!USERNAME_RE.test(text)) throw new AppError('用户名必须是 3–32 位字母、数字、下划线或短横线', 400);
  return text;
}

export function validatePassword(password, label = '密码') {
  if (typeof password !== 'string') throw new AppError(`${label}必须是 6–128 位字符串`, 400);
  if (password.length < 6 || password.length > 128) throw new AppError(`${label}长度必须为 6–128 位`, 400);
  return password;
}

function normalizeDisplayName(displayName, fallback) {
  if (displayName === undefined || displayName === null) return fallback;
  if (typeof displayName !== 'string') throw new AppError('显示名称必须是字符串', 400);
  const text = displayName.trim();
  if (text.length > MAX_DISPLAY_NAME_LEN) throw new AppError(`显示名称过长（最多 ${MAX_DISPLAY_NAME_LEN} 字符）`, 400);
  if (text.includes('\u0000')) throw new AppError('显示名称含有非法字符', 400);
  return text || fallback;
}

function normalizeGroup(group) {
  if (group === undefined || group === null) return '';
  if (typeof group !== 'string') throw new AppError('组别必须是字符串', 400);
  const text = group.trim();
  if (text === '') return '';
  if (!GROUPS.includes(text)) throw new AppError(`组别必须是以下之一：${GROUPS.join('、')}`, 400);
  return text;
}

function normalizeRole(role, fallback = 'member') {
  if (role === undefined || role === null || role === '') return fallback;
  if (typeof role !== 'string' || !ROLES.includes(role)) {
    throw new AppError(`角色必须是以下之一：${ROLES.join('、')}`, 400);
  }
  return role;
}

function normalizeMemberId(memberId) {
  if (memberId === undefined || memberId === null) return '';
  if (typeof memberId !== 'string') throw new AppError('memberId 必须是字符串', 400);
  const text = memberId.trim();
  if (text.length > MAX_MEMBER_ID_LEN) throw new AppError(`memberId 过长（最多 ${MAX_MEMBER_ID_LEN} 字符）`, 400);
  if (text.includes('\u0000')) throw new AppError('memberId 含有非法字符', 400);
  return text;
}

function normalizeActive(active, fallback = true) {
  if (active === undefined || active === null) return fallback;
  if (typeof active !== 'boolean') throw new AppError('active 必须是布尔值', 400);
  return active;
}

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 深合并：普通对象按 key 递归合并；数组/原始值/null 以后者覆盖；跳过原型污染键。
 */
export function deepMerge(base, patch) {
  if (patch === undefined) return cloneJson(base);
  if (Array.isArray(patch) || patch === null || !isPlainObject(patch)) return cloneJson(patch);
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (BLOCKED_KEYS.has(key)) continue;
    if (value === undefined) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value);
    else out[key] = cloneJson(value);
  }
  return out;
}

/** 校验个人配置中的 dashboardLayout：null 或含 version:1 的对象（presets 若提供必须是数组）。 */
export function validatePrefsDashboardLayout(raw) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) throw new AppError('看板布局必须是 null 或布局对象', 400);
  if (raw.version !== 1) throw new AppError('看板布局 version 必须为 1', 400);
  if (raw.presets !== undefined && !Array.isArray(raw.presets)) {
    throw new AppError('看板布局 presets 必须是数组', 400);
  }
  try {
    return JSON.parse(JSON.stringify(raw));
  } catch {
    throw new AppError('看板布局无法序列化为 JSON', 400);
  }
}

/** 过滤个人配置补丁：只保留允许键、校验 dashboardLayout、深拷贝值。 */
export function filterPrefsPatch(patch) {
  if (!isPlainObject(patch)) throw new AppError('个人配置必须是 JSON 对象', 400);
  const out = {};
  for (const key of PREFS_ALLOWED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const value = patch[key];
    if (value === undefined) continue;
    if (key === 'dashboardLayout') {
      out[key] = validatePrefsDashboardLayout(value);
    } else {
      try {
        out[key] = cloneJson(value);
      } catch {
        throw new AppError('个人配置无法序列化为 JSON', 400);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 脱敏视图
// ---------------------------------------------------------------------------

/** 对外用户对象：仅白名单字段，绝不包含 passwordHash / passwordSalt。 */
export function sanitizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  let prefs = {};
  if (isPlainObject(user.prefs)) {
    try {
      prefs = JSON.parse(JSON.stringify(user.prefs));
    } catch {
      prefs = {};
    }
  }
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName ?? user.username,
    role: user.role,
    group: user.group ?? '',
    memberId: user.memberId ?? '',
    active: user.active === true,
    prefs,
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
    lastLoginAt: user.lastLoginAt ?? null,
  };
}

/** 当前登录用户的公开视图（与 sanitizeUser 相同的脱敏字段）。 */
export function publicAuthUser(user) {
  return sanitizeUser(user);
}

// ---------------------------------------------------------------------------
// 权限判断辅助（纯函数）
// ---------------------------------------------------------------------------

export function isActiveUser(user) {
  return Boolean(user) && typeof user === 'object' && user.active !== false && ROLES.includes(user.role);
}

export function isAdmin(user) {
  return isActiveUser(user) && user.role === 'admin';
}

export function isLead(user) {
  return isActiveUser(user) && user.role === 'lead';
}

/** member 任务规则：assigneeIds 含其 memberId，或 category === group，或 ownerId === memberId。 */
export function matchesMemberTask(memberId, group, data) {
  if (!isPlainObject(data)) return false;
  if (typeof memberId === 'string' && memberId) {
    if (Array.isArray(data.assigneeIds) && data.assigneeIds.some((item) => String(item) === memberId)) return true;
    if (typeof data.ownerId === 'string' && data.ownerId === memberId) return true;
  }
  if (typeof group === 'string' && group && typeof data.category === 'string' && data.category === group) return true;
  return false;
}

/**
 * 业务记录写权限：
 * - admin：全部集合任意写。
 * - lead：除 settings（队伍/赛季设置，admin 限定）外全部业务集合。
 * - member：仅 tasks，且现有记录或新数据满足任务归属规则。
 * - viewer：不可写。
 */
export function canWriteRecord(user, { collection, data, existing } = {}) {
  if (!isActiveUser(user)) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'lead') return collection !== 'settings';
  if (user.role === 'member') {
    if (collection !== 'tasks') return false;
    const memberId = typeof user.memberId === 'string' ? user.memberId : '';
    const group = typeof user.group === 'string' ? user.group : '';
    if (isPlainObject(existing) && matchesMemberTask(memberId, group, existing)) return true;
    return matchesMemberTask(memberId, group, data);
  }
  return false;
}

/** 业务记录删除权限：admin 全部；lead 除 settings 外；member / viewer 不可删除。 */
export function canDeleteRecord(user, { collection } = {}) {
  if (!isActiveUser(user)) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'lead') return collection !== 'settings';
  return false;
}

/** 动作级权限判断（未知动作默认拒绝）。 */
export function can(user, action, context = {}) {
  if (!isActiveUser(user)) return false;
  switch (action) {
    case 'read':
      return true;
    case 'writeRecord':
      return canWriteRecord(user, context);
    case 'deleteRecord':
      return canDeleteRecord(user, context);
    case 'writePrefs':
    case 'changePassword':
      return true;
    case 'launch':
      return user.role === 'admin' || user.role === 'lead';
    case 'writeLocalSettings':
    case 'manageBackups':
    case 'manageSync':
    case 'detect':
    case 'managePrinters':
    case 'manageUsers':
    case 'manageRolePresets':
      return user.role === 'admin';
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// AuthService
// ---------------------------------------------------------------------------

function emptyPresets() {
  const presets = { byRole: {}, byGroup: {} };
  for (const role of ROLES) presets.byRole[role] = {};
  for (const group of GROUPS) presets.byGroup[group] = {};
  return presets;
}

function validatePresetFragment(fragment, label) {
  if (!isPlainObject(fragment)) throw new AppError(`${label} 必须是对象`, 400);
  if (Object.prototype.hasOwnProperty.call(fragment, 'dashboardLayout')) {
    validatePrefsDashboardLayout(fragment.dashboardLayout);
  }
  try {
    return JSON.parse(JSON.stringify(fragment));
  } catch {
    throw new AppError(`${label} 无法序列化为 JSON`, 400);
  }
}

export class AuthService {
  constructor({ store, now = () => new Date() } = {}) {
    if (!store) throw new Error('AuthService 需要 store');
    this.store = store;
    this.nowFn = typeof now === 'function' ? now : () => new Date(now);
    if (typeof store.ensureAuthTables === 'function') store.ensureAuthTables();
    /** username(lower) → { count, lockedUntil }（仅内存，不落盘） */
    this._loginFailures = new Map();
  }

  _nowDate() {
    let value;
    try {
      value = this.nowFn();
    } catch {
      value = new Date();
    }
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date : new Date();
  }

  _nowIso() {
    return nowIso(this._nowDate());
  }

  _newUserId() {
    for (let i = 0; i < 10; i += 1) {
      const id = `usr-${randomHex(6)}`;
      if (!this.store.authGetUserById(id)) return id;
    }
    return `usr-${randomHex(12)}`;
  }

  countUsers() {
    return this.store.authCountUsers();
  }

  hasUsers() {
    return this.countUsers() > 0;
  }

  // ---- 会话 ----

  getSessionTokens(req) {
    const headers = req?.headers || {};
    const tokens = [];
    const auth = headers.authorization;
    if (typeof auth === 'string') {
      const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
      if (m && m[1].trim()) tokens.push(m[1].trim());
    }
    const fromCookie = cookieValue(headers.cookie, SESSION_COOKIE);
    if (fromCookie && !tokens.includes(fromCookie)) tokens.push(fromCookie);
    return tokens;
  }

  /** 返回请求携带的原始会话 token（Bearer 优先，其次 Cookie）；用于 logout。 */
  getSessionToken(req) {
    return this.getSessionTokens(req)[0] || null;
  }

  /** 返回请求中实际对应有效会话记录的 token（跳过机器令牌等非会话 Bearer）；用于保留当前会话。 */
  getActiveSessionToken(req) {
    for (const token of this.getSessionTokens(req)) {
      if (this.store.authGetSession(token)) return token;
    }
    return null;
  }

  createSession(userId) {
    const nowDate = this._nowDate();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(nowDate.getTime() + SESSION_TTL_MS).toISOString();
    const token = randomBytes(32).toString('hex');
    try {
      this.store.authDeleteExpiredSessions(createdAt);
    } catch {
      /* 清理失败不影响创建 */
    }
    this.store.authCreateSession({ token, userId, createdAt, expiresAt });
    return token;
  }

  logout(token) {
    if (typeof token !== 'string' || !token) return false;
    return this.store.authDeleteSession(token);
  }

  /** 解析 Cookie / Authorization Bearer 会话，返回脱敏用户对象或 null（过期/失效自动清理）。 */
  authenticateRequest(req) {
    const tokens = this.getSessionTokens(req);
    if (tokens.length === 0) return null;
    const nowText = this._nowIso();
    for (const token of tokens) {
      const session = this.store.authGetSession(token);
      if (!session) continue;
      if (!(String(session.expiresAt) > nowText)) {
        this.store.authDeleteSession(token);
        continue;
      }
      const rawUser = this.store.authGetUserById(session.userId);
      if (!rawUser || !rawUser.active) {
        this.store.authDeleteSession(token);
        continue;
      }
      return sanitizeUser(rawUser);
    }
    return null;
  }

  // ---- 初始化 / 登录 / 登出 ----

  setup(input = {}) {
    if (this.countUsers() > 0) throw new AppError('系统已初始化', 409);
    if (!isPlainObject(input)) throw new AppError('请求体必须是 JSON 对象', 400);
    const username = validateUsername(input.username);
    const password = validatePassword(input.password);
    const displayName = normalizeDisplayName(input.displayName, username);
    const group = normalizeGroup(input.group);
    const now = this._nowIso();
    const { passwordHash, passwordSalt } = createPasswordRecord(password);
    const user = {
      id: this._newUserId(),
      username,
      displayName,
      role: 'admin',
      group,
      memberId: '',
      active: true,
      prefs: {},
      passwordHash,
      passwordSalt,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    try {
      this.store.authInsertUser(user);
    } catch (err) {
      if (/UNIQUE/i.test(String(err?.message || err))) throw new AppError('系统已初始化', 409);
      throw err;
    }
    const token = this.createSession(user.id);
    return { user: sanitizeUser(user), token };
  }

  _isLocked(key) {
    const entry = this._loginFailures.get(key);
    if (!entry) return false;
    const nowMs = this._nowDate().getTime();
    if (entry.lockedUntil && entry.lockedUntil > nowMs) return true;
    if (entry.lockedUntil && entry.lockedUntil <= nowMs) this._loginFailures.delete(key);
    return false;
  }

  _registerFailure(key) {
    if (!key) return;
    if (this._loginFailures.size > 500) {
      const nowMs = this._nowDate().getTime();
      for (const [k, entry] of this._loginFailures) {
        if (!entry.lockedUntil || entry.lockedUntil <= nowMs) this._loginFailures.delete(k);
      }
      if (this._loginFailures.size > 2000) this._loginFailures.clear();
    }
    const entry = this._loginFailures.get(key) || { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= LOGIN_MAX_FAILURES) {
      entry.count = 0;
      entry.lockedUntil = this._nowDate().getTime() + LOGIN_LOCK_MS;
    }
    this._loginFailures.set(key, entry);
  }

  login(input = {}) {
    const payload = isPlainObject(input) ? input : {};
    const username = typeof payload.username === 'string' ? payload.username.trim() : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    const key = username.toLowerCase();
    const fail = () => {
      this._registerFailure(key);
      throw new AppError('用户名或密码错误', 401);
    };
    if (!key || !password) fail();
    if (this._isLocked(key)) throw new AppError('用户名或密码错误', 401);
    const user = this.store.authGetUserByUsername(key);
    if (!user || !user.active || !verifyPassword(password, user)) fail();
    this._loginFailures.delete(key);
    user.lastLoginAt = this._nowIso();
    this.store.authUpdateUser(user);
    const token = this.createSession(user.id);
    return { user: sanitizeUser(user), token };
  }

  // ---- 用户管理 ----

  listUsers() {
    return this.store.authListUsers().map(sanitizeUser);
  }

  getUser(id) {
    const raw = this.store.authGetUserById(String(id ?? ''));
    return raw ? sanitizeUser(raw) : null;
  }

  createUser(input = {}) {
    if (!isPlainObject(input)) throw new AppError('请求体必须是 JSON 对象', 400);
    const username = validateUsername(input.username);
    const password = validatePassword(input.password);
    const role = normalizeRole(input.role, 'member');
    const group = normalizeGroup(input.group);
    const displayName = normalizeDisplayName(input.displayName, username);
    const memberId = normalizeMemberId(input.memberId);
    const active = normalizeActive(input.active, true);
    let prefs = {};
    if (input.prefs !== undefined && input.prefs !== null) {
      prefs = filterPrefsPatch(input.prefs);
    }
    if (this.store.authGetUserByUsername(username)) throw new AppError('用户名已存在', 409);
    const now = this._nowIso();
    const { passwordHash, passwordSalt } = createPasswordRecord(password);
    const user = {
      id: this._newUserId(),
      username,
      displayName,
      role,
      group,
      memberId,
      active,
      prefs,
      passwordHash,
      passwordSalt,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
    };
    try {
      this.store.authInsertUser(user);
    } catch (err) {
      if (/UNIQUE/i.test(String(err?.message || err))) throw new AppError('用户名已存在', 409);
      throw err;
    }
    return sanitizeUser(user);
  }

  updateUser(id, patch, { actorId = null, currentToken = null } = {}) {
    if (!isPlainObject(patch)) throw new AppError('请求体必须是 JSON 对象', 400);
    const user = this.store.authGetUserById(String(id ?? ''));
    if (!user) throw new AppError('用户不存在', 404);
    const next = { ...user, prefs: isPlainObject(user.prefs) ? cloneJson(user.prefs) : {} };
    let passwordChanged = false;
    if (Object.prototype.hasOwnProperty.call(patch, 'displayName')) {
      next.displayName = normalizeDisplayName(patch.displayName, user.displayName);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'role')) {
      next.role = normalizeRole(patch.role, user.role);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'group')) {
      next.group = normalizeGroup(patch.group);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'memberId')) {
      next.memberId = normalizeMemberId(patch.memberId);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'active')) {
      next.active = normalizeActive(patch.active, user.active);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'prefs')) {
      if (patch.prefs === null) {
        next.prefs = {};
      } else if (!isPlainObject(patch.prefs)) {
        throw new AppError('prefs 必须是对象', 400);
      } else {
        next.prefs = deepMerge(next.prefs, filterPrefsPatch(patch.prefs));
        const size = Buffer.byteLength(JSON.stringify(next.prefs), 'utf8');
        if (size > MAX_PREFS_BYTES) throw new AppError('个人配置过大（最多 4 MB）', 400);
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'password') && patch.password !== undefined && patch.password !== null && patch.password !== '') {
      const password = validatePassword(patch.password, '新密码');
      const record = createPasswordRecord(password);
      next.passwordHash = record.passwordHash;
      next.passwordSalt = record.passwordSalt;
      passwordChanged = true;
    }
    const wasActiveAdmin = user.role === 'admin' && user.active === true;
    const staysActiveAdmin = next.role === 'admin' && next.active === true;
    if (wasActiveAdmin && !staysActiveAdmin) {
      const otherActiveAdmins = this.store.authListUsers().filter((u) => u.id !== user.id && u.role === 'admin' && u.active === true);
      if (otherActiveAdmins.length === 0) throw new AppError('不能降级、禁用或删除最后一个管理员', 400);
    }
    next.updatedAt = this._nowIso();
    this.store.authUpdateUser(next);
    if (passwordChanged) {
      if (actorId && actorId === user.id && typeof currentToken === 'string' && currentToken) {
        this.store.authDeleteUserSessions(user.id, currentToken);
      } else {
        this.store.authDeleteUserSessions(user.id);
      }
    }
    return sanitizeUser(next);
  }

  deleteUser(id, actorId = null) {
    const user = this.store.authGetUserById(String(id ?? ''));
    if (!user) throw new AppError('用户不存在', 404);
    if (actorId && user.id === actorId) throw new AppError('不能删除当前登录用户', 400);
    if (user.role === 'admin' && user.active === true) {
      const otherActiveAdmins = this.store.authListUsers().filter((u) => u.id !== user.id && u.role === 'admin' && u.active === true);
      if (otherActiveAdmins.length === 0) throw new AppError('不能删除最后一个管理员', 400);
    }
    this.store.authDeleteUserSessions(user.id);
    this.store.authDeleteUser(user.id);
    return true;
  }

  changePassword(userId, currentPassword, newPassword, { keepToken = null } = {}) {
    const user = this.store.authGetUserById(String(userId ?? ''));
    if (!user) throw new AppError('用户不存在', 404);
    if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, user)) {
      throw new AppError('当前密码不正确', 400);
    }
    const password = validatePassword(newPassword, '新密码');
    const record = createPasswordRecord(password);
    user.passwordHash = record.passwordHash;
    user.passwordSalt = record.passwordSalt;
    user.updatedAt = this._nowIso();
    this.store.authUpdateUser(user);
    if (typeof keepToken === 'string' && keepToken) this.store.authDeleteUserSessions(user.id, keepToken);
    else this.store.authDeleteUserSessions(user.id);
    return true;
  }

  // ---- 个人页面配置与角色模板 ----

  getOwnPrefs(userId) {
    const raw = this.store.authGetUserById(String(userId ?? ''));
    return raw && isPlainObject(raw.prefs) ? cloneJson(raw.prefs) : {};
  }

  /** 解析顺序：内置默认 → 角色模板 → 组模板（仅 lead）→ 用户自身 prefs（深合并）。 */
  resolvePrefs(user) {
    const presets = this.getRolePresets();
    let merged = cloneJson(DEFAULT_PREFS);
    const role = user?.role;
    if (typeof role === 'string' && isPlainObject(presets.byRole[role])) {
      merged = deepMerge(merged, presets.byRole[role]);
    }
    const group = user?.group;
    if (role === 'lead' && typeof group === 'string' && group && isPlainObject(presets.byGroup[group])) {
      merged = deepMerge(merged, presets.byGroup[group]);
    }
    if (isPlainObject(user?.prefs)) merged = deepMerge(merged, user.prefs);
    return merged;
  }

  updatePrefs(userId, patch) {
    if (!isPlainObject(patch)) throw new AppError('个人配置必须是 JSON 对象', 400);
    const user = this.store.authGetUserById(String(userId ?? ''));
    if (!user) throw new AppError('用户不存在', 404);
    const filtered = filterPrefsPatch(patch);
    const own = deepMerge(isPlainObject(user.prefs) ? user.prefs : {}, filtered);
    let serialized;
    try {
      serialized = JSON.stringify(own);
    } catch {
      throw new AppError('个人配置无法序列化为 JSON', 400);
    }
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PREFS_BYTES) {
      throw new AppError('个人配置过大（最多 4 MB）', 400);
    }
    user.prefs = JSON.parse(serialized);
    user.updatedAt = this._nowIso();
    this.store.authUpdateUser(user);
    return { prefs: this.resolvePrefs(user), own: cloneJson(user.prefs) };
  }

  getRolePresets() {
    const stored = this.store.metaGet(ROLE_PRESETS_META_KEY, null);
    const presets = emptyPresets();
    if (isPlainObject(stored)) {
      if (isPlainObject(stored.byRole)) {
        for (const role of ROLES) {
          if (isPlainObject(stored.byRole[role])) presets.byRole[role] = cloneJson(stored.byRole[role]);
        }
      }
      if (isPlainObject(stored.byGroup)) {
        for (const group of GROUPS) {
          if (isPlainObject(stored.byGroup[group])) presets.byGroup[group] = cloneJson(stored.byGroup[group]);
        }
      }
    }
    return presets;
  }

  updateRolePresets(patch) {
    if (!isPlainObject(patch)) throw new AppError('请求体必须是 JSON 对象', 400);
    const current = this.getRolePresets();
    if (patch.byRole !== undefined) {
      if (!isPlainObject(patch.byRole)) throw new AppError('byRole 必须是对象', 400);
      for (const [role, fragment] of Object.entries(patch.byRole)) {
        if (!ROLES.includes(role)) continue;
        const checked = validatePresetFragment(fragment, `byRole.${role}`);
        current.byRole[role] = deepMerge(current.byRole[role], checked);
      }
    }
    if (patch.byGroup !== undefined) {
      if (!isPlainObject(patch.byGroup)) throw new AppError('byGroup 必须是对象', 400);
      for (const [group, fragment] of Object.entries(patch.byGroup)) {
        if (!GROUPS.includes(group)) continue;
        const checked = validatePresetFragment(fragment, `byGroup.${group}`);
        current.byGroup[group] = deepMerge(current.byGroup[group], checked);
      }
    }
    const serialized = JSON.stringify(current);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PREFS_BYTES) {
      throw new AppError('角色模板过大（最多 4 MB）', 400);
    }
    this.store.metaSet(ROLE_PRESETS_META_KEY, current);
    return this.getRolePresets();
  }

  can(user, action, context = {}) {
    return can(user, action, context);
  }
}
