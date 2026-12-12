import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveSources, validateSnapshotSource, checkSources} from '../scripts/source-map.mjs';
import {collectMaps, staleCards, updateMaps} from '../scripts/map-editions.mjs';

const file = 'src/main demo.js';
const code = 'const a = 4;\r\nfunction pay$ (n) {\r\n  return n <= a;\r\n}\r\n';
const method = {path: file, start: 2, end: 3, symbol: 'pay$', highlight: [3]};
const map = (source = method) => ({meta: {}, docs: [{id: 'pay', source}, {id: 'extra'}]});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-source-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, file), code);
  return root;
}

test('只保存选中行，规范化 CRLF，不改原数据；旧地图可省略 repo', t => {
  const root = setup(t);
  const input = map();
  const result = resolveSources(input, root);
  assert.match(result.meta.revision, /无 Git/);
  const {source} = result.docs[0];
  assert.deepEqual(source.lines, ['function pay$ (n) {', '  return n <= a;']);
  assert.deepEqual(source.highlight, [3]);
  assert.match(source.hash, /^[a-f0-9]{64}$/);
  assert.equal(input.docs[0].source.hash, undefined);
  assert.throws(() => resolveSources(input), /--repo/);
  const legacy = {meta: {}, docs: [{id: 'old'}]};
  assert.equal(resolveSources(legacy), legacy);
});

test('混合换行保留空行，旧快照单行内含 CR 时即便哈希正确也拒绝', t => {
  const root = setup(t);
  fs.writeFileSync(path.join(root, file), 'one\rtwo\r\nthree\n\rfive\r');
  const source = {path: file, start: 1, end: 5};
  assert.deepEqual(resolveSources(map(source), root).docs[0].source.lines, ['one','two','three','','five']);
  assert.throws(() => resolveSources(map({...source, end: 6}), root), /超过文件行数/);
  const line = 'one\rtwo';
  const hash = createHash('sha256').update(line).digest('hex');
  assert.throws(() => validateSnapshotSource({...source, end: 1, lines: [line], hash}), /source.lines/);
});

test('拒绝越界行、高亮越界、方法子串、非调用形态及过长片段', t => {
  const root = setup(t);
  for (const patch of [{start: 0}, {start: 4}, {end: 5}, {end: 202}, {highlight: [4]},
    {symbol: 'ay$'}, {symbol: 'pay'}, {symbol: 'n'}, {symbol: '.*'}])
    assert.throws(() => resolveSources(map({...method, ...patch}), root), /docs\[pay\]/);
  fs.writeFileSync(path.join(root, file), 'a'.repeat(65537));
  assert.throws(() => resolveSources(map({path: file, start: 1, end: 1}), root), /64 KiB/);
});

test('拒绝非普通文件、目录穿越、任意一级符号链接和非 UTF-8 文本', t => {
  const root = setup(t);
  fs.symlinkSync('src', path.join(root, 'alias'));
  fs.symlinkSync(file, path.join(root, 'link'));
  for (const p of ['src', 'alias/main demo.js', 'link', '.git/config', '../x', '/x', 'C:\\a', 'missing'])
    assert.throws(() => resolveSources(map({...method, path: p}), root), /docs\[pay\]/);
  for (const [bytes, expected] of [[Buffer.of(0), /二进制/], [Buffer.of(255), /UTF-8/],
    [Buffer.alloc(4 * 1024 * 1024 + 1), /4 MiB/]]) {
    fs.writeFileSync(path.join(root, file), bytes);
    assert.throws(() => resolveSources(map(), root), expected);
  }
});

test('已保存的快照不依赖工作区文件，拒绝错误的路径、行、哈希和标识符', t => {
  const root = setup(t);
  const {source} = resolveSources(map(), root).docs[0];
  fs.renameSync(path.join(root, file), path.join(root, 'new.js'));
  assert.equal(validateSnapshotSource(source), source);
  for (const patch of [{path: '../bad'}, {start: 1}, {highlight: [1]}, {symbol: 'fail'},
    {hash: ''}, {lines: ['function pay$ (n) {', '  return n > a;']}, {lines: [1, 2]}])
    assert.throws(() => validateSnapshotSource({...source, ...patch}));
});

test('按片段识别内容改动、行漂移与文件移动，无关变更不重报', t => {
  const root = setup(t);
  const input = map();
  input.docs[1].source = {path: file, start: 1, end: 1};
  const baseline = resolveSources(input, root);
  const ids = () => checkSources(baseline, root).map(c => c.id);
  fs.appendFileSync(path.join(root, file), '// fine');
  assert.deepEqual(ids(), []);
  fs.writeFileSync(path.join(root, file), code.replace('<=', '>'));
  assert.deepEqual(ids(), ['pay']);
  fs.writeFileSync(path.join(root, file), '\n' + code);
  assert.deepEqual(ids(), ['pay', 'extra']);
  fs.renameSync(path.join(root, file), path.join(root, 'new.js'));
  assert.match(checkSources(baseline, root)[0].reason, /已移动/);
});

test('预检通过后未复核的另一片段变化，不能混进最终快照', t => {
  const root = fs.realpathSync(setup(t));
  const input = map();
  input.meta.slug = 'sample';
  input.docs[1].source = {path: file, start: 1, end: 1};
  const previous = collectMaps(input, root);
  const changed = code.replace('<=', '>');
  fs.writeFileSync(path.join(root, file), changed);
  const {review} = staleCards(previous, root);
  assert.deepEqual(Object.keys(review.sample.docs), ['pay']);
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === path.join(root, file) && ++reads === 2)
      fs.writeFileSync(name, changed.replace('a = 4', 'a = 5'));
    return read(name, ...args);
  });
  assert.throws(() => updateMaps(previous, review, root), /extra.*--check/);
});

function gitFixture(t) {
  const root = setup(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
    {cwd: root, encoding: 'utf8', env: {PATH: process.env.PATH, HOME: root}}).trim();
  git('init', '-q');
  fs.symlinkSync(file, path.join(root, 'link'));
  git('add', 'src', 'link');
  git('commit', '-qm', 'fixture');
  return {root, git, head: git('rev-parse', 'HEAD')};
}

test('Git 隐藏未跟踪文件时仍记录工作区改动', t => {
  const {root, git} = gitFixture(t);
  git('config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(root, 'new.js'), code);
  assert.equal(git('status', '--porcelain'), '');
  assert.match(resolveSources(map({...method, path: 'new.js'}), root).meta.revision, /有改动/);
});

test('工作区干净时，仅在页面实际引用被忽略的文件时提示含未跟踪源码', t => {
  const {root, git, head} = gitFixture(t);
  const generated = 'generated file.js';
  fs.appendFileSync(path.join(root, '.git/info/exclude'), '\n/' + generated + '\n');
  fs.writeFileSync(path.join(root, generated), code);
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
  const data = map();
  assert.equal(resolveSources(data, root).meta.revision, head + ' · 工作区干净');
  data.docs[1].source = {...method, path: generated};
  assert.equal(resolveSources(data, root).meta.revision, head + ' · 工作区含未跟踪源码');
});

test('历史提交、工作区和未跟踪改动分开，Git 历史拒绝链接和无效 ref', t => {
  const {root, git, head} = gitFixture(t);
  assert.match(resolveSources(map(), root).meta.revision, /干净/);
  fs.writeFileSync(path.join(root, 'pending'), 'pending');
  assert.match(resolveSources(map(), root).meta.revision, /有改动/);
  fs.writeFileSync(path.join(root, file), code.replace('<=', '>'));
  const history = input => resolveSources({...input, meta: {ref: 'HEAD'}}, root);
  const snapshot = history(map());
  assert.equal(snapshot.meta.revision, head);
  assert.match(snapshot.docs[0].source.lines[1], /<=/);
  assert.match(resolveSources(map(), root).docs[0].source.lines[1], />/);
  assert.deepEqual(checkSources(snapshot, root).map(c => c.id), ['pay']);
  assert.throws(() => history(map({...method, path: 'link'})), /普通文件/);
  assert.throws(() => resolveSources({...map(), meta: {ref: 'unknown'}}, root), /Git 提交/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});
