// Chooses the provider adapter for the saved provider. The only impure wiring: database (remote ids) and the Tauri command that performs HTTPS.
import { invoke } from "@tauri-apps/api/core";
import { createDigitaxProvider } from "./digitaxAdapter.ts";
import type { Transport } from "./digitaxAdapter.ts";
import { remoteIdStore } from "./fiscalService";
import { unavailableProvider } from "./fiscalProvider.ts";
import type { FiscalProvider } from "./fiscalProvider.ts";
import type { ProviderId } from "./fiscalCore.ts";

/** The Rust command `fiscal_http` (to be added with the Rust build) must: attach the stored API key, call only https://api.digitax.tech/tz/v1<path>, apply a 20 s timeout, and
 *  return {status, body}. A transport failure must come back as an ERROR (never as a status), so the sale becomes "outcome uncertain". Until that command exists, calls fail and nothing is sent. */
export const tauriTransport = (provider: "digitax"): Transport => async r => {
  try { return await invoke<{ status: number; body: unknown }>("fiscal_http", { provider, method: r.method, path: r.path, query: r.query ?? null, body: r.body ?? null }) as { status: number; body: any }; }
  catch (e) { throw new Error(`The fiscal connection is not available: ${e instanceof Error ? e.message : String(e)}`); }
};
export async function providerFor(id: ProviderId): Promise<FiscalProvider> {
  if (id === "digitax") return createDigitaxProvider(tauriTransport("digitax"), await remoteIdStore("digitax"));
  return unavailableProvider(id);
}
