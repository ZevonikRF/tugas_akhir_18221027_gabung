// run-availability.js — NF01 Availability (SK-NFR-01)
// -----------------------------------------------------------------------------
// Re-use dijalankan terus-menerus (k6, laju tetap) sementara satu komponen
// dibuat tidak tersedia di tengah pengujian:
//
//   |--- sebelum (--pre) ---|--- gangguan (--down) ---|--- sesudah (--post) ---|
//
// Sasaran gangguan (--target, boleh lebih dari satu, dipisah koma):
//   cp       Customer Portal dimatikan (skenario utama NF01)
//   gateway  Gateway Home Bank (Bank A) dimatikan
//   chain    akses ke blockchain diputus lewat proksi RPC; Hardhat tetap
//            berjalan sehingga state rantai tidak hilang. Pada sasaran ini
//            semua layanan diarahkan ke proksi (RPC_URL dan
//            RPC_URL_FOR_CUSTOMER_PORTAL), port proksi --rpc-proxy-port (8547)
//
// Rasio keberhasilan dihitung per fase dari reuse_stage_log (Bank B). Kriteria:
// keberhasilan re-use selama gangguan >= 99 %.
// Tambahan untuk sasaran cp (default aktif, matikan dengan --no-onboard-test):
// onboarding nasabah baru ketika CP mati, lalu re-use setelah CP hidup kembali.
//
//   node run-availability.js                           # CP, kedua mode, 5 rps, 60/120/60 s
//   node run-availability.js --target cp,gateway,chain # ketiga sasaran berurutan
//   node run-availability.js --target chain --rate 10 --pre 30s --down 120s --post 60s
//
// Opsi umum: --modes  --root  --kill-existing  --access-log on|off  --out
// -----------------------------------------------------------------------------
const path = require("path");
const fs = require("fs");
const { arg, flag, num, parseDuration, parseModes, outDir, log, sleep, toCsv, MODE_LABEL, stamp } = require("./lib/common");
const R = require("./lib/runner");
const S = require("./lib/scenario");
const L = require("./lib/logs");
const { runK6 } = require("./lib/k6");
const { serviceCode, SERVICES } = require("./lib/stack");

const MODES = parseModes(arg("modes"));
const RATE = num("rate", 5);
const PRE = parseDuration(arg("pre", "60s"));
const DOWN = parseDuration(arg("down", "120s"));
const POST = parseDuration(arg("post", "60s"));
const ROUNDS = num("rounds", 1);
const parseTarget = (t) => (["chain", "blockchain", "rpc"].includes(String(t).toLowerCase()) ? "CHAIN" : serviceCode(t));
const TARGETS = String(arg("target", "cp")).split(",").map((x) => x.trim()).filter(Boolean).map(parseTarget);
const TITLE = (t) => (t === "CHAIN" ? "Akses blockchain (RPC)" : SERVICES[t].title);
const RPC_PROXY_PORT = num("rpc-proxy-port", 8547);
const MIN_SUCCESS = num("min-success", 0.99);
const ONBOARD_TEST = !flag("no-onboard-test");
const ONBOARD_REUSES = num("onboard-reuses", 5);

async function outageRun(db, stack, { mode, client, round, dir, target, proxy }) {
  const TARGET = target;
  const total = PRE + DOWN + POST;
  const name = `r${round}-${mode}-outage-${TARGET.toLowerCase()}`;
  const down = () => (TARGET === "CHAIN" ? proxy.block() : stack.stop(TARGET));
  const up = () => (TARGET === "CHAIN" ? proxy.unblock() : stack.start(TARGET));
  const idsFile = await R.makeRows(db, client, R.rowsFor(RATE, total), dir, name);
  const actions = [];
  log(`k6 ${name}: ${RATE} rps x ${total} s; ${TITLE(TARGET)} tidak tersedia pada detik ${PRE}–${PRE + DOWN}`);
  const res = await runK6({
    idsFile, mode, rate: RATE, durationS: total, dir, name, csv: true,
    onStart: () => {
      actions.push(sleep(PRE * 1000).then(() => down()));
      actions.push(sleep((PRE + DOWN) * 1000).then(async () => { await actions[0]; return up(); }));
    },
  });
  const [downE, upE] = await Promise.all(actions);
  const srv = await R.saveServerLogs(db, { client, fromMs: res.t0, toMs: res.t1, dir, name });
  const phases = L.phaseSummary(srv.rows, [
    { name: "sebelum", from: res.t0, to: downE.t },
    { name: "selama gangguan", from: downE.t, to: upE.t },
    { name: "sesudah", from: upE.t, to: res.t1 + 2000 },
  ]);
  const [ep] = L.episodes(srv.rows, [{ service: TARGET, down_t: downE.t, up_t: upE.t }], res.t1 + 2000);
  const during = phases[1];
  const result = {
    round, mode, label: MODE_LABEL[mode], client, target: TARGET, rate: RATE,
    k6: res.summary, phases, episode: ep,
    target_title: TITLE(TARGET),
    fault: { down_at: downE.at, up_at: upE.at, restart_ms: upE.start_ms },
    during_success_rate: during.success_rate,
    pass: during.success_rate !== null && during.success_rate >= MIN_SUCCESS,
    server_rows: srv.rows.length,
    per_second: perSecond(srv.rows, res.t0),
  };
  fs.writeFileSync(path.join(dir, `${name}.per-detik.csv`), toCsv(result.per_second));
  log(`  selama gangguan: ${during.ok}/${during.n} berhasil (${during.success_rate === null ? "-" : (during.success_rate * 100).toFixed(2)}%) -> ${result.pass ? "memenuhi" : "TIDAK memenuhi"}`);
  return result;
}

function perSecond(rows, t0) {
  const m = new Map();
  for (const r of rows) {
    const s = Math.floor((r.ts_ms - t0) / 1000);
    const b = m.get(s) || { detik: s, n: 0, ok: 0 };
    b.n++; if (r.ok) b.ok++;
    m.set(s, b);
  }
  return [...m.values()].sort((a, b) => a.detik - b.detik);
}

// Onboarding nasabah baru ketika Customer Portal mati.
async function onboardDuringOutage(db, stack, opts, { mode }) {
  const client = await S.freshClientId(db, num("client-base", 1000));
  const out = { mode, label: MODE_LABEL[mode], client };
  await stack.stop("CP");
  try {
    const r = await S.onboard(db, { client, docKb: opts.docKb, pay: false, allowWarning: true });
    out.send_to_chain_warning = r.warning;
    out.bundle_location = r.mode; // central | per_recipient | null (bundle tidak tersimpan)
    // Route send-to-chain tidak meneruskan `warning`; kegagalan sinkronisasi
    // hanya tercatat di kolom note permohonan Bank A.
    const [[req]] = await db.a.query(`SELECT note FROM user_kyc_request WHERE request_id = ?`, [r.requestId]);
    out.homebank_note = req && req.note ? String(req.note).slice(0, 160) : null;
    out.cp_sync_failed = !!(out.homebank_note && /sync failed/i.test(out.homebank_note));
  } catch (e) {
    out.onboard_error = e.message;
  } finally {
    await stack.start("CP");
  }
  out.onboard_completed = !!out.bundle_location;
  if (!out.onboard_error) {
    try {
      await S.payAsBankB(db, client);
      const ids = await S.createPaidRows(db, client, ONBOARD_REUSES);
      const rs = [];
      for (const id of ids) rs.push(await S.reuseOnce(id));
      out.reuse_ok = rs.filter((x) => x.ok).length;
      out.reuse_total = rs.length;
      out.reuse_errors = L.countBy(rs.filter((x) => !x.ok), "stage");
    } catch (e) {
      out.reuse_error = e.message;
    }
  }
  log(`  onboarding saat CP mati: bundle=${out.bundle_location || "TIDAK tersimpan"}${out.cp_sync_failed ? " (catatan Bank A: sinkronisasi CP gagal)" : ""}; re-use sesudahnya ${out.reuse_ok ?? 0}/${out.reuse_total ?? 0} berhasil`);
  return out;
}

async function main() {
  const opts = R.commonOpts();
  R.checkExternalModes(opts, MODES);
  const OUT = outDir(`nf01-${TARGETS.map((t) => t.toLowerCase()).join("-")}`);
  const runsDir = path.join(OUT, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const { db, info } = await R.preflight();
  const report = {
    meta: R.header("NF01", { ...info, modes: MODES, rate: RATE, pre_s: PRE, down_s: DOWN, post_s: POST, rounds: ROUNDS, targets: TARGETS, min_success: MIN_SUCCESS, access_log: opts.accessLog ? "ON" : "OFF" }),
    outage: [], onboarding: [],
  };
  const save = () => R.writeJson(path.join(OUT, "hasil-nf01.json"), report);
  const clients = {};
  log(`Hasil: ${OUT}`);
  let proxy = null;
  if (TARGETS.includes("CHAIN")) {
    if (opts.external) throw new Error("Sasaran chain membutuhkan layanan yang dikelola skrip (hapus --external).");
    const { RpcProxy } = require("./lib/rpcproxy");
    proxy = new RpcProxy({ port: RPC_PROXY_PORT });
    await proxy.start();
  }
  try {
    for (const target of TARGETS) {
      for (let round = 1; round <= ROUNDS; round++) {
        const order = round % 2 ? MODES : [...MODES].reverse();
        for (const mode of order) {
          const extra = target === "CHAIN" ? { rpcUrl: proxy.url } : {};
          await R.withStack(mode, opts, path.join(OUT, "logs"), async (stack) => {
            const client = await R.ensureClient(db, mode, clients, opts);
            report.outage.push(await outageRun(db, stack, { mode, client, round, dir: runsDir, target, proxy }));
            save();
            if (ONBOARD_TEST && round === 1 && target === "CP") {
              await sleep(3000);
              report.onboarding.push(await onboardDuringOutage(db, stack, opts, { mode }));
              save();
            }
          }, extra);
        }
      }
    }
  } finally {
    report.meta.finished_at = stamp();
    save();
    if (proxy) await proxy.stop();
    await db.end();
  }
  writeMarkdown(OUT, report);
}

function writeMarkdown(dir, rep) {
  const p = (x, d = 2) => (x === null || x === undefined ? "-" : `${(x * 100).toFixed(d)}%`);
  const s = (ms) => (ms === null || ms === undefined ? "-" : (ms / 1000).toFixed(1));
  const md = [`# Hasil NF01 — Availability re-use saat komponen tidak tersedia`, ""];
  md.push(`Laju ${rep.meta.rate} rps; fase ${rep.meta.pre_s}/${rep.meta.down_s}/${rep.meta.post_s} s; kriteria: keberhasilan selama gangguan ≥ ${p(rep.meta.min_success, 0)}. Sumber: reuse_stage_log (Bank B).`, "");
  md.push(`| Sasaran | Ronde | Mode | Sebelum | Selama gangguan | Sesudah | Kegagalan per tahap | Pulih setelah komponen tersedia (s) | Kriteria |`);
  md.push(`|---|---|---|---|---|---|---|---|---|`);
  for (const r of rep.outage) {
    const [a, b, c] = r.phases;
    md.push(`| ${r.target_title || TITLE(r.target)} | ${r.round} | ${r.label} | ${p(a.success_rate)} (${a.ok}/${a.n}) | ${p(b.success_rate)} (${b.ok}/${b.n}) | ${p(c.success_rate)} (${c.ok}/${c.n}) | ${Object.entries(b.errors).map(([k, v]) => `${k}: ${v}`).join(", ") || "-"} | ${r.episode.impacted ? s(r.episode.after_up_ms) : "tidak terdampak"} | ${r.pass ? "terpenuhi" : "TIDAK"} |`);
  }
  if (rep.onboarding.length) {
    md.push("", `## Onboarding nasabah baru ketika Customer Portal mati`, "");
    md.push(`| Mode | Sinkronisasi ke CP gagal (catatan Bank A) | Bundle tersimpan | Re-use setelah CP hidup |`, `|---|---|---|---|`);
    for (const o of rep.onboarding) {
      md.push(`| ${o.label} | ${o.onboard_error ? `galat: ${o.onboard_error.slice(0, 80)}` : o.cp_sync_failed ? "ya" : o.send_to_chain_warning ? "ya (warning)" : "tidak tercatat"} | ${o.bundle_location ? `ya (${o.bundle_location === "per_recipient" ? "amplop di Home Bank" : "kunci di CP"})` : "TIDAK"} | ${o.reuse_ok ?? 0}/${o.reuse_total ?? 0}${o.reuse_errors && Object.keys(o.reuse_errors).length ? ` (${Object.entries(o.reuse_errors).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""} |`);
    }
  }
  md.push("", `Deret per detik tersedia di runs/*.per-detik.csv untuk grafik.`);
  fs.writeFileSync(path.join(dir, "hasil-nf01.md"), md.join("\n") + "\n");
  log(`Selesai. Laporan: ${path.join(dir, "hasil-nf01.md")}`);
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
