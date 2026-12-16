const FONT_UI = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = 'Consolas, "SF Mono", "Courier New", monospace';
const FONT_NODE = '600 14px ' + FONT_UI;
const FONT_BRANCH = '500 14px ' + FONT_UI;
const FONT_COMMENT = '13px ' + FONT_UI;

// 离屏度量上下文：布局阶段（没有绘制上下文时）也能算文字尺寸
const _measureCtx = document.createElement('canvas').getContext('2d');

function _measure(text, font) {
  _measureCtx.font = font;
  return _measureCtx.measureText(String(text)).width;
}

// 汉字与全角标点逐字断行，拉丁文按词断行
const TOKEN_RE = /[\u2E80-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]|[^\s\u2E80-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]+|\s+/g;

function _wrap(text, maxW, font) {
  const src = String(text == null ? '' : text);
  if (!src) return [''];
  if (!(maxW > 0)) return [src];

  const lines = [];
  for (const para of src.split('\n')) {
    if (para === '') { lines.push(''); continue; }

    const tokens = para.match(TOKEN_RE) || [para];
    let line = '';
    for (const tk of tokens) {
      const test = line + tk;
      if (line !== '' && _measure(test, font) > maxW) {
        lines.push(line.replace(/\s+$/, ''));
        line = /^\s+$/.test(tk) ? '' : tk;
      } else {
        line = test;
      }
    }

    // 单个 token 超长（长英文单词 / URL）时硬切
    if (line && _measure(line, font) > maxW) {
      let rest = line;
      while (rest && _measure(rest, font) > maxW) {
        let cut = rest.length - 1;
        while (cut > 1 && _measure(rest.slice(0, cut), font) > maxW) cut--;
        if (cut < 1) cut = 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }

    lines.push(line);
  }
  return lines.length ? lines : [''];
}

const Utils = {
  FONT_UI,
  FONT_MONO,
  FONT_NODE,
  FONT_BRANCH,
  FONT_COMMENT,

  uid(prefix) {
    return (prefix || 'n') + '_' +
      Math.random().toString(36).slice(2, 7) +
      Date.now().toString(36).slice(-4);
  },
  clamp(v, a, b) { return v < a ? a : (v > b ? b : v); },
  dist(x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
  },
  deepClone(o) { return JSON.parse(JSON.stringify(o)); },
  roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  },
  pointInRect(px, py, x, y, w, h) {
    return px >= x && px <= x + w && py >= y && py <= y + h;
  },
  segDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return this.dist(px, py, x1, y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = this.clamp(t, 0, 1);
    return this.dist(px, py, x1 + t * dx, y1 + t * dy);
  },
  cubicAt(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    return {
      x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
      y: a * p0.y + b * p1.y + c * p2.y + d * p3.y
    };
  },
  escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  },
  // '#6366f1' + 0.12 → 'rgba(99, 102, 241, 0.12)'
  alpha(hex, a) {
    let h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length !== 6 || /[^0-9a-f]/i.test(h)) return 'rgba(99, 102, 241, ' + a + ')';
    const n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + a + ')';
  },
  nowISO() { return new Date().toISOString(); },
  measure(text, font) { return _measure(text, font); },
  wrap(text, maxW, font) { return _wrap(text, maxW, font); },
  ellipsize(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let t = String(text);
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) {
      t = t.slice(0, -1);
    }
    return t + '…';
  }
};
