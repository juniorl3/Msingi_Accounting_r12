// Geometry for the charts. Pure: no React, no DOM.
/** A round upper bound for an axis, and evenly spaced tick values from `lo` to `hi`. Handles all-negative and mixed data. */
export function axisRange(values: number[], ticks = 4): { lo: number; hi: number; ticks: number[] } {
  const mx = Math.max(0, ...values), mn = Math.min(0, ...values);
  if (mx === 0 && mn === 0) return { lo: 0, hi: 1, ticks: [0, 1] };
  const span = mx - mn, rough = span / ticks, mag = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= rough) ?? 10 * mag;
  const lo = Math.floor(mn / step) * step, hi = Math.ceil(mx / step) * step, out: number[] = [];
  for (let v = lo; v <= hi + step / 1000; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks: out };
}
/** Compact money label for an axis: 1,200,000 -> 1.2M. */
export function shortNumber(n: number): string {
  const a = Math.abs(n), s = n < 0 ? "-" : "";
  if (a >= 1e9) return `${s}${+(a / 1e9).toFixed(1)}B`; if (a >= 1e6) return `${s}${+(a / 1e6).toFixed(1)}M`; if (a >= 1e3) return `${s}${+(a / 1e3).toFixed(1)}K`;
  return `${s}${Math.round(a)}`;
}
export type Slice = { label: string; value: number; color?: string };
/** Keeps the biggest `max` slices and folds the rest into "Other". Zero and negative slices are dropped. */
export function topSlices(slices: Slice[], max = 6): Slice[] {
  const pos = slices.filter(s => s.value > 0).sort((a, b) => b.value - a.value);
  if (pos.length <= max) return pos;
  return [...pos.slice(0, max - 1), { label: "Other", value: pos.slice(max - 1).reduce((a, s) => a + s.value, 0) }];
}
/** Donut segments as SVG arc paths. One slice is drawn as a full ring. Angles start at 12 o'clock and run clockwise. */
export function donutArcs(slices: Slice[], cx: number, cy: number, r: number, inner: number): Array<{ path: string; pct: number; slice: Slice }> {
  const total = slices.reduce((a, s) => a + s.value, 0); if (total <= 0) return [];
  const pt = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)].map(n => +n.toFixed(2));
  let acc = 0;
  return slices.map(s => {
    const a0 = (acc / total) * 2 * Math.PI, a1 = ((acc + s.value) / total) * 2 * Math.PI; acc += s.value;
    const pct = Math.round((s.value / total) * 1000) / 10;
    if (s.value >= total) { const ring = (rad: number, sweep: number) => `M${cx},${cy - rad}A${rad},${rad} 0 1 ${sweep} ${cx},${cy + rad}A${rad},${rad} 0 1 ${sweep} ${cx},${cy - rad}`; return { path: `${ring(r, 1)}${ring(inner, 0)}Z`, pct, slice: s }; }
    const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a1), [x2, y2] = pt(inner, a1), [x3, y3] = pt(inner, a0), large = a1 - a0 > Math.PI ? 1 : 0;
    return { path: `M${x0},${y0}A${r},${r} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${inner},${inner} 0 ${large} 0 ${x3},${y3}Z`, pct, slice: s };
  });
}
