import { MizanApiError } from "../contracts/error-catalog.js";

/**
 * MIZAN ERP — Canonical 187-Key RBAC Matrix & Sensitive Field Projection
 *
 * Authority:
 *  - Historical baseline CON-04 (`173` keys) preserved in governance records.
 *  - Owner Decision OD-2026-12-13-04 (3 dedicated Media & Identity keys).
 *  - Owner Decision OD-2026-12-13-05 (CONF-06 RATIFIED): Canonical 187-key catalog
 *    = 184 Core ERP resource.action keys + 3 Media/Identity keys (removing the old `.slice(0, 173)` defect).
 *
 * Security invariants:
 *  - Deny-by-Default across all 5 canonical roles: owner, admin, accountant, operator, viewer.
 *  - Unknown / spoofed permissions ALWAYS evaluate to false (403 FORBIDDEN).
 *  - Restored 11 keys follow strict least-privilege (no automatic privilege creep).
 *  - Field projection strips cost, margin, and payroll figures from unauthorized roles.
 */

export type RoleCode = "owner" | "admin" | "accountant" | "operator" | "viewer";

export const ALL_ROLE_CODES: readonly RoleCode[] = [
  "owner",
  "admin",
  "accountant",
  "operator",
  "viewer",
] as const;

interface ResourceActionSpec {
  readonly resource: string;
  readonly moduleCode: string;
  readonly actions: readonly string[];
}

const CORE_RESOURCE_ACTIONS: readonly ResourceActionSpec[] = [
  { resource: "workspace", moduleCode: "M48", actions: ["read", "update", "members.read", "members.manage", "settings.manage"] }, // 5
  { resource: "entity", moduleCode: "M48", actions: ["read", "create", "update", "members.read", "members.manage", "settings.manage"] }, // 6
  { resource: "legal_entity", moduleCode: "M48", actions: ["read", "create", "update"] }, // 3
  { resource: "site", moduleCode: "M47", actions: ["read", "create", "update", "deactivate"] }, // 4
  { resource: "role", moduleCode: "M48", actions: ["read", "assign", "revoke"] }, // 3
  { resource: "currency", moduleCode: "M01", actions: ["read", "create", "update_display_scale"] }, // 3
  { resource: "exchange_rate", moduleCode: "M01", actions: ["read", "append"] }, // 2 (Append-Only per OD-2026-12-13-01)
  { resource: "account", moduleCode: "M02", actions: ["read", "create", "update", "deactivate", "posting_map.manage"] }, // 5
  { resource: "journal", moduleCode: "M03", actions: ["read", "create", "update"] }, // 3
  { resource: "fiscal_period", moduleCode: "M03", actions: ["read", "create", "close", "reopen", "lock"] }, // 5
  { resource: "journal_draft", moduleCode: "M01", actions: ["read", "create", "update", "delete", "validate", "post"] }, // 6
  { resource: "journal_entry", moduleCode: "M01", actions: ["read", "post", "reverse"] }, // 3
  { resource: "ledger", moduleCode: "M01", actions: ["read", "trial_balance.read", "statement.read"] }, // 3
  { resource: "audit_event", moduleCode: "M55", actions: ["read", "export"] }, // 2
  { resource: "approval", moduleCode: "M45", actions: ["read", "submit", "approve", "reject"] }, // 4
  { resource: "party_identity", moduleCode: "M06", actions: ["read", "create", "update"] }, // 3
  { resource: "party_link", moduleCode: "M06", actions: ["read", "create", "update", "credit_limit.manage", "statement.read"] }, // 5
  { resource: "uom", moduleCode: "M22", actions: ["read", "create", "update", "conversion.manage"] }, // 4
  { resource: "item", moduleCode: "M18", actions: ["read", "create", "update", "deactivate", "cost.read", "price.manage", "barcode.manage"] }, // 7
  { resource: "warehouse", moduleCode: "M19", actions: ["read", "create", "update", "activate", "suspend", "close", "location.manage"] }, // 7
  { resource: "stock_movement", moduleCode: "M18", actions: ["read", "export"] }, // 2
  { resource: "stock_reservation", moduleCode: "M18", actions: ["read", "create", "release"] }, // 3
  { resource: "stock_transfer", moduleCode: "M20", actions: ["read", "create", "dispatch", "receive", "cancel"] }, // 5
  { resource: "stock_count", moduleCode: "M21", actions: ["read", "create", "record_line", "finalize", "post_variance"] }, // 5
  { resource: "stock_adjustment", moduleCode: "M21", actions: ["read", "create", "post"] }, // 3
  { resource: "fifo_layer", moduleCode: "M23", actions: ["read", "cost.read"] }, // 2
  { resource: "tax_policy", moduleCode: "M02", actions: ["read", "create", "publish", "deactivate"] }, // 4
  { resource: "sales_invoice", moduleCode: "M10", actions: ["read", "create", "update", "post", "reverse", "print", "margin.read"] }, // 7
  { resource: "sales_return", moduleCode: "M12", actions: ["read", "create", "post"] }, // 3
  { resource: "supplier_invoice", moduleCode: "M16", actions: ["read", "create", "update", "post", "reverse", "match"] }, // 6
  { resource: "purchase_return", moduleCode: "M17", actions: ["read", "create", "post"] }, // 3
  { resource: "cash_account", moduleCode: "M25", actions: ["read", "create", "update", "deactivate"] }, // 4
  { resource: "bank_account", moduleCode: "M27", actions: ["read", "create", "update", "deactivate"] }, // 4
  { resource: "cash_receipt", moduleCode: "M28", actions: ["read", "create", "post", "reverse"] }, // 4
  { resource: "payment", moduleCode: "M28", actions: ["read", "create", "post", "reverse"] }, // 4
  { resource: "treasury_transfer", moduleCode: "M26", actions: ["read", "create", "post", "reverse"] }, // 4
  { resource: "allocation", moduleCode: "M30", actions: ["read", "apply", "unapply"] }, // 3
  { resource: "bank_reconciliation", moduleCode: "M29", actions: ["read", "import", "match", "finalize"] }, // 4
  { resource: "fixed_asset", moduleCode: "M32", actions: ["read", "create", "update", "capitalize", "dispose"] }, // 5
  { resource: "depreciation", moduleCode: "M33", actions: ["read", "preview", "post", "reverse"] }, // 4
  { resource: "expense_claim", moduleCode: "M34", actions: ["read", "submit", "approve", "reimburse"] }, // 4
  { resource: "report", moduleCode: "M52", actions: ["financial.read", "inventory.read", "aging.read", "tax.read", "cost_margin.read"] }, // 5
  { resource: "export", moduleCode: "M56", actions: ["csv", "pdf", "backup.export", "backup.restore"] }, // 4
  { resource: "attachment", moduleCode: "M49", actions: ["read", "upload", "delete"] }, // 3
  { resource: "ai", moduleCode: "EXT-AI", actions: ["advisor.read", "scanner.extract"] }, // 2
  { resource: "device", moduleCode: "M57", actions: ["read", "register", "suspend", "revoke"] }, // 4
] as const;

// Exact 184 Core ERP permissions across 46 resources (ZERO truncation!)
export const CORE_PERMISSIONS_184: readonly string[] = Object.freeze(
  CORE_RESOURCE_ACTIONS.flatMap(({ resource, actions }) => actions.map((action) => `${resource}.${action}`))
);

// Dedicated OD-2026-12-13-04 Media & Profile Identity permissions (3 keys)
export const MEDIA_PROFILE_PERMISSIONS = [
  "profile.avatar.write",
  "entity.logo.write",
  "media_asset.read",
] as const;

// Ratified OD-2026-12-13-05 Canonical 187-Permission Catalog (184 Core + 3 Media/Identity)
export const CANONICAL_PERMISSIONS_187: readonly string[] = Object.freeze([
  ...CORE_PERMISSIONS_184,
  ...MEDIA_PROFILE_PERMISSIONS,
]);

export const CANONICAL_PERMISSION_SET: ReadonlySet<string> = new Set<string>(CANONICAL_PERMISSIONS_187);
export const RECOGNIZED_PERMISSION_SET: ReadonlySet<string> = CANONICAL_PERMISSION_SET;

if (CORE_PERMISSIONS_184.length !== 184) {
  throw new Error(`RBAC_INVARIANT_VIOLATION: expected 184 core keys, found ${CORE_PERMISSIONS_184.length}`);
}
if (CANONICAL_PERMISSIONS_187.length !== 187 || CANONICAL_PERMISSION_SET.size !== 187) {
  throw new Error(
    `RBAC_INVARIANT_VIOLATION: expected 187 unique canonical keys, found ${CANONICAL_PERMISSIONS_187.length}/${CANONICAL_PERMISSION_SET.size}`
  );
}

// Strict 5-Role Permission Matrix (Zero automatic privilege creep on restored 11 keys)
const OWNER_PERMS = new Set<string>(CANONICAL_PERMISSIONS_187);

const ADMIN_PERMS = new Set<string>(
  CANONICAL_PERMISSIONS_187.filter(
    (p) => p !== "export.backup.restore" && p !== "fiscal_period.lock"
  )
);

const ACCOUNTANT_PERMS = new Set<string>([
  ...CORE_PERMISSIONS_184.filter(
    (p) =>
      (p.endsWith(".read") && !p.startsWith("device.")) ||
      p.startsWith("journal_draft.") ||
      p.startsWith("journal_entry.") ||
      p.startsWith("exchange_rate.") ||
      p.startsWith("sales_invoice.") ||
      p.startsWith("sales_return.") ||
      p.startsWith("supplier_invoice.") ||
      p.startsWith("purchase_return.") ||
      p.startsWith("cash_receipt.") ||
      p.startsWith("payment.") ||
      p.startsWith("treasury_transfer.") ||
      p.startsWith("allocation.") ||
      p.startsWith("bank_reconciliation.") ||
      p.startsWith("fixed_asset.") ||
      p.startsWith("depreciation.") ||
      p.startsWith("expense_claim.") ||
      p.startsWith("stock_adjustment.") ||
      p.startsWith("stock_count.") ||
      p === "fiscal_period.close" ||
      p === "export.csv" ||
      p === "export.pdf" ||
      p === "attachment.upload" ||
      p === "ai.advisor.read" ||
      p === "ai.scanner.extract"
  ),
  "profile.avatar.write",
  "media_asset.read",
]);

const OPERATOR_PERMS = new Set<string>([
  "workspace.read",
  "entity.read",
  "site.read",
  "currency.read",
  "exchange_rate.read",
  "party_identity.read",
  "party_link.read",
  "uom.read",
  "item.read",
  "warehouse.read",
  "stock_movement.read",
  "stock_reservation.read",
  "stock_reservation.create",
  "stock_transfer.read",
  "stock_transfer.create",
  "stock_count.read",
  "stock_count.record_line",
  "sales_invoice.read",
  "sales_invoice.create",
  "sales_invoice.print",
  "cash_receipt.read",
  "cash_receipt.create",
  "expense_claim.read",
  "expense_claim.submit",
  "attachment.read",
  "attachment.upload",
  "ai.scanner.extract",
  "profile.avatar.write",
  "media_asset.read",
]);

const VIEWER_PERMS = new Set<string>([
  ...CORE_PERMISSIONS_184.filter(
    (p) =>
      p.endsWith(".read") &&
      !p.includes("cost") &&
      !p.includes("margin") &&
      !p.startsWith("audit_event.") &&
      !p.startsWith("ai.") &&
      !p.startsWith("device.")
  ),
  "profile.avatar.write",
  "media_asset.read",
]);

const ROLE_PERMISSION_MAP: Readonly<Record<RoleCode, ReadonlySet<string>>> = {
  owner: OWNER_PERMS,
  admin: ADMIN_PERMS,
  accountant: ACCOUNTANT_PERMS,
  operator: OPERATOR_PERMS,
  viewer: VIEWER_PERMS,
};

export interface PermissionCatalogEntry {
  readonly key: string;
  readonly resource: string;
  readonly action: string;
  readonly moduleCode: string;
  readonly category: "core" | "media_identity";
  readonly authoritySource: "CON-04" | "OD-2026-12-13-04" | "OD-2026-12-13-05";
  readonly allowedRoles: readonly RoleCode[];
}

const RESTORED_CONF06_KEYS = new Set<string>([
  "export.backup.export",
  "export.backup.restore",
  "attachment.read",
  "attachment.upload",
  "attachment.delete",
  "ai.advisor.read",
  "ai.scanner.extract",
  "device.read",
  "device.register",
  "device.suspend",
  "device.revoke",
]);

export const PERMISSION_CATALOG_METADATA: readonly PermissionCatalogEntry[] = Object.freeze([
  ...CORE_RESOURCE_ACTIONS.flatMap(({ resource, moduleCode, actions }) =>
    actions.map((action): PermissionCatalogEntry => {
      const key = `${resource}.${action}`;
      return {
        key,
        resource,
        action,
        moduleCode,
        category: "core",
        authoritySource: RESTORED_CONF06_KEYS.has(key) ? "OD-2026-12-13-05" : "CON-04",
        allowedRoles: ALL_ROLE_CODES.filter((role) => ROLE_PERMISSION_MAP[role].has(key)),
      };
    })
  ),
  ...MEDIA_PROFILE_PERMISSIONS.map((key): PermissionCatalogEntry => {
    const dot = key.indexOf(".");
    return {
      key,
      resource: key.slice(0, dot),
      action: key.slice(dot + 1),
      moduleCode: "EXT-DEV",
      category: "media_identity",
      authoritySource: "OD-2026-12-13-04",
      allowedRoles: ALL_ROLE_CODES.filter((role) => ROLE_PERMISSION_MAP[role].has(key)),
    };
  }),
]);

export function getRolePermissions(role: RoleCode): readonly string[] {
  return Array.from(ROLE_PERMISSION_MAP[role]);
}

export function hasPermission(role: RoleCode, permission: string): boolean {
  if (!RECOGNIZED_PERMISSION_SET.has(permission)) {
    return false; // Deny-by-Default for any unknown permission key
  }
  return ROLE_PERMISSION_MAP[role].has(permission);
}

export function assertPermission(role: RoleCode, permission: string): void {
  if (!hasPermission(role, permission)) {
    throw new MizanApiError("FORBIDDEN", `Role '${role}' is denied permission '${permission}'.`, {
      required_action: permission,
    });
  }
}

const SENSITIVE_COST_MARGIN_FIELDS = new Set<string>([
  "total_cost_minor",
  "unit_cost_minor",
  "gross_margin_minor",
  "margin_bps",
  "cost_minor",
  "payroll_gross_minor",
  "payroll_net_minor",
]);

/**
 * Strips sensitive cost/margin/payroll fields from outbound JSON records when the actor's role
 * lacks `sales_invoice.margin.read` / `item.cost.read` / `report.cost_margin.read`.
 */
export function projectSensitiveFields<T extends Record<string, unknown>>(
  role: RoleCode,
  record: T
): Record<string, unknown> {
  const canReadCostAndMargin =
    hasPermission(role, "sales_invoice.margin.read") && hasPermission(role, "item.cost.read");
  if (canReadCostAndMargin) {
    return { ...record };
  }
  const projected: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (SENSITIVE_COST_MARGIN_FIELDS.has(key)) {
      continue;
    }
    projected[key] = val;
  }
  return projected;
}
