// The seam between Msingi and an external VFD provider. Pure types plus the honest "not available" adapter.
//
// Credentials never appear here: a real adapter must run its HTTPS calls in the Rust backend, which holds the API key / bearer token in protected
// storage. The React side only ever sees ProviderOutcome. A DigiTax or TotalVFD adapter must be written against the provider's CURRENT
// documentation and onboarding pack once the provider has confirmed production access; none is bundled, so nothing can be sent today.
import type { FiscalSubmission, ProviderId, ProviderOutcome } from "./fiscalCore.ts";

export interface FiscalProvider {
  readonly id: ProviderId;
  /** Sends the sale. MUST use submission.reference as the provider's idempotency/reference key. Throw on timeout or network failure (that is never a rejection). */
  submit(s: FiscalSubmission): Promise<ProviderOutcome>;
  /** Asks the provider what happened to a reference. Returns not_found only when the provider says it has never seen it. */
  query(reference: string, sinceDate?: string): Promise<ProviderOutcome>;
  /** Optional provider-specific checks run before anything is sent (for example an unmapped payment type). */
  validate?(s: FiscalSubmission): string[];
  testConnection(): Promise<{ ok: boolean; message: string }>;
}

export const NO_ADAPTER = "No provider adapter is installed in this release, so nothing can be sent to TRA. Sales stay recorded and waiting.";
/** The refusing adapter: used for providers that have no adapter yet. */
export function unavailableProvider(id: ProviderId): FiscalProvider {
  const fail = async (): Promise<never> => { throw new Error(NO_ADAPTER); };
  return { id, submit: fail, query: fail, testConnection: async () => ({ ok: false, message: NO_ADAPTER }) };
}
