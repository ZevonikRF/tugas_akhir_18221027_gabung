-- =====================================================================
-- One KYC - Skema Basis Data AS-IS (revisi, diselaraskan dengan kode)
-- Target : MySQL 8.0.x
--
-- Revisi dari versi sebelumnya (berdasarkan pembacaan kode backend):
--   * user_database.user_profiles.decrypt_key      -> NULL diizinkan
--       (authRoutes.js menyisipkan NULL saat verifikasi akun)
--   * user_profile_id.request_id                   -> NULL diizinkan
--       (toChain.js menyisipkan request_id = NULL)
--   * user_kyc_request.status_kyc                  -> + 'rejected'
--   * user_kyc_request.note, customer_email/phone  -> NULL diizinkan
--       (INSERT di kode tidak mengisi kolom-kolom ini)
--   * banka/bankb: + kyc_data_test (wajib, ditulis oleh send-to-chain)
--                  + bank_deposits_test (dipakai /pay-test)
--   * regulator_portal.nodes (id, bank_id, name)    -> dibaca Customer
--       Portal untuk daftar institusi (institutionRoutes.js)
--   * dukcapil_portal tidak disertakan (di luar lingkup; data verified
--       dapat di-seed langsung).
-- =====================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- =====================================================================
-- 1. CUSTOMER PORTAL
-- =====================================================================
DROP DATABASE IF EXISTS user_database;
CREATE DATABASE user_database DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE user_database;

CREATE TABLE users_credential (
  id                   INT          NOT NULL AUTO_INCREMENT,
  name                 VARCHAR(255) NOT NULL,
  email                VARCHAR(255) NOT NULL,
  phone                VARCHAR(255) NOT NULL,
  password             VARCHAR(255) NOT NULL,
  verified             TINYINT(1)   NOT NULL DEFAULT 0,
  verified_at          DATETIME     NULL,
  pin_code             VARCHAR(255) NULL,
  pin_failed_attempts  INT          NOT NULL DEFAULT 0,
  pin_locked_until     DATETIME     NULL,
  pin_reset_token      VARCHAR(255) NULL,
  pin_reset_expires_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_credential_email (email)
) ENGINE=InnoDB;

CREATE TABLE otps (
  id         INT        NOT NULL AUTO_INCREMENT,
  user_id    INT        NOT NULL,
  otp        VARCHAR(6) NOT NULL,
  expires_at DATETIME   NOT NULL,
  used       TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_otps_user (user_id),
  CONSTRAINT fk_otps_user FOREIGN KEY (user_id)
    REFERENCES users_credential (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE user_profiles (
  user_id          INT         NOT NULL,
  created_at       DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  first_bank_code  VARCHAR(50) NULL,
  encrypted_bundle MEDIUMTEXT  NULL,
  customer_ktp     MEDIUMTEXT  NULL,
  customer_kyc     MEDIUMTEXT  NULL,
  decrypt_key      VARCHAR(64) NULL,
  is_copied        TINYINT(1)  NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id)
) ENGINE=InnoDB;

CREATE TABLE users_credential_temp (
  name               VARCHAR(255) NOT NULL,
  email              VARCHAR(255) NOT NULL,
  phone              VARCHAR(255) NOT NULL,
  password           VARCHAR(255) NOT NULL,
  verification_token VARCHAR(255) NOT NULL,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (email),
  UNIQUE KEY uq_uct_token (verification_token)
) ENGINE=InnoDB;

-- =====================================================================
-- 2 & 3. BANK A dan BANK B (skema identik)
-- =====================================================================
DROP DATABASE IF EXISTS banka_portal;
CREATE DATABASE banka_portal DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
DROP DATABASE IF EXISTS bankb_portal;
CREATE DATABASE bankb_portal DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ---------- banka_portal ----------
USE banka_portal;
CREATE TABLE user_kyc_request (
  request_id     INT          NOT NULL AUTO_INCREMENT,
  client_id      INT          NOT NULL,
  customer_name  VARCHAR(100) NOT NULL,
  customer_email VARCHAR(150) NULL,
  customer_phone VARCHAR(50)  NULL,
  customer_ktp   MEDIUMTEXT   NULL,
  customer_kyc   MEDIUMTEXT   NULL,
  profile_id     CHAR(66)     NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status_kyc     ENUM('submitted','in review','success','failed','rejected','verified','paid')
                              NOT NULL DEFAULT 'submitted',
  note           TEXT         NULL,
  status_request ENUM('new','update','reuse_kyc') NOT NULL DEFAULT 'new',
  home_bank_code VARCHAR(50)  NULL,
  PRIMARY KEY (request_id),
  KEY idx_ukr_client (client_id),
  KEY idx_ukr_status (status_kyc)
) ENGINE=InnoDB;

CREATE TABLE user_profiles (
  user_id          INT        NOT NULL,
  encrypted_bundle MEDIUMTEXT NULL,
  updated_at       TIMESTAMP  NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id)
) ENGINE=InnoDB;

CREATE TABLE blockchain_transactions (
  id             INT          NOT NULL AUTO_INCREMENT,
  tx_hash        VARCHAR(66)  NOT NULL,
  request_id     INT          NULL,
  client_id      BIGINT       NOT NULL,
  tx_type        VARCHAR(50)  NOT NULL,
  eth_amount_wei VARCHAR(255) NOT NULL,
  onchain_status INT          NOT NULL,
  block_number   INT          NOT NULL,
  gas_used       BIGINT       NOT NULL,
  version        INT          NULL,
  issuer_address VARCHAR(42)  NOT NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bt_tx_hash (tx_hash),
  KEY idx_bt_request (request_id),
  KEY idx_bt_client (client_id)
) ENGINE=InnoDB;

CREATE TABLE user_profile_id (
  id         INT      NOT NULL AUTO_INCREMENT,
  request_id INT      NULL,
  client_id  INT      NOT NULL,
  profile_id CHAR(66) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_upi_request (request_id),
  KEY idx_upi_client (client_id)
) ENGINE=InnoDB;

-- Tabel uji yang dipakai kode peneliti
CREATE TABLE kyc_data_test (
  profile_id   CHAR(66)   NOT NULL,
  customer_ktp MEDIUMTEXT NULL,
  customer_kyc MEDIUMTEXT NULL,
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB;

CREATE TABLE bank_deposits_test (
  bank_id VARCHAR(50)  NOT NULL,
  balance VARCHAR(255) NOT NULL DEFAULT '0',   -- disimpan sebagai string wei
  PRIMARY KEY (bank_id)
) ENGINE=InnoDB;

-- ---------- bankb_portal (salinan struktur) ----------
CREATE TABLE bankb_portal.user_kyc_request        LIKE banka_portal.user_kyc_request;
CREATE TABLE bankb_portal.user_profiles           LIKE banka_portal.user_profiles;
CREATE TABLE bankb_portal.blockchain_transactions LIKE banka_portal.blockchain_transactions;
CREATE TABLE bankb_portal.user_profile_id         LIKE banka_portal.user_profile_id;
CREATE TABLE bankb_portal.kyc_data_test           LIKE banka_portal.kyc_data_test;
CREATE TABLE bankb_portal.bank_deposits_test      LIKE banka_portal.bank_deposits_test;

-- =====================================================================
-- 4. REGULATOR PORTAL (hanya tabel yang dibaca Customer Portal)
-- =====================================================================
DROP DATABASE IF EXISTS regulator_portal;
CREATE DATABASE regulator_portal DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE regulator_portal;

CREATE TABLE nodes (
  id      INT          NOT NULL AUTO_INCREMENT,
  bank_id VARCHAR(50)  NOT NULL,        -- 'BANK_A', 'BANK_B'
  name    VARCHAR(150) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_nodes_bank (bank_id)
) ENGINE=InnoDB;

INSERT INTO nodes (bank_id, name) VALUES ('BANK_A', 'Bank A'), ('BANK_B', 'Bank B');

SET FOREIGN_KEY_CHECKS = 1;
