package com.example.domain.monetization

import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalLicenseStateEntity
import com.example.data.local.entity.QuotaUsageCounterEntity
import com.example.data.prefs.MizanPreferences
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import kotlinx.coroutines.flow.first

enum class QuotaActionType {
    OPERATION,          // Invoice, POS sale, manual journal entry, rental installment collection
    PDF_EXPORT,         // A4 or 80mm PDF export/share
    ADD_ITEM,           // Product/service catalog item
    ADD_PARTY,          // Customer/supplier/tenant
    AI_INVOICE_SCAN,    // Gemini AI invoice scanner (3 lifetime free trials — NEVER ad-unlockable)
    AI_FINANCIAL_ADVISOR, // Gemini AI CFO advisor (5 monthly free insights — NEVER ad-unlockable)
    ADD_RENTAL_ASSET,   // Rentable asset (3 max on Free)
    ADD_OPERATING_RENTAL_CONTRACT, // Active operating rental contract (3 max on Free; +1 via ad)
    PRO_MULTI_PHONE_TEAM,
    PRO_MULTI_BRANCH,
    PRO_RECURRING_INVOICE,
    PRO_INSTALLMENT_PLAN,
    PRO_LEASE_TO_OWN,
    PRO_FLEET_PROFITABILITY
}

enum class RewardBonusType {
    BONUS_OPS,
    BONUS_PDF,
    BONUS_CATALOG,
    BONUS_RENTAL_CONTRACT
}

sealed class QuotaCheckResult {
    data object Allowed : QuotaCheckResult()
    data class Blocked(
        val action: QuotaActionType,
        val currentUsed: Int,
        val limit: Int,
        val canUnlockWithRewardedAd: Boolean,
        val rewardBonusType: RewardBonusType?,
        val rewardDescriptionAr: String?,
        val rewardDescriptionEn: String?,
        val titleAr: String,
        val titleEn: String,
        val messageAr: String,
        val messageEn: String
    ) : QuotaCheckResult()
}

data class QuotaSnapshot(
    val isPaidPlan: Boolean = false,
    val planTier: String = "free",
    val expiryDateIso: String = "",
    val periodKey: String = "",
    val opsUsed: Int = 0,
    val opsLimit: Int = 30,
    val pdfUsed: Int = 0,
    val pdfLimit: Int = 10,
    val itemsCount: Int = 0,
    val itemsLimit: Int = 30,
    val partiesCount: Int = 0,
    val partiesLimit: Int = 25,
    val rentalAssetsCount: Int = 0,
    val rentalAssetsLimit: Int = 3,
    val activeRentalContractsCount: Int = 0,
    val rentalContractsLimit: Int = 3,
    val aiScansUsed: Int = 0,
    val aiScansLimit: Int = 3,
    val aiAdvisorUsed: Int = 0,
    val aiAdvisorLimit: Int = 5,
    val isFirstMonthBonus: Boolean = false
)

/**
 * Pure policy calculator for Freemium quotas (100% JVM unit-testable without Android Context).
 */
object QuotaPolicyEngine {
    const val FIRST_MONTH_OPS_LIMIT = 50
    const val REGULAR_MONTH_OPS_LIMIT = 30
    const val MONTHLY_PDF_LIMIT = 10
    const val FREE_ITEMS_LIMIT = 30
    const val FREE_PARTIES_LIMIT = 25
    const val FREE_RENTAL_ASSETS_LIMIT = 3
    const val FREE_OPERATING_CONTRACTS_LIMIT = 3
    const val FREE_AI_TRIAL_SCANS = 3
    const val FREE_MONTHLY_AI_ADVISOR_LIMIT = 5

    const val AD_REWARD_OPS = 5
    const val AD_REWARD_PDF = 2
    const val AD_REWARD_CATALOG = 5
    const val AD_REWARD_RENTAL_CONTRACT = 1

    fun computeEffectiveOpsLimit(
        currentPeriodKey: String,
        firstMonthStartedAt: String,
        bonusOpsFromAds: Int
    ): Int {
        val base = if (currentPeriodKey.take(7) == firstMonthStartedAt.take(7) && currentPeriodKey.length >= 7) {
            FIRST_MONTH_OPS_LIMIT
        } else {
            REGULAR_MONTH_OPS_LIMIT
        }
        return base + bonusOpsFromAds.coerceAtLeast(0)
    }

    fun evaluate(
        action: QuotaActionType,
        isPaidPlan: Boolean,
        counter: QuotaUsageCounterEntity,
        totalAiScansUsed: Int,
        itemsCount: Int,
        partiesCount: Int,
        rentalAssetsCount: Int,
        activeRentalContractsCount: Int
    ): QuotaCheckResult {
        if (isPaidPlan) return QuotaCheckResult.Allowed

        return when (action) {
            QuotaActionType.OPERATION -> {
                val limit = computeEffectiveOpsLimit(counter.periodKey, counter.firstMonthStartedAt, counter.bonusOpsFromAds)
                if (counter.opsUsed < limit) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = counter.opsUsed,
                    limit = limit,
                    canUnlockWithRewardedAd = true,
                    rewardBonusType = RewardBonusType.BONUS_OPS,
                    rewardDescriptionAr = "مشاهدة إعلان واحد لفتح +$AD_REWARD_OPS عمليات إضافية",
                    rewardDescriptionEn = "Watch 1 ad to unlock +$AD_REWARD_OPS extra operations",
                    titleAr = "وصلت للحد الشهري للعمليات المجانية ($limit)",
                    titleEn = "Monthly Free Operations Limit Reached ($limit)",
                    messageAr = "بياناتك وتقاريرك السابقة متاحة للقراءة والنسخ الاحتياطي دائماً. يمكنك مشاهدة إعلان سريع لفتح +$AD_REWARD_OPS عمليات فوراً أو الترقية لباقة بلا حدود.",
                    messageEn = "Your existing records & reports remain 100% readable. Watch a quick rewarded ad for +$AD_REWARD_OPS ops or upgrade for unlimited usage."
                )
            }

            QuotaActionType.PDF_EXPORT -> {
                val limit = MONTHLY_PDF_LIMIT + counter.bonusPdfFromAds
                if (counter.pdfUsed < limit) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = counter.pdfUsed,
                    limit = limit,
                    canUnlockWithRewardedAd = true,
                    rewardBonusType = RewardBonusType.BONUS_PDF,
                    rewardDescriptionAr = "مشاهدة إعلان واحد لفتح +$AD_REWARD_PDF ملفات PDF إضافية",
                    rewardDescriptionEn = "Watch 1 ad to unlock +$AD_REWARD_PDF extra PDF exports",
                    titleAr = "انتهت حصة تصدير PDF لهذا الشهر ($limit)",
                    titleEn = "Monthly PDF Export Quota Reached ($limit)",
                    messageAr = "يمكنك مشاهدة إعلان اختياري لفتح +$AD_REWARD_PDF ملفات PDF إضافية أو الترقية لطباعة غير محدودة بدون علامة مائية.",
                    messageEn = "Watch an optional ad for +$AD_REWARD_PDF PDF exports or upgrade for unlimited watermark-free PDFs."
                )
            }

            QuotaActionType.ADD_ITEM -> {
                val limit = FREE_ITEMS_LIMIT + counter.bonusCatalogFromAds
                if (itemsCount < limit) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = itemsCount,
                    limit = limit,
                    canUnlockWithRewardedAd = true,
                    rewardBonusType = RewardBonusType.BONUS_CATALOG,
                    rewardDescriptionAr = "مشاهدة إعلان لفتح +$AD_REWARD_CATALOG أصناف/أطراف إضافية",
                    rewardDescriptionEn = "Watch 1 ad for +$AD_REWARD_CATALOG extra catalog slots",
                    titleAr = "وصلت للحد المجاني للأصناف ($limit)",
                    titleEn = "Free Items Limit Reached ($limit)",
                    messageAr = "شاهد إعلاناً واحداً لفتح +$AD_REWARD_CATALOG خانات إضافية أو قم بالترقية لإضافة أصناف بلا حدود.",
                    messageEn = "Watch 1 ad to unlock +$AD_REWARD_CATALOG slots or upgrade for unlimited items."
                )
            }

            QuotaActionType.ADD_PARTY -> {
                val limit = FREE_PARTIES_LIMIT + counter.bonusCatalogFromAds
                if (partiesCount < limit) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = partiesCount,
                    limit = limit,
                    canUnlockWithRewardedAd = true,
                    rewardBonusType = RewardBonusType.BONUS_CATALOG,
                    rewardDescriptionAr = "مشاهدة إعلان لفتح +$AD_REWARD_CATALOG أطراف/أصناف إضافية",
                    rewardDescriptionEn = "Watch 1 ad for +$AD_REWARD_CATALOG extra party slots",
                    titleAr = "وصلت للحد المجاني للعملاء والموردين ($limit)",
                    titleEn = "Free Customers/Suppliers Limit Reached ($limit)",
                    messageAr = "شاهد إعلاناً لفتح +$AD_REWARD_CATALOG أطراف إضافية أو قم بالترقية للباقة المدفوعة.",
                    messageEn = "Watch 1 ad for +$AD_REWARD_CATALOG extra slots or upgrade to Pro."
                )
            }

            QuotaActionType.AI_INVOICE_SCAN -> {
                if (totalAiScansUsed < FREE_AI_TRIAL_SCANS) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = totalAiScansUsed,
                    limit = FREE_AI_TRIAL_SCANS,
                    canUnlockWithRewardedAd = false, // Strictly NOT unlockable via ads
                    rewardBonusType = null,
                    rewardDescriptionAr = null,
                    rewardDescriptionEn = null,
                    titleAr = "انتهت المحاولات المجانية لمسح الفواتير بالذكاء الاصطناعي ($FREE_AI_TRIAL_SCANS)",
                    titleEn = "Free AI Invoice Scan Trials Exhausted ($FREE_AI_TRIAL_SCANS)",
                    messageAr = "تم استهلاك المحاولات التجريبية الثلاث لمسح الفواتير بالذكاء الاصطناعي. قم بالترقية لباقة ميزان برو للاستخدام الكامل.",
                    messageEn = "All 3 free AI invoice scan trials have been used. Upgrade to Mizan Pro for full access."
                )
            }

            QuotaActionType.AI_FINANCIAL_ADVISOR -> {
                if (counter.aiAdvisorUsed < FREE_MONTHLY_AI_ADVISOR_LIMIT) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = counter.aiAdvisorUsed,
                    limit = FREE_MONTHLY_AI_ADVISOR_LIMIT,
                    canUnlockWithRewardedAd = false,
                    rewardBonusType = null,
                    rewardDescriptionAr = null,
                    rewardDescriptionEn = null,
                    titleAr = "انتهت استشارات المستشار المالي الذكي لهذا الشهر ($FREE_MONTHLY_AI_ADVISOR_LIMIT)",
                    titleEn = "Monthly AI Financial Advisor Quota Reached ($FREE_MONTHLY_AI_ADVISOR_LIMIT)",
                    messageAr = "تشمل الباقة المجانية $FREE_MONTHLY_AI_ADVISOR_LIMIT تحليلات مالية ذكية شهرياً. قم بالترقية لباقة ميزان برو للحصول على استشارات مالية غير محدودة.",
                    messageEn = "Free plan includes $FREE_MONTHLY_AI_ADVISOR_LIMIT monthly AI financial insights. Upgrade to Mizan Pro for unlimited access."
                )
            }

            QuotaActionType.ADD_RENTAL_ASSET -> {
                if (rentalAssetsCount < FREE_RENTAL_ASSETS_LIMIT) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = rentalAssetsCount,
                    limit = FREE_RENTAL_ASSETS_LIMIT,
                    canUnlockWithRewardedAd = false,
                    rewardBonusType = null,
                    rewardDescriptionAr = null,
                    rewardDescriptionEn = null,
                    titleAr = "وصلت للحد المجاني للأصول المؤجّرة ($FREE_RENTAL_ASSETS_LIMIT)",
                    titleEn = "Free Rental Assets Limit Reached ($FREE_RENTAL_ASSETS_LIMIT)",
                    messageAr = "الباقة المجانية تشمل 3 أصول مؤجّرة. قم بالترقية لإدارة أسطول وعقارات بلا حدود.",
                    messageEn = "Free plan includes up to 3 rentable assets. Upgrade to manage unlimited fleet & real estate."
                )
            }

            QuotaActionType.ADD_OPERATING_RENTAL_CONTRACT -> {
                val limit = FREE_OPERATING_CONTRACTS_LIMIT + counter.bonusRentalContractsFromAds
                if (activeRentalContractsCount < limit) QuotaCheckResult.Allowed
                else QuotaCheckResult.Blocked(
                    action = action,
                    currentUsed = activeRentalContractsCount,
                    limit = limit,
                    canUnlockWithRewardedAd = true,
                    rewardBonusType = RewardBonusType.BONUS_RENTAL_CONTRACT,
                    rewardDescriptionAr = "مشاهدة إعلان لفتح +$AD_REWARD_RENTAL_CONTRACT عقد إيجار تشغيلي مؤقت",
                    rewardDescriptionEn = "Watch 1 ad to unlock +$AD_REWARD_RENTAL_CONTRACT operating rental contract",
                    titleAr = "وصلت للحد المجاني لعقود الإيجار النشطة ($limit)",
                    titleEn = "Free Active Operating Contracts Limit Reached ($limit)",
                    messageAr = "يمكنك مشاهدة إعلان اختياري لفتح عقد إيجار تشغيلي إضافي أو الترقية لعقود وأساطيل بلا حدود.",
                    messageEn = "Watch an optional ad for +1 operating rental contract or upgrade for unlimited contracts."
                )
            }

            QuotaActionType.PRO_MULTI_PHONE_TEAM,
            QuotaActionType.PRO_MULTI_BRANCH,
            QuotaActionType.PRO_RECURRING_INVOICE,
            QuotaActionType.PRO_INSTALLMENT_PLAN,
            QuotaActionType.PRO_LEASE_TO_OWN,
            QuotaActionType.PRO_FLEET_PROFITABILITY -> QuotaCheckResult.Blocked(
                action = action,
                currentUsed = 0,
                limit = 0,
                canUnlockWithRewardedAd = false,
                rewardBonusType = null,
                rewardDescriptionAr = null,
                rewardDescriptionEn = null,
                titleAr = "ميزة احترافية ضمن باقة ميزان برو",
                titleEn = "Mizan Pro Exclusive Feature",
                messageAr = "هذه الميزة (تعدد الهواتف والفروع، الفواتير الدورية، الأقساط، الإيجار المنتهي بالتمليك، وربحية الأسطول) متاحة حصرياً في الباقة المدفوعة.",
                messageEn = "Multi-phone teams, multi-branch, recurring invoices, installment plans, Lease-to-Own, and fleet profitability are included in Mizan Pro."
            )
        }
    }
}

/**
 * Room-backed Freemium Quota & License Manager.
 * Golden Rule: NEVER blocks reading data, viewing reports, or creating/restoring backups.
 */
class QuotaManager(
    private val db: MizanDatabase,
    private val preferences: MizanPreferences
) {
    fun currentPeriodKey(): String = YearMonth.now().toString() // YYYY-MM

    suspend fun getOrCreateCurrentCounter(companyId: String): QuotaUsageCounterEntity {
        val dao = db.rentalAndMonetizationDao()
        val period = currentPeriodKey()
        val existing = dao.getQuotaCounter(companyId, period)
        if (existing != null) return existing
        val earliest = dao.getEarliestMonthKey(companyId) ?: period
        val fresh = QuotaUsageCounterEntity(
            id = "$companyId:$period",
            companyId = companyId,
            periodKey = period,
            firstMonthStartedAt = earliest,
            updatedAt = Instant.now().toString()
        )
        dao.upsertQuotaCounter(fresh)
        return fresh
    }

    suspend fun getActiveLicenseState(): LocalLicenseStateEntity {
        val deviceId = preferences.ensureDeviceAccountId()
        val stored = db.rentalAndMonetizationDao().getLicenseState()
        if (stored == null) {
            return LocalLicenseStateEntity(deviceAccountId = deviceId, planTier = "free", source = "free")
        }
        if (stored.planTier != "free" && !EcdsaLicenseVerifier.isNotExpired(stored.expiryDateIso)) {
            val expired = stored.copy(planTier = "free", source = "free")
            db.rentalAndMonetizationDao().upsertLicenseState(expired)
            return expired
        }
        return stored
    }

    suspend fun isPaidPlanActive(): Boolean {
        val lic = getActiveLicenseState()
        return lic.planTier != "free" && EcdsaLicenseVerifier.isNotExpired(lic.expiryDateIso)
    }

    suspend fun checkActionAllowed(companyId: String, action: QuotaActionType): QuotaCheckResult {
        if (companyId.isBlank()) return QuotaCheckResult.Allowed
        val isPaid = isPaidPlanActive()
        if (isPaid) return QuotaCheckResult.Allowed

        val counter = getOrCreateCurrentCounter(companyId)
        val dao = db.rentalAndMonetizationDao()
        val totalAi = dao.getTotalAiScansUsed(companyId)
        val itemsCount = db.commercialDao().observeInventoryItems(companyId).first().size
        val partiesCount = db.commercialDao().observeParties(companyId).first().size
        val assetsCount = dao.countActiveRentalAssets(companyId)
        val activeContractsCount = dao.countActiveRentalContracts(companyId)

        return QuotaPolicyEngine.evaluate(
            action = action,
            isPaidPlan = false,
            counter = counter,
            totalAiScansUsed = totalAi,
            itemsCount = itemsCount,
            partiesCount = partiesCount,
            rentalAssetsCount = assetsCount,
            activeRentalContractsCount = activeContractsCount
        )
    }

    suspend fun recordConsumption(companyId: String, action: QuotaActionType): QuotaUsageCounterEntity {
        val counter = getOrCreateCurrentCounter(companyId)
        val updated = when (action) {
            QuotaActionType.OPERATION -> counter.copy(opsUsed = counter.opsUsed + 1, updatedAt = Instant.now().toString())
            QuotaActionType.PDF_EXPORT -> counter.copy(pdfUsed = counter.pdfUsed + 1, updatedAt = Instant.now().toString())
            QuotaActionType.AI_INVOICE_SCAN -> counter.copy(aiScansUsed = counter.aiScansUsed + 1, updatedAt = Instant.now().toString())
            QuotaActionType.AI_FINANCIAL_ADVISOR -> counter.copy(aiAdvisorUsed = counter.aiAdvisorUsed + 1, updatedAt = Instant.now().toString())
            else -> counter
        }
        if (updated != counter) {
            db.rentalAndMonetizationDao().upsertQuotaCounter(updated)
        }
        return updated
    }

    suspend fun grantRewardedAdBonus(companyId: String, bonusType: RewardBonusType): QuotaUsageCounterEntity {
        val counter = getOrCreateCurrentCounter(companyId)
        val updated = when (bonusType) {
            RewardBonusType.BONUS_OPS -> counter.copy(bonusOpsFromAds = counter.bonusOpsFromAds + QuotaPolicyEngine.AD_REWARD_OPS)
            RewardBonusType.BONUS_PDF -> counter.copy(bonusPdfFromAds = counter.bonusPdfFromAds + QuotaPolicyEngine.AD_REWARD_PDF)
            RewardBonusType.BONUS_CATALOG -> counter.copy(bonusCatalogFromAds = counter.bonusCatalogFromAds + QuotaPolicyEngine.AD_REWARD_CATALOG)
            RewardBonusType.BONUS_RENTAL_CONTRACT -> counter.copy(bonusRentalContractsFromAds = counter.bonusRentalContractsFromAds + QuotaPolicyEngine.AD_REWARD_RENTAL_CONTRACT)
        }.copy(updatedAt = Instant.now().toString())
        db.rentalAndMonetizationDao().upsertQuotaCounter(updated)
        return updated
    }

    suspend fun applyCloudSubscriptionState(
        planTier: String,
        expiryDateIso: String
    ) {
        val deviceId = preferences.ensureDeviceAccountId()
        val isActive = planTier != "free" && EcdsaLicenseVerifier.isNotExpired(expiryDateIso)
        val existing = db.rentalAndMonetizationDao().getLicenseState()
        // Never overwrite an active ECDSA offline license with a free cloud default
        if (!isActive && existing != null && existing.source == "ecdsa_offline" && EcdsaLicenseVerifier.isNotExpired(existing.expiryDateIso)) {
            return
        }
        db.rentalAndMonetizationDao().upsertLicenseState(
            LocalLicenseStateEntity(
                id = "active_license",
                deviceAccountId = deviceId,
                planTier = if (isActive) planTier else "free",
                expiryDateIso = if (isActive) expiryDateIso else "",
                signedActivationCode = existing?.signedActivationCode.orEmpty(),
                verifiedAt = Instant.now().toString(),
                source = if (isActive) "firestore_cloud" else "free"
            )
        )
    }

    /**
     * Persists a cryptographically verified offline ECDSA P-256 license state (AUD-06).
     */
    suspend fun saveVerifiedOfflineLicenseState(
        deviceAccountId: String,
        planTier: String,
        expiryDateIso: String,
        signedActivationCode: String
    ): LocalLicenseStateEntity {
        val state = LocalLicenseStateEntity(
            id = "active_license",
            deviceAccountId = deviceAccountId.trim(),
            planTier = planTier.trim(),
            expiryDateIso = expiryDateIso.trim(),
            signedActivationCode = signedActivationCode.trim(),
            verifiedAt = Instant.now().toString(),
            source = "ecdsa_offline"
        )
        db.rentalAndMonetizationDao().upsertLicenseState(state)
        return state
    }

    suspend fun buildQuotaSnapshot(companyId: String): QuotaSnapshot {
        val lic = getActiveLicenseState()
        val isPaid = lic.planTier != "free" && EcdsaLicenseVerifier.isNotExpired(lic.expiryDateIso)
        if (companyId.isBlank()) {
            return QuotaSnapshot(
                isPaidPlan = isPaid,
                planTier = lic.planTier,
                expiryDateIso = lic.expiryDateIso,
                periodKey = currentPeriodKey()
            )
        }
        val counter = getOrCreateCurrentCounter(companyId)
        val dao = db.rentalAndMonetizationDao()
        val itemsCount = db.commercialDao().observeInventoryItems(companyId).first().size
        val partiesCount = db.commercialDao().observeParties(companyId).first().size
        val assetsCount = dao.countActiveRentalAssets(companyId)
        val activeContractsCount = dao.countActiveRentalContracts(companyId)
        val totalAi = dao.getTotalAiScansUsed(companyId)
        val opsLimit = QuotaPolicyEngine.computeEffectiveOpsLimit(counter.periodKey, counter.firstMonthStartedAt, counter.bonusOpsFromAds)
        return QuotaSnapshot(
            isPaidPlan = isPaid,
            planTier = lic.planTier,
            expiryDateIso = lic.expiryDateIso,
            periodKey = counter.periodKey,
            opsUsed = counter.opsUsed,
            opsLimit = opsLimit,
            pdfUsed = counter.pdfUsed,
            pdfLimit = QuotaPolicyEngine.MONTHLY_PDF_LIMIT + counter.bonusPdfFromAds,
            itemsCount = itemsCount,
            itemsLimit = QuotaPolicyEngine.FREE_ITEMS_LIMIT + counter.bonusCatalogFromAds,
            partiesCount = partiesCount,
            partiesLimit = QuotaPolicyEngine.FREE_PARTIES_LIMIT + counter.bonusCatalogFromAds,
            rentalAssetsCount = assetsCount,
            rentalAssetsLimit = QuotaPolicyEngine.FREE_RENTAL_ASSETS_LIMIT,
            activeRentalContractsCount = activeContractsCount,
            rentalContractsLimit = QuotaPolicyEngine.FREE_OPERATING_CONTRACTS_LIMIT + counter.bonusRentalContractsFromAds,
            aiScansUsed = totalAi,
            aiScansLimit = QuotaPolicyEngine.FREE_AI_TRIAL_SCANS,
            aiAdvisorUsed = counter.aiAdvisorUsed,
            aiAdvisorLimit = QuotaPolicyEngine.FREE_MONTHLY_AI_ADVISOR_LIMIT,
            isFirstMonthBonus = counter.periodKey == counter.firstMonthStartedAt
        )
    }
}
