package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.local.entity.DocumentAttachmentEntity
import com.example.data.local.entity.PrinterProfileEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface PrintingAndAttachmentsV7Dao {

    // --- Thermal Printer Profiles ---

    @Query("SELECT * FROM printer_profiles WHERE companyId = :companyId ORDER BY isDefault DESC, updatedAt DESC")
    fun observePrinterProfiles(companyId: String): Flow<List<PrinterProfileEntity>>

    @Query("SELECT * FROM printer_profiles WHERE companyId = :companyId ORDER BY isDefault DESC, updatedAt DESC")
    suspend fun getPrinterProfiles(companyId: String): List<PrinterProfileEntity>

    @Query("SELECT * FROM printer_profiles WHERE companyId = :companyId AND id = :id LIMIT 1")
    suspend fun getPrinterProfileById(companyId: String, id: String): PrinterProfileEntity?

    @Query("SELECT * FROM printer_profiles WHERE companyId = :companyId AND isDefault = 1 LIMIT 1")
    suspend fun getDefaultPrinterProfile(companyId: String): PrinterProfileEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertPrinterProfile(profile: PrinterProfileEntity)

    @Query("UPDATE printer_profiles SET isDefault = 0 WHERE companyId = :companyId AND id != :keepId")
    suspend fun clearOtherDefaultPrinters(companyId: String, keepId: String)

    @Query("DELETE FROM printer_profiles WHERE companyId = :companyId AND id = :id")
    suspend fun deletePrinterProfile(companyId: String, id: String)

    // --- Local Document Attachments ($0) ---

    @Query("SELECT * FROM document_attachments WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observeAllAttachments(companyId: String): Flow<List<DocumentAttachmentEntity>>

    @Query(
        "SELECT * FROM document_attachments " +
            "WHERE companyId = :companyId AND entityType = :entityType AND entityId = :entityId " +
            "ORDER BY createdAt DESC"
    )
    fun observeAttachmentsForEntity(
        companyId: String,
        entityType: String,
        entityId: String
    ): Flow<List<DocumentAttachmentEntity>>

    @Query("SELECT * FROM document_attachments WHERE companyId = :companyId ORDER BY createdAt DESC")
    suspend fun getAttachmentsByCompany(companyId: String): List<DocumentAttachmentEntity>

    @Query("SELECT * FROM document_attachments ORDER BY createdAt DESC")
    suspend fun getAllAttachmentsAcrossCompanies(): List<DocumentAttachmentEntity>

    @Query("SELECT * FROM document_attachments WHERE companyId = :companyId AND id = :id LIMIT 1")
    suspend fun getAttachmentById(companyId: String, id: String): DocumentAttachmentEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAttachment(attachment: DocumentAttachmentEntity)

    @Query("DELETE FROM document_attachments WHERE companyId = :companyId AND id = :id")
    suspend fun deleteAttachment(companyId: String, id: String)
}
