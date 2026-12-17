package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Offline-first Cloud Sync Outbox table (Room v8).
 * Tracks every local journal entry, invoice, voucher, or branch mutation awaiting
 * idempotent upload to Firebase Firestore (Spark $0 plan — zero Cloud Functions required).
 */
@Entity(
    tableName = "sync_outbox",
    indices = [
        Index(name = "idx_sync_outbox_company_status", value = ["companyId", "status"]),
        Index(name = "idx_sync_outbox_entity", value = ["companyId", "entityType", "entityId"], unique = true)
    ]
)
data class SyncOutboxEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val entityType: String, // journal_entry | invoice | voucher | branch | currency_exchange
    val entityId: String,
    val displayRef: String,
    val idempotencyKey: String,
    val requestHash: String = "",
    val status: String = "pending", // pending | synced | failed
    val retryCount: Int = 0,
    val lastError: String = "",
    val createdAt: String,
    val updatedAt: String
)
