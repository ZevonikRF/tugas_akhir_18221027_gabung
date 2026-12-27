// lib/common.js
// -----------------------------------------------------------------------------
// Utilitas bersama skrip evaluasi (NF01–NF04): argumen, konfigurasi, berkas
// hasil, CSV, dan koneksi basis data.
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");

const SCRIPTS_DIR = path.resolve(__dirname, "..");
// Lingkungan asli SEBELUM scripts/.env dibaca. Backend dijalankan dengan
// lingkungan ini supaya variabel milik skrip (RPC_URL, DB_*, dll.) tidak
// menimpa nilai di .env masing-masing backend.
const ORIGINAL_ENV = { ...process.env };
try {
  require("dotenv").config({ path: path.join(SCRIPTS_DIR, ".env") });
} catch (_) {
  /* dotenv belum terpasang: pakai variabel lingkungan saja */
}

// ---------- argumen baris perintah ----------
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? def : v;
}
const flag = (name) => process.argv.includes(`--${name}`);
const list = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
const num = (name, def) => {
  const v = arg(name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} harus berupa angka (diberikan: ${v})`);
  return n;
};

// "60s" | "5m" | "1h" | 90  ->  detik
function parseDuration(v) {
  if (typeof v === "number") return v;
  const m = String(v).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i);
  if (!m) throw new Error(`Durasi tidak dikenal: ${v} (contoh: 90s, 5m, 1h)`);
  const n = Number(m[1]);
  return { ms: n / 1000, s: n, m: n * 60, h: n * 3600 }[(m[2] || "s").toLowerCase()];
}

// ---------- konfigurasi ----------
const CFG = {
  root: path.resolve(arg("root", process.env.ONEKYC_ROOT || path.resolve(SCRIPTS_DIR, "..", ".."))),
  bankA: process.env.BANK_A_URL || "http://localhost:4000",
  gatewayA: process.env.GATEWAY_A_URL || "http://localhost:4100",
  bankB: process.env.BANK_B_URL || "http://localhost:5000",
  cp: process.env.CUSTOMER_PORTAL_URL || "http://localhost:3002",
  k6: process.env.K6_BIN || "k6",
  rpc: process.env.RPC_URL || "http://127.0.0.1:8546",
  db: {
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
  },
};

const MODES = ["central", "per_recipient"];
const MODE_LABEL = { central: "as-is", per_recipient: "to-be" };
function parseModes(s) {
  const m = list(s || MODES.join(","));
  for (const x of m) if (!MODES.includes(x)) throw new Error(`Mode tidak dikenal: ${x} (central | per_recipient)`);
  return m;
}

// ---------- basis data ----------
// ONEKYC_DB_MODULE hanya dipakai oleh pengujian kit (basis data tiruan).
function dbModule() {
  return require(process.env.ONEKYC_DB_MODULE || "mysql2/promise");
}
async function connect(database) {
  return dbModule().createConnection({ ...CFG.db, database });
}
async function connectAll() {
  const [cp, a, b] = await Promise.all([connect("user_database"), connect("banka_portal"), connect("bankb_portal")]);
  return { cp, a, b, end: () => Promise.all([cp.end(), a.end(), b.end()]) };
}

// ---------- waktu & log ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (t = Date.now()) => {
  const d = new Date(t);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};
const fileStamp = (t = Date.now()) => { const x = stamp(t).replace(/[-:]/g, ""); return `${x.slice(0, 8)}-${x.slice(9, 15)}`; };
const log = (...a) => console.log(stamp().slice(11), ...a);

// ---------- berkas hasil ----------
function outDir(kind) {
  const base = path.resolve(SCRIPTS_DIR, arg("out", path.join("hasil", `${kind}-${fileStamp()}`)));
  fs.mkdirSync(base, { recursive: true });
  return base;
}
function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
}
function toCsv(rows, cols) {
  if (!rows.length) return (cols ? cols.join(",") + "\n" : "");
  cols = cols || Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = v instanceof Date ? v.toISOString() : typeof v === "number" ? String(+v.toFixed(6)) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}
function parseCsv(text) {
  const rows = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

// Ringkasan konfigurasi yang dicatat ke setiap folder hasil (tanpa nilai rahasia).
function runMeta(extra = {}) {
  return {
    started_at: stamp(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    argv: process.argv.slice(2).join(" "),
    ...extra,
  };
}

module.exports = {
  SCRIPTS_DIR, ORIGINAL_ENV, CFG, MODES, MODE_LABEL,
  arg, flag, list, num, parseDuration, parseModes,
  connect, connectAll, sleep, stamp, fileStamp, log,
  outDir, writeJson, toCsv, parseCsv, runMeta,
};
