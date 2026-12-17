package com.example

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.cloud.AndroidExecutionMode
import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.RestHttpRequest
import com.example.data.cloud.RestHttpResponse
import com.example.data.cloud.RestJournalPostingLine
import com.example.data.cloud.RestPostDebitNotePayload
import com.example.data.cloud.RestPostJournalPayload
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.repository.MediaIdentityRepository
import com.example.data.repository.ThermalPrinterRepository
import com.example.domain.export.DocumentExporter
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.printing.ArabicBitmapRasterizer
import com.example.domain.security.PortableBackupManager
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
class Phase2EAndroidRestAndTailsTest {

    private lateinit var context: Context
    private lateinit var db: MizanDatabase

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, MizanDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun createValidPngBytes(width: Int = 32, height: Int = 16): ByteArray {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(Color.BLACK)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return out.toByteArray()
    }

    @Test
    fun restClient_enforcesModeSeparation_td06Block_bearerAuth_andPureFinancialDebitNote() = runBlocking {
        val captured = mutableListOf<RestHttpRequest>()
        val client = MizanBackendRestClient(
            baseUrlProvider = { "https://api.mizan.internal" },
            bearerTokenProvider = { "valid-firebase-id-token-0001" },
            transport = { req ->
                captured += req
                when {
                    req.url.endsWith("/debit-notes") -> RestHttpResponse(
                        statusCode = 201,
                        body = """{"ok":true,"resource_id":"dn-101","operation_state":"CLOUD_POSTED","data":{"id":"dn-101","document_number":"DN-HQ-000001","replayed":false}}"""
                    )
                    req.url.contains("/reconciliation/subledger-to-gl") -> RestHttpResponse(
                        statusCode = 200,
                        body = """{"ok":true,"data":{"accounting_entity_id":"ae-1","overall_status":"UNRECONCILED_FAIL_CLOSED","rows":[{"subledger_code":"AP","control_account_mapped":false,"subledger_minor":"0","gl_minor":"0","variance_minor":"0","reconciled":false,"fail_closed_reason":"Unmapped"}]}}"""
                    )
                    else -> RestHttpResponse(
                        statusCode = 201,
                        body = """{"ok":true,"resource_id":"je-101","operation_state":"CLOUD_POSTED","data":{"id":"je-101","document_number":"JE-HQ-000001","replayed":false}}"""
                    )
                }
            }
        )

        val jePayload = RestPostJournalPayload(
            fiscal_period_id = "per-1",
            entry_date = "2026-02-20",
            description = "Cloud JE",
            lines = listOf(
                RestJournalPostingLine("acc-1", "USD", "5000", "1.000000"),
                RestJournalPostingLine("acc-2", "USD", "-5000", "1.000000")
            )
        )

        // 1. STANDALONE_LOCAL must be blocked fail-closed with zero transport calls
        var standaloneBlocked = false
        try {
            client.postJournalEntry("ae-1", AndroidExecutionMode.STANDALONE_LOCAL, "idem-key-0001", jePayload)
        } catch (ex: MizanBackendClientException) {
            standaloneBlocked = ex.code == MizanBackendRestClient.ERR_STANDALONE_ISOLATED && ex.httpStatus == 409
        }
        assertTrue("STANDALONE_LOCAL must never transmit to cloud", standaloneBlocked)

        // 2. CLOUD_LINKED_LOCAL_DRAFT must be blocked fail-closed (TD-06 OPEN / UNDECIDED)
        var draftBlocked = false
        try {
            client.postJournalEntry("ae-1", AndroidExecutionMode.CLOUD_LINKED_LOCAL_DRAFT, "idem-key-0002", jePayload)
        } catch (ex: MizanBackendClientException) {
            draftBlocked = ex.code == MizanBackendRestClient.ERR_TD06_DRAFT_BLOCKED && ex.httpStatus == 409
        }
        assertTrue("CLOUD_LINKED_LOCAL_DRAFT must never auto-post under TD-06", draftBlocked)
        assertEquals(0, captured.size)

        // 3. Explicit CLOUD_LINKED_ONLINE_CENTRAL Debit Note posts with Bearer + Idempotency-Key + X-Request-Hash and NO item_id
        val dnOutcome = client.postDebitNote(
            accountingEntityId = "ae-1",
            executionMode = AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL,
            idempotencyKey = "idem-dn-android-01",
            payload = RestPostDebitNotePayload(
                party_link_id = "sup-1",
                fiscal_period_id = "per-1",
                issue_date = "2026-02-20",
                currency_code = "USD",
                amount_minor = "2500",
                ap_account_id = "acc-ap",
                offset_account_id = "acc-off",
                reason = "Pure financial supplier rebate"
            )
        )
        assertEquals("CLOUD_POSTED", dnOutcome.operationState)
        assertEquals("DN-HQ-000001", dnOutcome.documentNumber)
        assertFalse(dnOutcome.replayed)
        assertEquals(1, captured.size)
        val dnReq = captured.first()
        assertEquals("Bearer valid-firebase-id-token-0001", dnReq.headers["Authorization"])
        assertEquals("idem-dn-android-01", dnReq.headers["Idempotency-Key"])
        assertEquals(64, dnReq.headers["X-Request-Hash"]?.length)
        assertFalse("Pure financial debit_note must NEVER contain item_id", dnReq.bodyJson!!.contains("item_id"))

        // 4. Fail-closed reconciliation report parsing
        val recon = client.getSubledgerReconciliation("ae-1")
        assertEquals("UNRECONCILED_FAIL_CLOSED", recon.overallStatus)
        assertEquals(1, recon.rows.size)
        assertFalse(recon.rows.first().reconciled)

        // 5. Unconfigured baseUrl fails closed (CON-06)
        val unconfiguredClient = MizanBackendRestClient(
            baseUrlProvider = { "" },
            bearerTokenProvider = { "valid-firebase-id-token-0001" }
        )
        var unconfiguredBlocked = false
        try {
            unconfiguredClient.getSubledgerReconciliation("ae-1")
        } catch (ex: MizanBackendClientException) {
            unconfiguredBlocked = ex.code == MizanBackendRestClient.ERR_BACKEND_NOT_CONFIGURED
        }
        assertTrue(unconfiguredBlocked)
    }

    @Test
    fun entityLogo_wiresIntoPdfExport_thermalRaster_andEncryptedMizanbakBackup() {
        val companyId = "co-phase2e-logo"
        val owner = LocalUserEntity(
            id = "usr-owner-e",
            companyId = companyId,
            username = "owner_e",
            displayNameAr = "مالك",
            displayNameEn = "Owner",
            role = "owner",
            pinSaltHex = "00112233",
            pinHashHex = "44556677",
            isActive = true,
            createdAt = "2026-01-01T00:00:00Z"
        )
        val pngBytes = createValidPngBytes(48, 24)
        val storedMeta = MediaIdentityRepository.saveCompanyLogoBytes(context, owner, companyId, pngBytes)
        assertEquals("image/png", storedMeta.mimeType)

        // 1. Load Bitmap safely from MediaIdentityRepository
        val logoBitmap = MediaIdentityRepository.loadCompanyLogoBitmap(context, companyId)
        assertNotNull("Company logo bitmap must decode cleanly", logoBitmap)

        // 2. ArabicBitmapRasterizer renders larger monochrome raster when logoBitmap is provided
        val profile = PrinterProfileEntity(
            id = "prn-e",
            companyId = companyId,
            name = "Test 80mm",
            transportType = "tcp_lan",
            paperWidthMm = 80,
            useArabicRaster = true,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z"
        )
        val rows = ArabicBitmapRasterizer.buildTestTicketRows("شركة ميزان", profile, isArabic = true)
        val bytesWithoutLogo = ArabicBitmapRasterizer.renderTicketToEscPosBytes(profile, rows, null, true, null)
        val bytesWithLogo = ArabicBitmapRasterizer.renderTicketToEscPosBytes(profile, rows, null, true, logoBitmap)
        logoBitmap?.recycle()
        assertTrue("Thermal raster with company logo must contain additional raster rows", bytesWithLogo.size > bytesWithoutLogo.size)

        // 3. DocumentExporter company logo Canvas helper renders bounded logo cleanly
        val pdfCanvasBitmap = Bitmap.createBitmap(200, 100, Bitmap.Config.ARGB_8888)
        val pdfCanvas = android.graphics.Canvas(pdfCanvasBitmap)
        val reloadedLogo = MediaIdentityRepository.loadCompanyLogoBitmap(context, companyId, 140, 56)
        assertNotNull(reloadedLogo)
        val drawnLogoHeight = DocumentExporter.drawOptionalCompanyLogo(pdfCanvas, reloadedLogo, 12f, 12f, 64f, 44f)
        reloadedLogo?.recycle()
        pdfCanvasBitmap.recycle()
        assertTrue("DocumentExporter must render non-zero bounded logo height", drawnLogoHeight in 12f..44f)

        // 4. PortableBackupManager collects local media entries, encrypts into .mizanbak, and restores them after wipe
        val mediaEntries = PortableBackupManager.collectLocalMediaEntries(context)
        assertTrue("Local media entries must include stored logo under __mizan_media__/", mediaEntries.any {
            it.relativePath.startsWith(PortableBackupManager.LOCAL_MEDIA_ARCHIVE_PREFIX) && it.relativePath.contains("logos/")
        })

        val fakeSqlite = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII) + ByteArray(64) { 1 }
        val (encrypted, _) = PortableBackupManager.buildEncryptedBundleV3Bytes(
            dbBytes = fakeSqlite,
            passphrase = "TestBackupPass#2026",
            exportedTarget = "device",
            activeCompanyId = companyId,
            activeCompanyNameAr = "شركة ميزان للتجارة",
            deviceAccountId = "dev-e-1",
            localAccount = null,
            licenseState = null,
            companyCount = 1,
            totalJournalEntries = 1,
            isGloballyBalanced = true,
            attachments = mediaEntries,
            pbkdf2Iterations = 10_000
        )
        // Delete original logo file to verify real restore
        val logoFile = File(storedMeta.absolutePath)
        assertTrue(logoFile.delete())
        assertFalse(logoFile.exists())

        val (verifiedBundle, _) = PortableBackupManager.decryptAndVerifyBundleV3Bytes(encrypted, "TestBackupPass#2026")
        val restoredCount = PortableBackupManager.restoreEmbeddedAttachmentAndMediaEntries(context, verifiedBundle.attachments)
        assertTrue(restoredCount >= 1)
        assertTrue("Restored logo file must exist back inside filesDir/mizan_media/logos/", logoFile.exists())
    }

    @Test
    fun thermalPrinterFailure_doesNotCorruptDatabase_andHashGuardRejectsBlankIdempotencyKey() = runBlocking {
        // 1. OperationRequestHashGuard rejects blank/unsafe keys fail-closed
        var rejectedBlank = false
        try {
            OperationRequestHashGuard.requireValidIdempotencyKey("collectRentalInstallment", "   ")
        } catch (ex: LedgerConstraintException) {
            rejectedBlank = true
        }
        assertTrue(rejectedBlank)

        // 2. ThermalPrinterRepository isolates transport IOException without mutating or corrupting Room state
        val failingRepo = ThermalPrinterRepository(
            db = db,
            transportSender = { _, _, _ -> throw IOException("Simulated Bluetooth socket disconnect") }
        )
        val profile = PrinterProfileEntity(
            id = "prn-fail",
            companyId = "co-fail",
            name = "Offline BT Printer",
            transportType = "bluetooth",
            paperWidthMm = 58,
            bluetoothAddress = "AA:BB:CC:DD:EE:FF",
            useArabicRaster = true,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z"
        )
        var caughtIo = false
        try {
            failingRepo.printTestPage(context, "Mizan ERP", profile, isArabic = true)
        } catch (ex: IOException) {
            caughtIo = ex.message?.contains("Simulated Bluetooth") == true
        }
        assertTrue("Printer transport failure must surface cleanly without swallowing", caughtIo)
        assertEquals(0, db.ledgerDao().getActiveCompanies().size)
    }
}
