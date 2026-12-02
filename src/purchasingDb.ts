// Purchasing: purchase orders, goods received notes (GRN), supplier returns with debit notes, and supplier statements.
// Every posting goes through the existing paths (supplier bills, payments, journals, stock events) inside ONE database transaction, so
// orders, stock and the ledger cannot drift apart.
//   Goods received  = the normal "Receive stock" posting (Dr Inventory, Dr Input VAT, Cr Accounts Payable) plus a GRN record and PO tracking.
//   Debit note      = a credit against the supplier's bill: Dr Accounts Payable, Cr Inventory (at stock cost), Cr Input VAT, difference to Cost of Goods Sold.
//                     It is stored as a payment of the bill (account "1200") so supplier balances, ageing and reconciliation keep agreeing with the ledger.
import { db, withTransaction, insertedId } from "./db.ts";
import type { Conn } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { getDocuments } from "./parties.ts";
import { insertJournal } from "./ledger.ts";
import type { IntegrityCheck } from "./ledger.ts";
import { receiveStockTx, newStockEvent, linkStockEvent, applyMove, getStockItems, needItem, auditStock, checkDate } from "./itemsDb.ts";
import type { ItemVat } from "./itemsCalc.ts";
import { allocate, fmtQty, issueValue } from "./itemsCalc.ts";
import { GRN_PREFIX, PO_PREFIX, DN_PREFIX, addLandedCost, buildSupplierStatement, checkReceiptQty, checkReturnQty, creditSplit, debitNoteLines, orderLineValue, pad, poStatus } from "./purchasingLogic.ts";
import type { PoStatus, SupplierStatement } from "./purchasingLogic.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const audit = (tx: Conn, type: string, entity: string, id: number | string, details: unknown) => tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES(?,?,?,?)", [type, entity, String(id), JSON.stringify(details)]);
async function nextNumber(tx: Conn, table: string, prefix: string) {
  const r = await tx.select<Array<{ n: number }>>(`SELECT COALESCE(MAX(id),0)+1 AS n FROM ${table}`);
  return pad(prefix, r[0]?.n ?? 1);
}

export async function initialisePurchasing() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS purchase_orders(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,supplier_id INTEGER NOT NULL REFERENCES parties(id),order_date TEXT NOT NULL,expected_date TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1)),cancel_reason TEXT NOT NULL DEFAULT '',created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS purchase_order_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,po_id INTEGER NOT NULL REFERENCES purchase_orders(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),unit_cost_tzs REAL NOT NULL DEFAULT 0 CHECK(unit_cost_tzs>=0))`);
  await d.execute(`CREATE TABLE IF NOT EXISTS goods_receipts(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,po_id INTEGER REFERENCES purchase_orders(id),event_id INTEGER NOT NULL REFERENCES stock_events(id),supplier_id INTEGER NOT NULL REFERENCES parties(id),receipt_date TEXT NOT NULL,bill_id INTEGER REFERENCES documents(id),supplier_ref TEXT NOT NULL DEFAULT '',extra_cost_tzs INTEGER NOT NULL DEFAULT 0,extra_cost_note TEXT NOT NULL DEFAULT '',created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS goods_receipt_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,receipt_id INTEGER NOT NULL REFERENCES goods_receipts(id),po_line_id INTEGER REFERENCES purchase_order_lines(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),line_total_tzs INTEGER NOT NULL CHECK(line_total_tzs>0))`);
  await d.execute(`CREATE TABLE IF NOT EXISTS supplier_returns(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,bill_id INTEGER NOT NULL REFERENCES documents(id),supplier_id INTEGER NOT NULL REFERENCES parties(id),event_id INTEGER NOT NULL REFERENCES stock_events(id),payment_id INTEGER NOT NULL REFERENCES doc_payments(id),return_date TEXT NOT NULL,reason TEXT NOT NULL,net_tzs INTEGER NOT NULL,vat_tzs INTEGER NOT NULL,gross_tzs INTEGER NOT NULL,cost_tzs INTEGER NOT NULL,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS supplier_return_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,return_id INTEGER NOT NULL REFERENCES supplier_returns(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),credit_tzs INTEGER NOT NULL,cost_tzs INTEGER NOT NULL)`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_po_lines_po ON purchase_order_lines(po_id)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_grn_lines_pol ON goods_receipt_lines(po_line_id)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_sr_bill ON supplier_returns(bill_id)");
}

// ---------- purchase orders ----------
export type PoLineInput = { itemId: number; qtyMilli: number; unitCost: number };
export type PoInput = { supplierId: number; orderDate: string; expectedDate: string; note?: string; lines: PoLineInput[]; userId?: number };
export async function createPurchaseOrder(input: PoInput) {
  checkDate(input.orderDate); checkDate(input.expectedDate);
  if (input.expectedDate < input.orderDate) throw new Error("The expected delivery date cannot be before the order date.");
  if (!input.lines.length) throw new Error("Add at least one item to the order.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    const sup = (await tx.select<Array<{ kind: string; is_active: number; name: string }>>("SELECT kind,is_active,name FROM parties WHERE id=?", [input.supplierId]))[0];
    if (!sup || sup.kind !== "supplier" || !sup.is_active) throw new Error("Choose an active supplier.");
    const items = await getStockItems(tx, biz.id, input.lines.map(l => l.itemId)), seen = new Set<number>();
    for (const l of input.lines) {
      const it = needItem(items, l.itemId);
      if (it.kind !== "stock") throw new Error(`${it.name} is not a stock item.`);
      if (seen.has(l.itemId)) throw new Error(`${it.name} is on the order twice. Combine the quantities.`);
      seen.add(l.itemId);
      if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli <= 0) throw new Error(`Enter the quantity of ${it.name}.`);
      if (!Number.isFinite(l.unitCost) || l.unitCost < 0) throw new Error(`Enter the expected cost per ${it.unit} of ${it.name}.`);
    }
    const number = await nextNumber(tx, "purchase_orders", PO_PREFIX);
    const ins = await tx.execute("INSERT INTO purchase_orders(business_id,number,supplier_id,order_date,expected_date,note,created_by) VALUES(?,?,?,?,?,?,?)", [biz.id, number, input.supplierId, input.orderDate, input.expectedDate, (input.note ?? "").trim(), input.userId ?? null]);
    const id = insertedId(ins, "purchase order");
    for (const l of input.lines) await tx.execute("INSERT INTO purchase_order_lines(po_id,item_id,qty_milli,unit_cost_tzs) VALUES(?,?,?,?)", [id, l.itemId, l.qtyMilli, l.unitCost]);
    await audit(tx, "CREATE", "purchase_order", id, { number, supplier: sup.name, lines: input.lines.length });
    return { id, number };
  });
}

export async function cancelPurchaseOrder(id: number, reason: string) {
  if (!reason.trim()) throw new Error("A reason is required.");
  await withTransaction(async tx => {
    const po = (await tx.select<Array<{ number: string; cancelled: number }>>("SELECT number,cancelled FROM purchase_orders WHERE id=?", [id]))[0];
    if (!po) throw new Error("Purchase order not found.");
    if (po.cancelled) throw new Error("This order is already cancelled.");
    await tx.execute("UPDATE purchase_orders SET cancelled=1,cancel_reason=? WHERE id=?", [reason.trim(), id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, cancelled: true, reason: reason.trim() });
  });
}

export type PoLineView = { id: number; itemId: number; name: string; unit: string; ordered: number; received: number; remaining: number; unitCost: number; value: number };
export type PoView = { id: number; number: string; supplierId: number; supplierName: string; orderDate: string; expectedDate: string; note: string; status: PoStatus; value: number; late: boolean; lines: PoLineView[] };
export async function listPurchaseOrders(today: string): Promise<PoView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const pos = await d.select<Array<{ id: number; number: string; supplier_id: number; name: string; order_date: string; expected_date: string; note: string; cancelled: number }>>(
    "SELECT o.id,o.number,o.supplier_id,p.name,o.order_date,o.expected_date,o.note,o.cancelled FROM purchase_orders o JOIN parties p ON p.id=o.supplier_id WHERE o.business_id=? ORDER BY o.id DESC LIMIT 300", [biz.id]);
  const lines = await d.select<Array<{ id: number; po_id: number; item_id: number; name: string; unit: string; qty_milli: number; unit_cost_tzs: number; received: number }>>(
    `SELECT l.id,l.po_id,l.item_id,i.name,i.unit,l.qty_milli,l.unit_cost_tzs,
       COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0) received
     FROM purchase_order_lines l JOIN items i ON i.id=l.item_id JOIN purchase_orders o ON o.id=l.po_id WHERE o.business_id=? ORDER BY l.id`, [biz.id]);
  const byPo = new Map<number, PoLineView[]>();
  for (const l of lines) {
    const v: PoLineView = { id: l.id, itemId: l.item_id, name: l.name, unit: l.unit, ordered: l.qty_milli, received: Number(l.received), remaining: Math.max(0, l.qty_milli - Number(l.received)), unitCost: Number(l.unit_cost_tzs), value: orderLineValue(l.qty_milli, Number(l.unit_cost_tzs)) };
    (byPo.get(l.po_id) ?? byPo.set(l.po_id, []).get(l.po_id)!).push(v);
  }
  return pos.map(p => {
    const ls = byPo.get(p.id) ?? [], status = poStatus(ls.map(l => ({ ordered: l.ordered, received: l.received })), !!p.cancelled);
    return { id: p.id, number: p.number, supplierId: p.supplier_id, supplierName: p.name, orderDate: p.order_date, expectedDate: p.expected_date, note: p.note, status, value: ls.reduce((s, l) => s + l.value, 0), late: (status === "open" || status === "partial") && p.expected_date < today, lines: ls };
  });
}

// ---------- goods received ----------
export type GrnLineInput = { poLineId?: number; itemId: number; qtyMilli: number; lineTotal: number };
export type GrnInput = {
  poId?: number; supplierId?: number; date: string; dueDate: string; reference?: string; extraCost?: number; extraCostNote?: string; lines: GrnLineInput[];
  vatTreatment: ItemVat; vatRate: number; amountIncludesVat: boolean; vatRegistered: boolean; userId?: number;
};
/**
 * Receives stock, optionally against a purchase order. A supplier bill is always raised (goods are bought on credit here; pay it from Supplier bills).
 * extraCost (freight, clearing, handling) is spread across the lines by value and added to the stock cost and the same bill, with the same VAT treatment as the lines.
 */
export async function receiveGoods(input: GrnInput) {
  checkDate(input.date); checkDate(input.dueDate);
  if (input.dueDate < input.date) throw new Error("The bill due date cannot be before the receipt date.");
  if (!input.lines.length) throw new Error("Add at least one item received.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    let supplierId = input.supplierId;
    const lineOf = new Map<number, { itemId: number; ordered: number; received: number; name: string }>();
    if (input.poId) {
      const po = (await tx.select<Array<{ supplier_id: number; cancelled: number; number: string }>>("SELECT supplier_id,cancelled,number FROM purchase_orders WHERE id=? AND business_id=?", [input.poId, biz.id]))[0];
      if (!po) throw new Error("Purchase order not found.");
      if (po.cancelled) throw new Error(`${po.number} is cancelled.`);
      supplierId = po.supplier_id;
      const pl = await tx.select<Array<{ id: number; item_id: number; qty_milli: number; name: string; received: number }>>(
        `SELECT l.id,l.item_id,l.qty_milli,i.name,COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0) received
         FROM purchase_order_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=?`, [input.poId]);
      for (const l of pl) lineOf.set(l.id, { itemId: l.item_id, ordered: l.qty_milli, received: Number(l.received), name: l.name });
    }
    if (!supplierId) throw new Error("Choose the supplier.");
    const sup = (await tx.select<Array<{ kind: string; is_active: number }>>("SELECT kind,is_active FROM parties WHERE id=?", [supplierId]))[0];
    if (!sup || sup.kind !== "supplier" || !sup.is_active) throw new Error("Choose an active supplier.");
    const taken = new Map<number, number>();
    for (const l of input.lines) {
      if (l.poLineId !== undefined) {
        const pl = lineOf.get(l.poLineId);
        if (!pl || pl.itemId !== l.itemId) throw new Error("A line does not belong to this purchase order.");
        const already = pl.received + (taken.get(l.poLineId) ?? 0);
        const bad = checkReceiptQty(pl.name, pl.ordered, already, l.qtyMilli); if (bad) throw new Error(bad);
        taken.set(l.poLineId, (taken.get(l.poLineId) ?? 0) + l.qtyMilli);
      }
      if (!Number.isSafeInteger(l.lineTotal) || l.lineTotal <= 0) throw new Error("Enter the cost of every line received, in whole TZS.");
    }
    const totals = addLandedCost(input.lines.map(l => l.lineTotal), input.extraCost ?? 0);
    const r = await receiveStockTx(tx, biz.id, { date: input.date, supplierId, dueDate: input.dueDate, reference: input.reference ?? "", vatTreatment: input.vatTreatment, vatRate: input.vatRate, amountIncludesVat: input.amountIncludesVat, vatRegistered: input.vatRegistered,
      lines: input.lines.map((l, i) => ({ itemId: l.itemId, qtyMilli: l.qtyMilli, lineTotal: totals[i] })) });
    const number = await nextNumber(tx, "goods_receipts", GRN_PREFIX);
    const ins = await tx.execute("INSERT INTO goods_receipts(business_id,number,po_id,event_id,supplier_id,receipt_date,bill_id,supplier_ref,extra_cost_tzs,extra_cost_note,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [biz.id, number, input.poId ?? null, r.eventId, supplierId, input.date, r.billId ?? null, (input.reference ?? "").trim(), input.extraCost ?? 0, (input.extraCostNote ?? "").trim(), input.userId ?? null]);
    const id = insertedId(ins, "goods received note");
    for (const l of input.lines) await tx.execute("INSERT INTO goods_receipt_lines(receipt_id,po_line_id,item_id,qty_milli,line_total_tzs) VALUES(?,?,?,?,?)", [id, l.poLineId ?? null, l.itemId, l.qtyMilli, l.lineTotal]);
    await audit(tx, "CREATE", "goods_receipt", id, { number, po: input.poId ?? null, stockEvent: r.reference, bill: r.billNumber, extraCost: input.extraCost ?? 0 });
    return { id, number, stockReference: r.reference, billNumber: r.billNumber, net: r.net };
  });
}

export type GrnView = { id: number; number: string; date: string; poNumber: string; supplierName: string; stockReference: string; billNumber: string; total: number; extraCost: number; reversed: boolean };
export async function listReceipts(limit = 200): Promise<GrnView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const rows = await d.select<Array<{ id: number; number: string; receipt_date: string; po_number: string | null; name: string; event_id: number; bill_number: string | null; total: number; extra: number; voided: number }>>(
    `SELECT r.id,r.number,r.receipt_date,o.number po_number,p.name,r.event_id,x.number bill_number,r.extra_cost_tzs extra,e.voided,
       COALESCE((SELECT SUM(g.line_total_tzs) FROM goods_receipt_lines g WHERE g.receipt_id=r.id),0)+r.extra_cost_tzs total
     FROM goods_receipts r JOIN parties p ON p.id=r.supplier_id JOIN stock_events e ON e.id=r.event_id LEFT JOIN purchase_orders o ON o.id=r.po_id LEFT JOIN documents x ON x.id=r.bill_id
     WHERE r.business_id=? ORDER BY r.id DESC LIMIT ?`, [biz.id, limit]);
  return rows.map(r => ({ id: r.id, number: r.number, date: r.receipt_date, poNumber: r.po_number ?? "", supplierName: r.name, stockReference: `STK-${String(r.event_id).padStart(6, "0")}`, billNumber: r.bill_number ?? "", total: Number(r.total), extraCost: Number(r.extra), reversed: !!r.voided }));
}

// ---------- supplier returns (debit notes) ----------
export type ReturnInput = { billId: number; date: string; reason: string; lines: Array<{ itemId: number; qtyMilli: number; credit: number }>; userId?: number };
/** Stock bills of a supplier that still have a balance, and what can be returned from each. */
export type ReturnableBill = { billId: number; number: string; date: string; supplierName: string; outstanding: number; vatTreatment: string; vatRate: number; includesVat: boolean; items: Array<{ itemId: number; name: string; unit: string; received: number; returned: number; available: number }> };
export async function listReturnableBills(): Promise<ReturnableBill[]> {
  const d = await db(), biz = await getActiveBusiness();
  const bills = (await getDocuments({ docType: "bill" })).filter(b => b.status === "open" && b.outstanding_tzs > 0);
  const out: ReturnableBill[] = [];
  for (const b of bills) {
    const ev = await d.select<Array<{ id: number }>>("SELECT e.id FROM stock_event_links l JOIN stock_events e ON e.id=l.event_id WHERE l.journal_entry_id=? AND e.kind='purchase' AND e.voided=0 AND e.business_id=?", [b.journal_entry_id, biz.id]);
    if (!ev.length) continue;
    const items = await d.select<Array<{ item_id: number; name: string; unit: string; received: number; returned: number }>>(
      `SELECT m.item_id,i.name,i.unit,SUM(m.qty_milli) received,
         COALESCE((SELECT SUM(l.qty_milli) FROM supplier_return_lines l JOIN supplier_returns r ON r.id=l.return_id JOIN stock_events e2 ON e2.id=r.event_id WHERE r.bill_id=? AND l.item_id=m.item_id AND e2.voided=0),0) returned
       FROM stock_moves m JOIN items i ON i.id=m.item_id WHERE m.event_id=? GROUP BY m.item_id`, [b.id, ev[0].id]);
    out.push({ billId: b.id, number: b.number, date: b.doc_date, supplierName: b.party_name, outstanding: b.outstanding_tzs, vatTreatment: b.vat_treatment, vatRate: b.vat_rate, includesVat: !!b.amount_includes_vat,
      items: items.map(i => ({ itemId: i.item_id, name: i.name, unit: i.unit, received: Number(i.received), returned: Number(i.returned), available: Number(i.received) - Number(i.returned) })).filter(i => i.available > 0) });
  }
  return out.filter(b => b.items.length);
}

/**
 * Returns stock to a supplier and credits the supplier's bill. `credit` per line is what the supplier agreed to credit for that line, typed the same
 * way as the bill (with VAT if the bill's amounts included VAT). The credit cannot be more than the bill still owes. To undo it, use Reverse on the Stock page.
 */
export async function createSupplierReturn(input: ReturnInput) {
  checkDate(input.date);
  if (!input.reason.trim()) throw new Error("A reason is required.");
  if (!input.lines.length) throw new Error("Choose at least one item to return.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    const bill = (await getDocuments({ id: input.billId }, tx))[0];
    if (!bill || bill.doc_type !== "bill") throw new Error("Supplier bill not found.");
    if (bill.status !== "open") throw new Error("Only an open supplier bill can be credited. If it is already paid, ask the supplier for a refund and record it as a normal receipt.");
    if (input.date < bill.doc_date) throw new Error(`The return date cannot be before the bill date (${bill.doc_date}).`);
    const ev = (await tx.select<Array<{ id: number }>>("SELECT e.id FROM stock_event_links l JOIN stock_events e ON e.id=l.event_id WHERE l.journal_entry_id=? AND e.kind='purchase' AND e.voided=0 AND e.business_id=?", [bill.journal_entry_id, biz.id]))[0];
    if (!ev) throw new Error("This bill did not come from received stock, so it cannot be credited here. Reverse or adjust it from Supplier bills.");
    const recd = new Map((await tx.select<Array<{ item_id: number; q: number }>>("SELECT item_id,SUM(qty_milli) q FROM stock_moves WHERE event_id=? GROUP BY item_id", [ev.id])).map(r => [r.item_id, Number(r.q)]));
    const ret = new Map((await tx.select<Array<{ item_id: number; q: number }>>("SELECT l.item_id,SUM(l.qty_milli) q FROM supplier_return_lines l JOIN supplier_returns r ON r.id=l.return_id JOIN stock_events e ON e.id=r.event_id WHERE r.bill_id=? AND e.voided=0 GROUP BY l.item_id", [bill.id])).map(r => [r.item_id, Number(r.q)]));
    const merged = new Map<number, { qty: number; credit: number }>();
    for (const l of input.lines) { const m = merged.get(l.itemId) ?? { qty: 0, credit: 0 }; m.qty += l.qtyMilli; m.credit += l.credit; merged.set(l.itemId, m); }
    const items = await getStockItems(tx, biz.id, [...merged.keys()]);
    for (const [id, m] of merged) {
      const it = needItem(items, id);
      const bad = checkReturnQty(it.name, recd.get(id) ?? 0, ret.get(id) ?? 0, m.qty); if (bad) throw new Error(bad);
      if (m.qty > it.qty_milli) throw new Error(`${it.name}: only ${fmtQty(it.qty_milli)} ${it.unit} is on hand (the rest was sold or adjusted), so that much cannot go back. Adjust the stock first or return less.`);
      if (!Number.isSafeInteger(m.credit) || m.credit <= 0) throw new Error(`Enter the credit the supplier gave for ${it.name}, in whole TZS.`);
    }
    const ids = [...merged.keys()], entered = [...merged.values()].reduce((s, m) => s + m.credit, 0);
    const split = creditSplit(entered, { treatment: bill.vat_treatment, rate: bill.vat_rate, includes: !!bill.amount_includes_vat });
    if (split.gross > bill.outstanding_tzs) throw new Error(`The credit (TZS ${split.gross.toLocaleString("en-US")}) is more than the bill still owes (TZS ${bill.outstanding_tzs.toLocaleString("en-US")}).`);
    const costs = ids.map(id => { const it = needItem(items, id); return issueValue(it.qty_milli, it.value_tzs, merged.get(id)!.qty); });
    const nets = allocate(split.net, ids.map(id => merged.get(id)!.credit));
    const cost = costs.reduce((s, c) => s + c, 0);
    const number = await nextNumber(tx, "supplier_returns", DN_PREFIX);
    const sev = await newStockEvent(tx, biz.id, "supplier_return", input.date, number, `${input.reason.trim()} · ${bill.number}`);
    const label = `Debit note ${number} · ${bill.number} · ${bill.party_name}`.slice(0, 190);
    const pay = await tx.execute("INSERT INTO doc_payments(token,document_id,pay_date,amount_tzs,account_code,reference) VALUES(?,?,?,?,?,?)", [(globalThis.crypto as Crypto).randomUUID(), bill.id, input.date, split.gross, "1200", number]);
    const payId = insertedId(pay, "debit note credit");
    const j = await insertJournal({ date: input.date, description: label, sourceType: "payment", sourceId: String(payId), lines: debitNoteLines({ gross: split.gross, vat: split.vat, net: split.net, cost, label }) }, tx);
    await tx.execute("UPDATE doc_payments SET journal_entry_id=? WHERE id=?", [j.id, payId]);
    await linkStockEvent(tx, sev.id, j.id);
    for (let k = 0; k < ids.length; k++) await applyMove(tx, sev.id, needItem(items, ids[k]), -merged.get(ids[k])!.qty, -costs[k]);
    const ins = await tx.execute("INSERT INTO supplier_returns(business_id,number,bill_id,supplier_id,event_id,payment_id,return_date,reason,net_tzs,vat_tzs,gross_tzs,cost_tzs,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [biz.id, number, bill.id, bill.party_id, sev.id, payId, input.date, input.reason.trim(), split.net, split.vat, split.gross, cost, input.userId ?? null]);
    const rid = insertedId(ins, "supplier return");
    for (let k = 0; k < ids.length; k++) await tx.execute("INSERT INTO supplier_return_lines(return_id,item_id,qty_milli,credit_tzs,cost_tzs) VALUES(?,?,?,?,?)", [rid, ids[k], merged.get(ids[k])!.qty, nets[k], costs[k]]);
    await auditStock(tx, "STOCK", sev.id, { kind: "supplier_return", number, bill: bill.number, gross: split.gross, cost });
    return { id: rid, number, gross: split.gross, vat: split.vat, stockReference: sev.ref, journalNumber: j.entryNumber };
  });
}

export type ReturnView = { id: number; number: string; date: string; billNumber: string; supplierName: string; reason: string; gross: number; cost: number; stockReference: string; reversed: boolean };
export async function listSupplierReturns(limit = 200): Promise<ReturnView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const rows = await d.select<Array<{ id: number; number: string; return_date: string; bill: string; name: string; reason: string; gross_tzs: number; cost_tzs: number; event_id: number; voided: number }>>(
    `SELECT r.id,r.number,r.return_date,x.number bill,p.name,r.reason,r.gross_tzs,r.cost_tzs,r.event_id,e.voided FROM supplier_returns r JOIN documents x ON x.id=r.bill_id JOIN parties p ON p.id=r.supplier_id JOIN stock_events e ON e.id=r.event_id
     WHERE r.business_id=? ORDER BY r.id DESC LIMIT ?`, [biz.id, limit]);
  return rows.map(r => ({ id: r.id, number: r.number, date: r.return_date, billNumber: r.bill, supplierName: r.name, reason: r.reason, gross: Number(r.gross_tzs), cost: Number(r.cost_tzs), stockReference: `STK-${String(r.event_id).padStart(6, "0")}`, reversed: !!r.voided }));
}

// ---------- supplier statement ----------
export async function getSupplierStatement(supplierId: number, from: string, to: string): Promise<SupplierStatement> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error("Choose a valid period.");
  const d = await db();
  const bills = await getDocuments({ docType: "bill", partyId: supplierId });
  const pays = await d.select<Array<{ document_id: number; pay_date: string; amount_tzs: number; account_code: string; reference: string }>>(
    `SELECT y.document_id,y.pay_date,y.amount_tzs,y.account_code,y.reference FROM doc_payments y JOIN documents x ON x.id=y.document_id JOIN journal_entries j ON j.id=y.journal_entry_id
     WHERE x.party_id=? AND x.doc_type='bill' AND j.status='posted' ORDER BY y.pay_date,y.id`, [supplierId]);
  return buildSupplierStatement(
    bills.map(b => ({ id: b.id, number: b.number, date: b.doc_date, due: b.due_date, total: b.total_tzs, description: b.description, void: b.status === "void" })),
    pays.map(p => ({ billId: p.document_id, date: p.pay_date, amount: p.amount_tzs, reference: p.reference, isDebitNote: p.account_code === "1200" })), from, to);
}

// ---------- integrity checks (shown on Financial reports) ----------
export async function purchasingChecks(): Promise<IntegrityCheck[]> {
  const d = await db(), out: IntegrityCheck[] = [];
  const over = await d.select<Array<{ number: string }>>(
    `SELECT DISTINCT o.number FROM purchase_order_lines l JOIN purchase_orders o ON o.id=l.po_id
     WHERE COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0)>l.qty_milli`);
  out.push({ name: "No purchase order line is received beyond its ordered quantity", ok: over.length === 0, detail: over.length ? `Check: ${over.slice(0, 5).map(o => o.number).join(", ")}` : "All order lines are within their ordered quantities." });
  const dn = await d.select<Array<{ number: string }>>(
    `SELECT r.number FROM supplier_returns r LEFT JOIN doc_payments y ON y.id=r.payment_id LEFT JOIN journal_entries j ON j.id=y.journal_entry_id JOIN stock_events e ON e.id=r.event_id
     WHERE e.voided=0 AND (y.id IS NULL OR y.amount_tzs<>r.gross_tzs OR j.id IS NULL OR j.status<>'posted')`);
  out.push({ name: "Every debit note agrees with its credit on the supplier bill", ok: dn.length === 0, detail: dn.length ? `Check: ${dn.slice(0, 5).map(o => o.number).join(", ")}. If a journal was reversed on the Journal entries page, use Reverse on the Stock page instead.` : "All debit notes match their posted credits." });
  return out;
}
