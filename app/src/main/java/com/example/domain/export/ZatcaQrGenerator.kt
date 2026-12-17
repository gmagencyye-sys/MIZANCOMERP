package com.example.domain.export

import android.graphics.Bitmap
import android.graphics.Color
import com.example.domain.money.MoneyEngine
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.Base64

/**
 * ZATCA Phase-1 E-Invoice TLV (Tag-Length-Value) Base64 encoder & ZXing QR Bitmap generator.
 * Pure integer minor-unit formatting — zero Float/Double arithmetic.
 *
 * Strictly scoped to Saudi Arabia (`country == "SA"`) using real UTC ISO-8601 timestamps.
 * (ZATCA Phase-2 CSID/XML clearance requires external live API integration and is outside `$0` Phase-1 scope.)
 */
object ZatcaQrGenerator {

    fun isEligibleForZatcaPhase1(countryCode: String?): Boolean =
        countryCode?.trim()?.equals("SA", ignoreCase = true) == true

    /**
     * Resolves a real UTC ISO-8601 timestamp (`yyyy-MM-ddTHH:mm:ssZ`) from [createdAtIso],
     * falling back to current UTC [Instant] — never fabricating a static `T12:00:00Z` noon timestamp.
     */
    fun resolveUtcTimestampIso(
        createdAtIso: String?,
        nowProvider: () -> Instant = { Instant.now() }
    ): String {
        val parsed = createdAtIso?.trim()?.takeIf { it.isNotBlank() }?.let { raw ->
            runCatching { Instant.parse(raw) }.getOrNull()
        }
        return (parsed ?: nowProvider()).truncatedTo(ChronoUnit.SECONDS).toString()
    }

    /**
     * Country-gated ZATCA Phase-1 TLV encoder: returns `null` when [countryCode] is not `"SA"`.
     */
    fun encodeTlvBase64ForCountry(
        countryCode: String?,
        sellerName: String,
        vatNumber: String,
        createdAtIso: String?,
        invoiceTotalMinor: Long,
        vatTotalMinor: Long,
        minorUnitScale: Int = 2,
        nowProvider: () -> Instant = { Instant.now() }
    ): String? {
        if (!isEligibleForZatcaPhase1(countryCode)) return null
        val utcTimestamp = resolveUtcTimestampIso(createdAtIso, nowProvider)
        return encodeTlvBase64(
            sellerName = sellerName,
            vatNumber = vatNumber,
            timestampIso = utcTimestamp,
            invoiceTotalMinor = invoiceTotalMinor,
            vatTotalMinor = vatTotalMinor,
            minorUnitScale = minorUnitScale
        )
    }

    fun encodeTlvBase64(
        sellerName: String,
        vatNumber: String,
        timestampIso: String,
        invoiceTotalMinor: Long,
        vatTotalMinor: Long,
        minorUnitScale: Int = 2
    ): String {
        val totalStr = formatPlainDecimal(invoiceTotalMinor, minorUnitScale)
        val vatStr = formatPlainDecimal(vatTotalMinor, minorUnitScale)

        val baos = ByteArrayOutputStream()
        writeTlvField(baos, 1, sellerName.ifBlank { "Mizan Business" })
        writeTlvField(baos, 2, vatNumber.ifBlank { "000000000000000" })
        writeTlvField(baos, 3, timestampIso)
        writeTlvField(baos, 4, totalStr)
        writeTlvField(baos, 5, vatStr)
        return Base64.getEncoder().encodeToString(baos.toByteArray())
    }

    internal fun formatPlainDecimal(amountMinor: Long, minorUnitScale: Int): String {
        return MoneyEngine.formatMinor(
            amountMinor = amountMinor,
            minorUnitScale = minorUnitScale,
            displayScale = minorUnitScale,
            currencyCode = null
        ).replace(",", "")
    }

    private fun writeTlvField(out: ByteArrayOutputStream, tag: Int, value: String) {
        val bytes = value.toByteArray(StandardCharsets.UTF_8)
        val trimmed = if (bytes.size > 255) bytes.copyOf(255) else bytes
        out.write(tag and 0xFF)
        out.write(trimmed.size and 0xFF)
        out.write(trimmed)
    }

    fun generateQrBitmap(content: String, sizePx: Int = 180): Bitmap? {
        return try {
            val hints = mapOf(
                EncodeHintType.CHARACTER_SET to "UTF-8",
                EncodeHintType.MARGIN to 1
            )
            val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
            val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
            val pixels = IntArray(sizePx * sizePx)
            for (y in 0 until sizePx) {
                val offset = y * sizePx
                for (x in 0 until sizePx) {
                    pixels[offset + x] = if (matrix.get(x, y)) Color.BLACK else Color.WHITE
                }
            }
            bitmap.setPixels(pixels, 0, sizePx, 0, 0, sizePx, sizePx)
            bitmap
        } catch (_: Exception) {
            null
        }
    }
}
