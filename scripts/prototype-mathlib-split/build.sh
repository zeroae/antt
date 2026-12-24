#!/usr/bin/env bash
# PROTOTYPE, throwaway. See README.md in this folder.
#
# From upstream's Mathlib port to tarballs in a local registry folder, in four steps.
#   build.sh <rattle>/antt/mathlib <dist of this repo, with antt and antt-<platform>>
# Everything is written under work/mathlib-split/, which git ignores.
set -euo pipefail
[ $# -eq 2 ] || { sed -n '3,6s/^# \{0,1\}//p' "$0" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
echo "== graph: which module imports which"
node "$here/graph.mjs" --mathlib "$1"
echo "== plan: which module goes in which package"
node "$here/plan.mjs" | sed -n '1p;/^[0-9]* modules (/p;/^[0-9]* packages/p'
echo "== assemble: the package folders"
node "$here/assemble.mjs" --mathlib "$1"
echo "== pack: the tarballs, as a publish would make them"
node "$here/pack.mjs" --antt "$2"
