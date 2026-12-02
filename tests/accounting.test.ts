import assert from "node:assert/strict";
import { buildCashFlow, buildClosingLines, isRealDate, sameDayLastYear, comparisonRange, compareRows, totalRow, changeOf, monthlyActivity, activityBySource, reconciliationState, explainDifference, lineAmount } from "../src/accountingCalc.ts";
import type { RecLine } from "../src/accountingCalc.ts";

// real dates
assert.equal(isRealDate("2026-02-28"), true); assert.equal(isRealDate("2026-02-29"), false); assert.equal(isRealDate("2028-02-29"), true);
assert.equal(isRealDate("2026-13-01"), false); assert.equal(isRealDate("2026-4-01"), false); assert.equal(isRealDate("2026-04-31"), false);

// comparison ranges
assert.equal(sameDayLastYear("2028-02-29"), "2027-02-28");
assert.equal(sameDayLastYear("2026-11-26"), "2025-11-26");
assert.deepEqual(comparisonRange({ from: "2026-11-01", to: "2026-11-30" }, "previous_period"), { from: "2026-10-02", to: "2026-10-31" }, "30 days before, not the calendar month");
assert.deepEqual(comparisonRange({ from: "2026-01-01", to: "2026-12-31" }, "previous_period"), { from: "2025-01-01", to: "2025-12-31" });
assert.deepEqual(comparisonRange({ from: "2026-03-01", to: "2026-03-31" }, "previous_year"), { from: "2025-03-01", to: "2025-03-31" });
assert.deepEqual(comparisonRange({ from: "2026-03-05", to: "2026-03-05" }, "previous_period"), { from: "2026-03-04", to: "2026-03-04" });
assert.throws(() => comparisonRange({ from: "2026-03-05", to: "2026-03-01" }, "previous_year"));
assert.throws(() => comparisonRange({ from: "2026-02-30", to: "2026-03-01" }, "previous_year"));

// compare rows: union by code, either side may be missing
const rows = compareRows([{ code: "4000", name: "Sales", amount: 1200 }, { code: "4100", name: "Services", amount: 300 }], [{ code: "4000", name: "Sales", amount: 1000 }, { code: "4900", name: "Other income", amount: 50 }]);
assert.deepEqual(rows.map(r => r.code), ["4000", "4100", "4900"]);
assert.deepEqual(rows[0], { code: "4000", name: "Sales", current: 1200, previous: 1000, change: 200, changePct: 20 });
assert.equal(rows[1].previous, 0); assert.equal(rows[1].changePct, null, "no percentage when there was nothing before");
assert.equal(rows[2].current, 0); assert.equal(rows[2].change, -50); assert.equal(rows[2].changePct, -100);
assert.equal(rows.reduce((s, r) => s + r.change, 0), 1500 - 1050, "changes add up to the change in the totals");
assert.deepEqual(changeOf(50, -100), { change: 150, changePct: 150 });
assert.equal(totalRow("Net profit", 90, 100).changePct, -10);

// monthly activity: empty months present, running balance carried
const lines = [{ date: "2026-01-10", debit: 500, credit: 0, sourceType: "transaction" }, { date: "2026-01-20", debit: 0, credit: 100, sourceType: "payment" }, { date: "2026-03-02", debit: 250, credit: 0, sourceType: "transaction" }];
const m = monthlyActivity(lines, 1000, "debit", "2026-01-01", "2026-03-31");
assert.deepEqual(m.map(x => x.month), ["2026-01", "2026-02", "2026-03"]);
assert.deepEqual(m.map(x => x.closing), [1400, 1400, 1650]);
assert.equal(m[1].net, 0);
const mc = monthlyActivity([{ date: "2026-01-10", debit: 0, credit: 300, sourceType: "bill" }], 100, "credit", "2026-01-01", "2026-01-31");
assert.equal(mc[0].closing, 400, "credit-normal accounts grow with credits");
const bs = activityBySource(lines);
assert.equal(bs[0].sourceType, "transaction"); assert.equal(bs[0].entries, 2); assert.equal(bs[0].debits, 750);
assert.equal(monthlyActivity(lines, 0, "debit", "2025-11-15", "2026-01-31").length, 3, "spans the year boundary");

// reconciliation
const L = (id: number, d: number, c: number): RecLine => ({ lineId: id, date: "2026-11-01", entryNumber: `JE-${id}`, description: "x", debit: d, credit: c, amount: lineAmount("debit", d, c) });
const all = [L(1, 1000, 0), L(2, 0, 300), L(3, 500, 0), L(4, 0, 50)];
assert.equal(lineAmount("credit", 0, 300), 300);
let st = reconciliationState(1200, 0, [all[0], all[1], all[3]], all);
assert.equal(st.clearedBalance, 650); assert.equal(st.difference, 550); assert.equal(st.ok, false); assert.equal(st.unclearedTotal, 500);
st = reconciliationState(1150, 0, [all[0], all[1], all[2], all[3]], all);
assert.equal(st.clearedBalance, 1150); assert.equal(st.ok, true); assert.equal(st.difference, 0);
st = reconciliationState(2150, 1000, [all[0], all[1], all[2], all[3]], all);
assert.equal(st.ok, true, "opening cleared balance from earlier reconciliations is carried");
assert.equal(reconciliationState(-250, 0, [L(9, 0, 250)], [L(9, 0, 250)]).ok, true, "an overdrawn account reconciles to a negative statement balance");
// explaining a difference
assert.deepEqual(explainDifference(500, all), [3]);
assert.deepEqual(explainDifference(-350, all)?.sort(), [2, 4], "a 300 credit and a 50 credit explain a 350 shortfall");
assert.deepEqual(explainDifference(450, all)?.sort(), [3, 4]);
assert.equal(explainDifference(12345, all), null);
assert.deepEqual(explainDifference(0, all), []);

// cash flow: indirect method ties to the change in cash
const mv = (code: string, name: string, type: "asset" | "liability" | "equity", debit: number, credit: number) => ({ code, name, type, debit, credit });
// profit 300; owner puts in 1000; sells on credit 500 (receivable up); buys stock 200 on credit (stock up, payables up); pays 50 of payables; cash movement = 1000+300-500... worked below
const cf = buildCashFlow(300, [mv("1100", "Accounts Receivable", "asset", 500, 0), mv("1200", "Inventory", "asset", 200, 0), mv("2000", "Accounts Payable", "liability", 50, 200), mv("3000", "Owner Capital", "equity", 0, 1000)], 0, 750);
assert.equal(cf.operating, 300 - 500 - 200 + 150); assert.equal(cf.totalFinancing, 1000); assert.equal(cf.netChange, 750); assert.equal(cf.reconciled, true);
assert.equal(cf.workingCapital.find(l => l.code === "1100")?.amount, -500); assert.equal(cf.workingCapital.find(l => l.code === "2000")?.amount, 150);
assert.match(cf.workingCapital.find(l => l.code === "1100")!.name, /Increase in/);
assert.equal(buildCashFlow(300, [], 0, 700).reconciled, false, "a gap is reported, not hidden"); assert.equal(buildCashFlow(300, [], 0, 700).difference, 400);
const cf2 = buildCashFlow(0, [mv("1500", "Equipment", "asset", 400, 0), mv("2500", "Bank loan", "liability", 0, 400)], 100, 100);
assert.equal(cf2.totalInvesting, -400); assert.equal(cf2.totalFinancing, 400); assert.equal(cf2.operating, 0); assert.equal(cf2.reconciled, true);
assert.equal(buildCashFlow(0, [mv("1100", "AR", "asset", 5, 5)], 10, 10).workingCapital.length, 0, "no-effect accounts are left out");
// closing entry
const cl = buildClosingLines([{ code: "4000", name: "Sales", type: "income", net: 1000 }, { code: "5000", name: "COGS", type: "expense", net: -400 }, { code: "6000", name: "Rent", type: "expense", net: -100 }, { code: "6900", name: "Other", type: "expense", net: 0 }])!;
assert.equal(cl.netProfit, 500); assert.equal(cl.lines.length, 4);
assert.equal(cl.lines.reduce((s, l) => s + (l.debitTzs ?? 0), 0), cl.lines.reduce((s, l) => s + (l.creditTzs ?? 0), 0), "closing entry balances");
assert.deepEqual(cl.lines.at(-1), { accountCode: "3100", description: "Profit for the year to retained earnings", creditTzs: 500 });
const loss = buildClosingLines([{ code: "4000", name: "Sales", type: "income", net: 100 }, { code: "6000", name: "Rent", type: "expense", net: -300 }])!;
assert.equal(loss.netProfit, -200); assert.equal(loss.lines.at(-1)?.debitTzs, 200);
assert.equal(buildClosingLines([{ code: "4000", name: "Sales", type: "income", net: 0 }]), null);
assert.equal(buildClosingLines([])?.lines, undefined);
console.log("accounting tests passed");
