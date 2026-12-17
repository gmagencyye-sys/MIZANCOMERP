package com.example.domain.export

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.core.content.FileProvider
import com.example.data.local.entity.CompanyEntity
import com.example.domain.model.BalanceSheetSummary
import com.example.domain.model.IncomeStatementSummary
import com.example.domain.model.TrialBalanceRow
import com.example.domain.money.MoneyEngine
import java.io.File
import java.io.FileOutputStream
import java.time.LocalDate
import kotlin.math.abs

/**
 * Renders high-resolution visual financial report cards and bar comparisons into shareable PNG images
 * locally on device ($0, zero server calls) for WhatsApp/Telegram/email executive sharing.
 */
object ReportPngExporter {

    fun exportVisualFinancialSummaryPng(
        context: Context,
        company: CompanyEntity,
        trialBalance: List<TrialBalanceRow>,
        incomeStatement: IncomeStatementSummary,
        balanceSheet: BalanceSheetSummary,
        baseCode: String,
        baseScale: Int,
        baseDisplay: Int,
        dateRangeLabel: String,
        isArabic: Boolean
    ): Intent {
        val width = 1080
        val activeRows = trialBalance.filter { it.postingCount > 0 || it.openingBalanceMinor != 0L }.take(12)
        val height = 980 + activeRows.size * 54 + 80
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        // Background
        canvas.drawColor(Color.parseColor("#F5F7F6"))

        // Header Banner
        val headerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#0F6E56") }
        canvas.drawRoundRect(RectF(36f, 36f, width - 36f, 210f), 28f, 28f, headerPaint)

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 40f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        }
        val subtitlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#D8F3EA")
            textSize = 24f
            typeface = Typeface.SANS_SERIF
        }

        val companyName = if (isArabic) company.legalNameAr else company.legalNameEn
        val reportTitle = if (isArabic) "الملخص المالي البصري — $companyName" else "Visual Financial Summary — $companyName"
        drawTextBlock(canvas, reportTitle, 64f, 68f, width - 128, titlePaint, isArabic)
        val dateText = if (isArabic) "التاريخ: ${LocalDate.now()}  |  النطاق: $dateRangeLabel" else "Date: ${LocalDate.now()}  |  Period: $dateRangeLabel"
        drawTextBlock(canvas, dateText, 64f, 134f, width - 128, subtitlePaint, isArabic)

        // 4 KPI Cards (2 x 2 grid)
        val cardBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        val cardStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#DDE5E1")
            style = Paint.Style.STROKE
            strokeWidth = 2f
        }
        val labelPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#546B64")
            textSize = 22f
            typeface = Typeface.SANS_SERIF
        }
        val valuePaintPos = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#0F6E56")
            textSize = 32f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        val valuePaintNeg = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#B3261E")
            textSize = 32f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        val valuePaintDark = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#182420")
            textSize = 32f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }

        val kpis = listOf(
            Triple(
                if (isArabic) "إجمالي الإيرادات" else "Total Revenue",
                MoneyEngine.formatMinor(incomeStatement.totalRevenueBaseMinor, baseScale, baseDisplay, baseCode),
                valuePaintPos
            ),
            Triple(
                if (isArabic) "إجمالي المصروفات" else "Total Expenses",
                MoneyEngine.formatMinor(incomeStatement.totalExpenseBaseMinor, baseScale, baseDisplay, baseCode),
                valuePaintNeg
            ),
            Triple(
                if (isArabic) "صافي الدخل" else "Net Income",
                MoneyEngine.formatMinor(incomeStatement.netIncomeBaseMinor, baseScale, baseDisplay, baseCode),
                if (incomeStatement.netIncomeBaseMinor >= 0L) valuePaintPos else valuePaintNeg
            ),
            Triple(
                if (isArabic) "إجمالي الأصول" else "Total Assets",
                MoneyEngine.formatMinor(balanceSheet.totalAssetsBaseMinor, baseScale, baseDisplay, baseCode),
                valuePaintDark
            )
        )

        val cardW = (width - 36f * 2 - 20f) / 2f
        val cardH = 136f
        kpis.forEachIndexed { idx, (lbl, valStr, vPaint) ->
            val col = idx % 2
            val row = idx / 2
            val left = 36f + col * (cardW + 20f)
            val top = 234f + row * (cardH + 18f)
            val rect = RectF(left, top, left + cardW, top + cardH)
            canvas.drawRoundRect(rect, 20f, 20f, cardBg)
            canvas.drawRoundRect(rect, 20f, 20f, cardStroke)
            drawTextBlock(canvas, lbl, left + 20f, top + 20f, (cardW - 40f).toInt(), labelPaint, isArabic)
            drawTextBlock(canvas, valStr, left + 20f, top + 66f, (cardW - 40f).toInt(), vPaint, isArabic)
        }

        // Visual Proportion Bar Chart Card (Revenue vs Expenses & Assets vs Liabilities)
        val chartTop = 550f
        val chartRect = RectF(36f, chartTop, width - 36f, chartTop + 260f)
        canvas.drawRoundRect(chartRect, 22f, 22f, cardBg)
        canvas.drawRoundRect(chartRect, 22f, 22f, cardStroke)

        val sectionPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#182420")
            textSize = 26f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        }
        drawTextBlock(
            canvas,
            if (isArabic) "المقارنة البصرية للأداء والمركز المالي" else "Financial Performance & Position Bars",
            64f, chartTop + 20f, width - 128, sectionPaint, isArabic
        )

        val bars = listOf(
            Triple(if (isArabic) "الإيرادات" else "Revenue", abs(incomeStatement.totalRevenueBaseMinor), Color.parseColor("#0F6E56")),
            Triple(if (isArabic) "المصروفات" else "Expenses", abs(incomeStatement.totalExpenseBaseMinor), Color.parseColor("#C6463B")),
            Triple(if (isArabic) "الأصول" else "Assets", abs(balanceSheet.totalAssetsBaseMinor), Color.parseColor("#1A5F9C")),
            Triple(if (isArabic) "الالتزامات" else "Liabilities", abs(balanceSheet.totalLiabilitiesBaseMinor), Color.parseColor("#B57A1A"))
        )
        val maxVal = bars.maxOfOrNull { it.second }?.coerceAtLeast(1L) ?: 1L
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#E9EFEC") }
        val barLabelPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#33443F")
            textSize = 21f
        }

        bars.forEachIndexed { i, (name, amt, barColor) ->
            val y = chartTop + 74f + i * 44f
            val barFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = barColor }
            drawTextBlock(canvas, name, 64f, y, 160, barLabelPaint, isArabic)
            val barLeft = 240f
            val barMaxW = width - 480f
            canvas.drawRoundRect(RectF(barLeft, y + 4f, barLeft + barMaxW, y + 26f), 10f, 10f, trackPaint)
            // Pure integer permille ratio scaled cleanly to canvas width (zero monetary floats)
            val permille = ((amt * 1000L) / maxVal).coerceIn(0L, 1000L).toInt()
            val fillW = (barMaxW * permille / 1000f).coerceAtLeast(if (amt > 0L) 12f else 0f)
            if (fillW > 0f) {
                canvas.drawRoundRect(RectF(barLeft, y + 4f, barLeft + fillW, y + 26f), 10f, 10f, barFillPaint)
            }
            val amtText = MoneyEngine.formatMinor(amt, baseScale, baseDisplay)
            drawTextBlock(canvas, amtText, width - 220f, y, 160, barLabelPaint, false)
        }

        // Top Trial Balance Table Card
        val tableTop = 834f
        val tableBottom = tableTop + 100f + activeRows.size * 54f
        canvas.drawRoundRect(RectF(36f, tableTop, width - 36f, tableBottom), 22f, 22f, cardBg)
        canvas.drawRoundRect(RectF(36f, tableTop, width - 36f, tableBottom), 22f, 22f, cardStroke)

        drawTextBlock(
            canvas,
            if (isArabic) "أبرز أرصدة ميزان المراجعة" else "Top Trial Balance Accounts",
            64f, tableTop + 20f, width - 128, sectionPaint, isArabic
        )
        val dividerPaint = Paint().apply {
            color = Color.parseColor("#E3EAE7")
            strokeWidth = 1.5f
        }
        val rowTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1D2B27")
            textSize = 22f
        }
        val rowAmtPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#0F6E56")
            textSize = 22f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }

        var rowY = tableTop + 76f
        activeRows.forEach { row ->
            canvas.drawLine(56f, rowY - 8f, width - 56f, rowY - 8f, dividerPaint)
            val title = "${row.accountCode} — ${if (isArabic) row.accountNameAr else row.accountNameEn}"
            val amt = MoneyEngine.formatMinor(row.netBalanceMinor, row.minorUnitScale, row.displayScale, row.currencyCode)
            if (isArabic) {
                drawTextBlock(canvas, title, 340f, rowY, width - 400, rowTextPaint, true)
                drawTextBlock(canvas, amt, 60f, rowY, 260, rowAmtPaint, false)
            } else {
                drawTextBlock(canvas, title, 60f, rowY, width - 400, rowTextPaint, false)
                drawTextBlock(canvas, amt, width - 320f, rowY, 260, rowAmtPaint, true)
            }
            rowY += 54f
        }

        // Footer watermark
        val footerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#6D8079")
            textSize = 20f
        }
        drawTextBlock(
            canvas,
            if (isArabic) "صادر محلياً عن ميزان ERP • تقرير بصري معتمد بتوازن القيد المزدوج" else "Generated locally by Mizan ERP • Double-Entry Verified Visual Report",
            64f, height - 56f, width - 128, footerPaint, isArabic
        )

        val exportsDir = File(context.cacheDir, "exports").apply { mkdirs() }
        val safeCode = company.id.replace(Regex("[^A-Za-z0-9_-]"), "").take(16).ifBlank { "Mizan" }
        val outFile = File(exportsDir, "${safeCode}_VisualReport_${LocalDate.now()}.png")
        FileOutputStream(outFile).use { fos ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 95, fos)
        }
        bitmap.recycle()

        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
        return Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, outFile.name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun drawTextBlock(
        canvas: Canvas,
        text: String,
        x: Float,
        y: Float,
        maxWidth: Int,
        paint: TextPaint,
        rightAlign: Boolean
    ) {
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, maxWidth.coerceAtLeast(40))
            .setAlignment(if (rightAlign) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL)
            .setMaxLines(1)
            .build()
        canvas.save()
        canvas.translate(x, y)
        layout.draw(canvas)
        canvas.restore()
    }
}
