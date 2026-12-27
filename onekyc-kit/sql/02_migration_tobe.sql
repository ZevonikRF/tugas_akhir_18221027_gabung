-- =====================================================================
-- One KYC - Migrasi TO-BE (Alternatif 1: enkripsi per-penerima)
-- Jalankan SETELAH 01_schema_asis.sql.
--
-- Migrasi ini sengaja ADITIF (tidak menghapus kolom lama) supaya satu
-- skema bisa dipakai kedua mode:
--   KEY_MODE=central        -> kolom lama dipakai seperti semula
--   KEY_MODE=per_recipient  -> kolom lama di Customer Portal dibiarkan NULL
--
-- Untuk pembuktian SK-NFR-04 (dump DB Customer Portal), jalankan juga
-- 03_strict_tobe.sql pada basis data khusus pengujian to-be.
-- =====================================================================

-- ---------- Customer Portal: hanya status, tanpa data dan kunci ----------
ALTER TABLE user_database.user_profiles
  ADD COLUMN kyc_status  VARCHAR(20) NULL AFTER first_bank_code,
  ADD COLUMN kyc_version INT         NULL AFTER kyc_status;

-- ---------- Bank A & B: amplop kriptografi bundle ----------
-- Nilai disimpan sebagai hex agar konsisten dengan kode yang sudah ada.
ALTER TABLE banka_portal.user_profiles
  ADD COLUMN iv           VARCHAR(32)  NULL COMMENT 'IV AES-256-GCM, 12 byte (hex)',
  ADD COLUMN auth_tag     VARCHAR(32)  NULL COMMENT 'Tag GCM, 16 byte (hex)',
  ADD COLUMN wrapped_dek  TEXT         NULL COMMENT 'DEK terbungkus KEK (home bank)',
  ADD COLUMN key_wrap_alg VARCHAR(20)  NULL COMMENT 'KEK-AES-GCM | RSA-OAEP-256',
  ADD COLUMN version      INT          NULL COMMENT 'versi KYC on-chain',
  ADD COLUMN is_home_bank TINYINT(1)   NOT NULL DEFAULT 0;

ALTER TABLE bankb_portal.user_profiles
  ADD COLUMN iv           VARCHAR(32)  NULL,
  ADD COLUMN auth_tag     VARCHAR(32)  NULL,
  ADD COLUMN wrapped_dek  TEXT         NULL,
  ADD COLUMN key_wrap_alg VARCHAR(20)  NULL,
  ADD COLUMN version      INT          NULL,
  ADD COLUMN is_home_bank TINYINT(1)   NOT NULL DEFAULT 0;

-- ---------- Log akses Gateway (bukti NFR-08 dan data KF-EV-01) ----------
CREATE TABLE banka_portal.bundle_access_log (
  id                BIGINT       NOT NULL AUTO_INCREMENT,
  user_id           INT          NOT NULL,
  key_mode          VARCHAR(20)  NOT NULL,
  requester_address VARCHAR(42)  NULL,
  purpose           ENUM('reuse','preview') NOT NULL DEFAULT 'reuse',
  result            ENUM('granted','denied','error') NOT NULL,
  reason            VARCHAR(255) NULL,
  duration_ms       DECIMAL(10,3) NULL,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_bal_user (user_id),
  KEY idx_bal_result (result)
) ENGINE=InnoDB;
CREATE TABLE bankb_portal.bundle_access_log LIKE banka_portal.bundle_access_log;

-- ---------- Log tahap re-use di bank penerima (KF-EV-01) ----------
CREATE TABLE banka_portal.reuse_stage_log (
  id               BIGINT        NOT NULL AUTO_INCREMENT,
  request_id       INT           NOT NULL,
  client_id        INT           NOT NULL,
  key_mode         VARCHAR(20)   NOT NULL,
  ok               TINYINT(1)    NOT NULL,
  error_stage      VARCHAR(30)   NULL,
  t_key_ms         DECIMAL(10,3) NULL COMMENT 'as-is: minta kunci ke CP',
  t_fetch_ms       DECIMAL(10,3) NULL COMMENT 'ambil bundle dari Gateway',
  t_unwrap_ms      DECIMAL(10,3) NULL COMMENT 'to-be: buka DEK (RSA-OAEP)',
  t_decrypt_ms     DECIMAL(10,3) NULL,
  t_hash_ms        DECIMAL(10,3) NULL COMMENT 'hash lokal + baca on-chain',
  t_total_ms       DECIMAL(10,3) NULL,
  created_at       TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_rsl_mode (key_mode)
) ENGINE=InnoDB;
CREATE TABLE bankb_portal.reuse_stage_log LIKE banka_portal.reuse_stage_log;
