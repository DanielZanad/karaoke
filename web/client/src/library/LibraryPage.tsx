import { ArrowDownWideNarrow, AudioLines, ChevronDown, Ellipsis, LibraryBig, Search, ServerOff, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ApiClient, Song } from '../api';
import { useParty } from '../party/PartyContext';
import { Artwork, Button, Chip, Dialog, StatusBadge } from '../ui';
import { useWorkersHealth, workerNotice, type WorkerNotice, type WorkersHealth } from '../workers';
import {
  groupCounts,
  libraryFacts,
  songBadge,
  songClock,
  sourceLabel,
  visibleSongs,
  type LibraryFilter,
  type LibrarySort,
} from './library';
import { UploadCard } from './UploadCard';
import { useShellLibrary } from './useLibrary';
import './Library.css';

const FILTERS: Array<{ key: LibraryFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'ready', label: 'Ready' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'failed', label: 'Failed' },
];

function WorkerBanner({ notice }: { notice: WorkerNotice }) {
  return (
    <div className="k-banner" role="status">
      <ServerOff size={18} aria-hidden />
      <div className="k-banner__text">
        <p className="k-banner__title">{notice.title}</p>
        <p className="k-banner__body">{notice.body}</p>
      </div>
      {notice.lastSeen && <span className="k-micro k-banner__meta">{notice.lastSeen}</span>}
    </div>
  );
}

function SongRow({
  song,
  number,
  playing,
  workers,
  onDelete,
}: {
  song: Song;
  number: number;
  playing: boolean;
  workers: WorkersHealth | null;
  onDelete: () => void;
}) {
  const meta = [song.artist, song.album].filter(Boolean).join(' · ') || (song.source === 'youtube' ? 'YouTube' : 'Uploaded file');
  return (
    <li className="k-song-row" data-playing={playing || undefined}>
      <span className="k-song-row__index" aria-hidden={!playing}>
        {playing ? <AudioLines size={16} role="img" aria-label="Playing now" /> : String(number).padStart(2, '0')}
      </span>
      <Artwork src={song.thumbnailUrl} seed={song.id} size={44} radius={6} />
      <div className="k-song-row__info">
        <Link to={`/songs/${song.id}`} className="k-song-row__title" title={song.title}>
          {song.title}
        </Link>
        <span className="k-song-row__meta">{meta}</span>
      </div>
      <span className="k-song-row__source">{sourceLabel(song.source)}</span>
      <span className="k-song-row__status">
        <StatusBadge {...songBadge(song.playback, workers)} />
      </span>
      <span className="k-song-row__time">{songClock(song.durationMs)}</span>
      <button
        type="button"
        className="k-btn k-btn--ghost k-btn--icon k-song-row__delete"
        aria-label={`Delete ${song.title}`}
        title="Delete"
        onClick={onDelete}
      >
        <Ellipsis className="k-song-row__more" size={18} aria-hidden />
        <Trash2 className="k-song-row__trash" size={18} aria-hidden />
      </button>
    </li>
  );
}

/** The song library: every song on the server, and uploading a file. */
export function LibraryPage({ api }: { api: ApiClient }) {
  const { songs, error, refresh, onUnauthorized } = useShellLibrary();
  const { open } = useParty();
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [sort, setSort] = useState<LibrarySort>('recent');
  const [deleting, setDeleting] = useState<Song | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const playbacks = songs?.map((song) => song.playback) ?? [];
  const workers = useWorkersHealth(api, playbacks);
  const notice = workerNotice(workers, playbacks);
  const counts = groupCounts(songs ?? []);
  const shown = visibleSongs(songs ?? [], filter, sort);
  const playingId = open && !open.error ? open.current?.song.id : undefined;

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteSong(deleting.id);
      await refresh();
      setDeleting(null);
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : 'Something went wrong');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="k-page k-library">
      <header className="k-library__header">
        <div className="k-library__titles">
          <p className="k-micro k-library__kicker">{songs ? libraryFacts(songs) : 'Library'}</p>
          <h1 className="k-title">Song library</h1>
        </div>
        <Button icon={Upload} onClick={() => fileInput.current?.click()}>
          Upload a file
        </Button>
        <Button tone="primary" icon={Search} onClick={() => navigate('/search')}>
          Search YouTube
        </Button>
      </header>

      {notice && <WorkerBanner notice={notice} />}

      <div className="k-library__columns">
        <section className="k-library__list" aria-label="Songs">
          {error && <p className="k-library__error" role="alert">{error}</p>}
          {songs === null && !error && <p className="k-library__muted">Loading songs…</p>}
          {songs?.length === 0 && (
            <div className="k-library__empty">
              <LibraryBig size={28} aria-hidden />
              <p>No songs yet. Search YouTube, or upload a file you own: the vocals are removed and the lyrics found for you.</p>
              <Button tone="primary" icon={Search} onClick={() => navigate('/search')}>
                Find the first song
              </Button>
            </div>
          )}
          {songs && songs.length > 0 && (
            <>
              <div className="k-library__filters">
                <div className="k-library__chips" role="group" aria-label="Show songs by status">
                  {FILTERS.map(({ key, label }) => (
                    <Chip key={key} size="micro" selected={filter === key} onClick={() => setFilter(key)}>
                      {label} {counts[key]}
                    </Chip>
                  ))}
                </div>
                <label className="k-library__sort">
                  <ArrowDownWideNarrow size={14} aria-hidden />
                  <span className="k-visually-hidden">Sort songs by</span>
                  <select value={sort} onChange={(event) => setSort(event.target.value as LibrarySort)}>
                    <option value="recent">Recently added</option>
                    <option value="title">Title</option>
                    <option value="artist">Artist</option>
                  </select>
                  <ChevronDown size={14} aria-hidden />
                </label>
              </div>
              <div className="k-song-head k-micro" aria-hidden>
                <span>#</span>
                <span className="k-song-head__title">Title</span>
                <span className="k-song-row__source">Source</span>
                <span>Status</span>
                <span className="k-song-row__time">Time</span>
              </div>
              <ul className="k-library__songs">
                {shown.map((song, index) => (
                  <SongRow
                    key={song.id}
                    song={song}
                    number={index + 1}
                    playing={song.id === playingId}
                    workers={workers}
                    onDelete={() => {
                      setDeleteError(null);
                      setDeleting(song);
                    }}
                  />
                ))}
              </ul>
              <p className="k-micro k-library__footer" role="status">
                {shown.length === 0 ? `No ${filter} songs` : filter !== 'all' && `Showing ${shown.length} of ${songs.length}`}
              </p>
            </>
          )}
        </section>
        <UploadCard api={api} fileInput={fileInput} onUploaded={refresh} onUnauthorized={onUnauthorized} />
      </div>

      <Dialog
        open={deleting !== null}
        tone="danger"
        icon={Trash2}
        title={`Delete “${deleting?.title ?? ''}”?`}
        confirmLabel="Delete song"
        confirmIcon={Trash2}
        cancelLabel="Keep it"
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      >
        Its audio files and lyrics are removed from the server. This can’t be undone.
        {deleteError && (
          <span className="k-library__dialog-error" role="alert">
            {deleteError}
          </span>
        )}
      </Dialog>
    </div>
  );
}
