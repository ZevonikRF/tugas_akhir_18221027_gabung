// utils/keyEnvelope.js
// -----------------------------------------------------------------------------
// [ONEKYC-TOBE] Modul kriptografi mode KEY_MODE=per_recipient (Alternatif 1).
//
//   DEK  : kunci acak 256-bit per versi KYC, mengenkripsi bundle (AES-256-GCM)
//   KEK  : kunci master Home Bank (BUNDLE_KEK_HEX), membungkus DEK saat disimpan
//   RSA  : kunci publik bank penerima (RSA-OAEP, SHA-256) membungkus DEK saat
//          dikirim lewat Gateway. Hanya bank penerima yang bisa membukanya.
//
// KEY_MODE=central (default) tidak memakai modul ini sama sekali sehingga
// perilaku as-is tetap persis seperti kode asli.
// -----------------------------------------------------------------------------
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MODES = ["central", "per_recipient"];

function KEY_MODE() {
  const m = (process.env.KEY_MODE || "central").trim().toLowerCase();
  if (!MODES.includes(m)) {
    throw new Error(`KEY_MODE tidak dikenal: "${m}". Gunakan central | per_recipient.`);
  }
  return m;
}

// ---------- AES-256-GCM untuk bundle ----------
function encryptBundle(plaintext) {
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dek, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    dek,
    ciphertextHex: ct.toString("hex"),
    ivHex: iv.toString("hex"),
    authTagHex: cipher.getAuthTag().toString("hex"),
  };
}

function decryptBundle({ ciphertextHex, ivHex, authTagHex }, dek) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
  // final() melempar error bila ciphertext/tag diubah (NFR-09)
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

// ---------- KEK: bungkus DEK untuk penyimpanan di Home Bank ----------
function getKek() {
  const hex = process.env.BUNDLE_KEK_HEX;
  if (!hex || Buffer.from(hex, "hex").length !== 32) {
    throw new Error("BUNDLE_KEK_HEX wajib diisi 64 karakter hex (32 byte).");
  }
  return Buffer.from(hex, "hex");
}

// format: ivHex:tagHex:ctHex
function wrapWithKek(dek) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", getKek(), iv);
  const ct = Buffer.concat([c.update(dek), c.final()]);
  return `${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${ct.toString("hex")}`;
}

function unwrapWithKek(wrapped) {
  const [ivHex, tagHex, ctHex] = String(wrapped).split(":");
  const d = crypto.createDecipheriv("aes-256-gcm", getKek(), Buffer.from(ivHex, "hex"));
  d.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([d.update(Buffer.from(ctHex, "hex")), d.final()]);
}

// ---------- RSA-OAEP: bungkus DEK untuk bank penerima ----------
const OAEP = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };

function wrapForBank(dek, publicKey) {
  return crypto.publicEncrypt({ key: publicKey, ...OAEP }, dek).toString("base64");
}

let _ownPrivateKey = null;
function getOwnPrivateKey() {
  if (_ownPrivateKey) return _ownPrivateKey;
  const p = process.env.BANK_ENC_PRIVATE_KEY_PATH;
  if (!p) throw new Error("BANK_ENC_PRIVATE_KEY_PATH belum diisi.");
  const abs = path.isAbsolute(p) ? p : path.resolve(__dirname, "..", p);
  _ownPrivateKey = crypto.createPrivateKey(fs.readFileSync(abs));
  return _ownPrivateKey;
}

function unwrapWithOwnKey(wrappedB64) {
  return crypto.privateDecrypt({ key: getOwnPrivateKey(), ...OAEP }, Buffer.from(wrappedB64, "base64"));
}

// ---------- Registri kunci publik bank ----------
// BANK_KEY_SOURCE=onchain : baca dari kontrak BankKeyRegistry (default)
// BANK_KEY_SOURCE=file    : baca dari berkas JSON { "0xalamat": "-----BEGIN PUBLIC KEY-----..." }
const REGISTRY_ABI = [
  "function getBankEncPubKey(address bank) view returns (bytes)",
];
let _registry = null;

async function getBankPublicKey(address, provider) {
  const source = (process.env.BANK_KEY_SOURCE || "onchain").toLowerCase();
  const addr = String(address).toLowerCase();
  if (source === "file") {
    const file = process.env.BANK_PUBKEYS_FILE;
    if (!file) throw new Error("BANK_PUBKEYS_FILE belum diisi.");
    const abs = path.isAbsolute(file) ? file : path.resolve(__dirname, "..", file);
    const map = JSON.parse(fs.readFileSync(abs, "utf8"));
    const entry = Object.entries(map).find(([k]) => k.toLowerCase() === addr);
    if (!entry) return null;
    return crypto.createPublicKey(entry[1]);
  }
  const { ethers } = require("ethers");
  if (!_registry) {
    const regAddr = process.env.BANK_KEY_REGISTRY_ADDRESS;
    if (!regAddr) throw new Error("BANK_KEY_REGISTRY_ADDRESS belum diisi.");
    const prov = provider || new ethers.JsonRpcProvider(process.env.RPC_URL);
    _registry = new ethers.Contract(regAddr, REGISTRY_ABI, prov);
  }
  const der = await _registry.getBankEncPubKey(address);
  if (!der || der === "0x") return null;
  return crypto.createPublicKey({ key: Buffer.from(ethers.getBytes(der)), format: "der", type: "spki" });
}

module.exports = {
  KEY_MODE,
  encryptBundle,
  decryptBundle,
  wrapWithKek,
  unwrapWithKek,
  wrapForBank,
  unwrapWithOwnKey,
  getBankPublicKey,
};
