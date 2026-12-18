#!/usr/bin/env bash
# End-to-end check of the core karaoke flow against a running stack, through
# the same /api proxy browsers and phones use:
#   health -> sign in -> upload a generated tone -> wait for vocal removal ->
#   stream the instrumental -> create a party -> a guest joins -> queue -> play
#   -> microphone ICE config -> close the party -> delete the song.
#
# It needs a host account. Pass yours (the song and party it creates are
# deleted at the end), or let it register a throwaway one with
# SMOKE_REGISTER=1 -- only on a test install or with ALLOW_REGISTRATION=true:
# on a fresh install the first account becomes the owner.
#
#   KARAOKE_EMAIL=me@example.com KARAOKE_PASSWORD=... scripts/smoke-karaoke.sh
#   SMOKE_REGISTER=1 API_URL=http://localhost:5173/api scripts/smoke-karaoke.sh
#
# Optional: STORAGE_DIR=storage also checks the song's files are gone,
# KEEP_SONG=1 keeps the song. Requires curl, ffmpeg and node.
set -euo pipefail

API_URL="${API_URL:-http://localhost:5173/api}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-900}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{if(!s)process.exit(1);const v=JSON.parse(s);const r=process.argv[1].split(".").reduce((o,k)=>o?.[k],v);if(r===undefined)process.exit(1);console.log(typeof r==="object"?JSON.stringify(r):r)})' "$1"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
# curl wrapper: prints the body, fails unless the status matches $1.
call() {
  local expected="$1"; shift
  local status
  status="$(curl -sS -o "$work/body" -w '%{http_code}' "$@")" || fail "request failed: $*"
  [[ "$status" == "$expected" ]] || fail "expected HTTP $expected, got $status for $*: $(cat "$work/body")"
  cat "$work/body"
}

echo "==> Health at $API_URL"
call 200 "$API_URL/health/ready" >/dev/null
workers="$(call 200 "$API_URL/health/workers")"
[[ "$(echo "$workers" | json workers.audio.online)" == true ]] \
  || fail "the audio worker is not running (start the compose 'worker' profile)"

if [[ -n "${KARAOKE_EMAIL:-}" ]]; then
  echo "==> Signing in as $KARAOKE_EMAIL"
  token="$(call 200 -X POST "$API_URL/auth/login" -H 'content-type: application/json' \
    -d "$(node -e 'console.log(JSON.stringify({email:process.argv[1],password:process.argv[2]}))' "$KARAOKE_EMAIL" "${KARAOKE_PASSWORD:-}")" \
    | json accessToken)"
elif [[ "${SMOKE_REGISTER:-}" == 1 ]]; then
  email="smoke-$(date +%s)-$RANDOM@example.test"
  echo "==> Registering a throwaway host $email"
  token="$(call 201 -X POST "$API_URL/auth/register" -H 'content-type: application/json' \
    -d "{\"email\":\"$email\",\"displayName\":\"Smoke test\",\"password\":\"smoke-test-password\"}" | json accessToken)"
else
  fail "set KARAOKE_EMAIL and KARAOKE_PASSWORD, or SMOKE_REGISTER=1 on a test install"
fi
host=(-H "authorization: Bearer $token")

echo "==> Uploading a generated 12 s stereo tone"
# A unique frequency per run, so content-addressed dedupe does not reuse an old song.
freq=$((300 + RANDOM % 500))
ffmpeg -nostdin -loglevel error -f lavfi -i "sine=frequency=${freq}:duration=12" \
  -f lavfi -i "sine=frequency=$((freq * 3 / 2)):duration=12" \
  -filter_complex "[0:a][1:a]amerge=inputs=2" -ac 2 -ar 44100 "$work/tone.wav"
song_id="$(call 202 -X POST "$API_URL/songs/uploads" "${host[@]}" \
  -F "audio=@$work/tone.wav;type=audio/wav" --form-string "title=Smoke tone $freq Hz" \
  --form-string "permissionConfirmed=true" | json song.id)"
echo "    song $song_id"

echo "==> Waiting for vocal removal (timeout ${TIMEOUT_SECONDS}s)"
deadline=$((SECONDS + TIMEOUT_SECONDS))
while :; do
  song="$(call 200 "$API_URL/songs/$song_id" "${host[@]}")"
  playback="$(echo "$song" | json playback)"
  printf '    %s %s%%\n' "$playback" "$(echo "$song" | json processingJobs.0.progress || echo 0)"
  case "$playback" in
    READY) break ;;
    FAILED) fail "processing: $(echo "$song" | json processingJobs.0.errorCode) $(echo "$song" | json processingJobs.0.errorMessage)" ;;
  esac
  ((SECONDS < deadline)) || fail "timed out waiting for the audio worker"
  sleep 5
done

echo "==> Streaming the instrumental by range through a signed URL"
url="$(call 200 "$API_URL/songs/$song_id/assets/instrumental/url" "${host[@]}" | json url)"
call 206 -H 'range: bytes=0-11' "$API_URL$url" >"$work/head.bin"
[[ "$(head -c 4 "$work/head.bin")" == RIFF ]] || fail "the instrumental is not a WAV file"

echo "==> Creating a party; a guest joins"
party="$(call 201 -X POST "$API_URL/parties" "${host[@]}" -H 'content-type: application/json' \
  -d '{"name":"Smoke test party"}')"
party_id="$(echo "$party" | json party.id)"
room="$(echo "$party" | json party.roomCode)"
party_host=(-H "authorization: Bearer $(echo "$party" | json participantToken)")
guest=(-H "authorization: Bearer $(call 201 -X POST "$API_URL/parties/by-code/$room/join" \
  -H 'content-type: application/json' -d '{"displayName":"Smoke guest"}' | json participantToken)")
echo "    party $party_id, room $room"
call 404 "$API_URL/songs/$song_id" "${guest[@]}" >/dev/null # not queued yet: hidden

echo "==> Queueing the song and playing it"
item_id="$(call 201 -X POST "$API_URL/parties/$party_id/queue" "${party_host[@]}" \
  -H 'content-type: application/json' -d "{\"songId\":\"$song_id\"}" | json item.id)"
call 200 "$API_URL/songs/$song_id" "${guest[@]}" >/dev/null
call 200 -X POST "$API_URL/parties/$party_id/playback/play" "${party_host[@]}" \
  -H 'content-type: application/json' -d "{\"queueItemId\":\"$item_id\"}" >/dev/null
[[ "$(call 200 "$API_URL/parties/$party_id/playback" "${guest[@]}" | json playback.status)" == PLAYING ]] \
  || fail "the guest does not see the song playing"
call 200 "$API_URL/parties/$party_id/rtc-config" "${guest[@]}" | json iceServers >/dev/null

echo "==> Closing the party"
call 200 -X POST "$API_URL/parties/$party_id/close" "${party_host[@]}" >/dev/null

if [[ "${KEEP_SONG:-}" == 1 ]]; then
  echo "==> OK: core flow passed (song $song_id kept)"
  exit 0
fi
echo "==> Deleting the song"
call 204 -X DELETE "$API_URL/songs/$song_id" "${host[@]}" >/dev/null
call 404 "$API_URL/songs/$song_id" "${host[@]}" >/dev/null
if [[ -n "${STORAGE_DIR:-}" ]]; then
  # A missing folder is the expected outcome (find fails on it).
  left="$({ find "$STORAGE_DIR/processed/$song_id" -type f 2>/dev/null || true; } | wc -l)"
  [[ "$left" == 0 ]] || fail "$left files of the song are still in $STORAGE_DIR/processed"
fi
echo "==> OK: core flow passed"
