/**
 * src/util.mjs — 通用工具：时间、数值、哈希、canonical JSON、LWW 比较、日志。
 * 零外部依赖，纯函数优先，方便单测。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const VERSION = '1.0.0';

export const COLLECTIONS = Object.freeze([
  'settings',
  'vehicles',
  'tasks',
  'members',
  'budgets',
  'transactions',
  'reimbursements',
  'projects',
  'manufacturers',
  'sponsors',
  'printJobs',
  'printers',
]);

export const COLLECTION_SET = new Set(COLLECTIONS);

/** 业务错误：带 HTTP 状态码与中文可读信息，server 层统一转成 {ok:false,error}。 */
export class AppError extends Error {
  constructor(message, status = 400, code = '') {
    super(String(message ?? '请求无效'));
    this.name = 'AppError';
    this.status = Number.isInteger(status) ? status : 400;
    this.code = code;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isCollection(name) {
  return typeof name === 'string' && COLLECTION_SET.has(name);
}

/** 当前时间的 ISO 字符串（UTC，毫秒精度，本地写入统一用这个格式）。 */
export function nowIso(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

/** 本地时区的 YYYY-MM-DD（不做 UTC 日期截断，符合契约 §5.12）。 */
export function todayYmd(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 本地时区的 YYYYMMDD-HHmmss（备份文件名）。 */
export function backupStamp(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** 本地时区的 YYYYMMDD-HHmmss（导出文件名复用）。 */
export function compactStamp(now = new Date()) {
  return backupStamp(now);
}

/** 解析本地时间字符串 `YYYY-MM-DD HH:mm`（无时区，按服务器本地时区）。 */
export function parseLocalDateTime(text) {
  if (typeof text !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || 0),
    0,
  );
  if (Number.isNaN(date.getTime())) return null;
  // 拒绝 2026-02-31 这类被 Date 自动进位的非法日期。
  if (
    date.getFullYear() !== Number(m[1]) ||
    date.getMonth() !== Number(m[2]) - 1 ||
    date.getDate() !== Number(m[3]) ||
    date.getHours() !== Number(m[4]) ||
    date.getMinutes() !== Number(m[5])
  ) {
    return null;
  }
  return date;
}

/** 两个本地时间字符串相差的分钟数（四舍五入）；无效/负数返回 null。 */
export function minutesBetween(startText, endText) {
  const start = parseLocalDateTime(startText);
  const end = parseLocalDateTime(endText);
  if (!start || !end) return null;
  const diff = end.getTime() - start.getTime();
  if (diff < 0) return null;
  return Math.round(diff / 60000);
}

/** 有效 ISO 时间戳（必须带时区，可被 Date 解析）。 */
export function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

/** 归一化为 toISOString() 形式；无效返回 null。 */
export function normalizeIsoTimestamp(value) {
  if (!isValidIsoTimestamp(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** 金额保留两位小数，消除浮点尾差。 */
export function roundMoney(value) {
  const n = toFiniteNumber(value, 0);
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round(value) {
  return Math.round(toFiniteNumber(value, 0));
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += toFiniteNumber(v, 0);
  return sum / values.length;
}

export function sha1Hex(text) {
  return createHash('sha1').update(String(text), 'utf8').digest('hex');
}

export function randomHex(bytes = 8) {
  return randomBytes(bytes).toString('hex');
}

export function randomId(prefix = '') {
  return `${prefix}${randomHex(8)}`;
}

/** 稳定序列化：对象键按码点排序、数组保持顺序、忽略 undefined；用于 LWW 比较与幂等判定。 */
export function canonicalJSON(value) {
  if (value === undefined) return 'null';
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (type === 'boolean' || type === 'string') return JSON.stringify(value);
  if (type === 'bigint') return JSON.stringify(String(value));
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJSON(item))).join(',')}]`;
  }
  if (type === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJSON(value[key])}`).join(',')}}`;
  }
  return 'null';
}

/** 记录参与 LWW 比较时的有效 data：tombstone 一律视为 {}。 */
export function effectiveData(record) {
  if (!record || record.deleted) return {};
  return isPlainObject(record.data) ? record.data : {};
}

/**
 * LWW 比较：按 (updatedAt, canonicalJSON(data), deleted) 字典序，返回负数/0/正数。
 * 契约 §4.3 规定 (updatedAt, canonicalJSON(data)) 较大者胜；deleted 仅在同时间戳且 data 同为 {}
 * 的极端情况下作为兜底（tombstone 胜出），保证删除不会丢。
 */
export function compareLww(a, b) {
  const au = String(a?.updatedAt ?? '');
  const bu = String(b?.updatedAt ?? '');
  if (au !== bu) return au < bu ? -1 : 1;
  const ad = canonicalJSON(effectiveData(a));
  const bd = canonicalJSON(effectiveData(b));
  if (ad !== bd) return ad < bd ? -1 : 1;
  const ax = a?.deleted ? 1 : 0;
  const bx = b?.deleted ? 1 : 0;
  if (ax !== bx) return ax < bx ? -1 : 1;
  return 0;
}

/** 清空 secret 字段（防御性，用于对外/同步数据）。 */
export function stripSecrets(record, extraKeys = []) {
  const blocked = new Set([
    'access_code',
    'accessCode',
    'app_secret',
    'appSecret',
    'password',
    'token',
    'syncToken',
    ...extraKeys,
  ]);
  const out = {};
  if (!isPlainObject(record)) return out;
  for (const [key, value] of Object.entries(record)) {
    if (blocked.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/** 恒时比较两个令牌（长度不等/非字符串返回 false）。 */
export function safeTokenEqual(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function formatMoney(value) {
  const num = roundMoney(value);
  const neg = num < 0;
  const fixed = Math.abs(num).toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = decPart === '00' ? grouped : `${grouped}.${decPart}`;
  return `${neg ? '-' : ''}¥${body}`;
}

export function truncateText(text, maxLength, suffix = '…') {
  const value = String(text ?? '');
  if (value.length <= maxLength) return value;
  return value.slice(0, Math.max(0, maxLength - suffix.length)) + suffix;
}

export function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** 轻量日志：`[ISO] [INFO] message`，只写 stdout/stderr，不落盘、不打印请求体/密钥。 */
export function createLogger({ level = 'info', out = process.stdout, err = process.stderr, now = () => new Date() } = {}) {
  const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
  const threshold = levels[String(level).toLowerCase()] ?? levels.info;
  const write = (lvl, stream, message) => {
    if ((levels[lvl] ?? 20) < threshold) return;
    const line = `[${nowIso(now())}] [${lvl.toUpperCase()}] ${message}\n`;
    try {
      stream.write(line);
    } catch {
      /* 忽略日志输出失败，绝不能影响主流程 */
    }
  };
  return {
    debug: (message) => write('debug', out, message),
    info: (message) => write('info', out, message),
    warn: (message) => write('warn', err, message),
    error: (message) => write('error', err, message),
  };
}

/** 测试/内嵌用：把所有日志收集到数组。 */
export function createMemoryLogger() {
  const lines = [];
  const push = (lvl) => (message) => lines.push(`[${lvl.toUpperCase()}] ${message}`);
  return {
    lines,
    debug: push('debug'),
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
  };
}
