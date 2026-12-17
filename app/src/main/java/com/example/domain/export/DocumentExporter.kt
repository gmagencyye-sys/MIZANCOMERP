package com.example.domain.export

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import androidx.core.content.FileProvider
import androidx.core.content.res.ResourcesCompat
import com.example.R
import com.example.data.repository.MediaIdentityRepository
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PayrollLineEntity
import com.example.data.local.entity.PayrollRunEntity
import com.example.data.local.entity.RentalAssetEntity
import com.example.data.local.entity.RentalContractEntity
import com.example.data.local.entity.RentalInstallmentEntity
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.local.entity.StockCountLineEntity
import com.example.data.local.entity.StockCountSessionEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.domain.model.CashFlowSummary
import com.example.domain.model.CurrencyEquilibriumRow
import com.example.domain.model.SubledgerReconciliationItem
import com.example.domain.model.TrialBalanceRow
import com.example.domain.money.MoneyEngine
import java.io.File
import java.io.FileOutputStream

/**
 * Full Arabic RTL + English LTR multi-page A4 PDF & 80mm Thermal Receipt engine.
 * Uses Android StaticLayout + bundled IBM Plex Sans Arabic for native Arabic shaping and BiDi.
 * Zero storage permissions required (exports via FileProvider).
 */
object DocumentExporter {

    private const val A4_WIDTH = 595
    private const val A4_HEIGHT = 842
    private const val MARGIN = 32f
    private const val THERMAL_80MM_WIDTH = 226 // 80mm at 72 dpi

    private fun arabicTypeface(context: Context): Typeface =
        ResourcesCompat.getFont(context, R.font.ibm_plex_sans_arabic) ?: Typeface.DEFAULT

    private fun monoTypeface(context: Context): Typeface =
        ResourcesCompat.getFont(context, R.font.ibm_plex_mono) ?: Typeface.MONOSPACE

    private fun drawBidiText(
        canvas: Canvas,
        text: String,
        x: Float,
        y: Float,
        width: Int,
        paint: TextPaint,
        isArabic: Boolean,
        alignment: Layout.Alignment = Layout.Alignment.ALIGN_NORMAL
    ): Float {
        val dir = if (isArabic) TextDirectionHeuristics.RTL else TextDirectionHeuristics.LTR
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width.coerceAtLeast(16))
            .setAlignment(alignment)
            .setTextDirection(dir)
            .setIncludePad(false)
            .build()
        canvas.save()
        canvas.translate(x, y)
        layout.draw(canvas)
        canvas.restore()
        return layout.height.toFloat()
    }

    internal fun drawOptionalCompanyLogo(
        canvas: Canvas,
        logo: Bitmap?,
        left: Float,
        top: Float,
        maxWidth: Float,
        maxHeight: Float
    ): Float {
        if (logo == null || logo.width <= 0 || logo.height <= 0) return 0f
        val scaleW = maxWidth / logo.width.toFloat()
        val scaleH = maxHeight / logo.height.toFloat()
        val ratio = minOf(scaleW, scaleH, 1f)
        val drawW = (logo.width * ratio).coerceAtLeast(12f)
        val drawH = (logo.height * ratio).coerceAtLeast(12f)
        canvas.drawBitmap(logo, null, RectF(left, top, left + drawW, top + drawH), null)
        return drawH
    }

    /**
     * Multi-page Arabic/English Trial Balance A4 PDF with repeating table headers and page numbering.
     */
    fun exportTrialBalancePdf(
        context: Context,
        companyName: String,
        rows: List<TrialBalanceRow>,
        equilibrium: List<CurrencyEquilibriumRow>,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 15f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val subPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#475467")
            textSize = 9.5f
            typeface = arFace
        }
        val headerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 8.5f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val rowTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.5f
            typeface = arFace
        }
        val rowMonoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.2f
            typeface = monoFace
        }
        val fillTeal = Paint().apply { color = Color.parseColor("#155E59") }
        val zebraPaint = Paint().apply { color = Color.parseColor("#F2F7F6") }
        val linePaint = Paint().apply { color = Color.parseColor("#D0D5DD"); strokeWidth = 0.8f }

        val rowsPerPage = 32
        val totalPages = ((rows.size + rowsPerPage - 1) / rowsPerPage).coerceAtLeast(1)
        val chunks = if (rows.isEmpty()) listOf(emptyList()) else rows.chunked(rowsPerPage)

        chunks.forEachIndexed { pageIndex, pageRows ->
            val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, pageIndex + 1).create())
            val canvas = page.canvas
            var y = MARGIN

            val title = if (isArabic) "ميزان ERP — ميزان المراجعة" else "MIZAN ERP — Trial Balance"
            y += drawBidiText(canvas, title, MARGIN, y, (A4_WIDTH - MARGIN * 2).toInt(), titlePaint, isArabic) + 4f
            y += drawBidiText(canvas, companyName, MARGIN, y, (A4_WIDTH - MARGIN * 2).toInt(), subPaint, isArabic) + 8f

            // Table header bar
            canvas.drawRect(MARGIN, y, A4_WIDTH - MARGIN, y + 20f, fillTeal)
            val hY = y + 4f
            if (isArabic) {
                drawBidiText(canvas, "الرمز", 508f, hY, 52, headerPaint, true)
                drawBidiText(canvas, "الحساب المحاسبي", 322f, hY, 180, headerPaint, true)
                drawBidiText(canvas, "العملة", 274f, hY, 44, headerPaint, true)
                drawBidiText(canvas, "مدين", 194f, hY, 76, headerPaint, true)
                drawBidiText(canvas, "دائن", 114f, hY, 76, headerPaint, true)
                drawBidiText(canvas, "الصافي", 34f, hY, 76, headerPaint, true)
            } else {
                drawBidiText(canvas, "Code", 36f, hY, 50, headerPaint, false)
                drawBidiText(canvas, "Account", 88f, hY, 190, headerPaint, false)
                drawBidiText(canvas, "CCY", 282f, hY, 40, headerPaint, false)
                drawBidiText(canvas, "Debit", 326f, hY, 76, headerPaint, false)
                drawBidiText(canvas, "Credit", 404f, hY, 76, headerPaint, false)
                drawBidiText(canvas, "Net", 482f, hY, 78, headerPaint, false)
            }
            y += 22f

            pageRows.forEachIndexed { idx, r ->
                if (idx % 2 == 1) {
                    canvas.drawRect(MARGIN, y - 1f, A4_WIDTH - MARGIN, y + 17f, zebraPaint)
                }
                val debitTxt = MoneyEngine.formatMinor(r.totalDebitMinor, r.minorUnitScale, r.displayScale)
                val creditTxt = MoneyEngine.formatMinor(r.totalCreditMinor, r.minorUnitScale, r.displayScale)
                val netTxt = MoneyEngine.formatMinor(r.netBalanceMinor, r.minorUnitScale, r.displayScale)
                val name = if (isArabic) r.accountNameAr else r.accountNameEn

                if (isArabic) {
                    drawBidiText(canvas, r.accountCode, 508f, y + 2f, 52, rowMonoPaint, false)
                    drawBidiText(canvas, name.take(30), 322f, y + 1f, 180, rowTextPaint, true)
                    drawBidiText(canvas, r.currencyCode, 274f, y + 2f, 44, rowMonoPaint, false)
                    drawBidiText(canvas, debitTxt, 194f, y + 2f, 76, rowMonoPaint, false)
                    drawBidiText(canvas, creditTxt, 114f, y + 2f, 76, rowMonoPaint, false)
                    drawBidiText(canvas, netTxt, 34f, y + 2f, 76, rowMonoPaint, false)
                } else {
                    drawBidiText(canvas, r.accountCode, 36f, y + 2f, 50, rowMonoPaint, false)
                    drawBidiText(canvas, name.take(30), 88f, y + 1f, 190, rowTextPaint, false)
                    drawBidiText(canvas, r.currencyCode, 282f, y + 2f, 40, rowMonoPaint, false)
                    drawBidiText(canvas, debitTxt, 326f, y + 2f, 76, rowMonoPaint, false)
                    drawBidiText(canvas, creditTxt, 404f, y + 2f, 76, rowMonoPaint, false)
                    drawBidiText(canvas, netTxt, 482f, y + 2f, 78, rowMonoPaint, false)
                }
                y += 18f
            }

            // On last page append Currency Equilibrium
            if (pageIndex == chunks.lastIndex && y < A4_HEIGHT - 120f) {
                y += 10f
                canvas.drawLine(MARGIN, y, A4_WIDTH - MARGIN, y, linePaint)
                y += 8f
                val eqTitle = if (isArabic) "ملخص توازن العملات ومراكز الصرف:" else "Currency & FX Equilibrium Summary:"
                y += drawBidiText(canvas, eqTitle, MARGIN, y, (A4_WIDTH - MARGIN * 2).toInt(), titlePaint.apply { textSize = 11f }, isArabic) + 6f
                for (eq in equilibrium) {
                    val status = if (eq.isBalanced) (if (isArabic) "متوازن 100%" else "BALANCED") else (if (isArabic) "غير متوازن" else "UNBALANCED")
                    val d = MoneyEngine.formatMinor(eq.grossDebitMinor, eq.minorUnitScale, eq.displayScale)
                    val c = MoneyEngine.formatMinor(eq.grossCreditMinor, eq.minorUnitScale, eq.displayScale)
                    val line = "${eq.currencyCode} | $d / $c | $status"
                    y += drawBidiText(canvas, line, MARGIN, y, (A4_WIDTH - MARGIN * 2).toInt(), rowTextPaint, isArabic) + 4f
                }
            }

            // Page Footer
            val brandSuffix = if (includeFreeWatermark) {
                if (isArabic) " — تم الإنشاء بواسطة ميزان ERP" else " — Generated with Mizan ERP"
            } else ""
            val footer = if (isArabic) {
                "صفحة ${pageIndex + 1} من $totalPages$brandSuffix"
            } else {
                "Page ${pageIndex + 1} of $totalPages$brandSuffix"
            }
            drawBidiText(canvas, footer, MARGIN, A4_HEIGHT - 28f, (A4_WIDTH - MARGIN * 2).toInt(), subPaint, isArabic, Layout.Alignment.ALIGN_CENTER)
            pdf.finishPage(page)
        }

        return writePdfAndShare(context, pdf, "mizan_trial_balance.pdf")
    }

    /**
     * Full Arabic/English A4 Tax Invoice PDF.
     */
    fun exportInvoiceA4Pdf(
        context: Context,
        company: CompanyEntity,
        party: PartyEntity?,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 16f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9.5f
            typeface = arFace
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 10f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9f
            typeface = monoFace
        }
        val headerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 9f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val fillTeal = Paint().apply { color = Color.parseColor("#155E59") }
        val boxBg = Paint().apply { color = Color.parseColor("#F2F7F6") }
        val linePaint = Paint().apply { color = Color.parseColor("#D0D5DD"); strokeWidth = 1f }

        val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, 1).create())
        val canvas = page.canvas
        var y = MARGIN
        val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()

        val coTitle = if (isArabic) company.legalNameAr else company.legalNameEn
        val docLabel = if (isArabic) "فاتورة ضريبية / مستند تجاري — ${invoice.invoiceNumber}" else "Tax Invoice — ${invoice.invoiceNumber}"
        val logoBitmap = MediaIdentityRepository.loadCompanyLogoBitmap(context, company.id, 140, 56)
        if (logoBitmap != null) {
            val logoLeft = if (isArabic) MARGIN else A4_WIDTH - MARGIN - 64f
            drawOptionalCompanyLogo(canvas, logoBitmap, logoLeft, y, 64f, 44f)
            logoBitmap.recycle()
        }
        y += drawBidiText(canvas, coTitle, MARGIN, y, contentWidth, titlePaint, isArabic) + 4f
        y += drawBidiText(canvas, docLabel, MARGIN, y, contentWidth, boldPaint, isArabic) + 4f
        y += drawBidiText(
            canvas,
            if (isArabic) "الرقم الضريبي: ${company.taxNumber}  |  التاريخ: ${invoice.issueDate}  |  الاستحقاق: ${invoice.dueDate}"
            else "Tax No: ${company.taxNumber} | Date: ${invoice.issueDate} | Due: ${invoice.dueDate}",
            MARGIN, y, contentWidth, bodyPaint, isArabic
        ) + 8f

        // Party Info Box
        canvas.drawRoundRect(MARGIN, y, A4_WIDTH - MARGIN, y + 48f, 8f, 8f, boxBg)
        val partyName = if (isArabic) (party?.nameAr ?: "-") else (party?.nameEn ?: "-")
        drawBidiText(
            canvas,
            if (isArabic) "الطرف التجاري: $partyName (${party?.code ?: "-"})  |  العملة: ${invoice.currencyCode}"
            else "Party: $partyName (${party?.code ?: "-"}) | Currency: ${invoice.currencyCode}",
            MARGIN + 10f, y + 8f, contentWidth - 20, boldPaint, isArabic
        )
        drawBidiText(
            canvas,
            if (isArabic) "طريقة الدفع: ${invoice.paymentMethod}  |  الحالة: ${invoice.status}"
            else "Payment: ${invoice.paymentMethod} | Status: ${invoice.status}",
            MARGIN + 10f, y + 26f, contentWidth - 20, bodyPaint, isArabic
        )
        y += 60f

        // Table Header
        canvas.drawRect(MARGIN, y, A4_WIDTH - MARGIN, y + 22f, fillTeal)
        if (isArabic) {
            drawBidiText(canvas, "البيان / الصنف", 310f, y + 5f, 245, headerPaint, true)
            drawBidiText(canvas, "الكمية", 240f, y + 5f, 65, headerPaint, true)
            drawBidiText(canvas, "السعر", 160f, y + 5f, 75, headerPaint, true)
            drawBidiText(canvas, "الضريبة", 105f, y + 5f, 52, headerPaint, true)
            drawBidiText(canvas, "الإجمالي", 36f, y + 5f, 66, headerPaint, true)
        } else {
            drawBidiText(canvas, "Description", 36f, y + 5f, 240, headerPaint, false)
            drawBidiText(canvas, "Qty", 280f, y + 5f, 55, headerPaint, false)
            drawBidiText(canvas, "Price", 340f, y + 5f, 75, headerPaint, false)
            drawBidiText(canvas, "Tax", 420f, y + 5f, 55, headerPaint, false)
            drawBidiText(canvas, "Total", 480f, y + 5f, 80, headerPaint, false)
        }
        y += 26f

        lines.forEach { l ->
            val qtyStr = MoneyEngine.formatQtyScaled(l.qtyScaled)
            val priceStr = MoneyEngine.formatMinor(l.unitPriceMinor, scale, displayScale)
            val taxStr = MoneyEngine.formatMinor(l.taxMinor, scale, displayScale)
            val totalStr = MoneyEngine.formatMinor(l.lineTotalMinor, scale, displayScale)
            if (isArabic) {
                drawBidiText(canvas, l.description.take(40), 310f, y, 245, bodyPaint, true)
                drawBidiText(canvas, qtyStr, 240f, y, 65, monoPaint, false)
                drawBidiText(canvas, priceStr, 160f, y, 75, monoPaint, false)
                drawBidiText(canvas, taxStr, 105f, y, 52, monoPaint, false)
                drawBidiText(canvas, totalStr, 36f, y, 66, monoPaint, false)
            } else {
                drawBidiText(canvas, l.description.take(40), 36f, y, 240, bodyPaint, false)
                drawBidiText(canvas, qtyStr, 280f, y, 55, monoPaint, false)
                drawBidiText(canvas, priceStr, 340f, y, 75, monoPaint, false)
                drawBidiText(canvas, taxStr, 420f, y, 55, monoPaint, false)
                drawBidiText(canvas, totalStr, 480f, y, 80, monoPaint, false)
            }
            y += 20f
            canvas.drawLine(MARGIN, y - 3f, A4_WIDTH - MARGIN, y - 3f, linePaint)
        }

        y += 14f
        val totals = listOf(
            (if (isArabic) "المجموع قبل الضريبة:" else "Subtotal:") to MoneyEngine.formatMinor(invoice.subtotalMinor, scale, displayScale),
            (if (isArabic) "الخصم:" else "Discount:") to MoneyEngine.formatMinor(invoice.discountMinor, scale, displayScale),
            (if (isArabic) "الضريبة:" else "Tax:") to MoneyEngine.formatMinor(invoice.taxMinor, scale, displayScale),
            (if (isArabic) "الإجمالي المستحق (${invoice.currencyCode}):" else "Grand Total (${invoice.currencyCode}):") to MoneyEngine.formatMinor(invoice.totalMinor, scale, displayScale),
            (if (isArabic) "المدفوع:" else "Paid:") to MoneyEngine.formatMinor(invoice.paidMinor, scale, displayScale)
        )
        totals.forEachIndexed { idx, (label, amount) ->
            val p = if (idx == 3) titlePaint.apply { textSize = 12f } else boldPaint
            drawBidiText(canvas, "$label   $amount", MARGIN, y, contentWidth, p, isArabic)
            y += 20f
        }

        if (invoice.notes.isNotBlank()) {
            y += 10f
            drawBidiText(canvas, (if (isArabic) "ملاحظات: " else "Notes: ") + invoice.notes, MARGIN, y, contentWidth, bodyPaint, isArabic)
            y += 18f
        }

        val zatcaTlv = ZatcaQrGenerator.encodeTlvBase64ForCountry(
            countryCode = company.country,
            sellerName = company.legalNameAr.ifBlank { company.legalNameEn },
            vatNumber = company.taxNumber,
            createdAtIso = invoice.createdAt,
            invoiceTotalMinor = invoice.totalMinor,
            vatTotalMinor = invoice.taxMinor,
            minorUnitScale = scale
        )
        val qrBitmap = zatcaTlv?.let { ZatcaQrGenerator.generateQrBitmap(it, 112) }
        if (qrBitmap != null) {
            val qrTop = (A4_HEIGHT - 160f).coerceAtLeast(y + 8f)
            val qrLeft = if (isArabic) MARGIN else A4_WIDTH - MARGIN - 104f
            canvas.drawBitmap(qrBitmap, null, android.graphics.RectF(qrLeft, qrTop, qrLeft + 104f, qrTop + 104f), null)
            drawBidiText(
                canvas,
                if (isArabic) "رمز الفاتورة الضريبية (ZATCA QR)" else "Tax Invoice QR (ZATCA TLV)",
                qrLeft - 8f,
                qrTop + 107f,
                128,
                bodyPaint,
                isArabic,
                Layout.Alignment.ALIGN_CENTER
            )
        }

        val hash = MoneyEngine.sha256Hex("${company.taxNumber}|${invoice.invoiceNumber}|${invoice.totalMinor}|${invoice.issueDate}").take(24)
        val brandSuffix = if (includeFreeWatermark) {
            if (isArabic) " — تم الإنشاء بواسطة ميزان ERP" else " — Generated with Mizan ERP"
        } else ""
        drawBidiText(
            canvas,
            if (isArabic) "بصمة التحقق المحاسبي: $hash$brandSuffix" else "Ledger Verification Hash: $hash$brandSuffix",
            MARGIN, A4_HEIGHT - 28f, contentWidth, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER
        )

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_invoice_${invoice.invoiceNumber}.pdf")
    }

    /**
     * 80mm POS Thermal Receipt PDF (M60) ready for thermal printers or instant sharing.
     */
    fun exportThermalReceipt80mmPdf(
        context: Context,
        company: CompanyEntity,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        sessionNumber: String,
        cashierName: String,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)

        val estHeight = (370 + lines.size * 34).coerceAtLeast(470)
        val page = pdf.startPage(PdfDocument.PageInfo.Builder(THERMAL_80MM_WIDTH, estHeight, 1).create())
        val canvas = page.canvas

        val pad = 10f
        val w = (THERMAL_80MM_WIDTH - pad * 2).toInt()
        val headPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = 10.5f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = 8f
            typeface = arFace
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = 7.8f
            typeface = monoFace
        }
        val dashPaint = Paint().apply { color = Color.DKGRAY; strokeWidth = 0.8f }

        var y = 14f
        val receiptLogo = MediaIdentityRepository.loadCompanyLogoBitmap(context, company.id, 120, 48)
        if (receiptLogo != null) {
            val drawnH = drawOptionalCompanyLogo(canvas, receiptLogo, (THERMAL_80MM_WIDTH - 56f) / 2f, y, 56f, 36f)
            receiptLogo.recycle()
            if (drawnH > 0f) y += drawnH + 6f
        }
        y += drawBidiText(canvas, if (isArabic) company.legalNameAr else company.legalNameEn, pad, y, w, headPaint, isArabic, Layout.Alignment.ALIGN_CENTER) + 4f
        y += drawBidiText(canvas, if (isArabic) "إيصال نقطة بيع 80mm" else "80mm POS Receipt", pad, y, w, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER) + 2f
        y += drawBidiText(canvas, "${invoice.invoiceNumber} | $sessionNumber", pad, y, w, monoPaint, false, Layout.Alignment.ALIGN_CENTER) + 2f
        y += drawBidiText(canvas, "${invoice.issueDate} | $cashierName", pad, y, w, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER) + 6f
        canvas.drawLine(pad, y, THERMAL_80MM_WIDTH - pad, y, dashPaint)
        y += 6f

        lines.forEach { l ->
            y += drawBidiText(canvas, l.description.take(28), pad, y, w, bodyPaint, isArabic) + 2f
            val detail = "${MoneyEngine.formatQtyScaled(l.qtyScaled)} x ${MoneyEngine.formatMinor(l.unitPriceMinor, scale, displayScale)} = ${MoneyEngine.formatMinor(l.lineTotalMinor, scale, displayScale)}"
            y += drawBidiText(canvas, detail, pad, y, w, monoPaint, false) + 5f
        }

        canvas.drawLine(pad, y, THERMAL_80MM_WIDTH - pad, y, dashPaint)
        y += 6f
        val subTxt = MoneyEngine.formatMinor(invoice.subtotalMinor, scale, displayScale)
        val taxTxt = MoneyEngine.formatMinor(invoice.taxMinor, scale, displayScale)
        val totTxt = MoneyEngine.formatMinor(invoice.totalMinor, scale, displayScale)
        y += drawBidiText(canvas, (if (isArabic) "المجموع: " else "Subtotal: ") + subTxt, pad, y, w, bodyPaint, isArabic) + 3f
        y += drawBidiText(canvas, (if (isArabic) "الضريبة: " else "Tax: ") + taxTxt, pad, y, w, bodyPaint, isArabic) + 3f
        y += drawBidiText(canvas, (if (isArabic) "الإجمالي (${invoice.currencyCode}): " else "TOTAL (${invoice.currencyCode}): ") + totTxt, pad, y, w, headPaint, isArabic) + 6f
        canvas.drawLine(pad, y, THERMAL_80MM_WIDTH - pad, y, dashPaint)
        y += 6f

        val zatcaTlv = ZatcaQrGenerator.encodeTlvBase64ForCountry(
            countryCode = company.country,
            sellerName = company.legalNameAr.ifBlank { company.legalNameEn },
            vatNumber = company.taxNumber,
            createdAtIso = invoice.createdAt,
            invoiceTotalMinor = invoice.totalMinor,
            vatTotalMinor = invoice.taxMinor,
            minorUnitScale = scale
        )
        val qrBitmap = zatcaTlv?.let { ZatcaQrGenerator.generateQrBitmap(it, 92) }
        if (qrBitmap != null) {
            val qrLeft = (THERMAL_80MM_WIDTH - 86f) / 2f
            canvas.drawBitmap(qrBitmap, null, android.graphics.RectF(qrLeft, y, qrLeft + 86f, y + 86f), null)
            y += 90f
        }

        val qrHash = MoneyEngine.sha256Hex("${invoice.invoiceNumber}|${invoice.totalMinor}|${company.taxNumber}").take(20)
        drawBidiText(canvas, "MIZAN-POS:$qrHash", pad, y, w, monoPaint, false, Layout.Alignment.ALIGN_CENTER)
        y += 14f
        val thanksLine = if (includeFreeWatermark) {
            if (isArabic) "شكراً لتعاملكم معنا • ميزان ERP" else "Thank you • Mizan ERP"
        } else {
            if (isArabic) "شكراً لتعاملكم معنا" else "Thank you for your business"
        }
        drawBidiText(canvas, thanksLine, pad, y, w, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER)

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_pos_80mm_${invoice.invoiceNumber}.pdf")
    }

    /**
     * Generates a ZATCA-QR A4 invoice PDF and builds an instant WhatsApp / Share Sheet Intent
     * with a formatted Arabic/English summary message.
     */
    fun exportInvoiceAndShareWhatsApp(
        context: Context,
        company: CompanyEntity,
        party: PartyEntity?,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val baseIntent = exportInvoiceA4Pdf(
            context = context,
            company = company,
            party = party,
            invoice = invoice,
            lines = lines,
            scale = scale,
            displayScale = displayScale,
            isArabic = isArabic,
            includeFreeWatermark = includeFreeWatermark
        )
        val totalFmt = MoneyEngine.formatMinor(invoice.totalMinor, scale, displayScale, invoice.currencyCode)
        val paidFmt = MoneyEngine.formatMinor(invoice.paidMinor, scale, displayScale, invoice.currencyCode)
        val remainingFmt = MoneyEngine.formatMinor((invoice.totalMinor - invoice.paidMinor).coerceAtLeast(0L), scale, displayScale, invoice.currencyCode)
        val companyTitle = if (isArabic) company.legalNameAr else company.legalNameEn
        val partyTitle = party?.let { if (isArabic) it.nameAr else it.nameEn } ?: ""

        val hasZatca = ZatcaQrGenerator.isEligibleForZatcaPhase1(company.country)
        val summary = if (isArabic) {
            buildString {
                appendLine("فاتورة من $companyTitle")
                appendLine("رقم الفاتورة: ${invoice.invoiceNumber}")
                if (partyTitle.isNotBlank()) appendLine("العميل/المورد: $partyTitle")
                appendLine("التاريخ: ${invoice.issueDate}")
                appendLine("الإجمالي: $totalFmt")
                appendLine("المدفوع: $paidFmt | المتبقي: $remainingFmt")
                append(
                    if (hasZatca) "مرفق ملف الفاتورة PDF مع رمز التحقق الضريبي QR."
                    else "مرفق ملف الفاتورة PDF."
                )
            }
        } else {
            buildString {
                appendLine("Invoice from $companyTitle")
                appendLine("Invoice #: ${invoice.invoiceNumber}")
                if (partyTitle.isNotBlank()) appendLine("Party: $partyTitle")
                appendLine("Date: ${invoice.issueDate}")
                appendLine("Total: $totalFmt")
                appendLine("Paid: $paidFmt | Due: $remainingFmt")
                append(
                    if (hasZatca) "Attached: PDF Tax Invoice with ZATCA QR code."
                    else "Attached: PDF Invoice."
                )
            }
        }
        baseIntent.putExtra(Intent.EXTRA_TEXT, summary)
        baseIntent.putExtra(Intent.EXTRA_SUBJECT, if (isArabic) "فاتورة ${invoice.invoiceNumber}" else "Invoice ${invoice.invoiceNumber}")
        return Intent.createChooser(
            baseIntent,
            if (isArabic) "مشاركة الفاتورة عبر واتساب أو تطبيق آخر" else "Share Invoice via WhatsApp or Other"
        )
    }

    /**
     * Cash Flow Statement & Subledger-to-GL Reconciliation A4 PDF.
     */
    fun exportCashFlowAndReconPdf(
        context: Context,
        companyName: String,
        cashFlow: CashFlowSummary,
        reconItems: List<SubledgerReconciliationItem>,
        isArabic: Boolean = true
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, 1).create())
        val canvas = page.canvas
        val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 15f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 10.5f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9.5f
            typeface = arFace
        }
        val linePaint = Paint().apply { color = Color.parseColor("#D0D5DD"); strokeWidth = 1f }

        var y = MARGIN
        val title = if (isArabic) "قائمة التدفقات النقدية ومطابقة الدفاتر الفرعية" else "Cash Flow Statement & Subledger Reconciliation"
        y += drawBidiText(canvas, title, MARGIN, y, contentWidth, titlePaint, isArabic) + 4f
        y += drawBidiText(canvas, "$companyName (${cashFlow.baseCurrencyCode})", MARGIN, y, contentWidth, bodyPaint, isArabic) + 12f
        canvas.drawLine(MARGIN, y, A4_WIDTH - MARGIN, y, linePaint)
        y += 12f

        fun fmt(v: Long) = MoneyEngine.formatMinor(v, cashFlow.baseScale, cashFlow.baseDisplayScale)
        val cfLines = listOf(
            (if (isArabic) "صافي التدفق من الأنشطة التشغيلية:" else "Operating Cash Flow:") to fmt(cashFlow.operatingBaseMinor),
            (if (isArabic) "صافي التدفق من الأنشطة الاستثمارية:" else "Investing Cash Flow:") to fmt(cashFlow.investingBaseMinor),
            (if (isArabic) "صافي التدفق من الأنشطة التمويلية:" else "Financing Cash Flow:") to fmt(cashFlow.financingBaseMinor),
            (if (isArabic) "صافي التغير في النقد:" else "Net Change in Cash:") to fmt(cashFlow.netCashChangeBaseMinor),
            (if (isArabic) "رصيد النقد والبنوك النهائي:" else "Ending Cash & Bank Balance:") to fmt(cashFlow.endingCashBaseMinor)
        )
        cfLines.forEachIndexed { i, (lbl, amt) ->
            y += drawBidiText(canvas, "$lbl   $amt ${cashFlow.baseCurrencyCode}", MARGIN, y, contentWidth, if (i >= 3) boldPaint else bodyPaint, isArabic) + 8f
        }

        y += 16f
        canvas.drawLine(MARGIN, y, A4_WIDTH - MARGIN, y, linePaint)
        y += 12f
        y += drawBidiText(
            canvas,
            if (isArabic) "مطابقة الدفاتر الفرعية مع حسابات الرقابة في الأستاذ" else "Subledger-to-GL Control Account Reconciliation",
            MARGIN, y, contentWidth, titlePaint.apply { textSize = 12f }, isArabic
        ) + 10f

        reconItems.forEach { item ->
            val name = if (isArabic) item.titleAr else item.titleEn
            val status = if (item.isMatched) (if (isArabic) "مطابق ✓" else "MATCHED") else (if (isArabic) "فرق: ${fmt(item.varianceMinor)}" else "VAR: ${fmt(item.varianceMinor)}")
            val line = "$name — ${fmt(item.subledgerMinor)} vs ${fmt(item.glControlMinor)} ($status)"
            y += drawBidiText(canvas, line, MARGIN, y, contentWidth, bodyPaint, isArabic) + 8f
        }

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_cashflow_reconciliation.pdf")
    }

    /**
     * Employee Payslip A4 PDF (M38).
     */
    fun exportPayslipPdf(
        context: Context,
        companyName: String,
        run: PayrollRunEntity,
        line: PayrollLineEntity,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, 1).create())
        val canvas = page.canvas
        val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()
        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 16f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 11f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 10f
            typeface = arFace
        }

        var y = MARGIN
        y += drawBidiText(canvas, if (isArabic) "قسيمة راتب شهرية — ${run.periodMonth}" else "Monthly Payslip — ${run.periodMonth}", MARGIN, y, contentWidth, titlePaint, isArabic) + 6f
        y += drawBidiText(canvas, "$companyName | ${run.runNumber}", MARGIN, y, contentWidth, bodyPaint, isArabic) + 16f
        y += drawBidiText(canvas, if (isArabic) "الموظف: ${line.employeeNameAr} (${line.employeeCode})" else "Employee: ${line.employeeNameEn} (${line.employeeCode})", MARGIN, y, contentWidth, boldPaint, isArabic) + 12f
        fun fmt(v: Long) = "${MoneyEngine.formatMinor(v, scale, displayScale)} ${run.currencyCode}"
        y += drawBidiText(canvas, (if (isArabic) "الراتب الأساسي: " else "Basic Salary: ") + fmt(line.basicSalaryMinor), MARGIN, y, contentWidth, bodyPaint, isArabic) + 8f
        y += drawBidiText(canvas, (if (isArabic) "البدلات: " else "Allowances: ") + fmt(line.allowancesMinor), MARGIN, y, contentWidth, bodyPaint, isArabic) + 8f
        y += drawBidiText(canvas, (if (isArabic) "الاستقطاعات: " else "Deductions: ") + fmt(line.deductionsMinor), MARGIN, y, contentWidth, bodyPaint, isArabic) + 12f
        y += drawBidiText(canvas, (if (isArabic) "صافي الراتب المستحق: " else "Net Payable Salary: ") + fmt(line.netSalaryMinor), MARGIN, y, contentWidth, titlePaint.apply { textSize = 13f }, isArabic)

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_payslip_${line.employeeCode}_${run.periodMonth}.pdf")
    }

    fun buildTrialBalanceCsvContent(
        rows: List<TrialBalanceRow>,
        baseScale: Int = 2,
        baseDisplayScale: Int = 2
    ): String = buildString {
        append("\uFEFF") // UTF-8 BOM for Arabic Excel compatibility
        appendLine("code,name_ar,name_en,type,currency,debit,credit,net,net_base")
        for (r in rows) {
            append(SpreadsheetSanitizer.formatSafeCsvCell(r.accountCode)).append(',')
            append(SpreadsheetSanitizer.formatSafeCsvCell(r.accountNameAr)).append(',')
            append(SpreadsheetSanitizer.formatSafeCsvCell(r.accountNameEn)).append(',')
            append(SpreadsheetSanitizer.formatSafeCsvCell(r.accountType.dbValue)).append(',')
            append(SpreadsheetSanitizer.formatSafeCsvCell(r.currencyCode)).append(',')
            append(MoneyEngine.formatMinor(r.totalDebitMinor, r.minorUnitScale, r.displayScale).replace(",", "")).append(',')
            append(MoneyEngine.formatMinor(r.totalCreditMinor, r.minorUnitScale, r.displayScale).replace(",", "")).append(',')
            append(MoneyEngine.formatMinor(r.netBalanceMinor, r.minorUnitScale, r.displayScale).replace(",", "")).append(',')
            appendLine(MoneyEngine.formatMinor(r.netBaseBalanceMinor, baseScale, baseDisplayScale).replace(",", ""))
        }
    }

    fun exportTrialBalanceCsv(
        context: Context,
        rows: List<TrialBalanceRow>,
        baseScale: Int = 2,
        baseDisplayScale: Int = 2
    ): Intent {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        val file = File(dir, "mizan_trial_balance.csv")
        val csv = buildTrialBalanceCsvContent(rows, baseScale, baseDisplayScale)
        file.writeText(csv, Charsets.UTF_8)
        return buildShareIntent(context, file, "text/csv")
    }

    /**
     * Generates a professional A4 Rental / Lease-to-Own Contract PDF with Guarantor details,
     * Security Deposit terms, Installment Schedule, and ZATCA TLV QR verification.
     */
    fun exportRentalContractA4Pdf(
        context: Context,
        company: CompanyEntity,
        asset: RentalAssetEntity?,
        tenant: PartyEntity?,
        contract: RentalContractEntity,
        installments: List<RentalInstallmentEntity>,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 15.5f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 10f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9.2f
            typeface = arFace
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.8f
            typeface = monoFace
        }
        val headerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 8.8f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val fillTeal = Paint().apply { color = Color.parseColor("#155E59") }
        val boxBg = Paint().apply { color = Color.parseColor("#F2F7F6") }
        val linePaint = Paint().apply { color = Color.parseColor("#D0D5DD"); strokeWidth = 0.8f }

        val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, 1).create())
        val canvas = page.canvas
        val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()
        var y = MARGIN

        fun fmt(minor: Long) = "${MoneyEngine.formatMinor(minor, scale, displayScale)} ${contract.currencyCode}"
        val isLeaseToOwn = contract.contractType == "lease_to_own"
        val docTitle = if (isArabic) {
            if (isLeaseToOwn) "عقد إيجار منتهي بالتمليك — ${contract.contractNumber}"
            else "عقد إيجار تشغيلي — ${contract.contractNumber}"
        } else {
            if (isLeaseToOwn) "Lease-to-Own Contract — ${contract.contractNumber}"
            else "Operating Rental Contract — ${contract.contractNumber}"
        }
        val coName = if (isArabic) company.legalNameAr else company.legalNameEn
        val contractLogo = MediaIdentityRepository.loadCompanyLogoBitmap(context, company.id, 140, 56)
        if (contractLogo != null) {
            val logoLeft = if (isArabic) MARGIN else A4_WIDTH - MARGIN - 64f
            drawOptionalCompanyLogo(canvas, contractLogo, logoLeft, y, 64f, 44f)
            contractLogo.recycle()
        }
        y += drawBidiText(canvas, coName, MARGIN, y, contentWidth, titlePaint, isArabic) + 4f
        y += drawBidiText(canvas, docTitle, MARGIN, y, contentWidth, boldPaint, isArabic) + 6f

        // Asset & Tenant Summary Box
        canvas.drawRoundRect(MARGIN, y, A4_WIDTH - MARGIN, y + 76f, 8f, 8f, boxBg)
        val assetLabel = asset?.let { "${it.nameAr} (${it.uniqueIdentifier})" } ?: contract.assetId
        val tenantLabel = tenant?.let { if (isArabic) it.nameAr else it.nameEn } ?: contract.tenantPartyId
        drawBidiText(
            canvas,
            if (isArabic) "الأصل المؤجّر: $assetLabel" else "Rented Asset: $assetLabel",
            MARGIN + 10f, y + 8f, contentWidth - 20, boldPaint, isArabic
        )
        drawBidiText(
            canvas,
            if (isArabic) "المستأجر: $tenantLabel  |  الفترة: ${contract.startDate} → ${contract.endDate}"
            else "Tenant: $tenantLabel | Period: ${contract.startDate} → ${contract.endDate}",
            MARGIN + 10f, y + 28f, contentWidth - 20, bodyPaint, isArabic
        )
        val guarantorLine = if (contract.guarantorName.isNotBlank()) {
            if (isArabic) "الضامن/الكفيل: ${contract.guarantorName} | الهوية: ${contract.guarantorNationalId} | هاتف: ${contract.guarantorPhone}"
            else "Guarantor: ${contract.guarantorName} | ID: ${contract.guarantorNationalId} | Tel: ${contract.guarantorPhone}"
        } else {
            if (isArabic) "الضامن/الكفيل: غير مسجّل" else "Guarantor: None"
        }
        drawBidiText(canvas, guarantorLine, MARGIN + 10f, y + 48f, contentWidth - 20, bodyPaint, isArabic)
        y += 88f

        // Financial Terms
        val terms = buildList {
            add((if (isArabic) "قيمة العقد / الإيجار:" else "Contract Value:") to fmt(contract.rateOrTotalMinor))
            if (contract.downPaymentMinor > 0L) {
                add((if (isArabic) "الدفعة المقدمة:" else "Down Payment:") to fmt(contract.downPaymentMinor))
            }
            if (contract.balloonPaymentMinor > 0L) {
                add((if (isArabic) "دفعة التمليك الأخيرة:" else "Final Ownership Balloon:") to fmt(contract.balloonPaymentMinor))
            }
            if (contract.securityDepositMinor > 0L) {
                add((if (isArabic) "مبلغ التأمين المسترد (أمانة):" else "Refundable Security Deposit:") to fmt(contract.securityDepositMinor))
            }
            add((if (isArabic) "إجمالي المحصّل حتى الآن:" else "Total Collected So Far:") to fmt(contract.paidAmountMinor))
            add((if (isArabic) "حالة العقد:" else "Contract Status:") to contract.status)
        }
        terms.forEach { (k, v) ->
            y += drawBidiText(canvas, "$k  $v", MARGIN, y, contentWidth, bodyPaint, isArabic) + 4f
        }
        y += 8f

        // Installments Schedule Table (up to 16 rows fit cleanly on page 1)
        canvas.drawRect(MARGIN, y, A4_WIDTH - MARGIN, y + 20f, fillTeal)
        if (isArabic) {
            drawBidiText(canvas, "القسط", 500f, y + 4f, 55, headerPaint, true)
            drawBidiText(canvas, "الاستحقاق", 390f, y + 4f, 100, headerPaint, true)
            drawBidiText(canvas, "المبلغ", 250f, y + 4f, 130, headerPaint, true)
            drawBidiText(canvas, "المحصّل", 130f, y + 4f, 110, headerPaint, true)
            drawBidiText(canvas, "الحالة", 36f, y + 4f, 88, headerPaint, true)
        } else {
            drawBidiText(canvas, "#", 36f, y + 4f, 40, headerPaint, false)
            drawBidiText(canvas, "Due Date", 86f, y + 4f, 100, headerPaint, false)
            drawBidiText(canvas, "Amount", 196f, y + 4f, 130, headerPaint, false)
            drawBidiText(canvas, "Paid", 336f, y + 4f, 120, headerPaint, false)
            drawBidiText(canvas, "Status", 464f, y + 4f, 92, headerPaint, false)
        }
        y += 24f

        installments.take(15).forEach { inst ->
            val amt = MoneyEngine.formatMinor(inst.amountMinor, scale, displayScale)
            val pd = MoneyEngine.formatMinor(inst.paidMinor, scale, displayScale)
            if (isArabic) {
                drawBidiText(canvas, "#${inst.sequenceNo}", 500f, y, 55, monoPaint, false)
                drawBidiText(canvas, inst.dueDate, 390f, y, 100, monoPaint, false)
                drawBidiText(canvas, amt, 250f, y, 130, monoPaint, false)
                drawBidiText(canvas, pd, 130f, y, 110, monoPaint, false)
                drawBidiText(canvas, inst.status, 36f, y, 88, bodyPaint, true)
            } else {
                drawBidiText(canvas, "#${inst.sequenceNo}", 36f, y, 40, monoPaint, false)
                drawBidiText(canvas, inst.dueDate, 86f, y, 100, monoPaint, false)
                drawBidiText(canvas, amt, 196f, y, 130, monoPaint, false)
                drawBidiText(canvas, pd, 336f, y, 120, monoPaint, false)
                drawBidiText(canvas, inst.status, 464f, y, 92, bodyPaint, false)
            }
            y += 18f
            canvas.drawLine(MARGIN, y - 2f, A4_WIDTH - MARGIN, y - 2f, linePaint)
        }
        if (installments.size > 15) {
            y += 4f
            drawBidiText(
                canvas,
                if (isArabic) "... إجمالي ${installments.size} قسطاً مجدولاً في العقد" else "... Total ${installments.size} scheduled installments",
                MARGIN, y, contentWidth, bodyPaint, isArabic
            )
        }

        val zatcaTlv = ZatcaQrGenerator.encodeTlvBase64ForCountry(
            countryCode = company.country,
            sellerName = company.legalNameAr.ifBlank { company.legalNameEn },
            vatNumber = company.taxNumber,
            createdAtIso = contract.createdAt,
            invoiceTotalMinor = contract.rateOrTotalMinor,
            vatTotalMinor = 0L,
            minorUnitScale = scale
        )
        val qrBitmap = zatcaTlv?.let { ZatcaQrGenerator.generateQrBitmap(it, 100) }
        if (qrBitmap != null) {
            val qrTop = A4_HEIGHT - 140f
            val qrLeft = if (isArabic) MARGIN else A4_WIDTH - MARGIN - 96f
            canvas.drawBitmap(qrBitmap, null, android.graphics.RectF(qrLeft, qrTop, qrLeft + 96f, qrTop + 96f), null)
        }

        val hash = MoneyEngine.sha256Hex("${contract.contractNumber}|${contract.rateOrTotalMinor}|${contract.startDate}").take(20)
        val brandSuffix = if (includeFreeWatermark) {
            if (isArabic) " — تم الإنشاء بواسطة ميزان ERP" else " — Generated with Mizan ERP"
        } else ""
        drawBidiText(
            canvas,
            if (isArabic) "بصمة توثيق العقد: $hash$brandSuffix" else "Contract Verification Hash: $hash$brandSuffix",
            MARGIN, A4_HEIGHT - 28f, contentWidth, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER
        )

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_rental_${contract.contractNumber}.pdf")
    }

    /**
     * Generates an 80mm thermal receipt PDF for a collected rental installment.
     */
    fun exportRentalReceipt80mmPdf(
        context: Context,
        company: CompanyEntity,
        asset: RentalAssetEntity?,
        tenant: PartyEntity?,
        contract: RentalContractEntity,
        installment: RentalInstallmentEntity,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)

        val page = pdf.startPage(PdfDocument.PageInfo.Builder(THERMAL_80MM_WIDTH, 390, 1).create())
        val canvas = page.canvas
        val pad = 10f
        val w = (THERMAL_80MM_WIDTH - pad * 2).toInt()
        val headPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK; textSize = 10.5f; typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK; textSize = 8.2f; typeface = arFace
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK; textSize = 8f; typeface = monoFace
        }
        val dashPaint = Paint().apply { color = Color.DKGRAY; strokeWidth = 0.8f }

        var y = 14f
        fun fmt(minor: Long) = "${MoneyEngine.formatMinor(minor, scale, displayScale)} ${contract.currencyCode}"
        y += drawBidiText(canvas, if (isArabic) company.legalNameAr else company.legalNameEn, pad, y, w, headPaint, isArabic, Layout.Alignment.ALIGN_CENTER) + 4f
        y += drawBidiText(canvas, if (isArabic) "سند قبض قسط إيجار 80mm" else "80mm Rental Payment Receipt", pad, y, w, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER) + 4f
        y += drawBidiText(canvas, "${contract.contractNumber} | #${installment.sequenceNo}", pad, y, w, monoPaint, false, Layout.Alignment.ALIGN_CENTER) + 6f
        canvas.drawLine(pad, y, THERMAL_80MM_WIDTH - pad, y, dashPaint)
        y += 8f

        val tenantName = tenant?.let { if (isArabic) it.nameAr else it.nameEn } ?: "-"
        val assetName = asset?.nameAr ?: "-"
        y += drawBidiText(canvas, (if (isArabic) "المستأجر: " else "Tenant: ") + tenantName, pad, y, w, bodyPaint, isArabic) + 4f
        y += drawBidiText(canvas, (if (isArabic) "الأصل: " else "Asset: ") + assetName, pad, y, w, bodyPaint, isArabic) + 4f
        y += drawBidiText(canvas, (if (isArabic) "تاريخ الاستحقاق: " else "Due Date: ") + installment.dueDate, pad, y, w, bodyPaint, isArabic) + 4f
        y += drawBidiText(canvas, (if (isArabic) "المبلغ الأساسي: " else "Installment: ") + fmt(installment.amountMinor), pad, y, w, bodyPaint, isArabic) + 4f
        if (installment.extraFeeMinor > 0L) {
            y += drawBidiText(canvas, (if (isArabic) "رسوم إضافية: " else "Extra Fees: ") + fmt(installment.extraFeeMinor), pad, y, w, bodyPaint, isArabic) + 4f
        }
        y += drawBidiText(canvas, (if (isArabic) "المحصّل: " else "Paid: ") + fmt(installment.paidMinor), pad, y, w, headPaint, isArabic) + 8f
        canvas.drawLine(pad, y, THERMAL_80MM_WIDTH - pad, y, dashPaint)
        y += 8f

        val qrTlv = ZatcaQrGenerator.encodeTlvBase64ForCountry(
            countryCode = company.country,
            sellerName = company.legalNameAr.ifBlank { company.legalNameEn },
            vatNumber = company.taxNumber,
            createdAtIso = contract.createdAt,
            invoiceTotalMinor = installment.paidMinor.coerceAtLeast(installment.amountMinor),
            vatTotalMinor = 0L,
            minorUnitScale = scale
        )
        qrTlv?.let { ZatcaQrGenerator.generateQrBitmap(it, 88) }?.let { bmp ->
            val left = (THERMAL_80MM_WIDTH - 82f) / 2f
            canvas.drawBitmap(bmp, null, android.graphics.RectF(left, y, left + 82f, y + 82f), null)
            y += 86f
        }

        val footer = if (includeFreeWatermark) {
            if (isArabic) "شكراً لتعاملكم • ميزان ERP" else "Thank you • Mizan ERP"
        } else {
            if (isArabic) "شكراً لالتزامكم بالسداد" else "Thank you for your payment"
        }
        drawBidiText(canvas, footer, pad, y, w, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER)

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_rental_receipt_${contract.contractNumber}_${installment.sequenceNo}.pdf")
    }

    /**
     * Builds an instant WhatsApp / Share Sheet reminder message for a rental installment.
     */
    fun buildRentalWhatsAppReminderIntent(
        companyName: String,
        tenantName: String,
        assetName: String,
        contract: RentalContractEntity,
        installment: RentalInstallmentEntity,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true
    ): Intent {
        val amountStr = "${MoneyEngine.formatMinor(installment.amountMinor, scale, displayScale)} ${contract.currencyCode}"
        val text = if (isArabic) {
            buildString {
                appendLine("تذكير لطيف بموعد قسط الإيجار من $companyName")
                appendLine("المستأجر: $tenantName")
                appendLine("رقم العقد: ${contract.contractNumber} | الأصل: $assetName")
                appendLine("القسط رقم: #${installment.sequenceNo}")
                appendLine("تاريخ الاستحقاق: ${installment.dueDate}")
                appendLine("المبلغ المستحق: $amountStr")
                append("شاكرين لكم حسن تعاونكم والتزامكم.")
            }
        } else {
            buildString {
                appendLine("Friendly Rental Installment Reminder from $companyName")
                appendLine("Tenant: $tenantName")
                appendLine("Contract: ${contract.contractNumber} | Asset: $assetName")
                appendLine("Installment #${installment.sequenceNo} | Due: ${installment.dueDate}")
                appendLine("Amount Due: $amountStr")
                append("Thank you for your timely payment.")
            }
        }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
        return Intent.createChooser(
            intent,
            if (isArabic) "إرسال تذكير القسط عبر واتساب" else "Send Installment Reminder via WhatsApp"
        )
    }

    /**
     * Full Arabic/English A4 Receipt / Payment / Inter-Treasury FX Transfer Voucher PDF
     * with multi-line breakdown, invoice allocations, and verification hash.
     */
    fun exportVoucherPdf(
        context: Context,
        company: CompanyEntity,
        voucher: VoucherEntity,
        lines: List<VoucherLineEntity>,
        allocations: List<PaymentAllocationEntity>,
        partyName: String?,
        treasuryName: String,
        targetTreasuryName: String?,
        scale: Int,
        displayScale: Int,
        targetScale: Int = scale,
        targetDisplayScale: Int = displayScale,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)
        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 15.5f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 10f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9.2f
            typeface = arFace
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.8f
            typeface = monoFace
        }
        val headerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 8.8f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val fillTeal = Paint().apply { color = Color.parseColor("#155E59") }
        val boxBg = Paint().apply { color = Color.parseColor("#F2F7F6") }
        val linePaint = Paint().apply { color = Color.parseColor("#D0D5DD"); strokeWidth = 0.8f }

        val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, 1).create())
        val canvas = page.canvas
        val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()
        var y = MARGIN

        val voucherTypeLabel = when (voucher.voucherType) {
            "receipt" -> if (isArabic) "سند قبض" else "Receipt Voucher"
            "payment" -> if (isArabic) "سند صرف" else "Payment Voucher"
            else -> if (isArabic) "سند تحويل بين الخزائن" else "Treasury Transfer Voucher"
        }
        val coName = if (isArabic) company.legalNameAr else company.legalNameEn
        y += drawBidiText(canvas, coName, MARGIN, y, contentWidth, titlePaint, isArabic) + 4f
        y += drawBidiText(canvas, "$voucherTypeLabel — ${voucher.voucherNumber}", MARGIN, y, contentWidth, boldPaint, isArabic) + 8f

        canvas.drawRoundRect(MARGIN, y, A4_WIDTH - MARGIN, y + 72f, 8f, 8f, boxBg)
        val amtStr = "${MoneyEngine.formatMinor(voucher.amountMinor, scale, displayScale)} ${voucher.currencyCode}"
        drawBidiText(
            canvas,
            if (isArabic) "التاريخ: ${voucher.voucherDate}  |  المبلغ: $amtStr  |  سعر الصرف: ${voucher.exchangeRate}"
            else "Date: ${voucher.voucherDate} | Amount: $amtStr | FX Rate: ${voucher.exchangeRate}",
            MARGIN + 10f, y + 8f, contentWidth - 20, boldPaint, isArabic
        )
        drawBidiText(
            canvas,
            if (isArabic) "الخزينة/البنك: $treasuryName" + (targetTreasuryName?.let { " → $it" } ?: "")
            else "Treasury/Bank: $treasuryName" + (targetTreasuryName?.let { " -> $it" } ?: ""),
            MARGIN + 10f, y + 28f, contentWidth - 20, bodyPaint, isArabic
        )
        val targetAmtMinor = voucher.targetAmountMinor
        val thirdLine = when {
            !partyName.isNullOrBlank() -> if (isArabic) "الطرف التجاري: $partyName" else "Party: $partyName"
            !voucher.targetCurrencyCode.isNullOrBlank() && targetAmtMinor != null && targetAmtMinor > 0L -> {
                val targetAmt = "${MoneyEngine.formatMinor(targetAmtMinor, targetScale, targetDisplayScale)} ${voucher.targetCurrencyCode}"
                if (isArabic) "المبلغ المحوّل بعملة الاستلام: $targetAmt" else "Converted Target Amount: $targetAmt"
            }
            else -> if (isArabic) "البيان: ${voucher.description}" else "Description: ${voucher.description}"
        }
        drawBidiText(canvas, thirdLine, MARGIN + 10f, y + 48f, contentWidth - 20, bodyPaint, isArabic)
        y += 84f

        if (voucher.description.isNotBlank()) {
            y += drawBidiText(
                canvas,
                (if (isArabic) "البيان: " else "Memo: ") + voucher.description,
                MARGIN, y, contentWidth, bodyPaint, isArabic
            ) + 8f
        }
        if (voucher.feeMinor > 0L) {
            val feeStr = "${MoneyEngine.formatMinor(voucher.feeMinor, scale, displayScale)} ${voucher.currencyCode}"
            y += drawBidiText(
                canvas,
                (if (isArabic) "عمولة/رسوم التحويل: " else "Transfer Fee: ") + feeStr,
                MARGIN, y, contentWidth, bodyPaint, isArabic
            ) + 6f
        }
        if (voucher.advanceMinor > 0L) {
            val advStr = "${MoneyEngine.formatMinor(voucher.advanceMinor, scale, displayScale)} ${voucher.currencyCode}"
            y += drawBidiText(
                canvas,
                (if (isArabic) "الرصيد المسجل كدفعة مقدمة على الحساب: " else "Recorded as Advance Credit: ") + advStr,
                MARGIN, y, contentWidth, boldPaint, isArabic
            ) + 8f
        }

        if (lines.isNotEmpty()) {
            y += drawBidiText(
                canvas,
                if (isArabic) "تفاصيل بنود السند:" else "Voucher Line Breakdown:",
                MARGIN, y, contentWidth, boldPaint, isArabic
            ) + 6f
            canvas.drawRect(MARGIN, y, A4_WIDTH - MARGIN, y + 20f, fillTeal)
            if (isArabic) {
                drawBidiText(canvas, "#", 520f, y + 4f, 36, headerPaint, true)
                drawBidiText(canvas, "البيان", 160f, y + 4f, 350, headerPaint, true)
                drawBidiText(canvas, "المبلغ", 36f, y + 4f, 118, headerPaint, true)
            } else {
                drawBidiText(canvas, "#", 36f, y + 4f, 36, headerPaint, false)
                drawBidiText(canvas, "Description", 78f, y + 4f, 340, headerPaint, false)
                drawBidiText(canvas, "Amount", 426f, y + 4f, 130, headerPaint, false)
            }
            y += 24f
            lines.take(15).forEach { ln ->
                val vAmt = MoneyEngine.formatMinor(ln.amountMinor, scale, displayScale)
                if (isArabic) {
                    drawBidiText(canvas, "${ln.lineNo}", 520f, y, 36, monoPaint, false)
                    drawBidiText(canvas, ln.description.take(50), 160f, y, 350, bodyPaint, true)
                    drawBidiText(canvas, vAmt, 36f, y, 118, monoPaint, false)
                } else {
                    drawBidiText(canvas, "${ln.lineNo}", 36f, y, 36, monoPaint, false)
                    drawBidiText(canvas, ln.description.take(50), 78f, y, 340, bodyPaint, false)
                    drawBidiText(canvas, vAmt, 426f, y, 130, monoPaint, false)
                }
                y += 18f
                canvas.drawLine(MARGIN, y - 2f, A4_WIDTH - MARGIN, y - 2f, linePaint)
            }
            y += 10f
        }

        if (allocations.isNotEmpty()) {
            y += drawBidiText(
                canvas,
                if (isArabic) "تخصيص السداد على الفواتير:" else "Invoice Payment Allocations:",
                MARGIN, y, contentWidth, boldPaint, isArabic
            ) + 6f
            allocations.take(12).forEach { alloc ->
                val aAmt = "${MoneyEngine.formatMinor(alloc.amountMinor, scale, displayScale)} ${alloc.currencyCode}"
                val targetLabel = alloc.invoiceId ?: if (isArabic) "دفعة مقدمة على الحساب" else "Advance Credit"
                val lineText = "• $targetLabel — $aAmt (${alloc.paymentMethod})"
                y += drawBidiText(canvas, lineText, MARGIN, y, contentWidth, bodyPaint, isArabic) + 4f
            }
        }

        val hash = MoneyEngine.sha256Hex("${voucher.voucherNumber}|${voucher.amountMinor}|${voucher.currencyCode}|${voucher.voucherDate}").take(24)
        val brandSuffix = if (includeFreeWatermark) {
            if (isArabic) " — تم الإنشاء بواسطة ميزان ERP" else " — Generated with Mizan ERP"
        } else ""
        drawBidiText(
            canvas,
            if (isArabic) "بصمة التحقق المحاسبي: $hash$brandSuffix" else "Ledger Verification Hash: $hash$brandSuffix",
            MARGIN, A4_HEIGHT - 28f, contentWidth, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER
        )

        pdf.finishPage(page)
        return writePdfAndShare(context, pdf, "mizan_voucher_${voucher.voucherNumber}.pdf")
    }

    /**
     * Full Arabic/English A4 Physical Stock Count Variance & Governance Report PDF.
     */
    fun exportStockCountReportPdf(
        context: Context,
        company: CompanyEntity,
        session: StockCountSessionEntity,
        lines: List<StockCountLineEntity>,
        baseCurrencyCode: String,
        scale: Int,
        displayScale: Int,
        isArabic: Boolean = true,
        includeFreeWatermark: Boolean = false
    ): Intent {
        val pdf = PdfDocument()
        val arFace = arabicTypeface(context)
        val monoFace = monoTypeface(context)
        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#155E59")
            textSize = 15f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val boldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 9.8f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.6f
            typeface = arFace
        }
        val monoPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#101828")
            textSize = 8.2f
            typeface = monoFace
        }
        val headerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 8.4f
            typeface = Typeface.create(arFace, Typeface.BOLD)
        }
        val fillTeal = Paint().apply { color = Color.parseColor("#155E59") }
        val zebraPaint = Paint().apply { color = Color.parseColor("#F2F7F6") }

        val rowsPerPage = 28
        val chunks = if (lines.isEmpty()) listOf(emptyList()) else lines.chunked(rowsPerPage)
        val totalPages = chunks.size.coerceAtLeast(1)

        chunks.forEachIndexed { pageIndex, pageRows ->
            val page = pdf.startPage(PdfDocument.PageInfo.Builder(A4_WIDTH, A4_HEIGHT, pageIndex + 1).create())
            val canvas = page.canvas
            val contentWidth = (A4_WIDTH - MARGIN * 2).toInt()
            var y = MARGIN

            val coName = if (isArabic) company.legalNameAr else company.legalNameEn
            val title = if (isArabic) "تقرير الجرد الفعلي وفروقات المخزون — ${session.sessionNumber}" else "Physical Stock Count & Variance Report — ${session.sessionNumber}"
            y += drawBidiText(canvas, coName, MARGIN, y, contentWidth, titlePaint, isArabic) + 3f
            y += drawBidiText(canvas, title, MARGIN, y, contentWidth, boldPaint, isArabic) + 4f
            y += drawBidiText(
                canvas,
                if (isArabic) "تاريخ الجرد: ${session.countDate}  |  الحالة: ${session.status}  |  صافي فرق القيمة: ${MoneyEngine.formatMinor(session.netVarianceValueMinor, scale, displayScale)} $baseCurrencyCode"
                else "Count Date: ${session.countDate} | Status: ${session.status} | Net Variance: ${MoneyEngine.formatMinor(session.netVarianceValueMinor, scale, displayScale)} $baseCurrencyCode",
                MARGIN, y, contentWidth, bodyPaint, isArabic
            ) + 8f

            canvas.drawRect(MARGIN, y, A4_WIDTH - MARGIN, y + 20f, fillTeal)
            if (isArabic) {
                drawBidiText(canvas, "الصنف", 340f, y + 4f, 215, headerPaint, true)
                drawBidiText(canvas, "الدفترية", 270f, y + 4f, 66, headerPaint, true)
                drawBidiText(canvas, "الفعلية", 200f, y + 4f, 66, headerPaint, true)
                drawBidiText(canvas, "الفرق", 130f, y + 4f, 66, headerPaint, true)
                drawBidiText(canvas, "قيمة الفرق", 36f, y + 4f, 90, headerPaint, true)
            } else {
                drawBidiText(canvas, "Item", 36f, y + 4f, 215, headerPaint, false)
                drawBidiText(canvas, "Book", 256f, y + 4f, 66, headerPaint, false)
                drawBidiText(canvas, "Counted", 326f, y + 4f, 66, headerPaint, false)
                drawBidiText(canvas, "Diff", 396f, y + 4f, 66, headerPaint, false)
                drawBidiText(canvas, "Var Value", 466f, y + 4f, 90, headerPaint, false)
            }
            y += 23f

            pageRows.forEachIndexed { idx, ln ->
                if (idx % 2 == 1) {
                    canvas.drawRect(MARGIN, y - 1f, A4_WIDTH - MARGIN, y + 17f, zebraPaint)
                }
                val itemLabel = "${ln.sku} • ${ln.itemNameAr}"
                val bookStr = MoneyEngine.formatQtyScaled(ln.systemQtyScaled)
                val cntStr = MoneyEngine.formatQtyScaled(ln.countedQtyScaled)
                val diffStr = MoneyEngine.formatQtyScaled(ln.varianceQtyScaled)
                val valStr = MoneyEngine.formatMinor(ln.varianceValueMinor, scale, displayScale)
                if (isArabic) {
                    drawBidiText(canvas, itemLabel.take(36), 340f, y + 1f, 215, bodyPaint, true)
                    drawBidiText(canvas, bookStr, 270f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, cntStr, 200f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, diffStr, 130f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, valStr, 36f, y + 2f, 90, monoPaint, false)
                } else {
                    drawBidiText(canvas, itemLabel.take(36), 36f, y + 1f, 215, bodyPaint, false)
                    drawBidiText(canvas, bookStr, 256f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, cntStr, 326f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, diffStr, 396f, y + 2f, 66, monoPaint, false)
                    drawBidiText(canvas, valStr, 466f, y + 2f, 90, monoPaint, false)
                }
                y += 18f
            }

            val brandSuffix = if (includeFreeWatermark) {
                if (isArabic) " — تم الإنشاء بواسطة ميزان ERP" else " — Generated with Mizan ERP"
            } else ""
            val footer = if (isArabic) {
                "صفحة ${pageIndex + 1} من $totalPages$brandSuffix"
            } else {
                "Page ${pageIndex + 1} of $totalPages$brandSuffix"
            }
            drawBidiText(canvas, footer, MARGIN, A4_HEIGHT - 28f, contentWidth, bodyPaint, isArabic, Layout.Alignment.ALIGN_CENTER)
            pdf.finishPage(page)
        }

        return writePdfAndShare(context, pdf, "mizan_stock_count_${session.sessionNumber}.pdf")
    }

    private fun writePdfAndShare(context: Context, pdf: PdfDocument, fileName: String): Intent {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        val file = File(dir, fileName)
        FileOutputStream(file).use { pdf.writeTo(it) }
        pdf.close()
        return buildShareIntent(context, file, "application/pdf")
    }

    private fun buildShareIntent(context: Context, file: File, mimeType: String): Intent {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        return Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
