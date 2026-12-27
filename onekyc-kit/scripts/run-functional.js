// run-functional.js — Verifikasi fungsional F-01–F-06 di lingkungan nyata
// -----------------------------------------------------------------------------
// Memastikan implementasi to-be memenuhi FR01–FR05 sebelum skenario
// nonfungsional dinilai (demonstrasi DSR). F-01 adalah pembanding as-is.
//
//   F-01  as-is  Re-use berhasil dan hash cocok (pembanding)
//   F-02  FR01   Onboarding to-be: portal nasabah hanya menyimpan status;
//                amplop (bundel + DEK terbungkus KEK) di Home Bank; pratinjau
//                nasabah tetap tersedia lewat Gateway
//   F-03  FR02   Setiap bank memiliki pasangan kunci sendiri; kunci publik di
//                BankKeyRegistry sama dengan kunci privat yang disimpan bank;
//                KEK Home Bank terpasang
//   F-04  FR03   Re-use to-be berhasil tanpa portal nasabah (tidak ada tahap
//                kunci; endpoint kunci lama portal nasabah menjawab 410)
//   F-05  FR04   Partisipasi diperiksa sebelum pelepasan: bukan peserta -> 403,
//                peserta -> 200; keduanya tercatat di bundle_access_log
//   F-06  FR05   DEK terbungkus hanya dapat dibuka kunci privat penerima (Bank B),
//                tidak dengan kunci privat bank lain (Bank A)
//
//   node run-functional.js            (Hardhat + MariaDB berjalan, port kosong)
//
// Skrip membaca .env dan kunci privat bank di folder repo untuk memeriksa
// kecocokan kunci; nilai rahasia tidak dicetak dan tidak disimpan.
// -----------------------------------------------------------------------------
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { CFG, outDir, log, MODE_LABEL, stamp } = require("./lib/common");
const R = require("./lib/runner");
const S = require("./lib/scenario");
const L = require("./lib/logs");

const OAEP = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
const REPO = { A: "TA-Bank-A-Portal-BE-main", B: "TA-Bank-B-Portal-BE-main", CP: "TA-Customer-Portal-BE-main" };

function readEnv(code) {
  const f = path.join(CFG.root, REPO[code], ".env");
  if (!fs.existsSync(f)) throw new Error(`${f} tidak ditemukan`);
  return require("dotenv").parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
}
function privateKeyOf(code, env) {
  const p = env.BANK_ENC_PRIVATE_KEY_PATH;
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.join(CFG.root, REPO[code], p);
  return fs.existsSync(abs) ? crypto.createPrivateKey(fs.readFileSync(abs)) : null;
}
const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
function jwtFor(address, secret) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64url(JSON.stringify({ address, iat: now, exp: now + 300 }));
  return `${h}.${p}.${b64url(crypto.createHmac("sha256", secret).update(`${h}.${p}`).digest())}`;
}
async function http(method, url, { headers = {}, body } = {}) {
  try {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, json, bytes: text.length };
  } catch (e) {
    return { status: 0, error: e.message };
  }
}
const filled = (row, c) => !!(row && row[c] !== null && row[c] !== undefined && String(row[c]).length);
const check = (id, fr, title, pass, evidence) => ({ id, fr, title, pass: !!pass, evidence });

// ---------- skenario ----------
async function f01(db, opts) {
  const client = await R.ensureClient(db, "central", {}, opts);
  const [id] = await S.createPaidRows(db, client, 1);
  const r = await S.reuseOnce(id);
  return check("F-01", "pembanding", "As-is: re-use berhasil dan hash cocok", r.ok, { client, http: r.status, match: r.match ?? null, stage_error: r.stage });
}

async function f02(db, opts, ctx) {
  const { client } = ctx;
  const [[cp]] = await db.cp.query(`SELECT * FROM user_profiles WHERE user_id = ?`, [client]);
  const [[a]] = await db.a.query(`SELECT * FROM user_profiles WHERE user_id = ?`, [client]);
  const cpSecrets = ["decrypt_key", "encrypted_bundle", "customer_ktp", "customer_kyc"].filter((c) => filled(cp, c));
  const envelope = ["encrypted_bundle", "iv", "auth_tag", "wrapped_dek"].filter((c) => filled(a, c));
  const kekFormat = filled(a, "wrapped_dek") && /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/i.test(a.wrapped_dek);
  const preview = await http("GET", `${CFG.gatewayA}/customer-preview/${client}`, { headers: { "X-API-Key": ctx.envA.CP_PREVIEW_API_KEY || "" } });
  const previewOk = preview.status === 200 && preview.json && !!(preview.json.ktpData || preview.json.kycData);
  const pass = cpSecrets.length === 0 && filled(cp, "kyc_status") && envelope.length === 4 && Number(a.is_home_bank) === 1 && kekFormat && previewOk;
  return check("F-02", "FR01", "Onboarding to-be: portal nasabah hanya menyimpan status; amplop di Home Bank", pass, {
    client,
    cp_kolom_rahasia_terisi: cpSecrets.join(", ") || "(tidak ada)",
    cp_kyc_status: cp ? cp.kyc_status ?? null : null,
    homebank_kolom_amplop: envelope.join(", "),
    homebank_is_home_bank: a ? Number(a.is_home_bank) : null,
    wrapped_dek_format_kek: kekFormat,
    pratinjau_nasabah_via_gateway: preview.status,
  });
}

async function f03(db, opts, ctx) {
  const { ethers } = require("ethers");
  const regAddr = ctx.envA.BANK_KEY_REGISTRY_ADDRESS || ctx.envB.BANK_KEY_REGISTRY_ADDRESS;
  const provider = new ethers.JsonRpcProvider(CFG.rpc);
  const reg = new ethers.Contract(regAddr, ["function getBankEncPubKey(address bank) view returns (bytes)"], provider);
  const out = {};
  let pass = true;
  for (const [code, env] of [["A", ctx.envA], ["B", ctx.envB]]) {
    const addr = new ethers.Wallet(env.PRIVATE_KEY).address;
    const priv = privateKeyOf(code, env);
    const onchain = await reg.getBankEncPubKey(addr);
    const onchainDer = onchain && onchain !== "0x" ? Buffer.from(ethers.getBytes(onchain)) : null;
    const localDer = priv ? crypto.createPublicKey(priv).export({ type: "spki", format: "der" }) : null;
    const match = !!(onchainDer && localDer && onchainDer.equals(localDer));
    const bits = priv ? priv.asymmetricKeyDetails && priv.asymmetricKeyDetails.modulusLength : null;
    const fp = onchainDer ? crypto.createHash("sha256").update(onchainDer).digest("hex").slice(0, 16) : null;
    out[`bank_${code}`] = { alamat: addr, kunci_terdaftar: !!onchainDer, cocok_dengan_kunci_privat_bank: match, panjang_kunci_bit: bits, sidik_jari_sha256: fp };
    pass = pass && match;
  }
  const kekOk = /^[0-9a-fA-F]{64}$/.test(ctx.envA.BUNDLE_KEK_HEX || "");
  out.kek_home_bank_256_bit = kekOk;
  const distinct = out.bank_A.sidik_jari_sha256 && out.bank_A.sidik_jari_sha256 !== out.bank_B.sidik_jari_sha256;
  out.kunci_tiap_bank_berbeda = !!distinct;
  return check("F-03", "FR02", "Setiap bank memiliki dan mendaftarkan kuncinya sendiri", pass && kekOk && distinct, out);
}

async function f04(db, opts, ctx) {
  const [id] = await S.createPaidRows(db, ctx.client, 1);
  const r = await S.post(`${CFG.bankB}/kyc-requests/${id}/fetch-and-verify-reuse`, null, 60000);
  const b = r.json || {};
  const t = b.timings || {};
  const oldKey = await http("POST", `${ctx.envB.CUSTOMER_PORTAL_INTERNAL_API_URL.replace(/\/+$/, "")}/request-decryption-key`, {
    headers: { "X-API-Key": ctx.envB.CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK || "" }, body: { userId: Number(ctx.client) },
  });
  const noKeyStage = t.key === undefined && t.t_key_ms === undefined && t.keyMs === undefined;
  const pass = r.status === 200 && b.match === true && b.keyMode === "per_recipient" && noKeyStage && oldKey.status === 410;
  return check("F-04", "FR03", "Re-use to-be berhasil tanpa portal nasabah di jalurnya", pass, {
    http: r.status, match: b.match ?? null, keyMode: b.keyMode ?? null, tahap: Object.keys(t).join(", "),
    endpoint_kunci_portal_nasabah: oldKey.status,
  });
}

async function f05(db, opts, ctx) {
  const t0 = Date.now() - 1000;
  const token = jwtFor(ctx.bankBAddr, ctx.envB.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH);
  const nonPart = await http("GET", `${CFG.gatewayA}/kyc-files/${ctx.clientNoPay}`, { headers: { Authorization: `Bearer ${token}` } });
  const part = await http("GET", `${CFG.gatewayA}/kyc-files/${ctx.client}`, { headers: { Authorization: `Bearer ${token}` } });
  await new Promise((r) => setTimeout(r, 1500));
  const accN = await L.readAccessLog(db, { client: ctx.clientNoPay, fromMs: t0, toMs: Date.now() });
  const accP = await L.readAccessLog(db, { client: ctx.client, fromMs: t0, toMs: Date.now() });
  const denied = accN.find((x) => x.result === "denied" && String(x.requester_address).toLowerCase() === ctx.bankBAddr.toLowerCase());
  const granted = accP.find((x) => x.result === "granted" && String(x.requester_address).toLowerCase() === ctx.bankBAddr.toLowerCase());
  const pass = nonPart.status === 403 && part.status === 200 && !!denied && !!granted;
  ctx.envelope = part.json;
  return check("F-05", "FR04", "Partisipasi on-chain diperiksa sebelum pelepasan dan tercatat di log akses", pass, {
    bukan_peserta_http: nonPart.status, peserta_http: part.status,
    log_denied: denied ? { reason: denied.reason, purpose: denied.purpose } : null,
    log_granted: granted ? { reason: granted.reason ?? null, purpose: granted.purpose } : null,
  });
}

async function f06(db, opts, ctx) {
  const env = ctx.envelope || {};
  const privB = privateKeyOf("B", ctx.envB);
  const privA = privateKeyOf("A", ctx.envA);
  let byB = false, bundleOk = false, byA = "tidak diuji";
  try {
    const dek = crypto.privateDecrypt({ key: privB, ...OAEP }, Buffer.from(env.wrappedDek, "base64"));
    byB = dek.length === 32;
    const d = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(env.iv, "hex"));
    d.setAuthTag(Buffer.from(env.authTag, "hex"));
    const j = JSON.parse(Buffer.concat([d.update(Buffer.from(env.encryptedBundle, "hex")), d.final()]).toString("utf8"));
    bundleOk = !!(j.ktpData || j.kycData);
  } catch (_) {}
  try {
    crypto.privateDecrypt({ key: privA, ...OAEP }, Buffer.from(env.wrappedDek, "base64"));
    byA = "TERBUKA (tidak diharapkan)";
  } catch (e) {
    byA = "gagal (diharapkan)";
  }
  const pass = byB && bundleOk && byA.startsWith("gagal");
  return check("F-06", "FR05", "DEK terbungkus hanya dapat dibuka kunci privat bank penerima", pass, {
    dibuka_kunci_privat_bank_B: byB, bundel_terdekripsi_dengan_dek: bundleOk, dibuka_kunci_privat_bank_A: byA,
  });
}

async function main() {
  const opts = R.commonOpts();
  const OUT = outDir("fungsional");
  const envA = readEnv("A"), envB = readEnv("B");
  const { ethers } = require("ethers");
  const ctx = { envA, envB, bankBAddr: new ethers.Wallet(envB.PRIVATE_KEY).address.toLowerCase() };
  const { db, info } = await R.preflight({ needK6: false });
  const report = { meta: R.header("FUNGSIONAL", info), results: [] };
  const save = () => R.writeJson(path.join(OUT, "hasil-fungsional.json"), report);
  const run = async (fn, ...a) => {
    let r;
    try { r = await fn(db, opts, ...a); }
    catch (e) { r = check(fn.name.toUpperCase().replace("F0", "F-0"), "-", fn.name, false, { galat: e.message }); }
    report.results.push(r); save();
    log(`${r.id} ${r.fr}: ${r.pass ? "LULUS" : "GAGAL"} — ${r.title}`);
  };
  log(`Hasil: ${OUT}`);
  try {
    await R.withStack("central", opts, path.join(OUT, "logs"), async () => { await run(f01); });
    await R.withStack("per_recipient", opts, path.join(OUT, "logs"), async () => {
      ctx.client = await R.ensureClient(db, "per_recipient", {}, opts, { pay: true });
      ctx.clientNoPay = await R.ensureClient(db, "per_recipient", {}, opts, { pay: false });
      for (const fn of [f02, f03, f04, f05, f06]) await run(fn, ctx);
    });
  } finally {
    report.meta.finished_at = stamp();
    save();
    await db.end();
  }
  const md = [`# Hasil verifikasi fungsional (lingkungan nyata)`, "", `| ID | Kebutuhan | Skenario | Hasil |`, `|---|---|---|---|`];
  for (const r of report.results) md.push(`| ${r.id} | ${r.fr} | ${r.title} | ${r.pass ? "lulus" : "GAGAL"} |`);
  md.push("", "## Bukti", "");
  for (const r of report.results) md.push(`- ${r.id}: \`${JSON.stringify(r.evidence)}\``);
  fs.writeFileSync(path.join(OUT, "hasil-fungsional.md"), md.join("\n") + "\n");
  const lulus = report.results.filter((r) => r.pass).length;
  log(`Selesai: ${lulus}/${report.results.length} lulus. Laporan: ${path.join(OUT, "hasil-fungsional.md")}`);
}

main().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });
