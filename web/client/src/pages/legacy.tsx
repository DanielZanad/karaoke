/**
 * The library and song pages from before the redesign, kept as they were
 * inside the new shell. Stage 6.3 replaces the library, 6.4 the song page.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, type ApiClient, type Lyrics, type Song } from '../api';
import { useOwnedPlayer } from '../audio/usePlayer';
import { KaraokeView } from '../KaraokeView';
import { LyricsPicker, useLyricsOffset } from '../LyricsPicker';
import { SongSearch } from '../SongSearch';
import { useWorkerWarning } from '../workers';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

export function LibraryPage({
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

export function SongPage({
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
  const player = useOwnedPlayer(audioUrl);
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
        <KaraokeView player={player} lyrics={lyrics} lyricsError={lyricsError} onOffsetChange={changeOffset} />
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
