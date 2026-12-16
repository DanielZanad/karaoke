# Karaoke

A self-hosted karaoke platform that allows users to create collaborative singing sessions, search for songs, manage a shared queue, process audio to remove vocals, and display synchronized lyrics.

## Overview

Karaoke is a web-based application designed to provide a collaborative karaoke experience. Users can create a party, generate a QR code for others to join, and allow participants to search for songs and add them to a shared queue.

The application processes uploaded audio files to separate vocals from instrumentals, retrieves synchronized lyrics, and provides tools to manually correct lyric timing when automatic synchronization is inaccurate.

The host controls playback and party management, while guests interact through a mobile-friendly interface without requiring an account.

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
| Database | PostgreSQL |
| ORM | Prisma |
| Background Jobs | BullMQ |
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

The repository is being organized around the existing `web/api` location. The tree below describes the intended project structure; several components, including the frontend and audio worker, are planned rather than implemented yet.

```text
karaoke/
├── web/
│   ├── client/                 # Planned React frontend
│   └── api/                    # NestJS API (current starter)
│       ├── src/
│       │   ├── app/             # Domain entities, use cases, and ports
│       │   └── infra/           # HTTP, Prisma, queues, storage, providers, realtime
│       └── README.md            # Backend architecture and conventions
│
├── workers/
│   └── audio/                   # Planned Rust audio processing workspace
│       ├── crates/
│       │   ├── worker/          # Job orchestration
│       │   ├── audio-core/      # Audio processing abstractions
│       │   ├── audio-decoder/   # Audio decoding
│       │   ├── audio-converter/ # Format conversion
│       │   ├── vocal-separation/# Separation interface
│       │   ├── demucs/          # Demucs subprocess integration
│       │   └── storage/         # Processed asset management
│       └── Cargo.toml
│
├── packages/
│   ├── shared/                  # Shared TypeScript contracts/types where useful
│   └── database/                # Prisma schema and migrations
│
├── infrastructure/
│   └── compose.yaml             # Planned local service orchestration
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
               Prisma / BullMQ / storage / provider adapters
```

- **Domain and application (`web/api/src/app`):** Entities, value objects, use cases, and ports/contracts for repositories, storage, queues, and external providers. These should not depend on NestJS, Prisma, Redis, or transport-specific types.
- **Infrastructure (`web/api/src/infra`):** NestJS HTTP controllers and DTOs, Socket.IO gateways, Prisma repositories and mappers, BullMQ integration, storage adapters, and the LRCLIB client.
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
Redis / BullMQ or an agreed worker transport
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

The API and Rust worker communicate through an explicit, versioned job and status contract. BullMQ is the planned API-side queue integration; before implementation, confirm that the Rust worker can consume the chosen queue protocol or select a compatible transport. The worker must not depend on NestJS internals.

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

## Real-Time Communication

Socket.IO is used to synchronize party state between the host and connected guests.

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
- [ ] Initialize the monorepo layout for `web/client`, `web/api`, `workers/audio`, and shared packages.
- [ ] Configure the React frontend and NestJS API using the documented clean/hexagonal boundaries.
- [ ] Initialize the Rust workspace and establish how it is built and run locally.
- [ ] Set up PostgreSQL, Prisma migrations, Redis, environment configuration, and local Docker Compose services.
- [ ] Define and version the API-to-worker job and status contract; verify the Rust worker can use the selected queue protocol or agree on a compatible transport.
- [ ] Establish focused unit, adapter, and end-to-end test conventions for the applications and their integration boundaries.

**Milestone:** A developer can start the required services locally, run the API and worker, and verify the agreed job contract with a test job.

### Phase 1 — Single-Song Karaoke Flow
- [ ] Implement song metadata and a personal library for user-uploaded audio.
- [ ] Add upload validation, original-file storage, and processing-job status in the API.
- [ ] Implement Rust job consumption, lifecycle handling, temporary-file management, and failure reporting.
- [ ] Integrate FFmpeg for audio validation and normalization.
- [ ] Implement the vocal-separation abstraction and Demucs subprocess integration.
- [ ] Generate and store the instrumental and isolated vocal tracks; avoid redundant processing through caching.
- [ ] Integrate LRCLIB lookup and implement LRC parsing and line synchronization.
- [ ] Build the basic player for instrumental playback with synchronized lyric highlighting.
- [ ] Verify the API, queue transport, worker, storage, and frontend together with an end-to-end test.

**Milestone:** A user can upload an audio file they are permitted to use, see processing status, and play the resulting instrumental with synchronized lyrics on one device.

### Phase 2 — Collaborative Party MVP
- [ ] Implement party creation, lifecycle, unique room codes, and QR-code join links.
- [ ] Support guest access without accounts and identify participants within a party.
- [ ] Display participants and their queued songs.
- [ ] Build queue actions: add, remove own requests, host reorder/remove/skip, singer associations, and duplicate or per-participant limits.
- [ ] Integrate Socket.IO for participant, queue, and playback updates.
- [ ] Implement host playback controls and authoritative playback state.
- [ ] Handle client reconnects by restoring current party, queue, and playback state.
- [ ] Test the host-and-guest flow across multiple clients.

**Milestone:** A host and guests on separate devices can join a party, manage the shared queue, and stay synchronized while a song plays.

### Phase 3 — Reliability and Self-Hosted Release
- [ ] Enforce host/guest authorization and validate all API and real-time actions against party membership and role.
- [ ] Harden uploads with file-size/type limits, safe storage paths, and clear failure responses.
- [ ] Make job dispatch and processing resilient to retries, duplicate delivery, worker restarts, and unavailable dependencies.
- [ ] Add health checks, useful structured logs, and operational visibility for API and worker failures.
- [ ] Configure storage paths and retention/cleanup for originals, temporary files, and processed assets.
- [ ] Document configuration, startup, upgrades, backups, and recovery for a self-hosted deployment.
- [ ] Verify a clean local deployment with Docker Compose and run end-to-end tests for the core karaoke flow.

**Milestone:** A fresh self-hosted installation can run the complete host/guest karaoke flow and recover predictably from common service or job failures.

### Phase 4 — Lyrics Editor
- [ ] Build the lyrics synchronization interface and audio timeline.
- [ ] Allow users to select lyric lines and adjust timestamps using playback position.
- [ ] Add keyboard shortcuts and real-time synchronization preview.
- [ ] Save corrected lyrics as separate versions while preserving the original provider data.
- [ ] Implement version history, revert, and undo/redo behavior.

**Milestone:** A user can correct lyric timing, preview the result, save a version, and restore an earlier version without losing the original lyrics.

### Phase 5 — Advanced Features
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

YouTube and Spotify can be considered as metadata and discovery providers, subject to their respective developer policies.

Audio playback, downloading, and vocal separation must rely on sources that explicitly permit those operations. Streaming platform audio should not be extracted or redistributed.

### Audio Processing Scalability

Vocal separation can be computationally expensive. The Rust worker should remain independent of the main API, allowing future deployment on dedicated machines with GPU acceleration.

Demucs and its Python dependencies should be isolated in a dedicated runtime environment. This avoids coupling the Rust workspace to Python package management.

### Storage

Original uploads, instrumental tracks, and isolated vocals should be stored independently.

A storage abstraction should support both local development and S3-compatible storage in future deployments.

## Project Goals

The primary goals of the project are:

- Build a collaborative, self-hosted karaoke experience.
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
