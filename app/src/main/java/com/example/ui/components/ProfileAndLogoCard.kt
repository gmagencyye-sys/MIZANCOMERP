package com.example.ui.components

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Business
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.repository.MediaIdentityRepository
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import java.io.File

/**
 * MIZAN ERP — User Profile Avatar & Active Company Logo Card (OD-2026-12-13-04)
 *
 * - Uses zero-permission Android Photo Picker (`PickVisualMedia(ImageOnly)`) and on-demand Camera capture.
 * - Enforces dedicated RBAC:
 *   - User Avatar: self-service for any active user (`PROFILE_AVATAR_MANAGE`).
 *   - Company Logo: Owner/Admin only (`ENTITY_LOGO_MANAGE`).
 * - Stores validated JPEG/PNG/WEBP (<= 5 MiB, magic-byte checked) privately inside `filesDir/mizan_media/`.
 */
@Composable
fun ProfileAndLogoCard(
    state: MizanUiState,
    strings: MizanStrings
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val mediaRev by MediaIdentityRepository.revision.collectAsStateWithLifecycle()

    val activeUser = state.activeUser
    val activeCompany = state.activeCompany
    val canEditAvatar = remember(activeUser) {
        RbacEngine.hasPermission(activeUser, MizanPermission.PROFILE_AVATAR_MANAGE)
    }
    val canEditLogo = remember(activeUser) {
        RbacEngine.hasPermission(activeUser, MizanPermission.ENTITY_LOGO_MANAGE)
    }

    val avatarMeta = remember(activeUser?.id, mediaRev) {
        activeUser?.id?.let { MediaIdentityRepository.getUserAvatar(context, it) }
    }
    val logoMeta = remember(activeCompany?.id, mediaRev) {
        activeCompany?.id?.let { MediaIdentityRepository.getCompanyLogo(context, it) }
    }
    val avatarBitmap = remember(avatarMeta?.absolutePath, avatarMeta?.sha256Hex) {
        decodeBoundedBitmap(avatarMeta?.absolutePath)
    }
    val logoBitmap = remember(logoMeta?.absolutePath, logoMeta?.sha256Hex) {
        decodeBoundedBitmap(logoMeta?.absolutePath)
    }

    var statusMsg by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var pendingCaptureTarget by remember { mutableStateOf<String?>(null) } // "avatar" | "logo"
    var pendingCaptureFile by remember { mutableStateOf<File?>(null) }
    var pendingCaptureUri by remember { mutableStateOf<Uri?>(null) }

    fun handlePickedUri(target: String, uri: Uri) {
        errorMsg = null
        statusMsg = null
        runCatching {
            if (target == "avatar") {
                MediaIdentityRepository.saveUserAvatarFromUri(
                    context = context,
                    actor = activeUser,
                    targetUserId = activeUser?.id.orEmpty(),
                    sourceUri = uri
                )
                statusMsg = strings.pick("تم تحديث صورة الملف الشخصي بأمان.", "Profile avatar updated securely.")
            } else {
                MediaIdentityRepository.saveCompanyLogoFromUri(
                    context = context,
                    actor = activeUser,
                    companyId = activeCompany?.id.orEmpty(),
                    sourceUri = uri
                )
                statusMsg = strings.pick("تم تحديث شعار المنشأة بأمان.", "Company logo updated securely.")
            }
        }.onFailure { err ->
            errorMsg = err.message ?: strings.pick("فشل حفظ الصورة.", "Failed to store image.")
        }
    }

    val avatarPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) handlePickedUri("avatar", uri)
    }

    val logoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) handlePickedUri("logo", uri)
    }

    val takePictureLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { success ->
        val uri = pendingCaptureUri
        val target = pendingCaptureTarget
        val file = pendingCaptureFile
        pendingCaptureUri = null
        pendingCaptureTarget = null
        pendingCaptureFile = null
        if (success && uri != null && target != null) {
            handlePickedUri(target, uri)
        }
        runCatching { file?.delete() }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val target = pendingCaptureTarget
        if (granted && target != null) {
            runCatching {
                val (file, uri) = MediaIdentityRepository.createTempCameraCaptureUri(context)
                pendingCaptureFile = file
                pendingCaptureUri = uri
                takePictureLauncher.launch(uri)
            }.onFailure {
                pendingCaptureTarget = null
                errorMsg = strings.pick("تعذّر فتح الكاميرا على هذا الجهاز.", "Could not launch camera on this device.")
            }
        } else {
            pendingCaptureTarget = null
            errorMsg = strings.pick(
                "تم رفض إذن الكاميرا. يمكنك استخدام اختيار صورة من الجهاز دون صلاحيات إضافية.",
                "Camera permission denied. You can still use the zero-permission Photo Picker."
            )
        }
    }

    fun startCameraCapture(target: String) {
        errorMsg = null
        statusMsg = null
        pendingCaptureTarget = target
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            runCatching {
                val (file, uri) = MediaIdentityRepository.createTempCameraCaptureUri(context)
                pendingCaptureFile = file
                pendingCaptureUri = uri
                takePictureLauncher.launch(uri)
            }.onFailure {
                pendingCaptureTarget = null
                errorMsg = strings.pick("تعذّر فتح الكاميرا على هذا الجهاز.", "Could not launch camera on this device.")
            }
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    MizanSectionHeader(
        title = strings.pick("الهوية البصرية — صورة الملف وشعار المنشأة", "Visual Identity — Profile Avatar & Company Logo"),
        subtitle = strings.pick(
            "تخزين خاص آمن (JPEG/PNG/WEBP حتى 5 ميجابايت) بصلاحيات منفصلة لكل من المستخدم والمنشأة",
            "Private verified storage (JPEG/PNG/WEBP <= 5 MB) with dedicated user & entity RBAC"
        )
    )
    Spacer(Modifier.height(4.dp))

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("settings_profile_logo_card")
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // 1. User Profile Avatar Row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center
                ) {
                    if (avatarBitmap != null) {
                        Image(
                            bitmap = avatarBitmap,
                            contentDescription = strings.pick("صورة الملف الشخصي", "User Profile Avatar"),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Default.Person,
                            contentDescription = strings.pick("صورة الملف الشخصي", "User Profile Avatar"),
                            tint = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.size(28.dp)
                        )
                    }
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = strings.pick("صورة الملف الشخصي", "Profile Avatar"),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = activeUser?.let { if (state.isArabic) it.displayNameAr else it.displayNameEn }
                            ?: strings.pick("المستخدم النشط", "Active User"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (avatarMeta != null) {
                        Text(
                            text = "${(avatarMeta.sizeBytes / 1024L).coerceAtLeast(1L)} KB • #${avatarMeta.sha256Hex.take(8)}",
                            style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                if (avatarMeta != null && canEditAvatar && activeUser != null) {
                    IconButton(
                        onClick = {
                            runCatching {
                                MediaIdentityRepository.removeUserAvatar(context, activeUser, activeUser.id)
                                statusMsg = strings.pick("تمت إزالة صورة الملف الشخصي.", "Profile avatar removed.")
                            }
                        },
                        modifier = Modifier.testTag("btn_remove_user_avatar")
                    ) {
                        Icon(
                            imageVector = Icons.Default.DeleteOutline,
                            contentDescription = strings.pick("حذف الصورة", "Remove Avatar"),
                            tint = semantic.negative
                        )
                    }
                }
            }

            if (canEditAvatar) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(
                        onClick = {
                            avatarPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("btn_pick_user_avatar")
                    ) {
                        Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("اختيار صورة", "Pick Photo"), maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = { startCameraCapture("avatar") },
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("btn_camera_user_avatar")
                    ) {
                        Icon(Icons.Default.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("تصوير", "Camera"), maxLines = 1)
                    }
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            // 2. Company / Accounting Entity Logo Row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(MaterialTheme.colorScheme.secondaryContainer),
                    contentAlignment = Alignment.Center
                ) {
                    if (logoBitmap != null) {
                        Image(
                            bitmap = logoBitmap,
                            contentDescription = strings.pick("شعار المنشأة", "Company Logo"),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Default.Business,
                            contentDescription = strings.pick("شعار المنشأة", "Company Logo"),
                            tint = MaterialTheme.colorScheme.onSecondaryContainer,
                            modifier = Modifier.size(28.dp)
                        )
                    }
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = strings.pick("شعار المنشأة / الشركة", "Company / Entity Logo"),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = activeCompany?.let { if (state.isArabic) it.legalNameAr else it.legalNameEn }
                            ?: strings.pick("لا توجد منشأة نشطة", "No active company"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (logoMeta != null) {
                        Text(
                            text = "${(logoMeta.sizeBytes / 1024L).coerceAtLeast(1L)} KB • #${logoMeta.sha256Hex.take(8)}",
                            style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                if (logoMeta != null && canEditLogo && activeCompany != null) {
                    IconButton(
                        onClick = {
                            runCatching {
                                MediaIdentityRepository.removeCompanyLogo(context, activeUser, activeCompany.id)
                                statusMsg = strings.pick("تمت إزالة شعار المنشأة.", "Company logo removed.")
                            }
                        },
                        modifier = Modifier.testTag("btn_remove_company_logo")
                    ) {
                        Icon(
                            imageVector = Icons.Default.DeleteOutline,
                            contentDescription = strings.pick("حذف الشعار", "Remove Logo"),
                            tint = semantic.negative
                        )
                    }
                }
            }

            if (canEditLogo) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(
                        onClick = {
                            logoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("btn_pick_company_logo")
                    ) {
                        Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("اختيار شعار", "Pick Logo"), maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = { startCameraCapture("logo") },
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("btn_camera_company_logo")
                    ) {
                        Icon(Icons.Default.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("تصوير", "Camera"), maxLines = 1)
                    }
                }
            } else {
                MizanStatusBadge(
                    label = strings.pick(
                        "تعديل شعار المنشأة محصور بالمالك أو مدير النظام فقط",
                        "Company logo updates are restricted to Owner / Admin roles"
                    ),
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            statusMsg?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
            errorMsg?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }
        }
    }
}

private fun decodeBoundedBitmap(path: String?): ImageBitmap? {
    if (path.isNullOrBlank()) return null
    return runCatching {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, opts)
        val maxSide = maxOf(opts.outWidth, opts.outHeight)
        val sample = if (maxSide > 512) (maxSide / 256).coerceAtLeast(1) else 1
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
        BitmapFactory.decodeFile(path, decodeOpts)?.asImageBitmap()
    }.getOrNull()
}
