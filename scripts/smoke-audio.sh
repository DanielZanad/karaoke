#!/usr/bin/env bash
# End-to-end smoke test for the offline audio pipeline:
# register a throwaway host -> upload a generated tone -> wait for the worker
# -> request a signed instrumental URL -> fetch a byte range of it.
#
# Requires: curl, ffmpeg, node. Usage:
#   API_URL=http://localhost:3000 TIMEOUT_SECONDS=900 scripts/smoke-audio.sh
set -euo pipefail

API_URL="${API_URL:-http://localhost:3000}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-900}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);const r=process.argv[1].split(".").reduce((o,k)=>o?.[k],v);if(r===undefined)process.exit(1);console.log(typeof r==="object"?JSON.stringify(r):r)})' "$1"; }

echo "==> Checking readiness at $API_URL"
ready_status="$(curl -sS -o "$work/ready.json" -w '%{http_code}' "$API_URL/health/ready" || true)"
case "$ready_status" in
  200) ;;
  404)
    echo "The API at $API_URL has no /health/ready: it is an image older than this script." >&2
    echo "Rebuild from the repository root:" >&2
    echo "  docker compose --env-file web/api/.env -f infra/compose.yaml --profile app --profile worker up -d --build" >&2
    exit 1 ;;
  000)
    echo "Nothing is answering at $API_URL. Is the API running?" >&2
    exit 1 ;;
  *)
    echo "API is not ready (HTTP $ready_status): $(cat "$work/ready.json")" >&2
    exit 1 ;;
esac

echo "==> Generating a 12 s stereo test tone"
# A unique frequency per run, so content-addressed dedupe does not reuse an old song.
freq=$((300 + RANDOM % 500))
ffmpeg -nostdin -loglevel error -f lavfi -i "sine=frequency=${freq}:duration=12" \
  -f lavfi -i "sine=frequency=$((freq * 3 / 2)):duration=12" \
  -filter_complex "[0:a][1:a]amerge=inputs=2" -ac 2 -ar 44100 "$work/tone.wav"

echo "==> Registering a throwaway host"
email="smoke-$(date +%s)-$RANDOM@example.test"
token="$(curl -fsS -X POST "$API_URL/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"displayName\":\"Smoke test\",\"password\":\"smoke-test-password\"}" | json accessToken)"
auth=(-H "authorization: Bearer $token")

echo "==> Uploading"
upload="$(curl -fsS -X POST "$API_URL/songs/uploads" "${auth[@]}" \
  -F "audio=@$work/tone.wav;type=audio/wav" --form-string "title=Smoke tone $freq Hz" \
  --form-string "permissionConfirmed=true")"
song_id="$(echo "$upload" | json song.id)"
echo "    song $song_id"

echo "==> Waiting for processing (timeout ${TIMEOUT_SECONDS}s)"
deadline=$((SECONDS + TIMEOUT_SECONDS))
while :; do
  song="$(curl -fsS "$API_URL/songs/$song_id" "${auth[@]}")"
  playback="$(echo "$song" | json playback)"
  progress="$(echo "$song" | json processingJobs.0.progress || echo 0)"
  printf '    %s %s%%\n' "$playback" "$progress"
  case "$playback" in
    READY) break ;;
    FAILED)
      echo "Processing failed: $(echo "$song" | json processingJobs.0.errorCode) $(echo "$song" | json processingJobs.0.errorMessage)" >&2
      exit 1 ;;
  esac
  if ((SECONDS > deadline)); then echo "Timed out waiting for the audio worker" >&2; exit 1; fi
  sleep 5
done

echo "==> Fetching the instrumental through a signed URL"
url="$(curl -fsS "$API_URL/songs/$song_id/assets/instrumental/url" "${auth[@]}" | json url)"
status="$(curl -sS -o "$work/head.bin" -w '%{http_code}' -H 'range: bytes=0-11' "$API_URL$url")"
if [[ "$status" != 206 ]] || [[ "$(head -c 4 "$work/head.bin")" != RIFF ]]; then
  echo "Expected a 206 WAV range response, got HTTP $status" >&2
  exit 1
fi
echo "==> OK: song $song_id is playable"
