# MIZAN ERP — حزمة أدلة البناء والاختبارات الموثّقة آلياً (`Batch 1 Build & JUnit XML Evidence`)

- **تاريخ التوليد والتحقق:** `2026-12-12T22:58:28Z`
- **المستودع:** `gmagencyye-sys/MIZAN-ERP`
- **توفر `.git` داخل الحاوية:** `False` (تُثبَّت الحالة المختبَرة ببصمة شجرة الكود `codebaseTreeSha256` المحسوبة آلياً على `147` ملف مصدر/اختبار/مخطط/بناء).
- **التصنيف:** `BUILD VERIFIED` + `TEST VERIFIED` (للاختبارات المحلية/Robolectric فقط؛ التكامل السحابي والأجهزة الحقيقية تبقى `NOT VERIFIED`).

---

## 1. بصمة الحالة المختبَرة (`Tested Codebase State SHA-256`)

| البند | القيمة المحسوبة آلياً |
|---|---|
| عدد الملفات المشمولة في بصمة الحالة (`app/src/main/**/*.kt` + `app/src/test/**/*.kt` + `8.json` + ملفات Gradle وManifest) | `147` ملفاً (`128` Kotlin إنتاجي + `13` Kotlin اختباري + `6` ملفات بناء ومخطط) |
| **`codebaseTreeSha256`** *(SHA-256 فوق قائمة مرتبة `sha256  path` للـ 147 ملفاً)* | `e56c99b4cb36685b355a5345b728f3ef39d256bb0a083c79604f79cfe5026340` |
| **`Room v8 8.json SHA-256`** | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` (`MATCHES_ANCHOR: True`) |
| **`GOLDEN_ACCOUNTING_VECTORS_22.json` — `rules` Canonical SHA-256** | `6c72f3690fe5dc7701d2cd7d6291342ea45f25dc6703ddf82fdfec6951c8ead4` |
| **`GOLDEN_ACCOUNTING_VECTORS_22.json` — `vectors` Canonical SHA-256 (`22/22` متوازنة بـ `BigInt`)** | `edb788f7de4a10dd54ada3689220ba1974bc770b16e01386e078c580faf32414` |
| **`GOLDEN_ACCOUNTING_VECTORS_22.json` — File SHA-256 (بعد تحديث `ADR-022 -> ADR-023` فقط)** | `a974e51193ad1c2694933458b189cf594a084751e01bc871d7b9839a18cc22a4` |

---

## 2. سجلات Gradle الفعلية المنفَّذة على نفس `codebaseTreeSha256`

### أ. التشغيل الكامل من الصفر (`Full Rebuild + Full Test Rerun`)
- **الأمر:** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain`
- **رمز الخروج (`Exit Code`):** `0`
- **النتيجة:** `BUILD SUCCESSFUL in 2m 16s` — `52 actionable tasks: 52 executed`

### ب. إعادة تشغيل الاختبارات وتوليد تقارير JUnit XML الموثّقة أدناه (`Fresh Test Execution`)
- **الأمر:** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun --console=plain`
- **رمز الخروج (`Exit Code`):** `0`
- **السجل الحرفي (`Verbatim Gradle Output`):**

```text
> Task :app:preBuild UP-TO-DATE
> Task :app:preDebugBuild UP-TO-DATE
> Task :app:mergeDebugNativeDebugMetadata NO-SOURCE
> Task :app:generateDebugBuildConfig UP-TO-DATE
> Task :app:generateDebugResources UP-TO-DATE
> Task :app:injectCrashlyticsMappingFileIdDebug UP-TO-DATE
> Task :app:injectCrashlyticsVersionControlInfoDebug UP-TO-DATE
> Task :app:processDebugGoogleServices UP-TO-DATE
> Task :app:packageDebugResources UP-TO-DATE
> Task :app:processDebugNavigationResources UP-TO-DATE
> Task :app:parseDebugLocalResources UP-TO-DATE
> Task :app:generateDebugRFile UP-TO-DATE
> Task :app:kspDebugKotlin UP-TO-DATE
> Task :app:compileDebugKotlin UP-TO-DATE
> Task :app:javaPreCompileDebug UP-TO-DATE
> Task :app:compileDebugJavaWithJavac UP-TO-DATE
> Task :app:generateDebugAssets UP-TO-DATE
> Task :app:mergeDebugAssets UP-TO-DATE
> Task :app:compressDebugAssets UP-TO-DATE
> Task :app:desugarDebugFileDependencies UP-TO-DATE
> Task :app:checkDebugAarMetadata UP-TO-DATE
> Task :app:mapDebugSourceSetPaths UP-TO-DATE
> Task :app:compileDebugNavigationResources UP-TO-DATE
> Task :app:mergeDebugResources UP-TO-DATE
> Task :app:createDebugCompatibleScreenManifests UP-TO-DATE
> Task :app:extractDeepLinksDebug UP-TO-DATE
> Task :app:processDebugMainManifest UP-TO-DATE
> Task :app:processDebugManifest UP-TO-DATE
> Task :app:processDebugManifestForPackage UP-TO-DATE
> Task :app:processDebugResources UP-TO-DATE
> Task :app:dexBuilderDebug UP-TO-DATE
> Task :app:mergeDebugGlobalSynthetics UP-TO-DATE
> Task :app:processDebugJavaRes UP-TO-DATE
> Task :app:mergeDebugJavaResource UP-TO-DATE
> Task :app:checkDebugDuplicateClasses UP-TO-DATE
> Task :app:mergeExtDexDebug UP-TO-DATE
> Task :app:mergeLibDexDebug UP-TO-DATE
> Task :app:mergeProjectDexDebug UP-TO-DATE
> Task :app:mergeDebugJniLibFolders UP-TO-DATE
> Task :app:mergeDebugNativeLibs UP-TO-DATE
> Task :app:stripDebugDebugSymbols UP-TO-DATE
> Task :app:validateSigningDebug UP-TO-DATE
> Task :app:writeDebugAppMetadata UP-TO-DATE
> Task :app:writeDebugSigningConfigVersions UP-TO-DATE
> Task :app:packageDebug UP-TO-DATE
> Task :app:createDebugApkListingFileRedirect UP-TO-DATE
> Task :app:assembleDebug UP-TO-DATE
> Task :app:bundleDebugClassesToRuntimeJar UP-TO-DATE
> Task :app:bundleDebugClassesToCompileJar UP-TO-DATE
> Task :app:kspDebugUnitTestKotlin UP-TO-DATE
> Task :app:preDebugUnitTestBuild UP-TO-DATE
> Task :app:compileDebugUnitTestKotlin UP-TO-DATE
> Task :app:javaPreCompileDebugUnitTest UP-TO-DATE
> Task :app:compileDebugUnitTestJavaWithJavac NO-SOURCE
> Task :app:packageDebugUnitTestForUnitTest UP-TO-DATE
> Task :app:processDebugUnitTestManifest UP-TO-DATE
> Task :app:generateDebugUnitTestConfig UP-TO-DATE
> Task :app:processDebugUnitTestJavaRes UP-TO-DATE
> Task :app:testDebugUnitTest

BUILD SUCCESSFUL in 32s
52 actionable tasks: 1 executed, 51 up-to-date
```

---

## 3. ملخص آلي موثّق لملفات JUnit XML الـ 13 (`app/build/test-results/testDebugUnitTest/`)

تم تحليل ملفات XML الفعلية الـ `13` آلياً عبر `xml.etree.ElementTree` وإثبات المجموع **`93/93 PASS`** (`0` failures, `0` errors, `0` skipped):

| # | ملف XML | الطابع الزمني (`UTC`) | المدة (ث) | اختبارات | فشل | أخطاء | متجاوز | بصمة `SHA-256` لملف XML |
|---:|---|---|---:|---:|---:|---:|---:|---|
| 1 | `TEST-com.example.Adr023TechnicalDebtClosureTest.xml` | `2026-12-12T22:58:00.933Z` | `11.195` | 6 | 0 | 0 | 0 | `bf4c56869208597f98f8afa934b035b097e8dce78d1c817d9cb9a4d8fe7ff091` |
| 2 | `TEST-com.example.AiFeaturesTest.xml` | `2026-12-12T22:58:12.135Z` | `0.039` | 3 | 0 | 0 | 0 | `f86495b1958e1b4ce2240becfb8ae922bfe5379ec46cd8d0ea452187a6f22757` |
| 3 | `TEST-com.example.MegaSprint1CommercialInventoryTest.xml` | `2026-12-12T22:58:12.179Z` | `0.172` | 9 | 0 | 0 | 0 | `aff4a359c435b9e93de203ceff30c2ce7eed597f2c38fcf9055e018553fa24d7` |
| 4 | `TEST-com.example.MegaSprint2PrintExportImportAttachmentsTest.xml` | `2026-12-12T22:58:12.354Z` | `1.784` | 5 | 0 | 0 | 0 | `3b9313ec4594ffd80e0bcb3bada93ec866b7af0b2c5434efcfc5dbd4cdc31232` |
| 5 | `TEST-com.example.MegaSprint3SyncExchangeReviewTest.xml` | `2026-12-12T22:58:14.141Z` | `0.025` | 5 | 0 | 0 | 0 | `e33ac6c59e5b6f808a9e8307530a33b3323c4208181bd1e807e561cb10431b1f` |
| 6 | `TEST-com.example.MizanEnterpriseTest.xml` | `2026-12-12T22:58:14.168Z` | `1.282` | 8 | 0 | 0 | 0 | `a8338cdf92cf31af945bb480d142d86fa34b0c231e0999b6bf1423de3649bcb7` |
| 7 | `TEST-com.example.MizanV3ReleaseTest.xml` | `2026-12-12T22:58:15.454Z` | `1.851` | 8 | 0 | 0 | 0 | `02d4be3edeca0a4a5c1ed0f75af6437faf2c3c7ab21bb7dabe2cb26818b4eb7a` |
| 8 | `TEST-com.example.MoneyEngineTest.xml` | `2026-12-12T22:58:17.309Z` | `0.016` | 9 | 0 | 0 | 0 | `5449d60ca95050e32734927ff707a75d0cb1110fe25e51881aa619eccf209872` |
| 9 | `TEST-com.example.Phase1Batch1WarehouseCrudTest.xml` | `2026-12-12T22:58:17.330Z` | `0.016` | 13 | 0 | 0 | 0 | `17a6655a678ce944b93bbfac6c0e595a0306bd08ab7cb0d17ff1e5c357a818d7` |
| 10 | `TEST-com.example.Phase1Batch1WarehouseRoomIntegrationTest.xml` | `2026-12-12T22:58:17.364Z` | `2.016` | 8 | 0 | 0 | 0 | `f555815c98bd2aec2155f7145b1cc74a8e9cc7864dd3ec6b7d297003cc2d0ebc` |
| 11 | `TEST-com.example.Phase1Batch1WarehouseUiRobolectricTest.xml` | `2026-12-12T22:58:19.395Z` | `8.083` | 4 | 0 | 0 | 0 | `8c1facf8772a84bf643590374c4e3b862a80dcd06e8d5a985c585bed90d460b7` |
| 12 | `TEST-com.example.Phase1ClosureVerificationTest.xml` | `2026-12-12T22:58:27.481Z` | `0.982` | 11 | 0 | 0 | 0 | `016601b6180874746b60083d2dbb0c163c167d7551c57fbde0877297e61fe26f` |
| 13 | `TEST-com.example.Phase1SecurityHardeningTest.xml` | `2026-12-12T22:58:28.466Z` | `0.247` | 4 | 0 | 0 | 0 | `22429e70ccf01941287791e274ade32b584e1d1460e1eace5dea5636695de832` |
| — | **الإجمالي المستخرج آلياً** | — | **`27.708`** | **`93`** | **`0`** | **`0`** | **`0`** | **`13/13` ملفات XML — `93/93 PASS`** |

---

## 4. فهرس حالات الاختبار الفردية الـ 93 المستخرجة مباشرةً من ملفات XML (`<testcase>`)

1. **`Adr023TechnicalDebtClosureTest` (`6/6 PASS`):**
   - `td05_companyProvisioning_enforcesGlobalNeutralityAndConfigurableTemplates` (`9.113s`)
   - `td03_serverOnlyAiGateway_unconfiguredFailsClosedAndPrivacySanitizerRedactsPiiAndMargins` (`0.471s`)
   - `td01_firestoreFinancialDecommission_failsClosedAndRetainsOutboxWithoutDataLoss` (`0.306s`)
   - `td04_coaGovernance_enforcesLiveDbMembershipRbacAndTenantIsolation` (`0.281s`)
   - `td04_inventoryVariance_failsClosedWithoutExplicitActivePostablePostingMap` (`0.372s`)
   - `td02_outbox_rejectsBlankHashAndIsolatesStandaloneLocalLedgerFromCloud` (`0.220s`)
2. **`AiFeaturesTest` (`3/3 PASS`):**
   - `formatsFinancialAdvisorSnapshotWithoutFloatingPoint` (`0.006s`)
   - `handlesArabicIndicNumeralsInvalidDateAndEmptyItemsGracefully` (`0.030s`)
   - `parsesStructuredInvoiceJsonToExactLongMinorUnits` (`0.002s`)
3. **`MegaSprint1CommercialInventoryTest` (`9/9 PASS`):**
   - `creditDebitNote_canonicalRequestHashDetectsPayloadConflict` (`0.002s`)
   - `multiScaleCurrencies_zeroTwoAndThreeDecimalsParseFormatAndConvertExactly` (`0.001s`)
   - `crossCurrencyTreasuryTransfer_balancesPerCurrencyAndInBaseCurrencyWithFee` (`0.001s`)
   - `roomSchemaV6_preservesAll53V5TablesAndAdds7NewTablesAndAdditiveColumns` (`0.058s`)
   - `multiBarcodePackFactorAndPriceTierResolution_useExactScaledIntegers` (`0.002s`)
   - `overpaymentPolicyEnumAndAdvanceCreditBalance` (`0.003s`)
   - `mixedPosPayment_computesExactChangeWithoutPostingExcessToCashbox` (`0.000s`)
   - `invoiceFreeQtyAndLineCharges_dilutePurchaseWeightedAvgAndKeepLedgerBalanced` (`0.000s`)
   - `stockCountVarianceMathAndMakerCheckerGovernance` (`0.104s`)
4. **`MegaSprint2PrintExportImportAttachmentsTest` (`5/5 PASS`):**
   - `roomSchemaV7_preservesAll60V6TablesAndAddsPrinterProfilesAndDocumentAttachments` (`0.015s`)
   - `portableBackupVault_preservesEmbeddedAttachmentsAndRejectsTamperingOrTraversal` (`1.733s`)
   - `csvAndImportStaging_classifiesValidDuplicateAndInvalidRowsWithExactIntegerMoney` (`0.010s`)
   - `escPosRasterEncoder_supports50mm58mm80mmAndMultiBandChunking` (`0.007s`)
   - `lightweightXlsxWriter_writesValidRtlOpenXmlAndRoundTripsThroughSpreadsheetParser` (`0.019s`)
5. **`MegaSprint3SyncExchangeReviewTest` (`5/5 PASS`):**
   - `quickCurrencyExchangeRejectsNegativeFee` (`0.003s`)
   - `quickCurrencyExchangeEngineComputesExactIntegerQuotesAcross0_2_3DecimalCurrencies` (`0.002s`)
   - `dailyMovementsAggregatorFiltersByDateCategorySearchAndComputesExactIntegerKpis` (`0.013s`)
   - `roomV8SchemaHas63TablesIncludingSyncOutboxAndPreservesAllV7Tables` (`0.005s`)
   - `syncBadgeStateMachineResolvesAllSixStatesDeterministically` (`0.002s`)
6. **`MizanEnterpriseTest` (`8/8 PASS`):**
   - `rbacDenyByDefaultAndCostMasking` (`0.203s`)
   - `exactLongInstallmentSplittingNeverLosesMinorUnits` (`0.001s`)
   - `businessSizeProfilesAdaptDefaultModeAndModules` (`0.001s`)
   - `uomRationalBigIntegerConversionsAreExact` (`0.002s`)
   - `aes256GcmBackupVaultRoundTripAndWrongPassphraseRejection` (`0.817s`)
   - `zatcaPhase1TlvBase64EncodesAllFiveTagsWithExactMinorUnits` (`0.002s`)
   - `makerCheckerBlocksSelfApprovalAndAllowsIndependentChecker` (`0.134s`)
   - `pbkdf2PinHashVerification` (`0.122s`)
7. **`MizanV3ReleaseTest` (`8/8 PASS`):**
   - `portableBackupV3_preservesIdentityDeviceAccountIdAndPaidLicenseAcrossReinstall` (`0.633s`)
   - `rentalMath_safeDerecognitionCapsCredit1250ToPreventNegativeAssetBalance` (`0.001s`)
   - `portableBackupV3_rejectsWrongPassphraseOrTamperedCiphertext` (`0.583s`)
   - `portableBackupV3_rejectsWrongUsernameOnLoginRestore` (`0.610s`)
   - `rentalMath_leaseToOwnScheduleHasZeroMinorUnitLoss` (`0.000s`)
   - `rentalMath_depositSettlementAndProfitRecoveryBps` (`0.000s`)
   - `ecdsaLicenseVerifier_validatesSignedTokenAndRejectsTamperingMismatchAndExpiry` (`0.020s`)
   - `quotaPolicy_enforcesFirstMonth50RegularMonth30AiTrial3AndPaidExclusives` (`0.003s`)
8. **`MoneyEngineTest` (`9/9 PASS`):**
   - `convertsDirectQuoteFxAcrossDifferentMinorUnitScales` (`0.001s`)
   - `acceptsValidThreeCurrencyFxSwapAndRejectsAllInvalidFxPositionCases` (`0.003s`)
   - `canonicalRequestHashIsOrderIndependentForIdempotentReplays` (`0.001s`)
   - `formatsNegativeNumbersWithSymmetricHalfAwayFromZeroDisplayRounding` (`0.000s`)
   - `parsesAndFormatsMinorUnitsWithoutFloatingPoint` (`0.000s`)
   - `rejectsExcessPrecisionNegativeAndOverScaledExchangeRates` (`0.002s`)
   - `computesIntegerBasisPointTaxesAccurately` (`0.000s`)
   - `computesOpeningBalancePriorToFromDateInTrialBalanceAndAccountStatement` (`0.006s`)
   - `rejectsOverflowInBigIntRangeAndFxConversion` (`0.001s`)
9. **`Phase1Batch1WarehouseCrudTest` (`13/13 PASS`):**
   - `branchValidation_enforcesSameCompanyTenantAndActiveBranch` (`0.002s`)
   - `deleteAndArchiveInvariants_coverAllSevenTablesAndPendingOperations` (`0.005s`)
   - `roomSchemaV8_remainsUnchangedForBatch1` (`0.002s`)
   - `normalizeAndValidate_trimsUppercasesCodeAndAppliesNameFallbacks` (`0.001s`)
   - `updatePolicy_blocksEditingArchivedWarehouseAndDisablingNegativeStockWhenNegativeExists` (`0.001s`)
   - `requireAuthorizedMember_enforcesTenantLiveMembershipAndRole` (`0.001s`)
   - `suggestNextCode_findsLowestUnusedSequenceWithoutCollisions` (`0.001s`)
   - `rbac_allowsOwnerAdminAccountantAndDeniesOperatorViewerInactiveAndNull` (`0.000s`)
   - `normalizeAndValidate_rejectsInvalidCodesNamesAndLengths` (`0.001s`)
   - `codeUniqueness_blocksDuplicatesOnCreateAndRenameButAllowsSelfEdit` (`0.000s`)
   - `activeWarehousePostingGuard_blocksArchivedWarehouses` (`0.001s`)
   - `archiveInvariants_blockNonZeroStockAndLastActiveWarehouse` (`0.000s`)
   - `deleteInvariants_allowOnlyStrictlyUnusedNonLastWarehouses` (`0.001s`)
10. **`Phase1Batch1WarehouseRoomIntegrationTest` (`8/8 PASS`):**
    - `concurrentDuplicateWarehouseCreation_exactlyOneSucceedsAndOtherMapsTo409` (`0.213s`)
    - `updatePolicy_enforcesArchivedReadOnlyAndNegativeStockGuard` (`0.242s`)
    - `archivedWarehouse_blockedAcrossAllPostingModulesAndStockCountPostingIsAtomic` (`0.331s`)
    - `concurrentDeleteVsStockAdjustment_neverLeavesOrphanedStockOrMovements` (`0.218s`)
    - `liveDbMembership_rejectsForgedRoleDemotedOrDeactivatedActor` (`0.180s`)
    - `multiTenantIsolation_blocksCrossCompanyActorBranchAndWarehouseTampering` (`0.207s`)
    - `endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers` (`0.268s`)
    - `deleteUnusedWarehouse_succeedsWhenEmptyAndBlockedAcrossAllSevenReferencingTables` (`0.348s`)
11. **`Phase1Batch1WarehouseUiRobolectricTest` (`4/4 PASS`):**
    - `createWarehouse_persistsInRoomAndDuplicateCodeShowsErrorInsideOpenDialog` (`6.067s`)
    - `viewerRole_hidesAllWarehouseMutationControls` (`0.388s`)
    - `activityRecreation_preservesSelectedTabOpenDialogAndTypedWarehouseDraft` (`1.188s`)
    - `archiveLastActiveWarehouse_showsErrorInsideConfirmationDialog` (`0.427s`)
12. **`Phase1ClosureVerificationTest` (`11/11 PASS`):**
    - `documentCountersExtractMaxSequenceWithGapsAndIsolateOfflineDevices` (`0.005s`)
    - `operationRequestHashGuardIsDeterministicAndDetectsTamperingAcrossAllModules` (`0.002s`)
    - `zatcaPhase1RestrictedStrictlyToSaudiArabiaWithRealUtcTimestamp` (`0.002s`)
    - `thermalTicketStampsReprintCopyOnlyWhenReprintIsTrueAndGatesZatcaByCountry` (`0.006s`)
    - `spreadsheetSanitizerNeutralizesFormulaPayloadsAcrossCsvXlsxAndImport` (`0.006s`)
    - `attachmentAccessEnforcesDenyByDefaultRbacAndCompanyIsolation` (`0.011s`)
    - `backupDecryptorEnforcesFormatVersionAndSchemaVersionSeparately` (`0.166s`)
    - `pbkdf2Uses210kForNewBackupsAndSupportsLegacy100kDecryption` (`0.768s`)
    - `atomicRestoreRollbackPreservesOriginalDatabaseAndSidecarsOnVerificationFailure` (`0.007s`)
    - `atomicRestoreCommitReplacesDatabaseAndCleansRollbackAndStaleWal` (`0.001s`)
    - `coreModelsAndOnboardingAreGloballyNeutralWithoutHardcodedYeYerOrTestAds` (`0.006s`)
13. **`Phase1SecurityHardeningTest` (`4/4 PASS`):**
    - `commercialRequestHash_isOrderIndependentForLinesAndDetectsPayloadTampering` (`0.000s`)
    - `quotaPolicy_aiFinancialAdvisorEnforcesMonthlyLimit5AndUnlimitedOnPaid` (`0.000s`)
    - `rbac_aiFinancialAdvisorAllowedOnlyForOwnerAdminAccountant` (`0.244s`)
    - `reportDateRangeValidator_acceptsValidRangesAndRejectsReversedOrMalformedDates` (`0.002s`)
