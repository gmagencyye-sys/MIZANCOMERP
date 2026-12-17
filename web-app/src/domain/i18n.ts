export type LocaleCode = "ar" | "en";

export interface Dictionary {
  readonly appTitle: string;
  readonly appSubtitle: string;
  readonly onlineOnlyNotice: string;
  readonly offlineLockTitle: string;
  readonly offlineLockBody: string;
  readonly installApp: string;
  readonly switchLang: string;
  readonly switchTheme: string;
  readonly wipeSession: string;
  readonly contextWorkspace: string;
  readonly contextEntity: string;
  readonly contextPeriod: string;
  readonly contextBranch: string;
  readonly navOverview: string;
  readonly navLedger: string;
  readonly navCommercial: string;
  readonly navReconciliation: string;
  readonly navInventory: string;
  readonly navTreasury: string;
  readonly navExpenses: string;
  readonly navAssets: string;
  readonly navFx: string;
  readonly navPeriodClose: string;
  readonly navReports: string;
  readonly navGovernance: string;
  readonly navOperations: string;
  readonly navOnboarding: string;
  readonly navBatches: string;
  readonly navNotifications: string;
  readonly onboardingTitle: string;
  readonly teamInvitationsTitle: string;
  readonly barcodesBatchesTitle: string;
  readonly notificationsCenterTitle: string;
  readonly signInTitle: string;
  readonly signUpTitle: string;
  readonly toggleSignUp: string;
  readonly toggleSignIn: string;
  readonly emailVerifiedBadge: string;
  readonly emailUnverifiedBadge: string;
  readonly backendConnectionTitle: string;
  readonly backendConnectionDesc: string;
  readonly apiBaseUrlLabel: string;
  readonly bearerTokenLabel: string;
  readonly entityIdLabel: string;
  readonly periodIdLabel: string;
  readonly currencyLabel: string;
  readonly connectAndRefresh: string;
  readonly unconfiguredTitle: string;
  readonly unconfiguredBody: string;
  readonly v1ModulesHeading: string;
  readonly searchModulesPlaceholder: string;
  readonly allPriorities: string;
  readonly journalHeading: string;
  readonly journalSubtitle: string;
  readonly postJournalBtn: string;
  readonly addLineBtn: string;
  readonly balancedLabel: string;
  readonly unbalancedLabel: string;
  readonly trialBalanceHeading: string;
  readonly exportCsvBtn: string;
  readonly printBtn: string;
  readonly debitNoteHeading: string;
  readonly debitNoteSubtitle: string;
  readonly pureFinancialInvariantNote: string;
  readonly postDebitNoteBtn: string;
  readonly reconciliationHeading: string;
  readonly reconciliationSubtitle: string;
  readonly strictModeLabel: string;
  readonly refreshReconciliationBtn: string;
  readonly governanceHeading: string;
  readonly governanceSubtitle: string;
  readonly auditLogHeading: string;
  readonly inventoryHeading: string;
  readonly operationsHeading: string;
  readonly idempotencyLookupTitle: string;
  readonly checkIdempotencyBtn: string;
  readonly noDataEmptyTitle: string;
  readonly noDataEmptyBody: string;
}

const AR: Dictionary = {
  appTitle: "ميزان ERP",
  appSubtitle: "مساحة الويب الموحّدة — متصلة بالخادم فقط (ADR-023)",
  onlineOnlyNotice: "اتصال مباشر بالخادم المركزي فقط — لا يوجد دفتر محلي في المتصفح",
  offlineLockTitle: "انقطع الاتصال بالشبكة — تم قفل الترحيل المالي",
  offlineLockBody:
    "تطبيق الويب يعمل بنمط Online-Only وفق ADR-023. أعد الاتصال لاستئناف القراءة والترحيل أو الاستعلام عن مفتاح منع التكرار.",
  installApp: "تثبيت التطبيق",
  switchLang: "English",
  switchTheme: "تبديل المظهر",
  wipeSession: "مسح الجلسة",
  contextWorkspace: "مساحة العمل",
  contextEntity: "المنشأة المحاسبية",
  contextPeriod: "الفترة المالية",
  contextBranch: "الفرع",
  navOverview: "المركز التشغيلي (33 وحدة)",
  navLedger: "الأستاذ العام والقيود",
  navCommercial: "الفواتير وإشعارات المدين",
  navReconciliation: "مطابقة الأستاذ المساعد",
  navInventory: "المخزون والمستودعات",
  navTreasury: "الخزينة والتسوية البنكية",
  navExpenses: "المصروفات التشغيلية",
  navAssets: "الأصول الثابتة والإهلاك",
  navFx: "أسعار الصرف وإعادة التقييم",
  navPeriodClose: "إغلاق الفترات المالية",
  navReports: "التقارير المالية الأساسية",
  navGovernance: "الصلاحيات (187) والتدقيق",
  navOperations: "العمليات واسترداد التكرار",
  navOnboarding: "تهيئة المنشأة والأوضاع الثلاثة",
  navBatches: "الباركود والدفعات وتوزيع FEFO",
  navNotifications: "مركز الإشعارات والتنبيهات",
  onboardingTitle: "معالج تهيئة المنشأة ومساحات العمل (Wave 2A)",
  teamInvitationsTitle: "إدارة دعوات الفريق وأعضاء المنشأة",
  barcodesBatchesTitle: "الباركود والعبوات وتتبع الدفعات وتوزيع FEFO (Wave 2B)",
  notificationsCenterTitle: "مركز الإشعارات وتفضيلات التنبيهات (M51)",
  signInTitle: "تسجيل الدخول",
  signUpTitle: "إنشاء حساب جديد",
  toggleSignUp: "ليس لديك حساب؟ أنشئ حساباً جديداً",
  toggleSignIn: "لديك حساب بالفعل؟ سجّل دخولك",
  emailVerifiedBadge: "البريد الإلكتروني موثّق",
  emailUnverifiedBadge: "البريد غير موثّق (مطلوب للدعوات)",
  backendConnectionTitle: "إعداد الاتصال بالخادم الموحّد (REST /api/v1)",
  backendConnectionDesc:
    "يقرأ التطبيق البيانات المالية حصرياً من الخادم الموحّد وقاعدة PostgreSQL. لا تُعرض أرقام مالية وهمية عند عدم تهيئة الاتصال.",
  apiBaseUrlLabel: "رابط الخادم (VITE_MIZAN_API_BASE_URL)",
  bearerTokenLabel: "رمز مصادقة Firebase Bearer (اختياري للجلسة الحالية)",
  entityIdLabel: "معرّف المنشأة المحاسبية (UUID)",
  periodIdLabel: "معرّف الفترة المالية (UUID)",
  currencyLabel: "العملة والدقة",
  connectAndRefresh: "تحديث من الخادم",
  unconfiguredTitle: "لم يتم ربط الخادم المالي بعد",
  unconfiguredBody:
    "أدخل رابط الخادم الموحّد ومعرّف المنشأة المحاسبية لجلب ميزان المراجعة والمطابقة وسجل التدقيق الحقيقي من PostgreSQL.",
  v1ModulesHeading: "دليل وحدات الإصدار V1.0 المعتمدة (33 وحدة)",
  searchModulesPlaceholder: "ابحث برمز الوحدة (M01..M58) أو الاسم أو المسار...",
  allPriorities: "كل الأولويات",
  journalHeading: "ترحيل القيد المحاسبي المزدوج (BigInt)",
  journalSubtitle: "التحقق اللحظي من التوازن بالوحدات الصغرى قبل الإرسال مع مفتاح منع التكرار وبصمة SHA-256.",
  postJournalBtn: "ترحيل القيد للخادم",
  addLineBtn: "إضافة سطر قيد",
  balancedLabel: "القيد متوازن",
  unbalancedLabel: "القيد غير متوازن",
  trialBalanceHeading: "ميزان المراجعة المباشر",
  exportCsvBtn: "تصدير CSV آمن",
  printBtn: "طباعة",
  debitNoteHeading: "إشعار مدين مالي صرف (M17 — Pure Financial Debit Note)",
  debitNoteSubtitle: "يخفّض حساب المورد (AP) مقابل حساب التسوية دون أي أصناف مخزنية (يُحظر item_id).",
  pureFinancialInvariantNote:
    "عقد مالي صرف: لا يقبل أي معرّف صنف (item_id) أو حركة مخزنية؛ يرحّل قيداً مزدوجاً ذرياً يخفض الذمم الدائنة فقط.",
  postDebitNoteBtn: "ترحيل إشعار المدين",
  reconciliationHeading: "مطابقة الأستاذ المساعد مع الأستاذ العام (Fail-Closed)",
  reconciliationSubtitle:
    "فحص الفروقات بين الدفاتر المساعدة (AR / AP / المخزون / النقدية) وحسابات الرقابة في الأستاذ العام.",
  strictModeLabel: "وضع التدقيق الصارم (?strict=true يرجع HTTP 409 عند أي عدم تطابق)",
  refreshReconciliationBtn: "تشغيل المطابقة الحية",
  governanceHeading: "مصفوفة الصلاحيات المعيارية (187 صلاحية — OD-2026-12-13-05)",
  governanceSubtitle: "184 صلاحية ERP أساسية + 3 صلاحيات هوية ووسائط (Deny-by-Default).",
  auditLogHeading: "سجل التدقيق غير القابل للتلاعب (audit_logs)",
  inventoryHeading: "المخزون والمستودعات وحراس CON-05",
  operationsHeading: "الخزينة والأصول واسترداد مفتاح منع التكرار",
  idempotencyLookupTitle: "الاستعلام عن حالة عملية غامضة عبر Idempotency-Key",
  checkIdempotencyBtn: "تحقق من حالة المفتاح",
  noDataEmptyTitle: "لا توجد سجلات محمّلة حالياً",
  noDataEmptyBody: "اربط الخادم الموحّد ثم اضغط تحديث لجلب البيانات الحقيقية للمنشأة المختارة.",
};

const EN: Dictionary = {
  appTitle: "MIZAN ERP",
  appSubtitle: "Unified Web Workspace — Online-Only (ADR-023)",
  onlineOnlyNotice: "Direct central backend only — zero local browser ledger",
  offlineLockTitle: "Network Disconnected — Financial Posting Locked",
  offlineLockBody:
    "MIZAN Web ERP operates strictly Online-Only per ADR-023. Reconnect to load ledgers, post entries, or query idempotency status.",
  installApp: "Install App",
  switchLang: "العربية",
  switchTheme: "Toggle Theme",
  wipeSession: "Wipe Session",
  contextWorkspace: "Workspace",
  contextEntity: "Accounting Entity",
  contextPeriod: "Fiscal Period",
  contextBranch: "Branch",
  navOverview: "Operations Hub (33 Modules)",
  navLedger: "General Ledger & Journals",
  navCommercial: "Invoices & Debit Notes",
  navReconciliation: "Subledger Reconciliation",
  navInventory: "Inventory & Warehouses",
  navTreasury: "Treasury & Bank Recon",
  navExpenses: "Operating Expenses",
  navAssets: "Fixed Assets & Depr.",
  navFx: "FX Rates & Revaluation",
  navPeriodClose: "Fiscal Period Closing",
  navReports: "Core Financial Reports",
  navGovernance: "RBAC (187) & Audit Log",
  navOperations: "Operations & Recovery",
  navOnboarding: "Onboarding & 3 Modes",
  navBatches: "Barcodes, Batches & FEFO",
  navNotifications: "Notifications Center",
  onboardingTitle: "Entity & Workspace Onboarding Wizard (Wave 2A)",
  teamInvitationsTitle: "Team Invitations & Member Roles",
  barcodesBatchesTitle: "Barcodes, Packaging, Batches & FEFO Simulation (Wave 2B)",
  notificationsCenterTitle: "Notifications Feed & Alert Preferences (M51)",
  signInTitle: "Sign In",
  signUpTitle: "Create Account",
  toggleSignUp: "Need an account? Sign up",
  toggleSignIn: "Already have an account? Sign in",
  emailVerifiedBadge: "Email Verified",
  emailUnverifiedBadge: "Email Unverified (required for team invites)",
  backendConnectionTitle: "Unified Backend Connection (REST /api/v1)",
  backendConnectionDesc:
    "All financial statements and ledger mutations execute exclusively against the unified Node.js + PostgreSQL backend. Zero fabricated figures are shown when unconfigured.",
  apiBaseUrlLabel: "Backend API Base URL (VITE_MIZAN_API_BASE_URL)",
  bearerTokenLabel: "Firebase Bearer Token (in-memory session only)",
  entityIdLabel: "Accounting Entity ID (UUID)",
  periodIdLabel: "Fiscal Period ID (UUID)",
  currencyLabel: "Currency & Scale",
  connectAndRefresh: "Sync from Backend",
  unconfiguredTitle: "Backend Endpoint Not Configured",
  unconfiguredBody:
    "Configure the unified backend base URL and accounting entity UUID to load live Trial Balance, Subledger Reconciliation, and Audit Logs from PostgreSQL.",
  v1ModulesHeading: "Authoritative V1.0 Module Directory (33 Modules)",
  searchModulesPlaceholder: "Search by module code (M01..M58), name, or canonical path...",
  allPriorities: "All Priorities",
  journalHeading: "Double-Entry Journal Posting (BigInt Minor Units)",
  journalSubtitle: "Live exact integer balance validation with Idempotency-Key and canonical SHA-256 request hash.",
  postJournalBtn: "Post Journal Entry",
  addLineBtn: "Add Journal Line",
  balancedLabel: "Balanced",
  unbalancedLabel: "Unbalanced",
  trialBalanceHeading: "Live Trial Balance",
  exportCsvBtn: "Safe CSV Export",
  printBtn: "Print",
  debitNoteHeading: "Pure Financial Debit Note (M17)",
  debitNoteSubtitle: "Reduces Accounts Payable against an offset account with zero inventory items (item_id prohibited).",
  pureFinancialInvariantNote:
    "Pure financial contract: inventory item_id is strictly rejected; posts an atomic double-entry reducing AP only.",
  postDebitNoteBtn: "Post Debit Note",
  reconciliationHeading: "Subledger-to-GL Reconciliation (Fail-Closed)",
  reconciliationSubtitle:
    "Verifies exact minor-unit alignment between AR, AP, Inventory, and Cash subledgers and GL control accounts.",
  strictModeLabel: "Strict Audit Mode (?strict=true returns HTTP 409 on any unmapped or mismatched subledger)",
  refreshReconciliationBtn: "Run Live Reconciliation",
  governanceHeading: "Canonical 187-Permission RBAC Catalog (OD-2026-12-13-05)",
  governanceSubtitle: "184 core ERP permissions + 3 dedicated media/identity keys (Deny-by-Default).",
  auditLogHeading: "Immutable Audit Log (audit_logs)",
  inventoryHeading: "Inventory, FIFO Layers & Warehouses (CON-05)",
  operationsHeading: "Treasury, Fixed Assets & Idempotency Recovery",
  idempotencyLookupTitle: "Ambiguous Network Mutation Recovery (Idempotency-Key Lookup)",
  checkIdempotencyBtn: "Query Idempotency Key",
  noDataEmptyTitle: "No Live Records Loaded",
  noDataEmptyBody: "Connect the unified backend endpoint and click Sync to fetch live entity records.",
};

export function getDictionary(locale: LocaleCode): Dictionary {
  return locale === "ar" ? AR : EN;
}
