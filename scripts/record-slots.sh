#!/usr/bin/env bash
# Records FT8 slots from an audio input, each one aligned to the UTC slot
# boundary (second 0, 15, 30 or 45), as 12 kHz mono 16-bit WAV files named
# YYMMDD_HHMMSS.wav (UTC). Useful to build a decoder test corpus from a radio.
#
# Usage: scripts/record-slots.sh                       # list audio inputs
#        scripts/record-slots.sh <input> <slots> <dir> # record
set -euo pipefail

SLOT=15
LENGTH=14.6 # seconds recorded per slot, leaves time to start the next one

list_inputs() {
    if command -v pactl >/dev/null 2>&1; then
        echo "Audio inputs (PipeWire/PulseAudio):"
        pactl list short sources | awk '$2 !~ /\.monitor$/ { print "  " $2 }'
    elif command -v arecord >/dev/null 2>&1; then
        echo "Audio inputs (ALSA), use as hw:CARD,DEVICE:"
        arecord -l
    else
        echo "neither pactl nor arecord found" >&2
        exit 1
    fi
}

if [[ $# -eq 0 ]]; then
    list_inputs
    exit 0
fi
if [[ $# -ne 3 ]]; then
    echo "usage: $0 [<input> <slots> <dir>]" >&2
    exit 1
fi

input=$1
slots=$2
dir=$3
mkdir -p "$dir"

if command -v timedatectl >/dev/null 2>&1 &&
    [[ $(timedatectl show -p NTPSynchronized --value 2>/dev/null) != yes ]]; then
    echo "warning: system clock is not NTP-synchronized; FT8 needs it within ±1 s" >&2
fi

record() { # <file>
    if command -v pw-record >/dev/null 2>&1; then
        timeout -s INT "$LENGTH" pw-record --target "$input" --rate 12000 \
            --channels 1 --format s16 "$1" || true
    else
        timeout -s INT "$LENGTH" arecord -q -D "$input" -f S16_LE -r 12000 \
            -c 1 "$1" || true
    fi
}

for ((i = 1; i <= slots; i++)); do
    now=$(date -u +%s.%N)
    wait=$(awk -v t="$now" -v s="$SLOT" 'BEGIN { w = s - (t - int(t / s) * s); printf "%.3f", (w >= s ? 0 : w) }')
    sleep "$wait"
    file="$dir/$(date -u +%y%m%d_%H%M%S).wav"
    echo "[$i/$slots] recording $file"
    record "$file"
done
