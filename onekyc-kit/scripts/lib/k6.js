// lib/k6.js
// -----------------------------------------------------------------------------
// Menjalankan loadtest-reuse.k6.js sebagai proses anak dan membaca hasilnya.
//   - ringkasan: handleSummary di skrip k6 menulis JSON ke SUMMARY_JSON
//   - per permintaan (opsional): --out csv=<berkas>, dipakai untuk p95 dan uji
//     Mann-Whitney dengan sampel yang sama di kedua mode
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { CFG, SCRIPTS_DIR, parseCsv } = require("./common");

const K6_SCRIPT = path.join(SCRIPTS_DIR, "loadtest-reuse.k6.js");

function k6Version() {
  try {
    return execFileSync(CFG.k6, ["version"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  } catch (e) {
    throw new Error(`k6 tidak dapat dijalankan (${CFG.k6}). Pasang k6 atau isi K6_BIN di scripts/.env. ${e.message}`);
  }
}

/**
 * @param {object} o
 * @param {string} o.idsFile   CSV request_id
 * @param {string} o.mode
 * @param {number} o.rate      permintaan per detik (constant-arrival-rate)
 * @param {number} o.durationS durasi (detik)
 * @param {string} o.dir       folder keluaran run ini
 * @param {string} o.name      nama dasar berkas
 * @param {boolean} [o.csv]    simpan metrik per permintaan
 * @param {number} [o.vus] [o.maxVus]
 * @param {function} [o.onStart] dipanggil saat k6 mulai (untuk penjadwal gangguan)
 */
function runK6({ idsFile, mode, rate, durationS, dir, name, csv = false, vus, maxVus, onStart }) {
  const summaryFile = path.join(dir, `${name}.summary.json`);
  const csvFile = path.join(dir, `${name}.k6.csv`);
  const stdoutFile = path.join(dir, `${name}.k6.log`);
  const args = ["run", "--quiet"];
  if (csv) args.push("--out", `csv=${csvFile.split(path.sep).join("/")}`);
  args.push(K6_SCRIPT);
  // k6 membuka IDS relatif terhadap folder skrip k6; pakai garis miring maju
  // agar aman di Windows.
  const fwd = (p) => p.split(path.sep).join("/");
  const rel = path.relative(SCRIPTS_DIR, path.resolve(idsFile));
  const env = {
    ...process.env,
    IDS: fwd(rel.startsWith("..") || path.isAbsolute(rel) ? path.resolve(idsFile) : rel),
    MODE: mode,
    RATE: String(rate),
    DURATION: `${Math.round(durationS)}s`,
    BANK_B_URL: CFG.bankB,
    SUMMARY_JSON: fwd(summaryFile),
    VUS: String(vus || Math.max(20, Math.ceil(rate * 2))),
    MAX_VUS: String(maxVus || Math.max(100, Math.ceil(rate * 20))),
  };
  return new Promise((resolve, reject) => {
    const out = fs.openSync(stdoutFile, "w");
    const t0 = Date.now();
    const child = spawn(CFG.k6, args, { cwd: SCRIPTS_DIR, env, stdio: ["ignore", out, out], windowsHide: true });
    fs.closeSync(out);
    child.once("error", (e) => reject(new Error(`k6 gagal dijalankan: ${e.message}`)));
    if (onStart) child.once("spawn", () => onStart(t0));
    child.once("exit", (code) => {
      const t1 = Date.now();
      // k6 keluar dengan kode != 0 bila ada threshold gagal; skrip ini tidak
      // memakai threshold, jadi kode != 0 berarti galat sungguhan.
      if (!fs.existsSync(summaryFile)) {
        const tail = fs.existsSync(stdoutFile) ? fs.readFileSync(stdoutFile, "utf8").split(/\r?\n/).slice(-20).join("\n") : "";
        return reject(new Error(`k6 selesai (kode ${code}) tanpa ringkasan. Log ${stdoutFile}:\n${tail}`));
      }
      const summary = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
      resolve({ code, t0, t1, summaryFile, csvFile: csv ? csvFile : null, stdoutFile, summary: digestSummary(summary, rate, durationS) });
    });
  });
}

// Angka utama dari ringkasan k6 (format handleSummary: metrics.<m>.values).
function digestSummary(data, rate, durationS) {
  const m = (data && data.metrics) || {};
  const v = (k) => (m[k] && m[k].values) || {};
  const succ = v("reuse_success");
  const passes = succ.passes || 0, fails = succ.fails || 0;
  const iters = v("iterations").count || passes + fails;
  const dropped = v("dropped_iterations").count || 0;
  const e2e = v("client_e2e_ms");
  return {
    offered_rps: rate,
    duration_s: durationS,
    iterations: iters,
    dropped,
    passes,
    fails,
    success_rate: passes + fails ? passes / (passes + fails) : 0,
    achieved_rps: passes / durationS, // goodput: permintaan berhasil per detik
    completed_rps: (passes + fails) / durationS,
    dropped_ratio: iters + dropped ? dropped / (iters + dropped) : 0,
    k6_p95_ms: e2e["p(95)"] ?? null,
    k6_p99_ms: e2e["p(99)"] ?? null,
    k6_med_ms: e2e.med ?? null,
    max_vus: v("vus_max").max ?? v("vus_max").value ?? null,
    test_run_ms: data && data.state ? data.state.testRunDurationMs : null,
  };
}

// Sampel per permintaan dari CSV k6: latensi (berhasil saja) dan status per waktu.
function readK6Samples(csvFile) {
  const rows = parseCsv(fs.readFileSync(csvFile, "utf8"));
  const lat = [];
  const outcomes = []; // {t, ok}
  for (const r of rows) {
    if (r.metric_name === "client_e2e_ms") lat.push(Number(r.metric_value));
    else if (r.metric_name === "reuse_success") outcomes.push({ t: Number(r.timestamp), ok: Number(r.metric_value) === 1 });
  }
  return { lat, outcomes };
}

module.exports = { runK6, readK6Samples, k6Version, digestSummary, K6_SCRIPT };
