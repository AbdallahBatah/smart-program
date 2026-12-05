// رسم بياني تفاعلي بلا مكتبات: أعمدة وخطوط، وعند التأشير يظهر التاريخ وقيمة كل سلسلة.
import { h } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, v);
  el.append(...children.filter(Boolean));
  return el;
};
export const CHART_COLORS = ['#0f766e', '#d97706', '#2563eb', '#be123c', '#7c3aed', '#4d7c0f'];
const short = (n) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n * 100) / 100));

// series: [{ name, values: [], type: 'bar' | 'line', format?: (v) => string, axis?: 'right' }]
export function chart({ labels, series, height = 240, format = (v) => v.toLocaleString('en'), title = '' }) {
  const W = 760;
  const H = height;
  const pad = { l: 46, r: 46, t: 12, b: 28 };
  const n = labels.length;
  const box = h('div', { class: 'chart' });
  if (!n) { box.append(h('p', { class: 'muted' }, 'لا بيانات للرسم في هذه الفترة.')); return box; }
  const shown = series.map((s, i) => ({ ...s, color: s.color || CHART_COLORS[i % CHART_COLORS.length], on: true }));
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const holder = h('div', { class: 'chart-plot' });
  const legend = h('div', { class: 'chart-legend' });

  function draw() {
    const active = shown.filter((s) => s.on);
    const scale = (axis) => {
      const vals = active.filter((s) => (s.axis || 'left') === axis).flatMap((s) => s.values);
      const max = Math.max(1, ...vals);
      const min = Math.min(0, ...vals);
      return { min, max, y: (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - min) / (max - min || 1)) };
    };
    const left = scale('left');
    const right = scale('right');
    const hasRight = active.some((s) => s.axis === 'right');
    const step = (W - pad.l - pad.r) / n;
    const x = (i) => pad.l + step * (i + 0.5);
    const bars = active.filter((s) => s.type !== 'line');
    const bw = Math.max(2, Math.min(34, (step * 0.72) / Math.max(1, bars.length)));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': title || 'رسم بياني' });
    for (let g = 0; g <= 4; g++) {
      const v = left.min + ((left.max - left.min) * g) / 4;
      const y = left.y(v);
      root.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: 'chart-grid' }), svg('text', { x: pad.l - 6, y: y + 4, class: 'chart-axis', 'text-anchor': 'end' }, document.createTextNode(short(v))));
      if (hasRight) root.append(svg('text', { x: W - pad.r + 6, y: y + 4, class: 'chart-axis' }, document.createTextNode(short(right.min + ((right.max - right.min) * g) / 4))));
    }
    const every = Math.ceil(n / 12);
    labels.forEach((l, i) => { if (i % every === 0) root.append(svg('text', { x: x(i), y: H - 8, class: 'chart-axis', 'text-anchor': 'middle' }, document.createTextNode(l))); });
    const marker = svg('rect', { x: 0, y: pad.t, width: step, height: H - pad.t - pad.b, class: 'chart-marker', visibility: 'hidden' });
    root.append(marker);
    bars.forEach((s, bi) => {
      const sc = s.axis === 'right' ? right : left;
      s.values.forEach((v, i) => {
        const y0 = sc.y(0);
        const y1 = sc.y(v);
        root.append(svg('rect', { x: x(i) - (bw * bars.length) / 2 + bi * bw, y: Math.min(y0, y1), width: Math.max(1, bw - 1), height: Math.max(1, Math.abs(y0 - y1)), fill: s.color, rx: 2 }));
      });
    });
    for (const s of active.filter((q) => q.type === 'line')) {
      const sc = s.axis === 'right' ? right : left;
      root.append(svg('polyline', { points: s.values.map((v, i) => `${x(i)},${sc.y(v)}`).join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
      s.values.forEach((v, i) => root.append(svg('circle', { cx: x(i), cy: sc.y(v), r: n > 40 ? 1.5 : 3, fill: s.color })));
    }
    const show = (clientX) => {
      const r = root.getBoundingClientRect();
      const px = ((clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.floor((px - pad.l) / step)));
      marker.setAttribute('x', pad.l + step * i);
      marker.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.replaceChildren(h('b', { class: 'num' }, labels[i]), ...active.map((s) => h('div', {}, h('i', { style: `background:${s.color}` }), `${s.name}: `, h('span', { class: 'num' }, (s.format || format)(s.values[i] || 0)))));
      const rel = ((pad.l + step * (i + 0.5)) / W) * 100;
      tip.style.insetInlineStart = 'auto';
      tip.style.left = `${Math.max(8, Math.min(72, rel))}%`;
    };
    root.addEventListener('mousemove', (e) => show(e.clientX));
    root.addEventListener('touchstart', (e) => show(e.touches[0].clientX), { passive: true });
    root.addEventListener('touchmove', (e) => show(e.touches[0].clientX), { passive: true });
    root.addEventListener('mouseleave', () => { tip.hidden = true; marker.setAttribute('visibility', 'hidden'); });
    holder.replaceChildren(root, tip);
    // وسيلة الإيضاح: الضغط على سلسلة يخفيها أو يظهرها.
    legend.replaceChildren(...shown.map((s) => h('button', { type: 'button', class: `chart-key ${s.on ? '' : 'off'}`, title: 'إظهار أو إخفاء', onclick: () => { s.on = !s.on || shown.filter((q) => q.on).length === 0; draw(); } },
      h('i', { style: `background:${s.color}` }), s.name)));
  }
  draw();
  if (title) box.append(h('h4', { class: 'chart-title' }, title));
  box.append(legend, holder);
  return box;
}

// أعمدة أفقية مرتبة (للأكثر مبيعاً وطرق الدفع)، مع القيمة ونسبتها.
export function barList(rows, { format = (v) => v.toLocaleString('en'), onPick = null } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((s, r) => s + r.value, 0) || 1;
  return h('div', { class: 'barlist' }, ...rows.map((r, i) => h('div', { class: 'barlist-row', title: `${r.label}: ${format(r.value)} (${((r.value * 100) / total).toFixed(1)}%)` },
    onPick ? h('button', { class: 'link ltr', type: 'button', onclick: () => onPick(r) }, r.label) : h('span', { class: 'ltr' }, r.label),
    h('div', { class: 'barlist-track' }, h('div', { class: 'barlist-fill', style: `width:${Math.max(1, (r.value * 100) / max)}%;background:${CHART_COLORS[i % CHART_COLORS.length]}` })),
    h('b', { class: 'num' }, format(r.value)))));
}
