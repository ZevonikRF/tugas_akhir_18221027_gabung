// lib/logs.js
// -----------------------------------------------------------------------------
// Membaca log pengukuran server (reuse_stage_log di Bank B, bundle_access_log di
// Bank A) untuk satu jendela waktu, lalu fungsi analisis murni:
//   - phaseSummary : rasio keberhasilan per fase (sebelum/selama/sesudah gangguan)
//   - episodes     : episode kegagalan per gangguan dan waktu pemulihannya (MTTR)
//   - perMinute    : deret waktu keberhasilan per menit (untuk grafik soak)
// Stempel waktu dibaca sebagai epoch ms dari basis data (UNIX_TIMESTAMP),
// sehingga dapat dibandingkan langsung dengan jam skrip pada mesin yang sama.
// -----------------------------------------------------------------------------

const STAGE_COLS = ["t_key_ms", "t_fetch_ms", "t_unwrap_ms", "t_decrypt_ms", "t_hash_ms", "t_total_ms"];

async function readReuseLog(db, { client, fromMs, toMs }) {
  const [rows] = await db.b.query(
    `SELECT id, request_id, client_id, key_mode, ok, error_stage, ${STAGE_COLS.join(", ")},
            ROUND(UNIX_TIMESTAMP(created_at) * 1000) AS ts_ms
       FROM reuse_stage_log
      WHERE client_id = ? AND created_at >= FROM_UNIXTIME(?) AND created_at <= FROM_UNIXTIME(?)
      ORDER BY created_at, id`,
    [client, fromMs / 1000, toMs / 1000]
  );
  return rows.map((r) => ({
    ...r,
    ok: Number(r.ok) === 1,
    ts_ms: Number(r.ts_ms),
    ...Object.fromEntries(STAGE_COLS.map((c) => [c, r[c] === null || r[c] === undefined ? null : Number(r[c])])),
  }));
}

async function readAccessLog(db, { client, fromMs, toMs }) {
  try {
    const [rows] = await db.a.query(
      `SELECT id, user_id, key_mode, requester_address, purpose, result, reason, duration_ms,
              ROUND(UNIX_TIMESTAMP(created_at) * 1000) AS ts_ms
         FROM bundle_access_log
        WHERE user_id = ? AND created_at >= FROM_UNIXTIME(?) AND created_at <= FROM_UNIXTIME(?)
        ORDER BY created_at, id`,
      [client, fromMs / 1000, toMs / 1000]
    );
    return rows.map((r) => ({ ...r, ts_ms: Number(r.ts_ms) }));
  } catch (e) {
    return []; // tabel belum ada (skema as-is murni)
  }
}

function countBy(rows, key) {
  const o = {};
  for (const r of rows) {
    const k = r[key] ?? "(kosong)";
    o[k] = (o[k] || 0) + 1;
  }
  return o;
}

/**
 * phases: [{name, from, to}] (epoch ms, to eksklusif).
 * Setiap baris log masuk ke fase berdasarkan waktu SELESAI (ts_ms).
 */
function phaseSummary(rows, phases) {
  return phases.map((p) => {
    const r = rows.filter((x) => x.ts_ms >= p.from && x.ts_ms < p.to);
    const ok = r.filter((x) => x.ok).length;
    return {
      phase: p.name,
      from: p.from, to: p.to,
      duration_s: (p.to - p.from) / 1000,
      n: r.length,
      ok,
      failed: r.length - ok,
      success_rate: r.length ? ok / r.length : null,
      errors: countBy(r.filter((x) => !x.ok), "error_stage"),
    };
  });
}

/**
 * Episode kegagalan untuk setiap gangguan.
 * faults: [{service, down_t, up_t}] terurut. Jendela gangguan i berlangsung
 * dari down_t(i) sampai down_t(i+1) (atau akhir data).
 *   first_fail_t : kegagalan pertama setelah gangguan
 *   recovered_t  : keberhasilan pertama SETELAH kegagalan terakhir di jendela
 *   ttr_ms       : recovered_t - first_fail_t   (dasar MTTR)
 *   after_up_ms  : recovered_t - up_t           (lama pemulihan setelah layanan hidup lagi)
 * Gangguan tanpa kegagalan = tidak berdampak (ttr 0, tidak ikut dirata-rata
 * kecuali includeUnaffected).
 */
function episodes(rows, faults, endT = Infinity) {
  const sortedRows = [...rows].sort((a, b) => a.ts_ms - b.ts_ms);
  return faults.map((f, i) => {
    const winEnd = i + 1 < faults.length ? faults[i + 1].down_t : endT;
    const w = sortedRows.filter((x) => x.ts_ms >= f.down_t && x.ts_ms < winEnd);
    const fails = w.filter((x) => !x.ok);
    if (!fails.length) {
      return { ...f, impacted: false, failed: 0, n: w.length, first_fail_t: null, last_fail_t: null, recovered_t: null, ttr_ms: 0, after_up_ms: null, recovered: true };
    }
    const first = fails[0].ts_ms, last = fails[fails.length - 1].ts_ms;
    const rec = w.find((x) => x.ok && x.ts_ms > last);
    return {
      ...f,
      impacted: true,
      n: w.length,
      failed: fails.length,
      errors: countBy(fails, "error_stage"),
      first_fail_t: first,
      last_fail_t: last,
      recovered_t: rec ? rec.ts_ms : null,
      recovered: !!rec,
      ttr_ms: rec ? rec.ts_ms - first : null,
      after_up_ms: rec && f.up_t ? rec.ts_ms - f.up_t : null,
    };
  });
}

function mttr(eps, { includeUnaffected = false } = {}) {
  const use = eps.filter((e) => e.recovered && (includeUnaffected || e.impacted));
  if (!use.length) return null;
  return use.reduce((s, e) => s + e.ttr_ms, 0) / use.length;
}

function perMinute(rows, t0) {
  const bins = new Map();
  for (const r of rows) {
    const m = Math.floor((r.ts_ms - t0) / 60000);
    const b = bins.get(m) || { minute: m, n: 0, ok: 0 };
    b.n++; if (r.ok) b.ok++;
    bins.set(m, b);
  }
  return [...bins.values()].sort((a, b) => a.minute - b.minute).map((b) => ({ ...b, success_rate: b.ok / b.n }));
}

module.exports = { STAGE_COLS, readReuseLog, readAccessLog, phaseSummary, episodes, mttr, perMinute, countBy };
