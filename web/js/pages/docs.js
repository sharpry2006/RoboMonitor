/* 文档与归档 · 基于 Markdown 的规范化归档平台（所见即所得块编辑）
   文件即数据：所有文档以 Markdown（.md + YAML frontmatter）保存在浏览器或本地文件夹 Vault，
   正文由 rich-editor 块编辑器直接编辑渲染后的内容（底层仍读写 Markdown），
   支持模板新建、阅读 / 专注模式、导入 Markdown（含拖拽）、导出全部、轻量文件管理与冲突副本提示。 */
import { icon } from '../icons.js';
import {
  closeModal, confirmDialog, copyText, emptyHTML, openModal, pageHead, toast,
} from '../ui.js';
import { escapeHTML, fmtDate, todayISO } from '../utils.js';
import {
  excerptMarkdown, extractHeadings, markdownToPlainText, safeFileName, stringifyFrontmatter,
} from '../markdown.js';
import {
  chooseFolderVault, createDoc, deleteDoc, deleteFile, downloadText, exportAllFiles, getDoc, getStorageInfo,
  getAttachment, saveAttachment, importMarkdownFiles, initVault, isFolderSupported, listDocs, listFiles, onVaultChange,
  refreshVault, renameFile, saveDoc, seedFromLegacy, useBrowserVault,
} from '../vault.js';
import {
  BLOCK_META, BLOCK_TYPES, blocksToMarkdown, createRichEditor, inlineHtmlToMarkdown, inlineMarkdownToHtml,
  markdownToBlocks, mountRichEditor,
} from '../rich-editor.js';

/* --------------------------------------------------------------------------
   常量
   -------------------------------------------------------------------------- */

const OUTLINE_KEY = 'rm-docs-outline';
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MERGE_EXPORT_THRESHOLD = 15;
const EXPORT_INTERVAL_MS = 150;
const MAX_VISIBLE_TAGS = 12;
const AUTOSAVE_MS = 600;
const EDITOR_PLACEHOLDER = '输入正文，或按 / 插入标题、列表、待办、表格…';

const STATUS_MAP = {
  draft: { label: '草稿', tone: 'neutral' },
  final: { label: '定稿', tone: 'success' },
  archived: { label: '已归档', tone: 'violet' },
};
const STATUS_OPTIONS = [
  { value: 'draft', label: '草稿' },
  { value: 'final', label: '定稿' },
  { value: 'archived', label: '已归档' },
];
const FOLDER_SUGGESTIONS = ['docs', 'archive', 'meeting', 'retro', 'spec', 'season'];
const FOLDER_ORDER = ['archive', 'docs', 'meeting', 'retro', 'spec', 'season'];
const TEMPLATES = [
  { value: 'blank', label: '空白', desc: '从零开始书写，仅包含标题与基础结构。' },
  { value: 'meeting', label: '会议纪要', desc: '时间、参会人、议题、结论与待办事项。' },
  { value: 'season-archive', label: '赛季归档', desc: '赛季概览、车辆与成员、任务与财务、经验教训。' },
  { value: 'retro', label: '复盘', desc: '做得好、待改进、原因分析与下一步行动。' },
  { value: 'spec', label: '规范', desc: '目的、适用范围、流程步骤与检查清单。' },
  { value: 'tasklist', label: '任务清单', desc: '带勾选框的任务列表，适合跟踪备赛待办。' },
];

/* --------------------------------------------------------------------------
   纯工具
   -------------------------------------------------------------------------- */

function sleep(ms) {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}

function splitTags(input) {
  const source = Array.isArray(input) ? input : String(input ?? '').split(/[,，、;；]/);
  const out = [];
  for (const raw of source) {
    const tag = String(raw ?? '').trim().replace(/^#+/, '').trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 24);
}

function fileNameFromPath(path) {
  const clean = String(path || '').replace(/\\/g, '/');
  const base = clean.split('/').filter(Boolean).pop() || '';
  return base.replace(/\.(md|markdown|txt)$/i, '');
}

function folderFromPath(path) {
  const clean = String(path || '').replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  if (idx <= 0) return 'docs';
  const parts = clean.slice(0, idx).split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'docs';
}

function timeOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isConflictDoc(doc) {
  const path = String(doc?.path || '').toLowerCase();
  const title = String(doc?.title || '').toLowerCase();
  return Boolean(doc?.isConflict) || Boolean(doc?.conflictOf)
    || path.includes('.conflict') || title.includes('conflict') || title.includes('冲突副本');
}

function statusMeta(status) {
  return STATUS_MAP[status] || STATUS_MAP.draft;
}

function normalizeListEntry(item) {
  if (!item) return null;
  if (typeof item === 'string') {
    return {
      path: item,
      title: fileNameFromPath(item) || '未命名文档',
      folder: folderFromPath(item),
      tags: [],
      status: 'draft',
      season: '',
      updatedAt: '',
      updatedBy: '',
      excerpt: '',
      isConflict: false,
      conflictOf: '',
    };
  }
  if (typeof item !== 'object') return null;
  const path = String(item.path || item.file || '').trim();
  if (!path) return null;
  const rawFolder = String(item.folder || '').trim();
  const rawTitle = String(item.title ?? '').trim();
  return {
    path,
    title: rawTitle || fileNameFromPath(path) || '未命名文档',
    folder: rawFolder || folderFromPath(path),
    tags: Array.isArray(item.tags) ? splitTags(item.tags) : splitTags(String(item.tags || '')),
    status: STATUS_MAP[item.status] ? item.status : 'draft',
    season: String(item.season || ''),
    updatedAt: item.updatedAt || item.mtime || '',
    updatedBy: String(item.updatedBy || ''),
    excerpt: String(item.excerpt || ''),
    isConflict: Boolean(item.isConflict) || Boolean(item.conflictOf),
    conflictOf: String(item.conflictOf || ''),
  };
}

function normalizeDoc(raw, fallbackPath = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = src.data && typeof src.data === 'object' ? src.data : {};
  const path = String(src.path || fallbackPath || '').trim();
  const body = typeof src.body === 'string'
    ? src.body
    : (typeof src.content === 'string' ? src.content : '');
  return {
    path,
    data: {
      ...d,
      type: 'doc',
      title: String(d.title ?? '').trim() || fileNameFromPath(path) || '未命名文档',
      folder: String(d.folder || '').trim() || folderFromPath(path),
      tags: Array.isArray(d.tags) ? splitTags(d.tags) : splitTags(String(d.tags || '')),
      status: STATUS_MAP[d.status] ? d.status : 'draft',
      season: String(d.season || ''),
      createdAt: d.createdAt || '',
      updatedAt: d.updatedAt || src.updatedAt || '',
      updatedBy: d.updatedBy || '',
    },
    body,
    rev: src.rev ?? d.rev ?? null,
    updatedAt: src.updatedAt || d.updatedAt || '',
  };
}

function draftFromDoc(doc) {
  const d = doc?.data || {};
  return {
    title: String(d.title || ''),
    folder: String(d.folder || 'docs'),
    status: STATUS_MAP[d.status] ? d.status : 'draft',
    season: String(d.season || ''),
    tagsText: (Array.isArray(d.tags) ? d.tags : []).join(', '),
    body: String(doc?.body ?? ''),
  };
}

function snapshotFromDraft(draft) {
  return {
    title: String(draft?.title ?? ''),
    folder: String(draft?.folder ?? ''),
    status: STATUS_MAP[draft?.status] ? draft.status : 'draft',
    season: String(draft?.season ?? ''),
    tags: splitTags(draft?.tagsText),
    body: String(draft?.body ?? ''),
  };
}

function snapshotFromPayload(payload) {
  return {
    title: payload.title,
    folder: payload.folder,
    status: payload.status,
    season: payload.season,
    tags: [...payload.tags],
    body: payload.body,
  };
}

function storageButtonText(info) {
  if (info?.kind === 'folder') return `本地文件夹${info.folderName ? ` · ${info.folderName}` : ''}`;
  return '浏览器存储';
}

function storageIcon(info) {
  return info?.kind === 'folder' ? 'folder' : 'hardDrive';
}

function storageDisplayLabel(info) {
  const kind = info?.kind || 'browser';
  if (info?.label) return String(info.label);
  if (kind === 'folder') return '本地文件夹';
  if (kind === 'memory') return '内存存储（临时）';
  return '浏览器本地存储';
}

function skippedLabel(item) {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    return String(item.name || item.path || item.file || item.reason || '未命名文件');
  }
  return String(item ?? '未知项');
}

function firstPathOf(list) {
  const first = Array.isArray(list) ? list[0] : list;
  if (typeof first === 'string') return first;
  if (first && typeof first === 'object') return String(first.path || first.file || '');
  return '';
}

function describeFolderError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  if (code === 'CANCELLED' || error?.name === 'AbortError' || /abort|cancel|取消/i.test(message)) return '已取消选择文件夹';
  if (code === 'UNSUPPORTED' || /not supported|unsupported|不支持/i.test(message)) {
    return message || '当前浏览器不支持本地文件夹，请使用 Chrome / Edge 桌面版';
  }
  if (error?.name === 'NotAllowedError' || /permission|denied|权限|允许/i.test(message)) {
    return '没有获得文件夹读写权限，请重试并在浏览器提示中允许访问';
  }
  return message || '无法选择本地文件夹，请重试';
}

function looksBinary(text) {
  const sample = String(text || '').slice(0, 4096);
  if (!sample) return false;
  if (sample.includes('\u0000')) return true;
  let control = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code < 9 || (code > 13 && code < 32)) control += 1;
  }
  return control / sample.length > 0.05;
}

function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error || new Error('读取失败'));
      reader.readAsText(file);
    } catch (error) {
      reject(error);
    }
  });
}

function isNarrowViewport() {
  try { return window.matchMedia('(max-width: 980px)').matches; } catch (_) { return false; }
}

function readStoredBool(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    if (value === '1') return true;
    if (value === '0') return false;
  } catch (_) { /* 忽略存储不可用 */ }
  return fallback;
}

/* --------------------------------------------------------------------------
   纯逻辑：保存时钟 / 块类型映射 / 大纲归一化（无 DOM / 无 Vault 依赖）
   -------------------------------------------------------------------------- */

/* __DOCS_PURE_BEGIN__ */
function formatSavedClock(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function saveOptionsForDoc(doc) {
  const baseRev = doc && doc.rev !== undefined && doc.rev !== null ? doc.rev : null;
  return baseRev !== null ? { baseRev } : {};
}

const INLINE_MARKS = ['bold', 'italic', 'strike', 'code', 'link'];

const BLOCK_KINDS = [
  { kind: 'paragraph', label: '正文', aliases: ['paragraph', 'paragraph-block', 'p', 'text', 'body', 'normal', 'plain', '正文', '段落'] },
  { kind: 'h1', label: '标题 1', aliases: ['h1', 'heading1', 'heading-1', 'heading', 'title', 'title1', 'title-1', '标题1', '标题 1', '一级标题'] },
  { kind: 'h2', label: '标题 2', aliases: ['h2', 'heading2', 'heading-2', 'subtitle', 'title2', 'title-2', '标题2', '标题 2', '二级标题'] },
  { kind: 'h3', label: '标题 3', aliases: ['h3', 'heading3', 'heading-3', 'subheading', 'title3', 'title-3', '标题3', '标题 3', '三级标题'] },
  { kind: 'ul', label: '无序列表', aliases: ['ul', 'bullet', 'bulleted', 'bulleted-list', 'bullet-list', 'bulletlist', 'unordered-list', 'unorderedlist', 'list-ul', '无序列表', '项目符号列表'] },
  { kind: 'ol', label: '有序列表', aliases: ['ol', 'ordered', 'ordered-list', 'orderedlist', 'numbered', 'numbered-list', 'numberedlist', 'number-list', 'list-ol', '有序列表', '编号列表'] },
  { kind: 'todo', label: '待办事项', aliases: ['todo', 'task', 'task-list', 'tasklist', 'todo-list', 'todolist', 'checklist', 'check-list', 'todo-item', '待办', '待办事项', '任务清单', '任务列表'] },
  { kind: 'quote', label: '引用', aliases: ['quote', 'blockquote', 'block-quote', 'callout', '引用'] },
  { kind: 'code', label: '代码块', aliases: ['code', 'codeblock', 'code-block', 'pre', 'fenced-code', '代码块', '代码'] },
  { kind: 'table', label: '表格', aliases: ['table', 'grid', 'sheet', '表格'] },
  { kind: 'divider', label: '分割线', aliases: ['divider', 'hr', 'separator', 'line', 'horizontal-rule', 'horizontalrule', '分割线', '水平线'] },
];
const BLOCK_KIND_MAP = new Map(BLOCK_KINDS.map((item) => [item.kind, item]));
const BLOCK_TYPE_FALLBACK = {
  paragraph: 'paragraph', h1: 'h1', h2: 'h2', h3: 'h3', ul: 'ul', ol: 'ol',
  todo: 'todo', quote: 'quote', code: 'code', table: 'table', divider: 'divider',
};

function normalizeTypeToken(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function blockKindFromToken(value) {
  const token = normalizeTypeToken(value);
  if (!token) return '';
  const compact = token.replace(/-/g, '');
  for (const item of BLOCK_KINDS) {
    const aliases = [item.kind, ...item.aliases];
    for (const alias of aliases) {
      const norm = normalizeTypeToken(alias);
      if (token === norm || compact === norm.replace(/-/g, '')) return item.kind;
    }
  }
  return '';
}

function collectCoreBlockTypeCandidates() {
  const out = [];
  const add = (value) => {
    if (typeof value === 'string' && value.trim() && !out.includes(value.trim())) out.push(value.trim());
  };
  const addMeta = (meta) => {
    if (!meta) return;
    if (typeof meta === 'string') { add(meta); return; }
    if (typeof meta === 'object') {
      add(meta.type);
      add(meta.id);
      add(meta.value);
      add(meta.kind);
    }
  };
  const scan = (source) => {
    if (!source) return;
    if (Array.isArray(source)) { source.forEach(addMeta); return; }
    if (typeof Map !== 'undefined' && source instanceof Map) {
      for (const [key, value] of source.entries()) {
        addMeta(value);
        add(key);
      }
      return;
    }
    if (typeof source === 'object') {
      for (const [key, value] of Object.entries(source)) {
        addMeta(value);
        add(key);
      }
    }
  };
  scan(BLOCK_TYPES);
  scan(BLOCK_META);
  return out;
}

let coreBlockCandidatesCache = null;

function resolveBlockType(kind) {
  const k = blockKindFromToken(kind) || 'paragraph';
  if (!coreBlockCandidatesCache) coreBlockCandidatesCache = collectCoreBlockTypeCandidates();
  const item = BLOCK_KIND_MAP.get(k);
  const aliases = new Set();
  for (const alias of [k, ...(item?.aliases || [])]) {
    const norm = normalizeTypeToken(alias);
    aliases.add(norm);
    aliases.add(norm.replace(/-/g, ''));
  }
  for (const candidate of coreBlockCandidatesCache) {
    const token = normalizeTypeToken(candidate);
    if (aliases.has(token) || aliases.has(token.replace(/-/g, ''))) return candidate;
  }
  return BLOCK_TYPE_FALLBACK[k] || k;
}

function normalizeOutlineHeadings(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const level = Math.max(1, Math.min(6, Number(raw.level ?? raw.depth ?? 1) || 1));
    const text = String(raw.text ?? raw.title ?? raw.label ?? '').trim() || '未命名标题';
    const id = String(raw.id ?? raw.blockId ?? raw.anchor ?? raw.slug ?? '').trim();
    out.push({ level, text, id });
  }
  return out;
}

function emptyFormatState() {
  return { blockType: 'paragraph', bold: false, italic: false, strike: false, code: false, link: false };
}

function parseSelectionState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nested = src.state && typeof src.state === 'object' ? src.state : {};
  const containers = [src, src.marks, src.inline, src.activeMarks, src.formats, nested, nested.marks, nested.inline, nested.activeMarks, nested.formats]
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item));
  const lists = [src.marks, src.active, src.activeMarks, nested.marks, nested.active, nested.activeMarks]
    .filter((item) => Array.isArray(item));
  const markList = lists.length ? lists[0] : null;
  const rawBlock = src.blockType ?? src.blockKind ?? src.kind ?? src.type ?? src.block
    ?? nested.blockType ?? nested.type ?? nested.block ?? '';
  let token = '';
  if (typeof rawBlock === 'string') token = rawBlock;
  else if (rawBlock && typeof rawBlock === 'object') token = rawBlock.type ?? rawBlock.kind ?? rawBlock.id ?? rawBlock.name ?? '';
  const blockType = token ? blockKindFromToken(token) : '';
  const readMark = (...keys) => {
    for (const key of keys) {
      for (const source of containers) {
        if (!(key in source)) continue;
        const value = source[key];
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string' && value && (key === 'link' || key === 'href' || key === 'isLink')) return true;
      }
    }
    if (markList) {
      const wanted = keys.map((key) => normalizeTypeToken(key));
      if (markList.some((item) => wanted.includes(normalizeTypeToken(item)))) return true;
    }
    return undefined;
  };
  return {
    blockType,
    marks: {
      bold: readMark('bold', 'strong', 'b'),
      italic: readMark('italic', 'em', 'i'),
      strike: readMark('strike', 'strikethrough', 'del', 's'),
      code: readMark('code', 'inlineCode', 'inline-code', 'codeInline', 'inline_code'),
      link: readMark('link', 'a', 'href', 'isLink'),
    },
  };
}

function computeDocStats(body) {
  const raw = String(body ?? '');
  let plain = raw;
  try { plain = markdownToPlainText(raw); } catch (_) { /* 退回原文 */ }
  const chars = String(plain ?? '').replace(/\s+/g, '').length;
  const rawChars = raw.length;
  const lines = raw ? raw.split(/\r?\n/).length : 0;
  const minutes = chars > 0 ? Math.max(1, Math.ceil(chars / 350)) : 0;
  return { chars, rawChars, lines, minutes };
}

/* __DOCS_PURE_END__ */

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  /* ---------- 页面状态（闭包内） ---------- */
  const S = {
    allDocs: [],
    docs: [],
    current: null,
    draft: null,
    baseline: null,
    query: '',
    folder: 'all',
    tag: '',
    readOnly: false,
    editor: null,
    mountingEditor: false,
    editorError: '',
    formatState: emptyFormatState(),
    storage: null,
    loadError: '',
    saving: false,
    exporting: false,
    importing: false,
    refreshing: false,
    seeding: false,
    bootBusy: false,
    bodyCache: new Map(),
    suppressVault: 0,
    sideCollapsed: false,
    focusMode: false,
    outlineOpen: readStoredBool(OUTLINE_KEY, true),
    outlineHeadings: [],
    outlineSig: '',
    activeOutlineIdx: -1,
    propsOpen: false,
    saveState: 'idle',
    savedAt: 0,
    saveError: '',
  };

  let alive = true;
  let offVault = null;
  let pageModalOpen = false;
  let vaultTimer = 0;
  let searchTimer = 0;
  let autosaveTimer = 0;
  let formatTimer = 0;
  let outlineHitTimer = 0;
  let outlineSpyTimer = 0;
  let editorEpoch = 0;
  let editorTouched = false;
  let lastEditorFocusEl = null;
  let savePromise = null;
  let openEpoch = 0;
  let composing = false;
  let filterSeq = 0;
  let syncBusy = false;
  let sidebarCache = { folders: '', tags: '', foot: '' };
  const mediaUrls = new Map();
  const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
  const FILE_MAX_BYTES = 30 * 1024 * 1024;

  /* ---------- 小工具 ---------- */

  const isDirty = () => {
    if (!S.current || !S.draft || !S.baseline) return false;
    return JSON.stringify(snapshotFromDraft(S.draft)) !== JSON.stringify(S.baseline);
  };

  const suppressVault = (ms = 400) => {
    S.suppressVault = Math.max(S.suppressVault, Date.now() + ms);
  };

  async function safeStorageInfo() {
    try {
      const info = await getStorageInfo();
      if (info && typeof info === 'object') return info;
    } catch (_) { /* 回退 */ }
    let supports = false;
    try { supports = Boolean(isFolderSupported()); } catch (_) { /* 忽略 */ }
    return { kind: 'browser', label: '浏览器本地存储', supportsFolder: supports };
  }

  async function safeGetDoc(path) {
    try {
      const doc = await getDoc(path);
      return doc && typeof doc === 'object' ? doc : null;
    } catch (_) {
      return null;
    }
  }

  async function safeRefreshVault() {
    try { await refreshVault(); return true; } catch (_) { return false; }
  }

  function resolveMediaUrl(path) {
    return mediaUrls.get(String(path || '')) || '';
  }

  function extractAttachmentPaths(markdown) {
    const src = String(markdown || '');
    const out = new Set();
    const re = /attachments\/[^\s)"'<>\\)]+/g;
    let match;
    while ((match = re.exec(src))) out.add(match[0]);
    return [...out];
  }

  async function preloadMedia(markdown) {
    const paths = extractAttachmentPaths(markdown);
    for (const path of paths) {
      if (!path || mediaUrls.has(path)) continue;
      try {
        const rec = await getAttachment(path);
        if (rec && rec.dataUrl) mediaUrls.set(path, rec.dataUrl);
      } catch (_) { /* 缺失附件保留占位 */ }
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  function triggerMediaPicker(kind) {
    if (!S.current) { toast('请先打开一篇文档', 'info'); return; }
    if (S.readOnly) { toast('阅读模式下不能插入图片或文件', 'info'); return; }
    const input = root.querySelector(kind === 'file' ? '[data-docs-media-file]' : '[data-docs-media-image]');
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function uploadMediaFile(file, kind = 'file') {
    if (!file) return null;
    const imageType = /^image\/(png|jpe?g|gif|webp)$/i.test(file.type || '');
    const wantsImage = kind === 'image' || imageType;
    if (wantsImage && !imageType) {
      toast('仅支持 PNG / JPG / GIF / WebP 图片', 'warning');
      return null;
    }
    const limit = wantsImage ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
    if (Number(file.size) > limit) {
      toast(`${wantsImage ? '图片' : '文件'}超过 ${Math.round(limit / 1024 / 1024)} MB 限制`, 'warning');
      return null;
    }
    const dataUrl = await readFileAsDataUrl(file);
    const name = String(file.name || (wantsImage ? 'image.png' : '附件')).trim() || (wantsImage ? 'image.png' : '附件');
    const rec = await saveAttachment({ name, mime: file.type || '', size: file.size || 0, dataUrl });
    mediaUrls.set(rec.path, rec.dataUrl);
    return rec;
  }

  async function insertMediaFiles(files, kind = 'file', point = null) {
    if (!S.current) { toast('请先打开一篇文档', 'info'); return; }
    if (S.readOnly) { toast('阅读模式下不能插入图片或文件', 'info'); return; }
    if (!S.editor) { toast('编辑器尚未就绪', 'info'); return; }
    const list = Array.from(files || []);
    if (!list.length) return;
    let inserted = 0;
    let insertPoint = point;
    for (const file of list) {
      try {
        const imageByName = /\.(png|jpe?g|gif|webp)$/i.test(String(file?.name || ''));
        const wantsImage = kind === 'image' || (imageByName && /^image\//i.test(file?.type || ''));
        const rec = await uploadMediaFile(file, wantsImage ? 'image' : 'file');
        if (!rec) continue;
        const isImage = /^image\//i.test(rec.mime || '') || wantsImage;
        const ok = isImage
          ? callEditor('insertImage', { path: rec.path, url: rec.dataUrl, alt: rec.name, block: !insertPoint }, insertPoint)
          : callEditor('insertAttachment', { path: rec.path, url: rec.dataUrl, name: rec.name, size: rec.size, block: !insertPoint }, insertPoint);
        if (ok) {
          inserted += 1;
          editorTouched = true;
          insertPoint = null;
        }
      } catch (error) {
        toast(error?.message || '插入附件失败', 'error');
      }
    }
    if (inserted && alive) {
      refreshFormatStateSoon();
      window.setTimeout(() => {
        if (!alive || !S.current) return;
        syncDraftBodyFromEditor();
        updateStat();
      }, 200);
    }
  }

  function fallbackDocTitle() {
    const heading = (S.outlineHeadings || []).find((item) => item && String(item.text || '').trim());
    const bodyLine = String(S.draft?.body || '').split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !/^(#|>|`{3}|-{3}|\|)/.test(line));
    const raw = String((heading && heading.text) || bodyLine || '未命名文档')
      .replace(/^#+\s*/, '')
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return (raw || '未命名文档').slice(0, 80);
  }

  function ensureDraftTitle() {
    if (!S.current || !S.draft) return '';
    const current = String(S.draft.title || '').trim();
    if (current) return current;
    const fallback = fallbackDocTitle();
    S.draft.title = fallback;
    syncFieldValue('title', fallback);
    paintMetaRow();
    return fallback;
  }

  /* 无缝自动保存：切换文档 / 离开页面 / 切换存储前调用。
     等待进行中的保存、补存最新编辑，不弹「放弃未保存」确认框；
     保存失败或发生冲突时返回 { ok:false } 并保持当前文档。 */
  async function flushPendingSave() {
    if (!alive) return { ok: true };
    if (!S.current || !S.draft) return { ok: true };
    /* 未编辑且无待保存修改：不要用编辑器规范化结果（如末尾换行）触发无意义保存，避免更新时间/排序被意外改变 */
    if (!editorTouched && !S.saving && !isDirty()) return { ok: true };
    syncDraftBodyFromEditor();
    if (S.saving) await waitForSaving();
    if (!alive) return { ok: false, error: '页面已关闭' };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!alive) return { ok: false, error: '页面已关闭' };
      if (!S.current || !S.draft) return { ok: true };
      if (S.saving) await waitForSaving();
      if (!alive) return { ok: false, error: '页面已关闭' };
      syncDraftBodyFromEditor();
      if (!isDirty()) return { ok: true };
      window.clearTimeout(autosaveTimer);
      autosaveTimer = 0;
      ensureDraftTitle();
      const res = await saveCurrent({ auto: true, flush: true });
      if (!alive) return { ok: false, error: '页面已关闭' };
      if (!res || !res.ok) {
        if (res && res.conflict) return { ok: false, conflict: true };
        if (res && res.pending) continue;
        return { ok: false, error: (res && res.error) || S.saveError || '保存失败' };
      }
      syncDraftBodyFromEditor();
      if (!isDirty()) return { ok: true };
    }
    return { ok: false, error: S.saveError || '保存未完成，请重试' };
  }

  /* ---------- 列表与筛选 ---------- */

  function localMatch(doc, ql) {
    const haystack = [doc.title, doc.folder, doc.season, statusMeta(doc.status).label, ...(doc.tags || [])]
      .join(' ')
      .toLowerCase();
    if (haystack.includes(ql)) return true;
    const cached = S.bodyCache.get(doc.path);
    return Boolean(cached && String(cached).toLowerCase().includes(ql));
  }

  async function loadAllDocs(opts = {}) {
    try {
      const list = await listDocs();
      S.allDocs = (Array.isArray(list) ? list : []).map(normalizeListEntry).filter(Boolean);
      S.loadError = '';
    } catch (error) {
      S.loadError = error?.message || '加载文档列表失败';
      S.allDocs = [];
    }
    await applyFilter(opts);
  }

  async function applyFilter(opts = {}) {
    const seq = (filterSeq += 1);
    const query = S.query.trim();
    const ql = query.toLowerCase();
    let matched = S.allDocs;
    if (query) {
      const local = S.allDocs.filter((doc) => localMatch(doc, ql));
      let remote = [];
      try {
        const res = await listDocs({ query });
        if (Array.isArray(res)) remote = res.map(normalizeListEntry).filter(Boolean);
      } catch (_) { /* 后端不支持 query 时退回前端过滤 */ }
      if (seq !== filterSeq) return;
      const map = new Map();
      for (const doc of [...remote, ...local]) {
        if (doc && doc.path) map.set(doc.path, doc);
      }
      matched = [...map.values()].sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
    }
    if (S.folder !== 'all' && !S.allDocs.some((doc) => doc.folder === S.folder)) S.folder = 'all';
    if (S.tag && !S.allDocs.some((doc) => (doc.tags || []).includes(S.tag))) S.tag = '';
    S.docs = matched.filter((doc) => (
      (S.folder === 'all' || doc.folder === S.folder)
      && (!S.tag || (doc.tags || []).includes(S.tag))
    ));
    paintSidebar({ patchList: Boolean(opts.patchList) });
  }

  function scheduleSearch() {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      if (alive) void applyFilter();
    }, 160);
  }

  function clearFilters() {
    S.query = '';
    S.folder = 'all';
    S.tag = '';
    const input = root.querySelector('[data-docs-search]');
    if (input) input.value = '';
    void applyFilter();
  }

  /* ---------- HTML 片段：页头 / 空状态 / 侧栏 ---------- */

  function headHTML() {
    const actions = `
      <button type="button" class="btn primary" data-docs-action="new">${icon('plus', 15)}新建文档</button>
      <button type="button" class="btn" data-docs-action="import">${icon('upload', 15)}导入 Markdown</button>
      <button type="button" class="btn" data-docs-action="export-all" data-docs-export-btn>${icon('download', 15)}<span>导出全部</span></button>
      <button type="button" class="btn docs-storage-btn" data-docs-action="storage" title="存储方式与去中心化说明">${icon(storageIcon(S.storage), 15)}<span>${escapeHTML(storageButtonText(S.storage))}</span></button>`;
    return pageHead({
      eyebrow: 'ARCHIVE · MARKDOWN',
      title: '文档与归档',
      subtitle: '文件即数据：正文以所见即所得块编辑器直接编辑，底层仍保存为标准 Markdown（.md + frontmatter）在本机浏览器或你选择的本地文件夹（可放 OneDrive / Git / Syncthing 同步）；支持导入 Markdown、规范化模板与冲突副本。',
      actions,
    });
  }

  function emptyStateHTML() {
    return `<div class="docs-empty-wrap">
      <div class="docs-empty-card card">
        <div class="docs-empty-glyph">${icon('file', 26)}</div>
        <div class="docs-empty-title">还没有文档，开始建立你的 Markdown 归档</div>
        <p class="docs-empty-text">所有文档都以标准 Markdown（<code>.md</code>）保存，并附带 YAML frontmatter 元数据（标题、文件夹、标签、状态、赛季）。文件即数据：不依赖服务器，可随时导出、迁移，或放进本地文件夹用 OneDrive / Git / Syncthing 同步。</p>
        <div class="docs-empty-actions">
          <button type="button" class="btn primary" data-docs-action="new">${icon('plus', 15)}新建文档</button>
          <button type="button" class="btn" data-docs-action="import">${icon('upload', 15)}导入 Markdown</button>
          <button type="button" class="btn" data-docs-action="seed">${icon('sparkles', 15)}从现有平台数据生成归档</button>
        </div>
        <div class="docs-empty-feats">
          <div class="docs-empty-feat">${icon('file', 16)}<b>标准 .md</b><span>纯文本、可读、可版本管理</span></div>
          <div class="docs-empty-feat">${icon('layers', 16)}<b>规范化模板</b><span>会议纪要 / 赛季归档 / 复盘 / 规范 / 任务清单</span></div>
          <div class="docs-empty-feat">${icon('gitBranch', 16)}<b>去中心化 Vault</b><span>本地文件夹同步，冲突自动另存副本</span></div>
        </div>
        <div class="docs-empty-note">${icon('info', 13)}<span>文档会保存为 <code>.md</code> 文件：默认存放在本机浏览器，也可切换到本地文件夹（真实文件）。</span></div>
      </div>
    </div>`;
  }

  function layoutHTML() {
    return `<div class="docs-layout${S.focusMode ? ' is-focus' : ''}${S.sideCollapsed ? ' is-side-collapsed' : ''}">
      <aside class="docs-sidebar card${S.sideCollapsed ? ' is-collapsed' : ''}" aria-label="文档列表">
        <button type="button" class="docs-side-toggle" data-docs-action="toggle-side" aria-expanded="${S.sideCollapsed ? 'false' : 'true'}" title="${S.sideCollapsed ? '展开文档列表' : '折叠文档列表'}">
          ${icon('list', 14)}<span>文档列表</span><span class="docs-side-toggle-count" data-docs-count>0</span>${icon('chevronDown', 14)}
        </button>
        <div class="docs-side-body">
          <div class="docs-side-head">
            <div class="search-field docs-search">
              ${icon('search', 14)}
              <input class="input" type="search" data-docs-search placeholder="搜索标题 / 正文 / 标签 / 文件夹" value="${escapeHTML(S.query)}" aria-label="搜索文档" autocomplete="off" spellcheck="false">
            </div>
            <button type="button" class="icon-btn" data-docs-action="other-files" title="其他文件管理（非文档文件）" aria-label="其他文件管理">${icon('folder', 16)}</button>
            <button type="button" class="icon-btn" data-docs-action="refresh" title="刷新文件列表" aria-label="刷新文件列表">${icon('refresh', 16)}</button>
          </div>
          <div class="docs-filters">
            <div class="docs-chips" data-docs-folders role="group" aria-label="按文件夹筛选"></div>
            <div class="docs-chips docs-tag-chips" data-docs-tags role="group" aria-label="按标签筛选" hidden></div>
          </div>
          <div class="docs-list" data-docs-list role="listbox" aria-label="文档"></div>
          <div class="docs-side-foot" data-docs-side-foot></div>
        </div>
      </aside>
      <section class="docs-workspace card" data-docs-workspace aria-label="文档工作区"></section>
    </div>`;
  }

  function promptHTML() {
    return emptyHTML({
      iconName: 'file',
      title: '选择一篇文档开始阅读或编辑',
      text: '从左侧列表选择文档，或新建文档 / 导入 Markdown。直接编辑渲染后的正文（标题、列表、待办、表格等），修改会自动保存，也可按 Ctrl+S 立即写入；外部修改会以冲突副本保护，不会覆盖你的内容。',
      action: `<div class="docs-prompt-actions"><button type="button" class="btn primary" data-docs-action="new">${icon('plus', 15)}新建文档</button><button type="button" class="btn" data-docs-action="import">${icon('upload', 15)}导入 Markdown</button></div>`,
    });
  }

  function folderChipHTML(value, label, count, active) {
    return `<button type="button" class="docs-chip${active ? ' active' : ''}" data-docs-folder="${escapeHTML(value)}" aria-pressed="${active}">${escapeHTML(label)}<span class="docs-chip-count">${Number(count) || 0}</span></button>`;
  }

  function docExcerptFor(doc) {
    let excerpt = doc.excerpt ? markdownToPlainText(doc.excerpt) : '';
    if (!excerpt) {
      const cached = S.bodyCache.get(doc.path);
      if (cached) {
        try { excerpt = excerptMarkdown(String(cached), 80) || ''; } catch (_) { excerpt = ''; }
      }
    }
    return excerpt ? String(excerpt).replace(/\s+/g, ' ').trim() : '';
  }

  function docItemSig(doc) {
    const selected = S.current?.path === doc.path;
    return JSON.stringify([
      doc.path || '', doc.title || '', doc.folder || '', doc.status || '',
      (doc.tags || []).join(','), doc.updatedAt || '',
      isConflictDoc(doc) ? '1' : '0', selected ? '1' : '0', docExcerptFor(doc),
    ]);
  }

  function docItemHTML(doc) {
    const conflict = isConflictDoc(doc);
    const selected = S.current?.path === doc.path;
    const meta = statusMeta(doc.status);
    const tags = (doc.tags || []).slice(0, 2).map((tag) => `<span class="docs-tag">#${escapeHTML(tag)}</span>`).join('');
    const more = (doc.tags || []).length > 2 ? `<span class="docs-tag docs-tag-more">+${doc.tags.length - 2}</span>` : '';
    const excerpt = docExcerptFor(doc);
    const sig = docItemSig(doc);
    return `<button type="button" class="docs-item${selected ? ' active' : ''}${conflict ? ' is-conflict' : ''}" role="option" aria-selected="${selected}" data-docs-open="${escapeHTML(doc.path)}" data-docs-sig="${escapeHTML(sig)}" title="${escapeHTML(doc.path)}">
      <span class="docs-item-top">
        <span class="docs-item-title">${escapeHTML(doc.title || '未命名文档')}</span>
        ${conflict ? badgeConflictHTML() : ''}
      </span>
      <span class="docs-item-meta">
        <span class="docs-item-folder">${icon('folder', 10)}${escapeHTML(doc.folder || 'docs')}</span>
        <span class="docs-item-status ${escapeHTML(meta.tone)}">${escapeHTML(meta.label)}</span>
        ${tags}${more}
        <span class="docs-item-date">${icon('clock', 10)}${escapeHTML(fmtDate(doc.updatedAt, { empty: '—' }))}</span>
      </span>
      ${excerpt ? `<span class="docs-item-excerpt">${escapeHTML(excerpt)}</span>` : ''}
    </button>`;
  }

  function badgeConflictHTML() {
    return `<span class="badge warning docs-item-flag">${icon('alert', 11)}冲突副本</span>`;
  }

  function patchSidebarList(listEl) {
    if (!listEl) return false;
    const nodes = new Map();
    listEl.querySelectorAll('[data-docs-open]').forEach((el) => nodes.set(el.dataset.docsOpen || '', el));
    if (nodes.size !== S.docs.length) return false;
    for (const doc of S.docs) if (!nodes.has(doc.path)) return false;
    const ordered = [];
    for (const doc of S.docs) {
      let node = nodes.get(doc.path);
      if (!node) return false;
      if (node.dataset.docsSig !== docItemSig(doc)) {
        const holder = document.createElement('div');
        holder.innerHTML = docItemHTML(doc).trim();
        const fresh = holder.firstElementChild;
        if (!fresh) return false;
        if (node.parentNode === listEl) listEl.replaceChild(fresh, node);
        node = fresh;
        nodes.set(doc.path, node);
      }
      ordered.push(node);
    }
    const current = Array.from(listEl.children);
    const sameOrder = current.length === ordered.length && current.every((el, idx) => el === ordered[idx]);
    if (!sameOrder) for (const node of ordered) listEl.appendChild(node);
    return true;
  }

  function paintSidebar(opts = {}) {
    if (!alive) return;
    const foldersEl = root.querySelector('[data-docs-folders]');
    if (!foldersEl) return;

    /* 文件夹 chips：全部 + 实际出现过的 folder */
    const counts = new Map();
    for (const doc of S.allDocs) counts.set(doc.folder, (counts.get(doc.folder) || 0) + 1);
    const folders = [...counts.keys()].sort((a, b) => {
      const ia = FOLDER_ORDER.indexOf(a);
      const ib = FOLDER_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'zh-CN');
    });
    const foldersHTML = [
      folderChipHTML('all', '全部', S.allDocs.length, S.folder === 'all'),
      ...folders.map((folder) => folderChipHTML(folder, folder, counts.get(folder) || 0, S.folder === folder)),
    ].join('');
    if (sidebarCache.folders !== foldersHTML) {
      sidebarCache.folders = foldersHTML;
      foldersEl.innerHTML = foldersHTML;
    }

    /* 标签 chips（可选筛选） */
    const tagsEl = root.querySelector('[data-docs-tags]');
    if (tagsEl) {
      const tagCounts = new Map();
      for (const doc of S.allDocs) {
        for (const tag of doc.tags || []) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      }
      const allTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
        .map(([tag]) => tag);
      const visible = allTags.slice(0, MAX_VISIBLE_TAGS);
      if (S.tag && !visible.includes(S.tag)) visible.push(S.tag);
      const tagsHTML = visible.length
        ? `<span class="docs-chips-label">标签</span>${visible.map((tag) => `<button type="button" class="docs-chip docs-chip-tag${S.tag === tag ? ' active' : ''}" data-docs-tag="${escapeHTML(tag)}" aria-pressed="${S.tag === tag}">#${escapeHTML(tag)}</button>`).join('')}`
        : '';
      if (sidebarCache.tags !== tagsHTML) {
        sidebarCache.tags = tagsHTML;
        tagsEl.innerHTML = tagsHTML;
      }
      if (tagsEl.hidden !== !visible.length) tagsEl.hidden = !visible.length;
    }

    /* 文档列表 */
    const listEl = root.querySelector('[data-docs-list]');
    if (listEl) {
      const scrollTop = listEl.scrollTop;
      if (!S.docs.length) {
        const hasAny = S.allDocs.length > 0;
        const emptySig = JSON.stringify([hasAny, S.query.trim()]);
        if (listEl.dataset.docsMode !== 'empty' || listEl.dataset.docsRender !== emptySig) {
          listEl.innerHTML = emptyHTML({
            iconName: hasAny ? 'search' : 'file',
            title: hasAny ? '没有匹配的文档' : '暂无文档',
            text: hasAny
              ? (S.query.trim() ? `没有找到与「${S.query.trim()}」匹配的文档` : '当前筛选条件下没有文档，试试切换文件夹或标签。')
              : '点击右上角「新建文档」或「导入 Markdown」开始归档。',
            action: hasAny
              ? `<button type="button" class="btn subtle sm" data-docs-action="clear-filter">${icon('filter', 13)}清除筛选</button>`
              : '',
          });
          listEl.dataset.docsMode = 'empty';
          listEl.dataset.docsRender = emptySig;
        }
      } else if (listEl.dataset.docsMode === 'list' && patchSidebarList(listEl)) {
        /* 文档集合未变：只更新变化的列表项与顺序，不整表重绘（保存 / 同步 / 刷新均不闪烁） */
      } else {
        listEl.innerHTML = S.docs.map(docItemHTML).join('');
        listEl.dataset.docsMode = 'list';
        delete listEl.dataset.docsRender;
      }
      listEl.scrollTop = scrollTop;
    }

    const countEl = root.querySelector('[data-docs-count]');
    if (countEl && countEl.textContent !== String(S.docs.length)) countEl.textContent = String(S.docs.length);

    const sideEl = root.querySelector('.docs-sidebar');
    if (sideEl) sideEl.classList.toggle('is-collapsed', S.sideCollapsed);
    const layoutEl = root.querySelector('.docs-layout');
    if (layoutEl) layoutEl.classList.toggle('is-side-collapsed', S.sideCollapsed);
    const toggleBtn = root.querySelector('[data-docs-action="toggle-side"]');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!S.sideCollapsed));
      toggleBtn.title = S.sideCollapsed ? '展开文档列表' : '折叠文档列表';
    }

    const footEl = root.querySelector('[data-docs-side-foot]');
    if (footEl) {
      const total = S.allDocs.length;
      const shown = S.docs.length;
      const countText = total
        ? (shown === total ? `共 ${total} 篇` : `匹配 ${shown} / ${total} 篇`)
        : '暂无文档';
      const footHTML = `<span class="docs-side-count">${escapeHTML(countText)}</span><span class="docs-side-storage" title="${escapeHTML(storageDisplayLabel(S.storage))}">${icon(storageIcon(S.storage), 12)}${escapeHTML(storageButtonText(S.storage))}</span>`;
      if (sidebarCache.foot !== footHTML) {
        sidebarCache.foot = footHTML;
        footEl.innerHTML = footHTML;
      }
    }
  }

  /* ---------- HTML 片段：工作区 ---------- */

  function updatedText(doc) {
    const parts = [];
    if (doc?.updatedAt) parts.push(`更新于 ${fmtDate(doc.updatedAt)}`);
    if (doc?.data?.updatedBy) parts.push(`by ${doc.data.updatedBy}`);
    return parts.join(' · ') || '尚未保存过';
  }

  function editorHTML() {
    const doc = S.current;
    const draft = S.draft;
    const disabledAttr = S.readOnly ? ' disabled' : '';
    const readOnlyAttr = S.readOnly ? ' readonly' : '';
    const statusOptions = STATUS_OPTIONS.map((item) => `<option value="${item.value}"${draft.status === item.value ? ' selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
    const blockOptions = BLOCK_KINDS.map((item) => `<option value="${escapeHTML(resolveBlockType(item.kind))}" data-docs-kind="${escapeHTML(item.kind)}">${escapeHTML(item.label)}</option>`).join('');
    const fmtBtn = (cmd, glyphHTML, label, tip) => `<button type="button" class="docs-fmt-btn" data-docs-format="${cmd}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(label)}" aria-pressed="false"${disabledAttr}>${glyphHTML}</button>`;
    const inlineHTML = [
      fmtBtn('bold', '<span class="docs-fmt-glyph is-bold">B</span>', '粗体', '粗体 (Ctrl+B)'),
      fmtBtn('italic', '<span class="docs-fmt-glyph is-italic">I</span>', '斜体', '斜体 (Ctrl+I)'),
      fmtBtn('strike', '<span class="docs-fmt-glyph is-strike">S</span>', '删除线', '删除线'),
      fmtBtn('code', '<span class="docs-fmt-glyph is-mono">`</span>', '行内代码', '行内代码'),
      fmtBtn('link', icon('link', 15), '链接', '插入链接 (Ctrl+K)'),
      fmtBtn('color', '<span class="docs-fmt-glyph is-color">A</span>', '文字颜色', '文字颜色'),
      fmtBtn('bg', '<span class="docs-fmt-glyph is-bg">▨</span>', '背景高亮', '背景高亮'),
    ].join('');
    const insertHTML = `<span class="docs-format-sep" aria-hidden="true"></span>
      <button type="button" class="docs-fmt-btn" data-docs-action="insert-image" title="插入图片（支持粘贴 / 拖拽）" aria-label="插入图片"${disabledAttr}>${icon('image', 15)}</button>
      <button type="button" class="docs-fmt-btn" data-docs-action="insert-file" title="添加文件附件" aria-label="添加文件"${disabledAttr}>${icon('file', 15)}</button>`;
    const readLabel = S.readOnly ? '退出阅读' : '阅读模式';
    return `<div class="docs-doc-head">
        <div class="docs-title-line">
          <input class="docs-title-input" type="text" data-docs-field="title" value="${escapeHTML(draft.title)}" placeholder="无标题文档" aria-label="文档标题" maxlength="120" autocomplete="off" spellcheck="false"${readOnlyAttr}>
          <button type="button" class="docs-save-state docs-save-state-head" data-docs-save-state data-docs-action="save" aria-live="polite" title="已自动保存到 Vault · 点击立即保存 (Ctrl+S)">已保存</button>
        </div>
        <div class="docs-meta-line">
          <button type="button" class="docs-status-badge neutral" data-docs-meta-status data-docs-action="cycle-status" title="点击切换状态"${disabledAttr}>草稿</button>
          <button type="button" class="docs-meta-item" data-docs-action="open-props" data-docs-prop-focus="folder" title="编辑文件夹与属性">${icon('folder', 12)}<span data-docs-meta-folder>${escapeHTML(String(draft.folder || 'docs').trim() || 'docs')}</span></button>
          <button type="button" class="docs-meta-item" data-docs-action="open-props" data-docs-prop-focus="season" title="编辑赛季">${icon('calendar', 12)}<span data-docs-meta-season></span></button>
          <button type="button" class="docs-meta-item docs-meta-tags" data-docs-action="open-props" data-docs-prop-focus="tags" title="编辑标签"><span data-docs-meta-tags></span></button>
          <span class="docs-meta-updated" data-docs-updated>${escapeHTML(updatedText(doc))}</span>
          <span class="docs-meta-spacer"></span>
          <button type="button" class="docs-meta-btn" data-docs-action="toggle-props" aria-expanded="false" aria-controls="docs-props-panel" title="展开 / 收起文档属性">${icon('sliders', 13)}<span>属性</span></button>
          <span class="docs-doc-actions">
            <button type="button" class="docs-meta-icon" data-docs-action="move" title="重命名或移动到其他文件夹（修改标题 / 文件夹后保存）" aria-label="重命名或移动">${icon('edit', 14)}</button>
            <button type="button" class="docs-meta-icon" data-docs-action="download" title="下载当前文档为 .md" aria-label="下载 Markdown">${icon('download', 14)}</button>
            <button type="button" class="docs-meta-icon" data-docs-action="copy" title="复制完整 Markdown（含 frontmatter）" aria-label="复制 Markdown">${icon('copy', 14)}</button>
            <button type="button" class="docs-meta-icon danger" data-docs-action="delete" title="删除当前文档" aria-label="删除文档">${icon('trash', 14)}</button>
          </span>
        </div>
      </div>
      <div class="docs-props-panel" id="docs-props-panel" data-docs-props hidden>
        <div class="docs-props-inner">
          <div class="docs-props-head">
            <span class="docs-props-title">文档属性</span>
            <button type="button" class="icon-btn sm" data-docs-action="toggle-props" aria-label="关闭属性" title="关闭属性">${icon('close', 13)}</button>
          </div>
          <div class="docs-fields">
            <label class="docs-field docs-field-status"><span>状态</span>
              <select class="select" data-docs-field="status" aria-label="文档状态"${disabledAttr}>${statusOptions}</select>
            </label>
            <label class="docs-field"><span>文件夹</span>
              <input class="input" type="text" data-docs-field="folder" list="docs-folder-list" value="${escapeHTML(draft.folder)}" placeholder="docs" maxlength="60" autocomplete="off" spellcheck="false"${disabledAttr}>
            </label>
            <label class="docs-field"><span>赛季</span>
              <input class="input" type="text" data-docs-field="season" value="${escapeHTML(draft.season)}" placeholder="如 2027" maxlength="60" autocomplete="off"${disabledAttr}>
            </label>
            <label class="docs-field docs-field-tags"><span>标签</span>
              <input class="input" type="text" data-docs-field="tags" value="${escapeHTML(draft.tagsText)}" placeholder="逗号分隔，如 会议, 电控" autocomplete="off"${disabledAttr}>
            </label>
          </div>
          <div class="docs-props-foot">
            <span class="docs-path" title="${escapeHTML(doc.path)}">${icon('file', 12)}<span data-docs-path-text>${escapeHTML(doc.path)}</span></span>
          </div>
        </div>
      </div>
      <div class="docs-format-bar${S.readOnly ? ' is-readonly' : ''}" data-docs-formatbar role="toolbar" aria-label="格式工具栏">
        <div class="docs-format-scroll">
          <label class="docs-block-select-wrap" title="块类型">
            <select class="select docs-block-select" data-docs-block-select aria-label="块类型"${disabledAttr}>${blockOptions}</select>
          </label>
          <span class="docs-format-sep" aria-hidden="true"></span>
          <span class="docs-format-group">${inlineHTML}</span>
          ${insertHTML}
        </div>
        <div class="docs-format-modes">
          <button type="button" class="docs-fmt-outline-btn${S.readOnly ? ' is-active' : ''}" data-docs-action="toggle-read" aria-pressed="${S.readOnly}" title="${S.readOnly ? '退出阅读模式，恢复编辑' : '阅读模式（只读）'}" aria-label="切换阅读模式">${icon(S.readOnly ? 'edit' : 'eye', 14)}<span>${readLabel}</span></button>
          <button type="button" class="docs-fmt-outline-btn${S.outlineOpen ? ' is-active' : ''}" data-docs-action="toggle-outline" aria-expanded="${S.outlineOpen}" title="显示 / 隐藏大纲" aria-label="切换大纲"${S.outlineHeadings.length ? '' : ' hidden'}>${icon('list', 14)}<span>大纲</span></button>
          <button type="button" class="docs-fmt-outline-btn${S.focusMode ? ' active' : ''}" data-docs-action="focus-mode" aria-pressed="${S.focusMode}" title="专注模式（隐藏文件栏）" aria-label="切换专注模式">${icon('maximize', 14)}<span>专注</span></button>
        </div>
      </div>
      <div class="docs-editor-shell" data-docs-editor-shell>
        <div class="docs-editor" data-docs-editor>
          <div class="docs-editor-mount" data-docs-editor-mount></div>
        </div>
        <aside class="docs-outline" data-docs-outline aria-label="文档大纲" hidden></aside>
      </div>
      <footer class="docs-statusbar">
        <div class="docs-sb-left">
          <span class="docs-path" title="${escapeHTML(doc.path)}">${icon('file', 12)}<span data-docs-path-text>${escapeHTML(doc.path)}</span></span>
          <span class="docs-sb-stat" data-docs-stat></span>
          <span class="docs-sb-read" data-docs-readtime></span>
        </div>
        <div class="docs-sb-right">
          <span class="docs-sb-key">Markdown</span>
          <span class="docs-sb-storage" title="${escapeHTML(storageDisplayLabel(S.storage))}">${icon(storageIcon(S.storage), 12)}<span>${escapeHTML(storageButtonText(S.storage))}</span></span>
        </div>
      </footer>
      <input type="file" data-docs-media-image accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>
      <input type="file" data-docs-media-file multiple hidden>
      <datalist id="docs-folder-list">${FOLDER_SUGGESTIONS.map((folder) => `<option value="${escapeHTML(folder)}"></option>`).join('')}</datalist>`;
  }

  function paintWorkspace() {
    if (!alive) return;
    const ws = root.querySelector('[data-docs-workspace]');
    if (!ws) return;
    destroyEditor();
    if (!S.current) {
      ws.classList.add('docs-workspace-empty');
      ws.classList.remove('is-readonly');
      delete ws.dataset.mode;
      ws.innerHTML = promptHTML();
      S.outlineHeadings = [];
      S.outlineSig = '';
      S.activeOutlineIdx = -1;
      return;
    }
    ws.classList.remove('docs-workspace-empty');
    ws.classList.toggle('is-readonly', S.readOnly);
    delete ws.dataset.mode;
    S.propsOpen = false;
    S.outlineSig = '';
    S.activeOutlineIdx = -1;
    S.outlineHeadings = [];
    S.formatState = emptyFormatState();
    ws.innerHTML = editorHTML();
    paintMetaRow();
    updateStat();
    refreshDirtyUI();
    mountEditor();
    applyReadOnlyUI();
    paintOutline();
  }

  /* ---------- 所见即所得编辑器接入（rich-editor） ---------- */

  function getEditorRootEl() {
    const ed = S.editor;
    if (ed && ed.rootElement && ed.rootElement.nodeType === 1) return ed.rootElement;
    return root.querySelector('.re-editor') || root.querySelector('[data-docs-editor-mount]');
  }

  function currentEditorMarkdown(fallback = '') {
    const ed = S.editor;
    if (ed && typeof ed.getMarkdown === 'function') {
      try {
        const md = ed.getMarkdown();
        if (typeof md === 'string') return md;
      } catch (_) { /* 回退 blocks */ }
    }
    if (ed && typeof ed.getBlocks === 'function' && typeof blocksToMarkdown === 'function') {
      try {
        const blocks = ed.getBlocks();
        if (Array.isArray(blocks)) {
          const md = blocksToMarkdown(blocks);
          if (typeof md === 'string') return md;
        }
      } catch (_) { /* 回退草稿 */ }
    }
    return String(fallback ?? '');
  }

  function setEditorMarkdown(markdown) {
    const ed = S.editor;
    if (!ed) return false;
    const md = String(markdown ?? '');
    if (typeof ed.setMarkdown === 'function') {
      try { ed.setMarkdown(md); return true; } catch (_) { /* 尝试 setBlocks */ }
    }
    if (typeof ed.setBlocks === 'function' && typeof markdownToBlocks === 'function') {
      try {
        const blocks = markdownToBlocks(md);
        if (Array.isArray(blocks)) { ed.setBlocks(blocks); return true; }
      } catch (_) { /* 忽略 */ }
    }
    return false;
  }

  function createEditorInstance(mountEl, options) {
    if (typeof mountRichEditor === 'function') return mountRichEditor(mountEl, options);
    if (typeof createRichEditor === 'function') {
      const inst = createRichEditor(options);
      if (inst && inst.rootElement && mountEl && typeof mountEl.appendChild === 'function') {
        mountEl.textContent = '';
        mountEl.appendChild(inst.rootElement);
      }
      return inst;
    }
    throw new Error('rich-editor 未导出 mountRichEditor / createRichEditor');
  }

  function destroyEditor() {
    const ed = S.editor;
    editorEpoch += 1;
    editorTouched = false;
    lastEditorFocusEl = null;
    S.editor = null;
    S.mountingEditor = false;
    if (formatTimer) { window.clearTimeout(formatTimer); formatTimer = 0; }
    if (outlineHitTimer) { window.clearTimeout(outlineHitTimer); outlineHitTimer = 0; }
    if (ed && typeof ed.destroy === 'function') {
      try { ed.destroy(); } catch (_) { /* 忽略 */ }
    }
  }

  function mountEditor() {
    const mountEl = root.querySelector('[data-docs-editor-mount]');
    if (!mountEl) return;
    S.editor = null;
    S.editorError = '';
    S.mountingEditor = true;
    editorEpoch += 1;
    const epoch = editorEpoch;
    editorTouched = false;
    const guard = (fn) => (...args) => {
      if (!alive || epoch !== editorEpoch) return;
      fn(...args);
    };
    let instance = null;
    try {
      instance = createEditorInstance(mountEl, {
        initialMarkdown: String(S.draft?.body ?? ''),
        placeholder: EDITOR_PLACEHOLDER,
        readOnly: S.readOnly,
        resolveMedia: (path) => resolveMediaUrl(path),
        onPickMedia: guard((kind) => { triggerMediaPicker(kind === 'file' ? 'file' : 'image'); }),
        onPasteFiles: guard((files, point) => { void insertMediaFiles(files, 'image', point); }),
        onTouch: guard(() => { editorTouched = true; }),
        onChange: guard(handleEditorChange),
        onOutline: guard(handleEditorOutline),
        onSelection: guard(handleEditorSelection),
        onError: guard((error) => {
          const message = typeof error === 'string' ? error : (error?.message || '编辑器操作失败');
          toast(message, 'info');
        }),
      });
    } catch (error) {
      instance = null;
      S.editorError = error?.message || '编辑器初始化失败';
    }
    S.mountingEditor = false;
    if (!instance || typeof instance !== 'object') {
      mountEl.innerHTML = `<div class="docs-editor-fallback" role="alert">${icon('alert', 18)}<strong>所见即所得编辑器初始化失败</strong><span>${escapeHTML(S.editorError || '请刷新页面重试')}</span></div>`;
      S.formatState = emptyFormatState();
      paintToolbarState(S.formatState);
      return;
    }
    S.editor = instance;
    const markTouched = () => { editorTouched = true; };
    for (const evt of ['keydown', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'dragstart', 'pointerdown', 'mousedown', 'touchstart']) {
      mountEl.addEventListener(evt, markTouched, true);
    }
    mountEl.addEventListener('focusin', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const editable = target?.closest?.('.re-content, .re-cell');
      if (editable && mountEl.contains(editable)) lastEditorFocusEl = editable;
    }, true);
    if (S.readOnly && typeof S.editor.setReadOnly === 'function') {
      try { S.editor.setReadOnly(true); } catch (_) { /* 忽略 */ }
    }
    refreshOutlineFromEditor();
    S.formatState = emptyFormatState();
    paintToolbarState(S.formatState);
    if (typeof S.editor.getSelection === 'function') {
      try { handleEditorSelection(S.editor.getSelection()); } catch (_) { /* 忽略 */ }
    }
  }

  function handleEditorChange(markdown) {
    if (!alive || !S.current || !S.draft) return;
    if (S.mountingEditor) return;
    if (!editorTouched) return;
    const next = String(markdown ?? '');
    if (next === String(S.draft.body ?? '')) return;
    S.draft.body = next;
    S.bodyCache.set(S.current.path, next);
    afterDraftChange();
  }

  function handleEditorOutline(headings) {
    if (!alive) return;
    S.outlineHeadings = normalizeOutlineHeadings(headings);
    paintOutline();
  }

  function refreshOutlineFromEditor() {
    if (!S.current) { S.outlineHeadings = []; return; }
    let headings = null;
    if (S.editor && typeof S.editor.getOutline === 'function') {
      try {
        const list = S.editor.getOutline();
        if (Array.isArray(list)) headings = normalizeOutlineHeadings(list);
      } catch (_) { headings = null; }
    }
    if (!headings) {
      try { headings = normalizeOutlineHeadings(extractHeadings(String(S.draft?.body ?? ''))); } catch (_) { headings = []; }
    }
    S.outlineHeadings = headings;
  }

  function getSelectionInsideEditor() {
    const rootEl = getEditorRootEl();
    if (!rootEl) return null;
    let sel = null;
    try { sel = typeof document.getSelection === 'function' ? document.getSelection() : null; } catch (_) { sel = null; }
    if (!sel || !sel.anchorNode || !rootEl.contains(sel.anchorNode)) return null;
    return { rootEl, sel };
  }

  function detectEditorDomState() {
    const out = { blockType: 'paragraph', bold: false, italic: false, strike: false, code: false, link: false };
    const hit = getSelectionInsideEditor();
    if (!hit) return out;
    const { rootEl, sel } = hit;
    const anchor = sel.anchorNode;
    const el = anchor.nodeType === 1 ? anchor : anchor.parentElement;
    if (!el) return out;
    const block = el.closest('.re-block');
    if (block) {
      const cls = block.classList;
      if (cls.contains('re-block-h1') || cls.contains('re-h1') || block.querySelector('h1, .re-h1')) out.blockType = 'h1';
      else if (cls.contains('re-block-h2') || cls.contains('re-h2') || block.querySelector('h2, .re-h2')) out.blockType = 'h2';
      else if (cls.contains('re-block-h3') || cls.contains('re-h3') || block.querySelector('h3, .re-h3')) out.blockType = 'h3';
      else if (cls.contains('re-block-todo') || cls.contains('re-todo') || block.querySelector('input[type="checkbox"], .re-check, .re-todo-box, .re-checkbox')) out.blockType = 'todo';
      else if (cls.contains('re-block-quote') || cls.contains('re-quote') || block.querySelector('blockquote, .re-quote')) out.blockType = 'quote';
      else if (cls.contains('re-block-code') || cls.contains('re-code') || block.querySelector('pre, .re-code')) out.blockType = 'code';
      else if (cls.contains('re-block-table') || cls.contains('re-table') || block.querySelector('table, .re-table')) out.blockType = 'table';
      else if (cls.contains('re-block-divider') || cls.contains('re-divider') || block.querySelector('hr, .re-divider')) out.blockType = 'divider';
      else if (cls.contains('re-block-ul') || cls.contains('re-block-ol') || cls.contains('re-list') || block.querySelector('ul, ol, .re-list')) {
        const dataType = String(block.dataset?.list || block.dataset?.listType || block.dataset?.type || '').toLowerCase();
        const ordered = cls.contains('re-block-ol') || cls.contains('re-list-ol')
          || Boolean(block.querySelector('ol')) || /ordered|number|^ol$/.test(dataType);
        out.blockType = ordered ? 'ol' : 'ul';
      } else {
        out.blockType = 'paragraph';
      }
    }
    const scope = block || rootEl;
    const insideBlock = (selector) => {
      const found = el.closest(selector);
      return Boolean(found && scope.contains(found));
    };
    if (out.blockType !== 'code') out.code = insideBlock('code, .re-inline-code, .re-code-inline, .re-mark-code, [data-mark~="code"]');
    out.bold = insideBlock('strong, b, .re-bold, .re-strong, .re-mark-bold, [data-mark~="bold"]');
    out.italic = insideBlock('em, i, .re-italic, .re-em, .re-mark-italic, [data-mark~="italic"]');
    out.strike = insideBlock('s, del, strike, .re-strike, .re-mark-strike, [data-mark~="strike"]');
    out.link = insideBlock('a[href], .re-link');
    return out;
  }

  function resolveFormatState(state) {
    const parsed = parseSelectionState(state);
    const dom = detectEditorDomState();
    const blockType = parsed.blockType || dom.blockType || 'paragraph';
    const pick = (key) => (parsed.marks && parsed.marks[key] !== undefined ? Boolean(parsed.marks[key]) : Boolean(dom[key]));
    const code = blockType === 'code' ? false : pick('code');
    return {
      blockType,
      bold: pick('bold'),
      italic: pick('italic'),
      strike: pick('strike'),
      code,
      link: pick('link'),
    };
  }

  function handleEditorSelection(state) {
    if (!alive) return;
    const next = resolveFormatState(state);
    const changed = ['blockType', 'bold', 'italic', 'strike', 'code', 'link']
      .some((key) => next[key] !== S.formatState[key]);
    if (changed) {
      S.formatState = next;
      paintToolbarState(next);
    }
    const idx = detectActiveHeadingIndex();
    if (idx !== S.activeOutlineIdx) {
      S.activeOutlineIdx = idx;
      updateOutlineActive(idx);
    }
  }

  function paintToolbarState(state) {
    if (!alive) return;
    const st = state || S.formatState || emptyFormatState();
    const disabled = S.readOnly || !S.editor;
    root.querySelectorAll('[data-docs-format]').forEach((btn) => {
      if (!(btn instanceof HTMLButtonElement)) return;
      const cmd = btn.dataset.docsFormat || '';
      const active = Boolean(st[cmd]);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = disabled;
    });
    const select = root.querySelector('[data-docs-block-select]');
    if (select) {
      select.disabled = disabled;
      const kind = blockKindFromToken(st.blockType) || 'paragraph';
      const value = resolveBlockType(kind);
      const options = Array.from(select.options || []);
      const nextValue = options.some((opt) => opt.value === value) ? value : resolveBlockType('paragraph');
      if (select.value !== nextValue) select.value = nextValue;
    }
    const bar = root.querySelector('[data-docs-formatbar]');
    if (bar) bar.classList.toggle('is-readonly', S.readOnly);
  }

  function callEditor(method, ...args) {
    const ed = S.editor;
    if (!ed || typeof ed[method] !== 'function') return false;
    try {
      const result = ed[method](...args);
      return result !== false;
    } catch (_) {
      return false;
    }
  }

  function ensureEditorFocus() {
    const rootEl = getEditorRootEl();
    if (!rootEl) return;
    const active = document.activeElement;
    if (active && rootEl.contains(active)) return;
    const hit = getSelectionInsideEditor();
    if (hit) {
      const anchor = hit.sel.anchorNode;
      const node = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
      const editable = node?.closest?.('.re-content, .re-cell, [contenteditable="true"]');
      if (editable && rootEl.contains(editable) && typeof editable.focus === 'function') {
        try { editable.focus({ preventScroll: true }); return; } catch (_) { /* 继续回退 */ }
      }
    }
    if (lastEditorFocusEl && rootEl.contains(lastEditorFocusEl) && typeof lastEditorFocusEl.focus === 'function') {
      try { lastEditorFocusEl.focus({ preventScroll: true }); return; } catch (_) { /* 继续回退 */ }
    }
    if (callEditor('focus')) return;
    const editable = rootEl.matches('[contenteditable="true"]') ? rootEl : rootEl.querySelector('[contenteditable="true"]');
    if (editable && typeof editable.focus === 'function') {
      try { editable.focus(); } catch (_) { /* 忽略 */ }
    }
  }

  function applyBlockKind(kind) {
    if (!S.editor || S.readOnly) return false;
    editorTouched = true;
    const k = blockKindFromToken(kind) || 'paragraph';
    ensureEditorFocus();
    const type = resolveBlockType(k);
    let ok = false;
    if (k === 'table') {
      ok = isCurrentEmptyParagraph() ? callEditor('setBlockType', type) : callEditor('insertBlock', type);
    } else if (k === 'divider') {
      ok = callEditor('insertBlock', type);
    } else {
      ok = callEditor('setBlockType', type);
    }
    refreshFormatStateSoon();
    return ok;
  }

  function isCurrentEmptyParagraph() {
    const hit = getSelectionInsideEditor();
    if (!hit) return false;
    const anchor = hit.sel.anchorNode;
    const node = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
    const block = node?.closest?.('.re-block');
    if (!block || !block.matches('.re-block-paragraph, .re-paragraph')) return false;
    const content = block.querySelector('.re-content');
    return Boolean(content && !String(content.textContent || '').trim());
  }

  function runEditorInline(command) {
    if (!S.editor || S.readOnly) return false;
    editorTouched = true;
    const cmd = String(command || '');
    if (!INLINE_MARKS.includes(cmd)) return false;
    ensureEditorFocus();
    const ok = callEditor('toggleInline', cmd);
    refreshFormatStateSoon();
    return ok;
  }

  function refreshFormatStateSoon(delay = 40) {
    if (formatTimer) window.clearTimeout(formatTimer);
    formatTimer = window.setTimeout(() => {
      formatTimer = 0;
      if (!alive) return;
      if (S.editor && typeof S.editor.getSelection === 'function') {
        try { handleEditorSelection(S.editor.getSelection()); return; } catch (_) { /* 回退 DOM 检测 */ }
      }
      if (!getSelectionInsideEditor()) return;
      S.formatState = resolveFormatState(null);
      paintToolbarState(S.formatState);
    }, Math.max(0, delay));
  }

  function onBlockSelectChange(select) {
    if (!select) return;
    const opt = select.options && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    const kind = opt?.dataset?.docsKind || blockKindFromToken(opt?.value || select.value) || 'paragraph';
    if (!S.editor || S.readOnly) { paintToolbarState(S.formatState); return; }
    applyBlockKind(kind);
  }

  function handleEditorShortcut(event) {
    if (event.defaultPrevented || !S.editor || S.readOnly) return false;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return false;
    const key = String(event.key || '').toLowerCase();
    const code = String(event.code || '');
    if (!event.shiftKey) {
      if (key === 'b') { event.preventDefault(); runEditorInline('bold'); return true; }
      if (key === 'i') { event.preventDefault(); runEditorInline('italic'); return true; }
      if (key === 'k') { event.preventDefault(); runEditorInline('link'); return true; }
      if (key === '1' || code === 'Digit1' || code === 'Numpad1') { event.preventDefault(); applyBlockKind('h1'); return true; }
      if (key === '2' || code === 'Digit2' || code === 'Numpad2') { event.preventDefault(); applyBlockKind('h2'); return true; }
      if (key === '3' || code === 'Digit3' || code === 'Numpad3') { event.preventDefault(); applyBlockKind('h3'); return true; }
      return false;
    }
    if (code === 'Digit7' || code === 'Numpad7' || event.key === '7') { event.preventDefault(); applyBlockKind('ol'); return true; }
    if (code === 'Digit8' || code === 'Numpad8' || event.key === '8') { event.preventDefault(); applyBlockKind('ul'); return true; }
    if (code === 'Digit9' || code === 'Numpad9' || event.key === '9') { event.preventDefault(); applyBlockKind('todo'); return true; }
    return false;
  }

  function applyReadOnlyUI() {
    if (!alive) return;
    const title = root.querySelector('[data-docs-field="title"]');
    if (title) title.readOnly = S.readOnly;
    root.querySelectorAll('.docs-props-panel input, .docs-props-panel select').forEach((el) => {
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.disabled = S.readOnly;
    });
    root.querySelectorAll('[data-docs-action="toggle-read"]').forEach((btn) => {
      btn.classList.toggle('is-active', S.readOnly);
      btn.setAttribute('aria-pressed', String(S.readOnly));
      btn.title = S.readOnly ? '退出阅读模式，恢复编辑' : '阅读模式（只读）';
      btn.innerHTML = `${icon(S.readOnly ? 'edit' : 'eye', 14)}<span>${S.readOnly ? '退出阅读' : '阅读模式'}</span>`;
    });
    const statusBtn = root.querySelector('[data-docs-meta-status]');
    if (statusBtn) statusBtn.disabled = S.readOnly;
    const ws = root.querySelector('[data-docs-workspace]');
    if (ws) ws.classList.toggle('is-readonly', S.readOnly);
    paintToolbarState(S.formatState);
  }

  function setReadOnly(on) {
    const next = Boolean(on);
    if (S.readOnly === next) return;
    S.readOnly = next;
    if (S.editor && typeof S.editor.setReadOnly === 'function') {
      try { S.editor.setReadOnly(S.readOnly); } catch (_) { /* 忽略 */ }
    }
    applyReadOnlyUI();
    if (S.readOnly && S.propsOpen) setPropsOpen(false);
  }

  function currentSaveState() {
    const dirty = isDirty();
    if (S.saving || S.saveState === 'saving') {
      return { state: 'saving', text: '保存中…', title: '正在自动保存到 Vault…' };
    }
    if (S.saveState === 'error') {
      return { state: 'error', text: '保存失败，点击重试', title: S.saveError || '保存失败，点击重试' };
    }
    if (dirty) {
      return { state: 'dirty', text: '保存中…', title: '修改将自动保存（Ctrl+S 立即保存）' };
    }
    if (S.savedAt) {
      const clock = formatSavedClock(S.savedAt);
      return { state: 'saved', text: clock ? `已保存 · ${clock}` : '已保存', title: '已自动保存到 Vault · 点击立即保存 (Ctrl+S)' };
    }
    return { state: 'idle', text: '已保存', title: '已自动保存到 Vault · 点击立即保存 (Ctrl+S)' };
  }

  function refreshSaveUI() {
    if (!alive) return;
    const info = currentSaveState();
    const ws = root.querySelector('.docs-workspace');
    if (ws) {
      ws.classList.toggle('is-dirty', info.state === 'dirty');
      ws.classList.toggle('is-saving', info.state === 'saving');
      ws.classList.toggle('is-save-error', info.state === 'error');
      ws.dataset.saveState = info.state;
    }
    const iconFor = { saving: 'refresh', error: 'alert', saved: 'checkCircle', idle: 'checkCircle', dirty: '' };
    root.querySelectorAll('[data-docs-save-state]').forEach((el) => {
      const renderKey = `${info.state}|${info.text}`;
      if (el.dataset.saveRender !== renderKey) {
        el.dataset.saveRender = renderKey;
        el.dataset.state = info.state;
        const iconName = iconFor[info.state] || '';
        const lead = info.state === 'dirty'
          ? '<span class="docs-save-dot" aria-hidden="true"></span>'
          : (iconName ? icon(iconName, 12) : '');
        el.innerHTML = `${lead}<span>${escapeHTML(info.text)}</span>`;
      }
      el.title = info.title;
      el.setAttribute('aria-label', `${info.text}，点击立即保存`);
      if (el.tagName === 'BUTTON') el.disabled = info.state === 'saving';
    });
    const pill = root.querySelector('[data-docs-dirty]');
    if (pill) pill.hidden = info.state !== 'dirty' && info.state !== 'error';
  }

  function refreshDirtyUI() {
    refreshSaveUI();
  }

  function updateStat() {
    const el = root.querySelector('[data-docs-stat]');
    const readEl = root.querySelector('[data-docs-readtime]');
    if (!S.current) return;
    if (!el && !readEl) return;
    const body = String(S.draft?.body ?? '');
    const stats = computeDocStats(body);
    if (el) el.textContent = `${stats.chars} 字 · ${stats.rawChars} 字符 · ${stats.lines} 行`;
    if (readEl) readEl.textContent = stats.minutes ? `约 ${stats.minutes} 分钟阅读` : '—';
  }

  function paintMetaRow() {
    if (!S.current || !S.draft) return;
    const status = STATUS_MAP[S.draft.status] ? S.draft.status : 'draft';
    const meta = statusMeta(status);
    const badge = root.querySelector('[data-docs-meta-status]');
    if (badge) {
      badge.textContent = meta.label;
      badge.className = `docs-status-badge ${meta.tone}`;
      badge.title = `当前状态：${meta.label}（点击切换：草稿 → 定稿 → 已归档）`;
      badge.setAttribute('aria-label', `文档状态：${meta.label}，点击切换`);
    }
    const folderEl = root.querySelector('[data-docs-meta-folder]');
    if (folderEl) folderEl.textContent = String(S.draft.folder || '').trim() || 'docs';
    const seasonText = String(S.draft.season || '').trim();
    const seasonEl = root.querySelector('[data-docs-meta-season]');
    if (seasonEl) {
      seasonEl.textContent = seasonText || '未设置赛季';
      seasonEl.classList.toggle('is-placeholder', !seasonText);
    }
    const tags = splitTags(S.draft.tagsText);
    const tagsEl = root.querySelector('[data-docs-meta-tags]');
    if (tagsEl) {
      const shown = tags.slice(0, 3).map((tag) => `#${tag}`).join(' ');
      tagsEl.textContent = shown ? `${shown}${tags.length > 3 ? ` +${tags.length - 3}` : ''}` : '添加标签…';
      tagsEl.classList.toggle('is-placeholder', !tags.length);
    }
  }

  function updateMetaUI() {
    if (!S.current) return;
    root.querySelectorAll('[data-docs-path-text]').forEach((el) => { el.textContent = S.current.path; });
    root.querySelectorAll('.docs-path').forEach((el) => { el.title = S.current.path; });
    root.querySelectorAll('[data-docs-updated]').forEach((el) => { el.textContent = updatedText(S.current); });
    paintMetaRow();
  }

  function syncAllFieldsFromDraft() {
    if (!S.draft) return;
    syncFieldValue('title', S.draft.title);
    syncFieldValue('folder', S.draft.folder);
    syncFieldValue('season', S.draft.season);
    syncFieldValue('tags', S.draft.tagsText);
    syncFieldValue('status', S.draft.status);
  }

  function syncNormalizedField(field, original, next) {
    if (original === next) return;
    const input = root.querySelector(`[data-docs-field="${field}"]`);
    if (input && input.value === original) input.value = next;
  }

  /* ---------- 自动保存 ---------- */

  function scheduleAutosave(delay = AUTOSAVE_MS) {
    window.clearTimeout(autosaveTimer);
    if (!alive) return;
    autosaveTimer = window.setTimeout(() => {
      autosaveTimer = 0;
      runAutoSave();
    }, Math.max(0, delay));
  }

  function runAutoSave() {
    if (!alive || !S.current || !S.draft) return;
    if (S.saving) { scheduleAutosave(400); return; }
    try {
      if (pageModalOpen || document.querySelector('#modal-root .modal')) {
        scheduleAutosave(500);
        return;
      }
    } catch (_) { /* 忽略 */ }
    syncDraftBodyFromEditor();
    if (!isDirty()) return;
    const payload = buildPayload();
    if (!payload.title) return;
    void saveCurrent({ auto: true });
  }

  function syncDraftBodyFromEditor() {
    if (!S.current || !S.draft) return false;
    const md = currentEditorMarkdown(S.draft.body);
    if (md === String(S.draft.body ?? '')) return false;
    S.draft.body = md;
    S.bodyCache.set(S.current.path, md);
    return true;
  }

  function afterDraftChange() {
    if (S.current && S.draft) {
      if (isDirty()) {
        if (S.saveState !== 'saving') S.saveState = 'dirty';
        if (!S.saving) scheduleAutosave();
      } else {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = 0;
        if (!S.saving) S.saveState = S.savedAt ? 'saved' : 'idle';
      }
    }
    refreshDirtyUI();
    updateStat();
  }

  async function waitForSaving() {
    if (!S.saving) return;
    const pending = savePromise;
    if (pending) {
      try { await pending; } catch (_) { /* 忽略 */ }
    }
    if (S.saving) {
      await new Promise((resolve) => { window.setTimeout(resolve, 30); });
    }
  }

  /* ---------- 属性 / 状态 / 专注 / 大纲开关 ---------- */

  function setPropsOpen(open, focusField = '') {
    S.propsOpen = Boolean(open);
    const panel = root.querySelector('[data-docs-props]');
    if (panel) panel.hidden = !S.propsOpen;
    root.querySelectorAll('[data-docs-action="toggle-props"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', String(S.propsOpen));
      btn.classList.toggle('is-active', S.propsOpen);
    });
    if (S.propsOpen && focusField) {
      const field = root.querySelector(`[data-docs-field="${focusField}"]`);
      if (field && typeof field.focus === 'function') {
        try { field.focus({ preventScroll: false }); } catch (_) { try { field.focus(); } catch (_) { /* 忽略 */ } }
        if (field.tagName === 'INPUT' && typeof field.select === 'function') {
          try { field.select(); } catch (_) { /* 忽略 */ }
        }
      }
    }
  }

  function cycleStatus() {
    if (!S.current || !S.draft) return;
    if (S.readOnly) return;
    const values = STATUS_OPTIONS.map((item) => item.value);
    const idx = values.indexOf(S.draft.status);
    S.draft.status = values[(idx + 1) % values.length] || 'draft';
    syncFieldValue('status', S.draft.status);
    paintMetaRow();
    afterDraftChange();
  }

  function setFocusMode(on) {
    S.focusMode = Boolean(on);
    const pageEl = root.querySelector('.docs-page');
    if (pageEl) pageEl.classList.toggle('is-focus', S.focusMode);
    const layout = root.querySelector('.docs-layout');
    if (layout) layout.classList.toggle('is-focus', S.focusMode);
    root.querySelectorAll('[data-docs-action="focus-mode"]').forEach((btn) => {
      btn.classList.toggle('active', S.focusMode);
      btn.setAttribute('aria-pressed', String(S.focusMode));
      btn.title = S.focusMode ? '退出专注模式（显示文件栏）' : '专注模式（隐藏文件栏）';
    });
  }

  function toggleOutline() {
    if (!S.outlineHeadings.length) return;
    S.outlineOpen = !S.outlineOpen;
    try { window.localStorage.setItem(OUTLINE_KEY, S.outlineOpen ? '1' : '0'); } catch (_) { /* 忽略 */ }
    paintOutline();
  }

  function paintOutline() {
    if (!alive) return;
    const headings = S.current ? S.outlineHeadings : [];
    const has = headings.length > 0;
    const show = has && S.outlineOpen;
    root.querySelectorAll('[data-docs-action="toggle-outline"]').forEach((btn) => {
      btn.hidden = !has;
      btn.classList.toggle('is-active', show);
      btn.setAttribute('aria-expanded', String(show));
    });
    const shell = root.querySelector('[data-docs-editor-shell]');
    if (shell) shell.classList.toggle('has-outline', show);
    const aside = root.querySelector('[data-docs-outline]');
    if (!aside) return;
    aside.hidden = !show;
    if (!has) {
      aside.innerHTML = '';
      S.outlineSig = '';
      S.activeOutlineIdx = -1;
      return;
    }
    const sig = headings.map((h) => `${h.level}|${h.id}|${h.text}`).join('\n');
    if (S.outlineSig !== sig) {
      S.outlineSig = sig;
      const list = aside.querySelector('.docs-outline-list');
      const scrollTop = list ? list.scrollTop : 0;
      aside.innerHTML = `<div class="docs-outline-head"><span class="docs-outline-title">${icon('list', 13)}<span>大纲</span></span><button type="button" class="icon-btn sm" data-docs-action="toggle-outline" aria-label="收起大纲" title="收起大纲">${icon('close', 12)}</button></div><nav class="docs-outline-list" aria-label="标题大纲">${headings.map((heading, idx) => `<button type="button" class="docs-outline-item level-${Math.min(6, Math.max(1, heading.level))}" data-docs-outline-index="${idx}" data-docs-outline-id="${escapeHTML(heading.id || '')}" title="${escapeHTML(heading.text || '未命名标题')}">${escapeHTML(heading.text || '未命名标题')}</button>`).join('')}</nav>`;
      const nextList = aside.querySelector('.docs-outline-list');
      if (nextList) nextList.scrollTop = scrollTop;
    }
    updateOutlineActive();
  }

  function updateOutlineActive(forcedIdx) {
    const aside = root.querySelector('[data-docs-outline]');
    if (!aside || aside.hidden) return;
    let active = typeof forcedIdx === 'number' ? forcedIdx : detectActiveHeadingIndex();
    if (active >= S.outlineHeadings.length) active = -1;
    S.activeOutlineIdx = active;
    aside.querySelectorAll('[data-docs-outline-index]').forEach((btn) => {
      const on = Number(btn.dataset.docsOutlineIndex) === active;
      btn.classList.toggle('is-active', on);
      if (on) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
  }

  function getEditorHeadingElements() {
    const rootEl = getEditorRootEl();
    if (!rootEl) return [];
    const blocks = Array.from(rootEl.querySelectorAll('.re-block'));
    const fromBlocks = blocks.filter((el) => (
      el.matches('.re-block-h1, .re-block-h2, .re-block-h3, .re-block-h4, .re-block-h5, .re-block-h6, .re-h1, .re-h2, .re-h3, .re-h4, .re-h5, .re-h6, .re-heading')
      || /^H[1-6]$/.test(el.tagName)
    ));
    if (fromBlocks.length) return fromBlocks;
    const inner = Array.from(rootEl.querySelectorAll('.re-h1, .re-h2, .re-h3, .re-h4, .re-h5, .re-h6, .re-heading, h1, h2, h3, h4, h5, h6'));
    const seen = [];
    for (const el of inner) {
      const block = el.closest('.re-block') || el;
      if (!seen.includes(block)) seen.push(block);
    }
    return seen;
  }

  function findHeadingBlock(heading, idx) {
    const rootEl = getEditorRootEl();
    if (!rootEl) return null;
    const id = String(heading?.id || heading?.blockId || '').trim();
    if (id) {
      const attrEls = Array.from(rootEl.querySelectorAll('[data-block-id], [data-id], [data-heading-id], [data-slug]'));
      const matched = attrEls.find((el) => (
        el.dataset.blockId === id || el.dataset.id === id || el.dataset.headingId === id || el.dataset.slug === id
      ));
      if (matched) return matched.closest('.re-block') || matched;
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        try {
          const byId = rootEl.querySelector(`#${CSS.escape(id)}`);
          if (byId) return byId.closest('.re-block') || byId;
        } catch (_) { /* 忽略非法选择器 */ }
      }
    }
    const headings = getEditorHeadingElements();
    return headings[idx] || null;
  }

  function focusBlockForEditing(block) {
    if (!block) return;
    const editable = block.matches('[contenteditable="true"]') ? block : block.querySelector('[contenteditable="true"]');
    if (editable && typeof editable.focus === 'function') {
      try { editable.focus({ preventScroll: true }); } catch (_) { try { editable.focus(); } catch (__) { /* 忽略 */ } }
      return;
    }
    if (block.isContentEditable && typeof block.focus === 'function') {
      try { block.focus({ preventScroll: true }); } catch (_) { /* 忽略 */ }
    }
  }

  function detectActiveHeadingIndex() {
    const rootEl = getEditorRootEl();
    if (!rootEl || !S.outlineHeadings.length) return -1;
    const headingEls = getEditorHeadingElements();
    if (!headingEls.length) return S.activeOutlineIdx;
    const scroller = document.getElementById('content') || document.querySelector('.content');
    const topBase = scroller ? scroller.getBoundingClientRect().top : 0;
    const viewH = (scroller && scroller.clientHeight) || window.innerHeight || 800;
    const threshold = topBase + Math.min(260, Math.max(120, viewH * 0.32));
    if (scroller && scroller.scrollHeight > scroller.clientHeight
      && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 12) {
      const lastIdx = Math.min(headingEls.length, S.outlineHeadings.length) - 1;
      return lastIdx >= 0 ? lastIdx : -1;
    }
    let active = -1;
    let firstVisible = -1;
    for (let i = 0; i < headingEls.length; i += 1) {
      const rect = headingEls[i].getBoundingClientRect();
      if (rect.top <= threshold + 8) active = i;
      else if (firstVisible === -1 && rect.bottom > topBase) firstVisible = i;
    }
    const resolved = active >= 0 ? active : (firstVisible >= 0 ? firstVisible : -1);
    if (resolved < 0) return S.activeOutlineIdx;
    return resolved < S.outlineHeadings.length ? resolved : -1;
  }

  function scheduleOutlineSpy() {
    if (!alive || outlineSpyTimer) return;
    outlineSpyTimer = window.setTimeout(() => {
      outlineSpyTimer = 0;
      if (!alive || !S.current || !S.outlineOpen || !S.outlineHeadings.length) return;
      const aside = root.querySelector('[data-docs-outline]');
      if (!aside || aside.hidden) return;
      updateOutlineActive();
    }, 70);
  }

  function onAnyScroll() {
    if (!alive) return;
    scheduleOutlineSpy();
  }

  function jumpToOutline(idx) {
    const heading = S.outlineHeadings[idx];
    if (!heading) return;
    const headingId = String(heading.id || heading.blockId || '').trim();
    const target = findHeadingBlock(heading, idx);
    let scrolledByEditor = false;
    let focusedByEditor = false;
    if (S.editor && headingId) {
      if (!S.readOnly && typeof S.editor.focusHeading === 'function') {
        try {
          if (S.editor.focusHeading(headingId) !== false) { scrolledByEditor = true; focusedByEditor = true; }
        } catch (_) { /* 忽略 */ }
      }
      if (!scrolledByEditor && typeof S.editor.scrollToBlock === 'function') {
        try { if (S.editor.scrollToBlock(headingId) !== false) scrolledByEditor = true; } catch (_) { /* 忽略 */ }
      }
      if (!scrolledByEditor && typeof S.editor.scrollToHeading === 'function') {
        try { if (S.editor.scrollToHeading(headingId) !== false) scrolledByEditor = true; } catch (_) { /* 忽略 */ }
      }
    }
    let handled = scrolledByEditor || focusedByEditor;
    if (!handled && S.editor) {
      for (const name of ['scrollToHeading', 'jumpToHeading', 'goToHeading', 'focusHeading']) {
        if (typeof S.editor[name] !== 'function') continue;
        try {
          const res = S.editor[name](headingId || idx);
          handled = res !== false;
          if (handled) break;
        } catch (_) { handled = false; }
      }
    }
    if (target) {
      if (!scrolledByEditor) {
        try { target.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (_) { try { target.scrollIntoView(); } catch (__) { /* 忽略 */ } }
      }
      root.querySelectorAll('.is-outline-target').forEach((el) => el.classList.remove('is-outline-target'));
      target.classList.add('is-outline-target');
      if (outlineHitTimer) window.clearTimeout(outlineHitTimer);
      outlineHitTimer = window.setTimeout(() => {
        outlineHitTimer = 0;
        try { target.classList.remove('is-outline-target'); } catch (_) { /* 忽略 */ }
      }, 1000);
      if (!S.readOnly && !focusedByEditor) focusBlockForEditing(target);
    } else if (!handled) {
      toast('未找到对应标题块', 'info');
      return;
    }
    S.activeOutlineIdx = idx;
    updateOutlineActive(idx);
  }

  /* ---------- 草稿与文档切换 ---------- */

  function applyDoc(doc) {
    window.clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    S.current = doc;
    S.draft = draftFromDoc(doc);
    S.baseline = snapshotFromDraft(S.draft);
    S.saveState = 'idle';
    S.savedAt = timeOf(doc.updatedAt) || 0;
    S.saveError = '';
    S.propsOpen = false;
    S.bodyCache.set(doc.path, String(doc.body ?? ''));
    paintWorkspace();
    paintSidebar();
  }

  function applyExternalDocUpdate(normalized) {
    if (!S.current || S.current.path !== normalized.path) {
      applyDoc(normalized);
      return;
    }
    const bodyChanged = normalized.body !== String(S.draft?.body ?? '');
    window.clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    S.current = normalized;
    S.draft = draftFromDoc(normalized);
    S.baseline = snapshotFromDraft(S.draft);
    S.bodyCache.set(normalized.path, normalized.body);
    S.saveState = 'idle';
    S.savedAt = timeOf(normalized.updatedAt) || 0;
    S.saveError = '';
    if (bodyChanged) {
      let applied = false;
      if (S.editor) {
        S.mountingEditor = true;
        try { applied = setEditorMarkdown(normalized.body); } catch (_) { applied = false; }
        S.mountingEditor = false;
      }
      if (applied) {
        /* 已在编辑器中原位更新渲染后的正文，不重建编辑器 */
        if (S.readOnly && S.editor && typeof S.editor.setReadOnly === 'function') {
          try { S.editor.setReadOnly(true); } catch (_) { /* 忽略 */ }
        }
      } else {
        paintWorkspace();
        return;
      }
    }
    syncAllFieldsFromDraft();
    updateMetaUI();
    updateStat();
    refreshDirtyUI();
    if (bodyChanged) {
      refreshOutlineFromEditor();
      paintOutline();
    }
  }

  async function openDoc(path, opts = {}) {
    if (!path) return false;
    const epoch = (openEpoch += 1);
    if (!opts.force && S.current?.path === path) return true;
    if (!opts.skipGuard) {
      const flushed = await flushPendingSave();
      if (!alive || epoch !== openEpoch) return false;
      if (!flushed.ok) return false;
    }
    if (S.saving) {
      await waitForSaving();
      if (!alive || epoch !== openEpoch) return false;
    }
    const raw = await safeGetDoc(path);
    if (!alive || epoch !== openEpoch) return false;
    if (!raw) {
      toast('文档不存在或已被删除', 'error');
      if (S.current?.path === path) {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = 0;
        S.current = null; S.draft = null; S.baseline = null;
        S.bodyCache.delete(path);
        paintWorkspace();
      }
      await loadAllDocs();
      paintSidebar();
      return false;
    }
    const doc = normalizeDoc(raw, path);
    await preloadMedia(doc.body);
    if (!alive || epoch !== openEpoch) return false;
    applyDoc(doc);
    hideBanner();
    return true;
  }

  /* wiki 链接（[[标题]]）渲染为 #/docs?file=<Title>.md，页内直接定位文档 */
  function findDocByFileRef(fileRef) {
    const raw = String(fileRef || '').trim();
    if (!raw) return null;
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch (_) { decoded = raw; }
    const needle = decoded.replace(/\\/g, '/').toLowerCase();
    const base = needle.split('/').pop() || needle;
    const baseNoExt = base.replace(/\.md$/, '');
    const pathOf = (doc) => String(doc.path || '').replace(/\\/g, '/').toLowerCase();
    return S.allDocs.find((doc) => pathOf(doc) === needle)
      || S.allDocs.find((doc) => pathOf(doc).endsWith(`/${base}`))
      || S.allDocs.find((doc) => pathOf(doc).endsWith(`/${baseNoExt}.md`))
      || S.allDocs.find((doc) => String(doc.title || '').toLowerCase() === baseNoExt)
      || S.allDocs.find((doc) => String(doc.title || '').toLowerCase().includes(baseNoExt))
      || null;
  }

  async function openWikiLink(anchor) {
    const href = anchor.getAttribute('href') || '';
    const match = href.match(/[?&]file=([^&]+)/);
    const fileRef = match ? match[1] : '';
    const label = String(anchor.textContent || '').trim();
    const doc = findDocByFileRef(fileRef) || findDocByFileRef(label);
    if (!doc) {
      toast(`未找到文档「${label || fileRef || '未命名'}」`, 'warning');
      return;
    }
    if (doc.path === S.current?.path) return;
    const opened = await openDoc(doc.path);
    if (!opened || !alive) return;
    if ((S.folder !== 'all' && S.folder !== doc.folder)
      || (S.tag && !(doc.tags || []).includes(S.tag))
      || S.query) {
      S.folder = 'all';
      S.tag = '';
      S.query = '';
      const search = root.querySelector('[data-docs-search]');
      if (search) search.value = '';
      await applyFilter();
    }
  }

  /* ---------- 保存 / 冲突 ---------- */

  function buildPayload() {
    const draft = S.draft || {};
    return {
      title: String(draft.title || '').trim(),
      folder: String(draft.folder || '').trim() || 'docs',
      tags: splitTags(draft.tagsText),
      season: String(draft.season || '').trim(),
      status: STATUS_MAP[draft.status] ? draft.status : 'draft',
      body: currentEditorMarkdown(draft.body),
    };
  }

  function syncFieldValue(field, value) {
    const input = root.querySelector(`[data-docs-field="${field}"]`);
    if (input && input.value !== value) input.value = value;
  }

  async function saveCurrent(opts = {}) {
    const auto = Boolean(opts && opts.auto);
    if (!S.current) {
      if (!auto) toast('请先选择或新建一篇文档', 'info');
      return { ok: false, error: '请先选择或新建一篇文档' };
    }
    if (S.saving) return { ok: false, pending: true, error: '正在保存' };
    const payload = buildPayload();
    if (S.draft && payload.body !== String(S.draft.body ?? '')) {
      S.draft.body = payload.body;
      S.bodyCache.set(S.current.path, payload.body);
      updateStat();
    }
    if (!String(payload.title || '').trim()) {
      const fallback = fallbackDocTitle();
      if (S.draft) S.draft.title = fallback;
      syncFieldValue('title', fallback);
      paintMetaRow();
      payload.title = fallback;
    }
    const oldPath = S.current.path;
    const draftAtStart = {
      title: S.draft.title,
      folder: S.draft.folder,
      season: S.draft.season,
    };
    const saveOpts = saveOptionsForDoc(S.current);
    S.saving = true;
    S.saveState = 'saving';
    S.saveError = '';
    window.clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    suppressVault(600);
    refreshDirtyUI();

    let result = null;
    let failure = null;
    const run = (async () => {
      try {
        result = await saveDoc(oldPath, payload, saveOpts);
      } catch (error) {
        failure = error;
      }
    })();
    savePromise = run;
    await run;
    if (savePromise === run) savePromise = null;
    S.saving = false;
    if (!alive) return { ok: false, error: '页面已关闭' };
    if (!S.current || S.current.path !== oldPath) return { ok: false, error: '文档已切换' };
    if (failure) {
      S.saveState = 'error';
      S.saveError = failure?.message || '保存失败，请重试';
      refreshDirtyUI();
      toast(S.saveError, 'error');
      return { ok: false, error: S.saveError, failed: true };
    }

    const conflict = Boolean(result?.conflict);
    const savedPath = String((conflict ? (result?.savedPath || result?.path) : result?.path) || oldPath);
    const baseline = snapshotFromPayload(payload);
    const meta = {
      title: payload.title,
      folder: payload.folder,
      tags: payload.tags,
      season: payload.season,
      status: payload.status,
    };

    /* 归一化草稿中的标题 / 文件夹 / 赛季（去除首尾空白）；保存期间若用户继续编辑，不覆盖新输入 */
    if (S.draft.title === draftAtStart.title) S.draft.title = payload.title;
    if (S.draft.folder === draftAtStart.folder) S.draft.folder = payload.folder;
    if (S.draft.season === draftAtStart.season) S.draft.season = payload.season;
    syncNormalizedField('title', draftAtStart.title, payload.title);
    syncNormalizedField('folder', draftAtStart.folder, payload.folder);
    syncNormalizedField('season', draftAtStart.season, payload.season);

    const entry = result?.entry && typeof result.entry === 'object' ? result.entry : null;
    const fresh = await safeGetDoc(savedPath);
    if (!alive) return { ok: false, error: '页面已关闭' };
    if (savedPath !== oldPath) S.bodyCache.delete(oldPath);
    S.bodyCache.set(savedPath, payload.body);

    /* 以 saveDoc 返回的 entry 为准（rev / 元数据对应本次写入），getDoc 结果仅作补充 */
    const freshDoc = fresh ? normalizeDoc(fresh, savedPath) : null;
    const mergedData = {
      ...S.current.data,
      ...(freshDoc?.data || {}),
      ...(entry?.data && typeof entry.data === 'object' ? entry.data : {}),
      ...meta,
    };
    const nextDoc = {
      ...(freshDoc || S.current),
      path: savedPath,
      rev: entry && entry.rev !== undefined && entry.rev !== null
        ? entry.rev
        : (freshDoc ? freshDoc.rev : S.current.rev),
      updatedAt: entry?.updatedAt || freshDoc?.updatedAt || S.current.updatedAt || new Date().toISOString(),
      body: payload.body,
      data: { ...mergedData, type: 'doc' },
    };

    if (conflict) {
      /* 冲突：本次修改已写入冲突副本，编辑器切换到该副本（原文件保持外部版本） */
      window.clearTimeout(autosaveTimer);
      autosaveTimer = 0;
      applyDoc(nextDoc);
      S.saveState = 'saved';
      S.savedAt = Date.now();
      refreshDirtyUI();
      await loadAllDocs();
      if (!alive) return { ok: false, error: '页面已关闭' };
      paintSidebar();
      refreshDirtyUI();
      openConflictModal({ savedPath, originalPath: oldPath });
      return { ok: false, conflict: true, savedPath, originalPath: oldPath };
    }

    /* 正常保存：局部更新状态与列表，不重建编辑器 DOM（保留焦点 / 选区 / 滚动位置） */
    S.current = nextDoc;
    S.baseline = baseline;
    S.saveState = 'saved';
    S.savedAt = Date.now();
    S.saveError = '';

    if (savedPath !== oldPath) {
      if (S.folder !== 'all' && S.folder !== payload.folder) S.folder = 'all';
      if (S.tag && !payload.tags.includes(S.tag)) S.tag = '';
    }
    hideBanner();
    updateMetaUI();
    updateStat();
    refreshDirtyUI();
    await loadAllDocs({ patchList: true });
    if (!alive) return { ok: false, error: '页面已关闭' };
    refreshOutlineFromEditor();
    paintOutline();
    if (isDirty()) {
      S.saveState = 'dirty';
      scheduleAutosave(600);
    }
    refreshDirtyUI();
    if (savedPath !== oldPath) toast(`已保存并移动 / 重命名为 ${savedPath}`, 'success');
    else if (!auto) toast('已保存', 'success');
    return { ok: true, savedPath, moved: savedPath !== oldPath, conflict: false };
  }

  function openConflictModal({ savedPath, originalPath }) {
    const bodyHTML = `<div class="docs-conflict">
      <div class="notice warning docs-conflict-head">
        ${icon('alert', 17)}
        <div><strong>文件在外部被修改，未覆盖原文件</strong><br>你刚才的修改已保存为冲突副本：<code class="docs-conflict-path">${escapeHTML(savedPath)}</code></div>
      </div>
      <p class="docs-conflict-text">原文件 <code>${escapeHTML(originalPath)}</code> 在你编辑期间被其他程序、同步盘或协作者修改（修订号不一致）。为保护双方内容，系统没有覆盖原文件，而是把你的版本另存为冲突副本，供之后对比合并。</p>
      <ul class="docs-conflict-tips">
        <li>${icon('file', 14)}<span><b>打开冲突副本</b>：继续查看 / 编辑你的版本（编辑器已切换到该副本）。</span></li>
        <li>${icon('refresh', 14)}<span><b>重新加载原文件</b>：读取外部修改后的原文件内容，替换编辑器中的版本（冲突副本仍保留在列表中）。</span></li>
        <li>${icon('gitBranch', 14)}<span><b>协商合并</b>：在 Git / 同步盘中对比两份文件后手动合并，确认无误后可在列表中删除冲突副本。</span></li>
      </ul>
    </div>`;
    pageModalOpen = true;
    openModal({
      title: '保存冲突：已生成冲突副本',
      subtitle: savedPath,
      iconName: 'alert',
      size: 'lg',
      className: 'docs-conflict-modal',
      body: bodyHTML,
      footer: `<button type="button" class="btn ghost" data-conflict-action="dismiss">知道了</button><button type="button" class="btn" data-conflict-action="reload-original">${icon('refresh', 14)}重新加载原文件</button><button type="button" class="btn primary" data-conflict-action="open-copy">${icon('file', 14)}打开冲突副本</button>`,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        el.addEventListener('click', async (event) => {
          const btn = event.target instanceof Element ? event.target.closest('[data-conflict-action]') : null;
          if (!btn) return;
          const action = btn.dataset.conflictAction;
          if (action === 'dismiss') { close(); return; }
          if (action === 'open-copy') {
            close();
            await openDoc(savedPath, { force: true, skipGuard: true });
            return;
          }
          if (action === 'reload-original') {
            btn.disabled = true;
            btn.classList.add('is-loading');
            btn.innerHTML = `${icon('refresh', 14)}正在重新加载…`;
            await safeRefreshVault();
            close();
            await openDoc(originalPath, { force: true, skipGuard: true });
          }
        });
      },
    });
  }

  /* ---------- 删除 ---------- */

  async function deleteCurrent() {
    if (!S.current) return;
    if (S.saving) {
      await waitForSaving();
      if (!alive || S.saving) return;
    }
    const path = S.current.path;
    const title = String(S.draft?.title || S.current.data?.title || '未命名文档');
    pageModalOpen = true;
    const ok = await confirmDialog({
      title: '删除文档',
      subtitle: path,
      iconName: 'trash',
      danger: true,
      message: `确定删除「${title}」吗？将删除文件 ${path}，此操作无法撤销。`,
      confirmText: '删除文档',
      cancelText: '取消',
    });
    pageModalOpen = false;
    if (!ok || !alive) return;

    const idx = S.docs.findIndex((doc) => doc.path === path);
    const nextPath = (S.docs[idx + 1] || S.docs[idx - 1] || {}).path || '';
    suppressVault(600);
    try {
      await deleteDoc(path);
    } catch (error) {
      toast(error?.message || '删除失败', 'error');
      return;
    }
    if (!alive) return;
    toast(`已删除「${title}」`, 'success');
    window.clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    S.propsOpen = false;
    S.bodyCache.delete(path);
    S.current = null; S.draft = null; S.baseline = null;
    S.saveState = 'idle';
    S.savedAt = 0;
    S.saveError = '';
    await loadAllDocs();
    if (!alive) return;
    paintAll();
    if (S.allDocs.length) {
      if (!S.docs.length) {
        /* 删除后当前筛选已无文档：清除筛选，避免选中列表里看不到的文档 */
        S.folder = 'all';
        S.tag = '';
        S.query = '';
        const search = root.querySelector('[data-docs-search]');
        if (search) search.value = '';
        await applyFilter();
        if (!alive) return;
      }
      const target = (nextPath && S.docs.find((doc) => doc.path === nextPath)) || S.docs[0] || S.allDocs[0];
      if (target) await openDoc(target.path, { force: true, skipGuard: true });
    }
  }

  /* ---------- 新建文档 ---------- */

  async function handleNew() {
    const flushed = await flushPendingSave();
    if (!alive || !flushed.ok) return;
    openCreateModal();
  }

  function openCreateModal() {
    const folderOptions = FOLDER_SUGGESTIONS.map((folder) => `<option value="${escapeHTML(folder)}"${folder === 'docs' ? ' selected' : ''}>${escapeHTML(folder)}</option>`).join('');
    const statusOptions = STATUS_OPTIONS.map((item) => `<option value="${item.value}"${item.value === 'draft' ? ' selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
    const templateOptions = TEMPLATES.map((item) => `<option value="${item.value}">${escapeHTML(item.label)}</option>`).join('');
    const bodyHTML = `<form id="docs-create-form" class="docs-create-form" novalidate>
      <div class="form-grid">
        <div class="field full" data-field-wrap="title">
          <label class="field-label" for="docs-new-title"><span>标题<span class="req">*</span></span><span class="hint">同时用于生成文件名</span></label>
          <input class="input" id="docs-new-title" name="title" type="text" maxlength="120" placeholder="例如：2027 赛季第一次例会纪要" autocomplete="off" autofocus>
          <div class="field-error">请填写文档标题</div>
        </div>
        <div class="field">
          <label class="field-label" for="docs-new-folder"><span>文件夹</span></label>
          <select class="select" id="docs-new-folder" name="folder">
            ${folderOptions}
            <option value="__custom">自定义…</option>
          </select>
        </div>
        <div class="field" data-docs-custom-folder hidden>
          <label class="field-label" for="docs-new-folder-custom"><span>自定义文件夹</span><span class="hint">如 notes / 2027</span></label>
          <input class="input" id="docs-new-folder-custom" name="customFolder" type="text" maxlength="60" placeholder="输入文件夹名" autocomplete="off">
        </div>
        <div class="field">
          <label class="field-label" for="docs-new-status"><span>状态</span></label>
          <select class="select" id="docs-new-status" name="status">${statusOptions}</select>
        </div>
        <div class="field">
          <label class="field-label" for="docs-new-tags"><span>标签</span><span class="hint">逗号分隔，可选</span></label>
          <input class="input" id="docs-new-tags" name="tags" type="text" placeholder="会议, 电控" autocomplete="off">
        </div>
        <div class="field full">
          <label class="field-label" for="docs-new-template"><span>模板</span><span class="hint">创建后仍可自由编辑</span></label>
          <select class="select" id="docs-new-template" name="template">${templateOptions}</select>
          <div class="docs-template-desc" data-docs-template-desc>${escapeHTML(TEMPLATES[0].desc)}</div>
        </div>
      </div>
    </form>`;
    const footer = `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="docs-create-form" class="btn primary" data-docs-create-submit>${icon('plus', 15)}创建文档</button>`;

    pageModalOpen = true;
    openModal({
      title: '新建文档',
      subtitle: '选择模板生成规范结构，创建后可继续编辑',
      iconName: 'file',
      size: 'lg',
      className: 'docs-create-modal',
      body: bodyHTML,
      footer,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        const form = el.querySelector('#docs-create-form');
        const titleInput = el.querySelector('#docs-new-title');
        const titleWrap = titleInput.closest('.field');
        const folderSelect = el.querySelector('#docs-new-folder');
        const customWrap = el.querySelector('[data-docs-custom-folder]');
        const customInput = el.querySelector('#docs-new-folder-custom');
        const statusSelect = el.querySelector('#docs-new-status');
        const tagsInput = el.querySelector('#docs-new-tags');
        const templateSelect = el.querySelector('#docs-new-template');
        const templateDesc = el.querySelector('[data-docs-template-desc]');
        const submitBtn = el.querySelector('[data-docs-create-submit]');
        const submitHTML = submitBtn.innerHTML;
        let busy = false;

        titleInput.addEventListener('input', () => titleWrap.classList.remove('invalid'));
        folderSelect.addEventListener('change', () => {
          const custom = folderSelect.value === '__custom';
          customWrap.hidden = !custom;
          if (custom) customInput.focus();
        });
        templateSelect.addEventListener('change', () => {
          const tpl = TEMPLATES.find((item) => item.value === templateSelect.value) || TEMPLATES[0];
          if (templateDesc) templateDesc.textContent = tpl.desc;
        });

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (busy) return;
          const title = titleInput.value.trim();
          if (!title) {
            titleWrap.classList.add('invalid');
            titleInput.focus();
            return;
          }
          let folder = folderSelect.value === '__custom' ? customInput.value.trim() : folderSelect.value;
          folder = folder || 'docs';
          const tags = splitTags(tagsInput.value);
          const payload = {
            title,
            folder,
            template: templateSelect.value,
            tags,
            season: '',
            status: STATUS_MAP[statusSelect.value] ? statusSelect.value : 'draft',
            content: '',
          };
          busy = true;
          submitBtn.disabled = true;
          submitBtn.classList.add('is-loading');
          submitBtn.innerHTML = `${icon('refresh', 15)}创建中…`;
          let created = null;
          let failure = null;
          suppressVault(800);
          try {
            created = await createDoc(payload);
          } catch (error) {
            failure = error;
          }
          if (!alive) return;
          if (failure) {
            busy = false;
            submitBtn.disabled = false;
            submitBtn.classList.remove('is-loading');
            submitBtn.innerHTML = submitHTML;
            toast(failure?.message || '创建文档失败', 'error');
            return;
          }
          const newPath = typeof created === 'string' ? created : String(created?.path || '');
          close();
          toast(`已创建「${title}」`, 'success');
          /* 清掉会隐藏新文档的筛选条件 */
          if (S.folder !== 'all' && S.folder !== folder) S.folder = 'all';
          if (S.tag && !tags.includes(S.tag)) S.tag = '';
          if (S.query) {
            S.query = '';
            const search = root.querySelector('[data-docs-search]');
            if (search) search.value = '';
          }
          await loadAllDocs();
          if (!alive) return;
          if (!root.querySelector('.docs-layout')) paintAll();
          else paintSidebar();
          if (newPath) {
            await openDoc(newPath, { force: true, skipGuard: true });
          }
          if (!alive) return;
          if (newPath && S.allDocs.length && !S.docs.some((doc) => doc.path === newPath)) {
            await applyFilter();
          }
        });
      },
    });
  }

  /* ---------- 重命名 / 移动 ---------- */

  function openMoveModal() {
    if (!S.current) return;
    const currentPath = S.current.path;
    const currentTitle = String(S.current.data?.title || '');
    const currentFolder = String(S.current.data?.folder || 'docs');
    const folderDatalist = FOLDER_SUGGESTIONS.map((folder) => `<option value="${escapeHTML(folder)}"></option>`).join('');
    const bodyHTML = `<form id="docs-move-form" class="docs-move-form" novalidate>
      <div class="docs-move-current">${icon('file', 14)}<span class="docs-move-label">当前路径</span><code>${escapeHTML(currentPath)}</code></div>
      <div class="form-grid">
        <div class="field full" data-field-wrap="title">
          <label class="field-label" for="docs-move-title"><span>标题<span class="req">*</span></span><span class="hint">仅更新标题元数据，不改变文件路径以免破坏链接</span></label>
          <input class="input" id="docs-move-title" type="text" maxlength="120" value="${escapeHTML(S.draft.title)}" autocomplete="off" autofocus>
          <div class="field-error">请填写文档标题</div>
        </div>
        <div class="field full">
          <label class="field-label" for="docs-move-folder"><span>文件夹</span><span class="hint">选择或输入新文件夹以移动</span></label>
          <input class="input" id="docs-move-folder" type="text" list="docs-move-folders" maxlength="60" value="${escapeHTML(S.draft.folder)}" placeholder="docs" autocomplete="off" spellcheck="false">
          <datalist id="docs-move-folders">${folderDatalist}</datalist>
        </div>
      </div>
      <p class="docs-move-note">${icon('info', 13)}<span>修改标题仅更新文档标题元数据，不改变文件路径以免破坏链接；调整文件夹可移动文件位置${S.storage?.kind === 'folder' ? '，本地文件夹中的真实 .md 文件也会被移动' : ''}。</span></p>
    </form>`;
    pageModalOpen = true;
    openModal({
      title: '重命名 / 移动文档',
      subtitle: currentPath,
      iconName: 'edit',
      className: 'docs-move-modal',
      body: bodyHTML,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="docs-move-form" class="btn primary">${icon('save', 15)}保存并移动</button>`,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        const form = el.querySelector('#docs-move-form');
        const titleInput = el.querySelector('#docs-move-title');
        const folderInput = el.querySelector('#docs-move-folder');
        const wrap = titleInput.closest('.field');
        titleInput.addEventListener('input', () => wrap.classList.remove('invalid'));
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          const title = titleInput.value.trim();
          const folder = folderInput.value.trim() || 'docs';
          if (!title) {
            wrap.classList.add('invalid');
            titleInput.focus();
            return;
          }
          const unchanged = title === currentTitle && folder === currentFolder;
          close();
          if (unchanged) {
            toast('标题与文件夹没有变化', 'info');
            return;
          }
          S.draft.title = title;
          S.draft.folder = folder;
          syncFieldValue('title', title);
          syncFieldValue('folder', folder);
          paintMetaRow();
          refreshDirtyUI();
          void saveCurrent();
        });
      },
    });
  }

  /* ---------- 下载 / 复制 / 导出 ---------- */

  function buildMarkdownText() {
    if (!S.current) return '';
    const draft = S.draft;
    const base = S.current.data || {};
    const ordered = {
      type: 'doc',
      title: String(draft.title || '').trim() || base.title || '未命名文档',
      folder: String(draft.folder || '').trim() || 'docs',
      tags: splitTags(draft.tagsText),
      status: STATUS_MAP[draft.status] ? draft.status : 'draft',
      season: String(draft.season || '').trim(),
    };
    if (base.createdAt) ordered.createdAt = base.createdAt;
    if (base.updatedAt) ordered.updatedAt = base.updatedAt;
    if (base.updatedBy) ordered.updatedBy = base.updatedBy;
    for (const [key, value] of Object.entries(base)) {
      if (!(key in ordered) && key !== 'body' && value !== undefined) ordered[key] = value;
    }
    const body = currentEditorMarkdown(draft.body);
    try {
      const out = stringifyFrontmatter(ordered, body);
      if (typeof out === 'string' && out.trim()) return out;
    } catch (_) { /* 回退到手工序列化 */ }
    const lines = Object.entries(ordered)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => {
        if (Array.isArray(value)) return `${key}: [${value.map((item) => JSON.stringify(String(item))).join(', ')}]`;
        if (typeof value === 'string' && /^[A-Za-z0-9_./-]+$/.test(value)) return `${key}: ${value}`;
        return `${key}: ${JSON.stringify(value)}`;
      });
    return `---\n${lines.join('\n')}\n---\n\n${body}`;
  }

  function downloadCurrent() {
    if (!S.current) return;
    const text = buildMarkdownText();
    const title = String(S.draft.title || '').trim() || fileNameFromPath(S.current.path) || 'document';
    let base = title;
    try { base = safeFileName(title) || title; } catch (_) { /* 保留原标题 */ }
    const filename = /\.md$/i.test(base) ? base : `${base}.md`;
    try {
      downloadText(filename, text, 'text/markdown;charset=utf-8');
      toast(`已开始下载 ${filename}`, 'success');
    } catch (error) {
      toast(error?.message || '下载失败', 'error');
    }
  }

  async function copyCurrent() {
    if (!S.current) return;
    await copyText(buildMarkdownText(), '已复制 Markdown 到剪贴板');
  }

  async function exportAll() {
    if (S.exporting) return;
    S.exporting = true;
    const btn = root.querySelector('[data-docs-export-btn]');
    const originalHTML = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-loading');
      btn.innerHTML = `${icon('refresh', 15)}<span>导出中…</span>`;
    }
    try {
      const files = await exportAllFiles();
      const list = (Array.isArray(files) ? files : [])
        .filter((file) => file && typeof file === 'object')
        .map((file) => ({ path: String(file.path || 'file.md'), content: String(file.content ?? '') }));
      if (!list.length) {
        toast('没有可导出的文件', 'info');
        return;
      }
      if (list.length > MERGE_EXPORT_THRESHOLD) {
        const date = todayISO().replaceAll('-', '');
        const filename = `rm-vault-export-${date}.md`;
        const sections = list.map((file) => `# 文件: ${file.path}\n\n${file.content.replace(/\s+$/, '')}`).join('\n\n---\n\n');
        const text = `# RoboMonitor · Vault 导出归档\n\n> 导出日期：${todayISO()} · 文件数：${list.length} · 合并为单文件保存；可按「# 文件: 路径」拆分或直接留档。\n\n---\n\n${sections}\n`;
        downloadText(filename, text, 'text/markdown;charset=utf-8');
        toast(`文件较多（${list.length} 个），已合并导出为 ${filename}`, 'success', { duration: 6000 });
      } else {
        const baseNames = list.map((file) => file.path.replace(/\\/g, '/').split('/').pop() || 'file.md');
        const counts = new Map();
        for (const name of baseNames) counts.set(name, (counts.get(name) || 0) + 1);
        let done = 0;
        for (let i = 0; i < list.length; i += 1) {
          if (!alive) break;
          const file = list[i];
          const base = baseNames[i];
          const name = (counts.get(base) || 0) > 1 ? file.path.replace(/\\/g, '/').replaceAll('/', '__') : base;
          downloadText(name, file.content, 'text/markdown;charset=utf-8');
          done += 1;
          if (i < list.length - 1) await sleep(EXPORT_INTERVAL_MS);
        }
        if (alive) toast(`已导出 ${done} 个文件（逐个下载，间隔 ${EXPORT_INTERVAL_MS}ms）`, 'success', { duration: 5000 });
      }
    } catch (error) {
      toast(error?.message || '导出失败，请重试', 'error');
    } finally {
      S.exporting = false;
      if (alive && btn) {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        btn.innerHTML = originalHTML;
      }
    }
  }

  /* ---------- 导入 Markdown（选择文件 / 拖拽） ---------- */

  function triggerImport() {
    const input = root.querySelector('[data-docs-file]');
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function importFiles(fileList) {
    if (S.importing) return;
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const flushed = await flushPendingSave();
    if (!alive || !flushed.ok) return;
    S.importing = true;
    suppressVault(800);
    const payload = [];
    const errors = [];
    for (const file of files) {
      const name = String(file?.name || '未命名.md');
      if (Number(file?.size) > MAX_IMPORT_BYTES) { errors.push(`${name}（超过 5 MB）`); continue; }
      const typeOk = /\.(md|markdown|txt)$/i.test(name) || /^text\/(markdown|plain|x-markdown)$/i.test(String(file?.type || ''));
      if (!typeOk) { errors.push(`${name}（仅支持 .md / .markdown / .txt）`); continue; }
      let text = '';
      try {
        text = await readFileText(file);
      } catch (_) {
        errors.push(`${name}（读取失败）`);
        continue;
      }
      if (!text || !text.trim()) { errors.push(`${name}（空文件）`); continue; }
      if (looksBinary(text)) { errors.push(`${name}（不是文本文件）`); continue; }
      payload.push({ name, text });
    }

    try {
      if (!payload.length) {
        toast(`无法导入：${errors.slice(0, 3).join('、')}${errors.length > 3 ? ' 等' : ''}`, 'error', { duration: 6000 });
        return;
      }
      const res = await importMarkdownFiles(payload);
      if (!alive) return;
      const imported = (Array.isArray(res?.imported) ? res.imported : [])
        .map((item) => (typeof item === 'string' ? item : String(item?.path || '')))
        .filter(Boolean);
      const skipped = Array.isArray(res?.skipped) ? res.skipped : [];
      if (imported.length) toast(`已导入 ${imported.length} 篇 Markdown`, 'success');
      else toast('没有导入任何文件', 'warning');
      if (skipped.length) {
        toast(`已跳过 ${skipped.length} 项：${skipped.slice(0, 3).map(skippedLabel).join('、')}${skipped.length > 3 ? ' 等' : ''}`, 'warning', { duration: 6000 });
      }
      if (errors.length) {
        toast(`未能导入 ${errors.length} 个文件：${errors.slice(0, 3).join('、')}${errors.length > 3 ? ' 等' : ''}`, 'error', { duration: 6000 });
      }
      if (!imported.length) {
        await loadAllDocs();
        if (alive) paintSidebar();
        return;
      }
      const firstPath = imported[0];
      await loadAllDocs();
      if (!alive) return;
      const target = S.allDocs.find((doc) => doc.path === firstPath);
      if (target) {
        if (S.folder !== 'all' && S.folder !== target.folder) S.folder = 'all';
        if (S.tag && !(target.tags || []).includes(S.tag)) S.tag = '';
        if (S.query) {
          S.query = '';
          const search = root.querySelector('[data-docs-search]');
          if (search) search.value = '';
        }
      }
      await applyFilter();
      if (!alive) return;
      if (!root.querySelector('.docs-layout')) paintAll();
      else paintSidebar();
      await openDoc(firstPath, { force: true, skipGuard: true });
    } catch (error) {
      toast(error?.message || '导入失败，请重试', 'error');
    } finally {
      S.importing = false;
    }
  }

  /* ---------- 从现有平台数据生成归档 ---------- */

  async function seedArchive() {
    if (S.seeding) return;
    const flushed = await flushPendingSave();
    if (!alive || !flushed.ok) return;
    S.seeding = true;
    suppressVault(1000);
    try {
      const source = ctx?.state?.rawData || ctx?.state?.data || {};
      const res = await seedFromLegacy(source);
      if (!alive) return;
      const created = Array.isArray(res?.created) ? res.created : [];
      const skipped = Array.isArray(res?.skipped) ? res.skipped : [];
      if (created.length) {
        toast(`已生成 ${created.length} 篇归档文档${skipped.length ? `，跳过 ${skipped.length} 项` : ''}`, 'success', { duration: 5200 });
      } else if (skipped.length) {
        toast(`没有新文档：${skipped.length} 项已存在或跳过`, 'info');
      } else {
        toast('没有可从现有平台数据生成的内容', 'info');
      }
      const preferredPath = firstPathOf(created);
      await loadAllDocs();
      if (!alive) return;
      paintAll();
      if (S.allDocs.length) {
        const target = (preferredPath && S.docs.find((doc) => doc.path === preferredPath)) || S.docs[0] || S.allDocs[0];
        if (target) await openDoc(target.path, { force: true, skipGuard: true });
      }
    } catch (error) {
      toast(error?.message || '从现有数据生成归档失败', 'error');
    } finally {
      S.seeding = false;
    }
  }

  /* ---------- 存储说明 / 切换弹窗 ---------- */

  function storageModalHTML(info, supports) {
    const kind = info?.kind || 'browser';
    const isFolder = kind === 'folder';
    const label = storageDisplayLabel(info);
    let kindNote = isFolder
      ? '真实 .md 文件保存在你选择的本地文件夹'
      : (kind === 'memory'
        ? '当前浏览器限制了本地存储，刷新后数据可能丢失，请及时导出备份'
        : '文档保存在本机浏览器（IndexedDB / localStorage），零服务器依赖');
    if (!isFolder && info?.pendingFolderName) {
      kindNote += `；上次使用的本地文件夹「${info.pendingFolderName}」等待授权，重新选择该文件夹即可恢复`;
    }
    const pillText = isFolder ? '本地文件夹 Vault' : (kind === 'memory' ? '临时存储' : '浏览器存储');
    return `<div class="docs-storage">
      <div class="docs-storage-current">
        <div class="docs-storage-glyph">${icon(isFolder ? 'folder' : (kind === 'memory' ? 'database' : 'hardDrive'), 20)}</div>
        <div class="docs-storage-current-main">
          <div class="docs-storage-kicker">当前存储</div>
          <div class="docs-storage-name">${escapeHTML(label)}${info?.folderName ? `<span class="docs-storage-folder">${escapeHTML(info.folderName)}</span>` : ''}</div>
          <div class="docs-storage-sub">${escapeHTML(kindNote)}</div>
        </div>
        <span class="docs-storage-pill${isFolder ? ' folder' : ''}">${escapeHTML(pillText)}</span>
      </div>
      <div class="docs-storage-options">
        <section class="docs-storage-option">
          <div class="docs-storage-option-head">${icon('hardDrive', 16)}<b>① 浏览器本地存储</b><span class="docs-storage-tag">默认 · 零服务器</span></div>
          <p>文档保存在当前浏览器里，无需服务器与网络，打开页面即可书写。清除站点数据、更换浏览器或设备前，请先「导出全部」备份。</p>
        </section>
        <section class="docs-storage-option">
          <div class="docs-storage-option-head">${icon('folder', 16)}<b>② 选择本地文件夹</b><span class="docs-storage-tag">File System Access API · Chrome / Edge</span></div>
          <p>每篇文档都是真实的 <code>.md</code> 文件，直接保存在你选择的文件夹中。把文件夹放进 OneDrive、坚果云、Git 仓库或 Syncthing 同步目录，多台设备各自读写，天然去中心化；没有中心服务器也能协作。</p>
          ${supports ? '' : `<div class="docs-storage-warn">${icon('alert', 13)}<span>当前浏览器不支持 File System Access API，请使用 Chrome / Edge 桌面版；仍可使用浏览器存储与导出 / 导入迁移。</span></div>`}
        </section>
        <section class="docs-storage-option">
          <div class="docs-storage-option-head">${icon('download', 16)}<b>③ 导出 / 导入 Markdown 迁移</b><span class="docs-storage-tag">跨设备 · 离线备份</span></div>
          <p>「导出全部」会逐个下载文件（间隔 150ms 避免被浏览器拦截），文件超过 15 个时合并为一个 <code>rm-vault-export-YYYYMMDD.md</code> 归档；在另一台设备用「导入 Markdown」即可恢复。文档是纯文本，任何时候都不会被锁定。</p>
        </section>
      </div>
      <div class="notice warning docs-storage-conflict">
        ${icon('gitBranch', 16)}
        <div><strong>冲突处理策略</strong><br>保存时若发现文件已被外部修改（修订号不一致），系统<strong>不会覆盖原文件</strong>，而是把你的修改写入同目录的 <code>.conflict-时间.md</code> 冲突副本（列表中标记为「冲突副本」），供协商合并；确认无误后可在列表中删除冲突副本。配合 Git / 同步盘协作时，也可把冲突副本作为合并素材。</div>
      </div>
      <div class="docs-storage-facts">
        <span>${icon('file', 13)}当前文档：${S.allDocs.length} 篇</span>
        <span>${icon('lock', 13)}数据只保存在本机或你选择的文件夹，不上传服务器</span>
      </div>
    </div>`;
  }

  async function openStorageModal() {
    S.storage = await safeStorageInfo();
    if (!alive) return;
    const info = S.storage;
    const kind = info?.kind || 'browser';
    let supports = info?.supportsFolder;
    if (supports === undefined || supports === null) {
      try { supports = Boolean(isFolderSupported()); } catch (_) { supports = false; }
    }
    supports = Boolean(supports);
    pageModalOpen = true;
    openModal({
      title: '存储与去中心化归档',
      subtitle: '文件即数据 · 文档保存在本机或你选择的同步文件夹',
      iconName: storageIcon(info),
      size: 'lg',
      className: 'docs-storage-modal',
      body: storageModalHTML(info, supports),
      footer: `<button type="button" class="btn ghost" data-modal-close>关闭</button>
        <button type="button" class="btn" data-storage-action="refresh">${icon('refresh', 14)}刷新文件</button>
        <button type="button" class="btn" data-storage-action="browser"${kind === 'browser' ? ' disabled' : ''}>${icon('hardDrive', 14)}改用浏览器存储</button>
        <button type="button" class="btn primary" data-storage-action="folder"${supports ? '' : ' disabled'}>${icon('folder', 14)}选择本地文件夹</button>`,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        el.addEventListener('click', async (event) => {
          const btn = event.target instanceof Element ? event.target.closest('[data-storage-action]') : null;
          if (!btn || btn.disabled) return;
          const action = btn.dataset.storageAction;
          const originalHTML = btn.innerHTML;
          const restore = () => {
            btn.disabled = false;
            btn.classList.remove('is-loading');
            btn.innerHTML = originalHTML;
          };

          if (action === 'folder') {
            if (!supports) {
              toast('当前浏览器不支持本地文件夹，请使用 Chrome / Edge 桌面版', 'warning');
              return;
            }
            if (isDirty()) {
              close();
              const flushed = await flushPendingSave();
              if (!alive || !flushed.ok) return;
            }
            if (!alive) return;
            btn.disabled = true;
            btn.classList.add('is-loading');
            btn.innerHTML = `${icon('refresh', 14)}等待选择文件夹…`;
            suppressVault(1000);
            try {
              const chosen = await chooseFolderVault();
              const folderName = chosen?.folderName || '';
              toast(folderName ? `已切换到本地文件夹 · ${folderName}` : '已切换到本地文件夹 Vault', 'success');
              close();
              await reloadAll({ resetFilters: true });
            } catch (error) {
              restore();
              const message = describeFolderError(error);
              const canceled = error?.code === 'CANCELLED' || error?.name === 'AbortError' || /取消/.test(message);
              toast(message, canceled ? 'info' : 'error');
            }
            return;
          }

          if (action === 'browser') {
            if ((S.storage?.kind || 'browser') === 'browser') return;
            if (isDirty()) {
              close();
              const flushed = await flushPendingSave();
              if (!alive || !flushed.ok) return;
            }
            if (!alive) return;
            btn.disabled = true;
            btn.classList.add('is-loading');
            btn.innerHTML = `${icon('refresh', 14)}切换中…`;
            suppressVault(1000);
            try {
              await useBrowserVault();
              toast('已改用浏览器存储', 'success');
              close();
              await reloadAll({ resetFilters: true });
            } catch (error) {
              restore();
              toast(error?.message || '切换存储失败，请重试', 'error');
            }
            return;
          }

          if (action === 'refresh') {
            btn.disabled = true;
            btn.classList.add('is-loading');
            btn.innerHTML = `${icon('refresh', 14)}刷新中…`;
            suppressVault(400);
            try {
              await refreshVault();
            } catch (error) {
              restore();
              toast(error?.message || '刷新失败，请重试', 'error');
              return;
            }
            close();
            await syncFromVault({ manual: true });
          }
        });
      },
    });
  }

  /* ---------- 外部变更 / 同步 ---------- */

  function showBanner(text, opts = {}) {
    const el = root.querySelector('[data-docs-banner]');
    if (!el) return;
    el.className = `docs-banner${opts.tone ? ` ${opts.tone}` : ''}`;
    el.innerHTML = `${icon(opts.icon || 'alert', 15)}<span class="docs-banner-text">${escapeHTML(text)}</span>${opts.action ? `<button type="button" class="btn sm" data-docs-action="${escapeHTML(opts.action)}">${escapeHTML(opts.actionLabel || '处理')}</button>` : ''}<button type="button" class="icon-btn sm" data-docs-action="dismiss-banner" aria-label="关闭提示">${icon('close', 14)}</button>`;
    el.hidden = false;
  }

  function hideBanner() {
    const el = root.querySelector('[data-docs-banner]');
    if (!el) return;
    el.hidden = true;
    el.innerHTML = '';
  }

  function scheduleVaultSync(delay = 120) {
    if (!alive) return;
    window.clearTimeout(vaultTimer);
    vaultTimer = window.setTimeout(() => {
      vaultTimer = 0;
      if (!alive) return;
      const wait = S.suppressVault - Date.now();
      if (wait > 0) { scheduleVaultSync(wait + 60); return; }
      void syncFromVault({ manual: false });
    }, delay);
  }

  async function syncFromVault(opts = {}) {
    const manual = Boolean(opts.manual);
    if (!alive || S.saving) return;
    if (syncBusy) {
      if (!manual) scheduleVaultSync(200);
      return;
    }
    syncBusy = true;
    try {
      await loadAllDocs();
      if (!alive) return;
      if (S.loadError) { paintAll(); return; }

      if (!S.current) {
        if (!S.allDocs.length || !root.querySelector('.docs-layout')) paintAll();
        else paintSidebar();
        if (S.allDocs.length) {
          const target = S.docs[0] || S.allDocs[0];
          if (target) await openDoc(target.path, { force: true, skipGuard: true });
        }
        if (manual) toast('已刷新文件列表', 'success');
        return;
      }

      syncDraftBodyFromEditor();
      if (isDirty()) {
        paintSidebar();
        showBanner(
          manual
            ? '已刷新文件列表。当前文档有未保存的修改，未重新加载编辑器内容。'
            : '检测到外部文件变化。当前文档有未保存的修改，未覆盖编辑器内容；保存时会生成冲突副本。',
          { tone: 'warning', action: 'reload-current', actionLabel: '重新加载当前文档' },
        );
        if (manual) toast('已刷新文件列表（未保存修改已保留）', 'info');
        return;
      }

      const path = S.current.path;
      const fresh = await safeGetDoc(path);
      if (!alive) return;
      if (!fresh) {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = 0;
        S.current = null; S.draft = null; S.baseline = null;
        S.saveState = 'idle';
        S.savedAt = 0;
        S.saveError = '';
        S.bodyCache.delete(path);
        paintAll();
        if (S.allDocs.length) {
          const target = S.docs[0] || S.allDocs[0];
          if (target) await openDoc(target.path, { force: true, skipGuard: true });
        }
        hideBanner();
        toast('当前文档已在外部被删除或移动', 'warning');
        return;
      }
      const normalized = normalizeDoc(fresh, path);
      const changed = String(normalized.rev) !== String(S.current.rev)
        || normalized.body !== S.current.body
        || JSON.stringify(normalized.data) !== JSON.stringify(S.current.data);
      if (changed) {
        /* 外部修改（当前无未保存修改）：原位更新编辑器内容 / 元信息 / 大纲与列表，不重建编辑器 */
        await preloadMedia(normalized.body);
        if (!alive) return;
        applyExternalDocUpdate(normalized);
        paintSidebar();
        showBanner('检测到外部修改，已重新加载当前文档内容。', { tone: 'info', icon: 'info' });
        if (manual) toast('已刷新并同步外部修改', 'success');
      } else {
        paintSidebar();
        hideBanner();
        if (manual) toast('已是最新，文件列表已刷新', 'success');
      }
    } finally {
      syncBusy = false;
    }
  }

  async function reloadCurrentFromBanner() {
    if (!S.current) { hideBanner(); return; }
    const path = S.current.path;
    syncDraftBodyFromEditor();
    if (isDirty()) {
      pageModalOpen = true;
      const ok = await confirmDialog({
        title: '重新加载当前文档',
        subtitle: path,
        message: '重新加载会读取存储中的最新版本并覆盖编辑器内容，未保存的修改将丢失。确定继续吗？',
        confirmText: '重新加载',
        cancelText: '取消',
        iconName: 'refresh',
        danger: true,
      });
      pageModalOpen = false;
      if (!ok || !alive) return;
    }
    await safeRefreshVault();
    if (!alive) return;
    await openDoc(path, { force: true, skipGuard: true });
    hideBanner();
  }

  async function manualRefresh() {
    if (S.refreshing) return;
    S.refreshing = true;
    suppressVault(400);
    try {
      await refreshVault();
    } catch (error) {
      S.refreshing = false;
      toast(error?.message || '刷新失败，请重试', 'error');
      return;
    }
    try {
      await syncFromVault({ manual: true });
    } finally {
      S.refreshing = false;
    }
  }

  /* ---------- 其他文件（Vault 轻量文件管理） ---------- */

  async function listOtherFiles() {
    let files = [];
    try {
      const res = await listFiles();
      files = Array.isArray(res) ? res : [];
    } catch (_) {
      return [];
    }
    const known = new Set(S.allDocs.map((doc) => doc.path));
    const out = [];
    for (const raw of files) {
      const item = typeof raw === 'string' ? { path: raw } : (raw && typeof raw === 'object' ? raw : null);
      if (!item) continue;
      const path = String(item.path || item.name || '').trim();
      if (!path || known.has(path)) continue;
      const content = typeof item.content === 'string' ? item.content : '';
      let size = Number(item.size) || 0;
      if (!size && content) {
        try { size = new TextEncoder().encode(content).length; } catch (_) { size = content.length; }
      }
      out.push({
        path,
        name: String(item.name || path.replace(/\\/g, '/').split('/').pop() || path),
        content,
        size,
        updatedAt: item.updatedAt || item.mtime || '',
      });
    }
    return out;
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  async function openOtherFilesModal() {
    const files = await listOtherFiles();
    if (!alive) return;
    if (!files.length) {
      toast('没有其他文件；所有文档都已在左侧列表中管理', 'info');
      return;
    }
    const rows = files.map((file) => `<li class="docs-other-row" data-docs-other-row="${escapeHTML(file.path)}">
      <span class="docs-other-ico">${icon('file', 15)}</span>
      <span class="docs-other-main"><span class="docs-other-name">${escapeHTML(file.name)}</span><span class="docs-other-meta">${escapeHTML(file.path)}${file.size ? ` · ${escapeHTML(formatSize(file.size))}` : ''}</span></span>
      <span class="docs-other-actions">
        <button type="button" class="btn sm" data-other-action="download" title="下载该文件">${icon('download', 12)}下载</button>
        <button type="button" class="btn sm" data-other-action="rename">${icon('edit', 12)}重命名</button>
        <button type="button" class="btn sm danger" data-other-action="delete">${icon('trash', 12)}删除</button>
      </span>
    </li>`).join('');
    pageModalOpen = true;
    openModal({
      title: '其他文件管理',
      subtitle: `Vault 中不在文档列表里的 ${files.length} 个文件（如 team.md、tasks / members / vehicles 归档或其他 .md 文件）`,
      iconName: 'folder',
      size: 'lg',
      className: 'docs-other-modal',
      body: `<div class="docs-other"><p class="docs-other-note">${icon('info', 13)}<span>这些文件不在文档列表中，可在此下载、重命名或删除；删除后无法撤销。</span></p><ul class="docs-other-list">${rows}</ul></div>`,
      footer: `<button type="button" class="btn ghost" data-modal-close>关闭</button>`,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        el.addEventListener('click', async (event) => {
          const btn = event.target instanceof Element ? event.target.closest('[data-other-action]') : null;
          if (!btn || btn.disabled) return;
          const row = btn.closest('[data-docs-other-row]');
          const path = row?.dataset.docsOtherRow || '';
          const item = files.find((file) => file.path === path);
          if (!item) return;
          const action = btn.dataset.otherAction;
          if (action === 'download') {
            const mime = /\.(md|markdown)$/i.test(item.name) ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
            try {
              downloadText(item.name, item.content, mime);
              toast(`已开始下载 ${item.name}`, 'success');
            } catch (error) {
              toast(error?.message || '下载失败', 'error');
            }
            return;
          }
          if (action === 'rename') {
            close();
            openRenameOtherModal(item);
            return;
          }
          if (action === 'delete') {
            close();
            pageModalOpen = true;
            const ok = await confirmDialog({
              title: '删除文件',
              subtitle: item.path,
              iconName: 'trash',
              danger: true,
              message: `确定删除「${item.name}」吗？此操作会从 Vault 中移除该文件，无法撤销。`,
              confirmText: '删除文件',
              cancelText: '取消',
            });
            pageModalOpen = false;
            if (!ok || !alive) return;
            suppressVault(500);
            try {
              await deleteFile(item.path);
              toast(`已删除 ${item.name}`, 'success');
            } catch (error) {
              toast(error?.message || '删除文件失败', 'error');
            }
            await loadAllDocs();
            if (alive) paintSidebar();
          }
        });
      },
    });
  }

  function openRenameOtherModal(item) {
    const dot = item.name.lastIndexOf('.');
    const ext = dot > 0 ? item.name.slice(dot) : '';
    pageModalOpen = true;
    openModal({
      title: '重命名文件',
      subtitle: item.path,
      iconName: 'edit',
      body: `<form id="docs-other-rename-form" novalidate>
        <div class="field" data-field-wrap="name">
          <label class="field-label" for="docs-other-rename-input"><span>新文件名<span class="req">*</span></span><span class="hint">保留扩展名 ${escapeHTML(ext || '（无）')}</span></label>
          <input class="input" id="docs-other-rename-input" type="text" maxlength="120" value="${escapeHTML(item.name)}" autocomplete="off" autofocus>
          <div class="field-error">请填写新的文件名</div>
        </div>
      </form>`,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="docs-other-rename-form" class="btn primary">${icon('save', 15)}重命名</button>`,
      onClose: () => { pageModalOpen = false; },
      onMount(el, close) {
        const form = el.querySelector('#docs-other-rename-form');
        const input = el.querySelector('#docs-other-rename-input');
        const wrap = input.closest('.field');
        input.addEventListener('input', () => wrap.classList.remove('invalid'));
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          let name = input.value.trim();
          if (!name) { wrap.classList.add('invalid'); input.focus(); return; }
          if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
          if (name === item.name) { close(); return; }
          const dir = item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/') + 1) : '';
          const newPath = `${dir}${name}`;
          close();
          suppressVault(500);
          try {
            const res = await renameFile(item.path, newPath);
            const finalPath = String(res?.path || newPath);
            const finalName = finalPath.replace(/\\/g, '/').split('/').pop() || name;
            toast(`已重命名为 ${finalName}`, 'success');
          } catch (error) {
            toast(error?.message || '重命名失败', 'error');
            return;
          }
          await loadAllDocs();
          if (alive) paintSidebar();
        });
      },
    });
  }

  /* ---------- 整页绘制 ---------- */

  function shellHTML(loading = false) {
    const body = loading
      ? `<div class="docs-loading">${icon('refresh', 22)}<span>正在加载文档库…</span></div>`
      : '';
    return `<div class="docs-page${S.focusMode ? ' is-focus' : ''}">
      <div class="docs-banner" data-docs-banner hidden></div>
      ${headHTML()}
      <div class="docs-body" data-docs-body>${body}</div>
      <input type="file" class="docs-file-input" data-docs-file multiple accept=".md,.markdown,.txt,text/markdown" hidden>
      <div class="docs-drop-veil" aria-hidden="true">${icon('upload', 30)}<b>松开以导入 Markdown</b><span>支持 .md / .markdown / .txt · 可同时拖入多个文件</span></div>
    </div>`;
  }

  function paintShell() {
    if (!alive) return;
    destroyEditor();
    root.innerHTML = shellHTML(true);
  }

  function paintBody() {
    const bodyEl = root.querySelector('[data-docs-body]');
    if (!bodyEl) return;
    sidebarCache = { folders: '', tags: '', foot: '' };
    if (S.loadError) {
      destroyEditor();
      bodyEl.innerHTML = `<div class="docs-empty-wrap"><div class="docs-empty-card card">${emptyHTML({
        iconName: 'alert',
        title: '文档库加载失败',
        text: S.loadError,
        action: `<button type="button" class="btn primary" data-docs-action="retry">${icon('refresh', 15)}重试</button>`,
      })}</div></div>`;
      return;
    }
    if (!S.allDocs.length) {
      destroyEditor();
      bodyEl.innerHTML = emptyStateHTML();
      return;
    }
    if (!bodyEl.querySelector('.docs-layout')) {
      bodyEl.innerHTML = layoutHTML();
      sidebarCache = { folders: '', tags: '', foot: '' };
    }
    paintSidebar();
    paintWorkspace();
  }

  function paintAll() {
    if (!alive) return;
    destroyEditor();
    root.innerHTML = shellHTML(false);
    paintBody();
  }

  async function boot() {
    if (S.bootBusy) return;
    S.bootBusy = true;
    try {
      S.loadError = '';
      window.clearTimeout(autosaveTimer);
      autosaveTimer = 0;
      S.current = null; S.draft = null; S.baseline = null;
      S.saveState = 'idle';
      S.savedAt = 0;
      S.saveError = '';
      paintShell();
      let initError = null;
      let initInfo = null;
      try {
        initInfo = await initVault();
      } catch (error) {
        initError = error;
      }
      if (!alive) return;
      S.storage = (initInfo && typeof initInfo === 'object') ? initInfo : await safeStorageInfo();
      if (!alive) return;
      if (initError) {
        S.loadError = initError?.message || 'Vault 初始化失败';
        S.allDocs = []; S.docs = [];
        paintAll();
        return;
      }
      await loadAllDocs();
      if (!alive) return;
      paintAll();
      if (S.allDocs.length) {
        const linkedRef = ctx?.route?.query?.file || '';
        const linkedDoc = linkedRef ? findDocByFileRef(linkedRef) : null;
        const target = (linkedDoc && S.docs.find((doc) => doc.path === linkedDoc.path)) || S.docs[0] || S.allDocs[0];
        if (target) await openDoc(target.path, { force: true, skipGuard: true });
      }
      if (!offVault) {
        try {
          offVault = onVaultChange(() => scheduleVaultSync());
        } catch (_) {
          offVault = null;
        }
      }
    } finally {
      S.bootBusy = false;
    }
  }

  async function reloadAll(opts = {}) {
    if (!alive) return;
    suppressVault(800);
    const preferredPath = opts.preferredPath || (opts.keepCurrent && S.current ? S.current.path : '');
    if (opts.resetFilters) {
      S.query = '';
      S.folder = 'all';
      S.tag = '';
    }
    window.clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    S.current = null; S.draft = null; S.baseline = null;
    S.saveState = 'idle';
    S.savedAt = 0;
    S.saveError = '';
    S.propsOpen = false;
    S.storage = await safeStorageInfo();
    await loadAllDocs();
    if (!alive) return;
    paintAll();
    if (S.allDocs.length) {
      const target = (preferredPath && S.docs.find((doc) => doc.path === preferredPath))
        || S.docs[0] || S.allDocs[0];
      if (target) await openDoc(target.path, { force: true, skipGuard: true });
    }
  }

  /* ---------- 事件 ---------- */

  function onInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('[data-docs-search]')) {
      S.query = target.value || '';
      scheduleSearch();
      return;
    }
    const field = target.dataset?.docsField;
    if (!field || !S.current || !S.draft) return;
    const composingNow = composing || Boolean(event.isComposing);
    if (field === 'tags') {
      S.draft.tagsText = target.value;
      paintMetaRow();
    } else if (field === 'title') {
      S.draft.title = target.value;
    } else if (field === 'folder') {
      S.draft.folder = target.value;
      paintMetaRow();
    } else if (field === 'season') {
      S.draft.season = target.value;
      paintMetaRow();
    } else if (field === 'status') {
      S.draft.status = STATUS_MAP[target.value] ? target.value : 'draft';
      paintMetaRow();
    } else {
      return;
    }
    if (composingNow) {
      refreshDirtyUI();
      updateStat();
      return;
    }
    afterDraftChange();
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('[data-docs-file]')) {
      const files = Array.from(target.files || []);
      target.value = '';
      if (files.length) void importFiles(files);
      return;
    }
    if (target.matches('[data-docs-media-image]')) {
      const files = Array.from(target.files || []);
      target.value = '';
      if (files.length) void insertMediaFiles(files, 'image');
      return;
    }
    if (target.matches('[data-docs-media-file]')) {
      const files = Array.from(target.files || []);
      target.value = '';
      if (files.length) void insertMediaFiles(files, 'file');
      return;
    }
    if (target.matches('[data-docs-block-select]')) {
      onBlockSelectChange(target);
      return;
    }
    if (target.matches('select[data-docs-field="status"]') && S.current && S.draft) {
      S.draft.status = STATUS_MAP[target.value] ? target.value : 'draft';
      paintMetaRow();
      afterDraftChange();
    }
  }

  function setSideCollapsed(collapsed) {
    S.sideCollapsed = Boolean(collapsed);
    const side = root.querySelector('.docs-sidebar');
    if (side) side.classList.toggle('is-collapsed', S.sideCollapsed);
    const layout = root.querySelector('.docs-layout');
    if (layout) layout.classList.toggle('is-side-collapsed', S.sideCollapsed);
    const btn = root.querySelector('[data-docs-action="toggle-side"]');
    if (btn) {
      btn.setAttribute('aria-expanded', String(!S.sideCollapsed));
      btn.title = S.sideCollapsed ? '展开文档列表' : '折叠文档列表';
    }
  }

  async function retryBoot() {
    if (S.bootBusy) return;
    await boot();
  }

  function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const actionEl = target.closest('[data-docs-action]');
    if (actionEl && root.contains(actionEl)) {
      if (actionEl instanceof HTMLButtonElement && actionEl.disabled) return;
      const action = actionEl.dataset.docsAction;
      switch (action) {
        case 'new': void handleNew(); break;
        case 'import': triggerImport(); break;
        case 'export-all': void exportAll(); break;
        case 'storage': void openStorageModal(); break;
        case 'refresh': void manualRefresh(); break;
        case 'seed': void seedArchive(); break;
        case 'save': void saveCurrent(); break;
        case 'download': downloadCurrent(); break;
        case 'copy': void copyCurrent(); break;
        case 'move': openMoveModal(); break;
        case 'delete': void deleteCurrent(); break;
        case 'reload-current': void reloadCurrentFromBanner(); break;
        case 'dismiss-banner': hideBanner(); break;
        case 'clear-filter': clearFilters(); break;
        case 'retry': void retryBoot(); break;
        case 'toggle-side': setSideCollapsed(!S.sideCollapsed); break;
        case 'other-files': void openOtherFilesModal(); break;
        case 'cycle-status': cycleStatus(); break;
        case 'toggle-props': setPropsOpen(!S.propsOpen); break;
        case 'open-props': setPropsOpen(true, actionEl.dataset.docsPropFocus || ''); break;
        case 'toggle-outline': toggleOutline(); break;
        case 'focus-mode': setFocusMode(!S.focusMode); break;
        case 'toggle-read': setReadOnly(!S.readOnly); break;
        case 'insert-image': triggerMediaPicker('image'); break;
        case 'insert-file': triggerMediaPicker('file'); break;
        default: break;
      }
      return;
    }

    const fmtBtn = target.closest('[data-docs-format]');
    if (fmtBtn && root.contains(fmtBtn)) {
      const fmtCmd = fmtBtn.dataset.docsFormat || '';
      if (fmtCmd === 'color' || fmtCmd === 'bg') {
        if (!S.editor || S.readOnly) return;
        ensureEditorFocus();
        if (typeof S.editor.openColorPicker === 'function') {
          S.editor.openColorPicker(fmtCmd === 'bg' ? 'background-color' : 'color', fmtBtn);
        } else {
          toast('当前编辑器不支持文字颜色', 'info');
        }
        return;
      }
      runEditorInline(fmtCmd);
      return;
    }

    const outlineItem = target.closest('[data-docs-outline-index]');
    if (outlineItem && root.contains(outlineItem)) {
      jumpToOutline(Number(outlineItem.dataset.docsOutlineIndex));
      return;
    }

    const folderBtn = target.closest('[data-docs-folder]');
    if (folderBtn && root.contains(folderBtn)) {
      S.folder = folderBtn.dataset.docsFolder || 'all';
      void applyFilter();
      return;
    }

    const tagBtn = target.closest('[data-docs-tag]');
    if (tagBtn && root.contains(tagBtn)) {
      const tag = tagBtn.dataset.docsTag || '';
      S.tag = S.tag === tag ? '' : tag;
      void applyFilter();
      return;
    }

    const openBtn = target.closest('[data-docs-open]');
    if (openBtn && root.contains(openBtn)) {
      const path = openBtn.dataset.docsOpen || '';
      void openDoc(path).then((opened) => {
        if (opened && alive && isNarrowViewport()) setSideCollapsed(true);
      });
      return;
    }

    const wikiLink = target.closest('a.md-wikilink');
    if (wikiLink && root.contains(wikiLink)) {
      event.preventDefault();
      void openWikiLink(wikiLink);
    }
  }

  function onRootKeydown(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (target.matches('[data-docs-search]')) {
      if (event.key === 'Enter') {
        event.preventDefault();
        window.clearTimeout(searchTimer);
        void applyFilter();
      } else if (event.key === 'Escape' && target.value) {
        event.preventDefault();
        target.value = '';
        S.query = '';
        void applyFilter();
      }
      return;
    }
    if (target.matches('[data-docs-field="title"]') && event.key === 'Enter') {
      event.preventDefault();
      void saveCurrent();
      return;
    }
    const editorRootEl = getEditorRootEl();
    const inEditor = Boolean(editorRootEl && (
      editorRootEl.contains(target)
      || (document.activeElement && editorRootEl.contains(document.activeElement))
    ));
    if (inEditor && handleEditorShortcut(event)) {
      return;
    }
    if (event.key === 'Escape' && !event.defaultPrevented) {
      if (S.propsOpen) { event.preventDefault(); setPropsOpen(false); }
    }
  }

  function onDocKeydown(event) {
    if (!alive) return;
    if (event.defaultPrevented) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const key = String(event.key || '').toLowerCase();
    if (key !== 's' && key !== 'enter') return;
    event.preventDefault();
    /* 弹窗打开时不触发页面保存（避免与弹窗内表单冲突） */
    if (document.querySelector('#modal-root .modal')) return;
    if (!S.current) {
      toast('请先选择或新建一篇文档', 'info');
      return;
    }
    void saveCurrent();
  }

  function onMouseDown(event) {
    if (!alive) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const btn = target.closest('.docs-format-bar button, [data-docs-format], [data-docs-action="toggle-read"], [data-docs-action="toggle-outline"], [data-docs-action="focus-mode"]');
    if (btn && btn.tagName === 'BUTTON') {
      event.preventDefault();
    }
  }

  function onCompositionStart(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('input[data-docs-field], select[data-docs-field], [data-docs-search]')) return;
    composing = true;
  }

  function onCompositionEnd(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('input[data-docs-field], select[data-docs-field], [data-docs-search]')) return;
    composing = false;
    if (!alive) return;
    if (S.current && S.draft && target.dataset?.docsField) {
      const field = target.dataset.docsField;
      if (field === 'title') S.draft.title = target.value;
      else if (field === 'folder') { S.draft.folder = target.value; paintMetaRow(); }
      else if (field === 'season') { S.draft.season = target.value; paintMetaRow(); }
      else if (field === 'tags') { S.draft.tagsText = target.value; paintMetaRow(); }
      else if (field === 'status') S.draft.status = STATUS_MAP[target.value] ? target.value : 'draft';
      afterDraftChange();
    }
  }

  /* 拖拽导入 */
  let dragDepth = 0;
  function dragHasFiles(event) {
    const dt = event.dataTransfer;
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.includes('Files');
  }
  function onDragEnter(event) {
    if (!dragHasFiles(event)) return;
    dragDepth += 1;
    root.classList.add('is-docs-dragover');
  }
  function onDragOver(event) {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    try { event.dataTransfer.dropEffect = 'copy'; } catch (_) { /* 忽略 */ }
    if (!root.classList.contains('is-docs-dragover')) root.classList.add('is-docs-dragover');
  }
  function onDragLeave(event) {
    if (!dragDepth) return;
    if (event.relatedTarget === null) {
      dragDepth = 0;
      root.classList.remove('is-docs-dragover');
      return;
    }
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) root.classList.remove('is-docs-dragover');
  }
  function onDrop(event) {
    if (!event.dataTransfer) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    event.preventDefault();
    dragDepth = 0;
    root.classList.remove('is-docs-dragover');
    const targetEl = event.target instanceof Element ? event.target : null;
    const inEditor = Boolean(targetEl && targetEl.closest('.re-editor'));
    const isMarkdownFile = (file) => /\.(md|markdown|txt)$/i.test(String(file?.name || ''))
      || /^text\/(markdown|plain|x-markdown)$/i.test(String(file?.type || ''));
    const mdFiles = files.filter(isMarkdownFile);
    const otherFiles = files.filter((file) => !isMarkdownFile(file));
    if (inEditor && otherFiles.length) {
      const images = otherFiles.filter((file) => /^image\/(png|jpe?g|gif|webp)$/i.test(file.type || ''));
      const docsFiles = otherFiles.filter((file) => !images.includes(file));
      if (images.length) void insertMediaFiles(images, 'image');
      if (docsFiles.length) void insertMediaFiles(docsFiles, 'file');
      if (mdFiles.length) void importFiles(mdFiles);
      return;
    }
    void importFiles(files);
  }

  function onVisibilityChange() {
    if (!alive) return;
    if (document.visibilityState === 'hidden') void flushPendingSave();
  }

  function onPageHide() {
    if (!alive) return;
    void flushPendingSave();
  }

  /* ---------- 绑定 / 启动 / 清理 ---------- */

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onRootKeydown);
  root.addEventListener('mousedown', onMouseDown);
  root.addEventListener('compositionstart', onCompositionStart);
  root.addEventListener('compositionend', onCompositionEnd);
  root.addEventListener('dragenter', onDragEnter);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('dragleave', onDragLeave);
  root.addEventListener('drop', onDrop);
  document.addEventListener('keydown', onDocKeydown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  const scrollHost = document.getElementById('content') || document.querySelector('.content');
  if (scrollHost) scrollHost.addEventListener('scroll', onAnyScroll, { passive: true });
  window.addEventListener('scroll', onAnyScroll, true);

  await boot();

  return async () => {
    if (alive) {
      try { await flushPendingSave(); } catch (_) { /* 忽略 */ }
    }
    if (!alive) return;
    alive = false;
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onRootKeydown);
    root.removeEventListener('mousedown', onMouseDown);
    root.removeEventListener('compositionstart', onCompositionStart);
    root.removeEventListener('compositionend', onCompositionEnd);
    root.removeEventListener('dragenter', onDragEnter);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('dragleave', onDragLeave);
    root.removeEventListener('drop', onDrop);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    if (scrollHost) scrollHost.removeEventListener('scroll', onAnyScroll);
    window.removeEventListener('scroll', onAnyScroll, true);
    if (outlineSpyTimer) { window.clearTimeout(outlineSpyTimer); outlineSpyTimer = 0; }
    root.classList.remove('is-docs-dragover');
    composing = false;
    destroyEditor();
    window.clearTimeout(vaultTimer);
    window.clearTimeout(searchTimer);
    window.clearTimeout(autosaveTimer);
    vaultTimer = 0; searchTimer = 0; autosaveTimer = 0;
    if (typeof offVault === 'function') {
      try { offVault(); } catch (_) { /* 忽略 */ }
      offVault = null;
    }
    if (pageModalOpen) {
      pageModalOpen = false;
      try { closeModal(); } catch (_) { /* 忽略 */ }
    }
  };
}
