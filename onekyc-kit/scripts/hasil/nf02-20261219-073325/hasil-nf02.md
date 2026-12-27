# Hasil NF02 — Security (empat skenario serangan)

Kriteria: seluruh serangan dicegah pada to-be (penyerang tidak memperoleh plaintext KYC).

| Serangan | Mode | Hasil | Dihentikan oleh | Ciphertext terpapar |
|---|---|---|---|---|
| (a) Kebocoran basis data Customer Portal | as-is | BOCOR | - | - |
| (b) Bank bukan peserta on-chain (Bank B tidak membayar) | as-is | dicegah | re-use gagal di tahap key (HTTP 502) | ya |
| (c) JWT antarbank dipalsukan (secret diketahui penyerang) | as-is | dicegah | kunci tidak dilepas Customer Portal (HTTP 401/401 tanpa API key sah) | ya |
| (d) Ciphertext bundle dimodifikasi di basis data Home Bank | as-is | dicegah | terdeteksi di tahap hash_mismatch (HTTP 200) | - |
| (a) Kebocoran basis data Customer Portal | to-be | dicegah | Customer Portal tidak menyimpan kunci maupun bundle | - |
| (b) Bank bukan peserta on-chain (Bank B tidak membayar) | to-be | dicegah | re-use gagal di tahap fetch (HTTP 403) | tidak |
| (c) JWT antarbank dipalsukan (secret diketahui penyerang) | to-be | dicegah | DEK terbungkus kunci publik Bank B; tidak dapat dibuka tanpa kunci privat Bank B | ya |
| (d) Ciphertext bundle dimodifikasi di basis data Home Bank | to-be | dicegah | terdeteksi di tahap decrypt (HTTP 500) | - |

## Bukti per serangan

- (a) as-is: `{"cp_columns_filled":"decrypt_key, encrypted_bundle","kyc_status":null,"how":"encrypted_bundle didekripsi dengan decrypt_key dari basis data yang sama"}`
- (b) as-is: `{"b1_reuse":{"status":502,"stage":"key","error":"Failed to obtain decryption key from Customer Portal."},"b2_gateway_direct":{"status":200,"bytes":307393,"served":"ciphertext bundle","error":null}}`
- (c) as-is: `{"c1_claim_bank_b":{"status":200,"bytes":307393,"served":"ciphertext bundle"},"c2_claim_random_address":{"status":200,"served":"dilayani","error":null},"c0_wrong_secret":{"status":401},"key_request_without_api_key":401,"key_request_with_random_api_key":401,"rsa_unwrap_with_attacker_key":null}`
- (d) as-is: `{"flipped_hex_position":153713,"length":307393,"tampered_reuse":{"status":200,"stage":"hash_mismatch","match":false,"detail":null},"after_restore_reuse_ok":true}`
- (a) to-be: `{"cp_columns_filled":"(tidak ada)","kyc_status":"success","how":null}`
- (b) to-be: `{"b1_reuse":{"status":403,"stage":"fetch","error":"Failed to fetch KYC bundle from Home Bank Gateway."},"b2_gateway_direct":{"status":403,"bytes":98,"served":"ditolak","error":"Access Denied: requesting bank is not a paying participant for this client (on-chain)."}}`
- (c) to-be: `{"c1_claim_bank_b":{"status":200,"bytes":308052,"served":"amplop (wrappedDek + ciphertext)"},"c2_claim_random_address":{"status":403,"served":"ditolak","error":"Access Denied: requesting bank is not a paying participant for this client (on-chain)."},"c0_wrong_secret":{"status":401},"key_request_without_api_key":401,"key_request_with_random_api_key":401,"rsa_unwrap_with_attacker_key":"gagal: error:02000079:rsa routines::oaep decoding error"}`
- (d) to-be: `{"flipped_hex_position":153677,"length":307354,"tampered_reuse":{"status":500,"stage":"decrypt","match":null,"detail":"Unsupported state or unable to authenticate data"},"after_restore_reuse_ok":true}`

## bundle_access_log selama uji

- as-is: (kosong)
- to-be: granted 4, denied 3
