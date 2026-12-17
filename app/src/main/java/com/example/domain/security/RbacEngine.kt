package com.example.domain.security

import com.example.data.local.entity.LocalUserEntity
import com.example.domain.money.LedgerConstraintException
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

enum class MizanRole(
    val dbValue: String,
    val labelAr: String,
    val labelEn: String
) {
    OWNER("owner", "مالك", "Owner"),
    ADMIN("admin", "مدير النظام", "Admin"),
    ACCOUNTANT("accountant", "محاسب", "Accountant"),
    OPERATOR("operator", "كاشير / تشغيلي", "Operator / Cashier"),
    VIEWER("viewer", "مراجع / قراءة فقط", "Viewer / Auditor");

    companion object {
        fun fromDb(value: String): MizanRole =
            entries.firstOrNull { it.dbValue == value } ?: VIEWER
    }
}

enum class MizanPermission(val key: String) {
    LEDGER_POST("ledger.post"),
    LEDGER_REVERSE("ledger.reverse"),
    LEDGER_DRAFT("ledger.draft"),
    LEDGER_CLOSE_PERIOD("ledger.close_period"),
    LEDGER_REOPEN_PERIOD("ledger.reopen_period"),
    LEDGER_FX_REVALUE("ledger.fx_revalue"),
    POS_OPERATE("pos.operate"),
    POS_CLOSE_SESSION("pos.close_session"),
    COMMERCIAL_INVOICE("commercial.invoice"),
    COMMERCIAL_ORDER("commercial.order"),
    COMMERCIAL_CREDIT_NOTE("commercial.credit_note"),
    INVENTORY_MANAGE("inventory.manage"),
    INVENTORY_VIEW_COST("inventory.view_cost"),
    TREASURY_VOUCHER("treasury.voucher"),
    ASSETS_MANAGE("assets.manage"),
    ASSETS_DISPOSE("assets.dispose"),
    HR_MANAGE("hr.manage"),
    PAYROLL_RUN("payroll.run"),
    EXPENSE_SUBMIT("expense.submit"),
    APPROVAL_DECIDE("approval.decide"),
    SECURITY_MANAGE_USERS("security.manage_users"),
    BACKUP_EXPORT("backup.export"),
    REPORTS_VIEW("reports.view"),
    SETTINGS_MANAGE("settings.manage"),
    AI_FINANCIAL_ADVISOR("ai.financial_advisor"),
    PROFILE_AVATAR_MANAGE("profile.avatar.manage"),
    ENTITY_LOGO_MANAGE("entity.logo.manage")
}

/**
 * Deny-by-Default RBAC evaluator, Maker-Checker guard, and PBKDF2 PIN hashing helper.
 */
object RbacEngine {

    private const val PBKDF2_ITERATIONS = 32_000
    private const val KEY_LENGTH_BITS = 256
    private val secureRandom = SecureRandom()

    private val roleMatrix: Map<MizanRole, Set<MizanPermission>> = mapOf(
        MizanRole.OWNER to MizanPermission.entries.toSet(),
        MizanRole.ADMIN to MizanPermission.entries.toSet(),
        MizanRole.ACCOUNTANT to setOf(
            MizanPermission.LEDGER_POST,
            MizanPermission.LEDGER_REVERSE,
            MizanPermission.LEDGER_DRAFT,
            MizanPermission.LEDGER_CLOSE_PERIOD,
            MizanPermission.LEDGER_FX_REVALUE,
            MizanPermission.COMMERCIAL_INVOICE,
            MizanPermission.COMMERCIAL_ORDER,
            MizanPermission.COMMERCIAL_CREDIT_NOTE,
            MizanPermission.INVENTORY_MANAGE,
            MizanPermission.INVENTORY_VIEW_COST,
            MizanPermission.TREASURY_VOUCHER,
            MizanPermission.ASSETS_MANAGE,
            MizanPermission.ASSETS_DISPOSE,
            MizanPermission.PAYROLL_RUN,
            MizanPermission.EXPENSE_SUBMIT,
            MizanPermission.APPROVAL_DECIDE,
            MizanPermission.BACKUP_EXPORT,
            MizanPermission.REPORTS_VIEW,
            MizanPermission.AI_FINANCIAL_ADVISOR,
            MizanPermission.PROFILE_AVATAR_MANAGE
        ),
        MizanRole.OPERATOR to setOf(
            MizanPermission.POS_OPERATE,
            MizanPermission.POS_CLOSE_SESSION,
            MizanPermission.COMMERCIAL_INVOICE,
            MizanPermission.COMMERCIAL_ORDER,
            MizanPermission.EXPENSE_SUBMIT,
            MizanPermission.REPORTS_VIEW,
            MizanPermission.PROFILE_AVATAR_MANAGE
        ),
        MizanRole.VIEWER to setOf(
            MizanPermission.REPORTS_VIEW,
            MizanPermission.PROFILE_AVATAR_MANAGE
        )
    )

    fun hasPermission(role: MizanRole, permission: MizanPermission): Boolean {
        return roleMatrix[role]?.contains(permission) == true
    }

    fun hasPermission(user: LocalUserEntity?, permission: MizanPermission): Boolean {
        if (user == null || !user.isActive) return false
        return hasPermission(MizanRole.fromDb(user.role), permission)
    }

    fun canViewCostAndMargin(user: LocalUserEntity?): Boolean {
        return hasPermission(user, MizanPermission.INVENTORY_VIEW_COST)
    }

    fun canUseAiFinancialAdvisor(user: LocalUserEntity?): Boolean {
        return hasPermission(user, MizanPermission.AI_FINANCIAL_ADVISOR) &&
            hasPermission(user, MizanPermission.INVENTORY_VIEW_COST)
    }

    fun requirePermission(user: LocalUserEntity?, permission: MizanPermission) {
        if (user == null || !user.isActive) {
            throw LedgerConstraintException("403_RBAC", "Active user session required for '${permission.key}'.")
        }
        val role = MizanRole.fromDb(user.role)
        if (!hasPermission(role, permission)) {
            throw LedgerConstraintException(
                "403_RBAC",
                "Access denied (${role.labelEn} / ${role.labelAr}) — missing permission '${permission.key}'."
            )
        }
    }

    fun enforceMakerChecker(
        makerUserId: String,
        checkerUser: LocalUserEntity?,
        makerCheckerEnabled: Boolean
    ) {
        requirePermission(checkerUser, MizanPermission.APPROVAL_DECIDE)
        if (makerCheckerEnabled && checkerUser!!.id == makerUserId) {
            throw LedgerConstraintException(
                "403_MAKER_CHECKER",
                "Maker-Checker violation: creator cannot approve their own request. Switch to another authorized approver."
            )
        }
    }

    fun generateSaltHex(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun hashPin(pin: String, saltHex: String): String {
        val salt = hexToBytes(saltHex)
        val spec = PBEKeySpec(pin.toCharArray(), salt, PBKDF2_ITERATIONS, KEY_LENGTH_BITS)
        val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        val derived = factory.generateSecret(spec).encoded
        spec.clearPassword()
        return derived.joinToString("") { "%02x".format(it) }
    }

    fun verifyPin(pin: String, saltHex: String, expectedHashHex: String): Boolean {
        val computed = hexToBytes(hashPin(pin, saltHex))
        val expected = hexToBytes(expectedHashHex)
        return MessageDigest.isEqual(computed, expected)
    }

    fun generateRecoveryKey(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        val hex = bytes.joinToString("") { "%02X".format(it) }
        return hex.chunked(4).joinToString("-")
    }

    private fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
            val idx = i * 2
            out[i] = clean.substring(idx, idx + 2).toInt(16).toByte()
        }
        return out
    }
}
