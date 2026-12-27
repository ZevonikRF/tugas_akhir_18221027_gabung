// analyze-results.js — analisis NF03 (dipanggil otomatis oleh run-load.js)
// -----------------------------------------------------------------------------
//   node analyze-results.js --dir hasil/nf03-20261219-1400
//   node analyze-results.js --dir ... --max-drop 0.10 --max-p95-increase 0.20 --boot 2000
//
// Membaca runs.json + berkas per run, lalu menulis:
//   nf03-per-run.csv       satu baris per run (ronde x mode x laju)
//   nf03-perbandingan.csv  to-be vs as-is per laju + keputusan kriteria
//   nf03-tahap.csv         median/p95 tiap tahap (reuse_stage_log) per mode x laju
//   nf03-kapasitas.csv     hasil uji kapasitas (bila dijalankan)
//   analisis-nf03.md/json  ringkasan yang siap dikutip ke bab evaluasi
//
// Definisi:
//   goodput (achieved rps) = permintaan berhasil / durasi run
//   latensi                = client_e2e_ms (sisi klien, hanya yang berhasil)
//   penurunan throughput   = 1 - mean_goodput(to-be) / mean_goodput(as-is)
//   kenaikan p95           = p95(to-be) / p95(as-is) - 1, sampel gabungan 3 ronde
//   Mann-Whitney U         = to-be vs as-is pada sampel latensi gabungan
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const { arg, num, toCsv, writeJson, parseCsv, MODE_LABEL } = require("./lib/common");
const St = require("./lib/stats");
const { readK6Samples } = require("./lib/k6");
const { STAGE_COLS } = require("./lib/logs");

const f = (x, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? "-" : Number(x).toFixed(d));
const pct = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? "-" : `${(x * 100).toFixed(d)}%`);
const pfmt = (p) => (p === null || p === undefined ? "-" : p < 1e-4 ? "< 0.0001" : p.toFixed(4));

function analyzeLoadDir(dir, o = {}) {
  const maxDrop = o.maxDrop ?? num("max-drop", 0.1);
  const maxInc = o.maxInc ?? num("max-p95-increase", 0.2);
  const B = o.B ?? num("boot", 2000);
  const index = JSON.parse(fs.readFileSync(path.join(dir, "runs.json"), "utf8"));
  const runsDir = path.join(dir, "runs");
  const runs = index.runs.filter((r) => !r.warmup);

  // ---------- per run ----------
  const perRun = [];
  const samples = {}; // `${mode}|${rate}` -> latensi gabungan
  const stageRows = {}; // `${mode}|${rate}` -> baris server ok
  for (const r of runs) {
    let lat = [];
    if (r.files.k6_csv && fs.existsSync(path.join(runsDir, r.files.k6_csv))) lat = readK6Samples(path.join(runsDir, r.files.k6_csv)).lat;
    const d = St.describe(lat);
    const key = `${r.mode}|${r.rate}`;
    (samples[key] = samples[key] || []).push(...lat);
    const sf = path.join(runsDir, r.files.server);
    const srv = fs.existsSync(sf) ? parseCsv(fs.readFileSync(sf, "utf8")) : [];
    (stageRows[key] = stageRows[key] || []).push(...srv.filter((x) => x.ok === "true" || x.ok === "1"));
    perRun.push({
      round: r.round, mode: r.mode, label: MODE_LABEL[r.mode], rate: r.rate, duration_s: r.duration_s,
      requests: r.summary.passes + r.summary.fails, ok: r.summary.passes, failed: r.summary.fails,
      dropped: r.summary.dropped, success_rate: r.summary.success_rate,
      achieved_rps: r.summary.achieved_rps, achieved_ratio: r.summary.achieved_rps / r.rate,
      p50_ms: d.p50, p95_ms: lat.length ? d.p95 : r.summary.k6_p95_ms, p99_ms: d.p99,
      server_rows: r.server_rows,
    });
  }

  // ---------- perbandingan per laju ----------
  const rates = [...new Set(runs.map((r) => r.rate))].sort((a, b) => a - b);
  const modes = [...new Set(runs.map((r) => r.mode))];
  const cmp = [];
  for (const rate of rates) {
    const g = (mode) => perRun.filter((x) => x.mode === mode && x.rate === rate);
    const row = { rate };
    for (const mode of modes) {
      const rr = g(mode);
      const lat = samples[`${mode}|${rate}`] || [];
      const d = St.describe(lat);
      const p = mode === "central" ? "asis" : "tobe";
      row[`${p}_rounds`] = rr.length;
      row[`${p}_success_rate`] = St.mean(rr.map((x) => x.success_rate));
      row[`${p}_goodput_mean`] = St.mean(rr.map((x) => x.achieved_rps));
      row[`${p}_goodput_sd`] = rr.length > 1 ? St.sd(rr.map((x) => x.achieved_rps)) : null;
      row[`${p}_n_lat`] = d.n;
      row[`${p}_p50_ms`] = d.p50;
      row[`${p}_p95_ms`] = d.p95;
      row[`${p}_p95_per_round`] = rr.map((x) => +f(x.p95_ms, 1)).join(" / ");
    }
    if (modes.includes("central") && modes.includes("per_recipient")) {
      const x = samples[`per_recipient|${rate}`] || [], y = samples[`central|${rate}`] || [];
      row.throughput_drop = 1 - row.tobe_goodput_mean / row.asis_goodput_mean;
      row.p95_increase = row.tobe_p95_ms / row.asis_p95_ms - 1;
      const boot = St.bootstrapRatio(x, y, undefined, { B });
      row.p95_ratio_ci_lo = boot ? boot.lo : null;
      row.p95_ratio_ci_hi = boot ? boot.hi : null;
      const mw = St.mannWhitney(x, y);
      if (mw) {
        row.mw_U = mw.U; row.mw_z = mw.z; row.mw_p = mw.p_two_sided;
        row.effect_r = mw.r; row.cliffs_delta = mw.cliffs_delta; row.effect_label = St.cliffLabel(mw.cliffs_delta);
        row.hl_shift_ms = St.hodgesLehmann(x, y);
      }
      row.pass_throughput = row.throughput_drop <= maxDrop;
      row.pass_p95_point = row.p95_increase <= maxInc;
      row.pass_p95_ci = row.p95_ratio_ci_hi !== null ? row.p95_ratio_ci_hi <= 1 + maxInc : null;
      row.pass = row.pass_throughput && row.pass_p95_point;
    }
    cmp.push(row);
  }

  // ---------- tahap (server) ----------
  const stages = [];
  for (const rate of rates) for (const mode of modes) {
    const rows = stageRows[`${mode}|${rate}`] || [];
    const st = { mode, label: MODE_LABEL[mode], rate, n: rows.length };
    for (const c of STAGE_COLS) {
      const v = rows.map((x) => x[c]).filter((x) => x !== "" && x !== undefined && x !== null).map(Number);
      st[`${c}_p50`] = v.length ? St.quantile(v, 0.5) : null;
      st[`${c}_p95`] = v.length ? St.quantile(v, 0.95) : null;
    }
    stages.push(st);
  }

  // ---------- kapasitas ----------
  const cap = (index.capacity || []).map((r) => ({
    mode: r.mode, label: MODE_LABEL[r.mode], rate: r.rate,
    success_rate: r.summary.success_rate, achieved_rps: r.summary.achieved_rps,
    achieved_ratio: r.summary.achieved_rps / r.rate, dropped_ratio: r.summary.dropped_ratio,
    p95_ms: r.summary.k6_p95_ms, pass: r.pass,
  }));
  const capByMode = {};
  for (const m of modes) {
    const rr = cap.filter((x) => x.mode === m);
    if (!rr.length) continue;
    const passed = rr.filter((x) => x.pass);
    capByMode[m] = {
      capacity_rps: passed.length ? Math.max(...passed.map((x) => x.rate)) : null,
      max_goodput_rps: Math.max(...rr.map((x) => x.achieved_rps)),
      limit_reached: rr.some((x) => !x.pass),
    };
  }

  // ---------- tulis ----------
  fs.writeFileSync(path.join(dir, "nf03-per-run.csv"), toCsv(perRun));
  fs.writeFileSync(path.join(dir, "nf03-perbandingan.csv"), toCsv(cmp));
  fs.writeFileSync(path.join(dir, "nf03-tahap.csv"), toCsv(stages));
  if (cap.length) fs.writeFileSync(path.join(dir, "nf03-kapasitas.csv"), toCsv(cap));
  const result = { meta: index.meta, criteria: { max_throughput_drop: maxDrop, max_p95_increase: maxInc, bootstrap_B: B }, comparison: cmp, per_run: perRun, stages, capacity: cap, capacity_by_mode: capByMode };
  writeJson(path.join(dir, "analisis-nf03.json"), result);

  const md = [];
  md.push(`# Analisis NF03 — Throughput re-use (as-is vs to-be)`, "");
  md.push(`Folder: \`${path.basename(dir)}\` · ronde: ${index.meta.rounds} · durasi per run: ${index.meta.duration_s} s · log akses Gateway: ${index.meta.access_log}`, "");
  md.push(`Kriteria (non-inferioritas): penurunan goodput ≤ ${pct(maxDrop, 0)} dan kenaikan p95 ≤ ${pct(maxInc, 0)} dibanding as-is.`, "");
  if (cmp.length && "throughput_drop" in cmp[0]) {
    md.push(`## Ringkasan per laju`, "");
    md.push(`| Laju (rps) | Goodput as-is | Goodput to-be | Penurunan | p95 as-is (ms) | p95 to-be (ms) | Kenaikan p95 [CI 95%] | Sukses as-is / to-be | Kriteria |`);
    md.push(`|---|---|---|---|---|---|---|---|---|`);
    for (const r of cmp) {
      md.push(`| ${r.rate} | ${f(r.asis_goodput_mean)} | ${f(r.tobe_goodput_mean)} | ${pct(r.throughput_drop)} | ${f(r.asis_p95_ms, 1)} | ${f(r.tobe_p95_ms, 1)} | ${pct(r.p95_increase)} [${pct(r.p95_ratio_ci_lo - 1)}; ${pct(r.p95_ratio_ci_hi - 1)}] | ${pct(r.asis_success_rate, 2)} / ${pct(r.tobe_success_rate, 2)} | ${r.pass ? "terpenuhi" : "TIDAK"}${r.pass && r.pass_p95_ci === false ? " (CI melewati batas)" : ""} |`);
    }
    md.push("", `## Uji Mann-Whitney U (latensi to-be vs as-is, sampel gabungan)`, "");
    md.push(`| Laju | n as-is | n to-be | U | Z | p (dua sisi) | r | Cliff's δ | Pergeseran HL (ms) |`);
    md.push(`|---|---|---|---|---|---|---|---|---|`);
    for (const r of cmp) md.push(`| ${r.rate} | ${r.asis_n_lat} | ${r.tobe_n_lat} | ${f(r.mw_U, 0)} | ${f(r.mw_z, 2)} | ${pfmt(r.mw_p)} | ${f(r.effect_r, 3)} | ${f(r.cliffs_delta, 3)} (${r.effect_label || "-"}) | ${f(r.hl_shift_ms, 1)} |`);
    md.push("", `δ > 0 berarti latensi to-be cenderung lebih tinggi. Signifikansi statistik dengan sampel ribuan dapat muncul untuk selisih yang kecil; keputusan kriteria memakai besar selisih (penurunan/kenaikan), uji ini menunjukkan apakah selisihnya konsisten.`, "");
  }
  md.push(`## p95 per ronde (ms)`, "");
  md.push(`| Laju | ${modes.map((m) => MODE_LABEL[m]).join(" | ")} |`, `|---|${modes.map(() => "---").join("|")}|`);
  for (const r of cmp) md.push(`| ${r.rate} | ${modes.map((m) => r[`${m === "central" ? "asis" : "tobe"}_p95_per_round`]).join(" | ")} |`);
  md.push("", `## Median tahap di Bank B (ms, permintaan berhasil)`, "");
  md.push(`| Mode | Laju | n | kunci | ambil | buka DEK | dekripsi | hash | total |`, `|---|---|---|---|---|---|---|---|---|`);
  for (const s of stages) md.push(`| ${s.label} | ${s.rate} | ${s.n} | ${STAGE_COLS.map((c) => f(s[`${c}_p50`], 1)).join(" | ")} |`);
  if (cap.length) {
    md.push("", `## Uji kapasitas (metrik pendukung)`, "");
    const cr = index.meta.cap_rules || {};
    md.push(`Laju lolos bila sukses ≥ ${pct(cr.min_success, 0)}, goodput ≥ ${pct(cr.min_achieved_ratio, 0)} laju yang ditawarkan, dan iterasi yang dibuang ≤ ${pct(cr.max_dropped, 0)}.`, "");
    md.push(`| Mode | Laju | Sukses | Goodput | Goodput/laju | Dropped | p95 (ms) | Lolos |`, `|---|---|---|---|---|---|---|---|`);
    for (const c of cap) md.push(`| ${c.label} | ${c.rate} | ${pct(c.success_rate, 2)} | ${f(c.achieved_rps)} | ${pct(c.achieved_ratio)} | ${pct(c.dropped_ratio)} | ${f(c.p95_ms, 1)} | ${c.pass ? "ya" : "tidak"} |`);
    md.push("");
    for (const [m, v] of Object.entries(capByMode)) {
      md.push(`- ${MODE_LABEL[m]}: kapasitas ${v.capacity_rps ?? "< laju terendah"} rps${v.limit_reached ? "" : " (batas belum tercapai pada laju tertinggi yang diuji)"}, goodput maksimum ${f(v.max_goodput_rps)} rps.`);
    }
  }
  const mdFile = path.join(dir, "analisis-nf03.md");
  fs.writeFileSync(mdFile, md.join("\n") + "\n");
  return { markdown: mdFile, result };
}

module.exports = { analyzeLoadDir };

if (require.main === module) {
  const dir = arg("dir");
  if (!dir) { console.error("Pakai: node analyze-results.js --dir <folder hasil run-load>"); process.exit(1); }
  const { markdown } = analyzeLoadDir(path.resolve(dir));
  console.log(fs.readFileSync(markdown, "utf8"));
}
