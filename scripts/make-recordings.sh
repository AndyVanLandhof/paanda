#!/bin/bash
# Make the end-to-end test recordings on a Mac (uses the built-in `say`).
# On Linux, use: node scripts/make-recordings.mjs  (needs ELEVENLABS_API_KEY)
set -euo pipefail
cd "$(dirname "$0")/../tests/e2e/audio"
mk() { say -o "$1.aiff" "$2"; afconvert -f WAVE -d LEI16@16000 -c 1 "$1.aiff" "$1.wav"; rm "$1.aiff"; }
mk free-saturday "[[slnc 5000]] Are we free on Saturday afternoon? [[slnc 12000]]"
mk add-dinner-yes "[[slnc 5000]] Add dinner with Sam on Friday at seven. [[slnc 15000]] Yes. [[slnc 10000]]"
mk add-dinner-no-yes "[[slnc 5000]] Add dinner with Sam on Friday at seven. [[slnc 25000]]"
echo "Recordings written to $(pwd)"
