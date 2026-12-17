package com.example.domain.inventory

import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine

/**
 * Raw user input for creating or updating a warehouse.
 */
data class WarehouseDraft(
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val location: String = "",
    val branchId: String? = null,
    val allowNegativeStock: Boolean = false
)

/**
 * Validated and normalized warehouse payload ready for Room persistence.
 */
data class NormalizedWarehouseInput(
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val location: String,
    val branchId: String?,
    val allowNegativeStock: Boolean
)

/**
 * Aggregated inventory & accounting usage counts for a warehouse, used to enforce
 * archival, update-policy, and safe-deletion invariants across all 7 referencing tables.
 */
data class WarehouseUsageSummary(
    val nonZeroStockRows: Int = 0,
    val negativeStockRows: Int = 0,
    val stockMovementsCount: Int = 0,
    val fifoLayersCount: Int = 0,
    val invoiceLinesCount: Int = 0,
    val stockCountSessionsCount: Int = 0,
    val tradeOrderLinesCount: Int = 0,
    val recurringTemplatesCount: Int = 0,
    val openStockCountSessionsCount: Int = 0,
    val openDraftInvoicesCount: Int = 0,
    val openTradeOrdersCount: Int = 0,
    val activeRecurringTemplatesCount: Int = 0
) {
    val hasStock: Boolean
        get() = nonZeroStockRows > 0

    val hasNegativeStock: Boolean
        get() = negativeStockRows > 0

    val hasHistoricalReferences: Boolean
        get() = stockMovementsCount > 0 ||
            fifoLayersCount > 0 ||
            invoiceLinesCount > 0 ||
            stockCountSessionsCount > 0 ||
            tradeOrderLinesCount > 0 ||
            recurringTemplatesCount > 0

    val hasPendingOperationsForArchival: Boolean
        get() = openStockCountSessionsCount > 0 ||
            openDraftInvoicesCount > 0 ||
            openTradeOrdersCount > 0 ||
            activeRecurringTemplatesCount > 0
}

/**
 * Pure, deterministic domain rules for Warehouse CRUD, RBAC enforcement,
 * multi-tenant isolation, and accounting/inventory integrity guards.
 */
object WarehouseManagementRules {

    const val MAX_CODE_LENGTH = 32
    const val MAX_NAME_LENGTH = 120
    const val MAX_LOCATION_LENGTH = 160

    fun requireManagePermission(actor: LocalUserEntity?) {
        RbacEngine.requirePermission(actor, MizanPermission.INVENTORY_MANAGE)
    }

    fun ensureCompanyExists(companyId: String, exists: Boolean) {
        if (companyId.isBlank()) {
            throw LedgerConstraintException("403_TENANT_SCOPE", "Company scope is required.")
        }
        if (!exists) {
            throw LedgerConstraintException("23503", "Company '$companyId' not found.")
        }
    }

    /**
     * Authorizes a warehouse mutation against BOTH the caller's session claims and
     * the live persisted user record inside the target company transaction.
     * Prevents cross-tenant tampering, forged roles, and stale/deactivated actor objects.
     */
    fun requireAuthorizedMember(
        targetCompanyId: String,
        claimedActor: LocalUserEntity?,
        persistedMember: LocalUserEntity?
    ): LocalUserEntity {
        if (targetCompanyId.isBlank()) {
            throw LedgerConstraintException("403_TENANT_SCOPE", "Company scope is required.")
        }
        if (claimedActor == null || !claimedActor.isActive) {
            throw LedgerConstraintException(
                "403_RBAC",
                "Active user session required for '${MizanPermission.INVENTORY_MANAGE.key}'."
            )
        }
        if (claimedActor.companyId != targetCompanyId) {
            throw LedgerConstraintException(
                "403_CROSS_TENANT",
                "Cross-tenant access denied: user '${claimedActor.id}' does not belong to company '$targetCompanyId'."
            )
        }
        if (persistedMember == null || persistedMember.companyId != targetCompanyId || !persistedMember.isActive) {
            throw LedgerConstraintException(
                "403_RBAC",
                "Active membership in company '$targetCompanyId' could not be verified for user '${claimedActor.id}'."
            )
        }
        RbacEngine.requirePermission(persistedMember, MizanPermission.INVENTORY_MANAGE)
        return persistedMember
    }

    fun normalizeCode(rawCode: String): String {
        return rawCode.trim().uppercase()
    }

    fun suggestNextCode(existingCodes: Collection<String>): String {
        val taken = existingCodes.mapTo(HashSet()) { normalizeCode(it) }
        var index = 1
        while (true) {
            val candidate = "WH-${index.toString().padStart(2, '0')}"
            if (candidate !in taken) return candidate
            index++
        }
    }

    fun normalizeAndValidate(draft: WarehouseDraft): NormalizedWarehouseInput {
        val code = normalizeCode(draft.code)
        if (code.isEmpty()) {
            throw LedgerConstraintException("23514", "Warehouse code is required.")
        }
        if (code.length > MAX_CODE_LENGTH) {
            throw LedgerConstraintException(
                "23514",
                "Warehouse code must not exceed $MAX_CODE_LENGTH characters."
            )
        }
        if (code.any { it.isWhitespace() || it.isISOControl() }) {
            throw LedgerConstraintException(
                "23514",
                "Warehouse code must not contain whitespace or control characters."
            )
        }

        val cleanAr = draft.nameAr.trim()
        val cleanEn = draft.nameEn.trim()
        if (cleanAr.isEmpty() && cleanEn.isEmpty()) {
            throw LedgerConstraintException(
                "23514",
                "Warehouse name (Arabic or English) is required."
            )
        }

        val finalAr = cleanAr.ifEmpty { cleanEn }
        val finalEn = cleanEn.ifEmpty { cleanAr }
        if (finalAr.length > MAX_NAME_LENGTH || finalEn.length > MAX_NAME_LENGTH) {
            throw LedgerConstraintException(
                "23514",
                "Warehouse name must not exceed $MAX_NAME_LENGTH characters."
            )
        }

        val cleanLocation = draft.location.trim()
        if (cleanLocation.length > MAX_LOCATION_LENGTH) {
            throw LedgerConstraintException(
                "23514",
                "Warehouse location must not exceed $MAX_LOCATION_LENGTH characters."
            )
        }

        val cleanBranchId = draft.branchId?.trim()?.ifBlank { null }

        return NormalizedWarehouseInput(
            code = code,
            nameAr = finalAr,
            nameEn = finalEn,
            location = cleanLocation,
            branchId = cleanBranchId,
            allowNegativeStock = draft.allowNegativeStock
        )
    }

    fun ensureCodeUnique(
        normalizedCode: String,
        existingWarehouseWithCode: WarehouseEntity?,
        editingWarehouseId: String? = null
    ) {
        if (existingWarehouseWithCode != null && existingWarehouseWithCode.id != editingWarehouseId) {
            throw LedgerConstraintException(
                "409_DUPLICATE_CODE",
                "Warehouse code '$normalizedCode' already exists in this company."
            )
        }
    }

    fun ensureBranchBelongsToCompany(
        branchId: String?,
        resolvedBranch: BranchEntity?,
        companyId: String
    ) {
        if (branchId == null) return
        if (resolvedBranch == null || resolvedBranch.companyId != companyId) {
            throw LedgerConstraintException(
                "23503",
                "Selected branch '$branchId' does not belong to this company."
            )
        }
        if (!resolvedBranch.isActive) {
            throw LedgerConstraintException(
                "42501",
                "Cannot assign warehouse to inactive branch '${resolvedBranch.code}'."
            )
        }
    }

    fun ensureCanUpdateWarehouse(
        existing: WarehouseEntity,
        normalized: NormalizedWarehouseInput,
        usage: WarehouseUsageSummary
    ) {
        if (!existing.isActive) {
            throw LedgerConstraintException(
                "WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN",
                "Cannot edit archived warehouse '${existing.code}'. Reactivate it before modifying its details."
            )
        }
        if (existing.allowNegativeStock && !normalized.allowNegativeStock && usage.hasNegativeStock) {
            throw LedgerConstraintException(
                "WAREHOUSE_HAS_NEGATIVE_STOCK",
                "Cannot disable negative stock for '${existing.code}': it currently holds ${usage.negativeStockRows} negative stock balance(s). Adjust stock to >= 0 first."
            )
        }
    }

    fun ensureCanChangeActiveState(
        warehouse: WarehouseEntity,
        targetActive: Boolean,
        activeWarehousesCount: Int,
        usage: WarehouseUsageSummary
    ) {
        if (!targetActive && warehouse.isActive) {
            if (usage.hasStock) {
                throw LedgerConstraintException(
                    "WAREHOUSE_HAS_STOCK",
                    "Cannot archive warehouse '${warehouse.code}': it still holds non-zero stock (${usage.nonZeroStockRows} item(s)). Transfer or adjust stock to zero first."
                )
            }
            if (usage.hasPendingOperationsForArchival) {
                throw LedgerConstraintException(
                    "WAREHOUSE_HAS_PENDING_OPERATIONS",
                    "Cannot archive warehouse '${warehouse.code}': it has open operational documents (counts=${usage.openStockCountSessionsCount}, draftInvoices=${usage.openDraftInvoicesCount}, openOrders=${usage.openTradeOrdersCount}, activeRecurring=${usage.activeRecurringTemplatesCount})."
                )
            }
            if (activeWarehousesCount <= 1) {
                throw LedgerConstraintException(
                    "LAST_ACTIVE_WAREHOUSE",
                    "Cannot archive warehouse '${warehouse.code}': at least one active warehouse must remain."
                )
            }
        }
    }

    fun ensureCanDeleteUnused(
        warehouse: WarehouseEntity,
        activeWarehousesCount: Int,
        usage: WarehouseUsageSummary
    ) {
        if (usage.hasStock) {
            throw LedgerConstraintException(
                "WAREHOUSE_HAS_STOCK",
                "Cannot delete warehouse '${warehouse.code}': it still holds non-zero stock (${usage.nonZeroStockRows} item(s))."
            )
        }
        if (usage.hasHistoricalReferences) {
            throw LedgerConstraintException(
                "WAREHOUSE_IN_USE",
                "Cannot delete warehouse '${warehouse.code}': referenced by historical records (movements=${usage.stockMovementsCount}, layers=${usage.fifoLayersCount}, invoices=${usage.invoiceLinesCount}, counts=${usage.stockCountSessionsCount}, orders=${usage.tradeOrderLinesCount}, recurring=${usage.recurringTemplatesCount}). Archive it instead."
            )
        }
        if (warehouse.isActive && activeWarehousesCount <= 1) {
            throw LedgerConstraintException(
                "LAST_ACTIVE_WAREHOUSE",
                "Cannot delete the last active warehouse '${warehouse.code}'."
            )
        }
    }

    fun ensureWarehouseActiveForPosting(
        warehouse: WarehouseEntity,
        operationLabel: String
    ) {
        if (!warehouse.isActive) {
            throw LedgerConstraintException(
                "WAREHOUSE_INACTIVE",
                "Warehouse '${warehouse.code}' is archived/inactive and cannot be used for $operationLabel."
            )
        }
    }
}
