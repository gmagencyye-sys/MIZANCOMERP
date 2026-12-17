# MIZAN ERP — Batch 2 Build, Test & Security Hardening Evidence

- **Document Version:** 1.0 (Batch 2 Submission for Independent Review)
- **Architectural Reference:** `ADR-023` + `CON-01..CON-15` (Ratified — Zero Modifications)
- **Verification Timestamp (UTC):** `2026-12-12T23:51:43Z`
- **Gradle Invocation:** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain`
- **Build Outcome:** `BUILD SUCCESSFUL in 2m 31s` (`52 actionable tasks: 52 executed`, exit code `0`)
- **Debug APK Artifact:** `app/build/outputs/apk/debug/app-debug.apk` (`56M`)
- **Review Status:** **SUBMITTED FOR INDEPENDENT ENGINEERING REVIEW AFTER GITHUB SYNC** (Not self-certified as final acceptance)
- **Git Metadata Note:** The AI Studio container workspace does not mount `.git` (`git rev-parse HEAD` exits `128`); exact commit SHA and diff verification against `gmagencyye-sys/MIZAN-ERP` are `NOT VERIFIED` until synced to GitHub.

---

## 1. Fresh Build & Execution Proof (`--rerun-tasks`)

All compilation, KSP, DEX, packaging, and Robolectric JVM unit test tasks executed fresh (`--rerun-tasks`):

- `:app:kspDebugKotlin` — EXECUTED
- `:app:compileDebugKotlin` — EXECUTED
- `:app:compileDebugJavaWithJavac` — EXECUTED
- `:app:assembleDebug` — EXECUTED
- `:app:kspDebugUnitTestKotlin` — EXECUTED
- `:app:compileDebugUnitTestKotlin` — EXECUTED
- `:app:testDebugUnitTest` — EXECUTED (`100/100 PASS`, `0` failures, `0` errors, `0` skipped)

---

## 2. Automated JUnit XML Summary (All 14 Test Suites)

Parsed directly from `app/build/test-results/testDebugUnitTest/TEST-*.xml`:

| # | Test Suite | Tests | Failures | Errors | Skipped | Time (s) | Timestamp (UTC) | Status |
|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | `com.example.Adr023TechnicalDebtClosureTest` | 6 | 0 | 0 | 0 | 1.785 | `2026-12-12T23:51:25.238Z` | `TEST VERIFIED` |
| 2 | `com.example.AiFeaturesTest` | 3 | 0 | 0 | 0 | 0.068 | `2026-12-12T23:51:27.033Z` | `TEST VERIFIED` |
| 3 | `com.example.Batch2SecurityAndAccountingHardeningTest` | 7 | 0 | 0 | 0 | 13.076 | `2026-12-12T23:51:12.156Z` | `TEST VERIFIED` |
| 4 | `com.example.MegaSprint1CommercialInventoryTest` | 9 | 0 | 0 | 0 | 0.161 | `2026-12-12T23:51:27.106Z` | `TEST VERIFIED` |
| 5 | `com.example.MegaSprint2PrintExportImportAttachmentsTest` | 5 | 0 | 0 | 0 | 1.782 | `2026-12-12T23:51:27.270Z` | `TEST VERIFIED` |
| 6 | `com.example.MegaSprint3SyncExchangeReviewTest` | 5 | 0 | 0 | 0 | 0.056 | `2026-12-12T23:51:29.055Z` | `TEST VERIFIED` |
| 7 | `com.example.MizanEnterpriseTest` | 8 | 0 | 0 | 0 | 1.446 | `2026-12-12T23:51:29.128Z` | `TEST VERIFIED` |
| 8 | `com.example.MizanV3ReleaseTest` | 8 | 0 | 0 | 0 | 1.829 | `2026-12-12T23:51:30.579Z` | `TEST VERIFIED` |
| 9 | `com.example.MoneyEngineTest` | 9 | 0 | 0 | 0 | 0.016 | `2026-12-12T23:51:32.410Z` | `TEST VERIFIED` |
| 10 | `com.example.Phase1Batch1WarehouseCrudTest` | 13 | 0 | 0 | 0 | 0.015 | `2026-12-12T23:51:32.430Z` | `TEST VERIFIED` |
| 11 | `com.example.Phase1Batch1WarehouseRoomIntegrationTest` | 8 | 0 | 0 | 0 | 1.498 | `2026-12-12T23:51:32.460Z` | `TEST VERIFIED` |
| 12 | `com.example.Phase1Batch1WarehouseUiRobolectricTest` | 4 | 0 | 0 | 0 | 7.769 | `2026-12-12T23:51:33.970Z` | `TEST VERIFIED` |
| 13 | `com.example.Phase1ClosureVerificationTest` | 11 | 0 | 0 | 0 | 0.954 | `2026-12-12T23:51:41.744Z` | `TEST VERIFIED` |
| 14 | `com.example.Phase1SecurityHardeningTest` | 4 | 0 | 0 | 0 | 0.236 | `2026-12-12T23:51:42.700Z` | `TEST VERIFIED` |
| **TOTAL** | **14 Suites** | **100** | **0** | **0** | **0** | **30.691** | `2026-12-12T23:51:42Z` | **100/100 PASS** |

### New Batch 2 Real-Room Acceptance Suite (`Batch2SecurityAndAccountingHardeningTest`)

All 7 tests execute against a real in-memory Room v8 database with `MizanDatabase.installIntegrityTriggers(db)` enabled under Robolectric SDK 36:

1. `aud01_rbacLiveMembershipAndTenantIsolation_enforcedAcrossAllSensitivePaths` — verifies Deny-by-Default RBAC, live DB membership, cross-tenant denial (`403_MEMBERSHIP`), deactivated owner denial (`403_USER_INACTIVE`), unauthorized role denial (`403_RBAC`), forged client `LocalUserEntity` rejection in Maker-Checker `decideApprovalRequest`, and combined PIN + RBAC (`SETTINGS_MANAGE`) enforcement on `archiveDemoCompanyWithPin`.
2. `aud02_blankWhitespaceAndHardcodedOwnerFallbacks_failClosedEverywhere` — verifies `""`, `"   "`, `"owner"`, `"usr-owner"`, and `"usr-a-owner"` fail closed (`401_ACTOR_REQUIRED` / `403_MEMBERSHIP`) across `LedgerRepository`, `CommercialRepository`, `InventoryAndGovernanceRepository`, `RentalLeaseRepository`, and `ActorAuthorizationGuard` with `0` journal entries created.
3. `aud03_rentalAndRecurringPosting_rollsBackEntireTransactionOnMidOperationFailure` — installs temporary SQLite `BEFORE INSERT/UPDATE` abort triggers on `rental_contracts`, `rental_maintenance_logs`, `recurring_invoice_templates`, and `installment_items` to prove full single-transaction SQLite rollback of GL entries, vouchers, invoices, and domain records, followed by clean retry, idempotent replay, and global GL sum `0L`.
4. `aud05_missingOrInvalidPostingMaps_failClosedWithoutHardcodedAccountFallbackOrAutoSeeding` — proves:
   - `RentalLeaseRepository` refuses hardcoded code `"1250"` even when account `"1250"` exists if `RENTABLE_ASSETS` map is inactive, AND refuses silent auto-seeding when account `"1250"` is absent.
   - `ImportStagingRepository` fails closed (`POSTING_MAP_MISSING`) on missing/inactive `AR_CONTROL` and `INVENTORY_ASSET` maps.
   - `AdvancedAccountingRepository.runUnrealizedFxRevaluation` fails closed (`POSTING_MAP_MISSING`) without falling back to hardcoded `"1040"`.
   - `CommercialRepository.postInvoice` fails closed (`23514`) when a posting map points to a non-postable group account.
5. `aud06_encapsulatedPersistence_enforcesGovernanceAndPersistsWithoutViewModelDaoWrites` — verifies `CompanyProvisioningRepository.updateCompanyModules` (RBAC + audit log), `QuotaManager.saveVerifiedOfflineLicenseState`, and `PendingFeedbackEntity` persistence without any ViewModel mutating DAO calls.
6. `aud07_treasuryOverdraftAndInactiveGuard_blocksNegativeBalanceUnderConcurrency` — proves unfunded treasury rejection (`INSUFFICIENT_TREASURY_BALANCE`) across `CommercialRepository.postVoucher`, `HrAndGovernanceRepository.disbursePayrollRun`, and `HrAndGovernanceRepository.reimburseExpenseClaim`; proves concurrent `2 x 80,000` disbursement race against `100,000` balance permits at most ONE success (`20,000` final balance) and rejects the second with `INSUFFICIENT_TREASURY_BALANCE`; proves deactivated treasury fails closed (`42501`).
7. `aud07_idempotencyAndCanonicalRequestHash_enforcesReplayConflictAndRejectsBlankHash` — proves blank/short `idempotencyKey` rejection (`22P02`), idempotent replay + `IDEMPOTENCY_CONFLICT` across `postStockAdjustment`, `transferInventory`, `registerFixedAsset`, `runMonthlyDepreciation`, and `submitCreditDebitNote`, and fail-closed `IDEMPOTENCY_CONFLICT` when a stored `vouchers.requestHash` is blank (`""`).

---

## 3. Protected Files SHA-256 Integrity Proof (Zero Out-of-Scope Modifications)

| Protected File | Post-Batch-2 SHA-256 | Baseline Match |
|---|---|---|
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | **100% UNCHANGED** (`version=8`, `63` tables, `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`) |
| `app/src/main/java/com/example/data/local/MizanDatabase.kt` | `a474254639fd5792aa24c581696067bfd3ebdd27eac36278432c3367143a26e6` | **100% UNCHANGED** (`AUD-04` study-only) |
| `firestore.rules` | `6702d3aee7836c08fcdc28b38eb3bc7af029ab2f06d9514369a96781317e02de` | **100% UNCHANGED** (`AUD-08` out of scope) |
| `firestore.test.js` | `555347c8d84d881c1d6c4fa85e5db666d69b3f9e7c2838b9f38279728133da3b` | **100% UNCHANGED** |
| `app/build.gradle.kts` | `c948717253fbef3fb0b68583764503adca9749e5704a7e27c9a538f2a76a3987` | **100% UNCHANGED** |
| `settings.gradle.kts` | `0cce2983c7aef9e1dce2db42602a5fa3e492634023d0555b8c87197e1378674f` | **100% UNCHANGED** |
| `README.md` | `51516a166920f36dc6612b140393258ccef4cf98a641734ae5b2332a2485e0cf` | **100% UNCHANGED** |
| `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` | `962f8c5a75e76b5a2a46ca630262f6424d9c26f89d59b322a90197a54df65cfc` | **100% UNCHANGED** |
| `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` | `c9b6538192aa3e61cff224b199fdcb52dda4008ac798da7c27ef2ed5cf5b1a87` | **100% UNCHANGED** |
| `docs/unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md` | `e798639b32aaa71b53a23279ee3734e175ce5861a4a379c7baca367f9d45ef14` | **100% UNCHANGED** |

---

## 4. Static Verification Grep Evidence

1. **`AUD-06` (ViewModel direct mutating DAO calls):**
   - Command: `grep -rnI -E 'Dao\(\)\.(insert|update|upsert|delete|mark|increment|prune|clear|set)' app/src/main/java/com/example/ui/viewmodel/`
   - Result: **`ZERO_MATCHES`**
2. **`AUD-02` (Hardcoded `"owner"` / `"usr-owner"` / `DEFAULT_OWNER_USER_ID` actor fallbacks):**
   - Command: `grep -rnI -E 'usr-owner|"owner"|DEFAULT_OWNER_USER_ID' app/src/main/java/`
   - Result: **ZERO actor fallbacks** (only `RbacEngine.kt:15` enum definition, `CompanyProvisioningRepository.kt:281` owner username field, frozen `@Entity` default `PrintingAndAttachmentsV7Entities.kt:61`, `MizanDemoSeeder.kt` demo seed data, `MizanPreferences.kt:59` constant, and 2 role string comparisons in `OnboardingWizardViewModel.kt:258` and `SecurityBackupScreen.kt:348`).
3. **`AUD-05` (Hardcoded CoA fallback codes & silent rental auto-seeding):**
   - Command: `grep -rnI -E 'getAccountByCode\(.*"(1250|4150|2180|5250|1040|1120|1200|1300)"|ensureRentalAccountsExist' app/src/main/java/`
   - Result: **1 match only** — the explicit `CompanyProvisioningRepository.kt:612` method declaration (`ensureRentalAccountsExist(companyId, actorUserId)`), now guarded by `COA_MANAGE` and NEVER invoked during posting.

---

## 5. Complete 15-Repository RBAC & Live Membership Coverage Matrix (`AUD-01`)

| # | Repository | Centralized Guard (`ActorAuthorizationGuard`) | Live DB Membership & Active User | Tenant Isolation (`companyId`) |
|---|---|---|---|---|
| 1 | `LedgerRepository` | Enforced on all mutating paths | Verified | Verified |
| 2 | `CommercialRepository` | Enforced on all mutating paths | Verified | Verified |
| 3 | `AdvancedAccountingRepository` | Enforced on all mutating paths | Verified | Verified |
| 4 | `PosAndTradeRepository` | Enforced on all mutating paths | Verified | Verified |
| 5 | `HrAndGovernanceRepository` | Enforced + live DB checker reload in `decideApprovalRequest` | Verified | Verified |
| 6 | `InventoryAndGovernanceRepository` | Enforced on all mutating paths | Verified | Verified |
| 7 | `BranchAndRecurringRepository` | Enforced on all mutating paths | Verified | Verified |
| 8 | `RentalLeaseRepository` | Enforced on all mutating paths | Verified | Verified |
| 9 | `ImportStagingRepository` | Enforced on all commit paths | Verified | Verified |
| 10 | `PartyStatementRepository` | Enforced on all mutating paths | Verified | Verified |
| 11 | `CompanyProvisioningRepository` | Enforced (`SETTINGS_MANAGE`, `COA_MANAGE`, PIN+RBAC) | Verified | Verified |
| 12 | `SyncOutboxRepository` | Enforced on `enqueue`, `flushNow`, `clearSyncedHistory` | Verified | Verified |
| 13 | `ThermalPrinterRepository` | Enforced on profile save/delete/print audit | Verified | Verified |
| 14 | `DocumentSequenceRepository` | Enforced on series updates & duplicate overrides | Verified | Verified |
| 15 | `DocumentAttachmentRepository` | Enforced on attachment register/delete | Verified | Verified |

---

## 6. Known Boundaries & Deferred Items (Explicitly Out of Scope for Batch 2)

1. **`AUD-04` (`exchange_rates` Append-Only):** Study completed at `docs/v2_migration/AUD04_EXCHANGE_RATES_APPEND_ONLY_STUDY.md`; awaits independent owner decision before touching `MizanDatabase.kt` or Room schema.
2. **Treasury `allowNegativeBalance` Policy Flag (`AUD-07`):** Because `treasury_accounts` in frozen Room v8 has no `allowNegativeBalance` column, Batch 2 enforces strict fail-closed non-negative balances on all treasury disbursements (zero overdrafts permitted); any configurable overdraft allowance requires a future schema decision.
3. **`AUD-08` (`firestore.rules`), `AUD-09` (`minorUnitScale` / `QTY_SCALE`), `AUD-10` (`libs.firebase.ai`), `TD-06` (Offline-First vs Online-Only):** Intentionally untouched per Batch 2 mandate.
4. **Device / Streaming Emulator Verification:** `NOT VERIFIED` (no ADB/emulator in build container).
5. **Cloud PostgreSQL / Hono Backend Integration:** `NOT VERIFIED` (scheduled for Batch 3).
