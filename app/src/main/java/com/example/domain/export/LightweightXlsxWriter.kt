package com.example.domain.export

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.PartyEntity
import com.example.domain.model.BalanceSheetSummary
import com.example.domain.model.IncomeStatementSummary
import com.example.domain.model.TrialBalanceRow
import com.example.domain.money.MoneyEngine
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

sealed class XlsxCell {
    data class Text(val value: String, val isHeader: Boolean = false, val isBold: Boolean = false) : XlsxCell()
    data class Money(val amountMinor: Long, val minorUnitScale: Int = 2, val isBold: Boolean = false) : XlsxCell()
    data class Quantity(val qtyScaled: Long) : XlsxCell()
    data class Integer(val value: Long) : XlsxCell()
}

data class XlsxSheet(
    val name: String,
    val rightToLeft: Boolean = true,
    val rows: List<List<XlsxCell>>
)

/**
 * Lightweight, zero-dependency OpenXML `.xlsx` workbook writer built directly over JDK `ZipOutputStream`.
 * Avoids Apache POI (which bloats APK size and breaks R8 on Android), uses zero Float/Double arithmetic,
 * supports native RTL Arabic worksheets (`rightToLeft="1"`), styled headers, and exact numeric cells.
 */
object LightweightXlsxWriter {

    fun writeWorkbookBytes(sheets: List<XlsxSheet>): ByteArray {
        require(sheets.isNotEmpty()) { "Workbook must contain at least one sheet." }
        val baos = ByteArrayOutputStream(16_384)
        ZipOutputStream(baos).use { zip ->
            writeZipEntry(zip, "[Content_Types].xml", buildContentTypesXml(sheets.size))
            writeZipEntry(zip, "_rels/.rels", buildRootRelsXml())
            writeZipEntry(zip, "xl/workbook.xml", buildWorkbookXml(sheets))
            writeZipEntry(zip, "xl/_rels/workbook.xml.rels", buildWorkbookRelsXml(sheets.size))
            writeZipEntry(zip, "xl/styles.xml", buildStylesXml())
            sheets.forEachIndexed { idx, sheet ->
                writeZipEntry(zip, "xl/worksheets/sheet${idx + 1}.xml", buildWorksheetXml(sheet))
            }
        }
        return baos.toByteArray()
    }

    fun exportFinancialWorkbookXlsx(
        context: Context,
        company: CompanyEntity,
        trialBalance: List<TrialBalanceRow>,
        incomeStatement: IncomeStatementSummary,
        balanceSheet: BalanceSheetSummary,
        invoices: List<InvoiceEntity>,
        items: List<InventoryItemEntity>,
        parties: List<PartyEntity>,
        baseCode: String,
        baseScale: Int,
        isArabic: Boolean
    ): Intent {
        val sheets = buildList {
            // Sheet 1: Trial Balance
            add(
                XlsxSheet(
                    name = if (isArabic) "ميزان المراجعة" else "Trial Balance",
                    rightToLeft = isArabic,
                    rows = buildList {
                        add(
                            listOf(
                                XlsxCell.Text(if (isArabic) "رمز الحساب" else "Account Code", isHeader = true),
                                XlsxCell.Text(if (isArabic) "اسم الحساب" else "Account Name", isHeader = true),
                                XlsxCell.Text(if (isArabic) "العملة" else "Currency", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الرصيد الافتتاحي" else "Opening Balance", isHeader = true),
                                XlsxCell.Text(if (isArabic) "مدين" else "Debit", isHeader = true),
                                XlsxCell.Text(if (isArabic) "دائن" else "Credit", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الصافي" else "Net Balance", isHeader = true)
                            )
                        )
                        trialBalance.filter { it.postingCount > 0 || it.openingBalanceMinor != 0L }.forEach { r ->
                            add(
                                listOf(
                                    XlsxCell.Text(r.accountCode),
                                    XlsxCell.Text(if (isArabic) r.accountNameAr else r.accountNameEn),
                                    XlsxCell.Text(r.currencyCode),
                                    XlsxCell.Money(r.openingBalanceMinor, r.minorUnitScale),
                                    XlsxCell.Money(r.totalDebitMinor, r.minorUnitScale),
                                    XlsxCell.Money(r.totalCreditMinor, r.minorUnitScale),
                                    XlsxCell.Money(r.netBalanceMinor, r.minorUnitScale, isBold = true)
                                )
                            )
                        }
                    }
                )
            )

            // Sheet 2: Financial Statements Summary (P&L + Balance Sheet)
            add(
                XlsxSheet(
                    name = if (isArabic) "القوائم المالية" else "Financial Summary",
                    rightToLeft = isArabic,
                    rows = listOf(
                        listOf(
                            XlsxCell.Text(if (isArabic) "البند المالي" else "Financial Metric", isHeader = true),
                            XlsxCell.Text(if (isArabic) "المبلغ ($baseCode)" else "Amount ($baseCode)", isHeader = true),
                            XlsxCell.Text(if (isArabic) "القسم" else "Section", isHeader = true)
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "إجمالي الإيرادات" else "Total Revenue"),
                            XlsxCell.Money(incomeStatement.totalRevenueBaseMinor, baseScale),
                            XlsxCell.Text(if (isArabic) "قائمة الدخل" else "Income Statement")
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "إجمالي المصروفات" else "Total Expenses"),
                            XlsxCell.Money(incomeStatement.totalExpenseBaseMinor, baseScale),
                            XlsxCell.Text(if (isArabic) "قائمة الدخل" else "Income Statement")
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "صافي الربح / الخسارة" else "Net Income / Loss", isBold = true),
                            XlsxCell.Money(incomeStatement.netIncomeBaseMinor, baseScale, isBold = true),
                            XlsxCell.Text(if (isArabic) "قائمة الدخل" else "Income Statement")
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "إجمالي الأصول" else "Total Assets"),
                            XlsxCell.Money(balanceSheet.totalAssetsBaseMinor, baseScale),
                            XlsxCell.Text(if (isArabic) "الميزانية العمومية" else "Balance Sheet")
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "إجمالي الالتزامات" else "Total Liabilities"),
                            XlsxCell.Money(balanceSheet.totalLiabilitiesBaseMinor, baseScale),
                            XlsxCell.Text(if (isArabic) "الميزانية العمومية" else "Balance Sheet")
                        ),
                        listOf(
                            XlsxCell.Text(if (isArabic) "إجمالي حقوق الملكية" else "Total Equity"),
                            XlsxCell.Money(balanceSheet.totalEquityWithNetIncomeBaseMinor, baseScale),
                            XlsxCell.Text(if (isArabic) "الميزانية العمومية" else "Balance Sheet")
                        )
                    )
                )
            )

            // Sheet 3: Invoices Ledger
            add(
                XlsxSheet(
                    name = if (isArabic) "سجل الفواتير" else "Invoices",
                    rightToLeft = isArabic,
                    rows = buildList {
                        add(
                            listOf(
                                XlsxCell.Text(if (isArabic) "رقم الفاتورة" else "Invoice #", isHeader = true),
                                XlsxCell.Text(if (isArabic) "النوع" else "Type", isHeader = true),
                                XlsxCell.Text(if (isArabic) "التاريخ" else "Date", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الحالة" else "Status", isHeader = true),
                                XlsxCell.Text(if (isArabic) "العملة" else "Currency", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الإجمالي" else "Total", isHeader = true),
                                XlsxCell.Text(if (isArabic) "المدفوع" else "Paid", isHeader = true)
                            )
                        )
                        invoices.forEach { inv ->
                            add(
                                listOf(
                                    XlsxCell.Text(inv.invoiceNumber),
                                    XlsxCell.Text(inv.invoiceType),
                                    XlsxCell.Text(inv.issueDate),
                                    XlsxCell.Text(inv.status),
                                    XlsxCell.Text(inv.currencyCode),
                                    XlsxCell.Money(inv.totalMinor, baseScale),
                                    XlsxCell.Money(inv.paidMinor, baseScale)
                                )
                            )
                        }
                    }
                )
            )

            // Sheet 4: Inventory Items
            add(
                XlsxSheet(
                    name = if (isArabic) "المخزون" else "Inventory",
                    rightToLeft = isArabic,
                    rows = buildList {
                        add(
                            listOf(
                                XlsxCell.Text("SKU", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الباركود" else "Barcode", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الاسم بالعربية" else "Name AR", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الاسم بالإنجليزية" else "Name EN", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الكمية" else "Qty On Hand", isHeader = true),
                                XlsxCell.Text(if (isArabic) "سعر البيع" else "Sale Price", isHeader = true),
                                XlsxCell.Text(if (isArabic) "متوسط التكلفة" else "Avg Cost", isHeader = true)
                            )
                        )
                        items.forEach { itm ->
                            add(
                                listOf(
                                    XlsxCell.Text(itm.sku),
                                    XlsxCell.Text(itm.barcode),
                                    XlsxCell.Text(itm.nameAr),
                                    XlsxCell.Text(itm.nameEn),
                                    XlsxCell.Quantity(itm.qtyOnHandScaled),
                                    XlsxCell.Money(itm.salePriceMinor, baseScale),
                                    XlsxCell.Money(itm.weightedAvgCostMinor, baseScale)
                                )
                            )
                        }
                    }
                )
            )

            // Sheet 5: Parties
            add(
                XlsxSheet(
                    name = if (isArabic) "العملاء والموردون" else "Parties",
                    rightToLeft = isArabic,
                    rows = buildList {
                        add(
                            listOf(
                                XlsxCell.Text(if (isArabic) "الرمز" else "Code", isHeader = true),
                                XlsxCell.Text(if (isArabic) "النوع" else "Type", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الاسم" else "Name", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الهاتف" else "Phone", isHeader = true),
                                XlsxCell.Text(if (isArabic) "الرقم الضريبي" else "Tax ID", isHeader = true),
                                XlsxCell.Text(if (isArabic) "العملة" else "Currency", isHeader = true),
                                XlsxCell.Text(if (isArabic) "حد الائتمان" else "Credit Limit", isHeader = true)
                            )
                        )
                        parties.forEach { p ->
                            add(
                                listOf(
                                    XlsxCell.Text(p.code),
                                    XlsxCell.Text(p.partyType),
                                    XlsxCell.Text(if (isArabic) p.nameAr else p.nameEn),
                                    XlsxCell.Text(p.phone),
                                    XlsxCell.Text(p.taxNumber),
                                    XlsxCell.Text(p.currencyCode),
                                    XlsxCell.Money(p.creditLimitMinor, baseScale)
                                )
                            )
                        }
                    }
                )
            )
        }

        val bytes = writeWorkbookBytes(sheets)
        val exportsDir = File(context.cacheDir, "exports").apply { mkdirs() }
        val safeCompany = company.id.replace(Regex("[^A-Za-z0-9_-]"), "").take(16).ifBlank { "Mizan" }
        val fileName = "${safeCompany}_Financials_${LocalDate.now()}.xlsx"
        val outFile = File(exportsDir, fileName)
        outFile.writeBytes(bytes)

        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
        return Intent(Intent.ACTION_SEND).apply {
            type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, fileName)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun writeZipEntry(zip: ZipOutputStream, name: String, content: String) {
        zip.putNextEntry(ZipEntry(name))
        zip.write(content.toByteArray(Charsets.UTF_8))
        zip.closeEntry()
    }

    private fun buildContentTypesXml(sheetCount: Int): String = buildString {
        append("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""")
        append("""<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">""")
        append("""<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>""")
        append("""<Default Extension="xml" ContentType="application/xml"/>""")
        append("""<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>""")
        append("""<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>""")
        for (i in 1..sheetCount) {
            append("""<Override PartName="/xl/worksheets/sheet$i.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>""")
        }
        append("""</Types>""")
    }

    private fun buildRootRelsXml(): String =
        """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
            """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">""" +
            """<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>""" +
            """</Relationships>"""

    private fun buildWorkbookXml(sheets: List<XlsxSheet>): String = buildString {
        append("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""")
        append("""<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">""")
        append("""<sheets>""")
        sheets.forEachIndexed { idx, s ->
            val safeName = sanitizeSheetName(s.name, idx + 1)
            append("""<sheet name="${escapeXml(safeName)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>""")
        }
        append("""</sheets></workbook>""")
    }

    private fun buildWorkbookRelsXml(sheetCount: Int): String = buildString {
        append("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""")
        append("""<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">""")
        for (i in 1..sheetCount) {
            append("""<Relationship Id="rId$i" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet$i.xml"/>""")
        }
        append("""<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>""")
        append("""</Relationships>""")
    }

    /**
     * Styles index table:
     *  0 = default normal text
     *  1 = header cell (bold white on emerald/teal #0F6E56 fill)
     *  2 = bold text
     *  3 = numeric 2-decimal (#,##0.00)
     *  4 = numeric 2-decimal bold (#,##0.00)
     *  5 = numeric 0-decimal (#,##0)
     *  6 = numeric 3-decimal (#,##0.000)
     */
    private fun buildStylesXml(): String =
        """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
            """<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">""" +
            """<numFmts count="3">""" +
            """<numFmt numFmtId="164" formatCode="#,##0.00"/>""" +
            """<numFmt numFmtId="165" formatCode="#,##0"/>""" +
            """<numFmt numFmtId="166" formatCode="#,##0.000"/>""" +
            """</numFmts>""" +
            """<fonts count="3">""" +
            """<font><sz val="11"/><name val="Calibri"/></font>""" +
            """<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>""" +
            """<font><b/><sz val="11"/><name val="Calibri"/></font>""" +
            """</fonts>""" +
            """<fills count="3">""" +
            """<fill><patternFill patternType="none"/></fill>""" +
            """<fill><patternFill patternType="gray125"/></fill>""" +
            """<fill><patternFill patternType="solid"><fgColor rgb="FF0F6E56"/><bgColor indexed="64"/></patternFill></fill>""" +
            """</fills>""" +
            """<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>""" +
            """<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>""" +
            """<cellXfs count="7">""" +
            """<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>""" +
            """<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>""" +
            """<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>""" +
            """<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>""" +
            """<xf numFmtId="164" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>""" +
            """<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>""" +
            """<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>""" +
            """</cellXfs>""" +
            """</styleSheet>"""

    private fun buildWorksheetXml(sheet: XlsxSheet): String = buildString {
        append("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""")
        append("""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">""")
        val rtlAttr = if (sheet.rightToLeft) """ rightToLeft="1"""" else ""
        append("""<sheetViews><sheetView workbookViewId="0"$rtlAttr/></sheetViews>""")
        append("""<sheetData>""")
        sheet.rows.forEachIndexed { rIdx, row ->
            val rowNum = rIdx + 1
            append("""<row r="$rowNum">""")
            row.forEachIndexed { cIdx, cell ->
                val ref = "${columnIndexToLetters(cIdx)}$rowNum"
                when (cell) {
                    is XlsxCell.Text -> {
                        val styleId = when {
                            cell.isHeader -> 1
                            cell.isBold -> 2
                            else -> 0
                        }
                        val safeText = SpreadsheetSanitizer.sanitizeForSpreadsheet(cell.value)
                        append("""<c r="$ref" t="inlineStr" s="$styleId"><is><t>${escapeXml(safeText)}</t></is></c>""")
                    }
                    is XlsxCell.Money -> {
                        val numericStr = MoneyEngine.formatMinor(cell.amountMinor, cell.minorUnitScale, cell.minorUnitScale).replace(",", "")
                        val styleId = when {
                            cell.minorUnitScale == 0 -> 5
                            cell.minorUnitScale >= 3 -> 6
                            cell.isBold -> 4
                            else -> 3
                        }
                        append("""<c r="$ref" s="$styleId"><v>$numericStr</v></c>""")
                    }
                    is XlsxCell.Quantity -> {
                        val qtyStr = MoneyEngine.formatQtyScaled(cell.qtyScaled).replace(",", "")
                        append("""<c r="$ref" s="3"><v>$qtyStr</v></c>""")
                    }
                    is XlsxCell.Integer -> {
                        append("""<c r="$ref" s="5"><v>${cell.value}</v></c>""")
                    }
                }
            }
            append("""</row>""")
        }
        append("""</sheetData></worksheet>""")
    }

    fun columnIndexToLetters(index: Int): String {
        var n = index
        val sb = StringBuilder()
        while (n >= 0) {
            sb.append(('A'.code + (n % 26)).toChar())
            n = (n / 26) - 1
        }
        return sb.reverse().toString()
    }

    private fun sanitizeSheetName(raw: String, fallbackIndex: Int): String {
        val cleaned = raw.replace(Regex("[\\\\/*?:\\[\\]]"), " ").trim().take(31)
        return cleaned.ifBlank { "Sheet$fallbackIndex" }
    }

    private fun escapeXml(text: String): String = text
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&apos;")
}
