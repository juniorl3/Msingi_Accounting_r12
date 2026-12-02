# TRA VFD provider integration: foundation (provider-neutral)

**Not connected to TRA yet.** No provider adapter is bundled, so nothing is sent and no receipt can be labelled fiscal.

## Added
- `fiscalCore.ts` (pure rules): statuses, stable reference `MSG-<sale id>`, pre-submission validation (provider, TIN, VRN, VFD serial, tax mapping, totals), `pending`/`unknown` are queried before any resend, rejected sales are never auto-resent, an "accepted" answer must carry receipt no., code, https URL and timestamp.
- `fiscalService.ts` + tables `fiscal_providers`, `fiscal_tax_mappings`, `fiscal_transactions`, `fiscal_receipts`, `fiscal_audit_logs`. Fiscal receipts and the audit log are append-only (SQL triggers); fiscalised/cancelled sales cannot change status. The attempt is saved before the network call. The submission queue is folded into `fiscal_transactions` (attempts, next_attempt_at) instead of a separate table.
- `fiscalProvider.ts`: adapter interface; the only bundled adapter refuses.
- Receipt: `tra` data prints "TRA FISCAL RECEIPT", verification URL and a native ESC/POS QR; `traPending` prints a "not a fiscal receipt" warning.
- Settings page (provider, environment, TIN/VRN/serial, tax-code mapping, history, audit). Tax rates are not hard-coded.
- Tests: `tests/fiscalCore.test.ts`, `tests/e2e/fiscal.test.ts` (timeout then query with no duplicate, rejection, incomplete response, immutability).

## Still to do (needs the provider, credentials and a Rust build)
1. Provider adapter in Rust (HTTPS and credentials in protected storage), written against the provider's current documentation after onboarding. DigiTax's docs could not be fetched here.
2. Hook `processFiscalQueue` to a timer and to sale completion; reprint UI using `getFiscalReceipt`; Z-report and credit-note flows per provider.
3. Provider approval and TRA-approved offline procedure before any production use.

## Hybrid fiscalisation (r6)
- Sales are always saved locally first. After each sale the till queues it and, when online, tries to fiscalise within 8 s without holding up the cashier (`fiscalHybrid.ts`).
- Owner-set offline policy (Production only; Sandbox never blocks): **block** (no sale while offline) or **queue** (sell now, fiscalise later). Queue works only after the owner confirms the provider and TRA approved delayed fiscalisation.
- Background runner retries every 60 s and on reconnect, oldest first, always via the original reference (no duplicates). Choosing a provider switches fiscal recording on.
- Warnings: sales waiting longer than the owner's limit, and rejected sales. Reversed sales are not counted.
- Receipts and reprints resolve their wording at print time: stored fiscal details if fiscalised, a "not a TRA fiscal receipt" warning if live but not yet fiscalised, otherwise unchanged.
- Still no provider adapter, so nothing is sent until one is installed.

## DigiTax Tanzania adapter (r8)
Source: https://tz.docs.digitax.tech (API reference + openapi.yaml, read 2026-12-02). Base `https://api.digitax.tech/tz/v1`, header `X-API-Key`.
- `src/digitaxAdapter.ts` (pure, tested against a fake DigiTax): creates a walk-in customer and one DigiTax item per Msingi item + tax type (ids remembered in `fiscal_remote_ids`), then `POST /invoices` with `trader_invoice_number` = Msingi's reference, `INCLUSIVE` amounts, and payment types.
- Statuses: ISSUED -> fiscalised (needs receipt no., verification code, https URL, issued_at); PENDING/SUBMITTED -> waiting; FAILED -> rejected. HTTP 400/412 -> rejected. 401/403/404/429/5xx and network errors -> outcome uncertain, retried (never a rejection).
- 409 (duplicate number) = DigiTax already has it: the adapter finds the original by listing invoices from the sale date and reports ITS state. No second invoice.
- A FAILED invoice needs a new number (DigiTax rule): owner clicks "Authorise correction", reason required; the sale gets reference `MSG-…-R1`, the old attempt stays in the audit log.
- Tax codes are DigiTax tax types (STANDARD, ZERO_RATED, SPECIAL_RATE, SPECIAL_RELIEF, EXEMPTED) entered in Settings. Payment: Cash->CASH, Mobile money->EMONEY, Card->CCARD, credit->INVOICE. **Bank has no DigiTax type**: enter one in Settings (key `pay:Bank`) after confirming with DigiTax, or bank sales will not be sent.
- Discounts: DigiTax receives the charged unit amount (the docs do not say whether `fixed_discount` is per unit or per line), with the discount named in the description. Z reports are automatic on DigiTax's side.

### ASSUMPTIONS to confirm in the DigiTax sandbox
walk-in (`NO_IDENTIFICATION`) customer accepted for retail; `pagination.next` is passed back as `after`; a one-shilling rounding difference between Msingi and DigiTax totals; items may be created with the first-seen unit price. Credit notes/refunds are not in the public docs: ask DigiTax.

## API key storage and the Rust connection (r9)
- `src-tauri/src/fiscal.rs`: commands `fiscal_key_status`, `fiscal_key_save`, `fiscal_key_clear`, `fiscal_http`. The key is kept in the OS protected store (macOS Keychain / Windows Credential Manager via `keyring`); the web view can save, clear and ask "saved?", never read it. `fiscal_http` sends only to `https://api.digitax.tech/tz/v1`, GET/POST only, 20 s timeout, no redirects, key marked sensitive and scrubbed from error text. Network failure = error (sale stays "outcome uncertain"); HTTP statuses are returned as statuses.
- `src-tauri/src/fiscal_rules.rs`: host/path/method/key-format rules with unit tests (`cargo test --lib`, also run by the GitHub workflow).
- Settings: "API key" box (hidden input, "Key saved" status, Save / Remove).
- **Cargo.toml gained `reqwest` (rustls) and `keyring`; Cargo.lock is NOT refreshed** (no internet where this was written). Both build scripts run `cargo metadata` first, which updates it. Keep the refreshed Cargo.lock with the source afterwards.
- **The Rust command code has not been compiled.** The rule logic was tested with rustc; the command code was only type-checked against stand-ins for the three crates. Expect to run the first real build and send back any compiler message.
- Removed: the old "TRA fiscal queue" page (manual matching list) and the "enter receipt number from your EFD/VFD" box on the till. The page is now "TRA fiscalisation" (settings, key, submission history). The `fiscal_queue` table stays: it holds each sale's snapshot that is sent to the provider.


## Go-live gate and "Fiscalise now" (r10)
- Switching from Sandbox to Production is blocked until a checklist is fully ticked: provider chosen; business name, TIN and VFD serial filled; all tax codes and the Bank payment type set; API key saved; Test connection succeeded; at least one sale fiscalised by the provider; the owner confirms the provider confirmed in writing that the business is live with TRA; the owner confirms the printed receipt was checked against the provider's required fields. (`fiscalCore.liveChecklist`, tested.)
- Each sale that is waiting (not sent, pending, uncertain) has a **Fiscalise now** button in the submission history. It uses the same safe path as the background runner (query the original reference first, never a second receipt).
- This gate cannot make the business live. Going live still needs the Rust build, sandbox tests and the provider's/TRA's approval.

## Printer note, test-page QR, Stock tiles (r11)
- Quick sale printer note rewritten: a receipt is labelled "TRA fiscal receipt" only after the provider fiscalised the sale; in system-dialog mode it also says the QR prints only with direct printing.
- "Print test page" now ends with a sample QR (opens a harmless example page) to check the printer draws and a phone scans it.
- Stock summary tiles: the base layout styles were missing (label, value and note ran together). Added `.stats` / `.stat` styles; label, value and note now sit on separate lines, tiles side by side.

## r12 - Reports, charts and the Accountant role
- Insights and alerts: column charts and pie/donut charts replace the inline bar cells (`Charts.tsx`, `chartMath.ts`).
- Every report table gets a toolbar: filter box, row count, Export CSV, Export Excel, Print (`ReportTools.tsx`, `tableExport.ts`). Items also has a stock filter.
- New role Accountant: opens every report, cannot open Settings or Users, and is view-only (enforced in `db.ts`). Stored as role `manager` plus marker `@accountant`, so no table rebuild is needed.
- Pending: date/category filters per report, charts on Dashboard and financial statements, full-app browser test, `tsc` type-check, Rust compile with real crates.
