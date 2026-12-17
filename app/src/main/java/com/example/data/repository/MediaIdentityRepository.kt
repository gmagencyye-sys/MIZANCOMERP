package com.example.data.repository

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import com.example.data.local.entity.LocalUserEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

/**
 * MIZAN ERP — Private Local User Avatar & Company Logo Media Store (OD-2026-12-13-04)
 *
 * Strictly preserves Room v8 (ZERO Room schema/entity/migration modifications):
 * - Validates binary magic bytes (JPEG, PNG, WEBP ONLY — blocks SVG/HTML/EXE/spoofed files).
 * - Enforces hard 5 MiB limit (5,242,880 bytes).
 * - Confines all stored image files inside app-private `filesDir/mizan_media/` with canonical path check.
 * - Enforces dedicated RBAC:
 *   - User Avatar (`PROFILE_AVATAR_MANAGE`): active user may only modify their OWN avatar.
 *   - Company Logo (`ENTITY_LOGO_MANAGE`): OWNER / ADMIN only, strictly scoped to active company.
 */
data class StoredLocalMediaMeta(
    val absolutePath: String,
    val mimeType: String,
    val sizeBytes: Long,
    val sha256Hex: String,
    val updatedAtUtc: String
)

object MediaIdentityRepository {

    const val MAX_MEDIA_BYTES: Long = 5L * 1024L * 1024L // 5 MiB
    private const val PREFS_NAME = "mizan_media_identity_v1"
    private const val MEDIA_ROOT_DIR = "mizan_media"
    private const val CAMERA_CACHE_DIR = "camera_captures"

    private val _revision = MutableStateFlow(0L)
    val revision: StateFlow<Long> = _revision.asStateFlow()

    /**
     * Inspects binary header magic bytes directly (never trusts extension or client MIME header).
     * Returns canonical MIME type ("image/jpeg", "image/png", "image/webp") or null if invalid.
     */
    fun detectImageMimeFromMagicBytes(bytes: ByteArray): String? {
        if (bytes.size < 12) return null

        // JPEG: FF D8 FF
        if ((bytes[0].toInt() and 0xFF) == 0xFF &&
            (bytes[1].toInt() and 0xFF) == 0xD8 &&
            (bytes[2].toInt() and 0xFF) == 0xFF
        ) {
            return "image/jpeg"
        }

        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if ((bytes[0].toInt() and 0xFF) == 0x89 &&
            (bytes[1].toInt() and 0xFF) == 0x50 &&
            (bytes[2].toInt() and 0xFF) == 0x4E &&
            (bytes[3].toInt() and 0xFF) == 0x47 &&
            (bytes[4].toInt() and 0xFF) == 0x0D &&
            (bytes[5].toInt() and 0xFF) == 0x0A &&
            (bytes[6].toInt() and 0xFF) == 0x1A &&
            (bytes[7].toInt() and 0xFF) == 0x0A
        ) {
            return "image/png"
        }

        // WEBP: "RIFF" .... "WEBP"
        if (bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'E'.code.toByte() &&
            bytes[10] == 'B'.code.toByte() &&
            bytes[11] == 'P'.code.toByte()
        ) {
            return "image/webp"
        }

        return null
    }

    /**
     * Creates a confined temporary FileProvider URI inside `cacheDir/camera_captures/`
     * for `ActivityResultContracts.TakePicture()`.
     */
    fun createTempCameraCaptureUri(context: Context): Pair<File, Uri> {
        val dir = File(context.cacheDir, CAMERA_CACHE_DIR).apply { mkdirs() }
        val file = File(dir, "mizan_cap_${UUID.randomUUID().toString().take(12)}.jpg")
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        return file to uri
    }

    fun saveUserAvatarFromUri(
        context: Context,
        actor: LocalUserEntity?,
        targetUserId: String,
        sourceUri: Uri
    ): StoredLocalMediaMeta {
        val bytes = readBoundedBytes(context, sourceUri)
        return saveUserAvatarBytes(context, actor, targetUserId, bytes)
    }

    fun saveUserAvatarBytes(
        context: Context,
        actor: LocalUserEntity?,
        targetUserId: String,
        rawBytes: ByteArray
    ): StoredLocalMediaMeta {
        RbacEngine.requirePermission(actor, MizanPermission.PROFILE_AVATAR_MANAGE)
        val safeTarget = sanitizeScopeId(targetUserId)
        if (actor!!.id != targetUserId) {
            throw LedgerConstraintException(
                "403_SELF_AVATAR_ONLY",
                "Users can only update their own profile avatar."
            )
        }
        return persistValidatedImage(
            context = context,
            subFolder = "avatars",
            scopeKey = "avatar_$safeTarget",
            filePrefix = safeTarget,
            rawBytes = rawBytes
        )
    }

    fun saveCompanyLogoFromUri(
        context: Context,
        actor: LocalUserEntity?,
        companyId: String,
        sourceUri: Uri
    ): StoredLocalMediaMeta {
        val bytes = readBoundedBytes(context, sourceUri)
        return saveCompanyLogoBytes(context, actor, companyId, bytes)
    }

    fun saveCompanyLogoBytes(
        context: Context,
        actor: LocalUserEntity?,
        companyId: String,
        rawBytes: ByteArray
    ): StoredLocalMediaMeta {
        RbacEngine.requirePermission(actor, MizanPermission.ENTITY_LOGO_MANAGE)
        if (actor!!.companyId != companyId) {
            throw LedgerConstraintException(
                "403_TENANT_ISOLATION",
                "Cross-company logo modification denied."
            )
        }
        val safeCompany = sanitizeScopeId(companyId)
        return persistValidatedImage(
            context = context,
            subFolder = "logos",
            scopeKey = "logo_$safeCompany",
            filePrefix = safeCompany,
            rawBytes = rawBytes
        )
    }

    fun getUserAvatar(context: Context, userId: String): StoredLocalMediaMeta? {
        if (userId.isBlank()) return null
        return loadMeta(context, "avatar_${sanitizeScopeId(userId)}")
    }

    fun getCompanyLogo(context: Context, companyId: String): StoredLocalMediaMeta? {
        if (companyId.isBlank()) return null
        return loadMeta(context, "logo_${sanitizeScopeId(companyId)}")
    }

    fun mediaRootDirectory(context: Context): File = File(context.filesDir, MEDIA_ROOT_DIR)

    /**
     * Safely decodes the company's local logo into an Android [android.graphics.Bitmap]
     * with canonical path confinement, magic-byte verification, and bounded dimensions
     * for A4 PDF documents and 58/80mm thermal receipts (OD-2026-12-13-04).
     */
    fun loadCompanyLogoBitmap(
        context: Context,
        companyId: String,
        maxWidthPx: Int = 240,
        maxHeightPx: Int = 120
    ): android.graphics.Bitmap? {
        val meta = getCompanyLogo(context, companyId) ?: return null
        val file = File(meta.absolutePath)
        val rootCanonical = mediaRootDirectory(context).canonicalPath + File.separator
        if (!file.exists() || !file.isFile || !file.canonicalPath.startsWith(rootCanonical)) {
            return null
        }
        val bytes = runCatching { file.readBytes() }.getOrNull() ?: return null
        if (bytes.size.toLong() > MAX_MEDIA_BYTES || detectImageMimeFromMagicBytes(bytes) == null) {
            return null
        }
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            return null
        }
        var sampleSize = 1
        while ((bounds.outWidth / sampleSize) > maxWidthPx.coerceAtLeast(32) * 2 ||
            (bounds.outHeight / sampleSize) > maxHeightPx.coerceAtLeast(32) * 2
        ) {
            sampleSize *= 2
        }
        val decodeOpts = android.graphics.BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = android.graphics.Bitmap.Config.ARGB_8888
        }
        return runCatching {
            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
        }.getOrNull()
    }

    fun removeUserAvatar(context: Context, actor: LocalUserEntity?, targetUserId: String) {
        RbacEngine.requirePermission(actor, MizanPermission.PROFILE_AVATAR_MANAGE)
        if (actor!!.id != targetUserId) {
            throw LedgerConstraintException("403_SELF_AVATAR_ONLY", "Users can only remove their own profile avatar.")
        }
        clearScope(context, "avatar_${sanitizeScopeId(targetUserId)}")
    }

    fun removeCompanyLogo(context: Context, actor: LocalUserEntity?, companyId: String) {
        RbacEngine.requirePermission(actor, MizanPermission.ENTITY_LOGO_MANAGE)
        if (actor!!.companyId != companyId) {
            throw LedgerConstraintException("403_TENANT_ISOLATION", "Cross-company logo removal denied.")
        }
        clearScope(context, "logo_${sanitizeScopeId(companyId)}")
    }

    private fun readBoundedBytes(context: Context, uri: Uri): ByteArray {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw LedgerConstraintException("400_READ_FAILED", "Unable to open selected image stream.")
        stream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0L
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                total += read
                if (total > MAX_MEDIA_BYTES) {
                    throw LedgerConstraintException(
                        "413_MEDIA_TOO_LARGE",
                        "Image exceeds maximum allowed size of 5 MB."
                    )
                }
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    private fun persistValidatedImage(
        context: Context,
        subFolder: String,
        scopeKey: String,
        filePrefix: String,
        rawBytes: ByteArray
    ): StoredLocalMediaMeta {
        if (rawBytes.isEmpty() || rawBytes.size.toLong() > MAX_MEDIA_BYTES) {
            throw LedgerConstraintException(
                "413_MEDIA_TOO_LARGE",
                "Image size must be between 1 byte and 5 MB."
            )
        }
        val detectedMime = detectImageMimeFromMagicBytes(rawBytes)
            ?: throw LedgerConstraintException(
                "422_INVALID_IMAGE_SIGNATURE",
                "Unsupported or spoofed image binary signature. Only JPEG, PNG, and WEBP are accepted."
            )
        val ext = when (detectedMime) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            else -> "webp"
        }

        val sha256Hex = MessageDigest.getInstance("SHA-256")
            .digest(rawBytes)
            .joinToString("") { "%02x".format(it) }

        val rootDir = File(context.filesDir, "$MEDIA_ROOT_DIR/$subFolder").apply { mkdirs() }
        val fileName = "${filePrefix}_${UUID.randomUUID().toString().take(8)}.$ext"
        val destFile = File(rootDir, fileName)

        // Canonical path confinement check
        val canonicalRoot = rootDir.canonicalPath + File.separator
        if (!destFile.canonicalPath.startsWith(canonicalRoot)) {
            throw LedgerConstraintException("403_PATH_TRAVERSAL", "Invalid media destination path rejected.")
        }

        // Delete prior stored file if present
        loadMeta(context, scopeKey)?.let { prior ->
            runCatching {
                val oldFile = File(prior.absolutePath)
                if (oldFile.canonicalPath.startsWith(canonicalRoot)) {
                    oldFile.delete()
                }
            }
        }

        FileOutputStream(destFile).use { fos ->
            fos.write(rawBytes)
            fos.flush()
        }

        val meta = StoredLocalMediaMeta(
            absolutePath = destFile.canonicalPath,
            mimeType = detectedMime,
            sizeBytes = rawBytes.size.toLong(),
            sha256Hex = sha256Hex,
            updatedAtUtc = Instant.now().toString()
        )
        saveMeta(context, scopeKey, meta)
        _revision.value += 1L
        return meta
    }

    private fun saveMeta(context: Context, key: String, meta: StoredLocalMediaMeta) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString("${key}_path", meta.absolutePath)
            .putString("${key}_mime", meta.mimeType)
            .putLong("${key}_size", meta.sizeBytes)
            .putString("${key}_sha", meta.sha256Hex)
            .putString("${key}_utc", meta.updatedAtUtc)
            .apply()
    }

    private fun loadMeta(context: Context, key: String): StoredLocalMediaMeta? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val path = prefs.getString("${key}_path", null) ?: return null
        val file = File(path)
        val rootCanonical = File(context.filesDir, MEDIA_ROOT_DIR).canonicalPath + File.separator
        if (!file.exists() || !file.canonicalPath.startsWith(rootCanonical)) {
            return null
        }
        return StoredLocalMediaMeta(
            absolutePath = file.canonicalPath,
            mimeType = prefs.getString("${key}_mime", "image/png") ?: "image/png",
            sizeBytes = prefs.getLong("${key}_size", file.length()),
            sha256Hex = prefs.getString("${key}_sha", "") ?: "",
            updatedAtUtc = prefs.getString("${key}_utc", "") ?: ""
        )
    }

    private fun clearScope(context: Context, key: String) {
        val rootCanonical = File(context.filesDir, MEDIA_ROOT_DIR).canonicalPath + File.separator
        loadMeta(context, key)?.let { meta ->
            runCatching {
                val f = File(meta.absolutePath)
                if (f.canonicalPath.startsWith(rootCanonical)) {
                    f.delete()
                }
            }
        }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .remove("${key}_path")
            .remove("${key}_mime")
            .remove("${key}_size")
            .remove("${key}_sha")
            .remove("${key}_utc")
            .apply()
        _revision.value += 1L
    }

    internal fun sanitizeScopeId(raw: String): String {
        val cleaned = raw.trim().replace(Regex("[^a-zA-Z0-9_-]"), "")
        if (cleaned.isEmpty() || cleaned.contains("..")) {
            throw LedgerConstraintException("400_INVALID_SCOPE_ID", "Invalid media scope identifier.")
        }
        return cleaned.take(64)
    }
}
