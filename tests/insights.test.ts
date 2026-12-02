import assert from "node:assert/strict";
import { buildTrend, incomeDirection, forecastCash, weeklyRate, detectExpenseSpikes, detectTrendExceptions, detectDuplicates, budgetVariance, monthsBetween, buildAlerts, customerProfitability, supplierScorecard, prevMonth, lastCompleteMonth } from "../src/insightsCalc.ts";
import type { MonthRow } from "../src/insightsCalc.ts";

// months
assert.equal(prevMonth("2026-01"), "2025-12");
assert.equal(lastCompleteMonth("2026-11-26"), "2026-10");
assert.deepEqual(monthsBetween("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
assert.throws(() => monthsBetween("2026-05", "2026-01"));

// trend
const m = (month: string, income: number, expenses: number, costOfSales = 0): MonthRow => ({ month, income, expenses, costOfSales, netProfit: income - expenses });
const rows = [m("2026-05", 1000, 600, 400), m("2026-06", 1200, 700, 480), m("2026-07", 900, 700, 450), m("2026-08", 1500, 800, 600), m("2026-09", 1600, 800, 640), m("2026-10", 1700, 900, 680)];
const t = buildTrend(rows);
assert.equal(t[0].incomeChangePct, null);
assert.equal(t[1].incomeChangePct, 20);
assert.equal(t[2].incomeAvg3, Math.round((1000 + 1200 + 900) / 3));
assert.equal(t[1].grossMarginPct, 60);
assert.equal(incomeDirection(rows).direction, "up");
assert.equal(incomeDirection(rows.slice(0, 3)).direction, "flat");

// forecast: overdue in week 1, due dates land in the right week, run rate continues, totals add up
assert.equal(weeklyRate(900_000, 90), 70_000);
const f = forecastCash({ today: "2026-11-26", openingCash: 1_000_000, weeks: 4,
  receivables: [{ dueDate: "2026-11-01", outstanding: 300_000 }, { dueDate: "2026-12-05", outstanding: 200_000 }, { dueDate: "2027-03-01", outstanding: 999 }],
  payables: [{ dueDate: "2026-11-20", outstanding: 500_000 }, { dueDate: "2026-12-12", outstanding: 100_000 }], weeklyRunIn: 100_000, weeklyRunOut: 150_000 });
assert.equal(f.weeks.length, 4);
assert.equal(f.weeks[0].collections, 300_000);          // overdue invoice expected in week 1
assert.equal(f.weeks[0].supplierPayments, 500_000);      // overdue bill paid in week 1
assert.equal(f.weeks[1].collections, 200_000);           // 5 Dec is 9 days out -> week 2
assert.equal(f.weeks[2].supplierPayments, 100_000);      // 12 Dec is 16 days out -> week 3
assert.equal(f.weeks[0].closing, 1_000_000 + 300_000 + 100_000 - 500_000 - 150_000);
assert.equal(f.endingCash, 1_000_000 + 300_000 + 200_000 - 600_000 + 4 * (100_000 - 150_000));
assert.equal(f.weeks.reduce((s, w) => s + w.net, 1_000_000), f.endingCash);
assert.equal(f.firstNegativeWeek, null);
const bad = forecastCash({ today: "2026-11-26", openingCash: 100_000, weeks: 6, receivables: [], payables: [], weeklyRunIn: 0, weeklyRunOut: 60_000 });
assert.equal(bad.firstNegativeWeek, 2);
assert.equal(bad.lowestWeek, 6);

// expense spikes
const hist = (code: string, name: string, amts: number[], start = "2026-04") => { let mo = start; return amts.map(a => { const r = { code, name, month: mo, amount: a }; const [y, x] = mo.split("-").map(Number); mo = new Date(Date.UTC(y, x, 1)).toISOString().slice(0, 7); return r; }); };
const h1 = [...hist("6000", "Rent", [300_000, 300_000, 300_000, 300_000, 300_000, 300_000, 300_000]), ...hist("6100", "Utilities", [80_000, 90_000, 85_000, 80_000, 95_000, 88_000, 400_000]), ...hist("6200", "Fuel", [10_000, 12_000, 11_000, 10_000, 11_000, 10_000, 30_000])];
const sp = detectExpenseSpikes(h1, "2026-10");
assert.equal(sp.length, 1, "rent is flat, fuel rise is below the TZS 50,000 floor");
assert.match(sp[0].title, /Utilities/);
assert.equal(sp[0].severity, "high");
assert.equal(detectExpenseSpikes(hist("6100", "Utilities", [100_000, 100_000, 900_000], "2026-08"), "2026-10").length, 0, "needs 3 earlier months");

// trend exceptions
const ex = detectTrendExceptions([m("2026-07", 1_000_000, 0, 600_000), m("2026-08", 1_050_000, 0, 630_000), m("2026-09", 980_000, 0, 590_000), m("2026-10", 500_000, 0, 350_000)], "2026-10");
assert.ok(ex.some(e => e.kind === "income_drop" && e.severity === "high"));
assert.ok(ex.some(e => e.kind === "margin_drop"));
assert.equal(detectTrendExceptions([m("2026-10", 1, 0)], "2026-10").length, 0);

// duplicates
const d = detectDuplicates([{ id: 1, date: "2026-11-02", amount: 50_000, description: "Fuel", category: "Fuel", payment_method: "Cash" }, { id: 2, date: "2026-11-02", amount: 50_000, description: "fuel ", category: "Fuel", payment_method: "Cash" }, { id: 3, date: "2026-11-02", amount: 50_000, description: "Fuel", category: "Fuel", payment_method: "Bank" }]);
assert.equal(d.length, 1); assert.equal(d[0].amount, 50_000); assert.match(d[0].detail, /TXN-000001, TXN-000002/);

// budgets
assert.equal(budgetVariance({ code: "6000", name: "Rent", type: "expense", budget: 100, actual: 101 }).status, "over");
assert.equal(budgetVariance({ code: "6000", name: "Rent", type: "expense", budget: 100, actual: 90 }).status, "watch");
assert.equal(budgetVariance({ code: "6000", name: "Rent", type: "expense", budget: 100, actual: 50 }).variance, 50);
assert.equal(budgetVariance({ code: "4000", name: "Sales", type: "income", budget: 100, actual: 120 }).status, "met");
assert.equal(budgetVariance({ code: "4000", name: "Sales", type: "income", budget: 100, actual: 80 }).variance, -20);
assert.equal(budgetVariance({ code: "6000", name: "Rent", type: "expense", budget: 0, actual: 5 }).usedPct, null);

// alerts are sorted most serious first
const al = buildAlerts({ forecast: bad, receivables90plus: 300, receivablesTotal: 1000, payablesOverdue: 50, payablesOverdueCount: 2, lowStock: [{ name: "Rice", onHand: "2 kg", warnAt: "5" }],
  budgets: [budgetVariance({ code: "6000", name: "Rent", type: "expense", budget: 100, actual: 150 })], exceptions: sp });
assert.equal(al[0].severity, "high");
assert.deepEqual(al.map(a => a.severity), [...al.map(a => a.severity)].sort((a, b) => ["high", "medium", "low"].indexOf(a) - ["high", "medium", "low"].indexOf(b)));
assert.ok(al.some(a => a.area === "cash") && al.some(a => a.area === "stock") && al.some(a => a.area === "budget"));
assert.equal(buildAlerts({ forecast: null, receivables90plus: 0, receivablesTotal: 0, payablesOverdue: 0, payablesOverdueCount: 0, lowStock: [], budgets: [], exceptions: [] }).length, 0);

// customer profit: one sale split over two invoices shares its cost by amount; manual invoice is untracked
const cp = customerProfitability(
  [{ docId: 1, customerId: 10, customerName: "Asha", net: 600, outstanding: 600, eventId: 5 }, { docId: 2, customerId: 10, customerName: "Asha", net: 400, outstanding: 0, eventId: 5 },
   { docId: 3, customerId: 11, customerName: "Juma", net: 1000, outstanding: 0, eventId: null }, { docId: 4, customerId: 12, customerName: "Neema", net: 500, outstanding: 0, eventId: 6 }],
  [{ eventId: 5, net: 1000, cost: 700 }, { eventId: 6, net: 500, cost: 200 }]);
const asha = cp.find(c => c.customerId === 10)!, juma = cp.find(c => c.customerId === 11)!;
assert.equal(asha.revenue, 1000); assert.equal(asha.cost, 700); assert.equal(asha.profit, 300); assert.equal(asha.marginPct, 30); assert.equal(asha.outstanding, 600);
assert.equal(juma.cost, 0); assert.equal(juma.untrackedRevenue, 1000); assert.equal(juma.marginPct, null);
assert.equal(cp[0].customerId, 11, "sorted by profit");
assert.equal(cp.reduce((s, c) => s + c.cost, 0), 900, "no cost is lost or invented by the split");

// supplier scorecard
const sc = supplierScorecard(
  [{ id: 1, supplierId: 1, supplierName: "Alpha", date: "2026-10-01", due: "2026-10-31", total: 1000, outstanding: 400, void: false },
   { id: 2, supplierId: 1, supplierName: "Alpha", date: "2026-11-01", due: "2026-12-01", total: 500, outstanding: 500, void: false },
   { id: 3, supplierId: 2, supplierName: "Beta", date: "2026-11-10", due: "2026-11-20", total: 3000, outstanding: 0, void: false },
   { id: 4, supplierId: 2, supplierName: "Beta", date: "2026-11-11", due: "2026-11-20", total: 9999, outstanding: 0, void: true }],
  [{ billId: 1, date: "2026-10-21", amount: 500, isDebitNote: false }, { billId: 1, date: "2026-10-25", amount: 100, isDebitNote: true }, { billId: 3, date: "2026-11-20", amount: 3000, isDebitNote: false }], "2026-11-26");
const alpha = sc.find(s => s.supplierId === 1)!;
assert.equal(alpha.billed, 1500); assert.equal(alpha.paid, 500); assert.equal(alpha.returned, 100); assert.equal(alpha.outstanding, 900);
assert.equal(alpha.overdue, 400, "bill 1 is past due and unpaid in part; bill 2 is not yet due");
assert.equal(alpha.avgDaysToPay, 20);
assert.equal(sc[0].name, "Beta", "largest spend first");
assert.equal(sc.reduce((s, x) => s + x.sharePct, 0) > 99.8, true);
assert.equal(sc.find(s => s.supplierId === 2)!.bills, 1, "reversed bill ignored");
console.log("insights tests passed");
