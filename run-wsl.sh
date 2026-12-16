#!/usr/bin/env bash
# Run the AMDG portal inside WSL (Ubuntu). Used because Windows Smart App Control
# blocks the unsigned programs a Rust build produces on Windows.
# Syncs the source from the Windows checkout into WSL's own filesystem, then runs
# the server. The database stays in WSL (~/amdg/rust/data) and is never overwritten.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/amdg"
export PATH="$HOME/.cargo/bin:$PATH"

mkdir -p "$DEST/rust" "$DEST/frontend/dist"
rsync -a --delete --exclude target --exclude data "$SRC/rust/" "$DEST/rust/"
rsync -a --delete "$SRC/frontend/dist/" "$DEST/frontend/dist/"

cd "$DEST/rust"
mkdir -p data
sed -i 's/\r$//' .env   # the .env is written on Windows (CRLF); the server needs plain LF
set -a
# shellcheck disable=SC1091
. ./.env
set +a
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
echo "Starting AMDG portal on port ${PORT}"
exec cargo run --release
