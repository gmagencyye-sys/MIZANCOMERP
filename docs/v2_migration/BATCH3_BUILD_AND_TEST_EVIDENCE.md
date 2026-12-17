# MIZAN ERP — Batch 3 Build, Test, Security & Integrity Evidence

- **Document ID:** `MIZAN-BATCH3-EVIDENCE-2026-12-13`
- **Repository:** `gmagencyye-sys/MIZAN-ERP`
- **Architecture Authority:** `ADR-023` + `CON-01..CON-15` + Owner Decisions `OD-2026-12-13-01..03`
- **Verification Timestamp (UTC):** `2026-12-13T00:31:22Z`
- **Runtime Environment:** Container (`node v22.24.0`, `npm 10.9.9`, Gradle / Android SDK, Python 3; NO local `postgres`/`psql`/`docker`/`.git`)
- **GitHub Commit SHA:** `NOT VERIFIED` (no `.git` directory inside AI Studio Build container; must be verified on GitHub after owner sync)

---

## 1. Owner Decisions Implemented in Batch 3

| Decision ID | Scope | Implementation Summary | Verification Status |
|---|---|---|---|
| `OD-2026-12-13-01` | `AUD-04` (`exchange_rates` Append-Only) | Enforced programmatically & via SQLite triggers (`trg_exchange_rates_no_update`, `trg_exchange_rates_no_delete`) in `MizanDatabase.installIntegrityTriggers(db)` **without modifying Room v8 schema (`8.json`) or migrations**, plus PostgreSQL `0002` migration trigger & Hono API `PUT/PATCH/DELETE -> 409 APPEND_ONLY_VIOLATION` | `TEST VERIFIED` (Android Robolectric 3/3 + Node 19/19 + SQL static audit); Live PG: `NOT VERIFIED` |
| `OD-2026-12-13-02` | `TD-06` (Offline Local Drafts Only) | Local drafts allowed under `CLOUD_LINKED_LOCAL_DRAFT`; never treated as posted ledger entries or approved balances; never auto-posted prior to ratified sync/RBAC/idempotency policy. `TD-06` remains **OPEN**. | `TEST VERIFIED` (CommandEnvelope negative tests) |
| `OD-2026-12-13-03` | Mandatory Server-Derived Document Attribution | Enforced `DocumentAttributionSchema`, recursive client anti-spoofing guard (`assertNoSpoofedAttributionFields`), server-derived UTC timestamps + display timezone formatter, entity/branch scoped unique `document_number`, creator/modifier/approver trail across Zod contracts, Hono routes, Drizzle schema, and PostgreSQL migrations `0002` & `0004`. | `TEST VERIFIED` (Node contract + HTTP API tests + SQL static audit); Live PG: `NOT VERIFIED` |

---

## 2. Node.js Unified Backend Core (`backend-core/`) Verification

All commands were executed sequentially from workspace root `.` via `npm --prefix backend-core`:

| # | Literal Command | Exit Code | Result Summary | Classification |
|---|---|---|---|---|
| 1 | `npm --prefix backend-core run typecheck` (`tsc --noEmit`) | `0` | Zero TypeScript errors (`strict: true`, `noUncheckedIndexedAccess: true`) | `BUILD VERIFIED` |
| 2 | `npm --prefix backend-core run build` (`tsc`) | `0` | Clean emit to `backend-core/dist/` | `BUILD VERIFIED` |
| 3 | `npm --prefix backend-core run openapi:generate` | `0` | Generated `backend-core/openapi/mizan-v2.openapi.json` (OpenAPI 3.1.0, canonical CON-08 routes) | `BUILD VERIFIED` |
| 4 | `npm --prefix backend-core run sql:audit` | `0` | `5 migrations verified, 0 float types, all security/accounting invariants present` | `TEST VERIFIED` (Static) |
| 5 | `npm --prefix backend-core test` (`node --test`) | `0` | **`19/19 PASS`** across **`4` suites**, `0` fail, `0` skipped (`797.5ms`) | `TEST VERIFIED` |
| 6 | `npm --prefix backend-core audit` | `0` | **`found 0 vulnerabilities`** (`drizzle-orm@^0.45.4`, `hono@^4.7.6`, `pg@^8.14.1`, `zod@^4.6.7`) | `SECURITY VERIFIED` (Dependencies) |

### Node.js Test Suites Executed (`backend-core/test/`)

1. `backend-core/test/money-engine-golden-22.test.ts` — All 22 Golden Accounting Vectors (`GOLDEN_ACCOUNTING_VECTORS_22.json`), BigInt exact arithmetic, `HALF_AWAY_FROM_ZERO`, 64-bit signed overflow guards, float rejection, multi-currency `fx_position`, exact reversal builder.
2. `backend-core/test/contracts-and-attribution.test.ts` — All 17 canonical error codes (`PERIOD_CLOSED === 409`), strict `CommandEnvelope` (`CLOUD_LINKED_ONLINE_CENTRAL` / `TD-06` rejection of unratified offline posting), canonical SHA-256 request hashing (float rejection, fail-closed blank hash), Owner Decision 3 anti-spoofing & timezone display, OpenAPI 3.1 canonical paths.
3. `backend-core/test/security-and-http-api.test.ts` — Exact 173 canonical permissions across 5 roles, Deny-by-Default, sensitive field projection (cost/margin/payroll hidden for unauthorized roles), CSV formula injection neutralization, AI privacy PII/secret redaction & CON-07 fail-closed `503`, Hono API end-to-end (unauthenticated/revoked rejection, `PUT/PATCH/DELETE /exchange-rates -> 409`, Append-Only revision chain, Idempotency replay & `409` hash conflict, unbalanced journal rejection, sales invoice server attribution & anti-spoofing).
4. `backend-core/test/sql-and-drizzle-static-audit.test.ts` — Zero floating-point DDL/Drizzle types (`FLOAT`/`REAL`/`DOUBLE`), 3 `NOBYPASSRLS` roles, `ENABLE + FORCE ROW LEVEL SECURITY` on all 23 tenant tables, `REVOKE TRUNCATE`, Append-Only triggers (`exchange_rates`, `journal_entries`, `postings`, `audit_logs`, `stock_movements`), `DEFERRABLE INITIALLY DEFERRED` balance trigger, `security_invoker = true` view, Owner Decision 3 columns.

---

## 3. Android Regression & `AUD-04` Verification

- **Literal Command:** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain`
- **Exit Code:** `0` (`BUILD SUCCESSFUL in 2m 34s`, `52 actionable tasks: 52 executed`, zero `UP-TO-DATE` cache hits)
- **JUnit XML Summary:** **`15` suites, `103/103 PASS`, `0` failures, `0` errors, `0` skipped, `33.197s`**

| # | JUnit XML Report (`app/build/test-results/testDebugUnitTest/`) | Tests | Fail | Err | Skip | Duration | Timestamp (UTC) |
|---|---|---:|---:|---:|---:|---:|---|
| 1 | `TEST-com.example.Adr023TechnicalDebtClosureTest.xml` | 6 | 0 | 0 | 0 | 2.676s | `2026-12-13T00:30:06.752Z` |
| 2 | `TEST-com.example.AiFeaturesTest.xml` | 3 | 0 | 0 | 0 | 0.076s | `2026-12-13T00:30:09.433Z` |
| 3 | `TEST-com.example.Aud04ExchangeRatesAppendOnlyTest.xml` | 3 | 0 | 0 | 0 | 11.538s | `2026-12-13T00:29:55.203Z` |
| 4 | `TEST-com.example.Batch2SecurityAndAccountingHardeningTest.xml` | 7 | 0 | 0 | 0 | 3.040s | `2026-12-13T00:30:09.544Z` |
| 5 | `TEST-com.example.MegaSprint1CommercialInventoryTest.xml` | 9 | 0 | 0 | 0 | 0.148s | `2026-12-13T00:30:12.601Z` |
| 6 | `TEST-com.example.MegaSprint2PrintExportImportAttachmentsTest.xml` | 5 | 0 | 0 | 0 | 1.778s | `2026-12-13T00:30:12.752Z` |
| 7 | `TEST-com.example.MegaSprint3SyncExchangeReviewTest.xml` | 5 | 0 | 0 | 0 | 0.045s | `2026-12-13T00:30:14.534Z` |
| 8 | `TEST-com.example.MizanEnterpriseTest.xml` | 8 | 0 | 0 | 0 | 1.255s | `2026-12-13T00:30:14.582Z` |
| 9 | `TEST-com.example.MizanV3ReleaseTest.xml` | 8 | 0 | 0 | 0 | 1.847s | `2026-12-13T00:30:15.841Z` |
| 10 | `TEST-com.example.MoneyEngineTest.xml` | 9 | 0 | 0 | 0 | 0.019s | `2026-12-13T00:30:17.691Z` |
| 11 | `TEST-com.example.Phase1Batch1WarehouseCrudTest.xml` | 13 | 0 | 0 | 0 | 0.019s | `2026-12-13T00:30:17.716Z` |
| 12 | `TEST-com.example.Phase1Batch1WarehouseRoomIntegrationTest.xml` | 8 | 0 | 0 | 0 | 1.578s | `2026-12-13T00:30:17.747Z` |
| 13 | `TEST-com.example.Phase1Batch1WarehouseUiRobolectricTest.xml` | 4 | 0 | 0 | 0 | 7.865s | `2026-12-13T00:30:19.336Z` |
| 14 | `TEST-com.example.Phase1ClosureVerificationTest.xml` | 11 | 0 | 0 | 0 | 1.068s | `2026-12-13T00:30:27.205Z` |
| 15 | `TEST-com.example.Phase1SecurityHardeningTest.xml` | 4 | 0 | 0 | 0 | 0.245s | `2026-12-13T00:30:28.276Z` |
| **TOTAL** | **15 JUnit XML Reports** | **103** | **0** | **0** | **0** | **33.197s** | — |

---

## 4. Protected Baselines & SHA-256 Integrity Proof

| Protected File | SHA-256 | Baseline Comparison | Status |
|---|---|---|---|
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | Exact match (`version=8`, `63` tables, `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`) | **UNCHANGED (FROZEN)** |
| `firestore.rules` | `6702d3aee7836c08fcdc28b38eb3bc7af029ab2f06d9514369a96781317e02de` | Exact match with Batch 1/2 baseline | **UNCHANGED** |
| `app/build.gradle.kts` | `c948717253fbef3fb0b68583764503adca9749e5704a7e27c9a538f2a76a3987` | Exact match with Batch 1/2 baseline | **UNCHANGED** |
| `settings.gradle.kts` | `0cce2983c7aef9e1dce2db42602a5fa3e492634023d0555b8c87197e1378674f` | Exact match (Node workspace isolated) | **UNCHANGED** |
| `README.md` | `51516a166920f36dc6612b140393258ccef4cf98a641734ae5b2332a2485e0cf` | Exact match | **UNCHANGED** |

### Key Batch 3 Artifact Checksums (SHA-256)

| Artifact Path | SHA-256 |
|---|---|
| `backend-core/package.json` | `ece05721c30aca39bb3bb2316882a4f156cd04ac578fe0b7c0065b8731ba9e2f` |
| `backend-core/openapi/mizan-v2.openapi.json` | `331be87a2e3a6214d48c136772a6529e5fec8d3c461b111d2361a859ad3f8bda` |
| `backend-core/src/accounting/money-engine.ts` | `c047179cfb16485efc55603800503f5716161e0aee163da84861d41e237c90a1` |
| `backend-core/src/contracts/error-catalog.ts` | `f526cee086859de18e8aab3d3b259a4038e2ba8c902b99b1e2ce1e0f0842aba8` |
| `backend-core/src/contracts/canonical-hash.ts` | `1519f9713cfe542bd89f5bdbea88e746fd93fd5e4e100157c19ab3d39d130709` |
| `backend-core/src/contracts/attribution.ts` | `12110c77456d61b21b9be4ba1ad98489268a3f9e7bbbcfe741e4169f3a080313` |
| `backend-core/src/contracts/command-envelope.ts` | `865995809b6e3a04dc5c268655fa8efc35170c148367fb9171bb58b524b3fbe2` |
| `backend-core/src/contracts/domain-schemas.ts` | `b06afcdd3b850bc22cfd2209039e02db5f2714f959392ebcb45717a6429ff0ca` |
| `backend-core/src/security/permissions.ts` | `49b9f05c710dc047d79da8350cfcd69b12f9ad4de15556788aaad46028e58aea` |
| `backend-core/src/security/csv-sanitizer.ts` | `a3a2d73130036d7569c2848d06cc925a8072898cd804ebfeeb3356d6fbfd1e01` |
| `backend-core/src/security/ai-privacy-sanitizer.ts` | `c71a582fc26974f36eacbe1b13eb61c1912047a7f0266ef9c491b82b575e7844` |
| `backend-core/src/security/trusted-context.ts` | `334136e738fae0ca274af1f2c077beb3c94f65107d42de772113fd2224f820f9` |
| `backend-core/src/http/app.ts` | `6a7d7c195168d75d7d80ba090a2a73bf160f34d65ebe80c69a78a3316dda81fb` |
| `backend-core/src/db/schema.ts` | `92ecf4313ceae037258e9c7d8ed30f3ae2db57dfb92808948afe2cdf9aa9d746` |
| `backend-core/src/db/migrations/0001_roles_and_tenant_hierarchy.sql` | `d5870cd8e52e8ff7bd0e9cd5bcbb0131a187e7b791cb4083ee0a7a3ea40cbc41` |
| `backend-core/src/db/migrations/0002_accounting_core_and_append_only.sql` | `e1729d655b3d0d3335ebe7a51abab47a9d4b10204dd72f7bdce5f6468a279b47` |
| `backend-core/src/db/migrations/0003_parties_inventory_and_warehouses.sql` | `252eb3c241fef862ba7ad25391b821cabbe4400bdd7ba105d799aef51d6d7cbf` |
| `backend-core/src/db/migrations/0004_commercial_treasury_and_attribution.sql` | `ff872ee54a92aef9fb0d7b0a7d4e8a5462ab1f6d42ae924626c2cc059ce012e9` |
| `backend-core/src/db/migrations/0005_rls_policies_and_security_invoker_views.sql` | `aec0811a7034d291d47df9194baff173d4c08209a1c23b224b929ea0470ee62a` |
| `app/src/main/java/com/example/data/local/MizanDatabase.kt` | `22ab9216ea58f25fba61397ff112f5cb2d765b3cb369833b287d5f0c7f6f6b9e` |
| `app/src/test/java/com/example/Aud04ExchangeRatesAppendOnlyTest.kt` | `84caae5fcd7a4180fc94548f10ab5353db32ddd9fb885c23c22da0bbbc234322` |
| `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` | `4c04c4c7221b9778204792d8cdad5e2367220004eb16fb1c43f7da66573b6269` |
| `docs/v2_migration/POSTGRESQL_16_17_18_COMPATIBILITY_REPORT.md` | `79d72b1687348da18f447c87c912daacf848507511b5e51f24c985be64bdb4bc` |

---

## 5. Static Security Scan (`backend-core/src/`)

- Hardcoded API keys / PEM private keys: **0 hits**
- Wildcard CORS (`Access-Control-Allow-Origin: *`): **0 hits**
- Client-side `VITE_*` secret leaks: **0 hits**
- Dynamic code execution (`eval` / `new Function`): **0 hits**
- Vulnerable npm packages (`npm audit`): **0 vulnerabilities**

---

## 6. Explicit Unverified / Deferred Scope (Honest Evidence Boundary)

| Item | Classification | Reason & Next Gate |
|---|---|---|
| Live PostgreSQL 16/17/18 execution (DDL, `DEFERRABLE` balance trigger, `XID8`, `btree_gist`, `FORCE RLS`, concurrent stock withdrawal) | `NOT VERIFIED` | No PostgreSQL/Docker runtime in Android container; scheduled for **Batch 4** (CI/Web PostgreSQL runner). |
| Live Firebase Auth Admin SDK / OIDC token verification | `NOT VERIFIED` | Verification seam (`IdentityVerifier`) implemented and unit-tested; live JWKS/Admin integration deferred to **Batch 4**. |
| Cloud AI / Gemini API live invocation | `PROHIBITED` (currently fail-closed `503`) | Deferred per `CON-06` & `CON-07` until explicit owner budget/billing approval. |
| Real Android physical device verification | `NOT VERIFIED` | No ADB or physical device in container. |
| GitHub Commit SHA & remote diff | `NOT VERIFIED` | No `.git` metadata in container; verified after owner triggers GitHub sync. |
