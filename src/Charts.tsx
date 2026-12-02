import { axisRange, donutArcs, shortNumber, topSlices } from "./chartMath";
import type { Slice } from "./chartMath";

// Colours chosen to stay apart for the common kinds of colour blindness and to read on white; the numbers are always printed too.
export const PALETTE = ["#188c79", "#5277c6", "#d9a441", "#d66c5e", "#8a6fb5", "#3aa0b5", "#8c9aa8"];
export type Series = { name: string; color: string; values: number[]; negativeColor?: string };

/** Grouped column chart. Every column has its value in a hover title; the chart itself is described for screen readers. */
export function ColumnChart({ title, labels, series, money, height = 220 }: { title: string; labels: string[]; series: Series[]; money: (n: number) => string; height?: number }) {
  const W = 760, left = 52, right = 10, top = 10, bottom = 34, innerW = W - left - right, innerH = height - top - bottom;
  const all = series.flatMap(s => s.values), ax = axisRange(all), range = ax.hi - ax.lo || 1;
  const y = (v: number) => top + innerH - ((v - ax.lo) / range) * innerH, y0 = y(0);
  const group = innerW / Math.max(1, labels.length), bw = Math.max(3, Math.min(34, (group * 0.74) / series.length)), every = Math.ceil(labels.length / 12);
  if (!labels.length || all.every(v => v === 0)) return <p style={{ fontSize: 12, color: "#8995a3" }}>Nothing to chart yet.</p>;
  return <figure style={{ margin: "6px 0 12px" }}>
    <svg viewBox={`0 0 ${W} ${height}`} width="100%" role="img" aria-label={`${title}. ${series.map(s => `${s.name}: ${s.values.map((v, i) => `${labels[i]} ${money(v)}`).join(", ")}`).join(". ")}`} style={{ maxWidth: W, display: "block" }}>
      {ax.ticks.map(t => <g key={t}><line x1={left} x2={W - right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#9aa7b5" : "#e8edf2"} /><text x={left - 6} y={y(t) + 3} fontSize="10" textAnchor="end" fill="#6b7a8c">{shortNumber(t)}</text></g>)}
      {labels.map((l, i) => {
        const gx = left + i * group + (group - bw * series.length) / 2;
        return <g key={i}>{series.map((s, k) => { const v = s.values[i] ?? 0, top_ = Math.min(y(v), y0), h = Math.max(1, Math.abs(y(v) - y0));
          return <rect key={k} x={gx + k * bw} y={top_} width={bw - 1} height={h} rx={2} fill={v < 0 && s.negativeColor ? s.negativeColor : s.color}><title>{`${l} · ${s.name}: ${money(v)}`}</title></rect>; })}
          {i % every === 0 && <text x={left + i * group + group / 2} y={height - 14} fontSize="10" textAnchor="middle" fill="#6b7a8c">{l.length > 9 ? l.slice(0, 8) + "…" : l}</text>}</g>;
      })}
    </svg>
    {series.length > 1 || series[0]?.name ? <figcaption style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11, color: "#59697a", marginTop: 4 }}>{series.map(s => <span key={s.name} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><i style={{ width: 10, height: 10, borderRadius: 2, background: s.color, display: "inline-block" }} />{s.name}</span>)}{series.some(s => s.negativeColor) && <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><i style={{ width: 10, height: 10, borderRadius: 2, background: series.find(s => s.negativeColor)!.negativeColor, display: "inline-block" }} />Below zero</span>}</figcaption> : null}
  </figure>;
}

/** Donut chart with a legend that carries the amounts and percentages (colour alone never carries the meaning). */
export function PieChart({ title, slices, money, max = 6, unit }: { title: string; slices: Slice[]; money?: (n: number) => string; max?: number; unit?: string }) {
  const use = topSlices(slices, max).map((s, i) => ({ ...s, color: s.color ?? PALETTE[i % PALETTE.length] })), arcs = donutArcs(use, 80, 80, 74, 44), total = use.reduce((a, s) => a + s.value, 0);
  if (!arcs.length) return <p style={{ fontSize: 12, color: "#8995a3" }}>Nothing to chart yet.</p>;
  const fmt = money ?? ((n: number) => String(n));
  return <figure style={{ margin: "6px 0 12px", display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
    <svg viewBox="0 0 160 160" width={160} height={160} role="img" aria-label={`${title}. ${use.map(s => `${s.label} ${fmt(s.value)}`).join(", ")}`}>
      {arcs.map((a, i) => <path key={i} d={a.path} fill={use[i].color} fillRule="evenodd" stroke="#fff" strokeWidth={1.5}><title>{`${a.slice.label}: ${fmt(a.slice.value)} (${a.pct}%)`}</title></path>)}
      <text x="80" y="76" textAnchor="middle" fontSize="11" fill="#6b7a8c">{unit ?? "Total"}</text><text x="80" y="94" textAnchor="middle" fontSize="13" fontWeight="700" fill="#172334">{money ? shortNumber(total) : total}</text>
    </svg>
    <ul style={{ listStyle: "none", margin: 0, padding: 0, fontSize: 12, display: "grid", gap: 5, minWidth: 190 }}>{use.map((s, i) => <li key={i} style={{ display: "flex", gap: 8, alignItems: "center" }}><i style={{ width: 10, height: 10, borderRadius: 2, background: s.color, flex: "none" }} /><span style={{ flex: 1 }}>{s.label}</span><b style={{ minWidth: 96, textAlign: "right" }}>{fmt(s.value)}</b><span style={{ color: "#6b7a8c", width: 44, textAlign: "right" }}>{arcs[i].pct}%</span></li>)}</ul>
  </figure>;
}
