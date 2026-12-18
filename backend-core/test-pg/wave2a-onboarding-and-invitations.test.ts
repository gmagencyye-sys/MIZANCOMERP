import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { computeCanonicalRequestHash } from "../src/contracts/canonical-hash.js";
import {
  DEFAULT_MIGRATIONS_DIR,
  listMigrationFiles,
  runForwardOnlyMigrations,
  type SqlExecutor,
} from "../src/db/pg-migrator.js";
import {
  createNodePgRunner,
  createPgMembershipStore,
  createPgPersistencePort,
  createSingleExecutorPgRunner,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import { CANONICAL_PERMISSIONS_187 } from "../src/security/permissions.js";
import type { TokenVerifier, VerifiedTokenClaims } from "../src/security/trusted-context.js";

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  close(): Promise<void>;
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_w2a_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
    const maintUrl = new URL(dbUrl);
    maintUrl.pathname = "/postgres";
    const maintPool = new Pool({ connectionString: maintUrl.toString(), max: 2 });
    await maintPool.query(`
      DO $$
      BEGIN
        BEGIN CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        BEGIN CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        BEGIN CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
      END $$;
    `);
    await maintPool.query(`CREATE DATABASE ${tempDbName}`);
    parsed.pathname = `/${tempDbName}`;
    const pool = new Pool({ connectionString: parsed.toString(), max: 10 });
    const runner = createNodePgRunner(pool);
    const adminExec: SqlExecutor = {
      async query(text, params) {
        const res = await pool.query(text, params ? [...params] : undefined);
        return { rows: res.rows, rowCount: res.rowCount };
      },
      async exec(sql) {
        await pool.query(sql);
      },
    };
    return {
      mode: "tcp-pg-pool",
      adminExec,
      runner,
      async close() {
        await pool.end();
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const r = await maintPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [tempDbName]
          );
          if ((r.rows[0]?.cnt ?? 0) === 0) break;
          await new Promise((res) => setTimeout(res, 50));
        }
        try {
          await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`);
        } finally {
          await maintPool.end();
        }
      },
    };
  }

  const pglite = new PGlite({ extensions: { btree_gist } });
  await pglite.waitReady;
  const adminExec: SqlExecutor = {
    async query(text, params) {
      const res = await pglite.query(text, params ? [...params] : undefined);
      return { rows: res.rows as readonly never[], rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql) {
      await pglite.exec(sql);
    },
  };
  await adminExec.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_owner') THEN
        CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_internal') THEN
        CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_app') THEN
        CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
    END $$;
  `);

  return {
    mode: "embedded-pglite",
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pglite.close();
    },
  };
}

function createMapTokenVerifier(claimsMap: Record<string, VerifiedTokenClaims>): TokenVerifier {
  return {
    async verifyBearerToken(token: string) {
      const hit = claimsMap[token];
      if (!hit) {
        throw new Error("UNKNOWN_TEST_TOKEN");
      }
      return hit;
    },
  };
}

async function reqJson(
  app: ReturnType<typeof createMizanBackendApp>,
  method: "GET" | "POST" | "PATCH",
  path: string,
  token: string,
  options?: {
    body?: Record<string, unknown>;
    idempotencyKey?: string;
    requestHash?: string;
  }
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (options?.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  if (options?.requestHash) {
    headers["X-Request-Hash"] = options.requestHash;
  }
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await app.request(path, {
    method,
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe("Wave 2A — Self-Registration, 3-Mode Onboarding & Team Invitations (PostgreSQL Suite)", () => {
  it("supports clean 0001..0021, legacy 0001..0016 -> 0017 -> 0018..0021 cleanup, strict mizan_app grants, and 121 FORCE RLS tables", async () => {
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187, "Permission count must remain strictly 187");

    const db = await createIsolatedDb("mig");
    const preDir17 = mkdtempSync(join(tmpdir(), "mizan-pre-0017-"));
    const preDir18 = mkdtempSync(join(tmpdir(), "mizan-pre-0018-"));
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      assert.equal(allFiles.length, 21);
      const pre0017Files = allFiles.filter((f) => f < "0017_");
      const pre0018Files = allFiles.filter((f) => f < "0018_");
      assert.equal(pre0017Files.length, 16);
      assert.equal(pre0018Files.length, 17);
      for (const f of pre0017Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(preDir17, f));
      }
      for (const f of pre0018Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(preDir18, f));
      }

      const preRes = await runForwardOnlyMigrations(db.adminExec, preDir17);
      assert.equal(preRes.length, 16);

      // Seed a legacy 0008 workspace_invitations row BEFORE 0017 runs
      const pId = randomUUID();
      const wsId = randomUUID();
      const aeId = randomUUID();
      const legacyInvId = randomUUID();

      await db.adminExec.query(
        `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
         VALUES ($1, 'fb-legacy-owner', 'legacy_owner', 'Legacy Owner', 'legacy@mizan.test', 'active')`,
        [pId]
      );
      await db.adminExec.query(
        `INSERT INTO public.workspaces (id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
         VALUES ($1, 'organization', 'Legacy WS', $2, 'Legacy Owner', $2, 'Legacy Owner')`,
        [wsId, pId]
      );
      await db.adminExec.query(
        `INSERT INTO public.accounting_entities (id, workspace_id, entity_type, display_name, setup_state, base_currency_code, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
         VALUES ($1, $2, 'business', 'Legacy AE', 'configured', 'USD', $3, 'Legacy Owner', $3, 'Legacy Owner')`,
        [aeId, wsId, pId]
      );
      await db.adminExec.query(
        `INSERT INTO public.workspace_invitations (id, accounting_entity_id, invited_email, role_code, status, invited_by_user_id, expires_at_utc)
         VALUES ($1, $2, '  Mixed.Case@Mizan.Test ', 'accountant', 'pending', $3, now() + interval '3 days')`,
        [legacyInvId, aeId, pId]
      );

      // Upgrade 0016 -> 0017 (legacy row gets normalized and assigned md5||md5 placeholder token_hash)
      const up17Res = await runForwardOnlyMigrations(db.adminExec, preDir18);
      assert.equal(up17Res.length, 17);
      assert.ok(up17Res.slice(0, 16).every((r) => r.newlyApplied === false));
      assert.equal(up17Res[16]?.filename, "0017_wave2a_onboarding_and_invitations.sql");
      assert.equal(up17Res[16]?.newlyApplied, true);

      // Upgrade 0017 -> 0021 (expires legacy 0008 placeholder invite, applies 0018..0021)
      const up18Res = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(up18Res.length, 21);
      assert.ok(up18Res.slice(0, 17).every((r) => r.newlyApplied === false));
      assert.equal(up18Res[17]?.filename, "0018_wave2a_invitation_legacy_cleanup.sql");
      assert.equal(up18Res[17]?.newlyApplied, true);
      assert.equal(up18Res[18]?.filename, "0019_wave2b_barcodes_batches_notifications.sql");
      assert.equal(up18Res[18]?.newlyApplied, true);
      assert.equal(up18Res[19]?.filename, "0020_wave2b_contract_alignment.sql");
      assert.equal(up18Res[19]?.newlyApplied, true);
      assert.equal(up18Res[20]?.filename, "0021_wave2b_historical_category_reconciliation.sql");
      assert.equal(up18Res[20]?.newlyApplied, true);

      // Idempotent re-run
      const idempRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idempRes.length, 21);
      assert.ok(idempRes.every((r) => r.newlyApplied === false));

      // Verify legacy invitation is preserved historically but cleanly EXPIRED so it never leaks as actionable
      const invRow = await db.adminExec.query<{
        workspace_id: string;
        invited_email: string;
        status: string;
        invited_by_principal_id: string;
        token_hash: string;
        expires_in_past: boolean;
      }>(
        `SELECT workspace_id, invited_email, status, invited_by_principal_id, token_hash, (expires_at < now()) AS expires_in_past
         FROM public.workspace_invitations
         WHERE id = $1`,
        [legacyInvId]
      );
      assert.equal(invRow.rows[0]?.workspace_id, wsId);
      assert.equal(invRow.rows[0]?.invited_email, "mixed.case@mizan.test");
      assert.equal(invRow.rows[0]?.status, "EXPIRED");
      assert.equal(invRow.rows[0]?.expires_in_past, true);
      assert.equal(invRow.rows[0]?.invited_by_principal_id, pId);
      assert.match(invRow.rows[0]?.token_hash ?? "", /^[a-f0-9]{64}$/);

      // Legacy expired invitation does NOT appear in /me/workspaces pending_invitations
      const legacyInviteeRes = await db.runner.withTransaction(async (tx) => {
        await tx.query("SET LOCAL ROLE mizan_app");
        await tx.query("SELECT set_config('app.firebase_uid', 'uid-legacy-mixed', true)");
        await tx.query("SELECT set_config('app.verified_email', 'mixed.case@mizan.test', true)");
        return tx.query<{ payload: { pending_invitations: unknown[] } }>(
          "SELECT public.fn_wave2a_list_user_workspaces_and_invites('uid-legacy-mixed', 'mixed.case@mizan.test') AS payload"
        );
      });
      assert.deepEqual(legacyInviteeRes.rows[0]?.payload.pending_invitations, []);

      // Verify strict EXECUTE grants on all 4 Wave 2A definer functions: mizan_app=true, public=false, mizan_internal=false
      const fnSigs = [
        "public.fn_wave2a_upsert_principal(text, text, text, text)",
        "public.fn_wave2a_list_user_workspaces_and_invites(text, text)",
        "public.fn_wave2a_accept_invitation(text, text, text, text, text)",
        "public.fn_wave2a_sync_workspace_membership(uuid, uuid)",
      ];
      for (const sig of fnSigs) {
        const privRes = await db.adminExec.query<{
          public_can_exec: boolean;
          internal_can_exec: boolean;
          app_can_exec: boolean;
        }>(
          `SELECT
             has_function_privilege('public', $1, 'EXECUTE') AS public_can_exec,
             has_function_privilege('mizan_internal', $1, 'EXECUTE') AS internal_can_exec,
             has_function_privilege('mizan_app', $1, 'EXECUTE') AS app_can_exec`,
          [sig]
        );
        assert.equal(privRes.rows[0]?.public_can_exec, false, `PUBLIC must NOT execute ${sig}`);
        assert.equal(privRes.rows[0]?.internal_can_exec, false, `mizan_internal must NOT execute ${sig}`);
        assert.equal(privRes.rows[0]?.app_can_exec, true, `mizan_app MUST execute ${sig}`);
      }

      // Verify ENABLE + FORCE RLS on workspace_invitations & onboarding_idempotency_records and total 118 FORCE RLS tables
      const rlsRows = await db.adminExec.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('workspace_invitations', 'onboarding_idempotency_records')
         ORDER BY c.relname`
      );
      assert.equal(rlsRows.rows.length, 2);
      for (const r of rlsRows.rows) {
        assert.equal(r.relrowsecurity, true);
        assert.equal(r.relforcerowsecurity, true);
      }

      const rlsCount = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = true AND c.relforcerowsecurity = true`
      );
      assert.equal(rlsCount.rows[0]?.cnt, 121, "FORCE RLS table count must remain 121");

      const floats = await db.adminExec.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (data_type ILIKE '%float%' OR data_type ILIKE '%real%' OR data_type ILIKE '%double%')`
      );
      assert.equal(floats.rows.length, 0);
    } finally {
      rmSync(preDir17, { recursive: true, force: true });
      rmSync(preDir18, { recursive: true, force: true });
      await db.close();
    }
  });

  it("executes full 3-mode onboarding, ISO-4217 validation, profile-mode CoA upgrade, invitations, RBAC escalation guards & RLS isolation", async () => {
    const db = await createIsolatedDb("e2e");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21);

      const tokOwnerA = "tok_owner_a_verified_12345";
      const tokInviteeUnverified = "tok_invitee_unverified_123";
      const tokInviteeVerified = "tok_invitee_verified_12345";
      const tokWrongEmail = "tok_wrong_email_verified_12";
      const tokTenantB = "tok_tenant_b_verified_1234";
      const tokAnon = "tok_anon_invalid_999999999";

      const verifier = createMapTokenVerifier({
        [tokOwnerA]: {
          firebaseUid: "uid-owner-a",
          email: "Owner.Alpha@Mizan.Test",
          emailVerified: true,
          signInProvider: "password",
        },
        [tokInviteeUnverified]: {
          firebaseUid: "uid-invitee-1",
          email: "accountant.new@mizan.test",
          emailVerified: false,
          signInProvider: "password",
        },
        [tokInviteeVerified]: {
          firebaseUid: "uid-invitee-1",
          email: "Accountant.New@Mizan.Test",
          emailVerified: true,
          signInProvider: "password",
        },
        [tokWrongEmail]: {
          firebaseUid: "uid-wrong-email",
          email: "stranger@mizan.test",
          emailVerified: true,
          signInProvider: "password",
        },
        [tokTenantB]: {
          firebaseUid: "uid-tenant-b",
          email: "owner.beta@mizan.test",
          emailVerified: true,
          signInProvider: "google.com",
        },
        [tokAnon]: {
          firebaseUid: "uid-anon-1",
          email: "",
          emailVerified: false,
          signInProvider: "anonymous",
        },
      });

      const app = createMizanBackendApp({
        tokenVerifier: verifier,
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        clock: { nowUtcIso: () => "2026-06-15T10:00:00.000Z" },
      });

      // 1. Anonymous user rejected (401) & brand-new user gets requires_onboarding=true without creating principal row
      const anonMe = await reqJson(app, "GET", "/api/v1/me/workspaces", tokAnon);
      assert.equal(anonMe.status, 401);

      const newUserMe = await reqJson(app, "GET", "/api/v1/me/workspaces", tokOwnerA);
      assert.equal(newUserMe.status, 200);
      const newUserData = newUserMe.json["data"] as Record<string, unknown>;
      assert.equal(newUserData["requires_onboarding"], true);
      assert.equal(newUserData["principal"], null);
      assert.deepEqual(newUserData["workspaces"], []);

      const principalCountAfterMe = await db.adminExec.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.principals WHERE firebase_uid = 'uid-owner-a'"
      );
      assert.equal(principalCountAfterMe.rows[0]?.cnt, 0, "GET /me/workspaces must NOT prematurely create a principal");

      // 2. Reject invalid currency & country_code without legal_name & spoofed attribution
      const fakeCurrRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-bad-curr-01",
        body: {
          entity_name: "Bad Currency Co",
          entity_profile_mode: "PERSONAL",
          base_currency_code: "FAK",
        },
      });
      assert.equal(fakeCurrRes.status, 422);

      const countryNoLegalRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-bad-country-01",
        body: {
          entity_name: "No Legal Name",
          entity_profile_mode: "ENTERPRISE",
          base_currency_code: "USD",
          country_code: "YE",
        },
      });
      assert.equal(countryNoLegalRes.status, 422);

      const spoofAttrRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-spoof-attr-01",
        body: {
          entity_name: "Spoof Entity",
          entity_profile_mode: "PERSONAL",
          base_currency_code: "USD",
          created_by_user_id: randomUUID(),
        },
      });
      assert.equal(spoofAttrRes.status, 422);

      const taxNoLegalRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-bad-tax-no-legal-01",
        body: {
          entity_name: "No Legal Tax",
          entity_profile_mode: "ENTERPRISE",
          base_currency_code: "USD",
          tax_number: "300012345600003",
        },
      });
      assert.equal(taxNoLegalRes.status, 422);

      // 3. Bootstrap Mode 1: PERSONAL with 0-decimal JPY (zero legal entity, 12 CoA accounts)
      const personalPayload = {
        entity_name: "Amina Personal Ledger",
        entity_profile_mode: "PERSONAL",
        base_currency_code: "JPY",
        entity_timezone: "Asia/Tokyo",
      };
      const personalHash = computeCanonicalRequestHash({
        method: "POST",
        path: "/api/v1/onboarding/bootstrap",
        accountingEntityId: "GLOBAL_ONBOARDING",
        payload: personalPayload,
      }).requestHash;

      const onbPersonal = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-personal-jpy-01",
        requestHash: personalHash,
        body: personalPayload,
      });
      assert.equal(onbPersonal.status, 201);
      const onbPersonalData = onbPersonal.json["data"] as Record<string, unknown>;
      const personalAe = onbPersonalData["accounting_entity"] as Record<string, unknown>;
      const personalWs = onbPersonalData["workspace"] as Record<string, unknown>;
      const personalAeId = String(personalAe["id"]);
      const wsAId = String(personalWs["id"]);
      assert.equal(personalAe["entity_profile_mode"], "PERSONAL");
      assert.equal(personalAe["entity_type"], "personal");
      assert.equal(personalAe["entity_name"], "Amina Personal Ledger");
      assert.equal(personalAe["display_name"], "Amina Personal Ledger");
      assert.equal(personalAe["base_currency_code"], "JPY");
      assert.equal(personalAe["base_currency_minor_unit_scale"], 0);
      assert.equal(onbPersonalData["legal_entity_id"], null);
      assert.equal(onbPersonalData["tax_number"], null);
      assert.equal(onbPersonalData["coa_accounts_created"], 12);
      assert.equal(onbPersonalData["fiscal_periods_created"], 12);

      // Idempotency replay -> 200; modified payload with same key -> 409 IDEMPOTENCY_CONFLICT
      const replayPersonal = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-personal-jpy-01",
        body: personalPayload,
      });
      assert.equal(replayPersonal.status, 200);
      assert.equal((replayPersonal.json["data"] as Record<string, unknown>)["replayed"], true);
      assert.equal(
        ((replayPersonal.json["data"] as Record<string, unknown>)["accounting_entity"] as Record<string, unknown>)["id"],
        personalAeId
      );

      const conflictPersonal = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-personal-jpy-01",
        body: { ...personalPayload, entity_name: "Tampered Name" },
      });
      assert.equal(conflictPersonal.status, 409);
      assert.equal((conflictPersonal.json["error"] as Record<string, unknown>)["code"], "IDEMPOTENCY_CONFLICT");

      // 4. Bootstrap Mode 2: SMALL_BUSINESS in same owned workspace_id with 3-decimal KWD
      const smallBizRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-smallbiz-kwd-01",
        body: {
          workspace_id: wsAId,
          entity_name: "Kuwait Retail SMB",
          entity_profile_mode: "SMALL_BUSINESS",
          base_currency_code: "KWD",
          entity_timezone: "Asia/Kuwait",
        },
      });
      assert.equal(smallBizRes.status, 201);
      const sbData = smallBizRes.json["data"] as Record<string, unknown>;
      const sbAe = sbData["accounting_entity"] as Record<string, unknown>;
      assert.equal(sbAe["workspace_id"], wsAId);
      assert.equal(sbAe["base_currency_code"], "KWD");
      assert.equal(sbAe["base_currency_minor_unit_scale"], 3);
      assert.equal(sbData["coa_accounts_created"], 25);

      // Verify /context works immediately on bootstrapped entity!
      const ctxCheck = await reqJson(app, "GET", `/api/v1/entities/${String(sbAe["id"])}/context`, tokOwnerA);
      assert.equal(ctxCheck.status, 200);
      const ctxCheckData = ctxCheck.json["data"] as Record<string, unknown>;
      assert.equal((ctxCheckData["base_currency"] as Record<string, unknown>)["code"], "KWD");
      assert.equal((ctxCheckData["base_currency"] as Record<string, unknown>)["minor_unit_scale"], 3);

      // 5. Bootstrap Mode 3: ENTERPRISE for Tenant B with YER (2 decimals) & optional legal_entity + optional tax_number (zero fabricated registration_number)
      const entBRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokTenantB, {
        idempotencyKey: "onb-enterprise-yer-b1",
        body: {
          workspace_name: "Beta Holding",
          entity_name: "Beta Trading Yemen",
          entity_profile_mode: "ENTERPRISE",
          base_currency_code: "YER",
          entity_timezone: "Asia/Aden",
          legal_name: "Beta Trading Co Ltd",
          country_code: "YE",
          tax_number: "YE-TAX-998877",
        },
      });
      assert.equal(entBRes.status, 201);
      const entBData = entBRes.json["data"] as Record<string, unknown>;
      const entBAeId = String((entBData["accounting_entity"] as Record<string, unknown>)["id"]);
      assert.equal(entBData["coa_accounts_created"], 34);
      assert.ok(entBData["legal_entity_id"]);
      assert.equal(entBData["tax_number"], "YE-TAX-998877");

      const leRow = await db.adminExec.query<{
        legal_name: string;
        country_code: string;
        registration_number: string | null;
        tax_registration_number: string | null;
      }>(
        "SELECT legal_name, country_code, registration_number, tax_registration_number FROM public.legal_entities WHERE id = $1",
        [entBData["legal_entity_id"]]
      );
      assert.equal(leRow.rows[0]?.legal_name, "Beta Trading Co Ltd");
      assert.equal(leRow.rows[0]?.country_code, "YE");
      assert.equal(leRow.rows[0]?.registration_number, null, "Must NEVER fabricate registration_number");
      assert.equal(leRow.rows[0]?.tax_registration_number, "YE-TAX-998877");

      // Owner A cannot bootstrap a new AE into Tenant B's workspace (404)
      const crossWsBootstrap = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokOwnerA, {
        idempotencyKey: "onb-cross-ws-attack-1",
        body: {
          workspace_id: String((entBData["workspace"] as Record<string, unknown>)["id"]),
          entity_name: "Hijack AE",
          entity_profile_mode: "PERSONAL",
          base_currency_code: "USD",
        },
      });
      assert.equal(crossWsBootstrap.status, 404);

      // 6. Upgrade Personal AE -> ENTERPRISE mode (additive CoA & posting_maps, zero loss of prior accounts)
      const modeUpgrade = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/profile-mode`,
        tokOwnerA,
        { body: { entity_profile_mode: "ENTERPRISE" } }
      );
      assert.equal(modeUpgrade.status, 200);
      const upgData = modeUpgrade.json["data"] as Record<string, unknown>;
      assert.equal(upgData["previous_profile_mode"], "PERSONAL");
      assert.equal(upgData["entity_profile_mode"], "ENTERPRISE");
      assert.equal(upgData["entity_type"], "business");
      assert.equal(upgData["coa_accounts_added"], 22); // 34 - 12 = 22 missing accounts added idempotently

      // Re-applying ENTERPRISE is idempotent (0 new accounts added)
      const modeIdemp = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/profile-mode`,
        tokOwnerA,
        { body: { entity_profile_mode: "ENTERPRISE" } }
      );
      assert.equal(modeIdemp.status, 200);
      assert.equal((modeIdemp.json["data"] as Record<string, unknown>)["coa_accounts_added"], 0);

      // 7. Team Invitations Lifecycle: create -> replay redaction -> duplicate 409 -> /me/workspaces email_verified gate -> accept
      const invRes = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokOwnerA,
        {
          idempotencyKey: "inv-create-acc-01",
          body: {
            invited_email: "Accountant.New@Mizan.Test",
            role_code: "accountant",
            expires_in_hours: 48,
          },
        }
      );
      assert.equal(invRes.status, 201);
      const invData = invRes.json["data"] as Record<string, unknown>;
      const inviteId = String(invData["id"]);
      const rawInviteToken = String(invData["invite_token"]);
      assert.ok(rawInviteToken.startsWith("mzn_inv_"));
      assert.ok(rawInviteToken.length >= 51, `High-entropy 32-byte invite token must be >= 51 chars, got ${rawInviteToken.length}`);
      assert.equal(invData["token_redacted_on_replay"], false);
      assert.equal(invData["invited_email"], "accountant.new@mizan.test");

      // DB must NEVER store raw invite_token; idempotency_records & audit_logs must NEVER contain rawInviteToken
      const invDb = await db.adminExec.query<{ token_hash: string }>(
        "SELECT token_hash FROM public.workspace_invitations WHERE id = $1",
        [inviteId]
      );
      assert.equal(
        invDb.rows[0]?.token_hash,
        createHash("sha256").update(rawInviteToken, "utf8").digest("hex")
      );
      const idemLeak = await db.adminExec.query<{ response_body: Record<string, unknown> }>(
        "SELECT response_body FROM public.idempotency_records WHERE accounting_entity_id = $1 AND idempotency_key = 'inv-create-acc-01'",
        [personalAeId]
      );
      assert.equal(JSON.stringify(idemLeak.rows[0]?.response_body).includes(rawInviteToken), false);
      const auditLeak = await db.adminExec.query<{ summary: string }>(
        "SELECT summary FROM public.audit_logs WHERE accounting_entity_id = $1",
        [personalAeId]
      );
      assert.equal(auditLeak.rows.some((r) => r.summary.includes(rawInviteToken)), false);

      // Replay returns 200 with invite_token = null & token_redacted_on_replay = true
      const invReplay = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokOwnerA,
        {
          idempotencyKey: "inv-create-acc-01",
          body: {
            invited_email: "Accountant.New@Mizan.Test",
            role_code: "accountant",
            expires_in_hours: 48,
          },
        }
      );
      assert.equal(invReplay.status, 200);
      const invReplayData = invReplay.json["data"] as Record<string, unknown>;
      assert.equal(invReplayData["invite_token"], null);
      assert.equal(invReplayData["token_redacted_on_replay"], true);
      assert.equal(invReplayData["replayed"], true);

      // Duplicate PENDING invitation on same email blocked with 409 CONFLICT
      const dupPending = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokOwnerA,
        {
          idempotencyKey: "inv-create-acc-dup-02",
          body: {
            invited_email: "accountant.new@mizan.test",
            role_code: "operator",
          },
        }
      );
      assert.equal(dupPending.status, 409);
      assert.equal((dupPending.json["error"] as Record<string, unknown>)["details"]?.["conflict_reason"], "DUPLICATE_PENDING_INVITATION");

      // GET /invitations excludes token_hash & invite_token
      const listInv = await reqJson(app, "GET", `/api/v1/entities/${personalAeId}/invitations`, tokOwnerA);
      assert.equal(listInv.status, 200);
      const invListArr = (listInv.json["data"] as Record<string, unknown>)["invitations"] as Array<Record<string, unknown>>;
      assert.equal(invListArr.length, 1);
      assert.equal("token_hash" in invListArr[0]!, false);
      assert.equal("invite_token" in invListArr[0]!, false);

      // Invitee /me/workspaces hides pending_invitations when email_verified=false, shows when email_verified=true
      const unverifiedMe = await reqJson(app, "GET", "/api/v1/me/workspaces", tokInviteeUnverified);
      assert.equal(unverifiedMe.status, 200);
      assert.deepEqual((unverifiedMe.json["data"] as Record<string, unknown>)["pending_invitations"], []);

      const verifiedMe = await reqJson(app, "GET", "/api/v1/me/workspaces", tokInviteeVerified);
      assert.equal(verifiedMe.status, 200);
      const visInvites = (verifiedMe.json["data"] as Record<string, unknown>)["pending_invitations"] as Array<Record<string, unknown>>;
      assert.equal(visInvites.length, 1);
      assert.equal(visInvites[0]?.["id"], inviteId);
      assert.equal("token_hash" in visInvites[0]!, false);

      // Invitee accept with unverified email -> 403; wrong verified email -> 403; verified matching email -> 200
      const acceptUnverified = await reqJson(app, "POST", "/api/v1/invitations/accept", tokInviteeUnverified, {
        body: { invite_token: rawInviteToken },
      });
      assert.equal(acceptUnverified.status, 403);

      const acceptWrong = await reqJson(app, "POST", "/api/v1/invitations/accept", tokWrongEmail, {
        body: { invite_token: rawInviteToken },
      });
      assert.equal(acceptWrong.status, 403);

      const acceptOk = await reqJson(app, "POST", "/api/v1/invitations/accept", tokInviteeVerified, {
        body: { invite_token: rawInviteToken, display_name: "Karim Accountant" },
      });
      assert.equal(acceptOk.status, 200);
      const accData = acceptOk.json["data"] as Record<string, unknown>;
      assert.equal(accData["status"], "ACCEPTED");
      assert.equal(accData["accounting_entity_id"], personalAeId);
      assert.equal(accData["role_code"], "accountant");
      const inviteeMembershipId = String(accData["membership_id"]);

      // Reuse already accepted invite -> 409 INVITATION_ALREADY_ACCEPTED
      const acceptReuse = await reqJson(app, "POST", "/api/v1/invitations/accept", tokInviteeVerified, {
        body: { invite_token: rawInviteToken },
      });
      assert.equal(acceptReuse.status, 409);
      assert.equal((acceptReuse.json["error"] as Record<string, unknown>)["details"]?.["conflict_reason"], "INVITATION_ALREADY_ACCEPTED");

      // Invitee immediately accesses /context on Personal AE and cannot bootstrap second AE into wsA (403 - accountant lacks entity.create)
      const inviteeCtx = await reqJson(app, "GET", `/api/v1/entities/${personalAeId}/context`, tokInviteeVerified);
      assert.equal(inviteeCtx.status, 200);

      const accBootstrapWs = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokInviteeVerified, {
        idempotencyKey: "onb-acc-unauth-ws-1",
        body: {
          workspace_id: wsAId,
          entity_name: "Unauthorized Sub Entity",
          entity_profile_mode: "PERSONAL",
          base_currency_code: "USD",
        },
      });
      assert.equal(accBootstrapWs.status, 403);

      // Revoked and Expired invitation guards
      const revokeTestInv = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokOwnerA,
        {
          idempotencyKey: "inv-revoke-target-01",
          body: { invited_email: "stranger@mizan.test", role_code: "viewer" },
        }
      );
      assert.equal(revokeTestInv.status, 201);
      const revInvId = String((revokeTestInv.json["data"] as Record<string, unknown>)["id"]);
      const revInvToken = String((revokeTestInv.json["data"] as Record<string, unknown>)["invite_token"]);

      const revokeRes = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations/${revInvId}/revoke`,
        tokOwnerA
      );
      assert.equal(revokeRes.status, 200);

      const acceptRevoked = await reqJson(app, "POST", "/api/v1/invitations/accept", tokWrongEmail, {
        body: { invite_token: revInvToken },
      });
      assert.equal(acceptRevoked.status, 409);
      assert.equal((acceptRevoked.json["error"] as Record<string, unknown>)["details"]?.["conflict_reason"], "INVITATION_REVOKED");

      // Expired invitation (force expires_at in DB to past) -> 409 INVITATION_EXPIRED AND persists status='EXPIRED'
      const expInvRes = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokOwnerA,
        {
          idempotencyKey: "inv-expire-target-01",
          body: { invited_email: "stranger@mizan.test", role_code: "operator", expires_in_hours: 1 },
        }
      );
      assert.equal(expInvRes.status, 201);
      const expInvId = String((expInvRes.json["data"] as Record<string, unknown>)["id"]);
      const expInvToken = String((expInvRes.json["data"] as Record<string, unknown>)["invite_token"]);
      await db.adminExec.query(
        "UPDATE public.workspace_invitations SET expires_at = now() - interval '2 hours' WHERE id = $1",
        [expInvId]
      );

      const acceptExpired = await reqJson(app, "POST", "/api/v1/invitations/accept", tokWrongEmail, {
        body: { invite_token: expInvToken },
      });
      assert.equal(acceptExpired.status, 409);
      assert.equal((acceptExpired.json["error"] as Record<string, unknown>)["details"]?.["conflict_reason"], "INVITATION_EXPIRED");
      const expRowAfter = await db.adminExec.query<{ status: string }>(
        "SELECT status FROM public.workspace_invitations WHERE id = $1",
        [expInvId]
      );
      assert.equal(expRowAfter.rows[0]?.status, "EXPIRED");

      // 8. Members List, Last-Active-Owner Guard (409), Admin Anti-Escalation (403) & Live Revocation
      const membersRes = await reqJson(app, "GET", `/api/v1/entities/${personalAeId}/members`, tokOwnerA);
      assert.equal(membersRes.status, 200);
      const membersArr = (membersRes.json["data"] as Record<string, unknown>)["members"] as Array<Record<string, unknown>>;
      assert.equal(membersArr.length, 2);
      const ownerMember = membersArr.find((m) => m["role_code"] === "owner")!;
      const ownerMembershipId = String(ownerMember["membership_id"]);

      // Last active owner demotion & suspension MUST return 409 LAST_ACTIVE_OWNER_PROTECTED
      const demoteLastOwner = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${ownerMembershipId}`,
        tokOwnerA,
        { body: { role_code: "admin" } }
      );
      assert.equal(demoteLastOwner.status, 409);
      assert.equal(
        (demoteLastOwner.json["error"] as Record<string, unknown>)["details"]?.["conflict_reason"],
        "LAST_ACTIVE_OWNER_PROTECTED"
      );

      // Promote accountant -> admin first, verify admin CANNOT promote anyone to owner or touch owner (403)!
      const toAdminRes = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${inviteeMembershipId}`,
        tokOwnerA,
        { body: { role_code: "admin" } }
      );
      assert.equal(toAdminRes.status, 200);

      const adminEscalateSelf = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${inviteeMembershipId}`,
        tokInviteeVerified,
        { body: { role_code: "owner" } }
      );
      assert.equal(adminEscalateSelf.status, 403);

      const adminTouchOwner = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${ownerMembershipId}`,
        tokInviteeVerified,
        { body: { status: "suspended" } }
      );
      assert.equal(adminTouchOwner.status, 403);

      const adminInviteOwner = await reqJson(
        app,
        "POST",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokInviteeVerified,
        {
          idempotencyKey: "inv-admin-escalate-01",
          body: { invited_email: "hacker@mizan.test", role_code: "owner" },
        }
      );
      assert.equal(adminInviteOwner.status, 403);

      // Promote invitee to second owner -> NOW first owner CAN be demoted to admin!
      const promoteOwner2 = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${inviteeMembershipId}`,
        tokOwnerA,
        { body: { role_code: "owner" } }
      );
      assert.equal(promoteOwner2.status, 200);

      const demoteOwner1 = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${ownerMembershipId}`,
        tokInviteeVerified,
        { body: { role_code: "admin" } }
      );
      assert.equal(demoteOwner1.status, 200);

      // Suspend Owner1 on Personal AE -> Owner1 stays active in workspace because Owner1 is still active in Kuwait SMB!
      // Suspend Invitee -> immediate lockout on /context (403)
      const suspendInvitee = await reqJson(
        app,
        "PATCH",
        `/api/v1/entities/${personalAeId}/members/${inviteeMembershipId}`,
        tokInviteeVerified,
        { body: { status: "suspended" } }
      );
      // Fails because invitee is now last active owner of personalAeId!
      assert.equal(suspendInvitee.status, 409);

      // Tenant B cross-tenant access on AE A invitations/members returns 404
      const crossTenantListInv = await reqJson(
        app,
        "GET",
        `/api/v1/entities/${personalAeId}/invitations`,
        tokTenantB
      );
      assert.equal(crossTenantListInv.status, 404);
      assert.notEqual(entBAeId, personalAeId);

      // 9. Direct DB FORCE RLS isolation proof under SET LOCAL ROLE mizan_app
      await db.runner.withTransaction(async (tx) => {
        await tx.query("SET LOCAL ROLE mizan_app");
        await tx.query("SELECT set_config('app.firebase_uid', 'uid-tenant-b', true)");
        await tx.query("SELECT set_config('app.accounting_entity_id', $1, true)", [entBAeId]);

        const leakIdem = await tx.query(
          "SELECT * FROM public.onboarding_idempotency_records WHERE firebase_uid = 'uid-owner-a'"
        );
        assert.equal(leakIdem.rows.length, 0, "mizan_app must NOT read another UID's onboarding idempotency");

        const leakInv = await tx.query(
          "SELECT * FROM public.workspace_invitations WHERE accounting_entity_id = $1",
          [personalAeId]
        );
        assert.equal(leakInv.rows.length, 0, "mizan_app must NOT read another AE's workspace invitations");

        await assert.rejects(
          () =>
            tx.query(
              `INSERT INTO public.onboarding_idempotency_records (firebase_uid, idempotency_key, request_hash, response_status, response_body)
               VALUES ('uid-owner-a', 'spoof-key-1234', repeat('a', 64), 201, '{}'::jsonb)`
            ),
          /row-level security/i
        );
      });
    } finally {
      await db.close();
    }
  });

  it("completes onboarding -> context -> customer -> UOM -> item -> cash account -> sales invoice -> cash receipt -> allocation -> GL reconciliation (zero manual DB seeding)", async () => {
    const db = await createIsolatedDb("first_invoice");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21);

      const tokFounder = "tok_founder_first_invoice_123";
      const app = createMizanBackendApp({
        tokenVerifier: createMapTokenVerifier({
          [tokFounder]: {
            firebaseUid: "uid-founder-o2c",
            email: "founder@al-noor.test",
            emailVerified: true,
            signInProvider: "password",
          },
        }),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        clock: { nowUtcIso: () => "2026-06-15T10:00:00.000Z" },
      });

      const signedCmd = async (
        method: "POST" | "PATCH",
        path: string,
        aeId: string,
        idempotencyKey: string,
        payload: Record<string, unknown>,
        expectedVersion?: number
      ) => {
        const { requestHash } = computeCanonicalRequestHash({
          method,
          path,
          accountingEntityId: aeId,
          payload,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        });
        const body: Record<string, unknown> = {
          command_id: randomUUID(),
          execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
          schema_version: 1,
          payload,
          ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
        };
        return reqJson(app, method, path, tokFounder, {
          idempotencyKey,
          requestHash,
          body,
        });
      };

      // 1. Fresh onboarding bootstrap (SMALL_BUSINESS in SAR with optional legal_name + tax_number)
      const bootRes = await reqJson(app, "POST", "/api/v1/onboarding/bootstrap", tokFounder, {
        idempotencyKey: "onb-first-inv-boot-01",
        body: {
          workspace_name: "Al-Noor Group",
          entity_name: "Al-Noor Advisory Co",
          entity_profile_mode: "SMALL_BUSINESS",
          base_currency_code: "SAR",
          entity_timezone: "Asia/Riyadh",
          legal_name: "Al-Noor Advisory LLC",
          country_code: "SA",
          tax_number: "300099988800003",
        },
      });
      assert.equal(bootRes.status, 201);
      const aeId = String(((bootRes.json["data"] as Record<string, unknown>)["accounting_entity"] as Record<string, unknown>)["id"]);

      // 2. Discover seeded fiscal periods & posting maps from live /context
      const ctxRes = await reqJson(app, "GET", `/api/v1/entities/${aeId}/context`, tokFounder);
      assert.equal(ctxRes.status, 200);
      const ctxData = ctxRes.json["data"] as {
        fiscal_periods: Array<{ id: string; start_date: string; end_date: string; status: string }>;
        posting_maps: Record<string, string>;
      };
      const junePeriod = ctxData.fiscal_periods.find(
        (p) => p.status === "open" && p.start_date <= "2026-06-15" && p.end_date >= "2026-06-15"
      );
      assert.ok(junePeriod, "Onboarding must seed an open fiscal period covering 2026-06-15");
      const cashControlLedgerId = ctxData.posting_maps["cash_control"];
      const revenueLedgerId = ctxData.posting_maps["sales_revenue"];
      assert.ok(cashControlLedgerId, "SMALL_BUSINESS CoA must seed cash_control posting map");
      assert.ok(revenueLedgerId, "SMALL_BUSINESS CoA must seed sales_revenue posting map");

      // 3. Create Customer, UOM, Service Item, Cash Account strictly via REST
      const custRes = await signedCmd("POST", `/api/v1/entities/${aeId}/customers`, aeId, "fi-cust-01", {
        code: "CUST-001",
        display_name: "Oasis Retail Partner",
        party_role: "customer",
      });
      assert.equal(custRes.status, 201);
      const customerId = String(custRes.json["resource_id"]);

      const uomRes = await signedCmd("POST", `/api/v1/entities/${aeId}/uoms`, aeId, "fi-uom-01", {
        code: "HR",
        name: "Consulting Hour",
        unit_scale: 2,
      });
      assert.equal(uomRes.status, 201);
      const uomId = String(uomRes.json["resource_id"]);

      const itemRes = await signedCmd("POST", `/api/v1/entities/${aeId}/items`, aeId, "fi-item-01", {
        sku: "SRV-ADV-01",
        name: "ERP Implementation Advisory",
        item_type: "service",
        uom_id: uomId,
        valuation_method: "fifo",
        default_unit_price_minor: "50000",
        revenue_account_id: revenueLedgerId,
      });
      assert.equal(itemRes.status, 201);
      const itemId = String(itemRes.json["resource_id"]);

      const cashAccRes = await signedCmd("POST", `/api/v1/entities/${aeId}/cash-accounts`, aeId, "fi-cash-01", {
        code: "CASH-SAR-MAIN",
        name: "Main SAR Cash",
        ledger_account_id: cashControlLedgerId,
        currency_code: "SAR",
        opening_balance_minor: "0",
      });
      assert.equal(cashAccRes.status, 201);
      const cashAccountId = String(cashAccRes.json["resource_id"]);

      // 4. Create Sales Invoice Draft (2.00 hrs @ 500.00 SAR + 15% VAT = 1,000.00 + 150.00 = 1,150.00 SAR = 115000 minor)
      const invDraftRes = await signedCmd("POST", `/api/v1/entities/${aeId}/sales-invoices`, aeId, "fi-sinv-draft-01", {
        party_id: customerId,
        fiscal_period_id: junePeriod.id,
        issue_date: "2026-06-15",
        due_date: "2026-07-15",
        currency_code: "SAR",
        exchange_rate: "1.000000",
        notes: "First invoice from Wave 2A.1 onboarding",
        lines: [
          {
            item_id: itemId,
            description: "ERP Implementation Advisory",
            quantity_scaled: "200",
            unit_scale: 2,
            unit_price_minor: "50000",
            tax_rate_bps: 1500,
          },
        ],
      });
      assert.equal(invDraftRes.status, 201);
      const sinvId = String(invDraftRes.json["resource_id"]);

      // 5. Validate & Post Sales Invoice to GL
      const valRes = await signedCmd(
        "POST",
        `/api/v1/entities/${aeId}/sales-invoices/${sinvId}/validate`,
        aeId,
        "fi-sinv-val-01",
        { confirm: true },
        1
      );
      assert.equal(valRes.status, 200);

      const postInvRes = await signedCmd(
        "POST",
        `/api/v1/entities/${aeId}/sales-invoices/${sinvId}/post`,
        aeId,
        "fi-sinv-post-01",
        { confirm_post: true },
        1
      );
      assert.equal(postInvRes.status, 200);
      const postedInvData = postInvRes.json["data"] as Record<string, unknown>;
      assert.equal(postedInvData["status"], "posted");
      assert.equal(postedInvData["grand_total_minor"], "115000");
      assert.equal(postedInvData["outstanding_minor"], "115000");

      // 6. Create & Post Cash Receipt (115000 SAR) and Allocate 100%
      const crDraftRes = await signedCmd("POST", `/api/v1/entities/${aeId}/cash-receipts`, aeId, "fi-cr-draft-01", {
        party_id: customerId,
        fiscal_period_id: junePeriod.id,
        receipt_date: "2026-06-15",
        currency_code: "SAR",
        exchange_rate: "1.000000",
        amount_minor: "115000",
        cash_account_id: cashAccountId,
        reference: "SETTLE-INV-001",
      });
      assert.equal(crDraftRes.status, 201);
      const crDraftId = String(crDraftRes.json["resource_id"]);

      const crPostRes = await signedCmd(
        "POST",
        `/api/v1/entities/${aeId}/cash-receipts/${crDraftId}/post`,
        aeId,
        "fi-cr-post-01",
        { confirm_post: true },
        1
      );
      assert.equal(crPostRes.status, 200);
      const postedCrId = String(crPostRes.json["resource_id"]);

      const allocRes = await signedCmd("POST", `/api/v1/entities/${aeId}/allocations`, aeId, "fi-alloc-01", {
        cash_receipt_id: postedCrId,
        allocations: [{ sales_invoice_id: sinvId, allocated_minor: "115000" }],
      });
      assert.equal(allocRes.status, 201);
      assert.equal((allocRes.json["data"] as Record<string, unknown>)["receipt_unallocated_minor"], "0");

      // 7. Re-read invoice + run strict Subledger-to-GL reconciliation + check balanced postings
      const invAfter = await reqJson(app, "GET", `/api/v1/entities/${aeId}/sales-invoices/${sinvId}`, tokFounder);
      assert.equal(invAfter.status, 200);
      assert.equal((invAfter.json["data"] as Record<string, unknown>)["outstanding_minor"], "0");
      assert.equal((invAfter.json["data"] as Record<string, unknown>)["allocated_total_minor"], "115000");

      const reconRes = await reqJson(
        app,
        "GET",
        `/api/v1/entities/${aeId}/reconciliation/subledger-to-gl?strict=true`,
        tokFounder
      );
      assert.equal(reconRes.status, 200);
      const reconData = reconRes.json["data"] as {
        overall_status: string;
        rows: Array<{ subledger_code: string; subledger_minor: string; gl_minor: string; variance_minor: string; reconciled: boolean }>;
      };
      assert.equal(reconData.overall_status, "RECONCILED");
      for (const row of reconData.rows) {
        assert.equal(row.variance_minor, "0", `${row.subledger_code} variance must be 0`);
        assert.equal(row.reconciled, true, `${row.subledger_code} must be reconciled`);
      }
      const arRow = reconData.rows.find((r) => r.subledger_code === "AR");
      const cashRow = reconData.rows.find((r) => r.subledger_code === "CASH");
      assert.equal(arRow?.subledger_minor, "0");
      assert.equal(arRow?.gl_minor, "0");
      assert.equal(cashRow?.subledger_minor, "115000");
      assert.equal(cashRow?.gl_minor, "115000");

      const glNet = await db.adminExec.query<{ net: string }>(
        "SELECT COALESCE(SUM(base_amount_minor), 0)::bigint::text AS net FROM public.postings WHERE accounting_entity_id = $1",
        [aeId]
      );
      assert.equal(glNet.rows[0]?.net, "0", "All GL postings for freshly bootstrapped entity must balance strictly to 0");
    } finally {
      await db.close();
    }
  });
});
