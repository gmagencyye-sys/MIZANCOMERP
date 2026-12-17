package com.example.domain.support

import android.os.Build
import com.google.firebase.crashlytics.FirebaseCrashlytics

/**
 * Privacy-safe Firebase Crashlytics wrapper.
 * Strictly NEVER logs financial amounts, balances, customer names, phone numbers, or emails.
 * Records only non-PII technical metadata (screen, UI mode, DB version, error code).
 */
object CrashlyticsSafeLogger {

    fun initialize(appVersion: String, dbSchemaVersion: Int) {
        runCatching {
            val crashlytics = FirebaseCrashlytics.getInstance()
            crashlytics.setCrashlyticsCollectionEnabled(true)
            crashlytics.setCustomKey("app_version", appVersion)
            crashlytics.setCustomKey("db_schema_version", dbSchemaVersion)
            crashlytics.setCustomKey("android_sdk", Build.VERSION.SDK_INT)
        }
    }

    fun setSafeContext(uiMode: String, accountMode: String, planTier: String, screenName: String) {
        runCatching {
            val crashlytics = FirebaseCrashlytics.getInstance()
            crashlytics.setCustomKey("ui_mode", uiMode)
            crashlytics.setCustomKey("account_mode", accountMode)
            crashlytics.setCustomKey("plan_tier", planTier)
            crashlytics.setCustomKey("current_screen", screenName)
        }
    }

    fun recordNonFatal(tag: String, throwable: Throwable) {
        runCatching {
            val crashlytics = FirebaseCrashlytics.getInstance()
            crashlytics.log("non_fatal:$tag:${throwable.javaClass.simpleName}")
            crashlytics.recordException(throwable)
        }
    }

    /**
     * Builds a clean, zero-PII diagnostic footer appended automatically to Support WhatsApp/Email messages.
     */
    fun buildSafeDiagnosticHeader(
        appVersion: String,
        accountMode: String,
        uiMode: String,
        planTier: String,
        deviceAccountId: String,
        isArabic: Boolean
    ): String {
        val deviceModel = "${Build.MANUFACTURER} ${Build.MODEL}"
        val androidVer = "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})"
        return if (isArabic) {
            buildString {
                appendLine("— معلومات تشخيصية فنية (بدون بيانات مالية) —")
                appendLine("الإصدار: $appVersion | النظام: $androidVer")
                appendLine("الجهاز: $deviceModel | الواجهة: $uiMode")
                appendLine("المسار: $accountMode | الباقة: $planTier")
                append("معرّف التفعيل: $deviceAccountId")
            }
        } else {
            buildString {
                appendLine("— Technical Diagnostic Info (No Financial Data) —")
                appendLine("Version: $appVersion | OS: $androidVer")
                appendLine("Device: $deviceModel | UI: $uiMode")
                appendLine("Mode: $accountMode | Plan: $planTier")
                append("Activation ID: $deviceAccountId")
            }
        }
    }
}
