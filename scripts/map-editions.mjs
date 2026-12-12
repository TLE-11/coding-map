import {isDeepStrictEqual} from 'node:util';
import {checkSources, resolveSources, validateSnapshotSource} from './source-map.mjs';

// One JSON source of truth. A rendered parent contains a link, never a copy of a child page.
export function collectMaps(root, repo, snapshot = false) {
  const maps = new Map();
  const visit = (input, parents, inheritedRef) => {
    const {slug, h1, ref = inheritedRef} = input.meta ?? {};
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(slug) || !Array.isArray(input.docs))
      throw new Error('每张地图需要合法 meta.slug 和 docs');
    if (maps.has(slug.toLowerCase())) throw new Error('地图 slug 重复：' + slug);
    const page = {parents};
    maps.set(slug.toLowerCase(), page);
    const ids = new Set(input.docs.map(d => d.id));
    const docs = input.docs.map(d => {
      if (d.dependsOn !== undefined && (!Array.isArray(d.dependsOn) ||
          d.dependsOn.some(id => id === d.id || !ids.has(id))))
        throw new Error(slug + '/' + d.id + ' 的 dependsOn 必须引用同页其他说明卡');
      if (snapshot && d.source) validateSnapshotSource(d.source);
      if (!Object.hasOwn(d, 'child')) return d;
      const child = visit(d.child, [...parents, {slug, title: h1, doc: d.id}], ref);
      return {...d, child};
    });
    // 继承值只用于读取。快照保留作者显式指定的 ref，复用时子图仍能跟随父图。
    const data = {...input, docs};
    page.data = snapshot ? data : resolveSources(data, repo, ref);
    return page.data;
  };
  visit(root, []);
  return maps;
}

// Downstream changes flag callers for review. Cycles and multiple paths visit each card once.
function propagate(data, changes) {
  const callers = new Map();
  for (const doc of data.docs) {
    for (const id of doc.dependsOn ?? []) {
      if (!callers.has(id)) callers.set(id, []);
      callers.get(id).push(doc.id);
    }
  }
  for (const [id] of changes) {
    for (const caller of callers.get(id) ?? []) {
      if (!changes.has(caller)) changes.set(caller, '依赖变动 · ' + id);
    }
  }
  return changes;
}

export function staleCards(maps, repo, draft = {}) {
  const results = new Map();
  const review = new Map();
  for (const {data} of [...maps.values()].reverse()) {
    const {slug} = data.meta;
    const direct = checkSources(data, repo);
    const changes = new Map(direct.map(({id, reason}) => [id, reason]));
    for (const d of data.docs) {
      if (d.child && results.has(d.child.meta.slug) && !changes.has(d.id))
        changes.set(d.id, '子图有变动');
    }
    if (!changes.size) continue;
    results.set(slug, Object.fromEntries(propagate(data, changes)));
    const docs = Object.fromEntries([...changes.keys()].map(id => [id, {}]));
    for (const {id, hash} of direct) docs[id].expectedHash = hash ?? null;
    // 移动后的区间由作者指定。只从草稿取 source，避免沿用未经重新复核的说明。
    const moved = [];
    for (const id of changes.keys()) {
      const source = draft[slug]?.docs?.[id]?.source;
      if (source !== undefined) moved.push({id, source});
    }
    if (moved.length) {
      const resolved = resolveSources({meta: {}, docs: moved}, repo);
      for (const {id, source} of resolved.docs)
        docs[id] = {source: draft[slug].docs[id].source, expectedHash: source.hash};
    }
    review.set(slug, {docs});
  }
  const affected = Object.fromEntries(results);
  return results.size ? {stale: true, affected, review: Object.fromEntries(review)} : {stale: false, affected};
}

// 对照最终写进页面和快照的内容，防止预检到构建之间的再次改动被误认为已复核。
export function updateMaps(previous, patch, repo) {
  const {affected, review: template} = staleCards(previous, repo);
  const expected = new Map();
  function keys(value, allowed, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(name + ' 必须是对象');
    for (const k of Object.keys(value)) {
      if (!allowed.includes(k)) throw new Error(name + ' 不能修改 ' + k);
    }
  }
  keys(patch, Object.keys(affected), '增量更新');
  if (!Object.keys(affected).length) throw new Error('没有需要复核的源码变更');
  function apply(page) {
    const {slug} = page.meta;
    const review = Object.hasOwn(affected, slug) ? Object.keys(affected[slug]) : [];
    const edits = Object.hasOwn(patch, slug) ? patch[slug] : {};
    keys(edits, ['docs','tour','scenarios','over','flow','seq','meta'], slug);
    keys(edits.meta ?? {}, ['subtitle','docSummary','stats','welcomeSub','welcomeItems'], slug + '.meta');
    keys(edits.docs ?? {}, review, slug + '.docs');
    for (const id of review) {
      if (!Object.hasOwn(edits.docs ?? {}, id)) throw new Error('缺少复核结果 ' + slug + '/' + id);
      keys(edits.docs[id], ['t','body','source','f','b','dependsOn','expectedHash'], slug + '/' + id);
    }
    const hashes = new Map();
    expected.set(slug, hashes);
    const docs = page.docs.map(doc => {
      const reviewed = review.includes(doc.id);
      const {expectedHash, ...change} = reviewed ? edits.docs[doc.id] : {};
      const needsHash = reviewed && (change.source !== undefined ||
        Object.hasOwn(template[slug].docs[doc.id], 'expectedHash'));
      if (needsHash && typeof expectedHash !== 'string')
        throw new Error(slug + '/' + doc.id + ' 缺少 expectedHash，请重新运行 --check 核对源码');
      hashes.set(doc.id, expectedHash ?? doc.source?.hash);
      const next = {...doc, ...change};
      if (doc.child) next.child = apply(doc.child);
      return next;
    });
    // --check and --update both target the current working tree, even for a pinned baseline.
    const {ref, revision, ...meta} = page.meta;
    return {...page, ...edits, docs, meta: {...meta, ...edits.meta}};
  }
  const maps = collectMaps(apply(previous.values().next().value.data), repo);
  for (const {data} of maps.values()) {
    const {slug} = data.meta;
    for (const doc of data.docs) {
      if (doc.source?.hash !== expected.get(slug).get(doc.id))
        throw new Error(slug + '/' + doc.id + ' 源码与复核内容不一致，请重新运行 --check 核对源码');
    }
  }
  return maps;
}

// Compare stable IDs. Git revision and the order of cards alone don't change their meaning.
export function compareCards(data, other, before) {
  const peers = new Map(other?.docs.map(d => [d.id, d]));
  const changes = new Map();
  for (const d of data.docs) {
    const peer = peers.get(d.id);
    if (!peer) changes.set(d.id, before ? '已删除' : '新增');
    else if (d.source?.hash !== peer.source?.hash) changes.set(d.id, '源码变动');
    else if (!isDeepStrictEqual({...d, child: undefined}, {...peer, child: undefined}))
      changes.set(d.id, '说明或引用变动');
    else if (d.child?.meta.slug !== peer.child?.meta.slug ||
        d.child?.meta.h1 !== peer.child?.meta.h1 ||
        (d.child && (d.child.docs.length !== peer.child.docs.length ||
          compareCards(d.child, peer.child, before).size)))
      changes.set(d.id, '子图有变动');
  }
  return propagate(data, changes);
}
