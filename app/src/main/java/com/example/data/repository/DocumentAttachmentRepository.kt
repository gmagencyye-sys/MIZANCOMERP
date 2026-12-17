package com.example.data.repository

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.DocumentAttachmentEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.PortableBackupManager
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.util.UUID

enum class AttachmentAction {
    READ,
    WRITE,
    DELETE
}

/**
 * Manages zero-cost ($0) local document attachments (photos from Android Photo Picker or PDFs/files via SAF)
 * stored under app-private `filesDir/mizan_attachments/<companyId>/` and automatically included in `.mizanbak` backups.
 *
 * Enforces Deny-by-Default RBAC and strict cross-company path isolation on all read, attach, share, and delete paths.
 */
class DocumentAttachmentRepository(private val db: MizanDatabase) {
    private val v7Dao = db.printingAndAttachmentsV7Dao()
    private val ledgerDao = db.ledgerDao()
    private val enterpriseDao = db.enterpriseDao()

    companion object {
        const val ROOT_DIR_NAME = "mizan_attachments"
        const val MAX_ATTACHMENT_BYTES = 10L * 1024L * 1024L // 10 MB per attachment

        fun safeCompanyFolderName(companyId: String): String =
            companyId.replace(Regex("[^A-Za-z0-9_-]"), "_").ifBlank { "default" }

        fun attachmentsRootDir(context: Context): File =
            File(context.filesDir, ROOT_DIR_NAME).apply { mkdirs() }

        fun resolveAttachmentFile(context: Context, relativePath: String): File {
            val clean = relativePath.replace("\\", "/").trimStart('/')
            if (clean.contains("..") || clean.isBlank()) {
                throw LedgerConstraintException("400_INVALID_PATH", "مسار المرفق غير صالح")
            }
            val root = attachmentsRootDir(context).canonicalFile
            val resolved = File(root, clean).canonicalFile
            if (!resolved.path.startsWith(root.path + File.separator)) {
                throw LedgerConstraintException("403_FORBIDDEN", "محاولة وصول خارج مجلد المرفقات المعزول")
            }
            return resolved
        }

        /**
         * Pure JVM-testable Deny-by-Default RBAC and cross-company isolation guard for attachments.
         * - Cross-company access or cross-company path traversal -> 403_FORBIDDEN
         * - Null/inactive actor or missing permission -> 403_RBAC
         *   * READ (open/share): requires REPORTS_VIEW
         *   * WRITE (attach): requires COMMERCIAL_INVOICE or LEDGER_POST (VIEWER denied)
         *   * DELETE: requires LEDGER_POST (VIEWER and OPERATOR denied)
         */
        fun authorizeAttachmentAccess(
            activeCompanyId: String,
            attachmentCompanyId: String,
            relativePath: String?,
            actor: LocalUserEntity?,
            action: AttachmentAction
        ) {
            if (activeCompanyId.isBlank() || attachmentCompanyId != activeCompanyId) {
                throw LedgerConstraintException(
                    "403_FORBIDDEN",
                    "غير مسموح بالوصول إلى مرفقات منشأة أخرى"
                )
            }
            if (actor == null || !actor.isActive) {
                throw LedgerConstraintException(
                    "403_RBAC",
                    "يتطلب الوصول للمرفقات جلسة مستخدم نشطة ومخوّلة"
                )
            }
            if (actor.companyId != activeCompanyId) {
                throw LedgerConstraintException(
                    "403_FORBIDDEN",
                    "المستخدم لا ينتمي إلى المنشأة النشطة"
                )
            }
            when (action) {
                AttachmentAction.READ -> {
                    RbacEngine.requirePermission(actor, MizanPermission.REPORTS_VIEW)
                }
                AttachmentAction.WRITE -> {
                    val allowed = RbacEngine.hasPermission(actor, MizanPermission.COMMERCIAL_INVOICE) ||
                        RbacEngine.hasPermission(actor, MizanPermission.LEDGER_POST)
                    if (!allowed) {
                        throw LedgerConstraintException(
                            "403_RBAC",
                            "الدور الحالي غير مخوّل بإرفاق مستندات"
                        )
                    }
                }
                AttachmentAction.DELETE -> {
                    RbacEngine.requirePermission(actor, MizanPermission.LEDGER_POST)
                }
            }
            if (relativePath != null) {
                val clean = relativePath.replace("\\", "/").trimStart('/')
                val expectedPrefix = "${safeCompanyFolderName(activeCompanyId)}/"
                if (clean.contains("..") || clean.isBlank() || !clean.startsWith(expectedPrefix)) {
                    throw LedgerConstraintException(
                        "403_FORBIDDEN",
                        "مسار المرفق لا يطابق نطاق عزل المنشأة النشطة"
                    )
                }
            }
        }
    }

    fun observeAllAttachments(companyId: String): Flow<List<DocumentAttachmentEntity>> =
        v7Dao.observeAllAttachments(companyId)

    fun observeAttachmentsForEntity(
        companyId: String,
        entityType: String,
        entityId: String
    ): Flow<List<DocumentAttachmentEntity>> =
        v7Dao.observeAttachmentsForEntity(companyId, entityType, entityId)

    suspend fun attachFromUri(
        context: Context,
        companyId: String,
        entityType: String,
        entityId: String,
        sourceUri: Uri,
        caption: String,
        actorUserId: String
    ): DocumentAttachmentEntity = withContext(Dispatchers.IO) {
        val actor = ActorAuthorizationGuard.requireActiveMember(db, companyId, actorUserId)
        authorizeAttachmentAccess(
            activeCompanyId = companyId,
            attachmentCompanyId = companyId,
            relativePath = null,
            actor = actor,
            action = AttachmentAction.WRITE
        )

        val rawBytes = context.contentResolver.openInputStream(sourceUri)?.use { it.readBytes() }
            ?: throw LedgerConstraintException("404_URI", "تعذّر قراءة الملف المرفق المختار")
        if (rawBytes.isEmpty()) {
            throw LedgerConstraintException("400_EMPTY_FILE", "الملف المختار فارغ")
        }
        if (rawBytes.size.toLong() > MAX_ATTACHMENT_BYTES) {
            throw LedgerConstraintException("413_TOO_LARGE", "حجم المرفق يتجاوز الحد المسموح (10 ميجابايت)")
        }

        val mimeType = context.contentResolver.getType(sourceUri) ?: "application/octet-stream"
        val displayName = queryDisplayName(context, sourceUri) ?: guessDefaultFileName(mimeType)
        val ext = displayName.substringAfterLast('.', "").lowercase().take(8)
            .ifBlank { extensionFromMime(mimeType) }
        val id = "att-${UUID.randomUUID().toString().take(10)}"
        val safeCompanyFolder = safeCompanyFolderName(companyId)
        val storedFileName = if (ext.isNotBlank()) "$id.$ext" else id
        val relativePath = "$safeCompanyFolder/$storedFileName"

        val destFile = resolveAttachmentFile(context, relativePath)
        destFile.parentFile?.mkdirs()
        destFile.writeBytes(rawBytes)

        val sha256 = PortableBackupManager.sha256HexBytes(rawBytes)
        val nowIso = Instant.now().toString()
        val entity = DocumentAttachmentEntity(
            id = id,
            companyId = companyId,
            entityType = entityType,
            entityId = entityId,
            fileName = displayName,
            mimeType = mimeType,
            relativePath = relativePath,
            sizeBytes = rawBytes.size.toLong(),
            sha256Hex = sha256,
            caption = caption.trim(),
            createdBy = actorUserId,
            createdAt = nowIso
        )

        db.withTransaction {
            v7Dao.insertAttachment(entity)
            ledgerDao.insertAuditLog(
                AuditLogEntity(
                    id = "aud-${UUID.randomUUID()}",
                    companyId = companyId,
                    actorUserId = actorUserId,
                    action = "add_document_attachment",
                    entityTable = "document_attachments",
                    entityId = entity.id,
                    summary = "Attached ${entity.fileName} (${entity.sizeBytes}B) to $entityType/$entityId",
                    createdAt = nowIso
                )
            )
        }
        entity
    }

    suspend fun deleteAttachment(
        context: Context,
        companyId: String,
        attachmentId: String,
        actorUserId: String
    ) = withContext(Dispatchers.IO) {
        val actor = ActorAuthorizationGuard.requireActiveMember(db, companyId, actorUserId)
        val existing = v7Dao.getAttachmentById(companyId, attachmentId)
            ?: throw LedgerConstraintException("404_ATTACHMENT", "المرفق غير موجود ضمن المنشأة النشطة")
        authorizeAttachmentAccess(
            activeCompanyId = companyId,
            attachmentCompanyId = existing.companyId,
            relativePath = existing.relativePath,
            actor = actor,
            action = AttachmentAction.DELETE
        )
        db.withTransaction {
            v7Dao.deleteAttachment(companyId, attachmentId)
            ledgerDao.insertAuditLog(
                AuditLogEntity(
                    id = "aud-${UUID.randomUUID()}",
                    companyId = companyId,
                    actorUserId = actorUserId,
                    action = "delete_document_attachment",
                    entityTable = "document_attachments",
                    entityId = attachmentId,
                    summary = "Removed attachment ${existing.fileName}",
                    createdAt = Instant.now().toString()
                )
            )
        }
        runCatching {
            val f = resolveAttachmentFile(context, existing.relativePath)
            if (f.exists()) f.delete()
        }
    }

    fun buildOpenIntent(
        context: Context,
        attachment: DocumentAttachmentEntity,
        activeCompanyId: String,
        actor: LocalUserEntity?
    ): Intent {
        authorizeAttachmentAccess(
            activeCompanyId = activeCompanyId,
            attachmentCompanyId = attachment.companyId,
            relativePath = attachment.relativePath,
            actor = actor,
            action = AttachmentAction.READ
        )
        val file = resolveAttachmentFile(context, attachment.relativePath)
        if (!file.exists()) {
            throw LedgerConstraintException("404_ATTACHMENT_FILE", "ملف المرفق غير موجود محلياً على الجهاز")
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, attachment.mimeType.ifBlank { "*/*" })
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun buildShareIntent(
        context: Context,
        attachment: DocumentAttachmentEntity,
        activeCompanyId: String,
        actor: LocalUserEntity?
    ): Intent {
        authorizeAttachmentAccess(
            activeCompanyId = activeCompanyId,
            attachmentCompanyId = attachment.companyId,
            relativePath = attachment.relativePath,
            actor = actor,
            action = AttachmentAction.READ
        )
        val file = resolveAttachmentFile(context, attachment.relativePath)
        if (!file.exists()) {
            throw LedgerConstraintException("404_ATTACHMENT_FILE", "ملف المرفق غير موجود محلياً على الجهاز")
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        return Intent(Intent.ACTION_SEND).apply {
            type = attachment.mimeType.ifBlank { "*/*" }
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, attachment.fileName)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0)?.takeIf { it.isNotBlank() } else null
        }
    }.getOrNull()

    private fun guessDefaultFileName(mimeType: String): String {
        val ext = extensionFromMime(mimeType)
        return "attachment_${System.currentTimeMillis() % 100000}.$ext"
    }

    private fun extensionFromMime(mime: String): String = when {
        mime.contains("jpeg") || mime.contains("jpg") -> "jpg"
        mime.contains("png") -> "png"
        mime.contains("webp") -> "webp"
        mime.contains("pdf") -> "pdf"
        mime.contains("sheet") || mime.contains("excel") -> "xlsx"
        mime.contains("csv") -> "csv"
        else -> "bin"
    }
}
