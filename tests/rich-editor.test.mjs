import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_META, BLOCK_TYPES, blocksToMarkdown, createRichEditor, indentBlock, inlineHtmlToMarkdown,
  inlineMarkdownToHtml, insertTableColumn, insertTableRow, makeBlock, markdownToBlocks,
  mergeBlockIntoPrevious, moveBlock, mountRichEditor, normalizeBlocks, removeTableColumn,
  removeTableRow, splitBlockAt,
} from '../web/js/rich-editor.js';
import { renderMarkdown } from '../web/js/markdown.js';

function typesOf(blocks) {
  return blocks.map((block) => block.type);
}

function plain(html) {
  return String(html).replace(/<[^>]+>/g, '');
}

test('1. 标题/段落/分隔线/空文档转换与 roundtrip', () => {
  const md = '# 一级标题\n\n## 二级标题\n\n### 三级标题\n\n正文第一段，带 **粗体** 与 `代码`。\n\n---\n\n收尾段落\n';
  const blocks = markdownToBlocks(md);
  assert.deepEqual(typesOf(blocks), ['h1', 'h2', 'h3', 'paragraph', 'divider', 'paragraph']);
  assert.equal(blocks[0].html, '一级标题');
  assert.ok(blocks[3].html.includes('<strong>粗体</strong>'));
  assert.ok(blocks[3].html.includes('<code>代码</code>'));
  const out = blocksToMarkdown(blocks);
  assert.equal(out, md);
  assert.equal(blocksToMarkdown(markdownToBlocks(out)), md);

  // 空文档
  assert.deepEqual(markdownToBlocks(''), []);
  assert.deepEqual(markdownToBlocks('   \n\n  '), []);
  assert.equal(blocksToMarkdown([]), '');
  assert.equal(blocksToMarkdown(markdownToBlocks('')), '');
  // 标题层级 >3 归为 h3
  assert.deepEqual(typesOf(markdownToBlocks('#### 四级')), ['h3']);
  // 空块忽略
  const withEmpty = [...blocks];
  withEmpty.splice(1, 0, makeBlock('paragraph'), makeBlock('h2'), makeBlock('bullet'));
  assert.equal(blocksToMarkdown(withEmpty), md);
  // 以分割线开头的文档不会被误判为 frontmatter，且可稳定往返
  const dividerFirst = '---\n\n段落\n\n---\n\n---\n';
  const dfBlocks = markdownToBlocks(dividerFirst);
  assert.deepEqual(typesOf(dfBlocks), ['divider', 'paragraph', 'divider', 'divider']);
  assert.equal(blocksToMarkdown(dfBlocks), dividerFirst);
  // 真正的 frontmatter 仍被剥离
  const fm = markdownToBlocks('---\ntitle: 标题\ntags:\n  - a\n---\n\n# 正文\n');
  assert.deepEqual(typesOf(fm), ['h1']);
  assert.equal(fm[0].html, '正文');
});

test('2. 无序/有序/嵌套列表（indent）与 todo 勾选状态转换', () => {
  const md = '- 一\n  - 子项\n    - 孙项\n1. 第一\n2. 第二\n  1. 子编号\n- [ ] 未完成\n- [x] 已完成\n- [X] 大写完成\n';
  const blocks = markdownToBlocks(md);
  assert.deepEqual(typesOf(blocks), [
    'bullet', 'bullet', 'bullet', 'numbered', 'numbered', 'numbered',
    'todo', 'todo', 'todo',
  ]);
  assert.deepEqual(blocks.map((b) => b.indent), [0, 1, 2, 0, 0, 1, 0, 0, 0]);
  assert.deepEqual(blocks.slice(6).map((b) => b.checked), [false, true, true]);
  assert.equal(blocks[0].html, '一');
  assert.equal(blocks[2].html, '孙项');
  assert.equal(blocksToMarkdown(blocks), md.replace('- [X]', '- [x]'));
  assert.equal(blocksToMarkdown(markdownToBlocks(blocksToMarkdown(blocks))), blocksToMarkdown(blocks));
});

test('3. 引用多行、代码块 lang/内容、表格对齐转换', () => {
  const md = [
    '> 第一行引用  ',
    '> 第二行 **强调**',
    '',
    '```js',
    'const a = 1;',
    '',
    'const b = "<b>";',
    '```',
    '',
    '| 名称 | 进度 | 备注 |',
    '| --- | :---: | ---: |',
    '| **英雄** | 80% | `ok` |',
    '| 步兵 | 60% |  |',
    '',
  ].join('\n');
  const blocks = markdownToBlocks(md);
  assert.deepEqual(typesOf(blocks), ['quote', 'code', 'table']);
  assert.equal(blocks[0].html, '第一行引用<br>第二行 <strong>强调</strong>');
  assert.equal(blocks[1].lang, 'js');
  assert.equal(blocks[1].text, 'const a = 1;\n\nconst b = "<b>";');
  assert.deepEqual(blocks[2].align, ['left', 'center', 'right']);
  assert.equal(blocks[2].rows.length, 3);
  assert.equal(blocks[2].rows[0].length, 3);
  assert.ok(blocks[2].rows[1][0].includes('<strong>英雄</strong>'));
  assert.equal(blocks[2].rows[2][2], '');
  const out = blocksToMarkdown(blocks);
  assert.equal(out, md);
  assert.equal(blocksToMarkdown(markdownToBlocks(out)), md);
  // 解析 :--- 左对齐
  const leftAligned = markdownToBlocks('| a | b |\n| :--- | ---: |\n| 1 | 2 |');
  assert.deepEqual(leftAligned[0].align, ['left', 'right']);
  assert.equal(blocksToMarkdown(leftAligned), '| a | b |\n| --- | ---: |\n| 1 | 2 |\n');
});

test('4. inline Markdown→HTML→Markdown 常见组合 roundtrip 等价', () => {
  const md = '**粗体** 与 *斜体* 再 ~~删除~~ 和 `code` 以及 [链接](https://example.com/docs) 结尾';
  const html = inlineMarkdownToHtml(md);
  assert.ok(html.includes('<strong>粗体</strong>'));
  assert.ok(html.includes('<em>斜体</em>'));
  assert.ok(html.includes('<del>删除</del>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">链接</a>'));
  const back = inlineHtmlToMarkdown(html);
  assert.equal(back, md);
  assert.equal(inlineMarkdownToHtml(back), html);

  // 嵌套强调
  const nested = inlineMarkdownToHtml('**外层 *内层* 粗** 与 *斜体 **粗** 尾*');
  assert.equal(nested, '<strong>外层 <em>内层</em> 粗</strong> 与 <em>斜体 <strong>粗</strong> 尾</em>');
  assert.equal(inlineHtmlToMarkdown(nested), '**外层 *内层* 粗** 与 *斜体 **粗** 尾*');
  assert.equal(inlineHtmlToMarkdown('<strong><em>组合</em></strong>'), '***组合***');
  assert.equal(inlineMarkdownToHtml('***组合***'), '<strong><em>组合</em></strong>');

  // 换行 br 与 Markdown 硬换行
  assert.equal(inlineHtmlToMarkdown('甲<br>乙'), '甲  \n乙');
  assert.equal(inlineMarkdownToHtml('甲  \n乙'), '甲<br>乙');
  assert.equal(inlineMarkdownToHtml('甲\n乙'), '甲<br>乙');

  // 文本中的 Markdown 特殊字符会被转义，再次解析可还原
  const literalHtml = inlineMarkdownToHtml('a*b_c [d] ~f~');
  assert.ok(!literalHtml.includes('<em>'));
  assert.ok(!literalHtml.includes('<a'));
  assert.ok(!literalHtml.includes('<del>'));
  const literalMd = inlineHtmlToMarkdown(literalHtml);
  assert.ok(literalMd.includes('\\*'));
  assert.ok(literalMd.includes('\\_'));
  assert.equal(inlineHtmlToMarkdown(inlineMarkdownToHtml(literalMd)), literalMd);
  assert.equal(plain(inlineMarkdownToHtml(literalMd)), 'a*b_c [d] ~f~');

  // 代码内不转义 Markdown 字符
  const codeMd = inlineHtmlToMarkdown('<code>a*b_c</code>');
  assert.equal(codeMd, '`a*b_c`');
  assert.equal(inlineMarkdownToHtml(codeMd), '<code>a*b_c</code>');
});

test('5. 安全：script / img onerror / javascript: 链接 / data: 图片 被转义或过滤', () => {
  const rawMd = '<script>alert(1)</script> <img src=x onerror=alert(1)> [点我](javascript:alert(1))';
  const html = inlineMarkdownToHtml(rawMd);
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.ok(!/<[^>]+\sonerror\s*=/i.test(html));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img'));

  const noLink = inlineMarkdownToHtml('[点我](javascript:alert(1))');
  assert.ok(!noLink.includes('<a'));
  assert.ok(!noLink.includes('javascript:'));
  assert.ok(noLink.includes('点我'));

  const dataLink = inlineMarkdownToHtml('[x](data:text/html,<script>alert(1)</script>)');
  assert.ok(!dataLink.includes('<a'));
  assert.ok(!dataLink.includes('data:'));
  assert.ok(!dataLink.includes('<script'));

  const dataImg = inlineMarkdownToHtml('![图片](data:image/png;base64,AAAA)');
  assert.ok(!dataImg.includes('<img'));
  assert.ok(!dataImg.includes('data:'));
  assert.ok(dataImg.includes('图片'));

  const dangerousHtml = `<img src=x onerror=alert(1)><script>alert(1)</script><iframe src="https://x"></iframe><a href="javascript:alert(1)">坏链接</a><strong onclick="x()">粗</strong>`;
  const md = inlineHtmlToMarkdown(dangerousHtml);
  assert.ok(!md.includes('<script'));
  assert.ok(!md.includes('<img'));
  assert.ok(!md.includes('onerror'));
  assert.ok(!md.includes('<iframe'));
  assert.ok(!md.includes('javascript:'));
  assert.ok(!md.includes('onclick'));
  assert.ok(md.includes('**粗**'));
  assert.ok(md.includes('坏链接'));

  // Markdown 转 blocks 再序列化，不会产生可执行 HTML
  const blocks = markdownToBlocks(rawMd);
  const saved = blocksToMarkdown(blocks);
  assert.ok(!/(?<!\\)<(?:script|img|iframe)/i.test(saved));
  assert.ok(!saved.includes('javascript:'));
  const rendered = renderMarkdown(saved);
  assert.ok(!rendered.includes('<script'));
  assert.ok(!/<img[^>]+onerror/i.test(rendered));

  // blocksToMarkdown 对含 <script> 文本的段落转义，输出无原始 HTML 标签
  const blocks2 = normalizeBlocks([{
    id: 'x1', type: 'paragraph',
    html: inlineMarkdownToHtml('<script>alert(1)</script>'),
  }]);
  const saved2 = blocksToMarkdown(blocks2);
  assert.ok(!/(?<!\\)<script/i.test(saved2));
  assert.ok(saved2.includes('\\<script>'));
  assert.ok(!renderMarkdown(saved2).includes('<script'));

  // 链接安全 URL 仍保留
  assert.equal(inlineMarkdownToHtml('[文档](https://example.com/a?b=1#c)'), '<a href="https://example.com/a?b=1#c" target="_blank" rel="noopener noreferrer">文档</a>');
  assert.equal(inlineMarkdownToHtml('[邮件](mailto:team@example.com)'), '<a href="mailto:team@example.com">邮件</a>');
  assert.equal(inlineMarkdownToHtml('[锚点](#section-1)'), '<a href="#section-1">锚点</a>');
  assert.equal(inlineMarkdownToHtml('[相对](./docs/a.md)'), '<a href="./docs/a.md">相对</a>');
  const emptyLabel = inlineMarkdownToHtml('[](javascript:alert(1))');
  assert.equal(emptyLabel, '[](javascript:alert(1))');
  assert.ok(!emptyLabel.includes('<a'));
});

test('6. blocksToMarkdown 连续编号、缩进、空块忽略', () => {
  const blocks = [
    makeBlock('numbered', { html: '一' }),
    makeBlock('numbered', { html: '二' }),
    makeBlock('numbered', { html: '子', indent: 1 }),
    makeBlock('numbered', { html: '孙', indent: 2 }),
    makeBlock('numbered', { html: '三' }),
    makeBlock('paragraph', { html: '' }),
    makeBlock('h2', { html: '' }),
    makeBlock('bullet', { html: '' }),
    makeBlock('todo', { html: '' }),
    makeBlock('code', { text: '   ' }),
    makeBlock('paragraph', { html: '尾' }),
  ];
  const md = blocksToMarkdown(blocks);
  assert.equal(md, '1. 一\n2. 二\n  1. 子\n    1. 孙\n3. 三\n\n尾\n');

  // 非连续组重新从 1 递增；不同列表类型相互打断
  const grouped = [
    makeBlock('numbered', { html: 'a' }),
    makeBlock('paragraph', { html: '隔断' }),
    makeBlock('numbered', { html: 'b' }),
    makeBlock('bullet', { html: '点' }),
    makeBlock('numbered', { html: 'c' }),
  ];
  assert.equal(blocksToMarkdown(grouped), '1. a\n\n隔断\n\n1. b\n- 点\n1. c\n');

  // 缩进超界被归一化到 2
  const overIndent = [makeBlock('bullet', { html: '项', indent: 9 })];
  assert.equal(blocksToMarkdown(overIndent), '    - 项\n');
});

test('7. markdownToBlocks 忽略 frontmatter、未闭合代码块、空行与中文/emoji', () => {
  const src = [
    '---',
    'title: "标题: 测试"',
    'tags: [a, b]',
    '---',
    '',
    '# 标题 🚀 中文',
    '',
    '',
    '',
    '段落 **粗体** 与 emoji 😀🎉',
    '',
    '```python',
    'print("你好")',
    '# 不是标题',
    '- 不是列表',
  ].join('\r\n');
  const blocks = markdownToBlocks(src);
  assert.deepEqual(typesOf(blocks), ['h1', 'paragraph', 'code']);
  assert.equal(blocks[0].html, '标题 🚀 中文');
  assert.ok(blocks[1].html.includes('<strong>粗体</strong>'));
  assert.ok(blocks[1].html.includes('😀🎉'));
  assert.equal(blocks[2].lang, 'python');
  assert.equal(blocks[2].text, 'print("你好")\n# 不是标题\n- 不是列表');
  assert.ok(!blocks.some((b) => b.html.includes('title:')));

  // 仅 frontmatter
  assert.deepEqual(markdownToBlocks('---\ntitle: only\n---'), []);
  // 未闭合代码块到文末
  const open = markdownToBlocks('```js\nconst x = 1;\nconst y = 2;');
  assert.equal(open.length, 1);
  assert.equal(open[0].type, 'code');
  assert.equal(open[0].lang, 'js');
  assert.equal(open[0].text, 'const x = 1;\nconst y = 2;');
});

test('8. splitBlockAt 拆分段落/列表/标题/代码块与边界', () => {
  const p = makeBlock('paragraph', { id: 'p1', html: 'Hello <strong>World</strong>' });
  const pRes = splitBlockAt([p], 'p1', 6);
  assert.equal(pRes.blocks.length, 2);
  assert.equal(pRes.blocks[0].id, 'p1');
  assert.equal(pRes.blocks[0].html, 'Hello ');
  assert.equal(pRes.blocks[1].html, '<strong>World</strong>');
  assert.equal(pRes.blocks[1].type, 'paragraph');
  assert.ok(pRes.newBlockId && pRes.newBlockId === pRes.blocks[1].id);
  assert.notEqual(pRes.newBlockId, 'p1');
  // 原数组不被修改
  assert.equal(p.html, 'Hello <strong>World</strong>');

  // 标题后拆分出新段落
  const h = makeBlock('h2', { id: 'h1', html: '标题内容' });
  const hRes = splitBlockAt([h], 'h1', 2);
  assert.equal(hRes.blocks[0].type, 'h2');
  assert.equal(hRes.blocks[0].html, '标题');
  assert.equal(hRes.blocks[1].type, 'paragraph');
  assert.equal(hRes.blocks[1].html, '内容');

  // 列表同类型、保留缩进；待办新块未勾选
  const li = makeBlock('bullet', { id: 'b1', html: '一二三', indent: 2 });
  const liRes = splitBlockAt([li], 'b1', 1);
  assert.equal(liRes.blocks[0].type, 'bullet');
  assert.equal(liRes.blocks[0].indent, 2);
  assert.equal(liRes.blocks[1].type, 'bullet');
  assert.equal(liRes.blocks[1].indent, 2);
  assert.equal(liRes.blocks[0].html, '一');
  assert.equal(liRes.blocks[1].html, '二三');

  const todo = makeBlock('todo', { id: 't1', html: '完成一半', checked: true, indent: 1 });
  const todoRes = splitBlockAt([todo], 't1', 2);
  assert.equal(todoRes.blocks[0].checked, true);
  assert.equal(todoRes.blocks[1].type, 'todo');
  assert.equal(todoRes.blocks[1].checked, false);
  assert.equal(todoRes.blocks[1].indent, 1);

  // 引用非空拆分：原引用保留，新块为段落
  const quote = makeBlock('quote', { id: 'q1', html: '引用内容' });
  const qRes = splitBlockAt([quote], 'q1', 2);
  assert.equal(qRes.blocks[0].type, 'quote');
  assert.equal(qRes.blocks[1].type, 'paragraph');

  // 空列表项/空引用按 Enter 退出为段落
  const emptyLi = splitBlockAt([makeBlock('bullet', { id: 'eb', html: '' })], 'eb', 0);
  assert.equal(emptyLi.blocks.length, 1);
  assert.equal(emptyLi.blocks[0].type, 'paragraph');
  assert.equal(emptyLi.newBlockId, null);
  const emptyQuote = splitBlockAt([makeBlock('quote', { id: 'eq', html: '' })], 'eq', 0);
  assert.equal(emptyQuote.blocks.length, 1);
  assert.equal(emptyQuote.blocks[0].type, 'paragraph');
  assert.equal(emptyQuote.newBlockId, null);

  // 代码块拆分（边界 0 / 结尾 / 中间）
  const code = makeBlock('code', { id: 'c1', text: 'line1\nline2', lang: 'js' });
  const cMid = splitBlockAt([code], 'c1', 5);
  assert.equal(cMid.blocks.length, 2);
  assert.equal(cMid.blocks[0].text, 'line1');
  assert.equal(cMid.blocks[1].text, '\nline2');
  assert.equal(cMid.blocks[1].lang, 'js');
  const cStart = splitBlockAt([code], 'c1', 0);
  assert.equal(cStart.blocks[0].text, '');
  assert.equal(cStart.blocks[1].text, 'line1\nline2');
  const cEnd = splitBlockAt([code], 'c1', 999);
  assert.equal(cEnd.blocks[0].text, 'line1\nline2');
  assert.equal(cEnd.blocks[1].text, '');

  // 分割线/表格不可拆分；未知 id 安全返回
  const div = makeBlock('divider', { id: 'd1' });
  assert.equal(splitBlockAt([div], 'd1', 0).newBlockId, null);
  assert.equal(splitBlockAt([div], 'd1', 0).blocks.length, 1);
  const table = makeBlock('table', { id: 'tb1' });
  assert.equal(splitBlockAt([table], 'tb1', 0).newBlockId, null);
  const missing = splitBlockAt([p], 'nope', 1);
  assert.equal(missing.newBlockId, null);
  assert.equal(missing.blocks.length, 1);
});

test('9. mergeBlockIntoPrevious 合并段落/列表/空块', () => {
  const a = makeBlock('paragraph', { id: 'a', html: '前半' });
  const b = makeBlock('paragraph', { id: 'b', html: '后半' });
  const merged = mergeBlockIntoPrevious([a, b], 'b');
  assert.equal(merged.blocks.length, 1);
  assert.equal(merged.blocks[0].id, 'a');
  assert.equal(merged.blocks[0].html, '前半后半');
  assert.equal(merged.caretBlockId, 'a');
  assert.equal(merged.caretOffset, 2);
  assert.equal(b.html, '后半');

  // 列表项合并到上一段落 → 结果保持段落
  const p2 = makeBlock('paragraph', { id: 'p2', html: '段落' });
  const li = makeBlock('bullet', { id: 'l2', html: '列表项' });
  const m2 = mergeBlockIntoPrevious([p2, li], 'l2');
  assert.equal(m2.blocks.length, 1);
  assert.equal(m2.blocks[0].type, 'paragraph');
  assert.equal(m2.blocks[0].html, '段落列表项');
  assert.equal(m2.caretOffset, 2);

  // 列表项合并到上一列表项 → 保留前块列表类型与缩进
  const b1 = makeBlock('bullet', { id: 'b1', html: '一', indent: 1 });
  const b2 = makeBlock('bullet', { id: 'b2', html: '二', indent: 2 });
  const m3 = mergeBlockIntoPrevious([b1, b2], 'b2');
  assert.equal(m3.blocks.length, 1);
  assert.equal(m3.blocks[0].type, 'bullet');
  assert.equal(m3.blocks[0].indent, 1);
  assert.equal(m3.blocks[0].html, '一二');

  // 空段落非首个 → 删除并聚焦前块末尾
  const p3 = makeBlock('paragraph', { id: 'p3', html: 'abc' });
  const empty = makeBlock('paragraph', { id: 'e3', html: '' });
  const m4 = mergeBlockIntoPrevious([p3, empty], 'e3');
  assert.equal(m4.blocks.length, 1);
  assert.equal(m4.blocks[0].id, 'p3');
  assert.equal(m4.caretBlockId, 'p3');
  assert.equal(m4.caretOffset, 3);

  // 空列表项 → 转为段落；空引用 → 转为段落
  const emptyBullet = makeBlock('bullet', { id: 'eb', html: '', indent: 1 });
  const m5 = mergeBlockIntoPrevious([p3, emptyBullet], 'eb');
  assert.equal(m5.blocks.length, 2);
  assert.equal(m5.blocks[1].type, 'paragraph');
  assert.equal(m5.blocks[1].id, 'eb');
  assert.equal(m5.caretBlockId, 'eb');
  assert.equal(m5.caretOffset, 0);
  const emptyQuote = makeBlock('quote', { id: 'eq', html: '' });
  const m6 = mergeBlockIntoPrevious([p3, emptyQuote], 'eq');
  assert.equal(m6.blocks[1].type, 'paragraph');

  // 首块 / 首块空段落保持为空段落
  const first = makeBlock('paragraph', { id: 'f1', html: '' });
  const m7 = mergeBlockIntoPrevious([first], 'f1');
  assert.equal(m7.blocks.length, 1);
  assert.equal(m7.blocks[0].type, 'paragraph');
  assert.equal(m7.blocks[0].id, 'f1');
  assert.equal(m7.caretOffset, 0);

  // 代码块合并
  const c1 = makeBlock('code', { id: 'c1', text: 'a', lang: 'js' });
  const c2 = makeBlock('code', { id: 'c2', text: 'b', lang: 'ts' });
  const mc = mergeBlockIntoPrevious([c1, c2], 'c2');
  assert.equal(mc.blocks.length, 1);
  assert.equal(mc.blocks[0].text, 'ab');
  assert.equal(mc.blocks[0].lang, 'js');
  assert.equal(mc.caretOffset, 1);

  // 非首块但前块是分割线：不合并
  const div = makeBlock('divider', { id: 'dv' });
  const afterDiv = makeBlock('paragraph', { id: 'ad', html: 'x' });
  const m8 = mergeBlockIntoPrevious([div, afterDiv], 'ad');
  assert.equal(m8.blocks.length, 2);
  assert.equal(m8.caretBlockId, 'ad');
});

test('10. indentBlock 0..2 限制、非列表不变', () => {
  const blocks = [
    makeBlock('bullet', { id: 'b0', html: 'x', indent: 0 }),
    makeBlock('numbered', { id: 'n1', html: 'y', indent: 1 }),
    makeBlock('todo', { id: 't2', html: 'z', indent: 2 }),
    makeBlock('paragraph', { id: 'p0', html: 'p' }),
  ];
  assert.equal(indentBlock(blocks, 'b0', 1).find((b) => b.id === 'b0').indent, 1);
  assert.equal(indentBlock(blocks, 'b0', 10).find((b) => b.id === 'b0').indent, 2);
  assert.equal(indentBlock(blocks, 'b0', -1).find((b) => b.id === 'b0').indent, 0);
  assert.equal(indentBlock(blocks, 'n1', 1).find((b) => b.id === 'n1').indent, 2);
  assert.equal(indentBlock(blocks, 'n1', -1).find((b) => b.id === 'n1').indent, 0);
  assert.equal(indentBlock(blocks, 't2', 1).find((b) => b.id === 't2').indent, 2);
  assert.equal(indentBlock(blocks, 't2', -5).find((b) => b.id === 't2').indent, 0);

  // 非列表不变
  const samePara = indentBlock(blocks, 'p0', 1);
  assert.equal(samePara, blocks);
  assert.equal(samePara.find((b) => b.id === 'p0').indent, undefined);
  // 到达边界返回原数组
  const atMax = [makeBlock('bullet', { id: 'bm', html: 'x', indent: 2 })];
  assert.equal(indentBlock(atMax, 'bm', 1), atMax);
  // 原输入不被修改
  const before = JSON.stringify(blocks);
  indentBlock(blocks, 'b0', 2);
  assert.equal(JSON.stringify(blocks), before);
  // 未知 id / 非数组
  assert.equal(indentBlock(blocks, 'missing', 1), blocks);
  assert.deepEqual(indentBlock(null, 'x', 1), []);
  assert.deepEqual(indentBlock([], 'x', 1), []);
});

test('11. makeBlock / normalizeBlocks 默认值与 id 唯一', () => {
  assert.equal(typeof createRichEditor, 'function');
  assert.equal(typeof mountRichEditor, 'function');
  assert.ok(Array.isArray(BLOCK_TYPES));
  assert.equal(BLOCK_TYPES.length, 11);
  for (const type of BLOCK_TYPES) {
    assert.ok(BLOCK_META[type] && typeof BLOCK_META[type].label === 'string' && BLOCK_META[type].label.length > 0);
    assert.equal(BLOCK_META[type].type, type);
  }
  assert.equal(BLOCK_META.paragraph.label, '正文');

  const p = makeBlock('paragraph');
  assert.equal(p.type, 'paragraph');
  assert.equal(p.html, '');
  assert.equal(typeof p.id, 'string');
  assert.ok(p.id.length > 0);
  assert.equal(Object.prototype.hasOwnProperty.call(p, 'indent'), false);

  const h1 = makeBlock('h1');
  assert.equal(h1.type, 'h1');
  assert.equal(h1.html, '');

  const bullet = makeBlock('bullet');
  assert.equal(bullet.indent, 0);
  const todo = makeBlock('todo');
  assert.equal(todo.checked, false);
  assert.equal(todo.indent, 0);
  assert.equal(makeBlock('todo', { checked: true, indent: 9 }).indent, 2);

  const quote = makeBlock('quote');
  assert.equal(quote.html, '');
  const code = makeBlock('code');
  assert.equal(code.text, '');
  assert.equal(code.lang, '');
  assert.equal(code.html, '');
  assert.equal(makeBlock('code', { lang: 'js bad!' }).lang, 'jsbad');
  const divider = makeBlock('divider');
  assert.equal(divider.type, 'divider');
  const table = makeBlock('table');
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].length, 3);
  assert.deepEqual(table.align, ['left', 'left', 'left']);
  const table2 = makeBlock('table', { rows: [['a', 'b'], ['c']], align: ['center', 'right'] });
  assert.deepEqual(table2.rows, [['a', 'b'], ['c', '']]);
  assert.deepEqual(table2.align, ['center', 'right']);

  // patch / 别名 / 未知类型
  const patched = makeBlock('paragraph', { id: 'custom-id', html: '<strong>x</strong>' });
  assert.equal(patched.id, 'custom-id');
  assert.equal(patched.html, '<strong>x</strong>');
  assert.equal(makeBlock('ul').type, 'bullet');
  assert.equal(makeBlock('ol').type, 'numbered');
  assert.equal(makeBlock('hr').type, 'divider');
  assert.equal(makeBlock('unknown-type').type, 'paragraph');

  // id 唯一
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) {
    const block = makeBlock(i % 2 ? 'paragraph' : 'todo');
    assert.ok(!ids.has(block.id));
    ids.add(block.id);
  }

  // normalizeBlocks 去重、默认值、裁剪未知字段、非法项忽略
  const normalized = normalizeBlocks([
    { id: 'dup', type: 'todo', html: 'a', checked: 1, indent: 7, extra: 'drop' },
    { id: 'dup', type: 'bullet', html: 'b', indent: -3 },
    { type: 'code', text: 123, lang: 'py' },
    { type: 'table', rows: [['x', 'y']] },
    { type: 'divider' },
    null,
    'bad',
  ]);
  assert.equal(normalized.length, 5);
  assert.equal(normalized[0].id, 'dup');
  assert.equal(normalized[0].checked, true);
  assert.equal(normalized[0].indent, 2);
  assert.equal('extra' in normalized[0], false);
  assert.notEqual(normalized[1].id, 'dup');
  assert.equal(normalized[1].indent, 0);
  assert.equal(normalized[2].text, '123');
  assert.equal(normalized[2].lang, 'py');
  assert.equal(normalized[3].rows.length, 1);
  assert.ok(normalized[3].rows[0].length >= 2);
  assert.equal(normalized[4].type, 'divider');
  const allIds = normalized.map((b) => b.id);
  assert.equal(new Set(allIds).size, allIds.length);
  assert.ok(allIds.every((id) => typeof id === 'string' && id.length > 0));
  // 幂等
  assert.deepEqual(normalizeBlocks(normalized), normalized);
});

test('12. 空/非法输入不抛错', () => {
  assert.deepEqual(markdownToBlocks(null), []);
  assert.deepEqual(markdownToBlocks(undefined), []);
  assert.deepEqual(markdownToBlocks(123), []);
  assert.deepEqual(markdownToBlocks({}), []);
  assert.deepEqual(markdownToBlocks(''), []);
  assert.deepEqual(markdownToBlocks('   \n\t\n'), []);

  assert.equal(blocksToMarkdown(null), '');
  assert.equal(blocksToMarkdown(undefined), '');
  assert.equal(blocksToMarkdown([]), '');
  assert.equal(blocksToMarkdown('not-an-array'), '');
  assert.equal(blocksToMarkdown([null, 1, 'x', {}, { type: 'unknown' }]), '');

  assert.equal(inlineMarkdownToHtml(null), '');
  assert.equal(inlineMarkdownToHtml(undefined), '');
  assert.equal(inlineMarkdownToHtml(123), '123');
  assert.equal(inlineHtmlToMarkdown(null), '');
  assert.equal(inlineHtmlToMarkdown(undefined), '');
  assert.equal(inlineHtmlToMarkdown(123), '123');
  assert.equal(inlineHtmlToMarkdown('<'), '\\<');
  assert.equal(inlineHtmlToMarkdown('<a href="javascript:alert(1)">x</a>'), 'x');
  assert.equal(inlineMarkdownToHtml('[坏](javascript:alert(1))'), '坏');
  assert.equal(inlineMarkdownToHtml('[未闭合'), '[未闭合');
  assert.equal(inlineMarkdownToHtml('**未闭合'), '**未闭合');
  assert.equal(inlineMarkdownToHtml('`未闭合'), '`未闭合');

  assert.deepEqual(normalizeBlocks(null), []);
  assert.deepEqual(normalizeBlocks('x'), []);
  assert.deepEqual(normalizeBlocks([null, undefined, [], 1]), []);
  assert.equal(splitBlockAt(null, 'x', 0).newBlockId, null);
  assert.equal(splitBlockAt([], 'x', 0).blocks.length, 0);
  assert.equal(mergeBlockIntoPrevious(null, 'x').blocks.length, 0);
  assert.equal(mergeBlockIntoPrevious([], 'x').caretOffset, 0);
  assert.equal(indentBlock(null, 'x', 1).length, 0);
});

test('13. 表格单元格含 | 的序列化转义与对齐往返', () => {
  const blocks = [
    makeBlock('table', {
      rows: [
        ['名称', '说明', '进度'],
        ['英雄', 'a | b 管道', '<strong>80%</strong>'],
        ['步兵', '带 <code>x|y</code> 代码', ''],
      ],
      align: ['left', 'center', 'right'],
    }),
  ];
  const md = blocksToMarkdown(blocks);
  assert.ok(md.includes('| 英雄 | a \\| b 管道 | **80%** |'));
  assert.ok(md.includes('| --- | :---: | ---: |'));
  const parsed = markdownToBlocks(md);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].type, 'table');
  assert.deepEqual(parsed[0].align, ['left', 'center', 'right']);
  assert.equal(parsed[0].rows[1][1], 'a | b 管道');
  assert.ok(parsed[0].rows[1][2].includes('<strong>80%</strong>'));
  assert.equal(parsed[0].rows[2][1], '带 <code>x|y</code> 代码');
  assert.equal(blocksToMarkdown(parsed), md);

  // 单列表格也可往返
  const single = blocksToMarkdown([makeBlock('table', { rows: [['列'], ['值']], align: ['left'] })]);
  assert.equal(single, '| 列 |\n| --- |\n| 值 |\n');
  const singleParsed = markdownToBlocks(single);
  assert.equal(singleParsed.length, 1);
  assert.deepEqual(singleParsed[0].rows, [['列'], ['值']]);

  // 单元格内 <br> 序列化为空格（不破坏表格行结构）
  const withBr = blocksToMarkdown([makeBlock('table', { rows: [['头'], [inlineMarkdownToHtml('第一行\n第二行')]], align: ['left'] })]);
  assert.equal(withBr.split('\n').filter((line) => line.startsWith('|')).length, 3);
  assert.ok(withBr.includes('第一行 第二行'));
});

test('14. 大文档 200 块转换稳定', () => {
  const blocks = [];
  for (let i = 0; i < 200; i += 1) {
    const mod = i % 8;
    if (mod === 0) blocks.push(makeBlock('h2', { html: inlineMarkdownToHtml(`章节 ${i} 🚀`) }));
    else if (mod === 1) blocks.push(makeBlock('paragraph', { html: inlineMarkdownToHtml(`段落 **${i}** 内容 with \`code\` 与 [链接](https://example.com/${i})`) }));
    else if (mod === 2) blocks.push(makeBlock('bullet', { html: inlineMarkdownToHtml(`列表项 ${i}`), indent: i % 3 }));
    else if (mod === 3) blocks.push(makeBlock('numbered', { html: inlineMarkdownToHtml(`编号项 ${i}`), indent: 0 }));
    else if (mod === 4) blocks.push(makeBlock('todo', { html: inlineMarkdownToHtml(`待办 ${i}`), checked: i % 2 === 0, indent: i % 2 }));
    else if (mod === 5) blocks.push(makeBlock('quote', { html: inlineMarkdownToHtml(`引用 ${i}\n第二行`) }));
    else if (mod === 6) blocks.push(makeBlock('code', { text: `const v${i} = ${i};\nconsole.log(v${i});`, lang: 'js' }));
    else blocks.push(makeBlock('table', { rows: [['列 A', '列 B'], [`值 ${i}`, 'x | y']], align: ['left', 'center'] }));
  }
  const md1 = blocksToMarkdown(blocks);
  const parsed = markdownToBlocks(md1);
  const md2 = blocksToMarkdown(parsed);
  assert.equal(parsed.length, blocks.length);
  assert.equal(md2, md1);
  assert.ok(md1.endsWith('\n'));
  assert.ok(!md1.endsWith('\n\n'));
  assert.ok(md1.includes('章节 0 🚀'));
  assert.ok(md1.includes('`code`'));
  // 再次转换保持块数量与类型序列
  assert.deepEqual(typesOf(parsed), typesOf(blocks));
});

test('15. 表格行列增删纯函数：不可变、对齐保留、边界与还原', () => {
  const table = makeBlock('table', {
    id: 'tbl-ops',
    rows: [['名称', '进度'], ['英雄', '<strong>80%</strong>']],
    align: ['left', 'right'],
  });
  const before = JSON.stringify(table);

  // 行：指定位置插入（在 index 之前）、默认追加、越界钳制
  const rowAt1 = insertTableRow(table, 1);
  assert.deepEqual(rowAt1.rows, [['名称', '进度'], ['', ''], ['英雄', '<strong>80%</strong>']]);
  assert.equal(rowAt1.id, 'tbl-ops');
  assert.deepEqual(rowAt1.align, ['left', 'right']);
  const rowAppend = insertTableRow(table);
  assert.deepEqual(rowAppend.rows[rowAppend.rows.length - 1], ['', '']);
  assert.equal(rowAppend.rows.length, 3);
  assert.equal(insertTableRow(table, 999).rows[2].length, 2);
  assert.equal(insertTableRow(table, 0).rows[0][0], '');
  assert.equal(insertTableRow(table, 'bad').rows.length, 3);

  // 行：删除与最小 1 行限制；删除表头后下一行成为表头
  const removedFirst = removeTableRow(table, 0);
  assert.deepEqual(removedFirst.rows, [['英雄', '<strong>80%</strong>']]);
  const singleRow = makeBlock('table', { id: 'one', rows: [['唯一']], align: ['left'] });
  assert.equal(removeTableRow(singleRow, 0), null);
  assert.equal(removeTableRow(table, 5), null);
  assert.equal(removeTableRow(table, -1), null);

  // 列：指定位置插入（保留相邻列对齐，新列 left）、默认追加
  const colAt1 = insertTableColumn(table, 1);
  assert.deepEqual(colAt1.rows, [['名称', '', '进度'], ['英雄', '', '<strong>80%</strong>']]);
  assert.deepEqual(colAt1.align, ['left', 'left', 'right']);
  const colAppend = insertTableColumn(table);
  assert.deepEqual(colAppend.rows[0], ['名称', '进度', '']);
  assert.deepEqual(colAppend.align, ['left', 'right', 'left']);

  // 列：删除与最小 1 列限制
  const colRemoved = removeTableColumn(table, 0);
  assert.deepEqual(colRemoved.rows, [['进度'], ['<strong>80%</strong>']]);
  assert.deepEqual(colRemoved.align, ['right']);
  const oneCol = makeBlock('table', { id: 'c1', rows: [['a'], ['b']], align: ['left'] });
  assert.equal(removeTableColumn(oneCol, 0), null);
  assert.equal(removeTableColumn(table, 2), null);

  // 原块不被修改，非法入参安全返回 null
  assert.equal(JSON.stringify(table), before);
  assert.equal(insertTableRow(null), null);
  assert.equal(insertTableRow(makeBlock('paragraph')), null);
  assert.equal(removeTableRow(null, 0), null);
  assert.equal(insertTableColumn(undefined), null);
  assert.equal(removeTableColumn('bad', 0), null);

  // 30 列后再加列最多 32 列
  const wide = makeBlock('table', {
    rows: [Array.from({ length: 32 }, (_, i) => `c${i}`)],
    align: new Array(32).fill('left'),
  });
  assert.equal(insertTableColumn(wide), null);
  const narrowed = removeTableColumn(wide, 31);
  assert.equal(narrowed.align.length, 31);
  assert.equal(insertTableColumn(narrowed).align.length, 32);

  // 操作后 Markdown 往返保持结构
  const blocks = [colAt1];
  const md = blocksToMarkdown(blocks);
  assert.ok(md.includes('| 名称 |  | 进度 |'));
  assert.ok(md.includes('| --- | --- | ---: |'));
  const parsed = markdownToBlocks(md);
  assert.deepEqual(parsed[0].rows, colAt1.rows);
  assert.deepEqual(parsed[0].align, colAt1.align);
});

test('16. moveBlock 块排序纯函数：前后移动、钳制、不可变与非法输入', () => {
  const blocks = [
    makeBlock('paragraph', { id: 'a', html: '甲' }),
    makeBlock('paragraph', { id: 'b', html: '乙' }),
    makeBlock('paragraph', { id: 'c', html: '丙' }),
    makeBlock('paragraph', { id: 'd', html: '丁' }),
  ];
  const before = JSON.stringify(blocks);
  assert.deepEqual(moveBlock(blocks, 'a', 3).map((b) => b.id), ['b', 'c', 'd', 'a']);
  assert.deepEqual(moveBlock(blocks, 'd', 0).map((b) => b.id), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveBlock(blocks, 'b', 2).map((b) => b.id), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveBlock(blocks, 'c', 1).map((b) => b.id), ['a', 'c', 'b', 'd']);
  // 越界钳制到首尾；越界位置可安全移动
  assert.deepEqual(moveBlock(blocks, 'b', -9).map((b) => b.id), ['b', 'a', 'c', 'd']);
  assert.deepEqual(moveBlock(blocks, 'b', 999).map((b) => b.id), ['a', 'c', 'd', 'b']);
  // 原地 / 未知 id / 非法入参返回等值新数组，不修改原数组
  const same = moveBlock(blocks, 'b', 1);
  assert.notEqual(same, blocks);
  assert.deepEqual(same.map((b) => b.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(moveBlock(blocks, 'missing', 0).map((b) => b.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(moveBlock(blocks, 'b', 'bad').map((b) => b.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(moveBlock(null, 'a', 0), []);
  assert.deepEqual(moveBlock('bad', 'a', 0), []);
  assert.equal(JSON.stringify(blocks), before);
  // 与 Markdown 序列化兼容：移动后顺序体现在输出中
  const moved = moveBlock(blocks, 'd', 1);
  assert.equal(blocksToMarkdown(moved), '甲\n\n丁\n\n乙\n\n丙\n');
});

test('17. 颜色/高亮 span、图片与附件 Markdown 安全往返', () => {
  const colored = inlineMarkdownToHtml('这是<span style="color:#f54a45">**重点**</span>文字');
  assert.equal(colored, '这是<span style="color:#f54a45"><strong>重点</strong></span>文字');
  assert.equal(inlineHtmlToMarkdown(colored), '这是<span style="color:#f54a45">**重点**</span>文字');
  assert.equal(inlineMarkdownToHtml(inlineHtmlToMarkdown(colored)), colored);
  // 多重样式与块级 Markdown 往返
  const colorMd = '前<span style="color:rgb(51,112,255)"><span style="background-color:rgba(255,214,10,0.28)">彩色</span></span>后\n';
  const colorBlocks = markdownToBlocks(colorMd);
  assert.equal(colorBlocks.length, 1);
  assert.equal(colorBlocks[0].html, '前<span style="color:rgb(51,112,255)"><span style="background-color:rgba(255,214,10,0.28)">彩色</span></span>后');
  assert.equal(blocksToMarkdown(colorBlocks), colorMd);

  // 不安全样式/属性被剔除，只保留白名单颜色
  const badStyle = inlineMarkdownToHtml('<span style="color:expression(alert(1));background-color:#ff0" onclick="x()">危险</span>');
  assert.ok(!badStyle.includes('expression'));
  assert.ok(!badStyle.includes('onclick'));
  assert.ok(badStyle.includes('<span style="background-color:#ff0">危险</span>'));
  const badOnly = inlineMarkdownToHtml('<span style="color:url(javascript:alert(1))">纯文本</span>');
  assert.equal(badOnly, '纯文本');
  assert.ok(!inlineHtmlToMarkdown('<span style="color:#f54a45" onmouseover="x()">x</span>').includes('onmouseover'));

  // 图片与附件链接
  const imgMd = '![示意](attachments/att-abc-图.png)';
  const imgHtml = inlineMarkdownToHtml(imgMd);
  assert.equal(imgHtml, '<img src="attachments/att-abc-图.png" alt="示意" loading="lazy">');
  assert.equal(inlineHtmlToMarkdown(imgHtml), imgMd);
  const attachMd = '[说明.txt](attachments/att-xyz-说明.txt)';
  const attachHtml = inlineMarkdownToHtml(attachMd);
  assert.equal(attachHtml, '<a href="attachments/att-xyz-说明.txt">说明.txt</a>');
  assert.equal(inlineHtmlToMarkdown(attachHtml), attachMd);
  const mixed = markdownToBlocks(`段落 ${imgMd} 结尾\n\n${attachMd}\n`);
  assert.ok(mixed[0].html.includes('<img src="attachments/att-abc-图.png"'));
  assert.equal(blocksToMarkdown(mixed), `段落 ${imgMd} 结尾\n\n${attachMd}\n`);

  // data 图片仍被拒绝（不允许内联 data: 持久化）
  const dataImg = inlineMarkdownToHtml('![图](data:image/png;base64,AAAA)');
  assert.ok(!dataImg.includes('<img'));
  assert.ok(!dataImg.includes('data:'));
  // 空 alt 图片允许
  assert.equal(inlineMarkdownToHtml('![](attachments/a.png)'), '<img src="attachments/a.png" alt="" loading="lazy">');
});
