package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.local.entity.SyncOutboxEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface SyncOutboxV8Dao {

    @Query("SELECT * FROM sync_outbox WHERE companyId = :companyId ORDER BY updatedAt DESC LIMIT 100")
    fun observeOutbox(companyId: String): Flow<List<SyncOutboxEntity>>

    @Query("SELECT COUNT(*) FROM sync_outbox WHERE companyId = :companyId AND status = 'pending'")
    fun observePendingCount(companyId: String): Flow<Int>

    @Query("SELECT COUNT(*) FROM sync_outbox WHERE companyId = :companyId AND status = 'failed'")
    fun observeFailedCount(companyId: String): Flow<Int>

    @Query("SELECT * FROM sync_outbox WHERE companyId = :companyId AND status IN ('pending', 'failed') ORDER BY createdAt ASC")
    suspend fun getActionableItems(companyId: String): List<SyncOutboxEntity>

    @Query("SELECT entityId FROM sync_outbox WHERE companyId = :companyId AND entityType = :entityType")
    suspend fun getTrackedEntityIds(companyId: String, entityType: String): List<String>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnore(item: SyncOutboxEntity)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertAllIgnore(items: List<SyncOutboxEntity>)

    @Query(
        "UPDATE sync_outbox SET status = 'synced', lastError = '', updatedAt = :updatedAt " +
            "WHERE companyId = :companyId AND status IN ('pending', 'failed')"
    )
    suspend fun markAllActionableSynced(companyId: String, updatedAt: String)

    @Query(
        "UPDATE sync_outbox SET status = 'failed', retryCount = retryCount + 1, lastError = :error, updatedAt = :updatedAt " +
            "WHERE companyId = :companyId AND status = 'pending'"
    )
    suspend fun markPendingFailed(companyId: String, error: String, updatedAt: String)

    @Query(
        "UPDATE sync_outbox SET status = 'pending', lastError = '', updatedAt = :updatedAt " +
            "WHERE companyId = :companyId AND status = 'failed'"
    )
    suspend fun resetFailedToPending(companyId: String, updatedAt: String)

    @Query("DELETE FROM sync_outbox WHERE companyId = :companyId AND status = 'synced'")
    suspend fun purgeSynced(companyId: String)
}
