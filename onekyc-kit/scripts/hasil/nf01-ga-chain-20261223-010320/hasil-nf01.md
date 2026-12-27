# Hasil NF01 — Availability re-use saat komponen tidak tersedia

Laju 5 rps; fase 60/120/60 s; kriteria: keberhasilan selama gangguan ≥ 99%. Sumber: reuse_stage_log (Bank B).

| Sasaran | Ronde | Mode | Sebelum | Selama gangguan | Sesudah | Kegagalan per tahap | Pulih setelah komponen tersedia (s) | Kriteria |
|---|---|---|---|---|---|---|---|---|
| Gateway Bank A | 1 | as-is | 100.00% (297/297) | 0.17% (1/604) | 100.00% (299/299) | fetch: 603 | 0.3 | TIDAK |
| Gateway Bank A | 1 | to-be | 100.00% (299/299) | 0.00% (0/603) | 100.00% (299/299) | fetch: 603 | 0.2 | TIDAK |
| Akses blockchain (RPC) | 1 | as-is | 100.00% (299/299) | 0.00% (0/600) | 100.00% (300/300) | key: 600 | 0.3 | TIDAK |
| Akses blockchain (RPC) | 1 | to-be | 100.00% (299/299) | 0.00% (0/601) | 100.00% (301/301) | fetch: 601 | 0.4 | TIDAK |

Deret per detik tersedia di runs/*.per-detik.csv untuk grafik.
