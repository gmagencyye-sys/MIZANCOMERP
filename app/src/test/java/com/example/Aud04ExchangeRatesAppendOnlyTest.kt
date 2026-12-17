package com.example

import android.content.Context
import android.database.sqlite.SQLiteConstraintException
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.MizanDatabase
import com.example.data.local.dao.LedgerDao
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.LedgerRepository
import com.example.domain.money.LedgerConstraintException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Owner Decision 1 (2026-12-13) — AUD-04 Append-Only Exchange Rates Acceptance Tests.
 *
 * Verifies programmatically and at the SQLite runtime trigger layer (without modifying Room v8
 * schema or migrations) that:
 * 1. Recorded exchange rates cannot be updated or deleted (APPEND_ONLY_VIOLATION).
 * 2. Correcting a wrong rate inserts a new revision (revision + 1, supersedesId = old.id)
 *    while preserving the historical record intact and recording an audit log entry.
 * 3. LedgerDao exposes zero @Update or @Delete operations for ExchangeRateEntity.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Aud04ExchangeRatesAppendOnlyTest {

    private lateinit var db: MizanDatabase
    private lateinit var provisioningRepo: CompanyProvisioningRepository
    private lateinit var ledgerRepo: LedgerRepository
    private lateinit var companyId: String
    private lateinit var ownerId: String

    @Before
    fun setUp(): Unit = runBlocking {
        val context: Context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, MizanDatabase::class.java)
            .allowMainThreadQueries()
            .addCallback(object : RoomDatabase.Callback() {
                override fun onCreate(db: SupportSQLiteDatabase) {
                    super.onCreate(db)
                    MizanDatabase.installIntegrityTriggers(db)
                }

                override fun onOpen(db: SupportSQLiteDatabase) {
                    super.onOpen(db)
                    MizanDatabase.installIntegrityTriggers(db)
                }
            })
            .build()

        provisioningRepo = CompanyProvisioningRepository(db)
        ledgerRepo = LedgerRepository(db)

        val provisioned = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "FX Audit Owner",
                ownerPin = "4321",
                legalNameAr = "شركة اختبار أسعار الصرف",
                legalNameEn = "FX AppendOnly Co",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.ENTERPRISE
            )
        )
        companyId = provisioned.company.id
        ownerId = provisioned.ownerUser.id

        ledgerRepo.createCurrency(
            companyId = companyId,
            code = "USD",
            nameAr = "دولار أمريكي",
            nameEn = "US Dollar",
            symbol = "$",
            minorUnitScale = 2,
            displayScale = 2,
            actorUserId = ownerId
        )
        Unit
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun exchangeRates_correctionAppendsNewRevision_andPreservesOriginalHistoricalRow(): Unit = runBlocking {
        val rev1 = ledgerRepo.addExchangeRateRevision(
            companyId = companyId,
            fromCurrency = "USD",
            toCurrency = "SAR",
            effectiveDate = "2026-12-13",
            rawRate = "3.75",
            source = "manual",
            actorUserId = ownerId
        )
        assertEquals(1, rev1.revision)
        assertEquals("3.750000", rev1.rate)
        assertEquals(null, rev1.supersedesId)

        // Correction of erroneous rate creates revision 2 linked via supersedesId
        val rev2 = ledgerRepo.addExchangeRateRevision(
            companyId = companyId,
            fromCurrency = "USD",
            toCurrency = "SAR",
            effectiveDate = "2026-12-13",
            rawRate = "3.755",
            source = "correction",
            actorUserId = ownerId
        )
        assertEquals(2, rev2.revision)
        assertEquals("3.755000", rev2.rate)
        assertEquals(rev1.id, rev2.supersedesId)
        assertNotEquals(rev1.id, rev2.id)

        // Both records remain intact for audit; latest points to rev2
        val history = db.ledgerDao().observeExchangeRates(companyId).first()
            .filter { it.fromCurrency == "USD" && it.toCurrency == "SAR" }
        assertEquals(2, history.size)
        assertTrue(history.any { it.id == rev1.id && it.rate == "3.750000" && it.revision == 1 })
        assertTrue(history.any { it.id == rev2.id && it.rate == "3.755000" && it.revision == 2 })

        val latest = db.ledgerDao().getLatestExchangeRate(companyId, "USD", "SAR")
        assertNotNull(latest)
        assertEquals(rev2.id, latest!!.id)

        // Audit logs recorded for both append operations
        val audits = db.ledgerDao().observeAuditLogs(companyId).first()
            .filter { it.entityTable == "exchange_rates" && it.action == "exchange_rate_revision" }
        assertTrue(audits.any { it.entityId == rev1.id && it.actorUserId == ownerId })
        assertTrue(audits.any { it.entityId == rev2.id && it.actorUserId == ownerId })
    }

    @Test
    fun exchangeRates_directUpdateAndDelete_blockedByAppendOnlyTriggers(): Unit = runBlocking {
        val rev1 = ledgerRepo.addExchangeRateRevision(
            companyId = companyId,
            fromCurrency = "USD",
            toCurrency = "SAR",
            effectiveDate = "2026-12-13",
            rawRate = "3.750000",
            source = "central_bank",
            actorUserId = ownerId
        )

        val writableDb = db.openHelper.writableDatabase

        // 1. UPDATE must fail with APPEND_ONLY_VIOLATION
        try {
            writableDb.execSQL("UPDATE exchange_rates SET rate = '9.999999' WHERE id = '${rev1.id}'")
            fail("Expected APPEND_ONLY_VIOLATION when updating exchange_rates")
        } catch (ex: SQLiteConstraintException) {
            assertTrue(
                "Expected APPEND_ONLY_VIOLATION message, got: ${ex.message}",
                ex.message.orEmpty().contains("APPEND_ONLY_VIOLATION")
            )
        }

        // 2. DELETE must fail with APPEND_ONLY_VIOLATION
        try {
            writableDb.execSQL("DELETE FROM exchange_rates WHERE id = '${rev1.id}'")
            fail("Expected APPEND_ONLY_VIOLATION when deleting exchange_rates")
        } catch (ex: SQLiteConstraintException) {
            assertTrue(
                "Expected APPEND_ONLY_VIOLATION message, got: ${ex.message}",
                ex.message.orEmpty().contains("APPEND_ONLY_VIOLATION")
            )
        }

        // 3. Row remains untouched
        val stillThere = db.ledgerDao().getLatestExchangeRate(companyId, "USD", "SAR")
        assertNotNull(stillThere)
        assertEquals("3.750000", stillThere!!.rate)
    }

    @Test
    fun exchangeRates_daoExposesNoUpdateOrDeleteMethods_andInvalidRatesFailClosed(): Unit = runBlocking {
        val mutatingExchangeMethods = LedgerDao::class.java.declaredMethods.filter { method ->
            val name = method.name.lowercase()
            name.contains("exchangerate") && (name.contains("update") || name.contains("delete") || name.contains("upsert"))
        }
        assertTrue(
            "LedgerDao must never expose update/delete/upsert methods on ExchangeRateEntity: $mutatingExchangeMethods",
            mutatingExchangeMethods.isEmpty()
        )

        try {
            ledgerRepo.addExchangeRateRevision(
                companyId = companyId,
                fromCurrency = "USD",
                toCurrency = "SAR",
                effectiveDate = "2026-12-13",
                rawRate = "0.000000",
                source = "manual",
                actorUserId = ownerId
            )
            fail("Expected LedgerConstraintException for zero rate")
        } catch (ex: LedgerConstraintException) {
            assertEquals("23514", ex.code)
        }
    }
}
