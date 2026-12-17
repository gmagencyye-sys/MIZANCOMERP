package com.example.domain.printing

import java.io.ByteArrayOutputStream

/**
 * Supported thermal paper roll widths at standard 203 DPI (8 dots/mm).
 */
enum class ThermalPaperWidth(
    val widthMm: Int,
    val printableDots: Int,
    val charsPerLine: Int
) {
    MM_80(80, 576, 48),
    MM_58(58, 384, 32),
    MM_50(50, 320, 26);

    val bytesPerRow: Int get() = printableDots / 8

    companion object {
        fun fromMm(mm: Int): ThermalPaperWidth = when {
            mm <= 52 -> MM_50
            mm <= 64 -> MM_58
            else -> MM_80
        }
    }
}

/**
 * Pure Kotlin ESC/POS binary protocol encoder (JVM-testable with zero Android dependencies).
 *
 * Encodes 1-bit monochrome raster grids (Arabic/RTL receipts, invoices, vouchers, ZATCA QR)
 * into chunked `GS v 0` commands (`0x1D 0x76 0x30 0x00 xL xH yL yH ...`) so portable
 * 50mm/58mm/80mm Bluetooth, LAN (TCP 9100), and USB OTG printers print sharp Arabic text
 * regardless of printer codepage firmware.
 */
object EscPosRasterEncoder {

    private const val MAX_BAND_HEIGHT_ROWS = 256

    val CMD_INIT: ByteArray = byteArrayOf(0x1B, 0x40) // ESC @
    val CMD_ALIGN_CENTER: ByteArray = byteArrayOf(0x1B, 0x61, 0x01) // ESC a 1
    val CMD_FEED_4_LINES: ByteArray = byteArrayOf(0x1B, 0x64, 0x04) // ESC d 4
    val CMD_PARTIAL_CUT: ByteArray = byteArrayOf(0x1D, 0x56, 0x42, 0x00) // GS V 66 0
    val CMD_OPEN_CASH_DRAWER: ByteArray = byteArrayOf(0x1B, 0x70, 0x00, 0x19, 0xFA.toByte()) // ESC p 0 25 250

    /**
     * Converts a monochrome pixel array (`true` = black dot, `false` = white) of dimensions
     * `[width] x [height]` into chunked ESC/POS `GS v 0` raster commands.
     */
    fun encodeMonochromeRaster(
        blackPixels: BooleanArray,
        width: Int,
        height: Int
    ): ByteArray {
        require(width > 0 && height > 0) { "Raster dimensions must be strictly positive." }
        require(blackPixels.size >= width * height) { "Pixel buffer smaller than width * height." }

        val bytesPerRow = (width + 7) / 8
        val xL = (bytesPerRow and 0xFF).toByte()
        val xH = ((bytesPerRow shr 8) and 0xFF).toByte()

        val out = ByteArrayOutputStream(height * bytesPerRow + 64)
        var yStart = 0
        while (yStart < height) {
            val bandHeight = minOf(MAX_BAND_HEIGHT_ROWS, height - yStart)
            val yL = (bandHeight and 0xFF).toByte()
            val yH = ((bandHeight shr 8) and 0xFF).toByte()

            // GS v 0 m xL xH yL yH (m = 0 normal density)
            out.write(0x1D)
            out.write(0x76)
            out.write(0x30)
            out.write(0x00)
            out.write(xL.toInt() and 0xFF)
            out.write(xH.toInt() and 0xFF)
            out.write(yL.toInt() and 0xFF)
            out.write(yH.toInt() and 0xFF)

            for (rowOffset in 0 until bandHeight) {
                val y = yStart + rowOffset
                val rowBase = y * width
                for (byteIdx in 0 until bytesPerRow) {
                    var packed = 0
                    val xBase = byteIdx * 8
                    for (bit in 0 until 8) {
                        val x = xBase + bit
                        if (x < width && blackPixels[rowBase + x]) {
                            packed = packed or (1 shl (7 - bit))
                        }
                    }
                    out.write(packed)
                }
            }
            yStart += bandHeight
        }
        return out.toByteArray()
    }

    /**
     * Wraps a raster payload (or plain text payload) with ESC/POS initialization,
     * optional cash drawer pulse, copy count repetition, paper feed, and auto-cut.
     */
    fun buildEscPosJob(
        payload: ByteArray,
        copies: Int = 1,
        autoCut: Boolean = true,
        openCashDrawer: Boolean = false
    ): ByteArray {
        val safeCopies = copies.coerceIn(1, 5)
        val out = ByteArrayOutputStream(payload.size * safeCopies + 64)
        out.write(CMD_INIT)
        if (openCashDrawer) {
            out.write(CMD_OPEN_CASH_DRAWER)
        }
        repeat(safeCopies) {
            out.write(CMD_ALIGN_CENTER)
            out.write(payload)
            out.write(CMD_FEED_4_LINES)
            if (autoCut) {
                out.write(CMD_PARTIAL_CUT)
            }
        }
        return out.toByteArray()
    }

    /**
     * Plain ASCII fallback formatter for English-only receipt mode when raster mode is disabled.
     */
    fun buildPlainTextPayload(lines: List<String>, paperWidth: ThermalPaperWidth): ByteArray {
        val sb = StringBuilder()
        val width = paperWidth.charsPerLine
        val divider = "-".repeat(width)
        lines.forEach { line ->
            if (line == "---") {
                sb.appendLine(divider)
            } else {
                sb.appendLine(line.take(width))
            }
        }
        return sb.toString().toByteArray(Charsets.US_ASCII)
    }
}
