// deploy-contracts.js
// -----------------------------------------------------------------------------
// Deploy ulang kontrak ke rantai lokal yang baru:
//   1. KycRegistryV3   -> dari bytecode artefak Hardhat milik peneliti (tanpa .sol)
//   2. BankKeyRegistry -> dikompilasi dari contracts/BankKeyRegistry.sol (solc)
//   3. (opsional) mengisi saldo ETH alamat bank
//
// Pemakaian:
//   RPC_URL=http://127.0.0.1:8546 DEPLOYER_PRIVATE_KEY=0x... \
//   node deploy-contracts.js --artifact ../TA-Bank-A-Portal-BE-main/abi/KycRegistryV3.json \
//        --fund 0xAlamatBankA,0xAlamatBankB --amount 1000
//
// Hasil: deployments.json + baris .env yang perlu disalin.
// -----------------------------------------------------------------------------
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

function compileRegistry() {
  let solc;
  try {
    solc = require("solc");
  } catch {
    return null;
  }
  const file = path.resolve(__dirname, "../contracts/BankKeyRegistry.sol");
  const input = {
    language: "Solidity",
    sources: { "BankKeyRegistry.sol": { content: fs.readFileSync(file, "utf8") } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  const c = out.contracts["BankKeyRegistry.sol"].BankKeyRegistry;
  const artifact = { contractName: "BankKeyRegistry", abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
  fs.writeFileSync(path.resolve(__dirname, "BankKeyRegistry.json"), JSON.stringify(artifact, null, 2));
  return artifact;
}

// Cek RPC dengan batas waktu. Tanpa ini, ethers mencoba menyambung terus-menerus
// tanpa pesan yang jelas bila Hardhat node belum berjalan.
async function preflightRpc(rpc) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(rpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: ctrl.signal,
    });
    const j = await r.json();
    if (!j.result) throw new Error(JSON.stringify(j).slice(0, 200));
    return BigInt(j.result);
  } catch (e) {
    throw new Error(
      `Tidak bisa terhubung ke rantai di ${rpc} (${e.cause?.code || e.name || e.message}).\n` +
      "  -> Pastikan jendela Hardhat masih terbuka dan menjalankan: npx hardhat node --port 8546\n" +
      "  -> Pastikan RPC_URL di scripts\\.env memakai port yang sama."
    );
  } finally {
    clearTimeout(timer);
  }
}

const DEP_FILE = path.resolve(__dirname, "deployments.json");
function save(result) {
  fs.writeFileSync(DEP_FILE, JSON.stringify(result, null, 2));
}

async function main() {
  const envFile = path.resolve(process.cwd(), ".env");
  console.log(`.env dibaca dari: ${envFile} (${fs.existsSync(envFile) ? "ada" : "TIDAK ADA"})`);

  const rpc = process.env.RPC_URL || "http://127.0.0.1:8546";
  const pk = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
  if (!pk) {
    throw new Error("DEPLOYER_PRIVATE_KEY kosong. Isi di scripts\\.env dengan Private Key 'Account #0' dari jendela Hardhat, lalu jalankan dari folder scripts.");
  }
  let wallet;
  try {
    wallet = new ethers.Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
  } catch {
    throw new Error("DEPLOYER_PRIVATE_KEY tidak valid. Salin Private Key (0x + 64 karakter hex), bukan alamat Account.");
  }
  const artifactPath = arg("artifact");
  if (!artifactPath) throw new Error("--artifact <path ke KycRegistryV3.json> wajib diisi.");
  const artifactAbs = path.resolve(artifactPath);
  if (!fs.existsSync(artifactAbs)) throw new Error(`Artefak tidak ditemukan: ${artifactAbs}`);

  const chainId = await preflightRpc(rpc);
  // cacheTimeout -1: matikan cache 250 ms bawaan ethers. Dengan automining Hardhat,
  // cache itu membuat transaksi kedua memakai nonce lama ("Nonce too low").
  // NonceManager: nonce dihitung lokal dan dinaikkan setiap transaksi.
  const provider = new ethers.JsonRpcProvider(rpc, undefined, { staticNetwork: true, cacheTimeout: -1 });
  const deployer = new ethers.NonceManager(wallet.connect(provider));
  const deployerAddress = wallet.address;
  const bal = await provider.getBalance(deployerAddress);
  console.log(`RPC ${rpc} | chainId ${chainId} | deployer ${deployerAddress} | saldo ${ethers.formatEther(bal)} ETH`);
  if (bal === 0n) {
    throw new Error("Saldo deployer 0. Gunakan Private Key 'Account #0' dari output Hardhat node, bukan kunci bank.");
  }

  const result = { rpc, deployedAt: new Date().toISOString(), deployer: deployerAddress, KycRegistryV3: null, BankKeyRegistry: null, funded: [] };

  // 1. KycRegistryV3 dari bytecode artefak
  const kycArt = JSON.parse(fs.readFileSync(artifactAbs, "utf8"));
  if (!kycArt.bytecode || kycArt.bytecode === "0x") throw new Error("Artefak tidak memiliki bytecode.");
  const kyc = await new ethers.ContractFactory(kycArt.abi, kycArt.bytecode, deployer).deploy();
  await kyc.waitForDeployment();
  const kycAddr = await kyc.getAddress();
  result.KycRegistryV3 = kycAddr;
  save(result); // disimpan segera, supaya tidak hilang bila langkah berikutnya gagal
  console.log(`KycRegistryV3   -> ${kycAddr}`);

  // 2. BankKeyRegistry
  let regAddr = null;
  const regArt = compileRegistry();
  if (regArt) {
    const reg = await new ethers.ContractFactory(regArt.abi, regArt.bytecode, deployer).deploy();
    await reg.waitForDeployment();
    regAddr = await reg.getAddress();
    result.BankKeyRegistry = regAddr;
    save(result);
    console.log(`BankKeyRegistry -> ${regAddr} (regulator = ${deployerAddress})`);
  } else {
    console.warn("Paket 'solc' tidak terpasang: BankKeyRegistry dilewati. Jalankan `npm install` di folder scripts lalu ulangi.");
  }

  // 3. Isi saldo bank (opsional). Kegagalan di sini tidak membatalkan deploy.
  const fund = arg("fund");
  if (fund !== undefined) {
    const targets = String(fund).split(",").map((s) => s.trim()).filter(Boolean);
    if (!targets.length) {
      console.warn("PERINGATAN: --fund kosong. Variabel $A/$B kemungkinan belum diisi (langkah 4b). Saldo bank TIDAK diisi.");
    }
    const amount = ethers.parseEther(arg("amount", "1000"));
    for (const to of targets) {
      if (!ethers.isAddress(to)) {
        console.warn(`PERINGATAN: "${to}" bukan alamat Ethereum yang valid, dilewati. Periksa $A/$B (langkah 4b).`);
        continue;
      }
      try {
        const tx = await deployer.sendTransaction({ to, value: amount });
        await tx.wait();
        result.funded.push(to);
        save(result);
        console.log(`Saldo ${ethers.formatEther(amount)} ETH -> ${to}`);
      } catch (e) {
        console.warn(`PERINGATAN: gagal mengisi saldo ${to}: ${e.shortMessage || e.message}`);
      }
    }
  }

  console.log(`\ndeployments.json tersimpan: ${DEP_FILE}`);
  console.log("\n=== Salin ke .env ===");
  console.log("# Bank A & Bank B backend");
  console.log(`KYC_REGISTRY_ADDRESS=${kycAddr}`);
  if (regAddr) console.log(`BANK_KEY_REGISTRY_ADDRESS=${regAddr}`);
  console.log("# Customer Portal backend");
  console.log(`KYC_REGISTRY_ADDRESS_FOR_CUSTOMER_PORTAL=${kycAddr}`);
}

main().catch((e) => {
  console.error("GAGAL:", e.message);
  process.exit(1);
});
