// run-soak.js — NF04 Reliability (SK-NFR-04)
// -----------------------------------------------------------------------------
// Uji ketahanan (soak) re-use dengan laju tetap dalam waktu lama. Dua jenis run:
//
//   --faults none          tanpa gangguan: keberhasilan selama soak >= 99 %
//   --faults cp,gateway    dengan gangguan terjadwal (proses dimatikan paksa,
//                          lalu dinyalakan ulang setelah --restart-delay):
//                          MTTR <= 60 s
//
// Model gangguan: proses layanan "crash" lalu dinyalakan ulang oleh operator/
// supervisor setelah --restart-delay (default 5 s). MTTR dihitung dari
// reuse_stage_log: kegagalan pertama setelah gangguan -> keberhasilan pertama
// setelah kegagalan terakhir episode itu. Gangguan yang tidak menimbulkan
// kegagalan dicatat "tidak terdampak" dan tidak ikut dirata-rata.
//
//   node run-soak.js --faults none                            # 30 menit, 10 rps
//   node run-soak.js --faults cp,gateway                      # gangguan menit 10 dan 20
//   node run-soak.js --faults cp,gateway --fault-at 10m,20m --restart-delay 5s
//   node run-soak.js --faults none --duration 5m --rate 5     # uji coba singkat
//
// Opsi umum: --modes  --root  --kill-existing  --access-log on|off  --out
// -----------------------------------------------------------------------------
const path = require("path");
const fs = require("fs");
const { arg, num, list, parseDuration, parseModes, outDir, log, sleep, toCsv, MODE_LABEL, stamp } = require("./lib/common");
const R = require("./lib/runner");
const L = require("./lib/logs");
const { runK6 } = require("./lib/k6");
const { serviceCode, SERVICES } = require("./lib/stack");

const MODES = parseModes(arg("modes"));
const RATE = num("rate", 10);
const DURATION = parseDuration(arg("duration", "30m"));
const FAULTS = String(arg("faults", "none")).toLowerCase() === "none" ? [] : list(arg("faults")).map(serviceCode);
const FAULT_AT = list(arg("fault-at", FAULTS.map((_, i) => `${(i + 1) * Math.floor(DURATION / 60 / (FAULTS.length + 1))}m`).join(","))).map(parseDuration);
const RESTART_DELAY = parseDuration(arg("restart-delay", "5s"));
const MIN_SUCCESS = num("min-success", 0.99);
const MAX_MTTR = parseDuration(arg("max-mttr", "60s"));
const human = (sec) => (sec >= 60 && sec % 60 === 0 ? `${sec / 60} menit` : `${sec} s`);

function validate() {
  if (FAULTS.length !== FAULT_AT.length) throw new Error("--fault-at harus berisi satu waktu untuk setiap layanan di --faults");
  FAULT_AT.forEach((t, i) => {
    if (t + RESTART_DELAY >= DURATION) throw new Error(`Gangguan ke-${i + 1} (${t} s) melewati durasi soak`);
    if (i && t <= FAULT_AT[i - 1] + RESTART_DELAY) throw new Error("--fault-at harus naik dan tidak tumpang tindih");
  });
}

async function soakRun(db, stack, { mode, client, dir }) {
  const tag = FAULTS.length ? `faults-${FAULTS.join("-").toLowerCase()}` : "nofault";
  const name = `${mode}-soak-${tag}`;
  const idsFile = await R.makeRows(db, client, R.rowsFor(RATE, DURATION), dir, name);
  const actions = [];
  log(`k6 ${name}: ${RATE} rps x ${human(DURATION)}${FAULTS.length ? `; gangguan ${FAULTS.map((s, i) => `${s}@${FAULT_AT[i]}s`).join(", ")}, restart setelah ${RESTART_DELAY} s` : ""}`);
  const res = await runK6({
    idsFile, mode, rate: RATE, durationS: DURATION, dir, name, csv: false,
    onStart: () => {
      FAULTS.forEach((svc, i) => {
        actions.push(sleep(FAULT_AT[i] * 1000).then(async () => {
          const down = await stack.stop(svc);
          await sleep(RESTART_DELAY * 1000);
          const up = await stack.start(svc);
          return { service: svc, title: SERVICES[svc].title, down_t: down.t, up_t: up.t, down_at: down.at, up_at: up.at, restart_ms: up.start_ms };
        }));
      });
    },
  });
  const faults = await Promise.all(actions);
  const srv = await R.saveServerLogs(db, { client, fromMs: res.t0, toMs: res.t1, dir, name });
  const rows = srv.rows;
  const ok = rows.filter((r) => r.ok).length;
  const eps = L.episodes(rows, faults, res.t1 + 2000);
  const m = L.mttr(eps);
  const minutes = L.perMinute(rows, res.t0);
  fs.writeFileSync(path.join(dir, `${name}.per-menit.csv`), toCsv(minutes));
  const result = {
    mode, label: MODE_LABEL[mode], client, rate: RATE, duration_s: DURATION,
    k6: res.summary,
    server_rows: rows.length,
    ok, failed: rows.length - ok,
    success_rate: rows.length ? ok / rows.length : null,
    errors: L.countBy(rows.filter((r) => !r.ok), "error_stage"),
    faults: eps,
    mttr_ms: m,
    unrecovered: eps.filter((e) => e.impacted && !e.recovered).length,
  };
  result.pass_success = result.success_rate !== null && result.success_rate >= MIN_SUCCESS;
  result.pass_mttr = FAULTS.length ? result.unrecovered === 0 && (m === null || m <= MAX_MTTR * 1000) : null;
  log(`  keberhasilan ${ok}/${rows.length} (${((result.success_rate || 0) * 100).toFixed(2)}%)` +
      (FAULTS.length ? `; MTTR ${m === null ? "tidak terdampak" : `${(m / 1000).toFixed(1)} s`}` : ""));
  return result;
}

async function main() {
  validate();
  const opts = R.commonOpts();
  R.checkExternalModes(opts, MODES);
  if (opts.external && FAULTS.length) throw new Error("Gangguan terjadwal membutuhkan layanan yang dikelola skrip (hapus --external).");
  const OUT = outDir(`nf04-${FAULTS.length ? "faults" : "nofault"}`);
  const runsDir = path.join(OUT, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const { db, info } = await R.preflight();
  const report = {
    meta: R.header("NF04", { ...info, modes: MODES, rate: RATE, duration_s: DURATION, faults: FAULTS, fault_at_s: FAULT_AT, restart_delay_s: RESTART_DELAY, min_success: MIN_SUCCESS, max_mttr_s: MAX_MTTR, access_log: opts.accessLog ? "ON" : "OFF" }),
    runs: [],
  };
  const save = () => R.writeJson(path.join(OUT, "hasil-nf04.json"), report);
  const clients = {};
  log(`Hasil: ${OUT}`);
  try {
    for (const mode of MODES) {
      await R.withStack(mode, opts, path.join(OUT, "logs"), async (stack) => {
        const client = await R.ensureClient(db, mode, clients, opts);
        report.runs.push(await soakRun(db, stack, { mode, client, dir: runsDir }));
        save();
      });
    }
  } finally {
    report.meta.finished_at = stamp();
    save();
    await db.end();
  }
  writeMarkdown(OUT, report);
}

function writeMarkdown(dir, rep) {
  const p = (x, d = 2) => (x === null || x === undefined ? "-" : `${(x * 100).toFixed(d)}%`);
  const s = (ms) => (ms === null || ms === undefined ? "-" : (ms / 1000).toFixed(1));
  const md = [`# Hasil NF04 — Reliability (soak ${human(rep.meta.duration_s)}, ${rep.meta.rate} rps${rep.meta.faults.length ? ", dengan gangguan" : ", tanpa gangguan"})`, ""];
  md.push(`Kriteria: keberhasilan ≥ ${p(rep.meta.min_success, 0)}${rep.meta.faults.length ? `; MTTR ≤ ${rep.meta.max_mttr_s} s (proses dimatikan paksa, dinyalakan ulang setelah ${rep.meta.restart_delay_s} s)` : ""}. Sumber: reuse_stage_log (Bank B).`, "");
  md.push(`| Mode | Permintaan | Berhasil | Keberhasilan | Kegagalan per tahap | ${rep.meta.faults.length ? "MTTR (s) | " : ""}Kriteria |`);
  md.push(`|---|---|---|---|---|${rep.meta.faults.length ? "---|" : ""}---|`);
  for (const r of rep.runs) {
    const crit = rep.meta.faults.length ? r.pass_mttr : r.pass_success;
    md.push(`| ${r.label} | ${r.server_rows} | ${r.ok} | ${p(r.success_rate)} | ${Object.entries(r.errors).map(([k, v]) => `${k}: ${v}`).join(", ") || "-"} | ${rep.meta.faults.length ? `${r.mttr_ms === null ? "tidak terdampak" : s(r.mttr_ms)} | ` : ""}${crit ? "terpenuhi" : "TIDAK"} |`);
  }
  if (rep.meta.faults.length) {
    md.push("", `## Rincian gangguan`, "");
    md.push(`| Mode | Layanan | Mati | Hidup lagi | Start (s) | Terdampak | Gagal | Waktu pulih (s) | Pulih setelah hidup (s) |`, `|---|---|---|---|---|---|---|---|---|`);
    for (const r of rep.runs) for (const e of r.faults) {
      md.push(`| ${r.label} | ${e.title} | ${e.down_at.slice(11)} | ${e.up_at.slice(11)} | ${s(e.restart_ms)} | ${e.impacted ? "ya" : "tidak"} | ${e.failed} | ${e.impacted ? (e.recovered ? s(e.ttr_ms) : "TIDAK pulih") : "-"} | ${e.impacted ? s(e.after_up_ms) : "-"} |`);
    }
  }
  md.push("", `Deret per menit tersedia di runs/*.per-menit.csv untuk grafik.`);
  fs.writeFileSync(path.join(dir, "hasil-nf04.md"), md.join("\n") + "\n");
  log(`Selesai. Laporan: ${path.join(dir, "hasil-nf04.md")}`);
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
