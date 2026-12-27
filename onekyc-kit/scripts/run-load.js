// run-load.js — NF03 Throughput (SK-NFR-03)
// -----------------------------------------------------------------------------
// Uji beban re-use as-is vs to-be secara otomatis:
//   - layanan dinyalakan ulang per mode (KEY_MODE lewat variabel lingkungan)
//   - R ronde, urutan mode bergantian (ABBA) supaya efek urutan/pemanasan seimbang
//   - per ronde & mode: pemanasan, lalu setiap laju (--rates) selama --duration
//   - hasil k6 (ringkasan + sampel per permintaan) dan reuse_stage_log per run
//   - analisis otomatis (analyze-results.js): goodput, p95, degradasi vs as-is,
//     Mann-Whitney U, ukuran efek, CI bootstrap rasio p95
//
//   node run-load.js                                   # 3 ronde x 5/10/20 rps x 60 s
//   node run-load.js --rounds 3 --rates 5,10,20 --duration 60s
//   node run-load.js --capacity                        # + uji kapasitas (metrik pendukung)
//   node run-load.js --capacity-only --cap-rates 10,20,30,40,60,80
//   node run-load.js --access-log off --out hasil/nf03-logoff   # uji sensitivitas
//
// Opsi umum: --modes central,per_recipient  --root C:\onekyc  --kill-existing
//            --external (layanan dijalankan sendiri; satu mode per jalankan)
// -----------------------------------------------------------------------------
const path = require("path");
const fs = require("fs");
const { arg, flag, num, list, parseDuration, parseModes, outDir, log, sleep } = require("./lib/common");
const R = require("./lib/runner");
const { runK6 } = require("./lib/k6");
const { analyzeLoadDir } = require("./analyze-results");

const MODES = parseModes(arg("modes"));
const RATES = list(arg("rates", "5,10,20")).map(Number);
const DURATION = parseDuration(arg("duration", "60s"));
const ROUNDS = num("rounds", 3);
const WARMUP = parseDuration(arg("warmup", "20s"));
const COOLDOWN = parseDuration(arg("cooldown", "10s"));
const CAPACITY = flag("capacity") || flag("capacity-only");
const CAP_ONLY = flag("capacity-only");
const CAP_RATES = list(arg("cap-rates", "5,10,20,30,40,60,80,100")).map(Number);
const CAP_DURATION = parseDuration(arg("cap-duration", "60s"));
// Batas kapasitas: laju tertinggi yang masih memenuhi ketiga syarat ini
const CAP_MIN_SUCCESS = num("cap-min-success", 0.99);
const CAP_MIN_ACHIEVED = num("cap-min-achieved", 0.95); // goodput / laju yang ditawarkan
const CAP_MAX_DROPPED = num("cap-max-dropped", 0.05);

async function runOne(db, { mode, client, rate, durationS, dir, name, csv, meta }) {
  const idsFile = await R.makeRows(db, client, R.rowsFor(rate, durationS), dir, name);
  log(`k6 ${name}: ${rate} rps x ${durationS} s`);
  const res = await runK6({ idsFile, mode, rate, durationS, dir, name, csv });
  const server = await R.saveServerLogs(db, { client, fromMs: res.t0, toMs: res.t1, dir, name });
  const s = res.summary;
  log(`  berhasil ${s.passes}/${s.passes + s.fails} (${(s.success_rate * 100).toFixed(2)}%), goodput ${s.achieved_rps.toFixed(2)} rps, p95 ${s.k6_p95_ms ? s.k6_p95_ms.toFixed(1) : "-"} ms, dropped ${s.dropped}`);
  return {
    ...meta, mode, client, rate, duration_s: durationS, name,
    t0: res.t0, t1: res.t1,
    summary: s,
    server_rows: server.rows.length,
    files: {
      ids: path.basename(idsFile),
      summary: path.basename(res.summaryFile),
      k6_csv: res.csvFile ? path.basename(res.csvFile) : null,
      server: `${name}.server.csv`,
    },
  };
}

async function main() {
  const opts = R.commonOpts();
  R.checkExternalModes(opts, MODES);
  const OUT = outDir("nf03");
  const runsDir = path.join(OUT, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const { db, info } = await R.preflight();
  const index = {
    meta: R.header("NF03", {
      ...info, modes: MODES, rates: RATES, duration_s: DURATION, rounds: ROUNDS, warmup_s: WARMUP,
      access_log: opts.accessLog ? "ON" : "OFF", capacity: CAPACITY,
      cap_rates: CAP_RATES, cap_duration_s: CAP_DURATION,
      cap_rules: { min_success: CAP_MIN_SUCCESS, min_achieved_ratio: CAP_MIN_ACHIEVED, max_dropped: CAP_MAX_DROPPED },
    }),
    runs: [],
    capacity: [],
  };
  const save = () => R.writeJson(path.join(OUT, "runs.json"), index);
  const clients = {};
  log(`Hasil: ${OUT}`);
  try {
    if (!CAP_ONLY) {
      for (let round = 1; round <= ROUNDS; round++) {
        const order = round % 2 ? MODES : [...MODES].reverse();
        for (const mode of order) {
          await R.withStack(mode, opts, path.join(OUT, "logs"), async () => {
            const client = await R.ensureClient(db, mode, clients, opts);
            if (WARMUP > 0) {
              const name = `r${round}-${mode}-warmup`;
              const w = await runOne(db, { mode, client, rate: Math.min(...RATES), durationS: WARMUP, dir: runsDir, name, csv: false, meta: { round, warmup: true } });
              index.runs.push(w); save();
              await sleep(COOLDOWN * 1000);
            }
            for (const rate of RATES) {
              const name = `r${round}-${mode}-${rate}rps`;
              const r = await runOne(db, { mode, client, rate, durationS: DURATION, dir: runsDir, name, csv: true, meta: { round, warmup: false } });
              index.runs.push(r); save();
              await sleep(COOLDOWN * 1000);
            }
          });
        }
      }
    }

    if (CAPACITY) {
      for (const mode of MODES) {
        await R.withStack(mode, opts, path.join(OUT, "logs"), async () => {
          const client = await R.ensureClient(db, mode, clients, opts);
          for (const rate of CAP_RATES) {
            const name = `cap-${mode}-${rate}rps`;
            const r = await runOne(db, { mode, client, rate, durationS: CAP_DURATION, dir: runsDir, name, csv: false, meta: { capacity: true } });
            const s = r.summary;
            r.pass = s.success_rate >= CAP_MIN_SUCCESS && s.achieved_rps / rate >= CAP_MIN_ACHIEVED && s.dropped_ratio <= CAP_MAX_DROPPED;
            index.capacity.push(r); save();
            if (!r.pass) { log(`  ${mode}: batas tercapai pada ${rate} rps`); break; }
            await sleep(COOLDOWN * 1000);
          }
        });
      }
    }
  } finally {
    index.meta.finished_at = new Date().toISOString();
    save();
    await db.end();
  }
  const rep = analyzeLoadDir(OUT);
  log(`Selesai. Laporan: ${rep.markdown}`);
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
