#!/usr/bin/env bash
# Uji simulasi skrip evaluasi (Linux/macOS): layanan, basis data, RPC dan k6 TIRUAN.
# Memeriksa orkestrasi, penjadwalan gangguan, pembacaan log dan analisis —
# BUKAN perilaku backend One KYC yang sebenarnya.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$HERE/../../scripts"
ROOT="$(mktemp -d)/onekyc-root"
OUT="$(mktemp -d)"
export NODE_PATH="$HERE/../.work/repos/TA-Bank-B-Portal-BE-main/node_modules${NODE_PATH:+:$NODE_PATH}"
export ONEKYC_DB_MODULE="$HERE/fake-mysql2.js" K6_BIN="${K6_BIN_OVERRIDE:-$HERE/fake-k6.js}" ONEKYC_ROOT="$ROOT"
export BANK_B_URL=http://127.0.0.1:5000 BANK_A_URL=http://127.0.0.1:4000 GATEWAY_A_URL=http://127.0.0.1:4100 RPC_URL=http://127.0.0.1:8546
node "$HERE/setup-sim.js" "$ROOT"
node "$HERE/fakedb-server.js" & DBPID=$!
node "$HERE/fake-rpc.js" & RPCPID=$!
trap 'kill $DBPID $RPCPID 2>/dev/null || true' EXIT
sleep 0.5
cd "$SCRIPTS"
echo "== prepare-scenario"; node prepare-scenario.js --client 900 --rows 2500 --skip-onboard --csv "$OUT/ids.csv" && head -3 "$OUT/ids.csv" && wc -l < "$OUT/ids.csv"
[ "${STOP_AFTER_PREP:-}" = 1 ] && exit 0
STEPS="${STEPS:-nf03 nf01 nf04 nf02}"
has() { [[ " $STEPS " == *" $1 "* ]]; }
has nf03 && echo "== NF03" && node run-load.js --rounds 2 --rates 5,10 --duration 6s --warmup 2s --cooldown 1s --capacity --cap-rates 10,40,400 --cap-duration 4s --settle 0 --out "$OUT/nf03"
has nf01 && echo "== NF01" && node run-availability.js --rate 10 --pre 4s --down 5s --post 5s --settle 0 --out "$OUT/nf01"
has nf04 && echo "== NF04a" && node run-soak.js --faults none --duration 8s --rate 8 --settle 0 ${NF04A_OUT:---out "$OUT/nf04a"}
has nf04 && echo "== NF04b" && node run-soak.js --faults cp,gateway --fault-at 4s,10s --restart-delay 2s --duration 16s --rate 8 --settle 0 --out "$OUT/nf04b"
has nf02 && echo "== NF02" && node run-security.js --settle 0 --out "$OUT/nf02"
echo "HASIL: $OUT"
