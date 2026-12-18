import { describe, expect, it } from 'vitest';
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
  type EditorAction,
  type EditorState,
} from './lyrics-editor';

const run = (state: EditorState, ...actions: EditorAction[]) => actions.reduce(editorReducer, state);
const times = (state: EditorState) => state.lines.map((line) => line.timestampMs);
const texts = (state: EditorState) => state.lines.map((line) => line.text);

describe('lyrics editor', () => {
  it('times lines by tapping along and moves to the next line', () => {
    const state = run(
      createEditor(plainToLines('One\n\n  Two  \nThree')),
      { type: 'stamp', index: 0, ms: 1_234.4 },
      { type: 'stamp', index: 1, ms: 2_500 },
    );
    expect(texts(state)).toEqual(['One', 'Two', 'Three']);
    expect(times(state)).toEqual([1_234, 2_500, null]);
    expect(state.selected).toBe(2);
    // Stamping the last line keeps it selected.
    expect(run(state, { type: 'stamp', index: 2, ms: 3_000 }).selected).toBe(2);
  });

  it('nudges timed lines without going below zero', () => {
    const state = run(
      createEditor([
        { timestampMs: 300, text: 'a' },
        { timestampMs: null, text: 'b' },
      ]),
      { type: 'nudge', index: 0, by: -500 },
      { type: 'nudge', index: 1, by: 100 },
    );
    expect(times(state)).toEqual([0, null]);
    expect(state.past).toHaveLength(1);
  });

  it('undoes and redoes, grouping typing into one line as one step', () => {
    let state = createEditor([{ timestampMs: 1_000, text: 'Helo' }]);
    state = run(
      state,
      { type: 'setText', index: 0, text: 'Hell' },
      { type: 'setText', index: 0, text: 'Hello' },
      { type: 'nudge', index: 0, by: 100 },
      { type: 'insertAfter', index: 0 },
    );
    expect(state.lines).toHaveLength(2);
    expect(state.selected).toBe(1);

    state = run(state, { type: 'undo' });
    expect(state.lines).toHaveLength(1);
    state = run(state, { type: 'undo' });
    expect(times(state)).toEqual([1_000]);
    state = run(state, { type: 'undo' });
    expect(texts(state)).toEqual(['Helo']);
    expect(run(state, { type: 'undo' })).toBe(state);

    state = run(state, { type: 'redo' }, { type: 'redo' });
    expect(texts(state)).toEqual(['Hello']);
    expect(times(state)).toEqual([1_100]);
    // A new change drops what could still be redone.
    state = run(state, { type: 'setTime', index: 0, ms: 5 });
    expect(state.future).toEqual([]);
    expect(run(state, { type: 'redo' })).toBe(state);
  });

  it('keeps at least one line and clamps the selection', () => {
    let state = createEditor([
      { timestampMs: 1, text: 'a' },
      { timestampMs: 2, text: 'b' },
    ]);
    state = run(state, { type: 'select', index: 1 }, { type: 'remove', index: 1 });
    expect(texts(state)).toEqual(['a']);
    expect(state.selected).toBe(0);
    expect(run(state, { type: 'remove', index: 0 })).toBe(state);
    expect(run(state, { type: 'move', by: 5 }).selected).toBe(0);
    expect(createEditor([]).lines).toHaveLength(1);
  });

  it('starts from the lyrics as the singer sees them', () => {
    expect(
      editorLinesFrom({
        status: 'SYNCED',
        offsetMs: -1_500,
        plainLyrics: null,
        lines: [
          { position: 0, timestampMs: 1_000, text: 'a' },
          { position: 1, timestampMs: 4_000, text: 'b' },
        ],
      }),
    ).toEqual([
      { timestampMs: 0, text: 'a' },
      { timestampMs: 2_500, text: 'b' },
    ]);
    expect(editorLinesFrom({ status: 'UNSYNCED', offsetMs: 0, plainLyrics: 'x\ny', lines: [] })).toEqual([
      { timestampMs: null, text: 'x' },
      { timestampMs: null, text: 'y' },
    ]);
    expect(editorLinesFrom(null)).toEqual([]);
  });

  it('flags lines out of order and blocks saving untimed lines', () => {
    const state = createEditor([
      { timestampMs: 1_000, text: 'a' },
      { timestampMs: 3_000, text: 'b' },
      { timestampMs: 2_000, text: 'c' },
      { timestampMs: null, text: 'd' },
      { timestampMs: 4_000, text: 'e' },
    ]);
    expect([...outOfOrder(state.lines)]).toEqual([2]);
    expect(toSaveLines(state.lines)).toEqual({ ok: false, reason: '1 line has no time yet' });
    const timed = run(state, { type: 'remove', index: 3 });
    expect(toSaveLines(timed.lines)).toMatchObject({ ok: true });
    expect(previewLines(timed.lines).map((line) => line.text)).toEqual(['a', 'c', 'b', 'e']);
    expect(toSaveLines(createEditor([{ timestampMs: 0, text: ' ' }]).lines)).toEqual({
      ok: false,
      reason: 'The lyrics have no text',
    });
  });

  it('detects unsaved changes by content, not by keys', () => {
    const a = createEditor([{ timestampMs: 1, text: 'x ' }]);
    const b = run(a, { type: 'setText', index: 0, text: 'y' }, { type: 'setText', index: 0, text: 'x' });
    expect(snapshot(b.lines)).toBe(snapshot(a.lines));
  });

  it('formats and parses timestamps', () => {
    expect(formatStamp(65_309)).toBe('1:05.30');
    expect(formatStamp(null)).toBe('–:––.––');
    expect(parseStamp('1:05.3')).toBe(65_300);
    expect(parseStamp('65.25')).toBe(65_250);
    expect(parseStamp('0:07')).toBe(7_000);
    expect(parseStamp('1:75')).toBeNull();
    expect(parseStamp('abc')).toBeNull();
  });

  it('maps keys to shortcuts, leaving text boxes alone', () => {
    const key = (k: string, extra: Partial<KeyboardEvent> = {}) => ({
      key: k,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      ...extra,
    });
    expect(shortcutFor(key(' '), false)).toBe('toggle');
    expect(shortcutFor(key('Enter'), false)).toBe('stamp');
    expect(shortcutFor(key('ArrowLeft', { shiftKey: true }), false)).toBe('earlierMore');
    expect(shortcutFor(key('Z', { ctrlKey: true, shiftKey: true }), false)).toBe('redo');
    expect(shortcutFor(key('z', { metaKey: true }), false)).toBe('undo');
    expect(shortcutFor(key('s', { ctrlKey: true }), true)).toBe('save');
    expect(shortcutFor(key(' '), true)).toBeNull();
    expect(shortcutFor(key('z', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(key('x'), false)).toBeNull();
  });
});
