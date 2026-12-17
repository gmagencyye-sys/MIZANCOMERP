package com.example.ui.screens

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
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
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.repository.MediaIdentityRepository
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.DocumentAttachmentsViewModel
import com.example.ui.viewmodel.MizanUiState
import java.io.File

@Composable
fun DocumentAttachmentsSheet(
    state: MizanUiState,
    strings: MizanStrings,
    entityType: String,
    entityId: String,
    documentTitle: String,
    attachmentsViewModel: DocumentAttachmentsViewModel,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val allAttachments by attachmentsViewModel.allAttachments.collectAsStateWithLifecycle()
    val uiState by attachmentsViewModel.uiState.collectAsStateWithLifecycle()

    val itemAttachments = remember(allAttachments, entityType, entityId) {
        allAttachments.filter { it.entityType == entityType && it.entityId == entityId }
    }
    val canAttach = remember(state.activeUser) {
        RbacEngine.hasPermission(state.activeUser, MizanPermission.COMMERCIAL_INVOICE) ||
            RbacEngine.hasPermission(state.activeUser, MizanPermission.LEDGER_POST)
    }
    val canDelete = remember(state.activeUser) {
        RbacEngine.hasPermission(state.activeUser, MizanPermission.LEDGER_POST)
    }
    var caption by remember { mutableStateOf("") }
    var cameraNotice by remember { mutableStateOf<String?>(null) }
    var pendingCameraFile by remember { mutableStateOf<File?>(null) }
    var pendingCameraUri by remember { mutableStateOf<Uri?>(null) }

    // Zero-permission Android Photo Picker (Google Play Policy compliant)
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri != null) {
            cameraNotice = null
            attachmentsViewModel.attachFromUri(
                context = context,
                companyId = state.activeCompanyId,
                entityType = entityType,
                entityId = entityId,
                sourceUri = uri,
                caption = caption,
                actorUserId = state.activeActorId
            )
            caption = ""
        }
    }

    // Zero-permission SAF Document Picker for PDFs/receipts
    val docPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            cameraNotice = null
            attachmentsViewModel.attachFromUri(
                context = context,
                companyId = state.activeCompanyId,
                entityType = entityType,
                entityId = entityId,
                sourceUri = uri,
                caption = caption,
                actorUserId = state.activeActorId
            )
            caption = ""
        }
    }

    // On-demand Camera Capture via confined FileProvider cache URI (OD-2026-12-13-04)
    val takePictureLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { success ->
        val uri = pendingCameraUri
        val file = pendingCameraFile
        pendingCameraUri = null
        pendingCameraFile = null
        if (success && uri != null) {
            cameraNotice = null
            attachmentsViewModel.attachFromUri(
                context = context,
                companyId = state.activeCompanyId,
                entityType = entityType,
                entityId = entityId,
                sourceUri = uri,
                caption = caption,
                actorUserId = state.activeActorId
            )
            caption = ""
        }
        runCatching { file?.delete() }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            runCatching {
                val (file, uri) = MediaIdentityRepository.createTempCameraCaptureUri(context)
                pendingCameraFile = file
                pendingCameraUri = uri
                takePictureLauncher.launch(uri)
            }.onFailure {
                cameraNotice = strings.pick("تعذّر تشغيل الكاميرا على هذا الجهاز.", "Could not launch camera on this device.")
            }
        } else {
            cameraNotice = strings.pick(
                "تم رفض إذن الكاميرا — يمكنك المتابعة بإرفاق صورة أو ملف من الجهاز.",
                "Camera permission denied — you can still attach a photo or file from the device."
            )
        }
    }

    LaunchedEffect(entityId) {
        attachmentsViewModel.clearFeedback()
        cameraNotice = null
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.95f)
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
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.pick("مرفقات المستند المحلية ($0)", "Local Document Attachments ($0)"),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = documentTitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                MizanStatusBadge(
                    label = strings.pick(
                        "تُحفظ محلياً بأمان وتُضمَّن مشفّرة تلقائياً داخل ملف النسخة الاحتياطية .mizanbak",
                        "Stored locally on device and encrypted automatically inside .mizanbak backups"
                    ),
                    containerColor = semantic.infoContainer,
                    contentColor = semantic.info
                )

                if (canAttach) {
                    OutlinedTextField(
                        value = caption,
                        onValueChange = { caption = it },
                        label = { Text(strings.pick("وصف المرفق (اختياري)", "Attachment Caption (optional)")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = {
                                photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                            },
                            enabled = !uiState.isBusy,
                            modifier = Modifier.weight(1f).height(48.dp).testTag("btn_attach_photo")
                        ) {
                            Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(4.dp))
                            Text(strings.pick("صورة", "Photo"), maxLines = 1)
                        }
                        FilledTonalButton(
                            onClick = {
                                cameraNotice = null
                                val granted = ContextCompat.checkSelfPermission(
                                    context,
                                    Manifest.permission.CAMERA
                                ) == PackageManager.PERMISSION_GRANTED
                                if (granted) {
                                    runCatching {
                                        val (file, uri) = MediaIdentityRepository.createTempCameraCaptureUri(context)
                                        pendingCameraFile = file
                                        pendingCameraUri = uri
                                        takePictureLauncher.launch(uri)
                                    }.onFailure {
                                        cameraNotice = strings.pick("تعذّر تشغيل الكاميرا.", "Unable to launch camera.")
                                    }
                                } else {
                                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                                }
                            },
                            enabled = !uiState.isBusy,
                            modifier = Modifier.weight(1f).height(48.dp).testTag("btn_attach_camera")
                        ) {
                            Icon(Icons.Default.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(4.dp))
                            Text(strings.pick("كاميرا", "Camera"), maxLines = 1)
                        }
                        OutlinedButton(
                            onClick = {
                                docPicker.launch(arrayOf("application/pdf", "image/*", "*/*"))
                            },
                            enabled = !uiState.isBusy,
                            modifier = Modifier.weight(1f).height(48.dp).testTag("btn_attach_file")
                        ) {
                            Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(4.dp))
                            Text(strings.pick("ملف", "File"), maxLines = 1)
                        }
                    }
                    cameraNotice?.let { MizanStatusBadge(it, semantic.warningContainer, semantic.warning) }
                }

                HorizontalDivider()

                if (itemAttachments.isEmpty()) {
                    Text(
                        text = strings.pick("لا توجد مرفقات لهذا المستند بعد.", "No attachments linked to this document yet."),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    itemAttachments.forEach { att ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(att.fileName, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    if (att.caption.isNotBlank()) {
                                        Text(att.caption, style = MaterialTheme.typography.bodySmall)
                                    }
                                    val kb = (att.sizeBytes / 1024L).coerceAtLeast(1L)
                                    Text(
                                        "${kb} KB • ${att.mimeType.substringAfterLast('/')} • #${att.sha256Hex.take(8)}",
                                        style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Row {
                                    IconButton(
                                        onClick = {
                                            attachmentsViewModel.buildOpenIntent(
                                                context = context,
                                                attachment = att,
                                                activeCompanyId = state.activeCompanyId,
                                                actor = state.activeUser
                                            ).onSuccess { intent ->
                                                runCatching { context.startActivity(Intent.createChooser(intent, att.fileName)) }
                                            }
                                        }
                                    ) {
                                        Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = strings.pick("فتح", "Open"))
                                    }
                                    IconButton(
                                        onClick = {
                                            attachmentsViewModel.buildShareIntent(
                                                context = context,
                                                attachment = att,
                                                activeCompanyId = state.activeCompanyId,
                                                actor = state.activeUser
                                            ).onSuccess { intent ->
                                                runCatching { context.startActivity(Intent.createChooser(intent, att.fileName)) }
                                            }
                                        }
                                    ) {
                                        Icon(Icons.Default.Share, contentDescription = strings.pick("مشاركة", "Share"))
                                    }
                                    if (canDelete) {
                                        IconButton(
                                            onClick = {
                                                attachmentsViewModel.deleteAttachment(context, state.activeCompanyId, att.id, state.activeActorId)
                                            }
                                        ) {
                                            Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف", "Delete"))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                uiState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }
            }
        }
    }
}
