const Interaction = (() => {
  let canvas, wrap;
  let mode = 'idle';
  let spaceDown = false;
  let drag = null;
  let lastScreen = { x: 0, y: 0 };
  let hoverState = { node: null, edge: null, port: null };

  // 指针 / 触摸状态
  const activePointers = new Map();
  let touchGesture = null;
  let longPressTimer = null;
  let tapCandidate = null;
  let lastTouchActivate = 0;
  let lastTapAt = 0;
  let lastTapSp = null;
  let suppressTouch = false;

  const LONG_PRESS_MS = 480;
  const TAP_SLOP = 10;
  const DOUBLE_TAP_MS = 320;
  const DOUBLE_TAP_DIST = 28;

  function init(canvasEl) {
    canvas = canvasEl;
    wrap = document.getElementById('canvasWrap');

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerleave', (e) => {
      if (mode === 'idle' && e.pointerType !== 'touch') {
        hoverState = { node: null, edge: null, port: null };
        Renderer.setHover(hoverState);
      }
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  function getScreen(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function toWorld(sp) { return Renderer.screenToWorld(sp.x, sp.y); }

  function isTyping() {
    const el = document.activeElement;
    if (!el) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' || el.isContentEditable;
  }

  // ---------- 命中测试 ----------
  function hitPort(wx, wy) {
    const z = Store.state.view.zoom;
    const radius = 9 / z;
    const nodes = Store.state.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (Renderer.isHidden(n.id)) continue;
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const p = Renderer.getPortPos(n, side);
        if (Utils.dist(wx, wy, p.x, p.y) <= radius) {
          return { node: n, side };
        }
      }
    }
    return null;
  }

  function hitNode(wx, wy) {
    const nodes = Store.state.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.type === 'comment' || Renderer.isHidden(n.id)) continue;
      if (Utils.pointInRect(wx, wy, n.x, n.y, n.w, n.h)) return n;
    }
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.type !== 'comment' || Renderer.isHidden(n.id)) continue;
      if (Utils.pointInRect(wx, wy, n.x, n.y, n.w, n.h)) return n;
    }
    return null;
  }

  function hitEdge(wx, wy) {
    const z = Store.state.view.zoom;
    const tol = 7 / z;
    const edges = Store.state.edges;
    for (let i = edges.length - 1; i >= 0; i--) {
      const e = edges[i];
      if (Renderer.isHidden(e.from.node) || Renderer.isHidden(e.to.node)) continue;
      const g = Renderer.getEdgeGeometry(e);
      if (!g) continue;
      const pts = Renderer.sampleEdge(g, 20);
      for (let j = 0; j < pts.length - 1; j++) {
        if (Utils.segDist(wx, wy, pts[j].x, pts[j].y, pts[j + 1].x, pts[j + 1].y) <= tol) {
          return e;
        }
      }
    }
    return null;
  }

  function hitResizeHandle(wx, wy) {
    const sel = Store.state.selection.nodes;
    if (sel.size !== 1) return null;
    const n = Store.getNode([...sel][0]);
    if (!n || n.type === 'class' || Renderer.isHidden(n.id)) return null;
    const z = Store.state.view.zoom;
    const s = 10 / z;
    if (Utils.dist(wx, wy, n.x + n.w, n.y + n.h) <= s) return n;
    return null;
  }

  function hitFoldButton(wx, wy) {
    const z = Store.state.view.zoom;
    const r = 10 / z;
    const nodes = Store.state.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.type === 'comment' || n.type === 'class') continue;
      if (Renderer.isHidden(n.id)) continue;
      if (!Store.hasChildren(n.id)) continue;
      if (Utils.dist(wx, wy, n.x + n.w, n.y + n.h / 2) <= r) return n;
    }
    return null;
  }

  // ---------- 指针按下（鼠标 / 触控笔 / 触摸统一入口） ----------
  function onPointerDown(e) {
    const sp = getScreen(e);

    if (e.pointerType === 'touch') {
      e.preventDefault(); // 阻止浏览器滚动 / 双指缩放页面
      activePointers.set(e.pointerId, sp);

      // 第二根手指落下：中止单指操作，切换为双指缩放 + 平移
      if (activePointers.size >= 2) {
        clearLongPress();
        tapCandidate = null;
        cancelActiveGesture();
        mode = 'touch2';
        suppressTouch = true;
        beginTouchGesture();
        return;
      }
      if (suppressTouch) return;
      startLongPress(sp);
      tapCandidate = { sp: sp, time: Date.now(), id: e.pointerId };
    } else if (!e.isPrimary) {
      return;
    }

    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 部分浏览器不支持 */ }
    handlePrimaryDown(e, sp, e.pointerType === 'touch');
  }

  function handlePrimaryDown(e, sp, isTouch) {
    if (UI.isContextMenuOpen()) UI.hideContextMenu();
    lastScreen = sp;
    const wp = toWorld(sp);

    // 平移：鼠标中键 / 空格+左键 / 右键，触摸则在空白处单指拖动
    if (e.button === 1 || (e.button === 0 && spaceDown) || e.button === 2) {
      startPan(sp, e.button);
      e.preventDefault();
      return;
    }

    if (e.button !== 0) return;

    // 缩放手柄
    const handle = hitResizeHandle(wp.x, wp.y);
    if (handle) {
      mode = 'resize';
      Store.begin();
      drag = {
        node: handle,
        startWorld: wp,
        ox: handle.x, oy: handle.y,
        ow: handle.w, oh: handle.h
      };
      return;
    }

    // 折叠按钮
    const fold = hitFoldButton(wp.x, wp.y);
    if (fold) {
      Store.transact(() => { fold.collapsed = !fold.collapsed; });
      return;
    }

    // 端口 → 连线
    const port = hitPort(wp.x, wp.y);
    if (port) {
      startConnect(port, wp);
      return;
    }

    // 节点
    const node = hitNode(wp.x, wp.y);
    if (node) {
      if (e.shiftKey) {
        Store.toggleSelectNode(node.id);
      } else if (!Store.state.selection.nodes.has(node.id)) {
        Store.selectOnlyNode(node.id);
      }
      startDragNodes(wp);
      return;
    }

    // 连线
    const edge = hitEdge(wp.x, wp.y);
    if (edge) {
      if (e.shiftKey) Store.toggleSelectEdge(edge.id);
      else Store.selectOnlyEdge(edge.id);
      mode = 'idle';
      return;
    }

    // 空白
    if (!e.shiftKey) {
      Store.state.selection.nodes.clear();
      Store.state.selection.edges.clear();
      Store.emit('selection');
    }
    if (isTouch) {
      // 触屏上空白处单指拖动用来平移，比框选更符合直觉
      startPan(sp, 0);
    } else {
      mode = 'box';
      drag = { startWorld: wp };
      Renderer.setBox({ x: wp.x, y: wp.y, w: 0, h: 0 });
    }
  }

  function startPan(sp, button) {
    mode = 'pan';
    const v = Store.state.view;
    drag = {
      startX: sp.x, startY: sp.y,
      viewX: v.x, viewY: v.y,
      button: button,
      moved: false
    };
    wrap.classList.add('panning');
  }

  function clearLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function startLongPress(sp) {
    clearLongPress();
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      tapCandidate = null;
      const wp = toWorld(sp);
      const node = hitNode(wp.x, wp.y);
      const edge = node ? null : hitEdge(wp.x, wp.y);
      UI.showContextMenu(sp.x, sp.y, wp, { node: node, edge: edge });
      if (navigator.vibrate) navigator.vibrate(12);
    }, LONG_PRESS_MS);
  }

  // 中途被打断（例如第二根手指落下）时回滚进行中的事务和预览
  function cancelActiveGesture() {
    // 手势被打断时保留已经发生的位移，避免节点停在“未提交”的状态
    if (mode === 'resize') Store.commit();
    else if (mode === 'dragNode') {
      if (drag && drag.moved) Store.commit();
      else Store.cancel();
    }
    if (mode === 'box') Renderer.setBox(null);
    if (mode === 'connect') Renderer.setConnectPreview(null);
    Renderer.setGuides([]);
    wrap.classList.remove('panning');
    drag = null;
    mode = 'idle';
  }

  function touchPoints() {
    return [...activePointers.values()];
  }

  function beginTouchGesture() {
    const pts = touchPoints();
    if (pts.length < 2) return;
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const dist = Math.max(1, Utils.dist(pts[0].x, pts[0].y, pts[1].x, pts[1].y));
    touchGesture = {
      startDist: dist,
      startZoom: Store.state.view.zoom,
      world: Renderer.screenToWorld(mid.x, mid.y)
    };
    wrap.classList.add('panning');
  }

  function updateTouchGesture() {
    if (!touchGesture) return;
    const pts = touchPoints();
    if (pts.length < 2) return;
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const dist = Math.max(1, Utils.dist(pts[0].x, pts[0].y, pts[1].x, pts[1].y));
    const zoom = Utils.clamp(
      touchGesture.startZoom * dist / touchGesture.startDist, 0.1, 4
    );
    const v = Store.state.view;
    v.zoom = zoom;
    v.x = mid.x - touchGesture.world.x * zoom;
    v.y = mid.y - touchGesture.world.y * zoom;
    Renderer.requestDraw();
  }

  // ---------- 拖动节点 ----------
  function startDragNodes(wp) {
    mode = 'dragNode';
    const sel = Store.state.selection.nodes;
    const items = [];
    const seen = new Set();

    for (const id of sel) {
      const n = Store.getNode(id);
      if (!n) continue;
      items.push({ id: id, ox: n.x, oy: n.y });
      seen.add(id);
    }

    // 注释框带动内部节点
    const comments = items
      .map(it => Store.getNode(it.id))
      .filter(n => n && n.type === 'comment');
    if (comments.length) {
      for (const n of Store.state.nodes) {
        if (seen.has(n.id) || n.type === 'comment') continue;
        if (comments.some(c => Layout.contains(c, n))) {
          items.push({ id: n.id, ox: n.x, oy: n.y });
          seen.add(n.id);
        }
      }
    }

    drag = { startWorld: wp, items: items, moved: false };
    Store.begin();
  }

  function updateDragNodes(wp) {
    const dx = wp.x - drag.startWorld.x;
    const dy = wp.y - drag.startWorld.y;
    if (!drag.moved && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
      drag.moved = true;
    }
    let sdx = dx, sdy = dy;

    // 吸附 + 辅助线
    if (Store.state.settings.snap && drag.items.length) {
      const main = Store.getNode(drag.items[0].id);
      if (main) {
        const snap = computeSnap(main, itemsToIds(drag.items), dx, dy);
        if (snap) {
          sdx += snap.dx;
          sdy += snap.dy;
          Renderer.setGuides(snap.guides);
        } else {
          Renderer.setGuides([]);
        }
      }
    }

    for (const it of drag.items) {
      const n = Store.getNode(it.id);
      if (!n) continue;
      n.x = Math.round(it.ox + sdx);
      n.y = Math.round(it.oy + sdy);
    }
    Renderer.requestDraw();
  }

  function itemsToIds(items) {
    const s = new Set();
    for (const it of items) s.add(it.id);
    return s;
  }

  function computeSnap(main, excludeIds, dx, dy) {
    const z = Store.state.view.zoom;
    const tol = 6 / z;
    const mv = {
      x: main.x + dx, y: main.y + dy,
      w: main.w, h: main.h
    };
    const mvXs = [mv.x, mv.x + mv.w / 2, mv.x + mv.w];
    const mvYs = [mv.y, mv.y + mv.h / 2, mv.y + mv.h];

    let bestX = null, bestY = null;

    for (const n of Store.state.nodes) {
      if (excludeIds.has(n.id)) continue;
      if (n.type === 'comment') continue;
      const tXs = [n.x, n.x + n.w / 2, n.x + n.w];
      const tYs = [n.y, n.y + n.h / 2, n.y + n.h];
      for (const a of mvXs) {
        for (const b of tXs) {
          const d = b - a;
          if (Math.abs(d) <= tol && (!bestX || Math.abs(d) < Math.abs(bestX.d))) {
            bestX = { d: d, pos: b, from: Math.min(mv.y, n.y) - 20, to: Math.max(mv.y + mv.h, n.y + n.h) + 20 };
          }
        }
      }
      for (const a of mvYs) {
        for (const b of tYs) {
          const d = b - a;
          if (Math.abs(d) <= tol && (!bestY || Math.abs(d) < Math.abs(bestY.d))) {
            bestY = { d: d, pos: b, from: Math.min(mv.x, n.x) - 20, to: Math.max(mv.x + mv.w, n.x + n.w) + 20 };
          }
        }
      }
    }

    if (!bestX && !bestY) return null;
    const guides = [];
    if (bestX) guides.push({ vertical: true, pos: bestX.pos, from: bestX.from, to: bestX.to });
    if (bestY) guides.push({ vertical: false, pos: bestY.pos, from: bestY.from, to: bestY.to });
    return {
      dx: bestX ? bestX.d : 0,
      dy: bestY ? bestY.d : 0,
      guides: guides
    };
  }

  // ---------- 连线 ----------
  function startConnect(port, wp) {
    mode = 'connect';
    const p = Renderer.getPortPos(port.node, port.side);
    drag = { from: port };
    Renderer.setConnectPreview({
      fromPoint: p,
      current: wp,
      normal: { x: p.nx, y: p.ny }
    });
  }

  function updateConnect(wp) {
    const p = Renderer.getPortPos(drag.from.node, drag.from.side);
    // 吸附到目标端口
    const target = hitNode(wp.x, wp.y);
    let cur = wp;
    if (target && target.id !== drag.from.node.id) {
      const side = nearestSide(target, wp);
      const tp = Renderer.getPortPos(target, side);
      if (Utils.dist(wp.x, wp.y, tp.x, tp.y) < 40 / Store.state.view.zoom) {
        cur = { x: tp.x, y: tp.y };
      }
    }
    Renderer.setConnectPreview({
      fromPoint: p,
      current: cur,
      normal: { x: p.nx, y: p.ny }
    });
  }

  function nearestSide(node, wp) {
    let best = 'left', bd = Infinity;
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const p = Renderer.getPortPos(node, side);
      const d = Utils.dist(wp.x, wp.y, p.x, p.y);
      if (d < bd) { bd = d; best = side; }
    }
    return best;
  }

  function finishConnect(wp) {
    Renderer.setConnectPreview(null);
    const target = hitNode(wp.x, wp.y);
    if (!target || target.id === drag.from.node.id) {
      drag = null;
      return;
    }
    const side = nearestSide(target, wp);
    const fromNode = drag.from.node;
    const kind = defaultEdgeKind(fromNode, target);
    Store.transact(() => {
      const e = Store.createEdge(
        { node: fromNode.id, port: drag.from.side },
        { node: target.id, port: side },
        kind, ''
      );
      Store.addEdge(e);
    });
    drag = null;
  }

  function defaultEdgeKind(a, b) {
    const mindTypes = ['topic', 'branch'];
    if (mindTypes.indexOf(a.type) >= 0 && mindTypes.indexOf(b.type) >= 0) {
      return 'branch';
    }
    return 'association';
  }

  // ---------- 指针移动 ----------
  function onPointerMove(e) {
    const sp = getScreen(e);

    if (e.pointerType === 'touch' && activePointers.has(e.pointerId)) {
      const prev = activePointers.get(e.pointerId);
      if (Math.abs(sp.x - prev.x) > TAP_SLOP || Math.abs(sp.y - prev.y) > TAP_SLOP) {
        clearLongPress();
        if (tapCandidate && tapCandidate.id === e.pointerId) tapCandidate.moved = true;
      }
      activePointers.set(e.pointerId, sp);
      if (mode === 'touch2') {
        updateTouchGesture();
        e.preventDefault();
        return;
      }
      if (suppressTouch) return;
    }

    lastScreen = sp;
    const inside = sp.x >= 0 && sp.y >= 0 &&
      sp.x <= canvas.clientWidth && sp.y <= canvas.clientHeight;
    const wp = toWorld(sp);

    if (inside && e.pointerType !== 'touch') UI.renderPos(wp.x, wp.y);

    if (mode === 'pan' && drag) {
      const v = Store.state.view;
      const dx = sp.x - drag.startX;
      const dy = sp.y - drag.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
      v.x = drag.viewX + dx;
      v.y = drag.viewY + dy;
      Renderer.requestDraw();
      return;
    }

    if (mode === 'dragNode' && drag) {
      updateDragNodes(wp);
      return;
    }

    if (mode === 'resize' && drag) {
      const n = drag.node;
      n.w = Math.max(80, Math.round(drag.ow + (wp.x - drag.startWorld.x)));
      // 高度下限由内容决定，允许手动加高但不允许压到文字
      n.h = Math.max(
        Store.autoHeight(n),
        Math.round(drag.oh + (wp.y - drag.startWorld.y))
      );
      Renderer.requestDraw();
      return;
    }

    if (mode === 'box' && drag) {
      const s = drag.startWorld;
      const x = Math.min(s.x, wp.x), y = Math.min(s.y, wp.y);
      const w = Math.abs(wp.x - s.x), h = Math.abs(wp.y - s.y);
      drag.box = { x: x, y: y, w: w, h: h };
      Renderer.setBox(drag.box);
      return;
    }

    if (mode === 'connect' && drag) {
      updateConnect(wp);
      return;
    }

    if (mode === 'idle' && inside && e.pointerType !== 'touch') {
      // hover 检测（触摸不产生悬停态）
      const port = hitPort(wp.x, wp.y);
      const node = port ? port.node : hitNode(wp.x, wp.y);
      let edge = null;
      if (!node) edge = hitEdge(wp.x, wp.y);

      const next = {
        node: node ? node.id : null,
        edge: edge ? edge.id : null,
        port: port ? { nodeId: port.node.id, side: port.side } : null
      };
      if (next.node !== hoverState.node ||
          next.edge !== hoverState.edge ||
          JSON.stringify(next.port) !== JSON.stringify(hoverState.port)) {
        hoverState = next;
        Renderer.setHover(next);
      }

      if (hitResizeHandle(wp.x, wp.y)) canvas.style.cursor = 'nwse-resize';
      else if (port) canvas.style.cursor = 'crosshair';
      else if (node) canvas.style.cursor = 'move';
      else if (edge) canvas.style.cursor = 'pointer';
      else canvas.style.cursor = spaceDown ? 'grab' : 'default';
    }
  }

  // ---------- 指针松开 ----------
  function onPointerUp(e) {
    const sp = getScreen(e);
    const isTouch = e.pointerType === 'touch';

    if (isTouch) {
      activePointers.delete(e.pointerId);
      clearLongPress();

      if (mode === 'touch2') {
        if (activePointers.size === 0) {
          touchGesture = null;
          suppressTouch = false;
          drag = null;
          mode = 'idle';
          wrap.classList.remove('panning');
        }
        return;
      }
      if (suppressTouch) {
        if (activePointers.size === 0) {
          suppressTouch = false;
          touchGesture = null;
          drag = null;
          mode = 'idle';
          wrap.classList.remove('panning');
        }
        return;
      }
    }

    finishPointerUp(e, sp);
    if (isTouch) checkDoubleTap(sp, e.pointerId);
  }

  function finishPointerUp(e, sp) {
    if (mode === 'pan' && drag) {
      const wasRight = drag.button === 2;
      const moved = drag.moved;
      wrap.classList.remove('panning');
      canvas.style.cursor = 'default';
      if (wasRight && !moved) {
        const wp = toWorld(sp);
        const node = hitNode(wp.x, wp.y);
        const edge = node ? null : hitEdge(wp.x, wp.y);
        UI.showContextMenu(sp.x, sp.y, wp, {
          node: node, edge: edge
        });
      }
      drag = null;
      mode = 'idle';
      return;
    }

    if (mode === 'dragNode' && drag) {
      Renderer.setGuides([]);
      if (drag.moved) Store.commit();
      else Store.cancel();
      drag = null;
      mode = 'idle';
      return;
    }

    if (mode === 'resize' && drag) {
      Store.commit();
      drag = null;
      mode = 'idle';
      return;
    }

    if (mode === 'box' && drag) {
      const box = drag.box;
      Renderer.setBox(null);
      if (box && (box.w > 3 || box.h > 3)) {
        const ids = [];
        for (const n of Store.state.nodes) {
          if (!Renderer.isHidden(n.id) && rectIntersect(box, n)) ids.push(n.id);
        }
        if (e.shiftKey) Store.addSelectionNodes(ids);
        else Store.setSelectionNodes(ids);
      }
      drag = null;
      mode = 'idle';
      return;
    }

    if (mode === 'connect' && drag) {
      finishConnect(toWorld(sp));
      mode = 'idle';
      return;
    }

    mode = 'idle';
  }

  function onPointerCancel(e) {
    if (e.pointerType === 'touch') {
      activePointers.delete(e.pointerId);
      clearLongPress();
      tapCandidate = null;
      if (mode === 'touch2' || suppressTouch) {
        if (activePointers.size === 0) {
          touchGesture = null;
          suppressTouch = false;
          wrap.classList.remove('panning');
        }
        return;
      }
    }
    cancelActiveGesture();
  }

  function checkDoubleTap(sp, pointerId) {
    if (!tapCandidate || tapCandidate.id !== pointerId) return;
    const now = Date.now();
    const candidateTime = tapCandidate.time;
    const moved = tapCandidate.moved ||
      Utils.dist(sp.x, sp.y, tapCandidate.sp.x, tapCandidate.sp.y) > TAP_SLOP;
    tapCandidate = null;
    if (moved || now - candidateTime > DOUBLE_TAP_MS + 200) return;

    if (lastTapSp && now - lastTapAt < DOUBLE_TAP_MS &&
        Utils.dist(sp.x, sp.y, lastTapSp.x, lastTapSp.y) < DOUBLE_TAP_DIST) {
      handleActivate(sp);
      lastTouchActivate = now;
      lastTapAt = 0;
      lastTapSp = null;
    } else {
      lastTapAt = now;
      lastTapSp = sp;
    }
  }

  function rectIntersect(a, n) {
    return !(n.x > a.x + a.w || n.x + n.w < a.x || n.y > a.y + a.h || n.y + n.h < a.y);
  }

  // ---------- 滚轮 ----------
  function onWheel(e) {
    e.preventDefault();
    const sp = getScreen(e);
    const factor = Math.pow(1.0015, -e.deltaY);
    Store.zoomAt(sp.x, sp.y, factor);
  }

  // ---------- 双击 / 双指点按 ----------
  function onDblClick(e) {
    // 触摸的兼容性 dblclick 会被双指点按逻辑接管，避免重复新建
    if (Date.now() - lastTouchActivate < 800) return;
    handleActivate(getScreen(e));
  }

  function handleActivate(sp) {
    const wp = toWorld(sp);
    const node = hitNode(wp.x, wp.y);
    if (node) {
      // 注释框：标题条编辑标题，正文区编辑正文
      if (node.type === 'comment' && wp.y >= node.y + Store.COMMENT_HEADER_H) {
        editCommentText(node.id);
      } else {
        editNodeTitle(node.id);
      }
      return;
    }
    const edge = hitEdge(wp.x, wp.y);
    if (edge) {
      editEdgeLabel(edge.id);
      return;
    }
    // 空白新建：双击即建即改，少一步操作
    let newId = null;
    Store.transact(() => {
      const n = Store.createNode('topic', wp.x, wp.y);
      n.x = Math.round(wp.x - n.w / 2);
      n.y = Math.round(wp.y - n.h / 2);
      Store.updateNodeSize(n);
      Store.addNode(n);
      newId = n.id;
      Store.state.selection.nodes.clear();
      Store.state.selection.edges.clear();
      Store.state.selection.nodes.add(n.id);
    });
    Store.emit('selection');
    if (newId) setTimeout(() => editNodeTitle(newId), 30);
  }

  // ---------- 行内编辑 ----------
  let editorEl = null;

  function closeEditor(commit) {
    if (!editorEl) return;
    const el = editorEl;
    editorEl = null;
    const cb = el._onCommit;
    const val = el.value;
    el.remove();
    if (commit && cb) cb(val);
    Renderer.requestDraw();
  }

  function openEditor(screenRect, initial, fontSize, multiline, onCommit) {
    closeEditor(false);
    const wrapEl = document.getElementById('inlineEditorWrap');
    const ta = document.createElement('textarea');
    ta.className = 'inline-editor';
    ta.value = initial;
    ta.style.left = screenRect.x + 'px';
    ta.style.top = screenRect.y + 'px';
    ta.style.width = Math.max(60, screenRect.w) + 'px';
    ta.style.height = Math.max(22, screenRect.h) + 'px';
    ta.style.fontSize = Math.max(11, fontSize) + 'px';
    ta._onCommit = onCommit;
    wrapEl.appendChild(ta);
    editorEl = ta;

    const autosize = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.max(22, ta.scrollHeight + 4) + 'px';
    };
    autosize();

    ta.focus();
    ta.select();

    ta.addEventListener('input', autosize);
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeEditor(false);
      } else if (ev.key === 'Enter') {
        if (!multiline) {
          ev.preventDefault();
          closeEditor(true);
        } else if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          closeEditor(true);
        }
      }
    });
    ta.addEventListener('blur', () => {
      setTimeout(() => {
        if (editorEl === ta) closeEditor(true);
      }, 80);
    });
  }

  function editNodeTitle(nodeId) {
    const node = Store.getNode(nodeId);
    if (!node) return;
    const v = Store.state.view;
    const p = Renderer.worldToScreen(node.x, node.y);
    let rect, fs;
    if (node.type === 'class') {
      const headerH = Store.classHeaderH(node);
      rect = { x: p.x, y: p.y, w: node.w * v.zoom, h: headerH * v.zoom };
      fs = 13.5 * v.zoom;
    } else if (node.type === 'comment') {
      rect = { x: p.x, y: p.y, w: node.w * v.zoom, h: Store.COMMENT_HEADER_H * v.zoom };
      fs = 12 * v.zoom;
    } else {
      rect = { x: p.x, y: p.y, w: node.w * v.zoom, h: node.h * v.zoom };
      fs = 14 * v.zoom;
    }
    openEditor(rect, node.title, fs, false, (val) => {
      if (val === node.title) return;
      const beforeH = node.h;
      Store.transact(() => {
        node.title = val || '未命名';
        Store.updateNodeSize(node);
        if (node.h !== beforeH) relayoutParent(node);
      });
    });
  }

  // 标题变长导致高度变化时，重排同一父节点下的兄弟，避免相互压盖
  function relayoutParent(node) {
    const parentEdge = Store.state.edges.find(
      e => e.to.node === node.id && e.kind === 'branch'
    );
    if (parentEdge) Layout.tree(parentEdge.from.node);
  }

  function editCommentText(nodeId) {
    const node = Store.getNode(nodeId);
    if (!node) return;
    const v = Store.state.view;
    const headerH = Store.COMMENT_HEADER_H;
    const p = Renderer.worldToScreen(node.x, node.y + headerH);
    openEditor(
      {
        x: p.x + 4,
        y: p.y + 4,
        w: (node.w - 8) * v.zoom,
        h: (node.h - headerH - 8) * v.zoom
      },
      (node.data && node.data.text) || '',
      13 * v.zoom,
      true,
      (val) => {
        if (val === ((node.data && node.data.text) || '')) return;
        Store.transact(() => {
          node.data.text = val;
          Store.updateNodeSize(node);
        });
      }
    );
  }

  function editEdgeLabel(edgeId) {
    const edge = Store.getEdge(edgeId);
    if (!edge) return;
    const g = Renderer.getEdgeGeometry(edge);
    if (!g) return;
    const mid = g.kind === 'bezier'
      ? Utils.cubicAt(g.p0, g.c1, g.c2, g.p1, 0.5)
      : g.pts[Math.floor(g.pts.length / 2)];
    const p = Renderer.worldToScreen(mid.x, mid.y);
    const v = Store.state.view;
    openEditor(
      { x: p.x - 70, y: p.y - 14, w: 140, h: 26 },
      edge.label || '',
      12 * v.zoom,
      false,
      (val) => {
        if (val !== edge.label) {
          Store.transact(() => { edge.label = val; });
        }
      }
    );
  }

  // ---------- 键盘 ----------
  function onKeyDown(e) {
    if (isTyping()) return;

    const ctrl = e.ctrlKey || e.metaKey;

    if (e.code === 'Space') {
      spaceDown = true;
      if (mode === 'idle') canvas.style.cursor = 'grab';
      e.preventDefault();
      return;
    }

    if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      Store.undo();
      return;
    }
    if (ctrl && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      Store.redo();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      Store.setSelectionNodes(Store.state.nodes.map(n => n.id));
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copySelection();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      pasteClipboard();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicateSelection();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault();
      IO.exportJSON();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      Layout.fitView();
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelection();
      return;
    }

    if (e.key === 'Escape') {
      closeEditor(false);
      UI.hideContextMenu();
      Store.clearSelection();
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const sel = [...Store.state.selection.nodes];
      if (sel.length === 1) createChildNode(sel[0]);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const selNodes = [...Store.state.selection.nodes];
      const selEdges = [...Store.state.selection.edges];
      if (selNodes.length === 1) editNodeTitle(selNodes[0]);
      else if (selEdges.length === 1) editEdgeLabel(selEdges[0]);
      return;
    }

    if (e.key.startsWith('Arrow')) {
      const nodes = Store.selectedNodes();
      if (!nodes.length) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
      const dy = e.key === 'ArrowUp' ? -step : (e.key === 'ArrowDown' ? step : 0);
      Store.transact(() => {
        nodes.forEach(n => { n.x += dx; n.y += dy; });
      });
      return;
    }
  }

  function onKeyUp(e) {
    if (e.code === 'Space') {
      spaceDown = false;
      if (mode === 'idle') canvas.style.cursor = 'default';
    }
  }

  // ---------- 操作 ----------
  function deleteSelection() {
    const nodeIds = [...Store.state.selection.nodes];
    const edgeIds = [...Store.state.selection.edges];
    if (!nodeIds.length && !edgeIds.length) return;
    Store.transact(() => {
      if (edgeIds.length) Store.removeEdges(edgeIds);
      if (nodeIds.length) Store.removeNodes(nodeIds);
    });
    Store.emit('selection');
  }

  function createChildNode(parentId) {
    const parent = Store.getNode(parentId);
    if (!parent) return;
    let childId = null;
    Store.transact(() => {
      const child = Store.createNode(
        parent.type === 'class' ? 'class' : 'branch',
        parent.x + parent.w + 70,
        parent.y
      );
      child.title = '新分支';
      Store.addNode(child);
      childId = child.id;
      const e = Store.createEdge(
        { node: parent.id, port: 'right' },
        { node: child.id, port: 'left' },
        'branch', ''
      );
      Store.addEdge(e);
      parent.collapsed = false;
      // 自动避让：把同一父节点下的兄弟重新垂直排布，新节点不会压在旧节点上
      Layout.tree(parent.id);
      Store.state.selection.nodes.clear();
      Store.state.selection.edges.clear();
      Store.state.selection.nodes.add(child.id);
    });
    Store.emit('selection');
    setTimeout(() => { if (childId) editNodeTitle(childId); }, 30);
  }

  let clipboard = null;

  function copySelection() {
    const nodes = Store.selectedNodes();
    if (!nodes.length) return;
    const ids = new Set(nodes.map(n => n.id));
    const edges = Store.state.edges.filter(
      e => ids.has(e.from.node) && ids.has(e.to.node)
    );
    clipboard = {
      nodes: Utils.deepClone(nodes),
      edges: Utils.deepClone(edges)
    };
  }

  function pasteClipboard() {
    if (!clipboard || !clipboard.nodes.length) return;
    const idMap = {};
    Store.transact(() => {
      const created = [];
      for (const n of clipboard.nodes) {
        const copy = Utils.deepClone(n);
        const oldId = copy.id;
        copy.id = Utils.uid('n');
        copy.x += 30;
        copy.y += 30;
        idMap[oldId] = copy.id;
        Store.addNode(copy);
        created.push(copy.id);
      }
      for (const e of clipboard.edges) {
        const copy = Utils.deepClone(e);
        copy.id = Utils.uid('e');
        copy.from.node = idMap[copy.from.node];
        copy.to.node = idMap[copy.to.node];
        if (copy.from.node && copy.to.node) Store.addEdge(copy);
      }
      Store.state.selection.nodes.clear();
      Store.state.selection.edges.clear();
      created.forEach(id => Store.state.selection.nodes.add(id));
      clipboard = { nodes: created.map(id => Store.getNode(id)), edges: [] };
    });
    Store.emit('selection');
  }

  function duplicateSelection() {
    copySelection();
    pasteClipboard();
  }

  return {
    init,
    editNodeTitle,
    editEdgeLabel,
    editCommentText,
    createChildNode
  };
})();