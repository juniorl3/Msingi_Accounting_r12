import assert from "node:assert/strict";
import { poStatus, remainingQty, checkReceiptQty, orderLineValue, addLandedCost, creditSplit, debitNoteLines, checkReturnQty, buildSupplierStatement, statementCsv, pad } from "../src/purchasingLogic.ts";

assert.equal(pad("PO", 7), "PO-000007");

// PO status
assert.equal(poStatus([{ ordered: 10, received: 0 }], false), "open");
assert.equal(poStatus([{ ordered: 10, received: 4 }, { ordered: 5, received: 0 }], false), "partial");
assert.equal(poStatus([{ ordered: 10, received: 10 }, { ordered: 5, received: 5 }], false), "received");
assert.equal(poStatus([{ ordered: 10, received: 12 }], false), "received");
assert.equal(poStatus([{ ordered: 10, received: 4 }], true), "cancelled");
assert.equal(poStatus([], false), "open");
assert.equal(remainingQty(10, 12), 0);
assert.equal(checkReceiptQty("Rice", 10_000, 4_000, 6_000), null);
assert.match(checkReceiptQty("Rice", 10_000, 4_000, 7_000)!, /only 6 is still due/);
assert.match(checkReceiptQty("Rice", 10_000, 0, 0)!, /Enter the quantity/);
assert.equal(orderLineValue(2500, 1200), 3000);          // 2.5 units x 1,200
assert.equal(orderLineValue(1000, 99.5), 100);           // rounds to nearest shilling

// landed cost: exact, proportional
assert.deepEqual(addLandedCost([1000, 3000], 0), [1000, 3000]);
const lc = addLandedCost([1000, 3000], 400);
assert.deepEqual(lc, [1100, 3300]);
const lc2 = addLandedCost([333, 333, 334], 100);
assert.equal(lc2.reduce((a, b) => a + b, 0), 1100, "shares add up exactly");
assert.throws(() => addLandedCost([1000], -1));
assert.throws(() => addLandedCost([1000], 1.5));

// credit split follows the bill's VAT treatment
assert.deepEqual(creditSplit(1180, { treatment: "standard", rate: 18, includes: true }), { net: 1000, vat: 180, gross: 1180 });
assert.deepEqual(creditSplit(1000, { treatment: "standard", rate: 18, includes: false }), { net: 1000, vat: 180, gross: 1180 });
assert.deepEqual(creditSplit(500, { treatment: "exempt", rate: 0, includes: true }), { net: 500, vat: 0, gross: 500 });
assert.throws(() => creditSplit(0, { treatment: "none", rate: 0, includes: true }));

// debit note journal always balances, in all three cost situations
const bal = (ls: ReturnType<typeof debitNoteLines>) => ls.reduce((s, l) => s + (l.debitTzs ?? 0), 0) === ls.reduce((s, l) => s + (l.creditTzs ?? 0), 0);
for (const cost of [1000, 800, 1200, 0]) {
  const ls = debitNoteLines({ gross: 1180, vat: 180, net: 1000, cost, label: "DN" });
  assert.ok(bal(ls), `balanced when stock cost is ${cost}`);
  assert.equal(ls[0].accountCode, "2000"); assert.equal(ls[0].debitTzs, 1180);
  assert.equal(ls.every(l => !(l.debitTzs && l.creditTzs)), true);
}
const eq = debitNoteLines({ gross: 1180, vat: 180, net: 1000, cost: 1000, label: "DN" });
assert.deepEqual(eq.map(l => l.accountCode), ["2000", "1200", "1300"], "no COGS line when credit equals cost");
const over = debitNoteLines({ gross: 1180, vat: 180, net: 1000, cost: 800, label: "DN" });
assert.ok(over.some(l => l.accountCode === "5000" && l.creditTzs === 200));
const under = debitNoteLines({ gross: 1180, vat: 180, net: 1000, cost: 1200, label: "DN" });
assert.ok(under.some(l => l.accountCode === "5000" && l.debitTzs === 200));
assert.throws(() => debitNoteLines({ gross: 1000, vat: 180, net: 1000, cost: 1, label: "x" }));
assert.equal(checkReturnQty("Rice", 10_000, 3_000, 7_000), null);
assert.match(checkReturnQty("Rice", 10_000, 3_000, 8_000)!, /only 7/);

// supplier statement
const bills = [{ id: 1, number: "BILL-000001", date: "2026-09-10", due: "2026-10-10", total: 1000, description: "Stock", void: false }, { id: 2, number: "BILL-000002", date: "2026-10-20", due: "2026-11-19", total: 2000, description: "Stock", void: false }, { id: 3, number: "BILL-000003", date: "2026-10-22", due: "2026-11-21", total: 777, description: "Reversed", void: true }];
const pays = [{ billId: 1, date: "2026-09-30", amount: 300, reference: "", isDebitNote: false }, { billId: 2, date: "2026-11-05", amount: 150, reference: "DN-000001", isDebitNote: true }, { billId: 2, date: "2026-11-10", amount: 500, reference: "", isDebitNote: false }, { billId: 3, date: "2026-10-23", amount: 50, reference: "", isDebitNote: false }];
const st = buildSupplierStatement(bills, pays, "2026-10-01", "2026-11-30");
assert.equal(st.opening, 700, "1000 billed less 300 paid before the period");
assert.deepEqual(st.lines.map(l => l.ref), ["BILL-000002", "DN-000001", "Payment of BILL-000002"]);
assert.deepEqual(st.lines.map(l => l.balance), [2700, 2550, 2050]);
assert.equal(st.closing, 2050); assert.equal(st.totalCharges, 2000); assert.equal(st.totalCredits, 650);
assert.equal(st.opening + st.totalCharges - st.totalCredits, st.closing);
assert.equal(st.aging.total, 2050, "ageing adds up to the closing balance");
assert.equal(st.aging.d1_30, 1350, "bill 2 is 11 days past due");
assert.equal(st.aging.d31_60, 700, "bill 1 is 51 days past due");
console.log("purchasing tests passed");
