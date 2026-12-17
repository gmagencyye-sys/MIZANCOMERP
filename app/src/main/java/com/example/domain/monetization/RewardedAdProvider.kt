package com.example.domain.monetization

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback

sealed class RewardedAdOutcome {
    data object RewardEarned : RewardedAdOutcome()
    data object DismissedWithoutReward : RewardedAdOutcome()
    data class Unavailable(val messageAr: String, val messageEn: String) : RewardedAdOutcome()
}

/**
 * Isolated optional Rewarded Ad provider interface.
 * Strictly ZERO Banner ads and ZERO Interstitial ads anywhere in Mizan ERP.
 * Only shown when the user explicitly clicks "Watch Ad to unlock extra quota".
 */
interface RewardedAdProvider {
    fun showOptionalRewardedAd(
        activity: Activity,
        onOutcome: (RewardedAdOutcome) -> Unit
    )
}

class AdMobRewardedAdProvider(
    private val context: Context,
    private val adUnitId: String = MonetizationConfig.ADMOB_REWARDED_UNIT_ID
) : RewardedAdProvider {

    private fun isNetworkAvailable(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    override fun showOptionalRewardedAd(
        activity: Activity,
        onOutcome: (RewardedAdOutcome) -> Unit
    ) {
        if (!MonetizationConfig.ADMOB_ENABLED || adUnitId.isBlank()) {
            onOutcome(
                RewardedAdOutcome.Unavailable(
                    messageAr = "الإعلانات الاختيارية غير مفعّلة في هذا الإصدار. يمكنك استخدام التطبيق أو الترقية بكود التفعيل.",
                    messageEn = "Optional rewarded ads are disabled in this build. You can continue using the app or activate with a license code."
                )
            )
            return
        }
        if (!isNetworkAvailable()) {
            onOutcome(
                RewardedAdOutcome.Unavailable(
                    messageAr = "لا يوجد اتصال بالإنترنت حالياً لتحميل الإعلان الاختياري. يمكنك الاستمرار في قراءة بياناتك أو تفعيل الاشتراك أوفلاين عبر كود التفعيل.",
                    messageEn = "No internet connection available to load an optional ad. You can keep reading your data or activate offline with a license code."
                )
            )
            return
        }

        val request = AdRequest.Builder().build()
        RewardedAd.load(
            activity,
            adUnitId,
            request,
            object : RewardedAdLoadCallback() {
                override fun onAdFailedToLoad(loadError: LoadAdError) {
                    onOutcome(
                        RewardedAdOutcome.Unavailable(
                            messageAr = "لا يتوفر إعلان متاح في هذه اللحظة، حاول مجدداً بعد قليل أو قم بالترقية.",
                            messageEn = "No rewarded ad is available right now. Please try again shortly or upgrade."
                        )
                    )
                }

                override fun onAdLoaded(rewardedAd: RewardedAd) {
                    var earned = false
                    rewardedAd.fullScreenContentCallback = object : FullScreenContentCallback() {
                        override fun onAdDismissedFullScreenContent() {
                            if (earned) {
                                onOutcome(RewardedAdOutcome.RewardEarned)
                            } else {
                                onOutcome(RewardedAdOutcome.DismissedWithoutReward)
                            }
                        }

                        override fun onAdFailedToShowFullScreenContent(adError: AdError) {
                            onOutcome(
                                RewardedAdOutcome.Unavailable(
                                    messageAr = "تعذّر عرض الإعلان حالياً، حاول لاحقاً.",
                                    messageEn = "Failed to display ad right now. Please try again later."
                                )
                            )
                        }
                    }
                    rewardedAd.show(activity) {
                        earned = true
                    }
                }
            }
        )
    }
}
