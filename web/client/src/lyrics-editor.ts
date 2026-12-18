import type { Lyrics } from './api';

/** A line in the editor; `timestampMs` is null until the line is timed. */
export interface EditorLine {
  key: number;
  timestampMs: number | null;
  text: string;
}

export interface EditorState {
  lines: EditorLine[];
  selected: number;
  past: EditorLine[][];
  future: EditorLine[][];
  /** Typing into one line is a single undo step. */
  lastEdit: string | null;
  nextKey: number;
}

export type EditorAction =
  | { type: 'load'; lines: Array<{ timestampMs: number | null; text: string }> }
  | { type: 'select'; index: number }
  | { type: 'move'; by: number }
  /** Times the line (at the playhead) and selects the next one. */
  | { type: 'stamp'; index: number; ms: number }
  | { type: 'setTime'; index: number; ms: number | null }
  | { type: 'nudge'; index: number; by: number }
  | { type: 'setText'; index: number; text: string }
  | { type: 'insertAfter'; index: number }
  | { type: 'remove'; index: number }
  | { type: 'undo' }
  | { type: 'redo' };

const HISTORY_LIMIT = 200;
export const MAX_TIMESTAMP_MS = 24 * 3600 * 1000;

const clampMs = (ms: number) => Math.min(MAX_TIMESTAMP_MS, Math.max(0, Math.round(ms)));

export function createEditor(lines: Array<{ timestampMs: number | null; text: string }> = []): EditorState {
  return editorReducer(
    { lines: [], selected: 0, past: [], future: [], lastEdit: null, nextKey: 0 },
    { type: 'load', lines },
  );
}

/** Applies a change, recording the previous lines for undo. */
function change(state: EditorState, lines: EditorLine[], selected: number, edit: string | null = null): EditorState {
  const grouped = edit !== null && edit === state.lastEdit;
  return {
    ...state,
    lines,
    selected: Math.max(0, Math.min(selected, lines.length - 1)),
    past: grouped ? state.past : [...state.past, state.lines].slice(-HISTORY_LIMIT),
    future: [],
    lastEdit: edit,
  };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const { lines, selected } = state;
  const at = (index: number) => lines[index] as EditorLine | undefined;
  switch (action.type) {
    case 'load': {
      const loaded = action.lines.map((line, index) => ({
        key: state.nextKey + index,
        timestampMs: line.timestampMs === null ? null : clampMs(line.timestampMs),
        text: line.text,
      }));
      return {
        lines: loaded.length ? loaded : [{ key: state.nextKey, timestampMs: null, text: '' }],
        selected: 0,
        past: [],
        future: [],
        lastEdit: null,
        nextKey: state.nextKey + Math.max(1, loaded.length),
      };
    }
    case 'select':
      return at(action.index) ? { ...state, selected: action.index, lastEdit: null } : state;
    case 'move': {
      const index = Math.max(0, Math.min(lines.length - 1, selected + action.by));
      return { ...state, selected: index, lastEdit: null };
    }
    case 'stamp':
    case 'setTime': {
      const line = at(action.index);
      if (!line) return state;
      const ms = action.ms === null ? null : clampMs(action.ms);
      const next = lines.map((item, index) => (index === action.index ? { ...item, timestampMs: ms } : item));
      return change(state, next, action.type === 'stamp' ? action.index + 1 : action.index);
    }
    case 'nudge': {
      const line = at(action.index);
      if (!line || line.timestampMs === null) return state;
      return editorReducer(state, { type: 'setTime', index: action.index, ms: line.timestampMs + action.by });
    }
    case 'setText': {
      const line = at(action.index);
      if (!line || line.text === action.text) return state;
      const next = lines.map((item, index) => (index === action.index ? { ...item, text: action.text } : item));
      return change(state, next, action.index, `text:${line.key}`);
    }
    case 'insertAfter': {
      const line = at(action.index);
      if (!line && lines.length) return state;
      const fresh = { key: state.nextKey, timestampMs: null, text: '' };
      const next = [...lines.slice(0, action.index + 1), fresh, ...lines.slice(action.index + 1)];
      return { ...change(state, next, action.index + 1), nextKey: state.nextKey + 1 };
    }
    case 'remove': {
      if (!at(action.index) || lines.length === 1) return state;
      const next = lines.filter((_, index) => index !== action.index);
      return change(state, next, Math.min(action.index, next.length - 1));
    }
    case 'undo': {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return {
        ...state,
        lines: previous,
        selected: Math.min(selected, previous.length - 1),
        past: state.past.slice(0, -1),
        future: [lines, ...state.future],
        lastEdit: null,
      };
    }
    case 'redo': {
      const following = state.future[0];
      if (!following) return state;
      return {
        ...state,
        lines: following,
        selected: Math.min(selected, following.length - 1),
        past: [...state.past, lines],
        future: state.future.slice(1),
        lastEdit: null,
      };
    }
  }
}

/**
 * Editor lines for the song's current lyrics. Synced lines keep the timing
 * shift baked in (what the singer sees); unsynced text starts untimed.
 */
export function editorLinesFrom(
  lyrics: Pick<Lyrics, 'status' | 'lines' | 'plainLyrics' | 'offsetMs'> | null,
): Array<{ timestampMs: number | null; text: string }> {
  if (!lyrics) return [];
  if (lyrics.status === 'SYNCED' && lyrics.lines.length)
    return lyrics.lines.map((line) => ({
      timestampMs: Math.max(0, line.timestampMs + lyrics.offsetMs),
      text: line.text,
    }));
  return plainToLines(lyrics.plainLyrics ?? '');
}

/** Untimed lines from pasted text, one per non-empty line. */
export function plainToLines(text: string): Array<{ timestampMs: null; text: string }> {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((line) => ({ timestampMs: null, text: line }));
}

/** Indices of timed lines that start before an earlier timed line. */
export function outOfOrder(lines: readonly EditorLine[]): Set<number> {
  const problems = new Set<number>();
  let latest = -1;
  lines.forEach((line, index) => {
    if (line.timestampMs === null) return;
    if (line.timestampMs < latest) problems.add(index);
    else latest = line.timestampMs;
  });
  return problems;
}

/** What would be saved, or why it can't be yet. */
export function toSaveLines(
  lines: readonly EditorLine[],
): { ok: true; lines: Array<{ timestampMs: number; text: string }> } | { ok: false; reason: string } {
  const untimed = lines.filter((line) => line.timestampMs === null).length;
  if (untimed) return { ok: false, reason: `${untimed} line${untimed === 1 ? ' has' : 's have'} no time yet` };
  if (!lines.some((line) => line.text.trim())) return { ok: false, reason: 'The lyrics have no text' };
  return {
    ok: true,
    lines: lines.map((line) => ({ timestampMs: line.timestampMs as number, text: line.text.trim() })),
  };
}

/** Comparable content of the lines, to tell whether there are unsaved changes. */
export function snapshot(lines: readonly EditorLine[]): string {
  return JSON.stringify(lines.map((line) => [line.timestampMs, line.text.trim()]));
}

/** Timed lines in time order, for the preview. */
export function previewLines(lines: readonly EditorLine[]): Array<{ position: number; timestampMs: number; text: string }> {
  return lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.timestampMs !== null)
    .sort((a, b) => (a.line.timestampMs as number) - (b.line.timestampMs as number) || a.index - b.index)
    .map(({ line, index }) => ({ position: index, timestampMs: line.timestampMs as number, text: line.text }));
}

/** "1:05.30" (minutes, seconds, hundredths). */
export function formatStamp(ms: number | null): string {
  if (ms === null) return '–:––.––';
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const hundredths = Math.floor((ms % 1000) / 10);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

/** Reads "1:05.3", "65.3" or "1:05" back into milliseconds; null if invalid. */
export function parseStamp(text: string): number | null {
  const match = /^\s*(?:(\d+):)?(\d{1,2}|\d+)(?:\.(\d{1,3}))?\s*$/.exec(text);
  if (!match) return null;
  const minutes = Number(match[1] ?? 0);
  const seconds = Number(match[2]);
  if (match[1] !== undefined && seconds >= 60) return null;
  const fraction = match[3] ? Number(match[3].padEnd(3, '0')) : 0;
  const ms = minutes * 60_000 + seconds * 1000 + fraction;
  return ms <= MAX_TIMESTAMP_MS ? ms : null;
}

/**
 * The editor shortcut for a key press, or null. Typing in a text box only
 * keeps save, so its own undo and arrow keys work as usual.
 */
export function shortcutFor(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
  typing: boolean,
):
  | 'save'
  | 'undo'
  | 'redo'
  | 'toggle'
  | 'stamp'
  | 'prev'
  | 'next'
  | 'earlier'
  | 'later'
  | 'earlierMore'
  | 'laterMore'
  | 'back'
  | 'forward'
  | 'playLine'
  | null {
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (command && key === 's') return 'save';
  if (typing || event.altKey) return null;
  if (command) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    if (key === 'y') return 'redo';
    return null;
  }
  switch (key) {
    case ' ':
    case 'k':
      return 'toggle';
    case 'Enter':
    case 't':
      return 'stamp';
    case 'ArrowUp':
      return 'prev';
    case 'ArrowDown':
      return 'next';
    case 'ArrowLeft':
      return event.shiftKey ? 'earlierMore' : 'earlier';
    case 'ArrowRight':
      return event.shiftKey ? 'laterMore' : 'later';
    case 'j':
      return 'back';
    case 'l':
      return 'forward';
    case 'p':
      return 'playLine';
    default:
      return null;
  }
}
