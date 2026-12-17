package com.example.data.repository

import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine

/**
 * Centralized Deny-by-Default authorization, live DB membership, tenant isolation,
 * Maker-Checker verification, and PostingMap account validation guard.
 *
 * Security invariants enforced on every call:
 * 1. Never accepts blank companyId or blank actorUserId (eliminates implicit owner fallbacks).
 * 2. Always queries live `local_users` scoped by `companyId` (cross-company actors fail closed).
 * 3. Rejects suspended/inactive users (`!isActive`) even if caller cached an older user object.
 * 4. Evaluates RBAC permissions strictly against the live persisted DB role.
 * 5. Validates PostingMap and explicit ledger accounts belong to `companyId`, are active,
 *    not archived, and postable (zero hardcoded account-code or account-type fallbacks).
 */
object ActorAuthorizationGuard {

    suspend fun requireActiveMember(
        db: MizanDatabase,
        companyId: String,
        actorUserId: String
    ): LocalUserEntity {
        val cleanCompanyId = companyId.trim()
        if (cleanCompanyId.isEmpty()) {
            throw LedgerConstraintException("403_TENANT", "Active companyId is required.")
        }
        val cleanActorId = actorUserId.trim()
        if (cleanActorId.isEmpty()) {
            throw LedgerConstraintException("401_ACTOR_REQUIRED", "Explicit verified actorUserId is required.")
        }
        db.ledgerDao().getCompanyById(cleanCompanyId)
            ?: throw LedgerConstraintException("23503", "Company '$cleanCompanyId' not found.")

        val liveUser = db.enterpriseDao().getLocalUserById(cleanCompanyId, cleanActorId)
            ?: throw LedgerConstraintException(
                "403_MEMBERSHIP",
                "Access denied: user '$cleanActorId' is not a member of company '$cleanCompanyId'."
            )
        if (!liveUser.isActive) {
            throw LedgerConstraintException(
                "403_USER_INACTIVE",
                "Access denied: user '${liveUser.displayNameEn}' is inactive/suspended in company '$cleanCompanyId'."
            )
        }
        return liveUser
    }

    suspend fun requireAuthorizedActor(
        db: MizanDatabase,
        companyId: String,
        actorUserId: String,
        permission: MizanPermission
    ): LocalUserEntity {
        val liveUser = requireActiveMember(db, companyId, actorUserId)
        RbacEngine.requirePermission(liveUser, permission)
        return liveUser
    }

    suspend fun requireAnyPermission(
        db: MizanDatabase,
        companyId: String,
        actorUserId: String,
        permissions: Set<MizanPermission>
    ): LocalUserEntity {
        require(permissions.isNotEmpty()) { "At least one permission must be specified." }
        val liveUser = requireActiveMember(db, companyId, actorUserId)
        val role = MizanRole.fromDb(liveUser.role)
        val allowed = permissions.any { RbacEngine.hasPermission(role, it) }
        if (!allowed) {
            val expected = permissions.joinToString(" | ") { it.key }
            throw LedgerConstraintException(
                "403_RBAC",
                "Access denied (${role.labelEn} / ${role.labelAr}) — requires one of [$expected]."
            )
        }
        return liveUser
    }

    /**
     * Re-loads the approver strictly from live DB in [companyId] so client-supplied
     * `LocalUserEntity` fields (role, isActive, companyId) can never be forged.
     */
    suspend fun requireVerifiedMakerChecker(
        db: MizanDatabase,
        companyId: String,
        makerUserId: String,
        claimedCheckerUserId: String,
        makerCheckerEnabled: Boolean
    ): LocalUserEntity {
        val liveChecker = requireActiveMember(db, companyId, claimedCheckerUserId)
        RbacEngine.enforceMakerChecker(
            makerUserId = makerUserId,
            checkerUser = liveChecker,
            makerCheckerEnabled = makerCheckerEnabled
        )
        return liveChecker
    }

    /**
     * Verifies an explicit account ID exists in [companyId], is active, not archived,
     * postable, and (when specified) matches [expectedCurrencyCode].
     */
    suspend fun verifyPostableAccount(
        db: MizanDatabase,
        companyId: String,
        accountId: String,
        label: String = "account",
        expectedCurrencyCode: String? = null
    ): LedgerAccountEntity {
        val cleanAccId = accountId.trim()
        if (cleanAccId.isEmpty()) {
            throw LedgerConstraintException("23503", "Missing required ledger account ($label).")
        }
        val account = db.ledgerDao().getAccountById(companyId, cleanAccId)
            ?: throw LedgerConstraintException(
                "23503",
                "Ledger account '$cleanAccId' ($label) was not found in company '$companyId'."
            )
        if (!account.isActive || account.isArchived) {
            throw LedgerConstraintException(
                "42501",
                "Ledger account '${account.code}' ($label) is inactive or archived."
            )
        }
        if (!account.isPostable) {
            throw LedgerConstraintException(
                "23514",
                "Ledger account '${account.code}' ($label) is a non-postable group account."
            )
        }
        if (!expectedCurrencyCode.isNullOrBlank() && account.currencyCode != expectedCurrencyCode) {
            throw LedgerConstraintException(
                "23514",
                "Ledger account '${account.code}' ($label) currency '${account.currencyCode}' does not match '$expectedCurrencyCode'."
            )
        }
        return account
    }

    /**
     * Resolves an active PostingMap key for [companyId] and verifies the mapped account
     * exists in the same company, is active, not archived, and postable.
     * Never falls back to hardcoded account codes or account-type scans.
     */
    suspend fun resolveVerifiedPostingMapAccountId(
        db: MizanDatabase,
        companyId: String,
        mapKey: String,
        expectedCurrencyCode: String? = null
    ): String {
        val mapping = db.enterpriseDao().getActivePostingMap(companyId, mapKey)
            ?: throw LedgerConstraintException(
                "POSTING_MAP_MISSING",
                "Required active PostingMap '$mapKey' is not configured for company '$companyId'."
            )
        val verified = verifyPostableAccount(
            db = db,
            companyId = companyId,
            accountId = mapping.accountId,
            label = "PostingMap:$mapKey",
            expectedCurrencyCode = expectedCurrencyCode
        )
        return verified.id
    }
}
