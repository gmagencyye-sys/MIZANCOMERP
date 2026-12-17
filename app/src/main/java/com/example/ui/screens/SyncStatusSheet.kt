package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Science
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.entity.SyncOutboxEntity
import com.example.data.repository.SyncBadgeStatus
import com.example.data.repository.SyncBadgeSummary
import com.example.ui.components.MizanStatusBadge
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle

/**
 * Interactive Sync Outbox modal dialog opened when the user taps the live TopAppBar Sync Badge.
 */
@Composable
fun SyncStatusSheetDialog(
    isArabic: Boolean,
    badgeSummary: SyncBadgeSummary,
    outboxItems: List<SyncOutboxEntity>,
    onSyncNow: () -> Unit,
    onClearSynced: () -> Unit,
    onOpenCloudSettings: () -> Unit,
    onDismiss: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val (statusTitle, statusIcon, statusTint) = when (badgeSummary.status) {
        SyncBadgeStatus.DEMO_ISOLATED -> Triple(
            if (isArabic) "وضع تجريبي معزول (محلي فقط)" else "Demo Isolated (Local Only)",
            Icons.Filled.Science,
            semantic.warning
        )
        SyncBadgeStatus.LOCAL_ONLY -> Triple(
            if (isArabic) "حفظ محلي آمن (بدون ربط سحابي)" else "Local-First Safe Storage",
            Icons.Filled.CloudOff,
            MaterialTheme.colorScheme.onSurfaceVariant
        )
        SyncBadgeStatus.SYNCING -> Triple(
            if (isArabic) "جارٍ رفع العمليات إلى السحابة..." else "Syncing outbox to cloud...",
            Icons.Filled.CloudSync,
            MaterialTheme.colorScheme.primary
        )
        SyncBadgeStatus.ERROR -> Triple(
            if (isArabic) "تعذّرت مزامنة ${badgeSummary.failedCount} عملية" else "${badgeSummary.failedCount} Sync Errors",
            Icons.Filled.ErrorOutline,
            semantic.negative
        )
        SyncBadgeStatus.PENDING -> Triple(
            if (isArabic) "${badgeSummary.pendingCount} عملية بانتظار المزامنة" else "${badgeSummary.pendingCount} Pending Operations",
            Icons.Filled.CloudUpload,
            semantic.warning
        )
        SyncBadgeStatus.SYNCED -> Triple(
            if (isArabic) "البيانات متزامنة بالكامل" else "All Data Synced",
            Icons.Filled.CloudDone,
            semantic.positive
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("sync_status_dialog"),
        icon = {
            if (badgeSummary.status == SyncBadgeStatus.SYNCING) {
                CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
            } else {
                Icon(statusIcon, contentDescription = null, tint = statusTint)
            }
        },
        title = {
            Text(
                text = if (isArabic) "حالة المزامنة وطابور الإرسال" else "Sync Status & Outbox Queue",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(
                            text = statusTitle,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = statusTint
                        )
                        if (!badgeSummary.lastSyncedAtIso.isNullOrBlank()) {
                            Text(
                                text = (if (isArabic) "آخر مزامنة: " else "Last synced: ") +
                                    badgeSummary.lastSyncedAtIso.take(19).replace('T', ' '),
                                style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (!badgeSummary.lastMessage.isNullOrBlank()) {
                            Text(
                                text = badgeSummary.lastMessage,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }

                if (outboxItems.isNotEmpty()) {
                    HorizontalDivider()
                    Text(
                        text = if (isArabic) "أحدث العمليات في طابور الإرسال (${outboxItems.size})" else "Recent Outbox Queue (${outboxItems.size})",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        items(outboxItems.take(25), key = { it.id }) { item ->
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 10.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = item.displayRef.ifBlank { item.entityId },
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = outboxTypeLabel(item.entityType, isArabic) +
                                                if (item.lastError.isNotBlank()) " • ${item.lastError}" else "",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (item.status == "failed") semantic.negative else MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    Spacer(Modifier.width(6.dp))
                                    val (badgeText, bg, fg) = when (item.status) {
                                        "synced" -> Triple(
                                            if (isArabic) "متزامن" else "Synced",
                                            semantic.positive.copy(alpha = 0.14f),
                                            semantic.positive
                                        )
                                        "failed" -> Triple(
                                            if (isArabic) "فشل (${item.retryCount})" else "Failed (${item.retryCount})",
                                            semantic.negative.copy(alpha = 0.14f),
                                            semantic.negative
                                        )
                                        else -> Triple(
                                            if (isArabic) "بانتظار" else "Pending",
                                            semantic.warning.copy(alpha = 0.16f),
                                            semantic.warning
                                        )
                                    }
                                    MizanStatusBadge(
                                        label = badgeText,
                                        containerColor = bg,
                                        contentColor = fg
                                    )
                                }
                            }
                        }
                    }
                }

                if (outboxItems.any { it.status == "synced" }) {
                    OutlinedButton(
                        onClick = onClearSynced,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("sync_clear_synced_button")
                    ) {
                        Icon(Icons.Filled.DeleteSweep, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (isArabic) "تنظيف العمليات المتزامنة" else "Clear Synced History")
                    }
                }
            }
        },
        confirmButton = {
            if (badgeSummary.status != SyncBadgeStatus.DEMO_ISOLATED && badgeSummary.status != SyncBadgeStatus.LOCAL_ONLY) {
                Button(
                    onClick = onSyncNow,
                    enabled = badgeSummary.status != SyncBadgeStatus.SYNCING,
                    modifier = Modifier.testTag("sync_now_button")
                ) {
                    Text(if (isArabic) "مزامنة الآن" else "Sync Now")
                }
            } else {
                Button(
                    onClick = {
                        onDismiss()
                        onOpenCloudSettings()
                    },
                    modifier = Modifier.testTag("sync_open_cloud_settings_button")
                ) {
                    Text(if (isArabic) "إعدادات السحابة والنسخ" else "Cloud & Backup Settings")
                }
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.testTag("sync_dialog_close_button")
            ) {
                Text(if (isArabic) "إغلاق" else "Close")
            }
        }
    )
}

private fun outboxTypeLabel(type: String, isArabic: Boolean): String = when (type) {
    "journal_entry" -> if (isArabic) "قيد محاسبي" else "Journal Entry"
    "invoice" -> if (isArabic) "فاتورة" else "Invoice"
    "voucher" -> if (isArabic) "سند مالي" else "Voucher"
    "branch" -> if (isArabic) "فرع" else "Branch"
    else -> type
}
