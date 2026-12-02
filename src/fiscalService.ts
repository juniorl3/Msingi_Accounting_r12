// Fiscalisation service: stores provider settings and fiscal records, and drives each sale through the submission rules in fiscalCore.ts.
// Layered on the existing fiscal_queue (which holds the sale snapshot). Credentials are never stored here.
import { db, withTransaction } from "./db";
import type { Conn } from "./db";
import { getActiveBusiness } from "./business";
import type { FiscalSale } from "./fiscalAdapter.ts";
import type { FiscalProvider } from "./fiscalProvider.ts";
import { actionFor, fiscalReference, isCompleteAcceptance, mayLabelAsFiscal, nextStatus, retryDelayMinutes, validateForSubmission } from "./fiscalCore.ts";
import type { FiscalConfig, FiscalReceiptData, FiscalTxStatus, ProviderOutcome, TaxMapping } from "./fiscalCore.ts";

const NOW = "datetime('now','localtime')";
export async function initialiseFiscalProvider() {
  const d = await db();
  const ddl = [
    `CREATE TABLE IF NOT EXISTS fiscal_providers(business_id INTEGER PRIMARY KEY,provider TEXT NOT NULL DEFAULT 'none',environment TEXT NOT NULL DEFAULT 'sandbox' CHECK(environment IN ('sandbox','production')),business_name TEXT NOT NULL DEFAULT '',tin TEXT NOT NULL DEFAULT '',vrn TEXT NOT NULL DEFAULT '',vfd_serial TEXT NOT NULL DEFAULT '',offline_policy TEXT NOT NULL DEFAULT 'block' CHECK(offline_policy IN ('block','queue')),offline_approved INTEGER NOT NULL DEFAULT 0,max_pending_hours INTEGER NOT NULL DEFAULT 24,updated_at TEXT NOT NULL DEFAULT (${NOW}))`,
    `CREATE TABLE IF NOT EXISTS fiscal_tax_mappings(business_id INTEGER NOT NULL,vat_treatment TEXT NOT NULL,provider_code TEXT NOT NULL,PRIMARY KEY(business_id,vat_treatment))`,
    `CREATE TABLE IF NOT EXISTS fiscal_transactions(event_id INTEGER PRIMARY KEY REFERENCES stock_events(id),business_id INTEGER NOT NULL,reference TEXT NOT NULL UNIQUE,provider TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'not_submitted' CHECK(status IN ('not_submitted','pending','fiscalized','rejected','unknown','cancelled')),revision INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '',next_attempt_at TEXT,created_at TEXT NOT NULL DEFAULT (${NOW}),updated_at TEXT NOT NULL DEFAULT (${NOW}))`,
    `CREATE TABLE IF NOT EXISTS fiscal_remote_ids(business_id INTEGER NOT NULL,provider TEXT NOT NULL,key TEXT NOT NULL,remote_id TEXT NOT NULL,PRIMARY KEY(business_id,provider,key))`,
    `CREATE TABLE IF NOT EXISTS fiscal_receipts(event_id INTEGER PRIMARY KEY REFERENCES fiscal_transactions(event_id),receipt_no TEXT NOT NULL,verification_code TEXT NOT NULL,verification_url TEXT NOT NULL,fiscal_timestamp TEXT NOT NULL,response TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT (${NOW}))`,
    `CREATE TABLE IF NOT EXISTS fiscal_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,event_id INTEGER,event TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',user_id INTEGER,at TEXT NOT NULL DEFAULT (${NOW}))`,
    // Fiscal records are append-only: a fiscalised receipt can never be changed, and nothing here can be deleted.
    `CREATE TRIGGER IF NOT EXISTS fiscal_receipts_no_update BEFORE UPDATE ON fiscal_receipts BEGIN SELECT RAISE(ABORT,'A fiscal receipt cannot be changed.'); END`,
    `CREATE TRIGGER IF NOT EXISTS fiscal_receipts_no_delete BEFORE DELETE ON fiscal_receipts BEGIN SELECT RAISE(ABORT,'A fiscal receipt cannot be deleted.'); END`,
    `CREATE TRIGGER IF NOT EXISTS fiscal_tx_no_delete BEFORE DELETE ON fiscal_transactions BEGIN SELECT RAISE(ABORT,'Fiscal submissions cannot be deleted.'); END`,
    `CREATE TRIGGER IF NOT EXISTS fiscal_tx_final BEFORE UPDATE ON fiscal_transactions WHEN OLD.status IN ('fiscalized','cancelled') AND NEW.status<>OLD.status BEGIN SELECT RAISE(ABORT,'A fiscalised or cancelled sale cannot change status.'); END`,
    `CREATE TRIGGER IF NOT EXISTS fiscal_audit_no_update BEFORE UPDATE ON fiscal_audit_logs BEGIN SELECT RAISE(ABORT,'The fiscal audit log cannot be changed.'); END`,
    `CREATE TRIGGER IF NOT EXISTS fiscal_audit_no_delete BEFORE DELETE ON fiscal_audit_logs BEGIN SELECT RAISE(ABORT,'The fiscal audit log cannot be deleted.'); END`,
  ];
  for (const s of ddl) await d.execute(s);
  const have = (await d.select<Array<{ name: string }>>("SELECT name FROM pragma_table_info('fiscal_providers')")).map(c => c.name); // tables made by the earlier foundation build
  const txCols = (await d.select<Array<{ name: string }>>("SELECT name FROM pragma_table_info('fiscal_transactions')")).map(c => c.name);
  if (!txCols.includes("revision")) await d.execute("ALTER TABLE fiscal_transactions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
  if (!have.includes("offline_policy")) { await d.execute("ALTER TABLE fiscal_providers ADD COLUMN offline_policy TEXT NOT NULL DEFAULT 'block'"); await d.execute("ALTER TABLE fiscal_providers ADD COLUMN offline_approved INTEGER NOT NULL DEFAULT 0"); await d.execute("ALTER TABLE fiscal_providers ADD COLUMN max_pending_hours INTEGER NOT NULL DEFAULT 24"); }
}
const audit = (c: Conn, biz: number, eventId: number | null, event: string, detail: unknown, userId?: number) =>
  c.execute("INSERT INTO fiscal_audit_logs(business_id,event_id,event,detail,user_id) VALUES(?,?,?,?,?)", [biz, eventId, event, typeof detail === "string" ? detail : JSON.stringify(detail), userId ?? null]);

// ---------- settings ----------
export const EMPTY_CONFIG: FiscalConfig = { provider: "none", environment: "sandbox", businessName: "", tin: "", vrn: "", vfdSerial: "", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 };
export async function getFiscalConfig(c?: Conn, bizId?: number): Promise<FiscalConfig> { // inside a transaction, pass bizId: looking it up would wait on the queue the transaction holds
  const conn = c ?? await db(), biz = { id: bizId ?? (await getActiveBusiness()).id };
  const r = (await conn.select<Array<{ provider: FiscalConfig["provider"]; environment: FiscalConfig["environment"]; business_name: string; tin: string; vrn: string; vfd_serial: string; offline_policy: FiscalConfig["offlinePolicy"]; offline_approved: number; max_pending_hours: number }>>("SELECT * FROM fiscal_providers WHERE business_id=?", [biz.id]))[0];
  return r ? { provider: r.provider, environment: r.environment, businessName: r.business_name, tin: r.tin, vrn: r.vrn, vfdSerial: r.vfd_serial, offlinePolicy: r.offline_policy, offlineApproved: !!r.offline_approved, maxPendingHours: Number(r.max_pending_hours) } : { ...EMPTY_CONFIG };
}
export async function getTaxMappings(c?: Conn): Promise<TaxMapping> {
  const conn = c ?? await db(), biz = await getActiveBusiness();
  const rows = await conn.select<Array<{ vat_treatment: string; provider_code: string }>>("SELECT vat_treatment,provider_code FROM fiscal_tax_mappings WHERE business_id=?", [biz.id]);
  return Object.fromEntries(rows.map(r => [r.vat_treatment, r.provider_code]));
}
export async function saveFiscalConfig(cfg: FiscalConfig, mappings: TaxMapping, userId: number) {
  if (!["none", "digitax", "totalvfd"].includes(cfg.provider)) throw new Error("Choose a listed provider.");
  if (cfg.environment !== "sandbox" && cfg.environment !== "production") throw new Error("Environment must be sandbox or production.");
  if (cfg.offlinePolicy !== "block" && cfg.offlinePolicy !== "queue") throw new Error("Choose what happens when the internet is down.");
  if (!Number.isInteger(cfg.maxPendingHours) || cfg.maxPendingHours < 1 || cfg.maxPendingHours > 720) throw new Error("The longest wait for fiscalisation must be 1 to 720 hours.");
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const before = await getFiscalConfig(tx, biz.id);
    await tx.execute(`INSERT INTO fiscal_providers(business_id,provider,environment,business_name,tin,vrn,vfd_serial,offline_policy,offline_approved,max_pending_hours) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(business_id) DO UPDATE SET provider=excluded.provider,environment=excluded.environment,business_name=excluded.business_name,tin=excluded.tin,vrn=excluded.vrn,vfd_serial=excluded.vfd_serial,offline_policy=excluded.offline_policy,offline_approved=excluded.offline_approved,max_pending_hours=excluded.max_pending_hours,updated_at=${NOW}`,
      [biz.id, cfg.provider, cfg.environment, cfg.businessName.trim(), cfg.tin.trim(), cfg.vrn.trim(), cfg.vfdSerial.trim(), cfg.offlinePolicy, cfg.offlineApproved ? 1 : 0, cfg.maxPendingHours]);
    // every sale must reach the fiscal queue once a provider is chosen, so recording is switched on with it
    if (cfg.provider !== "none") await tx.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,'fiscal_mode','record') ON CONFLICT(business_id,key) DO UPDATE SET value='record'", [biz.id]);
    await tx.execute("DELETE FROM fiscal_tax_mappings WHERE business_id=?", [biz.id]);
    for (const [k, v] of Object.entries(mappings)) if (v.trim()) await tx.execute("INSERT INTO fiscal_tax_mappings(business_id,vat_treatment,provider_code) VALUES(?,?,?)", [biz.id, k, v.trim()]);
    await audit(tx, biz.id, null, "CONFIG_CHANGED", { before, after: cfg, mappings }, userId);
  });
}

// ---------- queueing and submission ----------
export type FiscalTx = { eventId: number; reference: string; status: FiscalTxStatus; attempts: number; lastError: string; nextAttemptAt: string | null; updatedAt: string };
const mapTx = (r: any): FiscalTx => ({ eventId: r.event_id, reference: r.reference, status: r.status, attempts: Number(r.attempts), lastError: r.last_error, nextAttemptAt: r.next_attempt_at, updatedAt: r.updated_at });

/** Creates the fiscal record for a recorded sale (idempotent: the reference is derived from the sale, so calling it twice changes nothing). */
export async function enqueueFiscalSale(eventId: number, userId?: number): Promise<FiscalTx> {
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    const have = await tx.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=?", [eventId]);
    if (have[0]) return mapTx(have[0]);
    const q = await tx.select<Array<{ payload: string }>>("SELECT payload FROM fiscal_queue WHERE event_id=? AND business_id=?", [eventId, biz.id]);
    if (!q[0]) throw new Error("This sale was not recorded for fiscalisation. Turn recording on first.");
    const cfg = await getFiscalConfig(tx, biz.id);
    await tx.execute("INSERT INTO fiscal_transactions(event_id,business_id,reference,provider) VALUES(?,?,?,?)", [eventId, biz.id, fiscalReference(eventId), cfg.provider]);
    await audit(tx, biz.id, eventId, "QUEUED", { reference: fiscalReference(eventId) }, userId);
    return mapTx((await tx.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=?", [eventId]))[0]);
  });
}

async function setStatus(tx: Conn, biz: number, eventId: number, status: FiscalTxStatus, error: string, event: string, userId?: number, retry = false) {
  const next = retry ? `datetime('now','localtime','+${retryDelayMinutes(Number((await tx.select<any[]>("SELECT attempts a FROM fiscal_transactions WHERE event_id=?", [eventId]))[0]?.a ?? 1))} minutes')` : "NULL";
  await tx.execute(`UPDATE fiscal_transactions SET status=?,last_error=?,next_attempt_at=${next},updated_at=${NOW} WHERE event_id=?`, [status, error, eventId]);
  await audit(tx, biz, eventId, event, { status, error }, userId);
}
async function recordAcceptance(tx: Conn, biz: number, eventId: number, o: Extract<ProviderOutcome, { kind: "accepted" }>, userId?: number) {
  await tx.execute("INSERT INTO fiscal_receipts(event_id,receipt_no,verification_code,verification_url,fiscal_timestamp,response) VALUES(?,?,?,?,?,?)", [eventId, o.receiptNo.trim(), o.verificationCode.trim(), o.verificationUrl.trim(), o.fiscalTimestamp.trim(), o.raw ?? ""]);
  await setStatus(tx, biz, eventId, "fiscalized", "", "FISCALISED", userId);
}
async function applyOutcome(biz: number, eventId: number, o: ProviderOutcome, userId?: number) {
  await withTransaction(async tx => {
    const cur = (await tx.select<any[]>("SELECT status FROM fiscal_transactions WHERE event_id=?", [eventId]))[0]?.status;
    if (cur === "fiscalized" || cur === "cancelled") return; // already final: a late duplicate answer changes nothing
    const st = nextStatus(o);
    if (st === "fiscalized" && o.kind === "accepted") await recordAcceptance(tx, biz, eventId, o, userId);
    else if (st === "rejected" && o.kind === "rejected") await setStatus(tx, biz, eventId, "rejected", o.reason, "REJECTED", userId);
    else if (st === "pending") await setStatus(tx, biz, eventId, "pending", "", "PENDING", userId, true);
    else await setStatus(tx, biz, eventId, "unknown", o.kind === "accepted" && !isCompleteAcceptance(o) ? "The provider's answer lacked required fiscal details." : "No usable answer from the provider.", "UNKNOWN", userId, true);
  });
}

/** Sends (or re-checks) one sale. Never creates a second fiscal receipt: pending/unknown sales ask the provider about the ORIGINAL reference first. */
export async function submitFiscalSale(eventId: number, provider: FiscalProvider, userId?: number): Promise<FiscalTx> {
  const biz = await getActiveBusiness(), d = await db();
  const t = (await d.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=? AND business_id=?", [eventId, biz.id]))[0];
  if (!t) throw new Error("This sale has no fiscal record. Queue it first.");
  const act = actionFor(t.status);
  if (act === "blocked") throw new Error(t.status === "rejected" ? "This sale was rejected. It needs an authorised correction, not a resend." : `This sale is already ${t.status}.`);
  const cfg = await getFiscalConfig(), codes = await getTaxMappings();
  const sale: FiscalSale = JSON.parse((await d.select<Array<{ payload: string }>>("SELECT payload FROM fiscal_queue WHERE event_id=?", [eventId]))[0].payload);
  const problems = [...validateForSubmission(cfg, sale, codes), ...(provider.validate?.({ reference: t.reference, sale, config: cfg, taxCodes: codes }) ?? [])];
  if (problems.length) { // stop before anything leaves the machine
    await withTransaction(tx => setStatus(tx, biz.id, eventId, t.status, problems.join(" "), "VALIDATION_FAILED", userId));
    throw new Error(problems.join(" "));
  }
  if (provider.id !== cfg.provider) throw new Error("The provider adapter does not match the saved provider.");
  // Record the attempt BEFORE the network call: if the program dies mid-call, the sale is already "pending" and will be queried, not blindly resent.
  await withTransaction(async tx => { await tx.execute(`UPDATE fiscal_transactions SET attempts=attempts+1,status='pending',updated_at=${NOW} WHERE event_id=?`, [eventId]); await audit(tx, biz.id, eventId, "ATTEMPT", { action: act }, userId); });
  let outcome: ProviderOutcome;
  try {
    if (act === "query_first") {
      const q = await provider.query(t.reference, sale.date);
      outcome = q.kind === "not_found" ? await provider.submit({ reference: t.reference, sale, config: cfg, taxCodes: codes }) : q;
    } else outcome = await provider.submit({ reference: t.reference, sale, config: cfg, taxCodes: codes });
  } catch (e) {
    await withTransaction(tx => setStatus(tx, biz.id, eventId, "unknown", e instanceof Error ? e.message : String(e), "UNKNOWN", userId, true));
    return mapTx((await d.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=?", [eventId]))[0]);
  }
  await applyOutcome(biz.id, eventId, outcome, userId);
  return mapTx((await d.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=?", [eventId]))[0]);
}

/** Works through everything that is due, one sale at a time and oldest first. A failure on one sale never stops the rest. */
export async function processFiscalQueue(provider: FiscalProvider, userId?: number): Promise<{ tried: number; fiscalized: number }> {
  const biz = await getActiveBusiness(), d = await db();
  const due = await d.select<Array<{ event_id: number }>>(`SELECT t.event_id FROM fiscal_transactions t JOIN stock_events e ON e.id=t.event_id AND e.voided=0 WHERE t.business_id=? AND t.status IN ('not_submitted','pending','unknown') AND (t.next_attempt_at IS NULL OR t.next_attempt_at<=${NOW}) ORDER BY t.event_id`, [biz.id]);
  let fiscalized = 0;
  for (const r of due) { try { if ((await submitFiscalSale(r.event_id, provider, userId)).status === "fiscalized") fiscalized++; } catch { /* recorded in the audit log */ } }
  return { tried: due.length, fiscalized };
}

export async function listFiscalTransactions(limit = 300): Promise<FiscalTx[]> {
  const biz = await getActiveBusiness();
  return (await (await db()).select<any[]>("SELECT * FROM fiscal_transactions WHERE business_id=? ORDER BY event_id DESC LIMIT ?", [biz.id, limit])).map(mapTx);
}
/** The stored fiscal receipt for a sale, or null. Only a "fiscalized" sale yields data, so the receipt printer cannot label anything else as fiscal. Reprints return the ORIGINAL details. */
export async function getFiscalReceipt(eventId: number): Promise<FiscalReceiptData | null> {
  const d = await db();
  const r = (await d.select<any[]>("SELECT t.status,r.receipt_no,r.verification_code,r.verification_url,r.fiscal_timestamp FROM fiscal_transactions t JOIN fiscal_receipts r ON r.event_id=t.event_id WHERE t.event_id=?", [eventId]))[0];
  const data = r ? { receiptNo: r.receipt_no, verificationCode: r.verification_code, verificationUrl: r.verification_url, fiscalTimestamp: r.fiscal_timestamp } : null;
  return mayLabelAsFiscal(r?.status, data) ? data : null;
}
export async function fiscalAuditLog(eventId?: number, limit = 200) {
  const biz = await getActiveBusiness();
  return (await db()).select<Array<{ id: number; event_id: number | null; event: string; detail: string; user_id: number | null; at: string }>>(`SELECT id,event_id,event,detail,user_id,at FROM fiscal_audit_logs WHERE business_id=?${eventId ? " AND event_id=?" : ""} ORDER BY id DESC LIMIT ?`, eventId ? [biz.id, eventId, limit] : [biz.id, limit]);
}

/** Owner-approved correction of a REJECTED sale: it gets a new provider reference (MSG-…-R1, R2…) and goes back to the queue. Providers refuse a reused number after a failure. The rejected attempt stays in the audit log. */
export async function authoriseResubmission(eventId: number, reason: string, userId: number) {
  if (!reason.trim()) throw new Error("Enter the reason for the correction.");
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const t = (await tx.select<any[]>("SELECT * FROM fiscal_transactions WHERE event_id=? AND business_id=?", [eventId, biz.id]))[0];
    if (!t) throw new Error("This sale has no fiscal record.");
    if (t.status !== "rejected") throw new Error("Only a rejected sale can be resubmitted.");
    const rev = Number(t.revision) + 1, ref = `${fiscalReference(eventId)}-R${rev}`;
    await tx.execute(`UPDATE fiscal_transactions SET status='not_submitted',revision=?,reference=?,last_error='',next_attempt_at=NULL,updated_at=${NOW} WHERE event_id=?`, [rev, ref, eventId]);
    await audit(tx, biz.id, eventId, "CORRECTION_AUTHORISED", { previousReference: t.reference, newReference: ref, previousError: t.last_error, reason: reason.trim() }, userId);
  });
}
/** Where a provider adapter keeps the ids it created on the provider's side (items, walk-in customer). */
export async function remoteIdStore(provider: string) {
  const biz = await getActiveBusiness(), d = await db();
  return {
    get: async (key: string) => (await d.select<Array<{ remote_id: string }>>("SELECT remote_id FROM fiscal_remote_ids WHERE business_id=? AND provider=? AND key=?", [biz.id, provider, key]))[0]?.remote_id ?? null,
    set: async (key: string, id: string) => { await d.execute("INSERT INTO fiscal_remote_ids(business_id,provider,key,remote_id) VALUES(?,?,?,?) ON CONFLICT(business_id,provider,key) DO UPDATE SET remote_id=excluded.remote_id", [biz.id, provider, key, id]); },
  };
}
