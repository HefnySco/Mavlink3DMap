#!/usr/bin/env bash
# Copy the Andruav reference rigs (RR-Q1 drone, RR-R1 rover, RR-B1 boat)
# from the Units repo export into public/models/vehicles/andruav/.
#
#   UNITS_DIR=/path/to/drone_engage/Units  tools/sync_andruav_rigs.sh
#
# The Units repo writes sim/ with common/export_sim.py (build_all.sh runs
# it). Do not edit the copies; change the unit and export again.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
UNITS_DIR="${UNITS_DIR:-$(cd "$HERE/../../.." && pwd)/Units}"
SRC="$UNITS_DIR/sim"
DST="$HERE/../public/models/vehicles/andruav"
if [ ! -f "$SRC/andruav_rigs.json" ]; then
  echo "no $SRC/andruav_rigs.json - run Units/build_all.sh (or python3 Units/common/export_sim.py)" >&2
  exit 1
fi
mkdir -p "$DST"
python3 - "$SRC/andruav_rigs.json" <<'PY'
import json, os, sys
cat = json.load(open(sys.argv[1]))
d = os.path.dirname(sys.argv[1])
missing = [r["model"] for r in cat["rigs"].values() if not os.path.isfile(os.path.join(d, r["model"]))]
if missing:
    sys.exit(f"catalog names missing models: {missing}")
PY
cp "$SRC"/andruav_rigs.json "$SRC"/*.glb "$DST"/
UNITS_REV="$(git -C "$UNITS_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "Units $UNITS_REV" > "$DST/SOURCE"
ls -la "$DST"
