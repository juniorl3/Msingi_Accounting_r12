import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const { initialise } = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), F = await imp("fiscalDb.ts"), S = await imp("fiscalService.ts"), C = await imp("fiscalCore.ts"), R = await imp("receipt.ts"), D = await imp("db.ts");
await initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await F.initialiseFiscal(); await S.initialiseFiscalProvider();
const d = await D.db();
await d.execute("INSERT INTO users(name,role,perms,username,pin_salt,pin_hash) VALUES('Owner','owner','[]','owner','x','x')");
const rice = (await I.saveItem({ code: "RICE", name: "Rice 1kg", kind: "service", unit: "kg", price: 3500, vat: "none" })).id;
await F.setFiscalMode("record", 1);
const mk = async () => (await I.sellStock({ date: "2026-10-20", lines: [{ itemId: rice, qtyMilli: 2000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: 1 } })).eventId as number;

// a scriptable fake provider: counts how many fiscal receipts it has issued per reference
const issued = new Map<string, number>(); let mode = "ok", submits = 0, queries = 0;
const ok = (ref: string) => ({ kind: "accepted", receiptNo: "R-" + ref, verificationCode: "VC" + ref.slice(-3), verificationUrl: "https://verify.example/" + ref, fiscalTimestamp: "2026-10-20 10:00:00" });
const prov: any = { id: "digitax", testConnection: async () => ({ ok: true, message: "" }),
  async submit(s: any) { submits++; if (mode === "timeout") { issued.set(s.reference, 1); throw new Error("timeout"); } if (mode === "reject") return { kind: "rejected", reason: "Bad TIN" }; if (mode === "incomplete") return { kind: "accepted", receiptNo: "X", verificationCode: "", verificationUrl: "", fiscalTimestamp: "" };
    issued.set(s.reference, (issued.get(s.reference) ?? 0) + 1); return ok(s.reference); },
  async query(ref: string) { queries++; return issued.has(ref) ? ok(ref) : { kind: "not_found" }; } };

const e1 = await mk();
// not configured: refuses, sends nothing
let tx = await S.enqueueFiscalSale(e1, 1); assert.equal(tx.status, "not_submitted"); assert.equal(tx.reference, C.fiscalReference(e1));
assert.equal((await S.enqueueFiscalSale(e1, 1)).reference, tx.reference, "queueing twice is harmless");
await assert.rejects(S.submitFiscalSale(e1, prov, 1), /Choose a VFD provider/); assert.equal(submits, 0);
await S.saveFiscalConfig({ provider: "digitax", environment: "sandbox", businessName: "GTN", tin: "123-456-789", vrn: "", vfdSerial: "SN1", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 }, {}, 1);
await assert.rejects(S.submitFiscalSale(e1, prov, 1), /No provider tax code is mapped/); assert.equal(submits, 0);
await S.saveFiscalConfig({ provider: "digitax", environment: "sandbox", businessName: "GTN", tin: "123-456-789", vrn: "", vfdSerial: "SN1", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 }, { none: "E" }, 1);

// rejection is shown, never auto-resent
mode = "reject"; tx = await S.submitFiscalSale(e1, prov, 1); assert.equal(tx.status, "rejected"); assert.match(tx.lastError, /Bad TIN/);
await assert.rejects(S.submitFiscalSale(e1, prov, 1), /authorised correction/);
assert.equal(await S.getFiscalReceipt(e1), null, "no fiscal receipt for a rejected sale");

// timeout after the provider actually accepted: original reference is queried, no second receipt
const e2 = await mk(); await S.enqueueFiscalSale(e2, 1);
mode = "timeout"; tx = await S.submitFiscalSale(e2, prov, 1); assert.equal(tx.status, "unknown"); assert.equal(tx.reference, C.fiscalReference(e2));
assert.equal(await S.getFiscalReceipt(e2), null, "unknown is not fiscal");
mode = "ok"; const before = submits; tx = await S.submitFiscalSale(e2, prov, 1);
assert.equal(tx.status, "fiscalized"); assert.equal(submits, before, "found by query, not resubmitted"); assert.equal(issued.get(C.fiscalReference(e2)), 1, "exactly one fiscal receipt");
const rc = await S.getFiscalReceipt(e2); assert.equal(rc.receiptNo, "R-" + C.fiscalReference(e2));
await assert.rejects(S.submitFiscalSale(e2, prov, 1), /already fiscalized/);
// fiscal records are immutable and undeletable
await assert.rejects(d.execute("UPDATE fiscal_receipts SET receipt_no='X' WHERE event_id=?", [e2]), /cannot be changed/);
await assert.rejects(d.execute("DELETE FROM fiscal_receipts WHERE event_id=?", [e2]), /cannot be deleted/);
await assert.rejects(d.execute("DELETE FROM fiscal_transactions WHERE event_id=?", [e2]), /cannot be deleted/);
await assert.rejects(d.execute("UPDATE fiscal_transactions SET status='unknown' WHERE event_id=?", [e2]), /cannot change status/);
await assert.rejects(d.execute("DELETE FROM fiscal_audit_logs"), /cannot be deleted/);

// incomplete "accepted" answer is not fiscalised
const e3 = await mk(); await S.enqueueFiscalSale(e3, 1); mode = "incomplete"; tx = await S.submitFiscalSale(e3, prov, 1);
assert.equal(tx.status, "unknown"); assert.equal(await S.getFiscalReceipt(e3), null);
// queue processing picks up what is due (retry is delayed, so nothing is due right now)
mode = "ok"; const e4 = await mk(); await S.enqueueFiscalSale(e4, 1);
const run = await S.processFiscalQueue(prov, 1); assert.equal(run.fiscalized, 1); assert.equal((await S.listFiscalTransactions()).find((t: any) => t.eventId === e4).status, "fiscalized");
// settings change is audited, and there is no place for a credential in the schema
assert.ok((await S.fiscalAuditLog()).some((a: any) => a.event === "CONFIG_CHANGED"));
const cols = (await d.select("SELECT name FROM pragma_table_info('fiscal_providers')")).map((c: any) => c.name).join();
assert.doesNotMatch(cols, /key|token|secret|password/i);

// receipt wording: only fiscal data makes it a fiscal receipt
const base = { business: { name: "GTN", address: "", phone: "", tin: "", footer: "" }, number: "1", date: "d", time: "t", lines: [], total: 7000, vat: 0, net: 7000, vatRegistered: false, payment: "Cash" };
assert.doesNotMatch(R.receiptText(base, 32), /TRA FISCAL RECEIPT/);
assert.match(R.receiptText({ ...base, traPending: true }, 32), /not\s+a\s+TRA\s+fiscal\s+receipt/);
assert.match(R.receiptText({ ...base, tra: rc }, 32), /TRA FISCAL RECEIPT[\s\S]*verify\.example/);

// ---- hybrid: after-sale queueing, offline behaviour, health, reprint wording ----
const H = await imp("fiscalHybrid.ts");
const prodCfg = { provider: "digitax", environment: "production", businessName: "GTN", tin: "123-456-789", vrn: "", vfdSerial: "SN1", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 };
await S.saveFiscalConfig(prodCfg, { none: "E" }, 1);
assert.equal((await H.fiscalPreflight(false)).allowed, false); assert.equal((await H.fiscalPreflight(true)).allowed, true);
await S.saveFiscalConfig({ ...prodCfg, offlinePolicy: "queue", offlineApproved: true }, { none: "E" }, 1);
assert.equal((await H.fiscalPreflight(false)).allowed, true);
const e5 = await mk(); await H.fiscaliseAfterSale(e5, 1, prov, 50); // online (no navigator in node): queued and fiscalised through the provider
assert.equal((await S.listFiscalTransactions()).find((t: any) => t.eventId === e5).status, "fiscalized");
const rcpt = await H.withFiscal({ ...base, eventId: e5 }); assert.equal(rcpt.tra.receiptNo, "R-" + C.fiscalReference(e5));
const e6 = await mk(); mode = "timeout"; await H.fiscaliseAfterSale(e6, 1, prov, 50);
assert.equal((await S.listFiscalTransactions()).find((t: any) => t.eventId === e6).status, "unknown");
const pend = await H.withFiscal({ ...base, eventId: e6 }); assert.equal(pend.tra, undefined); assert.equal(pend.traPending, true, "live + not fiscalised prints the warning");
const hl = await H.fiscalHealth(); assert.ok(hl.open >= 1); assert.equal((await H.fiscalHealth(new Date(Date.now() + 30 * 3600_000))).overdue, hl.open);
await d.execute("UPDATE stock_events SET voided=1 WHERE id=?", [e6]); assert.equal((await H.fiscalHealth()).open, hl.open - 1, "reversed sales are not counted");

// ---- authorised correction of a rejected sale ----
{ const e7 = await mk(); await S.enqueueFiscalSale(e7, 1); mode = "reject"; await S.submitFiscalSale(e7, prov, 1);
  await assert.rejects(S.authoriseResubmission(e7, " ", 1), /reason/);
  await S.authoriseResubmission(e7, "Customer TIN corrected", 1);
  let t = (await S.listFiscalTransactions()).find((x: any) => x.eventId === e7); assert.equal(t.status, "not_submitted"); assert.equal(t.reference, C.fiscalReference(e7) + "-R1");
  mode = "ok"; t = await S.submitFiscalSale(e7, prov, 1); assert.equal(t.status, "fiscalized"); assert.ok(issued.has(C.fiscalReference(e7) + "-R1"));
  await assert.rejects(S.authoriseResubmission(e7, "again", 1), /Only a rejected/);
  assert.ok((await S.fiscalAuditLog(e7)).some((a: any) => a.event === "CORRECTION_AUTHORISED" && /Bad TIN/.test(a.detail)));
}
console.log("hybrid e2e passed");
console.log("fiscal e2e passed");
