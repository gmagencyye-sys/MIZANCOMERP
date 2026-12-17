# AUD-04 Technical Study — Append-Only Protection for `exchange_rates` under Room v8 Freeze

**Document ID:** `AUD04-STUDY-2026-12`  
**Status:** STUDY ONLY — NO CODE, SCHEMA, MIGRATION, OR TRIGGER CHANGES APPLIED IN BATCH 2  
**Architectural Reference:** `ADR-023`, `CON-01..CON-15`, `MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`  
**Protected Baseline:** `MizanDatabase` version `8` (`app/schemas/com.example.data.local.MizanDatabase/8.json`, `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3`, 63 tables)

---

## 1. Problem Statement (`AUD-04`)

In `MizanDatabase.kt` (`installIntegrityTriggers`, lines 757–894), SQLite engine-level `BEFORE UPDATE` and `BEFORE DELETE` immutability triggers currently protect:
- `journal_entries` (`trg_journal_entries_no_update`, `trg_journal_entries_no_delete`)
- `postings` (`trg_postings_no_update`, `trg_postings_no_delete`, `trg_postings_non_zero`)
- `audit_logs` (`trg_audit_logs_no_update`, `trg_audit_logs_no_delete`)
- `currencies` (`trg_currencies_lock_scale_after_posting`, `trg_currencies_lock_is_base_after_any_posting`)
- `companies` (`trg_companies_lock_base_currency_after_posting`)
- `ledger_accounts` (`trg_ledger_accounts_lock_after_posting`)
- `fiscal_periods` (`trg_fiscal_periods_no_shrink_with_entries`, `trg_fiscal_periods_no_unlock_locked`)

However, **`exchange_rates`** (`ExchangeRateEntity`, table `exchange_rates`) currently has **no SQLite engine-level `BEFORE UPDATE` or `BEFORE DELETE` trigger**.

Under the MIZAN Accounting Invariants (`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md` & `AGENTS.md`), historical FX rates are append-only revisions:
- Each rate change creates a new immutable revision (`revision = maxRevision + 1`, unique index `(companyId, fromCurrency, toCurrency, effectiveDate, revision)`).
- Historical exchange rate revisions must never be overwritten or deleted so historical multi-currency ledger conversions and audit trails remain 100% reproducible.

### Current Codebase State (Verified in Batch 1 & Batch 2)
1. **Application Layer (`LedgerDao.kt` & `LedgerRepository.kt`):**
   - `LedgerDao.insertExchangeRate` uses `@Insert(onConflict = OnConflictStrategy.ABORT)` — it never silently replaces an existing revision.
   - `LedgerDao` has **no `@Update` or `@Delete` methods** for `ExchangeRateEntity`.
   - `LedgerRepository.addExchangeRateRevision(...)` (hardened in Batch 2 with `ActorAuthorizationGuard.requireAuthorizedActor(..., SETTINGS_MANAGE)` + `AuditLogEntity`) strictly computes `nextRev = getMaxExchangeRateRevision(...) + 1` and inserts a new row.
2. **Database Engine Layer (`MizanDatabase.kt`):**
   - No `trg_exchange_rates_no_update` or `trg_exchange_rates_no_delete` trigger exists yet in `installIntegrityTriggers(db)`.
   - Therefore, while no application repository currently mutates or deletes `exchange_rates`, a direct SQLite write, future DAO mistake, or backup/sync bug could still mutate or delete rows in `exchange_rates` without the SQLite engine rejecting it.

---

## 2. Why `AUD-04` Was Explicitly Held as Study-Only in Batch 2

1. **Strict Room v8 Freeze Rule:** Batch 2 authorization explicitly froze `MizanDatabase` version 8, `8.json`, all Room `@Entity` definitions, migrations, and triggers installed by `MizanDatabase.kt` until an independent owner decision evaluates schema/trigger impact.
2. **Trigger & Migration Compatibility Verification Needed:**
   - Although Room's `identityHash` (`a1d6dc6388c58bf16c170de1c4e3c6c3`) hashes tables, columns, primary keys, foreign keys, and indices (and does **not** include custom SQLite `CREATE TRIGGER` statements installed inside `RoomDatabase.Callback.onOpen` / `installIntegrityTriggers`), modifying `MizanDatabase.kt` triggers changes runtime database behavior for **all** existing devices on next `onOpen` without a version bump.
   - Specifically, we must verify whether any existing flow (cloud sync pull, portable backup restore, demo reset, or future migration) executes `INSERT OR REPLACE` / `UPDATE` / `DELETE` on `exchange_rates`.

### Findings from Codebase Scan of `exchange_rates` Write Sites
| Write Site | Operation | Compatible with `BEFORE UPDATE`/`BEFORE DELETE` Trigger? |
|---|---|---|
| `LedgerDao.insertExchangeRate` | `@Insert(onConflict = OnConflictStrategy.ABORT)` | **YES** (pure `INSERT`, never fires `UPDATE`/`DELETE`) |
| `MizanDemoSeeder` | `ledgerDao.insertExchangeRate` | **YES** |
| `CompanyProvisioningRepository` | `ledgerDao.insertExchangeRate` | **YES** |
| `PortableBackupManager` | Restores by replacing the SQLite file atomically before opening Room | **YES** |
| `CloudSyncRepository` | Currently pulls/pushes workspace metadata, invoices, vouchers, journal entries; does NOT issue `UPDATE`/`DELETE` on `exchange_rates` | **YES** (verify any future pull uses `INSERT OR IGNORE` / `ABORT` on `(companyId, fromCurrency, toCurrency, effectiveDate, revision)`) |

---

## 3. Architectural Options Comparison

### Option A — Add `BEFORE UPDATE` & `BEFORE DELETE` Triggers in `MizanDatabase.installIntegrityTriggers(db)` WITHOUT Room v9 Bump
- **Implementation:** Add two `CREATE TRIGGER IF NOT EXISTS` statements inside `MizanDatabase.installIntegrityTriggers(db)`:
  - `trg_exchange_rates_no_update`: `BEFORE UPDATE ON exchange_rates BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: exchange_rates cannot be updated'); END;`
  - `trg_exchange_rates_no_delete`: `BEFORE DELETE ON exchange_rates BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: exchange_rates cannot be deleted'); END;`
- **Schema Impact:**
  - `MizanDatabase` stays `version = 8`.
  - `8.json` and `identityHash` (`a1d6dc6388c58bf16c170de1c4e3c6c3`) remain **100% unchanged**.
  - Existing devices receive the trigger automatically on next `onOpen` (identical to how `installIntegrityTriggers` already enforces `journal_entries`, `postings`, and `audit_logs` immutability).
- **Pros:** Immediate DB-engine protection on Android without touching Room v8 schema or writing a new migration; zero data migration risk; 100% testable via Robolectric Room unit tests.
- **Cons / Risks:**
  - Modifies `MizanDatabase.kt` (explicitly frozen in Batch 2).
  - Any future sync/import path must strictly use `INSERT OR IGNORE` (never `INSERT OR REPLACE`, because SQLite implements `REPLACE` via internal `DELETE` + `INSERT`, which would fire `BEFORE DELETE`!).
  - Must verify no cascading delete on `companies` tries to delete `exchange_rates` (verified: `ExchangeRateEntity` has no `ON DELETE CASCADE` foreign key).

### Option B — Defer to Formal Room v9 Schema & Migration (`MIGRATION_8_9`) Bundle
- **Implementation:** Bundle `AUD-04` triggers together with other deferred Room v9 structural items (e.g., configurable `allowNegativeBalance` / `overdraftLimitMinor` on `treasury_accounts`, dedicated `requestHash` columns on `stock_movements` / `fixed_assets` / `depreciation_runs`, and `is_archived` / `exchange_rates` constraints) into a single owner-approved **Room v9** migration release.
- **Schema Impact:** Bumps `MizanDatabase` to `version = 9`, generates `9.json`, writes & tests `MIGRATION_8_9` with Room `MigrationTestHelper` + Robolectric.
- **Pros:** Clean single versioned schema transition with explicit migration audit trail; keeps `MizanDatabase.kt` completely untouched during Room v8 freeze.
- **Cons / Risks:** Leaves Android SQLite `exchange_rates` without engine-level trigger protection until Room v9 is approved (mitigated in the interim because `LedgerDao` exposes no `@Update`/`@Delete` on `exchange_rates` and `LedgerRepository.addExchangeRateRevision` is RBAC-gated + audited).

### Option C — PostgreSQL Cloud Ledger Authority Only (No Android SQLite Trigger)
- **Implementation:** Enforce `exchange_rates` append-only strictly via PostgreSQL triggers/permissions in the unified ADR-023 backend (`packages/db` + Neon PostgreSQL), relying on DAO discipline on Android.
- **Pros:** Zero changes to Android `MizanDatabase.kt`.
- **Cons / Risks:** Does **not** protect offline-first / Local-mode Android companies against accidental future DAO mutations on-device. Insufficient as a standalone defense-in-depth control for Android Local mode.

---

## 4. Recommendation & Owner Decision Gate

| Criterion | Option A (Runtime Trigger on v8) | Option B (Bundle into Room v9) | Option C (PostgreSQL Only) |
|---|---|---|---|
| Preserves `8.json` & `identityHash` | Yes (100% unchanged) | No (creates `9.json`) | Yes |
| Protects Android Local Mode at SQLite Engine | Yes | Yes (after v9) | No |
| Migration Risk to Existing User Data | Very Low (no DDL table rewrite) | Medium (requires full `MIGRATION_8_9` matrix test) | None |
| Respects Current Room v8 Freeze | Requires narrow exception to touch `MizanDatabase.kt` | Fully respects v8 freeze | Fully respects v8 freeze |

### Engineering Recommendation
1. **PostgreSQL Backend (Mandatory under ADR-023):** Implement `BEFORE UPDATE` and `BEFORE DELETE` PostgreSQL triggers on `exchange_rates` in the authoritative cloud database migration track regardless of Android choice.
2. **Android Local SQLite (Requires Independent Owner Approval):**
   - **Recommended Path:** **Option A** as a focused follow-up micro-batch (or bundled into **Option B / Room v9** if the owner prefers zero edits to `MizanDatabase.kt` until Room v9 is formally opened alongside `treasury_accounts.allowNegativeBalance` and dedicated `requestHash` columns).
   - **Mandatory Pre-Condition if Option A or B is Approved:** Add Robolectric acceptance tests verifying:
     1. Direct SQL `UPDATE exchange_rates SET rate = '999'` fails with `APPEND_ONLY_VIOLATION`.
     2. Direct SQL `DELETE FROM exchange_rates` fails with `APPEND_ONLY_VIOLATION`.
     3. `LedgerRepository.addExchangeRateRevision(...)` continues to append `revision + 1` cleanly.
     4. `8.json` SHA-256 remains identical (under Option A) or `MIGRATION_8_9` passes end-to-end upgrade test (under Option B).

---

## 5. Batch 2 Verification Status
- `MizanDatabase.kt`: **UNCHANGED** in Batch 2.
- `app/schemas/com.example.data.local.MizanDatabase/8.json`: **UNCHANGED** in Batch 2.
- **Decision Required from Project Owner:** Approve **Option A** (add triggers in `installIntegrityTriggers` while keeping Room v8), **Option B** (bundle into future Room v9), or **Option C** (PostgreSQL-only).
