# MIZAN ERP — جدول قرارات التعارض المحسومة من المالك (`CON-01..CON-15`)

- **تاريخ التحديث والاعتماد:** `2026-12-12`
- **المرجعية المعمارية العليا النشطة:** `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` *(نسخ `ADR-022`)*
- **المصادر المُقارنة والمُدقّقة:**
  - **المصدر (أ):** أرشيف Codex الكامل (`gmagencyye-sys/mizan-accounting-pwa` عند `226c7c1a` — `268` ملفاً تشمل الوثائق الـ `21`، `39` ترحيل SQL خام `0001..0039` بـ `41` جدولاً، `66` مسار API، `15` حزمة اختبار PostgreSQL، و`43` ملف Flutter).
  - **المصدر (ب):** تطبيق Android/Kotlin الأصلي في `gmagencyye-sys/MIZAN-ERP` (`Room v8` — `63` جدولاً، `13` مشغلاً، `128` ملف مصدر، `13` حزمة اختبار، `BUILD VERIFIED` و**`93/93 TEST VERIFIED`** في التحقق المستقل الأحدث).
  - **المصدر (ج):** القرار المعماري الأعلى المعتمد من المالك (`ADR-023`: المعمارية الثنائية الأصلية — `Android Kotlin/Compose + Standalone Web React/TS/Vite/PWA + Unified Node.js/TS Backend + Cloud SQL PostgreSQL + Firebase Auth + Server Gemini`).
- **حالة البنود المعمارية (`CON-01..CON-15`):** **`OWNER DECIDED — RATIFIED (15/15)`** على مستوى القرارات المعمارية؛ مع الإبقاء الصريح على **قرارات تشغيلية/تدقيقية مفتوحة بانتظار المالك** (`TD-06`, `AUD-08 firestore.rules`, `AUD-09 minor_unit_scale / QTY_SCALE`, `AUD-10 libs.firebase.ai / README.md`، وأي تصعيد يمس مخطط `Room v8`) كما هو مفصّل في `ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md §7`.

---

## 1. الملخص التنفيذي الشامل (`CON-01..CON-15`)

| المعرّف | محور التعارض | قرار المالك النهائي المعتمد | الحالة |
|---|---|---|---|
| `CON-01` | جذر الملكية والعزل (`Workspace → AE` مقابل `companyId`) | **الخيار أ:** الهيكل المرن `Principal → Workspace → Accounting Entity → 0..1 Legal Entity + Sites` | `OWNER DECIDED` |
| `CON-02` | نموذج العمل المتصل/المحلي (`Online-Only` مقابل `Offline-First`) | **الويب `Online-Only` صارم** + **أندرويد بوضعين منفصلين** (`Standalone` و`Cloud-Linked`؛ `LOCAL_COMMITTED != CLOUD_POSTED`) | `OWNER DECIDED` |
| `CON-03` | حفظ الوظائف وتوزيع الوحدات (`33` مقابل `60` مقابل `63` كياناً) | **سياسة `ALL` المرحلية** (حفظ كافة ميزات Android والـ 60 وحدة وتوزيعها عبر `V1.0 / V1.1 / V1.2 / V2.0` دون دفن أي ميزة) | `OWNER DECIDED` |
| `CON-04` | مصفوفة الصلاحيات (`173` مفتاحاً مقابل `25` صلاحية) | **الخيار أ:** `173` صلاحية دقيقة (`resource.action`) + التحقق الحي من العضوية داخل قاعدة البيانات | `OWNER DECIDED` |
| `CON-05` | دورة حياة المستودعات وضوابط الدفعة الأولى | **الخيار أ:** حالات المستودع الأربع (`draft/active/suspended/closed`) + كافة ضوابط التحصين السبعة من الدفعة 1 | `OWNER DECIDED` |
| `CON-06` | الخدمات السحابية المدفوعة والفوترة (`Cloud SQL / Run / GCS`) | **الخيار أ:** تأجيل تفعيل الخدمات المدفوعة والفوترة؛ عدم إنشاء أو نشر موارد خارجية دون موافقة صريحة منفصلة | `OWNER DECIDED` |
| `CON-07` | حوكمة الذكاء الاصطناعي (`Server Gemini`) | **الخيار أ:** Gemini محكوم في `V1.0` عبر الخادم حصراً خلف `AiPrivacySanitizer` والصلاحيات، وبحظر مطلق للترحيل المالي التلقائي | `OWNER DECIDED` |
| `CON-08` | توحيد أسماء الجداول والموارد | **الخيار أ:** اعتماد الأسماء المرجعية المستقلة والواضحة (`sales_invoices`, `supplier_invoices`, `cash_receipts`, `goods_receipts`, `audit_logs → /audit-events`) | `OWNER DECIDED` |
| `CON-09` | أدوار PostgreSQL وعزل `NOBYPASSRLS` | **الخيار أ:** ثلاثة أدوار منفصلة (`mizan_owner`, `mizan_internal`, `mizan_app` جميعها `NOBYPASSRLS` + `ENABLE/FORCE RLS`) | `OWNER DECIDED` |
| `CON-10` | استخدام Firestore في البيانات المالية | **منع Firestore مالياً بالكامل:** حظر استخدام Firestore كدفتر أستاذ أو مستودع قيود/فواتير/سندات، وحصر المرجعية السحابية في PostgreSQL | `OWNER DECIDED` |
| `CON-11` | انتقال وربط الدفتر المحلي بالسحابة (`Standalone → Cloud-Linked`) | **فصل الدفتر المحلي عن السحابي:** منع الدمج الصامت والكتابة المزدوجة؛ إلزام بروتوكول ربط صريح وتصحيح `requestHash` الفارغ في `SyncOutbox` | `OWNER DECIDED` |
| `CON-12` | تسييل التطبيق والمحافظ المحلية (`MonetizationConfig`) | **الإبقاء على المحافظ المحلية:** عدم حذف `MonetizationConfig` أو المحافظ اليمنية أو التراخيص الموقعة؛ إدارتها كإعدادات قابلة للتهيئة | `OWNER DECIDED` |
| `CON-13` | الحياد العالمي للقوالب والضرائب وQR | **تهيئة القوالب والضرائب اختيارياً:** تحويل شجرة الحسابات والضرائب (`0%/5%/15%`) و`ZATCA QR` من زرع تلقائي إجباري إلى خيارات تهيئة للمنشأة | `OWNER DECIDED` |
| `CON-14` | تشفير قاعدة Room المحلية أثناء السكون (`SQLCipher`) | **تخطيط `SQLCipher` لاحقاً:** تسجيل غياب التشفير أثناء السكون كمخاطرة مجدولة لمرحلة `V2.0` دون كسر `Room v8` حالياً | `OWNER DECIDED` |
| `CON-15` | طوبولوجيا المستودعات ومسار العمل المشترك | **إبقاء `MIZAN-ERP` مستودعاً مستقلاً:** عدم دمج أو نسخ مستودع `mizan-accounting-pwa` فوق `MIZAN-ERP`؛ الاستفادة المرجعية المنضبطة فقط | `OWNER DECIDED` |

---

## 2. التفاصيل التنفيذية والأثر الهندسي للقرارات (`CON-01..CON-15`)

### `CON-01` — جذر الملكية والعزل متعدد المستأجرين (`OWNER DECIDED: Option A`)
- **القرار:** اعتماد `Principal → Workspace → Accounting Entity → 0..1 Legal Entity + Sites`.
- **الأثر:** يُفصل `accounting_entity_id` عن `company_id` التاريخي، ويُدعم الدفتر الشخصي دون شركة وهمية، وتُعامل الفروع كـ `sites` تشغيلية مع عزل صفوف PostgreSQL عبر مفاتيح مركبة `(accounting_entity_id, id)`.

### `CON-02` — نموذج العمل المتصل/المحلي (`OWNER DECIDED: Dual-Mode Separated`)
- **القرار:** الويب `React PWA` يعمل بنمط **`Online-Only` صارم** للعمليات المالية الجديدة (لا دفتر محلي ولا `IndexedDB` مالي؛ استرداد الغموض عبر `GET /api/v1/entities/{ae_id}/idempotency/{key}` فقط). أما Android الأصلي فيعمل بوضعين منفصلين تماماً: **`Standalone Local Mode`** (`LOCAL_COMMITTED`) و**`Cloud-Linked Mode`** (`CLOUD_POSTED`).
- **الأثر وتحفّظ `TD-06`:** منع أي التباس بصري أو منطقي بين الترحيل المحلي والترحيل السحابي في Android. أما البند **`TD-06`** المتعلق بإزالة أو تعديل ملفّي `src/pwa/offlineDrafts.ts` و`src/pwa/offlineSync.ts` في أرشيف الويب المنفصل فيبقى **`OPEN / UNDECIDED`** ولا يُنفّذ ضمنياً قبل قرار مالك مستقل.

### `CON-03` — سياسة حفظ الميزات والوحدات (`OWNER DECIDED: ALL Phased Policy`)
- **القرار:** سياسة **`ALL`** — حفظ كافة الوظائف الموجودة في Android (`63` جدول Room) وكافة الوحدات الـ `60` في المواصفة دون دفن أي ميزة، مع تنفيذ مرحلي منضبط (`V1.0 → V1.1 → V1.2 → V2.0`) عبر بوابة `READY FOR MODULE IMPLEMENTATION`.
- **الأثر:** لا تُحذف ولا تُهمّش وحدات التأجير/التمليك، نقاط البيع، الرواتب، الفروع، الأقساط، الفواتير الدورية، الصرافة السريعة، معالج الاستيراد، أو الطباعة الحرارية وA4؛ وتوثّق كاملة في `MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`.

### `CON-04` — مصفوفة الصلاحيات (`OWNER DECIDED: Option A — 173 Keys`)
- **القرار:** اعتماد `173` مفتاح صلاحية (`resource.action`) عبر الأدوار الخمسة (`owner/admin/accountant/operator/viewer`) + إسقاط الحقول الحساسة (`Field Projection`) + التحقق الحي من العضوية النشطة في قاعدة البيانات داخل نفس المعاملة.
- **الأثر (المحدّث بعد التدقيق المستقل):** يفرض في الخادم وPostgreSQL RLS، وفي Android كشف المسح الشامل (`15/15` مستودعاً — `AUD-01`, `AUD-02`) أن `11` مستودعاً تفتقر بالكامل إلى RBAC والعضوية الحية (`8` مالية/تجارية + `3` تشغيلية/مساعدة)، و`1` مطبّق جزئياً (`InventoryAndGovernanceRepository`: `6` مغطاة مقابل `7` مكشوفة منها `5` بـ `"owner"`), و`2` يقتصران على PIN/Maker-Checker بلا RBAC صلاحيات (`HrAndGovernanceRepository`, `CompanyProvisioningRepository`)، و`1` فقط مطبّق كاملاً (`DocumentAttachmentRepository`)، مع بقاء `"usr-owner"` في `LedgerRepository` و`CommercialRepository` و`DomainModels` (مجدولة للدفعة 2).

### `CON-05` — دورة حياة المستودعات وحراس التحصين (`OWNER DECIDED: Option A`)
- **القرار:** دمج حالات المستودع الأربع (`draft/active/suspended/closed`) مع كافة حراس التحصين السبعة المثبتة في الدفعة الأولى (`WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN`, `WAREHOUSE_HAS_NEGATIVE_STOCK`, الفحص المرجعي لـ 7 جداول قبل الحذف، `WAREHOUSE_HAS_PENDING_OPERATIONS`, التحقق الحي للعضوية، عزل المنشأة/الفرع، وفحص `isPostable`).

### `CON-06` — الخدمات المدفوعة والفوترة (`OWNER DECIDED: Option A — Deferred`)
- **القرار:** تأجيل تفعيل أي خدمة سحابية مدفوعة أو ربط فوترة (`Cloud SQL`, `Cloud Run`, `GCS`, مفاتيح مدفوعة).
- **الأثر:** أي إنشاء مورد خارجي أو نشر إنتاجي محظور (`PROHIBITED`) حتى قرار مالك مستقل؛ والاعتماد مؤقتاً على `StorageAdapter` مجرد واختبارات معزولة.

### `CON-07` — الذكاء الاصطناعي (`OWNER DECIDED: Option A — Server Gemini in V1.0`)
- **القرار:** تشغيل Gemini من الخادم حصراً في `V1.0` خلف `AiPrivacySanitizer` وصلاحيات صريحة (`ai.advisor.read`, `ai.scanner.extract`) وبحظر مطلق للترحيل المالي التلقائي.
- **الأثر (المحدّث بعد التدقيق المستقل):** أُزيلت استدعاءات `Firebase.ai.generativeModel` من كود Kotlin ووُجّهت عبر `ServerAiGateway` (`UnconfiguredServerAiGateway` Fail-Closed)، بينما تبقى تبعية `libs.firebase.ai` في `app/build.gradle.kts` (`AUD-10` — بانتظار قرار المالك) وتنفيذ بوابة الخادم الفعلية (`NOT VERIFIED`) مجدولين للدفعات القادمة.

### `CON-08` — تسمية الجداول والموارد (`OWNER DECIDED: Option A — Canonical Independent Names`)
- **القرار:** اعتماد التسميات المعيارية المستقلة (`sales_invoices`, `supplier_invoices`, `cash_receipts`, `goods_receipts`, `sales_returns`, `purchase_returns`, `inventory_fifo_layers`, `audit_logs → /audit-events`) في PostgreSQL وDrizzle وOpenAPI، مع جدول مطابقة صريح لأسماء `Room v8` في Android.

### `CON-09` — أدوار PostgreSQL والعزل (`OWNER DECIDED: Option A — 3 Roles`)
- **القرار:** الإبقاء على الأدوار الثلاثة (`mizan_owner`, `mizan_internal`, `mizan_app` جميعها `NOSUPERUSER NOBYPASSRLS` + `ENABLE/FORCE RLS` + `SECURITY DEFINER SET search_path = pg_catalog, pg_temp`) مع استبدال `neondb_owner` بدور ترحيل مخصص لـ Cloud SQL (`mizan_migrator`).

### `CON-10` — إنهاء الدور المالي لـ Firestore (`OWNER DECIDED: Prohibited for Financial Data`)
- **القرار:** منع استخدام Firestore كدفتر مالي أو مخزن فواتير/قيود/سندات/مخزون نهائياً.
- **الأثر:** جدولة تفكيك المسارات المالية في `CloudSyncRepository.kt` (`journalEntries`, `invoices`, `vouchers`, `branches`, `members`, `invites`) واستبدالها بعقد REST الخادمي الموحّد (`PostgreSQL`)، مع الإبقاء فقط على `Firebase Authentication` كهوية موحدة (وتقييم فصل أي بيانات غير مالية مثل `beta_feedback` بوضوح).

### `CON-11` — فصل الدفتر المحلي عن السحابي وبروتوكول الانتقال (`OWNER DECIDED: Strictly Separated`)
- **القرار:** فصل صارم بين `Standalone Local Mode` و`Cloud-Linked Mode` دون دمج صامت أو كتابة متنافسة على دفتر واحد.
- **الأثر:** توثيق بروتوكول الربط/الترحيل الصريح وإلزام تصحيح القيمة الافتراضية `requestHash = ""` في `SyncOutboxRepository.kt` قبل السماح بأي مزامنة سحابية عبر الخادم.

### `CON-12` — تسييل التطبيق والمحافظ المحلية (`OWNER DECIDED: Retain Local Wallets`)
- **القرار:** الإبقاء على المحافظ المحلية والتسييل والتراخيص الموقّعة القائمة (`MonetizationConfig.kt`، المحافظ اليمنية، `ECDSA`، عدادات الحصص).
- **الأثر:** يُمنع حذف `MonetizationConfig.kt` أو جداول `quota_usage_counters` و`local_license_state`؛ وتُنظَّم مستقبلاً عبر إعدادات قابلة للتهيئة بالخادم دون المساس بالعمل المحلي القائم.

### `CON-13` — الحياد العالمي للقوالب والضرائب (`OWNER DECIDED: Optional Configurable Setup`)
- **القرار:** جعل القوالب المحاسبية والضرائب (`EXEMPT-0 / TAX-5 / VAT-15`) وترميز `ZATCA QR` **اختيارية قابلة للتهيئة** يختارها المستخدم أو المنشأة، بدلاً من فرضها تلقائياً عند إنشاء كل منشأة جديدة.
- **الأثر:** تسجيل مهمة تعديل `CompanyProvisioningRepository.kt` لتحويل الزرع التلقائي للضرائب وشجرة الحسابات و`24` خريطة ترحيل إلى معالج تهيئة اختياري متوافق مع `ADR-007`.

### `CON-14` — تشفير قاعدة Room المحلية (`OWNER DECIDED: Plan SQLCipher Later`)
- **القرار:** تخطيط `SQLCipher` (+ `Argon2id/HKDF` لمفتاح الاسترداد) لمرحلة لاحقة (`V2.0`) دون كسر `Room v8` حالياً.
- **الأثر:** تبقى `.mizanbak v3` مشفرة بـ `PBKDF2-SHA256 210k + AES-256-GCM`، وتُوثّق حالة قاعدة Room الحية غير المشفرة أثناء السكون كـ `KNOWN ACCEPTED RISK — SCHEDULED FOR V2.0`.

### `CON-15` — طوبولوجيا المستودعات (`OWNER DECIDED: Keep MIZAN-ERP Independent`)
- **القرار:** إبقاء مستودع `gmagencyye-sys/MIZAN-ERP` مستقلاً عن `gmagencyye-sys/mizan-accounting-pwa`.
- **الأثر:** يُحظر استيراد أو نسخ ملفات `mizan-accounting-pwa` فوق شجرة `MIZAN-ERP`؛ ويُستخدم الأرشيف المرفق كمرجع موثق لاستلهام الترحيلات (`0001..0039`) والعقود فقط ضمن خطة تنفيذ منفصلة يعتمدها المالك.

---

## 3. قرارات المالك الملحقة والمعتمدة مع بوابة الدفعة الثانية (`2026-12-13`)

| المعرّف | النطاق | قرار المالك المُلزِم | الحالة |
|---|---|---|---|
| **`OD-2026-12-13-01` (`AUD-04`)** | أسعار الصرف (`exchange_rates` Append-Only) | يُعتمد مبدأ عدم تعديل أو حذف أسعار الصرف المسجلة سابقاً؛ يكون تصحيح أي سعر خاطئ بإضافة سجل جديد (`revision + 1`, `supersedesId`) مع الاحتفاظ بالسجل القديم لأغراض التدقيق. تُطبق الحماية برمجياً واختبارياً دون تغيير مخطط `Room v8` أو ترحيلاته (وأي حاجة لتغيير المخطط تتطلب موافقة مستقلة). | **`OWNER DECIDED — ENFORCED`** |
| **`OD-2026-12-13-02` (`TD-06`)** | العمل دون اتصال بالإنترنت (`Offline Drafts`) | يُسمح بحفظ العمليات دون اتصال بالإنترنت كمسودات محلية فقط، ولا تُعد قيوداً مالية مرحّلة أو أرصدة معتمدة، ولا تُرحّل تلقائياً قبل اعتماد سياسة المزامنة والتحقق من الصلاحيات ومنع التكرار. يبقى `TD-06` مفتوحاً حتى صدور قرار مستقل بشأن دورة حياة المسودات والمزامنة المالية. | **`OWNER DECIDED (BOUNDARY) — TD-06 REMAINS OPEN`** |
| **`OD-2026-12-13-03` (`DOC-ATTRIBUTION`)** | توثيق الفواتير والعمليات الإلزامي | إلزام أن تتضمن كل فاتورة أو مستند أو سجل عملية يُنشئه أو يعدّله أي مستخدم: بيانات الشركة/المنشأة والكيان القانوني والفرع عند انطباقها، بيانات المستخدم (الاسم، المعرّف الفريد، الصفة/الدور)، تاريخ ووقت الإنشاء وآخر تعديل بتوقيت `UTC` مع العرض حسب المنطقة الزمنية للمستخدم/المنشأة، بيانات المسؤولية (المنشئ وآخر معدّل والمعتمد مع وقت كل إجراء)، ورقم مستند فريد مرتبط بالمنشأة والفرع وفق نظام الترقيم المعتمد. تُستخرج هوية المستخدم ووقت التنفيذ حصراً من مصادر موثوقة في الخادم، ويُحظر على الواجهة اختلاقهما أو انتحالهما. | **`OWNER DECIDED — MANDATORY CONTRACT`** |
| **`OD-2026-12-13-04` (`DEVICE-MEDIA`)** | خدمات تكامل الجهاز والوسائط (`MIZAN — Device Integration & User Media Services`) | اعتماد إضافة: (1) آلة حاسبة مالية دقيقة بـ `BigDecimal` / وحدات صغرى صحيحة دون `Float`/`Double` وبلا ترحيل محاسبي تلقائي؛ (2) صورة الملف الشخصي وشعار الشركة/المنشأة بصلاحيات مخصصة (`profile.avatar.write`، `entity.logo.write`، `media_asset.read`) وفحص `Magic Bytes` وحد `5 MB` وتخزين خاص دون روابط عامة غير محمية؛ (3) استيراد جهة اتصال في نموذج العميل/المورد عبر منتقي النظام دون طلب صلاحية `READ_CONTACTS`؛ (4) التقاط صورة بالكاميرا داخل شاشة المرفقات والوسائط بصلاحية `CAMERA` عند الطلب فقط وبمسار `FileProvider` محصور. كل ذلك مع إبقاء `Room v8` مجمّداً بالكامل (`8.json` دون تغيير) وتأجيل تفعيل التخزين السحابي المدفوع وفق `CON-06`. | **`OWNER DECIDED — RATIFIED (BATCH 5)`** |
| **`OD-2026-12-13-05` (`CONF-06` / تحديث صريح لـ `CON-04`)** | مصفوفة الصلاحيات (`187` صلاحية — تحديث صريح لـ `CON-04` مع حفظ النص التاريخي) | اعتماد إزالة الاقتطاع التعسفي `.slice(0, 173)` واعتماد قائمة معيارية صريحة من **`187` صلاحية** (`184` صلاحية نواة + `3` صلاحيات وسائط وهوية من `OD-2026-12-13-04` هي `profile.avatar.write` و`entity.logo.write` و`media_asset.read`، شاملةً مجموعات `export.backup.*` و`attachment.*` و`ai.*` و`device.*`). يُنفَّذ في المرحلة الثانية (`Phase 2 — B`) فقط بعد اجتياز بوابة Wave 1، وبشرط استخراج وتوثيق مصدر كل مفتاح ومصفوفة الأدوار الخمسة واختبارات `Deny-by-Default` دون اختلاق مفاتيح أو توسيع تلقائي لصلاحيات الأدوار. *(مؤرّخ: `2026-12-13` — النص التاريخي لـ `CON-04` أعلاه محفوظ كما هو).* | **`OWNER DECIDED — RATIFIED (QUEUED FOR PHASE 2-B)`** |
| **`OD-2026-12-13-06` (`CONF-05` — `Hono` على Node.js)** | موجّه HTTP الداخلي لـ `backend-core` (`ADR-023`) | اعتماد **`hono`** رسمياً كموجّه HTTP داخلي فوق `node:http` في بيئة Node.js مع الإبقاء على `app.fetch(Request)` ومحول Node.js، وعدم استبدال `hono`، وحظر نقل Backend إلى Cloudflare Workers أو إضافة أي اعتماديات Cloudflare Runtime. *(مؤرّخ: `2026-12-13` — مع حفظ التاريخ المعماري).* | **`OWNER DECIDED — RATIFIED`** |
