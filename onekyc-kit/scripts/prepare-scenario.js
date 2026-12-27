// prepare-scenario.js
// -----------------------------------------------------------------------------
// Menyiapkan satu nasabah uji dari awal sampai siap di-reuse, lalu membuat N
// permohonan re-use berstatus 'paid' di Bank B untuk uji beban.
//
// Jalankan SETELAH backend Bank A (4000), Gateway A (4100), Bank B (5000) dan
// Customer Portal (3002) berjalan dalam KEY_MODE yang ingin diuji.
// (Skrip run-*.js menyiapkan datanya sendiri; skrip ini untuk uji manual.)
//
//   node prepare-scenario.js --client 19 --rows 300            # siapkan semua
//   node prepare-scenario.js --client 19 --rows 300 --skip-onboard   # hanya baris baru
//   node prepare-scenario.js --client 19 --reset               # kembalikan baris ke 'paid'
//   node prepare-scenario.js --client 19 --purge               # hapus baris uji client ini
//   node prepare-scenario.js --client 21 --rows 5 --no-pay     # Bank B TIDAK membayar (uji SK-NFR-08)
//   ... --csv nama.csv                                         # nama berkas daftar request_id
//   ... --expect-mode central|per_recipient                    # gagal bila mode onboarding berbeda
//   ... --batch 1000                                           # ukuran batch INSERT (default 1000)
//   node prepare-scenario.js --client 19 --check               # cek mode onboarding client
//
// Gunakan client berbeda per mode (mis. 19 untuk central, 20 untuk per_recipient)
// karena format bundle yang disimpan Home Bank berbeda antar mode.
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const { arg, flag, num, connectAll, SCRIPTS_DIR } = require("./lib/common");
const S = require("./lib/scenario");

const CLIENT = num("client", 19);
const ROWS = num("rows", 100);
const DOC_KB = num("doc-kb", 150);

async function main() {
  const db = await connectAll();
  try {
    if (flag("reset")) {
      console.log(`${await S.resetRows(db, CLIENT)} baris dikembalikan ke 'paid'.`);
      return;
    }
    if (flag("purge")) {
      console.log(`${await S.purgeRows(db, CLIENT)} baris uji client ${CLIENT} dihapus.`);
      return;
    }
    if (flag("check")) {
      const mode = await S.detectOnboardMode(db, CLIENT);
      console.log(`Client ${CLIENT}: ${mode ? `siap di-reuse dalam mode ${mode}` : "TIDAK punya kunci di Customer Portal maupun amplop di Home Bank"}`);
      return;
    }
    if (!flag("skip-onboard")) {
      const r = await S.onboard(db, { client: CLIENT, docKb: DOC_KB, pay: !flag("no-pay"), expectMode: arg("expect-mode") });
      console.log(`Client ${CLIENT} di-onboard dalam mode: ${r.mode}`);
      if (flag("no-pay")) console.log("Pay dilewati (--no-pay): Bank B bukan peserta on-chain untuk client ini.");
    }
    const t0 = Date.now();
    const ids = await S.createPaidRows(db, CLIENT, ROWS, { batch: num("batch", 1000) });
    const out = path.resolve(SCRIPTS_DIR, arg("csv", `reuse-ids-client${CLIENT}.csv`));
    fs.writeFileSync(out, S.idsCsv(ids));
    console.log(`${ROWS} baris 'paid' dibuat dalam ${((Date.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
  } finally {
    await db.end();
  }
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
