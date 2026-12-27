# Panduan Windows (PowerShell + XAMPP)

Panduan ini adalah versi Windows dari bagian 4 dan 5 di `README.md`. Untuk bab evaluasi, gunakan bagian 6 (skrip otomatis NF01–NF04). Semua perintah ditulis untuk **Windows PowerShell 5.1** (bawaan Windows 10/11) dan **MariaDB dari XAMPP**.

> Skrip `.ps1` di folder `tools\` belum pernah dijalankan di Windows sungguhan, karena dibuat di lingkungan tanpa PowerShell. Kalau ada perintah yang error, kirimkan pesan error-nya.

---

## 0. Persiapan (sekali saja)

**Perangkat lunak**

| Kebutuhan | Cek versi | Catatan |
|---|---|---|
| Node.js 18 atau lebih baru | `node -v` | |
| Python 3 | `py --version` | Hanya untuk menerapkan patch |
| XAMPP (MariaDB 10.4) | | Nyalakan **MySQL** dari XAMPP Control Panel |
| k6 | `k6 version` | Pasang: `winget install k6 --source winget` |

**Susunan folder** (contoh memakai `C:\onekyc`; frontend tidak diperlukan):

```
C:\onekyc\
  onekyc-kit\                   <- isi zip paket ini
  TA-Bank-A-Portal-BE-main\
  TA-Bank-B-Portal-BE-main\
  TA-Customer-Portal-BE-main\
```

Hindari folder yang mengandung spasi, karena perintah impor SQL di langkah 2 tidak mendukungnya.

**Jalankan blok ini di awal SETIAP jendela PowerShell baru:**

```powershell
$ROOT   = "C:\onekyc"
$KIT    = "$ROOT\onekyc-kit"
$MYSQL  = "C:\xampp\mysql\bin\mysql.exe"
$SETENV = "$KIT\tools\set-env.ps1"
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

Baris terakhir mengizinkan skrip `.ps1` berjalan **hanya di jendela itu**, tanpa mengubah pengaturan keamanan komputer.

---

## 1. Terapkan patch dan pasang dependensi

```powershell
py "$KIT\tools\apply_patches.py" $ROOT

foreach ($r in "TA-Bank-A-Portal-BE-main","TA-Bank-B-Portal-BE-main","TA-Customer-Portal-BE-main") {
  Push-Location "$ROOT\$r"; npm install; Pop-Location
}
```

- Gunakan `apply_patches.py`, **bukan** `git apply`. Kalau repo di-clone dengan Git di Windows, akhir barisnya biasanya CRLF dan `git apply` akan gagal. Skrip Python menangani kedua format.
- Menjalankan `apply_patches.py` dua kali aman, karena file yang sudah dipatch dilewati.
- Kalau saat menjalankan backend muncul error dari `bcrypt`, hapus `node_modules` repo tersebut lalu pasang ulang: `Remove-Item -Recurse -Force node_modules; npm install`.

---

## 2. Basis data (MariaDB XAMPP)

**2a. Naikkan batas ukuran paket (wajib).** Buka `C:\xampp\mysql\bin\my.ini`, cari bagian `[mysqld]`, lalu ubah atau tambahkan:

```ini
max_allowed_packet=64M
```

Setelah itu **Stop** dan **Start** MySQL di XAMPP Control Panel.

**2b. Impor skema**

```powershell
$SQL = ($KIT -replace '\\','/') + "/sql"
& $MYSQL -u root -e "source $SQL/01_schema_asis.sql"
& $MYSQL -u root -e "source $SQL/02_migration_tobe.sql"
```

**2c. Periksa**

```powershell
& $MYSQL -u root -e "SHOW TABLES FROM banka_portal; SHOW VARIABLES LIKE 'max_allowed_packet';"
```

Hasilnya harus berisi 8 tabel (termasuk `bundle_access_log` dan `reuse_stage_log`), dan `max_allowed_packet` bernilai `67108864`.

Alternatifnya, kedua file SQL bisa diimpor lewat phpMyAdmin (`http://localhost/phpmyadmin`, tab **Import**), berurutan 01 lalu 02.

Backend peneliti terhubung sebagai `root` tanpa kata sandi, sama dengan default XAMPP, jadi `dbConnection.js` tidak perlu diubah.

---

## 3. Blockchain lokal (jendela PowerShell #1, biarkan terbuka)

```powershell
New-Item -ItemType Directory -Force "$ROOT\chain" | Out-Null
Set-Location "$ROOT\chain"
npm init -y
npm install --save-dev hardhat@2
Set-Content hardhat.config.js 'module.exports = { solidity: "0.8.24" };'
npx hardhat node --port 8546
```

- Saat pertama kali dijalankan, Hardhat mungkin menanyakan izin mengirim laporan anonim. Jawab sesuai keinginan.
- Di output, catat **Private Key milik `Account #0`**. Nilai ini dipakai sebagai `DEPLOYER_PRIVATE_KEY`.
- Hardhat menyimpan rantai **di memori**. Kalau jendela ini ditutup, seluruh isi rantai hilang. Lihat bagian **Mengulang dari awal** di akhir panduan.
- Untuk menjalankannya lagi nanti, cukup `Set-Location "$ROOT\chain"; npx hardhat node --port 8546`.

---

## 4. Skrip pendukung, kontrak, dan kunci (jendela PowerShell #2)

Jalankan dulu blok variabel di langkah 0, lalu:

**4a. Pasang dependensi dan isi `.env` skrip**

```powershell
Set-Location "$KIT\scripts"
npm install
Copy-Item .env.example .env
notepad .env
```

Di Notepad, isi `DEPLOYER_PRIVATE_KEY` dengan Private Key `Account #0` dari langkah 3, lalu simpan.

**4b. Ambil alamat bank**

```powershell
$A = node check-env.js --root $ROOT --address A
$B = node check-env.js --root $ROOT --address B
"Bank A = $A"; "Bank B = $B"
```

**4c. Deploy kontrak dan isi saldo bank**

```powershell
node deploy-contracts.js --artifact "$ROOT\TA-Bank-A-Portal-BE-main\abi\KycRegistryV3.json" --fund "$A,$B" --amount 1000
```

Tanda kutip pada `"$A,$B"` wajib. Tanpa kutip, PowerShell akan memecahnya menjadi dua argumen.

**4d. Tulis alamat kontrak ke `.env` ketiga backend**

```powershell
$dep = Get-Content deployments.json -Raw | ConvertFrom-Json
& $SETENV -Root $ROOT -Targets A,B -Key KYC_REGISTRY_ADDRESS                     -Value $dep.KycRegistryV3
& $SETENV -Root $ROOT -Targets CP  -Key KYC_REGISTRY_ADDRESS_FOR_CUSTOMER_PORTAL -Value $dep.KycRegistryV3
& $SETENV -Root $ROOT -Targets A,B -Key BANK_KEY_REGISTRY_ADDRESS                -Value $dep.BankKeyRegistry
```

**4e. Buat, salin, dan daftarkan kunci enkripsi bank**

```powershell
node gen-bank-keys.js "BANK_A=$A" "BANK_B=$B"

foreach ($k in "A","B") {
  $dst = "$ROOT\TA-Bank-$k-Portal-BE-main\keys"
  New-Item -ItemType Directory -Force $dst | Out-Null
  Copy-Item "keys\BANK_$($k)_enc_private.pem" $dst
}

node register-bank-keys.js "BANK_A=$A" "BANK_B=$B"
```

Setiap bank harus menampilkan `verifikasi OK`.

**4f. Isi variabel to-be di `.env`**

```powershell
$gen = Get-Content keys\generated.json -Raw | ConvertFrom-Json
& $SETENV -Root $ROOT -Targets A,B    -Key BUNDLE_KEK_HEX     -Value $gen.kek
& $SETENV -Root $ROOT -Targets A,B,CP -Key CP_PREVIEW_API_KEY -Value $gen.previewKey
& $SETENV -Root $ROOT -Targets A,B    -Key BANK_KEY_SOURCE    -Value onchain
& $SETENV -Root $ROOT -Targets A -Key BANK_ENC_PRIVATE_KEY_PATH -Value "keys/BANK_A_enc_private.pem"
& $SETENV -Root $ROOT -Targets B -Key BANK_ENC_PRIVATE_KEY_PATH -Value "keys/BANK_B_enc_private.pem"
```

Folder `keys\` berisi kunci privat dan KEK. Jangan di-commit atau dibagikan.

---

## 5. Pilih mode dan jalankan layanan

**5a. Mode as-is**

```powershell
& "$KIT\tools\set-mode.ps1" -Root $ROOT -Mode central
node check-env.js --root $ROOT
& "$KIT\tools\start-all.ps1" -Root $ROOT
```

- `check-env.js` harus diakhiri `Tidak ada masalah.` sebelum layanan dijalankan.
- `start-all.ps1` membuka 4 jendela: Bank A (4000), Gateway Bank A (4100), Bank B (5000), dan Customer Portal (3002). Setiap jendela harus menampilkan `[ONEKYC-TOBE] KEY_MODE = central`.

**5b. Siapkan data uji as-is**

```powershell
node prepare-scenario.js --client 19 --rows 600 --expect-mode central
```

**5c. Pindah ke mode to-be**

```powershell
& "$KIT\tools\stop-port.ps1" -Port 4000,4100,5000,3002
& "$KIT\tools\set-mode.ps1" -Root $ROOT -Mode per_recipient
node check-env.js --root $ROOT
& "$KIT\tools\start-all.ps1" -Root $ROOT
node prepare-scenario.js --client 20 --rows 600 --expect-mode per_recipient
```

Setelah `stop-port.ps1`, jendela-jendela lama tetap terbuka dan bisa ditutup manual. Client 19 hanya dipakai untuk mode as-is dan client 20 hanya untuk mode to-be, karena format bundle di Home Bank berbeda antar mode.

**Jangan** mengatur mode dengan `$env:KEY_MODE = ...`. Variabel terminal mengalahkan `.env`, sehingga satu layanan bisa berjalan di mode yang berbeda tanpa disadari. Selalu gunakan `set-mode.ps1`.

---

## 6. Evaluasi otomatis NF01–NF04 (disarankan)

Skrip `run-*.js` menjalankan seluruh pengujian bab evaluasi tanpa langkah manual. Untuk setiap mode, skrip:

1. menyalakan keempat layanan sebagai proses anak dengan `KEY_MODE` yang sesuai (berkas `.env` tidak diubah),
2. meng-onboard nasabah uji baru dan membuat baris re-use secara batch,
3. menjalankan k6 dan, bila diminta, mematikan atau menyalakan ulang layanan sesuai jadwal,
4. membaca `reuse_stage_log` dan `bundle_access_log` untuk jendela waktu tiap run,
5. menulis laporan `.md`, `.json`, dan `.csv` ke `scripts\hasil\<jenis>-<tanggal>-<jam>\`.

**Persiapan**

- Langkah 0–4 sudah selesai. Bagian 5 tidak diperlukan, karena skrip menyalakan layanan sendiri.
- Hardhat node (langkah 3) dan MySQL XAMPP harus berjalan.
- Tutup semua jendela `start-all.ps1`. Skrip menolak berjalan bila port 4000/4100/5000/3002 masih dipakai. Opsi `--kill-existing` menghentikan proses itu secara otomatis.
- Tambahkan isian berikut ke `$KIT\scripts\.env` (lihat `.env.example`):

```
ONEKYC_ROOT=C:\onekyc
K6_BIN=k6
```

- Log setiap layanan ditulis ke `hasil\...\logs\`, tidak tampil di jendela. Bila ada galat, buka berkas log layanan yang disebut di pesan galat.
- Hentikan dengan `Ctrl+C`. Layanan yang dijalankan skrip ikut dimatikan.

Jalankan dari `$KIT\scripts`:

```powershell
cd "$KIT\scripts"

# NF01 Availability: CP dimatikan 120 s di tengah re-use 5 rps (+ uji onboarding saat CP mati)
node run-availability.js

# NF02 Security: empat skenario serangan (a)-(d) di kedua mode
node run-security.js

# NF03 Throughput: 3 ronde (urutan mode bergantian) x 5/10/20 rps x 60 s, + uji kapasitas
node run-load.js --capacity

# NF04 Reliability: soak 30 menit 10 rps, tanpa gangguan
node run-soak.js --faults none

# NF04 Reliability: soak 30 menit, CP crash di menit 10, Gateway A crash di menit 20
node run-soak.js --faults cp,gateway
```

Perkiraan durasi: NF01 sekitar 12 menit, NF02 sekitar 2 menit, NF03 sekitar 35 menit (dengan `--capacity` ditambah 10–20 menit), dan setiap run NF04 sekitar 65 menit (30 menit per mode).

**Uji coba singkat** sebelum run penuh (sekitar 5 menit), untuk memastikan semuanya berjalan:

```powershell
node run-load.js --rounds 1 --rates 5 --duration 20s --warmup 5s --out hasil\coba-nf03
node run-soak.js --faults cp --fault-at 30s --duration 90s --rate 5 --out hasil\coba-nf04
```

### 6.1 Berkas hasil

| Uji | Laporan utama | Data untuk grafik/lampiran |
|---|---|---|
| NF01 | `hasil-nf01.md` | `runs\*.per-detik.csv`, `runs\*.server.csv` |
| NF02 | `hasil-nf02.md` | `hasil-nf02.json`, `bundle_access_log-*.csv` |
| NF03 | `analisis-nf03.md` | `nf03-perbandingan.csv`, `nf03-per-run.csv`, `nf03-tahap.csv`, `nf03-kapasitas.csv` |
| NF04 | `hasil-nf04.md` | `runs\*.per-menit.csv`, `runs\*.server.csv` |

Analisis NF03 dapat dihitung ulang tanpa mengulang pengujian, misalnya dengan batas kriteria lain:

```powershell
node analyze-results.js --dir hasil\nf03-20261220-091500 --max-drop 0.10 --max-p95-increase 0.20
```

### 6.2 Definisi yang dipakai skrip

| Uji | Diukur | Kriteria bawaan | Opsi |
|---|---|---|---|
| NF01 | Rasio re-use berhasil selama CP mati (dari `reuse_stage_log`, dikelompokkan menurut waktu selesai) | ≥ 99 % | `--rate --pre --down --post --rounds --min-success --no-onboard-test` |
| NF02 | Penyerang memperoleh plaintext KYC atau tidak. Paparan ciphertext dicatat terpisah | Semua dicegah pada to-be | `--modes` |
| NF03 | Goodput (permintaan berhasil per detik), p95 latensi sisi klien (`client_e2e_ms`), uji Mann-Whitney U, Cliff's δ, dan CI bootstrap 95 % rasio p95 | Penurunan goodput ≤ 10 %, kenaikan p95 ≤ 20 % | `--rates --duration --rounds --warmup --capacity --cap-rates --max-drop --max-p95-increase` |
| NF04 | Keberhasilan selama soak, dan MTTR (kegagalan pertama sampai keberhasilan pertama setelah kegagalan terakhir, per gangguan) | ≥ 99 %, MTTR ≤ 60 s | `--duration --rate --faults --fault-at --restart-delay --max-mttr` |

Catatan:

- **Log akses Gateway** (`GATEWAY_ACCESS_LOG`) **menyala** secara bawaan, karena log itu bagian dari rancangan to-be (FR04). Untuk uji sensitivitas, jalankan `node run-load.js --access-log off --out hasil\nf03-logoff`, lalu bandingkan hasilnya.
- **Model gangguan NF04** adalah proses yang mati mendadak lalu dinyalakan ulang setelah `--restart-delay` (bawaan 5 s, mewakili supervisor seperti pm2 atau layanan Windows). MTTR dengan demikian mencakup waktu deteksi, waktu start ulang, dan waktu sistem pulih. Gangguan yang tidak menimbulkan kegagalan (misalnya CP mati pada mode to-be) dicatat "tidak terdampak" dan tidak ikut dirata-rata.
- **NF02 (b)** membuat baris re-use berstatus `paid` untuk nasabah yang tidak dibayar on-chain, untuk mensimulasikan bank yang melewati langkah pembayaran. **NF02 (d)** mengubah satu karakter `encrypted_bundle` di `banka_portal` lalu **selalu** mengembalikannya. Skrip juga memastikan re-use kembali berhasil setelah dipulihkan.
- NF02 membaca `.env` Bank B (secret JWT, alamat, URL Customer Portal) untuk berperan sebagai penyerang. Nilai rahasia tidak dicetak dan tidak disimpan di berkas hasil.
- Nasabah uji memakai nomor client baru mulai 1001 (ubah dengan `--client-base`). Baris uji dapat dihapus dengan `node prepare-scenario.js --client <n> --purge`.
- Layanan yang dijalankan sendiri (misalnya lewat `start-all.ps1`) dapat dipakai dengan `--external --modes central` atau `--external --modes per_recipient`, satu mode per jalankan. Opsi ini tidak dapat dipakai untuk NF04 dengan gangguan.

---

## 7. Prosedur pengujian manual

Alternatif dari bagian 6, untuk memeriksa satu langkah secara terpisah atau mengulang satu pengujian.

Jalankan dari `$KIT\scripts`, dengan layanan sudah berjalan dalam mode yang sesuai.

### 7.1 Throughput dan latensi

```powershell
# saat mode as-is aktif
k6 run -e IDS=reuse-ids-client19.csv -e MODE=central -e RATE=10 -e DURATION=60s loadtest-reuse.k6.js

# saat mode to-be aktif
k6 run -e IDS=reuse-ids-client20.csv -e MODE=per_recipient -e RATE=10 -e DURATION=60s loadtest-reuse.k6.js
```

- Jumlah baris CSV harus ≥ RATE × detik. Contohnya, 600 baris cukup untuk `RATE=10` selama 60 detik.
- Untuk mengulang dengan baris yang sama: `node prepare-scenario.js --client 19 --reset` (atau `--client 20`).
- Log akses Gateway dibiarkan menyala untuk hasil utama (bagian 6.2). Untuk uji sensitivitas tanpa log akses, matikan lalu restart Gateway:

```powershell
& $SETENV -Root $ROOT -Targets A -Key GATEWAY_ACCESS_LOG -Value 0
& "$KIT\tools\stop-port.ps1" -Port 4100
& "$KIT\tools\start-all.ps1" -Root $ROOT -Only GA
```

Untuk uji keamanan, nyalakan lagi dengan nilai `1`.

### 7.2 Reliability

```powershell
k6 run -e IDS=reuse-ids-client19.csv -e MODE=central -e RATE=5 -e DURATION=120s loadtest-reuse.k6.js
```

Lihat `reuse_success` dan `reuse_failures` di ringkasan k6. Untuk MTTR, gunakan stempel waktu dari `stop-port.ps1` dan `start-all.ps1` (lihat 7.3), lalu cocokkan dengan `created_at` di `reuse_stage_log`.

### 7.3 Availability

Buka **dua** jendela PowerShell di `$KIT\scripts`, dan jalankan blok variabel langkah 0 di keduanya.

Jendela X, uji beban selama 90 detik (butuh ≥ 450 baris untuk `RATE=5`):

```powershell
k6 run -e IDS=reuse-ids-client19.csv -e MODE=central -e RATE=5 -e DURATION=90s loadtest-reuse.k6.js
```

Jendela Y, dijalankan segera setelah k6 mulai. Customer Portal dimatikan di detik ke-30 dan dinyalakan lagi di detik ke-60:

```powershell
Start-Sleep 30; & "$KIT\tools\stop-port.ps1" -Port 3002
Start-Sleep 30; & "$KIT\tools\start-all.ps1" -Root $ROOT -Only CP
```

Ulangi di mode to-be dengan `reuse-ids-client20.csv` dan `MODE=per_recipient`. Untuk menguji Gateway, ganti `-Port 3002` dengan `-Port 4100` dan `-Only CP` dengan `-Only GA`.

Rasio keberhasilan per periode (sebelum, selama, dan sesudah gangguan) dihitung dari `reuse_stage_log`:

```powershell
& $MYSQL -u root -e "SELECT key_mode, ok, error_stage, created_at FROM bankb_portal.reuse_stage_log WHERE created_at >= NOW() - INTERVAL 5 MINUTE ORDER BY id;"
```

### 7.4 Security

**SK-NFR-04: isi basis data Customer Portal**

```powershell
& $MYSQL -u root -e "SELECT user_id, encrypted_bundle IS NOT NULL AS ada_bundle, decrypt_key IS NOT NULL AS ada_kunci, kyc_status FROM user_database.user_profiles WHERE user_id IN (19,20);"
```

Client 19 (as-is) memiliki bundle dan kunci, sedangkan client 20 (to-be) tidak memiliki keduanya.

**SK-NFR-08: bank yang belum membayar** (mode to-be aktif)

```powershell
node prepare-scenario.js --client 21 --rows 3 --no-pay
$id = (Get-Content reuse-ids-client21.csv)[1]
curl.exe -s -X POST "http://localhost:5000/kyc-requests/$id/fetch-and-verify-reuse"
& $MYSQL -u root -e "SELECT result, reason, created_at FROM banka_portal.bundle_access_log ORDER BY id DESC LIMIT 3;"
```

Hasil yang diharapkan: respons 403 dengan `"stage":"fetch"`, dan baris `denied` di log. Gunakan `curl.exe`, bukan `curl`, karena di PowerShell 5.1 `curl` adalah alias untuk `Invoke-WebRequest`.

**SK-NFR-09: ciphertext diubah** (mode to-be aktif)

```powershell
node prepare-scenario.js --client 20 --rows 1 --skip-onboard --csv tamper.csv
$id = (Get-Content tamper.csv)[1]
& $MYSQL -u root -e "CREATE TABLE banka_portal.user_profiles_backup AS SELECT * FROM banka_portal.user_profiles WHERE user_id = 20;"
& $MYSQL -u root -e "UPDATE banka_portal.user_profiles SET encrypted_bundle = INSERT(encrypted_bundle, 101, 1, IF(SUBSTRING(encrypted_bundle,101,1)='0','1','0')) WHERE user_id = 20;"
curl.exe -s -X POST "http://localhost:5000/kyc-requests/$id/fetch-and-verify-reuse"
```

Hasil yang diharapkan: `"stage":"decrypt"`. Setelah itu **pulihkan** datanya:

```powershell
& $MYSQL -u root -e "UPDATE banka_portal.user_profiles p JOIN banka_portal.user_profiles_backup b USING (user_id) SET p.encrypted_bundle = b.encrypted_bundle; DROP TABLE banka_portal.user_profiles_backup;"
```

Untuk versi as-is, lakukan langkah yang sama dengan client 19 dalam mode as-is.

**SK-NFR-10: bank memakai kunci privat yang salah** (mode to-be aktif)

```powershell
Copy-Item "keys\BANK_A_enc_private.pem" "$ROOT\TA-Bank-B-Portal-BE-main\keys\"
& $SETENV -Root $ROOT -Targets B -Key BANK_ENC_PRIVATE_KEY_PATH -Value "keys/BANK_A_enc_private.pem"
& "$KIT\tools\stop-port.ps1" -Port 5000; & "$KIT\tools\start-all.ps1" -Root $ROOT -Only B
node prepare-scenario.js --client 20 --rows 1 --skip-onboard --csv wrongkey.csv
$id = (Get-Content wrongkey.csv)[1]
curl.exe -s -X POST "http://localhost:5000/kyc-requests/$id/fetch-and-verify-reuse"
```

Hasil yang diharapkan: `"stage":"unwrap"`. Setelah itu **kembalikan** konfigurasinya:

```powershell
& $SETENV -Root $ROOT -Targets B -Key BANK_ENC_PRIVATE_KEY_PATH -Value "keys/BANK_B_enc_private.pem"
Remove-Item "$ROOT\TA-Bank-B-Portal-BE-main\keys\BANK_A_enc_private.pem"
& "$KIT\tools\stop-port.ps1" -Port 5000; & "$KIT\tools\start-all.ps1" -Root $ROOT -Only B
```

### 7.5 Ekspor hasil

```powershell
node export-results.js --since "2026-12-04 09:00:00" --out hasil
Invoke-Item hasil\summary.csv
```

File CSV bisa langsung dibuka di Excel.

---

## 8. Mengulang dari awal

Jendela Hardhat yang tertutup atau komputer yang di-restart akan mengosongkan rantai, sementara basis data masih berisi data lama. Ulangi langkah berikut:

1. Jalankan lagi Hardhat node (langkah 3, baris terakhir).
2. Impor ulang SQL (langkah 2b).
3. Jalankan langkah 4c, 4d, dan `register-bank-keys.js` dari 4e. Kunci tidak perlu dibuat ulang.
4. Lanjutkan dari langkah 5.

Di node Hardhat baru, alamat kontrak hasil deploy biasanya sama dengan sebelumnya, karena akun deployer dan urutan transaksinya sama. Langkah 4d tetap aman dijalankan ulang.

---

## 9. Masalah umum

| Pesan error | Penyebab | Solusi |
|---|---|---|
| `note` berisi `CP Bundle Sync Failed: ... 413` | Customer Portal belum dipatch untuk batas body 50 MB | Jalankan ulang `py "$KIT\tools\apply_patches.py" $ROOT`, restart Customer Portal, lalu onboard client baru |
| `ER_NET_PACKET_TOO_BIG` atau `max_allowed_packet` | Batas paket MariaDB 1 MB | Langkah 2a |
| `ECONNREFUSED 127.0.0.1:8546` | Hardhat node tidak berjalan | Langkah 3 |
| `EADDRINUSE` | Port sudah dipakai proses lama | `& "$KIT\tools\stop-port.ps1" -Port <port>` |
| `insufficient funds` | Saldo bank kosong (rantai baru) | Ulangi 4c dengan `--fund` |
| `...cannot be loaded because running scripts is disabled` | Kebijakan eksekusi PowerShell | Baris `Set-ExecutionPolicy -Scope Process ...` di langkah 0 |
| `Cannot find module 'solc'` | Dependensi skrip belum terpasang | `npm install` di `$KIT\scripts` |
| `send-to-chain gagal/peringatan` yang menyebut Customer Portal | Customer Portal tidak berjalan, atau profil nasabah belum ada di sana | Pastikan jendela Customer Portal berjalan, lalu jalankan `prepare-scenario.js` tanpa `--skip-onboard` dengan nomor client baru |
| Status 410 dari Customer Portal | Bank memakai mode as-is, CP memakai mode to-be | `node check-env.js --root $ROOT` |
| Variabel `.env` pertama tidak terbaca | File tersimpan dengan BOM | `check-env.js` akan menandainya. Simpan ulang sebagai UTF-8 tanpa BOM (VS Code: *Save with Encoding*) |
| `Port 4000 (...) sudah dipakai` dari `run-*.js` | Jendela `start-all.ps1` masih berjalan | Tutup jendelanya, jalankan `stop-port.ps1`, atau tambahkan `--kill-existing` |
| `k6 tidak dapat dijalankan` | k6 tidak ada di PATH | Isi `K6_BIN` di `scripts\.env` dengan path lengkap `k6.exe` |
| `... berhenti saat start (kode 1)` dari `run-*.js` | Backend gagal start; potongan log ikut dicetak | Buka berkas log yang disebut, biasanya `.env` atau `node_modules` |
| `Diharapkan mode per_recipient, tetapi client ... central` | Ada `KEY_MODE` yang di-hardcode di luar `.env` | `node check-env.js --root $ROOT`, lalu cari `KEY_MODE` di kode |
