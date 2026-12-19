#!/usr/bin/env bash
# Fetches anthropics/rattle at upstream.json's commit, without its Mathlib port, and builds
# the antt executable. Needs git, rustup and a C compiler; takes about 15 minutes and 9 GiB.
#
#   scripts/build.sh [--fetch-only] [WORK]     WORK defaults to ./work
#
# --fetch-only stops after the checkout, which is all that assemble.mjs needs beside executables.
# Prints, on the last two lines, the checkout and the executable: what assemble.mjs takes.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fetch_only=
if [ "${1:-}" = --fetch-only ]; then fetch_only=1; shift; fi
work=${1:-$root/work}
read -r repository commit folder < <(node -e '
  const u = require(process.argv[1]); console.log(u.repository, u.commit, u.folder)' "$root/upstream.json")

checkout=$work/rattle
if [ ! -d "$checkout/.git" ]; then
  mkdir -p "$checkout"
  git -C "$checkout" init -q
  git -C "$checkout" remote add origin "$repository"
fi
# antt/mathlib is 160 MB that the build does not read.
git -C "$checkout" sparse-checkout set --no-cone '/LICENSE' '/NOTICE' "/$folder/" "!/$folder/mathlib/"
git -C "$checkout" fetch -q --depth 1 --filter=blob:none origin "$commit"
git -C "$checkout" checkout -q --detach FETCH_HEAD

if [ -n "$fetch_only" ]; then echo "$checkout"; exit 0; fi

# rustup reads the toolchain that upstream pins in rust-toolchain.toml.
(cd "$checkout/$folder" && cargo build --release --locked -p antt)

echo "$checkout"
echo "$checkout/$folder/target/release/antt"
