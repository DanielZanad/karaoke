import { ArrowLeft, FastForward, Headphones, PencilLine, Play, Redo2, Rewind, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, isMissing, type ApiClient, type LyricsVersionSummary, type Song } from '../api';
import { usePlayerState } from '../audio/usePlayer';
import { useShellLibrary } from '../library/useLibrary';
import { count } from '../shell/format';
import { Button, Chip, Dialog, ErrorBanner, IconButton, Loading, PageProblem, PlayButton, Skeleton, StatusBadge } from '../ui';
import { usePageTitle } from '../ui/usePageTitle';
import {
  createEditor,
  editorLinesFrom,
  editorReducer,
  editorSubtitle,
  formatStamp,
  nextVersion,
  outOfOrder,
  plainToLines,
  previewLines,
  shortcutFor,
  toSaveLines,
  unsavedChanges,
} from './editor';
import { LinesPanel, type LineActions } from './LinesPanel';
import { PreviewPanel, SavePanel, VersionsPanel } from './SidePanels';
import { Timelines } from './Timelines';
import { AUDIO_LABEL, RATES, useEditorAudio, type AudioRole, type EditorAudio } from './useEditorAudio';
import { useLeaveGuard } from './useLeaveGuard';
import './Editor.css';

const NUDGE_MS = 100;
const NUDGE_MORE_MS = 500;
const SKIP_SECONDS = 3;
/** "Play line" starts this long before the line. */
const LEAD_IN_MS = 1_500;

const KEYS: Array<[key: string, does: string]> = [
  ['Space / K', 'play'],
  ['Enter / T', 'time line, next'],
  ['↑ ↓', 'select'],
  ['← →', 'move 0.1 s'],
  ['Shift ← →', '0.5 s'],
  ['J / L', `±${SKIP_SECONDS} s`],
  ['P', 'play line'],
  ['Ctrl+Z', 'undo'],
  ['Ctrl+Shift+Z', 'redo'],
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

function Transport({ audio, line, onPlayLine }: { audio: EditorAudio; line: { number: number; timed: boolean }; onPlayLine: () => void }) {
  const { player } = audio;
  const { playing, position, duration, src } = usePlayerState(player);
  const skip = (seconds: number) => player.seek(player.currentTime() + seconds);
  return (
    <section className="k-transport" aria-label="Playback">
      <IconButton icon={Rewind} label={`Back ${SKIP_SECONDS} seconds`} disabled={!src} onClick={() => skip(-SKIP_SECONDS)} />
      <PlayButton size="small" playing={playing} disabled={!src} onClick={() => player.toggle()} />
      <IconButton icon={FastForward} label={`Forward ${SKIP_SECONDS} seconds`} disabled={!src} onClick={() => skip(SKIP_SECONDS)} />
      <p className="k-transport__time">
        <strong>{formatStamp(Math.round(position * 1000))}</strong> / {formatStamp(Math.round(duration * 1000))}
      </p>
      <div className="k-transport__group" role="group" aria-label="Listen to">
        <span title="Listen to"><Headphones size={16} aria-hidden /></span>
        {(Object.keys(AUDIO_LABEL) as AudioRole[]).map((role) => (
          <Chip key={role} size="micro" selected={audio.role === role} disabled={audio.missing.has(role)} title={audio.missing.has(role) ? 'This file isn’t available for the song' : undefined} onClick={() => audio.setRole(role)}>
            {AUDIO_LABEL[role]}
          </Chip>
        ))}
      </div>
      <div className="k-transport__group" role="group" aria-label="Speed">
        <span className="k-micro" aria-hidden>Speed</span>
        {RATES.map((rate) => (
          <Chip key={rate} size="micro" selected={audio.rate === rate} onClick={() => audio.setRate(rate)}>{rate}×</Chip>
        ))}
      </div>
      <span className="k-transport__divider" aria-hidden />
      <Button icon={Play} disabled={!src || !line.timed} title="P" onClick={onPlayLine}>Play from line {line.number}</Button>
    </section>
  );
}

/**
 * Lyrics timing editor: time lines against the audio (tap along, drag on the
 * timeline, nudge, or type a time), preview the result, and save it as a new
 * version. Every earlier version, including the provider's original, stays
 * available to restore.
 */
export function EditorPage({ api, songId }: { api: ApiClient; songId: string }) {
  const navigate = useNavigate();
  const { onUnauthorized } = useShellLibrary();
  const [song, setSong] = useState<Song | null>(null);
  const [editor, dispatch] = useReducer(editorReducer, undefined, () => createEditor());
  const [saved, setSaved] = useState(editor.lines);
  const [versions, setVersions] = useState<LyricsVersionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [baseId, setBaseId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  // Bumped to load again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  /** What waits for an answer about the unsaved changes. */
  const [pending, setPending] = useState<{ title: string; confirm: string; run: () => void; stay?: () => void } | null>(null);

  const { lines, selected } = editor;
  const changes = useMemo(() => unsavedChanges(saved, lines), [saved, lines]);
  const problems = useMemo(() => outOfOrder(lines), [lines]);
  const preview = useMemo(() => previewLines(lines), [lines]);
  const check = useMemo(() => toSaveLines(lines), [lines]);

  const handle = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else setError(errorText(caught));
    },
    [onUnauthorized],
  );
  const audio = useEditorAudio(api, songId, handle);
  const { player } = audio;

  // `load` starts a fresh history, so the lines after it are the saved ones.
  const loading = useRef(false);
  const loadInto = useCallback((source: Array<{ timestampMs: number | null; text: string }>, versionId: string | null) => {
    loading.current = true;
    dispatch({ type: 'load', lines: source });
    setBaseId(versionId);
  }, []);
  useLayoutEffect(() => {
    if (!loading.current) return;
    loading.current = false;
    setSaved(lines);
  }, [lines]);

  const refreshVersions = useCallback(async () => {
    const list = await api.lyricsVersions(songId);
    setVersions(list.versions);
    setActiveId(list.activeVersionId);
    return list;
  }, [api, songId]);

  useEffect(() => {
    let cancelled = false;
    // Looking the lyrics up can save their first version, so the list comes after.
    const lyricsThenVersions = api.lyrics(songId).then(async (lyrics) => [lyrics, await api.lyricsVersions(songId)] as const);
    Promise.all([api.song(songId), lyricsThenVersions]).then(
      ([nextSong, [lyrics, list]]) => {
        if (cancelled) return;
        loadInto(editorLinesFrom(lyrics), lyrics.versionId);
        setVersions(list.versions);
        setActiveId(list.activeVersionId);
        setSong(nextSong);
      },
      (caught: unknown) => {
        if (cancelled) return;
        setMissing(isMissing(caught));
        handle(caught);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, handle, loadInto, attempt]);

  /** Runs now, or after the host agrees to lose the unsaved changes. */
  const discarding = (title: string, confirm: string, run: () => void) => (changes > 0 ? setPending({ title, confirm, run }) : run());
  useLeaveGuard(changes > 0, (leave, stay) => setPending({ title: 'Leave without saving?', confirm: 'Discard and leave', run: leave, stay }));
  usePageTitle(song ? `Lyrics timing: ${song.title}` : null);

  const playFrom = useCallback(
    (ms: number) => {
      player.seek((ms - LEAD_IN_MS) / 1000);
      player.play();
    },
    [player],
  );
  const actions = useMemo<LineActions>(
    () => ({
      select: (index) => dispatch({ type: 'select', index }),
      stamp: (index) => dispatch({ type: 'stamp', index, ms: player.currentTime() * 1000 }),
      setTime: (index, ms) => dispatch({ type: 'setTime', index, ms }),
      setText: (index, text) => dispatch({ type: 'setText', index, text }),
      play: playFrom,
      insertAfter: (index) => dispatch({ type: 'insertAfter', index }),
      remove: (index) => dispatch({ type: 'remove', index }),
    }),
    [player, playFrom],
  );

  async function save() {
    if (!check.ok || busy || changes === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.saveLyricsVersion(songId, { lines: check.lines, basedOnVersionId: baseId, note });
      setSaved(lines);
      setBaseId(result.versionId);
      setNote('');
      const list = await refreshVersions();
      const number = list.versions.find((version) => version.id === result.versionId)?.number;
      setMessage(`Saved as v${number}. Parties use it from the next time the song loads.`);
    } catch (caught) {
      handle(caught);
    } finally {
      setBusy(false);
    }
  }

  async function openVersion(version: LyricsVersionSummary) {
    setError(null);
    try {
      const detail = await api.lyricsVersion(songId, version.id);
      loadInto(editorLinesFrom(detail), detail.id);
      setMessage(`Opened v${detail.number}. Saving creates a new version.`);
    } catch (caught) {
      handle(caught);
    }
  }

  async function restore(version: LyricsVersionSummary) {
    setError(null);
    try {
      const lyrics = await api.restoreLyricsVersion(songId, version.id);
      loadInto(editorLinesFrom(lyrics), lyrics.versionId);
      await refreshVersions();
      setMessage(`v${version.number} is now the song’s lyrics.`);
    } catch (caught) {
      handle(caught);
    }
  }

  // Keyboard shortcuts (listed at the bottom of the page).
  const clicked = useRef<Element | null>(null);
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onKey.current = (event) => {
    if (!song || document.querySelector('dialog[open]')) return;
    const target = event.target as HTMLElement | null;
    // A button or link reached with Tab keeps Enter and Space; after a click on
    // one they go on timing lines.
    const control = target?.closest('a, button');
    if ((event.key === 'Enter' || event.key === ' ') && control && control !== clicked.current) return;
    const shortcut = shortcutFor(event, Boolean(target?.closest('input, textarea, select, [contenteditable="true"]')));
    if (!shortcut) return;
    event.preventDefault();
    const line = lines[selected];
    switch (shortcut) {
      case 'save':
        return void save();
      case 'undo':
      case 'redo':
        return dispatch({ type: shortcut });
      case 'toggle':
        return player.toggle();
      case 'stamp':
        return actions.stamp(selected);
      case 'prev':
      case 'next':
        return dispatch({ type: 'move', by: shortcut === 'prev' ? -1 : 1 });
      case 'earlier':
      case 'later':
      case 'earlierMore':
      case 'laterMore': {
        const size = shortcut.endsWith('More') ? NUDGE_MORE_MS : NUDGE_MS;
        const by = shortcut.startsWith('earlier') ? -size : size;
        dispatch({ type: 'nudge', index: selected, by });
        // Hear the change: replay from just before the line.
        if (line.timestampMs !== null && player.getState().playing) player.seek((Math.max(0, line.timestampMs + by) - LEAD_IN_MS) / 1000);
        return;
      }
      case 'back':
        return player.seek(player.currentTime() - SKIP_SECONDS);
      case 'forward':
        return player.seek(player.currentTime() + SKIP_SECONDS);
      case 'playLine':
        if (line.timestampMs !== null) playFrom(line.timestampMs);
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    // `:focus-visible` can't tell: it turns on with the next key press.
    const onPointer = (event: PointerEvent) => {
      clicked.current = (event.target as Element | null)?.closest('a, button') ?? null;
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target !== clicked.current) clicked.current = null;
    };
    window.addEventListener('keydown', listener);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', listener);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('focusin', onFocus);
    };
  }, []);

  if (!song)
    return (
      <div className="k-page k-editor">
        {error ? (
          <PageProblem
            title={missing ? 'This song isn’t here' : 'The lyrics could not be loaded'}
            text={missing ? 'It may have been deleted, or the link is wrong.' : error}
            onRetry={missing ? undefined : () => { setError(null); setAttempt((count) => count + 1); }}
          >
            <Button onClick={() => navigate('/')}>Back to the library</Button>
          </PageProblem>
        ) : (
          <Loading label="Loading the lyrics…" page className="k-editor__loading">
            <Skeleton width={160} height={10} />
            <Skeleton width={240} height={30} />
            <Skeleton height={170} radius={16} soft />
            <Skeleton height="100%" radius={16} soft style={{ flex: 1, minHeight: 280 }} />
          </Loading>
        )}
      </div>
    );

  const songPath = `/songs/${songId}`;
  const hint = !check.ok
    ? `${check.reason}.`
    : changes > 0
      ? problems.size > 0
        ? 'Lines out of order are saved in time order.'
        : 'Earlier versions stay in the list below.'
      : (message ?? 'No changes since the last save.');
  return (
    <div className="k-page k-editor">
      <header className="k-editor__header">
        <div className="k-editor__titles">
          <Link to={songPath} className="k-micro k-editor__back">
            <ArrowLeft size={14} aria-hidden />
            <span>{[song.title, song.artist].filter(Boolean).join(' · ')}</span>
          </Link>
          <div className="k-editor__title">
            <h1>Lyrics timing</h1>
            {changes > 0 && <StatusBadge status="paused" icon={PencilLine} label={`${count(changes, 'unsaved change')}`} />}
          </div>
          <p className="k-editor__sub">{editorSubtitle(versions, baseId)}</p>
        </div>
        <IconButton tone="secondary" icon={Undo2} label="Undo" title="Undo (Ctrl+Z)" disabled={!editor.past.length} onClick={() => dispatch({ type: 'undo' })} />
        <IconButton tone="secondary" icon={Redo2} label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!editor.future.length} onClick={() => dispatch({ type: 'redo' })} />
        <Button tone="ghost" icon={ArrowLeft} onClick={() => navigate(songPath)}>Back to the song</Button>
      </header>
      {error && <ErrorBanner>{error}</ErrorBanner>}

      <Transport audio={audio} line={{ number: selected + 1, timed: lines[selected].timestampMs !== null }} onPlayLine={() => playFrom(lines[selected].timestampMs as number)} />
      <Timelines player={player} lines={lines} problems={problems} selected={selected} onSelect={actions.select} onMove={actions.setTime} />

      <div className="k-editor__columns">
        <LinesPanel player={player} lines={lines} preview={preview} problems={problems} selected={selected} actions={actions} onPaste={(text) => dispatch({ type: 'load', lines: plainToLines(text) })} />
        <div className="k-editor__side">
          <PreviewPanel player={player} preview={preview} />
          <SavePanel next={nextVersion(versions)} hint={hint} busy={busy} disabled={!check.ok || changes === 0} note={note} onNote={setNote} onSave={() => void save()} />
          <VersionsPanel
            versions={versions}
            activeId={activeId}
            baseId={baseId}
            onOpen={(version) => discarding(`Open v${version.number} instead?`, 'Discard and open', () => void openVersion(version))}
            onRestore={(version) => discarding(`Restore v${version.number}?`, 'Discard and restore', () => void restore(version))}
          />
        </div>
      </div>

      <dl className="k-keys" aria-label="Keyboard shortcuts">
        {KEYS.map(([key, does]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>

      <Dialog
        open={pending !== null}
        tone="danger"
        icon={PencilLine}
        title={pending?.title ?? ''}
        confirmLabel={pending?.confirm ?? ''}
        confirmIcon={Trash2}
        cancelLabel="Keep editing"
        onConfirm={() => {
          setPending(null);
          pending?.run();
        }}
        onCancel={() => {
          pending?.stay?.();
          setPending(null);
        }}
      >
        {count(changes, 'unsaved change')} to the lyrics will be lost.
      </Dialog>
    </div>
  );
}
