import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClient, ApiError, type Lyrics, type Session, type Song } from './api';
import { KaraokeView } from './KaraokeView';
import { LyricsEditorPage } from './LyricsEditor';
import { LyricsPicker, useLyricsOffset } from './LyricsPicker';
import { SongSearch } from './SongSearch';
import { GuestPartyPage } from './party/GuestParty';
import { HostPartyPage } from './party/HostParty';
import { withoutDeleted } from './stored-lists';
import { useWorkerWarning } from './workers';

// The design-system gallery (`/dev/ui`) exists only in development: in production
// `import.meta.env.DEV` is false, so the import below is dropped from the bundle.
const UiGallery = import.meta.env.DEV ? lazy(() => import('./dev/UiGallery')) : null;

const SESSION_KEY = 'karaoke.session';
// Songs opened in this browser, from before the server library list existed.
const LEGACY_RECENT_KEY = 'karaoke.recentSongs';

function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    return session && new Date(session.expiresAt) > new Date() ? session : null;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

const PARTIES_KEY = 'karaoke.hostParties';

function loadParties(): Array<{ id: string; name: string; roomCode: string }> {
  try {
    return JSON.parse(localStorage.getItem(PARTIES_KEY) ?? '[]') as Array<{ id: string; name: string; roomCode: string }>;
  } catch {
    return [];
  }
}

/** Minimal history-based routing: `/`, `/?song=<id>`, `/party/<id>` (host), `/join/<code>` (guest). */
function useLocation(): [URL, (to: string) => void] {
  const [href, setHref] = useState(() => location.href);
  useEffect(() => {
    const onPop = () => setHref(location.href);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to: string) => {
    history.pushState(null, '', to);
    setHref(location.href);
  }, []);
  return [new URL(href), navigate];
}

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [url, navigate] = useLocation();
  const api = useMemo(() => new ApiClient(session?.accessToken ?? null), [session]);

  const signIn = (next: Session) => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    setSession(next);
  };
  const signOut = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
  }, []);
  const open = useCallback((song: { id: string }) => navigate(`/?song=${song.id}`), [navigate]);
  useEffect(() => localStorage.removeItem(LEGACY_RECENT_KEY), []);

  if (UiGallery && url.pathname === '/dev/ui')
    return (
      <Suspense fallback={null}>
        <UiGallery />
      </Suspense>
    );

  const joinMatch = /^\/join\/([A-Za-z0-9]{4,12})\/?$/.exec(url.pathname);
  const partyMatch = /^\/party\/([0-9a-f-]{36})\/?$/.exec(url.pathname);
  const songId = url.searchParams.get('song');
  const editing = url.searchParams.get('edit') === 'lyrics';

  let page;
  if (joinMatch) page = <GuestPartyPage roomCode={joinMatch[1]} />;
  else if (!session) page = <AuthPanel api={api} onSession={signIn} />;
  else if (partyMatch)
    page = <HostPartyPage key={partyMatch[1]} userApi={api} partyId={partyMatch[1]} onUnauthorized={signOut} />;
  else if (songId && editing)
    page = (
      <LyricsEditorPage
        key={songId}
        api={api}
        songId={songId}
        onUnauthorized={signOut}
        onClose={() => navigate(`/?song=${songId}`)}
      />
    );
  else if (songId)
    page = (
      <Player
        key={songId}
        api={api}
        songId={songId}
        onUnauthorized={signOut}
        onDeleted={() => navigate('/')}
        onEditLyrics={() => navigate(`/?song=${songId}&edit=lyrics`)}
      />
    );
  else
    page = (
      <>
        <Parties api={api} onOpen={(id) => navigate(`/party/${id}`)} />
        <Library api={api} onOpen={open} onUnauthorized={signOut} />
      </>
    );

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => navigate('/')}>
          Karaoke
        </button>
        {session && !joinMatch && (
          <span className="who">
            {session.user.displayName}
            <button className="link" onClick={signOut}>Sign out</button>
          </span>
        )}
      </header>
      {page}
    </div>
  );
}

function Parties({ api, onOpen }: { api: ApiClient; onOpen: (partyId: string) => void }) {
  const [parties, setParties] = useState(loadParties);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Forget parties that were deleted on the server, with their host tokens.
  useEffect(() => {
    let cancelled = false;
    const stored = loadParties();
    void withoutDeleted(stored, (party) => api.previewParty(party.roomCode)).then((kept) => {
      if (cancelled || kept.length === stored.length) return;
      for (const party of stored)
        if (!kept.includes(party)) localStorage.removeItem(`karaoke.host.${party.id}`);
      localStorage.setItem(PARTIES_KEY, JSON.stringify(kept));
      setParties(kept);
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const name = String(new FormData(event.currentTarget).get('name')).trim() || 'Karaoke night';
      const created = await api.createParty(name);
      localStorage.setItem(`karaoke.host.${created.party.id}`, created.participantToken);
      const next = [
        { id: created.party.id, name: created.party.name, roomCode: created.party.roomCode },
        ...parties,
      ].slice(0, 10);
      localStorage.setItem(PARTIES_KEY, JSON.stringify(next));
      setParties(next);
      onOpen(created.party.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="panel">
      <section>
        <h1>Host a party</h1>
        <p className="muted">
          Open the party on the computer connected to the speakers. Guests join from their phones and sing
          through them as wireless microphones.
        </p>
        <form onSubmit={create} className="row">
          <input name="name" placeholder="Party name" aria-label="Party name" maxLength={80} />
          <button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Start a party'}</button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
        {parties.length > 0 && (
          <ul className="recent">
            {parties.map((party) => (
              <li key={party.id}>
                <button className="link" onClick={() => onOpen(party.id)}>
                  {party.name} ({party.roomCode})
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function AuthPanel({ api, onSession }: { api: ApiClient; onSession: (session: Session) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Unknown until the API answers; sign-in works either way.
  const [registration, setRegistration] = useState<{ open: boolean; firstAccount: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    api.registration().then(
      (state) => {
        if (!active) return;
        setRegistration(state);
        // A fresh install has no account yet: start with creating it.
        if (state.firstAccount) setMode('register');
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [api]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const email = String(form.get('email'));
      const password = String(form.get('password'));
      onSession(
        mode === 'login'
          ? await api.login(email, password)
          : await api.register(email, String(form.get('displayName')), password),
      );
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="panel narrow">
      <h1>{mode === 'login' ? 'Sign in' : 'Create a host account'}</h1>
      {mode === 'register' && registration?.firstAccount && (
        <p className="muted">First start: this account will own this karaoke server. Other accounts can be created only if the server allows it.</p>
      )}
      <form onSubmit={submit} className="stack">
        <label>
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        {mode === 'register' && (
          <label>
            Display name
            <input name="displayName" required maxLength={40} />
          </label>
        )}
        <label>
          Password
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Register'}</button>
      </form>
      {(mode === 'register' || registration?.open !== false) && (
        <button className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Need an account? Register' : 'Have an account? Sign in'}
        </button>
      )}
    </main>
  );
}

function Library({
  api,
  onOpen,
  onUnauthorized,
}: {
  api: ApiClient;
  onOpen: (song: { id: string }) => void;
  onUnauthorized: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set('permissionConfirmed', form.get('permissionConfirmed') ? 'true' : 'false');
    setBusy(true);
    setError(null);
    try {
      const { song } = await api.upload(form);
      onOpen({ id: song.id });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }


  return (
    <main className="panel">
      <section>
        <h1>Add a song</h1>
        <p className="muted">
          Search by name and pick a result. The server downloads its audio and removes the vocals,
          leaving an instrumental to sing over.
        </p>
        <SongSearch api={api} onPick={onOpen} autoFocus />
      </section>
      <details className="upload">
        <summary>Or upload an audio file</summary>
        <p className="muted">
          Upload audio you own or are licensed to use. It is separated into an instrumental and a
          vocal track on your server.
        </p>
        <form onSubmit={upload} className="stack">
          <label>
            Audio file (WAV, FLAC, OGG, MP3, M4A)
            <input name="audio" type="file" accept="audio/*" required />
          </label>
          <div className="row">
            <label>
              Title
              <input name="title" required maxLength={500} />
            </label>
            <label>
              Artist
              <input name="artist" maxLength={500} />
            </label>
          </div>
          <label className="check">
            <input name="permissionConfirmed" type="checkbox" required />
            I have the right to upload and process this audio.
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</button>
        </form>
      </details>
      <SongLibrary api={api} onOpen={onOpen} onUnauthorized={onUnauthorized} />
    </main>
  );
}

const PLAYBACK_LABEL: Record<Song['playback'], string> = {
  READY: 'Ready',
  SUCCEEDED: 'Ready',
  DOWNLOADING: 'Downloading',
  QUEUED: 'Waiting to process',
  RUNNING: 'Removing vocals',
  FAILED: 'Failed',
  NO_AUDIO: 'No audio',
};

/** Every song on the server, with a delete action that also frees its files. */
function SongLibrary({
  api,
  onOpen,
  onUnauthorized,
}: {
  api: ApiClient;
  onOpen: (song: { id: string }) => void;
  onUnauthorized: () => void;
}) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSongs((await api.songs()).songs);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else setError(errorText(caught));
    }
  }, [api, onUnauthorized]);

  // Refresh while something is still downloading or processing.
  const busy = songs?.some((song) => !['READY', 'SUCCEEDED', 'FAILED', 'NO_AUDIO'].includes(song.playback));
  useEffect(() => {
    void load();
    if (!busy) return;
    const timer = window.setInterval(() => void load(), 5_000);
    return () => window.clearInterval(timer);
  }, [load, busy]);

  const workerWarning = useWorkerWarning(api, songs?.map((song) => song.playback) ?? []);

  async function remove(song: Song) {
    if (!window.confirm(`Delete "${song.title}" and its audio files? This cannot be undone.`)) return;
    setDeleting(song.id);
    try {
      await api.deleteSong(song.id);
      setSongs((current) => current?.filter((item) => item.id !== song.id) ?? null);
      setError(null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setDeleting(null);
    }
  }

  return (
    <section>
      <h2>Song library</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {workerWarning && <p className="warn-text" role="status">{workerWarning}</p>}
      {songs === null && !error && <p className="muted">Loading…</p>}
      {songs?.length === 0 && <p className="muted">No songs yet. Search above to add one.</p>}
      {songs && songs.length > 0 && (
        <ul className="library">
          {songs.map((song) => (
            <li key={song.id}>
              <button className="link" onClick={() => onOpen(song)}>
                {song.title}
              </button>
              {song.artist && <span className="muted"> · {song.artist}</span>}
              <span className={`badge ${song.playback === 'FAILED' ? 'warn' : PLAYBACK_LABEL[song.playback] === 'Ready' ? 'ok' : ''}`}>{PLAYBACK_LABEL[song.playback]}</span>
              <button className="link danger" disabled={deleting === song.id} onClick={() => void remove(song)}>
                {deleting === song.id ? 'Deleting…' : 'Delete'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Player({
  api,
  songId,
  onUnauthorized,
  onDeleted,
  onEditLyrics,
}: {
  api: ApiClient;
  songId: string;
  onUnauthorized: () => void;
  onDeleted: () => void;
  onEditLyrics: () => void;
}) {
  const [song, setSong] = useState<Song | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const changeOffset = useLyricsOffset(api, songId, setLyrics, setError);
  // Bumped after a retry so polling resumes.
  const [attempt, setAttempt] = useState(0);

  const handle = useCallback(
    (caught: unknown, set: (message: string) => void) => {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else set(errorText(caught));
    },
    [onUnauthorized],
  );

  // Poll the song until its instrumental is playable or processing failed.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await api.song(songId);
        if (cancelled) return;
        setSong(next);
        setError(null);
        if (next.playback !== 'READY' && next.playback !== 'FAILED')
          timer = window.setTimeout(load, 3_000);
      } catch (caught) {
        if (!cancelled) handle(caught, setError);
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, songId, handle, attempt]);

  const ready = song?.playback === 'READY';
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    api.assetUrl(songId, 'instrumental').then(
      (url) => !cancelled && setAudioUrl(url),
      (caught: unknown) => !cancelled && handle(caught, setError),
    );
    api.lyrics(songId).then(
      (next) => !cancelled && setLyrics(next),
      (caught: unknown) => !cancelled && handle(caught, setLyricsError),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, ready, handle]);

  async function retry() {
    const job = song?.processingJobs[0];
    const acquisition = song?.acquisition;
    try {
      if (job) await api.retry(job.id);
      else if (acquisition) await api.retryAcquisition(acquisition.id);
      else return;
      setAttempt((count) => count + 1);
    } catch (caught) {
      handle(caught, setError);
    }
  }

  const workerWarning = useWorkerWarning(api, song ? [song.playback] : []);

  async function remove() {
    if (!song || !window.confirm(`Delete "${song.title}" and its audio files? This cannot be undone.`)) return;
    try {
      await api.deleteSong(song.id);
      onDeleted();
    } catch (caught) {
      handle(caught, setError);
    }
  }

  if (error && !song) return <main className="panel"><p className="error" role="alert">{error}</p></main>;
  if (!song) return <main className="panel"><p className="muted">Loading…</p></main>;

  // Before processing starts, a YouTube song is still downloading.
  const job = song.processingJobs[0] ?? song.acquisition ?? undefined;
  return (
    <main className="player">
      <div className="song-head">
        {song.thumbnailUrl && <img src={song.thumbnailUrl} alt="" className="thumb" />}
        <div>
          <h1>{song.title}</h1>
          {song.artist && <p className="muted">{song.artist}</p>}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {workerWarning && <p className="warn-text" role="status">{workerWarning}</p>}
      {!ready && (
        <ProcessingState
          playback={song.playback}
          progress={job?.progress ?? 0}
          errorMessage={job?.errorMessage ?? null}
          canRetry={song.playback === 'FAILED' && !!job && job.status === 'FAILED' && job.attempt < job.maxAttempts}
          onRetry={retry}
        />
      )}
      <LyricsPicker
        api={api}
        songId={songId}
        onSelected={(next) => {
          setLyrics(next);
          setLyricsError(null);
        }}
      />
      {ready && audioUrl && (
        <KaraokeView audioUrl={audioUrl} lyrics={lyrics} lyricsError={lyricsError} onOffsetChange={changeOffset} />
      )}
      {ready && !audioUrl && !error && <p className="muted">Preparing audio…</p>}
      {ready && (
        <p className="muted small">
          Lines off by a little?{' '}
          <button className="link" onClick={onEditLyrics}>
            Fix the timing line by line
          </button>{' '}
          (saved as a new version; earlier versions can be restored).
        </p>
      )}
      <p>
        <button className="link danger" onClick={() => void remove()}>
          Delete this song
        </button>
      </p>
    </main>
  );
}

function ProcessingState(props: {
  playback: Song['playback'];
  progress: number;
  errorMessage: string | null;
  canRetry: boolean;
  onRetry: () => void;
}) {
  if (props.playback === 'FAILED')
    return (
      <div className="state failed">
        <p>Preparing the song failed{props.errorMessage ? `: ${props.errorMessage}` : '.'}</p>
        {props.canRetry && <button onClick={props.onRetry}>Try again</button>}
      </div>
    );
  if (props.playback === 'NO_AUDIO')
    return <div className="state"><p>This song has no audio yet.</p></div>;
  if (props.playback === 'DOWNLOADING')
    return (
      <div className="state">
        <p>Downloading the audio… {props.progress > 0 && `${props.progress}%`}</p>
        <progress max={100} value={props.progress} />
        <p className="muted small">Then the vocals are removed; this page updates by itself.</p>
      </div>
    );
  return (
    <div className="state">
      <p>
        {props.playback === 'QUEUED' ? 'Waiting for the audio worker…' : 'Separating vocals…'}{' '}
        {props.progress > 0 && `${props.progress}%`}
      </p>
      <progress max={100} value={props.progress} />
      <p className="muted small">Vocal separation can take several minutes on a CPU.</p>
    </div>
  );
}
