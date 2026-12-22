/**
 * 皮肤专属丰富多彩小图标与主题视觉插画（纯内联 SVG，零外链、严格 CSP 兼容）
 * 为全部 5 套皮肤：
 *   - shinkawa  （锋墨机甲）
 *   - cyberpunk （赛博霓虹）
 *   - sketch    （手绘手账）
 *   - impasto   （重彩工坊）
 *   - standard  （现代工作台）
 * 各自提供：
 *   - 15 个侧栏导航专属彩色小图标（75 枚独立艺术造型）
 *   - mascot 侧栏吉祥物（64×64 多层次角色/徽章）
 *   - empty  空态场景插画（128×96 完整构图，含 standard）
 *   - spot   页面标题旁装饰徽记（48×48）
 *   - brand  品牌区微徽记（22×22）
 *   - divider 页面标题装饰分割条（640×12）
 *   - corner 卡片角标微装饰（24×24）
 *
 * 所有 SVG <defs> 的 id 均带 `sa-{皮肤短码}-{槽位}-{实例序号}-{名称}` 唯一前缀，
 * 避免同一页面多实例渲染时 ID 冲突导致渐变/滤镜失效。
 */

const VALID_SKINS = new Set(['shinkawa', 'cyberpunk', 'sketch', 'impasto', 'standard']);

const SKIN_CODE = {
  shinkawa: 'sk',
  cyberpunk: 'cp',
  sketch: 'sc',
  impasto: 'im',
  standard: 'st',
};

export const SKIN_ROUTE_KEYS = [
  'display', 'tasks', 'docs', 'dashboard', 'vehicles',
  'maintenance', 'procurement', 'progress', 'finance', 'members',
  'manufacturers', 'sponsors', 'printers', 'seasons', 'settings',
];

let instanceSeq = 0;

function nextPrefix(skin, slot) {
  instanceSeq += 1;
  const code = SKIN_CODE[skin] || 'st';
  return `sa-${code}-${slot}-${instanceSeq}`;
}

function normalizeSkin(skin) {
  return VALID_SKINS.has(skin) ? skin : 'standard';
}

function currentSkin() {
  if (typeof document === 'undefined') return 'standard';
  const s = document.documentElement?.dataset?.skin || '';
  return normalizeSkin(s);
}

/* ==========================================================================
   1. SHINKAWA · 锋墨机甲
      暖白宣纸 + 藏青厚墨切面 + 飞白碎墨 + 猩红 #cf242b / 铁青 / 赭铜 / 琥珀金
   ========================================================================== */

function skIcon(route, p) {
  const ink = 'var(--sa-sk-ink, #142336)';
  const ink2 = 'var(--sa-sk-ink2, #253d59)';
  const paper = 'var(--sa-sk-paper, #fbf7ee)';
  const wash = 'var(--sa-sk-wash, #e6dcc8)';
  const red = 'var(--sa-sk-red, #cf242b)';
  const teal = 'var(--sa-sk-teal, #28636d)';
  const ochre = 'var(--sa-sk-ochre, #c97a2b)';
  const gold = 'var(--sa-sk-gold, #d9a441)';
  const slate = 'var(--sa-sk-slate, #3a5d82)';

  const gMain = `${p}-m`;
  switch (route) {
    case 'display':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs><linearGradient id="${gMain}" x1="2" y1="3" x2="22" y2="17" gradientUnits="userSpaceOnUse"><stop stop-color="${ink}"/><stop offset="1" stop-color="${slate}"/></linearGradient></defs>
        <path d="M2 4l20-1.2-1.2 13.8-18.8 1V4z" fill="url(#${gMain})"/>
        <path d="M4.2 6l15.4-.8-.9 9.6-14.5.8V6z" fill="${paper}"/>
        <path d="M5.5 13l3.6-4.2 3.2 2.4 4.8-5.4 1.6 1.2" stroke="${teal}" stroke-width="1.9" stroke-linecap="square"/>
        <path d="M5.5 14.5h9" stroke="${red}" stroke-width="1.4"/>
        <circle cx="17.2" cy="7.2" r="1.5" fill="${red}"/>
        <path d="M9 17.8h6l1.5 3.4H7.5L9 17.8z" fill="${ink2}"/>
        <path d="M5 21.2h14" stroke="${ink}" stroke-width="1.6" stroke-linecap="square"/>
        <circle cx="21.5" cy="19" r=".9" fill="${red}"/><circle cx="2.2" cy="2" r=".8" fill="${ink}"/>
      </svg>`;
    case 'tasks':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 3l14-1 2 18-15 2L4 3z" fill="${wash}" stroke="${ink}" stroke-width="1.5"/>
        <path d="M4 3l14-1-.4 4.2-13.2.8L4 3z" fill="${ink}"/>
        <path d="M7.5 10.5l1.6 1.6 3.2-3.4" stroke="${teal}" stroke-width="2" stroke-linecap="square"/>
        <path d="M13.5 10.2h4" stroke="${ink}" stroke-width="1.6"/>
        <path d="M7.5 15l1.5 1.4 2.8-2.8" stroke="${red}" stroke-width="2" stroke-linecap="square"/>
        <path d="M13.4 15h3.8" stroke="${ink2}" stroke-width="1.6"/>
        <path d="M19.5 4.2l2.6-1-3.2 11.4-2.1 1.6.4-2.6 2.3-9.4z" fill="${ochre}" stroke="${ink}" stroke-width=".9"/>
        <circle cx="18.2" cy="19.5" r="1.2" fill="${red}"/>
      </svg>`;
    case 'docs':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 2.8h9.5l5 5V21l-14.5.8V2.8z" fill="${paper}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M14.5 2.8l5 5h-5v-5z" fill="${ink}"/>
        <path d="M3 6.2l2-.6v15.4l11.5-.6-.4 1.8H3V6.2z" fill="${slate}" opacity=".85"/>
        <path d="M8 10.5h7.5M8 13.8h8.5M8 17.1h5.2" stroke="${ink}" stroke-width="1.5" stroke-linecap="square"/>
        <rect x="7.8" y="6.2" width="4.4" height="2.4" fill="${red}"/>
        <path d="M14.4 16.2l2.6-.2-.2 2.8-2.4-.2v-2.4z" fill="${ochre}"/>
      </svg>`;
    case 'dashboard':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2.5 3.5l8.8-1V11l-8.8.6V3.5z" fill="${ink}"/>
        <path d="M12.8 2.4l8.7 1v5.8l-8.7.6V2.4z" fill="${red}"/>
        <path d="M2.5 13l8.8-.6v8.8l-8.8-.8V13z" fill="${teal}"/>
        <path d="M12.8 11.2l8.7-.6v10l-8.7 1V11.2z" fill="${paper}" stroke="${ink}" stroke-width="1.5"/>
        <path d="M15 18.6v-3.2M17.4 18.6v-5.2M19.8 18.6v-2" stroke="${ochre}" stroke-width="1.7"/>
        <path d="M4.6 5.5l4.2 3.2M8.8 5.5L4.6 8.7" stroke="${paper}" stroke-width="1.3" opacity=".85"/>
        <circle cx="17.2" cy="5.8" r="1.4" fill="${paper}"/>
        <circle cx="6.8" cy="17" r="1.9" fill="${paper}" opacity=".9"/>
        <circle cx="6.8" cy="17" r=".8" fill="${ink}"/>
      </svg>`;
    case 'vehicles':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 15.5l4-5 6-2 7 1.2 3 4.8-2 2.5H4l-2-1.5z" fill="${ink}"/>
        <path d="M7.5 10.2l3.8-4.2h4.2l2.2 3.6-10.2.6z" fill="${slate}"/>
        <path d="M15 6.8l7-1.6.4 2-6.8 1.6-.6-2z" fill="${ink2}"/>
        <rect x="9.5" y="7.4" width="3.8" height="1.8" fill="${red}"/>
        <path d="M4.2 13.4h4.5l1.2 1.2" stroke="${paper}" stroke-width="1.2" opacity=".85"/>
        <circle cx="7" cy="17.5" r="3" fill="${paper}" stroke="${ink}" stroke-width="1.8"/>
        <circle cx="7" cy="17.5" r="1.1" fill="${ochre}"/>
        <circle cx="17.5" cy="17.5" r="3" fill="${paper}" stroke="${ink}" stroke-width="1.8"/>
        <circle cx="17.5" cy="17.5" r="1.1" fill="${teal}"/>
        <path d="M1 21h22" stroke="${ink}" stroke-width="1.2" stroke-dasharray="3 2" opacity=".5"/>
      </svg>`;
    case 'maintenance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M15.8 3.2a5.2 5.2 0 0 0-4.9 6.8L3.2 17.6l3.2 3.2 7.6-7.7a5.2 5.2 0 0 0 6.8-4.9l-3.2 3.2-2.8-2.8 3.2-3.2a5 5 0 0 0-2.2-2.2z" fill="${ink}"/>
        <path d="M5.2 17.2l6.2-6.2 1.6 1.6-6.2 6.2-1.6-1.6z" fill="${paper}" opacity=".85"/>
        <path d="M16.2 14.5l5.4 5.4-2.2 2.2-5.4-5.4 2.2-2.2z" fill="${ochre}" stroke="${ink}" stroke-width="1.1"/>
        <path d="M4.2 4.4l4.6 4.6-1.8 1.8-4.6-4.6 1.8-1.8z" fill="${teal}"/>
        <circle cx="19" cy="5" r="1.6" fill="${red}"/>
        <path d="M2 12l2.2-.8M19.8 11.4l2.4-.6" stroke="${red}" stroke-width="1.3"/>
      </svg>`;
    case 'procurement':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.5 2.5h13v19l-2.2-1.6-2.2 1.6-2.1-1.6-2.1 1.6-2.2-1.6-2.2 1.6v-19z" fill="${paper}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M4.5 2.5h13V6h-13V2.5z" fill="${ink}"/>
        <path d="M7.5 9.2h7M7.5 12.6h5.5M7.5 16h3.5" stroke="${ink2}" stroke-width="1.6" stroke-linecap="square"/>
        <path d="M13.8 11.8l5.8-1.4 2.4 5.2-5.6 2.8-3.8-2.2 1.2-4.4z" fill="${red}" stroke="${ink}" stroke-width="1.1"/>
        <circle cx="16.2" cy="14" r="1.2" fill="${paper}"/>
        <rect x="6.8" y="3.6" width="3.5" height="1.2" fill="${gold}"/>
      </svg>`;
    case 'progress':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2.5 4h5v16h-5V4z" fill="${ink}"/>
        <path d="M9.5 4h5v12h-5V4z" fill="${teal}"/>
        <path d="M16.5 4h5v7.5h-5V4z" fill="${red}"/>
        <path d="M4 7.5h2M4 11h2M4 14.5h2M11 7.5h2M11 11h2M18 7.5h2" stroke="${paper}" stroke-width="1.4"/>
        <path d="M15.8 16.2l3.8-1.8 1.6 3.8-3.8 1.8-1.6-3.8z" fill="${ochre}" stroke="${ink}" stroke-width="1"/>
        <path d="M2.5 21.5l19-1.2" stroke="${ink}" stroke-width="1.3" opacity=".6"/>
        <circle cx="19" cy="13.8" r="1" fill="${gold}"/>
      </svg>`;
    case 'finance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M3 6.2L19 4l2.2 2v12.8L3 20V6.2z" fill="${ink}"/>
        <path d="M5.2 4.5l12.4-2.2 1 3.4-13.4.5V4.5z" fill="${gold}"/>
        <path d="M14.2 10.6h7.2v5.2h-7.2l-2-2.6 2-2.6z" fill="${red}" stroke="${paper}" stroke-width=".9"/>
        <circle cx="16.4" cy="13.2" r="1.2" fill="${paper}"/>
        <path d="M5.6 10.2h5.2M5.6 13.8h3.6" stroke="${paper}" stroke-width="1.4" opacity=".8"/>
        <path d="M5.6 17h10" stroke="${teal}" stroke-width="1.3"/>
      </svg>`;
    case 'members':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 19.8c0-3.2 2.4-5.2 5.8-5.2s5.8 2 5.8 5.2H5z" fill="${ink}"/>
        <path d="M8 7.5L10.8 4l2.8 3.5-1.2 4.2H9.2L8 7.5z" fill="${paper}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M15.4 12.6c2.6-.2 5 1.4 5.4 4.6h-3.8c-.2-1.8-.8-3.4-1.6-4.6z" fill="${teal}"/>
        <circle cx="17.2" cy="8.4" r="2.6" fill="${ochre}" stroke="${ink}" stroke-width="1.3"/>
        <path d="M3.2 17.2c.2-2.4 1.6-3.8 3.6-4.2" stroke="${slate}" stroke-width="1.8"/>
        <circle cx="5.2" cy="9.4" r="2" fill="${slate}"/>
        <path d="M9.6 15.8l1.2 2.2 1.2-2.2" fill="${red}"/>
        <circle cx="10.8" cy="7.9" r=".9" fill="${red}"/>
      </svg>`;
    case 'manufacturers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2.5 20.5V10.8l6.2 3.2v-3.2l6.2 3.2V5h5.8l.8 15.5H2.5z" fill="${ink}"/>
        <path d="M14.9 5h5.8l.2 2.8h-6V5z" fill="${red}"/>
        <rect x="5" y="15.2" width="2.8" height="3" fill="${paper}"/>
        <rect x="9.8" y="15.2" width="2.8" height="3" fill="${gold}"/>
        <rect x="14.6" y="15.2" width="2.8" height="3" fill="${teal}"/>
        <path d="M15.2 2.8c1.4-.9 2.6-.3 3.4-.9M18 3.6c1-.8 2.1-.6 2.8-1.4" stroke="${ink2}" stroke-width="1.3" stroke-linecap="square"/>
        <path d="M2.5 20.5h19" stroke="${ochre}" stroke-width="1.4"/>
      </svg>`;
    case 'sponsors':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.4l7.8 3.6-.8 8.2L12 21.6l-7-7.4-.8-8.2L12 2.4z" fill="${ink}"/>
        <path d="M12 4.6l5.8 2.7-.6 6.2L12 19l-5.2-5.5-.6-6.2L12 4.6z" fill="${gold}"/>
        <path d="M12 6.8l1.6 3.2 3.5.5-2.6 2.4.6 3.5L12 14.8l-3.1 1.6.6-3.5L6.9 10.5l3.5-.5L12 6.8z" fill="${red}"/>
        <circle cx="12" cy="11.8" r="1.2" fill="${paper}"/>
        <path d="M2.5 19.2l3.8-2.2M21.5 19.2l-3.8-2.2" stroke="${teal}" stroke-width="1.6"/>
      </svg>`;
    case 'printers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5.5 3h13l1.2 4.2H4.3L5.5 3z" fill="${ink}"/>
        <path d="M4.5 7.2h15v9.8h-15V7.2z" fill="${paper}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M10.4 7.2h3.2v3.6L12 13l-1.6-2.2V7.2z" fill="${ochre}" stroke="${ink}" stroke-width="1"/>
        <path d="M7.5 14.5h9l-1.2-2h-6.6l-1.2 2z" fill="${teal}"/>
        <path d="M6.5 17h11v4h-11v-4z" fill="${ink2}"/>
        <rect x="8.8" y="18.3" width="6.4" height="1.5" fill="${red}"/>
        <path d="M16.5 4.8h1.5" stroke="${gold}" stroke-width="1.5"/>
      </svg>`;
    case 'seasons':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 14.8l9.2-4.2-9.2-4.2L2.8 10.6 12 14.8z" fill="${teal}" stroke="${ink}" stroke-width="1.2"/>
        <path d="M12 10.6l9.2-4.2L12 2.2 2.8 6.4l9.2 4.2z" fill="${ink}"/>
        <path d="M3.2 14.8l8.8 4 8.8-4" stroke="${red}" stroke-width="2" stroke-linecap="square"/>
        <path d="M3.2 18.6l8.8 3.6 8.8-3.6" stroke="${ochre}" stroke-width="1.8" stroke-linecap="square"/>
        <path d="M12 4.2l3.8 1.8L12 7.8 8.2 6 12 4.2z" fill="${gold}"/>
        <circle cx="20.6" cy="4.2" r="1.1" fill="${red}"/>
      </svg>`;
    case 'settings':
    default:
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M10.2 2.4h3.6l.6 2.8 2.4 1 2.5-1.5 2.5 2.5-1.5 2.5 1 2.4 2.7.6v3.6l-2.7.6-1 2.4 1.5 2.5-2.5 2.5-2.5-1.5-2.4 1-.6 2.7h-3.6l-.6-2.7-2.4-1-2.5 1.5-2.5-2.5 1.5-2.5-1-2.4-2.7-.6v-3.6l2.7-.6 1-2.4-1.5-2.5 2.5-2.5 2.5 1.5 2.4-1 .6-2.8z" fill="${ink}" transform="scale(0.86) translate(2,2)"/>
        <polygon points="12,6.2 16.8,9 16.8,15 12,17.8 7.2,15 7.2,9" fill="${paper}" stroke="${teal}" stroke-width="1.4"/>
        <polygon points="12,9.2 14.5,10.6 14.5,13.4 12,14.8 9.5,13.4 9.5,10.6" fill="${red}"/>
        <circle cx="12" cy="12" r="1.1" fill="${gold}"/>
      </svg>`;
  }
}

/* ==========================================================================
   2. CYBERPUNK · 赛博霓虹
      青 #00f0ff / 品红 #ff2a85 / 紫 #b86bff / 荧光绿 #39ff9f / 琥珀 #ffb703
   ========================================================================== */

function cpIcon(route, p) {
  const g1 = `${p}-g1`;
  const g2 = `${p}-g2`;
  const bg = `<path d="M4 2h14l4 4v14l-2 2H6l-4-4V4l2-2z" fill="rgba(8,14,32,0.88)" stroke="url(#${g1})" stroke-width="1.15"/>`;
  switch (route) {
    case 'display':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".55" stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
          <linearGradient id="${g2}" x1="5" y1="7" x2="19" y2="15" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff" stop-opacity=".38"/><stop offset="1" stop-color="#ff2a85" stop-opacity=".28"/></linearGradient>
        </defs>
        ${bg}
        <rect x="4.6" y="5.2" width="14.8" height="9.4" rx="1" fill="url(#${g2})" stroke="#00f0ff" stroke-width="1.1"/>
        <path d="M6.4 12.2l2.8-3.4 2.6 2 3.2-3.6 2.6 2" stroke="#39ff9f" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="17.2" cy="7.2" r="1.1" fill="#ff2a85"/>
        <path d="M9.5 14.8l-.8 3.2h6.6l-.8-3.2M7.2 18.4h9.6" stroke="#00f0ff" stroke-width="1.3"/>
      </svg>`;
    case 'tasks':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#39ff9f"/><stop offset="1" stop-color="#00f0ff"/></linearGradient>
        </defs>
        ${bg}
        <path d="M6.2 8.2l1.8 1.8 3.4-3.4" stroke="#39ff9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M13 8.4h5.4" stroke="#00f0ff" stroke-width="1.5"/>
        <path d="M6.2 13.6l1.8 1.8 3.4-3.4" stroke="#ff2a85" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M13 13.8h5.4" stroke="#b86bff" stroke-width="1.5"/>
        <path d="M6.6 18h11.2" stroke="#ffb703" stroke-width="1.3" stroke-dasharray="2.5 2"/>
      </svg>`;
    case 'docs':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#b86bff"/><stop offset="1" stop-color="#00f0ff"/></linearGradient>
        </defs>
        ${bg}
        <path d="M6.8 4.8h7.2l3.4 3.4V19H6.8V4.8z" fill="rgba(184,107,255,0.22)" stroke="#b86bff" stroke-width="1.2"/>
        <path d="M14 4.8v3.4h3.4" stroke="#00f0ff" stroke-width="1.2"/>
        <path d="M9.2 10.6h5.8M9.2 13.4h5.8M9.2 16.2h3.6" stroke="#00f0ff" stroke-width="1.2"/>
        <rect x="9" y="7" width="3" height="1.8" fill="#ffb703"/>
        <circle cx="15.4" cy="16.2" r="1" fill="#ff2a85"/>
      </svg>`;
    case 'dashboard':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".5" stop-color="#39ff9f"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
        </defs>
        ${bg}
        <rect x="5" y="5" width="6.2" height="6.2" fill="rgba(0,240,255,0.25)" stroke="#00f0ff" stroke-width="1.15"/>
        <rect x="12.8" y="5" width="6.2" height="4.2" fill="rgba(255,42,133,0.3)" stroke="#ff2a85" stroke-width="1.15"/>
        <rect x="5" y="12.8" width="6.2" height="6.2" fill="rgba(57,255,159,0.25)" stroke="#39ff9f" stroke-width="1.15"/>
        <rect x="12.8" y="10.8" width="6.2" height="8.2" fill="rgba(184,107,255,0.25)" stroke="#b86bff" stroke-width="1.15"/>
        <path d="M14.5 17v-2.6M16.2 17v-4M17.8 17v-1.8" stroke="#ffb703" stroke-width="1.3"/>
      </svg>`;
    case 'vehicles':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="4" x2="22" y2="20" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
        </defs>
        ${bg}
        <path d="M4.2 14.5l2.8-3.6h9.6l3.2 3.6-1.4 2H5.6l-1.4-2z" fill="rgba(0,240,255,0.22)" stroke="#00f0ff" stroke-width="1.2"/>
        <path d="M8.5 10.6l2-3h4l1.4 3" fill="rgba(184,107,255,0.3)" stroke="#b86bff" stroke-width="1.1"/>
        <path d="M15.2 8.2h4.4" stroke="#ff2a85" stroke-width="1.6"/>
        <circle cx="8" cy="17.2" r="2.2" fill="#050812" stroke="#39ff9f" stroke-width="1.4"/>
        <circle cx="16" cy="17.2" r="2.2" fill="#050812" stroke="#39ff9f" stroke-width="1.4"/>
        <circle cx="12" cy="9.2" r="1" fill="#ffb703"/>
      </svg>`;
    case 'maintenance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#ffb703"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
        </defs>
        ${bg}
        <path d="M15.4 5a3.8 3.8 0 0 0-3.7 4.9L6 15.6l2.4 2.4 5.7-5.7a3.8 3.8 0 0 0 4.9-3.7l-2.3 2.3-2-2 2.3-2.3A3.8 3.8 0 0 0 15.4 5z" fill="rgba(0,240,255,0.28)" stroke="#00f0ff" stroke-width="1.2"/>
        <path d="M14.2 14.2l4.4 4.4-1.6 1.6-4.4-4.4" stroke="#ffb703" stroke-width="1.4"/>
        <circle cx="7.4" cy="7.4" r="1.7" stroke="#ff2a85" stroke-width="1.2" fill="rgba(255,42,133,0.25)"/>
      </svg>`;
    case 'procurement':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#ff2a85"/><stop offset="1" stop-color="#ffb703"/></linearGradient>
        </defs>
        ${bg}
        <path d="M6 5h9v14l-2-1.4-2.5 1.4L8 17.6 6 19V5z" fill="rgba(255,42,133,0.18)" stroke="#ff2a85" stroke-width="1.2"/>
        <path d="M8.2 8.8h4.6M8.2 11.6h4.2M8.2 14.4h2.6" stroke="#00f0ff" stroke-width="1.2"/>
        <polygon points="15.2,11.2 19.6,12.2 18.8,17.2 14.2,15.6" fill="rgba(255,183,3,0.34)" stroke="#ffb703" stroke-width="1.2"/>
        <circle cx="16.8" cy="14" r=".9" fill="#39ff9f"/>
      </svg>`;
    case 'progress':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset="1" stop-color="#39ff9f"/></linearGradient>
        </defs>
        ${bg}
        <rect x="5" y="5.5" width="3.8" height="12.5" rx=".8" fill="rgba(0,240,255,0.32)" stroke="#00f0ff" stroke-width="1.15"/>
        <rect x="10.1" y="5.5" width="3.8" height="9.2" rx=".8" fill="rgba(184,107,255,0.36)" stroke="#b86bff" stroke-width="1.15"/>
        <rect x="15.2" y="5.5" width="3.8" height="6" rx=".8" fill="rgba(57,255,159,0.36)" stroke="#39ff9f" stroke-width="1.15"/>
        <path d="M15.2 15.2l3.8 0" stroke="#ffb703" stroke-width="1.6"/>
        <circle cx="17.1" cy="17.5" r="1.1" fill="#ff2a85"/>
      </svg>`;
    case 'finance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#39ff9f"/><stop offset="1" stop-color="#ffb703"/></linearGradient>
        </defs>
        ${bg}
        <rect x="4.5" y="6.8" width="15" height="11" rx="1.2" fill="rgba(57,255,159,0.16)" stroke="#39ff9f" stroke-width="1.2"/>
        <path d="M13.5 10.2h6.2v4.4h-6.2l-1.5-2.2 1.5-2.2z" fill="rgba(255,183,3,0.3)" stroke="#ffb703" stroke-width="1.1"/>
        <circle cx="15.4" cy="12.4" r="1.1" fill="#00f0ff"/>
        <path d="M7 10.6h3.8M7 14h2.5" stroke="#ff2a85" stroke-width="1.3"/>
      </svg>`;
    case 'members':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
        </defs>
        ${bg}
        <circle cx="12" cy="8.6" r="2.9" fill="rgba(0,240,255,0.28)" stroke="#00f0ff" stroke-width="1.2"/>
        <path d="M6.8 18.2c0-2.8 2.3-4.6 5.2-4.6s5.2 1.8 5.2 4.6" fill="rgba(184,107,255,0.26)" stroke="#b86bff" stroke-width="1.25"/>
        <circle cx="17.2" cy="9.8" r="1.8" stroke="#ff2a85" stroke-width="1.15" fill="rgba(255,42,133,0.25)"/>
        <circle cx="6.8" cy="9.8" r="1.8" stroke="#39ff9f" stroke-width="1.15" fill="rgba(57,255,159,0.22)"/>
      </svg>`;
    case 'manufacturers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#ffb703"/><stop offset="1" stop-color="#00f0ff"/></linearGradient>
        </defs>
        ${bg}
        <path d="M4.5 18.5V10.5l4.6 2.8v-2.8l4.6 2.8V6.2h5.2v12.3H4.5z" fill="rgba(0,240,255,0.18)" stroke="#00f0ff" stroke-width="1.2"/>
        <rect x="6.5" y="14.6" width="2.2" height="2.2" fill="#ffb703"/>
        <rect x="10.8" y="14.6" width="2.2" height="2.2" fill="#39ff9f"/>
        <rect x="15.1" y="14.6" width="2.2" height="2.2" fill="#ff2a85"/>
        <path d="M14.2 6.2h4.7v2h-4.7z" fill="#ff2a85"/>
      </svg>`;
    case 'sponsors':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#ffb703"/><stop offset=".5" stop-color="#ff2a85"/><stop offset="1" stop-color="#b86bff"/></linearGradient>
        </defs>
        ${bg}
        <polygon points="12,4.4 18.5,8.2 18.5,14.8 12,19.6 5.5,14.8 5.5,8.2" fill="rgba(255,183,3,0.18)" stroke="#ffb703" stroke-width="1.2"/>
        <path d="M12 7.2l1.4 2.8 3.2.5-2.3 2.2.5 3.1L12 14.3l-2.8 1.5.5-3.1-2.3-2.2 3.2-.5L12 7.2z" fill="#ff2a85" stroke="#00f0ff" stroke-width=".6"/>
      </svg>`;
    case 'printers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset="1" stop-color="#b86bff"/></linearGradient>
        </defs>
        ${bg}
        <rect x="5.5" y="5" width="13" height="10.8" fill="rgba(0,240,255,0.1)" stroke="#00f0ff" stroke-width="1.15"/>
        <path d="M10.6 5h2.8v3.6L12 10.6l-1.4-2V5z" fill="#ffb703"/>
        <path d="M8.4 13.6h7.2l-1.4-1.8H9.8l-1.4 1.8z" fill="#39ff9f"/>
        <rect x="6.5" y="16.5" width="11" height="2.6" fill="rgba(255,42,133,0.3)" stroke="#ff2a85" stroke-width="1"/>
      </svg>`;
    case 'seasons':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#b86bff"/><stop offset="1" stop-color="#39ff9f"/></linearGradient>
        </defs>
        ${bg}
        <polygon points="12,4.4 19,8 12,11.6 5,8" fill="rgba(0,240,255,0.34)" stroke="#00f0ff" stroke-width="1.15"/>
        <path d="M5.4 12L12 15.4l6.6-3.4" stroke="#ff2a85" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M5.4 15.8L12 19.2l6.6-3.4" stroke="#39ff9f" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="12" cy="8" r="1.1" fill="#ffb703"/>
      </svg>`;
    case 'settings':
    default:
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".5" stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
        </defs>
        ${bg}
        <polygon points="12,5 18,8.5 18,15.5 12,19 6,15.5 6,8.5" fill="rgba(184,107,255,0.22)" stroke="#00f0ff" stroke-width="1.3"/>
        <polygon points="12,8 15.2,10 15.2,14 12,16 8.8,14 8.8,10" stroke="#ff2a85" stroke-width="1.1" fill="rgba(255,42,133,0.18)"/>
        <circle cx="12" cy="12" r="1.8" fill="#ffb703"/>
        <path d="M12 5v2.2M12 16.8V19" stroke="#39ff9f" stroke-width="1.3"/>
      </svg>`;
  }
}

/* ==========================================================================
   3. SKETCH · 手绘手账
      钢笔不规则描边 + 水彩/荧光笔错位涂色块 + 小涂鸦
   ========================================================================== */

function scIcon(route) {
  const pen = 'var(--sa-sc-ink, #2c2722)';
  const paper = 'var(--sa-sc-paper, #fcfaf3)';
  const yellow = '#f7d252';
  const mint = '#8cc49d';
  const coral = '#f29a8c';
  const sky = '#7bb5d1';
  const lav = '#b7a3d9';
  const peach = '#f5bc87';

  switch (route) {
    case 'display':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.5" y="4.8" width="18" height="12" rx="2.2" fill="${sky}" opacity=".55" transform="rotate(1.6 12 11)"/>
        <path d="M2.8 4.6c5-.4 13-.5 18.2.2.3 3.8.2 8.2-.2 11.8-5.4.5-12.8.4-17.8-.2-.4-3.8-.4-8-.2-11.8z" fill="${paper}" stroke="${pen}" stroke-width="1.7" stroke-linejoin="round"/>
        <path d="M5.6 13.6c2.4-2.8 3.6-4.4 5.4-2.2 1.8 2.1 4.2-3.6 7-4.8" stroke="${coral}" stroke-width="2" stroke-linecap="round"/>
        <path d="M9.6 17l-.8 3.2M14.4 17l.8 3.2M6.8 20.6c3.4-.3 7-.2 10.4.1" stroke="${pen}" stroke-width="1.7" stroke-linecap="round"/>
        <circle cx="17.8" cy="7.4" r="1.4" fill="${yellow}" stroke="${pen}" stroke-width="1"/>
      </svg>`;
    case 'tasks':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="4.8" y="3.8" width="15" height="17.5" rx="2" fill="${yellow}" opacity=".45" transform="rotate(-2 12 12)"/>
        <path d="M4.2 3.4c4.8-.3 10.4-.2 15.2.3.3 5.6.2 12-.2 16.8-5 .4-10.4.2-14.8-.3-.3-5.2-.4-11.4-.2-16.8z" fill="${paper}" stroke="${pen}" stroke-width="1.65" stroke-linejoin="round"/>
        <rect x="8" y="1.8" width="7.8" height="3.2" rx="1" fill="${mint}" opacity=".85" stroke="${pen}" stroke-width="1.2"/>
        <path d="M7.2 10.4l1.6 1.5 2.8-3" stroke="#2f7d57" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M13 10.4h4M7.2 15.4l1.6 1.5 2.8-3" stroke="${pen}" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M13 15.6h3.8" stroke="${coral}" stroke-width="1.7" stroke-linecap="round"/>
      </svg>`;
    case 'docs':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M6.4 3.4l8.8-.2 4 4.2-.2 13.8-13-.4.4-17.4z" fill="${lav}" opacity=".48" transform="rotate(2 12 12)"/>
        <path d="M5.2 2.8h9l4.6 4.4V20.8H5.2V2.8z" fill="${paper}" stroke="${pen}" stroke-width="1.65" stroke-linejoin="round"/>
        <path d="M14.2 2.8c.2 1.8.2 3.2.2 4.6h4.4" stroke="${pen}" stroke-width="1.5" stroke-linejoin="round"/>
        <rect x="7.8" y="6.8" width="4.4" height="2.4" rx=".8" fill="${yellow}" opacity=".85"/>
        <path d="M7.8 11.4h7.8M7.8 14.4h7.2M7.8 17.4h4.6" stroke="${pen}" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="15.4" cy="17.4" r="1.4" fill="${coral}"/>
      </svg>`;
    case 'dashboard':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.2" y="3.4" width="8" height="8" rx="1.6" fill="${yellow}" opacity=".75" stroke="${pen}" stroke-width="1.6"/>
        <rect x="13" y="3.2" width="7.8" height="5.6" rx="1.5" fill="${coral}" opacity=".72" stroke="${pen}" stroke-width="1.6"/>
        <rect x="3.2" y="13.2" width="8" height="7.6" rx="1.6" fill="${mint}" opacity=".75" stroke="${pen}" stroke-width="1.6"/>
        <rect x="13" y="10.6" width="7.8" height="10.2" rx="1.6" fill="${sky}" opacity=".7" stroke="${pen}" stroke-width="1.6"/>
        <path d="M15.2 18v-2.8M17.2 18v-4.4M19 18v-1.8" stroke="${pen}" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="7.2" cy="7.4" r="1.4" fill="${paper}" stroke="${pen}" stroke-width="1.1"/>
      </svg>`;
    case 'vehicles':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <ellipse cx="12.5" cy="14" rx="9" ry="4.6" fill="${sky}" opacity=".4"/>
        <path d="M3 15.2l2.6-4 5.8-1.4 6.6.8 3 4-1.6 2.6H4.4L3 15.2z" fill="${paper}" stroke="${pen}" stroke-width="1.65" stroke-linejoin="round"/>
        <path d="M7.6 10.6l2.4-3.6h4.2l1.8 3.2" fill="${peach}" opacity=".75" stroke="${pen}" stroke-width="1.45" stroke-linejoin="round"/>
        <path d="M15 8l6.2-1.2" stroke="${pen}" stroke-width="2" stroke-linecap="round"/>
        <circle cx="7.6" cy="17.4" r="2.7" fill="${mint}" stroke="${pen}" stroke-width="1.6"/>
        <circle cx="16.8" cy="17.4" r="2.7" fill="${yellow}" stroke="${pen}" stroke-width="1.6"/>
        <path d="M2 21c6-.5 14 .4 20-.3" stroke="${coral}" stroke-width="1.3" stroke-dasharray="2.5 2.5" stroke-linecap="round"/>
      </svg>`;
    case 'maintenance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="14.5" cy="9.5" r="6" fill="${peach}" opacity=".42"/>
        <path d="M15.6 3.5a4.8 4.8 0 0 0-4.4 6.6l-7 7.1 2.8 2.8 7.1-7a4.8 4.8 0 0 0 6.6-4.4l-2.9 2.9-2.5-2.5 2.9-2.9a4.8 4.8 0 0 0-2.6-2.6z" fill="${sky}" opacity=".72" stroke="${pen}" stroke-width="1.6" stroke-linejoin="round"/>
        <path d="M14.2 14.4l4.8 4.8" stroke="${coral}" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M14.2 14.4l4.8 4.8" stroke="${pen}" stroke-width="1.2" stroke-linecap="round"/>
        <circle cx="6.2" cy="6.4" r="2" fill="${yellow}" stroke="${pen}" stroke-width="1.3"/>
      </svg>`;
    case 'procurement':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5.2 3.4l12 .2-.2 17.6-2.2-1.6-2.2 1.6-2.2-1.6-2.2 1.6-2.8-1.6V3.4z" fill="${paper}" stroke="${pen}" stroke-width="1.6" stroke-linejoin="round"/>
        <rect x="6.5" y="4.8" width="9.4" height="2.6" rx=".6" fill="${mint}" opacity=".75"/>
        <path d="M7.8 10h6M7.8 13h4.5M7.8 16h3" stroke="${pen}" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M14 12.2l5.2-1.2 1.8 4.8-5 2.4-2.8-2.2.8-3.8z" fill="${coral}" opacity=".85" stroke="${pen}" stroke-width="1.4" stroke-linejoin="round"/>
        <circle cx="16.4" cy="14" r=".9" fill="${paper}"/>
      </svg>`;
    case 'progress':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="4.8" height="15.5" rx="1.4" fill="${lav}" opacity=".82" stroke="${pen}" stroke-width="1.55" transform="rotate(-2 5 12)"/>
        <rect x="9.6" y="3.8" width="4.8" height="12.2" rx="1.4" fill="${yellow}" opacity=".85" stroke="${pen}" stroke-width="1.55"/>
        <rect x="16.2" y="4.2" width="4.8" height="8" rx="1.4" fill="${mint}" opacity=".85" stroke="${pen}" stroke-width="1.55" transform="rotate(2 18 8)"/>
        <path d="M15.4 16.4l1.8 1.6 3.6-3.6" stroke="${coral}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M2.8 21.2c6-.3 13 .2 18.6-.2" stroke="${pen}" stroke-width="1.4" stroke-dasharray="3 2" stroke-linecap="round"/>
      </svg>`;
    case 'finance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.8 5.2l13-2.2.8 3.6-13.8.6V5.2z" fill="${yellow}" opacity=".88" stroke="${pen}" stroke-width="1.4" stroke-linejoin="round"/>
        <rect x="3" y="6.8" width="17.8" height="12.8" rx="2.2" fill="${peach}" opacity=".75" stroke="${pen}" stroke-width="1.65"/>
        <rect x="13.4" y="10.6" width="8.2" height="5" rx="1.4" fill="${mint}" stroke="${pen}" stroke-width="1.45"/>
        <circle cx="15.8" cy="13.1" r="1.2" fill="${paper}" stroke="${pen}" stroke-width="1"/>
        <path d="M6.4 11h4M6.4 14.5h3" stroke="${pen}" stroke-width="1.4" stroke-linecap="round"/>
      </svg>`;
    case 'members':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="8.2" r="3.4" fill="${yellow}" opacity=".85" stroke="${pen}" stroke-width="1.6"/>
        <path d="M5.6 19.8c.4-3.4 2.8-5.4 6.4-5.4s6 2 6.4 5.4" fill="${sky}" opacity=".75" stroke="${pen}" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="18" cy="9.6" r="2.2" fill="${coral}" opacity=".82" stroke="${pen}" stroke-width="1.35"/>
        <circle cx="6" cy="9.6" r="2.2" fill="${mint}" opacity=".82" stroke="${pen}" stroke-width="1.35"/>
        <circle cx="10.8" cy="8" r=".7" fill="${pen}"/><circle cx="13.2" cy="8" r=".7" fill="${pen}"/>
      </svg>`;
    case 'manufacturers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M3 20v-9.4l5.8 3.4v-3.4l5.8 3.4V5.6h6v14.4H3z" fill="${peach}" opacity=".68" stroke="${pen}" stroke-width="1.6" stroke-linejoin="round"/>
        <rect x="5.4" y="15" width="2.8" height="2.8" rx=".5" fill="${sky}" stroke="${pen}" stroke-width="1.15"/>
        <rect x="10.4" y="15" width="2.8" height="2.8" rx=".5" fill="${yellow}" stroke="${pen}" stroke-width="1.15"/>
        <rect x="15.4" y="15" width="2.8" height="2.8" rx=".5" fill="${mint}" stroke="${pen}" stroke-width="1.15"/>
        <path d="M16 4c1-.8 2.2-.2 2.8-1M18.6 4.4c.8-.7 1.8-.3 2.4-1.2" stroke="${coral}" stroke-width="1.5" stroke-linecap="round"/>
      </svg>`;
    case 'sponsors':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.8l7.4 3.4-.6 8L12 21.2l-6.8-7-.6-8L12 2.8z" fill="${mint}" opacity=".65" stroke="${pen}" stroke-width="1.6" stroke-linejoin="round"/>
        <path d="M12 6.6l1.7 3.4 3.7.6-2.7 2.6.6 3.7-3.3-1.8-3.3 1.8.6-3.7-2.7-2.6 3.7-.6L12 6.6z" fill="${yellow}" stroke="${pen}" stroke-width="1.3" stroke-linejoin="round"/>
        <circle cx="12" cy="12" r="1.2" fill="${coral}"/>
      </svg>`;
    case 'printers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="4.5" y="4" width="15" height="12.2" rx="1.6" fill="${paper}" stroke="${pen}" stroke-width="1.6"/>
        <rect x="5.5" y="4.8" width="13" height="2.6" rx=".6" fill="${sky}" opacity=".75"/>
        <path d="M10.4 7.4h3.2v3.2L12 12.6l-1.6-2V7.4z" fill="${yellow}" stroke="${pen}" stroke-width="1.25" stroke-linejoin="round"/>
        <path d="M7.8 14.4h8.4l-1.4-1.8H9.2l-1.4 1.8z" fill="${coral}" opacity=".82"/>
        <rect x="5.8" y="16.6" width="12.4" height="3.6" rx="1" fill="${mint}" opacity=".78" stroke="${pen}" stroke-width="1.45"/>
      </svg>`;
    case 'seasons':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 10.8l8.8-4L12 2.8l-8.8 4 8.8 4z" fill="${lav}" opacity=".82" stroke="${pen}" stroke-width="1.55" stroke-linejoin="round"/>
        <path d="M3.6 12l8.4 3.8 8.4-3.8" stroke="${yellow}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M3.6 12l8.4 3.8 8.4-3.8" stroke="${pen}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M3.6 16.4L12 20.2l8.4-3.8" stroke="${mint}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M3.6 16.4L12 20.2l8.4-3.8" stroke="${pen}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'settings':
    default:
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12.4" cy="12.4" r="7.2" fill="${lav}" opacity=".55"/>
        <path d="M12 3.4l2.1 1.7 2.6-.5 1 2.4 2.4 1-.5 2.6L21.3 12l-1.7 2.1.5 2.6-2.4 1-1 2.4-2.6-.5L12 21.3l-2.1-1.7-2.6.5-1-2.4-2.4-1 .5-2.6L2.7 12l1.7-2.1-.5-2.6 2.4-1 1-2.4 2.6.5L12 3.4z" fill="${paper}" stroke="${pen}" stroke-width="1.55" stroke-linejoin="round"/>
        <circle cx="12" cy="12" r="3.4" fill="${yellow}" stroke="${pen}" stroke-width="1.45"/>
        <circle cx="12" cy="12" r="1.2" fill="${coral}"/>
      </svg>`;
  }
}

/* ==========================================================================
   4. IMPASTO · 重彩工坊
      普鲁士蓝底衬 + 烫金浮雕 #f2d992/#d4aa57 + 宝石红/祖母绿/孔雀蓝/紫晶厚涂
   ========================================================================== */

function imIcon(route, p) {
  const gGold = `${p}-au`;
  const gBg = `${p}-bg`;
  const defs = `<defs>
    <linearGradient id="${gGold}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#f7e3a8"/><stop offset=".5" stop-color="#d4aa57"/><stop offset="1" stop-color="#9a7228"/></linearGradient>
    <radialGradient id="${gBg}" cx="35%" cy="28%" r="75%"><stop stop-color="#1f3454"/><stop offset="1" stop-color="#0d1729"/></radialGradient>
  </defs>
  <rect x="2" y="2" width="20" height="20" rx="4" fill="url(#${gBg})" stroke="url(#${gGold})" stroke-width="1.45"/>
  <rect x="3.8" y="3.8" width="16.4" height="16.4" rx="2.6" stroke="#f2d992" stroke-width=".55" opacity=".48"/>`;

  switch (route) {
    case 'display':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <rect x="5.2" y="6" width="13.6" height="8.8" rx="1.2" fill="#173a48" stroke="#f2d992" stroke-width="1.1"/>
        <path d="M6.8 12.6l2.8-3 2.4 1.8 3.2-3.4 2 1.6" stroke="#4ea885" stroke-width="1.7" stroke-linecap="round"/>
        <circle cx="16.8" cy="8.2" r="1.1" fill="#d94e5f"/>
        <path d="M9.4 15.2h5.2l1 2.4H8.4l1-2.4z" fill="url(#${gGold})"/>
      </svg>`;
    case 'tasks':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M6.8 9.2l1.8 1.8 3.4-3.4" stroke="#4ea885" stroke-width="1.9" stroke-linecap="round"/>
        <path d="M13 9.2h4.4" stroke="#f4ead2" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M6.8 14.6l1.8 1.8 3.4-3.4" stroke="#d94e5f" stroke-width="1.9" stroke-linecap="round"/>
        <path d="M13 14.6h4.4" stroke="#e0b760" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="6.2" cy="6.2" r=".9" fill="#f7e3a8"/>
      </svg>`;
    case 'docs':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M7.2 5.4h7l3 3V18.6H7.2V5.4z" fill="#2a3859" stroke="#f2d992" stroke-width="1.1"/>
        <path d="M14.2 5.4v3h3" fill="#d4aa57"/>
        <path d="M9.2 10.6h5.6M9.2 13.4h5.6M9.2 16h3.2" stroke="#f4ead2" stroke-width="1.2" opacity=".9"/>
        <circle cx="14.8" cy="16" r="1.6" fill="#b83242" stroke="#f2d992" stroke-width=".7"/>
      </svg>`;
    case 'dashboard':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <rect x="5.4" y="5.4" width="5.8" height="5.8" rx="1" fill="#38a8a3" stroke="#f2d992" stroke-width=".9"/>
        <rect x="12.8" y="5.4" width="5.8" height="4.2" rx="1" fill="#b83242" stroke="#f2d992" stroke-width=".9"/>
        <rect x="5.4" y="12.8" width="5.8" height="5.8" rx="1" fill="#4ea885" stroke="#f2d992" stroke-width=".9"/>
        <rect x="12.8" y="11.2" width="5.8" height="7.4" rx="1" fill="#9e7bd6" stroke="#f2d992" stroke-width=".9"/>
        <circle cx="8.3" cy="8.3" r="1.1" fill="#f7e3a8"/>
      </svg>`;
    case 'vehicles':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M5 14.4l2.4-3.2h9l2.6 3.2-1.4 2H6.4L5 14.4z" fill="#38a8a3" stroke="#f2d992" stroke-width="1"/>
        <path d="M8.6 11l1.8-2.8h3.6l1.4 2.8" fill="#b83242" stroke="#f2d992" stroke-width=".9"/>
        <path d="M15 8.8h4" stroke="#f7e3a8" stroke-width="1.5" stroke-linecap="round"/>
        <circle cx="8.4" cy="16.8" r="2.1" fill="#0e1829" stroke="#f2d992" stroke-width="1.3"/>
        <circle cx="15.8" cy="16.8" r="2.1" fill="#0e1829" stroke="#f2d992" stroke-width="1.3"/>
      </svg>`;
    case 'maintenance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M15 5.4a3.6 3.6 0 0 0-3.4 4.6l-5.2 5.2 2.4 2.4 5.2-5.2A3.6 3.6 0 0 0 18.6 9l-2.2 2.2-1.8-1.8 2.2-2.2a3.6 3.6 0 0 0-1.8-1.8z" fill="url(#${gGold})" stroke="#f7e3a8" stroke-width=".6"/>
        <path d="M14.2 14l4 4" stroke="#b83242" stroke-width="2.2" stroke-linecap="round"/>
        <circle cx="7.4" cy="7.4" r="1.6" fill="#4ea885" stroke="#f2d992" stroke-width=".8"/>
      </svg>`;
    case 'procurement':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M6.4 5.4h8.6v13.2l-1.8-1.3-2.5 1.3-2.5-1.3-1.8 1.3V5.4z" fill="#f4ead2" stroke="#d4aa57" stroke-width=".9"/>
        <path d="M8.4 8.8h4.6M8.4 11.4h4M8.4 14h2.6" stroke="#1a2942" stroke-width="1.2"/>
        <circle cx="15.8" cy="14.2" r="2.8" fill="#b83242" stroke="#f2d992" stroke-width="1"/>
        <circle cx="15.8" cy="14.2" r="1" fill="#f7e3a8"/>
      </svg>`;
    case 'progress':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <rect x="5.6" y="6" width="3.6" height="12" rx=".8" fill="#9e7bd6" stroke="#f2d992" stroke-width=".8"/>
        <rect x="10.2" y="6" width="3.6" height="9" rx=".8" fill="#38a8a3" stroke="#f2d992" stroke-width=".8"/>
        <rect x="14.8" y="6" width="3.6" height="6" rx=".8" fill="#d89238" stroke="#f2d992" stroke-width=".8"/>
        <circle cx="16.6" cy="15.8" r="1.8" fill="#4ea885" stroke="#f2d992" stroke-width=".8"/>
      </svg>`;
    case 'finance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <rect x="5.2" y="7.2" width="13.6" height="10.2" rx="1.6" fill="#6b1d28" stroke="url(#${gGold})" stroke-width="1.15"/>
        <rect x="13" y="10.4" width="6.2" height="4" rx="1" fill="url(#${gGold})"/>
        <circle cx="15.2" cy="12.4" r="1" fill="#6b1d28"/>
        <path d="M7.6 10.6h3.6M7.6 13.6h2.6" stroke="#f2d992" stroke-width="1.2"/>
      </svg>`;
    case 'members':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <circle cx="12" cy="8.8" r="2.8" fill="url(#${gGold})" stroke="#f7e3a8" stroke-width=".7"/>
        <path d="M6.8 18c.2-2.6 2.3-4.2 5.2-4.2s5 1.6 5.2 4.2" fill="#38a8a3" stroke="#f2d992" stroke-width=".95"/>
        <circle cx="16.8" cy="10" r="1.7" fill="#b83242" stroke="#f2d992" stroke-width=".7"/>
        <circle cx="7.2" cy="10" r="1.7" fill="#9e7bd6" stroke="#f2d992" stroke-width=".7"/>
      </svg>`;
    case 'manufacturers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <path d="M5.2 18V10.6l4.2 2.4v-2.4l4.2 2.4V6.4h5.2V18H5.2z" fill="#2f4a73" stroke="#f2d992" stroke-width="1"/>
        <rect x="7.2" y="14.2" width="2" height="2.2" fill="#f7e3a8"/>
        <rect x="11" y="14.2" width="2" height="2.2" fill="#4ea885"/>
        <rect x="14.8" y="14.2" width="2" height="2.2" fill="#d94e5f"/>
        <rect x="13.6" y="6.4" width="5.2" height="2" fill="#b83242"/>
      </svg>`;
    case 'sponsors':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <circle cx="12" cy="12" r="6.4" fill="#9c2836" stroke="url(#${gGold})" stroke-width="1.35"/>
        <path d="M12 7.2l1.4 3 3.2.4-2.3 2.2.6 3.2L12 14.4 9.1 16l.6-3.2-2.3-2.2 3.2-.4L12 7.2z" fill="#f7e3a8"/>
      </svg>`;
    case 'printers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <rect x="6" y="5.6" width="12" height="10" rx="1" fill="#172a45" stroke="#f2d992" stroke-width="1.1"/>
        <path d="M10.6 5.6h2.8v3.2L12 10.6l-1.4-1.8V5.6z" fill="url(#${gGold})"/>
        <path d="M8.6 13.8h6.8l-1.2-1.8H9.8l-1.2 1.8z" fill="#4ea885"/>
        <rect x="6.8" y="16" width="10.4" height="2.6" rx=".6" fill="#9c2836" stroke="#f2d992" stroke-width=".7"/>
      </svg>`;
    case 'seasons':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <polygon points="12,5 18.4,8.2 12,11.4 5.6,8.2" fill="#9e7bd6" stroke="#f2d992" stroke-width="1"/>
        <path d="M6 12.2l6 3 6-3" stroke="#38a8a3" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M6 15.6l6 3 6-3" stroke="#f2d992" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="12" cy="8.2" r="1" fill="#f7e3a8"/>
      </svg>`;
    case 'settings':
    default:
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${defs}
        <circle cx="12" cy="12" r="6" stroke="url(#${gGold})" stroke-width="2" stroke-dasharray="2.4 1.6"/>
        <circle cx="12" cy="12" r="3.4" fill="#9c2836" stroke="#f7e3a8" stroke-width="1"/>
        <circle cx="12" cy="12" r="1.2" fill="#f7e3a8"/>
      </svg>`;
  }
}

/* ==========================================================================
   5. STANDARD · 现代工作台（Linear / Notion / Raycast 精致多彩双色微图标）
   ========================================================================== */

const ST_PALETTES = {
  display: ['#eef2ff', '#6366f1', '#06b6d4'],
  tasks: ['#ecfdf5', '#10b981', '#059669'],
  docs: ['#f5f3ff', '#8b5cf6', '#a855f7'],
  dashboard: ['#eff6ff', '#3b82f6', '#06b6d4'],
  vehicles: ['#ecfeff', '#0ea5e9', '#6366f1'],
  maintenance: ['#fff7ed', '#f97316', '#f59e0b'],
  procurement: ['#fef2f2', '#f43f5e', '#fb923c'],
  progress: ['#f0f9ff', '#0284c7', '#10b981'],
  finance: ['#fffbeb', '#f59e0b', '#10b981'],
  members: ['#fdf2f8', '#ec4899', '#8b5cf6'],
  manufacturers: ['#f1f5f9', '#64748b', '#0ea5e9'],
  sponsors: ['#fefce8', '#eab308', '#f43f5e'],
  printers: ['#f0fdfa', '#14b8a6', '#3b82f6'],
  seasons: ['#f5f3ff', '#7c3aed', '#ec4899'],
  settings: ['#f1f5f9', '#475569', '#6366f1'],
};

function stIcon(route, p) {
  const [, c1, c2] = ST_PALETTES[route] || ST_PALETTES.settings;
  const g1 = `${p}-g1`;
  const g2 = `${p}-g2`;
  const frame = `<defs>
    <linearGradient id="${g1}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
    <linearGradient id="${g2}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="${c1}" stop-opacity=".18"/><stop offset="1" stop-color="${c2}" stop-opacity=".24"/></linearGradient>
  </defs>
  <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#${g2})" stroke="url(#${g1})" stroke-width=".9" stroke-opacity=".55"/>`;

  switch (route) {
    case 'display':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <rect x="5" y="6" width="14" height="9.2" rx="1.6" fill="url(#${g1})" opacity=".9"/>
        <path d="M7.2 12.2l2.4-2.8 2.2 1.8 2.8-3.2 2.2 1.8" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M9.6 17.6h4.8" stroke="url(#${g1})" stroke-width="1.6" stroke-linecap="round"/>
      </svg>`;
    case 'tasks':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <circle cx="12" cy="12" r="6.2" fill="url(#${g1})"/>
        <path d="M9.2 12.2l1.9 1.9 3.8-3.9" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'docs':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M7.2 5.4h6.8l3.2 3.2v10H7.2V5.4z" fill="url(#${g1})"/>
        <path d="M14 5.4v3.2h3.2" fill="#ffffff" opacity=".55"/>
        <path d="M9.4 11.4h5.4M9.4 14.2h5.4M9.4 16.4h3.2" stroke="#ffffff" stroke-width="1.25" stroke-linecap="round"/>
      </svg>`;
    case 'dashboard':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <rect x="5.4" y="5.4" width="6" height="6" rx="1.5" fill="url(#${g1})"/>
        <rect x="12.6" y="5.4" width="6" height="4.2" rx="1.3" fill="${c2}" opacity=".85"/>
        <rect x="5.4" y="12.6" width="6" height="6" rx="1.5" fill="${c1}" opacity=".68"/>
        <rect x="12.6" y="10.8" width="6" height="7.8" rx="1.5" fill="url(#${g1})" opacity=".92"/>
      </svg>`;
    case 'vehicles':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M5 13.8l2.2-3.2h9.6L19 13.8v2.4H5v-2.4z" fill="url(#${g1})"/>
        <path d="M8.6 10.6l1.6-2.4h3.6l1.6 2.4" fill="${c2}" opacity=".85"/>
        <circle cx="8.4" cy="16.2" r="2.1" fill="#ffffff" stroke="${c1}" stroke-width="1.5"/>
        <circle cx="15.6" cy="16.2" r="2.1" fill="#ffffff" stroke="${c2}" stroke-width="1.5"/>
      </svg>`;
    case 'maintenance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M15.4 5.2a3.7 3.7 0 0 0-3.5 4.8L6.6 15.2l2.2 2.2L14 12.2a3.7 3.7 0 0 0 4.8-3.5l-2.2 2.2-1.8-1.8L17 6.9a3.7 3.7 0 0 0-1.6-1.7z" fill="url(#${g1})"/>
        <circle cx="7.4" cy="7.4" r="1.5" fill="${c2}"/>
      </svg>`;
    case 'procurement':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M6.4 5.2h11.2v13.6l-2.2-1.5-2.2 1.5-2.2-1.5-2.2 1.5-2.4-1.5V5.2z" fill="url(#${g1})"/>
        <path d="M8.8 9.2h6.4M8.8 12h4.4M8.8 14.8h2.6" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>
      </svg>`;
    case 'progress':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <rect x="5.6" y="6" width="3.6" height="12" rx="1.2" fill="${c1}"/>
        <rect x="10.2" y="6" width="3.6" height="8.8" rx="1.2" fill="url(#${g1})"/>
        <rect x="14.8" y="6" width="3.6" height="5.6" rx="1.2" fill="${c2}"/>
        <circle cx="16.6" cy="15.4" r="1.8" fill="${c2}" opacity=".35"/>
        <circle cx="16.6" cy="15.4" r=".9" fill="${c2}"/>
      </svg>`;
    case 'finance':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <rect x="5.2" y="7" width="13.6" height="10.4" rx="2" fill="url(#${g1})"/>
        <rect x="13" y="10.4" width="6.2" height="3.6" rx="1" fill="#ffffff" opacity=".92"/>
        <circle cx="15" cy="12.2" r="1" fill="${c1}"/>
        <path d="M7.6 10.6h3.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round" opacity=".85"/>
      </svg>`;
    case 'members':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <circle cx="12" cy="8.8" r="2.9" fill="${c1}"/>
        <path d="M6.6 18.2c.3-2.9 2.4-4.6 5.4-4.6s5.1 1.7 5.4 4.6" fill="url(#${g1})"/>
        <circle cx="17.2" cy="10" r="1.8" fill="${c2}" opacity=".85"/>
        <circle cx="6.8" cy="10" r="1.8" fill="${c2}" opacity=".6"/>
      </svg>`;
    case 'manufacturers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M5 18.2v-7.4l4.4 2.4v-2.4l4.4 2.4V6.2H19v12H5z" fill="url(#${g1})"/>
        <rect x="7.2" y="14.4" width="2" height="2.2" rx=".4" fill="#ffffff"/>
        <rect x="11" y="14.4" width="2" height="2.2" rx=".4" fill="#ffffff" opacity=".9"/>
        <rect x="14.8" y="14.4" width="2" height="2.2" rx=".4" fill="#ffffff" opacity=".8"/>
      </svg>`;
    case 'sponsors':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <circle cx="12" cy="12" r="6.2" fill="url(#${g1})"/>
        <path d="M12 7.5l1.4 2.8 3.1.5-2.2 2.2.5 3.1-2.8-1.5-2.8 1.5.5-3.1-2.2-2.2 3.1-.5L12 7.5z" fill="#ffffff"/>
      </svg>`;
    case 'printers':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <rect x="5.8" y="5.6" width="12.4" height="9.4" rx="1.4" fill="url(#${g1})" opacity=".24" stroke="url(#${g1})" stroke-width="1.3"/>
        <path d="M10.4 5.6h3.2v3L12 10.6l-1.6-2v-3z" fill="${c1}"/>
        <path d="M8.6 13.4h6.8l-1.2-1.8H9.8l-1.2 1.8z" fill="${c2}"/>
        <rect x="6.4" y="16" width="11.2" height="2.8" rx="1" fill="url(#${g1})"/>
      </svg>`;
    case 'seasons':
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <polygon points="12,5.2 18.4,8.4 12,11.6 5.6,8.4" fill="url(#${g1})"/>
        <path d="M6 12.2l6 3 6-3" stroke="${c1}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M6 15.8l6 3 6-3" stroke="${c2}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'settings':
    default:
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${frame}
        <path d="M12 5.4l1.6 1.2 2-.4.8 1.9 1.9.8-.4 2 1.2 1.6-1.2 1.6.4 2-1.9.8-.8 1.9-2-.4L12 19.6l-1.6-1.2-2 .4-.8-1.9-1.9-.8.4-2L4.9 12.5l1.2-1.6-.4-2 1.9-.8.8-1.9 2 .4L12 5.4z" fill="url(#${g1})"/>
        <circle cx="12" cy="12.5" r="2.6" fill="#ffffff"/>
      </svg>`;
  }
}

/* ==========================================================================
   吉祥物（64×64）· 空态大场景（128×96）· 标题徽记（48×48）
   品牌微徽记（22×22）· 装饰分割条（640×12）· 卡片角标（24×24）
   ========================================================================== */

const BUILDERS = {
  shinkawa: {
    icon: skIcon,
    mascot(p) {
      const ink = 'var(--sa-sk-ink, #142336)';
      const ink2 = 'var(--sa-sk-ink2, #253d59)';
      const paper = 'var(--sa-sk-paper, #fbf7ee)';
      const red = 'var(--sa-sk-red, #cf242b)';
      const teal = 'var(--sa-sk-teal, #28636d)';
      const ochre = 'var(--sa-sk-ochre, #c97a2b)';
      const gold = 'var(--sa-sk-gold, #d9a441)';
      return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-armor" x1="12" y1="22" x2="52" y2="54" gradientUnits="userSpaceOnUse"><stop stop-color="${ink2}"/><stop offset="1" stop-color="${ink}"/></linearGradient>
          <linearGradient id="${p}-alert" x1="30" y1="5" x2="36" y2="26" gradientUnits="userSpaceOnUse"><stop stop-color="#ff4952"/><stop offset="1" stop-color="${red}"/></linearGradient>
        </defs>
        <path d="M8 56c16-1.5 32-1 48 0" stroke="${ink}" stroke-width="2" stroke-linecap="square" opacity=".28"/>
        <ellipse cx="32" cy="56" rx="22" ry="3.2" fill="${ink}" opacity=".14"/>
        <!-- 飘带与背甲天线 -->
        <path d="M19 31L7 25l4 6-6 3 12 2" fill="${red}" opacity=".92"/>
        <path d="M22 25l-4-11 2-.6 5 10" fill="${ink2}"/>
        <circle cx="19" cy="14" r="1.8" fill="${gold}"/>
        <!-- 机身重装切面 -->
        <path d="M14 48l6-15 15-9 17 5-4 11-9 9H28l-2-6-6 6h-6z" fill="url(#${p}-armor)"/>
        <path d="M17 36l17-12 20-2-5 11-12 3H17z" fill="${ink}"/>
        <path d="M40 24l18-4 2 2.8-19 4.5-1-3.3z" fill="${teal}"/>
        <!-- 护目镜与战术高光 -->
        <path d="M24 31l7-2.2 1.8 3.2-6.8 2L24 31z" fill="${red}"/>
        <path d="M26 31.6l3.6-1" stroke="${paper}" stroke-width="1.2"/>
        <path d="M36 33.5l4-1 1 2.8-4 1z" fill="${ochre}"/>
        <!-- 腿部装甲 -->
        <path d="M18 48l-3 7.5h7l3-7.5M38 48l2.5 7.5h6.5l-3-7.5" fill="${ink2}" stroke="${ink}" stroke-width=".9"/>
        <path d="M17 52h5M41 52h4" stroke="${gold}" stroke-width="1.3"/>
        <!-- 碎墨飞白 -->
        <circle cx="30" cy="41" r="1.2" fill="${paper}" opacity=".9"/>
        <circle cx="43" cy="36" r="1.4" fill="${paper}" opacity=".76"/>
        <circle cx="22" cy="44" r=".95" fill="${paper}" opacity=".75"/>
        <path d="M50 28l9-4M49 33l11-2M10 38l-6 2" stroke="${ink}" stroke-width="1.4" opacity=".52"/>
        <!-- 猩红警示 ! 雷达脉冲 -->
        <path d="M25 14a9 9 0 0 1 14 0" stroke="${red}" stroke-width="1.3" stroke-dasharray="2.5 2" opacity=".7"/>
        <path d="M32 5l3.6 14h-4.6L29.6 5H32z" fill="url(#${p}-alert)"/>
        <rect x="30" y="21.5" width="4.2" height="4.2" transform="rotate(-7 32 23.5)" fill="${red}"/>
        <circle cx="41" cy="11" r="1.1" fill="${red}" opacity=".85"/>
        <circle cx="23" cy="12" r=".9" fill="${ochre}"/>
      </svg>`;
    },
    empty(p) {
      const ink = 'var(--sa-sk-ink, #142336)';
      const ink2 = 'var(--sa-sk-ink2, #253d59)';
      const paper = 'var(--sa-sk-paper, #fbf7ee)';
      const wash = 'var(--sa-sk-wash, #e6dcc8)';
      const red = 'var(--sa-sk-red, #cf242b)';
      const teal = 'var(--sa-sk-teal, #28636d)';
      const ochre = 'var(--sa-sk-ochre, #c97a2b)';
      const gold = 'var(--sa-sk-gold, #d9a441)';
      return `<svg viewBox="0 0 128 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-sky" x1="12" y1="8" x2="116" y2="74" gradientUnits="userSpaceOnUse"><stop stop-color="${wash}" stop-opacity=".65"/><stop offset="1" stop-color="${teal}" stop-opacity=".14"/></linearGradient>
          <linearGradient id="${p}-mech" x1="36" y1="34" x2="94" y2="78" gradientUnits="userSpaceOnUse"><stop stop-color="${ink2}"/><stop offset="1" stop-color="${ink}"/></linearGradient>
        </defs>
        <!-- 宣纸远山墨晕背景 -->
        <rect x="10" y="10" width="108" height="72" rx="3" fill="url(#${p}-sky)"/>
        <path d="M12 68l18-18 14 10 18-22 22 18 16-12 16 24H12z" fill="${ink}" opacity=".09"/>
        <circle cx="94" cy="28" r="11" fill="${red}" opacity=".16"/>
        <circle cx="94" cy="28" r="7" fill="${red}" opacity=".85"/>
        <!-- 地平线墨痕与碎石 -->
        <path d="M8 78h112" stroke="${ink}" stroke-width="2" opacity=".32"/>
        <path d="M18 78l4-5 7 1 3 4H18zM98 78l5-4 8 1 2 3H98z" fill="${ink}" opacity=".26"/>
        <!-- 战术旗帜与标杆 -->
        <path d="M26 78V32" stroke="${ink}" stroke-width="2"/>
        <path d="M27 33l19 4-6 6 6 5-19-2V33z" fill="${teal}" stroke="${ink}" stroke-width="1"/>
        <path d="M31 38h8" stroke="${paper}" stroke-width="1.3"/>
        <circle cx="26" cy="31" r="2" fill="${gold}"/>
        <!-- 主体：蹲伏警觉哨兵机甲 -->
        <path d="M40 76l9-22 20-11 22 5-6 13-11 11H62l-3-6-8 10H40z" fill="url(#${p}-mech)"/>
        <path d="M44 55l22-14 25-3-7 14-14 4H44z" fill="${ink}"/>
        <path d="M71 40l26-5 3 3-27 5.5-2-3.5z" fill="${teal}"/>
        <path d="M51 49l9-3 2 4-9 2.5L51 49z" fill="${red}"/>
        <path d="M53 49.6l5-1.5" stroke="${paper}" stroke-width="1.2"/>
        <path d="M68 54l5-1.5 1.5 3.6-5 1.4z" fill="${ochre}"/>
        <!-- 雷达扫描与猩红 ! -->
        <path d="M53 26a14 14 0 0 1 22 0" stroke="${red}" stroke-width="1.5" stroke-dasharray="3 2.5" opacity=".72"/>
        <path d="M64 11l4 16h-5.2L61.2 11H64z" fill="${red}"/>
        <rect x="61.6" y="29.6" width="4.8" height="4.8" transform="rotate(-6 64 32)" fill="${red}"/>
        <!-- 飘落散墨与弹壳 -->
        <circle cx="54" cy="61" r="1.4" fill="${paper}" opacity=".85"/>
        <circle cx="72" cy="64" r="1.5" fill="${paper}" opacity=".72"/>
        <circle cx="48" cy="69" r="1" fill="${paper}" opacity=".7"/>
        <rect x="86" y="74" width="5" height="2.2" transform="rotate(-12 88 75)" fill="${ochre}"/>
        <path d="M98 50l14-4M96 56l12-2M34 50l-10 3" stroke="${ink}" stroke-width="1.4" opacity=".46"/>
        <path d="M22 24l3-2 3 2M106 42l3-2 3 2" stroke="${ink}" stroke-width="1.4" opacity=".5"/>
      </svg>`;
    },
    spot(p) {
      const ink = 'var(--sa-sk-ink, #142336)';
      const paper = 'var(--sa-sk-paper, #fbf7ee)';
      const red = 'var(--sa-sk-red, #cf242b)';
      const teal = 'var(--sa-sk-teal, #28636d)';
      const gold = 'var(--sa-sk-gold, #d9a441)';
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="6" y1="34" x2="42" y2="10" gradientUnits="userSpaceOnUse"><stop stop-color="${ink}"/><stop offset="1" stop-color="${teal}"/></linearGradient></defs>
        <path d="M6 34l32-16-6 11-12 2-5 6-3-5-6 2z" fill="url(#${p}-g)"/>
        <path d="M16 26l14-12 7 2-12 10H16z" fill="${ink}"/>
        <polygon points="36,8 42,14 36,20 30,14" stroke="${red}" stroke-width="1.9" fill="none"/>
        <circle cx="36" cy="14" r="2" fill="${red}"/>
        <path d="M5 38l16-6M7 42l10-4" stroke="${ink}" stroke-width="1.4" opacity=".48"/>
        <circle cx="24" cy="24" r="1.2" fill="${paper}" opacity=".85"/>
        <rect x="28" y="34" width="6" height="2" transform="rotate(-10 31 35)" fill="${gold}"/>
      </svg>`;
    },
    brand() {
      const ink = 'var(--sa-sk-ink, #142336)';
      const red = 'var(--sa-sk-red, #cf242b)';
      const gold = 'var(--sa-sk-gold, #d9a441)';
      return `<svg viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <polygon points="11,1 20,6 20,16 11,21 2,16 2,6" fill="${ink}" stroke="${red}" stroke-width="1.4"/>
        <path d="M11 5l1.6 7H9.4L11 5z" fill="${red}"/>
        <circle cx="11" cy="15.2" r="1.6" fill="${gold}"/>
      </svg>`;
    },
    divider(p) {
      const ink = 'var(--sa-sk-ink, #142336)';
      const red = 'var(--sa-sk-red, #cf242b)';
      const teal = 'var(--sa-sk-teal, #28636d)';
      const gold = 'var(--sa-sk-gold, #d9a441)';
      return `<svg viewBox="0 0 640 12" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-l" x1="0" y1="6" x2="640" y2="6" gradientUnits="userSpaceOnUse"><stop stop-color="${red}"/><stop offset=".24" stop-color="${ink}"/><stop offset=".75" stop-color="${teal}" stop-opacity=".45"/><stop offset="1" stop-color="${ink}" stop-opacity="0"/></linearGradient></defs>
        <path d="M0 6h640" stroke="url(#${p}-l)" stroke-width="1.8"/>
        <polygon points="0,3 34,3 40,6 34,9 0,9" fill="${red}"/>
        <rect x="46" y="4" width="14" height="4" fill="${ink}"/>
        <rect x="65" y="4.5" width="5" height="3" fill="${gold}"/>
        <path d="M78 3l6 6M86 3l6 6" stroke="${ink}" stroke-width="1.4" opacity=".55"/>
      </svg>`;
    },
    corner() {
      const ink = 'var(--sa-sk-ink, #142336)';
      const red = 'var(--sa-sk-red, #cf242b)';
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 18V2h16" stroke="${ink}" stroke-width="2"/>
        <path d="M2 2h9L2 11V2z" fill="${red}"/>
        <circle cx="15" cy="6" r="1.2" fill="${ink}" opacity=".7"/>
      </svg>`;
    },
  },

  cyberpunk: {
    icon: cpIcon,
    mascot(p) {
      return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-hex" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".5" stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
          <radialGradient id="${p}-core" cx="50%" cy="46%" r="55%"><stop stop-color="#00f0ff" stop-opacity=".42"/><stop offset=".6" stop-color="#b86bff" stop-opacity=".22"/><stop offset="1" stop-color="#050816" stop-opacity=".92"/></radialGradient>
        </defs>
        <!-- 外六角 HUD 环 -->
        <polygon points="32,4 56,18 56,46 32,60 8,46 8,18" fill="url(#${p}-core)" stroke="url(#${p}-hex)" stroke-width="1.8"/>
        <polygon points="32,10 50,21 50,43 32,54 14,43 14,21" stroke="#ff2a85" stroke-width="1.1" stroke-dasharray="4 3" opacity=".8"/>
        <!-- 轨道光环 -->
        <ellipse cx="32" cy="34" rx="22" ry="7.5" transform="rotate(-14 32 34)" stroke="#00f0ff" stroke-width="1.2" opacity=".75"/>
        <!-- Q 版全息机甲猫头 -->
        <path d="M18 28l-2-11 10 5h12l10-5-2 11c2 4 2 12-4 16-4 3-16 3-20 0-6-4-6-12-4-16z" fill="#0b132b" stroke="#00f0ff" stroke-width="1.6"/>
        <path d="M19 20l5 2.4-4 3z" fill="#ff2a85"/><path d="M45 20l-5 2.4 4 3z" fill="#ff2a85"/>
        <!-- 发光面罩与霓虹眼睛 -->
        <rect x="19" y="28" width="26" height="10" rx="4" fill="#050a18" stroke="#b86bff" stroke-width="1.2"/>
        <ellipse cx="26" cy="33" rx="3.2" ry="2.2" fill="#00f0ff"/>
        <ellipse cx="38" cy="33" rx="3.2" ry="2.2" fill="#00f0ff"/>
        <circle cx="25.2" cy="32.2" r=".9" fill="#ffffff"/>
        <circle cx="37.2" cy="32.2" r=".9" fill="#ffffff"/>
        <path d="M29 36.4l3 1.4 3-1.4" stroke="#39ff9f" stroke-width="1.3" stroke-linecap="round"/>
        <!-- 底部推进器火花与遥测点 -->
        <path d="M24 47l2 6 2-5M36 47l2 5 2-6" stroke="#39ff9f" stroke-width="1.5" stroke-linecap="round"/>
        <circle cx="52" cy="24" r="2" fill="#ffb703"/>
        <circle cx="12" cy="40" r="1.6" fill="#39ff9f"/>
        <path d="M28 12h8" stroke="#ffb703" stroke-width="1.6"/>
      </svg>`;
    },
    empty(p) {
      return `<svg viewBox="0 0 128 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-frame" x1="18" y1="12" x2="110" y2="70" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".5" stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient>
          <linearGradient id="${p}-beam" x1="64" y1="16" x2="64" y2="78" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff" stop-opacity=".35"/><stop offset="1" stop-color="#ff2a85" stop-opacity="0"/></linearGradient>
          <linearGradient id="${p}-grid" x1="0" y1="68" x2="0" y2="94" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff" stop-opacity=".42"/><stop offset="1" stop-color="#b86bff" stop-opacity=".08"/></linearGradient>
        </defs>
        <!-- 霓虹透视网格地面 -->
        <path d="M8 92l24-22h64l24 22H8z" fill="url(#${p}-grid)" stroke="#00f0ff" stroke-width="1" opacity=".65"/>
        <path d="M20 82h88M30 75h68M46 70L34 92M64 70v22M82 70l12 22" stroke="#b86bff" stroke-width=".85" opacity=".55"/>
        <!-- 全息投影光束 -->
        <polygon points="40,68 88,68 100,20 28,20" fill="url(#${p}-beam)"/>
        <!-- 斜切全息屏 -->
        <polygon points="28,16 96,16 104,24 104,64 96,68 28,68 22,60 22,22" fill="rgba(8,14,32,0.86)" stroke="url(#${p}-frame)" stroke-width="1.6"/>
        <path d="M26 26h74" stroke="#00f0ff" stroke-width="1" stroke-dasharray="4 3" opacity=".55"/>
        <circle cx="30" cy="21" r="1.8" fill="#ff2a85"/><circle cx="36" cy="21" r="1.8" fill="#ffb703"/><circle cx="42" cy="21" r="1.8" fill="#39ff9f"/>
        <!-- 线框六角空舱 -->
        <polygon points="64,30 80,39 80,53 64,62 48,53 48,39" fill="rgba(184,107,255,0.18)" stroke="#00f0ff" stroke-width="1.5"/>
        <polygon points="64,35 75,41 75,51 64,57 53,51 53,41" stroke="#ff2a85" stroke-width="1.1" stroke-dasharray="3 2.5"/>
        <path d="M59 46h10M64 41v10" stroke="#39ff9f" stroke-width="2.2" stroke-linecap="square"/>
        <!-- 悬浮伴飞无人机与霓虹微粒 -->
        <path d="M104 34l8-4 6 4-6 4-8-4z" fill="#0b132b" stroke="#ffb703" stroke-width="1.2"/>
        <circle cx="112" cy="34" r="1.6" fill="#00f0ff"/>
        <path d="M10 38h10M10 42h6" stroke="#ff2a85" stroke-width="1.6"/>
        <circle cx="16" cy="22" r="2" fill="#39ff9f"/>
        <circle cx="112" cy="18" r="1.6" fill="#ff2a85"/>
        <circle cx="24" cy="54" r="1.4" fill="#ffb703"/>
        <text x="64" y="23.5" fill="#00f0ff" font-size="6.5" font-family="monospace" text-anchor="middle" letter-spacing="1.4">STANDBY</text>
      </svg>`;
    },
    spot(p) {
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".55" stop-color="#b86bff"/><stop offset="1" stop-color="#ff2a85"/></linearGradient></defs>
        <polygon points="24,4 42,14 42,34 24,44 6,34 6,14" fill="rgba(8,14,32,0.85)" stroke="url(#${p}-g)" stroke-width="1.8"/>
        <polygon points="24,11 36,18 36,30 24,37 12,30 12,18" stroke="#39ff9f" stroke-width="1.2" stroke-dasharray="3 2"/>
        <circle cx="24" cy="24" r="5" fill="rgba(255,42,133,0.3)" stroke="#ff2a85" stroke-width="1.6"/>
        <circle cx="24" cy="24" r="2" fill="#ffb703"/>
        <path d="M24 6v5M24 37v5" stroke="#00f0ff" stroke-width="1.6"/>
      </svg>`;
    },
    brand() {
      return `<svg viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <polygon points="11,1 20,6 20,16 11,21 2,16 2,6" fill="#081022" stroke="#00f0ff" stroke-width="1.4"/>
        <polygon points="11,5.5 15.5,11 11,16.5 6.5,11" fill="#ff2a85" stroke="#39ff9f" stroke-width=".9"/>
        <circle cx="11" cy="11" r="1.6" fill="#ffb703"/>
      </svg>`;
    },
    divider(p) {
      return `<svg viewBox="0 0 640 12" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-l" x1="0" y1="6" x2="640" y2="6" gradientUnits="userSpaceOnUse"><stop stop-color="#00f0ff"/><stop offset=".32" stop-color="#b86bff"/><stop offset=".6" stop-color="#ff2a85"/><stop offset=".85" stop-color="#39ff9f" stop-opacity=".45"/><stop offset="1" stop-color="#00f0ff" stop-opacity="0"/></linearGradient></defs>
        <path d="M0 6h640" stroke="url(#${p}-l)" stroke-width="1.6"/>
        <polygon points="0,3 44,3 52,6 44,9 0,9" fill="#00f0ff"/>
        <polygon points="56,4 74,4 78,6 74,8 56,8" fill="#ff2a85"/>
        <rect x="84" y="4.5" width="12" height="3" fill="#ffb703"/>
        <rect x="102" y="5" width="4" height="2" fill="#39ff9f"/>
      </svg>`;
    },
    corner() {
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 16V4l2-2h12" stroke="#00f0ff" stroke-width="1.8"/>
        <path d="M6 12V6h6" stroke="#ff2a85" stroke-width="1.2"/>
        <circle cx="4" cy="4" r="1.4" fill="#39ff9f"/>
      </svg>`;
    },
  },

  sketch: {
    icon: scIcon,
    mascot() {
      const pen = 'var(--sa-sc-ink, #2c2722)';
      const paper = 'var(--sa-sc-paper, #fcfaf3)';
      return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <!-- 水彩晕染底 -->
        <circle cx="32" cy="34" r="22" fill="#f7d252" opacity=".26"/>
        <circle cx="18" cy="24" r="10" fill="#7bb5d1" opacity=".24"/>
        <circle cx="48" cy="42" r="9" fill="#8cc49d" opacity=".28"/>
        <!-- 和纸胶带小角标 -->
        <rect x="14" y="14" width="16" height="5" rx="1" fill="#8cc49d" opacity=".72" transform="rotate(-14 22 16)"/>
        <!-- 灯泡天线 -->
        <path d="M32 12c1.2 3.5-1.2 6.5 0 9.5" stroke="${pen}" stroke-width="2" stroke-linecap="round"/>
        <circle cx="32" cy="9" r="4.2" fill="#f7d252" stroke="${pen}" stroke-width="1.8"/>
        <path d="M25 6l-2.2-1.6M39 6l2.2-1.6M32 2.2V3.8" stroke="#e07a5f" stroke-width="1.5" stroke-linecap="round"/>
        <!-- 手臂：左手扳手，右手铅笔 -->
        <path d="M16 32l-7-3" stroke="${pen}" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M6.5 26.5a3 3 0 0 0 3.8 3.8l2-2-3.8-3.8-2 2z" fill="#7bb5d1" stroke="${pen}" stroke-width="1.3"/>
        <path d="M48 32l7-4" stroke="${pen}" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M53.5 29l4.5-6 2.2 1.8-4.5 6-2.8.8.6-2.6z" fill="#f29a8c" stroke="${pen}" stroke-width="1.2"/>
        <!-- 机身主体 -->
        <rect x="15" y="21" width="34" height="26" rx="6" fill="${paper}" stroke="${pen}" stroke-width="2.1"/>
        <rect x="19" y="24.5" width="26" height="14" rx="4" fill="#eef4ee" stroke="${pen}" stroke-width="1.2" stroke-dasharray="3 2"/>
        <circle cx="26" cy="31.2" r="2.7" fill="${pen}"/><circle cx="25.2" cy="30.2" r=".9" fill="#ffffff"/>
        <circle cx="38" cy="31.2" r="2.7" fill="${pen}"/><circle cx="37.2" cy="30.2" r=".9" fill="#ffffff"/>
        <ellipse cx="21" cy="36.2" rx="3.2" ry="1.8" fill="#f29a8c" opacity=".88"/>
        <ellipse cx="43" cy="36.2" rx="3.2" ry="1.8" fill="#f29a8c" opacity=".88"/>
        <path d="M27.5 36.2c2.8 2.4 6.2 2.4 9 0" stroke="${pen}" stroke-width="1.8" stroke-linecap="round"/>
        <!-- 胸口贴纸心 -->
        <rect x="27" y="40.5" width="10" height="4" rx="1.2" fill="#f7d252" stroke="${pen}" stroke-width="1"/>
        <!-- 小轮子脚 -->
        <circle cx="23" cy="51.5" r="5" fill="#8cc49d" stroke="${pen}" stroke-width="1.9"/>
        <circle cx="23" cy="51.5" r="1.8" fill="${paper}" stroke="${pen}" stroke-width="1.1"/>
        <circle cx="41" cy="51.5" r="5" fill="#7bb5d1" stroke="${pen}" stroke-width="1.9"/>
        <circle cx="41" cy="51.5" r="1.8" fill="${paper}" stroke="${pen}" stroke-width="1.1"/>
        <!-- 涂鸦星花 -->
        <path d="M51 16l1 2.4 2.4 1-2.4 1-1 2.4-1-2.4-2.4-1 2.4-1 1-2.4z" fill="#b7a3d9"/>
      </svg>`;
    },
    empty() {
      const pen = 'var(--sa-sc-ink, #2c2722)';
      const paper = 'var(--sa-sc-paper, #fcfaf3)';
      return `<svg viewBox="0 0 128 96" fill="none" aria-hidden="true">
        <!-- 水彩背景晕染 -->
        <ellipse cx="48" cy="48" rx="34" ry="26" fill="#7bb5d1" opacity=".18"/>
        <ellipse cx="86" cy="52" rx="28" ry="22" fill="#f7d252" opacity=".2"/>
        <!-- 速写本页 -->
        <rect x="20" y="16" width="84" height="62" rx="4" fill="${paper}" stroke="${pen}" stroke-width="2" stroke-dasharray="6 3"/>
        <path d="M62 18v58" stroke="${pen}" stroke-width="1.2" stroke-dasharray="3 3" opacity=".45"/>
        <!-- 顶角和纸胶带 -->
        <rect x="28" y="10" width="26" height="9" rx="1" fill="#8cc49d" opacity=".72" transform="rotate(-5 41 14)"/>
        <rect x="78" y="11" width="22" height="8" rx="1" fill="#f29a8c" opacity=".68" transform="rotate(6 89 15)"/>
        <!-- 左页爆炸图齿轮与弹簧 -->
        <circle cx="42" cy="42" r="11" fill="#f7d252" opacity=".72" stroke="${pen}" stroke-width="1.8"/>
        <circle cx="42" cy="42" r="4.2" fill="${paper}" stroke="${pen}" stroke-width="1.5"/>
        <path d="M42 27v4M42 53v4M27 42h4M53 42h4" stroke="${pen}" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M30 62c4-5 6 5 10 0s6 5 10 0" stroke="#2a6f82" stroke-width="1.8" stroke-linecap="round"/>
        <!-- 右页黄色便利贴与小飞机 -->
        <rect x="71" y="29" width="24" height="22" rx="2" fill="#f7d252" stroke="${pen}" stroke-width="1.5" transform="rotate(4 83 40)"/>
        <path d="M77 39l3 3 6-6" stroke="#2f7d57" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M74 62l19-7-6 12-4-4-9-1z" fill="#b7a3d9" opacity=".82" stroke="${pen}" stroke-width="1.5" stroke-linejoin="round"/>
        <!-- 斜靠彩色铅笔 -->
        <path d="M100 72l16-30 5 2.8-16 30-5.4 3 .4-5.8z" fill="#f29a8c" stroke="${pen}" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M114 44l5 2.8" stroke="${pen}" stroke-width="1.4"/>
        <!-- 底部波浪红笔下划线与星星 -->
        <path d="M16 84c20-3 46 3 72-1s18-1 28-2" stroke="#c0392b" stroke-width="1.8" stroke-linecap="round" opacity=".72"/>
        <path d="M14 26l1.5 3.5L19 31l-3.5 1.5L14 36l-1.5-3.5L9 31l3.5-1.5L14 26z" fill="#f7d252" stroke="${pen}" stroke-width=".9"/>
        <circle cx="114" cy="24" r="2.2" fill="#8cc49d" stroke="${pen}" stroke-width="1"/>
      </svg>`;
    },
    spot() {
      const pen = 'var(--sa-sc-ink, #2c2722)';
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <circle cx="24" cy="24" r="18" fill="#f7d252" opacity=".42"/>
        <path d="M8 29l31-14-11 23-6-7-14-2z" fill="#fcfaf3" stroke="${pen}" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M22 31l17-16" stroke="#7bb5d1" stroke-width="2" stroke-linecap="round"/>
        <path d="M22 31l17-16" stroke="${pen}" stroke-width="1.1"/>
        <path d="M7 39c8 2 13-3 19-1" stroke="#c0392b" stroke-width="1.6" stroke-dasharray="3 2.5" stroke-linecap="round"/>
        <circle cx="14" cy="14" r="2.4" fill="#8cc49d" stroke="${pen}" stroke-width="1.1"/>
      </svg>`;
    },
    brand() {
      const pen = 'var(--sa-sc-ink, #2c2722)';
      return `<svg viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <circle cx="11" cy="11" r="9.2" fill="#f7d252" stroke="${pen}" stroke-width="1.6"/>
        <path d="M11 5.5l1.6 3.5 3.8.5-2.8 2.6.7 3.8L11 14l-3.3 1.9.7-3.8-2.8-2.6 3.8-.5L11 5.5z" fill="#f29a8c" stroke="${pen}" stroke-width="1"/>
      </svg>`;
    },
    divider() {
      const pen = 'var(--sa-sc-ink, #2c2722)';
      return `<svg viewBox="0 0 640 12" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <path d="M0 7c40-2 80 2 120-1s80 2 120 0 80-2 120 1 80-2 120 0 100-1 160 1" stroke="${pen}" stroke-width="1.4" stroke-dasharray="7 4" stroke-linecap="round" opacity=".55"/>
        <rect x="0" y="3" width="54" height="6" rx="1.5" fill="#f7d252" opacity=".78"/>
        <rect x="60" y="3.5" width="24" height="5" rx="1.5" fill="#8cc49d" opacity=".8"/>
        <rect x="90" y="4" width="14" height="4" rx="1.2" fill="#f29a8c" opacity=".85"/>
        <circle cx="114" cy="6" r="2.6" fill="#7bb5d1"/>
      </svg>`;
    },
    corner() {
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="1" y="5" width="18" height="7" rx="1" fill="#8cc49d" opacity=".72" transform="rotate(-24 10 8)"/>
        <path d="M3 16l2-2" stroke="#2c2722" stroke-width="1.3" stroke-linecap="round" opacity=".5"/>
      </svg>`;
    },
  },

  impasto: {
    icon: imIcon,
    mascot(p) {
      return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-gold" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse"><stop stop-color="#f7e4a8"/><stop offset=".48" stop-color="#d4aa57"/><stop offset="1" stop-color="#8e6720"/></linearGradient>
          <radialGradient id="${p}-wax" cx="38%" cy="32%" r="68%"><stop stop-color="#d64a5b"/><stop offset=".6" stop-color="#9c2836"/><stop offset="1" stop-color="#5d141d"/></radialGradient>
        </defs>
        <!-- 外圈烫金星盘与齿轮齿 -->
        <circle cx="32" cy="32" r="26" fill="rgba(16,28,48,0.82)" stroke="url(#${p}-gold)" stroke-width="2.4"/>
        <circle cx="32" cy="32" r="21" stroke="#f2d992" stroke-width="1.2" stroke-dasharray="3.2 2.4"/>
        <!-- 祖母绿橄榄枝 -->
        <path d="M12 36c-2-10 2-19 10-24M52 36c2-10-2-19-10-24" stroke="#4ea885" stroke-width="2" stroke-linecap="round"/>
        <ellipse cx="12" cy="28" rx="3" ry="1.6" transform="rotate(-38 12 28)" fill="#4ea885"/>
        <ellipse cx="52" cy="28" rx="3" ry="1.6" transform="rotate(38 52 28)" fill="#4ea885"/>
        <ellipse cx="16" cy="19" rx="2.8" ry="1.5" transform="rotate(-55 16 19)" fill="#38a8a3"/>
        <ellipse cx="48" cy="19" rx="2.8" ry="1.5" transform="rotate(55 48 19)" fill="#38a8a3"/>
        <!-- 四向宝石 -->
        <circle cx="32" cy="7.5" r="2.6" fill="#38a8a3" stroke="#f7e4a8" stroke-width="1"/>
        <circle cx="32" cy="56.5" r="2.6" fill="#9e7bd6" stroke="#f7e4a8" stroke-width="1"/>
        <!-- 中央火漆八芒罗盘 -->
        <circle cx="32" cy="32" r="14.5" fill="url(#${p}-wax)" stroke="url(#${p}-gold)" stroke-width="1.8"/>
        <polygon points="32,14 35.8,28.2 50,32 35.8,35.8 32,50 28.2,35.8 14,32 28.2,28.2" fill="url(#${p}-gold)" stroke="#5d141d" stroke-width=".7"/>
        <circle cx="32" cy="32" r="4.5" fill="#9c2836" stroke="#f7e4a8" stroke-width="1.3"/>
        <circle cx="30.8" cy="30.8" r="1.4" fill="#fff4d2"/>
      </svg>`;
    },
    empty(p) {
      return `<svg viewBox="0 0 128 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-gold" x1="16" y1="8" x2="112" y2="86" gradientUnits="userSpaceOnUse"><stop stop-color="#f7e4a8"/><stop offset=".5" stop-color="#d4aa57"/><stop offset="1" stop-color="#8c661f"/></linearGradient>
          <radialGradient id="${p}-spot" cx="50%" cy="18%" r="72%"><stop stop-color="#f2d992" stop-opacity=".28"/><stop offset=".65" stop-color="#192c4d" stop-opacity=".5"/><stop offset="1" stop-color="#0b1424" stop-opacity=".95"/></radialGradient>
          <radialGradient id="${p}-wax" cx="38%" cy="32%" r="70%"><stop stop-color="#d94f60"/><stop offset="1" stop-color="#7c1c28"/></radialGradient>
        </defs>
        <!-- 烫金油画外框 -->
        <rect x="14" y="10" width="100" height="76" rx="5" fill="url(#${p}-spot)" stroke="url(#${p}-gold)" stroke-width="3"/>
        <rect x="20" y="16" width="88" height="64" rx="2" stroke="#f2d992" stroke-width="1" opacity=".62"/>
        <!-- 四角宝石花饰 -->
        <circle cx="20" cy="16" r="3" fill="#38a8a3" stroke="#f7e4a8" stroke-width="1"/>
        <circle cx="108" cy="16" r="3" fill="#38a8a3" stroke="#f7e4a8" stroke-width="1"/>
        <circle cx="20" cy="80" r="3" fill="#9e7bd6" stroke="#f7e4a8" stroke-width="1"/>
        <circle cx="108" cy="80" r="3" fill="#9e7bd6" stroke="#f7e4a8" stroke-width="1"/>
        <!-- 天鹅绒底座 -->
        <path d="M30 68l8-12h52l8 12-4 5H34l-4-5z" fill="#6b1d28" stroke="url(#${p}-gold)" stroke-width="1.3"/>
        <!-- 羊皮卷与火漆印章 -->
        <rect x="38" y="34" width="52" height="28" rx="3" fill="#f4ead2" stroke="#c69a4b" stroke-width="1.6"/>
        <rect x="34" y="32" width="8" height="32" rx="4" fill="url(#${p}-gold)"/>
        <rect x="86" y="32" width="8" height="32" rx="4" fill="url(#${p}-gold)"/>
        <circle cx="64" cy="48" r="10.5" fill="url(#${p}-wax)" stroke="#f7e4a8" stroke-width="1.5"/>
        <path d="M64 41l2 4.2 4.6.6-3.3 3.2.8 4.6-4.1-2.2-4.1 2.2.8-4.6-3.3-3.2 4.6-.6L64 41z" fill="#f7e4a8"/>
        <!-- 羽毛笔与金箔星点 -->
        <path d="M84 36c6-12 16-14 20-16-2 10-8 16-16 19l-4-3z" fill="#4ea885" stroke="#f7e4a8" stroke-width=".9"/>
        <circle cx="48" cy="24" r="1.4" fill="#f7e4a8"/><circle cx="78" cy="22" r="1.8" fill="#d89238"/>
        <circle cx="30" cy="42" r="1.3" fill="#f2d992"/>
      </svg>`;
    },
    spot(p) {
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse"><stop stop-color="#f7e4a8"/><stop offset="1" stop-color="#a57b2a"/></linearGradient></defs>
        <circle cx="24" cy="24" r="17" fill="#9c2836" stroke="url(#${p}-g)" stroke-width="2.2"/>
        <circle cx="24" cy="24" r="12" stroke="#f7e4a8" stroke-width="1" stroke-dasharray="2.4 2"/>
        <path d="M24 14l2.4 5.2 5.7.8-4.1 4 1 5.6-5-2.7-5 2.7 1-5.6-4.1-4 5.7-.8L24 14z" fill="#f7e4a8"/>
        <path d="M9 36c2-5 5-8 8-9M39 36c-2-5-5-8-8-9" stroke="#4ea885" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    },
    brand() {
      return `<svg viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <circle cx="11" cy="11" r="9.2" fill="#9c2836" stroke="#f2d992" stroke-width="1.5"/>
        <polygon points="11,4.5 13,9 17.5,11 13,13 11,17.5 9,13 4.5,11 9,9" fill="#f7e4a8"/>
      </svg>`;
    },
    divider(p) {
      return `<svg viewBox="0 0 640 12" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-l" x1="0" y1="6" x2="640" y2="6" gradientUnits="userSpaceOnUse"><stop stop-color="#f7e4a8"/><stop offset=".28" stop-color="#d4aa57"/><stop offset=".68" stop-color="#9c2836" stop-opacity=".65"/><stop offset="1" stop-color="#d4aa57" stop-opacity="0"/></linearGradient></defs>
        <path d="M0 6h640" stroke="url(#${p}-l)" stroke-width="1.6"/>
        <polygon points="6,6 12,2 18,6 12,10" fill="#9c2836" stroke="#f2d992" stroke-width="1"/>
        <circle cx="28" cy="6" r="2.2" fill="#38a8a3" stroke="#f2d992" stroke-width=".8"/>
        <rect x="38" y="4.5" width="44" height="3" fill="#d4aa57"/>
        <polygon points="90,6 94,3 98,6 94,9" fill="#f7e4a8"/>
      </svg>`;
    },
    corner() {
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 18V2h16" stroke="#d4aa57" stroke-width="1.8"/>
        <path d="M5 12V5h7" stroke="#f2d992" stroke-width="1" opacity=".7"/>
        <polygon points="5,5 9,5 5,9" fill="#9c2836"/>
      </svg>`;
    },
  },

  standard: {
    icon: stIcon,
    mascot(p) {
      return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-shield" x1="10" y1="8" x2="54" y2="56" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset=".5" stop-color="#3b82f6"/><stop offset="1" stop-color="#06b6d4"/></linearGradient>
          <linearGradient id="${p}-inner" x1="18" y1="16" x2="46" y2="48" gradientUnits="userSpaceOnUse"><stop stop-color="#ffffff" stop-opacity=".28"/><stop offset="1" stop-color="#10b981" stop-opacity=".18"/></linearGradient>
        </defs>
        <!-- 外环轨道与节点 -->
        <circle cx="32" cy="32" r="26" stroke="#6366f1" stroke-width="1.2" stroke-dasharray="4 4" opacity=".45"/>
        <circle cx="53" cy="18" r="3" fill="#10b981"/>
        <circle cx="11" cy="44" r="2.4" fill="#f59e0b"/>
        <!-- 晶格战情盾牌 -->
        <path d="M32 7l20 8.5v16c0 12.5-8.5 21.8-20 25.5-11.5-3.7-20-13-20-25.5v-16L32 7z" fill="url(#${p}-shield)"/>
        <path d="M32 13l14 6v12c0 9.2-6 16-14 19-8-3-14-9.8-14-19V19l14-6z" fill="url(#${p}-inner)" stroke="#ffffff" stroke-width="1" stroke-opacity=".55"/>
        <!-- RM 能量 V 徽标与准星 -->
        <path d="M22 28l10 13 10-13" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="32" cy="24" r="3.6" fill="#34d399" stroke="#ffffff" stroke-width="1.4"/>
        <circle cx="48" cy="46" r="2.2" fill="#f43f5e"/>
      </svg>`;
    },
    empty(p) {
      return `<svg viewBox="0 0 128 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${p}-bg" x1="14" y1="12" x2="114" y2="82" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1" stop-opacity=".16"/><stop offset=".5" stop-color="#06b6d4" stop-opacity=".14"/><stop offset="1" stop-color="#10b981" stop-opacity=".16"/></linearGradient>
          <linearGradient id="${p}-deck" x1="28" y1="42" x2="100" y2="76" gradientUnits="userSpaceOnUse"><stop stop-color="#3b82f6"/><stop offset="1" stop-color="#6366f1"/></linearGradient>
          <linearGradient id="${p}-card1" x1="34" y1="16" x2="68" y2="48" gradientUnits="userSpaceOnUse"><stop stop-color="#0ea5e9"/><stop offset="1" stop-color="#6366f1"/></linearGradient>
          <linearGradient id="${p}-card2" x1="68" y1="22" x2="100" y2="52" gradientUnits="userSpaceOnUse"><stop stop-color="#10b981"/><stop offset="1" stop-color="#06b6d4"/></linearGradient>
        </defs>
        <!-- 柔和极光云背景 -->
        <rect x="14" y="10" width="100" height="72" rx="14" fill="url(#${p}-bg)"/>
        <circle cx="36" cy="28" r="14" fill="#8b5cf6" opacity=".16"/>
        <circle cx="94" cy="34" r="16" fill="#06b6d4" opacity=".16"/>
        <!-- 浮动数据小卡片 -->
        <g transform="rotate(-7 48 34)">
          <rect x="30" y="20" width="38" height="28" rx="6" fill="var(--sa-st-surface, #ffffff)" stroke="url(#${p}-card1)" stroke-width="1.6"/>
          <rect x="36" y="27" width="16" height="3.2" rx="1.6" fill="url(#${p}-card1)"/>
          <rect x="36" y="34" width="26" height="2.6" rx="1.3" fill="#94a3b8" opacity=".5"/>
          <rect x="36" y="40" width="18" height="2.6" rx="1.3" fill="#94a3b8" opacity=".35"/>
        </g>
        <g transform="rotate(6 82 38)">
          <rect x="64" y="24" width="36" height="26" rx="6" fill="var(--sa-st-surface, #ffffff)" stroke="url(#${p}-card2)" stroke-width="1.6"/>
          <rect x="70" y="41" width="5" height="5" rx="1.2" fill="#6366f1"/>
          <rect x="78" y="36" width="5" height="10" rx="1.2" fill="#0ea5e9"/>
          <rect x="86" y="31" width="5" height="15" rx="1.2" fill="#10b981"/>
        </g>
        <!-- 前景等距收纳托盘 -->
        <path d="M24 58h80l-7 20a6 6 0 0 1-5.6 4H36.6A6 6 0 0 1 31 78l-7-20z" fill="url(#${p}-deck)" opacity=".92"/>
        <path d="M24 58h24a16 16 0 0 0 32 0h24" stroke="#ffffff" stroke-width="1.8" stroke-opacity=".65"/>
        <!-- 中央微缩提示点与星芒 -->
        <circle cx="64" cy="69" r="3.4" fill="#34d399"/>
        <path d="M108 18l1.6 3.8 3.8 1.6-3.8 1.6-1.6 3.8-1.6-3.8-3.8-1.6 3.8-1.6 1.6-3.8z" fill="#f59e0b"/>
        <circle cx="22" cy="40" r="2.6" fill="#ec4899" opacity=".82"/>
        <circle cx="106" cy="54" r="2.2" fill="#6366f1" opacity=".8"/>
      </svg>`;
    },
    spot(p) {
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset=".5" stop-color="#0ea5e9"/><stop offset="1" stop-color="#10b981"/></linearGradient></defs>
        <rect x="5" y="5" width="38" height="38" rx="11" fill="url(#${p}-g)" opacity=".18" stroke="url(#${p}-g)" stroke-width="1.6"/>
        <polygon points="24,11 35,17.5 35,30.5 24,37 13,30.5 13,17.5" fill="url(#${p}-g)"/>
        <path d="M24 11v13l11 6.5M24 24l-11 6.5" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity=".82"/>
        <circle cx="35" cy="12" r="3" fill="#f59e0b"/>
      </svg>`;
    },
    brand(p) {
      return `<svg viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="2" y1="2" x2="20" y2="20" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs>
        <rect x="1.5" y="1.5" width="19" height="19" rx="6" fill="url(#${p}-g)"/>
        <path d="M6.8 11l3 3 5.4-5.6" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    },
    divider(p) {
      return `<svg viewBox="0 0 640 12" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-l" x1="0" y1="6" x2="640" y2="6" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset=".28" stop-color="#0ea5e9"/><stop offset=".58" stop-color="#10b981" stop-opacity=".5"/><stop offset="1" stop-color="#6366f1" stop-opacity="0"/></linearGradient></defs>
        <rect x="0" y="5" width="640" height="2" rx="1" fill="url(#${p}-l)"/>
        <rect x="0" y="4" width="42" height="4" rx="2" fill="#6366f1"/>
        <circle cx="50" cy="6" r="2.2" fill="#0ea5e9"/>
        <circle cx="59" cy="6" r="1.8" fill="#10b981"/>
      </svg>`;
    },
    corner(p) {
      return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs><linearGradient id="${p}-g" x1="0" y1="0" x2="20" y2="20" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset="1" stop-color="#06b6d4" stop-opacity="0"/></linearGradient></defs>
        <path d="M2 16V6a4 4 0 0 1 4-4h10" stroke="url(#${p}-g)" stroke-width="2" stroke-linecap="round"/>
        <circle cx="6" cy="6" r="1.5" fill="#10b981"/>
      </svg>`;
    },
  },
};

function getBuilder(skin) {
  return BUILDERS[normalizeSkin(skin)] || BUILDERS.standard;
}

/* ==========================================================================
   公开导出 API（向后兼容全部既有导出）
   ========================================================================== */

export function skinNavIconSVG(route, skin = currentSkin()) {
  const s = normalizeSkin(skin);
  const key = SKIN_ROUTE_KEYS.includes(route) ? route : 'settings';
  return getBuilder(s).icon(key, nextPrefix(s, `nav-${key}`));
}

export function skinMascotSVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).mascot(nextPrefix(s, 'mascot'));
}

export function skinEmptySVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).empty(nextPrefix(s, 'empty'));
}

export function skinSpotSVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).spot(nextPrefix(s, 'spot'));
}

export function skinBrandBadgeSVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).brand(nextPrefix(s, 'brand'));
}

export function skinDividerSVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).divider(nextPrefix(s, 'div'));
}

export function skinCornerSVG(skin = currentSkin()) {
  const s = normalizeSkin(skin);
  return getBuilder(s).corner(nextPrefix(s, 'corner'));
}

/** 实时刷新当前页面内全部挂载的皮肤视觉资产（吉祥物 / 15 导航图标 / 品牌徽记 / 标题徽记 / 分割条 / 空态 / 角标）。 */
export function updateSkinArt(skin = currentSkin()) {
  if (typeof document === 'undefined') return;
  const s = normalizeSkin(skin);
  document.querySelectorAll('[data-skin-mascot]').forEach((el) => {
    el.innerHTML = skinMascotSVG(s);
  });
  document.querySelectorAll('[data-skin-spot]').forEach((el) => {
    el.innerHTML = skinSpotSVG(s);
  });
  document.querySelectorAll('[data-skin-brand-badge]').forEach((el) => {
    el.innerHTML = skinBrandBadgeSVG(s);
  });
  document.querySelectorAll('[data-skin-divider]').forEach((el) => {
    el.innerHTML = skinDividerSVG(s);
  });
  document.querySelectorAll('[data-skin-empty]').forEach((el) => {
    el.innerHTML = skinEmptySVG(s);
  });
  document.querySelectorAll('[data-skin-corner]').forEach((el) => {
    el.innerHTML = skinCornerSVG(s);
  });
  document.querySelectorAll('[data-skin-nav-route]').forEach((el) => {
    const route = el.getAttribute('data-skin-nav-route');
    if (route) el.innerHTML = skinNavIconSVG(route, s);
  });
}

/** 向后兼容别名：内部同步调用 updateSkinArt，确保所有皮肤元素一并刷新。 */
export function updateSkinMascots(skin = currentSkin()) {
  updateSkinArt(skin);
}
