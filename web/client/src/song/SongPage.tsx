import { Captions, FileAudio, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, isMissing, type ApiClient, type Lyrics, type Song } from '../api';
import { songBadge, songGroup } from '../library/library';
import { useShellLibrary } from '../library/useLibrary';
import { WorkerBanner } from '../library/WorkerBanner';
import { useParty } from '../party/PartyContext';
import { Artwork, Button, Dialog, ErrorBanner, Loading, PageProblem, Skeleton, StatusBadge } from '../ui';
import { useFullscreen } from '../ui/useFullscreen';
import { usePageTitle } from '../ui/usePageTitle';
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
  const [missing, setMissing] = useState(false);
  usePageTitle(song ? [song.title, song.artist].filter(Boolean).join(' · ') : missing ? 'Song not found' : null);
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
        setMissing(isMissing(caught));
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
            <PageProblem
              title={missing ? 'This song isn’t here' : 'The song could not be loaded'}
              text={missing ? 'It may have been deleted, or the link is wrong.' : error}
              onRetry={missing ? undefined : () => { setError(null); setPolls((count) => count + 1); }}
            >
              <Button onClick={() => navigate('/')}>Back to the library</Button>
            </PageProblem>
          ) : (
            <Loading label="Loading the song…" page className="k-song__loading">
              <div className="k-song__header">
                <Skeleton width={196} height={140} radius={8} />
                <div className="k-song__text">
                  <Skeleton width={90} height={10} />
                  <Skeleton width="min(420px, 80%)" height={40} />
                  <Skeleton width={260} height={14} />
                </div>
              </div>
              <Skeleton height="100%" radius={16} soft style={{ flex: 1, minHeight: 320 }} />
            </Loading>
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
        {error && <ErrorBanner className="k-song__error">{error}</ErrorBanner>}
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
