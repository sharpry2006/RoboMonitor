import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PRESETS,
  VALID_SPANS,
  createDefaultLayout,
  normalizeDashboardLayout,
} from '../web/js/dashboard-layout.js';

test('dashboard-layout：默认布局包含 4 个内置视角且全部合法', () => {
  const def = createDefaultLayout();
  assert.equal(def.version, 1);
  assert.equal(def.activePresetId, 'captain');
  assert.equal(def.presets.length, 4);
  for (const preset of def.presets) {
    assert.ok(preset.widgets.length >= 5);
    for (const w of preset.widgets) {
      assert.ok(VALID_SPANS.includes(w.span));
    }
  }
});

test('dashboard-layout：损坏输入回退默认，非法组件过滤，span/title 钳制', () => {
  assert.deepEqual(normalizeDashboardLayout(null), createDefaultLayout());
  assert.deepEqual(normalizeDashboardLayout({ presets: [] }), createDefaultLayout());

  const normalized = normalizeDashboardLayout({
    version: 1,
    activePresetId: 'missing-id',
    presets: [
      {
        id: 'custom 1!',
        name: 'A'.repeat(60),
        widgets: [
          { id: 'w1', type: 'unknown', span: 4 },
          { id: 'w2', type: 'native', key: 'missingKey', span: 4 },
          { id: 'w3', type: 'donut', source: 'badSource', title: 'X'.repeat(50), span: 99, visible: false },
          { id: 'w3', type: 'todo', title: '待办', span: 3, options: { items: [{ text: '核对', due: '今天', done: true }, { text: '' }] } },
        ],
      },
    ],
  });

  assert.equal(normalized.presets.length, 1);
  assert.equal(normalized.activePresetId, 'custom-1-');
  assert.equal(normalized.presets[0].name.length, 28);
  assert.equal(normalized.presets[0].widgets.length, 2);
  assert.equal(normalized.presets[0].widgets[0].source, 'taskStatus');
  assert.equal(normalized.presets[0].widgets[0].span, 4);
  assert.equal(normalized.presets[0].widgets[0].visible, false);
  assert.equal(normalized.presets[0].widgets[0].title.length, 28);
  assert.notEqual(normalized.presets[0].widgets[1].id, 'w3');
  assert.equal(normalized.presets[0].widgets[1].options.items.length, 1);
});

test('dashboard-layout：超出最大视角数量与字节限制时正确截断或回退', () => {
  const manyPresets = Array.from({ length: 10 }, (_, i) => ({
    id: `p${i}`,
    name: `视角${i}`,
    widgets: [{ id: `w${i}`, type: 'kpi', source: 'tasksRate', span: 3 }],
  }));
  const capped = normalizeDashboardLayout({ version: 1, activePresetId: 'p0', presets: manyPresets });
  assert.equal(capped.presets.length, MAX_PRESETS);

  const oversized = {
    version: 1,
    activePresetId: 'big',
    presets: [{ id: 'big', name: 'Big', widgets: [{ id: 'w', type: 'todo', options: { blob: 'x'.repeat(40000) } }] }],
  };
  assert.deepEqual(normalizeDashboardLayout(oversized), createDefaultLayout());
});
