import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const stat = file => fs.lstatSync(file, {throwIfNoEntry: false, bigint: true});
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.mode === b.mode;

// 部分移动磁盘和网络盘不支持硬链接。两条路径都不能覆盖预检后出现的同名文件。
function linkOrCopy(source, target, original) {
  try {
    fs.linkSync(source, target);
    return original;
  } catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EPERM', 'ENOSYS', 'EMLINK'].includes(error.code)) throw error;
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    return stat(target);
  }
}

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// 清单随根页保存，无需单独分发文件。
export function artifactManifest(stage) {
  return Object.fromEntries(fs.readdirSync(stage).map(name => [name, digest(path.join(stage, name))]));
}

function readGuide(file) {
  const json = fs.readFileSync(file, 'utf8').match(/(?:^|[\r\n])const MAP_META = ([^\r\n]+);(?=[\r\n]|$)/)?.[1];
  try { return json && JSON.parse(json)?.guide; } catch { return undefined; }
}

// 旧版无清单。根据快照格式、子页路径或版本链接识别残留，不删除同名前缀的手写文件。
function isLegacyOutput(target, slug) {
  if (target.endsWith('.json'))
    return /^\s*\{\s*"format"\s*:\s*"coding-map-v1"/.test(fs.readFileSync(target, 'utf8'));
  const guide = readGuide(target);
  return guide?.peer === slug + '.html' ||
    [slug + '.html', slug + '.before.html'].includes(guide?.parents?.[0]?.href);
}

// 只从实际目录枚举，绝不把旧清单里的字符串直接当作文件路径。
function obsoleteFiles(out, stage, slug) {
  const main = path.join(out, slug + '.html');
  const manifest = stat(main)?.isFile() ? readGuide(main)?.files : null;
  const retired = [];
  for (const name of fs.readdirSync(out)) {
    if (!name.startsWith(slug + '.') ||
        !/^(?:snapshot\.json|before\.html|(?:before\.)?map-[a-z0-9_-]+\.html)$/i.test(name.slice(slug.length + 1)) ||
        stat(path.join(stage, name))) continue;
    const target = path.join(out, name);
    const old = stat(target);
    const hash = manifest?.[name];
    if (!hash && (!old?.isFile() || !isLegacyOutput(target, slug))) continue;
    if (!hash || !old?.isFile() || digest(target) !== hash)
      throw new Error('无法安全清理旧产物 ' + name + '，请核对文件或改用新目录');
    retired.push({target, old, remove: true});
  }
  return retired;
}

// 暂存和备份都在输出目录同一文件系统，避免跨盘移动。
export function publishMap(stage, out, vendorFile, force = false, slug) {
  const files = fs.readdirSync(stage).sort().map(name => ({
    source: path.join(stage, name), target: path.join(out, name),
  }));
  const vendorDir = path.join(out, 'vendor');
  const vendor = path.join(vendorDir, 'mermaid.min.js');
  for (const dir of [out, vendorDir]) {
    const entry = stat(dir);
    if (entry && !entry.isDirectory()) throw new Error('输出目录不能是文件或符号链接 ' + dir);
  }
  const existingVendor = stat(vendor);
  if (existingVendor && !existingVendor.isFile()) throw new Error('依赖必须是普通文件 ' + vendor);
  if (!existingVendor) files.unshift({source: vendorFile, target: vendor});
  if (slug && stat(out) && (force || !stat(path.join(out, slug + '.html'))))
    files.unshift(...obsoleteFiles(out, stage, slug));

  for (const file of files) {
    const {target} = file;
    const old = file.old ?? stat(target);
    if (!old) continue;
    if (target === vendor) throw new Error('依赖文件已变动 ' + target);
    if (!force) throw new Error('产物已存在，确认覆盖请加 --force：' + target);
    if (old.isSymbolicLink()) throw new Error('不能覆盖符号链接 ' + target);
    if (!old.isFile()) throw new Error('仅允许覆盖普通文件 ' + target);
    // rename 只检查目录权限，必须在替换前单独核实原文件可写。
    if (!(old.mode & 0o222n)) throw new Error('不能覆盖只读文件 ' + target);
    fs.accessSync(target, fs.constants.W_OK);
    file.old = old;
  }

  const published = [];
  let tmp, keepBackup = false, madeVendor = false;
  const madeOut = fs.mkdirSync(out, {recursive:true});
  try {
    tmp = fs.mkdtempSync(path.join(out, '.coding-map-'));
    for (const [i, file] of files.entries()) {
      if (file.old) file.backup = path.join(tmp, 'old-' + path.basename(file.target));
      if (file.remove) continue;
      file.ready = path.join(tmp, 'next-' + i);
      fs.copyFileSync(file.source, file.ready);
      if (file.old) {
        fs.chmodSync(file.ready, Number(file.old.mode & 0o777n));
        linkOrCopy(file.target, file.backup, file.old);
      }
      file.next = stat(file.ready);
    }
    madeVendor = !!fs.mkdirSync(vendorDir, {recursive:true});
    for (const file of files) {
      if (file.old) {
        if (!same(file.old, stat(file.target))) throw new Error('输出文件已变动 ' + file.target);
        if (file.remove) fs.renameSync(file.target, file.backup);
        else fs.renameSync(file.ready, file.target);
      } else {
        file.next = linkOrCopy(file.ready, file.target, file.next);
      }
      published.push(file);
    }
  } catch (error) {
    const failures = [];
    for (const file of published.reverse()) {
      try {
        if (file.remove) {
          linkOrCopy(file.backup, file.target, file.old);
          continue;
        }
        if (!same(file.next, stat(file.target))) throw new Error('输出文件已变动 ' + file.target);
        if (file.backup) fs.renameSync(file.backup, file.target);
        else fs.unlinkSync(file.target);
      } catch (e) { failures.push(e.message); }
    }
    if (failures.length) {
      keepBackup = true;
      throw new Error(error.message + '，回滚失败，保留备份于 ' + tmp + '：' + failures.join('；'), {cause:error});
    }
    throw error;
  } finally {
    if (tmp && !keepBackup) {
      try { fs.rmSync(tmp, {recursive:true, force:true}); }
      catch (e) {
        const message = '未能清理暂存目录 ' + tmp + '，其中可能含有旧源码。' + e.message;
        if (published.length === files.length)
          throw new Error('新版本已写入，请勿分享整个目录。' + message, {cause: e});
        console.warn(message);
      }
    }
    if (published.length !== files.length) {
      // 只移除本次创建且仍为空的目录，保留用户文件。
      if (madeVendor) try { fs.rmdirSync(vendorDir); } catch {}
      if (madeOut) try { fs.rmdirSync(out); } catch {}
    }
  }
}
