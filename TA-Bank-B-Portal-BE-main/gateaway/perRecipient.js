// gateaway/perRecipient.js
// -----------------------------------------------------------------------------
// [ONEKYC-TOBE] Penyajian bundle oleh Gateway Home Bank pada KEY_MODE=per_recipient.
//
// Perbedaan dengan as-is:
//   1. Pemeriksaan peserta on-chain (getParticipatingBanks) dilakukan DI SINI,
//      karena pelepasan kunci kini terjadi di Gateway, bukan di Customer Portal.
//      (Pada as-is, Gateway menyajikan ciphertext ke peminta mana pun yang
//       memegang JWT; penjaga aksesnya ada di Customer Portal.)
//   2. DEK dibuka dengan KEK, lalu dibungkus dengan kunci publik bank peminta.
//      Meskipun JWT antarbank bisa dipalsukan (secret bersama), DEK hanya
//      dapat dibuka oleh pemilik kunci privat alamat yang diklaim.
// -----------------------------------------------------------------------------
const { performance } = require("perf_hooks");
const connection = require("../dbConnection");
const { unwrapWithKek, wrapForBank, getBankPublicKey, decryptBundle } = require("../utils/keyEnvelope");

const ENVELOPE_SQL = `SELECT encrypted_bundle, iv, auth_tag, wrapped_dek, version
                        FROM user_profiles WHERE user_id = ? AND is_home_bank = 1`;

function q(sql, params) {
  return new Promise((ok, nok) => connection.query(sql, params, (e, r) => (e ? nok(e) : ok(r))));
}

function logAccess({ userId, requester, purpose, result, reason, t0 }) {
  if (process.env.GATEWAY_ACCESS_LOG === "0") return;
  connection.query(
    `INSERT INTO bundle_access_log (user_id, key_mode, requester_address, purpose, result, reason, duration_ms)
     VALUES (?, 'per_recipient', ?, ?, ?, ?, ?)`,
    [userId, requester || null, purpose, result, reason || null, +(performance.now() - t0).toFixed(3)],
    (err) => err && console.warn("[ONEKYC-TOBE] bundle_access_log tidak tertulis:", err.code || err.message)
  );
}

async function loadEnvelope(clientId) {
  const rows = await q(ENVELOPE_SQL, [clientId]);
  if (!rows.length || !rows[0].encrypted_bundle || !rows[0].wrapped_dek) return null;
  return rows[0];
}

// GET /kyc-files/:clientId  (dipanggil setelah authMw dan setelah Gateway
// memastikan dirinya adalah Home Bank nasabah ini)
async function serveEnvelope(req, res, { clientId, requester, selfAddress, contract, provider }) {
  const t0 = performance.now();
  const deny = (status, reason) => {
    logAccess({ userId: clientId, requester, purpose: "reuse", result: "denied", reason, t0 });
    return res.status(status).json({ error: reason });
  };
  try {
    if (requester !== selfAddress) {
      const banks = (await contract.getParticipatingBanks(clientId)).map((a) => a.toLowerCase());
      if (!banks.includes(requester)) {
        return deny(403, "Access Denied: requesting bank is not a paying participant for this client (on-chain).");
      }
    }
    const pubKey = await getBankPublicKey(requester, provider);
    if (!pubKey) return deny(403, "Access Denied: requesting bank has no registered encryption public key.");

    const env = await loadEnvelope(clientId);
    if (!env) return deny(404, "KYC envelope not found for this client in Home Bank DB.");

    const dek = unwrapWithKek(env.wrapped_dek);
    const wrappedDek = wrapForBank(dek, pubKey);
    dek.fill(0);

    logAccess({ userId: clientId, requester, purpose: "reuse", result: "granted", t0 });
    return res.json({
      keyMode: "per_recipient",
      alg: "AES-256-GCM+RSA-OAEP-256",
      version: env.version,
      encryptedBundle: env.encrypted_bundle,
      iv: env.iv,
      authTag: env.auth_tag,
      wrappedDek,
    });
  } catch (e) {
    console.error("[ONEKYC-TOBE Gateway] serveEnvelope error:", e);
    logAccess({ userId: clientId, requester, purpose: "reuse", result: "error", reason: e.message.slice(0, 250), t0 });
    return res.status(500).json({ error: "Gateway failed to prepare KYC envelope.", detail: e.message });
  }
}

// GET /customer-preview/:clientId  (revisi KF-CP-09)
// Hanya untuk Customer Portal (header X-API-Key = CP_PREVIEW_API_KEY).
// Data dikirim sekali untuk ditampilkan, tidak disimpan oleh Customer Portal.
async function servePreview(req, res) {
  const t0 = performance.now();
  const clientId = Number(req.params.clientId);
  const key = process.env.CP_PREVIEW_API_KEY;
  if (!key || req.header("X-API-Key") !== key) {
    logAccess({ userId: clientId || 0, requester: "customer-portal", purpose: "preview", result: "denied", reason: "bad api key", t0 });
    return res.status(401).json({ error: "Invalid preview API key." });
  }
  try {
    const env = await loadEnvelope(clientId);
    if (!env) return res.status(404).json({ error: "KYC envelope not found." });
    const dek = unwrapWithKek(env.wrapped_dek);
    const bundle = JSON.parse(
      decryptBundle({ ciphertextHex: env.encrypted_bundle, ivHex: env.iv, authTagHex: env.auth_tag }, dek)
    );
    dek.fill(0);
    logAccess({ userId: clientId, requester: "customer-portal", purpose: "preview", result: "granted", t0 });
    res.setHeader("Cache-Control", "no-store");
    return res.json({ ktpData: bundle.ktpData, kycData: bundle.kycData, version: env.version });
  } catch (e) {
    console.error("[ONEKYC-TOBE Gateway] servePreview error:", e);
    return res.status(500).json({ error: "Gateway failed to prepare preview.", detail: e.message });
  }
}

module.exports = { serveEnvelope, servePreview };
