package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.cloud.RestApproveOverridePayload
import com.example.data.cloud.RestApprovePaymentPayload
import com.example.data.cloud.RestCreateGoodsReceiptPayload
import com.example.data.cloud.RestCreateStockAdjustmentPayload
import com.example.data.cloud.RestCreateStockCountPayload
import com.example.data.cloud.RestCreateSupplierPayload
import com.example.data.cloud.RestDisputeOrVoidSupplierInvoicePayload
import com.example.data.cloud.RestGoodsReceiptLineInput
import com.example.data.cloud.RestP2pDocumentSummary
import com.example.data.cloud.RestPreviewPayableAllocationPayload
import com.example.data.cloud.RestQuarantineDecisionPayload
import com.example.data.cloud.RestReverseGoodsReceiptPayload
import com.example.data.cloud.RestReviewStockCountPayload
import com.example.data.cloud.RestStockAdjustmentLineInput
import com.example.data.cloud.RestSupplierBankChangeDecisionPayload
import com.example.data.cloud.RestSupplierBankChangeRequestPayload
import com.example.data.cloud.RestSupplierLifecyclePayload
import com.example.data.cloud.RestTransitionPurchaseReturnPayload
import com.example.data.local.entity.CompanyEntity
import com.example.ui.viewmodel.P2pInventoryCloudViewModel
import kotlinx.coroutines.launch

/**
 * Operational Jetpack Compose workspace for Batch 2 P2P & Inventory (Online PostgreSQL Only).
 *
 * - Strictly honors STANDALONE_LOCAL vs CLOUD_LINKED_ONLINE_CENTRAL isolation (CON-11).
 * - Displays authoritative server statuses, masked IBANs, valuation & reconciliation (zero local accounting math).
 * - Masks bank IBANs unless `payment.create`/`bank_account.update` and costs unless `item.cost.read`/`fifo_layer.cost.read`.
 * - Gates mutating actions strictly by canonical RBAC permissions from `/context`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun P2pInventoryCloudScreen(
    company: CompanyEntity?,
    accountingEntityId: String,
    userUid: String,
    isArabic: Boolean,
    viewModel: P2pInventoryCloudViewModel,
    onClose: (() -> Unit)? = null
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }

    val activeCompany = company?.takeIf { !it.isDemo && !it.cloudWorkspaceId.isNullOrBlank() }

    val refreshWorkspace = {
        if (activeCompany != null && accountingEntityId.isNotBlank() && userUid.isNotBlank()) {
            viewModel.launchRefresh(activeCompany, accountingEntityId, userUid)
        } else {
            viewModel.clearOnEntitySwitchOrSignOut()
        }
    }

    LaunchedEffect(activeCompany?.id, accountingEntityId, userUid) {
        if (activeCompany != null && accountingEntityId.isNotBlank() && userUid.isNotBlank()) {
            refreshWorkspace()
        } else {
            viewModel.clearOnEntitySwitchOrSignOut()
        }
    }

    val tabs = if (isArabic) {
        listOf("الموردون", "الاستلامات", "فواتير الموردين", "المرتجعات", "المدفوعات", "التحويلات", "الجرد", "التقييم")
    } else {
        listOf("Suppliers", "Receipts", "Invoices", "Returns", "Payments", "Transfers", "Counts", "Valuation")
    }

    var showCreateSupplier by remember { mutableStateOf(false) }
    var supCode by remember { mutableStateOf("") }
    var supName by remember { mutableStateOf("") }
    var supTax by remember { mutableStateOf("") }
    var supIban by remember { mutableStateOf("") }

    var bankReqSupplierId by remember { mutableStateOf<String?>(null) }
    var bankProposedBank by remember { mutableStateOf("") }
    var bankProposedAccount by remember { mutableStateOf("") }
    var bankProposedIban by remember { mutableStateOf("") }
    var bankProposedHolder by remember { mutableStateOf("") }
    var bankReason by remember { mutableStateOf("") }
    var bankReviewReqId by remember { mutableStateOf("") }

    var showCreateGr by remember { mutableStateOf(false) }
    var grQtyScaled by remember { mutableStateOf("100") }
    var grUnitCostMinor by remember { mutableStateOf("1500") }
    var grPoRef by remember { mutableStateOf("") }

    var adjDeltaScaled by remember { mutableStateOf("-100") }
    var adjReason by remember { mutableStateOf("Cycle adjustment") }

    val baseCurrencyCode = state.entityContext?.baseCurrency?.code.orEmpty()
    val defaultOpenPeriod = state.entityContext?.fiscalPeriods?.firstOrNull { it.status == "open" }
    val todayStr = defaultOpenPeriod?.startDate ?: "2026-12-15"

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(12.dp)
            .testTag("p2p_cloud_workspace")
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isArabic) "المشتريات والمخزون السحابي (P2P)" else "Cloud P2P & Inventory",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = state.entityContext?.let {
                        "${it.accountingEntityName} • ${it.baseCurrency?.code ?: "—"} • ${it.actorRoleCode}"
                    } ?: (if (isArabic) "وضع سحابي مباشر عبر PostgreSQL" else "Online PostgreSQL Authoritative Ledger"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (activeCompany != null && accountingEntityId.isNotBlank()) {
                    OutlinedButton(
                        onClick = { refreshWorkspace() },
                        enabled = !state.isLoading
                    ) {
                        Text(if (isArabic) "تحديث" else "Refresh")
                    }
                }
                if (onClose != null) {
                    OutlinedButton(onClick = onClose) {
                        Text(if (isArabic) "إغلاق" else "Close")
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        if (activeCompany == null) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("p2p_standalone_isolated_banner")
            ) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Text(
                        text = if (isArabic) "الوضع المحلي المستقل (معزول عن السحابة)" else "Standalone Local Mode (Cloud Isolated)",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = if (isArabic) {
                            "هذه المنشأة محلية مستقلة ولا ترتبط بدفتر PostgreSQL السحابي (CON-11). اربط منشأة سحابية لإدارة المشتريات والمخزون السحابي."
                        } else {
                            "This company is strictly isolated in Standalone Local mode (CON-11). Switch to a Cloud-Linked entity to access P2P & Inventory."
                        },
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
            return
        }

        state.lastOutcome?.let { outcome ->
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 6.dp)
            ) {
                Text(
                    text = "${outcome.operationState}: ${outcome.documentNumber.ifBlank { outcome.resourceId }} (HTTP ${outcome.httpStatus})",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.padding(10.dp)
                )
            }
        }

        state.errorMessage?.let { errMsg ->
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "${state.errorCode ?: "ERROR"}: $errMsg",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.weight(1f)
                    )
                    if (accountingEntityId.isNotBlank()) {
                        OutlinedButton(onClick = { refreshWorkspace() }) {
                            Text(if (isArabic) "إعادة المحاولة" else "Retry")
                        }
                    }
                }
            }
        }

        if (state.isLoading) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 12.dp),
                horizontalArrangement = Arrangement.Center
            ) {
                CircularProgressIndicator()
            }
        }

        ScrollableTabRow(selectedTabIndex = selectedTab) {
            tabs.forEachIndexed { idx, title ->
                Tab(
                    selected = selectedTab == idx,
                    onClick = { selectedTab = idx },
                    text = { Text(title, maxLines = 1) }
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        when (selectedTab) {
            0 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.hasPermission("party_link.create")) {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = { showCreateSupplier = !showCreateSupplier }) {
                                    Text(if (isArabic) (if (showCreateSupplier) "إخفاء نموذج المورد" else "+ مورد جديد") else (if (showCreateSupplier) "Hide Supplier Form" else "+ New Supplier"))
                                }
                            }
                            if (showCreateSupplier) {
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        OutlinedTextField(value = supCode, onValueChange = { supCode = it }, label = { Text(if (isArabic) "رمز المورد" else "Supplier Code") }, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = supName, onValueChange = { supName = it }, label = { Text(if (isArabic) "اسم المورد" else "Supplier Name") }, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = supTax, onValueChange = { supTax = it }, label = { Text(if (isArabic) "الرقم الضريبي" else "Tax Number") }, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = supIban, onValueChange = { supIban = it }, label = { Text("IBAN") }, modifier = Modifier.fillMaxWidth())
                                        Button(
                                            onClick = {
                                                scope.launch {
                                                    val res = viewModel.createSupplierOnline(
                                                        activeCompany,
                                                        accountingEntityId,
                                                        RestCreateSupplierPayload(
                                                            code = supCode.trim(),
                                                            display_name = supName.trim(),
                                                            tax_number = supTax.trim().ifBlank { null },
                                                            remittance_iban = supIban.trim().ifBlank { null }
                                                        )
                                                    )
                                                    if (res.isSuccess) {
                                                        supCode = ""
                                                        supName = ""
                                                        supTax = ""
                                                        supIban = ""
                                                        showCreateSupplier = false
                                                        refreshWorkspace()
                                                    }
                                                }
                                            },
                                            enabled = supCode.isNotBlank() && supName.isNotBlank()
                                        ) {
                                            Text(if (isArabic) "حفظ المورد سحابياً" else "Save Cloud Supplier")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (state.hasPermission("approval.approve")) {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            OutlinedTextField(
                                value = bankReviewReqId,
                                onValueChange = { bankReviewReqId = it },
                                label = { Text(if (isArabic) "معرف طلب تغيير البنك" else "Bank Request UUID") },
                                modifier = Modifier.weight(1f)
                            )
                            Button(
                                onClick = {
                                    scope.launch {
                                        viewModel.approveSupplierBankChangeOnline(
                                            activeCompany,
                                            accountingEntityId,
                                            bankReviewReqId.trim(),
                                            RestSupplierBankChangeDecisionPayload("approve", "Checker verified")
                                        )
                                        refreshWorkspace()
                                    }
                                },
                                enabled = bankReviewReqId.isNotBlank()
                            ) {
                                Text(if (isArabic) "اعتماد البنك" else "Approve Bank")
                            }
                        }
                    }
                }
                if (state.suppliers.isEmpty()) {
                    item { EmptyP2pNotice(isArabic) }
                } else {
                    items(state.suppliers, key = { it.id }) { sup ->
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("${sup.code} — ${sup.displayName}", fontWeight = FontWeight.Bold)
                                Text(
                                    text = "${sup.partyKind.uppercase()} • ${sup.supplierStatus.uppercase()} • Open AP: ${sup.openPayableMinor} ${sup.currencyCode}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                if (state.canReadRemittance() && sup.remittanceIbanMasked != null) {
                                    Text(
                                        text = "IBAN (${sup.remittanceBankName ?: "Bank"}): ${sup.remittanceIbanMasked}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                }
                                if (sup.duplicateTaxReviewFlag) {
                                    Text(
                                        text = if (isArabic) "تنبيه: رقم ضريبي مكرر للمراجعة" else "Flag: Duplicate Tax Review",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.error
                                    )
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    if (state.hasPermission("party_link.statement.read")) {
                                        OutlinedButton(onClick = {
                                            scope.launch {
                                                viewModel.loadSupplierStatementOnline(activeCompany, accountingEntityId, sup.id)
                                            }
                                        }) {
                                            Text(if (isArabic) "كشف حساب" else "Statement")
                                        }
                                    }
                                    if (state.hasPermission("party_link.update")) {
                                        OutlinedButton(onClick = { bankReqSupplierId = sup.id }) {
                                            Text(if (isArabic) "تغيير البنك" else "Change Bank")
                                        }
                                        OutlinedButton(onClick = {
                                            scope.launch {
                                                val target = if (sup.supplierStatus == "active") "on_hold" else "active"
                                                viewModel.transitionSupplierLifecycleOnline(
                                                    activeCompany,
                                                    accountingEntityId,
                                                    sup.id,
                                                    RestSupplierLifecyclePayload(target_status = target, reason = "Operator toggle")
                                                )
                                                refreshWorkspace()
                                            }
                                        }) {
                                            Text(if (sup.supplierStatus == "active") (if (isArabic) "تجميد" else "Hold") else (if (isArabic) "تنشيط" else "Activate"))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            1 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.hasPermission("stock_adjustment.create") && state.suppliers.isNotEmpty() && state.warehouses.isNotEmpty() && state.items.isNotEmpty() && defaultOpenPeriod != null && baseCurrencyCode.isNotBlank()) {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            OutlinedButton(onClick = { showCreateGr = !showCreateGr }) {
                                Text(if (isArabic) (if (showCreateGr) "إخفاء إنشاء الاستلام" else "+ سند استلام مخزني") else (if (showCreateGr) "Hide GR Form" else "+ New Goods Receipt"))
                            }
                            if (showCreateGr) {
                                val firstSup = state.suppliers.first()
                                val firstWh = state.warehouses.first()
                                val firstItem = state.items.first()
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text("${firstSup.displayName} • ${firstWh.label} • ${firstItem.label}", style = MaterialTheme.typography.bodySmall)
                                        OutlinedTextField(value = grQtyScaled, onValueChange = { grQtyScaled = it }, label = { Text(if (isArabic) "الكمية (مقاسة)" else "Received Qty (scaled)") }, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = grUnitCostMinor, onValueChange = { grUnitCostMinor = it }, label = { Text(if (isArabic) "تكلفة الوحدة (أصغر وحدة)" else "Unit Cost (minor)") }, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = grPoRef, onValueChange = { grPoRef = it }, label = { Text(if (isArabic) "مرجع أمر الشراء" else "PO Reference") }, modifier = Modifier.fillMaxWidth())
                                        Button(
                                            onClick = {
                                                val uomId = firstItem.secondaryId ?: return@Button
                                                scope.launch {
                                                    val res = viewModel.createGoodsReceiptOnline(
                                                        activeCompany,
                                                        accountingEntityId,
                                                        RestCreateGoodsReceiptPayload(
                                                            party_link_id = firstSup.id,
                                                            warehouse_id = firstWh.id,
                                                            fiscal_period_id = defaultOpenPeriod.id,
                                                            receipt_date = todayStr,
                                                            currency_code = baseCurrencyCode,
                                                            external_po_reference = grPoRef.trim().ifBlank { null },
                                                            lines = listOf(
                                                                RestGoodsReceiptLineInput(
                                                                    item_id = firstItem.id,
                                                                    uom_id = uomId,
                                                                    received_qty_scaled = grQtyScaled.trim(),
                                                                    unit_cost_minor = grUnitCostMinor.trim()
                                                                )
                                                            )
                                                        )
                                                    )
                                                    if (res.isSuccess) {
                                                        showCreateGr = false
                                                        refreshWorkspace()
                                                    }
                                                }
                                            },
                                            enabled = firstItem.secondaryId != null && grQtyScaled.isNotBlank() && grUnitCostMinor.isNotBlank()
                                        ) {
                                            Text(if (isArabic) "إنشاء مسودة الاستلام" else "Create GR Draft")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                P2pDocumentListItems(
                    scope = this,
                    docs = state.goodsReceipts,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.decideQuarantineOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestQuarantineDecisionPayload(decision = "accept", notes = "Accepted in Android")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد الفحص" else "Accept QC")
                            }
                        }
                        if (doc.status == "draft" && state.hasPermission("stock_adjustment.post")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.postGoodsReceiptOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "ترحيل GRNI" else "Post GRNI")
                            }
                        }
                        if (doc.status == "posted" && state.hasPermission("stock_adjustment.post") && defaultOpenPeriod != null) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.reverseGoodsReceiptOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestReverseGoodsReceiptPayload(
                                            fiscal_period_id = defaultOpenPeriod.id,
                                            reversal_date = todayStr,
                                            reason = "Reversed from Android P2P"
                                        )
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "عكس الاستلام" else "Reverse")
                            }
                        }
                    }
                )
            }

            2 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                P2pDocumentListItems(
                    scope = this,
                    docs = state.supplierInvoices,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && state.hasPermission("supplier_invoice.match")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.matchSupplierInvoiceOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "مطابقة ثلاثية" else "Match 3-Way")
                            }
                        }
                        if (doc.status == "draft" && doc.extraBadge == "exception_blocked" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.approveSupplierInvoiceOverrideOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestApproveOverridePayload(approval_note = "Checker override approved")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد التجاوز" else "Approve Override")
                            }
                        }
                        if (doc.status == "draft" && (doc.extraBadge == "matched" || doc.extraBadge == "override_approved") && state.hasPermission("supplier_invoice.post")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.postSupplierInvoiceOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "ترحيل الفاتورة" else "Post Invoice")
                            }
                        }
                        if (doc.status == "posted" && state.hasPermission("supplier_invoice.reverse")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    val act = if (doc.workflowStatus == "disputed") "resolve_dispute" else "dispute"
                                    viewModel.disputeOrVoidSupplierInvoiceOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestDisputeOrVoidSupplierInvoicePayload(action = act, reason = "Dispute/resolve check")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (doc.workflowStatus == "disputed") (if (isArabic) "رفع النزاع" else "Resolve Dispute") else (if (isArabic) "نزاع" else "Dispute"))
                            }
                        }
                    }
                )
            }

            3 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                P2pDocumentListItems(
                    scope = this,
                    docs = state.purchaseReturns,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && doc.workflowStatus == "requested" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.transitionPurchaseReturnOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestTransitionPurchaseReturnPayload(target_status = "approved")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد" else "Approve")
                            }
                        }
                        if (doc.status == "draft" && doc.workflowStatus == "received" && state.hasPermission("purchase_return.post")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.postPurchaseReturnOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "ترحيل المرتجع" else "Post Return")
                            }
                        }
                    }
                )
                if (state.debitNotes.isNotEmpty()) {
                    item {
                        Text(
                            text = if (isArabic) "إشعارات مدين الموردين" else "Supplier Debit Notes",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(top = 8.dp)
                        )
                    }
                    P2pDocumentListItems(scope = this, docs = state.debitNotes, isArabic = isArabic)
                }
            }

            4 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = if (isArabic) "إجمالي الذمم الدائنة المفتوحة" else "Total Open Payables",
                                style = MaterialTheme.typography.labelMedium
                            )
                            Text(
                                text = "${state.openPayablesMinor} ${baseCurrencyCode.ifBlank { "minor" }}",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            state.payableAllocationPreviewText?.let { previewTxt ->
                                Text(previewTxt, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                            }
                        }
                    }
                }
                P2pDocumentListItems(
                    scope = this,
                    docs = state.payments,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && doc.workflowStatus != "approved" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.approveSupplierPaymentOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestApprovePaymentPayload(approval_note = "Treasury approved")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد الدفعة" else "Approve")
                            }
                        }
                        if (doc.status == "draft" && doc.workflowStatus == "approved" && state.hasPermission("payment.post")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.postSupplierPaymentOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "ترحيل الدفعة" else "Post Payment")
                            }
                        }
                        if (doc.status == "posted" && state.hasPermission("allocation.read") && state.suppliers.isNotEmpty() && baseCurrencyCode.isNotBlank()) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.previewPayableAllocationsOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        RestPreviewPayableAllocationPayload(
                                            party_link_id = state.suppliers.first().id,
                                            currency_code = doc.currencyCode.ifBlank { baseCurrencyCode },
                                            amount_minor = doc.amountMinor
                                        )
                                    )
                                }
                            }) {
                                Text(if (isArabic) "معاينة FIFO" else "Preview FIFO")
                            }
                        }
                    }
                )
            }

            5 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                P2pDocumentListItems(
                    scope = this,
                    docs = state.transfers,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && doc.workflowStatus == "draft" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.approveStockTransferOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد وحجز" else "Approve & Reserve")
                            }
                        }
                        if (doc.status == "draft" && (doc.workflowStatus == "approved" || doc.workflowStatus == "reserved") && state.hasPermission("stock_transfer.dispatch")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.dispatchStockTransferOnline(activeCompany, accountingEntityId, doc.id)
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "إرسال" else "Dispatch")
                            }
                        }
                        if (doc.status == "draft" && state.hasPermission("stock_transfer.cancel")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.cancelStockTransferOnline(activeCompany, accountingEntityId, doc.id, "Cancelled by operator")
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "إلغاء" else "Cancel")
                            }
                        }
                    }
                )
            }

            6 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.hasPermission("stock_count.create") && state.warehouses.isNotEmpty() && defaultOpenPeriod != null) {
                    item {
                        OutlinedButton(onClick = {
                            scope.launch {
                                viewModel.createStockCountOnline(
                                    activeCompany,
                                    accountingEntityId,
                                    RestCreateStockCountPayload(
                                        warehouse_id = state.warehouses.first().id,
                                        fiscal_period_id = defaultOpenPeriod.id,
                                        count_date = todayStr
                                    )
                                )
                                refreshWorkspace()
                            }
                        }) {
                            Text(if (isArabic) "+ بدء جلسة جرد مخزني" else "+ Start Stock Count Session")
                        }
                    }
                }
                P2pDocumentListItems(
                    scope = this,
                    docs = state.counts,
                    isArabic = isArabic,
                    actions = { doc ->
                        if (doc.status == "draft" && doc.workflowStatus == "counting" && state.hasPermission("stock_count.finalize")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.reviewOrApproveStockCountOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestReviewStockCountPayload(decision = "review")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "مراجعة" else "Review")
                            }
                        }
                        if (doc.status == "draft" && doc.workflowStatus == "reviewed" && state.hasPermission("approval.approve")) {
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.reviewOrApproveStockCountOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        doc.id,
                                        RestReviewStockCountPayload(decision = "approve")
                                    )
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "اعتماد الفروقات" else "Approve Variance")
                            }
                        }
                        if (doc.status == "draft" && doc.workflowStatus == "approved" && state.hasPermission("stock_count.post_variance")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.postStockCountOnline(activeCompany, accountingEntityId, doc.id, "Posted variance")
                                    refreshWorkspace()
                                }
                            }) {
                                Text(if (isArabic) "ترحيل الجرد" else "Post Variance")
                            }
                        }
                    }
                )
                if (state.hasPermission("stock_adjustment.post") && state.warehouses.isNotEmpty() && state.items.isNotEmpty() && defaultOpenPeriod != null) {
                    item {
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(if (isArabic) "تسوية مخزنية مباشرة (Append-Only)" else "Direct Stock Adjustment (Append-Only)", fontWeight = FontWeight.Bold)
                                OutlinedTextField(value = adjDeltaScaled, onValueChange = { adjDeltaScaled = it }, label = { Text(if (isArabic) "فارق الكمية (+/-)" else "Qty Delta (scaled)") }, modifier = Modifier.fillMaxWidth())
                                OutlinedTextField(value = adjReason, onValueChange = { adjReason = it }, label = { Text(if (isArabic) "سبب التسوية" else "Reason") }, modifier = Modifier.fillMaxWidth())
                                Button(onClick = {
                                    scope.launch {
                                        viewModel.createStockAdjustmentOnline(
                                            activeCompany,
                                            accountingEntityId,
                                            RestCreateStockAdjustmentPayload(
                                                warehouse_id = state.warehouses.first().id,
                                                fiscal_period_id = defaultOpenPeriod.id,
                                                adjustment_date = todayStr,
                                                reason = adjReason.trim(),
                                                lines = listOf(RestStockAdjustmentLineInput(item_id = state.items.first().id, quantity_delta_scaled = adjDeltaScaled.trim()))
                                            )
                                        )
                                        refreshWorkspace()
                                    }
                                }, enabled = adjDeltaScaled.isNotBlank() && adjReason.trim().length >= 3) {
                                    Text(if (isArabic) "ترحيل التسوية" else "Post Adjustment")
                                }
                            }
                        }
                    }
                }
            }

            7 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = if (isArabic) "تقييم المخزون ومطابقة الأستاذ العام" else "Inventory Valuation & GL Reconciliation",
                                fontWeight = FontWeight.Bold
                            )
                            val v = state.valuation
                            if (v == null) {
                                Text(if (isArabic) "لا توجد بيانات تقييم بعد." else "No valuation data loaded.")
                            } else {
                                if (v.costVisible && state.canReadInventoryCost()) {
                                    Text("Inventory Valuation (minor): ${v.totalValuationMinor ?: "0"}")
                                    Text("Subledger Inventory (minor): ${v.subledgerMinor ?: "—"}")
                                    Text("GL Inventory Balance (minor): ${v.glMinor ?: "—"}")
                                } else {
                                    Text(
                                        text = if (isArabic) "مبالغ التكلفة مخفية حسب صلاحيات الدور" else "Unit/valuation costs hidden for your RBAC role",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.secondary
                                    )
                                }
                                Text("Variance (minor): ${v.varianceMinor} • ${if (v.reconciled) "RECONCILED" else "UNRECONCILED"}")
                                Text("Active Cost Layers: ${v.layerCount}")
                            }
                            state.reconciliation?.let { rec ->
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(
                                    text = "Subledger-to-GL Status: ${rec.overallStatus}",
                                    fontWeight = FontWeight.SemiBold
                                )
                                rec.rows.forEach { row ->
                                    Text(
                                        text = if (state.canReadInventoryCost()) {
                                            "${row.subledgerCode}: sub=${row.subledgerMinor} | gl=${row.glMinor} | var=${row.varianceMinor}"
                                        } else {
                                            "${row.subledgerCode}: var=${row.varianceMinor} | reconciled=${row.reconciled}"
                                        },
                                        style = MaterialTheme.typography.bodySmall
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    val dialogSupplierId = bankReqSupplierId
    if (activeCompany != null && dialogSupplierId != null) {
        AlertDialog(
            onDismissRequest = { bankReqSupplierId = null },
            title = { Text(if (isArabic) "طلب تغيير الحساب البنكي (Maker-Checker)" else "Request Remittance Change") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedTextField(value = bankProposedBank, onValueChange = { bankProposedBank = it }, label = { Text(if (isArabic) "اسم البنك" else "Bank Name") })
                    OutlinedTextField(value = bankProposedAccount, onValueChange = { bankProposedAccount = it }, label = { Text(if (isArabic) "رقم الحساب" else "Account Number") })
                    OutlinedTextField(value = bankProposedIban, onValueChange = { bankProposedIban = it }, label = { Text("IBAN") })
                    OutlinedTextField(value = bankProposedHolder, onValueChange = { bankProposedHolder = it }, label = { Text(if (isArabic) "المستفيد" else "Beneficiary Name") })
                    OutlinedTextField(value = bankReason, onValueChange = { bankReason = it }, label = { Text(if (isArabic) "السبب" else "Reason") })
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        scope.launch {
                            val res = viewModel.requestSupplierBankChangeOnline(
                                activeCompany,
                                accountingEntityId,
                                dialogSupplierId,
                                RestSupplierBankChangeRequestPayload(
                                    proposed_bank_name = bankProposedBank.trim(),
                                    proposed_account_number = bankProposedAccount.trim(),
                                    proposed_iban = bankProposedIban.trim().ifBlank { null },
                                    proposed_beneficiary_name = bankProposedHolder.trim(),
                                    reason = bankReason.trim()
                                )
                            )
                            if (res.isSuccess) {
                                bankReqSupplierId = null
                                refreshWorkspace()
                            }
                        }
                    },
                    enabled = bankProposedBank.isNotBlank() && bankProposedAccount.trim().length >= 4 && bankProposedHolder.isNotBlank() && bankReason.trim().length >= 3
                ) {
                    Text(if (isArabic) "إرسال الطلب" else "Submit")
                }
            },
            dismissButton = {
                TextButton(onClick = { bankReqSupplierId = null }) {
                    Text(if (isArabic) "إلغاء" else "Cancel")
                }
            }
        )
    }

    state.selectedStatement?.let { stmt ->
        AlertDialog(
            onDismissRequest = { viewModel.clearStatement() },
            title = { Text("${stmt.supplierCode} — ${stmt.supplierName}") },
            text = {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    item {
                        Text(
                            text = "${if (isArabic) "الرصيد الدائن النهائي" else "Closing Payable"}: ${stmt.closingPayableMinor} ${stmt.currencyCode}",
                            fontWeight = FontWeight.Bold
                        )
                    }
                    items(stmt.entries) { e ->
                        Text(
                            text = "${e.entryDate} | ${e.documentNumber} (${e.entryType}) | Dr:${e.debitMinor} Cr:${e.creditMinor} -> Bal:${e.runningBalanceMinor}",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            },
            confirmButton = {
                Button(onClick = { viewModel.clearStatement() }) {
                    Text(if (isArabic) "إغلاق" else "Close")
                }
            }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
private fun P2pDocumentListItems(
    scope: androidx.compose.foundation.lazy.LazyListScope,
    docs: List<RestP2pDocumentSummary>,
    isArabic: Boolean,
    actions: @Composable (RestP2pDocumentSummary) -> Unit = {}
) {
    if (docs.isEmpty()) {
        scope.item { EmptyP2pNotice(isArabic) }
    } else {
        scope.items(docs, key = { it.id }) { doc ->
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(doc.documentNumber.ifBlank { doc.id.take(8) }, fontWeight = FontWeight.Bold)
                        Text(
                            text = "${doc.status.uppercase()} / ${doc.workflowStatus.uppercase()}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary
                        )
                    }
                    if (doc.counterpartyName.isNotBlank()) {
                        Text(doc.counterpartyName, style = MaterialTheme.typography.bodySmall)
                    }
                    Text(
                        text = "${doc.date} • ${doc.amountMinor} ${doc.currencyCode}${doc.extraBadge?.let { " • $it" } ?: ""}",
                        style = MaterialTheme.typography.bodySmall
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        actions(doc)
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyP2pNotice(isArabic: Boolean) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = if (isArabic) "لا توجد سجلات سحابية حالياً." else "No cloud records found.",
            modifier = Modifier.padding(16.dp),
            style = MaterialTheme.typography.bodyMedium
        )
    }
}
