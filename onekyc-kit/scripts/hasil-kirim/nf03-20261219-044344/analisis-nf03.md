# Analisis NF03 — Throughput re-use (as-is vs to-be)

Folder: `nf03-20261219-044344` · ronde: 3 · durasi per run: 60 s · log akses Gateway: ON

Kriteria (non-inferioritas): penurunan goodput ≤ 10% dan kenaikan p95 ≤ 20% dibanding as-is.

## Ringkasan per laju

| Laju (rps) | Goodput as-is | Goodput to-be | Penurunan | p95 as-is (ms) | p95 to-be (ms) | Kenaikan p95 [CI 95%] | Sukses as-is / to-be | Kriteria |
|---|---|---|---|---|---|---|---|---|
| 5 | 5.01 | 5.01 | 0.0% | 133.0 | 155.0 | 16.5% [14.0%; 19.4%] | 100.00% / 100.00% | terpenuhi |
| 10 | 10.01 | 10.01 | 0.0% | 144.0 | 199.0 | 38.2% [35.4%; 42.0%] | 100.00% / 100.00% | TIDAK |
| 20 | 19.76 | 20.00 | -1.2% | 3935.0 | 861.1 | -78.1% [-79.2%; -76.3%] | 100.00% / 100.00% | terpenuhi |

## Uji Mann-Whitney U (latensi to-be vs as-is, sampel gabungan)

| Laju | n as-is | n to-be | U | Z | p (dua sisi) | r | Cliff's δ | Pergeseran HL (ms) |
|---|---|---|---|---|---|---|---|---|
| 5 | 901 | 901 | 31977 | 33.87 | < 0.0001 | 0.798 | 0.921 (besar) | 19.0 |
| 10 | 1802 | 1802 | 288381 | 42.76 | < 0.0001 | 0.712 | 0.822 (besar) | 29.0 |
| 20 | 3556 | 3600 | 3093128 | -37.85 | < 0.0001 | 0.447 | -0.517 (besar) | -193.0 |

δ > 0 berarti latensi to-be cenderung lebih tinggi. Signifikansi statistik dengan sampel ribuan dapat muncul untuk selisih yang kecil; keputusan kriteria memakai besar selisih (penurunan/kenaikan), uji ini menunjukkan apakah selisihnya konsisten.

## p95 per ronde (ms)

| Laju | as-is | to-be |
|---|---|---|
| 5 | 135 / 133 / 127 | 156 / 148.1 / 152 |
| 10 | 148 / 132 / 140 | 199 / 195 / 204 |
| 20 | 4128 / 759 / 879 | 1580.3 / 732.2 / 627 |

## Median tahap di Bank B (ms, permintaan berhasil)

| Mode | Laju | n | kunci | ambil | buka DEK | dekripsi | hash | total |
|---|---|---|---|---|---|---|---|---|
| as-is | 5 | 901 | 21.5 | 32.6 | - | 0.6 | 25.9 | 116.8 |
| to-be | 5 | 901 | - | 70.8 | 1.6 | 0.5 | 25.1 | 135.0 |
| as-is | 10 | 1802 | 21.5 | 32.1 | - | 0.5 | 26.6 | 119.6 |
| to-be | 10 | 1802 | - | 73.9 | 1.6 | 0.4 | 25.1 | 136.9 |
| as-is | 20 | 3556 | 43.4 | 138.1 | - | 0.6 | 62.2 | 503.9 |
| to-be | 20 | 3600 | - | 128.7 | 1.5 | 0.5 | 43.1 | 371.9 |

## Uji kapasitas (metrik pendukung)

Laju lolos bila sukses ≥ 99%, goodput ≥ 95% laju yang ditawarkan, dan iterasi yang dibuang ≤ 5%.

| Mode | Laju | Sukses | Goodput | Goodput/laju | Dropped | p95 (ms) | Lolos |
|---|---|---|---|---|---|---|---|
| as-is | 5 | 100.00% | 5.00 | 100.0% | 0.0% | 135.0 | ya |
| as-is | 10 | 100.00% | 10.02 | 100.2% | 0.0% | 138.0 | ya |
| as-is | 20 | 100.00% | 19.90 | 99.5% | 0.5% | 1561.0 | ya |
| as-is | 30 | 100.00% | 24.47 | 81.6% | 18.5% | 17190.3 | tidak |
| to-be | 5 | 100.00% | 5.02 | 100.3% | 0.0% | 155.0 | ya |
| to-be | 10 | 100.00% | 10.02 | 100.2% | 0.0% | 199.0 | ya |
| to-be | 20 | 100.00% | 20.02 | 100.1% | 0.0% | 1313.0 | ya |
| to-be | 30 | 100.00% | 24.10 | 80.3% | 19.7% | 18555.8 | tidak |

- as-is: kapasitas 20 rps, goodput maksimum 24.47 rps.
- to-be: kapasitas 20 rps, goodput maksimum 24.10 rps.
