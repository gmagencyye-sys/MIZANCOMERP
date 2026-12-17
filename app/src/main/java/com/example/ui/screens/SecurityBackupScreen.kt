package com.example.ui.screens

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Backup
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.credentials.CredentialManager
import com.example.data.cloud.CloudWorkspaceMember
import com.example.data.cloud.launchInteractiveGoogleSignIn
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.WorkspaceInviteEntity
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.AccountBackupUiState
import com.example.ui.viewmodel.CloudSyncUiState
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.TeamInvitesUiState
import java.time.LocalDate
import kotlinx.coroutines.launch

@Composable
fun SecurityBackupScreen(
    state: MizanUiState,
    strings: MizanStrings,
    cloudState: CloudSyncUiState,
    teamState: TeamInvitesUiState,
    backupState: AccountBackupUiState = AccountBackupUiState(),
    lastBackupAtIso: String = "",
    lastBackupTarget: String = "",
    localInvites: List<WorkspaceInviteEntity>,
    cloudMembers: List<CloudWorkspaceMember>,
    onSyncActiveCompanyToCloud: () -> Unit,
    onGenerateEmployeeInvite: (String, String, String?) -> Unit,
    onRevokeInvite: (WorkspaceInviteEntity) -> Unit,
    onUpdateCloudMember: (String, String, String, Boolean) -> Unit,
    onSwitchUserWithPin: (String, String, () -> Unit) -> Unit,
    onCreateLocalUser: (String, String, String, MizanRole, String, () -> Unit) -> Unit,
    onToggleUserActive: (String) -> Unit,
    onSetMakerChecker: (Boolean) -> Unit,
    onUpdatePostingMap: (String, String, String, String) -> Unit,
    onExportBackup: (Context, String, (Intent) -> Unit) -> Unit,
    onVerifyBackupDrill: (Context, String, String) -> Unit,
    onExportPortableBackupToSaf: (Context, Uri, String, String) -> Unit = { _, _, _, _ -> },
    onExportPortableBackupToDriveShare: (Context, String) -> Unit = { _, _ -> },
    onRestorePortableBackupFromSaf: (Context, Uri, String) -> Unit = { _, _, _ -> },
    onClearBackupStatus: () -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val credentialManager = remember(context) { CredentialManager.create(context) }
    val semantic = LocalMizanSemanticColors.current
    var userToLogin by remember { mutableStateOf<LocalUserEntity?>(null) }
    var showCreateUser by remember { mutableStateOf(false) }
    var showCreateInvite by remember { mutableStateOf(false) }
    var showExportDialog by remember { mutableStateOf(false) }
    var verifyFileName by remember { mutableStateOf<String?>(null) }
    var editingMap by remember { mutableStateOf<PostingMapEntity?>(null) }
    var recoveryKey by remember { mutableStateOf<String?>(null) }
    var googleSignInError by remember { mutableStateOf<String?>(null) }

    // Dual Portable .mizanbak v3 SAF Launchers (Phone Storage + Google Drive)
    var pendingSafTargetUri by remember { mutableStateOf<Uri?>(null) }
    var pendingSafRestoreUri by remember { mutableStateOf<Uri?>(null) }
    var showDriveSharePassphraseDialog by remember { mutableStateOf(false) }

    val createSafBackupLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { uri ->
        if (uri != null) pendingSafTargetUri = uri
    }

    val openSafRestoreLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) pendingSafRestoreUri = uri
    }

    androidx.compose.runtime.LaunchedEffect(backupState.pendingShareIntent) {
        backupState.pendingShareIntent?.let { intent ->
            runCatching { context.startActivity(intent) }
        }
    }

    val accountById = remember(state.core.accounts) { state.core.accounts.associateBy { it.id } }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("security_backup_screen"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 0. Cloud Sync, Zero-Loss Local-to-Cloud Upgrade & Multi-Phone Employee Invites
        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
                modifier = Modifier.testTag("cloud_sync_upgrade_card")
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = if (cloudState.isSignedIn) Icons.Default.CloudDone else Icons.Default.CloudSync,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary
                            )
                            Text(
                                text = strings.pick("المزامنة السحابية وتعدد الهواتف", "Cloud Sync & Multi-Phone Access"),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        MizanStatusBadge(
                            label = if (cloudState.isSignedIn) strings.pick("متصل بجوجل", "Linked") else strings.pick("محلي فقط", "Local Only"),
                            containerColor = if (cloudState.isSignedIn) semantic.positiveContainer else semantic.warningContainer,
                            contentColor = if (cloudState.isSignedIn) semantic.positive else semantic.warning
                        )
                    }

                    if (cloudState.isSignedIn) {
                        Text(
                            text = "${cloudState.userDisplayName.orEmpty()} (${cloudState.userEmail.orEmpty()})",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = onSyncActiveCompanyToCloud,
                                enabled = !cloudState.isSyncing && state.activeCompany?.isDemo != true,
                                modifier = Modifier.weight(1f).testTag("btn_sync_cloud_now")
                            ) {
                                if (cloudState.isSyncing) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                                } else {
                                    Icon(Icons.Default.CloudSync, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text(strings.pick("مزامنة الآن", "Sync Now"))
                                }
                            }
                            FilledTonalButton(
                                onClick = { showCreateInvite = true },
                                enabled = state.activeCompany?.isDemo != true,
                                modifier = Modifier.weight(1f).testTag("btn_create_employee_invite")
                            ) {
                                Icon(Icons.Default.GroupAdd, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(strings.pick("دعوة موظف", "Invite Staff"))
                            }
                        }
                    } else {
                        Text(
                            text = strings.pick(
                                "رقّ حسابك المحلي إلى السحابة عبر حساب جوجل دون فقدان أي قيد أو فاتورة لتشغيل منشأتك من أي هاتف ودعوة موظفيك.",
                                "Upgrade your local account to Google Cloud with zero data loss to sync across phones and invite staff."
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Button(
                            onClick = {
                                googleSignInError = null
                                launchInteractiveGoogleSignIn(
                                    context = context,
                                    credentialManager = credentialManager,
                                    scope = scope,
                                    onAuthSuccess = { onSyncActiveCompanyToCloud() },
                                    onAuthError = { googleSignInError = it }
                                )
                            },
                            modifier = Modifier.fillMaxWidth().testTag("btn_upgrade_local_to_google")
                        ) {
                            Icon(Icons.Default.CloudSync, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(strings.pick("ربط بحساب جوجل والمزامنة (بدون فقدان بيانات)", "Link Google & Zero-Loss Cloud Sync"))
                        }
                    }

                    cloudState.lastSyncSummary?.let { msg ->
                        Text(msg, style = MaterialTheme.typography.bodySmall, color = semantic.positive)
                    }
                    (cloudState.errorMessage ?: teamState.errorMessage ?: googleSignInError)?.let { err ->
                        Text(err, style = MaterialTheme.typography.bodySmall, color = semantic.negative)
                    }
                    teamState.statusMessage?.let { msg ->
                        Text(msg, style = MaterialTheme.typography.bodySmall, color = semantic.positive)
                    }
                }
            }
        }

        // Cloud 6-Digit Employee Invites List
        if (localInvites.isNotEmpty()) {
            item {
                MizanSectionHeader(
                    title = strings.pick("أكواد دعوة الموظفين (6 خانات — استخدام واحد)", "Employee 6-Digit Invite Codes"),
                    subtitle = strings.pick("شارك الرمز مع الموظف ليدخل من هاتفه بصلاحيته المحددة فقط", "Share code with employee to join from their phone")
                )
            }
            items(localInvites.take(8), key = { it.id }) { inv ->
                val roleObj = MizanRole.fromDb(inv.role)
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${inv.inviteCode} • ${inv.employeeNameAr}",
                                style = MizanMonoNumericStyle.copy(fontSize = 14.sp),
                                color = MaterialTheme.colorScheme.primary
                            )
                            Text(
                                text = "${if (state.isArabic) roleObj.labelAr else roleObj.labelEn} • ${inv.status}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (inv.status == "active") {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                OutlinedButton(
                                    onClick = {
                                        val shareText = if (state.isArabic) {
                                            "دعوة للانضمام إلى ${state.activeCompany?.legalNameAr ?: "ميزان"} بدور ${roleObj.labelAr}.\nرمز الدعوة (استخدام واحد): ${inv.inviteCode}\nافتح تطبيق ميزان ERP واختر (الانضمام برمز دعوة موظف)."
                                        } else {
                                            "You are invited to ${state.activeCompany?.legalNameEn ?: "Mizan"} as ${roleObj.labelEn}. One-time Invite Code: ${inv.inviteCode}"
                                        }
                                        val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                            type = "text/plain"
                                            putExtra(Intent.EXTRA_TEXT, shareText)
                                        }
                                        context.startActivity(Intent.createChooser(shareIntent, strings.pick("مشاركة رمز الدعوة", "Share Invite Code")))
                                    }
                                ) {
                                    Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(15.dp))
                                }
                                TextButton(onClick = { onRevokeInvite(inv) }) {
                                    Text(strings.pick("إلغاء", "Revoke"))
                                }
                            }
                        }
                    }
                }
            }
        }

        // Cloud Workspace Members (Instant Role & Suspend Controls)
        if (cloudMembers.isNotEmpty()) {
            item {
                MizanSectionHeader(
                    title = strings.pick("فريق العمل السحابي المرتبط (${cloudMembers.size})", "Connected Cloud Team (${cloudMembers.size})"),
                    subtitle = strings.pick("يمكن للمالك تعديل صلاحية أي موظف أو إيقاف وصوله فوراً", "Owner can edit role or suspend access immediately")
                )
            }
            items(cloudMembers, key = { it.uid }) { member ->
                val wsId = state.activeCompany?.cloudWorkspaceId.orEmpty()
                val roleObj = MizanRole.fromDb(member.role)
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(member.displayNameAr.ifBlank { member.email }, style = MaterialTheme.typography.titleSmall)
                            Text(
                                text = "${if (state.isArabic) roleObj.labelAr else roleObj.labelEn} • ${if (member.active) strings.pick("نشط", "Active") else strings.pick("موقوف", "Suspended")}",
                                style = MaterialTheme.typography.bodySmall,
                                color = if (member.active) semantic.positive else semantic.negative
                            )
                        }
                        if (member.role != "owner" && wsId.isNotBlank()) {
                            TextButton(
                                onClick = {
                                    onUpdateCloudMember(wsId, member.uid, member.role, !member.active)
                                }
                            ) {
                                Text(if (member.active) strings.pick("إيقاف فوري", "Suspend") else strings.pick("إعادة تفعيل", "Restore"))
                            }
                        }
                    }
                }
            }
        }

        // Active Session & SQLite Triggers Health Banner
        item {
            val activeRole = state.activeUser?.let { MizanRole.fromDb(it.role) } ?: MizanRole.VIEWER
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.3f))
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Security, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Text(
                                text = state.activeUser?.let { if (state.isArabic) it.displayNameAr else it.displayNameEn } ?: "-",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        MizanStatusBadge(
                            label = if (state.isArabic) activeRole.labelAr else activeRole.labelEn,
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary
                        )
                    }
                    Text(
                        text = strings.pick(
                            "حماية SQLite Triggers مفعّلة (منع UPDATE/DELETE على القيود والتدقيق + قفل دقة العملات) • Deny-by-Default RBAC",
                            "SQLite Integrity Triggers ACTIVE (append-only ledger/audit + currency scale lock) • Deny-by-Default RBAC"
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                    HorizontalDivider(color = MaterialTheme.colorScheme.primary.copy(alpha = 0.2f))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(strings.pick("فرض الصانع والمدقق (Maker-Checker)", "Enforce Maker-Checker"), style = MaterialTheme.typography.titleSmall)
                            Text(
                                text = strings.pick("يمنع منشئ المسير أو الإشعار من اعتماده بنفسه.", "Prevents self-approval of payroll, claims & credit notes."),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Switch(
                            checked = state.makerCheckerEnabled,
                            onCheckedChange = onSetMakerChecker,
                            modifier = Modifier.testTag("switch_maker_checker")
                        )
                    }
                }
            }
        }

        // Local RBAC Users Switcher & Management
        item {
            MizanSectionHeader(
                title = strings.pick("المستخدمون والأدوار (تبديل بـ PIN)", "RBAC Users & PIN Switching"),
                subtitle = strings.pick("رموز PIN التجريبية: مالك 1111 • مدير 2222 • محاسب 3333 • كاشير 4444 • مراجع 5555", "Demo PINs: Owner 1111 • Admin 2222 • Acc 3333 • POS 4444 • Viewer 5555"),
                trailing = {
                    FilledTonalButton(onClick = { showCreateUser = true }, modifier = Modifier.testTag("btn_add_user")) {
                        Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(strings.pick("مستخدم", "User"))
                    }
                }
            )
        }

        items(state.enterprise.localUsers, key = { it.id }) { user ->
            val role = MizanRole.fromDb(user.role)
            val isCurrent = state.activeUser?.id == user.id
            Card(
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        Icon(Icons.Default.Person, contentDescription = null, tint = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                        Column {
                            Text(if (state.isArabic) user.displayNameAr else user.displayNameEn, style = MaterialTheme.typography.titleSmall)
                            Text(
                                text = "@${user.username} • ${if (state.isArabic) role.labelAr else role.labelEn}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (isCurrent) {
                            MizanStatusBadge(strings.pick("نشط", "ACTIVE"), semantic.positiveContainer, semantic.positive)
                        } else if (user.isActive) {
                            OutlinedButton(
                                onClick = { userToLogin = user },
                                modifier = Modifier.testTag("btn_switch_${user.username}")
                            ) {
                                Text(strings.pick("تبديل", "Switch"))
                            }
                        }
                        TextButton(onClick = { onToggleUserActive(user.id) }) {
                            Text(if (user.isActive) strings.pick("تعطيل", "Disable") else strings.pick("تفعيل", "Enable"))
                        }
                    }
                }
            }
        }

        // Dual Portable .mizanbak v3 Backup & Atomic Restore (Phone Storage SAF + Google Drive)
        item {
            MizanSectionHeader(
                title = strings.pick("النسخ الاحتياطي الشامل والاستعادة (.mizanbak v3)", "Portable Full Backup & Restore (.mizanbak v3)"),
                subtitle = strings.pick(
                    "يحفظ قاعدة بياناتك الكاملة + بطاقة حسابك + كود اشتراكك المدفوع مشفّراً بـ AES-256-GCM ليبقى آمناً حتى بعد حذف التطبيق",
                    "Saves full SQLite DB + Account Identity + Paid Subscription encrypted with AES-256-GCM to survive reinstall"
                )
            )
        }
        item {
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.35f)),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
                modifier = Modifier.testTag("portable_backup_v3_card")
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (lastBackupAtIso.isNotBlank()) {
                        val targetAr = if (lastBackupTarget == "google_drive") "Google Drive" else strings.pick("ذاكرة الهاتف", "Phone Storage")
                        Text(
                            text = strings.pick("آخر نسخة احتياطية: ${lastBackupAtIso.take(16)} ($targetAr)", "Last backup: ${lastBackupAtIso.take(16)} ($targetAr)"),
                            style = MaterialTheme.typography.labelMedium,
                            color = semantic.positive
                        )
                    } else {
                        Text(
                            text = strings.pick("لم يتم أخذ نسخة احتياطية شاملة بعد — نوصي بحفظ نسخة في ذاكرة الهاتف أو Google Drive", "No portable backup yet — save a copy to Phone or Google Drive"),
                            style = MaterialTheme.typography.bodySmall,
                            color = semantic.warning
                        )
                    }

                    backupState.statusMessage?.let { msg ->
                        Text(msg, style = MaterialTheme.typography.bodySmall, color = semantic.positive)
                    }
                    backupState.errorMessage?.let { err ->
                        Text(err, style = MaterialTheme.typography.bodySmall, color = semantic.negative)
                    }

                    Button(
                        enabled = !backupState.isBusy,
                        onClick = {
                            onClearBackupStatus()
                            createSafBackupLauncher.launch("MizanERP_${LocalDate.now()}.mizanbak")
                        },
                        modifier = Modifier.fillMaxWidth().testTag("btn_backup_to_phone_saf")
                    ) {
                        Icon(Icons.Default.FolderOpen, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(strings.pick("حفظ نسخة احتياطية في ذاكرة الهاتف / Drive (SAF)", "Save Backup to Phone / Google Drive (SAF)"))
                    }

                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            enabled = !backupState.isBusy,
                            onClick = {
                                onClearBackupStatus()
                                showDriveSharePassphraseDialog = true
                            },
                            modifier = Modifier.weight(1f).testTag("btn_backup_to_google_drive")
                        ) {
                            Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("رفع إلى Drive", "Save to Drive"))
                        }
                        OutlinedButton(
                            enabled = !backupState.isBusy,
                            onClick = {
                                onClearBackupStatus()
                                openSafRestoreLauncher.launch(arrayOf("*/*"))
                            },
                            modifier = Modifier.weight(1f).testTag("btn_restore_from_saf")
                        ) {
                            Icon(Icons.Default.Restore, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("استعادة نسخة", "Restore Backup"))
                        }
                    }
                }
            }
        }

        // AES-256-GCM Encrypted Backup Vault & Recovery Key
        item {
            MizanSectionHeader(
                title = strings.pick("خزنة النسخ الاحتياطي المشفرة AES-256-GCM", "AES-256-GCM Encrypted Backup Vault"),
                subtitle = strings.pick("تشفير PBKDF2-SHA256 + تحقق Android Keystore + مشاركة FileProvider", "PBKDF2-SHA256 + Keystore verification + zero-permission FileProvider")
            )
        }
        item {
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { showExportDialog = true },
                            modifier = Modifier.weight(1f).testTag("btn_export_encrypted_backup")
                        ) {
                            Icon(Icons.Default.Backup, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("تصدير نسخة مشفرة", "Export Vault"))
                        }
                        OutlinedButton(
                            onClick = { recoveryKey = RbacEngine.generateRecoveryKey() },
                            modifier = Modifier.weight(1f).testTag("btn_generate_recovery_key")
                        ) {
                            Icon(Icons.Default.Key, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("مفتاح استرداد", "Recovery Key"))
                        }
                    }
                    recoveryKey?.let { key ->
                        Surface(shape = RoundedCornerShape(10.dp), color = semantic.infoContainer) {
                            Column(modifier = Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(strings.pick("مفتاح الاسترداد العشوائي (احفظه بمكان آمن):", "Generated 128-bit Recovery Key (store safely):"), style = MaterialTheme.typography.labelSmall)
                                Text(key, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = semantic.info)
                            }
                        }
                    }
                }
            }
        }

        items(state.enterprise.backupRecords.take(6), key = { it.id }) { bak ->
            Card(
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(bak.fileName, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.primary, modifier = Modifier.weight(1f))
                        MizanStatusBadge(
                            label = bak.action.uppercase(),
                            containerColor = if (bak.isBalancedSnapshot) semantic.positiveContainer else semantic.negativeContainer,
                            contentColor = if (bak.isBalancedSnapshot) semantic.positive else semantic.negative
                        )
                    }
                    Text(
                        text = "${bak.encryptionAlgo} • ${bak.recordCount} records • SHA256:${bak.checksumSha256.take(14)}",
                        style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (bak.action == "export") {
                        OutlinedButton(
                            onClick = { verifyFileName = bak.fileName },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Icon(Icons.Default.Verified, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.verifyRestoreDrill)
                        }
                    }
                }
            }
        }

        // Versioned Posting Maps
        item {
            MizanSectionHeader(
                title = strings.pick("خرائط الترحيل الآلي (Posting Maps)", "Versioned Auto-Posting Maps"),
                subtitle = strings.pick("ربط كل حدث تشغيلي بحسابه المحاسبي مع حفظ سجل الإصدارات", "AE-scoped versioned GL control account mappings")
            )
        }

        items(state.enterprise.postingMaps, key = { it.id }) { map ->
            val acc = accountById[map.accountId]
            Card(
                onClick = { editingMap = map },
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("${map.mapKey} (v${map.version})", style = MizanMonoNumericStyle.copy(fontSize = 12.sp), color = MaterialTheme.colorScheme.primary)
                        Text(if (state.isArabic) map.descriptionAr else map.descriptionEn, style = MaterialTheme.typography.bodySmall)
                    }
                    Text(
                        text = acc?.let { "${it.code} ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: map.accountId,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }

    // PIN Login Dialog
    userToLogin?.let { target ->
        var pin by remember(target.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { userToLogin = null },
            title = { Text("${strings.pick("تبديل المستخدم", "Switch User")}: ${if (state.isArabic) target.displayNameAr else target.displayNameEn}") },
            text = {
                OutlinedTextField(
                    value = pin,
                    onValueChange = { pin = it },
                    label = { Text(strings.pick("أدخل رمز PIN", "Enter PIN")) },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("pin_switch_input")
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        onSwitchUserWithPin(target.id, pin) { userToLogin = null }
                    },
                    enabled = pin.length >= 4
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { userToLogin = null }) { Text(strings.cancel) } }
        )
    }

    // Create User Dialog
    if (showCreateUser) {
        var username by remember { mutableStateOf("") }
        var nameAr by remember { mutableStateOf("") }
        var nameEn by remember { mutableStateOf("") }
        var role by remember { mutableStateOf(MizanRole.ACCOUNTANT) }
        var pin by remember { mutableStateOf("1234") }
        AlertDialog(
            onDismissRequest = { showCreateUser = false },
            title = { Text(strings.pick("مستخدم صلاحيات جديد", "New RBAC User")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(username, { username = it }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("الاسم بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("الاسم بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    MizanDropdownField(
                        label = strings.pick("الدور الوظيفي", "Role"),
                        selectedText = if (state.isArabic) role.labelAr else role.labelEn,
                        options = MizanRole.entries,
                        optionLabel = { if (state.isArabic) it.labelAr else it.labelEn },
                        onSelect = { role = it }
                    )
                    OutlinedTextField(pin, { pin = it }, label = { Text("PIN (4+ digits)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                Button(
                    onClick = { onCreateLocalUser(username, nameAr, nameEn, role, pin) { showCreateUser = false } },
                    enabled = username.isNotBlank() && nameAr.isNotBlank() && pin.length >= 4
                ) { Text(strings.save) }
            },
            dismissButton = { TextButton(onClick = { showCreateUser = false }) { Text(strings.cancel) } }
        )
    }

    // Export Backup Dialog
    if (showExportDialog) {
        var passphrase by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showExportDialog = false },
            title = { Text(strings.encryptedBackup) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(strings.pick("أدخل عبارة مرور قوية (6 أحرف فأكثر) لتشفير النسخة بـ AES-256-GCM.", "Enter a strong passphrase (6+ chars) to encrypt with AES-256-GCM."), style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(
                        value = passphrase,
                        onValueChange = { passphrase = it },
                        label = { Text(strings.pick("عبارة مرور التشفير", "Encryption Passphrase")) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        onExportBackup(context, passphrase) { intent ->
                            context.startActivity(Intent.createChooser(intent, strings.encryptedBackup))
                        }
                        showExportDialog = false
                    },
                    enabled = passphrase.length >= 6
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { showExportDialog = false }) { Text(strings.cancel) } }
        )
    }

    // Verify Restore Drill Dialog
    verifyFileName?.let { fileName ->
        var passphrase by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { verifyFileName = null },
            title = { Text(strings.verifyRestoreDrill) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(fileName, style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                    OutlinedTextField(
                        value = passphrase,
                        onValueChange = { passphrase = it },
                        label = { Text(strings.pick("عبارة مرور فك التشفير", "Decryption Passphrase")) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        onVerifyBackupDrill(context, fileName, passphrase)
                        verifyFileName = null
                    },
                    enabled = passphrase.length >= 6
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { verifyFileName = null }) { Text(strings.cancel) } }
        )
    }

    // Edit Posting Map Dialog
    editingMap?.let { map ->
        val postableAccounts = state.core.accounts.filter { it.isActive && it.isPostable }
        var selectedAccId by remember(map.id) { mutableStateOf(map.accountId) }
        AlertDialog(
            onDismissRequest = { editingMap = null },
            title = { Text("${strings.pick("تحديث خريطة الترحيل", "Update Posting Map")}: ${map.mapKey}") },
            text = {
                MizanDropdownField(
                    label = strings.pick("الحساب المحاسبي الجديد", "New GL Account"),
                    selectedText = postableAccounts.firstOrNull { it.id == selectedAccId }?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                    options = postableAccounts,
                    optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                    onSelect = { selectedAccId = it.id }
                )
            },
            confirmButton = {
                Button(onClick = {
                    onUpdatePostingMap(map.mapKey, selectedAccId, map.descriptionAr, map.descriptionEn)
                    editingMap = null
                }) { Text(strings.save) }
            },
            dismissButton = { TextButton(onClick = { editingMap = null }) { Text(strings.cancel) } }
        )
    }

    // Generate 6-Digit Cloud Employee Invite Dialog
    if (showCreateInvite) {
        var empName by remember { mutableStateOf("") }
        var selectedRole by remember { mutableStateOf(MizanRole.OPERATOR) }
        var selectedBranchId by remember { mutableStateOf<String?>(state.growth.branches.firstOrNull()?.id) }
        AlertDialog(
            onDismissRequest = { showCreateInvite = false },
            title = { Text(strings.pick("إنشاء رمز دعوة موظف (6 خانات)", "Create 6-Digit Employee Invite")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = empName,
                        onValueChange = { empName = it },
                        label = { Text(strings.pick("اسم الموظف", "Employee Name")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    MizanDropdownField(
                        label = strings.pick("الصلاحية المسموحة", "Assigned Role"),
                        selectedText = if (state.isArabic) selectedRole.labelAr else selectedRole.labelEn,
                        options = MizanRole.entries.filter { it != MizanRole.OWNER },
                        optionLabel = { if (state.isArabic) it.labelAr else it.labelEn },
                        onSelect = { selectedRole = it }
                    )
                    if (state.growth.branches.isNotEmpty()) {
                        MizanDropdownField(
                            label = strings.pick("الفرع المخصّص", "Assigned Branch"),
                            selectedText = state.growth.branches.firstOrNull { it.id == selectedBranchId }?.nameAr ?: strings.pick("كل الفروع", "All Branches"),
                            options = state.growth.branches,
                            optionLabel = { "${it.code} — ${it.nameAr}" },
                            onSelect = { selectedBranchId = it.id }
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        onGenerateEmployeeInvite(empName, selectedRole.dbValue, selectedBranchId)
                        showCreateInvite = false
                    },
                    enabled = empName.trim().length >= 2
                ) { Text(strings.pick("توليد الرمز", "Generate Code")) }
            },
            dismissButton = { TextButton(onClick = { showCreateInvite = false }) { Text(strings.cancel) } }
        )
    }

    // Dialog: Passphrase for Portable .mizanbak SAF Export
    pendingSafTargetUri?.let { uri ->
        var pass by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { pendingSafTargetUri = null },
            title = { Text(strings.pick("تشفير النسخة الاحتياطية (.mizanbak)", "Encrypt Portable Backup (.mizanbak)")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        strings.pick(
                            "أدخل عبارة مرور (4 خانات فأكثر — يمكنك استخدام كلمة مرور حسابك المحلي) لتشفير قاعدة البيانات والاشتراك قبل الحفظ.",
                            "Enter a passphrase (4+ chars) to encrypt your database, account identity, and subscription."
                        ),
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = pass,
                        onValueChange = { pass = it },
                        label = { Text(strings.pick("كلمة مرور التشفير", "Encryption Passphrase")) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = pass.length >= 4,
                    onClick = {
                        onExportPortableBackupToSaf(context, uri, pass, "device")
                        pendingSafTargetUri = null
                    }
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { pendingSafTargetUri = null }) { Text(strings.cancel) } }
        )
    }

    // Dialog: Passphrase for Google Drive Share Export
    if (showDriveSharePassphraseDialog) {
        var pass by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showDriveSharePassphraseDialog = false },
            title = { Text(strings.pick("حفظ النسخة المشفّرة إلى Google Drive", "Save Encrypted Backup to Google Drive")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        strings.pick(
                            "سيتم إنشاء ملف .mizanbak مشفّر بـ AES-256-GCM وفتح نافذة المشاركة لاختيار Google Drive.",
                            "Creates an AES-256-GCM encrypted .mizanbak file and opens Android Share to save to Google Drive."
                        ),
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = pass,
                        onValueChange = { pass = it },
                        label = { Text(strings.pick("كلمة مرور التشفير", "Encryption Passphrase")) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = pass.length >= 4,
                    onClick = {
                        onExportPortableBackupToDriveShare(context, pass)
                        showDriveSharePassphraseDialog = false
                    }
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { showDriveSharePassphraseDialog = false }) { Text(strings.cancel) } }
        )
    }

    // Dialog: Passphrase for Atomic Restore from Phone / Google Drive SAF Uri
    pendingSafRestoreUri?.let { uri ->
        var pass by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { pendingSafRestoreUri = null },
            title = { Text(strings.pick("استعادة النسخة الاحتياطية (.mizanbak)", "Restore Portable Backup (.mizanbak)")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        strings.pick(
                            "سيتم التحقق من التوقيع SHA-256 وفك التشفير قبل الاستبدال الذري الآمن، مع استعادة اشتراكك المدفوع تلقائياً.",
                            "SHA-256 and AES-256-GCM integrity will be verified before atomic restore, preserving any paid subscription."
                        ),
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = pass,
                        onValueChange = { pass = it },
                        label = { Text(strings.pick("كلمة مرور فك التشفير", "Decryption Passphrase")) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = pass.length >= 4,
                    onClick = {
                        onRestorePortableBackupFromSaf(context, uri, pass)
                        pendingSafRestoreUri = null
                    }
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { pendingSafRestoreUri = null }) { Text(strings.cancel) } }
        )
    }
}
