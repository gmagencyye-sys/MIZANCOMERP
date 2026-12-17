package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

enum class GuideCategory(val titleAr: String, val titleEn: String) {
    ALL("الكل", "All"),
    DAILY_WORK("المهام اليومية", "Daily Tasks"),
    ACCOUNTING_SIMPLE("المحاسبة ببساطة", "Simple Accounting"),
    GROWTH_TOOLS("الأدوات المتقدمة", "Pro & Cloud")
}

data class GuideLesson(
    val id: String,
    val category: GuideCategory,
    val titleAr: String,
    val summaryAr: String,
    val stepsAr: List<String>,
    val numericExampleAr: String,
    val accountantDetailsAr: String,
    val targetActionRoute: String,
    val tryNowLabelAr: String
)

data class LearningGuideUiState(
    val searchQuery: String = "",
    val selectedCategory: GuideCategory = GuideCategory.ALL,
    val expandedLessonIds: Set<String> = setOf("lesson-daily-sale"),
    val accountantDetailsExpandedIds: Set<String> = emptySet(),
    val allLessons: List<GuideLesson> = DEFAULT_MIZAN_GUIDE_LESSONS
) {
    val filteredLessons: List<GuideLesson>
        get() {
            val q = searchQuery.trim()
            return allLessons.filter { lesson ->
                val matchesCat = selectedCategory == GuideCategory.ALL || lesson.category == selectedCategory
                val matchesQuery = q.isBlank() ||
                    lesson.titleAr.contains(q, ignoreCase = true) ||
                    lesson.summaryAr.contains(q, ignoreCase = true) ||
                    lesson.numericExampleAr.contains(q, ignoreCase = true)
                matchesCat && matchesQuery
            }
        }
}

class LearningGuideViewModel : ViewModel() {
    private val _state = MutableStateFlow(LearningGuideUiState())
    val state: StateFlow<LearningGuideUiState> = _state.asStateFlow()

    fun updateSearch(query: String) {
        _state.update { it.copy(searchQuery = query) }
    }

    fun selectCategory(category: GuideCategory) {
        _state.update { it.copy(selectedCategory = category) }
    }

    fun toggleLessonExpanded(lessonId: String) {
        _state.update { s ->
            val set = s.expandedLessonIds.toMutableSet()
            if (!set.add(lessonId)) set.remove(lessonId)
            s.copy(expandedLessonIds = set)
        }
    }

    fun toggleAccountantDetails(lessonId: String) {
        _state.update { s ->
            val set = s.accountantDetailsExpandedIds.toMutableSet()
            if (!set.add(lessonId)) set.remove(lessonId)
            s.copy(accountantDetailsExpandedIds = set)
        }
    }
}

val DEFAULT_MIZAN_GUIDE_LESSONS = listOf(
    GuideLesson(
        id = "lesson-daily-sale",
        category = GuideCategory.DAILY_WORK,
        titleAr = "كيف تسجّل بيعة سريعة أو فاتورة في 10 ثوانٍ؟",
        summaryAr = "لا تحتاج لكتابة أي قيد محاسبي؛ اختر الصنف والكمية، وسيقوم ميزان بخصم المخزون وزيادة الصندوق وحساب الضريبة والربح تلقائياً.",
        stepsAr = listOf(
            "اضغط على «بيع سريع» من الشاشة الرئيسية أو افتح تبويب «نقطة البيع».",
            "امسح باركود الصنف بالكاميرا أو اختره من القائمة، ثم حدّد طريقة الدفع (نقدي أو آجل).",
            "اضغط «إتمام البيع» ليصدر إيصال برمز استجابة سريعة جاهز للمشاركة عبر واتساب."
        ),
        numericExampleAr = "بعت جهازاً بسعر 10,000 (تكلفته 7,000): يزيد الصندوق 10,000، ينقص المخزون 7,000، ويظهر ربحك الفوري 3,000 تلقائياً.",
        accountantDetailsAr = "يُرحّل النظام تلقائياً قيداً مزدوجاً متوازناً: مدين الصندوق/العملاء 10,000، دائن إيرادات المبيعات 10,000، بالإضافة لقيد تكلفة المبيعات: مدين تكلفة البضاعة المباعة 7,000، دائن أصل المخزون 7,000.",
        targetActionRoute = "pos",
        tryNowLabelAr = "جرّب البيع السريع الآن"
    ),
    GuideLesson(
        id = "lesson-expense",
        category = GuideCategory.DAILY_WORK,
        titleAr = "تسجيل المصروفات اليومية (إيجار، كهرباء، رواتب)",
        summaryAr = "سجّل أي مصروف تدفعه من الصندوق أو البنك حتى تعرف صافي ربحك الحقيقي بدقة ولا تختلط المبيعات بالمصروفات.",
        stepsAr = listOf(
            "اضغط على «تسجيل مصروف» من الرئيسية أو افتح «الخزينة والأصول» ← «السندات».",
            "اختر نوع السند «سند مصروف»، وحدّد الصندوق الذي دفعت منه وحساب المصروف والمبلغ.",
            "احفظ السند ليُخصم فوراً من رصيد الصندوق ويظهر في تقرير الأرباح والخسائر."
        ),
        numericExampleAr = "دفعت إيجار المحل 50,000 نقداً: ينخفض رصيد الصندوق 50,000 وتزيد مصروفاتك 50,000 ليحسب لك التطبيق صافي الربح الصحيح.",
        accountantDetailsAr = "يُنشئ السند قيداً فورياً: مدين حساب المصروف التشغيلي 50,000، دائن حساب الصندوق 50,000، مرتبطاً بالفترة المالية المفتوحة ومحمياً بمفتاح منع التكرار.",
        targetActionRoute = "treasury",
        tryNowLabelAr = "جرّب تسجيل مصروف"
    ),
    GuideLesson(
        id = "lesson-collect-debt",
        category = GuideCategory.DAILY_WORK,
        titleAr = "تحصيل دفعة من عميل ومتابعة الديون والأقساط",
        summaryAr = "عند البيع بالآجل يحفظ ميزان دين كل عميل، وعند السداد تنشئ سند قبض فينقص دينه ويزيد صندوقك فوراً.",
        stepsAr = listOf(
            "من الشاشة الرئيسية اضغط «قبض من عميل» أو افتح تبويب «الفواتير» ← «الدورية والأقساط».",
            "اختر العميل والمبلغ المستلم والصندوق أو البنك الذي استلمت فيه المبلغ.",
            "للمتابعة الدورية، استخدم «أعمار الديون» وأرسل تذكيراً لطيفاً عبر واتساب بضغطة واحدة."
        ),
        numericExampleAr = "اشترى عميل بالأجل بقيمة 120,000 على 3 أقساط (40,000 شهرياً): عند تحصيل القسط الأول يصبح رصيده المتبقي 80,000 ويزيد الصندوق 40,000.",
        accountantDetailsAr = "يقسّم النظام الأقساط بقسمة أعداد صحيحة دقيقة ويضع أي باقي كسور في القسط الأخير دون فواصل عائمة، ويرحّل عند السداد: مدين الصندوق/البنك، دائن ذمم العملاء.",
        targetActionRoute = "commercial",
        tryNowLabelAr = "افتح الفواتير والأقساط"
    ),
    GuideLesson(
        id = "lesson-debit-credit",
        category = GuideCategory.ACCOUNTING_SIMPLE,
        titleAr = "المحاسبة ببساطة: ما معنى «مدين» و«دائن»؟",
        summaryAr = "انسَ التعقيد! ببساطة: «المدين» هو الجهة التي أخذت المال أو البضاعة، و«الدائن» هو الجهة التي أعطت المال أو البضاعة.",
        stepsAr = listOf(
            "عندما تضع مالاً في الصندوق: الصندوق «أخذ» ← إذن الصندوق مدين (+).",
            "وعندما تدفع من الصندوق: الصندوق «أعطى» ← إذن الصندوق دائن (-).",
            "في وضع التاجر المبسط لن تحتاج لحفظ هذه القاعدة لأن ميزان يطبّقها خلف الكواليس تلقائياً."
        ),
        numericExampleAr = "وضعت 100,000 من جيبك كرأس مال في الصندوق: الصندوق أخذ 100,000 (مدين)، ورأس المال أعطى 100,000 (دائن). المجموع متوازن تماماً!",
        accountantDetailsAr = "الأصول والمصروفات طبيعتها مدينة (تزيد بالمدين الموجب > 0)، والالتزامات وحقوق الملكية والإيرادات طبيعتها دائنة (تزيد بالدائن السالب < 0)، ومجموع كل قيد يساوي صفراً بدقة الوحدة الصغرى.",
        targetActionRoute = "ledger",
        tryNowLabelAr = "تصفّح القيود اليومية"
    ),
    GuideLesson(
        id = "lesson-why-reversal",
        category = GuideCategory.ACCOUNTING_SIMPLE,
        titleAr = "لماذا لا يسمح ميزان بحذف قيد معتمد؟ وما هو «القيد العكسي»؟",
        summaryAr = "في البرامج التجارية الموثوقة لا تُمحى الأرقام أبداً لمنع التلاعب والأخطاء؛ وبدلاً من الحذف نُنشئ «قيداً عكسياً» يلغي أثر الخطأ بضغطة واحدة.",
        stepsAr = listOf(
            "افتح تبويب «المحاسبة» وابحث عن القيد الذي أُدخل بالخطأ.",
            "اضغط على زر «قيد عكسي» بجانب القيد — سيقوم النظام بعكس جميع المبالغ بسعر الصرف التاريخي نفسه.",
            "بعد ذلك أدخل العملية الصحيحة، فيبقى سجل المراجعة شفافاً ونظيفاً 100%."
        ),
        numericExampleAr = "سجّلت مصروفاً بـ 15,000 بدلاً من 5,000: عند عكس القيد يصبح أثره صفراً (15,000 - 15,000 = 0)، ثم تسجّل القيد الصحيح بـ 5,000.",
        accountantDetailsAr = "دفتر الأستاذ محمي بقاعدة الإضافة فقط، ويُربط القيد العكسي بالقيد الأصلي عبر معرّف فريد يمنع عكس القيد نفسه مرتين ويحظر أن يكون تاريخ العكس أقدم من الأصلي.",
        targetActionRoute = "ledger",
        tryNowLabelAr = "استعرض سجل القيود"
    ),
    GuideLesson(
        id = "lesson-profit-vs-cash",
        category = GuideCategory.ACCOUNTING_SIMPLE,
        titleAr = "الفرق بين «الربح» و«السيولة النقدية» وكيف تقرأ ميزان المراجعة",
        summaryAr = "قد تحقق ربحاً عالياً لكن الصندوق فيه مال أقل لأن عملاءك لم يسددوا فواتيرهم الآجلة بعد! لذلك يظهر لك ميزان الرقمين منفصلين بوضوح.",
        stepsAr = listOf(
            "«رصيد الصندوق والبنك» = المال الفعلي الموجود بيدك الآن للصرف.",
            "«صافي الربح» = إجمالي مبيعاتك (النقدية والآجلة) مطروحاً منها تكلفة البضاعة والمصروفات.",
            "«ميزان المراجعة» = شاشة التأكد الذهبية التي تضمن لك أن جميع حساباتك متوازنة بلا أي فرق."
        ),
        numericExampleAr = "بعت بضاعة تكلفتها 60,000 بمبلغ 90,000 بالآجل: ربحك هو 30,000 فوراً، لكن سيولتك النقدية لا تزيد إلا عندما يدفع العميل.",
        accountantDetailsAr = "يُحسب تقرير الأرباح والخسائر والميزانية العمومية وميزان المراجعة مباشرةً من استعلامات قاعدة البيانات على دفتر الأستاذ دون تجميع تقريبي في الذاكرة.",
        targetActionRoute = "reports",
        tryNowLabelAr = "افتح التقارير المالية"
    ),
    GuideLesson(
        id = "lesson-ai-barcode-cloud",
        category = GuideCategory.GROWTH_TOOLS,
        titleAr = "مسح الفواتير بالذكاء الاصطناعي، الباركود، والعمل من عدة هواتف",
        summaryAr = "وفّر ساعات من الإدخال اليدوي! صوّر أي فاتورة مشتريات ليقرأها الذكاء الاصطناعي، وامسح الباركود بالكاميرا، وزامن منشأتك مع موظفيك.",
        stepsAr = listOf(
            "اضغط «مسح فاتورة بالذكاء» واختر صورة فاتورة المورد ليقرأ المورد والأصناف والمبالغ تلقائياً.",
            "في المخزون ونقطة البيع، اضغط أيقونة الباركود لاستخدام كاميرا الهاتف بدون إنترنت.",
            "من «الفريق والأمان» اربط حساب جوجل وأنشئ كود دعوة من 6 أرقام لموظفيك بصلاحيات محددة."
        ),
        numericExampleAr = "صوّرت فاتورة مورد بـ 12 صنفاً: تُملأ المسودة خلال ثوانٍ، وتراجعها وتعتمدها لتدخل المخزون والحسابات بدقة تامة.",
        accountantDetailsAr = "الترقيم الموحّد حسب الفرع والجهاز يمنع تضارب أرقام الفواتير عند العمل دون اتصال، وعند عودة الإنترنت تتم المزامنة السحابية الآمنة لكل منشأة على حدة.",
        targetActionRoute = "security",
        tryNowLabelAr = "إدارة الفريق والمزامنة"
    ),
    GuideLesson(
        id = "lesson-operating-rental",
        category = GuideCategory.GROWTH_TOOLS,
        titleAr = "الإيجار التشغيلي (سيارات، شقق، معدات) وحماية مبلغ التأمين المسترد",
        summaryAr = "أدر أسطولك أو عقاراتك بدقة: يفصل ميزان بين إيراد الإيجار الحقيقي ومبلغ التأمين المسترد الذي يبقى أمانة حتى نهاية العقد.",
        stepsAr = listOf(
            "افتح «الإيجارات والعقود» من قائمة «المزيد» وأضف بطاقة الأصل (سيارة، دراجة، شقة، معدة).",
            "أصدر «عقد إيجار تشغيلي» واختر المستأجر والضامن وقيمة التأمين المسترد وعدد الدفعات.",
            "عند نهاية العقد اختر «إنهاء / تسوية التأمين» لتحديد المبلغ المُعاد للمستأجر وأي مقاصة أضرار."
        ),
        numericExampleAr = "أجّرت سيارة بـ 100,000 شهرياً وتأمين 50,000: يدخل 50,000 في حساب «أمانات التأمين 2150» ولا يضخّم أرباحك خطأً؛ وعند الإرجاع السليم يُعاد للمستأجر بصفر أثر على الربح.",
        accountantDetailsAr = "عند استلام التأمين: مدين الصندوق/البنك، دائن تأمينات مستأجرين مستردة (2150). وعند تسوية الأضرار: مدين (2150)، دائن الصندوق (المسترد) ودائن إيرادات الإيجار التشغيلي (4150) بجزء الأضرار فقط.",
        targetActionRoute = "rentals",
        tryNowLabelAr = "افتح وحدة الإيجارات"
    ),
    GuideLesson(
        id = "lesson-lease-to-own",
        category = GuideCategory.GROWTH_TOOLS,
        titleAr = "الإيجار المنتهي بالتمليك ونقل ملكية الأصل تلقائياً عند آخر قسط",
        summaryAr = "بِع سياراتك أو دراجاتك أو معداتك بالتقسيط التمليكي مع جدول أقساط دقيق، ومتابعة نسبة التمليك، ونقل الملكية تلقائياً عند السداد الكامل.",
        stepsAr = listOf(
            "عند إضافة الأصل، فعّل «إثبات قيد شراء/افتتاحي في حساب 1250» لتسجيل القيمة الدفترية للأصل.",
            "أنشئ «عقد إيجار منتهي بالتمليك» وحدد إجمالي العقد والدفعة المقدمة ودفعة التمليك الأخيرة وبيانات الضامن.",
            "حصّل الأقساط بضغطة زر؛ وفور سداد القسط الأخير تتحول حالة الأصل والعقد تلقائياً إلى «تم نقل الملكية»."
        ),
        numericExampleAr = "عقد تمليك دراجة بإجمالي 600,000 (مقدم 100,000 + 10 أقساط × 50,000): مع كل قسط يتحقق إيراد 50,000 تلقائياً، وعند القسط العاشر يُقفل الأصل من حساب 1250 إلى تكلفة التمليك 5260.",
        accountantDetailsAr = "تُثبت الذمة في (1128) والإيراد المؤجل في (2165) ويُعترف بالإيراد تدريجياً في (4155) عند كل تحصيل، وعند إتمام التمليك يُقفل الرصيد الدفتري الفعلي في (1250) إلى (5260) مع حارس يمنع الرصيد السالب.",
        targetActionRoute = "rentals",
        tryNowLabelAr = "جرّب الإيجار التمليكي"
    ),
    GuideLesson(
        id = "lesson-backup-restore-reinstall",
        category = GuideCategory.DAILY_WORK,
        titleAr = "كيف تحفظ نسختك الاحتياطية وتستعيد حسابك واشتراكك بعد حذف التطبيق؟",
        summaryAr = "بياناتك واشتراكك في أمان تام: إذا كنت تعمل أوفلاين، احفظ ملف (.mizanbak) المشفّر في ذاكرة هاتفك أو Google Drive لتستعيد كل شيء بنقرة واحدة.",
        stepsAr = listOf(
            "افتح «الأمان والنسخ الاحتياطي» واضغط «حفظ نسخة احتياطية في ذاكرة الهاتف / Drive (SAF)».",
            "اختر عبارة مرور قوية لحماية الملف المشفّر بـ AES-256-GCM (يحفظ بياناتك + بطاقة حسابك + كود اشتراكك).",
            "إذا حذفت التطبيق أو بدّلت هاتفك، اضغط في شاشة الترحيب «تسجيل الدخول واستعادة حسابي من نسخة احتياطية» واختر الملف."
        ),
        numericExampleAr = "استعادة نسخة بحجم 2 ميجابايت تستغرق ثانيتين فقط وتعيد كل الفواتير والقيود المتوازنة واشتراكك المدفوع دون طلب كود تفعيل جديد.",
        accountantDetailsAr = "تتحقق الاستعادة الذرية من بصمة SHA-256 وفك تشفير AES-256-GCM في ملف مؤقت أولاً قبل استبدال قاعدة SQLite، وتحافظ على deviceAccountId و local_license_state تلقائياً.",
        targetActionRoute = "security",
        tryNowLabelAr = "احفظ نسخة احتياطية الآن"
    )
)
