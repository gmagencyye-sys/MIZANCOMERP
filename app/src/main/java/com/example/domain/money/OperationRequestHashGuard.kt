package com.example.domain.money

/**
 * Unified canonical SHA-256 requestHash builder and conflict guard for non-invoice operational
 * repositories (Rental, Payroll & HR Expenses, Stock Counts, Recurring/Installments, FX Revaluation & Annual Close).
 *
 * Ensures deterministic payload hashing across retries and detects idempotency key reuse with mutated payloads
 * (fail-closed IDEMPOTENCY_CONFLICT).
 */
object OperationRequestHashGuard {

    fun requireValidIdempotencyKey(operationName: String, idempotencyKey: String): String {
        val clean = idempotencyKey.trim()
        if (clean.length < 4) {
            throw LedgerConstraintException(
                code = "22P02",
                message = "Idempotency key is required (min 4 chars) for $operationName."
            )
        }
        return clean
    }

    fun requireValidHash(operationName: String, hash: String): String {
        val clean = hash.trim()
        if (clean.isEmpty()) {
            throw LedgerConstraintException(
                code = "22P02",
                message = "Canonical requestHash cannot be blank for $operationName."
            )
        }
        return clean
    }

    fun verifyNoConflict(
        operationName: String,
        idempotencyKey: String,
        existingHash: String?,
        incomingHash: String
    ) {
        val validIncoming = requireValidHash(operationName, incomingHash)
        if (existingHash.isNullOrBlank() || existingHash != validIncoming) {
            throw LedgerConstraintException(
                code = "IDEMPOTENCY_CONFLICT",
                message = "تعارض مفتاح عدم التكرار ($operationName): المفتاح '$idempotencyKey' مستخدم مسبقاً ببيانات مختلفة أو بصمة مفقودة"
            )
        }
    }

    fun hashStockAdjustment(
        companyId: String,
        itemId: String,
        warehouseId: String,
        fiscalPeriodId: String,
        adjustmentDate: String,
        qtyDeltaScaled: Long,
        unitCostMinor: Long,
        offsetAccountId: String,
        reason: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "STOCK_ADJUSTMENT",
        companyId = companyId,
        headerFields = listOf(
            itemId.trim(),
            warehouseId.trim(),
            fiscalPeriodId.trim(),
            adjustmentDate.trim(),
            qtyDeltaScaled.toString(),
            unitCostMinor.toString(),
            offsetAccountId.trim(),
            reason.trim()
        ),
        lineTokens = emptyList()
    )

    fun hashInventoryTransfer(
        companyId: String,
        itemId: String,
        fromWarehouseId: String,
        toWarehouseId: String,
        transferDate: String,
        qtyScaled: Long
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "INVENTORY_TRANSFER",
        companyId = companyId,
        headerFields = listOf(
            itemId.trim(),
            fromWarehouseId.trim(),
            toWarehouseId.trim(),
            transferDate.trim(),
            qtyScaled.toString()
        ),
        lineTokens = emptyList()
    )

    fun hashFixedAssetRegistration(
        companyId: String,
        assetCode: String,
        nameAr: String,
        acquisitionDate: String,
        currencyCode: String,
        acquisitionCostMinor: Long,
        salvageValueMinor: Long,
        usefulLifeMonths: Int,
        depreciationMethod: String,
        assetAccountId: String,
        accumDeprAccountId: String,
        deprExpenseAccountId: String,
        paymentAccountId: String,
        fiscalPeriodId: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "FIXED_ASSET_REGISTER",
        companyId = companyId,
        headerFields = listOf(
            assetCode.trim().uppercase(),
            nameAr.trim(),
            acquisitionDate.trim(),
            currencyCode.trim().uppercase(),
            acquisitionCostMinor.toString(),
            salvageValueMinor.toString(),
            usefulLifeMonths.toString(),
            depreciationMethod.trim().lowercase(),
            assetAccountId.trim(),
            accumDeprAccountId.trim(),
            deprExpenseAccountId.trim(),
            paymentAccountId.trim(),
            fiscalPeriodId.trim()
        ),
        lineTokens = emptyList()
    )

    fun hashMonthlyDepreciation(
        companyId: String,
        assetId: String,
        periodMonth: String,
        entryDate: String,
        fiscalPeriodId: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "MONTHLY_DEPRECIATION",
        companyId = companyId,
        headerFields = listOf(
            assetId.trim(),
            periodMonth.trim(),
            entryDate.trim(),
            fiscalPeriodId.trim()
        ),
        lineTokens = emptyList()
    )

    fun hashRentalAssetCreation(
        companyId: String,
        code: String,
        nameAr: String,
        category: String,
        currencyCode: String,
        acquisitionCostMinor: Long,
        dailyRateMinor: Long,
        monthlyRateMinor: Long,
        defaultDepositMinor: Long,
        fundingTreasuryAccountId: String?
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "RENTAL_ASSET_CREATE",
        companyId = companyId,
        headerFields = listOf(
            code.trim().uppercase(),
            nameAr.trim(),
            category.trim().lowercase(),
            currencyCode.trim().uppercase(),
            acquisitionCostMinor.toString(),
            dailyRateMinor.toString(),
            monthlyRateMinor.toString(),
            defaultDepositMinor.toString(),
            fundingTreasuryAccountId.orEmpty()
        ),
        lineTokens = emptyList()
    )

    fun hashRentalContractCreation(
        companyId: String,
        assetId: String,
        partyId: String,
        contractType: String,
        startDate: String,
        endDate: String,
        currencyCode: String,
        rateOrTotalMinor: Long,
        securityDepositMinor: Long,
        installmentsCount: Int
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "RENTAL_CONTRACT_CREATE",
        companyId = companyId,
        headerFields = listOf(
            assetId,
            partyId,
            contractType.trim().lowercase(),
            startDate.trim(),
            endDate.trim(),
            currencyCode.trim().uppercase(),
            rateOrTotalMinor.toString(),
            securityDepositMinor.toString(),
            installmentsCount.toString()
        ),
        lineTokens = emptyList()
    )

    fun hashRentalMaintenance(
        companyId: String,
        assetId: String,
        category: String,
        description: String,
        costMinor: Long,
        currencyCode: String,
        expenseDate: String,
        treasuryLedgerAccountId: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "RENTAL_MAINTENANCE",
        companyId = companyId,
        headerFields = listOf(
            assetId,
            category.trim().lowercase(),
            description.trim(),
            costMinor.toString(),
            currencyCode.trim().uppercase(),
            expenseDate.trim(),
            treasuryLedgerAccountId
        ),
        lineTokens = emptyList()
    )

    fun hashPayrollRun(
        companyId: String,
        periodMonth: String,
        currencyCode: String,
        lineTokens: List<String>
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "PAYROLL_RUN",
        companyId = companyId,
        headerFields = listOf(periodMonth.trim(), currencyCode.trim().uppercase()),
        lineTokens = lineTokens.sorted()
    )

    fun hashExpenseClaim(
        companyId: String,
        employeeId: String,
        claimDate: String,
        category: String,
        currencyCode: String,
        amountMinor: Long,
        description: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "EXPENSE_CLAIM",
        companyId = companyId,
        headerFields = listOf(
            employeeId,
            claimDate.trim(),
            category.trim().lowercase(),
            currencyCode.trim().uppercase(),
            amountMinor.toString(),
            description.trim()
        ),
        lineTokens = emptyList()
    )

    fun hashStockCount(
        companyId: String,
        sessionId: String,
        warehouseId: String,
        countDate: String,
        lineTokens: List<String>
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "STOCK_COUNT_ADJUSTMENT",
        companyId = companyId,
        headerFields = listOf(sessionId, warehouseId, countDate.trim()),
        lineTokens = lineTokens.sorted()
    )

    fun hashRecurringExecution(
        companyId: String,
        templateId: String,
        dueDate: String,
        partyId: String,
        currencyCode: String,
        amountMinor: Long
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "RECURRING_EXECUTION",
        companyId = companyId,
        headerFields = listOf(templateId, dueDate.trim(), partyId, currencyCode.trim().uppercase(), amountMinor.toString()),
        lineTokens = emptyList()
    )

    fun hashInstallmentCollection(
        companyId: String,
        planId: String,
        itemId: String,
        installmentNo: Int,
        dueDate: String,
        currencyCode: String,
        amountMinor: Long,
        treasuryAccountId: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "INSTALLMENT_COLLECTION",
        companyId = companyId,
        headerFields = listOf(
            planId,
            itemId,
            installmentNo.toString(),
            dueDate.trim(),
            currencyCode.trim().uppercase(),
            amountMinor.toString(),
            treasuryAccountId
        ),
        lineTokens = emptyList()
    )

    fun hashJournalDraftPosting(
        companyId: String,
        draftId: String,
        fiscalPeriodId: String,
        entryDate: String,
        description: String,
        lineTokens: List<String>
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "JOURNAL_DRAFT_POST",
        companyId = companyId,
        headerFields = listOf(draftId, fiscalPeriodId, entryDate.trim(), description.trim()),
        lineTokens = lineTokens
    )

    fun hashAnnualClose(
        companyId: String,
        fiscalPeriodId: String,
        retainedEarningsAccountId: String,
        closingDate: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "ANNUAL_CLOSE",
        companyId = companyId,
        headerFields = listOf(fiscalPeriodId, retainedEarningsAccountId, closingDate.trim()),
        lineTokens = emptyList()
    )

    fun hashFxRevaluation(
        companyId: String,
        fiscalPeriodId: String,
        revalDate: String,
        foreignCurrencyCode: String,
        closingRateDecimal: String,
        fxGainLossAccountId: String
    ): String = MoneyEngine.computeCanonicalCommercialHash(
        documentKind = "FX_REVALUATION",
        companyId = companyId,
        headerFields = listOf(
            fiscalPeriodId,
            revalDate.trim(),
            foreignCurrencyCode.trim().uppercase(),
            closingRateDecimal.trim(),
            fxGainLossAccountId
        ),
        lineTokens = emptyList()
    )
}
