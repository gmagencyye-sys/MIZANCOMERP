package com.example.ui.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.domain.ai.AiPrivacySanitizer
import com.example.domain.ai.FinancialAdvisorContext
import com.example.domain.ai.ServerAdvisorRequest
import com.example.domain.ai.ServerAdvisorTurn
import com.example.domain.ai.ServerAiGateway
import com.example.domain.ai.UnconfiguredServerAiGateway
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.util.UUID

private const val ADVISOR_TAG = "AiFinancialAdvisorVM"
private const val ADVISOR_GATEWAY_TIMEOUT_MS = 30_000L

data class AdvisorChatMessage(
    val id: String = UUID.randomUUID().toString(),
    val isUser: Boolean,
    val text: String
)

data class AiAdvisorUiState(
    val messages: List<AdvisorChatMessage> = emptyList(),
    val isLoading: Boolean = false,
    val streamingReply: String = "",
    val errorMessage: String? = null
)

/**
 * Governed Multi-Turn AI Financial Advisor (ADR-023 / CON-07):
 * - Direct client-side `Firebase.ai.generativeModel` calls are prohibited.
 * - Sanitizes all user prompts and snapshots through [AiPrivacySanitizer] before sending to [ServerAiGateway].
 * - Read-only analytical insights only (zero automatic financial posting).
 */
class AiFinancialAdvisorViewModel(
    private val serverGateway: ServerAiGateway = UnconfiguredServerAiGateway
) : ViewModel() {

    private val history = mutableListOf<ServerAdvisorTurn>()

    private val _uiState = MutableStateFlow(AiAdvisorUiState())
    val uiState: StateFlow<AiAdvisorUiState> = _uiState.asStateFlow()

    fun clearSession() {
        history.clear()
        _uiState.value = AiAdvisorUiState()
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun askAdvisor(
        userQuestion: String,
        context: FinancialAdvisorContext,
        canViewCostAndMargin: Boolean = true
    ) {
        val cleaned = userQuestion.trim()
        if (cleaned.isEmpty() || _uiState.value.isLoading) return

        val sanitizedQuestion = AiPrivacySanitizer.sanitizeFreeText(cleaned)
        val sanitizedSnapshot = AiPrivacySanitizer.buildSanitizedAdvisorSnapshot(
            ctx = context,
            canViewCostAndMargin = canViewCostAndMargin
        )

        _uiState.update {
            it.copy(
                messages = it.messages + AdvisorChatMessage(isUser = true, text = cleaned),
                isLoading = true,
                streamingReply = "",
                errorMessage = null
            )
        }

        viewModelScope.launch {
            try {
                val replyText = withTimeout(ADVISOR_GATEWAY_TIMEOUT_MS) {
                    serverGateway.askFinancialAdvisor(
                        ServerAdvisorRequest(
                            sanitizedSnapshot = sanitizedSnapshot,
                            sanitizedQuestion = sanitizedQuestion,
                            history = history.toList(),
                            isArabic = context.isArabic
                        )
                    ).getOrThrow()
                }

                if (replyText.isNotBlank()) {
                    history.add(ServerAdvisorTurn(role = "user", text = sanitizedQuestion))
                    history.add(ServerAdvisorTurn(role = "model", text = replyText))
                    while (history.size > 12) {
                        history.removeAt(0)
                    }
                    _uiState.update {
                        it.copy(
                            messages = it.messages + AdvisorChatMessage(isUser = false, text = replyText),
                            isLoading = false,
                            streamingReply = "",
                            errorMessage = null
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            streamingReply = "",
                            errorMessage = if (context.isArabic) {
                                "أعاد الخادم رداً فارغاً. يرجى المحاولة مجدداً."
                            } else {
                                "The server AI gateway returned an empty response. Please try again."
                            }
                        )
                    }
                }
            } catch (e: TimeoutCancellationException) {
                Log.e(ADVISOR_TAG, "Server AI advisor timed out", e)
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        streamingReply = "",
                        errorMessage = if (context.isArabic) {
                            "انتهى وقت الاستجابة من بوابة الذكاء الخادمية."
                        } else {
                            "Server AI gateway request timed out."
                        }
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(ADVISOR_TAG, "Server AI advisor failed", e)
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        streamingReply = "",
                        errorMessage = e.localizedMessage ?: if (context.isArabic) {
                            "تعذّر الاتصال ببوابة المستشار الذكي على الخادم حالياً."
                        } else {
                            "Failed to reach server AI advisor gateway."
                        }
                    )
                }
            }
        }
    }
}
