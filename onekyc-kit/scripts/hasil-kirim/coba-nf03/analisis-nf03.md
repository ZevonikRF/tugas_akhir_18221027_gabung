# Analisis NF03 — Throughput re-use (as-is vs to-be)

Folder: `coba-nf03` · ronde: 1 · durasi per run: 20 s · log akses Gateway: ON

Kriteria (non-inferioritas): penurunan goodput ≤ 10% dan kenaikan p95 ≤ 20% dibanding as-is.

## Ringkasan per laju

| Laju (rps) | Goodput as-is | Goodput to-be | Penurunan | p95 as-is (ms) | p95 to-be (ms) | Kenaikan p95 [CI 95%] | Sukses as-is / to-be | Kriteria |
|---|---|---|---|---|---|---|---|---|
| 5 | 5.05 | 5.05 | 0.0% | 196.0 | 175.0 | -10.7% [-28.7%; 17.7%] | 100.00% / 100.00% | terpenuhi |

## Uji Mann-Whitney U (latensi to-be vs as-is, sampel gabungan)

| Laju | n as-is | n to-be | U | Z | p (dua sisi) | r | Cliff's δ | Pergeseran HL (ms) |
|---|---|---|---|---|---|---|---|---|
| 5 | 101 | 101 | 3280 | 4.38 | < 0.0001 | 0.308 | 0.357 (sedang) | 10.0 |

δ > 0 berarti latensi to-be cenderung lebih tinggi. Signifikansi statistik dengan sampel ribuan dapat muncul untuk selisih yang kecil; keputusan kriteria memakai besar selisih (penurunan/kenaikan), uji ini menunjukkan apakah selisihnya konsisten.

## p95 per ronde (ms)

| Laju | as-is | to-be |
|---|---|---|
| 5 | 196 | 175 |

## Median tahap di Bank B (ms, permintaan berhasil)

| Mode | Laju | n | kunci | ambil | buka DEK | dekripsi | hash | total |
|---|---|---|---|---|---|---|---|---|
| as-is | 5 | 101 | 21.7 | 32.6 | - | 0.7 | 25.4 | 131.1 |
| to-be | 5 | 101 | - | 71.7 | 1.6 | 0.7 | 24.6 | 138.8 |
