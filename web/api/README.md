# Karaoke API

The Karaoke API is the NestJS HTTP and real-time backend for a self-hosted karaoke platform. It is a modular monolith with clean/hexagonal boundaries: domain and application code owns the business rules, while NestJS, PostgreSQL/Prisma, Redis Streams, storage, Socket.IO, and LRCLIB are replaceable infrastructure adapters.

> **Current status:** The single-song API (YouTube discovery, allowlist-gated acquisition, uploads, Redis Streams, the Rust FFmpeg/Demucs worker, LRCLIB lyrics) and the collaborative party API (host accounts, parties, guest join, queue, host-authoritative playback state, Socket.IO delivery) are implemented. WebRTC microphone signaling is not implemented yet.

## Project responsibility

The API:

- exposes REST resources for users, songs, parties, participants, queue items, uploads, processing status, playback, and lyrics;
- provides Socket.IO delivery for collaborative party and playback updates;
- owns authorization and party membership rules;
- stores metadata and processing state in PostgreSQL through Prisma;
- dispatches audio jobs and reports their status through an explicit queue contract;
- manages original uploads and processed asset references in local or S3-compatible storage;
- retrieves provider lyrics through LRCLIB and preserves original lyrics independently from corrected versions;
- does not perform Demucs inference or CPU-intensive audio processing. Those operations belong to the separate Rust worker.

## Design goals

- Keep domain rules independent of NestJS, HTTP, Prisma, Redis, and third-party providers.
- Put application actions in focused use cases, for example `CreateParty`, `JoinParty`, or `AddSongToQueue`.
- Define repository, storage, queue, clock, and provider ports at the application boundary.
- Implement infrastructure ports in Nest modules and adapters.
- Keep REST controllers, Socket.IO gateways, and queue handlers thin.
- Apply the same use cases and authorization rules for REST, sockets, and background-job callbacks.
- Communicate with the Rust worker through a versioned contract, never through NestJS internals.
- Store timestamps and playback positions so clients can recover state after reconnecting.
- Make duplicate delivery, retries, and worker restarts safe and predictable.

## Target structure

```text
web/api/
├── src/
│   ├── main.ts                         # Nest application bootstrap
│   ├── app.module.ts                   # Composition root
│   ├── app/                            # Domain and application core
│   │   ├── entities/                   # Party, participant, song, queue, audio, lyrics
│   │   ├── use-cases/                  # Auth, songs, parties, queue, playback, audio, lyrics
│   │   ├── repositories/               # Persistence ports
│   │   ├── storage/                    # File-storage port
│   │   ├── queues/                     # Versioned job/status ports
│   │   └── providers/                  # LRCLIB and provider-neutral contracts
│   └── infra/
│       ├── http/                       # Controllers, DTOs, view models, authorization
│       ├── realtime/                   # Socket.IO gateways and event mapping
│       ├── database/prisma/            # Prisma service, repositories, and mappers
│       ├── queues/                    # Redis Streams producers
│       ├── storage/                    # Local adapter and future S3 adapter
│       └── providers/lrclib/           # LRCLIB adapter and LRC parsing
├── test/                                # API and end-to-end tests
└── README.md
```

Create feature files when their feature is implemented; do not add empty folders merely to mirror the target.

Shared database code should live in `packages/database/prisma/` and be consumed by the API rather than defining a separate API-owned schema.

## Dependency direction

```text
REST controllers / Socket.IO gateways / queue handlers
                         |
                         v
                      Use cases
                      /       \
                     v         v
               Domain rules   Application ports
                                  ^
                                  |
         Prisma / Redis Streams / storage / LRCLIB adapters
```

- Entities and value objects contain invariants and must not import NestJS or infrastructure packages.
- Use cases orchestrate domain behavior only through application ports.
- Infrastructure adapters implement ports and are wired in composition modules.
- Controllers validate and translate transport input; they do not implement business rules.
- Gateways translate socket events into use-case calls and broadcast application results.
- Queue handlers validate versioned statuses, update processing state through use cases, and emit real-time updates.
- Prisma models and transport response shapes must not leak into domain entities.

## Core domain model

| Entity | Required responsibilities |
|---|---|
| User | Registered host account, profile, authentication identity |
| Party | Room code, lifecycle, host, configuration, active playback |
| Participant | Registered or guest identity within a party, membership, role |
| Song | Title, artist, duration, source, metadata, owner/library association |
| QueueItem | Party queue entry, requested song, singers, position, state |
| AudioAsset | Original and processed file references, format, role, storage location |
| ProcessingJob | Job contract identity, type, status, progress, attempts, result, and failure |
| Lyrics | Provider source, original response, language, and associated song |
| LyricsVersion | Synchronized lines, timestamps, author, and correction history |

## Feature requirements

### Auth and users

- Support registered users and hosts.
- Provide authentication, account/session identity, profiles, and host authorization.
- Support party guests without requiring registration.
- Guest identities must be scoped to participant state for a party and must not grant host privileges.
- Validate every party action against membership and role.

### Songs and library

- Store song metadata and source/permitted-use information.
- Let registered users maintain a personal library.
- Support song search and metadata lookup.
- Accept user-uploaded audio for permitted local use.
- Reject unsupported or unsafe files and enforce configurable size/type limits.
- Store the original file through the storage port and record an audio asset.
- Cache processed assets and avoid starting duplicate work for identical completed or eligible content.

### Party and participant management

- Create, configure, list, join, leave, and end parties.
- Generate unique room codes and QR-compatible join URLs.
- Permit guest join and identify active participants by a stable party-scoped identity.
- Track participant join/leave state and prevent closed-party joins.
- Provide host-only party lifecycle and queue management operations.
- Preserve a restorable party snapshot for reconnection: participants, queue, and playback state.

### Collaborative queue

- Add songs to a party queue and associate one or multiple singers.
- Prevent duplicate requests when configured by the party.
- Support configurable per-participant queue limits.
- Let a participant remove their own requests.
- Let the host reorder, remove, and skip entries.
- Reject unauthorized queue mutations and stale/invalid item operations.
- Return ordered queue snapshots and updates containing stable IDs.

### Playback

- The host device is authoritative for playback.
- Track play, pause, seek, skip, and completion state.
- Include timestamps and position information in real-time playback events.
- Allow clients to reconstruct playback after disconnect or reconnect.
- Validate playback mutations against host authority and party membership.
- Broadcast queue and participant state through the same application results as REST mutations.

### Audio processing

- Create an original audio asset and a processing job for each accepted upload.
- Dispatch a versioned job through the queue port.
- Track queued, running, progress, succeeded, and failed states with attempts and useful errors.
- Return processing status without exposing infrastructure paths or internal secrets.
- Accept status callbacks for one job version and validate them before changing state.
- Use idempotent job/status identifiers so duplicate delivery cannot corrupt state.
- Support retry and dead-letter behavior for transient failures.
- Reconcile stale jobs and worker restarts when implementing operational recovery.
- Store original, normalized, instrumental, and vocal assets separately.
- Cache completed asset sets and support replay of an existing result.
- A processing job payload/status contract must include at least:
  - contract/job version;
  - unique job ID and song/audio asset ID;
  - storage-neutral input location and requested output locations;
  - format/output expectations;
  - status, progress, timestamps, and structured failure information;
  - asset references and checksums or sizes in success payloads.

The API must not invoke FFmpeg or Demucs directly. The Rust worker owns those operations and reports only through the agreed queue/worker transport.

### Lyrics

- Retrieve synchronized lyrics through LRCLIB using a provider-neutral contract.
- Parse and retain LRC-formatted, line-by-line synchronized lyrics.
- Associate lyrics and versions with a song and optional language.
- Preserve the original provider response unchanged.
- Store corrected lyrics as separate `LyricsVersion` records.
- Support selecting lines and timestamp correction workflows.
- Expose version history and allow restoring a previous version.
- Keep original, active, and historical versions distinguishable.
- Future word-level timestamps should be representable without changing provider response storage.

## REST and transport conventions

- Use REST resources for persistent operations and status queries.
- Use Socket.IO for real-time delivery only; it is not a separate rules engine.
- REST and socket actions must call the same application use cases.
- Validate HTTP input with NestJS Standard Schema validation or Zod/Standard Schema DTO schemas when decorators are not appropriate.
- Use stable IDs and consistent DTO/view-model mappings.
- Use clear HTTP status codes and structured validation, authorization, conflict, and processing errors.
- Broadcast only authorized party updates.
- Playback events should contain server timestamps, playback position, and status.
- Hide storage roots and internal worker details from clients.

Example REST and socket areas:

- `auth/*`, `users/*`
- `songs/*`, `library/*`, `uploads/*`
- `parties/*`, `participants/*`
- `queue/*`
- `playback/*`
- `processing/jobs/*`, `audio-assets/*`
- `lyrics/*`, `lyrics-versions/*`

Suggested Socket.IO events:

- `party:participant-joined`
- `party:participant-left`
- `party:updated`
- `queue:song-added`
- `queue:song-removed`
- `queue:updated`
- `playback:started`
- `playback:paused`
- `playback:seeked`
- `playback:completed`

Event names are delivery conventions; exact payloads belong to versioned shared contracts.

## Persistence and integrations

- **PostgreSQL:** Use Prisma for the persistence adapter and migrations.
- **Redis Streams:** Queue ports are implemented with Redis Streams consumer groups, which both the Node acquisition worker and the Rust audio worker consume. Contracts live in `packages/contracts`.
- **Storage:** Start with local storage and expose files through a storage port capable of supporting S3-compatible storage later.
- **Lyrics:** LRCLIB is the initial provider behind a provider-neutral adapter.
- **Socket.IO:** Use Nest's WebSocket gateway support and first-party patterns where applicable.
- **Prisma/queue/storage/provider adapters:** Keep concrete dependencies under `src/infra`.
- **Configuration:** Use `@nestjs/config` and environment variables for database, Redis, storage, client origin, upload, and observability settings.
- **Health:** Expose useful API and dependency health checks, including database and Redis when those integrations exist.
- **Logs and telemetry:** Use structured logs and NestJS Observe instrumentation for traces, errors, logs, metrics, and job visibility.

### Example environment variables

| Variable | Purpose |
|---|---|
| `PORT` | API listen port |
| `DATABASE_URL` | PostgreSQL/Prisma connection |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | Redis connection (streams and readiness check) |
| `STORAGE_ROOT` | Local upload and processed asset root |
| `LRCLIB_BASE_URL` | Optional LRCLIB endpoint configuration |
| `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` | Optional NestJS Observe telemetry |

## Example request flow

For a guest adding a song to a party:

1. A gateway or controller validates the request and identifies the party/participant context.
2. It calls `AddSongToQueue` with an application-level request.
3. The use case verifies membership, duplicate rules, and limits.
4. A Prisma repository adapter persists the queue mutation.
5. The use case returns a queue result and a real-time event.
6. The HTTP or socket transport formats the response and broadcasts the authorized update.

For audio processing:

1. The API validates and stores an upload.
2. It creates an audio asset and processing job.
3. The queue adapter dispatches a versioned job.
4. The Rust worker executes validation, FFmpeg normalization, and Demucs separation.
5. The worker publishes status and asset results.
6. The API updates processing state through a use case and broadcasts status to interested clients.

## Testing requirements

- Unit-test domain rules without NestJS or external services.
- Unit-test use cases with in-memory/fake ports.
- Test Prisma repositories and migrations at database boundaries.
- Test queue dispatch and status handling at queue boundaries (contract fixtures in `packages/contracts/fixtures`).
- Test local/storage-S3 adapters at the storage boundary.
- Test LRCLIB response parsing and provider failures at the provider boundary.
- Test Socket.IO authorization, snapshots, and reconnection behavior.
- Add focused HTTP and socket end-to-end tests for core flows.
- Keep unit tests beside implementation as `*.spec.ts`.
- Run the Vitest unit suite and end-to-end suite before merging backend changes.

## Reliability requirements

- Make job dispatch and status updates idempotent.
- Retry only safe/transient operations and record attempts and terminal failures.
- Validate file paths and prevent traversal or unsafe storage names.
- Sanitize or cap filenames and metadata before persistence/storage.
- Validate uploads for type, size, and decode/processing suitability.
- Enforce authorization independently of transport trust.
- Clean temporary files and support retention policies for originals and processed assets.
- Recover predictably from worker restarts, unavailable Redis/PostgreSQL/storage/providers, and duplicate callbacks.
- Emit actionable structured errors for upload, queue, and processing failures.

## Runtime and conventions

This application uses NestJS 12, ECMAScript modules, and TypeScript. Relative imports in source and tests should use `.js` extensions. It runs Vitest and uses `vi.fn()` for mocks.

- `src/main.ts`: bootstrap entry point.
- `src/app.module.ts`: composition root.
- Unit tests: beside source as `*.spec.ts`.
- E2E tests: `test/`.
- Node adapter may be used for HTTP performance, while Fastify remains a valid Nest-first-party alternative.
- Prefer first-party Nest modules for configuration, validation, WebSockets, queues, storage, health, resilience, and authorization before introducing separate libraries.

Useful commands from `web/api/`:

```bash
npm run start:dev
npm run build
npm test
npm run test:e2e
npm run lint
```

## Implementation sequence

The API should be implemented in roadmap order:

1. **Foundation:** clean/hexagonal modules, Prisma schema/migrations, Redis transport, storage, configuration, health, and a versioned test job contract. Redis Streams is used for cross-language work.
2. **Single-song flow:** library/upload, processing status, LRCLIB lookup, LRC parsing, and asset APIs.
3. **Party MVP (implemented):** accounts/guests, parties, participants, queue, playback, and Socket.IO snapshots.
4. **Reliability:** authorization, upload hardening, retry/idempotency, structured logs, cleanup, and deployment documentation.
5. **Lyrics editor:** correction versions, history, revert, and future word-level synchronization support.

## Phase 1: implemented single-song API

The initial vertical slice covers discovery, permission-gated audio acquisition/upload, offline processing dispatch/status, and lyrics. Both the Node `youtube-acquirer` and Rust FFmpeg/Demucs consumer are implemented; end-to-end execution with a real permitted source is still pending. Accounts, parties, queue/playback, and Socket.IO were added in the party phase below; WebRTC remains out of scope.

### Routes

Auth column: **host** = registered-user access token; **member** = host token, or a party participant token (`pt_…`) for a song in that participant's open party queue (other songs answer `404`); **worker** = `Bearer $WORKER_CALLBACK_TOKEN`; **signed** = URL from the `/url` route.

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | none | Liveness. |
| `GET` | `/health/ready` | none | PostgreSQL and Redis reachability; `503` when either is down. |
| `GET` | `/health/workers` | none | Whether the audio and YouTube workers are listening (`online`, seen within 3 min), jobs `inProgress` and `waiting`. `503` only when Redis cannot be read. |
| `GET` | `/auth/registration` | none | `{open, firstAccount}`: sign-up is open for the first account, or with `ALLOW_REGISTRATION=true`. |
| `GET` | `/songs` | host | The library, newest first (up to 500). |
| `DELETE` | `/songs/:songId` | host | Deletes the song, its lyrics, jobs, finished queue entries and files. `409 SONG_IN_USE` while queued or playing in an open party. |
| `GET` | `/songs/search?q=...&limit=10&pageToken=...` | host | YouTube Data API metadata search (`{results, nextPageToken}`); requires `YOUTUBE_API_KEY`. Does not download media. |
| `POST` | `/songs/youtube/:videoId/acquisitions` | host | Starts asynchronous acquisition after channel allowlist and `permissionConfirmed: true` checks; records who attested. |
| `GET` | `/songs/acquisitions/:jobId` | host | Acquisition status and progress. |
| `POST` | `/songs/acquisitions/:jobId/retry` | host | Retries a failed acquisition, also past the automatic attempt limit. |
| `POST` | `/songs/acquisitions/:jobId/status` | worker | Acquisition-worker callback (`youtube-acquisition-status.v1`). |
| `POST` | `/songs/uploads` | host | Multipart upload. Required: `audio`, `title`, `permissionConfirmed=true`; optional `artist`, `album`, `provider`, `providerId`, `sourceUrl`, `thumbnailUrl`, `durationMs`. Returns `{duplicate, song}`. |
| `GET` | `/songs/:songId` | member | Song metadata, assets, processing jobs, and `playback` (`READY` once an instrumental exists, else the job state). |
| `GET` | `/songs/:songId/assets/:role/url` | member | Short-lived signed URL (`ASSET_URL_TTL_SECONDS`) for `original`, `instrumental` or `vocals`. |
| `GET` | `/songs/:songId/assets/:role?expires&signature` | signed | Streams the asset; supports HTTP `Range` (206) for seeking. |
| `GET` | `/songs/:songId/lyrics` | member | Cached lyrics, fetched from LRCLIB on first read. `SYNCED`, `UNSYNCED`, `NOT_FOUND`. |
| `POST` | `/songs/:songId/lyrics/refresh` | host | Re-fetch from LRCLIB. |
| `GET` | `/processing/jobs/:jobId` | host | Processing state and non-sensitive input metadata. |
| `POST` | `/processing/jobs/:jobId/retry` | host | Re-enqueue a failed job, also past the automatic attempt limit. |
| `POST` | `/processing/jobs/:jobId/status` | worker | Rust-worker callback (`audio-processing-status.v1`). |

Errors use `{statusCode, errorCode, message}`. Callback conflicts carry `STALE_ATTEMPT`, `TERMINAL_STATE`, `INVALID_OUTPUT` or `JOB_MISMATCH`, unknown jobs `UNKNOWN_JOB`; workers decide whether to acknowledge from the code (`packages/contracts/README.md`).

### Job reliability

- **Outbox:** each job records `enqueuedAt` once it is on the Redis Stream. `JobReconcilerService` (every `RECONCILE_INTERVAL_MS`, default 60 s; `0` disables) re-dispatches jobs still undispatched after `PROCESSING_DISPATCH_GRACE_MS`, so a Redis outage never strands a job in `QUEUED`.
- **Heartbeats:** workers re-send `RUNNING` every `WORKER_HEARTBEAT_*`; a `RUNNING` job silent for `PROCESSING_STALL_TIMEOUT_MS` / `ACQUISITION_STALL_TIMEOUT_MS` is failed as `STALLED`.
- **Retries:** transient failure codes (`DEMUCS_FAILED`, `OUTPUT_STORAGE_FAILED`, `QUEUE_UNAVAILABLE`, `STALLED`, `YOUTUBE_DOWNLOAD_FAILED`, `ACQUISITION_TIMEOUT`) are retried automatically with a new attempt while attempts remain; others need a manual retry. A manual retry is always possible for a failed job and adds one attempt when the limit was reached.
- **Idempotency:** every state change is conditional on job id + attempt + status. Outputs live under attempt-scoped keys, so a late callback from an old attempt can never overwrite a newer one.
- **Redelivery:** workers acknowledge only after the API recorded the outcome; entries of crashed consumers are reclaimed with `XAUTOCLAIM`. SIGTERM cancels the running job and leaves its entry pending.
- **Dedupe:** originals are content-addressed by SHA-256. Uploading identical audio returns the existing song (`duplicate: true`) and retries its processing if it had failed.

Uploads are capped by `MAX_UPLOAD_BYTES` (100 MiB by default), checked against supported container signatures, SHA-256 deduplicated, written atomically, and stored under `STORAGE_ROOT`. For YouTube, the metadata API is discovery-only: acquisition is a separate asynchronous path handled by the `youtube-acquirer` worker. It accepts only 11-character video IDs whose channel IDs are configured in `YOUTUBE_ALLOWED_CHANNEL_IDS`, requires the caller's `permissionConfirmed=true` attestation, and constructs the URL server-side; arbitrary URLs and playlists are not accepted. The worker pipes `yt-dlp` audio output into FFmpeg, which writes a size-capped FLAC file directly to the shared storage volume (writing to a seekable file, not a pipe, lets FFmpeg record the total length in the FLAC header, which the audio worker validates). Channel allowlisting and user attestation are safeguards, not legal determinations; only acquire media you are authorized to download and process and whose platform terms permit the method.

### YouTube acquisition worker

The API validates video metadata with the official Data API before it enqueues acquisition. `YOUTUBE_ALLOWED_CHANNEL_IDS` must contain the channel IDs that this installation is authorized to acquire from; an empty allowlist denies acquisition. `YOUTUBE_ALLOW_ANY_CHANNEL=true` turns the allowlist off for private, self-hosted use (search results then all show as addable, and the API logs a warning at startup); the attestation is still required and the operator is responsible for what is acquired. The request also requires an explicit `permissionConfirmed=true` attestation. This is a safeguard, not a platform/license check. Only acquire videos you have the right to process and where the acquisition method is allowed by the platform terms.

The API publishes jobs to `karaoke:youtube:acquisitions:v1`; the payload contract is `packages/contracts/youtube-acquisition.v1.schema.json`, and callback shape is `packages/contracts/youtube-acquisition-status.v1.schema.json`. The separate `youtube-acquirer` container consumes the stream, runs `yt-dlp` on a URL constructed from the validated 11-character video ID, pipes its audio stream through FFmpeg, and stores bounded FLAC output on the shared storage volume. `yt-dlp` uses the image's Node as its JavaScript runtime, and the cookies in `YOUTUBE_COOKIES_FILE` when that file exists. It reports acquisition status to the API using `WORKER_CALLBACK_TOKEN`. Success creates the original asset and dispatches the existing audio-processing job. Source media is capped by `MAX_YOUTUBE_SOURCE_BYTES` (500 MiB default), extracted audio by `MAX_YOUTUBE_AUDIO_BYTES` (100 MiB default), and each acquisition has a timeout.

Start the API and acquisition worker (configure the API key, allowed channel IDs, and a long random worker token in `web/api/.env` first):

```bash
cp web/api/.env.example web/api/.env
# edit web/api/.env: YOUTUBE_API_KEY, YOUTUBE_ALLOWED_CHANNEL_IDS, WORKER_CALLBACK_TOKEN
docker compose --env-file web/api/.env -f infra/compose.yaml --profile worker up -d youtube-acquirer
```

### Audio processing worker handoff

The API publishes a versioned JSON payload to the Redis Stream `karaoke:audio:jobs:v1`. The shared JSON schema is `packages/contracts/audio-processing.v1.schema.json`; status callbacks are described by `packages/contracts/audio-processing-status.v1.schema.json`. Each stream entry contains `jobId`, `contractVersion`, and `payload` fields. The Rust consumer in `workers/audio` creates/uses the `karaoke-audio-workers` consumer group, reads with `XREADGROUP`, and acknowledges only after a callback is durably accepted. The payload includes the attempt number, original storage key/checksum, `remove-vocals` mode, and per-attempt WAV output keys.

The Rust worker validates and probes source audio with `ffprobe`, normalizes it to stereo 44.1 kHz PCM WAV with FFmpeg, then invokes Demucs as an isolated `python -m demucs --two-stems=vocals` subprocess. The separation engine sits behind a Rust trait so another engine can be substituted later. It writes the `no_vocals.wav` and `vocals.wav` outputs beneath `processed/{songId}/{jobId}/attempt-{attempt}/`, reports progress/errors through the API callback, and retries safely through attempt-specific paths. The API verifies output files exist and persists checksums/sizes. Set the same long random `WORKER_CALLBACK_TOKEN` in the API and worker. The worker image uses CPU-only PyTorch by default; the first run may download Demucs model weights.

Redis Streams is used rather than BullMQ because BullMQ's Redis job representation is JavaScript-specific, while the Rust worker consumes the versioned stream contract directly.

### Local setup

```bash
cp .env.example .env
npm run db:generate
npm run db:migrate:deploy
npm run start:dev
```

Set `YOUTUBE_API_KEY` and `YOUTUBE_ALLOWED_CHANNEL_IDS` to enable authorized acquisition; configure `DATABASE_URL`, Redis, `STORAGE_ROOT`, upload/download limits, and `WORKER_CALLBACK_TOKEN` (`openssl rand -hex 32`). Configuration is validated at startup: malformed numbers, invalid channel IDs and placeholder or short secrets stop the API (and the workers) with a clear message.

Compose starts Postgres and Redis by default, bound to `127.0.0.1`; set `REDIS_PASSWORD` to enable Redis authentication. The `app`/`worker` profiles add a one-shot `migrate` service (applies Prisma migrations before the API starts), the API (healthy when `/health/ready` passes), the YouTube acquisition worker, the Rust audio worker, and the web client. After changing code, rebuild the images:

```bash
docker compose --env-file web/api/.env -f infra/compose.yaml --profile app --profile worker up -d --build
KARAOKE_EMAIL=... KARAOKE_PASSWORD=... scripts/smoke-karaoke.sh   # core flow through the client's /api proxy
```

Start offline audio processing after configuring `WORKER_CALLBACK_TOKEN` in `web/api/.env`:

```bash
docker compose --env-file web/api/.env -f infra/compose.yaml --profile worker up -d audio-worker
```

## Phase 2: implemented collaborative party API

Composition: `AuthModule` (`src/auth.module.ts`) and `PartiesModule` (`src/parties.module.ts`), with a global `PrismaModule`. Use cases live in `src/app/auth` and `src/app/parties` and depend only on ports (`UserRepository`, `PasswordHasher`, `AccessTokenSigner`, `PartyRepository`, `PartyEventPublisher`, `Clock`). Application errors (`src/app/shared/application.errors.ts`) are transport-neutral and mapped to HTTP by `ApplicationErrorFilter` as `{ statusCode, errorCode, message }`.

### Identity model

- **Hosts** are registered users. `POST /auth/register` / `POST /auth/login` return an `accessToken` (HMAC-SHA256 signed, `AUTH_TOKEN_SECRET` ≥ 32 bytes, `AUTH_TOKEN_TTL_SECONDS`, default 12 h). Passwords are hashed with scrypt; login always performs a hash comparison so unknown emails are not distinguishable by timing. Without `AUTH_TOKEN_SECRET` the API uses an ephemeral key in development and refuses to start with `NODE_ENV=production`.
- **Participants** (host included) act inside a party with a party-scoped **participant token** (`pt_…`, 256-bit random; only its SHA-256 hash is stored in `Participant.reconnectTokenHash`). Guests receive one by joining with a display name — no account. The same token restores the session after a reload or disconnect. Leaving or being removed revokes it and closes the participant's sockets. A host on a new device calls `POST /parties/:id/host-session` with their access token to rotate the host token.
- Every party route checks that the participant token belongs to the `:partyId` in the URL (otherwise 404) and re-reads the party/participant under a row lock before mutating.

### Routes

All party routes except `by-code/*` require `Authorization: Bearer <participantToken>`; `GET /parties`, `POST /parties` and `host-session` require the user `accessToken`.

| Method | Route | Who | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | anyone | `{ email, displayName, password }` → `{ user, accessToken, expiresAt }` |
| `POST` | `/auth/login` | anyone | `{ email, password }` → session (200) |
| `GET` | `/auth/me` | user | Current user |
| `POST` | `/parties` | user | `{ name, allowDuplicateRequests?, maxQueuedPerParticipant? }` → `{ party (with roomCode, joinUrl), participant, participantToken }` |
| `GET` | `/parties` | user | The host's 50 newest parties, open ones first, each with `guestCount`, `activeGuestCount`, `queuedCount` and `playedCount` |
| `GET` | `/parties/by-code/:roomCode` | anyone | Public preview (name, status, joinUrl, participant count) |
| `POST` | `/parties/by-code/:roomCode/join` | anyone | `{ displayName }` → guest session; rejects closed/full parties |
| `POST` | `/parties/:partyId/host-session` | host user | Rotates and returns the host participant token |
| `GET` | `/parties/:partyId` | participant | Snapshot: party, self, participants, queue, playback, `serverTime` |
| `PATCH` | `/parties/:partyId` | host | Rename / change duplicate and per-participant limits |
| `POST` | `/parties/:partyId/close` | host | Close the party, stop playback, disconnect all sockets |
| `POST` | `/parties/:partyId/leave` | guest | Leave and revoke own token |
| `DELETE` | `/parties/:partyId/participants/:participantId` | host | Remove a guest and revoke their token |
| `GET` | `/parties/:partyId/queue` | participant | Current item followed by waiting items |
| `POST` | `/parties/:partyId/queue` | participant | `{ songId, singerIds? }` (1-4 singers, default the requester) |
| `PUT` | `/parties/:partyId/queue/order` | host | `{ itemIds }` — must list exactly the waiting items (409 `STALE_QUEUE` otherwise) |
| `DELETE` | `/parties/:partyId/queue/:itemId` | requester or host | Remove a waiting item |
| `GET` | `/parties/:partyId/playback` | participant | Playback state and queue |
| `POST` | `/parties/:partyId/playback/play` | host | Resume, start next playable, or `{ queueItemId }` to jump |
| `POST` | `/parties/:partyId/playback/pause` | host | `{ positionMs }` |
| `POST` | `/parties/:partyId/playback/seek` | host | `{ positionMs }` |
| `POST` | `/parties/:partyId/playback/skip` | host | Mark current `SKIPPED`, cue next |
| `POST` | `/parties/:partyId/playback/complete` | host | `{ queueItemId }` — idempotent end-of-song report |

### Queue and playback rules

- A song can be queued if it exists and either has a `READY` instrumental or acquisition/processing is still running. Only playable songs are started; `play`, `skip` and `complete` pick the first waiting item whose instrumental is ready, so songs still processing keep their place.
- Duplicate requests (same song current or waiting) are rejected unless `allowDuplicateRequests`. `maxQueuedPerParticipant` caps a guest's waiting requests; the host is exempt.
- Queue item lifecycle: `QUEUED → PLAYING → PLAYED | SKIPPED`, or `QUEUED → REMOVED`. The current item cannot be removed; skip it.
- Playback state lives on `Party` (`playbackStatus`, `currentQueueItemId`, `playbackPositionMs`, `playbackUpdatedAt`, `playbackVersion`). The host browser is authoritative and reports commands; clients compute the live position as `positionMs + (serverTime-aware now − updatedAt)` while `PLAYING`. `version` increases on every change, so clients can discard stale events.
- After `skip` / `complete` the next song is cued **paused at 0** so the host starts it when singers are ready; with nothing playable the state becomes `IDLE`.
- All queue/playback/membership mutations of one party run in a transaction holding `SELECT … FOR UPDATE` on the party row, so concurrent requests serialize.

### Socket.IO

Namespace `/parties`. Connect with `io('/parties', { auth: { token: participantToken } })` (an `Authorization: Bearer` header also works). Invalid tokens or closed parties receive `party:error { errorCode }` and are disconnected. Allowed origins are the same as for REST: `CLIENT_ORIGIN`, or any local-network origin when it is empty.

| Direction | Event | Payload |
|---|---|---|
| server → client | `party:snapshot` | Same shape as `GET /parties/:id`, sent on every connect |
| client → server | `party:sync` (ack) | Returns a fresh snapshot |
| server → party | `party:participant-joined`, `party:participant-updated` | `{ participant }` (presence: `ACTIVE` / `DISCONNECTED`) |
| server → party | `party:participant-left` | `{ participant, reason: 'left' \| 'removed' }` |
| server → party | `party:updated`, `party:closed` | `{ party }` |
| server → party | `queue:song-added`, `queue:song-removed` | `{ item, queue }` |
| server → party | `queue:updated` | `{ queue }` |
| server → party | `playback:started`, `playback:paused`, `playback:seeked`, `playback:skipped`, `playback:completed` | `{ playback (with serverTime, version), queue }` |

Mutations are REST-only; the gateway handles authentication, presence and resynchronization, and the `SocketIoPartyEvents` adapter implements the `PartyEventPublisher` port used by the use cases. Presence counts connections in memory, which assumes a single API instance (a Redis adapter would be needed to scale out).

### Configuration

| Variable | Purpose |
|---|---|
| `AUTH_TOKEN_SECRET` | HMAC key for host access tokens, ≥ 32 bytes (`openssl rand -base64 32`); required in production |
| `AUTH_TOKEN_TTL_SECONDS` | Access token lifetime (default 43200) |
| `PUBLIC_CLIENT_URL` | Optional fixed client base URL for `joinUrl` (`{url}/join/{roomCode}`). Empty (default): `joinUrl` is `null` and the host's page builds the link from its own address (see [Any local network](#any-local-network-without-configuration)) |
| `CLIENT_ORIGIN` | Optional comma-separated allowed browser origins (REST CORS and Socket.IO). Empty (default): localhost, private and link-local IPs, and `.local` names |
| `MAX_PARTY_PARTICIPANTS` | Participants per party, host included (default 30) |
| `RTC_STUN_URLS`, `TURN_URLS`, `TURN_SHARED_SECRET`, `TURN_CREDENTIAL_TTL_SECONDS` | WebRTC ICE servers for wireless microphones (see Phase 3 below) |
| `ASSET_URL_TTL_SECONDS` | Lifetime of signed asset URLs (default 21600) |
| `RECONCILE_INTERVAL_MS` | Job reconciler period; `0` disables (default 60000) |
| `PROCESSING_DISPATCH_GRACE_MS` | Age before an undispatched job is re-sent (default 60000) |
| `PROCESSING_STALL_TIMEOUT_MS`, `ACQUISITION_STALL_TIMEOUT_MS` | Heartbeat silence before a running job is failed as `STALLED` (default 600000) |
| `WORKER_HEARTBEAT_MS` / `WORKER_HEARTBEAT_SECONDS` | Heartbeat period of the acquisition / audio worker (default 60 s) |

### Tests

- Unit: `src/app/auth/auth.use-cases.spec.ts`, `src/app/parties/{party,queue,playback}.use-cases.spec.ts` against `InMemoryPartyRepository`.
- Unit (songs): `src/app/songs/{song,processing,acquisition}.use-cases.spec.ts` against `InMemorySongRepository` (`song.test-support.ts`), `parse-lrc.spec.ts`, `src/contracts.spec.ts` (Ajv over `packages/contracts/fixtures`), `src/infra/workers/worker-protocol.spec.ts`.
- Unit (microphones): `src/app/parties/microphone.use-cases.spec.ts` (mixer claim, relay routing and session rules, moderation, release, TURN credentials).
- E2E: `test/microphones.e2e-spec.ts` drives a host and two guests over a real Socket.IO client: claim, offer/answer/candidate routing, moderation, mixer replacement and disconnect cleanup. `test/parties.e2e-spec.ts` runs the host/guest flow against Postgres over HTTP and a real Socket.IO client (requires `DATABASE_URL`; creates and deletes its own rows). `test/songs.e2e-spec.ts` runs upload → worker callbacks → signed ranged streaming against Postgres with a temporary storage root and an in-memory queue. `test/app.e2e-spec.ts` checks liveness and readiness.

## Phase 3: wireless microphones (WebRTC signaling)

Guest phones send their microphone straight to the host's **mixer tab** over WebRTC. The API only authenticates, tracks microphone state and relays SDP/ICE, so audio never passes through NestJS, Redis or the workers. The rules live in `src/app/parties/microphone.use-cases.ts` (pure, unit tested); `PartyGateway` wires them to Socket.IO.

### Flow

1. The host taps *Start party audio*. The tab sends `mic:claim-mixer`, and the party receives `mic:mixer { mixerAvailable: true, mixerParticipantId }`. If another tab already held the role, it receives `mic:mixer-replaced`.
2. A guest enables their mic, reports `mic:state`, fetches `GET /parties/:id/rtc-config`, and sends `rtc:signal { targetParticipantId: <mixer>, sessionId, description: offer }`.
3. The mixer answers through `rtc:signal` with the same `sessionId`; both sides trickle `candidate`s. The server delivers the answer only to the socket that sent the offer.
4. Each new offer starts a new `sessionId` and replaces the old session: on retry after ICE failure, on reconnect, or on a mixer change.

### Events (namespace `/parties`, acked `{ ok: true }` or `{ error, message }`)

| Direction | Event | Payload / rules |
|---|---|---|
| server → client | `mic:snapshot` | `{ mixerAvailable, mixerParticipantId, mics: MicState[] }` on every connect |
| client → server | `mic:sync` (ack) | Returns the snapshot |
| host → server | `mic:claim-mixer` | Host only (`HOST_ONLY`); resets all signaling sessions |
| server → party | `mic:mixer` | `{ mixerAvailable, mixerParticipantId }` |
| server → old mixer | `mic:mixer-replaced` | Another host tab took over |
| guest → server | `mic:state` | `{ enabled, muted, connection: IDLE\|CONNECTING\|CONNECTED\|FAILED }` (guests only) |
| host → server | `mic:moderate` | `{ participantId, hostMuted }`; `MIC_NOT_FOUND` if that guest has no mic state |
| server → party | `mic:state`, `mic:removed` | `{ mic }` / `{ participantId }` (when the guest's last socket disconnects) |
| both | `rtc:signal` | Send `{ targetParticipantId, sessionId, description \| candidate }`; receive `{ fromParticipantId, sessionId, description \| candidate }` |

`rtc:signal` errors: `MIXER_UNAVAILABLE`, `INVALID_TARGET` (guests may only target the mixer), `NOT_MIXER` (host socket that is not the mixer), `UNKNOWN_SESSION` (a candidate or answer for a replaced session), `INVALID_SIGNAL`. SDP is capped at 32 KiB and candidates at 2 KiB. Each socket gets 1,000 signaling messages per 10 s (`RATE_LIMITED`). State is in memory and assumes a single API instance.

### ICE servers

`GET /parties/:partyId/rtc-config` (participant token) returns `{ iceServers }`:

| Variable | Purpose |
|---|---|
| `RTC_STUN_URLS` | Comma-separated `stun:`/`stuns:` URLs. Empty is fine when the PC and phones share a LAN |
| `TURN_URLS` | Comma-separated `turn:`/`turns:` URLs, for guests whose network blocks direct connections |
| `TURN_SHARED_SECRET` | coturn `static-auth-secret` (≥ 32 chars). Browsers get time-limited credentials: username `<expiry>:<participantId>`, password `base64(HMAC-SHA1(secret, username))` |
| `TURN_CREDENTIAL_TTL_SECONDS` | Credential lifetime (default 43200) |

The optional `coturn` service runs with `docker compose ... --profile turn up -d coturn`. It needs `TURN_SHARED_SECRET` and `TURN_EXTERNAL_IP`, plus `TURN_URLS=turn:<that IP>:3478?transport=udp`. It uses host networking, with relay ports 49160–49200/udp.

### HTTPS on the LAN (required for phone microphones)

Browsers only allow `getUserMedia` in a secure context: `https://`, or `http://localhost` on the PC itself.

- **Docker:** the client serves `https://<LAN IP>:5443` (`CLIENT_HTTPS_PORT`) with a self-signed certificate that follows the machine's LAN IPs (below). `TLS_HOSTS` adds names or IPs, e.g. `karaoke.local`. The client calls `/api` on the same origin, so phones never need the API port.
- **Dev:** `npm run dev` in `web/client` serves `https://<LAN IP>:5173` and proxies `/api` (including WebSockets) to `API_PROXY_TARGET`.
- Phones show a certificate warning for a self-signed certificate; accept it once. To avoid the warning, mount a trusted certificate (for example from `mkcert`) at `/etc/nginx/certs/tls.crt` and `tls.key`.

### Any local network without configuration

With `PUBLIC_CLIENT_URL` and `CLIENT_ORIGIN` empty, nothing in `.env` names a network. Moving the machine to another Wi-Fi works without edits.

- **Party link and QR code.** The host's page builds them from the address it was opened with. If that address is `localhost`, the page uses the machine's LAN IP from `/lan.json`. If it is plain HTTP, the link switches to `https` on the HTTPS port. If the page cannot produce a link phones can use, it shows why under the QR code. Setting `PUBLIC_CLIENT_URL` restores a fixed link.
- **Allowed origins.** REST and Socket.IO accept local-network origins: localhost, `10.x`, `172.16–31.x`, `192.168.x`, `169.254.x`, IPv6 loopback, unique-local and link-local, and `*.local`. Other origins get no CORS headers. Setting `CLIENT_ORIGIN` restores an exact list.
- **LAN addresses.** The `lan-ips` service (app profile, host networking, no ports) writes the machine's private IPv4 addresses every 15 s to the `lan_info` volume. Docker, VPN and virtual interfaces are skipped, and the default-route interface comes first. The client serves the result as `/lan.json`. `npm run dev` serves the same file from Node.
- **Certificate.** When the client container starts, it waits up to 20 s for fresh addresses. It then re-creates the self-signed certificate (`CN=karaoke-local`) if `localhost`, a current LAN IP or a `TLS_HOSTS` entry is missing. While running, it re-checks every 30 s and reloads nginx after a change. Phones show the certificate warning again after each new certificate. A certificate you mount yourself is never replaced.
- **Limits.** Host networking shows the real interfaces only on Linux. Elsewhere, open the app via the LAN address, or set `TLS_HOSTS` and `PUBLIC_CLIENT_URL`. `TURN_EXTERNAL_IP` for the optional coturn relay is still per network.

## Vocal separation on an NVIDIA GPU

Demucs runs on the CPU by default. On an NVIDIA GPU it is several times faster.

1. Install the NVIDIA driver and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), and register it with Docker. On Arch Linux:
   ```bash
   sudo pacman -S nvidia-container-toolkit
   sudo nvidia-ctk runtime configure --runtime=docker
   sudo systemctl restart docker
   docker run --rm --gpus all ubuntu nvidia-smi   # should list your GPU
   ```
2. Start the stack with the GPU override, which builds `karaoke-audio-worker:gpu` with CUDA 12.8 PyTorch (`TORCH_VARIANT=cu128`, a few GB larger) and sets `DEMUCS_DEVICE=cuda`:
   ```bash
   docker compose --env-file web/api/.env -f infra/compose.yaml -f infra/compose.gpu.yaml \
     --profile app --profile worker up -d --build
   ```
3. Check the worker log for `Demucs will run on the GPU`. If PyTorch cannot see the GPU, the worker exits at startup with the reason instead of failing every song.

Cards with little memory (4 GB) may need `DEMUCS_SEGMENT=5` in `.env` if separation fails with a CUDA out-of-memory error. Without the override file everything keeps running on the CPU.

## Lyrics choice and timing

LRCLIB timings follow the released recording. Videos with an intro need a per-song shift, which players apply to every line.

| Route | Auth | Purpose |
|---|---|---|
| `GET /songs/:id/lyrics/candidates?q=` | user | Up to 6 versions: `id`, `trackName`, `artistName`, `albumName`, `durationSeconds`, `synced`, `instrumental`, `firstLineMs`, `preview`, `selected`; plus `songDurationMs` |
| `POST /songs/:id/lyrics/select` | user | `{ candidateId }`: fetches that version from LRCLIB by id, stores it and resets `offsetMs` |
| `PUT /songs/:id/lyrics/offset` | user | `{ offsetMs }`, integer within ±120000; positive shows lines later |

`GET /songs/:id/lyrics` now also returns `providerId` and `offsetMs`. Stored `lines` keep the provider's timing; clients add `offsetMs`.

## Lyrics editor and versions (roadmap Phase 5 in the root CLAUDE.md)

Every lyrics a song uses is kept as a `LyricsVersion` row that is never changed afterwards: LRCLIB picks (with the provider's raw LRC, plain text and full response), transcripts, and timings saved from the editor (`provider: EDIT`). The song's `Lyrics` row is a copy of the active version (`versionId`), so players keep reading `GET /songs/:id/lyrics` unchanged. Saving content that already has a version (same provider entry, transcript or edit, by SHA-256 checksum) re-activates that version instead of adding one. A version remembers the timing shift last used with it, and restoring it brings the shift back. Versions are numbered per song under a row lock on the song; the migration backfilled each song's lyrics at the time as version 1.

| Route | Auth | Purpose |
|---|---|---|
| `GET /songs/:id/lyrics/versions` | user | `{ activeVersionId, versions }`, newest first: `id`, `number`, `provider`, `providerId`, `status`, `language`, `offsetMs`, `note`, `basedOnVersionId`, `createdBy` (display name), `createdAt`, `lineCount`, `firstLineMs`, `preview` |
| `GET /songs/:id/lyrics/versions/:versionId` | user | The same plus `lines: [{ timestampMs, text }]` and `plainLyrics` |
| `POST /songs/:id/lyrics/versions` | user | `{ lines: [{ timestampMs, text }], basedOnVersionId?, note? }` → `201` with the new active lyrics. Up to 1000 lines of up to 500 characters, whole milliseconds within 24 h, sorted by time on save; empty text marks an instrumental gap. The times already include any shift, so the new version starts at `offsetMs: 0`. |
| `POST /songs/:id/lyrics/versions/:versionId/restore` | user | Makes that version the song's lyrics again (with its shift); `404 LYRICS_VERSION_NOT_FOUND` for another song's version |

`GET /songs/:id/lyrics` also returns `versionId` (null for `NOT_FOUND`) and `provider`.

The client's editor is at `/songs/<id>/lyrics` (the song page links to it): two timelines (the whole song, and a zoomed strip around the playhead where line markers can be dragged), tap-along timing, ±0.1/0.5 s nudges, typed times, a live preview, undo/redo, keyboard shortcuts, listening with or without vocals at 0.5–1× speed, and the version list with restore. The editing rules are in `web/client/src/lyrics-editor.ts`.

## Lyrics transcribed from the vocals

The second lyrics option. Once vocal separation has produced the `VOCALS` asset, the audio worker can transcribe it with Whisper. The lines are timed to the song's own audio, so they need no shift, but words may be misheard.

| Route | Auth | Purpose |
|---|---|---|
| `GET /songs/:id/lyrics/transcription` | user | `{ status, jobId, progress, errorMessage, language, candidate }`. `status` is `UNAVAILABLE` (no vocals yet), `NONE`, `QUEUED`, `RUNNING`, `SUCCEEDED` or `FAILED`; `candidate` is the latest transcript, shaped like a lyrics candidate with id `transcript` |
| `POST /songs/:id/lyrics/transcription` | user | 202. Starts a transcription, or returns the one already running. 409 `VOCALS_NOT_READY` before separation |
| `POST /songs/:id/lyrics/select` | user | `{ candidateId: "transcript" }` uses the transcript: provider `TRANSCRIPT`, `SYNCED`, `offsetMs` 0 |

How it runs:

- **Jobs.** A transcription is a `ProcessingJob` with `kind = TRANSCRIPTION`. Its input asset is the vocals; it allows 2 attempts, and `TRANSCRIPTION_FAILED` is transient. Song status, `song.jobs` and processing retry still follow only `SEPARATION` jobs.
- **Worker.** It receives `mode: "transcribe-vocals"` on the same stream (`packages/contracts`). It runs `workers/audio/transcribe.py` (openai-whisper, in the Demucs virtualenv) on the same device as Demucs, writes `transcript.json` (`transcript.v1`) under the attempt prefix, and reports one `TRANSCRIPT` output (`application/json`, ≤ 1 MiB).
- **API.** It reads and validates the file, then in one transaction marks the job `SUCCEEDED` and replaces the song's `VocalTranscript` row. No audio asset is created.
- **Settings.** `WHISPER_MODEL` (default `small`; `medium` is more accurate and needs about 5 GB of GPU memory) and `WHISPER_LANGUAGE` (empty means detect, or e.g. `en`). The model downloads once into the `whisper_cache` volume.
- **Lines.** Lines break at sung phrases: a pause, end punctuation, a capitalised new phrase, or a new Whisper segment. Long phrases are split evenly, preferring commas (at most 8 words). One- and two-word fragments join their neighbour. "Thanks for watching"-style hallucinations, low-confidence silent segments and decoding loops are dropped. Tests: `python3 -m unittest workers/audio/test_transcribe.py`.

## Reliability and self-hosted release (roadmap Phase 4 in the root CLAUDE.md)

The operator's guide is [`docs/self-hosting.md`](../../docs/self-hosting.md): install, upgrades, backups, restore and troubleshooting.

- **Authorization.** Participant tokens read only the songs of their own open party's queue (`PartyUseCases.assertCanReadSong`, applied by `MemberAuthGuard`); job status reads are host-only. Sign-up is open only while no account exists unless `ALLOW_REGISTRATION=true` (the first account is created under a PostgreSQL advisory lock, so two first sign-ups cannot both win). `/auth/login` and `/auth/register` are limited to `AUTH_RATE_LIMIT_PER_MINUTE` (10) per client IP with `@nestjs/throttler`; Express trusts `X-Forwarded-For` from loopback and private addresses, and the client's nginx replaces that header with the real peer address. The compose API port binds to `127.0.0.1` (`API_BIND`).
- **Storage cleanup.** `DELETE /songs/:songId` removes the song and its files. `StorageJanitor` (scheduled by `StorageSweeperService` every `STORAGE_SWEEP_INTERVAL_MS`, first run a minute after start) deletes files under `original/` and `processed/` that no asset references, that no QUEUED/RUNNING attempt may still write (attempt folders), and that are older than `STORAGE_SWEEP_GRACE_MS`. References are read in one repeatable-read snapshot after listing the files, so a job finishing mid-sweep is always covered. It refuses to run when the database references nothing but storage has files (wrong `STORAGE_DIR` or database). Empty folders older than the grace period are pruned (a folder emptied by a sweep goes on the next one).
- **Lost queues.** Each stream entry is written in a `MULTI` with a marker key (`<stream>:queued:<jobId>:<attempt>`, 30-day TTL). The reconciler re-sends QUEUED jobs whose marker is gone (Redis emptied or replaced), and skips the check while Redis is unreachable. Both workers recreate their consumer group when a read fails with `NOGROUP` instead of failing until restarted.
- **Visibility.** `/health/workers` from `XINFO GROUPS`/`XINFO CONSUMERS` (workers poll every 5 s and heartbeat at least every minute); the client warns when a waiting song's worker is offline. Each finished or failed job attempt is logged with job, song, error code and whether it will be retried. `LOG_FORMAT=json` switches to Nest's JSON logger.
- **Verification.** `scripts/smoke-karaoke.sh` runs the core flow (health, sign-in, upload, vocal removal, ranged playback, party, guest, queue, play, ICE config, close, delete) through the `/api` proxy.
