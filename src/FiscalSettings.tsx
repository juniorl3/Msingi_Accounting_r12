import { useEffect, useState } from "react";
import { EMPTY_CONFIG, authoriseResubmission, submitFiscalSale, fiscalAuditLog, getFiscalConfig, getTaxMappings, listFiscalTransactions, saveFiscalConfig } from "./fiscalService";
import type { FiscalTx } from "./fiscalService";
import { PROVIDER_LABEL, STATUS_LABEL, liveChecklist } from "./fiscalCore";
import type { FiscalConfig, ProviderId, TaxMapping } from "./fiscalCore";
import { providerFor } from "./fiscalRegistry";
import { msg } from "./ui";
import SecretInput from "./SecretInput";
import { clearKey, keyIsSaved, saveKey } from "./fiscalKey";
import type { AppUser } from "./permissions";

const TREATMENTS: Array<[string, string]> = [["standard", "Standard-rated"], ["zero", "Zero-rated"], ["exempt", "Exempt"], ["none", "No VAT / not applicable"], ["pay:Bank", "Payment type for Bank"]];

/** Provider configuration, tax-code mapping and submission history. Owner only (the page is already restricted). No credential is entered or shown here:
 *  API keys belong to the Rust backend's protected storage once a provider adapter is installed. */
export default function FiscalSettings({ user, version, onNotice }: { user: AppUser; version: number; onNotice: (m: string) => void }) {
  const [cfg, setCfg] = useState<FiscalConfig>(EMPTY_CONFIG), [map, setMap] = useState<TaxMapping>({}), [txs, setTxs] = useState<FiscalTx[]>([]), [fix, setFix] = useState<{ id: number; reason: string } | null>(null), [savedEnv, setSavedEnv] = useState<FiscalConfig["environment"]>("sandbox"), [connOk, setConnOk] = useState(false), [provOk, setProvOk] = useState(false), [layoutOk, setLayoutOk] = useState(false), [keyText, setKeyText] = useState(""), [hasKey, setHasKey] = useState(false), [log, setLog] = useState<string[]>([]), [status, setStatus] = useState("Not connected");
  const load = async () => { try { { const c = await getFiscalConfig(); setCfg(c); setSavedEnv(c.environment); } setMap(await getTaxMappings()); setTxs(await listFiscalTransactions(100)); setHasKey(await keyIsSaved((await getFiscalConfig()).provider)); setLog((await fiscalAuditLog(undefined, 20)).map(a => `${a.at}  ${a.event}${a.event_id ? ` #${a.event_id}` : ""}`)); } catch (e) { onNotice(msg(e)); } };
  useEffect(() => { void load(); }, [version]);
  const set = <K extends keyof FiscalConfig>(k: K, v: FiscalConfig[K]) => setCfg({ ...cfg, [k]: v });
  const live = liveChecklist({ cfg, taxCodes: map, keySaved: hasKey, connectionOk: connOk, issuedSales: txs.filter(t => t.status === "fiscalized").length, providerConfirmed: provOk, layoutChecked: layoutOk });
  const goingLive = cfg.environment === "production" && savedEnv !== "production";
  async function fiscaliseNow(id: number) { try { const r = await submitFiscalSale(id, await providerFor(cfg.provider), user.id); onNotice(r.status === "fiscalized" ? "Fiscalised." : `Status: ${STATUS_LABEL[r.status]}${r.lastError ? ` (${r.lastError})` : ""}`); } catch (e) { onNotice(msg(e)); } await load(); }
  async function save() { if (goingLive && !live.every(x => x.ok)) { onNotice("Not ready for Production yet: " + live.filter(x => !x.ok).map(x => x.label).join("; ")); return; } try { await saveFiscalConfig(cfg, map, user.id); onNotice("Fiscalisation settings saved."); await load(); } catch (e) { onNotice(msg(e)); } }
  async function saveApiKey() { try { await saveKey(cfg.provider, keyText); setKeyText(""); setHasKey(true); onNotice("API key saved in this computer's protected storage."); } catch (e) { onNotice(msg(e)); } }
  async function removeApiKey() { try { await clearKey(cfg.provider); setHasKey(false); onNotice("API key removed."); } catch (e) { onNotice(msg(e)); } }
  async function test() { const r = await (await providerFor(cfg.provider)).testConnection(); setStatus(r.ok ? "Connected" : r.message); setConnOk(r.ok); }
  const last = txs.find(t => t.status === "fiscalized");
  return <section className="panel" style={{ marginTop: 17 }}>
    <div className="panel-head"><div><h3>TRA fiscalisation: provider settings</h3><p>Msingi stays your accounting record. An approved VFD provider does the TRA fiscalisation. Do not use this for real sales until the provider has confirmed production access and approved how you handle offline sales.</p></div></div>
    <div className="form-grid" style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))" }}>
      <label>Provider<select value={cfg.provider} onChange={e => set("provider", e.target.value as ProviderId)}>{(Object.keys(PROVIDER_LABEL) as ProviderId[]).map(p => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}</select></label>
      <label>Environment<select value={cfg.environment} onChange={e => set("environment", e.target.value as FiscalConfig["environment"])}><option value="sandbox">Sandbox (testing)</option><option value="production">Production</option></select></label>
      <label>Registered business name<input value={cfg.businessName} onChange={e => set("businessName", e.target.value)} /></label>
      <label>TIN<input value={cfg.tin} placeholder="123-456-789" onChange={e => set("tin", e.target.value)} /></label>
      <label>VRN (if VAT-registered)<input value={cfg.vrn} onChange={e => set("vrn", e.target.value)} /></label>
      <label>VFD serial (from provider)<input value={cfg.vfdSerial} onChange={e => set("vfdSerial", e.target.value)} /></label>
    </div>
    {cfg.provider !== "none" && <>
      <h4 style={{ margin: "16px 0 6px" }}>API key ({PROVIDER_LABEL[cfg.provider]})</h4>
      <p style={{ fontSize: 12, color: "#59697a", margin: "0 0 6px" }}>Status: <b>{hasKey ? "Key saved" : "No key saved"}</b>. Save the provider and press Save configuration first. The key goes straight into this computer's protected storage (Keychain or Credential Manager). It is never stored in the Msingi database or backups and cannot be shown again. To change it, paste the new key; to stop using it, press Remove.</p>
      <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}><div style={{ flex: "1 1 280px" }}><SecretInput label="Paste the API key" value={keyText} onChange={setKeyText} onEnter={saveApiKey} keypad={false} /></div>
        <button className="primary" disabled={!keyText.trim()} onClick={saveApiKey}>Save key</button>{hasKey && <button className="secondary" onClick={removeApiKey}>Remove key</button>}</div></>}
    <h4 style={{ margin: "16px 0 6px" }}>When the internet is down (hybrid mode)</h4>
    <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))" }}>
      <label>Offline sales<select value={cfg.offlinePolicy} onChange={e => set("offlinePolicy", e.target.value as FiscalConfig["offlinePolicy"])}><option value="block">Do not sell until online</option><option value="queue">Sell now, fiscalise when online</option></select></label>
      <label>Longest wait before a warning (hours)<input type="number" min={1} max={720} value={cfg.maxPendingHours} onChange={e => set("maxPendingHours", Math.round(Number(e.target.value)))} /></label>
    </div>
    <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0", fontSize: 13 }}><input type="checkbox" checked={cfg.offlineApproved} onChange={e => set("offlineApproved", e.target.checked)} disabled={cfg.offlinePolicy !== "queue"} />I confirm my VFD provider and TRA have approved delayed fiscalisation for this business. Without this, offline selling stays blocked.</label>
    <p style={{ fontSize: 12, color: "#59697a" }}>These rules apply to Production only. In Sandbox the till never blocks a sale. Sales are always saved on this computer first; a sale without fiscal details prints as "not a TRA fiscal receipt".</p>
    <h4 style={{ margin: "16px 0 6px" }}>Provider codes</h4>
    <p style={{ fontSize: 12, color: "#59697a", margin: 0 }}>DigiTax tax types: STANDARD, ZERO_RATED, SPECIAL_RATE, SPECIAL_RELIEF, EXEMPTED. Payment types: CASH, CCARD, EMONEY, CHEQUE, INVOICE. Cash, Mobile money and Card are mapped for you; DigiTax lists no bank-transfer type, so confirm with them what to enter for Bank.</p>
    <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))" }}>
      {TREATMENTS.map(([k, l]) => <label key={k}>{l}<input value={map[k] ?? ""} onChange={e => setMap({ ...map, [k]: e.target.value })} /></label>)}
    </div>
    <p style={{ fontSize: 12, color: "#59697a" }}>No VAT rate is built in. Enter the provider's code for each treatment and confirm it against current TRA rules.</p>
    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <button className="primary" onClick={save}>Save configuration</button><button className="secondary" onClick={test}>Test connection</button>
      <span style={{ fontSize: 13 }}>Status: <b>{status}</b> · Last fiscalised sale: {last ? `#${last.eventId} (${last.updatedAt})` : "none"}</span></div>
    {cfg.environment === "production" && savedEnv !== "production" && <div style={{ margin: "14px 0", padding: 12, border: "1px solid #d9a441", borderRadius: 8 }}>
      <b>Go-live checklist</b>
      <ul style={{ margin: "8px 0", paddingLeft: 18, fontSize: 13 }}>{live.map(x => <li key={x.label} style={{ color: x.ok ? "#168a78" : "#b4533f" }}>{x.ok ? "✓" : "✗"} {x.label}</li>)}</ul>
      <label style={{ display: "flex", gap: 8, fontSize: 13 }}><input type="checkbox" checked={provOk} onChange={e => setProvOk(e.target.checked)} />The provider confirmed in writing that this business is live with TRA.</label>
      <label style={{ display: "flex", gap: 8, fontSize: 13 }}><input type="checkbox" checked={layoutOk} onChange={e => setLayoutOk(e.target.checked)} />I checked the printed receipt against the provider's required fields.</label>
      <p style={{ fontSize: 12, color: "#59697a", margin: "6px 0 0" }}>Save configuration will switch to Production only when every line is ticked.</p></div>}
    <h4 style={{ margin: "16px 0 6px" }}>Submission history</h4>
    <div className="table-wrap"><table><thead><tr><th>REFERENCE</th><th>STATUS</th><th className="right">ATTEMPTS</th><th>LAST ERROR</th><th>NEXT TRY</th><th></th></tr></thead><tbody>
      {txs.map(t => <tr key={t.eventId}><td>{t.reference}</td><td>{STATUS_LABEL[t.status]}</td><td className="right">{t.attempts}</td><td style={{ fontSize: 12 }}>{t.lastError || "—"}</td><td>{t.nextAttemptAt ?? "—"}</td><td>{(t.status === "not_submitted" || t.status === "pending" || t.status === "unknown") && <button className="secondary" onClick={() => fiscaliseNow(t.eventId)}>Fiscalise now</button>}{t.status === "rejected" && (fix?.id === t.eventId ? <span style={{ display: "flex", gap: 6 }}><input placeholder="Reason for correction" value={fix.reason} onChange={e => setFix({ id: t.eventId, reason: e.target.value })} /><button className="primary" onClick={async () => { try { await authoriseResubmission(t.eventId, fix.reason, user.id); setFix(null); await load(); } catch (e) { onNotice(msg(e)); } }}>Resubmit</button></span> : <button className="secondary" onClick={() => setFix({ id: t.eventId, reason: "" })}>Authorise correction</button>)}</td></tr>)}
      {!txs.length && <tr><td colSpan={6} className="empty">No sales have been queued for fiscalisation.</td></tr>}</tbody></table></div>
    {log.length > 0 && <details style={{ marginTop: 8 }}><summary>Recent fiscal audit events</summary><pre style={{ fontSize: 11 }}>{log.join("\n")}</pre></details>}
  </section>;
}
