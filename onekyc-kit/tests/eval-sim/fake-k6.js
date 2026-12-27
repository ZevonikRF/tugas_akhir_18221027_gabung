#!/usr/bin/env node
// Pengganti k6 untuk uji simulasi: constant-arrival-rate sederhana,
// menulis SUMMARY_JSON (format handleSummary) dan --out csv.
const fs = require("fs");
const a = process.argv.slice(2);
if (a[0] === "version") { console.log("k6 v0.0.0-sim (fake)"); process.exit(0); }
const csvArg = a.find((x) => x.startsWith("csv="));
const csvFile = csvArg ? csvArg.slice(4) : null;
const ids = fs.readFileSync(process.env.IDS, "utf8").split(/\r?\n/).slice(1).filter(Boolean);
const rate = Number(process.env.RATE), dur = parseInt(process.env.DURATION);
const total = rate * dur;
let passes = 0, fails = 0, lat = [];
const lines = ["metric_name,timestamp,metric_value,check,error,error_code,expected_response,group,method,name,proto,scenario,service,status,subproto,tls_version,url,extra_tags,metadata"];
const t0 = Date.now();
const jobs = [];
for (let i = 0; i < total; i++) {
  jobs.push(new Promise((res) => setTimeout(async () => {
    const s = Date.now();
    let ok = false;
    try {
      const r = await fetch(`${process.env.BANK_B_URL}/kyc-requests/${ids[i]}/fetch-and-verify-reuse`, { method: "POST" });
      const b = await r.json().catch(() => null);
      ok = r.status === 200 && b && b.match === true;
    } catch (_) {}
    const e = Date.now() - s, ts = Math.floor(Date.now() / 1000);
    lines.push(`http_req_duration,${ts},${e},,,,true,,POST,x,HTTP/1.1,reuse,,200,,,x,,`);
    lines.push(`reuse_success,${ts},${ok ? 1 : 0},,,,,,,,,reuse,,,,,,,`);
    if (ok) { passes++; lat.push(e); lines.push(`client_e2e_ms,${ts},${e},,,,,,,,,reuse,,,,,,,`); } else fails++;
    res();
  }, (i * 1000) / rate)));
}
Promise.all(jobs).then(() => {
  lat.sort((x, y) => x - y);
  const q = (p) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0;
  const data = { state: { testRunDurationMs: Date.now() - t0 }, metrics: {
    reuse_success: { values: { rate: passes / (passes + fails), passes, fails } },
    iterations: { values: { count: passes + fails, rate: (passes + fails) / dur } },
    client_e2e_ms: { values: { med: q(0.5), "p(95)": q(0.95), "p(99)": q(0.99), max: lat[lat.length - 1] } },
    vus_max: { values: { value: 20, max: 20 } },
  } };
  if (csvFile) fs.writeFileSync(csvFile, lines.join("\n") + "\n");
  fs.writeFileSync(process.env.SUMMARY_JSON, JSON.stringify(data));
  console.log(`[fake k6] ${passes}/${passes + fails}`);
});
