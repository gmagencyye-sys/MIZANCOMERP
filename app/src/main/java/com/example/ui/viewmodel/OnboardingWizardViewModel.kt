package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.prefs.AppLaunchMode
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.ExtraCurrencySpec
import com.example.data.repository.ProvisionedCompanyResult
import com.example.data.seed.MizanDemoSeeder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class CurrencyPreset(
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val symbol: String,
    val minorScale: Int,
    val defaultCountry: String
)

val MIZAN_CURRENCY_PRESETS = listOf(
    CurrencyPreset("YER", "الريال اليمني", "Yemeni Rial", "ر.ي", 2, "YE"),
    CurrencyPreset("SAR", "الريال السعودي", "Saudi Riyal", "ر.س", 2, "SA"),
    CurrencyPreset("USD", "الدولار الأمريكي", "US Dollar", "$", 2, "US"),
    CurrencyPreset("AED", "الدرهم الإماراتي", "UAE Dirham", "د.إ", 2, "AE"),
    CurrencyPreset("EGP", "الجنيه المصري", "Egyptian Pound", "ج.م", 2, "EG"),
    CurrencyPreset("KWD", "الدينار الكويتي", "Kuwaiti Dinar", "د.ك", 3, "KW"),
    CurrencyPreset("JOD", "الدينار الأردني", "Jordanian Dinar", "د.أ", 3, "JO")
)

data class CompanyWizardState(
    val step: Int = 1, // 1 = Mandatory basics, 2 = Optional profile & extra currencies
    val ownerFullName: String = "",
    val ownerUsernameOrPhone: String = "",
    val ownerPin: String = "",
    val confirmPin: String = "",
    val legalNameAr: String = "",
    val legalNameEn: String = "",
    val countryCode: String = "",
    val baseCurrencyCode: String = "",
    val baseCurrencyNameAr: String = "",
    val baseCurrencyNameEn: String = "",
    val baseCurrencySymbol: String = "",
    val minorUnitScale: Int = 2,
    val businessSize: BusinessSizeProfile = BusinessSizeProfile.SHOP,
    val selectedModules: Set<String> = BusinessSizeProfile.SHOP.defaultModulesCsv.split(",").toSet(),
    // Step 2 (Skippable optional)
    val taxNumber: String = "",
    val commercialReg: String = "",
    val phone: String = "",
    val address: String = "",
    val defaultTaxPercent: Int = 0,
    val addSarCurrency: Boolean = false,
    val addUsdCurrency: Boolean = false,
    val isSubmitting: Boolean = false,
    val errorMessage: String? = null
)

class OnboardingWizardViewModel(
    private val provisioningRepo: CompanyProvisioningRepository,
    private val demoSeeder: MizanDemoSeeder,
    private val preferences: MizanPreferences,
    private val db: MizanDatabase
) : ViewModel() {

    private val _wizardState = MutableStateFlow(CompanyWizardState())
    val wizardState: StateFlow<CompanyWizardState> = _wizardState.asStateFlow()

    fun resetWizard(prefillOwnerName: String = "", prefillPin: String = "") {
        _wizardState.value = CompanyWizardState(
            ownerFullName = prefillOwnerName,
            ownerPin = prefillPin,
            confirmPin = prefillPin
        )
    }

    fun updateOwnerName(v: String) = _wizardState.update { it.copy(ownerFullName = v, errorMessage = null) }
    fun updateOwnerUsernameOrPhone(v: String) = _wizardState.update { it.copy(ownerUsernameOrPhone = v.take(40), errorMessage = null) }
    fun updateOwnerPin(v: String) = _wizardState.update { it.copy(ownerPin = v.take(24), errorMessage = null) }
    fun updateConfirmPin(v: String) = _wizardState.update { it.copy(confirmPin = v.take(24), errorMessage = null) }
    fun updateLegalNameAr(v: String) = _wizardState.update { it.copy(legalNameAr = v, errorMessage = null) }
    fun updateLegalNameEn(v: String) = _wizardState.update { it.copy(legalNameEn = v, errorMessage = null) }
    fun updateCountry(v: String) = _wizardState.update { it.copy(countryCode = v, errorMessage = null) }

    fun selectCurrencyPreset(preset: CurrencyPreset) {
        _wizardState.update {
            it.copy(
                baseCurrencyCode = preset.code,
                baseCurrencyNameAr = preset.nameAr,
                baseCurrencyNameEn = preset.nameEn,
                baseCurrencySymbol = preset.symbol,
                minorUnitScale = preset.minorScale,
                countryCode = preset.defaultCountry,
                errorMessage = null
            )
        }
    }

    fun updateCustomCurrency(code: String, scale: Int) {
        _wizardState.update {
            it.copy(
                baseCurrencyCode = code.uppercase().take(5),
                baseCurrencyNameAr = code.uppercase().take(5),
                baseCurrencyNameEn = code.uppercase().take(5),
                baseCurrencySymbol = code.uppercase().take(5),
                minorUnitScale = scale.coerceIn(0, 4),
                errorMessage = null
            )
        }
    }

    fun selectBusinessSize(size: BusinessSizeProfile) {
        _wizardState.update {
            it.copy(
                businessSize = size,
                selectedModules = size.defaultModulesCsv.split(",").filter { m -> m.isNotBlank() }.toSet(),
                errorMessage = null
            )
        }
    }

    fun toggleCustomModule(moduleKey: String) {
        _wizardState.update { state ->
            val updated = state.selectedModules.toMutableSet()
            if (updated.contains(moduleKey)) updated.remove(moduleKey) else updated.add(moduleKey)
            state.copy(selectedModules = updated)
        }
    }

    fun updateTaxNumber(v: String) = _wizardState.update { it.copy(taxNumber = v) }
    fun updateCommercialReg(v: String) = _wizardState.update { it.copy(commercialReg = v) }
    fun updatePhone(v: String) = _wizardState.update { it.copy(phone = v) }
    fun updateAddress(v: String) = _wizardState.update { it.copy(address = v) }
    fun updateDefaultTaxPercent(pct: Int) = _wizardState.update { it.copy(defaultTaxPercent = pct.coerceIn(0, 30)) }
    fun toggleAddSar(enabled: Boolean) = _wizardState.update { it.copy(addSarCurrency = enabled) }
    fun toggleAddUsd(enabled: Boolean) = _wizardState.update { it.copy(addUsdCurrency = enabled) }

    fun goToStep2(requirePin: Boolean) {
        val s = _wizardState.value
        val error = validateStep1(s, requirePin)
        if (error != null) {
            _wizardState.update { it.copy(errorMessage = error) }
            return
        }
        _wizardState.update { it.copy(step = 2, errorMessage = null) }
    }

    fun backToStep1() {
        _wizardState.update { it.copy(step = 1, errorMessage = null) }
    }

    private fun validateStep1(s: CompanyWizardState, requirePin: Boolean): String? {
        if (s.ownerFullName.trim().length < 2) return "يرجى إدخال اسمك الكامل"
        if (s.legalNameAr.trim().length < 2) return "يرجى إدخال اسم المنشأة أو النشاط"
        if (s.baseCurrencyCode.trim().length < 3) return "يرجى اختيار عملة الأساس"
        if (requirePin) {
            if (s.ownerPin.length < 4) return "يرجى إدخال رمز دخول من 4 أرقام على الأقل"
            if (s.ownerPin != s.confirmPin) return "رمز الدخول غير متطابق مع التأكيد"
        }
        return null
    }

    fun submitBlankCompany(
        targetLaunchMode: AppLaunchMode,
        requirePin: Boolean,
        cloudWorkspaceId: String? = null,
        onCreated: (ProvisionedCompanyResult) -> Unit
    ) {
        val s = _wizardState.value
        val error = validateStep1(s, requirePin)
        if (error != null) {
            _wizardState.update { it.copy(step = 1, errorMessage = error) }
            return
        }
        viewModelScope.launch {
            _wizardState.update { it.copy(isSubmitting = true, errorMessage = null) }
            try {
                val devicePrefix = preferences.ensureDevicePrefix()
                preferences.ensureDeviceAccountId()
                val effectivePin = s.ownerPin.trim()
                if (targetLaunchMode == AppLaunchMode.LOCAL && requirePin) {
                    require(effectivePin.length >= 4) { "يرجى إدخال رمز دخول من 4 أرقام على الأقل" }
                    provisioningRepo.createOrUpdateLocalAccount(
                        fullName = s.ownerFullName,
                        pin = effectivePin,
                        usernameOrPhone = s.ownerUsernameOrPhone.ifBlank { s.phone }
                    )
                }
                val extras = buildList {
                    if (s.addSarCurrency && s.baseCurrencyCode != "SAR") {
                        add(ExtraCurrencySpec("SAR", "الريال السعودي", "Saudi Riyal", "ر.س", 2, "1.000000"))
                    }
                    if (s.addUsdCurrency && s.baseCurrencyCode != "USD") {
                        add(ExtraCurrencySpec("USD", "الدولار الأمريكي", "US Dollar", "$", 2, "1.000000"))
                    }
                }
                val modulesCsv = if (s.businessSize == BusinessSizeProfile.CUSTOM) {
                    (s.selectedModules + "reports").joinToString(",")
                } else {
                    s.businessSize.defaultModulesCsv
                }
                val result = provisioningRepo.createBlankCompany(
                    CreateBlankCompanyCommand(
                        ownerFullName = s.ownerFullName.trim(),
                        ownerPin = effectivePin,
                        legalNameAr = s.legalNameAr.trim(),
                        legalNameEn = s.legalNameEn.trim().ifBlank { s.legalNameAr.trim() },
                        countryCode = s.countryCode,
                        baseCurrencyCode = s.baseCurrencyCode,
                        baseCurrencyNameAr = s.baseCurrencyNameAr,
                        baseCurrencyNameEn = s.baseCurrencyNameEn,
                        baseCurrencySymbol = s.baseCurrencySymbol,
                        minorUnitScale = s.minorUnitScale,
                        businessSize = s.businessSize,
                        customModulesCsv = modulesCsv,
                        taxNumber = s.taxNumber.trim(),
                        commercialReg = s.commercialReg.trim(),
                        phone = s.phone.trim(),
                        address = s.address.trim(),
                        defaultTaxBps = s.defaultTaxPercent * 100,
                        extraCurrencies = extras,
                        devicePrefix = devicePrefix,
                        cloudWorkspaceId = cloudWorkspaceId
                    )
                )
                preferences.setLaunchMode(targetLaunchMode)
                preferences.setActiveCompany(result.company.id)
                preferences.setActiveUser(result.ownerUser.id)
                preferences.setMerchantSimpleMode(s.businessSize.defaultSimpleMode)
                _wizardState.update { it.copy(isSubmitting = false) }
                onCreated(result)
            } catch (e: Exception) {
                _wizardState.update {
                    it.copy(
                        isSubmitting = false,
                        errorMessage = e.message ?: "تعذّر إنشاء المنشأة، يرجى المحاولة مرة أخرى"
                    )
                }
            }
        }
    }

    fun startIsolatedDemoMode(onReady: () -> Unit) {
        viewModelScope.launch {
            _wizardState.update { it.copy(isSubmitting = true, errorMessage = null) }
            try {
                val demoCompanyId = demoSeeder.ensureDemoSeeded()
                val users = db.enterpriseDao().getLocalUsers(demoCompanyId)
                val ownerId = users.firstOrNull { it.role == "owner" }?.id
                    ?: users.firstOrNull()?.id
                    ?: ""
                preferences.setLaunchMode(AppLaunchMode.DEMO)
                preferences.setActiveCompany(demoCompanyId)
                if (ownerId.isNotBlank()) preferences.setActiveUser(ownerId)
                preferences.setMerchantSimpleMode(true)
                _wizardState.update { it.copy(isSubmitting = false) }
                onReady()
            } catch (e: Exception) {
                _wizardState.update {
                    it.copy(isSubmitting = false, errorMessage = e.message ?: "تعذّر تجهيز البيئة التجريبية")
                }
            }
        }
    }

    fun resetDemoSandbox(onReady: () -> Unit) {
        viewModelScope.launch {
            _wizardState.update { it.copy(isSubmitting = true, errorMessage = null) }
            try {
                val freshId = demoSeeder.resetDemoEnvironment()
                val ownerId = db.enterpriseDao().getLocalUsers(freshId).firstOrNull()?.id ?: ""
                preferences.setLaunchMode(AppLaunchMode.DEMO)
                preferences.setActiveCompany(freshId)
                if (ownerId.isNotBlank()) preferences.setActiveUser(ownerId)
                _wizardState.update { it.copy(isSubmitting = false) }
                onReady()
            } catch (e: Exception) {
                _wizardState.update {
                    it.copy(isSubmitting = false, errorMessage = e.message ?: "تعذّر تصفير البيانات التجريبية")
                }
            }
        }
    }

    class Factory(
        private val provisioningRepo: CompanyProvisioningRepository,
        private val demoSeeder: MizanDemoSeeder,
        private val preferences: MizanPreferences,
        private val db: MizanDatabase
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return OnboardingWizardViewModel(provisioningRepo, demoSeeder, preferences, db) as T
        }
    }
}
