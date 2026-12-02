// Hybrid (offline-first) fiscalisation for the till: record the sale locally first, fiscalise as soon as the provider can be reached, and keep
// retrying in the background. The sale never depends on the network unless the owner's offline policy says so (fiscalCore.sellDecision).
import { db } from "./db";
import { enqueueFiscalSale, getFiscalConfig, getFiscalReceipt, processFiscalQueue, submitFiscalSale } from "./fiscalService";
import { fiscalIsLive, isOverdue, sellDecision } from "./fiscalCore.ts";
import type { FiscalProvider } from "./fiscalProvider.ts";
import { providerFor } from "./fiscalRegistry";
import type { Receipt } from "./receipt.ts";
import { getActiveBusiness } from "./business";

const isOnline = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false);
/** Call BEFORE recording a sale. */
export async function fiscalPreflight(online: boolean = isOnline()) { return sellDecision(await getFiscalConfig(), online); }

/** Call right AFTER a sale was recorded. Queues it, and tries to fiscalise at once when online, waiting at most `waitMs` so the cashier is never held up. Never throws. */
export async function fiscaliseAfterSale(eventId: number, userId: number, provider?: FiscalProvider, waitMs = 8000): Promise<void> {
  try {
    const cfg = await getFiscalConfig();
    if (cfg.provider === "none") return;
    await enqueueFiscalSale(eventId, userId);
    if (!isOnline()) return;
    const attempt = submitFiscalSale(eventId, provider ?? await providerFor(cfg.provider), userId).then(() => undefined, () => undefined); // failures are stored as status + audit
    await Promise.race([attempt, new Promise<void>(r => setTimeout(r, waitMs))]);
  } catch { /* the sale itself is already saved; the queue will pick it up */ }
}

/** Adds the right fiscal wording to a receipt at print time, from what is stored now (so a reprint shows the ORIGINAL fiscal details, and a slip that was pending shows its fiscal details once they exist). */
export async function withFiscal(r: Receipt): Promise<Receipt> {
  if (r.eventId === undefined) return r;
  try {
    const { tra: _t, traPending: _p, ...rest } = r;
    const data = await getFiscalReceipt(r.eventId);
    if (data) return { ...rest, tra: data };
    const cfg = await getFiscalConfig();
    return fiscalIsLive(cfg) ? { ...rest, traPending: true } : rest;
  } catch { return r; }
}

export type FiscalHealth = { open: number; overdue: number; oldestHours: number; rejected: number };
/** Sales waiting for fiscalisation (reversed sales excluded), how many have waited longer than the owner's limit, and rejections needing a correction. */
export async function fiscalHealth(now = new Date()): Promise<FiscalHealth> {
  const biz = await getActiveBusiness(), cfg = await getFiscalConfig(), d = await db();
  const rows = await d.select<Array<{ status: string; created_at: string }>>("SELECT t.status,t.created_at FROM fiscal_transactions t JOIN stock_events e ON e.id=t.event_id AND e.voided=0 WHERE t.business_id=? AND t.status IN ('not_submitted','pending','unknown','rejected')", [biz.id]);
  const open = rows.filter(r => r.status !== "rejected");
  const ages = open.map(r => (now.getTime() - new Date(r.created_at.replace(" ", "T")).getTime()) / 3_600_000);
  return { open: open.length, overdue: open.filter(r => isOverdue(r.created_at, now, cfg.maxPendingHours)).length, oldestHours: ages.length ? Math.max(...ages) : 0, rejected: rows.length - open.length };
}

/** Background retries. Skips while offline and never overlaps itself. Returns a stop function. */
export function startFiscalRunner(userId: number, onTick: (r: { tried: number; fiscalized: number }) => void = () => undefined, everyMs = 60_000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy || !isOnline()) return;
    busy = true;
    try { const cfg = await getFiscalConfig(); if (cfg.provider !== "none") onTick(await processFiscalQueue(await providerFor(cfg.provider), userId)); } catch { /* retried next tick */ }
    busy = false;
  };
  const id = setInterval(() => void tick(), everyMs);
  const online = () => void tick();
  if (typeof window !== "undefined") window.addEventListener("online", online);
  return () => { clearInterval(id); if (typeof window !== "undefined") window.removeEventListener("online", online); };
}
