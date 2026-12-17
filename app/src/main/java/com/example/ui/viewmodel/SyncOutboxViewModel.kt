package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.entity.SyncOutboxEntity
import com.example.data.repository.SyncBadgeStateMachine
import com.example.data.repository.SyncBadgeSummary
import com.example.data.repository.SyncOutboxRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant

data class SyncOutboxUiState(
    val isSyncing: Boolean = false,
    val lastSyncedAtIso: String? = null,
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class SyncOutboxViewModel(
    private val repository: SyncOutboxRepository
) : ViewModel() {

    private val companyIdFlow = MutableStateFlow("")
    private val actorUserIdFlow = MutableStateFlow("")
    private val contextFlagsFlow = MutableStateFlow(Triple(false, false, false)) // isDemo, isCloudSignedIn, hasCloudWorkspace
    private val _uiState = MutableStateFlow(SyncOutboxUiState())
    val uiState: StateFlow<SyncOutboxUiState> = _uiState.asStateFlow()

    val outboxItems: StateFlow<List<SyncOutboxEntity>> = companyIdFlow
        .flatMapLatest { cid -> if (cid.isBlank()) flowOf(emptyList()) else repository.observeOutbox(cid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val pendingCount: StateFlow<Int> = companyIdFlow
        .flatMapLatest { cid -> if (cid.isBlank()) flowOf(0) else repository.observePendingCount(cid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)

    val failedCount: StateFlow<Int> = companyIdFlow
        .flatMapLatest { cid -> if (cid.isBlank()) flowOf(0) else repository.observeFailedCount(cid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)

    val badgeSummary: StateFlow<SyncBadgeSummary> = combine(
        contextFlagsFlow,
        _uiState,
        pendingCount,
        failedCount
    ) { (isDemo, isSignedIn, hasCloudWs), ui, pending, failed ->
        SyncBadgeStateMachine.resolve(
            isDemo = isDemo,
            isCloudSignedIn = isSignedIn,
            hasCloudWorkspace = hasCloudWs,
            isSyncing = ui.isSyncing,
            pendingCount = pending,
            failedCount = failed,
            lastSyncedAtIso = ui.lastSyncedAtIso,
            lastMessage = ui.errorMessage ?: ui.statusMessage
        )
    }.stateIn(
        viewModelScope,
        SharingStarted.WhileSubscribed(5000),
        SyncBadgeSummary(status = com.example.data.repository.SyncBadgeStatus.LOCAL_ONLY)
    )

    fun bindContext(
        companyId: String,
        isDemo: Boolean,
        isCloudSignedIn: Boolean,
        hasCloudWorkspace: Boolean,
        actorUserId: String = ""
    ) {
        val companyChanged = companyIdFlow.value != companyId
        actorUserIdFlow.value = actorUserId
        contextFlagsFlow.value = Triple(isDemo, isCloudSignedIn, hasCloudWorkspace)
        if (companyChanged) {
            companyIdFlow.value = companyId
        }
        if (companyId.isNotBlank() && !isDemo) {
            reconcile()
        }
    }

    fun reconcile() {
        val cid = companyIdFlow.value
        if (cid.isBlank()) return
        viewModelScope.launch {
            runCatching { repository.reconcileLocalOutbox(cid) }
        }
    }

    fun syncNow() {
        val cid = companyIdFlow.value
        if (cid.isBlank() || _uiState.value.isSyncing) return
        viewModelScope.launch {
            _uiState.update { it.copy(isSyncing = true, statusMessage = null, errorMessage = null) }
            repository.flushNow(cid, actorUserIdFlow.value)
                .onSuccess { msg ->
                    _uiState.update {
                        it.copy(
                            isSyncing = false,
                            lastSyncedAtIso = Instant.now().toString(),
                            statusMessage = msg,
                            errorMessage = null
                        )
                    }
                }
                .onFailure { ex ->
                    _uiState.update {
                        it.copy(
                            isSyncing = false,
                            errorMessage = ex.localizedMessage ?: "تعذّرت المزامنة — العمليات محفوظة في طابور الإرسال"
                        )
                    }
                }
        }
    }

    fun clearSyncedHistory() {
        val cid = companyIdFlow.value
        if (cid.isBlank()) return
        viewModelScope.launch {
            runCatching { repository.clearSyncedHistory(cid, actorUserIdFlow.value) }
                .onFailure { ex ->
                    _uiState.update { it.copy(errorMessage = ex.localizedMessage) }
                }
        }
    }

    fun clearMessages() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null) }
    }

    class Factory(private val repository: SyncOutboxRepository) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            SyncOutboxViewModel(repository) as T
    }
}
