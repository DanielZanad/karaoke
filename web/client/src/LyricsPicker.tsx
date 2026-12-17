import { useCallback, useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import type { ApiClient, Lyrics, LyricsCandidate, Transcription } from './api';
import { formatTime, lengthMatch } from './lyrics';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/**
 * Saves timing changes for a song's lyrics. Updates the view at once and
 * sends the latest value after a short pause, so repeated nudges are one
 * request.
 */
export function useLyricsOffset(
  api: ApiClient,
  songId: string,
  setLyrics: Dispatch<SetStateAction<Lyrics | null>>,
  onError: (message: string) => void,
): (offsetMs: number) => void {
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return useCallback(
    (offsetMs: number) => {
      setLyrics((current) => (current ? { ...current, offsetMs } : current));
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        api.setLyricsOffset(songId, offsetMs).catch((caught: unknown) => onError(errorText(caught)));
      }, 400);
    },
    [api, songId, setLyrics, onError],
  );
}

/** How often a running transcription is checked. */
const TRANSCRIPTION_POLL_MS = 3000;

/**
 * Lets the user choose which lyrics version a song uses: up to six versions
 * from the lyrics library (with their length, sync state and first lines),
 * or lyrics transcribed from the song's own vocals.
 */
export function LyricsPicker({
  api,
  songId,
  onSelected,
}: {
  api: ApiClient;
  songId: string;
  onSelected: (lyrics: Lyrics) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<LyricsCandidate[] | null>(null);
  const [songDurationMs, setSongDurationMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [transcription, setTranscription] = useState<Transcription | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const load = useCallback(
    async (text?: string) => {
      setLoading(true);
      setError(null);
      try {
        const result = await api.lyricsCandidates(songId, text);
        setCandidates(result.candidates);
        setSongDurationMs(result.songDurationMs);
      } catch (caught) {
        setError(errorText(caught));
      } finally {
        setLoading(false);
      }
    },
    [api, songId],
  );

  useEffect(() => {
    if (open && candidates === null) void load();
  }, [open, candidates, load]);

  // Loads the transcription state on open and follows it while it runs.
  const transcriptionActive = transcription?.status === 'QUEUED' || transcription?.status === 'RUNNING';
  useEffect(() => {
    if (!open || (transcription !== null && !transcriptionActive)) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        api
          .transcription(songId)
          .then((state) => !cancelled && setTranscription(state))
          .catch((caught: unknown) => !cancelled && setError(errorText(caught)));
      },
      transcription === null ? 0 : TRANSCRIPTION_POLL_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, songId, open, transcription, transcriptionActive]);

  async function transcribe() {
    setTranscribing(true);
    setError(null);
    try {
      setTranscription(await api.transcribeLyrics(songId));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setTranscribing(false);
    }
  }

  async function choose(candidate: LyricsCandidate) {
    setChoosing(candidate.id);
    setError(null);
    try {
      const lyrics = await api.selectLyrics(songId, candidate.id);
      setCandidates((current) => current?.map((item) => ({ ...item, selected: item.id === candidate.id })) ?? null);
      setTranscription((current) =>
        current?.candidate
          ? { ...current, candidate: { ...current.candidate, selected: current.candidate.id === candidate.id } }
          : current,
      );
      onSelected(lyrics);
      setOpen(false);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setChoosing(null);
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void load(query);
  }

  if (!open)
    return (
      <button className="link lyrics-picker-toggle" onClick={() => setOpen(true)}>
        Choose lyrics
      </button>
    );

  return (
    <section className="card lyrics-picker" aria-label="Choose lyrics">
      <div className="row between">
        <h3>Choose lyrics</h3>
        <button className="link" onClick={() => setOpen(false)}>Close</button>
      </div>
      <h4 className="picker-section">From the lyrics library</h4>
      <p className="muted small">
        Pick the version that matches this audio. A version with the same length usually lines up; if all of
        them start too early or late (videos often have an intro), fix it with the timing buttons under the
        player.
      </p>
      <form onSubmit={search} className="row">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search differently, e.g. artist and song name"
          aria-label="Search lyrics"
          maxLength={200}
        />
        <button type="submit" disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {loading && candidates === null && <p className="muted">Looking for lyrics…</p>}
      {candidates && candidates.length === 0 && <p className="muted">No lyrics found. Try other words.</p>}
      {candidates && candidates.length > 0 && (
        <ul className="candidates">
          {candidates.map((candidate) => (
            <CandidateRow
              key={candidate.id}
              candidate={candidate}
              songDurationMs={songDurationMs}
              choosing={choosing}
              onChoose={choose}
            />
          ))}
        </ul>
      )}
      <TranscriptionOption
        transcription={transcription}
        transcribing={transcribing}
        choosing={choosing}
        onTranscribe={transcribe}
        onChoose={choose}
      />
    </section>
  );
}

function CandidateRow({
  candidate,
  songDurationMs,
  choosing,
  onChoose,
  label,
}: {
  candidate: LyricsCandidate;
  songDurationMs: number | null;
  choosing: string | null;
  onChoose: (candidate: LyricsCandidate) => Promise<void>;
  /** Shown first, e.g. where these lyrics come from. */
  label?: string;
}) {
  const match = lengthMatch(candidate.durationSeconds, songDurationMs);
  return (
    <li className={candidate.selected ? 'selected' : undefined}>
      <div className="candidate-text">
        <span className="result-title">{candidate.trackName}</span>
        <span className="muted small">
          {candidate.artistName}
          {candidate.albumName ? ` · ${candidate.albumName}` : ''}
          {candidate.durationSeconds !== null ? ` · ${formatTime(candidate.durationSeconds)}` : ''}
        </span>
        <span className="small">
          {label && <span className="badge transcribed">{label}</span>}
          {candidate.instrumental ? (
            <span className="badge">instrumental</span>
          ) : candidate.synced ? (
            <span className="badge ok">synced</span>
          ) : (
            <span className="badge">text only</span>
          )}
          {match && <span className={`badge ${match === 'same length' ? 'ok' : 'warn'}`}>{match}</span>}
          {candidate.firstLineMs !== null && (
            <span className="muted"> first line at {formatTime(candidate.firstLineMs / 1000)}</span>
          )}
        </span>
        {candidate.preview.length > 0 && <span className="preview muted small">{candidate.preview.join(' / ')}</span>}
      </div>
      <div className="result-actions">
        {candidate.selected ? (
          <span className="badge ok">in use</span>
        ) : (
          <button disabled={choosing !== null} onClick={() => void onChoose(candidate)}>
            {choosing === candidate.id ? 'Using…' : 'Use these'}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * The second way to get lyrics: transcribe what is sung in this song's
 * separated vocals. Timed to this exact audio, but words may be misheard.
 */
function TranscriptionOption({
  transcription,
  transcribing,
  choosing,
  onTranscribe,
  onChoose,
}: {
  transcription: Transcription | null;
  transcribing: boolean;
  choosing: string | null;
  onTranscribe: () => Promise<void>;
  onChoose: (candidate: LyricsCandidate) => Promise<void>;
}) {
  const heading = (
    <>
      <h4 className="picker-section">
        Transcribed from the vocals <span className="badge transcribed">transcribed</span>
      </h4>
      <p className="muted small">
        Listens to this song&apos;s own vocals, so lines appear right when they are sung. Some words may be
        misheard.
      </p>
    </>
  );
  if (transcription === null)
    return (
      <div className="transcription-option">
        {heading}
        <p className="muted small">Checking…</p>
      </div>
    );
  const { status } = transcription;
  const running = status === 'QUEUED' || status === 'RUNNING';
  return (
    <div className="transcription-option">
      {heading}
      {status === 'UNAVAILABLE' && (
        <p className="muted small">Available once the vocals have been separated from this song.</p>
      )}
      {running && (
        <div className="transcription-progress" role="status">
          <span className="small">
            {status === 'QUEUED' ? 'Waiting for the audio worker…' : `Transcribing… ${transcription.progress}%`}
          </span>
          <progress max={100} value={transcription.progress} />
        </div>
      )}
      {status === 'FAILED' && (
        <p className="error small" role="alert">
          Transcription failed{transcription.errorMessage ? `: ${transcription.errorMessage}` : ''}
        </p>
      )}
      {transcription.candidate && !transcription.candidate.instrumental && (
        <ul className="candidates">
          <CandidateRow
            candidate={transcription.candidate}
            songDurationMs={null}
            choosing={choosing}
            onChoose={onChoose}
            label={transcription.language ? `heard in ${transcription.language}` : undefined}
          />
        </ul>
      )}
      {status === 'SUCCEEDED' && transcription.candidate?.instrumental && (
        <p className="muted small">No singing was recognised in the vocals.</p>
      )}
      {(status === 'NONE' || status === 'FAILED') && (
        <button disabled={transcribing} onClick={() => void onTranscribe()}>
          {transcribing ? 'Starting…' : status === 'FAILED' ? 'Try again' : 'Transcribe the vocals'}
        </button>
      )}
    </div>
  );
}
