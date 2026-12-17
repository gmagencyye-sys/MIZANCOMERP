package com.example.ui.screens

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.unit.dp
import com.example.domain.monetization.MonetizationConfig
import com.example.domain.monetization.QuotaCheckResult
import com.example.domain.monetization.RewardBonusType
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MonetizationUiState
import com.example.ui.viewmodel.SupportFeedbackViewModel
import com.example.ui.viewmodel.SupportUiState

private fun copyToClipboard(context: Context, label: String, text: String, toastMsg: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    cm?.setPrimaryClip(ClipData.newPlainText(label, text))
    Toast.makeText(context, toastMsg, Toast.LENGTH_SHORT).show()
}

/**
 * Clean, respectful Quota Gate modal shown ONLY when a Free-tier user attempts to exceed a quota.
 * Golden Rule: never blocks reading existing records, reports, or creating/restoring backups.
 */
@Composable
fun QuotaExceededModalDialog(
    blocked: QuotaCheckResult.Blocked,
    isLoadingAd: Boolean,
    errorMessage: String?,
    isArabic: Boolean,
    onWatchRewardedAd: (Activity, RewardBonusType) -> Unit,
    onUpgradeClick: () -> Unit,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val activity = context as? Activity

    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Default.WorkspacePremium, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
        title = { Text(if (isArabic) blocked.titleAr else blocked.titleEn, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = if (isArabic) blocked.messageAr else blocked.messageEn,
                    style = MaterialTheme.typography.bodyMedium
                )
                if (errorMessage != null) {
                    Text(
                        text = errorMessage,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                if (blocked.canUnlockWithRewardedAd && blocked.rewardBonusType != null && activity != null) {
                    OutlinedButton(
                        enabled = !isLoadingAd,
                        onClick = { onWatchRewardedAd(activity, blocked.rewardBonusType) },
                        modifier = Modifier.fillMaxWidth().testTag("quota_watch_ad_btn")
                    ) {
                        if (isLoadingAd) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                            Spacer(Modifier.width(8.dp))
                        } else {
                            Icon(Icons.Default.PlayCircle, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(
                            text = if (isArabic) (blocked.rewardDescriptionAr ?: "مشاهدة إعلان اختياري")
                            else (blocked.rewardDescriptionEn ?: "Watch Optional Rewarded Ad")
                        )
                    }
                }
                Button(
                    onClick = {
                        onDismiss()
                        onUpgradeClick()
                    },
                    modifier = Modifier.fillMaxWidth().testTag("quota_upgrade_btn")
                ) {
                    Icon(Icons.Default.WorkspacePremium, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(if (isArabic) "الترقية لباقة ميزان برو (بلا حدود)" else "Upgrade to Mizan Pro (Unlimited)")
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(if (isArabic) "متابعة القراءة فقط" else "Continue Reading Only")
            }
        }
    )
}

/**
 * Commercial Plans, Usage Meters, Yemen Local Wallet Payment Points (with 1-tap copy & WhatsApp receipt),
 * and Offline ECDSA P-256 Activation Code screen.
 */
@Composable
fun PlansAndSubscriptionScreen(
    uiState: MonetizationUiState,
    isArabic: Boolean,
    onActivateCode: (String) -> Unit,
    onClearMessages: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var activationCodeInput by remember { mutableStateOf("") }
    var showWhatsAppChooser by remember { mutableStateOf(false) }

    val snap = uiState.snapshot

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 1. Current Subscription Status Hero Card
        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(
                    containerColor = if (snap.isPaidPlan) semantic.positive.copy(alpha = 0.14f)
                    else MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                )
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            imageVector = if (snap.isPaidPlan) Icons.Default.Verified else Icons.Default.WorkspacePremium,
                            contentDescription = null,
                            tint = if (snap.isPaidPlan) semantic.positive else MaterialTheme.colorScheme.primary
                        )
                        Text(
                            text = if (snap.isPaidPlan) {
                                if (isArabic) "اشتراك ميزان برو نشط (${snap.planTier})" else "Mizan Pro Active (${snap.planTier})"
                            } else {
                                if (isArabic) "الباقة الحالية: الباقة المجانية" else "Current Plan: Free Starter"
                            },
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    if (snap.isPaidPlan && snap.expiryDateIso.isNotBlank()) {
                        Text(
                            text = if (isArabic) "صالح حتى تاريخ: ${snap.expiryDateIso}" else "Valid until: ${snap.expiryDateIso}",
                            style = MaterialTheme.typography.bodyMedium
                        )
                    } else if (snap.isFirstMonthBonus) {
                        Text(
                            text = if (isArabic) "هدية الشهر الأول مفعّلة: 50 عملية مجانية هذا الشهر بدلاً من 30!" else "Month 1 Welcome Bonus active: 50 free operations this month!",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary
                        )
                    }

                    // Device / Account ID with one-tap copy
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isArabic) "معرّف جهازك / حسابك للتفعيل (يُحفظ داخل النسخة الاحتياطية):"
                                    else "Your Activation Device/Account ID (preserved in backups):",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                Text(
                                    text = uiState.deviceAccountId,
                                    style = MizanMonoNumericStyle,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                            IconButton(
                                onClick = {
                                    copyToClipboard(
                                        context,
                                        "Mizan Device ID",
                                        uiState.deviceAccountId,
                                        if (isArabic) "تم نسخ معرّف التفعيل" else "Activation ID copied"
                                    )
                                },
                                modifier = Modifier.testTag("copy_device_id_btn")
                            ) {
                                Icon(Icons.Default.ContentCopy, contentDescription = if (isArabic) "نسخ المعرّف" else "Copy ID")
                            }
                        }
                    }
                }
            }
        }

        // Feedback Banner
        val banner = uiState.errorMessage ?: uiState.feedbackMessage
        if (banner != null) {
            item {
                val isErr = uiState.errorMessage != null
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = if (isErr) MaterialTheme.colorScheme.errorContainer else semantic.positive.copy(alpha = 0.14f)
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(banner, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = onClearMessages) { Text(if (isArabic) "حسناً" else "OK") }
                    }
                }
            }
        }

        // 2. Current Free Quota Usage Meters
        if (!snap.isPaidPlan) {
            item {
                Card(shape = RoundedCornerShape(16.dp)) {
                    Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = if (isArabic) "استهلاك الحصة الشهرية (${snap.periodKey})" else "Monthly Quota Usage (${snap.periodKey})",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "الفواتير والعمليات والقيود" else "Operations & Invoices",
                            used = snap.opsUsed,
                            limit = snap.opsLimit
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "تصدير ومشاركة PDF" else "PDF Exports",
                            used = snap.pdfUsed,
                            limit = snap.pdfLimit
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "الأصناف المسجلة" else "Catalog Items",
                            used = snap.itemsCount,
                            limit = snap.itemsLimit
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "العملاء والموردون" else "Parties",
                            used = snap.partiesCount,
                            limit = snap.partiesLimit
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "أصول وعقود الإيجار التشغيلي" else "Rental Assets / Active Contracts",
                            used = snap.activeRentalContractsCount,
                            limit = snap.rentalContractsLimit
                        )
                        QuotaMeterRow(
                            label = if (isArabic) "مسح الفواتير بالذكاء الاصطناعي (تجربة)" else "AI Invoice Scans (Trial)",
                            used = snap.aiScansUsed,
                            limit = snap.aiScansLimit
                        )
                    }
                }
            }
        }

        // 3. Plans Comparison Cards
        items(MonetizationConfig.PLANS) { plan ->
            val isCurrent = (plan.tierId == "free" && !snap.isPaidPlan) || (plan.tierId != "free" && snap.isPaidPlan)
            Card(
                shape = RoundedCornerShape(16.dp),
                border = if (isCurrent) BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary) else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(if (isArabic) plan.titleAr else plan.titleEn, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(if (isArabic) plan.subtitleAr else plan.subtitleEn, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.height(4.dp))
                    val feats = if (isArabic) plan.featuresAr else plan.featuresEn
                    feats.forEach { feat ->
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                            Text(feat, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }

        // 4. Local Yemeni Wallets Payment Points (Feature-Flagged)
        if (MonetizationConfig.ENABLE_LOCAL_WALLET_PAYMENTS) {
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.45f))
                ) {
                    Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = if (isArabic) "الدفع المحلي المباشر عبر نقاط الدفع (تحويل مجاني — دفع مشتريات)"
                            else "Direct Local Wallet Payment Points (Zero-Fee Purchase Payment)",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = if (isArabic) "انسخ رقم نقطة الدفع، نفّذ التحويل من محفظتك، ثم أرسل صورة الإشعار مع معرّف التفعيل عبر واتساب لتصلك رسالة التفعيل الفوري."
                            else "Copy any payment point number, transfer from your wallet, and send the receipt via WhatsApp for instant activation.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )

                        MonetizationConfig.LOCAL_PAYMENT_POINTS.forEach { point ->
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = MaterialTheme.colorScheme.surface
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column {
                                        Text(if (isArabic) point.nameAr else point.nameEn, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                        Text(
                                            text = if (isArabic) "رقم النقطة: ${point.pointNumber}" else "Point #: ${point.pointNumber}",
                                            style = MizanMonoNumericStyle,
                                            color = MaterialTheme.colorScheme.primary
                                        )
                                    }
                                    OutlinedButton(
                                        onClick = {
                                            copyToClipboard(
                                                context,
                                                point.nameAr,
                                                point.pointNumber,
                                                if (isArabic) "تم نسخ رقم نقطة ${point.nameAr}: ${point.pointNumber}" else "Copied ${point.pointNumber}"
                                            )
                                        },
                                        modifier = Modifier.testTag("copy_wallet_${point.id}")
                                    ) {
                                        Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(4.dp))
                                        Text(if (isArabic) "نسخ" else "Copy")
                                    }
                                }
                            }
                        }

                        Button(
                            onClick = { showWhatsAppChooser = true },
                            modifier = Modifier.fillMaxWidth().testTag("send_payment_receipt_whatsapp_btn")
                        ) {
                            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(if (isArabic) "إرسال إشعار الدفع عبر واتساب للتفعيل الفوري" else "Send Payment Receipt via WhatsApp")
                        }
                    }
                }
            }
        }

        // 5. Offline ECDSA P-256 Activation Code Input
        item {
            Card(shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.Key, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(
                            text = if (isArabic) "لديّ كود تفعيل (يعمل حتى بدون إنترنت)" else "I Have an Activation Code (Works Offline)",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = if (isArabic) "أدخل كود التفعيل الموقّع رقمياً (يبدأ بـ MZN3.) لتفعيل باقتك فوراً. يُحفظ الكود تلقائياً داخل نسختك الاحتياطية .mizanbak."
                        else "Enter your signed activation code (MZN3...) to activate offline. Automatically preserved inside your .mizanbak backup.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    OutlinedTextField(
                        value = activationCodeInput,
                        onValueChange = { activationCodeInput = it },
                        label = { Text(if (isArabic) "كود التفعيل (MZN3...)" else "Activation Code (MZN3...)") },
                        singleLine = false,
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth().testTag("activation_code_input")
                    )
                    Button(
                        enabled = activationCodeInput.isNotBlank() && !uiState.isActivatingCode,
                        onClick = { onActivateCode(activationCodeInput) },
                        modifier = Modifier.fillMaxWidth().testTag("activate_code_submit_btn")
                    ) {
                        Icon(Icons.Default.LockOpen, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(if (isArabic) "التحقق وتفعيل الاشتراك" else "Verify & Activate Subscription")
                    }
                }
            }
        }

        item { Spacer(Modifier.height(24.dp)) }
    }

    if (showWhatsAppChooser) {
        AlertDialog(
            onDismissRequest = { showWhatsAppChooser = false },
            title = { Text(if (isArabic) "اختر رقم واتساب التفعيل" else "Choose Activation WhatsApp") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isArabic) "سيتم تجهيز رسالة تلقائية تحتوي معرّف تفعيلك (${uiState.deviceAccountId}) دون أي بيانات مالية."
                        else "A pre-filled message with your Activation ID (${uiState.deviceAccountId}) will open in WhatsApp.",
                        style = MaterialTheme.typography.bodySmall
                    )
                    MonetizationConfig.SUPPORT_PHONES.forEach { phone ->
                        Button(
                            onClick = {
                                showWhatsAppChooser = false
                                val msg = if (isArabic) {
                                    "مرحباً فريق ميزان ERP، أرغب بتفعيل اشتراك ميزان برو.\nمعرّف التفعيل الخاص بي: ${uiState.deviceAccountId}\nسأرفق صورة إشعار الدفع الآن."
                                } else {
                                    "Hello Mizan ERP Team, I would like to activate Mizan Pro.\nMy Activation ID: ${uiState.deviceAccountId}"
                                }
                                val uri = Uri.parse("https://wa.me/${phone.whatsappDigits}?text=${Uri.encode(msg)}")
                                context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("${phone.labelAr} (${phone.displayNumber})")
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showWhatsAppChooser = false }) { Text(if (isArabic) "إغلاق" else "Close") } }
        )
    }
}

@Composable
private fun QuotaMeterRow(label: String, used: Int, limit: Int) {
    val safeLimit = limit.coerceAtLeast(1)
    val ratio = (used.toFloat() / safeLimit.toFloat()).coerceIn(0f, 1f)
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = MaterialTheme.typography.bodySmall)
            Text("$used / $limit", style = MizanMonoNumericStyle, fontWeight = FontWeight.SemiBold)
        }
        LinearProgressIndicator(progress = { ratio }, modifier = Modifier.fillMaxWidth().height(6.dp))
    }
}

/**
 * Technical Support, Direct WhatsApp / Call / Email Contact Screen,
 * and Beta Feedback Form (supporting both Cloud Firestore and Local Offline Handoff).
 */
@Composable
fun SupportFeedbackScreen(
    uiState: SupportUiState,
    supportViewModel: SupportFeedbackViewModel,
    deviceAccountId: String,
    uiMode: String,
    accountMode: String,
    planTier: String,
    isArabic: Boolean
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var category by remember { mutableStateOf("feature") }
    var message by remember { mutableStateOf("") }
    var preferredLocalChannel by remember { mutableStateOf("whatsapp") }

    // Automatically launch local WhatsApp/Email handoff when local offline user submits feedback
    LaunchedEffect(uiState.pendingLocalHandoffIntent) {
        uiState.pendingLocalHandoffIntent?.let { intent ->
            runCatching { context.startActivity(intent) }
            supportViewModel.consumeHandoffIntent()
        }
    }

    val categories = listOf(
        "bug" to (if (isArabic) "مشكلة تقنية" else "Bug"),
        "feature" to (if (isArabic) "اقتراح ميزة" else "Feature"),
        "accounting" to (if (isArabic) "استفسار محاسبي" else "Accounting"),
        "subscription" to (if (isArabic) "الاشتراك والتفعيل" else "Subscription")
    )

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f))
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.SupportAgent, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(
                            text = if (isArabic) "الدعم الفني والتواصل المباشر" else "Technical Support & Direct Contact",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = if (isArabic) "فريق ميزان ERP معك خطوة بخطوة. تواصل معنا عبر واتساب أو الاتصال أو البريد، ولا نجمع أبداً أرصدتك أو بيانات عملائك."
                        else "The Mizan ERP team is here to help via WhatsApp, phone, or email. We never collect financial balances or PII.",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }

        val banner = uiState.errorMessage ?: uiState.feedbackMessage
        if (banner != null) {
            item {
                val isErr = uiState.errorMessage != null
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = if (isErr) MaterialTheme.colorScheme.errorContainer else semantic.positive.copy(alpha = 0.14f)
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(banner, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { supportViewModel.clearMessages() }) { Text(if (isArabic) "إغلاق" else "Dismiss") }
                    }
                }
            }
        }

        // Direct Phone & WhatsApp Cards
        items(MonetizationConfig.SUPPORT_PHONES) { phone ->
            Card(shape = RoundedCornerShape(14.dp)) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (isArabic) phone.labelAr else phone.labelEn, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(phone.displayNumber, style = MizanMonoNumericStyle, color = MaterialTheme.colorScheme.primary)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                val intent = supportViewModel.buildWhatsAppIntent(
                                    phone = phone,
                                    customBody = if (isArabic) "مرحباً فريق الدعم الفني لتطبيق ميزان ERP، لدي استفسار:" else "Hello Mizan ERP Support:",
                                    deviceAccountId = deviceAccountId,
                                    uiMode = uiMode,
                                    accountMode = accountMode,
                                    planTier = planTier,
                                    isArabic = isArabic
                                )
                                context.startActivity(intent)
                            },
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isArabic) "واتساب" else "WhatsApp")
                        }
                        OutlinedButton(
                            onClick = { context.startActivity(supportViewModel.buildCallIntent(phone)) },
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.Default.Call, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isArabic) "اتصال" else "Call")
                        }
                    }
                }
            }
        }

        // Direct Support Emails
        item {
            Card(shape = RoundedCornerShape(14.dp)) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (isArabic) "البريد الإلكتروني الرسمي للدعم" else "Official Support Emails", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    MonetizationConfig.SUPPORT_EMAILS.forEach { email ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(email, style = MizanMonoNumericStyle, modifier = Modifier.weight(1f))
                            OutlinedButton(
                                onClick = {
                                    val intent = supportViewModel.buildEmailIntent(
                                        emailAddress = email,
                                        subject = if (isArabic) "طلب دعم فني — ميزان ERP" else "Support Request — Mizan ERP",
                                        body = if (isArabic) "مرحباً فريق ميزان،\n" else "Hello Mizan Team,\n",
                                        deviceAccountId = deviceAccountId,
                                        uiMode = uiMode,
                                        accountMode = accountMode,
                                        planTier = planTier,
                                        isArabic = isArabic
                                    )
                                    context.startActivity(intent)
                                }
                            ) {
                                Icon(Icons.Default.Email, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(if (isArabic) "مراسلة" else "Email")
                            }
                        }
                    }
                }
            }
        }

        // Send Feedback / Suggestion Form
        item {
            Card(shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isArabic) "أرسل ملاحظة أو اقتراحاً أو بلاغ مشكلة" else "Send Feedback, Suggestion, or Issue",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = if (uiState.isSignedInWithGoogle) {
                            if (isArabic) "متصل بحساب جوجل: ستُرسل ملاحظتك مباشرةً إلى فريق ميزان سحابياً." else "Signed in with Google: submits directly to our team."
                        } else {
                            if (isArabic) "حساب محلي أوفلاين: ستُحفظ ملاحظتك محلياً وتُفتح تلقائياً عبر واتساب أو البريد لإرسالها دون الحاجة لتسجيل دخول جوجل."
                            else "Local offline mode: saves locally and opens WhatsApp or Email automatically with technical diagnostics."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(categories) { (key, label) ->
                            FilterChip(
                                selected = category == key,
                                onClick = { category = key },
                                label = { Text(label) }
                            )
                        }
                    }
                    if (!uiState.isSignedInWithGoogle) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = preferredLocalChannel == "whatsapp",
                                onClick = { preferredLocalChannel = "whatsapp" },
                                label = { Text(if (isArabic) "إرسال عبر واتساب" else "Send via WhatsApp") }
                            )
                            FilterChip(
                                selected = preferredLocalChannel == "email",
                                onClick = { preferredLocalChannel = "email" },
                                label = { Text(if (isArabic) "إرسال عبر البريد" else "Send via Email") }
                            )
                        }
                    }
                    OutlinedTextField(
                        value = message,
                        onValueChange = { message = it },
                        label = { Text(if (isArabic) "اكتب ملاحظتك أو اقتراحك هنا..." else "Write your feedback or suggestion...") },
                        minLines = 3,
                        maxLines = 6,
                        modifier = Modifier.fillMaxWidth().testTag("feedback_message_input")
                    )
                    Button(
                        enabled = !uiState.isSubmitting && message.trim().length >= 4,
                        onClick = {
                            supportViewModel.submitBetaFeedback(
                                category = category,
                                message = message,
                                screenName = "SupportFeedbackScreen",
                                planTier = planTier,
                                isArabic = isArabic,
                                preferredLocalChannel = preferredLocalChannel
                            )
                            message = ""
                        },
                        modifier = Modifier.fillMaxWidth().testTag("submit_feedback_btn")
                    ) {
                        Text(if (isArabic) "إرسال الملاحظة" else "Submit Feedback")
                    }
                }
            }
        }

        if (uiState.history.isNotEmpty()) {
            item {
                Text(
                    text = if (isArabic) "سجل ملاحظاتك المرسلة (${uiState.history.size})" else "Your Submitted Feedback (${uiState.history.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold
                )
            }
            items(uiState.history.take(5), key = { it.id }) { fb ->
                Card(shape = RoundedCornerShape(12.dp)) {
                    Column(modifier = Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("${fb.category} • ${fb.deliveryChannel}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        Text(fb.message, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }

        item { Spacer(Modifier.height(24.dp)) }
    }
}
