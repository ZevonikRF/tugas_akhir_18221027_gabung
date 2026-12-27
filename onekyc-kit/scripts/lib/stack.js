// lib/stack.js
// -----------------------------------------------------------------------------
// Pengelola layanan backend One KYC untuk skrip evaluasi.
//
// Keempat layanan dijalankan sebagai proses anak (setara start-all.ps1), dengan
// KEY_MODE dan GATEWAY_ACCESS_LOG diberikan lewat variabel lingkungan sehingga
// berkas .env tidak perlu diubah ketika berganti mode. dotenv pada backend
// tidak menimpa variabel yang sudah ada, jadi nilai dari sini yang berlaku.
//
// Keluaran setiap layanan ditulis ke <folder hasil>/logs/<kode>-<mode>.log.
// Skrip dapat menghentikan dan menyalakan ulang satu layanan (injeksi gangguan
// NF01/NF04) dan mencatat stempel waktunya.
// -----------------------------------------------------------------------------
const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { CFG, ORIGINAL_ENV, sleep, log, stamp } = require("./common");

const SERVICES = {
  A:  { dir: "TA-Bank-A-Portal-BE-main",   entry: "index.js",                       port: 4000, title: "Bank A" },
  GA: { dir: "TA-Bank-A-Portal-BE-main",   entry: path.join("gateaway", "index.js"), port: 4100, title: "Gateway Bank A" },
  B:  { dir: "TA-Bank-B-Portal-BE-main",   entry: "index.js",                       port: 5000, title: "Bank B" },
  CP: { dir: "TA-Customer-Portal-BE-main", entry: "index.js",                       port: 3002, title: "Customer Portal" },
};
const ALIASES = { cp: "CP", gateway: "GA", ga: "GA", "gateway-a": "GA", a: "A", "bank-a": "A", b: "B", "bank-b": "B" };
const serviceCode = (s) => {
  const c = ALIASES[String(s).toLowerCase()] || String(s).toUpperCase();
  if (!SERVICES[c]) throw new Error(`Layanan tidak dikenal: ${s} (cp | gateway | a | b)`);
  return c;
};

function portOpen(port, host = "127.0.0.1", timeoutMs = 500) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

// PID yang mendengarkan pada port (untuk --kill-existing).
function pidsOnPort(port) {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" });
      return [...new Set(out.split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/))
        .filter((c) => c.length >= 5 && /LISTEN/i.test(c[3]) && c[1].endsWith(`:${port}`))
        .map((c) => Number(c[4])).filter(Boolean))];
    }
    const out = execFileSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
    return out.split(/\s+/).map(Number).filter(Boolean);
  } catch (_) {
    return [];
  }
}
function killPid(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch (_) {}
}

async function rpcAlive(url = CFG.rpc) {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
      signal: AbortSignal.timeout(3000),
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

class Stack {
  /**
   * @param {object} o
   * @param {string} o.mode            central | per_recipient
   * @param {string} o.logDir          folder log layanan
   * @param {boolean} [o.accessLog]    GATEWAY_ACCESS_LOG (default ON)
   * @param {boolean} [o.external]     layanan dijalankan sendiri oleh pengguna (tidak dikelola)
   * @param {boolean} [o.killExisting] hentikan proses lain yang memakai port layanan
   * @param {string} [o.rpcUrl]        RPC pengganti untuk semua layanan (proksi gangguan)
   */
  constructor({ mode, logDir, accessLog = true, external = false, killExisting = false, root = CFG.root, rpcUrl = null }) {
    this.mode = mode;
    this.logDir = logDir;
    this.accessLog = accessLog;
    this.external = external;
    this.killExisting = killExisting;
    this.root = root;
    this.rpcUrl = rpcUrl; // bila diisi, semua layanan memakai RPC ini (proksi gangguan)
    this.procs = {};
    this.events = []; // {t, service, action}
    fs.mkdirSync(logDir, { recursive: true });
    Stack.live.add(this);
  }

  env() {
    const env = { ...ORIGINAL_ENV };
    delete env.KEY_MODE;
    env.KEY_MODE = this.mode;
    env.GATEWAY_ACCESS_LOG = this.accessLog ? "1" : "0";
    if (this.rpcUrl) {
      env.RPC_URL = this.rpcUrl;
      env.RPC_URL_FOR_CUSTOMER_PORTAL = this.rpcUrl;
    }
    return env;
  }

  record(service, action, extra = {}) {
    const e = { t: Date.now(), at: stamp(), service, action, ...extra };
    this.events.push(e);
    return e;
  }

  async start(code, { timeoutMs = 90000 } = {}) {
    code = serviceCode(code);
    const s = SERVICES[code];
    if (this.external) throw new Error("Mode --external: layanan tidak dikelola skrip, tidak dapat dijalankan dari sini.");
    if (await portOpen(s.port)) {
      if (!this.killExisting) {
        throw new Error(
          `Port ${s.port} (${s.title}) sudah dipakai. Tutup jendela start-all.ps1 / jalankan stop-port.ps1, ` +
          `atau tambahkan --kill-existing.`
        );
      }
      for (const pid of pidsOnPort(s.port)) killPid(pid);
      await this.waitPort(s.port, false, 15000);
    }
    const dir = path.join(this.root, s.dir);
    if (!fs.existsSync(path.join(dir, s.entry))) throw new Error(`${path.join(dir, s.entry)} tidak ditemukan. Periksa --root.`);
    const logFile = path.join(this.logDir, `${code}-${this.mode}.log`);
    const out = fs.openSync(logFile, "a");
    fs.writeSync(out, `\n===== ${stamp()} start ${s.title} KEY_MODE=${this.mode} =====\n`);
    const t0 = Date.now();
    const child = spawn(process.execPath, [s.entry], { cwd: dir, env: this.env(), stdio: ["ignore", out, out], windowsHide: true });
    fs.closeSync(out);
    let exited = null;
    child.once("exit", (c, sig) => { exited = { code: c, signal: sig }; });
    this.procs[code] = child;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited) {
        const tail = fs.readFileSync(logFile, "utf8").split(/\r?\n/).slice(-15).join("\n");
        throw new Error(`${s.title} berhenti saat start (kode ${exited.code}). Log terakhir (${logFile}):\n${tail}`);
      }
      if (await portOpen(s.port)) {
        const e = this.record(code, "up", { start_ms: Date.now() - t0 });
        log(`${s.title} siap di :${s.port} (${e.start_ms} ms)`);
        return e;
      }
      await sleep(150);
    }
    throw new Error(`${s.title} tidak membuka port ${s.port} dalam ${timeoutMs / 1000} s. Lihat ${logFile}`);
  }

  async stop(code) {
    code = serviceCode(code);
    const s = SERVICES[code];
    const child = this.procs[code];
    // Stempel waktu gangguan = saat proses mulai dimatikan (bukan saat port
    // tertutup), agar permintaan yang gagal tepat saat itu masuk ke episodenya.
    const tKill = Date.now();
    if (this.external) {
      for (const pid of pidsOnPort(s.port)) killPid(pid);
    } else if (child && child.exitCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill(process.platform === "win32" ? undefined : "SIGKILL");
      await Promise.race([gone, sleep(10000)]);
    }
    delete this.procs[code];
    await this.waitPort(s.port, false, 15000);
    const e = this.record(code, "down", { closed_ms: Date.now() - tKill });
    e.t = tKill;
    e.at = stamp(tKill);
    log(`${s.title} dihentikan`);
    return e;
  }

  async waitPort(port, open, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await portOpen(port)) === open) return true;
      await sleep(100);
    }
    throw new Error(`Port ${port} tidak ${open ? "terbuka" : "tertutup"} dalam ${timeoutMs / 1000} s`);
  }

  async startAll() {
    if (this.external) {
      for (const [code, s] of Object.entries(SERVICES)) {
        if (!(await portOpen(s.port))) throw new Error(`--external: ${s.title} (:${s.port}) tidak berjalan.`);
        this.record(code, "up", { external: true });
      }
      log(`Memakai layanan yang sudah berjalan (--external). PASTIKAN KEY_MODE di .env = ${this.mode}.`);
      return;
    }
    // Customer Portal dan Gateway lebih dulu agar Bank A/B langsung bisa memakainya
    for (const code of ["CP", "GA", "A", "B"]) await this.start(code);
  }

  async stopAll() {
    if (this.external) return;
    for (const code of Object.keys(this.procs)) await this.stop(code);
    Stack.live.delete(this);
  }

  killNow() {
    for (const c of Object.values(this.procs)) try { c.kill("SIGKILL"); } catch (_) {}
  }
}
Stack.live = new Set();

// Bersihkan proses anak bila skrip dihentikan (Ctrl+C) atau gagal.
function cleanup() { for (const s of Stack.live) s.killNow(); }
process.on("exit", cleanup);
process.on("SIGINT", () => { log("Dihentikan pengguna, mematikan layanan..."); cleanup(); process.exit(130); });

module.exports = { Stack, SERVICES, serviceCode, portOpen, rpcAlive };
