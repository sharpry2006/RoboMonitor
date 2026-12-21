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
