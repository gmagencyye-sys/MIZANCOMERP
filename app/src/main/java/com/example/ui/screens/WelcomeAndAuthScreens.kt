package com.example.ui.screens

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.PlayCircleOutline
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import com.example.data.cloud.launchInteractiveGoogleSignIn
import com.example.data.prefs.AppLaunchMode
import com.example.data.repository.BusinessSizeProfile
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.CompanyWizardState
import com.example.ui.viewmodel.LocalLockUiState
import com.example.ui.viewmodel.MIZAN_CURRENCY_PRESETS
import com.google.firebase.auth.FirebaseUser

/**
 * Clean Commercial First-Launch Welcome Screen.
 * Never loads fake data automatically; lets the user explicitly choose:
 * 1) Cloud Account (Google Sign-In / Employee 6-digit invite)
 * 2) Local Offline Account on this phone only
 * 3) Isolated Explore Demo Mode
 */
@Composable
fun MizanWelcomeScreen(
    isArabic: Boolean,
    isBusy: Boolean,
    errorMessage: String?,
    onGoogleSignInSuccess: (FirebaseUser) -> Unit,
    onJoinWithInviteCode: (String, FirebaseUser) -> Unit,
    onStartLocalOffline: () -> Unit,
    onRestoreLocalBackupFromUri: (uri: Uri, usernameOrPhone: String, passphrase: String) -> Unit = { _, _, _ -> },
    onStartDemoSandbox: () -> Unit,
    onToggleLanguage: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val credentialManager = remember(context) { CredentialManager.create(context) }
    var authBusy by remember { mutableStateOf(false) }
    var localError by remember { mutableStateOf<String?>(null) }
    var showInviteDialog by remember { mutableStateOf(false) }
    var inviteCodeInput by remember { mutableStateOf("") }
    var selectedBackupUriForRestore by remember { mutableStateOf<Uri?>(null) }
    var restoreUsernameInput by remember { mutableStateOf("") }
    var restorePassphraseInput by remember { mutableStateOf("") }

    val openBackupLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            selectedBackupUriForRestore = uri
        }
    }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
            contentAlignment = Alignment.TopCenter
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 600.dp)
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(
                                    Brush.linearGradient(
                                        listOf(
                                            MaterialTheme.colorScheme.primary,
                                            MaterialTheme.colorScheme.tertiary
                                        )
                                    )
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.AccountBalance,
                                contentDescription = "ميزان",
                                tint = MaterialTheme.colorScheme.onPrimary,
                                modifier = Modifier.size(24.dp)
                            )
                        }
                        Spacer(Modifier.width(12.dp))
                        Column {
                            Text(
                                text = if (isArabic) "ميزان المحاسبي" else "Mizan ERP",
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = if (isArabic) "محاسبة ومبيعات ومخزون بدقة متناهية" else "Strict Double-Entry Business Suite",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    OutlinedButton(
                        onClick = onToggleLanguage,
                        modifier = Modifier.testTag("welcome_lang_toggle")
                    ) {
                        Text(if (isArabic) "EN" else "عربي")
                    }
                }

                // Hero Value Proposition Card
                Card(
                    shape = RoundedCornerShape(22.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = if (isArabic) "ابدأ عملك بوضوح ومن الصفر" else "Start Clean With Your Own Business",
                            style = MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                        Text(
                            text = if (isArabic)
                                "برنامج تجاري متكامل يتكيّف مع حجم نشاطك — سواء كنت تعمل بمفردك أو تدير فروعاً وفريقاً عبر عدة هواتف، مع ضمان توازن كل ريال وحماية بياناتك."
                            else
                                "A commercial ERP that adapts to your size — solo, retail shop, or multi-branch enterprise with strict double-entry integrity.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.88f)
                        )
                    }
                }

                val combinedError = localError ?: errorMessage
                AnimatedVisibility(visible = !combinedError.isNullOrBlank()) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                        shape = RoundedCornerShape(14.dp)
                    ) {
                        Text(
                            text = combinedError.orEmpty(),
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(14.dp)
                        )
                    }
                }

                // Path 1: Cloud Account (Google Sign-In + Employee Invite)
                WelcomePathCard(
                    icon = Icons.Default.CloudDone,
                    title = if (isArabic) "البدء بحساب سحابي (متعدد الهواتف)" else "Start With Cloud Account",
                    subtitle = if (isArabic)
                        "سجّل الدخول بحساب جوجل لحفظ منشأتك تلقائياً في السحابة، العمل من أي هاتف، ودعوة موظفيك بصلاحيات محددة."
                    else
                        "Sign in with Google for automatic multi-phone cloud sync and employee invites.",
                    badgeText = if (isArabic) "موصى به" else "Recommended",
                    highlighted = true,
                    enabled = !isBusy && !authBusy,
                    testTag = "welcome_cloud_google_btn",
                    primaryActionLabel = if (authBusy) (if (isArabic) "جارٍ الاتصال..." else "Connecting...")
                    else (if (isArabic) "المتابعة بحساب جوجل" else "Continue with Google"),
                    onPrimaryClick = {
                        localError = null
                        authBusy = true
                        launchInteractiveGoogleSignIn(
                            context = context,
                            credentialManager = credentialManager,
                            scope = scope,
                            onAuthSuccess = { user ->
                                authBusy = false
                                onGoogleSignInSuccess(user)
                            },
                            onAuthError = { msg ->
                                authBusy = false
                                localError = msg
                            },
                            onAuthCancelled = {
                                authBusy = false
                            }
                        )
                    },
                    secondaryActionLabel = if (isArabic) "لدي كود دعوة موظف (6 أرقام)" else "I have a 6-digit Employee Code",
                    onSecondaryClick = { showInviteDialog = true }
                )

                // Path 2: Local Offline Account (Create Once OR Login & Restore after reinstall)
                WelcomePathCard(
                    icon = Icons.Default.PhoneAndroid,
                    title = if (isArabic) "الحساب المحلي أوفلاين (بدون إنترنت أو بريد)" else "Local Offline Account (No Internet Required)",
                    subtitle = if (isArabic)
                        "أنشئ حسابك المحلي مرة واحدة فقط لتدخل مباشرة في كل مرة. وإذا حذفت التطبيق أو بدّلت هاتفك، استعد حسابك ومنشآتك واشتراكك من ملف النسخة الاحتياطية (.mizanbak) من ذاكرة الهاتف أو Google Drive."
                    else
                        "Create once and sign in directly offline. Reinstalled or switched phones? Restore your account, books & subscription from Phone or Google Drive.",
                    badgeText = if (isArabic) "بدون إنترنت" else "100% Offline",
                    highlighted = false,
                    enabled = !isBusy && !authBusy,
                    testTag = "welcome_local_offline_btn",
                    primaryActionLabel = if (isArabic) "إنشاء حساب محلي جديد (لأول مرة)" else "Create Local Account (First Time)",
                    onPrimaryClick = onStartLocalOffline,
                    secondaryActionLabel = if (isArabic) "تسجيل الدخول واستعادة حسابي من نسخة احتياطية" else "Sign In & Restore From Backup (Phone / Drive)",
                    onSecondaryClick = {
                        openBackupLauncher.launch(arrayOf("*/*"))
                    }
                )

                // Path 3: Isolated Demo Sandbox
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = !isBusy && !authBusy, onClick = onStartDemoSandbox)
                            .testTag("welcome_demo_mode_btn")
                            .padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(44.dp)
                                .clip(CircleShape)
                                .background(MaterialTheme.colorScheme.tertiaryContainer),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.PlayCircleOutline,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onTertiaryContainer
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (isArabic) "استكشاف الوضع التجريبي" else "Explore Demo Mode",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = if (isArabic)
                                    "بيانات افتراضية معزولة تماماً لتجربة الميزات قبل إنشاء منشأتك الحقيقية"
                                else
                                    "Isolated sample business to explore features before setting up your own",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (isBusy) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        }
                    }
                }

                Spacer(Modifier.height(12.dp))
            }
        }
    }

    if (showInviteDialog) {
        AlertDialog(
            onDismissRequest = { showInviteDialog = false },
            icon = { Icon(Icons.Default.GroupAdd, contentDescription = null) },
            title = {
                Text(if (isArabic) "الانضمام لمنشأة بكود دعوة موظف" else "Join Business With Employee Code")
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isArabic)
                            "أدخل رمز الدعوة المكوّن من 6 خانات الذي أرسله لك المالك، ثم أكّد هويتك بحساب جوجل للعمل ضمن حدود صلاحياتك."
                        else
                            "Enter the 6-digit invite code shared by your owner, then verify with Google Sign-In.",
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = inviteCodeInput,
                        onValueChange = { inviteCodeInput = it.uppercase().filter { ch -> ch.isLetterOrDigit() }.take(6) },
                        label = { Text(if (isArabic) "رمز الدعوة (6 خانات)" else "6-Digit Invite Code") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("invite_code_input")
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = inviteCodeInput.length == 6 && !authBusy,
                    onClick = {
                        showInviteDialog = false
                        authBusy = true
                        launchInteractiveGoogleSignIn(
                            context = context,
                            credentialManager = credentialManager,
                            scope = scope,
                            onAuthSuccess = { user ->
                                authBusy = false
                                onJoinWithInviteCode(inviteCodeInput, user)
                            },
                            onAuthError = { msg ->
                                authBusy = false
                                localError = msg
                            },
                            onAuthCancelled = { authBusy = false }
                        )
                    },
                    modifier = Modifier.testTag("confirm_invite_join_btn")
                ) {
                    Text(if (isArabic) "تأكيد والانضمام بجوجل" else "Verify & Join")
                }
            },
            dismissButton = {
                TextButton(onClick = { showInviteDialog = false }) {
                    Text(if (isArabic) "إلغاء" else "Cancel")
                }
            }
        )
    }

    // Reinstall Login-and-Restore Dialog (.mizanbak from Phone Storage or Google Drive)
    selectedBackupUriForRestore?.let { uri ->
        AlertDialog(
            onDismissRequest = { selectedBackupUriForRestore = null },
            icon = { Icon(Icons.Default.Restore, contentDescription = null) },
            title = {
                Text(if (isArabic) "تسجيل الدخول واستعادة حسابك المحلي" else "Sign In & Restore Local Account")
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isArabic)
                            "أدخل اسم المستخدم أو رقم الهاتف (اختياري للتحقق الإضافي) وعبارة مرور تشفير ملف النسخة الاحتياطية (.mizanbak). سيتم استرجاع حسابك ودفاترك واشتراكك المدفوع تلقائياً."
                        else
                            "Enter your username/phone (optional verification) and backup encryption passphrase (.mizanbak). Your account, books & subscription will be restored automatically.",
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = restoreUsernameInput,
                        onValueChange = { restoreUsernameInput = it },
                        label = { Text(if (isArabic) "اسم المستخدم أو رقم الهاتف (اختياري)" else "Username or Phone (Optional)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("restore_username_input")
                    )
                    OutlinedTextField(
                        value = restorePassphraseInput,
                        onValueChange = { restorePassphraseInput = it },
                        label = { Text(if (isArabic) "كلمة مرور النسخة الاحتياطية *" else "Backup Passphrase *") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth().testTag("restore_passphrase_input")
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = restorePassphraseInput.length >= 4 && !isBusy,
                    onClick = {
                        val u = restoreUsernameInput.trim()
                        val p = restorePassphraseInput
                        selectedBackupUriForRestore = null
                        restorePassphraseInput = ""
                        onRestoreLocalBackupFromUri(uri, u, p)
                    },
                    modifier = Modifier.testTag("confirm_restore_login_btn")
                ) {
                    Text(if (isArabic) "استعادة وتسجيل الدخول" else "Restore & Sign In")
                }
            },
            dismissButton = {
                TextButton(onClick = { selectedBackupUriForRestore = null }) {
                    Text(if (isArabic) "إلغاء" else "Cancel")
                }
            }
        )
    }
}

@Composable
private fun WelcomePathCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    badgeText: String,
    highlighted: Boolean,
    enabled: Boolean,
    testTag: String,
    primaryActionLabel: String,
    onPrimaryClick: () -> Unit,
    secondaryActionLabel: String? = null,
    onSecondaryClick: (() -> Unit)? = null
) {
    Card(
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(
            width = if (highlighted) 1.5.dp else 1.dp,
            color = if (highlighted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = if (highlighted) 2.dp else 0.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(42.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(
                                if (highlighted) MaterialTheme.colorScheme.primaryContainer
                                else MaterialTheme.colorScheme.secondaryContainer
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = icon,
                            contentDescription = null,
                            tint = if (highlighted) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.onSecondaryContainer
                        )
                    }
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                }
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (highlighted) MaterialTheme.colorScheme.primaryContainer
                    else MaterialTheme.colorScheme.surfaceVariant
                ) {
                    Text(
                        text = badgeText,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = if (highlighted) MaterialTheme.colorScheme.onPrimaryContainer
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
            }

            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Button(
                onClick = onPrimaryClick,
                enabled = enabled,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag(testTag),
                shape = RoundedCornerShape(14.dp)
            ) {
                Text(primaryActionLabel, fontWeight = FontWeight.SemiBold)
            }

            if (secondaryActionLabel != null && onSecondaryClick != null) {
                OutlinedButton(
                    onClick = onSecondaryClick,
                    enabled = enabled,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(46.dp)
                        .testTag("${testTag}_secondary"),
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Icon(Icons.Default.GroupAdd, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(secondaryActionLabel)
                }
            }
        }
    }
}

/**
 * 2-Step Smart Blank Company Creation Wizard.
 * Used on first setup (Local or Cloud) AND from Settings ("+ إنشاء منشأة جديدة فارغة").
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CompanySetupWizardScreen(
    isArabic: Boolean,
    state: CompanyWizardState,
    requirePin: Boolean,
    targetLaunchMode: AppLaunchMode,
    canNavigateBack: Boolean,
    onBack: () -> Unit,
    onOwnerNameChange: (String) -> Unit,
    onOwnerUsernameOrPhoneChange: (String) -> Unit = {},
    onOwnerPinChange: (String) -> Unit,
    onConfirmPinChange: (String) -> Unit,
    onLegalNameArChange: (String) -> Unit,
    onLegalNameEnChange: (String) -> Unit,
    onSelectCurrencyPreset: (com.example.ui.viewmodel.CurrencyPreset) -> Unit,
    onSelectBusinessSize: (BusinessSizeProfile) -> Unit,
    onToggleCustomModule: (String) -> Unit,
    onTaxNumberChange: (String) -> Unit,
    onCommercialRegChange: (String) -> Unit,
    onPhoneChange: (String) -> Unit,
    onAddressChange: (String) -> Unit,
    onDefaultTaxPercentChange: (Int) -> Unit,
    onToggleAddSar: (Boolean) -> Unit,
    onToggleAddUsd: (Boolean) -> Unit,
    onNextStep: () -> Unit,
    onPrevStep: () -> Unit,
    onFinish: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
            contentAlignment = Alignment.TopCenter
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 600.dp)
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (canNavigateBack || state.step == 2) {
                        IconButton(onClick = { if (state.step == 2) onPrevStep() else onBack() }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "رجوع")
                        }
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (isArabic) "تأسيس منشأة جديدة فارغة" else "Set Up New Blank Company",
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = if (state.step == 1)
                                (if (isArabic) "الخطوة 1 من 2 — البيانات الأساسية للبدء الفوري" else "Step 1 of 2 — Essential Setup")
                            else
                                (if (isArabic) "الخطوة 2 من 2 — بيانات تكميلية (يمكن تخطيها وتعديلها لاحقاً)" else "Step 2 of 2 — Optional Details"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                // Step progress bar
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(6.dp)
                            .clip(RoundedCornerShape(99.dp))
                            .background(MaterialTheme.colorScheme.primary)
                    )
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(6.dp)
                            .clip(RoundedCornerShape(99.dp))
                            .background(
                                if (state.step >= 2) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.surfaceVariant
                            )
                    )
                }

                if (!state.errorMessage.isNullOrBlank()) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Text(
                            text = state.errorMessage,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(12.dp),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                }

                if (state.step == 1) {
                    OutlinedTextField(
                        value = state.ownerFullName,
                        onValueChange = onOwnerNameChange,
                        label = { Text(if (isArabic) "اسمك الكامل (المالك) *" else "Your Full Name *") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("wizard_owner_name")
                    )

                    if (requirePin) {
                        OutlinedTextField(
                            value = state.ownerUsernameOrPhone,
                            onValueChange = onOwnerUsernameOrPhoneChange,
                            label = { Text(if (isArabic) "اسم المستخدم أو رقم الهاتف للدخول المباشر *" else "Username or Phone for Direct Login *") },
                            singleLine = true,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("wizard_owner_username_phone")
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            OutlinedTextField(
                                value = state.ownerPin,
                                onValueChange = onOwnerPinChange,
                                label = { Text(if (isArabic) "كلمة المرور / رمز الدخول (4+) *" else "Password / PIN (4+) *") },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("wizard_owner_pin")
                            )
                            OutlinedTextField(
                                value = state.confirmPin,
                                onValueChange = onConfirmPinChange,
                                label = { Text(if (isArabic) "تأكيد كلمة المرور *" else "Confirm Password *") },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("wizard_confirm_pin")
                            )
                        }
                    }

                    OutlinedTextField(
                        value = state.legalNameAr,
                        onValueChange = onLegalNameArChange,
                        label = { Text(if (isArabic) "اسم المنشأة أو المتجر (بالعربية) *" else "Company / Shop Name (AR) *") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("wizard_company_name_ar")
                    )

                    OutlinedTextField(
                        value = state.legalNameEn,
                        onValueChange = onLegalNameEnChange,
                        label = { Text(if (isArabic) "الاسم بالإنجليزية (اختياري)" else "Company Name (EN, Optional)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    // Base Currency Selector (Immutable minor scale guarantee)
                    Text(
                        text = if (isArabic) "عملة الأساس للدفتر (تُثبّت دقتها قبل أول قيد)" else "Base Ledger Currency",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        MIZAN_CURRENCY_PRESETS.forEach { preset ->
                            FilterChip(
                                selected = state.baseCurrencyCode == preset.code,
                                onClick = { onSelectCurrencyPreset(preset) },
                                label = { Text("${preset.code} · ${preset.symbol}") }
                            )
                        }
                    }

                    // Business Size Adaptive Selector
                    Text(
                        text = if (isArabic) "حجم ونوع النشاط (لتبسيط الواجهة تلقائياً)" else "Business Size Profile",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        BusinessSizeProfile.entries.forEach { profile ->
                            val selected = state.businessSize == profile
                            Card(
                                shape = RoundedCornerShape(14.dp),
                                colors = CardDefaults.cardColors(
                                    containerColor = if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f)
                                    else MaterialTheme.colorScheme.surface
                                ),
                                border = BorderStroke(
                                    if (selected) 1.5.dp else 1.dp,
                                    if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectBusinessSize(profile) }
                                    .testTag("wizard_size_${profile.dbValue}")
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Icon(
                                        imageVector = if (selected) Icons.Default.CheckCircle else Icons.Default.Storefront,
                                        contentDescription = null,
                                        tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isArabic) profile.titleAr else profile.titleEn,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.Bold
                                        )
                                        Text(
                                            text = profile.subtitleAr,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (state.businessSize == BusinessSizeProfile.CUSTOM) {
                        val moduleOptions = listOf(
                            "pos" to "نقطة البيع والكاشير",
                            "commercial" to "الفواتير والعملاء",
                            "inventory" to "المخزون والمستودعات",
                            "treasury" to "الخزينة والأصول",
                            "branches" to "تعدد الفروع",
                            "recurring" to "الفواتير الدورية والأقساط",
                            "rentals" to "الإيجارات والتأجير التمليكي",
                            "hr" to "الموظفون والرواتب",
                            "ledger" to "المحاسبة والقيود"
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            moduleOptions.forEach { (key, label) ->
                                FilterChip(
                                    selected = state.selectedModules.contains(key),
                                    onClick = { onToggleCustomModule(key) },
                                    label = { Text(label) }
                                )
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        OutlinedButton(
                            onClick = onFinish,
                            enabled = !state.isSubmitting,
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("wizard_create_now_btn")
                        ) {
                            Text(if (isArabic) "إنشاء الآن فوراً" else "Create Now")
                        }
                        Button(
                            onClick = onNextStep,
                            enabled = !state.isSubmitting,
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("wizard_next_step_btn")
                        ) {
                            Text(if (isArabic) "التالي (تكميلي)" else "Next (Optional)")
                        }
                    }
                } else {
                    // Step 2: Optional Skippable Details
                    Card(
                        colors = CardDefaults.cardColors(containerColor = semantic.infoContainer),
                        shape = RoundedCornerShape(14.dp)
                    ) {
                        Text(
                            text = if (isArabic)
                                "جميع الحقول التالية اختيارية — ستظهر في الفواتير الضريبية ورمز الاستجابة السريعة ويمكنك تعديلها في أي وقت من الإعدادات."
                            else
                                "All fields below are optional and can be updated anytime in Settings.",
                            style = MaterialTheme.typography.bodySmall,
                            color = semantic.info,
                            modifier = Modifier.padding(12.dp)
                        )
                    }

                    OutlinedTextField(
                        value = state.taxNumber,
                        onValueChange = onTaxNumberChange,
                        label = { Text(if (isArabic) "الرقم الضريبي (اختياري)" else "VAT / Tax Number") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = state.commercialReg,
                        onValueChange = onCommercialRegChange,
                        label = { Text(if (isArabic) "السجل التجاري (اختياري)" else "Commercial Reg.") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = state.phone,
                        onValueChange = onPhoneChange,
                        label = { Text(if (isArabic) "رقم الهاتف / واتساب المنشأة" else "Business Phone / WhatsApp") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = state.address,
                        onValueChange = onAddressChange,
                        label = { Text(if (isArabic) "العنوان والمدينة" else "Address & City") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    Text(
                        text = if (isArabic) "نسبة الضريبة الافتراضية على الفواتير" else "Default Invoice Tax Rate",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(0, 5, 15).forEach { pct ->
                            FilterChip(
                                selected = state.defaultTaxPercent == pct,
                                onClick = { onDefaultTaxPercentChange(pct) },
                                label = { Text(if (pct == 0) "بدون ضريبة (0%)" else "$pct%") }
                            )
                        }
                    }

                    if (state.baseCurrencyCode != "SAR") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(if (isArabic) "إضافة الريال السعودي (SAR) كعملة ثانوية" else "Add SAR as secondary currency")
                            Switch(checked = state.addSarCurrency, onCheckedChange = onToggleAddSar)
                        }
                    }
                    if (state.baseCurrencyCode != "USD") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(if (isArabic) "إضافة الدولار الأمريكي (USD) كعملة ثانوية" else "Add USD as secondary currency")
                            Switch(checked = state.addUsdCurrency, onCheckedChange = onToggleAddUsd)
                        }
                    }

                    Button(
                        onClick = onFinish,
                        enabled = !state.isSubmitting,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp)
                            .testTag("wizard_finish_btn"),
                        shape = RoundedCornerShape(14.dp)
                    ) {
                        if (state.isSubmitting) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.onPrimary
                            )
                            Spacer(Modifier.width(10.dp))
                        }
                        Text(
                            text = if (isArabic) "إنشاء المنشأة وبدء العمل" else "Create Company & Start",
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                Spacer(Modifier.height(24.dp))
            }
        }
    }
}

/**
 * Clean Local Offline Account PIN Lock Screen.
 */
@Composable
fun LocalPinLockScreen(
    isArabic: Boolean,
    ownerName: String,
    lockState: LocalLockUiState,
    onPinChange: (String) -> Unit,
    onUnlock: () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(24.dp),
            contentAlignment = Alignment.Center
        ) {
            Card(
                modifier = Modifier.widthIn(max = 420.dp),
                shape = RoundedCornerShape(24.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(60.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.primaryContainer),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.Lock,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(30.dp)
                        )
                    }
                    Text(
                        text = if (isArabic) "مرحباً بعودتك، $ownerName" else "Welcome back, $ownerName",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center
                    )
                    Text(
                        text = if (isArabic) "أدخل رمز الدخول المحلي لفتح دفاترك بأمان" else "Enter your local PIN to unlock your books",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center
                    )
                    OutlinedTextField(
                        value = lockState.enteredPin,
                        onValueChange = onPinChange,
                        label = { Text(if (isArabic) "رمز الدخول (PIN)" else "PIN Code") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("local_lock_pin_input")
                    )
                    if (!lockState.errorMessage.isNullOrBlank()) {
                        Text(
                            text = lockState.errorMessage,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    Button(
                        onClick = onUnlock,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("local_lock_unlock_btn"),
                        shape = RoundedCornerShape(14.dp)
                    ) {
                        Icon(Icons.Default.Security, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(if (isArabic) "فتح الحساب" else "Unlock", fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}
