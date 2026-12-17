# MIZAN ERP — Batch 4 Live PostgreSQL RLS, Adversarial & Integration Evidence

- **Document ID:** `MIZAN-BATCH4-EVIDENCE-2026-12-13`
- **Repository:** `gmagencyye-sys/MIZAN-ERP`
- **Architecture Authority:** `ADR-023` + `CON-01..CON-15` + Owner Decisions `OD-2026-12-13-01..03`
- **Verification Timestamp (UTC):** `2026-12-13T16:51:59Z`
- **Local PostgreSQL Engine Executed:** `PostgreSQL 19.0 (PGlite 0.6.3) on wasm32-unknown-emscripten` (`btree_gist` enabled)
- **GitHub Actions CI Matrix Added:** `.github/workflows/mizan-ci-postgres-and-android.yml` (runs multi-connection TCP `pg.Pool` against `postgres:17` and `postgres:16` + Android `Room v8` guard)
- **GitHub Commit SHA & Remote CI Run:** `NOT VERIFIED` (no `.git` in container; verified automatically after owner syncs to GitHub)

---

## 1. Literal Build, Test & Audit Commands Executed

| # | Literal Command | Exit Code | Result Summary | Classification |
|---|---|---|---|---|
| 1 | `npm --prefix backend-core run typecheck` | `0` | Zero TypeScript errors (`strict: true`, `exactOptionalPropertyTypes: true`) | `BUILD VERIFIED` |
| 2 | `npm --prefix backend-core run build` | `0` | Clean emit to `backend-core/dist/` | `BUILD VERIFIED` |
| 3 | `npm --prefix backend-core run sql:audit` | `0` | `6 migrations verified, 0 float types, all security/accounting invariants present` | `TEST VERIFIED` |
| 4 | `npm --prefix backend-core test` | `0` | **`24/24 PASS`** across **`6` suites**, `0` fail, `0` skipped (`886.8ms`) | `TEST VERIFIED` |
| 5 | `npm --prefix backend-core run test:pg` | `0` | **`6/6 PASS`** across **`1` live PostgreSQL suite** (`0` fail, `0` skipped, `3.94s`) executing `0001..0006.sql`, 3 `NOBYPASSRLS` roles, `FORCE RLS` on 23 tables, and all 9 adversarial scenarios | `INTEGRATION VERIFIED` (Embedded PG) + `SECURITY VERIFIED` (Embedded PG) |
| 6 | `npm --prefix backend-core audit` | `0` | **`found 0 vulnerabilities`** | `SECURITY VERIFIED` (Dependencies) |
| 7 | `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain` | `0` | `BUILD SUCCESSFUL in 2m 43s` (`52 actionable tasks: 52 executed`); **`15` JUnit XML suites, `103/103 PASS`**, `0` fail, `0` err, `0` skip (`34.007s`) | `BUILD VERIFIED` + `TEST VERIFIED` |

---

## 2. Live PostgreSQL Defects Caught & Remediated in Batch 4

Running `0001..0006.sql` and `PgPersistencePort` against a real PostgreSQL engine caught and fixed **3 real runtime defects** immediately:
1. **`0001_roles_and_tenant_hierarchy.sql` (`fn_guard_last_active_ae_owner`):** Replaced PostgreSQL-illegal `SELECT COUNT(*) ... FOR UPDATE` (`0A000`) with parent-row serialization `PERFORM 1 FROM public.accounting_entities WHERE id = OLD.accounting_entity_id FOR UPDATE;` followed by `SELECT COUNT(*)`.
2. **`0001_roles_and_tenant_hierarchy.sql` (`pgcrypto`):** Removed unnecessary `CREATE EXTENSION IF NOT EXISTS pgcrypto;` because `gen_random_uuid()` is core PostgreSQL 13+.
3. **`backend-core/src/db/pg-repository.ts` (`entry_number` uniqueness):** Separated entity-wide monotonic `JE_ENTRY_NUM` sequence from site-scoped `JE` document number sequence so mixing branch-scoped (`JE-HQ-000001`) and global entries never collides on `UNIQUE (accounting_entity_id, entry_number)`.

---

## 3. All 9 Mandatory Adversarial Scenarios + AUD-04 & OD-2026-12-13-03 Matrix

| # | Batch 4 Acceptance Requirement | Live Verification Result (`test:pg`) | Status |
|---|---|---|---|
| 0 | Apply `0001..0006.sql` forward-only + idempotent re-run + 3 `NOBYPASSRLS` roles + `ENABLE/FORCE RLS` on 23 tables | Verified via `pg_roles` (`rolsuper=false, rolbypassrls=false`) and `pg_class` (`forced_count = 23`) | `INTEGRATION VERIFIED` (Embedded PG) |
| 1 | Reject unbalanced journal entry at `COMMIT` | Direct SQL unbalanced posting rejected by `DEFERRABLE INITIALLY DEFERRED` trigger (`DOUBLE_ENTRY_VIOLATION`) | `INTEGRATION VERIFIED` (Embedded PG) |
| 2 | `Idempotency-Key` exact replay (`200`) & hash conflict (`409`) | HTTP -> PostgreSQL replay returns `200` (`replayed=true`), tampered payload returns `409` | `INTEGRATION VERIFIED` (Embedded PG) |
| 3 | Live cross-tenant isolation via `mizan_app` + `FORCE RLS` + `v_trial_balance` (`security_invoker=true`) + HTTP API | Tenant B sees `0` journal entries & `0` rows in `v_trial_balance`; cross-tenant `INSERT` rejected by RLS `WITH CHECK`; cross-tenant HTTP returns `404` | `SECURITY VERIFIED` (Embedded PG) |
| 4 | RBAC denial (`403`) + cost/margin projection + server-derived attribution (`OD-2026-12-13-03`) | `viewer` post rejected `403`; `operator` sales invoice strips `total_cost_minor`/`gross_margin_minor` and persists server-derived `created_by_user_id`/`document_number` | `SECURITY VERIFIED` (Embedded PG) |
| 5 | Block `UPDATE` / `DELETE` / `TRUNCATE` on `journal_entries`, `postings`, `audit_logs`, `exchange_rates` (`AUD-04`) + deny direct `INSERT` on `audit_logs` for `mizan_app` | Rejected by `APPEND_ONLY_VIOLATION` triggers and least-privilege grants | `SECURITY VERIFIED` (Embedded PG) |
| 6 | Block double reversal & reversal-of-reversal | Second reversal & reversal-of-reversal rejected `409` (`UNIQUE reversal_of_id` + `trg_journal_entry_rules`) | `INTEGRATION VERIFIED` (Embedded PG) |
| 7 | Block posting to closed period (`409 PERIOD_CLOSED`) + block overlapping periods (`btree_gist`) | Closed period returns `409 PERIOD_CLOSED`; overlapping period rejected by `EXCLUDE USING gist` | `INTEGRATION VERIFIED` (Embedded PG) |
| 8 | Prevent negative stock under concurrency & collision-free sequence counters | `Promise.allSettled` race of two `-700` issues against `1000` stock allows exactly 1 and rejects 1 (`NEGATIVE_STOCK_FORBIDDEN`); 10-way sequence burst returns `1..10` uniquely; `LAST_ACTIVE_OWNER_REQUIRED` enforced | `INTEGRATION VERIFIED` (Embedded PG; multi-connection TCP race ready in CI) |
| 9 | Sync idempotency + `TD-06` offline draft auto-post boundary preserved | `CLOUD_LINKED_LOCAL_DRAFT` journal post blocked `409`; `TD-06` remains OPEN; zero offline features removed | `INTEGRATION VERIFIED` (Embedded PG) |

---

## 4. Protected Baselines & Batch 4 SHA-256 Checksums

### Protected Baselines (100% Unchanged)
| Protected File | SHA-256 | Baseline Status |
|---|---|---|
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | **MATCH (FROZEN: `version=8`, `63` tables, `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`)** |
| `firestore.rules` | `6702d3aee7836c08fcdc28b38eb3bc7af029ab2f06d9514369a96781317e02de` | **MATCH (UNCHANGED)** |
| `app/build.gradle.kts` | `c948717253fbef3fb0b68583764503adca9749e5704a7e27c9a538f2a76a3987` | **MATCH (UNCHANGED)** |
| `settings.gradle.kts` | `0cce2983c7aef9e1dce2db42602a5fa3e492634023d0555b8c87197e1378674f` | **MATCH (UNCHANGED)** |
| `README.md` | `51516a166920f36dc6612b140393258ccef4cf98a641734ae5b2332a2485e0cf` | **MATCH (UNCHANGED)** |

### Batch 4 Added / Modified Files (SHA-256)
| File | SHA-256 |
|---|---|
| `.github/workflows/mizan-ci-postgres-and-android.yml` | `f943fb048e431ba4d85679a6b3dc452f94b66270f6e6d240e939c725c908aa70` |
| `backend-core/package.json` | `8256c61f6b945f4ea84a50f9744a92fac07a3bbc8fbbc2066679b3fb9c6ab8fa` |
| `backend-core/tsconfig.json` | `540eb9b6fc9e38c9f1b7f6144aa5d0ed77b2b7d80df15a98bc83ad89bbf637cf` |
| `backend-core/src/index.ts` | `a7a384a0fecbc4590eb6b215b299ab2c2d768c57670da9e3b065cfcea4cfd1ba` |
| `backend-core/src/http/app.ts` | `b302d5ec1b5cc7e0f0f847fbfb6dff26414c6e37b6b711f16d0dffa614dce5c3` |
| `backend-core/src/db/pg-migrator.ts` | `04f808d2b140a437f55564b37ff9874730629c10c9c8289f1e2cef2215d55f67` |
| `backend-core/src/db/persistence-port.ts` | `c1804ba5a0287ced13ce53be4e19b3f5e7a12441aed0088ea2cf9d04eecf87e2` |
| `backend-core/src/db/pg-repository.ts` | `93a2ceb59139f946e48888c936c6b2a886ab6e3675f22a1978007cdeb7fd005f` |
| `backend-core/src/db/migrations/0001_roles_and_tenant_hierarchy.sql` | `685ffe9868d99c5128cb42cdbb28e31588367b3c6c25eded454627fb5ed55fb7` |
| `backend-core/src/db/migrations/0005_rls_policies_and_security_invoker_views.sql` | `8c506b236d6545734028064e0558469bb8b1a4b31ac33f6dc1fa3dc8822e2d27` |
| `backend-core/src/db/migrations/0006_batch4_pg_runtime_hardening.sql` | `eaf8c997193ffc02f2abca99278b809f7cf951bc86a718f58ef1315c1348113d` |
| `backend-core/src/security/firebase-jwt-verifier.ts` | `ab0d76863a75ec0f6971dfc14052d459b5487d464ddf2388210cc2e4affc35d8` |
| `backend-core/src/security/server-ai-gateway.ts` | `8b1714f794dbb407321cb53d59295c748a87316a95932134427c703a494bf84c` |
| `backend-core/test/firebase-jwt-and-ai-gateway.test.ts` | `14bcc5bf02f210f310d6aa9f9e122097b3ab8c5d49b85a849a371b383af843fd` |
| `backend-core/test/sql-and-drizzle-static-audit.test.ts` | `b257f71483c22c576e970a5d6e492b1ac16726290fa351950235f9621b9c4354` |
| `backend-core/test-pg/postgres-live-rls-and-adversarial.test.ts` | `2974e6880f90a00aeaa812b5169403abb677c7da058141bd76b173fb2018ced9` |

---

## 5. Static Security Scan (`backend-core/src/`)

- Hardcoded API keys / PEM private keys: **0 hits**
- Wildcard CORS (`Access-Control-Allow-Origin: *`): **0 hits**
- Client-side `VITE_*` secret leaks: **0 hits**
- Dynamic code execution (`eval` / `new Function`): **0 hits**
- Raw SQL string interpolation (`.query(\`...\${...}\`)`): **0 hits**
- Dependency audit (`npm audit`): **0 vulnerabilities**

---

## 6. Explicit Unverified / Deferred Scope (Honest Evidence Boundary)

| Item | Classification | Explanation |
|---|---|---|
| Multi-connection TCP `pg.Pool` run on standalone `postgres:17` & `postgres:16` servers | `NOT VERIFIED` (Locally; CI workflow ready) | Container runs single-session embedded PostgreSQL (`PGlite` WASM). Multi-connection TCP verification executes automatically in GitHub Actions (`.github/workflows/mizan-ci-postgres-and-android.yml`) once synced to GitHub. |
| Live Google X.509 cert fetch / Firebase Admin live revocation against production Firebase project | `NOT VERIFIED` | Cryptographic RS256 verification, claim checks, anonymous blocking, and revocation propagation are verified with ephemeral RSA-2048 keys; live Firebase project binding awaits explicit Owner cloud approval (`CON-06`). |
| Live Gemini Cloud AI invocation | `PROHIBITED` (`503` fail-closed) | Deferred per `CON-06`/`CON-07` until explicit Owner budget/billing approval. |
| Physical Android device testing (`DEVICE VERIFIED`) | `NOT VERIFIED` | No physical device or ADB in container. |
| GitHub Commit SHA | `NOT VERIFIED` | No `.git` metadata in container; verified on GitHub after sync. |
