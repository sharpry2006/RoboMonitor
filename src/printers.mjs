/**
 * src/printers.mjs — Bambu 打印记录 CSV 解析、MQTT 报告解析与 PrinterService。
 *
 * 安全约定：
 * - 只读取参考项目 data 目录下的 print_log.csv 与 config.json（只读）；connfig 中的
 *   access_code / app_secret 绝不写入日志、数据库、接口或测试夹具。
 * - 本模块所有对外记录都只包含 printers 白名单字段（不含 ip / access_code）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  clamp,
  isPlainObject,
  nowIso,
  round,
  sha1Hex,
  canonicalJSON,
} from './util.mjs';
import { REPO_ROOT, resolveBambuDataDir } from './config.mjs';
import { MqttClient } from './bambu-mqtt.mjs';

export const CSV_HEADERS = Object.freeze(['机器名称', '任务名称', '开始时间', '完成时间', '结果']);
export const JOB_SOURCE = 'bambu-auto-notify';
export const CSV_MERGE_SOURCE = 'csv-upload';
export const PRINTER_SOURCE_MQTT = 'bambu-mqtt';
export const PRINTER_SOURCE_CSV = 'bambu-csv';
export const CSV_POLL_MS = 60000;
export const PRINTER_WRITE_DEBOUNCE_MS = 2000;

export const GCODE_STATE_MAP = Object.freeze({
  RUNNING: 'printing',
  PAUSE: 'paused',
  IDLE: 'idle',
  FINISH: 'finished',
  FAILED: 'failed',
  PREPARE: 'preparing',
});

export const PRINTER_STATE_LABELS = Object.freeze({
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
// CSV 解析（自实现 RFC 4180，支持 BOM / CRLF / 引号 / 字段内逗号与换行）
// ---------------------------------------------------------------------------

/** 解析 CSV 文本为二维字符串数组（跳过完全空行）。 */
export function parseCsvRows(text) {
  let src = String(text ?? '');
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 0 || (r.length === 1 && r[0].trim() === '')));
}

/** 从任务名前缀识别学号与姓名（沿用参考项目 task_owner.py）。 */
export function parseTaskOwner(taskName) {
  const match = /^([A-Za-z]\d{8})([\u4e00-\u9fff]{2,8})(?=$|[^\u4e00-\u9fff])/.exec(String(taskName ?? '').trim());
  if (!match) return { studentId: null, ownerName: null };
  return { studentId: match[1], ownerName: match[2] };
}

const DURATION_RE = /(?<![A-Za-z0-9])(?:(\d+)\s*h(?:\s*(\d+)\s*m(?:in)?)?|(\d+)\s*m(?:in)?(?:\s*(\d+)\s*s)?|(\d+)\s*s)(?![A-Za-z0-9])/;
const WEIGHT_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*g(?![A-Za-z0-9])/;

/**
 * 从任务名解析预估时长（分钟，四舍五入）与耗材重量（克）。
 * 形如 `1h57m`、`12min42s`、`38m`、`58g`、`20.35g`；取不到返回 null。
 */
export function parseTaskMeta(taskName) {
  const text = String(taskName ?? '');
  const meta = { estimatedMinutes: null, materialGrams: null };
  const dm = DURATION_RE.exec(text);
  if (dm) {
    const hours = Number(dm[1] || 0);
    const minutes = Number(dm[2] || dm[3] || 0);
    const seconds = Number(dm[4] || dm[5] || 0);
    const totalSeconds = hours * 3600 + minutes * 60 + seconds;
    if (Number.isFinite(totalSeconds) && totalSeconds > 0) meta.estimatedMinutes = Math.round(totalSeconds / 60);
  }
  const wm = WEIGHT_RE.exec(text);
  if (wm) {
    const grams = Number(wm[1]);
    if (Number.isFinite(grams) && grams > 0) meta.materialGrams = grams;
  }
  return meta;
}

function minutesBetweenLocal(startText, endText) {
  const parse = (text) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(text ?? '').trim());
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
    if (Number.isNaN(d.getTime())) return null;
    return d;
  };
  const start = parse(startText);
  const end = parse(endText);
  if (!start || !end) return null;
  const diff = end.getTime() - start.getTime();
  if (diff < 0) return null;
  return Math.round(diff / 60000);
}

/** job id：`job-` + sha1(`${printerName}|${taskName}|${startedAt}|${completedAt}|${result}`)。 */
export function printJobId(printerName, taskName, startedAt, completedAt, result) {
  return `job-${sha1Hex([printerName, taskName, startedAt, completedAt, result].join('|'))}`;
}

/**
 * 解析 Bambu print_log.csv 文本，返回 printJobs 记录数组。
 * 表头不符/内容为空时抛 Error（由调用方转为 lastError 或 400，避免误删既有任务）。
 */
export function parseBambuCsv(text, { source = JOB_SOURCE } = {}) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('CSV 内容为空');
  const header = rows[0].map((h) => h.trim());
  const index = {};
  for (const name of CSV_HEADERS) {
    const idx = header.indexOf(name);
    if (idx === -1) throw new Error(`CSV 表头不符合预期（需要：${CSV_HEADERS.join(',')}）`);
    index[name] = idx;
  }
  const jobs = new Map();
  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const cell = (name) => {
      const idx = index[name];
      return idx < row.length ? String(row[idx] ?? '').trim() : '';
    };
    const printerName = cell('机器名称');
    if (!printerName) continue; // 缺少机器名的坏行跳过
    const taskName = cell('任务名称');
    const startedAt = cell('开始时间');
    const completedAt = cell('完成时间');
    const result = cell('结果');
    const owner = parseTaskOwner(taskName);
    const meta = parseTaskMeta(taskName);
    const job = {
      id: printJobId(printerName, taskName, startedAt, completedAt, result),
      printerName,
      taskName,
      studentId: owner.studentId,
      ownerName: owner.ownerName,
      startedAt,
      completedAt,
      result,
      estimatedMinutes: meta.estimatedMinutes,
      materialGrams: meta.materialGrams,
      durationMinutes: completedAt ? minutesBetweenLocal(startedAt, completedAt) : null,
      source,
    };
    jobs.set(job.id, job); // 完全相同的重复行按 id 去重
  }
  return [...jobs.values()];
}

// ---------------------------------------------------------------------------
// 打印机记录与 MQTT 报告解析
// ---------------------------------------------------------------------------

export function printerIdFor(name) {
  return `prt-${sha1Hex(String(name ?? '').trim()).slice(0, 12)}`;
}

/** 从打印机名称推断机型（X1C / P1S / A1 等）。 */
export function inferPrinterModel(name) {
  const text = String(name ?? '').trim();
  const m = /\b(X1C|X1E|P1S|P1P|H2D|A1\s*Mini|A1|X1)\b/i.exec(text);
  if (m) return m[1].replace(/\s+/g, '').toUpperCase();
  const first = text.split(/[-_\s]/)[0];
  if (first && /^[A-Za-z0-9]{2,10}$/.test(first)) return first.toUpperCase();
  return '';
}

export function mapGcodeState(raw) {
  const key = String(raw ?? '').trim().toUpperCase();
  return GCODE_STATE_MAP[key] || 'unknown';
}

export function stateLabelFor(state) {
  return PRINTER_STATE_LABELS[state] || '未知';
}

export function formatHmsCode(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (/^\d+$/.test(text) || /^0x[0-9a-f]+$/i.test(text)) {
    try {
      const hex = BigInt(text).toString(16).padStart(16, '0').toUpperCase();
      return `HMS_${hex.slice(0, 4)}_${hex.slice(4, 8)}_${hex.slice(8, 12)}_${hex.slice(12, 16)}`;
    } catch {
      return text;
    }
  }
  return text;
}

/** 将 print_error / hms 转成 {code,message,source} 对象数组。 */
export function buildIssues(printError, hms) {
  const issues = [];
  const seen = new Set();
  const push = (issue) => {
    if (!issue || !issue.code || seen.has(issue.code)) return;
    seen.add(issue.code);
    issues.push(issue);
  };
  if (printError !== undefined && printError !== null && printError !== '' && printError !== 0 && printError !== '0') {
    const num = Number(printError);
    const code = Number.isFinite(num) && num > 0 ? `PRINT_ERROR_${num}` : `PRINT_ERROR_${String(printError).slice(0, 40)}`;
    push({ code, message: `打印错误码 ${String(printError).slice(0, 40)}`, source: 'print_error' });
  }
  if (Array.isArray(hms)) {
    for (const item of hms) {
      if (item === null || item === undefined) continue;
      let codeRaw;
      if (typeof item === 'number' || typeof item === 'bigint') codeRaw = item;
      else if (typeof item === 'string') codeRaw = item;
      else if (isPlainObject(item)) codeRaw = item.code ?? item.attr_code ?? item.value;
      if (codeRaw === undefined || codeRaw === null || codeRaw === '' || codeRaw === 0 || codeRaw === '0') continue;
      const code = formatHmsCode(typeof codeRaw === 'bigint' ? codeRaw.toString() : codeRaw);
      if (!code) continue;
      push({ code, message: `设备告警 ${code}`, source: 'hms' });
    }
  }
  return issues;
}

function toIsoNow(now) {
  if (now instanceof Date) return Number.isNaN(now.getTime()) ? new Date().toISOString() : now.toISOString();
  if (typeof now === 'number' || typeof now === 'string') {
    const d = new Date(now);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function numericField(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/**
 * 解析一条 Bambu MQTT 报告（payload.print），与上次记录合并后返回新的打印机快照。
 * @param {object|null|undefined} prev 上次的打印机记录
 * @param {object|string} payload 上报 JSON 对象或字符串
 * @param {Date|string|number} [now]
 * @returns {object|null} 非打印机状态推送（无 print 字段）返回 null
 */
export function parseBambuReport(prev, payload, now = new Date()) {
  let body = payload;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(body)) return null;
  let print = null;
  if (isPlainObject(body.print)) print = body.print;
  else if (body.gcode_state !== undefined) print = body;
  if (!print) return null;

  const base = isPlainObject(prev) ? prev : {};
  const prevState = typeof base.state === 'string' && base.state !== 'offline' ? base.state : null;

  let state;
  if (print.gcode_state !== undefined && print.gcode_state !== null && String(print.gcode_state).trim() !== '') {
    state = mapGcodeState(print.gcode_state);
  } else {
    state = prevState || 'unknown';
  }

  const taskRaw = print.subtask_name ?? print.gcode_file;
  const taskName = typeof taskRaw === 'string' && taskRaw.trim() !== '' ? taskRaw.trim() : typeof base.taskName === 'string' ? base.taskName : '';

  const pctRaw = numericField(print.mc_percent) ?? numericField(print.percent);
  const percentage = pctRaw !== null ? clamp(round(pctRaw), 0, 100) : typeof base.percentage === 'number' ? base.percentage : null;

  const remainRaw = numericField(print.mc_remaining_time);
  const remainingMinutes =
    remainRaw !== null && remainRaw >= 0 ? round(remainRaw) : typeof base.remainingMinutes === 'number' ? base.remainingMinutes : null;

  const hasErrorFields = print.print_error !== undefined || print.hms !== undefined;
  const issues = hasErrorFields
    ? buildIssues(print.print_error, print.hms)
    : Array.isArray(base.issues)
      ? base.issues
      : [];

  return {
    ...base,
    connected: true,
    state,
    stateLabel: stateLabelFor(state),
    taskName,
    percentage,
    remainingMinutes,
    issues,
    lastSeen: toIsoNow(now),
    source: PRINTER_SOURCE_MQTT,
  };
}

/** 构造离线打印机记录；断线时保留上次任务与进度。 */
export function offlinePrinterRecord(name, { prev = null, serial = '', model = '', source = null } = {}) {
  const base = isPlainObject(prev) ? prev : {};
  const id = printerIdFor(name);
  const everSeen = Boolean(base.lastSeen || base.connected || (base.state && base.state !== 'offline'));
  const next = {
    id,
    name: String(name ?? base.name ?? '').trim() || base.name || id,
    model: model || base.model || inferPrinterModel(name),
    serialPrefix: serial ? String(serial).trim().slice(0, 3).toUpperCase() : base.serialPrefix || '',
    connected: false,
    state: 'offline',
    stateLabel: everSeen ? PRINTER_STATE_LABELS.offline : '未连接',
    taskName: typeof base.taskName === 'string' ? base.taskName : '',
    percentage: typeof base.percentage === 'number' ? base.percentage : null,
    remainingMinutes: typeof base.remainingMinutes === 'number' ? base.remainingMinutes : null,
    issues: Array.isArray(base.issues) ? base.issues : [],
    lastSeen: base.lastSeen ?? null,
    source: source || base.source || PRINTER_SOURCE_MQTT,
  };
  return next;
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

// ---------------------------------------------------------------------------
// PrinterService
// ---------------------------------------------------------------------------

/**
 * 打印机后台服务（仅 local 模式）：
 * - CSV：启动时立即导入一次，此后每 60 秒检查 mtime，变化才重新导入；整表以 CSV 为准（软删除旧任务）。
 * - MQTT：读取 config.json 的 printers[]，连接 ip:8883，订阅 device/<serial>/report，状态映射后写入 printers 集合。
 * - 所有错误只记录日志，不崩溃主进程；支持 start/stop/reload/refresh/status。
 */
export class PrinterService {
  constructor({
    store,
    getSettings,
    logger = null,
    now = () => new Date(),
    repoRoot = REPO_ROOT,
    csvPollMs = CSV_POLL_MS,
    writeDebounceMs = PRINTER_WRITE_DEBOUNCE_MS,
    createMqttClient = null,
  } = {}) {
    if (!store) throw new Error('PrinterService 需要 store');
    this.store = store;
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
    this.logger = logger;
    this.nowFn = typeof now === 'function' ? now : () => new Date(now);
    this.repoRoot = repoRoot;
    this.csvPollMs = Number.isFinite(Number(csvPollMs)) && Number(csvPollMs) > 0 ? Number(csvPollMs) : CSV_POLL_MS;
    this.writeDebounceMs = Number.isFinite(Number(writeDebounceMs)) && Number(writeDebounceMs) >= 0 ? Number(writeDebounceMs) : PRINTER_WRITE_DEBOUNCE_MS;
    this.createMqttClient = typeof createMqttClient === 'function' ? createMqttClient : (options) => new MqttClient(options);

    this._started = false;
    this._stopped = true;
    this._csvTimer = null;
    this._clients = new Map(); // printerId -> MqttClient
    this._printerState = new Map(); // printerId -> record data
    this._pendingWrites = new Map(); // printerId -> { timer, record }
    this._lastWriteAt = new Map(); // printerId -> ms
    this._lastMtimeMs = null;
    this._lastSize = -1;
    this._csvImportedAt = store.metaGet('printers_csv_imported_at', null) || null;
    this._csvError = null;
    this._mqttError = null;
  }

  _now() {
    const value = this.nowFn();
    return value instanceof Date ? value : new Date(value);
  }

  _settings() {
    return this.getSettings() || {};
  }

  _paths() {
    const settings = this._settings();
    const resolved = resolveBambuDataDir(settings, { repoRoot: this.repoRoot, existsSync });
    return {
      dataDir: resolved.dataDir,
      csvPath: path.join(resolved.dataDir, 'print_log.csv'),
      configPath: path.join(resolved.dataDir, 'config.json'),
      fallbackUsed: resolved.fallbackUsed,
    };
  }

  /** 对外可见的打印机服务状态（不含任何密钥/IP）。 */
  status() {
    const settings = this._settings();
    const { dataDir, csvPath, configPath } = this._paths();
    return {
      dataDir,
      csvPath,
      configPath,
      csvExists: existsSync(csvPath),
      configExists: existsSync(configPath),
      mqttEnabled: settings.bambuMqttEnabled !== false,
      csvImportedAt: this._csvImportedAt || this.store.metaGet('printers_csv_imported_at', null) || null,
      lastError: this._csvError || this._mqttError || null,
    };
  }

  // ---- 生命周期 ----

  /** 启动：重置陈旧在线状态 → 读取 MQTT 配置生成离线记录 → 导入 CSV → 建立连接与定时器。 */
  start() {
    if (this._started) return;
    this._started = true;
    this._stopped = false;
    this._csvError = null;
    this._mqttError = null;
    this._lastMtimeMs = null;
    this._lastSize = -1;
    this._loadPrinterStates();
    this._resetStalePrinterStates();
    const settings = this._settings();
    const mqttEnabled = settings.bambuMqttEnabled !== false;
    const autoImport = settings.bambuAutoImport !== false;

    let configs = [];
    if (mqttEnabled) configs = this._prepareMqtt();

    if (autoImport) {
      this._importCsvFromFile({ deleteMissing: true, reason: 'startup' });
    } else {
      this._ensureOfflineFromCsv();
    }
    if (configs.length > 0) {
      for (const cfg of configs) this._connectPrinter(cfg);
      this.logger?.info(`Bambu MQTT 已启动：${configs.length} 台打印机`);
    } else if (mqttEnabled) {
      this.logger?.info('Bambu MQTT 未启动：未找到可用的打印机配置（仅使用 CSV 数据）');
    } else {
      this.logger?.info('Bambu MQTT 已禁用（仅使用 CSV 数据）');
    }
    if (autoImport) {
      this._csvTimer = setInterval(() => {
        try {
          this._pollCsv();
        } catch (err) {
          this.logger?.warn(`轮询 print_log.csv 失败：${err?.message || err}`);
        }
      }, this.csvPollMs);
      if (typeof this._csvTimer.unref === 'function') this._csvTimer.unref();
    }
  }

  /** 停止全部定时器、MQTT 连接与待写入任务；之后可再次 start()。 */
  stop() {
    this._stopped = true;
    this._started = false;
    if (this._csvTimer) {
      clearInterval(this._csvTimer);
      this._csvTimer = null;
    }
    for (const [id, pending] of this._pendingWrites) {
      clearTimeout(pending.timer);
      this._pendingWrites.delete(id);
    }
    for (const [, client] of this._clients) {
      try {
        client.stop();
      } catch {
        /* ignore */
      }
    }
    this._clients.clear();
  }

  /** 设置变更后重载（bambu* 相关）：重启 CSV 导入与 MQTT 连接。 */
  reload() {
    this.stop();
    this._started = false;
    this._printerState.clear();
    this._lastWriteAt.clear();
    this.start();
  }

  /** 立即导入 CSV 并返回 {ok, status}（失败写入 status.lastError，不抛异常）。 */
  refresh() {
    this._ensureLoaded();
    this._importCsvFromFile({ deleteMissing: true, reason: 'manual' });
    return { ok: true, status: this.status() };
  }

  // ---- 状态与持久化 ----

  _ensureLoaded() {
    if (this._printerState.size === 0 && !this._started) this._loadPrinterStates();
  }

  _loadPrinterStates() {
    this._printerState.clear();
    this._lastWriteAt.clear();
    try {
      const snap = this.store.getCollections();
      for (const printer of snap.printers || []) {
        if (printer && typeof printer.id === 'string') {
          this._printerState.set(printer.id, { ...printer });
        }
      }
    } catch (err) {
      this.logger?.warn(`读取打印机记录失败：${err?.message || err}`);
    }
  }

  _resetStalePrinterStates() {
    for (const [id, rec] of this._printerState) {
      if (rec.connected === true || rec.state !== 'offline') {
        const next = offlinePrinterRecord(rec.name || id, {
          prev: rec,
          model: rec.model,
          source: rec.source || PRINTER_SOURCE_MQTT,
        });
        next.serialPrefix = rec.serialPrefix || '';
        this._writePrinterNow(id, next);
      }
    }
  }

  _cancelPending(id) {
    const pending = this._pendingWrites.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this._pendingWrites.delete(id);
    }
  }

  _writePrinterNow(id, record) {
    this._cancelPending(id);
    const data = { ...record, id };
    try {
      this.store.putLocalRecord('printers', id, data, { dirty: true });
      this._printerState.set(id, data);
      this._lastWriteAt.set(id, this._now().getTime());
      return true;
    } catch (err) {
      this.logger?.warn(`写入打印机快照失败（${record?.name || id}）：${err?.message || err}`);
      return false;
    }
  }

  _schedulePrinterWrite(id, record, waitMs) {
    this._cancelPending(id);
    const timer = setTimeout(() => {
      this._pendingWrites.delete(id);
      if (this._stopped) return;
      this._writePrinterNow(id, record);
    }, Math.max(0, waitMs));
    if (typeof timer.unref === 'function') timer.unref();
    this._pendingWrites.set(id, { timer, record });
  }

  /**
   * 合并写入打印机快照：仅当内容变化时写库；percentage/remainingMinutes/lastSeen 等高频变化
   * 最多每 writeDebounceMs 写一次（状态/任务/连接变化立即写）。
   */
  _applyPrinterUpdate(id, record, { force = false } = {}) {
    const prev = this._printerState.get(id);
    const next = { ...record, id };
    if (prev && canonicalJSON(prev) === canonicalJSON(next)) return false;
    const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next)]);
    const changed = [];
    for (const key of keys) {
      if (canonicalJSON(prev?.[key]) !== canonicalJSON(next?.[key])) changed.push(key);
    }
    const highFreq = new Set(['percentage', 'remainingMinutes', 'lastSeen']);
    const onlyHigh = changed.length > 0 && changed.every((key) => highFreq.has(key));
    const nowMs = this._now().getTime();
    const lastAt = this._lastWriteAt.get(id) ?? 0;
    const elapsed = nowMs - lastAt;
    if (!force && onlyHigh && elapsed < this.writeDebounceMs) {
      this._schedulePrinterWrite(id, next, this.writeDebounceMs - elapsed + 10);
      return false;
    }
    return this._writePrinterNow(id, next);
  }

  // ---- CSV ----

  _setCsvError(message) {
    this._csvError = message || null;
    if (message) this.logger?.warn(message);
  }

  _importCsvFromFile({ deleteMissing = true, reason = 'auto' } = {}) {
    const { csvPath } = this._paths();
    if (!existsSync(csvPath)) {
      if (reason === 'manual') this.logger?.info(`未找到 print_log.csv：${csvPath}`);
      return null;
    }
    let text;
    let stat;
    try {
      stat = statSync(csvPath);
      text = readFileSync(csvPath, 'utf8');
    } catch (err) {
      this._setCsvError(`读取 print_log.csv 失败：${err?.code || err?.message || '未知错误'}`);
      return null;
    }
    try {
      const stats = this.importCsvText(text, { source: JOB_SOURCE, deleteMissing });
      this._lastMtimeMs = stat.mtimeMs;
      this._lastSize = stat.size;
      this._csvError = null;
      this.logger?.info(
        `已导入 print_log.csv：${stats.imported} 条任务（新增 ${stats.inserted}，更新 ${stats.updated}，移除 ${stats.removed}）`,
      );
      return stats;
    } catch (err) {
      this._setCsvError(`导入 print_log.csv 失败：${err?.message || err}`);
      return null;
    }
  }

  _pollCsv() {
    if (this._stopped) return;
    const { csvPath } = this._paths();
    if (!existsSync(csvPath)) return;
    let stat;
    try {
      stat = statSync(csvPath);
    } catch {
      return;
    }
    if (stat.mtimeMs === this._lastMtimeMs && stat.size === this._lastSize) return;
    this._importCsvFromFile({ deleteMissing: true, reason: 'poll' });
  }

  _ensureOfflineFromCsv() {
    const { csvPath } = this._paths();
    if (!existsSync(csvPath)) return;
    try {
      const text = readFileSync(csvPath, 'utf8');
      const jobs = parseBambuCsv(text, { source: JOB_SOURCE });
      this._ensureOfflinePrintersForNames(jobs.map((j) => j.printerName));
    } catch (err) {
      this._setCsvError(`读取 CSV 机器名失败：${err?.message || err}`);
    }
  }

  _ensureOfflinePrintersForNames(names) {
    for (const name of new Set(names)) {
      if (!name) continue;
      const id = printerIdFor(name);
      if (this._printerState.has(id)) continue;
      const existing = this.store.getRow('printers', id);
      if (existing && !existing.deleted) {
        this._printerState.set(id, { ...existing.data, id });
        continue;
      }
      const rec = offlinePrinterRecord(name, { source: PRINTER_SOURCE_CSV });
      this._writePrinterNow(id, rec);
    }
  }

  /**
   * 导入 CSV 文本。
   * - source 缺省 'bambu-auto-notify'（整表自动导入）；手动上传缺省 'csv-upload'（只合并不删除）。
   * - deleteMissing=true 时，软删除来源为 bambu-auto-notify 且已不在 CSV 中的旧任务；不触碰其他来源。
   * @returns {{imported:number, inserted:number, updated:number, removed:number}}
   */
  importCsvText(text, { source = CSV_MERGE_SOURCE, deleteMissing = false } = {}) {
    this._ensureLoaded();
    const jobs = parseBambuCsv(text, { source });
    let inserted = 0;
    let updated = 0;
    const ids = new Set();
    for (const job of jobs) {
      ids.add(job.id);
      const existing = this.store.getRow('printJobs', job.id);
      if (existing && !existing.deleted && canonicalJSON(existing.data) === canonicalJSON(job)) continue;
      this.store.putLocalRecord('printJobs', job.id, job, { dirty: true });
      if (existing && !existing.deleted) updated += 1;
      else inserted += 1;
    }
    let removed = 0;
    if (deleteMissing) {
      const allJobs = this.store.getCollections().printJobs || [];
      for (const old of allJobs) {
        if (old.source !== JOB_SOURCE) continue;
        if (ids.has(old.id)) continue;
        this.store.deleteLocalRecord('printJobs', old.id, {});
        removed += 1;
      }
    }
    const at = nowIso(this._now());
    this._csvImportedAt = at;
    try {
      this.store.metaSet('printers_csv_imported_at', at);
    } catch {
      /* ignore */
    }
    // CSV 中出现的机器名至少生成离线记录（已有配置/MQTT 记录不会被覆盖）。
    this._ensureOfflinePrintersForNames(jobs.map((j) => j.printerName));
    return { imported: jobs.length, inserted, updated, removed };
  }

  // ---- MQTT ----

  _prepareMqtt() {
    const { configPath } = this._paths();
    if (!existsSync(configPath)) {
      this.logger?.info(`未找到 Bambu 配置文件：${configPath}（仅使用 CSV 数据）`);
      return [];
    }
    let parsed;
    try {
      // 只读解析；仅提取 printers[] 的 name/ip/access_code/serial；app_secret 等字段绝不保留或输出。
      parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      this._mqttError = '读取 Bambu config.json 失败（JSON 格式无效）';
      this.logger?.warn(this._mqttError);
      return [];
    }
    const list = Array.isArray(parsed?.printers) ? parsed.printers : [];
    const configs = [];
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const name = String(item.name ?? '').trim();
      const ip = String(item.ip ?? '').trim();
      const accessCode = String(item.access_code ?? '').trim();
      const serial = String(item.serial ?? '').trim();
      if (!name || !ip || !accessCode || !serial) continue;
      configs.push({ name, ip, accessCode, serial });
    }
    for (const cfg of configs) this._ensureConfigPrinter(cfg);
    return configs;
  }

  _ensureConfigPrinter(cfg) {
    const id = printerIdFor(cfg.name);
    const prev = this._printerState.get(id) || null;
    const serialPrefix = String(cfg.serial).slice(0, 3).toUpperCase();
    if (prev) {
      const next = {
        ...prev,
        id,
        name: cfg.name,
        model: prev.model || inferPrinterModel(cfg.name),
        serialPrefix: serialPrefix || prev.serialPrefix || '',
        source: PRINTER_SOURCE_MQTT,
      };
      if (!prev.connected && prev.state === 'offline') {
        next.state = 'offline';
        next.stateLabel = prev.lastSeen ? PRINTER_STATE_LABELS.offline : '未连接';
      }
      this._applyPrinterUpdate(id, next, { force: true });
    } else {
      const rec = offlinePrinterRecord(cfg.name, { serial: cfg.serial, source: PRINTER_SOURCE_MQTT });
      this._writePrinterNow(id, rec);
    }
  }

  _connectPrinter(cfg) {
    if (this._stopped) return;
    const id = printerIdFor(cfg.name);
    if (this._clients.has(id)) return;
    let client;
    client = this.createMqttClient({
      name: cfg.name,
      host: cfg.ip,
      port: 8883,
      username: 'bblp',
      password: cfg.accessCode,
      clientId: `rmmon-${sha1Hex(`${cfg.name}|${cfg.serial}|${Date.now()}|${Math.random()}`).slice(0, 16)}`,
      keepAliveSec: 60,
      pingIntervalMs: 30000,
      connectTimeoutMs: 6000,
      reconnectBaseMs: 10000,
      reconnectMaxMs: 120000,
      logger: this.logger,
      onConnect: () => {
        try {
          client.subscribe([{ topic: `device/${cfg.serial}/report`, qos: 0 }]);
        } catch {
          /* ignore */
        }
        this._handleMqttConnect(id, cfg.name);
      },
      onMessage: ({ payload }) => this._handleMqttMessage(id, cfg.name, payload),
      onDisconnect: () => this._handleMqttDisconnect(id, cfg.name),
    });
    this._clients.set(id, client);
    try {
      client.start();
    } catch (err) {
      this.logger?.warn(`${cfg.name} MQTT 启动失败：${err?.message || err}`);
    }
  }

  _handleMqttConnect(id, name) {
    if (this._stopped) return;
    const prev = this._printerState.get(id) || offlinePrinterRecord(name, { source: PRINTER_SOURCE_MQTT });
    const next = {
      ...prev,
      id,
      name,
      connected: true,
      state: 'unknown',
      stateLabel: stateLabelFor('unknown'),
      source: PRINTER_SOURCE_MQTT,
    };
    this._applyPrinterUpdate(id, next, { force: true });
  }

  _handleMqttMessage(id, name, payload) {
    if (this._stopped) return;
    let data;
    try {
      data = JSON.parse(Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload ?? ''));
    } catch {
      this.logger?.warn(`${name} MQTT 上报不是合法 JSON，已忽略`);
      return;
    }
    const prev = this._printerState.get(id) || null;
    const parsed = parseBambuReport(prev, data, this._now());
    if (!parsed) return;
    const next = {
      ...parsed,
      id,
      name: name || parsed.name || id,
      model: parsed.model || inferPrinterModel(name),
      serialPrefix: parsed.serialPrefix || '',
      source: PRINTER_SOURCE_MQTT,
    };
    this._applyPrinterUpdate(id, next);
  }

  _handleMqttDisconnect(id, name) {
    if (this._stopped) return;
    const prev = this._printerState.get(id);
    if (!prev) return;
    const next = offlinePrinterRecord(name || prev.name || id, {
      prev,
      model: prev.model,
      source: prev.source || PRINTER_SOURCE_MQTT,
    });
    next.serialPrefix = prev.serialPrefix || '';
    this._applyPrinterUpdate(id, next, { force: true });
  }
}

/** 仅测试/诊断：等待若干毫秒（带 unref 的定时器不会阻止进程退出）。 */
export async function waitFor(ms) {
  await delay(ms);
}
