package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BankReconciliationEntity
import com.example.data.local.entity.DepreciationRunEntity
import com.example.data.local.entity.FifoLayerEntity
import com.example.data.local.entity.FixedAssetEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.model.DepreciationMethod
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.OverpaymentPolicy
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PaymentSplitCommand
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.SaveInvoiceDraftCommand
import com.example.domain.model.ValuationMethod
import com.example.domain.model.VoucherAllocationMode
import com.example.domain.model.VoucherType
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import java.math.BigInteger
import java.time.Instant
import java.util.UUID

class CommercialRepository(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository,
    private val sequenceRepo: DocumentSequenceRepository = DocumentSequenceRepository(db)
) {
    private val commercialDao = db.commercialDao()
    private val v6Dao = db.commercialV6Dao()
    private val ledgerDao = db.ledgerDao()

    fun observeTaxRates(companyId: String): Flow<List<TaxRateEntity>> = commercialDao.observeTaxRates(companyId)
    fun observeParties(companyId: String): Flow<List<PartyEntity>> = commercialDao.observeParties(companyId)
    fun observeWarehouses(companyId: String): Flow<List<WarehouseEntity>> = commercialDao.observeWarehouses(companyId)
    fun observeInventoryItems(companyId: String): Flow<List<InventoryItemEntity>> = commercialDao.observeInventoryItems(companyId)
    fun observeWarehouseStocks(companyId: String): Flow<List<WarehouseStockEntity>> = commercialDao.observeWarehouseStocks(companyId)
    fun observeStockMovements(companyId: String): Flow<List<StockMovementEntity>> = commercialDao.observeStockMovements(companyId)
    fun observeInvoices(companyId: String): Flow<List<InvoiceEntity>> = commercialDao.observeInvoices(companyId)
    fun observeInvoiceLines(companyId: String): Flow<List<InvoiceLineEntity>> = commercialDao.observeInvoiceLines(companyId)
    fun observeTreasuryAccounts(companyId: String): Flow<List<TreasuryAccountEntity>> = commercialDao.observeTreasuryAccounts(companyId)
    fun observeVouchers(companyId: String): Flow<List<VoucherEntity>> = commercialDao.observeVouchers(companyId)
    fun observeBankReconciliations(companyId: String): Flow<List<BankReconciliationEntity>> = commercialDao.observeBankReconciliations(companyId)
    fun observeFixedAssets(companyId: String): Flow<List<FixedAssetEntity>> = commercialDao.observeFixedAssets(companyId)
    fun observeDepreciationRuns(companyId: String): Flow<List<DepreciationRunEntity>> = commercialDao.observeDepreciationRuns(companyId)

    suspend fun createParty(
        companyId: String,
        partyType: PartyType,
        code: String,
        nameAr: String,
        nameEn: String,
        taxNumber: String,
        phone: String,
        email: String,
        address: String,
        currencyCode: String,
        creditLimitMinor: Long,
        ledgerAccountId: String,
        actorUserId: String
    ): PartyEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(
                MizanPermission.COMMERCIAL_INVOICE,
                MizanPermission.COMMERCIAL_ORDER,
                MizanPermission.LEDGER_POST
            )
        )
        if (code.isBlank() || nameAr.isBlank()) {
            throw LedgerConstraintException("23514", "Party code and name are required.")
        }
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, ledgerAccountId, "party control account")
        val entity = PartyEntity(
            id = "pty-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            partyType = partyType.dbValue,
            code = code.trim().uppercase(),
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            taxNumber = taxNumber.trim(),
            phone = phone.trim(),
            email = email.trim(),
            address = address.trim(),
            currencyCode = currencyCode,
            creditLimitMinor = creditLimitMinor,
            ledgerAccountId = ledgerAccountId
        )
        commercialDao.insertParty(entity)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_party",
                entityTable = "parties",
                entityId = entity.id,
                summary = "${entity.code} — ${entity.nameAr} (${entity.partyType})",
                createdAt = Instant.now().toString()
            )
        )
        entity
    }

    suspend fun createInventoryItem(
        companyId: String,
        sku: String,
        barcode: String,
        nameAr: String,
        nameEn: String,
        categoryAr: String,
        unitAr: String,
        valuationMethod: ValuationMethod,
        currencyCode: String,
        salePriceMinor: Long,
        initialCostMinor: Long,
        reorderLevelScaled: Long,
        inventoryAccountId: String,
        cogsAccountId: String,
        revenueAccountId: String,
        actorUserId: String
    ): InventoryItemEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        if (sku.isBlank() || nameAr.isBlank()) {
            throw LedgerConstraintException("23514", "Item SKU and name are required.")
        }
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, inventoryAccountId, "item inventory account")
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, cogsAccountId, "item COGS account")
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, revenueAccountId, "item revenue account")
        val entity = InventoryItemEntity(
            id = "itm-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            sku = sku.trim().uppercase(),
            barcode = barcode.trim(),
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            categoryAr = categoryAr.trim().ifEmpty { "عام" },
            unitAr = unitAr.trim().ifEmpty { "وحدة" },
            valuationMethod = valuationMethod.dbValue,
            currencyCode = currencyCode,
            salePriceMinor = salePriceMinor,
            weightedAvgCostMinor = initialCostMinor,
            qtyOnHandScaled = 0L,
            reorderLevelScaled = reorderLevelScaled,
            inventoryAccountId = inventoryAccountId,
            cogsAccountId = cogsAccountId,
            revenueAccountId = revenueAccountId
        )
        commercialDao.insertInventoryItem(entity)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_inventory_item",
                entityTable = "inventory_items",
                entityId = entity.id,
                summary = "${entity.sku} — ${entity.nameAr}",
                createdAt = Instant.now().toString()
            )
        )
        entity
    }

    fun observePaymentAllocations(companyId: String): Flow<List<PaymentAllocationEntity>> =
        v6Dao.observePaymentAllocations(companyId)

    fun observeVoucherLines(companyId: String): Flow<List<VoucherLineEntity>> =
        v6Dao.observeVoucherLines(companyId)

    /**
     * Saves or updates an editable multi-line invoice draft without touching the general ledger or inventory.
     */
    suspend fun saveInvoiceDraft(command: SaveInvoiceDraftCommand): InvoiceEntity = db.withTransaction {
        ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.COMMERCIAL_INVOICE
        )
        if (command.lines.isEmpty()) {
            throw LedgerConstraintException("23514", "Invoice draft requires at least one line item.")
        }
        val normalizedRate = MoneyEngine.normalizeExchangeRate(command.exchangeRate)
        val existingDraft = command.draftId?.let { v6Dao.getInvoiceById(command.companyId, it) }
        if (existingDraft != null && existingDraft.status != "draft") {
            throw LedgerConstraintException("42501", "Only draft invoices can be edited.")
        }
        val draftId = existingDraft?.id ?: "inv-drf-${command.companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val draftNumber = existingDraft?.invoiceNumber ?: "DRAFT-${UUID.randomUUID().toString().take(6).uppercase()}"
        val nowIso = Instant.now().toString()

        var subtotalMinor = 0L
        var totalDiscountMinor = 0L
        var totalTaxMinor = 0L
        var totalLineChargesMinor = 0L
        val builtLines = command.lines.mapIndexed { idx, l ->
            if (l.qtyScaled <= 0L) throw LedgerConstraintException("23514", "Line ${idx + 1}: quantity must be > 0.")
            if (l.freeQtyScaled < 0L) throw LedgerConstraintException("23514", "Line ${idx + 1}: free quantity cannot be negative.")
            if (l.unitPriceMinor < 0L) throw LedgerConstraintException("23514", "Line ${idx + 1}: unit price cannot be negative.")
            if (l.lineChargeMinor < 0L) throw LedgerConstraintException("23514", "Line ${idx + 1}: line charge cannot be negative.")
            l.warehouseId?.takeIf { it.isNotBlank() }?.let { whId ->
                val wh = commercialDao.getWarehouseById(command.companyId, whId)
                    ?: throw LedgerConstraintException("23503", "Line ${idx + 1}: warehouse '$whId' not found.")
                WarehouseManagementRules.ensureWarehouseActiveForPosting(wh, "invoice draft")
            }
            val gross = MoneyEngine.computeLineGrossMinor(l.qtyScaled, l.unitPriceMinor)
            val taxable = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(l.discountMinor))
            if (taxable < 0L) throw LedgerConstraintException("23514", "Line ${idx + 1}: discount cannot exceed line gross.")
            val tax = MoneyEngine.computeTaxMinor(taxable, l.taxRateBps)
            val lineTotal = MoneyEngine.safeAdd(MoneyEngine.safeAdd(taxable, tax), l.lineChargeMinor)
            subtotalMinor = MoneyEngine.safeAdd(subtotalMinor, gross)
            totalDiscountMinor = MoneyEngine.safeAdd(totalDiscountMinor, l.discountMinor)
            totalTaxMinor = MoneyEngine.safeAdd(totalTaxMinor, tax)
            totalLineChargesMinor = MoneyEngine.safeAdd(totalLineChargesMinor, l.lineChargeMinor)
            InvoiceLineEntity(
                id = "$draftId-l${idx + 1}",
                companyId = command.companyId,
                invoiceId = draftId,
                lineNo = idx + 1,
                itemId = l.itemId,
                warehouseId = l.warehouseId,
                description = l.description.trim(),
                qtyScaled = l.qtyScaled,
                unitPriceMinor = l.unitPriceMinor,
                discountMinor = l.discountMinor,
                taxRateBps = l.taxRateBps,
                taxMinor = tax,
                lineTotalMinor = lineTotal,
                freeQtyScaled = l.freeQtyScaled,
                taxRateId = l.taxRateId,
                taxAccountId = l.taxAccountId,
                revenueAccountId = l.revenueAccountId,
                inventoryAccountId = l.inventoryAccountId,
                lineChargeMinor = l.lineChargeMinor,
                originalInvoiceLineId = l.originalInvoiceLineId
            )
        }
        val netSubtotal = MoneyEngine.safeAdd(subtotalMinor, MoneyEngine.safeNegate(totalDiscountMinor))
        val grandTotal = MoneyEngine.safeAdd(
            MoneyEngine.safeAdd(netSubtotal, totalTaxMinor),
            MoneyEngine.safeAdd(totalLineChargesMinor, command.additionalChargesMinor)
        )
        val draftEntity = InvoiceEntity(
            id = draftId,
            companyId = command.companyId,
            invoiceType = command.invoiceType.dbValue,
            invoiceNumber = draftNumber,
            partyId = command.partyId,
            fiscalPeriodId = command.fiscalPeriodId,
            issueDate = command.issueDate,
            dueDate = command.dueDate,
            currencyCode = command.currencyCode,
            exchangeRate = normalizedRate,
            paymentMethod = command.paymentMethod.dbValue,
            subtotalMinor = subtotalMinor,
            discountMinor = totalDiscountMinor,
            taxMinor = totalTaxMinor,
            totalMinor = grandTotal,
            paidMinor = 0L,
            status = "draft",
            journalEntryId = null,
            idempotencyKey = "draft-$draftId",
            requestHash = "",
            notes = command.notes.trim(),
            createdAt = existingDraft?.createdAt ?: nowIso,
            branchId = command.branchId,
            originalInvoiceId = command.originalInvoiceId,
            additionalChargesMinor = command.additionalChargesMinor,
            chargesAccountId = command.chargesAccountId
        )
        if (existingDraft != null) {
            v6Dao.deleteInvoiceLines(command.companyId, draftId)
            commercialDao.updateInvoice(draftEntity)
        } else {
            commercialDao.insertInvoice(draftEntity)
        }
        commercialDao.insertInvoiceLines(builtLines)
        draftEntity
    }

    suspend fun deleteInvoiceDraft(
        companyId: String,
        draftId: String,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.COMMERCIAL_INVOICE
        )
        val existing = v6Dao.getInvoiceById(companyId, draftId)
            ?: throw LedgerConstraintException("23503", "Invoice draft not found.")
        if (existing.status != "draft") {
            throw LedgerConstraintException("42501", "Posted invoices cannot be deleted; use a return or reversal.")
        }
        v6Dao.deleteInvoiceLines(companyId, draftId)
        v6Dao.deleteDraftInvoice(companyId, draftId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_invoice_draft",
                entityTable = "invoices",
                entityId = draftId,
                summary = "Deleted draft ${existing.invoiceNumber}",
                createdAt = Instant.now().toString()
            )
        )
    }

    /**
     * Posts a commercial invoice (Sales, Purchase, Return, or Quote) atomically:
     * - Atomic document numbering via `document_counters` (branch/device safe)
     * - Multi-line per-line revenue/inventory/tax/charges accounting (zero `firstItem` shortcuts)
     * - Exact `freeQtyScaled` accounting & inventory separation
     * - Original invoice remaining quantity & value validation for returns
     * - Mixed & partial payments (`payment_allocations`) + strict `OverpaymentPolicy` enforcement
     */
    suspend fun postInvoice(command: PostInvoiceCommand): InvoiceEntity = db.withTransaction {
        postInvoiceInternal(command)
    }

    /**
     * Internal transaction-aware invoice posting kernel. Must be invoked inside a Room transaction.
     */
    internal suspend fun postInvoiceInternal(command: PostInvoiceCommand): InvoiceEntity {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.COMMERCIAL_INVOICE
        )
        val cleanIdemKey = OperationRequestHashGuard.requireValidIdempotencyKey("postInvoice", command.idempotencyKey)
        val normalizedRate = MoneyEngine.normalizeExchangeRate(command.exchangeRate)
        val requestHash = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "invoice",
            companyId = command.companyId,
            headerFields = listOf(
                command.invoiceType.dbValue,
                command.partyId,
                command.fiscalPeriodId,
                command.issueDate,
                command.dueDate,
                command.currencyCode.uppercase(),
                normalizedRate,
                command.paymentMethod.dbValue,
                command.settlementAccountId.orEmpty(),
                command.branchId.orEmpty(),
                command.originalInvoiceId.orEmpty(),
                command.additionalChargesMinor.toString(),
                command.overpaymentPolicy.dbValue,
                command.notes
            ),
            lineTokens = command.lines.map { l ->
                "${l.itemId.orEmpty()}|${l.warehouseId.orEmpty()}|${l.description.trim()}|${l.qtyScaled}|${l.freeQtyScaled}|${l.unitPriceMinor}|${l.discountMinor}|${l.taxRateBps}|${l.lineChargeMinor}"
            }
        )
        val existing = commercialDao.getInvoiceByKey(command.companyId, cleanIdemKey)
        if (existing != null) {
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "postInvoice",
                idempotencyKey = cleanIdemKey,
                existingHash = existing.requestHash,
                incomingHash = requestHash
            )
            return existing
        }

        if (command.lines.isEmpty()) {
            throw LedgerConstraintException("23514", "Invoice requires at least one line item.")
        }
        if (command.additionalChargesMinor < 0L) {
            throw LedgerConstraintException("23514", "Additional charges cannot be negative.")
        }
        val party = commercialDao.getPartyById(command.companyId, command.partyId)
            ?: throw LedgerConstraintException("23503", "Customer/Supplier party not found.")
        val taxRates = commercialDao.getTaxRates(command.companyId)
        val fallbackVatAccountId = taxRates.firstOrNull { it.taxAccountId != null }?.taxAccountId
            ?: db.enterpriseDao().getActivePostingMap(command.companyId, PostingMapKeys.VAT_PAYABLE)?.accountId

        val docPrefix = when (command.invoiceType) {
            InvoiceType.SALES -> "INV"
            InvoiceType.SALES_RETURN -> "SRT"
            InvoiceType.PURCHASE -> "PINV"
            InvoiceType.PURCHASE_RETURN -> "PRT"
            InvoiceType.QUOTE -> "QT"
        }
        val invoiceNumber = sequenceRepo.nextDocumentNumber(
            companyId = command.companyId,
            branchId = command.branchId,
            docType = docPrefix,
            documentDate = command.issueDate
        )
        val invoiceId = "inv-${command.companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()

        var subtotalMinor = 0L
        var totalDiscountMinor = 0L
        var totalTaxMinor = 0L
        var totalLineChargesMinor = 0L
        val builtLines = mutableListOf<InvoiceLineEntity>()
        val lineItemsByLineNo = mutableMapOf<Int, InventoryItemEntity>()

        command.lines.forEachIndexed { idx, l ->
            if (l.qtyScaled <= 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: quantity must be greater than zero.")
            }
            if (l.freeQtyScaled < 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: free quantity cannot be negative.")
            }
            if (l.unitPriceMinor < 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: unit price cannot be negative.")
            }
            if (l.lineChargeMinor < 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: line charge cannot be negative.")
            }
            // Free qty is strictly excluded from billed revenue/tax calculation
            val gross = MoneyEngine.computeLineGrossMinor(l.qtyScaled, l.unitPriceMinor)
            val taxable = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(l.discountMinor))
            if (taxable < 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: discount cannot exceed line gross.")
            }
            val tax = MoneyEngine.computeTaxMinor(taxable, l.taxRateBps)
            val lineTotal = MoneyEngine.safeAdd(MoneyEngine.safeAdd(taxable, tax), l.lineChargeMinor)

            val item = l.itemId?.let { commercialDao.getInventoryItemById(command.companyId, it) }
            if (item != null) lineItemsByLineNo[idx + 1] = item
            l.warehouseId?.takeIf { it.isNotBlank() }?.let { whId ->
                val wh = commercialDao.getWarehouseById(command.companyId, whId)
                    ?: throw LedgerConstraintException("23503", "Line ${idx + 1}: warehouse '$whId' not found.")
                WarehouseManagementRules.ensureWarehouseActiveForPosting(wh, "invoice posting")
            }

            val resolvedTaxRate = l.taxRateId?.let { id -> taxRates.firstOrNull { it.id == id } }
                ?: taxRates.firstOrNull { it.rateBps == l.taxRateBps && it.taxAccountId != null }
            val resolvedTaxAccId = l.taxAccountId ?: resolvedTaxRate?.taxAccountId ?: fallbackVatAccountId

            subtotalMinor = MoneyEngine.safeAdd(subtotalMinor, gross)
            totalDiscountMinor = MoneyEngine.safeAdd(totalDiscountMinor, l.discountMinor)
            totalTaxMinor = MoneyEngine.safeAdd(totalTaxMinor, tax)
            totalLineChargesMinor = MoneyEngine.safeAdd(totalLineChargesMinor, l.lineChargeMinor)

            builtLines.add(
                InvoiceLineEntity(
                    id = "$invoiceId-l${idx + 1}",
                    companyId = command.companyId,
                    invoiceId = invoiceId,
                    lineNo = idx + 1,
                    itemId = l.itemId,
                    warehouseId = l.warehouseId,
                    description = l.description.trim(),
                    qtyScaled = l.qtyScaled,
                    unitPriceMinor = l.unitPriceMinor,
                    discountMinor = l.discountMinor,
                    taxRateBps = l.taxRateBps,
                    taxMinor = tax,
                    lineTotalMinor = lineTotal,
                    freeQtyScaled = l.freeQtyScaled,
                    taxRateId = l.taxRateId ?: resolvedTaxRate?.id,
                    taxAccountId = resolvedTaxAccId,
                    revenueAccountId = l.revenueAccountId ?: item?.revenueAccountId,
                    inventoryAccountId = l.inventoryAccountId ?: item?.inventoryAccountId,
                    lineChargeMinor = l.lineChargeMinor,
                    originalInvoiceLineId = l.originalInvoiceLineId
                )
            )
        }

        val netSubtotal = MoneyEngine.safeAdd(subtotalMinor, MoneyEngine.safeNegate(totalDiscountMinor))
        val totalCharges = MoneyEngine.safeAdd(totalLineChargesMinor, command.additionalChargesMinor)
        val grandTotal = MoneyEngine.safeAdd(MoneyEngine.safeAdd(netSubtotal, totalTaxMinor), totalCharges)

        // Validate Sales/Purchase Return against Original Invoice remaining qty & value
        if ((command.invoiceType == InvoiceType.SALES_RETURN || command.invoiceType == InvoiceType.PURCHASE_RETURN) &&
            !command.originalInvoiceId.isNullOrBlank()
        ) {
            val origInvoice = v6Dao.getInvoiceById(command.companyId, command.originalInvoiceId)
                ?: throw LedgerConstraintException("23503", "Original invoice '${command.originalInvoiceId}' not found.")
            if (origInvoice.status == "draft" || origInvoice.status == "void") {
                throw LedgerConstraintException("42501", "Cannot create a return against a draft or void invoice.")
            }
            val priorReturns = v6Dao.getLinkedReturnInvoices(command.companyId, origInvoice.id)
            val priorNotes = v6Dao.getActiveNotesForInvoice(command.companyId, origInvoice.id)
            val priorValueReturned = MoneyEngine.safeAdd(
                priorReturns.fold(0L) { acc, r -> MoneyEngine.safeAdd(acc, r.totalMinor) },
                priorNotes.fold(0L) { acc, n -> MoneyEngine.safeAdd(acc, n.totalMinor) }
            )
            if (MoneyEngine.safeAdd(priorValueReturned, grandTotal) > origInvoice.totalMinor) {
                throw LedgerConstraintException(
                    "RETURN_EXCEEDS_ORIGINAL",
                    "Cumulative returns ($priorValueReturned + $grandTotal) exceed original invoice total (${origInvoice.totalMinor})."
                )
            }
            val origLines = v6Dao.getInvoiceLines(command.companyId, origInvoice.id)
            val priorReturnLines = v6Dao.getLinkedReturnLines(command.companyId, origInvoice.id)
            builtLines.forEach { retLine ->
                val matchedOrig = retLine.originalInvoiceLineId?.let { oid -> origLines.firstOrNull { it.id == oid } }
                    ?: retLine.itemId?.let { itemId -> origLines.firstOrNull { it.itemId == itemId } }
                if (matchedOrig != null) {
                    val origTotalQty = MoneyEngine.safeAdd(matchedOrig.qtyScaled, matchedOrig.freeQtyScaled)
                    val alreadyReturnedQty = priorReturnLines
                        .filter { it.originalInvoiceLineId == matchedOrig.id || (it.originalInvoiceLineId == null && matchedOrig.itemId != null && it.itemId == matchedOrig.itemId) }
                        .fold(0L) { acc, l -> MoneyEngine.safeAdd(acc, MoneyEngine.safeAdd(l.qtyScaled, l.freeQtyScaled)) }
                    val reqReturnQty = MoneyEngine.safeAdd(retLine.qtyScaled, retLine.freeQtyScaled)
                    if (MoneyEngine.safeAdd(alreadyReturnedQty, reqReturnQty) > origTotalQty) {
                        throw LedgerConstraintException(
                            "RETURN_QTY_EXCEEDS_ORIGINAL",
                            "Return quantity exceeds remaining quantity on original invoice line '${matchedOrig.description}'."
                        )
                    }
                }
            }
        }

        // Compute mixed/partial payment allocations & enforce approved OverpaymentPolicy
        val effectiveSplits = if (command.paymentSplits.isNotEmpty()) {
            command.paymentSplits
        } else {
            when (command.paymentMethod) {
                PaymentMethod.CREDIT -> listOf(
                    PaymentSplitCommand(
                        method = PaymentMethod.CREDIT,
                        amountMinor = grandTotal,
                        tenderedMinor = 0L,
                        ledgerAccountId = party.ledgerAccountId
                    )
                )
                PaymentMethod.CASH, PaymentMethod.BANK -> listOf(
                    PaymentSplitCommand(
                        method = command.paymentMethod,
                        amountMinor = grandTotal,
                        tenderedMinor = grandTotal,
                        ledgerAccountId = command.settlementAccountId ?: party.ledgerAccountId
                    )
                )
            }
        }

        var paidMinor = 0L
        var creditPortionMinor = 0L
        var changeGivenMinor = 0L
        var advanceCreditMinor = 0L
        val resolvedAllocations = mutableListOf<PaymentAllocationEntity>()
        val settlementPostings = mutableListOf<Pair<String, Long>>() // accountId -> positive minor amount

        if (command.invoiceType != InvoiceType.QUOTE && grandTotal > 0L) {
            val nonCreditSplits = effectiveSplits.filter { it.method != PaymentMethod.CREDIT }
            val explicitCreditSplits = effectiveSplits.filter { it.method == PaymentMethod.CREDIT }

            if (command.allowCashChange) {
                // POS Cash Overpayment Policy: apply Card/Bank first, then Cash up to remaining; excess Cash is Change (never posted to cashbox!)
                var remainingDue = grandTotal
                val cardBankSplits = nonCreditSplits.filter { it.method == PaymentMethod.BANK || it.isCard }
                val cashSplits = nonCreditSplits.filter { it.method == PaymentMethod.CASH && !it.isCard }

                cardBankSplits.forEach { sp ->
                    if (sp.amountMinor < 0L) throw LedgerConstraintException("23514", "Payment split amount cannot be negative.")
                    if (sp.amountMinor > 0L) {
                        val applied = minOf(sp.amountMinor, remainingDue)
                        if (sp.amountMinor > remainingDue && command.overpaymentPolicy == OverpaymentPolicy.REJECT) {
                            throw LedgerConstraintException("OVERPAYMENT_REQUIRES_CHOICE", "Card/bank payment exceeds invoice total.")
                        }
                        if (applied > 0L) {
                            val accId = sp.ledgerAccountId ?: command.settlementAccountId ?: party.ledgerAccountId
                            settlementPostings.add(accId to applied)
                            paidMinor = MoneyEngine.safeAdd(paidMinor, applied)
                            remainingDue = MoneyEngine.safeAdd(remainingDue, MoneyEngine.safeNegate(applied))
                            resolvedAllocations.add(
                                PaymentAllocationEntity(
                                    id = "pal-${UUID.randomUUID().toString().take(8)}",
                                    companyId = command.companyId,
                                    branchId = command.branchId,
                                    sourceType = if (command.cashSessionId != null) "pos_checkout" else "invoice_checkout",
                                    sourceId = invoiceId,
                                    invoiceId = invoiceId,
                                    cashSessionId = command.cashSessionId,
                                    partyId = party.id,
                                    paymentMethod = if (sp.isCard) "card" else "bank",
                                    treasuryAccountId = sp.treasuryAccountId,
                                    ledgerAccountId = accId,
                                    currencyCode = command.currencyCode,
                                    exchangeRate = normalizedRate,
                                    amountMinor = applied,
                                    tenderedMinor = sp.tenderedMinor,
                                    changeMinor = 0L,
                                    isAdvance = false,
                                    createdAt = nowIso
                                )
                            )
                        }
                    }
                }
                cashSplits.forEach { sp ->
                    val tendered = maxOf(sp.tenderedMinor, sp.amountMinor)
                    if (tendered < 0L) throw LedgerConstraintException("23514", "Cash tendered cannot be negative.")
                    if (tendered > 0L) {
                        val applied = minOf(tendered, remainingDue)
                        val change = MoneyEngine.safeAdd(tendered, MoneyEngine.safeNegate(applied))
                        changeGivenMinor = MoneyEngine.safeAdd(changeGivenMinor, change)
                        if (applied > 0L) {
                            val accId = sp.ledgerAccountId ?: command.settlementAccountId ?: party.ledgerAccountId
                            settlementPostings.add(accId to applied)
                            paidMinor = MoneyEngine.safeAdd(paidMinor, applied)
                            remainingDue = MoneyEngine.safeAdd(remainingDue, MoneyEngine.safeNegate(applied))
                            resolvedAllocations.add(
                                PaymentAllocationEntity(
                                    id = "pal-${UUID.randomUUID().toString().take(8)}",
                                    companyId = command.companyId,
                                    branchId = command.branchId,
                                    sourceType = if (command.cashSessionId != null) "pos_checkout" else "invoice_checkout",
                                    sourceId = invoiceId,
                                    invoiceId = invoiceId,
                                    cashSessionId = command.cashSessionId,
                                    partyId = party.id,
                                    paymentMethod = "cash",
                                    treasuryAccountId = sp.treasuryAccountId,
                                    ledgerAccountId = accId,
                                    currencyCode = command.currencyCode,
                                    exchangeRate = normalizedRate,
                                    amountMinor = applied,
                                    tenderedMinor = tendered,
                                    changeMinor = change,
                                    isAdvance = false,
                                    createdAt = nowIso
                                )
                            )
                        }
                    }
                }
                creditPortionMinor = remainingDue
                if (creditPortionMinor > 0L) {
                    settlementPostings.add(party.ledgerAccountId to creditPortionMinor)
                    resolvedAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = if (command.cashSessionId != null) "pos_checkout" else "invoice_checkout",
                            sourceId = invoiceId,
                            invoiceId = invoiceId,
                            cashSessionId = command.cashSessionId,
                            partyId = party.id,
                            paymentMethod = "credit",
                            treasuryAccountId = null,
                            ledgerAccountId = party.ledgerAccountId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = creditPortionMinor,
                            tenderedMinor = 0L,
                            changeMinor = 0L,
                            isAdvance = false,
                            createdAt = nowIso
                        )
                    )
                }
            } else {
                // Standard Commercial Invoice Payment Policy
                val totalImmediate = nonCreditSplits.fold(0L) { acc, sp ->
                    if (sp.amountMinor < 0L) throw LedgerConstraintException("23514", "Payment split cannot be negative.")
                    MoneyEngine.safeAdd(acc, sp.amountMinor)
                }
                if (totalImmediate > grandTotal) {
                    if (command.overpaymentPolicy == OverpaymentPolicy.REJECT) {
                        throw LedgerConstraintException(
                            "OVERPAYMENT_REQUIRES_CHOICE",
                            "Paid amount ($totalImmediate) exceeds invoice total ($grandTotal). Select RECORD_AS_ADVANCE or reduce payment."
                        )
                    }
                    advanceCreditMinor = MoneyEngine.safeAdd(totalImmediate, MoneyEngine.safeNegate(grandTotal))
                    paidMinor = grandTotal
                    creditPortionMinor = 0L
                } else {
                    paidMinor = totalImmediate
                    creditPortionMinor = MoneyEngine.safeAdd(grandTotal, MoneyEngine.safeNegate(totalImmediate))
                }

                nonCreditSplits.filter { it.amountMinor > 0L }.forEach { sp ->
                    val accId = sp.ledgerAccountId ?: command.settlementAccountId ?: party.ledgerAccountId
                    settlementPostings.add(accId to sp.amountMinor)
                    resolvedAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = "invoice_checkout",
                            sourceId = invoiceId,
                            invoiceId = invoiceId,
                            partyId = party.id,
                            paymentMethod = if (sp.isCard) "card" else sp.method.dbValue,
                            treasuryAccountId = sp.treasuryAccountId,
                            ledgerAccountId = accId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = sp.amountMinor,
                            tenderedMinor = sp.tenderedMinor,
                            changeMinor = 0L,
                            isAdvance = false,
                            createdAt = nowIso
                        )
                    )
                }
                if (creditPortionMinor > 0L && (explicitCreditSplits.isNotEmpty() || totalImmediate < grandTotal)) {
                    settlementPostings.add(party.ledgerAccountId to creditPortionMinor)
                    resolvedAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = "invoice_checkout",
                            sourceId = invoiceId,
                            invoiceId = invoiceId,
                            partyId = party.id,
                            paymentMethod = "credit",
                            treasuryAccountId = null,
                            ledgerAccountId = party.ledgerAccountId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = creditPortionMinor,
                            tenderedMinor = 0L,
                            changeMinor = 0L,
                            isAdvance = false,
                            createdAt = nowIso
                        )
                    )
                }
                if (advanceCreditMinor > 0L) {
                    val advAccId = resolveAdvanceAccountId(command.companyId, command.invoiceType, command.currencyCode)
                    resolvedAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = "invoice_checkout",
                            sourceId = invoiceId,
                            invoiceId = invoiceId,
                            partyId = party.id,
                            paymentMethod = "advance_credit",
                            treasuryAccountId = null,
                            ledgerAccountId = advAccId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = advanceCreditMinor,
                            tenderedMinor = 0L,
                            changeMinor = 0L,
                            isAdvance = true,
                            createdAt = nowIso
                        )
                    )
                }
            }
        }

        // Credit Limit check applies strictly to unpaid credit portion on Sales
        if (command.invoiceType == InvoiceType.SALES && creditPortionMinor > 0L && party.creditLimitMinor > 0L) {
            val openBalance = commercialDao.getInvoices(command.companyId)
                .filter { it.partyId == party.id && it.invoiceType == InvoiceType.SALES.dbValue && it.status != "draft" && it.totalMinor > it.paidMinor }
                .fold(0L) { s, inv -> MoneyEngine.safeAdd(s, inv.totalMinor - inv.paidMinor) }
            if (MoneyEngine.safeAdd(openBalance, creditPortionMinor) > party.creditLimitMinor) {
                throw LedgerConstraintException(
                    "CREDIT_LIMIT_EXCEEDED",
                    "Customer '${party.nameAr}' credit limit exceeded."
                )
            }
        }

        var journalEntryId: String? = null
        val journalLines = mutableListOf<PostingDraftLine>()

        if (command.invoiceType != InvoiceType.QUOTE && grandTotal > 0L) {
            var cachedRevenueAcc: String? = null
            var cachedInventoryAcc: String? = null
            var cachedChargesAcc: String? = null

            suspend fun requireDefaultRevenueAccount(): String {
                return cachedRevenueAcc ?: ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
                    db = db,
                    companyId = command.companyId,
                    mapKey = PostingMapKeys.SALES_REVENUE,
                    expectedCurrencyCode = command.currencyCode
                ).also { cachedRevenueAcc = it }
            }

            suspend fun requireDefaultInventoryAccount(): String {
                return cachedInventoryAcc ?: ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
                    db = db,
                    companyId = command.companyId,
                    mapKey = PostingMapKeys.INVENTORY_ASSET,
                    expectedCurrencyCode = command.currencyCode
                ).also { cachedInventoryAcc = it }
            }

            suspend fun requireChargesAccount(): String {
                return cachedChargesAcc ?: run {
                    val explicit = command.chargesAccountId?.takeIf { it.isNotBlank() }
                    if (explicit != null) {
                        ActorAuthorizationGuard.verifyPostableAccount(
                            db = db,
                            companyId = command.companyId,
                            accountId = explicit,
                            label = "invoice charges account",
                            expectedCurrencyCode = command.currencyCode
                        ).id
                    } else {
                        ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
                            db = db,
                            companyId = command.companyId,
                            mapKey = PostingMapKeys.FREIGHT_AND_CHARGES,
                            expectedCurrencyCode = command.currencyCode
                        )
                    }
                }.also { cachedChargesAcc = it }
            }

            // Aggregate per-line revenue/inventory, per-line tax, and per-line charges (ZERO hardcoded fallbacks!)
            val primaryByAccount = linkedMapOf<String, Long>()
            val taxByAccount = linkedMapOf<String, Long>()
            val chargesByAccount = linkedMapOf<String, Long>()

            builtLines.forEach { line ->
                val gross = MoneyEngine.computeLineGrossMinor(line.qtyScaled, line.unitPriceMinor)
                val netLine = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(line.discountMinor))
                val primaryAcc = when (command.invoiceType) {
                    InvoiceType.SALES, InvoiceType.SALES_RETURN -> {
                        line.revenueAccountId?.takeIf { it.isNotBlank() }?.let {
                            ActorAuthorizationGuard.verifyPostableAccount(db, command.companyId, it, "line revenue", command.currencyCode).id
                        } ?: requireDefaultRevenueAccount()
                    }
                    InvoiceType.PURCHASE, InvoiceType.PURCHASE_RETURN -> {
                        line.inventoryAccountId?.takeIf { it.isNotBlank() }?.let {
                            ActorAuthorizationGuard.verifyPostableAccount(db, command.companyId, it, "line inventory", command.currencyCode).id
                        } ?: requireDefaultInventoryAccount()
                    }
                    InvoiceType.QUOTE -> requireDefaultRevenueAccount()
                }
                if (netLine > 0L) {
                    primaryByAccount[primaryAcc] = MoneyEngine.safeAdd(primaryByAccount[primaryAcc] ?: 0L, netLine)
                }
                if (line.taxMinor > 0L) {
                    val tAcc = line.taxAccountId ?: fallbackVatAccountId
                        ?: throw LedgerConstraintException("POSTING_MAP_MISSING", "No active tax account configured for line ${line.lineNo}.")
                    ActorAuthorizationGuard.verifyPostableAccount(db, command.companyId, tAcc, "line tax", command.currencyCode)
                    taxByAccount[tAcc] = MoneyEngine.safeAdd(taxByAccount[tAcc] ?: 0L, line.taxMinor)
                }
                if (line.lineChargeMinor > 0L) {
                    val chAcc = requireChargesAccount()
                    chargesByAccount[chAcc] = MoneyEngine.safeAdd(chargesByAccount[chAcc] ?: 0L, line.lineChargeMinor)
                }
            }
            if (command.additionalChargesMinor > 0L) {
                val chAcc = requireChargesAccount()
                chargesByAccount[chAcc] = MoneyEngine.safeAdd(chargesByAccount[chAcc] ?: 0L, command.additionalChargesMinor)
            }

            // Aggregate settlement accounts cleanly
            val settlementByAccount = linkedMapOf<String, Long>()
            settlementPostings.forEach { (accId, amt) ->
                if (amt > 0L) settlementByAccount[accId] = MoneyEngine.safeAdd(settlementByAccount[accId] ?: 0L, amt)
            }
            val advAccId = if (advanceCreditMinor > 0L) {
                resolveAdvanceAccountId(command.companyId, command.invoiceType, command.currencyCode)
            } else null

            when (command.invoiceType) {
                InvoiceType.SALES -> {
                    settlementByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "$invoiceNumber — ${party.nameAr}"))
                    }
                    primaryByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "إيراد $invoiceNumber"))
                    }
                    taxByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "ضريبة $invoiceNumber"))
                    }
                    chargesByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "مصاريف إضافية $invoiceNumber"))
                    }
                    if (advanceCreditMinor > 0L && advAccId != null) {
                        journalLines.add(PostingDraftLine(advAccId, command.currencyCode, MoneyEngine.safeNegate(advanceCreditMinor), normalizedRate, "دفعة مقدمة / رصيد دائن ${party.nameAr} ($invoiceNumber)"))
                    }
                }
                InvoiceType.SALES_RETURN -> {
                    primaryByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "مرتجع مبيعات $invoiceNumber"))
                    }
                    taxByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "عكس ضريبة $invoiceNumber"))
                    }
                    chargesByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "عكس مصاريف $invoiceNumber"))
                    }
                    settlementByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "$invoiceNumber — ${party.nameAr}"))
                    }
                }
                InvoiceType.PURCHASE -> {
                    primaryByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "مشتريات $invoiceNumber"))
                    }
                    taxByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "ضريبة مشتريات $invoiceNumber"))
                    }
                    chargesByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "مصاريف مشتريات $invoiceNumber"))
                    }
                    if (advanceCreditMinor > 0L && advAccId != null) {
                        journalLines.add(PostingDraftLine(advAccId, command.currencyCode, advanceCreditMinor, normalizedRate, "دفعة مقدمة للمورد ${party.nameAr} ($invoiceNumber)"))
                    }
                    settlementByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "$invoiceNumber — ${party.nameAr}"))
                    }
                }
                InvoiceType.PURCHASE_RETURN -> {
                    settlementByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, amt, normalizedRate, "$invoiceNumber — ${party.nameAr}"))
                    }
                    primaryByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "مرتجع مشتريات $invoiceNumber"))
                    }
                    taxByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "عكس ضريبة $invoiceNumber"))
                    }
                    chargesByAccount.forEach { (accId, amt) ->
                        journalLines.add(PostingDraftLine(accId, command.currencyCode, MoneyEngine.safeNegate(amt), normalizedRate, "عكس مصاريف $invoiceNumber"))
                    }
                }
                InvoiceType.QUOTE -> Unit
            }

            // Process inventory movements & COGS (accounting for paid qty + freeQtyScaled accurately!)
            val pendingMovements = mutableListOf<StockMovementEntity>()
            builtLines.forEach { line ->
                val itemId = line.itemId ?: return@forEach
                val warehouseId = line.warehouseId ?: return@forEach
                val item = commercialDao.getInventoryItemById(command.companyId, itemId) ?: return@forEach
                val warehouse = commercialDao.getWarehouseById(command.companyId, warehouseId)
                    ?: throw LedgerConstraintException("23503", "Warehouse not found.")
                WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse, "invoice posting")
                val totalStockQty = MoneyEngine.safeAdd(line.qtyScaled, line.freeQtyScaled)

                when (command.invoiceType) {
                    InvoiceType.PURCHASE -> {
                        val grossPaid = MoneyEngine.computeLineGrossMinor(line.qtyScaled, line.unitPriceMinor)
                        val netLineCost = MoneyEngine.safeAdd(grossPaid, MoneyEngine.safeNegate(line.discountMinor))
                        val effectiveUnitCost = MoneyEngine.computeWeightedAvgUnitCost(netLineCost, totalStockQty)
                        applyInboundStock(
                            companyId = command.companyId,
                            item = item,
                            warehouseId = warehouseId,
                            qtyScaled = totalStockQty,
                            unitCostMinor = effectiveUnitCost,
                            date = command.issueDate
                        )
                        pendingMovements.add(
                            StockMovementEntity(
                                id = "mov-${UUID.randomUUID().toString().take(8)}",
                                companyId = command.companyId,
                                itemId = item.id,
                                warehouseId = warehouseId,
                                targetWarehouseId = null,
                                movementType = "purchase_in",
                                movementDate = command.issueDate,
                                qtyDeltaScaled = totalStockQty,
                                unitCostMinor = effectiveUnitCost,
                                totalCostMinor = netLineCost,
                                referenceNo = invoiceNumber,
                                journalEntryId = null,
                                idempotencyKey = "${command.idempotencyKey}-m${line.lineNo}",
                                createdAt = nowIso
                            )
                        )
                    }
                    InvoiceType.SALES -> {
                        val cogsMinor = applyOutboundStock(
                            companyId = command.companyId,
                            item = item,
                            warehouse = warehouse,
                            qtyScaled = totalStockQty
                        )
                        if (cogsMinor > 0L) {
                            journalLines.add(PostingDraftLine(item.cogsAccountId, item.currencyCode, cogsMinor, normalizedRate, "تكلفة مبيعات ${item.sku} ($invoiceNumber)"))
                            journalLines.add(PostingDraftLine(item.inventoryAccountId, item.currencyCode, MoneyEngine.safeNegate(cogsMinor), normalizedRate, "صرف مخزون ${item.sku} ($invoiceNumber)"))
                        }
                        val avgUnit = MoneyEngine.computeWeightedAvgUnitCost(cogsMinor, totalStockQty)
                        pendingMovements.add(
                            StockMovementEntity(
                                id = "mov-${UUID.randomUUID().toString().take(8)}",
                                companyId = command.companyId,
                                itemId = item.id,
                                warehouseId = warehouseId,
                                targetWarehouseId = null,
                                movementType = "sale_out",
                                movementDate = command.issueDate,
                                qtyDeltaScaled = MoneyEngine.safeNegate(totalStockQty),
                                unitCostMinor = avgUnit,
                                totalCostMinor = cogsMinor,
                                referenceNo = invoiceNumber,
                                journalEntryId = null,
                                idempotencyKey = "${command.idempotencyKey}-m${line.lineNo}",
                                createdAt = nowIso
                            )
                        )
                    }
                    InvoiceType.SALES_RETURN -> {
                        val unitCost = item.weightedAvgCostMinor
                        val totalCost = MoneyEngine.computeLineGrossMinor(totalStockQty, unitCost)
                        applyInboundStock(command.companyId, item, warehouseId, totalStockQty, unitCost, command.issueDate)
                        if (totalCost > 0L) {
                            journalLines.add(PostingDraftLine(item.inventoryAccountId, item.currencyCode, totalCost, normalizedRate, "رد مخزون ${item.sku} ($invoiceNumber)"))
                            journalLines.add(PostingDraftLine(item.cogsAccountId, item.currencyCode, MoneyEngine.safeNegate(totalCost), normalizedRate, "عكس تكلفة ${item.sku} ($invoiceNumber)"))
                        }
                        pendingMovements.add(
                            StockMovementEntity(
                                id = "mov-${UUID.randomUUID().toString().take(8)}",
                                companyId = command.companyId,
                                itemId = item.id,
                                warehouseId = warehouseId,
                                targetWarehouseId = null,
                                movementType = "sales_return_in",
                                movementDate = command.issueDate,
                                qtyDeltaScaled = totalStockQty,
                                unitCostMinor = unitCost,
                                totalCostMinor = totalCost,
                                referenceNo = invoiceNumber,
                                journalEntryId = null,
                                idempotencyKey = "${command.idempotencyKey}-m${line.lineNo}",
                                createdAt = nowIso
                            )
                        )
                    }
                    InvoiceType.PURCHASE_RETURN -> {
                        val cogsMinor = applyOutboundStock(command.companyId, item, warehouse, totalStockQty)
                        val avgUnit = MoneyEngine.computeWeightedAvgUnitCost(cogsMinor, totalStockQty)
                        pendingMovements.add(
                            StockMovementEntity(
                                id = "mov-${UUID.randomUUID().toString().take(8)}",
                                companyId = command.companyId,
                                itemId = item.id,
                                warehouseId = warehouseId,
                                targetWarehouseId = null,
                                movementType = "purchase_return_out",
                                movementDate = command.issueDate,
                                qtyDeltaScaled = MoneyEngine.safeNegate(totalStockQty),
                                unitCostMinor = avgUnit,
                                totalCostMinor = cogsMinor,
                                referenceNo = invoiceNumber,
                                journalEntryId = null,
                                idempotencyKey = "${command.idempotencyKey}-m${line.lineNo}",
                                createdAt = nowIso
                            )
                        )
                    }
                    InvoiceType.QUOTE -> Unit
                }
            }

            val posted = ledgerRepository.postJournalEntryInternal(
                PostJournalEntryCommand(
                    companyId = command.companyId,
                    fiscalPeriodId = command.fiscalPeriodId,
                    entryDate = command.issueDate,
                    description = "فاتورة $invoiceNumber — ${party.nameAr}",
                    idempotencyKey = "je-$cleanIdemKey",
                    actorUserId = verifiedActor.id,
                    lines = journalLines
                )
            )
            journalEntryId = posted.entry.id
            pendingMovements.forEach { mov ->
                commercialDao.insertStockMovement(mov.copy(journalEntryId = journalEntryId))
            }
        }

        // Remove superseded draft if posting from draft
        if (!command.draftInvoiceId.isNullOrBlank()) {
            v6Dao.deleteInvoiceLines(command.companyId, command.draftInvoiceId)
            v6Dao.deleteDraftInvoice(command.companyId, command.draftInvoiceId)
        }

        val effectivePaymentMethod = when {
            resolvedAllocations.count { it.amountMinor > 0L && !it.isAdvance } > 1 -> "mixed"
            else -> command.paymentMethod.dbValue
        }
        val status = when {
            command.invoiceType == InvoiceType.QUOTE -> "draft"
            paidMinor >= grandTotal -> "paid"
            paidMinor > 0L -> "partially_paid"
            else -> "posted"
        }

        val invoice = InvoiceEntity(
            id = invoiceId,
            companyId = command.companyId,
            invoiceType = command.invoiceType.dbValue,
            invoiceNumber = invoiceNumber,
            partyId = command.partyId,
            fiscalPeriodId = command.fiscalPeriodId,
            issueDate = command.issueDate,
            dueDate = command.dueDate,
            currencyCode = command.currencyCode,
            exchangeRate = normalizedRate,
            paymentMethod = effectivePaymentMethod,
            subtotalMinor = subtotalMinor,
            discountMinor = totalDiscountMinor,
            taxMinor = totalTaxMinor,
            totalMinor = grandTotal,
            paidMinor = paidMinor,
            status = status,
            journalEntryId = journalEntryId,
            idempotencyKey = cleanIdemKey,
            requestHash = requestHash,
            notes = command.notes.trim(),
            createdAt = nowIso,
            branchId = command.branchId,
            originalInvoiceId = command.originalInvoiceId,
            additionalChargesMinor = command.additionalChargesMinor,
            chargesAccountId = command.chargesAccountId,
            overpaymentPolicy = command.overpaymentPolicy.dbValue,
            changeGivenMinor = changeGivenMinor,
            advanceCreditMinor = advanceCreditMinor
        )
        commercialDao.insertInvoice(invoice)
        commercialDao.insertInvoiceLines(builtLines)
        if (resolvedAllocations.isNotEmpty()) {
            v6Dao.insertPaymentAllocations(resolvedAllocations)
        }
        if (!command.nearDuplicateOverrideReason.isNullOrBlank()) {
            sequenceRepo.logNearDuplicateOverride(
                companyId = command.companyId,
                actorUserId = verifiedActor.id,
                entityTable = "invoices",
                entityId = invoice.id,
                docNumber = invoice.invoiceNumber,
                reason = command.nearDuplicateOverrideReason
            )
        }
        return invoice
    }

    private suspend fun resolveAdvanceAccountId(
        companyId: String,
        invoiceType: InvoiceType,
        expectedCurrencyCode: String
    ): String {
        val mapKey = when (invoiceType) {
            InvoiceType.SALES, InvoiceType.SALES_RETURN -> PostingMapKeys.CUSTOMER_ADVANCES
            InvoiceType.PURCHASE, InvoiceType.PURCHASE_RETURN -> PostingMapKeys.SUPPLIER_ADVANCES
            InvoiceType.QUOTE -> PostingMapKeys.CUSTOMER_ADVANCES
        }
        return ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = mapKey,
            expectedCurrencyCode = expectedCurrencyCode
        )
    }

    suspend fun postStockAdjustment(
        companyId: String,
        itemId: String,
        warehouseId: String,
        fiscalPeriodId: String,
        adjustmentDate: String,
        qtyDeltaScaled: Long,
        unitCostMinor: Long,
        offsetAccountId: String,
        reason: String,
        idempotencyKey: String = "adj-${UUID.randomUUID().toString().take(8)}",
        actorUserId: String
    ): StockMovementEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        val cleanKey = OperationRequestHashGuard.requireValidIdempotencyKey("postStockAdjustment", idempotencyKey)
        val incomingHash = OperationRequestHashGuard.hashStockAdjustment(
            companyId = companyId,
            itemId = itemId,
            warehouseId = warehouseId,
            fiscalPeriodId = fiscalPeriodId,
            adjustmentDate = adjustmentDate,
            qtyDeltaScaled = qtyDeltaScaled,
            unitCostMinor = unitCostMinor,
            offsetAccountId = offsetAccountId,
            reason = reason
        )
        val existing = commercialDao.getStockMovementByKey(companyId, cleanKey)
        if (existing != null) {
            val existingJe = existing.journalEntryId?.let { ledgerDao.getJournalEntryById(companyId, it) }
            val existingPostings = existingJe?.let { ledgerDao.getPostingsForEntry(companyId, it.id) }.orEmpty()
            val expectedItem = commercialDao.getInventoryItemById(companyId, existing.itemId)
            val existingOffsetAcc = existingPostings.firstOrNull { it.accountId != expectedItem?.inventoryAccountId }?.accountId
            val existingReasonPrefix = expectedItem?.let { "تسوية مخزون (${it.sku}): " } ?: ""
            val existingReason = existingJe?.description?.removePrefix(existingReasonPrefix).orEmpty()
            val existingUnitCostForHash = if (existing.qtyDeltaScaled > 0L) {
                if (unitCostMinor == 0L && expectedItem != null && existing.unitCostMinor == expectedItem.weightedAvgCostMinor) 0L else existing.unitCostMinor
            } else {
                unitCostMinor
            }
            val existingHash = if (existing.movementType == "adjustment" && existingJe != null && existingOffsetAcc != null) {
                OperationRequestHashGuard.hashStockAdjustment(
                    companyId = companyId,
                    itemId = existing.itemId,
                    warehouseId = existing.warehouseId,
                    fiscalPeriodId = existingJe.fiscalPeriodId,
                    adjustmentDate = existing.movementDate,
                    qtyDeltaScaled = existing.qtyDeltaScaled,
                    unitCostMinor = existingUnitCostForHash,
                    offsetAccountId = existingOffsetAcc,
                    reason = if (reason.isBlank() && expectedItem != null && existingReason == expectedItem.nameAr) "" else existingReason
                )
            } else if (existing.movementType == "adjustment" && existing.journalEntryId == null) {
                OperationRequestHashGuard.hashStockAdjustment(
                    companyId = companyId,
                    itemId = existing.itemId,
                    warehouseId = existing.warehouseId,
                    fiscalPeriodId = fiscalPeriodId,
                    adjustmentDate = existing.movementDate,
                    qtyDeltaScaled = existing.qtyDeltaScaled,
                    unitCostMinor = existing.unitCostMinor,
                    offsetAccountId = offsetAccountId,
                    reason = reason
                )
            } else {
                ""
            }
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "postStockAdjustment",
                idempotencyKey = cleanKey,
                existingHash = existingHash,
                incomingHash = incomingHash
            )
            return@withTransaction existing
        }
        if (qtyDeltaScaled == 0L) {
            throw LedgerConstraintException("23514", "Adjustment quantity delta cannot be zero.")
        }
        val item = commercialDao.getInventoryItemById(companyId, itemId)
            ?: throw LedgerConstraintException("23503", "Inventory item not found.")
        val warehouse = commercialDao.getWarehouseById(companyId, warehouseId)
            ?: throw LedgerConstraintException("23503", "Warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(warehouse, "stock adjustment")
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, offsetAccountId, "stock adjustment offset", item.currencyCode)

        val totalCost: Long
        val storedUnitCost: Long
        val journalLines: List<PostingDraftLine>
        if (qtyDeltaScaled > 0L) {
            val effectiveCost = if (unitCostMinor > 0L) unitCostMinor else item.weightedAvgCostMinor
            storedUnitCost = effectiveCost
            applyInboundStock(companyId, item, warehouseId, qtyDeltaScaled, effectiveCost, adjustmentDate)
            totalCost = MoneyEngine.computeLineGrossMinor(qtyDeltaScaled, effectiveCost)
            journalLines = listOf(
                PostingDraftLine(item.inventoryAccountId, item.currencyCode, totalCost, "1.000000", "تسوية زيادة مخزون ${item.sku}"),
                PostingDraftLine(offsetAccountId, item.currencyCode, MoneyEngine.safeNegate(totalCost), "1.000000", reason)
            )
        } else {
            val absQty = MoneyEngine.safeNegate(qtyDeltaScaled)
            totalCost = applyOutboundStock(companyId, item, warehouse, absQty)
            storedUnitCost = MoneyEngine.computeWeightedAvgUnitCost(totalCost, absQty)
            journalLines = listOf(
                PostingDraftLine(offsetAccountId, item.currencyCode, totalCost, "1.000000", reason),
                PostingDraftLine(item.inventoryAccountId, item.currencyCode, MoneyEngine.safeNegate(totalCost), "1.000000", "تسوية نقص مخزون ${item.sku}")
            )
        }

        val entryId = if (totalCost > 0L) {
            ledgerRepository.postJournalEntryInternal(
                PostJournalEntryCommand(
                    companyId = companyId,
                    fiscalPeriodId = fiscalPeriodId,
                    entryDate = adjustmentDate,
                    description = "تسوية مخزون (${item.sku}): ${reason.ifBlank { item.nameAr }}",
                    idempotencyKey = "je-$cleanKey",
                    actorUserId = verifiedActor.id,
                    lines = journalLines
                )
            ).entry.id
        } else null

        val nowIso = Instant.now().toString()
        val movement = StockMovementEntity(
            id = "mov-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            itemId = item.id,
            warehouseId = warehouseId,
            targetWarehouseId = null,
            movementType = "adjustment",
            movementDate = adjustmentDate,
            qtyDeltaScaled = qtyDeltaScaled,
            unitCostMinor = storedUnitCost,
            totalCostMinor = totalCost,
            referenceNo = "ADJ-${UUID.randomUUID().toString().take(4).uppercase()}",
            journalEntryId = entryId,
            idempotencyKey = cleanKey,
            createdAt = nowIso
        )
        commercialDao.insertStockMovement(movement)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "stock_adjustment",
                entityTable = "stock_movements",
                entityId = movement.id,
                summary = "${item.sku} delta=$qtyDeltaScaled hash=${incomingHash.take(12)}",
                idempotencyKey = cleanKey,
                createdAt = nowIso
            )
        )
        movement
    }

    suspend fun transferInventory(
        companyId: String,
        itemId: String,
        fromWarehouseId: String,
        toWarehouseId: String,
        transferDate: String,
        qtyScaled: Long,
        idempotencyKey: String = "trf-${UUID.randomUUID().toString().take(8)}",
        actorUserId: String
    ): StockMovementEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        val cleanKey = OperationRequestHashGuard.requireValidIdempotencyKey("transferInventory", idempotencyKey)
        val incomingHash = OperationRequestHashGuard.hashInventoryTransfer(
            companyId = companyId,
            itemId = itemId,
            fromWarehouseId = fromWarehouseId,
            toWarehouseId = toWarehouseId,
            transferDate = transferDate,
            qtyScaled = qtyScaled
        )
        val existing = commercialDao.getStockMovementByKey(companyId, cleanKey)
        if (existing != null) {
            val existingHash = if (existing.movementType == "transfer") {
                OperationRequestHashGuard.hashInventoryTransfer(
                    companyId = companyId,
                    itemId = existing.itemId,
                    fromWarehouseId = existing.warehouseId,
                    toWarehouseId = existing.targetWarehouseId.orEmpty(),
                    transferDate = existing.movementDate,
                    qtyScaled = existing.qtyDeltaScaled
                )
            } else {
                ""
            }
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "transferInventory",
                idempotencyKey = cleanKey,
                existingHash = existingHash,
                incomingHash = incomingHash
            )
            return@withTransaction existing
        }
        if (fromWarehouseId == toWarehouseId) {
            throw LedgerConstraintException("23514", "Source and destination warehouses must differ.")
        }
        if (qtyScaled <= 0L) {
            throw LedgerConstraintException("23514", "Transfer quantity must be positive.")
        }
        val item = commercialDao.getInventoryItemById(companyId, itemId)
            ?: throw LedgerConstraintException("23503", "Inventory item not found.")
        val fromWh = commercialDao.getWarehouseById(companyId, fromWarehouseId)
            ?: throw LedgerConstraintException("23503", "Source warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(fromWh, "stock transfer (source)")
        val toWh = commercialDao.getWarehouseById(companyId, toWarehouseId)
            ?: throw LedgerConstraintException("23503", "Target warehouse not found.")
        WarehouseManagementRules.ensureWarehouseActiveForPosting(toWh, "stock transfer (destination)")

        val transferredCost = applyOutboundStock(companyId, item, fromWh, qtyScaled)
        val unitCost = MoneyEngine.computeWeightedAvgUnitCost(transferredCost, qtyScaled)
        val reloaded = commercialDao.getInventoryItemById(companyId, itemId)!!
        applyInboundStock(companyId, reloaded, toWarehouseId, qtyScaled, unitCost, transferDate)

        val nowIso = Instant.now().toString()
        val movement = StockMovementEntity(
            id = "mov-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            itemId = item.id,
            warehouseId = fromWarehouseId,
            targetWarehouseId = toWarehouseId,
            movementType = "transfer",
            movementDate = transferDate,
            qtyDeltaScaled = qtyScaled,
            unitCostMinor = unitCost,
            totalCostMinor = transferredCost,
            referenceNo = "TRF-${UUID.randomUUID().toString().take(4).uppercase()}",
            journalEntryId = null,
            idempotencyKey = cleanKey,
            createdAt = nowIso
        )
        commercialDao.insertStockMovement(movement)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "inventory_transfer",
                entityTable = "stock_movements",
                entityId = movement.id,
                summary = "${item.sku} $fromWarehouseId->$toWarehouseId qty=$qtyScaled hash=${incomingHash.take(12)}",
                idempotencyKey = cleanKey,
                createdAt = nowIso
            )
        )
        movement
    }

    suspend fun postVoucher(command: PostVoucherCommand): VoucherEntity = db.withTransaction {
        postVoucherInternal(command)
    }

    /**
     * Internal transaction-aware voucher posting kernel. Must be invoked inside a Room transaction.
     * Enforces RBAC, canonical requestHash idempotency, active treasury accounts, and atomic
     * non-negative treasury balance checks (Deny-by-Default; Room v8 has no overdraft policy column).
     */
    internal suspend fun postVoucherInternal(command: PostVoucherCommand): VoucherEntity {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.TREASURY_VOUCHER
        )
        val cleanIdemKey = OperationRequestHashGuard.requireValidIdempotencyKey("postVoucher", command.idempotencyKey)
        val normalizedRate = MoneyEngine.normalizeExchangeRate(command.exchangeRate)
        val normalizedTargetRate = command.targetExchangeRate?.takeIf { it.isNotBlank() }?.let {
            MoneyEngine.normalizeExchangeRate(it)
        }
        val requestHash = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "voucher",
            companyId = command.companyId,
            headerFields = listOf(
                command.voucherType.dbValue,
                command.voucherDate,
                command.fiscalPeriodId,
                command.treasuryAccountId,
                command.targetTreasuryAccountId.orEmpty(),
                command.counterpartyAccountId,
                command.partyId.orEmpty(),
                command.branchId.orEmpty(),
                command.currencyCode.uppercase(),
                normalizedRate,
                command.amountMinor.toString(),
                command.targetCurrencyCode.orEmpty(),
                command.targetAmountMinor?.toString().orEmpty(),
                command.feeMinor.toString(),
                command.allocationMode.dbValue,
                command.description
            ),
            lineTokens = command.lines.map { l ->
                "${l.accountId}|${l.partyId.orEmpty()}|${l.amountMinor}|${l.description.trim()}"
            }
        )
        val existing = commercialDao.getVoucherByKey(command.companyId, cleanIdemKey)
        if (existing != null) {
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "postVoucher",
                idempotencyKey = cleanIdemKey,
                existingHash = existing.requestHash,
                incomingHash = requestHash
            )
            return existing
        }
        if (command.amountMinor <= 0L) {
            throw LedgerConstraintException("23514", "Voucher amount must be strictly positive.")
        }
        if (command.feeMinor < 0L) {
            throw LedgerConstraintException("23514", "Transfer fee cannot be negative.")
        }
        val treasury = commercialDao.getTreasuryAccountById(command.companyId, command.treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury account not found.")
        if (!treasury.isActive) {
            throw LedgerConstraintException("42501", "Treasury account '${treasury.nameAr}' is inactive.")
        }

        // Atomic Deny-by-Default Non-Negative Treasury Balance Guard (AUD-07).
        // Room v8 schema does not carry a configurable overdraft/allowNegativeBalance column;
        // disbursements and transfers strictly require sufficient live treasury balance inside this transaction.
        if (command.voucherType == VoucherType.PAYMENT ||
            command.voucherType == VoucherType.EXPENSE ||
            command.voucherType == VoucherType.TRANSFER
        ) {
            val totalOutflow = if (command.voucherType == VoucherType.TRANSFER) {
                MoneyEngine.safeAdd(command.amountMinor, command.feeMinor)
            } else {
                command.amountMinor
            }
            val currentBalanceMinor = ledgerDao.getAccountNetBalanceMinor(command.companyId, treasury.ledgerAccountId)
            if (currentBalanceMinor < totalOutflow) {
                throw LedgerConstraintException(
                    "INSUFFICIENT_TREASURY_BALANCE",
                    "رصيد الخزينة '${treasury.nameAr}' ($currentBalanceMinor) غير كافٍ لصرف ($totalOutflow). الرصيد السالب ممنوع افتراضياً."
                )
            }
        }

        val docPrefix = when (command.voucherType) {
            VoucherType.RECEIPT -> "RV"
            VoucherType.PAYMENT -> "PV"
            VoucherType.TRANSFER -> "TV"
            VoucherType.EXPENSE -> "EV"
        }
        val voucherNumber = sequenceRepo.nextDocumentNumber(
            companyId = command.companyId,
            branchId = command.branchId,
            docType = docPrefix,
            documentDate = command.voucherDate
        )
        val voucherId = "vch-${command.companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()

        // Validate multi-line voucher breakdown if supplied
        val effectiveLines = if (command.lines.isNotEmpty()) {
            val sumLines = command.lines.fold(0L) { acc, l ->
                if (l.amountMinor <= 0L) throw LedgerConstraintException("23514", "Each voucher line amount must be strictly positive.")
                MoneyEngine.safeAdd(acc, l.amountMinor)
            }
            if (sumLines != command.amountMinor) {
                throw LedgerConstraintException(
                    "23514",
                    "Sum of voucher lines ($sumLines) must equal voucher total (${command.amountMinor})."
                )
            }
            command.lines
        } else {
            emptyList()
        }

        val postingLines = mutableListOf<PostingDraftLine>()
        var resolvedTargetCurrency: String? = null
        var resolvedTargetAmount: Long? = null

        when (command.voucherType) {
            VoucherType.RECEIPT -> {
                postingLines.add(
                    PostingDraftLine(
                        treasury.ledgerAccountId,
                        command.currencyCode,
                        command.amountMinor,
                        normalizedRate,
                        "$voucherNumber — ${command.description}"
                    )
                )
                if (effectiveLines.isNotEmpty()) {
                    effectiveLines.forEach { l ->
                        postingLines.add(
                            PostingDraftLine(
                                l.accountId,
                                command.currencyCode,
                                MoneyEngine.safeNegate(l.amountMinor),
                                normalizedRate,
                                "$voucherNumber — ${l.description}"
                            )
                        )
                    }
                } else {
                    postingLines.add(
                        PostingDraftLine(
                            command.counterpartyAccountId,
                            command.currencyCode,
                            MoneyEngine.safeNegate(command.amountMinor),
                            normalizedRate,
                            "$voucherNumber — ${command.description}"
                        )
                    )
                }
            }
            VoucherType.PAYMENT, VoucherType.EXPENSE -> {
                if (effectiveLines.isNotEmpty()) {
                    effectiveLines.forEach { l ->
                        postingLines.add(
                            PostingDraftLine(
                                l.accountId,
                                command.currencyCode,
                                l.amountMinor,
                                normalizedRate,
                                "$voucherNumber — ${l.description}"
                            )
                        )
                    }
                } else {
                    postingLines.add(
                        PostingDraftLine(
                            command.counterpartyAccountId,
                            command.currencyCode,
                            command.amountMinor,
                            normalizedRate,
                            "$voucherNumber — ${command.description}"
                        )
                    )
                }
                postingLines.add(
                    PostingDraftLine(
                        treasury.ledgerAccountId,
                        command.currencyCode,
                        MoneyEngine.safeNegate(command.amountMinor),
                        normalizedRate,
                        "$voucherNumber — ${command.description}"
                    )
                )
            }
            VoucherType.TRANSFER -> {
                val targetTrs = command.targetTreasuryAccountId?.let { commercialDao.getTreasuryAccountById(command.companyId, it) }
                    ?: throw LedgerConstraintException("23503", "Target treasury account is required for transfers.")
                if (!targetTrs.isActive) {
                    throw LedgerConstraintException("42501", "Target treasury account '${targetTrs.nameAr}' is inactive.")
                }
                if (targetTrs.id == treasury.id) {
                    throw LedgerConstraintException("23514", "Source and target treasury accounts must differ.")
                }
                val targetCcy = (command.targetCurrencyCode ?: targetTrs.currencyCode).uppercase()
                val sourceCcy = command.currencyCode.uppercase()
                resolvedTargetCurrency = targetCcy

                suspend fun resolveTransferFeeAccount(): String {
                    val explicit = command.feeAccountId?.takeIf { it.isNotBlank() }
                    return if (explicit != null) {
                        ActorAuthorizationGuard.verifyPostableAccount(
                            db = db,
                            companyId = command.companyId,
                            accountId = explicit,
                            label = "transfer fee account",
                            expectedCurrencyCode = sourceCcy
                        ).id
                    } else {
                        ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
                            db = db,
                            companyId = command.companyId,
                            mapKey = PostingMapKeys.BANK_CHARGES,
                            expectedCurrencyCode = sourceCcy
                        )
                    }
                }

                if (targetCcy == sourceCcy) {
                    resolvedTargetAmount = command.amountMinor
                    val totalOutflow = MoneyEngine.safeAdd(command.amountMinor, command.feeMinor)
                    postingLines.add(PostingDraftLine(targetTrs.ledgerAccountId, sourceCcy, command.amountMinor, normalizedRate, "تحويل وارد $voucherNumber"))
                    if (command.feeMinor > 0L) {
                        val feeAcc = resolveTransferFeeAccount()
                        postingLines.add(PostingDraftLine(feeAcc, sourceCcy, command.feeMinor, normalizedRate, "عمولة تحويل $voucherNumber"))
                    }
                    postingLines.add(PostingDraftLine(treasury.ledgerAccountId, sourceCcy, MoneyEngine.safeNegate(totalOutflow), normalizedRate, "تحويل صادر $voucherNumber"))
                } else {
                    // Cross-currency inter-treasury transfer via fx_position accounts (per-currency SUM=0 & base SUM=0!)
                    val tgtAmount = command.targetAmountMinor
                        ?: throw LedgerConstraintException("23514", "Target amount is required for cross-currency transfer ($sourceCcy -> $targetCcy).")
                    if (tgtAmount <= 0L) {
                        throw LedgerConstraintException("23514", "Target transfer amount must be strictly positive.")
                    }
                    resolvedTargetAmount = tgtAmount
                    val company = ledgerDao.getCompanyById(command.companyId)
                        ?: throw LedgerConstraintException("23503", "Company not found.")
                    val tgtRate = normalizedTargetRate ?: if (targetCcy == company.baseCurrencyCode) {
                        "1.000000"
                    } else {
                        ledgerDao.getLatestExchangeRate(command.companyId, targetCcy, company.baseCurrencyCode)?.rate
                            ?: throw LedgerConstraintException("23514", "Exchange rate required for target currency $targetCcy.")
                    }
                    val allAccounts = ledgerDao.getAccounts(command.companyId)
                    val fxSrcAcc = allAccounts.firstOrNull { it.isFxPosition && it.currencyCode == sourceCcy && it.isActive && !it.isArchived }
                        ?: throw LedgerConstraintException("23503", "FX position account not configured for $sourceCcy.")
                    val fxTgtAcc = allAccounts.firstOrNull { it.isFxPosition && it.currencyCode == targetCcy && it.isActive && !it.isArchived }
                        ?: throw LedgerConstraintException("23503", "FX position account not configured for $targetCcy.")

                    val totalSrcOutflow = MoneyEngine.safeAdd(command.amountMinor, command.feeMinor)
                    // Source currency balanced leg
                    postingLines.add(PostingDraftLine(fxSrcAcc.id, sourceCcy, command.amountMinor, normalizedRate, "مركز صرف تحويل $voucherNumber ($sourceCcy->$targetCcy)"))
                    if (command.feeMinor > 0L) {
                        val feeAcc = resolveTransferFeeAccount()
                        postingLines.add(PostingDraftLine(feeAcc, sourceCcy, command.feeMinor, normalizedRate, "عمولة تحويل عملة $voucherNumber"))
                    }
                    postingLines.add(PostingDraftLine(treasury.ledgerAccountId, sourceCcy, MoneyEngine.safeNegate(totalSrcOutflow), normalizedRate, "تحويل صادر $voucherNumber"))
                    // Target currency balanced leg
                    postingLines.add(PostingDraftLine(targetTrs.ledgerAccountId, targetCcy, tgtAmount, tgtRate, "تحويل وارد $voucherNumber"))
                    postingLines.add(PostingDraftLine(fxTgtAcc.id, targetCcy, MoneyEngine.safeNegate(tgtAmount), tgtRate, "مركز صرف مقابل $voucherNumber ($sourceCcy->$targetCcy)"))
                }
            }
        }

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = command.companyId,
                fiscalPeriodId = command.fiscalPeriodId,
                entryDate = command.voucherDate,
                description = "سند $voucherNumber — ${command.description}",
                idempotencyKey = "je-$cleanIdemKey",
                actorUserId = verifiedActor.id,
                lines = postingLines
            )
        )

        // Allocate payment to open invoices (MANUAL / FIFO / ADVANCE) & recognize Realized FX Gain/Loss
        var advanceMinor = 0L
        val voucherAllocations = mutableListOf<PaymentAllocationEntity>()
        if (command.partyId != null && (command.voucherType == VoucherType.RECEIPT || command.voucherType == VoucherType.PAYMENT)) {
            var remaining = command.amountMinor
            var totalRealizedFxBase = 0L
            val company = ledgerDao.getCompanyById(command.companyId)
            val currencies = ledgerDao.getCurrencies(command.companyId).associateBy { it.code }
            val baseCur = company?.let { currencies[it.baseCurrencyCode] }
            val cur = currencies[command.currencyCode]
            val targetType = if (command.voucherType == VoucherType.RECEIPT) InvoiceType.SALES.dbValue else InvoiceType.PURCHASE.dbValue

            if (command.allocationMode == VoucherAllocationMode.MANUAL && command.manualAllocations.isNotEmpty()) {
                val sumManual = command.manualAllocations.fold(0L) { acc, a ->
                    if (a.amountMinor <= 0L) throw LedgerConstraintException("23514", "Manual allocation must be positive.")
                    MoneyEngine.safeAdd(acc, a.amountMinor)
                }
                if (sumManual > command.amountMinor) {
                    throw LedgerConstraintException("23514", "Manual invoice allocations ($sumManual) exceed voucher amount (${command.amountMinor}).")
                }
                for (allocCmd in command.manualAllocations) {
                    val inv = v6Dao.getInvoiceById(command.companyId, allocCmd.invoiceId)
                        ?: throw LedgerConstraintException("23503", "Invoice '${allocCmd.invoiceId}' not found for manual allocation.")
                    if (inv.partyId != command.partyId || inv.currencyCode != command.currencyCode) {
                        throw LedgerConstraintException("23514", "Invoice '${inv.invoiceNumber}' does not match voucher party or currency.")
                    }
                    val due = MoneyEngine.safeAdd(inv.totalMinor, MoneyEngine.safeNegate(inv.paidMinor))
                    if (allocCmd.amountMinor > due) {
                        throw LedgerConstraintException("23514", "Allocation exceeds remaining balance on invoice '${inv.invoiceNumber}'.")
                    }
                    val newPaid = MoneyEngine.safeAdd(inv.paidMinor, allocCmd.amountMinor)
                    val newStatus = if (newPaid >= inv.totalMinor) "paid" else "partially_paid"
                    commercialDao.updateInvoice(inv.copy(paidMinor = newPaid, status = newStatus))
                    remaining = MoneyEngine.safeAdd(remaining, MoneyEngine.safeNegate(allocCmd.amountMinor))
                    voucherAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = "voucher",
                            sourceId = voucherId,
                            invoiceId = inv.id,
                            voucherId = voucherId,
                            partyId = command.partyId,
                            paymentMethod = if (treasury.accountKind == "bank") "bank" else "cash",
                            treasuryAccountId = treasury.id,
                            ledgerAccountId = treasury.ledgerAccountId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = allocCmd.amountMinor,
                            isAdvance = false,
                            createdAt = nowIso
                        )
                    )
                    if (baseCur != null && cur != null && cur.code != baseCur.code && inv.exchangeRate != normalizedRate) {
                        val histBase = MoneyEngine.convertMinorToBase(allocCmd.amountMinor, inv.exchangeRate, cur.minorUnitScale, baseCur.minorUnitScale)
                        val settleBase = MoneyEngine.convertMinorToBase(allocCmd.amountMinor, normalizedRate, cur.minorUnitScale, baseCur.minorUnitScale)
                        val diff = if (command.voucherType == VoucherType.RECEIPT) {
                            MoneyEngine.safeAdd(settleBase, MoneyEngine.safeNegate(histBase))
                        } else {
                            MoneyEngine.safeAdd(histBase, MoneyEngine.safeNegate(settleBase))
                        }
                        totalRealizedFxBase = MoneyEngine.safeAdd(totalRealizedFxBase, diff)
                    }
                }
            } else if (command.allocationMode == VoucherAllocationMode.FIFO) {
                val openInvoices = commercialDao.getInvoices(command.companyId)
                    .filter { it.partyId == command.partyId && it.invoiceType == targetType && it.status != "draft" && it.currencyCode == command.currencyCode && it.totalMinor > it.paidMinor }
                    .sortedBy { it.issueDate }
                for (inv in openInvoices) {
                    if (remaining <= 0L) break
                    val due = inv.totalMinor - inv.paidMinor
                    val alloc = minOf(due, remaining)
                    val newPaid = inv.paidMinor + alloc
                    val newStatus = if (newPaid >= inv.totalMinor) "paid" else "partially_paid"
                    commercialDao.updateInvoice(inv.copy(paidMinor = newPaid, status = newStatus))
                    remaining -= alloc
                    voucherAllocations.add(
                        PaymentAllocationEntity(
                            id = "pal-${UUID.randomUUID().toString().take(8)}",
                            companyId = command.companyId,
                            branchId = command.branchId,
                            sourceType = "voucher",
                            sourceId = voucherId,
                            invoiceId = inv.id,
                            voucherId = voucherId,
                            partyId = command.partyId,
                            paymentMethod = if (treasury.accountKind == "bank") "bank" else "cash",
                            treasuryAccountId = treasury.id,
                            ledgerAccountId = treasury.ledgerAccountId,
                            currencyCode = command.currencyCode,
                            exchangeRate = normalizedRate,
                            amountMinor = alloc,
                            isAdvance = false,
                            createdAt = nowIso
                        )
                    )
                    if (baseCur != null && cur != null && cur.code != baseCur.code && inv.exchangeRate != normalizedRate) {
                        val histBase = MoneyEngine.convertMinorToBase(alloc, inv.exchangeRate, cur.minorUnitScale, baseCur.minorUnitScale)
                        val settleBase = MoneyEngine.convertMinorToBase(alloc, normalizedRate, cur.minorUnitScale, baseCur.minorUnitScale)
                        val diff = if (command.voucherType == VoucherType.RECEIPT) {
                            MoneyEngine.safeAdd(settleBase, MoneyEngine.safeNegate(histBase))
                        } else {
                            MoneyEngine.safeAdd(histBase, MoneyEngine.safeNegate(settleBase))
                        }
                        totalRealizedFxBase = MoneyEngine.safeAdd(totalRealizedFxBase, diff)
                    }
                }
            }

            if (remaining > 0L) {
                advanceMinor = remaining
                voucherAllocations.add(
                    PaymentAllocationEntity(
                        id = "pal-${UUID.randomUUID().toString().take(8)}",
                        companyId = command.companyId,
                        branchId = command.branchId,
                        sourceType = "voucher",
                        sourceId = voucherId,
                        invoiceId = null,
                        voucherId = voucherId,
                        partyId = command.partyId,
                        paymentMethod = "advance_credit",
                        treasuryAccountId = treasury.id,
                        ledgerAccountId = command.counterpartyAccountId,
                        currencyCode = command.currencyCode,
                        exchangeRate = normalizedRate,
                        amountMinor = remaining,
                        isAdvance = true,
                        createdAt = nowIso
                    )
                )
            }

            if (totalRealizedFxBase != 0L && baseCur != null) {
                val fxAccId = db.enterpriseDao().getActivePostingMap(command.companyId, PostingMapKeys.FX_GAIN_LOSS)?.accountId
                val baseCashId = db.enterpriseDao().getActivePostingMap(command.companyId, PostingMapKeys.AR_CONTROL)?.accountId
                if (fxAccId != null && baseCashId != null && fxAccId != baseCashId) {
                    ledgerRepository.postJournalEntryInternal(
                        PostJournalEntryCommand(
                            companyId = command.companyId,
                            fiscalPeriodId = command.fiscalPeriodId,
                            entryDate = command.voucherDate,
                            description = "فروق عملة محققة (FX-REALIZED) عند تسوية $voucherNumber",
                            idempotencyKey = "je-fxreal-$cleanIdemKey",
                            actorUserId = verifiedActor.id,
                            lines = listOf(
                                PostingDraftLine(baseCashId, baseCur.code, totalRealizedFxBase, "1.000000", "تسوية فرق صرف محقق $voucherNumber"),
                                PostingDraftLine(fxAccId, baseCur.code, MoneyEngine.safeNegate(totalRealizedFxBase), "1.000000", "ربح/خسارة صرف محققة $voucherNumber")
                            )
                        )
                    )
                }
            }
        }

        val voucher = VoucherEntity(
            id = voucherId,
            companyId = command.companyId,
            voucherType = command.voucherType.dbValue,
            voucherNumber = voucherNumber,
            voucherDate = command.voucherDate,
            fiscalPeriodId = command.fiscalPeriodId,
            treasuryAccountId = command.treasuryAccountId,
            targetTreasuryAccountId = command.targetTreasuryAccountId,
            counterpartyAccountId = command.counterpartyAccountId,
            partyId = command.partyId,
            currencyCode = command.currencyCode,
            exchangeRate = normalizedRate,
            amountMinor = command.amountMinor,
            description = command.description.trim(),
            journalEntryId = posted.entry.id,
            idempotencyKey = cleanIdemKey,
            requestHash = requestHash,
            reconciled = false,
            createdAt = nowIso,
            branchId = command.branchId,
            targetCurrencyCode = resolvedTargetCurrency,
            targetAmountMinor = resolvedTargetAmount,
            targetExchangeRate = normalizedTargetRate,
            feeMinor = command.feeMinor,
            feeAccountId = command.feeAccountId,
            allocationMode = command.allocationMode.dbValue,
            advanceMinor = advanceMinor
        )
        commercialDao.insertVoucher(voucher)

        val persistedLines = if (effectiveLines.isNotEmpty()) {
            effectiveLines.mapIndexed { idx, l ->
                VoucherLineEntity(
                    id = "$voucherId-l${idx + 1}",
                    companyId = command.companyId,
                    voucherId = voucherId,
                    lineNo = idx + 1,
                    accountId = l.accountId,
                    partyId = l.partyId ?: command.partyId,
                    description = l.description.trim(),
                    amountMinor = l.amountMinor,
                    costCenterCode = l.costCenterCode
                )
            }
        } else {
            listOf(
                VoucherLineEntity(
                    id = "$voucherId-l1",
                    companyId = command.companyId,
                    voucherId = voucherId,
                    lineNo = 1,
                    accountId = command.counterpartyAccountId,
                    partyId = command.partyId,
                    description = command.description.trim(),
                    amountMinor = command.amountMinor
                )
            )
        }
        v6Dao.insertVoucherLines(persistedLines)
        if (voucherAllocations.isNotEmpty()) {
            v6Dao.insertPaymentAllocations(voucherAllocations)
        }
        if (!command.nearDuplicateOverrideReason.isNullOrBlank()) {
            sequenceRepo.logNearDuplicateOverride(
                companyId = command.companyId,
                actorUserId = verifiedActor.id,
                entityTable = "vouchers",
                entityId = voucher.id,
                docNumber = voucher.voucherNumber,
                reason = command.nearDuplicateOverrideReason
            )
        }
        return voucher
    }

    suspend fun recordBankReconciliation(
        companyId: String,
        treasuryAccountId: String,
        statementDate: String,
        statementBalanceMinor: Long,
        actorUserId: String
    ): BankReconciliationEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.TREASURY_VOUCHER
        )
        val treasury = commercialDao.getTreasuryAccountById(companyId, treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury account not found.")
        val bookBalanceMinor = ledgerDao.getAccountNetBalanceMinor(companyId, treasury.ledgerAccountId)
        val diff = MoneyEngine.safeAdd(statementBalanceMinor, MoneyEngine.safeNegate(bookBalanceMinor))
        val rec = BankReconciliationEntity(
            id = "rec-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            treasuryAccountId = treasuryAccountId,
            statementDate = statementDate,
            statementBalanceMinor = statementBalanceMinor,
            bookBalanceMinor = bookBalanceMinor,
            differenceMinor = diff,
            status = if (diff == 0L) "reconciled" else "open",
            createdAt = Instant.now().toString()
        )
        commercialDao.insertBankReconciliation(rec)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "bank_reconciliation",
                entityTable = "bank_reconciliations",
                entityId = rec.id,
                summary = "${treasury.nameAr}: diff=$diff",
                createdAt = rec.createdAt
            )
        )
        rec
    }

    suspend fun registerFixedAsset(
        companyId: String,
        assetCode: String,
        nameAr: String,
        nameEn: String,
        categoryAr: String,
        acquisitionDate: String,
        currencyCode: String,
        acquisitionCostMinor: Long,
        salvageValueMinor: Long,
        usefulLifeMonths: Int,
        depreciationMethod: DepreciationMethod,
        assetAccountId: String,
        accumDeprAccountId: String,
        deprExpenseAccountId: String,
        paymentAccountId: String,
        fiscalPeriodId: String,
        idempotencyKey: String = "fa-reg-${UUID.randomUUID().toString().take(8)}",
        actorUserId: String
    ): FixedAssetEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.ASSETS_MANAGE
        )
        val cleanKey = OperationRequestHashGuard.requireValidIdempotencyKey("registerFixedAsset", idempotencyKey)
        if (acquisitionCostMinor <= 0L || usefulLifeMonths <= 0) {
            throw LedgerConstraintException("23514", "Asset cost and useful life must be positive.")
        }
        if (salvageValueMinor < 0L || salvageValueMinor >= acquisitionCostMinor) {
            throw LedgerConstraintException("23514", "Salvage value must be >= 0 and less than acquisition cost.")
        }
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, assetAccountId, "fixed asset account", currencyCode)
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, accumDeprAccountId, "accumulated depreciation account", currencyCode)
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, deprExpenseAccountId, "depreciation expense account", currencyCode)
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, paymentAccountId, "fixed asset payment account", currencyCode)

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = acquisitionDate,
                description = "إثبات أصل ثابت ($assetCode): $nameAr",
                idempotencyKey = "je-$cleanKey",
                actorUserId = verifiedActor.id,
                lines = listOf(
                    PostingDraftLine(assetAccountId, currencyCode, acquisitionCostMinor, "1.000000", "اقتناء أصل $assetCode"),
                    PostingDraftLine(paymentAccountId, currencyCode, MoneyEngine.safeNegate(acquisitionCostMinor), "1.000000", "سداد اقتناء أصل $assetCode")
                )
            )
        )
        val normalizedCode = assetCode.trim().uppercase()
        if (posted.replayed) {
            val matched = db.openHelper.readableDatabase.query(
                "SELECT id FROM fixed_assets WHERE companyId = ? AND assetCode = ? LIMIT 1",
                arrayOf(companyId, normalizedCode)
            ).use { c ->
                if (c.moveToFirst()) commercialDao.getFixedAssetById(companyId, c.getString(0)) else null
            }
            if (matched != null) {
                val incomingHash = OperationRequestHashGuard.hashFixedAssetRegistration(
                    companyId, normalizedCode, nameAr, acquisitionDate, currencyCode,
                    acquisitionCostMinor, salvageValueMinor, usefulLifeMonths, depreciationMethod.dbValue,
                    assetAccountId, accumDeprAccountId, deprExpenseAccountId, paymentAccountId, fiscalPeriodId
                )
                val existingHash = OperationRequestHashGuard.hashFixedAssetRegistration(
                    companyId, matched.assetCode, matched.nameAr, matched.acquisitionDate, matched.currencyCode,
                    matched.acquisitionCostMinor, matched.salvageValueMinor, matched.usefulLifeMonths, matched.depreciationMethod,
                    matched.assetAccountId, matched.accumDeprAccountId, matched.deprExpenseAccountId, paymentAccountId, fiscalPeriodId
                )
                OperationRequestHashGuard.verifyNoConflict("registerFixedAsset", cleanKey, existingHash, incomingHash)
                return@withTransaction matched
            }
        }
        val asset = FixedAssetEntity(
            id = "fa-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            assetCode = normalizedCode,
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            categoryAr = categoryAr.trim().ifEmpty { "معدات" },
            acquisitionDate = acquisitionDate,
            currencyCode = currencyCode,
            acquisitionCostMinor = acquisitionCostMinor,
            salvageValueMinor = salvageValueMinor,
            usefulLifeMonths = usefulLifeMonths,
            depreciationMethod = depreciationMethod.dbValue,
            accumulatedDepreciationMinor = 0L,
            assetAccountId = assetAccountId,
            accumDeprAccountId = accumDeprAccountId,
            deprExpenseAccountId = deprExpenseAccountId,
            status = "active"
        )
        commercialDao.insertFixedAsset(asset)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "register_fixed_asset",
                entityTable = "fixed_assets",
                entityId = asset.id,
                summary = "${asset.assetCode} — ${asset.nameAr}",
                idempotencyKey = cleanKey,
                createdAt = Instant.now().toString()
            )
        )
        asset
    }

    suspend fun runMonthlyDepreciation(
        companyId: String,
        assetId: String,
        periodMonth: String, // YYYY-MM
        entryDate: String,
        fiscalPeriodId: String,
        idempotencyKey: String = "dep-$assetId-$periodMonth",
        actorUserId: String
    ): DepreciationRunEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.ASSETS_MANAGE
        )
        val cleanKey = OperationRequestHashGuard.requireValidIdempotencyKey("runMonthlyDepreciation", idempotencyKey)
        val incomingHash = OperationRequestHashGuard.hashMonthlyDepreciation(
            companyId = companyId,
            assetId = assetId,
            periodMonth = periodMonth,
            entryDate = entryDate,
            fiscalPeriodId = fiscalPeriodId
        )

        val existingByKey = commercialDao.getDepreciationRunByKey(companyId, cleanKey)
        if (existingByKey != null) {
            val existingJe = ledgerDao.getJournalEntryById(companyId, existingByKey.journalEntryId)
            val existingHash = if (existingJe != null) {
                OperationRequestHashGuard.hashMonthlyDepreciation(
                    companyId = companyId,
                    assetId = existingByKey.assetId,
                    periodMonth = existingByKey.periodMonth,
                    entryDate = existingJe.entryDate,
                    fiscalPeriodId = existingJe.fiscalPeriodId
                )
            } else {
                ""
            }
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "runMonthlyDepreciation",
                idempotencyKey = cleanKey,
                existingHash = existingHash,
                incomingHash = incomingHash
            )
            return@withTransaction existingByKey
        }

        val existingRun = commercialDao.getDepreciationRun(companyId, assetId, periodMonth)
        if (existingRun != null) {
            val existingJe = ledgerDao.getJournalEntryById(companyId, existingRun.journalEntryId)
            val existingHash = if (existingJe != null) {
                OperationRequestHashGuard.hashMonthlyDepreciation(
                    companyId = companyId,
                    assetId = existingRun.assetId,
                    periodMonth = existingRun.periodMonth,
                    entryDate = existingJe.entryDate,
                    fiscalPeriodId = existingJe.fiscalPeriodId
                )
            } else {
                ""
            }
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "runMonthlyDepreciation",
                idempotencyKey = cleanKey,
                existingHash = existingHash,
                incomingHash = incomingHash
            )
            return@withTransaction existingRun
        }

        val asset = commercialDao.getFixedAssetById(companyId, assetId)
            ?: throw LedgerConstraintException("23503", "Fixed asset not found.")
        if (asset.status != "active") {
            throw LedgerConstraintException("42501", "Asset '${asset.assetCode}' is ${asset.status} and cannot be depreciated.")
        }

        val depreciableBase = asset.acquisitionCostMinor - asset.salvageValueMinor
        val remaining = depreciableBase - asset.accumulatedDepreciationMinor
        if (remaining <= 0L) {
            throw LedgerConstraintException("23514", "Asset '${asset.assetCode}' is already fully depreciated.")
        }

        val monthlyRaw = if (asset.depreciationMethod == DepreciationMethod.DECLINING_BALANCE.dbValue) {
            val bookVal = asset.acquisitionCostMinor - asset.accumulatedDepreciationMinor
            val num = BigInteger.valueOf(bookVal).multiply(BigInteger.valueOf(2L))
            MoneyEngine.assertLongRange(MoneyEngine.divideRoundHalfAwayFromZero(num, BigInteger.valueOf(asset.usefulLifeMonths.toLong())))
        } else {
            MoneyEngine.assertLongRange(
                MoneyEngine.divideRoundHalfAwayFromZero(
                    BigInteger.valueOf(depreciableBase),
                    BigInteger.valueOf(asset.usefulLifeMonths.toLong())
                )
            )
        }
        val deprAmount = minOf(maxOf(monthlyRaw, 1L), remaining)

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = entryDate,
                description = "قسط الإهلاك الشهري ($periodMonth) — ${asset.assetCode} ${asset.nameAr}",
                idempotencyKey = "je-$cleanKey",
                actorUserId = verifiedActor.id,
                lines = listOf(
                    PostingDraftLine(asset.deprExpenseAccountId, asset.currencyCode, deprAmount, "1.000000", "مصروف إهلاك ${asset.assetCode}"),
                    PostingDraftLine(asset.accumDeprAccountId, asset.currencyCode, MoneyEngine.safeNegate(deprAmount), "1.000000", "مجمع إهلاك ${asset.assetCode}")
                )
            )
        )

        val newAccum = asset.accumulatedDepreciationMinor + deprAmount
        val newStatus = if (newAccum >= depreciableBase) "fully_depreciated" else "active"
        commercialDao.updateFixedAsset(
            asset.copy(
                accumulatedDepreciationMinor = newAccum,
                status = newStatus
            )
        )

        val nowIso = Instant.now().toString()
        val run = DepreciationRunEntity(
            id = "dpr-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            assetId = asset.id,
            periodMonth = periodMonth,
            amountMinor = deprAmount,
            journalEntryId = posted.entry.id,
            idempotencyKey = cleanKey,
            createdAt = nowIso
        )
        commercialDao.insertDepreciationRun(run)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "run_monthly_depreciation",
                entityTable = "depreciation_runs",
                entityId = run.id,
                summary = "${asset.assetCode} $periodMonth amount=$deprAmount hash=${incomingHash.take(12)}",
                idempotencyKey = cleanKey,
                createdAt = nowIso
            )
        )
        run
    }

    private suspend fun applyInboundStock(
        companyId: String,
        item: InventoryItemEntity,
        warehouseId: String,
        qtyScaled: Long,
        unitCostMinor: Long,
        date: String
    ) {
        val currentWhStock = commercialDao.getWarehouseStock(companyId, item.id, warehouseId)?.qtyScaled ?: 0L
        commercialDao.upsertWarehouseStock(
            WarehouseStockEntity(companyId, item.id, warehouseId, MoneyEngine.safeAdd(currentWhStock, qtyScaled))
        )

        val nextSeq = commercialDao.getMaxFifoSeq(companyId) + 1L
        commercialDao.insertFifoLayer(
            FifoLayerEntity(
                id = "fifo-${UUID.randomUUID().toString().take(8)}",
                companyId = companyId,
                itemId = item.id,
                warehouseId = warehouseId,
                qtyRemainingScaled = qtyScaled,
                unitCostMinor = unitCostMinor,
                layerDate = date,
                createdSeq = nextSeq
            )
        )

        val oldVal = MoneyEngine.computeLineGrossMinor(item.qtyOnHandScaled, item.weightedAvgCostMinor)
        val addVal = MoneyEngine.computeLineGrossMinor(qtyScaled, unitCostMinor)
        val newTotalQty = MoneyEngine.safeAdd(item.qtyOnHandScaled, qtyScaled)
        val newWAvg = MoneyEngine.computeWeightedAvgUnitCost(MoneyEngine.safeAdd(oldVal, addVal), newTotalQty)

        commercialDao.updateInventoryItem(
            item.copy(
                qtyOnHandScaled = newTotalQty,
                weightedAvgCostMinor = newWAvg
            )
        )
    }

    private suspend fun applyOutboundStock(
        companyId: String,
        item: InventoryItemEntity,
        warehouse: WarehouseEntity,
        qtyScaled: Long
    ): Long {
        val currentWhStock = commercialDao.getWarehouseStock(companyId, item.id, warehouse.id)?.qtyScaled ?: 0L
        if (!warehouse.allowNegativeStock && currentWhStock < qtyScaled) {
            throw LedgerConstraintException(
                "23514",
                "Insufficient stock for '${item.sku}' in '${warehouse.nameAr}': available ${MoneyEngine.formatQtyScaled(currentWhStock)}, requested ${MoneyEngine.formatQtyScaled(qtyScaled)}."
            )
        }
        commercialDao.upsertWarehouseStock(
            WarehouseStockEntity(companyId, item.id, warehouse.id, MoneyEngine.safeAdd(currentWhStock, MoneyEngine.safeNegate(qtyScaled)))
        )

        val totalCogs = if (item.valuationMethod == ValuationMethod.FIFO.dbValue) {
            var remaining = qtyScaled
            var costSum = 0L
            val layers = commercialDao.getOpenFifoLayers(companyId, item.id, warehouse.id)
            for (layer in layers) {
                if (remaining <= 0L) break
                val take = minOf(remaining, layer.qtyRemainingScaled)
                val layerCost = MoneyEngine.computeLineGrossMinor(take, layer.unitCostMinor)
                costSum = MoneyEngine.safeAdd(costSum, layerCost)
                commercialDao.updateFifoLayer(layer.copy(qtyRemainingScaled = layer.qtyRemainingScaled - take))
                remaining -= take
            }
            if (remaining > 0L) {
                costSum = MoneyEngine.safeAdd(costSum, MoneyEngine.computeLineGrossMinor(remaining, item.weightedAvgCostMinor))
            }
            costSum
        } else {
            MoneyEngine.computeLineGrossMinor(qtyScaled, item.weightedAvgCostMinor)
        }

        commercialDao.updateInventoryItem(
            item.copy(qtyOnHandScaled = MoneyEngine.safeAdd(item.qtyOnHandScaled, MoneyEngine.safeNegate(qtyScaled)))
        )
        return totalCogs
    }
}
