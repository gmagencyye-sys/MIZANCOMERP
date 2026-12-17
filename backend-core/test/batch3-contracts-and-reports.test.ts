import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSafeCsv,
  CSV_UTF8_BOM,
  sanitizeCsvCell,
} from "../src/accounting/csv-export.js";
import {
  CloseFiscalPeriodPayloadSchema,
  CreateDepreciationRunPayloadSchema,
  CreateExpenseClaimPayloadSchema,
  CreateFixedAssetPayloadSchema,
  CreateTreasuryTransferPayloadSchema,
  DisposeFixedAssetPayloadSchema,
} from "../src/contracts/batch3-schemas.js";
import { CANONICAL_PERMISSIONS_187, hasPermission } from "../src/security/permissions.js";

describe("Batch 3 Contracts, RBAC Separation & Safe CSV Export", () => {
  it("keeps canonical RBAC catalog frozen at 187 keys and enforces Batch 3 role separation", () => {
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);

    // Fiscal period lock: Owner only
    assert.equal(hasPermission("owner", "fiscal_period.lock"), true);
    assert.equal(hasPermission("admin", "fiscal_period.lock"), false);
    assert.equal(hasPermission("accountant", "fiscal_period.lock"), false);

    // Fiscal period reopen: Admin + Owner only
    assert.equal(hasPermission("owner", "fiscal_period.reopen"), true);
    assert.equal(hasPermission("admin", "fiscal_period.reopen"), true);
    assert.equal(hasPermission("accountant", "fiscal_period.reopen"), false);

    // Exchange rate Maker-Checker: Accountant proposes (exchange_rate.append), Admin/Owner approves (approval.approve)
    assert.equal(hasPermission("accountant", "exchange_rate.append"), true);
    assert.equal(hasPermission("accountant", "approval.approve"), false);
    assert.equal(hasPermission("admin", "approval.approve"), true);

    // Expense claims: Operator can submit draft, cannot approve or reimburse
    assert.equal(hasPermission("operator", "expense_claim.submit"), true);
    assert.equal(hasPermission("operator", "expense_claim.approve"), false);
    assert.equal(hasPermission("operator", "expense_claim.reimburse"), false);
    assert.equal(hasPermission("accountant", "expense_claim.approve"), true);
    assert.equal(hasPermission("accountant", "expense_claim.reimburse"), true);
  });

  it("validates strict minor-unit schemas and rejects floating-point numbers or malformed inputs", () => {
    const okExpense = CreateExpenseClaimPayloadSchema.safeParse({
      fiscal_period_id: "11111111-1111-4111-8111-111111111111",
      expense_date: "2026-04-10",
      payee_name: "Office Supplies Ltd",
      payment_source_type: "cash",
      cash_account_id: "22222222-2222-4222-8222-222222222222",
      currency_code: "SAR",
      exchange_rate: "1.000000",
      description: "Printer toner and paper",
      lines: [
        {
          expense_account_id: "33333333-3333-4333-8333-333333333333",
          description: "A4 Paper",
          amount_minor: "15000",
          tax_minor: "2250",
        },
      ],
    });
    assert.equal(okExpense.success, true);

    const floatRejected = CreateExpenseClaimPayloadSchema.safeParse({
      fiscal_period_id: "11111111-1111-4111-8111-111111111111",
      expense_date: "2026-04-10",
      payee_name: "Office Supplies Ltd",
      payment_source_type: "cash",
      currency_code: "SAR",
      exchange_rate: 1.5,
      description: "Invalid float",
      lines: [
        {
          expense_account_id: "33333333-3333-4333-8333-333333333333",
          description: "A4 Paper",
          amount_minor: 150.5,
        },
      ],
    });
    assert.equal(floatRejected.success, false);

    assert.equal(
      CreateFixedAssetPayloadSchema.safeParse({
        asset_code: "FA-001",
        name: "Dell Server",
        acquisition_date: "2026-04-01",
        currency_code: "USD",
        exchange_rate: "1.000000",
        acquisition_cost_minor: "120000",
        salvage_value_minor: "20000",
        useful_life_months: 24,
        depreciation_method: "double_declining",
        source_type: "manual_bank",
      }).success,
      false
    );

    assert.equal(
      CreateTreasuryTransferPayloadSchema.safeParse({
        fiscal_period_id: "11111111-1111-4111-8111-111111111111",
        transfer_date: "2026-04-12",
        from_account_type: "cash",
        from_account_id: "22222222-2222-4222-8222-222222222222",
        to_account_type: "bank",
        to_account_id: "33333333-3333-4333-8333-333333333333",
        from_amount_minor: "-500",
      }).success,
      false
    );

    assert.equal(
      CreateDepreciationRunPayloadSchema.safeParse({
        fiscal_period_id: "11111111-1111-4111-8111-111111111111",
        run_date: "2026-04-30",
      }).success,
      true
    );

    assert.equal(
      DisposeFixedAssetPayloadSchema.safeParse({
        fiscal_period_id: "11111111-1111-4111-8111-111111111111",
        disposal_date: "2026-05-01",
        disposal_type: "sale",
        currency_code: "USD",
        exchange_rate: "1.000000",
        proceeds_minor: "50000",
      }).success,
      true
    );

    assert.equal(
      CloseFiscalPeriodPayloadSchema.safeParse({
        exception_override: {
          reason: "Short",
          expires_at_utc: "not-a-timestamp",
        },
      }).success,
      false
    );
  });

  it("sanitizes CSV formula injection (including whitespace and hidden Unicode prefixes) while preserving pure negative numbers", () => {
    // Pure negative numeric values are NOT prefixed with single quote
    assert.equal(sanitizeCsvCell("-123.45"), '"-123.45"');
    assert.equal(sanitizeCsvCell("-1000"), '"-1000"');

    // Formula triggers MUST be prefixed with single quote
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), '"\'=CMD|\' /C calc\'!A0"');
    assert.equal(sanitizeCsvCell("+1+1"), '"\'+1+1"');
    assert.equal(sanitizeCsvCell("-1+1"), '"\'-1+1"');
    assert.equal(sanitizeCsvCell("-2+3*cmd|calc"), '"\'-2+3*cmd|calc"');
    assert.equal(sanitizeCsvCell("@SUM(1+1)*cmd"), '"\'@SUM(1+1)*cmd"');
    assert.equal(sanitizeCsvCell("\t=1+1"), '"\'\t=1+1"');
    assert.equal(sanitizeCsvCell("\r=1+1"), '"\'\r=1+1"');

    // Leading spaces or invisible Unicode before formula trigger MUST be neutralized
    assert.equal(sanitizeCsvCell('  =HYPERLINK("http://evil")'), '"\'  =HYPERLINK(""http://evil"")"');
    assert.equal(sanitizeCsvCell("\u200B=1+1"), '"\'\u200B=1+1"');
    assert.equal(sanitizeCsvCell("\uFEFF+1+1"), '"\'\uFEFF+1+1"');
    assert.equal(sanitizeCsvCell("\u200F-1+1"), '"\'\u200F-1+1"');

    const csv = buildSafeCsv(["Account", "Balance", "Memo"], [
      ["1010", "-123.45", "=SUM(A1:A2)"],
      ["2010", "500.00", "\u200B@RISK"],
    ]);
    assert.ok(csv.startsWith(CSV_UTF8_BOM));
    assert.ok(csv.includes('"1010","-123.45","\'=SUM(A1:A2)"'));
    assert.ok(csv.includes('"2010","500.00","\'\u200B@RISK"'));
  });
});
