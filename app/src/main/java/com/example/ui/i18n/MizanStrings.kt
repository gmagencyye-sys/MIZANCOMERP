package com.example.ui.i18n

import androidx.compose.runtime.Immutable

@Immutable
class MizanStrings(val isArabic: Boolean) {
    fun pick(ar: String, en: String): String = if (isArabic) ar else en

    // Navigation
    val navDashboard get() = pick("الرئيسية", "Home")
    val navPos get() = pick("نقطة البيع", "POS")
    val navLedger get() = pick("المحاسبة", "Ledger")
    val navCommercial get() = pick("الفواتير", "Sales")
    val navInventory get() = pick("المخزون", "Inventory")
    val navReports get() = pick("التقارير", "Reports")
    val navTreasury get() = pick("الخزينة والأصول", "Treasury & Assets")
    val navHrExpenses get() = pick("الموظفون والرواتب", "HR & Payroll")
    val navApprovals get() = pick("الاعتمادات", "Approvals")
    val navSecurity get() = pick("الفريق والأمان", "Team & Security")
    val navBranches get() = pick("الفروع", "Branches")
    val navGuide get() = pick("تعلّم ميزان", "Learn Mizan")
    val navSettings get() = pick("الإعدادات", "Settings")
    val navMore get() = pick("المزيد", "More")

    // Brand & Top Bar
    val appTitle get() = pick("ميزان", "Mizan")
    val offlineLedgerTag get() = pick("دفتر محاسبي موثّق ومحمي", "Protected Double-Entry Ledger")
    val cloudLedgerTag get() = pick("دفتر سحابي متزامن", "Cloud Synced Ledger")
    val demoBannerTag get() = pick("وضع تجريبي — بيانات افتراضية للاستكشاف", "Demo Mode — Isolated Sample Data")
    val balanced get() = pick("متوازن 100%", "100% Balanced")
    val unbalanced get() = pick("غير متوازن", "Unbalanced")

    // Simple vs Accountant Modes
    val simpleMerchantMode get() = pick("وضع التاجر", "Simple Mode")
    val proAccountantMode get() = pick("وضع المحاسب", "Accountant Mode")

    // Dashboard
    val dashboardCashHeadline get() = pick("رصيد الصناديق والبنوك", "Cash & Bank Balances")
    val totalAssets get() = pick("إجمالي الأصول", "Total Assets")
    val netIncome get() = pick("صافي الربح", "Net Profit")
    val totalRevenue get() = pick("إجمالي المبيعات والإيرادات", "Total Revenue")
    val totalExpenses get() = pick("إجمالي المصروفات", "Total Expenses")
    val receivablesTotal get() = pick("مستحقات لدى العملاء", "Customer Receivables")
    val payablesTotal get() = pick("مستحقات للموردين", "Supplier Payables")
    val postedEntries get() = pick("العمليات المرحّلة", "Posted Entries")
    val quickActions get() = pick("العمليات اليومية السريعة", "Daily Quick Actions")
    val newJournalEntry get() = pick("قيد يومي جديد", "New Journal Entry")
    val newInvoice get() = pick("فاتورة جديدة", "New Invoice")
    val newVoucher get() = pick("سند قبض أو صرف", "Receipt / Payment")
    val recordExpense get() = pick("تسجيل مصروف", "Record Expense")
    val collectPayment get() = pick("قبض من عميل", "Receive Payment")
    val openPosAction get() = pick("بيع سريع", "Quick Sale")
    val scanAiInvoice get() = pick("مسح فاتورة بالذكاء", "AI Invoice Scan")
    val currencyEquilibrium get() = pick("توازن العملات ومراكز الصرف", "Currency & FX Equilibrium")
    val recentEntries get() = pick("أحدث العمليات المسجّلة", "Recent Recorded Activity")
    val lowStockAlerts get() = pick("أصناف قاربت على النفاد", "Low Stock Alerts")

    // Ledger & Advanced Core (100% pure Arabic without developer jargon)
    val ledgerTitle get() = pick("دفتر الأستاذ والقيود اليومية", "General Ledger & Journals")
    val postedTab get() = pick("القيود المرحّلة", "Posted")
    val draftsTab get() = pick("المسودات", "Drafts")
    val closeRevalTab get() = pick("الإقفال وتقييم العملات", "Close & FX Reval")
    val searchEntriesHint get() = pick("بحث في القيود والوصف...", "Search entries & descriptions...")
    val debit get() = pick("مدين", "Debit")
    val credit get() = pick("دائن", "Credit")
    val rateLabel get() = pick("سعر الصرف", "Rate")
    val baseEquivalent get() = pick("المعادل بالأساس", "Base Eq.")
    val reverseEntry get() = pick("قيد عكسي", "Reverse Entry")
    val reversedBadge get() = pick("تم عكسه", "Reversed")
    val reversalBadge get() = pick("قيد عكسي", "Reversal")
    val appendOnlyNotice get() = pick(
        "القيود المرحّلة محمية ضد التعديل أو الحذف؛ للتصحيح أنشئ قيداً عكسياً معتمداً.",
        "Posted entries are strictly immutable; correct via reversal entry only."
    )
    val addLine get() = pick("إضافة سطر", "Add Line")
    val postEntry get() = pick("اعتماد وترحيل القيد", "Post Entry")
    val saveDraft get() = pick("حفظ كمسودة", "Save Draft")
    val postDraft get() = pick("ترحيل المسودة", "Post Draft")
    val annualClose get() = pick("الإقفال السنوي للأرباح المبقاة", "Annual Close to Retained Earnings")
    val fxRevaluation get() = pick("إعادة تقييم فروق العملة غير المحققة", "Unrealized FX Revaluation")
    val cancel get() = pick("إلغاء", "Cancel")
    val save get() = pick("حفظ", "Save")
    val confirm get() = pick("تأكيد", "Confirm")

    // POS & Cash Sessions
    val posOpenShift get() = pick("فتح وردية صندوق", "Open Cash Shift")
    val posCloseShift get() = pick("إغلاق وجرد الوردية", "Count & Close Shift")
    val posCheckout get() = pick("إتمام البيع", "Complete Sale")
    val posPrint80mm get() = pick("إيصال حراري مع رمز الاستجابة", "Thermal Receipt + QR")
    val posCart get() = pick("سلة البيع", "POS Cart")

    // Commercial & Trade Lifecycle
    val invoicesTab get() = pick("الفواتير", "Invoices")
    val ordersTab get() = pick("العروض والأوامر", "Quotes & Orders")
    val notesTab get() = pick("الإشعارات", "Credit/Debit Notes")
    val partiesTab get() = pick("العملاء والموردون", "Parties")
    val recurringTab get() = pick("الدورية والأقساط", "Recurring & Plans")
    val newParty get() = pick("عميل أو مورد جديد", "New Party")
    val newOrder get() = pick("عرض أو أمر جديد", "New Quote / Order")
    val salesInvoice get() = pick("فاتورة مبيعات", "Sales Invoice")
    val purchaseInvoice get() = pick("فاتورة مشتريات", "Purchase Invoice")
    val salesReturn get() = pick("مرتجع مبيعات", "Sales Return")
    val purchaseReturn get() = pick("مرتجع مشتريات", "Purchase Return")
    val quoteInvoice get() = pick("عرض سعر", "Quotation")
    val customer get() = pick("عميل", "Customer")
    val supplier get() = pick("مورد", "Supplier")

    // Inventory & Units
    val itemsTab get() = pick("الأصناف", "Items")
    val warehousesTab get() = pick("المستودعات", "Warehouses")
    val movementsTab get() = pick("حركات المخزون", "Movements")
    val uomTab get() = pick("وحدات القياس", "Units")
    val newItem get() = pick("صنف جديد", "New Item")
    val adjustStock get() = pick("تسوية مخزون", "Adjust Stock")
    val transferStock get() = pick("تحويل بين مستودعين", "Transfer Stock")

    // Reports
    val trialBalance get() = pick("ميزان المراجعة", "Trial Balance")
    val fxEquilibrium get() = pick("مراكز الصرف", "FX Equilibrium")
    val incomeStatement get() = pick("الأرباح والخسائر", "Income Statement")
    val balanceSheet get() = pick("الميزانية العمومية", "Balance Sheet")
    val cashFlowTab get() = pick("التدفقات النقدية", "Cash Flow")
    val subledgerReconTab get() = pick("مطابقة الدفاتر", "GL Reconciliation")
    val accountStatement get() = pick("كشف حساب", "Account Statement")
    val agingReport get() = pick("أعمار الديون", "Aging Report")
    val exportPdf get() = pick("تصدير للطباعة", "Export PDF")
    val exportCsv get() = pick("تصدير للجداول", "Export CSV")

    // Treasury & Assets
    val treasuryTab get() = pick("الصناديق والبنوك", "Cash & Banks")
    val vouchersTab get() = pick("السندات", "Vouchers")
    val reconTab get() = pick("التسوية البنكية", "Reconciliation")
    val assetsTab get() = pick("الأصول الثابتة", "Fixed Assets")
    val runDepreciation get() = pick("احتساب الإهلاك", "Run Depreciation")
    val disposeAsset get() = pick("استبعاد أصل", "Dispose Asset")
    val newAsset get() = pick("تسجيل أصل ثابت", "Register Asset")
    val newReconciliation get() = pick("تسوية جديدة", "New Reconciliation")

    // HR, Payroll & Expenses
    val employeesTab get() = pick("الموظفون", "Employees")
    val payrollTab get() = pick("مسيرات الرواتب", "Payroll Runs")
    val expensesTab get() = pick("مطالبات المصروفات", "Expense Claims")

    // Approvals & Security
    val pendingTab get() = pick("بانتظار الاعتماد", "Pending")
    val historyTab get() = pick("السجل", "History")
    val approveAction get() = pick("اعتماد وترحيل", "Approve & Post")
    val rejectAction get() = pick("رفض", "Reject")
    val encryptedBackup get() = pick("إنشاء نسخة احتياطية مشفرة", "Create Encrypted Backup")
    val verifyRestoreDrill get() = pick("التحقق من سلامة النسخة", "Verify Backup Integrity")

    // Settings
    val activeCompany get() = pick("المنشأة النشطة", "Active Company")
    val appearanceAndLang get() = pick("اللغة والمظهر", "Language & Appearance")
    val darkThemeLabel get() = pick("الوضع الداكن", "Dark Mode")
    val chartOfAccounts get() = pick("دليل الحسابات", "Chart of Accounts")
    val currenciesAndFx get() = pick("العملات وأسعار الصرف", "Currencies & FX Rates")
    val fiscalPeriods get() = pick("الفترات المالية", "Fiscal Periods")
    val auditTrail get() = pick("سجل التدقيق", "Audit Trail")
    val newAccount get() = pick("حساب جديد", "New Account")
    val newCurrency get() = pick("عملة جديدة", "New Currency")
    val updateRate get() = pick("تحديث سعر الصرف", "New FX Rate")

    fun accountTypeLabel(type: String): String = when (type) {
        "asset" -> pick("أصول", "Asset")
        "liability" -> pick("التزامات", "Liability")
        "equity" -> pick("حقوق ملكية", "Equity")
        "revenue" -> pick("إيرادات", "Revenue")
        "expense" -> pick("مصروفات", "Expense")
        "fx_position" -> pick("مركز صرف", "FX Position")
        else -> type
    }

    fun periodStatusLabel(status: String): String = when (status) {
        "open" -> pick("مفتوحة", "Open")
        "closed" -> pick("مغلقة", "Closed")
        "locked" -> pick("مقفلة نهائياً", "Locked")
        else -> status
    }

    fun invoiceTypeLabel(type: String): String = when (type) {
        "sales" -> salesInvoice
        "purchase" -> purchaseInvoice
        "sales_return" -> salesReturn
        "purchase_return" -> purchaseReturn
        "quote" -> quoteInvoice
        else -> type
    }

    fun tradeOrderTypeLabel(type: String): String = when (type) {
        "quotation" -> pick("عرض سعر", "Quotation")
        "sales_order" -> pick("أمر بيع", "Sales Order")
        "purchase_order" -> pick("أمر شراء", "Purchase Order")
        "goods_receipt" -> pick("سند استلام بضاعة", "Goods Receipt")
        else -> type
    }

    fun voucherTypeLabel(type: String): String = when (type) {
        "receipt" -> pick("سند قبض", "Receipt")
        "payment" -> pick("سند صرف", "Payment")
        "transfer" -> pick("تحويل خزينة", "Transfer")
        "expense" -> pick("سند مصروف", "Expense")
        else -> type
    }
}
