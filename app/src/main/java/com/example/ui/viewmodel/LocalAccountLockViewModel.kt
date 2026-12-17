package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalAccountEntity
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.CompanyProvisioningRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class LocalLockUiState(
    val isLocked: Boolean = false,
    val enteredPin: String = "",
    val failedAttempts: Int = 0,
    val lockoutUntilEpochMs: Long = 0L,
    val errorMessage: String? = null
)

/**
 * Manages device-local offline authentication, PIN screen lock, quick-lock toggle,
 * brute-force cooldown protection, and smart local data-protection reminders.
 */
class LocalAccountLockViewModel(
    private val db: MizanDatabase,
    private val provisioningRepo: CompanyProvisioningRepository,
    private val preferences: MizanPreferences
) : ViewModel() {

    companion object {
        const val MAX_FAILED_ATTEMPTS = 5
        const val LOCKOUT_DURATION_MS = 30_000L
    }

    val localAccount: StateFlow<LocalAccountEntity?> = db.growthDao()
        .observeLocalAccount()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000L), null)

    private val _lockState = MutableStateFlow(LocalLockUiState())
    val lockState: StateFlow<LocalLockUiState> = _lockState.asStateFlow()

    fun lockNow() {
        _lockState.value = LocalLockUiState(isLocked = true, enteredPin = "", errorMessage = null)
    }

    fun unlockDirectlyAfterSetup() {
        _lockState.value = LocalLockUiState(isLocked = false, enteredPin = "", errorMessage = null)
    }

    fun updatePinInput(pin: String) {
        _lockState.value = _lockState.value.copy(
            enteredPin = pin.filter { it.isDigit() }.take(6),
            errorMessage = null
        )
    }

    fun verifyAndUnlock() {
        val current = _lockState.value
        val nowMs = System.currentTimeMillis()
        if (current.lockoutUntilEpochMs > nowMs) {
            val remainingSec = ((current.lockoutUntilEpochMs - nowMs + 999L) / 1000L).coerceAtLeast(1L)
            _lockState.value = current.copy(
                enteredPin = "",
                errorMessage = "تم إيقاف المحاولات مؤقتاً لحماية حسابك. انتظر $remainingSec ثانية."
            )
            return
        }
        val pin = current.enteredPin
        if (pin.length < 4) {
            _lockState.value = current.copy(errorMessage = "أدخل رمز الدخول المكون من 4 أرقام على الأقل")
            return
        }
        viewModelScope.launch {
            val ok = provisioningRepo.verifyLocalAccountPin(pin)
            if (ok) {
                _lockState.value = LocalLockUiState(isLocked = false)
            } else {
                val nextAttempts = current.failedAttempts + 1
                if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
                    _lockState.value = current.copy(
                        enteredPin = "",
                        failedAttempts = 0,
                        lockoutUntilEpochMs = System.currentTimeMillis() + LOCKOUT_DURATION_MS,
                        errorMessage = "محاولات خاطئة متكررة — يرجى الانتظار 30 ثانية قبل المحاولة مجدداً"
                    )
                } else {
                    val left = MAX_FAILED_ATTEMPTS - nextAttempts
                    _lockState.value = current.copy(
                        enteredPin = "",
                        failedAttempts = nextAttempts,
                        errorMessage = "رمز الدخول غير صحيح (المتبقي $left محاولات)"
                    )
                }
            }
        }
    }

    fun dismissDataProtectionReminder() {
        viewModelScope.launch {
            preferences.dismissLocalProtectionReminder()
        }
    }

    fun recordLocalOperation() {
        viewModelScope.launch {
            preferences.incrementLocalOpCount()
        }
    }

    fun markBackupDone() {
        viewModelScope.launch {
            preferences.markBackupCompletedNow()
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val provisioningRepo: CompanyProvisioningRepository,
        private val preferences: MizanPreferences
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return LocalAccountLockViewModel(db, provisioningRepo, preferences) as T
        }
    }
}
