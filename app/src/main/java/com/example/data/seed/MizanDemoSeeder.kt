package com.example.data.seed

import com.example.data.local.MizanDatabase
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.EntryCounterEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.prefs.AppPreferencesState
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.CommercialRepository
import com.example.data.repository.HrAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.domain.model.CreateTradeOrderCommand
import com.example.domain.model.DepreciationMethod
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.SaveJournalDraftCommand
import com.example.domain.model.TradeOrderLineCommand
import com.example.domain.model.TradeOrderType
import com.example.domain.model.ValuationMethod
import com.example.domain.model.VoucherType
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import java.time.Instant

/**
 * Populates a 100% double-entry balanced multi-currency enterprise ERP dataset on first launch.
 * Every seeded transaction runs through the real domain repositories so SQLite integrity triggers,
 * posting maps, RBAC, Maker-Checker approvals, POS shifts, trade orders, and HR/Payroll are live immediately.
 */
class MizanDemoSeeder(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository,
    private val advancedAccountingRepository: AdvancedAccountingRepository,
    private val commercialRepository: CommercialRepository,
    private val posAndTradeRepository: PosAndTradeRepository,
    private val hrAndGovernanceRepository: HrAndGovernanceRepository
) {
    /**
     * Seeds the isolated Demo Environment ONLY when explicitly requested by the user.
     * Never called automatically on app first launch.
     */
    suspend fun ensureDemoSeeded(): String {
        val ledgerDao = db.ledgerDao()
        val existingDemo = ledgerDao.getActiveCompanies().firstOrNull { it.isDemo }
        if (existingDemo != null) return existingDemo.id
        seedIfEmpty()
        return ledgerDao.getActiveCompanies().firstOrNull { it.isDemo }?.id
            ?: AppPreferencesState.DEFAULT_COMPANY_A_ID
    }

    /**
     * Archives existing demo companies and seeds a clean fresh demo sandbox on demand.
     */
    suspend fun resetDemoEnvironment(): String {
        val ledgerDao = db.ledgerDao()
        ledgerDao.getActiveCompanies().filter { it.isDemo }.forEach { demo ->
            ledgerDao.updateCompany(demo.copy(isActive = false))
        }
        val freshCompanyId = "demo-${java.util.UUID.randomUUID().toString().take(8)}"
        seedDemoCompanyInternal(freshCompanyId)
        return freshCompanyId
    }

    suspend fun seedIfEmpty() {
        val ledgerDao = db.ledgerDao()
        if (ledgerDao.getCompanyById(AppPreferencesState.DEFAULT_COMPANY_A_ID) != null) {
            val existingA = ledgerDao.getCompanyById(AppPreferencesState.DEFAULT_COMPANY_A_ID)
            if (existingA != null && !existingA.isActive) {
                ledgerDao.updateCompany(existingA.copy(isActive = true, isDemo = true))
            }
            return
        }

        val commercialDao = db.commercialDao()
        val enterpriseDao = db.enterpriseDao()
        val growthDao = db.growthDao()
        val companyA = AppPreferencesState.DEFAULT_COMPANY_A_ID
        val companyB = AppPreferencesState.DEFAULT_COMPANY_B_ID
        val nowIso = Instant.now().toString()

        // 1. Demo Companies (Explicitly isolated with isDemo = true)
        ledgerDao.insertCompany(
            CompanyEntity(
                id = companyA,
                legalNameAr = "شركة صنعاء للتجارة والتوريد (تجريبي)",
                legalNameEn = "Sanaa Trading & Supply Co. (Demo)",
                taxNumber = "301984220000003",
                baseCurrencyCode = "YER",
                isActive = true,
                country = "YE",
                commercialReg = "CR-2026-4410",
                phone = "777100200",
                address = "صنعاء — شارع الستين الجنوبي",
                businessSize = "enterprise",
                isDemo = true,
                devicePrefix = "B01-DEMO",
                defaultTaxBps = 500,
                logoTag = "صت"
            )
        )
        ledgerDao.insertCompany(
            CompanyEntity(
                id = companyB,
                legalNameAr = "مؤسسة عدن للاستيراد واللوجستيات (تجريبي)",
                legalNameEn = "Aden Import & Logistics Est. (Demo)",
                taxNumber = "402771905000003",
                baseCurrencyCode = "SAR",
                isActive = true,
                country = "SA",
                commercialReg = "CR-2026-8821",
                phone = "500112233",
                address = "عدن — المنطقة الحرة",
                businessSize = "shop",
                isDemo = true,
                devicePrefix = "B01-DEMO",
                defaultTaxBps = 1500,
                logoTag = "عل"
            )
        )
        ledgerDao.upsertCounter(EntryCounterEntity(companyA, 0L, 1000L))
        ledgerDao.upsertCounter(EntryCounterEntity(companyB, 0L, 2000L))

        // Seed demo branches for Multi-Branch profitability comparison
        growthDao.insertBranch(
            BranchEntity("br-a-main", companyA, "B01", "الفرع الرئيسي — صنعاء", "Main Branch — Sanaa", "صنعاء", "777100200", "أحمد المالك", isMain = true, isActive = true, createdAt = nowIso)
        )
        growthDao.insertBranch(
            BranchEntity("br-a-hadda", companyA, "B02", "فرع حدة التجاري", "Hadda Retail Branch", "صنعاء — حدة", "777100201", "يوسف أمين الصندوق", isMain = false, isActive = true, createdAt = nowIso)
        )
        growthDao.insertBranch(
            BranchEntity("br-b-main", companyB, "B01", "فرع الميناء الرئيسي", "Main Port Branch", "عدن", "500112233", "طارق مالك المؤسسة", isMain = true, isActive = true, createdAt = nowIso)
        )

        // 2. Local RBAC Users (5 roles for Company A + default Owner for Company B)
        fun buildUser(
            id: String,
            companyId: String,
            username: String,
            nameAr: String,
            nameEn: String,
            role: MizanRole,
            pin: String
        ): LocalUserEntity {
            val salt = RbacEngine.generateSaltHex()
            val hash = RbacEngine.hashPin(pin, salt)
            return LocalUserEntity(
                id = id,
                companyId = companyId,
                username = username,
                displayNameAr = nameAr,
                displayNameEn = nameEn,
                role = role.dbValue,
                pinSaltHex = salt,
                pinHashHex = hash,
                isActive = true,
                createdAt = nowIso
            )
        }

        val usersA = listOf(
            buildUser(AppPreferencesState.DEFAULT_OWNER_USER_ID, companyA, "owner", "أحمد المالك", "Ahmed (Owner)", MizanRole.OWNER, "1111"),
            buildUser("usr-a-admin", companyA, "admin", "سارة المدير المالي", "Sarah (Admin)", MizanRole.ADMIN, "2222"),
            buildUser("usr-a-acc", companyA, "accountant", "خالد المحاسب الأول", "Khalid (Accountant)", MizanRole.ACCOUNTANT, "3333"),
            buildUser("usr-a-pos", companyA, "cashier", "يوسف أمين الصندوق", "Yousef (POS Cashier)", MizanRole.OPERATOR, "4444"),
            buildUser("usr-a-viewer", companyA, "auditor", "مريم المراجع الداخلي", "Mariam (Auditor)", MizanRole.VIEWER, "5555")
        )
        val usersB = listOf(
            buildUser("usr-b-owner", companyB, "owner", "طارق مالك مؤسسة عدن", "Tariq (Owner)", MizanRole.OWNER, "1111"),
            buildUser("usr-b-acc", companyB, "accountant", "ندى المحاسبة", "Nada (Accountant)", MizanRole.ACCOUNTANT, "3333")
        )
        (usersA + usersB).forEach { enterpriseDao.insertLocalUser(it) }

        // 3. Currencies (YER, SAR, USD)
        listOf(
            CurrencyEntity(companyA, "YER", "الريال اليمني", "Yemeni Rial", "ر.ي", 2, 2, isBase = true),
            CurrencyEntity(companyA, "SAR", "الريال السعودي", "Saudi Riyal", "ر.س", 2, 2, isBase = false),
            CurrencyEntity(companyA, "USD", "الدولار الأمريكي", "US Dollar", "$", 2, 2, isBase = false),
            CurrencyEntity(companyB, "SAR", "الريال السعودي", "Saudi Riyal", "ر.س", 2, 2, isBase = true),
            CurrencyEntity(companyB, "YER", "الريال اليمني", "Yemeni Rial", "ر.ي", 2, 2, isBase = false),
            CurrencyEntity(companyB, "USD", "الدولار الأمريكي", "US Dollar", "$", 2, 2, isBase = false)
        ).forEach { ledgerDao.insertCurrency(it) }

        // 4. Exchange Rates (Direct Quote: Base Major / Foreign Major)
        listOf(
            ExchangeRateEntity("fx-a-usd-1", companyA, "USD", "YER", "2026-11-01", "535.000000", "central-market", 1, null, nowIso),
            ExchangeRateEntity("fx-a-sar-1", companyA, "SAR", "YER", "2026-11-01", "142.500000", "central-market", 1, null, nowIso),
            ExchangeRateEntity("fx-b-usd-1", companyB, "USD", "SAR", "2026-11-01", "3.750000", "sama-peg", 1, null, nowIso)
        ).forEach { ledgerDao.insertExchangeRate(it) }

        // 5. Fiscal Periods
        listOf(
            FiscalPeriodEntity("fp-a-2026-q4", companyA, "FY2026-Q4", "الربع الرابع 2026", "Q4 2026", "2026-10-01", "2026-12-31", "open", null),
            FiscalPeriodEntity("fp-a-2026-q3", companyA, "FY2026-Q3", "الربع الثالث 2026 (مغلقة)", "Q3 2026 (Closed)", "2026-07-01", "2026-09-30", "closed", "2026-10-05T09:00:00Z"),
            FiscalPeriodEntity("fp-b-2026-q4", companyB, "FY2026-Q4", "الربع الرابع 2026", "Q4 2026", "2026-10-01", "2026-12-31", "open", null)
        ).forEach { ledgerDao.insertFiscalPeriod(it) }

        // 6. Hierarchical Chart of Accounts (Summary Parent nodes + Postable Leaf nodes)
        val accountsA = listOf(
            // Non-postable summary parents
            LedgerAccountEntity("acc-a-1000", companyA, "1000", "الأصول", "Assets", "asset", "debit", "YER", false, true, null, false),
            LedgerAccountEntity("acc-a-2000", companyA, "2000", "الالتزامات", "Liabilities", "liability", "credit", "YER", false, true, null, false),
            LedgerAccountEntity("acc-a-3000", companyA, "3000", "حقوق الملكية", "Equity", "equity", "credit", "YER", false, true, null, false),
            LedgerAccountEntity("acc-a-4000", companyA, "4000", "الإيرادات", "Revenue", "revenue", "credit", "YER", false, true, null, false),
            LedgerAccountEntity("acc-a-5000", companyA, "5000", "المصروفات والتكاليف", "Expenses & Costs", "expense", "debit", "YER", false, true, null, false),
            // Postable leaf accounts
            LedgerAccountEntity("acc-a-1010", companyA, "1010", "الصندوق الرئيسي (ريال يمني)", "Main Cashbox (YER)", "asset", "debit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1020", companyA, "1020", "الخزينة السعودية (ريال سعودي)", "Saudi Cashbox (SAR)", "asset", "debit", "SAR", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1030", companyA, "1030", "البنك التجاري (دولار أمريكي)", "Commercial Bank (USD)", "asset", "debit", "USD", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1040", companyA, "1040", "بنك الكريمي الإسلامي (ريال يمني)", "Al-Kuraimi Bank (YER)", "asset", "debit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1110", companyA, "1110", "الذمم المدينة — العملاء (ريال يمني)", "Accounts Receivable (YER)", "asset", "debit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1210", companyA, "1210", "مخزون البضاعة الجاهزة (ريال يمني)", "Merchandise Inventory (YER)", "asset", "debit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1510", companyA, "1510", "أجهزة ومعدات مكتبية وتقنية", "Office & IT Equipment", "asset", "debit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-1590", companyA, "1590", "مجمع إهلاك الأجهزة والمعدات", "Accumulated Depreciation", "asset", "credit", "YER", false, true, "acc-a-1000", true),
            LedgerAccountEntity("acc-a-2010", companyA, "2010", "الموردون الخارجيون (ريال سعودي)", "Foreign Suppliers (SAR)", "liability", "credit", "SAR", false, true, "acc-a-2000", true),
            LedgerAccountEntity("acc-a-2020", companyA, "2020", "الموردون المحليون (ريال يمني)", "Local Suppliers (YER)", "liability", "credit", "YER", false, true, "acc-a-2000", true),
            LedgerAccountEntity("acc-a-2110", companyA, "2110", "ضريبة المبيعات / القيمة المضافة", "Sales Tax / VAT Payable", "liability", "credit", "YER", false, true, "acc-a-2000", true),
            LedgerAccountEntity("acc-a-2210", companyA, "2210", "الرواتب والأجور المستحقة الدفع", "Accrued Salaries Payable", "liability", "credit", "YER", false, true, "acc-a-2000", true),
            LedgerAccountEntity("acc-a-2220", companyA, "2220", "ذمم مطالبات مصروفات الموظفين", "Employee Expense Claims Payable", "liability", "credit", "YER", false, true, "acc-a-2000", true),
            LedgerAccountEntity("acc-a-3010", companyA, "3010", "رأس المال المدفوع (ريال يمني)", "Paid-In Capital (YER)", "equity", "credit", "YER", false, true, "acc-a-3000", true),
            LedgerAccountEntity("acc-a-3100", companyA, "3100", "الأرباح المبقاة (ريال يمني)", "Retained Earnings (YER)", "equity", "credit", "YER", false, true, "acc-a-3000", true),
            LedgerAccountEntity("acc-a-4010", companyA, "4010", "إيرادات المبيعات (ريال يمني)", "Sales Revenue (YER)", "revenue", "credit", "YER", false, true, "acc-a-4000", true),
            LedgerAccountEntity("acc-a-4210", companyA, "4210", "أرباح وخسائر فروق العملة (FX)", "FX Revaluation & Realized Gain/Loss", "revenue", "credit", "YER", false, true, "acc-a-4000", true),
            LedgerAccountEntity("acc-a-4220", companyA, "4220", "أرباح وخسائر استبعاد الأصول الثابتة", "Fixed Asset Disposal Gain/Loss", "revenue", "credit", "YER", false, true, "acc-a-4000", true),
            LedgerAccountEntity("acc-a-5010", companyA, "5010", "مصروفات التشغيل والإيجار", "Operating & Rent Expense", "expense", "debit", "YER", false, true, "acc-a-5000", true),
            LedgerAccountEntity("acc-a-5110", companyA, "5110", "تكلفة البضاعة المباعة (COGS)", "Cost of Goods Sold", "expense", "debit", "YER", false, true, "acc-a-5000", true),
            LedgerAccountEntity("acc-a-5210", companyA, "5210", "مصروف الإهلاك الشهري", "Monthly Depreciation Expense", "expense", "debit", "YER", false, true, "acc-a-5000", true),
            LedgerAccountEntity("acc-a-5310", companyA, "5310", "مصروف الرواتب والأجور", "Salaries & Wages Expense", "expense", "debit", "YER", false, true, "acc-a-5000", true),
            LedgerAccountEntity("acc-a-5410", companyA, "5410", "فروق جرد الصندوق (عجز / زيادة)", "Cash Over & Short Variance", "expense", "debit", "YER", false, true, "acc-a-5000", true),
            LedgerAccountEntity("acc-a-9010", companyA, "9010", "مركز الصرف — ريال يمني", "FX Position — YER", "fx_position", "debit", "YER", true, true, null, true),
            LedgerAccountEntity("acc-a-9020", companyA, "9020", "مركز الصرف — ريال سعودي", "FX Position — SAR", "fx_position", "debit", "SAR", true, true, null, true),
            LedgerAccountEntity("acc-a-9030", companyA, "9030", "مركز الصرف — دولار أمريكي", "FX Position — USD", "fx_position", "debit", "USD", true, true, null, true)
        )
        val accountsB = listOf(
            LedgerAccountEntity("acc-b-1010", companyB, "1010", "الصندوق الرئيسي (ريال سعودي)", "Main Cashbox (SAR)", "asset", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-1030", companyB, "1030", "حساب البنك (دولار أمريكي)", "Bank Account (USD)", "asset", "debit", "USD", false),
            LedgerAccountEntity("acc-b-1110", companyB, "1110", "ذمم العملاء (ريال سعودي)", "Accounts Receivable (SAR)", "asset", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-1210", companyB, "1210", "المخزون (ريال سعودي)", "Inventory (SAR)", "asset", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-2020", companyB, "2020", "ذمم الموردين (ريال سعودي)", "Accounts Payable (SAR)", "liability", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-2110", companyB, "2110", "ضريبة القيمة المضافة (ريال سعودي)", "VAT Payable (SAR)", "liability", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-2210", companyB, "2210", "رواتب مستحقة الدفع (ريال سعودي)", "Payroll Payable (SAR)", "liability", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-2220", companyB, "2220", "ذمم مطالبات المصروفات (ريال سعودي)", "Expense Claims Payable (SAR)", "liability", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-3010", companyB, "3010", "رأس المال (ريال سعودي)", "Capital (SAR)", "equity", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-3100", companyB, "3100", "الأرباح المبقاة (ريال سعودي)", "Retained Earnings (SAR)", "equity", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-4010", companyB, "4010", "إيرادات اللوجستيات (ريال سعودي)", "Logistics Revenue (SAR)", "revenue", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-4210", companyB, "4210", "فروق العملة (ريال سعودي)", "FX Gain/Loss (SAR)", "revenue", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-4220", companyB, "4220", "أرباح وخسائر استبعاد الأصول", "Asset Disposal Gain/Loss (SAR)", "revenue", "credit", "SAR", false),
            LedgerAccountEntity("acc-b-5010", companyB, "5010", "مصروفات تشغيلية (ريال سعودي)", "Operating Expenses (SAR)", "expense", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-5110", companyB, "5110", "تكلفة البضاعة المباعة (ريال سعودي)", "COGS (SAR)", "expense", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-5310", companyB, "5310", "مصروف الرواتب (ريال سعودي)", "Payroll Expense (SAR)", "expense", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-5410", companyB, "5410", "فروق جرد الصندوق (ريال سعودي)", "Cash Variance (SAR)", "expense", "debit", "SAR", false),
            LedgerAccountEntity("acc-b-9010", companyB, "9010", "مركز الصرف — ريال سعودي", "FX Position — SAR", "fx_position", "debit", "SAR", true),
            LedgerAccountEntity("acc-b-9030", companyB, "9030", "مركز الصرف — دولار أمريكي", "FX Position — USD", "fx_position", "debit", "USD", true)
        )
        (accountsA + accountsB).forEach { ledgerDao.insertAccount(it) }

        // 7. Versioned AE-Scoped Posting Maps (All 14 keys for Company A & Company B)
        fun seedPostingMaps(companyId: String, prefix: String) = listOf(
            PostingMapEntity("pm-$prefix-sales", companyId, PostingMapKeys.SALES_REVENUE, 1, "acc-$prefix-4010", "إيرادات المبيعات", "Sales Revenue", true, nowIso),
            PostingMapEntity("pm-$prefix-ar", companyId, PostingMapKeys.AR_CONTROL, 1, "acc-$prefix-1110", "حساب مراقبة الذمم المدينة", "Accounts Receivable Control", true, nowIso),
            PostingMapEntity("pm-$prefix-ap", companyId, PostingMapKeys.AP_CONTROL, 1, "acc-$prefix-2020", "حساب مراقبة الذمم الدائنة", "Accounts Payable Control", true, nowIso),
            PostingMapEntity("pm-$prefix-inv", companyId, PostingMapKeys.INVENTORY_ASSET, 1, "acc-$prefix-1210", "حساب أصل المخزون", "Inventory Asset Control", true, nowIso),
            PostingMapEntity("pm-$prefix-cogs", companyId, PostingMapKeys.COGS_EXPENSE, 1, "acc-$prefix-5110", "تكلفة البضاعة المباعة", "Cost of Goods Sold", true, nowIso),
            PostingMapEntity("pm-$prefix-vat", companyId, PostingMapKeys.VAT_PAYABLE, 1, "acc-$prefix-2110", "ضريبة المبيعات / القيمة المضافة", "VAT / Sales Tax Payable", true, nowIso),
            PostingMapEntity("pm-$prefix-fx", companyId, PostingMapKeys.FX_GAIN_LOSS, 1, "acc-$prefix-4210", "أرباح وخسائر فروق العملة", "FX Gain / Loss", true, nowIso),
            PostingMapEntity("pm-$prefix-re", companyId, PostingMapKeys.RETAINED_EARNINGS, 1, "acc-$prefix-3100", "الأرباح المبقاة", "Retained Earnings", true, nowIso),
            PostingMapEntity("pm-$prefix-open", companyId, PostingMapKeys.OPENING_EQUITY, 1, "acc-$prefix-3010", "حقوق الملكية الافتتاحية", "Opening Equity", true, nowIso),
            PostingMapEntity("pm-$prefix-payexp", companyId, PostingMapKeys.PAYROLL_EXPENSE, 1, "acc-$prefix-5310", "مصروف الرواتب والأجور", "Payroll Expense", true, nowIso),
            PostingMapEntity("pm-$prefix-paypay", companyId, PostingMapKeys.PAYROLL_PAYABLE, 1, "acc-$prefix-2210", "الرواتب المستحقة الدفع", "Payroll Payable", true, nowIso),
            PostingMapEntity("pm-$prefix-cashvar", companyId, PostingMapKeys.CASH_VARIANCE, 1, "acc-$prefix-5410", "فروق جرد الصندوق", "Cash Over/Short Variance", true, nowIso),
            PostingMapEntity("pm-$prefix-fadisp", companyId, PostingMapKeys.ASSET_DISPOSAL_GAIN_LOSS, 1, "acc-$prefix-4220", "أرباح وخسائر استبعاد الأصول", "Asset Disposal Gain/Loss", true, nowIso),
            PostingMapEntity("pm-$prefix-exppay", companyId, PostingMapKeys.EXPENSE_PAYABLE, 1, "acc-$prefix-2220", "ذمم مطالبات المصروفات", "Employee Expense Claims Payable", true, nowIso)
        )
        (seedPostingMaps(companyA, "a") + seedPostingMaps(companyB, "b")).forEach {
            enterpriseDao.upsertPostingMap(it)
        }

        // 8. Tax Rates, Warehouses, Treasury Accounts & Rational Units of Measure (UoM)
        listOf(
            TaxRateEntity("tax-a-0", companyA, "EXEMPT-0", "معفى من الضريبة (0%)", "Tax Exempt (0%)", 0, "acc-a-2110"),
            TaxRateEntity("tax-a-5", companyA, "YE-GST-5", "ضريبة المبيعات اليمنية (5%)", "Yemen Sales Tax (5%)", 500, "acc-a-2110"),
            TaxRateEntity("tax-a-15", companyA, "SA-VAT-15", "ضريبة القيمة المضافة (15%)", "GCC VAT (15%)", 1500, "acc-a-2110")
        ).forEach { commercialDao.insertTaxRate(it) }

        listOf(
            WarehouseEntity("wh-a-main", companyA, "WH-01", "المستودع الرئيسي — صنعاء", "Main Warehouse — Sanaa", "شارع الستين الجنوبي", false),
            WarehouseEntity("wh-a-branch", companyA, "WH-02", "مستودع التوزيع — حدة", "Distribution Hub — Hadda", "حي حدة التجاري", false),
            WarehouseEntity("wh-b-main", companyB, "WH-B1", "مستودع الميناء — عدن", "Port Warehouse — Aden", "المنطقة الحرة", false)
        ).forEach { commercialDao.insertWarehouse(it) }

        listOf(
            TreasuryAccountEntity("trs-a-cash", companyA, "cashbox", "الصندوق الرئيسي (ريال يمني)", "Main Cashbox (YER)", "", "CASH-MAIN-01", "YER", "acc-a-1010"),
            TreasuryAccountEntity("trs-a-bank-yer", companyA, "bank", "بنك الكريمي الإسلامي (ريال يمني)", "Al-Kuraimi Bank (YER)", "بنك الكريمي", "YE-KRM-300481920", "YER", "acc-a-1040"),
            TreasuryAccountEntity("trs-a-bank-usd", companyA, "bank", "البنك التجاري (دولار أمريكي)", "Commercial Bank (USD)", "البنك التجاري اليمني", "YE-YCB-99412008", "USD", "acc-a-1030"),
            TreasuryAccountEntity("trs-b-cash", companyB, "cashbox", "الصندوق الرئيسي (ريال سعودي)", "Main Cashbox (SAR)", "", "CASH-B-01", "SAR", "acc-b-1010")
        ).forEach { commercialDao.insertTreasuryAccount(it) }

        posAndTradeRepository.saveUnitOfMeasure(companyA, "EA", "قطعة", "Each", "EA", 1L, 1L, AppPreferencesState.DEFAULT_OWNER_USER_ID)
        posAndTradeRepository.saveUnitOfMeasure(companyA, "BOX", "صندوق (12 قطعة)", "Box (12 EA)", "EA", 12L, 1L, AppPreferencesState.DEFAULT_OWNER_USER_ID)
        posAndTradeRepository.saveUnitOfMeasure(companyA, "CTN", "كرتون (24 قطعة)", "Carton (24 EA)", "EA", 24L, 1L, AppPreferencesState.DEFAULT_OWNER_USER_ID)
        posAndTradeRepository.saveUnitOfMeasure(companyA, "KG", "كيلوجرام", "Kilogram", "KG", 1L, 1L, AppPreferencesState.DEFAULT_OWNER_USER_ID)
        posAndTradeRepository.saveUnitOfMeasure(companyA, "G", "جرام (1/1000 كجم)", "Gram (1/1000 KG)", "KG", 1L, 1000L, AppPreferencesState.DEFAULT_OWNER_USER_ID)

        // 9. Seed Core Multi-Currency Journal Entries (Company A)
        ledgerRepository.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyA,
                fiscalPeriodId = "fp-a-2026-q4",
                entryDate = "2026-11-01",
                description = "إثبات رأس المال الافتتاحي في الصندوق الرئيسي بالريال اليمني",
                idempotencyKey = "seed-a-capital-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID,
                lines = listOf(
                    PostingDraftLine("acc-a-1010", "YER", 2_500_000_000L, "1.000000", "إيداع رأس المال بالصندوق"),
                    PostingDraftLine("acc-a-3010", "YER", -2_500_000_000L, "1.000000", "إثبات رأس المال المدفوع")
                )
            )
        )

        // FX Purchase: $10,000 USD @ 535.000000 YER/USD via fx_position clearing
        ledgerRepository.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyA,
                fiscalPeriodId = "fp-a-2026-q4",
                entryDate = "2026-11-05",
                description = "شراء 10,000 دولار أمريكي بسعر صرف تاريخي 535.000000 عبر مركز الصرف",
                idempotencyKey = "seed-a-fx-usd-002",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID,
                lines = listOf(
                    PostingDraftLine("acc-a-1030", "USD", 1_000_000L, "535.000000", "تغذية الحساب البنكي بالدولار"),
                    PostingDraftLine("acc-a-9030", "USD", -1_000_000L, "535.000000", "مقابل مركز صرف الدولار"),
                    PostingDraftLine("acc-a-9010", "YER", 535_000_000L, "1.000000", "مقابل مركز صرف الريال اليمني"),
                    PostingDraftLine("acc-a-1010", "YER", -535_000_000L, "1.000000", "صرف نقدي مقابل شراء الدولار")
                )
            )
        )

        // FX Purchase: 15,000 SAR @ 142.500000 YER/SAR
        ledgerRepository.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyA,
                fiscalPeriodId = "fp-a-2026-q4",
                entryDate = "2026-11-08",
                description = "تغذية الخزينة السعودية بمبلغ 15,000 ر.س بسعر صرف 142.500000",
                idempotencyKey = "seed-a-fx-sar-003",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID,
                lines = listOf(
                    PostingDraftLine("acc-a-1020", "SAR", 1_500_000L, "142.500000", "توريد للخزينة السعودية"),
                    PostingDraftLine("acc-a-9020", "SAR", -1_500_000L, "142.500000", "مقابل مركز صرف السعودي"),
                    PostingDraftLine("acc-a-9010", "YER", 213_750_000L, "1.000000", "مقابل مركز صرف اليمني"),
                    PostingDraftLine("acc-a-1010", "YER", -213_750_000L, "1.000000", "صرف نقدي لشراء الريال السعودي")
                )
            )
        )

        // Transfer to Al-Kuraimi Bank (5,000,000.00 YER)
        commercialRepository.postVoucher(
            PostVoucherCommand(
                companyId = companyA,
                voucherType = VoucherType.TRANSFER,
                voucherDate = "2026-11-10",
                fiscalPeriodId = "fp-a-2026-q4",
                treasuryAccountId = "trs-a-cash",
                targetTreasuryAccountId = "trs-a-bank-yer",
                counterpartyAccountId = "acc-a-1040",
                currencyCode = "YER",
                exchangeRate = "1.000000",
                amountMinor = 500_000_000L,
                description = "تغذية حساب بنك الكريمي الإسلامي من الصندوق الرئيسي",
                idempotencyKey = "seed-a-vch-trf-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
            )
        )

        // 10. Parties & Inventory Items
        val customer1 = commercialRepository.createParty(
            companyId = companyA,
            partyType = PartyType.CUSTOMER,
            code = "CUS-001",
            nameAr = "مجموعة اليمن الحديثة للتجزئة",
            nameEn = "Modern Yemen Retail Group",
            taxNumber = "YE-700112233",
            phone = "777123456",
            email = "accounts@modernyemen.ye",
            address = "صنعاء — شارع الزبيري",
            currencyCode = "YER",
            creditLimitMinor = 1_500_000_000L,
            ledgerAccountId = "acc-a-1110",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )
        val supplier1 = commercialRepository.createParty(
            companyId = companyA,
            partyType = PartyType.SUPPLIER,
            code = "SUP-001",
            nameAr = "شركة الرواد لتوريد الأنظمة والمستلزمات",
            nameEn = "Al-Ruwad Tech Supplies Co.",
            taxNumber = "YE-800445566",
            phone = "771987654",
            email = "billing@alruwad.ye",
            address = "صنعاء — المنطقة الصناعية",
            currencyCode = "YER",
            creditLimitMinor = 2_000_000_000L,
            ledgerAccountId = "acc-a-2020",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )

        val itemPrinter = commercialRepository.createInventoryItem(
            companyId = companyA,
            sku = "POS-80MM-PRO",
            barcode = "6281000450012",
            nameAr = "طابعة فواتير حرارية 80mm احترافية",
            nameEn = "80mm Thermal POS Printer Pro",
            categoryAr = "أجهزة نقاط البيع",
            unitAr = "جهاز",
            valuationMethod = ValuationMethod.WEIGHTED_AVG,
            currencyCode = "YER",
            salePriceMinor = 6_500_000L,
            initialCostMinor = 4_200_000L,
            reorderLevelScaled = 500L,
            inventoryAccountId = "acc-a-1210",
            cogsAccountId = "acc-a-5110",
            revenueAccountId = "acc-a-4010",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )
        val itemScanner = commercialRepository.createInventoryItem(
            companyId = companyA,
            sku = "BAR-2D-WIRELESS",
            barcode = "6281000450098",
            nameAr = "قارئ باركود لاسلكي ثنائي الأبعاد 2D",
            nameEn = "2D Wireless Barcode Scanner",
            categoryAr = "أجهزة نقاط البيع",
            unitAr = "جهاز",
            valuationMethod = ValuationMethod.FIFO,
            currencyCode = "YER",
            salePriceMinor = 3_800_000L,
            initialCostMinor = 2_400_000L,
            reorderLevelScaled = 800L,
            inventoryAccountId = "acc-a-1210",
            cogsAccountId = "acc-a-5110",
            revenueAccountId = "acc-a-4010",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )

        // 11. Purchase & Sales Invoices
        commercialRepository.postInvoice(
            PostInvoiceCommand(
                companyId = companyA,
                invoiceType = InvoiceType.PURCHASE,
                partyId = supplier1.id,
                fiscalPeriodId = "fp-a-2026-q4",
                issueDate = "2026-11-12",
                dueDate = "2026-12-12",
                currencyCode = "YER",
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                settlementAccountId = null,
                notes = "توريد دفعة أجهزة نقاط بيع للمستودع الرئيسي",
                idempotencyKey = "seed-a-pinv-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID,
                lines = listOf(
                    InvoiceLineCommand(itemPrinter.id, "wh-a-main", itemPrinter.nameAr, 2000L, 4_200_000L, 0L, 500),
                    InvoiceLineCommand(itemScanner.id, "wh-a-main", itemScanner.nameAr, 1500L, 2_400_000L, 0L, 500)
                )
            )
        )

        commercialRepository.postInvoice(
            PostInvoiceCommand(
                companyId = companyA,
                invoiceType = InvoiceType.SALES,
                partyId = customer1.id,
                fiscalPeriodId = "fp-a-2026-q4",
                issueDate = "2026-11-18",
                dueDate = "2026-12-18",
                currencyCode = "YER",
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                settlementAccountId = null,
                notes = "تجهيز فروع مجموعة اليمن الحديثة بأجهزة نقاط البيع",
                idempotencyKey = "seed-a-sinv-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID,
                lines = listOf(
                    InvoiceLineCommand(itemPrinter.id, "wh-a-main", itemPrinter.nameAr, 800L, 6_500_000L, 0L, 500),
                    InvoiceLineCommand(itemScanner.id, "wh-a-main", itemScanner.nameAr, 1000L, 3_800_000L, 0L, 500)
                )
            )
        )

        // 12. Vouchers
        commercialRepository.postVoucher(
            PostVoucherCommand(
                companyId = companyA,
                voucherType = VoucherType.RECEIPT,
                voucherDate = "2026-11-22",
                fiscalPeriodId = "fp-a-2026-q4",
                treasuryAccountId = "trs-a-bank-yer",
                counterpartyAccountId = "acc-a-1110",
                partyId = customer1.id,
                currencyCode = "YER",
                exchangeRate = "1.000000",
                amountMinor = 50_000_000L,
                description = "دفعة تحت الحساب من مجموعة اليمن الحديثة",
                idempotencyKey = "seed-a-vch-rcpt-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
            )
        )
        commercialRepository.postVoucher(
            PostVoucherCommand(
                companyId = companyA,
                voucherType = VoucherType.EXPENSE,
                voucherDate = "2026-11-25",
                fiscalPeriodId = "fp-a-2026-q4",
                treasuryAccountId = "trs-a-cash",
                counterpartyAccountId = "acc-a-5010",
                currencyCode = "YER",
                exchangeRate = "1.000000",
                amountMinor = 35_000_000L,
                description = "سداد إيجار المقر والمستودع لشهر نوفمبر 2026",
                idempotencyKey = "seed-a-vch-exp-001",
                actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
            )
        )

        // 13. Fixed Asset + Monthly Depreciation Run
        val serverAsset = commercialRepository.registerFixedAsset(
            companyId = companyA,
            assetCode = "FA-IT-001",
            nameAr = "خادم محاسبة وشبكة داخلية متكاملة",
            nameEn = "Accounting Server & Network Rack",
            categoryAr = "أجهزة وتقنية معلومات",
            acquisitionDate = "2026-11-02",
            currencyCode = "YER",
            acquisitionCostMinor = 180_000_000L,
            salvageValueMinor = 18_000_000L,
            usefulLifeMonths = 36,
            depreciationMethod = DepreciationMethod.STRAIGHT_LINE,
            assetAccountId = "acc-a-1510",
            accumDeprAccountId = "acc-a-1590",
            deprExpenseAccountId = "acc-a-5210",
            paymentAccountId = "acc-a-1040",
            fiscalPeriodId = "fp-a-2026-q4",
            idempotencyKey = "seed-a-fa-001",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )
        commercialRepository.runMonthlyDepreciation(
            companyId = companyA,
            assetId = serverAsset.id,
            periodMonth = "2026-11",
            entryDate = "2026-11-30",
            fiscalPeriodId = "fp-a-2026-q4",
            idempotencyKey = "seed-a-dep-2026-11",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )

        // 14. Enterprise Demo Records: Open Journal Draft, Open POS Shift, Trade Orders, HR/Payroll & Approvals
        advancedAccountingRepository.saveJournalDraft(
            SaveJournalDraftCommand(
                companyId = companyA,
                fiscalPeriodId = "fp-a-2026-q4",
                draftDate = "2026-12-05",
                description = "مسودة قيد تسوية مصروفات كهرباء واتصالات ديسمبر 2026",
                actorUserId = "usr-a-acc",
                lines = listOf(
                    PostingDraftLine("acc-a-5010", "YER", 8_500_000L, "1.000000", "فواتير كهرباء وإنترنت المقر"),
                    PostingDraftLine("acc-a-1010", "YER", -8_500_000L, "1.000000", "دفع نقدي من الصندوق الرئيسي")
                )
            )
        )

        posAndTradeRepository.openCashSession(
            companyId = companyA,
            treasuryAccountId = "trs-a-cash",
            openingFloatMinor = 50_000_00L, // 50,000.00 YER
            actorUserId = "usr-a-pos"
        )

        posAndTradeRepository.createTradeOrder(
            CreateTradeOrderCommand(
                companyId = companyA,
                orderType = TradeOrderType.QUOTATION,
                partyId = customer1.id,
                orderDate = "2026-12-03",
                validUntilDate = "2026-12-25",
                currencyCode = "YER",
                notes = "عرض سعر توريد أجهزة نقاط بيع للفرع الجديد",
                actorUserId = "usr-a-pos",
                lines = listOf(
                    TradeOrderLineCommand(itemPrinter.id, "wh-a-main", itemPrinter.nameAr, "EA", 400L, 6_500_000L, 0L, 500),
                    TradeOrderLineCommand(itemScanner.id, "wh-a-main", itemScanner.nameAr, "EA", 400L, 3_800_000L, 0L, 500)
                )
            )
        )

        posAndTradeRepository.createTradeOrder(
            CreateTradeOrderCommand(
                companyId = companyA,
                orderType = TradeOrderType.SALES_ORDER,
                partyId = customer1.id,
                orderDate = "2026-12-04",
                validUntilDate = "2026-12-20",
                currencyCode = "YER",
                notes = "أمر بيع معتمد جاهز للتحويل إلى فاتورة",
                actorUserId = "usr-a-acc",
                lines = listOf(
                    TradeOrderLineCommand(itemPrinter.id, "wh-a-main", itemPrinter.nameAr, "EA", 200L, 6_500_000L, 0L, 500)
                )
            )
        )

        posAndTradeRepository.createTradeOrder(
            CreateTradeOrderCommand(
                companyId = companyA,
                orderType = TradeOrderType.PURCHASE_ORDER,
                partyId = supplier1.id,
                orderDate = "2026-12-04",
                validUntilDate = "2026-12-30",
                currencyCode = "YER",
                notes = "أمر شراء تعزيز مخزون قارئات الباركود",
                actorUserId = "usr-a-acc",
                lines = listOf(
                    TradeOrderLineCommand(itemScanner.id, "wh-a-main", itemScanner.nameAr, "EA", 500L, 2_400_000L, 0L, 500)
                )
            )
        )

        val emp1 = hrAndGovernanceRepository.createEmployee(
            companyId = companyA,
            employeeCode = "EMP-001",
            nameAr = "خالد منصور الحميري",
            nameEn = "Khalid Al-Himyari",
            departmentAr = "المالية والمحاسبة",
            jobTitleAr = "محاسب أول",
            phone = "777401122",
            currencyCode = "YER",
            basicSalaryMinor = 45_000_000L,
            allowancesMinor = 8_000_000L,
            deductionsMinor = 2_000_000L,
            hireDate = "2025-01-15",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )
        hrAndGovernanceRepository.createEmployee(
            companyId = companyA,
            employeeCode = "EMP-002",
            nameAr = "يوسف علي الشرعبي",
            nameEn = "Yousef Al-Sharabi",
            departmentAr = "المبيعات ونقاط البيع",
            jobTitleAr = "مشرف نقطة بيع",
            phone = "777502233",
            currencyCode = "YER",
            basicSalaryMinor = 32_000_000L,
            allowancesMinor = 5_000_000L,
            deductionsMinor = 1_000_000L,
            hireDate = "2025-06-01",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )
        hrAndGovernanceRepository.createEmployee(
            companyId = companyA,
            employeeCode = "EMP-003",
            nameAr = "سارة محمد الأهدل",
            nameEn = "Sarah Al-Ahdal",
            departmentAr = "المستودعات وسلاسل الإمداد",
            jobTitleAr = "أمين مستودع",
            phone = "777603344",
            currencyCode = "YER",
            basicSalaryMinor = 36_000_000L,
            allowancesMinor = 6_000_000L,
            deductionsMinor = 1_500_000L,
            hireDate = "2025-09-10",
            actorUserId = AppPreferencesState.DEFAULT_OWNER_USER_ID
        )

        // Created by Accountant (usr-a-acc) so Owner (usr-a-owner) can immediately approve under Maker-Checker!
        hrAndGovernanceRepository.generatePayrollRun(
            companyId = companyA,
            periodMonth = "2026-12",
            fiscalPeriodId = "fp-a-2026-q4",
            runDate = "2026-12-06",
            actorUserId = "usr-a-acc",
            requireApproval = true
        )

        // Created by Operator (usr-a-pos) so Owner (usr-a-owner) can approve under Maker-Checker!
        hrAndGovernanceRepository.submitExpenseClaim(
            companyId = companyA,
            employeeId = emp1.id,
            fiscalPeriodId = "fp-a-2026-q4",
            claimDate = "2026-12-06",
            categoryAr = "مواصلات وتوصيل عملاء",
            expenseAccountId = "acc-a-5010",
            currencyCode = "YER",
            exchangeRate = "1.000000",
            amountMinor = 4_500_000L,
            description = "تكاليف تنقل وتوصيل أجهزة نقاط بيع لعملاء صنعاء",
            actorUserId = "usr-a-pos"
        )

        // 15. Seed Company B (SAR base) opening entry so switching companies immediately shows balanced data
        ledgerRepository.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyB,
                fiscalPeriodId = "fp-b-2026-q4",
                entryDate = "2026-11-01",
                description = "إثبات رأس المال الافتتاحي بالريال السعودي لمؤسسة عدن",
                idempotencyKey = "seed-b-capital-001",
                actorUserId = "usr-b-owner",
                lines = listOf(
                    PostingDraftLine("acc-b-1010", "SAR", 50_000_000L, "1.000000", "إيداع رأس المال"),
                    PostingDraftLine("acc-b-3010", "SAR", -50_000_000L, "1.000000", "رأس المال المدفوع")
                )
            )
        )
    }

    private suspend fun seedDemoCompanyInternal(companyId: String) {
        val short = companyId.takeLast(6)
        val nowIso = Instant.now().toString()
        val ledgerDao = db.ledgerDao()
        val commercialDao = db.commercialDao()
        val enterpriseDao = db.enterpriseDao()
        val growthDao = db.growthDao()
        val ownerId = "usr-$short-owner"
        val salt = RbacEngine.generateSaltHex()
        val hash = RbacEngine.hashPin("1111", salt)

        ledgerDao.insertCompany(
            CompanyEntity(
                id = companyId,
                legalNameAr = "شركة ميزان التجريبية (نسخة جديدة)",
                legalNameEn = "Mizan Sandbox Co. (Fresh Demo)",
                taxNumber = "301984220000003",
                baseCurrencyCode = "YER",
                isActive = true,
                country = "YE",
                businessSize = "enterprise",
                isDemo = true,
                devicePrefix = "B01-DEMO",
                defaultTaxBps = 500,
                logoTag = "مت"
            )
        )
        ledgerDao.upsertCounter(EntryCounterEntity(companyId, 0L, 1000L))
        enterpriseDao.insertLocalUser(
            LocalUserEntity(ownerId, companyId, "owner", "أحمد المالك", "Ahmed (Owner)", MizanRole.OWNER.dbValue, salt, hash, true, nowIso)
        )
        val brMain = BranchEntity("br-$short-main", companyId, "B01", "الفرع الرئيسي", "Main Branch", "صنعاء", "777100200", "أحمد المالك", true, true, nowIso)
        growthDao.insertBranch(brMain)
        ledgerDao.insertCurrency(CurrencyEntity(companyId, "YER", "الريال اليمني", "Yemeni Rial", "ر.ي", 2, 2, true))
        ledgerDao.insertCurrency(CurrencyEntity(companyId, "SAR", "الريال السعودي", "Saudi Riyal", "ر.س", 2, 2, false))
        ledgerDao.insertCurrency(CurrencyEntity(companyId, "USD", "الدولار الأمريكي", "US Dollar", "$", 2, 2, false))
        ledgerDao.insertFiscalPeriod(FiscalPeriodEntity("fp-$short-2026", companyId, "FY2026", "السنة المالية 2026", "FY 2026", "2026-01-01", "2026-12-31", "open", null))
        fun a(c: String) = "acc-$short-$c"
        listOf(
            LedgerAccountEntity(a("1010"), companyId, "1010", "الصندوق الرئيسي", "Main Cashbox", "asset", "debit", "YER", false),
            LedgerAccountEntity(a("1110"), companyId, "1110", "ذمم العملاء", "Accounts Receivable", "asset", "debit", "YER", false),
            LedgerAccountEntity(a("1210"), companyId, "1210", "المخزون", "Inventory", "asset", "debit", "YER", false),
            LedgerAccountEntity(a("2020"), companyId, "2020", "ذمم الموردين", "Accounts Payable", "liability", "credit", "YER", false),
            LedgerAccountEntity(a("2110"), companyId, "2110", "الضريبة المستحقة", "VAT Payable", "liability", "credit", "YER", false),
            LedgerAccountEntity(a("3010"), companyId, "3010", "رأس المال", "Capital", "equity", "credit", "YER", false),
            LedgerAccountEntity(a("3100"), companyId, "3100", "الأرباح المبقاة", "Retained Earnings", "equity", "credit", "YER", false),
            LedgerAccountEntity(a("4010"), companyId, "4010", "إيرادات المبيعات", "Sales Revenue", "revenue", "credit", "YER", false),
            LedgerAccountEntity(a("5010"), companyId, "5010", "مصروفات تشغيلية", "Operating Expenses", "expense", "debit", "YER", false),
            LedgerAccountEntity(a("5110"), companyId, "5110", "تكلفة المبيعات", "COGS", "expense", "debit", "YER", false)
        ).forEach { ledgerDao.insertAccount(it) }
        listOf(
            PostingMapEntity("pm-$short-sales", companyId, PostingMapKeys.SALES_REVENUE, 1, a("4010"), "إيرادات المبيعات", "Sales", true, nowIso),
            PostingMapEntity("pm-$short-ar", companyId, PostingMapKeys.AR_CONTROL, 1, a("1110"), "العملاء", "AR", true, nowIso),
            PostingMapEntity("pm-$short-ap", companyId, PostingMapKeys.AP_CONTROL, 1, a("2020"), "الموردون", "AP", true, nowIso),
            PostingMapEntity("pm-$short-inv", companyId, PostingMapKeys.INVENTORY_ASSET, 1, a("1210"), "المخزون", "Inventory", true, nowIso),
            PostingMapEntity("pm-$short-cogs", companyId, PostingMapKeys.COGS_EXPENSE, 1, a("5110"), "تكلفة المبيعات", "COGS", true, nowIso),
            PostingMapEntity("pm-$short-vat", companyId, PostingMapKeys.VAT_PAYABLE, 1, a("2110"), "الضريبة", "VAT", true, nowIso),
            PostingMapEntity("pm-$short-re", companyId, PostingMapKeys.RETAINED_EARNINGS, 1, a("3100"), "الأرباح المبقاة", "RE", true, nowIso),
            PostingMapEntity("pm-$short-open", companyId, PostingMapKeys.OPENING_EQUITY, 1, a("3010"), "رأس المال", "Capital", true, nowIso)
        ).forEach { enterpriseDao.upsertPostingMap(it) }
        commercialDao.insertTaxRate(TaxRateEntity("tax-$short-5", companyId, "TAX-5", "ضريبة المبيعات (5%)", "Tax 5%", 500, a("2110")))
        commercialDao.insertWarehouse(WarehouseEntity("wh-$short-main", companyId, "WH-01", "المستودع الرئيسي", "Main Warehouse", "صنعاء", false, true, brMain.id))
        commercialDao.insertTreasuryAccount(TreasuryAccountEntity("trs-$short-cash", companyId, "cashbox", "الصندوق الرئيسي", "Main Cashbox", "", "CASH-01", "YER", a("1010"), true, brMain.id))
        ledgerRepository.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = "fp-$short-2026",
                entryDate = "2026-12-01",
                description = "رأس المال الافتتاحي للبيئة التجريبية",
                idempotencyKey = "demo-reset-cap-$short",
                actorUserId = ownerId,
                lines = listOf(
                    PostingDraftLine(a("1010"), "YER", 100_000_000L, "1.000000", "إيداع نقدي"),
                    PostingDraftLine(a("3010"), "YER", -100_000_000L, "1.000000", "رأس المال")
                )
            )
        )
    }
}
