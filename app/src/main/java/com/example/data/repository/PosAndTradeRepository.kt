package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.CashSessionEntity
import com.example.data.local.entity.CreditDebitNoteEntity
import com.example.data.local.entity.FixedAssetEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.TradeOrderEntity
import com.example.data.local.entity.TradeOrderLineEntity
import com.example.data.local.entity.UnitOfMeasureEntity
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.model.CreateTradeOrderCommand
import com.example.domain.model.CreditDebitNoteType
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.OverpaymentPolicy
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PaymentSplitCommand
import com.example.domain.model.PosCheckoutCommand
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.TradeOrderType
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import java.math.BigInteger
import java.time.Instant
import java.util.UUID

data class PosCheckoutResult(
    val invoice: InvoiceEntity,
    val lines: List<InvoiceLineEntity>,
    val updatedSession: CashSessionEntity,
    val changeMinor: Long = invoice.changeGivenMinor
)

/**
 * Handles POS Terminal & Cash Sessions (M24/M25), full Trade Lifecycle
 * (Quotations -> Sales Orders -> Invoices, PO -> Goods Receipt -> Purchase Invoices),
 * Credit/Debit Notes, UoM rational conversions (M22), and Fixed Asset Disposal (ASSET-GAIN/LOSS).
 */
class PosAndTradeRepository(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository,
    private val advancedAccountingRepository: AdvancedAccountingRepository,
    private val commercialRepository: CommercialRepository,
    private val sequenceRepo: DocumentSequenceRepository = DocumentSequenceRepository(db)
) {
    private val ledgerDao = db.ledgerDao()
    private val commercialDao = db.commercialDao()
    private val v6Dao = db.commercialV6Dao()
    private val enterpriseDao = db.enterpriseDao()

    fun observeCashSessions(companyId: String): Flow<List<CashSessionEntity>> =
        enterpriseDao.observeCashSessions(companyId)

    fun observeTradeOrders(companyId: String): Flow<List<TradeOrderEntity>> =
        enterpriseDao.observeTradeOrders(companyId)

    fun observeTradeOrderLines(companyId: String): Flow<List<TradeOrderLineEntity>> =
        enterpriseDao.observeTradeOrderLines(companyId)

    fun observeCreditDebitNotes(companyId: String): Flow<List<CreditDebitNoteEntity>> =
        enterpriseDao.observeCreditDebitNotes(companyId)

    fun observeUnitsOfMeasure(companyId: String): Flow<List<UnitOfMeasureEntity>> =
        enterpriseDao.observeUnitsOfMeasure(companyId)

    // --- Cash Sessions (M25) & POS Checkout (M24) ---

    suspend fun openCashSession(
        companyId: String,
        treasuryAccountId: String,
        openingFloatMinor: Long,
        actorUserId: String
    ): CashSessionEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.POS_OPERATE
        )
        if (openingFloatMinor < 0L) {
            throw LedgerConstraintException("23514", "Opening float cannot be negative.")
        }
        val active = enterpriseDao.getActiveCashSession(companyId)
        if (active != null) {
            throw LedgerConstraintException("23505", "Cash session '${active.sessionNumber}' is already open. Close it first.")
        }
        val treasury = commercialDao.getTreasuryAccountById(companyId, treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury cashbox not found.")
        if (!treasury.isActive) {
            throw LedgerConstraintException("42501", "Treasury cashbox '${treasury.nameAr}' is inactive.")
        }
        val seq = enterpriseDao.countCashSessions(companyId) + 1
        val nowIso = Instant.now().toString()
        val session = CashSessionEntity(
            id = "csh-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            sessionNumber = "POS-SHF-${seq.toString().padStart(4, '0')}",
            treasuryAccountId = treasury.id,
            currencyCode = treasury.currencyCode,
            openedByUserId = verifiedActor.id,
            openedAt = nowIso,
            openingFloatMinor = openingFloatMinor,
            expectedCashMinor = openingFloatMinor,
            status = "open"
        )
        enterpriseDao.insertCashSession(session)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "open_cash_session",
                entityTable = "cash_sessions",
                entityId = session.id,
                summary = "${session.sessionNumber} opened (float=$openingFloatMinor ${session.currencyCode})",
                createdAt = nowIso
            )
        )
        session
    }

    suspend fun checkoutPosSale(command: PosCheckoutCommand): PosCheckoutResult = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.POS_OPERATE
        )
        if (command.lines.isEmpty()) {
            throw LedgerConstraintException("23514", "POS cart cannot be empty.")
        }
        val session = enterpriseDao.getCashSessionById(command.companyId, command.sessionId)
            ?: throw LedgerConstraintException("23503", "Cash session not found.")
        if (session.status != "open") {
            throw LedgerConstraintException("42501", "Cash session '${session.sessionNumber}' is not open.")
        }
        val treasury = commercialDao.getTreasuryAccountById(command.companyId, session.treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Session cashbox account not found.")
        if (!treasury.isActive) {
            throw LedgerConstraintException("42501", "Session cashbox '${treasury.nameAr}' is inactive.")
        }

        val invoiceLinesCmd = command.lines.map { l ->
            InvoiceLineCommand(
                itemId = l.itemId,
                warehouseId = l.warehouseId,
                description = l.description,
                qtyScaled = l.qtyScaled,
                unitPriceMinor = l.unitPriceMinor,
                discountMinor = l.discountMinor,
                taxRateBps = l.taxRateBps,
                freeQtyScaled = l.freeQtyScaled,
                taxRateId = l.taxRateId
            )
        }

        val splits = buildList {
            if (command.cardTenderMinor > 0L) {
                add(
                    PaymentSplitCommand(
                        method = PaymentMethod.BANK,
                        amountMinor = command.cardTenderMinor,
                        tenderedMinor = command.cardTenderMinor,
                        ledgerAccountId = command.bankAccountId ?: treasury.ledgerAccountId,
                        isCard = true
                    )
                )
            }
            if (command.cashTenderMinor > 0L) {
                add(
                    PaymentSplitCommand(
                        method = PaymentMethod.CASH,
                        amountMinor = command.cashTenderMinor,
                        tenderedMinor = command.cashTenderMinor,
                        treasuryAccountId = treasury.id,
                        ledgerAccountId = treasury.ledgerAccountId,
                        isCard = false
                    )
                )
            }
        }

        val primaryMethod = when {
            command.cashTenderMinor > 0L && command.cardTenderMinor == 0L -> PaymentMethod.CASH
            command.cardTenderMinor > 0L && command.cashTenderMinor == 0L -> PaymentMethod.BANK
            command.cashTenderMinor == 0L && command.cardTenderMinor == 0L -> PaymentMethod.CREDIT
            else -> PaymentMethod.CASH
        }
        val settlementAccountId = when (primaryMethod) {
            PaymentMethod.CASH -> treasury.ledgerAccountId
            PaymentMethod.BANK -> command.bankAccountId ?: treasury.ledgerAccountId
            PaymentMethod.CREDIT -> null
        }

        val invoice = commercialRepository.postInvoiceInternal(
            PostInvoiceCommand(
                companyId = command.companyId,
                invoiceType = InvoiceType.SALES,
                partyId = command.partyId,
                fiscalPeriodId = command.fiscalPeriodId,
                issueDate = command.saleDate,
                dueDate = command.saleDate,
                currencyCode = command.currencyCode,
                exchangeRate = "1.000000",
                paymentMethod = primaryMethod,
                settlementAccountId = settlementAccountId,
                notes = "POS ${session.sessionNumber} — ${command.notes}".trim(),
                idempotencyKey = command.idempotencyKey,
                actorUserId = verifiedActor.id,
                lines = invoiceLinesCmd,
                branchId = command.branchId,
                paymentSplits = splits,
                overpaymentPolicy = OverpaymentPolicy.REJECT,
                allowCashChange = true,
                cashSessionId = session.id
            )
        )

        val invoiceAllocations = v6Dao.getAllocationsForInvoice(command.companyId, invoice.id)
        val effectiveCash = invoiceAllocations
            .filter { it.paymentMethod == "cash" && !it.isAdvance }
            .fold(0L) { acc, a -> MoneyEngine.safeAdd(acc, a.amountMinor) }
        val effectiveCard = invoiceAllocations
            .filter { (it.paymentMethod == "card" || it.paymentMethod == "bank") && !it.isAdvance }
            .fold(0L) { acc, a -> MoneyEngine.safeAdd(acc, a.amountMinor) }
        val effectiveCredit = invoiceAllocations
            .filter { it.paymentMethod == "credit" && !it.isAdvance }
            .fold(0L) { acc, a -> MoneyEngine.safeAdd(acc, a.amountMinor) }

        if (!command.allowCreditRemainder && effectiveCredit > 0L) {
            throw LedgerConstraintException("23514", "Tendered amount is less than invoice total and credit sale is disabled.")
        }

        val updatedSession = session.copy(
            cashSalesMinor = MoneyEngine.safeAdd(session.cashSalesMinor, effectiveCash),
            cardSalesMinor = MoneyEngine.safeAdd(session.cardSalesMinor, effectiveCard),
            creditSalesMinor = MoneyEngine.safeAdd(session.creditSalesMinor, effectiveCredit),
            expectedCashMinor = MoneyEngine.safeAdd(session.expectedCashMinor, effectiveCash)
        )
        enterpriseDao.updateCashSession(updatedSession)

        val savedLines = v6Dao.getInvoiceLines(command.companyId, invoice.id)
        PosCheckoutResult(
            invoice = invoice,
            lines = savedLines,
            updatedSession = updatedSession,
            changeMinor = invoice.changeGivenMinor
        )
    }

    suspend fun closeCashSession(
        companyId: String,
        sessionId: String,
        countedCashMinor: Long,
        fiscalPeriodId: String,
        closeDate: String,
        notes: String,
        actorUserId: String
    ): CashSessionEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.POS_CLOSE_SESSION
        )
        val session = enterpriseDao.getCashSessionById(companyId, sessionId)
            ?: throw LedgerConstraintException("23503", "Cash session not found.")
        if (session.status == "closed") {
            throw LedgerConstraintException("42501", "Cash session is already closed.")
        }
        if (countedCashMinor < 0L) {
            throw LedgerConstraintException("23514", "Counted cash cannot be negative.")
        }
        val treasury = commercialDao.getTreasuryAccountById(companyId, session.treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury account not found.")

        val variance = MoneyEngine.safeAdd(countedCashMinor, MoneyEngine.safeNegate(session.expectedCashMinor))
        var varianceEntryId: String? = null
        if (variance != 0L) {
            val varianceAccId = advancedAccountingRepository.resolveMappedAccountId(
                companyId = companyId,
                mapKey = PostingMapKeys.CASH_VARIANCE,
                expectedCurrencyCode = session.currencyCode
            )
            // variance > 0 -> overage (DR Cashbox, CR Cash Variance); variance < 0 -> shortage (DR Cash Variance, CR Cashbox)
            val lines = listOf(
                PostingDraftLine(
                    accountId = treasury.ledgerAccountId,
                    currencyCode = session.currencyCode,
                    amountMinor = variance,
                    exchangeRate = "1.000000",
                    memo = "تسوية جرد الصندوق ${session.sessionNumber}"
                ),
                PostingDraftLine(
                    accountId = varianceAccId,
                    currencyCode = session.currencyCode,
                    amountMinor = MoneyEngine.safeNegate(variance),
                    exchangeRate = "1.000000",
                    memo = if (variance > 0L) "زيادة صندوق ${session.sessionNumber}" else "عجز صندوق ${session.sessionNumber}"
                )
            )
            varianceEntryId = ledgerRepository.postJournalEntryInternal(
                PostJournalEntryCommand(
                    companyId = companyId,
                    fiscalPeriodId = fiscalPeriodId,
                    entryDate = closeDate,
                    description = "تسوية فروق جرد جلسة الصندوق ${session.sessionNumber} (CASH-VARIANCE)",
                    idempotencyKey = "cash-var-${session.id}",
                    actorUserId = verifiedActor.id,
                    lines = lines
                )
            ).entry.id
        }

        val nowIso = Instant.now().toString()
        val closed = session.copy(
            countedCashMinor = countedCashMinor,
            varianceMinor = variance,
            status = "closed",
            closedByUserId = verifiedActor.id,
            closedAt = nowIso,
            varianceJournalEntryId = varianceEntryId,
            notes = notes.trim()
        )
        enterpriseDao.updateCashSession(closed)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "close_cash_session",
                entityTable = "cash_sessions",
                entityId = closed.id,
                summary = "${closed.sessionNumber} closed (expected=${closed.expectedCashMinor}, counted=$countedCashMinor, var=$variance)",
                createdAt = nowIso
            )
        )
        closed
    }

    // --- Full Trade Lifecycle (M08/M09/M14/M15) ---

    suspend fun createTradeOrder(command: CreateTradeOrderCommand): TradeOrderEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.COMMERCIAL_ORDER
        )
        if (command.lines.isEmpty()) {
            throw LedgerConstraintException("23514", "Order requires at least one line.")
        }
        commercialDao.getPartyById(command.companyId, command.partyId)
            ?: throw LedgerConstraintException("23503", "Party not found.")

        val prefix = when (command.orderType) {
            TradeOrderType.QUOTATION -> "QTN"
            TradeOrderType.SALES_ORDER -> "SO"
            TradeOrderType.PURCHASE_ORDER -> "PO"
            TradeOrderType.GOODS_RECEIPT -> "GRN"
        }
        val orderNumber = sequenceRepo.nextDocumentNumber(
            companyId = command.companyId,
            branchId = null,
            docType = prefix,
            documentDate = command.orderDate
        )
        val orderId = "ord-${command.companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()

        var subtotal = 0L
        var discount = 0L
        var taxTotal = 0L

        val builtLines = command.lines.mapIndexed { idx, l ->
            l.warehouseId?.takeIf { it.isNotBlank() }?.let { whId ->
                val wh = commercialDao.getWarehouseById(command.companyId, whId)
                    ?: throw LedgerConstraintException("23503", "Line ${idx + 1}: warehouse '$whId' not found.")
                WarehouseManagementRules.ensureWarehouseActiveForPosting(wh, "trade order")
            }
            val uom = enterpriseDao.getUnitOfMeasure(command.companyId, l.uomCode)
            val baseQtyScaled = if (uom != null) {
                convertUomQtyScaled(l.qtyScaled, uom.numerator, uom.denominator)
            } else {
                l.qtyScaled
            }
            val gross = MoneyEngine.computeLineGrossMinor(baseQtyScaled, l.unitPriceMinor)
            val taxable = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(l.discountMinor))
            val tax = MoneyEngine.computeTaxMinor(taxable, l.taxRateBps)
            val lineTotal = MoneyEngine.safeAdd(taxable, tax)
            subtotal = MoneyEngine.safeAdd(subtotal, gross)
            discount = MoneyEngine.safeAdd(discount, l.discountMinor)
            taxTotal = MoneyEngine.safeAdd(taxTotal, tax)
            TradeOrderLineEntity(
                id = "$orderId-l${idx + 1}",
                companyId = command.companyId,
                orderId = orderId,
                lineNo = idx + 1,
                itemId = l.itemId,
                warehouseId = l.warehouseId,
                description = l.description.trim(),
                uomCode = l.uomCode,
                qtyScaled = baseQtyScaled,
                unitPriceMinor = l.unitPriceMinor,
                discountMinor = l.discountMinor,
                taxRateBps = l.taxRateBps,
                taxMinor = tax,
                lineTotalMinor = lineTotal
            )
        }

        val grandTotal = MoneyEngine.safeAdd(MoneyEngine.safeAdd(subtotal, MoneyEngine.safeNegate(discount)), taxTotal)
        val order = TradeOrderEntity(
            id = orderId,
            companyId = command.companyId,
            orderType = command.orderType.dbValue,
            orderNumber = orderNumber,
            partyId = command.partyId,
            sourceOrderId = command.sourceOrderId,
            orderDate = command.orderDate,
            validUntilDate = command.validUntilDate,
            currencyCode = command.currencyCode,
            exchangeRate = MoneyEngine.normalizeExchangeRate(command.exchangeRate),
            subtotalMinor = subtotal,
            discountMinor = discount,
            taxMinor = taxTotal,
            totalMinor = grandTotal,
            status = if (command.orderType == TradeOrderType.GOODS_RECEIPT) "received" else "confirmed",
            notes = command.notes.trim(),
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )
        enterpriseDao.insertTradeOrder(order)
        enterpriseDao.insertTradeOrderLines(builtLines)
        order
    }

    suspend fun convertQuotationToSalesOrder(
        companyId: String,
        quotationId: String,
        orderDate: String,
        actorUserId: String
    ): TradeOrderEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.COMMERCIAL_ORDER
        )
        val quote = enterpriseDao.getTradeOrderById(companyId, quotationId)
            ?: throw LedgerConstraintException("23503", "Quotation not found.")
        if (quote.orderType != TradeOrderType.QUOTATION.dbValue || quote.status == "converted") {
            throw LedgerConstraintException("42501", "Quotation cannot be converted again.")
        }
        val lines = enterpriseDao.getTradeOrderLines(companyId, quotationId)
        val salesOrder = createTradeOrder(
            CreateTradeOrderCommand(
                companyId = companyId,
                orderType = TradeOrderType.SALES_ORDER,
                partyId = quote.partyId,
                sourceOrderId = quote.id,
                orderDate = orderDate,
                validUntilDate = quote.validUntilDate,
                currencyCode = quote.currencyCode,
                exchangeRate = quote.exchangeRate,
                notes = "محوّل من عرض السعر ${quote.orderNumber}",
                actorUserId = verifiedActor.id,
                lines = lines.map {
                    com.example.domain.model.TradeOrderLineCommand(
                        itemId = it.itemId,
                        warehouseId = it.warehouseId,
                        description = it.description,
                        uomCode = "EA",
                        qtyScaled = it.qtyScaled,
                        unitPriceMinor = it.unitPriceMinor,
                        discountMinor = it.discountMinor,
                        taxRateBps = it.taxRateBps
                    )
                }
            )
        )
        enterpriseDao.updateTradeOrder(quote.copy(status = "converted"))
        salesOrder
    }

    suspend fun convertTradeOrderToInvoice(
        companyId: String,
        orderId: String,
        fiscalPeriodId: String,
        issueDate: String,
        dueDate: String,
        paymentMethod: PaymentMethod,
        settlementAccountId: String?,
        actorUserId: String
    ): InvoiceEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.COMMERCIAL_INVOICE
        )
        val order = enterpriseDao.getTradeOrderById(companyId, orderId)
            ?: throw LedgerConstraintException("23503", "Trade order not found.")
        if (order.status == "converted" && order.convertedInvoiceId != null) {
            throw LedgerConstraintException("23505", "Order '${order.orderNumber}' was already converted to an invoice.")
        }
        val invoiceType = when (order.orderType) {
            TradeOrderType.SALES_ORDER.dbValue, TradeOrderType.QUOTATION.dbValue -> InvoiceType.SALES
            TradeOrderType.PURCHASE_ORDER.dbValue, TradeOrderType.GOODS_RECEIPT.dbValue -> InvoiceType.PURCHASE
            else -> InvoiceType.SALES
        }

        // Enforce Customer Credit Limit on Credit Sales
        if (invoiceType == InvoiceType.SALES && paymentMethod == PaymentMethod.CREDIT) {
            val party = commercialDao.getPartyById(companyId, order.partyId)
            if (party != null && party.creditLimitMinor > 0L) {
                val openBalance = commercialDao.getInvoices(companyId)
                    .filter { it.partyId == party.id && it.invoiceType == InvoiceType.SALES.dbValue && it.totalMinor > it.paidMinor }
                    .fold(0L) { s, inv -> MoneyEngine.safeAdd(s, inv.totalMinor - inv.paidMinor) }
                if (MoneyEngine.safeAdd(openBalance, order.totalMinor) > party.creditLimitMinor) {
                    throw LedgerConstraintException(
                        "CREDIT_LIMIT_EXCEEDED",
                        "Customer '${party.nameAr}' would exceed credit limit (${party.creditLimitMinor})."
                    )
                }
            }
        }

        val lines = enterpriseDao.getTradeOrderLines(companyId, orderId)
        val invoice = commercialRepository.postInvoiceInternal(
            PostInvoiceCommand(
                companyId = companyId,
                invoiceType = invoiceType,
                partyId = order.partyId,
                fiscalPeriodId = fiscalPeriodId,
                issueDate = issueDate,
                dueDate = dueDate,
                currencyCode = order.currencyCode,
                exchangeRate = order.exchangeRate,
                paymentMethod = paymentMethod,
                settlementAccountId = settlementAccountId,
                notes = "محوّلة من ${order.orderNumber}",
                idempotencyKey = "conv-ord-${order.id}",
                actorUserId = verifiedActor.id,
                lines = lines.map {
                    InvoiceLineCommand(
                        itemId = it.itemId,
                        warehouseId = it.warehouseId,
                        description = it.description,
                        qtyScaled = it.qtyScaled,
                        unitPriceMinor = it.unitPriceMinor,
                        discountMinor = it.discountMinor,
                        taxRateBps = it.taxRateBps
                    )
                }
            )
        )
        enterpriseDao.updateTradeOrder(order.copy(status = "converted", convertedInvoiceId = invoice.id))
        invoice
    }

    // --- Credit / Debit Notes with Approval Integration ---

    suspend fun submitCreditDebitNote(
        companyId: String,
        noteType: CreditDebitNoteType,
        originalInvoiceId: String,
        fiscalPeriodId: String,
        issueDate: String,
        subtotalMinor: Long,
        taxRateBps: Int,
        reason: String,
        actorUserId: String,
        requireApproval: Boolean = true,
        idempotencyKey: String = "cdn-${UUID.randomUUID().toString().take(10)}"
    ): CreditDebitNoteEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.COMMERCIAL_CREDIT_NOTE
        )
        val cleanKey = OperationRequestHashGuard.requireValidIdempotencyKey("submitCreditDebitNote", idempotencyKey)
        val requestHash = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "credit_debit_note",
            companyId = companyId,
            headerFields = listOf(
                noteType.dbValue,
                originalInvoiceId,
                fiscalPeriodId,
                issueDate,
                subtotalMinor.toString(),
                taxRateBps.toString(),
                reason.trim()
            )
        )
        val existingByKey = v6Dao.getCreditDebitNoteByKey(companyId, cleanKey)
        if (existingByKey != null) {
            OperationRequestHashGuard.verifyNoConflict(
                operationName = "submitCreditDebitNote",
                idempotencyKey = cleanKey,
                existingHash = existingByKey.requestHash,
                incomingHash = requestHash
            )
            return@withTransaction existingByKey
        }
        if (subtotalMinor <= 0L) {
            throw LedgerConstraintException("23514", "Note subtotal must be strictly positive.")
        }
        val invoice = v6Dao.getInvoiceById(companyId, originalInvoiceId)
            ?: throw LedgerConstraintException("23503", "Original invoice not found.")
        val taxMinor = MoneyEngine.computeTaxMinor(subtotalMinor, taxRateBps)
        val totalMinor = MoneyEngine.safeAdd(subtotalMinor, taxMinor)
        val priorReturns = v6Dao.getLinkedReturnInvoices(companyId, originalInvoiceId)
        val priorNotes = v6Dao.getActiveNotesForInvoice(companyId, originalInvoiceId)
        val cumulativePrior = MoneyEngine.safeAdd(
            priorReturns.fold(0L) { acc, r -> MoneyEngine.safeAdd(acc, r.totalMinor) },
            priorNotes.fold(0L) { acc, n -> MoneyEngine.safeAdd(acc, n.totalMinor) }
        )
        if (MoneyEngine.safeAdd(cumulativePrior, totalMinor) > invoice.totalMinor) {
            throw LedgerConstraintException("23514", "Cumulative credit/debit notes & returns cannot exceed original invoice total.")
        }

        val prefix = if (noteType == CreditDebitNoteType.CREDIT_NOTE) "CN" else "DN"
        val noteNumber = sequenceRepo.nextDocumentNumber(
            companyId = companyId,
            branchId = invoice.branchId,
            docType = prefix,
            documentDate = issueDate
        )
        val noteId = "cdn-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()

        val approvalId = if (requireApproval) {
            val reqId = "apr-${UUID.randomUUID().toString().take(8)}"
            enterpriseDao.insertApprovalRequest(
                ApprovalRequestEntity(
                    id = reqId,
                    companyId = companyId,
                    requestType = "credit_debit_note",
                    entityId = noteId,
                    titleAr = "${if (noteType == CreditDebitNoteType.CREDIT_NOTE) "إشعار دائن" else "إشعار مدين"} $noteNumber (${invoice.invoiceNumber})",
                    titleEn = "${if (noteType == CreditDebitNoteType.CREDIT_NOTE) "Credit Note" else "Debit Note"} $noteNumber (${invoice.invoiceNumber})",
                    amountMinor = totalMinor,
                    currencyCode = invoice.currencyCode,
                    payloadHash = requestHash,
                    requestedBy = verifiedActor.id,
                    requestedAt = nowIso,
                    status = "pending"
                )
            )
            reqId
        } else null

        val note = CreditDebitNoteEntity(
            id = noteId,
            companyId = companyId,
            noteType = noteType.dbValue,
            noteNumber = noteNumber,
            originalInvoiceId = originalInvoiceId,
            partyId = invoice.partyId,
            fiscalPeriodId = fiscalPeriodId,
            issueDate = issueDate,
            currencyCode = invoice.currencyCode,
            exchangeRate = invoice.exchangeRate,
            subtotalMinor = subtotalMinor,
            taxMinor = taxMinor,
            totalMinor = totalMinor,
            reason = reason.trim().ifEmpty { "تسوية فاتورة ${invoice.invoiceNumber}" },
            status = if (requireApproval) "pending_approval" else "posted",
            approvalRequestId = approvalId,
            createdBy = verifiedActor.id,
            createdAt = nowIso,
            requestHash = requestHash,
            idempotencyKey = cleanKey
        )
        enterpriseDao.insertCreditDebitNote(note)
        if (!requireApproval) {
            return@withTransaction postApprovedCreditDebitNoteInternal(companyId, note.id, verifiedActor.id)
        }
        note
    }

    internal suspend fun postApprovedCreditDebitNoteInternal(
        companyId: String,
        noteId: String,
        approverUserId: String
    ): CreditDebitNoteEntity {
        val verifiedApprover = ActorAuthorizationGuard.requireActiveMember(db, companyId, approverUserId)
        val note = enterpriseDao.getCreditDebitNoteById(companyId, noteId)
            ?: throw LedgerConstraintException("23503", "Credit/Debit note not found.")
        val party = commercialDao.getPartyById(companyId, note.partyId)
            ?: throw LedgerConstraintException("23503", "Party not found.")
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, party.ledgerAccountId, "party ledger account")
        val vatAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.VAT_PAYABLE)
        val lines = mutableListOf<PostingDraftLine>()

        if (note.noteType == CreditDebitNoteType.CREDIT_NOTE.dbValue) {
            val revAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.SALES_REVENUE)
            lines.add(PostingDraftLine(revAccId, note.currencyCode, note.subtotalMinor, note.exchangeRate, "إشعار دائن ${note.noteNumber}"))
            if (note.taxMinor > 0L) {
                lines.add(PostingDraftLine(vatAccId, note.currencyCode, note.taxMinor, note.exchangeRate, "تخفيض ضريبة ${note.noteNumber}"))
            }
            lines.add(PostingDraftLine(party.ledgerAccountId, note.currencyCode, MoneyEngine.safeNegate(note.totalMinor), note.exchangeRate, "${note.noteNumber} — ${party.nameAr}"))
        } else {
            val invAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.INVENTORY_ASSET)
            lines.add(PostingDraftLine(party.ledgerAccountId, note.currencyCode, note.totalMinor, note.exchangeRate, "${note.noteNumber} — ${party.nameAr}"))
            lines.add(PostingDraftLine(invAccId, note.currencyCode, MoneyEngine.safeNegate(note.subtotalMinor), note.exchangeRate, "إشعار مدين ${note.noteNumber}"))
            if (note.taxMinor > 0L) {
                lines.add(PostingDraftLine(vatAccId, note.currencyCode, MoneyEngine.safeNegate(note.taxMinor), note.exchangeRate, "عكس ضريبة ${note.noteNumber}"))
            }
        }

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = note.fiscalPeriodId,
                entryDate = note.issueDate,
                description = "${note.noteNumber}: ${note.reason}",
                idempotencyKey = "je-cdn-${note.id}",
                actorUserId = verifiedApprover.id,
                lines = lines
            )
        )
        val updated = note.copy(status = "posted", journalEntryId = posted.entry.id)
        enterpriseDao.updateCreditDebitNote(updated)
        return updated
    }

    // --- Units of Measure (M22) ---

    suspend fun saveUnitOfMeasure(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        baseUomCode: String,
        numerator: Long,
        denominator: Long,
        actorUserId: String
    ): UnitOfMeasureEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.INVENTORY_MANAGE
        )
        if (numerator <= 0L || denominator <= 0L) {
            throw LedgerConstraintException("23514", "UoM rational conversion numerator and denominator must be > 0.")
        }
        val uom = UnitOfMeasureEntity(
            companyId = companyId,
            code = code.trim().uppercase(),
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            baseUomCode = baseUomCode.trim().uppercase(),
            numerator = numerator,
            denominator = denominator,
            isActive = true
        )
        enterpriseDao.upsertUnitOfMeasure(uom)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "save_unit_of_measure",
                entityTable = "units_of_measure",
                entityId = uom.code,
                summary = "${uom.code} (${uom.numerator}/${uom.denominator} ${uom.baseUomCode})",
                createdAt = Instant.now().toString()
            )
        )
        uom
    }

    // --- Fixed Asset Disposal (ASSET-GAIN / ASSET-LOSS) ---

    suspend fun disposeFixedAsset(
        companyId: String,
        assetId: String,
        fiscalPeriodId: String,
        disposalDate: String,
        proceedsMinor: Long,
        cashOrBankAccountId: String,
        actorUserId: String
    ): FixedAssetEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.ASSETS_DISPOSE
        )
        val asset = commercialDao.getFixedAssetById(companyId, assetId)
            ?: throw LedgerConstraintException("23503", "Fixed asset not found.")
        if (asset.status == "disposed") {
            throw LedgerConstraintException("42501", "Asset '${asset.assetCode}' is already disposed.")
        }
        if (proceedsMinor < 0L) {
            throw LedgerConstraintException("23514", "Disposal proceeds cannot be negative.")
        }
        if (proceedsMinor > 0L) {
            ActorAuthorizationGuard.verifyPostableAccount(db, companyId, cashOrBankAccountId, "disposal proceeds account", asset.currencyCode)
        }
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, asset.accumDeprAccountId, "accumulated depreciation account", asset.currencyCode)
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, asset.assetAccountId, "fixed asset account", asset.currencyCode)

        val gainLossAccountId = advancedAccountingRepository.resolveMappedAccountId(
            companyId = companyId,
            mapKey = PostingMapKeys.ASSET_DISPOSAL_GAIN_LOSS,
            expectedCurrencyCode = asset.currencyCode
        )
        val netBookValue = MoneyEngine.safeAdd(asset.acquisitionCostMinor, MoneyEngine.safeNegate(asset.accumulatedDepreciationMinor))
        val gainOrLoss = MoneyEngine.safeAdd(proceedsMinor, MoneyEngine.safeNegate(netBookValue))

        val lines = mutableListOf<PostingDraftLine>()
        if (proceedsMinor > 0L) {
            lines.add(PostingDraftLine(cashOrBankAccountId, asset.currencyCode, proceedsMinor, "1.000000", "متحصلات بيع أصل ${asset.assetCode}"))
        }
        if (asset.accumulatedDepreciationMinor > 0L) {
            lines.add(PostingDraftLine(asset.accumDeprAccountId, asset.currencyCode, asset.accumulatedDepreciationMinor, "1.000000", "إقفال مجمع إهلاك ${asset.assetCode}"))
        }
        lines.add(PostingDraftLine(asset.assetAccountId, asset.currencyCode, MoneyEngine.safeNegate(asset.acquisitionCostMinor), "1.000000", "استبعاد تكلفة أصل ${asset.assetCode}"))
        if (gainOrLoss != 0L) {
            // gain > 0 -> CR gain (-gain); loss < 0 -> DR loss (+abs(loss)) == -gainOrLoss!
            lines.add(
                PostingDraftLine(
                    accountId = gainLossAccountId,
                    currencyCode = asset.currencyCode,
                    amountMinor = MoneyEngine.safeNegate(gainOrLoss),
                    exchangeRate = "1.000000",
                    memo = if (gainOrLoss > 0L) "ربح استبعاد أصل ${asset.assetCode}" else "خسارة استبعاد أصل ${asset.assetCode}"
                )
            )
        }

        ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = disposalDate,
                description = "استبعاد الأصل الثابت ${asset.assetCode} — ${asset.nameAr} (${if (gainOrLoss >= 0L) "ASSET-GAIN" else "ASSET-LOSS"})",
                idempotencyKey = "fa-dispose-${asset.id}",
                actorUserId = verifiedActor.id,
                lines = lines
            )
        )

        val disposed = asset.copy(
            status = "disposed",
            disposalDate = disposalDate,
            disposalProceedsMinor = proceedsMinor
        )
        commercialDao.updateFixedAsset(disposed)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "dispose_fixed_asset",
                entityTable = "fixed_assets",
                entityId = disposed.id,
                summary = "${disposed.assetCode} disposed (proceeds=$proceedsMinor, gainLoss=$gainOrLoss)",
                createdAt = Instant.now().toString()
            )
        )
        disposed
    }

    companion object {
        fun convertUomQtyScaled(qtyScaled: Long, numerator: Long, denominator: Long): Long {
            val num = BigInteger.valueOf(qtyScaled).multiply(BigInteger.valueOf(numerator))
            val den = BigInteger.valueOf(denominator)
            return MoneyEngine.assertLongRange(MoneyEngine.divideRoundHalfAwayFromZero(num, den))
        }
    }
}
