package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.domain.export.SpreadsheetSanitizer
import com.example.domain.importexport.ParsedSpreadsheetTable
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.model.PostingMapKeys
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import java.time.Instant
import java.util.UUID

enum class ImportTargetKind {
    INVENTORY_ITEMS,
    PARTIES
}

enum class StagedRowStatus {
    VALID_NEW,
    DUPLICATE_EXISTING,
    INVALID
}

data class StagedItemCandidate(
    val rowNumber: Int,
    val status: StagedRowStatus,
    val existingId: String? = null,
    val sku: String,
    val barcode: String,
    val nameAr: String,
    val nameEn: String,
    val unitAr: String,
    val salePriceMinor: Long,
    val costMinor: Long,
    val openingQtyScaled: Long,
    val errorReason: String? = null
)

data class StagedPartyCandidate(
    val rowNumber: Int,
    val status: StagedRowStatus,
    val existingId: String? = null,
    val partyType: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val phone: String,
    val taxNumber: String,
    val currencyCode: String,
    val creditLimitMinor: Long,
    val priceTierCode: String,
    val errorReason: String? = null
)

data class ImportCommitSummary(
    val insertedCount: Int,
    val updatedCount: Int,
    val skippedCount: Int
)

/**
 * Pure Kotlin staging validator + atomic Room commit repository for importing
 * Inventory Items and Commercial Parties from CSV / `.xlsx` files safely with zero floating-point math.
 */
class ImportStagingRepository(private val db: MizanDatabase) {

    private val commercialDao = db.commercialDao()
    private val ledgerDao = db.ledgerDao()
    private val enterpriseDao = db.enterpriseDao()

    companion object {
        fun stageInventoryRows(
            table: ParsedSpreadsheetTable,
            existingSkusToId: Map<String, String>,
            minorUnitScale: Int
        ): List<StagedItemCandidate> {
            val hIdx = indexHeaders(table.headers)
            val skuCol = findHeader(hIdx, listOf("sku", "code", "item_code", "الرمز", "رمز الصنف", "كود"))
            val barcodeCol = findHeader(hIdx, listOf("barcode", "ean", "الباركود", "باركود"))
            val nameArCol = findHeader(hIdx, listOf("name_ar", "name", "item_name", "الاسم", "اسم الصنف", "الاسم بالعربية"))
            val nameEnCol = findHeader(hIdx, listOf("name_en", "english_name", "الاسم بالإنجليزية"))
            val unitCol = findHeader(hIdx, listOf("unit", "uom", "unit_ar", "الوحدة"))
            val saleCol = findHeader(hIdx, listOf("sale_price", "price", "selling_price", "سعر البيع", "السعر"))
            val costCol = findHeader(hIdx, listOf("cost", "unit_cost", "avg_cost", "التكلفة", "متوسط التكلفة", "سعر الشراء"))
            val qtyCol = findHeader(hIdx, listOf("qty", "quantity", "opening_qty", "stock", "الكمية", "الرصيد"))

            val seenInFile = mutableSetOf<String>()
            return table.rows.mapIndexed { idx, row ->
                val rowNum = idx + 2
                val sku = SpreadsheetSanitizer.sanitizeImportedText(col(row, skuCol)).uppercase()
                val barcode = SpreadsheetSanitizer.sanitizeImportedText(col(row, barcodeCol))
                val nameAr = SpreadsheetSanitizer.sanitizeImportedText(col(row, nameArCol))
                val nameEn = SpreadsheetSanitizer.sanitizeImportedText(col(row, nameEnCol)).ifBlank { nameAr }
                val unit = SpreadsheetSanitizer.sanitizeImportedText(col(row, unitCol)).ifBlank { "حبة" }
                val saleRaw = col(row, saleCol).ifBlank { "0" }
                val costRaw = col(row, costCol).ifBlank { "0" }
                val qtyRaw = col(row, qtyCol).ifBlank { "0" }

                val errors = mutableListOf<String>()
                if (sku.isBlank()) errors += "رمز الصنف (SKU) مفقود"
                if (nameAr.isBlank()) errors += "اسم الصنف مفقود"
                if (sku.isNotBlank() && !seenInFile.add(sku)) errors += "SKU مكرر داخل نفس الملف"

                val saleMinor = runCatching { MoneyEngine.parseMajorToMinor(saleRaw, minorUnitScale) }.getOrElse {
                    errors += "سعر البيع غير صالح ($saleRaw)"; 0L
                }
                val costMinor = runCatching { MoneyEngine.parseMajorToMinor(costRaw, minorUnitScale) }.getOrElse {
                    errors += "التكلفة غير صالحة ($costRaw)"; 0L
                }
                val qtyScaled = runCatching { MoneyEngine.parseQtyToScaled(qtyRaw) }.getOrElse {
                    errors += "الكمية غير صالحة ($qtyRaw)"; 0L
                }
                if (saleMinor < 0L) errors += "سعر البيع سالب"
                if (costMinor < 0L) errors += "التكلفة سالبة"
                if (qtyScaled < 0L) errors += "الكمية سالبة"

                val existingId = existingSkusToId[sku]
                val status = when {
                    errors.isNotEmpty() -> StagedRowStatus.INVALID
                    existingId != null -> StagedRowStatus.DUPLICATE_EXISTING
                    else -> StagedRowStatus.VALID_NEW
                }
                StagedItemCandidate(
                    rowNumber = rowNum,
                    status = status,
                    existingId = existingId,
                    sku = sku,
                    barcode = barcode.ifBlank { sku },
                    nameAr = nameAr,
                    nameEn = nameEn,
                    unitAr = unit,
                    salePriceMinor = saleMinor,
                    costMinor = costMinor,
                    openingQtyScaled = qtyScaled,
                    errorReason = errors.takeIf { it.isNotEmpty() }?.joinToString(" • ")
                )
            }
        }

        fun stagePartyRows(
            table: ParsedSpreadsheetTable,
            existingCodesToId: Map<String, String>,
            defaultCurrencyCode: String,
            minorUnitScale: Int
        ): List<StagedPartyCandidate> {
            val hIdx = indexHeaders(table.headers)
            val codeCol = findHeader(hIdx, listOf("code", "party_code", "الرمز", "كود"))
            val typeCol = findHeader(hIdx, listOf("type", "party_type", "النوع"))
            val nameArCol = findHeader(hIdx, listOf("name_ar", "name", "الاسم", "اسم العميل", "اسم المورد"))
            val nameEnCol = findHeader(hIdx, listOf("name_en", "english_name", "الاسم بالإنجليزية"))
            val phoneCol = findHeader(hIdx, listOf("phone", "mobile", "الهاتف", "الجوال"))
            val taxCol = findHeader(hIdx, listOf("tax_number", "vat", "tax_id", "الرقم الضريبي"))
            val curCol = findHeader(hIdx, listOf("currency", "currency_code", "العملة"))
            val creditCol = findHeader(hIdx, listOf("credit_limit", "limit", "حد الائتمان"))
            val tierCol = findHeader(hIdx, listOf("price_tier", "tier", "شريحة السعر"))

            val seenInFile = mutableSetOf<String>()
            return table.rows.mapIndexed { idx, row ->
                val rowNum = idx + 2
                val code = SpreadsheetSanitizer.sanitizeImportedText(col(row, codeCol)).uppercase()
                val rawType = col(row, typeCol).lowercase()
                val partyType = when {
                    rawType.contains("supp") || rawType.contains("مورد") -> "supplier"
                    rawType.contains("both") || rawType.contains("كلا") -> "both"
                    else -> "customer"
                }
                val nameAr = SpreadsheetSanitizer.sanitizeImportedText(col(row, nameArCol))
                val nameEn = SpreadsheetSanitizer.sanitizeImportedText(col(row, nameEnCol)).ifBlank { nameAr }
                val phone = SpreadsheetSanitizer.sanitizeImportedText(col(row, phoneCol), allowInternationalPhone = true)
                val taxNo = SpreadsheetSanitizer.sanitizeImportedText(col(row, taxCol))
                val currency = SpreadsheetSanitizer.sanitizeImportedText(col(row, curCol)).uppercase().ifBlank { defaultCurrencyCode }
                val creditRaw = col(row, creditCol).ifBlank { "0" }
                val tier = SpreadsheetSanitizer.sanitizeImportedText(col(row, tierCol)).lowercase().ifBlank { "retail" }

                val errors = mutableListOf<String>()
                if (code.isBlank()) errors += "الرمز مفقود"
                if (nameAr.isBlank()) errors += "الاسم مفقود"
                if (code.isNotBlank() && !seenInFile.add(code)) errors += "رمز الطرف مكرر داخل الملف"

                val creditMinor = runCatching { MoneyEngine.parseMajorToMinor(creditRaw, minorUnitScale) }.getOrElse {
                    errors += "حد الائتمان غير صالح ($creditRaw)"; 0L
                }
                if (creditMinor < 0L) errors += "حد الائتمان سالب"

                val existingId = existingCodesToId[code]
                val status = when {
                    errors.isNotEmpty() -> StagedRowStatus.INVALID
                    existingId != null -> StagedRowStatus.DUPLICATE_EXISTING
                    else -> StagedRowStatus.VALID_NEW
                }
                StagedPartyCandidate(
                    rowNumber = rowNum,
                    status = status,
                    existingId = existingId,
                    partyType = partyType,
                    code = code,
                    nameAr = nameAr,
                    nameEn = nameEn,
                    phone = phone,
                    taxNumber = taxNo,
                    currencyCode = currency,
                    creditLimitMinor = creditMinor,
                    priceTierCode = tier,
                    errorReason = errors.takeIf { it.isNotEmpty() }?.joinToString(" • ")
                )
            }
        }

        private fun indexHeaders(headers: List<String>): Map<String, Int> =
            headers.mapIndexed { i, h -> h.trim().lowercase().replace(" ", "_") to i }.toMap()

        private fun findHeader(map: Map<String, Int>, candidates: List<String>): Int {
            for (c in candidates) {
                map[c.lowercase()]?.let { return it }
                map[c.lowercase().replace(" ", "_")]?.let { return it }
            }
            return -1
        }

        private fun col(row: List<String>, index: Int): String =
            if (index in row.indices) row[index].trim() else ""
    }

    suspend fun previewItemsImport(
        companyId: String,
        table: ParsedSpreadsheetTable,
        minorUnitScale: Int
    ): List<StagedItemCandidate> {
        val existingMap = commercialDao.getInventoryItems(companyId)
            .associate { it.sku.trim().uppercase() to it.id }
        return stageInventoryRows(table, existingMap, minorUnitScale)
    }

    suspend fun previewPartiesImport(
        companyId: String,
        table: ParsedSpreadsheetTable,
        defaultCurrencyCode: String,
        minorUnitScale: Int
    ): List<StagedPartyCandidate> {
        val existingMap = commercialDao.getParties(companyId)
            .associate { it.code.trim().uppercase() to it.id }
        return stagePartyRows(table, existingMap, defaultCurrencyCode, minorUnitScale)
    }

    suspend fun commitItemsImport(
        companyId: String,
        candidates: List<StagedItemCandidate>,
        updateDuplicates: Boolean,
        currencyCode: String,
        actorUserId: String,
        targetWarehouseId: String? = null
    ): ImportCommitSummary = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.INVENTORY_MANAGE
        )
        val invAccId = ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = PostingMapKeys.INVENTORY_ASSET
        )
        val cogsAccId = ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = PostingMapKeys.COGS_EXPENSE
        )
        val revAccId = ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = PostingMapKeys.SALES_REVENUE
        )
        val hasOpeningStock = candidates.any {
            it.status == StagedRowStatus.VALID_NEW && it.openingQtyScaled > 0L
        }
        val defaultWhId: String? = if (!targetWarehouseId.isNullOrBlank()) {
            val chosenWh = commercialDao.getWarehouseById(companyId, targetWarehouseId)
                ?: throw LedgerConstraintException("23503", "Target warehouse '$targetWarehouseId' not found.")
            WarehouseManagementRules.ensureWarehouseActiveForPosting(chosenWh, "opening stock import")
            chosenWh.id
        } else {
            val activeWh = commercialDao.getWarehouses(companyId).firstOrNull { it.isActive }
            if (hasOpeningStock && activeWh == null) {
                throw LedgerConstraintException(
                    "WAREHOUSE_INACTIVE",
                    "No active warehouse available for opening stock import."
                )
            }
            activeWh?.id
        }

        var inserted = 0
        var updated = 0
        var skipped = 0

        for (c in candidates) {
            when (c.status) {
                StagedRowStatus.INVALID -> skipped++
                StagedRowStatus.DUPLICATE_EXISTING -> {
                    if (!updateDuplicates || c.existingId == null) {
                        skipped++
                    } else {
                        val existing = commercialDao.getInventoryItemById(companyId, c.existingId)
                        if (existing != null) {
                            commercialDao.updateInventoryItem(
                                existing.copy(
                                    barcode = c.barcode.ifBlank { existing.barcode },
                                    nameAr = c.nameAr,
                                    nameEn = c.nameEn,
                                    unitAr = c.unitAr,
                                    salePriceMinor = if (c.salePriceMinor > 0L) c.salePriceMinor else existing.salePriceMinor,
                                    weightedAvgCostMinor = if (c.costMinor > 0L) c.costMinor else existing.weightedAvgCostMinor
                                )
                            )
                            updated++
                        } else skipped++
                    }
                }
                StagedRowStatus.VALID_NEW -> {
                    val newId = "itm-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}"
                    commercialDao.insertInventoryItem(
                        InventoryItemEntity(
                            id = newId,
                            companyId = companyId,
                            sku = c.sku,
                            barcode = c.barcode,
                            nameAr = c.nameAr,
                            nameEn = c.nameEn,
                            categoryAr = "مستورد",
                            unitAr = c.unitAr,
                            valuationMethod = "weighted_avg",
                            currencyCode = currencyCode,
                            salePriceMinor = c.salePriceMinor,
                            weightedAvgCostMinor = c.costMinor,
                            qtyOnHandScaled = c.openingQtyScaled,
                            reorderLevelScaled = 500L,
                            inventoryAccountId = invAccId,
                            cogsAccountId = cogsAccId,
                            revenueAccountId = revAccId,
                            isActive = true
                        )
                    )
                    if (c.openingQtyScaled > 0L && defaultWhId != null) {
                        commercialDao.upsertWarehouseStock(
                            WarehouseStockEntity(
                                companyId = companyId,
                                itemId = newId,
                                warehouseId = defaultWhId,
                                qtyScaled = c.openingQtyScaled
                            )
                        )
                    }
                    inserted++
                }
            }
        }

        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "import_inventory_items",
                entityTable = "inventory_items",
                entityId = companyId,
                summary = "Imported items: inserted=$inserted, updated=$updated, skipped=$skipped",
                createdAt = Instant.now().toString()
            )
        )
        ImportCommitSummary(inserted, updated, skipped)
    }

    suspend fun commitPartiesImport(
        companyId: String,
        candidates: List<StagedPartyCandidate>,
        updateDuplicates: Boolean,
        actorUserId: String
    ): ImportCommitSummary = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(
                com.example.domain.security.MizanPermission.COMMERCIAL_INVOICE,
                com.example.domain.security.MizanPermission.LEDGER_POST
            )
        )
        val arAccId = ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = PostingMapKeys.AR_CONTROL
        )
        val apAccId = ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = PostingMapKeys.AP_CONTROL
        )

        var inserted = 0
        var updated = 0
        var skipped = 0

        for (c in candidates) {
            when (c.status) {
                StagedRowStatus.INVALID -> skipped++
                StagedRowStatus.DUPLICATE_EXISTING -> {
                    if (!updateDuplicates || c.existingId == null) {
                        skipped++
                    } else {
                        val existing = commercialDao.getPartyById(companyId, c.existingId)
                        if (existing != null) {
                            commercialDao.insertParty(
                                existing.copy(
                                    nameAr = c.nameAr,
                                    nameEn = c.nameEn,
                                    phone = c.phone.ifBlank { existing.phone },
                                    taxNumber = c.taxNumber.ifBlank { existing.taxNumber },
                                    creditLimitMinor = c.creditLimitMinor,
                                    priceTierCode = c.priceTierCode
                                )
                            )
                            updated++
                        } else skipped++
                    }
                }
                StagedRowStatus.VALID_NEW -> {
                    val ledgerAcc = if (c.partyType == "supplier") apAccId else arAccId
                    commercialDao.insertParty(
                        PartyEntity(
                            id = "pty-${companyId.take(6)}-${UUID.randomUUID().toString().take(8)}",
                            companyId = companyId,
                            partyType = c.partyType,
                            code = c.code,
                            nameAr = c.nameAr,
                            nameEn = c.nameEn,
                            taxNumber = c.taxNumber,
                            phone = c.phone,
                            email = "",
                            address = "",
                            currencyCode = c.currencyCode,
                            creditLimitMinor = c.creditLimitMinor,
                            ledgerAccountId = ledgerAcc,
                            priceTierCode = c.priceTierCode,
                            isArchived = false
                        )
                    )
                    inserted++
                }
            }
        }

        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "import_parties",
                entityTable = "parties",
                entityId = companyId,
                summary = "Imported parties: inserted=$inserted, updated=$updated, skipped=$skipped",
                createdAt = Instant.now().toString()
            )
        )
        ImportCommitSummary(inserted, updated, skipped)
    }
}
