# Uji simulasi skrip evaluasi

`run-sim.sh` menjalankan `prepare-scenario.js` dan semua `run-*.js` terhadap layanan, basis data, RPC, dan k6 **tiruan**. Tujuannya memeriksa orkestrasi, penjadwalan gangguan, pembacaan log, dan analisis.

Uji ini **tidak** mengukur perilaku backend One KYC yang sebenarnya. Hasil angka di sini tidak boleh dipakai di laporan.

```bash
bash tests/eval-sim/run-sim.sh                 # semua (sekitar 5 menit)
STEPS="nf01 nf02" bash tests/eval-sim/run-sim.sh
```

Dibutuhkan Node 18+ dan `node_modules` yang berisi `dotenv` dan `ethers`. Secara bawaan diambil dari `tests/.work/repos/TA-Bank-B-Portal-BE-main/node_modules`, yang dibuat oleh `run_all.sh`.
