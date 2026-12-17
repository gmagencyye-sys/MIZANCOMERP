package com.example.ui.viewmodel

import android.graphics.Bitmap
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.domain.ai.AiInvoiceParser
import com.example.domain.ai.ScannedInvoiceData
import com.example.domain.ai.ServerAiGateway
import com.example.domain.ai.ServerInvoiceScanRequest
import com.example.domain.ai.UnconfiguredServerAiGateway
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.io.ByteArrayOutputStream
import java.time.LocalDate

private const val TAG = "AiInvoiceScannerVM"
private const val GATEWAY_TIMEOUT_MS = 30_000L

sealed interface AiScannerUiState {
    data object Idle : AiScannerUiState
    data object Analyzing : AiScannerUiState
    data class Extracted(val data: ScannedInvoiceData) : AiScannerUiState
    data class Error(val message: String) : AiScannerUiState
}

/**
 * Governed Invoice & Receipt Draft Scanner (ADR-023 / CON-07):
 * - Direct client-side `Firebase.ai.generativeModel` calls are prohibited.
 * - Routes strictly through [ServerAiGateway] (server-side Gemini behind auth/RBAC/privacy guards).
 * - Produces draft suggestions ONLY via [AiInvoiceParser] with exact Long minor units (zero auto-posting).
 */
class AiInvoiceScannerViewModel(
    private val serverGateway: ServerAiGateway = UnconfiguredServerAiGateway
) : ViewModel() {

    private val _uiState = MutableStateFlow<AiScannerUiState>(AiScannerUiState.Idle)
    val uiState: StateFlow<AiScannerUiState> = _uiState.asStateFlow()

    fun reset() {
        _uiState.value = AiScannerUiState.Idle
    }

    fun scanInvoiceBitmap(
        bitmap: Bitmap,
        defaultCurrencyCode: String,
        minorUnitScale: Int
    ) {
        viewModelScope.launch {
            _uiState.value = AiScannerUiState.Analyzing
            try {
                val jpegBytes = ByteArrayOutputStream().use { baos ->
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 85, baos)
                    baos.toByteArray()
                }
                val rawJson = withTimeout(GATEWAY_TIMEOUT_MS) {
                    serverGateway.extractInvoiceDraft(
                        ServerInvoiceScanRequest(
                            imageJpegBytes = jpegBytes,
                            defaultCurrencyCode = defaultCurrencyCode,
                            minorUnitScale = minorUnitScale,
                            fallbackDateIso = LocalDate.now().toString()
                        )
                    ).getOrThrow()
                }
                if (rawJson.isBlank()) {
                    _uiState.value = AiScannerUiState.Error(
                        "لم يُعد الخادم بيانات من الصورة. حاول بصورة أوضح."
                    )
                    return@launch
                }
                val parsed = AiInvoiceParser.parseStructuredInvoice(
                    rawJson = rawJson,
                    defaultCurrencyCode = defaultCurrencyCode,
                    minorUnitScale = minorUnitScale
                )
                _uiState.value = AiScannerUiState.Extracted(parsed)
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "Server invoice scan timed out", e)
                _uiState.value = AiScannerUiState.Error(
                    "انتهى وقت تحليل الفاتورة عبر الخادم. يرجى المحاولة لاحقاً."
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Server invoice scan failed", e)
                _uiState.value = AiScannerUiState.Error(
                    e.message ?: "تعذّر تحليل الفاتورة عبر بوابة الذكاء الخادمية حالياً."
                )
            }
        }
    }
}
