import test from 'node:test';
import assert from 'node:assert/strict';
import {
  excerptMarkdown, extractHeadings, markdownToPlainText, parseFrontmatter, renderMarkdown,
  safeFileName, slugify, stringifyFrontmatter,
} from '../web/js/markdown.js';

test('frontmatter：解析标量、数组、引号、块列表、嵌套对象与 CRLF/BOM', () => {
  const source = '\uFEFF---\r\ntitle: "英雄 H1: 复盘"\r\nstatus: done\r\ncount: 3\r\nflag: true\r\ntags: [机械, "云台, 电控"]\r\nassignees:\r\n  - mem-a\r\n  - mem-b\r\nmeta:\r\n  season: 2027\r\n---\r\n\r\n# 正文\r\n内容';
  const { data, body } = parseFrontmatter(source);
  assert.equal(data.title, '英雄 H1: 复盘');
  assert.equal(data.status, 'done');
  assert.equal(data.count, 3);
  assert.equal(data.flag, true);
  assert.deepEqual(data.tags, ['机械', '云台, 电控']);
  assert.deepEqual(data.assignees, ['mem-a', 'mem-b']);
  assert.equal(data.meta.season, 2027);
  assert.ok(body.startsWith('# 正文'));
  const plain = parseFrontmatter('# 没有 frontmatter');
  assert.deepEqual(plain.data, {});
  assert.equal(plain.body, '# 没有 frontmatter');
});

test('frontmatter：stringify/parse roundtrip 与空 data', () => {
  const data = { title: 'a: b', n: 2, ok: false, tags: ['x', 'y'], none: null, nested: { a: 1 } };
  const text = stringifyFrontmatter(data, '正文\n\n- 项');
  const parsed = parseFrontmatter(text);
  assert.equal(parsed.data.title, 'a: b');
  assert.equal(parsed.data.n, 2);
  assert.equal(parsed.data.ok, false);
  assert.deepEqual(parsed.data.tags, ['x', 'y']);
  assert.equal(parsed.data.none, null);
  assert.deepEqual(parsed.data.nested, { a: 1 });
  assert.equal(parsed.body, '正文\n\n- 项');
  assert.equal(stringifyFrontmatter({}, '只有正文'), '只有正文');
});

test('标题、重复标题 id 与 extractHeadings 忽略代码块', () => {
  const md = '# 标题\n\n## 小节\n\n```\n# 不是标题\n```\n\n## 小节';
  const html = renderMarkdown(md);
  assert.ok(html.includes('<h1 id="标题">标题</h1>'));
  assert.ok(html.includes('<h2 id="小节">小节</h2>'));
  assert.ok(html.includes('<h2 id="小节-2">小节</h2>'));
  const headings = extractHeadings(md);
  assert.deepEqual(headings.map((h) => [h.level, h.text, h.id]), [[1, '标题', '标题'], [2, '小节', '小节'], [2, '小节', '小节-2']]);
});

test('段落、强调、删除线、行内代码与安全转义', () => {
  const html = renderMarkdown('**粗** *斜* ~~删~~ `a<b>`\n\n<script>alert(1)</script>');
  assert.ok(html.includes('<strong>粗</strong>'));
  assert.ok(html.includes('<em>斜</em>'));
  assert.ok(html.includes('<del>删</del>'));
  assert.ok(html.includes('<code>a&lt;b&gt;</code>'));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('围栏代码块保留原样且 HTML 转义', () => {
  const html = renderMarkdown('```js\nconst x = "<b>" && 1 < 2;\n**not bold**\n```');
  assert.ok(html.includes('<pre><code class="lang-js">'));
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(html.includes('**not bold**'));
  assert.ok(!html.includes('<strong>'));
});

test('列表、嵌套与任务列表', () => {
  const html = renderMarkdown('- 一\n  - 子项\n- [ ] 未完成\n- [x] 已完成');
  assert.ok(html.includes('<ul>'));
  assert.ok(html.includes('<li>一<ul><li>子项</li></ul></li>'));
  assert.ok(html.includes('class="md-task-item"'));
  assert.ok(html.includes('class="md-task-item is-done"'));
  assert.ok(html.includes('type="checkbox" disabled'));
  assert.ok(html.includes('checked'));
});

test('GFM 表格与对齐', () => {
  const html = renderMarkdown('| 名称 | 进度 |\n| :--- | ---: |\n| **英雄** | `86%` |');
  assert.ok(html.includes('<table class="md-table">'));
  assert.ok(html.includes('<th style="text-align:right">进度</th>'));
  assert.ok(html.includes('<strong>英雄</strong>'));
  assert.ok(html.includes('<code>86%</code>'));
});

test('链接、图片、自动链接、wiki 链接与危险 URL 拦截', () => {
  const html = renderMarkdown('[官网](https://example.com) [坏](javascript:alert(1)) ![图](data:image/png;base64,AAAA) [[规范]] https://a.test/x');
  assert.ok(html.includes('href="https://example.com" target="_blank" rel="noopener noreferrer"'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('src="data:image/png;base64,AAAA"'));
  assert.ok(html.includes('class="md-wikilink" href="#/docs?file=%E8%A7%84%E8%8C%83.md"'));
  assert.ok(html.includes('href="https://a.test/x"'));
  const noWiki = renderMarkdown('[[规范]]', { wikiLinks: false });
  assert.ok(!noWiki.includes('md-wikilink'));
  assert.ok(noWiki.includes('[[规范]]'));
});

test('XSS：img onerror、iframe、data:text/html 不产生可执行内容', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)>\n\n<iframe src="https://x"></iframe>\n\n[x](data:text/html,<script>alert(1)</script>)');
  assert.ok(!/<img[^>]+onerror/i.test(html));
  assert.ok(!html.includes('<iframe'));
  assert.ok(!html.includes('<script'));
});

test('blockquote、hr 与 breaks 选项', () => {
  const html = renderMarkdown('> 引用\n\n---\n\n第一行\n第二行', { breaks: true });
  assert.ok(html.includes('<blockquote>'));
  assert.ok(html.includes('<hr>'));
  assert.ok(html.includes('<br>'));
});

test('plain text、摘要、slugify 与 safeFileName', () => {
  const md = '---\ntitle: t\n---\n# 标题\n\n**粗体** [链接](https://x) `code`';
  const plain = markdownToPlainText(md);
  assert.ok(plain.includes('标题'));
  assert.ok(plain.includes('粗体'));
  assert.ok(plain.includes('链接'));
  assert.ok(!plain.includes('https://'));
  assert.equal(excerptMarkdown('a'.repeat(200), 50).length, 50);
  assert.equal(slugify('Hello World! 中文'), 'hello-world-中文');
  assert.equal(safeFileName('a/b:c*? "d"'), 'a-b-c-d');
  assert.equal(safeFileName('   '), 'untitled');
});

test('空输入与只有 frontmatter 不抛错', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown(undefined), '');
  assert.equal(renderMarkdown('---\ntitle: x\n---'), '');
  assert.deepEqual(parseFrontmatter(null), { data: {}, body: '' });
});

test('彩色文字 span、附件图片与链接渲染（样式白名单）', () => {
  const html = renderMarkdown('前<span style="color:#f54a45;background-color:rgba(255,214,10,0.28)">**重点**</span>后\n\n![示意图](attachments/att-1-图.png)\n\n[说明.txt](attachments/att-2-说明.txt)');
  assert.ok(html.includes('<span style="color:#f54a45;background-color:rgba(255,214,10,0.28)"><strong>重点</strong></span>'));
  assert.ok(html.includes('<img src="attachments/att-1-图.png" alt="示意图"'));
  assert.ok(html.includes('<a href="attachments/att-2-说明.txt">说明.txt</a>'));
  const bad = renderMarkdown('<span style="color:expression(alert(1))" onclick="x()">x</span>');
  assert.ok(!bad.includes('expression'));
  assert.ok(!bad.includes('onclick'));
  assert.ok(!bad.includes('<span style='));
  assert.ok(bad.includes('<span>x</span>'));
  const partial = renderMarkdown('<span style="color:url(javascript:alert(1));background-color:#ff0">安全</span>');
  assert.ok(!partial.includes('javascript'));
  assert.ok(partial.includes('<span style="background-color:#ff0">安全</span>'));
});
