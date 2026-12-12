import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {artifactManifest, publishMap} from '../scripts/publish-map.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-map-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const stage = path.join(dir, 'stage'), out = path.join(dir, 'out');
  const vendor = path.join(dir, 'mermaid.min.js');
  fs.mkdirSync(stage);
  fs.writeFileSync(vendor, 'bundle');
  const names = ['root.html', 'root.map-child.html', 'root.snapshot.json'];
  for (const name of names) fs.writeFileSync(path.join(stage, name), 'new ' + name);
  const dest = name => path.join(out, name);
  const read = name => fs.readFileSync(dest(name), 'utf8');
  const publish = force => publishMap(stage, out, vendor, force);
  return {stage, vendor, out, names, dest, read, publish};
}

test('保留已有依赖和其他文件，只有 --force 可以替换整组地图', t => {
  const {names, dest, read, publish} = fixture(t);
  publish(false);
  assert.equal(read('vendor/mermaid.min.js'), 'bundle');
  fs.writeFileSync(dest('vendor/mermaid.min.js'), 'custom');
  fs.writeFileSync(dest('notes.md'), 'notes');
  for (const name of names) fs.writeFileSync(dest(name), 'old');
  assert.throws(() => publish(false), /--force/);
  for (const name of names) assert.equal(read(name), 'old');
  publish(true);
  for (const name of names) assert.equal(read(name), 'new ' + name);
  assert.equal(read('vendor/mermaid.min.js'), 'custom');
  assert.equal(read('notes.md'), 'notes');
});

test('只读子页、目录和符号链接均不得覆盖，主图及快照保持原样', t => {
  const {out, names, dest, read, publish} = fixture(t);
  fs.mkdirSync(out);
  for (const name of names) fs.writeFileSync(dest(name), 'old');
  const child = dest(names[1]);
  fs.chmodSync(child, 0o444);
  assert.throws(() => publish(true), /只读|EACCES/);
  assert.equal(read(names[1]), 'old');
  fs.unlinkSync(child);
  fs.mkdirSync(child);
  assert.throws(() => publish(true), /普通文件/);
  fs.rmdirSync(child);
  fs.symlinkSync(dest(names[0]), child);
  assert.throws(() => publish(true), /符号链接/);
  assert.deepEqual(fs.readdirSync(out).sort(), names);
  assert.equal(read(names[0]), 'old');
  assert.equal(read(names[2]), 'old');
});

test('替换子页中途失败时恢复旧版，移除本次新建的 vendor', t => {
  const {out, names, dest, read, publish} = fixture(t);
  fs.mkdirSync(out);
  for (const name of names) fs.writeFileSync(dest(name), 'old ' + name);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === dest(names[1])) {
      assert.equal(read(names[0]), 'new ' + names[0]);
      throw new Error('模拟替换子页失败');
    }
    return rename(source, target);
  });
  assert.throws(() => publish(true), /模拟替换子页失败/);
  assert.deepEqual(fs.readdirSync(out).sort(), names);
  for (const name of names) assert.equal(read(name), 'old ' + name);
});

test('移走旧子页和快照之后主图替换失败，恢复整套旧文件', t => {
  const {stage, vendor, out, names, dest, read} = fixture(t);
  fs.mkdirSync(out);
  const [home, ...retired] = names;
  for (const name of retired) {
    fs.writeFileSync(dest(name), 'old ' + name);
    fs.unlinkSync(path.join(stage, name));
  }
  const meta = {guide: {files: artifactManifest(out)}};
  fs.writeFileSync(dest(home), 'const MAP_META = ' + JSON.stringify(meta) + ';');
  const original = names.map(read);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === dest(home)) {
      assert.ok(retired.every(name => !fs.existsSync(dest(name))));
      throw new Error('模拟主图写入失败');
    }
    return rename(source, target);
  });
  assert.throws(() => publishMap(stage, out, vendor, true, 'root'), /模拟主图写入失败/);
  assert.deepEqual(fs.readdirSync(out).sort(), names);
  assert.deepEqual(names.map(read), original);
});

test('新版已写入但旧备份清理失败时，必须提示残留路径并阻止按成功交付', t => {
  const {names, dest, read, publish} = fixture(t);
  publish(false);
  fs.writeFileSync(dest(names[0]), '旧源码');
  const remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (file, options) => {
    if (path.basename(file).startsWith('.coding-map-')) throw new Error('模拟清理失败');
    return remove(file, options);
  });
  assert.throws(() => publish(true), /已写入.*\.coding-map-.*模拟清理失败/);
  assert.equal(read(names[0]), 'new ' + names[0]);
});

test('首次交付中途出现同名文件时不覆盖、也不误删它', t => {
  const {out, names, dest, read, publish} = fixture(t);
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (source, target) => {
    if (target === dest(names[1])) {
      assert.equal(read(names[0]), 'new ' + names[0]);
      fs.writeFileSync(target, 'other');
    }
    return link(source, target);
  });
  assert.throws(() => publish(false), {code:'EEXIST'});
  assert.deepEqual(fs.readdirSync(out), [names[1]]);
  assert.equal(read(names[1]), 'other');
});

for (const operation of ['替换', '原地改写']) {
  test('回滚前有人' + operation + '主图，保留对方的内容和旧版备份', t => {
    const {out, names, dest, read, publish} = fixture(t);
    fs.mkdirSync(out);
    for (const name of names) fs.writeFileSync(dest(name), 'old ' + name);
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (source, target) => {
      if (target === dest(names[1])) {
        if (operation === '替换') {
          fs.writeFileSync(dest('concurrent'), 'other');
          rename(dest('concurrent'), dest(names[0]));
        } else fs.writeFileSync(dest(names[0]), 'other');
        throw new Error('模拟替换子页失败');
      }
      return rename(source, target);
    });
    assert.throws(() => publish(true), /回滚失败.*\.coding-map-/);
    assert.equal(read(names[0]), 'other');
    assert.equal(read(names[1]), 'old ' + names[1]);
    const folder = fs.readdirSync(out).find(f => f.startsWith('.coding-map-'));
    assert.equal(read(path.join(folder, 'old-' + names[0])), 'old ' + names[0]);
  });
}

test('文件系统不支持硬链接时也能新建和强制更新', t => {
  const {names, dest, read, publish} = fixture(t);
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('不支持硬链接'), {code: 'ENOTSUP'}); });
  publish(false);
  assert.equal(read('vendor/mermaid.min.js'), 'bundle');
  for (const name of names) fs.writeFileSync(dest(name), 'old');
  publish(true);
  for (const name of names) assert.equal(read(name), 'new ' + name);
});
