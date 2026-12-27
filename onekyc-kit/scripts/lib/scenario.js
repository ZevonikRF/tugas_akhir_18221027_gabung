// lib/scenario.js
// -----------------------------------------------------------------------------
// Penyiapan data uji: onboarding nasabah di Home Bank (Bank A), pembayaran
// (Bank B menjadi peserta on-chain), dan pembuatan baris re-use 'paid' secara
// batch. Dipakai oleh prepare-scenario.js dan skrip evaluasi NF01–NF04.
// -----------------------------------------------------------------------------
const crypto = require("crypto");
const { CFG, log } = require("./common");

const rowName = (client) => `Reuse Load ${client}`;

async function post(url, body, timeoutMs = 120000) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, json, text };
}

function dataUri(mime, kb) {
  return `data:${mime};base64,` + crypto.randomBytes(Math.round((kb * 1024 * 3) / 4)).toString("base64");
}

// central       -> decrypt_key ada di Customer Portal
// per_recipient -> amplop (DEK terbungkus) ada di Home Bank
async function detectOnboardMode(db, client) {
  const [[cpRow]] = await db.cp.query(`SELECT * FROM user_profiles WHERE user_id = ?`, [client]);
  const [[aRow]] = await db.a.query(`SELECT * FROM user_profiles WHERE user_id = ?`, [client]);
  if (cpRow && cpRow.decrypt_key) return "central";
  if (aRow && Number(aRow.is_home_bank) === 1 && aRow.wrapped_dek) return "per_recipient";
  return null;
}

// Nomor client baru yang belum dipakai di Customer Portal maupun Bank A/B.
async function freshClientId(db, from = 1000) {
  const [[c]] = await db.cp.query(`SELECT COALESCE(MAX(id), 0) AS m FROM users_credential`);
  const [[a]] = await db.a.query(`SELECT COALESCE(MAX(client_id), 0) AS m FROM user_kyc_request`);
  const [[b]] = await db.b.query(`SELECT COALESCE(MAX(client_id), 0) AS m FROM user_kyc_request`);
  return Math.max(from, Number(c.m), Number(a.m), Number(b.m)) + 1;
}

/**
 * Onboarding satu nasabah di Home Bank lalu (opsional) pembayaran oleh Bank B.
 * @returns {{client, mode, requestId, warning, payRequestId}}
 *   allowWarning: true -> send-to-chain yang mengembalikan `warning` (sinkronisasi
 *   Customer Portal gagal) tidak dianggap galat (uji onboarding saat CP mati).
 */
async function onboard(db, { client, docKb = 150, pay = true, expectMode, allowWarning = false, quiet = false }) {
  const say = quiet ? () => {} : log;
  await db.cp.query(
    `INSERT IGNORE INTO users_credential (id, name, email, phone, password, verified, verified_at)
     VALUES (?, ?, ?, '0800000000', 'not-used', 1, NOW())`,
    [client, `Nasabah Uji ${client}`, `nasabah${client}@uji.local`]
  ).catch((e) => { if (!allowWarning) throw e; });
  await db.cp.query(`INSERT IGNORE INTO user_profiles (user_id) VALUES (?)`, [client]).catch((e) => { if (!allowWarning) throw e; });

  const [ins] = await db.a.query(
    `INSERT INTO user_kyc_request
       (client_id, customer_name, customer_email, customer_phone, customer_ktp, customer_kyc, status_kyc, status_request, home_bank_code)
     VALUES (?, ?, ?, '0800000000', ?, ?, 'verified', 'new', 'BANK_A')`,
    [client, `Nasabah Uji ${client}`, `nasabah${client}@uji.local`, dataUri("image/png", docKb / 3), dataUri("application/pdf", (docKb * 2) / 3)]
  );
  const s2c = await post(`${CFG.bankA}/kyc-requests/${ins.insertId}/send-to-chain`);
  if (s2c.json && s2c.json.message === "Already on chain") {
    throw new Error(`Client ${client} sudah pernah di-onboard. Pakai nomor client baru.`);
  }
  const warning = (s2c.json && s2c.json.warning) || null;
  if (s2c.status !== 200 || (warning && !allowWarning)) {
    throw new Error(`send-to-chain gagal/peringatan: ${s2c.status} ${s2c.text.slice(0, 300)}`);
  }
  say(`Onboarding client ${client}: request ${ins.insertId}, tx ${s2c.json && s2c.json.txHash}${warning ? ` (peringatan: ${warning})` : ""}`);

  const mode = await detectOnboardMode(db, client);
  if (!mode && !allowWarning) {
    const [[req]] = await db.a.query(`SELECT note FROM user_kyc_request WHERE request_id = ?`, [ins.insertId]);
    throw new Error(
      `Onboarding client ${client} TIDAK lengkap: kunci tidak ada di Customer Portal dan amplop tidak ada di Home Bank.\n` +
      `  Catatan Bank A: ${req && req.note}`
    );
  }
  if (expectMode && mode && expectMode !== mode) {
    throw new Error(`Diharapkan mode ${expectMode}, tetapi client ${client} di-onboard dalam mode ${mode}. Periksa KEY_MODE.`);
  }

  let payRequestId = null;
  if (pay) payRequestId = await payAsBankB(db, client, { quiet });
  return { client, mode, requestId: ins.insertId, warning, payRequestId };
}

async function payAsBankB(db, client, { quiet = false } = {}) {
  const [pr] = await db.b.query(
    `INSERT INTO user_kyc_request (client_id, customer_name, status_request, status_kyc, home_bank_code)
     VALUES (?, ?, 'reuse_kyc', 'submitted', 'BANK_A')`,
    [client, `Nasabah Uji ${client}`]
  );
  let pay = await post(`${CFG.bankB}/kyc-requests/${pr.insertId}/pay`);
  if (pay.status === 400) pay = await post(`${CFG.bankB}/kyc-requests/${pr.insertId}/pay`, { amount: "1000000000000000000" });
  if (pay.status !== 200) throw new Error(`pay gagal: ${pay.status} ${pay.text.slice(0, 300)}`);
  if (!quiet) log(`Pay Bank B OK untuk client ${client} (request ${pr.insertId})`);
  return pr.insertId;
}

/**
 * Membuat n baris re-use berstatus 'paid' di Bank B secara batch.
 * ID dibaca kembali dengan request_id > MAX sebelum insert, sehingga tidak
 * bergantung pada urutan auto-increment.
 */
async function createPaidRows(db, client, n, { batch = 1000 } = {}) {
  const name = rowName(client);
  const [[mx]] = await db.b.query(`SELECT COALESCE(MAX(request_id), 0) AS m FROM user_kyc_request`);
  for (let done = 0; done < n; done += batch) {
    const k = Math.min(batch, n - done);
    const values = new Array(k).fill("(?, ?, 'reuse_kyc', 'paid', 'BANK_A')").join(", ");
    const params = [];
    for (let i = 0; i < k; i++) params.push(client, name);
    await db.b.query(
      `INSERT INTO user_kyc_request (client_id, customer_name, status_request, status_kyc, home_bank_code) VALUES ${values}`,
      params
    );
  }
  const [rows] = await db.b.query(
    `SELECT request_id FROM user_kyc_request
      WHERE request_id > ? AND customer_name = ? AND status_kyc = 'paid' ORDER BY request_id`,
    [Number(mx.m), name]
  );
  if (rows.length < n) throw new Error(`Hanya ${rows.length} dari ${n} baris terbaca kembali.`);
  return rows.slice(0, n).map((r) => r.request_id);
}

async function resetRows(db, client) {
  const [r] = await db.b.query(
    `UPDATE user_kyc_request SET status_kyc = 'paid' WHERE status_request = 'reuse_kyc' AND customer_name = ?`,
    [rowName(client)]
  );
  return r.affectedRows;
}

async function purgeRows(db, client) {
  const [r] = await db.b.query(
    `DELETE FROM user_kyc_request WHERE status_request = 'reuse_kyc' AND customer_name = ?`,
    [rowName(client)]
  );
  return r.affectedRows;
}

function idsCsv(ids) {
  return "requestId\n" + ids.join("\n") + "\n";
}

// Satu panggilan re-use langsung (tanpa k6), untuk uji keamanan/onboarding.
async function reuseOnce(requestId, timeoutMs = 60000) {
  const t0 = Date.now();
  try {
    const r = await post(`${CFG.bankB}/kyc-requests/${requestId}/fetch-and-verify-reuse`, null, timeoutMs);
    const b = r.json || {};
    return {
      requestId, status: r.status, ok: r.status === 200 && b.match === true,
      match: b.match, stage: b.stage || (r.status === 200 && b.match === false ? "hash_mismatch" : null),
      error: b.error || null, detail: typeof b.detail === "string" ? b.detail : b.detail ? JSON.stringify(b.detail) : null,
      ms: Date.now() - t0,
    };
  } catch (e) {
    return { requestId, status: 0, ok: false, stage: "client", error: e.message, ms: Date.now() - t0 };
  }
}

module.exports = {
  rowName, post, detectOnboardMode, freshClientId, onboard, payAsBankB,
  createPaidRows, resetRows, purgeRows, idsCsv, reuseOnce,
};
