/* 轻量 Markdown 引擎：YAML frontmatter 子集 + 安全 HTML 渲染（严格转义，不执行原始 HTML）
   纯函数，浏览器与 Node 均可导入；无外部依赖。 */

const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function unquoteScalar(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (value === 'null' || value === '~') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try { return JSON.parse(value); } catch (_) { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if ((value.startsWith('[') && value.endsWith(']')) || (value.startsWith('{') && value.endsWith('}'))) {
    try { return JSON.parse(value); } catch (_) { /* fall through to YAML-ish parsing */ }
  }
  if (value.startsWith('[') && value.endsWith(']')) return splitInline(value.slice(1, -1)).map(unquoteScalar);
  if (value.startsWith('{') && value.endsWith('}')) {
    const obj = {};
    for (const part of splitInline(value.slice(1, -1))) {
      const idx = part.indexOf(':');
      if (idx > 0) obj[part.slice(0, idx).trim().replace(/^["']|["']$/g, '')] = unquoteScalar(part.slice(idx + 1));
    }
    return obj;
  }
  return value;
}

function splitInline(text) {
  const parts = [];
  let current = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[' || ch === '{') { depth += 1; current += ch; continue; }
    if (ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); current += ch; continue; }
    if (ch === ',' && depth === 0) { if (current.trim()) parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function parseFrontmatter(source) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { data: {}, body: text };
  const data = {};
  const lines = match[1].split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) { i += 1; continue; }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) { i += 1; continue; }
    const key = kv[1];
    const rest = kv[2];
    if (rest === '|' || rest === '>') {
      const block = [];
      i += 1;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) { block.push(lines[i].replace(/^\s{1,2}/, '')); i += 1; }
      data[key] = rest === '|' ? block.join('\n').replace(/\n+$/, '') : block.join(' ').trim();
      continue;
    }
    if (rest === '') {
      i += 1;
      const list = [];
      const obj = {};
      let isList = false;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) {
        const sub = lines[i];
        if (!sub.trim()) { i += 1; continue; }
        const item = sub.match(/^\s*-\s+(.*)$/);
        if (item) { isList = true; list.push(unquoteScalar(item[1])); i += 1; continue; }
        const nested = sub.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (nested) { obj[nested[1]] = unquoteScalar(nested[2]); i += 1; continue; }
        break;
      }
      data[key] = isList ? list : (Object.keys(obj).length ? obj : '');
      continue;
    }
    data[key] = unquoteScalar(rest);
    i += 1;
  }
  let body = text.slice(match[0].length);
  if (body.startsWith('\n')) body = body.slice(1);
  return { data, body };
}

function serializeValue(value, indent = '') {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return `[${value.map((item) => (item && typeof item === 'object' ? JSON.stringify(item) : serializeScalar(item))).join(', ')}]`;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return serializeScalar(value);
}

function serializeScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = String(value);
  if (text === '') return '""';
  const needsQuote = /^[\s]|[\s]$/.test(text)
    || /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(text)
    || /^[\[\]{}#&*!|>'"%@`]/.test(text)
    || /[:#]\s|\n/.test(text)
    || text.includes(', ')
    || /^[-?:]\s/.test(text);
  if (needsQuote) return JSON.stringify(text);
  return text;
}

export function stringifyFrontmatter(data, body = '') {
  const obj = data && typeof data === 'object' ? data : {};
  const keys = Object.keys(obj).filter((key) => obj[key] !== undefined && typeof obj[key] !== 'function');
  const bodyText = String(body ?? '');
  if (!keys.length) return bodyText;
  const lines = ['---'];
  for (const key of keys) {
    const value = obj[key];
    if (Array.isArray(value) && value.length > 0 && value.some((item) => typeof item === 'string' && item.includes(', '))) {
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${serializeScalar(item)}`);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const [subKey, subValue] of Object.entries(value)) lines.push(`  ${subKey}: ${serializeValue(subValue)}`);
      continue;
    }
    lines.push(`${key}: ${serializeValue(value)}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}${bodyText ? `${bodyText}` : ''}`;
}

/* --------------------------------------------------------------------------
   Rendering
   -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function slugify(text) {
  const base = String(text ?? '').trim().toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || 'section';
}

export function safeFileName(title, fallback = 'untitled') {
  let name = String(title ?? '').trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
  if (name.length > 80) name = name.slice(0, 80).replace(/[.\-\s]+$/g, '');
  return name || fallback;
}

function safeUrl(url, allowImage = false) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  if (/^(https?:|mailto:|#)/i.test(raw)) return raw;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(raw)) return allowImage ? raw : '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return '';
  if (raw.startsWith('//')) return '';
  if (/^[./]?[\w\u4e00-\u9fff%\-./#?=&]+$/.test(raw)) return raw;
  return '';
}

function safeCssColor(value) {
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
    const color = safeCssColor(part.slice(idx + 1));
    if (color) out.push(`${prop}:${color}`);
  }
  return out.slice(0, 2).join(';');
}

function sanitizeSpanAttrs(attrText) {
  const match = String(attrText ?? '').match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  return sanitizeInlineStyle(match ? (match[1] !== undefined ? match[1] : match[2]) : '');
}

function inline(raw, options = {}) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\u0000${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };
  let text = String(raw ?? '');
  // inline code first
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));
  // images before links
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (m, alt, url, title) => {
    const safe = safeUrl(url, true);
    if (!safe) return escapeHtml(m);
    return stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}"${title ? ` title="${escapeHtml(title)}"` : ''} loading="lazy">`);
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (m, label, url, title) => {
    const safe = safeUrl(url);
    if (!safe) return escapeHtml(label);
    const external = /^https?:/i.test(safe);
    return stash(`<a href="${escapeHtml(safe)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}${title ? ` title="${escapeHtml(title)}"` : ''}>${inline(label, options)}</a>`);
  });
  if (options.wikiLinks !== false) {
    text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target, label) => {
      const title = String(target).trim();
      const file = title.toLowerCase().endsWith('.md') ? title : `${title}.md`;
      return stash(`<a class="md-wikilink" href="#/docs?file=${encodeURIComponent(file)}">${escapeHtml(String(label || title).trim())}</a>`);
    });
  }
  let spanOpen = 0;
  text = text.replace(/<span\b([^>]*)>/gi, (match, attrText) => {
    const style = sanitizeSpanAttrs(attrText);
    spanOpen += 1;
    return style ? stash(`<span style="${escapeHtml(style)}">`) : stash('<span>');
  });
  if (spanOpen > 0) {
    let spanClosed = 0;
    text = text.replace(/<\/span\s*>/gi, (match) => {
      if (spanClosed >= spanOpen) return match;
      spanClosed += 1;
      return stash('</span>');
    });
  }
  text = escapeHtml(text);
  text = text.replace(/&lt;(https?:\/\/[^\s<]+)&gt;/g, (_m, url) => stash(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`));
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, lead, url) => `${lead}${stash(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`)}`);
  text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/(^|[^\w_])_([^_\n]+)_/g, '$1<em>$2</em>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  if (options.breaks === true) text = text.replace(/\n/g, '<br>');
  return text.replace(/\u0000(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '');
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const PIPE = '\u0001';
  return trimmed.replace(/\\\|/g, PIPE).split('|').map((cell) => cell.replace(/\u0001/g, '|').trim());
}

function renderTable(lines) {
  const header = splitTableRow(lines[0]);
  const aligns = splitTableRow(lines[1]).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });
  const rows = lines.slice(2).map(splitTableRow);
  const head = header.map((cell, i) => `<th${aligns[i] ? ` style="text-align:${aligns[i]}"` : ''}>${inline(cell)}</th>`).join('');
  const body = rows.map((row) => `<tr>${header.map((_h, i) => `<td${aligns[i] ? ` style="text-align:${aligns[i]}"` : ''}>${inline(row[i] ?? '')}</td>`).join('')}</tr>`).join('');
  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderList(lines, options) {
  // Recursive list renderer using indentation
  const items = [];
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx];
    const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (!m) { idx += 1; continue; }
    items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3], children: [] });
    idx += 1;
  }
  const root = { children: [], indent: -1 };
  const stack = [root];
  for (const item of items) {
    while (stack.length > 1 && item.indent <= stack[stack.length - 1].indent) stack.pop();
    stack[stack.length - 1].children.push(item);
    stack.push(item);
  }
  const renderNodes = (nodes) => {
    let html = '';
    let i = 0;
    while (i < nodes.length) {
      const ordered = nodes[i].ordered;
      const group = [];
      while (i < nodes.length && nodes[i].ordered === ordered) { group.push(nodes[i]); i += 1; }
      html += ordered ? '<ol>' : '<ul>';
      for (const node of group) {
        let text = node.text;
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          const done = task[1].toLowerCase() === 'x';
          html += `<li class="md-task-item${done ? ' is-done' : ''}"><input type="checkbox" disabled${done ? ' checked' : ''}><span>${inline(task[2], options)}</span>${node.children.length ? renderNodes(node.children) : ''}</li>`;
        } else {
          html += `<li>${inline(text, options)}${node.children.length ? renderNodes(node.children) : ''}</li>`;
        }
      }
      html += ordered ? '</ol>' : '</ul>';
    }
    return html;
  };
  return renderNodes(root.children);
}

export function renderMarkdown(source, options = {}) {
  const { body } = parseFrontmatter(source);
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const slugCounts = new Map();
  let i = 0;
  const makeId = (text) => {
    const base = slugify(text);
    const count = slugCounts.get(base) || 0;
    slugCounts.set(base, count + 1);
    return count ? `${base}-${count + 1}` : base;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = line.match(/^\s*```+\s*([\w+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const code = [];
      i += 1;
      while (i < lines.length && !/^\s*```+\s*$/.test(lines[i])) { code.push(lines[i]); i += 1; }
      i += 1;
      out.push(`<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].replace(/\s+#+\s*$/, '');
      out.push(`<h${level} id="${escapeHtml(makeId(text))}">${inline(text, options)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i += 1; continue; }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
      out.push(`<blockquote>${renderMarkdown(quote.join('\n'), { ...options, wikiLinks: options.wikiLinks })}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const table = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { table.push(lines[i]); i += 1; }
      out.push(renderTable(table));
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const list = [];
      while (i < lines.length && (/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) || (lines[i].trim() && /^\s{2,}/.test(lines[i])))) {
        list.push(lines[i]);
        i += 1;
      }
      out.push(renderList(list, options));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim()
      && !/^\s*(#{1,6})\s+/.test(lines[i]) && !/^\s*```/.test(lines[i]) && !/^\s*>/.test(lines[i])
      && !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?/.test(lines[i + 1]))) {
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) out.push(`<p>${inline(para.join('\n'), options)}</p>`);
    else i += 1;
  }
  return out.join('\n');
}

export function extractHeadings(source) {
  const { body } = parseFrontmatter(source);
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const headings = [];
  const counts = new Map();
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (!m) continue;
    const text = markdownToPlainText(m[2]).trim();
    const base = slugify(text);
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    headings.push({ level: m[1].length, text, id: count ? `${base}-${count + 1}` : base });
  }
  return headings;
}

export function markdownToPlainText(source) {
  const { body } = parseFrontmatter(source);
  return String(body)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b || a)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '')
    .replace(/^---+$/gm, ' ')
    .replace(/[*_~`]+/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function excerptMarkdown(source, maxLength = 140) {
  const text = markdownToPlainText(source);
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
