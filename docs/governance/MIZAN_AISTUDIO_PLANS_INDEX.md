# MIZAN ERP — فهرس خطط AI Studio التاريخية (`AI Studio Plans Index`)

- **معرّف الوثيقة:** `MIZAN-GOV-AISTUDIO-PLANS-INDEX-v1.0`
- **تاريخ الإنشاء:** `2026-12-13`
- **القاعدة الحاكمة:** جميع خطط `AI Studio` السبع السابقة المحفوظة داخل `.aistudio/artifacts/brain/*/implementation_plan.md` تبقى **محفوظة حرفياً دون حذف أو تعديل** كأرشيف تاريخي لتطوّر التفكير الهندسي. أما **المرجع التنفيذي النشط الوحيد** للمشروع فهو [`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md).

---

## 1. جرد وفهرسة خطط `AI Studio` السبع السابقة (`PROTECTED — UNCHANGED`)

| # | معرّف الجلسة والمسار | الحجم (بايت) | بصمة `SHA-256` | العنوان والنطاق التاريخي | التصنيف الموحد | ما دُمج في المنظومة النشطة | ما نُسخ أو بقي مفتوحاً |
|---:|---|---:|---|---|---|---|---|
| 1 | `d2f1bc1e-7940-46ee-87f5-646a32c4fe8d` (`implementation_plan.md`) | `20,329` | `dbf3f9240cdb5133fe875055bf70a8f8f841ae7326fb697803ad9d214d1477ea` | *Mizan (ميزان) — Native Android ERP & Strict Double-Entry Accounting* (تأسيس تطبيق Android الأصلي والنواة المحاسبية) | `HISTORICAL / ABSORBED` | مبادئ القيد المزدوج، `Long` بالوحدة الصغرى، `Room` المحلي، `RTL` | تطور لاحقاً إلى `Room v8` و`ADR-023` |
| 2 | `554a1367-ae9d-44e6-8d3d-4d2a10adaf90` (`implementation_plan.md`) | `26,317` | `7bad5402cc19e222d7beeeaee6233771fdbf00189b888cdd52179988d715a581` | *خطة تطوير «ميزان ERP» — النسخة الشاملة لمنافسة دفترة ERP* (الإصدار 1) | `HISTORICAL / SUPERSEDED` | الأهداف التجارية ومنافسة وحدات ERP | نُسخ في الخطة `71a9e525` ثم ضُبطت المعمارية لاحقاً بـ `ADR-023` |
| 3 | `3400efe1-1b4d-4842-9299-75eca4c9003c` (`implementation_plan.md`) | `33,298` | `e2fc354f373e69b3be13bd7e3d83f7b597d1688f895390a7bcd3bd0e0bdb8810` | *خطة تطوير «ميزان ERP» — التحوّل إلى منتج تجاري متعدد الأجهزة ومنافس شرس لـ «دفترة ERP»* | `HISTORICAL / SUPERSEDED` | متطلبات تعدد الأجهزة، تجربة التاجر/المحاسب، الحماية | نُسخ مسار المزامنة عبر Firestore بقرار `CON-10` و`ADR-023` |
| 4 | `71a9e525-6d00-4f0b-8e42-fd0a75a8a9d1` (`implementation_plan.md`) | `36,347` | `6c0be75452cfb881cf47bd8eda0832f3e649abbeb0622c3c1d34f4f705446c48` | *خطة تطوير «ميزان ERP» (النسخة المحدّثة v2.0) — منتج تجاري متعدد الأجهزة ومنافس شرس لـ «دفترة ERP»* | `HISTORICAL / PARTIALLY ABSORBED` | تجربة البداية النظيفة، الحساب المحلي، دليل «تعلّم استخدام ميزان»، الميزات التنافسية الخمس، التدرج المرحلي | نُسخت أي افتراضات مزامنة مالية عبر Firestore بقرار `CON-10`؛ أُدمجت المتطلبات التنافسية في [`MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md) |
| 5 | `9474ab71-711e-48f3-bc76-86c63e748135` (`implementation_plan.md`) | `41,092` | `eda29d3cff6d8b19626f471544ae45f4b8084e609823dd926373e4a5e803790c` | *تقرير الفحص الشامل وخطة إثراء MIZAN ERP — النسخة المحدّثة (22 مجالاً — مرجع 2.745)* | `HISTORICAL / PARTIALLY ABSORBED` | مصفوفة الـ `22` مجالاً المستلهمة من التطبيق المرجعي `2.745`، خط الأساس المحمي، عزل الـ ViewModels | نُفذت منها `Phase 1 Batch 1 (Warehouses)`، وبقي الباقي موزعاً كمراحل مقترحة داخل [`MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md) و[`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md) |
| 6 | `412de792-02e7-4524-a131-e5ec34a4d95c` (`implementation_plan.md`) | `27,530` | `f773ae28b3bc0e5fd05dd1694b51b2fca7e421957d49276c77550d7cc40b19d4` | *خطة تجميد Kotlin واعتماد المعمارية العليا وإعداد المواصفة الموحدة وحزمة الترحيل (`ADR-022`)* | `HISTORICAL / SUPERSEDED BY ADR-023` | استيعاب مرجع Codex (`268` ملفاً)، حزمة المتجهات الـ `22`، مخطط Drizzle وOpenAPI | نُسخ قرار تجميد Kotlin النهائي بـ `ADR-023` مع بقاء `Room v8` مجمّداً |
| 7 | `3f6678c9-3e61-4cf2-a302-c7cb142bfe0d` (`implementation_plan.md`) | `44,123` | `f6e28bba6ba59be5cfbe900fa29f8e4a91da738c88ab0e76a631d80294f036bb` | *خطة التنفيذ المرحلي الموحّد (النسخة المطوّرة والمدقّقة بعيون خبير مستقل — الدفعات الأربع تحت `ADR-023`)* | `HISTORICAL / ABSORBED INTO UNIFIED PLAN` | فصل القرارات المعتمدة عن البنود المفتوحة، الدفعات 1..4، بوابات الأدلة ومقياس التصنيف | استُوعبت بالكامل مع إضافة حالة الدفعة 5 والملاحظات الجديدة داخل [`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md) |

---

## 2. المرجع التنفيذي النشط البديل
- **خطة التوحيد الوثائقي لهذه الجلسة (أرشيف جلسة التخطيط فقط):** `.aistudio/artifacts/brain/62b020b2-9b74-4513-80c1-b92dff4b2a35/implementation_plan.md` (`Revised v3` المعتمدة من المالك).
- **خطة التنفيذ الموحدة الدائمة داخل المشروع:** [`docs/governance/MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md).
- **ضابط عدم التشتت:** يُمنع استخدام أي من الخطط السبع أعلاه كخطة تنفيذ نشطة أو مصدر أوامر عمل جديدة؛ ويقتصر الرجوع إليها على التحقق التاريخي فقط.
