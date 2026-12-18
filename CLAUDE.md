# CLAUDE.md

Development guide for people and coding agents working on Karaoke. What the project is and how to run it is in [`README.md`](README.md). This file covers how work is done, where the roadmap stands, and what comes next.

## Product goal

The core flow comes first: **search a YouTube song → download → remove the vocals → play with synchronized lyrics → create a party → guests sing through their phone microphones**. A feature that doesn't serve this flow waits.

## Workflow

The MVP (roadmap phases 0–5) was built on the `mvp` branch. From now on:

- **One feature per branch**, created from an up-to-date `main`, named `feature/<short-name>` (for example `feature/redesign`). Fixes use `fix/<short-name>`.
- **Merge into `main` through a pull request** once the feature works and its checks pass. Keep each branch focused on one feature.
- **Commit messages** follow the existing style: `add: …`, `update: …`, `fix: …`, with a short body listing what changed.
- **Before starting the first feature branch**, merge `mvp` into `main`.
- **Commit and push only when the user asks.** Never commit `web/api/.env` (secrets). `mvp.md` is the owner's local progress log and is gitignored on purpose.
- **Update this roadmap** when a feature lands: tick its items and add a short progress note.

## Conventions

### API (`web/api`)
- **Language and tests:** NestJS on ESM, so relative imports end in `.js`. Tests run on Vitest. Unit tests sit beside the code as `*.spec.ts`; e2e tests are in `test/`. See `web/api/AGENTS.md` for NestJS specifics.
- **Layout:** clean/hexagonal. `src/app` holds use cases, ports and rules, with no NestJS, Prisma or Redis imports. `src/infra` holds the adapters. Controllers and gateways stay thin.
- **Test environment:** test env overrides go in `test/setup-env.ts`, the Vitest setup file. ConfigModule reads the environment when `AppModule` is imported, so values set in `beforeAll` are ignored.
- **Checks before merging:** `npx prettier --check src test`, `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:e2e`, `npm run build`.

### Database
- **Schema location:** the Prisma schema and migrations are in `packages/database/prisma`.
- **Testing a new migration:** apply it to a throwaway database, created and dropped with `docker exec karaoke-postgres-1 psql`, then check for drift with `prisma migrate diff --from-url … --to-schema-datamodel … --exit-code`. Never use the live `DATABASE_URL` as a shadow database.
- **e2e runs against the development database.** Deploy new migrations there first (`npm run db:migrate:deploy`), and back up the database first.

### Client (`web/client`)
- **Stack:** React, TypeScript and Vite with plain CSS. Tests run on Vitest. The client is not Prettier-formatted; keep its existing style.
- **Logic:** keep it in plain, tested modules (such as `lyrics.ts`, `lyrics-editor.ts`, `party/joinUrl.ts`). Components should mostly render.
- **Checks:** `npx tsc --noEmit`, `npm test`, `npx vite build`.

### Audio worker (`workers/audio`)
- **Checks:** `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, and `python3 -m unittest test_transcribe.py`.
- **Stale tests:** clear `__pycache__` if a Python test behaves unexpectedly.
- **Message formats:** messages between the API and the workers follow the versioned JSON Schemas in `packages/contracts`. Change them by adding a new version.

### Running and verifying
- **Live stack:**

  ```sh
  docker compose --env-file web/api/.env -f infra/compose.yaml -f infra/compose.gpu.yaml --profile app --profile worker up -d --build
  ```

  The API listens only on `127.0.0.1:3000`. Browsers and phones use `/api` through nginx, at `http://localhost:5173` or `https://<LAN IP>:5443`.
- **A clean install** is tested with a separate project:
  - Run it as `docker compose -p karaoke-fresh` with its own env file: ports `55432`, `56379`, `53000`, `55173` and `55443`, plus a scratch `STORAGE_DIR`.
  - Remove it afterwards with `down -v`.
  - Its images share names with the live stack, so build them through the live deploy and start the copy without `--build`.
- **Test accounts and UI checks** belong in such a copy, never in the live database.
- **End-to-end check:** `scripts/smoke-karaoke.sh`, with `KARAOKE_EMAIL` and `KARAOKE_PASSWORD` set, since sign-up is closed after the first account.

## Roadmap

### Next: Redesign (`feature/redesign`)

Rebuild the client UI from the Pencil design in [`docs/design.pen`](docs/design.pen). The design file is the source of truth for the look; it replaces the visual notes further down where they differ.

- **Pages to implement:** Design System, Music Library, Song Player, Party Host Stage and Guest Microphone. The lyrics editor and the lyrics picker should follow the same system, using the design's Lyrics Version component.
- **Design tokens:** use the design's variables: colors such as `$bg`, `$green`, `$green-a14` and `$text-2`, and the fonts `$font-ui` (Hanken Grotesk) and `$font-mono` (Space Mono).
- **Reusable components:** Button (tone × state), Icon Button, Play Button, Status Badge, Sidebar, Playback Bar, Queue Item, Lyrics Version, Mic Card and VU Meter.
- **Editing the design:** use the `pen` CLI headlessly (`pen interactive --in docs/design.pen`) to read or export it.
- **Behavior:** keep everything that already works: the core flow, the party sync, the microphones, the lyrics editor and its versions.

Earlier frontend plans that the redesign can draw on:
- **Desktop:**
  - A left sidebar for party, library, search and settings.
  - A main workspace for the party, the queue and search.
  - A right panel for participants and now playing.
  - A persistent bottom player with host controls.
- **Mobile:**
  - A compact top bar with the party and room state.
  - Bottom navigation for Party, Queue, Search and Library.
  - Touch-sized queue cards.
  - A full-screen lyrics view.
  - Guests limited to joining, adding songs, removing their own requests and viewing the party.
- **States:** skeletons, processing indicators, empty states and visible connection status throughout.
- **Libraries considered:**
  - Tailwind CSS with shadcn/ui.
  - TanStack Query for server state.
  - Zustand for local UI state.
  - React Hook Form with Zod.
  - `@dnd-kit/sortable` for host queue ordering.
  - `lucide-react` icons.
  - Testing Library.

  None is adopted yet. Add a library only when it clearly pays for itself in the redesign.
- **Order:**
  1. App shell and navigation.
  2. Library and search.
  3. Song player and lyrics.
  4. Host party stage, queue and mixer.
  5. Guest join and microphone.
  6. Processing, error and empty states.
  7. Responsive behavior and accessibility.

### Open items from earlier phases
- [ ] Test STUN/TURN on a restricted network (Phase 3).
- [ ] Test echo, latency, mobile browsers and several guest microphones on real phones across devices and networks (Phase 3; checklist in `web/client/README.md`).
- [ ] Test the host-and-guest flow across multiple real devices (Phase 2).

### Done

#### Phase 0 — Foundation and contracts
- [x] Monorepo layout for `web/client`, `web/api`, `workers/audio` and shared packages.
- [x] React frontend and NestJS API with clean/hexagonal boundaries.
- [x] Rust workspace, built and run locally and in Docker.
- [x] PostgreSQL, Prisma migrations, Redis, environment configuration and Docker Compose.
- [x] Versioned API ↔ worker job and status contract over Redis Streams.
- [x] Unit, adapter and end-to-end test conventions.

#### Phase 1 — Single-song karaoke flow
- [x] YouTube Data API search, with title, channel, duration, thumbnail, video ID and source URL normalized.
- [x] Discovery kept separate from acquisition: a permission confirmation plus the channel allowlist (or `YOUTUBE_ALLOW_ANY_CHANNEL=true`); no arbitrary URLs or playlists.
- [x] Asynchronous `yt-dlp` → FFmpeg acquisition to bounded FLAC, with tracked status; upload as an alternative source.
- [x] Songs, audio assets, lyrics, processing jobs, retries and worker callbacks persisted.
- [x] LRCLIB lyrics with LRC parsing.
- [x] Rust worker: Redis Streams consumer, FFmpeg validation and normalization, a Demucs separation abstraction (`DemucsProcessSeparator`), and attempt-scoped instrumental and vocal outputs.
- [x] Completed processed assets reused for identical content.
- [x] Player with instrumental playback and synchronized lyrics.
- [x] Full flow verified end to end (`scripts/smoke-karaoke.sh` on a clean install).

Added along the way:
- Vocal separation on an NVIDIA GPU (`infra/compose.gpu.yaml`).
- The lyrics picker (up to six versions) and a per-song timing shift.
- Lyrics transcribed from the vocals with Whisper.

#### Phase 2 — Collaborative party
- [x] Parties with a lifecycle, unique room codes and QR join links.
- [x] Guest access without accounts, with participants identified within the party.
- [x] Participants and their queued songs shown on the host party page.
- [x] Queue: add, remove own requests, host reorder, remove and skip, singer associations, duplicate and per-participant limits.
- [x] Socket.IO for participant, queue and playback updates.
- [x] Host-authoritative playback state, restored on reconnect.
- [x] Host/guest flow e2e test (HTTP plus Socket.IO clients). The multi-device test is under the open items above.

#### Phase 3 — Wireless microphones
- [x] HTTPS microphone capture with `getUserMedia()` and explicit permission, with a LAN certificate generated automatically.
- [x] Enable/disable, mute, device choice, and permission and connection status on phones.
- [x] Direct phone-to-host WebRTC, with Socket.IO for signaling only (SDP and ICE).
- [x] A Web Audio processing chain per guest in the host browser.
- [x] Mixing of the instrumental, guest microphones and an optional host microphone.
- [x] Per-guest volume and mute, music, voice and master faders, and level meters.
- [x] Handling of disconnects, reconnects, failed ICE and mobile background/lock limits.
- [x] Configurable STUN/TURN, with time-limited coturn credentials (optional `turn` profile). Testing it is an open item above.
- [x] Zero-configuration LAN: join links built from the host's address, and CORS accepting local networks.

#### Phase 4 — Reliability and self-hosted release
- [x] Authorization:
  - Guest tokens reach only their own party's queued songs; job reads are host-only.
  - Sign-up is open only for the first account unless `ALLOW_REGISTRATION=true`.
  - Sign-in is rate-limited, and the API port is bound to loopback.
- [x] Upload limits, safe storage paths and clear failure responses.
- [x] Resilient jobs:
  - Retries, duplicate delivery and worker restarts are handled.
  - Lost queue entries are re-sent (queued markers).
  - Workers recreate a missing consumer group.
- [x] Visibility:
  - `/health` and `/health/workers`, with an in-app warning when a worker is down.
  - A log line for each job outcome, and `LOG_FORMAT=json`.
- [x] Storage: `STORAGE_DIR`, a song library with deletion, and a scheduled sweep of unreferenced files.
- [x] Operator guide: [`docs/self-hosting.md`](docs/self-hosting.md).
- [x] Clean Compose install verified with the smoke test and recovery tests (stopped worker, worker restart mid-job, emptied Redis).

#### Phase 5 — Lyrics editor
- [x] Timing interface with whole-song and zoomed timelines; drag lines to move them.
- [x] Line selection and timing from the playback position: tap along, nudge, or type a time.
- [x] Keyboard shortcuts and a live preview.
- [x] Corrected lyrics saved as new versions (`LyricsVersion`), keeping the provider's original data.
- [x] Version history with restore, plus undo/redo in the editor.

### Later considerations
- **Storage:** an S3-compatible adapter behind the existing storage port.
- **Processing:** dedicated GPU workers on other machines; workers already consume from Redis independently of the API.
- **Separation engines:** an alternative to Demucs (for example ONNX Runtime) behind the same separation abstraction.
- **Scale:** a media server (LiveKit or mediasoup) if many simultaneous microphones outgrow direct host connections.
