# UgurPOS core verification

Use disposable databases and synthetic records. Keep production data out of CI.

- Run `npm test` with Node 22 for the SQLite API suite, payment and stock rules, offline queue, design preferences and retired module checks.
- The MySQL CI job runs the same suite against an empty, disposable MySQL 8 database. This does not cover existing installation upgrades.
- Run `npm run build` before browser tests. With Playwright Chromium installed, run `node scripts/route-audit.mjs` and `node scripts/design-smoke.mjs`. These start a temporary local server and block off-site browser requests.
- Route checks cover initial rendering, browser errors, horizontal overflow and redirects. They do not exercise every control or verify the content of printed receipts.
- The sales terminal, branch management, cashier shifts, franchise, QR orders and catalog recipes remain available. No manufacturing transfers supply new stock. Review stock on hand and recipe links before rollout.
- Existing historical module tables are left in place. New installations omit them. Check a backup of an existing installation before switching versions.
- Windows installation, actual printers, power loss, simultaneous terminals and offline reconciliation require separate verification.
