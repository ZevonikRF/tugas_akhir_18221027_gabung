// check-env.js
// -----------------------------------------------------------------------------
// Pemeriksaan .env lintas backend sebelum layanan dijalankan.
//   node check-env.js --root C:\onekyc
//   node check-env.js --root C:\onekyc --address A   (hanya cetak alamat Bank A)
// Menampilkan alamat bank (dari PRIVATE_KEY) untuk dipakai di perintah lain,
// dan menandai nilai yang tidak konsisten antar layanan.
// Kode keluar 1 bila ada masalah (MASALAH), 0 bila hanya peringatan/OK.
// -----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { ethers } = require("ethers");

const i = process.argv.indexOf("--root");
const ROOT = path.resolve(i > 0 ? process.argv[i + 1] : path.resolve(__dirname, "..", ".."));
const DIRS = {
  A: path.join(ROOT, "TA-Bank-A-Portal-BE-main"),
  B: path.join(ROOT, "TA-Bank-B-Portal-BE-main"),
  CP: path.join(ROOT, "TA-Customer-Portal-BE-main"),
};

let problems = 0;
const ok = (m) => console.log(`  OK        ${m}`);
const warn = (m) => console.log(`  PERINGATAN ${m}`);
const bad = (m) => { problems++; console.log(`  MASALAH   ${m}`); };

function load(dir) {
  const f = path.join(dir, ".env");
  if (!fs.existsSync(f)) { bad(`${f} tidak ditemukan`); return {}; }
  let text = fs.readFileSync(f, "utf8");
  if (text.charCodeAt(0) === 0xfeff) {
    bad(`${f} diawali BOM UTF-8; variabel pertama tidak akan terbaca. Simpan ulang sebagai UTF-8 tanpa BOM.`);
    text = text.slice(1);
  }
  return dotenv.parse(text);
}

const aIdx = process.argv.indexOf("--address");
if (aIdx > 0) {
  // mode ringkas: hanya cetak alamat bank (untuk disimpan ke variabel PowerShell)
  const k = String(process.argv[aIdx + 1] || "").toUpperCase();
  const e = dotenv.parse(fs.readFileSync(path.join(DIRS[k], ".env"), "utf8").replace(/^\uFEFF/, ""));
  console.log(new ethers.Wallet(e.PRIVATE_KEY).address);
  process.exit(0);
}

const env = { A: load(DIRS.A), B: load(DIRS.B), CP: load(DIRS.CP) };
const lc = (s) => String(s || "").toLowerCase();

console.log(`Folder akar: ${ROOT}\n`);
console.log("Alamat bank:");
const addr = {};
for (const k of ["A", "B"]) {
  const e = env[k];
  try {
    addr[k] = new ethers.Wallet(e.PRIVATE_KEY).address;
    console.log(`  BANK_${k} = ${addr[k]}`);
  } catch {
    bad(`Bank ${k}: PRIVATE_KEY tidak valid`);
  }
}
console.log("");

console.log("Konsistensi identitas:");
for (const k of ["A", "B"]) {
  if (!addr[k]) continue;
  lc(env[k].MY_BANK_ETHEREUM_ADDRESS) === lc(addr[k])
    ? ok(`Bank ${k}: MY_BANK_ETHEREUM_ADDRESS = alamat PRIVATE_KEY`)
    : bad(`Bank ${k}: MY_BANK_ETHEREUM_ADDRESS (${env[k].MY_BANK_ETHEREUM_ADDRESS}) berbeda dengan alamat PRIVATE_KEY (${addr[k]})`);
  lc(env.CP[`BANK_${k}_SIGNER_ADDRESS`]) === lc(addr[k])
    ? ok(`CP: BANK_${k}_SIGNER_ADDRESS cocok`)
    : bad(`CP: BANK_${k}_SIGNER_ADDRESS (${env.CP[`BANK_${k}_SIGNER_ADDRESS`]}) berbeda dengan alamat Bank ${k} (${addr[k]})`);
  env[k].CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK && env[k].CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK === env.CP[`API_KEY_FOR_BANK_${k}`]
    ? ok(`Bank ${k}: API key ke Customer Portal cocok`)
    : bad(`Bank ${k}: CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK tidak sama dengan API_KEY_FOR_BANK_${k} di CP`);
}
env.A.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH && env.A.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH === env.B.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH
  ? ok("GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH sama di Bank A dan B")
  : bad("GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH berbeda antara Bank A dan B");
console.log("");

console.log("Kontrak dan rantai:");
const kyc = [env.A.KYC_REGISTRY_ADDRESS, env.B.KYC_REGISTRY_ADDRESS, env.CP.KYC_REGISTRY_ADDRESS_FOR_CUSTOMER_PORTAL].map(lc);
kyc.every((a) => a && a === kyc[0])
  ? ok(`Alamat KycRegistryV3 sama di 3 layanan (${kyc[0]})`)
  : bad(`Alamat KycRegistryV3 berbeda: A=${kyc[0]} B=${kyc[1]} CP=${kyc[2]}`);
const dep = path.join(__dirname, "deployments.json");
if (fs.existsSync(dep)) {
  const d = JSON.parse(fs.readFileSync(dep, "utf8"));
  lc(d.KycRegistryV3) === kyc[0] ? ok("Cocok dengan deployments.json terakhir") : warn(`deployments.json terakhir memuat ${d.KycRegistryV3}`);
}
const rpcs = [env.A.RPC_URL, env.B.RPC_URL, env.CP.RPC_URL_FOR_CUSTOMER_PORTAL];
rpcs.every((r) => r && r === rpcs[0]) ? ok(`RPC sama: ${rpcs[0]}`) : warn(`RPC berbeda: A=${rpcs[0]} B=${rpcs[1]} CP=${rpcs[2]}`);
console.log("");

console.log("Saklar arsitektur:");
const modes = { A: env.A.KEY_MODE || "central", B: env.B.KEY_MODE || "central", CP: env.CP.KEY_MODE || "central" };
const uniq = [...new Set(Object.values(modes))];
uniq.length === 1 ? ok(`KEY_MODE = ${uniq[0]} di ketiga layanan`) : bad(`KEY_MODE berbeda: ${JSON.stringify(modes)}`);
if (process.env.KEY_MODE) warn(`Variabel KEY_MODE=${process.env.KEY_MODE} aktif di terminal ini dan akan MENGALAHKAN .env. Hapus dengan: Remove-Item Env:KEY_MODE`);

if (uniq.includes("per_recipient")) {
  for (const k of ["A", "B"]) {
    const e = env[k];
    const kek = e.BUNDLE_KEK_HEX || "";
    /^[0-9a-fA-F]{64}$/.test(kek) ? ok(`Bank ${k}: BUNDLE_KEK_HEX valid`) : bad(`Bank ${k}: BUNDLE_KEK_HEX harus 64 karakter hex`);
    const pk = e.BANK_ENC_PRIVATE_KEY_PATH;
    const pkAbs = pk ? (path.isAbsolute(pk) ? pk : path.join(DIRS[k], pk)) : null;
    pkAbs && fs.existsSync(pkAbs) ? ok(`Bank ${k}: kunci privat enkripsi ditemukan`) : bad(`Bank ${k}: BANK_ENC_PRIVATE_KEY_PATH tidak ditemukan (${pkAbs})`);
    const src = (e.BANK_KEY_SOURCE || "onchain").toLowerCase();
    if (src === "onchain") {
      /^0x[0-9a-fA-F]{40}$/.test(e.BANK_KEY_REGISTRY_ADDRESS || "") ? ok(`Bank ${k}: BANK_KEY_REGISTRY_ADDRESS diisi`) : bad(`Bank ${k}: BANK_KEY_REGISTRY_ADDRESS kosong/tidak valid`);
    } else if (src === "file") {
      const f = e.BANK_PUBKEYS_FILE ? path.resolve(DIRS[k], e.BANK_PUBKEYS_FILE) : null;
      f && fs.existsSync(f) ? ok(`Bank ${k}: BANK_PUBKEYS_FILE ditemukan`) : bad(`Bank ${k}: BANK_PUBKEYS_FILE tidak ditemukan (${f})`);
    } else bad(`Bank ${k}: BANK_KEY_SOURCE harus onchain atau file`);
  }
  const prev = [env.A.CP_PREVIEW_API_KEY, env.B.CP_PREVIEW_API_KEY, env.CP.CP_PREVIEW_API_KEY];
  prev.every((p) => p && p === prev[0]) ? ok("CP_PREVIEW_API_KEY sama di 3 layanan") : warn("CP_PREVIEW_API_KEY kosong/berbeda (hanya berpengaruh pada pratinjau nasabah)");
}

console.log(`\n${problems ? `${problems} MASALAH ditemukan.` : "Tidak ada masalah."}`);
process.exit(problems ? 1 : 0);
