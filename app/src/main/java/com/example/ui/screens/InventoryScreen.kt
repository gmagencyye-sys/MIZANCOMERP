package com.example.ui.screens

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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FactCheck
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.LocalOffer
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Warehouse
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material.icons.filled.Close
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.repository.ImportTargetKind
import com.example.domain.model.ValuationMethod
import com.example.domain.money.MoneyEngine
import com.example.domain.security.MizanPermission
import com.example.domain.security.RbacEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.DataImportViewModel
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.P2pInventoryCloudViewModel
import java.time.LocalDate

@Composable
fun InventoryScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onCreateItem: (String, String, String, String, String, ValuationMethod, String, Long, Long, Long, String, String, String, () -> Unit) -> Unit,
    onAdjustStock: (String, String, String, String, Long, Long, String, String, () -> Unit) -> Unit,
    onTransferStock: (String, String, String, String, Long, () -> Unit) -> Unit,
    onSaveUom: (String, String, String, String, Long, Long, () -> Unit) -> Unit,
    governanceViewModel: InventoryAndGovernanceViewModel? = null,
    dataImportViewModel: DataImportViewModel? = null,
    p2pCloudViewModel: P2pInventoryCloudViewModel? = null,
    userUid: String = ""
) {
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }
    var showNewItem by remember { mutableStateOf(false) }
    var showAdjust by remember { mutableStateOf(false) }
    var showTransfer by remember { mutableStateOf(false) }
    var showNewUom by remember { mutableStateOf(false) }
    var showLookupScanner by remember { mutableStateOf(false) }
    var showStockCountSheet by remember { mutableStateOf(false) }
    var showImportWizard by remember { mutableStateOf(false) }
    var showP2pCloudWorkspace by rememberSaveable { mutableStateOf(false) }
    var barcodeTiersItem by remember { mutableStateOf<InventoryItemEntity?>(null) }
    var barcodeFilter by rememberSaveable { mutableStateOf("") }
    var showWarehouseEditor by rememberSaveable { mutableStateOf(false) }
    var editingWarehouseId by rememberSaveable { mutableStateOf<String?>(null) }
    var toggleTargetWarehouseId by rememberSaveable { mutableStateOf<String?>(null) }
    var deleteTargetWarehouseId by rememberSaveable { mutableStateOf<String?>(null) }

    val govUiState = governanceViewModel?.uiState?.collectAsStateWithLifecycle()?.value
    val canManageInventory = remember(state.activeUser) {
        RbacEngine.hasPermission(state.activeUser, MizanPermission.INVENTORY_MANAGE)
    }
    val activeWarehouses = remember(state.commercial.warehouses) {
        state.commercial.warehouses.filter { it.isActive }
    }
    val warehouseMap = remember(state.commercial.warehouses) { state.commercial.warehouses.associateBy { it.id } }
    val editingWarehouse = editingWarehouseId?.let { warehouseMap[it] }
    val toggleTargetWarehouse = toggleTargetWarehouseId?.let { warehouseMap[it] }
    val deleteTargetWarehouse = deleteTargetWarehouseId?.let { warehouseMap[it] }
    val itemMap = remember(state.commercial.inventoryItems) { state.commercial.inventoryItems.associateBy { it.id } }
    val visibleItems = remember(state.commercial.inventoryItems, barcodeFilter) {
        val q = barcodeFilter.trim().lowercase()
        if (q.isEmpty()) state.commercial.inventoryItems
        else state.commercial.inventoryItems.filter {
            it.sku.lowercase().contains(q) || it.barcode.lowercase().contains(q) || it.nameAr.lowercase().contains(q) || it.nameEn.lowercase().contains(q)
        }
    }

    Scaffold(
        floatingActionButton = {
            if (selectedTab == 0 || selectedTab == 3) {
                FloatingActionButton(
                    onClick = { if (selectedTab == 3) showNewUom = true else showNewItem = true },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.testTag("fab_new_item")
                ) {
                    Icon(Icons.Default.Add, contentDescription = strings.newItem)
                }
            } else if (selectedTab == 1 && canManageInventory && governanceViewModel != null) {
                FloatingActionButton(
                    onClick = {
                        governanceViewModel.clearFeedback()
                        editingWarehouseId = null
                        showWarehouseEditor = true
                    },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.testTag("fab_new_warehouse")
                ) {
                    Icon(Icons.Default.Add, contentDescription = strings.pick("مستودع جديد", "New Warehouse"))
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("inventory_screen")
        ) {
            TabRow(selectedTabIndex = selectedTab) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text(strings.itemsTab, maxLines = 1) }, modifier = Modifier.testTag("tab_items"))
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text(strings.warehousesTab, maxLines = 1) }, modifier = Modifier.testTag("tab_warehouses"))
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text(strings.movementsTab, maxLines = 1) }, modifier = Modifier.testTag("tab_movements"))
                Tab(selected = selectedTab == 3, onClick = { selectedTab = 3 }, text = { Text(strings.uomTab, maxLines = 1) }, modifier = Modifier.testTag("tab_uoms"))
            }

            if (p2pCloudViewModel != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.End
                ) {
                    FilledTonalButton(
                        onClick = { showP2pCloudWorkspace = true },
                        modifier = Modifier.testTag("btn_open_p2p_cloud_workspace")
                    ) {
                        Text(strings.pick("المشتريات والمخزون السحابي (P2P)", "Cloud P2P & Inventory"))
                    }
                }
            }

            if (showP2pCloudWorkspace && p2pCloudViewModel != null) {
                Dialog(onDismissRequest = { showP2pCloudWorkspace = false }) {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        modifier = Modifier.fillMaxSize()
                    ) {
                        P2pInventoryCloudScreen(
                            company = state.activeCompany,
                            accountingEntityId = state.activeCompany?.cloudWorkspaceId.orEmpty(),
                            userUid = userUid,
                            isArabic = state.isArabic,
                            viewModel = p2pCloudViewModel,
                            onClose = { showP2pCloudWorkspace = false }
                        )
                    }
                }
            }

            if (govUiState != null && (govUiState.statusMessage != null || govUiState.errorMessage != null)) {
                val isError = govUiState.errorMessage != null
                Surface(
                    color = if (isError) MaterialTheme.colorScheme.errorContainer else semantic.positiveContainer,
                    contentColor = if (isError) MaterialTheme.colorScheme.onErrorContainer else semantic.positive,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag(if (isError) "inventory_gov_error_banner" else "inventory_gov_status_banner")
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = govUiState.errorMessage ?: govUiState.statusMessage.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f)
                        )
                        IconButton(onClick = { governanceViewModel.clearFeedback() }) {
                            Icon(
                                imageVector = Icons.Default.Close,
                                contentDescription = strings.pick("إغلاق الرسالة", "Dismiss message")
                            )
                        }
                    }
                }
            }

            if (selectedTab == 0) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    item {
                        OutlinedTextField(
                            value = barcodeFilter,
                            onValueChange = { barcodeFilter = it },
                            placeholder = { Text(strings.pick("بحث بالاسم أو مسح الباركود...", "Search or scan barcode...")) },
                            trailingIcon = {
                                IconButton(
                                    onClick = { showLookupScanner = true },
                                    modifier = Modifier.testTag("inventory_scan_barcode_btn")
                                ) {
                                    Icon(Icons.Default.QrCodeScanner, contentDescription = strings.pick("مسح باركود", "Scan Barcode"), tint = MaterialTheme.colorScheme.primary)
                                }
                            },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            FilledTonalButton(
                                onClick = { showAdjust = true },
                                enabled = state.commercial.inventoryItems.isNotEmpty() && activeWarehouses.isNotEmpty(),
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("btn_adjust_stock")
                            ) {
                                Icon(Icons.Default.Tune, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(strings.adjustStock, maxLines = 1)
                            }
                            FilledTonalButton(
                                onClick = { showTransfer = true },
                                enabled = state.commercial.inventoryItems.isNotEmpty() && activeWarehouses.size >= 2,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("btn_transfer_stock")
                            ) {
                                Icon(Icons.Default.SwapHoriz, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(strings.transferStock, maxLines = 1)
                            }
                        }
                    }
                    if (dataImportViewModel != null) {
                        item {
                            FilledTonalButton(
                                onClick = {
                                    dataImportViewModel.setTargetKind(ImportTargetKind.INVENTORY_ITEMS)
                                    showImportWizard = true
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("btn_inventory_import_excel_csv")
                            ) {
                                Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(strings.pick("استيراد أصناف من Excel / CSV", "Import Items from Excel / CSV"), maxLines = 1)
                            }
                        }
                    }
                    if (governanceViewModel != null) {
                        item {
                            FilledTonalButton(
                                onClick = { showStockCountSheet = true },
                                enabled = activeWarehouses.isNotEmpty(),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("btn_open_stock_count")
                            ) {
                                Icon(Icons.AutoMirrored.Filled.FactCheck, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(strings.pick("الجرد المخزني الفعلي والتسويات (Maker-Checker)", "Physical Stock Count & Adjustments"))
                            }
                        }
                    }

                    if (visibleItems.isEmpty()) {
                        item {
                            MizanEmptyState(
                                icon = Icons.Default.Inventory2,
                                title = strings.pick("لا توجد أصناف مخزنية", "No inventory items"),
                                subtitle = strings.pick("اضغط + لتعريف صنف جديد بتقييم الوارد أولاً أو المتوسط المرجح.", "Tap + to create a FIFO or Weighted-Avg item.")
                            )
                        }
                    } else {
                        items(visibleItems, key = { it.id }) { item ->
                            val isLow = item.qtyOnHandScaled <= item.reorderLevelScaled
                            val whStocks = state.commercial.warehouseStocks.filter { it.itemId == item.id && it.qtyScaled != 0L }
                            Card(
                                shape = RoundedCornerShape(16.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(
                                    modifier = Modifier.padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = item.sku,
                                            style = MizanMonoNumericStyle.copy(fontSize = 13.sp),
                                            color = MaterialTheme.colorScheme.primary
                                        )
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            MizanStatusBadge(
                                                label = if (item.valuationMethod == "fifo") "FIFO" else "W-AVG",
                                                containerColor = semantic.infoContainer,
                                                contentColor = semantic.info
                                            )
                                            MizanStatusBadge(
                                                label = "${MoneyEngine.formatQtyScaled(item.qtyOnHandScaled)} ${item.unitAr}",
                                                containerColor = if (isLow) semantic.warningContainer else semantic.positiveContainer,
                                                contentColor = if (isLow) semantic.warning else semantic.positive
                                            )
                                        }
                                    }
                                    Text(
                                        text = if (state.isArabic) item.nameAr else item.nameEn,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Column {
                                            Text(strings.pick("متوسط التكلفة", "Avg Cost"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            if (state.canViewCosts) {
                                                MizanAmountText(item.weightedAvgCostMinor, item.currencyCode, fontSize = 13.sp)
                                            } else {
                                                Text("••••", style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            }
                                        }
                                        Column(horizontalAlignment = Alignment.End) {
                                            Text(strings.pick("سعر البيع", "Sale Price"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(item.salePriceMinor, item.currencyCode, fontSize = 13.sp)
                                        }
                                    }
                                    if (whStocks.isNotEmpty()) {
                                        whStocks.forEach { ws ->
                                            val wh = warehouseMap[ws.warehouseId]
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                                Text(
                                                    text = wh?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: ws.warehouseId,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                                )
                                                Text(
                                                    text = MoneyEngine.formatQtyScaled(ws.qtyScaled),
                                                    style = MizanMonoNumericStyle.copy(fontSize = 12.sp)
                                                )
                                            }
                                        }
                                    }
                                    if (governanceViewModel != null) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                            TextButton(
                                                onClick = { barcodeTiersItem = item },
                                                modifier = Modifier.testTag("btn_item_barcodes_tiers_${item.sku}")
                                            ) {
                                                Icon(Icons.Default.LocalOffer, contentDescription = null, modifier = Modifier.size(16.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text(strings.pick("الباركود والأسعار", "Barcodes & Price Tiers"))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            } else if (selectedTab == 1) {
                WarehousesTabContent(
                    warehouses = state.commercial.warehouses,
                    warehouseStocks = state.commercial.warehouseStocks,
                    branches = state.growth.branches,
                    isArabic = state.isArabic,
                    strings = strings,
                    canManageInventory = canManageInventory && governanceViewModel != null,
                    onCreateNew = {
                        governanceViewModel?.clearFeedback()
                        editingWarehouseId = null
                        showWarehouseEditor = true
                    },
                    onEdit = { wh ->
                        governanceViewModel?.clearFeedback()
                        editingWarehouseId = wh.id
                        showWarehouseEditor = true
                    },
                    onRequestToggleActive = { wh ->
                        governanceViewModel?.clearFeedback()
                        toggleTargetWarehouseId = wh.id
                    },
                    onRequestDelete = { wh ->
                        governanceViewModel?.clearFeedback()
                        deleteTargetWarehouseId = wh.id
                    }
                )
            } else if (selectedTab == 2) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    items(state.commercial.stockMovements, key = { it.id }) { mov ->
                        val item = itemMap[mov.itemId]
                        val wh = warehouseMap[mov.warehouseId]
                        val isIn = mov.qtyDeltaScaled > 0L
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${mov.referenceNo} • ${mov.movementType.uppercase()}",
                                        style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                    Text(
                                        text = item?.let { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: mov.itemId,
                                        style = MaterialTheme.typography.bodyMedium
                                    )
                                    Text(
                                        text = "${mov.movementDate} • ${wh?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: mov.warehouseId}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Column(horizontalAlignment = Alignment.End) {
                                    Text(
                                        text = (if (isIn) "+" else "") + MoneyEngine.formatQtyScaled(mov.qtyDeltaScaled),
                                        style = MizanMonoNumericStyle.copy(fontSize = 14.sp),
                                        color = if (isIn) semantic.positive else semantic.negative
                                    )
                                    if (state.canViewCosts) {
                                        MizanAmountText(mov.totalCostMinor, item?.currencyCode.orEmpty(), fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    items(state.enterprise.unitsOfMeasure, key = { it.code }) { uom ->
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column {
                                    Text("${uom.code} — ${if (state.isArabic) uom.nameAr else uom.nameEn}", style = MaterialTheme.typography.titleSmall)
                                    Text("${strings.pick("الوحدة الأساس", "Base UoM")}: ${uom.baseUomCode}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                MizanStatusBadge("${uom.numerator} / ${uom.denominator}", semantic.infoContainer, semantic.info)
                            }
                        }
                    }
                }
            }
        }
    }

    if (showNewItem) {
        NewItemDialog(
            state = state,
            strings = strings,
            onDismiss = { showNewItem = false },
            onSubmit = { sku, ar, en, cat, unit, method, ccy, sale, cost, reorder, invAcc, cogsAcc, revAcc ->
                onCreateItem(sku, ar, en, cat, unit, method, ccy, sale, cost, reorder, invAcc, cogsAcc, revAcc) { showNewItem = false }
            }
        )
    }

    if (showAdjust) {
        StockAdjustmentDialog(
            state = state,
            strings = strings,
            onDismiss = { showAdjust = false },
            onSubmit = { itemId, whId, periodId, date, delta, cost, offsetAcc, reason ->
                onAdjustStock(itemId, whId, periodId, date, delta, cost, offsetAcc, reason) { showAdjust = false }
            }
        )
    }

    if (showTransfer) {
        StockTransferDialog(
            state = state,
            strings = strings,
            onDismiss = { showTransfer = false },
            onSubmit = { itemId, fromWh, toWh, date, qty ->
                onTransferStock(itemId, fromWh, toWh, date, qty) { showTransfer = false }
            }
        )
    }

    if (showStockCountSheet && governanceViewModel != null) {
        StockCountWorkflowSheet(
            state = state,
            strings = strings,
            govViewModel = governanceViewModel,
            onDismiss = { showStockCountSheet = false }
        )
    }

    if (showImportWizard && dataImportViewModel != null) {
        DataImportWizardSheet(
            state = state,
            strings = strings,
            importViewModel = dataImportViewModel,
            onDismiss = { showImportWizard = false }
        )
    }

    val activeItemForTiers = barcodeTiersItem
    if (activeItemForTiers != null && governanceViewModel != null) {
        ItemBarcodesAndTiersSheet(
            state = state,
            strings = strings,
            item = activeItemForTiers,
            govViewModel = governanceViewModel,
            onDismiss = { barcodeTiersItem = null }
        )
    }

    if (showNewUom) {
        var code by remember { mutableStateOf("PACK") }
        var nameAr by remember { mutableStateOf("عبوة") }
        var nameEn by remember { mutableStateOf("Pack") }
        var baseCode by remember { mutableStateOf("EA") }
        var numText by remember { mutableStateOf("6") }
        var denText by remember { mutableStateOf("1") }
        Dialog(onDismissRequest = { showNewUom = false }) {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(strings.pick("وحدة قياس كسرية جديدة", "New Rational UoM"), style = MaterialTheme.typography.titleLarge)
                    OutlinedTextField(code, { code = it }, label = { Text("Code") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("الاسم بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("الاسم بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(baseCode, { baseCode = it }, label = { Text(strings.pick("الوحدة الأساس", "Base UoM")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(numText, { numText = it }, label = { Text(strings.pick("البسط", "Numerator")) }, singleLine = true, modifier = Modifier.weight(1f))
                        OutlinedTextField(denText, { denText = it }, label = { Text(strings.pick("المقام", "Denominator")) }, singleLine = true, modifier = Modifier.weight(1f))
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { showNewUom = false }) { Text(strings.cancel) }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                val n = numText.toLongOrNull() ?: 1L
                                val d = denText.toLongOrNull() ?: 1L
                                onSaveUom(code, nameAr, nameEn, baseCode, n, d) { showNewUom = false }
                            },
                            enabled = code.isNotBlank() && nameAr.isNotBlank()
                        ) { Text(strings.save) }
                    }
                }
            }
        }
    }

    if (showLookupScanner) {
        BarcodeScannerDialog(
            isArabic = state.isArabic,
            onDismiss = { showLookupScanner = false },
            onBarcodeScanned = { scanned -> barcodeFilter = scanned }
        )
    }

    if (showWarehouseEditor && governanceViewModel != null) {
        WarehouseEditorDialog(
            editing = editingWarehouse,
            existingWarehouseCodes = state.commercial.warehouses.map { it.code },
            branches = state.growth.branches,
            isArabic = state.isArabic,
            strings = strings,
            isBusy = govUiState?.isBusy == true,
            serverError = govUiState?.errorMessage,
            onClearServerError = { governanceViewModel.clearFeedback() },
            onDismiss = {
                governanceViewModel.clearFeedback()
                showWarehouseEditor = false
                editingWarehouseId = null
            },
            onSave = { draft ->
                val target = editingWarehouse
                if (target == null) {
                    governanceViewModel.createWarehouse(
                        companyId = state.activeCompanyId,
                        draft = draft,
                        actor = state.activeUser
                    ) {
                        showWarehouseEditor = false
                        editingWarehouseId = null
                    }
                } else {
                    governanceViewModel.updateWarehouse(
                        companyId = state.activeCompanyId,
                        warehouseId = target.id,
                        draft = draft,
                        actor = state.activeUser
                    ) {
                        showWarehouseEditor = false
                        editingWarehouseId = null
                    }
                }
            }
        )
    }

    val toggleTarget = toggleTargetWarehouse
    if (toggleTarget != null && governanceViewModel != null) {
        WarehouseToggleActiveDialog(
            warehouse = toggleTarget,
            strings = strings,
            isBusy = govUiState?.isBusy == true,
            errorMessage = govUiState?.errorMessage,
            onDismiss = {
                governanceViewModel.clearFeedback()
                toggleTargetWarehouseId = null
            },
            onConfirm = {
                governanceViewModel.setWarehouseActive(
                    companyId = state.activeCompanyId,
                    warehouseId = toggleTarget.id,
                    isActive = !toggleTarget.isActive,
                    actor = state.activeUser
                ) {
                    toggleTargetWarehouseId = null
                }
            }
        )
    }

    val deleteTarget = deleteTargetWarehouse
    if (deleteTarget != null && governanceViewModel != null) {
        WarehouseDeleteConfirmDialog(
            warehouse = deleteTarget,
            strings = strings,
            isBusy = govUiState?.isBusy == true,
            errorMessage = govUiState?.errorMessage,
            onDismiss = {
                governanceViewModel.clearFeedback()
                deleteTargetWarehouseId = null
            },
            onConfirm = {
                governanceViewModel.deleteUnusedWarehouse(
                    companyId = state.activeCompanyId,
                    warehouseId = deleteTarget.id,
                    warehouseCode = deleteTarget.code,
                    actor = state.activeUser
                ) {
                    deleteTargetWarehouseId = null
                }
            }
        )
    }
}

@Composable
private fun NewItemDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (String, String, String, String, String, ValuationMethod, String, Long, Long, Long, String, String, String) -> Unit
) {
    val baseCode = state.baseCurrency?.code.orEmpty()
    var sku by remember { mutableStateOf("SKU-00${state.commercial.inventoryItems.size + 1}") }
    var nameAr by remember { mutableStateOf("") }
    var nameEn by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("عام") }
    var unit by remember { mutableStateOf("قطعة") }
    var method by remember { mutableStateOf(ValuationMethod.WEIGHTED_AVG) }
    var saleText by remember { mutableStateOf("10000") }
    var costText by remember { mutableStateOf("6500") }
    var reorderText by remember { mutableStateOf("5") }

    val invAcc = state.core.accounts.firstOrNull { it.code == "1210" }?.id
        ?: state.core.accounts.firstOrNull { it.accountType == "asset" && it.currencyCode == baseCode }?.id ?: ""
    val cogsAcc = state.core.accounts.firstOrNull { it.code == "5110" }?.id
        ?: state.core.accounts.firstOrNull { it.accountType == "expense" && it.currencyCode == baseCode }?.id ?: ""
    val revAcc = state.core.accounts.firstOrNull { it.accountType == "revenue" && it.currencyCode == baseCode }?.id ?: ""

    var showSkuScanner by remember { mutableStateOf(false) }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(strings.newItem, style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(
                    value = sku,
                    onValueChange = { sku = it },
                    label = { Text(strings.pick("الرمز / الباركود", "SKU / Barcode")) },
                    trailingIcon = {
                        IconButton(onClick = { showSkuScanner = true }) {
                            Icon(Icons.Default.QrCodeScanner, contentDescription = strings.pick("مسح باركود", "Scan Barcode"))
                        }
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("اسم الصنف بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("اسم الصنف بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                MizanDropdownField(
                    label = strings.pick("طريقة التقييم", "Valuation Method"),
                    selectedText = method.name,
                    options = ValuationMethod.entries,
                    optionLabel = { it.name },
                    onSelect = { method = it }
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(saleText, { saleText = it }, label = { Text(strings.pick("سعر البيع", "Sale Price")) }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(costText, { costText = it }, label = { Text(strings.pick("التكلفة", "Unit Cost")) }, singleLine = true, modifier = Modifier.weight(1f))
                }
                OutlinedTextField(reorderText, { reorderText = it }, label = { Text(strings.pick("حد إعادة الطلب", "Reorder Level")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val baseScale = state.baseCurrency?.minorUnitScale ?: 2
                            val sale = runCatching { MoneyEngine.parseMajorToMinor(saleText, baseScale) }.getOrDefault(0L)
                            val cost = runCatching { MoneyEngine.parseMajorToMinor(costText, baseScale) }.getOrDefault(0L)
                            val reorder = runCatching { MoneyEngine.parseQtyToScaled(reorderText) }.getOrDefault(0L)
                            onSubmit(sku, nameAr, nameEn, category, unit, method, baseCode, sale, cost, reorder, invAcc, cogsAcc, revAcc)
                        },
                        enabled = sku.isNotBlank() && nameAr.isNotBlank()
                    ) { Text(strings.save) }
                }
            }
        }
    }
    if (showSkuScanner) {
        BarcodeScannerDialog(
            isArabic = state.isArabic,
            onDismiss = { showSkuScanner = false },
            onBarcodeScanned = { scanned -> sku = scanned }
        )
    }
}

@Composable
private fun StockAdjustmentDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (String, String, String, String, Long, Long, String, String) -> Unit
) {
    val items = state.commercial.inventoryItems
    val warehouses = remember(state.commercial.warehouses) { state.commercial.warehouses.filter { it.isActive } }
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val offsetAccounts = state.core.accounts.filter { it.isActive && it.currencyCode == state.baseCurrency?.code.orEmpty() }

    var itemId by remember { mutableStateOf(items.firstOrNull()?.id ?: "") }
    var warehouseId by remember { mutableStateOf(warehouses.firstOrNull()?.id ?: "") }
    var offsetAccId by remember { mutableStateOf(offsetAccounts.firstOrNull { it.accountType == "equity" || it.accountType == "expense" }?.id ?: offsetAccounts.firstOrNull()?.id ?: "") }
    var deltaText by remember { mutableStateOf("5") }
    var costText by remember { mutableStateOf("40000") }
    var reason by remember { mutableStateOf("جرد مخزني") }

    val date = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(strings.adjustStock, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(
                    label = strings.pick("الصنف", "Item"),
                    selectedText = items.firstOrNull { it.id == itemId }?.let { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                    options = items,
                    optionLabel = { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                    onSelect = { itemId = it.id }
                )
                MizanDropdownField(
                    label = strings.pick("المستودع", "Warehouse"),
                    selectedText = warehouses.firstOrNull { it.id == warehouseId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = warehouses,
                    optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                    onSelect = { warehouseId = it.id }
                )
                OutlinedTextField(deltaText, { deltaText = it }, label = { Text(strings.pick("الفرق (+ زيادة / - نقص)", "Qty Delta (+ / -)")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(costText, { costText = it }, label = { Text(strings.pick("تكلفة الوحدة", "Unit Cost")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                MizanDropdownField(
                    label = strings.pick("حساب التسوية المقابل", "Offset Account"),
                    selectedText = offsetAccounts.firstOrNull { it.id == offsetAccId }?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                    options = offsetAccounts,
                    optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                    onSelect = { offsetAccId = it.id }
                )
                OutlinedTextField(reason, { reason = it }, label = { Text(strings.pick("السبب", "Reason")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val itemCcy = items.firstOrNull { it.id == itemId }?.currencyCode
                            val itemScale = state.core.currencies.firstOrNull { it.code == itemCcy }?.minorUnitScale
                                ?: state.baseCurrency?.minorUnitScale ?: 2
                            val delta = runCatching { MoneyEngine.parseQtyToScaled(deltaText) }.getOrDefault(0L)
                            val cost = runCatching { MoneyEngine.parseMajorToMinor(costText, itemScale) }.getOrDefault(0L)
                            onSubmit(itemId, warehouseId, openPeriod?.id ?: "", date, delta, cost, offsetAccId, reason)
                        },
                        enabled = openPeriod != null && itemId.isNotBlank() && warehouseId.isNotBlank()
                    ) { Text(strings.confirm) }
                }
            }
        }
    }
}

@Composable
private fun StockTransferDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (String, String, String, String, Long) -> Unit
) {
    val items = state.commercial.inventoryItems
    val warehouses = remember(state.commercial.warehouses) { state.commercial.warehouses.filter { it.isActive } }
    var itemId by remember { mutableStateOf(items.firstOrNull()?.id ?: "") }
    var fromWhId by remember { mutableStateOf(warehouses.getOrNull(0)?.id ?: "") }
    var toWhId by remember { mutableStateOf(warehouses.getOrNull(1)?.id ?: "") }
    var qtyText by remember { mutableStateOf("2") }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(strings.transferStock, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(
                    label = strings.pick("الصنف", "Item"),
                    selectedText = items.firstOrNull { it.id == itemId }?.let { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                    options = items,
                    optionLabel = { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                    onSelect = { itemId = it.id }
                )
                MizanDropdownField(
                    label = strings.pick("من مستودع", "From Warehouse"),
                    selectedText = warehouses.firstOrNull { it.id == fromWhId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = warehouses,
                    optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                    onSelect = { fromWhId = it.id }
                )
                MizanDropdownField(
                    label = strings.pick("إلى مستودع", "To Warehouse"),
                    selectedText = warehouses.firstOrNull { it.id == toWhId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = warehouses,
                    optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                    onSelect = { toWhId = it.id }
                )
                OutlinedTextField(qtyText, { qtyText = it }, label = { Text(strings.pick("الكمية المحولة", "Quantity")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val qty = runCatching { MoneyEngine.parseQtyToScaled(qtyText) }.getOrDefault(0L)
                            onSubmit(itemId, fromWhId, toWhId, LocalDate.now().toString(), qty)
                        },
                        enabled = fromWhId != toWhId && itemId.isNotBlank()
                    ) { Text(strings.confirm) }
                }
            }
        }
    }
}
