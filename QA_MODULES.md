# UgurPOS module regression run

Local isolated SQLite, Node 22; no production data or server access.

- 20 automated tests passed, 0 failed (HTTP API and unit tests).
- Admin/branch accounts, cashier access, valid and invalid sales, refunds, offline identity and queue, employee purchase and franchise delivery, production recipes, warehouse transfers, cash registers, supplier debt, QR order access/status/inventory.
- Vite build and dist verification passed, Electron app staging and main/preload syntax checks passed.
- QR acceptance now requires sufficient inventory (or recipe ingredients), is idempotent, and is transactional; inactive production destinations are rejected. Financial purchase validation rejects negative prices.
- Windows build workflow is manual and creates four separate x64 installer artifacts; the workflow has not been run. It does not deploy software. Unsigned installer output may trigger Windows SmartScreen.
- Actual Windows install, receipt/printer tests, full browser visual tests (Chromium download HTTP 403), and real MySQL/Hostinger tests remain pending. Do not treat the current checks as production release approval.
- Desktop currently targets cigkofte.az; updated server and clients must be tested together before distributing installers. Never launch a production-facing build for test transactions.
