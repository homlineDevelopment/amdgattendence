#!/usr/bin/env bash
# Adds sample check-in/check-out history to the portal database that run-wsl.sh uses (inside WSL).
# Run after seed-sample-data.ps1. Safe to run twice.
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DB="${1:-$HOME/amdg/rust/data/amdg.db}"
python3 "$SRC/sample-data/seed_attendance.py" "$DB"
