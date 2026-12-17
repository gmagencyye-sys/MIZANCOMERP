package com.example.domain.monetization

/**
 * Commercial configuration, local wallet payment points, official support contacts,
 * AdMob test IDs, and ECDSA P-256 Public Key (PUBLIC KEY ONLY — never embed private key).
 */
object MonetizationConfig {

    /**
     * Toggle to show/hide local Yemeni wallet payment points in-app.
     * Can be set to false for strict Google Play Billing-only builds.
     */
    const val ENABLE_LOCAL_WALLET_PAYMENTS: Boolean = true

    /**
     * AdMob is disabled by default until real production AdMob App/Unit IDs are configured
     * for public store distribution. Never ship hardcoded Google test AdMob IDs in release manifests.
     */
    const val ADMOB_ENABLED: Boolean = false
    const val ADMOB_TEST_APP_ID: String = ""
    const val ADMOB_REWARDED_UNIT_ID: String = ""

    /**
     * Embedded ECDSA P-256 (secp256r1) X.509 SPKI Public Key in Base64.
     * SECURITY RULE: NEVER place the ECDSA Private Key in the Android app source code.
     * Replace this placeholder public key with your own offline-generated P-256 public key
     * before issuing production activation codes.
     */
    const val EMBEDDED_ECDSA_PUBLIC_KEY_SPKI_B64: String =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9Q=="

    data class LocalPaymentPoint(
        val id: String,
        val nameAr: String,
        val nameEn: String,
        val pointNumber: String
    )

    val LOCAL_PAYMENT_POINTS: List<LocalPaymentPoint> = listOf(
        LocalPaymentPoint("kuraimi", "الكريمي (خدمة حاسب)", "Al-Kuraimi (Hasib)", "941237"),
        LocalPaymentPoint("onecash", "ون كاش", "ONE Cash", "144186"),
        LocalPaymentPoint("mobilemoney", "موبايل موني", "Mobile Money", "993519"),
        LocalPaymentPoint("cash", "كاش", "Cash Wallet", "052139"),
        LocalPaymentPoint("sabacash", "سبأكاش", "SabaCash", "603834"),
        LocalPaymentPoint("jeeb", "جيب", "Jeeb", "541564"),
        LocalPaymentPoint("jawali", "جوالي", "Jawali", "128056")
    )

    data class SupportPhoneContact(
        val displayNumber: String,
        val e164Number: String,
        val whatsappDigits: String,
        val labelAr: String,
        val labelEn: String
    )

    val SUPPORT_PHONES: List<SupportPhoneContact> = listOf(
        SupportPhoneContact(
            displayNumber = "+967 733 375 502",
            e164Number = "+967733375502",
            whatsappDigits = "967733375502",
            labelAr = "الدعم والتفعيل — واتساب واتصال 1",
            labelEn = "Support & Activation — WhatsApp/Call 1"
        ),
        SupportPhoneContact(
            displayNumber = "+967 779 810 292",
            e164Number = "+967779810292",
            whatsappDigits = "967779810292",
            labelAr = "الدعم والتفعيل — واتساب واتصال 2",
            labelEn = "Support & Activation — WhatsApp/Call 2"
        )
    )

    val SUPPORT_EMAILS: List<String> = listOf(
        "abood77071@gmail.com",
        "yemenectar@gmail.com"
    )

    data class SubscriptionPlanInfo(
        val tierId: String,
        val titleAr: String,
        val titleEn: String,
        val subtitleAr: String,
        val subtitleEn: String,
        val featuresAr: List<String>,
        val featuresEn: List<String>
    )

    val PLANS: List<SubscriptionPlanInfo> = listOf(
        SubscriptionPlanInfo(
            tierId = "free",
            titleAr = "الباقة المجانية (للبدء)",
            titleEn = "Free Starter Plan",
            subtitleAr = "مثالية للتجربة والمتاجر الصغيرة — قراءة بياناتك مفتوحة للأبد",
            subtitleEn = "Great for getting started — reading your data is never locked",
            featuresAr = listOf(
                "30 عملية شهرياً (50 عملية هدية في الشهر الأول)",
                "10 ملفات PDF شهرياً (A4 و 80mm)",
                "حتى 30 صنفاً و25 عميلاً ومورداً",
                "حتى 3 أصول و3 عقود إيجار تشغيلي نشطة",
                "3 محاولات مجانية لمسح الفواتير بالذكاء الاصطناعي"
            ),
            featuresEn = listOf(
                "30 ops/month (50 ops in Month 1)",
                "10 PDF exports/month (A4 & 80mm)",
                "Up to 30 items & 25 customers/suppliers",
                "Up to 3 rental assets & 3 active operating contracts",
                "3 free AI invoice scans"
            )
        ),
        SubscriptionPlanInfo(
            tierId = "pro_monthly",
            titleAr = "ميزان برو — شهري / سنوي",
            titleEn = "Mizan Pro — Monthly / Yearly",
            subtitleAr = "للمتاجر النامية والمحاسبين وشركات الإيجار",
            subtitleEn = "For growing businesses, accountants & rental fleets",
            featuresAr = listOf(
                "عمليات وفواتير وأصناف وعملاء بلا حدود",
                "تصدير PDF احترافي بلا حدود وبدون علامة مائية",
                "تعدد الهواتف والموظفين + المزامنة السحابية + تعدد الفروع",
                "الفواتير الدورية وجدولة الأقساط",
                "منظومة الإيجار المنتهي بالتمليك وتقارير ربحية كل أصل"
            ),
            featuresEn = listOf(
                "Unlimited invoices, operations, items & parties",
                "Unlimited clean PDF exports (no watermark)",
                "Multi-phone team sync & multi-branch analytics",
                "Recurring invoices & installment plans",
                "Full Lease-to-Own & per-asset profitability"
            )
        )
    )
}
