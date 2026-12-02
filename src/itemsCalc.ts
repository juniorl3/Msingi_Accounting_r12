// Pure helpers for items and stock. No imports: easy to test.
// Quantities are whole "milli-units" (1 piece = 1000, 0.25 kg = 250) so kilograms and litres work without rounding drift.

export type ItemKind = "stock" | "service" | "menu";
export type ItemVat = "none" | "standard" | "zero" | "exempt";
export const KIND_LABEL: Record<ItemKind, string> = { stock: "Stock item (bought and resold)", service: "Service (no stock)", menu: "Menu item / recipe (restaurants)" };

/** "2.5" -> 2500. Rejects anything that is not a positive number with at most 3 decimals. */
export function toMilli(v: number | string): number {
  const n = typeof v === "number" ? v : Number(String(v).trim().replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) throw new Error("Enter a quantity above zero.");
  const m = Math.round(n * 1000);
  if (!Number.isSafeInteger(m) || Math.abs(m / 1000 - n) > 1e-9) throw new Error("Quantities can have up to 3 decimal places.");
  return m;
}
export const fromMilli = (m: number) => m / 1000;
export const fmtQty = (m: number) => { const q = m / 1000; return Number.isInteger(q) ? q.toLocaleString("en-TZ") : q.toLocaleString("en-TZ", { maximumFractionDigits: 3 }); };

const big = BigInt;
/** Rounds a*b/c to the nearest whole number using exact integer arithmetic. */
export function mulDiv(a: number, b: number, c: number): number {
  if (c === 0) throw new Error("Division by zero.");
  return Number((big(a) * big(b) * 2n + big(c)) / (big(c) * 2n));
}
/** Weighted-average cost of taking `qty` out of a stock holding `onHand` worth `value`. Taking everything takes all the value. */
export function issueValue(onHand: number, value: number, qty: number): number {
  if (qty <= 0) throw new Error("Quantity must be above zero.");
  if (qty > onHand) throw new Error("Not enough stock.");
  return qty === onHand ? value : mulDiv(value, qty, onHand);
}
/** Line amount: quantity (milli-units) x unit price or cost (TZS, up to 2 decimals), rounded to the nearest shilling. */
export const lineAmount = (qtyMilli: number, unitPrice: number) => {
  if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error("Enter a price of 0 or more.");
  return mulDiv(qtyMilli, Math.round(unitPrice * 100), 100000);
};

/** Splits `total` across `weights` in proportion; the parts always add up to `total`. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!weights.length || sum <= 0) throw new Error("Nothing to allocate across.");
  const parts = weights.map(w => Number((big(total) * big(w)) / big(sum)));
  let left = total - parts.reduce((s, p) => s + p, 0);
  const order = weights.map((w, i) => [w, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k][1]]++;
  return parts;
}

// ---------- CSV import ----------
/** Splits CSV text into rows and remembers each row's number as a spreadsheet would show it (blank rows count). */
export function parseCsvIndexed(text: string): { rows: string[][]; rowNo: number[] } {
  const rows: string[][] = [], rowNo: number[] = []; let row: string[] = [], cur = "", q = false, n = 1;
  const src = text.replace(/^\uFEFF/, "");
  const sample = src.split(/\r?\n/, 8).join("\n"), delimiter = (sample.match(/;/g)?.length ?? 0) > (sample.match(/,/g)?.length ?? 0) ? ";" : ",";
  const endRow = () => { row.push(cur); cur = ""; if (row.some(x => x.trim() !== "")) { rows.push(row); rowNo.push(n); } row = []; n++; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delimiter) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; endRow(); }
    else cur += c;
  }
  if (cur !== "" || row.length) endRow();
  return { rows, rowNo };
}
export function parseCsv(text: string): string[][] { return parseCsvIndexed(text).rows; }

export type ImportRow = { line: number; code: string; barcode: string; name: string; category: string; kind: ItemKind; unit: string; price: number; priceIncludesVat: boolean; vat: ItemVat; reorderMilli: number; openingMilli: number; openingUnitCost: number };
export const IMPORT_HEADER = ["code", "name", "barcode", "category", "type", "unit", "price", "price_includes_vat", "vat", "reorder_level", "opening_qty", "opening_unit_cost"];
export const IMPORT_TEMPLATE = [IMPORT_HEADER.join(","), "SODA-500,Soda 500ml,6001234567890,Drinks,stock,piece,1000,yes,standard,24,48,600", "RICE-1KG,Rice 1kg,,Groceries,stock,kg,3500,yes,exempt,10,25.5,2800", "HAIR-CUT,Haircut,,Services,service,job,10000,yes,standard,,,", "CHIPS,Chips (portion),,Menu,menu,plate,5000,yes,standard,,,"].join("\r\n") + "\r\n";

const kindOf = (v: string): ItemKind | null => { const s = v.trim().toLowerCase(); return ["stock", "goods", "product", "item"].includes(s) || s === "" ? "stock" : ["service", "services"].includes(s) ? "service" : ["menu", "dish", "recipe", "menu item"].includes(s) ? "menu" : null; };
const vatOf = (v: string): ItemVat | null => { const s = v.trim().toLowerCase(); return s === "" || s === "standard" || s === "std" ? "standard" : ["none", "no vat", "n/a"].includes(s) ? "none" : ["zero", "zero-rated", "zero rated"].includes(s) ? "zero" : s === "exempt" ? "exempt" : null; };
const yes = (v: string) => (/^(1|y|yes|true)$/i.test(v.trim()) ? true : /^(0|n|no|false)$/i.test(v.trim()) ? false : null);

// Column names people commonly use, mapped to the template's names. Anything not listed here is ignored and the user is told.
const HEADER_ALIASES: Record<string, string> = {
  item_code: "code", sku: "code", product_code: "code", itemcode: "code", item_no: "code", item_number: "code",
  item_name: "name", item: "name", product: "name", product_name: "name", item_description: "name",
  bar_code: "barcode", ean: "barcode", upc: "barcode", barcode_no: "barcode",
  group: "category", department: "category", item_category: "category",
  kind: "type", item_type: "type",
  uom: "unit", unit_of_measure: "unit", units: "unit",
  selling_price: "price", sell_price: "price", sale_price: "price", unit_price: "price", retail_price: "price", sales_price: "price",
  includes_vat: "price_includes_vat", vat_inclusive: "price_includes_vat", price_inc_vat: "price_includes_vat", vat_included: "price_includes_vat",
  vat_type: "vat", vat_treatment: "vat", tax: "vat", vat_status: "vat",
  reorder: "reorder_level", reorder_point: "reorder_level", min_stock: "reorder_level", minimum_stock: "reorder_level", low_stock_level: "reorder_level",
  opening_quantity: "opening_qty", opening_stock: "opening_qty", qty: "opening_qty", quantity: "opening_qty", stock: "opening_qty", on_hand: "opening_qty", stock_on_hand: "opening_qty", quantity_on_hand: "opening_qty", qty_on_hand: "opening_qty",
  unit_cost: "opening_unit_cost", cost: "opening_unit_cost", cost_price: "opening_unit_cost", buying_price: "opening_unit_cost", purchase_price: "opening_unit_cost", opening_cost: "opening_unit_cost", cost_per_unit: "opening_unit_cost", average_cost: "opening_unit_cost",
};
const normHeader = (h: string) => h.trim().replace(/^\uFEFF/, "").toLowerCase().replace(/[\s\-./]+/g, "_").replace(/^_+|_+$/g, "");

/** A number typed in a spreadsheet: spaces and 1,000-style thousands commas are fine; "25,5" (a comma used as the decimal point) is refused rather than read as 255. */
export function plainNumber(text: string): number {
  const t = text.replace(/[\s\u00A0]/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ""));
  if (/^\d+,\d{1,2}$/.test(t)) throw new Error(`"${text.trim()}" is unclear. Use a dot for decimals (for example ${t.replace(",", ".")}).`);
  if (!/^\d*\.?\d+$/.test(t) && !/^\d+\.$/.test(t)) throw new Error(`"${text.trim()}" is not a number.`);
  return Number(t);
}
/** Reads a CSV file's bytes: UTF-8 when valid, otherwise Windows-1252, which is what Excel's plain "CSV (Comma delimited)" save produces. */
export function decodeCsvBytes(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

export function parseItemImport(text: string): { rows: ImportRow[]; errors: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const parsedCsv = parseCsvIndexed(text.replace(/^(\uFEFF)?sep=.\r?\n/i, "$1"));
  let grid = parsedCsv.rows, rowNos = parsedCsv.rowNo;
  const errors: string[] = [], rows: ImportRow[] = [];
  if (grid.length < 2) return { rows, errors: ["The file has no item rows. Use the template: a header row, then one item per row."], warnings };
  // the header is the first of the first few rows that has both a code and a name column
  const canon = (r: string[]) => r.map(h => { const n = normHeader(h); return HEADER_ALIASES[n] ?? n; });
  let headerAt = grid.slice(0, 6).findIndex(r => { const c = canon(r); return c.includes("code") && c.includes("name"); });
  if (headerAt < 0) headerAt = 0;
  if (headerAt > 0) { grid = grid.slice(headerAt); rowNos = rowNos.slice(headerAt); }
  const head = canon(grid[0]);
  const col = (name: string) => head.indexOf(name);
  for (const need of ["code", "name", "price"]) if (col(need) < 0) return { rows, errors: [`The header row needs a "${need}" column. Download the template to see the layout.`], warnings };
  if (grid.length < 2) return { rows, errors: ["The file has no item rows. Use the template: a header row, then one item per row."], warnings };
  const known = new Set(IMPORT_HEADER);
  grid[0].forEach((h, i) => { if (h.trim() && !known.has(head[i]) && head[i] !== "stock_value") warnings.push(`Column "${h.trim()}" is not one Msingi uses, so it was ignored.`); });
  const seen = new Set<string>(), noQty: string[] = [], noCost: string[] = [];
  grid.slice(1).forEach((r, idx) => {
    const line = rowNos[idx + 1], g = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? "").trim() : "");
    const bad = (m: string) => errors.push(`Row ${line}: ${m}`);
    const code = g("code"), name = g("name");
    if (!code) return bad("code is missing.");
    if (!name) return bad(`name is missing for ${code}.`);
    if (seen.has(code.toLowerCase())) return bad(`code ${code} appears twice in this file.`);
    seen.add(code.toLowerCase());
    const kind = kindOf(g("type")); if (!kind) return bad(`type "${g("type")}" is not stock, service or menu.`);
    const vat = vatOf(g("vat")); if (!vat) return bad(`vat "${g("vat")}" is not standard, zero, exempt or none.`);
    const inc = g("price_includes_vat") === "" ? true : yes(g("price_includes_vat")); if (inc === null) return bad("price_includes_vat must be yes or no.");
    let price: number;
    try { price = g("price") === "" ? NaN : plainNumber(g("price")); } catch (e) { return bad(`price for ${code}: ${e instanceof Error ? e.message : e}`); }
    if (!Number.isSafeInteger(price) || price < 0) return bad(`price for ${code} must be a whole number of TZS (0 or more).`);
    let reorderMilli = 0, openingMilli = 0, openingUnitCost = 0;
    try {
      if (g("reorder_level") && plainNumber(g("reorder_level")) > 0) reorderMilli = toMilli(plainNumber(g("reorder_level")));
      if (g("opening_qty") !== "") {
        const q = plainNumber(g("opening_qty"));
        if (q > 0) {
          if (kind !== "stock") return bad(`${code}: only stock items can have opening stock.`);
          openingMilli = toMilli(q);
          if (g("opening_unit_cost") !== "") { const c = plainNumber(g("opening_unit_cost")); if (!Number.isFinite(c) || c < 0) return bad(`opening_unit_cost for ${code} must be a number.`); openingUnitCost = c; }
          if (openingUnitCost === 0) noCost.push(code);
        }
      }
    } catch (e) { return bad(`${code}: ${e instanceof Error ? e.message : e}`); }
    if (kind === "stock" && openingMilli === 0) noQty.push(code);
    rows.push({ line, code, barcode: g("barcode"), name, category: g("category"), kind, unit: g("unit") || "piece", price, priceIncludesVat: inc, vat, reorderMilli, openingMilli, openingUnitCost });
  });
  const list = (xs: string[]) => xs.slice(0, 6).join(", ") + (xs.length > 6 ? ` and ${xs.length - 6} more` : "");
  if (col("opening_qty") < 0 && noQty.length) warnings.push(`There is no quantity column, so ${noQty.length} stock item(s) will start with 0 on hand. Add an opening_qty column (the template has one) to load quantities.`);
  else if (noQty.length) warnings.push(`${noQty.length} stock item(s) have no quantity and will start with 0 on hand: ${list(noQty)}.`);
  if (noCost.length) warnings.push(`${noCost.length} item(s) have a quantity but no opening_unit_cost, so their stock will be valued at 0: ${list(noCost)}.`);
  return { rows, errors, warnings };
}
