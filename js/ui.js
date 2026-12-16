const UI = (() => {
  let inspectorEl, statusEls, ctxMenuEl, emptyStateEl, toastHostEl, modalHostEl;
  let activeTab = 'mind';

  const TYPE_LABEL = { topic: '中心主题', branch: '分支节点', class: 'UML 类', comment: '注释框' };

  const EDGE_KINDS = [
    ['inherit', '继承', '实线空心三角'],
    ['realization', '实现', '虚线空心三角'],
    ['association', '关联', '实线开放箭头'],
    ['dependency', '依赖', '虚线开放箭头'],
    ['aggregation', '聚合', '空心菱形'],
    ['composition', '组合', '实心菱形'],
    ['branch', '分支', '无箭头']
  ];

  function init() {
    inspectorEl = document.getElementById('inspector');
    ctxMenuEl = document.getElementById('contextMenu');
    emptyStateEl = document.getElementById('emptyState');
    toastHostEl = document.getElementById('toastHost');
    modalHostEl = document.getElementById('modalHost');

    statusEls = {
      nodes: document.getElementById('stNodes'),
      edges: document.getElementById('stEdges'),
      sel: document.getElementById('stSel'),
      pos: document.getElementById('stPos'),
      saved: document.getElementById('stSaved'),
      zoom: document.getElementById('zoomLabel')
    };

    bindTopbar();
    bindTabs();
    bindPalette();
    bindInspectorEvents();
    bindOverlays();
    syncThemeButton();
  }

  // ---------------- 顶栏 ----------------

  function bindTopbar() {
    document.getElementById('btnNew').onclick = openNewModal;

    document.getElementById('btnImport').onclick = () => {
      document.getElementById('fileInput').click();
    };

    document.getElementById('btnExport').onclick = () => {
      IO.exportJSON();
      toast('已导出 JSON 文件');
    };

    document.getElementById('btnUndo').onclick = () => { Store.undo(); };
    document.getElementById('btnRedo').onclick = () => { Store.redo(); };

    document.getElementById('btnLayout').onclick = () => doTreeLayout();
    document.getElementById('btnTreeLayout').onclick = () => doTreeLayout();

    document.getElementById('btnFit').onclick = () => Layout.fitView();

    document.getElementById('btnTheme').onclick = () => {
      Theme.toggle();
      syncThemeButton();
    };

    document.getElementById('btnZoomIn').onclick = () => {
      const wrap = document.getElementById('canvasWrap');
      Store.zoomAt(wrap.clientWidth / 2, wrap.clientHeight / 2, 1.2);
    };
    document.getElementById('btnZoomOut').onclick = () => {
      const wrap = document.getElementById('canvasWrap');
      Store.zoomAt(wrap.clientWidth / 2, wrap.clientHeight / 2, 1 / 1.2);
    };
    document.getElementById('btnZoomReset').onclick = () => {
      const v = Store.state.view;
      const wrap = document.getElementById('canvasWrap');
      const cw = wrap.clientWidth, ch = wrap.clientHeight;
      const cx = (cw / 2 - v.x) / v.zoom;
      const cy = (ch / 2 - v.y) / v.zoom;
      v.zoom = 1;
      v.x = cw / 2 - cx;
      v.y = ch / 2 - cy;
      Store.emit('view');
    };

    document.getElementById('fileInput').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      IO.importFromFile(file).then((data) => {
        Layout.fitView();
        toast('已导入 ' + (data.nodes || []).length + ' 个节点');
      }).catch(err => {
        toast('导入失败：' + err.message);
      });
      e.target.value = '';
    };
  }

  function syncThemeButton() {
    const btn = document.getElementById('btnTheme');
    if (!btn) return;
    btn.title = Theme.name === 'light' ? '切换到深色' : '切换到浅色';
  }

  function doTreeLayout() {
    const sel = [...Store.state.selection.nodes];
    if (sel.length !== 1) {
      toast('请先选中一个节点作为布局根');
      return;
    }
    Store.transact(() => { Layout.tree(sel[0]); });
    toast('已重新排布');
  }

  // ---------------- 分类面板 ----------------

  function bindTabs() {
    document.querySelectorAll('.tab').forEach(tab => {
      tab.addEventListener('click', () => setTab(tab.dataset.tab));
    });
  }

  function setTab(name) {
    activeTab = name === 'uml' ? 'uml' : 'mind';
    document.querySelectorAll('.tab').forEach(t => {
      t.classList.toggle('is-active', t.dataset.tab === activeTab);
    });
    document.querySelectorAll('.panel-group').forEach(g => {
      g.hidden = g.dataset.group !== activeTab;
    });
  }

  function bindPalette() {
    document.querySelectorAll('.pcard[data-kind]').forEach(card => {
      card.setAttribute('draggable', 'true');

      card.addEventListener('click', () => {
        const kind = card.dataset.kind;
        const wrap = document.getElementById('canvasWrap');
        const w = Renderer.screenToWorld(wrap.clientWidth / 2, wrap.clientHeight / 2);
        const id = createNodeAt(kind, w.x, w.y);
        if (id) setTimeout(() => Interaction.editNodeTitle(id), 30);
      });

      card.addEventListener('dragstart', (e) => {
        card.classList.add('dragging');
        e.dataTransfer.setData('text/plain', card.dataset.kind);
        e.dataTransfer.effectAllowed = 'copy';
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });

    const wrap = document.getElementById('canvasWrap');
    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      const kind = e.dataTransfer.getData('text/plain');
      if (!kind) return;
      const rect = wrap.getBoundingClientRect();
      const w = Renderer.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const id = createNodeAt(kind, w.x, w.y);
      if (id) setTimeout(() => Interaction.editNodeTitle(id), 30);
    });
  }

  function createNodeAt(kind, wx, wy) {
    let id = null;
    Store.transact(() => {
      const n = Store.createNode(kind, wx, wy);
      n.x = Math.round(wx - n.w / 2);
      n.y = Math.round(wy - n.h / 2);
      Store.updateNodeSize(n);
      if (kind === 'comment') Store.addNodeAtFront(n);
      else Store.addNode(n);
      id = n.id;
      Store.state.selection.nodes.clear();
      Store.state.selection.edges.clear();
      Store.state.selection.nodes.add(n.id);
    });
    Store.emit('selection');
    return id;
  }

  // ---------------- 覆盖层 ----------------

  function bindOverlays() {
    const hideMenuOnOutside = (e) => {
      if (!ctxMenuEl.contains(e.target)) hideContextMenu();
    };
    document.addEventListener('pointerdown', hideMenuOnOutside, true);
    document.addEventListener('mousedown', hideMenuOnOutside, true);
    window.addEventListener('blur', () => hideContextMenu());

    emptyStateEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-empty]');
      if (!btn) return;
      applyTemplate(btn.dataset.empty);
    });

    modalHostEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-modal="cancel"]')) {
        closeNewModal();
        return;
      }
      const opt = e.target.closest('[data-new]');
      if (opt) {
        closeNewModal();
        applyTemplate(opt.dataset.new);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modalHostEl.hidden) closeNewModal();
    });
  }

  function openNewModal() {
    modalHostEl.hidden = false;
  }
  function closeNewModal() {
    modalHostEl.hidden = true;
  }

  function applyTemplate(kind) {
    Store.createSample(kind);
    IO.clearAutosave();
    Layout.fitView();
    setTab(kind === 'uml' ? 'uml' : 'mind');
    setStatusSaved(true);
    scheduleSave();
    const label = kind === 'uml' ? 'UML 类图' : (kind === 'blank' ? '空白画布' : '思维导图');
    toast('已新建' + label);
  }

  // ---------------- Toast ----------------

  function toast(msg) {
    if (!toastHostEl) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    toastHostEl.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
    }, 1700);
  }

  // ---------------- 右键菜单 ----------------

  function showContextMenu(screenX, screenY, worldPoint, target) {
    const items = [];

    if (target && target.node) {
      const n = target.node;
      items.push({ label: '编辑标题', kbd: 'Enter', action: () => Interaction.editNodeTitle(n.id) });
      if (n.type === 'comment') {
        items.push({ label: '编辑正文', action: () => Interaction.editCommentText(n.id) });
      }
      if (Store.hasChildren(n.id)) {
        items.push({
          label: n.collapsed ? '展开子节点' : '折叠子节点',
          action: () => { Store.transact(() => { n.collapsed = !n.collapsed; }); }
        });
      }
      items.push({ label: '新建子节点', kbd: 'Tab', action: () => Interaction.createChildNode(n.id) });
      if (n.type === 'topic' || n.type === 'branch') {
        items.push({
          label: '以此为根布局',
          action: () => { Store.transact(() => { Layout.tree(n.id); }); }
        });
      }
      items.push({ sep: true });
      items.push({
        label: '删除节点', kbd: 'Del', danger: true, action: () => {
          Store.transact(() => { Store.removeNodes([n.id]); });
          Store.emit('selection');
        }
      });
    } else if (target && target.edge) {
      const e = target.edge;
      items.push({ label: '编辑标签', action: () => Interaction.editEdgeLabel(e.id) });
      items.push({ sep: true });
      items.push({
        label: '删除连线', kbd: 'Del', danger: true, action: () => {
          Store.transact(() => { Store.removeEdges([e.id]); });
          Store.emit('selection');
        }
      });
    } else {
      const add = (type, label) => ({
        label: label,
        action: () => {
          const id = createNodeAt(type, worldPoint.x, worldPoint.y);
          if (id) setTimeout(() => Interaction.editNodeTitle(id), 30);
        }
      });
      items.push(add('topic', '新建中心主题'));
      items.push(add('branch', '新建分支节点'));
      items.push(add('class', '新建 UML 类'));
      items.push(add('comment', '新建注释框'));
      items.push({ sep: true });
      items.push({ label: '适应画布', action: () => Layout.fitView() });
    }

    ctxMenuEl.innerHTML = items.map((it, i) => {
      if (it.sep) return '<div class="ctx-sep"></div>';
      return '<div class="ctx-item' + (it.danger ? ' danger' : '') + '" data-i="' + i + '">' +
        '<span>' + Utils.escapeHtml(it.label) + '</span>' +
        (it.kbd ? '<span class="kbd">' + Utils.escapeHtml(it.kbd) + '</span>' : '') +
        '</div>';
    }).join('');

    ctxMenuEl.querySelectorAll('.ctx-item').forEach(el => {
      el.onclick = () => {
        const it = items[Number(el.dataset.i)];
        hideContextMenu();
        if (it && it.action) it.action();
      };
    });

    const wrap = document.getElementById('canvasWrap');
    ctxMenuEl.classList.remove('hidden');
    const mw = ctxMenuEl.offsetWidth;
    const mh = ctxMenuEl.offsetHeight;
    let x = screenX, y = screenY;
    if (x + mw > wrap.clientWidth - 8) x = wrap.clientWidth - mw - 8;
    if (y + mh > wrap.clientHeight - 8) y = wrap.clientHeight - mh - 8;
    ctxMenuEl.style.left = Math.max(6, x) + 'px';
    ctxMenuEl.style.top = Math.max(6, y) + 'px';
  }

  function hideContextMenu() {
    if (ctxMenuEl) ctxMenuEl.classList.add('hidden');
  }
  function isContextMenuOpen() {
    return ctxMenuEl && !ctxMenuEl.classList.contains('hidden');
  }

  // ---------------- 属性面板 ----------------

  function bindInspectorEvents() {
    inspectorEl.addEventListener('focusin', (e) => {
      if (e.target.matches('input, textarea, select')) Store.begin();
    });
    inspectorEl.addEventListener('focusout', (e) => {
      if (e.target.matches('input, textarea, select')) Store.commit();
    });

    inspectorEl.addEventListener('click', (e) => {
      const sw = e.target.closest('.swatch');
      if (sw) {
        const color = sw.dataset.color;
        const nodes = Store.selectedNodes();
        if (!nodes.length) return;
        Store.transact(() => { nodes.forEach(n => { n.color = color; }); });
        renderInspector();
        return;
      }

      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const nodes = Store.selectedNodes();
      const node = nodes.length === 1 ? nodes[0] : null;

      if (action === 'add-attr' && node) {
        Store.transact(() => {
          node.data.attributes = node.data.attributes || [];
          node.data.attributes.push({ vis: '-', name: 'field', type: 'String' });
          Store.updateNodeSize(node);
        });
        renderInspector();
      } else if (action === 'add-method' && node) {
        Store.transact(() => {
          node.data.methods = node.data.methods || [];
          node.data.methods.push({ vis: '+', name: 'method', params: '', ret: 'void' });
          Store.updateNodeSize(node);
        });
        renderInspector();
      } else if (action === 'del-node') {
        const ids = nodes.map(n => n.id);
        Store.transact(() => { Store.removeNodes(ids); });
        Store.emit('selection');
      } else if (action === 'del-edge') {
        const ids = Store.selectedEdges().map(x => x.id);
        Store.transact(() => { Store.removeEdges(ids); });
        Store.emit('selection');
      } else if (action === 'del-member') {
        const kind = btn.dataset.kind;
        const idx = Number(btn.dataset.index);
        if (!node) return;
        Store.transact(() => {
          const list = kind === 'attr' ? node.data.attributes : node.data.methods;
          list.splice(idx, 1);
          Store.updateNodeSize(node);
        });
        renderInspector();
      }
    });

    inspectorEl.addEventListener('input', (e) => {
      const t = e.target;
      const nodes = Store.selectedNodes();
      const node = nodes.length === 1 ? nodes[0] : null;

      if (t.dataset.field === 'title' && node) {
        node.title = t.value;
        Store.updateNodeSize(node);
        Renderer.requestDraw();
        scheduleSave();
        return;
      }
      if (t.dataset.field === 'comment-text' && node) {
        node.data.text = t.value;
        Store.updateNodeSize(node);
        Renderer.requestDraw();
        scheduleSave();
        return;
      }
      if (t.dataset.field === 'stereotype' && node) {
        node.data.stereotype = t.value;
        Store.updateNodeSize(node);
        Renderer.requestDraw();
        scheduleSave();
        return;
      }
      if (t.dataset.field === 'edge-label') {
        const e2 = Store.selectedEdges()[0];
        if (e2) { e2.label = t.value; Renderer.requestDraw(); scheduleSave(); }
        return;
      }
      if (t.dataset.member) {
        const kind = t.dataset.member;
        const idx = Number(t.dataset.index);
        const prop = t.dataset.prop;
        if (!node) return;
        const list = kind === 'attr' ? node.data.attributes : node.data.methods;
        if (!list[idx]) return;
        list[idx][prop] = t.value;
        if (prop === 'name' || prop === 'type') Store.updateNodeSize(node);
        Renderer.requestDraw();
        scheduleSave();
      }
    });

    inspectorEl.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.field === 'edge-kind') {
        const e2 = Store.selectedEdges()[0];
        if (e2) Store.transact(() => { e2.kind = t.value; });
        return;
      }
      if (t.dataset.field === 'edge-line') {
        const e2 = Store.selectedEdges()[0];
        if (e2) Store.transact(() => { e2.style = e2.style || {}; e2.style.line = t.value; });
        return;
      }
      if (t.dataset.field === 'collapsed') {
        const node = Store.selectedNodes()[0];
        if (node) {
          Store.transact(() => { node.collapsed = t.checked; });
          renderInspector();
        }
        return;
      }
    });
  }

  let saveTimer = null;
  function scheduleSave() {
    setStatusSaved(false);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (IO.saveAutosave()) setStatusSaved(true);
    }, 400);
  }

  function setStatusSaved(ok) {
    if (!statusEls || !statusEls.saved) return;
    statusEls.saved.textContent = ok ? '已保存' : '保存中';
    statusEls.saved.classList.toggle('saving', !ok);
  }

  function renderInspector() {
    if (!inspectorEl) return;
    const nodes = Store.selectedNodes();
    const edges = Store.selectedEdges();

    if (nodes.length === 0 && edges.length === 0) {
      inspectorEl.innerHTML =
        '<div class="insp-empty">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8.5 9h7M8.5 13h4.5"/></svg>' +
        '<span>未选中任何对象</span>' +
        '<small>在画布上单击节点或连线<br>即可在这里编辑属性</small>' +
        '</div>';
      return;
    }

    if (edges.length === 1 && nodes.length === 0) return renderEdgeInspector(edges[0]);
    if (nodes.length === 1) return renderNodeInspector(nodes[0]);
    if (nodes.length > 1) return renderMultiInspector(nodes);

    inspectorEl.innerHTML = '<div class="insp-empty"><span>未选中任何对象</span></div>';
  }

  function renderMultiInspector(nodes) {
    inspectorEl.innerHTML =
      '<div class="insp-head"><span class="insp-title">多选</span>' +
      '<span class="insp-badge">' + nodes.length + ' 个节点</span></div>' +
      '<div class="insp-section"><div class="insp-label">颜色</div>' +
      '<div class="swatches">' +
      Store.PALETTE.map(c =>
        '<div class="swatch" data-color="' + c + '" style="background:' + c + '"></div>'
      ).join('') +
      '</div></div>' +
      '<div class="insp-section">' +
      '<button class="btn small danger" data-action="del-node" style="width:100%">删除所选节点</button>' +
      '</div>';
  }

  function renderNodeInspector(node) {
    let html = '';
    html += '<div class="insp-head"><span class="insp-title">' +
      Utils.escapeHtml(TYPE_LABEL[node.type] || node.type) +
      '</span><span class="insp-badge">' + Math.round(node.w) + ' × ' + Math.round(node.h) + '</span></div>';

    html += '<div class="insp-section"><div class="insp-label">标题</div>' +
      '<input class="insp-input" data-field="title" value="' +
      Utils.escapeHtml(node.title) + '" placeholder="输入标题"></div>';

    html += '<div class="insp-section"><div class="insp-label">颜色</div><div class="swatches">' +
      Store.PALETTE.map(c =>
        '<div class="swatch' + (c === node.color ? ' on' : '') +
        '" data-color="' + c + '" style="background:' + c + '"></div>'
      ).join('') + '</div></div>';

    if (node.type === 'comment') {
      html += '<div class="insp-section"><div class="insp-label">正文</div>' +
        '<textarea class="insp-input insp-textarea" data-field="comment-text" ' +
        'placeholder="输入注释内容，可换行">' +
        Utils.escapeHtml(node.data.text || '') + '</textarea></div>';
    }

    if (node.type === 'class') {
      html += '<div class="insp-section"><div class="insp-label">构造型</div>' +
        '<input class="insp-input" data-field="stereotype" value="' +
        Utils.escapeHtml(node.data.stereotype || '') + '" placeholder="interface / abstract / enum"></div>';

      html += memberSection('attr', '属性', node.data.attributes || []);
      html += memberSection('method', '方法', node.data.methods || []);
    }

    if (node.type === 'topic' || node.type === 'branch') {
      if (Store.hasChildren(node.id)) {
        html += '<div class="insp-section"><div class="insp-label">折叠</div>' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2)">' +
          '<input type="checkbox" data-field="collapsed"' + (node.collapsed ? ' checked' : '') + '>' +
          '折叠子节点</label></div>';
      } else {
        html += '<div class="insp-section"><div class="insp-note">按 Tab 可为此节点新建子节点，' +
          '节点右侧圆点拖出即可连线。</div></div>';
      }
    }

    html += '<div class="insp-section" style="margin-top:18px">' +
      '<button class="btn small danger" data-action="del-node" style="width:100%">删除节点</button></div>';

    inspectorEl.innerHTML = html;
  }

  function memberSection(kind, label, list) {
    const isAttr = kind === 'attr';
    let html = '<div class="insp-section"><div class="insp-label">' + label + '</div>';
    if (!list.length) {
      html += '<div class="member-empty">暂无</div>';
    } else {
      html += '<div class="member-list">';
      list.forEach((m, i) => {
        html += '<div class="member-row">';
        html += '<select class="vis" data-member="' + kind + '" data-index="' + i + '" data-prop="vis">' +
          ['+', '-', '#', '~'].map(v =>
            '<option' + (m.vis === v ? ' selected' : '') + '>' + v + '</option>'
          ).join('') + '</select>';
        html += '<input class="name" data-member="' + kind + '" data-index="' + i +
          '" data-prop="name" value="' + Utils.escapeHtml(m.name || '') + '" placeholder="名称">';
        if (isAttr) {
          html += '<input class="type" data-member="' + kind + '" data-index="' + i +
            '" data-prop="type" value="' + Utils.escapeHtml(m.type || '') + '" placeholder="类型">';
        } else {
          html += '<input class="type" data-member="' + kind + '" data-index="' + i +
            '" data-prop="params" value="' + Utils.escapeHtml(m.params || '') + '" placeholder="参数">';
          html += '<input class="type" data-member="' + kind + '" data-index="' + i +
            '" data-prop="ret" value="' + Utils.escapeHtml(m.ret || '') + '" placeholder="返回">';
        }
        html += '<button class="del" data-action="del-member" data-kind="' + kind +
          '" data-index="' + i + '">×</button>';
        html += '</div>';
      });
      html += '</div>';
    }
    html += '<button class="btn small" data-action="' + (isAttr ? 'add-attr' : 'add-method') +
      '" style="width:100%">+ 添加' + label + '</button></div>';
    return html;
  }

  function renderEdgeInspector(edge) {
    const kindMeta = EDGE_KINDS.find(k => k[0] === edge.kind) || ['', edge.kind, ''];

    let html = '<div class="insp-head"><span class="insp-title">连线</span>' +
      '<span class="insp-badge">' + kindMeta[1] + '</span></div>';

    html += '<div class="insp-section"><div class="insp-label">关系类型</div>' +
      '<select class="insp-select" data-field="edge-kind">' +
      EDGE_KINDS.map(k =>
        '<option value="' + k[0] + '"' + (edge.kind === k[0] ? ' selected' : '') + '>' +
        k[1] + ' — ' + k[2] + '</option>'
      ).join('') + '</select></div>';

    html += '<div class="insp-section"><div class="insp-label">标签</div>' +
      '<input class="insp-input" data-field="edge-label" value="' +
      Utils.escapeHtml(edge.label || '') + '" placeholder="可选，如 owns"></div>';

    const lineStyle = (edge.style && edge.style.line) || Store.state.settings.edgeStyle;
    html += '<div class="insp-section"><div class="insp-label">走线</div>' +
      '<select class="insp-select" data-field="edge-line">' +
      '<option value="bezier"' + (lineStyle === 'bezier' ? ' selected' : '') + '>贝塞尔曲线</option>' +
      '<option value="ortho"' + (lineStyle === 'ortho' ? ' selected' : '') + '>正交折线</option>' +
      '</select></div>';

    html += '<div class="insp-section" style="margin-top:18px">' +
      '<button class="btn small danger" data-action="del-edge" style="width:100%">删除连线</button></div>';

    inspectorEl.innerHTML = html;
  }

  // ---------------- 状态栏 ----------------

  function renderStatus() {
    if (!statusEls) return;
    const s = Store.state;
    const selCount = s.selection.nodes.size + s.selection.edges.size;

    statusEls.nodes.textContent = s.nodes.length + ' 节点';
    statusEls.edges.textContent = s.edges.length + ' 连线';
    statusEls.sel.textContent = selCount ? '选中 ' + selCount : '未选中';
    statusEls.zoom.textContent = Math.round(s.view.zoom * 100) + '%';

    document.getElementById('btnUndo').disabled = !Store.canUndo();
    document.getElementById('btnRedo').disabled = !Store.canRedo();

    if (emptyStateEl) emptyStateEl.hidden = s.nodes.length > 0;
  }

  function renderPos(worldX, worldY) {
    if (!statusEls) return;
    statusEls.pos.textContent = Math.round(worldX) + ', ' + Math.round(worldY);
  }

  function onChange(reason) {
    if (reason === 'selection' || reason === 'restore') {
      renderInspector();
    }
    renderStatus();
  }

  return {
    init, onChange, renderInspector, renderStatus, renderPos,
    showContextMenu, hideContextMenu, isContextMenuOpen,
    scheduleSave, setStatusSaved, toast, setTab, createNodeAt
  };
})();
