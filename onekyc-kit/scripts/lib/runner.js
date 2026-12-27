// lib/runner.js
// -----------------------------------------------------------------------------
// Kerangka bersama skrip run-*.js: pemeriksaan awal, siklus hidup layanan per
// mode, penyiapan nasabah dan baris uji, dan penyimpanan log server per run.
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const { CFG, MODE_LABEL, arg, flag, num, connectAll, log, toCsv, writeJson, runMeta } = require("./common");
const { Stack, rpcAlive } = require("./stack");
const S = require("./scenario");
const L = require("./logs");
const { k6Version } = require("./k6");

// Opsi umum semua runner
function commonOpts() {
  const accessLog = String(arg("access-log", "on")).toLowerCase();
  if (!["on", "off"].includes(accessLog)) throw new Error("--access-log harus on atau off");
  return {
    external: flag("external"),
    killExisting: flag("kill-existing"),
    accessLog: accessLog === "on",
    docKb: num("doc-kb", 150),
    settleMs: num("settle", 3) * 1000, // jeda setelah layanan hidup sebelum beban
  };
}

async function preflight({ needK6 = true } = {}) {
  const info = {};
  if (needK6) info.k6 = k6Version();
  if (!(await rpcAlive())) throw new Error(`Hardhat node tidak menjawab di ${CFG.rpc}. Jalankan dulu (npx hardhat node --port 8546).`);
  info.rpc = CFG.rpc;
  const db = await connectAll().catch((e) => { throw new Error(`Tidak dapat terhubung ke MariaDB (${CFG.db.host}): ${e.message}`); });
  info.root = CFG.root;
  return { db, info };
}

function checkExternalModes(opts, modes) {
  if (opts.external && modes.length > 1) {
    throw new Error("--external hanya untuk satu mode per jalankan (--modes central ATAU --modes per_recipient), karena mode diatur lewat .env.");
  }
}

/**
 * Menjalankan fn(stack) dengan layanan menyala dalam mode tertentu, lalu
 * mematikannya lagi (juga bila fn gagal).
 */
async function withStack(mode, opts, logDir, fn, extra = {}) {
  const stack = new Stack({ mode, logDir, accessLog: opts.accessLog, external: opts.external, killExisting: opts.killExisting, ...extra });
  log(`=== Mode ${mode} (${MODE_LABEL[mode]}) — menyalakan layanan ===`);
  await stack.startAll();
  if (opts.settleMs) await new Promise((r) => setTimeout(r, opts.settleMs));
  try {
    return await fn(stack);
  } finally {
    await stack.stopAll().catch((e) => log(`Peringatan saat mematikan layanan: ${e.message}`));
  }
}

// Satu nasabah per mode; dipakai ulang antar run dalam mode yang sama.
async function ensureClient(db, mode, cache, opts, { pay = true } = {}) {
  const key = `${mode}:${pay}`;
  if (cache[key]) return cache[key];
  const client = await S.freshClientId(db, num("client-base", 1000));
  const r = await S.onboard(db, { client, docKb: opts.docKb, pay, expectMode: mode });
  cache[key] = r.client;
  log(`Nasabah uji mode ${mode}: client ${r.client}`);
  return r.client;
}

async function makeRows(db, client, n, dir, name) {
  const ids = await S.createPaidRows(db, client, n);
  const f = path.join(dir, `${name}.ids.csv`);
  fs.writeFileSync(f, S.idsCsv(ids));
  return f;
}

const rowsFor = (rate, durationS) => Math.ceil(rate * durationS * 1.05) + 20;

// Simpan reuse_stage_log (dan bundle_access_log) jendela run ke CSV.
async function saveServerLogs(db, { client, fromMs, toMs, dir, name }) {
  // beri jeda agar penulisan log fire-and-forget selesai
  await new Promise((r) => setTimeout(r, 1500));
  const rows = await L.readReuseLog(db, { client, fromMs, toMs: toMs + 1500 });
  fs.writeFileSync(path.join(dir, `${name}.server.csv`), toCsv(rows));
  const acc = await L.readAccessLog(db, { client, fromMs, toMs: toMs + 1500 });
  if (acc.length) fs.writeFileSync(path.join(dir, `${name}.access.csv`), toCsv(acc));
  return { rows, access: acc };
}

function header(kind, extra) {
  return runMeta({ kind, ...extra });
}

module.exports = { commonOpts, preflight, checkExternalModes, withStack, ensureClient, makeRows, rowsFor, saveServerLogs, header, writeJson };
