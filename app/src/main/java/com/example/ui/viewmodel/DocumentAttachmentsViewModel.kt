package com.example.ui.viewmodel

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.entity.DocumentAttachmentEntity
import com.example.data.repository.DocumentAttachmentRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DocumentAttachmentsUiState(
    val isBusy: Boolean = false,
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class DocumentAttachmentsViewModel(
    private val repository: DocumentAttachmentRepository
) : ViewModel() {

    private val companyIdFlow = MutableStateFlow("")
    private val _uiState = MutableStateFlow(DocumentAttachmentsUiState())
    val uiState: StateFlow<DocumentAttachmentsUiState> = _uiState.asStateFlow()

    val allAttachments: StateFlow<List<DocumentAttachmentEntity>> = companyIdFlow
        .flatMapLatest { cid -> if (cid.isBlank()) flowOf(emptyList()) else repository.observeAllAttachments(cid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    fun bindCompany(companyId: String) {
        if (companyIdFlow.value != companyId) {
            companyIdFlow.value = companyId
        }
    }

    fun clearFeedback() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null) }
    }

    fun attachFromUri(
        context: Context,
        companyId: String,
        entityType: String,
        entityId: String,
        sourceUri: Uri,
        caption: String,
        actorUserId: String
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching {
                repository.attachFromUri(context, companyId, entityType, entityId, sourceUri, caption, actorUserId)
            }.onSuccess { att ->
                _uiState.update { it.copy(isBusy = false, statusMessage = "تم حفظ المرفق محلياً (${att.fileName})") }
            }.onFailure { e ->
                _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذّر إضافة المرفق") }
            }
        }
    }

    fun deleteAttachment(
        context: Context,
        companyId: String,
        attachmentId: String,
        actorUserId: String
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching { repository.deleteAttachment(context, companyId, attachmentId, actorUserId) }
                .onSuccess { _uiState.update { it.copy(isBusy = false, statusMessage = "تم حذف المرفق") } }
                .onFailure { e -> _uiState.update { it.copy(isBusy = false, errorMessage = e.message) } }
        }
    }

    fun buildOpenIntent(
        context: Context,
        attachment: DocumentAttachmentEntity,
        activeCompanyId: String,
        actor: com.example.data.local.entity.LocalUserEntity?
    ): Result<Intent> =
        runCatching { repository.buildOpenIntent(context, attachment, activeCompanyId, actor) }
            .onFailure { e -> _uiState.update { it.copy(errorMessage = e.message) } }

    fun buildShareIntent(
        context: Context,
        attachment: DocumentAttachmentEntity,
        activeCompanyId: String,
        actor: com.example.data.local.entity.LocalUserEntity?
    ): Result<Intent> =
        runCatching { repository.buildShareIntent(context, attachment, activeCompanyId, actor) }
            .onFailure { e -> _uiState.update { it.copy(errorMessage = e.message) } }

    class Factory(private val repository: DocumentAttachmentRepository) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            DocumentAttachmentsViewModel(repository) as T
    }
}
