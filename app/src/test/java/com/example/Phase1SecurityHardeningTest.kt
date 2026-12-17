package com.example

import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.QuotaUsageCounterEntity
import com.example.domain.monetization.QuotaActionType
import com.example.domain.monetization.QuotaCheckResult
import com.example.domain.monetization.QuotaPolicyEngine
import com.example.domain.money.MoneyEngine
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import com.example.ui.viewmodel.ReportDateRangeValidator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Phase1SecurityHardeningTest {

    private fun userWithRole(role: MizanRole, active: Boolean = true): LocalUserEntity {
        val salt = RbacEngine.generateSaltHex()
        return LocalUserEntity(
            id = "usr-${role.dbValue}",
            companyId = "co-1",
            username = role.dbValue,
            displayNameAr = role.labelAr,
            displayNameEn = role.labelEn,
            role = role.dbValue,
            pinSaltHex = salt,
            pinHashHex = RbacEngine.hashPin("9876", salt),
            isActive = active,
            createdAt = "2026-12-09T00:00:00Z"
        )
    }

    // -------------------------------------------------------------------------
    // 1. AI Financial Advisor RBAC Gate (Deny-by-Default)
    // -------------------------------------------------------------------------

    @Test
    fun rbac_aiFinancialAdvisorAllowedOnlyForOwnerAdminAccountant() {
        assertTrue(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.OWNER)))
        assertTrue(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.ADMIN)))
        assertTrue(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.ACCOUNTANT)))

        // Cashier/Operator and Viewer must NOT access financial margin/profit AI insights
        assertFalse(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.OPERATOR)))
        assertFalse(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.VIEWER)))
        assertFalse(RbacEngine.canUseAiFinancialAdvisor(userWithRole(MizanRole.OWNER, active = false)))
        assertFalse(RbacEngine.canUseAiFinancialAdvisor(null))
        assertFalse(RbacEngine.hasPermission(MizanRole.OPERATOR, MizanPermission.AI_FINANCIAL_ADVISOR))
    }

    // -------------------------------------------------------------------------
    // 2. AI Financial Advisor Monthly Quota Enforcement
    // -------------------------------------------------------------------------

    @Test
    fun quotaPolicy_aiFinancialAdvisorEnforcesMonthlyLimit5AndUnlimitedOnPaid() {
        val counterAt4 = QuotaUsageCounterEntity(
            id = "co-1:2026-12",
            companyId = "co-1",
            periodKey = "2026-12",
            aiAdvisorUsed = 4,
            firstMonthStartedAt = "2026-12",
            updatedAt = "2026-12-09T00:00:00Z"
        )
        val allowed = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.AI_FINANCIAL_ADVISOR,
            isPaidPlan = false,
            counter = counterAt4,
            totalAiScansUsed = 0,
            itemsCount = 0,
            partiesCount = 0,
            rentalAssetsCount = 0,
            activeRentalContractsCount = 0
        )
        assertTrue(allowed is QuotaCheckResult.Allowed)

        val counterAt5 = counterAt4.copy(aiAdvisorUsed = 5)
        val blocked = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.AI_FINANCIAL_ADVISOR,
            isPaidPlan = false,
            counter = counterAt5,
            totalAiScansUsed = 0,
            itemsCount = 0,
            partiesCount = 0,
            rentalAssetsCount = 0,
            activeRentalContractsCount = 0
        ) as QuotaCheckResult.Blocked
        assertEquals(5, blocked.currentUsed)
        assertEquals(QuotaPolicyEngine.FREE_MONTHLY_AI_ADVISOR_LIMIT, blocked.limit)
        assertFalse(blocked.canUnlockWithRewardedAd)

        val paidAllowed = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.AI_FINANCIAL_ADVISOR,
            isPaidPlan = true,
            counter = counterAt4.copy(aiAdvisorUsed = 999),
            totalAiScansUsed = 0,
            itemsCount = 0,
            partiesCount = 0,
            rentalAssetsCount = 0,
            activeRentalContractsCount = 0
        )
        assertTrue(paidAllowed is QuotaCheckResult.Allowed)
    }

    // -------------------------------------------------------------------------
    // 3. Deterministic Commercial RequestHash (Idempotency Conflict Guard)
    // -------------------------------------------------------------------------

    @Test
    fun commercialRequestHash_isOrderIndependentForLinesAndDetectsPayloadTampering() {
        val hashA = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "invoice",
            companyId = "co-1",
            headerFields = listOf("sales", "party-1", "fp-2026", "2026-12-09", "2026-12-09", "YER", "1.000000", "cash", "acc-1010", ""),
            lineTokens = listOf("item-1|wh-1|Coffee|100|50000|0|500", "item-2|wh-1|Tea|200|25000|0|500")
        )
        val hashAReordered = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "invoice",
            companyId = "co-1",
            headerFields = listOf("sales", "party-1", "fp-2026", "2026-12-09", "2026-12-09", "YER", "1.000000", "cash", "acc-1010", ""),
            lineTokens = listOf("item-2|wh-1|Tea|200|25000|0|500", "item-1|wh-1|Coffee|100|50000|0|500")
        )
        val hashTamperedAmount = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "invoice",
            companyId = "co-1",
            headerFields = listOf("sales", "party-1", "fp-2026", "2026-12-09", "2026-12-09", "YER", "1.000000", "cash", "acc-1010", ""),
            lineTokens = listOf("item-1|wh-1|Coffee|100|99999|0|500", "item-2|wh-1|Tea|200|25000|0|500")
        )

        assertEquals(64, hashA.length)
        assertEquals(hashA, hashAReordered)
        assertNotEquals(hashA, hashTamperedAmount)
    }

    // -------------------------------------------------------------------------
    // 4. Report Date Range Validation (fromDate <= toDate & ISO Format)
    // -------------------------------------------------------------------------

    @Test
    fun reportDateRangeValidator_acceptsValidRangesAndRejectsReversedOrMalformedDates() {
        assertNull(ReportDateRangeValidator.validate("", ""))
        assertNull(ReportDateRangeValidator.validate("2026-01-01", "2026-12-31"))
        assertNull(ReportDateRangeValidator.validate("2026-06-15", "2026-06-15"))
        assertNull(ReportDateRangeValidator.validate("2026-01-01", ""))

        assertNotNull(ReportDateRangeValidator.validate("2026-12-31", "2026-01-01"))
        assertNotNull(ReportDateRangeValidator.validate("2026/01/01", "2026-12-31"))
        assertNotNull(ReportDateRangeValidator.validate("2026-02-30", "2026-12-31"))
    }
}
