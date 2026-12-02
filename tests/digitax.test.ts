import assert from "node:assert/strict";
import { createDigitaxProvider, digitaxProblems, mapInvoice } from "../src/digitaxAdapter.ts";
import type { HttpReq } from "../src/digitaxAdapter.ts";
import { nextStatus } from "../src/fiscalCore.ts";

// A fake DigiTax that behaves as documented: ids, 201 on create, 409 on a repeated trader_invoice_number, paginated GET /invoices (20 per page).
function fake(opts: { status?: string; failPost?: number; badRequest?: boolean; nextPending?: boolean } = {}) {
  const items: any[] = [], customers: any[] = [], invoices: any[] = [], calls: HttpReq[] = []; let n = 0;
  const send = async (r: HttpReq) => {
    calls.push(r);
    if (r.path === "/customers") { const c = { id: "c" + ++n, ...(r.body as object) }; customers.push(c); return { status: 201, body: c }; }
    if (r.path === "/items") { const i = { id: "i" + ++n, ...(r.body as object) }; items.push(i); return { status: 201, body: i }; }
    if (r.path === "/info") return { status: 200, body: { taxpayer_name: "GTN", tax_identification_number: "123456789", is_live: false, is_test: true } };
    if (r.method === "POST" && r.path === "/invoices") {
      if (opts.failPost) return { status: opts.failPost, body: { message: "boom" } };
      if (opts.badRequest) return { status: 400, body: { code: "x", message: "Invalid customer Tax Identification Number" } };
      const b = r.body as any;
      if (invoices.some(i => i.trader_invoice_number === b.trader_invoice_number)) return { status: 409, body: { message: "duplicate" } };
      const inv = { id: "inv" + ++n, trader_invoice_number: b.trader_invoice_number, status: opts.status ?? "ISSUED", receipt_number: 77, verification_code: "VC77", verification_url: "https://verify.tra.go.tz/VC77", issued_at: "2026-10-20T10:00:00Z", request: b };
      invoices.push(inv); return { status: 201, body: inv };
    }
    if (r.method === "GET" && r.path === "/invoices") { const start = Number(r.query?.after ?? 0), page = invoices.slice(start, start + 20); return { status: 200, body: { data: page, pagination: { next: start + 20 < invoices.length ? String(start + 20) : undefined, page_size: 20 } } }; }
    return { status: 404, body: {} };
  };
  return { send, items, customers, invoices, calls };
}
const store = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => { m.set(k, v); } }; };
const line = (o: any = {}) => ({ item: "Rice", code: "RICE", qtyMilli: 2000, discountTzs: 0, netTzs: 7000, vatTzs: 0, grossTzs: 7000, vatTreatment: "none", ...o });
const sub = (o: any = {}) => ({ reference: "MSG-00000001", config: {} as any, taxCodes: { none: "EXEMPTED", standard: "STANDARD" } as Record<string, string>,
  sale: { reference: "STK-1", date: "2026-10-20", vatRegistered: false, vatRatePercent: 18, payment: "Cash", totals: { net: 7000, vat: 0, gross: 7000 }, lines: [line()], ...o } });

// happy path: customer + item created once, invoice carries our reference, amounts and payment types as documented
{ const f = fake(), ids = store(), p = createDigitaxProvider(f.send, ids);
  const o: any = await p.submit(sub()); assert.equal(o.kind, "accepted"); assert.equal(o.receiptNo, "77"); assert.equal(o.verificationUrl, "https://verify.tra.go.tz/VC77"); assert.equal(nextStatus(o), "fiscalized");
  const body = f.invoices[0].request; assert.equal(body.trader_invoice_number, "MSG-00000001"); assert.equal(body.invoice_amount_type, "INCLUSIVE"); assert.equal(body.invoice_date, "2026-10-20");
  assert.deepEqual(body.payments, [{ type: "CASH", amount: 7000 }]); assert.equal(body.items[0].quantity, 2); assert.equal(body.items[0].unit_amount, 3500);
  assert.equal(f.items[0].tax_type, "EXEMPTED"); assert.equal(f.customers[0].identification_type, "NO_IDENTIFICATION");
  await p.submit(sub({ lines: [line()] }) as any).catch(() => undefined); // same reference again: 409 -> found, no second invoice
  assert.equal(f.invoices.length, 1); assert.equal(f.items.length, 1, "item created once"); assert.equal(f.customers.length, 1);
}
// duplicate reference after a timeout: 409 is resolved by finding the original, across pages, and reports ITS state (no second invoice)
{ const f = fake(), p = createDigitaxProvider(f.send, store());
  for (let i = 0; i < 45; i++) f.invoices.push({ id: "old" + i, trader_invoice_number: "OTHER-" + i, status: "ISSUED" });
  f.invoices.push({ id: "mine", trader_invoice_number: "MSG-00000001", status: "ISSUED", receipt_number: 5, verification_code: "V5", verification_url: "https://v/5", issued_at: "t" });
  const o: any = await p.submit(sub()); assert.equal(o.kind, "accepted"); assert.equal(o.receiptNo, "5"); assert.equal(f.invoices.length, 46);
  assert.equal((await p.query("MSG-00000001", "2026-10-20")).kind, "accepted"); assert.equal((await p.query("MSG-99999999", "2026-10-20")).kind, "not_found");
}
// asynchronous states
assert.equal(((await createDigitaxProvider(fake({ status: "SUBMITTED" }).send, store()).submit(sub())) as any).kind, "pending");
{ const o: any = await createDigitaxProvider(fake({ status: "FAILED" }).send, store()).submit(sub()); assert.equal(o.kind, "rejected"); assert.equal(nextStatus(o), "rejected"); }
assert.equal(nextStatus(mapInvoice({ status: "ISSUED", receipt_number: 1 })), "unknown", "ISSUED without verification data is not fiscalised");
assert.throws(() => mapInvoice({ status: "WEIRD" }), /Unrecognised/);
// 400 = definitive refusal; auth/rate/server errors are NOT answers (they throw -> outcome uncertain)
{ const o: any = await createDigitaxProvider(fake({ badRequest: true }).send, store()).submit(sub()); assert.equal(o.kind, "rejected"); assert.match(o.reason, /Invalid customer/); }
for (const code of [401, 429, 500, 503]) await assert.rejects(createDigitaxProvider(fake({ failPost: code }).send, store()).submit(sub()), new RegExp(String(code)));
await assert.rejects(createDigitaxProvider(async () => { throw new Error("timeout"); }, store()).submit(sub()), /timeout/);
// payments and validation: split, mobile money, bank (unmapped, then mapped), bad tax type
{ const f = fake(), p = createDigitaxProvider(f.send, store());
  await p.submit(sub({ payments: [{ method: "Cash", amount: 4000 }, { method: "Mobile money", amount: 3000 }] }) as any);
  assert.deepEqual(f.invoices[0].request.payments, [{ type: "CASH", amount: 4000 }, { type: "EMONEY", amount: 3000 }]); }
assert.match(digitaxProblems(sub({ payment: "Bank" }) as any).join(), /No DigiTax payment type for "Bank"/);
assert.deepEqual(digitaxProblems({ ...sub({ payment: "Bank" }), taxCodes: { none: "EXEMPTED", "pay:Bank": "EMONEY" } } as any), []);
assert.match(digitaxProblems({ ...sub(), taxCodes: { none: "18%" } } as any).join(), /must be one of/);
assert.match(digitaxProblems(sub({ payments: [{ method: "Cash", amount: 1 }] }) as any).join(), /do not add up/);
// discount: DigiTax gets the charged unit amount, so the payable total is exact
{ const f = fake(), p = createDigitaxProvider(f.send, store()); await p.submit(sub({ totals: { net: 6300, vat: 0, gross: 6300 }, lines: [line({ grossTzs: 6300, netTzs: 6300, discountTzs: 700 })] }) as any);
  const it = f.invoices[0].request.items[0]; assert.equal(it.quantity * it.unit_amount, 6300); assert.match(it.description, /after discount 700/); }
// connection test
assert.match((await createDigitaxProvider(fake().send, store()).testConnection()).message, /Connected to GTN/);
assert.equal((await createDigitaxProvider(async () => ({ status: 401, body: { message: "bad credentials" } }), store()).testConnection()).ok, false);
console.log("digitax adapter tests passed");
