package com.example.ui.viewmodel

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.repository.ImportCommitSummary
import com.example.data.repository.ImportStagingRepository
import com.example.data.repository.ImportTargetKind
import com.example.data.repository.StagedItemCandidate
import com.example.data.repository.StagedPartyCandidate
import com.example.domain.importexport.SpreadsheetParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class DataImportUiState(
    val targetKind: ImportTargetKind = ImportTargetKind.INVENTORY_ITEMS,
    val selectedFileName: String = "",
    val detectedHeaders: List<String> = emptyList(),
    val stagedItems: List<StagedItemCandidate> = emptyList(),
    val stagedParties: List<StagedPartyCandidate> = emptyList(),
    val updateDuplicates: Boolean = false,
    val isBusy: Boolean = false,
    val commitSummary: ImportCommitSummary? = null,
    val errorMessage: String? = null
)

class DataImportViewModel(
    private val repository: ImportStagingRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(DataImportUiState())
    val uiState: StateFlow<DataImportUiState> = _uiState.asStateFlow()

    fun setTargetKind(kind: ImportTargetKind) {
        _uiState.update {
            it.copy(
                targetKind = kind,
                stagedItems = emptyList(),
                stagedParties = emptyList(),
                detectedHeaders = emptyList(),
                selectedFileName = "",
                commitSummary = null,
                errorMessage = null
            )
        }
    }

    fun setUpdateDuplicates(enabled: Boolean) {
        _uiState.update { it.copy(updateDuplicates = enabled) }
    }

    fun reset() {
        _uiState.value = DataImportUiState()
    }

    fun loadFileForPreview(
        context: Context,
        companyId: String,
        uri: Uri,
        defaultCurrencyCode: String,
        minorUnitScale: Int
    ) {
        val kind = _uiState.value.targetKind
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, commitSummary = null) }
            runCatching {
                val (fileName, rawBytes) = withContext(Dispatchers.IO) {
                    val name = queryFileName(context, uri) ?: "import_file.csv"
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: throw IllegalStateException("تعذّر قراءة الملف المختار")
                    name to bytes
                }
                val table = withContext(Dispatchers.Default) {
                    SpreadsheetParser.parse(rawBytes, fileName)
                }
                if (table.headers.isEmpty() || table.rows.isEmpty()) {
                    throw IllegalArgumentException("الملف فارغ أو لا يحتوي على صفوف بيانات قابلة للاستيراد")
                }
                when (kind) {
                    ImportTargetKind.INVENTORY_ITEMS -> {
                        val staged = repository.previewItemsImport(companyId, table, minorUnitScale)
                        Triple(fileName, table.headers, staged to emptyList<StagedPartyCandidate>())
                    }
                    ImportTargetKind.PARTIES -> {
                        val staged = repository.previewPartiesImport(companyId, table, defaultCurrencyCode, minorUnitScale)
                        Triple(fileName, table.headers, emptyList<StagedItemCandidate>() to staged)
                    }
                }
            }.onSuccess { (fileName, headers, stagedPair) ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        selectedFileName = fileName,
                        detectedHeaders = headers,
                        stagedItems = stagedPair.first,
                        stagedParties = stagedPair.second,
                        errorMessage = null
                    )
                }
            }.onFailure { e ->
                _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذّر تحليل ملف الاستيراد") }
            }
        }
    }

    fun commitImport(
        companyId: String,
        currencyCode: String,
        actorUserId: String,
        onCommitted: (ImportCommitSummary) -> Unit = {}
    ) {
        val snap = _uiState.value
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null) }
            runCatching {
                when (snap.targetKind) {
                    ImportTargetKind.INVENTORY_ITEMS -> repository.commitItemsImport(
                        companyId = companyId,
                        candidates = snap.stagedItems,
                        updateDuplicates = snap.updateDuplicates,
                        currencyCode = currencyCode,
                        actorUserId = actorUserId
                    )
                    ImportTargetKind.PARTIES -> repository.commitPartiesImport(
                        companyId = companyId,
                        candidates = snap.stagedParties,
                        updateDuplicates = snap.updateDuplicates,
                        actorUserId = actorUserId
                    )
                }
            }.onSuccess { summary ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        commitSummary = summary,
                        stagedItems = emptyList(),
                        stagedParties = emptyList()
                    )
                }
                onCommitted(summary)
            }.onFailure { e ->
                _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذّر تنفيذ الاستيراد") }
            }
        }
    }

    private fun queryFileName(context: Context, uri: Uri): String? = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }.getOrNull()

    class Factory(private val repository: ImportStagingRepository) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            DataImportViewModel(repository) as T
    }
}
