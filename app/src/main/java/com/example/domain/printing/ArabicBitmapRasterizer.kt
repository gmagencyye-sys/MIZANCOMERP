package com.example.domain.printing

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.domain.export.ZatcaQrGenerator
import com.example.domain.money.MoneyEngine
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter

data class ThermalTicketRow(
    val leftText: String,
    val rightText: String = "",
    val isBold: Boolean = false,
    val isCentered: Boolean = false,
    val isDivider: Boolean = false,
    val sizeBoostSp: Float = 0f
)

/**
 * Renders full RTL Arabic / Bidi thermal tickets (POS receipts, invoices, vouchers, test tickets)
 * and ZATCA TLV QR codes onto exact-width Android monochrome Bitmaps (`80mm`=576px, `58mm`=384px, `50mm`=320px),
 * then encodes into ESC/POS `GS v 0` bytes via [EscPosRasterEncoder].
 */
object ArabicBitmapRasterizer {

    fun renderTicketToEscPosBytes(
        profile: PrinterProfileEntity,
        rows: List<ThermalTicketRow>,
        qrContent: String? = null,
        isArabic: Boolean = true,
        logoBitmap: Bitmap? = null
    ): ByteArray {
        val paper = ThermalPaperWidth.fromMm(profile.paperWidthMm)
        val payload = if (profile.useArabicRaster) {
            val bitmap = renderRowsToMonochromeBitmap(paper, rows, qrContent, isArabic, logoBitmap)
            try {
                bitmapToRasterBytes(bitmap)
            } finally {
                bitmap.recycle()
            }
        } else {
            val asciiLines = rows.map { r ->
                when {
                    r.isDivider -> "---"
                    r.rightText.isBlank() -> r.leftText
                    else -> "${r.leftText}  ${r.rightText}"
                }
            }
            EscPosRasterEncoder.buildPlainTextPayload(asciiLines, paper)
        }
        return EscPosRasterEncoder.buildEscPosJob(
            payload = payload,
            copies = profile.copies,
            autoCut = profile.autoCut,
            openCashDrawer = profile.openCashDrawer
        )
    }

    fun buildTestTicketRows(
        companyName: String,
        profile: PrinterProfileEntity,
        isArabic: Boolean
    ): List<ThermalTicketRow> = buildList {
        add(ThermalTicketRow(companyName.ifBlank { "ميزان ERP" }, isBold = true, isCentered = true, sizeBoostSp = 5f))
        if (profile.headerText.isNotBlank()) {
            add(ThermalTicketRow(profile.headerText, isCentered = true))
        }
        add(ThermalTicketRow("", isDivider = true))
        add(
            ThermalTicketRow(
                if (isArabic) "اختبار الطباعة الحرارية العربية" else "Arabic Thermal Print Test",
                isBold = true,
                isCentered = true,
                sizeBoostSp = 2f
            )
        )
        add(ThermalTicketRow(if (isArabic) "الطابعة:" else "Printer:", profile.name))
        add(ThermalTicketRow(if (isArabic) "المقاس:" else "Paper:", "${profile.paperWidthMm}mm (${ThermalPaperWidth.fromMm(profile.paperWidthMm).printableDots}px)"))
        add(ThermalTicketRow(if (isArabic) "المنفذ:" else "Transport:", profile.transportType.uppercase()))
        add(ThermalTicketRow("", isDivider = true))
        add(ThermalTicketRow(if (isArabic) "صنف تجريبي × 2" else "Sample Item x 2", "150.00"))
        add(ThermalTicketRow(if (isArabic) "الضريبة (15%)" else "VAT (15%)", "22.50"))
        add(ThermalTicketRow(if (isArabic) "الإجمالي:" else "TOTAL:", "172.50", isBold = true, sizeBoostSp = 2f))
        add(ThermalTicketRow("", isDivider = true))
        if (profile.footerText.isNotBlank()) {
            add(ThermalTicketRow(profile.footerText, isCentered = true))
        } else {
            add(ThermalTicketRow(if (isArabic) "تم الاتصال والطباعة بنجاح — ميزان ERP" else "Connected & Printed — Mizan ERP", isCentered = true))
        }
    }

    fun buildInvoiceOrReceiptRows(
        company: CompanyEntity,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        profile: PrinterProfileEntity,
        scale: Int,
        displayScale: Int,
        cashierOrPartyName: String,
        sessionNumber: String? = null,
        isArabic: Boolean = true,
        isReprint: Boolean = false
    ): Pair<List<ThermalTicketRow>, String?> {
        val rows = mutableListOf<ThermalTicketRow>()
        val companyName = if (isArabic) company.legalNameAr else company.legalNameEn
        rows += ThermalTicketRow(companyName, isBold = true, isCentered = true, sizeBoostSp = 5f)
        if (isReprint) {
            rows += ThermalTicketRow(
                if (isArabic) "*** نسخة — COPY ***" else "*** COPY — نسخة ***",
                isBold = true,
                isCentered = true,
                sizeBoostSp = 2f
            )
        }
        if (profile.headerText.isNotBlank()) {
            rows += ThermalTicketRow(profile.headerText, isCentered = true)
        }
        if (company.taxNumber.isNotBlank()) {
            rows += ThermalTicketRow(
                if (isArabic) "الرقم الضريبي: ${company.taxNumber}" else "VAT ID: ${company.taxNumber}",
                isCentered = true
            )
        }
        rows += ThermalTicketRow("", isDivider = true)
        val docLabel = when (invoice.invoiceType) {
            "sales_return" -> if (isArabic) "مرتجع مبيعات" else "SALES RETURN"
            "purchase" -> if (isArabic) "فاتورة مشتريات" else "PURCHASE INVOICE"
            "purchase_return" -> if (isArabic) "مرتجع مشتريات" else "PURCHASE RETURN"
            else -> if (sessionNumber != null) {
                if (isArabic) "إيصال نقطة بيع" else "POS RECEIPT"
            } else {
                if (isArabic) "فاتورة ضريبية مبسطة" else "TAX INVOICE"
            }
        }
        rows += ThermalTicketRow("$docLabel #${invoice.invoiceNumber}", isBold = true, isCentered = true, sizeBoostSp = 2f)
        rows += ThermalTicketRow(if (isArabic) "التاريخ:" else "Date:", invoice.issueDate)
        if (!sessionNumber.isNullOrBlank()) {
            rows += ThermalTicketRow(if (isArabic) "الوردية:" else "Shift:", sessionNumber)
        }
        if (cashierOrPartyName.isNotBlank()) {
            rows += ThermalTicketRow(if (isArabic) "العميل / الكاشير:" else "Party / Cashier:", cashierOrPartyName)
        }
        rows += ThermalTicketRow("", isDivider = true)

        lines.forEach { line ->
            val qtyStr = MoneyEngine.formatQtyScaled(line.qtyScaled)
            val freeSuffix = if (line.freeQtyScaled > 0L) " (+${MoneyEngine.formatQtyScaled(line.freeQtyScaled)})" else ""
            val unitStr = MoneyEngine.formatMinor(line.unitPriceMinor, scale, displayScale)
            val lineTotalStr = MoneyEngine.formatMinor(line.lineTotalMinor, scale, displayScale)
            rows += ThermalTicketRow(line.description, isBold = true)
            rows += ThermalTicketRow("$qtyStr$freeSuffix × $unitStr", lineTotalStr)
        }

        rows += ThermalTicketRow("", isDivider = true)
        rows += ThermalTicketRow(
            if (isArabic) "المجموع الفرعي:" else "Subtotal:",
            MoneyEngine.formatMinor(invoice.subtotalMinor, scale, displayScale, invoice.currencyCode)
        )
        if (invoice.discountMinor > 0L) {
            rows += ThermalTicketRow(
                if (isArabic) "الخصم:" else "Discount:",
                "-${MoneyEngine.formatMinor(invoice.discountMinor, scale, displayScale, invoice.currencyCode)}"
            )
        }
        if (invoice.additionalChargesMinor > 0L) {
            rows += ThermalTicketRow(
                if (isArabic) "مصاريف إضافية:" else "Charges:",
                MoneyEngine.formatMinor(invoice.additionalChargesMinor, scale, displayScale, invoice.currencyCode)
            )
        }
        rows += ThermalTicketRow(
            if (isArabic) "الضريبة:" else "VAT:",
            MoneyEngine.formatMinor(invoice.taxMinor, scale, displayScale, invoice.currencyCode)
        )
        rows += ThermalTicketRow(
            if (isArabic) "الإجمالي المستحق:" else "GRAND TOTAL:",
            MoneyEngine.formatMinor(invoice.totalMinor, scale, displayScale, invoice.currencyCode),
            isBold = true,
            sizeBoostSp = 3f
        )
        if (invoice.paidMinor > 0L) {
            rows += ThermalTicketRow(
                if (isArabic) "المدفوع:" else "Paid:",
                MoneyEngine.formatMinor(invoice.paidMinor, scale, displayScale, invoice.currencyCode)
            )
        }
        if (invoice.changeGivenMinor > 0L) {
            rows += ThermalTicketRow(
                if (isArabic) "الباقي المرتجع:" else "Change:",
                MoneyEngine.formatMinor(invoice.changeGivenMinor, scale, displayScale, invoice.currencyCode),
                isBold = true
            )
        }
        val remaining = (invoice.totalMinor - invoice.paidMinor).coerceAtLeast(0L)
        if (remaining > 0L) {
            rows += ThermalTicketRow(
                if (isArabic) "المتبقي آجل:" else "Balance Due:",
                MoneyEngine.formatMinor(remaining, scale, displayScale, invoice.currencyCode)
            )
        }
        rows += ThermalTicketRow("", isDivider = true)
        rows += ThermalTicketRow(
            profile.footerText.ifBlank { if (isArabic) "شكراً لتعاملكم معنا" else "Thank you for your business" },
            isCentered = true
        )

        val qrTlv: String? = runCatching {
            ZatcaQrGenerator.encodeTlvBase64ForCountry(
                countryCode = company.country,
                sellerName = company.legalNameAr.ifBlank { company.legalNameEn },
                vatNumber = company.taxNumber.ifBlank { "000000000000000" },
                createdAtIso = invoice.createdAt,
                invoiceTotalMinor = invoice.totalMinor,
                vatTotalMinor = invoice.taxMinor,
                minorUnitScale = scale
            )
        }.getOrNull()

        return rows to qrTlv
    }

    fun buildVoucherRows(
        company: CompanyEntity,
        voucher: VoucherEntity,
        lines: List<VoucherLineEntity>,
        profile: PrinterProfileEntity,
        scale: Int,
        displayScale: Int,
        treasuryName: String,
        partyName: String?,
        isArabic: Boolean,
        isReprint: Boolean = false
    ): List<ThermalTicketRow> = buildList {
        add(ThermalTicketRow(if (isArabic) company.legalNameAr else company.legalNameEn, isBold = true, isCentered = true, sizeBoostSp = 5f))
        if (isReprint) {
            add(
                ThermalTicketRow(
                    if (isArabic) "*** نسخة — COPY ***" else "*** COPY — نسخة ***",
                    isBold = true,
                    isCentered = true,
                    sizeBoostSp = 2f
                )
            )
        }
        if (profile.headerText.isNotBlank()) add(ThermalTicketRow(profile.headerText, isCentered = true))
        add(ThermalTicketRow("", isDivider = true))
        val title = when (voucher.voucherType) {
            "receipt" -> if (isArabic) "سند قبض" else "RECEIPT VOUCHER"
            "payment" -> if (isArabic) "سند صرف" else "PAYMENT VOUCHER"
            "transfer" -> if (isArabic) "سند تحويل خزائن" else "TREASURY TRANSFER"
            else -> if (isArabic) "سند مصروف" else "EXPENSE VOUCHER"
        }
        add(ThermalTicketRow("$title #${voucher.voucherNumber}", isBold = true, isCentered = true, sizeBoostSp = 2f))
        add(ThermalTicketRow(if (isArabic) "التاريخ:" else "Date:", voucher.voucherDate))
        add(ThermalTicketRow(if (isArabic) "الخزينة/البنك:" else "Treasury:", treasuryName))
        if (!partyName.isNullOrBlank()) {
            add(ThermalTicketRow(if (isArabic) "الطرف:" else "Party:", partyName))
        }
        add(
            ThermalTicketRow(
                if (isArabic) "المبلغ:" else "Amount:",
                MoneyEngine.formatMinor(voucher.amountMinor, scale, displayScale, voucher.currencyCode),
                isBold = true,
                sizeBoostSp = 3f
            )
        )
        if (lines.isNotEmpty()) {
            add(ThermalTicketRow("", isDivider = true))
            lines.forEach { ln ->
                add(
                    ThermalTicketRow(
                        ln.description,
                        MoneyEngine.formatMinor(ln.amountMinor, scale, displayScale)
                    )
                )
            }
        }
        if (voucher.description.isNotBlank()) {
            add(ThermalTicketRow("", isDivider = true))
            add(ThermalTicketRow(voucher.description))
        }
        add(ThermalTicketRow("", isDivider = true))
        add(
            ThermalTicketRow(
                profile.footerText.ifBlank { if (isArabic) "التوقيع: ________________" else "Signature: ______________" },
                isCentered = true
            )
        )
    }

    private fun renderRowsToMonochromeBitmap(
        paper: ThermalPaperWidth,
        rows: List<ThermalTicketRow>,
        qrContent: String?,
        isArabic: Boolean,
        logoBitmap: Bitmap? = null
    ): Bitmap {
        val width = paper.printableDots
        val padX = if (paper == ThermalPaperWidth.MM_50) 8 else 12
        val contentWidth = (width - padX * 2).coerceAtLeast(120)
        val baseTextSize = when (paper) {
            ThermalPaperWidth.MM_80 -> 24f
            ThermalPaperWidth.MM_58 -> 20f
            ThermalPaperWidth.MM_50 -> 18f
        }

        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            strokeWidth = 2f
        }

        fun makePaint(bold: Boolean, boost: Float) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = baseTextSize + boost
            typeface = if (bold) Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) else Typeface.SANS_SERIF
        }

        // First pass: measure exact total height
        val measured = mutableListOf<Any>()
        var totalHeight = 16
        for (row in rows) {
            if (row.isDivider) {
                measured += row
                totalHeight += 14
                continue
            }
            val paint = makePaint(row.isBold, row.sizeBoostSp)
            if (row.rightText.isBlank()) {
                val align = when {
                    row.isCentered -> Layout.Alignment.ALIGN_CENTER
                    isArabic -> Layout.Alignment.ALIGN_OPPOSITE
                    else -> Layout.Alignment.ALIGN_NORMAL
                }
                val layout = StaticLayout.Builder.obtain(row.leftText, 0, row.leftText.length, paint, contentWidth)
                    .setAlignment(align)
                    .setLineSpacing(2f, 1.05f)
                    .build()
                measured += layout
                totalHeight += layout.height + 6
            } else {
                val rightWidth = (contentWidth * 0.42f).toInt().coerceAtLeast(80)
                val leftWidth = (contentWidth - rightWidth - 6).coerceAtLeast(60)
                val primaryLayout = StaticLayout.Builder.obtain(row.leftText, 0, row.leftText.length, paint, leftWidth)
                    .setAlignment(if (isArabic) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL)
                    .build()
                val valueLayout = StaticLayout.Builder.obtain(row.rightText, 0, row.rightText.length, paint, rightWidth)
                    .setAlignment(if (isArabic) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE)
                    .build()
                measured += (primaryLayout to valueLayout)
                totalHeight += maxOf(primaryLayout.height, valueLayout.height) + 6
            }
        }

        val logoMaxW = (contentWidth * 0.55f).toInt().coerceAtLeast(80)
        val logoMaxH = when (paper) {
            ThermalPaperWidth.MM_80 -> 96
            ThermalPaperWidth.MM_58 -> 76
            ThermalPaperWidth.MM_50 -> 64
        }
        val logoDrawDims: Pair<Int, Int>? = if (logoBitmap != null && logoBitmap.width > 0 && logoBitmap.height > 0) {
            val ratio = minOf(logoMaxW.toFloat() / logoBitmap.width, logoMaxH.toFloat() / logoBitmap.height, 1f)
            val dw = (logoBitmap.width * ratio).toInt().coerceAtLeast(24)
            val dh = (logoBitmap.height * ratio).toInt().coerceAtLeast(24)
            totalHeight += dh + 14
            dw to dh
        } else null

        val qrSize = when (paper) {
            ThermalPaperWidth.MM_80 -> 200
            ThermalPaperWidth.MM_58 -> 168
            ThermalPaperWidth.MM_50 -> 148
        }
        val qrBitmap = if (!qrContent.isNullOrBlank()) generateQrBitmap(qrContent, qrSize) else null
        if (qrBitmap != null) {
            totalHeight += qrSize + 24
        }
        totalHeight += 20

        val bitmap = Bitmap.createBitmap(width, totalHeight.coerceAtLeast(64), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)

        var y = 12f
        if (logoBitmap != null && logoDrawDims != null) {
            val (dw, dh) = logoDrawDims
            val logoX = ((width - dw) / 2f).coerceAtLeast(0f)
            canvas.drawBitmap(logoBitmap, null, android.graphics.RectF(logoX, y, logoX + dw, y + dh), null)
            y += dh + 12f
        }
        for (item in measured) {
            when (item) {
                is ThermalTicketRow -> {
                    canvas.drawLine(padX.toFloat(), y + 6f, (width - padX).toFloat(), y + 6f, dividerPaint)
                    y += 14f
                }
                is StaticLayout -> {
                    canvas.save()
                    canvas.translate(padX.toFloat(), y)
                    item.draw(canvas)
                    canvas.restore()
                    y += item.height + 6f
                }
                is Pair<*, *> -> {
                    val primary = item.first as StaticLayout
                    val value = item.second as StaticLayout
                    val primaryX = if (isArabic) (width - padX - primary.width).toFloat() else padX.toFloat()
                    val valueX = if (isArabic) padX.toFloat() else (width - padX - value.width).toFloat()
                    canvas.save()
                    canvas.translate(primaryX, y)
                    primary.draw(canvas)
                    canvas.restore()
                    canvas.save()
                    canvas.translate(valueX, y)
                    value.draw(canvas)
                    canvas.restore()
                    y += maxOf(primary.height, value.height) + 6f
                }
            }
        }

        if (qrBitmap != null) {
            val qrX = ((width - qrBitmap.width) / 2f).coerceAtLeast(0f)
            canvas.drawBitmap(qrBitmap, qrX, y + 8f, null)
            qrBitmap.recycle()
        }

        return bitmap
    }

    private fun generateQrBitmap(content: String, sizePx: Int): Bitmap? = runCatching {
        val hints = mapOf(EncodeHintType.MARGIN to 1)
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        for (y in 0 until sizePx) {
            for (x in 0 until sizePx) {
                bmp.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
            }
        }
        bmp
    }.getOrNull()

    private fun bitmapToRasterBytes(bitmap: Bitmap): ByteArray {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        val monochrome = BooleanArray(w * h)
        for (i in pixels.indices) {
            val c = pixels[i]
            val r = (c shr 16) and 0xFF
            val g = (c shr 8) and 0xFF
            val b = c and 0xFF
            // Pure integer Rec.601 luminance threshold (< 160 = print black dot)
            val luma = (r * 299 + g * 587 + b * 114) / 1000
            monochrome[i] = luma < 160
        }
        return EscPosRasterEncoder.encodeMonochromeRaster(monochrome, w, h)
    }
}
