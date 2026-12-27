# Analisis NF03 — Throughput re-use (as-is vs to-be)

Folder: `nf03-logoff` · ronde: 3 · durasi per run: 60 s · log akses Gateway: OFF

Kriteria (non-inferioritas): penurunan goodput ≤ 10% dan kenaikan p95 ≤ 20% dibanding as-is.

## Ringkasan per laju

| Laju (rps) | Goodput as-is | Goodput to-be | Penurunan | p95 as-is (ms) | p95 to-be (ms) | Kenaikan p95 [CI 95%] | Sukses as-is / to-be | Kriteria |
|---|---|---|---|---|---|---|---|---|
| 5 | 5.01 | 5.01 | 0.0% | 136.9 | 150.0 | 9.5% [7.3%; 12.5%] | 100.00% / 100.00% | terpenuhi |
| 10 | 10.02 | 10.01 | 0.1% | 138.0 | 207.0 | 50.0% [45.5%; 55.5%] | 100.00% / 100.00% | TIDAK |

## Uji Mann-Whitney U (latensi to-be vs as-is, sampel gabungan)

| Laju | n as-is | n to-be | U | Z | p (dua sisi) | r | Cliff's δ | Pergeseran HL (ms) |
|---|---|---|---|---|---|---|---|---|
| 5 | 902 | 902 | 57503 | 31.59 | < 0.0001 | 0.744 | 0.859 (besar) | 16.0 |
| 10 | 1803 | 1802 | 215606 | 45.10 | < 0.0001 | 0.751 | 0.867 (besar) | 33.0 |

δ > 0 berarti latensi to-be cenderung lebih tinggi. Signifikansi statistik dengan sampel ribuan dapat muncul untuk selisih yang kecil; keputusan kriteria memakai besar selisih (penurunan/kenaikan), uji ini menunjukkan apakah selisihnya konsisten.

## p95 per ronde (ms)

| Laju | as-is | to-be |
|---|---|---|
| 5 | 130.1 / 135 / 143 | 153 / 148 / 149 |
| 10 | 142 / 140 / 132 | 198 / 247 / 198 |

## Median tahap di Bank B (ms, permintaan berhasil)

| Mode | Laju | n | kunci | ambil | buka DEK | dekripsi | hash | total |
|---|---|---|---|---|---|---|---|---|
| as-is | 5 | 902 | 21.7 | 32.5 | - | 0.6 | 26.6 | 117.1 |
| to-be | 5 | 902 | - | 70.2 | 1.6 | 0.5 | 24.9 | 132.2 |
| as-is | 10 | 1803 | 19.9 | 32.2 | - | 0.5 | 26.4 | 117.6 |
| to-be | 10 | 1802 | - | 74.4 | 1.6 | 0.4 | 25.5 | 137.9 |
