// register-bank-keys.js
// -----------------------------------------------------------------------------
// Mendaftarkan kunci publik enkripsi bank ke BankKeyRegistry (peran regulator).
// Menggantikan Regulator Portal yang tidak diimplementasikan peneliti.
//
// Pemakaian:
//   RPC_URL=... DEPLOYER_PRIVATE_KEY=0x... BANK_KEY_REGISTRY_ADDRESS=0x... \
//   node register-bank-keys.js BANK_A=0xAlamatBankA BANK_B=0xAlamatBankB [--keys keys]
// -----------------------------------------------------------------------------
require("dotenv").config();
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ABI = [
  "function setBankEncPubKey(address bank, bytes pubKey)",
  "function getBankEncPubKey(address bank) view returns (bytes)",
  "event BankKeyRegistered(address indexed bank, bytes32 keyFingerprint)",
];

async function main() {
  const keysIdx = process.argv.indexOf("--keys");
  const keysDir = path.resolve(__dirname, keysIdx > 0 ? process.argv[keysIdx + 1] : "keys");
  const banks = process.argv.slice(2).filter((a) => a.includes("=")).map((a) => a.split("="));
  if (!banks.length) throw new Error("Pemakaian: node register-bank-keys.js BANK_A=0x... BANK_B=0x...");

  // cacheTimeout -1 + NonceManager: hindari "Nonce too low" pada automining Hardhat
  const provider = new ethers.JsonRpcProvider(process.env.RPC_URL || "http://127.0.0.1:8546", undefined, { cacheTimeout: -1 });
  const signer = new ethers.NonceManager(new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider));
  let regAddr = process.env.BANK_KEY_REGISTRY_ADDRESS;
  const dep = path.resolve(__dirname, "deployments.json");
  if (!regAddr && fs.existsSync(dep)) regAddr = JSON.parse(fs.readFileSync(dep, "utf8")).BankKeyRegistry;
  if (!regAddr) throw new Error("BANK_KEY_REGISTRY_ADDRESS kosong dan deployments.json tidak ada. Jalankan deploy-contracts.js dulu.");
  console.log(`BankKeyRegistry ${regAddr}`);
  const reg = new ethers.Contract(regAddr, ABI, signer);

  for (const [code, address] of banks) {
    const pem = fs.readFileSync(path.join(keysDir, `${code}_enc_public.pem`), "utf8");
    const der = crypto.createPublicKey(pem).export({ type: "spki", format: "der" });
    const tx = await reg.setBankEncPubKey(address, der);
    const rc = await tx.wait();
    const stored = ethers.getBytes(await reg.getBankEncPubKey(address));
    const ok = Buffer.from(stored).equals(der);
    console.log(`${code} ${address}: tx ${rc.hash} | gas ${rc.gasUsed} | ${der.length} byte | verifikasi ${ok ? "OK" : "GAGAL"}`);
    if (!ok) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("GAGAL:", e.message);
  process.exit(1);
});
