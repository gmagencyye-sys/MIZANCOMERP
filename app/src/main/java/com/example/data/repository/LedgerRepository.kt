package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.EntryCounterEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.PostingEntity
import com.example.domain.model.AccountType
import com.example.domain.model.FiscalPeriodStatus
import com.example.domain.model.NormalBalance
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import java.time.Instant
import java.util.UUID

data class PostedJournalResult(
    val entry: JournalEntryEntity,
    val postings: List<PostingEntity>,
    val replayed: Boolean
)

class LedgerRepository(private val db: MizanDatabase) {
    private val dao = db.ledgerDao()

    fun observeCompanies(): Flow<List<CompanyEntity>> = dao.observeCompanies()
    fun observeCurrencies(companyId: String): Flow<List<CurrencyEntity>> = dao.observeCurrencies(companyId)
    fun observeExchangeRates(companyId: String): Flow<List<ExchangeRateEntity>> = dao.observeExchangeRates(companyId)
    fun observeFiscalPeriods(companyId: String): Flow<List<FiscalPeriodEntity>> = dao.observeFiscalPeriods(companyId)
    fun observeAccounts(companyId: String): Flow<List<LedgerAccountEntity>> = dao.observeAccounts(companyId)
    fun observeJournalEntries(companyId: String): Flow<List<JournalEntryEntity>> = dao.observeJournalEntries(companyId)
    fun observePostings(companyId: String): Flow<List<PostingEntity>> = dao.observePostings(companyId)
    fun observeAuditLogs(companyId: String): Flow<List<AuditLogEntity>> = dao.observeAuditLogs(companyId)

    suspend fun postJournalEntry(command: PostJournalEntryCommand): PostedJournalResult {
        return db.withTransaction {
            val requiredPerm = if (command.reversalOfId != null) {
                MizanPermission.LEDGER_REVERSE
            } else {
                MizanPermission.LEDGER_POST
            }
            ActorAuthorizationGuard.requireAuthorizedActor(
                db = db,
                companyId = command.companyId,
                actorUserId = command.actorUserId,
                permission = requiredPerm
            )
            postJournalEntryInternal(command)
        }
    }

    /**
     * Core double-entry commit kernel. Must be invoked inside a Room transaction by an
     * authorized repository caller. Always verifies live active membership & tenant isolation.
     */
    internal suspend fun postJournalEntryInternal(command: PostJournalEntryCommand): PostedJournalResult {
        val verifiedActor = ActorAuthorizationGuard.requireActiveMember(
            db = db,
            companyId = command.companyId,
            actorUserId = command.actorUserId
        )
        val desc = command.description.trim()
        if (desc.length < 3) {
            throw LedgerConstraintException("22P02", "Description must be at least 3 characters.")
        }
        val idemKey = command.idempotencyKey.trim()
        if (idemKey.length < 4) {
            throw LedgerConstraintException("22P02", "Idempotency key is required (min 4 chars).")
        }
        if (command.lines.size < 2) {
            throw LedgerConstraintException("23514", "Double-entry journal requires at least 2 posting lines.")
        }

        val company = dao.getCompanyById(command.companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val currencies = dao.getCurrencies(command.companyId).associateBy { it.code }
        val baseCurrency = currencies[company.baseCurrencyCode]
            ?: throw LedgerConstraintException("23514", "Base currency '${company.baseCurrencyCode}' is not configured.")

        data class NormalizedLine(
            val account: LedgerAccountEntity,
            val currencyCode: String,
            val amountMinor: Long,
            val exchangeRate: String,
            val baseAmountMinor: Long,
            val memo: String
        )

        val normalizedLines = mutableListOf<NormalizedLine>()

        command.lines.forEachIndexed { idx, line ->
            if (line.amountMinor == 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: amount cannot be zero.")
            }
            val account = dao.getAccountById(command.companyId, line.accountId)
                ?: throw LedgerConstraintException("23503", "Line ${idx + 1}: account not found.")
            if (!account.isActive || account.isArchived) {
                throw LedgerConstraintException("42501", "Line ${idx + 1}: account '${account.code}' is inactive or archived.")
            }
            if (!account.isPostable) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: account '${account.code}' is a non-postable summary group account.")
            }
            if (account.currencyCode != line.currencyCode) {
                throw LedgerConstraintException(
                    "23514",
                    "Line ${idx + 1}: currency '${line.currencyCode}' does not match account '${account.code}' (${account.currencyCode})."
                )
            }
            val currency = currencies[line.currencyCode]
                ?: throw LedgerConstraintException("23503", "Currency '${line.currencyCode}' is not configured.")

            val normalizedRate = MoneyEngine.normalizeExchangeRate(line.exchangeRate)
            val baseAmountMinor = if (line.currencyCode == baseCurrency.code) {
                if (normalizedRate != "1.000000") {
                    throw LedgerConstraintException(
                        "23514",
                        "Base currency (${baseCurrency.code}) requires exchange rate 1.000000."
                    )
                }
                line.amountMinor
            } else {
                MoneyEngine.convertMinorToBase(
                    amountMinor = line.amountMinor,
                    exchangeRate = normalizedRate,
                    currencyScale = currency.minorUnitScale,
                    baseScale = baseCurrency.minorUnitScale
                )
            }

            if ((line.amountMinor > 0L && baseAmountMinor <= 0L) ||
                (line.amountMinor < 0L && baseAmountMinor >= 0L)
            ) {
                throw LedgerConstraintException(
                    "23514",
                    "Line ${idx + 1}: converted base amount must keep the same debit/credit sign."
                )
            }

            normalizedLines.add(
                NormalizedLine(
                    account = account,
                    currencyCode = line.currencyCode,
                    amountMinor = line.amountMinor,
                    exchangeRate = normalizedRate,
                    baseAmountMinor = baseAmountMinor,
                    memo = line.memo.trim()
                )
            )
        }

        val requestHash = MoneyEngine.computeCanonicalRequestHash(
            companyId = command.companyId,
            fiscalPeriodId = command.fiscalPeriodId,
            entryDate = command.entryDate,
            description = desc,
            reversalOfId = command.reversalOfId,
            lines = normalizedLines.map { l ->
                MoneyEngine.CanonicalPostingLine(
                    accountId = l.account.id,
                    currencyCode = l.currencyCode,
                    amountMinor = l.amountMinor,
                    exchangeRate = l.exchangeRate,
                    baseAmountMinor = l.baseAmountMinor,
                    memo = l.memo
                )
            }
        )

        // Idempotency check
        val existingByKey = dao.getJournalEntryByIdempotencyKey(command.companyId, idemKey)
        if (existingByKey != null) {
            if (existingByKey.requestHash.isNotBlank() && existingByKey.requestHash == requestHash) {
                val existingPostings = dao.getPostingsForEntry(command.companyId, existingByKey.id)
                return PostedJournalResult(existingByKey, existingPostings, replayed = true)
            }
            throw LedgerConstraintException(
                "IDEMPOTENCY_CONFLICT",
                "Idempotency key '$idemKey' was already used for entry #${existingByKey.entryNumber} with a different payload."
            )
        }

        // Fiscal period validation
        val period = dao.getFiscalPeriod(command.companyId, command.fiscalPeriodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        if (period.status != FiscalPeriodStatus.OPEN.dbValue) {
            throw LedgerConstraintException(
                "42501",
                "Cannot post to ${period.status} fiscal period '${period.code}'."
            )
        }
        if (command.entryDate < period.startDate || command.entryDate > period.endDate) {
            throw LedgerConstraintException(
                "22007",
                "Entry date ${command.entryDate} is outside fiscal period '${period.code}' (${period.startDate}..${period.endDate})."
            )
        }

        // Reversal validation
        if (command.reversalOfId != null) {
            val original = dao.getJournalEntryById(command.companyId, command.reversalOfId)
                ?: throw LedgerConstraintException("23503", "Original entry to reverse was not found.")
            if (original.reversalOfId != null) {
                throw LedgerConstraintException("23514", "Cannot reverse an entry that is already a reversal.")
            }
            if (command.entryDate < original.entryDate) {
                throw LedgerConstraintException(
                    "23514",
                    "Reversal date (${command.entryDate}) cannot precede original entry date (${original.entryDate})."
                )
            }
            val alreadyReversed = dao.getReversalForEntry(original.id)
            if (alreadyReversed != null) {
                throw LedgerConstraintException(
                    "23505",
                    "Entry #${original.entryNumber} was already reversed by entry #${alreadyReversed.entryNumber}."
                )
            }
            val originalPostings = dao.getPostingsForEntry(command.companyId, original.id)
            val expectedSigs = originalPostings.map {
                "${it.accountId}|${it.currencyCode}|${MoneyEngine.safeNegate(it.amountMinor)}|${it.exchangeRate}|${MoneyEngine.safeNegate(it.baseAmountMinor)}"
            }.sorted()
            val actualSigs = normalizedLines.map {
                "${it.account.id}|${it.currencyCode}|${it.amountMinor}|${it.exchangeRate}|${it.baseAmountMinor}"
            }.sorted()
            if (expectedSigs != actualSigs) {
                throw LedgerConstraintException(
                    "23514",
                    "Reversal postings must be an exact sign-inverted mirror of the original entry with identical historical rates."
                )
            }
        }

        // Strict double-entry balance and FX position rules (shared pure validator)
        MoneyEngine.validateDoubleEntryPostings(
            baseCurrencyCode = baseCurrency.code,
            lines = normalizedLines.map { l ->
                MoneyEngine.ValidatedPostingLine(
                    accountId = l.account.id,
                    currencyCode = l.currencyCode,
                    amountMinor = l.amountMinor,
                    exchangeRate = l.exchangeRate,
                    baseAmountMinor = l.baseAmountMinor,
                    isFxPosition = l.account.isFxPosition || l.account.accountType == AccountType.FX_POSITION.dbValue
                )
            }
        )

        // Atomic counter increment
        val currentCounter = dao.getCounter(command.companyId) ?: EntryCounterEntity(command.companyId)
        val nextEntryNumber = currentCounter.lastEntryNumber + 1L
        val nextTxid = currentCounter.lastTxid + 1L
        dao.upsertCounter(
            currentCounter.copy(
                lastEntryNumber = nextEntryNumber,
                lastTxid = nextTxid
            )
        )

        val nowIso = Instant.now().toString()
        val entryId = "je-${command.companyId.take(8)}-$nextEntryNumber-${UUID.randomUUID().toString().take(6)}"
        val entry = JournalEntryEntity(
            id = entryId,
            companyId = command.companyId,
            fiscalPeriodId = command.fiscalPeriodId,
            entryNumber = nextEntryNumber,
            entryDate = command.entryDate,
            description = desc,
            idempotencyKey = idemKey,
            requestHash = requestHash,
            postedTxid = nextTxid,
            reversalOfId = command.reversalOfId,
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )

        val postings = normalizedLines.mapIndexed { idx, l ->
            PostingEntity(
                id = "$entryId-p${idx + 1}",
                companyId = command.companyId,
                journalEntryId = entryId,
                accountId = l.account.id,
                lineNo = idx + 1,
                currencyCode = l.currencyCode,
                amountMinor = l.amountMinor,
                exchangeRate = l.exchangeRate,
                baseAmountMinor = l.baseAmountMinor,
                memo = l.memo
            )
        }

        dao.insertJournalEntry(entry)
        dao.insertPostings(postings)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = command.companyId,
                actorUserId = verifiedActor.id,
                action = if (command.reversalOfId != null) "reverse_journal" else "post_journal",
                entityTable = "journal_entries",
                entityId = entryId,
                summary = "#$nextEntryNumber — $desc",
                idempotencyKey = idemKey,
                createdAt = nowIso
            )
        )
        return PostedJournalResult(entry, postings, replayed = false)
    }

    suspend fun reverseJournalEntry(
        companyId: String,
        originalEntryId: String,
        fiscalPeriodId: String,
        reversalDate: String,
        reason: String? = null,
        idempotencyKey: String = "rev-$originalEntryId-${UUID.randomUUID().toString().take(8)}",
        actorUserId: String
    ): PostedJournalResult = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_REVERSE
        )
        val original = dao.getJournalEntryById(companyId, originalEntryId)
            ?: throw LedgerConstraintException("23503", "Original journal entry not found.")
        val originalPostings = dao.getPostingsForEntry(companyId, original.id)
        val desc = reason?.trim().takeUnless { it.isNullOrEmpty() }
            ?: "عكس القيد #${original.entryNumber}: ${original.description}"

        postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = reversalDate,
                description = desc,
                idempotencyKey = idempotencyKey,
                reversalOfId = original.id,
                actorUserId = verifiedActor.id,
                lines = originalPostings.map { p ->
                    com.example.domain.model.PostingDraftLine(
                        accountId = p.accountId,
                        currencyCode = p.currencyCode,
                        amountMinor = MoneyEngine.safeNegate(p.amountMinor),
                        exchangeRate = p.exchangeRate,
                        memo = "عكس: ${p.memo.ifEmpty { original.description }}"
                    )
                }
            )
        )
    }

    suspend fun createAccount(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        accountType: AccountType,
        normalBalance: NormalBalance,
        currencyCode: String,
        parentAccountId: String? = null,
        isPostable: Boolean = true,
        actorUserId: String
    ): LedgerAccountEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_POST
        )
        val cleanCode = code.trim()
        val cleanAr = nameAr.trim()
        val cleanEn = nameEn.trim().ifEmpty { cleanAr }
        if (cleanCode.isEmpty() || cleanAr.isEmpty()) {
            throw LedgerConstraintException("23514", "Account code and name are required.")
        }
        if (dao.getAccountByCode(companyId, cleanCode) != null) {
            throw LedgerConstraintException("23505", "Account code '$cleanCode' already exists.")
        }
        if (dao.getCurrency(companyId, currencyCode) == null) {
            throw LedgerConstraintException("23503", "Currency '$currencyCode' is not configured.")
        }
        if (parentAccountId != null) {
            val parent = dao.getAccountById(companyId, parentAccountId)
                ?: throw LedgerConstraintException("23503", "Parent account not found.")
            if (parent.accountType != accountType.dbValue) {
                throw LedgerConstraintException("23514", "Child account type must match parent '${parent.code}'.")
            }
        }
        val entity = LedgerAccountEntity(
            id = "acc-${companyId.take(6)}-$cleanCode-${UUID.randomUUID().toString().take(4)}",
            companyId = companyId,
            code = cleanCode,
            nameAr = cleanAr,
            nameEn = cleanEn,
            accountType = accountType.dbValue,
            normalBalance = normalBalance.dbValue,
            currencyCode = currencyCode,
            isFxPosition = accountType == AccountType.FX_POSITION,
            isActive = true,
            parentAccountId = parentAccountId,
            isPostable = isPostable
        )
        dao.insertAccount(entity)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_account",
                entityTable = "ledger_accounts",
                entityId = entity.id,
                summary = "$cleanCode — $cleanAr ($currencyCode)",
                createdAt = Instant.now().toString()
            )
        )
        entity
    }

    suspend fun toggleAccountActive(
        companyId: String,
        accountId: String,
        actorUserId: String
    ): LedgerAccountEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.LEDGER_POST
        )
        val existing = dao.getAccountById(companyId, accountId)
            ?: throw LedgerConstraintException("23503", "Account not found.")
        val updated = existing.copy(isActive = !existing.isActive)
        dao.updateAccount(updated)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_account",
                entityTable = "ledger_accounts",
                entityId = updated.id,
                summary = "${updated.code}: active=${updated.isActive}",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun createCurrency(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        symbol: String,
        minorUnitScale: Int,
        displayScale: Int,
        actorUserId: String
    ): CurrencyEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.LEDGER_POST)
        )
        val normalizedCode = code.trim().uppercase()
        if (!Regex("^[A-Z]{3}$").matches(normalizedCode)) {
            throw LedgerConstraintException("22P02", "Currency code must be 3 uppercase letters (e.g., EUR, AED).")
        }
        if (minorUnitScale !in 0..6) {
            throw LedgerConstraintException("23514", "Storage precision (minorUnitScale) must be between 0 and 6.")
        }
        if (displayScale !in 0..minorUnitScale) {
            throw LedgerConstraintException("23514", "displayScale ($displayScale) cannot exceed minorUnitScale ($minorUnitScale).")
        }
        if (dao.getCurrency(companyId, normalizedCode) != null) {
            throw LedgerConstraintException("23505", "Currency '$normalizedCode' already exists.")
        }
        val currency = CurrencyEntity(
            companyId = companyId,
            code = normalizedCode,
            nameAr = nameAr.trim().ifEmpty { normalizedCode },
            nameEn = nameEn.trim().ifEmpty { normalizedCode },
            symbol = symbol.trim().ifEmpty { normalizedCode },
            minorUnitScale = minorUnitScale,
            displayScale = displayScale,
            isBase = false,
            isActive = true
        )
        dao.insertCurrency(currency)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_currency",
                entityTable = "currencies",
                entityId = normalizedCode,
                summary = "$normalizedCode (scale=$minorUnitScale, display=$displayScale)",
                createdAt = Instant.now().toString()
            )
        )
        currency
    }

    suspend fun updateCurrencyDisplayScale(
        companyId: String,
        currencyCode: String,
        newDisplayScale: Int,
        actorUserId: String
    ): CurrencyEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.LEDGER_POST)
        )
        val current = dao.getCurrency(companyId, currencyCode)
            ?: throw LedgerConstraintException("23503", "Currency not found.")
        if (newDisplayScale !in 0..current.minorUnitScale) {
            throw LedgerConstraintException(
                "23514",
                "displayScale ($newDisplayScale) must be between 0 and minorUnitScale (${current.minorUnitScale})."
            )
        }
        val updated = current.copy(displayScale = newDisplayScale)
        dao.updateCurrency(updated)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_currency_display_scale",
                entityTable = "currencies",
                entityId = updated.code,
                summary = "${updated.code}: displayScale=$newDisplayScale",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun addExchangeRateRevision(
        companyId: String,
        fromCurrency: String,
        toCurrency: String,
        effectiveDate: String,
        rawRate: String,
        source: String = "manual",
        actorUserId: String
    ): ExchangeRateEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.LEDGER_POST, MizanPermission.LEDGER_FX_REVALUE, MizanPermission.SETTINGS_MANAGE)
        )
        if (fromCurrency == toCurrency) {
            throw LedgerConstraintException("23514", "Source and target currencies must differ.")
        }
        val normalized = MoneyEngine.normalizeExchangeRate(rawRate)
        val latest = dao.getLatestExchangeRate(companyId, fromCurrency, toCurrency)
        val nextRev = (latest?.revision ?: 0) + 1
        val entity = ExchangeRateEntity(
            id = "fx-${companyId.take(6)}-$fromCurrency-$toCurrency-r$nextRev-${UUID.randomUUID().toString().take(4)}",
            companyId = companyId,
            fromCurrency = fromCurrency,
            toCurrency = toCurrency,
            effectiveDate = effectiveDate,
            rate = normalized,
            source = source.trim().ifEmpty { "manual" },
            revision = nextRev,
            supersedesId = latest?.id,
            createdAt = Instant.now().toString()
        )
        dao.insertExchangeRate(entity)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "exchange_rate_revision",
                entityTable = "exchange_rates",
                entityId = entity.id,
                summary = "$fromCurrency/$toCurrency = $normalized (rev #$nextRev)",
                createdAt = entity.createdAt
            )
        )
        entity
    }

    suspend fun updateFiscalPeriodStatus(
        companyId: String,
        periodId: String,
        targetStatus: FiscalPeriodStatus,
        actorUserId: String
    ): FiscalPeriodEntity = db.withTransaction {
        val requiredPerm = if (targetStatus == FiscalPeriodStatus.OPEN) {
            MizanPermission.LEDGER_REOPEN_PERIOD
        } else {
            MizanPermission.LEDGER_CLOSE_PERIOD
        }
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = requiredPerm
        )
        val existing = dao.getFiscalPeriod(companyId, periodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        if (existing.status == FiscalPeriodStatus.LOCKED.dbValue) {
            throw LedgerConstraintException("42501", "Locked fiscal period '${existing.code}' cannot be modified.")
        }
        val updated = existing.copy(
            status = targetStatus.dbValue,
            closedAt = if (targetStatus == FiscalPeriodStatus.OPEN) null else Instant.now().toString()
        )
        dao.updateFiscalPeriod(updated)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = if (targetStatus == FiscalPeriodStatus.OPEN) "reopen_period" else "close_period",
                entityTable = "fiscal_periods",
                entityId = updated.id,
                summary = "${updated.code} -> ${targetStatus.dbValue}",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun createFiscalPeriod(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        startDate: String,
        endDate: String,
        actorUserId: String
    ): FiscalPeriodEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.LEDGER_CLOSE_PERIOD)
        )
        if (startDate > endDate) {
            throw LedgerConstraintException("23514", "Start date must be on or before end date.")
        }
        val existingPeriods = dao.getFiscalPeriods(companyId)
        val overlaps = existingPeriods.any { p -> startDate <= p.endDate && endDate >= p.startDate }
        if (overlaps) {
            throw LedgerConstraintException("23P01", "Fiscal period overlaps an existing period (EXCLUDE date range).")
        }
        val period = FiscalPeriodEntity(
            id = "fp-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            code = code.trim(),
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            startDate = startDate,
            endDate = endDate,
            status = FiscalPeriodStatus.OPEN.dbValue,
            closedAt = null
        )
        dao.insertFiscalPeriod(period)
        dao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_fiscal_period",
                entityTable = "fiscal_periods",
                entityId = period.id,
                summary = "${period.code} ($startDate..$endDate)",
                createdAt = Instant.now().toString()
            )
        )
        period
    }
}
