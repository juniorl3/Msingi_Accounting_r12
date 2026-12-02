import assert from "node:assert/strict";
import { actionFor, fiscalReference, isCompleteAcceptance, mayLabelAsFiscal, nextStatus, retryDelayMinutes, validateForSubmission } from "../src/fiscalCore.ts";
const cfg = { provider: "digitax" as const, environment: "sandbox" as const, businessName: "GTN", tin: "123-456-789", vrn: "40-000000-A", vfdSerial: "SN", offlinePolicy: "block" as const, offlineApproved: false, maxPendingHours: 24 };
const line = { item: "A", code: "A", qtyMilli: 1000, discountTzs: 0, netTzs: 1000, vatTzs: 180, grossTzs: 1180, vatTreatment: "standard" };
const sale = { reference: "STK-1", date: "2026-10-01", vatRegistered: true, vatRatePercent: 18, payment: "cash", totals: { net: 1000, vat: 180, gross: 1180 }, lines: [line] };
assert.deepEqual(validateForSubmission(cfg, sale, { standard: "A" }), []);
assert.match(validateForSubmission(cfg, sale, {}).join(), /No provider tax code/);
assert.match(validateForSubmission({ ...cfg, tin: "x" }, sale, { standard: "A" }).join(), /TIN/);
assert.match(validateForSubmission({ ...cfg, vrn: "" }, sale, { standard: "A" }).join(), /VRN/);
assert.match(validateForSubmission({ ...cfg, provider: "none" }, sale, { standard: "A" }).join(), /provider/);
assert.match(validateForSubmission(cfg, { ...sale, totals: { net: 1, vat: 1, gross: 5 } }, { standard: "A" }).join(), /do not add up/);
assert.equal(fiscalReference(42), "MSG-00000042");
assert.equal(actionFor("not_submitted"), "submit"); assert.equal(actionFor("pending"), "query_first"); assert.equal(actionFor("unknown"), "query_first");
for (const s of ["fiscalized", "rejected", "cancelled"] as const) assert.equal(actionFor(s), "blocked");
const acc = { kind: "accepted" as const, receiptNo: "1", verificationCode: "V", verificationUrl: "https://v.example/1", fiscalTimestamp: "t" };
assert.equal(nextStatus(acc), "fiscalized"); assert.equal(nextStatus({ ...acc, verificationUrl: "http://x" }), "unknown"); assert.equal(nextStatus({ kind: "error" }), "unknown");
assert.equal(nextStatus({ kind: "rejected", reason: "r" }), "rejected"); assert.equal(isCompleteAcceptance({ ...acc, receiptNo: " " }), false);
assert.equal(mayLabelAsFiscal("pending", acc), false); assert.equal(mayLabelAsFiscal("fiscalized", null), false); assert.equal(mayLabelAsFiscal("fiscalized", acc), true);
assert.deepEqual([1, 2, 3, 4, 5, 9].map(retryDelayMinutes), [1, 2, 5, 15, 60, 60]);
console.log("fiscalCore tests passed");
{
  const { sellDecision, isOverdue, fiscalIsLive } = await import("../src/fiscalCore.ts");
  const prod = { ...cfg, environment: "production" as const };
  assert.equal(sellDecision(prod, true).allowed, true);
  assert.equal(sellDecision(prod, false).allowed, false, "offline + block");
  assert.equal(sellDecision({ ...prod, offlinePolicy: "queue" }, false).allowed, false, "queue without approval stays blocked");
  assert.equal(sellDecision({ ...prod, offlinePolicy: "queue", offlineApproved: true }, false).allowed, true);
  assert.equal(sellDecision(cfg, false).allowed, true, "sandbox never blocks"); assert.equal(fiscalIsLive({ ...prod, provider: "none" }), false);
  assert.equal(isOverdue("2026-10-01 08:00:00", new Date("2026-10-02T09:00:00"), 24), true); assert.equal(isOverdue("2026-10-01 08:00:00", new Date("2026-10-02T07:00:00"), 24), false);
  console.log("hybrid rules passed");
}
{
  const { liveChecklist, liveReady } = await import("../src/fiscalCore.ts");
  const ok = { cfg: cfg, taxCodes: { standard: "STANDARD", zero: "ZERO_RATED", exempt: "EXEMPTED", none: "EXEMPTED", "pay:Bank": "EMONEY" }, keySaved: true, connectionOk: true, issuedSales: 1, providerConfirmed: true, layoutChecked: true };
  assert.equal(liveReady(ok), true);
  for (const bad of [{ keySaved: false }, { connectionOk: false }, { issuedSales: 0 }, { providerConfirmed: false }, { layoutChecked: false }, { cfg: { ...cfg, provider: "none" as const } }, { cfg: { ...cfg, tin: "" } }, { taxCodes: { ...ok.taxCodes, standard: "" } }, { taxCodes: { ...ok.taxCodes, "pay:Bank": "" } }])
    assert.equal(liveReady({ ...ok, ...bad } as any), false, JSON.stringify(bad));
  assert.match(liveChecklist({ ...ok, taxCodes: {} }).map(x => x.label).join(), /missing for: standard, zero, exempt, none/);
  console.log("go-live checklist passed");
}
