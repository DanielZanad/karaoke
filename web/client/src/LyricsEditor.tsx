import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ApiError, type ApiClient, type Lyrics, type LyricsVersionSummary, type Song } from './api';
import { activeLineIndex, formatTime } from './lyrics';
import {
  createEditor,
  editorLinesFrom,
  editorReducer,
  formatStamp,
  outOfOrder,
  parseStamp,
  plainToLines,
  previewLines,
  shortcutFor,
  snapshot,
  toSaveLines,
  type EditorLine,
} from './lyrics-editor';

type AudioRole = 'original' | 'instrumental' | 'vocals';
const AUDIO_LABEL: Record<AudioRole, string> = {
  original: 'With vocals',
  instrumental: 'Instrumental',
  vocals: 'Vocals only',
};
const NUDGE_MS = 100;
const NUDGE_MORE_MS = 500;
const SKIP_SECONDS = 3;
/** "Play line" starts this long before the line. */
const LEAD_IN_MS = 1_500;
/** The zoomed timeline shows this much around the playhead. */
const DETAIL_BEFORE_MS = 5_000;
const DETAIL_AFTER_MS = 11_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

function versionLabel(version: Pick<LyricsVersionSummary, 'provider' | 'providerId'>): string {
  if (version.provider === 'EDIT') return 'Timed by hand';
  if (version.provider === 'TRANSCRIPT') return 'Transcribed from the vocals';
  return `${version.provider} lyrics${version.providerId ? ` #${version.providerId}` : ''}`;
}

/**
 * Lyrics timing editor: time lines against the audio (tap along, drag on the
 * timeline, nudge, or type a time), preview the result, and save it as a new
 * version. Every earlier version, including the provider's original, stays
 * available to restore.
 */
export function LyricsEditorPage({
  api,
  songId,
  onUnauthorized,
  onClose,
}: {
  api: ApiClient;
  songId: string;
  onUnauthorized: () => void;
  onClose: () => void;
}) {
  const [song, setSong] = useState<Song | null>(null);
  const [editor, dispatch] = useReducer(editorReducer, undefined, () => createEditor());
  const [loaded, setLoaded] = useState(false);
  const [baseVersionId, setBaseVersionId] = useState<string | null>(null);
  const [saved, setSaved] = useState(() => snapshot(createEditor().lines));
  const [versions, setVersions] = useState<LyricsVersionSummary[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [paste, setPaste] = useState('');

  const audio = useRef<HTMLAudioElement>(null);
  const [role, setRole] = useState<AudioRole>('original');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [rate, setRate] = useState(1);
  const resumeAt = useRef(0);

  const { lines, selected } = editor;
  const dirty = snapshot(lines) !== saved;
  const handle = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else setError(errorText(caught));
    },
    [onUnauthorized],
  );

  const loadInto = useCallback(
    (source: Array<{ timestampMs: number | null; text: string }>, versionId: string | null) => {
      const fresh = createEditor(source);
      dispatch({ type: 'load', lines: source });
      setSaved(snapshot(fresh.lines));
      setBaseVersionId(versionId);
    },
    [],
  );

  const refreshVersions = useCallback(async () => {
    const result = await api.lyricsVersions(songId);
    setVersions(result.versions);
    setActiveVersionId(result.activeVersionId);
  }, [api, songId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.song(songId), api.lyrics(songId), api.lyricsVersions(songId)]).then(
      ([nextSong, lyrics, list]) => {
        if (cancelled) return;
        setSong(nextSong);
        loadInto(editorLinesFrom(lyrics), lyrics.versionId);
        setVersions(list.versions);
        setActiveVersionId(list.activeVersionId);
        setLoaded(true);
      },
      (caught: unknown) => !cancelled && handle(caught),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, handle, loadInto]);

  // Switching what you listen to keeps the playback position.
  useEffect(() => {
    let cancelled = false;
    resumeAt.current = audio.current?.currentTime ?? resumeAt.current;
    api.assetUrl(songId, role).then(
      (url) => !cancelled && setAudioUrl(url),
      (caught: unknown) => {
        if (cancelled) return;
        if (role !== 'instrumental') setRole('instrumental');
        else handle(caught);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, role, handle]);

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate, audioUrl]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      if (audio.current) setPositionMs(audio.current.currentTime * 1000);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // Leaving the page with unsaved timing asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const now = () => (audio.current ? audio.current.currentTime * 1000 : positionMs);
  const seek = (ms: number) => {
    const element = audio.current;
    if (!element) return;
    const max = durationMs || Number.POSITIVE_INFINITY;
    element.currentTime = Math.min(Math.max(0, ms), max) / 1000;
    setPositionMs(element.currentTime * 1000);
  };
  const toggle = () => {
    const element = audio.current;
    if (!element) return;
    if (element.paused) element.play().catch((caught: unknown) => setError(errorText(caught)));
    else element.pause();
  };
  const playLine = (index: number) => {
    const line = lines[index];
    if (!line || line.timestampMs === null) return;
    seek(line.timestampMs - LEAD_IN_MS);
    audio.current?.play().catch((caught: unknown) => setError(errorText(caught)));
  };

  const check = toSaveLines(lines);
  async function save() {
    if (!check.ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.saveLyricsVersion(songId, {
        lines: check.lines,
        basedOnVersionId: baseVersionId,
        note,
      });
      setSaved(snapshot(lines));
      setBaseVersionId(result.versionId);
      setNote('');
      await refreshVersions();
      setMessage('Saved as a new version. Parties use it from the next time the song loads.');
    } catch (caught) {
      handle(caught);
    } finally {
      setBusy(false);
    }
  }

  async function openVersion(version: LyricsVersionSummary) {
    if (dirty && !window.confirm('Discard the unsaved changes and open this version?')) return;
    try {
      const detail = await api.lyricsVersion(songId, version.id);
      const source =
        detail.status === 'SYNCED' && detail.lines.length
          ? detail.lines.map((line) => ({
              timestampMs: Math.max(0, line.timestampMs + detail.offsetMs),
              text: line.text,
            }))
          : plainToLines(detail.plainLyrics ?? '');
      loadInto(source, detail.id);
      setMessage(`Opened version ${detail.number} in the editor. Saving creates a new version.`);
    } catch (caught) {
      handle(caught);
    }
  }

  async function restore(version: LyricsVersionSummary) {
    if (dirty && !window.confirm('Discard the unsaved changes and use this version?')) return;
    try {
      const lyrics: Lyrics = await api.restoreLyricsVersion(songId, version.id);
      loadInto(editorLinesFrom(lyrics), lyrics.versionId);
      await refreshVersions();
      setMessage(`Version ${version.number} is now the song's lyrics.`);
    } catch (caught) {
      handle(caught);
    }
  }

  // Keyboard shortcuts (listed on the page).
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const typing = !!target?.closest('input, textarea, select, [contenteditable="true"]');
    // A button reached with Tab keeps Enter and Space.
    if (target?.tagName === 'BUTTON' && (event.key === 'Enter' || event.key === ' ') && target.matches(':focus-visible'))
      return;
    const shortcut = shortcutFor(event, typing);
    if (!shortcut) return;
    event.preventDefault();
    const line = lines[selected];
    switch (shortcut) {
      case 'save':
        void save();
        break;
      case 'undo':
      case 'redo':
        dispatch({ type: shortcut });
        break;
      case 'toggle':
        toggle();
        break;
      case 'stamp':
        dispatch({ type: 'stamp', index: selected, ms: now() });
        break;
      case 'prev':
      case 'next':
        dispatch({ type: 'move', by: shortcut === 'prev' ? -1 : 1 });
        break;
      case 'earlier':
      case 'later':
      case 'earlierMore':
      case 'laterMore': {
        const size = shortcut.endsWith('More') ? NUDGE_MORE_MS : NUDGE_MS;
        const by = shortcut.startsWith('earlier') ? -size : size;
        dispatch({ type: 'nudge', index: selected, by });
        // Hear the change: replay from just before the line.
        if (line?.timestampMs !== null && line !== undefined && !audio.current?.paused)
          seek(Math.max(0, line.timestampMs + by) - LEAD_IN_MS);
        break;
      }
      case 'back':
        seek(now() - SKIP_SECONDS * 1000);
        break;
      case 'forward':
        seek(now() + SKIP_SECONDS * 1000);
        break;
      case 'playLine':
        playLine(selected);
        break;
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const problems = useMemo(() => outOfOrder(lines), [lines]);
  const preview = useMemo(() => previewLines(lines), [lines]);
  const untimed = lines.filter((line) => line.timestampMs === null).length;
  const playingIndex = preview[activeLineIndex(preview, positionMs)]?.position ?? -1;

  if (error && !song)
    return (
      <main className="panel">
        <p className="error" role="alert">{error}</p>
      </main>
    );
  if (!song || !loaded)
    return (
      <main className="panel">
        <p className="muted">Loading…</p>
      </main>
    );

  const close = () => {
    if (dirty && !window.confirm('Leave without saving the changes?')) return;
    onClose();
  };
  const empty = lines.length === 1 && !lines[0].text;

  return (
    <main className="editor">
      <div className="editor-head">
        <div>
          <h1>Lyrics timing</h1>
          <p className="muted">
            {song.title}
            {song.artist ? ` · ${song.artist}` : ''}
          </p>
        </div>
        <button onClick={close}>Back to the song</button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && !error && (
        <p className="ok-text" role="status">
          {message}
        </p>
      )}

      <audio
        ref={audio}
        src={audioUrl ?? undefined}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(event) => {
          const element = event.currentTarget;
          setDurationMs(element.duration * 1000);
          element.playbackRate = rate;
          if (resumeAt.current) element.currentTime = resumeAt.current;
        }}
        onTimeUpdate={(event) => !playing && setPositionMs(event.currentTarget.currentTime * 1000)}
        onError={() => {
          if (role !== 'instrumental') setRole('instrumental');
          else setError('The audio could not be loaded.');
        }}
      />

      <section className="editor-transport" aria-label="Playback">
        <button onClick={() => seek(now() - SKIP_SECONDS * 1000)} aria-label={`Back ${SKIP_SECONDS} seconds`}>
          −{SKIP_SECONDS}s
        </button>
        <button className="play" onClick={toggle} disabled={!audioUrl}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <button onClick={() => seek(now() + SKIP_SECONDS * 1000)} aria-label={`Forward ${SKIP_SECONDS} seconds`}>
          +{SKIP_SECONDS}s
        </button>
        <span className="time">
          {formatStamp(Math.round(positionMs))} / {formatTime(durationMs / 1000)}
        </span>
        <label className="inline">
          Listen to
          <select value={role} onChange={(event) => setRole(event.target.value as AudioRole)}>
            {(Object.keys(AUDIO_LABEL) as AudioRole[]).map((value) => (
              <option key={value} value={value}>
                {AUDIO_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          Speed
          <select value={rate} onChange={(event) => setRate(Number(event.target.value))}>
            {[0.5, 0.75, 1].map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
        </label>
      </section>

      <Timeline
        className="overview"
        lines={lines}
        selected={selected}
        startMs={0}
        endMs={Math.max(durationMs, 1)}
        positionMs={positionMs}
        onSeek={seek}
        onSelect={(index) => dispatch({ type: 'select', index })}
        label="Whole song"
      />
      <Timeline
        className="detail"
        lines={lines}
        selected={selected}
        startMs={Math.max(0, positionMs - DETAIL_BEFORE_MS)}
        endMs={Math.max(0, positionMs - DETAIL_BEFORE_MS) + DETAIL_BEFORE_MS + DETAIL_AFTER_MS}
        positionMs={positionMs}
        onSeek={seek}
        onSelect={(index) => dispatch({ type: 'select', index })}
        onMove={(index, ms) => dispatch({ type: 'setTime', index, ms })}
        label="Around the playhead (drag a line to move it)"
        showText
      />

      <div className="editor-body">
        <section className="editor-lines" aria-label="Lines">
          <div className="row between">
            <h2>Lines</h2>
            <span className="muted small">
              {lines.length} lines{untimed ? ` · ${untimed} untimed` : ''}
              {problems.size ? ` · ${problems.size} out of order` : ''}
            </span>
          </div>
          {empty && (
            <div className="stack">
              <label>
                Paste the lyrics, one line per line, then time them while the song plays.
                <textarea rows={6} value={paste} onChange={(event) => setPaste(event.target.value)} />
              </label>
              <button
                disabled={!plainToLines(paste).length}
                onClick={() => {
                  dispatch({ type: 'load', lines: plainToLines(paste) });
                  setPaste('');
                }}
              >
                Use these lines
              </button>
            </div>
          )}
          <ol className="edit-lines">
            {lines.map((line, index) => (
              <LineRow
                key={line.key}
                line={line}
                index={index}
                selected={index === selected}
                playing={index === playingIndex}
                outOfOrder={problems.has(index)}
                canRemove={lines.length > 1}
                onSelect={() => dispatch({ type: 'select', index })}
                onStamp={() => dispatch({ type: 'stamp', index, ms: now() })}
                onTime={(ms) => dispatch({ type: 'setTime', index, ms })}
                onText={(text) => dispatch({ type: 'setText', index, text })}
                onPlay={() => playLine(index)}
                onInsert={() => dispatch({ type: 'insertAfter', index })}
                onRemove={() => dispatch({ type: 'remove', index })}
              />
            ))}
          </ol>
        </section>

        <aside className="editor-side">
          <section className="card" aria-label="Preview">
            <h2>Preview</h2>
            <Preview lines={preview} positionMs={positionMs} />
          </section>

          <section className="card" aria-label="Save">
            <div className="row">
              <button onClick={() => dispatch({ type: 'undo' })} disabled={!editor.past.length}>
                Undo
              </button>
              <button onClick={() => dispatch({ type: 'redo' })} disabled={!editor.future.length}>
                Redo
              </button>
            </div>
            <label>
              Note (optional)
              <input
                value={note}
                maxLength={200}
                placeholder="e.g. fixed the second chorus"
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <button type="submit" onClick={() => void save()} disabled={busy || !check.ok || !dirty}>
              {busy ? 'Saving…' : 'Save as new version'}
            </button>
            <p className="muted small">
              {!check.ok ? check.reason : dirty ? 'Unsaved changes.' : 'No changes since the last save.'}
              {problems.size > 0 && ' Lines out of order are saved in time order.'}
            </p>
          </section>

          <Versions
            versions={versions}
            activeVersionId={activeVersionId}
            baseVersionId={baseVersionId}
            onOpen={(version) => void openVersion(version)}
            onRestore={(version) => void restore(version)}
          />

          <section className="card shortcuts" aria-label="Keyboard shortcuts">
            <h2>Keys</h2>
            <dl>
              <dt>Space / K</dt>
              <dd>Play or pause</dd>
              <dt>Enter / T</dt>
              <dd>Time the selected line now, go to the next</dd>
              <dt>↑ ↓</dt>
              <dd>Select a line</dd>
              <dt>← →</dt>
              <dd>Move the line 0.1 s (Shift: 0.5 s)</dd>
              <dt>P</dt>
              <dd>Play from the selected line</dd>
              <dt>J / L</dt>
              <dd>Back / forward {SKIP_SECONDS} s</dd>
              <dt>Ctrl+Z / Ctrl+Shift+Z</dt>
              <dd>Undo / redo</dd>
              <dt>Ctrl+S</dt>
              <dd>Save</dd>
            </dl>
          </section>
        </aside>
      </div>
    </main>
  );
}

function LineRow(props: {
  line: EditorLine;
  index: number;
  selected: boolean;
  playing: boolean;
  outOfOrder: boolean;
  canRemove: boolean;
  onSelect: () => void;
  onStamp: () => void;
  onTime: (ms: number | null) => void;
  onText: (text: string) => void;
  onPlay: () => void;
  onInsert: () => void;
  onRemove: () => void;
}) {
  const { line, selected } = props;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const classes = [selected && 'selected', props.playing && 'playing', props.outOfOrder && 'out-of-order']
    .filter(Boolean)
    .join(' ');
  return (
    <li ref={row} className={classes || undefined} onClick={props.onSelect} aria-current={selected || undefined}>
      <StampInput value={line.timestampMs} onChange={props.onTime} invalid={props.outOfOrder} />
      <input
        className="line-input"
        value={line.text}
        maxLength={500}
        placeholder="♪ (instrumental)"
        aria-label={`Line ${props.index + 1} text`}
        onChange={(event) => props.onText(event.target.value)}
        onFocus={props.onSelect}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
        }}
      />
      {selected && (
        <span className="line-actions">
          <button onClick={props.onStamp} title="Set to the playhead (Enter)">
            Now
          </button>
          <button onClick={props.onPlay} disabled={line.timestampMs === null} title="Play from this line (P)">
            ▶
          </button>
          <button onClick={props.onInsert} title="Add a line after this one">
            +
          </button>
          <button onClick={props.onRemove} disabled={!props.canRemove} title="Remove this line" className="danger">
            ✕
          </button>
        </span>
      )}
    </li>
  );
}

/** A line's time, editable as text ("1:05.30"). */
function StampInput({
  value,
  onChange,
  invalid,
}: {
  value: number | null;
  onChange: (ms: number | null) => void;
  invalid: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    const ms = text === '' ? null : parseStamp(text);
    if (text === '' || ms !== null) onChange(ms);
    setDraft(null);
  };
  return (
    <input
      className={`stamp${invalid ? ' invalid' : ''}`}
      value={draft ?? formatStamp(value)}
      aria-label="Start time"
      title={invalid ? 'Starts before an earlier line' : 'Start time (minutes:seconds)'}
      onFocus={(event) => {
        setDraft(value === null ? '' : formatStamp(value));
        event.currentTarget.select();
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** A strip from `startMs` to `endMs` with a marker per timed line. */
function Timeline(props: {
  className: string;
  lines: readonly EditorLine[];
  selected: number;
  startMs: number;
  endMs: number;
  positionMs: number;
  onSeek: (ms: number) => void;
  onSelect: (index: number) => void;
  onMove?: (index: number, ms: number) => void;
  label: string;
  showText?: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // While dragging, the strip keeps the range it had when the drag began.
  const [drag, setDrag] = useState<{ index: number; ms: number; startMs: number; endMs: number } | null>(null);
  const startMs = drag?.startMs ?? props.startMs;
  const endMs = drag?.endMs ?? props.endMs;
  const span = Math.max(1, endMs - startMs);
  const percent = (ms: number) => ((ms - startMs) / span) * 100;
  const msAt = (clientX: number) => {
    const box = strip.current?.getBoundingClientRect();
    if (!box || box.width === 0) return startMs;
    return Math.max(0, startMs + ((clientX - box.left) / box.width) * span);
  };

  return (
    <div className={`timeline ${props.className}`}>
      <span className="muted small">{props.label}</span>
      <div
        ref={strip}
        className="strip"
        role="slider"
        aria-label={props.label}
        aria-valuemin={Math.round(startMs / 1000)}
        aria-valuemax={Math.round(endMs / 1000)}
        aria-valuenow={Math.round(props.positionMs / 1000)}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) props.onSeek(msAt(event.clientX));
        }}
      >
        {props.lines.map((line, index) => {
          const ms = drag?.index === index ? drag.ms : line.timestampMs;
          if (ms === null || ms < startMs || ms > endMs) return null;
          return (
            <span
              key={line.key}
              className={`marker${index === props.selected ? ' selected' : ''}${drag?.index === index ? ' dragging' : ''}`}
              style={{ left: `${percent(ms)}%` }}
              title={`${formatStamp(ms)} ${line.text || '♪'}`}
              onPointerDown={(event) => {
                event.stopPropagation();
                props.onSelect(index);
                if (!props.onMove) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ index, ms, startMs, endMs });
              }}
              onPointerMove={(event) => drag?.index === index && setDrag({ ...drag, ms: Math.round(msAt(event.clientX)) })}
              onPointerUp={() => {
                if (drag?.index !== index) return;
                if (drag.ms !== line.timestampMs) props.onMove?.(index, drag.ms);
                setDrag(null);
              }}
              onPointerCancel={() => setDrag(null)}
            >
              {props.showText && <span className="marker-text">{line.text || '♪'}</span>}
            </span>
          );
        })}
        {props.positionMs >= startMs && props.positionMs <= endMs && (
          <span className="playhead" style={{ left: `${percent(props.positionMs)}%` }} />
        )}
      </div>
    </div>
  );
}

/** The edited timing as singers would see it. */
function Preview({ lines, positionMs }: { lines: ReturnType<typeof previewLines>; positionMs: number }) {
  const active = activeLineIndex(lines, positionMs);
  const from = Math.max(0, active - 1);
  const shown = lines.slice(from, from + 4);
  if (!lines.length) return <p className="muted small">Time a line to see it here.</p>;
  return (
    <div className="lyrics preview">
      <ol>
        {shown.map((line, offset) => {
          const index = from + offset;
          return (
            <li key={`${line.position}-${index}`} className={index === active ? 'active' : index < active ? 'past' : undefined}>
              <span className="line-text">{line.text || '♪'}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Versions(props: {
  versions: LyricsVersionSummary[];
  activeVersionId: string | null;
  baseVersionId: string | null;
  onOpen: (version: LyricsVersionSummary) => void;
  onRestore: (version: LyricsVersionSummary) => void;
}) {
  return (
    <section className="card versions" aria-label="Versions">
      <h2>Versions</h2>
      {props.versions.length === 0 && <p className="muted small">No saved lyrics yet.</p>}
      <ol>
        {props.versions.map((version) => (
          <li key={version.id}>
            <div>
              <strong>v{version.number}</strong> {versionLabel(version)}
              {version.id === props.activeVersionId && <span className="badge ok">In use</span>}
              {version.id === props.baseVersionId && version.id !== props.activeVersionId && (
                <span className="badge">Editing</span>
              )}
            </div>
            <div className="muted small">
              {new Date(version.createdAt).toLocaleString()}
              {version.createdBy ? ` · ${version.createdBy}` : ''} · {version.lineCount} lines
              {version.offsetMs ? ` · shift ${version.offsetMs > 0 ? '+' : ''}${(version.offsetMs / 1000).toFixed(1)} s` : ''}
            </div>
            {version.note && <div className="small">“{version.note}”</div>}
            {version.preview.length > 0 && <div className="muted small preview-text">{version.preview.join(' / ')}</div>}
            <div className="row">
              <button onClick={() => props.onOpen(version)}>Edit from this</button>
              {version.id !== props.activeVersionId && (
                <button onClick={() => props.onRestore(version)}>Use this version</button>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
