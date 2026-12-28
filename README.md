# UgurPOS
React + Express + MySQL/SQLite POS for İstanbul Çiğköfte. Includes branch sales, cashier, inventory, franchise, public menu/orders and Electron desktop builds.

## Local development (Node 22)
1. Install with `npm ci`.
2. For an empty **local** test DB set `BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters, max 72 bytes), `DB_DRIVER=sqlite` and optionally `DATA_DIR` / `UPLOADS_DIR` to separate test paths. Do not point development at production.
3. `npm run build` then `npm start`, or `npm run dev`.
4. `npm test` executes unit and real HTTP/SQLite integration tests in a temporary directory.

## Production release checklist — do not deploy automatically
- Back up MySQL, persistent uploads and Windows pending transactions. Export/retain any unsynced transactions from the old desktop release **before** updating.
- Test this branch against an isolated copy of the MySQL schema/data and test Windows installers. No production data is changed by the automated tests.
- On Hostinger hbuilds releases, if the environment signing key is missing or invalid, a random server key is created once in the private domain directory .ugurpos-private/jwt.key (0600). Keep this outside web roots and preserve it across deployments. A valid JWT_SECRET always takes precedence.
- Set a fresh random `JWT_SECRET` (at least 32 characters, not committed; e.g. use a password manager or `openssl rand -hex 32`). Rotation signs everyone out; old offline tokens must be renewed. Configure `TRUST_PROXY_HOPS` for your actual reverse proxy.
- Set real MySQL credentials in the hosting environment. SQLite in production requires an explicitly persistent `DATA_DIR`; Vercel needs MySQL.
- The old built-in weak admin/branch passwords are blocked in production. If a real account still uses one, reset it before rollout with `node scripts/reset-password.mjs admin|branch ACCOUNT_EMAIL` while securely supplying `RESET_ACCOUNT_PASSWORD` in its environment; then remove the temporary env variable. New empty DB requires `BOOTSTRAP_ADMIN_PASSWORD`; no recovery admin will be silently created.
- Default production startup does not migrate or seed. After backups and staging checks, execute `npm run db:prepare` once in the intended maintenance environment; keep `DB_AUTO_MIGRATE=off` for normal operation. Verify persistent uploads.
- Hostinger uses Node 22, entry `server.js`, build `npm run build`, start `npm start`.
- New Windows build: `npm --prefix desktop ci`, `npm run build`, `npm --prefix desktop run dist`. Other profiles: `dist:admin`, `dist:sube`. Re-login online to provision the encrypted offline vault. Staff can cache their own account; branch login provisions the branch roster. Cached credentials expire after seven days. Unsynced legacy entries without a known branch are retained for manual reconciliation, not blindly replayed.
- Public order tracking now checks the original browser's device identifier; old orders lacking an identifier need support from the branch.
- Code changes are in a separate hardening branch. Review branch protection / private visibility in GitHub before deploying; changing visibility or settings requires checking hosting access.

## Known verification limits
CI runs the integration suite on SQLite and disposable MySQL 8. MySQL transaction isolation was updated, but concurrent sales, existing inventory rules (especially recipe stock), refunds from historical records, reconciliation of rejected offline writes and existing database migrations must be verified on an isolated production-like database. Windows secure storage / installer and browser end-to-end checks are not covered by Node tests. The in-process rate limit should be backed by a shared reverse proxy/Redis if multiple replicas run. Browser session tokens still use the established bearer workflow; HTTP-only session redesign / CSP enforcement needs separate compatibility and deployment tests.
