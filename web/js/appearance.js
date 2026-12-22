/**
 * 外观与个性化 · RoboMaster Monitor
 * ---------------------------------------------------------------------------
 * 零依赖 ES module：背景（预设 / 本地自定义图片）、强调色与界面密度。
 * 背景图仅保存在本机浏览器 localStorage（APPEARANCE_KEY），永不上传服务器；
 * 登录用户的皮肤 / 强调色 / 界面密度偏好可同步至个人配置（/api/me/prefs）。
 *
 * 导出：
 *   APPEARANCE_KEY / DEFAULT_APPEARANCE / BACKGROUND_PRESETS / ACCENT_PRESETS
 *   loadAppearance / saveAppearance / applyAppearance / resetAppearance / initAppearance
 *   compressImageFile / openAppearancePanel
 *
 * 约定：模块顶层不访问 document / localStorage / window，所有 DOM 操作都在函数内并判空。
 * 写作用域：仅本文件与 web/css/pages/appearance.css。
 */

import { icon } from './icons.js';
import { skinSpotSVG } from './skin-art.js';
import { openModal, toast } from './ui.js';
import { clamp, escapeHTML, formatBytes } from './utils.js';

export const APPEARANCE_KEY = 'rm.appearance.v1';

export const DEFAULT_APPEARANCE = {
  skin: 'standard', // standard | shinkawa | cyberpunk | sketch | impasto
  background: { preset: 'none', image: '', blur: 0, dim: 0.35 }, // preset: none | aurora | grid | blueprint | carbon | mesh
  accent: 'blue', // blue | violet | emerald | amber | rose | teal
  density: 'comfortable', // comfortable | compact
};

export const SKIN_PRESETS = [
  { id: 'shinkawa', name: '锋墨机甲', desc: '暖白碎墨剪影 · 猩红 ! 警示', theme: 'light', thumb: '/assets/themes/shinkawa-hero.jpg', palette: ['#fbf7ee', '#142336', '#cf242b', '#28636d', '#d9a441'] },
  { id: 'cyberpunk', name: '赛博霓虹', desc: '多彩光效 · 斜切玻璃 HUD', theme: 'dark', thumb: '/assets/themes/cyberpunk-hero.jpg', palette: ['#05060e', '#00f0ff', '#ff2a85', '#b86bff', '#39ff9f'] },
  { id: 'sketch', name: '手绘手账', desc: '暖米纸纹 · 钢笔与荧光笔', theme: 'light', thumb: '/assets/themes/sketch-hero.jpg', palette: ['#f4efe4', '#2c2722', '#f7d252', '#8cc49d', '#f29a8c'] },
  { id: 'impasto', name: '重彩工坊', desc: '油画厚涂 · 烫金浮雕画框', theme: 'dark', thumb: '/assets/themes/impasto-hero.jpg', palette: ['#0c1626', '#d4aa57', '#9c2836', '#38a8a3', '#4ea885'] },
  { id: 'standard', name: '现代工作台', desc: '简洁深/浅双色默认界面', theme: null, thumb: '', palette: ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899'] },
];

export const BACKGROUND_PRESETS = [
  { id: 'none', name: '无背景', desc: '纯色表面' },
  { id: 'aurora', name: '极光深空', desc: '蓝紫光晕渐变' },
  { id: 'grid', name: '工程网格', desc: '低对比网格 + 光晕' },
  { id: 'blueprint', name: '工程蓝图', desc: 'RoboMaster 工程蓝图' },
  { id: 'carbon', name: '碳纤维', desc: '斜纹碳纤纹理' },
  { id: 'mesh', name: '等距网格', desc: '等距线框网格' },
];

export const ACCENT_PRESETS = [
  { id: 'blue', name: '天青蓝', color: '#58a6ff' },
  { id: 'violet', name: '星云紫', color: '#a792ff' },
  { id: 'emerald', name: '极光绿', color: '#3ecf8e' },
  { id: 'amber', name: '熔岩橙', color: '#f5b041' },
  { id: 'rose', name: '霓虹粉', color: '#f472b6' },
  { id: 'teal', name: '深海青', color: '#38bdf8' },
];

/* --------------------------------------------------------------------------
   Internal constants
   -------------------------------------------------------------------------- */

const SKIN_IDS = new Set(SKIN_PRESETS.map((skin) => skin.id));
const PRESET_IDS = new Set(BACKGROUND_PRESETS.map((preset) => preset.id));
const ACCENT_IDS = new Set(ACCENT_PRESETS.map((accent) => accent.id));
const DENSITIES = ['comfortable', 'compact'];
const DENSITY_IDS = new Set(DENSITIES);
const DENSITY_INFO = {
  comfortable: { name: '舒适', icon: 'layers', hint: '宽松留白，适合大屏浏览与演示' },
  compact: { name: '紧凑', icon: 'list', hint: '收紧间距与内边距，一屏显示更多内容' },
};

const BG_LAYER_ID = 'app-bg-layer';
const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
const IMAGE_FALLBACK_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_WARN_CHARS = Math.floor(3.5 * 1024 * 1024);
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const QUOTA_TOAST = '本地存储空间不足，背景图可能过大';

let warnedImageLength = 0;
let lastAppliedSkin = '';

/* --------------------------------------------------------------------------
   Validation & storage helpers
   -------------------------------------------------------------------------- */

function cloneDefault() {
  return {
    skin: DEFAULT_APPEARANCE.skin,
    background: { ...DEFAULT_APPEARANCE.background },
    accent: DEFAULT_APPEARANCE.accent,
    density: DEFAULT_APPEARANCE.density,
  };
}

function clampNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeDim(value) {
  const n = clampNumber(value, 0, 0.8, DEFAULT_APPEARANCE.background.dim);
  return Math.round(Math.round(n / 0.05) * 0.05 * 100) / 100;
}

function normalizeAppearance(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const skin = typeof src.skin === 'string' && SKIN_IDS.has(src.skin)
    ? src.skin
    : DEFAULT_APPEARANCE.skin;
  const bgRaw = src.background && typeof src.background === 'object' ? src.background : {};
  const preset = typeof bgRaw.preset === 'string' && PRESET_IDS.has(bgRaw.preset)
    ? bgRaw.preset
    : DEFAULT_APPEARANCE.background.preset;
  const image = typeof bgRaw.image === 'string' && /^data:image\//i.test(bgRaw.image) ? bgRaw.image : '';
  const blur = Math.round(clampNumber(bgRaw.blur, 0, 16, DEFAULT_APPEARANCE.background.blur));
  const dim = normalizeDim(bgRaw.dim);
  const accent = typeof src.accent === 'string' && ACCENT_IDS.has(src.accent)
    ? src.accent
    : DEFAULT_APPEARANCE.accent;
  const density = typeof src.density === 'string' && DENSITY_IDS.has(src.density)
    ? src.density
    : DEFAULT_APPEARANCE.density;
  return { skin, background: { preset, image, blur, dim }, accent, density };
}

function mergeAppearance(base, patch) {
  const src = base && typeof base === 'object' ? base : {};
  const baseBg = src.background && typeof src.background === 'object' ? src.background : {};
  const out = {
    skin: src.skin,
    background: { ...DEFAULT_APPEARANCE.background, ...baseBg },
    accent: src.accent,
    density: src.density,
  };
  if (patch && typeof patch === 'object') {
    if ('skin' in patch) out.skin = patch.skin;
    if (patch.background && typeof patch.background === 'object') {
      const bg = patch.background;
      if ('preset' in bg) out.background.preset = bg.preset;
      if ('image' in bg) out.background.image = bg.image;
      if ('blur' in bg) out.background.blur = bg.blur;
      if ('dim' in bg) out.background.dim = bg.dim;
    }
    if ('accent' in patch) out.accent = patch.accent;
    if ('density' in patch) out.density = patch.density;
  }
  return normalizeAppearance(out);
}

function getStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (_) {
    // localStorage can throw in hardened browser profiles.
  }
  return null;
}

function persist(appearance) {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
    return true;
  } catch (_) {
    try { toast(QUOTA_TOAST, 'warning'); } catch (__) {}
    return false;
  }
}

/** Safely wrap a dataURL for CSS `url("...")` without double-encoding existing `%` escapes. */
function cssUrl(dataUrl) {
  const safe = String(dataUrl)
    .replace(/[\r\n\f]/g, '')
    .replace(/\\/g, '%5C')
    .replace(/"/g, '%22')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
  return `url("${safe}")`;
}

/* --------------------------------------------------------------------------
   Public API · load / save / apply / reset / init
   -------------------------------------------------------------------------- */

/** 读取 localStorage，做结构与枚举校验后与默认值合并返回（永不抛错）。 */
export function loadAppearance() {
  try {
    const storage = getStorage();
    if (!storage) return cloneDefault();
    const raw = storage.getItem(APPEARANCE_KEY);
    if (!raw) return cloneDefault();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      return cloneDefault();
    }
    return normalizeAppearance(parsed);
  } catch (_) {
    return cloneDefault();
  }
}

/** 深合并 patch 到当前配置，校验、写入 localStorage（捕获 quota 异常并提示）、应用并返回新配置。 */
export function saveAppearance(patch) {
  const next = mergeAppearance(loadAppearance(), patch);
  persist(next);
  applyAppearance(next);
  return next;
}

function ensureBgLayer(body) {
  let layer = null;
  try { layer = document.getElementById(BG_LAYER_ID); } catch (_) { layer = null; }
  const structure = '<div class="app-bg-image"></div><div class="app-bg-dim"></div>';
  if (!layer) {
    layer = document.createElement('div');
    layer.id = BG_LAYER_ID;
    layer.className = 'app-bg-layer';
    if (typeof layer.setAttribute === 'function') layer.setAttribute('aria-hidden', 'true');
    layer.innerHTML = structure;
  } else {
    let hasStructure = false;
    try {
      hasStructure = typeof layer.querySelector === 'function' && Boolean(layer.querySelector('.app-bg-image'));
    } catch (_) {
      hasStructure = false;
    }
    if (!hasStructure) layer.innerHTML = structure;
  }
  const first = body.firstChild || null;
  if (layer.parentElement !== body || first !== layer) {
    body.insertBefore(layer, first);
  }
  return layer;
}

/** 应用到 document：accent / density / 背景层与 CSS 变量。默认配置不改变任何现有外观。 */
export function applyAppearance(appearance = loadAppearance()) {
  const app = normalizeAppearance(appearance);
  if (typeof document === 'undefined') return app;

  const root = document.documentElement;
  const image = app.background.image;
  const preset = app.background.preset;
  const hasImage = Boolean(image);
  const hasPreset = Boolean(preset) && preset !== 'none';
  const hasBackground = hasImage || hasPreset;
  const layerPreset = hasImage ? 'custom' : (hasPreset ? preset : 'none');

  if (root) {
    if (root.dataset) {
      root.dataset.accent = app.accent;
      root.dataset.density = app.density;
      if (app.skin && app.skin !== 'standard') root.dataset.skin = app.skin;
      else delete root.dataset.skin;
    }
    try {
      const storage = getStorage();
      if (storage) storage.setItem('rm-skin', app.skin || 'standard');
    } catch (_) {}
    if (lastAppliedSkin !== app.skin) {
      lastAppliedSkin = app.skin;
      try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('rm:skin', { detail: { skin: app.skin || 'standard' } }));
        }
      } catch (_) {}
    }
    const style = root.style;
    if (style && typeof style.setProperty === 'function') {
      style.setProperty('--app-bg-image', hasImage ? cssUrl(image) : 'none');
      style.setProperty('--app-bg-preset', layerPreset);
      style.setProperty('--app-bg-blur', `${app.background.blur}px`);
      style.setProperty('--app-bg-dim', String(app.background.dim));
    }
  }

  const body = document.body;
  if (!body) return app;

  if (body.classList) body.classList.toggle('has-app-bg', hasBackground);
  if (body.dataset) body.dataset.bgPreset = layerPreset;

  const layer = ensureBgLayer(body);
  if (layer && layer.dataset) layer.dataset.preset = layerPreset;

  if (hasImage && image.length > IMAGE_WARN_CHARS) {
    if (warnedImageLength !== image.length) {
      warnedImageLength = image.length;
      try { toast('背景图体积较大，可能超出浏览器本地存储上限，建议更换更小的图片', 'warning'); } catch (_) {}
    }
  } else if (!hasImage) {
    warnedImageLength = 0;
  }

  return app;
}

/** 恢复默认配置并应用、保存。 */
export function resetAppearance() {
  try {
    return saveAppearance(cloneDefault());
  } catch (_) {
    const fallback = cloneDefault();
    try { applyAppearance(fallback); } catch (__) {}
    return fallback;
  }
}

/** 应用启动时调用：load + apply（幂等，可重复调用）。 */
export function initAppearance() {
  const appearance = loadAppearance();
  applyAppearance(appearance);
  return appearance;
}

/* --------------------------------------------------------------------------
   Image compression
   -------------------------------------------------------------------------- */

function getCanvasApi() {
  try {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const canvas = document.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function' || typeof canvas.toDataURL !== 'function') return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas, ctx };
  } catch (_) {
    return null;
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof FileReader === 'undefined') {
        reject(new Error('当前环境不支持读取本地图片'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('图片读取失败，请更换图片后重试'));
      reader.onabort = () => reject(new Error('图片读取已取消'));
      reader.readAsDataURL(file);
    } catch (_) {
      reject(new Error('图片读取失败，请更换图片后重试'));
    }
  });
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    let objectUrl = '';
    let settled = false;
    const release = () => {
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        objectUrl = '';
      }
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      release();
      reject(error);
    };
    let img;
    try {
      if (typeof Image === 'undefined') {
        fail(new Error('当前环境不支持图片解码'));
        return;
      }
      img = new Image();
    } catch (_) {
      fail(new Error('图片解码失败，请更换图片后重试'));
      return;
    }
    img.onload = () => {
      if (settled) return;
      settled = true;
      resolve({ img, release });
    };
    img.onerror = () => fail(new Error('图片解码失败，请更换图片或转换为 PNG / JPEG 后重试'));
    img.onabort = () => fail(new Error('图片解码已取消'));
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrl = URL.createObjectURL(file);
        img.src = objectUrl;
      } else {
        readFileAsDataURL(file).then((dataUrl) => {
          if (settled) return;
          img.src = dataUrl;
        }, fail);
      }
    } catch (_) {
      fail(new Error('图片解码失败，请更换图片后重试'));
    }
  });
}

function readFallbackDataURL(file) {
  return readFileAsDataURL(file).then((dataUrl) => {
    if (typeof dataUrl !== 'string' || !/^data:image\//i.test(dataUrl)) {
      throw new Error('图片读取失败，请更换图片后重试');
    }
    return dataUrl;
  });
}

/**
 * 用 canvas 压缩用户上传的图片。
 * 默认：最长边宽度限制 1920px，JPEG 源输出 image/jpeg，其余（PNG/WebP/GIF/SVG）优先输出 image/webp，质量 0.82。
 * opts: { maxWidth = 1920, maxHeight = 4096, quality = 0.82, type = '' , maxBytes = 12MB }
 * 抛错：文件非图片 / 超过 12MB（Error 以「图片过大」开头）/ 解码失败 / 编码失败。
 */
export async function compressImageFile(file, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  if (!file || typeof file !== 'object' || typeof file.size !== 'number') {
    throw new Error('未选择图片文件');
  }
  const rawType = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  const fileName = typeof file.name === 'string' ? file.name : '';
  const isImage = rawType ? rawType.startsWith('image/') : IMAGE_EXT_RE.test(fileName);
  if (!isImage) throw new Error('仅支持 PNG / JPEG / WebP / GIF / SVG 图片');

  const maxBytesRaw = Number(options.maxBytes);
  const maxBytes = Number.isFinite(maxBytesRaw) && maxBytesRaw > 0 ? maxBytesRaw : IMAGE_MAX_BYTES;
  if (file.size > maxBytes) {
    const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    throw new Error(`图片过大，请选择不超过 ${limitMb}MB 的图片`);
  }
  if (file.size === 0) throw new Error('图片文件为空或无法读取');

  const canvasApi = typeof Image !== 'undefined' ? getCanvasApi() : null;
  if (!canvasApi) {
    if (file.size > IMAGE_FALLBACK_MAX_BYTES) {
      throw new Error('图片过大，当前浏览器无法压缩该图片，请选择 2MB 以内的图片');
    }
    return readFallbackDataURL(file);
  }

  const loaded = await loadImageFile(file);
  const { canvas, ctx } = canvasApi;
  const maxWidthRaw = Number(options.maxWidth);
  const maxWidth = clamp(Number.isFinite(maxWidthRaw) && maxWidthRaw > 0 ? Math.round(maxWidthRaw) : 1920, 64, 4096);
  const maxHeightRaw = Number(options.maxHeight);
  const maxHeight = clamp(Number.isFinite(maxHeightRaw) && maxHeightRaw > 0 ? Math.round(maxHeightRaw) : 4096, 64, 8192);

  try {
    const img = loaded.img;
    let srcW = Number(img.naturalWidth || img.width) || 0;
    let srcH = Number(img.naturalHeight || img.height) || 0;
    if (!(srcW > 0) || !(srcH > 0)) {
      // SVG 等没有固有尺寸的图片：按 16:9 兜底画布，避免 drawImage 失败。
      srcW = maxWidth;
      srcH = Math.round((maxWidth * 9) / 16);
    }
    const scale = Math.min(1, maxWidth / srcW, maxHeight / srcH);
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));
    canvas.width = outW;
    canvas.height = outH;

    const qualityRaw = Number(options.quality);
    const quality = Number.isFinite(qualityRaw) && qualityRaw > 0 && qualityRaw <= 1 ? qualityRaw : 0.82;
    const requestedType = typeof options.type === 'string' && /^image\/(jpeg|jpg|webp|png)$/i.test(options.type)
      ? options.type.toLowerCase().replace('image/jpg', 'image/jpeg')
      : '';
    const preferJpeg = rawType === 'image/jpeg' || rawType === 'image/jpg' || rawType === 'image/bmp'
      || (!rawType && /\.jpe?g$/i.test(fileName));
    const mime = requestedType || (preferJpeg ? 'image/jpeg' : 'image/webp');

    const draw = (fill) => {
      try {
        ctx.clearRect(0, 0, outW, outH);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, outW, outH);
        }
        try {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
        } catch (_) {}
        ctx.drawImage(img, 0, 0, outW, outH);
      } catch (_) {
        throw new Error('图片解码失败，请更换图片后重试');
      }
    };

    let dataUrl;
    if (mime === 'image/jpeg') {
      draw('#ffffff');
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    } else {
      draw(null);
      dataUrl = canvas.toDataURL(mime, quality);
      // 浏览器不支持 WebP 编码时会回退 PNG，体积过大时改存 JPEG。
      if (mime === 'image/webp' && (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/webp'))
        && typeof dataUrl === 'string' && dataUrl.length > IMAGE_WARN_CHARS) {
        draw('#ffffff');
        dataUrl = canvas.toDataURL('image/jpeg', quality);
      }
    }
    if (typeof dataUrl !== 'string' || !/^data:image\//i.test(dataUrl)) {
      throw new Error('图片编码失败，请更换图片后重试');
    }
    return dataUrl;
  } finally {
    try { loaded.release(); } catch (_) {}
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch (_) {}
  }
}

/* --------------------------------------------------------------------------
   Appearance panel
   -------------------------------------------------------------------------- */

function panelHTML(raw) {
  const app = normalizeAppearance(raw);
  const { background } = app;
  const hasImage = Boolean(background.image);
  const hasPreset = background.preset !== 'none';
  const hasBackground = hasImage || hasPreset;
  const activePreset = hasImage ? '' : background.preset;

  const presetCards = BACKGROUND_PRESETS.map((preset) => {
    const active = activePreset === preset.id;
    return `<button type="button" class="ap-preset${active ? ' active' : ''}" data-ap-preset="${escapeHTML(preset.id)}" aria-pressed="${active}" title="${escapeHTML(`${preset.name} · ${preset.desc}`)}">
      <span class="ap-preset-thumb" data-thumb="${escapeHTML(preset.id)}" aria-hidden="true"></span>
      <span class="ap-preset-text"><span class="ap-preset-name">${escapeHTML(preset.name)}</span><span class="ap-preset-desc">${escapeHTML(preset.desc)}</span></span>
      <span class="ap-preset-check" aria-hidden="true">${icon('check', 12)}</span>
    </button>`;
  }).join('');

  const customThumb = hasImage ? ` style="background-image:${escapeHTML(cssUrl(background.image))}"` : '';
  const customTitle = hasImage ? '当前：自定义图片' : '自定义图片';
  const customSub = hasImage
    ? `已保存在本机浏览器 · 约 ${escapeHTML(formatBytes(background.image.length))} · 优先于预设背景显示`
    : '支持 PNG / JPEG / WebP / GIF / SVG，自动压缩至宽度 ≤ 1920px（原图 ≤ 12MB）';

  const blur = background.blur;
  const dimPct = Math.round(background.dim * 100);
  const effectsNote = hasBackground
    ? ''
    : `<span class="ap-head-note">${icon('info', 11)}更换背景后生效</span>`;

  const swatches = ACCENT_PRESETS.map((accent) => {
    const active = app.accent === accent.id;
    return `<button type="button" class="ap-swatch${active ? ' active' : ''}" data-ap-accent="${escapeHTML(accent.id)}" aria-pressed="${active}" title="${escapeHTML(accent.name)}" style="--sw:${escapeHTML(accent.color)}">
      <span class="ap-swatch-dot" aria-hidden="true">${icon('check', 12)}</span>
      <span class="ap-swatch-name">${escapeHTML(accent.name)}</span>
    </button>`;
  }).join('');

  const densityButtons = DENSITIES.map((id) => {
    const info = DENSITY_INFO[id];
    const active = app.density === id;
    return `<button type="button" class="ap-seg-btn${active ? ' active' : ''}" data-ap-density="${escapeHTML(id)}" aria-pressed="${active}">${icon(info.icon, 14)}${escapeHTML(info.name)}</button>`;
  }).join('');
  const densityHint = DENSITY_INFO[app.density]?.hint || '';

  const skinCards = SKIN_PRESETS.map((skin) => {
    const active = app.skin === skin.id;
    const thumbStyle = skin.thumb ? ` style="background-image:url('${escapeHTML(skin.thumb)}')"` : '';
    const dots = (skin.palette || []).map((c) => `<i style="background:${escapeHTML(c)}"></i>`).join('');
    return `<button type="button" class="ap-skin-card${active ? ' active' : ''}" data-ap-skin="${escapeHTML(skin.id)}" data-skin-id="${escapeHTML(skin.id)}" aria-pressed="${active}" title="${escapeHTML(`${skin.name} · ${skin.desc}`)}">
      <span class="ap-skin-thumb"${thumbStyle} aria-hidden="true"><span class="ap-skin-spot">${skinSpotSVG(skin.id)}</span></span>
      <span class="ap-skin-meta">
        <span class="ap-skin-name">${escapeHTML(skin.name)}</span>
        <span class="ap-skin-desc">${escapeHTML(skin.desc)}</span>
        <span class="ap-skin-palette" aria-hidden="true">${dots}</span>
      </span>
      <span class="ap-preset-check" aria-hidden="true">${icon('check', 12)}</span>
    </button>`;
  }).join('');

  return `
    <section class="ap-section" aria-labelledby="ap-sec-skin">
      <div class="ap-section-head">
        <div class="ap-section-head-main">
          <div class="ap-section-title" id="ap-sec-skin">${icon('layers', 15)}艺术风格 / 主题皮肤</div>
          <div class="ap-section-sub">整站切换不同艺术语言（布局轮廓、材质肌理、边框、字体、进度条与主视觉插画）</div>
        </div>
      </div>
      <div class="ap-skin-grid" role="group" aria-label="艺术风格">${skinCards}</div>
    </section>
    <section class="ap-section" aria-labelledby="ap-sec-bg">
      <div class="ap-section-head">
        <div class="ap-section-head-main">
          <div class="ap-section-title" id="ap-sec-bg">${icon('image', 15)}背景</div>
          <div class="ap-section-sub">选择预设背景或上传本地图片；自定义图片优先于预设显示</div>
        </div>
      </div>
      <div class="ap-preset-grid" role="group" aria-label="背景预设">${presetCards}</div>
      <div class="ap-custom${hasImage ? ' has-image' : ''}">
        <span class="ap-custom-preview${hasImage ? ' has-image' : ''}"${customThumb} aria-hidden="true">${hasImage ? '' : icon('image', 18)}</span>
        <span class="ap-custom-info">
          <span class="ap-custom-title">${escapeHTML(customTitle)}</span>
          <span class="ap-custom-sub">${customSub}</span>
        </span>
        <span class="ap-custom-actions">
          <button type="button" class="btn sm" data-ap-upload autofocus>${icon('upload', 14)}<span data-ap-upload-label>上传本地图片</span></button>
          ${hasImage ? `<button type="button" class="btn sm ghost ap-remove-btn" data-ap-remove-image>${icon('trash', 14)}移除图片</button>` : ''}
        </span>
      </div>
      <input type="file" class="ap-file-input" data-ap-file accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden>
      <div class="ap-note">${icon('info', 12)}<span>背景图片仅保存在本机浏览器 localStorage，不上传服务器；登录用户的皮肤 / 强调色 / 密度偏好可同步至个人配置。</span></div>
    </section>
    <section class="ap-section" aria-labelledby="ap-sec-effects">
      <div class="ap-section-head">
        <div class="ap-section-head-main">
          <div class="ap-section-title" id="ap-sec-effects">${icon('sliders', 15)}背景效果</div>
          <div class="ap-section-sub">调整背景的模糊程度与遮罩强度，拖动即时生效</div>
        </div>
        ${effectsNote}
      </div>
      <div class="ap-effects">
        <div class="ap-slider-row">
          <label class="ap-slider-label" for="ap-range-blur">模糊</label>
          <input class="ap-range" id="ap-range-blur" type="range" min="0" max="16" step="1" value="${blur}" data-ap-range="blur" aria-label="背景模糊程度（像素）">
          <output class="ap-range-out" data-ap-out="blur" for="ap-range-blur">${blur} px</output>
        </div>
        <div class="ap-slider-row">
          <label class="ap-slider-label" for="ap-range-dim">暗化遮罩</label>
          <input class="ap-range" id="ap-range-dim" type="range" min="0" max="80" step="5" value="${dimPct}" data-ap-range="dim" aria-label="暗化遮罩强度（百分比）">
          <output class="ap-range-out" data-ap-out="dim" for="ap-range-dim">${dimPct}%</output>
        </div>
      </div>
    </section>
    <section class="ap-section" aria-labelledby="ap-sec-accent">
      <div class="ap-section-head">
        <div class="ap-section-head-main">
          <div class="ap-section-title" id="ap-sec-accent">${icon('sparkles', 15)}强调色</div>
          <div class="ap-section-sub">切换全局强调色，按钮、链接、进度条与高亮实时换色</div>
        </div>
      </div>
      <div class="ap-swatches" role="group" aria-label="强调色">${swatches}</div>
    </section>
    <section class="ap-section" aria-labelledby="ap-sec-density">
      <div class="ap-section-head">
        <div class="ap-section-head-main">
          <div class="ap-section-title" id="ap-sec-density">${icon('layers', 15)}界面密度</div>
          <div class="ap-section-sub">调节页面间距与控件内边距，切换后立即作用于全站页面</div>
        </div>
      </div>
      <div class="ap-density-row">
        <div class="ap-seg" role="group" aria-label="界面密度">${densityButtons}</div>
        <div class="ap-density-hint" data-ap-density-hint>${escapeHTML(densityHint)}</div>
      </div>
    </section>`;
}

/** 打开「外观与个性化」弹窗；options.onChange 在每次变更（含拖动预览）时收到新配置。 */
export function openAppearancePanel(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;

  let current = loadAppearance();
  let saveTimer = 0;
  let dirty = false;

  const notify = (appearance) => {
    if (!onChange) return;
    try {
      onChange(appearance);
    } catch (error) {
      console.error('外观变更回调失败', error);
    }
  };
  const cancelTimer = () => {
    if (saveTimer) {
      try { window.clearTimeout(saveTimer); } catch (_) {}
      saveTimer = 0;
    }
  };
  const flush = () => {
    cancelTimer();
    if (!dirty) return current;
    dirty = false;
    current = saveAppearance(current);
    return current;
  };
  const commit = (patch) => {
    cancelTimer();
    dirty = false;
    const next = mergeAppearance(current, patch);
    const saved = persist(next);
    current = applyAppearance(next);
    notify(current);
    return { appearance: current, saved };
  };
  const previewBackground = (patch) => {
    cancelTimer();
    const next = mergeAppearance(current, { background: patch });
    current = applyAppearance(next);
    dirty = true;
    notify(current);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      if (!dirty) return;
      dirty = false;
      current = saveAppearance(current);
    }, 180);
  };
  const refresh = (el, focusSelector) => {
    const bodyEl = el.querySelector('.modal-body');
    const scrollTop = bodyEl ? bodyEl.scrollTop : 0;
    const root = el.querySelector('[data-ap-root]');
    if (!root) return;
    root.innerHTML = panelHTML(current);
    if (bodyEl) bodyEl.scrollTop = scrollTop;
    if (focusSelector) {
      const target = root.querySelector(focusSelector);
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch (_) {}
      }
    }
  };
  const handleFile = async (el, file) => {
    const uploadBtn = el.querySelector('[data-ap-upload]');
    const uploadLabel = el.querySelector('[data-ap-upload-label]');
    if (uploadBtn) uploadBtn.disabled = true;
    if (uploadLabel) uploadLabel.textContent = '正在处理…';
    try {
      const dataUrl = await compressImageFile(file);
      if (!el.isConnected) return;
      const { saved } = commit({ background: { image: dataUrl } });
      refresh(el, '[data-ap-upload]');
      if (saved) toast('已更换背景图（仅保存在本机浏览器）', 'success');
    } catch (error) {
      if (uploadBtn && uploadBtn.isConnected) {
        uploadBtn.disabled = false;
        if (uploadLabel) uploadLabel.textContent = '上传本地图片';
      }
      if (el.isConnected) toast(error?.message || '图片处理失败，请更换图片后重试', 'error');
    }
  };

  return openModal({
    title: '外观与个性化',
    subtitle: '背景图、主题强调色与界面密度 · 背景图仅存本机浏览器，登录偏好可同步',
    iconName: 'sparkles',
    size: 'lg',
    body: `<div class="ap-root" data-ap-root>${panelHTML(current)}</div>`,
    footer: `<button type="button" class="btn ghost" data-ap-reset>恢复默认</button><button type="button" class="btn primary" data-modal-close>完成</button>`,
    onClose: () => { flush(); },
    onMount(el) {
      el.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const resetBtn = target.closest('[data-ap-reset]');
        if (resetBtn) {
          cancelTimer();
          dirty = false;
          current = resetAppearance();
          notify(current);
          refresh(el);
          toast('已恢复默认外观', 'info');
          return;
        }
        const root = el.querySelector('[data-ap-root]');
        if (!root || !root.contains(target)) return;

        const skinBtn = target.closest('[data-ap-skin]');
        if (skinBtn) {
          const id = String(skinBtn.dataset.apSkin || '');
          if (!SKIN_IDS.has(id)) return;
          const preset = SKIN_PRESETS.find((s) => s.id === id);
          commit({ skin: id });
          if (preset?.theme && typeof opts.onThemeSuggest === 'function') {
            opts.onThemeSuggest(preset.theme, id);
          } else if (preset?.theme && typeof document !== 'undefined') {
            document.documentElement.dataset.theme = preset.theme;
          }
          refresh(el, `[data-ap-skin="${id}"]`);
          toast(`已切换至「${preset?.name || id}」风格`, 'success', { key: 'skin-switch' });
          return;
        }
        const presetBtn = target.closest('[data-ap-preset]');
        if (presetBtn) {
          const id = String(presetBtn.dataset.apPreset || '');
          if (!PRESET_IDS.has(id)) return;
          commit({ background: { preset: id, image: '' } });
          refresh(el, `[data-ap-preset="${id}"]`);
          return;
        }
        const removeBtn = target.closest('[data-ap-remove-image]');
        if (removeBtn) {
          commit({ background: { image: '' } });
          refresh(el, '[data-ap-upload]');
          toast('已移除自定义背景图', 'info');
          return;
        }
        const uploadBtn = target.closest('[data-ap-upload]');
        if (uploadBtn) {
          const fileInput = root.querySelector('[data-ap-file]');
          if (fileInput && typeof fileInput.click === 'function') {
            try { fileInput.click(); } catch (_) {}
          }
          return;
        }
        const accentBtn = target.closest('[data-ap-accent]');
        if (accentBtn) {
          const id = String(accentBtn.dataset.apAccent || '');
          if (!ACCENT_IDS.has(id)) return;
          commit({ accent: id });
          root.querySelectorAll('[data-ap-accent]').forEach((btn) => {
            const active = btn.dataset.apAccent === id;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
          });
          return;
        }
        const densityBtn = target.closest('[data-ap-density]');
        if (densityBtn) {
          const id = String(densityBtn.dataset.apDensity || '');
          if (!DENSITY_IDS.has(id)) return;
          commit({ density: id });
          root.querySelectorAll('[data-ap-density]').forEach((btn) => {
            const active = btn.dataset.apDensity === id;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
          });
          const hint = root.querySelector('[data-ap-density-hint]');
          if (hint) hint.textContent = DENSITY_INFO[id]?.hint || '';
        }
      });

      el.addEventListener('input', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const range = target.closest('[data-ap-range]');
        if (!range) return;
        const root = el.querySelector('[data-ap-root]');
        if (!root || !root.contains(target)) return;
        const kind = range.dataset.apRange;
        if (kind === 'blur') {
          const value = Math.round(clamp(Number(range.value), 0, 16));
          previewBackground({ blur: value });
          const out = root.querySelector('[data-ap-out="blur"]');
          if (out) out.textContent = `${value} px`;
        } else if (kind === 'dim') {
          const pct = Math.round(clamp(Number(range.value), 0, 80));
          previewBackground({ dim: Math.round(pct) / 100 });
          const out = root.querySelector('[data-ap-out="dim"]');
          if (out) out.textContent = `${pct}%`;
        }
      });

      el.addEventListener('change', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (!target.matches('[data-ap-file]')) return;
        const input = target;
        const file = input.files && input.files[0] ? input.files[0] : null;
        input.value = '';
        if (file) void handleFile(el, file);
      });
    },
  });
}
