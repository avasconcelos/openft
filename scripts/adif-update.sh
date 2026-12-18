#!/usr/bin/env bash
# Updates the official ADIF MODE/SUBMODE table in crates/openft-core/adif/.
#
# - Finds the newest version from the highest ADIF_<code>.htm linked on https://adif.org/adif/.
# - Downloads https://adif.org.uk/<code>/resources (zip) and copies, unchanged,
#   enumerations_mode.csv and enumerations_submode.csv; rewrites VERSION with the version and sha256s.
# - No new version: changes nothing. Any failure: exits non-zero without touching a file.
#
# Usage: scripts/adif-update.sh [--check]
#   --check  only reports the published version and the repo's; downloads and changes nothing.
# Output: the last line is "updated=<version>" when the table was updated, otherwise "updated=".
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/crates/openft-core/adif"
FILES=(enumerations_mode.csv enumerations_submode.csv)

current="$(sed -n 's/^version=//p' "$DEST/VERSION")"
[ -n "$current" ] || { echo "VERSION has no version= line" >&2; exit 1; }

index="$(curl -fsSL https://adif.org/adif/)"
code="$(grep -oE 'ADIF_[0-9]+\.htm' <<<"$index" | sed -E 's/ADIF_([0-9]+)\.htm/\1/' | sort -n | tail -1)"
[ -n "$code" ] || { echo "No ADIF_<code>.htm found on https://adif.org/adif/" >&2; exit 1; }

# 318 -> 3.1.8 only for display; the version written comes from the CSVs themselves.
echo "Published: code $code. In the repo: $current."

if [ "${1:-}" = "--check" ]; then
  echo "updated="
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL -o "$work/resources.zip" "https://adif.org.uk/$code/resources"
mkdir "$work/x"
for f in "${FILES[@]}"; do
  unzip -q -j -o "$work/resources.zip" "$code/exports/csv/$f" -d "$work/x"
  [ -s "$work/x/$f" ] || { echo "$f missing from the zip" >&2; exit 1; }
done

# Version: the "ADIF Version" column (7th) of the first data row of the modes CSV.
latest="$(sed -n '2p' "$work/x/enumerations_mode.csv" | awk -F'","' '{print $7}')"
[[ "$latest" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Unreadable version in the CSV: '$latest'" >&2; exit 1; }
# Only a released version: a draft or proposal has another value in "ADIF Status" (8th).
status="$(sed -n '2p' "$work/x/enumerations_mode.csv" | awk -F'","' '{gsub(/"/,"",$8); print $8}' | tr -d '\r')"
[ "$status" = "Released" ] || { echo "Version $latest is not Released (status '$status'); not updating." >&2; exit 1; }

newer="$(printf '%s\n%s\n' "$current" "$latest" | sort -V | tail -1)"
if [ "$latest" = "$current" ] || [ "$newer" = "$current" ]; then
  echo "No new version (repo $current, published $latest)."
  echo "updated="
  exit 0
fi

for f in "${FILES[@]}"; do
  cp "$work/x/$f" "$DEST/$f"
done
{
  echo "version=$latest"
  for f in "${FILES[@]}"; do
    echo "sha256 $(sha256sum "$DEST/$f" | cut -d' ' -f1) $f"
  done
} > "$DEST/VERSION"
echo "ADIF table updated: $current -> $latest"
echo "updated=$latest"
