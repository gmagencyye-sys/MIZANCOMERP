package com.example.domain.monetization

import java.security.KeyFactory
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.time.LocalDate
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class ActivationTokenPayload(
    val planTier: String,       // pro_monthly | pro_yearly | fleet
    val targetId: String,       // Matches deviceAccountId or Workspace/UID
    val expiryDateIso: String,  // YYYY-MM-DD
    val issuedAtIso: String = "",
    val nonce: String = ""
)

sealed class LicenseVerificationResult {
    data class Valid(
        val payload: ActivationTokenPayload,
        val rawCode: String
    ) : LicenseVerificationResult()

    data class Invalid(
        val reasonCode: String,
        val messageAr: String,
        val messageEn: String
    ) : LicenseVerificationResult()
}

/**
 * Cryptographic offline activation code verifier using ECDSA P-256 (SHA256withECDSA).
 * Code format: MZN3.<Base64UrlPayload>.<Base64UrlDerSignature>
 * Contains ONLY Public Key verification logic — private signing stays strictly off-device.
 */
object EcdsaLicenseVerifier {

    private const val PREFIX = "MZN3"
    private val VALID_PAID_TIERS = setOf("pro_monthly", "pro_yearly", "fleet")
    private val json = Json { ignoreUnknownKeys = true }

    fun loadDefaultPublicKey(): PublicKey {
        val spkiBytes = Base64.getDecoder().decode(MonetizationConfig.EMBEDDED_ECDSA_PUBLIC_KEY_SPKI_B64)
        val spec = X509EncodedKeySpec(spkiBytes)
        return KeyFactory.getInstance("EC").generatePublic(spec)
    }

    /**
     * Verifies a signed activation code offline against [expectedTargetIds] (e.g., current deviceAccountId
     * and optional cloud workspaceId / Firebase UID) and [todayDate].
     */
    fun verifyActivationCode(
        rawCode: String,
        expectedTargetIds: Set<String>,
        todayDate: LocalDate = LocalDate.now(),
        publicKeyOverride: PublicKey? = null
    ): LicenseVerificationResult {
        val trimmed = rawCode.trim()
        val parts = trimmed.split('.')
        if (parts.size != 3 || parts[0] != PREFIX) {
            return LicenseVerificationResult.Invalid(
                reasonCode = "MALFORMED_FORMAT",
                messageAr = "صيغة كود التفعيل غير صحيحة (يجب أن يبدأ بـ MZN3.)",
                messageEn = "Malformed activation code format (must start with MZN3.)"
            )
        }

        val payloadBytes = runCatching { Base64.getUrlDecoder().decode(parts[1]) }.getOrNull()
            ?: return LicenseVerificationResult.Invalid(
                reasonCode = "INVALID_PAYLOAD_B64",
                messageAr = "تعذّر قراءة بيانات كود التفعيل",
                messageEn = "Failed to decode activation payload"
            )

        val signatureBytes = runCatching { Base64.getUrlDecoder().decode(parts[2]) }.getOrNull()
            ?: return LicenseVerificationResult.Invalid(
                reasonCode = "INVALID_SIG_B64",
                messageAr = "تعذّر قراءة التوقيع الرقمي للكود",
                messageEn = "Failed to decode activation signature"
            )

        val pubKey = runCatching { publicKeyOverride ?: loadDefaultPublicKey() }.getOrNull()
            ?: return LicenseVerificationResult.Invalid(
                reasonCode = "PUBLIC_KEY_ERROR",
                messageAr = "تعذّر تحميل مفتاح التحقق الرقمي",
                messageEn = "Failed to load verification public key"
            )

        val sigValid = runCatching {
            val sig = Signature.getInstance("SHA256withECDSA")
            sig.initVerify(pubKey)
            sig.update(payloadBytes)
            sig.verify(signatureBytes)
        }.getOrDefault(false)

        if (!sigValid) {
            return LicenseVerificationResult.Invalid(
                reasonCode = "INVALID_SIGNATURE",
                messageAr = "كود التفعيل غير صالح أو تم التلاعب به (التوقيع الرقمي مرفوض)",
                messageEn = "Invalid or tampered activation code signature"
            )
        }

        val payload = runCatching {
            json.decodeFromString<ActivationTokenPayload>(payloadBytes.toString(Charsets.UTF_8))
        }.getOrNull() ?: return LicenseVerificationResult.Invalid(
            reasonCode = "INVALID_PAYLOAD_JSON",
            messageAr = "محتوى كود التفعيل تالف",
            messageEn = "Corrupted activation payload"
        )

        if (payload.planTier !in VALID_PAID_TIERS) {
            return LicenseVerificationResult.Invalid(
                reasonCode = "UNKNOWN_TIER",
                messageAr = "فئة الباقة غير معروفة في كود التفعيل",
                messageEn = "Unknown subscription tier in activation code"
            )
        }

        val normalizedExpected = expectedTargetIds.map { it.trim().uppercase() }.filter { it.isNotBlank() }.toSet()
        if (payload.targetId.trim().uppercase() !in normalizedExpected) {
            return LicenseVerificationResult.Invalid(
                reasonCode = "TARGET_MISMATCH",
                messageAr = "هذا الكود مخصّص لمعرّف جهاز/حساب آخر ولا يطابق جهازك الحالي",
                messageEn = "Activation code is bound to a different Device/Account ID"
            )
        }

        val expiry = runCatching { LocalDate.parse(payload.expiryDateIso) }.getOrNull()
            ?: return LicenseVerificationResult.Invalid(
                reasonCode = "INVALID_EXPIRY",
                messageAr = "تاريخ انتهاء الصلاحية غير صالح",
                messageEn = "Invalid expiry date format"
            )

        if (expiry.isBefore(todayDate)) {
            return LicenseVerificationResult.Invalid(
                reasonCode = "EXPIRED",
                messageAr = "انتهت صلاحية هذا الاشتراك بتاريخ ${payload.expiryDateIso}، يرجى التجديد",
                messageEn = "This subscription expired on ${payload.expiryDateIso}"
            )
        }

        return LicenseVerificationResult.Valid(payload = payload, rawCode = trimmed)
    }

    /**
     * Checks whether a stored expiry ISO string is still active today.
     */
    fun isNotExpired(expiryDateIso: String, todayDate: LocalDate = LocalDate.now()): Boolean {
        if (expiryDateIso.isBlank()) return false
        val expiry = runCatching { LocalDate.parse(expiryDateIso) }.getOrNull() ?: return false
        return !expiry.isBefore(todayDate)
    }
}
