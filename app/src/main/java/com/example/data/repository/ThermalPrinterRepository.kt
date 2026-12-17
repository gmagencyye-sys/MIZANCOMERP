package com.example.data.repository

import android.content.Context
import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.printing.ArabicBitmapRasterizer
import com.example.domain.printing.ThermalPrinterTransport
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import java.time.Instant
import java.util.UUID

class ThermalPrinterRepository(
    private val db: MizanDatabase,
    private val transportSender: suspend (Context, PrinterProfileEntity, ByteArray) -> Unit = { ctx, prof, bytes ->
        ThermalPrinterTransport.sendRawBytes(ctx, prof, bytes)
    }
) {
    private val v7Dao = db.printingAndAttachmentsV7Dao()
    private val ledgerDao = db.ledgerDao()

    fun observePrinterProfiles(companyId: String): Flow<List<PrinterProfileEntity>> =
        v7Dao.observePrinterProfiles(companyId)

    suspend fun getDefaultOrFirstProfile(companyId: String): PrinterProfileEntity? {
        return v7Dao.getDefaultPrinterProfile(companyId)
            ?: v7Dao.getPrinterProfiles(companyId).firstOrNull()
    }

    suspend fun savePrinterProfile(
        companyId: String,
        existingId: String?,
        name: String,
        transportType: String,
        paperWidthMm: Int,
        bluetoothAddress: String,
        tcpHost: String,
        tcpPort: Int,
        usbVendorId: Int,
        usbProductId: Int,
        useArabicRaster: Boolean,
        autoCut: Boolean,
        openCashDrawer: Boolean,
        copies: Int,
        headerText: String,
        footerText: String,
        isDefault: Boolean,
        actorUserId: String
    ): PrinterProfileEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.POS_OPERATE)
        )
        val cleanName = name.trim()
        if (cleanName.isBlank()) {
            throw LedgerConstraintException("23514", "اسم الطابعة مطلوب")
        }
        val normalizedTransport = transportType.trim().lowercase()
        if (normalizedTransport !in setOf("bluetooth", "tcp_lan", "usb_otg")) {
            throw LedgerConstraintException("23514", "نوع منفذ الطابعة غير صالح")
        }
        val validPaper = when {
            paperWidthMm <= 52 -> 50
            paperWidthMm <= 64 -> 58
            else -> 80
        }
        val nowIso = Instant.now().toString()
        val id = existingId?.takeIf { it.isNotBlank() } ?: "prn-${UUID.randomUUID().toString().take(8)}"
        val previous = if (!existingId.isNullOrBlank()) v7Dao.getPrinterProfileById(companyId, existingId) else null
        val existingCount = v7Dao.getPrinterProfiles(companyId).size
        val resolvedDefault = isDefault || (previous == null && existingCount == 0)

        val entity = PrinterProfileEntity(
            id = id,
            companyId = companyId,
            name = cleanName,
            transportType = normalizedTransport,
            paperWidthMm = validPaper,
            bluetoothAddress = bluetoothAddress.trim().uppercase(),
            tcpHost = tcpHost.trim(),
            tcpPort = if (tcpPort in 1..65535) tcpPort else 9100,
            usbVendorId = usbVendorId.coerceAtLeast(0),
            usbProductId = usbProductId.coerceAtLeast(0),
            useArabicRaster = useArabicRaster,
            autoCut = autoCut,
            openCashDrawer = openCashDrawer,
            copies = copies.coerceIn(1, 5),
            headerText = headerText.trim(),
            footerText = footerText.trim(),
            isDefault = resolvedDefault,
            createdAt = previous?.createdAt ?: nowIso,
            updatedAt = nowIso
        )
        v7Dao.upsertPrinterProfile(entity)
        if (resolvedDefault) {
            v7Dao.clearOtherDefaultPrinters(companyId, entity.id)
        }
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "save_printer_profile",
                entityTable = "printer_profiles",
                entityId = entity.id,
                summary = "${entity.name} (${entity.transportType}, ${entity.paperWidthMm}mm)",
                createdAt = nowIso
            )
        )
        entity
    }

    suspend fun deletePrinterProfile(companyId: String, profileId: String, actorUserId: String) = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.SETTINGS_MANAGE, MizanPermission.POS_OPERATE)
        )
        v7Dao.deletePrinterProfile(companyId, profileId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "delete_printer_profile",
                entityTable = "printer_profiles",
                entityId = profileId,
                summary = "Deleted printer profile $profileId",
                createdAt = Instant.now().toString()
            )
        )
    }

    suspend fun printTestPage(
        context: Context,
        companyName: String,
        profile: PrinterProfileEntity,
        isArabic: Boolean
    ) {
        val rows = ArabicBitmapRasterizer.buildTestTicketRows(companyName, profile, isArabic)
        val escPosBytes = ArabicBitmapRasterizer.renderTicketToEscPosBytes(
            profile = profile,
            rows = rows,
            qrContent = "MIZAN-ERP|TEST|${profile.paperWidthMm}MM",
            isArabic = isArabic
        )
        transportSender(context, profile, escPosBytes)
    }

    suspend fun printInvoiceOrReceipt(
        context: Context,
        company: CompanyEntity,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        scale: Int,
        displayScale: Int,
        cashierOrPartyName: String,
        sessionNumber: String? = null,
        isArabic: Boolean = true,
        profileOverride: PrinterProfileEntity? = null,
        isReprint: Boolean = false
    ) {
        val profile = profileOverride ?: getDefaultOrFirstProfile(company.id)
            ?: throw LedgerConstraintException("404_NO_PRINTER", "لا توجد طابعة حرارية محفوظة. أضف طابعة من إعدادات الطباعة الحرارية أولاً.")
        val (rows, qrTlv) = ArabicBitmapRasterizer.buildInvoiceOrReceiptRows(
            company = company,
            invoice = invoice,
            lines = lines,
            profile = profile,
            scale = scale,
            displayScale = displayScale,
            cashierOrPartyName = cashierOrPartyName,
            sessionNumber = sessionNumber,
            isArabic = isArabic,
            isReprint = isReprint
        )
        val logo = MediaIdentityRepository.loadCompanyLogoBitmap(context, company.id, 180, 96)
        val bytes = try {
            ArabicBitmapRasterizer.renderTicketToEscPosBytes(
                profile = profile,
                rows = rows,
                qrContent = qrTlv,
                isArabic = isArabic,
                logoBitmap = logo
            )
        } finally {
            logo?.recycle()
        }
        transportSender(context, profile, bytes)
    }

    suspend fun printVoucher(
        context: Context,
        company: CompanyEntity,
        voucher: VoucherEntity,
        lines: List<VoucherLineEntity>,
        scale: Int,
        displayScale: Int,
        treasuryName: String,
        partyName: String?,
        isArabic: Boolean = true,
        profileOverride: PrinterProfileEntity? = null,
        isReprint: Boolean = false
    ) {
        val profile = profileOverride ?: getDefaultOrFirstProfile(company.id)
            ?: throw LedgerConstraintException("404_NO_PRINTER", "لا توجد طابعة حرارية محفوظة. أضف طابعة من إعدادات الطباعة الحرارية أولاً.")
        val rows = ArabicBitmapRasterizer.buildVoucherRows(
            company = company,
            voucher = voucher,
            lines = lines,
            profile = profile,
            scale = scale,
            displayScale = displayScale,
            treasuryName = treasuryName,
            partyName = partyName,
            isArabic = isArabic,
            isReprint = isReprint
        )
        val logo = MediaIdentityRepository.loadCompanyLogoBitmap(context, company.id, 180, 96)
        val bytes = try {
            ArabicBitmapRasterizer.renderTicketToEscPosBytes(
                profile = profile,
                rows = rows,
                qrContent = null,
                isArabic = isArabic,
                logoBitmap = logo
            )
        } finally {
            logo?.recycle()
        }
        transportSender(context, profile, bytes)
    }
}
