# Msingi Accounting Single Till v0.14.1 — release hardening

## Release type
Maintenance and verification-enablement release based on the v0.14.0 Product Development & Enhancement Specification. This release does not add Multi-Till, Msingi School, TRA connectivity, mobile-money APIs, or AI transaction posting.

## Changes
- Bumped the application version consistently to 0.14.1 in package.json, src/version.ts, src-tauri/tauri.conf.json and src-tauri/Cargo.toml.
- Corrected GO_LIVE_CHECKLIST.md: removed unsupported claims of automatic daily backups, 14-copy retention and automatic pre-update backup. The guide now reflects the inspected manual backup, seven-day reminder, backup listing and staged restore flow.
- Expanded `npm test` to execute all 18 standalone unit-test files, rather than only the import, insights and purchasing tests.
- Added Node's `--experimental-strip-types` flag to the unit and E2E test commands so the TypeScript test files execute on the documented Node 22+ runtime.
- Added the same type-stripping flag to the SQLite E2E command.

## Verification performed in preparation environment
- `npm test`: PASS — all 18 standalone unit-test files.
- `npm run test:e2e`: PASS — purchasing, rollback, budgets, insights and accounting-integrity E2E suite.
- `npm run build`: NOT VERIFIED — project dependencies were not installed in the preparation environment; TypeScript reports missing React/JSX and Tauri package typings. Run `npm ci` and repeat the build in the project environment.
- Tauri desktop build: NOT VERIFIED.
- Windows installer and clean Windows 10/11 install/upgrade: NOT VERIFIED.
- Tauri SQL plugin pool behaviour under real concurrent Windows load: NOT VERIFIED.
- UI click-through and physical printer/cash-drawer/barcode hardware: NOT VERIFIED.

## Release interpretation
Passing unit and in-memory SQLite E2E tests does not prove production Tauri SQL pool behaviour, Windows installer correctness, or customer-data upgrade safety. Treat v0.14.1 as a tested source maintenance update, not a production-certified release.

## Required next actions
1. Run `npm ci`, `npm test`, `npm run test:e2e` and `npm run build` in a clean environment.
2. Build the Tauri desktop application and Windows installer through the supplied GitHub Actions workflow.
3. Install and upgrade on clean Windows 10/11 test machines using copies of earlier-release databases.
4. Verify backup/restore including WAL sidecar handling; never manually delete live database or WAL/SHM files.
5. Stress-test concurrent reads and writes, transaction rollback, restart recovery and all accounting/stock integrity checks.
6. Click through Insights and Purchasing, and test supported receipt printers, cash drawers and barcode scanners.
7. Do not advertise TRA fiscal integration, bank/mobile-money API integration or predictive AI as available until their authorised interfaces and end-to-end acceptance tests are complete.
