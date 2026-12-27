# Hasil NF01 — Availability re-use saat Customer Portal tidak tersedia

Laju 5 rps; fase 60/120/60 s; kriteria: keberhasilan selama gangguan ≥ 99%. Sumber: reuse_stage_log (Bank B).

| Ronde | Mode | Sebelum | Selama gangguan | Sesudah | Kegagalan per tahap | Pulih setelah layanan hidup (s) | Kriteria |
|---|---|---|---|---|---|---|---|
| 1 | as-is | 100.00% (299/299) | 0.17% (1/603) | 100.00% (299/299) | key: 602 | 0.1 | TIDAK |
| 1 | to-be | 100.00% (299/299) | 100.00% (603/603) | 100.00% (298/298) | - | tidak terdampak | terpenuhi |

## Onboarding nasabah baru ketika Customer Portal mati

| Mode | Peringatan send-to-chain | Bundle tersimpan | Re-use setelah CP hidup |
|---|---|---|---|
| as-is | tidak | TIDAK | 0/5 (key: 5) |
| to-be | tidak | ya (amplop di Home Bank) | 5/5 |

Deret per detik tersedia di runs/*.per-detik.csv untuk grafik.
