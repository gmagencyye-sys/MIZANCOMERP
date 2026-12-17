import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MizanWebApiClient } from "../src/api/mizanApiClient";
import { computeCanonicalRequestHashV1 } from "../src/domain/onlineOnlyGuard";
import { buildSafeCsv, CSV_UTF8_BOM, sanitizeCsvCell } from "../src/domain/csvSanitizer";
import { getDictionary } from "../src/domain/i18n";
import { LayoutShell } from "../src/components/LayoutShell";
import {
  EMPTY_TREASURY_BUNDLE,
  TreasuryBankReconView,
} from "../src/components/batch3/TreasuryBankReconView";
import { ExpenseClaimsView } from "../src/components/batch3/ExpenseClaimsView";
import { FixedAssetsView } from "../src/components/batch3/FixedAssetsView";
import { FxRatesRevalView } from "../src/components/batch3/FxRatesRevalView";
import { PeriodCloseView } from "../src/components/batch3/PeriodCloseView";
import { FinancialReportsView } from "../src/components/batch3/FinancialReportsView";
import { CANONICAL_PERMISSION_SET } from "../../backend-core/src/security/permissions";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BATCH3_COMPONENTS_DIR = path.resolve(__dirname, "../src/components/batch3");

const APPROVED_CORS_HEADERS = new Set([
  "accept",
  "authorization",
  "content-type",
  "idempotency-key",
  "x-request-id",
  "x-correlation-id",
  "x-request-hash",
  "x-mizan-client-platform",
  "x-mizan-ledger-mode",
]);

test("1. Batch 3 MizanWebApiClient envelopes carry schema_version=1, canonical X-Request-Hash, Idempotency-Key, and safe CSV export uses raw JSON body", async () => {
  const captured: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const headersObj: Record<string, string> = {};
    if (init?.headers) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headersObj[k.toLowerCase()] = String(v);
      }
    }
    captured.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: headersObj,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify({ ok: true, id: "11111111-1111-4111-8111-111111111111" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  };

  const client = new MizanWebApiClient({
    baseUrl: "https://api.mizan.invalid",
    getBearerToken: async () => "valid-firebase-id-token-for-test",
    isOnline: () => true,
    fetchImpl: mockFetch,
  });

  const aeId = "11111111-1111-4111-8111-111111111111";
  const fpId = "22222222-2222-4222-8222-222222222222";
  const docId = "33333333-3333-4333-8333-333333333333";

  const transferPayload = {
    fiscal_period_id: fpId,
    transfer_date: "2026-04-15",
    source_type: "cash",
    source_id: docId,
    target_type: "bank",
    target_id: "44444444-4444-4444-8444-444444444444",
    source_amount_minor: "50000",
    target_amount_minor: "50000",
    description: "Vault deposit",
  };
  await client.createTreasuryTransfer(aeId, transferPayload);

  const reconPayload = { action: "close" as const, reason: "Verified statement" };
  await client.transitionBankReconciliation(aeId, docId, reconPayload);

  const expPayload = {
    fiscal_period_id: fpId,
    expense_date: "2026-04-15",
    payee_name: "Utility Co",
    payment_source_type: "payable",
    currency_code: "SAR",
    exchange_rate: "1.000000",
    description: "Electricity",
    submit_immediately: true,
    lines: [
      {
        expense_account_id: "55555555-5555-4555-8555-555555555555",
        description: "Power",
        amount_minor: "10000",
        tax_minor: "1500",
      },
    ],
  };
  await client.createExpense(aeId, expPayload);

  const capPayload = {
    fiscal_period_id: fpId,
    capitalization_date: "2026-04-15",
    source_type: "manual_cash",
    source_id: docId,
  };
  await client.capitalizeFixedAsset(aeId, docId, capPayload);

  const depPayload = { action: "post" as const, confirm_post: true };
  await client.transitionDepreciationRun(aeId, docId, depPayload);

  const fxPayload = {
    from_currency: "EUR",
    to_currency: "SAR",
    effective_date: "2026-04-30",
    rate: "4.120000",
    source: "Central Bank",
  };
  await client.proposeExchangeRate(aeId, fxPayload);

  const revalPayload = {
    fiscal_period_id: fpId,
    revaluation_date: "2026-04-30",
    reversal_policy: "manual_or_explicit",
  };
  await client.createFxRevaluation(aeId, revalPayload);

  const closePayload = {};
  await client.closeFiscalPeriod(aeId, fpId, closePayload);

  assert.equal(captured.length, 8);

  const expectedCalls = [
    { idx: 0, path: `/api/v1/entities/${aeId}/treasury-transfers`, payload: transferPayload },
    { idx: 1, path: `/api/v1/entities/${aeId}/bank-reconciliations/${docId}/transition`, payload: reconPayload },
    { idx: 2, path: `/api/v1/entities/${aeId}/expenses`, payload: expPayload },
    { idx: 3, path: `/api/v1/entities/${aeId}/fixed-assets/${docId}/capitalize`, payload: capPayload },
    { idx: 4, path: `/api/v1/entities/${aeId}/depreciation-runs/${docId}/transition`, payload: depPayload },
    { idx: 5, path: `/api/v1/entities/${aeId}/exchange-rate-proposals`, payload: fxPayload },
    { idx: 6, path: `/api/v1/entities/${aeId}/fx-revaluations`, payload: revalPayload },
    { idx: 7, path: `/api/v1/entities/${aeId}/fiscal-periods/${fpId}/close`, payload: closePayload },
  ];

  for (const item of expectedCalls) {
    const req = captured[item.idx]!;
    assert.equal(req.method, "POST");
    assert.ok(req.url.endsWith(item.path), `Expected ${item.path}, got ${req.url}`);
    for (const h of Object.keys(req.headers)) {
      assert.ok(APPROVED_CORS_HEADERS.has(h), `Unapproved CORS header: ${h}`);
    }
    assert.ok(req.headers["idempotency-key"]);
    assert.ok(req.headers["x-request-hash"]);
    const env = req.body as Record<string, unknown>;
    assert.equal(env.schema_version, 1);
    assert.deepEqual(env.payload, item.payload);

    const expectedHash = await computeCanonicalRequestHashV1({
      method: "POST",
      path: item.path,
      accountingEntityId: aeId,
      payload: item.payload,
    });
    assert.equal(req.headers["x-request-hash"], expectedHash, `Hash mismatch for ${item.path}`);
  }

  // CSV export uses wrapCommandEnvelope: false
  const csvExportPayload = {
    report_type: "income_statement" as const,
    locale: "en" as const,
    start_date: "2026-04-01",
    end_date: "2026-04-30",
  };
  await client.exportFinancialReportCsv(aeId, csvExportPayload);
  const csvReq = captured[8]!;
  assert.ok(csvReq.url.endsWith(`/api/v1/entities/${aeId}/reports/export-csv`));
  assert.deepEqual(csvReq.body, csvExportPayload);
  for (const h of Object.keys(csvReq.headers)) {
    assert.ok(APPROVED_CORS_HEADERS.has(h), `Unapproved CORS header on export-csv: ${h}`);
  }
});

test("2. Safe CSV serializer preserves valid negative numbers while neutralizing formula injection and leading whitespace", () => {
  assert.equal(sanitizeCsvCell("-123.45"), `"-123.45"`);
  assert.equal(sanitizeCsvCell("-100+200"), `"'-100+200"`);
  assert.equal(sanitizeCsvCell(" =SUM(A1:A2)"), `"' =SUM(A1:A2)"`);
  assert.equal(sanitizeCsvCell("\u200B=1+1"), `"'\u200B=1+1"`);
  const csv = buildSafeCsv(["Line", "Amount"], [["=CMD()", "-450.00"]]);
  assert.ok(csv.startsWith(CSV_UTF8_BOM));
  assert.ok(csv.includes(`"'=CMD()"`));
  assert.ok(csv.includes(`"-450.00"`));
});

test("3. Every hasPerm(...) key across Batch 3 views belongs to 187 canonical permissions with zero forbidden storage or USD defaults", () => {
  assert.equal(CANONICAL_PERMISSION_SET.size, 187);

  const files = fs
    .readdirSync(BATCH3_COMPONENTS_DIR)
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .map((f) => path.join(BATCH3_COMPONENTS_DIR, f));

  assert.equal(files.length, 7);

  let totalPermChecks = 0;
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const permMatches = [...src.matchAll(/hasPerm\([^,]+,\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!);
    totalPermChecks += permMatches.length;
    const invalid = permMatches.filter((k) => !CANONICAL_PERMISSION_SET.has(k));
    assert.deepEqual(invalid, [], `Invalid permission key(s) in ${path.basename(file)}: ${invalid.join(", ")}`);

    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    assert.equal(
      /\bindexedDB\b|\bopenDB\b|localStorage|sessionStorage/i.test(codeOnly),
      false,
      `Forbidden storage found in ${path.basename(file)}`
    );
    assert.equal(
      /"USD"|'USD'/.test(codeOnly),
      false,
      `Hardcoded USD literal found in ${path.basename(file)}`
    );
  }
  assert.ok(totalPermChecks >= 25, `Expected at least 25 Batch 3 RBAC checks, found ${totalPermChecks}`);
});

test("4. SSR render of LayoutShell and all 6 Batch 3 views works cleanly in Arabic RTL and English LTR", () => {
  const client = new MizanWebApiClient({
    baseUrl: "https://api.mizan.invalid",
    bearerToken: "test-token",
    isOnline: () => true,
  });

  const tenantContext = {
    workspaceId: "ws-1",
    accountingEntityId: "11111111-1111-4111-8111-111111111111",
    accountingEntityName: "Al-Mizan Holding",
    fiscalPeriodId: "22222222-2222-4222-8222-222222222222",
    branchSiteId: "site-1",
    countryCode: "SA",
    currencyCode: "SAR",
    currencyScale: 2,
    actorRoleCode: "owner",
    actorPermissions: [],
  };

  const shellHtml = renderToStaticMarkup(
    React.createElement(LayoutShell, {
      locale: "en",
      dict: getDictionary("en"),
      darkMode: false,
      isOnline: true,
      canInstall: false,
      activeSection: "treasury",
      tenantContext,
      onSelectSection: () => {},
      onToggleLocale: () => {},
      onToggleDarkMode: () => {},
      onInstallPwa: () => {},
      onWipeSession: () => {},
      children: React.createElement("div", null, "Body"),
    })
  );
  for (const id of [
    "nav-commercial",
    "nav-inventory",
    "nav-reconciliation",
    "nav-treasury",
    "nav-expenses",
    "nav-assets",
    "nav-fx",
    "nav-period_close",
    "nav-reports",
  ]) {
    assert.ok(shellHtml.includes(`data-testid="${id}"`), `Missing nav testid ${id}`);
  }

  for (const locale of ["ar", "en"] as const) {
    const tHtml = renderToStaticMarkup(
      React.createElement(TreasuryBankReconView, {
        locale,
        isOnline: true,
        tenantContext,
        entityContext: null,
        apiClient: client,
        data: EMPTY_TREASURY_BUNDLE,
        onRefreshAll: async () => {},
      })
    );
    assert.ok(tHtml.includes("M25") || tHtml.includes("Treasury"));

    const eHtml = renderToStaticMarkup(
      React.createElement(ExpenseClaimsView, {
        locale,
        isOnline: true,
        tenantContext,
        entityContext: null,
        apiClient: client,
        expenses: [],
        cashAccounts: [],
        bankAccounts: [],
        onRefreshAll: async () => {},
      })
    );
    assert.ok(eHtml.includes("M34") || eHtml.includes("Expenses"));

    const aHtml = renderToStaticMarkup(
      React.createElement(FixedAssetsView, {
        locale,
        isOnline: true,
        tenantContext,
        entityContext: null,
        apiClient: client,
        categories: [],
        assets: [],
        depreciationRuns: [],
        reconReport: null,
        cashAccounts: [],
        bankAccounts: [],
        onRefreshAll: async () => {},
      })
    );
    assert.ok(aHtml.includes("M32") || aHtml.includes("Fixed Assets"));

    const fHtml = renderToStaticMarkup(
      React.createElement(FxRatesRevalView, {
        locale,
        isOnline: true,
        tenantContext,
        entityContext: null,
        apiClient: client,
        exchangeRates: [],
        proposals: [],
        revaluations: [],
        onRefreshAll: async () => {},
      })
    );
    assert.ok(fHtml.includes("FX"));

    const pHtml = renderToStaticMarkup(
      React.createElement(PeriodCloseView, {
        locale,
        isOnline: true,
        tenantContext,
        apiClient: client,
        periods: [],
        onRefreshAll: async () => {},
      })
    );
    assert.ok(pHtml.includes("M03"));

    const rHtml = renderToStaticMarkup(
      React.createElement(FinancialReportsView, {
        locale,
        isOnline: true,
        tenantContext,
        entityContext: null,
        apiClient: client,
      })
    );
    assert.ok(rHtml.includes("M52") || rHtml.includes("Financial Reports"));
  }
});

test("5. FixedAssetsView renders depreciation workflow actions from workflow_status when SQL status is preview", () => {
  const client = new MizanWebApiClient({
    baseUrl: "https://api.mizan.invalid",
    bearerToken: "test-token",
    isOnline: () => true,
  });

  const ownerContext = {
    workspaceId: "ws-1",
    accountingEntityId: "11111111-1111-4111-8111-111111111111",
    accountingEntityName: "Al-Mizan Holding",
    fiscalPeriodId: "22222222-2222-4222-8222-222222222222",
    branchSiteId: "site-1",
    countryCode: "SA",
    currencyCode: "SAR",
    currencyScale: 2,
    actorRoleCode: "owner",
    actorPermissions: [],
  };

  const runs = [
    {
      id: "aaaaaaaa-1111-4111-8111-111111111111",
      document_number: "DEP-2026-0001",
      fiscal_period_id: ownerContext.fiscalPeriodId,
      run_date: "2026-04-30",
      status: "preview",
      workflow_status: "calculated" as const,
      total_depreciation_minor: "10000",
      journal_entry_id: null,
      reversal_of_id: null,
    },
    {
      id: "bbbbbbbb-1111-4111-8111-111111111111",
      document_number: "DEP-2026-0002",
      fiscal_period_id: ownerContext.fiscalPeriodId,
      run_date: "2026-05-31",
      status: "preview",
      workflow_status: "reviewed" as const,
      total_depreciation_minor: "10000",
      journal_entry_id: null,
      reversal_of_id: null,
    },
    {
      id: "cccccccc-1111-4111-8111-111111111111",
      document_number: "DEP-2026-0003",
      fiscal_period_id: ownerContext.fiscalPeriodId,
      run_date: "2026-06-30",
      status: "preview",
      workflow_status: "approved" as const,
      total_depreciation_minor: "10000",
      journal_entry_id: null,
      reversal_of_id: null,
    },
  ];

  const reconReport = {
    subledger_code: "FIXED_ASSETS" as const,
    gross_cost_minor: "120000",
    accum_depr_minor: "10000",
    subledger_minor: "110000",
    gl_minor: "110000",
    variance_minor: "0",
    reconciled: true,
    fail_closed_reason: null,
  };

  const htmlEn = renderToStaticMarkup(
    React.createElement(FixedAssetsView, {
      locale: "en",
      isOnline: true,
      tenantContext: ownerContext,
      entityContext: null,
      apiClient: client,
      categories: [],
      assets: [],
      depreciationRuns: runs,
      reconReport,
      cashAccounts: [],
      bankAccounts: [],
      onRefreshAll: async () => {},
    })
  );
  assert.ok(htmlEn.includes("fa-reconciliation-card"));
  assert.ok(htmlEn.includes('data-testid="fa-reconciliation-variance">0</span>'));

  const htmlAr = renderToStaticMarkup(
    React.createElement(FixedAssetsView, {
      locale: "ar",
      isOnline: true,
      tenantContext: ownerContext,
      entityContext: null,
      apiClient: client,
      categories: [],
      assets: [],
      depreciationRuns: runs,
      reconReport,
      cashAccounts: [],
      bankAccounts: [],
      onRefreshAll: async () => {},
    })
  );
  assert.ok(htmlAr.includes('data-testid="fa-reconciliation-variance">0</span>'));

  const faSource = fs.readFileSync(path.join(BATCH3_COMPONENTS_DIR, "FixedAssetsView.tsx"), "utf8");
  assert.ok(faSource.includes("const drStatus = dr.workflow_status ?? dr.status"));
  assert.equal(/dr\.status\s*===/.test(faSource), false, "FixedAssetsView must check drStatus rather than dr.status");

  const periodCloseSource = fs.readFileSync(path.join(BATCH3_COMPONENTS_DIR, "PeriodCloseView.tsx"), "utf8");
  assert.ok(periodCloseSource.includes('data-testid="checklist-ready-status"'));

  const reportsSource = fs.readFileSync(path.join(BATCH3_COMPONENTS_DIR, "FinancialReportsView.tsx"), "utf8");
  assert.ok(reportsSource.includes('data-testid="report-tb-balance-status"'));
  assert.ok(reportsSource.includes('data-testid="report-bs-balance-status"'));
  assert.ok(reportsSource.includes('data-testid="report-cf-reconciled-status"'));
  assert.ok(reportsSource.includes("period_debit_base_minor"));
  assert.ok(reportsSource.includes("current_period_unclosed_earnings_minor"));
  assert.ok(reportsSource.includes("je_document_number"));
  assert.ok(reportsSource.includes("operating_cash_flow_minor"));
});
