// utils/keyMode.js
// -----------------------------------------------------------------------------
// [ONEKYC-TOBE] Saklar arsitektur di Customer Portal.
//   central       : as-is (Customer Portal menyimpan bundle + decrypt_key)
//   per_recipient : to-be (Customer Portal hanya menyimpan status KYC)
// -----------------------------------------------------------------------------
function KEY_MODE() {
  const m = (process.env.KEY_MODE || "central").trim().toLowerCase();
  if (!["central", "per_recipient"].includes(m)) {
    throw new Error(`KEY_MODE tidak dikenal: "${m}". Gunakan central | per_recipient.`);
  }
  return m;
}

const isPerRecipient = () => KEY_MODE() === "per_recipient";

// Gateway Home Bank untuk pratinjau data nasabah (revisi KF-CP-09)
const GATEWAY_PORTS = { BANK_A: 4100, BANK_B: 5100 };
function getGatewayBaseUrl(bankCode) {
  const envUrl = process.env[`GATEWAY_URL_${bankCode}`];
  if (envUrl) return envUrl;
  const port = GATEWAY_PORTS[bankCode];
  return port ? `http://localhost:${port}` : null;
}

module.exports = { KEY_MODE, isPerRecipient, getGatewayBaseUrl };
