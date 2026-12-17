package com.example.domain.printing

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.example.data.local.entity.PrinterProfileEntity
import com.example.domain.money.LedgerConstraintException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID

data class PairedBluetoothDeviceInfo(
    val name: String,
    val address: String
)

data class ConnectedUsbPrinterInfo(
    val deviceName: String,
    val productName: String,
    val vendorId: Int,
    val productId: Int
)

/**
 * Multi-transport thermal printer dispatcher supporting:
 *  - Bluetooth Classic SPP (`00001101-0000-1000-8000-00805F9B34FB`)
 *  - TCP/IP LAN RAW Socket (default port 9100)
 *  - USB OTG Bulk-Out Transfer (Printer class `0x07` or matched Vendor/Product ID)
 */
object ThermalPrinterTransport {

    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private const val BT_CHUNK_BYTES = 1024
    private const val TCP_CONNECT_TIMEOUT_MS = 5000
    private const val USB_TRANSFER_TIMEOUT_MS = 5000

    fun hasBluetoothConnectPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @SuppressLint("MissingPermission")
    fun listPairedBluetoothDevices(context: Context): List<PairedBluetoothDeviceInfo> {
        if (!hasBluetoothConnectPermission(context)) return emptyList()
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return emptyList()
        val adapter = manager.adapter ?: return emptyList()
        if (!adapter.isEnabled) return emptyList()
        return runCatching {
            adapter.bondedDevices.orEmpty()
                .map { PairedBluetoothDeviceInfo(name = it.name ?: it.address, address = it.address) }
                .sortedBy { it.name.lowercase() }
        }.getOrDefault(emptyList())
    }

    fun listConnectedUsbPrinters(context: Context): List<ConnectedUsbPrinterInfo> {
        val usbManager = context.getSystemService(Context.USB_SERVICE) as? UsbManager ?: return emptyList()
        return usbManager.deviceList.values.mapNotNull { dev ->
            var hasBulkOut = false
            for (i in 0 until dev.interfaceCount) {
                val intf = dev.getInterface(i)
                if (intf.interfaceClass == UsbConstants.USB_CLASS_PRINTER || intf.interfaceClass == UsbConstants.USB_CLASS_VENDOR_SPEC) {
                    for (e in 0 until intf.endpointCount) {
                        val ep = intf.getEndpoint(e)
                        if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.direction == UsbConstants.USB_DIR_OUT) {
                            hasBulkOut = true
                            break
                        }
                    }
                }
            }
            if (!hasBulkOut) null
            else ConnectedUsbPrinterInfo(
                deviceName = dev.deviceName,
                productName = dev.productName ?: "USB Printer (${dev.vendorId}:${dev.productId})",
                vendorId = dev.vendorId,
                productId = dev.productId
            )
        }
    }

    suspend fun sendRawBytes(
        context: Context,
        profile: PrinterProfileEntity,
        escPosBytes: ByteArray
    ): Unit = withContext(Dispatchers.IO) {
        when (profile.transportType.lowercase()) {
            "bluetooth" -> sendViaBluetoothSpp(context, profile.bluetoothAddress, escPosBytes)
            "tcp_lan" -> sendViaTcpLan(profile.tcpHost, profile.tcpPort, escPosBytes)
            "usb_otg" -> sendViaUsbOtg(context, profile.usbVendorId, profile.usbProductId, escPosBytes)
            else -> throw LedgerConstraintException("400_PRINTER_TRANSPORT", "منفذ الطباعة غير مدعوم: ${profile.transportType}")
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun sendViaBluetoothSpp(
        context: Context,
        macAddress: String,
        bytes: ByteArray
    ) {
        if (!hasBluetoothConnectPermission(context)) {
            throw LedgerConstraintException("403_BT_PERMISSION", "يرجى منح صلاحية البلوتوث (BLUETOOTH_CONNECT) للاتصال بالطابعة")
        }
        val cleanMac = macAddress.trim().uppercase()
        if (cleanMac.isBlank()) {
            throw LedgerConstraintException("400_BT_ADDRESS", "عنوان MAC لطابعة البلوتوث غير محدد")
        }
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            ?: throw LedgerConstraintException("503_BT_UNAVAILABLE", "البلوتوث غير متاح على هذا الجهاز")
        val adapter = manager.adapter
            ?: throw LedgerConstraintException("503_BT_UNAVAILABLE", "محوّل البلوتوث غير متاح")
        if (!adapter.isEnabled) {
            throw LedgerConstraintException("503_BT_DISABLED", "يرجى تفعيل البلوتوث في إعدادات الجهاز أولاً")
        }

        val device = try {
            adapter.getRemoteDevice(cleanMac)
        } catch (_: IllegalArgumentException) {
            throw LedgerConstraintException("400_BT_ADDRESS", "عنوان البلوتوث غير صالح: $cleanMac")
        }

        val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
        try {
            socket.connect()
            val out = socket.outputStream
            var offset = 0
            while (offset < bytes.size) {
                val len = minOf(BT_CHUNK_BYTES, bytes.size - offset)
                out.write(bytes, offset, len)
                out.flush()
                offset += len
                if (offset < bytes.size) delay(12L)
            }
            delay(180L) // Let printer buffer drain before closing RFCOMM socket
        } catch (e: Exception) {
            throw LedgerConstraintException("502_BT_PRINT", "تعذّر الإرسال لطابعة البلوتوث ($cleanMac): ${e.message}")
        } finally {
            runCatching { socket.close() }
        }
    }

    private fun sendViaTcpLan(host: String, port: Int, bytes: ByteArray) {
        val cleanHost = host.trim()
        val safePort = if (port in 1..65535) port else 9100
        if (cleanHost.isBlank()) {
            throw LedgerConstraintException("400_TCP_HOST", "عنوان IP لطابعة الشبكة غير محدد")
        }
        try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress(cleanHost, safePort), TCP_CONNECT_TIMEOUT_MS)
                socket.soTimeout = TCP_CONNECT_TIMEOUT_MS
                socket.getOutputStream().use { out ->
                    out.write(bytes)
                    out.flush()
                }
            }
        } catch (e: Exception) {
            throw LedgerConstraintException("502_TCP_PRINT", "تعذّر الاتصال بطابعة الشبكة ($cleanHost:$safePort): ${e.message}")
        }
    }

    private fun sendViaUsbOtg(
        context: Context,
        vendorId: Int,
        productId: Int,
        bytes: ByteArray
    ) {
        val usbManager = context.getSystemService(Context.USB_SERVICE) as? UsbManager
            ?: throw LedgerConstraintException("503_USB_UNAVAILABLE", "منفذ USB OTG غير متاح على هذا الجهاز")
        val targetDevice = usbManager.deviceList.values.firstOrNull { dev ->
            (vendorId > 0 && dev.vendorId == vendorId && (productId == 0 || dev.productId == productId)) ||
                (vendorId == 0 && hasPrinterInterface(dev))
        } ?: throw LedgerConstraintException("404_USB_PRINTER", "لم يتم العثور على طابعة USB OTG متصلة حالياً")

        if (!usbManager.hasPermission(targetDevice)) {
            throw LedgerConstraintException("403_USB_PERMISSION", "يرجى منح إذن الوصول لطابعة USB OTG من نافذة النظام")
        }

        val intf = (0 until targetDevice.interfaceCount)
            .map { targetDevice.getInterface(it) }
            .firstOrNull { it.interfaceClass == UsbConstants.USB_CLASS_PRINTER || it.interfaceClass == UsbConstants.USB_CLASS_VENDOR_SPEC }
            ?: throw LedgerConstraintException("400_USB_INTERFACE", "واجهة طابعة USB غير متوافقة")

        val outEndpoint = (0 until intf.endpointCount)
            .map { intf.getEndpoint(it) }
            .firstOrNull { it.type == UsbConstants.USB_ENDPOINT_XFER_BULK && it.direction == UsbConstants.USB_DIR_OUT }
            ?: throw LedgerConstraintException("400_USB_ENDPOINT", "لم يتم العثور على قناة إخراج USB Bulk-Out")

        val conn = usbManager.openDevice(targetDevice)
            ?: throw LedgerConstraintException("502_USB_OPEN", "تعذّر فتح اتصال USB مع الطابعة")

        try {
            if (!conn.claimInterface(intf, true)) {
                throw LedgerConstraintException("502_USB_CLAIM", "تعذّر حجز واجهة طابعة USB")
            }
            var offset = 0
            while (offset < bytes.size) {
                val len = minOf(4096, bytes.size - offset)
                val chunk = bytes.copyOfRange(offset, offset + len)
                val written = conn.bulkTransfer(outEndpoint, chunk, len, USB_TRANSFER_TIMEOUT_MS)
                if (written < 0) {
                    throw LedgerConstraintException("502_USB_WRITE", "فشل إرسال البيانات عبر USB OTG")
                }
                offset += len
            }
        } finally {
            runCatching { conn.releaseInterface(intf) }
            runCatching { conn.close() }
        }
    }

    private fun hasPrinterInterface(device: android.hardware.usb.UsbDevice): Boolean {
        for (i in 0 until device.interfaceCount) {
            if (device.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_PRINTER) return true
        }
        return false
    }
}
