// node tests/ui-regression.mjs [Chrome可执行文件]，使用临时源码目录和独立浏览器配置。
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {renderMap} from '../scripts/render-map.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'map-ui-'));
try {
  const read = file => JSON.parse(fs.readFileSync(path.join(root, 'assets', file), 'utf8'));
  const map = read('guide-example.json');
  map.tabs.push('seq');
  map.seq = read('example-map.json').seq;
  map.tree = [{t: 'pkg', n: 'library', children: map.tree}];
  map.docs[0].source = {path: 'long.js', start: 11, end: 131, highlight: [12]};
  fs.mkdirSync(path.join(temp, 'assets'));
  fs.copyFileSync(path.join(root, 'assets/guide-example.js'), path.join(temp, 'assets/guide-example.js'));
  const lines = Array.from({length: 131}, (_, i) => 'call_' + (i + 1) + '();');
  fs.writeFileSync(path.join(temp, 'long.js'), lines.join('\n'));
  const file = path.join(temp, 'map.json');
  fs.writeFileSync(file, JSON.stringify(map));
  const build = (name, data, ...args) => JSON.parse(execFileSync(process.execPath,
    [path.join(root, 'scripts/build-map.mjs'), '--data', data, '--out', path.join(temp, name), ...args]));
  const {output} = build('map', file, '--repo', temp);
  await renderMap({html: output, chrome: process.argv[2]}, checkPage);

  const sample = path.join(root, 'assets/example-map.json');
  const {snapshot} = build('before', sample, '--snapshot');
  const current = build('current', sample, '--before', snapshot);
  await renderMap({html: current.output, chrome: process.argv[2]}, checkNavigation);
} finally {
  fs.rmSync(temp, {recursive: true, force: true});
}

async function checkPage() {
  const one = selector => document.querySelector(selector);
  const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const search = text => {
    one('#treeSearch').value = text;
    one('#treeSearch').dispatchEvent(new Event('input'));
    return [...document.querySelectorAll('#matches button')];
  };
  const checks = {};
  for (const [word, selector] of [['UriResolver', 'g[data-et="participant"]'], ['SSE data: 分片', 'text.loopText'],
    ['serializeRequest()', 'text.messageText'], ['装配阶段', 'text.noteText']]) {
    const results = search(word);
    results[0]?.click();
    await tick();
    const hit = one('#wrap-seq.on ' + selector + '.search-focus');
    checks['seq-' + word] = results.length === 1 && hit?.textContent.includes(word) && hit.getBoundingClientRect().width > 0;
  }

  const snippet = one('#doc-reserve .source-snippet');
  snippet.open = false;
  await tick();
  checks['source-line-boundary'] = !search('102();103call_103').length && !search('103call_103').length;
  for (const n of [103, 54]) {
    const results = search('CALL_' + n + '()');
    results[0]?.click();
    await tick();
    const hits = snippet.querySelectorAll('.line.search-hit');
    const line = hits[0];
    const pre = snippet.querySelector('pre').getBoundingClientRect();
    const rect = line?.getBoundingClientRect();
    checks['source-line-' + n] = results.length === 1 && snippet.open && !!snippet.closest('.doc.active') &&
      hits.length === 1 && line.querySelector('.num').textContent === String(n) &&
      rect.height > 0 && rect.top >= pre.top && rect.bottom <= pre.bottom &&
      getComputedStyle(line).backgroundColor !== getComputedStyle(snippet.querySelector('.line')).backgroundColor;
  }
  snippet.querySelector('summary').click();
  await tick();
  snippet.querySelector('summary').click();
  await tick();
  const preset = snippet.querySelector('.line.focus');
  checks['source-reopen'] = !snippet.querySelector('.search-hit') && preset?.querySelector('.num').textContent === '12' &&
    preset.getBoundingClientRect().top >= snippet.querySelector('pre').getBoundingClientRect().top;

  const picker = one('#scenarioSelect');
  picker.selectedIndex = 1;
  picker.dispatchEvent(new Event('change'));
  one('#scenarioNext').click();
  const current = one('.diagram-wrap.on .scenario-current');
  const progress = one('#scenarioProgress').textContent;
  one('#btnCollapseAll').click();
  await tick();
  checks['scenario-collapse'] = !!one('.tbranch.closed') && !!one('#doc-collect.active') &&
    !!current && one('.diagram-wrap.on .scenario-current') === current &&
    progress.startsWith('2 /') && one('#scenarioProgress').textContent === progress;
  return checks;
}

async function checkNavigation() {
  const checks = {};
  const one = selector => document.querySelector(selector);
  const row = name => [...document.querySelectorAll('.tnode')].find(r => r.querySelector('.name').textContent === name);
  const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const input = one('#treeSearch');
  const search = value => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  one('#clearBtn').click();
  one('.dchip[data-f="测试"]').click();
  const cli = row('LlmCliProbe');
  cli.dispatchEvent(new MouseEvent('mouseenter'));
  one('#treePanel').dispatchEvent(new MouseEvent('mouseleave'));
  checks['hover-keeps-filter'] = one('.dchip.on').dataset.f === '测试' && !one('#doc-cli').offsetWidth;
  cli.click();
  checks['click-reveals-card'] = one('.dchip.on').dataset.f === 'all' && one('#doc-cli.active')?.offsetWidth > 0;

  search('domain · 纯领域');
  one('#matches button')?.click();
  await tick();
  checks['cluster-title'] = !!one('#wrap-over.on .cluster-label.search-focus')?.textContent.includes('domain · 纯领域');
  search('');
  const test = row('DeepSeekAdapterMinimalTest');
  test.click();
  let copied;
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async text => { copied = text; }}});
  try { await one('#copyLink').onclick(); } finally { delete navigator.clipboard; }
  const swap = one('#edition .swap');
  swap.addEventListener('click', e => e.preventDefault(), {once: true});
  swap.click();
  checks['swap-uses-stable-ids'] = swap.hash === '#tab=over&doc=tests';
  row('InMemoryLlmRuntimePortTest').click();
  search(copied);
  input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}));
  await tick();
  checks['shared-card-row'] = test.classList.contains('active') && !!one('#doc-tests.active') &&
    !!one('#wrap-over.on .hl')?.textContent.includes('DeepSeekAdapter');

  // 新页面里流程图还没有适配过，原图坐标与适配后相差一倍以上。旧位置只带页签与卡片。
  const frame = document.createElement('iframe');
  frame.width = 1380;
  frame.height = 768;
  frame.style.position = 'absolute';
  frame.src = location.pathname + '#tab=flow&doc=dostream';
  const ready = new Promise(resolve => { frame.onload = resolve; });
  document.body.append(frame);
  await ready;
  const doc = frame.contentDocument;
  const wrap = doc.querySelector('#wrap-flow');
  let last = 0, stable = 0;
  for (let i = 0; i < 150 && stable < 4; i++) {
    await tick();
    stable = wrap.scrollTop && wrap.scrollTop === last ? stable + 1 : 0;
    last = wrap.scrollTop;
  }
  const view = wrap.getBoundingClientRect();
  const target = wrap.querySelector('.hl')?.getBoundingClientRect();
  checks['fresh-link-after-fit'] = !!doc.querySelector('#doc-dostream.active') && stable >= 4 &&
    target?.height > 0 && target.top >= view.top && target.bottom <= view.bottom;
  frame.remove();
  return checks;
}
