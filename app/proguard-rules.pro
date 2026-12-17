# Mizan ERP v3.0 — Production ProGuard / R8 Rules
# Protects Room, Firestore @Keep models, kotlinx.serialization, ECDSA/AES-GCM vault, ZXing, and Crashlytics.

-keepattributes Signature, InnerClasses, EnclosingMethod, RuntimeVisibleAnnotations, RuntimeVisibleParameterAnnotations, LineNumberTable, SourceFile

# Room Database Entities, DAOs, and Generated Implementations
-keep class * extends androidx.room.RoomDatabase
-keep @androidx.room.Entity class * { *; }
-keep @androidx.room.Dao interface * { *; }
-keep class com.example.data.local.entity.** { *; }
-keep class com.example.data.local.dao.** { *; }

# Firebase Firestore @Keep Data Models
-keep @androidx.annotation.Keep class * { *; }
-keep class com.example.data.cloud.** { *; }

# Kotlinx Serialization (Backup Envelopes, v3 Full Restore Snapshots, Type-Safe Navigation Routes)
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
-keepclasseswithmembers class kotlinx.serialization.json.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class com.example.**$$serializer { *; }
-keepclassmembers class com.example.** { *** Companion; }
-keepclasseswithmembers class com.example.** { kotlinx.serialization.KSerializer serializer(...); }

# ECDSA P-256 License Verification & AES-256-GCM Encrypted Backup Vault
-keep class com.example.domain.security.** { *; }
-keep class com.example.domain.monetization.** { *; }

# ZXing ZATCA QR Generator
-keep class com.google.zxing.** { *; }

# Firebase Crashlytics
-keep class com.google.firebase.crashlytics.** { *; }
-dontwarn com.google.firebase.crashlytics.**

# Google Mobile Ads (Optional Rewarded Ads)
-keep class com.google.android.gms.ads.** { *; }
-dontwarn com.google.android.gms.ads.**
