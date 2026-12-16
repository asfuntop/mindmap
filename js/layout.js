const Layout = (() => {
  const V_GAP = 20;
  const H_GAP = 70;

  function tree(rootId) {
    const root = Store.getNode(rootId);
    if (!root) return false;

    const visited = new Set();

    function build(id) {
      if (visited.has(id)) return null;
      visited.add(id);
      const node = Store.getNode(id);
      if (!node) return null;
      const kids = Store.childEdges(id)
        .map(e => e.to.node)
        .filter(k => !visited.has(k))
        .map(build)
        .filter(Boolean);
      return { node, kids };
    }

    const rootTree = build(rootId);
    if (!rootTree) return false;

    function measure(t) {
      if (!t.kids.length) {
        t.subH = t.node.h;
      } else {
        t.kids.forEach(measure);
        t.subH = t.kids.reduce((s, k) => s + k.subH, 0) + V_GAP * (t.kids.length - 1);
        t.subH = Math.max(t.subH, t.node.h);
      }
    }
    measure(rootTree);

    const originX = root.x;
    const originY = root.y + root.h / 2 - rootTree.subH / 2;

    function place(t, x, top) {
      t.node.x = Math.round(x);
      t.node.y = Math.round(top + t.subH / 2 - t.node.h / 2);
      let cy = top;
      const childX = x + t.node.w + H_GAP;
      for (const k of t.kids) {
        place(k, childX, cy);
        cy += k.subH + V_GAP;
      }
    }
    place(rootTree, originX, originY);

    return true;
  }

  function fitView(padding) {
    const nodes = Store.state.nodes;
    if (!nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    const pad = padding == null ? 60 : padding;
    const cw = document.getElementById('canvasWrap').clientWidth;
    const ch = document.getElementById('canvasWrap').clientHeight;
    const bw = maxX - minX, bh = maxY - minY;
    const zoom = Utils.clamp(
      Math.min((cw - pad * 2) / Math.max(bw, 1), (ch - pad * 2) / Math.max(bh, 1)),
      0.1, 2
    );
    const v = Store.state.view;
    v.zoom = zoom;
    v.x = cw / 2 - (minX + bw / 2) * zoom;
    v.y = ch / 2 - (minY + bh / 2) * zoom;
    Store.emit('view');
  }

  function contains(container, node) {
    return node.x >= container.x &&
      node.y >= container.y &&
      node.x + node.w <= container.x + container.w &&
      node.y + node.h <= container.y + container.h;
  }

  return { tree, fitView, contains };
})();