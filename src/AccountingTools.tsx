import { useEffect, useMemo, useState } from "react";
import { getCashFlow, getComparativeIncome, getComparativeBalance, getAccountActivity, listReconcilableAccounts, getReconciliationWorksheet, saveReconciliation, listReconciliations, undoLastReconciliation, postingChecks } from "./accountingDb";
import type { CashFlowReport, ComparativeIncome, ComparativeBalance, AccountActivity, ReconcilableAccount, Worksheet, ReconciliationRecord } from "./accountingDb";
import { getAccounts } from "./ledger";
import type { Account, IntegrityCheck } from "./ledger";
import { closeYear, getPeriodStatus, previewClose, reopenYear, setPeriodLock } from "./periodDb";
import type { ClosePreview, FiscalClose } from "./periodDb";
import { explainDifference, reconciliationState, SOURCE_LABEL } from "./accountingCalc";
import type { CompareMode, CompareRow } from "./accountingCalc";
import DateField from "./DateField";
import { localDate } from "./parties";
import { Confirm, Modal, downloadCsv, msg } from "./ui";

type Mode = "compare" | "cashflow" | "activity" | "acctrec" | "yearend" | "posting";
type P = { money: (n: number) => string; onNotice: (m: string) => void; version: number; onChanged: () => void; userId?: number; isOwner?: boolean };
const monthStart = () => localDate().slice(0, 8) + "01";
const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n}%`);

export default function AccountingTools({ money, onNotice, version, onChanged, userId, isOwner }: P) {
  const [mode, setMode] = useState<Mode>("compare");
  const tabs: Array<[Mode, string]> = [["compare", "Compare periods"], ["cashflow", "Cash flow"], ["activity", "Account activity"], ["acctrec", "Account reconciliation"], ["yearend", "Year-end & period lock"], ["posting", "Ledger posting checks"]];
  return <>
    <div className="table-actions wrap" style={{ marginBottom: 14 }}>{tabs.map(([k, l]) => <button key={k} type="button" className={mode === k ? "primary" : "secondary"} onClick={() => setMode(k)}>{l}</button>)}</div>
    {mode === "compare" && <Compare money={money} onNotice={onNotice} version={version} onChanged={onChanged} />}
    {mode === "cashflow" && <CashFlowView money={money} onNotice={onNotice} version={version} onChanged={onChanged} />}
    {mode === "yearend" && <YearEnd money={money} onNotice={onNotice} version={version} onChanged={onChanged} userId={userId} isOwner={isOwner} />}
    {mode === "activity" && <Activity money={money} onNotice={onNotice} version={version} onChanged={onChanged} />}
    {mode === "acctrec" && <AccountRec money={money} onNotice={onNotice} version={version} onChanged={onChanged} userId={userId} />}
    {mode === "posting" && <Posting onNotice={onNotice} version={version} />}
  </>;
}

function CompareTable({ rows, money, total }: { rows: CompareRow[]; money: (n: number) => string; total?: CompareRow }) {
  const line = (r: CompareRow, bold?: boolean) => <tr key={r.code + r.name} style={bold ? { fontWeight: 700 } : undefined}><td>{r.code && <span className="mono">{r.code} </span>}{r.name}</td><td className="right">{money(r.current)}</td><td className="right">{money(r.previous)}</td><td className="right">{money(r.change)}</td><td className="right">{pct(r.changePct)}</td></tr>;
  return <>{rows.map(r => line(r))}{total && line(total, true)}</>;
}

function Compare({ money, onNotice, version }: P) {
  const [from, setFrom] = useState(monthStart()), [to, setTo] = useState(localDate()), [cmp, setCmp] = useState<CompareMode>("previous_period");
  const [inc, setInc] = useState<ComparativeIncome | null>(null), [bal, setBal] = useState<ComparativeBalance | null>(null);
  useEffect(() => { setInc(null); setBal(null); Promise.all([getComparativeIncome(from, to, cmp), getComparativeBalance(from, to, cmp)]).then(([i, b]) => { setInc(i); setBal(b); }).catch(e => onNotice(msg(e))); }, [from, to, cmp, version]);
  function exportCsv() {
    if (!inc || !bal) return;
    const r = (x: CompareRow) => [x.code, x.name, x.current, x.previous, x.change, x.changePct ?? ""];
    downloadCsv(`comparative_${from}_${to}.csv`, [["Income statement", `${inc.current.from} to ${inc.current.to}`, `${inc.previous.from} to ${inc.previous.to}`, "Change", "Change %"], ...inc.income.map(r), r(inc.totals.income), ...inc.costOfSales.map(r), r(inc.totals.grossProfit), ...inc.operatingExpenses.map(r), r(inc.totals.netProfit), [], ["Balance sheet", `at ${bal.asOf}`, `at ${bal.previousAsOf}`, "Change", "Change %"], ...bal.assets.map(r), r(bal.totals.assets), ...bal.liabilities.map(r), r(bal.totals.liabilities), ...bal.equity.map(r), r(bal.totals.equity)]);
  }
  const head = (a: string, b: string) => <thead><tr><th>ACCOUNT</th><th className="right">{a}</th><th className="right">{b}</th><th className="right">CHANGE</th><th className="right">%</th></tr></thead>;
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Compare periods</h3><p>Income and expenses for the period are set beside the previous period (the same number of days just before) or the same dates last year. The balance sheet is compared at the end date of each.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label>From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <label>Compare with<select value={cmp} onChange={e => setCmp(e.target.value as CompareMode)}><option value="previous_period">Previous period</option><option value="previous_year">Same dates last year</option></select></label>
        <button type="button" className="secondary" onClick={exportCsv} disabled={!inc || !bal}>Export CSV</button>
      </div>
    </section>
    {!inc || !bal ? <section className="panel"><p>Working out your figures…</p></section> : <>
      <section className="panel"><div className="panel-head"><div><h3>Income statement</h3></div></div>
        <div className="table-wrap"><table>{head(`${inc.current.from} to ${inc.current.to}`, `${inc.previous.from} to ${inc.previous.to}`)}<tbody>
          <CompareTable rows={inc.income} money={money} total={inc.totals.income} /><CompareTable rows={inc.costOfSales} money={money} total={inc.totals.costOfSales} />
          <CompareTable rows={[]} money={money} total={inc.totals.grossProfit} /><CompareTable rows={inc.operatingExpenses} money={money} total={inc.totals.operatingExpenses} /><CompareTable rows={[]} money={money} total={inc.totals.netProfit} />
        </tbody></table></div></section>
      <section className="panel"><div className="panel-head"><div><h3>Balance sheet</h3><p>Profit since the last close is shown as its own line, so both columns add up.</p></div></div>
        <div className="table-wrap"><table>{head(`at ${bal.asOf}`, `at ${bal.previousAsOf}`)}<tbody>
          <CompareTable rows={bal.assets} money={money} total={bal.totals.assets} /><CompareTable rows={bal.liabilities} money={money} total={bal.totals.liabilities} />
          <CompareTable rows={bal.equity} money={money} total={bal.totals.equity} /><CompareTable rows={[]} money={money} total={bal.totals.liabilitiesAndEquity} />
        </tbody></table></div></section>
    </>}
  </>;
}

function Activity({ money, onNotice, version }: P) {
  const [accounts, setAccounts] = useState<Account[]>([]), [code, setCode] = useState("1000"), [from, setFrom] = useState(monthStart()), [to, setTo] = useState(localDate());
  const [r, setR] = useState<AccountActivity | null>(null);
  useEffect(() => { getAccounts().then(a => { setAccounts(a); setCode(c => (a.some(x => x.code === c) ? c : a[0]?.code ?? c)); }).catch(e => onNotice(msg(e))); }, [version]);
  useEffect(() => { setR(null); getAccountActivity(code, from, to).then(setR).catch(e => onNotice(msg(e))); }, [code, from, to, version]);
  function exportCsv() {
    if (!r) return;
    downloadCsv(`activity_${code}_${from}_${to}.csv`, [["Date", "Entry", "Description", "Source", "Debit", "Credit", "Balance"], ["", "", "Opening balance", "", "", "", r.opening], ...r.rows.map(x => [x.date, x.entryNumber, x.lineDescription ? `${x.description} · ${x.lineDescription}` : x.description, SOURCE_LABEL[x.sourceType] ?? x.sourceType, x.debit, x.credit, x.balance]), ["", "", "Closing balance", "", r.debits, r.credits, r.closing]]);
  }
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Account activity</h3><p>Every movement on one account with a running balance, a month-by-month summary and a breakdown by where the entries came from.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label>Account<select value={code} onChange={e => setCode(e.target.value)}>{accounts.map(a => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select></label>
        <label>From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <button type="button" className="secondary" onClick={exportCsv} disabled={!r}>Export CSV</button>
      </div>
    </section>
    {!r ? <section className="panel"><p>Loading…</p></section> : <>
      <section className="panel"><div className="stat-row" style={{ display: "flex", gap: 24, flexWrap: "wrap", fontSize: 13 }}>
        <div><div className="muted">Opening</div><b>{money(r.opening)}</b></div><div><div className="muted">Debits</div><b>{money(r.debits)}</b></div><div><div className="muted">Credits</div><b>{money(r.credits)}</b></div><div><div className="muted">Closing</div><b>{money(r.closing)}</b></div><div><div className="muted">Entries</div><b>{r.rows.length}</b></div>
      </div></section>
      <section className="panel"><div className="panel-head"><div><h3>By month</h3></div></div>
        <div className="table-wrap"><table><thead><tr><th>MONTH</th><th className="right">DEBITS</th><th className="right">CREDITS</th><th className="right">NET MOVEMENT</th><th className="right">CLOSING</th></tr></thead><tbody>
          {r.monthly.map(m => <tr key={m.month}><td>{m.month}</td><td className="right">{money(m.debits)}</td><td className="right">{money(m.credits)}</td><td className="right">{money(m.net)}</td><td className="right">{money(m.closing)}</td></tr>)}</tbody></table></div></section>
      <section className="panel"><div className="panel-head"><div><h3>By source</h3></div></div>
        <div className="table-wrap"><table><thead><tr><th>SOURCE</th><th className="right">LINES</th><th className="right">DEBITS</th><th className="right">CREDITS</th></tr></thead><tbody>
          {r.bySource.length === 0 ? <tr><td colSpan={4}>No movements in this period.</td></tr> : r.bySource.map(s => <tr key={s.sourceType}><td>{SOURCE_LABEL[s.sourceType] ?? s.sourceType}</td><td className="right">{s.entries}</td><td className="right">{money(s.debits)}</td><td className="right">{money(s.credits)}</td></tr>)}</tbody></table></div></section>
      <section className="panel"><div className="panel-head"><div><h3>Movements</h3></div></div>
        <div className="table-wrap"><table><thead><tr><th>DATE</th><th>ENTRY</th><th>DESCRIPTION</th><th>SOURCE</th><th className="right">DEBIT</th><th className="right">CREDIT</th><th className="right">BALANCE</th></tr></thead><tbody>
          <tr><td colSpan={6}><i>Opening balance</i></td><td className="right">{money(r.opening)}</td></tr>
          {r.rows.map((x, i) => <tr key={i}><td>{x.date}</td><td>{x.entryNumber}{x.status === "reversed" ? " (reversed)" : ""}</td><td>{x.description}{x.lineDescription ? ` · ${x.lineDescription}` : ""}</td><td>{SOURCE_LABEL[x.sourceType] ?? x.sourceType}</td><td className="right">{x.debit ? money(x.debit) : ""}</td><td className="right">{x.credit ? money(x.credit) : ""}</td><td className="right">{money(x.balance)}</td></tr>)}</tbody></table></div></section>
    </>}
  </>;
}

function AccountRec({ money, onNotice, version, onChanged, userId }: P) {
  const [accts, setAccts] = useState<ReconcilableAccount[]>([]), [code, setCode] = useState("1010"), [date, setDate] = useState(localDate()), [bal, setBal] = useState(""), [note, setNote] = useState("");
  const [ws, setWs] = useState<Worksheet | null>(null), [ticked, setTicked] = useState<Set<number>>(new Set()), [history, setHistory] = useState<ReconciliationRecord[]>([]);
  const [undo, setUndo] = useState(false), [reason, setReason] = useState(""), [tick, setTick] = useState(0);
  useEffect(() => { listReconcilableAccounts().then(a => { setAccts(a); setCode(c => (a.some(x => x.code === c) ? c : a[0]?.code ?? c)); }).catch(e => onNotice(msg(e))); }, []);
  useEffect(() => { setWs(null); setTicked(new Set()); getReconciliationWorksheet(code, date).then(setWs).catch(e => onNotice(msg(e))); listReconciliations(code).then(setHistory).catch(() => {}); }, [code, date, version, tick]);
  const statement = bal.trim() === "" || !/^-?\d+$/.test(bal.trim()) ? null : Number(bal.trim());
  const state = useMemo(() => (ws && statement !== null ? reconciliationState(statement, ws.clearedOpening, ws.lines.filter(l => ticked.has(l.lineId)), ws.lines) : null), [ws, statement, ticked]);
  const suggestion = useMemo(() => (ws && state && !state.ok ? explainDifference(state.difference, ws.lines.filter(l => !ticked.has(l.lineId))) : null), [ws, state, ticked]);
  const toggle = (id: number) => setTicked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  async function finish() {
    if (!ws || statement === null) return;
    try { const r = await saveReconciliation({ code, statementDate: date, statementBalance: statement, lineIds: [...ticked], note, userId }); onNotice(`Reconciled ${r.items} entries. The ledger balance on ${date} is ${money(r.ledgerBalance)}${r.unreconciledLedgerDifference ? `, ${money(Math.abs(r.unreconciledLedgerDifference))} ${r.unreconciledLedgerDifference > 0 ? "less" : "more"} than the statement because of items not yet cleared.` : "."}`); setNote(""); setBal(""); setTick(t => t + 1); onChanged(); } catch (e) { onNotice(msg(e)); }
  }
  async function doUndo() { try { await undoLastReconciliation(code, reason); setUndo(false); setReason(""); setTick(t => t + 1); onNotice("The last reconciliation was undone."); onChanged(); } catch (e) { onNotice(msg(e)); } }
  const lastLive = history.find(h => !h.undone);
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Account reconciliation</h3><p>Match the ledger to a bank, mobile-money or cash statement. Enter the statement's closing balance, tick the entries that appear on it, and finish when the difference is zero. Enter an overdrawn balance as a negative number.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label>Account<select value={code} onChange={e => setCode(e.target.value)}>{accts.map(a => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select></label>
        <label>Statement date<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>Statement balance (TZS)<input inputMode="numeric" value={bal} onChange={e => setBal(e.target.value)} placeholder="0" /></label>
      </div>
    </section>
    {!ws ? <section className="panel"><p>Loading…</p></section> : <>
      <section className="panel"><div style={{ display: "flex", gap: 24, flexWrap: "wrap", fontSize: 13 }}>
        <div><div className="muted">Ledger balance on {date}</div><b>{money(ws.ledgerBalance)}</b></div>
        <div><div className="muted">Already reconciled</div><b>{money(ws.clearedOpening)}</b>{ws.lastReconciled && <div className="muted">to {ws.lastReconciled.date}</div>}</div>
        <div><div className="muted">Ticked now</div><b>{money(state ? state.clearedBalance - ws.clearedOpening : 0)}</b></div>
        <div><div className="muted">Difference</div><b style={{ color: state ? (state.ok ? "#2f8f5b" : "#cf695c") : undefined }}>{state ? money(state.difference) : "Enter the statement balance"}</b></div>
      </div>
        {suggestion && suggestion.length > 0 && <p style={{ fontSize: 12, marginTop: 10 }}>Tip: the difference matches {suggestion.length === 1 ? "one entry" : "two entries"} in the list. <button type="button" className="secondary" onClick={() => setTicked(s => new Set([...s, ...suggestion]))}>Tick {suggestion.length === 1 ? "it" : "them"}</button></p>}
      </section>
      <section className="panel"><div className="panel-head"><div><h3>Entries not yet reconciled</h3></div><div className="table-actions"><button type="button" className="secondary" onClick={() => setTicked(new Set(ws.lines.map(l => l.lineId)))}>Tick all</button><button type="button" className="secondary" onClick={() => setTicked(new Set())}>Clear</button></div></div>
        <div className="table-wrap"><table><thead><tr><th></th><th>DATE</th><th>ENTRY</th><th>DESCRIPTION</th><th className="right">DEBIT</th><th className="right">CREDIT</th></tr></thead><tbody>
          {ws.lines.length === 0 ? <tr><td colSpan={6}>Everything up to this date is already reconciled.</td></tr> : ws.lines.map(l => <tr key={l.lineId}><td><input type="checkbox" checked={ticked.has(l.lineId)} onChange={() => toggle(l.lineId)} aria-label={`Tick ${l.entryNumber}`} /></td><td>{l.date}</td><td>{l.entryNumber}</td><td>{l.description}</td><td className="right">{l.debit ? money(l.debit) : ""}</td><td className="right">{l.credit ? money(l.credit) : ""}</td></tr>)}</tbody></table></div>
        <div style={{ display: "flex", gap: 10, marginTop: 14, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label style={{ flex: 1, minWidth: 220 }}>Note (optional)<input value={note} onChange={e => setNote(e.target.value)} /></label>
          <button type="button" className="primary" disabled={!state || !state.ok || ticked.size === 0} onClick={finish}>Finish reconciliation</button>
        </div>
      </section>
      <section className="panel"><div className="panel-head"><div><h3>Reconciliation history</h3></div>{lastLive && <button type="button" className="secondary" onClick={() => setUndo(true)}>Undo last</button>}</div>
        <div className="table-wrap"><table><thead><tr><th>STATEMENT DATE</th><th className="right">STATEMENT BALANCE</th><th className="right">LEDGER BALANCE</th><th className="right">ENTRIES</th><th>NOTE</th><th>STATUS</th></tr></thead><tbody>
          {history.length === 0 ? <tr><td colSpan={6}>No reconciliations yet for this account.</td></tr> : history.map(h => <tr key={h.id}><td>{h.statementDate}</td><td className="right">{money(h.statementBalance)}</td><td className="right">{money(h.ledgerBalance)}</td><td className="right">{h.items}</td><td>{h.note}</td><td>{h.undone ? `Undone: ${h.undoReason}` : "Reconciled"}</td></tr>)}</tbody></table></div></section>
    </>}
    {undo && lastLive && <Modal eyebrow="PLEASE CONFIRM" title="Undo the last reconciliation?" onClose={() => setUndo(false)}>
      <p style={{ fontSize: 13, color: "#59697a", lineHeight: 1.5, margin: "16px 0 0" }}>The {lastLive.items} entries reconciled to {lastLive.statementDate} become unreconciled again. The record stays in the history and the audit trail.</p>
      <label style={{ display: "block", marginTop: 12 }}>Reason<input value={reason} onChange={e => setReason(e.target.value)} autoFocus /></label>
      <div style={{ display: "flex", gap: 10, marginTop: 20 }}><button type="button" className="primary" disabled={!reason.trim()} onClick={doUndo}>Undo reconciliation</button><button type="button" className="secondary" onClick={() => setUndo(false)}>Cancel</button></div>
    </Modal>}
  </>;
}

function Posting({ onNotice, version }: { onNotice: (m: string) => void; version: number }) {
  const [checks, setChecks] = useState<IntegrityCheck[] | null>(null);
  useEffect(() => { setChecks(null); postingChecks().then(setChecks).catch(e => onNotice(msg(e))); }, [version]);
  if (!checks) return <section className="panel"><p>Checking…</p></section>;
  const bad = checks.filter(c => !c.ok).length;
  return <section className="panel">
    <div className="panel-head"><div><h3>Ledger posting checks</h3><p>Compares invoices, bills, payments, stock and payroll with the ledger. These checks are in addition to those on the Financial reports page, which also include them.</p></div></div>
    <p className={bad ? "" : "green-text"} style={{ fontSize: 13, fontWeight: 700 }}>{bad ? `${bad} check${bad > 1 ? "s" : ""} need attention.` : "All checks passed."}</p>
    <div style={{ display: "grid", gap: 8 }}>{checks.map(c => <div key={c.name} style={{ padding: "10px 12px", border: "1px solid #eef1f4", borderRadius: 8, fontSize: 13 }}><b style={{ color: c.ok ? "#2f8f5b" : "#cf695c" }}>{c.ok ? "OK" : "CHECK"}</b> · {c.name}<div className="muted" style={{ fontSize: 12 }}>{c.detail}</div></div>)}</div>
  </section>;
}

function CashFlowView({ money, onNotice, version }: P) {
  const y = localDate().slice(0, 4);
  const [from, setFrom] = useState(`${y}-01-01`), [to, setTo] = useState(localDate()), [r, setR] = useState<CashFlowReport | null>(null);
  useEffect(() => { setR(null); getCashFlow(from, to).then(setR).catch(e => onNotice(msg(e))); }, [from, to, version]);
  function exportCsv() {
    if (!r) return; const f = r.flow;
    downloadCsv(`cash_flow_${from}_${to}.csv`, [["Cash-flow statement", `${from} to ${to}`], ["Profit for the period", f.profit], ...f.workingCapital.map(l => [l.name, l.amount]), ["Net cash from operations", f.operating], ...f.investing.map(l => [l.name, l.amount]), ["Net cash from investing", f.totalInvesting], ...f.financing.map(l => [l.name, l.amount]), ["Net cash from financing", f.totalFinancing], ["Net change in cash", f.netChange], ["Cash at start", f.openingCash], ["Cash at end", f.closingCash]]);
  }
  const row = (label: string, v: number, bold?: boolean, key?: string) => <tr key={key ?? label} style={bold ? { fontWeight: 700 } : undefined}><td>{label}</td><td className="right">{money(v)}</td></tr>;
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Cash-flow statement</h3><p>Starts from profit and adjusts for money tied up in customers, stock and suppliers, then owner funding. Cash means Cash on Hand, Bank and Mobile Money. Year-end closing entries are left out.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label>From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <button type="button" className="secondary" onClick={exportCsv} disabled={!r}>Export CSV</button>
      </div>
    </section>
    {!r ? <section className="panel"><p>Working out your figures…</p></section> : <>
      <section className="panel">
        <p style={{ fontSize: 13, fontWeight: 700, color: r.flow.reconciled ? "#2f8f5b" : "#cf695c" }}>{r.flow.reconciled ? "Ties to the change in your cash and bank balances." : `Does not tie: the ledger shows a difference of ${money(r.flow.difference)}. Check the posting checks page.`}</p>
        <div className="table-wrap"><table><thead><tr><th>CASH FLOW</th><th className="right">TZS</th></tr></thead><tbody>
          <tr><td colSpan={2}><b>Operating activities</b></td></tr>
          {row("Profit for the period", r.flow.profit)}
          {r.flow.workingCapital.map(l => row(`${l.code} · ${l.name}`, l.amount, false, l.code))}
          {row("Net cash from operations", r.flow.operating, true)}
          {r.flow.investing.length > 0 && <><tr><td colSpan={2}><b>Investing activities</b></td></tr>{r.flow.investing.map(l => row(`${l.code} · ${l.name}`, l.amount, false, l.code))}{row("Net cash from investing", r.flow.totalInvesting, true)}</>}
          <tr><td colSpan={2}><b>Financing activities</b></td></tr>
          {r.flow.financing.length === 0 ? <tr><td colSpan={2} className="muted">No owner funding or loans in this period.</td></tr> : r.flow.financing.map(l => row(`${l.code} · ${l.name}`, l.amount, false, l.code))}
          {row("Net cash from financing", r.flow.totalFinancing, true)}
          {row("Net change in cash", r.flow.netChange, true)}{row("Cash at start", r.flow.openingCash)}{row("Cash at end", r.flow.closingCash, true)}
        </tbody></table></div>
      </section>
      <section className="panel"><div className="panel-head"><div><h3>By cash account</h3></div></div>
        <div className="table-wrap"><table><thead><tr><th>ACCOUNT</th><th className="right">START</th><th className="right">END</th><th className="right">CHANGE</th></tr></thead><tbody>
          {r.cashAccounts.map(c => <tr key={c.code}><td>{c.code} · {c.name}</td><td className="right">{money(c.opening)}</td><td className="right">{money(c.closing)}</td><td className="right">{money(c.closing - c.opening)}</td></tr>)}</tbody></table></div></section>
    </>}
  </>;
}

function YearEnd({ money, onNotice, version, onChanged, userId, isOwner }: P) {
  const [lock, setLock] = useState<string | null>(null), [closes, setCloses] = useState<FiscalClose[]>([]), [tick, setTick] = useState(0);
  const [lockDate, setLockDate] = useState(localDate()), [lockReason, setLockReason] = useState("");
  const [through, setThrough] = useState(`${Number(localDate().slice(0, 4)) - 1}-12-31`), [pv, setPv] = useState<ClosePreview | null>(null), [confirmClose, setConfirmClose] = useState(false);
  const [reopen, setReopen] = useState(false), [reason, setReason] = useState("");
  useEffect(() => { getPeriodStatus().then(s => { setLock(s.lockedThrough); setCloses(s.closes); }).catch(e => onNotice(msg(e))); }, [version, tick]);
  useEffect(() => { setPv(null); previewClose(through).then(setPv).catch(() => {}); }, [through, version, tick]);
  const done = () => { setTick(t => t + 1); onChanged(); };
  const live = closes.find(c => !c.undone);
  async function applyLock(date: string | null) { try { await setPeriodLock({ date, reason: lockReason, userId }); setLockReason(""); onNotice(date ? `The books are locked through ${date}.` : "The period lock was removed."); done(); } catch (e) { onNotice(msg(e)); } }
  async function doClose() { try { const r = await closeYear({ through, userId }); setConfirmClose(false); onNotice(`Closed through ${through}. ${r.entryNumber} moved ${money(r.netProfit)} to retained earnings and the period is locked.`); done(); } catch (e) { setConfirmClose(false); onNotice(msg(e)); } }
  async function doReopen() { try { const r = await reopenYear({ reason, userId }); setReopen(false); setReason(""); onNotice(`Year reopened (${r.reversalEntryNumber}). The lock is now ${r.lockedThrough ?? "off"}.`); done(); } catch (e) { onNotice(msg(e)); } }
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Period lock</h3><p>Nothing can be posted, back-dated or reversed on or before the lock date. Reversals must be dated after it.</p></div></div>
      <p style={{ fontSize: 14, fontWeight: 700 }}>{lock ? `Books locked through ${lock}` : "No period is locked."}</p>
      {isOwner ? <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label>Lock through<DateField type="date" value={lockDate} onChange={e => setLockDate(e.target.value)} /></label>
        <label style={{ flex: 1, minWidth: 220 }}>Reason<input value={lockReason} onChange={e => setLockReason(e.target.value)} /></label>
        <button type="button" className="primary" disabled={!lockReason.trim()} onClick={() => applyLock(lockDate)}>Set lock</button>
        <button type="button" className="secondary" disabled={!lockReason.trim() || !lock || !!live} onClick={() => applyLock(null)}>Remove lock</button>
      </div> : <p className="muted" style={{ fontSize: 12 }}>Only the owner can change the lock.</p>}
      {live && <p className="muted" style={{ fontSize: 12 }}>The lock cannot be removed or moved back before {live.closedThrough} while that year-end close stands. Use Reopen year.</p>}
    </section>
    <section className="panel">
      <div className="panel-head"><div><h3>Year-end close</h3><p>Moves the profit or loss of everything not yet closed, up to the date you choose, into Retained Earnings with one balanced journal, then locks the period. Reports still show the closed year's income and expenses.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}><label>Close through<DateField type="date" value={through} onChange={e => setThrough(e.target.value)} /></label></div>
      {pv && <><div className="table-wrap" style={{ marginTop: 10 }}><table><thead><tr><th>ACCOUNT</th><th>TYPE</th><th className="right">AMOUNT</th></tr></thead><tbody>
        {pv.rows.length === 0 ? <tr><td colSpan={3}>Nothing open to close at this date.</td></tr> : pv.rows.map(r => <tr key={r.code}><td>{r.code} · {r.name}</td><td>{r.type}</td><td className="right">{money(Math.abs(r.net))}</td></tr>)}
        <tr style={{ fontWeight: 700 }}><td colSpan={2}>{pv.netProfit >= 0 ? "Profit to retained earnings" : "Loss to retained earnings"}</td><td className="right">{money(Math.abs(pv.netProfit))}</td></tr></tbody></table></div>
        {isOwner ? <div style={{ display: "flex", gap: 10, marginTop: 14 }}><button type="button" className="primary" disabled={pv.rows.length === 0} onClick={() => setConfirmClose(true)}>Close the year</button>{live && <button type="button" className="secondary" onClick={() => setReopen(true)}>Reopen last close</button>}</div> : <p className="muted" style={{ fontSize: 12 }}>Only the owner can close or reopen a year.</p>}</>}
    </section>
    <section className="panel"><div className="panel-head"><div><h3>Close history</h3></div></div>
      <div className="table-wrap"><table><thead><tr><th>CLOSED THROUGH</th><th className="right">PROFIT / (LOSS)</th><th>STATUS</th></tr></thead><tbody>
        {closes.length === 0 ? <tr><td colSpan={3}>No year has been closed yet.</td></tr> : closes.map(c => <tr key={c.id}><td>{c.closedThrough}</td><td className="right">{money(c.netProfit)}</td><td>{c.undone ? `Reopened: ${c.undoReason}` : "Closed"}</td></tr>)}</tbody></table></div></section>
    {confirmClose && pv && <Confirm title="Close the year?" message={`This posts one journal dated ${through} that moves ${money(Math.abs(pv.netProfit))} ${pv.netProfit >= 0 ? "profit" : "loss"} to retained earnings, then locks the books through ${through}. Back up your data first. You can reopen the year afterwards if you need to.`} yes="Close the year" onYes={doClose} onNo={() => setConfirmClose(false)} />}
    {reopen && live && <Modal eyebrow="PLEASE CONFIRM" title="Reopen the last close?" onClose={() => setReopen(false)}>
      <p style={{ fontSize: 13, color: "#59697a", lineHeight: 1.5, margin: "16px 0 0" }}>The closing journal for {live.closedThrough} is reversed and the lock moves back. Income and expenses carry their balances again.</p>
      <label style={{ display: "block", marginTop: 12 }}>Reason<input value={reason} onChange={e => setReason(e.target.value)} autoFocus /></label>
      <div style={{ display: "flex", gap: 10, marginTop: 20 }}><button type="button" className="primary" disabled={!reason.trim()} onClick={doReopen}>Reopen year</button><button type="button" className="secondary" onClick={() => setReopen(false)}>Cancel</button></div>
    </Modal>}
  </>;
}
