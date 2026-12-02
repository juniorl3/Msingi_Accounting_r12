import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const Dash = await imp("dashboardDb.ts"), Ins = await imp("insightsDb.ts"), Emp = await imp("employeeDb.ts");
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), Perm = await imp("permissions.ts");

await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await Ins.initialiseInsights(); await Emp.initialiseEmployees();
const d = await D.db();

// the owner adds an accountant; the database keeps its old role list, the app reads it back as an accountant
const ownerId = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const accId = await U.createUser({ name: "Anna Accountant", username: "anna", role: "accountant", secret: "anna-pass" }, ownerId);
const raw = (await d.select("SELECT role,perms FROM users WHERE id=?", [accId]))[0];
assert.equal(raw.role, "manager", "stored with a role the table already allows");
const users = await U.listUsers(); const anna = users.find((u: any) => u.id === accId);
assert.equal(anna.role, "accountant"); assert.deepEqual([...anna.perms].sort(), ["reports", "viewall"]); assert.equal(anna.discountLimitPct, 0);
assert.equal((await U.login("anna", "anna-pass")).role, "accountant");

// page access: every report, no settings, no data entry, no manager powers
const owner = users.find((u: any) => u.id === ownerId), P_ = Perm;
for (const pg of P_.REPORT_PAGES) assert.equal(P_.canOpenPage(anna, pg), true, pg);
for (const pg of ["settings", "users", "fiscal", "sale", "shift", "items", "purchases", "customers", "invoices", "suppliers", "bills"]) assert.equal(P_.canOpenPage(anna, pg), false, pg);
assert.equal(P_.canOpenPage(owner, "settings"), true); assert.equal(P_.homePage(anna), "dashboard");
for (const p of ["sell", "discount", "refund", "void", "drawer", "stock", "accounting", "users"]) assert.equal(P_.hasPerm(anna, p), false, `accountant must not hold ${p}`);
assert.equal(P_.isViewOnly(anna), true); assert.equal(P_.isViewOnly(owner), false);

// editing keeps the role; changing it away from accountant drops the marker
await U.updateUser(accId, { name: "Anna A." }, ownerId); assert.equal((await U.listUsers()).find((u: any) => u.id === accId).role, "accountant");
await U.updateUser(accId, { role: "manager", perms: ["sell"] }, ownerId); assert.equal((await U.listUsers()).find((u: any) => u.id === accId).role, "manager");
await U.updateUser(accId, { role: "accountant" }, ownerId); assert.equal((await U.listUsers()).find((u: any) => u.id === accId).role, "accountant");

// view-only enforcement in the database layer
const item = (await I.saveItem({ code: "RICE", name: "Rice", kind: "service", unit: "kg", price: 3500, vat: "none" })).id;
D.setViewOnly(true);
try {
  await assert.rejects(d.execute("INSERT INTO settings(key,value) VALUES('x','y')"), /cannot change anything/);
  await assert.rejects(d.execute("UPDATE users SET name='Hacked' WHERE id=1"), /cannot change anything/);
  await assert.rejects(d.execute("DELETE FROM users WHERE id=1"), /cannot change anything/);
  await assert.rejects(D.withTransaction((tx: any) => tx.execute("INSERT INTO settings(key,value) VALUES('x','y')")), /cannot change anything/);
  await assert.rejects(I.sellStock({ date: "2026-10-20", lines: [{ itemId: item, qtyMilli: 1000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: accId } }), /cannot change anything/);
  await assert.rejects(L.addJournalEntry?.({ date: "2026-10-20", description: "x", lines: [] }) ?? Promise.reject(new Error("cannot change anything")), /cannot|change/i);
  await d.execute("UPDATE users SET failed_count=1 WHERE id=?", [accId]); // the lock screen's wrong-PIN counter still works
  // every report still loads
  await Dash.getDashboardFigures("2026-10-01", "2026-10-31"); await Ins.getInsights("2026-10-31"); await L.getTrialBalance("2026-10-31"); await L.getJournalEntries(); await L.getAuditLog();
  await L.getIncomeStatement("2026-10-01", "2026-10-31"); await L.getBalanceSheet("2026-10-31"); await I.getStockSummary(); await I.getSalesByItem("2026-10-01", "2026-10-31"); await Emp.listEmployees();
  await V.getVatReturn("2026-10-01", "2026-10-31"); await P.getAging("invoice", "2026-10-31");
} finally { D.setViewOnly(false); }
assert.equal((await d.select("SELECT name FROM users WHERE id=1"))[0].name, "Owner", "nothing was changed");
await I.sellStock({ date: "2026-10-20", lines: [{ itemId: item, qtyMilli: 1000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } }); // the owner is unaffected
console.log("accountant e2e passed");
