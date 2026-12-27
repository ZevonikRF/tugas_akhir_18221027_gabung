// tests/stub/preload.js
// -----------------------------------------------------------------------------
// Dimuat dengan `node -r preload.js <service>`. Menggantikan:
//   * dbConnection.js  -> basis data tiruan di memori (berdasarkan pola SQL)
//   * ethers.Contract  -> kontrak tiruan (KycRegistryV3 + BankKeyRegistry)
//   * ethers.JsonRpcProvider -> provider tiruan (tanpa jaringan)
// Kode backend yang diuji TIDAK diubah; hanya dependensinya yang ditiru.
// Semua penulisan DB dicatat ke STUB_LOG (JSON Lines) untuk diperiksa runner.
// -----------------------------------------------------------------------------
const Module = require("module");
const fs = require("fs");
const path = require("path");

const ROLE = process.env.STUB_ROLE;
const FX = JSON.parse(fs.readFileSync(process.env.STUB_FIXTURE, "utf8"));
const LOG = process.env.STUB_LOG;

function record(entry) {
  if (LOG) fs.appendFileSync(LOG, JSON.stringify({ role: ROLE, ...entry }) + "\n");
}

// ---------------------------------------------------------------- DB tiruan
function tamper(hex) {
  // ubah satu karakter hex di tengah ciphertext
  const i = Math.floor(hex.length / 2);
  return hex.slice(0, i) + (hex[i] === "0" ? "1" : "0") + hex.slice(i + 1);
}

function handle(sql, params) {
  const s = sql.replace(/\s+/g, " ").trim();
  const isWrite = /^(INSERT|UPDATE|DELETE)/i.test(s);
  if (isWrite) record({ sql: s, params });

  if (ROLE === "cp") {
    if (/SELECT decrypt_key FROM user_profiles/i.test(s))
      return FX.cp.decryptKey ? [{ decrypt_key: FX.cp.decryptKey }] : [];
    if (/SELECT first_bank_code FROM user_profiles/i.test(s)) return [{ first_bank_code: "BANK_A" }];
  }
  if (ROLE === "gatewayA") {
    if (/SELECT encrypted_bundle, iv, auth_tag, wrapped_dek/i.test(s)) {
      const env = { ...FX.bankA.envelope };
      if (process.env.STUB_TAMPER === "1") env.encrypted_bundle = tamper(env.encrypted_bundle);
      return [env];
    }
    if (/SELECT encrypted_bundle FROM user_profiles WHERE user_id = \?$/i.test(s)) {
      let b = FX.bankA.cbcBundle;
      if (process.env.STUB_TAMPER === "1") {
        const [iv, ct] = b.split(":");
        b = iv + ":" + tamper(ct);
      }
      return [{ encrypted_bundle: b }];
    }
  }
  if (ROLE === "bankB") {
    if (/SELECT client_id, home_bank_code FROM user_kyc_request/i.test(s))
      return [{ client_id: FX.clientId, home_bank_code: "BANK_A" }];
  }
  if (isWrite) return { affectedRows: 1, insertId: 1 };
  return [];
}

const fakeDb = {
  query(sql, params, cb) {
    if (typeof params === "function") [cb, params] = [params, []];
    let result, err = null;
    try {
      result = handle(typeof sql === "string" ? sql : sql.sql, params || []);
    } catch (e) {
      err = e;
    }
    setImmediate(() => cb && cb(err, result));
  },
  getConnection(cb) { setImmediate(() => cb(null, { release() {}, query: fakeDb.query })); },
  connect(cb) { setImmediate(() => cb && cb(null)); },
  on() {},
  end(cb) { cb && cb(); },
};

// ---------------------------------------------------------------- ethers tiruan
const realEthers = require(require.resolve("ethers", { paths: [process.cwd()] }));

class FakeProvider {
  constructor(url) { this.url = url; }
  async getNetwork() { return { chainId: 31337n, name: "stub" }; }
}

function participants() {
  const list = process.env.STUB_PARTICIPANTS != null
    ? process.env.STUB_PARTICIPANTS.split(",").filter(Boolean)
    : FX.chain.participants;
  return list;
}

class FakeContract {
  constructor(address, abi, runner) {
    this.target = address;
    this.runner = runner;
    this.interface = { parseLog: () => null };
  }
  async getVersionCount() { return BigInt(FX.chain.versionCount); }
  async getKycByVersion() { return { issuer: FX.chain.homeBank }; }
  async getParticipatingBanks() { return participants(); }
  async getLatestKyc() { return { hashKtp: FX.chain.hashKtp, hashKyc: FX.chain.hashKyc }; }
  async getBankEncPubKey(addr) { return FX.chain.pubkeysDerHex[String(addr).toLowerCase()] || "0x"; }
  on() {}
}

const fakeEthers = Object.assign({}, realEthers, { Contract: FakeContract, JsonRpcProvider: FakeProvider });
fakeEthers.ethers = fakeEthers;

// ---------------------------------------------------------------- hook require
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "ethers") return fakeEthers;
  // node_modules peneliti berisi biner bcrypt hasil kompilasi Windows; tiruan
  // ini hanya agar Customer Portal bisa dimuat (tidak ada uji yang memakai PIN).
  if (request === "bcrypt") {
    return {
      hash: async (s) => "stub$" + s, compare: async (a, b) => b === "stub$" + a,
      hashSync: (s) => "stub$" + s, compareSync: (a, b) => b === "stub$" + a, genSalt: async () => "",
    };
  }
  if (/dbConnection(\.js)?$/.test(request)) return fakeDb;
  return origLoad.apply(this, arguments);
};

record({ event: "start", pid: process.pid, keyMode: process.env.KEY_MODE || "central" });
