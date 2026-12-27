// loadtest-reuse.k6.js
// -----------------------------------------------------------------------------
// Uji throughput & reliability re-use (Bank B) untuk satu KEY_MODE.
// Setiap iterasi memakai request_id berbeda (baris hanya bisa dipakai sekali).
//
//   k6 run -e IDS=reuse-ids-client19.csv -e MODE=central -e RATE=5 -e DURATION=60s loadtest-reuse.k6.js
//   k6 run -e IDS=reuse-ids-client20.csv -e MODE=per_recipient -e RATE=5 -e DURATION=60s loadtest-reuse.k6.js
//
// Pastikan jumlah baris CSV >= RATE x durasi (detik).
// Biasanya skrip ini dijalankan otomatis oleh run-load.js, run-availability.js
// dan run-soak.js, yang menyiapkan baris dan membaca hasilnya.
//
// Metrik khusus:
//   reuse_success  Rate   status 200 DAN hash cocok
//   client_e2e_ms  Trend  latensi end-to-end sisi klien, hanya permintaan berhasil
//   stage_*_ms     Trend  durasi per tahap yang dilaporkan Bank B
//   reuse_failures Counter, bertag reason (tahap gagal atau http_<status>)
// SUMMARY_JSON=<berkas>  ringkasan JSON (handleSummary) untuk skrip Node.
// -----------------------------------------------------------------------------
import http from "k6/http";
import { check } from "k6";
import { SharedArray } from "k6/data";
import exec from "k6/execution";
import { Trend, Rate, Counter } from "k6/metrics";

const ids = new SharedArray("ids", () =>
  open(__ENV.IDS).split(/\r?\n/).slice(1).map((s) => s.trim()).filter(Boolean)
);

const BASE = __ENV.BANK_B_URL || "http://localhost:5000";
const MODE = __ENV.MODE || "unknown";

const success = new Rate("reuse_success");
const total = new Trend("client_e2e_ms", true);
const stage = {
  t_key_ms: new Trend("stage_key_ms", true),
  t_fetch_ms: new Trend("stage_fetch_ms", true),
  t_unwrap_ms: new Trend("stage_unwrap_ms", true),
  t_decrypt_ms: new Trend("stage_decrypt_ms", true),
  t_hash_ms: new Trend("stage_hash_ms", true),
};
const failures = new Counter("reuse_failures");
let loggedFailures = 0; // per VU

export const options = {
  scenarios: {
    reuse: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.RATE || 5),
      timeUnit: "1s",
      duration: __ENV.DURATION || "60s",
      preAllocatedVUs: Number(__ENV.VUS || 20),
      maxVUs: Number(__ENV.MAX_VUS || 100),
    },
  },
  tags: { key_mode: MODE },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "min", "max"],
};

export default function () {
  const i = exec.scenario.iterationInTest;
  if (i >= ids.length) {
    failures.add(1, { reason: "out_of_ids" });
    return;
  }
  const t0 = Date.now();
  const res = http.post(`${BASE}/kyc-requests/${ids[i]}/fetch-and-verify-reuse`, null, {
    tags: { key_mode: MODE },
    timeout: "30s",
  });
  const elapsed = Date.now() - t0;
  let body = null;
  try { body = res.json(); } catch (_) {}
  const ok = res.status === 200 && body && body.match === true;
  success.add(ok);
  if (!ok) {
    failures.add(1, { reason: (body && body.stage) || `http_${res.status}` });
    // tampilkan beberapa kegagalan pertama agar penyebabnya terlihat
    loggedFailures++;
    if (loggedFailures <= 2) {
      console.warn(`GAGAL request_id=${ids[i]} status=${res.status} body=${String(res.body).slice(0, 300)}`);
    }
  }
  check(res, { "status 200 & hash cocok": () => ok });
  if (ok) total.add(elapsed);
  if (ok && body.timings) {
    for (const [k, trend] of Object.entries(stage)) if (body.timings[k] !== undefined) trend.add(body.timings[k]);
  }
}

// Ringkasan JSON untuk skrip Node (format stabil: metrics.<nama>.values).
export function handleSummary(data) {
  const out = {};
  const v = (k) => (data.metrics[k] && data.metrics[k].values) || {};
  const s = v("reuse_success");
  const e = v("client_e2e_ms");
  const f = (x) => (x === undefined || x === null ? "-" : Number(x).toFixed(1));
  let line =
    `\n[${MODE}] rate=${__ENV.RATE || 5}/s durasi=${__ENV.DURATION || "60s"}\n` +
    `  berhasil=${s.passes || 0} gagal=${s.fails || 0} dropped=${v("dropped_iterations").count || 0} ` +
    `success_rate=${((s.rate || 0) * 100).toFixed(2)}%\n` +
    `  client_e2e_ms: med=${f(e.med)} p95=${f(e["p(95)"])} p99=${f(e["p(99)"])} max=${f(e.max)}\n`;
  for (const k of ["key", "fetch", "unwrap", "decrypt", "hash"]) {
    const t = v(`stage_${k}_ms`);
    if (t.med !== undefined) line += `  stage_${k}_ms: med=${f(t.med)} p95=${f(t["p(95)"])}\n`;
  }
  out.stdout = line;
  if (__ENV.SUMMARY_JSON) out[__ENV.SUMMARY_JSON] = JSON.stringify(data, null, 1);
  return out;
}
