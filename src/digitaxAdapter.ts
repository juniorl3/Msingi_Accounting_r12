// DigiTax Tanzania adapter. Written against https://tz.docs.digitax.tech (API reference and openapi.yaml, read 2026-12-02):
//   base https://api.digitax.tech/tz/v1, the API-key header is added only by the Rust side, POST /items, POST /customers, POST /invoices, GET /invoices.
// It is PURE: all HTTP goes through a Transport. In the app the transport is a Rust command that holds the API key (see tauriTransport);
// this file never sees a credential. Behaviour that the public docs do not state is marked ASSUMPTION and must be confirmed in the DigiTax sandbox.
import type { FiscalSubmission, ProviderOutcome } from "./fiscalCore.ts";
import type { FiscalProvider } from "./fiscalProvider.ts";

export type HttpReq = { method: "GET" | "POST"; path: string; query?: Record<string, string | number>; body?: unknown };
export type HttpRes = { status: number; body: any };
export type Transport = (r: HttpReq) => Promise<HttpRes>;
/** Remembers the DigiTax ids created for Msingi items and the walk-in customer, so they are created once. */
export type RemoteIds = { get(key: string): Promise<string | null>; set(key: string, id: string): Promise<void> };

export const TAX_TYPES = ["STANDARD", "ZERO_RATED", "SPECIAL_RATE", "SPECIAL_RELIEF", "EXEMPTED"] as const;
const PAY_TYPES = ["CASH", "CCARD", "EMONEY", "CHEQUE", "INVOICE"];
/** Msingi payment method -> DigiTax payment type. "Bank" has no DigiTax type in the public docs: it must be mapped (key "pay:Bank") before bank sales can be sent. */
const DEFAULT_PAY: Record<string, string> = { cash: "CASH", "mobile money": "EMONEY", card: "CCARD", credit: "INVOICE" };
const payType = (method: string, codes: Record<string, string>): string | undefined => {
  const t = (codes[`pay:${method}`] ?? DEFAULT_PAY[method.trim().toLowerCase()] ?? "").toUpperCase();
  return PAY_TYPES.includes(t) ? t : undefined;
};
const salePayments = (s: FiscalSubmission) => (s.sale.payments?.length ? s.sale.payments : [{ method: s.sale.payment || "cash", amount: s.sale.totals.gross }]);

/** Problems found BEFORE anything is sent. */
export function digitaxProblems(s: FiscalSubmission): string[] {
  const p: string[] = [];
  for (const t of new Set(s.sale.lines.map(l => l.vatTreatment))) { const c = (s.taxCodes[t] ?? "").toUpperCase(); if (c && !(TAX_TYPES as readonly string[]).includes(c)) p.push(`DigiTax tax type for "${t}" must be one of ${TAX_TYPES.join(", ")}.`); }
  for (const l of s.sale.lines) if (l.qtyMilli <= 0 || l.grossTzs < 0) p.push(`Line "${l.item}" has an invalid quantity or amount.`);
  const pays = salePayments(s);
  for (const m of new Set(pays.map(x => x.method))) if (!payType(m, s.taxCodes)) p.push(`No DigiTax payment type for "${m}". Map it in Settings (CASH, CCARD, EMONEY, CHEQUE or INVOICE).`);
  if (pays.reduce((a, x) => a + x.amount, 0) !== s.sale.totals.gross) p.push("Payments do not add up to the sale total.");
  if (pays.some(x => !(x.amount > 0))) p.push("Every payment amount must be above zero.");
  return p;
}

/** DigiTax's invoice -> Msingi outcome. ISSUED must carry every fiscal field, otherwise it is treated as not yet confirmed. */
export function mapInvoice(inv: any): ProviderOutcome {
  const raw = JSON.stringify(inv ?? {});
  switch (inv?.status) {
    case "ISSUED":
      return { kind: "accepted", receiptNo: inv.receipt_number == null ? "" : String(inv.receipt_number), verificationCode: String(inv.verification_code ?? ""), verificationUrl: String(inv.verification_url ?? ""), fiscalTimestamp: String(inv.issued_at ?? ""), raw };
    case "PENDING": case "SUBMITTED": return { kind: "pending", raw };
    case "FAILED": return { kind: "rejected", reason: "TRA rejected this invoice. See the DigiTax dashboard for the diagnostic details, correct the cause, then authorise a corrected resubmission.", raw };
    default: throw new Error("Unrecognised DigiTax invoice status."); // never guess an outcome
  }
}
const errText = (r: HttpRes) => `DigiTax ${r.status}${r.body?.message ? `: ${r.body.message}` : ""}`;

export function createDigitaxProvider(send: Transport, ids: RemoteIds): FiscalProvider {
  async function ensureCustomer(): Promise<string> { // docs: customer_id is required on invoices; ASSUMPTION: a no-ID customer is acceptable for retail (B2C) sales
    const have = await ids.get("customer:walkin"); if (have) return have;
    const r = await send({ method: "POST", path: "/customers", body: { name: "Walk-in customer", identification_type: "NO_IDENTIFICATION", return_if_exists: true } });
    if (r.status !== 200 && r.status !== 201) throw new Error(errText(r));
    await ids.set("customer:walkin", String(r.body.id)); return String(r.body.id);
  }
  async function ensureItem(code: string, name: string, taxType: string, unit: number): Promise<string> {
    const key = `item:${code}|${taxType}`, have = await ids.get(key); if (have) return have;
    const r = await send({ method: "POST", path: "/items", body: { name: name.slice(0, 200) || code, tax_type: taxType, unit_amount: unit } });
    if (r.status !== 200 && r.status !== 201) throw new Error(errText(r));
    await ids.set(key, String(r.body.id)); return String(r.body.id);
  }
  // Finds an invoice by our reference. DigiTax has no filter for trader_invoice_number, so list from the sale date and match (ASSUMPTION: pagination.next is passed back as `after`).
  async function find(reference: string, sinceDate?: string): Promise<ProviderOutcome> {
    let after: string | undefined;
    for (let page = 0; page < 100; page++) {
      const r = await send({ method: "GET", path: "/invoices", query: { page_size: 20, ...(sinceDate ? { start_date: sinceDate } : {}), ...(after ? { after } : {}) } });
      if (r.status !== 200) throw new Error(errText(r));
      const hit = (r.body?.data ?? []).find((i: any) => i.trader_invoice_number === reference); if (hit) return mapInvoice(hit);
      after = r.body?.pagination?.next; if (!after) return { kind: "not_found" };
    }
    throw new Error("Could not finish searching DigiTax invoices; will try again."); // searched a lot and still unsure: uncertain, never "not found"
  }
  return {
    id: "digitax",
    validate: digitaxProblems,
    async submit(s) {
      const problems = digitaxProblems(s); if (problems.length) throw new Error(problems.join(" "));
      const customer = await ensureCustomer(), items: unknown[] = [];
      for (const l of s.sale.lines) {
        const qty = l.qtyMilli / 1000, unit = Math.round((l.grossTzs / qty) * 100) / 100, tax = (s.taxCodes[l.vatTreatment] ?? "").toUpperCase();
        // Msingi sends the amount actually charged per unit (after any discount); the discount is named in the description so the payable total is exact.
        items.push({ item_id: await ensureItem(l.code, l.item, tax, unit), quantity: qty, unit_amount: unit, ...(l.discountTzs > 0 ? { description: `${l.item} (after discount ${l.discountTzs})` } : {}) });
      }
      const body = { customer_id: customer, invoice_date: s.sale.date, invoice_amount_type: "INCLUSIVE", trader_invoice_number: s.reference, items,
        payments: salePayments(s).map(p => ({ type: payType(p.method, s.taxCodes), amount: p.amount })) };
      const r = await send({ method: "POST", path: "/invoices", body });
      if (r.status === 201 || r.status === 200) return mapInvoice(r.body);
      if (r.status === 409) { const f = await find(s.reference, s.sale.date); if (f.kind === "not_found") throw new Error("DigiTax reports a duplicate reference but the invoice could not be found."); return f; } // already received: report ITS state
      if (r.status === 400 || r.status === 412) return { kind: "rejected", reason: errText(r), raw: JSON.stringify(r.body ?? {}) }; // refused before any invoice was created
      throw new Error(errText(r)); // 401/403/404/429/5xx: not an answer about this sale
    },
    query: (reference, sinceDate) => find(reference, sinceDate),
    async testConnection() {
      try { const r = await send({ method: "GET", path: "/info" }); if (r.status === 200) return { ok: true, message: `Connected to ${r.body?.taxpayer_name ?? "DigiTax"} (${r.body?.is_live ? "live" : "test"} business, TIN ${r.body?.tax_identification_number ?? "?"}).` }; return { ok: false, message: errText(r) }; }
      catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) }; }
    },
  };
}
