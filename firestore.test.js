const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const DATABASE_ID = "ai-studio-android-mizanacc-702f625d-c89e-4208-8d92-9d77be99a84a";

let testEnv;

function pastDate() {
  return new Date(Date.now() - 2000);
}

before(async () => {
  const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: parseInt(portStr, 10),
      rules: fs.readFileSync(path.join(__dirname, "firestore.rules"), "utf8"),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

function dbFor(uid, tokenOptions = undefined) {
  const ctx = uid
    ? testEnv.authenticatedContext(uid, tokenOptions)
    : testEnv.unauthenticatedContext();
  return ctx.firestore({ databaseId: DATABASE_ID });
}

/**
 * Seeds historical Firestore documents with security rules bypassed so we can verify:
 * 1) Historical read-only access remains intact for active members without data loss.
 * 2) Direct client writes to financial/membership/invite collections are DENIED even for owners (CON-10).
 */
async function seedHistoricalWorkspace(wsId = "ws-hist-1", ts = pastDate()) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = ctx.firestore({ databaseId: DATABASE_ID });
    const wsRef = adminDb.collection("workspaces").doc(wsId);

    await wsRef.set({
      ownerUid: "owner-uid",
      companyLocalId: "co-1",
      legalNameAr: "شركة النور للتجارة",
      legalNameEn: "Al-Noor Trading",
      baseCurrencyCode: "YER",
      businessSize: "enterprise",
      enabledModulesCsv: "pos,commercial,inventory,reports",
      country: "YE",
      taxNumber: "",
      memberUids: ["owner-uid", "active-emp-uid", "suspended-emp-uid"],
      createdAt: ts,
      updatedAt: ts,
    });

    await wsRef.collection("members").doc("active-emp-uid").set({
      workspaceId: wsId,
      uid: "active-emp-uid",
      displayNameAr: "خالد المحاسب",
      email: "accountant@example.com",
      role: "accountant",
      active: true,
      createdAt: ts,
      updatedAt: ts,
    });

    await wsRef.collection("members").doc("suspended-emp-uid").set({
      workspaceId: wsId,
      uid: "suspended-emp-uid",
      displayNameAr: "موظف موقوف",
      email: "suspended@example.com",
      role: "operator",
      active: false,
      createdAt: ts,
      updatedAt: ts,
    });

    await wsRef.collection("branches").doc("br-1").set({
      workspaceId: wsId,
      companyId: "co-1",
      code: "B01",
      nameAr: "الفرع الرئيسي",
      active: true,
      createdAt: ts,
      updatedAt: ts,
    });

    await wsRef.collection("journalEntries").doc("je-hist-1").set({
      workspaceId: wsId,
      companyId: "co-1",
      entryNumber: 1,
      entryDate: "2026-12-08",
      description: "قيد تاريخي محفوظ",
      idempotencyKey: "je-hist-1",
      createdByUid: "owner-uid",
      lines: [
        { lineNo: 1, accountId: "acc-1010", currencyCode: "YER", amountMinor: 100000, exchangeRate: "1.000000", baseAmountMinor: 100000 },
        { lineNo: 2, accountId: "acc-3010", currencyCode: "YER", amountMinor: -100000, exchangeRate: "1.000000", baseAmountMinor: -100000 },
      ],
      createdAt: ts,
    });

    await wsRef.collection("invoices").doc("inv-hist-1").set({
      workspaceId: wsId,
      companyId: "co-1",
      invoiceType: "sales",
      invoiceNumber: "INV-0001",
      currencyCode: "YER",
      totalMinor: 50000,
      paidMinor: 50000,
      status: "paid",
      idempotencyKey: "inv-hist-1",
      createdByUid: "owner-uid",
      createdAt: ts,
      updatedAt: ts,
    });

    await wsRef.collection("vouchers").doc("vch-hist-1").set({
      workspaceId: wsId,
      companyId: "co-1",
      voucherType: "receipt",
      voucherNumber: "RC-0001",
      voucherDate: "2026-12-08",
      currencyCode: "YER",
      amountMinor: 25000,
      idempotencyKey: "vch-hist-1",
      createdByUid: "owner-uid",
      createdAt: ts,
    });

    await wsRef.collection("auditLogs").doc("aud-hist-1").set({
      actorUid: "owner-uid",
      action: "HISTORICAL_POST",
      entityTable: "journalEntries",
      entityId: "je-hist-1",
      summary: "Historical record",
      createdAt: ts,
    });

    await wsRef.collection("inventory").doc("item-hist-1").set({
      workspaceId: wsId,
      sku: "SKU-001",
      qtyScaled: 100,
      updatedAt: ts,
    });

    await wsRef.collection("rentalAssets").doc("asset-hist-1").set({
      workspaceId: wsId,
      code: "CAR-01",
      purchaseCostMinor: 1000000,
      createdAt: ts,
    });

    await wsRef.collection("subscription").doc("current").set({
      planTier: "free",
      expiryDateIso: "",
      updatedAt: ts,
    });

    await adminDb.collection("invites").doc("HIST01").set({
      inviteCode: "HIST01",
      workspaceId: wsId,
      companyNameAr: "شركة النور",
      employeeNameAr: "موظف تاريخي",
      role: "operator",
      ownerUid: "owner-uid",
      status: "active",
      createdAt: ts,
      updatedAt: ts,
    });
  });

  return ts;
}

test("unauthenticated and anonymous users are strictly denied across all collections", async () => {
  const ts = await seedHistoricalWorkspace("ws-anon-check");
  const unauthDb = dbFor(null);
  const anonProviderDb = dbFor("anon-uid", { firebase: { sign_in_provider: "anonymous" } });

  await assertFails(unauthDb.collection("users").doc("u1").get());
  await assertFails(unauthDb.collection("workspaces").doc("ws-anon-check").get());
  await assertFails(unauthDb.collection("invites").doc("HIST01").get());

  // Anonymous Firebase Auth MUST be denied even for users profile and beta_feedback
  await assertFails(
    anonProviderDb.collection("users").doc("anon-uid").set({
      uid: "anon-uid",
      displayName: "Anonymous",
      email: "",
      activeWorkspaceId: "",
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(
    anonProviderDb.collection("beta_feedback").doc("fb-anon-auth").set({
      uid: "anon-uid",
      category: "bug",
      message: "Anonymous feedback must be blocked",
      appVersion: "3.3.0",
      createdAt: ts,
    })
  );
});

test("CON-10 LOCKDOWN: even workspace owner CANNOT write journalEntries, invoices, vouchers, inventory, rentals, branches, or auditLogs", async () => {
  const ts = await seedHistoricalWorkspace("ws-fin-lock");
  const ownerDb = dbFor("owner-uid", { firebase: { sign_in_provider: "google.com" } });
  const wsRef = ownerDb.collection("workspaces").doc("ws-fin-lock");

  // 1. Journal Entries: create, update, delete ALL DENIED
  await assertFails(
    wsRef.collection("journalEntries").doc("je-new-1").set({
      workspaceId: "ws-fin-lock",
      companyId: "co-1",
      entryNumber: 2,
      entryDate: "2026-12-13",
      description: "محاولة كتابة قيد مالي مباشر",
      idempotencyKey: "je-new-1",
      createdByUid: "owner-uid",
      lines: [
        { lineNo: 1, accountId: "a1", currencyCode: "YER", amountMinor: 500, exchangeRate: "1.000000", baseAmountMinor: 500 },
        { lineNo: 2, accountId: "a2", currencyCode: "YER", amountMinor: -500, exchangeRate: "1.000000", baseAmountMinor: -500 },
      ],
      createdAt: ts,
    })
  );
  await assertFails(wsRef.collection("journalEntries").doc("je-hist-1").update({ description: "tamper" }));
  await assertFails(wsRef.collection("journalEntries").doc("je-hist-1").delete());

  // 2. Invoices: create, update, delete ALL DENIED
  await assertFails(
    wsRef.collection("invoices").doc("inv-new-1").set({
      workspaceId: "ws-fin-lock",
      companyId: "co-1",
      invoiceType: "sales",
      invoiceNumber: "INV-0002",
      currencyCode: "YER",
      totalMinor: 10000,
      paidMinor: 10000,
      status: "paid",
      idempotencyKey: "inv-new-1",
      createdByUid: "owner-uid",
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(wsRef.collection("invoices").doc("inv-hist-1").update({ status: "void", updatedAt: pastDate() }));
  await assertFails(wsRef.collection("invoices").doc("inv-hist-1").delete());

  // 3. Vouchers: create, update, delete ALL DENIED
  await assertFails(
    wsRef.collection("vouchers").doc("vch-new-1").set({
      workspaceId: "ws-fin-lock",
      companyId: "co-1",
      voucherType: "payment",
      voucherNumber: "PY-0001",
      voucherDate: "2026-12-13",
      currencyCode: "YER",
      amountMinor: 5000,
      idempotencyKey: "vch-new-1",
      createdByUid: "owner-uid",
      createdAt: ts,
    })
  );
  await assertFails(wsRef.collection("vouchers").doc("vch-hist-1").update({ amountMinor: 1 }));
  await assertFails(wsRef.collection("vouchers").doc("vch-hist-1").delete());

  // 4. Financial Audit Logs: create, update, delete ALL DENIED
  await assertFails(
    wsRef.collection("auditLogs").doc("aud-new-1").set({
      actorUid: "owner-uid",
      action: "CLIENT_FORGED_AUDIT",
      entityTable: "journalEntries",
      entityId: "je-new-1",
      summary: "Forged audit",
      createdAt: ts,
    })
  );
  await assertFails(wsRef.collection("auditLogs").doc("aud-hist-1").update({ summary: "altered" }));
  await assertFails(wsRef.collection("auditLogs").doc("aud-hist-1").delete());

  // 5. Inventory, Stock Movements, Branches & Rentals: ALL client writes DENIED
  await assertFails(wsRef.collection("inventory").doc("item-new").set({ workspaceId: "ws-fin-lock", sku: "SKU-2", qtyScaled: 50 }));
  await assertFails(wsRef.collection("stockMovements").doc("sm-new").set({ workspaceId: "ws-fin-lock", qtyScaled: 10 }));
  await assertFails(
    wsRef.collection("branches").doc("br-new").set({
      workspaceId: "ws-fin-lock",
      companyId: "co-1",
      code: "B02",
      nameAr: "فرع جديد",
      active: true,
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(
    wsRef.collection("rentalAssets").doc("ra-new").set({
      workspaceId: "ws-fin-lock",
      code: "CAR-02",
      purchaseCostMinor: 500000,
      createdAt: ts,
    })
  );
  await assertFails(
    wsRef.collection("rentalContracts").doc("rc-new").set({
      workspaceId: "ws-fin-lock",
      rateOrTotalMinor: 500000,
      createdAt: ts,
    })
  );
  await assertFails(
    wsRef.collection("rentalInstallments").doc("ri-new").set({
      workspaceId: "ws-fin-lock",
      amountMinor: 10000,
      createdAt: ts,
    })
  );
  await assertFails(
    wsRef.collection("rentalMaintenanceLogs").doc("rm-new").set({
      workspaceId: "ws-fin-lock",
      costMinor: 10000,
      createdAt: ts,
    })
  );
});

test("CON-10 LOCKDOWN: direct client writes to workspaces, members, roles, and invites are DENIED even for owner", async () => {
  const ts = await seedHistoricalWorkspace("ws-mem-lock");
  const ownerDb = dbFor("owner-uid", { firebase: { sign_in_provider: "google.com" } });
  const empDb = dbFor("active-emp-uid", { firebase: { sign_in_provider: "google.com" } });
  const strangerDb = dbFor("stranger-uid", { firebase: { sign_in_provider: "google.com" } });

  // Creating or modifying a workspace directly from client MUST fail
  await assertFails(
    ownerDb.collection("workspaces").doc("ws-brand-new").set({
      ownerUid: "owner-uid",
      companyLocalId: "co-2",
      legalNameAr: "شركة جديدة",
      baseCurrencyCode: "SAR",
      businessSize: "shop",
      memberUids: ["owner-uid"],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(
    ownerDb.collection("workspaces").doc("ws-mem-lock").update({
      legalNameAr: "اسم معدل مباشرة",
      updatedAt: pastDate(),
    })
  );
  await assertFails(ownerDb.collection("workspaces").doc("ws-mem-lock").delete());

  // Creating, updating role, or deleting members directly from client MUST fail even for owner
  await assertFails(
    ownerDb.collection("workspaces").doc("ws-mem-lock").collection("members").doc("new-uid").set({
      workspaceId: "ws-mem-lock",
      uid: "new-uid",
      displayNameAr: "عضو جديد",
      role: "admin",
      active: true,
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(
    ownerDb.collection("workspaces").doc("ws-mem-lock").collection("members").doc("active-emp-uid").update({
      role: "admin",
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    empDb.collection("workspaces").doc("ws-mem-lock").collection("members").doc("active-emp-uid").update({
      role: "owner",
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    ownerDb.collection("workspaces").doc("ws-mem-lock").collection("members").doc("active-emp-uid").delete()
  );

  // Creating, claiming, or revoking invites directly from client MUST fail
  await assertFails(
    ownerDb.collection("invites").doc("NEW123").set({
      inviteCode: "NEW123",
      workspaceId: "ws-mem-lock",
      companyNameAr: "شركة النور",
      employeeNameAr: "جديد",
      role: "operator",
      ownerUid: "owner-uid",
      status: "active",
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertFails(
    strangerDb.collection("invites").doc("HIST01").update({
      status: "claimed",
      claimedByUid: "stranger-uid",
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    ownerDb.collection("invites").doc("HIST01").update({
      status: "revoked",
      updatedAt: pastDate(),
    })
  );
  await assertFails(ownerDb.collection("invites").doc("HIST01").delete());
});

test("historical read-only access succeeds for active members and FAILS for suspended members and strangers", async () => {
  await seedHistoricalWorkspace("ws-hist-read");
  const ownerDb = dbFor("owner-uid", { firebase: { sign_in_provider: "google.com" } });
  const activeEmpDb = dbFor("active-emp-uid", { firebase: { sign_in_provider: "google.com" } });
  const suspendedEmpDb = dbFor("suspended-emp-uid", { firebase: { sign_in_provider: "google.com" } });
  const strangerDb = dbFor("stranger-uid", { firebase: { sign_in_provider: "google.com" } });

  // Owner & active historical employee CAN read historical data
  for (const db of [ownerDb, activeEmpDb]) {
    const ws = db.collection("workspaces").doc("ws-hist-read");
    await assertSucceeds(ws.get());
    await assertSucceeds(ws.collection("journalEntries").doc("je-hist-1").get());
    await assertSucceeds(ws.collection("invoices").doc("inv-hist-1").get());
    await assertSucceeds(ws.collection("vouchers").doc("vch-hist-1").get());
    await assertSucceeds(ws.collection("auditLogs").doc("aud-hist-1").get());
    await assertSucceeds(ws.collection("branches").doc("br-1").get());
    await assertSucceeds(ws.collection("inventory").doc("item-hist-1").get());
    await assertSucceeds(ws.collection("rentalAssets").doc("asset-hist-1").get());
    await assertSucceeds(ws.collection("subscription").doc("current").get());
  }
  await assertSucceeds(ownerDb.collection("invites").doc("HIST01").get());
  await assertFails(activeEmpDb.collection("invites").doc("HIST01").get());

  // Suspended employee & stranger CANNOT read historical workspace or subcollections
  for (const db of [suspendedEmpDb, strangerDb]) {
    const ws = db.collection("workspaces").doc("ws-hist-read");
    await assertFails(ws.get());
    await assertFails(ws.collection("journalEntries").doc("je-hist-1").get());
    await assertFails(ws.collection("invoices").doc("inv-hist-1").get());
    await assertFails(ws.collection("vouchers").doc("vch-hist-1").get());
    await assertFails(ws.collection("auditLogs").doc("aud-hist-1").get());
    await assertFails(ws.collection("subscription").doc("current").get());
  }
});

test("approved non-financial operations remain functional: users profile, beta_feedback, quotaUsage (CON-12), and read-only subscription", async () => {
  const ts = await seedHistoricalWorkspace("ws-nonfin");
  const ownerDb = dbFor("owner-uid", { firebase: { sign_in_provider: "google.com" } });
  const strangerDb = dbFor("stranger-uid", { firebase: { sign_in_provider: "google.com" } });

  // 1. User profile CRUD (self only, immutable createdAt, no delete)
  await assertSucceeds(
    ownerDb.collection("users").doc("owner-uid").set({
      uid: "owner-uid",
      displayName: "أحمد المالك",
      email: "owner@example.com",
      activeWorkspaceId: "ws-nonfin",
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    ownerDb.collection("users").doc("owner-uid").update({
      activeWorkspaceId: "ws-other",
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    ownerDb.collection("users").doc("owner-uid").update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: pastDate(),
    })
  );
  await assertFails(ownerDb.collection("users").doc("owner-uid").delete());
  await assertFails(strangerDb.collection("users").doc("owner-uid").get());

  // 2. Beta feedback: create-only, anti-spoofing, no read/update/delete
  const fbRef = ownerDb.collection("beta_feedback").doc("fb-ok-1");
  await assertSucceeds(
    fbRef.set({
      uid: "owner-uid",
      category: "feature",
      message: "ملاحظة غير مالية صالحة للتجربة",
      appVersion: "3.3.0",
      createdAt: ts,
    })
  );
  await assertFails(fbRef.get());
  await assertFails(fbRef.update({ message: "tampered" }));
  await assertFails(fbRef.delete());
  await assertFails(
    ownerDb.collection("beta_feedback").doc("fb-spoof").set({
      uid: "stranger-uid",
      category: "bug",
      message: "spoofed uid",
      appVersion: "3.3.0",
      createdAt: ts,
    })
  );

  // 3. Subscription: strictly read-only even for owner
  const subRef = ownerDb.collection("workspaces").doc("ws-nonfin").collection("subscription").doc("current");
  await assertSucceeds(subRef.get());
  await assertFails(subRef.set({ planTier: "business_annual", updatedAt: ts }));

  // 4. Quota usage (CON-12): monotonic create/update with capped ad bonuses, no decrement, no delete
  const quotaRef = ownerDb.collection("workspaces").doc("ws-nonfin").collection("quotaUsage").doc("2026-12");
  await assertFails(
    quotaRef.set({
      periodKey: "2026-12",
      opsUsed: 0,
      pdfUsed: 0,
      aiScansUsed: 0,
      aiAdvisorUsed: 0,
      bonusOpsFromAds: 999,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    quotaRef.set({
      periodKey: "2026-12",
      opsUsed: 5,
      pdfUsed: 1,
      aiScansUsed: 0,
      aiAdvisorUsed: 0,
      bonusOpsFromAds: 0,
      bonusPdfFromAds: 0,
      bonusCatalogFromAds: 0,
      bonusRentalContractsFromAds: 0,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    quotaRef.update({
      opsUsed: 9,
      pdfUsed: 2,
      bonusOpsFromAds: 5,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    quotaRef.update({
      opsUsed: 2,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    quotaRef.update({
      bonusOpsFromAds: 500,
      updatedAt: pastDate(),
    })
  );
  await assertFails(quotaRef.delete());
});

test("Wave 1A-1 Firestore Security Closure: strict workspace list, user profile keys allowlist, and beta feedback keys allowlist", async () => {
  const ts = await seedHistoricalWorkspace("ws-wave1a");
  const ownerDb = dbFor("owner-uid", { firebase: { sign_in_provider: "google.com" } });
  const empDb = dbFor("active-emp-uid", { firebase: { sign_in_provider: "google.com" } });
  const strangerDb = dbFor("stranger-uid", { firebase: { sign_in_provider: "google.com" } });

  // 1. Workspace list query: owner can list their own workspaces; employee or stranger cannot list all workspaces
  const ownerListQuery = ownerDb.collection("workspaces").where("ownerUid", "==", "owner-uid");
  await assertSucceeds(ownerListQuery.get());

  const empListQuery = empDb.collection("workspaces").where("ownerUid", "==", "owner-uid");
  await assertFails(empListQuery.get());

  const strangerUnfilteredList = strangerDb.collection("workspaces");
  await assertFails(strangerUnfilteredList.get());

  // 2. User profile strict schema allowlist: extra fields MUST fail
  await assertFails(
    ownerDb.collection("users").doc("owner-uid").set({
      uid: "owner-uid",
      displayName: "أحمد المالك",
      email: "owner@example.com",
      activeWorkspaceId: "ws-wave1a",
      role: "admin", // FORBIDDEN EXTRA KEY
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // 3. Beta feedback strict schema allowlist: extra fields MUST fail
  await assertFails(
    ownerDb.collection("beta_feedback").doc("fb-extra-fields").set({
      uid: "owner-uid",
      category: "bug",
      message: "محاولة تمرير حقول غير مصرح بها",
      appVersion: "3.3.0",
      isAdmin: true, // FORBIDDEN EXTRA KEY
      createdAt: ts,
    })
  );

  // 4. Beta feedback with valid optional uiMode and screenName succeeds
  await assertSucceeds(
    ownerDb.collection("beta_feedback").doc("fb-with-ui-screen").set({
      uid: "owner-uid",
      category: "feature",
      message: "اقتراح مع حقول الواجهة والشاشة الصالحة",
      appVersion: "3.3.0",
      uiMode: "dark",
      screenName: "SupportFeedbackScreen",
      createdAt: ts,
    })
  );
});

test("Wave 1A-1.1: workspaces memberUids query list vs get enforcement for active and suspended members", async () => {
  await seedHistoricalWorkspace("ws-member-query-test");
  const activeEmpDb = dbFor("active-emp-uid", { firebase: { sign_in_provider: "google.com" } });
  const suspendedEmpDb = dbFor("suspended-emp-uid", { firebase: { sign_in_provider: "google.com" } });

  // 1. Active employee memberUids list query MUST fail (list rule restricted to ownerUid == uid)
  const activeEmpListQuery = activeEmpDb
    .collection("workspaces")
    .where("memberUids", "array-contains", "active-emp-uid");
  await assertFails(activeEmpListQuery.get());

  // 2. Active employee individual get for historical doc MUST succeed
  const activeEmpDocGet = activeEmpDb.collection("workspaces").doc("ws-member-query-test");
  await assertSucceeds(activeEmpDocGet.get());

  // 3. Suspended employee memberUids list query MUST fail
  const suspendedEmpListQuery = suspendedEmpDb
    .collection("workspaces")
    .where("memberUids", "array-contains", "suspended-emp-uid");
  await assertFails(suspendedEmpListQuery.get());

  // 4. Suspended employee individual get for historical doc MUST ALSO fail (active == false in members)
  const suspendedEmpDocGet = suspendedEmpDb.collection("workspaces").doc("ws-member-query-test");
  await assertFails(suspendedEmpDocGet.get());
});


