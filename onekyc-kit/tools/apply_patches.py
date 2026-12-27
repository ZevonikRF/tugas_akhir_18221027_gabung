#!/usr/bin/env python3
"""Terapkan saklar KEY_MODE (as-is / to-be) ke repo backend One KYC.

Pemakaian:
    python3 apply_patches.py <folder berisi TA-*-BE-main>

Repo yang diharapkan:
    TA-Bank-A-Portal-BE-main, TA-Bank-B-Portal-BE-main, TA-Customer-Portal-BE-main

Setiap penggantian wajib cocok tepat satu kali; bila tidak, skrip berhenti
tanpa menulis apa pun ke berkas tersebut. Penanda "[ONEKYC-TOBE]" dipakai
untuk mendeteksi repo yang sudah dipatch.
"""
import re
import shutil
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parent.parent
SHARED = KIT / "backend-shared"
MARK = "[ONEKYC-TOBE]"


class PatchError(Exception):
    pass


def sub_once(text, pattern, repl, label, regex=False, region=None):
    """Ganti tepat satu kemunculan. region=(start_marker, end_marker) membatasi area."""
    lo, hi = 0, len(text)
    if region:
        lo = text.find(region[0])
        if lo < 0:
            raise PatchError(f"{label}: penanda wilayah awal tidak ditemukan")
        hi = text.find(region[1], lo)
        if hi < 0:
            raise PatchError(f"{label}: penanda wilayah akhir tidak ditemukan")
    seg = text[lo:hi]
    if regex:
        n = len(re.findall(pattern, seg))
        if n != 1:
            raise PatchError(f"{label}: diharapkan 1 kecocokan, ditemukan {n}")
        seg = re.sub(pattern, lambda m: repl if not callable(repl) else repl(m), seg, count=1)
    else:
        n = seg.count(pattern)
        if n != 1:
            raise PatchError(f"{label}: diharapkan 1 kecocokan, ditemukan {n}")
        seg = seg.replace(pattern, repl, 1)
    return text[:lo] + seg + text[hi:]


def patch_file(path, edits):
    text = path.read_text(encoding="utf-8")
    if MARK in text:
        print(f"  - {path.name}: sudah dipatch, dilewati")
        return
    for e in edits:
        text = sub_once(text, **e)
    path.write_text(text, encoding="utf-8")
    print(f"  + {path.name}: {len(edits)} perubahan")


def copy_shared(src_dir, dst_root):
    for f in src_dir.rglob("*.js"):
        rel = f.relative_to(src_dir)
        dst = dst_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dst)
        print(f"  + {rel} (baru)")


# ---------------------------------------------------------------- BANK
REUSE_ROUTE = ('"/kyc-requests/:id/fetch-and-verify-reuse"', "app.put(")

REUSE_BLOCK = r'''      // ===== [ONEKYC-TOBE] Ambil kunci + bundle + dekripsi sesuai KEY_MODE =====
      // central       : minta decrypt_key ke Customer Portal (perilaku as-is)
      // per_recipient : DEK dibungkus Gateway untuk kunci publik bank ini (to-be)
      let decryptedKtpDataUri, decryptedKycDataUri;
      const reuseTimings = {};
      try {
        const acquired = await acquireAndDecryptBundle({
          clientId,
          homeBankCode: actualHomeBankCode,
          requesterAddress: thisBankSignerAddress,
          gatewayUrlFor: getGatewayApiBaseUrl,
          timings: reuseTimings,
        });
        decryptedKtpDataUri = acquired.ktpData;
        decryptedKycDataUri = acquired.kycData;
      } catch (e) {
        console.error(`[ONEKYC-TOBE] Re-use gagal pada tahap ${e.stage || "unknown"}:`, e.message, e.detail || "");
        logReuseStages({
          requestId, clientId, ok: false, errorStage: e.stage || "unknown",
          timings: reuseTimings, totalMs: performance.now() - startTime,
        });
        return res.status(e.httpStatus || 500).json({
          error: e.message, detail: e.detail, stage: e.stage, keyMode: KEY_MODE(), timings: reuseTimings,
        });
      }
      // ===== [ONEKYC-TOBE] akhir =====

'''


def bank_edits_index():
    return [
        dict(label="index: require",
             pattern='const { aesEncrypt, aesDecrypt } = require("./utils/cryptoUtils");',
             repl='const { aesEncrypt, aesDecrypt } = require("./utils/cryptoUtils");\n'
                  '// [ONEKYC-TOBE] saklar arsitektur as-is / to-be\n'
                  'const { KEY_MODE } = require("./utils/keyEnvelope");\n'
                  'const { acquireAndDecryptBundle, logReuseStages } = require("./utils/reuseFetch");\n'
                  'console.log(`[ONEKYC-TOBE] KEY_MODE = ${KEY_MODE()}`);'),
        dict(label="index: blok kunci+bundle+dekripsi",
             pattern=r"(?s)[ \t]*// 1\. Securely request the customerDecryptKey.*?(?=[ \t]*// 6\. Store decrypted data URIs)",
             repl=REUSE_BLOCK, regex=True, region=REUSE_ROUTE),
        dict(label="index: waktu hash mulai",
             pattern=r"([ \t]*)const localHashKtp = ethers\.keccak256\(",
             repl=lambda m: f"{m.group(1)}const tHash0 = performance.now(); // [ONEKYC-TOBE]\n"
                            f"{m.group(1)}const localHashKtp = ethers.keccak256(",
             regex=True, region=REUSE_ROUTE),
        dict(label="index: waktu hash selesai",
             pattern=r"([ \t]*)let finalStatusKyc = match \?",
             repl=lambda m: f"{m.group(1)}reuseTimings.t_hash_ms = +(performance.now() - tHash0).toFixed(3); // [ONEKYC-TOBE]\n"
                            f"{m.group(1)}let finalStatusKyc = match ?",
             regex=True, region=REUSE_ROUTE),
        dict(label="index: respons sukses",
             pattern=r"([ \t]*)res\.json\(\{\n(\s*)match,\n",
             repl=lambda m: (f"{m.group(1)}logReuseStages({{ requestId, clientId, ok: match, "
                             f"errorStage: match ? null : \"hash_mismatch\", timings: reuseTimings, "
                             f"totalMs: performance.now() - startTime }}); // [ONEKYC-TOBE]\n"
                             f"{m.group(1)}res.json({{\n{m.group(2)}match,\n"
                             f"{m.group(2)}keyMode: KEY_MODE(), // [ONEKYC-TOBE]\n"
                             f"{m.group(2)}timings: reuseTimings, // [ONEKYC-TOBE]\n"),
             regex=True, region=REUSE_ROUTE),
    ]


def bank_edits_tochain():
    return [
        dict(label="toChain: require",
             pattern="const queryAsync = util.promisify(connection.query).bind(connection);",
             repl="const queryAsync = util.promisify(connection.query).bind(connection);\n"
                  "// [ONEKYC-TOBE] saklar arsitektur as-is / to-be\n"
                  'const { KEY_MODE } = require("./utils/keyEnvelope");\n'
                  'const { storeEnvelopeAndSyncStatus } = require("./utils/homeBankEnvelope");'),
        dict(label="toChain: sinkronisasi bundle",
             pattern=r"([ \t]*)await syncBundleWithCustomerPortal\(\s*client_id,\s*finalCustomerKtp,\s*finalCustomerKyc,\s*process\.env\.THIS_BANK_IDENTIFIER\s*\);",
             repl=lambda m: (
                 f"{m.group(1)}// [ONEKYC-TOBE] as-is: kirim data mentah ke CP | to-be: enkripsi di Home Bank, kirim status saja\n"
                 f"{m.group(1)}if (KEY_MODE() === \"per_recipient\") {{\n"
                 f"{m.group(1)}  await storeEnvelopeAndSyncStatus(\n"
                 f"{m.group(1)}    client_id,\n"
                 f"{m.group(1)}    finalCustomerKtp,\n"
                 f"{m.group(1)}    finalCustomerKyc,\n"
                 f"{m.group(1)}    onChainResult.version ?? onChainVersionCount + 1,\n"
                 f"{m.group(1)}    process.env.THIS_BANK_IDENTIFIER\n"
                 f"{m.group(1)}  );\n"
                 f"{m.group(1)}}} else {{\n"
                 f"{m.group(1)}  await syncBundleWithCustomerPortal(\n"
                 f"{m.group(1)}    client_id,\n"
                 f"{m.group(1)}    finalCustomerKtp,\n"
                 f"{m.group(1)}    finalCustomerKyc,\n"
                 f"{m.group(1)}    process.env.THIS_BANK_IDENTIFIER\n"
                 f"{m.group(1)}  );\n"
                 f"{m.group(1)}}}"),
             regex=True),
    ]


def bank_edits_gateway():
    return [
        dict(label="gateway: require",
             pattern=r'(const artifact = require\("\.\./abi/KycRegistryV3\.json"\);[^\n]*\n)',
             repl=lambda m: (m.group(1) +
                             "// [ONEKYC-TOBE] saklar arsitektur as-is / to-be\n"
                             'const { KEY_MODE } = require("../utils/keyEnvelope");\n'
                             'const { serveEnvelope, servePreview } = require("./perRecipient");\n'),
             regex=True),
        dict(label="gateway: cabang to-be",
             pattern=r"([ \t]*)connection\.query\(ENCRYPTED_BUNDLE_SQL, \[clientId\]",
             repl=lambda m: (
                 f"{m.group(1)}// [ONEKYC-TOBE] to-be: cek peserta on-chain + bungkus DEK untuk bank peminta\n"
                 f"{m.group(1)}if (KEY_MODE() === \"per_recipient\") {{\n"
                 f"{m.group(1)}  return serveEnvelope(req, res, {{\n"
                 f"{m.group(1)}    clientId,\n"
                 f"{m.group(1)}    requester: originalRequesterAddress,\n"
                 f"{m.group(1)}    selfAddress: myGatewayIdentityAddress,\n"
                 f"{m.group(1)}    contract,\n"
                 f"{m.group(1)}    provider,\n"
                 f"{m.group(1)}  }});\n"
                 f"{m.group(1)}}}\n"
                 f"{m.group(1)}connection.query(ENCRYPTED_BUNDLE_SQL, [clientId]"),
             regex=True),
        dict(label="gateway: endpoint pratinjau",
             pattern="app.listen(PORT, () => {",
             repl="// [ONEKYC-TOBE] pratinjau data nasabah untuk Customer Portal (revisi KF-CP-09)\n"
                  'app.get("/customer-preview/:clientId", servePreview);\n'
                  "console.log(`[ONEKYC-TOBE] Gateway KEY_MODE = ${KEY_MODE()}`);\n\n"
                  "app.listen(PORT, () => {"),
    ]


# ---------------------------------------------------------------- CUSTOMER PORTAL
GONE = ('if (isPerRecipient()) { // [ONEKYC-TOBE]\n'
        '      return res.status(410).json({ error: "Gone: KEY_MODE=per_recipient. Customer Portal tidak lagi menyimpan atau melepas kunci/data KYC." });\n'
        '    }\n')

SYNC_STATUS_ROUTE = r'''
/**
 * [ONEKYC-TOBE] POST /internal/sync-kyc-status
 * Pengganti /sync-kyc-bundle pada KEY_MODE=per_recipient.
 * Home Bank hanya mengirim status dan versi KYC, TANPA data mentah dan TANPA kunci.
 */
router.post("/sync-kyc-status", authenticateBankRequest, async (req, res) => {
  const { userId, kycStatus, kycVersion } = req.body;
  if (!userId || !kycStatus) {
    return res.status(400).json({ error: "Missing userId or kycStatus" });
  }
  try {
    const [profile] = await queryAsync(
      `SELECT first_bank_code FROM user_profiles WHERE user_id = ?`,
      [userId]
    );
    if (!profile) {
      return res.status(404).json({ error: "User profile does not exist in Customer Portal." });
    }
    await queryAsync(
      `UPDATE user_profiles
          SET first_bank_code = COALESCE(first_bank_code, ?),
              kyc_status = ?, kyc_version = ?, updated_at = NOW()
        WHERE user_id = ?`,
      [req.requestingBankId, kycStatus, kycVersion ?? null, userId]
    );
    return res.json({ success: true });
  } catch (err) {
    console.error(`[CP - /internal/sync-kyc-status] Error for user ${userId}:`, err);
    return res.status(500).json({ error: "Failed to sync KYC status.", detail: err.message });
  }
});

module.exports = router;'''

PREVIEW_TOBE = r'''    // [ONEKYC-TOBE] to-be: data tidak disimpan di Customer Portal, ambil dari Gateway Home Bank
    if (isPerRecipient()) {
      const [p] = await queryAsync(
        `SELECT first_bank_code FROM user_profiles WHERE user_id = ?`,
        [uid]
      );
      const gw = p && p.first_bank_code ? getGatewayBaseUrl(p.first_bank_code) : null;
      if (!gw) {
        return res.status(404).json({ error: "No decryptable documents found for this user." });
      }
      const gwRes = await fetch(`${gw}/customer-preview/${uid}`, {
        headers: { "X-API-Key": process.env.CP_PREVIEW_API_KEY || "" },
      });
      if (!gwRes.ok) {
        return res.status(gwRes.status === 404 ? 404 : 502).json({ error: "Failed to fetch documents from Home Bank." });
      }
      const preview = await gwRes.json();
      res.setHeader("Cache-Control", "no-store");
      return res.json({ ktpData: preview.ktpData, kycData: preview.kycData });
    }
'''


def cp_edits_internal():
    return [
        dict(label="internal: require",
             pattern='const crypto = require("crypto");',
             repl='const crypto = require("crypto");\n'
                  'const { isPerRecipient } = require("../utils/keyMode"); // [ONEKYC-TOBE]'),
        dict(label="internal: request-decryption-key 410",
             pattern=r'(\s*"/request-decryption-key",\s*authenticateBankRequest,\s*async \(req, res\) => \{\n)',
             repl=lambda m: m.group(1) + "    " + GONE, regex=True),
        dict(label="internal: sync-kyc-bundle 410",
             pattern='router.post("/sync-kyc-bundle", authenticateBankRequest, async (req, res) => {\n',
             repl='router.post("/sync-kyc-bundle", authenticateBankRequest, async (req, res) => {\n  ' + GONE),
        dict(label="internal: sync-kyc-status",
             pattern="module.exports = router;", repl=SYNC_STATUS_ROUTE),
    ]


def cp_edits_account():
    return [
        dict(label="account: require",
             pattern='const { getBankApiBaseUrl } = require("../utils/bankHelper");',
             repl='const { getBankApiBaseUrl } = require("../utils/bankHelper");\n'
                  'const { isPerRecipient, getGatewayBaseUrl } = require("../utils/keyMode"); // [ONEKYC-TOBE]'),
        dict(label="account: pratinjau to-be",
             pattern=r'(?s)(// POST /account/profile/view \(Securely returns decrypted data after PIN auth\)\n'
                     r'router\.post\("/profile/view", isPinVerified, async \(req, res\) => \{\n'
                     r'.*?\n  try \{\n)',
             repl=lambda m: m.group(1) + PREVIEW_TOBE, regex=True),
        dict(label="account: SELECT profil",
             pattern="`SELECT user_id, first_bank_code, encrypted_bundle, decrypt_key FROM user_profiles WHERE user_id = ?`,",
             repl="isPerRecipient() // [ONEKYC-TOBE]\n"
                  "        ? `SELECT user_id, first_bank_code, kyc_status FROM user_profiles WHERE user_id = ?`\n"
                  "        : `SELECT user_id, first_bank_code, encrypted_bundle, decrypt_key FROM user_profiles WHERE user_id = ?`,"),
        dict(label="account: self-heal hanya as-is",
             pattern="if (userProfile.encrypted_bundle && !userProfile.decrypt_key) {",
             repl="if (!isPerRecipient() && userProfile.encrypted_bundle && !userProfile.decrypt_key) { // [ONEKYC-TOBE]"),
        dict(label="account: hasEncryptedBundle",
             pattern="hasEncryptedBundle: !!userProfile.encrypted_bundle,",
             repl="hasEncryptedBundle: isPerRecipient() // [ONEKYC-TOBE]\n"
                  "        ? userProfile.kyc_status === \"success\"\n"
                  "        : !!userProfile.encrypted_bundle,"),
    ]


def cp_edits_index():
    return [
        dict(label="cp index: batas body",
             pattern="app.use(bodyParser.json());",
             repl="// [ONEKYC-TOBE] Batas bawaan body-parser 100 KB membuat sinkronisasi data mentah KTP/KYC\n"
                  "// pada mode as-is gagal (HTTP 413) untuk dokumen realistis. Disamakan dengan backend bank (50mb).\n"
                  "// Berlaku sama di kedua mode; mode to-be tidak lagi mengirim data besar ke Customer Portal.\n"
                  'app.use(bodyParser.json({ limit: "50mb" }));'),
    ]


def cp_edits_auth():
    return [
        dict(label="auth: require",
             pattern=r'(const router = express\.Router\(\);\n)',
             repl=lambda m: m.group(1) + 'const { isPerRecipient } = require("./utils/keyMode"); // [ONEKYC-TOBE]\n',
             regex=True),
        dict(label="auth: init profil",
             pattern=r"const initUserProfileSql = `\s*INSERT IGNORE INTO user_profiles \(user_id, first_bank_code, encrypted_bundle, decrypt_key\)\s*VALUES \(\?, NULL, NULL, NULL\)\s*`;",
             repl=("const initUserProfileSql = isPerRecipient() // [ONEKYC-TOBE]\n"
                   "              ? `INSERT IGNORE INTO user_profiles (user_id, first_bank_code) VALUES (?, NULL)`\n"
                   "              : `INSERT IGNORE INTO user_profiles (user_id, first_bank_code, encrypted_bundle, decrypt_key) VALUES (?, NULL, NULL, NULL)`;"),
             regex=True),
    ]


def main(root):
    root = Path(root)
    repos = {
        "A": root / "TA-Bank-A-Portal-BE-main",
        "B": root / "TA-Bank-B-Portal-BE-main",
        "CP": root / "TA-Customer-Portal-BE-main",
    }
    for k, p in repos.items():
        if not p.is_dir():
            raise SystemExit(f"Folder tidak ditemukan: {p}")
    try:
        for k in ("A", "B"):
            r = repos[k]
            print(f"[Bank {k}] {r.name}")
            patch_file(r / "index.js", bank_edits_index())
            patch_file(r / "toChain.js", bank_edits_tochain())
            patch_file(r / "gateaway" / "index.js", bank_edits_gateway())
            copy_shared(SHARED / "bank", r)
        r = repos["CP"]
        print(f"[Customer Portal] {r.name}")
        patch_file(r / "routes" / "internalRoutes.js", cp_edits_internal())
        patch_file(r / "routes" / "accountRoutes.js", cp_edits_account())
        patch_file(r / "authRoutes.js", cp_edits_auth())
        patch_file(r / "index.js", cp_edits_index())
        copy_shared(SHARED / "customer-portal", r)
    except PatchError as e:
        raise SystemExit(f"GAGAL: {e}")
    print("Selesai.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
