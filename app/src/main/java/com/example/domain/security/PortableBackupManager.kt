package com.example.domain.security

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import androidx.sqlite.db.SimpleSQLiteQuery
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.BackupRecordEntity
import com.example.data.local.entity.LocalLicenseStateEntity
import com.example.data.prefs.AppLaunchMode
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.ActorAuthorizationGuard
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

@Serializable
data class LocalAccountIdentitySnapshot(
    val id: String,
    val fullName: String,
    val usernameOrPhone: String,
    val pinSaltHex: String,
    val pinHashHex: String,
    val backupRecoveryId: String,
    val createdAt: String
)

@Serializable
data class PortableAttachmentEntry(
    val relativePath: String,
    val sha256Hex: String,
    val bytesBase64: String
)

/**
 * Full portable encrypted backup payload (v3/v4 backward-compatible).
 * Embeds the Local Account Identity Card, stable deviceAccountId, ECDSA LocalLicenseState,
 * SHA-256 integrity digest, GZIP-compressed SQLite database bytes, and local document attachments
 * so an offline user can uninstall/reinstall and log directly back in with full data, attachments,
 * AND active paid subscription intact.
 */
@Serializable
data class PortableBackupBundleV3(
    val formatVersion: Int = 3,
    val schemaVersion: Int = 8,
    val exportedAt: String,
    val exportedTarget: String, // device | google_drive
    val activeCompanyId: String,
    val activeCompanyNameAr: String,
    val deviceAccountId: String,
    val localAccount: LocalAccountIdentitySnapshot? = null,
    val licenseState: LocalLicenseStateEntity? = null,
    val companyCount: Int,
    val totalJournalEntries: Int,
    val isGloballyBalanced: Boolean,
    val dbSha256Hex: String,
    val dbBytesBase64: String,
    val attachments: List<PortableAttachmentEntry> = emptyList()
)

data class PortableRestoreResult(
    val bundle: PortableBackupBundleV3,
    val restoredCompaniesCount: Int,
    val subscriptionPreserved: Boolean,
    val ownerFullName: String,
    val restoredAttachmentsCount: Int = 0
)

data class PortableExportResult(
    val fileName: String,
    val checksumSha256: String,
    val sizeBytes: Int,
    val shareToDriveIntent: Intent? = null
)

object PortableBackupManager {

    val SUPPORTED_FORMAT_VERSIONS: IntRange = 3..4
    val SUPPORTED_SCHEMA_VERSIONS: IntRange = 3..9
    const val LOCAL_MEDIA_ARCHIVE_PREFIX = "__mizan_media__/"

    private val json = Json { prettyPrint = false; ignoreUnknownKeys = true }
    private val SQLITE_MAGIC = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)

    /**
     * Collects all app-private user avatars and company logos from `filesDir/mizan_media/`
     * with SHA-256 digests for inclusion inside encrypted `.mizanbak` archives (OD-2026-12-13-04).
     */
    fun collectLocalMediaEntries(context: Context): List<PortableAttachmentEntry> {
        val mediaRoot = File(context.filesDir, "mizan_media")
        if (!mediaRoot.exists() || !mediaRoot.isDirectory) return emptyList()
        val rootCanonical = mediaRoot.canonicalPath + File.separator
        return mediaRoot.walkTopDown()
            .filter { it.isFile }
            .mapNotNull { file ->
                val canonical = file.canonicalPath
                if (!canonical.startsWith(rootCanonical)) return@mapNotNull null
                val rel = canonical.removePrefix(rootCanonical).replace("\\", "/")
                if (rel.isBlank() || rel.contains("..")) return@mapNotNull null
                val raw = runCatching { file.readBytes() }.getOrNull() ?: return@mapNotNull null
                PortableAttachmentEntry(
                    relativePath = "$LOCAL_MEDIA_ARCHIVE_PREFIX$rel",
                    sha256Hex = sha256HexBytes(raw),
                    bytesBase64 = Base64.getEncoder().encodeToString(raw)
                )
            }
            .toList()
    }

    /**
     * Restores `.mizanbak` attachment entries safely into `mizan_attachments/` or `mizan_media/`
     * while enforcing canonical path confinement and SHA-256 verification.
     */
    fun restoreEmbeddedAttachmentAndMediaEntries(
        context: Context,
        entries: List<PortableAttachmentEntry>
    ): Int {
        val attachmentsRoot = File(context.filesDir, "mizan_attachments").apply { mkdirs() }
        val mediaRoot = File(context.filesDir, "mizan_media").apply { mkdirs() }
        val attCanonical = attachmentsRoot.canonicalPath + File.separator
        val mediaCanonical = mediaRoot.canonicalPath + File.separator
        var restoredCount = 0
        entries.forEach { att ->
            val cleanRel = att.relativePath.replace("\\", "/").trimStart('/')
            if (cleanRel.isBlank() || cleanRel.contains("..")) return@forEach
            val decoded = Base64.getDecoder().decode(att.bytesBase64)
            if (sha256HexBytes(decoded) != att.sha256Hex) {
                throw LedgerConstraintException("409_CHECKSUM_MISMATCH", "فشل التحقق من بصمة الملف المرفق (${att.relativePath})")
            }
            val (destRoot, canonicalPrefix, subRel) = if (cleanRel.startsWith(LOCAL_MEDIA_ARCHIVE_PREFIX)) {
                Triple(mediaRoot, mediaCanonical, cleanRel.removePrefix(LOCAL_MEDIA_ARCHIVE_PREFIX))
            } else {
                Triple(attachmentsRoot, attCanonical, cleanRel)
            }
            if (subRel.isBlank() || subRel.contains("..")) return@forEach
            val dest = File(destRoot, subRel)
            if (!dest.canonicalPath.startsWith(canonicalPrefix)) {
                throw LedgerConstraintException("403_PATH_TRAVERSAL", "مسار غير آمن داخل النسخة الاحتياطية: ${att.relativePath}")
            }
            dest.parentFile?.mkdirs()
            dest.writeBytes(decoded)
            restoredCount++
        }
        return restoredCount
    }

    fun sha256HexBytes(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun gzipCompress(raw: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        GZIPOutputStream(out).use { it.write(raw) }
        return out.toByteArray()
    }

    fun gzipDecompress(compressed: ByteArray): ByteArray {
        return GZIPInputStream(ByteArrayInputStream(compressed)).use { it.readBytes() }
    }

    /**
     * Pure JVM-testable v3 backup builder: wraps raw database bytes + local identity + ECDSA license
     * into a GZIP-compressed AES-256-GCM encrypted .mizanbak envelope.
     */
    fun buildEncryptedBundleV3Bytes(
        dbBytes: ByteArray,
        passphrase: String,
        exportedTarget: String,
        activeCompanyId: String,
        activeCompanyNameAr: String,
        deviceAccountId: String,
        localAccount: LocalAccountIdentitySnapshot?,
        licenseState: LocalLicenseStateEntity?,
        companyCount: Int,
        totalJournalEntries: Int,
        isGloballyBalanced: Boolean,
        attachments: List<PortableAttachmentEntry> = emptyList(),
        formatVersion: Int = 3,
        schemaVersion: Int = 8,
        pbkdf2Iterations: Int = EncryptedBackupVault.CURRENT_PBKDF2_ITERATIONS
    ): Pair<ByteArray, String> {
        if (passphrase.trim().length < 4) {
            throw LedgerConstraintException("22P02", "كلمة مرور النسخة الاحتياطية يجب أن تكون 4 خانات على الأقل")
        }
        val dbSha = sha256HexBytes(dbBytes)
        val bundle = PortableBackupBundleV3(
            formatVersion = formatVersion,
            schemaVersion = schemaVersion,
            exportedAt = Instant.now().toString(),
            exportedTarget = exportedTarget,
            activeCompanyId = activeCompanyId,
            activeCompanyNameAr = activeCompanyNameAr,
            deviceAccountId = deviceAccountId,
            localAccount = localAccount,
            licenseState = licenseState,
            companyCount = companyCount,
            totalJournalEntries = totalJournalEntries,
            isGloballyBalanced = isGloballyBalanced,
            dbSha256Hex = dbSha,
            dbBytesBase64 = Base64.getEncoder().encodeToString(dbBytes),
            attachments = attachments
        )
        val compressedJson = gzipCompress(json.encodeToString(bundle).toByteArray(Charsets.UTF_8))
        val envelope = EncryptedBackupVault.encryptBytes(compressedJson, passphrase.trim(), pbkdf2Iterations)
        val envelopeBytes = json.encodeToString(envelope).toByteArray(Charsets.UTF_8)
        return envelopeBytes to dbSha
    }

    /**
     * Pure JVM-testable v3 decryptor & integrity verifier.
     * Validates AES-GCM tag, GZIP integrity, optional username/password PBKDF2 identity,
     * SHA-256 digest of DB bytes, and global balance before any filesystem swap occurs.
     */
    fun decryptAndVerifyBundleV3Bytes(
        encryptedBytes: ByteArray,
        passphrase: String,
        expectedUsernameOrPhone: String? = null,
        requireSqliteHeader: Boolean = true
    ): Pair<PortableBackupBundleV3, ByteArray> {
        val envelopeText = encryptedBytes.toString(Charsets.UTF_8)
        val envelope = try {
            json.decodeFromString<BackupEnvelope>(envelopeText)
        } catch (_: Exception) {
            throw LedgerConstraintException("400_CORRUPT_BACKUP", "ملف النسخة الاحتياطية غير صالح أو تالف")
        }

        val compressedPlain = EncryptedBackupVault.decryptBytes(envelope, passphrase.trim())
        val jsonBytes = try {
            gzipDecompress(compressedPlain)
        } catch (_: Exception) {
            throw LedgerConstraintException("400_CORRUPT_BACKUP", "تعذّر فك ضغط ملف النسخة الاحتياطية")
        }

        val bundle = try {
            json.decodeFromString<PortableBackupBundleV3>(jsonBytes.toString(Charsets.UTF_8))
        } catch (_: Exception) {
            throw LedgerConstraintException("400_UNSUPPORTED_BACKUP", "إصدار النسخة الاحتياطية غير مدعوم للاستعادة الكاملة")
        }

        // Strict separation of envelope formatVersion (3..4) vs Room schemaVersion (3..9)
        if (bundle.formatVersion !in SUPPORTED_FORMAT_VERSIONS) {
            throw LedgerConstraintException(
                "400_UNSUPPORTED_FORMAT",
                "إصدار تنسيق النسخة الاحتياطية (formatVersion=${bundle.formatVersion}) غير مدعوم"
            )
        }
        if (bundle.schemaVersion !in SUPPORTED_SCHEMA_VERSIONS) {
            throw LedgerConstraintException(
                "400_UNSUPPORTED_SCHEMA",
                "إصدار مخطط قاعدة البيانات (schemaVersion=${bundle.schemaVersion}) غير متوافق مع هذه النسخة"
            )
        }

        // Verify Local Account identity credentials if embedded and username was provided
        val identity = bundle.localAccount
        if (identity != null) {
            if (!expectedUsernameOrPhone.isNullOrBlank()) {
                val inputNorm = expectedUsernameOrPhone.trim().lowercase()
                val storedUserNorm = identity.usernameOrPhone.trim().lowercase()
                val storedNameNorm = identity.fullName.trim().lowercase()
                val userMatches = storedUserNorm == inputNorm || storedNameNorm == inputNorm || storedUserNorm.isBlank()
                if (!userMatches) {
                    throw LedgerConstraintException("403_ACCOUNT_MISMATCH", "اسم المستخدم أو رقم الهاتف لا يطابق صاحب هذه النسخة الاحتياطية")
                }
            }
            if (identity.pinSaltHex.isNotBlank() && identity.pinHashHex.isNotBlank()) {
                val pinOk = RbacEngine.verifyPin(passphrase.trim(), identity.pinSaltHex, identity.pinHashHex)
                // Note: If user encrypted with a separate vault passphrase, AES-GCM already proved possession;
                // during login-restore with username, require exact account credential match when username is supplied.
                if (!expectedUsernameOrPhone.isNullOrBlank() && !pinOk) {
                    throw LedgerConstraintException("403_INVALID_CREDENTIALS", "كلمة المرور أو رمز الدخول لا يطابق الحساب المحلي")
                }
            }
        }

        val dbBytes = try {
            Base64.getDecoder().decode(bundle.dbBytesBase64)
        } catch (_: Exception) {
            throw LedgerConstraintException("400_CORRUPT_BACKUP", "بيانات قاعدة البيانات داخل النسخة الاحتياطية تالفة")
        }

        val actualSha = sha256HexBytes(dbBytes)
        if (actualSha != bundle.dbSha256Hex) {
            throw LedgerConstraintException("409_CHECKSUM_MISMATCH", "فشل التحقق من بصمة سلامة الملف (SHA-256) — تم إلغاء الاستعادة لحماية بياناتك")
        }

        if (requireSqliteHeader) {
            if (dbBytes.size < SQLITE_MAGIC.size || !dbBytes.copyOfRange(0, SQLITE_MAGIC.size).contentEquals(SQLITE_MAGIC)) {
                throw LedgerConstraintException("400_INVALID_SQLITE", "هيكل قاعدة البيانات داخل النسخة غير صالح")
            }
        }

        if (!bundle.isGloballyBalanced) {
            throw LedgerConstraintException("409_UNBALANCED_LEDGER", "النسخة الاحتياطية تحتوي قيوداً غير متوازنة؛ تم إلغاء الاستعادة")
        }

        // Verify embedded attachment checksums and guard against path traversal
        bundle.attachments.forEach { att ->
            if (att.relativePath.contains("..") || att.relativePath.isBlank()) {
                throw LedgerConstraintException("400_CORRUPT_BACKUP", "مسار مرفق غير آمن داخل النسخة الاحتياطية")
            }
            val attBytes = try {
                Base64.getDecoder().decode(att.bytesBase64)
            } catch (_: Exception) {
                throw LedgerConstraintException("400_CORRUPT_BACKUP", "بيانات أحد المرفقات تالفة داخل النسخة الاحتياطية")
            }
            if (sha256HexBytes(attBytes) != att.sha256Hex) {
                throw LedgerConstraintException("409_CHECKSUM_MISMATCH", "فشل التحقق من بصمة المرفق (${att.relativePath}) — تم إلغاء الاستعادة")
            }
        }

        return bundle to dbBytes
    }

    /**
     * Exports a complete encrypted .mizanbak v3 archive directly to a SAF Uri (Phone Storage OR Google Drive).
     */
    suspend fun exportFullBackupToUri(
        context: Context,
        db: MizanDatabase,
        preferences: MizanPreferences,
        targetUri: Uri,
        passphrase: String,
        targetLabel: String, // "device" or "google_drive"
        actorUserId: String
    ): PortableExportResult = withContext(Dispatchers.IO) {
        val (encryptedBytes, shaHex, fileName, activeCompanyId, totalEntries, verifiedActorId) = prepareFullEncryptedArchive(
            context = context,
            db = db,
            preferences = preferences,
            passphrase = passphrase,
            targetLabel = targetLabel,
            actorUserId = actorUserId
        )

        context.contentResolver.openOutputStream(targetUri)?.use { out ->
            out.write(encryptedBytes)
            out.flush()
        } ?: throw LedgerConstraintException("500_IO", "تعذّر الكتابة إلى الموقع المختار")

        recordBackupCompletion(db, preferences, activeCompanyId, fileName, shaHex, totalEntries, targetLabel, verifiedActorId)
        PortableExportResult(
            fileName = fileName,
            checksumSha256 = shaHex,
            sizeBytes = encryptedBytes.size,
            shareToDriveIntent = null
        )
    }

    /**
     * Exports a complete encrypted .mizanbak v3 archive to app cache and returns a zero-permission
     * FileProvider Share Intent (for direct upload to Google Drive, WhatsApp self-chat, or Telegram).
     */
    suspend fun exportFullBackupForShare(
        context: Context,
        db: MizanDatabase,
        preferences: MizanPreferences,
        passphrase: String,
        targetLabel: String,
        actorUserId: String
    ): PortableExportResult = withContext(Dispatchers.IO) {
        val (encryptedBytes, shaHex, fileName, activeCompanyId, totalEntries, verifiedActorId) = prepareFullEncryptedArchive(
            context = context,
            db = db,
            preferences = preferences,
            passphrase = passphrase,
            targetLabel = targetLabel,
            actorUserId = actorUserId
        )
        val dir = File(context.cacheDir, "backups").apply { mkdirs() }
        val file = File(dir, fileName)
        file.writeBytes(encryptedBytes)

        recordBackupCompletion(db, preferences, activeCompanyId, fileName, shaHex, totalEntries, targetLabel, verifiedActorId)

        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = "application/octet-stream"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, "Mizan ERP Encrypted Backup ($fileName)")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        PortableExportResult(
            fileName = fileName,
            checksumSha256 = shaHex,
            sizeBytes = encryptedBytes.size,
            shareToDriveIntent = shareIntent
        )
    }

    private data class PreparedArchive(
        val bytes: ByteArray,
        val shaHex: String,
        val fileName: String,
        val activeCompanyId: String,
        val totalEntries: Int,
        val verifiedActorId: String
    )

    private suspend fun prepareFullEncryptedArchive(
        context: Context,
        db: MizanDatabase,
        preferences: MizanPreferences,
        passphrase: String,
        targetLabel: String,
        actorUserId: String
    ): PreparedArchive {
        val companies = db.ledgerDao().getActiveCompanies()
        val preferredCompanyId = runCatching { preferences.preferencesFlow.first().activeCompanyId }.getOrNull()
        val activeCompany = companies.firstOrNull { it.id == preferredCompanyId } ?: companies.firstOrNull()
        val activeCompanyId = activeCompany?.id.orEmpty()
        val verifiedActorId = if (activeCompanyId.isNotBlank()) {
            ActorAuthorizationGuard.requireAuthorizedActor(
                db = db,
                companyId = activeCompanyId,
                actorUserId = actorUserId,
                permission = MizanPermission.BACKUP_EXPORT
            ).id
        } else {
            val cleanActor = actorUserId.trim()
            if (cleanActor.isBlank()) {
                throw LedgerConstraintException("401_UNAUTHENTICATED", "An explicit authenticated actorUserId is required to export backups.")
            }
            cleanActor
        }
        var totalEntries = 0
        var globallyBalanced = true
        for (c in companies) {
            totalEntries += db.ledgerDao().getJournalEntries(c.id).size
            if (db.reportSqlDao().getGlobalBaseImbalance(c.id) != 0L) {
                globallyBalanced = false
            }
        }
        val localAcc = db.growthDao().getLocalAccount()
        val licenseState = db.rentalAndMonetizationDao().getLicenseState()
        val deviceAccountId = preferences.ensureDeviceAccountId()

        // Flush WAL into main SQLite file so the snapshot is 100% consistent
        db.openHelper.writableDatabase.query(SimpleSQLiteQuery("PRAGMA wal_checkpoint(FULL)")).close()

        val dbFile = context.getDatabasePath(MizanDatabase.DB_NAME)
        if (!dbFile.exists()) {
            throw LedgerConstraintException("404_DB", "تعذّر العثور على قاعدة البيانات المحلية للنسخ الاحتياطي")
        }
        val dbBytes = dbFile.readBytes()

        val identitySnapshot = localAcc?.let {
            LocalAccountIdentitySnapshot(
                id = it.id,
                fullName = it.fullName,
                usernameOrPhone = it.usernameOrPhone.ifBlank { it.fullName },
                pinSaltHex = it.pinSaltHex,
                pinHashHex = it.pinHashHex,
                backupRecoveryId = it.backupRecoveryId.ifBlank { deviceAccountId },
                createdAt = it.createdAt
            )
        }

        // Collect local $0 document attachments from app-private mizan_attachments/ AND local media (logos/avatars) from mizan_media/
        val attachmentsRoot = File(context.filesDir, "mizan_attachments")
        val embeddedAttachments = db.printingAndAttachmentsV7Dao().getAllAttachmentsAcrossCompanies()
            .mapNotNull { meta ->
                val cleanRel = meta.relativePath.replace("\\", "/").trimStart('/')
                if (cleanRel.contains("..") || cleanRel.isBlank()) return@mapNotNull null
                val f = File(attachmentsRoot, cleanRel)
                if (!f.exists() || !f.isFile) return@mapNotNull null
                val raw = f.readBytes()
                PortableAttachmentEntry(
                    relativePath = cleanRel,
                    sha256Hex = sha256HexBytes(raw),
                    bytesBase64 = Base64.getEncoder().encodeToString(raw)
                )
            } + collectLocalMediaEntries(context)

        val (encryptedBytes, shaHex) = buildEncryptedBundleV3Bytes(
            dbBytes = dbBytes,
            passphrase = passphrase,
            exportedTarget = targetLabel,
            activeCompanyId = activeCompanyId,
            activeCompanyNameAr = activeCompany?.legalNameAr ?: "ميزان ERP",
            deviceAccountId = deviceAccountId,
            localAccount = identitySnapshot,
            licenseState = licenseState,
            companyCount = companies.size,
            totalJournalEntries = totalEntries,
            isGloballyBalanced = globallyBalanced,
            attachments = embeddedAttachments
        )

        val dateStamp = Instant.now().toString().take(10)
        val fileName = "MizanERP_Backup_${dateStamp}_${System.currentTimeMillis() % 10000}.mizanbak"
        return PreparedArchive(encryptedBytes, shaHex, fileName, activeCompanyId, totalEntries, verifiedActorId)
    }

    private suspend fun recordBackupCompletion(
        db: MizanDatabase,
        preferences: MizanPreferences,
        activeCompanyId: String,
        fileName: String,
        shaHex: String,
        totalEntries: Int,
        targetLabel: String,
        actorUserId: String
    ) {
        val cleanActorId = actorUserId.trim()
        if (cleanActorId.isBlank()) {
            throw LedgerConstraintException("401_UNAUTHENTICATED", "Cannot record backup completion without an authenticated actor.")
        }
        val nowIso = Instant.now().toString()
        preferences.markBackupCompletedNow(targetLabel)
        db.growthDao().getLocalAccount()?.let { acc ->
            db.growthDao().upsertLocalAccount(
                acc.copy(lastBackupAt = nowIso, lastBackupTarget = targetLabel)
            )
        }
        if (activeCompanyId.isNotBlank()) {
            db.enterpriseDao().insertBackupRecord(
                BackupRecordEntity(
                    id = "bak-${UUID.randomUUID().toString().take(8)}",
                    companyId = activeCompanyId,
                    fileName = fileName,
                    action = "export_v3_$targetLabel",
                    createdBy = cleanActorId,
                    recordCount = totalEntries,
                    checksumSha256 = shaHex,
                    isBalancedSnapshot = true,
                    encryptionAlgo = "AES-256-GCM+GZIP+PBKDF2-SHA256",
                    createdAt = nowIso
                )
            )
        }
    }

    /**
     * Atomically verifies and restores a full encrypted .mizanbak v3 file selected from Phone Storage or Google Drive.
     * Preserves deviceAccountId and ECDSA subscription state automatically across reinstalls.
     * If decryption or integrity verification fails, the existing database is never touched.
     */
    suspend fun atomicRestoreFromUri(
        context: Context,
        preferences: MizanPreferences,
        sourceUri: Uri,
        passphrase: String,
        expectedUsernameOrPhone: String? = null
    ): PortableRestoreResult = withContext(Dispatchers.IO) {
        val rawBytes = context.contentResolver.openInputStream(sourceUri)?.use { it.readBytes() }
            ?: throw LedgerConstraintException("404_URI", "تعذّر قراءة ملف النسخة الاحتياطية المختار")

        val (bundle, dbBytes) = decryptAndVerifyBundleV3Bytes(
            encryptedBytes = rawBytes,
            passphrase = passphrase,
            expectedUsernameOrPhone = expectedUsernameOrPhone,
            requireSqliteHeader = true
        )

        val dbFile = context.getDatabasePath(MizanDatabase.DB_NAME)
        val restoredDb = executeAtomicFileSwapAndVerify(
            dbFile = dbFile,
            newDbBytes = dbBytes,
            beforeSwap = { MizanDatabase.closeAndResetForRestore() },
            openAndVerify = {
                val candidateDb = MizanDatabase.getInstance(context)
                verifyRestoredDatabaseIntegrity(candidateDb)
                candidateDb
            },
            beforeRollback = { MizanDatabase.closeAndResetForRestore() }
        )

        val companies = restoredDb.ledgerDao().getActiveCompanies()
        val chosenCompanyId = bundle.activeCompanyId.takeIf { id -> companies.any { it.id == id } }
            ?: companies.firstOrNull()?.id.orEmpty()

        // Preserve original deviceAccountId & ECDSA subscription state!
        val restoredDeviceId = bundle.deviceAccountId.ifBlank { bundle.licenseState?.deviceAccountId.orEmpty() }
        if (restoredDeviceId.isNotBlank()) {
            preferences.restoreDeviceAccountId(restoredDeviceId)
        }
        val restoredLicense = bundle.licenseState
        if (restoredLicense != null) {
            restoredDb.rentalAndMonetizationDao().upsertLicenseState(restoredLicense)
        }
        if (chosenCompanyId.isNotBlank()) {
            preferences.setActiveCompany(chosenCompanyId)
            val owner = restoredDb.enterpriseDao().getLocalUsers(chosenCompanyId).firstOrNull { it.role == MizanRole.OWNER.dbValue }
            if (owner != null) {
                preferences.setActiveUser(owner.id)
            }
        }
        preferences.setLaunchMode(AppLaunchMode.LOCAL)
        preferences.markBackupCompletedNow(bundle.exportedTarget.ifBlank { "device" })

        // Restore local $0 attachments into mizan_attachments/ and entity logos/avatars into mizan_media/
        val restoredAttCount = restoreEmbeddedAttachmentAndMediaEntries(context, bundle.attachments)

        val subscriptionActive = restoredLicense != null &&
            restoredLicense.planTier != "free" &&
            restoredLicense.signedActivationCode.isNotBlank()

        return@withContext PortableRestoreResult(
            bundle = bundle,
            restoredCompaniesCount = companies.size,
            subscriptionPreserved = subscriptionActive,
            ownerFullName = bundle.localAccount?.fullName ?: bundle.activeCompanyNameAr,
            restoredAttachmentsCount = restoredAttCount
        )
    }

    /**
     * 7-Step Atomic Swap & Post-Open Verification Protocol (pure JVM-testable):
     * Keeps rollbackFile (plus -wal/-shm sidecars) intact UNTIL AFTER [openAndVerify] completes cleanly.
     * On ANY failure during file swap, Room opening, PRAGMA integrity_check, PRAGMA foreign_key_check,
     * or double-entry balance validation, restores the original database byte-for-byte before rethrowing.
     */
    fun <T> executeAtomicFileSwapAndVerify(
        dbFile: File,
        newDbBytes: ByteArray,
        beforeSwap: () -> Unit = {},
        openAndVerify: () -> T,
        beforeRollback: () -> Unit = {}
    ): T {
        dbFile.parentFile?.mkdirs()
        val stagingFile = File(dbFile.parentFile, "${dbFile.name}.staging")
        val rollbackFile = File(dbFile.parentFile, "${dbFile.name}.rollback")
        val walFile = File("${dbFile.path}-wal")
        val shmFile = File("${dbFile.path}-shm")
        val rollbackWal = File(dbFile.parentFile, "${dbFile.name}.rollback-wal")
        val rollbackShm = File(dbFile.parentFile, "${dbFile.name}.rollback-shm")

        stagingFile.writeBytes(newDbBytes)
        beforeSwap()

        val hadOriginalDb = dbFile.exists()
        try {
            if (hadOriginalDb) {
                dbFile.copyTo(rollbackFile, overwrite = true)
            }
            if (walFile.exists()) {
                walFile.copyTo(rollbackWal, overwrite = true)
            }
            if (shmFile.exists()) {
                shmFile.copyTo(rollbackShm, overwrite = true)
            }

            // Clean WAL/SHM sidecars so SQLite opens the restored snapshot without stale WAL frames
            walFile.delete()
            shmFile.delete()

            if (dbFile.exists()) {
                dbFile.delete()
            }
            if (!stagingFile.renameTo(dbFile)) {
                stagingFile.copyTo(dbFile, overwrite = true)
                stagingFile.delete()
            }

            // Open & run live SQLite integrity + foreign key + ledger balance verification BEFORE deleting rollback
            val verifiedResult = openAndVerify()

            // Commit: verification passed 100% — safe to discard rollback files
            rollbackFile.delete()
            rollbackWal.delete()
            rollbackShm.delete()
            stagingFile.delete()
            return verifiedResult
        } catch (ex: Exception) {
            runCatching { beforeRollback() }
            runCatching {
                walFile.delete()
                shmFile.delete()
                if (rollbackFile.exists()) {
                    rollbackFile.copyTo(dbFile, overwrite = true)
                    rollbackFile.delete()
                } else if (!hadOriginalDb) {
                    dbFile.delete()
                }
                if (rollbackWal.exists()) {
                    rollbackWal.copyTo(walFile, overwrite = true)
                    rollbackWal.delete()
                }
                if (rollbackShm.exists()) {
                    rollbackShm.copyTo(shmFile, overwrite = true)
                    rollbackShm.delete()
                }
                stagingFile.delete()
            }
            if (ex is LedgerConstraintException) {
                throw ex
            }
            throw LedgerConstraintException(
                "500_RESTORE_ROLLBACK",
                "فشل التحقق من سلامة قاعدة البيانات المستعادة؛ تم التراجع التلقائي والإبقاء على بياناتك الأصلية بأمان (${ex.message ?: "error"})"
            )
        }
    }

    /**
     * Runs live SQLite integrity, foreign-key, and strict double-entry per-entry & per-currency
     * balance verification on a freshly opened restored [MizanDatabase].
     */
    fun verifyRestoredDatabaseIntegrity(db: MizanDatabase) {
        val sqliteDb = db.openHelper.writableDatabase

        // 1. PRAGMA integrity_check must return a single row "ok"
        sqliteDb.query(SimpleSQLiteQuery("PRAGMA integrity_check")).use { cursor ->
            if (!cursor.moveToFirst()) {
                throw LedgerConstraintException("409_SQLITE_INTEGRITY", "فشل فحص سلامة SQLite (integrity_check فارغ)")
            }
            val result = cursor.getString(0)?.trim()?.lowercase().orEmpty()
            if (result != "ok" || cursor.count != 1) {
                throw LedgerConstraintException("409_SQLITE_INTEGRITY", "قاعدة البيانات المستعادة تالفة (integrity_check=$result)")
            }
        }

        // 2. PRAGMA foreign_key_check must return zero violations
        sqliteDb.query(SimpleSQLiteQuery("PRAGMA foreign_key_check")).use { cursor ->
            if (cursor.moveToFirst()) {
                val tbl = cursor.getString(0).orEmpty()
                throw LedgerConstraintException("409_FK_VIOLATION", "تعارض مفاتيح أجنبية في النسخة المستعادة ($tbl)")
            }
        }

        // 3. Per-entry base-currency double-entry balance check (SUM(baseAmountMinor) == 0)
        sqliteDb.query(
            SimpleSQLiteQuery(
                "SELECT journalEntryId, SUM(baseAmountMinor) FROM postings GROUP BY journalEntryId HAVING SUM(baseAmountMinor) != 0 LIMIT 1"
            )
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                val jeId = cursor.getString(0).orEmpty()
                val diff = cursor.getLong(1)
                throw LedgerConstraintException(
                    "409_UNBALANCED_LEDGER",
                    "القيد ($jeId) غير متوازن بعملة الأساس (فرق=$diff)؛ تم إلغاء الاستعادة والرجوع للنسخة الأصلية"
                )
            }
        }

        // 4. Per-entry AND per-currency balance check (SUM(amountMinor) == 0 for every currency in every entry)
        sqliteDb.query(
            SimpleSQLiteQuery(
                "SELECT journalEntryId, currencyCode, SUM(amountMinor) FROM postings GROUP BY journalEntryId, currencyCode HAVING SUM(amountMinor) != 0 LIMIT 1"
            )
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                val jeId = cursor.getString(0).orEmpty()
                val cur = cursor.getString(1).orEmpty()
                val diff = cursor.getLong(2)
                throw LedgerConstraintException(
                    "409_UNBALANCED_CURRENCY",
                    "القيد ($jeId) غير متوازن في العملة $cur (فرق=$diff)؛ تم إلغاء الاستعادة والرجوع للنسخة الأصلية"
                )
            }
        }
    }
}
