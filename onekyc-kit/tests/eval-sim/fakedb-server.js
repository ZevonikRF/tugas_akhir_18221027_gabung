// Basis data tiruan (dalam memori) untuk menguji skrip evaluasi tanpa MariaDB.
// Menangani hanya pola SQL yang dipakai oleh scripts/lib dan layanan tiruan.
const http = require("http");
const T = { users_credential: [], cp_profiles: [], a_req: [], a_profiles: [], a_access: [], b_req: [], b_reuse: [], participants: [] };
let seq = { a_req: 100, b_req: 500, access: 1, reuse: 1 };
const norm = (s) => s.replace(/\s+/g, " ").trim();

function handle(db, sql, p) {
  const s = norm(sql);
  const req = db === "banka_portal" ? "a_req" : "b_req";
  const prof = db === "user_database" ? "cp_profiles" : "a_profiles";
  let m;
  if (/^INSERT IGNORE INTO users_credential/.test(s)) { if (!T.users_credential.find((u) => u.id === p[0])) T.users_credential.push({ id: p[0] }); return { affectedRows: 1 }; }
  if (/^INSERT IGNORE INTO user_profiles \(user_id\)/.test(s)) { if (!T.cp_profiles.find((u) => u.user_id === p[0])) T.cp_profiles.push({ user_id: p[0] }); return { affectedRows: 1 }; }
  if (/^SELECT \* FROM user_profiles WHERE user_id = \?/.test(s)) return T[prof].filter((r) => r.user_id === Number(p[0]));
  if (/^SELECT encrypted_bundle FROM user_profiles WHERE user_id = \?/.test(s)) return T[prof].filter((r) => r.user_id === Number(p[0])).map((r) => ({ encrypted_bundle: r.encrypted_bundle }));
  if (/^UPDATE user_profiles SET encrypted_bundle = \? WHERE user_id = \?/.test(s)) { const r = T[prof].find((x) => x.user_id === Number(p[1])); if (r) r.encrypted_bundle = p[0]; return { affectedRows: r ? 1 : 0 }; }
  if (/^SELECT COALESCE\(MAX\(id\), 0\) AS m FROM users_credential/.test(s)) return [{ m: Math.max(0, ...T.users_credential.map((u) => u.id)) }];
  if ((m = s.match(/^SELECT COALESCE\(MAX\((client_id|request_id)\), 0\) AS m FROM user_kyc_request/))) return [{ m: Math.max(0, ...T[req].map((r) => r[m[1]])) }];
  if (/^INSERT INTO user_kyc_request \(client_id, customer_name, customer_email/.test(s)) { const id = ++seq.a_req; T.a_req.push({ request_id: id, client_id: p[0], customer_name: p[1], status_kyc: "verified", note: null }); return { insertId: id, affectedRows: 1 }; }
  if (/^INSERT INTO user_kyc_request \(client_id, customer_name, status_request, status_kyc, home_bank_code\) VALUES \(\?, \?, 'reuse_kyc', 'submitted'/.test(s)) { const id = ++seq.b_req; T.b_req.push({ request_id: id, client_id: p[0], customer_name: p[1], status_kyc: "submitted" }); return { insertId: id, affectedRows: 1 }; }
  if (/^INSERT INTO user_kyc_request \(client_id, customer_name, status_request, status_kyc, home_bank_code\) VALUES/.test(s)) {
    const k = p.length / 2; let first = null;
    for (let i = 0; i < k; i++) { const id = ++seq.b_req; seq.b_req += i % 7 === 3 ? 1 : 0; first = first ?? id; T.b_req.push({ request_id: id, client_id: p[2 * i], customer_name: p[2 * i + 1], status_kyc: "paid" }); }
    return { insertId: first, affectedRows: k };
  }
  if (/^SELECT request_id FROM user_kyc_request WHERE request_id > \? AND customer_name = \? AND status_kyc = 'paid' ORDER BY request_id/.test(s))
    return T.b_req.filter((r) => r.request_id > p[0] && r.customer_name === p[1] && r.status_kyc === "paid").sort((a, b) => a.request_id - b.request_id).map((r) => ({ request_id: r.request_id }));
  if (/^SELECT note FROM user_kyc_request WHERE request_id = \?/.test(s)) return T.a_req.filter((r) => r.request_id === p[0]);
  if (/^UPDATE user_kyc_request SET status_kyc = 'paid'/.test(s)) { let n = 0; T.b_req.forEach((r) => { if (r.customer_name === p[0]) { r.status_kyc = "paid"; n++; } }); return { affectedRows: n }; }
  if (/^DELETE FROM user_kyc_request/.test(s)) { const n = T.b_req.length; T.b_req = T.b_req.filter((r) => r.customer_name !== p[0]); return { affectedRows: n - T.b_req.length }; }
  if (/FROM reuse_stage_log WHERE client_id = \?/.test(s)) return T.b_reuse.filter((r) => r.client_id === p[0] && r.ts_ms >= p[1] * 1000 && r.ts_ms <= p[2] * 1000);
  if (/FROM bundle_access_log WHERE user_id = \?/.test(s)) return T.a_access.filter((r) => r.user_id === p[0] && r.ts_ms >= p[1] * 1000 && r.ts_ms <= p[2] * 1000);
  // ---- dipakai layanan tiruan ----
  if (s === "SVC GET_REQ") return T[p[0]].filter((r) => r.request_id === Number(p[1]));
  if (s === "SVC SET_REQ") { const r = T[p[0]].find((x) => x.request_id === Number(p[1])); if (r) Object.assign(r, p[2]); return { affectedRows: r ? 1 : 0 }; }
  if (s === "SVC UPSERT_PROFILE") { const t = T[p[0]]; let r = t.find((x) => x.user_id === p[1]); if (!r) t.push((r = { user_id: p[1] })); Object.assign(r, p[2]); return { affectedRows: 1 }; }
  if (s === "SVC ADD_PART") { T.participants.push({ client: p[0], bank: p[1] }); return { affectedRows: 1 }; }
  if (s === "SVC PARTS") return T.participants.filter((x) => x.client === Number(p[0])).map((x) => x.bank);
  if (s === "SVC LOG_REUSE") { T.b_reuse.push({ id: seq.reuse++, ...p[0], ts_ms: Date.now() }); return { affectedRows: 1 }; }
  if (s === "SVC LOG_ACCESS") { T.a_access.push({ id: seq.access++, ...p[0], ts_ms: Date.now() }); return { affectedRows: 1 }; }
  throw new Error(`SQL tiruan tidak dikenal (${db}): ${s.slice(0, 140)}`);
}

http.createServer((rq, rs) => {
  let b = "";
  rq.on("data", (c) => (b += c));
  rq.on("end", () => {
    try {
      const { db, sql, params } = JSON.parse(b);
      const out = handle(db, sql, params || []);
      rs.end(JSON.stringify({ ok: true, out }));
    } catch (e) {
      rs.end(JSON.stringify({ ok: false, error: e.message }));
    }
  });
}).listen(7777, () => console.log("fakedb :7777"));
