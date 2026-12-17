package com.example.data.repository

import android.database.sqlite.SQLiteConstraintException
import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.FifoLayerEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.ItemBarcodeEntity
import com.example.data.local.entity.ItemPriceTierEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.StockCountLineEntity
import com.example.data.local.entity.StockCountSessionEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.domain.inventory.WarehouseDraft
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.inventory.WarehouseUsageSummary
import com.example.domain.model.AccountType
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import java.time.Instant
import java.util.UUID

data class BarcodeLookupResult(
    val item: InventoryItemEntity,
    val packFactorScaled: Long,
    val uomLabelAr: String,
    val matchedBarcode: String
)

/**
 * Phase 3 Inventory Enrichment & Chart of Accounts Governance Repository:
 * - Multi-barcode support (`item_barcodes`) with pack factor multipliers (QTY_SCALE = 100L)
 * - Multi-tier item pricing (`item_price_tiers`) by customer tier & minimum qty
 * - Full Physical Stock Count cycle (`stock_count_sessions` + `stock_count_lines`)
 *   with book snapshot, variance calculation, Maker-Checker approval, and atomic GL + stock posting
 * - Chart of Accounts creation & safe archival governance (zero-balance & no active children)
 */
class InventoryAndGovernanceRepository(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository,
    private val sequenceRepo: DocumentSequenceRepository = DocumentSequenceRepository(db)
) {
    private val ledgerDao = db.ledgerDao()
    private val commercialDao = db.commercialDao()
    private val enterpriseDao = db.enterpriseDao()
    private val growthDao = db.growthDao()
    private val v6Dao = db.commercialV6Dao()

    fun observeItemBarcodes(companyId: String): Flow<List<ItemBarcodeEntity>> =
        v6Dao.observeItemBarcodes(companyId)

    fun observeItemPriceTiers(companyId: String): Flow<List<ItemPriceTierEntity>> =
        v6Dao.observeItemPriceTiers(companyId)

    fun observeStockCountSessions(companyId: String): Flow<List<StockCountSessionEntity>> =
        v6Dao.observeStockCountSessions(companyId)

    fun observeStockCountLines(companyId: String): Flow<List<StockCountLineEntity>> =
        v6Dao.observeStockCountLines(companyId)

    // --- Multi-Barcode Management ---

    suspend fun addItemBarcode(
        companyId: String,
        itemId: String,
        barcode: String,
        packFactorScaled: Long = 100L,
        uomLabelAr: String = "وحدة",
        isPrimary: Boolean = false,
        actorUserId: String
    ): ItemBarcodeEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        val clean = barcode.trim()
        if (clean.isEmpty()) {
            throw LedgerConstraintException("23514", "Barcode cannot be empty.")
        }
        if (packFactorScaled <= 0L) {
            throw LedgerConstraintException("23514", "Pack factor must be strictly positive.")
        }
        val item = commercialDao.getInventoryItemById(companyId, itemId)
            ?: throw LedgerConstraintException("23503", "Inventory item not found.")
        val existing = v6Dao.findByBarcode(companyId, clean)
        if (existing != null) {
            throw LedgerConstraintException("23505", "Barcode '$clean' is already assigned to another item.")
        }
        val label = uomLabelAr.trim().ifEmpty { item.unitAr }
        val entity = ItemBarcodeEntity(
            id = "bc-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            itemId = item.id,
            barcode = clean,
            uomCode = if (packFactorScaled == 100L) "EA" else "PK",
            packFactorScaled = packFactorScaled,
            labelAr = label,
            isPrimary = isPrimary,
            createdAt = Instant.now().toString()
        )
        v6Dao.insertItemBarcode(entity)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "add_item_barcode",
                entityTable = "item_barcodes",
                entityId = entity.id,
                summary = "${item.sku}: $clean (x${MoneyEngine.formatQtyScaled(packFactorScaled)})",
                createdAt = entity.createdAt
            )
        )
        entity
    }

    suspend fun deleteItemBarcode(
        companyId: String,
        barcodeId: String,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        v6Dao.deleteItemBarcode(companyId, barcodeId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_item_barcode",
                entityTable = "item_barcodes",
                entityId = barcodeId,
                summary = "Removed alternate barcode $barcodeId",
                createdAt = Instant.now().toString()
            )
        )
    }

    suspend fun findItemByAnyBarcode(companyId: String, rawCode: String): BarcodeLookupResult? {
        val code = rawCode.trim()
        if (code.isEmpty()) return null
        val mapped = v6Dao.findByBarcode(companyId, code)
        if (mapped != null) {
            val item = commercialDao.getInventoryItemById(companyId, mapped.itemId)
            if (item != null) {
                return BarcodeLookupResult(
                    item = item,
                    packFactorScaled = mapped.packFactorScaled,
                    uomLabelAr = mapped.labelAr.ifBlank { item.unitAr },
                    matchedBarcode = mapped.barcode
                )
            }
        }
        val items = commercialDao.observeInventoryItems(companyId).first()
        val direct = items.firstOrNull {
            it.barcode.equals(code, ignoreCase = true) || it.sku.equals(code, ignoreCase = true)
        } ?: return null
        return BarcodeLookupResult(
            item = direct,
            packFactorScaled = 100L,
            uomLabelAr = direct.unitAr,
            matchedBarcode = direct.barcode.ifBlank { direct.sku }
        )
    }

    // --- Multi-Tier Pricing ---

    suspend fun saveItemPriceTier(
        companyId: String,
        itemId: String,
        tierCode: String,
        tierNameAr: String,
        currencyCode: String,
        unitPriceMinor: Long,
        minQtyScaled: Long = 100L,
        actorUserId: String
    ): ItemPriceTierEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        if (unitPriceMinor < 0L || minQtyScaled <= 0L) {
            throw LedgerConstraintException("23514", "Price must be >= 0 and minimum quantity > 0.")
        }
        val item = commercialDao.getInventoryItemById(companyId, itemId)
            ?: throw LedgerConstraintException("23503", "Inventory item not found.")
        val cleanTier = tierCode.trim().lowercase().ifBlank { "retail" }
        val existingTiers = v6Dao.getActivePriceTiersForItem(companyId, itemId)
        val matched = existingTiers.firstOrNull {
            it.tierCode == cleanTier && it.currencyCode == currencyCode
        }
        val nowIso = Instant.now().toString()
        val entity = ItemPriceTierEntity(
            id = matched?.id ?: "tier-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            itemId = item.id,
            tierCode = cleanTier,
            tierNameAr = tierNameAr.trim().ifBlank { cleanTier },
            tierNameEn = cleanTier.replaceFirstChar { it.uppercase() },
            currencyCode = currencyCode,
            unitPriceMinor = unitPriceMinor,
            minQtyScaled = minQtyScaled,
            isActive = true,
            updatedAt = nowIso
        )
        v6Dao.upsertItemPriceTier(entity)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "save_item_price_tier",
                entityTable = "item_price_tiers",
                entityId = entity.id,
                summary = "${item.sku} [$cleanTier] >= ${MoneyEngine.formatQtyScaled(minQtyScaled)} -> $unitPriceMinor $currencyCode",
                createdAt = nowIso
            )
        )
        entity
    }

    suspend fun deleteItemPriceTier(
        companyId: String,
        tierId: String,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        v6Dao.deleteItemPriceTier(companyId, tierId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_item_price_tier",
                entityTable = "item_price_tiers",
                entityId = tierId,
                summary = "Removed price tier $tierId",
                createdAt = Instant.now().toString()
            )
        )
    }

    suspend fun resolveUnitPriceForParty(
        companyId: String,
        itemId: String,
        partyId: String?,
        qtyScaled: Long,
        currencyCode: String
    ): Long {
        val item = commercialDao.getInventoryItemById(companyId, itemId)
            ?: throw LedgerConstraintException("23503", "Inventory item not found.")
        val partyTier = partyId?.let { commercialDao.getPartyById(companyId, it)?.priceTierCode }
            ?.trim()?.lowercase()?.ifBlank { "retail" } ?: "retail"
        val tiers = v6Dao.getActivePriceTiersForItem(companyId, itemId)
            .filter { it.currencyCode == currencyCode && qtyScaled >= it.minQtyScaled }

        val partySpecific = tiers
            .filter { it.tierCode == partyTier }
            .maxByOrNull { it.minQtyScaled }
        if (partySpecific != null) return partySpecific.unitPriceMinor

        val retailVolume = tiers
            .filter { it.tierCode == "retail" || it.tierCode == "standard" }
            .maxByOrNull { it.minQtyScaled }
        if (retailVolume != null) return retailVolume.unitPriceMinor

        return item.salePriceMinor
    }

    // --- Physical Stock Count Cycle with Maker-Checker ---

    suspend fun createStockCountSession(
        companyId: String,
        warehouseId: String,
        fiscalPeriodId: String,
        countDate: String,
        notes: String = "",
        actorUserId: String,
        branchId: String? = null
    ): StockCountSessionEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        val warehouse = commercialDao.getWarehouseById(companyId, warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse, "stock count session")
        val period = ledgerDao.getFiscalPeriod(companyId, fiscalPeriodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        if (period.status != "open") {
            throw LedgerConstraintException("42501", "Cannot open a stock count session inside a closed/locked period.")
        }
        val items = commercialDao.observeInventoryItems(companyId).first()
        if (items.isEmpty()) {
            throw LedgerConstraintException("23514", "No inventory items exist to count.")
        }
        val sessionNumber = sequenceRepo.nextDocumentNumber(
            companyId = companyId,
            branchId = branchId,
            docType = "SC",
            documentDate = countDate
        )
        val sessionId = "stk-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}"
        val nowIso = Instant.now().toString()
        val session = StockCountSessionEntity(
            id = sessionId,
            companyId = companyId,
            branchId = branchId,
            warehouseId = warehouseId,
            fiscalPeriodId = fiscalPeriodId,
            sessionNumber = sessionNumber,
            countDate = countDate,
            status = "counting",
            totalItemsCount = items.size,
            varianceItemsCount = 0,
            netVarianceValueMinor = 0L,
            notes = notes.trim(),
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )
        v6Dao.insertStockCountSession(session)

        val lines = items.map { item ->
            val ws = commercialDao.getWarehouseStock(companyId, item.id, warehouseId)
            val bookQty = ws?.qtyScaled ?: 0L
            StockCountLineEntity(
                id = "stkl-${sessionId.takeLast(6)}-${item.id.takeLast(6)}",
                companyId = companyId,
                sessionId = sessionId,
                itemId = item.id,
                sku = item.sku,
                itemNameAr = item.nameAr,
                systemQtyScaled = bookQty,
                countedQtyScaled = bookQty,
                varianceQtyScaled = 0L,
                unitCostMinor = item.weightedAvgCostMinor,
                varianceValueMinor = 0L,
                reason = ""
            )
        }
        v6Dao.insertStockCountLines(lines)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_stock_count",
                entityTable = "stock_count_sessions",
                entityId = session.id,
                summary = "${session.sessionNumber} (${lines.size} items snapshotted)",
                createdAt = nowIso
            )
        )
        session
    }

    suspend fun updateStockCountLine(
        companyId: String,
        sessionId: String,
        lineId: String,
        countedQtyScaled: Long,
        note: String = "",
        actorUserId: String
    ): StockCountLineEntity = db.withTransaction {
        ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        if (countedQtyScaled < 0L) {
            throw LedgerConstraintException("23514", "Counted quantity cannot be negative.")
        }
        val session = v6Dao.getStockCountSessionById(companyId, sessionId)
            ?: throw LedgerConstraintException("23503", "Stock count session not found.")
        if (session.status != "counting" && session.status != "draft") {
            throw LedgerConstraintException("42501", "Only open/counting stock count sessions can be edited.")
        }
        val line = v6Dao.getStockCountLineById(companyId, lineId)
            ?: throw LedgerConstraintException("23503", "Stock count line not found.")
        val varianceQty = MoneyEngine.safeAdd(countedQtyScaled, MoneyEngine.safeNegate(line.systemQtyScaled))
        val varianceVal = MoneyEngine.computeLineGrossMinor(varianceQty, line.unitCostMinor)
        val updatedLine = line.copy(
            countedQtyScaled = countedQtyScaled,
            varianceQtyScaled = varianceQty,
            varianceValueMinor = varianceVal,
            reason = note.trim()
        )
        v6Dao.updateStockCountLine(updatedLine)

        val allLines = v6Dao.getStockCountLines(companyId, sessionId)
        val totalVarValue = allLines.fold(0L) { acc, l -> MoneyEngine.safeAdd(acc, l.varianceValueMinor) }
        val varCount = allLines.count { it.varianceQtyScaled != 0L }
        v6Dao.updateStockCountSession(
            session.copy(
                netVarianceValueMinor = totalVarValue,
                varianceItemsCount = varCount
            )
        )
        updatedLine
    }

    suspend fun submitStockCountForApproval(
        companyId: String,
        sessionId: String,
        actorUserId: String,
        requireApproval: Boolean = true
    ): StockCountSessionEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        val session = v6Dao.getStockCountSessionById(companyId, sessionId)
            ?: throw LedgerConstraintException("23503", "Stock count session not found.")
        if (session.status != "counting" && session.status != "draft") {
            throw LedgerConstraintException("42501", "Stock count session is not open (${session.status}).")
        }
        val warehouse = commercialDao.getWarehouseById(companyId, session.warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse, "stock count submission")
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val lines = v6Dao.getStockCountLines(companyId, sessionId)
        val totalVarValue = lines.fold(0L) { acc, l -> MoneyEngine.safeAdd(acc, l.varianceValueMinor) }
        val varCount = lines.count { it.varianceQtyScaled != 0L }
        val nowIso = Instant.now().toString()

        if (!requireApproval) {
            v6Dao.updateStockCountSession(
                session.copy(
                    netVarianceValueMinor = totalVarValue,
                    varianceItemsCount = varCount
                )
            )
            return@withTransaction postApprovedStockCountInternal(companyId, sessionId, verifiedActor.id)
        }

        val stockCountHash = OperationRequestHashGuard.hashStockCount(
            companyId = companyId,
            sessionId = sessionId,
            warehouseId = session.warehouseId,
            countDate = session.countDate,
            lineTokens = lines.map { "${it.itemId}:${it.systemQtyScaled}:${it.countedQtyScaled}:${it.varianceQtyScaled}:${it.varianceValueMinor}" }
        )
        val approvalId = "apr-${UUID.randomUUID().toString().take(8)}"
        enterpriseDao.insertApprovalRequest(
            ApprovalRequestEntity(
                id = approvalId,
                companyId = companyId,
                requestType = "stock_count_session",
                entityId = sessionId,
                titleAr = "اعتماد تسوية جرد فعلي ${session.sessionNumber} ($varCount فروقات)",
                titleEn = "Approve Stock Count Adjustment ${session.sessionNumber} ($varCount variances)",
                amountMinor = kotlin.math.abs(totalVarValue),
                currencyCode = company.baseCurrencyCode,
                payloadHash = stockCountHash,
                requestedBy = verifiedActor.id,
                requestedAt = nowIso,
                status = "pending"
            )
        )
        val pending = session.copy(
            status = "pending_approval",
            netVarianceValueMinor = totalVarValue,
            varianceItemsCount = varCount,
            approvalRequestId = approvalId
        )
        v6Dao.updateStockCountSession(pending)
        pending
    }

    internal suspend fun postApprovedStockCountInternal(
        companyId: String,
        sessionId: String,
        approverUserId: String
    ): StockCountSessionEntity {
        val verifiedApprover = ActorAuthorizationGuard.requireActiveMember(db, companyId, approverUserId)
        val session = v6Dao.getStockCountSessionById(companyId, sessionId)
            ?: throw LedgerConstraintException("23503", "Stock count session not found.")
        if (session.status == "posted") return session
        val warehouse = commercialDao.getWarehouseById(companyId, session.warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse, "stock count posting")
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val lines = v6Dao.getStockCountLines(companyId, sessionId)
        session.approvalRequestId?.let { aprId ->
            val approval = enterpriseDao.getApprovalRequestById(companyId, aprId)
            if (approval != null) {
                val currentHash = OperationRequestHashGuard.hashStockCount(
                    companyId = companyId,
                    sessionId = sessionId,
                    warehouseId = session.warehouseId,
                    countDate = session.countDate,
                    lineTokens = lines.map { "${it.itemId}:${it.systemQtyScaled}:${it.countedQtyScaled}:${it.varianceQtyScaled}:${it.varianceValueMinor}" }
                )
                OperationRequestHashGuard.verifyNoConflict("stock_count_session", aprId, approval.payloadHash, currentHash)
            }
        }
        val varianceLines = lines.filter { it.varianceQtyScaled != 0L }
        val nowIso = Instant.now().toString()

        if (varianceLines.isEmpty()) {
            val done = session.copy(
                status = "posted",
                approvedBy = verifiedApprover.id,
                postedAt = nowIso
            )
            v6Dao.updateStockCountSession(done)
            ledgerDao.insertAuditLog(
                AuditLogEntity(
                    id = "aud-${UUID.randomUUID()}",
                    companyId = companyId,
                    actorUserId = verifiedApprover.id,
                    action = "post_stock_count",
                    entityTable = "stock_count_sessions",
                    entityId = session.id,
                    summary = "${session.sessionNumber}: zero variance (balanced count)",
                    createdAt = nowIso
                )
            )
            return done
        }

        val varianceAccountId = resolveInventoryVarianceAccountId(companyId)
        val glLines = mutableListOf<PostingDraftLine>()
        val pendingMovements = mutableListOf<StockMovementEntity>()
        var totalVarianceValue = 0L

        for (line in varianceLines) {
            val item = commercialDao.getInventoryItemById(companyId, line.itemId)
                ?: throw LedgerConstraintException("23503", "Inventory item ${line.itemId} not found.")
            val ws = commercialDao.getWarehouseStock(companyId, item.id, session.warehouseId)
            val currentWsQty = ws?.qtyScaled ?: 0L
            val newWsQty = MoneyEngine.safeAdd(currentWsQty, line.varianceQtyScaled)
            if (newWsQty < 0L) {
                throw LedgerConstraintException(
                    "23514",
                    "Stock count posting would drive warehouse stock negative for ${item.sku}."
                )
            }
            val newItemQty = MoneyEngine.safeAdd(item.qtyOnHandScaled, line.varianceQtyScaled).coerceAtLeast(0L)
            commercialDao.upsertWarehouseStock(
                WarehouseStockEntity(
                    companyId = companyId,
                    itemId = item.id,
                    warehouseId = session.warehouseId,
                    qtyScaled = newWsQty
                )
            )
            commercialDao.updateInventoryItem(item.copy(qtyOnHandScaled = newItemQty))

            val absQty = kotlin.math.abs(line.varianceQtyScaled)
            val costMinor: Long
            if (line.varianceQtyScaled > 0L) {
                costMinor = MoneyEngine.computeLineGrossMinor(absQty, line.unitCostMinor)
                if (item.valuationMethod == "fifo") {
                    val seq = commercialDao.getMaxFifoSeq(companyId) + 1L
                    commercialDao.insertFifoLayer(
                        FifoLayerEntity(
                            id = "fl-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
                            companyId = companyId,
                            itemId = item.id,
                            warehouseId = session.warehouseId,
                            qtyRemainingScaled = absQty,
                            unitCostMinor = line.unitCostMinor,
                            layerDate = session.countDate,
                            createdSeq = seq
                        )
                    )
                }
            } else {
                if (item.valuationMethod == "fifo") {
                    var rem = absQty
                    var fifoCost = 0L
                    val layers = commercialDao.getOpenFifoLayers(companyId, item.id, session.warehouseId)
                    for (layer in layers) {
                        if (rem <= 0L) break
                        val take = minOf(rem, layer.qtyRemainingScaled)
                        fifoCost = MoneyEngine.safeAdd(fifoCost, MoneyEngine.computeLineGrossMinor(take, layer.unitCostMinor))
                        commercialDao.updateFifoLayer(layer.copy(qtyRemainingScaled = layer.qtyRemainingScaled - take))
                        rem -= take
                    }
                    if (rem > 0L) {
                        fifoCost = MoneyEngine.safeAdd(fifoCost, MoneyEngine.computeLineGrossMinor(rem, line.unitCostMinor))
                    }
                    costMinor = fifoCost
                } else {
                    costMinor = MoneyEngine.computeLineGrossMinor(absQty, line.unitCostMinor)
                }
            }

            val signedValue = if (line.varianceQtyScaled > 0L) costMinor else MoneyEngine.safeNegate(costMinor)
            totalVarianceValue = MoneyEngine.safeAdd(totalVarianceValue, signedValue)

            pendingMovements += StockMovementEntity(
                id = "stm-${UUID.randomUUID().toString().take(10)}",
                companyId = companyId,
                itemId = item.id,
                warehouseId = session.warehouseId,
                targetWarehouseId = null,
                movementType = if (line.varianceQtyScaled > 0L) "count_gain" else "count_loss",
                movementDate = session.countDate,
                qtyDeltaScaled = line.varianceQtyScaled,
                unitCostMinor = line.unitCostMinor,
                totalCostMinor = costMinor,
                referenceNo = session.sessionNumber,
                journalEntryId = null,
                idempotencyKey = "stm-stk-${session.id}-${line.id}",
                createdAt = nowIso
            )

            if (costMinor > 0L) {
                if (line.varianceQtyScaled > 0L) {
                    glLines += PostingDraftLine(
                        accountId = item.inventoryAccountId,
                        currencyCode = company.baseCurrencyCode,
                        amountMinor = costMinor,
                        exchangeRate = "1.000000",
                        memo = "فائض جرد فعلي ${session.sessionNumber} — ${item.nameAr}"
                    )
                    glLines += PostingDraftLine(
                        accountId = varianceAccountId,
                        currencyCode = company.baseCurrencyCode,
                        amountMinor = MoneyEngine.safeNegate(costMinor),
                        exchangeRate = "1.000000",
                        memo = "فروقات جرد (فائض) ${item.sku}"
                    )
                } else {
                    glLines += PostingDraftLine(
                        accountId = varianceAccountId,
                        currencyCode = company.baseCurrencyCode,
                        amountMinor = costMinor,
                        exchangeRate = "1.000000",
                        memo = "فروقات جرد (عجز) ${item.sku}"
                    )
                    glLines += PostingDraftLine(
                        accountId = item.inventoryAccountId,
                        currencyCode = company.baseCurrencyCode,
                        amountMinor = MoneyEngine.safeNegate(costMinor),
                        exchangeRate = "1.000000",
                        memo = "عجز جرد فعلي ${session.sessionNumber} — ${item.nameAr}"
                    )
                }
            }
        }

        val journalId = if (glLines.isNotEmpty()) {
            ledgerRepository.postJournalEntryInternal(
                PostJournalEntryCommand(
                    companyId = companyId,
                    fiscalPeriodId = session.fiscalPeriodId,
                    entryDate = session.countDate,
                    description = "قيد تسوية الجرد الفعلي ${session.sessionNumber} (${varianceLines.size} أصناف)",
                    idempotencyKey = "je-stk-${session.id}",
                    actorUserId = approverUserId,
                    lines = glLines
                )
            ).entry.id
        } else null

        pendingMovements.forEach { mov ->
            commercialDao.insertStockMovement(mov.copy(journalEntryId = journalId))
        }

        val posted = session.copy(
            status = "posted",
            netVarianceValueMinor = totalVarianceValue,
            varianceItemsCount = varianceLines.size,
            journalEntryId = journalId,
            approvedBy = approverUserId,
            postedAt = nowIso
        )
        v6Dao.updateStockCountSession(posted)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = approverUserId,
                action = "post_stock_count",
                entityTable = "stock_count_sessions",
                entityId = session.id,
                summary = "${session.sessionNumber}: ${varianceLines.size} variances posted (JE=${journalId ?: "none"})",
                createdAt = nowIso
            )
        )
        return posted
    }

    /**
     * Resolves the Inventory Variance GL account strictly via an explicit active posting map
     * (`PostingMapKeys.INVENTORY_VARIANCE`) pointing to an existing, active, postable account
     * belonging to [companyId] (ADR-007 / TD-04: zero hardcoded CoA code fallbacks).
     */
    private suspend fun resolveInventoryVarianceAccountId(companyId: String): String {
        val mapped = enterpriseDao.getActivePostingMap(companyId, PostingMapKeys.INVENTORY_VARIANCE)
            ?: throw LedgerConstraintException(
                "INVENTORY_VARIANCE_MAP_MISSING",
                "لم يتم تعيين حساب فروقات الجرد في خرائط الترحيل (INVENTORY_VARIANCE). يرجى ربط حساب مصروف/فروقات قابل للترحيل قبل ترحيل الجرد."
            )
        val account = ledgerDao.getAccountById(companyId, mapped.accountId)
            ?: throw LedgerConstraintException(
                "INVENTORY_VARIANCE_MAP_INVALID",
                "حساب فروقات الجرد المرتبط (${mapped.accountId}) غير موجود ضمن دليل حسابات هذه المنشأة."
            )
        if (account.isArchived || !account.isActive || !account.isPostable) {
            throw LedgerConstraintException(
                "INVENTORY_VARIANCE_MAP_INVALID",
                "حساب فروقات الجرد المرتبط (${account.code}) مؤرشف أو غير قابل للترحيل."
            )
        }
        return account.id
    }

    private suspend fun requireAuthorizedCoaActor(
        companyId: String,
        actorUserId: String
    ): LocalUserEntity = ActorAuthorizationGuard.requireAuthorizedActor(
        db = db,
        companyId = companyId,
        actorUserId = actorUserId,
        permission = MizanPermission.LEDGER_POST
    )

    // --- Chart of Accounts Tree & Archive Governance ---

    suspend fun createLedgerAccount(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        accountType: AccountType,
        parentAccountId: String?,
        isFxPosition: Boolean = false,
        actorUserId: String
    ): LedgerAccountEntity = db.withTransaction {
        val verifiedActor = requireAuthorizedCoaActor(companyId, actorUserId)
        val cleanCode = code.trim()
        if (cleanCode.isEmpty() || nameAr.isBlank()) {
            throw LedgerConstraintException("23514", "Account code and Arabic name are required.")
        }
        val existing = ledgerDao.getAccountByCode(companyId, cleanCode)
        if (existing != null) {
            throw LedgerConstraintException("23505", "Account code '$cleanCode' already exists.")
        }
        if (!parentAccountId.isNullOrBlank()) {
            val parent = ledgerDao.getAccountById(companyId, parentAccountId)
                ?: throw LedgerConstraintException("23503", "Parent account not found.")
            if (parent.isArchived) {
                throw LedgerConstraintException("42501", "Cannot create a child account under an archived parent.")
            }
            if (parent.accountType != accountType.dbValue) {
                throw LedgerConstraintException(
                    "23514",
                    "Child account type (${accountType.dbValue}) must match parent type (${parent.accountType})."
                )
            }
        }
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val normalBal = when (accountType) {
            AccountType.ASSET, AccountType.EXPENSE, AccountType.FX_POSITION -> "debit"
            AccountType.LIABILITY, AccountType.EQUITY, AccountType.REVENUE -> "credit"
        }
        val acc = LedgerAccountEntity(
            id = "acc-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            code = cleanCode,
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            accountType = accountType.dbValue,
            normalBalance = normalBal,
            currencyCode = company.baseCurrencyCode,
            isFxPosition = isFxPosition,
            isActive = true,
            parentAccountId = parentAccountId?.takeIf { it.isNotBlank() },
            isPostable = true,
            isArchived = false,
            archivedAt = null
        )
        ledgerDao.insertAccount(acc)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_ledger_account",
                entityTable = "ledger_accounts",
                entityId = acc.id,
                summary = "${acc.code} — ${acc.nameAr} (${acc.accountType})",
                createdAt = Instant.now().toString()
            )
        )
        acc
    }

    suspend fun toggleArchiveAccount(
        companyId: String,
        accountId: String,
        actorUserId: String
    ): LedgerAccountEntity = db.withTransaction {
        val verifiedActor = requireAuthorizedCoaActor(companyId, actorUserId)
        val acc = ledgerDao.getAccountById(companyId, accountId)
            ?: throw LedgerConstraintException("23503", "Ledger account not found.")
        val nowIso = Instant.now().toString()
        val archiving = !acc.isArchived
        if (archiving) {
            val activeChildren = v6Dao.countActiveChildAccounts(companyId, accountId)
            if (activeChildren > 0) {
                throw LedgerConstraintException(
                    "COA_HAS_ACTIVE_CHILDREN",
                    "Cannot archive account ${acc.code}: it still has $activeChildren active child account(s)."
                )
            }
            val netBalance = ledgerDao.getAccountNetBalanceMinor(companyId, accountId)
            if (netBalance != 0L) {
                throw LedgerConstraintException(
                    "COA_NON_ZERO_BALANCE",
                    "Cannot archive account ${acc.code}: account balance must be zero (current net=$netBalance)."
                )
            }
        }
        val updated = acc.copy(
            isArchived = archiving,
            isActive = !archiving,
            archivedAt = if (archiving) nowIso else null
        )
        ledgerDao.updateAccount(updated)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = if (archiving) "archive_ledger_account" else "restore_ledger_account",
                entityTable = "ledger_accounts",
                entityId = updated.id,
                summary = "${updated.code} — archived=$archiving",
                createdAt = nowIso
            )
        )
        updated
    }

    // --- Warehouses CRUD (Phase 1 Batch 1 — Hardened) ---

    private suspend fun requireAuthorizedWarehouseActor(
        companyId: String,
        actor: LocalUserEntity?
    ): LocalUserEntity {
        val company = ledgerDao.getCompanyById(companyId)
        WarehouseManagementRules.ensureCompanyExists(companyId, company != null)
        val persistedMember = actor?.let { enterpriseDao.getLocalUserById(companyId, it.id) }
        return WarehouseManagementRules.requireAuthorizedMember(
            targetCompanyId = companyId,
            claimedActor = actor,
            persistedMember = persistedMember
        )
    }

    suspend fun getWarehouseUsageSummary(
        companyId: String,
        warehouseId: String
    ): WarehouseUsageSummary {
        return WarehouseUsageSummary(
            nonZeroStockRows = commercialDao.countNonZeroStockRowsForWarehouse(companyId, warehouseId),
            negativeStockRows = commercialDao.countNegativeStockRowsForWarehouse(companyId, warehouseId),
            stockMovementsCount = commercialDao.countStockMovementsForWarehouse(companyId, warehouseId),
            fifoLayersCount = commercialDao.countFifoLayersForWarehouse(companyId, warehouseId),
            invoiceLinesCount = commercialDao.countInvoiceLinesForWarehouse(companyId, warehouseId),
            stockCountSessionsCount = commercialDao.countStockCountSessionsForWarehouse(companyId, warehouseId),
            tradeOrderLinesCount = commercialDao.countTradeOrderLinesForWarehouse(companyId, warehouseId),
            recurringTemplatesCount = commercialDao.countRecurringTemplatesForWarehouse(companyId, warehouseId),
            openStockCountSessionsCount = commercialDao.countOpenStockCountSessionsForWarehouse(companyId, warehouseId),
            openDraftInvoicesCount = commercialDao.countDraftInvoicesForWarehouse(companyId, warehouseId),
            openTradeOrdersCount = commercialDao.countOpenTradeOrdersForWarehouse(companyId, warehouseId),
            activeRecurringTemplatesCount = commercialDao.countActiveRecurringTemplatesForWarehouse(companyId, warehouseId)
        )
    }

    suspend fun createWarehouse(
        companyId: String,
        draft: WarehouseDraft,
        actor: LocalUserEntity?
    ): WarehouseEntity = db.withTransaction {
        val verifiedActor = requireAuthorizedWarehouseActor(companyId, actor)
        val normalized = WarehouseManagementRules.normalizeAndValidate(draft)
        val existingByCode = commercialDao.getWarehouseByCode(companyId, normalized.code)
        WarehouseManagementRules.ensureCodeUnique(normalized.code, existingByCode, editingWarehouseId = null)

        val resolvedBranch = normalized.branchId?.let { bId ->
            growthDao.getBranches(companyId).firstOrNull { it.id == bId }
        }
        WarehouseManagementRules.ensureBranchBelongsToCompany(normalized.branchId, resolvedBranch, companyId)

        val entity = WarehouseEntity(
            id = "wh-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            code = normalized.code,
            nameAr = normalized.nameAr,
            nameEn = normalized.nameEn,
            location = normalized.location,
            allowNegativeStock = normalized.allowNegativeStock,
            isActive = true,
            branchId = normalized.branchId
        )
        try {
            commercialDao.insertWarehouse(entity)
        } catch (ex: SQLiteConstraintException) {
            throw LedgerConstraintException(
                "409_DUPLICATE_CODE",
                "Warehouse code '${normalized.code}' already exists in this company."
            )
        }
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_warehouse",
                entityTable = "warehouses",
                entityId = entity.id,
                summary = "${entity.code} — ${entity.nameAr} (allowNegative=${entity.allowNegativeStock}, branch=${entity.branchId ?: "none"})",
                createdAt = Instant.now().toString()
            )
        )
        entity
    }

    suspend fun updateWarehouse(
        companyId: String,
        warehouseId: String,
        draft: WarehouseDraft,
        actor: LocalUserEntity?
    ): WarehouseEntity = db.withTransaction {
        val verifiedActor = requireAuthorizedWarehouseActor(companyId, actor)
        val existing = commercialDao.getWarehouseById(companyId, warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        val normalized = WarehouseManagementRules.normalizeAndValidate(draft)
        val usage = getWarehouseUsageSummary(companyId, warehouseId)
        WarehouseManagementRules.ensureCanUpdateWarehouse(existing, normalized, usage)

        val existingByCode = commercialDao.getWarehouseByCode(companyId, normalized.code)
        WarehouseManagementRules.ensureCodeUnique(normalized.code, existingByCode, editingWarehouseId = existing.id)

        val resolvedBranch = normalized.branchId?.let { bId ->
            growthDao.getBranches(companyId).firstOrNull { it.id == bId }
        }
        WarehouseManagementRules.ensureBranchBelongsToCompany(normalized.branchId, resolvedBranch, companyId)

        val updated = existing.copy(
            code = normalized.code,
            nameAr = normalized.nameAr,
            nameEn = normalized.nameEn,
            location = normalized.location,
            allowNegativeStock = normalized.allowNegativeStock,
            branchId = normalized.branchId
        )
        try {
            commercialDao.updateWarehouse(updated)
        } catch (ex: SQLiteConstraintException) {
            throw LedgerConstraintException(
                "409_DUPLICATE_CODE",
                "Warehouse code '${normalized.code}' already exists in this company."
            )
        }
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_warehouse",
                entityTable = "warehouses",
                entityId = updated.id,
                summary = "${updated.code} — ${updated.nameAr} (allowNegative=${updated.allowNegativeStock}, branch=${updated.branchId ?: "none"})",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun setWarehouseActive(
        companyId: String,
        warehouseId: String,
        isActive: Boolean,
        actor: LocalUserEntity?
    ): WarehouseEntity = db.withTransaction {
        val verifiedActor = requireAuthorizedWarehouseActor(companyId, actor)
        val existing = commercialDao.getWarehouseById(companyId, warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        if (existing.isActive == isActive) return@withTransaction existing

        val activeCount = commercialDao.countActiveWarehouses(companyId)
        val usage = getWarehouseUsageSummary(companyId, warehouseId)
        WarehouseManagementRules.ensureCanChangeActiveState(
            warehouse = existing,
            targetActive = isActive,
            activeWarehousesCount = activeCount,
            usage = usage
        )

        val updated = existing.copy(isActive = isActive)
        commercialDao.updateWarehouse(updated)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = if (isActive) "reactivate_warehouse" else "archive_warehouse",
                entityTable = "warehouses",
                entityId = updated.id,
                summary = "${updated.code} — isActive=$isActive",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun deleteUnusedWarehouse(
        companyId: String,
        warehouseId: String,
        actor: LocalUserEntity?
    ) = db.withTransaction {
        val verifiedActor = requireAuthorizedWarehouseActor(companyId, actor)
        val existing = commercialDao.getWarehouseById(companyId, warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        val activeCount = commercialDao.countActiveWarehouses(companyId)
        val usage = getWarehouseUsageSummary(companyId, warehouseId)
        WarehouseManagementRules.ensureCanDeleteUnused(
            warehouse = existing,
            activeWarehousesCount = activeCount,
            usage = usage
        )
        commercialDao.deleteZeroStockRowsForWarehouse(companyId, warehouseId)
        commercialDao.deleteWarehouseById(companyId, warehouseId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_warehouse",
                entityTable = "warehouses",
                entityId = existing.id,
                summary = "Deleted unused warehouse ${existing.code} — ${existing.nameAr}",
                createdAt = Instant.now().toString()
            )
        )
    }
}
