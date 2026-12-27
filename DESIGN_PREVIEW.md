# UgurPOS design preview
- Previous exact source: `backup/design-1.3.0` (ef36d666d2a4724572da9a8ec28a46d614c54344).
- New interface: `design/ugurpos-1.4`. Main and production are unaffected.
- The appearance button toggles modern/classic instantly; preference is stored per browser/device using only `ugurpos_design_v1`. The sales terminal exposes the same button inside its menu.
- Classic disables the modern styling; the new switch itself remains visible. For a byte-for-byte return to the old source, build from the backup branch.
- Modern styles apply to screen only. Authentication, APIs, data migrations, sales logic, and printer templates are not modified.
- The public ordering menu is not intentionally redesigned.
- Browser checks use local disposable data, and do not contact production.
