#!/bin/bash
# Connects one company to its own lead system. You type the token here, hidden.
#   bash scripts/set-lead-link.sh <owner login email> <https://lead-system> [https://website]
#   bash scripts/set-lead-link.sh <owner login email> remove
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${2:-}" != "remove" ]; then
  printf "Paste the lead system's token (it stays hidden), then press Return: "
  read -rs LEAD_LINK_TOKEN
  echo
  export LEAD_LINK_TOKEN
fi
exec bun scripts/set-lead-link.ts "$@"
