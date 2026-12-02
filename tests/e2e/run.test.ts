import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const { initialise } = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), F = await imp("fiscalDb.ts");
const AC = await imp("accountingDb.ts"), PD = await imp("periodDb.ts"), R = await imp("reconcile.ts"), PU = await imp("purchasingDb.ts"), IN = await imp("insightsDb.ts"), D = await imp("db.ts");

await initialise(); await L.initialiseLedger(); await AC.initialiseAccounting(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await F.initialiseFiscal(); await PU.initialisePurchasing(); await IN.initialiseInsights();
const d = await D.db();
const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
const bal = async (code: string) => (await L.getTrialBalance("2099-12-31")).find((r: any) => r.code === code)?.balance ?? 0;
await d.execute("INSERT INTO users(name,role,perms,username,pin_salt,pin_hash) VALUES('Owner','owner','[]','owner','x','x')");
const actor = { userId: 1 };

const sup = await P.createParty("supplier", { name: "Alpha Traders" }), cus = await P.createParty("customer", { name: "Asha Shop" });
const rice = (await I.saveItem({ code: "RICE", name: "Rice 1kg", kind: "stock", unit: "kg", price: 3500, vat: "none", reorderMilli: 20_000 })).id;
const oil = (await I.saveItem({ code: "OIL", name: "Oil 1L", kind: "stock", unit: "L", price: 6000, vat: "none" })).id;

// ---- purchase order ----
const po = await PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-10-01", expectedDate: "2026-10-10", note: "Monthly", lines: [{ itemId: rice, qtyMilli: 100_000, unitCost: 2000 }, { itemId: oil, qtyMilli: 50_000, unitCost: 4000 }], userId: 1 });
assert.equal(po.number, "PO-000001");
await assert.rejects(PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-10-01", expectedDate: "2026-10-10", lines: [{ itemId: rice, qtyMilli: 1000, unitCost: 1 }, { itemId: rice, qtyMilli: 1000, unitCost: 1 }] }), /twice/);
let pos = await PU.listPurchaseOrders("2026-11-26");
assert.equal(pos[0].status, "open"); assert.equal(pos[0].value, 400_000); assert.equal(pos[0].late, true);

// ---- goods received (part), VAT-exempt, with freight ----
const vat = { vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false };
const g1 = await PU.receiveGoods({ poId: po.id, date: "2026-10-05", dueDate: "2026-11-04", reference: "INV-A1", extraCost: 10_000, extraCostNote: "Freight", ...vat, userId: 1,
  lines: [{ poLineId: pos[0].lines[0].id, itemId: rice, qtyMilli: 60_000, lineTotal: 120_000 }] });
assert.equal(g1.number, "GRN-000001");
assert.equal(await bal("1200"), 130_000, "stock = line + freight");
assert.equal(await bal("2000"), 130_000, "supplier bill includes freight");
assert.equal(g1.net, 130_000);
pos = await PU.listPurchaseOrders("2026-11-26");
assert.equal(pos[0].status, "partial"); assert.equal(pos[0].lines[0].received, 60_000); assert.equal(pos[0].lines[0].remaining, 40_000);
await assert.rejects(PU.receiveGoods({ poId: po.id, date: "2026-10-06", dueDate: "2026-11-04", ...vat, lines: [{ poLineId: pos[0].lines[0].id, itemId: rice, qtyMilli: 50_000, lineTotal: 100_000 }] }), /only 40 is still due/);
const g2 = await PU.receiveGoods({ poId: po.id, date: "2026-10-12", dueDate: "2026-11-11", ...vat, lines: [{ poLineId: pos[0].lines[0].id, itemId: rice, qtyMilli: 40_000, lineTotal: 80_000 }, { poLineId: pos[0].lines[1].id, itemId: oil, qtyMilli: 50_000, lineTotal: 200_000 }] });
pos = await PU.listPurchaseOrders("2026-11-26");
assert.equal(pos[0].status, "received"); assert.equal(pos[0].late, false);
assert.equal(await bal("1200"), 130_000 + 280_000); assert.equal(await bal("2000"), 410_000);
assert.equal((await PU.listReceipts()).length, 2);

// ---- sell some stock to a customer on credit (for profit by customer) ----
const sale = await I.sellStock({ date: "2026-10-20", customerId: cus, dueDate: "2026-11-19", lines: [{ itemId: rice, qtyMilli: 30_000 }], vat: { registered: false, rate: 18 }, actor });
assert.equal(sale.total, 105_000);
const avgRice = Math.round(130_000 / 60_000 * 1000) / 1000; // before the second receipt
const cost = sale.cogs;
const cp = await IN.getCustomerProfitability("2026-01-01", "2026-12-31");
assert.equal(cp.length, 1); assert.equal(cp[0].revenue, 105_000); assert.equal(cp[0].cost, cost); assert.equal(cp[0].profit, 105_000 - cost); assert.ok(cp[0].marginPct > 0);

// ---- supplier return / debit note against bill 2 (rice + oil) ----
const returnable = await PU.listReturnableBills();
const b2 = returnable.find((b: any) => b.number === g2.billNumber)!;
assert.ok(b2, "bill from GRN 2 can be credited"); assert.equal(b2.items.length, 2);
const stockBefore = await bal("1200"), apBefore = await bal("2000");
await assert.rejects(PU.createSupplierReturn({ billId: b2.billId, date: "2026-10-15", reason: "x", lines: [{ itemId: oil, qtyMilli: 60_000, credit: 1000 }] }), /only 50 of this bill/);
await assert.rejects(PU.createSupplierReturn({ billId: b2.billId, date: "2026-10-15", reason: "x", lines: [{ itemId: oil, qtyMilli: 10_000, credit: 999_999_999 }] }), /more than the bill still owes/);
const dn = await PU.createSupplierReturn({ billId: b2.billId, date: "2026-10-15", reason: "Damaged bottles", lines: [{ itemId: oil, qtyMilli: 10_000, credit: 45_000 }], userId: 1 });
assert.equal(dn.number, "DN-000001"); assert.equal(dn.gross, 45_000);
// oil average cost is 4,000 each -> 40,000 stock out; credit 45,000 -> 5,000 to cost of goods sold (credit)
assert.equal(await bal("2000"), apBefore - 45_000, "supplier owes less");
assert.equal(await bal("1200"), stockBefore - 40_000, "inventory reduced at stock cost");
assert.equal((await sel("SELECT qty_milli FROM items WHERE id=?", [oil]))[0].qty_milli, 40_000);
await assert.rejects(PU.createSupplierReturn({ billId: b2.billId, date: "2026-10-16", reason: "again", lines: [{ itemId: oil, qtyMilli: 45_000, credit: 1000 }] }), /only 40 of this bill/);
const rets = await PU.listSupplierReturns(); assert.equal(rets.length, 1); assert.equal(rets[0].reversed, false);
assert.equal((await P.getDocuments({ id: b2.billId }))[0].outstanding_tzs, 280_000 - 45_000, "bill outstanding reduced");

// ---- everything still agrees: trial balance, subledgers, stock, purchasing ----
const checks = [...(await L.runIntegrityChecks()), ...(await R.reconciliationChecks()), ...(await I.stockChecks()), ...(await PU.purchasingChecks())];
for (const c of checks) assert.ok(c.ok, `${c.name}: ${c.detail}`);
assert.equal((await L.getBalanceSheet("2026-12-31")).balanced, true);

// ---- supplier statement and scorecard ----
await P.recordPayment({ documentId: (await P.getDocuments({ docType: "bill" })).find((b: any) => b.number === g1.billNumber).id, payDate: "2026-10-25", amountTzs: 50_000, accountCode: "1020", reference: "M-Pesa" });
const st = await PU.getSupplierStatement(sup, "2026-10-01", "2026-11-30");
assert.equal(st.opening, 0); assert.equal(st.totalCharges, 410_000); assert.equal(st.totalCredits, 95_000); assert.equal(st.closing, 315_000);
assert.ok(st.lines.some((l: any) => l.kind === "debit_note" && l.ref === "DN-000001"));
assert.equal(st.aging.total, 315_000);
assert.equal(st.closing, await bal("2000"), "statement closing equals the ledger payables balance");
const sc = await IN.getSupplierScores("2026-01-01", "2026-12-31");
assert.equal(sc[0].billed, 410_000); assert.equal(sc[0].returned, 45_000); assert.equal(sc[0].paid, 50_000); assert.equal(sc[0].outstanding, 315_000);

// ---- reversing the return from the Stock page restores everything ----
await I.voidStockEvent(Number(rets[0].stockReference.slice(4)), "2026-10-30", "Supplier credit cancelled", actor);
assert.equal(await bal("2000"), apBefore - 50_000, "payables back (less the 50,000 paid meanwhile)"); assert.equal(await bal("1200"), stockBefore, "stock value back");
assert.equal((await sel("SELECT qty_milli FROM items WHERE id=?", [oil]))[0].qty_milli, 50_000);
assert.equal((await PU.listSupplierReturns())[0].reversed, true);
for (const c of [...(await R.reconciliationChecks()), ...(await I.stockChecks()), ...(await PU.purchasingChecks())]) assert.ok(c.ok, `${c.name}: ${c.detail}`);
// and it can be returned again once reversed
await PU.createSupplierReturn({ billId: b2.billId, date: "2026-11-01", reason: "Retry", lines: [{ itemId: oil, qtyMilli: 50_000, credit: 200_000 }] });
for (const c of [...(await R.reconciliationChecks()), ...(await I.stockChecks()), ...(await PU.purchasingChecks())]) assert.ok(c.ok, `${c.name}: ${c.detail}`);

// ---- cancelled PO cannot receive ----
const po2 = await PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-11-01", expectedDate: "2026-11-05", lines: [{ itemId: rice, qtyMilli: 1000, unitCost: 1 }] });
await PU.cancelPurchaseOrder(po2.id, "Changed mind");
await assert.rejects(PU.receiveGoods({ poId: po2.id, date: "2026-11-02", dueDate: "2026-11-30", ...vat, lines: [{ itemId: rice, qtyMilli: 1000, lineTotal: 1000 }] }), /cancelled/);
assert.equal((await PU.listPurchaseOrders("2026-11-26")).find((p: any) => p.id === po2.id).status, "cancelled");
// a failed receipt leaves nothing behind
const nBills = (await sel("SELECT COUNT(*) n FROM documents"))[0].n, nEv = (await sel("SELECT COUNT(*) n FROM stock_events"))[0].n;
await assert.rejects(PU.receiveGoods({ poId: po.id, date: "2026-11-02", dueDate: "2026-11-30", ...vat, lines: [{ poLineId: 99999, itemId: rice, qtyMilli: 1000, lineTotal: 1000 }] }));
assert.equal((await sel("SELECT COUNT(*) n FROM documents"))[0].n, nBills); assert.equal((await sel("SELECT COUNT(*) n FROM stock_events"))[0].n, nEv);

// ---- budgets ----
await IN.saveBudget("5000", "2026-10", "2026-12", 150_000);
await IN.saveBudget("4000", "2026-10", "2026-10", 100_000);
const bud = await IN.getBudgetVsActual("2026-10");
const cogsB = bud.find((b: any) => b.code === "5000"), salesB = bud.find((b: any) => b.code === "4000");
assert.equal(cogsB.budget, 150_000); assert.equal(cogsB.actual, cost); assert.equal(salesB.type, "income");
assert.equal((await IN.getBudgetVsActual("2026-12")).length, 1);
await IN.saveBudget("5000", "2026-12", "2026-12", 0);
assert.equal((await IN.getBudgetVsActual("2026-12")).length, 0, "amount 0 removes the budget");
await assert.rejects(IN.saveBudget("1000", "2026-10", "2026-10", 5), /income or expense/);

// ---- insights overview runs against real data ----
const ins = await IN.getInsights("2026-11-26");
assert.ok(ins.trend.length >= 2); assert.equal(ins.forecast.weeks.length, 13);
assert.equal(ins.basis.openInvoices, 105_000);
assert.equal(ins.forecast.weeks.reduce((s: number, w: any) => s + w.collections, 0), 105_000, "the open invoice is expected once");
assert.ok(ins.alerts.some((a: any) => a.area === "suppliers"), "overdue supplier bills raise an alert");
assert.ok(!ins.alerts.some((a: any) => a.area === "stock"), "rice: 70 kg on hand, warning level 20 kg");

// ---- accounting: validation, comparatives, activity, reconciliation, posting checks ----
await assert.rejects(L.postJournalEntry({ date: "2026-02-31", description: "x", lines: [{ accountCode: "1010", debitTzs: 5 }, { accountCode: "3000", creditTzs: 5 }] }), /valid date/);
await assert.rejects(L.postJournalEntry({ date: "2026-11-01", description: "x", lines: [{ accountCode: "1100", debitTzs: 5 }, { accountCode: "4000", creditTzs: 5 }] }), /control account/);
await assert.rejects(L.postJournalEntry({ date: "2026-11-01", description: "x", lines: [{ accountCode: "6900", debitTzs: 5 }, { accountCode: "2000", creditTzs: 5 }] }), /control account/);
const bank0 = await bal("1010");
const mj = (date: string, desc: string, lines: any[]) => L.postJournalEntry({ date, description: desc, lines });
const j1 = await mj("2026-11-02", "Deposit", [{ accountCode: "1010", debitTzs: 500_000 }, { accountCode: "3000", creditTzs: 500_000 }]);
const j2 = await mj("2026-11-05", "Rent", [{ accountCode: "6000", debitTzs: 120_000 }, { accountCode: "1010", creditTzs: 120_000 }]);
const j3 = await mj("2026-11-20", "Cheque not yet cashed", [{ accountCode: "6300", debitTzs: 30_000 }, { accountCode: "1010", creditTzs: 30_000 }]);
// comparatives
const ci = await AC.getComparativeIncome("2026-11-01", "2026-11-30", "previous_period");
assert.deepEqual(ci.previous, { from: "2026-10-02", to: "2026-10-31" });
const rentRow = ci.operatingExpenses.find((r: any) => r.code === "6000"); assert.equal(rentRow.current, 120_000); assert.equal(rentRow.previous, 0); assert.equal(rentRow.changePct, null);
const is = await L.getIncomeStatement("2026-11-01", "2026-11-30");
assert.equal(ci.totals.netProfit.current, is.netProfit); assert.equal(ci.totals.income.current, is.totalIncome);
const cb = await AC.getComparativeBalance("2026-11-01", "2026-11-30", "previous_year");
assert.equal(cb.totals.assets.current, cb.totals.liabilitiesAndEquity.current, "balance sheet balances at the end date");
assert.equal(cb.totals.assets.previous, cb.totals.liabilitiesAndEquity.previous, "and at the comparison date");
await assert.rejects(AC.getComparativeIncome("2026-11-30", "2026-11-01", "previous_year"));
// account activity
const act = await AC.getAccountActivity("1010", "2026-11-01", "2026-11-30");
assert.equal(act.closing, await bal("1010"), "closing balance agrees with the trial balance");
assert.equal(act.opening + act.debits - act.credits, act.closing, "debit-normal account: opening + debits - credits = closing");
assert.ok(act.rows.some((r: any) => r.entryNumber === j2.entryNumber));
assert.equal(act.monthly.at(-1).closing, act.closing);
assert.equal(act.bySource.find((s: any) => s.sourceType === "manual").entries, 3);
await assert.rejects(AC.getAccountActivity("9999", "2026-11-01", "2026-11-30"), /not found/);
// reconciliation: statement shows the deposit and the rent, not the cheque
const ws = await AC.getReconciliationWorksheet("1010", "2026-11-30");
assert.equal(ws.clearedOpening, 0); assert.equal(ws.ledgerBalance, await bal("1010"));
const ids = (n: string) => ws.lines.find((l: any) => l.entryNumber === n).lineId;
const stmt = ws.ledgerBalance + 30_000;
await assert.rejects(AC.saveReconciliation({ code: "1010", statementDate: "2026-11-30", statementBalance: stmt, lineIds: [ids(j1.entryNumber)] }), /Difference/);
const others = ws.lines.filter((l: any) => ![j1.entryNumber, j2.entryNumber, j3.entryNumber].includes(l.entryNumber)).map((l: any) => l.lineId);
const rec = await AC.saveReconciliation({ code: "1010", statementDate: "2026-11-30", statementBalance: stmt, lineIds: [...others, ids(j1.entryNumber), ids(j2.entryNumber)], userId: 1 });
assert.equal(rec.unreconciledLedgerDifference, -30_000);
const ws2 = await AC.getReconciliationWorksheet("1010", "2026-12-15");
assert.equal(ws2.lines.length, 1, "only the uncleared cheque remains"); assert.equal(ws2.clearedOpening, stmt);
await assert.rejects(AC.saveReconciliation({ code: "1010", statementDate: "2026-11-15", statementBalance: stmt, lineIds: [] }), /already reconciled/);
// next statement: cheque clears
const rec2 = await AC.saveReconciliation({ code: "1010", statementDate: "2026-12-15", statementBalance: await bal("1010"), lineIds: [ws2.lines[0].lineId] });
assert.equal(rec2.items, 1);
await assert.rejects(AC.undoLastReconciliation("1010", " "), /reason/);
await AC.undoLastReconciliation("1010", "Wrong statement");
assert.equal((await AC.getReconciliationWorksheet("1010", "2026-12-15")).lines.length, 1, "undo releases the entries");
const hist = await AC.listReconciliations("1010"); assert.equal(hist[0].undone, true); assert.equal(hist.length, 2);
assert.ok((await sel("SELECT 1 FROM audit_log WHERE event_type='RECONCILE_UNDO'")).length === 1);
await assert.rejects(AC.getReconciliationWorksheet("4000", "2026-12-15"), /asset or liability/);
// a reversed entry stays reconciled: its reversal is a separate line
// posting checks: clean on healthy data, and they catch damage
let pc = await AC.postingChecks();
assert.deepEqual(pc.filter((c: any) => !c.ok), [], "no false positives on healthy data: " + JSON.stringify(pc.filter((c: any) => !c.ok)));
await d.execute("INSERT INTO journal_entries(entry_number,entry_date,description,source_type,source_id) VALUES('JE-ORPHAN','2026-11-03','orphan','invoice','99999')");
await d.execute("INSERT INTO journal_entries(entry_number,entry_date,description,source_type,source_id) VALUES('JE-ALIEN','2026-11-03','alien','mystery','1')");
pc = await AC.postingChecks();
assert.ok(pc.find((c: any) => c.name.includes("points to the record") && !c.ok)?.detail.includes("JE-ORPHAN"));
assert.ok(pc.find((c: any) => c.name.includes("recognised source") && !c.ok)?.detail.includes("JE-ALIEN"));
await d.execute("DELETE FROM journal_entries WHERE entry_number IN ('JE-ORPHAN','JE-ALIEN')");
assert.deepEqual((await AC.postingChecks()).filter((c: any) => !c.ok), []);
// damage a stock link: the check must notice, and recover once restored
const lk = (await sel("SELECT * FROM stock_event_links LIMIT 1"))[0];
await d.execute("DELETE FROM stock_event_links WHERE event_id=? AND journal_entry_id=?", [lk.event_id, lk.journal_entry_id]);
assert.ok((await AC.postingChecks()).find((c: any) => c.name.includes("stock movement") && !c.ok)?.detail.includes("STK-"), "a valued stock movement with no journal is reported");
await d.execute("INSERT INTO stock_event_links(event_id,journal_entry_id) VALUES(?,?)", [lk.event_id, lk.journal_entry_id]);
assert.deepEqual((await AC.postingChecks()).filter((c: any) => !c.ok), []);

// ---- v0.14.3: journal numbering, cash flow, period lock, year-end close ----
// numbering: many simultaneous postings get distinct, gapless numbers that equal the row id
const burst = await Promise.all(Array.from({ length: 15 }, (_, i) => mj("2026-11-25", `Burst ${i}`, [{ accountCode: "6900", debitTzs: 1000 + i }, { accountCode: "1000", creditTzs: 1000 + i }])));
assert.equal(new Set(burst.map((b: any) => b.entryNumber)).size, 15, "no two journals share a number");
assert.ok(burst.every((b: any) => b.entryNumber === `JE-${String(b.id).padStart(6, "0")}`));
const ids2 = burst.map((b: any) => b.id).sort((a: number, b: number) => a - b); assert.equal(ids2[14] - ids2[0], 14, "consecutive");
assert.equal((await sel("SELECT COUNT(*) n FROM journal_entries WHERE entry_number LIKE 'TMP-%'"))[0].n, 0);
// cash flow ties to the change in cash for any range
for (const [f, t] of [["2026-01-01", "2026-12-31"], ["2026-10-01", "2026-10-31"], ["2026-11-01", "2026-11-30"], ["2026-11-25", "2026-11-25"]]) {
  const cf = await AC.getCashFlow(f, t);
  assert.equal(cf.flow.reconciled, true, `cash flow ${f}..${t} ties: difference ${cf.flow.difference}`);
  const pos = await L.getCashPosition(new Date(Date.parse(f) - 86400000).toISOString().slice(0, 10), t);
  assert.equal(cf.flow.openingCash, pos.opening); assert.equal(cf.flow.closingCash, pos.closing);
  assert.equal(cf.flow.profit, (await L.getIncomeStatement(f, t)).netProfit);
}
const cfNov = await AC.getCashFlow("2026-11-01", "2026-11-30");
assert.ok(cfNov.flow.financing.some((l: any) => l.code === "3000" && l.amount === 500_000), "the 500,000 deposit from owner capital is financing");
await assert.rejects(AC.getCashFlow("2026-11-30", "2026-11-01"));
// period lock
let isOct = await L.getIncomeStatement("2026-10-01", "2026-10-31"), anBefore = await L.getManagementAnalytics("2026-10-01", "2026-10-31");
assert.ok(isOct.totalIncome > 0, "October has income to close");
await assert.rejects(PD.setPeriodLock({ date: "2026-10-31", reason: " ", today: "2026-11-27" }), /reason/);
await assert.rejects(PD.setPeriodLock({ date: "2026-12-31", reason: "x", today: "2026-11-27" }), /future/);
await assert.rejects(PD.setPeriodLock({ date: "2026-02-30", reason: "x", today: "2026-11-27" }), /real date/);
await PD.setPeriodLock({ date: "2026-10-15", reason: "Mid-October check", today: "2026-11-27", userId: 1 });
await assert.rejects(mj("2026-10-15", "late entry", [{ accountCode: "6900", debitTzs: 5 }, { accountCode: "1000", creditTzs: 5 }]), /closed through 2026-10-15/);
const nTx = (await sel("SELECT COUNT(*) n FROM transactions"))[0].n, nJ = (await sel("SELECT COUNT(*) n FROM journal_entries"))[0].n;
await assert.rejects(L.addTransactionWithJournal({ date: "2026-10-10", kind: "expense", category: "Rent", description: "late rent", amount: 1000, payment_method: "Cash" }), /closed through/);
assert.equal((await sel("SELECT COUNT(*) n FROM transactions"))[0].n, nTx, "a refused posting leaves no transaction behind"); assert.equal((await sel("SELECT COUNT(*) n FROM journal_entries"))[0].n, nJ);
await assert.rejects(L.reverseJournalEntry((await sel("SELECT id FROM journal_entries WHERE entry_number=?", [j1.entryNumber]))[0].id, "2026-10-20", "back-dated", undefined), /closed through|earlier than/);
await mj("2026-10-16", "first day after the lock", [{ accountCode: "6900", debitTzs: 7 }, { accountCode: "1000", creditTzs: 7 }]);
await PD.setPeriodLock({ date: null, reason: "Check finished", today: "2026-11-27" });
assert.equal((await PD.getPeriodStatus()).lockedThrough, null);
// year-end close through 31 Oct
isOct = await L.getIncomeStatement("2026-10-01", "2026-10-31"); anBefore = await L.getManagementAnalytics("2026-10-01", "2026-10-31");
const pv = await PD.previewClose("2026-10-31");
assert.equal(pv.netProfit, (await L.getIncomeStatement("0000-01-01", "2026-10-31")).netProfit, "preview equals the profit to date");
await assert.rejects(PD.closeYear({ through: "2026-12-31", today: "2026-11-27" }), /before it has ended/);
await assert.rejects(PD.closeYear({ through: "2026-10-31", today: "2026-11-27", userId: 1 }).then(async () => PD.closeYear({ through: "2026-10-20", today: "2026-11-27" })), /already closed/);
const closes = (await PD.getPeriodStatus()).closes; assert.equal(closes.length, 1); assert.equal(closes[0].netProfit, pv.netProfit);
assert.equal((await PD.getPeriodStatus()).lockedThrough, "2026-10-31", "closing locks the year");
const ret = await bal("3100"); assert.equal(ret, pv.netProfit, "the profit is now in retained earnings");
assert.deepEqual((await L.getTrialBalance("2026-10-31")).filter((r: any) => (r.account_type === "income" || r.account_type === "expense") && r.balance !== 0), [], "income and expense accounts are zero after the close");
const bsAfter = await L.getBalanceSheet("2026-10-31"); assert.equal(bsAfter.balanced, true); assert.equal(bsAfter.currentEarnings, 0);
assert.equal((await L.getBalanceSheet("2026-11-30")).balanced, true);
assert.deepEqual(await L.getIncomeStatement("2026-10-01", "2026-10-31"), isOct, "the closed year still reports its profit and loss");
assert.deepEqual(await L.getManagementAnalytics("2026-10-01", "2026-10-31"), anBefore, "management analytics ignore the closing entry");
assert.equal((await AC.getCashFlow("2026-10-01", "2026-10-31")).flow.reconciled, true);
assert.ok((await AC.postingChecks()).every((c: any) => c.ok), "posting checks stay clean with a close in place: " + JSON.stringify((await AC.postingChecks()).filter((c: any) => !c.ok)));
await assert.rejects(mj("2026-10-31", "into closed year", [{ accountCode: "6900", debitTzs: 5 }, { accountCode: "1000", creditTzs: 5 }]), /closed through 2026-10-31/);
await assert.rejects(PD.setPeriodLock({ date: null, reason: "x", today: "2026-11-27" }), /Reopen year/);
await assert.rejects(PD.setPeriodLock({ date: "2026-09-30", reason: "x", today: "2026-11-27" }), /Reopen year/);
const closeJe = (await sel("SELECT id FROM journal_entries WHERE source_type='year_end_close' AND reversed_entry_id IS NULL"))[0].id;
await assert.rejects(L.reverseJournalEntry(closeJe, "2026-11-30", "manual", undefined), /year-end closing entry/);
await mj("2026-11-26", "November activity continues", [{ accountCode: "6900", debitTzs: 9 }, { accountCode: "1000", creditTzs: 9 }]);
// a second close needs a later date and only closes what is new
const pv2 = await PD.previewClose("2026-11-26"); assert.equal(pv2.netProfit, (await L.getIncomeStatement("2026-11-01", "2026-11-26")).netProfit, "only the new period is open");
// reopen restores everything
await assert.rejects(PD.reopenYear({ reason: "" }), /reason/);
const re = await PD.reopenYear({ reason: "Missed an invoice", userId: 1 });
assert.equal(re.lockedThrough, null);
assert.equal(await bal("3100"), 0, "retained earnings back to what it was");
assert.equal((await L.getBalanceSheet("2026-10-31")).currentEarnings, pv.netProfit);
assert.deepEqual(await L.getIncomeStatement("2026-10-01", "2026-10-31"), isOct); assert.deepEqual(await L.getManagementAnalytics("2026-10-01", "2026-10-31"), anBefore);
assert.equal((await PD.getPeriodStatus()).closes[0].undone, true);
await assert.rejects(PD.reopenYear({ reason: "again" }), /no year-end close/);
await mj("2026-10-20", "a missed October entry can now be posted", [{ accountCode: "6900", debitTzs: 11 }, { accountCode: "1000", creditTzs: 11 }]);
assert.ok((await sel("SELECT 1 FROM audit_log WHERE event_type='CLOSE_YEAR'")).length === 1 && (await sel("SELECT 1 FROM audit_log WHERE event_type='REOPEN_YEAR'")).length === 1 && (await sel("SELECT 1 FROM audit_log WHERE event_type='PERIOD_LOCK'")).length === 2);
// close again, then close the next period on top of it
await PD.closeYear({ through: "2026-10-31", today: "2026-11-27" }); await PD.closeYear({ through: "2026-11-26", today: "2026-11-27" });
assert.equal((await PD.getPeriodStatus()).lockedThrough, "2026-11-26");
const re2 = await PD.reopenYear({ reason: "Undo the later close only" }); assert.equal(re2.lockedThrough, "2026-10-31", "lock falls back to the previous close");
await PD.reopenYear({ reason: "Undo the first" });
assert.ok((await AC.postingChecks()).every((c: any) => c.ok), JSON.stringify((await AC.postingChecks()).filter((c: any) => !c.ok)));
assert.ok((await R.reconciliationChecks()).every((c: any) => c.ok), "AR/AP and document checks unaffected");
assert.ok((await L.runIntegrityChecks()).every((c: any) => c.ok), "ledger integrity checks unaffected: " + JSON.stringify((await L.runIntegrityChecks()).filter((c: any) => !c.ok)));

// ---- v0.14.4: item import ----
const IM = await imp("itemsCalc.ts");
const imp1 = IM.parseItemImport("Item Code,Item Name,UOM,Selling Price,Quantity,Cost Price,Type\r\nIMP-A,Apple,litre,1000,12,600,stock\r\nIMP-B,Mango,kg,2000,,,stock\r\nIMP-C,Cut,job,5000,,,service\r\n");
assert.deepEqual(imp1.errors, []); assert.equal(imp1.warnings.length, 1);
const ir1 = await I.importItems(imp1.rows, { date: "2026-11-27", postToLedger: true });
assert.equal(ir1.created, 3); assert.equal(ir1.opening, 1); assert.equal(ir1.openingTotal, 7200); assert.deepEqual(ir1.skippedOpening, []);
const apple = (await sel("SELECT id FROM items WHERE code='IMP-A'"))[0].id;
assert.equal((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_moves WHERE item_id=?", [apple]))[0].q, 12_000, "the imported quantity is on hand");
// importing the same file again: quantities are not counted twice, and the user is told
const ir2 = await I.importItems(imp1.rows, { date: "2026-11-27", postToLedger: true });
assert.equal(ir2.created, 0); assert.equal(ir2.updated, 3); assert.equal(ir2.opening, 0); assert.deepEqual(ir2.skippedOpening, ["IMP-A"]);
assert.equal((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_moves WHERE item_id=?", [apple]))[0].q, 12_000);
// a later file gives the quantity for an item imported earlier without one
const ir3 = await I.importItems(IM.parseItemImport("code,name,price,opening_qty,opening_unit_cost\r\nIMP-B,Mango,2000,30,1500\r\n").rows, { date: "2026-11-27", postToLedger: false });
assert.equal(ir3.updated, 1); assert.equal(ir3.opening, 1);
assert.deepEqual((await AC.postingChecks()).filter((c: any) => !c.ok), [], "posting checks stay clean after imports");

// ---- v0.14.5: the same action submitted twice at once (a double click) takes effect once ----
const dup = await mj("2026-11-26", "To be reversed twice", [{ accountCode: "6900", debitTzs: 100 }, { accountCode: "1000", creditTzs: 100 }]);
const rv = await Promise.allSettled([L.reverseJournalEntry(dup.id, "2026-11-27", "double click"), L.reverseJournalEntry(dup.id, "2026-11-27", "double click")]);
assert.equal(rv.filter(r => r.status === "fulfilled").length, 1, "one reversal succeeds");
assert.match(String((rv.find(r => r.status === "rejected") as any).reason), /already has a linked reversal|Only a currently posted journal/);
assert.equal((await sel("SELECT COUNT(*) n FROM journal_entries WHERE source_type='reversal' AND source_id=?", [String(dup.id)]))[0].n, 1, "exactly one reversing entry exists");
await mj("2026-11-27", "Fresh bank line", [{ accountCode: "6900", debitTzs: 50 }, { accountCode: "1010", creditTzs: 50 }]);
const wsr = await AC.getReconciliationWorksheet("1010", "2026-12-31");
assert.ok(wsr.lines.length > 0);
const recAll = { code: "1010", statementDate: "2026-12-31", statementBalance: wsr.clearedOpening + wsr.lines.reduce((t: number, l: any) => t + l.amount, 0), lineIds: wsr.lines.map((l: any) => l.lineId) };
const rr = await Promise.allSettled([AC.saveReconciliation(recAll), AC.saveReconciliation(recAll)]);
assert.equal(rr.filter(r => r.status === "fulfilled").length, 1, "one reconciliation is saved");
assert.equal((await AC.listReconciliations("1010")).filter((h: any) => !h.undone && h.statementDate === "2026-12-31").length, 1);
await AC.undoLastReconciliation("1010", "test clean-up");
const cc = await Promise.allSettled([PD.closeYear({ through: "2026-11-27", today: "2026-11-28" }), PD.closeYear({ through: "2026-11-27", today: "2026-11-28" })]);
assert.equal(cc.filter(r => r.status === "fulfilled").length, 1, "one year-end close is posted");
assert.equal((await sel("SELECT COUNT(*) n FROM journal_entries WHERE source_type='year_end_close' AND reversed_entry_id IS NULL"))[0].n, 1);
await PD.reopenYear({ reason: "test clean-up" });
const parRows = IM.parseItemImport("code,name,price,opening_qty,opening_unit_cost\r\nPAR-1,Parallel,100,5,40\r\n").rows;
const pi = await Promise.all([I.importItems(parRows, { date: "2026-11-27", postToLedger: true }), I.importItems(parRows, { date: "2026-11-27", postToLedger: true })]);
assert.equal(pi.reduce((t: number, x: any) => t + x.opening, 0), 1, "opening stock is loaded once");
assert.equal(pi.reduce((t: number, x: any) => t + x.skippedOpening.length, 0), 1);
const parItem = (await sel("SELECT id FROM items WHERE code='PAR-1'"))[0].id;
assert.equal((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_moves WHERE item_id=?", [parItem]))[0].q, 5000);
assert.deepEqual((await AC.postingChecks()).filter((c: any) => !c.ok), [], "everything still agrees after the repeated actions");
console.log("e2e tests passed");
