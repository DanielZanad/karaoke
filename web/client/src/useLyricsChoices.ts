import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ApiClient, Lyrics, LyricsCandidate, Transcription } from './api';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Timing changes not sent yet, by song. */
const waitingOffsets = new Map<string, () => Promise<void>>();

/** Sends a song's waiting timing change now: it belongs to the lyrics in use, not to the next ones chosen. */
async function settleOffset(songId: string): Promise<void> {
  await waitingOffsets.get(songId)?.();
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
  // Leaving the page (or the song) right after a nudge still saves it.
  useEffect(() => () => void settleOffset(songId), [api, songId]);
  const timer = useRef(0);
  return useCallback(
    (offsetMs: number) => {
      setLyrics((current) => (current ? { ...current, offsetMs } : current));
      window.clearTimeout(timer.current);
      const save = async () => {
        window.clearTimeout(timer.current);
        waitingOffsets.delete(songId);
        try {
          await api.setLyricsOffset(songId, offsetMs);
        } catch (caught) {
          onError(errorText(caught));
        }
      };
      waitingOffsets.set(songId, save);
      timer.current = window.setTimeout(() => void save(), 400);
    },
    [api, songId, setLyrics, onError],
  );
}

/** How often a running transcription is checked. */
const TRANSCRIPTION_POLL_MS = 3000;

/**
 * The lyrics a song can use: up to six versions from the lyrics library, or
 * lyrics transcribed from its own vocals. Nothing is loaded until `open`.
 */
export function useLyricsChoices(
  api: ApiClient,
  songId: string,
  open: boolean,
  onSelected: (lyrics: Lyrics) => void,
  onChosen?: () => void,
) {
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
      await settleOffset(songId);
      const lyrics = await api.selectLyrics(songId, candidate.id);
      setCandidates((current) => current?.map((item) => ({ ...item, selected: item.id === candidate.id })) ?? null);
      setTranscription((current) =>
        current?.candidate
          ? { ...current, candidate: { ...current.candidate, selected: current.candidate.id === candidate.id } }
          : current,
      );
      onSelected(lyrics);
      onChosen?.();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setChoosing(null);
    }
  }

  return { query, setQuery, candidates, songDurationMs, loading, choosing, error, transcription, transcribing, load, transcribe, choose };
}

export type LyricsChoices = ReturnType<typeof useLyricsChoices>;
