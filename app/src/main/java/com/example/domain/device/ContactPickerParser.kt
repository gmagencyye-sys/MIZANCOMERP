package com.example.domain.device

import android.content.Context
import android.net.Uri
import android.provider.ContactsContract

/**
 * MIZAN ERP — Zero-Permission System Contact Picker Parser (OD-2026-12-13-04)
 *
 * Google Play Permissions Minimization compliant:
 * - Relies ONLY on temporary URI grant returned by system
 *   `Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI)`.
 * - Requires ZERO `READ_CONTACTS` permission in `AndroidManifest.xml`.
 * - Pre-fills Customer/Supplier form fields for explicit user review before saving.
 */
data class ImportedContactData(
    val displayName: String,
    val phoneNumber: String
)

object ContactPickerParser {

    fun extractFromPickedPhoneUri(context: Context, contactUri: Uri): ImportedContactData? {
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        )
        return runCatching {
            context.contentResolver.query(contactUri, projection, null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) return@use null
                val nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
                val phoneIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
                val rawName = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                val rawPhone = if (phoneIdx >= 0) cursor.getString(phoneIdx).orEmpty() else ""
                val cleanName = sanitizeDisplayName(rawName)
                val cleanPhone = normalizePhoneNumber(rawPhone)
                if (cleanName.isBlank() && cleanPhone.isBlank()) null
                else ImportedContactData(displayName = cleanName, phoneNumber = cleanPhone)
            }
        }.getOrNull()
    }

    fun sanitizeDisplayName(raw: String): String {
        return raw.replace(Regex("[\\r\\n\\t]+"), " ").trim().take(120)
    }

    fun normalizePhoneNumber(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        val hasLeadingPlus = trimmed.startsWith("+")
        val digits = buildString {
            for (ch in trimmed) {
                if (ch in '0'..'9') {
                    append(ch)
                } else if (ch in '\u0660'..'\u0669') {
                    // Convert Arabic-Indic digits to ASCII digits
                    append(('0'.code + (ch.code - '\u0660'.code)).toChar())
                } else if (ch in '\u06F0'..'\u06F9') {
                    // Convert Extended Arabic-Indic digits to ASCII digits
                    append(('0'.code + (ch.code - '\u06F0'.code)).toChar())
                }
            }
        }
        if (digits.isEmpty()) return ""
        return (if (hasLeadingPlus) "+$digits" else digits).take(24)
    }
}
