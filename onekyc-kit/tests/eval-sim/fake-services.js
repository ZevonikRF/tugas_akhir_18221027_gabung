// Layanan tiruan One KYC (Bank A, Gateway A, Bank B, Customer Portal) yang
// meniru perilaku yang relevan untuk skrip evaluasi. BUKAN kode backend asli.
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
require("dotenv").config(); // .env di cwd, tidak menimpa env yang ada
const { call } = require("./fake-mysql2");
const { ethers } = require("ethers");

const CODE = process.argv[2];
const MODE = process.env.KEY_MODE || "central";
const PORT = { A: 4000, GA: 4100, B: 5000, CP: 3002 }[CODE];
const SECRET = process.env.GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = (name) => ({ q: (sql, p) => call(name, sql, p) });
const A = db("banka_portal"), B = db("bankb_portal"), CPd = db("user_database");
const OAEP = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
const KEYS = path.join(__dirname, "keys");
const bankBAddr = () => new ethers.Wallet(process.env.BANK_B_PRIVATE_KEY_FOR_SIM).address.toLowerCase();

function b64urlDec(s) { return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"); }
function verifyJwt(tok) {
  const [h, p, sig] = String(tok).split(".");
  const exp = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  if (sig !== exp) return null;
  const body = JSON.parse(b64urlDec(p));
  if (body.exp && body.exp < Date.now() / 1000) return null;
  return body;
}
function signJwt(payload) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const h = enc({ alg: "HS256", typ: "JWT" }), p = enc({ ...payload, exp: Math.floor(Date.now() / 1000) + 300 });
  return `${h}.${p}.` + crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
const cbcEnc = (txt, keyHex) => { const iv = crypto.randomBytes(16); const c = crypto.createCipheriv("aes-256-cbc", Buffer.from(keyHex, "hex"), iv); return iv.toString("hex") + ":" + Buffer.concat([c.update(txt, "utf8"), c.final()]).toString("hex"); };
const cbcDec = (t, keyHex) => { const [iv, ct] = t.split(":"); const d = crypto.createDecipheriv("aes-256-cbc", Buffer.from(keyHex, "hex"), Buffer.from(iv, "hex")); return Buffer.concat([d.update(Buffer.from(ct, "hex")), d.final()]).toString("utf8"); };
const KEK = Buffer.alloc(32, 7);

const routes = {
  A: {
    "POST /kyc-requests/:id/send-to-chain": async (id) => {
      const [r] = await A.q("SVC GET_REQ", ["a_req", id]);
      const bundle = JSON.stringify({ ktpData: "data:image/png;base64,AAAA" + id, kycData: "data:application/pdf;base64,BBBB" + id });
      const hash = crypto.createHash("sha256").update(bundle).digest("hex");
      await A.q("SVC UPSERT_PROFILE", ["a_profiles", r.client_id, { chain_hash: hash }]);
      let warning;
      if (MODE === "central") {
        try {
          const resp = await fetch("http://127.0.0.1:3002/internal/sync-kyc-bundle", { method: "POST", body: JSON.stringify({ userId: r.client_id, bundle }) });
          const j = await resp.json();
          await A.q("SVC UPSERT_PROFILE", ["a_profiles", r.client_id, { encrypted_bundle: j.encrypted_bundle }]);
        } catch (e) { warning = "On-chain TX successful, but Customer Portal bundle synchronization failed."; }
      } else {
        const dek = crypto.randomBytes(32), iv = crypto.randomBytes(12);
        const c = crypto.createCipheriv("aes-256-gcm", dek, iv);
        const ct = Buffer.concat([c.update(bundle), c.final()]);
        const wiv = crypto.randomBytes(12); const w = crypto.createCipheriv("aes-256-gcm", KEK, wiv);
        const wct = Buffer.concat([w.update(dek), w.final()]);
        await A.q("SVC UPSERT_PROFILE", ["a_profiles", r.client_id, { is_home_bank: 1, encrypted_bundle: ct.toString("hex"), iv: iv.toString("hex"), auth_tag: c.getAuthTag().toString("hex"), wrapped_dek: `${wiv.toString("hex")}:${w.getAuthTag().toString("hex")}:${wct.toString("hex")}` }]);
        try { await fetch("http://127.0.0.1:3002/internal/sync-kyc-status", { method: "POST", body: JSON.stringify({ userId: r.client_id }) }); }
        catch (e) { warning = "On-chain TX successful, but Customer Portal bundle synchronization failed."; }
      }
      await sleep(30);
      return [200, { success: true, txHash: "0x" + crypto.randomBytes(32).toString("hex"), version: 1, ...(warning ? { warning } : {}) }];
    },
  },
  GA: {
    "GET /kyc-files/:id": async (id, req) => {
      const badge = verifyJwt((req.headers.authorization || "").replace("Bearer ", ""));
      if (!badge) return [401, { error: "Invalid badge" }];
      const [p] = await A.q("SELECT * FROM user_profiles WHERE user_id = ?", [Number(id)]);
      if (MODE === "central") return p && p.encrypted_bundle ? [200, p.encrypted_bundle, "text"] : [404, { error: "not found" }];
      const parts = await A.q("SVC PARTS", [id]);
      const log = (result, reason) => A.q("SVC LOG_ACCESS", [{ user_id: Number(id), key_mode: MODE, requester_address: badge.address, purpose: "reuse", result, reason }]);
      if (!parts.includes(badge.address)) { await log("denied", "not participant"); return [403, { error: "Access Denied: not participant" }]; }
      const [ivh, tag, ct] = p.wrapped_dek.split(":"); const d = crypto.createDecipheriv("aes-256-gcm", KEK, Buffer.from(ivh, "hex")); d.setAuthTag(Buffer.from(tag, "hex"));
      const dek = Buffer.concat([d.update(Buffer.from(ct, "hex")), d.final()]);
      const wrappedDek = crypto.publicEncrypt({ key: fs.readFileSync(path.join(KEYS, "bankb.pub.pem")), ...OAEP }, dek).toString("base64");
      await log("granted");
      return [200, { keyMode: "per_recipient", encryptedBundle: p.encrypted_bundle, iv: p.iv, authTag: p.auth_tag, wrappedDek }];
    },
  },
  CP: {
    "POST /internal/sync-kyc-bundle": async (_, req, body) => {
      const key = crypto.randomBytes(32).toString("hex");
      const enc = cbcEnc(body.bundle, key);
      await CPd.q("SVC UPSERT_PROFILE", ["cp_profiles", body.userId, process.env.SIM_CP_NO_BUNDLE ? { decrypt_key: key } : { decrypt_key: key, encrypted_bundle: enc }]);
      return [200, { encrypted_bundle: enc }];
    },
    "POST /internal/sync-kyc-status": async (_, req, body) => { await CPd.q("SVC UPSERT_PROFILE", ["cp_profiles", body.userId, { kyc_status: "verified" }]); return [200, {}]; },
    "POST /internal/request-decryption-key": async (_, req, body) => {
      if (req.headers["x-api-key"] !== process.env.API_KEY_FOR_BANK_B) return [401, { error: "Bank authentication failed" }];
      if (MODE === "per_recipient") return [410, { error: "Gone" }];
      const parts = await A.q("SVC PARTS", [body.userId]);
      if (!parts.includes(bankBAddr())) return [403, { error: "not a paying participant" }];
      const [p] = await CPd.q("SELECT * FROM user_profiles WHERE user_id = ?", [body.userId]);
      return p && p.decrypt_key ? [200, { decryptKey: p.decrypt_key }] : [404, { error: "no key" }];
    },
  },
  B: {
    "POST /kyc-requests/:id/pay": async (id) => {
      const [r] = await B.q("SVC GET_REQ", ["b_req", id]);
      await B.q("SVC ADD_PART", [r.client_id, bankBAddr()]);
      await B.q("SVC SET_REQ", ["b_req", id, { status_kyc: "paid" }]);
      return [200, { ok: true }];
    },
    "POST /kyc-requests/:id/fetch-and-verify-reuse": async (id) => {
      const t0 = performance.now();
      const [r] = await B.q("SVC GET_REQ", ["b_req", id]);
      if (!r || r.status_kyc !== "paid") return [404, { error: "not paid" }];
      await B.q("SVC SET_REQ", ["b_req", id, { status_kyc: "verified" }]);
      const timings = {};
      const fail = async (stage, status, error) => {
        await B.q("SVC LOG_REUSE", [{ request_id: Number(id), client_id: r.client_id, key_mode: MODE, ok: 0, error_stage: stage, ...timings, t_total_ms: performance.now() - t0 }]);
        return [status, { error, stage, keyMode: MODE, timings }];
      };
      const tm = async (k, fn) => { const s = performance.now(); try { return await fn(); } finally { timings[k] = +(performance.now() - s).toFixed(3); } };
      const gw = async () => {
        let resp;
        try { resp = await fetch(`http://127.0.0.1:4100/kyc-files/${r.client_id}`, { headers: { Authorization: `Bearer ${signJwt({ address: bankBAddr() })}` } }); }
        catch (e) { throw Object.assign(new Error("Home Bank Gateway unreachable."), { stage: "fetch", status: 502 }); }
        if (!resp.ok) throw Object.assign(new Error("Failed to fetch"), { stage: "fetch", status: resp.status });
        return resp;
      };
      let bundle;
      try {
        await sleep(MODE === "central" ? 8 + Math.random() * 6 : 10 + Math.random() * 6);
        if (MODE === "central") {
          const key = await tm("t_key_ms", async () => {
            let resp;
            try { resp = await fetch("http://127.0.0.1:3002/internal/request-decryption-key", { method: "POST", headers: { "x-api-key": process.env.API_KEY_FOR_BANK_B }, body: JSON.stringify({ userId: r.client_id }) }); }
            catch (e) { throw Object.assign(new Error("Could not obtain key"), { stage: "key", status: 500 }); }
            if (!resp.ok) throw Object.assign(new Error("Failed to obtain key"), { stage: "key", status: 502 });
            return (await resp.json()).decryptKey;
          });
          const hex = await tm("t_fetch_ms", async () => (await gw()).text());
          bundle = await tm("t_decrypt_ms", async () => { try { return JSON.parse(cbcDec(hex, key)); } catch (e) { throw Object.assign(new Error("decrypt"), { stage: "decrypt", status: 500 }); } });
        } else {
          const env = await tm("t_fetch_ms", async () => (await gw()).json());
          const dek = await tm("t_unwrap_ms", async () => { try { return crypto.privateDecrypt({ key: fs.readFileSync(path.join(KEYS, "bankb.pem")), ...OAEP }, Buffer.from(env.wrappedDek, "base64")); } catch (e) { throw Object.assign(new Error("unwrap"), { stage: "unwrap", status: 500 }); } });
          bundle = await tm("t_decrypt_ms", async () => { try { const d = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(env.iv, "hex")); d.setAuthTag(Buffer.from(env.authTag, "hex")); return JSON.parse(Buffer.concat([d.update(Buffer.from(env.encryptedBundle, "hex")), d.final()]).toString()); } catch (e) { throw Object.assign(new Error("decrypt"), { stage: "decrypt", status: 500 }); } });
        }
      } catch (e) {
        return fail(e.stage || "unknown", e.status || 500, e.message);
      }
      const [p] = await A.q("SELECT * FROM user_profiles WHERE user_id = ?", [r.client_id]);
      const match = await tm("t_hash_ms", async () => crypto.createHash("sha256").update(JSON.stringify(bundle)).digest("hex") === p.chain_hash);
      await B.q("SVC LOG_REUSE", [{ request_id: Number(id), client_id: r.client_id, key_mode: MODE, ok: match ? 1 : 0, error_stage: match ? null : "hash_mismatch", ...timings, t_total_ms: performance.now() - t0 }]);
      return [200, { match, keyMode: MODE, timings }];
    },
  },
}[CODE];

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const parts = req.url.split("/");
    const id = parts[2] === "kyc-requests" ? null : null;
    for (const [k, fn] of Object.entries(routes)) {
      const [method, pat] = k.split(" ");
      const re = new RegExp("^" + pat.replace(":id", "(\\d+)") + "$");
      const m = req.url.match(re);
      if (method === req.method && m) {
        try {
          const [st, out, type] = await fn(m[1], req, body ? JSON.parse(body) : {});
          res.statusCode = st;
          if (type === "text") res.end(out); else { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(out)); }
        } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: e.message })); }
        return;
      }
    }
    res.statusCode = 404; res.end("{}");
  });
}).listen(PORT, () => console.log(`fake ${CODE} :${PORT} KEY_MODE=${MODE}`));
