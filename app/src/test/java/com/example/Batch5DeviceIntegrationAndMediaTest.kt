package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.entity.LocalUserEntity
import com.example.data.repository.MediaIdentityRepository
import com.example.domain.device.ContactPickerParser
import com.example.domain.money.CalcOperator
import com.example.domain.money.FinancialCalculatorEngine
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Batch5DeviceIntegrationAndMediaTest {

    private val validPng = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52
    )
    private val validJpeg = byteArrayOf(
        0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(),
        0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01
    )
    private val validWebp = byteArrayOf(
        'R'.code.toByte(), 'I'.code.toByte(), 'F'.code.toByte(), 'F'.code.toByte(),
        0x24, 0x00, 0x00, 0x00,
        'W'.code.toByte(), 'E'.code.toByte(), 'B'.code.toByte(), 'P'.code.toByte()
    )

    private fun testUser(id: String, companyId: String, role: MizanRole, isActive: Boolean = true): LocalUserEntity {
        return LocalUserEntity(
            id = id,
            companyId = companyId,
            username = id,
            displayNameAr = "مستخدم $id",
            displayNameEn = "User $id",
            role = role.dbValue,
            pinSaltHex = "",
            pinHashHex = "",
            isActive = isActive,
            createdAt = "2026-12-13T10:00:00Z"
        )
    }

    @Test
    fun calculator_exactBigDecimalArithmetic_zeroFloatDrift_andScaleRounding() {
        // 0.1 + 0.2 == 0.3 (exact BigDecimal, no IEEE-754 drift)
        var s = FinancialCalculatorEngine.initial("0.1")
        s = FinancialCalculatorEngine.applyOperator(s, CalcOperator.ADD)
        s = FinancialCalculatorEngine.inputDigit(s, '0')
        s = FinancialCalculatorEngine.inputDecimalPoint(s)
        s = FinancialCalculatorEngine.inputDigit(s, '2')
        s = FinancialCalculatorEngine.evaluate(s)
        assertEquals("0.3", s.display)

        // Percentage addition: 200 + 15% = 230
        var taxCalc = FinancialCalculatorEngine.initial("200")
        taxCalc = FinancialCalculatorEngine.applyOperator(taxCalc, CalcOperator.ADD)
        taxCalc = FinancialCalculatorEngine.inputDigit(taxCalc, '1')
        taxCalc = FinancialCalculatorEngine.inputDigit(taxCalc, '5')
        taxCalc = FinancialCalculatorEngine.applyPercent(taxCalc)
        taxCalc = FinancialCalculatorEngine.evaluate(taxCalc)
        assertEquals("230", taxCalc.display)

        // Scale rounding HALF_UP: 10 / 3 => 3.33 at scale 2, and 2.555 => 2.56 at scale 2
        var divCalc = FinancialCalculatorEngine.initial("10")
        divCalc = FinancialCalculatorEngine.applyOperator(divCalc, CalcOperator.DIVIDE)
        divCalc = FinancialCalculatorEngine.inputDigit(divCalc, '3')
        divCalc = FinancialCalculatorEngine.evaluate(divCalc)
        assertEquals("3.33", FinancialCalculatorEngine.formatForTargetScale(divCalc, 2))

        val halfUp = FinancialCalculatorEngine.initial("2.555")
        assertEquals("2.56", FinancialCalculatorEngine.formatForTargetScale(halfUp, 2))

        // Division by zero handled gracefully without crash
        var dz = FinancialCalculatorEngine.initial("50")
        dz = FinancialCalculatorEngine.applyOperator(dz, CalcOperator.DIVIDE)
        dz = FinancialCalculatorEngine.inputDigit(dz, '0')
        dz = FinancialCalculatorEngine.evaluate(dz)
        assertNotNull(dz.errorMessage)
        assertNull(FinancialCalculatorEngine.formatForTargetScale(dz, 2))
    }

    @Test
    fun mediaIdentity_magicBytes_sizeLimit_pathConfinement_andDedicatedRbac() {
        val context = ApplicationProvider.getApplicationContext<Context>()

        // Magic bytes detection
        assertEquals("image/png", MediaIdentityRepository.detectImageMimeFromMagicBytes(validPng))
        assertEquals("image/jpeg", MediaIdentityRepository.detectImageMimeFromMagicBytes(validJpeg))
        assertEquals("image/webp", MediaIdentityRepository.detectImageMimeFromMagicBytes(validWebp))
        assertNull(MediaIdentityRepository.detectImageMimeFromMagicBytes("<svg><script>alert(1)</script></svg>".toByteArray()))

        // Dedicated RBAC matrix check
        assertTrue(RbacEngine.hasPermission(MizanRole.VIEWER, MizanPermission.PROFILE_AVATAR_MANAGE))
        assertFalse(RbacEngine.hasPermission(MizanRole.VIEWER, MizanPermission.ENTITY_LOGO_MANAGE))
        assertFalse(RbacEngine.hasPermission(MizanRole.OPERATOR, MizanPermission.ENTITY_LOGO_MANAGE))
        assertFalse(RbacEngine.hasPermission(MizanRole.ACCOUNTANT, MizanPermission.ENTITY_LOGO_MANAGE))
        assertTrue(RbacEngine.hasPermission(MizanRole.OWNER, MizanPermission.ENTITY_LOGO_MANAGE))
        assertTrue(RbacEngine.hasPermission(MizanRole.ADMIN, MizanPermission.ENTITY_LOGO_MANAGE))

        val ownerA = testUser("usr-owner-a", "comp-a", MizanRole.OWNER)
        val viewerA = testUser("usr-viewer-a", "comp-a", MizanRole.VIEWER)
        val ownerB = testUser("usr-owner-b", "comp-b", MizanRole.OWNER)

        // 1. Viewer can update OWN avatar
        val avatarMeta = MediaIdentityRepository.saveUserAvatarBytes(context, viewerA, viewerA.id, validPng)
        assertEquals("image/png", avatarMeta.mimeType)
        assertTrue(File(avatarMeta.absolutePath).exists())
        assertTrue(avatarMeta.absolutePath.contains("mizan_media"))

        // 2. Viewer CANNOT overwrite another user's avatar
        val selfErr = runCatching {
            MediaIdentityRepository.saveUserAvatarBytes(context, viewerA, ownerA.id, validPng)
        }.exceptionOrNull()
        assertTrue(selfErr is LedgerConstraintException)
        assertEquals("403_SELF_AVATAR_ONLY", (selfErr as LedgerConstraintException).code)

        // 3. Viewer CANNOT update Company Logo -> 403_RBAC
        val logoRbacErr = runCatching {
            MediaIdentityRepository.saveCompanyLogoBytes(context, viewerA, "comp-a", validJpeg)
        }.exceptionOrNull()
        assertTrue(logoRbacErr is LedgerConstraintException)
        assertEquals("403_RBAC", (logoRbacErr as LedgerConstraintException).code)

        // 4. Cross-company Owner B CANNOT update Company A logo -> 403_TENANT_ISOLATION
        val crossTenantErr = runCatching {
            MediaIdentityRepository.saveCompanyLogoBytes(context, ownerB, "comp-a", validJpeg)
        }.exceptionOrNull()
        assertTrue(crossTenantErr is LedgerConstraintException)
        assertEquals("403_TENANT_ISOLATION", (crossTenantErr as LedgerConstraintException).code)

        // 5. Spoofed SVG rejected with 422_INVALID_IMAGE_SIGNATURE
        val spoofErr = runCatching {
            MediaIdentityRepository.saveCompanyLogoBytes(
                context,
                ownerA,
                "comp-a",
                "<svg xmlns='http://www.w3.org/2000/svg'><script>x</script></svg>".toByteArray()
            )
        }.exceptionOrNull()
        assertTrue(spoofErr is LedgerConstraintException)
        assertEquals("422_INVALID_IMAGE_SIGNATURE", (spoofErr as LedgerConstraintException).code)

        // 6. Oversized image (> 5 MiB) rejected with 413_MEDIA_TOO_LARGE
        val huge = ByteArray((MediaIdentityRepository.MAX_MEDIA_BYTES + 64).toInt())
        validPng.copyInto(huge, 0)
        val sizeErr = runCatching {
            MediaIdentityRepository.saveCompanyLogoBytes(context, ownerA, "comp-a", huge)
        }.exceptionOrNull()
        assertTrue(sizeErr is LedgerConstraintException)
        assertEquals("413_MEDIA_TOO_LARGE", (sizeErr as LedgerConstraintException).code)

        // 7. Owner A saves valid WEBP logo and retrieves it cleanly
        val logoMeta = MediaIdentityRepository.saveCompanyLogoBytes(context, ownerA, "comp-a", validWebp)
        assertEquals("image/webp", logoMeta.mimeType)
        assertEquals(logoMeta.sha256Hex, MediaIdentityRepository.getCompanyLogo(context, "comp-a")?.sha256Hex)

        // Cleanup
        MediaIdentityRepository.removeUserAvatar(context, viewerA, viewerA.id)
        MediaIdentityRepository.removeCompanyLogo(context, ownerA, "comp-a")
        assertNull(MediaIdentityRepository.getUserAvatar(context, viewerA.id))
        assertNull(MediaIdentityRepository.getCompanyLogo(context, "comp-a"))
    }

    @Test
    fun contactPickerParser_normalizesArabicIndicDigits_andSanitizesName() {
        assertEquals("+967771234567", ContactPickerParser.normalizePhoneNumber("+967 771-234-567"))
        assertEquals("+966501234567", ContactPickerParser.normalizePhoneNumber("+٩٦٦ ٥٠١-٢٣٤-٥٦٧"))
        assertEquals("0551234567", ContactPickerParser.normalizePhoneNumber("٠٥٥ ١٢٣ ٤٥٦٧"))
        assertEquals("شركة الأمل للتجارة", ContactPickerParser.sanitizeDisplayName("  شركة الأمل\n\tللتجارة  "))
    }
}
