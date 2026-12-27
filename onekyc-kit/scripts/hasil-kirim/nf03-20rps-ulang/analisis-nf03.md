# Analisis NF03 — Throughput re-use (as-is vs to-be)

Folder: `nf03-20rps-ulang` · ronde: 3 · durasi per run: 60 s · log akses Gateway: ON

Kriteria (non-inferioritas): penurunan goodput ≤ 10% dan kenaikan p95 ≤ 20% dibanding as-is.

## Ringkasan per laju

| Laju (rps) | Goodput as-is | Goodput to-be | Penurunan | p95 as-is (ms) | p95 to-be (ms) | Kenaikan p95 [CI 95%] | Sukses as-is / to-be | Kriteria |
|---|---|---|---|---|---|---|---|---|
| 20 | 19.90 | 19.96 | -0.3% | 2463.8 | 1130.8 | -54.1% [-57.5%; -43.9%] | 100.00% / 100.00% | terpenuhi |

## Uji Mann-Whitney U (latensi to-be vs as-is, sampel gabungan)

| Laju | n as-is | n to-be | U | Z | p (dua sisi) | r | Cliff's δ | Pergeseran HL (ms) |
|---|---|---|---|---|---|---|---|---|
| 20 | 3582 | 3593 | 6273966 | -1.84 | 0.0663 | 0.022 | -0.025 (dapat diabaikan) | -7.0 |

δ > 0 berarti latensi to-be cenderung lebih tinggi. Signifikansi statistik dengan sampel ribuan dapat muncul untuk selisih yang kecil; keputusan kriteria memakai besar selisih (penurunan/kenaikan), uji ini menunjukkan apakah selisihnya konsisten.

## p95 per ronde (ms)

| Laju | as-is | to-be |
|---|---|---|
| 20 | 541 / 2893.1 / 669 | 778 / 619 / 2290.9 |

## Median tahap di Bank B (ms, permintaan berhasil)

| Mode | Laju | n | kunci | ambil | buka DEK | dekripsi | hash | total |
|---|---|---|---|---|---|---|---|---|
| as-is | 20 | 3582 | 40.1 | 109.6 | - | 0.5 | 44.4 | 383.1 |
| to-be | 20 | 3593 | - | 133.1 | 1.5 | 0.4 | 42.9 | 381.3 |
