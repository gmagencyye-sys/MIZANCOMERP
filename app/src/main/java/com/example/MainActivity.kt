package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.example.domain.monetization.MonetizationConfig
import com.example.ui.MizanAppRoot
import com.google.android.gms.ads.MobileAds

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureAppCheck(this, intent)
        enableEdgeToEdge()
        if (MonetizationConfig.ADMOB_ENABLED && MonetizationConfig.ADMOB_TEST_APP_ID.isNotBlank()) {
            runCatching { MobileAds.initialize(this) {} }
        }

        val vms = (application as MizanApplication).container.createViewModels(this)

        setContent {
            MizanAppRoot(vms = vms)
        }
    }
}
