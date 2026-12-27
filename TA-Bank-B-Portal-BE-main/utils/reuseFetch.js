// utils/reuseFetch.js
// -----------------------------------------------------------------------------
// [ONEKYC-TOBE] Langkah "ambil kunci + ambil bundle + dekripsi" pada rute
// POST /kyc-requests/:id/fetch-and-verify-reuse, untuk kedua mode.
//
//   central (as-is)      : minta decrypt_key ke Customer Portal, ambil bundle
//                          (teks hex) dari Gateway Home Bank, AES-256-CBC.
//                          Logika dan status HTTP sama dengan kode asli.
//   per_recipient (to-be): ambil amplop JSON dari Gateway Home Bank, buka DEK
//                          dengan kunci privat bank ini, AES-256-GCM.
//
// Setiap tahap diberi stempel waktu (KF-EV-01) di objek `timings`.
// -----------------------------------------------------------------------------
const { performance } = require("perf_hooks");
const jwt = require("jsonwebtoken");
const fetch = require("node-fetch");
const connection = require("../dbConnection");
const { aesDecrypt } = require("./cryptoUtils");
const { KEY_MODE, decryptBundle, unwrapWithOwnKey } = require("./keyEnvelope");

class StageError extends Error {
  constructor(stage, message, httpStatus = 500, detail) {
    super(message);
    this.stage = stage;
    this.httpStatus = httpStatus;
    this.detail = detail;
  }
}

async function timed(timings, key, fn) {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    timings[key] = +(performance.now() - t0).toFixed(3);
  }
}

function makeBadge(requesterAddress) {
  return jwt.sign(
    { address: requesterAddress },
    process.env.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH,
    { expiresIn: "5m" }
  );
}

async function fetchFromGateway(gatewayUrl, clientId, requesterAddress) {
  let resp;
  try {
    resp = await fetch(`${gatewayUrl}/kyc-files/${clientId}`, {
      headers: { Authorization: `Bearer ${makeBadge(requesterAddress)}` },
    });
  } catch (e) {
    // Gateway Home Bank tidak dapat dihubungi (skenario availability)
    throw new StageError("fetch", "Home Bank Gateway unreachable.", 502, e.code || e.message);
  }
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new StageError(
      "fetch",
      "Failed to fetch KYC bundle from Home Bank Gateway.",
      resp.status,
      body.error || body
    );
  }
  return resp;
}

// ---------- as-is ----------
async function acquireCentral({ clientId, gatewayUrl, requesterAddress, timings }) {
  const apiKey = process.env.CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK;
  const cpUrl = process.env.CUSTOMER_PORTAL_INTERNAL_API_URL;

  const decryptKey = await timed(timings, "t_key_ms", async () => {
    let cpResponse;
    try {
      cpResponse = await fetch(`${cpUrl}/request-decryption-key`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
        body: JSON.stringify({ userId: Number(clientId) }),
      });
    } catch (e) {
      throw new StageError("key", "Could not obtain necessary decryption key.", 500, e.message);
    }
    const keyData = await cpResponse.json().catch(() => ({}));
    if (!cpResponse.ok) {
      throw new StageError("key", "Failed to obtain decryption key from Customer Portal.", 502, keyData.error);
    }
    if (!keyData.decryptKey) {
      throw new StageError("key", "Could not obtain necessary decryption key.", 500,
        "Customer Portal did not return a valid decryption key.");
    }
    return keyData.decryptKey;
  });

  const bundleHex = await timed(timings, "t_fetch_ms", async () => {
    const resp = await fetchFromGateway(gatewayUrl, clientId, requesterAddress);
    const text = await resp.text();
    if (!text) throw new StageError("fetch", "Home Bank Gateway returned an empty KYC bundle.", 502);
    return text;
  });

  return timed(timings, "t_decrypt_ms", async () => {
    try {
      return JSON.parse(aesDecrypt(bundleHex, decryptKey));
    } catch (e) {
      throw new StageError("decrypt", "Failed to decrypt KYC bundle.", 500, e.message);
    }
  });
}

// ---------- to-be ----------
async function acquirePerRecipient({ clientId, gatewayUrl, requesterAddress, timings }) {
  const env = await timed(timings, "t_fetch_ms", async () => {
    const resp = await fetchFromGateway(gatewayUrl, clientId, requesterAddress);
    const body = await resp.json().catch(() => null);
    if (!body || !body.encryptedBundle || !body.wrappedDek) {
      throw new StageError("fetch", "Home Bank Gateway returned an invalid KYC envelope.", 502);
    }
    return body;
  });

  const dek = await timed(timings, "t_unwrap_ms", async () => {
    try {
      return unwrapWithOwnKey(env.wrappedDek);
    } catch (e) {
      throw new StageError("unwrap", "Failed to unwrap DEK with this bank's private key.", 500, e.message);
    }
  });

  return timed(timings, "t_decrypt_ms", async () => {
    try {
      return JSON.parse(
        decryptBundle(
          { ciphertextHex: env.encryptedBundle, ivHex: env.iv, authTagHex: env.authTag },
          dek
        )
      );
    } catch (e) {
      // termasuk kegagalan auth tag GCM (ciphertext diubah)
      throw new StageError("decrypt", "Failed to decrypt KYC bundle (auth tag invalid or data corrupted).", 500, e.message);
    }
  });
}

/**
 * @returns {Promise<{ktpData:string, kycData:string}>}
 */
async function acquireAndDecryptBundle({ clientId, homeBankCode, requesterAddress, gatewayUrlFor, timings }) {
  const gatewayUrl = gatewayUrlFor(homeBankCode);
  if (!gatewayUrl) {
    throw new StageError("config", `Configuration error for Home Bank Gateway (${homeBankCode}).`, 500);
  }
  const args = { clientId, gatewayUrl, requesterAddress, timings };
  const bundle = KEY_MODE() === "per_recipient" ? await acquirePerRecipient(args) : await acquireCentral(args);
  if (!bundle || !bundle.ktpData || !bundle.kycData) {
    throw new StageError("decrypt", "Failed to decrypt KYC bundle.", 500, "Decrypted bundle missing KTP or KYC data.");
  }
  return bundle;
}

// Pencatatan ke reuse_stage_log dilakukan tanpa menunggu (fire-and-forget)
// agar tidak menambah latensi respons. Bila tabel belum ada, hanya diberi peringatan.
function logReuseStages({ requestId, clientId, ok, errorStage = null, timings = {}, totalMs }) {
  const row = [
    requestId, clientId, KEY_MODE(), ok ? 1 : 0, errorStage,
    timings.t_key_ms ?? null, timings.t_fetch_ms ?? null, timings.t_unwrap_ms ?? null,
    timings.t_decrypt_ms ?? null, timings.t_hash_ms ?? null, +totalMs.toFixed(3),
  ];
  connection.query(
    `INSERT INTO reuse_stage_log
       (request_id, client_id, key_mode, ok, error_stage,
        t_key_ms, t_fetch_ms, t_unwrap_ms, t_decrypt_ms, t_hash_ms, t_total_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row,
    (err) => {
      if (err) console.warn("[ONEKYC-TOBE] reuse_stage_log tidak tertulis:", err.code || err.message);
    }
  );
}

module.exports = { acquireAndDecryptBundle, logReuseStages, StageError };
