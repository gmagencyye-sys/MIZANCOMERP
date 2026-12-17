package com.example

import com.example.data.local.entity.LocalUserEntity
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.InstallmentMath
import com.example.data.repository.PosAndTradeRepository
import com.example.domain.export.ZatcaQrGenerator
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.EncryptedBackupVault
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.Base64

class MizanEnterpriseTest {

    private fun fakeUser(id: String, role: MizanRole, isActive: Boolean = true): LocalUserEntity {
        val salt = RbacEngine.generateSaltHex()
        val hash = RbacEngine.hashPin("1234", salt)
        return LocalUserEntity(
            id = id,
            companyId = "comp-test",
            username = id,
            displayNameAr = id,
            displayNameEn = id,
            role = role.dbValue,
            pinSaltHex = salt,
            pinHashHex = hash,
            isActive = isActive,
            createdAt = "2026-12-07T00:00:00Z"
        )
    }

    @Test
    fun rbacDenyByDefaultAndCostMasking() {
        val owner = fakeUser("u-owner", MizanRole.OWNER)
        val accountant = fakeUser("u-acc", MizanRole.ACCOUNTANT)
        val operator = fakeUser("u-pos", MizanRole.OPERATOR)
        val viewer = fakeUser("u-view", MizanRole.VIEWER)
        val inactiveOwner = fakeUser("u-dead", MizanRole.OWNER, isActive = false)

        // Null / inactive user is always denied
        assertFalse(RbacEngine.hasPermission(null, MizanPermission.REPORTS_VIEW))
        assertFalse(RbacEngine.hasPermission(inactiveOwner, MizanPermission.LEDGER_POST))

        // Owner & Accountant can see cost/margin, Operator & Viewer cannot
        assertTrue(RbacEngine.canViewCostAndMargin(owner))
        assertTrue(RbacEngine.canViewCostAndMargin(accountant))
        assertFalse(RbacEngine.canViewCostAndMargin(operator))
        assertFalse(RbacEngine.canViewCostAndMargin(viewer))

        // Operator can operate POS but cannot post raw ledger entries or manage users
        assertTrue(RbacEngine.hasPermission(operator, MizanPermission.POS_OPERATE))
        assertFalse(RbacEngine.hasPermission(operator, MizanPermission.LEDGER_POST))
        assertFalse(RbacEngine.hasPermission(operator, MizanPermission.SECURITY_MANAGE_USERS))

        // Viewer can only view reports
        assertTrue(RbacEngine.hasPermission(viewer, MizanPermission.REPORTS_VIEW))
        assertFalse(RbacEngine.hasPermission(viewer, MizanPermission.COMMERCIAL_INVOICE))
    }

    @Test
    fun makerCheckerBlocksSelfApprovalAndAllowsIndependentChecker() {
        val owner = fakeUser("usr-a-owner", MizanRole.OWNER)
        val accountant = fakeUser("usr-a-acc", MizanRole.ACCOUNTANT)
        val operator = fakeUser("usr-a-pos", MizanRole.OPERATOR)

        // Self-approval blocked when makerCheckerEnabled = true
        try {
            RbacEngine.enforceMakerChecker("usr-a-acc", accountant, makerCheckerEnabled = true)
            fail("Expected Maker-Checker self-approval to be blocked")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_MAKER_CHECKER", ex.code)
        }

        // Different authorized approver succeeds
        RbacEngine.enforceMakerChecker("usr-a-acc", owner, makerCheckerEnabled = true)

        // Unauthorized role (Operator) cannot approve even another user's request
        try {
            RbacEngine.enforceMakerChecker("usr-a-acc", operator, makerCheckerEnabled = true)
            fail("Expected Operator without APPROVAL_DECIDE permission to be blocked")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_RBAC", ex.code)
        }

        // When Maker-Checker is explicitly disabled, authorized user can self-approve
        RbacEngine.enforceMakerChecker("usr-a-owner", owner, makerCheckerEnabled = false)
    }

    @Test
    fun pbkdf2PinHashVerification() {
        val salt = RbacEngine.generateSaltHex()
        val hash = RbacEngine.hashPin("9876", salt)
        assertTrue(RbacEngine.verifyPin("9876", salt, hash))
        assertFalse(RbacEngine.verifyPin("1111", salt, hash))
    }

    @Test
    fun aes256GcmBackupVaultRoundTripAndWrongPassphraseRejection() {
        val plaintext = """{"company":"Sanaa","balanced":true,"entries":42}""".toByteArray(Charsets.UTF_8)
        val envelope = EncryptedBackupVault.encryptBytes(plaintext, "MizanStrongPass#2026")
        assertEquals("AES-256-GCM+PBKDF2-SHA256", envelope.algorithm)

        val decrypted = EncryptedBackupVault.decryptBytes(envelope, "MizanStrongPass#2026")
        assertArrayEquals(plaintext, decrypted)

        try {
            EncryptedBackupVault.decryptBytes(envelope, "WrongPassphrase!")
            fail("Expected AES-GCM authentication tag failure on wrong passphrase")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_DECRYPT", ex.code)
        }
    }

    @Test
    fun uomRationalBigIntegerConversionsAreExact() {
        // 2.50 Boxes * (12 / 1) = 30.00 Each (scaled by 100 -> 3000)
        assertEquals(3000L, PosAndTradeRepository.convertUomQtyScaled(250L, 12L, 1L))
        // 500.00 Grams * (1 / 1000) = 0.50 KG (scaled by 100 -> 50)
        assertEquals(50L, PosAndTradeRepository.convertUomQtyScaled(50_000L, 1L, 1000L))
        // 1.00 * (1 / 3) -> 100 / 3 = 33.33 -> rounds half-away-from-zero to 33
        assertEquals(33L, PosAndTradeRepository.convertUomQtyScaled(100L, 1L, 3L))
        // 2.00 * (1 / 3) -> 200 / 3 = 66.66 -> rounds half-away-from-zero to 67
        assertEquals(67L, PosAndTradeRepository.convertUomQtyScaled(200L, 1L, 3L))
    }

    @Test
    fun zatcaPhase1TlvBase64EncodesAllFiveTagsWithExactMinorUnits() {
        val base64 = ZatcaQrGenerator.encodeTlvBase64(
            sellerName = "متجر النور للتجارة",
            vatNumber = "310122393500003",
            timestampIso = "2026-12-08T14:30:00Z",
            invoiceTotalMinor = 115000L, // 1150.00
            vatTotalMinor = 15000L,      // 150.00
            minorUnitScale = 2
        )
        val raw = Base64.getDecoder().decode(base64)
        val parsed = mutableMapOf<Int, String>()
        var idx = 0
        while (idx < raw.size) {
            val tag = raw[idx].toInt() and 0xFF
            val len = raw[idx + 1].toInt() and 0xFF
            val value = String(raw, idx + 2, len, StandardCharsets.UTF_8)
            parsed[tag] = value
            idx += 2 + len
        }
        assertEquals("متجر النور للتجارة", parsed[1])
        assertEquals("310122393500003", parsed[2])
        assertEquals("2026-12-08T14:30:00Z", parsed[3])
        assertEquals("1150.00", parsed[4])
        assertEquals("150.00", parsed[5])
    }

    @Test
    fun exactLongInstallmentSplittingNeverLosesMinorUnits() {
        val threeParts = InstallmentMath.splitExactMinor(100_00L, 3)
        assertEquals(listOf(3333L, 3333L, 3334L), threeParts)
        assertEquals(100_00L, threeParts.sum())

        val sevenParts = InstallmentMath.splitExactMinor(1_000_00L, 7)
        assertEquals(7, sevenParts.size)
        assertEquals(1_000_00L, sevenParts.sum())
        assertTrue(sevenParts.all { it > 0L })
    }

    @Test
    fun businessSizeProfilesAdaptDefaultModeAndModules() {
        assertTrue(BusinessSizeProfile.SOLO.defaultSimpleMode)
        assertTrue(BusinessSizeProfile.SHOP.defaultSimpleMode)
        assertFalse(BusinessSizeProfile.ENTERPRISE.defaultSimpleMode)
        assertTrue(BusinessSizeProfile.ENTERPRISE.defaultModulesCsv.contains("branches"))
        assertTrue(BusinessSizeProfile.ENTERPRISE.defaultModulesCsv.contains("recurring"))
    }
}
