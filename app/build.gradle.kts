plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.google.services)
    alias(libs.plugins.firebase.crashlytics)
}

android {
    namespace = "com.example"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.mizancom.erp"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "3.3.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("MIZAN_RELEASE_KEYSTORE_PATH")?.trim().orEmpty()
            val keystorePassword = System.getenv("MIZAN_RELEASE_KEYSTORE_PASSWORD")?.trim().orEmpty()
            val releaseKeyAlias = System.getenv("MIZAN_RELEASE_KEY_ALIAS")?.trim().orEmpty()
            val releaseKeyPassword = System.getenv("MIZAN_RELEASE_KEY_PASSWORD")?.trim().orEmpty()

            if (keystorePath.isNotEmpty()) {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            // Uses Android Gradle's standard auto-managed debug keystore (never requires a committed keystore in Git).
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.systemProperty(
                    "robolectric.dependency.repo.url",
                    "https://maven-central.storage-download.googleapis.com/maven2"
                )
            }
        }
    }
}

// Debug/CI-only Firebase config generator (Wave 1 Post-Sync Correction):
// AI Studio GitHub sync excludes literal `google-services.json` filenames across the tree.
// Materializes an ephemeral synthetic debug config from `mizan-ci-firebase-debug.template.json`
// ONLY for `processDebugGoogleServices` when no local debug/root google-services.json exists.
// NEVER runs for Release builds (protected separately by the fail-closed Release Guard below).
val ensureDebugCiGoogleServices = tasks.register("ensureDebugCiGoogleServices") {
    val debugConfig = file("src/debug/google-services.json")
    val rootConfig = file("google-services.json")
    val templateFile = file("src/debug/mizan-ci-firebase-debug.template.json")
    doLast {
        if (!debugConfig.isFile && !rootConfig.isFile) {
            if (!templateFile.isFile) {
                throw org.gradle.api.GradleException(
                    "MIZAN_DEBUG_FIREBASE_TEMPLATE_MISSING: Missing app/src/debug/mizan-ci-firebase-debug.template.json"
                )
            }
            debugConfig.parentFile.mkdirs()
            templateFile.copyTo(debugConfig, overwrite = false)
            logger.lifecycle("MIZAN Debug/CI: Materialized ephemeral app/src/debug/google-services.json from synthetic template.")
        }
    }
}

tasks.matching { it.name == "processDebugGoogleServices" }.configureEach {
    dependsOn(ensureDebugCiGoogleServices)
}

// Fail-closed Release Guard (Phase F):
// Prevents signing Release with debug credentials or building Release with synthetic CI Firebase config.
gradle.taskGraph.whenReady {
    val isReleaseTaskRequested = allTasks.any { task ->
        task.project == project &&
            (task.name.contains("Release", ignoreCase = false) &&
                (task.name.startsWith("assemble") ||
                    task.name.startsWith("bundle") ||
                    task.name.startsWith("package") ||
                    task.name.startsWith("validateSigning") ||
                    task.name.startsWith("processReleaseGoogleServices")))
    }
    if (isReleaseTaskRequested) {
        val keystorePath = System.getenv("MIZAN_RELEASE_KEYSTORE_PATH")?.trim().orEmpty()
        val keystorePassword = System.getenv("MIZAN_RELEASE_KEYSTORE_PASSWORD")?.trim().orEmpty()
        val keyAlias = System.getenv("MIZAN_RELEASE_KEY_ALIAS")?.trim().orEmpty()
        val keyPassword = System.getenv("MIZAN_RELEASE_KEY_PASSWORD")?.trim().orEmpty()

        if (keystorePath.isEmpty() || keystorePassword.isEmpty() || keyAlias.isEmpty() || keyPassword.isEmpty()) {
            throw org.gradle.api.GradleException(
                "MIZAN_RELEASE_SIGNING_MISSING: Release builds require external environment variables " +
                    "MIZAN_RELEASE_KEYSTORE_PATH, MIZAN_RELEASE_KEYSTORE_PASSWORD, MIZAN_RELEASE_KEY_ALIAS, " +
                    "and MIZAN_RELEASE_KEY_PASSWORD. Debug keystores are strictly prohibited for Release."
            )
        }
        val ksFile = file(keystorePath)
        if (!ksFile.isFile) {
            throw org.gradle.api.GradleException(
                "MIZAN_RELEASE_KEYSTORE_NOT_FOUND: Configured MIZAN_RELEASE_KEYSTORE_PATH does not exist."
            )
        }
        val releaseGoogleServices = listOf(
            file("src/release/google-services.json"),
            file("google-services.json")
        ).firstOrNull { it.isFile }
            ?: throw org.gradle.api.GradleException(
                "MIZAN_RELEASE_FIREBASE_MISSING: Production google-services.json must be injected externally " +
                    "(app/src/release/google-services.json or app/google-services.json). " +
                    "The debug CI config in app/src/debug/google-services.json is never valid for Release."
            )
        if (releaseGoogleServices.readText().contains("mizan-erp-ci-local-test")) {
            throw org.gradle.api.GradleException(
                "MIZAN_RELEASE_FIREBASE_TEST_CONFIG_FORBIDDEN: Synthetic CI test google-services.json cannot be used in Release builds."
            )
        }
    }
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    compilerOptions {
        freeCompilerArgs.add("-Xskip-metadata-version-check")
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.kotlinx.serialization.json)

    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)

    implementation(libs.androidx.datastore.preferences)
    implementation(libs.kotlinx.coroutines.play.services)

    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.firestore)
    implementation(libs.firebase.auth)
    implementation(libs.firebase.crashlytics)
    implementation(libs.firebase.appcheck.recaptcha)
    implementation(libs.firebase.appcheck.debug)
    implementation(libs.play.services.ads)

    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.googleid)

    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.mlkit.barcode.scanning)
    implementation(libs.zxing.core)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
