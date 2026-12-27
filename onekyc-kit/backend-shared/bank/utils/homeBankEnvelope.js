// utils/homeBankEnvelope.js
// -----------------------------------------------------------------------------
// [ONEKYC-TOBE] Pengganti syncBundleWithCustomerPortal() pada KEY_MODE=per_recipient.
//
// As-is : Home Bank mengirim DATA MENTAH ke Customer Portal, Customer Portal
//         membuat kunci + bundle, lalu Home Bank menyimpan bundle kiriman CP.
// To-be : Home Bank mengenkripsi sendiri (DEK baru per versi), membungkus DEK
//         dengan KEK, menyimpan amplop di DB-nya, lalu hanya mengirim STATUS
//         ke Customer Portal (tanpa data mentah dan tanpa kunci).
// -----------------------------------------------------------------------------
const fetch = require("node-fetch");
const connection = require("../dbConnection");
const { encryptBundle, wrapWithKek } = require("./keyEnvelope");

function q(sql, params) {
  return new Promise((ok, nok) => connection.query(sql, params, (e, r) => (e ? nok(e) : ok(r))));
}

async function storeEnvelopeAndSyncStatus(userId, ktpDataUri, kycDataUri, version, bankIdentifier) {
  // 1. Enkripsi bundle di Home Bank
  const bundleJson = JSON.stringify({ ktpData: ktpDataUri, kycData: kycDataUri });
  const { dek, ciphertextHex, ivHex, authTagHex } = encryptBundle(bundleJson);
  const wrappedDek = wrapWithKek(dek);
  dek.fill(0);

  // 2. Simpan amplop di Permissioned DB Home Bank
  await q(
    `INSERT INTO user_profiles
       (user_id, encrypted_bundle, iv, auth_tag, wrapped_dek, key_wrap_alg, version, is_home_bank, updated_at)
     VALUES (?, ?, ?, ?, ?, 'KEK-AES-GCM', ?, 1, NOW())
     ON DUPLICATE KEY UPDATE
       encrypted_bundle = VALUES(encrypted_bundle), iv = VALUES(iv), auth_tag = VALUES(auth_tag),
       wrapped_dek = VALUES(wrapped_dek), key_wrap_alg = VALUES(key_wrap_alg),
       version = VALUES(version), is_home_bank = 1, updated_at = NOW()`,
    [userId, ciphertextHex, ivHex, authTagHex, wrappedDek, version]
  );

  // 3. Kirim status saja ke Customer Portal
  const url = `${process.env.CUSTOMER_PORTAL_INTERNAL_API_URL}/sync-kyc-status`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": process.env.CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK,
    },
    body: JSON.stringify({ userId: Number(userId), kycStatus: "success", kycVersion: version, bankCode: bankIdentifier }),
  });
  if (!resp.ok) {
    throw new Error(`Customer Portal status sync failed: ${resp.status} - ${await resp.text()}`);
  }
  return { success: true };
}

module.exports = { storeEnvelopeAndSyncStatus };
