import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  canonicalJSON,
  clamp,
  compareLww,
  createLogger,
  createMemoryLogger,
  formatMoney,
  isValidIsoTimestamp,
  minutesBetween,
  normalizeIsoTimestamp,
  nowIso,
  parseLocalDateTime,
  round,
  roundMoney,
  safeTokenEqual,
  todayYmd,
  truncateText,
} from '../src/util.mjs';

test('canonicalJSON：键排序稳定、数组保序、忽略 undefined', () => {
  assert.equal(canonicalJSON({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJSON({ a: 2, b: 1 }), canonicalJSON({ b: 1, a: 2 }));
  assert.equal(canonicalJSON({ x: undefined, y: null }), '{"y":null}');
  assert.equal(canonicalJSON([3, { b: 1, a: 2 }, '中']), '[3,{"a":2,"b":1},"中"]');
  assert.equal(canonicalJSON(undefined), 'null');
  assert.equal(canonicalJSON({ nested: { z: 1, a: [true, false, null] } }), '{"nested":{"a":[true,false,null],"z":1}}');
  // 不同键顺序的同一对象 canonical 结果一致
  const a = { id: 'x', progress: { mechanical: 1, electrical: 2 } };
  const b = { progress: { electrical: 2, mechanical: 1 }, id: 'x' };
  assert.equal(canonicalJSON(a), canonicalJSON(b));
});

test('compareLww：updatedAt 优先，其次 canonicalJSON(data)，deleted 兜底', () => {
  const base = { updatedAt: '2026-12-20T06:00:00.000Z', data: { id: 'a', name: '甲' }, deleted: false };
  const newer = { updatedAt: '2026-12-20T06:00:01.000Z', data: { id: 'a', name: 'A' }, deleted: false };
  const older = { updatedAt: '2026-12-20T05:59:59.000Z', data: { id: 'a', name: 'zzz' }, deleted: false };
  const sameTimeBiggerData = { updatedAt: base.updatedAt, data: { id: 'a', name: '乙' }, deleted: false };
  assert.ok(compareLww(newer, base) > 0);
  assert.ok(compareLww(older, base) < 0);
  assert.equal(compareLww(base, base), 0);
  // 同一时间戳：canonicalJSON 字典序较大者胜
  const bigger = compareLww(sameTimeBiggerData, base);
  const expected = canonicalJSON(sameTimeBiggerData.data) < canonicalJSON(base.data) ? -1 : 1;
  assert.equal(bigger, expected);
  // tombstone 比较时 data 视为 {}
  const live = { updatedAt: base.updatedAt, data: { id: 'a', name: '甲' }, deleted: false };
  const tomb = { updatedAt: base.updatedAt, data: { id: 'a', ignored: true }, deleted: true };
  assert.equal(compareLww(tomb, live), 1, '同时间戳 tombstone 胜出');
  assert.ok(compareLww({ ...tomb, updatedAt: '2026-12-20T06:00:02.000Z' }, live) > 0);
  // 幂等：内容完全相同（忽略 data 的键顺序）返回 0
  const reordered = { updatedAt: base.updatedAt, data: { name: '甲', id: 'a' }, deleted: false };
  assert.equal(compareLww(reordered, base), 0);
});

test('时间工具：本地日期不按 UTC 截断、ISO 校验与归一化、分钟差', () => {
  assert.equal(todayYmd(new Date(2026, 11, 20, 0, 5, 0)), '2026-12-20');
  assert.equal(todayYmd(new Date(2026, 0, 1, 23, 59, 0)), '2026-01-01');
  assert.equal(nowIso(new Date('2026-12-20T06:00:00Z')), '2026-12-20T06:00:00.000Z');
  assert.equal(normalizeIsoTimestamp('2026-12-20T14:00:00+08:00'), '2026-12-20T06:00:00.000Z');
  assert.equal(normalizeIsoTimestamp('2026-12-20'), null);
  assert.equal(normalizeIsoTimestamp('not-a-date'), null);
  assert.equal(isValidIsoTimestamp('2026-12-20T06:00:00.000Z'), true);
  assert.equal(isValidIsoTimestamp('2026-12-20T06:00:00Z'), true);
  assert.equal(isValidIsoTimestamp(12345), false);
  const parsed = parseLocalDateTime('2026-12-20 12:27');
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 11);
  assert.equal(parsed.getDate(), 20);
  assert.equal(parsed.getHours(), 12);
  assert.equal(parsed.getMinutes(), 27);
  assert.equal(parseLocalDateTime('2026-02-31 10:00'), null);
  assert.equal(parseLocalDateTime('bad'), null);
  assert.equal(minutesBetween('2026-10-19 12:27', '2026-10-19 13:13'), 46);
  assert.equal(minutesBetween('2026-10-19 14:13', '2026-10-19 15:00'), 47);
  assert.equal(minutesBetween('2026-10-19 15:00', '2026-10-19 14:00'), null);
  assert.equal(minutesBetween('bad', '2026-10-19 14:00'), null);
  assert.equal(minutesBetween('2026-10-19 14:00', ''), null);
});

test('金额/数值工具：roundMoney、formatMoney、clamp、round', () => {
  assert.equal(roundMoney(0.1 + 0.2), 0.3);
  assert.equal(roundMoney(41820), 41820);
  assert.equal(formatMoney(46320), '¥46,320');
  assert.equal(formatMoney(2900), '¥2,900');
  assert.equal(formatMoney(20.35), '¥20.35');
  assert.equal(formatMoney(-1200), '-¥1,200');
  assert.equal(formatMoney('abc'), '¥0');
  assert.equal(round(50.5), 51);
  assert.equal(round(47.33), 47);
  assert.equal(clamp(150, 0, 100), 100);
  assert.equal(clamp(-3, 0, 100), 0);
});

test('truncateText 与 safeTokenEqual', () => {
  assert.equal(truncateText('abc', 10), 'abc');
  assert.equal(truncateText('abcdef', 4), 'abc…');
  assert.equal(truncateText('abcdef', 4).length, 4);
  assert.equal(safeTokenEqual('secret', 'secret'), true);
  assert.equal(safeTokenEqual('secret', 'secreT'), false);
  assert.equal(safeTokenEqual('secret', 'secret2'), false);
  assert.equal(safeTokenEqual('', ''), true);
  assert.equal(safeTokenEqual('x', null), false);
});

test('AppError 带状态码；日志格式 `[ISO] [LEVEL] message` 且不泄露调用方未传内容', () => {
  const err = new AppError('参数错误', 422);
  assert.equal(err.status, 422);
  assert.equal(err.message, '参数错误');
  assert.ok(err instanceof Error);

  const lines = [];
  const logger = createLogger({
    level: 'debug',
    out: { write: (s) => lines.push(s) },
    err: { write: (s) => lines.push(s) },
    now: () => new Date('2026-12-20T06:00:00Z'),
  });
  logger.debug('d');
  logger.info('i');
  logger.warn('w');
  logger.error('e');
  assert.match(lines[0], /^\[2026-12-20T06:00:00\.000Z\] \[DEBUG\] d\n$/);
  assert.match(lines[1], /^\[2026-12-20T06:00:00\.000Z\] \[INFO\] i\n$/);
  assert.match(lines[2], /\[WARN\] w/);
  assert.match(lines[3], /\[ERROR\] e/);
  const mem = createMemoryLogger();
  mem.warn('x');
  assert.deepEqual(mem.lines, ['[WARN] x']);
});
