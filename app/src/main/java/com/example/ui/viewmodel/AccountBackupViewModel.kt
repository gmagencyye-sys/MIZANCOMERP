package com.example.ui.viewmodel

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalAccountEntity
import com.example.data.prefs.AppLaunchMode
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.CompanyProvisioningRepository
import com.example.domain.security.PortableBackupManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AccountBackupUiState(
    val isBusy: Boolean = false,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
    val pendingShareIntent: Intent? = null,
    val lastRestoredOwnerName: String? = null,
    val restoredSubscriptionActive: Boolean = false
)

/**
 * Modular ViewModel for v3.0 Unified Account Lifecycle, Direct Login after Reinstall,
 * and Dual Encrypted Backup/Restore (Device SAF Storage + Google Drive).
 */
class AccountBackupViewModel(
    private val dbProvider: () -> MizanDatabase,
    private val provisioningRepoProvider: () -> CompanyProvisioningRepository,
    private val preferences: MizanPreferences
) : ViewModel() {

    private val _uiState = MutableStateFlow(AccountBackupUiState())
    val uiState: StateFlow<AccountBackupUiState> = _uiState.asStateFlow()

    val localAccount: StateFlow<LocalAccountEntity?> = dbProvider().growthDao()
        .observeLocalAccount()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000L), null)

    fun clearMessages() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null, pendingShareIntent = null) }
    }

    /**
     * Direct local login using username/phone + password/PIN (subsequent launches, zero re-registration).
     */
    fun signInLocalAccount(
        usernameOrPhone: String,
        passwordOrPin: String,
        onSuccess: () -> Unit
    ) {
        if (passwordOrPin.trim().length < 4) {
            _uiState.update { it.copy(errorMessage = "أدخل كلمة المرور أو رمز الدخول (4 خانات على الأقل)") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null) }
            val ok = provisioningRepoProvider().verifyLocalAccountCredentials(
                usernameOrPhone = usernameOrPhone,
                passwordOrPin = passwordOrPin
            )
            if (ok) {
                val companies = dbProvider().ledgerDao().getActiveCompanies()
                if (companies.isNotEmpty()) {
                    preferences.setActiveCompany(companies.first().id)
                }
                preferences.setLaunchMode(AppLaunchMode.LOCAL)
                _uiState.update { it.copy(isBusy = false, statusMessage = "تم تسجيل الدخول بنجاح") }
                onSuccess()
            } else {
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        errorMessage = "اسم المستخدم أو كلمة المرور غير صحيحة"
                    )
                }
            }
        }
    }

    /**
     * Exports a complete encrypted .mizanbak v3 archive directly to a user-selected SAF Uri
     * (Local phone folder like Documents/MizanERP_Backups OR directly inside Google Drive).
     */
    fun exportBackupToSafUri(
        context: Context,
        targetUri: Uri,
        passphrase: String,
        targetLabel: String, // "device" | "google_drive"
        actorUserId: String
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null) }
            runCatching {
                PortableBackupManager.exportFullBackupToUri(
                    context = context,
                    db = dbProvider(),
                    preferences = preferences,
                    targetUri = targetUri,
                    passphrase = passphrase,
                    targetLabel = targetLabel,
                    actorUserId = actorUserId
                )
            }.onSuccess { result ->
                val targetAr = if (targetLabel == "google_drive") "Google Drive" else "ذاكرة الهاتف"
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusMessage = "تم حفظ النسخة الاحتياطية المشفّرة (${result.fileName}) بأمان في $targetAr (مع حفظ بطاقة الحساب والاشتراك)"
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        errorMessage = err.localizedMessage ?: "تعذّر حفظ النسخة الاحتياطية"
                    )
                }
            }
        }
    }

    /**
     * Exports an encrypted .mizanbak v3 archive and triggers Android share chooser (e.g., Save to Google Drive).
     */
    fun exportBackupForDriveShare(
        context: Context,
        passphrase: String,
        actorUserId: String
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null) }
            runCatching {
                PortableBackupManager.exportFullBackupForShare(
                    context = context,
                    db = dbProvider(),
                    preferences = preferences,
                    passphrase = passphrase,
                    targetLabel = "google_drive",
                    actorUserId = actorUserId
                )
            }.onSuccess { result ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        pendingShareIntent = result.shareToDriveIntent,
                        statusMessage = "تم تجهيز النسخة المشفّرة (${result.fileName}) — اختر Google Drive لحفظها سحابياً"
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        errorMessage = err.localizedMessage ?: "تعذّر تجهيز النسخة للمشاركة"
                    )
                }
            }
        }
    }

    /**
     * Login-and-Restore after app reinstall OR manual restore from Phone Storage / Google Drive.
     * Atomically verifies credentials, AES-256-GCM decryption, SHA-256 checksum, ledger balance,
     * and preserves active ECDSA subscription automatically.
     */
    fun restoreAndLoginFromUri(
        context: Context,
        sourceUri: Uri,
        usernameOrPhone: String?,
        passphrase: String,
        onRestored: (restoredSubscription: Boolean) -> Unit
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null) }
            runCatching {
                PortableBackupManager.atomicRestoreFromUri(
                    context = context,
                    preferences = preferences,
                    sourceUri = sourceUri,
                    passphrase = passphrase,
                    expectedUsernameOrPhone = usernameOrPhone?.takeIf { it.isNotBlank() }
                )
            }.onSuccess { result ->
                val subSuffix = if (result.subscriptionPreserved) " وتم استرجاع اشتراكك المدفوع تلقائياً" else ""
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        lastRestoredOwnerName = result.ownerFullName,
                        restoredSubscriptionActive = result.subscriptionPreserved,
                        statusMessage = "مرحباً بعودتك ${result.ownerFullName}! تم استعادة ${result.restoredCompaniesCount} منشأة بنجاح$subSuffix"
                    )
                }
                onRestored(result.subscriptionPreserved)
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        errorMessage = err.localizedMessage ?: "تعذّرت الاستعادة — تحقق من اسم المستخدم وكلمة المرور أو سلامة الملف"
                    )
                }
            }
        }
    }

    class Factory(
        private val dbProvider: () -> MizanDatabase,
        private val provisioningRepoProvider: () -> CompanyProvisioningRepository,
        private val preferences: MizanPreferences
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            AccountBackupViewModel(dbProvider, provisioningRepoProvider, preferences) as T
    }
}
