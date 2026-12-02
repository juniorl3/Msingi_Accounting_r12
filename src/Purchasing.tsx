import { Fragment, useEffect, useState } from "react";
import { Plus, Trash2, Download } from "lucide-react";
import { cancelPurchaseOrder, createPurchaseOrder, createSupplierReturn, getSupplierStatement, listPurchaseOrders, listReceipts, listReturnableBills, listSupplierReturns, receiveGoods } from "./purchasingDb";
import type { GrnView, PoView, ReturnableBill, ReturnView } from "./purchasingDb";
import { PO_LABEL, orderLineValue, statementCsv } from "./purchasingLogic";
import type { SupplierStatement } from "./purchasingLogic";
import { getParties, localDate, addDays } from "./parties";
import type { Party } from "./parties";
import { listItems } from "./itemsDb";
import type { Item } from "./itemsDb";
import { fmtQty, toMilli } from "./itemsCalc";
import type { ItemVat } from "./itemsCalc";
import type { VatPrefs } from "./business";
import DateField from "./DateField";
import { Confirm, Modal, downloadCsv, msg } from "./ui";
import type { AppUser } from "./permissions";

type Props = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => Promise<void>; version: number; vatPrefs: VatPrefs; user: AppUser };
type Tab = "orders" | "receipts" | "returns" | "statements";
const num = (s: string) => Number(s.replace(/,/g, "")) || 0;

export default function Purchasing(p: Props) {
  const [tab, setTab] = useState<Tab>("orders");
  const tabs: Array<[Tab, string]> = [["orders", "Purchase orders"], ["receipts", "Goods received"], ["returns", "Supplier returns"], ["statements", "Supplier statements"]];
  return <>
    <div className="table-actions wrap" style={{ marginBottom: 14 }}>{tabs.map(([k, l]) => <button key={k} type="button" className={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === "orders" && <Orders {...p} />}
    {tab === "receipts" && <Receipts {...p} />}
    {tab === "returns" && <Returns {...p} />}
    {tab === "statements" && <Statements {...p} />}
  </>;
}

// ---------- purchase orders ----------
function Orders(p: Props) {
  const [pos, setPos] = useState<PoView[]>([]), [open, setOpen] = useState<number | null>(null), [form, setForm] = useState(false), [recv, setRecv] = useState<PoView | "none" | null>(null), [cancel, setCancel] = useState<PoView | null>(null), [reason, setReason] = useState(""), [tick, setTick] = useState(0);
  useEffect(() => { listPurchaseOrders(localDate()).then(setPos).catch(e => p.onNotice(msg(e))); }, [p.version, tick]);
  const changed = async () => { await p.onChanged(); setTick(t => t + 1); };
  const tone: Record<string, string> = { open: "#5277c6", partial: "#b17a28", received: "#15936e", cancelled: "#9aa5b2" };
  return <section className="panel">
    <div className="panel-head"><div><h3>Purchase orders</h3><p>Order stock from a supplier, then receive it in one or more deliveries. Receiving adds the stock and raises the supplier bill automatically.</p></div>
      <div className="table-actions"><button className="secondary" onClick={() => setRecv("none")}>Receive without an order</button><button className="primary" onClick={() => setForm(true)}><Plus size={15} /> New order</button></div></div>
    {pos.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No purchase orders yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>ORDER</th><th>SUPPLIER</th><th>ORDERED</th><th>EXPECTED</th><th className="right">EXPECTED VALUE</th><th>STATUS</th><th></th></tr></thead><tbody>
        {pos.map(o => <Fragment key={o.id}>
          <tr><td><button className="text-button journal-link" onClick={() => setOpen(open === o.id ? null : o.id)}>{o.number}</button></td><td className="description">{o.supplierName}</td><td>{o.orderDate}</td>
            <td className={o.late ? "red-text" : ""}>{o.expectedDate}{o.late ? " (late)" : ""}</td><td className="right">{p.money(o.value)}</td><td style={{ color: tone[o.status], fontWeight: 600 }}>{PO_LABEL[o.status]}</td>
            <td className="right">{(o.status === "open" || o.status === "partial") && <><button className="text-button" onClick={() => setRecv(o)}>Receive</button> · <button className="text-button" onClick={() => { setCancel(o); setReason(""); }}>Cancel</button></>}</td></tr>
          {open === o.id && <tr><td colSpan={7} style={{ background: "#fafbfc" }}>
            {o.note && <p style={{ fontSize: 11, color: "#718094", margin: "4px 0 8px" }}>Note: {o.note}</p>}
            <table><thead><tr><th>ITEM</th><th className="right">ORDERED</th><th className="right">RECEIVED</th><th className="right">STILL DUE</th><th className="right">EXPECTED COST EACH</th><th className="right">EXPECTED VALUE</th></tr></thead><tbody>
              {o.lines.map(l => <tr key={l.id}><td className="description">{l.name}</td><td className="right">{fmtQty(l.ordered)} {l.unit}</td><td className="right">{fmtQty(l.received)}</td><td className="right">{fmtQty(l.remaining)}</td><td className="right">{p.money(l.unitCost)}</td><td className="right">{p.money(l.value)}</td></tr>)}</tbody></table></td></tr>}
        </Fragment>)}
      </tbody></table></div>}
    {form && <PoForm {...p} onClose={() => setForm(false)} changed={changed} />}
    {recv && <ReceiveForm {...p} po={recv === "none" ? null : recv} onClose={() => setRecv(null)} changed={changed} />}
    {cancel && <Modal eyebrow="PURCHASE ORDER" title={`Cancel ${cancel.number}`} onClose={() => setCancel(null)}>
      <form onSubmit={async e => { e.preventDefault(); try { await cancelPurchaseOrder(cancel.id, reason); p.onNotice(`${cancel.number} cancelled. Anything already received stays in stock.`); setCancel(null); await changed(); } catch (err) { p.onNotice(msg(err)); } }}>
        <label>Reason<input value={reason} onChange={e => setReason(e.target.value)} required autoFocus /></label><button className="primary submit" disabled={!reason.trim()}>Cancel the order</button></form></Modal>}
  </section>;
}

function useStockItems(onNotice: (m: string) => void) {
  const [items, setItems] = useState<Item[]>([]), [suppliers, setSuppliers] = useState<Party[]>([]);
  useEffect(() => { listItems().then(r => setItems(r.filter(i => i.kind === "stock"))).catch(e => onNotice(msg(e))); getParties("supplier").then(setSuppliers).catch(e => onNotice(msg(e))); }, []);
  return { items, suppliers };
}

function PoForm(p: Props & { onClose: () => void; changed: () => Promise<void> }) {
  const { items, suppliers } = useStockItems(p.onNotice);
  const [supplier, setSupplier] = useState(""), [date, setDate] = useState(localDate()), [expected, setExpected] = useState(addDays(localDate(), 7)), [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const [rows, setRows] = useState([{ itemId: "", qty: "", cost: "" }]);
  const setRow = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const total = rows.reduce((s, r) => { try { return s + (r.qty && r.cost ? orderLineValue(toMilli(r.qty), num(r.cost)) : 0); } catch { return s; } }, 0);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const r = await createPurchaseOrder({ supplierId: Number(supplier), orderDate: date, expectedDate: expected, note, userId: p.user.id, lines: rows.filter(x => x.itemId || x.qty || x.cost).map(x => ({ itemId: Number(x.itemId), qtyMilli: toMilli(x.qty), unitCost: num(x.cost) })) });
      p.onNotice(`Purchase order ${r.number} created.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); }
    setBusy(false);
  }
  return <Modal eyebrow="PURCHASING" title="New purchase order" onClose={p.onClose} wide>
    <form onSubmit={save}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 16px" }}>
        <label>Supplier<select value={supplier} onChange={e => setSupplier(e.target.value)} required><option value="">Choose supplier</option>{suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Order date<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>Expected delivery<DateField type="date" value={expected} onChange={e => setExpected(e.target.value)} /></label></div>
      <label>Note (optional)<input value={note} onChange={e => setNote(e.target.value)} /></label>
      <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th><th className="right">QUANTITY</th><th className="right">EXPECTED COST EACH (BEFORE VAT)</th><th></th></tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}><td><select value={r.itemId} onChange={e => setRow(i, "itemId", e.target.value)} style={{ minWidth: 200 }}><option value="">Choose item</option>{items.map(it => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}</select></td>
          <td className="right"><input inputMode="decimal" value={r.qty} onChange={e => setRow(i, "qty", e.target.value)} style={{ width: 90, textAlign: "right" }} /></td>
          <td className="right"><input inputMode="decimal" value={r.cost} onChange={e => setRow(i, "cost", e.target.value)} style={{ width: 130, textAlign: "right" }} /></td>
          <td><button type="button" className="delete" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)}><Trash2 size={15} /></button></td></tr>)}</tbody></table></div>
      <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => setRows([...rows, { itemId: "", qty: "", cost: "" }])}><Plus size={15} /> Add line</button>
      <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Expected value: <b>{p.money(total)}</b>. An order records nothing in the books until goods are received.</p>
      <button className="primary submit" disabled={busy}>{busy ? "Saving…" : "Create order"}</button>
    </form></Modal>;
}

// ---------- goods received ----------
type RRow = { poLineId?: number; itemId: string; qty: string; total: string; touched: boolean; name?: string; unit?: string; remaining?: number; unitCost?: number };
function ReceiveForm(p: Props & { po: PoView | null; onClose: () => void; changed: () => Promise<void> }) {
  const { items, suppliers } = useStockItems(p.onNotice);
  const [date, setDate] = useState(localDate()), [due, setDue] = useState(addDays(localDate(), 30)), [supplier, setSupplier] = useState(""), [ref, setRef] = useState(""), [extra, setExtra] = useState(""), [extraNote, setExtraNote] = useState(""), [busy, setBusy] = useState(false);
  const vp = p.vatPrefs;
  const [vat, setVat] = useState<ItemVat>(vp.vatRegistered ? vp.docTreatment : "none"), [includes, setIncludes] = useState(vp.amountIncludesVat);
  const [rows, setRows] = useState<RRow[]>(p.po ? p.po.lines.filter(l => l.remaining > 0).map(l => ({ poLineId: l.id, itemId: String(l.itemId), qty: String(l.remaining / 1000), total: String(orderLineValue(l.remaining, l.unitCost)), touched: false, name: l.name, unit: l.unit, remaining: l.remaining, unitCost: l.unitCost })) : [{ itemId: "", qty: "", total: "", touched: false }]);
  const setRow = (i: number, k: "qty" | "total" | "itemId", v: string) => setRows(rows.map((r, j) => {
    if (j !== i) return r;
    const n = { ...r, [k]: v, touched: r.touched || k === "total" };
    if (k === "qty" && r.unitCost !== undefined && !r.touched) { try { n.total = String(orderLineValue(toMilli(v), r.unitCost)); } catch { /* keep */ } }
    return n;
  }));
  const used = rows.filter(r => r.qty && r.total);
  const lineSum = used.reduce((s, r) => s + num(r.total), 0), extraN = num(extra);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const r = await receiveGoods({ poId: p.po?.id, supplierId: p.po ? undefined : Number(supplier), date, dueDate: due, reference: ref, extraCost: extraN, extraCostNote: extraNote, vatTreatment: vat, vatRate: vp.rate, amountIncludesVat: includes, vatRegistered: vp.vatRegistered, userId: p.user.id,
        lines: used.map(x => ({ poLineId: x.poLineId, itemId: Number(x.itemId), qtyMilli: toMilli(x.qty), lineTotal: num(x.total) })) });
      p.onNotice(`${r.number} recorded as ${r.stockReference}. Supplier bill ${r.billNumber}; stock added at ${p.money(r.net)} before VAT.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); }
    setBusy(false);
  }
  return <Modal eyebrow="GOODS RECEIVED" title={p.po ? `Receive against ${p.po.number} · ${p.po.supplierName}` : "Receive stock without an order"} onClose={p.onClose} wide>
    <form onSubmit={save}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>Date received<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        {!p.po && <label>Supplier<select value={supplier} onChange={e => setSupplier(e.target.value)} required><option value="">Choose supplier</option>{suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        <label>Bill due date<DateField type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>Supplier invoice or delivery note no. (optional)<input value={ref} onChange={e => setRef(e.target.value)} /></label></div>
      <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th>{p.po && <th className="right">STILL DUE</th>}<th className="right">QUANTITY RECEIVED</th><th className="right">COST OF THIS LINE</th>{!p.po && <th></th>}</tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}><td className="description">{r.name ?? <select value={r.itemId} onChange={e => setRow(i, "itemId", e.target.value)} style={{ minWidth: 200 }}><option value="">Choose item</option>{items.map(it => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}</select>}</td>
          {p.po && <td className="right">{fmtQty(r.remaining ?? 0)} {r.unit}</td>}
          <td className="right"><input inputMode="decimal" value={r.qty} onChange={e => setRow(i, "qty", e.target.value)} style={{ width: 90, textAlign: "right" }} placeholder={p.po ? "0 = not yet" : ""} /></td>
          <td className="right"><input inputMode="numeric" value={r.total} onChange={e => setRow(i, "total", e.target.value)} style={{ width: 130, textAlign: "right" }} /></td>
          {!p.po && <td><button type="button" className="delete" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)}><Trash2 size={15} /></button></td>}</tr>)}</tbody></table></div>
      {!p.po && <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => setRows([...rows, { itemId: "", qty: "", total: "", touched: false }])}><Plus size={15} /> Add line</button>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>Freight, clearing or handling (optional, TZS)<input inputMode="numeric" value={extra} onChange={e => setExtra(e.target.value)} /></label>
        <label>What it is for<input value={extraNote} onChange={e => setExtraNote(e.target.value)} placeholder="Freight from Dar" /></label></div>
      {vp.vatRegistered && <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>VAT on this delivery<select value={vat} onChange={e => setVat(e.target.value as ItemVat)}><option value="standard">Standard rate ({vp.rate}%)</option><option value="zero">Zero-rated</option><option value="exempt">Exempt</option><option value="none">No VAT</option></select></label>
        {vat === "standard" && <label className="check-label"><input type="checkbox" checked={includes} onChange={e => setIncludes(e.target.checked)} /><span><b>Amounts include VAT</b><small>Untick if the amounts are before VAT.</small></span></label>}</div>}
      <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Total for the bill: <b>{p.money(lineSum + extraN)}</b>{extraN > 0 ? ` (lines ${p.money(lineSum)} plus ${p.money(extraN)} extra, shared across the lines and added to stock cost)` : ""}. A supplier bill is raised; pay it from Supplier bills.</p>
      <button className="primary submit" disabled={busy || used.length === 0}>{busy ? "Saving…" : "Record goods received"}</button>
    </form></Modal>;
}

function Receipts(p: Props) {
  const [rows, setRows] = useState<GrnView[]>([]);
  useEffect(() => { listReceipts().then(setRows).catch(e => p.onNotice(msg(e))); }, [p.version]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Goods received notes</h3><p>Every delivery, with the stock movement and supplier bill it created. To undo one, use Reverse on the Stock page.</p></div></div>
    {rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>Nothing received through purchasing yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>GRN</th><th>DATE</th><th>SUPPLIER</th><th>ORDER</th><th>STOCK</th><th>BILL</th><th className="right">TOTAL</th><th className="right">OF WHICH EXTRA COST</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id} style={r.reversed ? { opacity: 0.55 } : undefined}><td className="description">{r.number}{r.reversed ? " (reversed)" : ""}</td><td>{r.date}</td><td>{r.supplierName}</td><td>{r.poNumber || "—"}</td><td>{r.stockReference}</td><td>{r.billNumber || "—"}</td><td className="right">{p.money(r.total)}</td><td className="right">{r.extraCost ? p.money(r.extraCost) : "—"}</td></tr>)}
      </tbody></table></div>}
  </section>;
}

// ---------- supplier returns ----------
function Returns(p: Props) {
  const [rows, setRows] = useState<ReturnView[]>([]), [form, setForm] = useState(false), [tick, setTick] = useState(0);
  useEffect(() => { listSupplierReturns().then(setRows).catch(e => p.onNotice(msg(e))); }, [p.version, tick]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Supplier returns and debit notes</h3><p>Send stock back and take the credit off what you owe on the supplier's bill. To undo a return, use Reverse on the Stock page.</p></div><button className="primary" onClick={() => setForm(true)}><Plus size={15} /> New return</button></div>
    {rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No supplier returns yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>DEBIT NOTE</th><th>DATE</th><th>SUPPLIER</th><th>BILL</th><th>REASON</th><th className="right">CREDIT</th><th className="right">STOCK COST</th><th>STOCK</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id} style={r.reversed ? { opacity: 0.55 } : undefined}><td className="description">{r.number}{r.reversed ? " (reversed)" : ""}</td><td>{r.date}</td><td>{r.supplierName}</td><td>{r.billNumber}</td><td>{r.reason}</td><td className="right">{p.money(r.gross)}</td><td className="right">{p.money(r.cost)}</td><td>{r.stockReference}</td></tr>)}
      </tbody></table></div>}
    {form && <ReturnForm {...p} onClose={() => setForm(false)} changed={async () => { await p.onChanged(); setTick(t => t + 1); }} />}
  </section>;
}

function ReturnForm(p: Props & { onClose: () => void; changed: () => Promise<void> }) {
  const [bills, setBills] = useState<ReturnableBill[]>([]), [billId, setBillId] = useState(""), [date, setDate] = useState(localDate()), [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
  const [qty, setQty] = useState<Record<number, string>>({}), [credit, setCredit] = useState<Record<number, string>>({}), [confirm, setConfirm] = useState(false);
  useEffect(() => { listReturnableBills().then(setBills).catch(e => p.onNotice(msg(e))); }, []);
  const bill = bills.find(b => String(b.billId) === billId) ?? null;
  const total = bill ? bill.items.reduce((s, i) => s + (qty[i.itemId] ? num(credit[i.itemId] ?? "") : 0), 0) : 0;
  async function go() {
    if (!bill) return; setBusy(true);
    try {
      const r = await createSupplierReturn({ billId: bill.billId, date, reason, userId: p.user.id, lines: bill.items.filter(i => qty[i.itemId]).map(i => ({ itemId: i.itemId, qtyMilli: toMilli(qty[i.itemId]), credit: num(credit[i.itemId] ?? "") })) });
      p.onNotice(`Debit note ${r.number}: ${p.money(r.gross)} credited on ${bill.number}.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); setConfirm(false); }
    setBusy(false);
  }
  return <Modal eyebrow="SUPPLIER RETURN" title="Return stock to a supplier" onClose={p.onClose} wide>
    <form onSubmit={e => { e.preventDefault(); setConfirm(true); }}>
      {bills.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No open supplier bills from received stock. Returns are credited against a bill that still has a balance. If the bill is already paid, ask the supplier for a refund and record it as a normal receipt.</p> : <>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "0 16px" }}>
          <label>Supplier bill<select value={billId} onChange={e => { setBillId(e.target.value); setQty({}); setCredit({}); }} required><option value="">Choose bill</option>{bills.map(b => <option key={b.billId} value={b.billId}>{b.number} · {b.supplierName} · {b.date} · owes {p.money(b.outstanding)}</option>)}</select></label>
          <label>Date returned<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label></div>
        {bill && <>
          <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th><th className="right">COULD GO BACK</th><th className="right">QUANTITY RETURNED</th><th className="right">CREDIT FROM SUPPLIER{bill.vatTreatment === "standard" && bill.includesVat ? " (INCL. VAT)" : ""}</th></tr></thead><tbody>
            {bill.items.map(i => <tr key={i.itemId}><td className="description">{i.name}</td><td className="right">{fmtQty(i.available)} {i.unit}</td>
              <td className="right"><input inputMode="decimal" value={qty[i.itemId] ?? ""} onChange={e => setQty({ ...qty, [i.itemId]: e.target.value })} style={{ width: 90, textAlign: "right" }} /></td>
              <td className="right"><input inputMode="numeric" value={credit[i.itemId] ?? ""} onChange={e => setCredit({ ...credit, [i.itemId]: e.target.value })} style={{ width: 130, textAlign: "right" }} /></td></tr>)}</tbody></table></div>
          <label>Reason<input value={reason} onChange={e => setReason(e.target.value)} placeholder="Damaged, wrong item, expired…" required /></label>
          <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Credit: <b>{p.money(total)}</b> of {p.money(bill.outstanding)} still owed. Stock leaves at its own average cost; if the credit is different, the difference goes to Cost of Goods Sold.</p></>}
        <button className="primary submit" disabled={busy || !bill || total <= 0 || !reason.trim()}>{busy ? "Saving…" : "Record return"}</button></>}
    </form>
    {confirm && <Confirm title="Record this return?" message={`This takes ${p.money(total)} off ${bill?.number} and removes the stock. You can undo it from the Stock page.`} yes="Record return" onYes={go} onNo={() => setConfirm(false)} />}
  </Modal>;
}

// ---------- supplier statements ----------
function Statements(p: Props) {
  const [suppliers, setSuppliers] = useState<Party[]>([]), [sid, setSid] = useState(""), [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`), [to, setTo] = useState(localDate()), [st, setSt] = useState<SupplierStatement | null>(null);
  useEffect(() => { getParties("supplier", true).then(setSuppliers).catch(e => p.onNotice(msg(e))); }, []);
  useEffect(() => { if (!sid) { setSt(null); return; } getSupplierStatement(Number(sid), from, to).then(setSt).catch(e => p.onNotice(msg(e))); }, [sid, from, to, p.version]);
  const name = suppliers.find(s => String(s.id) === sid)?.name ?? "";
  return <section className="panel">
    <div className="panel-head"><div><h3>Supplier statement</h3><p>What you were billed, what you paid or were credited, and what you owe, as at the end date. Use it to check a supplier's own statement.</p></div>
      {st && <button className="secondary" onClick={() => downloadCsv(`statement-${name.replace(/[^A-Za-z0-9]+/g, "-")}-${from}-to-${to}.csv`, statementCsv(name, st))}><Download size={14} /> Export CSV</button>}</div>
    <div className="table-actions wrap" style={{ marginBottom: 12 }}>
      <label className="filter-date">Supplier<select value={sid} onChange={e => setSid(e.target.value)}><option value="">Choose supplier</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="filter-date">From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="filter-date">To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div>
    {!st ? <p style={{ fontSize: 12, color: "#8995a3" }}>Choose a supplier.</p> : <>
      <div className="table-wrap"><table><thead><tr><th>DATE</th><th>TYPE</th><th>REFERENCE</th><th>DESCRIPTION</th><th className="right">BILLED</th><th className="right">PAID / CREDITED</th><th className="right">YOU OWE</th></tr></thead><tbody>
        <tr><td colSpan={6} className="description">Opening balance</td><td className="right amount">{p.money(st.opening)}</td></tr>
        {st.lines.map((l, i) => <tr key={i}><td>{l.date}</td><td>{l.kind === "bill" ? "Bill" : l.kind === "debit_note" ? "Debit note" : "Payment"}</td><td className="description">{l.ref}</td><td>{l.description}</td><td className="right">{l.charge ? p.money(l.charge) : ""}</td><td className="right">{l.credit ? p.money(l.credit) : ""}</td><td className="right">{p.money(l.balance)}</td></tr>)}
        <tr><td colSpan={4} className="description">Closing balance at {st.to}</td><td className="right amount">{p.money(st.totalCharges)}</td><td className="right amount">{p.money(st.totalCredits)}</td><td className="right amount">{p.money(st.closing)}</td></tr>
      </tbody></table></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))", gap: 10, marginTop: 14 }}>
        {([["Current", st.aging.current], ["1–30 days late", st.aging.d1_30], ["31–60", st.aging.d31_60], ["61–90", st.aging.d61_90], ["Over 90", st.aging.d90plus]] as Array<[string, number]>).map(([l, v]) => <div key={l} style={{ border: "1px solid #eef1f4", borderRadius: 8, padding: "9px 11px" }}><div style={{ fontSize: 10, color: "#718094" }}>{l}</div><div style={{ font: "700 13px var(--ui)", color: "#243448", marginTop: 3 }}>{p.money(v)}</div></div>)}</div></>}
  </section>;
}
