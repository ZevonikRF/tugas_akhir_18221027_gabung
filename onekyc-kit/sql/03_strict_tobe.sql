-- =====================================================================
-- OPSIONAL - Mode ketat TO-BE untuk pembuktian SK-NFR-04
-- Menghapus kolom data mentah dan kunci dari Customer Portal sehingga
-- secara struktural tidak mungkin menyimpannya.
--
-- Jalankan HANYA pada basis data pengujian to-be. Setelah ini,
-- KEY_MODE=central tidak bisa lagi dijalankan pada basis data yang sama.
-- Backend Customer Portal hasil patch sudah tidak menyentuh kolom ini
-- saat KEY_MODE=per_recipient.
-- =====================================================================
ALTER TABLE user_database.user_profiles
  DROP COLUMN encrypted_bundle,
  DROP COLUMN customer_ktp,
  DROP COLUMN customer_kyc,
  DROP COLUMN decrypt_key;
