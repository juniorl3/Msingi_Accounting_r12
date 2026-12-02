import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { downloadCsv } from "./ui";
import { cleanText, countText, exportRows, matchesQuery, safeFileName, toExcelHtml, toPrintHtml } from "./tableExport";
import type { Grid } from "./tableExport";

// One filter / export toolbar for every report table in the app. Each table that has a header gets a bar above it: filter the rows, export what is
// showing to CSV or Excel, or print it. The bar is added to the page after React draws it and is rebuilt whenever the table changes.
const barTable = new WeakMap<HTMLElement, HTMLTableElement>();
const queryOf = new WeakMap<HTMLElement, string>();
const today = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const isNote = (tr: HTMLTableRowElement) => tr.cells.length === 1 && tr.cells[0].colSpan > 1; // "No rows yet" lines

function gridOf(table: HTMLTableElement): Grid {
  const head = table.tHead?.rows[table.tHead.rows.length - 1], keep = [...(head?.cells ?? [])].map(c => cleanText(c.textContent ?? "") !== ""); // action columns have no heading
  const pick = (tr: HTMLTableRowElement) => [...tr.cells].filter((_, i) => keep[i] ?? true).map(c => cleanText(c.textContent ?? ""));
  const body = [...(table.tBodies[0]?.rows ?? [])].filter(tr => !isNote(tr) && tr.style.display !== "none").map(pick);
  return { headers: pick(head!), rows: body, footers: [...(table.tFoot?.rows ?? [])].filter(tr => !isNote(tr)).map(pick) };
}
const titleOf = (table: HTMLTableElement, page: string) => cleanText(table.closest("section,.panel")?.querySelector("h3")?.textContent ?? "") || page;

function printGrid(title: string, subtitle: string, g: Grid) {
  document.getElementById("receipt-print")?.remove();
  const host = document.createElement("div"); host.id = "receipt-print"; host.innerHTML = toPrintHtml(title, subtitle, g); document.body.appendChild(host);
  const done = () => { host.remove(); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done); window.setTimeout(done, 120000); window.setTimeout(() => window.print(), 60);
}
function saveExcel(name: string, html: string) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + html], { type: "application/vnd.ms-excel;charset=utf-8" })); a.download = name; a.style.display = "none";
  document.body.appendChild(a); a.click(); setTimeout(() => { a.remove(); URL.revokeObjectURL(a.href); }, 15000);
  try { window.dispatchEvent(new CustomEvent("msingi:notice", { detail: `Saved ${name}. Look in your Downloads folder.` })); } catch { /* no window */ }
}

function applyFilter(bar: HTMLElement) {
  const table = barTable.get(bar); if (!table) return;
  const q = queryOf.get(bar) ?? "", rows = [...(table.tBodies[0]?.rows ?? [])].filter(tr => !isNote(tr));
  let shown = 0; for (const tr of rows) { const ok = matchesQuery(tr.textContent ?? "", q); tr.style.display = ok ? "" : "none"; if (ok) shown++; }
  const c = bar.querySelector(".rt-count"); if (c) c.textContent = rows.length ? countText(shown, rows.length) : "";
}
function makeBar(table: HTMLTableElement, page: string): HTMLElement {
  const bar = document.createElement("div"); bar.className = "rt-bar"; bar.setAttribute("role", "search");
  bar.innerHTML = `<input type="search" class="rt-q" placeholder="Filter these rows" aria-label="Filter rows"><span class="rt-count" aria-live="polite"></span><span class="rt-gap"></span><button type="button" class="secondary rt-csv">Export CSV</button><button type="button" class="secondary rt-xls">Export Excel</button><button type="button" class="secondary rt-print">Print</button>`;
  barTable.set(bar, table); queryOf.set(bar, "");
  const t = () => barTable.get(bar)!, title = () => titleOf(t(), page), sub = () => { const q = queryOf.get(bar) ?? ""; return `${page} · ${today()}${q ? ` · filtered by "${q}"` : ""}`; };
  (bar.querySelector(".rt-q") as HTMLInputElement).addEventListener("input", e => { queryOf.set(bar, (e.target as HTMLInputElement).value); applyFilter(bar); });
  bar.querySelector(".rt-csv")!.addEventListener("click", () => { const g = gridOf(t()); downloadCsv(safeFileName(title(), "csv", today()), exportRows(g)); });
  bar.querySelector(".rt-xls")!.addEventListener("click", () => { const g = gridOf(t()); saveExcel(safeFileName(title(), "xls", today()), toExcelHtml(title(), g)); });
  bar.querySelector(".rt-print")!.addEventListener("click", () => printGrid(title(), sub(), gridOf(t())));
  return bar;
}
export function enhance(root: HTMLElement, page: string) {
  const live = new Set<HTMLElement>();
  for (const table of root.querySelectorAll("table")) {
    if (!table.tHead || table.closest(".modal,[data-notools]") || !table.tBodies[0]) continue;
    const host = (table.closest(".table-wrap") as HTMLElement | null) ?? table, prev = host.previousElementSibling as HTMLElement | null;
    let bar = prev?.classList.contains("rt-bar") ? prev : null;
    if (!bar) { bar = makeBar(table, page); host.parentElement!.insertBefore(bar, host); } else barTable.set(bar, table);
    live.add(bar); applyFilter(bar);
  }
  for (const bar of root.querySelectorAll<HTMLElement>(".rt-bar")) if (!live.has(bar)) bar.remove(); // its table is gone
}

/** Adds the bars now and keeps them in step as React redraws the tables. Returns a function that removes everything it added. */
export function watch(root: HTMLElement, page: string): () => void {
  const run = () => enhance(root, page); run();
  const mo = new MutationObserver(() => { mo.disconnect(); run(); mo.observe(root, { childList: true, subtree: true }); });
  mo.observe(root, { childList: true, subtree: true });
  return () => { mo.disconnect(); root.querySelectorAll(".rt-bar").forEach(b => b.remove()); root.querySelectorAll<HTMLElement>("tr").forEach(r => { r.style.display = ""; }); };
}

export default function ReportTools({ page, skip, className, children }: { page: string; skip?: boolean; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const root = ref.current; if (!root || skip) return; return watch(root, page); }, [page, skip]);
  return <div ref={ref} className={className}>{children}</div>;
}
