// tests/build_fixture.js
// Membangun data uji: bundle as-is (AES-CBC + decrypt_key) dan amplop to-be
// (AES-GCM + DEK terbungkus KEK), kunci RSA Bank B dan "Bank C" (penyerang),
// serta state blockchain tiruan.
//   node build_fixture.js <folder repo hasil patch> <folder output>
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const [root, out] = process.argv.slice(2);
const bankA = path.join(root, "TA-Bank-A-Portal-BE-main");
const bankB = path.join(root, "TA-Bank-B-Portal-BE-main");
const { ethers } = require(path.join(bankA, "node_modules/ethers"));
const { aesEncrypt } = require(path.join(bankA, "utils/cryptoUtils.js"));
const env = require(path.join(bankA, "utils/keyEnvelope.js"));

function readEnv(file) {
  const o = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"#\r\n]*)"?/);
    if (m) o[m[1]] = m[2].trim();
  }
  return o;
}

fs.mkdirSync(out, { recursive: true });
const envA = readEnv(path.join(bankA, ".env"));
const envB = readEnv(path.join(bankB, ".env"));
const addrA = new ethers.Wallet(envA.PRIVATE_KEY).address;
const addrB = new ethers.Wallet(envB.PRIVATE_KEY).address;
const addrC = ethers.Wallet.createRandom().address;

// Dokumen kecil sebagai Data URI (mewakili KTP & dokumen KYC)
const ktpData = "data:image/png;base64," + crypto.randomBytes(48 * 1024).toString("base64");
const kycData = "data:application/pdf;base64," + crypto.randomBytes(96 * 1024).toString("base64");
const bundleJson = JSON.stringify({ ktpData, kycData });

// as-is
const decryptKey = crypto.randomBytes(32).toString("hex");
const cbcBundle = aesEncrypt(bundleJson, decryptKey);

// to-be
process.env.BUNDLE_KEK_HEX = crypto.randomBytes(32).toString("hex");
const e = env.encryptBundle(bundleJson);
const envelope = {
  encrypted_bundle: e.ciphertextHex,
  iv: e.ivHex,
  auth_tag: e.authTagHex,
  wrapped_dek: env.wrapWithKek(e.dek),
  version: 1,
};

// Kunci RSA bank B dan bank C (penyerang)
const keys = {};
const derHex = {};
const pemMap = {};
for (const [code, addr] of [["BANK_B", addrB], ["BANK_C", addrC]]) {
  const kp = crypto.generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const priv = path.join(out, `${code}_enc_private.pem`);
  fs.writeFileSync(priv, kp.privateKey);
  keys[code] = priv;
  pemMap[addr.toLowerCase()] = kp.publicKey;
  derHex[addr.toLowerCase()] = "0x" + crypto.createPublicKey(kp.publicKey).export({ type: "spki", format: "der" }).toString("hex");
}
fs.writeFileSync(path.join(out, "bank-pubkeys.json"), JSON.stringify(pemMap, null, 2));

const fixture = {
  clientId: 1,
  addresses: { A: addrA, B: addrB, C: addrC },
  kek: process.env.BUNDLE_KEK_HEX,
  keys,
  cp: { decryptKey },
  bankA: { cbcBundle, envelope },
  chain: {
    versionCount: 1,
    homeBank: addrA,
    participants: [addrB],
    hashKtp: ethers.keccak256(ethers.toUtf8Bytes(ktpData)),
    hashKyc: ethers.keccak256(ethers.toUtf8Bytes(kycData)),
    pubkeysDerHex: derHex,
  },
  plaintextSample: ktpData.slice(30, 90),
  jwtSecret: envB.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH,
  cpApiKeyB: envB.CUSTOMER_PORTAL_API_KEY_FOR_THIS_BANK,
};
fs.writeFileSync(path.join(out, "fixture.json"), JSON.stringify(fixture));
console.log(`fixture: bundle ${(bundleJson.length / 1024).toFixed(0)} KiB, bank A ${addrA}, bank B ${addrB}`);
