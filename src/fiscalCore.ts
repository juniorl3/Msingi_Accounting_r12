// Provider-neutral rules for TRA VFD fiscalisation. Pure: no database, no network, no imports from the rest of the app.
// Nothing here knows about DigiTax, TotalVFD or any other provider; adapters (fiscalProvider.ts) translate to and from them.
import type { FiscalSale } from "./fiscalAdapter.ts";

export type FiscalTxStatus = "not_submitted" | "pending" | "fiscalized" | "rejected" | "unknown" | "cancelled";
export const FISCAL_STATUSES: FiscalTxStatus[] = ["not_submitted", "pending", "fiscalized", "rejected", "unknown", "cancelled"];
export const STATUS_LABEL: Record<FiscalTxStatus, string> = {
  not_submitted: "Not sent", pending: "Sent, awaiting confirmation", fiscalized: "Fiscalised", rejected: "Rejected", unknown: "Outcome uncertain", cancelled: "Cancelled",
};
export type Environment = "sandbox" | "production";
export type ProviderId = "none" | "digitax" | "totalvfd";
export const PROVIDER_LABEL: Record<ProviderId, string> = { none: "Not selected", digitax: "DigiTax Tanzania", totalvfd: "TotalVFD" };

/** Non-secret settings. Credentials (API key, bearer token) are NOT part of this and never enter SQLite or the React state. */
export type OfflinePolicy = "block" | "queue";
export type FiscalConfig = { provider: ProviderId; environment: Environment; businessName: string; tin: string; vrn: string; vfdSerial: string;
  /** What the till does when the internet is down. "queue" is honoured only if offlineApproved: the owner confirms the provider and TRA approved delayed fiscalisation. */
  offlinePolicy: OfflinePolicy; offlineApproved: boolean; maxPendingHours: number };
/** Msingi's VAT treatment of an item (items.vat_treatment) -> the provider's own tax code. Configurable; never hard-coded. */
export type TaxMapping = Record<string, string>;

/** What the provider receives. Built from a finished Msingi sale; `reference` is the stable idempotency key. */
export type FiscalSubmission = { reference: string; sale: FiscalSale; config: FiscalConfig; taxCodes: Record<string, string> };

/** What an adapter reports. "accepted" must carry everything the receipt needs; anything less is not accepted. */
export type ProviderOutcome =
  | { kind: "accepted"; receiptNo: string; verificationCode: string; verificationUrl: string; fiscalTimestamp: string; raw?: string }
  | { kind: "rejected"; reason: string; raw?: string }
  | { kind: "pending"; raw?: string }
  | { kind: "not_found" }; // query only: the provider has never seen this reference

/** Stable per-sale reference. Same sale -> same reference, always, so a retry can never create a second fiscal receipt. */
export const fiscalReference = (eventId: number) => `MSG-${String(eventId).padStart(8, "0")}`;

const TIN = /^\d{3}-?\d{3}-?\d{3}$/;
/** Everything that must be true before a sale may be sent. Returns plain-language problems; empty means OK. */
export function validateForSubmission(cfg: FiscalConfig, sale: FiscalSale, taxCodes: Record<string, string>): string[] {
  const p: string[] = [];
  if (cfg.provider === "none") p.push("Choose a VFD provider in Settings.");
  if (!cfg.businessName.trim()) p.push("Business name is missing.");
  if (!TIN.test(cfg.tin.trim())) p.push("TIN is missing or not in the form 123-456-789.");
  if (sale.vatRegistered && !cfg.vrn.trim()) p.push("The business charges VAT but no VRN is set.");
  if (!cfg.vfdSerial.trim()) p.push("The provider-assigned VFD serial is missing.");
  if (!sale.lines.length) p.push("The sale has no lines.");
  for (const t of new Set(sale.lines.map(l => l.vatTreatment))) if (!taxCodes[t]?.trim()) p.push(`No provider tax code is mapped for VAT treatment "${t}".`);
  const net = sale.lines.reduce((s, l) => s + l.netTzs, 0), vat = sale.lines.reduce((s, l) => s + l.vatTzs, 0), gross = sale.lines.reduce((s, l) => s + l.grossTzs, 0);
  if (gross !== sale.totals.gross || vat !== sale.totals.vat || net !== sale.totals.net) p.push("Line totals do not add up to the sale total.");
  if (sale.totals.net + sale.totals.vat !== sale.totals.gross) p.push("Net plus VAT does not equal the total.");
  return p;
}

/** A response only counts as "fiscalised" when every field the printed receipt needs came back. */
export function isCompleteAcceptance(o: ProviderOutcome): o is Extract<ProviderOutcome, { kind: "accepted" }> {
  return o.kind === "accepted" && !!o.receiptNo.trim() && !!o.verificationCode.trim() && /^https:\/\//i.test(o.verificationUrl) && !!o.fiscalTimestamp.trim();
}

/** The status a stored sale moves to after the provider answered (or failed to). A thrown error is never proof of failure. */
export function nextStatus(outcome: ProviderOutcome | { kind: "error" }): FiscalTxStatus {
  if (outcome.kind === "accepted") return isCompleteAcceptance(outcome) ? "fiscalized" : "unknown";
  if (outcome.kind === "rejected") return "rejected";
  if (outcome.kind === "pending") return "pending";
  return "unknown"; // timeout, network loss, bad response, not_found handled by the caller
}

/** May Msingi send this sale now? "pending"/"unknown" are NOT sent blindly: the caller must ask the provider about the reference first. */
export type Action = "submit" | "query_first" | "blocked";
export function actionFor(status: FiscalTxStatus): Action {
  if (status === "not_submitted") return "submit";
  if (status === "pending" || status === "unknown") return "query_first";
  return "blocked"; // fiscalized and cancelled are final; rejected needs an authorised correction, never an automatic resend
}

/** Back-off after failed attempts: 1, 2, 5, 15, 60 minutes, then hourly. */
export const retryDelayMinutes = (attempts: number) => [1, 2, 5, 15, 60][Math.min(Math.max(attempts, 1), 5) - 1];

/** The only place that decides whether a receipt may carry the words "TRA fiscal receipt". */
export type FiscalReceiptData = { receiptNo: string; verificationCode: string; verificationUrl: string; fiscalTimestamp: string };
export function mayLabelAsFiscal(status: FiscalTxStatus, r: FiscalReceiptData | null | undefined): r is FiscalReceiptData {
  return status === "fiscalized" && !!r && !!r.receiptNo && !!r.verificationUrl;
}

// ---------- hybrid (offline-first) rules ----------
/** Fiscalisation is "live" only for a real provider in production; in sandbox or with no provider the till never blocks a sale. */
export const fiscalIsLive = (c: FiscalConfig) => c.provider !== "none" && c.environment === "production";
/** May the cashier complete a sale right now? Delayed fiscalisation is never assumed to be allowed. */
export function sellDecision(c: FiscalConfig, online: boolean): { allowed: boolean; reason: string } {
  if (!fiscalIsLive(c) || online) return { allowed: true, reason: "" };
  if (c.offlinePolicy === "queue" && c.offlineApproved) return { allowed: true, reason: "Offline: this sale will be fiscalised when the connection returns." };
  return { allowed: false, reason: c.offlinePolicy === "queue" ? "No internet, and delayed fiscalisation has not been confirmed as approved for this business. Ask the owner (Settings, TRA fiscalisation)." : "No internet. This business is set to fiscalise every sale at the time of sale, so the sale was not recorded." };
}
export const hoursSince = (iso: string, now: Date): number => Math.max(0, (now.getTime() - new Date(iso.replace(" ", "T")).getTime()) / 3_600_000);
export const isOverdue = (createdAt: string, now: Date, maxHours: number) => hoursSince(createdAt, now) > maxHours;

// ---------- go-live checklist ----------
export type LiveInput = { cfg: FiscalConfig; taxCodes: Record<string, string>; keySaved: boolean; connectionOk: boolean; issuedSales: number; providerConfirmed: boolean; layoutChecked: boolean };
export type LiveItem = { ok: boolean; label: string };
/** Everything that must be true before the business may switch from Sandbox to Production. Each line says what is missing in plain words. */
export function liveChecklist(i: LiveInput): LiveItem[] {
  const c = i.cfg, codes = ["standard", "zero", "exempt", "none"].filter(k => !i.taxCodes[k]?.trim());
  return [
    { ok: c.provider !== "none", label: "A VFD provider is chosen" },
    { ok: !!c.businessName.trim() && TIN.test(c.tin.trim()) && !!c.vfdSerial.trim(), label: "Business name, TIN and VFD serial are filled in" },
    { ok: codes.length === 0 && !!i.taxCodes["pay:Bank"]?.trim(), label: codes.length ? `Provider codes missing for: ${codes.join(", ")}` : (i.taxCodes["pay:Bank"]?.trim() ? "Tax and payment codes are set" : "The Bank payment type is not set") },
    { ok: i.keySaved, label: "The API key is saved" },
    { ok: i.connectionOk, label: "Test connection succeeded (press Test connection)" },
    { ok: i.issuedSales > 0, label: "At least one test sale was fiscalised by the provider" },
    { ok: i.providerConfirmed, label: "The provider confirmed in writing that this business is live with TRA" },
    { ok: i.layoutChecked, label: "The printed receipt was checked against the provider's required fields" },
  ];
}
export const liveReady = (i: LiveInput) => liveChecklist(i).every(x => x.ok);
