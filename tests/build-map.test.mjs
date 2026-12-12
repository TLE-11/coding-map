import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const example = path.join(project, 'assets/guide-example.json');
const read = file => fs.readFileSync(file, 'utf8');
function cli(expected, ...args) {
  const {status, stdout, stderr} = spawnSync(process.execPath,
    [path.join(project, 'scripts/build-map.mjs'), ...args], {encoding: 'utf8'});
  assert.equal(status, expected, stderr || stdout);
  return expected === 1 ? stderr : JSON.parse(stdout);
}

function page(file) {
  const html = read(file);
  const {guide} = JSON.parse(html.match(/^const MAP_META = (.+);$/m)[1]);
  const cards = JSON.parse(html.match(/^const DOCS = (.+);$/m)[1]);
  return {guide, doc: id => cards.find(c => c.id === id)};
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-cli-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const source = path.join(root, 'assets/guide-example.js');
  fs.mkdirSync(path.dirname(source));
  fs.copyFileSync(path.join(project, 'assets/guide-example.js'), source);
  return {root, source, out: path.join(root, 'out')};
}

test('全树构建和快照核对，子图变更只标记该节点、依赖方和上层入口', t => {
  const {root, source, out} = fixture(t);
  const args = ['--data', example, '--repo', root];
  const result = cli(0, ...args, '--out', out, '--snapshot');
  const home = page(result.output);
  const child = home.doc('collect').child.href;
  assert.deepEqual(result.pages.sort(), [path.basename(result.output), child].sort());
  assert.equal(page(path.join(out, child)).guide.parents[0].href, path.basename(result.output));
  assert.ok(fs.existsSync(path.join(out, 'vendor/mermaid.min.js')));
  const check = ['--check', result.snapshot, '--repo', root];
  assert.deepEqual(cli(0, ...check), {stale: false, affected: {}});

  fs.writeFileSync(source, read(source).replace("hold.status === '待取'", "hold.status === '未处理'"));
  const {stale, affected} = cli(2, ...check);
  assert.ok(stale);
  assert.deepEqual(Object.keys(affected['pickup-check']).sort(), ['pending', 'unchanged']);
  assert.deepEqual(Object.keys(affected['book-reservation']), ['collect']);

  const current = path.join(root, 'comparison');
  const compared = cli(0, ...args, '--out', current, '--before', result.snapshot);
  assert.equal(compared.pages.length, 4);
  const after = page(compared.output);
  const before = page(path.join(current, after.guide.peer));
  const detail = parent => page(path.join(current, parent.doc('collect').child.href));
  assert.equal(before.guide.peer, path.basename(compared.output));
  assert.equal(detail(before).guide.peer, after.doc('collect').child.href);
  assert.match(detail(before).doc('pending').source.lines.join('\n'), /待取/);
  assert.match(detail(after).doc('pending').source.lines.join('\n'), /未处理/);
  for (const parent of [before, after]) {
    assert.deepEqual(Object.keys(parent.guide.changes), ['collect']);
    assert.deepEqual(Object.keys(detail(parent).guide.changes).sort(), ['pending', 'unchanged']);
  }
});

test('子页校验失败或子页文件冲突时，主页面和快照均不落盘', t => {
  const {root, out} = fixture(t);
  const input = JSON.parse(read(example));
  const bad = path.join(root, 'invalid.json');
  const child = input.docs.find(doc => doc.child).child;
  child.tree[0].kw = ['missingAnchor'];
  fs.writeFileSync(bad, JSON.stringify(input));
  const args = ['--out', out, '--repo', root, '--data'];
  assert.match(cli(1, ...args, bad), /missingAnchor/);
  assert.ok(!fs.existsSync(out) || !fs.readdirSync(out).length);

  fs.mkdirSync(out, {recursive: true});
  const name = input.meta.slug + '.map-' + child.meta.slug + '.html';
  fs.writeFileSync(path.join(out, name), 'old');
  assert.match(cli(1, ...args, example), /--force/);
  assert.deepEqual(fs.readdirSync(out), [name]);
  assert.equal(read(path.join(out, name)), 'old');
});

test('--force 遇到只读子页时，整套 HTML 和快照均保留原版', t => {
  const {root, source, out} = fixture(t);
  const args = ['--data', example, '--repo', root, '--out', out];
  const result = cli(0, ...args);
  const files = [...result.pages.map(name => path.join(out, name)), result.snapshot];
  const before = files.map(read);
  fs.chmodSync(files.find(file => file.includes('.map-')), 0o444);
  fs.writeFileSync(source, read(source).replace('hold.available + 1', 'hold.available + 2'));
  assert.match(cli(1, ...args, '--force'), /只读|EACCES/);
  assert.deepEqual(files.map(read), before);
});

function basicMap(root) {
  const input = JSON.parse(read(example));
  input.docs = input.docs.map(({child, source, ...doc}) => doc);
  const file = path.join(root, 'basic.json');
  fs.writeFileSync(file, JSON.stringify(input));
  return file;
}

test('--force 缩减交付范围时移除本图旧源码、快照和对照页，保留其他文件', t => {
  const {root, out} = fixture(t);
  const args = ['--data', example, '--repo', root, '--slug', 'library'];
  const old = cli(0, ...args, '--out', path.join(root, 'baseline'));
  const full = cli(0, ...args, '--before', old.snapshot, '--out', out);
  assert.equal(full.pages.length, 4);
  const unrelated = path.join(out, 'library.map-notes.html');
  fs.writeFileSync(unrelated, '自写笔记');
  const other = cli(0, '--data', example, '--repo', root, '--slug', 'library2', '--out', out);
  const copy = read(other.snapshot);
  const simplified = cli(0, '--data', basicMap(root), '--slug', 'library', '--out', out, '--force');
  assert.deepEqual(simplified.pages, ['library.html']);
  assert.equal(simplified.snapshot, null);
  for (const name of full.pages.filter(name => name !== 'library.html'))
    assert.ok(!fs.existsSync(path.join(out, name)), name);
  assert.ok(!fs.existsSync(full.snapshot));
  assert.doesNotMatch(read(full.output), /function reserve/);
  assert.equal(read(unrelated), '自写笔记');
  assert.equal(read(other.snapshot), copy);
  assert.ok(fs.existsSync(path.join(out, 'vendor/mermaid.min.js')));
});

test('标题中的 Unicode 分隔符不影响识别旧页，输出名大小写服从实际文件系统', t => {
  const {root, out} = fixture(t);
  const input = JSON.parse(read(example));
  input.meta.h1 += '\u2028预约\u2029';
  const pathToInput = path.join(root, 'unicode.json');
  fs.writeFileSync(pathToInput, JSON.stringify(input));
  const build = slug => cli(0, '--data', pathToInput, '--repo', root, '--slug', slug, '--out', out, '--force');
  const full = build('Library');
  const alias = fs.existsSync(path.join(out, 'library.html'));
  const child = path.join(out, full.pages[1]);
  const rebuilt = build('library');
  const names = fs.readdirSync(out);
  for (const name of [...rebuilt.pages, path.basename(rebuilt.snapshot)]) assert.ok(names.includes(name), name);
  if (alias) assert.deepEqual(rebuilt.pages, full.pages);
  delete input.docs.find(doc => doc.child).child;
  fs.writeFileSync(pathToInput, JSON.stringify(input));
  build('library');
  assert.equal(fs.existsSync(child), !alias);
  if (!alias) assert.ok(!fs.existsSync(path.join(out, rebuilt.pages[1])));
  if (!alias) build('Library');
  assert.ok(!fs.existsSync(child));
});

test('过期子页经手工改动或旧版没有清单时，覆盖前报出文件名并完整保留', t => {
  const {root, out} = fixture(t);
  const full = cli(0, '--data', example, '--repo', root, '--out', out);
  const child = path.join(out, full.pages.find(name => name.includes('.map-')));
  const home = read(full.output), original = read(child), saved = read(full.snapshot);
  const args = ['--data', basicMap(root), '--out', out, '--force'];
  fs.appendFileSync(child, '手工补充');
  assert.match(cli(1, ...args), /pickup-check\.html/);
  assert.equal(read(child), original + '手工补充');
  assert.equal(read(full.output), home);
  assert.equal(read(full.snapshot), saved);

  fs.writeFileSync(child, original);
  const legacy = home.replace(/^const MAP_META = (.+);$/m, (_, json) => {
    const meta = JSON.parse(json);
    delete meta.guide.files;
    return 'const MAP_META = ' + JSON.stringify(meta) + ';';
  });
  fs.writeFileSync(full.output, legacy);
  assert.match(cli(1, ...args), /新目录/);
  assert.equal(read(full.output), legacy);
  assert.equal(read(child), original);
  assert.equal(read(full.snapshot), saved);
});

test('单独 CR 换行时只导出选中的行，HTML 和快照均不带下一行', t => {
  const {root, out} = fixture(t);
  const input = JSON.parse(read(example));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'visible\rNOT_SELECTED\r');
  input.docs[0].source = {path: 'sample.txt', start: 1, end: 1};
  const file = path.join(root, 'input.json');
  fs.writeFileSync(file, JSON.stringify(input));
  const result = cli(0, '--data', file, '--repo', root, '--out', out);
  assert.deepEqual(page(result.output).doc('reserve').source.lines, ['visible']);
  for (const name of [result.output, result.snapshot]) assert.doesNotMatch(read(name), /NOT_SELECTED/);
});

test('旧样例沿用原命令，保留三张图和原说明卡', t => {
  const {out} = fixture(t);
  const data = path.join(project, 'assets/example-map.json');
  const input = JSON.parse(read(data));
  const result = cli(0, '--out', out, '--data', data);
  assert.equal(result.validated, true);
  assert.deepEqual(result.tabs, ['over', 'seq', 'flow']);
  assert.equal(result.snapshot, null);
  assert.deepEqual(page(result.output).doc(input.docs[0].id), input.docs[0]);
});

test('增量补丁必须覆盖复核清单，不能覆盖无关卡片，保留历史快照', t => {
  const {root, source, out} = fixture(t);
  const baseline = cli(0, '--data', example, '--repo', root, '--out', out);
  const saved = read(baseline.snapshot);
  fs.writeFileSync(source, read(source).replace('hold.available + 1', '1 + hold.available'));
  const patch = path.join(root, 'review.json');
  const args = ['--update', baseline.snapshot, '--data', patch, '--repo', root,
    '--out', path.join(root, 'updated')];
  const write = docs => fs.writeFileSync(patch, JSON.stringify({'book-reservation': {docs}}));
  write({release: {}});
  assert.match(cli(1,...args), /缺少复核结果.*collect/);
  write({release: {}, collect: {}, reserve: {body:'不该修改'}});
  assert.match(cli(1,...args), /不能修改 reserve/);
  write({release: {}, collect: {}});
  assert.match(cli(1,...args), /expectedHash/);
  const {review} = cli(2, '--check', baseline.snapshot, '--repo', root);
  const {release, collect} = review['book-reservation'].docs;
  assert.deepEqual(collect, {});
  write({release: {...release, body:'处理到期时恢复 1 本可借库存。'}, collect});
  const result = cli(0, ...args);
  assert.equal(read(baseline.snapshot), saved);
  const home = page(result.output);
  assert.equal(home.doc('release').body, '处理到期时恢复 1 本可借库存。');
  assert.equal(home.doc('release').source.hash, release.expectedHash);
  assert.ok(!read(result.snapshot).includes('expectedHash'));
  assert.match(home.doc('release').source.lines.join(''), /1 \+ hold.available/);
  assert.deepEqual(home.doc('reserve'), page(baseline.output).doc('reserve'));
  assert.deepEqual(home.guide.changes, {release:'源码变动',collect:'依赖变动 · release'});
  assert.equal(cli(0,'--check',result.snapshot,'--repo',root).stale, false);
});

test('影响的卡片相同，复核后源码再改也必须拒绝，重新复核才可更新', t => {
  const {root, source, out} = fixture(t);
  const baseline = cli(0, '--data', example, '--repo', root, '--out', out);
  const check = ['--check', baseline.snapshot, '--repo', root];
  const patch = path.join(root, 'review.json'), updated = path.join(root, 'updated');
  const args = ['--update', baseline.snapshot, '--repo', root, '--data', patch, '--out', updated];
  const original = read(source);
  function review(n) {
    fs.writeFileSync(source, original.replace('hold.available + 1', 'hold.available + ' + n));
    const {review} = cli(2, ...check);
    const card = review['book-reservation'].docs.release;
    assert.match(card.expectedHash, /^[a-f0-9]{64}$/);
    card.body = '恢复 ' + n + ' 本库存。';
    fs.writeFileSync(patch, JSON.stringify(review));
  }
  review(2);
  fs.writeFileSync(source, original.replace('hold.available + 1', 'hold.available + 3'));
  assert.match(cli(1, ...args), /release.*--check/);
  assert.ok(!fs.existsSync(updated));
  review(3);
  const result = cli(0, ...args);
  assert.equal(page(result.output).doc('release').body, '恢复 3 本库存。');
  assert.equal(cli(0, '--check', result.snapshot, '--repo', root).stale, false);
});

test('原区间失效时先对新位置取哈希，补丁不能套用到再次变化的片段', t => {
  const {root, source, out} = fixture(t);
  const baseline = cli(0, '--data', example, '--repo', root, '--out', out);
  const check = ['--check', baseline.snapshot, '--repo', root];
  const patch = path.join(root, 'review.json');
  const args = ['--update', baseline.snapshot, '--repo', root, '--data', patch, '--out', path.join(root, 'new')];
  fs.writeFileSync(source, read(source).replace('function release', '\n\n\nfunction release'));
  const {review} = cli(2, ...check);
  const card = review['book-reservation'].docs.release;
  assert.equal(card.expectedHash, null);
  card.source = {path: 'assets/guide-example.js', start: 27, end: 29, symbol: 'release'};
  fs.writeFileSync(patch, JSON.stringify(review));
  assert.match(cli(1, ...args), /expectedHash/);
  const checked = cli(2, ...check, '--data', patch).review;
  fs.writeFileSync(patch, JSON.stringify(checked));
  const moved = read(source);
  fs.writeFileSync(source, moved.replace('hold.available + 1', 'hold.available + 4'));
  assert.match(cli(1, ...args), /release.*--check/);
  fs.writeFileSync(source, moved);
  const result = cli(0, ...args);
  assert.equal(page(result.output).doc('release').source.start, 27);
});

test('图书示例的到期边界与重复扫码', async () => {
  const {reserve, collect} = (await import('../assets/guide-example.js')).default;
  const held = reserve(2,0);
  assert.equal(held.available, 1);
  const borrowed = collect(held,23);
  const expired = collect(held,24);
  assert.equal(borrowed.status, '已借出');
  assert.equal(expired.status, '已到期');
  assert.equal(collect(borrowed,25).available, 1);
  assert.equal(collect(expired,25).available, 2);
  assert.throws(() => reserve(0,0), /没有可借/);
});
