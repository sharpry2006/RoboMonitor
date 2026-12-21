/**
 * web/js/vault.js — Markdown 工作区 Vault 持久化与数据模型层
 *
 * 设计目标：
 * - 零 npm 依赖、原生 ESM，可在 Node（测试）与浏览器（严格 CSP）中直接 import；
 * - 模块顶层不访问 window / document / localStorage / IndexedDB / BroadcastChannel，
 *   所有浏览器 API 均在函数内惰性使用并做 typeof 判断；
 * - 默认浏览器本地 Vault（IndexedDB `rm-vault`，失败回退 localStorage `rm.vault.files.v1`）；
 * - 可选本地文件夹 Vault（File System Access API showDirectoryPicker），直接读写真实 .md 文件；
 * - 文件路径统一使用 `/`、相对 Vault 根，全部路径经安全规范化，禁止逃逸 Vault。
 */
import { parseFrontmatter, stringifyFrontmatter, safeFileName } from './markdown.js';

/* --------------------------------------------------------------------------
   常量与通用小工具
   -------------------------------------------------------------------------- */

export const VAULT_DIRS = { team: 'team.md', members: 'members/', vehicles: 'vehicles/', tasks: 'tasks/' };

export const DOC_TEMPLATE_IDS = ['blank', 'meeting', 'season-archive', 'retro', 'spec', 'tasklist'];

export const DOC_STATUSES = ['draft', 'final', 'archived'];
export const TASK_GRANULARITIES = ['day', 'week', 'month', 'season'];
export const TASK_PRIORITIES = ['高', '中', '低'];
export const VEHICLE_PROGRESS_DIMS = ['mechanical', 'electrical', 'algorithm', 'hardware'];

const DEFAULT_FOLDER = 'docs';
const ARCHIVE_FOLDER = 'archive';
const DEFAULT_TEAM_NAME = 'RoboMaster 战队';
const ATTACHMENT_DIR = 'attachments';

const IDB_NAME = 'rm-vault';
const IDB_VERSION = 2;
const LS_FILES_KEY = 'rm.vault.files.v1';
const LS_ATTACHMENTS_KEY = 'rm.vault.attachments.v1';
const BC_NAME = 'rm-vault';
const WINDOW_EVENT = 'rm:vault';

function text(value) {
  if (value === null || value === undefined) return '';
  try {
    return String(value).trim();
  } catch (_) {
    return '';
  }
}

function rawText(value) {
  if (value === null || value === undefined) return '';
  try {
    return String(value);
  } catch (_) {
    return '';
  }
}

function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return fallback;
    const n = Number(s);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function clampNum(value, min, max) {
  const n = toFiniteNumber(value, min);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function toList(value) {
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'object') continue;
      const s = text(item);
      if (s) out.push(s);
    }
    return out;
  }
  if (value === null || value === undefined || value === '') return [];
  if (typeof value === 'string') return value.split(/[,，]/).map((s) => text(s)).filter(Boolean);
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  return [];
}

function uniqueStrings(value) {
  const out = [];
  const seen = new Set();
  for (const item of toList(value)) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function todayLocal(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function normalizeDateOnly(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : todayLocal(value);
  const s = text(value);
  if (!s) return '';
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${m[1]}-${pad2(mo)}-${pad2(d)}`;
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return todayLocal(parsed);
  return '';
}

function normalizeISO(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  const s = text(value);
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

function resolveTodayString(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return todayLocal(value);
  if (typeof value === 'string' && value.trim()) {
    const d = normalizeDateOnly(value.trim());
    if (d) return d;
  }
  return todayLocal(new Date());
}

function dateToUTC(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

// 返回 to - from 的天数差（按日历日）
function dayDiff(fromDate, toDate) {
  const a = dateToUTC(fromDate);
  const b = dateToUTC(toDate);
  if (a === null || b === null) return null;
  return Math.round((b - a) / 86400000);
}

function conflictStamp(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

/* --------------------------------------------------------------------------
   ID / Hash
   -------------------------------------------------------------------------- */

let idCounter = 0;

export function makeId(prefix = 'id') {
  idCounter = (idCounter + 1) % 1679616;
  let clean = text(prefix).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!clean) clean = 'id';
  const time = Date.now().toString(36);
  const counter = idCounter.toString(36).padStart(2, '0');
  const rand = Math.floor(Math.random() * 0x10000000).toString(36).padStart(6, '0');
  return `${clean}-${time}${counter}${rand}`;
}

// FNV-1a 32 位，输出 8 位十六进制
export function hashContent(input) {
  const str = input === null || input === undefined ? '' : String(input);
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/* --------------------------------------------------------------------------
   路径安全与规范化
   -------------------------------------------------------------------------- */

function sanitizeSegment(segment) {
  let s = rawText(segment).replace(/\\/g, '/');
  s = s.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '-');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '');
  s = s.replace(/[. ]+$/g, '');
  if (!s || s === '.' || s === '..') return '';
  return s;
}

/**
 * 规范化 Vault 内相对路径：
 * - 反斜杠转 `/`，去前导 `/`、盘符与空段；
 * - `.` 忽略，`..` 回退上一级（到根为止，绝不逃出 Vault）；
 * - 每段清理非法字符与首尾点/空格；
 * - 默认确保 `.md` 扩展名。
 */
function normalizePath(input, { ensureExt = true, fallback = '' } = {}) {
  let p = rawText(input).trim().replace(/\\/g, '/');
  p = p.replace(/^[A-Za-z]:\//, '');
  const out = [];
  for (const rawPart of p.split('/')) {
    const part = rawPart.trim();
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
      continue;
    }
    const clean = sanitizeSegment(part);
    if (!clean || clean === '.' || clean === '..') continue;
    out.push(clean);
  }
  if (!out.length) {
    if (fallback && fallback !== input) return normalizePath(fallback, { ensureExt });
    return '';
  }
  if (ensureExt && !/\.md$/i.test(out[out.length - 1])) out[out.length - 1] = `${out[out.length - 1]}.md`;
  return out.join('/');
}

function dirOf(path) {
  const p = rawText(path);
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(0, i) : '';
}

function baseOf(path) {
  const p = rawText(path);
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

function stemOf(path) {
  return baseOf(path).replace(/\.md$/i, '');
}

function normalizeFolder(value, fallback = DEFAULT_FOLDER) {
  const cleaned = normalizePath(rawText(value).replace(/\\/g, '/'), { ensureExt: false });
  if (!cleaned) return fallback || DEFAULT_FOLDER;
  return cleaned.replace(/^\/+|\/+$/g, '') || fallback || DEFAULT_FOLDER;
}

function safeName(title, fallback = 'untitled') {
  let name = '';
  try {
    name = safeFileName(text(title) || fallback, fallback);
  } catch (_) {
    name = '';
  }
  name = text(name) || fallback;
  name = name.replace(/\.md$/i, '');
  name = name.replace(/[\\/]+/g, '-');
  name = name.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '-');
  name = name.replace(/\.{2,}/g, '-');
  name = name.replace(/-{2,}/g, '-');
  name = name.replace(/^-+|-+$/g, '');
  name = name.replace(/^\.+/, '');
  name = name.replace(/[. ]+$/g, '').trim();
  if (!name || name === '.' || name === '..') name = fallback;
  return name;
}

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', csv: 'text/csv',
  json: 'application/json', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', step: 'application/step', stp: 'application/step',
};

function guessMimeFromName(name) {
  const base = baseOf(text(name));
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function safeAttachmentName(name) {
  const raw = text(name) || '附件';
  const dot = raw.lastIndexOf('.');
  const ext = dot > 0 ? raw.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) : '';
  const stemRaw = dot > 0 ? raw.slice(0, dot) : raw;
  const stem = safeName(stemRaw || 'file', 'file').replace(/[#?%()[\]{}&+;,]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'file';
  return ext ? `${stem}.${ext}` : stem;
}

function attachmentDisplayName(path) {
  const base = baseOf(path);
  return base.replace(/^att-[a-z0-9]+-[a-z0-9]+-/i, '') || base || '附件';
}

function dataUrlByteSize(dataUrl) {
  const raw = String(dataUrl || '');
  const idx = raw.indexOf(',');
  if (idx < 0) return 0;
  const meta = raw.slice(0, idx);
  const body = raw.slice(idx + 1);
  if (/;base64/i.test(meta)) {
    const padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor(body.length * 3 / 4) - padding);
  }
  try { return new TextEncoder().encode(decodeURIComponent(body)).length; } catch (_) { return body.length; }
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') return btoa(binary);
  if (typeof Buffer !== 'undefined') return Buffer.from(binary, 'binary').toString('base64');
  return '';
}

function base64ToBytes(base64) {
  const textValue = String(base64 || '');
  if (typeof atob === 'function') {
    const binary = atob(textValue);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(textValue, 'base64'));
  return new Uint8Array(0);
}

function dataUrlToBytes(dataUrl) {
  const raw = String(dataUrl || '');
  const idx = raw.indexOf(',');
  if (idx < 0) return new Uint8Array(0);
  const meta = raw.slice(0, idx);
  const body = raw.slice(idx + 1);
  if (/;base64/i.test(meta)) return base64ToBytes(body);
  try {
    const decoded = decodeURIComponent(body);
    const out = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i += 1) out[i] = decoded.charCodeAt(i) & 0xff;
    return out;
  } catch (_) {
    return new Uint8Array(0);
  }
}

function bytesToDataUrl(bytes, mime = 'application/octet-stream') {
  const type = text(mime) || 'application/octet-stream';
  return `data:${type};base64,${bytesToBase64(bytes)}`;
}

function normalizeAttachmentRecord(path, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const p = normalizePath(path || raw.path, { ensureExt: false });
  if (!p || p !== `${ATTACHMENT_DIR}/${baseOf(p)}`) return null;
  const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
  return {
    path: p,
    name: text(raw.name) || attachmentDisplayName(p),
    mime: text(raw.mime) || guessMimeFromName(p),
    size: Number.isFinite(Number(raw.size)) ? Number(raw.size) : dataUrlByteSize(dataUrl),
    dataUrl,
    updatedAt: normalizeISO(raw.updatedAt) || '',
  };
}

function uniquePathIn(cache, desiredPath) {
  if (!cache.has(desiredPath)) return desiredPath;
  const ext = /\.md$/i.test(desiredPath) ? desiredPath.slice(-3) : '';
  const stem = ext ? desiredPath.slice(0, -ext.length) : desiredPath;
  let i = 2;
  let candidate = `${stem}-${i}${ext}`;
  while (cache.has(candidate)) {
    i += 1;
    candidate = `${stem}-${i}${ext}`;
  }
  return candidate;
}

function normalizeFolders(folder) {
  return normalizeFolder(folder, DEFAULT_FOLDER);
}

/* --------------------------------------------------------------------------
   Markdown / frontmatter 辅助
   -------------------------------------------------------------------------- */

function safeParseMarkdown(content) {
  const raw = rawText(content).replace(/^\uFEFF/, '');
  try {
    const parsed = parseFrontmatter(raw);
    if (parsed && typeof parsed === 'object') {
      const data = parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data) ? parsed.data : {};
      const body = typeof parsed.body === 'string' ? parsed.body : '';
      return { data, body };
    }
  } catch (_) {
    /* fall through */
  }
  return { data: {}, body: raw };
}

function stringifyMarkdown(data, body) {
  try {
    const out = stringifyFrontmatter(data && typeof data === 'object' ? data : {}, body === null || body === undefined ? '' : String(body));
    return typeof out === 'string' ? out : '';
  } catch (_) {
    return '';
  }
}

function cloneData(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch (_) {
    /* fall through */
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return {};
  }
}

function normalizeDocStatus(value) {
  const s = text(value).toLowerCase();
  if (s === 'archive') return 'archived';
  return DOC_STATUSES.includes(s) ? s : 'draft';
}

function normalizeGranularity(value) {
  const s = text(value);
  return TASK_GRANULARITIES.includes(s) ? s : 'week';
}

function normalizePriority(value, { allowEmpty = true, fallback = '' } = {}) {
  const s = text(value);
  if (TASK_PRIORITIES.includes(s)) return s;
  return allowEmpty ? fallback : (fallback || '中');
}

function tokenizeQuery(query) {
  return rawText(query).toLowerCase().split(/\s+/).filter(Boolean);
}

/* --------------------------------------------------------------------------
   文档模板
   -------------------------------------------------------------------------- */

function buildDocTemplate(template, { title = '', date = '' } = {}) {
  const d = date || todayLocal(new Date());
  switch (text(template)) {
    case 'meeting':
      return [
        '## 会议信息',
        `- 日期：${d}`,
        '- 参会人：',
        '- 记录人：',
        '',
        '## 议题',
        '1. ',
        '',
        '## 结论',
        '- ',
        '',
        '## 待办',
        '- [ ] ',
      ].join('\n');
    case 'season-archive':
      return [
        '## 概览',
        `- 赛季：`,
        '- 目标：',
        '- 关键里程碑：',
        '',
        '## 车辆',
        '| 车辆 | 类型 | 状态 | 模块进度 | 整车进度 |',
        '| --- | --- | --- | --- | --- |',
        '|  |  |  |  |  |',
        '',
        '## 成员',
        '| 姓名 | 角色 | 组别 | 备注 |',
        '| --- | --- | --- | --- |',
        '|  |  |  |  |',
        '',
        '## 任务',
        '| 颗粒度 | 总数 | 已完成 | 完成率 |',
        '| --- | --- | --- | --- |',
        '| 每日 |  |  |  |',
        '| 每周 |  |  |  |',
        '| 每月 |  |  |  |',
        '| 赛季 |  |  |  |',
        '',
        '## 复盘',
        '- 做得好：',
        '- 待改进：',
        '- 下赛季行动项：',
        '',
        '## 附件清单',
        '- [ ] 设计图纸与三维模型',
        '- [ ] 代码仓库与部署说明',
        '- [ ] 采购、报销与赞助记录',
      ].join('\n');
    case 'retro':
      return [
        '## 做得好',
        '- ',
        '',
        '## 待改进',
        '- ',
        '',
        '## 行动项',
        '- [ ] ',
      ].join('\n');
    case 'spec':
      return [
        '## 目的',
        '',
        '## 适用范围',
        '',
        '## 条款',
        '1. ',
        '',
        '## 变更记录',
        `| 日期 | 版本 | 变更说明 | 负责人 |`,
        '| --- | --- | --- | --- |',
        `| ${d} | v1.0 | 初版 |  |`,
      ].join('\n');
    case 'tasklist':
      return [
        '## 每日',
        '- [ ] ',
        '',
        '## 每周',
        '- [ ] ',
        '',
        '## 每月',
        '- [ ] ',
        '',
        '## 赛季',
        '- [ ] ',
      ].join('\n');
    case 'blank':
    default:
      return '';
  }
}

/* --------------------------------------------------------------------------
   文档模型
   -------------------------------------------------------------------------- */

function normalizeDocData(raw, path = '') {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const dir = dirOf(path);
  const fallbackTitle = stemOf(path) || '未命名文档';
  const out = { ...src };
  out.type = 'doc';
  out.title = text(src.title) || fallbackTitle;
  out.folder = normalizeFolders(src.folder || dir || DEFAULT_FOLDER);
  out.tags = uniqueStrings(src.tags);
  out.status = normalizeDocStatus(src.status);
  out.season = text(src.season);
  out.createdAt = normalizeISO(src.createdAt) || '';
  out.updatedAt = normalizeISO(src.updatedAt) || '';
  out.updatedBy = text(src.updatedBy);
  if (src.conflictOf !== undefined && src.conflictOf !== null && text(src.conflictOf)) {
    out.conflictOf = normalizePath(src.conflictOf, { ensureExt: false }) || text(src.conflictOf);
  } else {
    delete out.conflictOf;
  }
  return out;
}

export function serializeDoc(doc, body) {
  const src = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  const normalized = {
    type: 'doc',
    title: text(src.title) || '未命名文档',
    folder: normalizeFolders(src.folder || dirOf(text(src.path)) || DEFAULT_FOLDER),
    tags: uniqueStrings(src.tags),
    status: normalizeDocStatus(src.status),
    season: text(src.season),
    createdAt: normalizeISO(src.createdAt) || '',
    updatedAt: normalizeISO(src.updatedAt) || '',
  };
  if (text(src.updatedBy)) normalized.updatedBy = text(src.updatedBy);
  if (text(src.conflictOf)) normalized.conflictOf = normalizePath(src.conflictOf, { ensureExt: false }) || text(src.conflictOf);
  const reserved = new Set(['type', 'title', 'folder', 'tags', 'status', 'season', 'createdAt', 'updatedAt', 'updatedBy', 'conflictOf', 'body', 'content', 'path', 'rev', 'data']);
  for (const key of Object.keys(src)) {
    if (reserved.has(key)) continue;
    const value = src[key];
    if (value === undefined || typeof value === 'function') continue;
    normalized[key] = value;
  }
  const bodyText = body !== undefined ? rawText(body) : rawText(src.body);
  return stringifyMarkdown(normalized, bodyText);
}

export function parseDocFile(path, content) {
  const p = normalizePath(path, { ensureExt: false }) || text(path);
  const parsed = safeParseMarkdown(content);
  const data = normalizeDocData(parsed.data, p);
  return { path: p, data, body: parsed.body };
}

function makeExcerpt(body, max = 140) {
  let s = rawText(body);
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]*)`/g, '$1');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s*[-*+]\s+/gm, '');
  s = s.replace(/^\s*\d+\.\s+/gm, '');
  s = s.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1');
  s = s.replace(/\|/g, ' ');
  s = s.replace(/-{3,}/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > max) return `${s.slice(0, max)}…`;
  return s;
}

/* --------------------------------------------------------------------------
   任务模型
   -------------------------------------------------------------------------- */

function normalizeTaskFields(src, { path = '' } = {}) {
  const raw = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
  const statusRaw = text(raw.status).toLowerCase();
  const status = statusRaw === 'done' || statusRaw === '已完成' || raw.status === true ? 'done' : 'todo';
  const granularity = normalizeGranularity(raw.granularity);
  const assignees = uniqueStrings(
    raw.assignees !== undefined ? raw.assignees
      : raw.assigneeIds !== undefined ? raw.assigneeIds
        : raw.ownerId ? [raw.ownerId] : [],
  );
  const priority = normalizePriority(raw.priority, { allowEmpty: true, fallback: '' });
  const task = {
    id: text(raw.id) || (path ? stemOf(path) : ''),
    title: text(raw.title) || '未命名任务',
    status,
    granularity,
    due: normalizeDateOnly(raw.due !== undefined ? raw.due : raw.dueDate),
    assignees,
    vehicle: text(raw.vehicle !== undefined ? raw.vehicle : raw.vehicleId),
    module: text(raw.module !== undefined ? raw.module : raw.moduleId),
    category: text(raw.category !== undefined ? raw.category : raw.group),
    priority,
    tags: uniqueStrings(raw.tags),
    createdAt: normalizeISO(raw.createdAt) || '',
    updatedAt: normalizeISO(raw.updatedAt) || '',
    completedAt: status === 'done' ? normalizeISO(raw.completedAt) || '' : '',
    completedBy: status === 'done' ? text(raw.completedBy) : '',
    description: raw.description !== null && raw.description !== undefined ? rawText(raw.description) : '',
  };
  if (path) task.path = path;
  return task;
}

export function serializeTask(task) {
  const raw = task && typeof task === 'object' && !Array.isArray(task) ? task : {};
  const normalized = normalizeTaskFields(raw);
  const data = {
    type: 'task',
    id: normalized.id,
    title: normalized.title,
    status: normalized.status,
    granularity: normalized.granularity,
    due: normalized.due,
    assignees: normalized.assignees,
    vehicle: normalized.vehicle,
    module: normalized.module,
    category: normalized.category,
    priority: normalized.priority,
    tags: normalized.tags,
    createdAt: normalized.createdAt,
    updatedAt: normalized.updatedAt,
    completedAt: normalized.completedAt,
    completedBy: normalized.completedBy,
    description: normalized.description,
  };
  return stringifyMarkdown(data, '');
}

export function parseTaskFile(path, content) {
  const p = normalizePath(path, { ensureExt: false }) || text(path);
  const parsed = safeParseMarkdown(content);
  const raw = { ...parsed.data };
  if (raw.description === undefined || raw.description === null) {
    raw.description = parsed.body.replace(/^\n+/, '').replace(/\s+$/, '');
  }
  if (!text(raw.id)) raw.id = stemOf(p);
  return normalizeTaskFields(raw, { path: p });
}

/* --------------------------------------------------------------------------
   成员模型
   -------------------------------------------------------------------------- */

export function serializeMember(member) {
  const src = member && typeof member === 'object' && !Array.isArray(member) ? member : {};
  const data = {
    type: 'member',
    id: text(src.id),
    name: text(src.name) || text(src.id) || '未命名成员',
    role: text(src.role),
    group: text(src.group),
    order: toFiniteNumber(src.order, 0),
  };
  return stringifyMarkdown(data, '');
}

export function parseMemberFile(path, content) {
  const p = normalizePath(path, { ensureExt: false }) || text(path);
  const parsed = safeParseMarkdown(content);
  const src = parsed.data || {};
  const id = text(src.id) || stemOf(p);
  return {
    id,
    name: text(src.name) || id || '未命名成员',
    role: text(src.role),
    group: text(src.group),
    order: toFiniteNumber(src.order, 0),
    path: p,
  };
}

/* --------------------------------------------------------------------------
   车辆模型
   -------------------------------------------------------------------------- */

function normalizeVehicleModules(rawModules, { keepMissingOnEmpty = false } = {}) {
  let listSource = rawModules;
  if (typeof rawModules === 'string') {
    const s = rawModules.trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) listSource = parsed;
      } catch (_) { /* ignore */ }
    }
  }
  const list = Array.isArray(listSource) ? listSource : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length && out.length < 24; i += 1) {
    const m = list[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    let id = text(m.id) || `mod-${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const item = { id, name: text(m.name) || `模块 ${i + 1}` };
    const manualSource = m.manualProgress !== undefined ? m.manualProgress : m.progress;
    if (manualSource !== undefined && manualSource !== null && manualSource !== '') {
      const n = toFiniteNumber(manualSource, NaN);
      if (Number.isFinite(n)) item.manualProgress = Math.round(clampNum(n, 0, 100));
    }
    out.push(item);
  }
  if (!out.length && keepMissingOnEmpty) return [];
  return out;
}

// markdown.js 的 stringifyFrontmatter 不支持对象数组；这里编码成其 parseFrontmatter 可解析的
// 内联数组/对象（{id:"...",name:"...",manualProgress:60}），保证 modules 数组对象完整 roundtrip。
function encodeModulesInline(modules) {
  const parts = modules.map((m) => {
    const fields = [`id:${JSON.stringify(String(m.id))}`, `name:${JSON.stringify(String(m.name))}`];
    if (Number.isFinite(m.manualProgress)) fields.push(`manualProgress:${Number(m.manualProgress)}`);
    return `{${fields.join(',')}}`;
  });
  return `[${parts.join(',')}]`;
}

const MODULES_PLACEHOLDER = '__RM_VAULT_MODULES__';

function normalizeProgressObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const dim of VEHICLE_PROGRESS_DIMS) {
    out[dim] = Math.round(clampNum(toFiniteNumber(value[dim], 0), 0, 100));
  }
  return out;
}

export function serializeVehicle(vehicle) {
  const src = vehicle && typeof vehicle === 'object' && !Array.isArray(vehicle) ? vehicle : {};
  const owners = uniqueStrings(
    src.owners !== undefined ? src.owners
      : src.ownerIds !== undefined ? src.ownerIds
        : src.ownerId ? [src.ownerId] : [],
  );
  const modules = normalizeVehicleModules(src.modules);
  const progress = normalizeProgressObject(src.progress);
  const rawKind = text(src.vehicleType) || text(src.type);
  const vehicleKind = !rawKind || rawKind === 'vehicle' ? '自定义' : rawKind;
  const data = {
    type: 'vehicle',
    id: text(src.id),
    name: text(src.name) || '未命名车辆',
    code: text(src.code),
    // 注意：frontmatter 的 type 固定为 vehicle（文件类型标识），车辆自身类型存于 vehicleType
    vehicleType: vehicleKind,
    status: text(src.status),
    owners,
    modules: MODULES_PLACEHOLDER,
  };
  if (progress) data.progress = progress;
  data.order = toFiniteNumber(src.order, 0);
  const out = stringifyMarkdown(data, '');
  return out.replace(`modules: ${MODULES_PLACEHOLDER}`, `modules: ${encodeModulesInline(modules)}`);
}

export function parseVehicleFile(path, content) {
  const p = normalizePath(path, { ensureExt: false }) || text(path);
  const parsed = safeParseMarkdown(content);
  const src = parsed.data || {};
  const rawType = text(src.type);
  const vehicleType = text(src.vehicleType) || (rawType && rawType !== 'vehicle' ? rawType : '') || '自定义';
  return {
    id: text(src.id) || stemOf(p),
    name: text(src.name) || '未命名车辆',
    code: text(src.code),
    type: vehicleType,
    status: text(src.status),
    owners: uniqueStrings(src.owners !== undefined ? src.owners : src.ownerIds !== undefined ? src.ownerIds : src.ownerId ? [src.ownerId] : []),
    modules: normalizeVehicleModules(src.modules),
    progress: normalizeProgressObject(src.progress),
    order: toFiniteNumber(src.order, 0),
    path: p,
  };
}

/* --------------------------------------------------------------------------
   队伍模型
   -------------------------------------------------------------------------- */

export function serializeTeam(team) {
  const src = team && typeof team === 'object' && !Array.isArray(team) ? team : {};
  const data = {
    type: 'team',
    teamName: text(src.teamName) || DEFAULT_TEAM_NAME,
    season: text(src.season),
    goal: text(src.goal),
    motto: text(src.motto),
    updatedAt: normalizeISO(src.updatedAt) || '',
    updatedBy: text(src.updatedBy),
  };
  return stringifyMarkdown(data, '');
}

export function parseTeamFile(path, content) {
  const p = normalizePath(path, { ensureExt: false }) || text(path);
  const parsed = safeParseMarkdown(content);
  const src = parsed.data || {};
  return {
    teamName: text(src.teamName) || DEFAULT_TEAM_NAME,
    season: text(src.season),
    goal: text(src.goal),
    motto: text(src.motto),
    updatedAt: normalizeISO(src.updatedAt) || '',
    updatedBy: text(src.updatedBy),
    path: p,
  };
}

/* --------------------------------------------------------------------------
   统计与进度计算
   -------------------------------------------------------------------------- */

export function computeTaskStats(tasks, today = '') {
  const list = Array.isArray(tasks) ? tasks.filter((t) => t && typeof t === 'object') : [];
  const todayStr = resolveTodayString(today);
  const byGranularity = {
    day: { total: 0, done: 0 },
    week: { total: 0, done: 0 },
    month: { total: 0, done: 0 },
    season: { total: 0, done: 0 },
  };
  const byMember = {};
  let done = 0;
  let overdue = 0;
  for (const task of list) {
    const isDone = task.status === 'done' || task.status === '已完成';
    if (isDone) done += 1;
    const g = TASK_GRANULARITIES.includes(text(task.granularity)) ? text(task.granularity) : 'week';
    byGranularity[g].total += 1;
    if (isDone) byGranularity[g].done += 1;
    const members = uniqueStrings(
      task.assignees !== undefined ? task.assignees
        : task.assigneeIds !== undefined ? task.assigneeIds
          : task.ownerId ? [task.ownerId] : [],
    );
    for (const memberId of members) {
      if (!byMember[memberId]) byMember[memberId] = { total: 0, done: 0 };
      byMember[memberId].total += 1;
      if (isDone) byMember[memberId].done += 1;
    }
    const due = normalizeDateOnly(task.due !== undefined ? task.due : task.dueDate);
    if (!isDone && due && due < todayStr) overdue += 1;
  }
  const total = list.length;
  return {
    total,
    done,
    todo: total - done,
    overdue,
    completionRate: total ? Math.round((done / total) * 100) : 0,
    byGranularity,
    byMember,
  };
}

export function resolveVehicleProgress(vehicle, tasks = []) {
  const src = vehicle && typeof vehicle === 'object' ? vehicle : {};
  const list = Array.isArray(tasks) ? tasks : [];
  const modules = [];
  const rawModules = Array.isArray(src.modules) ? src.modules : [];
  const seen = new Set();
  for (let i = 0; i < rawModules.length; i += 1) {
    const m = rawModules[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    let id = text(m.id) || `mod-${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const manualRaw = m.manualProgress !== undefined ? m.manualProgress : m.progress;
    modules.push({
      id,
      name: text(m.name) || `模块 ${i + 1}`,
      manualProgress: clampNum(toFiniteNumber(manualRaw, 0), 0, 100),
    });
  }
  if (!modules.length) {
    const progress = src.progress && typeof src.progress === 'object' ? src.progress : {};
    const dims = VEHICLE_PROGRESS_DIMS.map((dim) => clampNum(toFiniteNumber(progress[dim], 0), 0, 100));
    const overall = Math.round(dims.reduce((sum, n) => sum + n, 0) / dims.length);
    return { modules: [], overall };
  }
  const vehicleId = text(src.id);
  const vehicleTasks = list.filter((task) => task && text(task.vehicle !== undefined ? task.vehicle : task.vehicleId) === vehicleId);
  const rows = modules.map((mod) => {
    const modTasks = vehicleTasks.filter((task) => text(task.module !== undefined ? task.module : task.moduleId) === mod.id);
    const total = modTasks.length;
    const done = modTasks.filter((task) => task.status === 'done' || task.status === '已完成').length;
    const progress = total > 0
      ? Math.round((done / total) * 100)
      : Math.round(clampNum(toFiniteNumber(mod.manualProgress, 0), 0, 100));
    return { id: mod.id, name: mod.name, progress, total, done };
  });
  const overall = Math.round(rows.reduce((sum, row) => sum + row.progress, 0) / rows.length);
  return { modules: rows, overall };
}

/* --------------------------------------------------------------------------
   内存适配器
   -------------------------------------------------------------------------- */

export function createMemoryAdapter(seed = {}) {
  const store = new Map();
  const attachments = new Map();
  const stamp = new Date().toISOString();
  const source = seed && typeof seed === 'object' && !Array.isArray(seed) ? seed : {};
  for (const [rawPath, rawValue] of Object.entries(source)) {
    const path = normalizePath(rawPath, { ensureExt: false });
    if (!path) continue;
    let content = '';
    let updatedAt = stamp;
    if (typeof rawValue === 'string') {
      content = rawValue;
    } else if (rawValue && typeof rawValue === 'object') {
      content = rawValue.content === null || rawValue.content === undefined ? '' : String(rawValue.content);
      updatedAt = normalizeISO(rawValue.updatedAt) || stamp;
    } else if (rawValue !== null && rawValue !== undefined) {
      content = String(rawValue);
    }
    store.set(path, { path, content, updatedAt, rev: hashContent(content) });
  }
  return {
    kind: 'memory',
    label: '内存 Vault',
    async list() {
      return [...store.values()].map((rec) => ({ ...rec }));
    },
    async read(path) {
      const p = normalizePath(path, { ensureExt: false });
      const rec = store.get(p);
      return rec ? { ...rec } : null;
    },
    async write(path, content, meta = {}) {
      const p = normalizePath(path, { ensureExt: false });
      const str = content === null || content === undefined ? '' : String(content);
      const updatedAt = normalizeISO(meta && meta.updatedAt) || new Date().toISOString();
      store.set(p, { path: p, content: str, updatedAt, rev: hashContent(str) });
    },
    async remove(path) {
      const p = normalizePath(path, { ensureExt: false });
      return store.delete(p);
    },
    async writeAttachment(path, record) {
      const p = normalizePath(path, { ensureExt: false });
      const rec = normalizeAttachmentRecord(p, record);
      if (!rec) throw new Error('附件路径无效');
      attachments.set(p, { ...rec });
    },
    async readAttachment(path) {
      const p = normalizePath(path, { ensureExt: false });
      const rec = attachments.get(p);
      return rec ? { ...rec } : null;
    },
    async removeAttachment(path) {
      const p = normalizePath(path, { ensureExt: false });
      return attachments.delete(p);
    },
  };
}

/* --------------------------------------------------------------------------
   浏览器存储适配器（IndexedDB / localStorage / 内存回退）
   -------------------------------------------------------------------------- */

function normalizeStoredRecord(raw) {
  const path = normalizePath(raw && raw.path !== undefined ? raw.path : '', { ensureExt: false });
  const content = raw && raw.content !== null && raw.content !== undefined ? String(raw.content) : '';
  const updatedAt = normalizeISO(raw && raw.updatedAt) || '';
  return { path, content, updatedAt, rev: hashContent(content) };
}

function idbAvailable() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function';
  } catch (_) {
    return false;
  }
}

function openVaultIDB() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(IDB_NAME, IDB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      try {
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'path' });
      } catch (_) { /* ignore */ }
      try {
        if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
      } catch (_) { /* ignore */ }
      try {
        if (!db.objectStoreNames.contains('attachments')) db.createObjectStore('attachments', { keyPath: 'path' });
      } catch (_) { /* ignore */ }
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        db.onversionchange = () => {
          try { db.close(); } catch (_) { /* ignore */ }
        };
      } catch (_) { /* ignore */ }
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('IndexedDB 打开失败'));
    request.onblocked = () => reject(new Error('IndexedDB 被其它标签页占用'));
  });
}

function idbReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 操作失败'));
  });
}

function idbTxDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务中止'));
  });
}

function createIdbBackend(db) {
  return {
    backend: 'indexeddb',
    async list() {
      const tx = db.transaction('files', 'readonly');
      const rows = await idbReq(tx.objectStore('files').getAll());
      const out = [];
      for (const row of Array.isArray(rows) ? rows : []) {
        const rec = normalizeStoredRecord(row);
        if (rec.path) out.push(rec);
      }
      return out;
    },
    async read(path) {
      const tx = db.transaction('files', 'readonly');
      const row = await idbReq(tx.objectStore('files').get(path));
      if (!row) return null;
      const rec = normalizeStoredRecord({ ...row, path });
      return rec.path ? rec : null;
    },
    async write(path, content, meta = {}) {
      const str = content === null || content === undefined ? '' : String(content);
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put({
        path,
        content: str,
        updatedAt: normalizeISO(meta && meta.updatedAt) || new Date().toISOString(),
        rev: hashContent(str),
      });
      await idbTxDone(tx);
    },
    async remove(path) {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').delete(path);
      await idbTxDone(tx);
      return true;
    },
    async writeAttachment(path, record) {
      const rec = normalizeAttachmentRecord(path, record);
      if (!rec) throw new Error('附件路径无效');
      const tx = db.transaction('attachments', 'readwrite');
      tx.objectStore('attachments').put(rec);
      await idbTxDone(tx);
    },
    async readAttachment(path) {
      const tx = db.transaction('attachments', 'readonly');
      const row = await idbReq(tx.objectStore('attachments').get(path));
      return row ? normalizeAttachmentRecord(path, row) : null;
    },
    async removeAttachment(path) {
      const tx = db.transaction('attachments', 'readwrite');
      tx.objectStore('attachments').delete(path);
      await idbTxDone(tx);
      return true;
    },
  };
}

function lsAvailable() {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return false;
    const probe = 'rm.vault.probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function readLsMap() {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return {};
    const raw = localStorage.getItem(LS_FILES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch (_) {
    return {};
  }
}

function writeLsMap(map) {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return false;
    localStorage.setItem(LS_FILES_KEY, JSON.stringify(map));
    return true;
  } catch (_) {
    return false;
  }
}

function readLsAttachments() {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return {};
    const raw = localStorage.getItem(LS_ATTACHMENTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch (_) {
    return {};
  }
}

function writeLsAttachments(map) {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return false;
    localStorage.setItem(LS_ATTACHMENTS_KEY, JSON.stringify(map));
    return true;
  } catch (_) {
    return false;
  }
}

function createLocalStorageBackend() {
  return {
    backend: 'localstorage',
    async list() {
      const map = readLsMap();
      const out = [];
      for (const key of Object.keys(map)) {
        const rec = normalizeStoredRecord({ ...map[key], path: (map[key] && map[key].path) || key });
        if (rec.path) out.push(rec);
      }
      return out;
    },
    async read(path) {
      const map = readLsMap();
      const row = map[path];
      if (!row) return null;
      const rec = normalizeStoredRecord({ ...row, path });
      return rec.path ? rec : null;
    },
    async write(path, content, meta = {}) {
      const map = readLsMap();
      const str = content === null || content === undefined ? '' : String(content);
      map[path] = {
        path,
        content: str,
        updatedAt: normalizeISO(meta && meta.updatedAt) || new Date().toISOString(),
        rev: hashContent(str),
      };
      if (!writeLsMap(map)) throw new Error('浏览器本地存储写入失败（可能空间不足或被禁用）');
    },
    async remove(path) {
      const map = readLsMap();
      if (!(path in map)) return false;
      delete map[path];
      writeLsMap(map);
      return true;
    },
    async writeAttachment(path, record) {
      const rec = normalizeAttachmentRecord(path, record);
      if (!rec) throw new Error('附件路径无效');
      const map = readLsAttachments();
      map[rec.path] = rec;
      if (!writeLsAttachments(map)) throw new Error('浏览器本地存储写入附件失败（可能空间不足）');
    },
    async readAttachment(path) {
      const map = readLsAttachments();
      const row = map[path];
      return row ? normalizeAttachmentRecord(path, row) : null;
    },
    async removeAttachment(path) {
      const map = readLsAttachments();
      if (!(path in map)) return false;
      delete map[path];
      writeLsAttachments(map);
      return true;
    },
  };
}

function createVolatileBackend() {
  const map = new Map();
  const attachments = new Map();
  return {
    backend: 'memory',
    async list() {
      return [...map.values()].map((rec) => ({ ...rec }));
    },
    async read(path) {
      const rec = map.get(path);
      return rec ? { ...rec } : null;
    },
    async write(path, content, meta = {}) {
      const str = content === null || content === undefined ? '' : String(content);
      map.set(path, {
        path,
        content: str,
        updatedAt: normalizeISO(meta && meta.updatedAt) || new Date().toISOString(),
        rev: hashContent(str),
      });
    },
    async remove(path) {
      return map.delete(path);
    },
    async writeAttachment(path, record) {
      const rec = normalizeAttachmentRecord(path, record);
      if (!rec) throw new Error('附件路径无效');
      attachments.set(rec.path, rec);
    },
    async readAttachment(path) {
      const rec = attachments.get(path);
      return rec ? { ...rec } : null;
    },
    async removeAttachment(path) {
      return attachments.delete(path);
    },
  };
}

function createBrowserAdapter() {
  let backend = null;
  let backendPromise = null;
  function resolveBackend() {
    if (!backendPromise) {
      backendPromise = (async () => {
        if (idbAvailable()) {
          try {
            const db = await openVaultIDB();
            backend = createIdbBackend(db);
            return backend;
          } catch (_) {
            /* IndexedDB 打开失败 → 回退 localStorage */
          }
        }
        if (lsAvailable()) {
          try {
            backend = createLocalStorageBackend();
            return backend;
          } catch (_) {
            /* fall through */
          }
        }
        backend = createVolatileBackend();
        return backend;
      })();
    }
    return backendPromise;
  }
  return {
    kind: 'browser',
    label: '浏览器本地 Vault',
    async init() {
      await resolveBackend();
    },
    async list() {
      const b = await resolveBackend();
      return b.list();
    },
    async read(path) {
      const b = await resolveBackend();
      return b.read(path);
    },
    async write(path, content, meta) {
      const b = await resolveBackend();
      return b.write(path, content, meta);
    },
    async remove(path) {
      const b = await resolveBackend();
      return b.remove(path);
    },
    async writeAttachment(path, record) {
      const b = await resolveBackend();
      return b.writeAttachment(path, record);
    },
    async readAttachment(path) {
      const b = await resolveBackend();
      return b.readAttachment(path);
    },
    async removeAttachment(path) {
      const b = await resolveBackend();
      return b.removeAttachment(path);
    },
    storageInfo() {
      const backendName = backend && backend.backend ? backend.backend : '';
      const kind = backendName === 'memory' ? 'memory' : 'browser';
      let label = '浏览器本地 Vault';
      if (backendName === 'indexeddb') label = '浏览器本地 Vault（IndexedDB）';
      else if (backendName === 'localstorage') label = '浏览器本地 Vault（localStorage）';
      else if (backendName === 'memory') label = '临时内存 Vault（浏览器存储不可用）';
      return { kind, label, supportsFolder: supportsFolderPicker(), backend: backendName || 'pending' };
    },
  };
}

async function withHandleStore(mode, fn) {
  if (!idbAvailable()) return null;
  let db = null;
  try {
    db = await openVaultIDB();
    if (!db.objectStoreNames.contains('handles')) return null;
    const tx = db.transaction('handles', mode);
    const store = tx.objectStore('handles');
    return await fn(store, tx);
  } catch (_) {
    return null;
  } finally {
    if (db) {
      try { db.close(); } catch (_) { /* ignore */ }
    }
  }
}

async function idbGetHandle(key) {
  return withHandleStore('readonly', async (store) => {
    const value = await idbReq(store.get(key));
    return value || null;
  });
}

async function idbSetHandle(key, handle) {
  return withHandleStore('readwrite', async (store, tx) => {
    store.put(handle, key);
    await idbTxDone(tx);
    return true;
  });
}

async function idbDeleteHandle(key) {
  return withHandleStore('readwrite', async (store, tx) => {
    store.delete(key);
    await idbTxDone(tx);
    return true;
  });
}

/* --------------------------------------------------------------------------
   本地文件夹适配器（File System Access API）
   -------------------------------------------------------------------------- */

function supportsFolderPicker() {
  if (typeof window === 'undefined' || !window) return false;
  try {
    return typeof window.showDirectoryPicker === 'function';
  } catch (_) {
    return false;
  }
}

function isNotFoundError(err) {
  const name = err && err.name ? String(err.name) : '';
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

function createFolderAdapter(handle) {
  const folderName = text(handle && handle.name) || '本地文件夹';
  const label = `本地文件夹 Vault（${folderName}）`;

  async function ensurePermission(allowRequest = false) {
    if (!handle) throw new Error('本地文件夹句柄无效');
    let state = 'granted';
    try {
      if (typeof handle.queryPermission === 'function') {
        state = await handle.queryPermission({ mode: 'readwrite' });
      }
    } catch (_) {
      state = 'granted';
    }
    if (state === 'granted') return true;
    if (allowRequest && typeof handle.requestPermission === 'function') {
      try {
        state = await handle.requestPermission({ mode: 'readwrite' });
      } catch (_) {
        state = 'denied';
      }
    }
    if (state !== 'granted') {
      const err = new Error('未获得本地文件夹的读写权限，请重新选择文件夹 Vault');
      err.code = 'PERMISSION_DENIED';
      throw err;
    }
    return true;
  }

  async function listDirEntries(dir) {
    const entries = [];
    if (typeof dir.entries === 'function') {
      for await (const pair of dir.entries()) entries.push(pair);
    } else if (typeof dir.values === 'function') {
      for await (const child of dir.values()) entries.push([child.name, child]);
    } else if (typeof dir.keys === 'function') {
      for await (const name of dir.keys()) {
        try {
          entries.push([name, await dir.getFileHandle(name)]);
        } catch (_) {
          try {
            entries.push([name, await dir.getDirectoryHandle(name)]);
          } catch (_) { /* ignore */ }
        }
      }
    }
    return entries;
  }

  async function readEntry(fileHandle, path) {
    const file = await fileHandle.getFile();
    const content = await file.text();
    const updatedAt = normalizeISO(file.lastModified ? new Date(file.lastModified) : new Date()) || new Date().toISOString();
    return { path, content, updatedAt, rev: hashContent(content) };
  }

  async function walk(dir, prefix, depth, out) {
    const entries = await listDirEntries(dir);
    for (const [name, child] of entries) {
      if (!child || !name) continue;
      if (child.kind === 'directory') {
        if (name.startsWith('.') || name === 'node_modules') continue;
        if (depth < 5) {
          await walk(child, prefix ? `${prefix}/${name}` : name, depth + 1, out);
        }
      } else if (child.kind === 'file' && /\.md$/i.test(name)) {
        try {
          const rec = await readEntry(child, prefix ? `${prefix}/${name}` : name);
          out.push(rec);
        } catch (_) { /* 跳过无法读取的文件 */ }
      }
    }
  }

  return {
    kind: 'folder',
    label,
    folderName,
    handle,
    ensurePermission,
    storageInfo() {
      return { kind: 'folder', label, supportsFolder: supportsFolderPicker(), folderName };
    },
    async list() {
      await ensurePermission(false);
      const out = [];
      await walk(handle, '', 0, out);
      return out;
    },
    async read(path) {
      await ensurePermission(false);
      const parts = String(path || '').split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) return null;
      let dir = handle;
      try {
        for (const part of parts) dir = await dir.getDirectoryHandle(part);
        const fh = await dir.getFileHandle(fileName);
        return await readEntry(fh, path);
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },
    async write(path, content, meta = {}) {
      await ensurePermission(true);
      const parts = String(path || '').split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) throw new Error('文件名无效');
      let dir = handle;
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      const fh = await dir.getFileHandle(fileName, { create: true });
      if (typeof fh.createWritable !== 'function') {
        throw new Error('当前浏览器不支持写入本地文件夹（缺少 createWritable）');
      }
      const str = content === null || content === undefined ? '' : String(content);
      const writable = await fh.createWritable();
      try {
        await writable.write(str);
        await writable.close();
      } catch (err) {
        try { if (typeof writable.abort === 'function') await writable.abort(); } catch (_) { /* ignore */ }
        throw err;
      }
      return true;
    },
    async remove(path) {
      await ensurePermission(true);
      const parts = String(path || '').split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) return false;
      let dir = handle;
      try {
        for (const part of parts) dir = await dir.getDirectoryHandle(part);
        await dir.removeEntry(fileName);
        return true;
      } catch (err) {
        if (isNotFoundError(err)) return false;
        throw err;
      }
    },
    async writeAttachment(path, record) {
      await ensurePermission(true);
      const rec = normalizeAttachmentRecord(path, record);
      if (!rec) throw new Error('附件路径无效');
      const parts = rec.path.split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) throw new Error('附件文件名无效');
      let dir = handle;
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      const fh = await dir.getFileHandle(fileName, { create: true });
      if (typeof fh.createWritable !== 'function') {
        throw new Error('当前浏览器不支持写入本地文件夹（缺少 createWritable）');
      }
      const writable = await fh.createWritable();
      try {
        await writable.write(dataUrlToBytes(rec.dataUrl));
        await writable.close();
      } catch (err) {
        try { if (typeof writable.abort === 'function') await writable.abort(); } catch (_) { /* ignore */ }
        throw err;
      }
    },
    async readAttachment(path) {
      await ensurePermission(false);
      const normalized = normalizePath(path, { ensureExt: false });
      if (!normalized || normalized !== `${ATTACHMENT_DIR}/${baseOf(normalized)}`) return null;
      const parts = normalized.split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) return null;
      let dir = handle;
      try {
        for (const part of parts) dir = await dir.getDirectoryHandle(part);
        const fh = await dir.getFileHandle(fileName);
        const file = await fh.getFile();
        const mime = file.type || guessMimeFromName(fileName);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const updatedAt = normalizeISO(file.lastModified ? new Date(file.lastModified) : new Date()) || new Date().toISOString();
        return {
          path: normalized,
          name: attachmentDisplayName(normalized),
          mime,
          size: bytes.length,
          dataUrl: bytesToDataUrl(bytes, mime),
          updatedAt,
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },
  };
}

/* --------------------------------------------------------------------------
   默认单例的浏览器通知（惰性）
   -------------------------------------------------------------------------- */

let broadcastChannel = null;
let broadcastChannelStarted = false;
let tabId = '';

function ensureBroadcastChannel() {
  if (broadcastChannelStarted) return broadcastChannel;
  broadcastChannelStarted = true;
  if (typeof window === 'undefined' || typeof BroadcastChannel !== 'function') return null;
  try {
    tabId = makeId('tab');
    const channel = new BroadcastChannel(BC_NAME);
    channel.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type !== 'vault-change') return;
      if (msg.source && msg.source === tabId) return;
      try {
        const result = vault.refresh({ reason: 'external', broadcast: false });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (_) { /* ignore */ }
    };
    broadcastChannel = channel;
  } catch (_) {
    broadcastChannel = null;
  }
  return broadcastChannel;
}

function defaultVaultOnChange(payload) {
  const detail = { reason: payload && payload.reason ? payload.reason : 'change' };
  if (payload && payload.path) detail.path = payload.path;
  if (payload && payload.oldPath) detail.oldPath = payload.oldPath;
  if (payload && Array.isArray(payload.paths)) detail.paths = payload.paths;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(WINDOW_EVENT, { detail }));
    } catch (_) { /* ignore */ }
  }
  if (payload && payload.broadcast === false) return;
  const channel = ensureBroadcastChannel();
  if (channel) {
    try {
      channel.postMessage({ type: 'vault-change', reason: detail.reason, source: tabId });
    } catch (_) { /* ignore */ }
  }
}

/* --------------------------------------------------------------------------
   createVault(adapter, options)
   -------------------------------------------------------------------------- */

export function createVault(adapter, options = {}) {
  if (!adapter || typeof adapter.list !== 'function' || typeof adapter.write !== 'function'
    || typeof adapter.remove !== 'function' || typeof adapter.read !== 'function') {
    throw new TypeError('createVault 需要有效的适配器（list/read/write/remove）');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const listeners = new Set();
  if (typeof opts.onChange === 'function') listeners.add(opts.onChange);
  const idPrefix = text(opts.idPrefix);

  let activeAdapter = adapter;
  let files = new Map();
  let ready = false;
  let initPromise = null;
  let pendingFolderName = '';
  const attachmentCache = new Map();

  function nowDate() {
    let value;
    try {
      value = typeof opts.now === 'function' ? opts.now() : new Date();
    } catch (_) {
      value = new Date();
    }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? new Date() : value;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  function nowString() {
    return nowDate().toISOString();
  }

  function todayString() {
    return todayLocal(nowDate());
  }

  function nextId(prefix) {
    const base = makeId(prefix);
    return idPrefix ? `${idPrefix}-${base}` : base;
  }

  function emit(reason, extra = {}) {
    const detail = { reason, ...extra };
    for (const listener of [...listeners]) {
      try {
        listener(detail);
      } catch (_) { /* 监听器异常不影响 Vault 操作 */ }
    }
  }

  function cloneEntry(entry) {
    if (!entry) return null;
    return {
      path: entry.path,
      content: entry.content,
      updatedAt: entry.updatedAt,
      rev: entry.rev,
      data: cloneData(entry.data) || {},
    };
  }

  function applyRecords(records, prev = files, fallbackTime = nowString()) {
    const next = new Map();
    for (const raw of Array.isArray(records) ? records : []) {
      if (!raw) continue;
      const p = normalizePath(raw.path, { ensureExt: false });
      if (!p) continue;
      const content = raw.content === null || raw.content === undefined ? '' : String(raw.content);
      let updatedAt = normalizeISO(raw.updatedAt);
      if (!updatedAt) updatedAt = (prev.get(p) && prev.get(p).updatedAt) || fallbackTime;
      const data = safeParseMarkdown(content).data;
      next.set(p, { path: p, content, updatedAt, rev: hashContent(content), data });
    }
    return next;
  }

  async function loadFromAdapter() {
    const records = await activeAdapter.list();
    files = applyRecords(records, files, nowString());
    ready = true;
  }

  async function prepareAdapter() {
    if (!activeAdapter || activeAdapter.kind !== 'browser') return;
    if (typeof activeAdapter.init === 'function') {
      try { await activeAdapter.init(); } catch (_) { /* 回退由适配器内部处理 */ }
    }
    if (!supportsFolderPicker()) return;
    try {
      const handle = await idbGetHandle('folder');
      if (!handle) return;
      let permission = 'prompt';
      try {
        permission = typeof handle.queryPermission === 'function'
          ? await handle.queryPermission({ mode: 'readwrite' })
          : 'granted';
      } catch (_) {
        permission = 'prompt';
      }
      if (permission !== 'granted' && typeof handle.requestPermission === 'function') {
        try {
          permission = await handle.requestPermission({ mode: 'readwrite' });
        } catch (_) {
          permission = 'prompt';
        }
      }
      if (permission === 'granted') {
        const folderAdapter = createFolderAdapter(handle);
        try {
          // 先验证文件夹可读（文件夹可能已被移动/删除），失败则回退浏览器存储
          await folderAdapter.list();
          activeAdapter = folderAdapter;
          pendingFolderName = '';
        } catch (_) {
          pendingFolderName = text(handle.name) || '本地文件夹';
        }
      } else {
        // 需要用户手势重新授权：回退浏览器存储并保留提示状态
        pendingFolderName = text(handle.name) || '本地文件夹';
      }
    } catch (_) {
      /* 文件夹恢复失败 → 继续使用浏览器本地 Vault */
    }
  }

  async function init() {
    if (!initPromise) {
      const run = (async () => {
        await prepareAdapter();
        await loadFromAdapter();
        return getStorageInfo();
      })();
      initPromise = run.catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    await initPromise;
    return getStorageInfo();
  }

  async function ensureReady() {
    if (ready) return;
    if (!initPromise) {
      await init();
      return;
    }
    await initPromise;
    if (!ready) await loadFromAdapter();
  }

  async function writeEntry(path, content, updatedAtOverride) {
    const str = content === null || content === undefined ? '' : String(content);
    const updatedAt = normalizeISO(updatedAtOverride) || nowString();
    const rev = hashContent(str);
    const data = safeParseMarkdown(str).data;
    await activeAdapter.write(path, str, { updatedAt, rev });
    const entry = { path, content: str, updatedAt, rev, data };
    files.set(path, entry);
    return entry;
  }

  function getStorageInfo() {
    const supportsFolder = supportsFolderPicker();
    const kind = activeAdapter && activeAdapter.kind ? activeAdapter.kind : 'memory';
    if (kind === 'folder') {
      const info = typeof activeAdapter.storageInfo === 'function' ? activeAdapter.storageInfo() : {};
      return {
        kind: 'folder',
        label: activeAdapter.label || info.label || '本地文件夹 Vault',
        supportsFolder,
        folderName: activeAdapter.folderName || info.folderName || '',
      };
    }
    if (kind === 'browser') {
      const info = typeof activeAdapter.storageInfo === 'function' ? activeAdapter.storageInfo() : {};
      const out = {
        kind: info.kind || 'browser',
        label: info.label || activeAdapter.label || '浏览器本地 Vault',
        ...info,
      };
      out.supportsFolder = supportsFolder;
      if (pendingFolderName) out.pendingFolderName = pendingFolderName;
      return out;
    }
    return {
      kind: 'memory',
      label: (activeAdapter && activeAdapter.label) || '内存 Vault',
      supportsFolder: false,
    };
  }

  function onChange(handler) {
    if (typeof handler !== 'function') return () => {};
    listeners.add(handler);
    return () => { listeners.delete(handler); };
  }

  async function chooseFolder() {
    if (!supportsFolderPicker()) {
      const err = new Error('当前浏览器不支持本地文件夹 Vault（需要 File System Access API）');
      err.code = 'UNSUPPORTED';
      throw err;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'rm-vault', mode: 'readwrite' });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const cancelled = new Error('已取消选择文件夹');
        cancelled.code = 'CANCELLED';
        cancelled.cause = err;
        throw cancelled;
      }
      const failed = new Error(`无法打开文件夹：${(err && err.message) || err || '未知错误'}`);
      failed.code = 'PICK_FAILED';
      failed.cause = err;
      throw failed;
    }
    if (!handle) {
      const cancelled = new Error('已取消选择文件夹');
      cancelled.code = 'CANCELLED';
      throw cancelled;
    }
    const folderAdapter = createFolderAdapter(handle);
    try {
      await folderAdapter.ensurePermission(true);
    } catch (err) {
      const denied = new Error(`无法访问所选文件夹：${(err && err.message) || '权限被拒绝'}`);
      denied.code = 'PERMISSION_DENIED';
      denied.cause = err;
      throw denied;
    }
    let records;
    try {
      records = await folderAdapter.list();
    } catch (err) {
      const failed = new Error(`无法读取所选文件夹：${(err && err.message) || '未知错误'}`);
      failed.code = 'READ_FAILED';
      failed.cause = err;
      throw failed;
    }
    files = applyRecords(records, new Map(), nowString());
    attachmentCache.clear();
    activeAdapter = folderAdapter;
    ready = true;
    pendingFolderName = '';
    initPromise = Promise.resolve(getStorageInfo());
    try { await idbSetHandle('folder', handle); } catch (_) { /* 句柄持久化失败不阻塞当前会话 */ }
    emit('choose-folder', { broadcast: false });
    return getStorageInfo();
  }

  async function useBrowser() {
    const browserAdapter = createBrowserAdapter();
    try {
      if (typeof browserAdapter.init === 'function') await browserAdapter.init();
    } catch (_) { /* ignore */ }
    const records = await browserAdapter.list();
    files = applyRecords(records, new Map(), nowString());
    attachmentCache.clear();
    activeAdapter = browserAdapter;
    ready = true;
    pendingFolderName = '';
    initPromise = Promise.resolve(getStorageInfo());
    try { await idbDeleteHandle('folder'); } catch (_) { /* ignore */ }
    emit('use-browser', { broadcast: false });
    return getStorageInfo();
  }

  async function refresh(refreshOptions = {}) {
    const reason = typeof refreshOptions === 'string'
      ? (text(refreshOptions) || 'refresh')
      : (text(refreshOptions && refreshOptions.reason) || 'refresh');
    const broadcast = !!(refreshOptions && typeof refreshOptions === 'object' && refreshOptions.broadcast === true);
    const wasReady = ready;
    await ensureReady();
    if (wasReady) await loadFromAdapter();
    attachmentCache.clear();
    emit(reason, { broadcast });
    return listFiles();
  }

  function listFiles() {
    return [...files.values()]
      .map((entry) => cloneEntry(entry))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  function getFile(path) {
    const p = normalizePath(path);
    if (!p) return null;
    const entry = files.get(p);
    return entry ? cloneEntry(entry) : null;
  }

  function searchFiles(query) {
    const tokens = tokenizeQuery(query);
    if (!tokens.length) return [];
    const out = [];
    for (const entry of files.values()) {
      const hay = `${entry.path}\n${entry.content}`.toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) continue;
      out.push(cloneEntry(entry));
    }
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  }

  function conflictPathFor(originalPath, date) {
    const dir = dirOf(originalPath);
    const stem = stemOf(originalPath);
    const stamp = conflictStamp(date);
    const prefix = dir ? `${dir}/` : '';
    let candidate = `${prefix}${stem}.conflict-${stamp}.md`;
    let i = 2;
    while (files.has(candidate)) {
      candidate = `${prefix}${stem}.conflict-${stamp}-${i}.md`;
      i += 1;
    }
    return candidate;
  }

  async function writeConflictCopy(originalPath, newContent, existing) {
    const conflictPath = conflictPathFor(originalPath, nowDate());
    const parsed = safeParseMarkdown(newContent);
    const data = { ...parsed.data, conflictOf: originalPath };
    const conflictContent = stringifyMarkdown(data, parsed.body);
    const entry = await writeEntry(conflictPath, conflictContent);
    emit('conflict', { path: conflictPath, conflictOf: originalPath, broadcast: true });
    return {
      conflict: true,
      entry: cloneEntry(entry),
      savedPath: conflictPath,
      current: cloneEntry(existing),
      path: conflictPath,
    };
  }

  async function saveFile(path, content, saveOptions = {}) {
    await ensureReady();
    const targetPath = normalizePath(path);
    if (!targetPath) throw new Error('文件路径无效');
    const str = content === null || content === undefined ? '' : (typeof content === 'string' ? content : String(content));
    const existing = files.get(targetPath) || null;
    const baseRev = text(saveOptions && saveOptions.baseRev);
    if (baseRev && existing && existing.rev !== baseRev) {
      return writeConflictCopy(targetPath, str, existing);
    }
    const entry = await writeEntry(targetPath, str);
    emit(existing ? 'save' : 'create', { path: targetPath, broadcast: true });
    return { conflict: false, entry: cloneEntry(entry), path: targetPath };
  }

  async function createFile(input = {}) {
    await ensureReady();
    const o = input && typeof input === 'object' ? input : {};
    const hasPath = text(o.path) !== '';
    const rawPath = hasPath ? normalizePath(o.path) : '';
    const titleInput = text(o.title);
    let folder = normalizeFolder(o.folder, DEFAULT_FOLDER);
    let desired;
    if (rawPath) {
      desired = rawPath;
      folder = normalizeFolder(dirOf(desired) || o.folder || DEFAULT_FOLDER, DEFAULT_FOLDER);
    } else {
      desired = `${folder}/${safeName(titleInput || '未命名文档', 'untitled')}.md`;
    }
    const finalPath = uniquePathIn(files, desired);
    const initialContent = o.content === null || o.content === undefined ? '' : String(o.content);
    const trimmedStart = initialContent.replace(/^\uFEFF/, '').trimStart();
    const hasFrontmatter = trimmedStart.startsWith('---');
    const parsedExisting = hasFrontmatter ? safeParseMarkdown(initialContent) : { data: {}, body: '' };
    const now = nowString();
    const templateBody = buildDocTemplate(text(o.template) || 'blank', {
      title: titleInput || stemOf(finalPath),
      date: todayString(),
    });
    let body;
    if (hasFrontmatter) body = parsedExisting.body;
    else if (initialContent) body = initialContent;
    else body = templateBody;
    const explicitData = o.data && typeof o.data === 'object' && !Array.isArray(o.data) ? o.data : {};
    const merged = {
      type: 'doc',
      title: titleInput || text(parsedExisting.data.title) || text(explicitData.title) || stemOf(finalPath) || '未命名文档',
      folder,
      tags: [],
      status: 'draft',
      season: '',
      createdAt: now,
      updatedAt: now,
      ...parsedExisting.data,
      ...explicitData,
    };
    merged.type = text(merged.type) || 'doc';
    merged.title = text(merged.title) || stemOf(finalPath) || '未命名文档';
    merged.folder = normalizeFolder(merged.folder, folder);
    merged.tags = uniqueStrings(merged.tags);
    if (merged.type === 'doc') merged.status = normalizeDocStatus(merged.status);
    merged.season = text(merged.season);
    merged.createdAt = normalizeISO(merged.createdAt) || now;
    merged.updatedAt = normalizeISO(merged.updatedAt) || now;
    const content = stringifyMarkdown(merged, body);
    const entry = await writeEntry(finalPath, content);
    emit('create', { path: finalPath, broadcast: true });
    return {
      ...cloneData(merged),
      path: finalPath,
      data: cloneData(merged),
      body,
      content,
      rev: entry.rev,
      updatedAt: entry.updatedAt,
    };
  }

  async function deleteFile(path) {
    await ensureReady();
    const p = normalizePath(path);
    if (!p) return false;
    if (!files.has(p)) return false;
    await activeAdapter.remove(p);
    files.delete(p);
    emit('delete', { path: p, broadcast: true });
    return true;
  }

  async function renameFile(oldPath, newPath) {
    await ensureReady();
    const from = normalizePath(oldPath);
    const to = normalizePath(newPath);
    if (!from) throw new Error('源文件路径无效');
    if (!to) throw new Error('目标文件路径无效');
    const existing = files.get(from);
    if (!existing) throw new Error(`文件不存在：${from}`);
    if (from === to) {
      return { path: to, oldPath: from, entry: cloneEntry(existing), renamed: false };
    }
    const target = uniquePathIn(files, to);
    const ts = nowString();
    const entry = await writeEntry(target, existing.content, ts);
    await activeAdapter.remove(from);
    files.delete(from);
    emit('rename', { path: target, oldPath: from, broadcast: true });
    return { path: target, oldPath: from, entry: cloneEntry(entry), renamed: true };
  }

  async function importMarkdownFiles(inputFiles) {
    await ensureReady();
    const list = Array.isArray(inputFiles) ? inputFiles : [];
    const imported = [];
    const skipped = [];
    const ts = nowString();
    for (let i = 0; i < list.length; i += 1) {
      const raw = list[i];
      if (!raw || typeof raw !== 'object') {
        skipped.push(`#${i + 1}`);
        continue;
      }
      const rawName = text(raw.name);
      const rawBody = raw.text !== undefined ? raw.text : (raw.content !== undefined ? raw.content : '');
      const textContent = rawBody === null || rawBody === undefined ? '' : String(rawBody);
      if (!rawName && !text(textContent)) {
        skipped.push(rawName || `#${i + 1}`);
        continue;
      }
      const normalizedName = rawName.replace(/\\/g, '/');
      let baseName = baseOf(normalizedName).replace(/\.(md|markdown)$/i, '');
      baseName = text(baseName);
      const trimmedStart = textContent.replace(/^\uFEFF/, '').trimStart();
      const hasFrontmatter = trimmedStart.startsWith('---');
      const parsed = safeParseMarkdown(textContent);
      const existingData = hasFrontmatter && parsed.data && Object.keys(parsed.data).length ? { ...parsed.data } : {};
      const body = hasFrontmatter ? parsed.body : textContent;
      const headingMatch = rawText(body).match(/^\s*#\s+(.+?)\s*$/m);
      const headingTitle = headingMatch ? text(headingMatch[1].replace(/\s*#+\s*$/, '')) : '';
      const title = text(existingData.title) || headingTitle || baseName || '未命名文档';
      const nameSource = baseName || title;
      const desired = `${DEFAULT_FOLDER}/${safeName(nameSource, 'untitled')}.md`;
      const finalPath = uniquePathIn(files, desired);
      const docData = {
        ...existingData,
        type: 'doc',
        title,
        folder: DEFAULT_FOLDER,
        tags: uniqueStrings(existingData.tags),
        status: normalizeDocStatus(existingData.status),
        season: text(existingData.season),
        createdAt: normalizeISO(existingData.createdAt) || ts,
        updatedAt: normalizeISO(existingData.updatedAt) || ts,
      };
      if (text(existingData.updatedBy)) docData.updatedBy = text(existingData.updatedBy);
      const content = stringifyMarkdown(docData, body);
      await writeEntry(finalPath, content, ts);
      imported.push(finalPath);
    }
    if (imported.length) emit('import', { paths: imported, broadcast: true });
    return { imported, skipped };
  }

  async function exportAllFiles() {
    await ensureReady();
    return [...files.values()]
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((entry) => ({ path: entry.path, content: entry.content }));
  }

  function isStructuredEntry(path, data) {
    const type = text(data && data.type).toLowerCase();
    if (type === 'task' || type === 'member' || type === 'vehicle' || type === 'team') return true;
    if (path === VAULT_DIRS.team) return true;
    if (path.startsWith(VAULT_DIRS.members) || path.startsWith(VAULT_DIRS.vehicles) || path.startsWith(VAULT_DIRS.tasks)) return true;
    return false;
  }

  function listDocs(filter = {}) {
    const f = filter && typeof filter === 'object' ? filter : {};
    const folderFilter = text(f.folder) ? normalizeFolder(f.folder, DEFAULT_FOLDER) : '';
    const tagFilter = text(f.tag).toLowerCase();
    const statusFilter = text(f.status);
    const tokens = tokenizeQuery(f.query);
    const out = [];
    for (const entry of files.values()) {
      if (!/\.md$/i.test(entry.path)) continue;
      const parsed = safeParseMarkdown(entry.content);
      if (isStructuredEntry(entry.path, parsed.data)) continue;
      const data = normalizeDocData(parsed.data, entry.path);
      if (folderFilter && data.folder !== folderFilter) continue;
      if (tagFilter && !data.tags.some((tag) => tag.toLowerCase() === tagFilter)) continue;
      if (statusFilter && data.status !== statusFilter) continue;
      if (tokens.length) {
        const hay = `${data.title}\n${data.tags.join(' ')}\n${data.folder}\n${data.season}\n${parsed.body}`.toLowerCase();
        if (!tokens.every((tok) => hay.includes(tok))) continue;
      }
      const item = {
        path: entry.path,
        title: data.title,
        folder: data.folder,
        tags: data.tags,
        status: data.status,
        season: data.season,
        createdAt: data.createdAt,
        updatedAt: entry.updatedAt || data.updatedAt,
        updatedBy: data.updatedBy,
        excerpt: makeExcerpt(parsed.body),
      };
      if (data.conflictOf) {
        item.conflictOf = data.conflictOf;
        item.isConflict = true;
      }
      out.push(item);
    }
    out.sort((a, b) => {
      const ta = String(a.updatedAt || '');
      const tb = String(b.updatedAt || '');
      if (ta !== tb) return tb.localeCompare(ta);
      return a.path.localeCompare(b.path);
    });
    return out;
  }

  function getDoc(path) {
    const p = normalizePath(path);
    if (!p) return null;
    const entry = files.get(p);
    if (!entry) return null;
    const parsed = safeParseMarkdown(entry.content);
    const data = normalizeDocData(parsed.data, entry.path);
    return { path: entry.path, data, body: parsed.body, rev: entry.rev, updatedAt: entry.updatedAt };
  }

  async function saveAttachment(input = {}) {
    await ensureReady();
    const o = input && typeof input === 'object' ? input : {};
    const dataUrl = typeof o.dataUrl === 'string' ? o.dataUrl : '';
    const match = /^data:([^;,]*)(;base64)?,/i.exec(dataUrl);
    if (!match) throw new Error('附件数据无效');
    const rawName = text(o.name) || '附件';
    const mime = (text(o.mime) || match[1] || guessMimeFromName(rawName))
      .replace(/[^\w.+\-/]/g, '') || 'application/octet-stream';
    const fileName = safeAttachmentName(rawName);
    const rand = Math.random().toString(36).slice(2, 8);
    const desired = `${ATTACHMENT_DIR}/att-${Date.now().toString(36)}-${rand}-${fileName}`;
    const path = normalizePath(desired, { ensureExt: false });
    if (!path) throw new Error('附件路径无效');
    const record = {
      path,
      name: rawName,
      mime,
      size: Number(o.size) > 0 ? Math.floor(Number(o.size)) : dataUrlByteSize(dataUrl),
      dataUrl,
      updatedAt: nowString(),
    };
    if (!activeAdapter || typeof activeAdapter.writeAttachment !== 'function') {
      throw new Error('当前存储不支持附件');
    }
    await activeAdapter.writeAttachment(path, record);
    attachmentCache.set(path, record);
    return { ...record };
  }

  async function getAttachment(path) {
    await ensureReady();
    const p = normalizePath(path, { ensureExt: false });
    if (!p || p !== `${ATTACHMENT_DIR}/${baseOf(p)}`) return null;
    if (attachmentCache.has(p)) return { ...attachmentCache.get(p) };
    if (!activeAdapter || typeof activeAdapter.readAttachment !== 'function') return null;
    const rec = await activeAdapter.readAttachment(p);
    if (!rec) return null;
    const out = normalizeAttachmentRecord(p, rec);
    if (!out) return null;
    if (out.dataUrl) attachmentCache.set(p, out);
    return { ...out };
  }

  async function createDoc(input = {}) {
    await ensureReady();
    const o = input && typeof input === 'object' ? input : {};
    const title = text(o.title) || '未命名文档';
    const folder = normalizeFolder(o.folder, DEFAULT_FOLDER);
    const template = text(o.template) || 'blank';
    const ts = nowString();
    const customContent = o.content === null || o.content === undefined ? '' : String(o.content);
    const body = customContent.trim() !== ''
      ? customContent
      : buildDocTemplate(template, { title, date: todayString() });
    const data = {
      type: 'doc',
      title,
      folder,
      tags: uniqueStrings(o.tags),
      status: normalizeDocStatus(o.status),
      season: text(o.season),
      createdAt: ts,
      updatedAt: ts,
    };
    const desired = `${folder}/${safeName(title, 'untitled')}.md`;
    const finalPath = uniquePathIn(files, desired);
    const content = stringifyMarkdown(data, body);
    const entry = await writeEntry(finalPath, content, ts);
    emit('create', { path: finalPath, broadcast: true });
    return {
      ...cloneData(data),
      data: cloneData(data),
      path: finalPath,
      body,
      content,
      rev: entry.rev,
      updatedAt: entry.updatedAt,
    };
  }

  async function saveDoc(path, docPatch = {}, saveOptions = {}) {
    await ensureReady();
    const normalizedPath = normalizePath(path);
    if (!normalizedPath) throw new Error('文档路径无效');
    const input = docPatch && typeof docPatch === 'object' ? docPatch : {};
    const existingEntry = files.get(normalizedPath) || null;
    const existing = existingEntry ? getDoc(normalizedPath) : null;
    const existingData = existing ? existing.data : {};
    const ts = nowString();
    const dirNow = dirOf(normalizedPath);
    const dirFolder = normalizeFolder(dirNow, DEFAULT_FOLDER);
    const stem = stemOf(normalizedPath) || '未命名文档';
    const title = text(input.title) !== '' ? text(input.title) : (text(existingData.title) || stem || '未命名文档');
    const folder = text(input.folder) !== ''
      ? normalizeFolder(input.folder, existingData.folder || dirFolder)
      : (existingData.folder || dirFolder);
    const tags = input.tags !== undefined ? uniqueStrings(input.tags) : uniqueStrings(existingData.tags);
    const status = input.status !== undefined
      ? normalizeDocStatus(input.status)
      : normalizeDocStatus(existingData.status || 'draft');
    const season = input.season !== undefined ? text(input.season) : text(existingData.season);
    const body = input.body !== undefined ? rawText(input.body) : (existing ? existing.body : '');
    const createdAt = normalizeISO(existingData.createdAt) || ts;
    const nextData = {
      ...existingData,
      type: 'doc',
      title,
      folder,
      tags,
      status,
      season,
      createdAt,
      updatedAt: ts,
    };
    if (input.updatedBy !== undefined) nextData.updatedBy = text(input.updatedBy);
    else if (text(existingData.updatedBy)) nextData.updatedBy = text(existingData.updatedBy);
    else delete nextData.updatedBy;
    if (existingData.conflictOf) nextData.conflictOf = existingData.conflictOf;
    else delete nextData.conflictOf;

    const baseRev = text(saveOptions && saveOptions.baseRev);
    if (baseRev && existingEntry && existingEntry.rev !== baseRev) {
      // 冲突副本写入原目录，frontmatter folder 与实际位置保持一致
      const conflictData = { ...nextData, folder: dirFolder };
      if (existingData.conflictOf) conflictData.conflictOf = existingData.conflictOf;
      const conflictContent = stringifyMarkdown(conflictData, body);
      return writeConflictCopy(normalizedPath, conflictContent, existingEntry);
    }

    const content = stringifyMarkdown(nextData, body);
    let targetPath = normalizedPath;
    let moved = false;
    if (existingEntry && folder !== dirFolder) {
      const desired = `${folder}/${baseOf(normalizedPath)}`;
      targetPath = desired === normalizedPath ? normalizedPath : uniquePathIn(files, desired);
      moved = targetPath !== normalizedPath;
    }
    if (moved) {
      const entry = await writeEntry(targetPath, content, ts);
      try {
        await activeAdapter.remove(normalizedPath);
      } catch (err) {
        // 回滚新文件，避免出现重复
        try { await activeAdapter.remove(targetPath); } catch (_) { /* ignore */ }
        files.delete(targetPath);
        throw err;
      }
      files.delete(normalizedPath);
      emit('save', { path: targetPath, oldPath: normalizedPath, moved: true, broadcast: true });
      return { conflict: false, entry: cloneEntry(entry), path: targetPath, moved: true, oldPath: normalizedPath };
    }
    const entry = await writeEntry(targetPath, content, ts);
    emit(existingEntry ? 'save' : 'create', { path: targetPath, broadcast: true });
    return { conflict: false, entry: cloneEntry(entry), path: targetPath };
  }

  async function deleteDoc(path) {
    const p = normalizePath(path);
    if (!p) return false;
    return deleteFile(p);
  }

  function listTasks(filter = {}) {
    const f = filter && typeof filter === 'object' ? filter : {};
    const all = [];
    for (const entry of files.values()) {
      if (!/\.md$/i.test(entry.path)) continue;
      const type = text(entry.data && entry.data.type).toLowerCase();
      const isTaskFile = entry.path.startsWith(VAULT_DIRS.tasks) || type === 'task';
      if (!isTaskFile) continue;
      const task = parseTaskFile(entry.path, entry.content);
      if (!task.id) task.id = stemOf(entry.path);
      task.path = entry.path;
      task.rev = entry.rev;
      if (!task.updatedAt) task.updatedAt = entry.updatedAt;
      all.push(task);
    }
    let statusFilter = null;
    if (Array.isArray(f.status)) statusFilter = f.status.map((s) => text(s)).filter(Boolean);
    else if (text(f.status)) statusFilter = [text(f.status)];
    const includeDone = f.includeDone !== false;
    const granularity = text(f.granularity);
    const assignee = text(f.assignee);
    const vehicle = text(f.vehicle);
    const moduleId = text(f.module);
    const category = text(f.category);
    const priority = text(f.priority);
    const tag = text(f.tag).toLowerCase();
    const tokens = tokenizeQuery(f.query);
    const out = all.filter((task) => {
      if (statusFilter && statusFilter.length) {
        if (!statusFilter.includes(task.status)) return false;
      } else if (!includeDone && task.status === 'done') {
        return false;
      }
      if (granularity && task.granularity !== granularity) return false;
      if (assignee && !task.assignees.includes(assignee)) return false;
      if (vehicle && task.vehicle !== vehicle) return false;
      if (moduleId && task.module !== moduleId) return false;
      if (category && task.category !== category) return false;
      if (priority && task.priority !== priority) return false;
      if (tag && !task.tags.some((t) => t.toLowerCase() === tag)) return false;
      if (tokens.length) {
        const hay = `${task.title}\n${task.description}\n${task.tags.join(' ')}\n${task.category}\n${task.module}\n${task.vehicle}`.toLowerCase();
        if (!tokens.every((tok) => hay.includes(tok))) return false;
      }
      return true;
    });
    out.sort((a, b) => {
      const da = a.due || '9999-99-99';
      const db = b.due || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      const ta = String(a.updatedAt || '');
      const tb = String(b.updatedAt || '');
      if (ta !== tb) return tb.localeCompare(ta);
      return a.id.localeCompare(b.id);
    });
    return out;
  }

  function getTask(id) {
    const key = text(id);
    if (!key) return null;
    const tasks = listTasks({ includeDone: true });
    return tasks.find((task) => task.id === key) || null;
  }

  async function createTask(input = {}) {
    await ensureReady();
    const raw = input && typeof input === 'object' ? input : {};
    let id = text(raw.id) || nextId('task');
    let fileName = safeName(id, nextId('task'));
    let path = normalizePath(`${VAULT_DIRS.tasks}${fileName}.md`, { ensureExt: false });
    if (files.has(path)) {
      if (text(raw.id)) {
        // 显式 id 冲突：自动加后缀避免覆盖
        let i = 2;
        while (files.has(normalizePath(`${VAULT_DIRS.tasks}${safeName(id, 'task')}-${i}.md`, { ensureExt: false }))) i += 1;
        id = `${id}-${i}`;
        fileName = safeName(id, 'task');
        path = normalizePath(`${VAULT_DIRS.tasks}${fileName}.md`, { ensureExt: false });
      } else {
        id = nextId('task');
        fileName = safeName(id, 'task');
        path = normalizePath(`${VAULT_DIRS.tasks}${fileName}.md`, { ensureExt: false });
      }
    }
    const ts = nowString();
    const status = (text(raw.status).toLowerCase() === 'done' || raw.status === '已完成' || raw.status === true) ? 'done' : 'todo';
    const priorityRaw = text(raw.priority);
    // 默认 '中'；显式传空串（界面清空优先级）时保留 ''
    const priority = raw.priority === undefined || raw.priority === null
      ? '中'
      : (TASK_PRIORITIES.includes(priorityRaw) ? priorityRaw : '');
    const task = {
      id,
      title: text(raw.title) || '未命名任务',
      status,
      granularity: normalizeGranularity(raw.granularity),
      due: normalizeDateOnly(raw.due !== undefined ? raw.due : raw.dueDate),
      assignees: uniqueStrings(raw.assignees !== undefined ? raw.assignees : raw.assigneeIds !== undefined ? raw.assigneeIds : raw.ownerId ? [raw.ownerId] : []),
      vehicle: text(raw.vehicle !== undefined ? raw.vehicle : raw.vehicleId),
      module: text(raw.module !== undefined ? raw.module : raw.moduleId),
      category: text(raw.category !== undefined ? raw.category : raw.group),
      priority,
      tags: uniqueStrings(raw.tags),
      createdAt: normalizeISO(raw.createdAt) || ts,
      updatedAt: ts,
      completedAt: status === 'done' ? (normalizeISO(raw.completedAt) || ts) : '',
      completedBy: status === 'done' ? text(raw.completedBy) : '',
      description: raw.description !== null && raw.description !== undefined ? rawText(raw.description) : '',
    };
    const content = serializeTask(task);
    const entry = await writeEntry(path, content, ts);
    emit('create', { path, broadcast: true });
    return { ...task, path, rev: entry.rev, updatedAt: ts };
  }

  async function updateTask(id, patch = {}) {
    await ensureReady();
    const existing = getTask(id);
    if (!existing) throw new Error(`任务不存在：${text(id)}`);
    const raw = patch && typeof patch === 'object' ? patch : {};
    const oldStatus = existing.status;
    const newStatus = raw.status !== undefined
      ? ((text(raw.status).toLowerCase() === 'done' || raw.status === '已完成' || raw.status === true) ? 'done' : 'todo')
      : oldStatus;
    const ts = nowString();
    const merged = {
      id: existing.id,
      title: raw.title !== undefined ? (text(raw.title) || existing.title) : existing.title,
      status: newStatus,
      granularity: raw.granularity !== undefined ? normalizeGranularity(raw.granularity) : existing.granularity,
      due: raw.due !== undefined || raw.dueDate !== undefined ? normalizeDateOnly(raw.due !== undefined ? raw.due : raw.dueDate) : existing.due,
      assignees: raw.assignees !== undefined
        ? uniqueStrings(raw.assignees)
        : raw.assigneeIds !== undefined
          ? uniqueStrings(raw.assigneeIds)
          : raw.ownerId !== undefined
            ? uniqueStrings(raw.ownerId ? [raw.ownerId] : [])
            : existing.assignees,
      vehicle: raw.vehicle !== undefined || raw.vehicleId !== undefined ? text(raw.vehicle !== undefined ? raw.vehicle : raw.vehicleId) : existing.vehicle,
      module: raw.module !== undefined || raw.moduleId !== undefined ? text(raw.module !== undefined ? raw.module : raw.moduleId) : existing.module,
      category: raw.category !== undefined || raw.group !== undefined ? text(raw.category !== undefined ? raw.category : raw.group) : existing.category,
      priority: raw.priority !== undefined
        ? normalizePriority(raw.priority, { allowEmpty: true, fallback: '' })
        : existing.priority,
      tags: raw.tags !== undefined ? uniqueStrings(raw.tags) : existing.tags,
      createdAt: existing.createdAt || ts,
      updatedAt: ts,
      completedAt: existing.completedAt || '',
      completedBy: existing.completedBy || '',
      description: raw.description !== undefined ? rawText(raw.description) : existing.description,
    };
    if (newStatus === 'done') {
      if (oldStatus !== 'done') {
        merged.completedAt = normalizeISO(raw.completedAt) || ts;
        merged.completedBy = text(raw.completedBy !== undefined ? raw.completedBy : (raw.doneBy !== undefined ? raw.doneBy : existing.completedBy));
      } else {
        merged.completedAt = raw.completedAt !== undefined ? normalizeISO(raw.completedAt) || existing.completedAt || ts : (existing.completedAt || ts);
        merged.completedBy = raw.completedBy !== undefined
          ? text(raw.completedBy)
          : raw.doneBy !== undefined
            ? text(raw.doneBy)
            : (existing.completedBy || '');
      }
    } else {
      merged.completedAt = '';
      merged.completedBy = '';
    }
    merged.id = existing.id;
    merged.title = merged.title || existing.title || '未命名任务';
    const content = serializeTask(merged);
    const entry = await writeEntry(existing.path, content, ts);
    emit('save', { path: existing.path, broadcast: true });
    return { ...merged, path: existing.path, rev: entry.rev, updatedAt: ts };
  }

  async function toggleTask(id, doneBy = '') {
    await ensureReady();
    const existing = getTask(id);
    if (!existing) throw new Error(`任务不存在：${text(id)}`);
    if (existing.status === 'done') {
      return updateTask(id, { status: 'todo' });
    }
    return updateTask(id, { status: 'done', doneBy: text(doneBy), completedBy: text(doneBy) });
  }

  async function deleteTask(id) {
    await ensureReady();
    const existing = getTask(id);
    if (!existing) return false;
    return deleteFile(existing.path);
  }

  function getTeam() {
    const entry = files.get(VAULT_DIRS.team);
    if (!entry) {
      return { teamName: DEFAULT_TEAM_NAME, season: '', goal: '', motto: '' };
    }
    const parsed = parseTeamFile(entry.path, entry.content);
    return {
      teamName: parsed.teamName,
      season: parsed.season,
      goal: parsed.goal,
      motto: parsed.motto,
      updatedAt: parsed.updatedAt,
      updatedBy: parsed.updatedBy,
    };
  }

  async function saveTeam(patch = {}) {
    await ensureReady();
    const input = patch && typeof patch === 'object' ? patch : {};
    const current = getTeam();
    const ts = nowString();
    const merged = {
      teamName: input.teamName !== undefined ? (text(input.teamName) || DEFAULT_TEAM_NAME) : (text(current.teamName) || DEFAULT_TEAM_NAME),
      season: input.season !== undefined ? text(input.season) : text(current.season),
      goal: input.goal !== undefined ? text(input.goal) : text(current.goal),
      motto: input.motto !== undefined ? text(input.motto) : text(current.motto),
      updatedAt: ts,
      updatedBy: input.updatedBy !== undefined ? text(input.updatedBy) : text(current.updatedBy),
    };
    const content = serializeTeam(merged);
    const entry = await writeEntry(VAULT_DIRS.team, content, ts);
    emit('save', { path: VAULT_DIRS.team, broadcast: true });
    return {
      teamName: merged.teamName,
      season: merged.season,
      goal: merged.goal,
      motto: merged.motto,
      updatedAt: entry.updatedAt,
      updatedBy: merged.updatedBy,
    };
  }

  function listMembers() {
    const out = [];
    for (const entry of files.values()) {
      if (!/\.md$/i.test(entry.path)) continue;
      const type = text(entry.data && entry.data.type).toLowerCase();
      const isMemberFile = entry.path.startsWith(VAULT_DIRS.members) || type === 'member';
      if (!isMemberFile) continue;
      const member = parseMemberFile(entry.path, entry.content);
      member.path = entry.path;
      out.push(member);
    }
    out.sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
    return out;
  }

  async function saveMember(input = {}) {
    await ensureReady();
    const raw = input && typeof input === 'object' ? input : {};
    const id = text(raw.id) || nextId('mem');
    const fileName = safeName(id, nextId('mem'));
    const path = normalizePath(`${VAULT_DIRS.members}${fileName}.md`, { ensureExt: false });
    const existingEntry = files.get(path);
    let existing = null;
    if (existingEntry) {
      try { existing = parseMemberFile(path, existingEntry.content); } catch (_) { existing = null; }
    }
    const merged = { ...(existing || {}), ...raw, id };
    const member = {
      id,
      name: text(merged.name) || '未命名成员',
      role: text(merged.role),
      group: text(merged.group),
      order: toFiniteNumber(merged.order, existing ? existing.order : listMembers().length + 1),
    };
    const content = serializeMember(member);
    const entry = await writeEntry(path, content);
    emit('save', { path, broadcast: true });
    return { ...member, path, rev: entry.rev };
  }

  async function deleteMember(id) {
    await ensureReady();
    const key = text(id);
    if (!key) return false;
    let path = '';
    const found = listMembers().find((m) => m.id === key);
    if (found) path = found.path;
    if (!path) {
      const direct = normalizePath(`${VAULT_DIRS.members}${safeName(key, 'member')}.md`, { ensureExt: false });
      if (files.has(direct)) path = direct;
    }
    if (!path) return false;
    return deleteFile(path);
  }

  function listVehicles() {
    const out = [];
    for (const entry of files.values()) {
      if (!/\.md$/i.test(entry.path)) continue;
      const type = text(entry.data && entry.data.type).toLowerCase();
      const isVehicleFile = entry.path.startsWith(VAULT_DIRS.vehicles) || type === 'vehicle';
      if (!isVehicleFile) continue;
      const vehicle = parseVehicleFile(entry.path, entry.content);
      vehicle.path = entry.path;
      out.push(vehicle);
    }
    out.sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
    return out;
  }

  async function saveVehicle(input = {}) {
    await ensureReady();
    const raw = input && typeof input === 'object' ? input : {};
    const id = text(raw.id) || nextId('veh');
    const fileName = safeName(id, nextId('veh'));
    const path = normalizePath(`${VAULT_DIRS.vehicles}${fileName}.md`, { ensureExt: false });
    const existingEntry = files.get(path);
    let existing = null;
    if (existingEntry) {
      try { existing = parseVehicleFile(path, existingEntry.content); } catch (_) { existing = null; }
    }
    const merged = { ...(existing || {}), ...raw, id };
    let owners;
    if (raw.owners !== undefined) owners = uniqueStrings(raw.owners);
    else if (raw.ownerIds !== undefined) owners = uniqueStrings(raw.ownerIds);
    else if (raw.ownerId !== undefined) owners = uniqueStrings(raw.ownerId ? [raw.ownerId] : []);
    else owners = uniqueStrings(existing ? existing.owners : []);
    let modules;
    if (raw.modules !== undefined) modules = Array.isArray(raw.modules) ? raw.modules : (existing ? existing.modules : []);
    else modules = existing ? existing.modules : [];
    let progress;
    if (raw.progress !== undefined) {
      progress = raw.progress && typeof raw.progress === 'object' && !Array.isArray(raw.progress) ? raw.progress : null;
    } else {
      progress = existing ? existing.progress : null;
    }
    const maxOrder = listVehicles().reduce((max, v) => Math.max(max, toFiniteNumber(v.order, 0)), 0);
    const orderFallback = existing ? existing.order : maxOrder + 1;
    const vehicle = {
      id,
      name: text(merged.name) || '未命名车辆',
      code: text(merged.code),
      type: text(merged.type) || '自定义',
      status: text(merged.status),
      owners,
      modules,
      progress,
      order: raw.order !== undefined ? toFiniteNumber(raw.order, orderFallback) : orderFallback,
    };
    const content = serializeVehicle(vehicle);
    const entry = await writeEntry(path, content);
    emit('save', { path, broadcast: true });
    const saved = parseVehicleFile(path, entry.content);
    saved.path = path;
    saved.rev = entry.rev;
    saved.updatedAt = entry.updatedAt;
    return saved;
  }

  async function deleteVehicle(id) {
    await ensureReady();
    const key = text(id);
    if (!key) return false;
    let path = '';
    const found = listVehicles().find((v) => v.id === key);
    if (found) path = found.path;
    if (!path) {
      const direct = normalizePath(`${VAULT_DIRS.vehicles}${safeName(key, 'vehicle')}.md`, { ensureExt: false });
      if (files.has(direct)) path = direct;
    }
    if (!path) return false;
    return deleteFile(path);
  }

  function getDisplayData() {
    const team = getTeam();
    const members = listMembers();
    const tasks = listTasks({ includeDone: true });
    const vehicles = listVehicles().map((vehicle) => {
      const resolved = resolveVehicleProgress(vehicle, tasks);
      return { ...vehicle, modules: resolved.modules, overall: resolved.overall };
    });
    const stats = computeTaskStats(tasks, todayString());
    const docsCount = listDocs().length;
    let updatedAt = '';
    for (const entry of files.values()) {
      if (entry.updatedAt && entry.updatedAt > updatedAt) updatedAt = entry.updatedAt;
    }
    if (!updatedAt) updatedAt = nowString();
    return { team, members, vehicles, tasks, stats, docsCount, updatedAt };
  }

  /* ---------------------------- seedFromLegacy ---------------------------- */

  function legacyTeamOf(data) {
    const src = data && typeof data === 'object' ? data : {};
    const settings = src.settings;
    if (Array.isArray(settings)) {
      const hit = settings.find((item) => item && typeof item === 'object' && item.id === 'team');
      if (hit) return hit;
      const fallback = settings.find((item) => item && typeof item === 'object' && (item.teamName || item.season));
      if (fallback) return fallback;
    } else if (settings && typeof settings === 'object') {
      if (settings.team && typeof settings.team === 'object') return settings.team;
      return settings;
    }
    if (src.team && typeof src.team === 'object') return src.team;
    return {};
  }

  function vaultDefaultModules(type) {
    const t = text(type);
    if (t === '哨兵') {
      return [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }, { id: 'navigation', name: '导航' }];
    }
    if (t === '飞镖') {
      return [{ id: 'dart-frame', name: '镖架' }, { id: 'dart-body', name: '镖体' }];
    }
    return [{ id: 'chassis', name: '底盘' }, { id: 'gimbal', name: '云台' }];
  }

  function inferLegacyGranularity(due, todayStr) {
    if (!due) return 'season';
    const diff = dayDiff(todayStr, due);
    if (diff === null) return 'season';
    if (diff <= 1) return 'day';
    if (diff <= 7) return 'week';
    if (diff <= 30) return 'month';
    return 'season';
  }

  function mdCell(value) {
    const s = rawText(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
    return s || '—';
  }

  function buildArchiveBody({ title, team, vehicles, members, tasks, stats, todayStr }) {
    const memberMap = new Map(members.map((m) => [m.id, m]));
    const lines = [];
    lines.push(`# ${title}`, '');
    lines.push('## 团队信息', '');
    lines.push('| 项目 | 内容 |', '| --- | --- |');
    lines.push(`| 战队名称 | ${mdCell(team.teamName)} |`);
    lines.push(`| 赛季 | ${mdCell(team.season)} |`);
    lines.push(`| 目标 | ${mdCell(team.goal)} |`);
    lines.push(`| 口号 | ${mdCell(team.motto)} |`);
    lines.push(`| 更新时间 | ${mdCell(team.updatedAt || todayStr)} |`);
    lines.push('');
    lines.push('## 车辆', '');
    lines.push('| 车辆 | 编号 | 类型 | 状态 | 负责人 | 模块进度 | 整车进度 |', '| --- | --- | --- | --- | --- | --- | --- |');
    if (vehicles.length) {
      for (const vehicle of vehicles) {
        const resolved = resolveVehicleProgress(vehicle, tasks);
        const ownerNames = vehicle.owners.map((id) => (memberMap.get(id) && memberMap.get(id).name) || id).join('、');
        const moduleText = resolved.modules.map((mod) => `${mod.name} ${mod.progress}%`).join('；');
        lines.push(`| ${mdCell(vehicle.name)} | ${mdCell(vehicle.code)} | ${mdCell(vehicle.type)} | ${mdCell(vehicle.status)} | ${mdCell(ownerNames)} | ${mdCell(moduleText)} | ${resolved.overall}% |`);
      }
    } else {
      lines.push('| — | — | — | — | — | — | — |');
    }
    lines.push('');
    lines.push('## 成员', '');
    lines.push('| 姓名 | 角色 | 组别 | 负责车辆 |', '| --- | --- | --- | --- |');
    if (members.length) {
      for (const member of members) {
        const owned = vehicles.filter((v) => v.owners.includes(member.id)).map((v) => v.name).join('、');
        lines.push(`| ${mdCell(member.name)} | ${mdCell(member.role)} | ${mdCell(member.group)} | ${mdCell(owned)} |`);
      }
    } else {
      lines.push('| — | — | — | — |');
    }
    lines.push('');
    lines.push('## 任务统计', '');
    lines.push(`- 任务总数：${stats.total}，已完成：${stats.done}，未完成：${stats.todo}，逾期：${stats.overdue}，完成率：${stats.completionRate}%`);
    lines.push('');
    lines.push('| 颗粒度 | 总数 | 已完成 | 完成率 |', '| --- | --- | --- | --- |');
    const granularityLabels = { day: '每日', week: '每周', month: '每月', season: '赛季' };
    for (const key of TASK_GRANULARITIES) {
      const bucket = stats.byGranularity[key];
      const rate = bucket.total ? Math.round((bucket.done / bucket.total) * 100) : 0;
      lines.push(`| ${granularityLabels[key]} | ${bucket.total} | ${bucket.done} | ${rate}% |`);
    }
    lines.push('');
    lines.push('| 负责人 | 总数 | 已完成 | 完成率 |', '| --- | --- | --- | --- |');
    const memberIds = Object.keys(stats.byMember);
    if (memberIds.length) {
      for (const memberId of memberIds) {
        const bucket = stats.byMember[memberId];
        const name = (memberMap.get(memberId) && memberMap.get(memberId).name) || memberId;
        const rate = bucket.total ? Math.round((bucket.done / bucket.total) * 100) : 0;
        lines.push(`| ${mdCell(name)} | ${bucket.total} | ${bucket.done} | ${rate}% |`);
      }
    } else {
      lines.push('| — | 0 | 0 | 0% |');
    }
    lines.push('');
    lines.push('## 复盘', '');
    lines.push('- 做得好：', '- 待改进：', '- 下赛季行动项：');
    lines.push('');
    lines.push('## 附件清单', '');
    lines.push('- [ ] 设计图纸与三维模型', '- [ ] 代码仓库与部署说明', '- [ ] 采购、报销与赞助记录');
    return lines.join('\n');
  }

  async function seedFromLegacy(data = {}) {
    await ensureReady();
    const src = data && typeof data === 'object' ? data : {};
    const created = [];
    const skipped = [];
    const ts = nowString();
    const todayStr = todayString();
    const legacyTeam = legacyTeamOf(src);

    // 1) team.md
    if (files.has(VAULT_DIRS.team)) {
      skipped.push(VAULT_DIRS.team);
    } else {
      const team = {
        teamName: text(legacyTeam.teamName !== undefined ? legacyTeam.teamName : legacyTeam.name) || DEFAULT_TEAM_NAME,
        season: text(legacyTeam.season),
        goal: text(legacyTeam.goal),
        motto: text(legacyTeam.motto),
        updatedAt: normalizeISO(legacyTeam.updatedAt) || ts,
        updatedBy: text(legacyTeam.updatedBy) || 'legacy',
      };
      await writeEntry(VAULT_DIRS.team, serializeTeam(team), team.updatedAt);
      created.push(VAULT_DIRS.team);
    }

    // 2) members
    const legacyMembers = Array.isArray(src.members) ? src.members : [];
    for (let i = 0; i < legacyMembers.length; i += 1) {
      const raw = legacyMembers[i];
      if (!raw || typeof raw !== 'object') continue;
      const id = text(raw.id) || nextId('mem');
      const fileName = safeName(id, nextId('mem'));
      const path = normalizePath(`${VAULT_DIRS.members}${fileName}.md`, { ensureExt: false });
      if (files.has(path)) {
        skipped.push(path);
        continue;
      }
      const member = {
        id,
        name: text(raw.name) || id,
        role: text(raw.role),
        group: text(raw.group),
        order: toFiniteNumber(raw.order, i + 1),
      };
      await writeEntry(path, serializeMember(member), ts);
      created.push(path);
    }

    // 3) vehicles
    const legacyVehicles = Array.isArray(src.vehicles) ? src.vehicles : [];
    for (let i = 0; i < legacyVehicles.length; i += 1) {
      const raw = legacyVehicles[i];
      if (!raw || typeof raw !== 'object') continue;
      const id = text(raw.id) || nextId('veh');
      const fileName = safeName(id, nextId('veh'));
      const path = normalizePath(`${VAULT_DIRS.vehicles}${fileName}.md`, { ensureExt: false });
      if (files.has(path)) {
        skipped.push(path);
        continue;
      }
      const type = text(raw.type) || '自定义';
      const modules = Array.isArray(raw.modules) && raw.modules.length
        ? raw.modules.filter((m) => m && typeof m === 'object').map((m) => ({ ...m }))
        : vaultDefaultModules(type);
      const owners = uniqueStrings(
        raw.owners !== undefined ? raw.owners
          : raw.ownerIds !== undefined ? raw.ownerIds
            : raw.ownerId ? [raw.ownerId] : [],
      );
      const vehicle = {
        id,
        name: text(raw.name) || '未命名车辆',
        code: text(raw.code),
        type,
        status: text(raw.status),
        owners,
        modules,
        progress: raw.progress && typeof raw.progress === 'object' && !Array.isArray(raw.progress) ? raw.progress : null,
        order: toFiniteNumber(raw.order, i + 1),
      };
      await writeEntry(path, serializeVehicle(vehicle), ts);
      created.push(path);
    }

    // 4) tasks
    const legacyTasks = Array.isArray(src.tasks) ? src.tasks : [];
    for (let i = 0; i < legacyTasks.length; i += 1) {
      const raw = legacyTasks[i];
      if (!raw || typeof raw !== 'object') continue;
      const id = text(raw.id) || nextId('task');
      const fileName = safeName(id, nextId('task'));
      const path = normalizePath(`${VAULT_DIRS.tasks}${fileName}.md`, { ensureExt: false });
      if (files.has(path)) {
        skipped.push(path);
        continue;
      }
      const statusDone = text(raw.status) === '已完成' || text(raw.status).toLowerCase() === 'done' || raw.status === true;
      const due = normalizeDateOnly(raw.due !== undefined ? raw.due : raw.dueDate);
      let granularity = text(raw.granularity);
      if (!TASK_GRANULARITIES.includes(granularity)) {
        granularity = due ? inferLegacyGranularity(due, todayStr) : 'season';
      }
      const assignees = uniqueStrings(
        raw.assigneeIds !== undefined ? raw.assigneeIds
          : raw.assignees !== undefined ? raw.assignees
            : raw.ownerId ? [raw.ownerId] : [],
      );
      const priorityRaw = text(raw.priority);
      const createdAt = normalizeISO(raw.createdAt) || normalizeISO(raw.updatedAt) || ts;
      const updatedAt = normalizeISO(raw.updatedAt) || createdAt;
      const task = {
        id,
        title: text(raw.title) || '未命名任务',
        status: statusDone ? 'done' : 'todo',
        granularity,
        due,
        assignees,
        vehicle: text(raw.vehicle !== undefined ? raw.vehicle : raw.vehicleId),
        module: text(raw.module !== undefined ? raw.module : raw.moduleId),
        category: text(raw.category !== undefined ? raw.category : raw.group),
        priority: TASK_PRIORITIES.includes(priorityRaw) ? priorityRaw : '中',
        tags: uniqueStrings(raw.tags),
        createdAt,
        updatedAt,
        completedAt: statusDone ? (normalizeISO(raw.completedAt) || updatedAt || ts) : '',
        completedBy: statusDone ? (text(raw.completedBy) || text(raw.doneBy)) : '',
        description: raw.description !== null && raw.description !== undefined ? rawText(raw.description) : '',
      };
      await writeEntry(path, serializeTask(task), updatedAt);
      created.push(path);
    }

    // 5) 归档文档
    const currentTeam = getTeam();
    let seasonName = text(currentTeam.season) || text(legacyTeam.season) || '未命名赛季';
    // 约定路径：archive/<seasonName>-archive.md（保留赛季名中的空格与中文，仅做路径安全规范化）
    const archivePath = normalizePath(`${ARCHIVE_FOLDER}/${seasonName}-archive.md`, { ensureExt: false })
      || `${ARCHIVE_FOLDER}/season-archive.md`;
    if (files.has(archivePath)) {
      skipped.push(archivePath);
    } else {
      const archiveTitle = /赛季$/.test(seasonName) ? `${seasonName}归档` : `${seasonName} 赛季归档`;
      const vehiclesNow = listVehicles();
      const membersNow = listMembers();
      const tasksNow = listTasks({ includeDone: true });
      const stats = computeTaskStats(tasksNow, todayStr);
      const archiveData = {
        type: 'doc',
        title: archiveTitle,
        folder: ARCHIVE_FOLDER,
        tags: ['赛季归档'],
        status: 'archived',
        season: seasonName,
        createdAt: ts,
        updatedAt: ts,
        updatedBy: 'legacy',
      };
      const body = buildArchiveBody({
        title: archiveTitle,
        team: { ...currentTeam, updatedAt: currentTeam.updatedAt || ts },
        vehicles: vehiclesNow,
        members: membersNow,
        tasks: tasksNow,
        stats,
        todayStr,
      });
      const content = stringifyMarkdown(
        {
          type: 'doc',
          title: archiveTitle,
          folder: ARCHIVE_FOLDER,
          tags: ['赛季归档'],
          status: 'archived',
          season: seasonName,
          createdAt: ts,
          updatedAt: ts,
          updatedBy: 'legacy',
        },
        body,
      );
      await writeEntry(archivePath, content, ts);
      created.push(archivePath);
    }

    if (created.length) emit('seed', { paths: created, broadcast: true });
    return { created, skipped };
  }

  return {
    init,
    getStorageInfo,
    isFolderSupported: () => supportsFolderPicker(),
    chooseFolder,
    useBrowser,
    refresh,
    onChange,
    listFiles,
    getFile,
    searchFiles,
    saveFile,
    createFile,
    deleteFile,
    renameFile,
    importMarkdownFiles,
    exportAllFiles,
    listDocs,
    getDoc,
    createDoc,
    saveDoc,
    deleteDoc,
    saveAttachment,
    getAttachment,
    listTasks,
    getTask,
    createTask,
    updateTask,
    toggleTask,
    deleteTask,
    getTeam,
    saveTeam,
    listMembers,
    saveMember,
    deleteMember,
    listVehicles,
    saveVehicle,
    deleteVehicle,
    getDisplayData,
    seedFromLegacy,
  };
}

/* --------------------------------------------------------------------------
   默认单例与便捷导出
   -------------------------------------------------------------------------- */

const defaultVaultAdapter = createBrowserAdapter();

export const vault = createVault(defaultVaultAdapter, { onChange: defaultVaultOnChange });

let singletonInitPromise = null;

export async function initVault() {
  if (!singletonInitPromise) {
    ensureBroadcastChannel();
    singletonInitPromise = vault.init().catch((err) => {
      singletonInitPromise = null;
      throw err;
    });
  }
  await singletonInitPromise;
  return vault.getStorageInfo();
}

export function getStorageInfo() {
  return vault.getStorageInfo();
}

export function isFolderSupported() {
  return vault.isFolderSupported();
}

export async function chooseFolderVault() {
  return vault.chooseFolder();
}

export async function useBrowserVault() {
  return vault.useBrowser();
}

export async function refreshVault() {
  return vault.refresh();
}

export function onVaultChange(handler) {
  if (typeof handler !== 'function') return () => {};
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const listener = (event) => {
      let detail = event && typeof event === 'object' && 'detail' in event ? event.detail : undefined;
      if (!detail || typeof detail !== 'object') detail = { reason: '' };
      try {
        handler(detail);
      } catch (_) { /* ignore */ }
    };
    window.addEventListener(WINDOW_EVENT, listener);
    return () => {
      try { window.removeEventListener(WINDOW_EVENT, listener); } catch (_) { /* ignore */ }
    };
  }
  return vault.onChange(handler);
}

export function listFiles() {
  return vault.listFiles();
}

export function getFile(path) {
  return vault.getFile(path);
}

export function searchFiles(query) {
  return vault.searchFiles(query);
}

export async function saveFile(path, content, opts) {
  return vault.saveFile(path, content, opts);
}

export async function createFile(opts) {
  return vault.createFile(opts);
}

export async function deleteFile(path) {
  return vault.deleteFile(path);
}

export async function renameFile(oldPath, newPath) {
  return vault.renameFile(oldPath, newPath);
}

export async function importMarkdownFiles(files) {
  return vault.importMarkdownFiles(files);
}

export async function exportAllFiles() {
  return vault.exportAllFiles();
}

export function downloadText(filename, textContent, mime = 'text/markdown;charset=utf-8') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    if (typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
    const blob = new Blob([textContent === null || textContent === undefined ? '' : String(textContent)], { type: mime || 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || 'download.md';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    try { setTimeout(() => URL.revokeObjectURL(url), 1000); } catch (_) { /* ignore */ }
    return true;
  } catch (_) {
    return false;
  }
}

export function listDocs(filter = {}) {
  return vault.listDocs(filter);
}

export function getDoc(path) {
  return vault.getDoc(path);
}

export async function createDoc(opts) {
  return vault.createDoc(opts);
}

export async function saveDoc(path, doc, opts = {}) {
  return vault.saveDoc(path, doc, opts);
}

export async function deleteDoc(path) {
  return vault.deleteDoc(path);
}

export async function saveAttachment(input) {
  return vault.saveAttachment(input);
}

export async function getAttachment(path) {
  return vault.getAttachment(path);
}

export function listTasks(filter = {}) {
  return vault.listTasks(filter);
}

export function getTask(id) {
  return vault.getTask(id);
}

export async function createTask(input) {
  return vault.createTask(input);
}

export async function updateTask(id, patch) {
  return vault.updateTask(id, patch);
}

export async function toggleTask(id, doneBy = '') {
  return vault.toggleTask(id, doneBy);
}

export async function deleteTask(id) {
  return vault.deleteTask(id);
}

export function getTeam() {
  return vault.getTeam();
}

export async function saveTeam(patch) {
  return vault.saveTeam(patch);
}

export function listMembers() {
  return vault.listMembers();
}

export async function saveMember(member) {
  return vault.saveMember(member);
}

export async function deleteMember(id) {
  return vault.deleteMember(id);
}

export function listVehicles() {
  return vault.listVehicles();
}

export async function saveVehicle(vehicle) {
  return vault.saveVehicle(vehicle);
}

export async function deleteVehicle(id) {
  return vault.deleteVehicle(id);
}

export function getDisplayData() {
  return vault.getDisplayData();
}

export async function seedFromLegacy(data) {
  return vault.seedFromLegacy(data);
}
