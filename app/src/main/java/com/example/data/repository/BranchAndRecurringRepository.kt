package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.InstallmentItemEntity
import com.example.data.local.entity.InstallmentPlanEntity
import com.example.data.local.entity.RecurringInvoiceTemplateEntity
import com.example.domain.inventory.WarehouseManagementRules
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.VoucherType
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.OperationRequestHashGuard
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

/**
 * Pure exact integer installment splitter — zero Float/Double.
 * Places any remainder minor units on the final installment so the exact sum always equals totalAmountMinor.
 */
object InstallmentMath {
    fun splitExactMinor(totalAmountMinor: Long, count: Int): List<Long> {
        require(totalAmountMinor > 0L) { "إجمالي الأقساط يجب أن يكون أكبر من الصفر" }
        require(count in 2..60) { "عدد الأقساط يجب أن يكون بين 2 و 60" }
        val base = totalAmountMinor / count.toLong()
        val remainder = totalAmountMinor - (base * count.toLong())
        return List(count) { idx ->
            if (idx == count - 1) base + remainder else base
        }
    }
}

class BranchAndRecurringRepository(
    private val db: MizanDatabase,
    private val commercialRepository: CommercialRepository
) {
    // --- Multi-Branch Management ---
    suspend fun createBranch(
        companyId: String,
        code: String,
        nameAr: String,
        nameEn: String,
        city: String,
        phone: String,
        managerName: String,
        actorUserId: String
    ): BranchEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.SETTINGS_MANAGE
        )
        val cleanName = nameAr.trim()
        require(cleanName.isNotBlank()) { "يرجى إدخال اسم الفرع" }
        val existing = db.growthDao().getBranches(companyId)
        val cleanCode = code.trim().uppercase().ifBlank {
            "B${(existing.size + 1).toString().padStart(2, '0')}"
        }
        val nowIso = Instant.now().toString()
        val branch = BranchEntity(
            id = "br-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            code = cleanCode,
            nameAr = cleanName,
            nameEn = nameEn.trim().ifBlank { cleanName },
            city = city.trim(),
            phone = phone.trim(),
            managerName = managerName.trim(),
            isMain = existing.isEmpty(),
            isActive = true,
            createdAt = nowIso
        )
        db.growthDao().insertBranch(branch)
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_branch",
                entityTable = "branches",
                entityId = branch.id,
                summary = "${branch.code} — ${branch.nameAr}",
                createdAt = nowIso
            )
        )
        branch
    }

    // --- Recurring Invoice Templates ---
    suspend fun createRecurringTemplate(
        companyId: String,
        branchId: String?,
        titleAr: String,
        partyId: String,
        invoiceType: String,
        frequency: String,
        currencyCode: String,
        itemId: String?,
        warehouseId: String?,
        lineDescription: String,
        qtyScaled: Long,
        unitPriceMinor: Long,
        taxRateBps: Int,
        firstRunDate: String,
        actorUserId: String
    ): RecurringInvoiceTemplateEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.COMMERCIAL_INVOICE
        )
        require(titleAr.trim().isNotBlank()) { "يرجى إدخال عنوان الفاتورة الدورية" }
        require(unitPriceMinor > 0L) { "السعر يجب أن يكون أكبر من الصفر" }
        val normalizedWarehouseId = warehouseId?.trim()?.ifBlank { null }
        if (normalizedWarehouseId != null) {
            val wh = db.commercialDao().getWarehouseById(companyId, normalizedWarehouseId)
                ?: throw LedgerConstraintException("23503", "Warehouse '$normalizedWarehouseId' not found.")
            WarehouseManagementRules.ensureWarehouseActiveForPosting(wh, "recurring invoice template")
        }
        val nowIso = Instant.now().toString()
        val template = RecurringInvoiceTemplateEntity(
            id = "rec-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            branchId = branchId,
            titleAr = titleAr.trim(),
            partyId = partyId,
            invoiceType = invoiceType,
            frequency = frequency,
            currencyCode = currencyCode,
            itemId = itemId,
            warehouseId = normalizedWarehouseId,
            lineDescription = lineDescription.trim().ifBlank { titleAr.trim() },
            qtyScaled = qtyScaled.coerceAtLeast(100L),
            unitPriceMinor = unitPriceMinor,
            taxRateBps = taxRateBps.coerceIn(0, 5000),
            nextRunDate = firstRunDate,
            lastRunDate = null,
            runsCompleted = 0,
            isActive = true,
            createdAt = nowIso
        )
        db.growthDao().insertRecurringTemplate(template)
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_recurring_template",
                entityTable = "recurring_invoice_templates",
                entityId = template.id,
                summary = "${template.titleAr} (${template.frequency})",
                createdAt = nowIso
            )
        )
        template
    }

    suspend fun toggleRecurringActive(
        template: RecurringInvoiceTemplateEntity,
        actorUserId: String
    ) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = template.companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.COMMERCIAL_INVOICE
        )
        val updated = template.copy(isActive = !template.isActive)
        db.growthDao().updateRecurringTemplate(updated)
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = template.companyId,
                actorUserId = verifiedActor.id,
                action = "toggle_recurring_template",
                entityTable = "recurring_invoice_templates",
                entityId = template.id,
                summary = "${template.titleAr}: isActive=${updated.isActive}",
                createdAt = Instant.now().toString()
            )
        )
    }

    /**
     * Issues a real double-entry invoice from a recurring template and advances nextRunDate
     * atomically inside ONE Room transaction (AUD-03).
     */
    suspend fun executeRecurringTemplateNow(
        template: RecurringInvoiceTemplateEntity,
        fiscalPeriodId: String,
        actorUserId: String
    ): String = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = template.companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.COMMERCIAL_INVOICE
        )
        template.warehouseId?.takeIf { it.isNotBlank() }?.let { whId ->
            val wh = db.commercialDao().getWarehouseById(template.companyId, whId)
                ?: throw LedgerConstraintException("23503", "Warehouse '$whId' not found.")
            WarehouseManagementRules.ensureWarehouseActiveForPosting(wh, "recurring invoice execution")
        }
        val runDate = LocalDate.now()
        val dueDate = runDate.plusDays(15)
        val invType = if (template.invoiceType == "purchase") InvoiceType.PURCHASE else InvoiceType.SALES
        val requestHash = OperationRequestHashGuard.hashRecurringExecution(
            companyId = template.companyId,
            templateId = template.id,
            dueDate = runDate.toString(),
            partyId = template.partyId,
            currencyCode = template.currencyCode,
            amountMinor = template.unitPriceMinor
        )
        val idemKey = "rec-run-${template.id}-${template.runsCompleted + 1}-${runDate}"
        val invoice = commercialRepository.postInvoiceInternal(
            PostInvoiceCommand(
                companyId = template.companyId,
                invoiceType = invType,
                partyId = template.partyId,
                fiscalPeriodId = fiscalPeriodId,
                issueDate = runDate.toString(),
                dueDate = dueDate.toString(),
                currencyCode = template.currencyCode,
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                settlementAccountId = null,
                notes = "فاتورة دورية: ${template.titleAr}",
                idempotencyKey = idemKey,
                actorUserId = verifiedActor.id,
                lines = listOf(
                    InvoiceLineCommand(
                        itemId = template.itemId,
                        warehouseId = template.warehouseId,
                        description = template.lineDescription,
                        qtyScaled = template.qtyScaled,
                        unitPriceMinor = template.unitPriceMinor,
                        discountMinor = 0L,
                        taxRateBps = template.taxRateBps
                    )
                ),
                branchId = template.branchId
            )
        )
        val nextDate = when (template.frequency) {
            "weekly" -> runDate.plusWeeks(1)
            "quarterly" -> runDate.plusMonths(3)
            "yearly" -> runDate.plusYears(1)
            else -> runDate.plusMonths(1)
        }
        db.growthDao().updateRecurringTemplate(
            template.copy(
                lastRunDate = runDate.toString(),
                nextRunDate = nextDate.toString(),
                runsCompleted = template.runsCompleted + 1
            )
        )
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = template.companyId,
                actorUserId = verifiedActor.id,
                action = "execute_recurring_template",
                entityTable = "recurring_invoice_templates",
                entityId = template.id,
                summary = "${invoice.invoiceNumber} | hash=${requestHash.take(16)}",
                idempotencyKey = idemKey,
                createdAt = Instant.now().toString()
            )
        )
        invoice.invoiceNumber
    }

    // --- Installment Schedules ---
    suspend fun createInstallmentPlan(
        companyId: String,
        branchId: String?,
        invoiceId: String?,
        partyId: String,
        currencyCode: String,
        totalAmountMinor: Long,
        installmentCount: Int,
        startDateIso: String,
        actorUserId: String
    ): InstallmentPlanEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.COMMERCIAL_INVOICE
        )
        val amounts = InstallmentMath.splitExactMinor(totalAmountMinor, installmentCount)
        val start = try { LocalDate.parse(startDateIso) } catch (_: Exception) { LocalDate.now() }
        val planId = "inst-${UUID.randomUUID().toString().take(8)}"
        val planNo = "PLAN-${UUID.randomUUID().toString().take(5).uppercase()}"
        val nowIso = Instant.now().toString()

        val plan = InstallmentPlanEntity(
            id = planId,
            companyId = companyId,
            branchId = branchId,
            invoiceId = invoiceId,
            partyId = partyId,
            planNumber = planNo,
            currencyCode = currencyCode,
            totalAmountMinor = totalAmountMinor,
            paidAmountMinor = 0L,
            installmentCount = installmentCount,
            startDate = start.toString(),
            status = "active",
            createdAt = nowIso
        )

        val items = amounts.mapIndexed { idx, amt ->
            InstallmentItemEntity(
                id = "inst-it-${UUID.randomUUID().toString().take(8)}",
                companyId = companyId,
                planId = planId,
                installmentNo = idx + 1,
                dueDate = start.plusMonths(idx.toLong()).toString(),
                amountMinor = amt,
                paidMinor = 0L,
                status = "pending"
            )
        }

        db.growthDao().insertInstallmentPlan(plan)
        db.growthDao().insertInstallmentItems(items)
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_installment_plan",
                entityTable = "installment_plans",
                entityId = plan.id,
                summary = "${plan.planNumber}: $totalAmountMinor $currencyCode ($installmentCount installments)",
                createdAt = nowIso
            )
        )
        plan
    }

    /**
     * Collects an installment by posting a real double-entry Receipt Voucher (Debit Cash/Bank, Credit AR)
     * and updating the installment item & parent plan balances atomically inside ONE Room transaction (AUD-03).
     */
    suspend fun collectInstallment(
        plan: InstallmentPlanEntity,
        item: InstallmentItemEntity,
        fiscalPeriodId: String,
        treasuryAccountId: String,
        arAccountId: String,
        actorUserId: String
    ): String = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = plan.companyId,
            actorUserId = actorUserId,
            permission = com.example.domain.security.MizanPermission.TREASURY_VOUCHER
        )
        if (item.companyId != plan.companyId || item.planId != plan.id) {
            throw LedgerConstraintException("403_TENANT", "Installment item does not belong to the specified plan/company.")
        }
        require(item.status != "paid") { "تم تحصيل هذا القسط مسبقاً" }
        val today = LocalDate.now().toString()
        val requestHash = OperationRequestHashGuard.hashInstallmentCollection(
            companyId = plan.companyId,
            planId = plan.id,
            itemId = item.id,
            installmentNo = item.installmentNo,
            dueDate = item.dueDate,
            currencyCode = plan.currencyCode,
            amountMinor = item.amountMinor,
            treasuryAccountId = treasuryAccountId
        )
        val idemKey = "inst-pay-${item.id}"
        val voucher = commercialRepository.postVoucherInternal(
            PostVoucherCommand(
                companyId = plan.companyId,
                voucherType = VoucherType.RECEIPT,
                voucherDate = today,
                fiscalPeriodId = fiscalPeriodId,
                treasuryAccountId = treasuryAccountId,
                counterpartyAccountId = arAccountId,
                partyId = plan.partyId,
                currencyCode = plan.currencyCode,
                exchangeRate = "1.000000",
                amountMinor = item.amountMinor,
                description = "تحصيل القسط رقم ${item.installmentNo} من خطة الأقساط ${plan.planNumber}",
                idempotencyKey = idemKey,
                actorUserId = verifiedActor.id,
                branchId = plan.branchId
            )
        )

        val nowIso = Instant.now().toString()
        db.growthDao().updateInstallmentItem(
            item.copy(
                paidMinor = item.amountMinor,
                status = "paid",
                voucherId = voucher.id,
                paidAt = nowIso
            )
        )
        val updatedPaid = plan.paidAmountMinor + item.amountMinor
        val newStatus = if (updatedPaid >= plan.totalAmountMinor) "completed" else "active"
        db.growthDao().updateInstallmentPlan(
            plan.copy(
                paidAmountMinor = updatedPaid,
                status = newStatus
            )
        )
        db.ledgerDao().insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = plan.companyId,
                actorUserId = verifiedActor.id,
                action = "collect_installment",
                entityTable = "installment_items",
                entityId = item.id,
                summary = "${plan.planNumber} #${item.installmentNo} -> ${voucher.voucherNumber} | hash=${requestHash.take(16)}",
                idempotencyKey = idemKey,
                createdAt = nowIso
            )
        )
        voucher.voucherNumber
    }
}
