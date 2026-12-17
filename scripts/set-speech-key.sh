#!/bin/bash
# Saves the speech-service key for voice-note transcription. You type it here,
# hidden; it is written only to this Mac's .env.local and is never shown.
#   bash scripts/set-speech-key.sh
set -euo pipefail
ENV_FILE="${ENV_FILE:-$(cd "$(dirname "$0")/.." && pwd)/.env.local}"

printf "Paste your Vercel AI Gateway key (it stays hidden), then press Return: "
read -rs KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
if [ "${#KEY}" -lt 20 ]; then
  echo "That is too short to be a gateway key. Nothing saved."
  exit 1
fi

touch "$ENV_FILE"
grep -v '^TRANSCRIBE_API_KEY=' "$ENV_FILE" > "$ENV_FILE.tmp" || true
printf 'TRANSCRIBE_API_KEY=%s\n' "$KEY" >> "$ENV_FILE.tmp"
mv "$ENV_FILE.tmp" "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "Saved. Voice notes will be transcribed once Team Chat restarts."
