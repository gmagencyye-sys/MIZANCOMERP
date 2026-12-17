package com.example.ui.screens

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bluetooth
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Router
import androidx.compose.material.icons.filled.Usb
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.printing.ThermalPrinterTransport
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.ThermalPrinterViewModel

@Composable
fun ThermalPrinterSettingsSheet(
    state: MizanUiState,
    strings: MizanStrings,
    printerViewModel: ThermalPrinterViewModel,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val profiles by printerViewModel.printerProfiles.collectAsStateWithLifecycle()
    val uiState by printerViewModel.uiState.collectAsStateWithLifecycle()

    var editingId by remember { mutableStateOf<String?>(null) }
    var name by remember { mutableStateOf(strings.pick("طابعة الكاشير الرئيسية", "Main POS Printer")) }
    var transportIdx by remember { mutableIntStateOf(0) } // 0=bluetooth, 1=tcp_lan, 2=usb_otg
    var paperIdx by remember { mutableIntStateOf(0) } // 0=80mm, 1=58mm, 2=50mm
    var btAddress by remember { mutableStateOf("") }
    var tcpHost by remember { mutableStateOf("192.168.1.100") }
    var tcpPortText by remember { mutableStateOf("9100") }
    var usbVendorText by remember { mutableStateOf("0") }
    var usbProductText by remember { mutableStateOf("0") }
    var useArabicRaster by remember { mutableStateOf(true) }
    var autoCut by remember { mutableStateOf(true) }
    var openDrawer by remember { mutableStateOf(false) }
    var copiesText by remember { mutableStateOf("1") }
    var headerText by remember { mutableStateOf("") }
    var footerText by remember { mutableStateOf(strings.pick("شكراً لتعاملكم معنا", "Thank you!")) }
    var isDefault by remember { mutableStateOf(true) }

    val btPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            printerViewModel.refreshHardwareDevices(context)
        }
    }

    LaunchedEffect(Unit) {
        printerViewModel.clearFeedback()
        printerViewModel.refreshHardwareDevices(context)
    }

    val transportCode = when (transportIdx) {
        1 -> "tcp_lan"
        2 -> "usb_otg"
        else -> "bluetooth"
    }
    val paperWidthMm = when (paperIdx) {
        1 -> 58
        2 -> 50
        else -> 80
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.96f)
                .padding(vertical = 16.dp),
            shape = RoundedCornerShape(22.dp),
            color = MaterialTheme.colorScheme.surface
        ) {
            Column(
                modifier = Modifier
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Print, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(
                            text = strings.pick("الطابعات الحرارية (ESC/POS عربي)", "Thermal Printers (Arabic ESC/POS)"),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                // Saved Profiles
                if (profiles.isNotEmpty()) {
                    Text(strings.pick("الطابعات المحفوظة", "Saved Printer Profiles"), fontWeight = FontWeight.SemiBold)
                    profiles.forEach { p ->
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)),
                            border = BorderStroke(
                                1.dp,
                                if (p.isDefault) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                            )
                        ) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = when (p.transportType) {
                                                "tcp_lan" -> Icons.Default.Router
                                                "usb_otg" -> Icons.Default.Usb
                                                else -> Icons.Default.Bluetooth
                                            },
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.primary,
                                            modifier = Modifier.size(18.dp)
                                        )
                                        Text(p.name, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        MizanStatusBadge("${p.paperWidthMm}mm", semantic.infoContainer, semantic.info)
                                        if (p.isDefault) {
                                            MizanStatusBadge(strings.pick("افتراضية", "Default"), semantic.positiveContainer, semantic.positive)
                                        }
                                    }
                                }
                                val endpointSummary = when (p.transportType) {
                                    "tcp_lan" -> "TCP/LAN ${p.tcpHost}:${p.tcpPort}"
                                    "usb_otg" -> "USB OTG (VID:${p.usbVendorId} PID:${p.usbProductId})"
                                    else -> "BT SPP ${p.bluetoothAddress.ifBlank { "-" }}"
                                }
                                Text(endpointSummary, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilledTonalButton(
                                        onClick = {
                                            val coName = state.activeCompany?.let { if (state.isArabic) it.legalNameAr else it.legalNameEn } ?: "Mizan ERP"
                                            printerViewModel.printTestPage(context, coName, p, state.isArabic)
                                        },
                                        enabled = !uiState.isBusy,
                                        modifier = Modifier.weight(1f).testTag("btn_printer_test_${p.id}")
                                    ) {
                                        Icon(Icons.Default.Print, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(4.dp))
                                        Text(strings.pick("طباعة تجريبية", "Test Print"))
                                    }
                                    OutlinedButton(
                                        onClick = {
                                            editingId = p.id
                                            name = p.name
                                            transportIdx = when (p.transportType) {
                                                "tcp_lan" -> 1
                                                "usb_otg" -> 2
                                                else -> 0
                                            }
                                            paperIdx = when (p.paperWidthMm) {
                                                58 -> 1
                                                50 -> 2
                                                else -> 0
                                            }
                                            btAddress = p.bluetoothAddress
                                            tcpHost = p.tcpHost
                                            tcpPortText = p.tcpPort.toString()
                                            usbVendorText = p.usbVendorId.toString()
                                            usbProductText = p.usbProductId.toString()
                                            useArabicRaster = p.useArabicRaster
                                            autoCut = p.autoCut
                                            openDrawer = p.openCashDrawer
                                            copiesText = p.copies.toString()
                                            headerText = p.headerText
                                            footerText = p.footerText
                                            isDefault = p.isDefault
                                        }
                                    ) { Text(strings.pick("تعديل", "Edit")) }
                                    IconButton(
                                        onClick = { printerViewModel.deleteProfile(state.activeCompanyId, p.id, state.activeActorId) }
                                    ) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف", "Delete"))
                                    }
                                }
                            }
                        }
                    }
                    HorizontalDivider()
                }

                // Add / Edit Form
                Text(
                    text = if (editingId == null) strings.pick("إضافة طابعة حرارية جديدة", "Add Thermal Printer")
                    else strings.pick("تعديل ملف الطابعة", "Edit Printer Profile"),
                    fontWeight = FontWeight.Bold
                )

                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(strings.pick("اسم الطابعة", "Printer Name")) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("printer_name_input")
                )

                // Transport Selector
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    listOf(
                        strings.pick("بلوتوث", "Bluetooth"),
                        strings.pick("شبكة 9100", "LAN 9100"),
                        strings.pick("USB OTG", "USB OTG")
                    ).forEachIndexed { idx, label ->
                        SegmentedButton(
                            selected = transportIdx == idx,
                            onClick = { transportIdx = idx },
                            shape = SegmentedButtonDefaults.itemShape(idx, 3)
                        ) { Text(label, maxLines = 1) }
                    }
                }

                // Paper Width Selector (80mm / 58mm / 50mm)
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    listOf("80mm", "58mm", "50mm").forEachIndexed { idx, label ->
                        SegmentedButton(
                            selected = paperIdx == idx,
                            onClick = { paperIdx = idx },
                            shape = SegmentedButtonDefaults.itemShape(idx, 3)
                        ) { Text(label, maxLines = 1) }
                    }
                }

                when (transportIdx) {
                    0 -> {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = btAddress,
                                onValueChange = { btAddress = it },
                                label = { Text(strings.pick("عنوان MAC للبلوتوث", "Bluetooth MAC Address")) },
                                placeholder = { Text("00:11:22:33:44:55") },
                                singleLine = true,
                                modifier = Modifier.weight(1f).testTag("printer_bt_mac_input")
                            )
                            FilledTonalButton(
                                onClick = {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !ThermalPrinterTransport.hasBluetoothConnectPermission(context)) {
                                        btPermissionLauncher.launch(Manifest.permission.BLUETOOTH_CONNECT)
                                    } else {
                                        printerViewModel.refreshHardwareDevices(context)
                                    }
                                },
                                modifier = Modifier.height(48.dp)
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = strings.pick("تحديث الأجهزة المقترنة", "Scan Paired BT"))
                            }
                        }
                        if (uiState.pairedBluetoothDevices.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(strings.pick("الأجهزة المقترنة المتاحة:", "Paired Bluetooth Devices:"), style = MaterialTheme.typography.labelMedium)
                                uiState.pairedBluetoothDevices.take(5).forEach { dev ->
                                    OutlinedButton(
                                        onClick = {
                                            btAddress = dev.address
                                            if (name.isBlank()) name = dev.name
                                        },
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Text("${dev.name} (${dev.address})", maxLines = 1)
                                    }
                                }
                            }
                        }
                    }
                    1 -> {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = tcpHost,
                                onValueChange = { tcpHost = it },
                                label = { Text(strings.pick("عنوان IP", "Printer IP")) },
                                singleLine = true,
                                modifier = Modifier.weight(1.4f).testTag("printer_tcp_host_input")
                            )
                            OutlinedTextField(
                                value = tcpPortText,
                                onValueChange = { tcpPortText = it },
                                label = { Text(strings.pick("المنفذ", "Port")) },
                                singleLine = true,
                                modifier = Modifier.weight(0.7f)
                            )
                        }
                    }
                    else -> {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = usbVendorText,
                                onValueChange = { usbVendorText = it },
                                label = { Text("Vendor ID (0=Auto)") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = usbProductText,
                                onValueChange = { usbProductText = it },
                                label = { Text("Product ID (0=Auto)") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        if (uiState.connectedUsbPrinters.isNotEmpty()) {
                            uiState.connectedUsbPrinters.forEach { dev ->
                                OutlinedButton(
                                    onClick = {
                                        usbVendorText = dev.vendorId.toString()
                                        usbProductText = dev.productId.toString()
                                        name = dev.productName
                                    },
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text("${dev.productName} (${dev.vendorId}:${dev.productId})")
                                }
                            }
                        }
                    }
                }

                // Toggles
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = useArabicRaster, onCheckedChange = { useArabicRaster = it })
                    Text(strings.pick("تصيير العربية كصورة Raster (موصى به)", "Arabic Bitmap Raster Mode (Recommended)"), style = MaterialTheme.typography.bodySmall)
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        Checkbox(checked = autoCut, onCheckedChange = { autoCut = it })
                        Text(strings.pick("قص تلقائي", "Auto Cut"), style = MaterialTheme.typography.bodySmall)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        Checkbox(checked = openDrawer, onCheckedChange = { openDrawer = it })
                        Text(strings.pick("فتح الدرج", "Cash Drawer"), style = MaterialTheme.typography.bodySmall)
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        Checkbox(checked = isDefault, onCheckedChange = { isDefault = it })
                        Text(strings.pick("تعيين كافتراضية", "Set Default"), style = MaterialTheme.typography.bodySmall)
                    }
                    OutlinedTextField(
                        value = copiesText,
                        onValueChange = { copiesText = it },
                        label = { Text(strings.pick("النسخ", "Copies")) },
                        singleLine = true,
                        modifier = Modifier.width(100.dp)
                    )
                }

                OutlinedTextField(
                    value = headerText,
                    onValueChange = { headerText = it },
                    label = { Text(strings.pick("ترويسة الإيصال (اختياري)", "Receipt Header (optional)")) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = footerText,
                    onValueChange = { footerText = it },
                    label = { Text(strings.pick("تذييل الإيصال", "Receipt Footer")) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                uiState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }

                Button(
                    onClick = {
                        printerViewModel.saveProfile(
                            companyId = state.activeCompanyId,
                            existingId = editingId,
                            name = name,
                            transportType = transportCode,
                            paperWidthMm = paperWidthMm,
                            bluetoothAddress = btAddress,
                            tcpHost = tcpHost,
                            tcpPort = tcpPortText.toIntOrNull() ?: 9100,
                            usbVendorId = usbVendorText.toIntOrNull() ?: 0,
                            usbProductId = usbProductText.toIntOrNull() ?: 0,
                            useArabicRaster = useArabicRaster,
                            autoCut = autoCut,
                            openCashDrawer = openDrawer,
                            copies = copiesText.toIntOrNull() ?: 1,
                            headerText = headerText,
                            footerText = footerText,
                            isDefault = isDefault,
                            actorUserId = state.activeActorId
                        ) {
                            editingId = null
                        }
                    },
                    enabled = name.isNotBlank() && !uiState.isBusy,
                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("btn_save_printer_profile")
                ) {
                    Text(strings.pick("حفظ ملف الطابعة", "Save Printer Profile"))
                }
            }
        }
    }
}
