package com.example

import android.app.Application
import com.example.data.cloud.CloudSyncRepository
import com.example.data.local.MizanDatabase
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.BranchAndRecurringRepository
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.HrAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.RentalLeaseRepository
import com.example.data.seed.MizanDemoSeeder
import com.example.domain.monetization.QuotaManager
import com.example.domain.monetization.RewardedAdProvider
import com.example.domain.support.CrashlyticsSafeLogger

class MizanApplication : Application() {
    lateinit var container: MizanAppContainer
        private set

    val database: MizanDatabase get() = container.database
    val preferences: MizanPreferences get() = container.preferences
    val ledgerRepository: LedgerRepository get() = container.ledgerRepository
    val advancedAccountingRepository: AdvancedAccountingRepository get() = container.advancedAccountingRepository
    val commercialRepository: CommercialRepository get() = container.commercialRepository
    val posAndTradeRepository: PosAndTradeRepository get() = container.posAndTradeRepository
    val hrAndGovernanceRepository: HrAndGovernanceRepository get() = container.hrAndGovernanceRepository
    val companyProvisioningRepository: CompanyProvisioningRepository get() = container.companyProvisioningRepository
    val branchAndRecurringRepository: BranchAndRecurringRepository get() = container.branchAndRecurringRepository
    val rentalLeaseRepository: RentalLeaseRepository get() = container.rentalLeaseRepository
    val quotaManager: QuotaManager get() = container.quotaManager
    val rewardedAdProvider: RewardedAdProvider get() = container.rewardedAdProvider
    val demoSeeder: MizanDemoSeeder get() = container.demoSeeder
    val cloudSyncRepository: CloudSyncRepository get() = container.cloudSyncRepository

    fun refreshDatabaseReference(): MizanDatabase = container.refreshDatabaseReference()

    override fun onCreate() {
        super.onCreate()
        CrashlyticsSafeLogger.initialize(appVersion = BuildConfig.VERSION_NAME, dbSchemaVersion = 8)
        container = MizanAppContainer(this)
    }
}
