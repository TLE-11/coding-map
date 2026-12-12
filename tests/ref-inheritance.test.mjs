import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compareCards} from '../scripts/map-editions.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(file, 'utf8');

test('子图标题改动在两版都标记父卡和上游，单改布局不标记', () => {
  const before = JSON.parse(read(path.join(project, 'assets/guide-example.json')));
  before.docs.find(d => d.id === 'reserve').dependsOn = ['collect'];
  const after = structuredClone(before);
  const child = after.docs.find(d => d.id === 'collect').child;
  child.over = child.over.replace('flowchart LR', 'flowchart TB');
  const check = expected => {
    assert.deepEqual(Object.fromEntries(compareCards(before, after, true)), expected);
    assert.deepEqual(Object.fromEntries(compareCards(after, before, false)), expected);
  };
  check({});
  child.meta.h1 = '核对取书状态和截止时间';
  check({collect: '子图有变动', reserve: '依赖变动 · collect'});
});

test('复用快照只更新根版本，继承的子图跟随，显式固定在同一旧提交的子图不变', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-refs-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
    {cwd: root, encoding: 'utf8', env: {PATH: process.env.PATH, HOME: root}}).trim();
  const file = 'assets/guide-example.js';
  git('init', '-q');
  fs.mkdirSync(path.join(root, 'assets'));
  function commit(code) {
    fs.writeFileSync(path.join(root, file), code);
    git('add', file);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  const original = read(path.join(project, file));
  const old = commit(original);
  const current = commit(original.replace("hold.status === '待取'", "hold.status === '未处理'"));

  function build(data, dir, ...args) {
    const input = path.join(root, 'map.json');
    fs.writeFileSync(input, JSON.stringify(data));
    return JSON.parse(execFileSync(process.execPath, [path.join(project, 'scripts/build-map.mjs'),
      '--data', input, '--repo', root, '--out', path.join(root, dir), ...args], {encoding: 'utf8'}));
  }
  const map = JSON.parse(read(path.join(project, 'assets/guide-example.json')));
  const child = (page, id) => page.docs.find(d => d.id === id).child;
  map.meta.ref = old;
  const inherited = child(map, 'collect');
  map.docs.find(d => d.id === 'borrow').child = {...inherited, meta: {...inherited.meta, slug: 'pinned', ref: old}};
  const before = build(map, 'before');
  const reused = JSON.parse(read(before.snapshot)).root;
  reused.meta.ref = current;
  const after = build(reused, 'after', '--before', before.snapshot);
  const updated = JSON.parse(read(after.snapshot)).root;
  assert.equal(child(updated, 'collect').meta.revision, current);
  assert.equal(child(updated, 'collect').meta.ref, undefined);
  assert.equal(child(updated, 'borrow').meta.revision, old);
  assert.equal(child(updated, 'borrow').meta.ref, old);

  function changes(filename) {
    const html = read(path.join(root, 'after', filename));
    return JSON.parse(html.match(/^const MAP_META = (.+);$/m)[1]).guide.changes;
  }
  assert.deepEqual(changes('book-reservation.html'), {collect: '子图有变动'});
  assert.deepEqual(changes('book-reservation.map-pickup-check.html'), {pending: '源码变动', unchanged: '依赖变动 · pending'});
  assert.deepEqual(changes('book-reservation.map-pinned.html'), {});
});
