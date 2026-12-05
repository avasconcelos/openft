#!/usr/bin/env bash
# Creates X.txt reference decodes next to every X.wav in a folder, using the
# jt9 decoder that ships with WSJT-X. Existing .txt files are kept.
#
# Usage: scripts/make-refs.sh <dir> [ft8|ft4]
set -euo pipefail

dir=${1:?usage: scripts/make-refs.sh <dir> [ft8|ft4]}
mode=${2:-ft8}

if ! command -v jt9 >/dev/null 2>&1; then
    echo "jt9 not found in PATH: install WSJT-X to generate references" >&2
    exit 1
fi

case "$mode" in
    ft8) flags=(-8 -p 15) ;;
    ft4) flags=(-5 -p 7) ;;
    *) echo "unknown mode '$mode' (expected ft8 or ft4)" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

count=0
while IFS= read -r -d '' wav; do
    ref="${wav%.*}.txt"
    [[ -e "$ref" ]] && continue
    # jt9 writes scratch files into -a/-t; keep them out of the corpus.
    (cd "$work" && jt9 "${flags[@]}" -a "$work" -t "$work" "$wav") \
        | { grep '~' || true; } | sed 's/[[:space:]]*$//' > "$ref"
    echo "$ref: $(wc -l < "$ref") decodes"
    count=$((count + 1))
done < <(find "$(cd "$dir" && pwd)" -type f -iname '*.wav' -print0 | sort -z)

echo "created $count reference file(s)"
