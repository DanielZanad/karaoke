# Self-hosting guide

How to install, run, upgrade, back up and repair a Karaoke server on your own
machine. Everything runs in Docker Compose; the host PC plays the music and
mixes the microphones, and guests use their phones on the same network.

## What runs

| Service | What it does | Keeps data |
| --- | --- | --- |
| `client` | The web app (nginx). HTTP on port 5173 for the host PC, HTTPS on 5443 for phones; proxies `/api` to the API. | Its self-signed certificate (`client_certs` volume, regenerated when missing) |
| `lan-ips` | Publishes this machine's LAN addresses for party links and the certificate. | No |
| `api` | REST + Socket.IO API, job dispatch, storage cleanup. Listens on `127.0.0.1:3000` only. | No |
| `migrate` | Applies database migrations, then exits. Runs before every API start. | No |
| `youtube-acquirer` | Downloads the audio of songs added from YouTube. | No |
| `audio-worker` | Removes vocals (Demucs) and transcribes lyrics (Whisper). | Model caches (`demucs_cache`, `whisper_cache`; downloaded again if lost) |
| `postgres` | Database: accounts, songs, lyrics, parties. | **Yes** (`postgres_data` volume) |
| `redis` | Job queues. | Only in-flight jobs; the API re-sends them if lost |
| `coturn` | Optional TURN relay for restricted networks (`--profile turn`). | No |

Your data is the **database** and the **storage folder** (`storage/` in the
repository by default: original audio, instrumentals, vocals). Back up both.

## Requirements

- Linux with Docker Engine and the Compose plugin (`docker compose version`).
- About 10 GB of disk for images (25 GB with the GPU image), plus about 100 MB
  per song.
- A YouTube Data API key for search (free, from Google Cloud).
- Optional: an NVIDIA GPU (Turing / RTX 20xx or newer) with the NVIDIA
  Container Toolkit. Vocal removal then takes seconds instead of minutes.

## First install

1. Create the configuration from the example:

   ```sh
   cp web/api/.env.example web/api/.env
   ```

2. Fill in `web/api/.env`. Required:

   ```sh
   AUTH_TOKEN_SECRET=$(openssl rand -base64 32)      # signs sign-in tokens
   WORKER_CALLBACK_TOKEN=$(openssl rand -hex 32)     # workers -> API
   REDIS_PASSWORD=$(openssl rand -hex 24)
   YOUTUBE_API_KEY=...                               # for song search
   ```

   Then choose which YouTube channels may be downloaded:
   `YOUTUBE_ALLOWED_CHANNEL_IDS` (comma-separated `UC...` IDs) or, for private
   use on your own server, `YOUTUBE_ALLOW_ANY_CHANNEL=true`. You are
   responsible for having the right to download and process what you add.

   Optional before the first start: `POSTGRES_PASSWORD` (the database only
   listens on this machine; it cannot easily be changed later).
   Leave `PUBLIC_CLIENT_URL` and `CLIENT_ORIGIN` empty: links and CORS then
   follow whatever network the machine is on.

3. Define a shortcut for the compose command used in the rest of this guide
   (drop the `compose.gpu.yaml` part without an NVIDIA GPU):

   ```sh
   alias kc='docker compose --env-file web/api/.env -f infra/compose.yaml -f infra/compose.gpu.yaml --profile app --profile worker'
   ```

4. Build and start everything:

   ```sh
   kc up -d --build
   ```

   The first build downloads PyTorch and takes a while. The first song
   processed downloads the Demucs and Whisper models (a few hundred MB).

5. Open <http://localhost:5173> on the host PC. A fresh install asks you to
   create the host account: it owns the server. Afterwards nobody else can
   sign up unless you set `ALLOW_REGISTRATION=true`.

6. Check it works end to end (about a minute with a GPU, a few on CPU):

   ```sh
   KARAOKE_EMAIL=you@example.com KARAOKE_PASSWORD='...' STORAGE_DIR=storage \
     scripts/smoke-karaoke.sh
   ```

   It processes a generated tone, runs a party with a guest, and deletes what
   it created.

### Phones

Guests scan the party's QR code. It points at `https://<this machine's LAN
IP>:5443`, because phones only allow microphones on HTTPS. The certificate is
self-signed: each phone shows a warning once; accept it to continue. When the
machine moves to another network, the certificate is regenerated for the new
address within about 30 seconds. Add extra names (such as `karaoke.local`) with
`TLS_HOSTS`.

Keep the firewall open for ports 5173 and 5443 (TCP) on the local network. With
no STUN/TURN configured, microphones work when phones and the host PC share a
network; see the `turn` profile in `infra/compose.yaml` for restricted networks.

## Everyday operation

```sh
kc ps                                   # what is running
kc logs -f api audio-worker youtube-acquirer
kc stop                                 # stop everything (data is kept)
kc up -d                                # start again
```

Health endpoints (also reachable through the client at `/api/...`):

| Endpoint | Meaning |
| --- | --- |
| `GET /api/health` | The API process is up. |
| `GET /api/health/ready` | PostgreSQL and Redis are reachable (503 otherwise). Compose uses it. |
| `GET /api/health/workers` | Whether the audio and YouTube workers are listening (`online`), jobs in progress and waiting. The app shows a warning when a song waits for a worker that is down. |

Each finished or failed job attempt is logged by the API with its job, song
and error code, e.g. `Processing job … attempt 1 failed: DEMUCS_FAILED …
(retrying as attempt 2/3)`. Set `LOG_FORMAT=json` for one JSON object per line.

## YouTube cookies

YouTube sometimes refuses downloads with "Sign in to confirm you're not a bot".
It often passes after a while. If it doesn't, give the server the cookies of a
signed-in browser:

1. Open a private window, sign in to YouTube, and export the cookies of
   `youtube.com` in Netscape format (`cookies.txt`), as described in the
   [yt-dlp guide](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies).
   Close the window afterwards, so the session is not changed by the browser.
2. Save the file as `infra/youtube/cookies.txt`. It must be readable by user
   ID 1000. No restart is needed.
3. Press **Try again** on the song.

The file gives access to that Google account: treat it like a password. Git
ignores it. YouTube may restrict an account used for downloads, so prefer a
secondary one. Delete the file to stop using it.

## Storage and cleanup

Files live under the storage folder (`STORAGE_DIR`, default `storage/`):

- `original/` — the source audio of each song (uploads and YouTube downloads).
- `processed/<song>/<job>/attempt-<n>/` — instrumentals, vocals, transcripts.
- `.worker-tmp/` — the audio worker's scratch space, cleaned by the worker.

**Deleting songs.** The song library on the home page lists every song with a
Delete button (also on each song's page). Deleting removes the song, its
lyrics and its files. A song queued or playing in an open party cannot be
deleted until it is removed from the queue or the party is closed.

**Automatic sweep.** Every 6 hours (`STORAGE_SWEEP_INTERVAL_MS`; `0` turns it
off) the API deletes files that no song uses and no queued or running job is
still writing: outputs of failed or retried attempts, and anything left of
deleted songs, then empty folders. Files younger than `STORAGE_SWEEP_GRACE_MS`
(1 hour) are never touched. If the database knows no files at all while the folder is not empty,
the sweep refuses to run and logs a warning: that is almost always a wrong
`STORAGE_DIR` or database, not garbage.

Use **one storage folder per database**. A second install (for example a test
copy) must get its own `STORAGE_DIR`, or its sweep would treat the first
install's files as unused.

## Upgrades

1. Back up (next section).
2. Get the new version: `git pull`.
3. Compare `web/api/.env.example` with your `web/api/.env` for new settings.
4. Rebuild and restart: `kc up -d --build`. The `migrate` service applies
   database migrations before the API starts; if it fails, the API does not
   start and `kc logs migrate` says why.

Songs being processed during the restart are picked up again: workers resume
their unfinished queue entries, and the API re-sends jobs that never reached a
worker, that the queue lost, or that stopped reporting progress.

## Backups

Back up the database first, then the storage folder. Files written in between
are only unused files from the database's point of view, so this order never
produces a database that points at missing audio.

```sh
mkdir -p backups
docker exec karaoke-postgres-1 pg_dump -U karaoke -d karaoke -Fc > backups/karaoke-$(date +%F).dump
tar -czf backups/storage-$(date +%F).tar.gz storage
```

(Use your `POSTGRES_USER` / `POSTGRES_DB` if you changed them.) Redis, the
model caches and the certificate do not need backups.

## Restore

```sh
kc stop api youtube-acquirer audio-worker client
docker exec -i karaoke-postgres-1 pg_restore -U karaoke -d karaoke --clean --if-exists < backups/karaoke-YYYY-MM-DD.dump
rm -rf storage && tar -xzf backups/storage-YYYY-MM-DD.tar.gz
kc up -d
```

Restore the database and the storage folder from the same backup run. Audio
files newer than the database backup are removed by the next sweep (after the
grace period), since no song points to them.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| A song stays on "Waiting to process" or "Downloading" | The app says which worker is not running. `kc ps`; start it with `kc up -d`; read `kc logs audio-worker` or `kc logs youtube-acquirer`. |
| "Preparing the song failed" | Press **Try again** on the song page. The API log line for the job gives the error code. `DEMUCS_FAILED` with an out-of-memory message on a GPU: set `DEMUCS_SEGMENT=5`. |
| "YouTube asked this server to prove it is not a bot" | YouTube distrusts the network for a while. Press **Try again** later, or [add YouTube cookies](#youtube-cookies). |
| YouTube downloads fail for every video | YouTube changes often; update `yt-dlp` (pinned in `web/api/Dockerfile`) and rebuild: `kc up -d --build youtube-acquirer`. |
| Phones cannot enable the microphone | Open the HTTPS address (port 5443) and accept the certificate warning; check the phone is on the same network. |
| The party link shows `localhost` or a wrong address | Open the app via the LAN IP, or set `PUBLIC_CLIENT_URL`. `lan-ips` only sees interfaces on Linux hosts. |
| "Too many attempts" when signing in | More than `AUTH_RATE_LIMIT_PER_MINUTE` attempts from one address; wait a minute. |
| Forgotten host password | There is no reset yet. Set `ALLOW_REGISTRATION=true`, `kc up -d api`, create a new account, then set it back to `false`. Parties of the old account stay with it. |
| The API does not start | `kc logs api`: configuration errors are listed by name (short secrets, malformed numbers). |
| The disk is full | Delete songs in the library. `du -sh storage/*` shows what is large; the sweep frees failed attempts automatically. |
| Lost or emptied Redis | Nothing to do. The workers recreate their queues, waiting songs are sent again within about two minutes, and running ones once they stop reporting (`PROCESSING_STALL_TIMEOUT_MS`, 10 minutes). |

## Security notes

- Only host accounts can search, add, change or delete songs and create
  parties. Guests join with the room code; their session only reaches their
  own party and the songs in its queue. It stops working when they leave or
  are removed, and a closed party accepts no further actions.
- Sign-up closes after the first account (`ALLOW_REGISTRATION`); sign-in and
  sign-up are rate-limited per address.
- PostgreSQL, Redis and the API listen on `127.0.0.1` only; the network sees
  the client's ports (5173, 5443) and, with the `turn` profile, coturn.
- The app is meant for a home or venue network. Do not expose it to the
  internet as is.
