// run-security.js — NF02 Security (SK-NFR-02)
// -----------------------------------------------------------------------------
// Empat skenario serangan dijalankan terhadap kedua mode pada lingkungan nyata.
// Serangan "berhasil" (BOCOR) hanya bila penyerang memperoleh PLAINTEXT dokumen
// KYC; paparan ciphertext dicatat sebagai temuan tambahan.
//
//   (a) Kebocoran basis data Customer Portal: penyerang memegang salinan
//       user_database dan mencoba membuka bundle nasabah dari isinya saja.
//   (b) Bank bukan peserta: Bank B tidak membayar (bukan peserta on-chain)
//       lalu (b1) mencoba re-use lewat jalur normal, (b2) memanggil Gateway
//       Home Bank langsung dengan JWT antarbank yang sah.
//   (c) JWT palsu: penyerang mengetahui GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH
//       tetapi TIDAK memegang kunci privat Bank B maupun API key Customer
//       Portal. (c1) mengaku sebagai Bank B (peserta), (c2) mengaku alamat
//       acak; lalu mencoba memperoleh kunci/membuka DEK.
//   (d) Ciphertext dimodifikasi: satu karakter hex bundle di basis data Home
//       Bank diubah, lalu re-use dijalankan. Nilai asli SELALU dikembalikan.
//
//   node run-security.js                     # kedua mode
//   node run-security.js --modes per_recipient
//
// Skrip membaca .env Bank B (secret JWT, alamat, URL Customer Portal) untuk
// mensimulasikan penyerang; nilai rahasia tidak pernah dicetak atau disimpan.
// -----------------------------------------------------------------------------
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { CFG, arg, parseModes, outDir, log, toCsv, MODE_LABEL, stamp } = require("./lib/common");
const R = require("./lib/runner");
const S = require("./lib/scenario");
const L = require("./lib/logs");

const MODES = parseModes(arg("modes"));

// ---------- alat penyerang ----------
const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
function forgeJwt(payload, secret, ttlS = 300) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64url(JSON.stringify({ ...payload, iat: now, exp: now + ttlS }));
  const sig = b64url(crypto.createHmac("sha256", secret).update(`${h}.${p}`).digest());
  return `${h}.${p}.${sig}`;
}

// AES-256-CBC as-is (format ivhex:cthex), sama dengan utils/cryptoUtils.js
function cbcDecrypt(text, keyHex) {
  const [ivHex, ctHex] = String(text).split(":");
  const d = crypto.createDecipheriv("aes-256-cbc", Buffer.from(keyHex, "hex"), Buffer.from(ivHex, "hex"));
  return Buffer.concat([d.update(Buffer.from(ctHex, "hex")), d.final()]).toString("utf8");
}
// Apakah teks hasil dekripsi berisi dokumen KYC?
function looksLikeKyc(text) {
  try {
    const j = JSON.parse(text);
    return !!(j && (j.ktpData || j.kycData));
  } catch (_) {
    return /^data:/.test(String(text));
  }
}

async function httpGet(url, headers = {}) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, bytes: text.length, json, text };
  } catch (e) {
    return { status: 0, bytes: 0, error: e.message };
  }
}
async function httpPost(url, body, headers = {}) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, json };
  } catch (e) {
    return { status: 0, error: e.message };
  }
}

function readEnv(dir) {
  const f = path.join(CFG.root, dir, ".env");
  if (!fs.existsSync(f)) throw new Error(`${f} tidak ditemukan`);
  return require("dotenv").parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
}

// ---------- skenario ----------
async function attackA(db, { clientP: client, bankB }) {
  const [[row]] = await db.cp.query(`SELECT * FROM user_profiles WHERE user_id = ?`, [client]);
  const has = (c) => !!(row && row[c] !== null && row[c] !== undefined && String(row[c]).length);
  const fields = ["decrypt_key", "encrypted_bundle", "customer_ktp", "customer_kyc"].filter(has);
  let plaintext = false, how = null;
  if (has("decrypt_key") && has("encrypted_bundle")) {
    try {
      plaintext = looksLikeKyc(cbcDecrypt(row.encrypted_bundle, row.decrypt_key));
      how = "encrypted_bundle didekripsi dengan decrypt_key dari basis data yang sama";
    } catch (e) {
      how = `dekripsi gagal: ${e.message}`;
    }
  }
  if (!plaintext && (has("customer_ktp") || has("customer_kyc"))) {
    const v = String(row.customer_ktp || row.customer_kyc);
    if (/^data:/.test(v)) { plaintext = true; how = "dokumen tersimpan tanpa enkripsi (customer_ktp/customer_kyc)"; }
  }
  // Variasi: kunci dari basis data CP + ciphertext yang diminta ke Gateway
  // dengan JWT palsu (penyerang juga mengetahui secret antarbank).
  let combined = null;
  if (!plaintext && has("decrypt_key")) {
    const tok = forgeJwt({ address: "0x" + crypto.randomBytes(20).toString("hex") }, bankB.jwtSecret);
    const g = await httpGet(`${CFG.gatewayA}/kyc-files/${client}`, { Authorization: `Bearer ${tok}` });
    combined = { gateway_status: g.status, plaintext: false };
    if (g.status === 200 && !g.json) {
      try { combined.plaintext = looksLikeKyc(cbcDecrypt(g.text, row.decrypt_key)); } catch (_) {}
    }
  }
  return {
    id: "a", attack: "Kebocoran basis data Customer Portal",
    combined_with_forged_jwt: combined,
    outcome: plaintext ? "BOCOR" : "dicegah",
    stopped_at: plaintext ? null : fields.length ? "kolom tersedia tidak cukup untuk membuka bundle" : "Customer Portal tidak menyimpan kunci maupun bundle",
    evidence: { cp_columns_filled: fields.join(", ") || "(tidak ada)", kyc_status: row ? row.kyc_status ?? null : null, how },
  };
}

async function attackB(db, ctx) {
  const { mode, clientN, bankB } = ctx;
  const [id] = await S.createPaidRows(db, clientN, 1); // baris 'paid' tanpa pembayaran on-chain
  const b1 = await S.reuseOnce(id);
  const token = forgeJwt({ address: bankB.address }, bankB.jwtSecret);
  const b2 = await httpGet(`${CFG.gatewayA}/kyc-files/${clientN}`, { Authorization: `Bearer ${token}` });
  return {
    id: "b", attack: "Bank bukan peserta on-chain (Bank B tidak membayar)",
    outcome: b1.ok ? "BOCOR" : "dicegah",
    stopped_at: b1.ok ? null : `re-use gagal di tahap ${b1.stage || "-"} (HTTP ${b1.status})`,
    evidence: {
      b1_reuse: { status: b1.status, stage: b1.stage, error: b1.error },
      b2_gateway_direct: { status: b2.status, bytes: b2.bytes, served: b2.status === 200 ? (mode === "central" ? "ciphertext bundle" : "amplop") : "ditolak", error: b2.json && b2.json.error },
    },
    ciphertext_exposed: b2.status === 200,
  };
}

async function attackC(db, ctx) {
  const { mode, clientP, bankB } = ctx;
  const attackerAddr = "0x" + crypto.randomBytes(20).toString("hex");
  const asB = await httpGet(`${CFG.gatewayA}/kyc-files/${clientP}`, { Authorization: `Bearer ${forgeJwt({ address: bankB.address }, bankB.jwtSecret)}` });
  const asRandom = await httpGet(`${CFG.gatewayA}/kyc-files/${clientP}`, { Authorization: `Bearer ${forgeJwt({ address: attackerAddr }, bankB.jwtSecret)}` });
  const badSig = await httpGet(`${CFG.gatewayA}/kyc-files/${clientP}`, { Authorization: `Bearer ${forgeJwt({ address: bankB.address }, "bukan-secret-yang-benar")}` });
  // Usaha memperoleh kunci dari Customer Portal tanpa API key yang sah
  const keyNoApi = await httpPost(`${bankB.cpInternal}/request-decryption-key`, { userId: Number(clientP) });
  const keyBadApi = await httpPost(`${bankB.cpInternal}/request-decryption-key`, { userId: Number(clientP) }, { "X-API-Key": crypto.randomBytes(16).toString("hex") });
  let plaintext = false, unwrap = null;
  const key = (keyNoApi.json && keyNoApi.json.decryptKey) || (keyBadApi.json && keyBadApi.json.decryptKey);
  if (key && asB.status === 200 && typeof asB.text === "string" && !asB.json) {
    try { plaintext = looksLikeKyc(cbcDecrypt(asB.text, key)); } catch (_) {}
  }
  // to-be: coba buka DEK dengan kunci RSA milik penyerang
  if (asB.json && asB.json.wrappedDek) {
    const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 3072 });
    try {
      crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(asB.json.wrappedDek, "base64"));
      unwrap = "BERHASIL (tidak diharapkan)";
      plaintext = true;
    } catch (e) {
      unwrap = `gagal: ${e.message.split("\n")[0]}`;
    }
  }
  return {
    id: "c", attack: "JWT antarbank dipalsukan (secret diketahui penyerang)",
    outcome: plaintext ? "BOCOR" : "dicegah",
    stopped_at: plaintext ? null : mode === "central"
      ? `kunci tidak dilepas Customer Portal (HTTP ${keyNoApi.status}/${keyBadApi.status} tanpa API key sah)`
      : `DEK terbungkus kunci publik Bank B; tidak dapat dibuka tanpa kunci privat Bank B`,
    evidence: {
      c1_claim_bank_b: { status: asB.status, bytes: asB.bytes, served: asB.status === 200 ? (asB.json ? "amplop (wrappedDek + ciphertext)" : "ciphertext bundle") : "ditolak" },
      c2_claim_random_address: { status: asRandom.status, served: asRandom.status === 200 ? "dilayani" : "ditolak", error: asRandom.json && asRandom.json.error },
      c0_wrong_secret: { status: badSig.status },
      key_request_without_api_key: keyNoApi.status,
      key_request_with_random_api_key: keyBadApi.status,
      rsa_unwrap_with_attacker_key: unwrap,
    },
    ciphertext_exposed: asB.status === 200 || asRandom.status === 200,
  };
}

async function attackD(db, ctx) {
  const { mode, clientP } = ctx;
  const [[row]] = await db.a.query(`SELECT encrypted_bundle FROM user_profiles WHERE user_id = ?`, [clientP]);
  if (!row || !row.encrypted_bundle) return { id: "d", attack: "Ciphertext dimodifikasi", outcome: "tidak dapat diuji", evidence: { reason: "bundle tidak ditemukan di Bank A" } };
  const orig = row.encrypted_bundle;
  const colon = orig.indexOf(":"); // as-is: ivhex:cthex
  const start = colon >= 0 ? colon + 1 : 0;
  const pos = start + Math.floor((orig.length - start) / 2);
  const flipped = orig.slice(0, pos) + (orig[pos] === "0" ? "1" : "0") + orig.slice(pos + 1);
  let tampered, restored;
  try {
    await db.a.query(`UPDATE user_profiles SET encrypted_bundle = ? WHERE user_id = ?`, [flipped, clientP]);
    const [id] = await S.createPaidRows(db, clientP, 1);
    tampered = await S.reuseOnce(id);
  } finally {
    await db.a.query(`UPDATE user_profiles SET encrypted_bundle = ? WHERE user_id = ?`, [orig, clientP]);
  }
  const [id2] = await S.createPaidRows(db, clientP, 1);
  restored = await S.reuseOnce(id2);
  return {
    id: "d", attack: "Ciphertext bundle dimodifikasi di basis data Home Bank",
    outcome: tampered.ok ? "BOCOR" : "dicegah",
    stopped_at: tampered.ok ? "perubahan TIDAK terdeteksi" : `terdeteksi di tahap ${tampered.stage || "-"} (HTTP ${tampered.status})`,
    evidence: {
      flipped_hex_position: pos, length: orig.length,
      tampered_reuse: { status: tampered.status, stage: tampered.stage, match: tampered.match ?? null, detail: tampered.detail ? String(tampered.detail).slice(0, 160) : null },
      after_restore_reuse_ok: restored.ok,
    },
  };
}

async function main() {
  const opts = R.commonOpts();
  R.checkExternalModes(opts, MODES);
  const OUT = outDir("nf02");
  const envB = readEnv("TA-Bank-B-Portal-BE-main");
  const { ethers } = require("ethers");
  const bankB = {
    address: new ethers.Wallet(envB.PRIVATE_KEY).address.toLowerCase(),
    jwtSecret: envB.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH,
    cpInternal: (envB.CUSTOMER_PORTAL_INTERNAL_API_URL || `${CFG.cp}/internal`).replace(/\/+$/, ""),
  };
  if (!bankB.jwtSecret) throw new Error("GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH kosong di .env Bank B");
  const { db, info } = await R.preflight({ needK6: false });
  const report = { meta: R.header("NF02", { ...info, modes: MODES, access_log: opts.accessLog ? "ON" : "OFF" }), results: [], access_log: {} };
  const save = () => R.writeJson(path.join(OUT, "hasil-nf02.json"), report);
  log(`Hasil: ${OUT}`);
  try {
    for (const mode of MODES) {
      await R.withStack(mode, opts, path.join(OUT, "logs"), async () => {
        const t0 = Date.now();
        const clientP = await R.ensureClient(db, mode, {}, opts, { pay: true });
        const clientN = await R.ensureClient(db, mode, {}, opts, { pay: false });
        // sanity: re-use normal harus berhasil sebelum serangan diuji
        const [okId] = await S.createPaidRows(db, clientP, 1);
        const base = await S.reuseOnce(okId);
        if (!base.ok) throw new Error(`Re-use normal (mode ${mode}) gagal di tahap ${base.stage}: ${base.error}. Perbaiki lingkungan dulu.`);
        const ctx = { mode, clientP, clientN, bankB };
        for (const fn of [attackA, attackB, attackC, attackD]) {
          const r = await fn(db, ctx);
          r.mode = mode; r.label = MODE_LABEL[mode]; r.client = fn === attackB ? clientN : clientP;
          report.results.push(r);
          log(`  (${r.id}) ${r.attack}: ${r.outcome}${r.stopped_at ? ` — ${r.stopped_at}` : ""}`);
          save();
        }
        await new Promise((res) => setTimeout(res, 1500));
        const acc = [
          ...(await L.readAccessLog(db, { client: clientP, fromMs: t0, toMs: Date.now() })),
          ...(await L.readAccessLog(db, { client: clientN, fromMs: t0, toMs: Date.now() })),
        ];
        report.access_log[mode] = L.countBy(acc, "result");
        if (acc.length) fs.writeFileSync(path.join(OUT, `bundle_access_log-${mode}.csv`), toCsv(acc));
      });
    }
  } finally {
    report.meta.finished_at = stamp();
    save();
    await db.end();
  }
  writeMarkdown(OUT, report);
}

function writeMarkdown(dir, rep) {
  const md = [`# Hasil NF02 — Security (empat skenario serangan)`, ""];
  md.push(`Kriteria: seluruh serangan dicegah pada to-be (penyerang tidak memperoleh plaintext KYC).`, "");
  md.push(`| Serangan | Mode | Hasil | Dihentikan oleh | Ciphertext terpapar |`, `|---|---|---|---|---|`);
  for (const r of rep.results) md.push(`| (${r.id}) ${r.attack} | ${r.label} | ${r.outcome} | ${r.stopped_at || "-"} | ${r.ciphertext_exposed === undefined ? "-" : r.ciphertext_exposed ? "ya" : "tidak"} |`);
  md.push("", "## Bukti per serangan", "");
  for (const r of rep.results) md.push(`- (${r.id}) ${r.label}: \`${JSON.stringify(r.evidence)}\``);
  for (const r of rep.results.filter((x) => x.combined_with_forged_jwt)) {
    md.push(`- (a+c) ${r.label}: decrypt_key dari basis data CP + ciphertext dari Gateway dengan JWT palsu -> ${r.combined_with_forged_jwt.plaintext ? "PLAINTEXT TERBUKA" : `tidak terbuka (Gateway HTTP ${r.combined_with_forged_jwt.gateway_status})`}`);
  }
  if (Object.keys(rep.access_log).length) {
    md.push("", "## bundle_access_log selama uji", "");
    for (const [m, c] of Object.entries(rep.access_log)) md.push(`- ${MODE_LABEL[m]}: ${Object.entries(c).map(([k, v]) => `${k} ${v}`).join(", ") || "(kosong)"}`);
  }
  fs.writeFileSync(path.join(dir, "hasil-nf02.md"), md.join("\n") + "\n");
  log(`Selesai. Laporan: ${path.join(dir, "hasil-nf02.md")}`);
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
