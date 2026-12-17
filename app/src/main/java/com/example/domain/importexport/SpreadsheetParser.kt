package com.example.domain.importexport

import org.w3c.dom.Element
import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream
import javax.xml.parsers.DocumentBuilderFactory

data class ParsedSpreadsheetTable(
    val headers: List<String>,
    val rows: List<List<String>>
)

/**
 * Pure Kotlin, zero-dependency spreadsheet parser supporting UTF-8 CSV (RFC-4180)
 * and OpenXML `.xlsx` (via JDK `ZipInputStream` + standard DOM XML parser — zero Apache POI).
 */
object SpreadsheetParser {

    fun parse(bytes: ByteArray, fileName: String = ""): ParsedSpreadsheetTable {
        val isZip = bytes.size >= 4 &&
            bytes[0] == 0x50.toByte() && bytes[1] == 0x4B.toByte() &&
            bytes[2] == 0x03.toByte() && bytes[3] == 0x04.toByte()
        return if (isZip || fileName.lowercase().endsWith(".xlsx")) {
            parseXlsx(bytes)
        } else {
            parseCsv(bytes)
        }
    }

    fun parseCsv(bytes: ByteArray): ParsedSpreadsheetTable {
        var text = bytes.toString(Charsets.UTF_8)
        if (text.startsWith("\uFEFF")) {
            text = text.substring(1)
        }
        val firstLine = text.lineSequence().firstOrNull { it.isNotBlank() } ?: return ParsedSpreadsheetTable(emptyList(), emptyList())
        val delimiter = when {
            firstLine.count { it == ';' } > firstLine.count { it == ',' } -> ';'
            firstLine.count { it == '\t' } > firstLine.count { it == ',' } -> '\t'
            else -> ','
        }

        val allRows = mutableListOf<List<String>>()
        val currentRow = mutableListOf<String>()
        val cell = StringBuilder()
        var inQuotes = false
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            when {
                inQuotes -> {
                    if (ch == '"') {
                        if (i + 1 < text.length && text[i + 1] == '"') {
                            cell.append('"')
                            i++
                        } else {
                            inQuotes = false
                        }
                    } else {
                        cell.append(ch)
                    }
                }
                ch == '"' -> inQuotes = true
                ch == delimiter -> {
                    currentRow += cell.toString().trim()
                    cell.clear()
                }
                ch == '\r' -> {
                    // ignore CR, handle LF next
                }
                ch == '\n' -> {
                    currentRow += cell.toString().trim()
                    cell.clear()
                    if (currentRow.any { it.isNotBlank() }) {
                        allRows += currentRow.toList()
                    }
                    currentRow.clear()
                }
                else -> cell.append(ch)
            }
            i++
        }
        if (cell.isNotEmpty() || currentRow.isNotEmpty()) {
            currentRow += cell.toString().trim()
            if (currentRow.any { it.isNotBlank() }) {
                allRows += currentRow.toList()
            }
        }

        if (allRows.isEmpty()) return ParsedSpreadsheetTable(emptyList(), emptyList())
        return ParsedSpreadsheetTable(
            headers = allRows.first(),
            rows = allRows.drop(1)
        )
    }

    fun parseXlsx(bytes: ByteArray): ParsedSpreadsheetTable {
        var sharedStringsXml: ByteArray? = null
        var firstSheetXml: ByteArray? = null

        ZipInputStream(ByteArrayInputStream(bytes)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                val name = entry.name.lowercase()
                when {
                    name == "xl/sharedstrings.xml" -> sharedStringsXml = zis.readBytes()
                    name == "xl/worksheets/sheet1.xml" -> firstSheetXml = zis.readBytes()
                    firstSheetXml == null && name.startsWith("xl/worksheets/sheet") && name.endsWith(".xml") -> {
                        firstSheetXml = zis.readBytes()
                    }
                }
                zis.closeEntry()
            }
        }

        val sheetBytes = firstSheetXml ?: return ParsedSpreadsheetTable(emptyList(), emptyList())
        val sharedStrings = sharedStringsXml?.let { parseSharedStrings(it) } ?: emptyList()

        val dbf = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = false
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        }
        val doc = dbf.newDocumentBuilder().parse(ByteArrayInputStream(sheetBytes))
        val rowNodes = doc.getElementsByTagName("row")

        val parsedRows = mutableListOf<List<String>>()
        for (r in 0 until rowNodes.length) {
            val rowEl = rowNodes.item(r) as? Element ?: continue
            val cellNodes = rowEl.getElementsByTagName("c")
            val rowMap = mutableMapOf<Int, String>()
            var maxCol = -1
            var sequentialCol = 0

            for (c in 0 until cellNodes.length) {
                val cEl = cellNodes.item(c) as? Element ?: continue
                val ref = cEl.getAttribute("r")
                val colIdx = if (ref.isNotBlank()) columnLettersToIndex(ref) else sequentialCol
                sequentialCol = colIdx + 1
                if (colIdx > maxCol) maxCol = colIdx

                val cellType = cEl.getAttribute("t")
                val rawValue = when (cellType) {
                    "s" -> {
                        val idxStr = firstChildText(cEl, "v").trim()
                        idxStr.toIntOrNull()?.let { sharedStrings.getOrNull(it) }.orEmpty()
                    }
                    "inlineStr" -> {
                        val isNodes = cEl.getElementsByTagName("t")
                        buildString {
                            for (k in 0 until isNodes.length) append(isNodes.item(k).textContent.orEmpty())
                        }
                    }
                    else -> firstChildText(cEl, "v")
                }.trim()
                rowMap[colIdx] = rawValue
            }

            if (maxCol >= 0) {
                val denseRow = (0..maxCol).map { rowMap[it].orEmpty() }
                if (denseRow.any { it.isNotBlank() }) {
                    parsedRows += denseRow
                }
            }
        }

        if (parsedRows.isEmpty()) return ParsedSpreadsheetTable(emptyList(), emptyList())
        return ParsedSpreadsheetTable(
            headers = parsedRows.first(),
            rows = parsedRows.drop(1)
        )
    }

    private fun parseSharedStrings(xmlBytes: ByteArray): List<String> {
        val dbf = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = false
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        }
        val doc = dbf.newDocumentBuilder().parse(ByteArrayInputStream(xmlBytes))
        val siNodes = doc.getElementsByTagName("si")
        val list = ArrayList<String>(siNodes.length)
        for (i in 0 until siNodes.length) {
            val siEl = siNodes.item(i) as? Element ?: continue
            val tNodes = siEl.getElementsByTagName("t")
            val sb = StringBuilder()
            for (k in 0 until tNodes.length) {
                sb.append(tNodes.item(k).textContent.orEmpty())
            }
            list += sb.toString()
        }
        return list
    }

    private fun firstChildText(parent: Element, tag: String): String {
        val list = parent.getElementsByTagName(tag)
        return if (list.length > 0) list.item(0).textContent.orEmpty() else ""
    }

    fun columnLettersToIndex(cellRef: String): Int {
        var result = 0
        for (ch in cellRef) {
            if (ch in 'A'..'Z') {
                result = result * 26 + (ch - 'A' + 1)
            } else if (ch in 'a'..'z') {
                result = result * 26 + (ch - 'a' + 1)
            } else {
                break
            }
        }
        return (result - 1).coerceAtLeast(0)
    }
}
