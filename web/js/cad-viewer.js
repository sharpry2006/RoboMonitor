// 浏览器端 CAD 预览模块：纯 ES module，无第三方依赖；顶层不访问 DOM。
export const CAD_EXTENSIONS = ['step', 'stp', 'sldprt', 'sldasm'];
export const CAD_ACCEPT = '.step,.stp,.sldprt,.sldasm';

const MAX_POINTS = 80000;
const MAX_EDGES = 160000;
const MAX_TRIANGLES = 120000;
const MAX_PREVIEW_SCAN_BYTES = 16 * 1024 * 1024;
const PREVIEW_MIN_BYTES = 1024;
const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_VIEW = { yaw: -24, pitch: 10, zoom: 1 };

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const JPEG_END = [0xff, 0xd9];

const SI_PREFIX_TO_MM = {
  '': 1000,
  EXA: 1e21,
  PETA: 1e18,
  TERA: 1e15,
  GIGA: 1e12,
  MEGA: 1e9,
  KILO: 1e6,
  HECTO: 1e5,
  DECA: 1e4,
  DECI: 100,
  CENTI: 10,
  MILLI: 1,
  MICRO: 1e-3,
  NANO: 1e-6,
  PICO: 1e-9,
  FEMTO: 1e-12,
  ATTO: 1e-15,
};

function asBytes(input) {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(input);
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = input.charCodeAt(i) & 0xff;
    return out;
  }
  return new Uint8Array(0);
}

function inputToText(input) {
  if (typeof input === 'string') return input;
  if (input == null) return '';
  const bytes = asBytes(input);
  if (!bytes.length) return '';
  return new TextDecoder().decode(bytes);
}

function startsWithBytes(bytes, sig) {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

function findBytes(bytes, sig, from = 0, end = bytes.length) {
  const start = Math.max(0, from);
  const limit = Math.min(end, bytes.length) - sig.length;
  if (limit < start) return -1;
  const first = sig[0];
  outer: for (let i = start; i <= limit; i++) {
    if (bytes[i] !== first) continue;
    for (let k = 1; k < sig.length; k++) {
      if (bytes[i + k] !== sig[k]) continue outer;
    }
    return i;
  }
  return -1;
}

function fileExtension(fileName) {
  const base = String(fileName || '').trim().split(/[\\/]/).pop().split(/[?#]/)[0];
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function looksLikeSvg(text) {
  return /<svg(?:\s|>)/i.test(text);
}

export function detectCadFormat(fileName, bytesOrText) {
  try {
    const ext = fileExtension(fileName);
    if (ext === 'step' || ext === 'stp') return 'step';
    if (ext === 'sldprt' || ext === 'sldasm') return 'sldprt';
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif' || ext === 'svg') {
      return 'image';
    }
    if (bytesOrText == null) return 'unknown';
    if (typeof bytesOrText === 'string') {
      if (/ISO-10303-21/i.test(bytesOrText)) return 'step';
      if (looksLikeSvg(bytesOrText)) return 'image';
      return 'unknown';
    }
    const bytes = asBytes(bytesOrText);
    if (!bytes.length) return 'unknown';
    if (startsWithBytes(bytes, OLE_SIGNATURE)) return 'sldprt';
    const sample = bytes.subarray(0, Math.min(bytes.length, 16384));
    const text = new TextDecoder().decode(sample);
    if (/ISO-10303-21/i.test(text)) return 'step';
    if (startsWithBytes(bytes, PNG_SIGNATURE) || startsWithBytes(bytes, JPEG_SIGNATURE)) return 'image';
    if (looksLikeSvg(text)) return 'image';
    return 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

function emptyStepModel(fileName) {
  return {
    format: 'step',
    fileName: fileName == null ? '' : String(fileName),
    schema: '',
    unitScale: 1,
    points: [],
    edges: [],
    triangles: [],
    bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
    stats: {
      entities: 0,
      cartesianPoints: 0,
      vertexPoints: 0,
      edgeCurves: 0,
      faces: 0,
      solids: 0,
      triangles: 0,
      truncated: false,
    },
    error: '',
  };
}

function stripStepComments(text) {
  const n = text.length;
  let out = '';
  let start = 0;
  let i = 0;
  let inStr = false;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (inStr) {
      if (code === 39) {
        if (text.charCodeAt(i + 1) === 39) {
          i += 2;
          continue;
        }
        inStr = false;
      }
      i++;
      continue;
    }
    if (code === 39) {
      inStr = true;
      i++;
      continue;
    }
    if (code === 47 && text.charCodeAt(i + 1) === 42) {
      out += text.slice(start, i);
      i += 2;
      while (i < n && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i++;
      i = i < n ? i + 2 : n;
      start = i;
      continue;
    }
    i++;
  }
  if (start === 0) return text;
  return out + text.slice(start);
}

function detectStepSchema(text) {
  const head = text.slice(0, 16384).toUpperCase();
  if (head.includes('AP242') || head.includes('MANAGED_MODEL_BASED_3D_ENGINEERING')) return 'AP242';
  if (head.includes('AUTOMOTIVE_DESIGN')) return 'AP214';
  if (head.includes('CONFIG_CONTROL_DESIGN')) return 'AP203';
  return '';
}

function detectUnitScale(text) {
  if (/\bINCH\b/i.test(text)) return 25.4;
  const re = /SI_UNIT\s*\(\s*(\$|\.[A-Za-z]+\.)\s*,\s*\.METRE\.\s*\)/gi;
  let match;
  while ((match = re.exec(text))) {
    const prefix = match[1];
    if (prefix === '$') return SI_PREFIX_TO_MM[''];
    const key = prefix.slice(1, -1).toUpperCase();
    if (Object.prototype.hasOwnProperty.call(SI_PREFIX_TO_MM, key)) return SI_PREFIX_TO_MM[key];
  }
  return 1;
}

function splitArgs(text) {
  const args = [];
  let start = 0;
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (inStr) {
      if (code === 39) {
        if (text.charCodeAt(i + 1) === 39) i++;
        else inStr = false;
      }
      continue;
    }
    if (code === 39) {
      inStr = true;
      continue;
    }
    if (code === 40) {
      depth++;
      continue;
    }
    if (code === 41) {
      if (depth > 0) depth--;
      continue;
    }
    if (code === 44 && depth === 0) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

function parseNumberToken(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text === '$' || text === '*') return NaN;
  return Number(text);
}

function parseRefToken(token) {
  const match = /^#\s*(\d+)$/.exec(String(token == null ? '' : token).trim());
  return match ? Number(match[1]) : null;
}

function parseRefList(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text[0] !== '(' || text[text.length - 1] !== ')') return null;
  if (!/^\(\s*(?:#\s*\d+\s*(?:,\s*#\s*\d+\s*)*)?\)$/.test(text)) return null;
  const refs = [];
  const re = /#\s*(\d+)/g;
  let match;
  while ((match = re.exec(text))) refs.push(Number(match[1]));
  return refs;
}

function parseCoordTuple(token) {
  const text = String(token == null ? '' : token).trim();
  if (text.length < 5 || text[0] !== '(' || text[text.length - 1] !== ')') return null;
  const parts = text.slice(1, -1).split(',');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const values = [];
  for (const part of parts) {
    const value = parseNumberToken(part);
    if (!Number.isFinite(value)) return null;
    values.push(value);
  }
  return [values[0], values[1], values.length === 3 ? values[2] : 0];
}

function parseRealTripleList(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text[0] !== '(' || text[text.length - 1] !== ')' || text.includes('#')) return null;
  const re = /\(\s*([^(),]+)\s*,\s*([^(),]+)\s*,\s*([^(),]+)\s*\)/g;
  const coords = [];
  let match;
  while ((match = re.exec(text))) {
    const x = parseNumberToken(match[1]);
    const y = parseNumberToken(match[2]);
    const z = parseNumberToken(match[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    coords.push([x, y, z]);
  }
  return coords.length ? coords : null;
}

function parseIntegerTripleList(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text[0] !== '(' || text[text.length - 1] !== ')') return null;
  const inner = text.slice(1, -1).trim();
  if (!inner || inner[0] !== '(') return null;
  const items = splitArgs(inner);
  const triangles = [];
  for (const item of items) {
    const tuple = item.trim();
    if (tuple.length < 5 || tuple[0] !== '(' || tuple[tuple.length - 1] !== ')') return null;
    const parts = tuple.slice(1, -1).split(',');
    if (parts.length !== 3) return null;
    const tri = [];
    for (const part of parts) {
      const value = part.trim();
      if (!/^\d+$/.test(value)) return null;
      tri.push(Number(value));
    }
    triangles.push(tri);
  }
  return triangles.length ? triangles : null;
}

const TWO_PI = Math.PI * 2;

function parseBoolToken(token) {
  const match = /^\.(T|F|TRUE|FALSE)\.$/i.exec(String(token == null ? '' : token).trim());
  if (!match) return null;
  const value = match[1].toUpperCase();
  return value === 'T' || value === 'TRUE';
}

function parseNumberList(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text[0] !== '(' || text[text.length - 1] !== ')') return null;
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  if (inner.includes('(') || inner.includes('#') || inner.includes("'")) return null;
  const parts = inner.split(',');
  const values = [];
  for (const part of parts) {
    const value = parseNumberToken(part);
    if (!Number.isFinite(value)) return null;
    values.push(value);
  }
  return values;
}

function parseIntegerList(token) {
  const text = String(token == null ? '' : token).trim();
  if (!text || text[0] !== '(' || text[text.length - 1] !== ')') return null;
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const parts = inner.split(',');
  const values = [];
  for (const part of parts) {
    const valueText = part.trim();
    if (!/^[+-]?\d+$/.test(valueText)) return null;
    values.push(Number(valueText));
  }
  return values;
}

function parseBSplineArgs(args, type) {
  let degree = null;
  let ctrlIndex = -1;
  let controlRefs = null;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (degree == null && /^\d+$/.test(arg)) {
      const value = Number(arg);
      if (value >= 1) {
        degree = value;
        continue;
      }
    }
    if (ctrlIndex < 0) {
      const refs = parseRefList(arg);
      if (refs && refs.length >= 1) {
        controlRefs = refs;
        ctrlIndex = i;
      }
    }
  }
  if (!controlRefs) return null;
  let multiplicities = null;
  let multIndex = -1;
  for (let i = ctrlIndex + 1; i < args.length; i++) {
    const list = parseIntegerList(args[i]);
    if (list && list.length >= 2 && list.every((value) => value >= 1)) {
      multiplicities = list;
      multIndex = i;
    }
  }
  let knots = null;
  const expectKnots = /WITH_KNOTS/.test(type);
  if (multiplicities || expectKnots) {
    const from = multIndex >= 0 ? multIndex + 1 : ctrlIndex + 1;
    let fallback = null;
    for (let i = from; i < args.length; i++) {
      const list = parseNumberList(args[i]);
      if (!list || list.length < 2) continue;
      fallback = list;
      if (!multiplicities || list.length === multiplicities.length) {
        knots = list;
        break;
      }
    }
    if (!knots && fallback) knots = fallback;
  }
  return { degree, controlRefs, multiplicities, knots };
}

function isFiniteVec3(value) {
  if (!Array.isArray(value) || value.length < 3) return false;
  return Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2]);
}

function copyVec3(value) {
  return [value[0], value[1], value[2]];
}

function dotVec3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function crossVec3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalizeVec3(value) {
  if (!isFiniteVec3(value)) return null;
  const length = Math.hypot(value[0], value[1], value[2]);
  if (!Number.isFinite(length) || length <= 1e-12) return null;
  return [value[0] / length, value[1] / length, value[2] / length];
}

function distanceVec3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function positiveMod(value, modulus) {
  let result = value % modulus;
  if (result < 0) result += modulus;
  return result;
}

function fallbackSegment(p1, p2) {
  const out = [];
  if (isFiniteVec3(p1)) out.push(copyVec3(p1));
  if (isFiniteVec3(p2)) out.push(copyVec3(p2));
  return out;
}

function curveDiagonal(points) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const point of points) {
    if (!isFiniteVec3(point)) continue;
    if (point[0] < minX) minX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[2] < minZ) minZ = point[2];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] > maxY) maxY = point[1];
    if (point[2] > maxZ) maxZ = point[2];
  }
  if (!Number.isFinite(minX)) return 0;
  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
}

function connectCurveEndpoints(points, p1, p2) {
  if (!points.length) return points;
  const tolerance = Math.max(1e-3, curveDiagonal(points) * 1e-4);
  const first = points[0];
  const last = points[points.length - 1];
  const needsStart = isFiniteVec3(p1) && distanceVec3(first, p1) > tolerance;
  const needsEnd = isFiniteVec3(p2) && distanceVec3(last, p2) > tolerance;
  if (!needsStart && !needsEnd) return points;
  const out = points.slice();
  if (needsStart) out.unshift(copyVec3(p1));
  if (needsEnd) out.push(copyVec3(p2));
  return out;
}

function orientAndConnectCurve(points, p1, p2, sameSense) {
  if (!Array.isArray(points) || !points.length) return [];
  const out = points.map(copyVec3);
  if (sameSense === false) out.reverse();
  return connectCurveEndpoints(out, p1, p2);
}

function curveFrame(center, normal, refDir) {
  if (!isFiniteVec3(center)) return null;
  let n = normalizeVec3(normal);
  if (!n) n = [0, 0, 1];
  let u = null;
  if (isFiniteVec3(refDir)) {
    const dot = dotVec3(refDir, n);
    u = normalizeVec3([
      refDir[0] - n[0] * dot,
      refDir[1] - n[1] * dot,
      refDir[2] - n[2] * dot,
    ]);
  }
  if (!u) {
    if (Math.abs(n[2]) > 0.999) {
      u = [1, 0, 0];
    } else {
      u = normalizeVec3(crossVec3([0, 0, 1], n));
      if (!u) u = [1, 0, 0];
    }
  }
  const projection = dotVec3(u, n);
  u = normalizeVec3([
    u[0] - n[0] * projection,
    u[1] - n[1] * projection,
    u[2] - n[2] * projection,
  ]) || [1, 0, 0];
  const w = normalizeVec3(crossVec3(n, u)) || [0, 1, 0];
  return { center: copyVec3(center), n, u, w };
}

function buildUniformClampedKnots(controlCount, degree) {
  if (controlCount < 2 || degree < 1 || degree > controlCount - 1) return null;
  const total = controlCount + degree + 1;
  const knots = new Array(total);
  let idx = 0;
  for (let i = 0; i <= degree; i++) knots[idx++] = 0;
  const interiorCount = controlCount - degree - 1;
  for (let k = 1; k <= interiorCount; k++) knots[idx++] = k / (interiorCount + 1);
  while (idx < total) knots[idx++] = 1;
  return knots;
}

function findBSplineSpan(lastControlIndex, degree, u, knots) {
  if (u >= knots[lastControlIndex + 1]) return lastControlIndex;
  if (u <= knots[degree]) return degree;
  let low = degree;
  let high = lastControlIndex + 1;
  let mid = Math.floor((low + high) / 2);
  while (u < knots[mid] || u >= knots[mid + 1]) {
    if (u < knots[mid]) high = mid;
    else low = mid;
    mid = Math.floor((low + high) / 2);
  }
  return mid;
}

function evaluateBSpline(control, degree, knots, u) {
  const last = control.length - 1;
  const span = findBSplineSpan(last, degree, u, knots);
  const work = new Array(degree + 1);
  for (let j = 0; j <= degree; j++) {
    const cp = control[span - degree + j];
    if (!isFiniteVec3(cp)) return null;
    work[j] = copyVec3(cp);
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = j + span - degree;
      const denominator = knots[i + degree + 1 - r] - knots[i];
      const alpha = denominator > 1e-15 ? (u - knots[i]) / denominator : 0;
      const prev = work[j - 1];
      const current = work[j];
      work[j] = [
        prev[0] + (current[0] - prev[0]) * alpha,
        prev[1] + (current[1] - prev[1]) * alpha,
        prev[2] + (current[2] - prev[2]) * alpha,
      ];
    }
  }
  return work[degree];
}

function sampleConicCurve(curveDef, p1, p2, sameSense, helpers) {
  const frame = curveFrame(curveDef.center, curveDef.normal, curveDef.refDir);
  if (!frame) return fallbackSegment(p1, p2);
  const c = frame.center;
  const u = frame.u;
  const w = frame.w;
  const isEllipse = curveDef.type === 'ELLIPSE';
  const a = isEllipse ? Number(curveDef.semiAxis1) : Number(curveDef.radius);
  const b = isEllipse ? Number(curveDef.semiAxis2) : a;
  if (!Number.isFinite(a) || a <= 0 || !Number.isFinite(b) || b <= 0) {
    return fallbackSegment(p1, p2);
  }
  const radiusRef = Math.max(a, b);
  const fullCircleFlag = !!(helpers && helpers.fullCircle);
  let full = fullCircleFlag;
  if (!full && p1 && p2) {
    full = distanceVec3(p1, p2) < Math.max(1e-4, radiusRef * 1e-4);
  }
  if (!full && (!p1 || !p2)) return fallbackSegment(p1, p2);
  const angleOf = (point) => {
    const dx = point[0] - c[0];
    const dy = point[1] - c[1];
    const dz = point[2] - c[2];
    const pu = dx * u[0] + dy * u[1] + dz * u[2];
    const pw = dx * w[0] + dy * w[1] + dz * w[2];
    if (isEllipse) return Math.atan2(pw / b, pu / a);
    return Math.atan2(pw, pu);
  };
  const pointAt = (t) => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return [
      c[0] + a * ct * u[0] + b * st * w[0],
      c[1] + a * ct * u[1] + b * st * w[1],
      c[2] + a * ct * u[2] + b * st * w[2],
    ];
  };
  let t1 = 0;
  if (p1) t1 = angleOf(p1);
  else if (p2) t1 = angleOf(p2);
  let delta;
  if (full) {
    delta = (sameSense === false ? -1 : 1) * TWO_PI;
  } else {
    const t2 = angleOf(p2);
    const raw = sameSense === false ? t1 - t2 : t2 - t1;
    let magnitude = positiveMod(raw, TWO_PI);
    if (magnitude < 1e-6) magnitude = TWO_PI;
    delta = sameSense === false ? -magnitude : magnitude;
  }
  const steps = clampNumber(Math.ceil(Math.abs(delta) / (Math.PI / 16)), 2, 48);
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = t1 + (delta * i) / steps;
    points.push(pointAt(t));
  }
  if (!full) {
    if (p1) points[0] = copyVec3(p1);
    if (p2) points[steps] = copyVec3(p2);
  } else {
    const computedStart = points[0];
    const anchorTolerance = Math.max(1e-2, radiusRef * 0.05);
    let anchor = null;
    if (p1 && distanceVec3(p1, computedStart) <= anchorTolerance) {
      anchor = p1;
    } else if (p2 && distanceVec3(p2, computedStart) <= anchorTolerance) {
      anchor = p2;
    }
    if (anchor) {
      points[0] = copyVec3(anchor);
      points[steps] = copyVec3(anchor);
    }
  }
  return points;
}

function sampleBSplineCurve(curveDef, p1, p2, sameSense) {
  const control = Array.isArray(curveDef.control) ? curveDef.control : null;
  if (!control || control.length < 2 || !control.every(isFiniteVec3)) return null;
  const count = control.length;
  let degree = curveDef.degree;
  if (!Number.isInteger(degree) || degree < 1) degree = count - 1;
  if (degree > count - 1) degree = count - 1;
  if (degree < 1) return null;
  let knots = Array.isArray(curveDef.knots) ? curveDef.knots : null;
  let validKnots = false;
  if (knots && knots.length === count + degree + 1) {
    validKnots = true;
    for (let i = 0; i < knots.length; i++) {
      if (!Number.isFinite(knots[i])) {
        validKnots = false;
        break;
      }
      if (i > 0 && knots[i] < knots[i - 1]) {
        validKnots = false;
        break;
      }
    }
    if (validKnots && !(knots[count] - knots[degree] > 1e-12)) validKnots = false;
  }
  if (!validKnots) knots = buildUniformClampedKnots(count, degree);
  if (!knots) return null;
  const minT = knots[degree];
  const maxT = knots[count];
  if (!(Number.isFinite(minT) && Number.isFinite(maxT) && maxT > minT)) return null;
  const samples = clampNumber(count * 4, 8, 48);
  const points = [];
  for (let i = 0; i < samples; i++) {
    const t = samples <= 1 ? minT : minT + (maxT - minT) * (i / (samples - 1));
    const point = evaluateBSpline(control, degree, knots, t);
    if (!isFiniteVec3(point)) return null;
    points.push(point);
  }
  return orientAndConnectCurve(points, p1, p2, sameSense);
}

function sampleCurvePoints(curveDef, p1, p2, sameSense, helpers) {
  const start = isFiniteVec3(p1) ? copyVec3(p1) : null;
  const end = isFiniteVec3(p2) ? copyVec3(p2) : null;
  if (!curveDef || typeof curveDef !== 'object') return fallbackSegment(start, end);
  let result;
  try {
    switch (curveDef.type) {
      case 'LINE':
        return fallbackSegment(start, end);
      case 'CIRCLE':
      case 'ELLIPSE':
        result = sampleConicCurve(curveDef, start, end, sameSense, helpers);
        break;
      case 'B_SPLINE': {
        result = sampleBSplineCurve(curveDef, start, end, sameSense);
        if (!result || result.length < 2) {
          const polygon = Array.isArray(curveDef.control)
            ? curveDef.control.filter(isFiniteVec3).map(copyVec3)
            : [];
          result = polygon.length >= 2
            ? orientAndConnectCurve(polygon, start, end, sameSense)
            : fallbackSegment(start, end);
        }
        break;
      }
      case 'POLYLINE': {
        const list = Array.isArray(curveDef.points) ? curveDef.points : [];
        if (!list.length || !list.every(isFiniteVec3)) {
          result = fallbackSegment(start, end);
        } else {
          result = orientAndConnectCurve(list, start, end, sameSense);
        }
        break;
      }
      default:
        return fallbackSegment(start, end);
    }
  } catch (_) {
    return fallbackSegment(start, end);
  }
  if (!Array.isArray(result) || !result.length) return fallbackSegment(start, end);
  for (const point of result) {
    if (!isFiniteVec3(point)) return fallbackSegment(start, end);
  }
  return result;
}

export function parseStep(text, fileName = '') {
  const model = emptyStepModel(fileName);
  try {
    let source = inputToText(text);
    if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
    if (!source.trim()) {
      model.error = 'STEP 文件为空';
      return model;
    }
    const hasHeader = /ISO-10303-21/i.test(source);
    const hasRecord = /#\s*\d+\s*=/.test(source);
    if (!hasHeader && !hasRecord) {
      model.error = '不是有效的 STEP 文件';
      return model;
    }

    const cleaned = stripStepComments(source);
    const unitScale = detectUnitScale(cleaned);
    model.schema = detectStepSchema(cleaned);
    model.unitScale = unitScale;

    const points = [];
    const pointKeyToIndex = new Map();
    const cartesianPointIndex = new Map();
    const cartesianRaw = new Map();
    const vertexPointRef = new Map();
    const allCartesianIndices = [];
    const edgeDefs = [];
    const polyLoops = [];
    const coordinatesLists = new Map();
    const tessFaces = [];
    const directions = new Map();
    const vectors = new Map();
    const axisPlacements = new Map();
    const curves = new Map();
    const stats = model.stats;
    let truncated = false;
    let pendingTriangles = 0;

    const cleanNumber = (value) => {
      const rounded = Math.round(value * 1e6) / 1e6;
      return rounded === 0 ? 0 : rounded;
    };

    // 传入的已是毫米坐标；CARTESIAN_POINT/COORDINATES_LIST 在调用前先乘 unitScale。
    const addPoint = (rawX, rawY, rawZ) => {
      const x = cleanNumber(rawX);
      const y = cleanNumber(rawY);
      const z = cleanNumber(rawZ);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1;
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      const existing = pointKeyToIndex.get(key);
      if (existing !== undefined) return existing;
      if (points.length >= MAX_POINTS) {
        truncated = true;
        return -1;
      }
      const index = points.length;
      points.push([x, y, z]);
      pointKeyToIndex.set(key, index);
      return index;
    };

    const resolvePointRef = (ref) => {
      if (ref == null) return -1;
      if (vertexPointRef.has(ref)) {
        const pointRef = vertexPointRef.get(ref);
        const index = cartesianPointIndex.get(pointRef);
        return index === undefined ? -1 : index;
      }
      const index = cartesianPointIndex.get(ref);
      return index === undefined ? -1 : index;
    };

    const processRecord = (id, raw) => {
      stats.entities++;
      if (!raw || raw.charCodeAt(0) === 40) return; // 复杂实体跳过几何解析
      const head = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(raw);
      if (!head) return;
      const type = head[1].toUpperCase();
      const open = head[0].length;
      const close = raw.lastIndexOf(')');
      if (close < open) return;

      if (type === 'CARTESIAN_POINT') {
        stats.cartesianPoints++;
        const args = splitArgs(raw.slice(open, close));
        let coord = parseCoordTuple(args[1]);
        if (!coord) {
          for (let i = 0; i < args.length && !coord; i++) coord = parseCoordTuple(args[i]);
        }
        if (!coord) return;
        cartesianRaw.set(id, [coord[0], coord[1], coord[2]]);
        const index = addPoint(coord[0] * unitScale, coord[1] * unitScale, coord[2] * unitScale);
        cartesianPointIndex.set(id, index);
        allCartesianIndices.push(index);
        return;
      }

      if (type === 'DIRECTION') {
        const args = splitArgs(raw.slice(open, close));
        for (let i = 1; i < args.length; i++) {
          const coord = parseCoordTuple(args[i]);
          if (coord) {
            directions.set(id, coord);
            break;
          }
        }
        return;
      }

      if (type === 'VECTOR') {
        const args = splitArgs(raw.slice(open, close));
        let dirRef = null;
        let magnitude = 1;
        for (let i = 1; i < args.length; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) {
            if (dirRef == null) dirRef = ref;
            continue;
          }
          const value = parseNumberToken(args[i]);
          if (Number.isFinite(value)) {
            magnitude = value;
            break;
          }
        }
        if (dirRef != null) vectors.set(id, { dirRef, magnitude });
        return;
      }

      if (type === 'AXIS2_PLACEMENT_3D') {
        const args = splitArgs(raw.slice(open, close));
        const locationRef = args.length > 1 ? parseRefToken(args[1]) : null;
        if (locationRef == null) return;
        const axisRef = args.length > 2 ? parseRefToken(args[2]) : null;
        const refDirRef = args.length > 3 ? parseRefToken(args[3]) : null;
        axisPlacements.set(id, { locationRef, axisRef, refDirRef });
        return;
      }

      if (type === 'VERTEX_POINT') {
        stats.vertexPoints++;
        const args = splitArgs(raw.slice(open, close));
        for (let i = 1; i < args.length; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) {
            vertexPointRef.set(id, ref);
            break;
          }
        }
        return;
      }

      if (type === 'EDGE_CURVE') {
        stats.edgeCurves++;
        const args = splitArgs(raw.slice(open, close));
        const refs = [];
        for (let i = 1; i < args.length && refs.length < 3; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) refs.push(ref);
        }
        let sameSense = true;
        for (let i = 1; i < args.length; i++) {
          const flag = parseBoolToken(args[i]);
          if (flag !== null) {
            sameSense = flag;
            break;
          }
        }
        if (refs.length >= 2) {
          if (edgeDefs.length >= MAX_EDGES) truncated = true;
          else {
            edgeDefs.push({
              v1Ref: refs[0],
              v2Ref: refs[1],
              curveRef: refs.length >= 3 ? refs[2] : null,
              sameSense,
            });
          }
        }
        return;
      }

      if (type === 'LINE') {
        const args = splitArgs(raw.slice(open, close));
        const refs = [];
        for (let i = 1; i < args.length && refs.length < 2; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) refs.push(ref);
        }
        if (refs.length >= 2) curves.set(id, { type: 'LINE', pointRef: refs[0], vectorRef: refs[1] });
        return;
      }

      if (type === 'CIRCLE') {
        const args = splitArgs(raw.slice(open, close));
        let placementRef = null;
        let radius = NaN;
        for (let i = 1; i < args.length; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) {
            if (placementRef == null) placementRef = ref;
            continue;
          }
          const value = parseNumberToken(args[i]);
          if (Number.isFinite(value) && !Number.isFinite(radius)) radius = value;
        }
        if (placementRef != null && Number.isFinite(radius)) {
          curves.set(id, { type: 'CIRCLE', placementRef, radius });
        }
        return;
      }

      if (type === 'ELLIPSE') {
        const args = splitArgs(raw.slice(open, close));
        let placementRef = null;
        const semiAxes = [];
        for (let i = 1; i < args.length; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) {
            if (placementRef == null) placementRef = ref;
            continue;
          }
          const value = parseNumberToken(args[i]);
          if (Number.isFinite(value) && semiAxes.length < 2) semiAxes.push(value);
        }
        if (placementRef != null && semiAxes.length === 2) {
          curves.set(id, {
            type: 'ELLIPSE',
            placementRef,
            semiAxis1: semiAxes[0],
            semiAxis2: semiAxes[1],
          });
        }
        return;
      }

      if (type === 'POLYLINE') {
        const args = splitArgs(raw.slice(open, close));
        for (let i = 1; i < args.length; i++) {
          const refs = parseRefList(args[i]);
          if (refs && refs.length >= 2) {
            curves.set(id, { type: 'POLYLINE', pointRefs: refs });
            break;
          }
        }
        return;
      }

      if (type === 'B_SPLINE_CURVE_WITH_KNOTS'
        || type === 'B_SPLINE_CURVE'
        || type === 'BEZIER_CURVE'
        || type === 'BEZIER_CURVE_WITH_KNOTS'
        || type === 'RATIONAL_B_SPLINE_CURVE_WITH_KNOTS'
        || type === 'RATIONAL_B_SPLINE_CURVE') {
        const args = splitArgs(raw.slice(open, close));
        const def = parseBSplineArgs(args, type);
        if (def) curves.set(id, { type: 'B_SPLINE', ...def });
        return;
      }

      if (type === 'POLY_LOOP') {
        const args = splitArgs(raw.slice(open, close));
        for (const arg of args) {
          if (!arg || arg[0] !== '(') continue;
          const refs = parseRefList(arg);
          if (refs && refs.length >= 2) {
            polyLoops.push(refs);
            break;
          }
        }
        return;
      }

      if (type === 'COORDINATES_LIST') {
        const args = splitArgs(raw.slice(open, close));
        for (const arg of args) {
          if (!arg || arg[0] !== '(') continue;
          const refs = parseRefList(arg);
          if (refs) {
            coordinatesLists.set(id, { refs, base: 1 });
            return;
          }
        }
        for (const arg of args) {
          if (!arg || arg[0] !== '(') continue;
          const coords = parseRealTripleList(arg);
          if (!coords) continue;
          const indices = coords.map((c) => addPoint(c[0] * unitScale, c[1] * unitScale, c[2] * unitScale));
          coordinatesLists.set(id, { indices, base: 0 });
          return;
        }
        return;
      }

      if (type === 'TRIANGULATED_FACE' || type === 'TRIANGULATED_SURFACE_SET') {
        const args = splitArgs(raw.slice(open, close));
        let coordsRef = null;
        for (let i = 1; i < args.length; i++) {
          const ref = parseRefToken(args[i]);
          if (ref != null) {
            coordsRef = ref;
            break;
          }
        }
        let triangles = null;
        for (let i = args.length - 1; i >= 1; i--) {
          const parsed = parseIntegerTripleList(args[i]);
          if (parsed) {
            triangles = parsed;
            break;
          }
        }
        if (!triangles) return;
        const budget = MAX_TRIANGLES - pendingTriangles;
        if (triangles.length > budget) {
          truncated = true;
          if (budget <= 0) return;
          triangles = triangles.slice(0, budget);
        }
        if (triangles.length) {
          tessFaces.push({ coordsRef, triangles });
          pendingTriangles += triangles.length;
        }
        return;
      }

      if (type === 'ADVANCED_FACE' || type === 'FACE_SURFACE' || type === 'FACE') {
        stats.faces++;
        return;
      }

      if (type === 'MANIFOLD_SOLID_BREP' || type === 'BREP_WITH_VOIDS' || type === 'SHELL_BASED_SURFACE_MODEL') {
        stats.solids++;
      }
    };

    const dataMatch = /\bDATA\s*;/i.exec(cleaned);
    let i = dataMatch ? dataMatch.index + dataMatch[0].length : 0;
    const n = cleaned.length;
    while (i < n) {
      const code = cleaned.charCodeAt(i);
      if (code === 32 || code === 9 || code === 10 || code === 13) {
        i++;
        continue;
      }
      if (code === 39) {
        i++;
        while (i < n) {
          if (cleaned.charCodeAt(i) === 39) {
            if (cleaned.charCodeAt(i + 1) === 39) {
              i += 2;
              continue;
            }
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (code !== 35) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < n && cleaned.charCodeAt(j) >= 48 && cleaned.charCodeAt(j) <= 57) j++;
      if (j === i + 1) {
        i++;
        continue;
      }
      let k = j;
      while (k < n) {
        const c = cleaned.charCodeAt(k);
        if (c === 32 || c === 9 || c === 10 || c === 13) k++;
        else break;
      }
      if (cleaned.charCodeAt(k) !== 61) {
        i = j;
        continue;
      }
      const id = Number(cleaned.slice(i + 1, j));
      let p = k + 1;
      let depth = 0;
      let inStr = false;
      let bodyEnd = -1;
      while (p < n) {
        const c = cleaned.charCodeAt(p);
        if (inStr) {
          if (c === 39) {
            if (cleaned.charCodeAt(p + 1) === 39) {
              p += 2;
              continue;
            }
            inStr = false;
          }
          p++;
          continue;
        }
        if (c === 39) {
          inStr = true;
          p++;
          continue;
        }
        if (c === 40) {
          depth++;
          p++;
          continue;
        }
        if (c === 41) {
          if (depth > 0) depth--;
          p++;
          continue;
        }
        if (c === 59 && depth === 0) {
          bodyEnd = p;
          break;
        }
        p++;
      }
      if (bodyEnd < 0) break;
      processRecord(id, cleaned.slice(k + 1, bodyEnd).trim());
      i = bodyEnd + 1;
    }

    const toMillimeters = (raw) => [
      cleanNumber(raw[0] * unitScale),
      cleanNumber(raw[1] * unitScale),
      cleanNumber(raw[2] * unitScale),
    ];

    const resolveCartesianMm = (ref) => {
      if (ref == null) return null;
      const raw = cartesianRaw.get(ref);
      if (!raw) return null;
      const point = toMillimeters(raw);
      if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) return null;
      return point;
    };

    const resolveVertexCoord = (ref) => {
      if (ref == null) return null;
      let pointRef = null;
      if (vertexPointRef.has(ref)) pointRef = vertexPointRef.get(ref);
      else if (cartesianRaw.has(ref)) pointRef = ref;
      if (pointRef == null) return null;
      return resolveCartesianMm(pointRef);
    };

    const resolveDirection = (ref) => {
      if (ref == null) return null;
      const raw = directions.get(ref);
      if (!raw) return null;
      const length = Math.hypot(raw[0], raw[1], raw[2]);
      if (!Number.isFinite(length) || length <= 1e-12) return [1, 0, 0];
      return [raw[0] / length, raw[1] / length, raw[2] / length];
    };

    const resolveVectorDirection = (ref) => {
      if (ref == null) return null;
      const vector = vectors.get(ref);
      if (!vector) return null;
      const dir = resolveDirection(vector.dirRef);
      if (!dir) return null;
      const magnitude = Number.isFinite(vector.magnitude) ? vector.magnitude : 1;
      return magnitude < 0 ? [-dir[0], -dir[1], -dir[2]] : dir;
    };

    const placementCache = new Map();
    const resolvePlacement = (ref) => {
      if (ref == null) return null;
      if (placementCache.has(ref)) return placementCache.get(ref);
      const raw = axisPlacements.get(ref);
      let out = null;
      if (raw) {
        const center = resolveCartesianMm(raw.locationRef);
        if (center) {
          let axis = raw.axisRef != null ? resolveDirection(raw.axisRef) : null;
          if (!axis) axis = [0, 0, 1];
          const refDir = raw.refDirRef != null ? resolveDirection(raw.refDirRef) : null;
          out = { center, axis, refDir };
        }
      }
      placementCache.set(ref, out);
      return out;
    };

    const curveCache = new Map();
    const resolveCurve = (curveRef) => {
      if (curveRef == null) return null;
      if (curveCache.has(curveRef)) return curveCache.get(curveRef);
      const def = curves.get(curveRef);
      let out = null;
      if (def) {
        if (def.type === 'LINE') {
          out = {
            type: 'LINE',
            point: resolveCartesianMm(def.pointRef),
            direction: resolveVectorDirection(def.vectorRef),
          };
        } else if (def.type === 'CIRCLE') {
          const placement = resolvePlacement(def.placementRef);
          const radius = def.radius * unitScale;
          if (placement && Number.isFinite(radius) && radius > 0) {
            out = {
              type: 'CIRCLE',
              center: placement.center,
              normal: placement.axis,
              refDir: placement.refDir,
              radius,
            };
          }
        } else if (def.type === 'ELLIPSE') {
          const placement = resolvePlacement(def.placementRef);
          const semiAxis1 = def.semiAxis1 * unitScale;
          const semiAxis2 = def.semiAxis2 * unitScale;
          if (placement
            && Number.isFinite(semiAxis1) && semiAxis1 > 0
            && Number.isFinite(semiAxis2) && semiAxis2 > 0) {
            out = {
              type: 'ELLIPSE',
              center: placement.center,
              normal: placement.axis,
              refDir: placement.refDir,
              semiAxis1,
              semiAxis2,
            };
          }
        } else if (def.type === 'B_SPLINE') {
          const control = [];
          for (const ref of def.controlRefs) {
            const point = resolveCartesianMm(ref);
            if (point) control.push(point);
          }
          const count = control.length;
          if (count >= 2) {
            let degree = def.degree;
            if (!Number.isInteger(degree) || degree < 1) degree = count - 1;
            if (degree > count - 1) degree = count - 1;
            if (degree >= 1 && degree <= count - 1) {
              let knots = null;
              if (Array.isArray(def.multiplicities) && Array.isArray(def.knots)
                && def.multiplicities.length === def.knots.length
                && def.multiplicities.length >= 2) {
                let total = 0;
                let multsValid = true;
                for (const mult of def.multiplicities) {
                  if (!Number.isInteger(mult) || mult < 1) {
                    multsValid = false;
                    break;
                  }
                  total += mult;
                }
                if (multsValid && total === count + degree + 1) {
                  const expanded = [];
                  for (let i = 0; i < def.multiplicities.length; i++) {
                    for (let k = 0; k < def.multiplicities[i]; k++) expanded.push(def.knots[i]);
                  }
                  let valid = expanded.length === count + degree + 1;
                  if (valid) {
                    for (let i = 0; i < expanded.length; i++) {
                      if (!Number.isFinite(expanded[i])) {
                        valid = false;
                        break;
                      }
                      if (i > 0 && expanded[i] < expanded[i - 1]) {
                        valid = false;
                        break;
                      }
                    }
                  }
                  if (valid && !(expanded[count] - expanded[degree] > 1e-12)) valid = false;
                  if (valid) knots = expanded;
                }
              }
              if (!knots) knots = buildUniformClampedKnots(count, degree);
              if (knots) out = { type: 'B_SPLINE', control, degree, knots };
            }
          }
        } else if (def.type === 'POLYLINE') {
          const list = [];
          for (const ref of def.pointRefs) {
            const point = resolveCartesianMm(ref);
            if (point) list.push(point);
          }
          if (list.length >= 2) out = { type: 'POLYLINE', points: list };
        }
      }
      curveCache.set(curveRef, out);
      return out;
    };

    const edges = [];
    const addEdge = (a, b) => {
      if (a < 0 || b < 0 || a === b) return true;
      if (edges.length >= MAX_EDGES) {
        truncated = true;
        return false;
      }
      edges.push([a, b]);
      return true;
    };

    const addPolylineEdges = (polyline) => {
      if (!Array.isArray(polyline) || polyline.length < 2) return true;
      let previous = -1;
      for (const point of polyline) {
        if (!isFiniteVec3(point)) {
          previous = -1;
          continue;
        }
        const index = addPoint(point[0], point[1], point[2]);
        if (index < 0) {
          truncated = true;
          previous = -1;
          continue;
        }
        if (previous >= 0 && !addEdge(previous, index)) return false;
        previous = index;
      }
      return true;
    };

    let edgeStop = false;
    for (const def of edgeDefs) {
      if (edgeStop) break;
      const p1 = resolveVertexCoord(def.v1Ref);
      const p2 = resolveVertexCoord(def.v2Ref);
      const curve = resolveCurve(def.curveRef);
      let sampled;
      try {
        sampled = sampleCurvePoints(curve, p1, p2, def.sameSense, {
          fullCircle: def.v1Ref === def.v2Ref,
        });
      } catch (_) {
        sampled = p1 && p2 ? [p1, p2] : [];
      }
      if (!addPolylineEdges(sampled)) edgeStop = true;
    }
    let polyStop = false;
    for (const refs of polyLoops) {
      if (polyStop) break;
      if (refs.length < 2) continue;
      const resolved = refs.map(resolvePointRef);
      for (let k = 0; k < resolved.length; k++) {
        if (!addEdge(resolved[k], resolved[(k + 1) % resolved.length])) {
          polyStop = true;
          break;
        }
      }
    }

    const triangles = [];
    let triangleStop = false;
    for (const face of tessFaces) {
      if (triangleStop) break;
      const info = face.coordsRef != null ? coordinatesLists.get(face.coordsRef) : null;
      let indices;
      let base = 1;
      if (info) {
        if (info.indices) {
          indices = info.indices;
          base = info.base;
        } else {
          indices = info.refs.map(resolvePointRef);
          base = info.base;
        }
      } else {
        indices = allCartesianIndices;
        base = 1;
      }
      if (base === 1 && face.triangles.some((t) => t[0] === 0 || t[1] === 0 || t[2] === 0)) base = 0;
      for (const tri of face.triangles) {
        if (triangles.length >= MAX_TRIANGLES) {
          truncated = true;
          triangleStop = true;
          break;
        }
        const a = indices[tri[0] - base];
        const b = indices[tri[1] - base];
        const c = indices[tri[2] - base];
        if (a === undefined || b === undefined || c === undefined) continue;
        if (a < 0 || b < 0 || c < 0) continue;
        if (a === b || b === c || a === c) continue;
        triangles.push([a, b, c]);
      }
    }

    let bbox = { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
    if (points.length) {
      const referenced = new Uint8Array(points.length);
      let referencedCount = 0;
      for (const edge of edges) {
        for (let k = 0; k < 2; k++) {
          const index = edge[k];
          if (index >= 0 && index < points.length && !referenced[index]) {
            referenced[index] = 1;
            referencedCount++;
          }
        }
      }
      for (const tri of triangles) {
        for (let k = 0; k < 3; k++) {
          const index = tri[k];
          if (index >= 0 && index < points.length && !referenced[index]) {
            referenced[index] = 1;
            referencedCount++;
          }
        }
      }
      const useAllPoints = referencedCount === 0;
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (let index = 0; index < points.length; index++) {
        if (!useAllPoints && !referenced[index]) continue;
        const [x, y, z] = points[index];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      if (Number.isFinite(minX)) {
        bbox = {
          min: [cleanNumber(minX), cleanNumber(minY), cleanNumber(minZ)],
          max: [cleanNumber(maxX), cleanNumber(maxY), cleanNumber(maxZ)],
          size: [cleanNumber(maxX - minX), cleanNumber(maxY - minY), cleanNumber(maxZ - minZ)],
        };
      }
    }

    model.points = points;
    model.edges = edges;
    model.triangles = triangles;
    model.bbox = bbox;
    model.stats.triangles = triangles.length;
    model.stats.truncated = truncated;
    if (!points.length) model.error = '未在 STEP 文件中找到可预览的几何';
    return model;
  } catch (_) {
    const failed = emptyStepModel(fileName);
    failed.error = 'STEP 解析失败，文件可能已损坏';
    return failed;
  }
}

function scanEmbeddedPreview(bytes) {
  const limit = Math.min(bytes.length, MAX_PREVIEW_SCAN_BYTES);
  let pos = 0;
  let scanPng = true;
  let scanJpeg = true;
  while (pos < limit && (scanPng || scanJpeg)) {
    const pngAt = scanPng ? findBytes(bytes, PNG_SIGNATURE, pos, limit) : -1;
    const jpgAt = scanJpeg ? findBytes(bytes, JPEG_SIGNATURE, pos, limit) : -1;
    if (pngAt < 0 && jpgAt < 0) break;
    const usePng = pngAt >= 0 && (jpgAt < 0 || pngAt <= jpgAt);
    const start = usePng ? pngAt : jpgAt;
    if (usePng) {
      const iend = findBytes(bytes, PNG_IEND, start + PNG_SIGNATURE.length, limit);
      if (iend < 0) {
        scanPng = false;
        continue;
      }
      const end = iend + PNG_IEND.length;
      const length = end - start;
      if (length >= PREVIEW_MIN_BYTES && length <= PREVIEW_MAX_BYTES) {
        return { mime: 'image/png', bytes: new Uint8Array(bytes.subarray(start, end)) };
      }
      pos = end;
      continue;
    }
    const iend = findBytes(bytes, JPEG_END, start + JPEG_SIGNATURE.length, limit);
    if (iend < 0) {
      scanJpeg = false;
      continue;
    }
    const end = iend + JPEG_END.length;
    const length = end - start;
    if (length >= PREVIEW_MIN_BYTES && length <= PREVIEW_MAX_BYTES) {
      return { mime: 'image/jpeg', bytes: new Uint8Array(bytes.subarray(start, end)) };
    }
    pos = end;
  }
  return null;
}

export function parseSldprt(buffer, name = '') {
  let bytes;
  try {
    bytes = asBytes(buffer);
  } catch (_) {
    bytes = new Uint8Array(0);
  }
  const fileName = name == null ? '' : String(name);
  const ole = startsWithBytes(bytes, OLE_SIGNATURE);
  const preview = scanEmbeddedPreview(bytes);
  let note;
  if (ole && preview) note = '检测到 SolidWorks OLE 复合文档结构，已提取内嵌预览图';
  else if (ole) note = '检测到 SolidWorks OLE 复合文档结构，未找到内嵌预览图';
  else if (preview) note = '未检测到 OLE 复合文档，但已提取内嵌预览图';
  else note = '未检测到 OLE 复合文档结构，也未找到内嵌预览图';
  return {
    format: 'sldprt',
    fileName,
    ole,
    size: bytes.length,
    preview,
    note,
  };
}

export function parseCadFile(fileName, arrayBuffer) {
  try {
    const format = detectCadFormat(fileName, arrayBuffer);
    if (format === 'step') {
      return { kind: 'step', model: parseStep(inputToText(arrayBuffer), fileName) };
    }
    if (format === 'sldprt') {
      return { kind: 'sldprt', info: parseSldprt(arrayBuffer, fileName) };
    }
    if (format === 'image') {
      return { kind: 'unknown', reason: '图片文件请使用图片预览' };
    }
    return { kind: 'unknown', reason: '无法识别的文件格式，仅支持 STEP / SLDPRT / SLDASM' };
  } catch (_) {
    return { kind: 'unknown', reason: '文件解析失败' };
  }
}

function formatCount(value) {
  const n = Number(value);
  const rounded = Number.isFinite(n) ? Math.round(n) : 0;
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDimension(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  if (Object.is(rounded, -0) || rounded === 0) return '0';
  const parts = rounded.toFixed(2).replace(/\.?0+$/, '').split('.');
  parts[0] = formatCount(Number(parts[0]));
  return parts.join('.');
}

function formatBytesSize(bytes) {
  const n = Number(bytes);
  const value = Number.isFinite(n) && n > 0 ? n : 0;
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function cadSummary(modelOrInfo) {
  if (!modelOrInfo || typeof modelOrInfo !== 'object') return '';
  const isSldprt = modelOrInfo.format === 'sldprt'
    || ('preview' in modelOrInfo && 'ole' in modelOrInfo && !('points' in modelOrInfo));
  if (isSldprt) {
    const previewText = modelOrInfo.preview ? '内嵌预览可用' : '需 SolidWorks 打开';
    return `SLDPRT · ${formatBytesSize(modelOrInfo.size)} · ${previewText}`;
  }
  if (modelOrInfo.error) return `STEP · ${modelOrInfo.error}`;
  const schema = modelOrInfo.schema || '';
  const pointCount = Array.isArray(modelOrInfo.points) ? modelOrInfo.points.length : 0;
  const edgeCount = Array.isArray(modelOrInfo.edges) ? modelOrInfo.edges.length : 0;
  const faces = modelOrInfo.stats ? modelOrInfo.stats.faces : 0;
  const size = modelOrInfo.bbox && Array.isArray(modelOrInfo.bbox.size)
    ? modelOrInfo.bbox.size
    : [0, 0, 0];
  const dims = `${formatDimension(size[0])} × ${formatDimension(size[1])} × ${formatDimension(size[2])} mm`;
  const head = schema ? `STEP ${schema}` : 'STEP';
  const truncated = modelOrInfo.stats && modelOrInfo.stats.truncated ? ' · 已截断' : '';
  return `${head} · ${formatCount(pointCount)} 点 · ${formatCount(edgeCount)} 边 · ${formatCount(faces)} 面 · ${dims}${truncated}`;
}

function clampNumber(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clipSegmentToRect(x1, y1, z1, x2, y2, z2, width, height) {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1, width - x1, y1, height - y1];
  for (let i = 0; i < 4; i++) {
    const pi = p[i];
    const qi = q[i];
    if (pi === 0) {
      if (qi < 0) return null;
      continue;
    }
    const ratio = qi / pi;
    if (pi < 0) {
      if (ratio > t1) return null;
      if (ratio > t0) t0 = ratio;
    } else {
      if (ratio < t0) return null;
      if (ratio < t1) t1 = ratio;
    }
  }
  if (t0 > t1) return null;
  const ax = clampNumber(x1 + dx * t0, 0, width);
  const ay = clampNumber(y1 + dy * t0, 0, height);
  const bx = clampNumber(x1 + dx * t1, 0, width);
  const by = clampNumber(y1 + dy * t1, 0, height);
  if (ax === bx && ay === by) return null;
  return {
    x1: ax,
    y1: ay,
    x2: bx,
    y2: by,
    depth: z1 + (z2 - z1) * ((t0 + t1) / 2),
  };
}

function intersectVertical(a, b, x) {
  const dx = b[0] - a[0];
  if (Math.abs(dx) < 1e-12) return [x, a[1]];
  const t = (x - a[0]) / dx;
  return [x, a[1] + (b[1] - a[1]) * t];
}

function intersectHorizontal(a, b, y) {
  const dy = b[1] - a[1];
  if (Math.abs(dy) < 1e-12) return [a[0], y];
  const t = (y - a[1]) / dy;
  return [a[0] + (b[0] - a[0]) * t, y];
}

function clipPolygonToRect(poly, width, height) {
  const planes = [
    { inside: (p) => p[0] >= 0, intersect: (a, b) => intersectVertical(a, b, 0) },
    { inside: (p) => p[0] <= width, intersect: (a, b) => intersectVertical(a, b, width) },
    { inside: (p) => p[1] >= 0, intersect: (a, b) => intersectHorizontal(a, b, 0) },
    { inside: (p) => p[1] <= height, intersect: (a, b) => intersectHorizontal(a, b, height) },
  ];
  let out = poly;
  for (const plane of planes) {
    if (!out.length) break;
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const current = input[i];
      const previous = input[(i + input.length - 1) % input.length];
      const currentInside = plane.inside(current);
      const previousInside = plane.inside(previous);
      if (currentInside) {
        if (!previousInside) out.push(plane.intersect(previous, current));
        out.push(current);
      } else if (previousInside) {
        out.push(plane.intersect(previous, current));
      }
    }
  }
  return out.map(([x, y]) => [clampNumber(x, 0, width), clampNumber(y, 0, height)]);
}

function validPositive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function projectModel(model, view, width, height) {
  const emptyResult = { lines: [], tris: [], points: [], scale: 0 };
  try {
    const rawPoints = model && Array.isArray(model.points) ? model.points : [];
    if (!rawPoints.length) return emptyResult;
    const w = validPositive(width, 640);
    const h = validPositive(height, 480);
    const yawValue = Number(view?.yaw);
    const pitchValue = Number(view?.pitch);
    const zoomValue = Number(view?.zoom);
    const yawDeg = Number.isFinite(yawValue) ? yawValue : DEFAULT_VIEW.yaw;
    const pitchDeg = Number.isFinite(pitchValue) ? pitchValue : DEFAULT_VIEW.pitch;
    const zoom = Number.isFinite(zoomValue) && zoomValue > 0 ? zoomValue : DEFAULT_VIEW.zoom;

    const bbox = model.bbox;
    let centerX = 0;
    let centerY = 0;
    let centerZ = 0;
    const hasBbox = bbox && Array.isArray(bbox.min) && Array.isArray(bbox.max)
      && bbox.min.length >= 3 && bbox.max.length >= 3
      && Number.isFinite(Number(bbox.min[0])) && Number.isFinite(Number(bbox.min[1]))
      && Number.isFinite(Number(bbox.min[2])) && Number.isFinite(Number(bbox.max[0]))
      && Number.isFinite(Number(bbox.max[1])) && Number.isFinite(Number(bbox.max[2]));
    if (hasBbox) {
      centerX = (Number(bbox.min[0]) + Number(bbox.max[0])) / 2;
      centerY = (Number(bbox.min[1]) + Number(bbox.max[1])) / 2;
      centerZ = (Number(bbox.min[2]) + Number(bbox.max[2])) / 2;
    } else {
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (const point of rawPoints) {
        if (!Array.isArray(point) || point.length < 3) continue;
        const x = Number(point[0]) || 0;
        const y = Number(point[1]) || 0;
        const z = Number(point[2]) || 0;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      if (!Number.isFinite(minX)) return emptyResult;
      centerX = (minX + maxX) / 2;
      centerY = (minY + maxY) / 2;
      centerZ = (minZ + maxZ) / 2;
    }

    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const pointCount = rawPoints.length;
    const rotX = new Float64Array(pointCount);
    const rotY = new Float64Array(pointCount);
    const rotZ = new Float64Array(pointCount);
    const valid = new Uint8Array(pointCount);
    let minRX = Infinity;
    let maxRX = -Infinity;
    let minRY = Infinity;
    let maxRY = -Infinity;
    let anyValid = false;
    for (let i = 0; i < pointCount; i++) {
      const point = rawPoints[i];
      if (!Array.isArray(point) || point.length < 3) continue;
      const x = Number(point[0]);
      const y = Number(point[1]);
      const z = Number(point[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const dx = x - centerX;
      const dy = y - centerY;
      const dz = z - centerZ;
      const x1 = dx * cy + dz * sy;
      const z1 = -dx * sy + dz * cy;
      const y2 = dy * cp - z1 * sp;
      const z2 = dy * sp + z1 * cp;
      rotX[i] = x1;
      rotY[i] = y2;
      rotZ[i] = z2;
      valid[i] = 1;
      anyValid = true;
      if (!hasBbox) {
        if (x1 < minRX) minRX = x1;
        if (x1 > maxRX) maxRX = x1;
        if (y2 < minRY) minRY = y2;
        if (y2 > maxRY) maxRY = y2;
      }
    }
    if (!anyValid) return emptyResult;
    if (hasBbox) {
      const minX = Number(bbox.min[0]);
      const minY = Number(bbox.min[1]);
      const minZ = Number(bbox.min[2]);
      const maxX = Number(bbox.max[0]);
      const maxY = Number(bbox.max[1]);
      const maxZ = Number(bbox.max[2]);
      for (let corner = 0; corner < 8; corner++) {
        const dx = (corner & 1 ? maxX : minX) - centerX;
        const dy = (corner & 2 ? maxY : minY) - centerY;
        const dz = (corner & 4 ? maxZ : minZ) - centerZ;
        const x1 = dx * cy + dz * sy;
        const z1 = -dx * sy + dz * cy;
        const y2 = dy * cp - z1 * sp;
        if (x1 < minRX) minRX = x1;
        if (x1 > maxRX) maxRX = x1;
        if (y2 < minRY) minRY = y2;
        if (y2 > maxRY) maxRY = y2;
      }
    }
    if (!Number.isFinite(minRX)) return emptyResult;

    const halfSpanX = Math.max(Math.abs(minRX), Math.abs(maxRX));
    const halfSpanY = Math.max(Math.abs(minRY), Math.abs(maxRY));
    const fitX = halfSpanX > 1e-9 ? (w * 0.4) / halfSpanX : Infinity;
    const fitY = halfSpanY > 1e-9 ? (h * 0.4) / halfSpanY : Infinity;
    let scale = Math.min(fitX, fitY);
    if (!Number.isFinite(scale)) scale = Math.min(w, h) * 0.4;
    scale *= zoom;
    if (!Number.isFinite(scale) || scale <= 0) return emptyResult;

    const cx = w / 2;
    const cyPixel = h / 2;
    const projectX = (rx) => cx + rx * scale;
    const projectY = (ry) => cyPixel - ry * scale;

    const projectedPoints = [];
    for (let i = 0; i < pointCount; i++) {
      if (!valid[i]) continue;
      projectedPoints.push([
        clampNumber(projectX(rotX[i]), 0, w),
        clampNumber(projectY(rotY[i]), 0, h),
      ]);
    }

    const rawEdges = [];
    const modelEdges = model && Array.isArray(model.edges) ? model.edges : [];
    for (const edge of modelEdges) {
      if (!Array.isArray(edge) || edge.length < 2) continue;
      const a = edge[0];
      const b = edge[1];
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
      if (a === b || a < 0 || b < 0 || a >= pointCount || b >= pointCount) continue;
      if (!valid[a] || !valid[b]) continue;
      rawEdges.push([a, b]);
    }
    const modelTriangles = model && Array.isArray(model.triangles) ? model.triangles : [];
    if (!rawEdges.length && modelTriangles.length) {
      const seen = new Set();
      const n = pointCount;
      for (const tri of modelTriangles) {
        if (!Array.isArray(tri) || tri.length < 3) continue;
        const a = tri[0];
        const b = tri[1];
        const c = tri[2];
        if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c)) continue;
        if (a < 0 || b < 0 || c < 0 || a >= n || b >= n || c >= n) continue;
        if (!valid[a] || !valid[b] || !valid[c]) continue;
        const pairs = [[a, b], [b, c], [c, a]];
        for (const [u, v] of pairs) {
          if (u === v) continue;
          const lo = u < v ? u : v;
          const hi = u < v ? v : u;
          const key = lo * n + hi;
          if (seen.has(key)) continue;
          seen.add(key);
          if (rawEdges.length >= MAX_EDGES) break;
          rawEdges.push([u, v]);
        }
      }
    }

    const lines = [];
    for (const [a, b] of rawEdges) {
      const clipped = clipSegmentToRect(
        projectX(rotX[a]), projectY(rotY[a]), rotZ[a],
        projectX(rotX[b]), projectY(rotY[b]), rotZ[b],
        w, h,
      );
      if (clipped) lines.push(clipped);
    }

    const tris = [];
    for (const tri of modelTriangles) {
      if (!Array.isArray(tri) || tri.length < 3) continue;
      const a = tri[0];
      const b = tri[1];
      const c = tri[2];
      if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c)) continue;
      const n = pointCount;
      if (a < 0 || b < 0 || c < 0 || a >= n || b >= n || c >= n) continue;
      if (!valid[a] || !valid[b] || !valid[c]) continue;
      const ax = rotX[a];
      const ay = rotY[a];
      const az = rotZ[a];
      const bx = rotX[b];
      const by = rotY[b];
      const bz = rotZ[b];
      const cx3 = rotX[c];
      const cy3 = rotY[c];
      const cz3 = rotZ[c];
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx3 - ax;
      const vy = cy3 - ay;
      const vz = cz3 - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      const shade = length > 1e-12 ? 0.35 + 0.65 * Math.abs(nz / length) : 0.55;
      const depth = (az + bz + cz3) / 3;
      const polygon = [
        [projectX(ax), projectY(ay)],
        [projectX(bx), projectY(by)],
        [projectX(cx3), projectY(cy3)],
      ];
      const clipped = clipPolygonToRect(polygon, w, h);
      if (clipped.length < 3) continue;
      tris.push({ pts: clipped, depth, shade });
    }

    return { lines, tris, points: projectedPoints, scale };
  } catch (_) {
    return emptyResult;
  }
}

export function drawCadModel(canvas, model, view, palette) {
  const failed = { ok: false, points: 0, edges: 0, triangles: 0 };
  if (!canvas || typeof canvas.getContext !== 'function') return failed;
  const dprRatio = Number(globalThis.devicePixelRatio);
  const dpr = Math.min(2, Math.max(1, Number.isFinite(dprRatio) ? dprRatio : 1));
  const width = validPositive(canvas.clientWidth, 640);
  const height = validPositive(canvas.clientHeight, 480);
  const bitmapWidth = Math.max(1, Math.round(width * dpr));
  const bitmapHeight = Math.max(1, Math.round(height * dpr));
  let ctx;
  try {
    canvas.width = bitmapWidth;
    canvas.height = bitmapHeight;
    ctx = canvas.getContext('2d');
  } catch (_) {
    return failed;
  }
  if (!ctx) return failed;

  const colors = {
    line: palette && palette.line ? palette.line : '#8fd8ff',
    accent: palette && palette.accent ? palette.accent : '#58dcff',
    fill: palette && palette.fill ? palette.fill : '#4fc3f7',
    point: palette && palette.point ? palette.point : '#c7f3ff',
  };
  const call = (name, ...args) => {
    if (typeof ctx[name] === 'function') ctx[name](...args);
  };

  try {
    const projected = projectModel(model, view, width, height);
    call('clearRect', 0, 0, bitmapWidth, bitmapHeight);
    call('save');

    if (projected.tris.length) {
      const sorted = projected.tris.slice().sort((a, b) => a.depth - b.depth);
      ctx.fillStyle = colors.fill;
      for (const tri of sorted) {
        if (!tri.pts || tri.pts.length < 3) continue;
        ctx.globalAlpha = clampNumber(0.08 + (Number(tri.shade) || 0.5) * 0.22, 0.08, 0.35);
        call('beginPath');
        call('moveTo', tri.pts[0][0] * dpr, tri.pts[0][1] * dpr);
        for (let i = 1; i < tri.pts.length; i++) {
          call('lineTo', tri.pts[i][0] * dpr, tri.pts[i][1] * dpr);
        }
        call('closePath');
        call('fill');
      }
    }

    if (projected.lines.length) {
      let minDepth = Infinity;
      let maxDepth = -Infinity;
      for (const line of projected.lines) {
        const depth = Number(line.depth) || 0;
        if (depth < minDepth) minDepth = depth;
        if (depth > maxDepth) maxDepth = depth;
      }
      const depthSpan = maxDepth - minDepth;
      const buckets = Array.from({ length: 16 }, () => []);
      for (const line of projected.lines) {
        const depth = Number(line.depth) || 0;
        const norm = depthSpan > 1e-9 ? (depth - minDepth) / depthSpan : 0.5;
        const bucket = Math.max(0, Math.min(15, Math.floor(norm * 15.999)));
        buckets[bucket].push(line);
      }
      ctx.strokeStyle = colors.line;
      const baseLineWidth = Math.max(1, dpr);
      if ('lineCap' in ctx) ctx.lineCap = 'round';
      if ('lineJoin' in ctx) ctx.lineJoin = 'round';
      for (let b = 0; b < buckets.length; b++) {
        const list = buckets[b];
        if (!list.length) continue;
        ctx.globalAlpha = depthSpan > 1e-9 ? 0.4 + (b / 15) * 0.55 : 0.72;
        ctx.lineWidth = Math.max(1, baseLineWidth * (0.85 + (b / 15) * 0.3));
        call('beginPath');
        for (const line of list) {
          call('moveTo', line.x1 * dpr, line.y1 * dpr);
          call('lineTo', line.x2 * dpr, line.y2 * dpr);
        }
        call('stroke');
      }
    } else if (projected.points.length) {
      const useArc = typeof ctx.arc === 'function';
      if (useArc) {
        ctx.fillStyle = colors.accent;
        ctx.globalAlpha = 0.3;
        call('beginPath');
        for (const [x, y] of projected.points) {
          call('moveTo', x * dpr + 3 * dpr, y * dpr);
          call('arc', x * dpr, y * dpr, 3 * dpr, 0, Math.PI * 2);
        }
        call('fill');
        ctx.fillStyle = colors.point;
        ctx.globalAlpha = 0.95;
        call('beginPath');
        for (const [x, y] of projected.points) {
          call('moveTo', x * dpr + 2 * dpr, y * dpr);
          call('arc', x * dpr, y * dpr, 2 * dpr, 0, Math.PI * 2);
        }
        call('fill');
      } else {
        ctx.fillStyle = colors.point;
        ctx.globalAlpha = 0.95;
        for (const [x, y] of projected.points) {
          call('fillRect', x * dpr - 2 * dpr, y * dpr - 2 * dpr, 4 * dpr, 4 * dpr);
        }
      }
    }

    call('restore');
    return {
      ok: true,
      points: projected.points.length,
      edges: projected.lines.length,
      triangles: projected.tris.length,
    };
  } catch (_) {
    return failed;
  }
}
