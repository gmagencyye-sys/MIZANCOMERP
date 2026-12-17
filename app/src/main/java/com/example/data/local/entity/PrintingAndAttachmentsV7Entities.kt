package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Saved thermal printer profile supporting Bluetooth Classic SPP, TCP/IP LAN (port 9100),
 * and USB OTG bulk transfer across 80mm (576px), 58mm (384px), and 50mm (320px) paper rolls.
 */
@Entity(
    tableName = "printer_profiles",
    indices = [
        Index(name = "idx_printer_profiles_company", value = ["companyId"])
    ]
)
data class PrinterProfileEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val name: String,
    val transportType: String, // bluetooth | tcp_lan | usb_otg
    val paperWidthMm: Int = 80, // 80 | 58 | 50
    val bluetoothAddress: String = "",
    val tcpHost: String = "",
    val tcpPort: Int = 9100,
    val usbVendorId: Int = 0,
    val usbProductId: Int = 0,
    val useArabicRaster: Boolean = true,
    val autoCut: Boolean = true,
    val openCashDrawer: Boolean = false,
    val copies: Int = 1,
    val headerText: String = "",
    val footerText: String = "",
    val isDefault: Boolean = false,
    val createdAt: String,
    val updatedAt: String
)

/**
 * Zero-cost ($0) local document attachment metadata stored on device under
 * `filesDir/mizan_attachments/<companyId>/` and bundled inside encrypted `.mizanbak` archives.
 */
@Entity(
    tableName = "document_attachments",
    indices = [
        Index(name = "idx_doc_attachments_entity", value = ["companyId", "entityType", "entityId"]),
        Index(name = "idx_doc_attachments_company", value = ["companyId"])
    ]
)
data class DocumentAttachmentEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val entityType: String, // invoice | voucher | journal_entry | party | stock_count_session
    val entityId: String,
    val fileName: String,
    val mimeType: String,
    val relativePath: String,
    val sizeBytes: Long,
    val sha256Hex: String,
    val caption: String = "",
    val createdBy: String = "owner",
    val createdAt: String
)
