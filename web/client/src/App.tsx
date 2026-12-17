import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClient, ApiError, type Lyrics, type Session, type Song } from './api';
import { KaraokeView } from './KaraokeView';
import { LyricsPicker, useLyricsOffset } from './LyricsPicker';
import { SongSearch } from './SongSearch';
import { GuestPartyPage } from './party/GuestParty';
import { HostPartyPage } from './party/HostParty';
import { withoutDeleted } from './stored-lists';

const SESSION_KEY = 'karaoke.session';
const RECENT_KEY = 'karaoke.recentSongs';

function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    return session && new Date(session.expiresAt) > new Date() ? session : null;
  } catch {
    return null;
  }
}

function loadRecent(): Array<{ id: string; title: string }> {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as Array<{ id: string; title: string }>;
  } catch {
    return [];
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
  const [recent, setRecent] = useState(loadRecent);
  const api = useMemo(() => new ApiClient(session?.accessToken ?? null), [session]);

  const signIn = (next: Session) => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    setSession(next);
  };
  const signOut = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
  }, []);
  const open = useCallback(
    (song: { id: string; title: string }) => {
      setRecent((current) => {
        const next = [song, ...current.filter((item) => item.id !== song.id)].slice(0, 20);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        return next;
      });
      navigate(`/?song=${song.id}`);
    },
    [navigate],
  );

  // Forget recent songs that were deleted on the server.
  const signedIn = session !== null;
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    const stored = loadRecent();
    void withoutDeleted(stored, (song) => api.song(song.id)).then((kept) => {
      if (cancelled || kept.length === stored.length) return;
      localStorage.setItem(RECENT_KEY, JSON.stringify(kept));
      setRecent(kept);
    });
    return () => {
      cancelled = true;
    };
  }, [api, signedIn]);

  const joinMatch = /^\/join\/([A-Za-z0-9]{4,12})\/?$/.exec(url.pathname);
  const partyMatch = /^\/party\/([0-9a-f-]{36})\/?$/.exec(url.pathname);
  const songId = url.searchParams.get('song');

  let page;
  if (joinMatch) page = <GuestPartyPage roomCode={joinMatch[1]} />;
  else if (!session) page = <AuthPanel api={api} onSession={signIn} />;
  else if (partyMatch)
    page = <HostPartyPage key={partyMatch[1]} userApi={api} partyId={partyMatch[1]} onUnauthorized={signOut} />;
  else if (songId) page = <Player key={songId} api={api} songId={songId} onUnauthorized={signOut} />;
  else
    page = (
      <>
        <Parties api={api} onOpen={(id) => navigate(`/party/${id}`)} />
        <Library api={api} recent={recent} onOpen={open} />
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
      <form onSubmit={submit} className="stack">
        <label>
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        {mode === 'register' && (
          <label>
            Display name
            <input name="displayName" required maxLength={80} />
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
      <button className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? 'Need an account? Register' : 'Have an account? Sign in'}
      </button>
    </main>
  );
}

function Library({
  api,
  recent,
  onOpen,
}: {
  api: ApiClient;
  recent: Array<{ id: string; title: string }>;
  onOpen: (song: { id: string; title: string }) => void;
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
      onOpen({ id: song.id, title: song.title });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  function openById(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = String(new FormData(event.currentTarget).get('songId')).trim();
    if (id) onOpen({ id, title: id });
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
      <section>
        <h2>Open a song</h2>
        <form onSubmit={openById} className="row">
          <input name="songId" placeholder="Song ID" aria-label="Song ID" />
          <button type="submit">Open</button>
        </form>
        {recent.length > 0 && (
          <ul className="recent">
            {recent.map((song) => (
              <li key={song.id}>
                <button className="link" onClick={() => onOpen(song)}>{song.title}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function Player({
  api,
  songId,
  onUnauthorized,
}: {
  api: ApiClient;
  songId: string;
  onUnauthorized: () => void;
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
