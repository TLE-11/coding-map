// DOM 中的有向边和节点由 initScenarios 在 Mermaid 渲染后精确核对。
export function validateScenarios(data, tabs) {
  if (data.scenarios === undefined) return;
  if (!Array.isArray(data.scenarios)) throw new Error('scenarios 必须为数组');
  const ids = new Set();
  const docs = new Set(data.docs.map(d => d.id));
  const hasText = s => typeof s === 'string' && s.trim();
  for (const [i, s] of data.scenarios.entries()) {
    const at = 'scenarios[' + i + ']';
    if (!hasText(s?.id) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s.id))
      throw new Error(at + ' 的场景 id 缺失或格式无效');
    if (ids.has(s.id)) throw new Error(at + ' 的场景 id 重复：' + s.id);
    ids.add(s.id);
    if (!hasText(s.title)) throw new Error(at + ' 缺少场景标题 title');
    if (!['over', 'flow'].includes(s.tab) || !tabs.includes(s.tab))
      throw new Error(at + ' 的 tab 需要保留的 over 或 flow 页签');
    if (!Array.isArray(s.steps) || !s.steps.length) throw new Error(at + ' 至少需要一个步骤');
    for (const [j, step] of s.steps.entries()) {
      const where = at + '.steps[' + j + ']';
      if (!hasText(step?.node) || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(step.node))
        throw new Error(where + ' 的 Mermaid 节点 node 缺失或格式无效');
      if (!docs.has(step.doc)) throw new Error(where + ' 引用了不存在的说明卡 ' + step.doc);
      if (!hasText(step.text)) throw new Error(where + ' 缺少步骤说明 text');
      if (step.state !== undefined && typeof step.state !== 'string')
        throw new Error(where + ' 的数据变化 state 必须是字符串');
    }
  }
}
