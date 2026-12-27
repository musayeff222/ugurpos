# UgurPOS 1.4 appearance-only release
- Production candidate: release/design-only, based on the existing main backend.
- Exact pre-release source: backup/main-before-design-1.4.
- Tested complete hardening + design branch: design/ugurpos-1.4; **not** merged into this release because production database backups and environment validation are required.
- Existing backend is unchanged except the fresh-database migration ordering fix: create eleman_deliveries before checking its columns. Desktop installers and real data are untouched.
- Classic appearance is available from the appearance switch. Exact source rollback uses the backup branch.
- Modern CSS is screen-only; print templates and the public customer menu are not intentionally changed.
