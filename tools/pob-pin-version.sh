#!/usr/bin/env bash
# Prints the PoB version number (manifest.xml) of the commit pinned in tools/setup_pob.sh,
# read from GitHub, so a check can compare it with what an installed app runs.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ref=$(sed -n 's/^POB_REF="\${POB_REF:-\([0-9a-f]*\)}".*/\1/p' "$here/setup_pob.sh")
test -n "$ref" || { echo "no POB_REF in setup_pob.sh" >&2; exit 1; }
curl -fsSL "https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/$ref/manifest.xml" |
  sed -n 's/.*<Version number="\([^"]*\)".*/\1/p' | head -n1
