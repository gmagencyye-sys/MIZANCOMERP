package com.example

import com.example.data.local.MizanDatabase
import com.example.data.repository.ImportStagingRepository
import com.example.data.repository.StagedRowStatus
import com.example.domain.export.LightweightXlsxWriter
import com.example.domain.export.XlsxCell
import com.example.domain.export.XlsxSheet
import com.example.domain.importexport.SpreadsheetParser
import com.example.domain.money.LedgerConstraintException
import com.example.domain.printing.EscPosRasterEncoder
import com.example.domain.printing.ThermalPaperWidth
import com.example.domain.security.PortableAttachmentEntry
import com.example.domain.security.PortableBackupManager
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Base64
import java.util.zip.ZipInputStream

class MegaSprint2PrintExportImportAttachmentsTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun locateSchemaFile(version: Int): File {
        val candidates = listOf(
            File("schemas/com.example.data.local.MizanDatabase/$version.json"),
            File("app/schemas/com.example.data.local.MizanDatabase/$version.json")
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("Room schema $version.json not found in ${candidates.map { it.absolutePath }}")
    }

    // -------------------------------------------------------------------------
    // 1. Room v7 Schema (7.json) & Additive MIGRATION_6_7 Verification
    // -------------------------------------------------------------------------

    @Test
    fun roomSchemaV7_preservesAll60V6TablesAndAddsPrinterProfilesAndDocumentAttachments() {
        assertEquals(6, MizanDatabase.MIGRATION_6_7.startVersion)
        assertEquals(7, MizanDatabase.MIGRATION_6_7.endVersion)

        val v6File = locateSchemaFile(6)
        val v7File = locateSchemaFile(7)
        assertTrue("7.json must be non-empty", v7File.length() > 10_000L)

        val v6Entities = json.parseToJsonElement(v6File.readText())
            .jsonObject["database"]!!.jsonObject["entities"]!!.jsonArray
        val v7Entities = json.parseToJsonElement(v7File.readText())
            .jsonObject["database"]!!.jsonObject["entities"]!!.jsonArray

        val v6Tables = v6Entities.map { it.jsonObject["tableName"]!!.jsonPrimitive.content }.toSet()
        val v7ByTable = v7Entities.associateBy { it.jsonObject["tableName"]!!.jsonPrimitive.content }

        assertEquals(60, v6Tables.size)
        assertEquals(62, v7ByTable.size)
        assertTrue("All 60 v6 tables must remain preserved", v7ByTable.keys.containsAll(v6Tables))
        assertTrue(v7ByTable.containsKey("printer_profiles"))
        assertTrue(v7ByTable.containsKey("document_attachments"))

        fun colsOf(table: String): Set<String> = v7ByTable[table]!!
            .jsonObject["fields"]!!.jsonArray
            .map { it.jsonObject["columnName"]!!.jsonPrimitive.content }
            .toSet()

        fun indicesOf(table: String): Set<String> = v7ByTable[table]!!
            .jsonObject["indices"]!!.jsonArray
            .map { it.jsonObject["name"]!!.jsonPrimitive.content }
            .toSet()

        val printerCols = colsOf("printer_profiles")
        assertTrue(
            printerCols.containsAll(
                setOf(
                    "id", "companyId", "name", "transportType", "paperWidthMm",
                    "bluetoothAddress", "tcpHost", "tcpPort", "usbVendorId", "usbProductId",
                    "useArabicRaster", "autoCut", "openCashDrawer", "copies", "isDefault"
                )
            )
        )
        assertTrue(indicesOf("printer_profiles").contains("idx_printer_profiles_company"))

        val attachCols = colsOf("document_attachments")
        assertTrue(
            attachCols.containsAll(
                setOf(
                    "id", "companyId", "entityType", "entityId", "fileName",
                    "mimeType", "sizeBytes", "relativePath", "sha256Hex", "caption", "createdAt"
                )
            )
        )
        assertTrue(
            indicesOf("document_attachments").containsAll(
                setOf("idx_doc_attachments_entity", "idx_doc_attachments_company")
            )
        )
    }

    // -------------------------------------------------------------------------
    // 2. ESC/POS Monochrome Raster Encoder (80mm / 58mm / 50mm + Chunking)
    // -------------------------------------------------------------------------

    @Test
    fun escPosRasterEncoder_supports50mm58mm80mmAndMultiBandChunking() {
        assertEquals(ThermalPaperWidth.MM_80, ThermalPaperWidth.fromMm(80))
        assertEquals(576, ThermalPaperWidth.MM_80.printableDots)
        assertEquals(72, ThermalPaperWidth.MM_80.bytesPerRow)

        assertEquals(ThermalPaperWidth.MM_58, ThermalPaperWidth.fromMm(58))
        assertEquals(384, ThermalPaperWidth.MM_58.printableDots)
        assertEquals(48, ThermalPaperWidth.MM_58.bytesPerRow)

        assertEquals(ThermalPaperWidth.MM_50, ThermalPaperWidth.fromMm(50))
        assertEquals(320, ThermalPaperWidth.MM_50.printableDots)
        assertEquals(40, ThermalPaperWidth.MM_50.bytesPerRow)

        // 50mm width (320px = 40 bytes/row) x 300 rows -> must split into 2 GS v 0 bands (256 + 44)
        val width = ThermalPaperWidth.MM_50.printableDots
        val height = 300
        val pixels = BooleanArray(width * height) { i -> (i % 8) == 0 } // MSB bit set in every byte -> 0x80
        val raster = EscPosRasterEncoder.encodeMonochromeRaster(pixels, width, height)

        val expectedBand1Size = 8 + 256 * 40
        val expectedBand2Size = 8 + 44 * 40
        assertEquals(expectedBand1Size + expectedBand2Size, raster.size)

        // Verify Band 1 header: GS v 0 0 xL=40 xH=0 yL=0 yH=1 (256)
        assertEquals(0x1D.toByte(), raster[0])
        assertEquals(0x76.toByte(), raster[1])
        assertEquals(0x30.toByte(), raster[2])
        assertEquals(0x00.toByte(), raster[3])
        assertEquals(40.toByte(), raster[4])
        assertEquals(0.toByte(), raster[5])
        assertEquals(0.toByte(), raster[6])
        assertEquals(1.toByte(), raster[7])
        assertEquals(0x80.toByte(), raster[8])

        // Verify Band 2 header: GS v 0 0 xL=40 xH=0 yL=44 yH=0
        assertEquals(0x1D.toByte(), raster[expectedBand1Size])
        assertEquals(0x76.toByte(), raster[expectedBand1Size + 1])
        assertEquals(44.toByte(), raster[expectedBand1Size + 6])
        assertEquals(0.toByte(), raster[expectedBand1Size + 7])

        // Verify full job wrapper: ESC @ + cash drawer + 2 copies + cut
        val job = EscPosRasterEncoder.buildEscPosJob(
            payload = byteArrayOf(0x41, 0x42),
            copies = 2,
            autoCut = true,
            openCashDrawer = true
        )
        // Starts with ESC @ (0x1B 0x40) then ESC p (0x1B 0x70 ...)
        assertEquals(0x1B.toByte(), job[0])
        assertEquals(0x40.toByte(), job[1])
        assertEquals(0x1B.toByte(), job[2])
        assertEquals(0x70.toByte(), job[3])
        // Ends with GS V 66 0 (0x1D 0x56 0x42 0x00)
        assertEquals(0x1D.toByte(), job[job.size - 4])
        assertEquals(0x56.toByte(), job[job.size - 3])
        assertEquals(0x42.toByte(), job[job.size - 2])
        assertEquals(0x00.toByte(), job[job.size - 1])
    }

    // -------------------------------------------------------------------------
    // 3. Lightweight OpenXML .xlsx Writer + SpreadsheetParser Round-Trip
    // -------------------------------------------------------------------------

    @Test
    fun lightweightXlsxWriter_writesValidRtlOpenXmlAndRoundTripsThroughSpreadsheetParser() {
        val sheets = listOf(
            XlsxSheet(
                name = "الأصناف",
                rightToLeft = true,
                rows = listOf(
                    listOf(
                        XlsxCell.Text("SKU", isHeader = true),
                        XlsxCell.Text("اسم الصنف", isHeader = true),
                        XlsxCell.Text("سعر البيع", isHeader = true),
                        XlsxCell.Text("الكمية", isHeader = true)
                    ),
                    listOf(
                        XlsxCell.Text("ITM-101"),
                        XlsxCell.Text("زيت محرك 5W30 & فلتر"),
                        XlsxCell.Money(amountMinor = 12_505L, minorUnitScale = 3), // 12.505 KWD exact
                        XlsxCell.Quantity(qtyScaled = 250L) // 2.50
                    ),
                    listOf(
                        XlsxCell.Text("ITM-102"),
                        XlsxCell.Text("بطارية 70 أمبير"),
                        XlsxCell.Money(amountMinor = 45000L, minorUnitScale = 0), // 45000 YER scale 0
                        XlsxCell.Quantity(qtyScaled = 1000L) // 10.00
                    )
                )
            ),
            XlsxSheet(
                name = "Summary",
                rightToLeft = false,
                rows = listOf(
                    listOf(XlsxCell.Text("Metric", isHeader = true), XlsxCell.Text("Value", isHeader = true)),
                    listOf(XlsxCell.Text("Total"), XlsxCell.Money(9999L, minorUnitScale = 2))
                )
            )
        )

        val xlsxBytes = LightweightXlsxWriter.writeWorkbookBytes(sheets)
        assertTrue("ZIP signature PK\\x03\\x04", xlsxBytes[0] == 0x50.toByte() && xlsxBytes[1] == 0x4B.toByte())

        // Verify OOXML ZIP entries and RTL flag
        val entries = mutableMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(xlsxBytes)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                entries[entry.name] = zis.readBytes().toString(Charsets.UTF_8)
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
        assertTrue(entries.containsKey("[Content_Types].xml"))
        assertTrue(entries.containsKey("_rels/.rels"))
        assertTrue(entries.containsKey("xl/workbook.xml"))
        assertTrue(entries.containsKey("xl/styles.xml"))
        assertTrue(entries.containsKey("xl/worksheets/sheet1.xml"))
        assertTrue(entries.containsKey("xl/worksheets/sheet2.xml"))
        assertTrue("Sheet 1 must be RTL", entries["xl/worksheets/sheet1.xml"]!!.contains("rightToLeft=\"1\""))
        assertFalse("Sheet 2 must be LTR", entries["xl/worksheets/sheet2.xml"]!!.contains("rightToLeft=\"1\""))

        // Round-trip parse back using SpreadsheetParser.parse (auto-detects .xlsx)
        val parsed = SpreadsheetParser.parse(xlsxBytes, "items.xlsx")
        assertEquals(listOf("SKU", "اسم الصنف", "سعر البيع", "الكمية"), parsed.headers)
        assertEquals(2, parsed.rows.size)
        assertEquals("ITM-101", parsed.rows[0][0])
        assertEquals("زيت محرك 5W30 & فلتر", parsed.rows[0][1])
        assertEquals("12.505", parsed.rows[0][2])
        assertEquals("2.50", parsed.rows[0][3])
        assertEquals("ITM-102", parsed.rows[1][0])
        assertEquals("45000", parsed.rows[1][2])
    }

    // -------------------------------------------------------------------------
    // 4. CSV Parsing (BOM, Quoted Commas) + Staging Validation Engine
    // -------------------------------------------------------------------------

    @Test
    fun csvAndImportStaging_classifiesValidDuplicateAndInvalidRowsWithExactIntegerMoney() {
        val csv = "\uFEFFالرمز,اسم الصنف,سعر البيع,التكلفة,الكمية\n" +
            "SKU-001,\"شاي عدني, عبوة فاخرة\",15.50,10.00,20\n" +
            "SKU-EXIST,صنف موجود مسبقاً,25.00,15.00,5\n" +
            "SKU-001,تكرار داخل نفس الملف,12.00,8.00,1\n" +
            "SKU-BAD,سعر غير صالح,abc,5.00,-2\n"

        val table = SpreadsheetParser.parse(csv.toByteArray(Charsets.UTF_8), "catalog.csv")
        assertEquals(5, table.headers.size)
        assertEquals(4, table.rows.size)
        assertEquals("شاي عدني, عبوة فاخرة", table.rows[0][1])

        val staged = ImportStagingRepository.stageInventoryRows(
            table = table,
            existingSkusToId = mapOf("SKU-EXIST" to "existing-item-id-1"),
            minorUnitScale = 2
        )
        assertEquals(4, staged.size)

        // Row 1: VALID_NEW with exact minor units (15.50 -> 1550, 10.00 -> 1000, qty 20 -> 2000)
        assertEquals(StagedRowStatus.VALID_NEW, staged[0].status)
        assertEquals(1550L, staged[0].salePriceMinor)
        assertEquals(1000L, staged[0].costMinor)
        assertEquals(2000L, staged[0].openingQtyScaled)

        // Row 2: DUPLICATE_EXISTING
        assertEquals(StagedRowStatus.DUPLICATE_EXISTING, staged[1].status)
        assertEquals("existing-item-id-1", staged[1].existingId)

        // Row 3: INVALID (duplicate SKU inside same file)
        assertEquals(StagedRowStatus.INVALID, staged[2].status)
        assertTrue(staged[2].errorReason.orEmpty().contains("مكرر"))

        // Row 4: INVALID (malformed price + negative qty)
        assertEquals(StagedRowStatus.INVALID, staged[3].status)
        assertTrue(staged[3].errorReason.orEmpty().contains("سعر البيع"))

        // Party staging test
        val partyCsv = "code;name_ar;type;phone;credit_limit\n" +
            "CUS-901;مؤسسة الأمل التجارية;customer;777123456;500.25\n" +
            "SUP-902;شركة التوريد المتحدة;supplier;733999000;0\n"
        val partyTable = SpreadsheetParser.parseCsv(partyCsv.toByteArray(Charsets.UTF_8))
        val stagedParties = ImportStagingRepository.stagePartyRows(
            table = partyTable,
            existingCodesToId = emptyMap(),
            defaultCurrencyCode = "SAR",
            minorUnitScale = 2
        )
        assertEquals(2, stagedParties.size)
        assertEquals(StagedRowStatus.VALID_NEW, stagedParties[0].status)
        assertEquals("customer", stagedParties[0].partyType)
        assertEquals(50025L, stagedParties[0].creditLimitMinor)
        assertEquals("supplier", stagedParties[1].partyType)
    }

    // -------------------------------------------------------------------------
    // 5. .mizanbak Encrypted Vault Round-Trip with Embedded Local Attachments
    // -------------------------------------------------------------------------

    @Test
    fun portableBackupVault_preservesEmbeddedAttachmentsAndRejectsTamperingOrTraversal() {
        val fakeSqlite = ("SQLite format 3\u0000" + "MIZAN_V7_DB_PAYLOAD_TEST").toByteArray(Charsets.UTF_8)
        val receiptPdfBytes = "%PDF-1.4\nMIZAN_LOCAL_ATTACHMENT_IMAGE_OR_PDF".toByteArray(Charsets.UTF_8)
        val attachmentSha = PortableBackupManager.sha256HexBytes(receiptPdfBytes)
        val validAttachment = PortableAttachmentEntry(
            relativePath = "co-1/invoice_001.pdf",
            sha256Hex = attachmentSha,
            bytesBase64 = Base64.getEncoder().encodeToString(receiptPdfBytes)
        )

        val (encrypted, dbSha) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqlite,
            passphrase = "mizan-strong-pass",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة ميزان",
            deviceAccountId = "dev-test-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 10,
            isGloballyBalanced = true,
            attachments = listOf(validAttachment)
        )

        val (restoredBundle, restoredDb) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = encrypted,
            passphrase = "mizan-strong-pass"
        )
        assertEquals(8, restoredBundle.schemaVersion)
        assertEquals(dbSha, restoredBundle.dbSha256Hex)
        assertArrayEquals(fakeSqlite, restoredDb)
        assertEquals(1, restoredBundle.attachments.size)
        assertEquals("co-1/invoice_001.pdf", restoredBundle.attachments[0].relativePath)
        assertArrayEquals(receiptPdfBytes, Base64.getDecoder().decode(restoredBundle.attachments[0].bytesBase64))

        // Tampered attachment SHA-256 must fail with 409_CHECKSUM_MISMATCH
        val tamperedAtt = validAttachment.copy(sha256Hex = "0".repeat(64))
        val (tamperedBytes, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqlite,
            passphrase = "mizan-strong-pass",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة ميزان",
            deviceAccountId = "dev-test-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 10,
            isGloballyBalanced = true,
            attachments = listOf(tamperedAtt)
        )
        try {
            PortableBackupManager.decryptAndVerifyBundleV3Bytes(tamperedBytes, "mizan-strong-pass")
            fail("Expected checksum mismatch exception for tampered attachment")
        } catch (ex: LedgerConstraintException) {
            assertEquals("409_CHECKSUM_MISMATCH", ex.code)
        }

        // Path traversal relativePath must fail with 400_CORRUPT_BACKUP
        val traversalAtt = validAttachment.copy(relativePath = "../databases/evil.db")
        val (traversalBytes, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqlite,
            passphrase = "mizan-strong-pass",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة ميزان",
            deviceAccountId = "dev-test-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 10,
            isGloballyBalanced = true,
            attachments = listOf(traversalAtt)
        )
        try {
            PortableBackupManager.decryptAndVerifyBundleV3Bytes(traversalBytes, "mizan-strong-pass")
            fail("Expected path traversal rejection")
        } catch (ex: LedgerConstraintException) {
            assertEquals("400_CORRUPT_BACKUP", ex.code)
        }
    }
}
