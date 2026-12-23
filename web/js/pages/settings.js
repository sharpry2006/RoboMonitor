/**
 * 设置 · RoboMonitor
 * ---------------------------------------------------------------------------
 * 本地设置（localSettings）只保存在这台电脑，不进入同步集合与 /api/export。
 * 队伍信息（settings/team）是业务记录，通过 forms.openRecordForm 编辑并参与同步。
 *
 * 写作用域：本文件与 web/css/pages/settings.css；顶栏同步胶囊冲突徽标位于 web/js/app.js。
 * 多节点同步（localSettings.syncPeers）与同步冲突记录（/api/sync/conflicts）均在「数据同步」分区。
 */

import { api } from '../api.js';
import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import { listBackups, saveLocalSettings, syncNow, updateLocalSettings } from '../store.js';
import {
  confirmDialog, copyText, emptyHTML, openModal, pageHead, ringHTML, toast,
} from '../ui.js';
import {
  MAX_PRESETS, MAX_WIDGETS_PER_PRESET, NATIVE_WIDGET_META, SOURCE_REGISTRY, VALID_SPANS,
  WIDGET_TYPES, createDefaultLayout, loadDashboardLayout, normalizeDashboardLayout,
  writeDashboardCache,
} from '../dashboard-layout.js';
import {
  COLLECTIONS, clamp, escapeHTML, fmtDateTime, fmtTime, formatBytes, isAdminUser, num, relativeTime, uid,
} from '../utils.js';

/* --------------------------------------------------------------------------
   Constants
   -------------------------------------------------------------------------- */

const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统', iconName: 'monitor' },
  { value: 'light', label: '浅色', iconName: 'sun' },
  { value: 'dark', label: '深色', iconName: 'moon' },
];
const THEME_LABELS = { system: '跟随系统', light: '浅色', dark: '深色' };

const SECTION_LIST = [
  { id: 'set-team', key: 'team', label: '队伍信息', iconName: 'flag' },
  { id: 'set-theme', key: 'theme', label: '外观主题', iconName: 'sparkles' },
  { id: 'set-dashboard', key: 'dashboard', label: '看板与组件', iconName: 'dashboard' },
  { id: 'set-sync', key: 'sync', label: '数据同步', iconName: 'cloud' },
  { id: 'set-launch', key: 'launch', label: '快捷启动', iconName: 'rocket' },
  { id: 'set-bambu', key: 'bambu', label: 'Bambu 数据', iconName: 'printer' },
  { id: 'set-bot', key: 'bot', label: 'QQ 机器人', iconName: 'send' },
  { id: 'set-backup', key: 'backup', label: '备份与导出', iconName: 'database' },
  { id: 'set-docker', key: 'docker', label: 'Docker 部署', iconName: 'server' },
];

const BOT_COMMANDS = [
  { cmd: '/rm 进度', desc: '队伍总进度与各组概览' },
  { cmd: '/rm 车辆', desc: '各车阶段与四维进度' },
  { cmd: '/rm 财务', desc: '预算执行、报销与流水' },
  { cmd: '/rm 打印', desc: '打印机状态与打印统计' },
  { cmd: '/rm 队员', desc: '队员任务与平均进度' },
  { cmd: '/rm 项目', desc: '额外项目与花费' },
  { cmd: '/rm 赞助', desc: '赞助到账与洽谈情况' },
  { cmd: '/rm 加工', desc: '加工商评分与订单' },
  { cmd: '/rm 帮助', desc: '全部指令与触发词' },
];
const BOT_TRY = ['/rm 打印', '/rm 进度', '/rm 财务', '/rm 帮助'];
const DEFAULT_BOT_TEXT = '/rm 打印';

const SOURCE_LABELS = {
  settings: '自定义路径',
  env: '环境变量',
  detected: '自动探测',
  missing: '未找到',
};

const SYNC_BADGE_TONE = {
  idle: 'neutral', running: 'accent', error: 'danger', ok: 'success', pending: 'warning',
};

const MAX_SYNC_PEERS = 16;
const CONFLICT_ACTION_LABELS = { keep: '保留胜方', apply_loser: '采用败方', dismiss: '忽略' };

const NODE_SERVER_CMD = 'RM_SYNC_TOKEN=<你的同步令牌> node src/server.mjs --mode=server';
const DOCKER_CMD = 'cp .env.example .env && docker compose up -d --build';
const COMPOSE_SNIPPET = [
  'cp .env.example .env   # 至少填写 RM_SYNC_TOKEN',
  'docker compose up -d --build',
  'docker compose logs -f rm-sync',
].join('\n');
const SERVER_CONFIG_SNIPPET = [
  '# RoboMonitor · server 模式配置示例（占位令牌，请替换为足够长的随机字符串）',
  '',
  '# 方式一：Node 直接运行（默认监听 0.0.0.0:8787，不托管前端界面）',
  'RM_SYNC_TOKEN=<你的同步令牌> node src/server.mjs --mode=server',
  '',
  '# 方式二：Docker Compose',
  'cp .env.example .env',
  '# 编辑 .env，至少设置 RM_SYNC_TOKEN；按需修改 RM_PORT 与备份参数',
  'docker compose up -d --build',
  '',
  '# .env 关键变量（完整说明见仓库根目录 .env.example）',
  'RM_SYNC_TOKEN=<你的同步令牌>',
  'RM_PORT=8787',
  'RM_BACKUP_INTERVAL_MIN=720',
  'RM_BACKUP_KEEP=14',
  '# 可选：OneBot 11 回发与上报鉴权 / 官方机器人查询令牌',
  'RM_BOT_TOKEN=',
  'RM_ONEBOT_API_URL=',
  'RM_ONEBOT_TOKEN=',
  'RM_ONEBOT_WEBHOOK_TOKEN=',
  '',
  '# 回到本机界面：设置 → 数据同步',
  '# 同步服务器地址：http://<服务器 IP>:8787',
  '# 同步令牌：与上面的 RM_SYNC_TOKEN 保持一致',
].join('\n');

/* --------------------------------------------------------------------------
   Module state — survives store refreshData re-renders (preserveScroll)
   -------------------------------------------------------------------------- */

const ui = {
  draft: {},                 // field key -> string ('1'/'0' for switches, never logged)
  activeSection: 'set-team',
  quickstartOpen: null,      // null = auto (open when sync is not configured)
  webhookBase: null,         // null = follow saved syncServerUrl / location.origin
  focus: null,               // { key, start, end } used to restore input focus after re-render
  themeBusy: false,
  bot: { text: DEFAULT_BOT_TEXT, reply: '', intent: '', at: null, error: '', loading: false, hasRun: false },
  backups: null,             // null = not loaded yet
  backupsLoading: false,
  backupsError: '',
  search: '',                // settings section search query
  saved: {},                 // key -> { message, tone, at } inline save status
  dashboardBusy: false,
  recoveryBusy: false,
  peersBusy: false,          // 正在保存多节点同步配置
  peerDraft: null,           // { base, baseSig, items } 多节点同步草稿；null = 跟随已保存设置
  conflicts: null,           // null = 尚未读取同步冲突记录
  conflictsTotal: 0,         // 服务端未解决冲突计数（可能大于当前列表条数）
  conflictsError: '',
  conflictsLoading: false,
  conflictBusyId: 0,         // 正在处理的冲突 id；0 = 空闲
};
let liveRoot = null;
let liveCtx = null;
let backupsSeq = 0;
let conflictsSeq = 0;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function isHttpUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  try {
    const parsed = new URL(text);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function hasDraft(key) {
  return Object.prototype.hasOwnProperty.call(ui.draft, key);
}

function draftText(key, saved) {
  return hasDraft(key) ? String(ui.draft[key]) : String(saved ?? '');
}

function draftChecked(key, savedBool) {
  if (!hasDraft(key)) return Boolean(savedBool);
  return ui.draft[key] === '1';
}

function clearDraftPrefix(prefix) {
  const head = `${prefix}.`;
  for (const key of Object.keys(ui.draft)) {
    if (key.startsWith(head)) delete ui.draft[key];
  }
}

function saveStatusText(entry) {
  if (!entry) return '';
  const iconName = entry.tone === 'danger' || entry.tone === 'warning' ? 'alert' : 'checkCircle';
  return `${icon(iconName, 11)}${escapeHTML(entry.message)} · ${escapeHTML(fmtTime(new Date(entry.at)))}`;
}

function saveStatusHTML(key) {
  const entry = ui.saved[key];
  return `<span class="badge ${entry?.tone || 'success'}" data-save-status="${escapeHTML(key)}" role="status" aria-live="polite"${entry ? '' : ' hidden'}>${entry ? saveStatusText(entry) : ''}</span>`;
}

function markSaved(key, message, tone = 'success') {
  const entry = { message: String(message || '已保存'), tone, at: Date.now() };
  ui.saved[key] = entry;
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  root.querySelectorAll(`[data-save-status="${key}"]`).forEach((el) => {
    el.hidden = false;
    el.className = `badge ${tone}`;
    el.innerHTML = saveStatusText(entry);
  });
}

function highlightSettingsText(raw, query) {
  const text = String(raw ?? '');
  const needle = String(query ?? '').trim();
  if (!needle) return escapeHTML(text);
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(target, pos);
    if (idx < 0) {
      out += escapeHTML(text.slice(pos));
      break;
    }
    out += escapeHTML(text.slice(pos, idx));
    out += `<mark style="background:var(--accent-soft);color:var(--accent);padding:0 2px;border-radius:3px">${escapeHTML(text.slice(idx, idx + target.length))}</mark>`;
    pos = idx + target.length;
  }
  return out;
}

function applySettingsSearch(root, rawQuery) {
  if (!root || !root.isConnected) return;
  const query = String(rawQuery ?? '').trim();
  const needle = query.toLowerCase();
  const sections = Array.from(root.querySelectorAll('[data-set-section]'));
  let matched = 0;
  for (const section of sections) {
    const title = section.querySelector('.set-sec-title');
    const sub = section.querySelector('.set-sec-sub');
    if (!title || !sub) continue;
    if (title.dataset.rawTitle === undefined) title.dataset.rawTitle = title.textContent || '';
    if (sub.dataset.rawSub === undefined) sub.dataset.rawSub = sub.textContent || '';
    const rawTitle = title.dataset.rawTitle;
    const rawSub = sub.dataset.rawSub;
    const hit = !needle || `${rawTitle} ${rawSub}`.toLowerCase().includes(needle);
    section.hidden = !hit;
    if (hit) matched += 1;
    title.innerHTML = highlightSettingsText(rawTitle, query);
    sub.innerHTML = highlightSettingsText(rawSub, query);
  }
  root.querySelectorAll('[data-set-jump]').forEach((btn) => {
    const target = root.querySelector(`[data-set-section="${btn.dataset.setJump}"]`);
    btn.hidden = Boolean(target?.hidden);
  });
  const countEl = root.querySelector('[data-set-search-count]');
  if (countEl) countEl.textContent = needle ? `匹配 ${matched} / ${sections.length} 个分区` : `共 ${sections.length} 个分区`;
  const clearBtn = root.querySelector('[data-set-search-clear]');
  if (clearBtn) clearBtn.hidden = !needle;
  const emptyEl = root.querySelector('[data-set-search-empty]');
  if (emptyEl) emptyEl.hidden = !needle || matched > 0;
}

function dataDirOf(backupsDir) {
  const text = String(backupsDir || '').trim();
  if (!text) return '';
  return text.replace(/[\\/]backups[\\/]?$/i, '') || text;
}

function syncStateOf(sync, configured) {
  if (!configured) {
    return {
      tone: 'idle', badge: '未配置', iconName: 'database', title: '未配置同步服务器',
      desc: '当前仅在本机使用，数据不会离开这台电脑。填写左侧地址即可开启多端同步。',
    };
  }
  if (sync.running) {
    return {
      tone: 'running', badge: '同步中', iconName: 'sync', title: '正在同步…',
      desc: '正在推送本地变更并拉取远端更新，完成后状态会自动刷新。',
    };
  }
  if (sync.lastError) {
    return {
      tone: 'error', badge: '同步异常', iconName: 'alert', title: '最近一次同步未完成',
      desc: '请检查服务器地址、令牌与网络连通性；下方为服务端脱敏后的错误信息。',
    };
  }
  if (sync.lastSyncAt) {
    return {
      tone: 'ok', badge: '已同步', iconName: 'cloudCheck', title: '本地与服务器已对齐',
      desc: sync.enabled === false
        ? '自动同步已关闭，仅在点击“立即同步”时执行。'
        : '数据已同步，之后会按设定间隔在后台检查并交换更新。',
    };
  }
  return {
    tone: 'pending', badge: '待同步', iconName: 'cloud', title: '已配置，等待首次同步',
    desc: sync.enabled === false
      ? '自动同步已关闭；点击“立即同步”手动执行。'
      : '首次同步尚未完成，可点击“立即同步”立即开始。',
  };
}

/* --------------------------------------------------------------------------
   Multi-peer sync (localSettings.syncPeers) helpers
   -------------------------------------------------------------------------- */

function dataOperateAllowed(ctx = liveCtx) {
  const user = currentUserOf(ctx);
  return !user || user.role === 'admin' || user.role === 'lead';
}

function savedPeersOf(ctx) {
  const raw = ctx?.localSettings?.syncPeers;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = String(item.id ?? '').trim();
    if (!id) continue;
    out.push({
      id,
      name: String(item.name ?? ''),
      url: String(item.url ?? ''),
      token: String(item.token ?? ''),
      enabled: item.enabled !== false,
    });
  }
  return out;
}

function clonePeerList(list) {
  return (Array.isArray(list) ? list : []).map((peer) => ({
    id: String(peer?.id ?? ''),
    name: String(peer?.name ?? ''),
    url: String(peer?.url ?? ''),
    token: String(peer?.token ?? ''),
    enabled: peer?.enabled !== false,
  }));
}

function peerSignature(list) {
  return (Array.isArray(list) ? list : [])
    .map((peer) => [peer.id, peer.name, peer.url, peer.token, peer.enabled ? '1' : '0'].join('\u0001'))
    .join('\u0002');
}

function peersDirty(draft = ui.peerDraft) {
  if (!draft) return false;
  return peerSignature(draft.items) !== draft.baseSig;
}

function peerDraftOf(ctx) {
  const saved = savedPeersOf(ctx);
  const savedSig = peerSignature(saved);
  if (!ui.peerDraft) {
    ui.peerDraft = { base: saved, baseSig: savedSig, items: clonePeerList(saved) };
  } else if (!peersDirty(ui.peerDraft) && ui.peerDraft.baseSig !== savedSig) {
    // 本机设置被其他入口更新且当前没有未保存编辑时，跟随最新保存值。
    ui.peerDraft = { base: saved, baseSig: savedSig, items: clonePeerList(saved) };
  }
  return ui.peerDraft;
}

function peerStatusMeta(peer, statusPeer, saved) {
  if (peer.enabled === false) return { tone: 'neutral', label: '已停用', detail: null };
  if (!saved) return { tone: 'neutral', label: '待保存', detail: null };
  if (!statusPeer) return { tone: 'warning', label: '待同步', detail: null };
  const lastError = String(statusPeer.lastError || '').trim();
  if (lastError || statusPeer.lastOk === false) {
    return { tone: 'danger', label: '同步异常', detail: lastError ? { error: lastError } : null };
  }
  if (statusPeer.lastSyncAt) {
    return {
      tone: 'success',
      label: '已同步',
      detail: {
        lastSyncAt: statusPeer.lastSyncAt,
        pushed: Math.max(0, Math.round(num(statusPeer.pushed))),
        pulled: Math.max(0, Math.round(num(statusPeer.pulled))),
      },
    };
  }
  return { tone: 'warning', label: '待同步', detail: null };
}

function peerRowHTML(peer, index, statusMap, savedIds, readOnly) {
  const disabledAttr = readOnly ? ' disabled' : '';
  const statusPeer = statusMap.get(peer.id) || null;
  const status = peerStatusMeta(peer, statusPeer, savedIds.has(peer.id));
  const nameId = `set-peer-name-${index}`;
  const urlId = `set-peer-url-${index}`;
  const tokenId = `set-peer-token-${index}`;
  const hasToken = String(peer.token ?? '').trim() !== '';
  const tokenValue = readOnly ? '' : String(peer.token ?? '');
  const tokenHint = readOnly
    ? '已由服务端隐藏 · 仅管理员可见'
    : (hasToken ? '已保存 · 仅本机可见 · 清空即移除' : '可选 · 对应对方的 RM_PEER_SYNC_TOKEN');
  const tokenPlaceholder = readOnly ? '令牌已隐藏' : '可选：对方电脑配置的 RM_PEER_SYNC_TOKEN';
  let detail = '';
  if (status.detail?.error) {
    const errText = status.detail.error;
    detail = `<div class="set-peer-meta is-error" title="${escapeHTML(errText)}">${icon('alert', 12)}<span>${escapeHTML(errText.length > 160 ? `${errText.slice(0, 160)}…` : errText)}</span></div>`;
  } else if (status.detail?.lastSyncAt) {
    const at = status.detail.lastSyncAt;
    const rel = relativeTime(at);
    detail = `<div class="set-peer-meta">${icon('clock', 12)}<span>最近同步 ${escapeHTML(fmtDateTime(at, { year: true }))}${rel ? ` · ${escapeHTML(rel)}` : ''} · 推送 ${status.detail.pushed} / 拉取 ${status.detail.pulled}</span></div>`;
  } else if (statusPeer && statusPeer.lastSyncAt) {
    detail = `<div class="set-peer-meta">${icon('clock', 12)}<span>最近同步 ${escapeHTML(fmtDateTime(statusPeer.lastSyncAt, { year: true }))}</span></div>`;
  } else if (savedIds.has(peer.id)) {
    detail = `<div class="set-peer-meta">${icon('info', 12)}<span>保存后同步定时器会按新节点列表重启并尝试首次同步。</span></div>`;
  }
  return `<div class="set-peer-row" data-peer-row="${index}" data-peer-id="${escapeHTML(peer.id)}">
    <div class="set-peer-top">
      <span class="set-peer-ico">${icon('server', 16)}</span>
      <input class="input set-peer-name-input" id="${nameId}" type="text" maxlength="100" data-peer-field="name" value="${escapeHTML(peer.name)}" placeholder="节点名称（例如：实验室主机 / 队长的笔记本）" aria-label="节点名称"${disabledAttr} autocomplete="off" spellcheck="false">
      <div class="set-peer-side">
        <span class="badge ${status.tone} sm set-peer-badge">${escapeHTML(status.label)}</span>
        <label class="set-peer-toggle" title="启用或停用该同步节点">
          <span class="set-toggle-inline-state" data-switch-state data-on="已启用" data-off="已停用">${peer.enabled ? '已启用' : '已停用'}</span>
          <span class="switch"><input type="checkbox" data-peer-field="enabled"${peer.enabled ? ' checked' : ''}${disabledAttr} aria-label="启用该同步节点"><span class="switch-track"></span></span>
        </label>
        ${readOnly ? '' : `<button type="button" class="icon-btn set-peer-remove" data-peer-remove="${index}" title="移除该节点（保存后生效）" aria-label="移除节点 ${index + 1}">${icon('trash', 15)}</button>`}
      </div>
    </div>
    <div class="set-peer-grid">
      <div class="field" data-field="peerUrl">
        <label class="field-label" for="${urlId}"><span>局域网 / Hub 地址</span><span class="hint">http(s) URL</span></label>
        <div class="set-input-lead">${icon('link', 15)}<input class="input mono" id="${urlId}" type="url" data-peer-field="url" value="${escapeHTML(peer.url)}" placeholder="http://192.168.1.20:8787"${disabledAttr} spellcheck="false" autocomplete="off" inputmode="url"></div>
        <div class="field-error">请输入以 http:// 或 https:// 开头的完整地址。</div>
      </div>
      <div class="field" data-field="peerToken">
        <label class="field-label" for="${tokenId}"><span>访问令牌</span><span class="hint">${escapeHTML(tokenHint)}</span></label>
        <input class="input mono" id="${tokenId}" type="password" data-peer-field="token" value="${escapeHTML(tokenValue)}" placeholder="${escapeHTML(tokenPlaceholder)}"${disabledAttr} autocomplete="new-password" spellcheck="false">
        <div class="field-error">令牌不能超过 4096 个字符。</div>
      </div>
    </div>
    ${detail}
  </div>`;
}

function peersBodyHTML(ctx) {
  const draft = peerDraftOf(ctx);
  const readOnly = !dataAdminAllowed(ctx);
  const statusPeers = Array.isArray(ctx.status?.sync?.peers) ? ctx.status.sync.peers : [];
  const statusMap = new Map(statusPeers.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const savedIds = new Set(savedPeersOf(ctx).map((p) => p.id));
  if (!draft.items.length) {
    return `<div class="set-peer-empty">${icon('server', 18)}<div><strong>还没有额外同步节点</strong><span>${readOnly ? '管理员可在此接入中心 Hub 或局域网直连的另一台设备。' : '点击下方“添加节点”，填入另一台运行 RoboMonitor 的电脑地址即可直连同步；上方单中心服务器配置依然生效。'}</span></div></div>`;
  }
  return `<div class="set-peer-list" role="list">${draft.items.map((peer, index) => peerRowHTML(peer, index, statusMap, savedIds, readOnly)).join('')}</div>`;
}

function peersCardHTML(ctx) {
  const draft = peerDraftOf(ctx);
  const readOnly = !dataAdminAllowed(ctx);
  const total = draft.items.length;
  const enabledCount = draft.items.filter((p) => p.enabled !== false).length;
  const dirty = peersDirty(draft);
  const atMax = total >= MAX_SYNC_PEERS;
  const headBadge = readOnly
    ? `<span class="badge neutral">${icon('lock', 11)}只读 · 仅管理员可编辑</span>`
    : `<span class="badge ${enabledCount ? 'success' : 'neutral'}">${total} 个节点${enabledCount ? ` · ${enabledCount} 已启用` : ''}</span>`;
  return `<form class="card pad set-form set-peers-card" data-form="peers" data-peers-card novalidate autocomplete="off">
    <div class="card-head">
      <div>
        <div class="card-title">${icon('gitBranch', 16)}多节点同步（中心 Hub / 局域网直连 Peer）</div>
        <div class="card-sub">除上方单中心服务器外，还可逐个接入多台运行 server 模式或直连对方的电脑；保存后同步定时器按新节点列表立即重启。</div>
      </div>
      <div class="set-head-actions">${headBadge}</div>
    </div>
    <div class="notice set-peer-note">${icon('info', 15)}<div>每台设备均跑同一套 <code>push/pull</code> 协议；无中心时，对方电脑配置 <code>RM_PEER_SYNC_TOKEN</code> 后填入其局域网地址即可直连同步。</div></div>
    <div class="set-peers-body" data-peers-body>${peersBodyHTML(ctx)}</div>
    <div class="set-form-foot">
      <div class="row wrap">
        <div class="set-dirty" data-peer-dirty${dirty ? '' : ' hidden'}>${icon('edit', 13)}有未保存的修改</div>
        ${saveStatusHTML('peers')}
      </div>
      <div class="set-form-actions">
        <button type="button" class="btn ghost" data-peer-discard${dirty && !readOnly ? '' : ' hidden'}>放弃修改</button>
        ${readOnly ? '' : `<button type="button" class="btn subtle" data-peer-add${atMax ? ' disabled' : ''} title="${atMax ? `最多配置 ${MAX_SYNC_PEERS} 个同步节点` : '添加一个中心 Hub 或局域网直连节点'}">${icon('plus', 14)}添加节点</button>`}
        ${readOnly ? '' : `<button type="submit" class="btn primary" data-peer-save>${icon('save', 15)}保存节点配置</button>`}
      </div>
    </div>
    <div class="set-form-hint">${icon('lock', 12)}<span>节点列表保存在本机 <code>localSettings.syncPeers</code>，不进入同步集合与导出 JSON；访问令牌仅本机可见，非管理员读取时由服务端清空。</span></div>
  </form>`;
}

/* --------------------------------------------------------------------------
   Sync conflicts (GET /api/sync/conflicts) helpers
   -------------------------------------------------------------------------- */

function conflictsCountMeta() {
  if (ui.conflicts === null) {
    if (ui.conflictsError) return { tone: 'danger', text: '读取失败' };
    return { tone: 'neutral', text: '读取中…' };
  }
  const total = ui.conflicts === null ? 0 : Math.max(ui.conflictsTotal, ui.conflicts.length);
  return total > 0 ? { tone: 'warning', text: `${total} 条待处理` } : { tone: 'success', text: '无冲突' };
}

function conflictValueText(raw) {
  const text = String(raw ?? '');
  if (text === '') return '（空）';
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === 'string') return parsed === '' ? '（空字符串）' : parsed;
    if (parsed === null) return 'null';
    return JSON.stringify(parsed);
  } catch (_) {
    return text;
  }
}

function shortText(text, max = 160) {
  const raw = String(text ?? '');
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

function conflictTimeText(createdAt) {
  if (!createdAt) return '时间未知';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return String(createdAt);
  return `${fmtDateTime(createdAt, { year: true })} · ${relativeTime(createdAt)}`;
}

function conflictValHTML(label, valueText, isWinner) {
  const short = shortText(valueText);
  return `<div class="set-conflict-val${isWinner ? ' is-win' : ''}">
    <div class="set-conflict-val-head">
      <span class="set-conflict-val-label">${escapeHTML(label)}</span>
      ${isWinner
    ? `<span class="badge success sm">${icon('check', 10)}胜方</span>`
    : '<span class="badge neutral sm">败方</span>'}
    </div>
    <code class="mono" title="${escapeHTML(valueText)}">${escapeHTML(short)}</code>
  </div>`;
}

function conflictRowHTML(item, allowed) {
  const id = String(item?.id ?? '');
  const collection = String(item?.collection ?? '');
  const recordId = String(item?.recordId ?? '');
  const field = String(item?.field ?? '');
  const winner = item?.winner === 'remote' ? 'remote' : 'local';
  const winnerLabel = winner === 'local' ? '本地胜出 · local' : '远端胜出 · remote';
  const winnerTone = winner === 'local' ? 'accent' : 'violet';
  const localText = conflictValueText(item?.localVal);
  const remoteText = conflictValueText(item?.remoteVal);
  const busy = id !== '' && String(ui.conflictBusyId) === id;
  const disabledAttr = !allowed || busy ? ' disabled' : '';
  const collectionLabel = COLLECTION_LABELS[collection] || collection || '未知集合';
  const timeText = conflictTimeText(item?.createdAt);
  const recordTitle = `${collection} / ${recordId}`;
  return `<div class="set-conflict-row" role="listitem" data-conflict-row="${escapeHTML(id)}">
    <div class="set-conflict-head">
      <span class="badge accent sm">${escapeHTML(collectionLabel)}</span>
      <span class="set-conflict-rec" title="${escapeHTML(recordTitle)}"><span class="dim">记录</span><code class="mono">${escapeHTML(recordId)}</code></span>
      <span class="set-conflict-field"><span class="dim">字段</span><code class="mono">${escapeHTML(field)}</code></span>
      <span class="badge ${winnerTone} sm">${escapeHTML(winnerLabel)}</span>
      <span class="set-conflict-time" title="${escapeHTML(timeText)}">${icon('clock', 12)}${escapeHTML(timeText)}</span>
    </div>
    <div class="set-conflict-values">
      ${conflictValHTML('本地值', localText, winner === 'local')}
      ${conflictValHTML('远端值', remoteText, winner === 'remote')}
    </div>
    <div class="set-conflict-actions">
      <button type="button" class="btn primary sm" data-conflict-action="keep" data-conflict-id="${escapeHTML(id)}"${disabledAttr} title="${allowed ? '保留胜方取值，仅将冲突标记为已解决' : '仅管理员 / 组负责人可处理'}">${icon(busy ? 'refresh' : 'check', 12, busy ? 'set-spin' : '')}保留胜方</button>
      <button type="button" class="btn subtle sm" data-conflict-action="apply_loser" data-conflict-id="${escapeHTML(id)}"${disabledAttr} title="${allowed ? '用败方取值覆盖该字段，记录会进入同步队列' : '仅管理员 / 组负责人可处理'}">${icon('rotate', 12)}采用败方</button>
      <button type="button" class="btn ghost sm" data-conflict-action="dismiss" data-conflict-id="${escapeHTML(id)}"${disabledAttr} title="${allowed ? '忽略该冲突且不修改数据' : '仅管理员 / 组负责人可处理'}">${icon('close', 12)}忽略</button>
      ${allowed ? '' : '<span class="set-conflict-note">仅管理员 / 组负责人可处理</span>'}
    </div>
  </div>`;
}

function conflictsBodyHTML(ctx = liveCtx) {
  const list = ui.conflicts;
  const error = ui.conflictsError;
  const allowed = dataOperateAllowed(ctx);
  if (list === null) {
    if (error) {
      return `<div class="set-backup-error" role="alert">${icon('alert', 17)}<div><strong>冲突记录加载失败</strong><div class="set-error-msg">${escapeHTML(error)}</div></div><button type="button" class="btn subtle sm" data-conflicts-refresh>${icon('refresh', 13)}重试</button></div>`;
    }
    return `<div class="set-backup-loading-note">${icon('refresh', 13, 'set-spin')}<span>正在读取同步冲突记录…</span></div>`;
  }
  const errorNotice = error
    ? `<div class="notice danger set-backup-inline-error">${icon('alert', 15)}<div>刷新冲突记录失败：${escapeHTML(error)} <button type="button" class="link-btn" data-conflicts-refresh>重试</button></div></div>`
    : '';
  if (!list.length) {
    return `${errorNotice}<div class="set-conflict-empty">${emptyHTML({ iconName: 'checkCircle', title: '暂无并发冲突 · HLC 字段级合并运行中', text: '多端同时修改同一字段时会在此留下记录；当前没有需要处理的冲突。' })}</div>`;
  }
  const shown = list.length;
  const total = Math.max(ui.conflictsTotal, shown);
  return `${errorNotice}<div class="set-conflict-list" role="list">${list.map((item) => conflictRowHTML(item, allowed)).join('')}</div>
    <div class="set-backup-count">共 <strong>${total}</strong> 条未解决${total > shown ? ` · 仅展示最近 ${shown} 条` : ''} · 数据来自 <code>GET /api/sync/conflicts</code>${ui.conflictsLoading ? ' · 正在刷新…' : ''}</div>`;
}

function conflictsCardHTML(ctx) {
  const meta = conflictsCountMeta();
  return `<div class="card pad set-conflicts-card" data-conflicts-card>
    <div class="card-head">
      <div>
        <div class="card-title">${icon('gitBranch', 16)}同步冲突记录</div>
        <div class="card-sub">并发编辑同一字段时按 HLC 字段级合并：保留双方取值并等待确认；处理后回落记录并刷新界面。</div>
      </div>
      <div class="set-head-actions">
        <span class="badge ${meta.tone} sm" data-conflicts-count>${escapeHTML(meta.text)}</span>
        <button type="button" class="btn subtle sm" data-conflicts-refresh title="重新读取冲突记录">${icon('refresh', 13)}刷新</button>
      </div>
    </div>
    <div class="set-conflicts-body" data-conflicts-body>${conflictsBodyHTML(ctx)}</div>
    <div class="set-form-hint">${icon('shield', 12)}<span>“保留胜方”只归档冲突；“采用败方”会把败方取值写回记录并进入同步队列；“忽略”仅标记已解决，不修改数据。</span></div>
  </div>`;
}

function hasSyncTarget(settings, sync = null) {
  if (sync?.configured) return true;
  if (String(settings?.syncServerUrl || '').trim()) return true;
  return Array.isArray(settings?.syncPeers) && settings.syncPeers.some((p) => p && p.enabled && String(p.url || '').trim());
}

function navDots(ctx) {
  const status = ctx.status || {};
  const settings = ctx.localSettings || {};
  const sync = status.sync || {};
  const launch = status.launch || {};
  const printers = status.printers || {};
  const bot = status.bot || {};
  const dots = {};
  const configured = hasSyncTarget(settings, sync);
  if (configured) {
    dots.sync = sync.lastError ? 'error' : sync.running ? 'accent' : (sync.lastSyncAt ? 'ok' : 'warn');
  }
  const foundApps = [launch.solidworks?.found, launch.bambustudio?.found].filter(Boolean).length;
  if (foundApps === 2) dots.launch = 'ok';
  else if (foundApps === 1) dots.launch = 'warn';
  if (printers.lastError) dots.bambu = 'error';
  else if (printers.csvExists) dots.bambu = 'ok';
  if (bot.queryEnabled === false) dots.bot = 'error';
  else if (bot.onebot) dots.bot = 'ok';
  if ((status.backups?.latest || []).length) dots.backup = 'ok';
  return dots;
}

function webhookRawInput(settings) {
  if (ui.webhookBase !== null) return ui.webhookBase;
  return String(settings?.syncServerUrl || '').trim() || location.origin;
}

function webhookBaseOf(settings) {
  const raw = String(webhookRawInput(settings) ?? '').trim();
  const stripped = raw.replace(/\/+$/, '');
  if (!stripped) return { base: location.origin, valid: true };
  if (!isHttpUrl(stripped)) return { base: location.origin, valid: false };
  return { base: stripped, valid: true };
}

/* --------------------------------------------------------------------------
   Static HTML builders
   -------------------------------------------------------------------------- */

function sectionHeadHTML(iconName, title, sub, side = '') {
  return `<header class="set-sec-head">
    <span class="set-sec-ico">${icon(iconName, 18)}</span>
    <div class="set-sec-head-main">
      <h2 class="set-sec-title">${escapeHTML(title)}</h2>
      <p class="set-sec-sub">${escapeHTML(sub)}</p>
    </div>
    ${side ? `<div class="set-sec-side">${side}</div>` : ''}
  </header>`;
}

function overviewHTML(ctx) {
  const settings = ctx.localSettings || {};
  const status = ctx.status || {};
  const sync = status.sync || {};
  const backups = status.backups || {};
  const latest = Array.isArray(backups.latest) ? backups.latest[0] : null;
  const configured = hasSyncTarget(settings, sync);
  const state = syncStateOf(sync, configured);
  const syncTone = SYNC_BADGE_TONE[state.tone] || 'neutral';
  const mode = ctx.state?.mode || 'local';
  const version = ctx.state?.version || '1.0.0';
  const dataDir = dataDirOf(backups.dir);
  const syncSub = configured
    ? (sync.running ? '正在同步…' : (sync.lastSyncAt
      ? `最近同步 ${fmtDateTime(sync.lastSyncAt, { year: true })}`
      : (sync.enabled === false ? '自动同步已关闭' : '等待首次同步')))
    : '仅本机使用 · 不连接服务器';
  const backupValue = latest ? relativeTime(latest.createdAt) : '尚无备份';
  const backupSub = latest
    ? `${fmtDateTime(latest.createdAt, { year: true })} · ${formatBytes(latest.bytes)}`
    : '可在“备份与导出”中立即创建';
  const iconTone = ['accent', 'success', 'danger', 'warning'].includes(syncTone) ? syncTone : '';
  return `<section class="card set-overview" aria-label="本机状态摘要">
    <div class="set-ov-item">
      <span class="set-ov-ico accent">${icon('shield', 17)}</span>
      <div class="set-ov-main">
        <div class="set-ov-label">运行模式</div>
        <div class="set-ov-value"><span class="set-ov-strong">${mode === 'local' ? '本地模式' : '服务模式'}</span><span class="badge sm neutral">v${escapeHTML(version)}</span></div>
        <div class="set-ov-sub">界面渲染、数据库与快捷启动均在本机</div>
      </div>
    </div>
    <div class="set-ov-item">
      <span class="set-ov-ico ${iconTone}">${icon(state.iconName, 17, state.tone === 'running' ? 'set-spin' : '')}</span>
      <div class="set-ov-main">
        <div class="set-ov-label">数据同步</div>
        <div class="set-ov-value"><span class="badge ${syncTone} set-ov-badge">${escapeHTML(state.badge)}</span></div>
        <div class="set-ov-sub" title="${escapeHTML(syncSub)}">${escapeHTML(syncSub)}</div>
      </div>
    </div>
    <div class="set-ov-item">
      <span class="set-ov-ico violet">${icon('database', 17)}</span>
      <div class="set-ov-main">
        <div class="set-ov-label">最近备份</div>
        <div class="set-ov-value"><span class="set-ov-strong">${escapeHTML(backupValue)}</span></div>
        <div class="set-ov-sub" title="${escapeHTML(backupSub)}">${escapeHTML(backupSub)}</div>
      </div>
    </div>
    <div class="set-ov-item set-ov-item-dir">
      <span class="set-ov-ico">${icon('hardDrive', 17)}</span>
      <div class="set-ov-main">
        <div class="set-ov-label">数据目录</div>
        <div class="set-ov-value set-ov-path mono" title="${escapeHTML(dataDir || '')}">${escapeHTML(dataDir || '—')}</div>
        <div class="set-ov-sub">SQLite 数据库与 backups/ 备份均在此</div>
      </div>
    </div>
  </section>`;
}

function searchBarHTML() {
  return `<div class="toolbar set-search-bar" role="search" aria-label="搜索设置分区">
    <div class="search-field" style="flex:1 1 280px;max-width:460px">
      ${icon('search', 15)}
      <input class="input" id="set-section-search" type="search" value="${escapeHTML(ui.search)}" placeholder="搜索设置分区，如：主题、同步、看板、备份…" aria-label="搜索设置分区" autocomplete="off" spellcheck="false">
    </div>
    <span class="dim tiny" data-set-search-count aria-live="polite"></span>
    <button type="button" class="btn ghost sm" data-set-search-clear ${ui.search.trim() ? '' : 'hidden'}>${icon('close', 12)}清空搜索</button>
    <span class="set-foot-hint" style="margin-left:auto">${icon('info', 12)}按分区标题与说明实时筛选并高亮</span>
  </div>
  <div class="notice" data-set-search-empty hidden style="margin-bottom:12px">${icon('search', 15)}<div><strong>没有匹配的设置分区</strong><div class="dim tiny">试试更短的关键词，或点击“清空搜索”。</div></div></div>`;
}

function subnavHTML(ctx) {
  const dots = navDots(ctx);
  return `<aside class="set-side" aria-label="设置分区导航">
    <div class="set-side-card">
      <div class="set-side-title">设置分区</div>
      <nav class="set-side-nav" aria-label="页面内分区">
        ${SECTION_LIST.map((sec) => {
          const active = ui.activeSection === sec.id;
          const dot = dots[sec.key];
          return `<button type="button" class="set-nav-btn${active ? ' active' : ''}" data-set-jump="${sec.id}"${active ? ' aria-current="true"' : ''}>
            <span class="set-nav-ico">${icon(sec.iconName, 16)}</span>
            <span class="set-nav-label">${escapeHTML(sec.label)}</span>
            <span class="set-nav-dot${dot ? ` ${dot}` : ''}" aria-hidden="true"></span>
          </button>`;
        }).join('')}
      </nav>
      <div class="set-side-note">
        <span class="set-side-note-ico">${icon('lock', 14)}</span>
        <div><strong>本地优先</strong><span>设置只保存在这台电脑，不进入同步集合与导出 JSON。</span></div>
      </div>
    </div>
  </aside>`;
}

function teamSectionHTML(ctx) {
  const team = ctx.summary?.team || {};
  const teamName = team.teamName || 'RoboMaster 战队';
  const season = team.season || '未设置赛季';
  const goal = team.goal || '';
  const motto = team.motto || '';
  const operations = clamp(num(team.operations));
  const overall = clamp(num(team.overall));
  const groups = [
    { label: '机械', value: clamp(num(team.groups?.mechanical)), tone: 'mechanical' },
    { label: '电控', value: clamp(num(team.groups?.electrical)), tone: 'electrical' },
    { label: '算法', value: clamp(num(team.groups?.algorithm)), tone: 'algorithm' },
    { label: '硬件', value: clamp(num(team.groups?.hardware)), tone: 'hardware' },
    { label: '运营', value: operations, tone: 'operations' },
  ];
  return `<section class="set-sec" id="set-team" data-set-section="set-team">
    ${sectionHeadHTML('flag', '队伍信息', '展示当前战队档案与进度口径；修改后会立即生效并进入同步队列，影响总览与进度页。', '<span class="badge accent">业务记录 · 参与同步</span>')}
    <div class="card pad set-team-card">
      <div class="set-team-top">
        <div class="set-team-ident">
          <span class="set-team-crest">${icon('flag', 23)}</span>
          <div class="set-team-info">
            <div class="set-team-name-row">
              <h3 class="set-team-name">${escapeHTML(teamName)}</h3>
              <span class="badge accent">${icon('calendar', 11)}${escapeHTML(season)}</span>
            </div>
            <div class="set-team-meta">
              <span class="set-team-goal">${icon('target', 13)}<span class="dim">赛季目标</span><strong>${escapeHTML(goal || '未设置')}</strong></span>
            </div>
          </div>
        </div>
        <div class="set-team-actions">
          <button type="button" class="btn primary" data-edit-team>${icon('edit', 14)}编辑队伍信息</button>
          <span class="set-team-scope">${icon('cloud', 12)}随战队数据同步</span>
        </div>
      </div>
      ${motto
    ? `<blockquote class="set-team-motto"><span class="set-team-motto-mark" aria-hidden="true">“</span><span>${escapeHTML(motto)}</span><span class="set-team-motto-mark" aria-hidden="true">”</span></blockquote>`
    : `<div class="set-team-motto is-empty">${icon('edit', 13)}<span>还没有战队口号，点击“编辑队伍信息”写下一句。</span></div>`}
      <div class="set-team-insight">
        <div class="set-team-ring">${ringHTML(overall, {
    size: 92, stroke: 8, label: '队伍总进度', ariaLabel: `队伍总进度 ${overall}%`,
  })}</div>
        <div class="set-team-insight-main">
          <div class="set-team-insight-title">${icon('info', 14)}运营进度如何影响总进度？</div>
          <p class="set-team-insight-desc">队伍总进度 = 机械、电控、算法、硬件四个车辆组与“运营”五组进度等权平均。“运营”这一组就取队伍运营进度 <strong>${operations}%</strong>，占整体 <strong>1/5</strong>；当前队伍总进度为 <strong>${overall}%</strong>。</p>
          <div class="set-group-bars" aria-label="五组进度">
            ${groups.map((group) => `<div class="set-group">
              <div class="set-group-meta"><span>${escapeHTML(group.label)}</span><strong>${group.value}<small>%</small></strong></div>
              <div class="progress thin ${group.tone}" role="img" aria-label="${escapeHTML(group.label)}进度 ${group.value}%"><i style="width:${group.value}%"></i></div>
            </div>`).join('')}
          </div>
        </div>
      </div>
    </div>
  </section>`;
}

function themeSectionHTML(ctx) {
  const settings = ctx.localSettings || {};
  const theme = THEME_OPTIONS.some((item) => item.value === settings.theme) ? settings.theme : 'system';
  const resolved = document.documentElement.dataset.theme === 'dark' ? '深色' : '浅色';
  const resolvedText = `当前渲染：<strong>${resolved}</strong>${theme === 'system' ? ' · 跟随系统外观' : ` · 已固定为${escapeHTML(THEME_LABELS[theme] || theme)}`}`;
  return `<section class="set-sec" id="set-theme" data-set-section="set-theme">
    ${sectionHeadHTML('sparkles', '外观主题', '支持跟随系统或固定浅色 / 深色主题，并可自定义强调色、背景与界面密度；背景图仅存本机，登录偏好可同步。', '<span class="badge neutral">外观存本机 · 登录偏好可同步</span>')}
    <div class="card pad set-theme-card">
      <div class="set-theme-copy">
        <span class="set-theme-visual" aria-hidden="true">${icon('sparkles', 18)}</span>
        <div>
          <div class="card-title">${icon('layers', 16)}显示与主题偏好</div>
          <div class="card-sub set-theme-sub">切换主题后立即生效，仅保存在当前浏览器与本机，不会覆盖其他队员的设备偏好。</div>
        </div>
      </div>
      <div class="set-theme-pick">
        <div class="segmented set-seg" role="radiogroup" aria-label="外观主题">
          ${THEME_OPTIONS.map((opt) => `<button type="button" class="seg-btn${theme === opt.value ? ' active' : ''}" role="radio" aria-checked="${theme === opt.value}" data-theme-pick="${opt.value}">${icon(opt.iconName, 14)}${escapeHTML(opt.label)}</button>`).join('')}
        </div>
        <div class="set-theme-resolved" data-theme-resolved aria-live="polite">${resolvedText}</div>
        ${saveStatusHTML('theme')}
      </div>
    </div>
  </section>`;
}

function syncFormHTML(ctx) {
  const settings = ctx.localSettings || {};
  const configured = hasSyncTarget(settings, ctx.status?.sync);
  const savedUrl = String(settings.syncServerUrl ?? '');
  const savedToken = String(settings.syncToken ?? '');
  const rawInterval = Number(settings.syncIntervalSec);
  const savedInterval = Number.isInteger(rawInterval) && rawInterval >= 5 && rawInterval <= 86400
    ? String(rawInterval) : '20';
  const savedAuto = settings.autoSync !== false;
  const urlVal = draftText('sync.syncServerUrl', savedUrl);
  const tokenVal = draftText('sync.syncToken', savedToken);
  const intervalVal = draftText('sync.syncIntervalSec', savedInterval);
  const autoChecked = draftChecked('sync.autoSync', savedAuto);
  const tokenSaved = savedToken.trim() !== '';
  return `<form class="card pad set-form set-sync-form" data-form="sync" novalidate autocomplete="off">
    <div class="card-head">
      <div>
        <div class="card-title">${icon('server', 16)}同步服务器</div>
        <div class="card-sub">填写运行 server 模式或 Docker 同步服务的那台设备的地址与令牌；保存后同步定时器立即按新配置重启。</div>
      </div>
      <span class="badge ${configured ? 'success' : 'neutral'}">${configured ? '已配置' : '未配置'}</span>
    </div>
    <div class="set-field-stack">
      <div class="field" data-field="syncServerUrl">
        <label class="field-label" for="set-sync-url"><span>同步服务器地址</span><span class="hint">http(s) URL · 留空则仅本机使用</span></label>
        <div class="set-input-lead">${icon('link', 15)}<input class="input mono" type="url" id="set-sync-url" data-draft="sync.syncServerUrl" data-saved="${escapeHTML(savedUrl)}" value="${escapeHTML(urlVal)}" placeholder="http://192.168.1.10:8787" spellcheck="false" autocomplete="off" inputmode="url"></div>
        <div class="field-error">请输入以 http:// 或 https:// 开头的完整地址，或留空停用同步。</div>
      </div>
      <div class="field" data-field="syncToken">
        <label class="field-label" for="set-sync-token"><span>同步令牌</span><span class="hint">${tokenSaved ? '已保存 · 仅本机可见' : '与服务器 RM_SYNC_TOKEN 保持一致'}</span></label>
        <div class="set-secret">
          <input class="input mono" type="password" id="set-sync-token" data-draft="sync.syncToken" data-saved="${escapeHTML(savedToken)}" value="${escapeHTML(tokenVal)}" placeholder="填写服务端 RM_SYNC_TOKEN 对应的令牌" autocomplete="new-password" spellcheck="false">
          <button type="button" class="icon-btn set-secret-toggle" data-toggle-secret="set-sync-token" aria-label="显示令牌" aria-pressed="false" title="显示令牌">${icon('eye', 16)}</button>
        </div>
        <div class="field-error">同步令牌不能超过 4096 个字符。</div>
      </div>
    </div>
    <div class="set-schedule">
      <div class="field" data-field="syncIntervalSec">
        <label class="field-label" for="set-sync-interval"><span>同步间隔</span><span class="hint">秒 · 最小 5</span></label>
        <div class="set-unit-input">
          <input class="input" type="number" id="set-sync-interval" data-draft="sync.syncIntervalSec" data-saved="${escapeHTML(savedInterval)}" value="${escapeHTML(intervalVal)}" min="5" max="86400" step="1" inputmode="numeric" placeholder="20">
          <span class="set-unit-suffix">秒</span>
        </div>
        <div class="field-error">请输入 5–86400 之间的整数秒数（默认 20）。</div>
      </div>
      <div class="field" data-field="autoSync">
        <label class="field-label" for="set-sync-auto"><span>自动同步</span><span class="hint">关闭后仅手动同步</span></label>
        <label class="set-toggle-inline" for="set-sync-auto">
          <span class="set-toggle-inline-state" data-switch-state data-on="已开启 · 按间隔同步" data-off="已关闭 · 仅手动同步">${autoChecked ? '已开启 · 按间隔同步' : '已关闭 · 仅手动同步'}</span>
          <span class="switch"><input type="checkbox" id="set-sync-auto" data-draft="sync.autoSync" data-saved="${savedAuto ? '1' : '0'}" ${autoChecked ? 'checked' : ''}><span class="switch-track"></span></span>
        </label>
      </div>
    </div>
    <div class="set-form-foot">
      <div class="row wrap">
        <div class="set-dirty" data-dirty-note hidden>${icon('edit', 13)}有未保存的修改</div>
        ${saveStatusHTML('sync')}
      </div>
      <div class="set-form-actions">
        <button type="button" class="btn ghost" data-discard="sync" hidden>放弃修改</button>
        <button type="submit" class="btn primary">${icon('save', 15)}保存同步配置</button>
      </div>
    </div>
    <div class="set-form-hint">${icon('lock', 12)}<span>地址与令牌只保存在本机 <code>localSettings</code>，不会进入同步集合、导出 JSON 或日志；保存后同步定时器会立即按新配置重启。</span></div>
  </form>`;
}

function syncStatusHTML(ctx, state, configured, autoSync) {
  const settings = ctx.localSettings || {};
  const sync = ctx.status?.sync || {};
  const lastError = String(sync.lastError || '').trim();
  const lastSyncAt = sync.lastSyncAt || null;
  const pending = Math.max(0, Math.round(num(sync.pending)));
  const pushed = Math.max(0, Math.round(num(sync.pushed)));
  const pulled = Math.max(0, Math.round(num(sync.pulled)));
  const serverUrl = String(settings.syncServerUrl || '').trim();
  const rawInterval = Number(settings.syncIntervalSec);
  const interval = Number.isInteger(rawInterval) && rawInterval >= 5 ? rawInterval : 20;
  const badgeTone = SYNC_BADGE_TONE[state.tone] || 'neutral';
  const spinning = state.tone === 'running';
  return `<div class="card pad set-sync-state tone-${state.tone}" data-sync-state="${state.tone}">
    <div class="set-sync-head">
      <span class="set-state-ico">${icon(state.iconName, 22, spinning ? 'set-spin' : '')}</span>
      <div class="set-state-copy">
        <div class="set-state-over">同步状态</div>
        <div class="set-state-title">${escapeHTML(state.title)}</div>
        <div class="set-state-desc">${escapeHTML(state.desc)}</div>
      </div>
      <span class="badge ${badgeTone} set-state-badge">${escapeHTML(state.badge)}</span>
    </div>
    <div class="set-stat-row">
      <div class="set-stat"><span class="set-stat-label">待推送</span><span class="set-stat-value">${pending}<small> 条</small></span></div>
      <div class="set-stat"><span class="set-stat-label">上次推送</span><span class="set-stat-value">${pushed}<small> 条</small></span></div>
      <div class="set-stat"><span class="set-stat-label">上次拉取</span><span class="set-stat-value">${pulled}<small> 条</small></span></div>
    </div>
    <dl class="set-kv">
      <div><dt>最近同步</dt><dd>${lastSyncAt ? `${escapeHTML(fmtDateTime(lastSyncAt, { year: true }))}<span class="set-kv-soft"> · ${escapeHTML(relativeTime(lastSyncAt))}</span>` : '<span class="set-kv-soft">尚未同步</span>'}</dd></div>
      <div><dt>同步间隔</dt><dd>${autoSync ? `每 ${interval} 秒自动同步` : '自动同步已关闭'}</dd></div>
      <div><dt>服务器</dt><dd class="mono set-kv-url" title="${escapeHTML(serverUrl)}">${configured ? escapeHTML(serverUrl) : '<span class="set-kv-soft">未配置</span>'}</dd></div>
    </dl>
    ${lastError ? `<div class="notice danger set-sync-error" role="alert">${icon('alert', 16)}<div class="set-sync-error-main"><strong>最近一次同步失败</strong><div class="set-sync-error-msg">${escapeHTML(lastError)}</div><div class="set-sync-error-note">错误信息已由服务端脱敏；排查时请先核对服务器地址、令牌与网络连通性。</div></div></div>` : ''}
    <div class="set-state-actions">
      <button type="button" class="btn primary" data-sync-now ${!configured || sync.running ? 'disabled' : ''} title="${!configured ? '请先填写并保存同步服务器地址' : (sync.running ? '同步正在进行中' : '立即推送本地变更并拉取远端更新')}">${icon(sync.running ? 'refresh' : 'sync', 15, sync.running ? 'set-spin' : '')}${sync.running ? '同步中…' : '立即同步'}</button>
      <button type="button" class="btn subtle" data-sync-backup ${configured ? '' : 'disabled'} title="${configured ? '请求远端服务器创建一份 SQLite 备份' : '未配置同步服务器，无法请求远端备份'}">${icon('cloudCheck', 15)}请求服务器备份</button>
      <button type="button" class="btn ghost set-copy-example" data-copy-server-example title="查看并复制 server 模式启动命令与 .env 变量说明（不含真实令牌）">${icon('copy', 14)}复制服务端配置示例</button>
    </div>
    <div class="set-state-foot">${icon('shield', 12)}<span>${configured ? '同步只传输 12 个业务集合；本地设置、令牌、路径与打印机密钥不参与同步。' : '尚未配置服务器时，所有数据只保存在本机 SQLite 数据库中。'}</span></div>
  </div>`;
}

function quickstartHTML(ctx, configured) {
  const open = ui.quickstartOpen === null ? !configured : Boolean(ui.quickstartOpen);
  return `<div class="card set-quickstart">
    <div class="set-qs-head">
      <div class="set-qs-title-wrap">
        <span class="set-qs-ico">${icon('sparkles', 17)}</span>
        <div>
          <div class="set-qs-title">${configured ? '服务端速查 · 随时可以再启动一个同步节点' : '还没有同步服务器？单机使用无需配置'}</div>
          <div class="set-qs-sub">${configured ? '需要新增一个同步节点或迁移服务器时，参考以下三步即可。' : '单机使用无需任何服务器。需要多台设备共用同一份战队数据时，在另一台电脑、NAS 或 Docker 主机上启动 server 模式即可。'}</div>
        </div>
      </div>
      <button type="button" class="btn ghost sm set-qs-toggle" data-toggle-quickstart aria-expanded="${open}" aria-controls="set-quickstart-body">${icon('list', 13)}<span data-qs-toggle-text>${open ? '收起说明' : '展开说明'}</span><span class="set-qs-chev" data-qs-chevron>${icon(open ? 'chevronDown' : 'chevronRight', 14)}</span></button>
    </div>
    <div class="set-qs-body" id="set-quickstart-body" data-quickstart-body ${open ? '' : 'hidden'}>
      <div class="set-qs-steps">
        <div class="set-qs-step">
          <span class="set-qs-no">1</span>
          <div class="set-qs-step-main">
            <div class="set-qs-step-title">Node 直接运行</div>
            <div class="set-qs-code-row"><code class="set-qs-code">${escapeHTML(NODE_SERVER_CMD)}</code><button type="button" class="btn subtle sm icon-only" data-copy-text="${escapeHTML(NODE_SERVER_CMD)}" data-copy-message="已复制 Node 启动命令" title="复制命令" aria-label="复制 Node 启动命令">${icon('copy', 13)}</button></div>
            <div class="set-qs-desc">server 模式默认监听 <code>0.0.0.0:8787</code>，只提供同步、机器人查询与备份 API，不托管界面。</div>
          </div>
        </div>
        <div class="set-qs-step">
          <span class="set-qs-no">2</span>
          <div class="set-qs-step-main">
            <div class="set-qs-step-title">Docker Compose</div>
            <div class="set-qs-code-row"><code class="set-qs-code">${escapeHTML(DOCKER_CMD)}</code><button type="button" class="btn subtle sm icon-only" data-copy-text="${escapeHTML(DOCKER_CMD)}" data-copy-message="已复制 Docker 启动命令" title="复制命令" aria-label="复制 Docker 启动命令">${icon('copy', 13)}</button></div>
            <div class="set-qs-desc">先复制 <code>.env.example</code> 为 <code>.env</code> 并至少填写 <code>RM_SYNC_TOKEN</code>；数据保存在命名卷 <code>rm_data</code>。</div>
          </div>
        </div>
        <div class="set-qs-step">
          <span class="set-qs-no">3</span>
          <div class="set-qs-step-main">
            <div class="set-qs-step-title">回到本页连接</div>
            <div class="set-qs-desc">把服务器地址（如 <code>http://192.168.1.10:8787</code>）与同一个令牌填入“同步服务器”表单；保存后会自动尝试同步，随后点击“立即同步”确认即可。</div>
          </div>
        </div>
      </div>
      <div class="set-qs-foot">
        <button type="button" class="btn subtle sm" data-copy-server-example>${icon('copy', 13)}查看并复制完整配置示例</button>
        <span class="set-qs-foot-note">${icon('info', 12)}示例不含真实令牌；完整变量说明见仓库根目录 <code>.env.example</code>。</span>
      </div>
    </div>
  </div>`;
}

function syncSectionHTML(ctx) {
  const settings = ctx.localSettings || {};
  const sync = ctx.status?.sync || {};
  const configured = hasSyncTarget(settings, sync);
  const state = syncStateOf(sync, configured);
  const autoSync = settings.autoSync !== false;
  return `<section class="set-sec" id="set-sync" data-set-section="set-sync">
    ${sectionHeadHTML('cloud', '数据同步', '本地渲染与本地数据库；服务器只负责多端同步与备份。Docker 部署的 server 模式不托管界面，只提供 JSON API。', `<span class="badge ${configured ? 'success' : 'neutral'}">${configured ? '已配置服务器' : '仅本机使用'}</span>`)}
    <div class="set-grid set-grid-sync">
      ${syncFormHTML(ctx)}
      ${syncStatusHTML(ctx, state, configured, autoSync)}
    </div>
    ${peersCardHTML(ctx)}
    ${conflictsCardHTML(ctx)}
    ${quickstartHTML(ctx, configured)}
  </section>`;
}

function launchAppRowHTML(opts) {
  const {
    target, label, iconName, tone, inputId, draftKey, fieldName,
    savedValue, value, placeholder, status,
  } = opts;
  const found = Boolean(status?.found);
  const source = SOURCE_LABELS[status?.source] || '';
  const effective = found && status?.path ? String(status.path) : '';
  return `<div class="set-launch-row" data-launch-row="${target}">
    <div class="set-launch-ident">
      <span class="set-launch-ico ${tone}">${icon(iconName, 19)}</span>
      <div class="set-launch-info">
        <div class="set-launch-name">${escapeHTML(label)}</div>
        <div class="set-launch-status"><span class="dot ${found ? 'success' : ''}"></span><span class="${found ? 'set-ok-text' : 'dim'}">${found ? '已找到' : '未找到'}</span>${source ? `<span class="dim">·</span><span class="dim">${escapeHTML(source)}</span>` : ''}</div>
        <div class="set-launch-effective" title="${escapeHTML(effective || '未检测到应用')}"><span class="dim">生效路径</span><code>${escapeHTML(effective || '未检测到，请填写右侧路径并保存')}</code></div>
      </div>
    </div>
    <div class="set-launch-edit">
      <div class="field" data-field="${fieldName}">
        <label class="field-label" for="${inputId}"><span>${escapeHTML(label)} 路径</span><span class="hint">留空则自动探测</span></label>
        <div class="set-path-row">
          <input class="input mono" type="text" id="${inputId}" data-draft="${draftKey}" data-saved="${escapeHTML(savedValue)}" value="${escapeHTML(value)}" placeholder="${escapeHTML(placeholder)}" spellcheck="false" autocomplete="off">
          <button type="button" class="btn subtle set-test-btn" data-launch-test="${target}" ${found ? '' : 'disabled'} title="${found ? `会实际启动本机 ${escapeHTML(label)}，请确认后再点击` : '未找到应用；请先填写有效路径并保存'}">${icon('play', 13)}测试打开</button>
        </div>
        <div class="field-error">路径不能包含非法字符，且不超过 2048 个字符。</div>
      </div>
    </div>
  </div>`;
}

function launchSectionHTML(ctx) {
  const settings = ctx.localSettings || {};
  const launch = ctx.status?.launch || {};
  const swStatus = launch.solidworks || { found: false, path: '', source: 'missing' };
  const bsStatus = launch.bambustudio || { found: false, path: '', source: 'missing' };
  const swSaved = String(settings.solidworksPath ?? '');
  const bsSaved = String(settings.bambuStudioPath ?? '');
  const forumSaved = String(settings.forumUrl ?? '');
  const swVal = draftText('launch.solidworksPath', swSaved);
  const bsVal = draftText('launch.bambuStudioPath', bsSaved);
  const forumVal = draftText('launch.forumUrl', forumSaved);
  const forumOk = isHttpUrl(forumSaved);
  const forumState = forumOk ? '可打开' : (forumSaved ? '地址无效' : '未设置地址');
  return `<section class="set-sec" id="set-launch" data-set-section="set-launch">
    ${sectionHeadHTML('rocket', '本地快捷启动', '在本机直接打开 SolidWorks、Bambu Studio 与 RoboMaster 论坛。路径仅保存在本机，不进入同步集合；自动检测只扫描本机安装位置。', '<span class="badge neutral">仅本机生效</span>')}
    <form class="card pad set-launch-card" data-form="launch" novalidate autocomplete="off">
      <div class="card-head set-launch-head">
        <div>
          <div class="card-title">${icon('rocket', 16)}本机应用与链接</div>
          <div class="card-sub">自动检测会扫描常见安装位置与环境变量，并尝试注册表 / 开始菜单；仅在原路径为空或无效时写回检测结果。</div>
        </div>
        <div class="set-head-actions">
          <button type="button" class="btn subtle" data-detect-apps>${icon('search', 14)}自动检测</button>
        </div>
      </div>
      <div class="set-launch-rows">
        ${launchAppRowHTML({
    target: 'solidworks', label: 'SolidWorks', iconName: 'cube', tone: 'amber',
    inputId: 'set-sw-path', draftKey: 'launch.solidworksPath', fieldName: 'solidworksPath',
    savedValue: swSaved, value: swVal,
    placeholder: '留空自动探测，如 D:\\Software\\SW\\SOLIDWORKS\\SLDWORKS.exe',
    status: swStatus,
  })}
        ${launchAppRowHTML({
    target: 'bambustudio', label: 'Bambu Studio', iconName: 'printer', tone: 'accent',
    inputId: 'set-bs-path', draftKey: 'launch.bambuStudioPath', fieldName: 'bambuStudioPath',
    savedValue: bsSaved, value: bsVal,
    placeholder: '留空自动探测，如 D:\\Software\\Bambu Studio\\bambu-studio.exe',
    status: bsStatus,
  })}
        <div class="set-launch-row" data-launch-row="forum">
          <div class="set-launch-ident">
            <span class="set-launch-ico violet">${icon('globe', 19)}</span>
            <div class="set-launch-info">
              <div class="set-launch-name">RoboMaster 论坛</div>
              <div class="set-launch-status"><span class="dot ${forumOk ? 'success' : ''}"></span><span class="${forumOk ? 'set-ok-text' : 'dim'}">${forumState}</span><span class="dim">·</span><span class="dim">系统默认浏览器</span></div>
              <div class="set-launch-effective" title="${escapeHTML(forumSaved || '尚未设置论坛地址')}"><span class="dim">当前地址</span><code>${escapeHTML(forumSaved || '尚未设置论坛地址')}</code></div>
            </div>
          </div>
          <div class="set-launch-edit">
            <div class="field" data-field="forumUrl">
              <label class="field-label" for="set-forum-url"><span>论坛 URL</span><span class="hint">仅支持 http:// 或 https://</span></label>
              <div class="set-path-row">
                <input class="input mono" type="url" id="set-forum-url" data-draft="launch.forumUrl" data-saved="${escapeHTML(forumSaved)}" value="${escapeHTML(forumVal)}" placeholder="https://bbs.robomaster.com" spellcheck="false" autocomplete="off" inputmode="url">
                <button type="button" class="btn subtle set-test-btn" data-launch-test="forum" ${forumOk ? '' : 'disabled'} title="${forumOk ? '会用系统默认浏览器打开该论坛地址' : '请先填写并保存有效的论坛地址'}">${icon('play', 13)}测试打开</button>
              </div>
              <div class="field-error">请输入 http:// 或 https:// 开头的论坛地址，或留空停用。</div>
            </div>
          </div>
        </div>
      </div>
      <div class="set-form-foot">
        <div class="row wrap">
          <div class="set-dirty" data-dirty-note hidden>${icon('edit', 13)}有未保存的修改</div>
          ${saveStatusHTML('launch')}
        </div>
        <div class="set-form-actions set-launch-actions">
          <span class="set-foot-hint">${icon('info', 12)}“测试打开”会实际启动本机应用或浏览器；路径仅保存在本机。</span>
          <button type="button" class="btn ghost" data-discard="launch" hidden>放弃修改</button>
          <button type="submit" class="btn primary">${icon('save', 15)}保存路径配置</button>
        </div>
      </div>
    </form>
  </section>`;
}

function bambuSectionHTML(ctx) {
  const settings = ctx.localSettings || {};
  const printers = ctx.status?.printers || {};
  const summary = ctx.summary?.printers || {};
  const savedDir = String(settings.bambuDataDir ?? '');
  const dirVal = draftText('bambu.bambuDataDir', savedDir);
  const autoSaved = settings.bambuAutoImport !== false;
  const mqttSaved = settings.bambuMqttEnabled !== false;
  const autoChecked = draftChecked('bambu.bambuAutoImport', autoSaved);
  const mqttChecked = draftChecked('bambu.bambuMqttEnabled', mqttSaved);
  const snapshotTotal = Math.max(0, Math.round(num(summary.total)));
  const snapshotOnline = Math.max(0, Math.round(num(summary.online)));
  const snapshotPrinting = Math.max(0, Math.round(num(summary.printing)));
  const csvExists = Boolean(printers.csvExists);
  const configExists = Boolean(printers.configExists);
  const lastError = String(printers.lastError || '').trim();
  return `<section class="set-sec" id="set-bambu" data-set-section="set-bambu">
    ${sectionHeadHTML('printer', 'Bambu 打印机数据', '复用 bambu-auto-notify 的 data 目录读取 print_log.csv 与 config.json；MQTT 仅在本机局域网内以只读方式采集实时状态。', '<a class="section-link" href="#/printers">前往打印机' + icon('chevronRight', 13) + '</a>')}
    <div class="set-grid set-grid-bambu">
      <form class="card pad set-form set-bambu-form" data-form="bambu" novalidate autocomplete="off">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('folder', 16)}数据源与采集</div>
            <div class="card-sub">保存后立即重载打印机服务：重新导入 CSV 并按开关重连或断开 MQTT。</div>
          </div>
          <span class="badge ${csvExists ? 'success' : 'neutral'}">${csvExists ? 'CSV 已找到' : 'CSV 未找到'}</span>
        </div>
        <div class="field" data-field="bambuDataDir">
          <label class="field-label" for="set-bambu-dir"><span>Bambu 数据目录</span><span class="hint">包含 print_log.csv 与 config.json</span></label>
          <input class="input mono" type="text" id="set-bambu-dir" data-draft="bambu.bambuDataDir" data-saved="${escapeHTML(savedDir)}" value="${escapeHTML(dirVal)}" placeholder="例如 D:\\bambu-auto-notify\\data 或 /path/to/bambu/data" spellcheck="false" autocomplete="off">
          <div class="field-error">目录不能包含非法字符，且不超过 2048 个字符。</div>
        </div>
        <div class="set-toggle-list">
          <label class="set-toggle-card${autoChecked ? ' on' : ''}" for="set-bambu-auto">
            <span class="set-toggle-main">
              <span class="set-toggle-title">${icon('file', 14)}自动导入 CSV</span>
              <span class="set-toggle-desc">每 60 秒检查 print_log.csv 变化，整表以 CSV 为准更新打印任务；不触碰手动导入来源的记录。</span>
            </span>
            <span class="switch"><input type="checkbox" id="set-bambu-auto" data-draft="bambu.bambuAutoImport" data-saved="${autoSaved ? '1' : '0'}" ${autoChecked ? 'checked' : ''}><span class="switch-track"></span></span>
          </label>
          <label class="set-toggle-card${mqttChecked ? ' on' : ''}" for="set-bambu-mqtt">
            <span class="set-toggle-main">
              <span class="set-toggle-title">${icon('wifi', 14)}MQTT 实时状态</span>
              <span class="set-toggle-desc">局域网只读连接打印机并更新实时快照；access_code 只在本机服务内使用，不输出、不同步。</span>
            </span>
            <span class="switch"><input type="checkbox" id="set-bambu-mqtt" data-draft="bambu.bambuMqttEnabled" data-saved="${mqttSaved ? '1' : '0'}" ${mqttChecked ? 'checked' : ''}><span class="switch-track"></span></span>
          </label>
        </div>
        <div class="set-form-foot">
          <div class="row wrap">
            <div class="set-dirty" data-dirty-note hidden>${icon('edit', 13)}有未保存的修改</div>
            ${saveStatusHTML('bambu')}
          </div>
          <div class="set-form-actions">
            <button type="button" class="btn ghost" data-discard="bambu" hidden>放弃修改</button>
            <button type="submit" class="btn primary">${icon('refresh', 15)}保存并重载</button>
          </div>
        </div>
      </form>
      <div class="card pad set-bambu-state">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('activity', 16)}当前生效状态</div>
            <div class="card-sub">来自本机打印机服务的实时反馈；配置目录不存在时实际目录会自动回退。</div>
          </div>
          <span class="badge ${lastError ? 'danger' : (csvExists ? 'success' : 'neutral')}">${lastError ? '需要关注' : (csvExists ? '运行中' : '待配置')}</span>
        </div>
        <dl class="set-info-list">
          <div><dt>${icon('folder', 13)}实际数据目录</dt><dd class="mono set-info-path">${escapeHTML(printers.dataDir || '—')}</dd></div>
          <div><dt>${icon('file', 13)}CSV 文件</dt><dd><div class="set-path-line"><code class="mono" title="${escapeHTML(printers.csvPath || '')}">${escapeHTML(printers.csvPath || '—')}</code><span class="badge sm ${csvExists ? 'success' : 'warning'}">${csvExists ? '存在' : '缺失'}</span></div></dd></div>
          <div><dt>${icon('settings', 13)}配置文件</dt><dd><div class="set-path-line"><code class="mono" title="${escapeHTML(printers.configPath || '')}">${escapeHTML(printers.configPath || '—')}</code><span class="badge sm ${configExists ? 'success' : 'neutral'}">${configExists ? '存在' : '缺失'}</span></div></dd></div>
          <div><dt>${icon('clock', 13)}最近导入</dt><dd>${printers.csvImportedAt ? `${escapeHTML(fmtDateTime(printers.csvImportedAt, { year: true }))}<span class="dim"> · ${escapeHTML(relativeTime(printers.csvImportedAt))}</span>` : '<span class="dim">尚未导入</span>'}</dd></div>
          <div><dt>${icon('wifi', 13)}MQTT 服务</dt><dd>${printers.mqttEnabled ? '<span class="set-ok-text">已开启</span><span class="dim"> · 局域网只读取状态</span>' : '<span class="dim">已关闭 · 仅使用 CSV 离线记录</span>'}</dd></div>
        </dl>
        ${lastError ? `<div class="notice danger set-bambu-error" role="alert">${icon('alert', 16)}<div><strong>打印机服务报告</strong><div class="set-error-msg">${escapeHTML(lastError)}</div></div></div>` : ''}
        <div class="set-bambu-foot">
          <div class="set-bambu-count">${icon('printer', 13)}<span>快照 <strong>${snapshotTotal}</strong> 台 · 在线 <strong>${snapshotOnline}</strong> · 打印中 <strong>${snapshotPrinting}</strong></span></div>
          <a class="section-link" href="#/printers">查看打印机${icon('arrowRight', 12)}</a>
        </div>
      </div>
    </div>
    <div class="notice set-bambu-note">${icon('info', 15)}<div><strong>复用现有 Bambu 数据：</strong>填写包含 <code>print_log.csv</code> 与 <code>config.json</code> 的 Bambu 数据目录（例如 <code>D:\\bambu-auto-notify\\data</code> 或 <code>/path/to/bambu/data</code>）；留空或目录不存在时会自动回退到仓库内的 <code>integrations/bambu-auto-notify/data</code>。MQTT 使用局域网只读状态，不输出 access_code；关闭后仍会按 CSV 生成离线设备记录。</div></div>
  </section>`;
}

function botResultHTML() {
  const bot = ui.bot;
  if (bot.loading) {
    return `<div class="set-bot-wait">${icon('refresh', 16, 'set-spin')}<span>正在调用本地机器人接口生成回复…</span></div>`;
  }
  if (bot.error) {
    return `<div class="notice danger set-bot-error" role="alert">${icon('alert', 16)}<div><strong>测试查询失败</strong><div class="set-error-msg">${escapeHTML(bot.error)}</div></div></div>`;
  }
  if (!bot.hasRun) {
    return `<div class="set-bot-placeholder">${icon('inbox', 18)}<div><strong>回复会显示在这里</strong><span>纯文本、不超过 1800 字符；点击上方“测试查询”，或点选下方任意指令填入测试框。</span></div></div>`;
  }
  const at = bot.at ? `${fmtTime(bot.at)} · 纯文本 reply` : '纯文本 reply';
  return `<div class="set-bot-reply-wrap">
    <div class="set-bot-reply-meta">
      <span class="set-bot-reply-tag">${icon('send', 12)}机器人回复</span>
      ${bot.intent ? `<span class="badge accent">意图 · ${escapeHTML(bot.intent)}</span>` : ''}
      <span class="set-bot-reply-time">${escapeHTML(at)}</span>
      <button type="button" class="btn ghost sm set-bot-copy" data-copy-reply>${icon('copy', 12)}复制回复</button>
    </div>
    <pre class="code-block set-bot-reply" tabindex="0" aria-label="机器人回复内容">${escapeHTML(bot.reply || '（空回复）')}</pre>
  </div>`;
}

function onebotDocHTML(ctx, baseInfo, rawBaseInput) {
  const bot = ctx.status?.bot || {};
  const onebot = Boolean(bot.onebot);
  const webhookUrl = `${baseInfo.base}/api/bot/onebot`;
  return `<div class="card pad set-doc" data-doc="onebot">
    <div class="card-head">
      <div>
        <div class="card-title">${icon('link', 16)}OneBot 11 上报</div>
        <div class="card-sub">QQ 群 / 私聊消息经 OneBot 11 上报到本服务，再由机器人回发答复；群聊仅 @ 机器人或以 /rm 开头触发，私聊直接响应。</div>
      </div>
      <span class="badge ${onebot ? 'success' : 'neutral'}">${onebot ? '回发已配置' : '仅接收上报'}</span>
    </div>
    <div class="set-doc-field">
      <label class="field-label" for="set-webhook-base"><span>对外访问地址</span><span class="hint">默认本机；server 模式填同步服务器地址</span></label>
      <input class="input mono" type="text" id="set-webhook-base" value="${escapeHTML(rawBaseInput)}" placeholder="${escapeHTML(location.origin)}" spellcheck="false" autocomplete="off" aria-describedby="set-webhook-base-hint">
      <div class="set-webhook-warn" data-webhook-warn ${baseInfo.valid ? 'hidden' : ''}>${icon('alert', 12)}<span>地址需以 http:// 或 https:// 开头；当前暂按本机地址生成。</span></div>
      <div class="set-webhook-base-hint" id="set-webhook-base-hint">用于生成下方 webhook 与查询地址；留空会回退到已保存的同步服务器地址或本机地址。</div>
    </div>
    <div class="set-webhook">
      <div class="set-webhook-label"><span class="set-http-method">POST</span><span>Webhook 地址</span></div>
      <div class="set-webhook-line">
        <code class="set-webhook-url" data-base-url data-base-suffix="/api/bot/onebot" title="${escapeHTML(webhookUrl)}">${escapeHTML(webhookUrl)}</code>
        <button type="button" class="btn subtle sm set-webhook-copy" data-copy-webhook>${icon('copy', 13)}复制</button>
      </div>
      <div class="set-webhook-auth">server 模式鉴权：<code>Authorization: Bearer &lt;RM_ONEBOT_WEBHOOK_TOKEN&gt;</code>；local 模式无需令牌。</div>
    </div>
    <div class="set-env-list">
      <div class="set-env"><code>RM_ONEBOT_API_URL</code><span>OneBot HTTP API 地址，如 <code>http://127.0.0.1:3001</code>；配置后 webhook 会调用它回发消息。</span></div>
      <div class="set-env"><code>RM_ONEBOT_TOKEN</code><span>调用 OneBot 发送接口时的 Bearer 令牌（可选）。</span></div>
      <div class="set-env"><code>RM_ONEBOT_WEBHOOK_TOKEN</code><span>webhook 上报鉴权令牌；未设置时依次回退 <code>RM_BOT_TOKEN</code> / <code>RM_SYNC_TOKEN</code>。</span></div>
    </div>
    <div class="set-doc-status${onebot ? ' is-on' : ''}">${icon(onebot ? 'checkCircle' : 'info', 14)}<span>${onebot ? '回发通道已配置（RM_ONEBOT_API_URL）：webhook 会调用 OneBot 发送群聊 / 私聊回复。' : '尚未配置 RM_ONEBOT_API_URL：webhook 仍会处理事件并返回 reply，但不会向 QQ 回发消息。'}</span></div>
  </div>`;
}

function officialBotDocHTML(ctx, baseInfo) {
  const bot = ctx.status?.bot || {};
  const queryEnabled = bot.queryEnabled !== false;
  const queryUrl = `${baseInfo.base}/api/bot/query`;
  return `<div class="card pad set-doc" data-doc="official">
    <div class="card-head">
      <div>
        <div class="card-title">${icon('cpu', 16)}官方 QQ 机器人 / 外部接入</div>
        <div class="card-sub">由接入端（官方 QQ 机器人、桥接脚本或自建服务）调用查询接口，再把 reply 发回 QQ。</div>
      </div>
      <span class="badge accent">POST /api/bot/query</span>
    </div>
    <pre class="code-block set-http-block"><span class="set-http-method">POST</span> <span data-base-url data-base-suffix="/api/bot/query" title="${escapeHTML(queryUrl)}">${escapeHTML(queryUrl)}</span>
<span class="set-http-key">Authorization:</span> Bearer &lt;RM_BOT_TOKEN 或 RM_SYNC_TOKEN&gt;
<span class="set-http-key">Content-Type:</span> application/json

{"text":"/rm 打印","user":"12345","channel":"group"}</pre>
    <div class="set-doc-notes">
      <div class="set-doc-note">${icon('info', 13)}<span><strong>本地模式</strong>：本页测试台直接调用，无需令牌；<strong>server 模式</strong>：需携带 Bearer 令牌，优先 <code>RM_BOT_TOKEN</code>，未设置时回退 <code>RM_SYNC_TOKEN</code>。</span></div>
      <div class="set-doc-note">${icon('send', 13)}<span>响应 <code>{ok, intent, reply}</code> 中的 reply 为纯文本，使用 <code>\\n</code> 换行、最多 1800 字符，可直接发送到 QQ。</span></div>
      <div class="set-doc-note">${icon('shield', 13)}<span>令牌只放在接入端的请求头中，不要写进群配置、截图或前端页面。</span></div>
    </div>
    <div class="set-doc-status${queryEnabled ? ' is-on' : ''}">${icon(queryEnabled ? 'checkCircle' : 'alert', 14)}<span>查询接口${queryEnabled ? '可用' : '不可用'} · 由服务端内置的机器人模块基于当前数据即时计算，不依赖外部 LLM。</span></div>
  </div>`;
}

function botSectionHTML(ctx) {
  const settings = ctx.localSettings || {};
  const bot = ctx.status?.bot || {};
  const queryEnabled = bot.queryEnabled !== false;
  const onebot = Boolean(bot.onebot);
  const baseInfo = webhookBaseOf(settings);
  const rawBaseInput = webhookRawInput(settings);
  const busy = ui.bot.loading;
  return `<section class="set-sec" id="set-bot" data-set-section="set-bot">
    ${sectionHeadHTML('send', 'QQ 机器人', '支持官方 QQ 机器人与 OneBot 11 上报；也可以直接在这里测试 /api/bot/query 的回复，不会发送到 QQ。', `<span class="badge ${queryEnabled ? 'success' : 'danger'}">${icon(queryEnabled ? 'check' : 'alert', 11)}查询接口 ${queryEnabled ? '可用' : '不可用'}</span><span class="badge ${onebot ? 'success' : 'neutral'}">OneBot 回发 ${onebot ? '已配置' : '未配置'}</span>`)}
    <div class="card pad set-bot-console">
      <div class="card-head">
        <div>
          <div class="card-title">${icon('command', 16)}指令测试台</div>
          <div class="card-sub">在本机调用 <code>POST /api/bot/query</code>，不经过 QQ、无需令牌；默认指令 <code>/rm 打印</code>。</div>
        </div>
        <span class="badge neutral">local · 无需令牌</span>
      </div>
      <form class="set-bot-form" id="set-bot-form" data-form="bot" novalidate autocomplete="off">
        <div class="set-bot-input">
          <span class="set-bot-prompt" aria-hidden="true">${icon('command', 15)}</span>
          <input class="input mono" id="set-bot-input" type="text" value="${escapeHTML(ui.bot.text)}" placeholder="输入指令，例如 /rm 打印" maxlength="500" autocomplete="off" spellcheck="false" aria-label="机器人测试指令">
          <button type="submit" class="btn primary set-bot-run" data-bot-run ${busy || !queryEnabled ? 'disabled' : ''}>${busy ? `${icon('refresh', 14, 'set-spin')}查询中…` : `${icon('send', 14)}测试查询`}</button>
        </div>
        <div class="set-bot-try">${icon('sparkles', 12)}<span>试试：</span>${BOT_TRY.map((cmd) => `<button type="button" class="set-try-chip mono" data-bot-cmd="${escapeHTML(cmd)}">${escapeHTML(cmd)}</button>`).join('')}<span class="set-bot-try-soft">也可以直接说“现在打印进度怎么样”</span></div>
      </form>
      <div class="set-bot-result" data-bot-result aria-live="polite">${botResultHTML()}</div>
      <div class="set-bot-help">
        <div class="set-bot-help-head"><span>${icon('list', 14)}指令帮助</span><span class="hint">点击任意指令填入测试框</span></div>
        <div class="set-cmd-grid">
          ${BOT_COMMANDS.map((item) => `<button type="button" class="set-cmd" data-bot-cmd="${escapeHTML(item.cmd)}" title="填入测试框"><span class="set-cmd-code mono">${escapeHTML(item.cmd)}</span><span class="set-cmd-desc">${escapeHTML(item.desc)}</span></button>`).join('')}
        </div>
      </div>
    </div>
    <div class="set-grid set-grid-docs">
      ${onebotDocHTML(ctx, baseInfo, rawBaseInput)}
      ${officialBotDocHTML(ctx, baseInfo)}
    </div>
  </section>`;
}

const COLLECTION_LABELS = {
  settings: '队伍与设置',
  vehicles: '车辆',
  tasks: '任务',
  members: '队员',
  budgets: '预算',
  transactions: '流水',
  reimbursements: '报销',
  projects: '额外项目',
  manufacturers: '加工商',
  sponsors: '赞助商',
  printJobs: '打印任务',
  printers: '打印机',
};

function currentUserOf(ctx = liveCtx) {
  return ctx?.state?.user || ctx?.user || null;
}

function dataAdminAllowed(ctx = liveCtx) {
  return isAdminUser(currentUserOf(ctx));
}

function backupFileFromResponse(res) {
  if (!res || typeof res !== 'object') return '';
  const backup = res.backup;
  if (typeof backup === 'string') return backup;
  if (backup && typeof backup === 'object' && typeof backup.file === 'string') return backup.file;
  if (typeof res.backupFile === 'string') return res.backupFile;
  return '';
}

function backupRowHTML(item, index, admin = dataAdminAllowed()) {
  const file = String(item?.file ?? '');
  const safe = /^rmmonitor-\d{8}-\d{6}(-\d+)?\.sqlite$/.test(file);
  const bytes = Number(item?.bytes) || 0;
  const created = item?.createdAt || null;
  const restore = safe
    ? `<button type="button" class="btn subtle sm set-backup-restore" data-backup-restore="${escapeHTML(file)}" ${admin ? '' : 'disabled'} title="${admin ? '从此快照恢复数据库（恢复前会自动备份当前库）' : '仅管理员可操作'}">${icon('rotate', 13)}恢复</button>`
    : '';
  const download = safe
    ? `<a class="btn subtle sm set-backup-dl" href="/api/backups/${encodeURIComponent(file)}" download="${escapeHTML(file)}" title="下载 ${escapeHTML(file)}">${icon('download', 13)}下载</a>`
    : '<span class="badge warning">文件名异常</span>';
  return `<div class="set-backup-row" role="listitem">
    <span class="set-backup-ico">${icon('database', 17)}</span>
    <div class="set-backup-main">
      <div class="set-backup-name"><code class="mono" title="${escapeHTML(file)}">${escapeHTML(file || '未命名备份')}</code>${index === 0 ? '<span class="badge accent sm">最新</span>' : ''}</div>
      <div class="set-backup-sub">${icon('clock', 12)}<span>${created ? `${escapeHTML(fmtDateTime(created, { year: true }))} · ${escapeHTML(relativeTime(created))}` : '时间未知'}</span><span class="set-backup-dot">·</span><span>${escapeHTML(formatBytes(bytes))}</span></div>
    </div>
    <div class="set-backup-row-actions">${restore}${download}</div>
  </div>`;
}

function backupsBodyHTML(admin = dataAdminAllowed()) {
  const list = ui.backups;
  const error = ui.backupsError;
  const loading = ui.backupsLoading;
  if (list === null) {
    if (error) {
      return `<div class="set-backup-error" role="alert">${icon('alert', 17)}<div><strong>备份列表加载失败</strong><div class="set-error-msg">${escapeHTML(error)}</div></div><button type="button" class="btn subtle sm" data-backup-retry>${icon('refresh', 13)}重试</button></div>`;
    }
    const skeleton = `<div class="set-backup-skeleton" aria-hidden="true">${[0, 1, 2].map(() => '<div class="set-backup-skel-row"><span class="skeleton set-skel-ico"></span><div class="set-skel-main"><span class="skeleton set-skel-line set-skel-w60"></span><span class="skeleton set-skel-line set-skel-w35"></span></div><span class="skeleton set-skel-btn"></span></div>').join('')}</div><div class="set-backup-loading-note">${icon('refresh', 13, 'set-spin')}<span>正在读取备份列表…</span></div>`;
    return skeleton;
  }
  const errorNotice = error
    ? `<div class="notice danger set-backup-inline-error">${icon('alert', 15)}<div>刷新备份列表失败：${escapeHTML(error)} <button type="button" class="link-btn" data-backup-retry>重试</button></div></div>`
    : '';
  if (!list.length) {
    return `${errorNotice}<div class="set-backup-empty">${emptyHTML({ iconName: 'database', title: '还没有本地备份', text: '点击“立即备份”创建第一份 SQLite 快照；之后会按 RM_BACKUP_INTERVAL_MIN 自动备份。' })}</div>`;
  }
  const rows = list.map((item, index) => backupRowHTML(item, index, admin)).join('');
  return `${errorNotice}<div class="set-backup-list" role="list">${rows}</div><div class="set-backup-count">共 <strong>${list.length}</strong> 份备份 · 按时间倒序 · 数据来自 <code>GET /api/backups</code>${loading ? ' · 正在刷新…' : ''}</div>`;
}

function dataInitCardHTML(admin) {
  return `<div class="card set-init-card">
    <div class="set-card-pad">
      <div class="card-head">
        <div>
          <div class="card-title">${icon('flag', 16)}正式开赛 · 数据初始化与恢复</div>
          <div class="card-sub">一键清空示例数据并写入开赛队伍信息，或从「导出 JSON」文件恢复业务数据；破坏性操作前会自动生成备份文件，管理员账号与本地设置始终保留。</div>
        </div>
        <span class="badge ${admin ? 'accent' : 'warning'}">${icon('shield', 11)}${admin ? '管理员操作' : '仅管理员可操作'}</span>
      </div>
      ${admin ? '' : `<div class="notice warning set-init-denied">${icon('lock', 15)}<div><strong>仅管理员可操作</strong><div class="dim tiny">当前账号无权执行数据初始化与恢复，以下按钮已禁用。</div></div></div>`}
      <div class="set-init-grid">
        <div class="set-init-item">
          <div class="set-init-head">
            <span class="set-init-ico danger">${icon('trash', 18)}</span>
            <div class="set-init-main">
              <div class="set-init-title">一键清空示例数据</div>
              <div class="set-init-sub">清除首次初始化的演示记录并填写队伍信息（队名 / 赛季 / 目标 / 比赛结束日期）；默认保留真实记录，也可输入 CLEAR_ALL 清空全部业务数据。</div>
            </div>
          </div>
          <button type="button" class="btn subtle set-init-btn" data-data-clear-seed ${admin ? '' : 'disabled'} title="${admin ? '清空示例数据并写入正式开赛信息' : '仅管理员可操作'}">${icon('rotate', 14)}一键清空示例数据</button>
        </div>
        <div class="set-init-item">
          <div class="set-init-head">
            <span class="set-init-ico accent">${icon('upload', 18)}</span>
            <div class="set-init-main">
              <div class="set-init-title">导入 JSON 恢复</div>
              <div class="set-init-sub">选择本地 .json 文件（兼容「导出 JSON」格式），先校验并预览各业务集合条数，再选择合并导入或覆盖恢复。</div>
            </div>
          </div>
          <button type="button" class="btn subtle set-init-btn" data-data-import-json ${admin ? '' : 'disabled'} title="${admin ? '从导出的 JSON 文件恢复业务数据' : '仅管理员可操作'}">${icon('upload', 14)}导入 JSON 恢复</button>
        </div>
      </div>
    </div>
  </div>`;
}

function backupSectionHTML(ctx) {
  const backups = ctx.status?.backups || {};
  const dir = String(backups.dir || '');
  const admin = dataAdminAllowed(ctx);
  return `<section class="set-sec" id="set-backup" data-set-section="set-backup">
    ${sectionHeadHTML('database', '数据备份与导出', 'SQLite 快照与全量业务 JSON 导出 / 导入恢复；备份只保存在本机数据目录，不包含本地设置、令牌与路径。', `<span class="badge neutral">${icon('shield', 11)}本地数据</span>`)}
    <div class="card set-backup-card">
      <div class="set-card-pad">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('hardDrive', 16)}本地 SQLite 备份</div>
            <div class="card-sub">“立即备份”生成一份当前数据库的一致性快照（VACUUM INTO），包含同步游标等运行元数据；任意快照可在下方列表点击“恢复”整库回滚（恢复前自动备份当前库）。</div>
          </div>
          <div class="btn-group set-backup-actions">
            <button type="button" class="btn subtle" data-backups-refresh title="重新读取备份列表">${icon('refresh', 14)}刷新列表</button>
            <a class="btn accent-soft" href="/api/export" download>${icon('download', 14)}导出 JSON</a>
            <button type="button" class="btn primary" data-backup-create>${icon('database', 15)}立即备份</button>
          </div>
        </div>
        <div class="set-backup-meta">
          <div class="set-backup-dir" title="${escapeHTML(dir)}">${icon('folder', 14)}<span class="dim">备份目录</span><code title="${escapeHTML(dir)}">${escapeHTML(dir || '—')}</code></div>
          <div class="set-backup-policy">${icon('clock', 14)}<span>自动备份：<code>RM_BACKUP_INTERVAL_MIN</code>（默认 720 分钟，0 禁用）· 保留 <code>RM_BACKUP_KEEP</code>（默认 14 份，超出后清理最旧）</span></div>
        </div>
      </div>
      <div class="set-backup-body" data-backups-body>${backupsBodyHTML(admin)}</div>
    </div>
    ${dataInitCardHTML(admin)}
    <div class="notice set-backup-note">${icon('info', 15)}<div><strong>导出与备份的区别：</strong>“导出 JSON”下载 12 个业务集合的纯数据，不含本地设置与令牌，可通过“导入 JSON 恢复”合并或覆盖恢复；“立即备份”生成完整 SQLite 快照，可在备份列表点击“恢复”整库回滚。需要干净重来时直接使用“一键清空示例数据”，无需手动停服或删除数据库文件。自动备份由 local / server 服务进程按计划执行。</div></div>
  </section>`;
}

function dockerSectionHTML() {
  return `<section class="set-sec" id="set-docker" data-set-section="set-docker">
    ${sectionHeadHTML('server', 'Docker 部署速览', '本地渲染、服务器只同步与备份。镜像只打包 server 模式（不含 web/），不托管界面、不执行快捷启动或 3D 渲染。', '<span class="badge violet">server 模式</span>')}
    <div class="card set-docker-card">
      <div class="set-card-pad">
        <div class="set-docker-lead">
          <span class="set-docker-lead-ico">${icon('server', 22)}</span>
          <div class="set-docker-lead-main">
            <div class="set-docker-title">本地渲染，服务器只同步与备份</div>
            <p class="set-docker-desc">界面始终在本机浏览器中渲染；Docker 里的 <code>rm-sync</code> 只提供 JSON API：多端同步、机器人查询与定时备份。镜像基于 <code>node:24-alpine</code>、非 root 用户运行，推荐 <code>mem_limit: 256m</code>，命名卷 <code>rm_data:/data</code> 持久化数据库与备份。</p>
            <div class="set-docker-chips">
              <span class="chip">${icon('shield', 12)}node:24-alpine · 非 root</span>
              <span class="chip">${icon('cpu', 12)}mem_limit: 256m</span>
              <span class="chip">${icon('hardDrive', 12)}VOLUME /data</span>
              <span class="chip">${icon('activity', 12)}HEALTHCHECK /api/health</span>
            </div>
          </div>
        </div>
      </div>
      <div class="set-docker-grid">
        <div class="set-docker-col">
          <div class="set-docker-col-title">${icon('play', 14)}启动与查看日志</div>
          <pre class="code-block set-docker-code">${escapeHTML(COMPOSE_SNIPPET)}</pre>
          <div class="set-docker-code-foot"><span class="dim">默认映射 <code>\${RM_PORT:-8787}:8787</code>，数据保存在命名卷 <code>rm_data</code>；复制 <code>.env.example</code> 为 <code>.env</code> 后至少填写 <code>RM_SYNC_TOKEN</code>。</span><button type="button" class="btn subtle sm" data-copy-text="${escapeHTML(DOCKER_CMD)}" data-copy-message="已复制 Docker 启动命令">${icon('copy', 13)}复制命令</button></div>
        </div>
        <div class="set-docker-col">
          <div class="set-docker-col-title">${icon('settings', 14)}关键环境变量 <span class="dim">· 完整说明见 .env.example</span></div>
          <dl class="set-env-table">
            <div><dt><code>RM_SYNC_TOKEN</code></dt><dd>必填 · 同步与 server API 的 Bearer 令牌；同时填入本页“同步令牌”。</dd></div>
            <div><dt><code>RM_PORT</code></dt><dd>宿主机映射端口，默认 <code>8787</code>。</dd></div>
            <div><dt><code>RM_BACKUP_*</code></dt><dd><code>RM_BACKUP_INTERVAL_MIN</code> 间隔（默认 720 分钟，0 禁用）；<code>RM_BACKUP_KEEP</code> 保留份数（默认 14）。</dd></div>
            <div><dt><code>RM_ONEBOT_*</code></dt><dd><code>RM_ONEBOT_API_URL</code> / <code>RM_ONEBOT_TOKEN</code> / <code>RM_ONEBOT_WEBHOOK_TOKEN</code>：OneBot 11 回发与上报鉴权（可选）。</dd></div>
            <div><dt><code>RM_BOT_TOKEN</code></dt><dd>可选 · <code>/api/bot/query</code> 独立令牌；未设置时回退 <code>RM_SYNC_TOKEN</code>。</dd></div>
          </dl>
        </div>
      </div>
      <div class="set-docker-foot">${icon('info', 13)}<span>server 模式不提供 <code>/api/launch</code> 与静态前端（<code>GET /</code> 仅返回 JSON 服务说明）；请勿把 Docker 服务当作网页访问，界面始终在本机打开。资源受限场景可保持 <code>mem_limit: 256m</code>。</span></div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Dashboard layout management
   -------------------------------------------------------------------------- */

function layoutSizeBytes(text) {
  try {
    const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length;
    return Math.max(text.length, bytes);
  } catch (_) {
    return Infinity;
  }
}

function cloneLayoutData(value) {
  return JSON.parse(JSON.stringify(value));
}

function dashboardLayoutOf(ctx) {
  return loadDashboardLayout(ctx.localSettings || {});
}

function copyPresetName(name) {
  const suffix = ' 副本';
  const base = String(name || '视角').trim() || '视角';
  return `${base.slice(0, 28 - suffix.length)}${suffix}`;
}

function uniquePresetId(layout) {
  let id = uid('preset');
  while (layout.presets.some((preset) => preset.id === id)) id = uid('preset');
  return id;
}

function presetRowsHTML(layout) {
  return `<div class="list">${layout.presets.map((preset) => {
    const active = preset.id === layout.activePresetId;
    const builtin = Boolean(preset.builtin);
    const total = preset.widgets.length;
    const visible = preset.widgets.filter((widget) => widget.visible !== false).length;
    const atMax = layout.presets.length >= MAX_PRESETS;
    const deleteDisabled = builtin || layout.presets.length <= 1;
    return `<div class="list-item" style="align-items:flex-start;flex-wrap:wrap;gap:8px 10px">
      <div class="list-icon ${active ? 'accent' : 'violet'}" style="width:32px;height:32px">${icon(builtin ? 'dashboard' : 'layers', 16)}</div>
      <div class="list-main" style="flex:1 1 180px">
        <div class="list-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span>${escapeHTML(preset.name)}</span>
          <span class="badge ${builtin ? 'neutral' : 'violet'} sm">${builtin ? '内置' : '自定义'}</span>
          ${active ? `<span class="badge accent sm">${icon('check', 10)}当前</span>` : ''}
        </div>
        <div class="list-sub" style="white-space:normal">${escapeHTML(preset.id)} · ${visible}/${total} 个可见组件</div>
      </div>
      <div class="btn-group" style="flex:1 1 auto;justify-content:flex-end">
        <button type="button" class="btn sm ${active ? 'ghost' : 'accent-soft'}" data-set-preset-use="${escapeHTML(preset.id)}" ${active ? 'disabled' : ''} title="${active ? '当前正在使用该视角' : '切换为当前视角'}">${icon(active ? 'check' : 'play', 12)}${active ? '使用中' : '切换'}</button>
        <button type="button" class="btn sm subtle" data-set-preset-copy="${escapeHTML(preset.id)}" ${atMax ? 'disabled' : ''} title="${atMax ? `最多 ${MAX_PRESETS} 个视角（4 个内置 + 2 个自定义）` : '复制为自定义视角'}">${icon('copy', 12)}复制</button>
        <button type="button" class="btn sm subtle" data-set-preset-rename="${escapeHTML(preset.id)}" ${builtin ? 'disabled' : ''} title="${builtin ? '内置视角不可重命名' : '重命名自定义视角'}">${icon('edit', 12)}重命名</button>
        <button type="button" class="btn sm ghost" data-set-preset-delete="${escapeHTML(preset.id)}" ${deleteDisabled ? 'disabled' : ''} title="${builtin ? '内置视角不可删除' : layout.presets.length <= 1 ? '至少保留一个视角' : '删除自定义视角'}">${icon('trash', 12)}删除</button>
      </div>
    </div>`;
  }).join('')}</div>`;
}

function activeWidgetListHTML(preset) {
  if (!preset) {
    return emptyHTML({ iconName: 'dashboard', title: '未找到当前视角', text: '可在上方预设列表中切换或恢复默认布局。' });
  }
  if (!preset.widgets.length) {
    return emptyHTML({
      iconName: 'grid',
      title: '当前视角暂无组件',
      text: '前往总览页进入编辑布局或点击“添加组件”创建自定义组件。',
      action: `<a class="btn primary sm" href="#/dashboard?view=${encodeURIComponent(preset.id)}">前往总览编排</a>`,
    });
  }
  return `<div class="list">${preset.widgets.map((widget, index) => {
    const native = widget.type === 'native';
    const meta = native ? NATIVE_WIDGET_META[widget.key] : WIDGET_TYPES[widget.type];
    const typeLabel = native ? '内置业务卡片' : (WIDGET_TYPES[widget.type]?.label || widget.type || '自定义组件');
    const sourceLabel = native
      ? (meta?.label || widget.key || '内置卡片')
      : ((SOURCE_REGISTRY[widget.type] || []).find((item) => item.value === widget.source)?.label || widget.source || '');
    const hidden = widget.visible === false;
    return `<div class="list-item" style="align-items:flex-start;padding:7px 2px">
      <div class="list-icon" style="width:28px;height:28px;border-radius:8px">${icon(meta?.icon || 'grid', 14)}</div>
      <div class="list-main">
        <div class="list-title" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
          <span class="mono dim" style="font-size:10px">${index + 1}.</span>
          <span>${escapeHTML(widget.title || meta?.label || '未命名组件')}</span>
          ${hidden ? '<span class="badge neutral sm">已隐藏</span>' : ''}
          <span class="badge accent sm">${escapeHTML(widget.span)} 栏</span>
        </div>
        <div class="list-sub" style="white-space:normal">${escapeHTML(typeLabel)}${sourceLabel ? ` · ${escapeHTML(sourceLabel)}` : ''}${native && widget.id ? ` · ${escapeHTML(widget.id)}` : ''}</div>
      </div>
    </div>`;
  }).join('')}</div>`;
}

function dashboardSectionHTML(ctx) {
  const layout = dashboardLayoutOf(ctx);
  const active = layout.presets.find((preset) => preset.id === layout.activePresetId) || layout.presets[0];
  const visibleCount = active?.widgets?.filter((widget) => widget.visible !== false).length || 0;
  const totalCount = active?.widgets?.length || 0;
  return `<section class="set-sec" id="set-dashboard" data-set-section="set-dashboard">
    ${sectionHeadHTML('dashboard', '看板与组件', '管理总览页的视角预设与组件编排：切换、复制、重命名、删除自定义视角，或导出 / 导入布局 JSON。看板布局只保存在本机，不进入同步集合。', `<span class="badge neutral">${layout.presets.length}/${MAX_PRESETS} 视角</span>${saveStatusHTML('dashboard')}`)}
    <div class="card pad" style="min-width:0">
      <div class="card-head" style="margin-bottom:10px">
        <div>
          <div class="card-title">${icon('layers', 16)}视角预设</div>
          <div class="card-sub">内置视角不可重命名或删除；可复制为自定义视角，最多 ${MAX_PRESETS} 个视角（4 个内置 + 2 个自定义）。</div>
        </div>
        <div class="btn-group">
          <a class="btn subtle sm" href="#/dashboard?view=${encodeURIComponent(layout.activePresetId)}">${icon('dashboard', 13)}前往总览编排</a>
          <button type="button" class="btn ghost sm" data-set-layout-reset title="恢复内置 4 个视角的默认布局">${icon('rotate', 13)}恢复默认</button>
        </div>
      </div>
      ${presetRowsHTML(layout)}
    </div>
    <div class="set-grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr));margin-top:12px">
      <div class="card pad" style="min-width:0">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('grid', 16)}当前视角组件清单</div>
            <div class="card-sub">当前：${escapeHTML(active?.name || '未选择')} · ${visibleCount}/${totalCount} 个可见组件</div>
          </div>
          <span class="badge ${active?.builtin ? 'neutral' : 'violet'} sm">${active?.builtin ? '内置视角' : '自定义视角'}</span>
        </div>
        ${activeWidgetListHTML(active)}
      </div>
      <div class="card pad" style="min-width:0">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('gitBranch', 16)}布局 JSON 导出 / 导入</div>
            <div class="card-sub">导出当前完整布局；导入时先做结构校验，再由 normalizeDashboardLayout 清洗并写入本机 localSettings.dashboardLayout。</div>
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="set-layout-json"><span>导入布局 JSON</span><span class="hint">支持粘贴导出的 JSON</span></label>
          <textarea class="textarea mono" id="set-layout-json" rows="6" placeholder="粘贴看板布局 JSON（包含 version、activePresetId 与 presets）…" spellcheck="false"></textarea>
          <div class="field-error" data-layout-import-error>请输入合法的看板布局 JSON。</div>
        </div>
        <div class="btn-group" style="margin-top:10px">
          <button type="button" class="btn subtle sm" data-set-layout-export>${icon('download', 13)}导出当前布局</button>
          <button type="button" class="btn subtle sm" data-set-layout-copy>${icon('copy', 13)}复制 JSON</button>
          <button type="button" class="btn primary sm" data-set-layout-import>${icon('upload', 13)}导入并保存</button>
        </div>
        <div class="set-form-hint">${icon('lock', 12)}<span>布局 JSON 仅包含看板视角、组件与待办，不包含同步令牌、路径或业务记录数据。</span></div>
      </div>
    </div>
    <div class="notice set-backup-note">${icon('info', 15)}<div><strong>布局保存范围：</strong>看板布局仅保存在本机 <code>localSettings.dashboardLayout</code>，不参与多端同步；如需迁移视角编排，请使用上方导出 / 导入 JSON。</div></div>
  </section>`;
}

function refreshDashboardSection(ctx) {
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  const current = root.querySelector('#set-dashboard');
  if (!current) return;
  const temp = document.createElement('div');
  temp.innerHTML = dashboardSectionHTML(ctx);
  const next = temp.firstElementChild;
  if (!next) return;
  current.replaceWith(next);
  applySettingsSearch(root, ui.search);
  updateActiveSection(root, document.getElementById('content'));
}

function validateImportedLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('布局 JSON 必须是一个对象。');
  if (raw.version !== 1) throw new Error('看板布局 version 必须为 1。');
  if (typeof raw.activePresetId !== 'string' || !raw.activePresetId.trim()) throw new Error('activePresetId 必须是非空字符串。');
  if (!Array.isArray(raw.presets) || raw.presets.length < 1 || raw.presets.length > MAX_PRESETS) {
    throw new Error(`presets 必须是长度 1–${MAX_PRESETS} 的数组。`);
  }
  for (const preset of raw.presets) {
    if (!preset || typeof preset !== 'object' || Array.isArray(preset)) throw new Error('presets 中的每一项必须是对象。');
    if (typeof preset.id !== 'string' || !preset.id.trim()) throw new Error('视角 id 必须是非空字符串。');
    if (typeof preset.name !== 'string' || !preset.name.trim()) throw new Error('视角名称必须是非空字符串。');
    if (!Array.isArray(preset.widgets) || preset.widgets.length > MAX_WIDGETS_PER_PRESET) {
      throw new Error(`每个视角最多 ${MAX_WIDGETS_PER_PRESET} 个组件。`);
    }
    for (const widget of preset.widgets) {
      if (!widget || typeof widget !== 'object' || Array.isArray(widget)) throw new Error('组件必须是对象。');
      if (!VALID_SPANS.includes(Number(widget.span))) throw new Error('组件列宽必须是 3、4、5、6、8 或 12。');
    }
  }
  let text;
  try {
    text = JSON.stringify(raw);
  } catch (_) {
    throw new Error('布局 JSON 无法序列化。');
  }
  if (layoutSizeBytes(text) > 32768) throw new Error('布局 JSON 超过 32KB 上限，请精简后再导入。');
  return normalizeDashboardLayout(raw);
}

async function saveDashboardLayout(ctx, nextLayout, message) {
  if (ui.dashboardBusy) return false;
  let rawText = '';
  try {
    rawText = JSON.stringify(nextLayout);
  } catch (_) {
    rawText = '';
  }
  if (!rawText || layoutSizeBytes(rawText) > 32768) {
    markSaved('dashboard', '布局超过 32KB 上限，未保存', 'danger');
    toast('看板布局超过 32KB 上限，未保存，请精简后再试', 'warning');
    return false;
  }
  const normalized = normalizeDashboardLayout(nextLayout);
  ui.dashboardBusy = true;
  try {
    writeDashboardCache(normalized);
    await updateLocalSettings({ dashboardLayout: normalized }, { refresh: false });
    markSaved('dashboard', message || '看板布局已保存');
    refreshDashboardSection(ctx);
    if (message) toast(message, 'success');
    return true;
  } catch (error) {
    markSaved('dashboard', '保存失败', 'danger');
    toast(error?.message || '看板布局保存失败，请稍后再试', 'error');
    return false;
  } finally {
    ui.dashboardBusy = false;
  }
}

function exportLayoutJson(ctx) {
  const layout = dashboardLayoutOf(ctx);
  const text = JSON.stringify(layout, null, 2);
  try {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `rm-dashboard-layout-${stamp}.json`;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('已导出看板布局 JSON', 'success');
  } catch (error) {
    toast(error?.message || '导出看板布局失败', 'error');
  }
}

function openRenamePresetModal(ctx, presetId) {
  const layout = dashboardLayoutOf(ctx);
  const preset = layout.presets.find((item) => item.id === presetId);
  if (!preset) return;
  if (preset.builtin) {
    toast('内置视角不可重命名', 'info');
    return;
  }
  openModal({
    title: '重命名视角',
    subtitle: '最多 28 个字符，仅影响本机看板布局',
    iconName: 'edit',
    size: 'sm',
    body: `<div class="field">
      <label class="field-label" for="set-preset-rename-input"><span>视角名称</span><span class="hint">1–28 字符</span></label>
      <input class="input" id="set-preset-rename-input" type="text" maxlength="28" value="${escapeHTML(preset.name)}" placeholder="输入视角名称" autocomplete="off">
      <div class="field-error">请输入 1–28 个字符的视角名称。</div>
    </div>`,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-set-rename-save>${icon('save', 14)}保存名称</button>`,
    onMount(dialog, close) {
      const input = dialog.querySelector('#set-preset-rename-input');
      const saveBtn = dialog.querySelector('[data-set-rename-save]');
      let saving = false;
      const submit = async () => {
        if (saving) return;
        const name = String(input.value ?? '').trim().slice(0, 28);
        if (!name) {
          input.closest('.field')?.classList.add('invalid');
          input.focus();
          return;
        }
        const latest = dashboardLayoutOf(ctx);
        const next = cloneLayoutData(latest);
        const target = next.presets.find((item) => item.id === presetId);
        if (!target) { close(); return; }
        target.name = name;
        saving = true;
        saveBtn.disabled = true;
        const ok = await saveDashboardLayout(ctx, next, `视角已重命名为「${name}」`);
        saving = false;
        saveBtn.disabled = false;
        if (ok) close();
      };
      saveBtn.addEventListener('click', () => { void submit(); });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void submit();
        }
      });
      input.addEventListener('input', () => input.closest('.field')?.classList.remove('invalid'));
    },
  });
}

async function handlePresetCopy(ctx, presetId) {
  const layout = dashboardLayoutOf(ctx);
  const source = layout.presets.find((item) => item.id === presetId);
  if (!source) return;
  if (layout.presets.length >= MAX_PRESETS) {
    toast(`最多 ${MAX_PRESETS} 个视角（4 个内置 + 2 个自定义）`, 'warning');
    return;
  }
  const next = cloneLayoutData(layout);
  const id = uniquePresetId(next);
  const name = copyPresetName(source.name);
  const widgets = source.widgets.map((widget) => {
    const cloned = cloneLayoutData(widget);
    cloned.id = uid('w');
    return cloned;
  });
  next.presets.push({ id, name, builtin: false, widgets });
  next.activePresetId = id;
  await saveDashboardLayout(ctx, next, `已复制视角「${name}」`);
}

async function handlePresetUse(ctx, presetId) {
  const layout = dashboardLayoutOf(ctx);
  if (!layout.presets.some((item) => item.id === presetId) || layout.activePresetId === presetId) return;
  const next = cloneLayoutData(layout);
  next.activePresetId = presetId;
  const preset = next.presets.find((item) => item.id === presetId);
  await saveDashboardLayout(ctx, next, `已切换到视角「${preset?.name || presetId}」`);
}

async function handlePresetDelete(ctx, presetId) {
  const layout = dashboardLayoutOf(ctx);
  const preset = layout.presets.find((item) => item.id === presetId);
  if (!preset) return;
  if (preset.builtin) {
    toast('内置视角不可删除', 'info');
    return;
  }
  if (layout.presets.length <= 1) {
    toast('至少保留一个看板视角', 'warning');
    return;
  }
  const ok = await confirmDialog({
    title: '删除视角',
    subtitle: '自定义看板视角',
    iconName: 'trash',
    message: `确定删除视角「${preset.name}」吗？其中的组件编排会一并移除，但不会影响其他视角。`,
    confirmText: '删除视角',
    cancelText: '再想想',
  });
  if (!ok) return;
  const next = cloneLayoutData(layout);
  next.presets = next.presets.filter((item) => item.id !== presetId);
  if (!next.presets.length) return;
  if (!next.presets.some((item) => item.id === next.activePresetId)) {
    const fallback = next.presets.find((item) => item.builtin) || next.presets[0];
    next.activePresetId = fallback.id;
  }
  await saveDashboardLayout(ctx, next, `已删除视角「${preset.name}」`);
}

async function handleLayoutReset(ctx) {
  const ok = await confirmDialog({
    title: '恢复默认布局',
    subtitle: '内置 4 个视角',
    iconName: 'rotate',
    danger: true,
    message: '将恢复“队长总览 / 研发视角 / 财务经营 / 智造运维”四个内置视角与默认组件编排，自定义视角、自定义组件和待办都会被移除。',
    confirmText: '恢复默认',
    cancelText: '取消',
  });
  if (!ok) return;
  await saveDashboardLayout(ctx, createDefaultLayout(), '已恢复默认看板布局');
}

async function handleLayoutImport(ctx) {
  const root = liveRoot;
  const textarea = root?.querySelector('#set-layout-json');
  if (!textarea) return;
  clearFieldError(textarea);
  const raw = String(textarea.value ?? '').trim();
  if (!raw) {
    markFieldError(textarea, '请先粘贴看板布局 JSON。');
    textarea.focus();
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    markFieldError(textarea, 'JSON 解析失败，请检查引号、括号与逗号。');
    textarea.focus();
    return;
  }
  let normalized;
  try {
    normalized = validateImportedLayout(parsed);
  } catch (error) {
    markFieldError(textarea, error?.message || '布局 JSON 校验失败。');
    textarea.focus();
    return;
  }
  const ok = await saveDashboardLayout(ctx, normalized, '已导入并保存看板布局');
  if (ok) {
    const latest = liveRoot?.querySelector('#set-layout-json');
    if (latest) {
      latest.value = '';
      clearFieldError(latest);
    }
  }
}

function pageHTML(ctx) {
  return `${pageHead({
    eyebrow: 'SETTINGS',
    title: '设置',
    subtitle: '同步、令牌、路径、打印机等本地设置仅保存在本机；队伍档案随战队数据同步，登录用户的皮肤 / 强调色 / 密度偏好可同步至个人配置（背景图仅存本机）。',
    actions: `<button type="button" class="btn subtle" data-open-appearance>${icon('sparkles', 15)}<span>外观与个性化</span></button><span class="set-local-chip" title="本地设置不进入同步集合与导出的 JSON">${icon('lock', 14)}<span>本地设置 · 仅本机</span></span>`,
  })}
  ${searchBarHTML()}
  ${overviewHTML(ctx)}
  <div class="set-layout">
    ${subnavHTML(ctx)}
    <div class="set-main">
      ${teamSectionHTML(ctx)}
      ${themeSectionHTML(ctx)}
      ${dashboardSectionHTML(ctx)}
      ${syncSectionHTML(ctx)}
      ${launchSectionHTML(ctx)}
      ${bambuSectionHTML(ctx)}
      ${botSectionHTML(ctx)}
      ${backupSectionHTML(ctx)}
      ${dockerSectionHTML()}
      <footer class="set-foot">${icon('shield', 13)}<span>本地设置仅在本机生效，不进入同步与导出文件；队伍档案随战队数据同步，登录用户的外观偏好可同步至个人配置。</span></footer>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   DOM utilities
   -------------------------------------------------------------------------- */

function updateBackupsBody() {
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  const el = root.querySelector('[data-backups-body]');
  if (el) el.innerHTML = backupsBodyHTML();
}

function refreshPeersDirtyUI(root = liveRoot) {
  if (!root || !root.isConnected) return;
  const dirty = peersDirty();
  root.querySelectorAll('[data-peer-dirty]').forEach((el) => { el.hidden = !dirty; });
  root.querySelectorAll('[data-peer-discard]').forEach((el) => { el.hidden = !dirty; });
}

function rerenderPeersCard(ctx, focusSelector = '') {
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  const current = root.querySelector('[data-peers-card]');
  if (!current) return;
  const temp = document.createElement('div');
  temp.innerHTML = peersCardHTML(ctx);
  const next = temp.firstElementChild;
  if (!next) return;
  current.replaceWith(next);
  applySettingsSearch(root, ui.search);
  refreshPeersDirtyUI(root);
  if (focusSelector) {
    try { next.querySelector(focusSelector)?.focus(); } catch (_) { /* ignore */ }
  }
}

function handlePeerFieldEdit(el, root = liveRoot) {
  const row = el.closest('[data-peer-row]');
  const index = Number(row?.dataset?.peerRow);
  const field = String(el.dataset.peerField || '');
  const draft = ui.peerDraft || (liveCtx ? peerDraftOf(liveCtx) : null);
  if (!draft || !Number.isInteger(index) || !draft.items[index]) return;
  if (field === 'enabled') {
    draft.items[index].enabled = Boolean(el.checked);
    syncSwitchUI(el);
  } else if (field === 'name' || field === 'url' || field === 'token') {
    draft.items[index][field] = String(el.value ?? '');
    const wrap = el.closest('.field');
    if (wrap) wrap.classList.remove('invalid');
    el.removeAttribute('aria-invalid');
  } else {
    return;
  }
  refreshPeersDirtyUI(root);
}

function updateConflictsBody() {
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  const body = root.querySelector('[data-conflicts-body]');
  if (body) body.innerHTML = conflictsBodyHTML(liveCtx || undefined);
  const meta = conflictsCountMeta();
  const countEl = root.querySelector('[data-conflicts-count]');
  if (countEl) {
    countEl.className = `badge ${meta.tone} sm`;
    countEl.textContent = meta.text;
  }
}

async function refreshConflicts({ silent = false } = {}) {
  const seq = ++conflictsSeq;
  if (!silent && ui.conflicts === null) ui.conflictsError = '';
  ui.conflictsLoading = true;
  updateConflictsBody();
  try {
    const res = await api.get('/api/sync/conflicts');
    if (seq !== conflictsSeq) return;
    ui.conflicts = Array.isArray(res?.items) ? res.items : [];
    const rawTotal = Number(res?.unresolvedCount);
    ui.conflictsTotal = Number.isFinite(rawTotal) && rawTotal >= 0
      ? Math.round(rawTotal)
      : ui.conflicts.length;
    ui.conflictsError = '';
  } catch (error) {
    if (seq !== conflictsSeq) return;
    ui.conflictsError = error?.message || '冲突记录加载失败';
  } finally {
    if (seq === conflictsSeq) {
      ui.conflictsLoading = false;
      updateConflictsBody();
    }
  }
}

function ensureConflicts(ctx) {
  if (ui.conflictsLoading) return;
  if (ui.conflicts === null) {
    void refreshConflicts();
    return;
  }
  const count = Math.max(0, Math.round(num(ctx?.status?.sync?.conflictCount)));
  if (ui.conflictsTotal !== count) void refreshConflicts({ silent: true });
}

async function refreshBackups({ silent = false } = {}) {
  const seq = ++backupsSeq;
  if (!silent) {
    ui.backupsLoading = true;
    if (ui.backups === null) ui.backupsError = '';
    updateBackupsBody();
  }
  try {
    const list = await listBackups();
    if (seq !== backupsSeq) return;
    ui.backups = Array.isArray(list) ? list : [];
    ui.backupsError = '';
  } catch (error) {
    if (seq !== backupsSeq) return;
    ui.backupsError = error?.message || '备份列表加载失败';
  } finally {
    if (seq === backupsSeq) {
      ui.backupsLoading = false;
      updateBackupsBody();
    }
  }
}

function updateBaseURLs(root, ctx) {
  const { base, valid } = webhookBaseOf(ctx.localSettings || {});
  root.querySelectorAll('[data-base-url]').forEach((el) => {
    const suffix = el.dataset.baseSuffix || '';
    const url = `${base}${suffix}`;
    el.textContent = url;
    el.title = url;
  });
  root.querySelectorAll('[data-webhook-warn]').forEach((el) => { el.hidden = valid; });
}

function syncSwitchUI(el) {
  if (!el || el.type !== 'checkbox') return;
  const scope = el.closest('.field, .set-toggle-card, .set-peer-toggle');
  if (!scope) return;
  const stateEl = scope.querySelector('[data-switch-state]');
  if (stateEl) {
    stateEl.textContent = el.checked ? (stateEl.dataset.on || '已开启') : (stateEl.dataset.off || '已关闭');
  }
  if (scope.classList.contains('set-toggle-card')) scope.classList.toggle('on', el.checked);
}

function refreshFormDirty(form) {
  let dirty = false;
  for (const el of form.querySelectorAll('[data-draft]')) {
    const cur = el.type === 'checkbox' ? (el.checked ? '1' : '0') : String(el.value ?? '');
    if (cur !== (el.dataset.saved ?? '')) { dirty = true; break; }
  }
  form.classList.toggle('is-dirty', dirty);
  form.querySelectorAll('[data-dirty-note], [data-discard]').forEach((node) => { node.hidden = !dirty; });
}

function refreshAllForms(root) {
  root.querySelectorAll('form[data-form]').forEach((form) => {
    if (form.dataset.form === 'bot') return;
    refreshFormDirty(form);
    form.querySelectorAll('input[type="checkbox"][data-draft]').forEach((el) => syncSwitchUI(el));
  });
}

function markFieldError(el, message) {
  const field = el?.closest?.('.field');
  if (!field) return;
  field.classList.add('invalid');
  const error = field.querySelector('.field-error');
  if (error && message) error.textContent = message;
  el.setAttribute('aria-invalid', 'true');
}

function clearFieldError(el) {
  const field = el?.closest?.('.field');
  if (!field) return;
  field.classList.remove('invalid');
  el.removeAttribute('aria-invalid');
}

function focusProblem(el) {
  if (el && typeof el.focus === 'function') {
    try { el.focus(); } catch (_) { /* ignore */ }
  }
  toast('请检查标红的字段后再保存', 'warning');
}

async function runBusy(btn, label, task) {
  if (!btn || btn.disabled) return undefined;
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add('is-loading');
  btn.innerHTML = `${icon('refresh', 15, 'set-spin')}${escapeHTML(label)}`;
  try {
    return await task();
  } catch (error) {
    toast(error?.message || '操作失败，请稍后重试', 'error');
    return undefined;
  } finally {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.classList.remove('is-loading');
      btn.innerHTML = original;
    }
  }
}

/* --------------------------------------------------------------------------
   Actions
   -------------------------------------------------------------------------- */

function openTeamForm() {
  openRecordForm('settings', {
    id: 'team',
    title: '编辑队伍信息',
    subtitle: '保存后立即生效并进入同步队列；运营进度会参与队伍总进度计算。',
  });
}

async function pickTheme(btn, ctx) {
  if (ui.themeBusy) return;
  const next = btn?.dataset?.themePick;
  if (!['system', 'light', 'dark'].includes(next)) return;
  if ((ctx.localSettings?.theme || 'system') === next) return;
  ui.themeBusy = true;
  const root = liveRoot;
  const resolvedEl = root?.querySelector('[data-theme-resolved]');
  const originalResolved = resolvedEl ? resolvedEl.innerHTML : '';
  root?.querySelectorAll('[data-theme-pick]').forEach((item) => { item.disabled = true; });
  if (resolvedEl) resolvedEl.textContent = '正在应用主题…';
  try {
    await saveLocalSettings({ theme: next });
    markSaved('theme', `主题已保存为「${THEME_LABELS[next] || next}」`);
    toast(`已切换为「${THEME_LABELS[next] || next}」主题`, 'success');
  } catch (error) {
    markSaved('theme', '主题保存失败', 'danger');
    toast(error?.message || '主题切换失败，请稍后再试', 'error');
    if (liveRoot === root && root?.isConnected) {
      root.querySelectorAll('[data-theme-pick]').forEach((item) => { item.disabled = false; });
      if (resolvedEl) resolvedEl.innerHTML = originalResolved;
    }
  } finally {
    ui.themeBusy = false;
  }
}

function toggleSecret(btn) {
  const id = btn?.dataset?.toggleSecret || '';
  const input = document.getElementById(id);
  if (!input || !['password', 'text'].includes(input.type)) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.setAttribute('aria-pressed', String(show));
  const label = show ? '隐藏令牌' : '显示令牌';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = icon(show ? 'eyeOff' : 'eye', 16);
}

function discardForm(root, formName) {
  if (!formName) return;
  const form = root.querySelector(`form[data-form="${formName}"]`);
  if (!form) return;
  clearDraftPrefix(formName);
  form.querySelectorAll('[data-draft]').forEach((el) => {
    const saved = el.dataset.saved ?? '';
    if (el.type === 'checkbox') el.checked = saved === '1';
    else el.value = saved;
    clearFieldError(el);
    syncSwitchUI(el);
  });
  refreshFormDirty(form);
  toast('已放弃未保存的修改', 'info');
}

function toggleQuickstart(root, btn) {
  const body = root.querySelector('[data-quickstart-body]');
  if (!body) return;
  const next = body.hidden;
  body.hidden = !next;
  ui.quickstartOpen = next;
  btn.setAttribute('aria-expanded', String(next));
  const textEl = btn.querySelector('[data-qs-toggle-text]');
  if (textEl) textEl.textContent = next ? '收起说明' : '展开说明';
  const chev = btn.querySelector('[data-qs-chevron]');
  if (chev) chev.innerHTML = icon(next ? 'chevronDown' : 'chevronRight', 14);
}

function fillBotCommand(root, cmd) {
  if (!cmd) return;
  const input = root.querySelector('#set-bot-input');
  if (!input) return;
  input.value = cmd;
  ui.bot.text = cmd;
  try {
    input.focus({ preventScroll: false });
    input.setSelectionRange(cmd.length, cmd.length);
  } catch (_) { /* ignore */ }
}

function updateBotUI() {
  const root = liveRoot;
  if (!root || !root.isConnected) return;
  const result = root.querySelector('[data-bot-result]');
  if (result) result.innerHTML = botResultHTML();
  const btn = root.querySelector('[data-bot-run]');
  if (btn) {
    btn.disabled = Boolean(ui.bot.loading);
    btn.classList.toggle('is-loading', Boolean(ui.bot.loading));
    btn.innerHTML = ui.bot.loading
      ? `${icon('refresh', 14, 'set-spin')}查询中…`
      : `${icon('send', 14)}测试查询`;
  }
}

async function runBotQuery() {
  if (ui.bot.loading) return;
  const input = liveRoot?.querySelector('#set-bot-input');
  if (input) ui.bot.text = input.value;
  const text = String(ui.bot.text ?? '').trim();
  ui.bot.loading = true;
  ui.bot.error = '';
  ui.bot.hasRun = true;
  updateBotUI();
  try {
    const res = await api.post('/api/bot/query', { text, user: 'web', channel: 'local' });
    ui.bot.reply = typeof res?.reply === 'string' ? res.reply : '';
    ui.bot.intent = typeof res?.intent === 'string' ? res.intent : '';
    ui.bot.at = new Date().toISOString();
  } catch (error) {
    ui.bot.error = error?.message || '无法连接本地机器人接口，请确认 RoboMonitor 服务正在运行';
    ui.bot.reply = '';
    ui.bot.intent = '';
    ui.bot.at = null;
  } finally {
    ui.bot.loading = false;
    updateBotUI();
  }
}

async function submitSyncForm(form, ctx) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn || btn.disabled) return;
  const urlEl = form.querySelector('#set-sync-url');
  const tokenEl = form.querySelector('#set-sync-token');
  const intervalEl = form.querySelector('#set-sync-interval');
  const autoEl = form.querySelector('#set-sync-auto');
  if (!urlEl || !tokenEl || !intervalEl || !autoEl) return;
  [urlEl, tokenEl, intervalEl].forEach((el) => clearFieldError(el));
  let firstInvalid = null;
  const url = String(urlEl.value ?? '').trim();
  if (url.length > 2048) {
    markFieldError(urlEl, '地址过长（最多 2048 个字符）。');
    if (!firstInvalid) firstInvalid = urlEl;
  } else if (url && !isHttpUrl(url)) {
    markFieldError(urlEl, '请输入以 http:// 或 https:// 开头的地址，或留空停用同步。');
    if (!firstInvalid) firstInvalid = urlEl;
  }
  const token = String(tokenEl.value ?? '').trim();
  if (token.length > 4096) {
    markFieldError(tokenEl, '令牌过长（最多 4096 个字符），请检查是否粘贴了多余内容。');
    if (!firstInvalid) firstInvalid = tokenEl;
  }
  const intervalRaw = String(intervalEl.value ?? '').trim();
  const interval = Number(intervalRaw);
  if (!intervalRaw || !Number.isInteger(interval) || interval < 5 || interval > 86400) {
    markFieldError(intervalEl, '请输入 5–86400 之间的整数秒数（默认 20）。');
    if (!firstInvalid) firstInvalid = intervalEl;
  }
  if (firstInvalid) { focusProblem(firstInvalid); return; }
  await runBusy(btn, '保存中…', async () => {
    try {
      await saveLocalSettings({
        syncServerUrl: url,
        syncToken: token,
        syncIntervalSec: interval,
        autoSync: autoEl.checked,
      });
      markSaved('sync', '同步配置已保存');
      clearDraftPrefix('sync');
      if (!url) toast('同步已停用，数据仅保存在本机', 'success');
      else if (!autoEl.checked) toast('同步配置已保存 · 自动同步已关闭，可随时手动同步', 'success');
      else toast('同步配置已保存，正在按新配置尝试同步…', 'success');
    } catch (error) {
      markSaved('sync', '同步配置保存失败', 'danger');
      toast(error?.message || '同步配置保存失败，请稍后再试', 'error');
    }
  });
}

async function submitLaunchForm(form, ctx) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn || btn.disabled) return;
  const swEl = form.querySelector('#set-sw-path');
  const bsEl = form.querySelector('#set-bs-path');
  const forumEl = form.querySelector('#set-forum-url');
  if (!swEl || !bsEl || !forumEl) return;
  [swEl, bsEl, forumEl].forEach((el) => clearFieldError(el));
  let firstInvalid = null;
  const checkPath = (el, label) => {
    const value = String(el.value ?? '').trim();
    if (value.length > 2048) {
      markFieldError(el, `${label}不能超过 2048 个字符。`);
      return false;
    }
    if (value.includes('\u0000')) {
      markFieldError(el, `${label}不能包含非法字符。`);
      return false;
    }
    return true;
  };
  if (!checkPath(swEl, 'SolidWorks 路径') && !firstInvalid) firstInvalid = swEl;
  if (!checkPath(bsEl, 'Bambu Studio 路径') && !firstInvalid) firstInvalid = bsEl;
  const forum = String(forumEl.value ?? '').trim();
  if (forum.length > 2048) {
    markFieldError(forumEl, '论坛地址不能超过 2048 个字符。');
    if (!firstInvalid) firstInvalid = forumEl;
  } else if (forum && !isHttpUrl(forum)) {
    markFieldError(forumEl, '请输入以 http:// 或 https:// 开头的论坛地址，或留空停用。');
    if (!firstInvalid) firstInvalid = forumEl;
  }
  if (firstInvalid) { focusProblem(firstInvalid); return; }
  const sw = String(swEl.value ?? '').trim();
  const bs = String(bsEl.value ?? '').trim();
  await runBusy(btn, '保存中…', async () => {
    try {
      await saveLocalSettings({ solidworksPath: sw, bambuStudioPath: bs, forumUrl: forum });
      markSaved('launch', '快捷启动配置已保存');
      clearDraftPrefix('launch');
      const launch = ctx.status?.launch || {};
      const problems = [];
      if (sw && !launch.solidworks?.found) problems.push('SolidWorks 路径未找到可执行文件');
      if (bs && !launch.bambustudio?.found) problems.push('Bambu Studio 路径未找到可执行文件');
      if (problems.length) toast(`已保存，但${problems.join('；')}，请检查路径`, 'warning');
      else toast('快捷启动配置已保存', 'success');
    } catch (error) {
      markSaved('launch', '快捷启动配置保存失败', 'danger');
      toast(error?.message || '快捷启动配置保存失败，请稍后再试', 'error');
    }
  });
}

async function submitBambuForm(form, ctx) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn || btn.disabled) return;
  const dirEl = form.querySelector('#set-bambu-dir');
  const autoEl = form.querySelector('#set-bambu-auto');
  const mqttEl = form.querySelector('#set-bambu-mqtt');
  if (!dirEl || !autoEl || !mqttEl) return;
  clearFieldError(dirEl);
  const dir = String(dirEl.value ?? '').trim();
  if (dir.length > 2048) {
    markFieldError(dirEl, '数据目录不能超过 2048 个字符。');
    focusProblem(dirEl);
    return;
  }
  if (dir.includes('\u0000')) {
    markFieldError(dirEl, '数据目录不能包含非法字符。');
    focusProblem(dirEl);
    return;
  }
  await runBusy(btn, '保存并重载中…', async () => {
    try {
      await saveLocalSettings({
        bambuDataDir: dir,
        bambuAutoImport: autoEl.checked,
        bambuMqttEnabled: mqttEl.checked,
      });
      markSaved('bambu', '打印机配置已保存');
      clearDraftPrefix('bambu');
      const printers = ctx.status?.printers || {};
      if (printers.lastError) toast('配置已保存并重载，但打印机服务报告了错误，请查看右侧状态', 'warning');
      else if (!printers.csvExists) toast('配置已保存并重载，但未找到 print_log.csv，请检查数据目录', 'warning');
      else toast('打印机配置已保存，服务已重载', 'success');
    } catch (error) {
      markSaved('bambu', '打印机配置保存失败', 'danger');
      toast(error?.message || '打印机配置保存失败，请稍后再试', 'error');
    }
  });
}

async function runDetect(btn, ctx) {
  await runBusy(btn, '检测中…', async () => {
    try {
      const res = await api.post('/api/local/detect', {});
      const apps = res?.apps || {};
      // 自动检测可能回写两条应用路径；只丢弃路径草稿，保留尚未保存的论坛地址。
      delete ui.draft['launch.solidworksPath'];
      delete ui.draft['launch.bambuStudioPath'];
      await ctx.refresh('detect');
      const sw = Boolean(apps.solidworks?.found);
      const bs = Boolean(apps.bambustudio?.found);
      if (sw || bs) {
        toast(`自动检测完成：${sw ? 'SolidWorks 已找到' : 'SolidWorks 未找到'} · ${bs ? 'Bambu Studio 已找到' : 'Bambu Studio 未找到'}`, sw && bs ? 'success' : 'warning');
      } else {
        toast('自动检测未找到 SolidWorks 或 Bambu Studio，请手动填写路径并保存', 'warning');
      }
    } catch (error) {
      toast(error?.message || '自动检测失败，请稍后再试', 'error');
    }
  });
}

async function runLaunchTest(btn) {
  const target = btn?.dataset?.launchTest;
  const labels = { solidworks: 'SolidWorks', bambustudio: 'Bambu Studio', forum: 'RoboMaster 论坛' };
  const label = labels[target] || target;
  if (!target) return;
  await runBusy(btn, '打开中…', async () => {
    try {
      toast(`正在打开 ${label}…（会实际启动本机应用或浏览器）`, 'info');
      const res = await api.post('/api/launch', { target });
      toast(res?.message || `已向 ${label} 发送打开请求`, 'success');
    } catch (error) {
      toast(error?.message || `无法打开 ${label}，请检查路径配置`, 'error');
    }
  });
}

async function handleSyncNow(btn, ctx) {
  await runBusy(btn, '同步中…', async () => {
    try {
      const res = await syncNow();
      const result = res?.result || {};
      if (result.skipped) {
        toast(result.error || '未配置同步服务器', 'warning');
        return;
      }
      if (result.ok === false) {
        toast(result.error || '同步未完成，请查看状态卡中的错误信息', 'error');
        return;
      }
      toast(`同步完成 · 推送 ${Math.max(0, Math.round(num(result.pushed)))} 条 / 拉取 ${Math.max(0, Math.round(num(result.pulled)))} 条`, 'success');
    } catch (error) {
      toast(error?.message || '同步失败，请检查服务器地址、令牌与网络', 'error');
    }
  });
}

function addPeerDraft(ctx) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可编辑同步节点', 'warning');
    return;
  }
  const draft = peerDraftOf(ctx);
  if (draft.items.length >= MAX_SYNC_PEERS) {
    toast(`最多配置 ${MAX_SYNC_PEERS} 个同步节点`, 'warning');
    return;
  }
  draft.items.push({ id: uid('peer'), name: '', url: '', token: '', enabled: true });
  rerenderPeersCard(ctx, `[data-peer-row="${draft.items.length - 1}"] [data-peer-field="name"]`);
}

function removePeerDraft(ctx, rawIndex) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可编辑同步节点', 'warning');
    return;
  }
  const index = Number(rawIndex);
  const draft = peerDraftOf(ctx);
  if (!Number.isInteger(index) || index < 0 || index >= draft.items.length) return;
  draft.items.splice(index, 1);
  rerenderPeersCard(ctx);
}

function discardPeerDraft(ctx) {
  if (!dataAdminAllowed(ctx)) return;
  ui.peerDraft = null;
  rerenderPeersCard(ctx);
  toast('已放弃未保存的节点修改', 'info');
}

async function submitPeersForm(ctx) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可编辑同步节点', 'warning');
    return;
  }
  if (ui.peersBusy) return;
  const draft = peerDraftOf(ctx);
  const root = liveRoot;
  const payload = [];
  let firstInvalid = null;
  draft.items.forEach((item, index) => {
    const row = root?.querySelector(`[data-peer-row="${index}"]`);
    const nameEl = row?.querySelector('[data-peer-field="name"]') || null;
    const urlEl = row?.querySelector('[data-peer-field="url"]') || null;
    const tokenEl = row?.querySelector('[data-peer-field="token"]') || null;
    [nameEl, urlEl, tokenEl].forEach((el) => { if (el) clearFieldError(el); });
    const name = String(item.name ?? '').trim();
    const url = String(item.url ?? '').trim().replace(/\/+$/, '');
    const token = String(item.token ?? '').trim();
    let host = '';
    if (url) {
      try { host = new URL(url).hostname || ''; } catch (_) { host = ''; }
    }
    if (name.length > 100 && nameEl) {
      markFieldError(nameEl, '节点名称最多 100 个字符。');
      firstInvalid = firstInvalid || nameEl;
    }
    if (!url) {
      if (urlEl) markFieldError(urlEl, '请填写该节点的局域网地址，例如 http://192.168.1.20:8787；不需要该节点可点击右侧移除。');
      firstInvalid = firstInvalid || urlEl;
    } else if (url.length > 2048) {
      if (urlEl) markFieldError(urlEl, '地址过长（最多 2048 个字符）。');
      firstInvalid = firstInvalid || urlEl;
    } else if (!isHttpUrl(url)) {
      if (urlEl) markFieldError(urlEl, '请输入以 http:// 或 https:// 开头的完整地址。');
      firstInvalid = firstInvalid || urlEl;
    }
    if (token.length > 4096 && tokenEl) {
      markFieldError(tokenEl, '令牌过长（最多 4096 个字符），请检查是否粘贴了多余内容。');
      firstInvalid = firstInvalid || tokenEl;
    }
    const id = String(item.id || '').trim() || uid('peer');
    payload.push({
      id,
      name: (name || host || id).slice(0, 100),
      url,
      token,
      enabled: item.enabled !== false,
    });
  });
  if (firstInvalid) {
    focusProblem(firstInvalid);
    return;
  }
  ui.peersBusy = true;
  const saveBtn = root?.querySelector('[data-peer-save]') || null;
  const original = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.classList.add('is-loading');
    saveBtn.innerHTML = `${icon('refresh', 15, 'set-spin')}保存中…`;
  }
  try {
    await updateLocalSettings({ syncPeers: payload });
  } catch (error) {
    ui.peersBusy = false;
    markSaved('peers', '节点配置保存失败', 'danger');
    toast(error?.message || '多节点同步配置保存失败，请稍后再试', 'error');
    if (saveBtn?.isConnected) {
      saveBtn.disabled = false;
      saveBtn.classList.remove('is-loading');
      saveBtn.innerHTML = original;
    }
    return;
  }
  ui.peersBusy = false;
  ui.peerDraft = null;
  markSaved('peers', '多节点同步配置已保存');
  const enabledCount = payload.filter((peer) => peer.enabled).length;
  if (!payload.length) toast('已清空多节点同步配置', 'success');
  else toast(`已保存 ${payload.length} 个同步节点（${enabledCount} 个启用），同步定时器已按新配置重启`, 'success');
  try {
    await ctx.refresh('sync-peers');
  } catch (_) {
    /* 刷新失败不覆盖已保存状态；下次刷新会展示最新配置 */
  }
}

async function resolveConflict(btn, ctx) {
  const id = String(btn?.dataset?.conflictId || '').trim();
  const choice = String(btn?.dataset?.conflictAction || '').trim();
  if (!id || !Object.prototype.hasOwnProperty.call(CONFLICT_ACTION_LABELS, choice)) return;
  if (!dataOperateAllowed(ctx)) {
    toast('仅管理员 / 组负责人可处理同步冲突', 'warning');
    return;
  }
  if (ui.conflictBusyId) return;
  ui.conflictBusyId = id;
  updateConflictsBody();
  let res;
  try {
    res = await api.post(`/api/sync/conflicts/${encodeURIComponent(id)}/resolve`, { choice });
  } catch (error) {
    ui.conflictBusyId = 0;
    updateConflictsBody();
    toast(error?.message || '处理同步冲突失败，请稍后再试', 'error');
    return;
  }
  ui.conflictBusyId = 0;
  ui.conflicts = (ui.conflicts || []).filter((item) => String(item?.id) !== id);
  ui.conflictsTotal = Math.max(0, ui.conflictsTotal - 1);
  updateConflictsBody();
  const record = res?.record;
  const tail = choice === 'apply_loser'
    ? (record ? ' · 记录已更新并进入同步队列' : '')
    : ' · 未修改数据';
  toast(`已${CONFLICT_ACTION_LABELS[choice]}${tail}`, 'success');
  await refreshConflicts({ silent: true });
  try {
    await ctx.refresh('sync-conflict');
  } catch (_) {
    /* 刷新失败不覆盖已处理结果 */
  }
}

async function handleRemoteBackup(btn) {
  await runBusy(btn, '请求备份中…', async () => {
    try {
      const res = await api.post('/api/sync/backup', {});
      const backup = res?.backup || {};
      if (backup.file) {
        toast(`服务器备份已创建 · ${backup.file}${backup.bytes ? ` · ${formatBytes(backup.bytes)}` : ''}`, 'success');
      } else {
        toast('已请求服务器创建备份', 'success');
      }
    } catch (error) {
      toast(error?.message || '请求服务器备份失败，请检查同步服务器', 'error');
    }
  });
}

async function handleBackupCreate(btn, ctx) {
  await runBusy(btn, '备份中…', async () => {
    try {
      const res = await api.post('/api/backup', {});
      const backup = res?.backup || {};
      await ctx.refresh('backup');
      if (backup.file) {
        toast(`本地备份已创建 · ${backup.file}${backup.bytes ? ` · ${formatBytes(backup.bytes)}` : ''}`, 'success');
      } else {
        toast('本地备份已创建', 'success');
      }
    } catch (error) {
      toast(error?.message || '创建备份失败，请稍后重试', 'error');
    }
  });
}

async function handleBackupsRefresh(btn) {
  await runBusy(btn, '刷新中…', async () => {
    await refreshBackups({ silent: true });
    if (ui.backupsError) toast(`刷新备份列表失败：${ui.backupsError}`, 'error');
    else toast('备份列表已刷新', 'success');
  });
}

function openServerExampleModal() {
  const body = `<div class="set-example">
    <div class="notice accent">${icon('shield', 15)}<div>示例中的令牌均为占位符，请替换为足够长的随机字符串，并同时填入服务端与本页“同步令牌”。不要把真实令牌发到群里、写进截图或提交到仓库；<code>.env</code> 已被 <code>.gitignore</code> 排除。</div></div>
    <div class="set-example-steps">
      <div class="set-example-step">
        <span class="set-example-no">1</span>
        <div class="set-example-step-main">
          <strong>Node 直接运行</strong>
          <p>在项目根目录执行。server 模式只提供同步、机器人查询与备份 API，不托管界面：</p>
          <pre class="code-block">RM_SYNC_TOKEN=&lt;你的同步令牌&gt; node src/server.mjs --mode=server</pre>
        </div>
      </div>
      <div class="set-example-step">
        <span class="set-example-no">2</span>
        <div class="set-example-step-main">
          <strong>Docker Compose</strong>
          <p>复制 <code>.env.example</code> 为 <code>.env</code> 并至少填写 <code>RM_SYNC_TOKEN</code>，然后构建启动：</p>
          <pre class="code-block">cp .env.example .env
docker compose up -d --build</pre>
        </div>
      </div>
      <div class="set-example-step">
        <span class="set-example-no">3</span>
        <div class="set-example-step-main">
          <strong>回到本页连接</strong>
          <p>在“数据同步”中填写服务器地址（如 <code>http://192.168.1.10:8787</code>）与同一个令牌，保存后点击“立即同步”。</p>
        </div>
      </div>
    </div>
    <div class="set-example-env-title">${icon('settings', 14)}关键变量说明</div>
    <dl class="set-env-table">
      <div><dt><code>RM_SYNC_TOKEN</code></dt><dd>必填 · 同步与 server API 的 Bearer 令牌；同时填入本页“同步令牌”。</dd></div>
      <div><dt><code>RM_PORT</code></dt><dd>宿主机映射端口，默认 <code>8787</code>（compose 中映射为 <code>\${RM_PORT:-8787}:8787</code>）。</dd></div>
      <div><dt><code>RM_BACKUP_*</code></dt><dd><code>RM_BACKUP_INTERVAL_MIN</code> 自动备份间隔（默认 720 分钟，0 禁用）；<code>RM_BACKUP_KEEP</code> 保留份数（默认 14）。</dd></div>
      <div><dt><code>RM_ONEBOT_*</code></dt><dd><code>RM_ONEBOT_API_URL</code> / <code>RM_ONEBOT_TOKEN</code> 用于 OneBot 11 回发；<code>RM_ONEBOT_WEBHOOK_TOKEN</code> 为上报鉴权令牌（可选）。</dd></div>
      <div><dt><code>RM_BOT_TOKEN</code></dt><dd>可选 · <code>/api/bot/query</code> 独立令牌；未设置时回退 <code>RM_SYNC_TOKEN</code>。</dd></div>
    </dl>
    <div class="set-example-note">${icon('info', 13)}<span>完整变量与说明见仓库根目录 <code>.env.example</code>。修改 <code>.env</code> 后重新执行 <code>docker compose up -d</code> 使配置生效。</span></div>
  </div>`;
  openModal({
    title: '服务端配置示例',
    subtitle: 'server 模式 · 不含真实令牌，请替换占位符',
    iconName: 'server',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>关闭</button><button type="button" class="btn primary" data-copy-example-text>${icon('copy', 15)}复制配置文本</button>`,
    onMount(modal) {
      modal.querySelector('[data-copy-example-text]')?.addEventListener('click', () => {
        void copyText(SERVER_CONFIG_SNIPPET, '已复制服务端配置示例（占位令牌）');
      });
    },
  });
}

/* --------------------------------------------------------------------------
   Data initialization & recovery (clear seed / import JSON / backup restore)
   -------------------------------------------------------------------------- */

const CLEAR_SEED_MAX_LEN = { teamName: 200, season: 200, goal: 500 };
const IMPORT_FILE_MAX_BYTES = 4 * 1024 * 1024 - 64 * 1024;

function isPlainJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateExportJson(raw) {
  if (!isPlainJsonObject(raw)) throw new Error('JSON 根节点必须是对象，请选择由「导出 JSON」生成的文件。');
  if (!isPlainJsonObject(raw.collections)) {
    throw new Error('缺少 collections 对象：请选择由「导出 JSON」（GET /api/export）生成的文件。');
  }
  const collections = {};
  const counts = {};
  let total = 0;
  for (const key of Object.keys(raw.collections)) {
    if (!COLLECTIONS.includes(key)) {
      throw new Error(`collections 包含未知集合：${key}。`);
    }
    const list = raw.collections[key];
    if (!Array.isArray(list)) throw new Error(`collections.${key} 必须是数组。`);
    for (let i = 0; i < list.length; i += 1) {
      const record = list[i];
      if (!isPlainJsonObject(record)) throw new Error(`collections.${key} 第 ${i + 1} 条记录必须是 JSON 对象。`);
      if (typeof record.id !== 'string' || record.id.trim() === '') throw new Error(`collections.${key} 第 ${i + 1} 条记录缺少有效字符串 id。`);
      if (record.id.length > 200) throw new Error(`collections.${key} 第 ${i + 1} 条记录 id 过长（最多 200 字符）。`);
      if (record.id.includes('\u0000')) throw new Error(`collections.${key} 第 ${i + 1} 条记录 id 含有非法字符。`);
    }
    collections[key] = list;
    counts[key] = list.length;
    total += list.length;
  }
  if (!Object.keys(counts).length) throw new Error('collections 中没有可识别的业务集合（settings / vehicles / tasks 等）。');
  return {
    raw,
    collections,
    counts,
    total,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
    sourceMode: typeof raw.mode === 'string' ? raw.mode : '',
  };
}

function buildClearSeedPayload({ mode, teamName, season, goal, endDate }) {
  const clearAll = mode === 'all';
  const team = {};
  if (teamName) team.teamName = teamName;
  if (season) team.season = season;
  if (goal) team.goal = goal;
  if (endDate) team.endDate = endDate;
  return {
    mode: clearAll ? 'all' : 'seed',
    ...(clearAll ? { confirm: 'CLEAR_ALL' } : {}),
    team,
  };
}

function buildImportJsonPayload(parsed, mode) {
  return {
    mode: mode === 'replace' ? 'replace' : 'merge',
    data: parsed.raw,
  };
}

function importPreviewHTML(info, fileName, fileSize) {
  const exportedAtText = info.exportedAt
    ? (Number.isNaN(Date.parse(info.exportedAt)) ? info.exportedAt : fmtDateTime(info.exportedAt, { year: true }))
    : '';
  const countsHTML = COLLECTIONS.map((name) => {
    const count = info.counts[name] ?? 0;
    return `<div class="set-import-count${count ? '' : ' is-zero'}" role="listitem">
      <span class="set-import-count-name">${escapeHTML(COLLECTION_LABELS[name] || name)}<code>${escapeHTML(name)}</code></span>
      <span class="set-import-count-num">${count}</span>
    </div>`;
  }).join('');
  const meta = [
    `<span class="set-import-meta-file" title="${escapeHTML(fileName)}">${icon('file', 13)}<code>${escapeHTML(fileName)}</code></span>`,
    `<span>${escapeHTML(formatBytes(fileSize))}</span>`,
    `<span>共 <strong>${info.total}</strong> 条记录</span>`,
    exportedAtText ? `<span>导出时间 ${escapeHTML(exportedAtText)}</span>` : '',
    info.sourceMode ? `<span>来源模式 ${escapeHTML(info.sourceMode)}</span>` : '',
  ].filter(Boolean).join('<span class="set-import-meta-sep">·</span>');
  return `<div class="set-import-meta">${meta}</div>
    <div class="set-import-counts" role="list" aria-label="各集合记录条数预览">${countsHTML}</div>
    <fieldset class="set-recovery-scope set-import-modes">
      <legend class="field-label">导入方式</legend>
      <label class="set-radio-card is-on" for="set-import-mode-merge">
        <input type="radio" name="set-import-mode" id="set-import-mode-merge" value="merge" checked>
        <span class="set-radio-main"><span class="set-radio-title">合并导入</span><span class="set-radio-desc">按集合 + id 写入文件中的记录；文件未包含的现有记录保持不变。</span></span>
      </label>
      <label class="set-radio-card" for="set-import-mode-replace">
        <input type="radio" name="set-import-mode" id="set-import-mode-replace" value="replace">
        <span class="set-radio-main"><span class="set-radio-title">覆盖恢复（会软删不在文件内的旧记录）</span><span class="set-radio-desc">文件中的记录覆盖当前数据；当前库中存在但不在文件内的旧记录会被软删除，请确认文件完整。</span></span>
      </label>
    </fieldset>`;
}

function openClearSeedModal(ctx) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可执行数据初始化操作', 'warning');
    return;
  }
  if (ui.recoveryBusy) {
    toast('已有数据恢复操作正在进行，请稍候', 'info');
    return;
  }
  const team = ctx.summary?.team || {};
  const rawTeam = (ctx.state?.rawData?.settings || []).find((item) => item?.id === 'team') || {};
  const teamName = String(team.teamName || rawTeam.teamName || '');
  const season = String(rawTeam.season || team.season || '');
  const goal = String(team.goal || rawTeam.goal || '');
  const endDate = String(rawTeam.endDate || team.endDate || '');
  const body = `<form class="set-recovery-form" id="set-clear-seed-form" novalidate autocomplete="off">
    <div class="notice warning">${icon('shield', 15)}<div><strong>操作前会自动生成备份文件</strong><div class="dim tiny">完成后会立即刷新界面数据；管理员账号、本地设置与不在清空范围内的记录不受影响。</div></div></div>
    <div class="set-recovery-fields">
      <div class="field">
        <label class="field-label" for="set-clear-team"><span>队名</span><span class="hint">可选 · 最多 ${CLEAR_SEED_MAX_LEN.teamName} 字</span></label>
        <input class="input" id="set-clear-team" type="text" maxlength="${CLEAR_SEED_MAX_LEN.teamName}" value="${escapeHTML(teamName)}" placeholder="例如：XX 大学 RoboMaster 战队" spellcheck="false" autocomplete="off">
        <div class="field-error">队名最多 ${CLEAR_SEED_MAX_LEN.teamName} 个字符。</div>
      </div>
      <div class="field">
        <label class="field-label" for="set-clear-season"><span>赛季</span><span class="hint">可选 · 最多 ${CLEAR_SEED_MAX_LEN.season} 字</span></label>
        <input class="input" id="set-clear-season" type="text" maxlength="${CLEAR_SEED_MAX_LEN.season}" value="${escapeHTML(season)}" placeholder="例如：2028 赛季" spellcheck="false" autocomplete="off">
        <div class="field-error">赛季最多 ${CLEAR_SEED_MAX_LEN.season} 个字符。</div>
      </div>
      <div class="field">
        <label class="field-label" for="set-clear-goal"><span>目标</span><span class="hint">可选 · 最多 ${CLEAR_SEED_MAX_LEN.goal} 字</span></label>
        <input class="input" id="set-clear-goal" type="text" maxlength="${CLEAR_SEED_MAX_LEN.goal}" value="${escapeHTML(goal)}" placeholder="例如：区域赛 · 四强" spellcheck="false" autocomplete="off">
        <div class="field-error">目标最多 ${CLEAR_SEED_MAX_LEN.goal} 个字符。</div>
      </div>
      <div class="field">
        <label class="field-label" for="set-clear-end"><span>比赛结束日期</span><span class="hint">可选</span></label>
        <input class="input" id="set-clear-end" type="date" value="${escapeHTML(endDate)}">
        <div class="field-error">比赛结束日期格式应为 YYYY-MM-DD。</div>
      </div>
    </div>
    <fieldset class="set-recovery-scope">
      <legend class="field-label">清空范围</legend>
      <label class="set-radio-card is-on" for="set-clear-mode-seed">
        <input type="radio" name="set-clear-mode" id="set-clear-mode-seed" value="seed" checked>
        <span class="set-radio-main"><span class="set-radio-title">仅清空示例数据（保留真实记录）</span><span class="set-radio-desc">只删除首次启动生成的演示数据；后来新增或修改的真实记录会保留。</span></span>
      </label>
      <label class="set-radio-card" for="set-clear-mode-all">
        <input type="radio" name="set-clear-mode" id="set-clear-mode-all" value="all">
        <span class="set-radio-main"><span class="set-radio-title">清空全部业务数据（需输入 CLEAR_ALL 确认）</span><span class="set-radio-desc">清空当前全部 12 个业务集合后再写入上方队伍信息；登录账号与本地设置保留。</span></span>
      </label>
      <div class="field set-clear-confirm" data-clear-all-wrap hidden>
        <label class="field-label" for="set-clear-confirm"><span>危险操作确认 · 输入 <code>CLEAR_ALL</code></span><span class="hint">区分大小写</span></label>
        <input class="input mono" id="set-clear-confirm" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="CLEAR_ALL">
        <div class="field-error">请输入 <code>CLEAR_ALL</code> 以确认清空全部业务数据。</div>
      </div>
    </fieldset>
    <div class="notice danger set-recovery-error" data-clear-seed-error role="alert" hidden></div>
  </form>`;
  openModal({
    title: '正式开赛 · 清空示例数据',
    subtitle: '仅管理员可操作 · 操作前自动生成备份文件',
    iconName: 'flag',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="set-clear-seed-form" class="btn primary" data-clear-seed-submit>${icon('rotate', 14)}确认清空并开赛</button>`,
    onMount(modal, close) {
      const form = modal.querySelector('#set-clear-seed-form');
      const submitBtn = modal.querySelector('[data-clear-seed-submit]');
      const confirmWrap = modal.querySelector('[data-clear-all-wrap]');
      const confirmInput = modal.querySelector('#set-clear-confirm');
      const errorBox = modal.querySelector('[data-clear-seed-error]');
      const radios = Array.from(modal.querySelectorAll('input[name="set-clear-mode"]'));
      const teamInput = modal.querySelector('#set-clear-team');
      const seasonInput = modal.querySelector('#set-clear-season');
      const goalInput = modal.querySelector('#set-clear-goal');
      const endInput = modal.querySelector('#set-clear-end');
      const modeOf = () => (modal.querySelector('input[name="set-clear-mode"]:checked')?.value === 'all' ? 'all' : 'seed');
      const clearError = () => {
        if (!errorBox) return;
        errorBox.hidden = true;
        errorBox.innerHTML = '';
      };
      const showError = (message) => {
        if (!errorBox) return;
        errorBox.hidden = false;
        errorBox.innerHTML = `${icon('alert', 15)}<div>${escapeHTML(message)}</div>`;
      };
      const syncModeUI = () => {
        const all = modeOf() === 'all';
        modal.querySelectorAll('.set-radio-card').forEach((card) => {
          card.classList.toggle('is-on', Boolean(card.querySelector('input[type="radio"]')?.checked));
        });
        if (confirmWrap) confirmWrap.hidden = !all;
        if (submitBtn) {
          submitBtn.classList.toggle('primary', !all);
          submitBtn.classList.toggle('danger', all);
          submitBtn.innerHTML = all
            ? `${icon('alert', 14)}确认清空全部数据`
            : `${icon('rotate', 14)}确认清空并开赛`;
        }
        clearError();
      };
      radios.forEach((input) => input.addEventListener('change', () => {
        syncModeUI();
        if (modeOf() === 'all') {
          try { confirmInput?.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
      }));
      confirmInput?.addEventListener('input', () => {
        confirmInput.closest('.field')?.classList.remove('invalid');
        confirmInput.removeAttribute('aria-invalid');
      });
      syncModeUI();
      const submit = async () => {
        if (ui.recoveryBusy) return;
        clearError();
        const all = modeOf() === 'all';
        const teamValue = String(teamInput?.value ?? '').trim();
        const seasonValue = String(seasonInput?.value ?? '').trim();
        const goalValue = String(goalInput?.value ?? '').trim();
        const endValue = String(endInput?.value ?? '').trim();
        let firstInvalid = null;
        [teamInput, seasonInput, goalInput, endInput].forEach((el) => clearFieldError(el));
        if (teamValue.length > CLEAR_SEED_MAX_LEN.teamName) {
          markFieldError(teamInput, `队名最多 ${CLEAR_SEED_MAX_LEN.teamName} 个字符。`);
          firstInvalid = firstInvalid || teamInput;
        }
        if (seasonValue.length > CLEAR_SEED_MAX_LEN.season) {
          markFieldError(seasonInput, `赛季最多 ${CLEAR_SEED_MAX_LEN.season} 个字符。`);
          firstInvalid = firstInvalid || seasonInput;
        }
        if (goalValue.length > CLEAR_SEED_MAX_LEN.goal) {
          markFieldError(goalInput, `目标最多 ${CLEAR_SEED_MAX_LEN.goal} 个字符。`);
          firstInvalid = firstInvalid || goalInput;
        }
        if (endValue && !/^\d{4}-\d{2}-\d{2}$/.test(endValue)) {
          markFieldError(endInput, '比赛结束日期格式应为 YYYY-MM-DD。');
          firstInvalid = firstInvalid || endInput;
        }
        if (all && confirmInput && confirmInput.value.trim() !== 'CLEAR_ALL') {
          markFieldError(confirmInput, '请输入大写的 CLEAR_ALL 以确认清空全部业务数据。');
          firstInvalid = firstInvalid || confirmInput;
        }
        if (firstInvalid) {
          try { firstInvalid.focus(); } catch (_) { /* ignore */ }
          showError('请先修正标红的字段后再继续。');
          return;
        }
        const payload = buildClearSeedPayload({
          mode: all ? 'all' : 'seed',
          teamName: teamValue,
          season: seasonValue,
          goal: goalValue,
          endDate: endValue,
        });
        ui.recoveryBusy = true;
        const original = submitBtn?.innerHTML || '';
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.classList.add('is-loading');
          submitBtn.innerHTML = `${icon('refresh', 14, 'set-spin')}处理中…`;
        }
        try {
          const res = await api.post('/api/data/clear-seed', payload);
          const backupFile = backupFileFromResponse(res);
          const cleared = Number(res?.cleared);
          const kept = Number(res?.kept);
          const counts = Number.isFinite(cleared)
            ? `（清空 ${cleared} 条${Number.isFinite(kept) ? `，保留 ${kept} 条` : ''}）`
            : '';
          close();
          await ctx.refresh('clear-seed');
          await refreshBackups({ silent: true });
          toast(`已${all ? '清空全部业务数据' : '清空示例数据'}${counts} · 已自动生成备份文件${backupFile ? ` ${backupFile}` : ''}`, 'success');
        } catch (error) {
          const message = error?.message || '清空数据失败，请稍后重试';
          showError(message);
          toast(message, 'error');
          if (submitBtn?.isConnected) {
            submitBtn.disabled = false;
            submitBtn.classList.remove('is-loading');
            submitBtn.innerHTML = original;
          }
        } finally {
          ui.recoveryBusy = false;
        }
      };
      form?.addEventListener('submit', (event) => {
        event.preventDefault();
        void submit();
      });
    },
  });
}

function openImportJsonModal(ctx) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可导入 JSON 恢复', 'warning');
    return;
  }
  if (ui.recoveryBusy) {
    toast('已有数据恢复操作正在进行，请稍候', 'info');
    return;
  }
  let parsedInfo = null;
  let sourceFileName = '';
  let sourceFileSize = 0;
  let parsing = false;
  const body = `<div class="set-import-dialog">
    <div class="set-import-main" data-import-main>
      <div class="notice accent">${icon('info', 15)}<div><strong>先校验，再确认导入</strong><div class="dim tiny">支持由“导出 JSON”下载的文件（含 collections 的 12 个业务集合）。文件只在本机浏览器解析并提交给本机服务，不会上传到外部。</div></div></div>
      <div class="set-import-file-row">
        <input type="file" id="set-import-file" accept=".json,application/json" hidden>
        <button type="button" class="btn subtle" data-import-pick-file>${icon('folder', 14)}选择 .json 文件</button>
        <span class="set-import-file-name dim" data-import-file-name>尚未选择文件</span>
      </div>
      <div class="notice danger set-recovery-error" data-import-error role="alert" hidden></div>
      <div class="set-import-empty" data-import-empty>${icon('upload', 20)}<span>选择本地 .json 文件后，这里会显示各集合条数预览与导入方式。</span></div>
      <div class="set-import-preview" data-import-preview hidden></div>
      <div class="notice danger set-recovery-error" data-import-submit-error role="alert" hidden></div>
    </div>
    <div class="set-import-confirm" data-import-confirm hidden></div>
  </div>`;
  openModal({
    title: '导入 JSON 恢复',
    subtitle: '兼容「导出 JSON」格式 · 仅管理员可操作',
    iconName: 'upload',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-import-submit disabled>${icon('upload', 14)}导入并恢复</button>`,
    onMount(modal, close) {
      const fileInput = modal.querySelector('#set-import-file');
      const pickBtn = modal.querySelector('[data-import-pick-file]');
      const fileNameEl = modal.querySelector('[data-import-file-name]');
      const errorEl = modal.querySelector('[data-import-error]');
      const submitErrorEl = modal.querySelector('[data-import-submit-error]');
      const emptyEl = modal.querySelector('[data-import-empty]');
      const previewEl = modal.querySelector('[data-import-preview]');
      const submitBtn = modal.querySelector('[data-import-submit]');
      const mainEl = modal.querySelector('[data-import-main]');
      const confirmEl = modal.querySelector('[data-import-confirm]');
      const footEl = modal.querySelector('.modal-foot');
      const showNotice = (el, message) => {
        if (!el) return;
        el.hidden = false;
        el.innerHTML = `${icon('alert', 15)}<div>${escapeHTML(message)}</div>`;
      };
      const clearNotice = (el) => {
        if (!el) return;
        el.hidden = true;
        el.innerHTML = '';
      };
      const resetPreview = () => {
        parsedInfo = null;
        if (previewEl) {
          previewEl.hidden = true;
          previewEl.innerHTML = '';
        }
        if (emptyEl) emptyEl.hidden = false;
        if (submitBtn) submitBtn.disabled = true;
      };
      const setPickBusy = (busy) => {
        parsing = busy;
        if (!pickBtn) return;
        pickBtn.disabled = busy;
        pickBtn.innerHTML = busy ? `${icon('refresh', 14, 'set-spin')}解析中…` : `${icon('folder', 14)}选择 .json 文件`;
      };
      const loadFile = async (file) => {
        resetPreview();
        clearNotice(errorEl);
        clearNotice(submitErrorEl);
        sourceFileName = String(file.name || '导出数据.json');
        sourceFileSize = Number(file.size) || 0;
        if (fileNameEl) fileNameEl.textContent = `${sourceFileName} · ${formatBytes(sourceFileSize)}`;
        if (!/\.json$/i.test(sourceFileName)) {
          showNotice(errorEl, '请选择扩展名为 .json 的文件。');
          return;
        }
        if (sourceFileSize > IMPORT_FILE_MAX_BYTES) {
          showNotice(errorEl, '文件超过约 4 MB 上限（服务端请求体上限 4 MB），请精简后再导入。');
          return;
        }
        setPickBusy(true);
        try {
          const text = await file.text();
          let raw;
          try {
            raw = JSON.parse(text);
          } catch (_) {
            throw new Error('JSON 解析失败：请检查文件内容是否为合法的导出 JSON。');
          }
          parsedInfo = validateExportJson(raw);
          previewEl.innerHTML = importPreviewHTML(parsedInfo, sourceFileName, sourceFileSize);
          previewEl.hidden = false;
          emptyEl.hidden = true;
          submitBtn.disabled = !dataAdminAllowed(ctx) || ui.recoveryBusy;
        } catch (error) {
          resetPreview();
          showNotice(errorEl, error?.message || '文件解析或校验失败。');
        } finally {
          setPickBusy(false);
        }
      };
      pickBtn?.addEventListener('click', () => {
        if (!parsing) fileInput?.click();
      });
      fileInput?.addEventListener('change', () => {
        const picked = fileInput.files?.[0];
        fileInput.value = '';
        if (picked) void loadFile(picked);
      });
      previewEl?.addEventListener('change', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || target.name !== 'set-import-mode') return;
        previewEl.querySelectorAll('.set-radio-card').forEach((card) => {
          card.classList.toggle('is-on', Boolean(card.querySelector('input[type="radio"]')?.checked));
        });
        clearNotice(submitErrorEl);
      });
      submitBtn?.addEventListener('click', () => {
        if (ui.recoveryBusy) {
          toast('已有数据恢复操作正在进行，请稍候', 'info');
          return;
        }
        if (parsing) return;
        clearNotice(submitErrorEl);
        if (!parsedInfo || !previewEl || previewEl.hidden) {
          showNotice(submitErrorEl, '请先选择并校验通过一个 JSON 文件。');
          return;
        }
        const replace = previewEl.querySelector('input[name="set-import-mode"]:checked')?.value === 'replace';
        const mode = replace ? 'replace' : 'merge';
        const covered = COLLECTIONS.filter((name) => (parsedInfo.counts[name] || 0) > 0);
        const countsText = covered.length
          ? covered.map((name) => `${COLLECTION_LABELS[name] || name} ${parsedInfo.counts[name]} 条`).join('、')
          : '文件内各集合均为空';
        const confirmTitle = replace ? '确认覆盖恢复' : '确认合并导入';
        const confirmMessage = replace
          ? `即将用文件中的记录覆盖当前业务数据（${countsText}）：同集合同 id 以文件内容为准，当前库中不在文件内的旧记录会被软删除；确认前会自动生成当前数据库备份。请确认文件完整。`
          : `即将把文件中的记录合并到当前业务数据（${countsText}）：同集合同 id 以文件内容为准，文件未包含的现有记录保持不变；确认前会自动生成当前数据库备份。`;
        if (!confirmEl || !mainEl) return;
        confirmEl.innerHTML = `<div class="notice ${replace ? 'danger' : 'accent'}">${icon(replace ? 'alert' : 'upload', 15)}<div><strong>${confirmTitle}</strong><div class="dim tiny">${confirmMessage}</div></div></div>
          <div class="set-import-confirm-meta">${icon('file', 13)}<code>${escapeHTML(sourceFileName)}</code><span class="set-import-meta-sep">·</span><span>${escapeHTML(countsText)}</span><span class="set-import-meta-sep">·</span><span>${replace ? '覆盖恢复（会软删不在文件内的旧记录）' : '合并导入（保留文件外现有记录）'}</span></div>
          <div class="notice danger set-recovery-error" data-import-confirm-error role="alert" hidden></div>
          <div class="btn-group set-import-confirm-actions">
            <button type="button" class="btn subtle" data-import-confirm-cancel>${icon('arrowLeft', 14)}返回修改</button>
            <button type="button" class="btn ${replace ? 'danger' : 'primary'}" data-import-confirm-ok>${icon(replace ? 'alert' : 'checkCircle', 14)}${confirmTitle}</button>
          </div>`;
        mainEl.hidden = true;
        if (footEl) footEl.hidden = true;
        confirmEl.hidden = false;
        const confirmErrorEl = confirmEl.querySelector('[data-import-confirm-error]');
        const cancelConfirmBtn = confirmEl.querySelector('[data-import-confirm-cancel]');
        const okConfirmBtn = confirmEl.querySelector('[data-import-confirm-ok]');
        cancelConfirmBtn?.addEventListener('click', () => {
          if (ui.recoveryBusy) return;
          confirmEl.hidden = true;
          confirmEl.innerHTML = '';
          mainEl.hidden = false;
          if (footEl) footEl.hidden = false;
        });
        okConfirmBtn?.addEventListener('click', async () => {
          if (ui.recoveryBusy) return;
          ui.recoveryBusy = true;
          const original = okConfirmBtn.innerHTML;
          okConfirmBtn.disabled = true;
          if (cancelConfirmBtn) cancelConfirmBtn.disabled = true;
          okConfirmBtn.classList.add('is-loading');
          okConfirmBtn.innerHTML = `${icon('refresh', 14, 'set-spin')}导入中…`;
          try {
            const res = await api.post('/api/import', buildImportJsonPayload(parsedInfo, mode));
            const backupFile = backupFileFromResponse(res);
            const imported = Number.isFinite(Number(res?.imported)) ? Number(res.imported) : parsedInfo.total;
            const deleted = Number(res?.deleted);
            close();
            await ctx.refresh('import-json');
            await refreshBackups({ silent: true });
            toast(`已${replace ? '覆盖恢复' : '合并导入'} ${imported} 条记录${replace && Number.isFinite(deleted) && deleted > 0 ? ` · 软删 ${deleted} 条旧记录` : ''}${backupFile ? ` · 自动生成备份文件 ${backupFile}` : ''}`, 'success');
          } catch (error) {
            const message = error?.message || '导入 JSON 失败，请稍后重试';
            if (confirmErrorEl) {
              confirmErrorEl.hidden = false;
              confirmErrorEl.innerHTML = `${icon('alert', 15)}<div>${escapeHTML(message)}</div>`;
            }
            toast(message, 'error');
            if (okConfirmBtn.isConnected) {
              okConfirmBtn.disabled = false;
              if (cancelConfirmBtn) cancelConfirmBtn.disabled = false;
              okConfirmBtn.classList.remove('is-loading');
              okConfirmBtn.innerHTML = original;
            }
          } finally {
            ui.recoveryBusy = false;
          }
        });
        try { okConfirmBtn?.focus(); } catch (_) { /* ignore */ }
      });
    },
  });
}

async function handleBackupRestore(btn, ctx) {
  if (!dataAdminAllowed(ctx)) {
    toast('仅管理员可从备份恢复数据库', 'warning');
    return;
  }
  if (ui.recoveryBusy) {
    toast('已有数据恢复操作正在进行，请稍候', 'info');
    return;
  }
  const file = String(btn?.dataset?.backupRestore || '');
  if (!/^rmmonitor-\d{8}-\d{6}(-\d+)?\.sqlite$/.test(file)) {
    toast('备份文件名异常，无法恢复', 'error');
    return;
  }
  const ok = await confirmDialog({
    title: '从备份恢复数据库',
    subtitle: `${file} · SQLite 快照恢复`,
    iconName: 'rotate',
    danger: true,
    message: `确定从备份 ${file} 恢复数据库吗？恢复前会自动先把当前数据库备份为新的快照；恢复会保留管理员账号与本地设置（主题、令牌、路径等），但当前业务数据会被该快照内容替换。`,
    confirmText: '确认恢复',
    cancelText: '取消',
  });
  if (!ok) return;
  ui.recoveryBusy = true;
  try {
    const res = await api.post(`/api/backups/${encodeURIComponent(file)}/restore`, { confirm: 'RESTORE' });
    const safetyBackup = backupFileFromResponse(res);
    const restored = Number(res?.restored);
    await ctx.refresh('backup-restore');
    await refreshBackups({ silent: true });
    toast(`已从备份 ${file} 恢复数据库${Number.isFinite(restored) ? `（${restored} 条记录）` : ''} · 恢复前已自动生成备份文件${safetyBackup ? ` ${safetyBackup}` : ''}`, 'success');
  } catch (error) {
    toast(error?.message || '从备份恢复失败，请稍后重试', 'error');
  } finally {
    ui.recoveryBusy = false;
  }
}

/* --------------------------------------------------------------------------
   Scrollspy & focus restore
   -------------------------------------------------------------------------- */

function applyActiveNav(root, active) {
  root.querySelectorAll('[data-set-jump]').forEach((btn) => {
    const on = btn.dataset.setJump === active;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
}

function updateActiveSection(root, scroller) {
  if (!root.isConnected) return;
  const sections = Array.from(root.querySelectorAll('[data-set-section]')).filter((sec) => !sec.hidden);
  if (!sections.length) return;
  let active = sections[0].dataset.setSection;
  if (scroller) {
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 16;
    if (nearBottom) {
      active = sections[sections.length - 1].dataset.setSection;
    } else {
      const threshold = scroller.getBoundingClientRect().top + 112;
      for (const sec of sections) {
        if (sec.getBoundingClientRect().top <= threshold) active = sec.dataset.setSection;
        else break;
      }
    }
  }
  if (active !== ui.activeSection) {
    ui.activeSection = active;
    applyActiveNav(root, active);
  }
}

function jumpToSection(root, id) {
  if (!id || !/^set-[a-z]+$/.test(id)) return;
  const target = root.querySelector(`[data-set-section="${id}"]`);
  if (!target || target.hidden) return;
  ui.activeSection = id;
  applyActiveNav(root, id);
  try {
    window.history.replaceState(null, '', `#/settings?section=${encodeURIComponent(id)}`);
  } catch (_) { /* ignore hash restrictions */ }
  const reduce = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  try {
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  } catch (_) {
    target.scrollIntoView();
  }
}

function restoreFocus(root) {
  if (!root.isConnected || !ui.focus) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement) return;
  const el = document.getElementById(ui.focus.key);
  if (!el || !root.contains(el)) return;
  try {
    el.focus({ preventScroll: true });
    if (ui.focus.start !== null && ui.focus.start !== undefined && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(ui.focus.start, ui.focus.end ?? ui.focus.start); } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
}

/* --------------------------------------------------------------------------
   Bind events
   -------------------------------------------------------------------------- */

function bindPage(root, ctx) {
  root.addEventListener('submit', (event) => {
    const form = event.target instanceof Element ? event.target.closest('form[data-form]') : null;
    if (!form || !root.contains(form)) return;
    event.preventDefault();
    const name = form.dataset.form;
    if (name === 'sync') void submitSyncForm(form, ctx);
    else if (name === 'peers') void submitPeersForm(ctx);
    else if (name === 'launch') void submitLaunchForm(form, ctx);
    else if (name === 'bambu') void submitBambuForm(form, ctx);
    else if (name === 'bot') void runBotQuery();
  });

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const hit = (selector) => target.closest(selector);

    const jump = hit('[data-set-jump]');
    if (jump) { event.preventDefault(); jumpToSection(root, jump.dataset.setJump); return; }

    const themeBtn = hit('[data-theme-pick]');
    if (themeBtn) { event.preventDefault(); void pickTheme(themeBtn, ctx); return; }

    const searchClearBtn = hit('[data-set-search-clear]');
    if (searchClearBtn) {
      event.preventDefault();
      ui.search = '';
      const input = root.querySelector('#set-section-search');
      if (input) {
        input.value = '';
        input.focus();
      }
      applySettingsSearch(root, '');
      return;
    }

    const presetUseBtn = hit('[data-set-preset-use]');
    if (presetUseBtn) {
      event.preventDefault();
      void handlePresetUse(ctx, presetUseBtn.dataset.setPresetUse);
      return;
    }

    const presetCopyBtn = hit('[data-set-preset-copy]');
    if (presetCopyBtn) {
      event.preventDefault();
      void handlePresetCopy(ctx, presetCopyBtn.dataset.setPresetCopy);
      return;
    }

    const presetRenameBtn = hit('[data-set-preset-rename]');
    if (presetRenameBtn) {
      event.preventDefault();
      openRenamePresetModal(ctx, presetRenameBtn.dataset.setPresetRename);
      return;
    }

    const presetDeleteBtn = hit('[data-set-preset-delete]');
    if (presetDeleteBtn) {
      event.preventDefault();
      void handlePresetDelete(ctx, presetDeleteBtn.dataset.setPresetDelete);
      return;
    }

    const layoutExportBtn = hit('[data-set-layout-export]');
    if (layoutExportBtn) {
      event.preventDefault();
      exportLayoutJson(ctx);
      return;
    }

    const layoutCopyBtn = hit('[data-set-layout-copy]');
    if (layoutCopyBtn) {
      event.preventDefault();
      void copyText(JSON.stringify(dashboardLayoutOf(ctx), null, 2), '已复制看板布局 JSON');
      return;
    }

    const layoutImportBtn = hit('[data-set-layout-import]');
    if (layoutImportBtn) {
      event.preventDefault();
      void handleLayoutImport(ctx);
      return;
    }

    const layoutResetBtn = hit('[data-set-layout-reset]');
    if (layoutResetBtn) {
      event.preventDefault();
      void handleLayoutReset(ctx);
      return;
    }

    const editTeam = hit('[data-edit-team]');
    if (editTeam) { event.preventDefault(); openTeamForm(); return; }

    const secretBtn = hit('[data-toggle-secret]');
    if (secretBtn) { event.preventDefault(); toggleSecret(secretBtn); return; }

    const copyBtn = hit('[data-copy-text]');
    if (copyBtn) {
      event.preventDefault();
      void copyText(copyBtn.dataset.copyText || '', copyBtn.dataset.copyMessage || '已复制到剪贴板');
      return;
    }

    const copyWebhookBtn = hit('[data-copy-webhook]');
    if (copyWebhookBtn) {
      event.preventDefault();
      const { base } = webhookBaseOf(ctx.localSettings || {});
      void copyText(`${base}/api/bot/onebot`, '已复制 OneBot webhook 地址');
      return;
    }

    const copyReplyBtn = hit('[data-copy-reply]');
    if (copyReplyBtn) {
      event.preventDefault();
      if (ui.bot.reply) void copyText(ui.bot.reply, '已复制机器人回复');
      else toast('暂无回复可复制', 'info');
      return;
    }

    const exampleBtn = hit('[data-copy-server-example]');
    if (exampleBtn) { event.preventDefault(); openServerExampleModal(); return; }

    const qsBtn = hit('[data-toggle-quickstart]');
    if (qsBtn) { event.preventDefault(); toggleQuickstart(root, qsBtn); return; }

    const detectBtn = hit('[data-detect-apps]');
    if (detectBtn) { event.preventDefault(); void runDetect(detectBtn, ctx); return; }

    const launchBtn = hit('[data-launch-test]');
    if (launchBtn) { event.preventDefault(); void runLaunchTest(launchBtn); return; }

    const discardBtn = hit('[data-discard]');
    if (discardBtn) { event.preventDefault(); discardForm(root, discardBtn.dataset.discard); return; }

    const syncBtn = hit('[data-sync-now]');
    if (syncBtn) { event.preventDefault(); void handleSyncNow(syncBtn, ctx); return; }

    const peerAddBtn = hit('[data-peer-add]');
    if (peerAddBtn) { event.preventDefault(); addPeerDraft(ctx); return; }

    const peerRemoveBtn = hit('[data-peer-remove]');
    if (peerRemoveBtn) { event.preventDefault(); removePeerDraft(ctx, peerRemoveBtn.dataset.peerRemove); return; }

    const peerDiscardBtn = hit('[data-peer-discard]');
    if (peerDiscardBtn) { event.preventDefault(); discardPeerDraft(ctx); return; }

    const conflictsRefreshBtn = hit('[data-conflicts-refresh]');
    if (conflictsRefreshBtn) { event.preventDefault(); void refreshConflicts({ silent: ui.conflicts !== null }); return; }

    const conflictActionBtn = hit('[data-conflict-action]');
    if (conflictActionBtn) { event.preventDefault(); void resolveConflict(conflictActionBtn, ctx); return; }

    const remoteBackupBtn = hit('[data-sync-backup]');
    if (remoteBackupBtn) { event.preventDefault(); void handleRemoteBackup(remoteBackupBtn); return; }

    const cmdBtn = hit('[data-bot-cmd]');
    if (cmdBtn) { event.preventDefault(); fillBotCommand(root, cmdBtn.dataset.botCmd); return; }

    const backupCreateBtn = hit('[data-backup-create]');
    if (backupCreateBtn) { event.preventDefault(); void handleBackupCreate(backupCreateBtn, ctx); return; }

    const backupRestoreBtn = hit('[data-backup-restore]');
    if (backupRestoreBtn) { event.preventDefault(); void handleBackupRestore(backupRestoreBtn, ctx); return; }

    const backupsRefreshBtn = hit('[data-backups-refresh]');
    if (backupsRefreshBtn) { event.preventDefault(); void handleBackupsRefresh(backupsRefreshBtn); return; }

    const retryBtn = hit('[data-backup-retry]');
    if (retryBtn) { event.preventDefault(); void refreshBackups(); }

    const clearSeedBtn = hit('[data-data-clear-seed]');
    if (clearSeedBtn) { event.preventDefault(); openClearSeedModal(ctx); return; }

    const importJsonBtn = hit('[data-data-import-json]');
    if (importJsonBtn) { event.preventDefault(); openImportJsonModal(ctx); return; }
  });

  const onEdit = (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (el.id === 'set-section-search') {
      ui.search = el.value;
      applySettingsSearch(root, ui.search);
      return;
    }
    const peerFieldEl = el.closest('[data-peer-field]');
    if (peerFieldEl) {
      handlePeerFieldEdit(peerFieldEl, root);
      return;
    }
    if (el.matches('[data-draft]')) {
      const wrap = el.closest('.field');
      if (wrap) wrap.classList.remove('invalid');
      el.removeAttribute('aria-invalid');
      const key = el.dataset.draft;
      const cur = el.type === 'checkbox' ? (el.checked ? '1' : '0') : String(el.value ?? '');
      if (cur === (el.dataset.saved ?? '')) delete ui.draft[key];
      else ui.draft[key] = cur;
      const form = el.closest('form[data-form]');
      if (form) refreshFormDirty(form);
      if (el.type === 'checkbox') syncSwitchUI(el);
      if (ui.focus && ui.focus.key === el.id) {
        try { ui.focus.start = el.selectionStart; ui.focus.end = el.selectionEnd; } catch (_) { /* ignore */ }
      }
    }
    if (el.id === 'set-bot-input') ui.bot.text = el.value;
    if (el.id === 'set-webhook-base') {
      ui.webhookBase = el.value;
      updateBaseURLs(root, ctx);
    }
  };
  root.addEventListener('input', onEdit);
  root.addEventListener('change', onEdit);

  root.addEventListener('focusin', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (!el.matches('input:not([type="checkbox"]):not([type="radio"]), textarea')) return;
    if (!el.id) return;
    let start = null;
    let end = null;
    try { start = el.selectionStart; end = el.selectionEnd; } catch (_) { /* ignore */ }
    ui.focus = { key: el.id, start, end };
  });

  root.addEventListener('focusout', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement) || !el.id) return;
    if (!ui.focus || ui.focus.key !== el.id) return;
    window.setTimeout(() => {
      if (!el.isConnected) return; // replaced by a preserveScroll re-render → keep for restore
      if (ui.focus && ui.focus.key === el.id) ui.focus = null;
    }, 0);
  });
}

/* --------------------------------------------------------------------------
   Page entry
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  liveRoot = root;
  liveCtx = ctx;
  root.classList.add('set-page');
  const requestedSection = String(ctx.route?.query?.section || '').trim();
  const deepSection = SECTION_LIST.some((sec) => sec.id === requestedSection) ? requestedSection : '';
  root.innerHTML = pageHTML(ctx);
  bindPage(root, ctx);
  refreshAllForms(root);
  applySettingsSearch(root, ui.search);

  const focusTimer = window.setTimeout(() => {
    if (!root.isConnected) return;
    restoreFocus(root);
    if (deepSection) {
      const target = root.querySelector(`[data-set-section="${deepSection}"]`);
      if (target?.hidden && ui.search) {
        ui.search = '';
        const input = root.querySelector('#set-section-search');
        if (input) input.value = '';
        applySettingsSearch(root, '');
      }
      jumpToSection(root, deepSection);
    }
  }, 0);

  const scroller = document.getElementById('content');
  let raf = 0;
  const onScroll = () => {
    if (raf) return;
    raf = window.requestAnimationFrame(() => {
      raf = 0;
      updateActiveSection(root, scroller);
    });
  };
  scroller?.addEventListener('scroll', onScroll, { passive: true });
  updateActiveSection(root, scroller);

  let syncWatchTimer = 0;
  if (ctx.status?.sync?.running) {
    syncWatchTimer = window.setTimeout(() => {
      if (root.isConnected) ctx.refresh('sync-watch').catch(() => {});
    }, 1500);
  }

  // 备份列表：先展示缓存（如有），再后台拉取最新；不阻塞首屏。
  void refreshBackups({ silent: ui.backups !== null });

  // 同步冲突记录：随页面渲染按需读取或与服务端未解决计数对齐；不阻塞首屏。
  void ensureConflicts(ctx);

  return () => {
    if (liveRoot === root) liveRoot = null;
    if (liveCtx === ctx) liveCtx = null;
    window.clearTimeout(focusTimer);
    scroller?.removeEventListener('scroll', onScroll);
    if (raf) window.cancelAnimationFrame(raf);
    if (syncWatchTimer) window.clearTimeout(syncWatchTimer);
  };
}
