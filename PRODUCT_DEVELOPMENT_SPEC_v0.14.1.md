# MSINGI ACCOUNTING — SINGLE TILL
## Product Development & Enhancement Specification | v0.14.1

**Product:** Msingi Accounting ST  
**Previous baseline:** v0.14.0  
**Developer / Product Owner:** GTN Global Network  
**Category:** Offline-first accounting, POS and business management software  
**Primary market:** Tanzania; future East African expansion

> Status convention: “Implemented in source” means code is present. “Verified by tests” refers only to the tests actually run and named in this document. Neither status alone means production-ready.

## 1. Product vision and identity
Msingi Accounting Single Till is an independent accounting, POS and business-management application for SMEs. Positioning: **The intelligent, offline-first accounting and business management solution for African SMEs.**

Single Till is designed for one active till operation and has its own version history, database, installer and product identity. Multi-Till/LAN cashier synchronisation and Msingi School are outside this specification.

Product foundation:
- Double-entry accounting and financial reporting.
- Single-till POS, cashier controls and receipts.
- Inventory, purchasing and supplier management.
- Customers, invoices, bills, payments and ageing.
- Payroll and Tanzania tax configuration.
- Offline operation with optional future integrations.
- Business intelligence based on verified accounting records.

## 2. Release position — v0.14.1
v0.14.1 is a maintenance and verification-enablement release on top of v0.14.0. It does not represent completion of the future roadmap.

### 2.1 v0.14.0 functionality carried forward
**Management → Insights & alerts**
- Alerts and exceptions ranked by severity.
- 13-week cash forecast.
- 12-month financial trend, month-on-month change and 3-month moving average.
- Monthly budgets compared with actual ledger activity.
- Customer profitability analysis.
- Supplier spend and payment-performance analysis.

**Stock & sales → Purchasing**
- Supplier purchase orders, cancellation and partial receipts.
- Goods-received notes, including receipts not linked to an order.
- Freight/clearing-cost allocation across received stock by line value.
- Supplier bills created with goods receipt.
- Supplier returns and debit notes against eligible supplier bills.
- Supplier statements with opening balance, running balance, ageing and CSV export.
- Purchasing integrity checks, including over-receipt and debit-note/ledger agreement checks.

The v0.14.0 source creates the `budgets`, `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `goods_receipt_lines`, `supplier_returns` and `supplier_return_lines` tables. The milestone says these are new tables and existing tables are not altered by that release. Back up customer data before any update.

### 2.2 v0.14.1 maintenance changes
- Version metadata aligned to 0.14.1 across package, UI, Tauri and Cargo files.
- `npm test` now runs all 18 standalone unit-test files.
- Unit and E2E commands use Node 22+ TypeScript stripping.
- Go-live backup instructions corrected to match the inspected application: manual **Back up now**, seven-day reminder, backup listing and staged restore.
- Unsupported claims of automatic daily backups, 14-copy retention and automatic pre-update backup removed.

### 2.3 Known behaviour and limitations
- Cash forecasts are estimates: open invoices and bills are placed on due dates (overdue items in week one); normal cash movements use a recent 90-day average. Seasonality is not modelled.
- Customer profitability does not net off returns in the current milestone.
- Revenue from invoices without a linked stock-sale event is shown as cost not tracked and excluded from margin calculations.
- Supplier debit notes are limited to eligible open supplier bills associated with received stock. Refunds for bills already paid are handled separately as ordinary receipts.
- These limitations must be visible in user-facing guidance and must not be described as completed capabilities.

## 3. Existing product foundation carried forward
The earlier product baseline describes these areas. This specification does not claim every workflow has been independently re-tested in v0.14.1.

### 3.1 Accounting and financial management
- Chart of Accounts, journal entries, General Ledger and Trial Balance.
- Financial statements, income/expense tracking and cash/bank movement reporting.
- Audit trail, transaction reversals and financial-integrity checks.
- Improvement needs: comparative periods, account reconciliation, account activity reports and stronger validation between operational transactions and ledger postings.

### 3.2 POS — Single Till
- Quick Sale; product and service sales; barcode scanning.
- Discounts and manager overrides; held sales; split payments.
- Returns/refunds; cashier shifts; cash-up reports; receipt printing.
- Improvement needs: checkout speed, configurable payment methods, cashier reporting, refund authorisation, end-of-day reconciliation and branded receipts.

### 3.3 Inventory, customers and suppliers
- Product/service records, stock management, weighted-average costing, barcode support and sales-linked stock deductions.
- Customer/supplier records, invoices and bills, partial/full payments, balances and ageing.
- Improvement needs: stock-taking/variance reporting, reorder recommendations, credit limits and overdue alerts.

### 3.4 Payroll and tax
Employee management, monthly payroll and statutory calculations are part of the carried-forward product foundation. Validate all statutory rates and effective dates against current Tanzanian requirements before release. Do not present unverified calculations as legally authoritative.

## 4. v0.14.1 verification status

| Area | Status | Qualification |
|---|---|---|
| 18 standalone unit-test files | PASS | `npm test` in Node 22.16.0 |
| SQLite end-to-end suite | PASS | `npm run test:e2e`; in-memory SQLite |
| Full TypeScript/Vite build | NOT VERIFIED | Dependencies not installed in preparation environment; rerun after `npm ci` |
| Tauri desktop build | NOT VERIFIED | Not built |
| Windows installer | NOT VERIFIED | Not run on Windows |
| Insights/Purchasing UI click-through | NOT VERIFIED | Requires interactive app test |
| Tauri SQL plugin pool under concurrent load | NOT VERIFIED | In-memory E2E does not reproduce production plugin pool |
| Clean Windows upgrade and customer-data preservation | NOT VERIFIED | Must test on copies of real customer databases |
| Physical printer, drawer and scanner | NOT VERIFIED | Requires supported hardware |

A feature must not be declared production-ready merely because source code exists or a logic test passes.

## 5. Database reliability and data protection
The v0.13.9 source records an 8-second SQLite busy timeout, WAL journal mode, `synchronous=NORMAL`, foreign-key enforcement, an application-level queue and transaction rollback handling. v0.14.0 continues the shared queue and transaction helper.

Required controls:
1. Verify transaction begin, statements, commit and rollback use the same underlying connection.
2. Prove failed operations leave no partial financial or stock records.
3. Verify backup and restore on real app databases, including WAL sidecar handling.
4. Test migrations against copies of customer databases from earlier releases.
5. Never delete or overwrite the customer's live database to troubleshoot a lock.
6. Document recovery and rollback procedures before commercial distribution.
7. Stress-test concurrent reads/writes on the actual Tauri SQL plugin and target Windows environment.

### Backup guidance
The inspected application provides a manual **Back up now** action, a reminder after seven days, a backup folder under **Documents → Msingi Backups**, backup listing and staged restore. Restore creates a safety backup before applying the selected database on next launch. The inspected flow does not support claims of automatic daily backups or 14 retained copies. Backups are not password-protected in the inspected UI; users should store them securely and maintain an off-device copy.

## 6. Roadmap after v0.14.x
These are proposed milestones, not completed features.

| Target | Priority | Objective |
|---|---:|---|
| v0.15.x | 1 | TRA-authorised fiscal/EFD/VFD integration and tax reporting |
| v0.16.x | 2 | Mobile-money and banking provider framework |
| v0.17.x | 3 | Expanded Msingi Intelligence and predictive analytics |
| v0.18.x | 4 | Advanced accounting and comparative reporting |
| v0.19.x | 5 | Security hardening and commercial deployment readiness |
| v1.0.0 | Release gate | Production-ready Single Till release |

### 6.1 Tanzania fiscal integration — v0.15.x
Integrate only authorised TRA interfaces and approved fiscal devices. Link fiscal receipt references and statuses to Msingi sales; add retry/error visibility, duplicate prevention and fiscal reconciliation. The existing Fiscal Queue is a recording workflow, not a live TRA connection. Do not claim TRA integration until approval, certification and end-to-end tests are complete.

### 6.2 Mobile money and banking — v0.16.x
Potential providers include M-Pesa, Airtel Money, Mixx by Yas and supported Tanzanian banks. Use independent provider adapters, authorised APIs, unique references, idempotent notifications and settlement reconciliation. Manual payment recording and offline sales must continue to work without internet.

### 6.3 Msingi Intelligence — v0.17.x
Expand analytics and optional AI assistance. Deterministic accounting calculations remain the source of truth. AI must not post or modify transactions. Connected AI requires explicit consent, data minimisation and reviewable recommendations. Forecasts must disclose assumptions and limitations.

### 6.4 Reporting, security and commercial readiness — v0.18.x–v0.19.x
Improve comparative financial statements, drill-downs, exports and permissions. Harden authentication, session timeout, audit logs, backup protection, licence validation, installers, signing/notarisation, updates and support diagnostics.

## 7. Mandatory development rules
1. Preserve the existing accounting engine and working modules.
2. Do not delete existing tables or customer records.
3. Use controlled, versioned database migrations and back up before migration.
4. Preserve historical financial transactions.
5. Use double-entry accounting for financial postings.
6. Keep audit trails for sensitive operations.
7. Separate UI components from accounting calculations.
8. Keep integrations modular and optional AI separate from the accounting engine.
9. Maintain offline-first operation.
10. Keep Single Till independent from Multi-Till and Msingi School.

## 8. Release quality gates
Every release must include:
- Accounting posting, reversal, Trial Balance and financial-statement reconciliation.
- POS sales, discounts, split payments, refunds, shifts and cash-up tests.
- Inventory receipts, sales deductions, returns, weighted-average costing and valuation.
- Purchasing partial receipts, over-receipt prevention, landed-cost allocation, supplier returns and reversal.
- Database rollback, concurrent access, restart, backup/restore and migration tests.
- Role/permission, session, licence and audit-log tests.
- Windows 10/11 clean install and upgrade tests; supported macOS tests.
- Receipt printer, cash drawer and barcode scanner checks on actual supported hardware.
- User documentation, release notes and recovery instructions.

## 9. Definition of done for v1.0.0
v1.0.0 is ready only when core accounting and POS operations are stable and independently tested; financial reports reconcile with posted ledger entries; inventory, purchasing and payroll workflows are verified; backup, restore and upgrade procedures are proven on customer-data copies; no critical data-loss or financial-integrity defects remain; security permissions and audit controls pass; Windows and supported macOS installers are verified; hardware compatibility is documented; fiscal/payment integrations are approved and tested before compliance claims; and user documentation and support/recovery procedures are complete.

## 10. Product objective
Msingi Accounting Single Till should deliver reliable accounting, POS, inventory, purchasing, offline-first operation, cashier controls, locally relevant integrations and practical business intelligence for Tanzanian SMEs.

**One business. One till. Complete financial control. Intelligent business decisions.**

GTN Global Network
