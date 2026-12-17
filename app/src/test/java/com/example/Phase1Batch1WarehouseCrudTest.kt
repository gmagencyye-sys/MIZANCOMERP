package com.example

import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.domain.inventory.WarehouseDraft
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.inventory.WarehouseUsageSummary
import com.example.domain.money.LedgerConstraintException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * Phase 1 — Batch 1 (Warehouses CRUD) JVM Unit Tests.
 *
 * Scope honesty:
 * - Covers pure domain rules, RBAC enforcement, uniqueness checks, branch tenant isolation,
 *   archival/safe-delete invariants, active-warehouse posting guards, and Room v8 schema integrity.
 * - Room/SQLite execution & SQLite Trigger integration tests are explicitly deferred to Phase 1 Batch 6 (Robolectric).
 */
class Phase1Batch1WarehouseCrudTest {

    private fun user(role: String, active: Boolean = true) = LocalUserEntity(
        id = "usr-$role",
        companyId = "co-1",
        username = role,
        displayNameAr = "مستخدم $role",
        displayNameEn = "User $role",
        role = role,
        pinSaltHex = "",
        pinHashHex = "",
        isActive = active,
        createdAt = "2026-01-01T00:00:00Z"
    )

    private fun warehouse(
        id: String = "wh-1",
        companyId: String = "co-1",
        code: String = "WH-MAIN",
        isActive: Boolean = true,
        allowNegativeStock: Boolean = false,
        branchId: String? = null
    ) = WarehouseEntity(
        id = id,
        companyId = companyId,
        code = code,
        nameAr = "المستودع الرئيسي",
        nameEn = "Main Warehouse",
        location = "الرياض",
        allowNegativeStock = allowNegativeStock,
        isActive = isActive,
        branchId = branchId
    )

    private fun branch(
        id: String = "br-1",
        companyId: String = "co-1",
        code: String = "BR-01",
        isActive: Boolean = true
    ) = BranchEntity(
        id = id,
        companyId = companyId,
        code = code,
        nameAr = "الفرع الرئيسي",
        nameEn = "Main Branch",
        city = "Riyadh",
        phone = "",
        managerName = "",
        isMain = true,
        isActive = isActive,
        createdAt = "2026-01-01T00:00:00Z"
    )

    private fun assertConstraint(expectedCode: String, block: () -> Unit) {
        try {
            block()
            fail("Expected LedgerConstraintException($expectedCode) but succeeded.")
        } catch (ex: LedgerConstraintException) {
            assertEquals(expectedCode, ex.code)
        }
    }

    @Test
    fun normalizeAndValidate_trimsUppercasesCodeAndAppliesNameFallbacks() {
        val arabicOnly = WarehouseManagementRules.normalizeAndValidate(
            WarehouseDraft(
                code = "  wh-east-02  ",
                nameAr = "  مستودع الشرق  ",
                nameEn = "   ",
                location = "  الدمام  ",
                branchId = "   ",
                allowNegativeStock = false
            )
        )
        assertEquals("WH-EAST-02", arabicOnly.code)
        assertEquals("مستودع الشرق", arabicOnly.nameAr)
        assertEquals("مستودع الشرق", arabicOnly.nameEn)
        assertEquals("الدمام", arabicOnly.location)
        assertNull(arabicOnly.branchId)
        assertFalse(arabicOnly.allowNegativeStock)

        val englishOnly = WarehouseManagementRules.normalizeAndValidate(
            WarehouseDraft(
                code = "wh-03",
                nameAr = "",
                nameEn = "North Hub",
                location = "",
                branchId = "br-1",
                allowNegativeStock = true
            )
        )
        assertEquals("WH-03", englishOnly.code)
        assertEquals("North Hub", englishOnly.nameAr)
        assertEquals("North Hub", englishOnly.nameEn)
        assertEquals("br-1", englishOnly.branchId)
        assertTrue(englishOnly.allowNegativeStock)
    }

    @Test
    fun normalizeAndValidate_rejectsInvalidCodesNamesAndLengths() {
        assertConstraint("23514") {
            WarehouseManagementRules.normalizeAndValidate(WarehouseDraft("   ", "مستودع", "Wh"))
        }
        assertConstraint("23514") {
            WarehouseManagementRules.normalizeAndValidate(WarehouseDraft("WH 02", "مستودع", "Wh"))
        }
        assertConstraint("23514") {
            WarehouseManagementRules.normalizeAndValidate(WarehouseDraft("A".repeat(33), "مستودع", "Wh"))
        }
        assertConstraint("23514") {
            WarehouseManagementRules.normalizeAndValidate(WarehouseDraft("WH-02", "   ", ""))
        }
        assertConstraint("23514") {
            WarehouseManagementRules.normalizeAndValidate(
                WarehouseDraft("WH-02", "مستودع", "Wh", location = "X".repeat(161))
            )
        }
    }

    @Test
    fun rbac_allowsOwnerAdminAccountantAndDeniesOperatorViewerInactiveAndNull() {
        WarehouseManagementRules.requireManagePermission(user("owner"))
        WarehouseManagementRules.requireManagePermission(user("admin"))
        WarehouseManagementRules.requireManagePermission(user("accountant"))

        assertConstraint("403_RBAC") { WarehouseManagementRules.requireManagePermission(user("operator")) }
        assertConstraint("403_RBAC") { WarehouseManagementRules.requireManagePermission(user("viewer")) }
        assertConstraint("403_RBAC") { WarehouseManagementRules.requireManagePermission(user("owner", active = false)) }
        assertConstraint("403_RBAC") { WarehouseManagementRules.requireManagePermission(null) }
    }

    @Test
    fun codeUniqueness_blocksDuplicatesOnCreateAndRenameButAllowsSelfEdit() {
        val existing = warehouse(id = "wh-1", code = "WH-MAIN")

        // Create with existing code -> 409
        assertConstraint("409_DUPLICATE_CODE") {
            WarehouseManagementRules.ensureCodeUnique("WH-MAIN", existing, editingWarehouseId = null)
        }
        // Rename another warehouse to existing code -> 409
        assertConstraint("409_DUPLICATE_CODE") {
            WarehouseManagementRules.ensureCodeUnique("WH-MAIN", existing, editingWarehouseId = "wh-2")
        }
        // Edit same warehouse keeping its own code -> allowed
        WarehouseManagementRules.ensureCodeUnique("WH-MAIN", existing, editingWarehouseId = "wh-1")
        // Fresh code -> allowed
        WarehouseManagementRules.ensureCodeUnique("WH-NEW", null, editingWarehouseId = null)
    }

    @Test
    fun branchValidation_enforcesSameCompanyTenantAndActiveBranch() {
        // Shared warehouse (null branch) -> allowed
        WarehouseManagementRules.ensureBranchBelongsToCompany(null, null, "co-1")

        // Active branch in same company -> allowed
        WarehouseManagementRules.ensureBranchBelongsToCompany("br-1", branch("br-1", "co-1", isActive = true), "co-1")

        // Missing branch -> 23503
        assertConstraint("23503") {
            WarehouseManagementRules.ensureBranchBelongsToCompany("br-missing", null, "co-1")
        }
        // Cross-company branch -> 23503
        assertConstraint("23503") {
            WarehouseManagementRules.ensureBranchBelongsToCompany("br-2", branch("br-2", "co-OTHER"), "co-1")
        }
        // Inactive branch -> 42501
        assertConstraint("42501") {
            WarehouseManagementRules.ensureBranchBelongsToCompany("br-3", branch("br-3", "co-1", isActive = false), "co-1")
        }
    }

    @Test
    fun archiveInvariants_blockNonZeroStockAndLastActiveWarehouse() {
        val wh = warehouse(id = "wh-1", isActive = true)

        // Has stock -> blocked even when 2 active warehouses exist
        assertConstraint("WAREHOUSE_HAS_STOCK") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(nonZeroStockRows = 1)
            )
        }

        // Sole active warehouse -> blocked even when stock is zero
        assertConstraint("LAST_ACTIVE_WAREHOUSE") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 1,
                usage = WarehouseUsageSummary(nonZeroStockRows = 0)
            )
        }

        // Zero stock + another active warehouse exists -> archiving allowed even with historical movements
        WarehouseManagementRules.ensureCanChangeActiveState(
            warehouse = wh,
            targetActive = false,
            activeWarehousesCount = 2,
            usage = WarehouseUsageSummary(nonZeroStockRows = 0, stockMovementsCount = 15, fifoLayersCount = 4)
        )

        // Reactivating archived warehouse -> always allowed
        val archived = warehouse(id = "wh-2", isActive = false)
        WarehouseManagementRules.ensureCanChangeActiveState(
            warehouse = archived,
            targetActive = true,
            activeWarehousesCount = 1,
            usage = WarehouseUsageSummary()
        )
    }

    @Test
    fun deleteInvariants_allowOnlyStrictlyUnusedNonLastWarehouses() {
        val wh = warehouse(id = "wh-2", isActive = true)

        assertConstraint("WAREHOUSE_HAS_STOCK") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(nonZeroStockRows = 1)
            )
        }
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(stockMovementsCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(fifoLayersCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(invoiceLinesCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(stockCountSessionsCount = 1)
            )
        }
        assertConstraint("LAST_ACTIVE_WAREHOUSE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 1,
                usage = WarehouseUsageSummary()
            )
        }

        // Completely unused + >=2 active -> allowed
        WarehouseManagementRules.ensureCanDeleteUnused(
            warehouse = wh,
            activeWarehousesCount = 2,
            usage = WarehouseUsageSummary()
        )
        // Completely unused + already archived (even if 1 active remains) -> allowed
        WarehouseManagementRules.ensureCanDeleteUnused(
            warehouse = warehouse(id = "wh-3", isActive = false),
            activeWarehousesCount = 1,
            usage = WarehouseUsageSummary()
        )
    }

    @Test
    fun activeWarehousePostingGuard_blocksArchivedWarehouses() {
        WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse(isActive = true), "invoice posting")

        assertConstraint("WAREHOUSE_INACTIVE") {
            WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse(isActive = false), "invoice posting")
        }
        assertConstraint("WAREHOUSE_INACTIVE") {
            WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse(isActive = false), "stock adjustment")
        }
        assertConstraint("WAREHOUSE_INACTIVE") {
            WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse(isActive = false), "stock transfer")
        }
    }

    @Test
    fun roomSchemaV8_remainsUnchangedForBatch1() {
        val candidates = listOf(
            File("schemas/com.example.data.local.MizanDatabase/8.json"),
            File("app/schemas/com.example.data.local.MizanDatabase/8.json")
        )
        val schemaFile = candidates.firstOrNull { it.exists() }
        assertTrue("Expected Room v8 schema file 8.json to exist", schemaFile != null)
        val text = schemaFile!!.readText()
        assertTrue(text.contains("\"version\": 8"))
        assertTrue(text.contains("\"identityHash\": \"a1d6dc6388c58bf16c170de1c4e3c6c3\""))
        assertTrue(text.contains("\"tableName\": \"warehouses\""))
    }

    @Test
    fun requireAuthorizedMember_enforcesTenantLiveMembershipAndRole() {
        val ownerCo1 = user("owner").copy(id = "u-1", companyId = "co-1")
        val demotedOperatorCo1 = ownerCo1.copy(role = "operator")
        val deactivatedOwnerCo1 = ownerCo1.copy(isActive = false)
        val ownerCo2 = ownerCo1.copy(id = "u-2", companyId = "co-2")

        // Valid live member
        val verified = WarehouseManagementRules.requireAuthorizedMember("co-1", ownerCo1, ownerCo1)
        assertEquals("u-1", verified.id)

        // Cross-tenant actor attempting mutation on co-1
        assertConstraint("403_CROSS_TENANT") {
            WarehouseManagementRules.requireAuthorizedMember("co-1", ownerCo2, ownerCo2)
        }
        // Forged/stale owner object whose persisted DB role was demoted to operator
        assertConstraint("403_RBAC") {
            WarehouseManagementRules.requireAuthorizedMember("co-1", ownerCo1, demotedOperatorCo1)
        }
        // Stale active actor deactivated in DB
        assertConstraint("403_RBAC") {
            WarehouseManagementRules.requireAuthorizedMember("co-1", ownerCo1, deactivatedOwnerCo1)
        }
        // User deleted from DB
        assertConstraint("403_RBAC") {
            WarehouseManagementRules.requireAuthorizedMember("co-1", ownerCo1, null)
        }
        // Blank company scope
        assertConstraint("403_TENANT_SCOPE") {
            WarehouseManagementRules.requireAuthorizedMember("  ", ownerCo1, ownerCo1)
        }
    }

    @Test
    fun deleteAndArchiveInvariants_coverAllSevenTablesAndPendingOperations() {
        val wh = warehouse(id = "wh-2", isActive = true)

        // New reference tables: trade_order_lines & recurring_invoice_templates
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(tradeOrderLinesCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_IN_USE") {
            WarehouseManagementRules.ensureCanDeleteUnused(
                warehouse = wh,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(recurringTemplatesCount = 1)
            )
        }

        // Open operational documents block archival
        assertConstraint("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(openStockCountSessionsCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(openDraftInvoicesCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(openTradeOrdersCount = 1)
            )
        }
        assertConstraint("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            WarehouseManagementRules.ensureCanChangeActiveState(
                warehouse = wh,
                targetActive = false,
                activeWarehousesCount = 2,
                usage = WarehouseUsageSummary(activeRecurringTemplatesCount = 1)
            )
        }
    }

    @Test
    fun updatePolicy_blocksEditingArchivedWarehouseAndDisablingNegativeStockWhenNegativeExists() {
        val archived = warehouse(id = "wh-arch", isActive = false)
        val normalized = WarehouseManagementRules.normalizeAndValidate(
            WarehouseDraft(code = "WH-ARCH", nameAr = "مؤرشف", nameEn = "Archived", allowNegativeStock = false)
        )
        assertConstraint("WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN") {
            WarehouseManagementRules.ensureCanUpdateWarehouse(archived, normalized, WarehouseUsageSummary())
        }

        val activeNeg = warehouse(id = "wh-neg", isActive = true, allowNegativeStock = true)
        assertConstraint("WAREHOUSE_HAS_NEGATIVE_STOCK") {
            WarehouseManagementRules.ensureCanUpdateWarehouse(
                existing = activeNeg,
                normalized = normalized.copy(allowNegativeStock = false),
                usage = WarehouseUsageSummary(nonZeroStockRows = 1, negativeStockRows = 1)
            )
        }
        // Disabling allowNegativeStock when zero negative rows exist -> allowed
        WarehouseManagementRules.ensureCanUpdateWarehouse(
            existing = activeNeg,
            normalized = normalized.copy(allowNegativeStock = false),
            usage = WarehouseUsageSummary(nonZeroStockRows = 1, negativeStockRows = 0)
        )
    }

    @Test
    fun suggestNextCode_findsLowestUnusedSequenceWithoutCollisions() {
        assertEquals("WH-01", WarehouseManagementRules.suggestNextCode(emptyList()))
        assertEquals("WH-02", WarehouseManagementRules.suggestNextCode(listOf("wh-01", "WH-03")))
        assertEquals("WH-04", WarehouseManagementRules.suggestNextCode(listOf("WH-01", "WH-02", "WH-03")))
    }
}
