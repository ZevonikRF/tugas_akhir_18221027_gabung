// gen-bank-keys.js
// -----------------------------------------------------------------------------
// Membuat pasangan kunci enkripsi RSA-3072 untuk setiap bank (KF-BP-08),
// TERPISAH dari kunci penandatangan Ethereum bank.
//
// Pemakaian:
//   node gen-bank-keys.js BANK_A=0xAlamatBankA BANK_B=0xAlamatBankB [--out keys]
//
// Hasil di folder keys/:
//   <BANK>_enc_private.pem   -> salin ke backend bank tsb, isi BANK_ENC_PRIVATE_KEY_PATH
//   <BANK>_enc_public.pem    -> untuk register-bank-keys.js
//   bank-pubkeys.json        -> dipakai bila BANK_KEY_SOURCE=file
//   env-snippets.txt         -> KEK dan API key pratinjau yang perlu disalin ke .env
//   generated.json           -> nilai yang sama dalam JSON (RAHASIA, jangan di-commit)
// -----------------------------------------------------------------------------
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const outIdx = process.argv.indexOf("--out");
const outDir = path.resolve(__dirname, outIdx > 0 ? process.argv[outIdx + 1] : "keys");
const banks = process.argv.slice(2).filter((a) => a.includes("=")).map((a) => {
  const [code, address] = a.split("=");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`Alamat tidak valid untuk ${code}: ${address}`);
  return { code, address };
});
if (!banks.length) {
  console.error("Pemakaian: node gen-bank-keys.js BANK_A=0x... BANK_B=0x... [--out keys]");
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const registry = {};
for (const { code, address } of banks) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  fs.writeFileSync(path.join(outDir, `${code}_enc_private.pem`), privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(outDir, `${code}_enc_public.pem`), publicKey);
  registry[address.toLowerCase()] = publicKey;
  const fp = crypto.createHash("sha256").update(crypto.createPublicKey(publicKey).export({ type: "spki", format: "der" })).digest("hex");
  console.log(`${code} (${address}) -> RSA-3072, fingerprint sha256 ${fp.slice(0, 16)}...`);
}
fs.writeFileSync(path.join(outDir, "bank-pubkeys.json"), JSON.stringify(registry, null, 2));

const kek = crypto.randomBytes(32).toString("hex");
const previewKey = crypto.randomBytes(32).toString("hex");
const snippet = [
  "# ===== Tambahkan ke .env SETIAP backend bank (A dan B) =====",
  "KEY_MODE=central            # central (as-is) | per_recipient (to-be)",
  "BANK_KEY_SOURCE=onchain     # onchain | file",
  "BANK_KEY_REGISTRY_ADDRESS=  # dari deploy-contracts.js",
  "BANK_PUBKEYS_FILE=keys/bank-pubkeys.json   # hanya bila BANK_KEY_SOURCE=file",
  "BANK_ENC_PRIVATE_KEY_PATH=keys/<BANK>_enc_private.pem",
  `BUNDLE_KEK_HEX=${kek}   # cukup di Home Bank; boleh beda per bank`,
  `CP_PREVIEW_API_KEY=${previewKey}`,
  "",
  "# ===== Tambahkan ke .env Customer Portal =====",
  "KEY_MODE=central",
  `CP_PREVIEW_API_KEY=${previewKey}`,
  "",
].join("\n");
fs.writeFileSync(path.join(outDir, "env-snippets.txt"), snippet);
// versi JSON untuk dibaca skrip (mis. PowerShell: Get-Content keys\generated.json | ConvertFrom-Json)
fs.writeFileSync(path.join(outDir, "generated.json"), JSON.stringify({ kek, previewKey }, null, 2), { mode: 0o600 });
console.log(`\nKunci tersimpan di ${outDir}. Lihat env-snippets.txt untuk isian .env.`);
console.log("Kunci privat tidak boleh di-commit ke repository.");
