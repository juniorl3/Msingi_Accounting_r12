# Milestone v0.14.3 — Period lock, year-end close, cash-flow statement, safe journal numbering

Built on v0.14.2. Closes the three items that v0.14.2 listed as outstanding. Two new tables (`period_lock`, `fiscal_closes`); no existing data is changed.

## New
**Period lock** (General Ledger > Compare, reconcile & checks > Year-end & period lock; owner only)
- Nothing can be posted on or before the lock date. This is enforced in the single function every posting passes through (`insertJournal`), so manual journals, transactions, invoices, bills, payments, stock, payroll and reversals are all covered. A refused posting is rolled back whole (tested: no transaction or journal left behind).
- Reversals of entries in a locked period are allowed only with a reversal date after the lock.
- The lock cannot be set in the future, needs a reason, and every change is in the audit trail.

**Year-end close**
- Closes everything not yet closed up to a chosen date: one balanced journal dated that day zeroes each income and expense account and carries the profit or loss to 3100 Retained Earnings, then locks the period. A preview shows exactly what will move.
- Profit-and-loss reports (income statement, comparatives, management analytics, budgets, insights trends and exceptions, cash flow) leave closing entries and their reversals out, so a closed year still shows its income and expenses. The trial balance and balance sheet include them (post-closing).
- **Reopen last close** reverses the closing journal, moves the lock back to the previous close (or off), and is audited. The closing entry cannot be reversed from the Journal entries page.
- Closes must go forward in date order; the lock cannot be moved back past a standing close.

**Cash-flow statement** (indirect method)
- Profit, adjusted for changes in receivables, stock, advances, payables, VAT and other balance-sheet accounts, plus financing (owner capital). Cash = 1000, 1010, 1020.
- Always shows whether it ties to the actual change in cash. It is never forced to agree. Tested to tie for year, month and single-day ranges.
- Accounts 1500-1999 would be shown as investing and 2500-2999 as financing; the default chart has neither, so today there is no investing section.

**Journal numbering**
- The number is now taken from the row id the database assigns, not from `MAX(id)+1`, so two writers cannot be given the same number. Numbers are unchanged in form (JE-000123). A new posting check reports any journal left with a temporary number.

**New posting checks:** year-end closes intact and covered by the lock; no temporary journal numbers.

## Tested
- `tests/accounting.test.ts` (cash-flow arithmetic, closing-entry lines, loss, nothing-to-close) in `npm test` — passes.
- `npm run test:e2e`: 15 simultaneous postings get 15 distinct consecutive numbers; cash flow ties for four ranges and matches cash position and profit; lock refusals (blank reason, future date, impossible date, back-dated post, transaction rollback, back-dated reversal); close: preview = profit to date, income/expense zero after close, balance sheet balanced before and after, closed year's income statement and management analytics unchanged, retained earnings equals profit, second close only takes the new period, reopen restores trial balance and reports, lock falls back to the earlier close; audit rows; all existing integrity, reconciliation and posting checks stay clean.
- Type-check of new and changed files with stubbed typings.

## NOT done / not verified
- The new screens have **not been rendered or clicked through**. v0.14.2's first build failed on a type error the stub check missed, so expect the real build to surface similar small issues.
- Not built into an installer. Concurrent-write safety is by construction (id from the database) and tested only on in-memory SQLite, where writes are serialised; it has not been exercised against the real Tauri connection pool.
- A year-end close takes everything open up to the date, not a named financial year; there is no fiscal-year calendar setting. Retained earnings is the fixed account 3100.
- Back up and test on a copy of your data before closing a real year. Closing is reversible with Reopen, but a locked period will refuse late entries by design.
- Source-level implementation, not production sign-off. Tax/VAT filings are not covered.
