# Karaoke

A self-hosted karaoke party app. Search for a song, and the server downloads it, strips the vocals and finds the synchronized lyrics. Start a party and guests join by scanning a QR code. Then they sing through their own phones, used as wireless microphones and mixed live with the music on the host PC.

Everything runs on your own machine with Docker Compose. Guests don't need an account or an app, only a phone browser on the same network.

## How a party works

1. **Find a song.** Type its name in the search bar and pick a YouTube result, or upload an audio file you own.
2. **The server prepares it.** It downloads the audio, separates the vocals from the instrumental with Demucs (on an NVIDIA GPU or the CPU), and fetches synchronized lyrics from LRCLIB.
3. **Start a party.** The host PC, connected to the speakers or TV, shows a room code and a QR code.
4. **Guests join.** They scan the code, enter a name, and add songs to the shared queue.
5. **Sing.** Guests turn their phones into microphones. Their voices reach the host PC over WebRTC and are mixed with the instrumental, while the lyrics scroll in time.

## Features

### Songs and audio
- YouTube search by song name, with downloads limited to channels the owner allows (or any channel, for private use).
- Upload your own audio files as an alternative source.
- Vocal separation with Demucs into an instrumental and an isolated vocal track, on GPU or CPU.
- A song library with processing status, retries, and deletion together with the song's files.
- Processed audio is reused, so the same audio is never processed twice.

### Lyrics
- Synchronized LRC lyrics from LRCLIB, with a picker of up to six versions per song.
- A per-song timing shift for videos with an intro ("singing starts now").
- Lyrics transcribed from the song's own vocals with Whisper, offered as an extra option, timed to the audio.
- A **lyrics timing editor**:
  - Tap along to time each line, drag lines on a zoomed timeline, nudge them or type exact times.
  - Live preview, undo and redo, and keyboard shortcuts.
  - Listen with or without vocals, at reduced speed.
- **Version history**: every lyrics a song uses is kept, including the provider's original data, and any version can be restored.
- The current line is marked with an arrow and an underline.

### Parties
- Room codes and QR join links that work on any local network, with no configuration.
- Guests join without an account; the host account owns the server.
- A shared queue: anyone adds songs and removes their own requests; the host reorders, removes and skips.
- Duplicate protection and optional per-guest limits.
- Host-controlled playback, synchronized live to every device with Socket.IO, and restored after reconnects.

### Wireless microphones
- Phones capture the microphone after the browser asks for permission (HTTPS on the LAN, with a certificate generated automatically).
- Guests can turn their microphone on or off, mute it, choose a device, and see its level and connection status.
- Direct phone-to-host WebRTC audio, with Socket.IO used only for signaling. STUN and TURN (coturn) are available for difficult networks.
- A live mixer on the host: music, voices and master faders, an optional host microphone, and volume, mute and level meters for each guest.

### Self-hosting
- One Docker Compose setup, with an optional NVIDIA GPU overlay.
- Health checks for the API and the workers, and an in-app warning when a worker is down.
- Recovery from worker restarts, lost queue entries and an emptied Redis.
- A scheduled cleanup of files no song uses.
- Sign-up closes after the first account, and sign-in is rate-limited.
- An end-to-end smoke test for the whole flow.

## How it works

```text
                      ┌──────────────── Host PC browser ────────────────┐
 Guest phones ──WebRTC audio──▶ Web Audio mixer ◀── instrumental + lyrics │──▶ speakers / TV
      │                       └───────────────────────▲─────────────────┘
      │ Socket.IO (party state, queue, playback, WebRTC signaling)
      ▼                                                │ REST + Socket.IO
 ┌─────────────────────────────── NestJS API ──────────┴────────────────┐
 │ auth · songs · lyrics · parties · queue · playback · storage cleanup │
 └──────┬──────────────────────────────┬────────────────────────────────┘
        │ PostgreSQL (Prisma)          │ Redis Streams (versioned job contracts)
        ▼                              ▼
   songs, parties,             ┌──────────────────┐     ┌──────────────────────────┐
   lyrics versions             │ YouTube acquirer │     │ Rust audio worker         │
                               │ yt-dlp → FFmpeg  │     │ FFmpeg → Demucs (Python)  │
                               └──────────────────┘     │ Whisper transcription     │
                                                        └──────────────────────────┘
```

There are two separate audio paths:

- **Offline processing:** the Rust worker normalizes audio with FFmpeg and runs Demucs as an isolated Python subprocess to produce the instrumental and vocal tracks. Jobs travel over Redis Streams consumer groups, and their status comes back to the API over authenticated callbacks. A reconciler re-sends lost jobs and retries stalled ones.
- **Live microphones:** phone audio goes directly to the host browser over WebRTC and is mixed there with the Web Audio API. It never passes through the API, Redis or the worker.

The API follows a clean/hexagonal layout:
- `src/app` holds the use cases and ports, with no framework code.
- `src/infra` holds the adapters: HTTP, Socket.IO, Prisma, Redis, storage, LRCLIB and YouTube.

## Technology

| Area | Technology |
|---|---|
| Web client | React 19, TypeScript, Vite, plain CSS, `socket.io-client`, `qrcode` |
| API | NestJS (Express), REST, Socket.IO, `@nestjs/throttler` |
| Database | PostgreSQL 17 with Prisma |
| Queues | Redis Streams with consumer groups and an outbox-style reconciler |
| Audio worker | Rust (Tokio), FFmpeg, Demucs and Whisper as Python subprocesses |
| YouTube | YouTube Data API for search; `yt-dlp` for permitted downloads |
| Lyrics | LRCLIB |
| Live audio | WebRTC, Web Audio API, coturn (optional TURN) |
| Infrastructure | Docker Compose, nginx (HTTPS on the LAN), NVIDIA Container Toolkit (optional) |
| Tests | Vitest (API and client), Supertest e2e against PostgreSQL, Rust and Python unit tests |

## Repository layout

```text
karaoke/
├── web/
│   ├── client/          # React app: library, player, lyrics editor, host party, guest mic
│   └── api/             # NestJS API and the YouTube acquisition worker
├── workers/
│   └── audio/           # Rust audio worker (FFmpeg, Demucs, Whisper)
├── packages/
│   ├── contracts/       # Versioned JSON Schemas for API ↔ worker messages
│   └── database/        # Prisma schema and migrations
├── infra/               # compose.yaml and compose.gpu.yaml
├── docs/
│   ├── self-hosting.md  # Install, upgrades, backups, restore, troubleshooting
│   └── design.pen       # UI design (Pencil)
├── scripts/
│   └── smoke-karaoke.sh # End-to-end check of the core flow
└── CLAUDE.md            # Development workflow and roadmap
```

## Getting started

You need Docker with Compose and a YouTube Data API key for search. An NVIDIA GPU is optional but makes vocal separation much faster.

```sh
cp web/api/.env.example web/api/.env    # then fill in the secrets and the YouTube settings
docker compose --env-file web/api/.env -f infra/compose.yaml -f infra/compose.gpu.yaml \
  --profile app --profile worker up -d --build    # without a GPU, leave out compose.gpu.yaml
```

Open <http://localhost:5173> and create the host account; the first account owns the server. Phones join with the party's QR code, at `https://<LAN IP>:5443`.

[`docs/self-hosting.md`](docs/self-hosting.md) covers the full setup: required settings, phones and HTTPS, health checks, storage, upgrades, backups and troubleshooting.

## Development

| Part | Commands |
|---|---|
| API (`web/api`) | `npm test`, `npm run test:e2e` (needs PostgreSQL and Redis), `npm run lint`, `npm run build` |
| Client (`web/client`) | `npm test`, `npm run build`, `npm run dev` (proxies `/api` to the API) |
| Audio worker (`workers/audio`) | `cargo test`, `cargo clippy -- -D warnings`, `python3 -m unittest test_transcribe.py` |
| Whole stack | `scripts/smoke-karaoke.sh` |

More detail:
- [`web/api/README.md`](web/api/README.md): API routes, events and design decisions.
- [`web/client/README.md`](web/client/README.md): the client and how the microphones work.
- [`packages/contracts`](packages/contracts): the worker message formats.
- [`CLAUDE.md`](CLAUDE.md): the branch workflow, the roadmap and what comes next.

## Responsible use

The YouTube Data API is used only for search and metadata. Downloads require a per-song confirmation that you may use the audio, and are limited to channels the owner allows. `YOUTUBE_ALLOW_ANY_CHANNEL=true` removes that limit for private use on your own server, and then responsibility for what is downloaded is yours. `yt-dlp` is a downloader, not a license, and downloading may breach a platform's terms. Only add content you have the right to download and process, and don't redistribute it.
