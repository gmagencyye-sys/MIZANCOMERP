package com.example.ui.viewmodel

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.data.repository.ThermalPrinterRepository
import com.example.domain.printing.ConnectedUsbPrinterInfo
import com.example.domain.printing.PairedBluetoothDeviceInfo
import com.example.domain.printing.ThermalPrinterTransport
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

data class ThermalPrinterUiState(
    val isBusy: Boolean = false,
    val pairedBluetoothDevices: List<PairedBluetoothDeviceInfo> = emptyList(),
    val connectedUsbPrinters: List<ConnectedUsbPrinterInfo> = emptyList(),
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class ThermalPrinterViewModel(
    private val repository: ThermalPrinterRepository
) : ViewModel() {

    private val companyIdFlow = MutableStateFlow("")
    private val _uiState = MutableStateFlow(ThermalPrinterUiState())
    val uiState: StateFlow<ThermalPrinterUiState> = _uiState.asStateFlow()

    val printerProfiles: StateFlow<List<PrinterProfileEntity>> = companyIdFlow
        .flatMapLatest { cid -> if (cid.isBlank()) flowOf(emptyList()) else repository.observePrinterProfiles(cid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    fun bindCompany(companyId: String) {
        if (companyIdFlow.value != companyId) {
            companyIdFlow.value = companyId
        }
    }

    fun clearFeedback() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null) }
    }

    fun refreshHardwareDevices(context: Context) {
        val bt = ThermalPrinterTransport.listPairedBluetoothDevices(context)
        val usb = ThermalPrinterTransport.listConnectedUsbPrinters(context)
        _uiState.update { it.copy(pairedBluetoothDevices = bt, connectedUsbPrinters = usb) }
    }

    fun saveProfile(
        companyId: String,
        existingId: String?,
        name: String,
        transportType: String,
        paperWidthMm: Int,
        bluetoothAddress: String,
        tcpHost: String,
        tcpPort: Int,
        usbVendorId: Int,
        usbProductId: Int,
        useArabicRaster: Boolean,
        autoCut: Boolean,
        openCashDrawer: Boolean,
        copies: Int,
        headerText: String,
        footerText: String,
        isDefault: Boolean,
        actorUserId: String,
        onSaved: () -> Unit = {}
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching {
                repository.savePrinterProfile(
                    companyId = companyId,
                    existingId = existingId,
                    name = name,
                    transportType = transportType,
                    paperWidthMm = paperWidthMm,
                    bluetoothAddress = bluetoothAddress,
                    tcpHost = tcpHost,
                    tcpPort = tcpPort,
                    usbVendorId = usbVendorId,
                    usbProductId = usbProductId,
                    useArabicRaster = useArabicRaster,
                    autoCut = autoCut,
                    openCashDrawer = openCashDrawer,
                    copies = copies,
                    headerText = headerText,
                    footerText = footerText,
                    isDefault = isDefault,
                    actorUserId = actorUserId
                )
            }.onSuccess { saved ->
                _uiState.update { it.copy(isBusy = false, statusMessage = "تم حفظ ملف الطابعة «${saved.name}» بنجاح") }
                onSaved()
            }.onFailure { e ->
                _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذّر حفظ ملف الطابعة") }
            }
        }
    }

    fun deleteProfile(companyId: String, profileId: String, actorUserId: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null) }
            runCatching { repository.deletePrinterProfile(companyId, profileId, actorUserId) }
                .onSuccess { _uiState.update { it.copy(isBusy = false, statusMessage = "تم حذف الطابعة") } }
                .onFailure { e -> _uiState.update { it.copy(isBusy = false, errorMessage = e.message) } }
        }
    }

    fun printTestPage(context: Context, companyName: String, profile: PrinterProfileEntity, isArabic: Boolean) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching { repository.printTestPage(context, companyName, profile, isArabic) }
                .onSuccess { _uiState.update { it.copy(isBusy = false, statusMessage = "تم إرسال صفحة الاختبار إلى «${profile.name}»") } }
                .onFailure { e -> _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "فشلت الطباعة التجريبية") } }
        }
    }

    fun printInvoiceOrReceipt(
        context: Context,
        company: CompanyEntity,
        invoice: InvoiceEntity,
        lines: List<InvoiceLineEntity>,
        scale: Int,
        displayScale: Int,
        cashierOrPartyName: String,
        sessionNumber: String? = null,
        isArabic: Boolean = true,
        isReprint: Boolean = false,
        onResult: (Boolean, String) -> Unit = { _, _ -> }
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching {
                repository.printInvoiceOrReceipt(
                    context = context,
                    company = company,
                    invoice = invoice,
                    lines = lines,
                    scale = scale,
                    displayScale = displayScale,
                    cashierOrPartyName = cashierOrPartyName,
                    sessionNumber = sessionNumber,
                    isArabic = isArabic,
                    isReprint = isReprint
                )
            }.onSuccess {
                val msg = if (isArabic) "تمت الطباعة الحرارية بنجاح (${invoice.invoiceNumber})" else "Thermal receipt printed (${invoice.invoiceNumber})"
                _uiState.update { it.copy(isBusy = false, statusMessage = msg) }
                onResult(true, msg)
            }.onFailure { e ->
                val msg = e.message ?: "تعذّرت الطباعة الحرارية"
                _uiState.update { it.copy(isBusy = false, errorMessage = msg) }
                onResult(false, msg)
            }
        }
    }

    fun printVoucher(
        context: Context,
        company: CompanyEntity,
        voucher: VoucherEntity,
        lines: List<VoucherLineEntity>,
        scale: Int,
        displayScale: Int,
        treasuryName: String,
        partyName: String?,
        isArabic: Boolean = true,
        isReprint: Boolean = false
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusMessage = null, errorMessage = null) }
            runCatching {
                repository.printVoucher(
                    context = context,
                    company = company,
                    voucher = voucher,
                    lines = lines,
                    scale = scale,
                    displayScale = displayScale,
                    treasuryName = treasuryName,
                    partyName = partyName,
                    isArabic = isArabic,
                    isReprint = isReprint
                )
            }.onSuccess {
                _uiState.update { it.copy(isBusy = false, statusMessage = "تمت طباعة السند حرارياً (${voucher.voucherNumber})") }
            }.onFailure { e ->
                _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذّرت طباعة السند") }
            }
        }
    }

    class Factory(private val repository: ThermalPrinterRepository) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ThermalPrinterViewModel(repository) as T
    }
}
