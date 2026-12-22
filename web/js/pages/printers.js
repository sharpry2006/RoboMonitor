/* ==========================================================================
   打印机与制造 · Printers & Fabrication
   - 实时打印机卡片（局域网 MQTT 快照）
   - 打印任务历史（Bambu print_log.csv 导入 / 刷新）
   - QQ 机器人查询预览（/api/bot/query）
   Only this module owns `.prt-*` styles in css/pages/printers.css.
   ========================================================================== */

import { api } from '../api.js';
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { icon } from '../icons.js';
import { createLinkedTask, refreshData } from '../store.js';
import {
  avatarHTML, badgeHTML, copyText, emptyHTML, openModal, pageHead, ringHTML, toast,
} from '../ui.js';
import {
  escapeHTML, fmtDateTime, fmtGrams, fmtMinutes, fmtNumber, fmtShortDate, fmtTime, formatBytes,
  relativeTime,
} from '../utils.js';

const PAGE_SIZE = 12;
const RESULT_FILTERS = ['全部', '完成', '失败', '已结束', '打印中'];
const CSV_HEADERS = ['机器名称', '任务名称', '开始时间', '完成时间', '结果'];
const CSV_HEADER_LINE = CSV_HEADERS.join(',');

const STATE_META = {
  printing: { label: '打印中', tone: 'accent', icon: 'activity', color: 'var(--accent)' },
  paused: { label: '已暂停', tone: 'warning', icon: 'pause', color: 'var(--warning)' },
  idle: { label: '空闲', tone: 'neutral', icon: 'circle', color: 'var(--text-3)' },
  finished: { label: '已完成', tone: 'success', icon: 'checkCircle', color: 'var(--success)' },
  failed: { label: '故障', tone: 'danger', icon: 'alert', color: 'var(--danger)' },
  preparing: { label: '准备中', tone: 'violet', icon: 'sparkles', color: 'var(--violet)' },
  offline: { label: '离线', tone: 'neutral', icon: 'power', color: 'var(--text-3)' },
  unknown: { label: '未知', tone: 'neutral', icon: 'info', color: 'var(--text-3)' },
};

const RESULT_META = {
  完成: { tone: 'success', icon: 'checkCircle' },
  失败: { tone: 'danger', icon: 'xCircle' },
  已结束: { tone: 'neutral', icon: 'circle' },
  打印中: { tone: 'accent', icon: 'activity' },
};

const SOURCE_LABELS = {
  'bambu-mqtt': '局域网 MQTT',
  'bambu-csv': 'CSV 离线快照',
  'bambu-auto-notify': 'Bambu 自动导入',
  'csv-upload': 'CSV 手动导入',
  bridge: '外部桥接上报',
};

/* --------------------------------------------------------------------------
   Module state — survives rm:data re-renders (filters, bot reply, busy flags)
   -------------------------------------------------------------------------- */

const filters = { query: '', result: '全部', printer: '全部', page: 1, chartMode: 'donut' };

let activeRoot = null;
let activeCtx = null;
let searchTimer = 0;
let importModal = null;
let refreshBusy = false;
let botBusy = false;
let botState = null;
let botError = '';

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function isNum(value) {
  return value !== null && value !== undefined && value !== ''
    && Number.isFinite(Number(value));
}

function numberOr(value, fallback) {
  return isNum(value) ? Number(value) : fallback;
}

function sourceLabel(source) {
  const key = text(source).trim();
  if (!key) return '未知来源';
  return SOURCE_LABELS[key] || key;
}

function sourceIcon(source) {
  const key = text(source).trim();
  if (key === 'bambu-mqtt') return 'wifi';
  if (key === 'bambu-auto-notify' || key === 'bambu-csv' || key === 'csv-upload') return 'file';
  return 'link';
}

function printOwnerMember(job) {
  const name = text(job?.ownerName).trim();
  const sid = text(job?.studentId).trim();
  const members = asList(activeCtx?.data?.members);
  if (name) {
    const byName = members.find((member) => member && text(member.name).trim() === name);
    if (byName) return byName;
  }
  if (sid) {
    const bySid = members.find((member) => member && text(member.studentId).trim() === sid);
    if (bySid) return bySid;
  }
  return null;
}

function existingPrintJobTask(job) {
  const id = text(job?.id).trim();
  if (!id) return null;
  const tasks = asList(activeCtx?.data?.tasks);
  return tasks.find((task) => task
    && task.source === 'printJob'
    && String(task.sourceId || '') === id
    && task.status !== '已完成') || null;
}

function hasActiveFilters() {
  return filters.query.trim() !== '' || filters.result !== '全部' || filters.printer !== '全部';
}

function splitDuration(total) {
  const n = Math.max(0, Math.round(Number(total) || 0));
  if (n < 60) return { value: String(n), unit: '分钟' };
  const h = Math.floor(n / 60);
  const m = n % 60;
  return { value: String(h), unit: m ? `小时 ${m} 分` : '小时' };
}

/* --------------------------------------------------------------------------
   Printer view model
   -------------------------------------------------------------------------- */

function printerView(printer) {
  const connected = Boolean(printer?.connected);
  const rawState = text(printer?.state).trim() || 'unknown';
  let state = STATE_META[rawState] ? rawState : 'unknown';
  if (!connected) state = 'offline';
  const meta = STATE_META[state];
  const awaiting = connected && state === 'unknown';
  const label = awaiting ? '待上报' : meta.label;

  let connLabel = '离线';
  let connTone = 'var(--text-3)';
  let pulse = false;
  if (connected) {
    if (awaiting) {
      connLabel = '已连接 · 待上报';
      connTone = 'var(--accent)';
      pulse = true;
    } else {
      connLabel = '在线';
      connTone = 'var(--success)';
      pulse = state === 'printing' || state === 'preparing';
    }
  }

  return {
    state,
    meta,
    label,
    awaiting,
    connected,
    connLabel,
    connTone,
    pulse,
    pct: isNum(printer?.percentage) ? Math.min(100, Math.max(0, Math.round(Number(printer.percentage)))) : null,
    remain: printer?.remainingMinutes,
    tone: awaiting ? 'var(--accent)' : meta.color,
  };
}

function issuesHTML(printer, state) {
  const issues = asList(printer?.issues).map((item) => {
    if (typeof item === 'string') return { message: item.trim(), code: '', source: '' };
    if (!item || typeof item !== 'object') return null;
    return {
      message: text(item.message).trim(),
      code: text(item.code).trim(),
      source: text(item.source).trim(),
    };
  }).filter((item) => item && (item.message || item.code));
  if (!issues.length) return '';

  const shown = issues.slice(0, 2);
  const rest = issues.length - shown.length;
  const danger = state === 'failed';
  const rows = shown.map((issue) => {
    const message = issue.message || issue.code || '未知问题';
    const code = issue.code && !message.includes(issue.code) ? issue.code : '';
    return `<div class="prt-issue" role="listitem">${issue.source ? `<span class="prt-issue-src" title="告警来源：${escapeHTML(issue.source)}">${escapeHTML(issue.source === 'hms' ? 'HMS' : issue.source === 'print_error' ? '设备' : issue.source)}</span>` : ''}<span class="prt-issue-msg">${escapeHTML(message)}</span>${code ? `<code class="prt-issue-code">${escapeHTML(code)}</code>` : ''}</div>`;
  }).join('');

  return `<div class="prt-issues${danger ? ' is-danger' : ''}" role="list" aria-label="设备告警，共 ${issues.length} 条">
    <div class="prt-issues-head">${icon('alert', 13)}<span>设备告警</span><span class="prt-issues-count">${issues.length}</span></div>
    ${rows}
    ${rest > 0 ? `<div class="prt-issue-more">另有 ${rest} 条告警未展开</div>` : ''}
  </div>`;
}

function printerCardHTML(printer) {
  const v = printerView(printer);
  const name = text(printer?.name).trim() || '未命名打印机';
  const model = text(printer?.model).trim();
  const serial = text(printer?.serialPrefix).trim();
  const metaBits = [];
  if (model) metaBits.push(model);
  if (serial) metaBits.push(`SN ${serial}`);
  const taskName = text(printer?.taskName).trim();
  const lastSeen = printer?.lastSeen;
  const seenText = lastSeen ? relativeTime(lastSeen) : '—';
  const seenTitle = lastSeen ? `最后上报：${fmtDateTime(lastSeen, { year: true })}` : '暂无上报记录';
  const source = text(printer?.source).trim();
  const deviceId = text(printer?.id).trim();
  const remainText = isNum(v.remain) ? fmtMinutes(v.remain) : '—';
  const pctText = v.pct === null ? '--' : `${v.pct}<small>%</small>`;

  return `<article class="prt-card" data-state="${escapeHTML(v.state)}" style="--prt-tone:${v.tone}">
    <header class="prt-card-head">
      <div class="prt-machine-wrap">
        <span class="prt-machine">${icon('printer', 19)}</span>
        <div class="prt-id">
          <h3 class="prt-name" title="${escapeHTML(name)}">${escapeHTML(name)}</h3>
          <div class="prt-model" title="${escapeHTML(metaBits.join(' · ') || '型号未上报')}">${metaBits.length ? escapeHTML(metaBits.join(' · ')) : '型号未上报'}</div>
        </div>
      </div>
      ${badgeHTML(v.label, v.meta.tone, v.awaiting ? 'info' : v.meta.icon)}
    </header>
    <div class="prt-connrow">
      <span class="prt-conn" style="--prt-conn:${v.connTone}"><i class="prt-conn-dot${v.pulse ? ' is-pulse' : ''}"></i>${escapeHTML(v.connLabel)}</span>
      <span class="prt-lastseen" title="${escapeHTML(seenTitle)}">${icon('clock', 12)}最后上报 ${escapeHTML(seenText)}</span>
    </div>
    <div class="prt-taskbox">
      <div class="prt-tasklabel">${icon('cube', 12)}当前任务</div>
      <div class="prt-current-task${taskName ? '' : ' is-empty'}" title="${escapeHTML(taskName || '暂无任务')}">${taskName ? escapeHTML(taskName) : '暂无任务'}</div>
    </div>
    <div class="prt-printbox">
      <div class="prt-pctrow">
        <span class="prt-pct${v.pct === null ? ' is-null' : ''}">${pctText}</span>
        <span class="prt-remain">${icon('clock', 12)}剩余 ${escapeHTML(remainText)}</span>
      </div>
      <div class="prt-bar${v.pct === null ? ' is-empty' : ''}${v.state === 'printing' ? ' is-live' : ''}" role="progressbar" aria-label="${escapeHTML(name)} 打印进度" aria-valuemin="0" aria-valuemax="100"${v.pct === null ? '' : ` aria-valuenow="${v.pct}"`}><i style="width:${v.pct ?? 0}%"></i></div>
    </div>
    ${issuesHTML(printer, v.state)}
    <footer class="prt-cardfoot">
      <span class="prt-src" title="数据来源：${escapeHTML(source || '未知')}">${icon(sourceIcon(source), 12)}${escapeHTML(sourceLabel(source))}</span>
      ${deviceId ? `<span class="prt-deviceid" title="设备记录 ID：${escapeHTML(deviceId)}">${escapeHTML(deviceId)}</span>` : ''}
    </footer>
  </article>`;
}

/* --------------------------------------------------------------------------
   Data source bar
   -------------------------------------------------------------------------- */

function factHTML(label, value, tone, title) {
  const dot = tone === 'ok' ? 'success' : tone === 'warn' ? 'warning' : tone === 'bad' ? 'danger' : '';
  return `<div class="prt-fact"${title ? ` title="${escapeHTML(title)}"` : ''}>
    <div class="prt-fact-label">${escapeHTML(label)}</div>
    <div class="prt-fact-value${tone ? ` is-${tone}` : ''}"><span class="dot ${dot}"></span><span class="prt-fact-text">${escapeHTML(value)}</span></div>
  </div>`;
}

function sourceBarHTML(ctx) {
  const st = ctx.status?.printers || {};
  const settings = ctx.localSettings || {};
  const local = (ctx.state?.mode || 'local') !== 'server';
  const printers = ctx.summary?.printers || {};
  const items = asList(printers.items);
  const total = numberOr(printers.total, items.length);
  const online = numberOr(printers.online, items.filter((p) => p && p.connected).length);
  const mqttEnabled = st.mqttEnabled === undefined ? Boolean(settings.bambuMqttEnabled) : Boolean(st.mqttEnabled);
  const csvExists = st.csvExists === true;
  const configExists = st.configExists === true;
  const dataDir = text(st.dataDir).trim() || text(settings.bambuDataDir).trim() || '未配置';
  const csvPath = text(st.csvPath).trim();
  const configPath = text(st.configPath).trim();
  const importedAt = st.csvImportedAt;
  const lastError = text(st.lastError).trim();
  const importedValue = importedAt ? relativeTime(importedAt) : '尚未导入';
  const importedTitle = importedAt ? `最后导入：${fmtDateTime(importedAt, { year: true })}` : '尚未导入 CSV';

  const mqttValue = mqttEnabled ? `已启用 · ${online}/${total} 在线` : '已关闭';
  const mqttTone = mqttEnabled ? (online > 0 ? 'ok' : 'warn') : 'off';

  const facts = [
    factHTML('CSV 日志', csvExists ? '已就绪' : '文件缺失', csvExists ? 'ok' : 'warn', csvPath ? `CSV 路径：${csvPath}` : 'CSV 路径未提供'),
    factHTML('MQTT 采集', mqttValue, mqttTone, mqttEnabled ? '局域网 MQTT 已启用，实时状态来自设备上报' : 'MQTT 采集已关闭'),
    factHTML('打印机配置', configExists ? '已找到' : '文件缺失', configExists ? 'ok' : 'warn', configPath ? `配置文件：${configPath}` : '配置文件路径未提供'),
    factHTML('最后导入', importedValue, importedAt ? '' : 'warn', importedTitle),
  ].join('');

  const notices = [];
  if (lastError) {
    notices.push(`<div class="notice danger prt-source-notice">${icon('alert', 16)}<div><strong>数据源异常</strong>：${escapeHTML(lastError)}</div></div>`);
  }
  if (!csvExists) {
    notices.push(`<div class="notice warning prt-source-notice">${icon('alert', 16)}<div><strong>未找到 print_log.csv</strong>${csvPath ? `（<code class="prt-code">${escapeHTML(csvPath)}</code>）` : ''}。自动导入已跳过，可手动导入 CSV 或前往设置检查数据目录。</div></div>`);
  }
  if (!mqttEnabled) {
    notices.push(`<div class="notice warning prt-source-notice">${icon('wifi', 16)}<div><strong>MQTT 采集已关闭</strong>：实时状态可能不是最新，可在设置中重新开启 Bambu MQTT。</div></div>`);
  } else if (local && total > 0 && online === 0) {
    notices.push(`<div class="notice warning prt-source-notice">${icon('wifi', 16)}<div><strong>暂无在线打印机</strong>：MQTT 已启用，但还没有设备连上；请确认打印机与电脑处于同一局域网。</div></div>`);
  }
  if (!local) {
    notices.push(`<div class="notice accent prt-source-notice">${icon('server', 16)}<div>当前为服务器模式，打印机实时快照来自同步或外部桥接上报。</div></div>`);
  }

  return `<section class="prt-source card" aria-label="打印机数据源状态">
    <div class="prt-source-top">
      <div class="prt-source-brand">
        <span class="prt-source-glyph">${icon('database', 18)}</span>
        <div class="prt-source-text">
          <div class="prt-source-title">数据源<span class="prt-source-mode">${local ? '本地模式' : '服务器模式'}</span></div>
          <div class="prt-source-sub">${local ? '实时状态来自局域网 MQTT；打印历史由数据目录中的 print_log.csv 自动导入。' : '实时快照来自同步或外部桥接上报；打印历史来自同步的 printJobs 记录。'}</div>
        </div>
      </div>
      <div class="prt-source-actions">
        <button class="btn subtle sm${refreshBusy ? ' is-loading' : ''}" type="button" data-action="refresh" data-idle="立即刷新"${refreshBusy ? ' disabled' : ''}>${icon('refresh', 14)}<span class="prt-btn-label">${refreshBusy ? '刷新中…' : '立即刷新'}</span></button>
        <button class="btn ghost sm" type="button" data-action="settings">${icon('settings', 14)}前往设置${icon('chevronRight', 12)}</button>
      </div>
    </div>
    <div class="prt-facts">${facts}</div>
    <div class="prt-pathrow">
      <span class="prt-pathlabel">${icon('folder', 13)}数据目录</span>
      <code class="prt-path" title="${escapeHTML(dataDir)}">${escapeHTML(dataDir)}</code>
      <button class="icon-btn sm prt-copy" type="button" data-action="copy-path" data-path="${escapeHTML(dataDir)}" title="复制数据目录" aria-label="复制数据目录"${dataDir === '未配置' ? ' disabled' : ''}>${icon('copy', 13)}</button>
    </div>
    ${notices.length ? `<div class="prt-source-notices">${notices.join('')}</div>` : ''}
  </section>`;
}

/* --------------------------------------------------------------------------
   KPI strip
   -------------------------------------------------------------------------- */

function kpiStats(ctx) {
  const printers = ctx.summary?.printers || {};
  const jobs = ctx.summary?.printJobs || {};
  const pItems = asList(printers.items);
  const jItems = asList(jobs.items);

  const total = numberOr(printers.total, pItems.length);
  const online = numberOr(printers.online, pItems.filter((p) => p && p.connected).length);
  const printing = numberOr(printers.printing, pItems.filter((p) => p && p.state === 'printing').length);
  const paused = pItems.filter((p) => p && p.connected && p.state === 'paused').length;
  const idle = pItems.filter((p) => p && p.connected && p.state === 'idle').length;
  const offline = Math.max(0, total - online);

  const durations = jItems.map((job) => job?.durationMinutes).filter(isNum).map(Number);
  const avgMinutes = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;
  const materialCount = jItems.filter((job) => isNum(job?.materialGrams)).length;

  const totalJobs = numberOr(jobs.total, jItems.length);
  const done = numberOr(jobs.done, 0);
  const failed = numberOr(jobs.failed, 0);
  const ended = numberOr(jobs.ended, 0);
  const printingJobs = numberOr(jobs.printing, 0);
  const finished = done + failed + ended;
  const rate = Math.max(0, Math.min(100, Math.round(numberOr(jobs.successRate, finished ? (done / finished) * 100 : 0))));

  return {
    total, online, printing, paused, idle, offline,
    avgMinutes, materialCount, totalJobs, done, failed, ended, printingJobs, finished, rate,
    totalMinutes: numberOr(jobs.totalMinutes, 0),
    totalGrams: numberOr(jobs.totalGrams, 0),
  };
}

function kpiCardHTML({ tone, iconName, label, value, unit, sub }) {
  return `<article class="prt-kpi" style="--tone:${tone}">
    <div class="prt-kpi-head"><span class="prt-kpi-ico">${icon(iconName, 14)}</span><span class="prt-kpi-label">${escapeHTML(label)}</span></div>
    <div class="prt-kpi-value">${escapeHTML(value)}${unit ? `<small>${escapeHTML(unit)}</small>` : ''}</div>
    <div class="prt-kpi-sub" title="${escapeHTML(sub)}">${escapeHTML(sub)}</div>
  </article>`;
}

function kpisHTML(ctx) {
  const k = kpiStats(ctx);
  const rateTone = !k.finished ? '' : k.rate >= 80 ? 'success' : k.rate >= 50 ? 'warning' : 'danger';
  const rateColor = rateTone ? `var(--${rateTone})` : 'var(--accent)';
  const duration = splitDuration(k.totalMinutes);
  const grams = fmtNumber(k.totalGrams, 1);

  const cards = [
    kpiCardHTML({
      tone: 'var(--accent)', iconName: 'wifi', label: '在线打印机', value: String(k.online), unit: `/ ${k.total} 台`,
      sub: k.total ? (k.offline > 0 ? `${k.offline} 台离线 · 共 ${k.total} 台` : `全部 ${k.total} 台在线`) : '尚未发现打印机',
    }),
    kpiCardHTML({
      tone: 'var(--violet)', iconName: 'activity', label: '正在打印', value: String(k.printing), unit: '台',
      sub: k.total ? `已暂停 ${k.paused} 台 · 空闲 ${k.idle} 台` : '等待设备上报',
    }),
    kpiCardHTML({
      tone: 'var(--cyan)', iconName: 'list', label: '打印任务', value: fmtNumber(k.totalJobs), unit: '次',
      sub: `完成 ${k.done} · 失败 ${k.failed} · 已结束 ${k.ended}`,
    }),
    `<article class="prt-kpi prt-kpi-rate" style="--tone:${rateColor}">
      <div class="prt-kpi-head"><span class="prt-kpi-ico">${icon('target', 14)}</span><span class="prt-kpi-label">打印成功率</span></div>
      <div class="prt-kpi-ratebody">
        ${ringHTML(k.rate, { size: 64, stroke: 6, tone: rateTone, ariaLabel: `打印成功率 ${k.rate}%` })}
        <div class="prt-kpi-ratemeta">
          <div class="prt-kpi-rateline"><b>${k.done}</b> 次完成</div>
          <div class="prt-kpi-rateline dim">已结束 ${k.finished} 次</div>
        </div>
      </div>
    </article>`,
    kpiCardHTML({
      tone: 'var(--amber)', iconName: 'clock', label: '累计耗时', value: duration.value, unit: duration.unit,
      sub: k.avgMinutes !== null ? `平均每次 ${fmtMinutes(k.avgMinutes)}` : '暂无耗时记录',
    }),
    kpiCardHTML({
      tone: 'var(--pink)', iconName: 'layers', label: '累计耗材', value: grams, unit: 'g',
      sub: k.materialCount ? `${k.materialCount} 条任务记录了耗材` : '暂无耗材记录',
    }),
  ];

  return `<section class="prt-kpis" aria-label="打印关键指标">${cards.join('')}</section>`;
}

/* --------------------------------------------------------------------------
   Real-time printer cards
   -------------------------------------------------------------------------- */

function fleetHTML(ctx) {
  const summary = ctx.summary?.printers || {};
  const items = asList(summary.items);
  const total = numberOr(summary.total, items.length);
  const online = numberOr(summary.online, items.filter((p) => p && p.connected).length);
  const printing = numberOr(summary.printing, items.filter((p) => p && p.state === 'printing').length);
  const paused = items.filter((p) => p && p.connected && p.state === 'paused').length;

  const body = items.length
    ? `<div class="prt-grid">${items.map(printerCardHTML).join('')}</div>`
    : `<div class="card prt-empty">${emptyHTML({
      iconName: 'printer',
      title: '尚未发现打印机',
      text: '请确认数据目录中存在 config.json 与 print_log.csv，并在设置中开启 Bambu MQTT 采集；也可以先手动导入 CSV 查看离线记录。',
      action: `<div class="prt-empty-actions"><button class="btn subtle" type="button" data-action="refresh" data-idle="立即刷新">${icon('refresh', 15)}<span class="prt-btn-label">立即刷新</span></button><button class="btn primary" type="button" data-action="import">${icon('upload', 15)}导入 CSV</button><button class="btn ghost" type="button" data-action="settings">${icon('settings', 15)}前往设置</button></div>`,
    })}</div>`;

  return `<section class="prt-section" aria-labelledby="prt-fleet-title">
    <div class="section-head">
      <div>
        <div class="section-title" id="prt-fleet-title">${icon('printer', 17)}实时打印机</div>
        <div class="section-sub">拓竹局域网 MQTT 实时快照 · 页面每 30 秒自动同步</div>
      </div>
      <div class="prt-fleet-summary">
        <span class="prt-summary-pill"><span class="dot ${online > 0 ? 'success' : 'neutral'}"></span>在线 <b>${online}</b> / 共 <b>${total}</b> 台</span>
        <span class="prt-summary-pill"><span class="dot accent"></span>正在打印 <b>${printing}</b></span>
        ${paused ? `<span class="prt-summary-pill"><span class="dot warning"></span>已暂停 <b>${paused}</b></span>` : ''}
      </div>
    </div>
    ${body}
  </section>`;
}

/* --------------------------------------------------------------------------
   Print job records — model / toolbar / rows / pagination
   -------------------------------------------------------------------------- */

function jobResultMeta(result) {
  return RESULT_META[result] || { tone: 'neutral', icon: 'info' };
}

function durationCell(value) {
  if (!isNum(value)) return '<span class="prt-none">—</span>';
  return escapeHTML(fmtMinutes(value));
}

function gramsCell(value) {
  if (!isNum(value)) return '<span class="prt-none">—</span>';
  return escapeHTML(fmtGrams(value));
}

function jobsModel(ctx) {
  const summary = ctx.summary?.printJobs || {};
  const all = asList(summary.items)
    .filter((job) => job && typeof job === 'object')
    .slice()
    .sort((a, b) => text(b.startedAt).localeCompare(text(a.startedAt)));

  const tokens = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = all.filter((job) => {
    if (filters.result !== '全部' && text(job.result) !== filters.result) return false;
    const printerName = text(job.printerName).trim() || '未标注打印机';
    if (filters.printer !== '全部' && printerName !== filters.printer) return false;
    if (tokens.length) {
      const hay = [job.taskName, job.ownerName, job.studentId, job.printerName]
        .map(text).join(' ').toLowerCase();
      if (!tokens.every((token) => hay.includes(token))) return false;
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filters.page) || 1), totalPages);
  filters.page = page;
  const start = (page - 1) * PAGE_SIZE;

  return {
    summary, all, filtered, totalPages, page, start,
    rows: filtered.slice(start, start + PAGE_SIZE),
  };
}

function jobRowHTML(job) {
  const taskName = text(job.taskName).trim();
  const printerName = text(job.printerName).trim();
  const ownerName = text(job.ownerName).trim();
  const studentId = text(job.studentId).trim();
  const result = text(job.result).trim() || '未知';
  const meta = jobResultMeta(result);
  const source = text(job.source).trim();
  const startedTitle = job.startedAt ? fmtDateTime(job.startedAt, { year: true }) : '未知开始时间';
  const failed = result === '失败';
  const linkedTask = failed ? existingPrintJobTask(job) : null;
  const actionCell = failed
    ? (linkedTask
      ? `<button type="button" class="btn subtle sm prt-job-totask is-done" data-action="job-to-task" data-job-id="${escapeHTML(text(job.id))}" disabled title="已转待办：${escapeHTML(linkedTask.title || '')}">${icon('checkCircle', 12)}已转待办</button>`
      : `<button type="button" class="btn subtle sm prt-job-totask" data-action="job-to-task" data-job-id="${escapeHTML(text(job.id))}" title="为失败任务创建待办">${icon('kanban', 12)}转待办</button>`)
    : '<span class="prt-none">—</span>';

  let owner;
  if (ownerName) {
    owner = `<span class="prt-owner">${avatarHTML(ownerName, { size: 'sm' })}<span class="prt-owner-text"><span class="prt-owner-name" title="${escapeHTML(ownerName)}">${escapeHTML(ownerName)}</span>${studentId ? `<span class="prt-owner-sid" title="学号 ${escapeHTML(studentId)}">${escapeHTML(studentId)}</span>` : ''}</span></span>`;
  } else if (studentId) {
    owner = `<span class="prt-owner prt-owner-plain"><span class="prt-owner-text"><span class="prt-owner-sid">${escapeHTML(studentId)}</span></span></span>`;
  } else {
    owner = `<span class="prt-owner-empty" title="任务名中未解析到学号与姓名">${icon('users', 13)}未识别</span>`;
  }

  return `<tr>
    <td class="prt-cell-when"><div class="prt-when" title="${escapeHTML(startedTitle)}"><span class="prt-when-date">${escapeHTML(fmtShortDate(job.startedAt))}</span><span class="prt-when-time">${escapeHTML(fmtTime(job.startedAt))}</span></div></td>
    <td class="prt-cell-printer"><span class="prt-job-printer" title="${escapeHTML(printerName || '未知打印机')}">${icon('printer', 13)}<span class="prt-job-printer-name">${escapeHTML(printerName || '—')}</span></span></td>
    <td class="prt-cell-task"><div class="prt-job-name${taskName ? '' : ' is-empty'}" title="${escapeHTML(taskName || '未命名任务')}">${escapeHTML(taskName || '未命名任务')}</div></td>
    <td class="prt-cell-owner">${owner}</td>
    <td class="prt-cell-result">${badgeHTML(result, meta.tone, meta.icon)}</td>
    <td class="prt-cell-num prt-cell-dur">${durationCell(job.durationMinutes)}</td>
    <td class="prt-cell-num prt-cell-est">${durationCell(job.estimatedMinutes)}</td>
    <td class="prt-cell-num prt-cell-mat">${gramsCell(job.materialGrams)}</td>
    <td class="prt-cell-source"><span class="tag prt-src-tag" title="来源：${escapeHTML(source || '未知')}">${icon(sourceIcon(source), 11)}<span class="prt-src-tag-text">${escapeHTML(sourceLabel(source))}</span></span></td>
    <td class="prt-cell-act">${actionCell}</td>
  </tr>`;
}

function pageItems(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const wanted = new Set([1, total, current - 1, current, current + 1]);
  const nums = [...wanted].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (const n of nums) {
    if (prev && n - prev > 1) out.push('…');
    out.push(n);
    prev = n;
  }
  return out;
}

function pagerHTML(page, totalPages) {
  const items = pageItems(page, totalPages);
  const buttons = items.map((item) => {
    if (item === '…') return '<span class="prt-page-ellipsis" aria-hidden="true">…</span>';
    const active = item === page;
    return `<button type="button" class="prt-page-btn${active ? ' is-active' : ''}" data-page="${item}" aria-label="第 ${item} 页"${active ? ' aria-current="page"' : ''}>${item}</button>`;
  }).join('');
  return `<button type="button" class="prt-page-btn prt-page-arrow" data-page="${page - 1}" aria-label="上一页"${page <= 1 ? ' disabled' : ''}>${icon('chevronLeft', 14)}</button>${buttons}<button type="button" class="prt-page-btn prt-page-arrow" data-page="${page + 1}" aria-label="下一页"${page >= totalPages ? ' disabled' : ''}>${icon('chevronRight', 14)}</button>`;
}

function jobsBodyHTML(ctx) {
  const m = jobsModel(ctx);

  if (!m.all.length) {
    return `<div class="prt-jobs-empty">${emptyHTML({
      iconName: 'printer',
      title: '还没有打印任务记录',
      text: '导入 Bambu 打印日志 CSV 后，任务记录会出现在这里；也可以点击“刷新 CSV”重新读取数据目录。',
      action: `<div class="prt-empty-actions"><button class="btn primary" type="button" data-action="import">${icon('upload', 15)}导入 CSV</button><button class="btn subtle" type="button" data-action="refresh" data-idle="刷新 CSV">${icon('refresh', 15)}<span class="prt-btn-label">刷新 CSV</span></button></div>`,
    })}</div>`;
  }

  if (!m.filtered.length) {
    return `<div class="prt-jobs-empty">${emptyHTML({
      iconName: 'search',
      title: '没有匹配的打印任务',
      text: '换个关键词，或调整结果与打印机筛选后再试。',
      action: `<button class="btn subtle" type="button" data-action="clear-filters">${icon('rotate', 14)}清除全部筛选</button>`,
    })}</div>`;
  }

  const summary = m.summary || {};
  const total = numberOr(summary.total, m.all.length);
  const done = numberOr(summary.done, 0);
  const failed = numberOr(summary.failed, 0);
  const ended = numberOr(summary.ended, 0);
  const printing = numberOr(summary.printing, 0);
  const filteredMinutes = m.filtered.reduce((acc, job) => acc + (isNum(job.durationMinutes) ? Number(job.durationMinutes) : 0), 0);
  const filteredGrams = m.filtered.reduce((acc, job) => acc + (isNum(job.materialGrams) ? Number(job.materialGrams) : 0), 0);
  const from = m.start + 1;
  const to = m.start + m.rows.length;
  const pager = m.totalPages > 1
    ? `<nav class="prt-pager" aria-label="打印任务分页">${pagerHTML(m.page, m.totalPages)}</nav>`
    : '';

  return `<div class="table-wrap prt-table-wrap">
      <table class="table prt-table">
        <caption class="prt-sr-only">打印任务记录，按开始时间倒序排列</caption>
        <colgroup>
          <col class="prt-col-when"><col class="prt-col-printer"><col><col class="prt-col-owner"><col class="prt-col-result"><col class="prt-col-dur"><col class="prt-col-est"><col class="prt-col-mat"><col class="prt-col-src"><col class="prt-col-act">
        </colgroup>
        <thead>
          <tr>
            <th scope="col">开始时间</th>
            <th scope="col">打印机</th>
            <th scope="col">任务名</th>
            <th scope="col">负责人</th>
            <th scope="col">结果</th>
            <th scope="col" class="prt-col-num">耗时</th>
            <th scope="col" class="prt-col-num">预估</th>
            <th scope="col" class="prt-col-num">耗材</th>
            <th scope="col">来源</th>
            <th scope="col" class="prt-col-act">操作</th>
          </tr>
        </thead>
        <tbody>${m.rows.map(jobRowHTML).join('')}</tbody>
      </table>
    </div>
    <div class="prt-jobs-foot">
      <div class="prt-jobs-stats">
        <div class="prt-jobs-statline">全部 <b>${total}</b> 条任务<span class="prt-stat-sep">·</span><span class="prt-stat-done">完成 <b>${done}</b></span><span class="prt-stat-sep">·</span><span class="prt-stat-fail">失败 <b>${failed}</b></span><span class="prt-stat-sep">·</span><span>已结束 <b>${ended}</b></span><span class="prt-stat-sep">·</span><span class="prt-stat-live">打印中 <b>${printing}</b></span></div>
        <div class="prt-jobs-statline">当前第 <b>${from}–${to}</b> 条<span class="prt-stat-sep">·</span>筛选后 <b>${m.filtered.length}</b> 条<span class="prt-stat-sep">·</span>耗时 <b>${escapeHTML(fmtMinutes(filteredMinutes))}</b><span class="prt-stat-sep">·</span>耗材 <b>${escapeHTML(fmtGrams(filteredGrams))}</b></div>
      </div>
      ${pager}
    </div>`;
}

function jobsToolbarHTML(ctx) {
  const j = ctx.summary?.printJobs || {};
  const items = asList(j.items);
  const counts = {
    全部: numberOr(j.total, items.length),
    完成: numberOr(j.done, 0),
    失败: numberOr(j.failed, 0),
    已结束: numberOr(j.ended, 0),
    打印中: numberOr(j.printing, 0),
  };

  const printerCounts = new Map();
  for (const job of items) {
    const name = text(job?.printerName).trim() || '未标注打印机';
    printerCounts.set(name, (printerCounts.get(name) || 0) + 1);
  }
  if (filters.printer !== '全部' && !printerCounts.has(filters.printer)) filters.printer = '全部';
  const options = [...printerCounts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([name, count]) => `<option value="${escapeHTML(name)}"${name === filters.printer ? ' selected' : ''}>${escapeHTML(name)}（${count}）</option>`)
    .join('');

  const chips = RESULT_FILTERS.map((value) => `<button type="button" class="chip${value === filters.result ? ' active' : ''}" data-result="${escapeHTML(value)}" aria-pressed="${value === filters.result}">${escapeHTML(value)}<span class="prt-chip-count">${counts[value]}</span></button>`).join('');

  return `<div class="prt-jobs-toolbar">
    <div class="search-field prt-search">${icon('search', 15)}<input class="input" id="prt-search" type="search" value="${escapeHTML(filters.query)}" placeholder="搜索任务名 / 负责人 / 打印机" autocomplete="off" spellcheck="false" aria-label="搜索打印任务"></div>
    <div class="filter-bar prt-result-chips" role="group" aria-label="按结果筛选">${chips}</div>
    <label class="prt-printer-filter">${icon('printer', 14)}<select class="select" data-role="printer-filter" aria-label="按打印机筛选"><option value="全部"${filters.printer === '全部' ? ' selected' : ''}>全部打印机</option>${options}</select></label>
    <button type="button" class="btn ghost sm prt-reset" data-action="clear-filters"${hasActiveFilters() ? '' : ' hidden'}>${icon('rotate', 13)}重置</button>
  </div>`;
}

function jobsChartsHTML(ctx) {
  const j = ctx.summary?.printJobs || {};
  const slices = [
    { key: '完成', label: '完成', value: numberOr(j.done, 0), color: 'var(--success)', legendValue: `${numberOr(j.done, 0)} 次` },
    { key: '失败', label: '失败', value: numberOr(j.failed, 0), color: 'var(--danger)', legendValue: `${numberOr(j.failed, 0)} 次` },
    { key: '已结束', label: '已结束', value: numberOr(j.ended, 0), color: 'var(--text-3)', legendValue: `${numberOr(j.ended, 0)} 次` },
    { key: '打印中', label: '打印中', value: numberOr(j.printing, 0), color: 'var(--accent)', legendValue: `${numberOr(j.printing, 0)} 次` },
  ];
  const byPrinter = new Map();
  for (const job of asList(j.items)) {
    const name = text(job?.printerName).trim() || '未标注';
    if (!byPrinter.has(name)) byPrinter.set(name, { done: 0, fail: 0 });
    const entry = byPrinter.get(name);
    if (job.result === '完成') entry.done += 1;
    else if (job.result === '失败' || job.result === '已结束') entry.fail += 1;
  }
  const groups = [...byPrinter.keys()].slice(0, 6).map((name) => ({ key: name, label: name.slice(0, 7) }));
  const series = [
    { key: 'done', label: '完成', color: 'var(--success)', values: groups.map((g) => byPrinter.get(g.key)?.done || 0), format: (v) => `${v} 次` },
    { key: 'fail', label: '失败/结束', color: 'var(--danger)', values: groups.map((g) => byPrinter.get(g.key)?.fail || 0), format: (v) => `${v} 次` },
  ];
  const activeResult = filters.result === '全部' ? '' : filters.result;
  return `<div class="widget-grid" style="margin-bottom:12px" data-prt-charts>
    <article class="card pad viz-card" data-span="5">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('pieChart', 15)}打印结果分布</div><div class="card-sub">点击扇区或图例按结果筛选下方任务</div></div>
        <div class="segmented sm"><button type="button" class="seg-btn ${filters.chartMode === 'donut' ? 'active' : ''}" data-prt-chart="donut">环形</button><button type="button" class="seg-btn ${filters.chartMode === 'pie' ? 'active' : ''}" data-prt-chart="pie">饼图</button></div>
      </div>
      <div class="viz-split">
        <div class="viz-canvas">${donutSVG({ slices, mode: filters.chartMode, size: 164, centerValue: `${numberOr(j.successRate, 0)}%`, centerLabel: '成功率', activeKey: activeResult })}</div>
        ${legendHTML(slices, { activeKey: activeResult })}
      </div>
    </article>
    <article class="card pad viz-card" data-span="7">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('barChart', 15)}各机器打印次数对比</div><div class="card-sub">点击柱体按对应打印机筛选</div></div>
        ${barsLegendHTML(series)}
      </div>
      ${barsSVG({ groups, series, activeKey: filters.printer === '全部' ? '' : filters.printer, compact: true, ariaLabel: '各打印机任务统计' })}
    </article>
  </div>`;
}

function jobsSectionHTML(ctx) {
  const j = ctx.summary?.printJobs || {};
  const total = numberOr(j.total, asList(j.items).length);
  return `<section class="prt-section" aria-labelledby="prt-jobs-title">
    <div class="section-head">
      <div>
        <div class="section-title" id="prt-jobs-title">${icon('list', 17)}打印任务记录</div>
        <div class="section-sub">来自 print_log.csv 的历史任务 · 按开始时间倒序 · 支持搜索、结果与打印机筛选</div>
      </div>
      <span class="prt-summary-pill">${icon('database', 12)}共 <b>${total}</b> 条记录</span>
    </div>
    ${jobsChartsHTML(ctx)}
    <div class="card prt-jobs">
      ${jobsToolbarHTML(ctx)}
      <div data-jobs-body>${jobsBodyHTML(ctx)}</div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   QQ bot panel
   -------------------------------------------------------------------------- */

function botEnabled(ctx) {
  return ctx?.status?.bot?.queryEnabled !== false;
}

function botOneBot(ctx) {
  return Boolean(ctx?.status?.bot?.onebot);
}

function botPreviewInnerHTML(ctx) {
  const enabled = botEnabled(ctx);
  const reply = botState?.reply || '';
  let body;

  if (botBusy) {
    body = `<div class="prt-reply-empty"><span class="prt-reply-empty-ico prt-spin">${icon('refresh', 18)}</span><div><strong>正在生成回复…</strong><span>调用 /api/bot/query，以群成员视角查询“/rm 打印”。</span></div></div>`;
  } else if (botError) {
    body = `<div class="notice danger prt-reply-error">${icon('alert', 16)}<div><strong>查询失败</strong><br>${escapeHTML(botError)}</div></div>`;
  } else if (reply) {
    body = `<pre class="prt-reply" tabindex="0" aria-label="QQ 机器人回复内容">${escapeHTML(reply)}</pre>
      <div class="prt-reply-meta"><span>意图 <code class="prt-code">${escapeHTML(botState.intent || 'printers')}</code></span><span>${reply.length} 字符</span><span>${escapeHTML(botState.at ? fmtDateTime(new Date(botState.at)) : '')}</span></div>`;
  } else {
    body = `<div class="prt-reply-empty"><span class="prt-reply-empty-ico">${icon('send', 18)}</span><div><strong>还没有测试回复</strong><span>点击“测试查询”，查看机器人在 QQ 群中会返回的纯文本内容。</span></div></div>`;
  }

  const canCopy = Boolean(reply) && !botBusy;

  return `<div class="prt-bot-preview-head">
      <div class="prt-bot-preview-title">${icon('file', 15)}回复预览<span class="prt-bot-preview-badge">/api/bot/query</span></div>
      <div class="prt-bot-preview-actions">
        <button type="button" class="btn subtle sm${botBusy ? ' is-loading' : ''}" data-action="bot-test"${botBusy || !enabled ? ' disabled' : ''}>${icon(botBusy ? 'refresh' : 'play', 13)}<span class="prt-btn-label">${botBusy ? '查询中…' : '测试查询'}</span></button>
        <button type="button" class="btn ghost sm" data-action="bot-copy"${canCopy ? '' : ' disabled'}>${icon('copy', 13)}<span class="prt-btn-label">复制回复</span></button>
      </div>
    </div>
    <div class="prt-bot-reply" aria-live="polite">${body}</div>`;
}

function botPanelHTML(ctx) {
  const enabled = botEnabled(ctx);
  const onebot = botOneBot(ctx);
  const notes = [];
  if (!enabled) {
    notes.push(`<div class="notice warning prt-bot-note">${icon('alert', 15)}<div>机器人查询当前未启用，测试按钮不可用。请前往设置检查机器人配置。</div></div>`);
  }
  if (onebot) {
    notes.push(`<div class="notice success prt-bot-note">${icon('checkCircle', 15)}<div>OneBot 已配置，群内 @ 机器人发送指令即可收到回复。</div></div>`);
  } else {
    notes.push(`<div class="notice prt-bot-note">${icon('info', 15)}<div>OneBot 尚未配置，群消息不会自动回复；仍可点击“测试查询”预览回复内容。接入后由 OneBot 把消息转发到 <code class="prt-code">/api/bot/onebot</code>。</div></div>`);
  }

  const commandRow = (mention, command, copyTextValue) => `<div class="prt-cmd">
      <span class="prt-mention">${escapeHTML(mention)}</span><code class="prt-cmd-text">${escapeHTML(command)}</code>
      <button type="button" class="icon-btn sm" data-action="copy-cmd" data-copy="${escapeHTML(copyTextValue)}" title="复制指令" aria-label="复制指令：${escapeHTML(copyTextValue)}">${icon('copy', 13)}</button>
    </div>`;

  return `<section class="prt-section" aria-labelledby="prt-bot-title">
    <div class="section-head">
      <div>
        <div class="section-title" id="prt-bot-title">${icon('send', 17)}QQ 机器人查询</div>
        <div class="section-sub">在 QQ 群里 @ 机器人，即可查询全部打印机状态与最近任务</div>
      </div>
      <div class="prt-bot-pills">
        <span class="prt-pill ${enabled ? 'is-ok' : 'is-warn'}"><span class="dot ${enabled ? 'success' : 'warning'}"></span>机器人查询 ${enabled ? '已启用' : '未启用'}</span>
        <span class="prt-pill ${onebot ? 'is-ok' : ''}"><span class="dot ${onebot ? 'success' : ''}"></span>OneBot ${onebot ? '已配置' : '未配置'}</span>
      </div>
    </div>
    <div class="prt-bot-grid">
      <article class="card pad prt-bot-help">
        <div class="prt-bot-head">
          <span class="prt-bot-glyph">${icon('send', 18)}</span>
          <div><div class="prt-bot-title">群内指令</div><div class="prt-bot-sub">群聊需 @ 机器人；私聊可直接发送 /rm 打印</div></div>
        </div>
        <div class="prt-cmds">
          ${commandRow('@机器人', '/rm 打印', '@机器人 /rm 打印')}
          ${commandRow('@机器人', '打印', '@机器人 打印')}
        </div>
        <p class="prt-bot-desc">机器人会回复全部打印机状态、任务统计与最近打印记录，纯文本、不超过 1800 字。也可以直接在本页“测试查询”预览当前回复，无需在群里发送。</p>
        ${notes.join('')}
      </article>
      <article class="card prt-bot-preview" data-bot-preview>${botPreviewInnerHTML(ctx)}</article>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Partial DOM updates
   -------------------------------------------------------------------------- */

function syncToolbarState() {
  if (!activeRoot) return;
  activeRoot.querySelectorAll('[data-result]').forEach((btn) => {
    const on = (btn.dataset.result || '') === filters.result;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const select = activeRoot.querySelector('[data-role="printer-filter"]');
  if (select) {
    const exists = Array.from(select.options).some((option) => option.value === filters.printer);
    if (!exists) filters.printer = '全部';
    select.value = filters.printer;
  }
  const reset = activeRoot.querySelector('.prt-reset');
  if (reset) reset.hidden = !hasActiveFilters();
  const input = activeRoot.querySelector('#prt-search');
  if (input && input.value !== filters.query) input.value = filters.query;
}

function renderJobsBody() {
  if (!activeRoot || !activeCtx) return;
  const body = activeRoot.querySelector('[data-jobs-body]');
  if (body) body.innerHTML = jobsBodyHTML(activeCtx);
}

function updateBotPreview() {
  if (!activeRoot || !activeCtx) return;
  const el = activeRoot.querySelector('[data-bot-preview]');
  if (el) el.innerHTML = botPreviewInnerHTML(activeCtx);
}

function syncRefreshUI() {
  if (!activeRoot) return;
  activeRoot.querySelectorAll('[data-action="refresh"]').forEach((btn) => {
    btn.disabled = refreshBusy;
    btn.classList.toggle('is-loading', refreshBusy);
    const label = btn.querySelector('.prt-btn-label');
    if (label) label.textContent = refreshBusy ? '刷新中…' : (btn.dataset.idle || '刷新');
  });
}

function clearFilters() {
  filters.query = '';
  filters.result = '全部';
  filters.printer = '全部';
  filters.page = 1;
  if (searchTimer) {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
  }
  if (!activeRoot) return;
  const input = activeRoot.querySelector('#prt-search');
  if (input) input.value = '';
  syncToolbarState();
  renderJobsBody();
}

/* --------------------------------------------------------------------------
   Actions
   -------------------------------------------------------------------------- */

async function runRefresh() {
  if (refreshBusy) return;
  refreshBusy = true;
  syncRefreshUI();
  try {
    const res = await api.post('/api/printers/refresh', {});
    if (res && res.ok === false) throw new Error(res.error || '刷新 CSV 失败');
    const st = res?.status || {};
    await refreshData('printers-refresh');
    const jobCount = numberOr(activeCtx?.summary?.printJobs?.total, 0);
    if (st.lastError) {
      toast(`CSV 已读取，但出现数据源错误：${st.lastError}`, 'warning', { title: '刷新完成，需要关注' });
    } else if (st.csvExists === false) {
      toast('未找到 print_log.csv，请检查数据目录或手动导入 CSV', 'warning');
    } else {
      toast(`已重新读取 CSV 日志 · 当前共 ${jobCount} 条打印任务`, 'success');
    }
  } catch (error) {
    toast(error?.message || '刷新 CSV 失败，请稍后再试', 'error');
  } finally {
    refreshBusy = false;
    syncRefreshUI();
  }
}

async function runBotTest() {
  if (botBusy) return;
  if (!botEnabled(activeCtx)) {
    toast('机器人查询当前未启用，请前往设置检查机器人配置', 'warning');
    return;
  }
  botBusy = true;
  botError = '';
  botState = null;
  updateBotPreview();
  try {
    const res = await api.post('/api/bot/query', { text: '/rm 打印', user: 'web', channel: 'local' });
    if (!res || res.ok === false) throw new Error(res?.error || '机器人查询失败');
    botState = {
      reply: text(res.reply),
      intent: text(res.intent) || 'printers',
      at: Date.now(),
    };
  } catch (error) {
    botError = error?.message || '机器人查询失败，请稍后再试';
    toast(botError, 'error');
  } finally {
    botBusy = false;
    updateBotPreview();
  }
}

async function turnJobIntoTask(button) {
  if (!(button instanceof HTMLElement) || button.disabled) return;
  const jobId = text(button.dataset.jobId).trim();
  const jobs = asList(activeCtx?.summary?.printJobs?.items);
  const job = jobs.find((item) => item && text(item.id).trim() === jobId);
  if (!job) {
    toast('打印任务不存在或已刷新', 'warning');
    return;
  }
  if (text(job.result).trim() !== '失败') {
    toast('仅失败的打印任务可以转待办', 'warning');
    return;
  }
  const existing = existingPrintJobTask(job);
  if (existing) {
    toast(`该失败任务已转待办：${existing.title || '待办任务'}`, 'info');
    return;
  }
  const taskName = text(job.taskName).trim() || '未命名任务';
  const printerName = text(job.printerName).trim() || '未知打印机';
  const owner = printOwnerMember(job);
  const started = job.startedAt ? fmtDateTime(job.startedAt, { year: true }) : '';
  const title = `处理打印失败：${taskName}`;
  const description = `打印任务「${taskName}」在「${printerName}」失败${started ? `（开始于 ${started}）` : ''}${text(job.ownerName).trim() ? ` · 解析负责人：${text(job.ownerName).trim()}` : ''}`;
  button.disabled = true;
  button.classList.add('is-loading');
  try {
    await createLinkedTask({
      title,
      category: '机械',
      ownerId: owner?.id || '',
      assigneeIds: owner ? [owner.id] : [],
      description,
      source: 'printJob',
      sourceId: text(job.id).trim(),
    });
    toast(owner ? `已转待办并指派给「${owner.name || '负责人'}」` : '已转待办（未匹配到负责人）', 'success');
  } catch (error) {
    if (button.isConnected) {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
    toast(error?.message || '转待办失败，请稍后再试', 'error');
  }
}

function handleClick(event) {
  const target = event.target instanceof Element
    ? event.target.closest('[data-action], [data-result], [data-page]')
    : null;
  if (!target || !activeRoot || !activeRoot.contains(target)) return;

  if (target.matches('[data-result]')) {
    const value = target.dataset.result || '全部';
    filters.result = RESULT_FILTERS.includes(value) ? value : '全部';
    filters.page = 1;
    syncToolbarState();
    renderJobsBody();
    return;
  }

  if (target.matches('[data-page]')) {
    if (target.disabled) return;
    const next = Number(target.dataset.page);
    if (!Number.isFinite(next) || next < 1) return;
    filters.page = next;
    renderJobsBody();
    const jobsEl = activeRoot.querySelector('.prt-jobs');
    const scroller = document.getElementById('content');
    if (jobsEl && scroller) {
      const rect = jobsEl.getBoundingClientRect();
      if (rect.top < 70) {
        scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + rect.top - 66), behavior: 'smooth' });
      }
    }
    return;
  }

  switch (target.dataset.action) {
    case 'refresh':
      runRefresh();
      break;
    case 'import':
      openImportModal();
      break;
    case 'settings':
      activeCtx?.navigate?.('settings');
      break;
    case 'clear-filters':
      clearFilters();
      break;
    case 'copy-path':
      copyText(target.dataset.path || '', '数据目录已复制');
      break;
    case 'copy-cmd':
      copyText(target.dataset.copy || '', '指令已复制');
      break;
    case 'bot-test':
      runBotTest();
      break;
    case 'bot-copy':
      if (botState?.reply) copyText(botState.reply, '机器人回复已复制');
      break;
    case 'job-to-task':
      turnJobIntoTask(target);
      break;
    default:
      break;
  }
}

function handleInput(event) {
  const target = event.target;
  if (!target || target.id !== 'prt-search') return;
  filters.query = target.value;
  filters.page = 1;
  syncToolbarState();
  if (searchTimer) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    searchTimer = 0;
    renderJobsBody();
  }, 120);
}

function handleChange(event) {
  const target = event.target;
  if (!target || typeof target.matches !== 'function' || !target.matches('[data-role="printer-filter"]')) return;
  filters.printer = target.value || '全部';
  filters.page = 1;
  syncToolbarState();
  renderJobsBody();
}

/* --------------------------------------------------------------------------
   CSV import modal
   -------------------------------------------------------------------------- */

function analyzeCsv(input) {
  const clean = String(input || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (!lines.length) return { state: 'empty', ok: false, rows: 0 };
  const first = lines[0];
  const cols = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < first.length; i += 1) {
    const ch = first[i];
    if (ch === '"') {
      if (quoted && first[i + 1] === '"') { cur += '"'; i += 1; } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  const ok = CSV_HEADERS.every((header) => cols.includes(header));
  return { state: 'ready', ok, rows: Math.max(0, lines.length - 1), cols };
}

function openImportModal() {
  if (importModal) return importModal;
  const body = `
    <form id="prt-import-form" class="prt-import" novalidate>
      <div class="notice accent prt-import-tip">
        ${icon('info', 16)}
        <div>表头需为 <code class="prt-code">机器名称,任务名称,开始时间,完成时间,结果</code>；支持 UTF-8 BOM、CRLF 与带引号的字段。导入仅合并新增与更新，<strong>不会删除</strong>已有任务。</div>
      </div>
      <div class="prt-import-filebar">
        <input type="file" id="prt-csv-file" accept=".csv,text/csv,text/plain" hidden>
        <label class="btn subtle" for="prt-csv-file">${icon('folder', 15)}选择 .csv 文件</label>
        <span class="prt-import-filename" data-file-name>未选择文件 · 也可直接粘贴 CSV 文本</span>
        <button type="button" class="btn ghost sm" data-fill-header>${icon('file', 13)}填入表头</button>
      </div>
      <div class="field">
        <label class="field-label" for="prt-csv-text"><span>CSV 内容</span><span class="hint">UTF-8 文本 · 上限 4 MB</span></label>
        <textarea id="prt-csv-text" class="textarea prt-csv-textarea" spellcheck="false" autocomplete="off" autofocus placeholder="机器名称,任务名称,开始时间,完成时间,结果&#10;X1C-一号机,B25050807张三-外壳,2026-10-19 12:27,2026-10-19 13:13,完成"></textarea>
      </div>
      <div class="prt-import-hint" data-import-hint>${icon('info', 13)}<span>粘贴 CSV 或选择文件后，将自动校验表头。</span></div>
    </form>`;

  let modal = null;
  modal = openModal({
    title: '导入打印任务 CSV',
    subtitle: '手动导入 Bambu 打印日志 · 合并到现有记录',
    iconName: 'upload',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="prt-import-form" class="btn primary" data-import-submit disabled>${icon('upload', 15)}<span class="prt-btn-label">开始导入</span></button>`,
    onMount(el, close) {
      const form = el.querySelector('#prt-import-form');
      const textarea = el.querySelector('#prt-csv-text');
      const fileInput = el.querySelector('#prt-csv-file');
      const fileName = el.querySelector('[data-file-name]');
      const hint = el.querySelector('[data-import-hint]');
      const submit = el.querySelector('[data-import-submit]');
      let submitting = false;

      const setHint = (kind, html) => {
        hint.className = `prt-import-hint${kind ? ` is-${kind}` : ''}`;
        hint.innerHTML = html;
      };

      const refreshHint = () => {
        const analysis = analyzeCsv(textarea.value);
        if (analysis.state === 'empty') {
          setHint('', `${icon('info', 13)}<span>粘贴 CSV 或选择文件后，将自动校验表头。</span>`);
          submit.disabled = true;
          return;
        }
        if (!analysis.ok) {
          setHint('error', `${icon('alert', 13)}<span>表头不匹配：第一行需要包含 <code class="prt-code">机器名称,任务名称,开始时间,完成时间,结果</code>。</span>`);
          submit.disabled = true;
          return;
        }
        setHint('ok', `${icon('checkCircle', 13)}<span>表头校验通过 · 约 ${analysis.rows} 条数据行，提交后由服务端合并导入。</span>`);
        submit.disabled = submitting;
      };

      textarea.addEventListener('input', refreshHint);

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (file.size > 4 * 1024 * 1024) {
          toast('CSV 文件超过 4 MB 上限，请拆分后再导入', 'warning');
          fileInput.value = '';
          return;
        }
        try {
          const content = await file.text();
          textarea.value = content.replace(/^\uFEFF/, '');
          fileName.textContent = `${file.name} · ${formatBytes(file.size)}`;
          fileName.classList.add('is-file');
          refreshHint();
          textarea.focus();
        } catch (_) {
          toast('读取文件失败，请确认文件可访问后重试', 'error');
          fileInput.value = '';
        }
      });

      el.querySelector('[data-fill-header]').addEventListener('click', () => {
        const current = textarea.value.replace(/^\uFEFF/, '');
        if (!current.trim()) textarea.value = `${CSV_HEADER_LINE}\n`;
        else if (!current.split(/\r?\n/)[0].includes('机器名称')) textarea.value = `${CSV_HEADER_LINE}\n${current}`;
        else textarea.value = current.endsWith('\n') ? current : `${current}\n`;
        refreshHint();
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submitting) return;
        const analysis = analyzeCsv(textarea.value);
        if (analysis.state === 'empty') {
          toast('请先粘贴 CSV 内容或选择 .csv 文件', 'warning');
          textarea.focus();
          return;
        }
        if (!analysis.ok) {
          toast('CSV 表头不匹配，请检查第一行字段', 'warning');
          textarea.focus();
          return;
        }
        submitting = true;
        submit.disabled = true;
        submit.classList.add('is-loading');
        const original = submit.innerHTML;
        submit.innerHTML = `${icon('refresh', 15)}<span class="prt-btn-label">导入中…</span>`;

        let res;
        try {
          res = await api.post('/api/printers/import-csv', { csv: textarea.value, source: 'csv-upload' });
          if (!res || res.ok === false) throw new Error(res?.error || 'CSV 导入失败');
        } catch (error) {
          toast(error?.message || 'CSV 导入失败，请检查文件格式', 'error');
          submitting = false;
          submit.disabled = false;
          submit.classList.remove('is-loading');
          submit.innerHTML = original;
          refreshHint();
          return;
        }

        const imported = Number(res.imported) || 0;
        const inserted = Number(res.inserted) || 0;
        const updated = Number(res.updated) || 0;
        toast(`CSV 导入完成 · 共 ${imported} 条（新增 ${inserted} · 更新 ${updated}）`, 'success', { title: '导入成功' });
        close();
        try {
          await refreshData('printers-import');
        } catch (error) {
          toast(error?.message || '数据已导入，但刷新页面失败，请手动刷新', 'warning');
        }
      });
    },
    onClose() {
      if (importModal === modal) importModal = null;
    },
  });
  importModal = modal;
  return modal;
}

/* --------------------------------------------------------------------------
   Page entry
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  activeRoot = root;
  activeCtx = ctx;
  root.classList.add('prt-page');

  const actions = `<button class="btn subtle${refreshBusy ? ' is-loading' : ''}" type="button" data-action="refresh" data-idle="刷新 CSV"${refreshBusy ? ' disabled' : ''}>${icon('refresh', 15)}<span class="prt-btn-label">${refreshBusy ? '刷新中…' : '刷新 CSV'}</span></button><button class="btn primary" type="button" data-action="import">${icon('upload', 15)}导入 CSV</button>`;

  root.innerHTML = `
    ${pageHead({
      eyebrow: 'FABRICATION',
      title: '打印机与制造',
      subtitle: '拓竹打印机实时状态、打印任务历史与耗材统计。局域网 MQTT 实时上报，Bambu 打印日志自动归档。',
      actions,
    })}
    ${sourceBarHTML(ctx)}
    ${kpisHTML(ctx)}
    ${fleetHTML(ctx)}
    ${jobsSectionHTML(ctx)}
    ${botPanelHTML(ctx)}
  `;

  root.addEventListener('click', handleClick);
  root.addEventListener('input', handleInput);
  root.addEventListener('change', handleChange);
  const onChartModeClick = (event) => {
    const btn = event.target?.closest?.('[data-prt-chart]');
    if (!btn || !root.contains(btn)) return;
    filters.chartMode = btn.dataset.prtChart === 'pie' ? 'pie' : 'donut';
    const holder = root.querySelector('[data-prt-charts]');
    if (holder) holder.outerHTML = jobsChartsHTML(ctx);
  };
  root.addEventListener('click', onChartModeClick);
  const unbindCharts = bindChartInteractions(root, {
    onSelect: (key, target) => {
      if (target.closest('[data-bar-key]')) {
        filters.printer = filters.printer === key ? '全部' : key;
      } else {
        filters.result = filters.result === key ? '全部' : key;
      }
      filters.page = 1;
      syncToolbarState();
      renderJobsBody();
      const holder = root.querySelector('[data-prt-charts]');
      if (holder) holder.outerHTML = jobsChartsHTML(ctx);
    },
  });

  return () => {
    unbindCharts();
    root.removeEventListener('click', onChartModeClick);
    if (searchTimer) {
      window.clearTimeout(searchTimer);
      searchTimer = 0;
    }
    if (importModal) {
      const modal = importModal;
      importModal = null;
      try { modal.close(); } catch (_) {}
    }
    if (activeRoot === root) {
      activeRoot = null;
      activeCtx = null;
    }
  };
}
