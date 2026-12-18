# Karaoke

A self-hosted karaoke platform that allows users to create collaborative singing sessions, use guests' smartphones as wireless microphones, search for songs, manage a shared queue, process audio to remove vocals, and display synchronized lyrics.

## Overview

Karaoke is a web-based application designed to provide a collaborative karaoke experience. Users can create a party, generate a QR code for others to join, and allow participants to search for songs and add them to a shared queue.

The application processes uploaded audio files to separate vocals from instrumentals, retrieves synchronized lyrics, and provides tools to manually correct lyric timing when automatic synchronization is inaccurate.

The host controls playback and party management, while guests interact through a mobile-friendly interface without requiring an account. Guests can opt in to microphone capture on their phones and send their live audio through WebRTC to the host PC, where it is mixed with the instrumental and any host microphone input.

## Core Features

### Song Management
- Search and browse songs.
- Upload audio files for karaoke processing.
- Store song metadata, including title, artist, duration, and source.
- Maintain a personal music library.
- Cache processed audio to avoid redundant processing.

### Party System
- Create and manage karaoke parties.
- Generate unique room codes and QR codes.
- Allow guests to join through a shared URL.
- Support guest access without registration.
- Display participants and their queued songs.
- Provide host controls for queue management.

### Wireless Microphones
- Let guests joining through a room URL or QR code use their smartphones as wireless microphones.
- Capture microphone input with `getUserMedia()` after explicit browser permission.
- Provide enable/disable and mute/unmute controls plus permission, device, and connection status.
- Transmit guest microphone streams from phone to host through WebRTC; guests do not play the music locally.
- Mix instrumental audio, each guest microphone, and optional host microphone input in the host browser using the Web Audio API.
- Provide independent microphone volumes and participant-level mute controls.
- Target a reasonable number of simultaneous connections for the initial implementation.

### Collaborative Queue
- Allow participants to add songs to the queue.
- Associate songs with one or multiple singers.
- Display the current and upcoming songs.
- Allow users to remove their own requests.
- Let the host reorder, remove, and skip songs.
- Prevent duplicate requests and optionally limit songs per participant.

### Audio Processing
- Upload and process audio files.
- Separate vocals from instrumentals using Demucs.
- Execute Demucs through an isolated Python subprocess managed by the Rust worker.
- Generate instrumental tracks for karaoke playback.
- Preserve isolated vocal tracks for optional playback modes.
- Convert and normalize audio formats.
- Cache processed audio assets.
- Track processing jobs, progress, and failures.

### Lyrics Synchronization
- Retrieve lyrics through external lyrics providers.
- Support LRC-formatted synchronized lyrics.
- Display lyrics with real-time line highlighting.
- Associate lyrics with specific songs and languages.
- Provide manual synchronization tools when automatic results are inaccurate.

### Lyrics Editor
- Display lyrics alongside an audio timeline.
- Allow users to select individual lyric lines.
- Adjust timestamps using playback position.
- Support keyboard shortcuts for synchronization.
- Preview changes in real time.
- Save corrected lyrics as separate versions.
- Preserve original provider data and allow reverting to previous versions.

### Real-Time Playback
- Synchronize playback state across connected clients.
- Broadcast queue and participant updates.
- Keep the host device as the authoritative playback source.
- Support play, pause, seek, and skip operations.
- Display the current singer and upcoming participants.

## Technology Stack

| Component | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS, shadcn/ui |
| Data Fetching | TanStack Query |
| Client State | Zustand |
| Forms and Validation | React Hook Form, Zod |
| Drag-and-Drop | HTML5 Drag and Drop or @dnd-kit/sortable |
| QR Codes | qrcode.react |
| Icons | lucide-react |
| Frontend Testing | Vitest, Testing Library |
| Backend | NestJS |
| API | REST |
| Real-Time Communication | Socket.IO |
| Live Microphone Transport | WebRTC |
| Host Browser Audio Mixing | Web Audio API, with AudioWorklet for custom processing when needed |
| Database | PostgreSQL |
| ORM | Prisma |
| Background Jobs | Redis Streams (consumer groups) with an outbox-style reconciler |
| Message Broker / Cache | Redis |
| Audio Worker | Rust |
| Async Runtime | Tokio |
| Audio Processing | FFmpeg |
| Audio Decoding | Symphonia |
| Vocal Separation | Demucs (Python subprocess) |
| Lyrics Provider | LRCLIB |
| Infrastructure | Docker, Docker Compose |
| File Storage | Local storage / S3-compatible storage |

## Architecture

The application is built as a modular system with a clean/hexagonal NestJS backend. The API's domain and application logic are isolated from HTTP, persistence, queues, storage, real-time transports, and external providers. The frontend and Rust audio worker remain separate applications.

The architecture separates two audio paths:

- **Offline audio processing:** the Rust worker uses FFmpeg and a Demucs Python subprocess to generate instrumental and vocal tracks.
- **Live microphone audio:** guest browser microphones use WebRTC to stream to the host browser, where the Web Audio API mixes them with the instrumental and optional host microphone input for physical playback.

The tree below describes the current project structure.

```text
karaoke/
├── web/
│   ├── client/                 # React + Vite player (minimal MVP)
│   └── api/                    # NestJS API and the YouTube acquisition worker
│       ├── src/
│       │   ├── app/             # Domain entities, use cases, and ports
│       │   └── infra/           # HTTP, Prisma, queues, storage, providers, realtime
│       └── README.md            # Backend architecture and conventions
│
├── workers/
│   └── audio/                   # Rust audio worker (single crate)
│       ├── src/main.rs          # Stream consumer, FFmpeg, separation engine, storage
│       ├── src/protocol.rs      # Versioned job/status contracts and callback rules
│       └── Cargo.toml
│
├── packages/
│   ├── contracts/               # Versioned JSON Schemas + fixtures for API <-> workers
│   └── database/                # Prisma schema and migrations
│
├── infra/
│   └── compose.yaml             # Local service orchestration (Postgres, Redis, API, workers, client)
│
├── scripts/
│   └── smoke-karaoke.sh         # Core flow end-to-end check (song, party, guest, delete)
│
└── README.md
```

### Backend Architecture

The API follows clean/hexagonal architecture within a modular monolith. Application use cases own orchestration and business rules; domain entities hold core invariants; infrastructure adapters implement application ports.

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
               Prisma / Redis Streams / storage / provider adapters
```

- **Domain and application (`web/api/src/app`):** Entities, value objects, use cases, and ports/contracts for repositories, storage, queues, and external providers. These should not depend on NestJS, Prisma, Redis, or transport-specific types.
- **Infrastructure (`web/api/src/infra`):** NestJS HTTP controllers and DTOs, Socket.IO gateways, Prisma repositories and mappers, Redis Streams queue adapters, storage adapters, and the LRCLIB and YouTube clients.
- **Composition root:** Nest modules wire application ports to concrete adapters. Controllers, gateways, and queue handlers stay thin and call use cases rather than implementing business rules themselves.
- **Testing:** Domain rules and use cases are tested independently using plain unit tests and in-memory/fake ports; infrastructure and end-to-end behavior are tested at their boundaries.

Backend feature areas are Auth/Users, Songs, Parties/Participants, Queue, Playback, Audio, and Lyrics. Their concrete use cases and adapters are described in [`web/api/README.md`](web/api/README.md). Socket.IO is a delivery adapter for real-time updates, not a separate place for party or playback business logic.

## Frontend Application

The React frontend is planned around the collaborative party experience and follows a Spotify-inspired dark interface. The initial visual foundation should provide a polished, responsive shell before additional backend features are connected.

### Visual Direction

- Near-black backgrounds with elevated charcoal panels.
- Green primary actions and small, status-based accent colors.
- Rounded song, party, and participant cards with restrained gradients.
- Clear typography and strong information hierarchy.
- Generous spacing on desktop and touch-friendly controls on mobile.
- Skeletons, processing indicators, empty states, and visible connection status.

### Desktop Layout

- A fixed left sidebar provides party, library, search, and settings navigation.
- The main workspace displays the active party, queue, and song search.
- A right sidebar presents participants and now-playing details.
- A persistent bottom player provides host playback controls and track progress.
- Host-only queue actions appear beside reorderable queue items.

### Mobile Layout

- A compact top bar shows the active party and room state.
- Bottom navigation provides access to Party, Queue, Search, and Library.
- Queue items use swipe-friendly, touch-sized cards.
- The karaoke player can expand to a full-screen lyric view.
- Guest controls remain limited to joining, adding songs, removing their own requests, and viewing party state.

### Primary Screens

- Party lobby with room code, QR join link, participant list, and host controls.
- Collaborative queue with singer associations, upcoming songs, and host reordering.
- Song search and upload experience backed by the personal library.
- Guest join flow that does not require an account.
- Full-screen karaoke playback with synchronized lyric highlighting.
- Host playback controls for play, pause, seek, skip, reorder, and remove.

### Frontend State

- REST endpoints own parties, songs, uploads, queues, lyrics, and other persistent resources.
- TanStack Query owns server state, cache invalidation, loading states, and mutations.
- Zustand owns transient local state such as UI panels, local playback position, and active views.
- Socket.IO owns real-time delivery for participant, queue, and playback events.
- Playback events include timestamps and positions so clients can reconstruct playback after reconnecting.
- Participant, queue, and playback snapshots should restore state after reconnection.

### Frontend Structure

```text
web/client/
├── src/
│   ├── app/                    # Routing and application composition
│   ├── components/
│   │   ├── layout/             # Sidebar, header, mobile navigation, player
│   │   ├── party/              # Lobby, join, room code, participants
│   │   ├── queue/              # Queue items and host actions
│   │   ├── player/             # Playback and synchronized lyrics
│   │   ├── search/             # Song discovery and upload
│   │   └── ui/                 # shadcn/ui and shared primitives
│   ├── features/               # Feature-level API and business integration
│   ├── hooks/                  # Shared React hooks
│   ├── stores/                 # Zustand stores
│   ├── services/               # REST and Socket.IO clients
│   └── types/                  # Frontend and shared contracts
```

### Suggested Frontend Libraries

- `@dnd-kit/sortable` for accessible host-controlled queue ordering, if browser drag-and-drop is insufficient.
- `react-hook-form` and `zod` for forms and upload/search validation.
- `qrcode.react` for room join QR codes.
- `lucide-react` for consistent interface icons.
- `socket.io-client` for real-time party state.
- Vitest and Testing Library for component and interaction tests.

### Frontend Implementation Sequence

1. Create the responsive application shell and desktop/mobile navigation.
2. Add the party lobby, join flow, room code, and QR joining experience.
3. Build the queue and participant panels.
4. Add song search and upload flows.
5. Connect Socket.IO and restore state after reconnects.
6. Build the persistent bottom player and host controls.
7. Add the full-screen synchronized lyric experience.
8. Add processing, upload, authorization, and error states.
9. Refine responsive behavior, accessibility, and end-to-end party flows.

## Audio Processing Architecture

Audio processing is handled by an independent Rust worker. Computationally intensive operations are delegated to specialized tools, with Demucs running as an isolated Python subprocess.

Rust is responsible for the processing lifecycle, job orchestration, file management, audio conversion, and communication with external processes.

Python is exclusively used to execute the original Demucs implementation and its PyTorch-based inference pipeline.

### Audio Processing Pipeline

```text
Audio Upload
     |
     v
NestJS API
     |
     v
Queue adapter + versioned job contract
     |
     v
Redis Streams (karaoke:audio:jobs:v1, consumer group karaoke-audio-workers)
     |
     v
Rust Audio Worker
     |
     +-----------------------+
     |                       |
     v                       v
FFmpeg                  Job Management
     |
     v
Audio Normalization
     |
     v
Demucs Python Subprocess
     |
     v
Source Separation
     |
     +-----------------------+
     |                       |
     v                       v
  Vocals                Instrumental
     |                       |
     v                       v
 Optional Storage       Karaoke Playback
```

The API and Rust worker communicate through an explicit, versioned job and status contract (`packages/contracts`). Jobs travel over a Redis Stream consumer group; status comes back over authenticated HTTP callbacks whose `errorCode` tells the worker whether to acknowledge, report or retry. The API keeps an outbox marker per job and a reconciler re-dispatches jobs that never reached Redis and fails (then retries) jobs whose worker stopped sending heartbeats. The worker does not depend on NestJS internals.

### Rust Worker Responsibilities

- Consume and execute audio processing jobs.
- Manage job lifecycle and processing status.
- Validate uploaded audio files.
- Coordinate FFmpeg operations.
- Normalize audio formats and sample rates.
- Execute and monitor Demucs subprocesses.
- Handle subprocess errors and timeouts.
- Manage temporary files and processing directories.
- Store and register processed audio assets.
- Implement retry and failure handling.

### Demucs Integration

Demucs is executed as an external Python process using its original implementation.

Example execution:

```bash
python -m demucs --two-stems=vocals input.wav
```

The Rust worker manages the subprocess using Rust's process APIs and monitors its exit status and output files.

This approach preserves Demucs's existing PyTorch implementation without requiring a rewrite or model conversion.

The separation engine should be abstracted behind a Rust interface to allow alternative implementations in the future.

Example abstraction:

```rust
#[async_trait::async_trait]
pub trait VocalSeparator: Send + Sync {
    async fn separate(
        &self,
        input: &str,
        output: &str,
    ) -> anyhow::Result<SeparatedAudio>;
}
```

The initial implementation will be `DemucsProcessSeparator`.

Future implementations may include ONNX Runtime or other inference engines without changing the rest of the audio processing pipeline.

## Lyrics Architecture

Lyrics are retrieved through external providers, initially using LRCLIB.

The application supports LRC timestamps for line-by-line synchronization.

Lyrics data and synchronization corrections are stored separately to preserve the original provider response.

```text
Lyrics Provider
      |
      v
Original Lyrics
      |
      v
Synchronization
      |
      v
Lyrics Version
      |
      v
Karaoke Player
```

A lyrics version contains synchronized lines with timestamps.

Future implementations may support word-level synchronization for more precise karaoke highlighting.

## Real-Time Microphone Architecture

Guest smartphones act as wireless microphones while the host PC remains the audio output and mixing authority.

```text
Guest phone microphone
        |
        v
 getUserMedia() + mobile browser
        |
        v
 WebRTC peer connection
        |
        v
 Host browser
        |
        +--> WebRTC incoming stream
        |
        +--> Individual gain/mute/audio processing chain
        |
        v
 Web Audio API mixer
        |       Host microphone (optional)
        +------- Instrumental track
        |
        v
 Host PC speakers / TV / sound system
```

Each guest establishes a direct guest-to-host WebRTC connection. The browser requests explicit microphone permission and should expose enable, disable, mute, and unmute controls along with permission, device, and connection status.

The host browser receives each participant's stream, creates an independent Web Audio API processing chain, and mixes the streams with the instrumental track and optional host microphone. Independent volume controls and participant-level mute controls should be available. AudioWorklet can be considered for custom processing where a gain stage or built-in browser processing is insufficient.

### Audio Quality and Limitations

- Microphone capture requires HTTPS and explicit browser permission.
- Mobile browsers can suspend capture when the app is backgrounded or the device is locked.
- Browser echo cancellation, noise suppression, and automatic gain control should be enabled where supported.
- Headphones are recommended to reduce acoustic feedback from room speakers.
- Network conditions can introduce latency and differences between participant streams; the host mixer should handle these as independent sources.
- The initial implementation targets a reasonable number of simultaneous participants rather than unlimited WebRTC connections.
- STUN is needed for typical peer discovery, and TURN infrastructure may be needed when direct peer-to-peer connectivity is blocked or constrained by firewalls and NAT. Both are planned operational dependencies for reliable coverage across network environments.

A media server such as LiveKit or mediasoup may be considered for future scale or more sophisticated topologies, but it is not required for the initial host-browser mixer.

## Real-Time Communication

Socket.IO is used to synchronize party state and coordinate WebRTC signaling between the host and connected guests.

The host device acts as the authoritative playback source.

The backend broadcasts events such as:

- `party:participant-joined`
- `party:participant-left`
- `queue:song-added`
- `queue:song-removed`
- `queue:updated`
- `playback:started`
- `playback:paused`
- `playback:seeked`
- `playback:completed`

For wireless microphones, Socket.IO is used exclusively for signaling and connection coordination. It carries WebRTC SDP offers/answers and ICE candidates, participant microphone state, and room coordination; raw microphone audio must not be transmitted over Socket.IO.

WebRTC transports guest microphone audio directly to the host peer. The host browser performs final mixing and does not route live microphone media through the NestJS API, Redis, or Rust worker.

Playback events should contain timestamps and position information to allow clients to reconstruct the current playback state.

## Initial Data Model

| Entity | Responsibility |
|---|---|
| User | Registered users and host accounts |
| Party | Karaoke sessions and room configuration |
| Participant | Users and guests participating in a party |
| Song | Song metadata and source information |
| QueueItem | Songs requested within a party |
| AudioAsset | Original and processed audio files |
| ProcessingJob | Audio processing status and execution history |
| Lyrics | Original lyrics retrieved from providers |
| LyricsVersion | User-corrected lyrics and synchronization data |

## Development Roadmap

The roadmap is ordered around delivering the complete karaoke experience early: first make one uploaded song playable with an instrumental and lyrics, then make that experience collaborative, and finally harden it for self-hosted use. Each phase should end with its stated end-to-end outcome working before the next phase expands the product.

### Phase 0 — Foundation and Contracts
- [x] Initialize the monorepo layout for `web/client`, `web/api`, `workers/audio`, and shared packages.
- [x] Configure the React frontend and NestJS API using the documented clean/hexagonal boundaries.
- [x] Initialize the Rust workspace and establish how it is built and run locally.
- [x] Set up PostgreSQL, Prisma migrations, Redis, environment configuration, and local Docker Compose services.
- [x] Define and version the API-to-worker job and status contract; verify the Rust worker can use the selected queue protocol or agree on a compatible transport.
- [x] Establish focused unit, adapter, and end-to-end test conventions for the applications and their integration boundaries.

**Milestone:** A developer can start the required services locally, run the API and worker, and verify the agreed job contract with a test job.

### Phase 1 — Single-Song Karaoke Flow
- [x] Search video metadata through the YouTube Data API and normalize title, channel, duration, thumbnail, video ID, and source URL.
- [x] Keep discovery separate from media acquisition. Require an explicit permission attestation and an allowlisted YouTube channel ID before acquisition; never accept arbitrary URLs or playlists.
- [x] Acquire permitted YouTube audio asynchronously with `yt-dlp`, pipe it through FFmpeg to bounded FLAC output, persist it, and track acquisition status. Keep user audio upload as an alternate permitted source.
- [x] Persist songs, acquired/uploaded audio assets, lyrics, processing jobs, retries, and worker status callbacks.
- [x] Retrieve LRCLIB lyrics and parse synchronized LRC lines.
- [x] Implement the Rust audio worker and its Redis Streams consumer for offline processing.
- [x] Validate/decode and normalize acquired or uploaded audio with FFmpeg in the Rust worker.
- [x] Implement the vocal-separation abstraction and Demucs subprocess integration.
- [x] Generate and store instrumental and isolated vocal tracks in attempt-scoped storage paths.
- [x] Reuse completed processed assets for equivalent content rather than enqueueing duplicate work.
- [x] Build the basic player for instrumental playback with synchronized lyric highlighting.
- [x] Verify the complete acquisition/upload → Rust processing → asset storage → playback flow end to end (`scripts/smoke-karaoke.sh`, run against a clean Docker install with Demucs).

**Progress:** The API, YouTube acquisition worker, and Rust FFmpeg/Demucs worker image are implemented. A synthetic permitted WAV was uploaded, processed, and verified with instrumental/vocal assets. Live YouTube acquisition and frontend playback remain unverified/incomplete. Only acquire content you are authorized to download and process and where the platform's terms permit the method.

### Phase 2 — Collaborative Party MVP
- [x] Implement party creation, lifecycle, unique room codes, and QR-code join links (API returns `joinUrl`; the client renders the QR code).
- [x] Support guest access without accounts and identify participants within a party.
- [ ] Display participants and their queued songs (API snapshot and events done; frontend pending).
- [x] Build queue actions: add, remove own requests, host reorder/remove/skip, singer associations, and duplicate or per-participant limits.
- [x] Integrate Socket.IO for participant, queue, and playback updates.
- [x] Implement host playback controls and authoritative playback state.
- [x] Handle client reconnects by restoring current party, queue, and playback state.
- [ ] Test the host-and-guest flow across multiple clients (API e2e with HTTP + Socket.IO clients passes; multi-device frontend test pending).

**Milestone:** A host and guests on separate devices can join a party, manage the shared queue, and stay synchronized while a song plays.

**Progress:** The backend for this phase is implemented: host accounts, parties with room codes and join URLs, guest participant tokens, the collaborative queue, host-authoritative playback state, and the `/parties` Socket.IO namespace with snapshots on reconnect. See [`web/api/README.md`](web/api/README.md#phase-2-implemented-collaborative-party-api). The frontend screens are still to be built.

### Phase 3 — Wireless Microphones
- [x] Implement HTTPS guest microphone capture with `getUserMedia()` and explicit permission requests.
- [x] Add enable/disable, mute/unmute, permission, device, and connection status controls for mobile browsers.
- [x] Establish direct guest-to-host WebRTC peer connections using Socket.IO for signaling only.
- [x] Exchange SDP offers/answers and ICE candidates through the party signaling channel.
- [ ] Configure and test STUN, with TURN fallback for restricted networks. *(Configurable STUN/TURN with time-limited coturn credentials and an optional `turn` compose profile are in place; not yet tested on a restricted network.)*
- [x] Receive guest streams in the host browser and create independent Web Audio API processing chains.
- [x] Mix the instrumental, guest microphones, and optional host microphone into host PC output.
- [x] Add independent participant volume, mute, and host-side microphone management controls.
- [x] Handle disconnections, reconnects, failed ICE negotiation, and mobile background/lock limitations.
- [ ] Test echo, latency, mobile browser behavior, and multiple simultaneous guest microphones across different devices and networks. *(Needs real phones; see the checklist in `web/client/README.md`.)*

**Milestone:** A host and multiple guests on separate smartphones can join a party, enable their microphones, and have their voices mixed live with the instrumental through the host PC speakers. Raw audio is carried by WebRTC rather than Socket.IO, and the offline Rust/FFmpeg/Demucs pipeline remains unchanged.

### Phase 4 — Reliability and Self-Hosted Release
- [x] Enforce host/guest authorization and validate all API and real-time actions against party membership and role.
- [x] Harden uploads with file-size/type limits, safe storage paths, and clear failure responses.
- [x] Make job dispatch and processing resilient to retries, duplicate delivery, worker restarts, and unavailable dependencies.
- [x] Add health checks, useful structured logs, and operational visibility for API and worker failures.
- [x] Configure storage paths and retention/cleanup for originals, temporary files, and processed assets.
- [x] Document configuration, startup, upgrades, backups, and recovery for a self-hosted deployment.
- [x] Verify a clean local deployment with Docker Compose and run end-to-end tests for the core karaoke flow.

**Milestone:** A fresh self-hosted installation can run the complete host/guest karaoke flow and recover predictably from common service or job failures.

**Progress:** Done; the operator guide is [`docs/self-hosting.md`](docs/self-hosting.md). Guest tokens reach only their own party's queued songs; sign-up closes after the first (owner) account and sign-in is rate-limited. Hosts can delete songs (with their files) from the new library list, and a storage sweep removes files no song or running job uses. `/health/workers` reports whether the workers are listening, and the app warns when a song waits for a stopped worker. A clean Compose install (separate project, CPU only) passed `scripts/smoke-karaoke.sh` and recovered from a stopped worker, a worker restart mid-job, and an emptied Redis; the last two exposed gaps that are now fixed (lost queue entries are re-sent; workers recreate a missing consumer group).

### Phase 5 — Lyrics Editor
- [x] Build the lyrics synchronization interface and audio timeline.
- [x] Allow users to select lyric lines and adjust timestamps using playback position.
- [x] Add keyboard shortcuts and real-time synchronization preview.
- [x] Save corrected lyrics as separate versions while preserving the original provider data.
- [x] Implement version history, revert, and undo/redo behavior.

**Milestone:** A user can correct lyric timing, preview the result, save a version, and restore an earlier version without losing the original lyrics.

**Progress:** Done. From a song's page, **Fix the timing line by line** opens the editor: tap Enter in time with the singing to time each line (pasted plain lyrics included), drag lines on a zoomed timeline, nudge them by 0.1 s, or type a time, with a live preview and undo/redo. Saving creates a new version; every earlier one, including the LRCLIB original with its provider data, can be restored. Picking other lyrics or a transcript also creates a version, so no choice is lost. Verified with unit and e2e tests and a scripted browser session on a separate test install.

### Phase 6 — Advanced Features
- [ ] Community-contributed lyrics corrections.
- [ ] Word-level lyrics synchronization.
- [ ] Adjustable vocal volume.
- [ ] Pitch and key adjustment.
- [ ] Karaoke scoring.
- [ ] Party leaderboards.
- [ ] Singing history and statistics.
- [ ] Multilingual lyrics and translations.

## Future Considerations

### Music Integrations

External music services may be integrated for song discovery and metadata retrieval.

YouTube Data API is used for discovery and metadata only. The optional YouTube acquisition worker is restricted to video IDs whose channel IDs are configured by the self-host owner, and it requires an explicit permission attestation. For private, non-commercial use on your own server, the owner can turn the channel allowlist off with `YOUTUBE_ALLOW_ANY_CHANNEL=true`; the per-song attestation stays, and responsibility for what is downloaded is the owner's (yt-dlp is a downloader, not a license, and downloading may breach the platform's terms). This technical allowlist is not a legal determination: only acquire content the operator is authorized to download/process and when the platform's terms permit that method. Do not fetch arbitrary streaming-platform audio or redistribute acquired content.

### Audio Processing Scalability

Vocal separation can be computationally expensive. The Rust worker should remain independent of the main API, allowing future deployment on dedicated machines with GPU acceleration.

Demucs and its Python dependencies should be isolated in a dedicated runtime environment. This avoids coupling the Rust workspace to Python package management.

### Storage

Original uploads, instrumental tracks, and isolated vocals should be stored independently.

A storage abstraction should support both local development and S3-compatible storage in future deployments.

## Project Goals

The primary goals of the project are:

- Build a collaborative, self-hosted karaoke experience.
- Support guests' smartphones as wireless microphones and mix live audio with the instrumental at the host PC.
- Explore real-time communication and distributed application architecture.
- Develop a Rust-based audio processing pipeline.
- Integrate AI-based audio source separation through Demucs.
- Implement synchronized lyrics and manual correction tools.
- Develop an extensible architecture for external music and lyrics providers.
- Provide a responsive experience for both hosts and guests.

---

**Project Status:** In Development  
**Deployment Target:** Self-hosted  
**Initial Audio Source:** User-uploaded files  
**Audio Processing:** Rust + FFmpeg + Demucs (Python subprocess)  
**Initial Lyrics Synchronization:** LRC, line-by-line  
