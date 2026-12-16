(function () {
  function documentFits() {
    const wrap = document.getElementById('canvasWrap');
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    const zoom = Store.state.view.zoom;
    return Store.state.nodes.every(n => {
      const p = Renderer.worldToScreen(n.x, n.y);
      return p.x >= -16 && p.y >= -16 &&
        p.x + n.w * zoom <= cw + 16 && p.y + n.h * zoom <= ch + 16;
    });
  }

  function boot() {
    Theme.init();

    Renderer.init(document.getElementById('canvas'));
    Interaction.init(document.getElementById('canvas'));
    UI.init();

    Store.onChange(function (reason) {
      UI.onChange(reason);
      Renderer.requestDraw();
      if (reason === 'data' || reason === 'restore' || reason === 'selection') {
        UI.scheduleSave();
      }
    });

    const saved = IO.loadAutosave();
    if (saved && saved.nodes && saved.nodes.length) {
      Store.load(saved);
      UI.setStatusSaved(true);
    } else {
      Store.createSample('mind');
      Layout.fitView();
      UI.setStatusSaved(true);
    }

    // 窄屏或从大屏恢复的视图可能放不下全部内容，必要时自动适应一次
    if (!documentFits() || window.innerWidth < 720) {
      Layout.fitView(28);
    }

    // 按文档内容自动落到对应分类页
    const nodes = Store.state.nodes;
    const hasUml = nodes.some(n => n.type === 'class');
    const hasMind = nodes.some(n => n.type === 'topic' || n.type === 'branch');
    UI.setTab(hasUml && !hasMind ? 'uml' : 'mind');

    UI.renderInspector();
    UI.renderStatus();
    Renderer.requestDraw();

    window.addEventListener('orientationchange', () => {
      setTimeout(() => Layout.fitView(28), 150);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
