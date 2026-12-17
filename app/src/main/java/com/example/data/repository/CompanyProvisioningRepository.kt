package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.EntryCounterEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalAccountEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.UnitOfMeasureEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.domain.model.PostingMapKeys
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

enum class BusinessSizeProfile(
    val dbValue: String,
    val titleAr: String,
    val titleEn: String,
    val subtitleAr: String,
    val defaultModulesCsv: String,
    val defaultSimpleMode: Boolean
) {
    SOLO(
        dbValue = "solo",
        titleAr = "فردي مستقل (بلا موظفين)",
        titleEn = "Solo Freelancer",
        subtitleAr = "فواتير سريعة، مصروفات، خزينة، وتقارير أرباح مبسطة",
        defaultModulesCsv = "commercial,treasury,reports,ledger",
        defaultSimpleMode = true
    ),
    SHOP(
        dbValue = "shop",
        titleAr = "محل تجاري صغير (فريق محدود)",
        titleEn = "Small Shop / Retail",
        subtitleAr = "نقطة بيع وكاشير، مخزون وباركود، عملاء، وفواتير يومية",
        defaultModulesCsv = "pos,commercial,inventory,treasury,recurring,reports,ledger,security",
        defaultSimpleMode = true
    ),
    ENTERPRISE(
        dbValue = "enterprise",
        titleAr = "شركة أو مؤسسة (فروع وموظفون)",
        titleEn = "Company / Multi-Branch",
        subtitleAr = "محاسبة كاملة، فروع، رواتب، اعتمادات ثنائية، ومزامنة فريق",
        defaultModulesCsv = "ledger,commercial,pos,inventory,treasury,hr,branches,recurring,rentals,reports,approvals,security",
        defaultSimpleMode = false
    ),
    RENTAL_FLEET(
        dbValue = "rental_fleet",
        titleAr = "تأجير وإدارة أملاك / أسطول",
        titleEn = "Rentals, Real Estate & Fleet",
        subtitleAr = "تأجير سيارات وعقارات ودراجات ومعدات، إيجار منتهي بالتمليك، وربحية كل أصل",
        defaultModulesCsv = "rentals,commercial,treasury,branches,recurring,reports,ledger,security",
        defaultSimpleMode = true
    ),
    CUSTOM(
        dbValue = "custom",
        titleAr = "نشاط مخصّص (اختيار الوحدات يدوياً)",
        titleEn = "Custom Business",
        subtitleAr = "اختر الوحدات المناسبة لطبيعة عملك وعدّلها في أي وقت",
        defaultModulesCsv = "ledger,commercial,pos,inventory,treasury,branches,recurring,rentals,reports,security",
        defaultSimpleMode = true
    );

    companion object {
        fun fromDbValue(raw: String?): BusinessSizeProfile =
            entries.firstOrNull { it.dbValue == raw } ?: ENTERPRISE
    }
}

/**
 * Configurable provisioning template options (ADR-007 & CON-13):
 * Allows starting from a strictly empty entity (`ProvisioningTemplateOptions.EMPTY`)
 * or selectively opting into starter CoA, posting maps, optional preset tax rates,
 * starter warehouse/treasury, and units of measure.
 */
data class ProvisioningTemplateOptions(
    val includeStarterChartOfAccounts: Boolean = true,
    val includeDefaultPostingMaps: Boolean = true,
    val includeOptionalPresetTaxRates: Boolean = false,
    val includeStarterTreasuryAndWarehouse: Boolean = true,
    val includeStarterUnitsOfMeasure: Boolean = true
) {
    companion object {
        val EMPTY = ProvisioningTemplateOptions(
            includeStarterChartOfAccounts = false,
            includeDefaultPostingMaps = false,
            includeOptionalPresetTaxRates = false,
            includeStarterTreasuryAndWarehouse = false,
            includeStarterUnitsOfMeasure = false
        )
    }
}

data class CreateBlankCompanyCommand(
    val ownerFullName: String,
    val ownerPin: String,
    val legalNameAr: String,
    val legalNameEn: String,
    val countryCode: String,
    val baseCurrencyCode: String,
    val baseCurrencyNameAr: String,
    val baseCurrencyNameEn: String,
    val baseCurrencySymbol: String,
    val minorUnitScale: Int,
    val businessSize: BusinessSizeProfile,
    val customModulesCsv: String? = null,
    val taxNumber: String = "",
    val commercialReg: String = "",
    val phone: String = "",
    val address: String = "",
    val defaultTaxBps: Int = 0,
    val extraCurrencies: List<ExtraCurrencySpec> = emptyList(),
    val devicePrefix: String = "D01",
    val cloudWorkspaceId: String? = null,
    val templateOptions: ProvisioningTemplateOptions = ProvisioningTemplateOptions()
)

data class ExtraCurrencySpec(
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val symbol: String,
    val minorUnitScale: Int = 2,
    val rateToBase: String = "1.000000"
)

data class ProvisionedCompanyResult(
    val company: CompanyEntity,
    val ownerUser: LocalUserEntity,
    val mainBranch: BranchEntity
)

/**
 * Handles atomic creation of brand-new blank companies (0 entries, 0 invoices),
 * offline local account setup/PIN verification, conflict-free numbering, and PIN-protected demo cleanup.
 */
class CompanyProvisioningRepository(
    private val db: MizanDatabase
) {
    /**
     * Generates conflict-free offline display numbering: e.g. B01-D01-0001
     */
    fun formatConflictFreeNumber(branchCode: String, devicePrefix: String, sequence: Long): String {
        val cleanBranch = branchCode.uppercase().ifBlank { "B01" }
        val cleanDevice = devicePrefix.uppercase().ifBlank { "D01" }
        return "$cleanBranch-$cleanDevice-${sequence.toString().padStart(4, '0')}"
    }

    suspend fun createOrUpdateLocalAccount(
        fullName: String,
        pin: String,
        usernameOrPhone: String = ""
    ): LocalAccountEntity {
        val cleanName = fullName.trim()
        val cleanUser = usernameOrPhone.trim().ifBlank { cleanName }
        require(cleanName.length >= 2) { "الاسم الكامل مطلوب" }
        require(pin.trim().length >= 4) { "كلمة المرور أو رمز الدخول يجب أن يكون 4 خانات على الأقل" }
        val existing = db.growthDao().getLocalAccount()
        val salt = RbacEngine.generateSaltHex()
        val hash = RbacEngine.hashPin(pin.trim(), salt)
        val entity = LocalAccountEntity(
            id = existing?.id ?: "local-owner-${UUID.randomUUID()}",
            fullName = cleanName,
            usernameOrPhone = cleanUser,
            pinSaltHex = salt,
            pinHashHex = hash,
            backupRecoveryId = existing?.backupRecoveryId?.ifBlank { "REC-${UUID.randomUUID().toString().take(8).uppercase()}" }
                ?: "REC-${UUID.randomUUID().toString().take(8).uppercase()}",
            createdAt = existing?.createdAt ?: Instant.now().toString(),
            linkedGoogleUid = existing?.linkedGoogleUid,
            linkedGoogleEmail = existing?.linkedGoogleEmail,
            lastBackupAt = existing?.lastBackupAt,
            lastBackupTarget = existing?.lastBackupTarget
        )
        db.growthDao().upsertLocalAccount(entity)
        return entity
    }

    suspend fun verifyLocalAccountPin(pin: String): Boolean {
        val account = db.growthDao().getLocalAccount() ?: return false
        return RbacEngine.verifyPin(pin.trim(), account.pinSaltHex, account.pinHashHex)
    }

    suspend fun verifyLocalAccountCredentials(usernameOrPhone: String, passwordOrPin: String): Boolean {
        val account = db.growthDao().getLocalAccount() ?: return false
        val inputUser = usernameOrPhone.trim().lowercase()
        val storedUser = account.usernameOrPhone.trim().lowercase()
        val storedName = account.fullName.trim().lowercase()
        val userMatch = inputUser.isBlank() || inputUser == storedUser || inputUser == storedName
        if (!userMatch) return false
        return RbacEngine.verifyPin(passwordOrPin.trim(), account.pinSaltHex, account.pinHashHex)
    }

    suspend fun markLocalAccountLinkedToCloud(uid: String, email: String?) {
        val existing = db.growthDao().getLocalAccount() ?: return
        db.growthDao().upsertLocalAccount(
            existing.copy(linkedGoogleUid = uid, linkedGoogleEmail = email)
        )
    }

    /**
     * Atomically creates a brand-new real company with ZERO journal entries and ZERO invoices,
     * pre-configured with a standard Chart of Accounts, 14 semantic posting maps, main branch,
     * main cashbox, main warehouse, open fiscal year period, default tax rates, and owner user.
     */
    suspend fun createBlankCompany(cmd: CreateBlankCompanyCommand): ProvisionedCompanyResult {
        val nameAr = cmd.legalNameAr.trim()
        require(nameAr.isNotBlank()) { "يرجى إدخال اسم المنشأة" }
        val nameEn = cmd.legalNameEn.trim().ifBlank { nameAr }
        val currencyCode = cmd.baseCurrencyCode.trim().uppercase()
        require(currencyCode.length in 3..5) { "رمز العملة غير صالح" }
        require(cmd.minorUnitScale in 0..4) { "دقة الوحدة الصغرى يجب أن تكون بين 0 و 4" }

        val nowIso = Instant.now().toString()
        val today = LocalDate.now()
        val year = today.year
        val companyId = "co-${UUID.randomUUID()}"
        val shortPrefix = companyId.takeLast(6)
        val modulesCsv = cmd.customModulesCsv?.takeIf { it.isNotBlank() } ?: cmd.businessSize.defaultModulesCsv
        val branchCode = "B01"
        val devicePrefix = "$branchCode-${cmd.devicePrefix.uppercase().ifBlank { "D01" }}"

        val company = CompanyEntity(
            id = companyId,
            legalNameAr = nameAr,
            legalNameEn = nameEn,
            taxNumber = cmd.taxNumber.trim(),
            baseCurrencyCode = currencyCode,
            isActive = true,
            country = cmd.countryCode.trim().uppercase(),
            commercialReg = cmd.commercialReg.trim(),
            phone = cmd.phone.trim(),
            address = cmd.address.trim(),
            businessSize = cmd.businessSize.dbValue,
            enabledModulesCsv = modulesCsv,
            isDemo = false,
            cloudWorkspaceId = cmd.cloudWorkspaceId,
            devicePrefix = devicePrefix,
            defaultTaxBps = cmd.defaultTaxBps.coerceIn(0, 5000),
            logoTag = nameAr.take(2)
        )

        val trimmedPin = cmd.ownerPin.trim()
        val (salt, pinHash) = when {
            trimmedPin.isNotBlank() -> {
                require(trimmedPin.length >= 4) { "رمز الدخول يجب أن يكون 4 خانات على الأقل" }
                val s = RbacEngine.generateSaltHex()
                s to RbacEngine.hashPin(trimmedPin, s)
            }
            cmd.cloudWorkspaceId == null -> {
                val existingLocal = db.growthDao().getLocalAccount()
                if (existingLocal != null) {
                    existingLocal.pinSaltHex to existingLocal.pinHashHex
                } else {
                    val s = RbacEngine.generateSaltHex()
                    s to RbacEngine.hashPin(RbacEngine.generateSaltHex(), s)
                }
            }
            else -> {
                val s = RbacEngine.generateSaltHex()
                s to RbacEngine.hashPin(RbacEngine.generateSaltHex(), s)
            }
        }
        val ownerUser = LocalUserEntity(
            id = "usr-$shortPrefix-owner",
            companyId = companyId,
            username = "owner",
            displayNameAr = cmd.ownerFullName.trim().ifBlank { "المالك" },
            displayNameEn = cmd.ownerFullName.trim().ifBlank { "Owner" },
            role = MizanRole.OWNER.dbValue,
            pinSaltHex = salt,
            pinHashHex = pinHash,
            isActive = true,
            createdAt = nowIso
        )

        val mainBranch = BranchEntity(
            id = "br-$shortPrefix-main",
            companyId = companyId,
            code = branchCode,
            nameAr = "الفرع الرئيسي",
            nameEn = "Main Branch",
            city = cmd.address.trim().ifBlank { "المركز الرئيسي" },
            phone = cmd.phone.trim(),
            managerName = ownerUser.displayNameAr,
            isMain = true,
            isActive = true,
            createdAt = nowIso
        )

        db.withTransaction {
            val ledgerDao = db.ledgerDao()
            val commercialDao = db.commercialDao()
            val enterpriseDao = db.enterpriseDao()
            val growthDao = db.growthDao()

            ledgerDao.insertCompany(company)
            ledgerDao.upsertCounter(EntryCounterEntity(companyId, 0L, 1000L))
            enterpriseDao.insertLocalUser(ownerUser)
            growthDao.insertBranch(mainBranch)

            // Base currency (immutable minorUnitScale once any entry is posted)
            ledgerDao.insertCurrency(
                CurrencyEntity(
                    companyId = companyId,
                    code = currencyCode,
                    nameAr = cmd.baseCurrencyNameAr.ifBlank { currencyCode },
                    nameEn = cmd.baseCurrencyNameEn.ifBlank { currencyCode },
                    symbol = cmd.baseCurrencySymbol.ifBlank { currencyCode },
                    minorUnitScale = cmd.minorUnitScale,
                    displayScale = cmd.minorUnitScale,
                    isBase = true
                )
            )

            // Optional extra currencies + initial exchange rates
            cmd.extraCurrencies
                .filter { it.code.uppercase() != currencyCode && it.code.isNotBlank() }
                .distinctBy { it.code.uppercase() }
                .forEachIndexed { idx, extra ->
                    val extCode = extra.code.uppercase()
                    ledgerDao.insertCurrency(
                        CurrencyEntity(
                            companyId = companyId,
                            code = extCode,
                            nameAr = extra.nameAr.ifBlank { extCode },
                            nameEn = extra.nameEn.ifBlank { extCode },
                            symbol = extra.symbol.ifBlank { extCode },
                            minorUnitScale = extra.minorUnitScale.coerceIn(0, 4),
                            displayScale = extra.minorUnitScale.coerceIn(0, 4),
                            isBase = false
                        )
                    )
                    ledgerDao.insertExchangeRate(
                        ExchangeRateEntity(
                            id = "fx-$shortPrefix-$idx-${UUID.randomUUID().toString().take(6)}",
                            companyId = companyId,
                            fromCurrency = extCode,
                            toCurrency = currencyCode,
                            effectiveDate = today.toString(),
                            rate = extra.rateToBase.ifBlank { "1.000000" },
                            source = "company-setup",
                            revision = 1,
                            supersedesId = null,
                            createdAt = nowIso
                        )
                    )
                }

            // Open Fiscal Period covering the current fiscal year
            ledgerDao.insertFiscalPeriod(
                FiscalPeriodEntity(
                    id = "fp-$shortPrefix-$year",
                    companyId = companyId,
                    code = "FY$year",
                    nameAr = "السنة المالية $year",
                    nameEn = "Fiscal Year $year",
                    startDate = "$year-01-01",
                    endDate = "$year-12-31",
                    status = "open",
                    closedAt = null
                )
            )

            // Optional Starter Chart of Accounts, Posting Maps, and Tax Rates (CON-13 / ADR-007)
            val opts = cmd.templateOptions
            fun accId(code: String) = "acc-$shortPrefix-$code"

            if (opts.includeStarterChartOfAccounts) {
                val accounts = mutableListOf(
                    LedgerAccountEntity(accId("1000"), companyId, "1000", "الأصول", "Assets", "asset", "debit", currencyCode, false, true, null, false),
                    LedgerAccountEntity(accId("2000"), companyId, "2000", "الالتزامات", "Liabilities", "liability", "credit", currencyCode, false, true, null, false),
                    LedgerAccountEntity(accId("3000"), companyId, "3000", "حقوق الملكية", "Equity", "equity", "credit", currencyCode, false, true, null, false),
                    LedgerAccountEntity(accId("4000"), companyId, "4000", "الإيرادات", "Revenue", "revenue", "credit", currencyCode, false, true, null, false),
                    LedgerAccountEntity(accId("5000"), companyId, "5000", "المصروفات والتكاليف", "Expenses & Costs", "expense", "debit", currencyCode, false, true, null, false),

                    LedgerAccountEntity(accId("1010"), companyId, "1010", "الصندوق الرئيسي ($currencyCode)", "Main Cashbox ($currencyCode)", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1040"), companyId, "1040", "الحساب البنكي الرئيسي ($currencyCode)", "Main Bank Account ($currencyCode)", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1110"), companyId, "1110", "ذمم العملاء", "Accounts Receivable", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1125"), companyId, "1125", "ذمم مستأجرين (إيجار تشغيلي)", "Tenant Receivables (Operating)", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1128"), companyId, "1128", "ذمم عقود إيجار منتهي بالتمليك", "Lease-to-Own Receivables", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1210"), companyId, "1210", "مخزون البضاعة", "Inventory", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1250"), companyId, "1250", "أصول ومعدات مؤجّرة", "Rentable Assets & Fleet", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1510"), companyId, "1510", "الأصول والمعدات الثابتة", "Fixed Assets & Equipment", "asset", "debit", currencyCode, false, true, accId("1000"), true),
                    LedgerAccountEntity(accId("1590"), companyId, "1590", "مجمع الإهلاك", "Accumulated Depreciation", "asset", "credit", currencyCode, false, true, accId("1000"), true),

                    LedgerAccountEntity(accId("2020"), companyId, "2020", "ذمم الموردين", "Accounts Payable", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2110"), companyId, "2110", "ضريبة القيمة المضافة / المبيعات", "VAT / Sales Tax Payable", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2150"), companyId, "2150", "أمانات وتأمينات مستأجرين مستردة", "Tenant Security Deposits (Liability)", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2160"), companyId, "2160", "إيرادات إيجار مقدمة (غير مكتسبة)", "Unearned Rental Revenue", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2165"), companyId, "2165", "إيرادات إيجار تمليكي مؤجلة", "Deferred Lease-to-Own Revenue", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2210"), companyId, "2210", "الرواتب المستحقة", "Salaries Payable", "liability", "credit", currencyCode, false, true, accId("2000"), true),
                    LedgerAccountEntity(accId("2220"), companyId, "2220", "مستحقات عهد ومصروفات الموظفين", "Employee Expense Claims Payable", "liability", "credit", currencyCode, false, true, accId("2000"), true),

                    LedgerAccountEntity(accId("3010"), companyId, "3010", "رأس المال", "Owner Capital", "equity", "credit", currencyCode, false, true, accId("3000"), true),
                    LedgerAccountEntity(accId("3100"), companyId, "3100", "الأرباح المبقاة", "Retained Earnings", "equity", "credit", currencyCode, false, true, accId("3000"), true),

                    LedgerAccountEntity(accId("4010"), companyId, "4010", "إيرادات المبيعات والخدمات", "Sales & Service Revenue", "revenue", "credit", currencyCode, false, true, accId("4000"), true),
                    LedgerAccountEntity(accId("4150"), companyId, "4150", "إيرادات التأجير التشغيلي", "Operating Rental Revenue", "revenue", "credit", currencyCode, false, true, accId("4000"), true),
                    LedgerAccountEntity(accId("4155"), companyId, "4155", "إيرادات عقود الإيجار المنتهي بالتمليك", "Lease-to-Own Revenue", "revenue", "credit", currencyCode, false, true, accId("4000"), true),
                    LedgerAccountEntity(accId("4210"), companyId, "4210", "فروق تقييم وتحويل العملات", "FX Gain / Loss", "revenue", "credit", currencyCode, false, true, accId("4000"), true),
                    LedgerAccountEntity(accId("4220"), companyId, "4220", "أرباح وخسائر استبعاد الأصول", "Asset Disposal Gain / Loss", "revenue", "credit", currencyCode, false, true, accId("4000"), true),

                    LedgerAccountEntity(accId("5010"), companyId, "5010", "مصروفات عامة وتشغيلية", "General Operating Expenses", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5110"), companyId, "5110", "تكلفة البضاعة المباعة", "Cost of Goods Sold", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5150"), companyId, "5150", "فروقات الجرد المخزني", "Inventory Count Variance", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5210"), companyId, "5210", "مصروف الإهلاك", "Depreciation Expense", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5250"), companyId, "5250", "مصروفات صيانة وتشغيل الأصول المؤجّرة", "Rentable Asset Maintenance & Operating", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5260"), companyId, "5260", "تكلفة أصول مملّكة بعقود إيجار تمليكي", "Cost of Assets Transferred Under Lease-to-Own", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5310"), companyId, "5310", "مصروف الرواتب والأجور", "Payroll Expense", "expense", "debit", currencyCode, false, true, accId("5000"), true),
                    LedgerAccountEntity(accId("5410"), companyId, "5410", "فروق جرد الصندوق", "Cash Over/Short Variance", "expense", "debit", currencyCode, false, true, accId("5000"), true),

                    LedgerAccountEntity(accId("9010"), companyId, "9010", "مركز الصرف — $currencyCode", "FX Position — $currencyCode", "fx_position", "debit", currencyCode, true, true, null, true)
                )

                cmd.extraCurrencies
                    .filter { it.code.uppercase() != currencyCode && it.code.isNotBlank() }
                    .distinctBy { it.code.uppercase() }
                    .forEachIndexed { idx, extra ->
                        val extCode = extra.code.uppercase()
                        val codeNum = (9020 + idx * 10).toString()
                        accounts.add(
                            LedgerAccountEntity(
                                accId(codeNum),
                                companyId,
                                codeNum,
                                "مركز الصرف — $extCode",
                                "FX Position — $extCode",
                                "fx_position",
                                "debit",
                                extCode,
                                true,
                                true,
                                null,
                                true
                            )
                        )
                    }

                accounts.forEach { ledgerDao.insertAccount(it) }

                if (opts.includeDefaultPostingMaps) {
                    val maps = listOf(
                        PostingMapEntity("pm-$shortPrefix-sales", companyId, PostingMapKeys.SALES_REVENUE, 1, accId("4010"), "إيرادات المبيعات", "Sales Revenue", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ar", companyId, PostingMapKeys.AR_CONTROL, 1, accId("1110"), "حساب مراقبة ذمم العملاء", "Accounts Receivable Control", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ap", companyId, PostingMapKeys.AP_CONTROL, 1, accId("2020"), "حساب مراقبة ذمم الموردين", "Accounts Payable Control", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-inv", companyId, PostingMapKeys.INVENTORY_ASSET, 1, accId("1210"), "حساب المخزون", "Inventory Asset", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-cogs", companyId, PostingMapKeys.COGS_EXPENSE, 1, accId("5110"), "تكلفة البضاعة المباعة", "Cost of Goods Sold", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-invvar", companyId, PostingMapKeys.INVENTORY_VARIANCE, 1, accId("5150"), "فروقات الجرد المخزني", "Inventory Count Variance", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-vat", companyId, PostingMapKeys.VAT_PAYABLE, 1, accId("2110"), "الضريبة المستحقة", "VAT / Sales Tax Payable", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-fx", companyId, PostingMapKeys.FX_GAIN_LOSS, 1, accId("4210"), "فروق العملة", "FX Gain / Loss", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-re", companyId, PostingMapKeys.RETAINED_EARNINGS, 1, accId("3100"), "الأرباح المبقاة", "Retained Earnings", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-open", companyId, PostingMapKeys.OPENING_EQUITY, 1, accId("3010"), "حقوق الملكية الافتتاحية", "Opening Equity", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-payexp", companyId, PostingMapKeys.PAYROLL_EXPENSE, 1, accId("5310"), "مصروف الرواتب", "Payroll Expense", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-paypay", companyId, PostingMapKeys.PAYROLL_PAYABLE, 1, accId("2210"), "الرواتب المستحقة", "Payroll Payable", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-cashvar", companyId, PostingMapKeys.CASH_VARIANCE, 1, accId("5410"), "فروق الصندوق", "Cash Variance", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-fadisp", companyId, PostingMapKeys.ASSET_DISPOSAL_GAIN_LOSS, 1, accId("4220"), "أرباح/خسائر استبعاد الأصول", "Asset Disposal Gain/Loss", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-exppay", companyId, PostingMapKeys.EXPENSE_PAYABLE, 1, accId("2220"), "مستحقات مصروفات الموظفين", "Expense Claims Payable", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentar", companyId, PostingMapKeys.RENTAL_RECEIVABLE, 1, accId("1125"), "ذمم مستأجرين (إيجار تشغيلي)", "Tenant Receivables", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ltoar", companyId, PostingMapKeys.LEASE_TO_OWN_RECEIVABLE, 1, accId("1128"), "ذمم الإيجار المنتهي بالتمليك", "Lease-to-Own Receivables", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentast", companyId, PostingMapKeys.RENTABLE_ASSETS, 1, accId("1250"), "أصول ومعدات مؤجّرة", "Rentable Assets", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentdep", companyId, PostingMapKeys.TENANT_SECURITY_DEPOSITS, 1, accId("2150"), "أمانات وتأمينات مستأجرين", "Tenant Security Deposits", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentun", companyId, PostingMapKeys.UNEARNED_RENTAL_REVENUE, 1, accId("2160"), "إيرادات إيجار مقدمة", "Unearned Rental Revenue", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ltodef", companyId, PostingMapKeys.DEFERRED_LEASE_REVENUE, 1, accId("2165"), "إيرادات إيجار تمليكي مؤجلة", "Deferred Lease Revenue", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentrev", companyId, PostingMapKeys.OPERATING_RENTAL_REVENUE, 1, accId("4150"), "إيرادات التأجير التشغيلي", "Operating Rental Revenue", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ltorev", companyId, PostingMapKeys.LEASE_TO_OWN_REVENUE, 1, accId("4155"), "إيرادات الإيجار المنتهي بالتمليك", "Lease-to-Own Revenue", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-rentmnt", companyId, PostingMapKeys.RENTAL_MAINTENANCE_EXPENSE, 1, accId("5250"), "صيانة وتشغيل الأصول المؤجّرة", "Rentable Asset Maintenance", true, nowIso),
                        PostingMapEntity("pm-$shortPrefix-ltocost", companyId, PostingMapKeys.RENTAL_OWNERSHIP_TRANSFER_COST, 1, accId("5260"), "تكلفة أصول مملّكة بعقود إيجار تمليكي", "Cost of Assets Transferred (Lease-to-Own)", true, nowIso)
                    )
                    maps.forEach { enterpriseDao.upsertPostingMap(it) }
                }

                // Configurable Tax Rates (CON-13): never auto-seed regional 5%/15% unless explicitly opted in
                if (cmd.defaultTaxBps > 0) {
                    val pct = cmd.defaultTaxBps / 100
                    commercialDao.insertTaxRate(TaxRateEntity("tax-$shortPrefix-0", companyId, "EXEMPT-0", "معفى من الضريبة (0%)", "Tax Exempt (0%)", 0, accId("2110")))
                    commercialDao.insertTaxRate(
                        TaxRateEntity(
                            "tax-$shortPrefix-def",
                            companyId,
                            "VAT-$pct",
                            "ضريبة القيمة المضافة ($pct%)",
                            "VAT ($pct%)",
                            cmd.defaultTaxBps,
                            accId("2110")
                        )
                    )
                } else if (opts.includeOptionalPresetTaxRates) {
                    commercialDao.insertTaxRate(TaxRateEntity("tax-$shortPrefix-0", companyId, "EXEMPT-0", "معفى من الضريبة (0%)", "Tax Exempt (0%)", 0, accId("2110")))
                    commercialDao.insertTaxRate(TaxRateEntity("tax-$shortPrefix-5", companyId, "TAX-5", "ضريبة المبيعات (5%)", "Sales Tax (5%)", 500, accId("2110")))
                    commercialDao.insertTaxRate(TaxRateEntity("tax-$shortPrefix-15", companyId, "VAT-15", "ضريبة القيمة المضافة (15%)", "VAT (15%)", 1500, accId("2110")))
                }
            }

            // Optional Starter Warehouse & Treasury tied to Main Branch
            if (opts.includeStarterTreasuryAndWarehouse) {
                commercialDao.insertWarehouse(
                    WarehouseEntity(
                        id = "wh-$shortPrefix-main",
                        companyId = companyId,
                        code = "WH-01",
                        nameAr = "المستودع الرئيسي",
                        nameEn = "Main Warehouse",
                        location = cmd.address.ifBlank { "المقر الرئيسي" },
                        allowNegativeStock = false,
                        isActive = true,
                        branchId = mainBranch.id
                    )
                )
                if (opts.includeStarterChartOfAccounts) {
                    commercialDao.insertTreasuryAccount(
                        TreasuryAccountEntity(
                            id = "trs-$shortPrefix-cash",
                            companyId = companyId,
                            accountKind = "cashbox",
                            nameAr = "الصندوق الرئيسي ($currencyCode)",
                            nameEn = "Main Cashbox ($currencyCode)",
                            bankNameAr = "",
                            ibanOrAccountNo = "CASH-01",
                            currencyCode = currencyCode,
                            ledgerAccountId = accId("1010"),
                            isActive = true,
                            branchId = mainBranch.id
                        )
                    )
                    commercialDao.insertTreasuryAccount(
                        TreasuryAccountEntity(
                            id = "trs-$shortPrefix-bank",
                            companyId = companyId,
                            accountKind = "bank",
                            nameAr = "الحساب البنكي الرئيسي ($currencyCode)",
                            nameEn = "Main Bank Account ($currencyCode)",
                            bankNameAr = "الحساب البنكي",
                            ibanOrAccountNo = "BANK-01",
                            currencyCode = currencyCode,
                            ledgerAccountId = accId("1040"),
                            isActive = true,
                            branchId = mainBranch.id
                        )
                    )
                }
            }

            // Optional Starter Units of Measure
            if (opts.includeStarterUnitsOfMeasure) {
                enterpriseDao.upsertUnitOfMeasure(UnitOfMeasureEntity(companyId, "EA", "قطعة", "Piece", "EA", 1L, 1L, true))
                enterpriseDao.upsertUnitOfMeasure(UnitOfMeasureEntity(companyId, "BOX", "صندوق (12)", "Box (12)", "EA", 12L, 1L, true))
                enterpriseDao.upsertUnitOfMeasure(UnitOfMeasureEntity(companyId, "KG", "كيلوجرام", "Kilogram", "KG", 1L, 1L, true))
            }
        }

        return ProvisionedCompanyResult(company = company, ownerUser = ownerUser, mainBranch = mainBranch)
    }

    /**
     * Updates business size profile & active modules without deleting any historical accounting data.
     * Enforces live DB membership + SETTINGS_MANAGE and writes an audit trail (AUD-01 / AUD-06).
     */
    suspend fun updateCompanyModules(
        companyId: String,
        businessSize: BusinessSizeProfile,
        enabledModulesCsv: String,
        actorUserId: String
    ): CompanyEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SETTINGS_MANAGE
        )
        val company = db.ledgerDao().getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val updated = company.copy(
            businessSize = businessSize.dbValue,
            enabledModulesCsv = enabledModulesCsv
        )
        db.ledgerDao().updateCompany(updated)
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_company_modules",
                entityTable = "companies",
                entityId = companyId,
                summary = "profile=${businessSize.dbValue}, modules=${enabledModulesCsv.take(120)}",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    /**
     * Explicit administrative setup helper to provision the 10 Rental & Lease-to-Own
     * standard accounts and semantic posting maps for pre-existing companies.
     * Never invoked silently during posting paths (AUD-05); requires live SETTINGS_MANAGE actor (AUD-01).
     */
    suspend fun ensureRentalAccountsExist(companyId: String, actorUserId: String) {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SETTINGS_MANAGE
        )
        val company = db.ledgerDao().getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val existingAccounts = db.ledgerDao().getAccounts(companyId)
        val existingByCode = existingAccounts.associateBy { it.code }
        val currencyCode = company.baseCurrencyCode
        val shortPrefix = companyId.takeLast(6)
        val nowIso = Instant.now().toString()

        fun parentId(code: String): String? = existingByCode[code]?.id

        val requiredSpecs = listOf(
            Triple("1125", "ذمم مستأجرين (إيجار تشغيلي)" to "Tenant Receivables (Operating)", Triple("asset", "debit", "1000")),
            Triple("1128", "ذمم عقود إيجار منتهي بالتمليك" to "Lease-to-Own Receivables", Triple("asset", "debit", "1000")),
            Triple("1250", "أصول ومعدات مؤجّرة" to "Rentable Assets & Fleet", Triple("asset", "debit", "1000")),
            Triple("2150", "أمانات وتأمينات مستأجرين مستردة" to "Tenant Security Deposits (Liability)", Triple("liability", "credit", "2000")),
            Triple("2160", "إيرادات إيجار مقدمة (غير مكتسبة)" to "Unearned Rental Revenue", Triple("liability", "credit", "2000")),
            Triple("2165", "إيرادات إيجار تمليكي مؤجلة" to "Deferred Lease-to-Own Revenue", Triple("liability", "credit", "2000")),
            Triple("4150", "إيرادات التأجير التشغيلي" to "Operating Rental Revenue", Triple("revenue", "credit", "4000")),
            Triple("4155", "إيرادات عقود الإيجار المنتهي بالتمليك" to "Lease-to-Own Revenue", Triple("revenue", "credit", "4000")),
            Triple("5250", "مصروفات صيانة وتشغيل الأصول المؤجّرة" to "Rentable Asset Maintenance & Operating", Triple("expense", "debit", "5000")),
            Triple("5260", "تكلفة أصول مملّكة بعقود إيجار تمليكي" to "Cost of Assets Transferred Under Lease-to-Own", Triple("expense", "debit", "5000"))
        )

        val mapKeyByCode = mapOf(
            "1125" to PostingMapKeys.RENTAL_RECEIVABLE,
            "1128" to PostingMapKeys.LEASE_TO_OWN_RECEIVABLE,
            "1250" to PostingMapKeys.RENTABLE_ASSETS,
            "2150" to PostingMapKeys.TENANT_SECURITY_DEPOSITS,
            "2160" to PostingMapKeys.UNEARNED_RENTAL_REVENUE,
            "2165" to PostingMapKeys.DEFERRED_LEASE_REVENUE,
            "4150" to PostingMapKeys.OPERATING_RENTAL_REVENUE,
            "4155" to PostingMapKeys.LEASE_TO_OWN_REVENUE,
            "5250" to PostingMapKeys.RENTAL_MAINTENANCE_EXPENSE,
            "5260" to PostingMapKeys.RENTAL_OWNERSHIP_TRANSFER_COST
        )

        db.withTransaction {
            for ((code, names, meta) in requiredSpecs) {
                val accId = existingByCode[code]?.id ?: "acc-$shortPrefix-$code"
                if (existingByCode[code] == null) {
                    db.ledgerDao().insertAccount(
                        LedgerAccountEntity(
                            id = accId,
                            companyId = companyId,
                            code = code,
                            nameAr = names.first,
                            nameEn = names.second,
                            accountType = meta.first,
                            normalBalance = meta.second,
                            currencyCode = currencyCode,
                            isFxPosition = false,
                            isActive = true,
                            parentAccountId = parentId(meta.third),
                            isPostable = true
                        )
                    )
                }
                val mapKey = mapKeyByCode[code]
                if (mapKey != null && db.enterpriseDao().getActivePostingMap(companyId, mapKey) == null) {
                    db.enterpriseDao().upsertPostingMap(
                        PostingMapEntity(
                            id = "pm-$shortPrefix-rent-$code",
                            companyId = companyId,
                            mapKey = mapKey,
                            version = 1,
                            accountId = accId,
                            descriptionAr = names.first,
                            descriptionEn = names.second,
                            isActive = true,
                            updatedAt = nowIso
                        )
                    )
                }
            }
            db.ledgerDao().insertAuditLog(
                AuditLogEntity(
                    id = "aud-${UUID.randomUUID()}",
                    companyId = companyId,
                    actorUserId = verifiedActor.id,
                    action = "provision_rental_accounts",
                    entityTable = "posting_maps",
                    entityId = companyId,
                    summary = "Provisioned rental chart of accounts and semantic posting maps",
                    createdAt = nowIso
                )
            )
        }
    }

    suspend fun linkCompanyToCloudWorkspace(
        companyId: String,
        workspaceId: String,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SETTINGS_MANAGE
        )
        val company = db.ledgerDao().getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val cleanWorkspaceId = workspaceId.trim()
        if (cleanWorkspaceId.isBlank()) {
            throw LedgerConstraintException("22P02", "Cloud workspace ID cannot be blank.")
        }
        db.ledgerDao().updateCompany(company.copy(cloudWorkspaceId = cleanWorkspaceId))
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "link_cloud_workspace",
                entityTable = "companies",
                entityId = companyId,
                summary = "Linked company to cloud workspace $cleanWorkspaceId",
                createdAt = Instant.now().toString()
            )
        )
    }

    /**
     * Archives (soft-removes) a demo company after BOTH live DB RBAC authorization (SETTINGS_MANAGE)
     * AND PIN verification, keeping SQLite append-only triggers 100% intact.
     */
    suspend fun archiveDemoCompanyWithPin(
        companyId: String,
        pin: String,
        actorUserId: String
    ): Result<Unit> {
        val verifiedActor = try {
            ActorAuthorizationGuard.requireAuthorizedActor(
                db = db,
                companyId = companyId,
                actorUserId = actorUserId,
                permission = MizanPermission.SETTINGS_MANAGE
            )
        } catch (ex: LedgerConstraintException) {
            return Result.failure(ex)
        }
        val company = db.ledgerDao().getCompanyById(companyId)
            ?: return Result.failure(IllegalArgumentException("المنشأة غير موجودة"))
        if (!company.isDemo) {
            return Result.failure(IllegalStateException("لا يمكن حذف منشأة حقيقية لحماية سجل الأستاذ غير القابل للتعديل"))
        }
        val localAccount = db.growthDao().getLocalAccount()
        val activeOwners = db.enterpriseDao().getLocalUsers(companyId)
            .filter { it.role == MizanRole.OWNER.dbValue && it.isActive }
        val trimmedPin = pin.trim()
        val pinValid = when {
            trimmedPin.isEmpty() -> false
            RbacEngine.verifyPin(trimmedPin, verifiedActor.pinSaltHex, verifiedActor.pinHashHex) -> true
            localAccount != null && RbacEngine.verifyPin(trimmedPin, localAccount.pinSaltHex, localAccount.pinHashHex) -> true
            activeOwners.any { RbacEngine.verifyPin(trimmedPin, it.pinSaltHex, it.pinHashHex) } -> true
            else -> false
        }
        if (!pinValid) {
            return Result.failure(IllegalArgumentException("رمز التحقق (PIN) غير صحيح"))
        }
        db.withTransaction {
            db.ledgerDao().updateCompany(company.copy(isActive = false))
            db.ledgerDao().insertAuditLog(
                AuditLogEntity(
                    id = "aud-${UUID.randomUUID()}",
                    companyId = companyId,
                    actorUserId = verifiedActor.id,
                    action = "archive_demo_company",
                    entityTable = "companies",
                    entityId = companyId,
                    summary = "Archived demo company ${company.legalNameAr}",
                    createdAt = Instant.now().toString()
                )
            )
        }
        return Result.success(Unit)
    }
}
