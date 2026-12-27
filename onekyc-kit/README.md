# One KYC: Paket Uji As-Is vs To-Be

Paket ini menambahkan saklar `KEY_MODE` ke tiga backend prototipe One KYC sehingga arsitektur lama (as-is) dan arsitektur Alternatif 1 (to-be, enkripsi per-penerima) bisa diuji **dari satu basis kode, di lingkungan yang sama**.

| `KEY_MODE` | Arsitektur | Siapa memegang kunci | Siapa memeriksa peserta on-chain sebelum melepas akses |
|---|---|---|---|
| `central` (default) | As-is | Customer Portal (`decrypt_key`) | Customer Portal |
| `per_recipient` | To-be | Home Bank (DEK dibungkus KEK); bank penerima memegang kunci privat RSA-nya sendiri | Gateway Home Bank |

Tanpa variabel `KEY_MODE`, semua backend berperilaku seperti kode asli peneliti.

> **Pengguna Windows/XAMPP:** ikuti `README-WINDOWS.md` untuk semua perintah setup dan pengujian (PowerShell). Bagian 4 dan 5 di bawah ditulis untuk Linux/macOS.

---

## 1. Isi paket

```
sql/
  01_schema_asis.sql        skema as-is, diselaraskan dengan kode (bukan hanya ERD)
  02_migration_tobe.sql     tambahan kolom/tabel to-be + tabel log; AMAN untuk kedua mode
  03_strict_tobe.sql        opsional: hapus kolom kunci/data dari Customer Portal (SK-NFR-04)
contracts/
  BankKeyRegistry.sol       registri kunci publik bank (pengganti peran Regulator Portal)
patches/
  TA-*-BE-main.patch        diff per repo (git apply)
backend-shared/             berkas baru yang disalin ke repo oleh apply_patches.py
tools/apply_patches.py      menerapkan perubahan ke 3 repo backend
tools/*.ps1                 bantuan Windows: set-env, set-mode, start-all, stop-port
scripts/
  .env.example              isian .env untuk skrip (RPC, deployer, DB)
  check-env.js              periksa konsistensi .env ketiga backend sebelum dijalankan
  deploy-contracts.js       deploy KycRegistryV3 (dari bytecode artefak) + BankKeyRegistry
  gen-bank-keys.js          kunci RSA-3072 per bank, KEK, API key pratinjau
  register-bank-keys.js     daftarkan kunci publik bank ke BankKeyRegistry
  prepare-scenario.js       onboarding -> pay -> N baris re-use siap uji (insert batch)
  loadtest-reuse.k6.js      beban re-use k6 (dipakai run-*.js; bisa juga manual)
  export-results.js         ekspor log ke CSV + ringkasan statistik (KF-EV-01)
  run-availability.js       NF01: CP dimatikan di tengah re-use + onboarding saat CP mati
  run-security.js           NF02: serangan (a) bocor DB CP, (b) bukan peserta, (c) JWT palsu, (d) ciphertext diubah
  run-load.js               NF03: 3 ronde x laju 5/10/20 rps, urutan mode bergantian, + uji kapasitas
  run-soak.js               NF04: soak 30 menit, tanpa gangguan / dengan crash terjadwal (MTTR)
  analyze-results.js        NF03: goodput, p95, Mann-Whitney U, Cliff's delta, CI bootstrap p95
  lib/                      pengelola layanan, penyiapan data, k6, log, statistik
tests/                      uji integrasi kedua mode dengan blockchain & DB tiruan
  eval-sim/                 uji simulasi skrip evaluasi (layanan, DB, k6 tiruan; Linux/macOS)
```

---

## 2. Apa yang berubah di kode

**Bank A dan Bank B** (perubahannya sama di kedua repo, karena setiap bank bisa menjadi Home Bank sekaligus bank penerima)

| Berkas | Perubahan |
|---|---|
| `toChain.js` | Setelah `addKycVersion`: as-is mengirim data mentah ke CP (`/sync-kyc-bundle`). To-be: `storeEnvelopeAndSyncStatus()` mengenkripsi bundle dengan DEK baru (AES-256-GCM), membungkus DEK dengan `BUNDLE_KEK_HEX`, menyimpan amplop di `user_profiles`, lalu hanya mengirim **status** ke CP |
| `gateaway/index.js` | To-be: `serveEnvelope()` memeriksa `getParticipatingBanks`, membaca kunci publik bank peminta, lalu membungkus DEK dengan RSA-OAEP-256. Ada endpoint baru `GET /customer-preview/:clientId` untuk pratinjau nasabah |
| `index.js` (`fetch-and-verify-reuse`) | Blok "minta kunci, ambil bundle, dekripsi" dipindah ke `utils/reuseFetch.js` yang mendukung kedua mode. Setiap tahap diberi stempel waktu dan dicatat ke `reuse_stage_log`. Respons diberi tambahan `keyMode` dan `timings` |
| Berkas baru | `utils/keyEnvelope.js`, `utils/reuseFetch.js`, `utils/homeBankEnvelope.js`, `gateaway/perRecipient.js` |

**Customer Portal**

| Berkas | Perubahan |
|---|---|
| `routes/internalRoutes.js` | To-be: `/request-decryption-key` dan `/sync-kyc-bundle` mengembalikan **410 Gone**. Endpoint baru `/sync-kyc-status` hanya menyimpan status dan versi |
| `routes/accountRoutes.js` | To-be: pratinjau diambil dari Gateway Home Bank dan tidak disimpan. Logika *self-heal* dinonaktifkan. Indikator dokumen dibaca dari `kyc_status` |
| `authRoutes.js` | To-be: inisialisasi profil tidak menyentuh kolom kunci, sehingga tetap jalan dengan `03_strict_tobe.sql` |
| `index.js` | Batas body JSON 100 KB menjadi 50 MB (kedua mode, lihat catatan 4 di bawah) |
| Berkas baru | `utils/keyMode.js` |

**Perilaku as-is yang sedikit berubah** (perlu dicatat di laporan):
1. Gateway yang tidak dapat dihubungi kini dilaporkan sebagai **502, tahap `fetch`**. Kode asli mengembalikan 500 lewat catch umum.
2. Pemeriksaan konfigurasi URL Gateway dilakukan sebelum meminta kunci. Ini hanya berpengaruh bila konfigurasinya salah.
3. Instrumentasi waktu ditambahkan **sama** di kedua mode. Penulisan log dilakukan tanpa menunggu (*fire-and-forget*).
4. Batas body JSON Customer Portal dinaikkan dari 100 KB (bawaan `body-parser`) menjadi 50 MB, sama dengan backend bank. Tanpa ini, sinkronisasi data mentah pada as-is gagal dengan HTTP 413 untuk dokumen di atas ±100 KB. Peringatan kegagalan itu juga tidak diteruskan oleh rute `send-to-chain`, sehingga onboarding tampak berhasil padahal kunci tidak tersimpan.

Selain empat hal di atas, perilaku as-is sengaja **tidak diperbaiki**, termasuk bug yang ada, supaya as-is tetap setia pada prototipe asli (lihat §7).

---

## 3. Hasil uji di paket ini

`tests/run_all.sh` menjalankan **index.js dan gateaway/index.js asli hasil patch** sebagai proses sungguhan. Blockchain, MySQL, dan modul native `bcrypt` diganti tiruan karena tidak tersedia di lingkungan pembuatan paket. Hasilnya **17/17 skenario lulus**:

| ID | Skenario | Hasil |
|---|---|---|
| F-01 | As-is: re-use berhasil | 200, hash cocok |
| F-02 | To-be: re-use berhasil (kunci publik dari file) | 200, hash cocok, **Customer Portal tidak berjalan** |
| F-03 | To-be: re-use berhasil (kunci dari BankKeyRegistry) | 200, hash cocok |
| F-04 | To-be: pratinjau nasabah via Gateway | Kunci API salah 401, kunci benar 200 + `no-store` |
| F-05 | To-be: Home Bank mengenkripsi sendiri | Amplop tersimpan; CP hanya menerima `[bank, status, versi]` |
| SK-NFR-04 | To-be: CP tidak menerima/melepas kunci & data | 410 / 410 / 200 status saja; tidak ada plaintext di penulisan DB |
| SK-NFR-05 | JWT dipalsukan sebagai Bank B | Amplop didapat, tetapi DEK **hanya** terbuka dengan kunci privat Bank B |
| SK-NFR-08 | To-be: bank bukan peserta | 403 di Gateway, tercatat `denied` |
| SK-NFR-09 | To-be: ciphertext diubah | Ditolak pada tahap decrypt (auth tag GCM) |
| SK-NFR-10 | Bank memakai kunci privat yang salah | Gagal pada tahap unwrap |
| INFO-01 | As-is: Gateway melayani bank bukan peserta | **200**: pada as-is, Gateway tidak memeriksa peserta; penjaganya hanya di CP |
| F-06 | As-is: CP menerima sinkronisasi dokumen > 100 KB | Diterima (tanpa 413) |
| INFO-02 | As-is: ciphertext diubah (CBC) | Ditolak pada tahap decrypt (padding/JSON rusak, bukan pemeriksaan integritas) |
| AV-01 | As-is: CP mati | Re-use baru gagal (tahap `key`) |
| AV-02 | To-be: CP mati | Re-use baru **tetap berhasil** |
| AV-03/04 | Kedua mode: Gateway Home Bank mati | Gagal 502 (ketergantungan pada Home Bank tetap ada) |

> Angka waktu dalam keluaran uji ini **bukan hasil penelitian**, karena blockchain dan DB-nya tiruan. Pengukuran harus dilakukan di lingkungan nyata (§5).

Menjalankan ulang uji (butuh Python 3 dan Node 18+, tanpa MySQL/blockchain):
```bash
ORIG=/path/ke/folder/repo-asli NODE_MODULES_FROM=/path/ke/folder/repo-dengan-node_modules \
  bash tests/run_all.sh
```

---

## 4. Setup lingkungan nyata

**Prasyarat:** Node.js 18+, MySQL 8, rantai EVM lokal di port **8546** (Hardhat node atau Anvil), k6, Python 3.

### 4.1 Terapkan patch
```bash
# opsi A (disarankan)
python3 tools/apply_patches.py /path/ke/folder-berisi-TA-*-BE-main
# opsi B
cd TA-Bank-A-Portal-BE-main && git apply -p1 ../onekyc-kit/patches/TA-Bank-A-Portal-BE-main.patch
```
Lalu jalankan `npm install` di **setiap** backend. `node_modules` bawaan repo berisi biner `bcrypt` hasil kompilasi Windows.

### 4.2 Basis data
```bash
mysql -u root -p < sql/01_schema_asis.sql
mysql -u root -p < sql/02_migration_tobe.sql      # jalankan juga untuk mode as-is
```
Sesuaikan kata sandi MySQL di `dbConnection.js` masing-masing repo, karena nilainya ditulis langsung di kode.

### 4.3 Rantai lokal dan kontrak
```bash
# di folder kosong: npm init -y && npm i -D hardhat && npx hardhat init (pilih proyek kosong)
npx hardhat node --port 8546        # atau: anvil --port 8546
cd scripts && npm install
RPC_URL=http://127.0.0.1:8546 DEPLOYER_PRIVATE_KEY=<kunci akun #0 dari output node> \
node deploy-contracts.js \
  --artifact ../../TA-Bank-A-Portal-BE-main/abi/KycRegistryV3.json \
  --fund <MY_BANK_ETHEREUM_ADDRESS Bank A>,<MY_BANK_ETHEREUM_ADDRESS Bank B> --amount 1000
```
Salin alamat yang dicetak ke `.env`: `KYC_REGISTRY_ADDRESS` (Bank A & B), `KYC_REGISTRY_ADDRESS_FOR_CUSTOMER_PORTAL` (CP), dan `BANK_KEY_REGISTRY_ADDRESS` (Bank A & B).

### 4.4 Kunci enkripsi bank
```bash
node gen-bank-keys.js BANK_A=<alamat Bank A> BANK_B=<alamat Bank B>
RPC_URL=... DEPLOYER_PRIVATE_KEY=... BANK_KEY_REGISTRY_ADDRESS=... \
node register-bank-keys.js BANK_A=<alamat Bank A> BANK_B=<alamat Bank B>
```
Salin `keys/BANK_A_enc_private.pem` ke `TA-Bank-A-Portal-BE-main/keys/`, dan lakukan hal yang sama untuk Bank B. Jangan di-commit.

### 4.5 Isian `.env` tambahan

| Variabel | Bank A | Bank B | CP | Keterangan |
|---|---|---|---|---|
| `KEY_MODE` | ✓ | ✓ | ✓ | `central` atau `per_recipient`, **harus sama di ketiganya** |
| `BANK_KEY_SOURCE` | ✓ | ✓ | | `onchain` (default) atau `file` |
| `BANK_KEY_REGISTRY_ADDRESS` | ✓ | ✓ | | dari deploy |
| `BANK_ENC_PRIVATE_KEY_PATH` | ✓ | ✓ | | mis. `keys/BANK_B_enc_private.pem` |
| `BUNDLE_KEK_HEX` | ✓ | ✓ | | 64 hex, dari `env-snippets.txt` |
| `CP_PREVIEW_API_KEY` | ✓ | ✓ | ✓ | nilainya sama di semua |
| `GATEWAY_ACCESS_LOG` | ✓ | | | `0` untuk menonaktifkan log akses (hanya uji sensitivitas; run-*.js mengaturnya lewat `--access-log`) |

### 4.6 Menjalankan layanan
```bash
# Bank A                         # Bank B                  # Customer Portal
node index.js        # :4000     node index.js   # :5000   node index.js   # :3002
node gateaway/index.js # :4100
```
Setiap layanan mencetak `[ONEKYC-TOBE] KEY_MODE = ...` saat mulai. Pastikan ketiganya menampilkan mode yang sama.

---

## 5. Prosedur pengujian

### 5.0 Evaluasi otomatis NF01–NF04 (disarankan)

Skrip `run-*.js` menyalakan keempat layanan sendiri per mode (`KEY_MODE` lewat variabel lingkungan, `.env` tidak diubah), menyiapkan nasabah dan baris uji, menjalankan k6 dan jadwal gangguan, membaca log server per jendela waktu, lalu menulis laporan ke `scripts/hasil/<jenis>-<tanggal>-<jam>/`. Prasyarat: Hardhat node dan MariaDB berjalan, port layanan kosong, dan `ONEKYC_ROOT` diisi di `scripts/.env`.

```bash
node run-availability.js                # NF01  -> hasil-nf01.md
node run-security.js                    # NF02  -> hasil-nf02.md
node run-load.js --capacity             # NF03  -> analisis-nf03.md
node run-soak.js --faults none          # NF04a -> hasil-nf04.md
node run-soak.js --faults cp,gateway    # NF04b -> hasil-nf04.md (MTTR)
```

Rincian opsi, definisi metrik, dan perkiraan durasi ada di `README-WINDOWS.md` bagian 6 (perintahnya sama di semua OS). Bagian 5.1–5.5 di bawah adalah prosedur manual.

Untuk prosedur manual, gunakan **client berbeda per mode** pada DB dan rantai yang sama, karena format bundle di Home Bank berbeda:

```bash
# mode as-is: set KEY_MODE=central di 3 .env, restart semua layanan
node prepare-scenario.js --client 19 --rows 600
# mode to-be: set KEY_MODE=per_recipient di 3 .env, restart semua layanan
node prepare-scenario.js --client 20 --rows 600
```

### 5.1 Throughput dan latensi
```bash
k6 run -e IDS=reuse-ids-client19.csv -e MODE=central       -e RATE=10 -e DURATION=60s loadtest-reuse.k6.js
k6 run -e IDS=reuse-ids-client20.csv -e MODE=per_recipient -e RATE=10 -e DURATION=60s loadtest-reuse.k6.js
```
- Ulangi untuk beberapa tingkat beban (mis. `RATE` 5, 10, 20). Jumlah baris CSV harus ≥ RATE × detik.
- Untuk mengulang dengan baris yang sama: `node prepare-scenario.js --client 19 --reset`.
- Hasil utama memakai `GATEWAY_ACCESS_LOG` menyala, karena log akses bagian dari rancangan to-be (FR04). `GATEWAY_ACCESS_LOG=0` dipakai sebagai uji sensitivitas.
- Bandingkan sampel `t_total_ms` kedua mode dengan **uji Mann-Whitney U**. Data per tahap menunjukkan dari mana selisihnya berasal: `t_key_ms` hanya ada di as-is, `t_unwrap_ms` hanya ada di to-be.

### 5.2 Reliability
- **Tingkat keberhasilan:** satu run panjang per mode (mis. 600 permintaan pada `RATE=5`), lihat `reuse_success` dan `error_*` di ringkasan.
- **MTTR:** matikan satu komponen, nyalakan lagi, lalu ukur waktu dari komponen hidup sampai re-use pertama berhasil (dari `reuse_stage_log.created_at`).

### 5.3 Availability
Jalankan k6 selama 90 detik. Pada detik ke-30, matikan komponen dan nyalakan lagi pada detik ke-60. Hitung rasio keberhasilan sebelum, selama, dan sesudah gangguan.

| Komponen dimatikan | Hipotesis as-is | Hipotesis to-be |
|---|---|---|
| Customer Portal | Re-use baru gagal | Re-use baru berhasil |
| Gateway Bank A | Gagal | Gagal |
| Backend Bank A (index.js) saja | Berhasil (Gateway proses terpisah) | Berhasil |

Dua baris pertama sudah dikonfirmasi dengan stub (AV-01 s.d. AV-04). Baris ketiga masih hipotesis, dan ketiganya perlu dibuktikan di lingkungan nyata.

### 5.4 Security
| Uji | Cara di lingkungan nyata |
|---|---|
| SK-NFR-04 | `SELECT user_id, encrypted_bundle IS NOT NULL bundle, decrypt_key IS NOT NULL kunci FROM user_database.user_profiles WHERE user_id IN (19,20);` Client 19 (as-is) punya kunci, client 20 (to-be) tidak. Untuk bukti struktural, jalankan `03_strict_tobe.sql` pada DB khusus to-be |
| SK-NFR-08 | `node prepare-scenario.js --client 21 --rows 3 --no-pay` (mode to-be), lalu panggil re-use: harus **403** dan tercatat `denied`. Ulangi di as-is: Gateway tetap memberi bundle (INFO-01), dan penolakan baru terjadi di CP |
| SK-NFR-09 | Cadangkan dulu, lalu ubah 1 karakter ciphertext: `UPDATE banka_portal.user_profiles SET encrypted_bundle = INSERT(encrypted_bundle, 101, 1, IF(SUBSTRING(encrypted_bundle,101,1)='0','1','0')) WHERE user_id = 20;` |
| SK-NFR-05 / 10 | Isi `BANK_ENC_PRIVATE_KEY_PATH` Bank B dengan kunci privat Bank A, lalu jalankan re-use: harus gagal pada tahap `unwrap` |

### 5.5 Ekspor hasil
```bash
node export-results.js --since "2026-12-04 09:00:00" --out hasil
```
Menghasilkan `reuse_stage_log.csv`, `bundle_access_log.csv`, dan `summary.csv` (n, tingkat keberhasilan, mean/median/p95 per tahap per mode).

---

## 6. Desain yang perlu dijelaskan di laporan

- **BankKeyRegistry dibuat sebagai kontrak terpisah.** Sumber `KycRegistryV3.sol` tidak tersedia, jadi fungsinya tidak bisa ditambahkan ke kontrak itu. Akibat baiknya, `KycRegistryV3` (pay, rabat, gas) identik byte demi byte di kedua mode.
- **Pemeriksaan peserta pindah ke Gateway.** Pada as-is, Gateway melayani ciphertext ke peminta mana pun yang memegang JWT, dan pemeriksaan peserta baru terjadi di CP saat pelepasan kunci. Karena pelepasan kunci pindah ke Gateway, pemeriksaannya ikut pindah.
- **JWT antarbank tetap memakai secret bersama.** Secret itu tidak diubah di kedua mode. Pada to-be, kerahasiaan tidak lagi bergantung pada JWT ini (SK-NFR-05).
- **Algoritma ikut berubah:** AES-256-CBC (as-is) menjadi AES-256-GCM (to-be). Perubahan ini disengaja. Pengaruhnya ke waktu dekripsi bisa dilihat terpisah di `t_decrypt_ms`.
- **Bank B tetap menyimpan data hasil dekripsi** di `user_kyc_request`, sama seperti as-is. Amplop terenkripsi tidak disimpan di Bank B, sehingga ERD Bank B cukup memakai kolom baru dengan nilai NULL.

## 7. Temuan pada kode asli (tidak diperbaiki, dicatat sebagai keterbatasan)

1. `GET /kyc-requests?client_id=` di backend bank mengembalikan data mentah KTP/KYC **tanpa autentikasi**.
2. JWT antarbank memakai satu secret untuk semua bank, dan alamat peminta hanya diisi sendiri di payload.
3. `POST /account/profile/view` didefinisikan dua kali. Hanya definisi pertama yang aktif, dan definisi itu tidak mengosongkan `decrypt_key`.
4. *Self-heal* di `GET /account/profile` memanggil `aesEncrypt` yang tidak pernah di-import (ReferenceError bila terpicu).
5. `listeners/kycWatcher.js` merujuk tabel `user_hash_cache` dan variabel `HOME_BANK_GATEWAY` yang tidak ada. Akibatnya alur **pembaruan** KYC ke bank peserta tidak berfungsi, sehingga perbandingan dibatasi pada onboarding dan re-use.
6. Kunci AES di frontend Customer Portal dan kata sandi DB ditulis langsung di kode. Berkas `.env` berisi private key yang ikut di-commit.
7. Penulisan bundle di as-is terjadi di dua basis data (CP lalu Home Bank) tanpa transaksi. Bila penulisan kedua gagal, kunci di CP dan bundle di Home Bank tidak lagi cocok.
