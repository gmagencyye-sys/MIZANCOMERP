package com.example.ui.viewmodel

import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.cloud.CloudSyncRepository
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.PendingFeedbackEntity
import com.example.data.prefs.MizanPreferences
import com.example.domain.monetization.MonetizationConfig
import com.example.domain.support.CrashlyticsSafeLogger
import com.google.firebase.auth.FirebaseAuth
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class SupportUiState(
    val history: List<PendingFeedbackEntity> = emptyList(),
    val isSignedInWithGoogle: Boolean = false,
    val isSubmitting: Boolean = false,
    val feedbackMessage: String? = null,
    val errorMessage: String? = null,
    val pendingLocalHandoffIntent: Intent? = null
)

/**
 * Independent modular ViewModel for Technical Support, WhatsApp/Call/Email direct contact,
 * and Beta Feedback submission.
 *
 * Owner Requirement #2:
 * - Signed-in Google users submit directly to Firestore `beta_feedback` (with offline local queue).
 * - Local offline users (without Firebase Auth) NEVER hit Firestore PERMISSION_DENIED and NEVER
 *   invoke signInAnonymously(): their feedback is saved locally and automatically prepared for
 *   one-tap graceful handoff via WhatsApp or Email with a safe non-PII diagnostic header.
 */
class SupportFeedbackViewModel(
    private val db: MizanDatabase,
    private val preferences: MizanPreferences,
    private val cloudSyncRepository: CloudSyncRepository,
    private val appVersion: String = "3.0.0"
) : ViewModel() {

    private data class ActionState(
        val isSubmitting: Boolean = false,
        val feedbackMessage: String? = null,
        val errorMessage: String? = null,
        val handoffIntent: Intent? = null
    )

    private val _action = MutableStateFlow(ActionState())

    val uiState: StateFlow<SupportUiState> = combine(
        cloudSyncRepository.observeLocalFeedbackHistory(),
        _action
    ) { history, act ->
        SupportUiState(
            history = history,
            isSignedInWithGoogle = FirebaseAuth.getInstance().currentUser != null,
            isSubmitting = act.isSubmitting,
            feedbackMessage = act.feedbackMessage,
            errorMessage = act.errorMessage,
            pendingLocalHandoffIntent = act.handoffIntent
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = SupportUiState()
    )

    fun clearMessages() {
        _action.value = ActionState()
    }

    fun consumeHandoffIntent() {
        _action.value = _action.value.copy(handoffIntent = null)
    }

    fun buildWhatsAppIntent(
        phone: MonetizationConfig.SupportPhoneContact,
        customBody: String,
        deviceAccountId: String,
        uiMode: String,
        accountMode: String,
        planTier: String,
        isArabic: Boolean
    ): Intent {
        val header = CrashlyticsSafeLogger.buildSafeDiagnosticHeader(
            appVersion = appVersion,
            accountMode = accountMode,
            uiMode = uiMode,
            planTier = planTier,
            deviceAccountId = deviceAccountId,
            isArabic = isArabic
        )
        val fullText = buildString {
            appendLine(customBody.trim())
            appendLine()
            append(header)
        }
        val uri = Uri.parse("https://wa.me/${phone.whatsappDigits}?text=${Uri.encode(fullText)}")
        return Intent(Intent.ACTION_VIEW, uri)
    }

    fun buildCallIntent(phone: MonetizationConfig.SupportPhoneContact): Intent =
        Intent(Intent.ACTION_DIAL, Uri.parse("tel:${phone.e164Number}"))

    fun buildEmailIntent(
        emailAddress: String,
        subject: String,
        body: String,
        deviceAccountId: String,
        uiMode: String,
        accountMode: String,
        planTier: String,
        isArabic: Boolean
    ): Intent {
        val header = CrashlyticsSafeLogger.buildSafeDiagnosticHeader(
            appVersion = appVersion,
            accountMode = accountMode,
            uiMode = uiMode,
            planTier = planTier,
            deviceAccountId = deviceAccountId,
            isArabic = isArabic
        )
        val fullBody = "$body\n\n$header"
        val intent = Intent(Intent.ACTION_SENDTO).apply {
            data = Uri.parse("mailto:$emailAddress")
            putExtra(Intent.EXTRA_SUBJECT, subject)
            putExtra(Intent.EXTRA_TEXT, fullBody)
        }
        return Intent.createChooser(intent, if (isArabic) "إرسال بريد إلكتروني للدعم" else "Send Support Email")
    }

    /**
     * Submits user feedback or bug report cleanly for BOTH Cloud and Local Offline users.
     */
    fun submitBetaFeedback(
        category: String,
        message: String,
        screenName: String,
        planTier: String,
        isArabic: Boolean,
        preferredLocalChannel: String = "whatsapp" // whatsapp | email
    ) {
        val cleanMsg = message.trim()
        if (cleanMsg.length < 4) {
            _action.value = ActionState(
                errorMessage = if (isArabic) "يرجى كتابة ملاحظة واضحة (4 أحرف على الأقل)" else "Please enter at least 4 characters"
            )
            return
        }

        viewModelScope.launch {
            _action.value = ActionState(isSubmitting = true)
            val prefs = preferences.preferencesFlow.first()
            val uiModeLabel = if (prefs.isMerchantSimpleMode) "merchant_simple" else "accountant_pro"
            val accountModeLabel = prefs.launchMode.value
            val deviceId = preferences.ensureDeviceAccountId()
            val now = Instant.now().toString()
            val entryId = "fb_${UUID.randomUUID().toString().take(12)}"
            val isGoogleSignedIn = FirebaseAuth.getInstance().currentUser != null

            if (isGoogleSignedIn) {
                val cloudRes = cloudSyncRepository.submitBetaFeedbackToCloud(
                    category = category,
                    message = cleanMsg,
                    appVersion = appVersion,
                    uiMode = uiModeLabel,
                    screenName = screenName
                )
                val synced = cloudRes.isSuccess
                cloudSyncRepository.saveLocalFeedback(
                    PendingFeedbackEntity(
                        id = entryId,
                        category = category,
                        message = cleanMsg,
                        appVersion = appVersion,
                        uiMode = uiModeLabel,
                        screenName = screenName,
                        deliveryChannel = if (synced) "firestore" else "queued_offline",
                        createdAt = now,
                        synced = synced
                    )
                )
                _action.value = ActionState(
                    isSubmitting = false,
                    feedbackMessage = if (synced) {
                        if (isArabic) "شكراً لك! تم إرسال ملاحظتك لفريق ميزان ERP سحابياً بنجاح."
                        else "Thank you! Your feedback has been submitted to the Mizan ERP team."
                    } else {
                        if (isArabic) "تم حفظ ملاحظتك محلياً وستُرسل تلقائياً فور عودة الإنترنت."
                        else "Saved locally and will sync when you are back online."
                    }
                )
            } else {
                // Local offline user without Firebase Auth -> ZERO Firestore PERMISSION_DENIED errors!
                // Save locally and hand off seamlessly to WhatsApp or Email with safe diagnostic header.
                val channel = if (preferredLocalChannel == "email") "email_handoff" else "whatsapp_handoff"
                cloudSyncRepository.saveLocalFeedback(
                    PendingFeedbackEntity(
                        id = entryId,
                        category = category,
                        message = cleanMsg,
                        appVersion = appVersion,
                        uiMode = uiModeLabel,
                        screenName = screenName,
                        deliveryChannel = channel,
                        createdAt = now,
                        synced = true
                    )
                )
                val categoryAr = when (category) {
                    "bug" -> "بلاغ خطأ"
                    "feature" -> "اقتراح ميزة"
                    "accounting" -> "استفسار محاسبي"
                    "subscription" -> "استفسار اشتراك"
                    else -> category
                }
                val formattedBody = if (isArabic) "[$categoryAr - ميزان ERP]\n$cleanMsg" else "[$category - Mizan ERP]\n$cleanMsg"
                val intent = if (preferredLocalChannel == "email") {
                    buildEmailIntent(
                        emailAddress = MonetizationConfig.SUPPORT_EMAILS.first(),
                        subject = if (isArabic) "ملاحظة مستخدم — ميزان ERP ($categoryAr)" else "Mizan ERP Feedback ($category)",
                        body = formattedBody,
                        deviceAccountId = deviceId,
                        uiMode = uiModeLabel,
                        accountMode = accountModeLabel,
                        planTier = planTier,
                        isArabic = isArabic
                    )
                } else {
                    buildWhatsAppIntent(
                        phone = MonetizationConfig.SUPPORT_PHONES.first(),
                        customBody = formattedBody,
                        deviceAccountId = deviceId,
                        uiMode = uiModeLabel,
                        accountMode = accountModeLabel,
                        planTier = planTier,
                        isArabic = isArabic
                    )
                }
                _action.value = ActionState(
                    isSubmitting = false,
                    feedbackMessage = if (isArabic) {
                        "تم حفظ ملاحظتك في سجل الجهاز وفتح الإرسال المباشر لفريق الدعم بنجاح."
                    } else {
                        "Feedback saved locally and ready to send directly to Support."
                    },
                    handoffIntent = intent
                )
            }
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val preferences: MizanPreferences,
        private val cloudSyncRepository: CloudSyncRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            SupportFeedbackViewModel(db, preferences, cloudSyncRepository) as T
    }
}
