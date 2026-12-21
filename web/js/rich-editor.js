/* 所见即所得（WYSIWYG）Markdown 块编辑器内核
   - 零 npm 依赖、原生 ESM、Node 可安全导入（模块顶层不访问 window/document）
   - 用户直接编辑渲染后的正文，底层始终序列化为标准 Markdown
   - 所有用户文本严格转义；内联 HTML 仅允许 strong/em/del/code/a/br
   - 浏览器 DOM 操作全部位于 createRichEditor / mountRichEditor 函数内部 */

import { parseFrontmatter } from './markdown.js';

/* --------------------------------------------------------------------------
   Block 类型与元数据
   -------------------------------------------------------------------------- */

export const BLOCK_TYPES = [
  'paragraph', 'h1', 'h2', 'h3', 'bullet', 'numbered', 'todo', 'quote', 'code', 'divider', 'table',
];

export const BLOCK_META = {
  paragraph: { type: 'paragraph', label: '正文', icon: '¶', hint: '普通段落', markdown: '', keywords: ['正文', '段落', 'paragraph', 'text', 'p'] },
  h1: { type: 'h1', label: '标题 1', icon: 'H1', hint: '一级标题', markdown: '# ', keywords: ['h1', 'heading', 'title', '标题', '标题1', '一级标题'] },
  h2: { type: 'h2', label: '标题 2', icon: 'H2', hint: '二级标题', markdown: '## ', keywords: ['h2', 'heading', 'subtitle', '标题', '标题2', '二级标题'] },
  h3: { type: 'h3', label: '标题 3', icon: 'H3', hint: '三级标题', markdown: '### ', keywords: ['h3', 'heading', 'subheading', '标题', '标题3', '三级标题'] },
  bullet: { type: 'bullet', label: '无序列表', icon: '•', hint: '项目符号列表', markdown: '- ', keywords: ['bullet', 'ul', 'list', '无序', '列表', '项目符号'] },
  numbered: { type: 'numbered', label: '有序列表', icon: '1.', hint: '编号列表', markdown: '1. ', keywords: ['numbered', 'ol', 'ordered', 'number', '有序', '列表', '编号'] },
  todo: { type: 'todo', label: '待办', icon: '☑', hint: '可勾选待办事项', markdown: '- [ ] ', keywords: ['todo', 'task', 'check', '待办', '任务', '清单'] },
  quote: { type: 'quote', label: '引用', icon: '“', hint: '引用段落', markdown: '> ', keywords: ['quote', 'blockquote', '引用'] },
  code: { type: 'code', label: '代码块', icon: '</>', hint: '围栏代码块', markdown: '```', keywords: ['code', 'codeblock', 'pre', '代码', '代码块'] },
  divider: { type: 'divider', label: '分割线', icon: '—', hint: '水平分割线', markdown: '---', keywords: ['divider', 'hr', 'separator', 'line', '分割线', '水平线'] },
  table: { type: 'table', label: '表格', icon: '▦', hint: '3 列 Markdown 表格', markdown: '', keywords: ['table', 'grid', '表格'] },
};

const TYPE_ALIAS_DEFS = {
  paragraph: ['paragraph', 'p', 'text', 'body', 'normal', 'plain', '正文', '段落'],
  h1: ['h1', 'heading1', 'heading-1', 'heading', 'title', 'title1', 'title-1', '标题1', '标题 1', '一级标题'],
  h2: ['h2', 'heading2', 'heading-2', 'subtitle', 'title2', 'title-2', '标题2', '标题 2', '二级标题'],
  h3: ['h3', 'heading3', 'heading-3', 'subheading', 'title3', 'title-3', '标题3', '标题 3', '三级标题'],
  bullet: ['bullet', 'ul', 'bulleted', 'bulleted-list', 'bullet-list', 'bulletlist', 'unordered-list', 'list-ul', '无序列表', '项目符号列表'],
  numbered: ['numbered', 'ol', 'ordered', 'ordered-list', 'orderedlist', 'numbered-list', 'numberedlist', 'number-list', 'list-ol', '有序列表', '编号列表'],
  todo: ['todo', 'task', 'task-list', 'tasklist', 'todo-list', 'todolist', 'checklist', 'todo-item', '待办', '待办事项', '任务清单', '任务列表'],
  quote: ['quote', 'blockquote', 'block-quote', 'callout', '引用'],
  code: ['code', 'codeblock', 'code-block', 'pre', 'fenced-code', '代码块', '代码'],
  divider: ['divider', 'hr', 'separator', 'line', 'horizontal-rule', 'horizontalrule', '分割线', '水平线'],
  table: ['table', 'grid', 'sheet', '表格'],
};

const TYPE_ALIAS_MAP = new Map();
for (const [canonical, aliases] of Object.entries(TYPE_ALIAS_DEFS)) {
  for (const alias of aliases) {
    const norm = String(alias).trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (!norm) continue;
    TYPE_ALIAS_MAP.set(norm, canonical);
    TYPE_ALIAS_MAP.set(norm.replace(/-/g, ''), canonical);
  }
}

function normalizeBlockType(type) {
  const raw = String(type ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!raw) return 'paragraph';
  if (TYPE_ALIAS_MAP.has(raw)) return TYPE_ALIAS_MAP.get(raw);
  const compact = raw.replace(/-/g, '');
  if (TYPE_ALIAS_MAP.has(compact)) return TYPE_ALIAS_MAP.get(compact);
  return 'paragraph';
}

function isListType(type) {
  return type === 'bullet' || type === 'numbered' || type === 'todo';
}

function clampIndent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const int = Math.trunc(num);
  if (int < 0) return 0;
  if (int > 2) return 2;
  return int;
}

function clampOffset(value, max) {
  const limit = Number.isFinite(max) && max > 0 ? Math.trunc(max) : 0;
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const int = Math.trunc(num);
  if (int < 0) return 0;
  if (int > limit) return limit;
  return int;
}

/* --------------------------------------------------------------------------
   基础工具：HTML 转义 / URL 安全过滤
   -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', '#39': "'",
};

function decodeHtmlEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, code) => {
    const key = code.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key)) return NAMED_ENTITIES[key];
    if (key[0] === '#') {
      const num = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      if (Number.isFinite(num) && num > 0 && num <= 0x10ffff) {
        try { return String.fromCodePoint(num); } catch (_) { return match; }
      }
    }
    return match;
  });
}

/* 安全 URL：仅允许 http/https/mailto/#锚点/相对路径；拒绝 javascript:、data:、vbscript: 等 */
function sanitizeUrl(raw) {
  let url = String(raw ?? '').trim();
  if (!url) return '';
  url = url.replace(/[\u0000-\u001f\u007f]+/g, '');
  if (!url) return '';
  if (url.startsWith('#')) return /^#[\w\u4e00-\u9fff\-.~%]+$/u.test(url) ? url : '';
  if (/^https?:\/\//i.test(url)) {
    if (/[\s"'<>`\\]/.test(url)) return '';
    return url;
  }
  if (/^mailto:/i.test(url)) {
    if (/[\s"'<>`\\]/.test(url)) return '';
    return url;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return '';
  if (url.startsWith('//')) return '';
  if (!/^[./]?[\w\u4e00-\u9fff%\-./#?=&@+~!*,;()]+$/u.test(url)) return '';
  return url;
}

export const TEXT_COLOR_PALETTE = [
  { value: '', label: '自动' },
  { value: '#8f959e', label: '灰色' },
  { value: '#f54a45', label: '红色' },
  { value: '#ff8800', label: '橙色' },
  { value: '#e6a700', label: '黄色' },
  { value: '#2ea121', label: '绿色' },
  { value: '#3370ff', label: '蓝色' },
  { value: '#7f3bf5', label: '紫色' },
  { value: '#e0249a', label: '粉色' },
  { value: '#0aa5b8', label: '青色' },
];

export const HIGHLIGHT_COLOR_PALETTE = [
  { value: '', label: '无' },
  { value: 'rgba(245,74,69,0.22)', label: '红色' },
  { value: 'rgba(255,136,0,0.22)', label: '橙色' },
  { value: 'rgba(255,214,10,0.28)', label: '黄色' },
  { value: 'rgba(52,199,36,0.24)', label: '绿色' },
  { value: 'rgba(51,112,255,0.22)', label: '蓝色' },
  { value: 'rgba(127,59,245,0.22)', label: '紫色' },
  { value: 'rgba(224,36,154,0.20)', label: '粉色' },
  { value: 'rgba(143,149,158,0.24)', label: '灰色' },
];

function sanitizeCssColor(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^#[0-9a-f]{3,8}$/i.test(raw)) return raw.toLowerCase();
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(raw)) {
    return raw.toLowerCase().replace(/\s+/g, '');
  }
  return '';
}

function sanitizeInlineStyle(style) {
  const out = [];
  for (const part of String(style ?? '').split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    if (prop !== 'color' && prop !== 'background-color') continue;
    const color = sanitizeCssColor(part.slice(idx + 1));
    if (color) out.push(`${prop}:${color}`);
  }
  return out.slice(0, 2).join(';');
}

/* 图片：允许 http(s) 与 Vault 相对路径；拒绝 data:/blob:/javascript:，实际附件通过 resolveMedia 在 DOM 中解析 */
function sanitizeImageSrc(raw) {
  const url = String(raw ?? '').trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) {
    if (/[\s"'<>`\\]/.test(url)) return '';
    return url;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(url)) return '';
  if (url.startsWith('//')) return '';
  if (!/^[./]?[\w\u4e00-\u9fff%\-./#?=&@+~!*,;()]+$/u.test(url)) return '';
  return url;
}

function isAttachmentUrl(url) {
  return /^(?:\.\/)?attachments\//i.test(String(url ?? '').trim());
}

/* --------------------------------------------------------------------------
   内联 Markdown -> 安全 HTML
   -------------------------------------------------------------------------- */

const ESCAPABLE_CHARS = new Set('\\`*_{}[]()#+-.!~|<>'.split(''));

function isWordChar(ch) {
  return Boolean(ch) && /[\p{L}\p{N}]/u.test(ch);
}

function matchLink(text, start, options = {}) {
  if (text[start] !== '[') return null;
  let i = start + 1;
  let depth = 1;
  let label = '';
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) { label += ch + text[i + 1]; i += 2; continue; }
    if (ch === '\n') return null;
    if (ch === '[') { depth += 1; label += ch; i += 1; continue; }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) break;
      label += ch;
      i += 1;
      continue;
    }
    label += ch;
    i += 1;
  }
  if (i >= text.length || depth !== 0) return null;
  if (text[i + 1] !== '(') return null;
  if (!label.trim() && !(options && options.allowEmptyLabel)) return null;
  let j = i + 2;
  let paren = 1;
  let url = '';
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\' && j + 1 < text.length) { url += text[j + 1]; j += 2; continue; }
    if (ch === '\n') return null;
    if (ch === '(') { paren += 1; url += ch; j += 1; continue; }
    if (ch === ')') {
      paren -= 1;
      if (paren === 0) break;
      url += ch;
      j += 1;
      continue;
    }
    url += ch;
    j += 1;
  }
  if (j >= text.length || paren !== 0) return null;
  let u = url.trim();
  const titleMatch = u.match(/^(\S+)(?:\s+["'][^"']*["'])?$/);
  if (titleMatch) {
    u = titleMatch[1];
  } else if (/\s/.test(u)) {
    if (u.startsWith('<') && u.endsWith('>')) u = u.slice(1, -1).trim();
    else return null;
  }
  if (u.startsWith('<') && u.endsWith('>')) u = u.slice(1, -1).trim();
  return { label, url: u, end: j + 1 };
}

function findClosingBacktick(text, from, run) {
  const fence = '`'.repeat(run);
  let i = from;
  while (i <= text.length - run) {
    if (text[i] === '`') {
      let r = 1;
      while (text[i + r] === '`') r += 1;
      if (r === run) return i;
      i += r;
      continue;
    }
    if (text[i] === '\n') return -1;
    i += 1;
  }
  return -1;
}

function skipCodeSpan(text, i) {
  if (text[i] !== '`') return i + 1;
  let run = 1;
  while (text[i + run] === '`') run += 1;
  const close = findClosingBacktick(text, i + run, run);
  if (close !== -1) return close + run;
  return i + run;
}

function findClosingSpan(text, delim, from, ch) {
  const len = delim.length;
  let i = from;
  if (ch === '~') {
    while (i <= text.length - 2) {
      const c = text[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i = skipCodeSpan(text, i); continue; }
      if (c === '~' && text[i + 1] === '~') return i;
      i += 1;
    }
    return -1;
  }
  let innerSingle = false;
  let innerDouble = false;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '`') { i = skipCodeSpan(text, i); continue; }
    if (c !== ch) { i += 1; continue; }
    let run = 1;
    while (text[i + run] === ch) run += 1;
    if (ch === '_' && isWordChar(text[i + run])) { i += run; continue; }
    if (len === 2) {
      if (innerSingle) {
        if (run >= 3) return i + run - 2;
        if (run === 1) { innerSingle = false; i += run; continue; }
        return i;
      }
      if (run >= 2) return i;
      if (run === 1) { innerSingle = true; i += run; continue; }
    } else {
      if (innerDouble) {
        if (run >= 2) { innerDouble = false; i += run; continue; }
        i += run;
        continue;
      }
      if (run >= 3) return i + run - 1;
      if (run >= 2) { innerDouble = true; i += run; continue; }
      if (run === 1) {
        if (i === from) { i += 1; continue; }
        return i;
      }
    }
    i += run;
  }
  return -1;
}

function parseEmphasis(text, start) {
  const ch = text[start];
  if (ch === '~') {
    if (text[start + 1] !== '~') return null;
    const close = findClosingSpan(text, '~~', start + 2, '~');
    if (close === -1) return null;
    const inner = text.slice(start + 2, close);
    if (!inner.trim()) return null;
    return { html: `<del>${parseInlineMd(inner, false)}</del>`, end: close + 2 };
  }
  if (ch !== '*' && ch !== '_') return null;
  if (ch === '_' && isWordChar(text[start - 1])) return null;
  let run = 1;
  while (text[start + run] === ch) run += 1;
  const delim = run >= 2 ? ch + ch : ch;
  const tag = run >= 2 ? 'strong' : 'em';
  const from = start + delim.length;
  const close = findClosingSpan(text, delim, from, ch);
  if (close === -1) return null;
  const inner = text.slice(from, close);
  if (!inner.trim()) return null;
  if (ch === '_' && isWordChar(text[close + delim.length])) return null;
  return {
    html: `<${tag}>${parseInlineMd(inner, false)}</${tag}>`,
    end: close + delim.length,
  };
}

function parseInlineMd(text, inLink) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < n && ESCAPABLE_CHARS.has(text[i + 1])) {
      out += escapeHtml(text[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '\n') {
      if (out.endsWith('  ')) out = out.replace(/ {2}$/, '');
      out += '<br>';
      i += 1;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run += 1;
      const close = findClosingBacktick(text, i + run, run);
      if (close !== -1 && close > i + run - 1) {
        let code = text.slice(i + run, close);
        if (!code.includes('\n')) {
          if (run >= 2 && code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
            code = code.slice(1, -1);
          }
          out += `<code>${escapeHtml(code)}</code>`;
          i = close + run;
          continue;
        }
      }
      out += escapeHtml(text.slice(i, i + run));
      i += run;
      continue;
    }
    if (ch === '!' && text[i + 1] === '[') {
      const link = matchLink(text, i + 1, { allowEmptyLabel: true });
      if (link) {
        const safeImg = sanitizeImageSrc(link.url);
        if (safeImg) out += `<img src="${escapeHtml(safeImg)}" alt="${escapeHtml(link.label)}" loading="lazy">`;
        else out += parseInlineMd(link.label, true);
        i = link.end;
        continue;
      }
      out += '!';
      i += 1;
      continue;
    }
    if (ch === '[' && !inLink) {
      const link = matchLink(text, i);
      if (link) {
        const safe = sanitizeUrl(link.url);
        const labelHtml = parseInlineMd(link.label, true);
        if (safe) {
          const external = /^https?:/i.test(safe);
          out += `<a href="${escapeHtml(safe)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${labelHtml || escapeHtml(safe)}</a>`;
        } else {
          out += labelHtml || escapeHtml(link.label);
        }
        i = link.end;
        continue;
      }
      out += '[';
      i += 1;
      continue;
    }
    if (ch === '<') {
      const openM = text.slice(i).match(/^<span\b([^>]*)>/i);
      if (openM) {
        const attrs = parseHtmlAttrs(openM[1]);
        const style = sanitizeInlineStyle(attrs.style);
        const innerStart = i + openM[0].length;
        let depth = 1;
        let closeStart = -1;
        let closeEnd = -1;
        const tagRe = /<\/?span\b[^>]*>/gi;
        tagRe.lastIndex = innerStart;
        let m;
        while ((m = tagRe.exec(text))) {
          if (/^<\//.test(m[0])) depth -= 1; else depth += 1;
          if (depth === 0) { closeStart = m.index; closeEnd = m.index + m[0].length; break; }
        }
        if (closeStart !== -1) {
          const inner = parseInlineMd(text.slice(innerStart, closeStart), inLink);
          if (style) out += `<span style="${escapeHtml(style)}">${inner}</span>`;
          else out += inner;
          i = closeEnd;
          continue;
        }
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const emph = parseEmphasis(text, i);
      if (emph) {
        out += emph.html;
        i = emph.end;
        continue;
      }
      let run = 1;
      while (text[i + run] === ch) run += 1;
      out += escapeHtml(text.slice(i, i + run));
      i += run;
      continue;
    }
    if (ch === ']' || ch === ')') {
      out += ch;
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < n) {
      const c = text[j];
      if (c === '\\' || c === '`' || c === '*' || c === '_' || c === '~' || c === '[' || c === '!' || c === '<' || c === '\n') break;
      j += 1;
    }
    out += escapeHtml(text.slice(i, j));
    i = j;
  }
  return out;
}

export function inlineMarkdownToHtml(md) {
  try {
    const text = String(md ?? '').replace(/\r\n?/g, '\n');
    return parseInlineMd(text, false);
  } catch (_) {
    return escapeHtml(String(md ?? ''));
  }
}

/* --------------------------------------------------------------------------
   内联 HTML 白名单解析/序列化（DOM-free，可用于 Node）
   -------------------------------------------------------------------------- */

const INLINE_TAG_MAP = {
  strong: 'strong', b: 'strong',
  em: 'em', i: 'em',
  del: 'del', s: 'del', strike: 'del',
  code: 'code',
  a: 'a',
  span: 'span',
  br: 'br',
};
const VOID_HTML_TAGS = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr']);

function parseHtmlAttrs(attrText) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = re.exec(String(attrText || '')))) {
    const name = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(raw);
  }
  return attrs;
}

function parseInlineHtmlTree(html) {
  const src = String(html ?? '');
  const rootChildren = [];
  const stack = [{ tagName: null, node: null, children: rootChildren }];
  const current = () => stack[stack.length - 1];
  const append = (node) => { current().children.push(node); };
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src[i] === '<') {
      const rest = src.slice(i);
      if (/^<![^>]*>/.test(rest)) {
        const end = src.indexOf('>', i);
        i = end === -1 ? src.length : end + 1;
        continue;
      }
      const closeM = rest.match(/^<\s*\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>/);
      if (closeM) {
        const name = closeM[1].toLowerCase();
        i += closeM[0].length;
        for (let k = stack.length - 1; k >= 1; k -= 1) {
          if (stack[k].tagName === name) { stack.length = k; break; }
        }
        continue;
      }
      const openM = rest.match(/^<\s*([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\s*(\/?)>/);
      if (openM) {
        const name = openM[1].toLowerCase();
        const attrText = openM[2] || '';
        const selfClose = openM[3] === '/' || VOID_HTML_TAGS.has(name);
        i += openM[0].length;
        if (name === 'br') { append({ kind: 'br' }); continue; }
        if (name === 'img') {
          const attrs = parseHtmlAttrs(attrText);
          const src = sanitizeImageSrc(attrs['data-attach'] || attrs.src || '');
          const alt = attrs.alt ? String(attrs.alt) : '';
          if (src) append({ kind: 'img', src, alt });
          else if (alt) append({ kind: 'text', text: alt });
          continue;
        }
        const canonical = INLINE_TAG_MAP[name] || null;
        if (canonical) {
          const attrs = canonical === 'a' || canonical === 'span' ? parseHtmlAttrs(attrText) : {};
          const nodeAttrs = canonical === 'a'
            ? { href: attrs.href || '' }
            : canonical === 'span'
              ? { style: sanitizeInlineStyle(attrs.style) }
              : {};
          const node = { kind: 'el', tag: canonical, attrs: nodeAttrs, children: [] };
          append(node);
          if (!selfClose) stack.push({ tagName: name, node, children: node.children });
        } else if (!selfClose) {
          const cur = current();
          stack.push({ tagName: name, node: null, children: cur.children });
        }
        continue;
      }
      append({ kind: 'text', text: '<' });
      i += 1;
      continue;
    }
    const next = src.indexOf('<', i);
    const raw = next === -1 ? src.slice(i) : src.slice(i, next);
    if (raw) append({ kind: 'text', text: decodeHtmlEntities(raw) });
    i = next === -1 ? src.length : next;
  }
  return rootChildren;
}

function nodesPlainLength(nodes) {
  let len = 0;
  for (const node of nodes) {
    if (node.kind === 'text') len += node.text.length;
    else if (node.kind === 'br') len += 1;
    else if (node.kind === 'img') len += 1;
    else if (node.kind === 'el') len += nodesPlainLength(node.children);
  }
  return len;
}

function nodesPlainText(nodes) {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') out += node.text;
    else if (node.kind === 'br') out += '\n';
    else if (node.kind === 'img') out += '\uFFFC';
    else if (node.kind === 'el') out += nodesPlainText(node.children);
  }
  return out;
}

function nodesToHtml(nodes) {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += escapeHtml(node.text.replace(/\u00A0/g, ' '));
      continue;
    }
    if (node.kind === 'br') { out += '<br>'; continue; }
    if (node.kind === 'img') {
      out += `<img src="${escapeHtml(node.src || '')}" alt="${escapeHtml(node.alt || '')}" loading="lazy">`;
      continue;
    }
    if (node.kind !== 'el') continue;
    if (node.tag === 'code') {
      const text = nodesPlainText(node.children).replace(/\u00A0/g, ' ');
      if (text) out += `<code>${escapeHtml(text)}</code>`;
      continue;
    }
    const inner = nodesToHtml(node.children);
    if (!inner) continue;
    if (node.tag === 'a') {
      const url = sanitizeUrl(node.attrs && node.attrs.href);
      if (!url) { out += inner; continue; }
      const external = /^https?:/i.test(url);
      out += `<a href="${escapeHtml(url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${inner}</a>`;
    } else if (node.tag === 'span') {
      const style = sanitizeInlineStyle(node.attrs && node.attrs.style);
      if (style) out += `<span style="${escapeHtml(style)}">${inner}</span>`;
      else out += inner;
    } else if (node.tag === 'strong' || node.tag === 'em' || node.tag === 'del') {
      out += `<${node.tag}>${inner}</${node.tag}>`;
    } else {
      out += inner;
    }
  }
  return out;
}

function cloneInlineNode(node) {
  if (node.kind === 'text') return { kind: 'text', text: node.text };
  if (node.kind === 'br') return { kind: 'br' };
  if (node.kind === 'img') return { kind: 'img', src: node.src || '', alt: node.alt || '' };
  if (node.kind === 'el') {
    return {
      kind: 'el',
      tag: node.tag,
      attrs: { ...(node.attrs || {}) },
      children: node.children.map(cloneInlineNode),
    };
  }
  return node;
}

function splitNodesAt(nodes, offset) {
  const left = [];
  const right = [];
  let remaining = Math.max(0, Number(offset) || 0);
  let done = false;
  for (const node of nodes) {
    if (done) { right.push(node); continue; }
    if (node.kind === 'text') {
      const len = node.text.length;
      if (remaining >= len && len > 0) {
        left.push(node);
        remaining -= len;
      } else if (remaining >= len && len === 0) {
        left.push(node);
      } else if (remaining <= 0) {
        right.push(node);
        done = true;
      } else {
        left.push({ kind: 'text', text: node.text.slice(0, remaining) });
        const rest = node.text.slice(remaining);
        if (rest) right.push({ kind: 'text', text: rest });
        remaining = 0;
        done = true;
      }
    } else if (node.kind === 'br') {
      if (remaining >= 1) { left.push(node); remaining -= 1; }
      else { right.push(node); done = true; }
    } else if (node.kind === 'img') {
      if (remaining >= 1) { left.push(node); remaining -= 1; }
      else { right.push(node); done = true; }
    } else if (node.kind === 'el') {
      const len = nodesPlainLength(node.children);
      if (remaining >= len && len > 0) {
        left.push(node);
        remaining -= len;
      } else if (remaining <= 0) {
        right.push(node);
        done = true;
      } else {
        const [lc, rc] = splitNodesAt(node.children, remaining);
        if (lc.length) left.push({ kind: 'el', tag: node.tag, attrs: { ...(node.attrs || {}) }, children: lc });
        if (rc.length) right.push({ kind: 'el', tag: node.tag, attrs: { ...(node.attrs || {}) }, children: rc });
        remaining = 0;
        done = true;
      }
    }
  }
  return [left, right];
}

function splitInlineHtml(html, offset) {
  const nodes = parseInlineHtmlTree(html);
  const total = nodesPlainLength(nodes);
  const pos = clampOffset(offset, total);
  const [left, right] = splitNodesAt(nodes, pos);
  return {
    leftHtml: nodesToHtml(left),
    rightHtml: nodesToHtml(right),
    leftText: nodesPlainText(left),
    rightText: nodesPlainText(right),
    total,
  };
}

function sanitizeInlineHtml(html) {
  try {
    return nodesToHtml(parseInlineHtmlTree(html));
  } catch (_) {
    return escapeHtml(String(html ?? ''));
  }
}

function inlineHtmlToPlainText(html) {
  try {
    return nodesPlainText(parseInlineHtmlTree(html)).replace(/\uFFFC/g, '');
  } catch (_) {
    return '';
  }
}

function inlinePlainLength(html) {
  try {
    return nodesPlainLength(parseInlineHtmlTree(html));
  } catch (_) {
    return 0;
  }
}

function isInlineHtmlEmpty(html) {
  return inlineHtmlToPlainText(html).trim() === '';
}

function longestRun(text, ch) {
  let max = 0;
  let cur = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ch) { cur += 1; if (cur > max) max = cur; } else cur = 0;
  }
  return max;
}

function encodeMarkdownUrl(url) {
  return String(url).replace(/[()\s<>"]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

function escapeMarkdownText(text) {
  let out = String(text ?? '').replace(/([\\*_`\[\]~<])/g, '\\$1');
  out = out.replace(/^([ \t]*)(#{1,6}[ \t]|>|[-+][ \t]|\d+\.)/gm, (match, lead, marker) => {
    if (/^[#>\-+]/.test(marker)) return `${lead}\\${marker}`;
    return `${lead}${marker.replace('.', '\\.')}`;
  });
  return out;
}

function nodesToMarkdown(nodes, ctx) {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      const text = node.text.replace(/\u00A0/g, ' ');
      out += escapeMarkdownText(text);
      continue;
    }
    if (node.kind === 'br') {
      out += '  \n';
      continue;
    }
    if (node.kind === 'img') {
      out += `![${escapeMarkdownText(node.alt || '')}](${encodeMarkdownUrl(node.src || '')})`;
      continue;
    }
    if (node.kind !== 'el') continue;
    const tag = node.tag;
    if (tag === 'code') {
      const plain = nodesPlainText(node.children).replace(/\u00A0/g, ' ').replace(/\n/g, ' ');
      if (!plain) continue;
      const guard = '`'.repeat(longestRun(plain, '`') + 1);
      const needsPad = /^`|`$/.test(plain) || (plain.startsWith(' ') && plain.endsWith(' ') && plain.trim() !== '');
      out += `${guard}${needsPad ? ' ' : ''}${plain}${needsPad ? ' ' : ''}${guard}`;
      continue;
    }
    if (tag === 'a') {
      const url = sanitizeUrl(node.attrs && node.attrs.href);
      const inner = nodesToMarkdown(node.children, ctx);
      if (!url) { out += inner; continue; }
      if (!inner) continue;
      out += `[${inner}](${encodeMarkdownUrl(url)})`;
      continue;
    }
    if (tag === 'span') {
      const style = sanitizeInlineStyle(node.attrs && node.attrs.style);
      const inner = nodesToMarkdown(node.children, ctx);
      if (!inner) continue;
      if (style) out += `<span style="${style}">${inner}</span>`;
      else out += inner;
      continue;
    }
    if (ctx.tags.includes(tag)) {
      out += nodesToMarkdown(node.children, ctx);
      continue;
    }
    const inner = nodesToMarkdown(node.children, { tags: ctx.tags.concat(tag) });
    if (!inner) continue;
    if (tag === 'strong') {
      out += `**${inner}**`;
    } else if (tag === 'em') {
      out += `*${inner}*`;
    } else if (tag === 'del') {
      out += `~~${inner}~~`;
    } else {
      out += inner;
    }
  }
  return out;
}

export function inlineHtmlToMarkdown(html) {
  try {
    const nodes = parseInlineHtmlTree(html);
    return nodesToMarkdown(nodes, { tags: [] });
  } catch (_) {
    return '';
  }
}

/* --------------------------------------------------------------------------
   Block 数据模型
   -------------------------------------------------------------------------- */

let blockSeq = 0;

function nextBlockId() {
  blockSeq += 1;
  const stamp = Date.now().toString(36);
  return `blk-${stamp}-${blockSeq.toString(36)}`;
}

function cleanLang(lang) {
  return String(lang ?? '').trim().replace(/[^A-Za-z0-9_+#.-]/g, '').slice(0, 32);
}

function defaultTableRows() {
  return [['列 1', '列 2', '列 3'], ['', '', ''], ['', '', '']];
}

function buildTableData(rawRows, rawAlign) {
  const inputRows = Array.isArray(rawRows) && rawRows.length ? rawRows : defaultTableRows();
  const rows = inputRows.map((row) => {
    if (Array.isArray(row)) return row.map((cell) => (typeof cell === 'string' ? cell : String(cell ?? '')));
    if (typeof row === 'string' || typeof row === 'number') return [String(row)];
    return [];
  });
  const alignIn = Array.isArray(rawAlign) ? rawAlign : [];
  let maxRowLen = 0;
  for (const row of rows) if (row.length > maxRowLen) maxRowLen = row.length;
  const cols = Math.max(1, maxRowLen, Math.min(alignIn.length, 32));
  for (const row of rows) {
    while (row.length < cols) row.push('');
    if (row.length > cols) row.length = cols;
  }
  if (!rows.length) rows.push(new Array(cols).fill(''));
  const align = [];
  for (let i = 0; i < cols; i += 1) {
    const a = String(alignIn[i] ?? '').trim().toLowerCase();
    align.push(a === 'center' || a === 'right' ? a : 'left');
  }
  return { rows, align };
}

const MAX_TABLE_COLS = 32;

function editableTableData(block) {
  if (!block || block.type !== 'table') return null;
  const data = buildTableData(block.rows, block.align);
  const align = data.align.map((value) => {
    const a = String(value ?? '').trim().toLowerCase();
    return a === 'center' || a === 'right' ? a : 'left';
  });
  const cols = Math.max(1, align.length);
  const rows = data.rows.map((row) => {
    const next = row.slice();
    while (next.length < cols) next.push('');
    return next;
  });
  if (!rows.length) rows.push(new Array(cols).fill(''));
  return { rows, align };
}

function tableInsertIndex(index, length) {
  if (index === null || index === undefined || index === '') return length;
  const n = Number(index);
  if (!Number.isFinite(n)) return length;
  return Math.max(0, Math.min(Math.trunc(n), length));
}

/* 表格编辑纯函数：返回新 table block，不修改入参；非法操作返回 null。 */
export function insertTableRow(block, index = null) {
  const data = editableTableData(block);
  if (!data) return null;
  const pos = tableInsertIndex(index, data.rows.length);
  const rows = data.rows.map((row) => row.slice());
  rows.splice(pos, 0, new Array(data.align.length).fill(''));
  return { ...block, type: 'table', rows, align: data.align.slice() };
}

export function removeTableRow(block, index) {
  const data = editableTableData(block);
  if (!data || data.rows.length <= 1) return null;
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= data.rows.length) return null;
  const rows = data.rows.filter((_, i) => i !== idx).map((row) => row.slice());
  return { ...block, type: 'table', rows, align: data.align.slice() };
}

export function insertTableColumn(block, index = null) {
  const data = editableTableData(block);
  if (!data || data.align.length >= MAX_TABLE_COLS) return null;
  const pos = tableInsertIndex(index, data.align.length);
  const rows = data.rows.map((row) => {
    const next = row.slice();
    next.splice(pos, 0, '');
    return next;
  });
  const align = data.align.slice();
  align.splice(pos, 0, 'left');
  return { ...block, type: 'table', rows, align };
}

export function removeTableColumn(block, index) {
  const data = editableTableData(block);
  if (!data || data.align.length <= 1) return null;
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= data.align.length) return null;
  const rows = data.rows.map((row) => {
    const next = row.slice();
    next.splice(idx, 1);
    return next;
  });
  const align = data.align.slice();
  align.splice(idx, 1);
  return { ...block, type: 'table', rows, align };
}

/* 块排序纯函数：把 blockId 移动到结果数组中的 toIndex（越界钳制）；返回新数组，不修改入参。 */
export function moveBlock(blocks, blockId, toIndex) {
  if (!Array.isArray(blocks)) return [];
  const from = blocks.findIndex((block) => block && block.id === blockId);
  if (from < 0) return blocks.slice();
  const n = Number(toIndex);
  if (!Number.isFinite(n)) return blocks.slice();
  const target = Math.max(0, Math.min(Math.trunc(n), blocks.length - 1));
  if (target === from) return blocks.slice();
  const next = blocks.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

export function makeBlock(type, patch = {}) {
  const t = normalizeBlockType(type);
  const p = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const providedId = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : '';
  const id = providedId || nextBlockId();
  const html = typeof p.html === 'string' ? p.html : (p.html == null ? '' : String(p.html));
  if (t === 'bullet' || t === 'numbered') return { id, type: t, html, indent: clampIndent(p.indent) };
  if (t === 'todo') return { id, type: t, html, checked: Boolean(p.checked), indent: clampIndent(p.indent) };
  if (t === 'code') {
    const text = typeof p.text === 'string' ? p.text : (p.text == null ? '' : String(p.text));
    return { id, type: 'code', html: '', text, lang: cleanLang(p.lang) };
  }
  if (t === 'table') {
    const data = buildTableData(p.rows, p.align);
    return { id, type: 'table', html: '', rows: data.rows, align: data.align };
  }
  if (t === 'divider') return { id, type: 'divider', html: '' };
  return { id, type: t, html };
}

function cloneBlock(block) {
  if (!block || typeof block !== 'object') return makeBlock('paragraph');
  const type = normalizeBlockType(block.type);
  if (type === 'table') {
    return {
      ...block,
      type,
      rows: (Array.isArray(block.rows) ? block.rows : []).map((row) => (Array.isArray(row) ? row.slice() : [])),
      align: Array.isArray(block.align) ? block.align.slice() : [],
    };
  }
  return { ...block, type };
}

export function normalizeBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    let id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id || seen.has(id)) {
      do { id = nextBlockId(); } while (seen.has(id));
    }
    seen.add(id);
    const type = normalizeBlockType(raw.type);
    const html = typeof raw.html === 'string' ? raw.html : (raw.html == null ? '' : String(raw.html));
    if (type === 'bullet' || type === 'numbered') {
      out.push({ id, type, html, indent: clampIndent(raw.indent) });
    } else if (type === 'todo') {
      out.push({ id, type, html, checked: Boolean(raw.checked), indent: clampIndent(raw.indent) });
    } else if (type === 'code') {
      const text = typeof raw.text === 'string' ? raw.text : (raw.text == null ? '' : String(raw.text));
      out.push({ id, type: 'code', html: '', text, lang: cleanLang(raw.lang) });
    } else if (type === 'table') {
      const data = buildTableData(raw.rows, raw.align);
      out.push({ id, type: 'table', html: '', rows: data.rows, align: data.align });
    } else if (type === 'divider') {
      out.push({ id, type: 'divider', html: '' });
    } else {
      out.push({ id, type, html });
    }
  }
  return out;
}

function isBlockEmpty(block) {
  if (!block) return true;
  if (block.type === 'divider') return false;
  if (block.type === 'code') return String(block.text ?? '').trim() === '';
  if (block.type === 'table') return !Array.isArray(block.rows) || block.rows.length === 0;
  return isInlineHtmlEmpty(block.html);
}

function blockCaretEnd(block) {
  if (!block) return 0;
  if (block.type === 'code') return String(block.text ?? '').length;
  if (block.type === 'table' || block.type === 'divider') return 0;
  return inlinePlainLength(block.html);
}

/* --------------------------------------------------------------------------
   Markdown -> Blocks
   -------------------------------------------------------------------------- */

const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING_RE = /^(#{1,6})[ \t]+(.*)$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/;
const LIST_RE = /^([ \t]*)([-*+]|\d+\.)[ \t]+(.*)$/;
const QUOTE_RE = /^\s*>/;

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false;
  const line = lines[index];
  const next = lines[index + 1];
  if (!line.includes('|')) return false;
  if (!next.includes('|') && !next.includes('-')) return false;
  if (!TABLE_SEPARATOR_RE.test(next)) return false;
  const sepCells = parseTableRow(next);
  if (!sepCells.length) return false;
  return sepCells.every((cell) => /^:?-+:?$/.test(cell));
}

function parseTableRow(line) {
  let trimmed = String(line ?? '').trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const PIPE = '\u0001';
  return trimmed.replace(/\\\|/g, PIPE).split('|').map((cell) => cell.replace(/\u0001/g, '|').trim());
}

function parseTableAlign(sepLine) {
  return parseTableRow(sepLine).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function listIndentOf(whitespace) {
  const expanded = String(whitespace || '').replace(/\t/g, '  ');
  return clampIndent(Math.floor(expanded.length / 2));
}

/* 安全剥离 frontmatter：避免以分割线 `---` 开头的正文被 parseFrontmatter 误判为 YAML 头 */
function stripFrontmatterSafe(markdown) {
  const source = String(markdown ?? '');
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!/^---[ \t]*\n/.test(text)) return text;
  const lines = text.slice(text.indexOf('\n') + 1).split('\n');
  let closeIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i])) { closeIdx = i; break; }
  }
  if (closeIdx <= 0) return text;
  const block = lines.slice(0, closeIdx);
  if (!block.length || !/^[A-Za-z0-9_-]+\s*:/.test(block[0])) return text;
  let hasKey = false;
  let allYamlLike = true;
  for (const line of block) {
    if (!line.trim()) continue;
    if (/^[A-Za-z0-9_-]+\s*:/.test(line)) { hasKey = true; continue; }
    if (/^\s+/.test(line) || /^\s*#/.test(line) || /^\s*-(\s|$)/.test(line)) continue;
    allYamlLike = false;
    break;
  }
  if (!hasKey || !allYamlLike) return text;
  try {
    const parsed = parseFrontmatter(text);
    return typeof parsed.body === 'string' ? parsed.body : text;
  } catch (_) {
    return text;
  }
}

export function markdownToBlocks(markdown) {
  try {
    if (typeof markdown !== 'string') return [];
    const body = stripFrontmatterSafe(markdown);
    const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }

      const fenceOpen = line.match(FENCE_OPEN_RE);
      if (fenceOpen) {
        const fenceChar = fenceOpen[1][0];
        const fenceLen = fenceOpen[1].length;
        const lang = cleanLang(fenceOpen[2] || '');
        const code = [];
        i += 1;
        const closeRe = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`);
        while (i < lines.length && !closeRe.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push(makeBlock('code', { text: code.join('\n'), lang }));
        continue;
      }

      const heading = line.match(HEADING_RE);
      if (heading) {
        const level = heading[1].length;
        const type = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
        const text = heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim();
        out.push(makeBlock(type, { html: inlineMarkdownToHtml(text) }));
        i += 1;
        continue;
      }

      if (HR_RE.test(line)) {
        out.push(makeBlock('divider'));
        i += 1;
        continue;
      }

      if (QUOTE_RE.test(line)) {
        const quoteLines = [];
        while (i < lines.length && QUOTE_RE.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        out.push(makeBlock('quote', { html: inlineMarkdownToHtml(quoteLines.join('\n')) }));
        continue;
      }

      const listMatch = line.match(LIST_RE);
      if (listMatch) {
        const indent = listIndentOf(listMatch[1]);
        const marker = listMatch[2];
        const content = listMatch[3].replace(/[ \t]+$/, '');
        if (marker === '-' || marker === '*' || marker === '+') {
          const task = content.match(/^\[([ xX])\](?:\s+(.*))?$/);
          if (task) {
            out.push(makeBlock('todo', {
              html: inlineMarkdownToHtml(task[2] || ''),
              checked: task[1].toLowerCase() === 'x',
              indent,
            }));
          } else {
            out.push(makeBlock('bullet', { html: inlineMarkdownToHtml(content), indent }));
          }
        } else {
          out.push(makeBlock('numbered', { html: inlineMarkdownToHtml(content), indent }));
        }
        i += 1;
        continue;
      }

      if (isTableStart(lines, i)) {
        const headerRaw = parseTableRow(line);
        const alignRaw = parseTableAlign(lines[i + 1]);
        const bodyRows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const cur = lines[i];
          if (FENCE_OPEN_RE.test(cur) || HEADING_RE.test(cur) || HR_RE.test(cur) || QUOTE_RE.test(cur) || LIST_RE.test(cur)) break;
          bodyRows.push(parseTableRow(cur));
          i += 1;
        }
        const cols = Math.max(headerRaw.length, alignRaw.length, ...bodyRows.map((row) => row.length), 1);
        const rows = [headerRaw, ...bodyRows].map((row) => {
          const cells = [];
          for (let c = 0; c < cols; c += 1) cells.push(inlineMarkdownToHtml(row[c] ?? ''));
          return cells;
        });
        const align = [];
        for (let c = 0; c < cols; c += 1) align.push(alignRaw[c] || 'left');
        out.push(makeBlock('table', { rows, align }));
        continue;
      }

      // 段落：收集连续非空且非块级语法的行
      const paraLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) break;
        if (FENCE_OPEN_RE.test(cur) || HEADING_RE.test(cur) || HR_RE.test(cur) || QUOTE_RE.test(cur) || LIST_RE.test(cur)) break;
        if (isTableStart(lines, i)) break;
        paraLines.push(cur.trim());
        i += 1;
      }
      if (paraLines.length) {
        out.push(makeBlock('paragraph', { html: inlineMarkdownToHtml(paraLines.join('\n')) }));
      } else {
        i += 1;
      }
    }
    return out;
  } catch (_) {
    return [];
  }
}

/* --------------------------------------------------------------------------
   Blocks -> Markdown
   -------------------------------------------------------------------------- */

function codeBlockToMarkdown(block) {
  const text = String(block.text ?? '');
  const fenceLen = Math.max(3, longestRun(text, '`') + 1);
  const fence = '`'.repeat(fenceLen);
  const lang = cleanLang(block.lang);
  const body = text.endsWith('\n') ? `${text}\n` : `${text}\n`;
  return `${fence}${lang}\n${body}${fence}`;
}

function tableBlockToMarkdown(block) {
  const rows = Array.isArray(block.rows) ? block.rows : [];
  if (!rows.length) return '';
  const align = Array.isArray(block.align) ? block.align : [];
  let cols = Math.max(1, align.length);
  for (const row of rows) if (Array.isArray(row) && row.length > cols) cols = row.length;
  const cellMd = (cell) => {
    let md = inlineHtmlToMarkdown(String(cell ?? ''));
    md = md.replace(/\s*\n\s*/g, ' ').trim();
    md = md.replace(/\|/g, '\\|');
    return md;
  };
  const header = Array.isArray(rows[0]) ? rows[0] : [];
  const headerLine = `| ${Array.from({ length: cols }, (_, i) => cellMd(header[i] ?? '')).join(' | ')} |`;
  const alignCell = (value) => (value === 'center' ? ':---:' : value === 'right' ? '---:' : '---');
  const sepLine = `| ${Array.from({ length: cols }, (_, i) => alignCell(align[i])).join(' | ')} |`;
  const bodyLines = rows.slice(1).map((row) => {
    const cells = Array.isArray(row) ? row : [];
    return `| ${Array.from({ length: cols }, (_, i) => cellMd(cells[i] ?? '')).join(' | ')} |`;
  });
  return [headerLine, sepLine, ...bodyLines].join('\n');
}

export function blocksToMarkdown(blocks) {
  try {
    const list = normalizeBlocks(blocks);
    const segments = [];
    const counters = [0, 0, 0];
    const resetNumbering = () => { counters[0] = 0; counters[1] = 0; counters[2] = 0; };

    for (const block of list) {
      if (block.type === 'divider') {
        segments.push({ list: false, text: '---' });
        resetNumbering();
        continue;
      }
      if (block.type === 'table') {
        const text = tableBlockToMarkdown(block);
        if (text) {
          segments.push({ list: false, text });
          resetNumbering();
        }
        continue;
      }
      if (block.type === 'code') {
        if (isBlockEmpty(block)) continue;
        segments.push({ list: false, text: codeBlockToMarkdown(block) });
        resetNumbering();
        continue;
      }
      if (block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo') {
        const md = inlineHtmlToMarkdown(block.html);
        if (!md.trim()) continue;
        const indent = '  '.repeat(clampIndent(block.indent));
        if (block.type === 'bullet') {
          segments.push({ list: true, text: `${indent}- ${md}` });
          resetNumbering();
        } else if (block.type === 'todo') {
          segments.push({ list: true, text: `${indent}- [${block.checked ? 'x' : ' '}] ${md}` });
          resetNumbering();
        } else {
          const level = clampIndent(block.indent);
          counters[level] += 1;
          for (let d = level + 1; d < 3; d += 1) counters[d] = 0;
          segments.push({ list: true, text: `${indent}${counters[level]}. ${md}` });
        }
        continue;
      }
      const md = inlineHtmlToMarkdown(block.html);
      if (!md.trim()) continue;
      let text = md;
      if (block.type === 'h1') text = `# ${md}`;
      else if (block.type === 'h2') text = `## ${md}`;
      else if (block.type === 'h3') text = `### ${md}`;
      else if (block.type === 'quote') {
        text = md.split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n');
      }
      segments.push({ list: false, text });
      resetNumbering();
    }

    let out = '';
    for (let i = 0; i < segments.length; i += 1) {
      if (i === 0) { out = segments[i].text; continue; }
      const prev = segments[i - 1];
      const cur = segments[i];
      out += (prev.list && cur.list ? '\n' : '\n\n') + cur.text;
    }
    return out ? `${out}\n` : '';
  } catch (_) {
    return '';
  }
}

/* --------------------------------------------------------------------------
   纯函数块操作（供编辑器与测试使用）
   -------------------------------------------------------------------------- */

export function splitBlockAt(blocks, blockId, offset) {
  const normalized = normalizeBlocks(blocks);
  const idx = normalized.findIndex((block) => block.id === blockId);
  if (idx === -1) return { blocks: normalized, newBlockId: null };
  const cur = normalized[idx];
  const out = normalized.slice();

  if (cur.type === 'divider' || cur.type === 'table') {
    return { blocks: out, newBlockId: null };
  }

  if (cur.type === 'code') {
    const text = String(cur.text ?? '');
    const pos = clampOffset(offset, text.length);
    out[idx] = { ...cur, text: text.slice(0, pos) };
    const next = makeBlock('code', { text: text.slice(pos), lang: cur.lang });
    out.splice(idx + 1, 0, next);
    return { blocks: out, newBlockId: next.id };
  }

  const plainLen = inlinePlainLength(cur.html);
  const pos = clampOffset(offset, plainLen);
  const empty = isInlineHtmlEmpty(cur.html);

  if ((cur.type === 'bullet' || cur.type === 'numbered' || cur.type === 'todo' || cur.type === 'quote') && empty) {
    out[idx] = makeBlock('paragraph', { id: cur.id, html: '' });
    return { blocks: out, newBlockId: null };
  }

  const { leftHtml, rightHtml } = splitInlineHtml(cur.html, pos);
  out[idx] = { ...cur, html: leftHtml };
  const patch = { html: rightHtml };
  let nextType = 'paragraph';
  if (cur.type === 'bullet' || cur.type === 'numbered') {
    nextType = cur.type;
    patch.indent = clampIndent(cur.indent);
  } else if (cur.type === 'todo') {
    nextType = 'todo';
    patch.indent = clampIndent(cur.indent);
    patch.checked = false;
  }
  const next = makeBlock(nextType, patch);
  out.splice(idx + 1, 0, next);
  return { blocks: out, newBlockId: next.id };
}

export function mergeBlockIntoPrevious(blocks, blockId) {
  const normalized = normalizeBlocks(blocks);
  const idx = normalized.findIndex((block) => block.id === blockId);
  if (idx === -1) return { blocks: normalized, caretBlockId: blockId ?? null, caretOffset: 0 };
  const cur = normalized[idx];
  if (cur.type === 'divider' || cur.type === 'table') {
    return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
  }

  if (cur.type === 'code') {
    const prev = idx > 0 ? normalized[idx - 1] : null;
    if (!String(cur.text ?? '')) {
      if (prev && prev.type !== 'divider' && prev.type !== 'table') {
        const next = normalized.slice();
        next.splice(idx, 1);
        return { blocks: next, caretBlockId: prev.id, caretOffset: blockCaretEnd(prev) };
      }
      const next = normalized.slice();
      next[idx] = makeBlock('paragraph', { id: cur.id, html: '' });
      return { blocks: next, caretBlockId: cur.id, caretOffset: 0 };
    }
    if (!prev) return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
    if (prev.type === 'code') {
      const prevText = String(prev.text ?? '');
      const next = normalized.slice();
      next[idx - 1] = { ...prev, text: prevText + String(cur.text ?? '') };
      next.splice(idx, 1);
      return { blocks: next, caretBlockId: prev.id, caretOffset: prevText.length };
    }
    return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
  }

  const empty = isInlineHtmlEmpty(cur.html);
  if (empty) {
    if (cur.type !== 'paragraph') {
      const next = normalized.slice();
      next[idx] = makeBlock('paragraph', { id: cur.id, html: '' });
      return { blocks: next, caretBlockId: cur.id, caretOffset: 0 };
    }
    if (idx === 0) return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
    const prev = normalized[idx - 1];
    if (prev.type === 'divider' || prev.type === 'table') {
      return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
    }
    const next = normalized.slice();
    next.splice(idx, 1);
    return { blocks: next, caretBlockId: prev.id, caretOffset: blockCaretEnd(prev) };
  }

  if (idx === 0) return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
  const prev = normalized[idx - 1];
  if (prev.type === 'divider' || prev.type === 'table' || prev.type === 'code') {
    return { blocks: normalized, caretBlockId: cur.id, caretOffset: 0 };
  }

  const prevLen = inlinePlainLength(prev.html);
  const mergedHtml = sanitizeInlineHtml((prev.html || '') + (cur.html || ''));
  const merged = { ...prev, html: mergedHtml };
  const next = normalized.slice();
  next[idx - 1] = merged;
  next.splice(idx, 1);
  return { blocks: next, caretBlockId: merged.id, caretOffset: prevLen };
}

export function indentBlock(blocks, blockId, delta) {
  if (!Array.isArray(blocks)) return [];
  const idx = blocks.findIndex((block) => block && block.id === blockId);
  if (idx === -1) return blocks;
  const block = blocks[idx];
  if (!block || !isListType(normalizeBlockType(block.type))) return blocks;
  const cur = clampIndent(block.indent);
  const step = Number.isFinite(Number(delta)) ? Math.trunc(Number(delta)) : 0;
  const nextIndent = clampIndent(cur + step);
  if (nextIndent === cur) return blocks;
  const out = blocks.slice();
  out[idx] = { ...block, indent: nextIndent };
  return out;
}

/* --------------------------------------------------------------------------
   浏览器 DOM 编辑器
   -------------------------------------------------------------------------- */

const SLASH_COMMANDS = [
  { id: 'paragraph', label: '正文', glyph: '¶', desc: '普通段落', keywords: ['paragraph', 'p', 'text', '正文', '段落'] },
  { id: 'h1', label: '标题 1', glyph: 'H1', desc: '一级标题', keywords: ['h1', 'heading', 'title', '标题', '标题1'] },
  { id: 'h2', label: '标题 2', glyph: 'H2', desc: '二级标题', keywords: ['h2', 'heading', 'subtitle', '标题', '标题2'] },
  { id: 'h3', label: '标题 3', glyph: 'H3', desc: '三级标题', keywords: ['h3', 'heading', 'subheading', '标题', '标题3'] },
  { id: 'bullet', label: '无序列表', glyph: '•', desc: '项目符号列表', keywords: ['bullet', 'ul', 'list', '无序', '列表'] },
  { id: 'numbered', label: '有序列表', glyph: '1.', desc: '编号列表', keywords: ['numbered', 'ol', 'ordered', 'list', '有序', '列表', '编号'] },
  { id: 'todo', label: '待办', glyph: '☑', desc: '可勾选待办事项', keywords: ['todo', 'task', 'check', '待办', '任务', '清单'] },
  { id: 'quote', label: '引用', glyph: '“', desc: '引用段落', keywords: ['quote', 'blockquote', '引用'] },
  { id: 'code', label: '代码块', glyph: '</>', desc: '围栏代码块', keywords: ['code', 'codeblock', 'pre', '代码', '代码块'] },
  { id: 'table', label: '表格', glyph: '▦', desc: '3×3 表格', keywords: ['table', 'grid', '表格'] },
  { id: 'divider', label: '分割线', glyph: '—', desc: '水平分割线', keywords: ['divider', 'hr', 'separator', 'line', '分割线'] },
  { id: 'link', label: '链接', glyph: '↗', desc: '插入链接', keywords: ['link', 'url', 'a', '链接'] },
  { id: 'image', label: '图片', glyph: '▣', desc: '插入本地图片', keywords: ['image', 'img', 'picture', 'photo', '图片', '插图'] },
  { id: 'file', label: '文件', glyph: '▤', desc: '插入附件文件', keywords: ['file', 'attachment', 'attach', '文件', '附件'] },
];

function filterSlashCommands(query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return SLASH_COMMANDS.slice();
  return SLASH_COMMANDS.filter((item) => {
    const haystack = `${item.label} ${item.desc || ''} ${item.id} ${(item.keywords || []).join(' ')}`.toLowerCase();
    return haystack.includes(q);
  });
}

function blockTypeClass(type) {
  if (type === 'bullet' || type === 'numbered') return 're-list';
  return `re-${type}`;
}

function canHoldCaret(type) {
  return type !== 'divider' && type !== 'table';
}

export function createRichEditor(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let root = opts.root;
  if (typeof root === 'string') {
    const globalDoc = typeof document !== 'undefined' ? document : null;
    if (!globalDoc) throw new Error('createRichEditor 需要在浏览器环境中运行');
    root = globalDoc.querySelector(root);
  }
  if (!root || root.nodeType !== 1) throw new TypeError('createRichEditor: 需要有效的 root 元素');
  const rootDoc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!rootDoc) throw new Error('createRichEditor 需要 document');
  const win = rootDoc.defaultView || globalThis;

  const placeholderText = typeof opts.placeholder === 'string' ? opts.placeholder : '输入正文，或按 / 唤起插入菜单';
  let readOnly = Boolean(opts.readOnly);
  let destroyed = false;
  let blocks = [];
  const elements = new Map();
  const renderedContent = new WeakMap();
  const renderedTable = new WeakMap();
  let placeholderEl = null;
  let composing = false;
  let lastActiveBlockId = null;
  const tableFocus = new Map();
  let dragState = null;
  let dragDropHint = null;
  let changeTimer = 0;
  let selectionTimer = 0;
  let outlineSig = '';
  let lastSelectionSig = '';
  const listeners = [];

  const slash = { open: false, blockId: null, start: 0, end: 0, query: '', items: [], index: 0, dismissed: '' };
  const linkPopover = { open: false, range: null, contentEl: null, blockId: null };
  const blockMenu = { open: false, blockId: '', mode: '', suppressClickUntil: 0 };
  const colorPicker = { open: false, prop: 'color', rect: null };
  const ctxMenu = { open: false, blockId: '', hasSelection: false, kind: '', menu: null };

  /* ---------- 基础 DOM 引用 ---------- */

  function reportError(error) {
    try {
      if (typeof opts.onError === 'function') opts.onError(error);
    } catch (_) { /* 忽略回调异常 */ }
  }

  function getGlobalSelection() {
    try { return rootDoc.getSelection ? rootDoc.getSelection() : null; } catch (_) { return null; }
  }

  function editableAttr() {
    return readOnly ? 'false' : 'true';
  }

  function setContentHtml(contentEl, html) {
    const canonical = sanitizeInlineHtml(html ?? '');
    contentEl.innerHTML = canonical;
    renderedContent.set(contentEl, { kind: 'html', html: canonical });
    hydrateMedia(contentEl);
    return canonical;
  }

  function syncHtmlContent(contentEl, html) {
    const canonical = sanitizeInlineHtml(html ?? '');
    const prev = renderedContent.get(contentEl);
    if (prev && prev.kind === 'html' && prev.html === canonical) return canonical;
    contentEl.innerHTML = canonical;
    renderedContent.set(contentEl, { kind: 'html', html: canonical });
    hydrateMedia(contentEl);
    return canonical;
  }

  function syncCodeContent(codeEl, text) {
    const value = String(text ?? '');
    const prev = renderedContent.get(codeEl);
    if (prev && prev.kind === 'code' && prev.text === value) return;
    codeEl.textContent = value;
    renderedContent.set(codeEl, { kind: 'code', text: value });
  }

  function resolveMediaUrl(path) {
    try {
      if (typeof opts.resolveMedia === 'function') {
        const val = opts.resolveMedia(String(path || ''));
        if (typeof val === 'string') return val;
      }
    } catch (_) { /* 忽略 */ }
    return '';
  }

  function hydrateMedia(scope) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    scope.querySelectorAll('img').forEach((img) => {
      const rawSrc = img.getAttribute('src') || '';
      let canonical = img.getAttribute('data-attach') || '';
      if (!canonical && rawSrc && !/^(?:data:|blob:)/i.test(rawSrc)) {
        const safeRaw = sanitizeImageSrc(rawSrc);
        if (safeRaw) canonical = safeRaw;
      }
      if (!canonical) return;
      const safe = sanitizeImageSrc(canonical);
      if (!safe) return;
      img.setAttribute('data-attach', safe);
      img.setAttribute('contenteditable', 'false');
      const resolved = resolveMediaUrl(safe);
      if (resolved) img.setAttribute('src', resolved);
      else if (!rawSrc || /^attachments\//i.test(rawSrc)) img.setAttribute('src', safe);
      if (img.getAttribute('alt') === null) img.setAttribute('alt', '');
      img.setAttribute('loading', 'lazy');
    });
    scope.querySelectorAll('a[href]').forEach((a) => {
      const rawHref = a.getAttribute('href') || '';
      let canonical = a.getAttribute('data-attach') || '';
      if (!canonical && rawHref && !/^(?:https?:|mailto:|#|data:|blob:)/i.test(rawHref)) {
        const safeRaw = sanitizeUrl(rawHref);
        if (safeRaw && isAttachmentUrl(safeRaw)) canonical = safeRaw;
      }
      if (!canonical) return;
      const safe = sanitizeUrl(canonical);
      if (!safe || !isAttachmentUrl(safe)) return;
      a.setAttribute('data-attach', safe);
      a.classList.add('rm-attachment-link');
      const label = String(a.textContent || '').trim() || safe.split('/').pop() || '附件';
      a.setAttribute('download', label);
      const resolved = resolveMediaUrl(safe);
      if (resolved) a.setAttribute('href', resolved);
      a.title = `附件：${label}`;
    });
  }

  function tableToolsDom(block) {
    const tools = rootDoc.createElement('div');
    tools.className = 're-table-tools';
    tools.setAttribute('contenteditable', 'false');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', '表格操作');
    const rows = Array.isArray(block.rows) ? block.rows : [];
    const align = Array.isArray(block.align) ? block.align : [];
    let cols = Math.max(1, align.length);
    for (const row of rows) if (Array.isArray(row) && row.length > cols) cols = row.length;
    const defs = [
      ['add-row', '＋行', '在下方插入行', false],
      ['add-col', '＋列', '在右侧插入列', cols >= MAX_TABLE_COLS],
      ['del-row', '－行', '删除当前行', rows.length <= 1],
      ['del-col', '－列', '删除当前列', cols <= 1],
    ];
    for (const [action, label, title, disabled] of defs) {
      const btn = rootDoc.createElement('button');
      btn.type = 'button';
      btn.className = `re-table-tool${action.startsWith('del-') ? ' is-danger' : ''}`;
      btn.dataset.tableAction = action;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.textContent = label;
      btn.disabled = Boolean(disabled);
      tools.appendChild(btn);
    }
    return tools;
  }

  function buildTableDom(block) {
    const wrap = rootDoc.createElement('div');
    wrap.className = 're-table-wrap';
    const table = rootDoc.createElement('table');
    table.className = 're-table';
    const rows = Array.isArray(block.rows) ? block.rows : [];
    const align = Array.isArray(block.align) ? block.align : [];
    let cols = Math.max(1, align.length);
    for (const row of rows) if (Array.isArray(row) && row.length > cols) cols = row.length;
    const thead = rootDoc.createElement('thead');
    const tbody = rootDoc.createElement('tbody');
    rows.forEach((row, rIdx) => {
      const tr = rootDoc.createElement('tr');
      for (let cIdx = 0; cIdx < cols; cIdx += 1) {
        const cell = rootDoc.createElement(rIdx === 0 ? 'th' : 'td');
        cell.className = 're-table-cell';
        cell.setAttribute('contenteditable', editableAttr());
        cell.dataset.row = String(rIdx);
        cell.dataset.col = String(cIdx);
        const alignValue = align[cIdx] === 'center' || align[cIdx] === 'right' ? align[cIdx] : 'left';
        cell.dataset.align = alignValue;
        cell.classList.add(`re-align-${alignValue}`);
        const html = setContentHtml(cell, (row && row[cIdx]) || '');
        if (row) row[cIdx] = html;
        tr.appendChild(cell);
      }
      (rIdx === 0 ? thead : tbody).appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    const scroll = rootDoc.createElement('div');
    scroll.className = 're-table-scroll';
    scroll.appendChild(table);
    wrap.appendChild(tableToolsDom(block));
    wrap.appendChild(scroll);
    renderedTable.set(wrap, JSON.stringify([block.rows || [], block.align || []]));
    return wrap;
  }

  function tableSignature(block) {
    return JSON.stringify([block.rows || [], block.align || []]);
  }

  function canonicalizeBlockForDom(block) {
    if (!block) return;
    if (block.type === 'code' || block.type === 'divider') return;
    if (block.type === 'table') {
      if (!Array.isArray(block.rows)) block.rows = buildTableData(block.rows, block.align).rows;
      block.rows = block.rows.map((row) => (Array.isArray(row) ? row.map((cell) => sanitizeInlineHtml(cell)) : []));
      return;
    }
    block.html = sanitizeInlineHtml(block.html);
  }

  function createBlockElement(block) {
    const el = rootDoc.createElement('div');
    el.className = `re-block ${blockTypeClass(block.type)}`;
    el.dataset.type = block.type;
    el.dataset.blockId = block.id;
    const dragHandle = rootDoc.createElement('button');
    dragHandle.type = 'button';
    dragHandle.className = 're-block-drag';
    dragHandle.setAttribute('contenteditable', 'false');
    dragHandle.setAttribute('draggable', 'true');
    dragHandle.setAttribute('aria-label', '拖动排序');
    dragHandle.setAttribute('aria-haspopup', 'menu');
    dragHandle.title = '拖动排序 · 点击打开块菜单';
    dragHandle.textContent = '⋮⋮';
    el.appendChild(dragHandle);
    const addBtn = rootDoc.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 're-block-add';
    addBtn.setAttribute('contenteditable', 'false');
    addBtn.setAttribute('aria-label', '在下方插入块');
    addBtn.setAttribute('aria-haspopup', 'menu');
    addBtn.title = '在下方插入块';
    addBtn.textContent = '+';
    el.appendChild(addBtn);

    if (block.type === 'code') {
      if (block.lang) el.dataset.lang = block.lang;
      const pre = rootDoc.createElement('pre');
      pre.className = 're-code';
      const codeEl = rootDoc.createElement('code');
      codeEl.className = 're-content';
      codeEl.setAttribute('contenteditable', editableAttr());
      codeEl.setAttribute('spellcheck', 'false');
      codeEl.dataset.placeholder = '输入代码…';
      codeEl.textContent = String(block.text ?? '');
      renderedContent.set(codeEl, { kind: 'code', text: String(block.text ?? '') });
      pre.appendChild(codeEl);
      el.appendChild(pre);
      return el;
    }

    if (block.type === 'divider') {
      const hr = rootDoc.createElement('hr');
      hr.className = 're-divider';
      hr.setAttribute('contenteditable', 'false');
      el.appendChild(hr);
      return el;
    }

    if (block.type === 'table') {
      el.appendChild(buildTableDom(block));
      return el;
    }

    if (block.type === 'todo') {
      if (block.checked) el.classList.add('is-done');
      el.dataset.indent = String(clampIndent(block.indent));
      const check = rootDoc.createElement('input');
      check.type = 'checkbox';
      check.className = 're-check';
      check.checked = Boolean(block.checked);
      check.setAttribute('contenteditable', 'false');
      check.setAttribute('aria-label', '标记待办完成');
      check.disabled = readOnly;
      check.tabIndex = -1;
      el.appendChild(check);
      const content = rootDoc.createElement('span');
      content.className = 're-content';
      content.setAttribute('contenteditable', editableAttr());
      setContentHtml(content, block.html);
      el.appendChild(content);
      return el;
    }

    if (block.type === 'bullet' || block.type === 'numbered') {
      const listKind = block.type === 'numbered' ? 'ol' : 'ul';
      el.dataset.list = listKind;
      el.dataset.listType = listKind;
      el.dataset.indent = String(clampIndent(block.indent));
      if (block.type === 'numbered') el.dataset.index = '1';
      const content = rootDoc.createElement('div');
      content.className = 're-content';
      content.setAttribute('contenteditable', editableAttr());
      setContentHtml(content, block.html);
      el.appendChild(content);
      return el;
    }

    // paragraph / h1 / h2 / h3 / quote
    const content = rootDoc.createElement('div');
    content.className = 're-content';
    content.setAttribute('contenteditable', editableAttr());
    setContentHtml(content, block.html);
    el.appendChild(content);
    return el;
  }

  function updateBlockElement(el, block) {
    if (el.dataset.type !== block.type) return;
    if (block.type === 'divider') return;
    if (block.type === 'code') {
      if (block.lang) el.dataset.lang = block.lang; else delete el.dataset.lang;
      const codeEl = el.querySelector('code.re-content');
      if (codeEl) {
        syncCodeContent(codeEl, block.text);
        codeEl.setAttribute('contenteditable', editableAttr());
      }
      return;
    }
    if (block.type === 'table') {
      const wrap = el.querySelector('.re-table-wrap');
      const sig = tableSignature(block);
      if (!wrap || renderedTable.get(wrap) !== sig) {
        const nextWrap = buildTableDom(block);
        if (wrap) wrap.replaceWith(nextWrap); else el.appendChild(nextWrap);
      }
      el.querySelectorAll('.re-table-cell').forEach((cell) => cell.setAttribute('contenteditable', editableAttr()));
      return;
    }
    if (block.type === 'todo') {
      el.classList.toggle('is-done', Boolean(block.checked));
      el.dataset.indent = String(clampIndent(block.indent));
      const check = el.querySelector('input.re-check');
      if (check) { check.checked = Boolean(block.checked); check.disabled = readOnly; }
      const content = el.querySelector('.re-content');
      if (content) {
        block.html = syncHtmlContent(content, block.html);
        content.setAttribute('contenteditable', editableAttr());
      }
      return;
    }
    if (block.type === 'bullet' || block.type === 'numbered') {
      const listKind = block.type === 'numbered' ? 'ol' : 'ul';
      el.dataset.list = listKind;
      el.dataset.listType = listKind;
      el.dataset.indent = String(clampIndent(block.indent));
      const content = el.querySelector('.re-content');
      if (content) {
        block.html = syncHtmlContent(content, block.html);
        content.setAttribute('contenteditable', editableAttr());
      }
      return;
    }
    const content = el.querySelector('.re-content');
    if (content) {
      block.html = syncHtmlContent(content, block.html);
      content.setAttribute('contenteditable', editableAttr());
    }
  }

  function refreshListOrdinals() {
    const counters = [0, 0, 0];
    for (const block of blocks) {
      const el = elements.get(block.id);
      if (block.type !== 'numbered') {
        counters[0] = 0; counters[1] = 0; counters[2] = 0;
        continue;
      }
      const level = clampIndent(block.indent);
      counters[level] += 1;
      for (let d = level + 1; d < 3; d += 1) counters[d] = 0;
      if (el) {
        el.dataset.list = 'ol';
        el.dataset.listType = 'ol';
        el.dataset.index = String(counters[level]);
        el.dataset.indent = String(level);
      }
    }
  }

  function refreshPlaceholder() {
    let target = null;
    const onlyEmptyParagraph = blocks.length === 1 && blocks[0].type === 'paragraph' && isInlineHtmlEmpty(blocks[0].html);
    if (onlyEmptyParagraph) {
      const blockEl = elements.get(blocks[0].id);
      const content = blockEl ? blockEl.querySelector('.re-content') : null;
      if (content) {
        target = content;
        content.setAttribute('data-placeholder', placeholderText);
        blockEl.classList.add('re-placeholder');
      }
    }
    if (placeholderEl && placeholderEl !== target) {
      placeholderEl.removeAttribute('data-placeholder');
      const oldBlock = placeholderEl.closest ? placeholderEl.closest('.re-block') : null;
      if (oldBlock) oldBlock.classList.remove('re-placeholder');
    }
    placeholderEl = target;
    editorEl.classList.toggle('is-empty', onlyEmptyParagraph);
  }

  function syncDom(nextBlocks) {
    nextBlocks.forEach(canonicalizeBlockForDom);
    const nextIds = new Set(nextBlocks.map((block) => block.id));
    for (const [id, el] of Array.from(elements.entries())) {
      if (!nextIds.has(id)) {
        if (el.parentNode === blocksEl) el.remove();
        elements.delete(id);
      }
    }
    let cursor = blocksEl.firstChild;
    for (const block of nextBlocks) {
      let el = elements.get(block.id) || null;
      if (el && el.dataset.type !== block.type) {
        const fresh = createBlockElement(block);
        if (el.parentNode === blocksEl) {
          if (cursor === el) cursor = el.nextSibling;
          el.replaceWith(fresh);
        } else {
          blocksEl.insertBefore(fresh, cursor);
        }
        el = fresh;
      } else if (!el) {
        el = createBlockElement(block);
        blocksEl.insertBefore(el, cursor);
      }
      if (cursor === el) {
        cursor = el.nextSibling;
      } else if (cursor) {
        blocksEl.insertBefore(el, cursor);
      } else if (el.parentNode !== blocksEl || el.nextSibling) {
        blocksEl.appendChild(el);
      }
      elements.set(block.id, el);
      if (el.dataset.type === block.type) updateBlockElement(el, block);
    }
    refreshListOrdinals();
    refreshPlaceholder();
  }

  function renderAll() {
    blocksEl.textContent = '';
    elements.clear();
    placeholderEl = null;
    const frag = rootDoc.createDocumentFragment();
    for (const block of blocks) {
      canonicalizeBlockForDom(block);
      const el = createBlockElement(block);
      elements.set(block.id, el);
      frag.appendChild(el);
    }
    blocksEl.appendChild(frag);
    refreshListOrdinals();
    refreshPlaceholder();
  }

  function loadBlocks(rawBlocks, loadOpts = {}) {
    const normalized = normalizeBlocks(rawBlocks);
    blocks = ensureTrailingEditable(normalized.length ? normalized : [makeBlock('paragraph')]);
    renderAll();
    hideSlash();
    closeLinkPopover(false);
    hideSelectionTools();
    hideBlockMenu();
    hideColorPicker();
    hideContextMenu();
    const firstEditable = blocks.find((block) => canHoldCaret(block.type)) || blocks[0];
    lastActiveBlockId = firstEditable ? firstEditable.id : null;
    lastSelectionSig = '';
    if (loadOpts.emitOutline !== false) emitOutline(true);
    return blocks;
  }

  function ensureTrailingEditable(list) {
    if (!Array.isArray(list) || !list.length) return [makeBlock('paragraph')];
    const last = list[list.length - 1];
    if (last && (last.type === 'divider' || last.type === 'code' || last.type === 'table')) {
      return list.concat([makeBlock('paragraph')]);
    }
    return list;
  }

  /* ---------- 元素与选区工具 ---------- */

  const editorEl = rootDoc.createElement('div');
  editorEl.className = 're-editor';
  editorEl.setAttribute('role', 'group');
  editorEl.setAttribute('aria-label', '所见即所得编辑器');
  editorEl.setAttribute('aria-multiline', 'true');
  if (readOnly) {
    editorEl.classList.add('is-readonly');
    editorEl.setAttribute('aria-readonly', 'true');
  }
  const blocksEl = rootDoc.createElement('div');
  blocksEl.className = 're-blocks';
  editorEl.appendChild(blocksEl);

  const slashEl = rootDoc.createElement('div');
  slashEl.className = 're-slash';
  slashEl.setAttribute('role', 'listbox');
  slashEl.setAttribute('aria-label', '插入命令');
  slashEl.hidden = true;
  slashEl.style.position = 'absolute';
  editorEl.appendChild(slashEl);

  const linkEl = rootDoc.createElement('div');
  linkEl.className = 're-link-pop';
  linkEl.hidden = true;
  linkEl.style.position = 'absolute';
  const linkInput = rootDoc.createElement('input');
  linkInput.type = 'url';
  linkInput.className = 're-link-input';
  linkInput.placeholder = '输入链接地址 https://…';
  linkInput.setAttribute('aria-label', '链接地址');
  linkInput.autocomplete = 'off';
  linkInput.spellcheck = false;
  const linkApplyBtn = rootDoc.createElement('button');
  linkApplyBtn.type = 'button';
  linkApplyBtn.className = 're-link-apply';
  linkApplyBtn.textContent = '应用';
  const linkCancelBtn = rootDoc.createElement('button');
  linkCancelBtn.type = 'button';
  linkCancelBtn.className = 're-link-cancel';
  linkCancelBtn.textContent = '取消';
  linkEl.appendChild(linkInput);
  linkEl.appendChild(linkApplyBtn);
  linkEl.appendChild(linkCancelBtn);
  editorEl.appendChild(linkEl);

  const selToolsEl = rootDoc.createElement('div');
  selToolsEl.className = 're-sel-tools';
  selToolsEl.hidden = true;
  selToolsEl.setAttribute('role', 'toolbar');
  selToolsEl.setAttribute('aria-label', '文字格式');
  selToolsEl.style.position = 'fixed';
  const selCmdDefs = [
    ['bold', 'B', '加粗 (Ctrl+B)'],
    ['italic', 'I', '斜体 (Ctrl+I)'],
    ['strike', 'S', '删除线'],
    ['code', '</>', '行内代码'],
    ['link', '链接', '插入或移除链接 (Ctrl+K)'],
    ['color', 'A', '文字颜色'],
    ['bg', '▨', '背景高亮'],
    ['clear', '清除格式', '清除文字格式'],
  ];
  for (const [cmd, label, title] of selCmdDefs) {
    const btn = rootDoc.createElement('button');
    btn.type = 'button';
    btn.className = `re-sel-btn${cmd === 'link' || cmd === 'clear' ? ' is-text' : ''}`;
    btn.dataset.selCmd = cmd;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.setAttribute('aria-pressed', 'false');
    const glyph = rootDoc.createElement('span');
    if (cmd === 'bold') glyph.className = 're-sel-glyph is-bold';
    else if (cmd === 'italic') glyph.className = 're-sel-glyph is-italic';
    else if (cmd === 'strike') glyph.className = 're-sel-glyph is-strike';
    else if (cmd === 'code') glyph.className = 're-sel-glyph is-mono';
    else if (cmd === 'color') glyph.className = 're-sel-glyph is-color';
    else if (cmd === 'bg') glyph.className = 're-sel-glyph is-bg';
    else glyph.className = 're-sel-glyph is-label';
    glyph.textContent = label;
    btn.appendChild(glyph);
    selToolsEl.appendChild(btn);
  }
  const blockMenuEl = rootDoc.createElement('div');
  blockMenuEl.className = 're-block-menu';
  blockMenuEl.hidden = true;
  blockMenuEl.setAttribute('role', 'menu');
  blockMenuEl.style.position = 'fixed';
  const colorPopEl = rootDoc.createElement('div');
  colorPopEl.className = 're-color-pop';
  colorPopEl.hidden = true;
  colorPopEl.setAttribute('role', 'dialog');
  colorPopEl.setAttribute('aria-label', '文字颜色');
  colorPopEl.style.position = 'fixed';
  const ctxMenuEl = rootDoc.createElement('div');
  ctxMenuEl.className = 're-ctx-menu';
  ctxMenuEl.hidden = true;
  ctxMenuEl.setAttribute('role', 'menu');
  ctxMenuEl.style.position = 'fixed';
  const ctxSubEl = rootDoc.createElement('div');
  ctxSubEl.className = 're-ctx-sub';
  ctxSubEl.hidden = true;
  ctxSubEl.setAttribute('role', 'menu');
  ctxSubEl.style.position = 'fixed';
  const floatingHost = rootDoc.body || editorEl;
  floatingHost.appendChild(selToolsEl);
  floatingHost.appendChild(blockMenuEl);
  floatingHost.appendChild(colorPopEl);
  floatingHost.appendChild(ctxMenuEl);
  floatingHost.appendChild(ctxSubEl);

  while (root.firstChild) root.removeChild(root.firstChild);
  root.appendChild(editorEl);

  function getBlock(blockId) {
    if (!blockId) return null;
    for (const block of blocks) if (block.id === blockId) return block;
    return null;
  }

  function getBlockIndex(blockId) {
    if (!blockId) return -1;
    for (let i = 0; i < blocks.length; i += 1) if (blocks[i].id === blockId) return i;
    return -1;
  }

  function getPrimaryContent(blockEl, block) {
    if (!blockEl || !block) return null;
    if (block.type === 'code') return blockEl.querySelector('code.re-content');
    if (block.type === 'table' || block.type === 'divider') return null;
    return blockEl.querySelector('.re-content');
  }

  function getTableCells(blockEl) {
    if (!blockEl) return [];
    return Array.from(blockEl.querySelectorAll('.re-table-cell'));
  }

  function rememberTableFocus(ctx) {
    if (!ctx || ctx.kind !== 'table' || !ctx.block || !ctx.cell) return;
    const row = Number(ctx.cell.dataset.row);
    const col = Number(ctx.cell.dataset.col);
    if (Number.isInteger(row) && Number.isInteger(col)) tableFocus.set(ctx.block.id, { row, col });
  }

  function elementFromNode(node) {
    if (!node) return null;
    if (node.nodeType === 1) return node;
    if (node.nodeType === 3) return node.parentElement || null;
    return null;
  }

  function closestBlockElement(node) {
    const el = elementFromNode(node);
    if (!el || !editorEl.contains(el)) return null;
    const blockEl = el.closest ? el.closest('.re-block') : null;
    if (!blockEl || !blocksEl.contains(blockEl)) return null;
    return blockEl;
  }

  function getSelectionContext() {
    const sel = getGlobalSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!editorEl.contains(range.startContainer)) return null;
    const blockEl = closestBlockElement(range.startContainer);
    if (!blockEl) return null;
    const block = getBlock(blockEl.dataset.blockId);
    if (!block) return null;
    if (block.type === 'table') {
      const cell = elementFromNode(range.startContainer)?.closest?.('.re-table-cell');
      if (!cell || !blockEl.contains(cell)) return null;
      return { sel, range: range.cloneRange(), block, blockEl, contentEl: cell, cell, kind: 'table' };
    }
    if (block.type === 'divider') return null;
    const contentEl = elementFromNode(range.startContainer)?.closest?.('.re-content');
    if (!contentEl || !blockEl.contains(contentEl)) return null;
    if (contentEl !== getPrimaryContent(blockEl, block)) return null;
    return { sel, range: range.cloneRange(), block, blockEl, contentEl, cell: null, kind: block.type === 'code' ? 'code' : 'inline' };
  }

  function countNodePlain(node) {
    if (!node) return 0;
    if (node.nodeType === 3) return String(node.nodeValue || '').length;
    if (node.nodeType !== 1) return 0;
    const nodeName = node.nodeName.toLowerCase();
    if (nodeName === 'br' || nodeName === 'img') return 1;
    let total = 0;
    for (const child of Array.from(node.childNodes)) total += countNodePlain(child);
    return total;
  }

  function getOffsetInElement(el, container, offset) {
    if (!el || !container || !el.contains(container)) return null;
    let total = 0;
    let found = false;
    const walk = (node) => {
      if (found) return;
      if (node === container) {
        if (node.nodeType === 3) {
          total += Math.min(Math.max(0, offset), String(node.nodeValue || '').length);
          found = true;
          return;
        }
        const limit = Math.min(Math.max(0, offset), node.childNodes.length);
        for (let i = 0; i < limit; i += 1) total += countNodePlain(node.childNodes[i]);
        found = true;
        return;
      }
      if (node.nodeType === 3) { total += String(node.nodeValue || '').length; return; }
      if (node.nodeType !== 1) return;
      const nodeName = node.nodeName.toLowerCase();
      if (nodeName === 'br' || nodeName === 'img') { total += 1; return; }
      for (const child of Array.from(node.childNodes)) {
        if (found) return;
        walk(child);
      }
    };
    walk(el);
    return found ? total : null;
  }

  function getCaretOffset(ctx) {
    if (!ctx) return null;
    if (!ctx.sel || !ctx.sel.isCollapsed) return null;
    if (!ctx.contentEl.contains(ctx.sel.anchorNode) && ctx.sel.anchorNode !== ctx.contentEl) return null;
    return getOffsetInElement(ctx.contentEl, ctx.sel.anchorNode, ctx.sel.anchorOffset);
  }

  function placeCaretAt(el, offset) {
    const sel = getGlobalSelection();
    if (!sel) return;
    const range = rootDoc.createRange();
    let remaining = Math.max(0, Number(offset) || 0);
    let placed = false;
    const walk = (node) => {
      if (placed) return;
      if (node.nodeType === 3) {
        const len = String(node.nodeValue || '').length;
        if (remaining <= len) {
          range.setStart(node, remaining);
          range.collapse(true);
          placed = true;
          return;
        }
        remaining -= len;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.nodeName.toLowerCase();
      if (tag === 'br' || tag === 'img') {
        if (remaining === 0) {
          range.setStartBefore(node);
          range.collapse(true);
          placed = true;
          return;
        }
        remaining -= 1;
        if (remaining === 0) {
          range.setStartAfter(node);
          range.collapse(true);
          placed = true;
        }
        return;
      }
      for (const child of Array.from(node.childNodes)) {
        if (placed) return;
        walk(child);
      }
    };
    walk(el);
    if (!placed) {
      range.selectNodeContents(el);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function getNodePlainLength(el) {
    return countNodePlain(el);
  }

  function getNodePlainText(el) {
    let out = '';
    const walk = (node) => {
      if (node.nodeType === 3) { out += String(node.nodeValue || ''); return; }
      if (node.nodeType !== 1) return;
      const nodeName = node.nodeName.toLowerCase();
      if (nodeName === 'br') { out += '\n'; return; }
      if (nodeName === 'img') { out += '\uFFFC'; return; }
      for (const child of Array.from(node.childNodes)) walk(child);
    };
    walk(el);
    return out;
  }

  function extractTextWithBreaks(el) {
    let out = '';
    const walk = (node, isRoot) => {
      if (node.nodeType === 3) { out += String(node.nodeValue || ''); return; }
      if (node.nodeType !== 1) return;
      const tag = node.nodeName.toLowerCase();
      if (tag === 'br') { out += '\n'; return; }
      if (tag === 'script' || tag === 'style') return;
      const blockLike = !isRoot && (tag === 'div' || tag === 'p' || tag === 'li');
      if (blockLike && out && !out.endsWith('\n')) out += '\n';
      for (const child of Array.from(node.childNodes)) walk(child, false);
    };
    walk(el, true);
    return out;
  }

  function serializeEditableHtml(el) {
    const serializeChildren = (node) => {
      let result = '';
      for (const child of Array.from(node.childNodes)) {
        const part = serializeNode(child);
        if (!part) continue;
        const isBlock = child.nodeType === 1 && /^(div|p|li)$/i.test(child.nodeName);
        if (isBlock && result && !result.endsWith('<br>')) result += '<br>';
        result += part;
      }
      return result;
    };
    const serializeNode = (node) => {
      if (node.nodeType === 3) return escapeHtml(String(node.nodeValue || '').replace(/\u00A0/g, ' '));
      if (node.nodeType !== 1) return '';
      const tag = node.nodeName.toLowerCase();
      if (tag === 'br') return '<br>';
      if (tag === 'script' || tag === 'style') return '';
      if (tag === 'img') {
        const src = sanitizeImageSrc(node.getAttribute('data-attach') || node.getAttribute('src') || '');
        if (!src) return '';
        const alt = node.getAttribute('alt') || '';
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">`;
      }
      if (tag === 'span') {
        const style = sanitizeInlineStyle(node.getAttribute('style'));
        const inner = serializeChildren(node);
        if (!inner) return '';
        return style ? `<span style="${escapeHtml(style)}">${inner}</span>` : inner;
      }
      if (tag === 'code') {
        const text = extractTextWithBreaks(node).replace(/\u00A0/g, ' ');
        return text ? `<code>${escapeHtml(text)}</code>` : '';
      }
      if (tag === 'strong' || tag === 'b') {
        const inner = serializeChildren(node);
        return inner ? `<strong>${inner}</strong>` : '';
      }
      if (tag === 'em' || tag === 'i') {
        const inner = serializeChildren(node);
        return inner ? `<em>${inner}</em>` : '';
      }
      if (tag === 'del' || tag === 's' || tag === 'strike') {
        const inner = serializeChildren(node);
        return inner ? `<del>${inner}</del>` : '';
      }
      if (tag === 'a') {
        const inner = serializeChildren(node);
        if (!inner) return '';
        const url = sanitizeUrl(node.getAttribute('data-attach') || node.getAttribute('href'));
        if (!url) return inner;
        const external = /^https?:/i.test(url);
        return `<a href="${escapeHtml(url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${inner}</a>`;
      }
      return serializeChildren(node);
    };
    return serializeChildren(el);
  }

  function readBlockFromDom(blockEl, block) {
    if (!blockEl || !block) return block;
    if (block.type === 'code') {
      const codeEl = blockEl.querySelector('code.re-content');
      if (codeEl) {
        const text = extractTextWithBreaks(codeEl).replace(/\u00A0/g, ' ');
        block.text = text;
        renderedContent.set(codeEl, { kind: 'code', text });
      }
      return block;
    }
    if (block.type === 'table') {
      blockEl.querySelectorAll('.re-table-cell').forEach((cell) => {
        const r = Number(cell.dataset.row);
        const c = Number(cell.dataset.col);
        if (!Number.isInteger(r) || !Number.isInteger(c) || !Array.isArray(block.rows?.[r])) return;
        const html = serializeEditableHtml(cell);
        block.rows[r][c] = html;
        renderedContent.set(cell, { kind: 'html', html });
      });
      return block;
    }
    if (block.type === 'divider') return block;
    const contentEl = getPrimaryContent(blockEl, block);
    if (contentEl) {
      const html = serializeEditableHtml(contentEl);
      block.html = html;
      renderedContent.set(contentEl, { kind: 'html', html });
    }
    return block;
  }

  /* ---------- 光标聚焦与选区状态 ---------- */

  function findAncestorTag(node, tagName, boundary) {
    let el = elementFromNode(node);
    const stop = boundary ? boundary.parentNode : null;
    while (el) {
      if (el.nodeType === 1 && el.nodeName.toLowerCase() === tagName) return el;
      if (el === boundary) break;
      if (el === stop) break;
      el = el.parentElement;
    }
    return null;
  }

  function focusBlockCaret(blockId, offset = null, focusOpts = {}) {
    if (destroyed) return false;
    const block = getBlock(blockId);
    const blockEl = elements.get(blockId);
    if (!block || !blockEl) return false;
    if (block.type === 'divider') return false;
    if (block.type === 'table') {
      const cells = getTableCells(blockEl);
      if (!cells.length) return false;
      let targetCell = cells[0];
      if (focusOpts.cell) {
        const found = cells.find((cell) => Number(cell.dataset.row) === focusOpts.cell.row && Number(cell.dataset.col) === focusOpts.cell.col);
        if (found) targetCell = found;
      }
      lastActiveBlockId = blockId;
      if (readOnly) {
        try { targetCell.scrollIntoView({ block: 'nearest' }); } catch (_) { /* 忽略 */ }
        return true;
      }
      try { targetCell.focus({ preventScroll: Boolean(focusOpts.preventScroll) }); } catch (_) { try { targetCell.focus(); } catch (__) { /* 忽略 */ } }
      const total = getNodePlainLength(targetCell);
      let cellOffset = offset;
      if (cellOffset === null || cellOffset === undefined) cellOffset = focusOpts.toStart ? 0 : total;
      placeCaretAt(targetCell, clampOffset(cellOffset, total));
      return true;
    }
    const contentEl = getPrimaryContent(blockEl, block);
    if (!contentEl) return false;
    lastActiveBlockId = blockId;
    if (readOnly) {
      try { contentEl.scrollIntoView({ block: 'nearest' }); } catch (_) { /* 忽略 */ }
      return true;
    }
    try { contentEl.focus({ preventScroll: Boolean(focusOpts.preventScroll) }); } catch (_) { try { contentEl.focus(); } catch (__) { /* 忽略 */ } }
    const total = getNodePlainLength(contentEl);
    let off = offset;
    if (off === null || off === undefined) off = focusOpts.toStart ? 0 : total;
    placeCaretAt(contentEl, clampOffset(off, total));
    return true;
  }

  function focus(blockId) {
    if (destroyed) return false;
    const existing = getSelectionContext();
    if (existing && !readOnly) {
      try { existing.contentEl.focus({ preventScroll: true }); } catch (_) { try { existing.contentEl.focus(); } catch (__) { /* 忽略 */ } }
      const sel = getGlobalSelection();
      if (sel) {
        try { sel.removeAllRanges(); sel.addRange(existing.range); } catch (_) { /* 忽略 */ }
      }
      lastActiveBlockId = existing.block.id;
      emitSelection(true);
      return true;
    }
    let target = blockId ? getBlock(blockId) : getBlock(lastActiveBlockId);
    if (!target) target = blocks.find((block) => canHoldCaret(block.type)) || blocks[0];
    if (!target) return false;
    if (target.type === 'divider') {
      const fallback = blocks.find((block) => canHoldCaret(block.type));
      if (!fallback) return false;
      target = fallback;
    }
    if (target.type === 'table') {
      const ok = focusBlockCaret(target.id, null, { cell: { row: 0, col: 0 } });
      if (ok && !readOnly) emitSelection(true);
      return ok;
    }
    const ok = focusBlockCaret(target.id, null);
    if (ok) emitSelection(true);
    return ok;
  }

  function blur() {
    if (destroyed) return;
    hideSlash();
    closeLinkPopover(false);
    const active = rootDoc.activeElement;
    if (active && editorEl.contains(active) && typeof active.blur === 'function') {
      try { active.blur(); } catch (_) { /* 忽略 */ }
    }
  }

  function emitSelection(force = false) {
    const state = computeSelectionState();
    const sig = JSON.stringify(state);
    if (!force && sig === lastSelectionSig) return;
    lastSelectionSig = sig;
    if (typeof opts.onSelection === 'function') {
      try { opts.onSelection(state); } catch (error) { reportError(error); }
    }
  }

  function scheduleSelectionEmit() {
    if (destroyed) return;
    if (selectionTimer) return;
    selectionTimer = win.setTimeout(() => {
      selectionTimer = 0;
      if (destroyed) return;
      const ctx = getSelectionContext();
      if (ctx) emitSelection(false);
      updateSelectionTools();
    }, 0);
  }

  function computeSelectionState() {
    const base = {
      blockType: 'paragraph', type: 'paragraph', blockId: null,
      bold: false, italic: false, strike: false, code: false, link: false,
      marks: { bold: false, italic: false, strike: false, code: false, link: false },
    };
    const ctx = getSelectionContext();
    if (!ctx) return base;
    base.blockType = ctx.block.type;
    base.type = ctx.block.type;
    base.blockId = ctx.block.id;
    if (ctx.block.type === 'code' || ctx.block.type === 'divider') return base;
    const scope = ctx.contentEl;
    const anchorEl = elementFromNode(ctx.sel.anchorNode) || scope;
    const inside = (selector) => {
      const found = anchorEl.closest ? anchorEl.closest(selector) : null;
      return Boolean(found && (found === scope || scope.contains(found)));
    };
    const queryState = (cmd) => {
      try {
        if (ctx.sel.isCollapsed && typeof rootDoc.queryCommandState === 'function') return Boolean(rootDoc.queryCommandState(cmd));
      } catch (_) { /* 忽略 */ }
      return false;
    };
    const bold = inside('strong, b') || queryState('bold');
    const italic = inside('em, i') || queryState('italic');
    const strike = inside('del, s, strike') || queryState('strikeThrough');
    const code = inside('code');
    const link = inside('a[href]');
    base.bold = bold;
    base.italic = italic;
    base.strike = strike;
    base.code = code;
    base.link = link;
    base.marks = { bold, italic, strike, code, link };
    return base;
  }

  /* ---------- 计算大纲 ---------- */

  function computeOutline() {
    const out = [];
    for (const block of blocks) {
      if (block.type !== 'h1' && block.type !== 'h2' && block.type !== 'h3') continue;
      const text = inlineHtmlToPlainText(block.html).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      out.push({ level: Number(block.type[1]), text, id: block.id, blockId: block.id });
    }
    return out;
  }

  function emitOutline(force = false) {
    const list = computeOutline();
    const sig = JSON.stringify(list.map((h) => [h.level, h.text, h.id]));
    if (!force && sig === outlineSig) return;
    outlineSig = sig;
    if (typeof opts.onOutline === 'function') {
      try { opts.onOutline(list.map((h) => ({ ...h }))); } catch (error) { reportError(error); }
    }
  }

  /* ---------- 变更通知 ---------- */

  function scheduleChange() {
    if (destroyed) return;
    if (typeof opts.onTouch === 'function') {
      try { opts.onTouch(); } catch (_) { /* 忽略 */ }
    }
    if (changeTimer) win.clearTimeout(changeTimer);
    changeTimer = win.setTimeout(() => {
      changeTimer = 0;
      if (destroyed) return;
      emitOutline(false);
      if (typeof opts.onChange === 'function') {
        try { opts.onChange(blocksToMarkdown(blocks), getBlocks()); } catch (error) { reportError(error); }
      }
    }, 120);
  }

  /* ---------- 斜杠菜单 ---------- */

  function positionFloating(el, contentEl) {
    const caretRect = (() => {
      const sel = getGlobalSelection();
      if (sel && sel.rangeCount && editorEl.contains(sel.anchorNode)) {
        try {
          const range = sel.getRangeAt(0).cloneRange();
          range.collapse(true);
          const rect = range.getBoundingClientRect();
          if (rect && (rect.top || rect.left || rect.bottom || rect.height)) return rect;
          const rects = range.getClientRects ? range.getClientRects() : null;
          if (rects && rects.length) return rects[rects.length - 1];
        } catch (_) { /* 忽略 */ }
      }
      try { return contentEl.getBoundingClientRect(); } catch (_) { return null; }
    })();
    const editorRect = editorEl.getBoundingClientRect();
    let top = 6;
    let left = 8;
    if (caretRect) {
      top = caretRect.bottom - editorRect.top + 6 + editorEl.scrollTop;
      left = caretRect.left - editorRect.left;
    }
    if (!Number.isFinite(top) || top < 0) top = 0;
    if (!Number.isFinite(left) || left < 0) left = 0;
    const maxLeft = Math.max(0, (editorEl.clientWidth || 0) - 280);
    if (left > maxLeft) left = maxLeft;
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  function renderSlashMenu() {
    slashEl.textContent = '';
    if (!slash.items.length) {
      const empty = rootDoc.createElement('div');
      empty.className = 're-slash-empty';
      empty.textContent = '没有匹配的命令';
      slashEl.appendChild(empty);
      return;
    }
    const listEl = rootDoc.createElement('div');
    listEl.className = 're-slash-list';
    slash.items.forEach((item, idx) => {
      const btn = rootDoc.createElement('button');
      btn.type = 'button';
      btn.className = `re-slash-item${idx === slash.index ? ' is-active' : ''}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', idx === slash.index ? 'true' : 'false');
      btn.dataset.slashId = item.id;
      const glyph = rootDoc.createElement('span');
      glyph.className = 're-slash-glyph';
      glyph.textContent = item.glyph || '';
      const label = rootDoc.createElement('span');
      label.className = 're-slash-label';
      label.textContent = item.label || '';
      const desc = rootDoc.createElement('span');
      desc.className = 're-slash-desc';
      desc.textContent = item.desc || '';
      btn.appendChild(glyph);
      btn.appendChild(label);
      btn.appendChild(desc);
      listEl.appendChild(btn);
    });
    slashEl.appendChild(listEl);
  }

  function setSlashIndex(next) {
    if (!slash.items.length) return;
    const len = slash.items.length;
    slash.index = ((next % len) + len) % len;
    const items = slashEl.querySelectorAll('.re-slash-item');
    items.forEach((btn, idx) => {
      const active = idx === slash.index;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        try { btn.scrollIntoView({ block: 'nearest' }); } catch (_) { /* 忽略 */ }
      }
    });
  }

  function hideSlash() {
    slash.open = false;
    slash.blockId = null;
    slash.query = '';
    slash.items = [];
    slash.index = 0;
    slashEl.hidden = true;
    slashEl.textContent = '';
  }

  function openSlashMenu(block, contentEl, token) {
    const key = `${block.id}:${token.start}`;
    if (slash.dismissed && slash.dismissed !== key) slash.dismissed = '';
    hideSelectionTools();
    hideBlockMenu();
    slash.open = true;
    slash.blockId = block.id;
    slash.start = token.start;
    slash.end = token.end;
    slash.query = token.query;
    slash.index = 0;
    slash.items = filterSlashCommands(token.query);
    renderSlashMenu();
    positionFloating(slashEl, contentEl);
    slashEl.hidden = false;
  }

  function updateSlashFromInput(block, contentEl) {
    const ctx = getSelectionContext();
    if (!ctx || ctx.block.id !== block.id || ctx.kind !== 'inline' || ctx.contentEl !== contentEl) {
      if (slash.open) hideSlash();
      return;
    }
    const caret = getCaretOffset(ctx);
    if (caret === null) {
      if (slash.open) hideSlash();
      return;
    }
    const plain = getNodePlainText(contentEl);
    const before = plain.slice(0, caret);
    const nl = before.lastIndexOf('\n');
    const lineStart = nl + 1;
    const seg = before.slice(lineStart);
    const match = seg.match(/^\/([^\s/]*)$/);
    if (!match) {
      if (slash.open) hideSlash();
      return;
    }
    const key = `${block.id}:${lineStart}`;
    if (slash.dismissed && slash.dismissed === key) {
      if (slash.open) hideSlash();
      return;
    }
    openSlashMenu(block, contentEl, { start: lineStart, end: caret, query: match[1] });
  }

  function validateSlashSelection() {
    if (!slash.open) return;
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind !== 'inline' || ctx.block.id !== slash.blockId) { hideSlash(); return; }
    const caret = getCaretOffset(ctx);
    if (caret === null) { hideSlash(); return; }
    const plain = getNodePlainText(ctx.contentEl);
    const before = plain.slice(0, caret);
    const nl = before.lastIndexOf('\n');
    const lineStart = nl + 1;
    const seg = before.slice(lineStart);
    if (lineStart !== slash.start || !/^\/[^\s/]*$/.test(seg)) hideSlash();
  }

  function removePlainRangeFromBlock(block, start, end) {
    const plain = inlineHtmlToPlainText(block.html);
    const s = clampOffset(start, plain.length);
    const e = clampOffset(end, plain.length);
    const first = splitInlineHtml(block.html, s);
    const second = splitInlineHtml(first.rightHtml, Math.max(0, e - s));
    return first.leftHtml + second.rightHtml;
  }

  function applyBlockTypeConversion(block, targetType, extra = {}) {
    const type = normalizeBlockType(targetType);
    const srcHtml = block.type === 'code'
      ? escapeHtml(String(block.text ?? '')).replace(/\n/g, '<br>')
      : (block.type === 'divider' || block.type === 'table' ? '' : (block.html || ''));
    if (type === 'paragraph' || type === 'h1' || type === 'h2' || type === 'h3' || type === 'quote') {
      return makeBlock(type, { id: block.id, html: extra.html !== undefined ? extra.html : srcHtml });
    }
    if (type === 'bullet' || type === 'numbered') {
      return makeBlock(type, {
        id: block.id,
        html: extra.html !== undefined ? extra.html : srcHtml,
        indent: extra.resetIndent ? 0 : clampIndent(extra.indent !== undefined ? extra.indent : block.indent),
      });
    }
    if (type === 'todo') {
      return makeBlock('todo', {
        id: block.id,
        html: extra.html !== undefined ? extra.html : srcHtml,
        checked: extra.checked !== undefined ? Boolean(extra.checked) : Boolean(block.checked),
        indent: extra.resetIndent ? 0 : clampIndent(extra.indent !== undefined ? extra.indent : block.indent),
      });
    }
    if (type === 'code') {
      let text = '';
      if (extra.text !== undefined) text = String(extra.text);
      else if (block.type === 'code') text = String(block.text ?? '');
      else if (block.type !== 'divider' && block.type !== 'table') text = inlineHtmlToPlainText(block.html);
      return makeBlock('code', { id: block.id, text, lang: block.type === 'code' ? block.lang : (extra.lang || '') });
    }
    if (type === 'divider') return makeBlock('divider', { id: block.id });
    if (type === 'table') {
      const base = makeBlock('table', { id: block.id });
      let sourceHtml = '';
      if (extra.html !== undefined) sourceHtml = extra.html;
      else if (block.type === 'code') sourceHtml = escapeHtml(String(block.text ?? '')).replace(/\n/g, '<br>');
      else if (block.type !== 'divider' && block.type !== 'table') sourceHtml = block.html || '';
      if (sourceHtml && !isInlineHtmlEmpty(sourceHtml)) base.rows[0][0] = sourceHtml;
      return base;
    }
    return makeBlock('paragraph', { id: block.id, html: srcHtml });
  }

  function executeSlashCommand(commandId) {
    const cmd = SLASH_COMMANDS.find((item) => item.id === commandId);
    if (!cmd) return false;
    if (readOnly) { hideSlash(); return false; }
    const tokenBlockId = slash.blockId;
    const tokenStart = slash.start;
    const tokenEnd = slash.end;
    slash.dismissed = '';
    hideSlash();
    const block = getBlock(tokenBlockId);
    const idx = getBlockIndex(tokenBlockId);
    if (!block || idx === -1) return false;
    const newHtml = removePlainRangeFromBlock(block, tokenStart, tokenEnd);

    if (cmd.id === 'link') {
      const next = blocks.slice();
      next[idx] = applyBlockTypeConversion(block, 'paragraph', { html: newHtml });
      blocks = next;
      syncDom(blocks);
      focusBlockCaret(block.id, tokenStart);
      scheduleChange();
      emitSelection(true);
      openLinkPopover();
      return true;
    }

    if (cmd.id === 'image' || cmd.id === 'file') {
      const next = blocks.slice();
      next[idx] = applyBlockTypeConversion(block, 'paragraph', { html: newHtml });
      blocks = next;
      syncDom(blocks);
      focusBlockCaret(block.id, tokenStart);
      scheduleChange();
      emitSelection(true);
      if (typeof opts.onPickMedia === 'function') {
        try { opts.onPickMedia(cmd.id); } catch (error) { reportError(error); }
      } else {
        reportError('当前环境不支持插入图片 / 文件');
      }
      return true;
    }

    const next = blocks.slice();
    let focusTarget = block.id;
    let focusCell = null;

    if (cmd.id === 'divider') {
      const divider = makeBlock('divider', { id: block.id });
      const para = makeBlock('paragraph', { html: newHtml });
      next.splice(idx, 1, divider, para);
      focusTarget = para.id;
    } else if (cmd.id === 'table') {
      const tableBlock = applyBlockTypeConversion(block, 'table', { html: newHtml });
      next[idx] = tableBlock;
      focusTarget = tableBlock.id;
      focusCell = { row: 0, col: 0 };
    } else if (cmd.id === 'code') {
      const codeBlock = applyBlockTypeConversion(block, 'code', { text: inlineHtmlToPlainText(newHtml) });
      next[idx] = codeBlock;
      focusTarget = codeBlock.id;
    } else {
      const converted = applyBlockTypeConversion(block, cmd.id, {
        html: newHtml,
        resetIndent: true,
        indent: 0,
        checked: false,
      });
      next[idx] = converted;
      focusTarget = converted.id;
    }

    blocks = next;
    syncDom(blocks);
    if (focusCell) {
      focusBlockCaret(focusTarget, null, { cell: focusCell, toStart: true });
      const blockEl = elements.get(focusTarget);
      const cell = blockEl ? blockEl.querySelector('.re-table-cell') : null;
      if (cell) selectElementContents(cell);
    } else {
      focusBlockCaret(focusTarget, null);
    }
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function selectElementContents(el) {
    const sel = getGlobalSelection();
    if (!sel) return;
    try {
      const range = rootDoc.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) { /* 忽略 */ }
  }

  function handleSlashKeyDown(event) {
    if (!slash.open) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (slash.items.length) setSlashIndex(slash.index + (event.key === 'ArrowDown' ? 1 : -1));
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      if (event.key === 'Tab' && event.shiftKey) return true;
      const item = slash.items[slash.index];
      if (item) executeSlashCommand(item.id); else hideSlash();
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      slash.dismissed = `${slash.blockId}:${slash.start}`;
      hideSlash();
      return true;
    }
    return false;
  }

  function onSlashClick(event) {
    if (readOnly) return;
    const btn = event.target && event.target.closest ? event.target.closest('.re-slash-item') : null;
    if (!btn) return;
    event.preventDefault();
    const id = btn.dataset.slashId;
    if (id) executeSlashCommand(id);
  }

  /* ---------- 插入 / 删除辅助 ---------- */

  function insertNodeAtCaret(node) {
    const sel = getGlobalSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!editorEl.contains(range.startContainer)) return false;
    range.deleteContents();
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  function insertTextNodeAtCaret(text) {
    const sel = getGlobalSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!editorEl.contains(range.startContainer)) return false;
    range.deleteContents();
    const node = rootDoc.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  function tryExecCommand(command, ui = false, value = null) {
    try {
      if (!rootDoc || typeof rootDoc.execCommand !== 'function') return false;
      return Boolean(rootDoc.execCommand(command, ui, value));
    } catch (_) {
      return false;
    }
  }

  function insertLineBreakAt() {
    if (tryExecCommand('insertLineBreak', false, null)) return true;
    return insertNodeAtCaret(rootDoc.createElement('br'));
  }

  function deleteSelectionIfInside(ctx) {
    if (!ctx || ctx.sel.isCollapsed) return false;
    const range = ctx.range;
    if (!ctx.contentEl.contains(range.startContainer) || !ctx.contentEl.contains(range.endContainer)) return false;
    if (range.startContainer === ctx.contentEl || range.endContainer === ctx.contentEl || ctx.contentEl.contains(range.commonAncestorContainer) || range.commonAncestorContainer === ctx.contentEl) {
      range.deleteContents();
      range.collapse(true);
      const sel = ctx.sel;
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    }
    return false;
  }

  function isSelectionWithinContent(ctx) {
    if (!ctx || ctx.sel.isCollapsed) return true;
    const range = ctx.range;
    if (!ctx.contentEl.contains(range.startContainer) || !ctx.contentEl.contains(range.endContainer)) return false;
    const common = range.commonAncestorContainer;
    return common === ctx.contentEl || ctx.contentEl.contains(common);
  }

  function setAnchorHref(anchor, url) {
    const safe = sanitizeUrl(url);
    if (!anchor || !safe) return false;
    anchor.setAttribute('href', safe);
    if (/^https?:/i.test(safe)) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    } else {
      anchor.removeAttribute('target');
      anchor.removeAttribute('rel');
    }
    return true;
  }

  function unwrapElement(el) {
    const parent = el && el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }

  /* ---------- 链接浮层 ---------- */

  function openLinkPopover() {
    if (readOnly) return false;
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code') return false;
    const sel = getGlobalSelection();
    if (!sel || !sel.rangeCount) return false;
    closeLinkPopover(false);
    hideSelectionTools();
    hideBlockMenu();
    linkPopover.open = true;
    linkPopover.range = ctx.range.cloneRange();
    linkPopover.contentEl = ctx.contentEl;
    linkPopover.blockId = ctx.block.id;
    const anchor = findAncestorTag(ctx.sel.anchorNode, 'a', ctx.contentEl);
    linkInput.value = anchor ? (anchor.getAttribute('href') || '') : '';
    if (!linkInput.value && !ctx.sel.isCollapsed) {
      const text = ctx.sel.toString().trim();
      if (/^https?:\/\/\S+$/i.test(text)) linkInput.value = text;
    }
    positionFloating(linkEl, ctx.contentEl);
    linkEl.hidden = false;
    win.setTimeout(() => {
      if (destroyed || !linkPopover.open) return;
      try { linkInput.focus(); linkInput.select(); } catch (_) { /* 忽略 */ }
    }, 0);
    return true;
  }

  function closeLinkPopover(restoreSelection) {
    if (!linkEl.hidden) linkEl.hidden = true;
    const wasOpen = linkPopover.open;
    const savedRange = linkPopover.range;
    const savedContent = linkPopover.contentEl;
    linkPopover.open = false;
    linkPopover.range = null;
    linkPopover.contentEl = null;
    linkPopover.blockId = null;
    linkInput.value = '';
    if (wasOpen && restoreSelection && savedRange && savedContent && editorEl.contains(savedContent)) {
      try { savedContent.focus({ preventScroll: true }); } catch (_) { try { savedContent.focus(); } catch (__) { /* 忽略 */ } }
      const sel = getGlobalSelection();
      if (sel) {
        try {
          sel.removeAllRanges();
          sel.addRange(savedRange);
        } catch (_) { /* 忽略 */ }
      }
    }
  }

  function applyLinkPopover() {
    const url = linkInput.value.trim();
    if (!url) { closeLinkPopover(true); return; }
    const savedRange = linkPopover.range;
    const savedContent = linkPopover.contentEl;
    closeLinkPopover(false);
    if (savedContent && editorEl.contains(savedContent)) {
      try { savedContent.focus({ preventScroll: true }); } catch (_) { try { savedContent.focus(); } catch (__) { /* 忽略 */ } }
      const sel = getGlobalSelection();
      if (sel && savedRange) {
        try {
          sel.removeAllRanges();
          sel.addRange(savedRange);
        } catch (_) { /* 忽略 */ }
      }
    }
    insertLink(url);
  }

  /* ---------- 勾选图片/粘贴等错误提示 ---------- */

  /* ---------- 输入法 / 输入事件 ---------- */

  function syncBlockFromDom(blockEl, block) {
    if (!blockEl || !block) return block;
    readBlockFromDom(blockEl, block);
    return block;
  }

  function detectShortcut(before) {
    if (/^### $/.test(before)) return { type: 'h3' };
    if (/^## $/.test(before)) return { type: 'h2' };
    if (/^# $/.test(before)) return { type: 'h1' };
    if (/^--- $/.test(before)) return { type: 'divider' };
    if (/^[-*] $/.test(before)) return { type: 'bullet' };
    if (/^\d+\. $/.test(before)) return { type: 'numbered' };
    const task = before.match(/^\[( |x|X)?\] $/);
    if (task) return { type: 'todo', checked: /[xX]/.test(task[1] || '') };
    if (/^> $/.test(before)) return { type: 'quote' };
    if (/^```$/.test(before)) return { type: 'code' };
    return null;
  }

  function maybeTriggerShortcut(block, blockEl, contentEl) {
    if (block.type !== 'paragraph' || composing) return false;
    const ctx = getSelectionContext();
    if (!ctx || ctx.block.id !== block.id || ctx.kind !== 'inline' || ctx.contentEl !== contentEl) return false;
    const caret = getCaretOffset(ctx);
    if (caret === null || caret <= 0) return false;
    const plain = getNodePlainText(contentEl);
    if (caret > plain.length) return false;
    const before = plain.slice(0, caret);
    const trigger = detectShortcut(before);
    if (!trigger) return false;
    if (slash.open) hideSlash();
    const idx = getBlockIndex(block.id);
    if (idx === -1) return false;
    const split = splitInlineHtml(block.html, caret);
    const remainderHtml = split.rightHtml;
    const remainderPlain = plain.slice(caret);

    if (trigger.type === 'divider') {
      const divider = makeBlock('divider', { id: block.id });
      const para = makeBlock('paragraph', { html: remainderHtml });
      const next = blocks.slice();
      next.splice(idx, 1, divider, para);
      blocks = next;
      syncDom(blocks);
      hideSlash();
      focusBlockCaret(para.id, null);
      scheduleChange();
      emitSelection(true);
      return true;
    }
    if (trigger.type === 'code') {
      const codeBlock = makeBlock('code', { id: block.id, text: remainderPlain, lang: '' });
      const next = blocks.slice();
      next[idx] = codeBlock;
      if (idx === next.length - 1) next.push(makeBlock('paragraph'));
      blocks = next;
      syncDom(blocks);
      focusBlockCaret(codeBlock.id, null);
      scheduleChange();
      emitSelection(true);
      return true;
    }
    const converted = applyBlockTypeConversion(block, trigger.type, {
      html: remainderHtml,
      resetIndent: true,
      indent: 0,
      checked: Boolean(trigger.checked),
    });
    const next = blocks.slice();
    next[idx] = converted;
    blocks = next;
    syncDom(blocks);
    focusBlockCaret(converted.id, null);
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function handleInput(event) {
    if (destroyed || readOnly) return;
    const target = event.target;
    const blockEl = target && target.closest ? target.closest('.re-block') : null;
    if (!blockEl || !blocksEl.contains(blockEl)) return;
    const block = getBlock(blockEl.dataset.blockId);
    if (!block) return;
    if (slash.open && slash.blockId !== block.id) hideSlash();

    if (block.type === 'code') {
      const codeEl = blockEl.querySelector('code.re-content');
      if (!codeEl) return;
      const text = extractTextWithBreaks(codeEl).replace(/\u00A0/g, ' ');
      block.text = text;
      renderedContent.set(codeEl, { kind: 'code', text });
      if (slash.open) hideSlash();
      lastActiveBlockId = block.id;
      scheduleChange();
      return;
    }

    if (block.type === 'table') {
      const cell = target.closest ? target.closest('.re-table-cell') : null;
      if (!cell) return;
      const r = Number(cell.dataset.row);
      const c = Number(cell.dataset.col);
      if (!Number.isInteger(r) || !Number.isInteger(c) || !Array.isArray(block.rows?.[r])) return;
      const html = serializeEditableHtml(cell);
      block.rows[r][c] = html;
      renderedContent.set(cell, { kind: 'html', html });
      if (slash.open) hideSlash();
      lastActiveBlockId = block.id;
      scheduleChange();
      return;
    }

    const contentEl = target.closest ? target.closest('.re-content') : null;
    if (!contentEl || contentEl !== getPrimaryContent(blockEl, block)) return;
    let html = serializeEditableHtml(contentEl);
    const inputType = String(event.inputType || '');
    if (!composing && inputType !== 'insertLineBreak' && inlineHtmlToPlainText(html).trim() === '') {
      if (contentEl.childNodes.length > 0) {
        contentEl.innerHTML = '';
        renderedContent.set(contentEl, { kind: 'html', html: '' });
        placeCaretAt(contentEl, 0);
      }
      html = '';
    }
    block.html = html;
    renderedContent.set(contentEl, { kind: 'html', html });
    lastActiveBlockId = block.id;
    refreshPlaceholder();
    if (!composing) {
      if (maybeTriggerShortcut(block, blockEl, contentEl)) return;
      updateSlashFromInput(block, contentEl);
    } else if (slash.open) {
      hideSlash();
    }
    scheduleChange();
  }

  /* ---------- 键盘处理 ---------- */

  function applyBlocksAndFocus(nextBlocks, focusBlockId, focusOffset, focusOpts = {}) {
    blocks = nextBlocks;
    syncDom(blocks);
    if (focusBlockId) {
      if (focusOpts.selectContents) {
        focusBlockCaret(focusBlockId, focusOffset, focusOpts);
        const blockEl = elements.get(focusBlockId);
        const block = getBlock(focusBlockId);
        if (blockEl && block) {
          if (block.type === 'table') {
            const cells = getTableCells(blockEl);
            const target = focusOpts.cell
              ? cells.find((cell) => Number(cell.dataset.row) === focusOpts.cell.row && Number(cell.dataset.col) === focusOpts.cell.col)
              : cells[0];
            if (target) selectElementContents(target);
          } else {
            const content = getPrimaryContent(blockEl, block);
            if (content) selectElementContents(content);
          }
        }
      } else {
        focusBlockCaret(focusBlockId, focusOffset, focusOpts);
      }
    }
    scheduleChange();
    emitSelection(true);
  }

  function handleEnter(event, ctx) {
    if (ctx.kind === 'code') {
      event.preventDefault();
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret('\n');
      const freshCtx = getSelectionContext();
      if (freshCtx) {
        readBlockFromDom(freshCtx.blockEl, freshCtx.block);
        scheduleChange();
      }
      return;
    }
    if (ctx.kind === 'table') {
      event.preventDefault();
      if (event.shiftKey) {
        deleteSelectionIfInside(ctx);
        insertLineBreakAt();
        readBlockFromDom(ctx.blockEl, ctx.block);
        scheduleChange();
        return;
      }
      deleteSelectionIfInside(ctx);
      readBlockFromDom(ctx.blockEl, ctx.block);
      moveTableCell(ctx, 1, { addRowOnTab: true });
      return;
    }
    event.preventDefault();
    deleteSelectionIfInside(ctx);
    readBlockFromDom(ctx.blockEl, ctx.block);
    const freshCtx = getSelectionContext();
    if (!freshCtx) return;
    const off = getCaretOffset(freshCtx);
    if (off === null) return;
    const result = splitBlockAt(blocks, freshCtx.block.id, off);
    const targetId = result.newBlockId || freshCtx.block.id;
    applyBlocksAndFocus(result.blocks, targetId, 0);
  }

  function handleShiftEnter(event, ctx) {
    if (ctx.kind === 'code') {
      event.preventDefault();
      if (!isSelectionWithinContent(ctx)) {
        deleteCrossBlockSelection(ctx);
        return;
      }
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret('\n');
      const freshCtx = getSelectionContext();
      if (freshCtx) readBlockFromDom(freshCtx.blockEl, freshCtx.block);
      scheduleChange();
      return;
    }
    event.preventDefault();
    if (!isSelectionWithinContent(ctx)) {
      if (ctx.kind !== 'table') deleteCrossBlockSelection(ctx);
      return;
    }
    deleteSelectionIfInside(ctx);
    insertLineBreakAt();
    readBlockFromDom(ctx.blockEl, ctx.block);
    scheduleChange();
  }

  function addTableRow(block) {
    if (!block || block.type !== 'table') return -1;
    const next = insertTableRow(block, null);
    if (!next) return -1;
    block.rows = next.rows;
    block.align = next.align;
    return block.rows.length - 1;
  }

  function moveTableCell(ctx, direction, moveOpts = {}) {
    const cells = getTableCells(ctx.blockEl);
    const currentIndex = cells.indexOf(ctx.cell);
    if (currentIndex === -1) return false;
    const target = cells[currentIndex + direction];
    if (target) {
      focusBlockCaret(ctx.block.id, direction > 0 ? 0 : null, {
        cell: { row: Number(target.dataset.row), col: Number(target.dataset.col) },
        toStart: direction > 0,
      });
      emitSelection(true);
      return true;
    }
    if (direction > 0 && moveOpts.addRowOnTab) {
      const newRow = addTableRow(ctx.block);
      if (newRow < 0) return false;
      blocks = blocks.slice();
      syncDom(blocks);
      focusBlockCaret(ctx.block.id, 0, { cell: { row: newRow, col: 0 }, toStart: true });
      scheduleChange();
      emitSelection(true);
      return true;
    }
    return false;
  }

  function handleTab(event, ctx) {
    event.preventDefault();
    if (ctx.kind === 'code') {
      if (!isSelectionWithinContent(ctx)) {
        deleteCrossBlockSelection(ctx);
        return;
      }
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret('  ');
      const freshCtx = getSelectionContext();
      if (freshCtx) readBlockFromDom(freshCtx.blockEl, freshCtx.block);
      scheduleChange();
      return;
    }
    if (ctx.kind === 'table') {
      deleteSelectionIfInside(ctx);
      moveTableCell(ctx, event.shiftKey ? -1 : 1, { addRowOnTab: !event.shiftKey });
      return;
    }
    const block = ctx.block;
    if (block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo') {
      const next = indentBlock(blocks, block.id, event.shiftKey ? -1 : 1);
      if (next !== blocks) {
        blocks = next;
        syncDom(blocks);
        const freshCtx = getSelectionContext();
        if (!freshCtx) focusBlockCaret(block.id, null);
        scheduleChange();
        emitSelection(true);
      }
      return;
    }
    // 非列表块：忽略（已阻止默认焦点跳转）
  }

  function handleBackspace(event, ctx) {
    if (ctx.kind === 'table') {
      if (!ctx.sel.isCollapsed) {
        event.preventDefault();
        if (deleteSelectionIfInside(ctx)) {
          readBlockFromDom(ctx.blockEl, ctx.block);
          scheduleChange();
        }
        return;
      }
      const off = getCaretOffset(ctx);
      if (off === 0) {
        event.preventDefault();
        const cells = getTableCells(ctx.blockEl);
        const idx = cells.indexOf(ctx.cell);
        if (idx > 0) {
          const prevCell = cells[idx - 1];
          focusBlockCaret(ctx.block.id, null, { cell: { row: Number(prevCell.dataset.row), col: Number(prevCell.dataset.col) } });
          emitSelection(true);
        }
      }
      return;
    }

    if (!ctx.sel.isCollapsed) {
      const range = ctx.range;
      const startBlockEl = closestBlockElement(range.startContainer);
      const endBlockEl = closestBlockElement(range.endContainer);
      if (startBlockEl && endBlockEl && startBlockEl === endBlockEl) return; // 同块交给浏览器
      event.preventDefault();
      deleteCrossBlockSelection(ctx);
      return;
    }

    const off = getCaretOffset(ctx);
    if (off === null) return;
    if (ctx.kind === 'code') {
      if (off === 0) {
        readBlockFromDom(ctx.blockEl, ctx.block);
        if (!String(ctx.block.text ?? '')) {
          event.preventDefault();
          const result = mergeBlockIntoPrevious(blocks, ctx.block.id);
          applyBlocksAndFocus(result.blocks, result.caretBlockId, result.caretOffset);
        }
      }
      return;
    }
    if (off > 0) return;

    event.preventDefault();
    readBlockFromDom(ctx.blockEl, ctx.block);
    const idx = getBlockIndex(ctx.block.id);
    if (idx === -1) return;
    const block = blocks[idx];
    const plain = inlineHtmlToPlainText(block.html);
    const isEmpty = plain.trim() === '';
    if ((block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo') && !isEmpty && clampIndent(block.indent) > 0) {
      const next = indentBlock(blocks, block.id, -1);
      if (next !== blocks) {
        blocks = next;
        syncDom(blocks);
        focusBlockCaret(block.id, 0);
        scheduleChange();
        emitSelection(true);
      }
      return;
    }
    const result = mergeBlockIntoPrevious(blocks, block.id);
    applyBlocksAndFocus(result.blocks, result.caretBlockId, result.caretOffset);
  }

  function handleDelete(event, ctx) {
    if (ctx.kind === 'table' || ctx.kind === 'code') return;
    if (!ctx.sel.isCollapsed) {
      const range = ctx.range;
      const startBlockEl = closestBlockElement(range.startContainer);
      const endBlockEl = closestBlockElement(range.endContainer);
      if (startBlockEl && endBlockEl && startBlockEl === endBlockEl) return;
      event.preventDefault();
      deleteCrossBlockSelection(ctx);
      return;
    }
    const off = getCaretOffset(ctx);
    if (off === null) return;
    const total = getNodePlainLength(ctx.contentEl);
    if (off < total) return;
    const idx = getBlockIndex(ctx.block.id);
    if (idx === -1 || idx >= blocks.length - 1) return;
    const nextBlock = blocks[idx + 1];
    if (nextBlock.type === 'divider') {
      event.preventDefault();
      blocks = blocks.slice();
      blocks.splice(idx + 1, 1);
      applyBlocksAndFocus(blocks, ctx.block.id, off);
      return;
    }
    if (nextBlock.type === 'table') return;
    if (!canHoldCaret(nextBlock.type) && nextBlock.type !== 'code') return;
    event.preventDefault();
    readBlockFromDom(ctx.blockEl, ctx.block);
    const result = mergeBlockIntoPrevious(blocks, nextBlock.id);
    applyBlocksAndFocus(result.blocks, result.caretBlockId, result.caretOffset);
  }

  function deleteCrossBlockSelection(ctx) {
    const sel = getGlobalSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const startBlockEl = closestBlockElement(range.startContainer);
    const endBlockEl = closestBlockElement(range.endContainer);
    if (!startBlockEl || !endBlockEl) return;
    const startBlock = getBlock(startBlockEl.dataset.blockId);
    const endBlock = getBlock(endBlockEl.dataset.blockId);
    if (!startBlock || !endBlock) return;
    readBlockFromDom(startBlockEl, startBlock);
    if (endBlockEl !== startBlockEl) readBlockFromDom(endBlockEl, endBlock);
    const startIdx = getBlockIndex(startBlock.id);
    const endIdx = getBlockIndex(endBlock.id);
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return;

    const startInline = !['code', 'table', 'divider'].includes(startBlock.type);
    const endInline = !['code', 'table', 'divider'].includes(endBlock.type);
    const startContent = getPrimaryContent(startBlockEl, startBlock);
    const endContent = getPrimaryContent(endBlockEl, endBlock);
    const startOffset = startContent ? getOffsetInElement(startContent, range.startContainer, range.startOffset) : 0;
    const endOffset = endContent ? getOffsetInElement(endContent, range.endContainer, range.endOffset) : 0;

    const next = blocks.slice();

    if (startInline && endInline) {
      const leftHtml = splitInlineHtml(startBlock.html, startOffset ?? 0).leftHtml;
      const rightHtml = splitInlineHtml(endBlock.html, endOffset ?? 0).rightHtml;
      const merged = applyBlockTypeConversion(startBlock, startBlock.type, { html: leftHtml + rightHtml });
      next.splice(startIdx, endIdx - startIdx + 1, merged);
      const caret = inlinePlainLength(leftHtml);
      applyBlocksAndFocus(next, merged.id, caret);
      return;
    }

    // 退化情形：删除中间块，并裁剪首尾内容
    if (startInline) {
      const leftHtml = splitInlineHtml(startBlock.html, startOffset ?? 0).leftHtml;
      next[startIdx] = applyBlockTypeConversion(startBlock, startBlock.type, { html: leftHtml });
    }
    if (endInline) {
      const rightHtml = splitInlineHtml(endBlock.html, endOffset ?? 0).rightHtml;
      next[endIdx] = applyBlockTypeConversion(endBlock, endBlock.type, { html: rightHtml });
    }
    next.splice(startIdx + 1, endIdx - startIdx - 1);
    const focusId = next[startIdx] ? next[startIdx].id : null;
    applyBlocksAndFocus(next, focusId, startInline ? inlinePlainLength(next[startIdx]?.html || '') : 0);
  }

  function handleArrow(event, ctx) {
    if (ctx.kind === 'table' || event.shiftKey) return;
    if (!ctx.sel.isCollapsed) return;
    const off = getCaretOffset(ctx);
    if (off === null) return;
    const total = getNodePlainLength(ctx.contentEl);
    const idx = getBlockIndex(ctx.block.id);
    if (idx === -1) return;
    if (event.key === 'ArrowUp' && off === 0) {
      for (let i = idx - 1; i >= 0; i -= 1) {
        const candidate = blocks[i];
        if (!canHoldCaret(candidate.type)) continue;
        event.preventDefault();
        focusBlockCaret(candidate.id, null);
        emitSelection(true);
        return;
      }
    } else if (event.key === 'ArrowDown' && off === total) {
      for (let i = idx + 1; i < blocks.length; i += 1) {
        const candidate = blocks[i];
        if (!canHoldCaret(candidate.type)) continue;
        event.preventDefault();
        focusBlockCaret(candidate.id, 0, { toStart: true });
        emitSelection(true);
        return;
      }
    }
  }

  function handleKeyDown(event) {
    if (destroyed) return;
    if (event.defaultPrevented) return;
    if (readOnly) {
      if (event.key === 'Escape') {
        hideSlash();
        closeLinkPopover(false);
      }
      return;
    }
    if (composing || event.isComposing || event.keyCode === 229) return;
    const eventTarget = event.target;
    if (!eventTarget || !eventTarget.closest) return;
    if (!eventTarget.closest('.re-content, .re-table-cell')) return;
    try {
      if (slash.open && handleSlashKeyDown(event)) return;
      const key = event.key;
      if (key === 'Escape') {
        if (slash.open) {
          event.preventDefault();
          slash.dismissed = `${slash.blockId}:${slash.start}`;
          hideSlash();
          return;
        }
        if (linkPopover.open) {
          event.preventDefault();
          closeLinkPopover(true);
          return;
        }
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const ctx = getSelectionContext();
      if (!ctx) return;
      if (key === 'Enter') {
        if (event.shiftKey) handleShiftEnter(event, ctx);
        else handleEnter(event, ctx);
        return;
      }
      if (key === 'Tab') { handleTab(event, ctx); return; }
      if (key === 'Backspace') { handleBackspace(event, ctx); return; }
      if (key === 'Delete') { handleDelete(event, ctx); return; }
      if (key === 'ArrowUp' || key === 'ArrowDown') { handleArrow(event, ctx); return; }
    } catch (error) {
      reportError(error);
    }
  }

  /* ---------- 粘贴 / 拖放 ---------- */

  function insertClipboardText(rawText) {
    let ctx = getSelectionContext();
    if (!ctx) {
      focus();
      ctx = getSelectionContext();
    }
    if (!ctx) return;
    const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
    if (!normalized) return;
    if (!isSelectionWithinContent(ctx)) {
      if (ctx.kind === 'table') return;
      deleteCrossBlockSelection(ctx);
      ctx = getSelectionContext();
      if (!ctx) return;
    }

    if (ctx.kind === 'code') {
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret(normalized);
      const freshCtx = getSelectionContext();
      if (freshCtx) readBlockFromDom(freshCtx.blockEl, freshCtx.block);
      scheduleChange();
      return;
    }

    if (ctx.kind === 'table') {
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret(normalized.replace(/\n+/g, ' '));
      readBlockFromDom(ctx.blockEl, ctx.block);
      scheduleChange();
      return;
    }

    readBlockFromDom(ctx.blockEl, ctx.block);
    const lines = normalized.split('\n').map((line) => line.replace(/[ \t]+$/g, '')).filter((line) => line.trim() !== '');
    if (!lines.length) return;

    if (lines.length === 1) {
      const line = lines[0];
      if (!ctx.sel.isCollapsed && /^https?:\/\/\S+$/i.test(line.trim())) {
        const scope = ctx.contentEl;
        const common = ctx.range.commonAncestorContainer;
        if (scope.contains(common) || common === scope) {
          insertLink(line.trim());
          return;
        }
      }
      deleteSelectionIfInside(ctx);
      insertTextNodeAtCaret(line);
      const freshCtx = getSelectionContext();
      if (freshCtx) readBlockFromDom(freshCtx.blockEl, freshCtx.block);
      scheduleChange();
      return;
    }

    deleteSelectionIfInside(ctx);
    const freshCtx = getSelectionContext();
    if (!freshCtx) return;
    const block = freshCtx.block;
    const idx = getBlockIndex(block.id);
    if (idx === -1) return;
    const off = getCaretOffset(freshCtx);
    if (off === null) return;
    readBlockFromDom(freshCtx.blockEl, block);
    const split = splitInlineHtml(block.html, off);
    const firstLine = escapeHtml(lines[0]);
    const lastLine = escapeHtml(lines[lines.length - 1]);
    const firstBlock = { ...block, html: split.leftHtml + firstLine };
    const middle = lines.slice(1, -1).map((line) => makeBlock('paragraph', { html: escapeHtml(line) }));
    const lastBlock = makeBlock('paragraph', { html: lastLine + split.rightHtml });
    const next = blocks.slice();
    next.splice(idx, 1, firstBlock, ...middle, lastBlock);
    blocks = next;
    syncDom(blocks);
    focusBlockCaret(lastBlock.id, lines[lines.length - 1].length);
    scheduleChange();
    emitSelection(true);
  }

  function handlePaste(event) {
    if (destroyed) return;
    const pasteTarget = event.target;
    if (!pasteTarget || !pasteTarget.closest || !pasteTarget.closest('.re-block')) return;
    const cd = event.clipboardData || (typeof win.clipboardData !== 'undefined' ? win.clipboardData : null);
    let imageFile = null;
    let text = '';
    try {
      if (cd) {
        const files = cd.files ? Array.from(cd.files) : [];
        imageFile = files.find((file) => file && /^image\//i.test(file.type || '')) || null;
        if (!imageFile && cd.items) {
          for (const item of Array.from(cd.items)) {
            if (item && item.kind === 'file' && /^image\//i.test(item.type || '')) {
              imageFile = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
              if (imageFile) break;
            }
          }
        }
        text = cd.getData ? String(cd.getData('text/plain') || '') : '';
        if (!imageFile && !text) {
          const html = cd.getData ? String(cd.getData('text/html') || '') : '';
          if (/<img\b/i.test(html)) {
            if (files.length) imageFile = files.find((file) => file && /^image\//i.test(file.type || '')) || files[0] || null;
          }
        }
      }
    } catch (_) { /* 忽略剪贴板读取异常 */ }
    // 始终阻止富文本 HTML 直接注入
    event.preventDefault();
    if (readOnly) return;
    if (imageFile) {
      if (typeof opts.onPasteFiles === 'function') {
        const point = captureInsertPoint();
        try {
          const res = opts.onPasteFiles([imageFile], point);
          if (res && typeof res.catch === 'function') res.catch(reportError);
        } catch (error) { reportError(error); }
      } else {
        reportError('当前环境不支持插入剪贴板图片');
      }
      return;
    }
    if (slash.open) hideSlash();
    if (!text) return;
    insertClipboardText(text);
  }

  function clearDropIndicator() {
    if (!dragDropHint) return;
    const el = elements.get(dragDropHint.blockId);
    if (el) el.classList.remove('is-drop-before', 'is-drop-after');
    dragDropHint = null;
  }

  function clearDragState() {
    if (dragState) {
      const el = elements.get(dragState.blockId);
      if (el) el.classList.remove('is-dragging');
    }
    dragState = null;
    clearDropIndicator();
  }

  function handleDragStart(event) {
    if (destroyed || readOnly) {
      event.preventDefault();
      return;
    }
    const targetEl = elementFromNode(event.target);
    const handle = targetEl ? targetEl.closest('.re-block-drag') : null;
    if (!handle || !editorEl.contains(handle)) return;
    const blockEl = handle.closest('.re-block');
    const blockId = blockEl ? blockEl.dataset.blockId : '';
    if (!blockId || !getBlock(blockId)) return;
    blockMenu.suppressClickUntil = Date.now() + 350;
    clearDragState();
    dragState = { blockId };
    blockEl.classList.add('is-dragging');
    if (event.dataTransfer) {
      try {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', '');
        event.dataTransfer.setData('application/x-rm-block', blockId);
      } catch (_) { /* 忽略 */ }
    }
  }

  function handleDragOver(event) {
    if (destroyed || readOnly || !dragState) return;
    const targetEl = elementFromNode(event.target);
    const targetBlock = targetEl ? targetEl.closest('.re-block') : null;
    if (!targetBlock || !blocksEl.contains(targetBlock)) {
      clearDropIndicator();
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      try { event.dataTransfer.dropEffect = 'move'; } catch (_) { /* 忽略 */ }
    }
    const targetId = targetBlock.dataset.blockId || '';
    if (!targetId) return;
    const rect = targetBlock.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    if (dragDropHint && dragDropHint.blockId === targetId && dragDropHint.after === after) return;
    clearDropIndicator();
    dragDropHint = { blockId: targetId, after };
    targetBlock.classList.add(after ? 'is-drop-after' : 'is-drop-before');
  }

  function finishBlockDrag(blockId, targetId, after) {
    const from = getBlockIndex(blockId);
    const targetIdx = getBlockIndex(targetId);
    if (from < 0 || targetIdx < 0) return false;
    const slot = targetIdx + (after ? 1 : 0);
    if (slot === from || slot === from + 1) return false;
    const finalIndex = slot > from ? slot - 1 : slot;
    const moved = moveBlock(blocks, blockId, finalIndex);
    const nextBlocks = ensureTrailingEditable(moved);
    blocks = nextBlocks;
    syncDom(blocks);
    lastActiveBlockId = blockId;
    emitOutline(false);
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function resolveDropTarget(event) {
    let targetId = dragDropHint ? dragDropHint.blockId : '';
    let after = dragDropHint ? dragDropHint.after : false;
    if (!targetId) {
      const targetEl = elementFromNode(event.target);
      const targetBlock = targetEl ? targetEl.closest('.re-block') : null;
      if (targetBlock && blocksEl.contains(targetBlock)) {
        targetId = targetBlock.dataset.blockId || '';
        const rect = targetBlock.getBoundingClientRect();
        after = event.clientY > rect.top + rect.height / 2;
      }
    }
    return { targetId, after };
  }

  function handleDragEnd() {
    if (destroyed) return;
    clearDragState();
  }

  function handleDrop(event) {
    if (destroyed) return;
    if (dragState) {
      event.preventDefault();
      if (readOnly) { clearDragState(); return; }
      const draggedId = dragState.blockId;
      const { targetId, after } = resolveDropTarget(event);
      clearDragState();
      if (draggedId && targetId) finishBlockDrag(draggedId, targetId, after);
      return;
    }
    const dropTarget = event.target;
    if (!dropTarget || !dropTarget.closest || !dropTarget.closest('.re-block')) return;
    event.preventDefault();
    if (readOnly) return;
    let text = '';
    try {
      text = event.dataTransfer && event.dataTransfer.getData ? String(event.dataTransfer.getData('text/plain') || '') : '';
    } catch (_) { text = ''; }
    if (!text) return;
    if (slash.open) hideSlash();
    insertClipboardText(text);
  }

  /* ---------- 勾选框 / 焦点 / 选区事件 ---------- */

  function handleCheckboxChange(event) {
    if (destroyed || readOnly) return;
    const target = event.target;
    if (!target || target.type !== 'checkbox') return;
    const blockEl = target.closest ? target.closest('.re-block') : null;
    if (!blockEl || !blocksEl.contains(blockEl)) return;
    const block = getBlock(blockEl.dataset.blockId);
    if (!block || block.type !== 'todo') return;
    block.checked = Boolean(target.checked);
    blockEl.classList.toggle('is-done', block.checked);
    lastActiveBlockId = block.id;
    scheduleChange();
  }

  function handleFocusIn(event) {
    if (destroyed) return;
    const target = event.target;
    const blockEl = target && target.closest ? target.closest('.re-block') : null;
    if (blockEl && blocksEl.contains(blockEl)) {
      const block = getBlock(blockEl.dataset.blockId);
      if (block) {
        lastActiveBlockId = block.id;
        if (block.type === 'table') {
          const cell = target.closest ? target.closest('.re-table-cell') : null;
          if (cell) {
            const row = Number(cell.dataset.row);
            const col = Number(cell.dataset.col);
            if (Number.isInteger(row) && Number.isInteger(col)) tableFocus.set(block.id, { row, col });
          }
        }
      }
    }
  }

  function handleDocSelectionChange() {
    if (destroyed) return;
    if (slash.open) validateSlashSelection();
    const ctx = getSelectionContext();
    if (!ctx) { hideSelectionTools(); return; }
    rememberTableFocus(ctx);
    lastActiveBlockId = ctx.block.id;
    scheduleSelectionEmit();
  }

  function handleDocMouseDown(event) {
    if (destroyed) return;
    const target = event.target;
    if (slash.open && !(target && slashEl.contains(target))) hideSlash();
    if (linkPopover.open && !(target && linkEl.contains(target))) closeLinkPopover(false);
    if (blockMenu.open) {
      const targetEl = elementFromNode(target);
      const insideMenu = targetEl && blockMenuEl.contains(targetEl);
      const onTrigger = targetEl && targetEl.closest ? targetEl.closest('.re-block-add, .re-block-drag') : null;
      if (!insideMenu && !onTrigger) hideBlockMenu();
    }
    if (!selToolsEl.hidden) {
      const targetEl = elementFromNode(target);
      if (!targetEl || !selToolsEl.contains(targetEl)) hideSelectionTools();
    }
    if (colorPicker.open) {
      const targetEl = elementFromNode(target);
      if (!targetEl || !colorPopEl.contains(targetEl)) {
        hideColorPicker();
        win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
      }
    }
    if (ctxMenu.open) {
      const targetEl = elementFromNode(target);
      const inside = targetEl && (ctxMenuEl.contains(targetEl) || ctxSubEl.contains(targetEl));
      if (!inside) hideContextMenu();
    }
  }

  function handleSelectionMaybe() {
    if (destroyed) return;
    if (slash.open) validateSlashSelection();
    const ctx = getSelectionContext();
    if (ctx) {
      rememberTableFocus(ctx);
      scheduleSelectionEmit();
    }
  }

  function handleEditorMouseDown(event) {
    if (destroyed) return;
    const btn = elementFromNode(event.target)?.closest?.('[data-table-action]');
    if (btn && editorEl.contains(btn)) event.preventDefault();
  }

  function handleTableAction(button) {
    if (destroyed || readOnly) return false;
    const blockEl = closestBlockElement(button);
    if (!blockEl) return false;
    const block = getBlock(blockEl.dataset.blockId);
    if (!block || block.type !== 'table') return false;
    readBlockFromDom(blockEl, block);
    const ctx = getSelectionContext();
    let target = null;
    if (ctx && ctx.kind === 'table' && ctx.block && ctx.block.id === block.id) {
      const row = Number(ctx.cell.dataset.row);
      const col = Number(ctx.cell.dataset.col);
      if (Number.isInteger(row) && Number.isInteger(col)) target = { row, col };
    }
    if (!target) {
      const active = rootDoc.activeElement;
      const activeCell = active && active.closest ? active.closest('.re-table-cell') : null;
      if (activeCell && blockEl.contains(activeCell)) {
        const row = Number(activeCell.dataset.row);
        const col = Number(activeCell.dataset.col);
        if (Number.isInteger(row) && Number.isInteger(col)) target = { row, col };
      }
    }
    if (!target) {
      const remembered = tableFocus.get(block.id);
      if (remembered && Number.isInteger(remembered.row) && Number.isInteger(remembered.col)) {
        target = { row: remembered.row, col: remembered.col };
      }
    }
    const rows = Array.isArray(block.rows) ? block.rows : [];
    const cols = Math.max(1, Array.isArray(block.align) ? block.align.length : 0, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
    const action = button.dataset.tableAction;
    let next = null;
    let focusRow = 0;
    let focusCol = 0;
    if (action === 'add-row') {
      const at = target ? Math.min(target.row + 1, rows.length) : rows.length;
      next = insertTableRow(block, at);
      if (!next) return false;
      focusRow = Math.min(at, next.rows.length - 1);
      focusCol = target ? Math.min(target.col, next.align.length - 1) : 0;
    } else if (action === 'add-col') {
      const at = target ? Math.min(target.col + 1, cols) : cols;
      next = insertTableColumn(block, at);
      if (!next) return false;
      focusRow = target ? Math.max(0, Math.min(target.row, next.rows.length - 1)) : 0;
      focusCol = Math.min(at, next.align.length - 1);
    } else if (action === 'del-row') {
      if (!target) return false;
      next = removeTableRow(block, target.row);
      if (!next) return false;
      focusRow = Math.min(target.row, next.rows.length - 1);
      focusCol = Math.min(target.col, next.align.length - 1);
    } else if (action === 'del-col') {
      if (!target) return false;
      next = removeTableColumn(block, target.col);
      if (!next) return false;
      focusRow = Math.max(0, Math.min(target.row, next.rows.length - 1));
      focusCol = Math.min(target.col, next.align.length - 1);
    } else {
      return false;
    }
    const idx = getBlockIndex(block.id);
    if (idx < 0) return false;
    blocks = blocks.slice();
    blocks[idx] = next;
    syncDom(blocks);
    tableFocus.set(block.id, { row: focusRow, col: focusCol });
    focusBlockCaret(block.id, 0, { cell: { row: focusRow, col: focusCol }, toStart: true });
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function handleEditorClick(event) {
    if (destroyed) return;
    const targetEl = elementFromNode(event.target);
    const addBtn = targetEl ? targetEl.closest('.re-block-add') : null;
    if (addBtn && editorEl.contains(addBtn)) {
      event.preventDefault();
      if (readOnly) return;
      const blockEl = closestBlockElement(addBtn);
      if (!blockEl) return;
      const blockId = blockEl.dataset.blockId || '';
      if (blockMenu.open && blockMenu.blockId === blockId && blockMenu.mode === 'insert') hideBlockMenu();
      else openBlockMenu(blockId, 'insert', addBtn);
      return;
    }
    const dragBtn = targetEl ? targetEl.closest('.re-block-drag') : null;
    if (dragBtn && editorEl.contains(dragBtn)) {
      event.preventDefault();
      if (readOnly) return;
      if (Date.now() < blockMenu.suppressClickUntil) return;
      const blockEl = closestBlockElement(dragBtn);
      if (!blockEl) return;
      const blockId = blockEl.dataset.blockId || '';
      if (blockMenu.open && blockMenu.blockId === blockId && blockMenu.mode === 'actions') hideBlockMenu();
      else openBlockMenu(blockId, 'actions', dragBtn);
      return;
    }
    const tableBtn = targetEl ? targetEl.closest('[data-table-action]') : null;
    if (tableBtn && editorEl.contains(tableBtn)) {
      event.preventDefault();
      if (readOnly) return;
      try { handleTableAction(tableBtn); } catch (error) { reportError(error); }
      return;
    }
    if (readOnly) return;
    const anchor = targetEl ? targetEl.closest('a[href]') : null;
    if (!anchor || !editorEl.contains(anchor)) return;
    if (anchor.classList.contains('rm-attachment-link')) return;
    if (event.ctrlKey || event.metaKey) return;
    event.preventDefault();
  }

  function hideSelectionTools() {
    if (!selToolsEl.hidden) selToolsEl.hidden = true;
  }

  function updateSelectionTools() {
    if (destroyed || readOnly || slash.open || linkPopover.open || blockMenu.open || colorPicker.open) {
      hideSelectionTools();
      return;
    }
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code' || !ctx.sel || ctx.sel.isCollapsed) {
      hideSelectionTools();
      return;
    }
    const scope = ctx.contentEl;
    if (!scope) { hideSelectionTools(); return; }
    if (!(scope.contains(ctx.range.commonAncestorContainer) || ctx.range.commonAncestorContainer === scope)) {
      hideSelectionTools();
      return;
    }
    let rect = null;
    try {
      const live = ctx.sel.rangeCount ? ctx.sel.getRangeAt(0) : ctx.range;
      const rects = live.getClientRects ? live.getClientRects() : null;
      if (rects && rects.length) rect = rects[0];
      if (!rect || (!rect.width && !rect.height)) rect = live.getBoundingClientRect();
    } catch (_) { rect = null; }
    if (!rect || (!rect.width && !rect.height && !rect.top && !rect.left)) {
      hideSelectionTools();
      return;
    }
    selToolsEl.hidden = false;
    const state = computeSelectionState();
    selToolsEl.querySelectorAll('[data-sel-cmd]').forEach((btn) => {
      const cmd = btn.dataset.selCmd;
      let active = false;
      if (cmd === 'bold') active = Boolean(state.bold);
      else if (cmd === 'italic') active = Boolean(state.italic);
      else if (cmd === 'strike') active = Boolean(state.strike);
      else if (cmd === 'code') active = Boolean(state.code);
      else if (cmd === 'link') active = Boolean(state.link);
      if (cmd !== 'clear') {
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    });
    const width = selToolsEl.offsetWidth || 220;
    const height = selToolsEl.offsetHeight || 32;
    const winW = win.innerWidth || (rootDoc.documentElement && rootDoc.documentElement.clientWidth) || 1024;
    const winH = win.innerHeight || (rootDoc.documentElement && rootDoc.documentElement.clientHeight) || 768;
    let left = rect.left + (rect.width || 0) / 2 - width / 2;
    left = Math.max(8, Math.min(left, winW - width - 8));
    let top = rect.top - height - 8;
    if (top < 8) top = Math.min(winH - height - 8, rect.bottom + 8);
    selToolsEl.style.left = `${Math.round(left)}px`;
    selToolsEl.style.top = `${Math.round(top)}px`;
  }

  function onSelToolsClick(event) {
    const targetEl = elementFromNode(event.target);
    const btn = targetEl ? targetEl.closest('[data-sel-cmd]') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (destroyed || readOnly) return;
    const cmd = btn.dataset.selCmd || '';
    if (cmd === 'color' || cmd === 'bg') {
      openColorPicker(cmd === 'bg' ? 'background-color' : 'color', btn);
      return;
    }
    if (cmd === 'clear') clearFormat();
    else if (cmd === 'link') toggleInline('link');
    else toggleInline(cmd);
    hideSelectionTools();
    win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
  }

  function hideColorPicker() {
    colorPicker.open = false;
    colorPicker.rect = null;
    if (!colorPopEl.hidden) colorPopEl.hidden = true;
    colorPopEl.textContent = '';
  }

  function openColorPicker(rawProp, anchorEl) {
    if (destroyed || readOnly) return false;
    const prop = rawProp === 'background-color' || rawProp === 'bg' || rawProp === 'highlight' ? 'background-color' : 'color';
    hideSlash();
    closeLinkPopover(false);
    hideBlockMenu();
    const palette = prop === 'background-color' ? HIGHLIGHT_COLOR_PALETTE : TEXT_COLOR_PALETTE;
    let rect = null;
    if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      rect = anchorEl.getBoundingClientRect();
    } else if (anchorEl && typeof anchorEl === 'object' && Number.isFinite(Number(anchorEl.left))) {
      rect = { left: Number(anchorEl.left), top: Number(anchorEl.top), right: Number(anchorEl.right ?? anchorEl.left), bottom: Number(anchorEl.bottom ?? anchorEl.top) };
    }
    if (!rect) {
      const sel = getGlobalSelection();
      if (sel && sel.rangeCount) {
        try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch (_) { rect = null; }
      }
    }
    colorPicker.prop = prop;
    colorPicker.open = true;
    colorPicker.rect = rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : null;
    colorPopEl.textContent = '';
    const title = rootDoc.createElement('div');
    title.className = 're-color-title';
    title.textContent = prop === 'background-color' ? '背景高亮' : '文字颜色';
    colorPopEl.appendChild(title);
    const row = rootDoc.createElement('div');
    row.className = 're-color-row';
    for (const item of palette) {
      const btn = rootDoc.createElement('button');
      btn.type = 'button';
      btn.className = `re-color-swatch${item.value ? '' : ' is-default'}`;
      btn.dataset.colorProp = prop;
      btn.dataset.colorValue = item.value;
      btn.title = item.label;
      btn.setAttribute('aria-label', item.label);
      if (item.value) {
        if (prop === 'background-color') btn.style.backgroundColor = item.value;
        else btn.style.color = item.value;
        btn.textContent = 'A';
      } else {
        btn.textContent = prop === 'background-color' ? '无' : '自动';
      }
      row.appendChild(btn);
    }
    colorPopEl.appendChild(row);
    colorPopEl.hidden = false;
    const width = colorPopEl.offsetWidth || 230;
    const height = colorPopEl.offsetHeight || 76;
    const winW = win.innerWidth || 1024;
    const winH = win.innerHeight || 768;
    let left = rect ? rect.left : Math.max(8, winW / 2 - width / 2);
    let top = rect ? rect.bottom + 6 : Math.max(8, winH / 2 - height / 2);
    if (left + width > winW - 8) left = winW - width - 8;
    if (left < 8) left = 8;
    if (top + height > winH - 8) top = Math.max(8, (rect ? rect.top - height - 6 : 8));
    colorPopEl.style.left = `${Math.round(left)}px`;
    colorPopEl.style.top = `${Math.round(top)}px`;
    return true;
  }

  function toggleInlineColor(rawProp, rawValue) {
    if (destroyed || readOnly) return false;
    const prop = rawProp === 'background-color' || rawProp === 'bg' || rawProp === 'highlight' ? 'background-color' : 'color';
    const raw = String(rawValue ?? '').trim();
    const value = raw ? sanitizeCssColor(raw) : '';
    if (raw && !value) return false;
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code' || !ctx.sel || ctx.sel.isCollapsed) return false;
    const scope = ctx.contentEl;
    if (!scope) return false;
    if (!(scope.contains(ctx.range.commonAncestorContainer) || ctx.range.commonAncestorContainer === scope)) return false;
    const existing = Array.from(scope.querySelectorAll('span[style]')).filter((span) => {
      const st = sanitizeInlineStyle(span.getAttribute('style'));
      if (!st.split(';').some((decl) => decl.startsWith(`${prop}:`))) return false;
      try { return ctx.range.intersectsNode(span); } catch (_) { return false; }
    });
    if (!value) {
      for (const span of existing) unwrapElement(span);
      readBlockFromDom(ctx.blockEl, ctx.block);
      scheduleChange();
      emitSelection(true);
      return true;
    }
    try {
      const span = rootDoc.createElement('span');
      span.style.setProperty(prop, value);
      const frag = ctx.range.extractContents();
      span.appendChild(frag);
      ctx.range.insertNode(span);
      const sel = getGlobalSelection();
      if (sel) {
        const range2 = rootDoc.createRange();
        range2.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(range2);
      }
      readBlockFromDom(ctx.blockEl, ctx.block);
      scheduleChange();
      emitSelection(true);
      return true;
    } catch (_) {
      return false;
    }
  }

  function onColorPickClick(event) {
    const targetEl = elementFromNode(event.target);
    const btn = targetEl ? targetEl.closest('[data-color-prop]') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (destroyed || readOnly) { hideColorPicker(); return; }
    const prop = btn.dataset.colorProp || 'color';
    const value = btn.dataset.colorValue || '';
    const ok = toggleInlineColor(prop, value);
    hideColorPicker();
    if (!ok) reportError('请先选中要设置颜色的文字');
    win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
  }

  function captureInsertPoint() {
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code') return null;
    const offset = ctx.kind === 'inline' ? getCaretOffset(ctx) : null;
    let cell = null;
    if (ctx.kind === 'table' && ctx.cell) {
      const row = Number(ctx.cell.dataset.row);
      const col = Number(ctx.cell.dataset.col);
      if (Number.isInteger(row) && Number.isInteger(col)) cell = { row, col };
    }
    return { blockId: ctx.block.id, kind: ctx.kind, offset, cell };
  }

  function insertMediaFallbackNode(buildHtml, baseId, hydrateTarget) {
    const html = buildHtml();
    if (!html) return false;
    const block = makeBlock('paragraph', { html });
    const idx = baseId ? getBlockIndex(baseId) : -1;
    const next = blocks.slice();
    if (idx >= 0) next.splice(idx + 1, 0, block);
    else next.push(block);
    blocks = next;
    syncDom(blocks);
    const el = elements.get(block.id);
    if (el) hydrateMedia(el);
    lastActiveBlockId = block.id;
    focusBlockCaret(block.id, null);
    scheduleChange();
    emitOutline(false);
    emitSelection(true);
    return true;
  }

  function insertImage(media = {}, atPoint = null) {
    if (destroyed || readOnly) return false;
    const m = media && typeof media === 'object' ? media : {};
    const path = sanitizeImageSrc(m.path || m.src || '');
    if (!path) return false;
    const url = typeof m.url === 'string' ? m.url : resolveMediaUrl(path);
    const alt = String(m.alt || m.name || '').trim();
    const asBlock = Boolean(m.block || m.asBlock);
    let ctx = null;
    const point = atPoint || m.point || null;
    if (asBlock) {
      ctx = getSelectionContext();
    } else {
      if (point && point.blockId) {
        const target = getBlock(point.blockId);
        if (target && target.type !== 'code' && target.type !== 'divider') {
          const focusOpts = point.cell ? { cell: point.cell, toStart: false } : {};
          focusBlockCaret(point.blockId, point.offset === null || point.offset === undefined ? null : point.offset, focusOpts);
          ctx = getSelectionContext();
        }
      } else {
        ctx = getSelectionContext();
      }
    }
    if (!asBlock && ctx && ctx.kind !== 'code' && ctx.contentEl) {
      const img = rootDoc.createElement('img');
      img.setAttribute('data-attach', path);
      img.setAttribute('src', url || path);
      img.setAttribute('alt', alt);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('contenteditable', 'false');
      if (insertNodeAtCaret(img)) {
        readBlockFromDom(ctx.blockEl, ctx.block);
        hydrateMedia(ctx.blockEl);
        scheduleChange();
        emitSelection(true);
        return true;
      }
    }
    const baseId = (ctx && ctx.block.id) || (point && point.blockId) || lastActiveBlockId;
    return insertMediaFallbackNode(
      () => `<img src="${escapeHtml(path)}" alt="${escapeHtml(alt)}" loading="lazy">`,
      baseId,
    );
  }

  function insertAttachment(media = {}, atPoint = null) {
    if (destroyed || readOnly) return false;
    const m = media && typeof media === 'object' ? media : {};
    const path = sanitizeUrl(m.path || m.src || '');
    if (!path || !isAttachmentUrl(path)) return false;
    const name = String(m.name || path.split('/').pop() || '附件').trim() || '附件';
    const url = typeof m.url === 'string' ? m.url : resolveMediaUrl(path);
    const asBlock = Boolean(m.block || m.asBlock);
    let ctx = null;
    const point = atPoint || m.point || null;
    if (asBlock) {
      ctx = getSelectionContext();
    } else {
      if (point && point.blockId) {
        const target = getBlock(point.blockId);
        if (target && target.type !== 'code' && target.type !== 'divider') {
          const focusOpts = point.cell ? { cell: point.cell, toStart: false } : {};
          focusBlockCaret(point.blockId, point.offset === null || point.offset === undefined ? null : point.offset, focusOpts);
          ctx = getSelectionContext();
        }
      } else {
        ctx = getSelectionContext();
      }
    }
    const buildAnchor = () => {
      const anchor = rootDoc.createElement('a');
      anchor.setAttribute('data-attach', path);
      anchor.setAttribute('href', url || path);
      anchor.setAttribute('download', name);
      anchor.className = 'rm-attachment-link';
      anchor.textContent = name;
      return anchor;
    };
    if (!asBlock && ctx && ctx.kind !== 'code' && ctx.contentEl) {
      const anchor = buildAnchor();
      if (insertNodeAtCaret(anchor)) {
        readBlockFromDom(ctx.blockEl, ctx.block);
        hydrateMedia(ctx.blockEl);
        scheduleChange();
        emitSelection(true);
        return true;
      }
    }
    const baseId = (ctx && ctx.block.id) || (point && point.blockId) || lastActiveBlockId;
    return insertMediaFallbackNode(
      () => `<a href="${escapeHtml(path)}">${escapeHtml(name)}</a>`,
      baseId,
    );
  }

  function applyColor(prop, value) {
    return toggleInlineColor(prop, value);
  }

  function makeCtxItem({ label, glyph, shortcut, action, submenu, danger, disabled }) {
    const btn = rootDoc.createElement('button');
    btn.type = 'button';
    btn.className = `re-ctx-item${danger ? ' is-danger' : ''}${submenu ? ' has-sub' : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.disabled = Boolean(disabled);
    if (action) btn.dataset.ctxAction = action;
    if (submenu) btn.dataset.ctxSubmenu = submenu;
    const glyphEl = rootDoc.createElement('span');
    glyphEl.className = 're-ctx-glyph';
    glyphEl.textContent = glyph || '';
    const labelEl = rootDoc.createElement('span');
    labelEl.className = 're-ctx-label';
    labelEl.textContent = label;
    btn.appendChild(glyphEl);
    btn.appendChild(labelEl);
    if (shortcut) {
      const sc = rootDoc.createElement('span');
      sc.className = 're-ctx-shortcut';
      sc.textContent = shortcut;
      btn.appendChild(sc);
    } else if (submenu) {
      const arrow = rootDoc.createElement('span');
      arrow.className = 're-ctx-arrow';
      arrow.textContent = '›';
      btn.appendChild(arrow);
    }
    return btn;
  }

  function appendCtxSep() {
    const sep = rootDoc.createElement('div');
    sep.className = 're-ctx-sep';
    ctxMenuEl.appendChild(sep);
  }

  function hideContextMenu() {
    ctxMenu.open = false;
    ctxMenu.blockId = '';
    ctxMenu.hasSelection = false;
    ctxMenu.kind = '';
    if (!ctxMenuEl.hidden) ctxMenuEl.hidden = true;
    if (!ctxSubEl.hidden) ctxSubEl.hidden = true;
    ctxMenuEl.textContent = '';
    ctxSubEl.textContent = '';
  }

  function openContextMenu(event) {
    if (destroyed) return;
    const targetEl = elementFromNode(event.target);
    if (!targetEl || !editorEl.contains(targetEl)) return;
    event.preventDefault();
    hideSlash();
    closeLinkPopover(false);
    hideBlockMenu();
    hideColorPicker();
    hideSelectionTools();
    const blockEl = closestBlockElement(targetEl);
    const block = blockEl ? getBlock(blockEl.dataset.blockId) : null;
    const context = getSelectionContext();
    const hasSelection = Boolean(context && context.sel && !context.sel.isCollapsed);
    const inlineEditable = Boolean(context && (context.kind === 'inline' || context.kind === 'table'));
    const editable = !readOnly;
    ctxMenu.open = true;
    ctxMenu.blockId = block ? block.id : (context?.block?.id || lastActiveBlockId || '');
    ctxMenu.hasSelection = hasSelection;
    ctxMenu.kind = context ? context.kind : '';
    ctxSubEl.hidden = true;
    ctxSubEl.textContent = '';
    ctxMenuEl.textContent = '';
    if (editable && hasSelection && context.kind !== 'code') {
      ctxMenuEl.appendChild(makeCtxItem({ label: '加粗', glyph: 'B', shortcut: 'Ctrl+B', action: 'bold' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '斜体', glyph: 'I', shortcut: 'Ctrl+I', action: 'italic' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '删除线', glyph: 'S', action: 'strike' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '行内代码', glyph: '</>', action: 'code' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '清除格式', glyph: '⌫', action: 'clear' }));
      appendCtxSep();
      ctxMenuEl.appendChild(makeCtxItem({ label: '文字颜色', glyph: 'A', submenu: 'color' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '背景高亮', glyph: '▨', submenu: 'background-color' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '插入 / 编辑链接', glyph: '↗', shortcut: 'Ctrl+K', action: 'link' }));
      appendCtxSep();
    }
    if (editable) {
      ctxMenuEl.appendChild(makeCtxItem({ label: '剪切', glyph: '✂', shortcut: 'Ctrl+X', action: 'cut', disabled: !hasSelection }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '复制', glyph: '⧉', shortcut: 'Ctrl+C', action: 'copy', disabled: !hasSelection }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '粘贴', glyph: '⇩', shortcut: 'Ctrl+V', action: 'paste', disabled: !inlineEditable && !block }));
    } else {
      ctxMenuEl.appendChild(makeCtxItem({ label: '复制', glyph: '⧉', shortcut: 'Ctrl+C', action: 'copy', disabled: !hasSelection }));
    }
    if (editable && block) {
      appendCtxSep();
      if (block.type === 'table' && context && context.kind === 'table' && context.cell) {
        ctxMenuEl.appendChild(makeCtxItem({ label: '在下方插入行', glyph: '＋', action: 'table-add-row' }));
        ctxMenuEl.appendChild(makeCtxItem({ label: '在右侧插入列', glyph: '＋', action: 'table-add-col' }));
        ctxMenuEl.appendChild(makeCtxItem({ label: '删除当前行', glyph: '－', action: 'table-del-row', danger: true }));
        ctxMenuEl.appendChild(makeCtxItem({ label: '删除当前列', glyph: '－', action: 'table-del-col', danger: true }));
        appendCtxSep();
      }
      ctxMenuEl.appendChild(makeCtxItem({ label: '上移块', glyph: '↑', action: 'block-up' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '下移块', glyph: '↓', action: 'block-down' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '复制块', glyph: '⧉', action: 'block-duplicate' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '在下方插入块', glyph: '+', action: 'block-insert' }));
      ctxMenuEl.appendChild(makeCtxItem({ label: '删除块', glyph: '⌫', action: 'block-delete', danger: true }));
    }
    ctxMenuEl.hidden = false;
    const width = ctxMenuEl.offsetWidth || 230;
    const height = ctxMenuEl.offsetHeight || 320;
    const winW = win.innerWidth || 1024;
    const winH = win.innerHeight || 768;
    let x = Number(event.clientX) || 0;
    let y = Number(event.clientY) || 0;
    if (!x && !y) {
      const rect = targetEl.getBoundingClientRect();
      x = rect.left + 8;
      y = rect.top + 8;
    }
    let left = x;
    let top = y;
    if (left + width > winW - 8) left = winW - width - 8;
    if (left < 8) left = 8;
    if (top + height > winH - 8) top = Math.max(8, winH - height - 8);
    if (top < 8) top = 8;
    ctxMenuEl.style.left = `${Math.round(left)}px`;
    ctxMenuEl.style.top = `${Math.round(top)}px`;
  }

  function openCtxSubmenu(prop, itemEl) {
    const palette = prop === 'background-color' ? HIGHLIGHT_COLOR_PALETTE : TEXT_COLOR_PALETTE;
    ctxSubEl.textContent = '';
    const title = rootDoc.createElement('div');
    title.className = 're-color-title';
    title.textContent = prop === 'background-color' ? '背景高亮' : '文字颜色';
    ctxSubEl.appendChild(title);
    const row = rootDoc.createElement('div');
    row.className = 're-color-row';
    for (const item of palette) {
      const btn = rootDoc.createElement('button');
      btn.type = 'button';
      btn.className = `re-color-swatch${item.value ? '' : ' is-default'}`;
      btn.dataset.ctxColorProp = prop;
      btn.dataset.ctxColorValue = item.value;
      btn.title = item.label;
      btn.setAttribute('aria-label', item.label);
      if (item.value) {
        if (prop === 'background-color') btn.style.backgroundColor = item.value;
        else btn.style.color = item.value;
        btn.textContent = 'A';
      } else {
        btn.textContent = prop === 'background-color' ? '无' : '自动';
      }
      row.appendChild(btn);
    }
    ctxSubEl.appendChild(row);
    ctxSubEl.hidden = false;
    const itemRect = itemEl.getBoundingClientRect();
    const width = ctxSubEl.offsetWidth || 230;
    const height = ctxSubEl.offsetHeight || 76;
    const winW = win.innerWidth || 1024;
    const winH = win.innerHeight || 768;
    let left = itemRect.right + 4;
    if (left + width > winW - 8) left = Math.max(8, itemRect.left - width - 4);
    let top = itemRect.top;
    if (top + height > winH - 8) top = Math.max(8, winH - height - 8);
    ctxSubEl.style.left = `${Math.round(left)}px`;
    ctxSubEl.style.top = `${Math.round(top)}px`;
  }

  function copySelectionFromMenu() {
    const ctx = getSelectionContext();
    const sel = getGlobalSelection();
    if (!ctx || !sel || sel.isCollapsed) return false;
    let ok = false;
    try { ok = rootDoc.execCommand('copy'); } catch (_) { ok = false; }
    if (!ok && typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { void navigator.clipboard.writeText(sel.toString()); ok = true; } catch (_) { ok = false; }
    }
    return ok;
  }

  function cutSelectionFromMenu() {
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code') return false;
    let ok = false;
    try { ok = rootDoc.execCommand('cut'); } catch (_) { ok = false; }
    if (!ok) {
      try {
        ctx.range.deleteContents();
        ok = true;
      } catch (_) { ok = false; }
    }
    readBlockFromDom(ctx.blockEl, ctx.block);
    scheduleChange();
    emitSelection(true);
    return ok;
  }

  async function pasteFromMenu() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        const textValue = await navigator.clipboard.readText();
        if (textValue) { insertClipboardText(textValue); return true; }
      }
    } catch (_) { /* 回退 execCommand */ }
    try {
      if (rootDoc.execCommand('paste')) return true;
    } catch (_) { /* 忽略 */ }
    reportError('无法读取剪贴板，请使用 Ctrl+V 粘贴');
    return false;
  }

  function handleContextMenuClick(event) {
    const targetEl = elementFromNode(event.target);
    if (!targetEl) return;
    const colorBtn = targetEl.closest('[data-ctx-color-prop]');
    if (colorBtn && ctxSubEl.contains(colorBtn)) {
      event.preventDefault();
      event.stopPropagation();
      if (destroyed || readOnly) { hideContextMenu(); return; }
      const prop = colorBtn.dataset.ctxColorProp || 'color';
      const value = colorBtn.dataset.ctxColorValue || '';
      const ok = toggleInlineColor(prop, value);
      hideContextMenu();
      if (!ok) reportError('请先选中要设置颜色的文字');
      win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
      return;
    }
    const subBtn = targetEl.closest('[data-ctx-submenu]');
    if (subBtn && ctxMenuEl.contains(subBtn)) {
      event.preventDefault();
      event.stopPropagation();
      openCtxSubmenu(subBtn.dataset.ctxSubmenu || 'color', subBtn);
      return;
    }
    const actionBtn = targetEl.closest('[data-ctx-action]');
    if (!actionBtn || !ctxMenuEl.contains(actionBtn)) {
      if (!ctxSubEl.contains(targetEl)) hideContextMenu();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (actionBtn.disabled) return;
    const action = actionBtn.dataset.ctxAction || '';
    const blockId = ctxMenu.blockId;
    hideContextMenu();
    if (destroyed || readOnly) return;
    if (action === 'bold' || action === 'italic' || action === 'strike' || action === 'code') {
      toggleInline(action);
    } else if (action === 'clear') {
      clearFormat();
    } else if (action === 'link') {
      toggleInline('link');
    } else if (action === 'copy') {
      copySelectionFromMenu();
    } else if (action === 'cut') {
      cutSelectionFromMenu();
    } else if (action === 'paste') {
      void pasteFromMenu();
    } else if (action === 'block-up') {
      moveBlockRelative(blockId, -1);
    } else if (action === 'block-down') {
      moveBlockRelative(blockId, 1);
    } else if (action === 'block-duplicate') {
      duplicateBlock(blockId);
    } else if (action === 'block-insert') {
      insertBlock('paragraph', { afterBlockId: blockId, after: true });
    } else if (action === 'block-delete') {
      deleteBlockById(blockId);
    } else if (action.startsWith('table-')) {
      const map = {
        'table-add-row': 'add-row',
        'table-add-col': 'add-col',
        'table-del-row': 'del-row',
        'table-del-col': 'del-col',
      };
      const toolAction = map[action];
      const blockEl = blockId ? elements.get(blockId) : null;
      const toolBtn = toolAction && blockEl ? blockEl.querySelector(`[data-table-action="${toolAction}"]`) : null;
      if (toolBtn) toolBtn.click();
    }
    win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
  }

  function hideBlockMenu() {
    blockMenu.open = false;
    blockMenu.blockId = '';
    blockMenu.mode = '';
    if (!blockMenuEl.hidden) blockMenuEl.hidden = true;
    blockMenuEl.textContent = '';
  }

  function makeBlockMenuItem({ action, label, glyph, type, danger }) {
    const btn = rootDoc.createElement('button');
    btn.type = 'button';
    btn.className = `re-block-menu-item${danger ? ' is-danger' : ''}`;
    btn.dataset.blockMenuAction = action;
    if (type) btn.dataset.blockMenuType = type;
    btn.setAttribute('role', 'menuitem');
    const glyphEl = rootDoc.createElement('span');
    glyphEl.className = 're-menu-glyph';
    glyphEl.textContent = glyph || '';
    const labelEl = rootDoc.createElement('span');
    labelEl.className = 're-menu-label';
    labelEl.textContent = label;
    btn.appendChild(glyphEl);
    btn.appendChild(labelEl);
    return btn;
  }

  function openBlockMenu(blockId, mode, anchorEl) {
    if (destroyed || readOnly) return false;
    const block = getBlock(blockId);
    if (!block) return false;
    const currentRect = anchorEl && anchorEl.getBoundingClientRect
      ? anchorEl.getBoundingClientRect()
      : blockMenuEl.getBoundingClientRect();
    hideSelectionTools();
    closeLinkPopover(false);
    hideSlash();
    blockMenu.open = true;
    blockMenu.blockId = blockId;
    blockMenu.mode = mode;
    blockMenuEl.textContent = '';
    if (mode === 'insert') {
      const title = rootDoc.createElement('div');
      title.className = 're-block-menu-title';
      title.textContent = '在下方插入';
      blockMenuEl.appendChild(title);
      const grid = rootDoc.createElement('div');
      grid.className = 're-block-menu-grid';
      const insertTypes = ['paragraph', 'h1', 'h2', 'h3', 'bullet', 'numbered', 'todo', 'quote', 'code', 'table', 'divider'];
      for (const type of insertTypes) {
        const cmd = SLASH_COMMANDS.find((item) => item.id === type);
        if (!cmd) continue;
        grid.appendChild(makeBlockMenuItem({ action: 'insert', type, label: cmd.label, glyph: cmd.glyph }));
      }
      if (typeof opts.onPickMedia === 'function') {
        grid.appendChild(makeBlockMenuItem({ action: 'pick-media', type: 'image', label: '图片', glyph: '▣' }));
        grid.appendChild(makeBlockMenuItem({ action: 'pick-media', type: 'file', label: '文件', glyph: '▤' }));
      }
      blockMenuEl.appendChild(grid);
    } else {
      blockMenuEl.appendChild(makeBlockMenuItem({ action: 'move-up', label: '上移', glyph: '↑' }));
      blockMenuEl.appendChild(makeBlockMenuItem({ action: 'move-down', label: '下移', glyph: '↓' }));
      blockMenuEl.appendChild(makeBlockMenuItem({ action: 'duplicate', label: '复制块', glyph: '⧉' }));
      blockMenuEl.appendChild(makeBlockMenuItem({ action: 'open-insert', label: '在下方插入…', glyph: '+' }));
      const sep = rootDoc.createElement('div');
      sep.className = 're-block-menu-sep';
      blockMenuEl.appendChild(sep);
      blockMenuEl.appendChild(makeBlockMenuItem({ action: 'delete', label: '删除块', glyph: '⌫', danger: true }));
    }
    blockMenuEl.hidden = false;
    const width = blockMenuEl.offsetWidth || 200;
    const height = blockMenuEl.offsetHeight || 200;
    const winW = win.innerWidth || 1024;
    const winH = win.innerHeight || 768;
    let left = currentRect.left - 8;
    let top = currentRect.bottom + 6;
    if (left + width > winW - 8) left = Math.max(8, winW - width - 8);
    if (left < 8) left = 8;
    if (top + height > winH - 8) top = Math.max(8, currentRect.top - height - 6);
    blockMenuEl.style.left = `${Math.round(left)}px`;
    blockMenuEl.style.top = `${Math.round(top)}px`;
    return true;
  }

  function onBlockMenuClick(event) {
    const targetEl = elementFromNode(event.target);
    const btn = targetEl ? targetEl.closest('[data-block-menu-action]') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (destroyed || readOnly) { hideBlockMenu(); return; }
    const action = btn.dataset.blockMenuAction || '';
    const blockId = blockMenu.blockId;
    if (action === 'open-insert') {
      openBlockMenu(blockId, 'insert', btn);
      return;
    }
    hideBlockMenu();
    if (action === 'pick-media') {
      const mediaType = btn.dataset.blockMenuType || 'image';
      if (typeof opts.onPickMedia === 'function') {
        try { opts.onPickMedia(mediaType); } catch (error) { reportError(error); }
      } else {
        reportError('当前环境不支持插入图片 / 文件');
      }
      return;
    }
    if (action === 'insert') {
      const type = btn.dataset.blockMenuType || 'paragraph';
      insertBlock(type, { afterBlockId: blockId, after: true });
      return;
    }
    if (action === 'move-up') moveBlockRelative(blockId, -1);
    else if (action === 'move-down') moveBlockRelative(blockId, 1);
    else if (action === 'duplicate') duplicateBlock(blockId);
    else if (action === 'delete') deleteBlockById(blockId);
  }

  function moveBlockRelative(blockId, delta) {
    if (destroyed || readOnly) return false;
    const from = getBlockIndex(blockId);
    if (from < 0) return false;
    const block = blocks[from];
    if (block) readBlockFromDom(elements.get(blockId), block);
    const targetIndex = from + delta;
    if (targetIndex < 0 || targetIndex >= blocks.length) return false;
    const moved = moveBlock(blocks, blockId, targetIndex);
    blocks = ensureTrailingEditable(moved);
    syncDom(blocks);
    const target = getBlock(blockId);
    if (target) {
      if (target.type === 'table') focusBlockCaret(blockId, 0, { cell: { row: 0, col: 0 } });
      else if (canHoldCaret(target.type)) focusBlockCaret(blockId, null);
    }
    lastActiveBlockId = blockId;
    scheduleChange();
    emitOutline(false);
    emitSelection(true);
    return true;
  }

  function deleteBlockById(blockId) {
    if (destroyed || readOnly) return false;
    const idx = getBlockIndex(blockId);
    if (idx < 0) return false;
    const remaining = blocks.filter((block) => block.id !== blockId);
    if (!remaining.length) {
      blocks = [makeBlock('paragraph', { id: blockId, html: '' })];
    } else {
      blocks = ensureTrailingEditable(remaining);
    }
    syncDom(blocks);
    const nextBlock = blocks[Math.min(idx, blocks.length - 1)] || blocks[0];
    if (nextBlock) {
      if (nextBlock.type === 'table') focusBlockCaret(nextBlock.id, 0, { cell: { row: 0, col: 0 } });
      else if (canHoldCaret(nextBlock.type)) focusBlockCaret(nextBlock.id, null);
    }
    scheduleChange();
    emitOutline(false);
    emitSelection(true);
    return true;
  }

  function handleDocBlockMenuKey(event) {
    if (event.key !== 'Escape') return;
    if (blockMenu.open || colorPicker.open || ctxMenu.open) {
      event.preventDefault();
      hideBlockMenu();
      hideColorPicker();
      hideContextMenu();
      win.setTimeout(() => { if (!destroyed) updateSelectionTools(); }, 0);
    }
  }

  /* ---------- 只读 / 块转换 / 工具栏 API ---------- */

  function setReadOnly(next) {
    if (destroyed) return readOnly;
    const value = Boolean(next);
    readOnly = value;
    editorEl.classList.toggle('is-readonly', readOnly);
    editorEl.setAttribute('aria-readonly', readOnly ? 'true' : 'false');
    hideSlash();
    closeLinkPopover(false);
    hideSelectionTools();
    hideBlockMenu();
    hideColorPicker();
    hideContextMenu();
    const attr = editableAttr();
    editorEl.querySelectorAll('.re-content').forEach((el) => el.setAttribute('contenteditable', attr));
    editorEl.querySelectorAll('.re-table-cell').forEach((el) => el.setAttribute('contenteditable', attr));
    editorEl.querySelectorAll('input.re-check').forEach((check) => { check.disabled = readOnly; });
    return readOnly;
  }

  function isReadOnly() {
    return readOnly;
  }

  function setBlockType(type) {
    if (destroyed || readOnly) return false;
    const targetType = normalizeBlockType(type);
    let ctx = getSelectionContext();
    let block = ctx ? ctx.block : getBlock(lastActiveBlockId);
    if (!block) block = blocks.find((item) => canHoldCaret(item.type)) || blocks[0];
    if (!block) return false;
    const idx = getBlockIndex(block.id);
    if (idx === -1) return false;
    const oldCaret = ctx && ctx.block.id === block.id && ctx.kind === 'inline' ? getCaretOffset(ctx) : null;

    if (targetType === 'divider') {
      const next = blocks.slice();
      const divider = makeBlock('divider', { id: block.id });
      next[idx] = divider;
      let focusTarget = null;
      let focusOffset = 0;
      if (next[idx + 1] && next[idx + 1].type !== 'divider') {
        focusTarget = next[idx + 1].id;
        focusOffset = 0;
      } else {
        const para = makeBlock('paragraph');
        next.splice(idx + 1, 0, para);
        focusTarget = para.id;
        focusOffset = 0;
      }
      applyBlocksAndFocus(next, focusTarget, focusOffset);
      return true;
    }

    if (targetType === block.type) {
      if (targetType === 'table') {
        const blockEl = elements.get(block.id);
        const cell = blockEl ? blockEl.querySelector('.re-table-cell') : null;
        if (cell) {
          try { cell.focus({ preventScroll: true }); } catch (_) { /* 忽略 */ }
          lastActiveBlockId = block.id;
          selectElementContents(cell);
        }
      } else {
        focusBlockCaret(block.id, oldCaret);
      }
      return true;
    }

    const converted = applyBlockTypeConversion(block, targetType, {});
    const next = blocks.slice();
    if (targetType === 'table') {
      next[idx] = converted;
      if (idx === next.length - 1) next.push(makeBlock('paragraph'));
      applyBlocksAndFocus(next, converted.id, 0, { cell: { row: 0, col: 0 }, toStart: true, selectContents: true });
      return true;
    }
    next[idx] = converted;
    if (targetType === 'code' && idx === next.length - 1) next.push(makeBlock('paragraph'));
    applyBlocksAndFocus(next, converted.id, oldCaret !== null ? oldCaret : null);
    return true;
  }

  function insertBlock(type, insertOpts = {}) {
    if (destroyed || readOnly) return false;
    const targetType = normalizeBlockType(type);
    const options2 = insertOpts && typeof insertOpts === 'object' ? insertOpts : {};
    const ctx = getSelectionContext();
    let currentBlock = ctx ? ctx.block : getBlock(lastActiveBlockId);
    if (!currentBlock) currentBlock = blocks[blocks.length - 1] || null;
    const currentIdx = currentBlock ? getBlockIndex(currentBlock.id) : -1;

    const patch = {};
    for (const key of ['html', 'text', 'lang', 'checked', 'indent', 'rows', 'align']) {
      if (Object.prototype.hasOwnProperty.call(options2, key)) patch[key] = options2[key];
    }
    const newBlock = makeBlock(targetType, patch);

    const currentEmptyPara = currentBlock && currentBlock.type === 'paragraph' && isInlineHtmlEmpty(currentBlock.html);
    const replaceCurrent = options2.replace === true
      || (!options2.after && currentEmptyPara && (targetType === 'table' || targetType === 'divider' || targetType === 'code'));

    const next = blocks.slice();
    let insertIdx;
    if (replaceCurrent && currentIdx !== -1) {
      next.splice(currentIdx, 1, newBlock);
      insertIdx = currentIdx;
    } else if (options2.afterBlockId) {
      const afterIdx = getBlockIndex(options2.afterBlockId);
      insertIdx = afterIdx === -1 ? next.length : afterIdx + 1;
      next.splice(insertIdx, 0, newBlock);
    } else if (currentIdx !== -1) {
      insertIdx = currentIdx + 1;
      next.splice(insertIdx, 0, newBlock);
    } else {
      insertIdx = next.length;
      next.push(newBlock);
    }

    if (targetType === 'divider') {
      const after = next[insertIdx + 1];
      if (!after || after.type === 'divider') {
        const para = makeBlock('paragraph');
        next.splice(insertIdx + 1, 0, para);
        applyBlocksAndFocus(next, para.id, 0);
      } else {
        applyBlocksAndFocus(next, after.id, 0);
      }
      return true;
    }
    if (targetType === 'table') {
      if (insertIdx === next.length - 1) next.push(makeBlock('paragraph'));
      applyBlocksAndFocus(next, newBlock.id, 0, { cell: { row: 0, col: 0 }, toStart: true, selectContents: true });
      return true;
    }
    if (targetType === 'code' && insertIdx === next.length - 1) next.push(makeBlock('paragraph'));
    applyBlocksAndFocus(next, newBlock.id, null);
    return true;
  }

  function duplicateBlock(blockId) {
    if (destroyed || readOnly) return false;
    const ctx = getSelectionContext();
    const target = blockId ? getBlock(blockId) : (ctx ? ctx.block : getBlock(lastActiveBlockId));
    if (!target) return false;
    const idx = getBlockIndex(target.id);
    if (idx === -1) return false;
    const copy = makeBlock(target.type, { ...cloneBlock(target), id: undefined });
    const next = blocks.slice();
    next.splice(idx + 1, 0, copy);
    if (idx + 1 === next.length - 1 && (copy.type === 'divider' || copy.type === 'code' || copy.type === 'table')) {
      next.push(makeBlock('paragraph'));
    }
    if (copy.type === 'table') {
      applyBlocksAndFocus(next, copy.id, 0, { cell: { row: 0, col: 0 }, toStart: true });
    } else {
      applyBlocksAndFocus(next, copy.id, null);
    }
    return true;
  }

  function toggleTagRange(ctx, tagName) {
    const scope = ctx.contentEl;
    if (!scope) return false;
    const sel = ctx.sel;
    const range = ctx.range;
    const startAnc = findAncestorTag(range.startContainer, tagName, scope);
    const endAnc = findAncestorTag(range.endContainer, tagName, scope);
    if (startAnc && startAnc === endAnc) {
      const caret = getOffsetInElement(scope, range.startContainer, range.startOffset);
      unwrapElement(startAnc);
      if (caret !== null) placeCaretAt(scope, caret);
      return true;
    }
    if (sel.isCollapsed) {
      const el = rootDoc.createElement(tagName);
      el.textContent = tagName === 'code' ? '代码' : '文本';
      if (!insertNodeAtCaret(el)) return false;
      selectElementContents(el);
      return true;
    }
    if (!scope.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== scope) return false;
    try {
      const el = rootDoc.createElement(tagName);
      const frag = range.extractContents();
      el.appendChild(frag);
      range.insertNode(el);
      const after = rootDoc.createRange();
      after.setStartAfter(el);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
      return true;
    } catch (_) {
      return false;
    }
  }

  function toggleInline(kind, url) {
    if (destroyed || readOnly) return false;
    const rawKind = String(kind ?? '').trim().toLowerCase();
    const map = {
      bold: 'bold', strong: 'bold', b: 'bold',
      italic: 'italic', em: 'italic', i: 'italic',
      strike: 'strike', strikethrough: 'strike', del: 'strike', s: 'strike',
      code: 'code',
      link: 'link', a: 'link',
    };
    const k = map[rawKind];
    if (!k) return false;
    let ctx = getSelectionContext();
    if (!ctx) {
      focus();
      ctx = getSelectionContext();
    }
    if (!ctx) return false;

    if (k === 'link') {
      if (typeof url === 'string' && url.trim()) return insertLink(url);
      if (ctx.kind === 'code') return false;
      const anchor = findAncestorTag(ctx.sel.anchorNode, 'a', ctx.contentEl);
      if (anchor) {
        const caret = getOffsetInElement(ctx.contentEl, ctx.sel.anchorNode, ctx.sel.anchorOffset);
        unwrapElement(anchor);
        readBlockFromDom(ctx.blockEl, ctx.block);
        if (caret !== null) placeCaretAt(ctx.contentEl, caret);
        scheduleChange();
        emitSelection(true);
        return true;
      }
      openLinkPopover();
      return true;
    }

    if (ctx.kind === 'code') return false;

    if (k === 'bold' || k === 'italic' || k === 'strike') {
      if (rootDoc.activeElement !== ctx.contentEl && !ctx.contentEl.contains(rootDoc.activeElement)) {
        try { ctx.contentEl.focus({ preventScroll: true }); } catch (_) { try { ctx.contentEl.focus(); } catch (__) { /* 忽略 */ } }
        const sel = getGlobalSelection();
        if (sel) {
          try { sel.removeAllRanges(); sel.addRange(ctx.range); } catch (_) { /* 忽略 */ }
        }
      }
      const commands = { bold: 'bold', italic: 'italic', strike: 'strikeThrough' };
      const tags = { bold: 'strong', italic: 'em', strike: 'del' };
      const ok = tryExecCommand(commands[k], false, null);
      if (!ok) {
        const freshCtx = getSelectionContext();
        if (freshCtx) toggleTagRange(freshCtx, tags[k]);
      }
      readBlockFromDom(ctx.blockEl, ctx.block);
      scheduleChange();
      emitSelection(true);
      return true;
    }

    if (k === 'code') {
      const freshCtx = getSelectionContext() || ctx;
      const ok = toggleTagRange(freshCtx, 'code');
      if (!ok) return false;
      readBlockFromDom(freshCtx.blockEl, freshCtx.block);
      scheduleChange();
      emitSelection(true);
      return true;
    }
    return false;
  }

  function insertLink(url) {
    if (destroyed || readOnly) return false;
    const safe = sanitizeUrl(url);
    if (!safe) {
      if (String(url ?? '').trim() !== '') reportError('链接地址不安全或不支持');
      return false;
    }
    let ctx = getSelectionContext();
    if (!ctx) {
      focus();
      ctx = getSelectionContext();
    }
    if (!ctx || ctx.kind === 'code' || ctx.kind === 'divider') return false;
    const scope = ctx.contentEl;
    const anchorAnc = findAncestorTag(ctx.sel.anchorNode, 'a', scope);
    if (ctx.sel.isCollapsed && anchorAnc) {
      setAnchorHref(anchorAnc, safe);
      readBlockFromDom(ctx.blockEl, ctx.block);
      scheduleChange();
      emitSelection(true);
      return true;
    }
    if (!ctx.sel.isCollapsed) {
      const range = ctx.range;
      const common = range.commonAncestorContainer;
      if (!(scope.contains(common) || common === scope)) return false;
      try {
        const anchor = rootDoc.createElement('a');
        setAnchorHref(anchor, safe);
        const frag = range.extractContents();
        const nested = frag.querySelectorAll ? Array.from(frag.querySelectorAll('a')) : [];
        for (const inner of nested) unwrapElement(inner);
        anchor.appendChild(frag);
        range.insertNode(anchor);
        const after = rootDoc.createRange();
        after.setStartAfter(anchor);
        after.collapse(true);
        ctx.sel.removeAllRanges();
        ctx.sel.addRange(after);
        readBlockFromDom(ctx.blockEl, ctx.block);
        scheduleChange();
        emitSelection(true);
        return true;
      } catch (_) { /* 回退到插入链接文字 */ }
    }
    const anchor = rootDoc.createElement('a');
    setAnchorHref(anchor, safe);
    anchor.textContent = '链接文字';
    if (!insertNodeAtCaret(anchor)) return false;
    readBlockFromDom(ctx.blockEl, ctx.block);
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function clearFormat() {
    if (destroyed || readOnly) return false;
    const ctx = getSelectionContext();
    if (!ctx || ctx.kind === 'code') return false;
    if (!ctx.sel.isCollapsed) {
      const text = ctx.range.toString();
      if (ctx.contentEl.contains(ctx.range.commonAncestorContainer) || ctx.range.commonAncestorContainer === ctx.contentEl) {
        ctx.range.deleteContents();
        const node = rootDoc.createTextNode(text);
        ctx.range.insertNode(node);
        const after = rootDoc.createRange();
        after.setStartAfter(node);
        after.collapse(true);
        ctx.sel.removeAllRanges();
        ctx.sel.addRange(after);
      }
    } else {
      tryExecCommand('removeFormat', false, null);
    }
    readBlockFromDom(ctx.blockEl, ctx.block);
    scheduleChange();
    emitSelection(true);
    return true;
  }

  function resolveHeadingBlock(arg) {
    const outline = computeOutline();
    let heading = null;
    if (typeof arg === 'number' && Number.isInteger(arg) && arg >= 0 && arg < outline.length) {
      heading = outline[arg];
    } else {
      const key = String(arg ?? '');
      heading = outline.find((item) => item.id === key || item.blockId === key) || null;
      if (!heading && /^\d+$/.test(key)) {
        const idx = Number(key);
        if (idx >= 0 && idx < outline.length) heading = outline[idx];
      }
    }
    if (!heading) return null;
    return getBlock(heading.id);
  }

  function scrollToHeading(idOrIndex) {
    if (destroyed) return false;
    const block = resolveHeadingBlock(idOrIndex);
    if (!block) return false;
    const blockEl = elements.get(block.id);
    if (!blockEl) return false;
    try { blockEl.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (_) { try { blockEl.scrollIntoView(); } catch (__) { /* 忽略 */ } }
    return true;
  }

  function focusHeading(idOrIndex) {
    if (destroyed) return false;
    const block = resolveHeadingBlock(idOrIndex);
    if (!block) return false;
    scrollToHeading(idOrIndex);
    if (readOnly) return true;
    return focusBlockCaret(block.id, null);
  }

  function getBlocks() {
    return blocks.map(cloneBlock);
  }

  function getMarkdown() {
    return blocksToMarkdown(blocks);
  }

  function setMarkdown(markdown) {
    if (destroyed) return false;
    loadBlocks(markdownToBlocks(markdown));
    return true;
  }

  function setBlocks(nextBlocks) {
    if (destroyed) return false;
    loadBlocks(nextBlocks);
    return true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (changeTimer) { win.clearTimeout(changeTimer); changeTimer = 0; }
    if (selectionTimer) { win.clearTimeout(selectionTimer); selectionTimer = 0; }
    for (const [target, type, handler, capture] of listeners) {
      try { target.removeEventListener(type, handler, capture); } catch (_) { /* 忽略 */ }
    }
    listeners.length = 0;
    hideSlash();
    closeLinkPopover(false);
    hideSelectionTools();
    hideBlockMenu();
    hideColorPicker();
    hideContextMenu();
    elements.clear();
    if (selToolsEl.parentNode) selToolsEl.parentNode.removeChild(selToolsEl);
    if (blockMenuEl.parentNode) blockMenuEl.parentNode.removeChild(blockMenuEl);
    if (colorPopEl.parentNode) colorPopEl.parentNode.removeChild(colorPopEl);
    if (ctxMenuEl.parentNode) ctxMenuEl.parentNode.removeChild(ctxMenuEl);
    if (ctxSubEl.parentNode) ctxSubEl.parentNode.removeChild(ctxSubEl);
    if (editorEl.parentNode) editorEl.parentNode.removeChild(editorEl);
  }

  function addListener(target, type, handler, capture = false) {
    target.addEventListener(type, handler, capture);
    listeners.push([target, type, handler, capture]);
  }

  addListener(editorEl, 'keydown', handleKeyDown);
  addListener(editorEl, 'input', handleInput);
  addListener(editorEl, 'paste', handlePaste);
  addListener(editorEl, 'dragstart', handleDragStart);
  addListener(editorEl, 'dragover', handleDragOver);
  addListener(editorEl, 'drop', handleDrop);
  addListener(editorEl, 'dragend', handleDragEnd);
  addListener(editorEl, 'compositionstart', (event) => {
    const target = event.target;
    if (target && target.closest && target.closest('.re-block')) composing = true;
  });
  addListener(editorEl, 'compositionend', (event) => {
    const target = event.target;
    if (!target || !target.closest || !target.closest('.re-block')) return;
    composing = false;
    const ctx = getSelectionContext();
    if (ctx) {
      readBlockFromDom(ctx.blockEl, ctx.block);
      lastActiveBlockId = ctx.block.id;
    }
    scheduleChange();
  });
  addListener(editorEl, 'change', handleCheckboxChange);
  addListener(editorEl, 'focusin', handleFocusIn);
  addListener(editorEl, 'mousedown', handleEditorMouseDown);
  addListener(editorEl, 'click', handleEditorClick);
  addListener(editorEl, 'keyup', handleSelectionMaybe);
  addListener(editorEl, 'mouseup', handleSelectionMaybe);
  addListener(editorEl, 'contextmenu', openContextMenu);
  addListener(slashEl, 'mousedown', (event) => event.preventDefault());
  addListener(slashEl, 'click', onSlashClick);
  addListener(selToolsEl, 'mousedown', (event) => event.preventDefault());
  addListener(selToolsEl, 'click', onSelToolsClick);
  addListener(blockMenuEl, 'mousedown', (event) => event.preventDefault());
  addListener(blockMenuEl, 'click', onBlockMenuClick);
  addListener(colorPopEl, 'mousedown', (event) => event.preventDefault());
  addListener(colorPopEl, 'click', onColorPickClick);
  addListener(ctxMenuEl, 'mousedown', (event) => event.preventDefault());
  addListener(ctxMenuEl, 'click', handleContextMenuClick);
  addListener(ctxSubEl, 'mousedown', (event) => event.preventDefault());
  addListener(ctxSubEl, 'click', handleContextMenuClick);
  addListener(linkEl, 'mousedown', (event) => event.stopPropagation());
  addListener(linkApplyBtn, 'click', applyLinkPopover);
  addListener(linkCancelBtn, 'click', () => closeLinkPopover(true));
  addListener(linkInput, 'keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); applyLinkPopover(); }
    else if (event.key === 'Escape') { event.preventDefault(); closeLinkPopover(true); }
  });
  addListener(rootDoc, 'selectionchange', handleDocSelectionChange);
  addListener(rootDoc, 'mousedown', handleDocMouseDown);
  addListener(rootDoc, 'keydown', handleDocBlockMenuKey);
  addListener(rootDoc, 'scroll', (event) => {
    const target = elementFromNode(event.target);
    if (target && blockMenuEl.contains(target)) return;
    hideSelectionTools();
    hideBlockMenu();
    hideColorPicker();
    hideContextMenu();
  }, true);
  addListener(win, 'resize', () => {
    hideSelectionTools();
    hideBlockMenu();
    hideColorPicker();
    hideContextMenu();
  });

  loadBlocks(markdownToBlocks(opts.initialMarkdown ?? ''), { emitOutline: true });

  return {
    get rootElement() { return editorEl; },
    get blockElements() { return Array.from(blocksEl.children); },
    getBlocks,
    getMarkdown,
    setMarkdown,
    setBlocks,
    getOutline: computeOutline,
    getSelection: computeSelectionState,
    focus,
    blur,
    destroy,
    setReadOnly,
    isReadOnly,
    setBlockType,
    insertBlock,
    duplicateBlock,
    toggleInline,
    applyColor,
    openColorPicker,
    insertImage,
    insertAttachment,
    insertLink,
    clearFormat,
    captureInsertPoint,
    scrollToHeading,
    focusHeading,
  };
}

export function mountRichEditor(root, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  const globalDoc = typeof document !== 'undefined' ? document : null;
  let target = root;
  if (typeof target === 'string') {
    if (!globalDoc) throw new Error('mountRichEditor 需要在浏览器环境中运行');
    target = globalDoc.querySelector(target);
  }
  if (!target || target.nodeType !== 1) throw new TypeError('mountRichEditor: 需要有效的 root 元素');
  opts.root = target;
  return createRichEditor(opts);
}
