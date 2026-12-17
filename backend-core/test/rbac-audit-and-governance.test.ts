import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMizanBackendApp } from "../src/http/app.js";
import {
  ALL_ROLE_CODES,
  assertPermission,
  CANONICAL_PERMISSIONS_187,
  CORE_PERMISSIONS_184,
  getRolePermissions,
  hasPermission,
  MEDIA_PROFILE_PERMISSIONS,
  PERMISSION_CATALOG_METADATA,
  projectSensitiveFields,
  RECOGNIZED_PERMISSION_SET,
  type RoleCode,
} from "../src/security/permissions.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

/**
 * MIZAN ERP — Phase 2-B: Canonical 187-Permission RBAC & Governance Suite (OD-2026-12-13-05)
 *
 * Verifies:
 *  1. Exact 187 canonical permissions (184 Core + 3 OD-2026-12-13-04 Media/Identity), zero duplicates,
 *     complete source/module/role catalog metadata.
 *  2. Deny-by-Default for unknown/spoofed permission keys across all 5 roles.
 *  3. Strict least-privilege matrix on all 11 restored CONF-06 keys (zero automatic privilege creep).
 *  4. Sensitive financial field projection (`total_cost_minor`, `gross_margin_minor`, `payroll_*`).
 *  5. HTTP AI endpoints (`/ai/financial-advisor`, `/ai/invoice-draft-extract`):
 *     - Authorized roles PASS RBAC and hit fail-closed `503 DEPENDENCY_UNAVAILABLE` (CON-06/CON-07).
 *     - Unauthorized roles (`viewer`, and `operator` on advisor) are DENIED with `403 FORBIDDEN`.
 *     - Cross-tenant actors are DENIED with `404 NOT_FOUND_OR_FORBIDDEN`.
 */

describe("Phase 2-B: Canonical 187-Permission RBAC, Least-Privilege & AI Fail-Closed Governance", () => {
  const allRoles: readonly RoleCode[] = ALL_ROLE_CODES;

  it("enforces exact 187 canonical permissions (184 core + 3 media/identity) with zero duplicates and full metadata", () => {
    assert.equal(CORE_PERMISSIONS_184.length, 184);
    assert.equal(new Set(CORE_PERMISSIONS_184).size, 184);
    assert.equal(MEDIA_PROFILE_PERMISSIONS.length, 3);
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);
    assert.equal(new Set(CANONICAL_PERMISSIONS_187).size, 187);
    assert.equal(RECOGNIZED_PERMISSION_SET.size, 187);
    assert.equal(PERMISSION_CATALOG_METADATA.length, 187);

    // Every catalog key must follow strict resource.action format and match role matrix
    for (const entry of PERMISSION_CATALOG_METADATA) {
      assert.match(entry.key, /^[a-z_]+\.[a-z0-9_.]+$/);
      assert.ok(entry.moduleCode.length >= 3);
      for (const role of allRoles) {
        const expected = entry.allowedRoles.includes(role);
        assert.equal(
          hasPermission(role, entry.key),
          expected,
          `Metadata mismatch for role=${role}, key=${entry.key}`
        );
      }
    }

    // Owner holds all 187; Admin holds 185 (all except export.backup.restore & fiscal_period.lock)
    assert.equal(getRolePermissions("owner").length, 187);
    assert.equal(getRolePermissions("admin").length, 185);
  });

  it("enforces Deny-by-Default for unknown or spoofed permission keys across all 5 roles", () => {
    const unknownKeys = [
      "",
      "*",
      "journal_entry.delete",
      "exchange_rate.update",
      "exchange_rate.delete",
      "workspace.drop_database",
      "admin.super_override",
      "ai.auto_post",
    ];
    for (const role of allRoles) {
      for (const key of unknownKeys) {
        assert.equal(hasPermission(role, key), false, `Role ${role} must deny unknown key '${key}'`);
        assert.throws(() => assertPermission(role, key), { name: "MizanApiError" });
      }
    }
  });

  it("enforces strict least-privilege on all 11 restored CONF-06 keys with zero privilege creep", () => {
    const expectedMatrix: Record<string, readonly RoleCode[]> = {
      "export.backup.export": ["owner", "admin"],
      "export.backup.restore": ["owner"],
      "attachment.read": ["owner", "admin", "accountant", "operator", "viewer"],
      "attachment.upload": ["owner", "admin", "accountant", "operator"],
      "attachment.delete": ["owner", "admin"],
      "ai.advisor.read": ["owner", "admin", "accountant"],
      "ai.scanner.extract": ["owner", "admin", "accountant", "operator"],
      "device.read": ["owner", "admin"],
      "device.register": ["owner", "admin"],
      "device.suspend": ["owner", "admin"],
      "device.revoke": ["owner", "admin"],
    };

    for (const [key, allowed] of Object.entries(expectedMatrix)) {
      assert.equal(CANONICAL_PERMISSIONS_187.includes(key), true, `Restored key ${key} must be in 187 catalog`);
      for (const role of allRoles) {
        const shouldAllow = allowed.includes(role);
        assert.equal(
          hasPermission(role, key),
          shouldAllow,
          `Least-privilege mismatch for restored key '${key}' and role '${role}'`
        );
      }
    }
  });

  it("enforces role privilege separation across core accounting, governance, and media keys", () => {
    // Owner: full 187
    assert.equal(hasPermission("owner", "fiscal_period.lock"), true);
    assert.equal(hasPermission("owner", "export.backup.restore"), true);
    assert.equal(hasPermission("owner", "journal_entry.post"), true);
    assert.equal(hasPermission("owner", "entity.logo.write"), true);

    // Admin: denied fiscal_period.lock & export.backup.restore
    assert.equal(hasPermission("admin", "fiscal_period.lock"), false);
    assert.equal(hasPermission("admin", "export.backup.restore"), false);
    assert.equal(hasPermission("admin", "export.backup.export"), true);
    assert.equal(hasPermission("admin", "entity.logo.write"), true);

    // Accountant: financial operations + AI advisor/scanner, denied admin/backup/device/logo/lock
    assert.equal(hasPermission("accountant", "journal_entry.post"), true);
    assert.equal(hasPermission("accountant", "journal_entry.reverse"), true);
    assert.equal(hasPermission("accountant", "sales_invoice.margin.read"), true);
    assert.equal(hasPermission("accountant", "entity.logo.write"), false);
    assert.equal(hasPermission("accountant", "fiscal_period.lock"), false);
    assert.equal(hasPermission("accountant", "device.read"), false);
    assert.equal(hasPermission("accountant", "attachment.delete"), false);

    // Operator: operational draft/create + scanner only; denied GL posting/reversal/advisor/device/cost/margin
    assert.equal(hasPermission("operator", "sales_invoice.create"), true);
    assert.equal(hasPermission("operator", "journal_entry.post"), false);
    assert.equal(hasPermission("operator", "sales_invoice.margin.read"), false);
    assert.equal(hasPermission("operator", "entity.logo.write"), false);
    assert.equal(hasPermission("operator", "ai.advisor.read"), false);
    assert.equal(hasPermission("operator", "ai.scanner.extract"), true);
    assert.equal(hasPermission("operator", "device.read"), false);

    // Viewer: strictly read-only, denied all mutations, cost/margin, audit, AI, and device
    assert.equal(hasPermission("viewer", "sales_invoice.read"), true);
    assert.equal(hasPermission("viewer", "attachment.read"), true);
    assert.equal(hasPermission("viewer", "attachment.upload"), false);
    assert.equal(hasPermission("viewer", "sales_invoice.create"), false);
    assert.equal(hasPermission("viewer", "journal_entry.post"), false);
    assert.equal(hasPermission("viewer", "sales_invoice.margin.read"), false);
    assert.equal(hasPermission("viewer", "item.cost.read"), false);
    assert.equal(hasPermission("viewer", "audit_event.read"), false);
    assert.equal(hasPermission("viewer", "entity.logo.write"), false);
    assert.equal(hasPermission("viewer", "ai.advisor.read"), false);
    assert.equal(hasPermission("viewer", "ai.scanner.extract"), false);
    assert.equal(hasPermission("viewer", "device.read"), false);
  });

  it("strips sensitive cost, margin, and payroll fields for operator and viewer while keeping them for owner/admin/accountant", () => {
    const sample = {
      id: "inv-1",
      total_minor: "10000",
      total_cost_minor: "6000",
      unit_cost_minor: "3000",
      gross_margin_minor: "4000",
      margin_bps: 4000,
      cost_minor: "6000",
      payroll_gross_minor: "500000",
      payroll_net_minor: "450000",
    };

    for (const privileged of ["owner", "admin", "accountant"] as const) {
      const projected = projectSensitiveFields(privileged, sample);
      assert.equal(projected["total_cost_minor"], "6000");
      assert.equal(projected["gross_margin_minor"], "4000");
    }

    for (const restricted of ["operator", "viewer"] as const) {
      const projected = projectSensitiveFields(restricted, sample);
      assert.equal(projected["total_minor"], "10000");
      assert.equal("total_cost_minor" in projected, false);
      assert.equal("unit_cost_minor" in projected, false);
      assert.equal("gross_margin_minor" in projected, false);
      assert.equal("margin_bps" in projected, false);
      assert.equal("cost_minor" in projected, false);
      assert.equal("payroll_gross_minor" in projected, false);
      assert.equal("payroll_net_minor" in projected, false);
    }
  });

  it("HTTP /ai/* routes pass RBAC for authorized roles (returning fail-closed 503 per CON-06/CON-07), deny unauthorized roles (403), and isolate tenants (404)", async () => {
    const aeAlpha = "00000000-0000-4000-8000-000000000100";
    const aeBeta = "00000000-0000-4000-8000-000000000200";

    const users: Record<string, { uid: string; pid: string; role: RoleCode; aeId: string }> = {
      "valid-token-owner-0001": { uid: "uid-owner", pid: "00000000-0000-4000-8000-000000000001", role: "owner", aeId: aeAlpha },
      "valid-token-accountant-0002": { uid: "uid-acc", pid: "00000000-0000-4000-8000-000000000002", role: "accountant", aeId: aeAlpha },
      "valid-token-operator-0003": { uid: "uid-op", pid: "00000000-0000-4000-8000-000000000003", role: "operator", aeId: aeAlpha },
      "valid-token-viewer-0004": { uid: "uid-view", pid: "00000000-0000-4000-8000-000000000004", role: "viewer", aeId: aeAlpha },
      "valid-token-beta-owner-0005": { uid: "uid-beta", pid: "00000000-0000-4000-8000-000000000005", role: "owner", aeId: aeBeta },
    };

    const tokenVerifier: TokenVerifier = {
      async verifyBearerToken(tok) {
        const u = users[tok];
        if (!u) throw new Error("invalid");
        return { firebaseUid: u.uid, email: `${u.uid}@mizan.example`, signInProvider: "google.com", revoked: false };
      },
    };
    const membershipStore: MembershipStore = {
      async resolveActivePrincipal(uid) {
        const u = Object.values(users).find((x) => x.uid === uid);
        if (!u) return null;
        return { principalId: u.pid, username: u.uid, displayName: u.uid, isActive: true };
      },
      async resolveLiveMembership(uid, aeId) {
        const u = Object.values(users).find((x) => x.uid === uid && x.aeId === aeId);
        if (!u) return null;
        return {
          principalId: u.pid,
          username: u.uid,
          displayName: u.uid,
          workspaceId: "00000000-0000-4000-8000-000000000010",
          accountingEntityId: aeId,
          roleCode: u.role,
          isActive: true,
          entitySnapshot: {
            accounting_entity_id: aeId,
            accounting_entity_name: "Alpha Trading",
            legal_entity_id: null,
            legal_entity_name: null,
            legal_registration_no: null,
            tax_registration_no: null,
            site_id: null,
            site_code: null,
            site_name: null,
            entity_timezone: "UTC",
          },
        };
      },
    };

    const app = createMizanBackendApp({ tokenVerifier, membershipStore });

    // Authorized owner & accountant pass RBAC on /ai/financial-advisor -> fail-closed 503 (CON-06/CON-07)
    for (const tok of ["valid-token-owner-0001", "valid-token-accountant-0002"]) {
      const res = await app.fetch(
        new Request(`http://localhost/api/v1/entities/${aeAlpha}/ai/financial-advisor`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({ question: "Summarize cash position" }),
        })
      );
      assert.equal(res.status, 503, `Expected 503 fail-closed after passing RBAC for ${tok}`);
    }

    // Operator & Viewer denied 403 on /ai/financial-advisor
    for (const tok of ["valid-token-operator-0003", "valid-token-viewer-0004"]) {
      const res = await app.fetch(
        new Request(`http://localhost/api/v1/entities/${aeAlpha}/ai/financial-advisor`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({ question: "Summarize cash position" }),
        })
      );
      assert.equal(res.status, 403, `Expected 403 FORBIDDEN for ${tok} on advisor`);
    }

    // Operator passes RBAC on /ai/invoice-draft-extract -> 503 fail-closed; Viewer denied 403
    const opScan = await app.fetch(
      new Request(`http://localhost/api/v1/entities/${aeAlpha}/ai/invoice-draft-extract`, {
        method: "POST",
        headers: { Authorization: `Bearer valid-token-operator-0003`, "Content-Type": "application/json" },
        body: JSON.stringify({ document_text: "Invoice #101 Total 500 SAR" }),
      })
    );
    assert.equal(opScan.status, 503);

    const viewScan = await app.fetch(
      new Request(`http://localhost/api/v1/entities/${aeAlpha}/ai/invoice-draft-extract`, {
        method: "POST",
        headers: { Authorization: `Bearer valid-token-viewer-0004`, "Content-Type": "application/json" },
        body: JSON.stringify({ document_text: "Invoice #101 Total 500 SAR" }),
      })
    );
    assert.equal(viewScan.status, 403);

    // Cross-tenant Beta Owner accessing Alpha AI -> 404 NOT_FOUND_OR_FORBIDDEN
    const crossTenant = await app.fetch(
      new Request(`http://localhost/api/v1/entities/${aeAlpha}/ai/financial-advisor`, {
        method: "POST",
        headers: { Authorization: "Bearer valid-token-beta-owner-0005", "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Leak Alpha ledger" }),
      })
    );
    assert.equal(crossTenant.status, 404);
  });
});
