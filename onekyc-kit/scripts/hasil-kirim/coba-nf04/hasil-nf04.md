# Hasil NF04 — Reliability (soak 90 s, 5 rps, dengan gangguan)

Kriteria: keberhasilan ≥ 99%; MTTR ≤ 60 s (proses dimatikan paksa, dinyalakan ulang setelah 5 s). Sumber: reuse_stage_log (Bank B).

| Mode | Permintaan | Berhasil | Keberhasilan | Kegagalan per tahap | MTTR (s) | Kriteria |
|---|---|---|---|---|---|---|
| as-is | 450 | 422 | 93.78% | key: 28 | 5.7 | terpenuhi |
| to-be | 451 | 451 | 100.00% | - | tidak terdampak | terpenuhi |

## Rincian gangguan

| Mode | Layanan | Mati | Hidup lagi | Start (s) | Terdampak | Gagal | Waktu pulih (s) | Pulih setelah hidup (s) |
|---|---|---|---|---|---|---|---|---|
| as-is | Customer Portal | 01:53:52.551 | 01:53:58.199 | 0.6 | ya | 28 | 5.7 | 0.2 |
| to-be | Customer Portal | 01:55:38.376 | 01:55:44.025 | 0.6 | tidak | 0 | - | - |

Deret per menit tersedia di runs/*.per-menit.csv untuk grafik.
