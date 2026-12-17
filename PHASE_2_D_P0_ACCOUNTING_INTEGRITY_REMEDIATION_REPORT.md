# MIZAN ERP — Phase 2-D P0 Accounting Integrity Remediation Report (Migration `0010`)

- **Target Repository:** `gmagencyye-sys/MIZAN_COM-ERP`
- **Baseline Reference Commit:** `9b01442594fef7e77f937b5a403795f4b439a2d2`
- **Exclusive Scope:** `Phase 2-D` (`backend-core/`) P0 Accounting Integrity Remediation (`P0-A` through `P0-F`)
- **Execution Environment:** Local Google AI Studio Workspace (`/app/applet`; no `.git` directory; no local PostgreSQL/Docker daemon)
- **Evidence Classification:**
  - `BUILD VERIFIED` (local `tsc`, `npm ci`, `openapi:generate`)
  - `TEST VERIFIED` (`49/49` unit/contract/parity tests + `13/13` embedded PostgreSQL tests)
  - `LOCAL PGLITE VERIFIED` (embedded `@electric-sql/pglite` WASM PostgreSQL with `btree_gist`)
  - `LIVE POSTGRESQL 16 & 17 = NOT VERIFIED LOCALLY (PENDING GITHUB CI)`
  - `DEVICE VERIFIED = NOT VERIFIED` (out of scope)
  - `LIVE CLOUD SQL = NOT VERIFIED` (`CON-06` — zero cloud provisioning)
- **Local Verdict:** **`READY FOR OWNER SYNC & CI VERIFICATION`** *(Phase 2-D is NOT self-accepted; final acceptance requires Owner sync and independent GitHub CI PG 16/17 verification).*

---

## 1. Summary of P0 Defects Remediated (`P0-A` – `P0-F`)

| ID | Defect | Resolution Implemented | Regression Proof |
| :--- | :--- | :--- | :--- |
| **`P0-A`** | Posted financial documents (`debit_notes`, `sales_returns`, `purchase_returns`, `supplier_invoices`, `sales_invoices`, `payments`, `cash_receipts`, `fx_revaluation_runs`, etc.) lacked row-level posted-immutability triggers, `BEFORE TRUNCATE` guards, and `mizan_internal` revocations; status `'reversed'` allowed in-place mutation of posted rows. | Forward-only Migration `0010` revokes `UPDATE/DELETE/TRUNCATE` on posted-only tables (`fx_revaluation_runs`, `cash_receipts`, `invoice_payment_allocations`) and `DELETE/TRUNCATE` on all financial document & child line tables from `PUBLIC`, `mizan_app`, and `mizan_internal`; adds `BEFORE UPDATE OR DELETE` (`fn_enforce_append_only`, `fn_enforce_posted_document_immutability`, `fn_guard_posted_child_lines_immutable`), `BEFORE TRUNCATE` on all 24 financial tables, `reversal_of_id` (`UNIQUE` + composite self-FK) on 8 reversal-capable tables, and `fn_validate_reversal_document_insert`. | `test-pg/p0-accounting-integrity-0010.test.ts` (Test 2): proves draft edits + single `draft -> posted` succeed; posted `UPDATE`, `status='draft'`, `status='reversed'`, `DELETE`, and `TRUNCATE CASCADE` all fail under `mizan_app`, `mizan_internal`, and `owner/superuser`; independent `reversal_of_id` succeeds while original remains untouched; double reversal blocked. |
| **`P0-B`** | `v_reconciliation_ar`, `v_reconciliation_ap`, and `v_reconciliation_cash` summed raw foreign-currency minor units across mixed currencies/scales and compared directly against base-currency `postings.base_amount_minor`. | Migration `0010` adds `base_amount_minor` (`sales_invoices`, `sales_returns`, `supplier_invoices`, `purchase_returns`, `cash_receipts`, `payments`) and `base_allocated_minor` (`invoice_payment_allocations`), exact pure-decimal `fn_convert_minor_to_base_numeric` (Direct Quote, neutral scales `0..6`, symmetric `HALF_AWAY_FROM_ZERO`, zero floats), safe `0001..0009` backfill, auto-population triggers, and rebuilt `security_invoker = true` views failing closed (`fail_closed_reason`) on unmapped control accounts, missing/ambiguous base currency, or missing historical FX/scale. Updated `pg-repository.ts` & `schema.ts`. | `test-pg/p0-accounting-integrity-0010.test.ts` (Tests 1 & 3): verifies USD (2), EUR (2), JPY (0), KWD (3) multi-currency AR/AP/Cash exact reconciliation; proves appending newer `exchange_rates` revisions does NOT alter historical reconciliation; verifies fail-closed on unmapped control account, 0 base currencies, 2 base currencies, and NULL `base_amount_minor`. |
| **`P0-C`** | `v_reconciliation_inventory` executed `remaining_qty_scaled * unit_cost_minor` in 64-bit `BIGINT` before dividing by `10^unit_scale`, overflowing when intermediate product exceeded `2^63 - 1`, and truncated instead of symmetric rounding. | Migration `0010` rebuilds `v_reconciliation_inventory` casting both operands to `NUMERIC` before multiplication, dividing by exact `fn_pow10_numeric(unit_scale)` with `fn_divide_round_half_away_numeric` (symmetric `HALF_AWAY_FROM_ZERO`), summing in `NUMERIC`, and enforcing `fn_checked_inventory_valuation_bigint` (raises `22003 INVENTORY_VALUATION_OVERFLOW` if `> MAX_INT64`, mapped to HTTP `422 VALIDATION_FAILED` in `pg-repository.ts`). | `test-pg/p0-accounting-integrity-0010.test.ts` (Test 4): verifies `1.5 -> 2` and `2.5 -> 3` (`HALF_AWAY_FROM_ZERO`), verifies intermediate product `5e19 > 2^63 - 1` yielding `5000000000000000` succeeds and reconciles, and verifies final total `1.2e19 > MAX_INT64` raises `INVENTORY_VALUATION_OVERFLOW` (SQL `22003` / HTTP `422`). |
| **`P0-D`** | OpenAPI 3.1 spec declared 5 phantom routes with no runtime handlers and omitted `/openapi.json` (`GET`) and `/entities/{ae_id}/exchange-rates/{rate_id}` (`PUT/PATCH/DELETE` 405). | Removed the 5 phantom paths from `openapi-generator.ts` and regenerated `openapi/mizan-v2.openapi.json`; added `/openapi.json` (`GET`) and `/entities/{ae_id}/exchange-rates/{rate_id}` (`PUT/PATCH/DELETE`); added automated Hono-vs-OpenAPI bi-directional parity gate. | `test/route-openapi-parity.test.ts` (2/2 PASS): introspects live `app.routes` and asserts 100% 1:1 `(METHOD, normalizedPath)` parity with generator and disk artifact. |
| **`P0-E`** | Verify Debit Note RBAC permission strictly within the ratified `187`-permission catalog (`OD-2026-12-13-05`, zero permission #188). | Confirmed `POST /api/v1/entities/:aeId/debit-notes` enforces canonical M17 ("Purchase Returns & Debit Notes") permission `purchase_return.post` within `CANONICAL_PERMISSIONS_187` (no permission #188 added). | `test/v1-debit-note-and-reconciliation.test.ts` (Test 4): verifies `CANONICAL_PERMISSIONS_187.length === 187`, zero `debit_note.*` keys, and live HTTP 5-role matrix (`owner`/`admin`/`accountant` → `201`; `operator`/`viewer` → `403`). |
| **`P0-F`** | Misleading comments/counts (`0008` line 571 wrote "ALL 22 New Tables" for 26 tables; `postgres-live-rls-and-adversarial.test.ts` title wrote "all 23 tenant tables" for 82). | Documented exact `0008` table count (`26`) in `0010` header comment and progress log without mutating immutable `0008` or `0009`; fixed stale test title `23 -> 82` in `test-pg/postgres-live-rls-and-adversarial.test.ts`. | `0008` and `0009` SHA-256 verified 100% unchanged; static audit & PG suites PASS. |

---

## 2. Deferred Phantom Routes Removed from OpenAPI (`P0-D`)

The following 5 paths had OpenAPI stubs in `openapi-generator.ts` with no registered Hono handlers in `backend-core/src/http/app.ts` and have been removed from the OpenAPI 3.1 contract until their runtime endpoints are implemented:
1. `POST /entities/{ae_id}/sales-returns`
2. `POST /entities/{ae_id}/purchase-returns`
3. `POST /entities/{ae_id}/cash-receipts`
4. `POST /entities/{ae_id}/supplier-invoices`
5. `POST /entities/{ae_id}/payments`

---

## 3. Forensic File Inventory & SHA-256 Checksums

### 3.1 Modified & Created Files (Exclusive Scope)

| File | Action | Pre-Edit SHA-256 | Post-Edit SHA-256 |
| :--- | :--- | :--- | :--- |
| `backend-core/src/db/migrations/0010_p0_accounting_integrity_remediation.sql` | CREATED | `(new file)` | `c70db0124a4d4eae8bc64b5ce2c094e86848ae3fa6b6fc89ff8d5680adfd5f87` |
| `backend-core/src/contracts/openapi-generator.ts` | MODIFIED | `52a08670b16a13a24590657a8e7ca3cd0e22ae79f57f9f4f06d67efcf79fb124` | `a1017d2fafb4f4fb00831166a88e15512deddcea86ea9685020eee33a31e555f` |
| `backend-core/openapi/mizan-v2.openapi.json` | REGENERATED | `62933e2a0a0a6de916102c5aadb4e8c9f8b19a0ffd3ee199c9f0efa73be4bd00` | `d6db81353d4724ee0e3d8e651d4d7672b630695e240059a484f41d8b0e35c123` |
| `backend-core/src/db/pg-repository.ts` | MODIFIED | `4b9457bdc47022dbc45e1103f34dd3fa8222084e56bd6a2e1a88d90691fe8993` | `4e188fafc53ac617f49e913209c6247cc7cf9347ac00bb14b9c9740d0cbf5840` |
| `backend-core/src/db/schema.ts` | MODIFIED | `860f89f37ef093bb9ade1ef03de8f9ab8b0d1555fbeee4a8bcf216883ed076f9` | `28b8205e68f6841e8f0f73f83fd2318f22ca5c4a42038ec4d7780ab8d69847bd` |
| `backend-core/test/route-openapi-parity.test.ts` | CREATED | `(new file)` | `6534b9af13524eaa38fe736b2aaadff5e9a006c790301916591c74810d8df1ac` |
| `backend-core/test/contracts-and-attribution.test.ts` | MODIFIED | `c6352e8ba46e8f19bb4615a7e3ef5a7a5348d1ec7050ea43d2074cf74b9a7823` | `76b9e8596f9da33b1ae38649b4d965fd9b0d09f04dddd86b7498f8f348fedb27` |
| `backend-core/test/sql-and-drizzle-static-audit.test.ts` | MODIFIED | `0f5a718f62798dd3c987b196e729747d55678ffab896a33774e2ac3c061e12d4` | `647c77d295621f13957696f9e9559df5e45ec4b1cc36244027bd2a937650b976` |
| `backend-core/test/v1-debit-note-and-reconciliation.test.ts` | MODIFIED | `74198bc21560c47e324d0e76319a8c6025ca5c1da64dc53a935fc584275b40fa` | `16bddf997dfa4f34f0e24bbda2c0a182a6c8e73ce6e2f3642e870164c2b74645` |
| `backend-core/test-pg/p0-accounting-integrity-0010.test.ts` | CREATED | `(new file)` | `0aa26b056ef2161db20b8a9e867b988eaec7f763c13c179d6bfdd4c919172f20` |
| `backend-core/test-pg/postgres-live-rls-and-adversarial.test.ts` | MODIFIED | `d14bae7b5931fe1258129a0832d04042061015f8d31a2bb0163ce0294123e9a0` | `e04aa2e0a50604d0e9650a4a8001323775318fbaabcf919987401590be60afa9` |
| `MIZAN_EXECUTION_PROGRESS.md` | APPENDED | `8578839c7fdac3d7a1be2d80cf6786f2665cc27470805f7743e1caa3c5cc8a89` | *(verified post-append)* |
| `PHASE_2_D_P0_ACCOUNTING_INTEGRITY_REMEDIATION_REPORT.md` | CREATED | `(new file)` | *(this report)* |

### 3.2 Immutable Artifacts Verified Unchanged

| Artifact | Expected SHA-256 | Verified Post-Run SHA-256 | Status |
| :--- | :--- | :--- | :--- |
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | **INTACT (100% UNCHANGED)** |
| `backend-core/src/db/migrations/0008_v1_0_modules_debit_note_and_reconciliation.sql` | `b2c4bbd9ec9028c5818265f49db7c8c18cf761558c56bcb737b9e31de52f5857` | `b2c4bbd9ec9028c5818265f49db7c8c18cf761558c56bcb737b9e31de52f5857` | **INTACT (100% UNCHANGED)** |
| `backend-core/src/db/migrations/0009_v1_1_to_v2_0_enterprise_modules.sql` | `0ab06035f7e724771ea2de6339346c97481235d8a44d66cb414e1248f0a0e464` | `0ab06035f7e724771ea2de6339346c97481235d8a44d66cb414e1248f0a0e464` | **INTACT (100% UNCHANGED)** |
| `backend-core/src/http/app.ts` | `2639bfcd8801a7a5703a2a725efb2b884ad0f1df42d2d3d4b62e8eeac71e3afd` | `2639bfcd8801a7a5703a2a725efb2b884ad0f1df42d2d3d4b62e8eeac71e3afd` | **UNCHANGED** |

---

## 4. Actual Verification Commands & Exit Codes

| Command | Exit Code | Key Output |
| :--- | :---: | :--- |
| `npm --prefix backend-core ci` | `0` | `added 25 packages, and audited 26 packages ... found 0 vulnerabilities` |
| `npm --prefix backend-core run openapi:generate` | `0` | `Generated & validated OpenAPI 3.1.0 contract at /app/applet/backend-core/openapi/mizan-v2.openapi.json` |
| `npm --prefix backend-core run typecheck` | `0` | `tsc --noEmit` (0 errors) |
| `npm --prefix backend-core run build` | `0` | `tsc` (0 errors) |
| `npm --prefix backend-core run sql:audit` | `0` | `SQL & Drizzle Static Audit PASSED (10 migrations verified, 0 float types, all security/accounting invariants present).` |
| `npm --prefix backend-core test` | `0` | `49/49 PASS` across `14` suites (`0` fail, `0` skipped) |
| `npm --prefix backend-core run test:pg` | `0` | `13/13 PASS` across `2` suites on embedded `PGlite` (`0` fail, `0` skipped) |
| `npm --prefix backend-core audit` | `0` | `found 0 vulnerabilities` |

---

## 5. `NOT VERIFIED` & `OUT OF SCOPE FINDINGS`

1. **`LIVE POSTGRESQL 16 & 17 = NOT VERIFIED LOCALLY (PENDING GITHUB CI)`:** The AI Studio container has no `postgres`, `psql`, `pg_ctl`, or `docker` binary; `test:pg` executed on embedded `@electric-sql/pglite` (`LOCAL PGLITE VERIFIED`). `test-pg/p0-accounting-integrity-0010.test.ts` creates isolated temporary databases when `DATABASE_URL` is set so GitHub Actions `backend-postgres-matrix` (`PG 16` & `PG 17`) runs safely in parallel with `postgres-live-rls-and-adversarial.test.ts`.
2. **`GIT / GITHUB = NOT VERIFIED`:** No `.git` directory exists in `/app/applet`; no commit, push, or CI trigger was performed.
3. **`OUT OF SCOPE FINDING — app/src/debug/google-services.json`:** An ephemeral debug file `app/src/debug/google-services.json` (1015 bytes, identical in size to `mizan-ci-firebase-debug.template.json`) was observed in `app/src/debug/` from prior container state. Because `app/` is strictly outside Phase 2-D scope, it was intentionally left untouched; the Owner may remove it prior to sync if not already excluded by the AI Studio sync filter.
4. **`OUT OF SCOPE FINDING — Future Subledger Write Routes`:** The 5 deferred write routes removed from OpenAPI (`sales-returns`, `purchase-returns`, `cash-receipts`, `supplier-invoices`, `payments`) remain backed by hardened PostgreSQL tables/triggers/views (`0004`, `0008`, `0010`) and await dedicated HTTP endpoint implementation in a future authorized batch.
