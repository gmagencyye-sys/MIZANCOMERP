package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.FxRevaluationRunEntity
import com.example.data.local.entity.JournalDraftEntity
import com.example.data.local.entity.JournalDraftLineEntity
import com.example.data.local.entity.PeriodCloseLogEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.domain.model.AccountStatementLine
import com.example.domain.model.AccountStatementReport
import com.example.domain.model.AccountType
import com.example.domain.model.CashFlowSummary
import com.example.domain.model.CurrencyEquilibriumRow
import com.example.domain.model.FiscalPeriodStatus
import com.example.domain.model.PeriodCloseChecklist
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.SaveJournalDraftCommand
import com.example.domain.model.SubledgerReconciliationItem
import com.example.domain.model.TrialBalanceRow
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.reports.ReportCalculator
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.time.Instant
import java.util.UUID

/**
 * Advanced Mizan Accounting Engine extensions:
 * - Editable Journal Drafts (draft -> validated -> posted)
 * - Versioned AE-scoped Posting Maps
 * - Period-End Unrealized FX Revaluation (FX-UNREALIZED)
 * - Annual Close to Retained Earnings (CLOSE)
 * - Audited Fiscal Period Close Checklist & Reopen
 * - Pure SQL-side financial report streams & Subledger-to-GL reconciliation
 */
class AdvancedAccountingRepository(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository
) {
    private val ledgerDao = db.ledgerDao()
    private val enterpriseDao = db.enterpriseDao()
    private val reportSqlDao = db.reportSqlDao()

    fun observeJournalDrafts(companyId: String): Flow<List<JournalDraftEntity>> =
        enterpriseDao.observeJournalDrafts(companyId)

    fun observeJournalDraftLines(companyId: String): Flow<List<JournalDraftLineEntity>> =
        enterpriseDao.observeJournalDraftLines(companyId)

    fun observePostingMaps(companyId: String): Flow<List<PostingMapEntity>> =
        enterpriseDao.observePostingMaps(companyId)

    fun observePeriodCloseLogs(companyId: String): Flow<List<PeriodCloseLogEntity>> =
        enterpriseDao.observePeriodCloseLogs(companyId)

    fun observeFxRevaluationRuns(companyId: String): Flow<List<FxRevaluationRunEntity>> =
        enterpriseDao.observeFxRevaluationRuns(companyId)

    // --- Pure SQL Report Streams ---

    fun observeSqlTrialBalance(
        companyId: String,
        fromDate: String = "",
        toDate: String = ""
    ): Flow<List<TrialBalanceRow>> =
        reportSqlDao.observeSqlTrialBalance(companyId, fromDate, toDate).map { rows ->
            ReportCalculator.fromSqlTrialBalance(rows)
        }

    fun observeSqlCurrencyEquilibrium(companyId: String): Flow<List<CurrencyEquilibriumRow>> =
        reportSqlDao.observeSqlCurrencyEquilibrium(companyId).map { rows ->
            ReportCalculator.fromSqlCurrencyEquilibrium(rows)
        }

    fun observeSqlCashFlow(
        companyId: String,
        baseCurrency: CurrencyEntity?,
        fromDate: String = "",
        toDate: String = ""
    ): Flow<CashFlowSummary> =
        reportSqlDao.observeSqlCashFlowTotals(companyId, fromDate, toDate).map { totals ->
            ReportCalculator.fromSqlCashFlow(baseCurrency, totals)
        }

    suspend fun getSqlAccountStatement(
        companyId: String,
        accountId: String,
        fromDate: String = "",
        toDate: String = ""
    ): List<AccountStatementLine> =
        getSqlAccountStatementReport(companyId, accountId, fromDate, toDate).lines

    suspend fun getSqlAccountStatementReport(
        companyId: String,
        accountId: String,
        fromDate: String = "",
        toDate: String = ""
    ): AccountStatementReport {
        val from = fromDate.trim()
        val to = toDate.trim()
        val opening = if (from.isNotEmpty()) {
            reportSqlDao.getSqlAccountOpeningBalance(companyId, accountId, from)
        } else {
            com.example.data.local.dao.SqlAccountOpeningBalance(0L, 0L)
        }
        val rows = reportSqlDao.getSqlAccountStatement(companyId, accountId, from, to)
        val lines = ReportCalculator.fromSqlAccountStatement(rows, opening.openingMinor)
        val closing = lines.lastOrNull()?.runningBalanceMinor ?: opening.openingMinor
        return AccountStatementReport(
            openingBalanceMinor = opening.openingMinor,
            openingBaseBalanceMinor = opening.openingBaseMinor,
            lines = lines,
            closingBalanceMinor = closing
        )
    }

    // --- Journal Drafts Lifecycle ---

    suspend fun saveJournalDraft(command: SaveJournalDraftCommand): JournalDraftEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId,
            permission = MizanPermission.LEDGER_DRAFT
        )
        val desc = command.description.trim()
        if (desc.length < 3) {
            throw LedgerConstraintException("22P02", "Draft description must be at least 3 characters.")
        }
        if (command.lines.isEmpty()) {
            throw LedgerConstraintException("23514", "Draft requires at least one line.")
        }
        val draftId = command.draftId ?: "drf-${command.companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val existing = enterpriseDao.getJournalDraftById(command.companyId, draftId)
        if (existing?.status == "posted") {
            throw LedgerConstraintException("42501", "Posted draft cannot be edited.")
        }

        val perCurrencyNet = mutableMapOf<String, Long>()
        command.lines.forEach { l ->
            perCurrencyNet[l.currencyCode] = MoneyEngine.safeAdd(perCurrencyNet[l.currencyCode] ?: 0L, l.amountMinor)
        }
        val isBalanced = command.lines.size >= 2 &&
            command.lines.all { it.amountMinor != 0L } &&
            perCurrencyNet.values.all { it == 0L }

        val draft = JournalDraftEntity(
            id = draftId,
            companyId = command.companyId,
            fiscalPeriodId = command.fiscalPeriodId,
            draftDate = command.draftDate,
            description = desc,
            status = if (isBalanced) "validated" else "draft",
            postedJournalEntryId = null,
            createdBy = verifiedActor.id,
            updatedAt = Instant.now().toString()
        )
        enterpriseDao.upsertJournalDraft(draft)
        enterpriseDao.deleteJournalDraftLines(command.companyId, draftId)
        enterpriseDao.insertJournalDraftLines(
            command.lines.mapIndexed { idx, l ->
                JournalDraftLineEntity(
                    id = "$draftId-l${idx + 1}",
                    companyId = command.companyId,
                    draftId = draftId,
                    lineNo = idx + 1,
                    accountId = l.accountId,
                    currencyCode = l.currencyCode,
                    amountMinor = l.amountMinor,
                    exchangeRate = MoneyEngine.normalizeExchangeRate(l.exchangeRate),
                    memo = l.memo.trim()
                )
            }
        )
        draft
    }

    suspend fun deleteJournalDraft(
        companyId: String,
        draftId: String,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_DRAFT
        )
        val draft = enterpriseDao.getJournalDraftById(companyId, draftId)
            ?: throw LedgerConstraintException("23503", "Journal draft not found.")
        if (draft.status == "posted") {
            throw LedgerConstraintException("42501", "Posted journal draft cannot be deleted.")
        }
        enterpriseDao.deleteJournalDraftLines(companyId, draftId)
        enterpriseDao.deleteJournalDraft(companyId, draftId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_journal_draft",
                entityTable = "journal_drafts",
                entityId = draftId,
                summary = "Deleted draft $draftId (${draft.description.take(40)})",
                createdAt = Instant.now().toString()
            )
        )
    }

    suspend fun postJournalDraft(
        companyId: String,
        draftId: String,
        actorUserId: String
    ): PostedJournalResult = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_POST
        )
        val draft = enterpriseDao.getJournalDraftById(companyId, draftId)
            ?: throw LedgerConstraintException("23503", "Journal draft not found.")
        if (draft.status == "posted") {
            throw LedgerConstraintException("23505", "Journal draft was already posted.")
        }
        val lines = enterpriseDao.getJournalDraftLines(companyId, draftId)
        val draftHash = OperationRequestHashGuard.hashJournalDraftPosting(
            companyId = companyId,
            draftId = draftId,
            fiscalPeriodId = draft.fiscalPeriodId,
            entryDate = draft.draftDate,
            description = draft.description,
            lineTokens = lines.map { "${it.lineNo}:${it.accountId}:${it.currencyCode}:${it.amountMinor}:${it.exchangeRate}" }
        )
        val result = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = draft.fiscalPeriodId,
                entryDate = draft.draftDate,
                description = draft.description,
                idempotencyKey = "draft-post-$draftId",
                actorUserId = verifiedActor.id,
                lines = lines.map {
                    PostingDraftLine(
                        accountId = it.accountId,
                        currencyCode = it.currencyCode,
                        amountMinor = it.amountMinor,
                        exchangeRate = it.exchangeRate,
                        memo = it.memo
                    )
                }
            )
        )
        val nowIso = Instant.now().toString()
        enterpriseDao.upsertJournalDraft(
            draft.copy(
                status = "posted",
                postedJournalEntryId = result.entry.id,
                updatedAt = nowIso
            )
        )
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "post_journal_draft",
                entityTable = "journal_drafts",
                entityId = draftId,
                summary = "Posted draft $draftId -> JE#${result.entry.entryNumber} | hash=${draftHash.take(16)}",
                createdAt = nowIso
            )
        )
        result
    }

    // --- Versioned Posting Maps ---

    suspend fun resolveMappedAccountId(
        companyId: String,
        mapKey: String,
        expectedCurrencyCode: String? = null
    ): String {
        return ActorAuthorizationGuard.resolveVerifiedPostingMapAccountId(
            db = db,
            companyId = companyId,
            mapKey = mapKey,
            expectedCurrencyCode = expectedCurrencyCode
        )
    }

    suspend fun updatePostingMap(
        companyId: String,
        mapKey: String,
        accountId: String,
        descriptionAr: String,
        descriptionEn: String,
        actorUserId: String
    ): PostingMapEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.LEDGER_POST)
        )
        val account = ActorAuthorizationGuard.verifyPostableAccount(
            db = db,
            companyId = companyId,
            accountId = accountId,
            label = "posting map '$mapKey' target"
        )
        val existing = enterpriseDao.getActivePostingMap(companyId, mapKey)
        val nextVersion = (existing?.version ?: 0) + 1
        val nowIso = Instant.now().toString()
        if (existing != null) {
            enterpriseDao.upsertPostingMap(existing.copy(isActive = false, updatedAt = nowIso))
        }
        val created = PostingMapEntity(
            id = "pm-${companyId.take(6)}-$mapKey-v$nextVersion",
            companyId = companyId,
            mapKey = mapKey,
            version = nextVersion,
            accountId = accountId,
            descriptionAr = descriptionAr,
            descriptionEn = descriptionEn,
            isActive = true,
            updatedAt = nowIso
        )
        enterpriseDao.upsertPostingMap(created)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_posting_map",
                entityTable = "posting_maps",
                entityId = created.id,
                summary = "$mapKey v$nextVersion -> ${account.code}",
                createdAt = nowIso
            )
        )
        created
    }

    // --- Subledger-to-GL Reconciliation & Audited Period Close ---

    suspend fun getSubledgerReconciliation(companyId: String): List<SubledgerReconciliationItem> {
        val ar = reportSqlDao.getArReconciliation(companyId)
        val ap = reportSqlDao.getApReconciliation(companyId)
        val inv = reportSqlDao.getInventoryReconciliation(companyId)
        val fa = reportSqlDao.getFixedAssetsReconciliation(companyId)

        return listOf(
            SubledgerReconciliationItem(
                key = "AR",
                titleAr = "الذمم المدينة (العملاء) مقابل الأستاذ",
                titleEn = "Accounts Receivable Subledger vs GL",
                subledgerMinor = ar.subledgerTotalMinor,
                glControlMinor = ar.glControlTotalMinor,
                varianceMinor = MoneyEngine.safeAdd(ar.subledgerTotalMinor, MoneyEngine.safeNegate(ar.glControlTotalMinor))
            ),
            SubledgerReconciliationItem(
                key = "AP",
                titleAr = "الذمم الدائنة (الموردون) مقابل الأستاذ",
                titleEn = "Accounts Payable Subledger vs GL",
                subledgerMinor = ap.subledgerTotalMinor,
                glControlMinor = ap.glControlTotalMinor,
                varianceMinor = MoneyEngine.safeAdd(ap.subledgerTotalMinor, MoneyEngine.safeNegate(ap.glControlTotalMinor))
            ),
            SubledgerReconciliationItem(
                key = "INV",
                titleAr = "تقييم المخزون مقابل حساب المخزون",
                titleEn = "Inventory Valuation vs GL Control",
                subledgerMinor = inv.subledgerTotalMinor,
                glControlMinor = inv.glControlTotalMinor,
                varianceMinor = MoneyEngine.safeAdd(inv.subledgerTotalMinor, MoneyEngine.safeNegate(inv.glControlTotalMinor))
            ),
            SubledgerReconciliationItem(
                key = "FA",
                titleAr = "صافي الأصول الثابتة مقابل الأستاذ",
                titleEn = "Fixed Assets Net Book Value vs GL",
                subledgerMinor = fa.subledgerTotalMinor,
                glControlMinor = fa.glControlTotalMinor,
                varianceMinor = MoneyEngine.safeAdd(fa.subledgerTotalMinor, MoneyEngine.safeNegate(fa.glControlTotalMinor))
            )
        )
    }

    suspend fun evaluatePeriodCloseChecklist(
        companyId: String,
        periodId: String
    ): PeriodCloseChecklist {
        val openDrafts = enterpriseDao.countOpenDraftsInPeriod(companyId, periodId)
        val globalImbalance = reportSqlDao.getGlobalBaseImbalance(companyId)
        val subledgers = getSubledgerReconciliation(companyId)
        return PeriodCloseChecklist(
            periodId = periodId,
            openDraftCount = openDrafts,
            globalBaseImbalanceMinor = globalImbalance,
            subledgerItems = subledgers
        )
    }

    suspend fun closeFiscalPeriodWithChecklist(
        companyId: String,
        periodId: String,
        reason: String,
        actorUserId: String
    ): PeriodCloseLogEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_CLOSE_PERIOD
        )
        val period = ledgerDao.getFiscalPeriod(companyId, periodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        if (period.status != FiscalPeriodStatus.OPEN.dbValue) {
            throw LedgerConstraintException("42501", "Only OPEN periods can be closed.")
        }
        val checklist = evaluatePeriodCloseChecklist(companyId, periodId)
        if (checklist.openDraftCount > 0) {
            throw LedgerConstraintException(
                "CLOSE_CHECKLIST_BLOCKED",
                "Cannot close period '${period.code}': ${checklist.openDraftCount} unposted journal drafts remain."
            )
        }
        if (checklist.globalBaseImbalanceMinor != 0L) {
            throw LedgerConstraintException(
                "CLOSE_CHECKLIST_BLOCKED",
                "Cannot close period '${period.code}': global ledger base imbalance detected."
            )
        }
        val nowIso = Instant.now().toString()
        ledgerDao.updateFiscalPeriod(period.copy(status = FiscalPeriodStatus.CLOSED.dbValue, closedAt = nowIso))
        val totalSubVariance = checklist.subledgerItems.fold(0L) { acc, item ->
            MoneyEngine.safeAdd(acc, kotlin.math.abs(item.varianceMinor))
        }
        val log = PeriodCloseLogEntity(
            id = "pcl-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            fiscalPeriodId = periodId,
            action = "close",
            unpostedDraftCount = checklist.openDraftCount,
            subledgerVarianceMinor = totalSubVariance,
            closingJournalEntryId = null,
            reason = reason.trim().ifEmpty { "إقفال دوري للفترة ${period.code}" },
            actorUserId = verifiedActor.id,
            approvedByUserId = verifiedActor.id,
            createdAt = nowIso
        )
        enterpriseDao.insertPeriodCloseLog(log)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "close_period_checklist",
                entityTable = "fiscal_periods",
                entityId = periodId,
                summary = "Closed ${period.code} (drafts=0, imbalance=0)",
                createdAt = nowIso
            )
        )
        log
    }

    suspend fun reopenFiscalPeriodAudited(
        companyId: String,
        periodId: String,
        reason: String,
        actorUserId: String,
        approverUserId: String
    ): PeriodCloseLogEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireActiveMember(db, companyId, actorUserId)
        val verifiedApprover = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = approverUserId,
            permission = MizanPermission.LEDGER_REOPEN_PERIOD
        )
        val period = ledgerDao.getFiscalPeriod(companyId, periodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        if (period.status == FiscalPeriodStatus.LOCKED.dbValue) {
            throw LedgerConstraintException("42501", "Permanently LOCKED period cannot be reopened.")
        }
        if (reason.trim().length < 4) {
            throw LedgerConstraintException("22P02", "A documented reason is required to reopen a closed period.")
        }
        val nowIso = Instant.now().toString()
        ledgerDao.updateFiscalPeriod(period.copy(status = FiscalPeriodStatus.OPEN.dbValue, closedAt = null))
        val log = PeriodCloseLogEntity(
            id = "pcl-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            fiscalPeriodId = periodId,
            action = "reopen",
            unpostedDraftCount = 0,
            subledgerVarianceMinor = 0L,
            closingJournalEntryId = null,
            reason = reason.trim(),
            actorUserId = verifiedActor.id,
            approvedByUserId = verifiedApprover.id,
            createdAt = nowIso
        )
        enterpriseDao.insertPeriodCloseLog(log)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedApprover.id,
                action = "reopen_period_audited",
                entityTable = "fiscal_periods",
                entityId = periodId,
                summary = "Reopened ${period.code}: ${reason.trim()}",
                createdAt = nowIso
            )
        )
        log
    }

    // --- Annual Close to Retained Earnings (CLOSE) ---

    suspend fun runAnnualClose(
        companyId: String,
        fiscalPeriodId: String,
        closeDate: String,
        actorUserId: String
    ): PostedJournalResult = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_CLOSE_PERIOD
        )
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val baseCode = company.baseCurrencyCode
        val retainedAccountId = resolveMappedAccountId(companyId, PostingMapKeys.RETAINED_EARNINGS, baseCode)

        val accounts = ledgerDao.getAccounts(companyId)
        val postings = ledgerDao.getPostings(companyId)
        val byAcc = postings.groupBy { it.accountId }

        val closingLines = mutableListOf<PostingDraftLine>()
        var netToRetained = 0L

        accounts.filter {
            it.isPostable && it.currencyCode == baseCode &&
                (it.accountType == AccountType.REVENUE.dbValue || it.accountType == AccountType.EXPENSE.dbValue)
        }.forEach { acc ->
            val net = byAcc[acc.id].orEmpty().fold(0L) { s, p -> MoneyEngine.safeAdd(s, p.amountMinor) }
            if (net != 0L) {
                val offset = MoneyEngine.safeNegate(net)
                closingLines.add(
                    PostingDraftLine(
                        accountId = acc.id,
                        currencyCode = baseCode,
                        amountMinor = offset,
                        exchangeRate = "1.000000",
                        memo = "إقفال حساب ${acc.code} — ${acc.nameAr}"
                    )
                )
                netToRetained = MoneyEngine.safeAdd(netToRetained, net)
            }
        }

        if (closingLines.isEmpty()) {
            throw LedgerConstraintException("23514", "No open revenue or expense balances to close.")
        }
        if (netToRetained != 0L) {
            closingLines.add(
                PostingDraftLine(
                    accountId = retainedAccountId,
                    currencyCode = baseCode,
                    amountMinor = netToRetained,
                    exchangeRate = "1.000000",
                    memo = "ترحيل صافي نتيجة الفترة إلى الأرباح المبقاة"
                )
            )
        }

        val closeHash = OperationRequestHashGuard.hashAnnualClose(
            companyId = companyId,
            fiscalPeriodId = fiscalPeriodId,
            retainedEarningsAccountId = retainedAccountId,
            closingDate = closeDate
        )
        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = closeDate,
                description = "قيد إقفال السنة/الفترة المالية وترحيل صافي الربح للأرباح المبقاة",
                idempotencyKey = "annual-close-$companyId-$fiscalPeriodId-$closeDate",
                actorUserId = verifiedActor.id,
                lines = closingLines
            )
        )

        val nowIso = Instant.now().toString()
        enterpriseDao.insertPeriodCloseLog(
            PeriodCloseLogEntity(
                id = "pcl-${UUID.randomUUID().toString().take(8)}",
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                action = "annual_close",
                unpostedDraftCount = 0,
                subledgerVarianceMinor = 0L,
                closingJournalEntryId = posted.entry.id,
                reason = "إقفال الإيرادات والمصروفات إلى الأرباح المبقاة | hash=${closeHash.take(16)}",
                actorUserId = verifiedActor.id,
                approvedByUserId = verifiedActor.id,
                createdAt = nowIso
            )
        )
        posted
    }

    // --- Period-End Unrealized FX Revaluation (FX-UNREALIZED) ---

    suspend fun runUnrealizedFxRevaluation(
        companyId: String,
        fiscalPeriodId: String,
        asOfDate: String,
        foreignCurrencyCode: String,
        closingRateRaw: String,
        actorUserId: String,
        counterpartyBaseAccountId: String? = null
    ): FxRevaluationRunEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_FX_REVALUE
        )
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val baseCode = company.baseCurrencyCode
        if (foreignCurrencyCode == baseCode) {
            throw LedgerConstraintException("23514", "Cannot revalue base currency against itself.")
        }
        val currencies = ledgerDao.getCurrencies(companyId).associateBy { it.code }
        val foreignCur = currencies[foreignCurrencyCode]
            ?: throw LedgerConstraintException("23503", "Currency '$foreignCurrencyCode' not found.")
        val baseCur = currencies[baseCode]
            ?: throw LedgerConstraintException("23503", "Base currency '$baseCode' not found.")
        val closingRate = MoneyEngine.normalizeExchangeRate(closingRateRaw)

        val fxGainLossAccountId = resolveMappedAccountId(companyId, PostingMapKeys.FX_GAIN_LOSS, baseCode)
        val fxReserveBaseAccountId = if (!counterpartyBaseAccountId.isNullOrBlank()) {
            val verifiedBaseAcc = ActorAuthorizationGuard.verifyPostableAccount(
                db = db,
                companyId = companyId,
                accountId = counterpartyBaseAccountId,
                label = "FX revaluation base counterparty account",
                expectedCurrencyCode = baseCode
            )
            if (verifiedBaseAcc.isFxPosition) {
                throw LedgerConstraintException("23514", "FX revaluation base counterparty account cannot be an FX position account.")
            }
            verifiedBaseAcc.id
        } else {
            resolveMappedAccountId(companyId, PostingMapKeys.AR_CONTROL, baseCode)
        }

        val foreignMonetaryAccounts = ledgerDao.getAccounts(companyId).filter {
            it.currencyCode == foreignCurrencyCode && it.isPostable && !it.isFxPosition
        }
        val allPostings = ledgerDao.getPostings(companyId)

        var totalDeltaBase = 0L
        foreignMonetaryAccounts.forEach { acc ->
            val accPostings = allPostings.filter { it.accountId == acc.id }
            val foreignNet = accPostings.fold(0L) { s, p -> MoneyEngine.safeAdd(s, p.amountMinor) }
            val carryingBase = accPostings.fold(0L) { s, p -> MoneyEngine.safeAdd(s, p.baseAmountMinor) }
            if (foreignNet != 0L) {
                val revaluedBase = MoneyEngine.convertMinorToBase(
                    amountMinor = foreignNet,
                    exchangeRate = closingRate,
                    currencyScale = foreignCur.minorUnitScale,
                    baseScale = baseCur.minorUnitScale
                )
                val delta = MoneyEngine.safeAdd(revaluedBase, MoneyEngine.safeNegate(carryingBase))
                totalDeltaBase = MoneyEngine.safeAdd(totalDeltaBase, delta)
            }
        }

        if (totalDeltaBase == 0L) {
            throw LedgerConstraintException("23514", "No unrealized FX revaluation variance for $foreignCurrencyCode at rate $closingRate.")
        }

        val lines = listOf(
            PostingDraftLine(
                accountId = fxReserveBaseAccountId,
                currencyCode = baseCode,
                amountMinor = totalDeltaBase,
                exchangeRate = "1.000000",
                memo = "تسوية إعادة تقييم أرصدة $foreignCurrencyCode بسعر $closingRate"
            ),
            PostingDraftLine(
                accountId = fxGainLossAccountId,
                currencyCode = baseCode,
                amountMinor = MoneyEngine.safeNegate(totalDeltaBase),
                exchangeRate = "1.000000",
                memo = "فروق إعادة تقييم عملة غير محققة ($foreignCurrencyCode)"
            )
        )

        val fxHash = OperationRequestHashGuard.hashFxRevaluation(
            companyId = companyId,
            fiscalPeriodId = fiscalPeriodId,
            revalDate = asOfDate,
            foreignCurrencyCode = foreignCurrencyCode,
            closingRateDecimal = closingRate,
            fxGainLossAccountId = fxGainLossAccountId
        )
        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = asOfDate,
                description = "إعادة تقييم أرصدة $foreignCurrencyCode بسعر إقفال $closingRate (FX-UNREALIZED)",
                idempotencyKey = "fx-reval-$companyId-$foreignCurrencyCode-$asOfDate-$closingRate",
                actorUserId = verifiedActor.id,
                lines = lines
            )
        )

        val nowIso = Instant.now().toString()
        val run = FxRevaluationRunEntity(
            id = "fxr-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            fiscalPeriodId = fiscalPeriodId,
            asOfDate = asOfDate,
            currencyCode = foreignCurrencyCode,
            closingRate = closingRate,
            netAdjustmentBaseMinor = totalDeltaBase,
            journalEntryId = posted.entry.id,
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )
        enterpriseDao.insertFxRevaluationRun(run)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "fx_unrealized_revaluation",
                entityTable = "fx_revaluation_runs",
                entityId = run.id,
                summary = "$foreignCurrencyCode @ $closingRate delta=$totalDeltaBase | hash=${fxHash.take(16)}",
                createdAt = nowIso
            )
        )
        run
    }
}
