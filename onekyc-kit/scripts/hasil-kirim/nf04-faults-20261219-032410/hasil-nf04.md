# Hasil NF04 — Reliability (soak 30 menit, 10 rps, dengan gangguan)

Kriteria: keberhasilan ≥ 99%; MTTR ≤ 60 s (proses dimatikan paksa, dinyalakan ulang setelah 5 s). Sumber: reuse_stage_log (Bank B).

| Mode | Permintaan | Berhasil | Keberhasilan | Kegagalan per tahap | MTTR (s) | Kriteria |
|---|---|---|---|---|---|---|
| as-is | 18001 | 17889 | 99.38% | key: 56, fetch: 56 | 5.7 | terpenuhi |
| to-be | 18001 | 17946 | 99.69% | fetch: 55 | 5.7 | terpenuhi |

## Rincian gangguan

| Mode | Layanan | Mati | Hidup lagi | Start (s) | Terdampak | Gagal | Waktu pulih (s) | Pulih setelah hidup (s) |
|---|---|---|---|---|---|---|---|---|
| as-is | Customer Portal | 03:34:25.599 | 03:34:31.237 | 0.6 | ya | 55 | 5.7 | 0.1 |
| as-is | Gateway Bank A | 03:44:25.653 | 03:44:31.294 | 0.6 | ya | 56 | 5.7 | 0.1 |
| to-be | Customer Portal | 04:04:42.505 | 04:04:48.134 | 0.6 | tidak | 0 | - | - |
| to-be | Gateway Bank A | 04:14:42.543 | 04:14:48.022 | 0.5 | ya | 55 | 5.7 | 0.2 |

Deret per menit tersedia di runs/*.per-menit.csv untuk grafik.
