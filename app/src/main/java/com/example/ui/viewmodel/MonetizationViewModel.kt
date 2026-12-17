package com.example.ui.viewmodel

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.cloud.CloudSyncRepository
import com.example.data.local.MizanDatabase
import com.example.data.prefs.AppLaunchMode
import com.example.data.prefs.MizanPreferences
import com.example.domain.monetization.EcdsaLicenseVerifier
import com.example.domain.monetization.LicenseVerificationResult
import com.example.domain.monetization.QuotaActionType
import com.example.domain.monetization.QuotaCheckResult
import com.example.domain.monetization.QuotaManager
import com.example.domain.monetization.QuotaSnapshot
import com.example.domain.monetization.RewardBonusType
import com.example.domain.monetization.RewardedAdOutcome
import com.example.domain.monetization.RewardedAdProvider
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MonetizationUiState(
    val deviceAccountId: String = "",
    val snapshot: QuotaSnapshot = QuotaSnapshot(),
    val activeGatePrompt: QuotaCheckResult.Blocked? = null,
    val isActivatingCode: Boolean = false,
    val isLoadingAd: Boolean = false,
    val feedbackMessage: String? = null,
    val errorMessage: String? = null
)

/**
 * Independent modular ViewModel for Freemium Quotas, Optional Rewarded Ads,
 * Offline ECDSA P-256 Activation Codes, and Cloud Subscription Sync.
 */
class MonetizationViewModel(
    private val db: MizanDatabase,
    private val preferences: MizanPreferences,
    private val quotaManager: QuotaManager,
    private val rewardedAdProvider: RewardedAdProvider,
    private val cloudSyncRepository: CloudSyncRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(MonetizationUiState())
    val uiState: StateFlow<MonetizationUiState> = _uiState.asStateFlow()

    private var pendingRetryAfterReward: (() -> Unit)? = null

    init {
        viewModelScope.launch {
            val deviceId = preferences.ensureDeviceAccountId()
            _uiState.update { it.copy(deviceAccountId = deviceId) }
            refreshQuotaAndLicense()
        }
        viewModelScope.launch {
            preferences.preferencesFlow.collect { prefs ->
                if (prefs.deviceAccountId.isNotBlank()) {
                    _uiState.update { it.copy(deviceAccountId = prefs.deviceAccountId) }
                }
                if (prefs.activeCompanyId.isNotBlank()) {
                    val snap = runCatching { quotaManager.buildQuotaSnapshot(prefs.activeCompanyId) }.getOrNull()
                    if (snap != null) {
                        _uiState.update { it.copy(snapshot = snap) }
                    }
                }
            }
        }
    }

    fun clearMessages() {
        _uiState.update { it.copy(feedbackMessage = null, errorMessage = null) }
    }

    fun dismissQuotaGate() {
        pendingRetryAfterReward = null
        _uiState.update { it.copy(activeGatePrompt = null) }
    }

    fun refreshQuotaAndLicense() {
        viewModelScope.launch {
            val prefs = preferences.preferencesFlow.first()
            val deviceId = preferences.ensureDeviceAccountId()
            val cloudWsId = if (prefs.activeCompanyId.isNotBlank()) {
                db.ledgerDao().getCompanyById(prefs.activeCompanyId)?.cloudWorkspaceId.orEmpty()
            } else ""
            // Sync cloud subscription if user is signed in to a cloud workspace
            if (cloudWsId.isNotBlank() && FirebaseAuth.getInstance().currentUser != null) {
                cloudSyncRepository.fetchWorkspaceSubscription(cloudWsId)
                    .onSuccess { sub ->
                        if (sub != null) {
                            quotaManager.applyCloudSubscriptionState(sub.first, sub.second)
                        }
                    }
            }
            val snap = runCatching { quotaManager.buildQuotaSnapshot(prefs.activeCompanyId) }.getOrDefault(QuotaSnapshot())
            _uiState.update { it.copy(deviceAccountId = deviceId, snapshot = snap) }
        }
    }

    /**
     * Checks quota before executing [onAllowed]. If allowed, runs [onAllowed] and records consumption
     * for countable actions (operations, PDF, AI scans). If blocked, opens the clean Quota Gate modal.
     */
    fun guardAction(
        action: QuotaActionType,
        consumeOnAllow: Boolean = true,
        onAllowed: () -> Unit
    ) {
        viewModelScope.launch {
            val prefs = preferences.preferencesFlow.first()
            val cid = prefs.activeCompanyId
            // Never block in isolated demo mode or before company selection
            if (cid.isBlank() || prefs.launchMode == AppLaunchMode.DEMO) {
                onAllowed()
                return@launch
            }
            when (val check = quotaManager.checkActionAllowed(cid, action)) {
                is QuotaCheckResult.Allowed -> {
                    if (consumeOnAllow) {
                        val updated = quotaManager.recordConsumption(cid, action)
                        val cloudWsId = db.ledgerDao().getCompanyById(cid)?.cloudWorkspaceId.orEmpty()
                        if (cloudWsId.isNotBlank() && FirebaseAuth.getInstance().currentUser != null) {
                            cloudSyncRepository.mirrorQuotaCounterToCloud(
                                workspaceId = cloudWsId,
                                periodKey = updated.periodKey,
                                opsUsed = updated.opsUsed,
                                pdfUsed = updated.pdfUsed,
                                aiScansUsed = updated.aiScansUsed,
                                aiAdvisorUsed = updated.aiAdvisorUsed,
                                bonusOpsFromAds = updated.bonusOpsFromAds,
                                bonusPdfFromAds = updated.bonusPdfFromAds,
                                bonusCatalogFromAds = updated.bonusCatalogFromAds,
                                bonusRentalContractsFromAds = updated.bonusRentalContractsFromAds
                            )
                        }
                    }
                    val snap = quotaManager.buildQuotaSnapshot(cid)
                    _uiState.update { it.copy(snapshot = snap) }
                    onAllowed()
                }
                is QuotaCheckResult.Blocked -> {
                    pendingRetryAfterReward = if (check.canUnlockWithRewardedAd) onAllowed else null
                    _uiState.update { it.copy(activeGatePrompt = check) }
                }
            }
        }
    }

    /**
     * Triggered ONLY when the user explicitly clicks "Watch Rewarded Ad" inside the Quota Gate modal.
     */
    fun watchRewardedAdToUnlock(activity: Activity, bonusType: RewardBonusType) {
        _uiState.update { it.copy(isLoadingAd = true, errorMessage = null) }
        rewardedAdProvider.showOptionalRewardedAd(activity) { outcome ->
            viewModelScope.launch {
                when (outcome) {
                    is RewardedAdOutcome.RewardEarned -> {
                        val prefs = preferences.preferencesFlow.first()
                        val cid = prefs.activeCompanyId
                        if (cid.isNotBlank()) {
                            val updated = quotaManager.grantRewardedAdBonus(cid, bonusType)
                            val cloudWsId = db.ledgerDao().getCompanyById(cid)?.cloudWorkspaceId.orEmpty()
                            if (cloudWsId.isNotBlank() && FirebaseAuth.getInstance().currentUser != null) {
                                cloudSyncRepository.mirrorQuotaCounterToCloud(
                                    workspaceId = cloudWsId,
                                    periodKey = updated.periodKey,
                                    opsUsed = updated.opsUsed,
                                    pdfUsed = updated.pdfUsed,
                                    aiScansUsed = updated.aiScansUsed,
                                    aiAdvisorUsed = updated.aiAdvisorUsed,
                                    bonusOpsFromAds = updated.bonusOpsFromAds,
                                    bonusPdfFromAds = updated.bonusPdfFromAds,
                                    bonusCatalogFromAds = updated.bonusCatalogFromAds,
                                    bonusRentalContractsFromAds = updated.bonusRentalContractsFromAds
                                )
                            }
                        }
                        val snap = quotaManager.buildQuotaSnapshot(cid)
                        val retry = pendingRetryAfterReward
                        pendingRetryAfterReward = null
                        _uiState.update {
                            it.copy(
                                isLoadingAd = false,
                                activeGatePrompt = null,
                                snapshot = snap,
                                feedbackMessage = "شكراً لك! تم فتح الحصة الإضافية بنجاح."
                            )
                        }
                        retry?.invoke()
                    }
                    is RewardedAdOutcome.DismissedWithoutReward -> {
                        _uiState.update {
                            it.copy(
                                isLoadingAd = false,
                                errorMessage = "لم يكتمل عرض الإعلان لفتح الحصة الإضافية."
                            )
                        }
                    }
                    is RewardedAdOutcome.Unavailable -> {
                        _uiState.update {
                            it.copy(
                                isLoadingAd = false,
                                errorMessage = outcome.messageAr
                            )
                        }
                    }
                }
            }
        }
    }

    /**
     * Verifies and activates an offline ECDSA P-256 signed activation code (MZN3.<payload>.<sig>).
     */
    fun activateOfflineCode(rawCode: String, isArabic: Boolean = true) {
        viewModelScope.launch {
            _uiState.update { it.copy(isActivatingCode = true, errorMessage = null, feedbackMessage = null) }
            val prefs = preferences.preferencesFlow.first()
            val deviceId = preferences.ensureDeviceAccountId()
            val cloudWsId = if (prefs.activeCompanyId.isNotBlank()) {
                db.ledgerDao().getCompanyById(prefs.activeCompanyId)?.cloudWorkspaceId.orEmpty()
            } else ""
            val expectedTargets = buildSet {
                add(deviceId)
                if (cloudWsId.isNotBlank()) add(cloudWsId)
                FirebaseAuth.getInstance().currentUser?.uid?.let { add(it) }
            }

            when (val result = EcdsaLicenseVerifier.verifyActivationCode(rawCode, expectedTargets)) {
                is LicenseVerificationResult.Valid -> {
                    quotaManager.saveVerifiedOfflineLicenseState(
                        deviceAccountId = deviceId,
                        planTier = result.payload.planTier,
                        expiryDateIso = result.payload.expiryDateIso,
                        signedActivationCode = result.rawCode
                    )
                    val snap = quotaManager.buildQuotaSnapshot(prefs.activeCompanyId)
                    _uiState.update {
                        it.copy(
                            isActivatingCode = false,
                            snapshot = snap,
                            activeGatePrompt = null,
                            feedbackMessage = if (isArabic) {
                                "تم تفعيل اشتراكك بنجاح (${result.payload.planTier}) حتى تاريخ ${result.payload.expiryDateIso}!"
                            } else {
                                "Subscription activated (${result.payload.planTier}) valid until ${result.payload.expiryDateIso}!"
                            }
                        )
                    }
                }
                is LicenseVerificationResult.Invalid -> {
                    _uiState.update {
                        it.copy(
                            isActivatingCode = false,
                            errorMessage = if (isArabic) result.messageAr else result.messageEn
                        )
                    }
                }
            }
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val preferences: MizanPreferences,
        private val quotaManager: QuotaManager,
        private val rewardedAdProvider: RewardedAdProvider,
        private val cloudSyncRepository: CloudSyncRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            MonetizationViewModel(db, preferences, quotaManager, rewardedAdProvider, cloudSyncRepository) as T
    }
}
