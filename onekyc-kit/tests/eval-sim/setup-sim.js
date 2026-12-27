// Menyiapkan folder akar tiruan (repo palsu + .env + kunci) untuk uji simulasi.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = process.argv[2];
const here = __dirname;
const pk = "0x" + crypto.randomBytes(32).toString("hex");
const env = [
  `PRIVATE_KEY=${pk}`, `BANK_B_PRIVATE_KEY_FOR_SIM=${pk}`,
  `GATEWAY_JWT_SECRET_FOR_INTERBANK_AUTH=${crypto.randomBytes(16).toString("hex")}`,
  `API_KEY_FOR_BANK_B=${crypto.randomBytes(16).toString("hex")}`,
  `CUSTOMER_PORTAL_INTERNAL_API_URL=http://127.0.0.1:3002/internal`,
  `KEY_MODE=central`,
].join("\n") + "\n";
const ent = { "TA-Bank-A-Portal-BE-main/index.js": "A", "TA-Bank-A-Portal-BE-main/gateaway/index.js": "GA", "TA-Bank-B-Portal-BE-main/index.js": "B", "TA-Customer-Portal-BE-main/index.js": "CP" };
for (const [f, code] of Object.entries(ent)) {
  const p = path.join(root, f);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `process.argv[2] = ${JSON.stringify(code)};\nrequire(${JSON.stringify(path.join(here, "fake-services.js"))});\n`);
}
for (const d of ["TA-Bank-A-Portal-BE-main", "TA-Bank-B-Portal-BE-main", "TA-Customer-Portal-BE-main"]) fs.writeFileSync(path.join(root, d, ".env"), env);
fs.mkdirSync(path.join(here, "keys"), { recursive: true });
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
fs.writeFileSync(path.join(here, "keys", "bankb.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
fs.writeFileSync(path.join(here, "keys", "bankb.pub.pem"), publicKey.export({ type: "spki", format: "pem" }));
console.log("root tiruan siap:", root);
