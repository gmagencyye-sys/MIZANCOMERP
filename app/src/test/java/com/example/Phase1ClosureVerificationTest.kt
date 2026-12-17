package com.example

import com.example.data.cloud.CloudInviteCode
import com.example.data.cloud.CloudWorkspace
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.repository.AttachmentAction
import com.example.data.repository.DocumentAttachmentRepository
import com.example.data.repository.DocumentSequenceRepository
import com.example.domain.export.DocumentExporter
import com.example.domain.export.LightweightXlsxWriter
import com.example.domain.export.SpreadsheetSanitizer
import com.example.domain.export.XlsxCell
import com.example.domain.export.XlsxSheet
import com.example.domain.export.ZatcaQrGenerator
import com.example.domain.model.AccountType
import com.example.domain.model.TrialBalanceRow
import com.example.domain.monetization.MonetizationConfig
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.printing.ArabicBitmapRasterizer
import com.example.domain.reports.ReportCalculator
import com.example.domain.security.BackupEnvelope
import com.example.domain.security.EncryptedBackupVault
import com.example.domain.security.PortableBackupManager
import com.example.ui.viewmodel.CompanyWizardState
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.util.Base64
import java.util.zip.ZipInputStream

class Phase1ClosureVerificationTest {

    private val json = Json { ignoreUnknownKeys = true }
    private val fakeSqliteBytes = ("SQLite format 3\u0000" + "MIZAN_VALID_HEADER_PAYLOAD_0123456789").toByteArray(Charsets.US_ASCII)

    // --- 1. Atomic Backup/Restore Rollback & Commit ---

    @Test
    fun atomicRestoreRollbackPreservesOriginalDatabaseAndSidecarsOnVerificationFailure() {
        val tempDir = Files.createTempDirectory("mizan_restore_rollback_test").toFile()
        try {
            val dbFile = File(tempDir, "mizan_erp.db")
            val walFile = File("${dbFile.path}-wal")
            val shmFile = File("${dbFile.path}-shm")
            val rollbackFile = File(tempDir, "mizan_erp.db.rollback")

            val originalDb = "ORIGINAL_DB_BYTES_V8".toByteArray()
            val originalWal = "ORIGINAL_WAL_FRAMES".toByteArray()
            val originalShm = "ORIGINAL_SHM_INDEX".toByteArray()
            val badCandidate = "CORRUPT_UNBALANCED_CANDIDATE".toByteArray()

            dbFile.writeBytes(originalDb)
            walFile.writeBytes(originalWal)
            shmFile.writeBytes(originalShm)

            var rollbackExistedDuringVerify = false
            var beforeRollbackCalled = false
            try {
                PortableBackupManager.executeAtomicFileSwapAndVerify(
                    dbFile = dbFile,
                    newDbBytes = badCandidate,
                    openAndVerify = {
                        // Rollback snapshot MUST still exist while post-open verification runs
                        rollbackExistedDuringVerify = rollbackFile.exists()
                        assertArrayEquals(badCandidate, dbFile.readBytes())
                        throw LedgerConstraintException("409_UNBALANCED_LEDGER", "Simulated post-open failure")
                    },
                    beforeRollback = { beforeRollbackCalled = true }
                )
                fail("Expected LedgerConstraintException on verification failure")
            } catch (ex: LedgerConstraintException) {
                assertEquals("409_UNBALANCED_LEDGER", ex.code)
            }

            assertTrue("Rollback snapshot must be retained until verification succeeds", rollbackExistedDuringVerify)
            assertTrue("beforeRollback hook must run prior to restoring original files", beforeRollbackCalled)
            assertArrayEquals(originalDb, dbFile.readBytes())
            assertArrayEquals(originalWal, walFile.readBytes())
            assertArrayEquals(originalShm, shmFile.readBytes())
            assertFalse(rollbackFile.exists())
            assertFalse(File(tempDir, "mizan_erp.db.staging").exists())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun atomicRestoreCommitReplacesDatabaseAndCleansRollbackAndStaleWal() {
        val tempDir = Files.createTempDirectory("mizan_restore_commit_test").toFile()
        try {
            val dbFile = File(tempDir, "mizan_erp.db")
            val walFile = File("${dbFile.path}-wal")
            val shmFile = File("${dbFile.path}-shm")
            dbFile.writeBytes("OLD_DB".toByteArray())
            walFile.writeBytes("STALE_WAL".toByteArray())
            shmFile.writeBytes("STALE_SHM".toByteArray())

            val validNewDb = "VERIFIED_NEW_DB_BYTES".toByteArray()
            val verifiedToken = PortableBackupManager.executeAtomicFileSwapAndVerify(
                dbFile = dbFile,
                newDbBytes = validNewDb,
                openAndVerify = {
                    assertArrayEquals(validNewDb, dbFile.readBytes())
                    "OK"
                }
            )

            assertEquals("OK", verifiedToken)
            assertArrayEquals(validNewDb, dbFile.readBytes())
            assertFalse(walFile.exists())
            assertFalse(shmFile.exists())
            assertFalse(File(tempDir, "mizan_erp.db.rollback").exists())
            assertFalse(File(tempDir, "mizan_erp.db.staging").exists())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    // --- 2. PBKDF2 = 210,000 + Legacy 100,000 Compatibility ---

    @Test
    fun pbkdf2Uses210kForNewBackupsAndSupportsLegacy100kDecryption() {
        assertEquals(210_000, EncryptedBackupVault.CURRENT_PBKDF2_ITERATIONS)

        val (newEncrypted, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqliteBytes,
            passphrase = "StrongPass#2026",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة اختبار",
            deviceAccountId = "dev-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 5,
            isGloballyBalanced = true
        )
        val newEnv = json.decodeFromString<BackupEnvelope>(newEncrypted.toString(Charsets.UTF_8))
        assertEquals(210_000, newEnv.iterations)

        val (decryptedNew, newDbBytes) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = newEncrypted,
            passphrase = "StrongPass#2026"
        )
        assertEquals(8, decryptedNew.schemaVersion)
        assertArrayEquals(fakeSqliteBytes, newDbBytes)

        // Legacy 100,000-iteration backup must remain 100% decryptable
        val (legacyEncrypted, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqliteBytes,
            passphrase = "LegacyPass#2025",
            exportedTarget = "device",
            activeCompanyId = "co-1",
            activeCompanyNameAr = "شركة قديمة",
            deviceAccountId = "dev-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 2,
            isGloballyBalanced = true,
            pbkdf2Iterations = 100_000
        )
        val legacyEnv = json.decodeFromString<BackupEnvelope>(legacyEncrypted.toString(Charsets.UTF_8))
        assertEquals(100_000, legacyEnv.iterations)
        val (_, legacyDbBytes) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(
            encryptedBytes = legacyEncrypted,
            passphrase = "LegacyPass#2025"
        )
        assertArrayEquals(fakeSqliteBytes, legacyDbBytes)

        // Unsafe KDF iteration counts must be rejected fail-closed
        try {
            EncryptedBackupVault.decryptBytes(legacyEnv.copy(iterations = 500), "LegacyPass#2025")
            fail("Expected rejection for weak PBKDF2 iteration count")
        } catch (ex: LedgerConstraintException) {
            assertEquals("400_INVALID_KDF", ex.code)
        }
    }

    // --- 3. Strict formatVersion vs schemaVersion Validation ---

    @Test
    fun backupDecryptorEnforcesFormatVersionAndSchemaVersionSeparately() {
        fun makeBundle(formatVer: Int, schemaVer: Int): ByteArray =
            PortableBackupManager.buildEncryptedBundleV3Bytes(
                dbBytes = fakeSqliteBytes,
                passphrase = "Pass1234",
                exportedTarget = "device",
                activeCompanyId = "co-1",
                activeCompanyNameAr = "اختبار",
                deviceAccountId = "dev-1",
                localAccount = null,
                licenseState = null,
                companyCount = 1,
                totalJournalEntries = 1,
                isGloballyBalanced = true,
                formatVersion = formatVer,
                schemaVersion = schemaVer,
                pbkdf2Iterations = 10_000
            ).first

        // Supported combinations (format 3..4, schema 3..9)
        val (b38, _) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(makeBundle(3, 8), "Pass1234")
        assertEquals(3, b38.formatVersion)
        assertEquals(8, b38.schemaVersion)

        val (b49, _) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(makeBundle(4, 9), "Pass1234")
        assertEquals(4, b49.formatVersion)
        assertEquals(9, b49.schemaVersion)

        // Unsupported formatVersion (2 and 5)
        for (badFmt in listOf(2, 5)) {
            try {
                PortableBackupManager.decryptAndVerifyBundleV3Bytes(makeBundle(badFmt, 8), "Pass1234")
                fail("Expected formatVersion=$badFmt to be rejected")
            } catch (ex: LedgerConstraintException) {
                assertEquals("400_UNSUPPORTED_FORMAT", ex.code)
            }
        }

        // Unsupported schemaVersion (2 and 10)
        for (badSchema in listOf(2, 10)) {
            try {
                PortableBackupManager.decryptAndVerifyBundleV3Bytes(makeBundle(3, badSchema), "Pass1234")
                fail("Expected schemaVersion=$badSchema to be rejected")
            } catch (ex: LedgerConstraintException) {
                assertEquals("400_UNSUPPORTED_SCHEMA", ex.code)
            }
        }
    }

    // --- 4. Document Counters MAX Extraction & Offline Multi-Device Prefix ---

    @Test
    fun documentCountersExtractMaxSequenceWithGapsAndIsolateOfflineDevices() {
        val existingNumbers = listOf(
            "INV-2026-0001",
            "B01-D7F2A-INV-2026-0042",
            "RV-2026-0999" // different docType must be ignored for INV
        )
        val maxInv = DocumentSequenceRepository.extractMaxSequenceNumber(existingNumbers, requiredDocTypeToken = "INV")
        assertEquals(42L, maxInv)

        // Two offline devices with default company prefix "B01-D01" fall back to their persisted installation IDs
        val tagPhoneA = DocumentSequenceRepository.resolveDeviceTag("B01-D01", "D7F2A")
        val tagPhoneB = DocumentSequenceRepository.resolveDeviceTag("B01-D01", "D9C4B")
        assertEquals("D7F2A", tagPhoneA)
        assertEquals("D9C4B", tagPhoneB)

        val numPhoneA = DocumentSequenceRepository.formatDocumentNumber("B01", tagPhoneA, "INV", "2026", maxInv + 1L)
        val numPhoneB = DocumentSequenceRepository.formatDocumentNumber("B01", tagPhoneB, "INV", "2026", 1L)
        assertEquals("B01-D7F2A-INV-2026-0043", numPhoneA)
        assertEquals("B01-D9C4B-INV-2026-0001", numPhoneB)
        assertNotEquals(numPhoneA, numPhoneB)
    }

    // --- 5. CSV / XLSX / Import Formula Injection Sanitization ---

    @Test
    fun spreadsheetSanitizerNeutralizesFormulaPayloadsAcrossCsvXlsxAndImport() {
        val payloads = listOf(
            "=CMD|' /C calc'!A0",
            "+SUM(A1:A2)",
            "-1+1",
            "@SUM(1,2)",
            "\t=1+1",
            "   =HYPERLINK(\"https://evil.example\")"
        )
        for (payload in payloads) {
            assertTrue("Expected payload to be detected: $payload", SpreadsheetSanitizer.isFormulaInjectionCandidate(payload))
            val safe = SpreadsheetSanitizer.sanitizeForSpreadsheet(payload)
            assertTrue("Expected sanitized output to start with single quote for $payload, got $safe", safe.startsWith("'"))
        }

        // Trial Balance CSV export neutralizes malicious account names
        val tbRows = listOf(
            TrialBalanceRow(
                accountId = "acc-1",
                accountCode = "1010",
                accountNameAr = "=CMD|' /C calc'!A0",
                accountNameEn = "+2+5",
                accountType = AccountType.ASSET,
                currencyCode = "USD",
                minorUnitScale = 2,
                displayScale = 2,
                totalDebitMinor = 10000L,
                totalCreditMinor = 0L,
                netBalanceMinor = 10000L,
                netBaseBalanceMinor = 10000L,
                postingCount = 1
            )
        )
        val csv = DocumentExporter.buildTrialBalanceCsvContent(tbRows)
        assertTrue(csv.contains("\"'=CMD|' /C calc'!A0\""))
        assertTrue(csv.contains("\"'+2+5\""))

        // XLSX OpenXML writer neutralizes formula text cells
        val xlsxBytes = LightweightXlsxWriter.writeWorkbookBytes(
            listOf(
                XlsxSheet(
                    name = "Export",
                    rows = listOf(listOf(XlsxCell.Text("=HYPERLINK(\"http://bad\")"), XlsxCell.Text("Normal")))
                )
            )
        )
        var sheetXml = ""
        ZipInputStream(ByteArrayInputStream(xlsxBytes)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                if (entry.name == "xl/worksheets/sheet1.xml") {
                    sheetXml = zis.readBytes().toString(Charsets.UTF_8)
                    break
                }
                entry = zis.nextEntry
            }
        }
        assertTrue("Expected XLSX sheet XML to contain XML-escaped apostrophe-prefixed formula", sheetXml.contains("&apos;=HYPERLINK("))

        // Import staging preserves legitimate international phone numbers while neutralizing formulas
        assertEquals("+967 777 123 456", SpreadsheetSanitizer.sanitizeImportedText("+967 777 123 456", allowInternationalPhone = true))
        assertEquals("'+SUM(1,2)", SpreadsheetSanitizer.sanitizeImportedText("+SUM(1,2)", allowInternationalPhone = true))
        assertEquals("'=1+1", SpreadsheetSanitizer.sanitizeImportedText("=1+1"))
    }

    // --- 6. ZATCA Phase-1 Country Gating & Real UTC Timestamp ---

    @Test
    fun zatcaPhase1RestrictedStrictlyToSaudiArabiaWithRealUtcTimestamp() {
        val realCreatedAt = "2026-04-15T09:30:45.123Z"
        val saTlv = ZatcaQrGenerator.encodeTlvBase64ForCountry(
            countryCode = "SA",
            sellerName = "مؤسسة الرياض التجارية",
            vatNumber = "300012345600003",
            createdAtIso = realCreatedAt,
            invoiceTotalMinor = 11500L,
            vatTotalMinor = 1500L,
            minorUnitScale = 2
        )
        assertNotNull(saTlv)
        val decodedString = String(Base64.getDecoder().decode(saTlv!!), Charsets.UTF_8)
        assertTrue("Expected real UTC timestamp in TLV", decodedString.contains("2026-04-15T09:30:45Z"))
        assertFalse("Must never fabricate static T12:00:00Z noon timestamp", decodedString.contains("T12:00:00Z"))

        // Non-SA countries must strictly return null
        for (nonSa in listOf("YE", "AE", "EG", "US", "", null)) {
            assertNull(
                "Expected ZATCA QR to be null for country=$nonSa",
                ZatcaQrGenerator.encodeTlvBase64ForCountry(
                    countryCode = nonSa,
                    sellerName = "Test",
                    vatNumber = "12345",
                    createdAtIso = realCreatedAt,
                    invoiceTotalMinor = 10000L,
                    vatTotalMinor = 0L
                )
            )
        }

        // Fallback timestamp uses real clock (not noon)
        val fixedNow = Instant.parse("2026-06-01T17:42:19.999Z")
        assertEquals("2026-06-01T17:42:19Z", ZatcaQrGenerator.resolveUtcTimestampIso("", nowProvider = { fixedNow }))
    }

    // --- 7. Thermal Reprint Watermark & ZATCA Country Scope ---

    @Test
    fun thermalTicketStampsReprintCopyOnlyWhenReprintIsTrueAndGatesZatcaByCountry() {
        val companyNonSa = CompanyEntity(
            id = "co-1", legalNameAr = "متجر عالمي", legalNameEn = "Global Shop",
            taxNumber = "100200300", baseCurrencyCode = "USD", country = "AE"
        )
        val companySa = companyNonSa.copy(country = "SA", baseCurrencyCode = "SAR")
        val profile = PrinterProfileEntity(
            id = "prn-1", companyId = "co-1", name = "POS-80",
            transportType = "tcp_lan", paperWidthMm = 80, createdAt = "2026-01-01T00:00:00Z", updatedAt = "2026-01-01T00:00:00Z"
        )
        val invoice = InvoiceEntity(
            id = "inv-1", companyId = "co-1", invoiceType = "sales", invoiceNumber = "INV-2026-0001",
            partyId = "p-1", fiscalPeriodId = "fp-1", issueDate = "2026-04-15", dueDate = "2026-04-15",
            currencyCode = "SAR", exchangeRate = "1.000000", paymentMethod = "cash",
            subtotalMinor = 10000L, discountMinor = 0L, taxMinor = 1500L, totalMinor = 11500L,
            paidMinor = 11500L, status = "paid", journalEntryId = "je-1",
            idempotencyKey = "k-1", notes = "", createdAt = "2026-04-15T14:22:10Z"
        )
        val line = InvoiceLineEntity(
            id = "il-1", companyId = "co-1", invoiceId = "inv-1", lineNo = 1, itemId = null,
            warehouseId = null, description = "قهوة مختصة", qtyScaled = 100L, unitPriceMinor = 10000L,
            discountMinor = 0L, taxRateBps = 1500, taxMinor = 1500L, lineTotalMinor = 11500L
        )

        val (freshRows, nonSaQr) = ArabicBitmapRasterizer.buildInvoiceOrReceiptRows(
            company = companyNonSa, invoice = invoice, lines = listOf(line), profile = profile,
            scale = 2, displayScale = 2, cashierOrPartyName = "عميل نقدي", isArabic = true, isReprint = false
        )
        assertNull(nonSaQr)
        assertFalse(freshRows.any { it.leftText.contains("COPY") })

        val (reprintRows, saQr) = ArabicBitmapRasterizer.buildInvoiceOrReceiptRows(
            company = companySa, invoice = invoice, lines = listOf(line), profile = profile,
            scale = 2, displayScale = 2, cashierOrPartyName = "عميل نقدي", isArabic = true, isReprint = true
        )
        assertNotNull(saQr)
        assertTrue(reprintRows.any { it.leftText == "*** نسخة — COPY ***" })

        val voucher = VoucherEntity(
            id = "v-1", companyId = "co-1", voucherType = "receipt", voucherNumber = "RV-2026-0001",
            voucherDate = "2026-04-15", fiscalPeriodId = "fp-1", treasuryAccountId = "trs-1",
            targetTreasuryAccountId = null, counterpartyAccountId = "acc-1", partyId = null,
            currencyCode = "USD", exchangeRate = "1.000000", amountMinor = 5000L,
            description = "قبض نقدي", journalEntryId = "je-2", idempotencyKey = "k-2",
            createdAt = "2026-04-15T14:25:00Z"
        )
        val voucherFresh = ArabicBitmapRasterizer.buildVoucherRows(
            company = companyNonSa, voucher = voucher, lines = emptyList(), profile = profile,
            scale = 2, displayScale = 2, treasuryName = "الصندوق", partyName = null, isArabic = true, isReprint = false
        )
        val voucherReprint = ArabicBitmapRasterizer.buildVoucherRows(
            company = companyNonSa, voucher = voucher, lines = emptyList(), profile = profile,
            scale = 2, displayScale = 2, treasuryName = "الصندوق", partyName = null, isArabic = true, isReprint = true
        )
        assertFalse(voucherFresh.any { it.leftText.contains("COPY") })
        assertTrue(voucherReprint.any { it.leftText == "*** نسخة — COPY ***" })
    }

    // --- 8. Attachment RBAC & Cross-Company Isolation ---

    @Test
    fun attachmentAccessEnforcesDenyByDefaultRbacAndCompanyIsolation() {
        fun user(id: String, companyId: String, role: String, active: Boolean = true) = LocalUserEntity(
            id = id, companyId = companyId, username = id, displayNameAr = id, displayNameEn = id,
            role = role, pinSaltHex = "00", pinHashHex = "00", isActive = active, createdAt = "2026-01-01T00:00:00Z"
        )

        val ownerA = user("u-owner", "co-A", "owner")
        val operatorA = user("u-op", "co-A", "operator")
        val viewerA = user("u-view", "co-A", "viewer")
        val inactiveOwnerA = user("u-off", "co-A", "owner", active = false)
        val ownerB = user("u-owner-b", "co-B", "owner")

        // Owner allowed READ/WRITE/DELETE inside own company
        DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", ownerA, AttachmentAction.READ)
        DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", ownerA, AttachmentAction.WRITE)
        DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", ownerA, AttachmentAction.DELETE)

        // Operator allowed READ & WRITE, denied DELETE
        DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", operatorA, AttachmentAction.WRITE)
        try {
            DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", operatorA, AttachmentAction.DELETE)
            fail("Operator must be denied attachment deletion")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_RBAC", ex.code)
        }

        // Viewer allowed READ, denied WRITE & DELETE
        DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", viewerA, AttachmentAction.READ)
        for (action in listOf(AttachmentAction.WRITE, AttachmentAction.DELETE)) {
            try {
                DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", viewerA, action)
                fail("Viewer must be denied $action")
            } catch (ex: LedgerConstraintException) {
                assertEquals("403_RBAC", ex.code)
            }
        }

        // Inactive or null user denied even READ
        for (badActor in listOf(null, inactiveOwnerA)) {
            try {
                DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", badActor, AttachmentAction.READ)
                fail("Null/inactive actor must be denied")
            } catch (ex: LedgerConstraintException) {
                assertEquals("403_RBAC", ex.code)
            }
        }

        // Cross-company attachment or cross-company actor or path traversal denied with 403_FORBIDDEN
        try {
            DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-B", "co-B/att-2.pdf", ownerA, AttachmentAction.READ)
            fail("Cross-company attachment must be denied")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_FORBIDDEN", ex.code)
        }
        try {
            DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "co-A/att-1.pdf", ownerB, AttachmentAction.READ)
            fail("Cross-company actor must be denied")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_FORBIDDEN", ex.code)
        }
        try {
            DocumentAttachmentRepository.authorizeAttachmentAccess("co-A", "co-A", "../co-B/secret.pdf", ownerA, AttachmentAction.READ)
            fail("Path traversal must be denied")
        } catch (ex: LedgerConstraintException) {
            assertEquals("403_FORBIDDEN", ex.code)
        }
    }

    // --- 9. Global Neutrality & AdMob Release Hygiene ---

    @Test
    fun coreModelsAndOnboardingAreGloballyNeutralWithoutHardcodedYeYerOrTestAds() {
        val defaultCompany = CompanyEntity("co-1", "شركة", "Co", "", "USD")
        assertEquals("", defaultCompany.country)

        val defaultWs = CloudWorkspace()
        assertEquals("", defaultWs.baseCurrencyCode)
        assertEquals("", defaultWs.country)
        assertEquals(2, defaultWs.baseCurrencyMinorUnitScale)

        val defaultInvite = CloudInviteCode()
        assertEquals("", defaultInvite.baseCurrencyCode)
        assertEquals("", defaultInvite.country)
        assertEquals(2, defaultInvite.baseCurrencyMinorUnitScale)

        val wizard = CompanyWizardState()
        assertEquals("", wizard.countryCode)
        assertEquals("", wizard.baseCurrencyCode)

        val income = ReportCalculator.computeIncomeStatement(null, emptyList())
        assertEquals("", income.baseCurrencyCode)

        assertFalse(MonetizationConfig.ADMOB_ENABLED)
        assertEquals("", MonetizationConfig.ADMOB_TEST_APP_ID)
        assertEquals("", MonetizationConfig.ADMOB_REWARDED_UNIT_ID)
    }

    // --- 10. Canonical requestHash Coverage Across Audited Repositories ---

    @Test
    fun operationRequestHashGuardIsDeterministicAndDetectsTamperingAcrossAllModules() {
        val stockHashA = OperationRequestHashGuard.hashStockCount(
            companyId = "co-1", sessionId = "sc-1", warehouseId = "wh-1", countDate = "2026-05-01",
            lineTokens = listOf("item-B:100:90:-10:-500", "item-A:200:200:0:0")
        )
        val stockHashReordered = OperationRequestHashGuard.hashStockCount(
            companyId = "co-1", sessionId = "sc-1", warehouseId = "wh-1", countDate = "2026-05-01",
            lineTokens = listOf("item-A:200:200:0:0", "item-B:100:90:-10:-500")
        )
        val stockHashTampered = OperationRequestHashGuard.hashStockCount(
            companyId = "co-1", sessionId = "sc-1", warehouseId = "wh-1", countDate = "2026-05-01",
            lineTokens = listOf("item-A:200:200:0:0", "item-B:100:89:-11:-550")
        )
        assertEquals(64, stockHashA.length)
        assertEquals(stockHashA, stockHashReordered)
        assertNotEquals(stockHashA, stockHashTampered)

        val rentalHash = OperationRequestHashGuard.hashRentalMaintenance(
            "co-1", "rast-1", "maintenance", "تغيير زيت", 15000L, "USD", "2026-05-01", "acc-1010"
        )
        val payrollHash = OperationRequestHashGuard.hashPayrollRun(
            "co-1", "2026-05", "USD", listOf("emp-1:50000:5000:0:55000")
        )
        val expenseHash = OperationRequestHashGuard.hashExpenseClaim(
            "co-1", "emp-1", "2026-05-01", "travel", "USD", 12000L, "تذكرة سفر"
        )
        val recurringHash = OperationRequestHashGuard.hashRecurringExecution(
            "co-1", "rec-1", "2026-05-01", "p-1", "USD", 25000L
        )
        val installmentHash = OperationRequestHashGuard.hashInstallmentCollection(
            "co-1", "plan-1", "it-1", 1, "2026-05-01", "USD", 10000L, "trs-1"
        )
        val fxHash = OperationRequestHashGuard.hashFxRevaluation(
            "co-1", "fp-1", "2026-05-31", "EUR", "1.085000", "acc-fx"
        )
        val closeHash = OperationRequestHashGuard.hashAnnualClose("co-1", "fp-1", "acc-3100", "2026-12-31")

        listOf(rentalHash, payrollHash, expenseHash, recurringHash, installmentHash, fxHash, closeHash).forEach {
            assertEquals(64, it.length)
        }

        // Identical replay passes; mutated payload throws IDEMPOTENCY_CONFLICT
        OperationRequestHashGuard.verifyNoConflict("stock_count", "apr-1", stockHashA, stockHashReordered)
        try {
            OperationRequestHashGuard.verifyNoConflict("stock_count", "apr-1", stockHashA, stockHashTampered)
            fail("Expected IDEMPOTENCY_CONFLICT on mutated hash")
        } catch (ex: LedgerConstraintException) {
            assertEquals("IDEMPOTENCY_CONFLICT", ex.code)
        }
    }
}
