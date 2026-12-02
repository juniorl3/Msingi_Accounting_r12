# Msingi Accounting v0.14.0: financial insights and purchasing

## New pages
**Management → Insights & alerts**
- **Alerts and exceptions**, most serious first: cash forecast going negative, customer invoices over 60 days late, overdue supplier bills, items at or below their warning level, budgets over or near their limit, expense accounts far above their own norm, income or gross-margin drops, and possible duplicate entries.
- **13-week cash forecast.** Open invoices come in and open bills go out on their due dates (overdue ones in week 1). The usual cash takings and cash spending carry on at their 90-day average. It is an estimate; the page says so and warns when there is under four weeks of history.
- **12-month trend** with month-on-month change, 3-month moving average, profit and gross margin.
- **Budgets.** Set a monthly amount for any income or expense account over a range of months; see budget against actual from the ledger.
- **Profit by customer.** Sales, stock cost, profit and margin per customer on credit invoices. Invoices not raised from a stock sale are shown as "cost not tracked" and left out of the margin. Returns are not netted off.
- **Supplier spend.** Billed, returned, paid, owed, overdue, average days to pay and share of spend per supplier.

**Stock & sales → Purchasing**
- **Purchase orders.** Order from a supplier, receive in several deliveries, see what is still due, cancel. Nothing is posted until goods arrive.
- **Goods received.** Receive against an order (or without one). Adds the stock and raises the supplier bill in one step. Optional freight/clearing cost is shared across the lines by value and added to stock cost and the bill (landed cost).
- **Supplier returns (debit notes).** Return stock from a supplier bill and credit the bill. Dr Accounts Payable; Cr Inventory at the stock's own cost; Cr Input VAT; any difference to Cost of Goods Sold. The credit is stored as a payment of the bill so supplier balances, ageing and reconciliation keep agreeing with the ledger. Undo it with Reverse on the Stock page.
- **Supplier statements** with opening balance, running balance, ageing and CSV export.

## Checks added to Financial reports
No purchase-order line received beyond its quantity; every debit note agrees with its posted credit.

## Data compatibility
New tables only (budgets, purchase_orders, purchase_order_lines, goods_receipts, goods_receipt_lines, supplier_returns, supplier_return_lines), created on first start. No existing table is changed. `receiveStock` was split so goods-received notes can run inside one transaction; its behaviour is unchanged.

## Verified here
- All 16 existing test files plus the new `insights.test.ts` and `purchasing.test.ts` pass (`npm test` runs the new ones).
- **New end-to-end test** (`npm run test:e2e`, Node 22+): runs the real database code against in-memory SQLite. It covers an order received in two deliveries with freight, over-receipt refused, a sale on credit, a debit note and its reversal, a cancelled order, a failed receipt leaving nothing behind, budgets, the insights report, and confirms after each step that the trial balance, balance sheet, receivables/payables reconciliation, stock valuation and purchasing checks all still agree.
- Type-check of the new and changed modules (non-UI) with no errors. UI files were checked only against stub typings, so type errors in them are not ruled out.

## Not verified
- The Tauri build, `npm run build` (tsc + vite), and the Windows installer. The screens (Insights.tsx, Purchasing.tsx) have never been rendered or clicked through in this environment.
- Real SQLite behaviour under the Tauri SQL plugin's connection pool (see the v0.13.9 note); the e2e test uses a single in-memory connection.

## Not built (still outstanding)
- Batches and expiry dates, multiple stock locations.
- Alerts are on the Insights page only; they are not yet on the Dashboard or in a sidebar badge.
- Debit notes need an open supplier bill from received stock. A bill that is already paid needs a refund recorded as a normal receipt.
- Customer-side credit notes and returns on credit sales remain as in v0.13.9.
- Forecast treats the usual cash takings as flat; it has no seasonality, and one-off cash movements such as capital put in will lift it.
