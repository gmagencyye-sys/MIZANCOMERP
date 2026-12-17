# MIZAN ERP — Batch 5 Build, Live PostgreSQL, Security & Device Integration Evidence (`OD-2026-12-13-04`)

- **تاريخ التنفيذ:** `2026-12-13`
- **المرجعية الحاكمة:** `ADR-023` + `CON-01..CON-15` + قرارات المالك `OD-2026-12-13-01..04`
- **النطاق المعتمد:** `MIZAN — Device Integration & User Media Services` (الآلة الحاسبة المالية الدقيقة + صورة الملف الشخصي وشعار المنشأة + استيراد جهات الاتصال دون صلاحية عامة + التقاط الصور بالكاميرا عند الطلب) عبر `backend-core/` و`app/` مع بقاء `Room v8` مجمّداً بالكامل (`8.json` دون تغيير).

---

## 1. أوامر البناء والاختبارات الفعلية ونتائجها الحرفية

| الأمر المنفّذ | كود الخروج | النتيجة الفعلية | التصنيف |
|---|---|---|---|
| `npm --prefix backend-core run typecheck` | `0` | فحص TypeScript صارم (`0` أخطاء) | `BUILD VERIFIED` |
| `npm --prefix backend-core run build` | `0` | بناء `backend-core/dist/` بنجاح | `BUILD VERIFIED` |
| `npm --prefix backend-core run openapi:generate` | `0` | توليد `backend-core/openapi/mizan-v2.openapi.json` (`15` مساراً معيارياً) | `BUILD VERIFIED` |
| `npm --prefix backend-core run sql:audit` | `0` | تدقيق `7` ترحيلات أمامية (`0001..0007`) — `0` أعمدة `FLOAT/REAL/DOUBLE`، `24` جدولاً بـ `FORCE RLS` | `SECURITY VERIFIED` |
| `npm --prefix backend-core test` | `0` | **`27/27 PASS`** عبر `7` حزم اختبار (تشمل `media-and-profile-services.test.ts` وحفظ `173` صلاحية `CON-04`) | `TEST VERIFIED` |
| `npm --prefix backend-core run test:pg` | `0` | **`7/7 PASS`** على PostgreSQL حي (`PostgreSQL 19.0 (PGlite 0.6.3)` + `btree_gist`) — إثبات `24` جدول `FORCE RLS` وعزل `media_assets` بين المنشآت ورفض `entity.logo.write` لغير المالك/المدير | `INTEGRATION VERIFIED` / `SECURITY VERIFIED` |
| `npm --prefix backend-core audit` | `0` | `found 0 vulnerabilities` | `SECURITY VERIFIED` |
| `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain` | `0` | **`BUILD SUCCESSFUL`** — **`16`** حزمة JUnit XML، **`106/106 PASS`** (`0` فشل، `0` أخطاء، `0` تخطي) | `BUILD VERIFIED` / `TEST VERIFIED` |

---

## 2. تفصيل حزم اختبارات Android (`16` ملف JUnit XML — `106/106 PASS`)

1. `TEST-com.example.Adr023TechnicalDebtClosureTest.xml`: `6/6 PASS`
2. `TEST-com.example.AiFeaturesTest.xml`: `3/3 PASS`
3. `TEST-com.example.Aud04ExchangeRatesAppendOnlyTest.xml`: `3/3 PASS`
4. `TEST-com.example.Batch2SecurityAndAccountingHardeningTest.xml`: `7/7 PASS`
5. `TEST-com.example.Batch5DeviceIntegrationAndMediaTest.xml`: `3/3 PASS` *(جديد — Batch 5)*
6. `TEST-com.example.MegaSprint1CommercialInventoryTest.xml`: `9/9 PASS`
7. `TEST-com.example.MegaSprint2PrintExportImportAttachmentsTest.xml`: `5/5 PASS`
8. `TEST-com.example.MegaSprint3SyncExchangeReviewTest.xml`: `5/5 PASS`
9. `TEST-com.example.MizanEnterpriseTest.xml`: `8/8 PASS`
10. `TEST-com.example.MizanV3ReleaseTest.xml`: `8/8 PASS`
11. `TEST-com.example.MoneyEngineTest.xml`: `9/9 PASS`
12. `TEST-com.example.Phase1Batch1WarehouseCrudTest.xml`: `13/13 PASS`
13. `TEST-com.example.Phase1Batch1WarehouseRoomIntegrationTest.xml`: `8/8 PASS`
14. `TEST-com.example.Phase1Batch1WarehouseUiRobolectricTest.xml`: `4/4 PASS`
15. `TEST-com.example.Phase1ClosureVerificationTest.xml`: `11/11 PASS`
16. `TEST-com.example.Phase1SecurityHardeningTest.xml`: `4/4 PASS`

---

## 3. بصمات SHA-256 للملفات المحمية (إثبات عدم المساس بـ `Room v8` والقواعد المحظورة)

| الملف المحمي | SHA-256 المعتمد | الحالة |
|---|---|---|
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` (`version=8`, `63` جدولاً، `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`) | **UNCHANGED — MATCH** |
| `firestore.rules` | `6702d3aee7836c08fcdc28b38eb3bc7af029ab2f06d9514369a96781317e02de` | **UNCHANGED — MATCH** |
| `app/build.gradle.kts` | `c948717253fbef3fb0b68583764503adca9749e5704a7e27c9a538f2a76a3987` | **UNCHANGED — MATCH** |
| `settings.gradle.kts` | `0cce2983c7aef9e1dce2db42602a5fa3e492634023d0555b8c87197e1378674f` | **UNCHANGED — MATCH** |

---

## 4. التحقق الأمني والامتثال لسياسات Google Play والدقة المالية

- **فحص الصلاحيات المحظورة في `AndroidManifest.xml`:** `[]` — لا توجد أي صلاحية `READ_CONTACTS` أو `WRITE_CONTACTS` أو `READ_EXTERNAL_STORAGE` أو `READ_MEDIA_IMAGES` أو `READ_MEDIA_VIDEO`.
- **فحص الدقة المالية في `FinancialCalculatorEngine.kt`:** `0` استخدامات لـ `Float` أو `Double` (`BigDecimal` + `RoundingMode.HALF_UP` حصراً).
- **فحص الوسائط الخاصة (`MediaIdentityRepository.kt` و`media-validator.ts`):**
  - فحص البصمة الثنائية (`Magic Bytes`) لقبول `JPEG / PNG / WEBP` فقط ورفض الملفات المنتحلة (مثل `SVG` أو النصوص التنفيذية).
  - فرض حد أقصى صارم `5 MiB` (`5,242,880` بايت) وحصر المسار داخل `filesDir/mizan_media/` و`private/...`.
  - فصل صلاحيات الهوية عن مرفقات المستندات: `profile.avatar.write` / `PROFILE_AVATAR_MANAGE` للمستخدم على ملفه فقط، و`entity.logo.write` / `ENTITY_LOGO_MANAGE` للمالك والمدير فقط، مع عزل تام بين المنشآت عبر `FORCE ROW LEVEL SECURITY` في PostgreSQL.

---

## 5. بصمات SHA-256 لأهم ملفات Batch 5

- `backend-core/src/db/migrations/0007_media_assets_and_profiles.sql`: `4d8710bd6d93dbec79163ea5548955bd71625ef4477aba27fd747f92130db15e`
- `backend-core/src/security/media-validator.ts`: `57eff221b7b1b6a1f439b35920b4dd73638af45137f7c856f93be52b8be61778`
- `backend-core/openapi/mizan-v2.openapi.json`: `63bbad58528a6f607bf91b043546970b09e5fb6c8c0d3aa30fe11eda03a04a9c`
- `app/src/main/java/com/example/domain/money/FinancialCalculatorEngine.kt`: `4ecd1703121af186f81271db539627a68226b25664bfafe5394ff7ca074325f6`
- `app/src/main/java/com/example/ui/components/FinancialCalculatorDialog.kt`: `0035da23959968a6f59673472566a8e56794a9e3e9922796dfcede2c0b`
- `app/src/main/java/com/example/data/repository/MediaIdentityRepository.kt`: `9e045b0ec5a9cbd20596e5c4fdf9fd8b5774e2d0b61573bd6e3a89856b5822b0`
- `app/src/main/java/com/example/ui/components/ProfileAndLogoCard.kt`: `0f31eff8b948b60550e50440ef21171d5d230358601b709f4f573ab073a84f17`
- `app/src/main/java/com/example/domain/device/ContactPickerParser.kt`: `a19bd8761078ca14bb64d3370346ba4dd836aba5fe663dbe7d182b8f03b6596c`
- `app/src/test/java/com/example/Batch5DeviceIntegrationAndMediaTest.kt`: `f28ca0cace3ab06a44a9db3014c0f4964b08744b2c42916bb59683e23256e4d1`

---

## 6. ما لم يتم التحقق منه بصدق (`NOT VERIFIED`)

- **`DEVICE VERIFIED` — `NOT VERIFIED`:** لا يوجد جهاز أندرويد حقيقي أو محاكي تفاعلي متاح للتنفيذ داخل بيئة البناء، لذا لم تُختبر كاميرا العتاد الفيزيائي أو منتقي جهات الاتصال النظامي على جهاز فعلي بعد.
- **التخزين السحابي المدفوع (`GCS / S3 / Firebase Storage`) — `NOT VERIFIED` (`CON-06`):** جرى تنفيذ منفذ تخزين خاص مجرد (`PrivateMediaStoragePort`) دون إنشاء حاويات سحابية مدفوعة أو تفعيل فوترة وفق `CON-06`.
- **تشغيل GitHub Actions CI البعيد — `NOT VERIFIED`:** يظل معتمداً على المزامنة/الدفع الذي يجريه المالك عبر GitHub.
