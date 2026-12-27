// export-results.js
// -----------------------------------------------------------------------------
// KF-EV-01: ekspor log pengukuran ke CSV + ringkasan statistik per KEY_MODE.
//   node export-results.js [--since "2026-12-03 19:00:00"] [--out hasil]
// Menghasilkan:
//   reuse_stage_log.csv     (Bank B, bank penerima)
//   bundle_access_log.csv   (Bank A, Gateway Home Bank; hanya mode to-be)
//   summary.csv             (n, keberhasilan, mean/median/p95 per tahap per mode)
// -----------------------------------------------------------------------------
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const SINCE = arg("since", "1970-01-01 00:00:00");
const OUT = path.resolve(__dirname, arg("out", "hasil"));
const DB = { host: process.env.DB_HOST || "localhost", user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "" };

function toCsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = v instanceof Date ? v.toISOString() : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

function stats(values) {
  const v = values.filter((x) => x !== null && x !== undefined).map(Number).sort((a, b) => a - b);
  if (!v.length) return { n: 0, mean: "", median: "", p95: "", min: "", max: "" };
  const q = (p) => v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)];
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  return { n: v.length, mean: mean.toFixed(3), median: q(0.5).toFixed(3), p95: q(0.95).toFixed(3), min: v[0].toFixed(3), max: v[v.length - 1].toFixed(3) };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await mysql.createConnection({ ...DB, database: "bankb_portal" });
  const a = await mysql.createConnection({ ...DB, database: "banka_portal" });
  try {
    const [reuse] = await b.execute(`SELECT * FROM reuse_stage_log WHERE created_at >= ? ORDER BY id`, [SINCE]);
    const [access] = await a.execute(`SELECT * FROM bundle_access_log WHERE created_at >= ? ORDER BY id`, [SINCE]);
    fs.writeFileSync(path.join(OUT, "reuse_stage_log.csv"), toCsv(reuse));
    fs.writeFileSync(path.join(OUT, "bundle_access_log.csv"), toCsv(access));

    const summary = [];
    for (const mode of [...new Set(reuse.map((r) => r.key_mode))]) {
      const rows = reuse.filter((r) => r.key_mode === mode);
      const ok = rows.filter((r) => r.ok === 1);
      summary.push({ key_mode: mode, metric: "success_rate", n: rows.length, mean: (ok.length / rows.length).toFixed(4) });
      for (const col of ["t_key_ms", "t_fetch_ms", "t_unwrap_ms", "t_decrypt_ms", "t_hash_ms", "t_total_ms"]) {
        const s = stats(ok.map((r) => r[col]));
        if (s.n) summary.push({ key_mode: mode, metric: col, ...s });
      }
      const errs = {};
      rows.filter((r) => !r.ok).forEach((r) => (errs[r.error_stage] = (errs[r.error_stage] || 0) + 1));
      for (const [stage, n] of Object.entries(errs)) summary.push({ key_mode: mode, metric: `error_${stage}`, n });
    }
    fs.writeFileSync(path.join(OUT, "summary.csv"), toCsv(summary.map((s) => ({ key_mode: "", metric: "", n: "", mean: "", median: "", p95: "", min: "", max: "", ...s }))));
    console.table(summary);
    console.log(`CSV tersimpan di ${OUT}`);
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
