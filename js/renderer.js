const Renderer = (() => {
  const FONT_UI = Utils.FONT_UI;
  const FONT_MONO = Utils.FONT_MONO;

  let canvas, ctx, W = 0, H = 0, dpr = 1;
  let rafId = null;
  let T = Theme.colors;

  const ui = {
    hoverNode: null,
    hoverEdge: null,
    hoverPort: null,
    box: null,
    connectPreview: null,
    guides: []
  };

  function init(el) {
    canvas = el;
    ctx = canvas.getContext('2d');
    T = Theme.colors;
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement);
    window.addEventListener('resize', resize);
    window.addEventListener('themechange', syncTheme);
  }

  function syncTheme() {
    T = Theme.colors;
    requestDraw();
  }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    const rect = canvas.parentElement.getBoundingClientRect();
    W = Math.max(1, Math.floor(rect.width));
    H = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    requestDraw();
  }

  function requestDraw() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      draw();
    });
  }

  function worldToScreen(x, y) {
    const v = Store.state.view;
    return { x: x * v.zoom + v.x, y: y * v.zoom + v.y };
  }
  function screenToWorld(x, y) {
    const v = Store.state.view;
    return { x: (x - v.x) / v.zoom, y: (y - v.y) / v.zoom };
  }

  // ---------- 端口 ----------
  function getPortPos(node, side) {
    switch (side) {
      case 'top': return { x: node.x + node.w / 2, y: node.y, nx: 0, ny: -1 };
      case 'bottom': return { x: node.x + node.w / 2, y: node.y + node.h, nx: 0, ny: 1 };
      case 'left': return { x: node.x, y: node.y + node.h / 2, nx: -1, ny: 0 };
      case 'right': return { x: node.x + node.w, y: node.y + node.h / 2, nx: 1, ny: 0 };
      default: return { x: node.x + node.w / 2, y: node.y + node.h / 2, nx: 0, ny: 0 };
    }
  }

  function autoSide(a, b) {
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
    const bx = b.x + b.w / 2, by = b.y + b.h / 2;
    const dx = bx - ax, dy = by - ay;
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
    return dy >= 0 ? 'bottom' : 'top';
  }

  function resolveSides(edge, fromNode, toNode) {
    let fs = edge.from.port, ts = edge.to.port;
    if (!fs || fs === 'auto') fs = autoSide(fromNode, toNode);
    if (!ts || ts === 'auto') ts = autoSide(toNode, fromNode);
    return [fs, ts];
  }

  function orthoPath(p0, p1) {
    const k = 34;
    const a = { x: p0.x + p0.nx * k, y: p0.y + p0.ny * k };
    const b = { x: p1.x + p1.nx * k, y: p1.y + p1.ny * k };
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    let pts;
    if (Math.abs(p0.nx) > 0) {
      pts = [p0, a, { x: mx, y: a.y }, { x: mx, y: b.y }, b, p1];
    } else {
      pts = [p0, a, { x: a.x, y: my }, { x: b.x, y: my }, b, p1];
    }
    const out = [];
    for (const p of pts) {
      const last = out[out.length - 1];
      if (!last || Math.abs(last.x - p.x) > 0.5 || Math.abs(last.y - p.y) > 0.5) {
        out.push({ x: p.x, y: p.y });
      }
    }
    return out;
  }

  function getEdgeGeometry(edge) {
    const fromNode = Store.getNode(edge.from.node);
    const toNode = Store.getNode(edge.to.node);
    if (!fromNode || !toNode) return null;
    if (fromNode.id === toNode.id) return null;

    const sides = resolveSides(edge, fromNode, toNode);
    const p0 = getPortPos(fromNode, sides[0]);
    const p1 = getPortPos(toNode, sides[1]);
    const style = (edge.style && edge.style.line) || Store.state.settings.edgeStyle || 'bezier';

    if (style === 'ortho') {
      return {
        kind: 'poly',
        pts: orthoPath(p0, p1),
        p0, p1,
        fs: sides[0], ts: sides[1],
        fromNode, toNode
      };
    }
    const d = Utils.dist(p0.x, p0.y, p1.x, p1.y);
    const k = Utils.clamp(d * 0.45, 28, 160);
    return {
      kind: 'bezier',
      p0,
      c1: { x: p0.x + p0.nx * k, y: p0.y + p0.ny * k },
      c2: { x: p1.x + p1.nx * k, y: p1.y + p1.ny * k },
      p1,
      fs: sides[0], ts: sides[1],
      fromNode, toNode
    };
  }

  function sampleEdge(geo, n) {
    if (geo.kind === 'poly') return geo.pts;
    const pts = [];
    for (let i = 0; i <= n; i++) {
      pts.push(Utils.cubicAt(geo.p0, geo.c1, geo.c2, geo.p1, i / n));
    }
    return pts;
  }

  // ---------- 可见性 ----------
  // 折叠隐藏：第一跳只沿出边（保护上级不被隐藏），更深层按无向遍历，
  // 这样即使子节点连回父节点（反向边），也能正确收拢整棵子树。
  // 邻接表只建一次，并用索引遍历队列，避免旧的 shift() 与逐边扫描。
  function computeHidden() {
    const hidden = new Set();
    const out = new Map();
    const inn = new Map();
    const push = (map, key, val) => {
      let arr = map.get(key);
      if (!arr) { arr = []; map.set(key, arr); }
      arr.push(val);
    };
    for (const e of Store.state.edges) {
      if (e.from.node === e.to.node) continue;
      push(out, e.from.node, e.to.node);
      push(inn, e.to.node, e.from.node);
    }

    for (const n of Store.state.nodes) {
      if (!n.collapsed) continue;

      const seen = new Set([n.id]);
      // 上级节点先标记为已见但不隐藏，保证折叠不会把父级一起收走
      for (const id of inn.get(n.id) || []) seen.add(id);

      const queue = [{ id: n.id, depth: 0 }];
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi];
        const visit = (next) => {
          if (!next || seen.has(next)) return;
          seen.add(next);
          hidden.add(next);
          queue.push({ id: next, depth: cur.depth + 1 });
        };
        for (const next of out.get(cur.id) || []) visit(next);
        if (cur.depth > 0) {
          for (const next of inn.get(cur.id) || []) visit(next);
        }
      }
    }
    return hidden;
  }

  // 视图平移/缩放和拖动节点不会改变图结构，此时直接复用上次结果
  let hiddenCache = null;
  let hiddenCacheVersion = -1;
  function getHidden() {
    const v = Store.version();
    if (!hiddenCache || hiddenCacheVersion !== v) {
      hiddenCache = computeHidden();
      hiddenCacheVersion = v;
    }
    return hiddenCache;
  }

  // ---------- 绘制 ----------
  function drawGrid(view) {
    let step = Store.state.settings.grid * view.zoom;
    while (step < 14) step *= 2;
    const ox = ((view.x % step) + step) % step;
    const oy = ((view.y % step) + step) % step;
    ctx.fillStyle = T.grid;
    ctx.beginPath();
    for (let x = ox; x < W; x += step) {
      for (let y = oy; y < H; y += step) {
        ctx.rect(Math.round(x), Math.round(y), 1.6, 1.6);
      }
    }
    ctx.fill();
  }

  function draw() {
    if (!ctx) return;
    const view = Store.state.view;
    const selNodes = Store.state.selection.nodes;
    const selEdges = Store.state.selection.edges;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = T.canvasBg;
    ctx.fillRect(0, 0, W, H);

    drawGrid(view);

    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.zoom, view.zoom);

    const hidden = getHidden();

    for (const e of Store.state.edges) {
      if (hidden.has(e.from.node) || hidden.has(e.to.node)) continue;
      drawEdge(e, selEdges.has(e.id), ui.hoverEdge === e.id);
    }

    if (ui.connectPreview) drawConnectPreview(ui.connectPreview);

    const arr = Store.state.nodes.map((n, i) => ({ n, i }));
    arr.sort((a, b) => {
      const sa = selNodes.has(a.n.id) ? 1 : 0;
      const sb = selNodes.has(b.n.id) ? 1 : 0;
      if (sa !== sb) return sa - sb;
      return a.i - b.i;
    });

    for (const item of arr) {
      const n = item.n;
      if (hidden.has(n.id)) continue;
      drawNode(n, selNodes.has(n.id), ui.hoverNode === n.id);
    }

    if (ui.box) {
      ctx.save();
      ctx.fillStyle = T.accentSoft;
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 1 / view.zoom;
      ctx.setLineDash([5 / view.zoom, 4 / view.zoom]);
      Utils.roundRect(ctx, ui.box.x, ui.box.y, ui.box.w, ui.box.h, 4);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (ui.guides && ui.guides.length) {
      ctx.save();
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 1 / view.zoom;
      ctx.setLineDash([4 / view.zoom, 4 / view.zoom]);
      for (const g of ui.guides) {
        ctx.beginPath();
        if (g.vertical) {
          ctx.moveTo(g.pos, g.from);
          ctx.lineTo(g.pos, g.to);
        } else {
          ctx.moveTo(g.from, g.pos);
          ctx.lineTo(g.to, g.pos);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  const RADIUS = 10;

  function drawNode(n, selected, hovered) {
    if (n.type === 'comment') {
      drawCommentNode(n, selected, hovered);
      return;
    }

    const isTopic = n.type === 'topic';
    const fill = isTopic ? Utils.alpha(n.color, T.tintAlpha) : T.nodeFill;
    let border;
    if (selected) border = T.accent;
    else if (hovered) border = T.borderStrong;
    else border = isTopic ? Utils.alpha(n.color, T.tintAlpha > 0.15 ? 0.55 : 0.34) : T.border;

    ctx.save();
    ctx.shadowColor = selected ? T.shadowSel : T.shadow;
    ctx.shadowBlur = selected ? 16 : 8;
    ctx.shadowOffsetY = selected ? 3 : 1.5;
    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();

    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.strokeStyle = border;
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();

    // 左侧色条（类图用表头着色，不重复画条）
    if (n.type !== 'class') {
      ctx.save();
      Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
      ctx.clip();
      ctx.fillStyle = n.color;
      ctx.fillRect(n.x, n.y, isTopic ? 5 : 4, n.h);
      ctx.restore();
    }

    if (n.type === 'class') drawClassContent(n);
    else drawTopicContent(n, isTopic);

    if (n.type !== 'class' && Store.hasChildren(n.id)) drawFoldButton(n);

    if (selected || hovered) drawPorts(n);

    if (selected && n.type !== 'class') {
      const hx = n.x + n.w, hy = n.y + n.h;
      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fillStyle = T.accent;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = T.canvasBg;
      ctx.stroke();
    }
  }

  function drawFoldButton(n) {
    const cx = n.x + n.w, cy = n.y + n.h / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fillStyle = T.foldBg;
    ctx.fill();
    ctx.strokeStyle = n.collapsed ? T.accent : T.foldStroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = n.collapsed ? T.accent : T.textDim;
    ctx.font = '600 12px ' + FONT_UI;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(n.collapsed ? '+' : '−', cx, cy + 0.5);
  }

  function drawTopicContent(n, isTopic) {
    const lines = Store.topicLines(n);
    const lh = Store.TEXT_LINE_H;
    ctx.fillStyle = T.text;
    ctx.font = Store.topicFont(n);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const x = n.x + (isTopic ? 17 : 15);
    let y = n.y + n.h / 2 - (lines.length * lh) / 2 + lh / 2;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x, y);
      y += lh;
    }
  }

  function attrText(a) {
    const vis = a.vis || '+';
    const name = a.name || 'field';
    return vis + ' ' + name + (a.type ? ': ' + a.type : '');
  }
  function methodText(m) {
    const vis = m.vis || '+';
    const name = m.name || 'method';
    return vis + ' ' + name + '(' + (m.params || '') + ')' + (m.ret ? ': ' + m.ret : '');
  }

  function drawClassContent(n) {
    const data = n.data || {};
    const headerH = Store.classHeaderH(n);
    const PAD = Store.CLASS_ROW_PAD;
    const ROW = Store.CLASS_ROW_H;

    // 标题栏
    ctx.save();
    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.clip();
    ctx.fillStyle = Utils.alpha(n.color, T.tintAlpha + 0.05);
    ctx.fillRect(n.x, n.y, n.w, headerH);
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(n.x, n.y + headerH);
    ctx.lineTo(n.x + n.w, n.y + headerH);
    ctx.strokeStyle = T.classDivider;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (data.stereotype) {
      ctx.font = '500 10.5px ' + FONT_UI;
      ctx.fillStyle = T.textDim;
      ctx.fillText('«' + data.stereotype + '»', n.x + n.w / 2, n.y + 15);
      ctx.font = '600 13.5px ' + FONT_UI;
      ctx.fillStyle = T.text;
      ctx.fillText(Utils.ellipsize(ctx, n.title || 'ClassName', n.w - 24), n.x + n.w / 2, n.y + 31);
    } else {
      ctx.font = '600 13.5px ' + FONT_UI;
      ctx.fillStyle = T.text;
      ctx.fillText(Utils.ellipsize(ctx, n.title || 'ClassName', n.w - 24), n.x + n.w / 2, n.y + headerH / 2);
    }

    const attrs = data.attributes || [];
    const meths = data.methods || [];
    let cy = n.y + headerH;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '12px ' + FONT_MONO;
    ctx.fillStyle = T.classMono;

    if (attrs.length) {
      cy += PAD;
      for (const a of attrs) {
        ctx.fillText(Utils.ellipsize(ctx, attrText(a), n.w - 22), n.x + 11, cy + ROW / 2);
        cy += ROW;
      }
    }

    if (meths.length) {
      if (attrs.length) {
        ctx.beginPath();
        ctx.moveTo(n.x + 1, cy + PAD / 2);
        ctx.lineTo(n.x + n.w - 1, cy + PAD / 2);
        ctx.strokeStyle = T.classDivider;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      cy += PAD;
      for (const m of meths) {
        ctx.fillText(Utils.ellipsize(ctx, methodText(m), n.w - 22), n.x + 11, cy + ROW / 2);
        cy += ROW;
      }
    }

    if (!attrs.length && !meths.length) {
      ctx.fillStyle = T.classEmpty;
      ctx.font = 'italic 11px ' + FONT_UI;
      ctx.fillText('（空）', n.x + 11, cy + 16);
    }
  }

  function drawCommentNode(n, selected, hovered) {
    const border = selected ? T.accent : (hovered ? Utils.alpha('#f59e0b', 0.75) : T.commentBorder);

    ctx.save();
    ctx.shadowColor = selected ? T.shadowSel : T.shadow;
    ctx.shadowBlur = selected ? 16 : 8;
    ctx.shadowOffsetY = selected ? 3 : 1.5;
    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.fillStyle = T.commentBg;
    ctx.fill();
    ctx.restore();

    const headerH = Store.COMMENT_HEADER_H;

    ctx.save();
    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.clip();
    ctx.fillStyle = T.commentHeader;
    ctx.fillRect(n.x, n.y, n.w, headerH);
    ctx.restore();

    Utils.roundRect(ctx, n.x, n.y, n.w, n.h, RADIUS);
    ctx.strokeStyle = border;
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();

    ctx.fillStyle = T.commentTitle;
    ctx.font = '600 12px ' + FONT_UI;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(Utils.ellipsize(ctx, n.title || '注释', n.w - 22), n.x + 11, n.y + headerH / 2);

    const pad = Store.COMMENT_PAD;
    const lh = Store.COMMENT_LINE_H;
    const lines = Store.commentLines(n);

    if (!lines.length) {
      ctx.fillStyle = Utils.alpha(T.commentText, 0.5);
      ctx.font = 'italic 12px ' + FONT_UI;
      ctx.fillText('双击输入正文', n.x + pad, n.y + headerH + pad + lh / 2);
      return;
    }

    ctx.fillStyle = T.commentText;
    ctx.font = Utils.FONT_COMMENT;
    let y = n.y + headerH + pad + lh / 2;
    for (const line of lines) {
      ctx.fillText(line, n.x + pad, y);
      y += lh;
    }
  }

  function drawPorts(n) {
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const p = getPortPos(n, side);
      const on = ui.hoverPort &&
        ui.hoverPort.nodeId === n.id &&
        ui.hoverPort.side === side;
      ctx.beginPath();
      ctx.arc(p.x, p.y, on ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = on ? T.accent : T.portFill;
      ctx.fill();
      ctx.strokeStyle = on ? T.accent : T.portStroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function getDash(kind) {
    if (kind === 'realization' || kind === 'dependency') return [6, 5];
    return null;
  }

  function drawEdge(e, selected, hovered) {
    const g = getEdgeGeometry(e);
    if (!g) return;

    const color = selected ? T.accent : (hovered ? T.edgeHover : T.edge);
    const lw = selected ? 2.4 : (hovered ? 2 : 1.7);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const dash = getDash(e.kind);
    if (dash) ctx.setLineDash(dash);

    ctx.beginPath();
    if (g.kind === 'bezier') {
      ctx.moveTo(g.p0.x, g.p0.y);
      ctx.bezierCurveTo(g.c1.x, g.c1.y, g.c2.x, g.c2.y, g.p1.x, g.p1.y);
    } else {
      g.pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    }
    ctx.stroke();
    ctx.setLineDash([]);

    drawEdgeEnds(e, g, color);

    if (e.label) {
      const mid = g.kind === 'bezier'
        ? Utils.cubicAt(g.p0, g.c1, g.c2, g.p1, 0.5)
        : g.pts[Math.floor(g.pts.length / 2)];
      ctx.font = '11px ' + FONT_UI;
      const tw = ctx.measureText(e.label).width;
      Utils.roundRect(ctx, mid.x - tw / 2 - 7, mid.y - 10, tw + 14, 20, 6);
      ctx.fillStyle = T.labelBg;
      ctx.fill();
      ctx.strokeStyle = selected ? T.accent : T.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = selected ? T.accent : T.textDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(e.label, mid.x, mid.y + 0.5);
    }

    ctx.restore();
  }

  function drawTriangle(pt, ang, size, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x - size * Math.cos(ang - 0.42), pt.y - size * Math.sin(ang - 0.42));
    ctx.lineTo(pt.x - size * Math.cos(ang + 0.42), pt.y - size * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  function drawArrowHead(pt, ang, size, color) {
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x - size * Math.cos(ang - 0.4), pt.y - size * Math.sin(ang - 0.4));
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x - size * Math.cos(ang + 0.4), pt.y - size * Math.sin(ang + 0.4));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  function drawDiamond(pt, ang, size, fill, stroke) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const p1 = { x: pt.x - size * 0.6 * c, y: pt.y - size * 0.6 * s };
    const p2 = { x: pt.x - size * 0.6 * c - size * 0.5 * s, y: pt.y - size * 0.6 * s + size * 0.5 * c };
    const p3 = { x: pt.x - size * 1.2 * c, y: pt.y - size * 1.2 * s };
    const p4 = { x: pt.x - size * 0.6 * c + size * 0.5 * s, y: pt.y - size * 0.6 * s - size * 0.5 * c };
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p4.x, p4.y);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  function drawEdgeEnds(e, g, color) {
    const kind = e.kind || 'association';
    const size = 11;

    const endPt = g.p1;
    const prevPt = g.kind === 'bezier' ? g.c2 : g.pts[g.pts.length - 2];
    const ang = Math.atan2(endPt.y - prevPt.y, endPt.x - prevPt.x);

    if (kind === 'inherit' || kind === 'realization') {
      drawTriangle(endPt, ang, size, T.hollow, color);
    } else if (kind === 'association' || kind === 'dependency') {
      drawArrowHead(endPt, ang, size, color);
    }

    if (kind === 'aggregation' || kind === 'composition') {
      const startPt = g.p0;
      const nextPt = g.kind === 'bezier' ? g.c1 : g.pts[1];
      const sang = Math.atan2(startPt.y - nextPt.y, startPt.x - nextPt.x);
      drawDiamond(
        startPt, sang, size,
        kind === 'composition' ? color : T.hollow,
        color
      );
    }
  }

  function drawConnectPreview(preview) {
    const from = preview.fromPoint;
    const to = preview.current;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const nx = preview.normal;
    const k = Utils.clamp(Math.sqrt(dx * dx + dy * dy) * 0.45, 24, 140);
    const c1 = { x: from.x + nx.x * k, y: from.y + nx.y * k };

    ctx.save();
    ctx.strokeStyle = T.accent;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.bezierCurveTo(c1.x, c1.y, to.x, to.y, to.x, to.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(to.x, to.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = T.accent;
    ctx.fill();
    ctx.restore();
  }

  // ---------- 状态设置 ----------
  function setHover(h) {
    ui.hoverNode = h.node || null;
    ui.hoverEdge = h.edge || null;
    ui.hoverPort = h.port || null;
    requestDraw();
  }
  function setBox(b) {
    ui.box = b;
    requestDraw();
  }
  function setConnectPreview(p) {
    ui.connectPreview = p;
    requestDraw();
  }
  function setGuides(g) {
    ui.guides = g || [];
    requestDraw();
  }

  return {
    init, resize, requestDraw, draw, syncTheme,
    worldToScreen, screenToWorld,
    getPortPos, getEdgeGeometry, sampleEdge, autoSide,
    isHidden: (id) => getHidden().has(id),
    setHover, setBox, setConnectPreview, setGuides
  };
})();
