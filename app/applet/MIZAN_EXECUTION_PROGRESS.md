
## Wave 2B-1.1 & Independent Audit Closure 1 (2026-12-17)
- **Status:** COMPLETED & VERIFIED LOCALLY (PGlite embedded + Node HTTP + Vite React Web App).
- **Pillar 1 (Lockfiles):** Restored `backend-core/package-lock.json` and `web-app/package-lock.json` identically from upstream commit `145ab768f192278df0f66f6774820a73fcfaaeac` (Git blobs `6f1c0159bbb4...` and `d9ecd587ca7...`, SHA-256 verified). `npm ci` passed cleanly with 0 vulnerabilities.
- **Pillar 2 (`SECURITY_ALERT` Lockdown):**
  - Created forward-only migration `0021_wave2b_historical_category_reconciliation.sql` (immutable history `0001..0020` preserved).
  - Enforced `chk_notif_prefs_security_alert_locked` (`in_app = true` AND `SECURITY_ALERT = true`) preventing SQL/API bypass even when `global_enabled = false`.
  - Proved via HTTP API and direct SQL that `global_enabled = false` suppresses elective batch/stock alerts while **unconditionally generating `SECURITY_ALERT` notifications** from real `audit_logs`.
- **Pillar 3 (FEFO Policy Matrix):**
  - Proved all 6 separate combinations of `(ALLOW, WARN, BLOCK) × (expired, near-expiry)` with integer `BIGINT` arithmetic and **zero GL journal entries, stock movements, or FIFO layers**.
- **Pillar 4 (Historical Category Preservation):**
  - Restored historical `RECONCILIATION_ALERT` rows wrongly mapped to `SYSTEM_BACKUP` in `0020` without data loss (13 canonical categories total).
- **Verification Commands:**
  - `npm --prefix backend-core run openapi:generate` -> EXIT 0
  - `npm --prefix backend-core run sql:audit` -> EXIT 0 (21 migrations, 0 float columns, 121 FORCE RLS tables)
  - `npm --prefix backend-core run typecheck` & `build` -> EXIT 0
  - `npm --prefix backend-core test` -> 92/92 passed (EXIT 0)
  - `npx tsx --test backend-core/test-pg/wave2b-barcodes-batches-notifications.test.ts` -> PASSED (EXIT 0)
  - `npm --prefix web-app ci && run typecheck && test && build` -> PASSED (EXIT 0, 0 vulnerabilities).
- **Room v8 Schema & Permissions:** `8.json` hash `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` untouched and verified; `CANONICAL_PERMISSIONS_187` frozen at 187 items.
