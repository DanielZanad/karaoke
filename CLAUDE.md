# CLAUDE.md

Development guide for people and coding agents working on Karaoke. What the project is and how to run it is in [`README.md`](README.md). This file covers how work is done, where the roadmap stands, and what comes next.

## Product goal

The core flow comes first: **search a YouTube song → download → remove the vocals → play with synchronized lyrics → create a party → guests sing through their phone microphones**. A feature that doesn't serve this flow waits.

## Workflow

The MVP (roadmap phases 0–5) was built on the `mvp` branch. From now on:

- **One feature per branch**, created from an up-to-date `main`, named `feature/<short-name>` (for example `feature/redesign-shell`). Fixes use `fix/<short-name>`.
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
- **Logic:** keep it in plain, tested modules (such as `lyrics.ts`, `editor/editor.ts`, `party/joinUrl.ts`). Components should mostly render.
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

### Phase 6 — Redesign (done)

Rebuild the client from the Pencil design in [`docs/design.pen`](docs/design.pen) without losing anything that works today. The design is the source of truth for the look. The behavior stays as it is unless this plan says otherwise.

**Design direction** (from the design's Foundations page):
- **Look:** dark warm-black surfaces, with one green accent kept for what is live, selected or actionable.
- **Controls:** translucent, brightening on interaction; glow only on interaction.
- **Type:** a monospace voice for times, levels and machine status.

**Design tokens:**

| Group | Tokens |
|---|---|
| Surfaces | `$bg` #101210, `$bg-2` #181C19, `$surface` #202720, `$surface-2` #29312A, `$border` #303A32, `$border-strong` #45524A |
| Accent | `$green` #1ED760, `$green-2` #16A34A, `$green-muted` #86C99A, `$green-a14`, `$green-a40`, `$muted-a10` |
| Text and signal | `$text` #F5F7F5, `$text-2` #A1AAA3, `$text-3` #869087, `$white-a08`, `$amber` #F2B544, `$red` #FF6B5E |
| Type | Hanken Grotesk (UI): display 48/700, title 28/700, heading 18/600, body 15/400, caption 13/500. Space Mono: micro 10, readout 28. |
| Shape | radius 6/8/12/16; spacing on a 4 px base (4–48); elevation flat, raised, glow |

#### Page inventory

The app has **6 screens on 5 routes**. The design has **4 screens**, plus the app shell and a component library.

| # | Screen (route) | Used by | In the design? | Not covered by the design yet |
|---|---|---|---|---|
| 1 | Sign in / create the first account (`/`, signed out) | host | No | Whole screen |
| 2 | Home: song search, upload, song library, parties (`/`) | host | **Music Library**: search results with add states, a "preparing" card with steps, up next, recently sung | Upload form, the full library list with delete, creating a party, empty library |
| 3 | Song player (`/?song=<id>`) | host | **Song Player**: header with status badges, lyrics panel, "Choose lyrics" panel, timing shift controls, deck (VU meters, waveform, transport, faders) | Processing and failed states, the Whisper transcription option, delete song, the link to the editor |
| 4 | Lyrics editor (`/?song=<id>&edit=lyrics`) | host | No; only its parts exist (Lyrics Line, Lyrics Version) | Whole screen |
| 5 | Host party stage (`/party/<id>`) | host, on the PC | **Party Host Stage**: session header with join card and QR code, stage with the current singer and lyrics, microphone cards, queue with reorder, remove and undo | Close party, host microphone and master faders, full-screen stage for the TV ("Open stage", expand) |
| 6 | Guest join and microphone (`/join/<code>`) | guests, on phones | **Guest Microphone**, 4 states: join with a code, allow the microphone, live, muted with a weak connection | Errors (party closed, join failed, microphone blocked); guests adding songs (the API allows it; no screen offers it today) |

**Shared pieces** that every desktop screen uses (designed in Shell Components):
- **Sidebar:** Library, Search, Now Playing, Parties and Queue, plus "Your parties", the live session card and the user.
- **Playback Bar:** persistent across pages.
- **Modal dialog:** replaces `window.confirm`.
- **Mobile status bar:** design reference only.

The sidebar adds entries that aren't screens today:
- Search, Now Playing and Queue can open existing screens or panels.
- **Parties** needs a party list screen, which today is a section of the home page.

Stage 6.0 designed every gap in the last column; see *Design coverage* below.

#### Design decisions (confirmed in stage 6.0)

The design shows things the app doesn't do yet. Each is either built in this phase (**in**), left out of the UI for now (**out**), or replaced with what exists (**swap**). The owner confirmed these in stage 6.0, and the design was changed to match.

| Design feature | Recommendation |
|---|---|
| Partial-line highlight inside the current lyric line | **Out.** Keep the ▶ arrow and underline on the whole line. Line timings are approximate, so a sweep inside the line misleads; this was decided earlier. |
| "Recently sung" (play history) | **Swap** for "Recently added" from the song library. History belongs to a later phase. |
| Search filter chips (official, lyric, karaoke versions, under 10 min) | **In**, as client-side filters on the results: title keywords and duration. |
| "Preparing" card with download, vocals and lyrics steps | **In**, from acquisition, processing and lyrics status. ETA and GPU model only if the worker reports them. |
| Persistent Playback Bar on every page | **In**, but only for the open party's current song. Single-song preview stays on the player page. |
| Guide vocal slider (vocals mixed back in) | **In**: the vocals track is already stored; mix it in the host's Web Audio graph. |
| VU meters, spectrum and waveform | **In** for the meters and spectrum (Web Audio analysers). The waveform is optional (computed from the audio in the browser). |
| Microphone latency ("38 ms") | **In**, from WebRTC `getStats()` round-trip time. |
| Phone model and network on mic cards ("iPhone 15 · Wi-Fi") | **Out.** Browsers don't expose this reliably; show the name and connection state instead. |
| Audio output picker ("Living room TV") | **Out** for now. `setSinkId` works in Chromium only. |
| Queue drag-and-drop | **In**, keeping the up/down buttons for keyboard users. |
| Remove from queue with "Undo" | **In**: delay the delete for a few seconds on the client. |
| "Pause party" | **Swap.** Pause and resume stay in the stage's transport; the header button becomes "Close party", which asks first in a dialog. The "…" menu holds the party's rules (duplicates, songs per guest). |
| Scheduled parties ("Sat 20:00") | **Out.** Parties have no schedule; show open or closed. |
| Guest code boxes and "Scan QR code instead" | **In**, with a new `/join` route without a code. |
| Album artwork | **In**: YouTube thumbnails, and a generated gradient for uploads (like the design's placeholders). |

#### Technical choices (decided in stage 6.0)
- **Styling:** plain CSS, with the design tokens as CSS custom properties (`--bg`, `--green`, `--radius-md`, …) in one `tokens.css`, and one stylesheet per component. No build changes; the client stays without Tailwind.
- **Fonts:** self-hosted through `@fontsource-variable/hanken-grotesk` and `@fontsource/space-mono`, bundled by Vite. Parties often run on a LAN without internet, so no font CDN.
- **Icons:** `lucide-react`; the design uses Lucide icon names throughout.
- **Routing:** `react-router` v7 in declarative mode (`BrowserRouter`), since the shell adds about ten routes with parameters: `/`, `/search`, `/songs/:id`, `/songs/:id/lyrics`, `/parties`, `/party/:id`, `/party/:id/stage`, `/join`, `/join/:code`. The old `?song=<id>` and `?song=<id>&edit=lyrics` links redirect to the new ones.
- **State:** fetching stays in plain hooks. One React context holds the open party (Playback Bar, sidebar counts, live session card). No Zustand or TanStack Query unless a later stage shows a clear need.

#### Design coverage (stage 6.0)

Pages in `docs/design.pen`, and the screens on each:

| Page | Screens |
|---|---|
| Design System | Foundations, Controls, Music Components, Shell Components |
| Sign In | Sign In (wrong password), Create Host Account (first start) |
| Music Library | Music Library (search), Song Library (list with status filters, delete on hover, upload with progress, worker-offline banner) |
| Song Player | Song Player (with "Edit timing" and the transcript option in "Choose lyrics"), Preparing (steps), Failed (try again, delete, worker status) |
| Lyrics Editor | Lyrics Editor (transport and speed, whole-song and zoomed timelines with out-of-order lines in red, lines, preview, save as a new version, versions, keys) |
| Parties | Party list (open and closed) with the create-party form and its rules |
| Party Host Stage | Party Host Stage (with the Mixer button), Full screen for the TV (1920 × 1080), Close party dialog, Mixer popover (music, guide vocal, voices, master, the PC's microphone), 1280 px with the sidebar collapsed to a rail |
| Guest Microphone | 8 phones: join, allow the mic, live, muted with a weak connection, wrong code, party ended, microphone blocked, add a song |

Existing screens were changed to match the decisions:
- the current lyric line is whole, with ▶ and an underline;
- "Recently added" replaces "Recently sung";
- sidebar parties show LIVE or CLOSED, not dates;
- mic cards show when the guest joined, not the phone model;
- the audio output picker is gone.

**Backend needs found while designing.** Each is small and gets its own tests:
- `GET /parties`: the host's parties, open and closed (added in stage 6.2; the client no longer remembers parties in `localStorage`).
- A guest-readable list of the library's ready songs for one party, so guests can add a song (stage 6.7). Guests can already add a song by ID.
- Nothing for preparing and failure: acquisition, processing, retry and `/health/workers` already return what those screens show. The worker reports no progress percentage, so the vocals step shows the elapsed time.

#### Stages

Each stage is its own branch (`feature/redesign-<stage>`), merged into `main` with the app fully working. Screens not redesigned yet keep the old look until their stage. A stage that needs a screen the design doesn't have starts by designing it in Pencil.

| Stage | Branch | Work |
|---|---|---|
| 6.0 Plan and design gaps ✅ | `feature/redesign-plan` | Confirm the decisions above, then add the missing screens to `docs/design.pen`: sign-in, lyrics editor, party list and create party, song processing and failure, upload, full-screen stage, guest errors, and the host layout on narrow screens. |
| 6.1 Foundations ✅ | `feature/redesign-foundations` | Tokens as CSS variables, self-hosted fonts and icons. The base components: Button (tones and states), Icon Button, Play Button, Input, Search Field, Toggle, Code Cell, Nav Item, Status Badge, Level Meter, Avatar, Artwork, Slider and Dialog. A development-only page shows them all next to the Pencil export. |
| 6.2 Shell and sign-in ✅ | `feature/redesign-shell` | Sidebar (navigation, your parties, live session card, user menu) and its collapsed rail, the routing for the new pages, the Playback Bar, the sign-in / first-account screen, and the Parties page with `GET /parties`. |
| 6.3 Library and search ✅ | `feature/redesign-library` | The Music Library page: search, filters, results with add → downloading → in library, the preparing card, up next, recently added, the library list with delete, and upload. |
| 6.4 Song player ✅ | `feature/redesign-player` | Header with badges, lyrics panel, "Choose lyrics" panel (LRCLIB and the transcript), timing shift controls, the deck (meters, transport, guide vocal and master faders), and processing and failure states. |
| 6.5 Lyrics editor ✅ | `feature/redesign-editor` | The editor in the new system: timelines, lines, preview, the Lyrics Version list, undo and save. The keyboard shortcuts stay. |
| 6.6 Host party stage ✅ | `feature/redesign-stage` | Session header with join card and QR code, the stage, microphone cards (live, muted, connecting, offline, with latency), the queue (drag, remove with undo, add a song for someone), the mixer, close party, and the full-screen TV stage. |
| 6.7 Guest flow ✅ | `feature/redesign-guest` | `/join` with code boxes, name, microphone permission, live, muted, weak connection with retry, "your next song", adding a song from the library (with its guest route), and the error states (wrong code, party ended, microphone blocked). |
| 6.8 States and polish ✅ | `feature/redesign-polish` | Skeletons, empty states, error banners, dialogs instead of `window.confirm`. Accessibility: focus, keyboard, contrast, reduced motion. Responsive checks, and removal of the old CSS. |

**Progress:**
- **6.0** done on 2026-12-17. The decisions are confirmed, the technical choices are made, and the missing screens are in `docs/design.pen` (see *Design coverage*).
- **6.1** done on 2026-12-17. The tokens, fonts, icons and the 14 base components are in `web/client/src/ui`, with tested logic in `logic.ts`. `/dev/ui` (development only) shows them next to the design exports. The old stylesheet sits in a `legacy` cascade layer: the old screens are pixel-identical to before, and the new components never inherit its element styles. Lucide no longer ships brand icons, so the design's YouTube icon becomes `MonitorPlay`.
- **6.2** done on 2026-12-17.
  - **Routing:** `react-router` routes as planned, with the old `?song=` links redirected.
  - **Shell:** the sidebar (pages, your parties, live session card, account menu) folds into a rail below 1360 px.
  - **New screens:** the sign-in / first-account screen, and the Parties page (start with rules, copy the join link, close in a dialog), backed by the new `GET /parties` with counts.
  - **Playback Bar:** the open party's connection, mixer and instrumental moved into `PartyContext`, playing through one `AudioPlayer` (`src/audio`). The music and guest microphones keep running while the host browses, and the bar controls them.
  - **Old screens:** library, song, editor and host party keep their look inside the shell until their stages. `/party/:id/stage` shows the old party page without the shell (6.6 designs it), and `/join` is a small code form (6.7 designs it).
  - **Left out of the bar:** "previous" (the API has no previous song) and the guide vocal (stage 6.4).
- **6.3** done on 2026-12-18. The code is in `web/client/src/library`; the API did not change.
  - **Library (`/`):** the song list with status filters, sorting, delete in a dialog, the worker-offline banner, and the upload card (drag and drop, names suggested from the file name, upload progress).
  - **Search (`/search?q=…`):** results with filters and live states (add → downloading → separating → in library), the preparing card, up next, and recently added. The address holds the search, and results are cached while the app is open, so going back doesn't spend YouTube quota.
  - **Adding a song stays on the page** instead of opening the song. The permission confirmation, which the design doesn't show, is a dialog for YouTube and a checkbox for uploads.
  - **Shared data:** the shell loads the library once (`useLibrary`) and passes it to the pages through the router's outlet.
  - **Left out:** view counts, year and the verified mark (the API doesn't return them), the GPU name and ETA (the worker doesn't report them), and "over 15 min" (the server's limit is configurable).
- **6.4** done on 2026-12-18. The code is in `web/client/src/song`.
  - **Player (`/songs/:id`):** the header with status badges, the lyrics (click a line to jump to it), the timing shift, and the "Choose lyrics" panel with the LRCLIB versions and the transcript.
  - **Deck:** VU meters, a waveform to seek in, transport, and the guide vocal and master faders. The vocals track (tens of MB) is downloaded only when the guide fader is raised, and is kept within 80 ms of the instrumental.
  - **Full screen** (the button or F, Esc to leave), asked for by the owner: the lyrics fill the window at a size close to the TV stage's, the cover and details move to the right, and the deck stays. Editing controls are hidden. It isn't in `docs/design.pen` yet. Stage 6.6 can reuse `ui/useFullscreen.ts`.
  - **Preparing and failed:** the steps with the elapsed time, the likely cause and what to do, and the worker's status.
  - **API change:** "Try again" now works after the last automatic attempt. The limit of 3 applies only to automatic retries.
  - **Left out:** "On the mic", the microphone mix and "Next song" (they belong to a party, stage 6.6), and the GPU name and ETA (the worker doesn't report them).
- **6.5** done on 2026-12-18. The code is in `web/client/src/editor`; the API did not change.
  - **Timelines:** the whole song, and a 30 s window that follows the playhead (or the selected line while paused). Dragging moves a line by the distance dragged.
  - **Lines:** each row has its time, text and actions, and says which earlier line it is out of order with. Tab stays within the selected line; the arrow keys change lines.
  - **Versions:** save as the next number with a note, open an old version, or restore it.
  - **Unsaved changes:** the header counts them. Leaving through a button or any link in the app now asks in a dialog (the sidebar used to discard them silently). The browser's Back button asks too since 6.8.
  - **Kept, though not in the design:** the choice of what to listen to (full song, instrumental, vocals). Skips stay at 3 s, where the design shows 5 s.
- **6.6** done on 2026-12-18. The code is in `web/client/src/stage`.
  - **Party page (`/party/:id`):** the session header with the join card (a click enlarges the QR code), the stage with the singer, lyrics and transport, the microphone cards, and the queue. The song card opens the lyrics timing and versions. The Playback Bar is hidden here, because the stage has the same controls.
  - **Microphones:** live, muted (by the guest or the host), connecting and offline, with the level and the round-trip time from `getStats()`. A lost phone keeps its card for 10 minutes; guests without a microphone on are listed in one line.
  - **Mixer:** music, guide vocal, voices, master, and the PC's own microphone.
  - **Queue:** reorder by dragging or with the arrows, and play a song now. Removing waits 6 s for Undo; it is sent at once if the host skips, adds a song or leaves the party. Songs are added for up to four singers, from the library or YouTube.
  - **TV stage (`/party/:id/stage`):** full screen, sized from the 1920 × 1080 design. Space plays and pauses, Esc goes back.
  - **API change:** the party snapshot has `songsSung` (songs sung to the end, per singer), for "3rd song tonight".
  - **Fixed on the way:** choosing other lyrics right after a timing nudge saved the shift on the wrong version, also on the song page.
  - **Not in the design, added:** "Start party audio" and "Use this tab as the mixer", the empty stage, and the rules dialog.
  - **Removed:** the old party page, search and lyrics picker. `styles.css` now only serves the guest page.
- **6.7** done on 2026-12-18. The code is in `web/client/src/guest`.
  - **Join (`/join`, `/join/:code`):** the code boxes find the party as soon as the code is complete, the name is remembered, and "Scan QR code instead" reads the TV's code with the camera. The picture stays on the phone. Browsers without a QR reader load `jsqr`, only when scanning.
  - **Microphone:** a screen that explains it before the browser asks, the steps when it is blocked, and "Stay without a mic". Then the big mic button (rings that follow the voice), the level, the latency, the guest's song with the line to sing, and who comes next.
  - **Songs:** guests pick from the host's library, see their place and the approximate wait, and can remove their own requests.
  - **Party ended:** thanks, with the songs sung and the number of guests.
  - **API changes:** `GET /parties/:id/songs` (the songs guests can add, plus those being prepared) and the host's name and the number of guests in the join preview.
  - **Fixed on the way:** when the connection dropped, the phone kept showing the microphone as live for 5 s. It now warns at once and offers Retry.
  - **Not in the design, added:** the settings menu (choose a microphone, turn it off), the "add a song" button, and the dialogs for leaving and for removing a song.
  - **Left out:** the drawn browser prompt (the browser shows its own).
  - **Removed:** the old guest page. `styles.css` now holds only element rules, for 6.8 to remove.
- **Microphone test on the song page**, asked for by the owner, done on 2026-12-18 (`feature/host-mic-test`). Not in `docs/design.pen`.
  - "Test my mic" sits under the player's faders, also in full screen. The host hears their voice over the song through the same processing as the party's mixer, with the level, volume and choice of microphone. Closing the panel keeps the mic on; leaving the song turns it off.
  - The microphone and volume are kept in the browser (`src/rtc/hostMic.ts`), and the party's mixer starts from them.
  - The full screen's exit button moved to the window's top right corner.
- **6.8** done on 2026-12-18. It touches every client folder; the API did not change.
  - **Loading and problems:** skeletons instead of "Loading…", and errors with "Try again" where that can help. An unreachable server and a server fault are said in plain words, and a page that crashes offers to reload.
  - **Dialogs:** copying the join link without clipboard access (plain HTTP) shows the link in a dialog instead of `window.prompt`. The browser's Back button now asks before dropping unsaved lyrics.
  - **Accessibility:** a "Skip to the page" link, a main landmark, a title for every page (also announced), labels that match the visible text, and visible focus on every stop. `$text-3` became #869087, in the design too, because the old grey was below WCAG AA.
  - **Old CSS:** `styles.css` is gone; `ui/base.css` holds the few element rules left.
  - **Not in the design, added:** the skeletons, the error banner and page, the copy dialog and the favicon.
- Phase 6 is complete. The real-device checks are in the open items below.

#### Objectives
- **Every screen in the table above** uses the design's tokens and components. None keeps the old look.
- **No regressions:** search → download → vocals removed → play with lyrics → party → phone microphones works at the end of every stage (`scripts/smoke-karaoke.sh`, plus the party and microphone flow in a browser).
- **Matches the design:** the screenshots match the Pencil exports at 1440 × 1024 (desktop) and 390 × 844 (guest phone). Each stage compares them with a Playwright script.
- **Logic stays tested:** client logic stays in plain modules with Vitest tests; components mostly render.
- **Backend changes stay small** and limited to what a decision above needs, such as microphone latency or the guest join route. Each one has its own tests.
- **Works for everyone:** the host screens work at 1280 px and wider; guest screens work from 360 px. Everything works by keyboard, text meets WCAG AA contrast, and `prefers-reduced-motion` is respected.

**Milestone:** every screen of the app follows `docs/design.pen`, the core flow works unchanged, and a host and guests can run a full party on the new design.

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
