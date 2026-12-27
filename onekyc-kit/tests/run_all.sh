#!/usr/bin/env bash
# Bangun ulang salinan repo hasil patch dari salinan asli, lalu uji kedua mode.
#   ORIG=<folder repo asli> NODE_MODULES_FROM=<folder repo dgn node_modules> bash run_all.sh
set -euo pipefail
KIT="$(cd "$(dirname "$0")/.." && pwd)"
ORIG="${ORIG:?set ORIG}"
NM="${NODE_MODULES_FROM:-$ORIG}"
WORK="${WORK:-$KIT/tests/.work}"
rm -rf "$WORK" && mkdir -p "$WORK/repos" "$WORK/fx"
for r in TA-Bank-A-Portal-BE-main TA-Bank-B-Portal-BE-main TA-Customer-Portal-BE-main; do
  mkdir -p "$WORK/repos/$r"
  (cd "$ORIG/$r" && tar --exclude=./node_modules --exclude=./uploads -cf - .) | (cd "$WORK/repos/$r" && tar -xf -)
  ln -s "$NM/$r/node_modules" "$WORK/repos/$r/node_modules"
done
python3 "$KIT/tools/apply_patches.py" "$WORK/repos"
node "$KIT/tests/build_fixture.js" "$WORK/repos" "$WORK/fx"
node "$KIT/tests/run_tests.js" "$WORK/repos" "$WORK/fx"
