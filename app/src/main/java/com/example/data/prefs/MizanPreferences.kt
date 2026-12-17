package com.example.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.UUID

private val Context.mizanDataStore by preferencesDataStore(name = "mizan_settings")

enum class AppLaunchMode(val value: String) {
    UNCONFIGURED("UNCONFIGURED"),
    LOCAL("LOCAL"),
    CLOUD("CLOUD"),
    DEMO("DEMO");

    companion object {
        fun fromValue(raw: String?): AppLaunchMode =
            entries.firstOrNull { it.value == raw } ?: UNCONFIGURED
    }
}

data class AppPreferencesState(
    val activeCompanyId: String = "",
    val activeUserId: String = "",
    val activeBranchId: String? = null,
    val launchMode: AppLaunchMode = AppLaunchMode.UNCONFIGURED,
    val isMerchantSimpleMode: Boolean = true,
    val makerCheckerEnabled: Boolean = true,
    val isArabic: Boolean = true,
    val isDarkTheme: Boolean = false,
    val devicePrefix: String = "D01",
    val deviceInstallationId: String = "",
    val deviceAccountId: String = "",
    val localOpsCount: Int = 0,
    val lastReminderDismissedAtOps: Int = 0,
    val lastBackupEpochMs: Long = 0L,
    val lastBackupTarget: String = "",
    val hasDismissedGuideBanner: Boolean = false,
    val backendBaseUrl: String = ""
) {
    val shouldShowLocalProtectionReminder: Boolean
        get() {
            if (launchMode != AppLaunchMode.LOCAL) return false
            if (localOpsCount <= 0) return false
            val opsDelta = localOpsCount - lastReminderDismissedAtOps
            val sevenDaysMs = 7L * 24L * 60L * 60L * 1000L
            val backupOverdue = lastBackupEpochMs > 0L && (System.currentTimeMillis() - lastBackupEpochMs) >= sevenDaysMs
            return (localOpsCount == 1 && lastReminderDismissedAtOps == 0) || opsDelta >= 10 || backupOverdue
        }

    companion object {
        const val DEFAULT_COMPANY_A_ID = "11111111-1111-4111-8111-111111111111"
        const val DEFAULT_COMPANY_B_ID = "22222222-2222-4222-8222-222222222222"
        const val DEFAULT_OWNER_USER_ID = "usr-a-owner"
    }
}

class MizanPreferences(private val context: Context) {
    private val keyCompanyId = stringPreferencesKey("active_company_id")
    private val keyUserId = stringPreferencesKey("active_user_id")
    private val keyBranchId = stringPreferencesKey("active_branch_id")
    private val keyLaunchMode = stringPreferencesKey("app_launch_mode")
    private val keyMerchantSimpleMode = booleanPreferencesKey("merchant_simple_mode")
    private val keyMakerChecker = booleanPreferencesKey("maker_checker_enabled")
    private val keyIsArabic = booleanPreferencesKey("is_arabic")
    private val keyIsDarkTheme = booleanPreferencesKey("is_dark_theme")
    private val keyDevicePrefix = stringPreferencesKey("device_prefix")
    private val keyDeviceInstallationId = stringPreferencesKey("device_installation_id")
    private val keyDeviceAccountId = stringPreferencesKey("device_account_id")
    private val keyLocalOpsCount = intPreferencesKey("local_ops_count")
    private val keyLastReminderDismissedAtOps = intPreferencesKey("last_reminder_dismissed_ops")
    private val keyLastBackupEpochMs = longPreferencesKey("last_backup_epoch_ms")
    private val keyLastBackupTarget = stringPreferencesKey("last_backup_target")
    private val keyDismissedGuideBanner = booleanPreferencesKey("dismissed_guide_banner")
    private val keyBackendBaseUrl = stringPreferencesKey("backend_base_url")

    val preferencesFlow: Flow<AppPreferencesState> = context.mizanDataStore.data.map { prefs ->
        val installationId = prefs[keyDeviceInstallationId]?.takeIf { it.isNotBlank() }.orEmpty()
        val persistedPrefix = prefs[keyDevicePrefix]?.takeIf { it.isNotBlank() }
            ?: installationId.takeIf { it.isNotBlank() }
            ?: "D01"
        AppPreferencesState(
            activeCompanyId = prefs[keyCompanyId] ?: "",
            activeUserId = prefs[keyUserId] ?: "",
            activeBranchId = prefs[keyBranchId]?.takeIf { it.isNotBlank() },
            launchMode = AppLaunchMode.fromValue(prefs[keyLaunchMode]),
            isMerchantSimpleMode = prefs[keyMerchantSimpleMode] ?: true,
            makerCheckerEnabled = prefs[keyMakerChecker] ?: true,
            isArabic = prefs[keyIsArabic] ?: true,
            isDarkTheme = prefs[keyIsDarkTheme] ?: false,
            devicePrefix = persistedPrefix,
            deviceInstallationId = installationId,
            deviceAccountId = prefs[keyDeviceAccountId] ?: "",
            localOpsCount = prefs[keyLocalOpsCount] ?: 0,
            lastReminderDismissedAtOps = prefs[keyLastReminderDismissedAtOps] ?: 0,
            lastBackupEpochMs = prefs[keyLastBackupEpochMs] ?: 0L,
            lastBackupTarget = prefs[keyLastBackupTarget] ?: "",
            hasDismissedGuideBanner = prefs[keyDismissedGuideBanner] ?: false,
            backendBaseUrl = prefs[keyBackendBaseUrl]?.trim()?.trimEnd('/') ?: ""
        )
    }

    private fun generateStableDeviceTag(): String {
        val hex = UUID.randomUUID().toString().replace("-", "").take(4).uppercase()
        return "D$hex"
    }

    private fun generateStableDeviceAccountId(): String {
        val raw = UUID.randomUUID().toString().replace("-", "").take(10).uppercase()
        return "MZN-${raw.substring(0, 5)}-${raw.substring(5, 10)}"
    }

    /**
     * Generates once and permanently persists a unique per-installation device tag (e.g. "D7F2A")
     * used to isolate offline document numbers across multiple phones without collisions.
     */
    suspend fun ensureDeviceInstallationId(): String {
        var resolved = ""
        context.mizanDataStore.edit { prefs ->
            val existingInstall = prefs[keyDeviceInstallationId]?.trim()?.uppercase()?.takeIf { it.isNotBlank() }
            val existingPrefix = prefs[keyDevicePrefix]?.trim()?.uppercase()?.takeIf { it.isNotBlank() && it != "D01" }
            if (existingInstall != null) {
                resolved = existingInstall
                if (prefs[keyDevicePrefix].isNullOrBlank()) {
                    prefs[keyDevicePrefix] = existingInstall
                }
            } else if (existingPrefix != null) {
                resolved = existingPrefix
                prefs[keyDeviceInstallationId] = existingPrefix
            } else {
                resolved = generateStableDeviceTag()
                prefs[keyDeviceInstallationId] = resolved
                prefs[keyDevicePrefix] = resolved
            }
        }
        return resolved
    }

    suspend fun ensureDevicePrefix(): String = ensureDeviceInstallationId()

    suspend fun ensureDeviceAccountId(): String {
        var resolved = ""
        context.mizanDataStore.edit { prefs ->
            val existing = prefs[keyDeviceAccountId]
            if (existing.isNullOrBlank()) {
                resolved = generateStableDeviceAccountId()
                prefs[keyDeviceAccountId] = resolved
            } else {
                resolved = existing
            }
        }
        return resolved
    }

    suspend fun restoreDeviceAccountId(restoredId: String) {
        val clean = restoredId.trim()
        if (clean.isNotBlank()) {
            context.mizanDataStore.edit { it[keyDeviceAccountId] = clean }
        }
    }

    suspend fun setActiveCompany(companyId: String) {
        context.mizanDataStore.edit {
            it[keyCompanyId] = companyId
            it[keyBranchId] = ""
        }
    }

    suspend fun setActiveUser(userId: String) {
        context.mizanDataStore.edit { it[keyUserId] = userId }
    }

    suspend fun setActiveBranch(branchId: String?) {
        context.mizanDataStore.edit { it[keyBranchId] = branchId.orEmpty() }
    }

    suspend fun setLaunchMode(mode: AppLaunchMode) {
        context.mizanDataStore.edit { it[keyLaunchMode] = mode.value }
    }

    suspend fun setMerchantSimpleMode(enabled: Boolean) {
        context.mizanDataStore.edit { it[keyMerchantSimpleMode] = enabled }
    }

    suspend fun setMakerCheckerEnabled(enabled: Boolean) {
        context.mizanDataStore.edit { it[keyMakerChecker] = enabled }
    }

    suspend fun setArabic(isArabic: Boolean) {
        context.mizanDataStore.edit { it[keyIsArabic] = isArabic }
    }

    suspend fun setDarkTheme(isDark: Boolean) {
        context.mizanDataStore.edit { it[keyIsDarkTheme] = isDark }
    }

    suspend fun incrementLocalOpCount() {
        context.mizanDataStore.edit { prefs ->
            val current = prefs[keyLocalOpsCount] ?: 0
            prefs[keyLocalOpsCount] = current + 1
        }
    }

    suspend fun dismissLocalProtectionReminder() {
        context.mizanDataStore.edit { prefs ->
            val current = prefs[keyLocalOpsCount] ?: 0
            prefs[keyLastReminderDismissedAtOps] = current
        }
    }

    suspend fun markBackupCompletedNow(target: String = "device") {
        context.mizanDataStore.edit { prefs ->
            prefs[keyLastBackupEpochMs] = System.currentTimeMillis()
            prefs[keyLastBackupTarget] = target
            val current = prefs[keyLocalOpsCount] ?: 0
            prefs[keyLastReminderDismissedAtOps] = current
        }
    }

    suspend fun dismissGuideBanner() {
        context.mizanDataStore.edit { it[keyDismissedGuideBanner] = true }
    }

    /**
     * Stores only the non-secret backend REST base URL (never stores Firebase ID tokens or credentials).
     * Blank value fails closed per CON-06.
     */
    suspend fun setBackendBaseUrl(url: String) {
        val clean = url.trim().trimEnd('/')
        context.mizanDataStore.edit { it[keyBackendBaseUrl] = clean }
    }
}
