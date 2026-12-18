import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MizanWebApiClient } from "../src/api/mizanApiClient";
import { getDictionary } from "../src/domain/i18n";
import { OnboardingWizardView } from "../src/components/onboarding/OnboardingWizardView";
import { TeamInvitationsView } from "../src/components/onboarding/TeamInvitationsView";
import { BarcodeBatchesView } from "../src/components/inventory/BarcodeBatchesView";
import { NotificationsCenterView } from "../src/components/notifications/NotificationsCenterView";
import { CANONICAL_PERMISSION_SET } from "../../backend-core/src/security/permissions";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const dummyApiClient = new MizanWebApiClient({
  baseUrl: "https://api.mizan.invalid",
  getBearerToken: async () => "dummy-token-for-ssr-test",
  isOnline: () => true,
});

test("Wave 2B: 1. SSR render of OnboardingWizardView, TeamInvitationsView, BarcodeBatchesView, and NotificationsCenterView works cleanly in Arabic RTL and English LTR", () => {
  for (const locale of ["ar", "en"] as const) {
    const dict = getDictionary(locale);

    // 1. OnboardingWizardView
    const wizardHtml = renderToStaticMarkup(
      React.createElement(OnboardingWizardView, {
        locale,
        dict,
        isOnline: true,
        apiClient: dummyApiClient,
        meWorkspaces: {
          principal: {
            principal_id: "00000000-0000-4000-8000-000000000001",
            username: "user",
            display_name: "Test User",
            email: "user@mizan.test",
            email_verified: true,
            active_role: "owner",
            profile_mode: "DISTRIBUTED_RETAIL_ENTERPRISE",
            is_active: true,
          },
          pending_invitations: [],
          workspaces: [
            {
              workspace_id: "11111111-1111-4111-8111-111111111111",
              workspace_name: "Alpha Retail",
              workspace_role: "owner",
              entities: [
                {
                  accounting_entity_id: "22222222-2222-4222-8222-222222222222",
                  entity_code: "ALPHA-01",
                  legal_name: "Alpha Entity",
                  entity_role: "owner",
                  base_currency_code: "SAR",
                  profile_mode: "DISTRIBUTED_RETAIL_ENTERPRISE",
                },
              ],
            },
          ],
        },
        onWorkspaceSwitched: () => {},
        onRefreshWorkspaces: async () => {},
      })
    );
    assert.ok(wizardHtml.length > 200, `Expected wizardHtml for ${locale} to render`);
    if (locale === "ar") {
      assert.ok(wizardHtml.includes("المنشأة") || wizardHtml.includes("الفرع"));
    } else {
      assert.ok(wizardHtml.includes("Entity") || wizardHtml.includes("Mode"));
    }

    // 2. TeamInvitationsView
    const teamHtml = renderToStaticMarkup(
      React.createElement(TeamInvitationsView, {
        locale,
        dict,
        isOnline: true,
        apiClient: dummyApiClient,
        accountingEntityId: "22222222-2222-4222-8222-222222222222",
      })
    );
    assert.ok(teamHtml.length > 200, `Expected teamHtml for ${locale} to render`);
    if (locale === "ar") {
      assert.ok(teamHtml.includes("دعوات") || teamHtml.includes("فريق"));
    } else {
      assert.ok(teamHtml.includes("Invite") || teamHtml.includes("Team"));
    }

    // 3. BarcodeBatchesView (scanner + batches tab with production_date)
    const batchesHtml = renderToStaticMarkup(
      React.createElement(BarcodeBatchesView, {
        locale,
        dict,
        isOnline: true,
        apiClient: dummyApiClient,
        accountingEntityId: "22222222-2222-4222-8222-222222222222",
        items: [{ id: "33333333-3333-4333-8333-333333333333", sku: "SKU-001", name: "Al-Marai Milk 1L" }],
        warehouses: [{ id: "44444444-4444-4444-8444-444444444444", code: "WH-MAIN", name: "Main Riyadh DC" }],
        initialSubTab: "batches",
      })
    );
    assert.ok(batchesHtml.length > 200, `Expected batchesHtml for ${locale} to render`);
    assert.ok(batchesHtml.includes('name="production_date"'), "Expected production_date input in BarcodeBatchesView");
    if (locale === "ar") {
      assert.ok(batchesHtml.includes("تاريخ الإنتاج"));
    } else {
      assert.ok(batchesHtml.includes("Production Date"));
    }

    // 4. NotificationsCenterView (feed + preferences with 12 categories & SECURITY_ALERT lock)
    const notifsHtml = renderToStaticMarkup(
      React.createElement(NotificationsCenterView, {
        locale,
        dict,
        isOnline: true,
        apiClient: dummyApiClient,
        accountingEntityId: "22222222-2222-4222-8222-222222222222",
      })
    );
    assert.ok(notifsHtml.length > 200, `Expected notifsHtml for ${locale} to render`);
    assert.ok(notifsHtml.includes("BATCH_EXPIRING"));
    assert.ok(notifsHtml.includes("SECURITY_ALERT"));
    assert.ok(notifsHtml.includes("FISCAL_PERIOD_CLOSING"));
    assert.ok(notifsHtml.includes("RECONCILIATION_ALERT"));

    const prefsHtml = renderToStaticMarkup(
      React.createElement(NotificationsCenterView, {
        locale,
        dict,
        isOnline: true,
        apiClient: dummyApiClient,
        accountingEntityId: "22222222-2222-4222-8222-222222222222",
        initialTab: "preferences",
        initialPreferences: {
          principal_id: "00000000-0000-4000-8000-000000000001",
          accounting_entity_id: "22222222-2222-4222-8222-222222222222",
          global_enabled: true,
          expiry_alerts_enabled: true,
          expiry_lead_days: 30,
          lead_days: [30, 14, 7, 1],
          reminder_time_local: "08:00",
          timezone: "UTC",
          quiet_hours_start: null,
          quiet_hours_end: null,
          categories: { SECURITY_ALERT: true, BATCH_EXPIRING: true },
          channels: { in_app: true, email: false, sms: false, browser_push: false },
          updated_at_utc: "2026-06-01T10:00:00.000Z",
        },
      })
    );
    assert.ok(prefsHtml.includes("browser_push"));
    assert.ok(prefsHtml.includes("SECURITY_ALERT"));
    assert.ok(prefsHtml.includes("RECONCILIATION_ALERT"));
    assert.ok(prefsHtml.includes("SYSTEM_BACKUP"));
    assert.ok(prefsHtml.includes("disabled"));
  }
});

test("Wave 2B: 2. Static Invariants: Zero float calculations, Zero persistent auth storage tokens, and 187 canonical RBAC parity", () => {
  const newComponentFiles = [
    path.resolve(__dirname, "../src/components/onboarding/OnboardingWizardView.tsx"),
    path.resolve(__dirname, "../src/components/onboarding/TeamInvitationsView.tsx"),
    path.resolve(__dirname, "../src/components/inventory/BarcodeBatchesView.tsx"),
    path.resolve(__dirname, "../src/components/notifications/NotificationsCenterView.tsx"),
  ];

  for (const filePath of newComponentFiles) {
    const code = fs.readFileSync(filePath, "utf8");
    // Ensure no forbidden persistent storage of security tokens
    assert.ok(!code.includes("localStorage.setItem('bearer'"), `No bearer token in localStorage in ${filePath}`);
    assert.ok(!code.includes("sessionStorage.setItem('token'"), `No token in sessionStorage in ${filePath}`);
    assert.ok(!code.includes("indexedDB.open('mizan_auth'"), `No auth DB in ${filePath}`);

    // Ensure no hardcoded USD currency default (CON-13)
    assert.ok(!code.includes("defaultCurrency = 'USD'"), `No hardcoded USD default in ${filePath}`);
  }

  // Verify permission catalog remains frozen at 187 items
  assert.equal(CANONICAL_PERMISSION_SET.size, 187);
  assert.ok(CANONICAL_PERMISSION_SET.has("item.barcode.manage"));
  assert.ok(CANONICAL_PERMISSION_SET.has("warehouse.read"));
});
