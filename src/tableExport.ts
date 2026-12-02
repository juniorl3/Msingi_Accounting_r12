// Turning a report table into rows for filtering, CSV, Excel and printing. Pure: no DOM, no React.
export type Grid = { headers: string[]; rows: string[][]; footers: string[][] };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
export { clean as cleanText };
/** "TSh 2,500" -> 2500, "(1,200)" -> -1200, "-3.5" -> -3.5. Anything else (dates, names, "12%", "—") stays text, so Excel gets real numbers and nothing is mangled. */
export function parseAmount(text: string): number | string {
  const t = clean(text).replace(/^TSh\s*/i, "").replace(/,/g, "");
  if (/^-?\d+(\.\d+)?$/.test(t)) { const n = Number(t); return Number.isSafeInteger(n) || !Number.isInteger(n) ? n : text; }
  const m = /^\((\d+(\.\d+)?)\)$/.exec(t); return m ? -Number(m[1]) : text;
}
/** Every word the person typed must appear somewhere in the row (any order, any case). */
export function matchesQuery(rowText: string, query: string): boolean {
  const words = clean(query).toLowerCase().split(" ").filter(Boolean), hay = rowText.toLowerCase();
  return words.every(w => hay.includes(w));
}
export const countText = (shown: number, total: number) => (shown === total ? `${total} row${total === 1 ? "" : "s"}` : `${shown} of ${total} rows`);
export const safeFileName = (title: string, ext: string, date: string) => `${clean(title).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report"}-${date}.${ext}`;

/** Rows for a CSV or Excel file: numbers become numbers. */
export function exportRows(g: Grid): Array<Array<string | number>> {
  const conv = (r: string[]) => r.map(parseAmount);
  return [g.headers, ...g.rows.map(conv), ...g.footers.map(conv)];
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** An HTML table that Excel opens as a spreadsheet (saved with an .xls name). */
export function toExcelHtml(title: string, g: Grid): string {
  const row = (cells: Array<string | number>, tag: "td" | "th") => `<tr>${cells.map(c => `<${tag}${typeof c === "number" ? ' x:num' : ""}>${esc(String(c))}</${tag}>`).join("")}</tr>`;
  const rows = exportRows(g);
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body><table border="1">${row(rows[0], "th")}${rows.slice(1).map(r => row(r, "td")).join("")}</table></body></html>`;
}
/** A printable page body (A4): title, optional line under it, the table. */
export function toPrintHtml(title: string, subtitle: string, g: Grid): string {
  const tr = (cells: string[], tag: "td" | "th", bold = false) => `<tr>${cells.map(c => `<${tag}${bold ? ' class="t"' : ""}>${esc(c)}</${tag}>`).join("")}</tr>`;
  return `<style>@page{size:A4;margin:12mm}#report-print{font-family:-apple-system,Segoe UI,sans-serif;color:#111}#report-print h1{font-size:17px;margin:0 0 2px}#report-print p{font-size:11px;color:#555;margin:0 0 10px}#report-print table{border-collapse:collapse;width:100%;font-size:10.5px}#report-print th,#report-print td{border-bottom:1px solid #ccc;padding:4px 6px;text-align:left}#report-print th{background:#f1f3f5;font-size:9.5px;letter-spacing:.04em}#report-print .t{font-weight:700}</style>`
    + `<div id="report-print"><h1>${esc(title)}</h1><p>${esc(subtitle)}</p><table><thead>${tr(g.headers, "th")}</thead><tbody>${g.rows.map(r => tr(r, "td")).join("")}${g.footers.map(r => tr(r, "td", true)).join("")}</tbody></table></div>`;
}
