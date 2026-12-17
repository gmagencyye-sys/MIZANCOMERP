package com.example

import com.example.data.local.entity.LocalLicenseStateEntity
import com.example.data.local.entity.QuotaUsageCounterEntity
import com.example.data.repository.RentalAccountingMath
import com.example.domain.monetization.ActivationTokenPayload
import com.example.domain.monetization.EcdsaLicenseVerifier
import com.example.domain.monetization.LicenseVerificationResult
import com.example.domain.monetization.QuotaActionType
import com.example.domain.monetization.QuotaCheckResult
import com.example.domain.monetization.QuotaPolicyEngine
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.LocalAccountIdentitySnapshot
import com.example.domain.security.PortableBackupManager
import com.example.domain.security.RbacEngine
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.time.LocalDate
import java.util.Base64

class MizanV3ReleaseTest {

    private val json = Json { encodeDefaults = true }

    // -------------------------------------------------------------------------
    // 1. Portable .mizanbak v3 Backup/Restore & Subscription Survival After Reinstall
    // -------------------------------------------------------------------------

    @Test
    fun portableBackupV3_preservesIdentityDeviceAccountIdAndPaidLicenseAcrossReinstall() {
        val fakeSqliteDb = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII) + ByteArray(256) { (it % 127).toByte() }
        val saltHex = RbacEngine.generateSaltHex()
        val hashHex = RbacEngine.hashPin("778899", saltHex)
        val identity = LocalAccountIdentitySnapshot(
            id = "local_owner_account",
            fullName = "سالم العبدلي",
            usernameOrPhone = "777123456",
            pinSaltHex = saltHex,
            pinHashHex = hashHex,
            backupRecoveryId = "MZN-ABCD-1234",
            createdAt = "2026-01-01T00:00:00Z"
        )
        val paidLicense = LocalLicenseStateEntity(
            id = "active_license",
            deviceAccountId = "MZN-ABCD-1234",
            planTier = "business_annual",
            expiryDateIso = "2027-12-31",
            signedActivationCode = "MZN3.SAMPLE_PAYLOAD.SAMPLE_SIG",
            verifiedAt = "2026-12-09T08:00:00Z",
            source = "ecdsa_offline"
        )

        val (encryptedArchive, dbSha) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqliteDb,
            passphrase = "778899",
            exportedTarget = "google_drive",
            activeCompanyId = "co-main-1",
            activeCompanyNameAr = "مؤسسة الأفق للتجارة",
            deviceAccountId = "MZN-ABCD-1234",
            localAccount = identity,
            licenseState = paidLicense,
            companyCount = 2,
            totalJournalEntries = 148,
            isGloballyBalanced = true
        )

        val (restoredBundle, restoredDbBytes) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = encryptedArchive,
            passphrase = "778899",
            expectedUsernameOrPhone = "777123456",
            requireSqliteHeader = true
        )

        assertArrayEquals(fakeSqliteDb, restoredDbBytes)
        assertEquals(dbSha, restoredBundle.dbSha256Hex)
        assertEquals("MZN-ABCD-1234", restoredBundle.deviceAccountId)
        assertNotNull(restoredBundle.licenseState)
        assertEquals("business_annual", restoredBundle.licenseState?.planTier)
        assertEquals("MZN3.SAMPLE_PAYLOAD.SAMPLE_SIG", restoredBundle.licenseState?.signedActivationCode)
        assertEquals("777123456", restoredBundle.localAccount?.usernameOrPhone)
    }

    @Test(expected = LedgerConstraintException::class)
    fun portableBackupV3_rejectsWrongUsernameOnLoginRestore() {
        val fakeSqliteDb = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII) + ByteArray(64) { 1 }
        val saltHex = RbacEngine.generateSaltHex()
        val hashHex = RbacEngine.hashPin("4321", saltHex)
        val identity = LocalAccountIdentitySnapshot(
            id = "local_owner_account",
            fullName = "سالم",
            usernameOrPhone = "777111222",
            pinSaltHex = saltHex,
            pinHashHex = hashHex,
            backupRecoveryId = "MZN-1111-2222",
            createdAt = "2026-01-01T00:00:00Z"
        )
        val (encryptedArchive, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqliteDb,
            passphrase = "4321",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة",
            deviceAccountId = "MZN-1111-2222",
            localAccount = identity,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 10,
            isGloballyBalanced = true
        )
        PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = encryptedArchive,
            passphrase = "4321",
            expectedUsernameOrPhone = "999999999",
            requireSqliteHeader = true
        )
    }

    @Test(expected = Exception::class)
    fun portableBackupV3_rejectsWrongPassphraseOrTamperedCiphertext() {
        val fakeSqliteDb = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII) + ByteArray(64) { 5 }
        val (encryptedArchive, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqliteDb,
            passphrase = "strong-pass-123",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة",
            deviceAccountId = "MZN-9999-8888",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 5,
            isGloballyBalanced = true
        )
        PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = encryptedArchive,
            passphrase = "wrong-pass",
            requireSqliteHeader = true
        )
    }

    // -------------------------------------------------------------------------
    // 2. Rental & Lease-to-Own Strict Integer Math + Non-Negative 1250 Guard
    // -------------------------------------------------------------------------

    @Test
    fun rentalMath_leaseToOwnScheduleHasZeroMinorUnitLoss() {
        // Total = 100,000.00 (10,000,000 minor), Down = 10,000.00, Balloon = 5,000.00, 12 installments -> 85,000.00 / 12
        val schedule = RentalAccountingMath.buildLeaseToOwnScheduleMinor(
            contractTotalMinor = 10_000_000L,
            downPaymentMinor = 1_000_000L,
            balloonPaymentMinor = 500_000L,
            installmentCount = 12
        )
        assertEquals(13, schedule.size) // 12 installments + 1 final balloon
        assertEquals(500_000L, schedule.last())
        assertEquals(9_000_000L, schedule.sum()) // down + sum(schedule) == 10,000,000 EXACTLY
    }

    @Test
    fun rentalMath_safeDerecognitionCapsCredit1250ToPreventNegativeAssetBalance() {
        // Owner requirement #3: never let account 1250 go negative on ownership transfer!
        assertEquals(0L, RentalAccountingMath.computeSafeDerecognitionMinor(assetBookValueMinor = 5_000_000L, actualAccount1250BalanceMinor = 0L))
        assertEquals(0L, RentalAccountingMath.computeSafeDerecognitionMinor(assetBookValueMinor = 5_000_000L, actualAccount1250BalanceMinor = -100L))
        assertEquals(3_200_000L, RentalAccountingMath.computeSafeDerecognitionMinor(assetBookValueMinor = 5_000_000L, actualAccount1250BalanceMinor = 3_200_000L))
        assertEquals(5_000_000L, RentalAccountingMath.computeSafeDerecognitionMinor(assetBookValueMinor = 5_000_000L, actualAccount1250BalanceMinor = 8_000_000L))
    }

    @Test
    fun rentalMath_depositSettlementAndProfitRecoveryBps() {
        RentalAccountingMath.validateDepositSettlement(remainingDepositMinor = 200_000L, refundMinor = 150_000L, forfeitMinor = 50_000L)
        val (netProfit, recoveryBps) = RentalAccountingMath.computeAssetProfitAndRecoveryBps(
            collectedRentMinor = 600_000L,
            maintenanceCostMinor = 100_000L,
            purchaseCostMinor = 1_000_000L
        )
        assertEquals(500_000L, netProfit)
        assertEquals(5_000L, recoveryBps) // 50.00% capital recovered
        assertEquals(7_500, RentalAccountingMath.ownershipProgressBps(paidMinor = 750_000L, totalMinor = 1_000_000L))
    }

    // -------------------------------------------------------------------------
    // 3. Freemium QuotaPolicyEngine & Respectful Optional Rewarded Ads Rules
    // -------------------------------------------------------------------------

    @Test
    fun quotaPolicy_enforcesFirstMonth50RegularMonth30AiTrial3AndPaidExclusives() {
        val month1Counter = QuotaUsageCounterEntity(
            id = "co-1_2026-12",
            companyId = "co-1",
            periodKey = "2026-12",
            opsUsed = 49,
            pdfUsed = 10,
            aiScansUsed = 3,
            bonusOpsFromAds = 0,
            bonusPdfFromAds = 0,
            bonusCatalogFromAds = 0,
            bonusRentalContractsFromAds = 0,
            firstMonthStartedAt = "2026-12-01",
            updatedAt = "2026-12-09T00:00:00Z"
        )
        // Month 1 allows 50 ops
        assertEquals(50, QuotaPolicyEngine.computeEffectiveOpsLimit("2026-12", "2026-12-01", 0))
        assertTrue(
            QuotaPolicyEngine.evaluate(
                action = QuotaActionType.OPERATION,
                isPaidPlan = false,
                counter = month1Counter,
                totalAiScansUsed = 3,
                itemsCount = 10,
                partiesCount = 10,
                rentalAssetsCount = 1,
                activeRentalContractsCount = 1
            ) is QuotaCheckResult.Allowed
        )

        // Month 2 drops to 30 ops; at 30 ops, blocked WITH optional rewarded ad option
        val month2Counter = month1Counter.copy(periodKey = "2027-01", opsUsed = 30)
        assertEquals(30, QuotaPolicyEngine.computeEffectiveOpsLimit("2027-01", "2026-12-01", 0))
        val opsBlocked = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.OPERATION,
            isPaidPlan = false,
            counter = month2Counter,
            totalAiScansUsed = 3,
            itemsCount = 10,
            partiesCount = 10,
            rentalAssetsCount = 1,
            activeRentalContractsCount = 1
        ) as QuotaCheckResult.Blocked
        assertTrue(opsBlocked.canUnlockWithRewardedAd)

        // AI scans: 3 trial ONLY — NEVER unlockable by ads
        val aiBlocked = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.AI_INVOICE_SCAN,
            isPaidPlan = false,
            counter = month1Counter,
            totalAiScansUsed = 3,
            itemsCount = 10,
            partiesCount = 10,
            rentalAssetsCount = 1,
            activeRentalContractsCount = 1
        ) as QuotaCheckResult.Blocked
        assertFalse(aiBlocked.canUnlockWithRewardedAd)

        // Lease-to-Own is strictly Paid exclusive (never ads)
        val ltoBlocked = QuotaPolicyEngine.evaluate(
            action = QuotaActionType.PRO_LEASE_TO_OWN,
            isPaidPlan = false,
            counter = month1Counter,
            totalAiScansUsed = 0,
            itemsCount = 0,
            partiesCount = 0,
            rentalAssetsCount = 0,
            activeRentalContractsCount = 0
        ) as QuotaCheckResult.Blocked
        assertFalse(ltoBlocked.canUnlockWithRewardedAd)

        // Paid plan bypasses EVERY quota & exclusive feature gate
        for (act in QuotaActionType.entries) {
            val res = QuotaPolicyEngine.evaluate(
                action = act,
                isPaidPlan = true,
                counter = month2Counter,
                totalAiScansUsed = 999,
                itemsCount = 999,
                partiesCount = 999,
                rentalAssetsCount = 999,
                activeRentalContractsCount = 999
            )
            assertTrue("Expected Paid plan to allow $act", res is QuotaCheckResult.Allowed)
        }
    }

    // -------------------------------------------------------------------------
    // 4. Offline ECDSA P-256 Activation Code Verification
    // -------------------------------------------------------------------------

    @Test
    fun ecdsaLicenseVerifier_validatesSignedTokenAndRejectsTamperingMismatchAndExpiry() {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"))
        val keyPair = kpg.generateKeyPair()

        fun signToken(payload: ActivationTokenPayload): String {
            val payloadBytes = json.encodeToString(payload).toByteArray(Charsets.UTF_8)
            val sig = Signature.getInstance("SHA256withECDSA")
            sig.initSign(keyPair.private)
            sig.update(payloadBytes)
            val sigBytes = sig.sign()
            val enc = Base64.getUrlEncoder().withoutPadding()
            return "MZN3.${enc.encodeToString(payloadBytes)}.${enc.encodeToString(sigBytes)}"
        }

        val today = LocalDate.of(2026, 12, 9)
        val validPayload = ActivationTokenPayload(
            targetId = "MZN-7F3A-92C1",
            planTier = "pro_yearly",
            expiryDateIso = "2027-12-09",
            issuedAtIso = "2026-12-09",
            nonce = "SN-2026-0001"
        )
        val validCode = signToken(validPayload)

        // 1) Valid signature + matching deviceAccountId + future expiry -> Valid
        val okRes = EcdsaLicenseVerifier.verifyActivationCode(
            rawCode = validCode,
            expectedTargetIds = setOf("MZN-7F3A-92C1"),
            todayDate = today,
            publicKeyOverride = keyPair.public
        )
        assertTrue(okRes is LicenseVerificationResult.Valid)
        assertEquals("pro_yearly", (okRes as LicenseVerificationResult.Valid).payload.planTier)

        // 2) Tampered payload/signature -> INVALID_SIGNATURE
        val tampered = validCode.dropLast(3) + "AAA"
        val tamperRes = EcdsaLicenseVerifier.verifyActivationCode(
            rawCode = tampered,
            expectedTargetIds = setOf("MZN-7F3A-92C1"),
            todayDate = today,
            publicKeyOverride = keyPair.public
        ) as LicenseVerificationResult.Invalid
        assertEquals("INVALID_SIGNATURE", tamperRes.reasonCode)

        // 3) Valid signature bound to a DIFFERENT device -> TARGET_MISMATCH
        val wrongDeviceRes = EcdsaLicenseVerifier.verifyActivationCode(
            rawCode = validCode,
            expectedTargetIds = setOf("MZN-0000-1111"),
            todayDate = today,
            publicKeyOverride = keyPair.public
        ) as LicenseVerificationResult.Invalid
        assertEquals("TARGET_MISMATCH", wrongDeviceRes.reasonCode)

        // 4) Expired date -> EXPIRED
        val expiredCode = signToken(validPayload.copy(expiryDateIso = "2026-12-01"))
        val expiredRes = EcdsaLicenseVerifier.verifyActivationCode(
            rawCode = expiredCode,
            expectedTargetIds = setOf("MZN-7F3A-92C1"),
            todayDate = today,
            publicKeyOverride = keyPair.public
        ) as LicenseVerificationResult.Invalid
        assertEquals("EXPIRED", expiredRes.reasonCode)
    }
}
