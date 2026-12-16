// 画布主题令牌。DOM 层配色由 CSS 的 [data-theme] 负责，这里只服务 Canvas。
const Theme = (() => {
  const STORAGE_KEY = 'uml-mindmap-theme';

  const CANVAS = {
    light: {
      canvasBg: '#fbfbfd',
      grid: '#dfe4ec',
      nodeFill: '#ffffff',
      border: '#e4e8ef',
      borderStrong: '#cdd5e0',
      text: '#0f172a',
      textDim: '#667085',
      textMuted: '#98a2b3',
      accent: '#5b5bd6',
      accentSoft: 'rgba(91, 91, 214, 0.12)',
      edge: '#c4cbd8',
      edgeHover: '#8b95a6',
      shadow: 'rgba(16, 24, 40, 0.10)',
      shadowSel: 'rgba(91, 91, 214, 0.30)',
      tintAlpha: 0.07,
      commentBg: '#fffaf0',
      commentBorder: '#f0dcb0',
      commentHeader: '#fdf1d8',
      commentTitle: '#96690f',
      commentText: '#7a5a17',
      classDivider: '#edf0f5',
      classMono: '#475467',
      classEmpty: '#a8b0bd',
      foldBg: '#ffffff',
      foldStroke: '#d5dae3',
      portFill: '#ffffff',
      portStroke: '#b6bfcc',
      labelBg: '#fbfbfd',
      hollow: '#fbfbfd'
    },
    dark: {
      canvasBg: '#111419',
      grid: '#242a33',
      nodeFill: '#1b1f26',
      border: '#2a303a',
      borderStrong: '#3c4552',
      text: '#e8ecf2',
      textDim: '#9aa4b2',
      textMuted: '#6b7482',
      accent: '#8b8bf7',
      accentSoft: 'rgba(139, 139, 247, 0.18)',
      edge: '#454e5e',
      edgeHover: '#78849a',
      shadow: 'rgba(0, 0, 0, 0.45)',
      shadowSel: 'rgba(139, 139, 247, 0.40)',
      tintAlpha: 0.20,
      commentBg: '#241f14',
      commentBorder: '#4a3d1e',
      commentHeader: '#2d2617',
      commentTitle: '#e0b978',
      commentText: '#c9b48a',
      classDivider: '#262c35',
      classMono: '#9aa4b2',
      classEmpty: '#5c6675',
      foldBg: '#1b1f26',
      foldStroke: '#3c4552',
      portFill: '#1b1f26',
      portStroke: '#4a5260',
      labelBg: '#111419',
      hollow: '#111419'
    }
  };

  let name = 'light';
  let colors = CANVAS.light;

  function init() {
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (err) { /* 隐私模式 */ }
    if (!saved) {
      const prefersDark = window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      saved = prefersDark ? 'dark' : 'light';
    }
    set(saved === 'dark' ? 'dark' : 'light', true);
  }

  function set(next, silent) {
    name = CANVAS[next] ? next : 'light';
    colors = CANVAS[name];
    document.documentElement.setAttribute('data-theme', name);
    try { localStorage.setItem(STORAGE_KEY, name); } catch (err) { /* 忽略 */ }
    if (!silent) {
      window.dispatchEvent(new CustomEvent('themechange', { detail: name }));
    }
  }

  function toggle() {
    set(name === 'light' ? 'dark' : 'light');
    return name;
  }

  return {
    init, set, toggle, CANVAS,
    get name() { return name; },
    get colors() { return colors; }
  };
})();
