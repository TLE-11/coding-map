/* 由构建器内联，在 Mermaid 渲染完成后加载。 */
function initScenarios(scenarios = []) {
  const el = id => document.getElementById(id);
  const picker = el('scenarioSelect'), bar = el('scenarioBar');
  const routes = new Map();
  let active = null;

  // 按随包 Mermaid 的真实节点 ID 和有向边 ID 匹配。路径有歧义时拒绝展示。
  function prepare({id, tab, steps}) {
    const box = el('box-' + tab);
    const nodes = new Map();
    for (const node of box.querySelectorAll('g.node')) {
      const key = node.id.match(/-flowchart-(.+)-\d+$/)?.[1];
      if (key) nodes.set(key, node);
    }
    const edges = [...box.querySelectorAll('path.flowchart-link')];
    const labels = [...box.querySelectorAll('g.edgeLabel g[data-id]')];
    const path = new Set();
    const stops = steps.map(({node, doc, text, state}, index) => {
      const where = '场景 ' + id + ' · ' + tab + ' 第 ' + (index + 1) + ' 步';
      const card = el('doc-' + doc);
      if (!card) throw new Error(where + ' 找不到说明卡 ' + doc);
      if (!nodes.has(node)) throw new Error(where + ' 找不到图节点 ' + node);
      path.add(nodes.get(node));
      if (index) {
        const previous = steps[index - 1].node;
        const pair = previous + '_' + node;
        // L_A_B_C_0 可能同时对应 A→B_C 和 A_B→C，不能靠子串猜测。
        if ([...pair].some((ch, i) => ch === '_' && i !== previous.length &&
            nodes.has(pair.slice(0, i)) && nodes.has(pair.slice(i + 1))))
          throw new Error(where + ' 连线 ID 有歧义，请调整节点名 ' + previous + ' → ' + node);
        const matches = edges.filter(e => e.dataset.id?.replace(/_\d+$/, '') === 'L_' + pair);
        if (matches.length !== 1)
          throw new Error(where + ' 需要唯一直接连线 ' + previous + ' → ' + node + '，找到 ' + matches.length + ' 条');
        if (!matches[0].getAttribute('marker-end')?.includes('pointEnd'))
          throw new Error(where + ' 需要有向箭头 ' + previous + ' → ' + node);
        path.add(matches[0]);
        const label = labels.find(g => g.dataset.id === matches[0].dataset.id);
        if (label) path.add(label.closest('g.edgeLabel'));
      }
      return {node: nodes.get(node), card, text, state};
    });
    return {box, tab, path, stops};
  }

  function clear() {
    if (!active) return false;
    const route = routes.get(active.id);
    route.box.classList.remove('scenario-active');
    route.path.forEach(item => item.classList.remove('scenario-path', 'scenario-current'));
    route.stops[active.step].card.classList.remove('active');
    picker.value = '';
    bar.hidden = true;
    active = null;
    return true;
  }

  function select(id, step = 0) {
    const route = routes.get(id);
    if (!route || !Number.isInteger(step) || !route.stops[step]) return false;
    const stop = route.stops[step];
    clear();
    endTour();
    setActive(null, false);
    selectTab(route.tab);
    if (stop.card.style.display === 'none') document.querySelector('.dchip[data-f="all"]')?.click();
    active = {id, step};
    picker.value = id;
    bar.hidden = false;
    el('scenarioProgress').textContent = (step + 1) + ' / ' + route.stops.length;
    el('scenarioText').textContent = stop.text;
    el('scenarioState').textContent = stop.state || '';
    el('scenarioState').hidden = !stop.state;
    el('scenarioPrev').disabled = step === 0;
    el('scenarioNext').disabled = step + 1 === route.stops.length;
    route.box.classList.add('scenario-active');
    route.path.forEach(item => item.classList.add('scenario-path'));
    stop.node.classList.add('scenario-current');
    stop.card.classList.add('active');
    requestAnimationFrame(() => {
      if (active?.id !== id || active.step !== step) return;
      stop.node.scrollIntoView({block: 'nearest', inline: 'nearest'});
      stop.card.scrollIntoView({block: 'nearest'});
    });
    return true;
  }

  const api = {select, clear, current: () => active};
  picker.hidden = true;
  if (!scenarios.length) return api;
  try {
    for (const scenario of scenarios) {
      routes.set(scenario.id, prepare(scenario));
      picker.add(new Option(scenario.title, scenario.id));
    }
  } catch (err) {
    routes.clear();
    window.__scenarioError = err.message;
    bar.textContent = err.message;
    bar.hidden = false;
    return api;
  }
  picker.hidden = false;
  bar.innerHTML = `
    <button id="scenarioPrev" type="button">上一步</button>
    <span id="scenarioProgress"></span>
    <div class="scenario-copy" aria-live="polite">
      <span id="scenarioText"></span> <span id="scenarioState"></span>
    </div>
    <button id="scenarioNext" type="button">下一步</button>
    <button id="scenarioExit" type="button">退出场景</button>`;
  function navigate(id, step) {
    if (id ? select(id, step) : clear()) onScenarioChange();
  }
  picker.onchange = () => navigate(picker.value, 0);
  el('scenarioPrev').onclick = () => navigate(active.id, active.step - 1);
  el('scenarioNext').onclick = () => navigate(active.id, active.step + 1);
  el('scenarioExit').onclick = () => navigate('');
  return api;
}
