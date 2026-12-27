// tests/run_tests.js
// -----------------------------------------------------------------------------
// Uji integrasi backend hasil patch, KEDUA mode, dengan blockchain & DB tiruan.
// Proses yang dijalankan adalah index.js / gateaway/index.js ASLI hasil patch.
//   node run_tests.js <folder repo hasil patch> <folder fixture>
// -----------------------------------------------------------------------------
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const path = require("path");

const [root, fxDir] = process.argv.slice(2);
const FX = JSON.parse(fs.readFileSync(path.join(fxDir, "fixture.json"), "utf8"));
const PRELOAD = path.join(__dirname, "stub", "preload.js");
const LOG = path.join(fxDir, "writes.jsonl");
const jwt = require(path.join(root, "TA-Bank-B-Portal-BE-main/node_modules/jsonwebtoken"));
const PREVIEW_KEY = crypto.randomBytes(16).toString("hex");

const SERVICES = {
  cp: { dir: "TA-Customer-Portal-BE-main", entry: "index.js", port: 3002 },
  gatewayA: { dir: "TA-Bank-A-Portal-BE-main", entry: "gateaway/index.js", port: 4100 },
  bankB: { dir: "TA-Bank-B-Portal-BE-main", entry: "index.js", port: 5000 },
};

function waitPort(port, ms = 15000) {
  const end = Date.now() + ms;
  return new Promise((ok, nok) => {
    (function tryOnce() {
      const s = net.connect(port, "127.0.0.1");
      s.on("connect", () => { s.destroy(); ok(); });
      s.on("error", () => (Date.now() > end ? nok(new Error(`port ${port} tidak siap`)) : setTimeout(tryOnce, 150)));
    })();
  });
}

async function start(names, extraEnv) {
  const procs = [];
  for (const name of names) {
    const svc = SERVICES[name];
    const cwd = path.join(root, svc.dir);
    const env = {
      ...process.env,
      STUB_ROLE: name,
      STUB_FIXTURE: path.join(fxDir, "fixture.json"),
      STUB_LOG: LOG,
      BUNDLE_KEK_HEX: FX.kek,
      CP_PREVIEW_API_KEY: PREVIEW_KEY,
      BANK_KEY_SOURCE: "file",
      BANK_PUBKEYS_FILE: path.join(fxDir, "bank-pubkeys.json"),
      BANK_KEY_REGISTRY_ADDRESS: "0x000000000000000000000000000000000000bEEF",
      BANK_ENC_PRIVATE_KEY_PATH: FX.keys.BANK_B,
      ...extraEnv,
    };
    const p = spawn(process.execPath, ["-r", PRELOAD, svc.entry], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    p.out = "";
    p.stdout.on("data", (d) => (p.out += d));
    p.stderr.on("data", (d) => (p.out += d));
    p.name = name;
    procs.push(p);
  }
  try {
    await Promise.all(names.map((n) => waitPort(SERVICES[n].port)));
  } catch (e) {
    for (const p of procs) console.error(`--- log ${p.name} ---\n${p.out.slice(-3000)}`);
    await stop(procs);
    throw e;
  }
  return procs;
}

function stop(procs) {
  return Promise.all(procs.map((p) => new Promise((ok) => {
    if (p.exitCode !== null) return ok();
    p.on("exit", ok);
    p.kill("SIGTERM");
  })));
}

async function http(method, url, { body, headers } = {}) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}

const reuse = () => http("POST", "http://127.0.0.1:5000/kyc-requests/101/fetch-and-verify-reuse");
const writes = (role, re) => fs.readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((w) => w.role === role && w.sql && re.test(w.sql));

const results = [];
async function scenario(id, title, services, env, fn) {
  fs.writeFileSync(LOG, "");
  let procs = [];
  let pass = false, note = "";
  try {
    procs = await start(services, env);
    note = await fn();
    pass = true;
  } catch (e) {
    note = e.message;
    for (const p of procs) if (process.env.VERBOSE) console.error(`--- log ${p.name} ---\n${p.out.slice(-4000)}`);
  } finally {
    await stop(procs);
  }
  results.push({ id, title, pass, note });
  console.log(`${pass ? "LULUS" : "GAGAL"}  ${id}  ${title}\n        ${note}`);
}

function expect(cond, msg) { if (!cond) throw new Error(msg); }

(async () => {
  const C = { KEY_MODE: "central" };
  const T = { KEY_MODE: "per_recipient" };

  // ------------------------------------------------------------ fungsional
  await scenario("F-01", "as-is: re-use berhasil", ["cp", "gatewayA", "bankB"], C, async () => {
    const r = await reuse();
    expect(r.status === 200 && r.json.match === true, `status ${r.status} ${r.text.slice(0, 200)}`);
    expect(r.json.keyMode === "central" && r.json.timings.t_key_ms > 0, "timings as-is tidak lengkap");
    const log = writes("bankB", /INSERT INTO reuse_stage_log/);
    expect(log.length === 1 && log[0].params[2] === "central" && log[0].params[3] === 1, "reuse_stage_log tidak tercatat");
    return `match=true, tahap(ms) ${JSON.stringify(r.json.timings)}`;
  });

  await scenario("F-02", "to-be: re-use berhasil (kunci publik dari file)", ["gatewayA", "bankB"], T, async () => {
    const r = await reuse();
    expect(r.status === 200 && r.json.match === true, `status ${r.status} ${r.text.slice(0, 200)}`);
    expect(r.json.keyMode === "per_recipient" && r.json.timings.t_unwrap_ms > 0 && r.json.timings.t_key_ms === undefined, "timings to-be tidak sesuai");
    expect(writes("gatewayA", /INSERT INTO bundle_access_log/).some((w) => w.params[3] === "granted"), "akses granted tidak tercatat");
    return `match=true tanpa Customer Portal berjalan, tahap(ms) ${JSON.stringify(r.json.timings)}`;
  });

  await scenario("F-03", "to-be: re-use berhasil (kunci publik dari BankKeyRegistry on-chain)", ["gatewayA", "bankB"], { ...T, BANK_KEY_SOURCE: "onchain" }, async () => {
    const r = await reuse();
    expect(r.status === 200 && r.json.match === true, `status ${r.status} ${r.text.slice(0, 200)}`);
    return "match=true, kunci publik dibaca via getBankEncPubKey";
  });

  // ------------------------------------------------------------ keamanan
  await scenario("SK-NFR-08", "to-be: bank bukan peserta ditolak Gateway", ["gatewayA", "bankB"], { ...T, STUB_PARTICIPANTS: "" }, async () => {
    const r = await reuse();
    expect(r.status === 403 && r.json.stage === "fetch", `status ${r.status} ${r.text.slice(0, 200)}`);
    expect(writes("gatewayA", /INSERT INTO bundle_access_log/).some((w) => w.params[3] === "denied"), "penolakan tidak tercatat");
    return "403 di Gateway, tercatat di bundle_access_log (denied)";
  });

  await scenario("INFO-01", "as-is: Gateway menyajikan ciphertext ke bank bukan peserta", ["gatewayA"], { ...C, STUB_PARTICIPANTS: "" }, async () => {
    const badge = jwt.sign({ address: FX.addresses.C }, FX.jwtSecret, { expiresIn: "5m" });
    const r = await http("GET", `http://127.0.0.1:4100/kyc-files/${FX.clientId}`, { headers: { Authorization: `Bearer ${badge}` } });
    expect(r.status === 200 && r.text.includes(":"), `status ${r.status}`);
    return "200: pada as-is penjaga akses hanya di Customer Portal (pelepasan kunci), bukan di Gateway";
  });

  await scenario("SK-NFR-09", "to-be: ciphertext diubah terdeteksi auth tag GCM", ["gatewayA", "bankB"], { ...T, STUB_TAMPER: "1" }, async () => {
    const r = await reuse();
    expect(r.status === 500 && r.json.stage === "decrypt", `status ${r.status} ${r.text.slice(0, 200)}`);
    return `ditolak pada tahap decrypt: ${r.json.detail}`;
  });

  await scenario("INFO-02", "as-is: ciphertext diubah (AES-CBC tanpa auth tag)", ["cp", "gatewayA", "bankB"], { ...C, STUB_TAMPER: "1" }, async () => {
    const r = await reuse();
    const where = r.status === 200 ? `lolos dekripsi, tertangkap hash matching (match=${r.json.match})` : `gagal pada tahap ${r.json && r.json.stage}`;
    expect(!(r.status === 200 && r.json.match === true), "data rusak diterima!");
    return where;
  });

  await scenario("SK-NFR-05", "to-be: penyerang memalsukan JWT sebagai Bank B tidak bisa membuka DEK", ["gatewayA"], T, async () => {
    const badge = jwt.sign({ address: FX.addresses.B }, FX.jwtSecret, { expiresIn: "5m" });
    const r = await http("GET", `http://127.0.0.1:4100/kyc-files/${FX.clientId}`, { headers: { Authorization: `Bearer ${badge}` } });
    expect(r.status === 200 && r.json.wrappedDek, `status ${r.status}`);
    const OAEP = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
    let attackerOk = true;
    try {
      crypto.privateDecrypt({ key: fs.readFileSync(FX.keys.BANK_C), ...OAEP }, Buffer.from(r.json.wrappedDek, "base64"));
    } catch { attackerOk = false; }
    const legit = crypto.privateDecrypt({ key: fs.readFileSync(FX.keys.BANK_B), ...OAEP }, Buffer.from(r.json.wrappedDek, "base64"));
    expect(!attackerOk && legit.length === 32, "isolasi penerima gagal");
    return "amplop didapat, tetapi DEK hanya terbuka dengan kunci privat Bank B";
  });

  await scenario("SK-NFR-10", "to-be: bank memakai kunci privat yang salah", ["gatewayA", "bankB"], { ...T, BANK_ENC_PRIVATE_KEY_PATH: FX.keys.BANK_C }, async () => {
    const r = await reuse();
    expect(r.status === 500 && r.json.stage === "unwrap", `status ${r.status} ${r.text.slice(0, 200)}`);
    return "gagal pada tahap unwrap";
  });

  await scenario("SK-NFR-04", "to-be: Customer Portal tidak menerima/melepas data maupun kunci", ["cp"], T, async () => {
    const h = { "X-API-Key": FX.cpApiKeyB };
    const k = await http("POST", "http://127.0.0.1:3002/internal/request-decryption-key", { body: { userId: 1 }, headers: h });
    const b = await http("POST", "http://127.0.0.1:3002/internal/sync-kyc-bundle", { body: { userId: 1, ktpData: "x", kycData: "y" }, headers: h });
    const s = await http("POST", "http://127.0.0.1:3002/internal/sync-kyc-status", { body: { userId: 1, kycStatus: "success", kycVersion: 1 }, headers: h });
    expect(k.status === 410 && b.status === 410 && s.status === 200, `status ${k.status}/${b.status}/${s.status}`);
    const all = fs.readFileSync(LOG, "utf8");
    expect(!/decrypt_key\s*=|encrypted_bundle\s*=|customer_ktp/.test(writes("cp", /UPDATE/).map((w) => w.sql).join(" ")), "CP menulis kolom kunci/data");
    expect(!all.includes(FX.plaintextSample), "data mentah ditemukan di penulisan DB");
    return "request-decryption-key 410, sync-kyc-bundle 410, sync-kyc-status 200 (status saja)";
  });

  await scenario("F-04", "to-be: pratinjau nasabah via Gateway (revisi KF-CP-09)", ["gatewayA"], T, async () => {
    const bad = await http("GET", `http://127.0.0.1:4100/customer-preview/${FX.clientId}`, { headers: { "X-API-Key": "salah" } });
    const ok = await http("GET", `http://127.0.0.1:4100/customer-preview/${FX.clientId}`, { headers: { "X-API-Key": PREVIEW_KEY } });
    expect(bad.status === 401 && ok.status === 200 && ok.json.ktpData.startsWith("data:image/png"), `status ${bad.status}/${ok.status}`);
    expect(ok.headers.get("cache-control") === "no-store", "header no-store tidak ada");
    return "kunci API salah 401, benar 200 + Cache-Control: no-store";
  });

  await scenario("F-06", "as-is: Customer Portal menerima sinkronisasi dokumen > 100 KB (tanpa 413)", ["cp"], C, async () => {
    const big = "data:image/png;base64," + crypto.randomBytes(300 * 1024).toString("base64");
    const r = await http("POST", "http://127.0.0.1:3002/internal/sync-kyc-bundle", {
      body: { userId: 1, ktpData: big, kycData: big }, headers: { "X-API-Key": FX.cpApiKeyB },
    });
    expect(r.status !== 413, `masih 413 (batas body Customer Portal belum dinaikkan)`);
    return `body ${(JSON.stringify({ ktpData: big, kycData: big }).length / 1024).toFixed(0)} KiB diterima parser (status ${r.status})`;
  });

  // ------------------------------------------------------------ availability
  await scenario("AV-01", "as-is: Customer Portal mati -> re-use baru gagal", ["gatewayA", "bankB"], C, async () => {
    const r = await reuse();
    expect(r.status >= 500 && r.json.stage === "key", `status ${r.status} ${r.text.slice(0, 200)}`);
    return `status ${r.status}, gagal pada tahap key`;
  });

  await scenario("AV-02", "to-be: Customer Portal mati -> re-use baru tetap berhasil", ["gatewayA", "bankB"], T, async () => {
    const r = await reuse();
    expect(r.status === 200 && r.json.match === true, `status ${r.status}`);
    return "status 200, match=true";
  });

  for (const [id, mode, svcs] of [["AV-03", C, ["cp", "bankB"]], ["AV-04", T, ["bankB"]]]) {
    await scenario(id, `${mode.KEY_MODE === "central" ? "as-is" : "to-be"}: Gateway Home Bank mati -> re-use baru gagal`, svcs, mode, async () => {
      const r = await reuse();
      expect(r.status === 502 && r.json.stage === "fetch", `status ${r.status} ${r.text.slice(0, 200)}`);
      return "status 502, gagal pada tahap fetch (ketergantungan Home Bank tetap ada di kedua mode)";
    });
  }

  // ------------------------------------------------------------ Home Bank menyimpan amplop
  await scenario("F-05", "to-be: Home Bank mengenkripsi sendiri dan hanya mengirim status ke CP", ["cp"], T, async () => {
    const script = `
      require("dotenv").config();
      const { storeEnvelopeAndSyncStatus } = require("./utils/homeBankEnvelope");
      storeEnvelopeAndSyncStatus(1, ${JSON.stringify("data:image/png;base64,QUJD" + FX.plaintextSample)}, "data:application/pdf;base64,REVG", 2, "BANK_A")
        .then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });`;
    await new Promise((ok, nok) => {
      const p = spawn(process.execPath, ["-r", PRELOAD, "-e", script], {
        cwd: path.join(root, "TA-Bank-A-Portal-BE-main"),
        env: { ...process.env, STUB_ROLE: "homebankA", STUB_FIXTURE: path.join(fxDir, "fixture.json"), STUB_LOG: LOG, BUNDLE_KEK_HEX: FX.kek, KEY_MODE: "per_recipient" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let o = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d));
      p.on("exit", (c) => (c === 0 ? ok() : nok(new Error(o.slice(-800)))));
    });
    const ins = writes("homebankA", /INSERT INTO user_profiles/);
    expect(ins.length === 1, "amplop tidak tersimpan");
    const [uid, ct, iv, tag, wrapped, ver] = ins[0].params;
    expect(iv.length === 24 && tag.length === 32 && wrapped.split(":").length === 3 && ver === 2, "format amplop salah");
    expect(!JSON.stringify(ins[0].params).includes(FX.plaintextSample), "plaintext tersimpan di bank");
    const cpw = writes("cp", /UPDATE user_profiles/);
    expect(cpw.length === 1 && !JSON.stringify(cpw[0].params).includes(FX.plaintextSample), "CP menerima data");
    return `amplop tersimpan (iv 12B, tag 16B, DEK terbungkus KEK), CP menerima: ${JSON.stringify(cpw[0].params)}`;
  });

  const failed = results.filter((r) => !r.pass);
  fs.writeFileSync(path.join(fxDir, "test-results.json"), JSON.stringify(results, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} skenario lulus`);
  process.exit(failed.length ? 1 : 0);
})();
