# Karaoke web client

Vite + React + TypeScript client, routed with `react-router`. Signed-in pages share the app shell
(`src/shell`): the sidebar (pages, your parties, the live session, the account menu; an icon rail
below 1360 px) and the **Playback Bar**, which shows the open party's song on every page.

- **Sign in** (any page while signed out): sign in, or create the host account on a fresh install.
- **Library** (`/`): every song on the server with its status, filters, sorting and deletion, and a
  card to upload an audio file you own.
- **Search** (`/search?q=<words>`): search YouTube and add a result; the server downloads its audio
  and removes the vocals while the page shows the progress. Only results from channels in the
  server's `YOUTUBE_ALLOWED_CHANNEL_IDS` can be added. Next to the results: the song being prepared
  and the party's next songs. Both pages are in `src/library`.
- **Song** (`/songs/<id>`): the preparing steps, or what failed and what to do about it; then the
  player. It has the synchronized lyrics with a timing shift, the lyrics versions (LRCLIB and the
  vocals transcript), and the deck: VU meters, a waveform to seek in, and faders for the guide vocal
  (the original voice, downloaded only when its fader is raised) and the master. **Test my mic** plays
  this computer's microphone over the song, processed as in the party; the party's mixer keeps the
  microphone and volume chosen there (`src/rtc/hostMic.ts`). **Full screen** (the
  button or F; Esc leaves) enlarges the lyrics and moves the cover and details to the right. The code
  is in `src/song`. Old `/?song=<id>` links redirect here.
- **Lyrics editor** (`/songs/<id>/lyrics`): time lines by tapping along, dragging them on the timeline,
  nudging, or typing a time, with a live preview. Saving makes a new version; earlier ones can be
  opened or restored. The shortcuts are listed on the page. The code is in `src/editor`.
- **Parties** (`/parties`): the host's parties (open and closed), starting one with its rules, copying
  the join link, and closing a party.
- **Host party** (`/party/<id>`), on the PC connected to the speakers. The code is in `src/stage`:
  - the header: the join card (click it for a large QR code), closing the party, and its rules;
  - the stage: the singer, the lyrics (with their timing and versions behind the song card) and the
    playback controls;
  - a card per guest microphone (state, level, latency, volume, mute), and the **Mixer**: music, guide
    vocal, voices, master, and this PC's own microphone;
  - the queue: drag or use the arrows to reorder, remove with a few seconds to undo, play a song now,
    and add one for anybody from the library or YouTube.

  The connection, mixer and music live in `party/PartyContext.tsx`, so they keep running while the
  host visits other pages.
- **TV stage** (`/party/<id>/stage`): the singer, large lyrics, the join code and who is next, in full
  screen. Space plays and pauses, F toggles full screen, Esc goes back.
- **Guest** (`/join` and `/join/<code>`), on phones. The code is in `src/guest`:
  - joining with the code (typed, from the link, or scanned with the camera) and a name;
  - allowing the microphone, with the steps to unblock it when the browser refuses;
  - the microphone: mute, level, latency, the guest's song and the line to sing, who is next, and a
    warning with **Retry** when the connection drops. The menu at the top chooses another microphone
    or turns it off;
  - picking songs from the host's library, within the party's limit;
  - the end of the party.

  The scanner uses the browser's own QR reader, or `jsqr` (loaded only then) where there is none.

```bash
cp .env.example .env   # VITE_API_URL=/api (same-origin proxy), API_PROXY_TARGET
npm install
npm run dev            # https://localhost:5173 and https://<LAN IP>:5173 (self-signed)
npm test               # lyric timing, player, library and search, song page, lyrics editor, party stage and queue, guest screens, shell wording, socket URLs, design-system helpers
npm run build
```

`npm run dev` proxies `/api` (REST and Socket.IO) to `API_PROXY_TARGET`, so a phone only needs to
reach the dev server. The party QR code uses the address you opened the page with; `localhost` is
replaced by this machine's LAN IP, which the dev server publishes at `/lan.json`. The API accepts
local-network origins when `CLIENT_ORIGIN` is empty, so nothing needs configuring per network.

## Design system

The redesign (roadmap Phase 6 in the root `CLAUDE.md`) builds on `src/ui`, the components of
`docs/design.pen`:

- **Tokens:** `src/ui/tokens.css` holds the design's variables as CSS custom properties (`--bg`,
  `--green`, `--radius-md`…) and the type scale (`.k-display`, `.k-title`… `.k-readout`).
- **Base styles:** `src/ui/base.css` has the few element rules every screen starts from, in a `base`
  cascade layer so any component rule wins.
- **Fonts:** Hanken Grotesk and Space Mono are bundled from `@fontsource` (no font CDN: parties
  often run without internet).
- **Icons:** `lucide-react`.
- **Components:** `Button`, `IconButton`, `PlayButton`, `TextField`, `SearchField`, `Toggle`,
  `CodeField`, `Chip`, `NavItem`, `StatusBadge`, `LevelMeter`, `Avatar`, `Artwork`,
  `VideoThumbnail`, `Slider`, `Dialog`, `Skeleton`, `ErrorBanner` and `PageProblem`, each with its
  own stylesheet. Their pure logic is in `src/ui/logic.ts`, with tests.
- **Gallery:** in development, `/dev/ui` shows every component and state next to the matching
  export from the design file (`src/dev/design/*.webp`). The gallery is left out of production
  builds.

Patterns every page follows:

- **Loading:** `Loading` wraps the skeletons and says what is loading to screen readers.
- **Problems:** `ErrorBanner` when part of a page fails, `PageProblem` when all of it does, with "Try
  again" when that can help. A page that throws shows `shell/CrashScreen.tsx`.
- **Titles:** `usePageTitle` names the browser tab and announces the page change.
- **Leaving with unsaved changes:** `editor/useLeaveGuard.ts` also holds the browser's Back button. It
  needs react-router's data router, which `App.tsx` creates with a single route around `<Routes>`.
- **Quiet text:** `--text-3` is the darkest colour that still reads at 4.5:1 on every surface. Don't
  dim text below it.

## How the microphones work

- Phones only allow microphone capture on HTTPS. Accept the self-signed certificate warning once,
  or use a trusted certificate (for example from `mkcert`).
- Each guest opens one WebRTC connection straight to the host's mixer tab. Socket.IO carries only
  the offer/answer/ICE messages, never audio.
- The host must tap **Start party audio**, because browsers only start audio after a user
  gesture. Only one tab per party can be the mixer; opening another and pressing the button moves
  the role (and the guests) to it.
- `src/rtc/guest-microphone.ts` tells the guest as soon as the connection drops, and reconnects on
  its own: it retries with backoff when ICE fails or
  stays disconnected, renegotiates after a socket reconnect or a mixer change, and reacquires the
  mic after the phone wakes. It also keeps the screen awake with the Wake Lock API where
  supported.
- `src/rtc/party-mixer.ts` builds the Web Audio graph. Each guest stream is also attached to a
  muted `<audio>` element, which Chrome needs before it will route remote WebRTC audio into Web
  Audio.

## Real-device test checklist

None of this can be automated; run it with the PC and at least two phones on the same Wi-Fi:

1. The host opens the party, taps **Start party audio** and plays a song through the PC speakers.
2. Each phone scans the QR code, accepts the certificate, joins and taps **Turn on my mic**.
   The host shows each guest as **live** with a moving level meter.
3. Sing on two phones at once: both voices are heard over the music, and the per-guest volume,
   mute and the Voices fader (under **Mixer**) each work.
4. Echo: hold a phone near the speakers and listen for feedback. Lower the Voices fader or move the
   phone away. Wired or Bluetooth speakers placed away from the singers help most.
5. Latency: clap into the phone and compare with the speakers. Usually under ~150 ms on a good
   LAN.
6. Lock a phone for 30 s, then unlock: the mic recovers by itself, or the page says why.
7. Turn the phone's Wi-Fi off and on: it reconnects. Reload the host tab and start the audio
   again: the guests reconnect and host mutes still apply.
8. On a song page, press **Test my mic**, play the song and sing: your voice is heard over it, without
   whistling or a distracting delay. Try it with speakers and with headphones.
9. On `/join`, tap **Scan QR code instead** and scan the code on the TV, on an iPhone too.
10. Repeat on iOS Safari and Android Chrome, and from mobile data with TURN configured.
