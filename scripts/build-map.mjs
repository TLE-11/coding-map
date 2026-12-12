#!/usr/bin/env node
/**
 * build-map.mjs — 从 JSON 数据契约生成代码地图 HTML（对照 feature-change-preview 的 build_overview.mjs）
 *
 * 用法见 --help。先在临时目录检查所有页面，全部通过后才写入交付目录。
 * 快照用于离线版本对比和增量核对，不依赖上一次的源代码目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {collectMaps, staleCards, compareCards, updateMaps} from './map-editions.mjs';
import {validateScenarios} from './scenarios.mjs';
import {artifactManifest, publishMap} from './publish-map.mjs';

const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = path.join(skillRoot, 'assets/code-map-template.html');
const VALIDATOR = path.join(skillRoot, 'scripts/validate-map.js');
const MERMAID_VENDOR = path.join(skillRoot, 'assets/vendor/mermaid.min.js');

const KNOWN_TABS = ['over', 'seq', 'flow'];
const SCENARIOS = path.join(skillRoot, 'assets/scenarios.js');
const DOC_BADGES = ['新增', '调整', '测试', '复用'];
const TREE_TYPES = ['module', 'pkg', 'class', 'iface', 'method'];
const TREE_BADGES = ['new', 'mod', 'old'];

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (['--force', '--help', '--snapshot'].includes(t)) { o[t.slice(2)] = true; continue; }
    if (!['--data','--out','--slug','--repo','--before','--check','--update'].includes(t)) fail('未知选项 ' + t);
    if (!t.startsWith('--') || !argv[i + 1]) throw new Error('Expected --option value: ' + t);
    o[t.slice(2)] = argv[++i];
  }
  return o;
}
const fail = msg => { throw new Error(msg); };
/* JSON 文本安全内联到 <script>：转义 < 防止 </script> 提前闭合 */
const jsLiteral = v => JSON.stringify(v).replaceAll('<', '\\u003c');

function validateContract(D) {
  const M = D.meta || fail('缺少 meta 对象');
  ['title', 'h1', 'subtitle', 'project', 'docCap', 'slug', 'welcomeSub'].forEach(k => {
    if (typeof M[k] !== 'string' || !M[k].trim()) fail(`meta.${k} 必须是非空字符串`);
  });
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(M.slug)) fail('meta.slug 只能含字母数字、连字符、下划线');
  if (M.docSummary !== undefined && typeof M.docSummary !== 'string') fail('meta.docSummary 必须是字符串');
  if (M.stats !== undefined && !Array.isArray(M.stats)) fail('meta.stats 必须是数组');
  (M.stats ?? []).forEach((s, i) => {
    if (!s || typeof s.num !== 'string' || typeof s.lbl !== 'string') fail(`meta.stats[${i}] 需要 num/lbl 字符串字段`);
  });
  if (!Array.isArray(M.welcomeItems) || M.welcomeItems.length < 2) fail('meta.welcomeItems 至少 2 条引导');
  M.welcomeItems.forEach((w, i) => {
    if (!w || typeof w.html !== 'string' || !w.html.trim()) fail(`meta.welcomeItems[${i}] 缺 html`);
  });

  const tabs = D.tabs || KNOWN_TABS.filter(t => typeof D[t] === 'string' && D[t].trim());
  if (!tabs.length) fail('至少需要一张图（over/seq/flow 之一）');
  tabs.forEach(t => {
    if (!KNOWN_TABS.includes(t)) fail(`未知页签 ${t}（可用：${KNOWN_TABS.join('/')}）`);
    if (typeof D[t] !== 'string' || !D[t].trim()) fail(`页签 ${t} 缺少对应图源`);
    if (D[t].includes('`')) fail(`${t} 图源含反引号——mermaid 不需要它，请删除后再生成`);
    if (D[t].includes('${')) fail(`${t} 图源含 \${ 模板占位符，会被引擎误执行，请改为实际文本`);
    if (/<\/script/i.test(D[t])) fail(`${t} 图源含 </script>，无法安全内联`);
  });

  ['tree', 'docs', 'tour'].forEach(k => {
    if (!Array.isArray(D[k]) || !D[k].length) fail(`${k} 必须是非空数组`);
  });
  const docIds = new Set();
  D.docs.forEach((d, i) => {
    if (!d || typeof d.id !== 'string' || !d.id.trim()) fail(`docs[${i}] 缺 id`);
    if (docIds.has(d.id)) fail(`docs[${i}] id 重复：${d.id}`);
    docIds.add(d.id);
    if (d.b !== undefined && !DOC_BADGES.includes(d.b)) fail(`docs[${d.id}] 的 b「${d.b}」不在 ${DOC_BADGES.join('/')} 中`);
    if (d.f !== undefined && typeof d.f !== 'string') fail(`docs[${d.id}] 的 f 必须是字符串`);
    ['t', 'body'].forEach(k => { if (typeof d[k] !== 'string' || !d[k].trim()) fail(`docs[${d.id}] 缺 ${k}`); });
  });
  (function walkTree(list, where) {
    list.forEach((n, i) => {
      const at = `${where}[${i}]`;
      if (!n || typeof n.n !== 'string' || !n.n.trim()) fail(`${at} 缺名称 n`);
      if (!TREE_TYPES.includes(n.t)) fail(`${at}「${n.n}」的 t「${n.t}」不在 ${TREE_TYPES.join('/')} 中`);
      if (n.b && !TREE_BADGES.includes(n.b)) fail(`${at}「${n.n}」的 b「${n.b}」不在 ${TREE_BADGES.join('/')} 中`);
      if (n.doc && !docIds.has(n.doc)) fail(`${at}「${n.n}」引用了不存在的 doc id：${n.doc}`);
      if (n.children) walkTree(n.children, at + '.children');
    });
  })(D.tree, 'tree');
  D.tour.forEach((s, i) => {
    if (!KNOWN_TABS.includes(s.tab)) fail(`tour[${i}] 的 tab「${s.tab}」不是 ${KNOWN_TABS.join('/')} 之一`);
    if (s.tab && !tabs.includes(s.tab)) fail(`tour[${i}] 的 tab「${s.tab}」不在保留页签 [${tabs.join(', ')}] 中`);
    if (typeof s.sl !== 'string' || typeof s.title !== 'string' || typeof s.text !== 'string')
      fail(`tour[${i}] 缺 sl/title/text`);
  });
  validateScenarios(D, tabs);
  return tabs;
}

function pruneTabs(html, tabs) {
  for (const name of KNOWN_TABS) {
    if (tabs.includes(name)) continue;
    const tabRe = new RegExp(`<div class="tab[^"]*" data-tab="${name}">.*?</div>\\s*\\n?`);
    if (!tabRe.test(html)) fail(`模板中找不到页签 ${name}，模板版本可能不匹配`);
    html = html.replace(tabRe, '');
    const wrapRe = new RegExp(`<div class="diagram-wrap[^"]*" id="wrap-${name}">[\\s\\S]*?</details>\\s*</div>\\s*\\n?`);
    if (!wrapRe.test(html)) fail(`模板中找不到 wrap-${name} 块`);
    html = html.replace(wrapRe, '');
  }
  if (!html.includes('class="tab on"')) {
    html = html.replace('class="tab" data-tab=', 'class="tab on" data-tab=')
               .replace('class="diagram-wrap" id="wrap-', 'class="diagram-wrap on" id="wrap-');
  }
  return html;
}

function buildDataRegion(D, tabs) {
  const lines = [];
  lines.push('/* ════════ MAP-DATA-START ════════ */');
  lines.push('/* 由 scripts/build-map.mjs 生成，数据规范见 references/data-spec.md */');
  lines.push('');
  lines.push(`/* MAP_META：全部元信息。slug 派生 localStorage 欢迎层 key，每张图必须唯一 */`);
  lines.push(`const MAP_META = ${jsLiteral(D.meta)};`);
  lines.push('');
  lines.push('/* ══════════════ Mermaid 图源 ══════════════ */');
  for (const t of tabs) {
    lines.push(`const ${t.toUpperCase()}_SRC = \`\n${D[t].trim()}\`;`);
  }
  lines.push('');
  lines.push(`/* TREE：左侧工程树 */`);
  lines.push(`const TREE = ${jsLiteral(D.tree)};`);
  lines.push('');
  lines.push(`/* DOCS：右侧说明卡 */`);
  lines.push(`const DOCS = ${jsLiteral(D.docs)};`);
  lines.push('');
  lines.push(`/* TOUR：导览站点 */`);
  lines.push(`const TOUR = ${jsLiteral(D.tour)};`);
  lines.push('');
  return lines.join('\n');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readSnapshot(file) {
  const saved = readJson(file);
  if (saved.format !== 'coding-map-v1' || !saved.root) fail('请使用构建器生成的 .snapshot.json');
  return collectMaps(saved.root, null, true);
}

function renderPage(template, data, tabs) {
  const html = pruneTabs(template, tabs);
  const start = html.indexOf('/* ════════ MAP-DATA-START');
  const end = html.indexOf('/* ════════ MAP-DATA-END ════════ */');
  if (start < 0 || end <= start) fail('模板缺少 MAP-DATA 标记');
  const engine = html.slice(end).replace('/* SCENARIO-ENGINE */', () =>
    data.scenarios?.length ? fs.readFileSync(SCENARIOS, 'utf8') : '');
  return html.slice(0, start) + buildDataRegion(data, tabs) + engine;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('node build-map.mjs --data <map.json> --out <目录> [--repo <源码根目录>] [--snapshot] [--before <旧.snapshot.json>] [--slug <文件名>] [--force]\n' +
      'node build-map.mjs --check <地图.snapshot.json> --repo <当前源码根目录> [--data <修正源码位置的补丁.json>]\n' +
      'node build-map.mjs --update <地图.snapshot.json> --data <复核补丁.json> --repo <源码根目录> --out <新目录>');
    return;
  }
  const repo = o.repo && path.resolve(o.repo);
  if (o.check) {
    if (!repo || o.before || o.update) fail('--check 需要 --repo，不能同时使用 --before 或 --update');
    const result = staleCards(readSnapshot(o.check), repo, o.data ? readJson(o.data) : undefined);
    console.log(JSON.stringify(result, null, 2));
    if (result.stale) process.exitCode = 2;
    return;
  }
  if (!o.data || !o.out) fail('Required: --data 和 --out');
  const out = path.resolve(o.out);
  if (o.update && (!repo || o.before)) fail('--update 需要 --repo，不能同时使用 --before');
  const prior = o.update || o.before;
  const old = prior && readSnapshot(prior);
  const input = readJson(o.data);
  const maps = o.update ? updateMaps(old, input, repo) : collectMaps(input, repo);
  const root = maps.values().next().value.data;
  const requested = o.slug || root.meta.slug;
  // --slug 只覆盖文件名。子页和版本链接直接引用该名称，不能让 URL 解析改变目标。
  if (requested.trim() !== requested || /^\.+$/.test(requested) || /[\\/:*?"<>|#%\p{Cc}\p{Zl}\p{Zp}]/u.test(requested))
    fail('--slug 需要可直接用于本地链接的文件名，不能包含路径、控制字符、首尾空白或 #、?、% 等符号');
  // 大小写不敏感的卷覆盖同名文件后会保留旧拼写。链接、清单和命令输出要与磁盘一致。
  function outputName(name) {
    const file = path.join(out, name);
    if (o.force && fs.lstatSync(file, {throwIfNoEntry: false})?.isFile())
      return path.basename(fs.realpathSync.native(file));
    return name;
  }
  const slug = outputName(requested + '.html').slice(0, -5);
  if (old && old.values().next().value.data.meta.slug !== root.meta.slug)
    fail('两个版本的根地图 meta.slug 必须相同');
  const template = fs.readFileSync(TEMPLATE, 'utf8');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-map-build-'));
  const pages = [];
  try {
    function generate(edition, other, before) {
      const filename = (id, previous = before) => outputName(slug + (previous ? '.before' : '') +
        (id === root.meta.slug ? '' : '.map-' + id) + '.html');
      // 最后生成当前根页，写入其余产物的清单。对外仍按根页、子页、改前页排序。
      for (const [key, {data, parents}] of [...edition].reverse()) {
        const tabs = validateContract(data);
        const peer = other?.get(key)?.data;
        const guide = {
          parents: parents.map(p => ({...p, href: filename(p.slug)})),
          scenarios: data.scenarios,
        };
        if (data === root) guide.files = artifactManifest(stage);
        if (other) {
          guide.edition = before ? '改前' : '改后';
          guide.changes = Object.fromEntries(compareCards(data, peer, before));
          guide.peer = peer && filename(peer.meta.slug, !before);
        }
        const docs = data.docs.map(({child, ...doc}) => child ?
          {...doc, child: {title: child.meta.h1, href: filename(child.meta.slug)}} : doc);
        const page = {...data, docs, meta: {...data.meta, guide}};
        const name = filename(data.meta.slug);
        const file = path.join(stage, name);
        fs.writeFileSync(file, renderPage(template, page, tabs), {flag: 'wx'});
        const check = spawnSync(process.execPath, [VALIDATOR, file], {encoding: 'utf8'});
        const validatorOutput = (check.stdout + check.stderr).trim();
        if (check.status !== 0) fail(name + ' 校验失败\n' + validatorOutput);
        pages.push({name, tabs, treeNodes: data.tree.length, docs: docs.length,
          tour: data.tour.length, validatorOutput});
      }
    }
    const snapshot = (o.snapshot || repo || old) ? outputName(slug + '.snapshot.json') : null;
    if (snapshot) fs.writeFileSync(path.join(stage, snapshot),
      JSON.stringify({format: 'coding-map-v1', root}, null, 2) + '\n');
    if (old) generate(old, maps, true);
    generate(maps, old, false);
    pages.reverse();
    publishMap(stage, out, MERMAID_VENDOR, !!o.force, slug);
    console.log(JSON.stringify({...pages[0], output: path.join(out, pages[0].name), slug,
      vendor: true, validated: true, snapshot: snapshot && path.join(out, snapshot),
      pages: pages.map(p => p.name), warnings: pages.flatMap(p => p.validatorOutput.split('\n')
        .filter(line => line.includes('[警告]')).map(line => p.name + ': ' + line))}, null, 2));
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}

try { main(); } catch (e) { console.error('✗ ' + (e.stack || e)); process.exit(1); }
