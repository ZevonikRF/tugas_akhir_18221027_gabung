// lib/stats.js
// -----------------------------------------------------------------------------
// Statistik tanpa dependensi untuk analisis NF03/NF04:
//   - persentil (interpolasi linear, "type 7", sama dengan numpy/R default)
//   - uji Mann-Whitney U dua sisi, koreksi ties, aproksimasi normal dengan
//     koreksi kontinuitas (layak untuk n besar seperti di sini)
//   - ukuran efek r = |Z|/sqrt(N) dan Cliff's delta
//   - estimator Hodges-Lehmann (median selisih pasangan) untuk besar pergeseran
//   - interval kepercayaan bootstrap persentil untuk rasio p95 (to-be/as-is)
// -----------------------------------------------------------------------------

function sorted(a) {
  return Float64Array.from(a).sort();
}

function quantileSorted(s, p) {
  if (!s.length) return NaN;
  const h = (s.length - 1) * p;
  const lo = Math.floor(h), hi = Math.ceil(h);
  return s[lo] + (h - lo) * (s[hi] - s[lo]);
}
const quantile = (a, p) => quantileSorted(sorted(a), p);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
function sd(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

function describe(a) {
  const s = sorted(a);
  return {
    n: s.length,
    mean: mean(a),
    sd: sd(a),
    min: s.length ? s[0] : NaN,
    p50: quantileSorted(s, 0.5),
    p95: quantileSorted(s, 0.95),
    p99: quantileSorted(s, 0.99),
    max: s.length ? s[s.length - 1] : NaN,
  };
}

// Fungsi galat komplementer (Numerical Recipes, erfcc; galat relatif < 1.2e-7)
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 +
    t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const normalSf = (z) => 0.5 * erfc(z / Math.SQRT2); // P(Z > z)

/**
 * Mann-Whitney U. x = kelompok 1 (mis. to-be), y = kelompok 2 (mis. as-is).
 * U1 = jumlah pasangan x>y (+0,5 untuk ties). Cliff's delta = P(x>y) - P(x<y).
 */
function mannWhitney(x, y) {
  const n1 = x.length, n2 = y.length, N = n1 + n2;
  if (!n1 || !n2) return null;
  const all = new Array(N);
  for (let i = 0; i < n1; i++) all[i] = [x[i], 0];
  for (let j = 0; j < n2; j++) all[n1 + j] = [y[j], 1];
  all.sort((a, b) => a[0] - b[0]);
  let r1 = 0, tieSum = 0;
  for (let i = 0; i < N; ) {
    let j = i;
    while (j + 1 < N && all[j + 1][0] === all[i][0]) j++;
    const t = j - i + 1;
    const avg = (i + j) / 2 + 1; // peringkat rata-rata (mulai dari 1)
    for (let k = i; k <= j; k++) if (all[k][1] === 0) r1 += avg;
    if (t > 1) tieSum += t ** 3 - t;
    i = j + 1;
  }
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const u2 = n1 * n2 - u1;
  const mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (N + 1 - tieSum / (N * (N - 1))));
  const diff = u1 - mu;
  const z = sigma > 0 ? (diff - Math.sign(diff) * 0.5) / sigma : 0;
  const pTwo = Math.min(1, 2 * normalSf(Math.abs(z)));
  return {
    n1, n2, U1: u1, U2: u2, U: Math.min(u1, u2), z,
    p_two_sided: pTwo,
    // H1: x cenderung LEBIH BESAR dari y (mis. latensi to-be lebih tinggi)
    p_greater: normalSf((u1 - mu - 0.5) / sigma),
    r: Math.abs(z) / Math.sqrt(N),
    cliffs_delta: (2 * u1) / (n1 * n2) - 1,
  };
}

// Interpretasi ukuran efek (Romano dkk., 2006 untuk Cliff's delta)
function cliffLabel(d) {
  const a = Math.abs(d);
  return a < 0.147 ? "dapat diabaikan" : a < 0.33 ? "kecil" : a < 0.474 ? "sedang" : "besar";
}

// Median selisih pasangan x_i - y_j; sub-sampel acak bila pasangan terlalu banyak.
function hodgesLehmann(x, y, maxPairs = 4e6, seed = 7) {
  const pairs = x.length * y.length;
  if (!pairs) return NaN;
  let d;
  if (pairs <= maxPairs) {
    d = new Float64Array(pairs);
    let k = 0;
    for (const a of x) for (const b of y) d[k++] = a - b;
  } else {
    const rnd = rng(seed);
    d = new Float64Array(maxPairs);
    for (let k = 0; k < maxPairs; k++) d[k] = x[(rnd() * x.length) | 0] - y[(rnd() * y.length) | 0];
  }
  d.sort();
  return quantileSorted(d, 0.5);
}

// PRNG deterministik (mulberry32) agar hasil bootstrap dapat diulang.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * CI bootstrap persentil untuk stat(x)/stat(y), mis. p95 to-be / p95 as-is.
 * Uji non-inferioritas: batas atas CI <= 1 + margin.
 */
function bootstrapRatio(x, y, stat = (s) => quantileSorted(s, 0.95), { B = 2000, alpha = 0.05, seed = 42 } = {}) {
  if (!x.length || !y.length) return null;
  const rnd = rng(seed);
  const bx = new Float64Array(x.length), by = new Float64Array(y.length);
  const ratios = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < x.length; i++) bx[i] = x[(rnd() * x.length) | 0];
    for (let j = 0; j < y.length; j++) by[j] = y[(rnd() * y.length) | 0];
    bx.sort(); by.sort();
    ratios[b] = stat(bx) / stat(by);
  }
  ratios.sort();
  return {
    estimate: stat(sorted(x)) / stat(sorted(y)),
    lo: quantileSorted(ratios, alpha / 2),
    hi: quantileSorted(ratios, 1 - alpha / 2),
    B, alpha,
  };
}

module.exports = {
  sorted, quantile, quantileSorted, mean, sd, describe,
  erfc, normalSf, mannWhitney, cliffLabel, hodgesLehmann, bootstrapRatio, rng,
};
