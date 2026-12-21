// 文档 / 表格智能导入向导（UI 模块）
// 依赖 table-import.js 的解析、识别、映射与规范化引擎；不直接访问后端 API。
// 所有事件通过 data-imp-* 属性在 onMount 中委托绑定，不使用内联脚本。

import { icon } from './icons.js';
import { saveRecord, state } from './store.js';
import { badgeHTML, emptyHTML, openModal, toast } from './ui.js';
import { byOrderThenId, escapeHTML, uid } from './utils.js';
import {
  FORMAT_LABELS,
  IMPORT_FORMATS,
  IMPORT_TARGETS,
  detectFormat,
  detectTarget,
  normalizeRows,
  parseTableFile,
  parseTableText,
  suggestColumnMapping,
  toRecord,
} from './table-import.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const AUTO_MIN_CONFIDENCE = 35;
const PREVIEW_LIMIT = 10;
const ISSUE_LIMIT = 8;
const LARGE_BATCH = 30;
const FILE_ACCEPT = '.csv,.tsv,.txt,.md,.markdown,.json,.xlsx,.docx,text/csv,application/json';
const REF_COLLECTIONS = {
  'ref-vehicle': 'vehicles',
  'ref-member': 'members',
  'ref-budget': 'budgets',
  'ref-manufacturer': 'manufacturers',
};
const CANONICAL_FORMATS = ['CSV', 'TSV', 'Markdown 表格', 'JSON', 'Excel（.xlsx）', 'Word 表格（.docx）', '纯文本'];
const FORMAT_DISPLAY = {
  csv: 'CSV',
  tsv: 'TSV',
  markdown: 'Markdown 表格',
  json: 'JSON',
  xlsx: 'Excel（.xlsx）',
  docx: 'Word 表格（.docx）',
  text: '纯文本',
};

/* --------------------------------------------------------------------------
   Pure helpers (table-import 可能返回的对象都按防御式读取)
   -------------------------------------------------------------------------- */

function specFor(targetKey) {
  if (!targetKey || !IMPORT_TARGETS || typeof IMPORT_TARGETS !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(IMPORT_TARGETS, targetKey)) return null;
  const spec = IMPORT_TARGETS[targetKey];
  return spec && typeof spec === 'object' ? spec : null;
}

function specFields(spec) {
  if (!spec || !Array.isArray(spec.fields)) return [];
  return spec.fields.filter((field) => field && typeof field === 'object' && field.key);
}

function isPartsSpec(targetKey, spec) {
  if (targetKey === 'standardParts' || targetKey === 'machinedParts') return true;
  if (!spec) return false;
  return spec.collection === 'vehicleParts' || spec.partKind === 'standard' || spec.partKind === 'machined';
}

function formatLabel(format) {
  if (!format) return '未知格式';
  const map = FORMAT_LABELS && typeof FORMAT_LABELS === 'object' ? FORMAT_LABELS : null;
  const label = map && map[format] ? String(map[format]) : '';
  return label || String(format).toUpperCase();
}

function formatTags() {
  try {
    const source = IMPORT_FORMATS;
    let list = [];
    const pick = (key) => FORMAT_DISPLAY[String(key || '').toLowerCase()] || formatLabel(key);
    if (Array.isArray(source)) {
      list = source.map((item) => {
        if (typeof item === 'string') return pick(item);
        if (item && typeof item === 'object') {
          const key = item.format || item.key || item.value || item.id || '';
          const label = item.label || (key ? pick(key) : '');
          return typeof label === 'string' ? label : '';
        }
        return '';
      });
    } else if (source && typeof source === 'object') {
      list = Object.keys(source).map((key) => {
        const item = source[key];
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && item.label) return String(item.label);
        return pick(key);
      });
    }
    list = Array.from(new Set(list.map((item) => String(item || '').trim()).filter(Boolean)));
    if (list.length) return list;
  } catch (_) {
    // 使用内置清单兜底
  }
  return CANONICAL_FORMATS;
}

function confidencePct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function rowKeyOf(row, position) {
  const index = row && row.index !== undefined && row.index !== null ? row.index : '';
  return `${index}|${position}`;
}

function rowNumberLabel(row, position, offset = 0) {
  if (row && row.index !== undefined && row.index !== null && row.index !== '') {
    const n = Number(row.index);
    if (Number.isFinite(n)) return n + offset;
    return row.index;
  }
  return position + 1;
}

function headerLabel(header, index) {
  const text = header === null || header === undefined ? '' : String(header).trim();
  return text || `未命名列 ${index + 1}`;
}

function columnSample(rows, columnIndex) {
  if (!Array.isArray(rows)) return '';
  for (let i = 0; i < rows.length && i < 40; i += 1) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;
    const cell = row[columnIndex];
    const text = cell === null || cell === undefined ? '' : String(cell).trim();
    if (text) return text.length > 42 ? `${text.slice(0, 42)}…` : text;
  }
  return '';
}

function normalizeResult(raw) {
  const rows = (Array.isArray(raw && raw.rows) ? raw.rows : []).map((row, position) => {
    const values = row && row.values && typeof row.values === 'object' ? row.values : {};
    const issues = Array.isArray(row && row.issues)
      ? row.issues.filter(Boolean).map((issue) => ({
        field: issue && issue.field ? String(issue.field) : '',
        message: issue && issue.message !== undefined ? String(issue.message) : String(issue),
        severity: issue && issue.severity === 'warning' ? 'warning' : 'error',
      }))
      : [];
    const valid = row && row.valid !== undefined ? Boolean(row.valid) : issues.length === 0;
    const index = row && row.index !== undefined && row.index !== null ? row.index : position + 1;
    return { index, values, issues, valid };
  });
  const errors = Array.isArray(raw && raw.errors)
    ? raw.errors.filter(Boolean).map((error) => ({
      row: error && error.row !== undefined ? error.row : null,
      field: error && error.field ? String(error.field) : '',
      message: error && error.message !== undefined ? String(error.message) : String(error),
      severity: 'error',
    }))
    : [];
  const warnings = Array.isArray(raw && raw.warnings)
    ? raw.warnings.map((item) => String(item)).filter(Boolean)
    : [];
  const stats = raw && raw.stats && typeof raw.stats === 'object' ? raw.stats : null;
  return { rows, errors, warnings, stats };
}

/* --------------------------------------------------------------------------
   openImportWizard
   -------------------------------------------------------------------------- */

/**
 * 打开文档 / 表格智能导入向导。
 * @param {object} [options]
 * @param {string} [options.target] 预设导入目标 key（IMPORT_TARGETS），仍可在向导内更改
 * @param {string} [options.title] 弹窗标题
 * @param {string} [options.vehicleId] 预设归属车辆（standardParts / machinedParts）
 * @param {(result: { target: string, collection: string, imported: number, skipped: number, errors: Array<{row: number|string|null, field?: string, message: string}> }) => void} [options.onImported]
 */
export function openImportWizard(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const presetKey = typeof opts.target === 'string' && specFor(opts.target) ? opts.target : '';
  const presetSpec = specFor(presetKey);
  const initialVehicleId = opts.vehicleId === undefined || opts.vehicleId === null ? '' : String(opts.vehicleId);

  const wm = {
    target: presetKey,
    targetTouched: Boolean(presetSpec),
    vehicleId: initialVehicleId,
    mode: 'file',
    pasteText: '',
    fileName: '',
    parsed: null,
    tableIndex: 0,
    mapping: [],
    detection: null,
    normalized: null,
    previewError: '',
    parseError: '',
    parsing: false,
    importing: false,
    importedTotal: 0,
    doneRows: new Set(),
    failures: [],
    parseSeq: 0,
    rowOffset: 0,
  };

  let modal = null;
  let escHandler = null;
  let backdropEl = null;
  let backdropHandler = null;

  /* ---------------------------- 基础访问器 ---------------------------- */

  const getSpec = (key = wm.target) => specFor(key);

  function activeTable() {
    if (!wm.parsed || !Array.isArray(wm.parsed.tables)) return null;
    const tables = wm.parsed.tables;
    if (!tables.length) return null;
    const index = wm.tableIndex >= 0 && wm.tableIndex < tables.length ? wm.tableIndex : 0;
    return tables[index] || null;
  }

  function contextData() {
    const data = state && state.data && typeof state.data === 'object' ? state.data : {};
    return {
      vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
      members: Array.isArray(data.members) ? data.members : [],
      budgets: Array.isArray(data.budgets) ? data.budgets : [],
      manufacturers: Array.isArray(data.manufacturers) ? data.manufacturers : [],
    };
  }

  function sortedVehicles() {
    const list = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
    return list.filter((item) => item && typeof item === 'object').sort(byOrderThenId);
  }

  function resetImportProgress() {
    wm.importedTotal = 0;
    wm.doneRows = new Set();
    wm.failures = [];
  }

  function focusSelector(selector) {
    if (!modal || !modal.isConnected) return;
    const el = modal.querySelector(selector);
    if (el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function placeholderHTML(text) {
    return `<div class="imp-placeholder">${icon('info', 15)}<span>${escapeHTML(text)}</span></div>`;
  }

  function stepHeadHTML(no, title, iconName) {
    return `<div class="imp-section-head"><span class="imp-step-no" aria-hidden="true">${no}</span><h3 class="imp-step-title">${icon(iconName, 14)}${escapeHTML(title)}</h3></div>`;
  }

  function warningsHTML(list, title = '提示') {
    if (!Array.isArray(list) || !list.length) return '';
    const shown = list.slice(0, 5);
    const more = list.length - shown.length;
    return `<div class="notice warning imp-warnings">${icon('alert', 15)}<div><strong>${escapeHTML(title)}</strong><ul class="imp-list">${shown.map((item) => `<li>${escapeHTML(item)}</li>`).join('')}</ul>${more > 0 ? `<div class="imp-hint">另有 ${more} 条提示未显示</div>` : ''}</div></div>`;
  }

  /* ----------------------------  Wizard 骨架  ---------------------------- */

  function wizardHTML() {
    const tags = formatTags().map((tag) => `<span class="imp-format-tag">${escapeHTML(tag)}</span>`).join('');
    return `
      <div class="imp-wizard" data-imp-wizard>
        <section class="imp-section">
          ${stepHeadHTML(1, '选择文件或粘贴文本', 'upload')}
          <div class="imp-mode-row">
            <div class="segmented imp-mode-seg" role="group" aria-label="选择导入来源">
              <button type="button" class="seg-btn active" data-imp-mode="file" aria-pressed="true">${icon('file', 13)}文件上传</button>
              <button type="button" class="seg-btn" data-imp-mode="paste" aria-pressed="false">${icon('edit', 13)}粘贴文本</button>
            </div>
            <span class="imp-hint">自动识别格式、工作表与表头字段</span>
          </div>
          <div data-imp-pane="file">
            <div class="imp-drop" data-imp-drop role="button" tabindex="0" autofocus aria-label="选择要导入的文件，或将文件拖拽到此处（单个文件不超过 10 MB）">
              <span class="imp-drop-icon">${icon('upload', 18)}</span>
              <span class="imp-drop-title">拖拽文件到此处，或点击选择文件</span>
              <span class="imp-drop-sub">单个文件不超过 10 MB</span>
              <span class="imp-format-list" aria-hidden="true">${tags}</span>
            </div>
            <input type="file" class="imp-file-input" data-imp-file accept="${FILE_ACCEPT}" tabindex="-1" aria-hidden="true">
          </div>
          <div class="imp-paste" data-imp-pane="paste" hidden>
            <label class="field-label" for="imp-paste-input">粘贴 CSV / Markdown 表格 / JSON 等文本<span class="hint">首行通常作为表头</span></label>
            <textarea class="textarea" id="imp-paste-input" data-imp-paste rows="6" spellcheck="false" placeholder="例如：&#10;任务名称,组别,状态,截止日期&#10;英雄底盘装配,机械,进行中,2026-12-01&#10;&#10;也支持 Markdown 表格或 JSON 数组。"></textarea>
            <div class="imp-paste-actions">
              <span class="imp-hint">文本仅在浏览器本地解析，不会上传到外部服务。</span>
              <button type="button" class="btn accent-soft" data-imp-parse><span class="imp-btn-ico">${icon('layers', 15)}</span><span data-imp-parse-label>解析文本</span></button>
            </div>
          </div>
        </section>
        <section class="imp-section">
          ${stepHeadHTML(2, '解析与预览', 'layers')}
          <div data-imp-parse-result></div>
        </section>
        <section class="imp-section">
          ${stepHeadHTML(3, '选择导入目标', 'target')}
          <div data-imp-target></div>
        </section>
        <section class="imp-section">
          ${stepHeadHTML(4, '列映射', 'sliders')}
          <div data-imp-mapping></div>
        </section>
        <section class="imp-section">
          ${stepHeadHTML(5, '规范化预览与校验', 'checkCircle')}
          <div data-imp-preview></div>
        </section>
      </div>`;
  }

  /* ---------------------------- 解析与渲染  ---------------------------- */

  function applySuggestedMapping() {
    const table = activeTable();
    const headers = table && Array.isArray(table.headers) ? table.headers : [];
    const spec = getSpec();
    const fieldKeys = new Set(specFields(spec).map((field) => field.key));
    let suggested = [];
    if (spec && headers.length) {
      try {
        const result = suggestColumnMapping(wm.target, headers);
        if (Array.isArray(result)) suggested = result;
      } catch (_) {
        suggested = [];
      }
    }
    const seen = new Set();
    wm.mapping = headers.map((_, index) => {
      const key = index < suggested.length && typeof suggested[index] === 'string' ? suggested[index] : '';
      if (!key || !fieldKeys.has(key) || seen.has(key)) return '';
      seen.add(key);
      return key;
    });
  }

  function pickDefaultTable(tables) {
    if (!Array.isArray(tables) || !tables.length) return 0;
    const withRows = tables.findIndex((table) => table.headers.length && Array.isArray(table.rows) && table.rows.length);
    if (withRows >= 0) return withRows;
    const rowsOnly = tables.findIndex((table) => Array.isArray(table.rows) && table.rows.length);
    if (rowsOnly >= 0) return rowsOnly;
    const headersOnly = tables.findIndex((table) => table.headers.length);
    return headersOnly >= 0 ? headersOnly : 0;
  }

  function recomputeNormalized() {
    wm.normalized = null;
    wm.previewError = '';
    wm.rowOffset = 0;
    const table = activeTable();
    const spec = getSpec();
    if (!wm.parsed || !table || !spec) return;
    const headers = Array.isArray(table.headers) ? table.headers : [];
    if (!headers.length) return;
    if (!wm.mapping.some(Boolean)) return;
    try {
      const raw = normalizeRows(wm.target, Array.isArray(table.rows) ? table.rows : [], wm.mapping.slice(), contextData());
      wm.normalized = normalizeResult(raw);
      // 兼容引擎返回 0-based 或 1-based 行号：若存在第 0 行则统一显示为从 1 开始
      wm.rowOffset = wm.normalized.rows.some((row) => Number(row.index) === 0) ? 1 : 0;
    } catch (error) {
      wm.normalized = null;
      wm.previewError = error && error.message ? String(error.message) : '无法规范化所选表格数据';
    }
  }

  function applyParsed(raw, meta = {}) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const rawTables = Array.isArray(source.tables) ? source.tables.filter((table) => table && typeof table === 'object') : [];
    const tables = rawTables.map((table, index) => {
      const headers = Array.isArray(table.headers)
        ? table.headers.map((header) => (header === null || header === undefined ? '' : String(header)))
        : [];
      const rows = Array.isArray(table.rows) ? table.rows : [];
      const listed = Number(table.rowCount);
      return {
        name: typeof table.name === 'string' && table.name.trim() ? table.name.trim() : `表格 ${index + 1}`,
        headers,
        rows,
        rowCount: Number.isFinite(listed) ? listed : rows.length,
      };
    });
    const paragraphs = Array.isArray(source.paragraphs)
      ? source.paragraphs.map((p) => (p === null || p === undefined ? '' : String(p))).filter((p) => p.trim())
      : [];
    const warnings = Array.isArray(source.warnings)
      ? source.warnings.map((w) => String(w)).filter(Boolean)
      : [];
    wm.parsed = {
      format: source.format || meta.format || '',
      fileName: source.fileName || meta.fileName || wm.fileName || '',
      tables,
      paragraphs,
      text: typeof source.text === 'string' ? source.text : '',
      warnings,
    };
    wm.fileName = wm.parsed.fileName || wm.fileName || '';
    wm.tableIndex = pickDefaultTable(tables);
    wm.previewError = '';
    resetImportProgress();
    wm.detection = null;
    if (tables.length || paragraphs.length || wm.parsed.text) {
      try {
        const detected = detectTarget(wm.parsed);
        wm.detection = detected && typeof detected === 'object' ? detected : null;
      } catch (_) {
        wm.detection = null;
      }
    }
    if (!wm.targetTouched) {
      const det = wm.detection;
      const autoOk = det
        && det.target
        && getSpec(det.target)
        && confidencePct(det.confidence) >= AUTO_MIN_CONFIDENCE;
      wm.target = autoOk ? det.target : '';
    }
    applySuggestedMapping();
    renderAll();
  }

  async function runParse(factory, meta = {}) {
    if (!modal || !modal.isConnected) return;
    const seq = wm.parseSeq + 1;
    wm.parseSeq = seq;
    wm.parsing = true;
    wm.parseError = '';
    wm.parsed = null;
    wm.detection = null;
    wm.mapping = [];
    wm.normalized = null;
    wm.previewError = '';
    wm.tableIndex = 0;
    wm.fileName = meta.fileName || '';
    if (!wm.targetTouched) wm.target = '';
    resetImportProgress();
    renderAll();
    try {
      const parsed = await factory();
      if (seq !== wm.parseSeq) return;
      wm.parsing = false;
      applyParsed(parsed, meta);
    } catch (error) {
      if (seq !== wm.parseSeq) return;
      wm.parsing = false;
      wm.parseError = error && error.message ? String(error.message) : '解析失败，请检查文件内容或改用粘贴文本';
      wm.parsed = null;
      wm.detection = null;
      wm.mapping = [];
      wm.normalized = null;
      resetImportProgress();
      renderAll();
      toast(wm.parseError, 'error');
    }
  }

  async function parseFile(file) {
    if (wm.importing) {
      toast('正在导入中，请稍候…', 'info');
      return;
    }
    if (wm.parsing) {
      toast('正在解析中，请稍候…', 'info');
      return;
    }
    if (!file) return;
    const fileName = file.name || '未命名文件';
    const size = Number(file.size) || 0;
    if (size > MAX_FILE_BYTES) {
      toast(`文件「${fileName}」超过 10 MB 上限，请拆分或精简后再导入`, 'warning');
      return;
    }
    if (size === 0) {
      toast('文件为空，请选择包含数据的文件', 'warning');
      return;
    }
    let bytes = null;
    try {
      const buffer = await file.arrayBuffer();
      bytes = new Uint8Array(buffer);
    } catch (_) {
      toast('读取文件失败，请重试或检查文件是否被占用', 'error');
      return;
    }
    if (!bytes || !bytes.length) {
      toast('文件为空，请选择包含数据的文件', 'warning');
      return;
    }
    if (!modal || !modal.isConnected) return;
    let fallbackFormat = '';
    try { fallbackFormat = detectFormat(fileName, bytes) || ''; } catch (_) { fallbackFormat = ''; }
    await runParse(() => parseTableFile(fileName, bytes), { fileName, format: fallbackFormat });
  }

  async function parsePaste() {
    if (!modal || !modal.isConnected) return;
    if (wm.importing) {
      toast('正在导入中，请稍候…', 'info');
      return;
    }
    if (wm.parsing) {
      toast('正在解析中，请稍候…', 'info');
      return;
    }
    const area = modal.querySelector('[data-imp-paste]');
    const text = area && typeof area.value === 'string' ? area.value : wm.pasteText;
    wm.pasteText = text || '';
    if (!String(text || '').trim()) {
      toast('请先粘贴需要导入的文本', 'warning');
      if (area) {
        try { area.focus({ preventScroll: true }); } catch (_) {}
      }
      return;
    }
    let fallbackFormat = '';
    try { fallbackFormat = detectFormat('', text) || ''; } catch (_) { fallbackFormat = ''; }
    await runParse(() => parseTableText(text), { fileName: '粘贴文本', format: fallbackFormat });
  }

  /* ---------------------------- 区域渲染  ---------------------------- */

  function renderParse() {
    if (!modal || !modal.isConnected) return;
    const host = modal.querySelector('[data-imp-parse-result]');
    if (!host) return;

    if (wm.parsing) {
      host.innerHTML = `<div class="imp-loading" role="status">${icon('refresh', 16, 'imp-spin')}<span>正在解析文件，请稍候…</span></div>`;
      return;
    }
    if (wm.parseError) {
      host.innerHTML = `<div class="notice danger" role="alert">${icon('alert', 16)}<div><strong>解析失败</strong>：${escapeHTML(wm.parseError)}<div class="imp-hint imp-mt-4">请检查文件是否损坏或格式是否受支持，也可以切换到「粘贴文本」导入。</div></div></div>`;
      return;
    }
    if (!wm.parsed) {
      host.innerHTML = placeholderHTML('选择文件或粘贴文本后，这里会显示识别到的格式、工作表 / 表格与文档提示。');
      return;
    }

    const parsed = wm.parsed;
    const tables = parsed.tables;
    const table = activeTable();
    const segments = [];

    const metaItems = [badgeHTML(formatLabel(parsed.format), 'accent', 'file')];
    if (wm.fileName) {
      metaItems.push(`<span class="imp-file-chip" title="${escapeHTML(wm.fileName)}">${icon('file', 12)}<span>${escapeHTML(wm.fileName)}</span></span>`);
    }
    if (tables.length) metaItems.push(badgeHTML(`${tables.length} 张表格`, 'neutral', 'layers'));
    if (table) {
      const rowTotal = Array.isArray(table.rows) ? table.rows.length : 0;
      metaItems.push(badgeHTML(`${rowTotal} 行数据`, 'neutral', 'list'));
      metaItems.push(badgeHTML(`${table.headers.length} 列`, 'neutral', 'sliders'));
    } else if (parsed.paragraphs.length) {
      metaItems.push(badgeHTML(`${parsed.paragraphs.length} 个段落`, 'neutral', 'file'));
    }
    segments.push(`<div class="imp-parse-meta">${metaItems.join('')}</div>`);

    if (parsed.warnings.length) segments.push(warningsHTML(parsed.warnings, '解析提示'));

    if (!tables.length) {
      const full = parsed.paragraphs.length ? parsed.paragraphs.join('\n\n') : '';
      if (full.trim()) {
        const limit = 2400;
        const shown = full.length > limit ? `${full.slice(0, limit)}…` : full;
        segments.push(`<div class="notice warning">${icon('alert', 16)}<div><strong>未识别到表格</strong>：文档只解析到段落文本，可改为 <button type="button" class="link-btn" data-imp-mode="paste">粘贴带分隔符的文本</button>（如 CSV / 制表符分隔），或更换包含表格的文件。</div></div>`);
        segments.push(`<div class="imp-doc-preview" tabindex="0" aria-label="文档段落文本预览">${escapeHTML(shown)}</div>`);
        if (full.length > limit) {
          segments.push(`<div class="imp-doc-note">仅显示前 ${limit} 个字符，共 ${full.length} 个字符。</div>`);
        }
      } else {
        segments.push(emptyHTML({ iconName: 'inbox', title: '未解析到可导入的内容', text: '没有识别到表格或段落文本。请检查文件内容，或切换到粘贴文本导入。' }));
      }
    } else {
      if (tables.length > 1) {
        const options = tables.map((item, index) => {
          const count = Array.isArray(item.rows) ? item.rows.length : (Number(item.rowCount) || 0);
          const label = `${item.name || `表格 ${index + 1}`}（${count} 行）`;
          return `<option value="${index}" ${index === wm.tableIndex ? 'selected' : ''}>${escapeHTML(label)}</option>`;
        }).join('');
        segments.push(`<div class="imp-table-pick"><label class="field-label imp-inline-label" for="imp-table-select">${icon('layers', 13)}工作表 / 表格</label><select class="select" id="imp-table-select" data-imp-table-select>${options}</select><span class="imp-hint">识别到 ${tables.length} 张表，请选择要导入的一张</span></div>`);
      } else if (table) {
        const rowTotal = Array.isArray(table.rows) ? table.rows.length : 0;
        segments.push(`<div class="imp-table-single">${icon('layers', 13)}<span>表格：<strong>${escapeHTML(table.name || '表格 1')}</strong> · ${rowTotal} 行 × ${table.headers.length} 列</span></div>`);
      }
      if (table && table.headers.length && (!Array.isArray(table.rows) || !table.rows.length)) {
        segments.push(`<div class="notice warning">${icon('alert', 16)}<div><strong>表格没有数据行</strong>：只识别到表头，请检查文件内容。</div></div>`);
      }
      if (table && !table.headers.length) {
        segments.push(`<div class="notice warning">${icon('alert', 16)}<div><strong>未识别到列标题</strong>：无法建立列映射，请为表格补充表头后重试。</div></div>`);
      }
    }
    host.innerHTML = segments.join('');
  }

  function renderTargetArea() {
    if (!modal || !modal.isConnected) return;
    const host = modal.querySelector('[data-imp-target]');
    if (!host) return;
    const targetKeys = IMPORT_TARGETS && typeof IMPORT_TARGETS === 'object' ? Object.keys(IMPORT_TARGETS) : [];
    if (!targetKeys.length) {
      host.innerHTML = `<div class="notice danger" role="alert">${icon('alert', 16)}<div>导入目标配置不可用，无法继续。</div></div>`;
      return;
    }
    const spec = getSpec();
    const options = targetKeys.map((key) => {
      const item = specFor(key) || {};
      const label = item.label || key;
      return `<option value="${escapeHTML(key)}" ${key === wm.target ? 'selected' : ''}>${escapeHTML(label)}</option>`;
    }).join('');
    const targetField = `<div class="field"><label class="field-label" for="imp-target-select"><span>导入目标<span class="req">*</span></span><span class="hint">${wm.parsed ? '已尝试自动识别，可手动调整' : '解析文件后会自动识别'}</span></label><select class="select" id="imp-target-select" data-imp-target-select><option value="">请选择导入目标…</option>${options}</select></div>`;

    const partsTarget = Boolean(spec) && isPartsSpec(wm.target, spec);
    let vehicleField = '';
    if (partsTarget) {
      const vehicles = sortedVehicles();
      if (wm.vehicleId && !vehicles.some((vehicle) => String(vehicle.id) === String(wm.vehicleId))) {
        wm.vehicleId = '';
      }
      const kindLabel = wm.target === 'machinedParts' || spec.partKind === 'machined' ? '加工件' : '标准件';
      const vehicleOptions = vehicles.map((vehicle) => {
        const label = `${vehicle.name || '未命名车辆'}${vehicle.code ? ` #${vehicle.code}` : ''}`;
        return `<option value="${escapeHTML(vehicle.id)}" ${String(vehicle.id) === String(wm.vehicleId) ? 'selected' : ''}>${escapeHTML(label)}</option>`;
      }).join('');
      vehicleField = `<div class="field"><label class="field-label" for="imp-vehicle-select"><span>归属车辆<span class="req">*</span></span><span class="hint">导入的${kindLabel}将追加到该车辆</span></label><select class="select" id="imp-vehicle-select" data-imp-vehicle><option value="">请选择归属车辆…</option>${vehicleOptions}</select>${vehicles.length ? '' : `<div class="imp-inline-warn">${icon('alert', 13)}<span>当前没有车辆记录，无法导入${kindLabel}，请先创建车辆。</span></div>`}</div>`;
    }

    let detectHTML = '';
    const det = wm.detection;
    if (wm.parsed && det && typeof det === 'object') {
      const detectedKey = det.target && getSpec(det.target) ? det.target : '';
      const detectedSpec = detectedKey ? getSpec(detectedKey) : null;
      const detectedLabel = detectedSpec ? (detectedSpec.label || detectedKey) : '';
      const pct = confidencePct(det.confidence);
      const candidates = Array.isArray(det.candidates)
        ? det.candidates
          .filter((candidate) => candidate && getSpec(candidate.target))
          .slice(0, 4)
          .map((candidate) => {
            const item = getSpec(candidate.target);
            return item ? (item.label || candidate.target) : candidate.target;
          })
        : [];
      const candHTML = candidates.length ? `<div class="imp-detect-cand">候选：${escapeHTML(candidates.join('、'))}</div>` : '';
      const reasonText = det.reason ? ` · ${escapeHTML(String(det.reason))}` : '';
      const useDetectedBtn = detectedKey
        ? `<button type="button" class="link-btn" data-imp-use-detected="${escapeHTML(detectedKey)}">${icon('refresh', 12)}采用「${escapeHTML(detectedLabel)}」</button>`
        : '';
      if (spec && detectedKey && detectedKey === wm.target) {
        detectHTML = `<div class="notice accent imp-detect">${icon('sparkles', 15)}<div><strong>自动识别为「${escapeHTML(spec.label || wm.target)}」</strong><span class="imp-detect-meta"> 置信度 ${pct}%${reasonText}</span>${candHTML}</div></div>`;
      } else if (spec && detectedKey && detectedKey !== wm.target) {
        detectHTML = `<div class="notice imp-detect">${icon('info', 15)}<div>当前目标为「${escapeHTML(spec.label || wm.target)}」；内容自动识别更像「${escapeHTML(detectedLabel)}」（${pct}%${reasonText}）${candHTML}<div class="imp-detect-action">${useDetectedBtn}</div></div></div>`;
      } else if (!spec && detectedKey) {
        detectHTML = `<div class="notice warning imp-detect">${icon('alert', 15)}<div>未能自动确定导入目标，最可能为「${escapeHTML(detectedLabel)}」（${pct}%${reasonText}）。请在上方手动选择。${candHTML}<div class="imp-detect-action">${useDetectedBtn}</div></div></div>`;
      } else if (!spec) {
        detectHTML = `<div class="notice warning imp-detect">${icon('alert', 15)}<div>未能自动识别导入目标，请在上方手动选择。${candHTML}</div></div>`;
      }
    } else if (!spec && wm.parsed) {
      detectHTML = `<div class="imp-hint">${icon('info', 12)} 请选择导入目标，向导会自动推荐列映射。</div>`;
    }

    host.innerHTML = `<div class="imp-target-grid">${targetField}${vehicleField}</div>${detectHTML}`;
  }

  function fieldLabel(spec, key) {
    if (!key) return '';
    const field = specFields(spec).find((item) => item.key === key);
    return field ? (field.label || field.key) : String(key);
  }

  function updateMappingMeta() {
    if (!modal || !modal.isConnected) return;
    const host = modal.querySelector('[data-imp-mapping]');
    if (!host) return;
    const spec = getSpec();
    const fields = specFields(spec);
    const validKeys = new Set(fields.map((field) => field.key));
    const mappedKeys = new Set((wm.mapping || []).filter((key) => key && validKeys.has(key)));
    const countEl = host.querySelector('[data-imp-map-count]');
    if (countEl) countEl.textContent = fields.length ? `已映射 ${mappedKeys.size} / ${fields.length} 个字段` : '';
    const requiredEl = host.querySelector('[data-imp-map-required]');
    if (requiredEl) {
      const missing = fields.filter((field) => field.required && !mappedKeys.has(field.key));
      requiredEl.innerHTML = missing.length
        ? `<div class="notice warning imp-map-required">${icon('alert', 15)}<div>以下必填字段尚未映射：<strong>${escapeHTML(missing.map((field) => field.label || field.key).join('、'))}</strong>。未映射时对应行会被视为无效并跳过。</div></div>`
        : '';
    }
    host.querySelectorAll('select[data-imp-map-index]').forEach((select) => {
      const index = Number(select.dataset.impMapIndex);
      select.classList.toggle('is-mapped', Boolean(wm.mapping[index]));
    });
  }

  function renderMapping() {
    if (!modal || !modal.isConnected) return;
    const host = modal.querySelector('[data-imp-mapping]');
    if (!host) return;
    const table = activeTable();
    const spec = getSpec();
    const headers = table && Array.isArray(table.headers) ? table.headers : [];
    if (!wm.parsed) {
      host.innerHTML = placeholderHTML('解析文件后可在此调整原始列到目标字段的映射。');
      return;
    }
    if (!table) {
      host.innerHTML = placeholderHTML('未识别到表格，无法进行列映射。');
      return;
    }
    if (!spec) {
      host.innerHTML = placeholderHTML('请先在上方选择导入目标，向导会自动推荐列映射。');
      return;
    }
    if (!headers.length) {
      host.innerHTML = placeholderHTML('当前表格没有列标题，无法建立列映射。');
      return;
    }
    const fields = specFields(spec);
    const dataRows = Array.isArray(table.rows) ? table.rows : [];
    const mapRows = headers.map((header, index) => {
      const name = headerLabel(header, index);
      const sample = columnSample(dataRows, index);
      const current = wm.mapping[index] || '';
      const options = ['<option value="">建议忽略</option>'].concat(fields.map((field) => {
        const label = `${field.label || field.key}${field.required ? ' *' : ''}`;
        return `<option value="${escapeHTML(field.key)}" ${field.key === current ? 'selected' : ''}>${escapeHTML(label)}</option>`;
      })).join('');
      return `<tr>
        <td><div class="imp-col-name"><span class="imp-col-idx">${index + 1}</span><span class="imp-source-name">${escapeHTML(name)}</span></div></td>
        <td class="imp-sample-cell"><div class="imp-sample${sample ? '' : ' imp-dim'}" title="${escapeHTML(sample)}">${escapeHTML(sample || '（空）')}</div></td>
        <td><select class="select imp-map-select${current ? ' is-mapped' : ''}" data-imp-map-index="${index}" aria-label="${escapeHTML(`原始列「${name}」映射到目标字段`)}">${options}</select></td>
      </tr>`;
    }).join('');
    host.innerHTML = `
      <div class="imp-map-head">
        <span class="imp-hint">为每个原始列选择目标字段；每个目标字段只能映射一次，重复选择会自动替换。</span>
        <span class="imp-map-count" data-imp-map-count></span>
      </div>
      <div data-imp-map-required></div>
      <div class="table-wrap imp-scroll">
        <table class="table compact imp-table imp-map-table">
          <thead><tr><th scope="col">原始列</th><th scope="col">示例值</th><th scope="col">映射到目标字段</th></tr></thead>
          <tbody>${mapRows}</tbody>
        </table>
      </div>
      <div class="imp-hint">未选中的列将被忽略；无效行默认跳过，不影响其他有效行导入。</div>`;
    updateMappingMeta();
  }

  function resolveRefName(type, id) {
    const collection = REF_COLLECTIONS[type];
    if (!collection) return '';
    const list = state.data && Array.isArray(state.data[collection]) ? state.data[collection] : [];
    const item = list.find((entry) => entry && String(entry.id) === String(id));
    if (!item) return '';
    return String(item.name || item.title || item.id || '');
  }

  function displayValue(field, raw) {
    if (raw === null || raw === undefined) return '—';
    if (typeof raw === 'boolean') return raw ? '是' : '否';
    if (Array.isArray(raw)) {
      if (!raw.length) return '—';
      return raw.map((item) => (item && typeof item === 'object' ? JSON.stringify(item) : String(item))).join('、');
    }
    if (typeof raw === 'object') {
      try { return JSON.stringify(raw); } catch (_) { return String(raw); }
    }
    const text = String(raw);
    if (!text.trim()) return '—';
    const type = field && field.type ? field.type : '';
    if (REF_COLLECTIONS[type]) {
      const resolved = resolveRefName(type, text);
      return resolved || text;
    }
    return text;
  }

  function previewFields(spec) {
    const fields = specFields(spec);
    const mapped = new Set((wm.mapping || []).filter(Boolean));
    const list = fields.filter((field) => mapped.has(field.key) || field.required);
    if (list.length) return list;
    return (wm.mapping || []).filter(Boolean).map((key) => ({ key, label: fieldLabel(spec, key), type: 'text' }));
  }

  function collectIssues(norm, spec, offset = 0) {
    const out = [];
    const seen = new Set();
    const push = (rowNo, field, message, severity = 'error') => {
      const msg = message === null || message === undefined ? '' : String(message).trim();
      if (!msg) return;
      const row = rowNo === null || rowNo === undefined || rowNo === '' ? '' : String(rowNo);
      const fieldKey = field ? String(field) : '';
      const level = severity === 'warning' ? 'warning' : 'error';
      const key = `${row}|${fieldKey}|${level}|${msg}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ row, field: fieldKey, message: msg, label: fieldLabel(spec, fieldKey), severity: level });
    };
    norm.rows.forEach((row, position) => {
      const rowNo = rowNumberLabel(row, position, offset);
      for (const issue of row.issues || []) push(rowNo, issue.field, issue.message, issue.severity);
    });
    for (const error of norm.errors || []) {
      let rowNo = error.row;
      if (rowNo !== null && rowNo !== undefined && rowNo !== '' && Number.isFinite(Number(rowNo))) {
        rowNo = Number(rowNo) + offset;
      }
      push(rowNo, error.field, error.message, 'error');
    }
    return out.sort((a, b) => (a.severity === b.severity ? 0 : (a.severity === 'warning' ? 1 : -1)));
  }

  function issueHTML(issue) {
    const headBits = [];
    if (issue.row !== '') headBits.push(`第 ${escapeHTML(issue.row)} 行`);
    if (issue.label) headBits.push(escapeHTML(issue.label));
    const head = headBits.join(' · ');
    return head ? `<b>${head}</b>：${escapeHTML(issue.message)}` : escapeHTML(issue.message);
  }

  function failuresHTML() {
    if (!wm.failures.length) return '';
    const shown = wm.failures.slice(0, ISSUE_LIMIT);
    const more = wm.failures.length - shown.length;
    const importedNote = wm.importedTotal > 0 ? `，已成功 ${wm.importedTotal} 条` : '';
    return `<div class="notice danger imp-failures" role="alert">${icon('alert', 16)}<div><strong>${wm.failures.length} 条记录保存失败${escapeHTML(importedNote)}</strong><ul class="imp-list imp-fail-list">${shown.map((failure) => `<li>${failure.row !== null && failure.row !== undefined && failure.row !== '' ? `第 ${escapeHTML(failure.row)} 行：` : ''}${escapeHTML(failure.message)}</li>`).join('')}</ul>${more > 0 ? `<div class="imp-hint">另有 ${more} 条失败未显示</div>` : ''}<div class="imp-hint">已成功保存的记录不会重复写入；可处理后点击下方按钮重试剩余记录。</div></div></div>`;
  }

  function renderPreview() {
    if (!modal || !modal.isConnected) return;
    const host = modal.querySelector('[data-imp-preview]');
    if (!host) return;
    const table = activeTable();
    const spec = getSpec();
    if (!wm.parsed) {
      host.innerHTML = placeholderHTML('解析文件并设置列映射后，这里会展示规范化后的预览与校验结果。');
      return;
    }
    if (!table) {
      host.innerHTML = placeholderHTML('未识别到可导入的表格，暂无可预览的数据。');
      return;
    }
    if (!spec) {
      host.innerHTML = placeholderHTML('请选择导入目标后查看规范化预览。');
      return;
    }
    if (!(wm.mapping || []).some(Boolean)) {
      host.innerHTML = placeholderHTML('请至少为一个原始列选择目标字段。');
      return;
    }
    if (wm.previewError) {
      host.innerHTML = `<div class="notice danger" role="alert">${icon('alert', 16)}<div><strong>规范化预览失败</strong>：${escapeHTML(wm.previewError)}</div></div>`;
      return;
    }
    const norm = wm.normalized;
    if (!norm) {
      host.innerHTML = placeholderHTML('暂无可预览的数据。');
      return;
    }

    const segments = [];
    if (wm.failures.length) segments.push(failuresHTML());

    const partsTarget = isPartsSpec(wm.target, spec);
    const vehicles = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
    const vehicleOk = !partsTarget || Boolean(wm.vehicleId && vehicles.some((vehicle) => vehicle && String(vehicle.id) === String(wm.vehicleId)));
    if (partsTarget && !vehicleOk) {
      segments.push(`<div class="notice warning">${icon('alert', 16)}<div>尚未选择有效的归属车辆，请在第 3 步选择后再导入。</div></div>`);
    }

    const rows = norm.rows;
    let doneCount = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    rows.forEach((row, position) => {
      if (row.valid) {
        if (wm.doneRows.has(rowKeyOf(row, position))) doneCount += 1;
        else pendingCount += 1;
      } else {
        skippedCount += 1;
      }
    });

    const stats = [
      `<div class="imp-stat accent"><div class="imp-stat-label">${icon('checkCircle', 12)}可导入</div><div class="imp-stat-value">${pendingCount}<span class="imp-stat-unit">条</span></div></div>`,
      `<div class="imp-stat${skippedCount ? ' bad' : ''}"><div class="imp-stat-label">${icon('alert', 12)}需修正 / 跳过</div><div class="imp-stat-value">${skippedCount}<span class="imp-stat-unit">条</span></div></div>`,
      `<div class="imp-stat"><div class="imp-stat-label">${icon('list', 12)}总行数</div><div class="imp-stat-value">${rows.length}<span class="imp-stat-unit">条</span></div></div>`,
    ];
    if (doneCount > 0) {
      stats.push(`<div class="imp-stat ok"><div class="imp-stat-label">${icon('check', 12)}已导入</div><div class="imp-stat-value">${doneCount}<span class="imp-stat-unit">条</span></div></div>`);
    }
    segments.push(`<div class="imp-stats">${stats.join('')}</div>`);

    if (!rows.length) {
      segments.push(`<div class="notice warning">${icon('alert', 16)}<div><strong>表格中没有数据行</strong>，无法导入。</div></div>`);
    } else if (pendingCount + doneCount === 0) {
      segments.push(`<div class="notice warning">${icon('alert', 16)}<div><strong>没有可导入的有效行</strong>：请检查列映射与数据格式，或修正源文件后重新选择。</div></div>`);
    } else if (pendingCount === 0) {
      segments.push(`<div class="notice accent">${icon('checkCircle', 16)}<div>有效数据已全部保存完成。</div></div>`);
    }

    if (norm.warnings.length) segments.push(warningsHTML(norm.warnings, '校验提示'));

    const issues = collectIssues(norm, spec, wm.rowOffset || 0);
    if (issues.length) {
      const shown = issues.slice(0, ISSUE_LIMIT);
      const more = issues.length - shown.length;
      segments.push(`<div class="imp-issues-block">
        <div class="imp-block-title">${icon('alert', 13)}问题列表<span class="imp-count-pill">${issues.length}</span></div>
        <ul class="imp-issues">${shown.map((issue) => `<li class="imp-issue${issue.severity === 'warning' ? ' warning' : ''}">${icon(issue.severity === 'warning' ? 'info' : 'alert', 12)}<span>${issueHTML(issue)}</span></li>`).join('')}</ul>
        ${more > 0 ? `<div class="imp-issues-more">另有 ${more} 条问题未显示</div>` : ''}
      </div>`);
    }

    if (rows.length) {
      const fields = previewFields(spec);
      const previewRows = rows.slice(0, PREVIEW_LIMIT);
      const headCells = `<th scope="col" class="imp-th-row">行</th><th scope="col">状态</th>${fields.map((field) => `<th scope="col">${escapeHTML(field.label || field.key)}${field.required ? ' <span class="imp-req">*</span>' : ''}</th>`).join('')}`;
      const bodyRows = previewRows.map((row, position) => {
        const isDone = row.valid && wm.doneRows.has(rowKeyOf(row, position));
        const badFields = new Set((row.issues || []).filter((issue) => issue.severity !== 'warning').map((issue) => issue.field).filter(Boolean));
        const issueText = (row.issues || []).map((issue) => `${fieldLabel(spec, issue.field)}：${issue.message}`).join('；');
        let statusBadge = badgeHTML('可导入', 'success', 'checkCircle');
        if (!row.valid) statusBadge = badgeHTML('跳过', 'danger', 'alert');
        else if (isDone) statusBadge = badgeHTML('已导入', 'accent', 'check');
        const rowClass = !row.valid ? 'imp-row-invalid' : (isDone ? 'imp-row-done' : '');
        const cells = fields.map((field) => {
          const text = displayValue(field, row.values ? row.values[field.key] : undefined);
          const bad = badFields.has(field.key);
          const content = text === '—' ? '<span class="imp-dim">—</span>' : escapeHTML(text);
          return `<td class="${bad ? 'imp-cell-bad' : ''}" title="${escapeHTML(text)}">${content}</td>`;
        }).join('');
        return `<tr class="${rowClass}"><td class="imp-th-row">${escapeHTML(rowNumberLabel(row, position, wm.rowOffset || 0))}</td><td class="imp-cell-status" title="${escapeHTML(issueText)}">${statusBadge}</td>${cells}</tr>`;
      }).join('');
      const previewNote = rows.length > PREVIEW_LIMIT
        ? `仅预览前 ${PREVIEW_LIMIT} 行，共 ${rows.length} 行 · 无效行默认跳过`
        : `共 ${rows.length} 行 · 无效行默认跳过`;
      segments.push(`<div class="imp-map-head imp-preview-head"><div class="imp-block-title">${icon('list', 13)}规范化预览</div><span class="imp-preview-note">${escapeHTML(previewNote)}</span></div>`);
      segments.push(`<div class="table-wrap imp-scroll"><table class="table compact imp-table imp-preview-table"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`);
    }

    host.innerHTML = segments.join('');
  }

  /* ---------------------------- 底部与按钮状态  ---------------------------- */

  function importCount() {
    if (!wm.normalized || !Array.isArray(wm.normalized.rows)) return 0;
    let count = 0;
    wm.normalized.rows.forEach((row, position) => {
      if (row && row.valid && !wm.doneRows.has(rowKeyOf(row, position))) count += 1;
    });
    return count;
  }

  function canImport() {
    if (wm.importing || wm.parsing) return false;
    const spec = getSpec();
    const table = activeTable();
    if (!spec || !table) return false;
    if (!Array.isArray(table.headers) || !table.headers.length) return false;
    if (!(wm.mapping || []).some(Boolean)) return false;
    if (wm.previewError || !wm.normalized) return false;
    if (isPartsSpec(wm.target, spec)) {
      const vehicles = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
      if (!wm.vehicleId || !vehicles.some((vehicle) => vehicle && String(vehicle.id) === String(wm.vehicleId))) return false;
    }
    return importCount() > 0;
  }

  function updateFooter() {
    if (!modal || !modal.isConnected || wm.importing) return;
    const btn = modal.querySelector('[data-imp-import]');
    const label = modal.querySelector('[data-imp-import-label]');
    const statusEl = modal.querySelector('[data-imp-foot-status]');
    if (!btn) return;
    const spec = getSpec();
    const table = activeTable();
    const rows = wm.normalized && Array.isArray(wm.normalized.rows) ? wm.normalized.rows : [];
    let validTotal = 0;
    let skipped = 0;
    rows.forEach((row) => {
      if (row && row.valid) validTotal += 1;
      else if (row) skipped += 1;
    });
    const pending = importCount();
    const partsTarget = isPartsSpec(wm.target, spec);
    const vehicles = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
    const vehicleOk = !partsTarget || Boolean(wm.vehicleId && vehicles.some((vehicle) => vehicle && String(vehicle.id) === String(wm.vehicleId)));
    const ready = Boolean(
      spec
      && table
      && Array.isArray(table.headers)
      && table.headers.length
      && (wm.mapping || []).some(Boolean)
      && wm.normalized
      && !wm.previewError,
    );
    let labelText = '导入记录';
    if (ready) {
      labelText = wm.failures.length && pending > 0 ? `重试导入 ${pending} 条记录` : `导入 ${pending} 条记录`;
    }
    if (label) label.textContent = labelText;
    btn.disabled = !canImport();
    if (!statusEl) return;
    let text = '';
    if (wm.parsing) text = '正在解析…';
    else if (wm.parseError) text = '解析失败';
    else if (!wm.parsed) text = '等待选择文件或粘贴文本';
    else if (!table) text = '未识别到可导入的表格';
    else if (!spec) text = '请选择导入目标';
    else if (partsTarget && !vehicles.length) text = '暂无车辆，无法导入零件';
    else if (partsTarget && !vehicleOk) text = '请选择归属车辆';
    else if (!Array.isArray(table.headers) || !table.headers.length) text = '表格缺少列标题';
    else if (!(wm.mapping || []).some(Boolean)) text = '请设置列映射';
    else if (wm.previewError) text = '规范化预览失败';
    else if (!wm.normalized) text = '暂无可导入的数据';
    else {
      const pieces = [`可导入 ${pending} 条`];
      if (skipped) pieces.push(`跳过 ${skipped} 条`);
      const doneCount = validTotal - pending;
      if (doneCount > 0) pieces.push(`已导入 ${doneCount} 条`);
      if (wm.failures.length) pieces.push(`失败 ${wm.failures.length} 条`);
      if (!pending) pieces.push('没有可导入的有效行');
      text = pieces.join(' · ');
    }
    statusEl.textContent = text;
  }

  function syncControlsState() {
    if (!modal || !modal.isConnected) return;
    const locked = Boolean(wm.importing);
    modal.querySelectorAll('.imp-wizard select, .imp-wizard textarea, .imp-wizard input[type="file"]').forEach((input) => {
      input.disabled = locked;
    });
    modal.querySelectorAll('.imp-mode-seg [data-imp-mode]').forEach((btn) => {
      btn.disabled = locked;
    });
    const drop = modal.querySelector('[data-imp-drop]');
    if (drop) drop.classList.toggle('is-disabled', locked);
    const parseBtn = modal.querySelector('[data-imp-parse]');
    if (parseBtn) {
      parseBtn.disabled = locked || wm.parsing;
      parseBtn.classList.toggle('is-loading', wm.parsing);
      const ico = parseBtn.querySelector('.imp-btn-ico');
      if (ico) ico.innerHTML = icon(wm.parsing ? 'refresh' : 'layers', 15);
      const label = parseBtn.querySelector('[data-imp-parse-label]');
      if (label) label.textContent = wm.parsing ? '解析中…' : '解析文本';
    }
  }

  function renderAll() {
    if (!modal || !modal.isConnected) return;
    recomputeNormalized();
    renderParse();
    renderTargetArea();
    renderMapping();
    renderPreview();
    updateFooter();
    syncControlsState();
  }

  /* ---------------------------- 交互动作  ---------------------------- */

  function setMode(mode) {
    if (!modal || !modal.isConnected) return;
    const next = mode === 'paste' ? 'paste' : 'file';
    if (next === wm.mode) return;
    wm.mode = next;
    modal.querySelectorAll('.imp-mode-seg [data-imp-mode]').forEach((btn) => {
      const active = btn.dataset.impMode === next;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    modal.querySelectorAll('[data-imp-pane]').forEach((pane) => {
      pane.hidden = pane.dataset.impPane !== next;
    });
    modal.querySelectorAll('.imp-drop.dragover').forEach((drop) => drop.classList.remove('dragover'));
    if (next === 'paste' && !wm.importing) {
      const area = modal.querySelector('[data-imp-paste]');
      if (area) {
        try { area.focus({ preventScroll: true }); } catch (_) {}
      }
    }
  }

  function setTarget(key) {
    const next = getSpec(key) ? key : '';
    if (next === wm.target) return;
    wm.target = next;
    wm.targetTouched = true;
    resetImportProgress();
    applySuggestedMapping();
    renderAll();
    focusSelector('[data-imp-target-select]');
  }

  function handleMappingChange(select) {
    const spec = getSpec();
    const fields = specFields(spec);
    const index = Number(select.dataset.impMapIndex);
    const headers = activeTable() && Array.isArray(activeTable().headers) ? activeTable().headers : [];
    if (!Number.isInteger(index) || index < 0 || index >= headers.length) return;
    const next = fields.some((field) => field.key === select.value) ? select.value : '';
    if (next) {
      const previousIndex = wm.mapping.findIndex((entry, i) => i !== index && entry === next);
      if (previousIndex >= 0) {
        wm.mapping[previousIndex] = '';
        const other = modal.querySelector(`select[data-imp-map-index="${previousIndex}"]`);
        if (other) other.value = '';
        toast(`字段「${fieldLabel(spec, next)}」已改由「${headerLabel(headers[index], index)}」列映射`, 'info');
      }
    }
    if (wm.mapping.length < headers.length) {
      for (let i = wm.mapping.length; i < headers.length; i += 1) wm.mapping[i] = '';
    }
    wm.mapping[index] = next;
    wm.failures = [];
    updateMappingMeta();
    recomputeNormalized();
    renderPreview();
    updateFooter();
  }

  async function startImport() {
    if (wm.importing || wm.parsing) return;
    const spec = getSpec();
    if (!spec) return;
    recomputeNormalized();
    if (!canImport()) {
      renderPreview();
      updateFooter();
      return;
    }
    const targetKey = wm.target;
    const partsTarget = isPartsSpec(targetKey, spec);
    let collectionName = spec.collection && spec.collection !== 'vehicleParts' ? String(spec.collection) : '';
    const rows = wm.normalized.rows;
    const pending = [];
    rows.forEach((row, position) => {
      if (row && row.valid && !wm.doneRows.has(rowKeyOf(row, position))) pending.push({ row, position });
    });
    if (!pending.length) {
      updateFooter();
      return;
    }
    const skipped = rows.filter((row) => row && !row.valid).length;
    const partKind = targetKey === 'machinedParts' || spec.partKind === 'machined' ? 'machined' : 'standard';
    const partField = partKind === 'machined' ? 'machinedParts' : 'standardParts';
    const vehicles = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
    const vehicleId = wm.vehicleId;
    if (partsTarget) {
      const vehicle = vehicles.find((item) => item && String(item.id) === String(vehicleId)) || null;
      if (!vehicle) {
        wm.failures = [{ row: null, message: '未找到所选归属车辆，请重新选择后再导入' }];
        renderPreview();
        updateFooter();
        toast('未找到所选归属车辆，请重新选择', 'error');
        return;
      }
    }

    wm.importing = true;
    wm.failures = [];
    const total = pending.length;
    const importedBefore = wm.importedTotal;
    const btn = modal.querySelector('[data-imp-import]');
    const btnLabel = modal.querySelector('[data-imp-import-label]');
    const btnIco = modal.querySelector('[data-imp-import-ico]');
    const statusEl = modal.querySelector('[data-imp-foot-status]');
    const setProgress = (done, labelOverride, statusOverride) => {
      if (!modal || !modal.isConnected) return;
      const safeDone = Math.min(Math.max(done, 0), total);
      if (btnLabel) btnLabel.textContent = labelOverride || `导入中 ${safeDone} / ${total}…`;
      if (statusEl) {
        if (statusOverride) statusEl.textContent = statusOverride;
        else statusEl.textContent = `正在顺序保存 ${safeDone} / ${total} 条…${total > LARGE_BATCH ? '（数据较多，请稍候）' : ''}`;
      }
    };
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
    }
    if (btnIco) btnIco.innerHTML = icon('refresh', 15);
    syncControlsState();
    renderPreview();
    setProgress(0, undefined, total > LARGE_BATCH ? `共 ${total} 条记录，正在按顺序保存，请稍候…` : undefined);
    if (total > LARGE_BATCH) toast(`共 ${total} 条记录，正在按顺序保存，请稍候…`, 'info');
    await new Promise((resolve) => { window.setTimeout(resolve, 0); });

    try {
      if (partsTarget) {
        const newParts = [];
        const rowsForParts = [];
        for (const item of pending) {
          try {
            const built = toRecord(targetKey, item.row.values || {});
            const id = uid(spec.idPrefix || 'rec');
            const record = { ...((built && built.record) || {}), id };
            newParts.push(record);
            rowsForParts.push(item);
          } catch (error) {
            wm.failures.push({ row: rowNumberLabel(item.row, item.position, wm.rowOffset || 0), message: error && error.message ? String(error.message) : '无法生成记录' });
          }
        }
        if (newParts.length) {
          setProgress(total, '正在保存…', `正在保存 ${newParts.length} 个${spec.label || '零件'}…`);
          try {
            const latestVehicles = Array.isArray(state.data && state.data.vehicles) ? state.data.vehicles : [];
            const latestVehicle = latestVehicles.find((item) => item && String(item.id) === String(vehicleId));
            if (!latestVehicle) throw new Error('归属车辆已不存在，无法保存');
            const existing = Array.isArray(latestVehicle[partField]) ? latestVehicle[partField] : [];
            const nextVehicle = { ...latestVehicle, [partField]: [...existing, ...newParts] };
            await saveRecord('vehicles', latestVehicle.id, nextVehicle);
            for (const item of rowsForParts) wm.doneRows.add(rowKeyOf(item.row, item.position));
            wm.importedTotal += newParts.length;
          } catch (error) {
            const message = error && error.message ? String(error.message) : '保存失败';
            for (const item of rowsForParts) {
              wm.failures.push({ row: rowNumberLabel(item.row, item.position, wm.rowOffset || 0), message });
            }
          }
        }
      } else {
        let done = 0;
        for (const item of pending) {
          if (!modal || !modal.isConnected) break;
          try {
            const built = toRecord(targetKey, item.row.values || {});
            const builtCollection = built && typeof built.collection === 'string' ? built.collection : '';
            const savedCollection = builtCollection && builtCollection !== 'vehicleParts' ? builtCollection : collectionName;
            if (!savedCollection) throw new Error('无法确定目标数据集合');
            if (!collectionName) collectionName = savedCollection;
            const id = uid(spec.idPrefix || 'rec');
            const record = { ...((built && built.record) || {}), id };
            await saveRecord(savedCollection, id, record);
            wm.doneRows.add(rowKeyOf(item.row, item.position));
            wm.importedTotal += 1;
          } catch (error) {
            wm.failures.push({ row: rowNumberLabel(item.row, item.position, wm.rowOffset || 0), message: error && error.message ? String(error.message) : '保存失败' });
          }
          done += 1;
          setProgress(done);
        }
      }
    } catch (error) {
      if (!wm.failures.length) {
        wm.failures.push({ row: null, message: error && error.message ? String(error.message) : '导入过程中发生错误' });
      }
    }

    wm.importing = false;
    if (btn) {
      btn.classList.remove('is-loading');
      btn.removeAttribute('aria-busy');
    }
    if (btnIco) btnIco.innerHTML = icon('download', 15);
    syncControlsState();

    const failed = wm.failures.length;
    if (failed > 0) {
      renderPreview();
      updateFooter();
      const importedNow = wm.importedTotal - importedBefore;
      if (importedNow > 0) toast(`已导入 ${importedNow} 条，${failed} 条失败，请查看失败摘要`, 'error');
      else toast(`导入失败：${failed} 条未保存`, 'error');
      return;
    }

    const result = {
      target: targetKey,
      collection: partsTarget ? 'vehicles' : (collectionName || spec.collection || ''),
      imported: wm.importedTotal,
      skipped,
      errors: [],
    };
    toast(`已导入 ${result.imported} 条${spec.label || ''}${skipped ? `，跳过 ${skipped} 条` : ''}`, 'success');
    if (modal && modal.isConnected && typeof modal.close === 'function') modal.close();
    if (typeof opts.onImported === 'function') {
      try { opts.onImported(result); } catch (error) { console.error('导入完成回调执行失败', error); }
    }
  }

  /* ---------------------------- 事件绑定  ---------------------------- */

  function bindEvents() {
    const findFileInput = () => modal.querySelector('[data-imp-file]');

    // 导入中拦截右上角关闭按钮
    modal.addEventListener('click', (event) => {
      if (!wm.importing) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest('[data-modal-close]')) {
        event.preventDefault();
        event.stopPropagation();
        toast('正在导入中，请稍候…', 'info');
      }
    }, true);

    modal.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('[data-imp-cancel]')) {
        if (wm.importing) {
          toast('正在导入中，请稍候…', 'info');
          return;
        }
        if (modal && typeof modal.close === 'function') modal.close();
        return;
      }
      if (wm.importing) return;
      const modeBtn = target.closest('[data-imp-mode]');
      if (modeBtn) {
        setMode(modeBtn.dataset.impMode);
        return;
      }
      const useDetected = target.closest('[data-imp-use-detected]');
      if (useDetected) {
        if (wm.parsing) return;
        setTarget(useDetected.dataset.impUseDetected || '');
        return;
      }
      if (target.closest('[data-imp-drop]')) {
        if (wm.parsing) {
          toast('正在解析中，请稍候…', 'info');
          return;
        }
        const input = findFileInput();
        if (input && !input.disabled) input.click();
        return;
      }
      if (target.closest('[data-imp-parse]')) {
        if (wm.parsing) return;
        parsePaste();
        return;
      }
      if (target.closest('[data-imp-import]')) {
        startImport();
      }
    });

    modal.addEventListener('change', (event) => {
      const target = event.target;
      if (!target || typeof target.matches !== 'function') return;
      if (target.matches('[data-imp-file]')) {
        const file = target.files && target.files[0] ? target.files[0] : null;
        target.value = '';
        if (file && !wm.importing) parseFile(file);
        return;
      }
      if (wm.importing) return;
      if (target.matches('[data-imp-table-select]')) {
        const tables = wm.parsed && Array.isArray(wm.parsed.tables) ? wm.parsed.tables : [];
        const index = Number(target.value);
        if (Number.isInteger(index) && index >= 0 && index < tables.length && index !== wm.tableIndex) {
          wm.tableIndex = index;
          resetImportProgress();
          applySuggestedMapping();
          renderAll();
          focusSelector('[data-imp-table-select]');
        }
        return;
      }
      if (target.matches('[data-imp-target-select]')) {
        setTarget(target.value);
        return;
      }
      if (target.matches('[data-imp-vehicle]')) {
        wm.vehicleId = target.value || '';
        renderPreview();
        updateFooter();
        return;
      }
      if (target.matches('[data-imp-map-index]')) {
        handleMappingChange(target);
      }
    });

    modal.addEventListener('input', (event) => {
      const target = event.target;
      if (target && typeof target.matches === 'function' && target.matches('[data-imp-paste]')) {
        wm.pasteText = target.value;
      }
    });

    modal.addEventListener('dragover', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const drop = target ? target.closest('[data-imp-drop]') : null;
      if (!drop || wm.importing || wm.parsing) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      drop.classList.add('dragover');
    });

    modal.addEventListener('dragleave', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const drop = target ? target.closest('[data-imp-drop]') : null;
      if (!drop) return;
      const related = event.relatedTarget;
      if (related instanceof Node && drop.contains(related)) return;
      drop.classList.remove('dragover');
    });

    modal.addEventListener('drop', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const drop = target ? target.closest('[data-imp-drop]') : null;
      modal.querySelectorAll('.imp-drop.dragover').forEach((item) => item.classList.remove('dragover'));
      event.preventDefault();
      if (!drop) return;
      if (wm.importing) {
        toast('正在导入中，请稍候…', 'info');
        return;
      }
      if (wm.parsing) {
        toast('正在解析中，请稍候…', 'info');
        return;
      }
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]
        ? event.dataTransfer.files[0]
        : null;
      if (file) parseFile(file);
    });

    modal.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !target.matches('[data-imp-drop]')) return;
      event.preventDefault();
      if (wm.importing || wm.parsing) return;
      const input = findFileInput();
      if (input && !input.disabled) input.click();
    });

    backdropEl = modal.parentElement && modal.parentElement.classList.contains('modal-backdrop')
      ? modal.parentElement
      : null;
    if (backdropEl) {
      backdropHandler = (event) => {
        if (event.target !== backdropEl) return;
        if (wm.importing) {
          toast('正在导入中，请稍候…', 'info');
          return;
        }
        if (modal && typeof modal.close === 'function') modal.close();
      };
      backdropEl.addEventListener('mousedown', backdropHandler);
    }

    escHandler = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!modal || !modal.isConnected) return;
      if (document.querySelector('.cmd-backdrop')) return;
      event.preventDefault();
      if (wm.importing) {
        toast('正在导入中，请稍候…', 'info');
        return;
      }
      if (typeof modal.close === 'function') modal.close();
    };
    document.addEventListener('keydown', escHandler);
  }

  function cleanup() {
    if (escHandler) {
      document.removeEventListener('keydown', escHandler);
      escHandler = null;
    }
    if (backdropEl && backdropHandler) {
      backdropEl.removeEventListener('mousedown', backdropHandler);
    }
    backdropEl = null;
    backdropHandler = null;
    wm.parseSeq += 1;
  }

  /* ---------------------------- 打开弹窗  ---------------------------- */

  const title = typeof opts.title === 'string' && opts.title.trim()
    ? opts.title.trim()
    : (presetSpec ? `导入${presetSpec.label || '数据'}` : '智能导入向导');
  const subtitle = '自动识别格式与字段 · 支持 CSV / TSV / Markdown / JSON / Excel / Word 表格';
  const footer = `<div class="foot-left imp-foot-status" data-imp-foot-status role="status" aria-live="polite"></div><button type="button" class="btn ghost" data-imp-cancel>取消</button><button type="button" class="btn primary imp-import-btn" data-imp-import disabled><span class="imp-import-ico" data-imp-import-ico>${icon('download', 15)}</span><span data-imp-import-label>导入记录</span></button>`;

  modal = openModal({
    title,
    subtitle,
    iconName: 'upload',
    size: 'lg',
    className: 'imp-modal',
    body: wizardHTML(),
    footer,
    closeOnEsc: false,
    closeOnBackdrop: false,
    onClose: cleanup,
    onMount(el) {
      modal = el;
      bindEvents();
      renderAll();
    },
  });
  return modal;
}
