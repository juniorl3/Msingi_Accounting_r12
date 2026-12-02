# Milestone v0.14.2 — Accounting controls

Built on v0.14.1. Adds the four improvement items from the accounting review. No existing table or posting rule is changed; two new tables are added.

## What was inspected (v0.14.1)
Chart of accounts, manual and automatic journals, general ledger, trial balance, income statement, balance sheet, cash position, audit trail, reversals (linked reversing entries), and the integrity checks (journal balance, AR/AP control accounts, document-vs-journal, stock valuation, VAT). These already worked and are unchanged.

## New in v0.14.2
**General Ledger > Compare, reconcile & checks** (new page, needs the "reports" permission)
1. **Compare periods** — income statement for a date range beside the previous period (same number of days just before) or the same dates last year, with change and %. Balance sheet compared at the two end dates. Profit not yet closed is shown as its own equity line so both columns add up. CSV export.
2. **Account activity** — all movements on one account with running balance, opening/closing, a month-by-month summary (empty months shown) and a breakdown by source (invoices, bills, payments, stock, payroll, manual...). CSV export.
3. **Account reconciliation** — for any asset or liability account (bank, cash, mobile money, payables...). Enter statement date and balance, tick the ledger lines on the statement, finish only when the difference is exactly zero. Earlier reconciliations carry forward; the last one can be undone with a reason; every save/undo is written to the audit trail. A tip suggests one or two entries that explain a difference.
4. **Ledger posting checks** — new checks, also included in the Financial reports integrity list: journals pointing at records that no longer exist; journals with an unrecognised source; payroll runs and salary advances whose journal is missing or reversed; salary-advance balance vs advances issued; valued stock movements with no journal; impossible journal dates.

**Validation changes (behaviour change — please read)**
- Journal and reversal dates must be real calendar dates (2026-02-31 is now refused; before, only the format was checked).
- A **manual** journal may no longer post to 1100 Accounts Receivable, 2000 Accounts Payable or 1200 Inventory. Use invoices, bills, payments or stock movements. Program-generated postings are unaffected. If you have a need to correct these accounts by hand, tell us before relying on this rule.

## New data
`account_reconciliations`, `reconciliation_items` (created automatically at start-up; nothing else changes).

## Tested
- `tests/accounting.test.ts` (pure logic; part of `npm test`, which passed in full).
- `npm run test:e2e` extended: date and control-account refusals, comparatives tie to the income statement and balance, activity closing = trial-balance balance, reconciliation (mismatch refused, partial clearing across two statements, back-dated statement refused, undo, audit rows), posting checks clean on healthy data and failing on injected orphan/unknown-source journals and on a removed stock link.
- Type-check of new and changed files with stubbed typings: no errors in them.

## NOT done / not verified
- The new screens have **not been rendered or clicked through**; layout is untested.
- Not compiled into a Windows or Mac installer; Tauri/SQLite pool behaviour is unverified (tests use in-memory SQLite).
- Still outstanding: accounting period lock / year-end close, a cash-flow statement, journal numbering that is safe under simultaneous writers (still MAX(id)+1), reconciliation of reversed-entry pairs is by line (both lines must be ticked).
- Source-level implementation, not production sign-off. Test on a copy of your data first.
