import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-compat-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}
function run(script, ...args) {
  return spawnSync(process.execPath, ['scripts/' + script, ...args], {cwd: project, encoding: 'utf8'});
}

test('手工编辑的旧地图允许结束注释缩进，正文中的标记不能截断数据区', t => {
  const file = path.join(tempDir(t), 'manual.html');
  const marker = '/* ════════ MAP-DATA-END ════════ */';
  const excerpt = JSON.stringify('正文\u2028' + marker + '\u2028后续');
  const html = fs.readFileSync(path.join(project, 'case/group-buy-trial-flow-code-map.html'), 'utf8')
    .replace(marker, '  \t' + marker + '  ')
    .replace('const DOCS =', 'const EXCERPT = ' + excerpt + ';\nconst DOCS =');
  fs.writeFileSync(file, html);
  const result = run('validate-map.js', file);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  fs.writeFileSync(file, html.replace('  \t' + marker, ''));
  assert.equal(run('validate-map.js', file).status, 1);
});

test('--slug 允许中文和版本号，子图、父图和版本链接均指向本次输出', t => {
  const dir = tempDir(t);
  const build = (slug, out, ...args) => {
    const result = run('build-map.mjs', '--data', 'assets/guide-example.json', '--repo', '.',
      '--slug', slug, '--out', path.join(dir, out), ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const old = build('章节-1.0', 'old');
  assert.equal(path.basename(old.output), '章节-1.0.html');
  const slug = '图书预约 V2.0';
  const current = build(slug, 'new', '--before', old.snapshot);
  const pages = new Set(current.pages);
  assert.equal(pages.size, 4);
  for (const name of pages) {
    const file = path.join(dir, 'new', name);
    const html = fs.readFileSync(file, 'utf8');
    const {guide, slug: id} = JSON.parse(html.match(/^const MAP_META = (.+);$/m)[1]);
    const docs = JSON.parse(html.match(/^const DOCS = (.+);$/m)[1]);
    const child = id === 'pickup-check';
    const before = guide.edition === '改前';
    const target = (previous, detail) => slug + (previous ? '.before' : '') +
      (detail ? '.map-pickup-check' : '') + '.html';
    const check = (href, expected) => {
      assert.ok(pages.has(expected));
      assert.equal(fileURLToPath(new URL(href, pathToFileURL(file))), path.join(dir, 'new', expected));
    };
    assert.equal(name, target(before, child));
    check(guide.peer, target(!before, child));
    check(child ? guide.parents[0].href : docs.find(d => d.child).child.href, target(before, !child));
  }
});

test('--slug 拒绝目录、控制字符和会改变 URL 含义的文件名，meta.slug 仍使用原规则', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const build = (data, slug) => run('build-map.mjs', '--data', data, '--out', out, '--slug', slug);
  for (const slug of ['../outside', 'a\\b', 'a\nb', 'a#b', 'a?b', 'a%2fb', 'file:map', ' abc']) {
    const result = build('assets/example-map.json', slug);
    assert.equal(result.status, 1, slug);
    assert.match(result.stderr, /--slug/);
  }
  const input = JSON.parse(fs.readFileSync(path.join(project, 'assets/example-map.json'), 'utf8'));
  input.meta.slug = '章节-1.0';
  const file = path.join(dir, 'input.json');
  fs.writeFileSync(file, JSON.stringify(input));
  assert.match(build(file, 'valid').stderr, /meta\.slug/);
  assert.deepEqual(fs.readdirSync(dir), ['input.json']);
});
