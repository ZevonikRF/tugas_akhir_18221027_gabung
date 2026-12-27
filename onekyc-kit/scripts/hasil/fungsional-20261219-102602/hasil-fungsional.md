# Hasil verifikasi fungsional (lingkungan nyata)

| ID | Kebutuhan | Skenario | Hasil |
|---|---|---|---|
| F-01 | pembanding | As-is: re-use berhasil dan hash cocok | lulus |
| F-02 | FR01 | Onboarding to-be: portal nasabah hanya menyimpan status; amplop di Home Bank | lulus |
| F-03 | FR02 | Setiap bank memiliki dan mendaftarkan kuncinya sendiri | lulus |
| F-04 | FR03 | Re-use to-be berhasil tanpa portal nasabah di jalurnya | lulus |
| F-05 | FR04 | Partisipasi on-chain diperiksa sebelum pelepasan dan tercatat di log akses | lulus |
| F-06 | FR05 | DEK terbungkus hanya dapat dibuka kunci privat bank penerima | lulus |

## Bukti

- F-01: `{"client":1023,"http":200,"match":true,"stage_error":null}`
- F-02: `{"client":1024,"cp_kolom_rahasia_terisi":"(tidak ada)","cp_kyc_status":"success","homebank_kolom_amplop":"encrypted_bundle, iv, auth_tag, wrapped_dek","homebank_is_home_bank":1,"wrapped_dek_format_kek":true,"pratinjau_nasabah_via_gateway":200}`
- F-03: `{"bank_A":{"alamat":"0x3c25db928B913d8d32569a76dc3A980E8C4b8670","kunci_terdaftar":true,"cocok_dengan_kunci_privat_bank":true,"panjang_kunci_bit":3072,"sidik_jari_sha256":"97fd2b076411ed5c"},"bank_B":{"alamat":"0x251Ae9000E8B8e70E0E62965e552e5D7519ea378","kunci_terdaftar":true,"cocok_dengan_kunci_privat_bank":true,"panjang_kunci_bit":3072,"sidik_jari_sha256":"6bb33a29cb9f9d90"},"kek_home_bank_256_bit":true,"kunci_tiap_bank_berbeda":true}`
- F-04: `{"http":200,"match":true,"keyMode":"per_recipient","tahap":"t_fetch_ms, t_unwrap_ms, t_decrypt_ms, t_hash_ms","endpoint_kunci_portal_nasabah":410}`
- F-05: `{"bukan_peserta_http":403,"peserta_http":200,"log_denied":{"reason":"Access Denied: requesting bank is not a paying participant for this client (on-chain).","purpose":"reuse"},"log_granted":{"reason":null,"purpose":"reuse"}}`
- F-06: `{"dibuka_kunci_privat_bank_B":true,"bundel_terdekripsi_dengan_dek":true,"dibuka_kunci_privat_bank_A":"gagal (diharapkan)"}`
