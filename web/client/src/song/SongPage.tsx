import { Captions, FileAudio, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, type ApiClient, type Lyrics, type Song } from '../api';
import { songBadge, songGroup } from '../library/library';
import { useShellLibrary } from '../library/useLibrary';
import { WorkerBanner } from '../library/WorkerBanner';
import { useParty } from '../party/PartyContext';
import { Artwork, Button, Dialog, StatusBadge } from '../ui';
import { useFullscreen } from '../ui/useFullscreen';
import { useLyricsChoices, useLyricsOffset } from '../useLyricsChoices';
import { useWorkersHealth, workerNotice } from '../workers';
import { Deck } from './Deck';
import { LyricsPanel } from './LyricsPanel';
import { headerBadges, queuePlace, songFailure, songKicker, songMeta } from './song';
import { FailedState, PreparingState } from './SongState';
import { useSongDeck } from './useSongDeck';
import { VersionsPanel } from './VersionsPanel';
import './Song.css';

const POLL_MS = 3_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

const BADGE_ICONS = { lyrics: Captions, file: FileAudio };

/** One song: preparing it, or playing it with its lyrics. */
export function SongPage({ api, songId }: { api: ApiClient; songId: string }) {
  const navigate = useNavigate();
  const { onUnauthorized } = useShellLibrary();
  const { open } = useParty();
  const [song, setSong] = useState<Song | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  // Bumped after a retry so polling resumes.
  const [polls, setPolls] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handle = useCallback(
    (caught: unknown, set: (message: string) => void) => {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else set(errorText(caught));
    },
    [onUnauthorized],
  );

  // Poll the song until its instrumental is playable or preparing it failed.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await api.song(songId);
        if (cancelled) return;
        setSong(next);
        setError(null);
        if (songGroup(next.playback) === 'preparing' || next.playback === 'SUCCEEDED') timer = window.setTimeout(load, POLL_MS);
      } catch (caught) {
        if (cancelled) return;
        handle(caught, setError);
        // A lost connection may come back; a missing song will not.
        if (!(caught instanceof ApiError)) timer = window.setTimeout(load, POLL_MS);
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, songId, handle, polls]);

  const ready = song?.playback === 'READY';
  const page = useRef<HTMLDivElement>(null);
  const { active: full, toggle: toggleFull } = useFullscreen(page, ready);
  // Looked up while the song is prepared (the server keeps what it finds), and
  // again when it is ready: its exact length is known by then.
  useEffect(() => {
    let cancelled = false;
    setLyricsError(null);
    api.lyrics(songId).then(
      (next) => !cancelled && setLyrics(next),
      (caught: unknown) => !cancelled && handle(caught, setLyricsError),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, ready, handle]);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    api.assetUrl(songId, 'instrumental').then(
      (url) => !cancelled && setAudioUrl(url),
      (caught: unknown) => !cancelled && handle(caught, setError),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, ready, handle]);

  const deck = useSongDeck(api, songId, audioUrl);
  const changeOffset = useLyricsOffset(api, songId, setLyrics, setError);
  const choices = useLyricsChoices(api, songId, versionsOpen, (next) => {
    setLyrics(next);
    setLyricsError(null);
  });
  const failure = song ? songFailure(song) : null;
  const playbacks = song ? [song.playback] : [];
  const workers = useWorkersHealth(api, playbacks, failure !== null);
  const notice = workerNotice(workers, playbacks);

  async function retry() {
    if (!failure?.retry) return;
    setRetrying(true);
    try {
      if (failure.retry.type === 'processing') await api.retry(failure.retry.jobId);
      else await api.retryAcquisition(failure.retry.jobId);
      setPolls((count) => count + 1);
    } catch (caught) {
      handle(caught, setError);
    } finally {
      setRetrying(false);
    }
  }

  async function confirmDelete() {
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteSong(songId);
      navigate('/');
    } catch (caught) {
      handle(caught, setDeleteError);
      setDeleteBusy(false);
    }
  }

  if (!song)
    return (
      <div className="k-page k-song">
        <div className="k-song__body">
          {error ? (
            <>
              <p className="k-song__error" role="alert">{error}</p>
              <p><Button onClick={() => navigate('/')}>Back to the library</Button></p>
            </>
          ) : (
            <p className="k-song__muted">Loading the song…</p>
          )}
        </div>
      </div>
    );

  const lyricsFailed = lyricsError !== null;
  const place = open?.snapshot && !open.error ? queuePlace(open.snapshot.queue, songId) : null;
  return (
    <div className="k-page k-song" ref={page} data-full={full || undefined}>
      <div className="k-song__body" data-ready={ready || undefined}>
        <header className="k-song__header">
          <div className="k-sleeve" aria-hidden>
            <span className="k-sleeve__vinyl" />
            <Artwork src={song.thumbnailUrl} seed={song.id} size="var(--cover)" radius={8} className="k-sleeve__cover" />
          </div>
          <div className="k-song__text">
            <p className="k-micro k-song__kicker">{songKicker(song, place)}</p>
            <h1 className="k-song__title" data-long={song.title.length > 28 || undefined} title={song.title}>{song.title}</h1>
            <p className="k-song__meta">{songMeta(song, Date.now())}</p>
            <div className="k-song__badges">
              {headerBadges(song, lyrics, lyricsFailed, songBadge(song.playback, workers)).map((badge) => (
                <StatusBadge key={badge.label} status={badge.status} label={badge.label} icon={badge.icon && BADGE_ICONS[badge.icon]} />
              ))}
            </div>
          </div>
          {!full && (
            <Button tone={failure ? 'danger' : 'ghost'} icon={Trash2} onClick={() => { setDeleteError(null); setDeleting(true); }}>
              Delete song
            </Button>
          )}
        </header>
        {error && <p className="k-song__error" role="alert">{error}</p>}
        {notice && <WorkerBanner notice={notice} />}
        {failure ? (
          <FailedState song={song} lyrics={lyrics} lyricsFailed={lyricsFailed} failure={failure} workers={workers} retrying={retrying} onRetry={() => void retry()} />
        ) : !ready ? (
          <PreparingState song={song} lyrics={lyrics} lyricsFailed={lyricsFailed} />
        ) : (
          <div className="k-song__area" data-versions={(versionsOpen && !full) || undefined}>
            <LyricsPanel
              player={deck.player}
              lyrics={lyrics}
              error={lyricsError}
              versionsOpen={versionsOpen}
              full={full}
              onToggleFull={toggleFull}
              onToggleVersions={() => setVersionsOpen((shown) => !shown)}
              onEdit={() => navigate(`/songs/${songId}/lyrics`)}
              onOffsetChange={changeOffset}
            />
            {versionsOpen && !full && (
              <VersionsPanel choices={choices} placeholder={[song.title, song.artist].filter(Boolean).join(' ')} onClose={() => setVersionsOpen(false)} />
            )}
          </div>
        )}
      </div>
      {ready && <Deck deck={deck} songId={songId} url={audioUrl} partyMicOn={!!open?.mixer?.hostMicEnabled} />}
      <Dialog
        open={deleting}
        tone="danger"
        icon={Trash2}
        title={`Delete “${song.title}”?`}
        confirmLabel="Delete song"
        confirmIcon={Trash2}
        cancelLabel="Keep it"
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(false)}
      >
        Its audio files and lyrics are removed from the server. This can’t be undone.
        {deleteError && <span className="k-song__dialog-error" role="alert">{deleteError}</span>}
      </Dialog>
    </div>
  );
}
