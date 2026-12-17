# Karaoke web client

Vite + React + TypeScript client for the MVP:

- **Library** (`/`): host sign-in and a **song search bar** (YouTube). Pick a result and the
  server downloads its audio and removes the vocals; the player (`/?song=<id>`) shows download and
  separation progress, then plays the instrumental with synchronized lyrics. Only results from
  channels in the server's `YOUTUBE_ALLOWED_CHANNEL_IDS` can be added; uploading an audio file you
  own is the alternative. Also: starting a party.
- **Host party** (`/party/<id>`), on the PC connected to the speakers: room code and QR code, the
  queue (with the same search bar: a picked song joins the queue right away), the stage (instrumental plus lyrics, kept in sync with the party's playback state) and
  the **live mixer**. The mixer combines music, guest microphones and an optional host mic, with
  music, voice and master faders, plus per-guest volume, mute and level meters.
- **Guest** (`/join/<code>`), on phones: join by name, see what is playing, and use the phone as
  a wireless microphone (enable, mute, choose a device, check level and connection).

```bash
cp .env.example .env   # VITE_API_URL=/api (same-origin proxy), API_PROXY_TARGET
npm install
npm run dev            # https://localhost:5173 and https://<LAN IP>:5173 (self-signed)
npm test               # lyric timing and socket URL helpers
npm run build
```

`npm run dev` proxies `/api` (REST and Socket.IO) to `API_PROXY_TARGET`, so a phone only needs to
reach the dev server. The party QR code uses the address you opened the page with; `localhost` is
replaced by this machine's LAN IP, which the dev server publishes at `/lan.json`. The API accepts
local-network origins when `CLIENT_ORIGIN` is empty, so nothing needs configuring per network.

## How the microphones work

- Phones only allow microphone capture on HTTPS. Accept the self-signed certificate warning once,
  or use a trusted certificate (for example from `mkcert`).
- Each guest opens one WebRTC connection straight to the host's mixer tab. Socket.IO carries only
  the offer/answer/ICE messages, never audio.
- The host must tap **Start party audio**, because browsers only start audio after a user
  gesture. Only one tab per party can be the mixer; opening another and pressing the button moves
  the role (and the guests) to it.
- `src/rtc/guest-microphone.ts` reconnects on its own: it retries with backoff when ICE fails or
  stays disconnected, renegotiates after a socket reconnect or a mixer change, and reacquires the
  mic after the phone wakes. It also keeps the screen awake with the Wake Lock API where
  supported.
- `src/rtc/party-mixer.ts` builds the Web Audio graph. Each guest stream is also attached to a
  muted `<audio>` element, which Chrome needs before it will route remote WebRTC audio into Web
  Audio.

## Real-device test checklist

None of this can be automated; run it with the PC and at least two phones on the same Wi-Fi:

1. The host opens the party, taps **Start party audio** and plays a song through the PC speakers.
2. Each phone scans the QR code, accepts the certificate, joins and taps **Enable microphone**.
   The host shows each guest as **live** with a moving level meter.
3. Sing on two phones at once: both voices are heard over the music, and the per-guest volume,
   mute and the voice fader each work.
4. Echo: hold a phone near the speakers and listen for feedback. Lower the voice fader or move the
   phone away. Wired or Bluetooth speakers placed away from the singers help most.
5. Latency: clap into the phone and compare with the speakers. Usually under ~150 ms on a good
   LAN.
6. Lock a phone for 30 s, then unlock: the mic recovers by itself, or the page says why.
7. Turn the phone's Wi-Fi off and on: it reconnects. Reload the host tab and start the audio
   again: the guests reconnect and host mutes still apply.
8. Repeat on iOS Safari and Android Chrome, and from mobile data with TURN configured.
