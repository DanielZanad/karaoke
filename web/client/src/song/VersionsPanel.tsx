import { ChevronDown, LoaderCircle, Mic, RotateCcw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { LyricsCandidate } from '../api';
import { count } from '../shell/format';
import { Button, IconButton } from '../ui';
import type { LyricsChoices } from '../useLyricsChoices';
import { versionTags } from './song';

function VersionCard({
  candidate,
  title = candidate.trackName,
  meta = [candidate.artistName, candidate.albumName].filter(Boolean).join(' · '),
  songDurationMs,
  choosing,
  onChoose,
}: {
  candidate: LyricsCandidate;
  title?: string;
  meta?: string;
  songDurationMs: number | null;
  choosing: string | null;
  onChoose: (candidate: LyricsCandidate) => void;
}) {
  const busy = choosing === candidate.id;
  return (
    <button
      type="button"
      className="k-version"
      aria-pressed={candidate.selected}
      aria-busy={busy || undefined}
      disabled={choosing !== null && !busy}
      onClick={() => {
        if (!candidate.selected && !busy) onChoose(candidate);
      }}
    >
      <span className="k-version__top">
        <span className="k-version__radio" aria-hidden />
        <span className="k-version__title">
          <span>{title}</span>
          <span className="k-version__meta">{meta}</span>
        </span>
        <span className="k-version__use">{busy ? 'Using…' : candidate.selected ? 'In use' : 'Use these'}</span>
      </span>
      <span className="k-version__tags">
        {versionTags(candidate, songDurationMs).map((tag) => (
          <span key={tag.label} className="k-version__tag" data-tone={tag.tone}>{tag.label}</span>
        ))}
      </span>
      {candidate.preview.length > 0 && <span className="k-version__preview">{candidate.preview.join(' / ')}</span>}
    </button>
  );
}

/** Lyrics heard in this song's own vocals: timed to this exact audio, but words may be misheard. */
function Transcript({ choices, onChoose }: { choices: LyricsChoices; onChoose: (candidate: LyricsCandidate) => void }) {
  const { transcription, transcribing, transcribe, choosing } = choices;
  if (!transcription) return null;
  const { status, candidate } = transcription;
  if (candidate && !candidate.instrumental)
    return (
      <VersionCard
        candidate={candidate}
        title="Transcribed from the vocals"
        meta={['Whisper', transcription.language && `heard in ${transcription.language}`, 'words may be misheard'].filter(Boolean).join(' · ')}
        songDurationMs={null}
        choosing={choosing}
        onChoose={onChoose}
      />
    );
  const running = status === 'QUEUED' || status === 'RUNNING';
  return (
    <div className="k-version k-version--offer">
      <span className="k-version__title">
        <span>Transcribe the vocals</span>
        <span className="k-version__meta">
          {status === 'UNAVAILABLE'
            ? 'Available once the vocals have been separated.'
            : candidate?.instrumental
              ? 'No singing was recognised in this song.'
              : 'Listens to this song’s own vocals, so lines match this audio exactly. Some words may be misheard.'}
        </span>
      </span>
      {status === 'FAILED' && (
        <p className="k-versions__error" role="alert">Transcription failed{transcription.errorMessage ? `: ${transcription.errorMessage}` : '.'}</p>
      )}
      {running && (
        <p className="k-version__running" role="status">
          <LoaderCircle className="k-spin" size={14} aria-hidden />
          {status === 'QUEUED' ? 'Waiting for the audio worker…' : `Transcribing… ${transcription.progress}%`}
        </p>
      )}
      {(status === 'NONE' || status === 'FAILED') && (
        <Button icon={status === 'FAILED' ? RotateCcw : Mic} loading={transcribing} onClick={() => void transcribe()}>
          {status === 'FAILED' ? 'Try again' : 'Transcribe'}
        </Button>
      )}
    </div>
  );
}

/** Choose which lyrics the song uses: versions from LRCLIB, or its own transcript. */
export function VersionsPanel({ choices, placeholder, onClose }: { choices: LyricsChoices; placeholder: string; onClose: () => void }) {
  const { query, setQuery, candidates, songDurationMs, loading, choosing, error, transcription, load, choose } = choices;
  const list = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(0);

  const measure = useCallback(() => {
    const box = list.current;
    if (!box) return;
    const end = box.scrollTop + box.clientHeight;
    setBelow([...box.children].filter((child) => (child as HTMLElement).offsetTop + 60 > end).length);
  }, []);
  useEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, [measure, candidates, transcription]);

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void load(query);
  };
  return (
    <section className="k-versions" id="k-versions" aria-label="Choose lyrics">
      <div className="k-versions__head">
        <div>
          <h2>Choose lyrics</h2>
          <p className="k-micro" role="status">
            {candidates ? `${count(candidates.length, 'found', 'found')} · LRCLIB${candidates.length > 1 ? ' · best match first' : ''}` : loading ? 'Searching LRCLIB' : 'LRCLIB'}
          </p>
        </div>
        <IconButton icon={X} label="Close lyrics versions" onClick={onClose} />
      </div>
      <form className="k-versions__search" role="search" onSubmit={search}>
        <button type="submit" aria-label="Search lyrics" disabled={loading}>
          {loading ? <LoaderCircle className="k-spin" size={14} aria-hidden /> : <Search size={14} aria-hidden />}
        </button>
        <input type="search" value={query} maxLength={200} placeholder={placeholder} aria-label="Search lyrics by artist and song" onChange={(event) => setQuery(event.target.value)} />
      </form>
      {error && <p className="k-versions__error" role="alert">{error}</p>}
      <div className="k-versions__list" ref={list} onScroll={measure} data-more={below > 0 || undefined}>
        {candidates?.length === 0 && <p className="k-versions__none">Nothing found. Try other words, such as the artist and the song name.</p>}
        {candidates?.map((candidate) => (
          <VersionCard key={candidate.id} candidate={candidate} songDurationMs={songDurationMs} choosing={choosing} onChoose={(item) => void choose(item)} />
        ))}
        <Transcript choices={choices} onChoose={(item) => void choose(item)} />
      </div>
      {below > 0 && (
        <button
          type="button"
          className="k-versions__more"
          tabIndex={-1}
          onClick={() => list.current?.scrollBy({ top: list.current.clientHeight * 0.8, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}
        >
          <ChevronDown size={12} aria-hidden />
          {count(below, 'more version')}
        </button>
      )}
    </section>
  );
}
