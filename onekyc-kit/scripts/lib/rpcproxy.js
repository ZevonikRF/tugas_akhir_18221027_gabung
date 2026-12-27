// lib/rpcproxy.js
// -----------------------------------------------------------------------------
// Proksi TCP di depan node blockchain (Hardhat) untuk menyimulasikan blockchain
// yang tidak dapat dijangkau, tanpa mematikan Hardhat (state rantai Hardhat
// hilang bila prosesnya dihentikan).
//
//   layanan --RPC_URL--> proksi :8547 --> Hardhat :8546
//
// block()   : proksi berhenti menerima koneksi (pemanggil mendapat
//             ECONNREFUSED) dan memutus semua koneksi yang sedang terbuka.
// unblock() : proksi kembali menerima dan meneruskan koneksi.
// Layanan diarahkan ke proksi lewat variabel lingkungan RPC_URL dan
// RPC_URL_FOR_CUSTOMER_PORTAL (lihat Stack, opsi rpcUrl).
// -----------------------------------------------------------------------------
const net = require("net");
const { CFG, stamp, log } = require("./common");

class RpcProxy {
  constructor({ port = 8547, target = CFG.rpc } = {}) {
    const u = new URL(target);
    this.port = port;
    this.targetHost = u.hostname === "localhost" ? "127.0.0.1" : u.hostname;
    this.targetPort = Number(u.port || 80);
    this.url = `${u.protocol}//127.0.0.1:${port}${u.pathname === "/" ? "" : u.pathname}`;
    this.sockets = new Set();
    this.server = null;
    this.forwarded = 0;
  }

  _listen() {
    return new Promise((resolve, reject) => {
      const server = net.createServer((client) => {
        const upstream = net.connect(this.targetPort, this.targetHost);
        this.forwarded++;
        for (const s of [client, upstream]) {
          this.sockets.add(s);
          s.on("close", () => this.sockets.delete(s));
          s.on("error", () => {});
        }
        client.pipe(upstream);
        upstream.pipe(client);
        client.on("close", () => upstream.destroy());
        upstream.on("close", () => client.destroy());
      });
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", () => { this.server = server; resolve(); });
    });
  }

  async start() {
    await this._listen();
    log(`Proksi RPC :${this.port} -> ${this.targetHost}:${this.targetPort}`);
  }

  // Blockchain "tidak dapat dijangkau"
  async block() {
    const t = Date.now();
    // close() langsung berhenti menerima koneksi baru, tetapi callback-nya baru
    // dipanggil setelah koneksi lama selesai; koneksi lama (keep-alive) diputus
    // di sini agar gangguan berlaku seketika.
    const closed = new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    await closed;
    this.server = null;
    log("Akses blockchain diputus (proksi RPC ditutup)");
    return { t, at: stamp(t), service: "CHAIN", action: "down" };
  }

  async unblock() {
    const t0 = Date.now();
    await this._listen();
    const t = Date.now();
    log("Akses blockchain dipulihkan");
    return { t, at: stamp(t), service: "CHAIN", action: "up", start_ms: t - t0 };
  }

  async stop() {
    const closed = new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    for (const s of this.sockets) s.destroy();
    await closed;
    this.server = null;
  }
}

module.exports = { RpcProxy };
