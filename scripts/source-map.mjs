import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const MAX_FILE = 4 * 1024 * 1024;
const fail = message => { throw new Error(message); };

function sourceRoot(repo) {
  if (!repo || !path.isAbsolute(repo) || !fs.statSync(repo).isDirectory())
    fail('请通过 --repo 指定源码根目录');
  return fs.realpathSync(repo);
}

function git(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs',
    '--git-dir=.git', '--work-tree=.', ...args], {
    cwd: root, maxBuffer: MAX_FILE, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveCommit(root, ref) {
  if (ref === undefined) return;
  if (typeof ref !== 'string' || !ref.trim() || ref.includes('\0')) fail('meta.ref 需要 Git 版本');
  try {
    return git(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
  } catch { fail('无法解析 Git 提交 ' + ref + '，请核对 --repo 与 meta.ref'); }
}

function workingRevision(root, docs) {
  if (!fs.existsSync(path.join(root, '.git'))) return '工作区（无 Git）';
  const status = git(root, 'status', '--porcelain=v2', '--branch', '--no-ahead-behind',
    '--untracked-files=normal').toString();
  const head = status.match(/^# branch\.oid ([a-f0-9]+)$/m)?.[1] ?? 'HEAD 未确定';
  if (status.split('\n').some(line => line && !line.startsWith('# '))) return head + ' · 工作区有改动';

  // status 会跳过被忽略的文件。按页核对实际引用的路径，避免逐卡启动 Git。
  const files = [...new Set(docs.filter(d => d.source).map(d => d.source.path))];
  if (files.length) {
    const tracked = new Set(git(root, 'ls-files', '-z', '--', ...files).toString().split('\0'));
    if (files.some(file => !tracked.has(file))) return head + ' · 工作区含未跟踪源码';
  }
  return head + ' · 工作区干净';
}

function readFile(root, file, commit) {
  let bytes;
  if (commit) {
    // 确认模式与大小再读取原始 blob，不解析链接，也不切换用户分支。
    const entry = git(root, 'ls-tree', '-l', '-z', commit, '--', file).toString();
    if (!entry) fail('指定版本中找不到 ' + file);
    const match = /^100\d{3} blob ([a-f0-9]+)\s+(\d+)\t/.exec(entry);
    if (!match) fail('仅允许普通文件 ' + file);
    if (Number(match[2]) > MAX_FILE) fail('源文件超过 4 MiB');
    bytes = git(root, 'cat-file', 'blob', match[1]);
  } else {
    let current = root;
    for (const part of file.split('/')) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, {throwIfNoEntry: false});
      if (!stat) fail('文件不存在或已移动 ' + file);
      if (stat.isSymbolicLink()) fail('不允许符号链接 ' + file);
    }
    const stat = fs.statSync(current);
    if (!stat.isFile()) fail('仅允许普通文件 ' + file);
    if (stat.size > MAX_FILE) fail('源文件超过 4 MiB');
    bytes = fs.readFileSync(current);
  }
  if (bytes.includes(0)) fail('不允许二进制文件 ' + file);
  let text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
  catch { fail('源文件必须是 UTF-8 文本 ' + file); }
  return text ? text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : [];
}

function snippet(source, select) {
  const {path: file, start, end, symbol, highlight = []} = source ?? {};
  if (typeof file !== 'string' || !file) fail('缺少 source.path');
  const parts = file.split('/');
  if (/[\\:\x00-\x1f]/.test(file) || parts.some(p => !p || p === '.' || p === '..' || p.toLowerCase() === '.git'))
    fail('source.path 需要仓库内的相对路径，使用 / 分隔');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start >= 200)
    fail('source.start/end 需要从 1 开始的闭区间，最多 200 行');
  if (!Array.isArray(highlight) || highlight.some(n => !Number.isInteger(n) || n < start || n > end))
    fail('source.highlight 必须是片段范围内的行号数组');
  const lines = select(file, start, end);
  const text = lines.join('\n');
  if (Buffer.byteLength(text) > 65536) fail('源码片段超过 64 KiB');
  if (symbol !== undefined) {
    // 只校验标识符后跟左括号的文本形态，无法区分定义、调用和注释。
    if (typeof symbol !== 'string' || !/^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(symbol))
      fail('source.symbol 需要单个方法名');
    const pattern = new RegExp('(?<![$\\p{ID_Continue}])' + symbol.replaceAll('$', '\\$') + '\\s*\\(', 'u');
    if (!pattern.test(text)) fail('片段中找不到方法 ' + symbol + '(');
  }
  const hash = createHash('sha256').update(text).digest('hex');
  return {...source, highlight, lines, hash};
}

function reader(root, commit) {
  const files = new Map();
  return source => snippet(source, (file, start, end) => {
    if (!files.has(file)) files.set(file, readFile(root, file, commit));
    const all = files.get(file);
    if (end > all.length) fail('source.end 超过文件行数 ' + file);
    return all.slice(start - 1, end);
  });
}

export function validateSnapshotSource(source) {
  const snapshot = snippet(source, (file, start, end) => {
    const {lines} = source;
    if (!Array.isArray(lines) || lines.length !== end - start + 1 ||
        lines.some(line => typeof line !== 'string' || /[\r\n\0]/.test(line)))
      fail('source.lines 与源码行范围不一致 ' + file);
    return lines;
  });
  if (snapshot.hash !== source.hash) fail('source.hash 与快照内容不一致');
  return source;
}

export function resolveSources(data, repo, ref = data.meta.ref) {
  if (!repo && !data.docs.some(doc => doc.source !== undefined) && ref === undefined) return data;
  const root = sourceRoot(repo);
  const commit = resolveCommit(root, ref);
  const read = reader(root, commit);
  const docs = data.docs.map(doc => {
    if (doc.source === undefined) return doc;
    try { return {...doc, source: read(doc.source)}; }
    catch (error) { fail('docs[' + doc.id + '].source ' + error.message); }
  });
  const revision = commit ?? workingRevision(root, docs);
  return {...data, meta: {...data.meta, revision}, docs};
}

// 即使基线来自历史提交，也始终对照当前工作区。文件其余行变化不影响该片段。
export function checkSources(data, repo) {
  const read = reader(sourceRoot(repo));
  const changes = [];
  for (const {id, source} of data.docs) {
    if (source === undefined) continue;
    try {
      if (!source?.hash) fail('缺少原始片段哈希');
      const {hash} = read(source);
      if (hash !== source.hash) changes.push({id, reason: '源码片段已变化或行号已移动', hash});
    } catch (error) { changes.push({id, reason: error.message}); }
  }
  return changes;
}
