import test from 'node:test';
import assert from 'node:assert/strict';
import {
  barsLegendHTML,
  barsSVG,
  donutSVG,
  legendHTML,
  normalizeSlices,
  radarSVG,
} from '../web/js/charts.js';

test('charts：donutSVG 空数据返回占位，单切片生成完整圆弧且含 ARIA', () => {
  const empty = donutSVG({ slices: [] });
  assert.match(empty, /viz-empty/);

  const single = donutSVG({
    slices: [{ key: 'only', label: '唯一分类', value: 120, color: 'var(--accent)' }],
    centerValue: '100%',
    centerLabel: '占比',
    ariaLabel: '测试环形图',
  });
  assert.match(single, /role="img"/);
  assert.match(single, /aria-label="测试环形图"/);
  assert.match(single, /100%/);
  assert.match(single, /data-viz-key="only"/);
  assert.equal(/<script/i.test(single), false);
});

test('charts：pie 模式不渲染中心文本，超过 6 类合并为「其他」', () => {
  const slices = Array.from({ length: 8 }, (_, i) => ({
    key: `k${i}`,
    label: `分类${i}`,
    value: (i + 1) * 10,
  }));
  const norm = normalizeSlices(slices, 6);
  assert.equal(norm.length, 6);
  assert.equal(norm[5].key, '__other__');
  assert.equal(norm[5].label, '其他');
  assert.equal(norm[5].value, 60 + 70 + 80);

  const pie = donutSVG({ slices, mode: 'pie', centerValue: 'SHOULD_HIDE' });
  assert.equal(pie.includes('SHOULD_HIDE'), false);

  const legend = legendHTML(slices, { activeKey: 'k0' });
  assert.match(legend, /aria-pressed="true"/);
  assert.match(legend, /其他/);
});

test('charts：barsSVG 正确转义标签、生成系列柱体与图例', () => {
  const svg = barsSVG({
    groups: [
      { key: 'a', label: '<机械&组>' },
      { key: 'b', label: '电控' },
    ],
    series: [
      { key: 'spent', label: '已支出', color: 'var(--accent)', values: [1200, 800] },
      { key: 'pending', label: '在途', color: 'var(--warning)', values: [300, 0] },
    ],
    activeKey: 'a',
  });
  assert.match(svg, /&lt;机械&amp;组&gt;/);
  assert.equal(svg.includes('<机械&组>'), false);
  assert.match(svg, /data-bar-key="a"/);
  assert.match(svg, /is-active/);
  const legend = barsLegendHTML([{ label: '已支出', color: 'var(--accent)' }]);
  assert.match(legend, /已支出/);
});

test('charts：barsSVG 整数小范围刻度严格对齐整数网格，无四舍五入错位', () => {
  const svg = barsSVG({
    groups: [
      { key: 'm', label: '机械' },
      { key: 'e', label: '电控' },
    ],
    series: [
      { key: 'all', label: '全部', color: 'var(--accent)', values: [5, 3] },
      { key: 'open', label: '在办', color: 'var(--violet)', values: [4, 1] },
    ],
    axisFormat: (v) => String(Math.round(v)),
  });
  const tickLabels = Array.from(svg.matchAll(/text-anchor="end"[^>]*>([^<]+)</g)).map((m) => m[1]);
  assert.deepEqual(tickLabels, ['0', '1', '2', '3', '4', '5']);
  assert.equal(svg.includes('<path class="viz-bar'), true);
});

test('charts：barsSVG 非整数与大整数刻度按步长格式化，无重复错位', () => {
  const cases = [
    { values: [5, 2.5], expected: ['0', '1.25', '2.5', '3.75', '5'] },
    { values: [41, 20], expected: ['0', '10', '20', '30', '40', '50'] },
    { values: [0.9, 0.4], expected: ['0', '0.25', '0.5', '0.75', '1'] },
  ];
  for (const { values, expected } of cases) {
    const svg = barsSVG({
      groups: values.map((_, index) => ({ key: `g${index}`, label: `组${index + 1}` })),
      series: [{ key: 'value', label: '数值', values }],
    });
    const tickLabels = Array.from(svg.matchAll(/text-anchor="end"[^>]*>([^<]+)</g)).map((m) => m[1]);
    assert.deepEqual(tickLabels, expected, `刻度标签：${values.join(', ')}`);
  }
});

test('charts：radarSVG 维度不足返回占位，5 轴生成目标线与可点击顶点', () => {
  const tooFew = radarSVG({ axes: [{ key: 'a', label: 'A', value: 50 }] });
  assert.match(tooFew, /viz-empty/);

  const radar = radarSVG({
    axes: [
      { key: 'mechanical', label: '机械', value: 82 },
      { key: 'electrical', label: '电控', value: 75 },
      { key: 'algorithm', label: '算法', value: 64 },
      { key: 'hardware', label: '硬件', value: 70 },
      { key: 'operations', label: '运营', value: 60 },
    ],
    target: 85,
    activeKey: 'algorithm',
  });
  assert.match(radar, /stroke-dasharray="4 4"/);
  assert.match(radar, /data-radar-key="algorithm"/);
  assert.match(radar, /is-active/);
});
