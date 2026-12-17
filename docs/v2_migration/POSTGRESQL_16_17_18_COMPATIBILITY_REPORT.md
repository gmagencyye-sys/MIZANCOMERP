# MIZAN ERP — PostgreSQL `16 / 17 / 18` Compatibility Assessment Report (Batch 3)

- **Document ID:** `PG-COMPAT-BATCH3-2026-12-13`
- **Architectural Reference:** `ADR-023`, `CON-01..CON-15`, `POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md`
- **Assessment Scope:** Compatibility of MIZAN Forward-Only SQL migrations (`backend-core/src/db/migrations/0001..0005`), Drizzle ORM `0.41.x`, Node `pg` driver `8.14.x`, Google Cloud SQL for PostgreSQL, and CI execution environments across **PostgreSQL 16, 17, and 18**.
- **Live PostgreSQL Execution Status in This Container:** **`NOT VERIFIED`** (no `psql`/`postgres`/`docker` daemon in Android build container; live execution & adversarial RLS verification are gated for **Batch 4** in an isolated PostgreSQL CI/Web environment).

---

## 1. Feature-by-Feature SQL & Engine Compatibility Matrix

| SQL / Security Feature Used in MIZAN | Minimum PG Version | PostgreSQL 16 (LTS) | PostgreSQL 17 | PostgreSQL 18 | Notes / Caveats |
|---|---|---|---|---|---|
| `CREATE ROLE ... NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` | PG 9.5+ | Supported | Supported | Supported | Required by `CON-09` three-role model (`mizan_owner`, `mizan_internal`, `mizan_app`). |
| `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` | PG 9.5+ | Supported | Supported | Supported | Enforced on all 23 tenant-scoped tables in migration `0005`. |
| `CREATE VIEW ... WITH (security_invoker = true)` | **PG 15+** | Supported | Supported | Supported | Critical so `v_trial_balance` evaluates RLS under invoking role `mizan_app`, never view owner. |
| `CREATE EXTENSION btree_gist` + `EXCLUDE USING gist (accounting_entity_id WITH =, daterange(...) WITH &&)` | PG 9.2+ | Supported | Supported | Supported | Prevents overlapping fiscal periods per accounting entity (`0002`). |
| `XID8` + `pg_current_xact_id()` (`posted_txid`) | **PG 13+** | Supported | Supported | Supported | 64-bit wraparound-free transaction ID ordering on `journal_entries`. |
| `CREATE CONSTRAINT TRIGGER ... AFTER INSERT DEFERRABLE INITIALLY DEFERRED` | PG 9.0+ | Supported | Supported | Supported | Enforces double-entry balance per currency and base currency at `COMMIT`. |
| `BEFORE TRUNCATE ... FOR EACH STATEMENT` triggers | PG 8.4+ | Supported | Supported | Supported | Paired with `REVOKE TRUNCATE ... FROM PUBLIC, mizan_app` on append-only tables. |
| `SECURITY DEFINER SET search_path = pg_catalog, pg_temp` | PG 8.3+ | Supported | Supported | Supported | Blocks search-path hijacking on all privileged trigger functions. |
| `gen_random_uuid()` (`pgcrypto` / built-in PG 13+) | PG 13+ | Supported | Supported | Supported | Built-in since PG 13; `pgcrypto` retained safely with `IF NOT EXISTS`. |
| `NUMERIC(18,6)` & `BIGINT` (`-2^63..2^63-1`) | All | Supported | Supported | Supported | Zero `FLOAT`/`REAL`/`DOUBLE PRECISION` columns anywhere. |

---

## 2. Driver, ORM & Managed Infrastructure Compatibility Matrix

| Component | Version in `backend-core` | PostgreSQL 16 | PostgreSQL 17 | PostgreSQL 18 | Assessment |
|---|---|---|---|---|---|
| `drizzle-orm` | `^0.45.4` | Stable / Verified | Stable / Verified | Forward-compatible (minor DDL introspect lag risk on brand-new PG 18 catalog changes) | PG 16 & PG 17 have mature production parity with Drizzle ORM. |
| `pg` (node-postgres) | `^8.14.1` | Stable / Verified | Stable / Verified | Compatible (wire protocol v3) | Fully supports `set_config(..., true)` transaction-local RLS context & parameterized queries. |
| Google Cloud SQL for PostgreSQL | Managed (`CON-06` deferred) | GA / Long-Term Support | GA | Newer / rollout-dependent by region | **PG 16 / PG 17** guaranteed GA across all Cloud SQL regions with `btree_gist` & `pgcrypto` allowed. |
| GitHub Actions / Docker CI (`postgres:<ver>-alpine`) | Batch 4 CI Gate | Official GA (`postgres:16-alpine`) | Official GA (`postgres:17-alpine`) | Official (`postgres:18-alpine`) | Easy to matrix-test both `16` and `17` (and optional `18`) in Batch 4 CI! |

---

## 3. Evidence-Based Recommendation for Batch 4

1. **Primary Target Baseline for Batch 4 & Cloud SQL:** Pin **PostgreSQL 17** (with **PostgreSQL 16** secondary LTS compatibility) as the primary verified baseline for Batch 4 live integration & adversarial RLS testing.
2. **Forward Compatibility with PostgreSQL 18:** Keep migrations `0001..0005` 100% standard SQL (avoid deprecated catalog assumptions or PG-18-only syntax) so upgrading to PostgreSQL 18 requires zero schema rewrites once Cloud SQL GA and `drizzle-kit` full support are confirmed in CI.
3. **Mandatory Live Verification Gate (Batch 4):** All items above remain **`CODE PRESENT / STATIC AUDIT VERIFIED`** in Batch 3 and will advance to **`INTEGRATION VERIFIED / SECURITY VERIFIED`** ONLY after executing `0001..0005` and the 9 adversarial `mizan_app` (`NOBYPASSRLS`) tests against a live PostgreSQL instance in Batch 4.
