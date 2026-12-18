import { describe, expect, it } from 'vitest';
import type { LyricsVersionSummary } from '../api';
import {
  createEditor,
  editorLinesFrom,
  editorReducer,
  editorSubtitle,
  formatStamp,
  nextVersion,
  outOfOrder,
  parseStamp,
  plainToLines,
  previewLines,
  shortcutFor,
  toSaveLines,
  unsavedChanges,
  versionMeta,
  versionTitle,
  type EditorAction,
  type EditorState,
} from './editor';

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
    expect([...outOfOrder(state.lines)]).toEqual([[2, 1]]);
    expect(toSaveLines(state.lines)).toEqual({ ok: false, reason: '1 line has no time yet' });
    const timed = run(state, { type: 'remove', index: 3 });
    expect(toSaveLines(timed.lines)).toMatchObject({ ok: true });
    expect(previewLines(timed.lines).map((line) => line.text)).toEqual(['a', 'c', 'b', 'e']);
    expect(toSaveLines(createEditor([{ timestampMs: 0, text: ' ' }]).lines)).toEqual({
      ok: false,
      reason: 'The lyrics have no text',
    });
  });

  it('counts unsaved changes by line, and none when a change is undone by hand', () => {
    const a = createEditor([{ timestampMs: 1, text: 'x ' }, { timestampMs: 2, text: 'z' }]);
    const back = run(a, { type: 'setText', index: 0, text: 'y' }, { type: 'setText', index: 0, text: 'x' });
    expect(unsavedChanges(a.lines, back.lines)).toBe(0);
    const twice = run(a, { type: 'nudge', index: 0, by: 100 }, { type: 'nudge', index: 0, by: 100 });
    expect(unsavedChanges(a.lines, twice.lines)).toBe(1);
    const replaced = run(twice, { type: 'insertAfter', index: 0 }, { type: 'remove', index: 2 });
    expect(unsavedChanges(a.lines, replaced.lines)).toBe(3);
    expect(unsavedChanges(a.lines, run(replaced, { type: 'undo' }, { type: 'undo' }, { type: 'undo' }, { type: 'undo' }).lines)).toBe(0);
  });

  it('counts only the new lines when a song had no lyrics', () => {
    const blank = createEditor([]);
    expect(unsavedChanges(blank.lines, run(blank, { type: 'load', lines: plainToLines('a\nb') }).lines)).toBe(2);
  });

  it('formats and parses timestamps', () => {
    expect(formatStamp(65_309)).toBe('01:05.30');
    expect(formatStamp(null)).toBe('--:--.--');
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

describe('versions', () => {
  const version = (number: number, provider: string, over: Partial<LyricsVersionSummary> = {}): LyricsVersionSummary => ({
    id: `v${number}`,
    number,
    provider,
    providerId: null,
    status: 'SYNCED',
    language: null,
    offsetMs: 0,
    note: null,
    basedOnVersionId: null,
    createdBy: null,
    createdAt: '2026-12-18T20:41:00',
    lineCount: 36,
    firstLineMs: 4_130,
    preview: [],
    ...over,
  });
  const lrclib = version(1, 'LRCLIB', { providerId: '36368911' });
  const first = version(2, 'EDIT', { basedOnVersionId: 'v1' });
  const second = version(3, 'EDIT', { basedOnVersionId: 'v2' });

  it('names the version and the lyrics it goes back to', () => {
    const all = [second, first, lrclib];
    expect(editorSubtitle(all, 'v3')).toBe('Editing v3, based on LRCLIB #36368911. Saving makes a new version; the original stays.');
    expect(editorSubtitle(all, 'v1')).toBe('Editing v1, LRCLIB #36368911. Saving makes a new version; the original stays.');
    expect(editorSubtitle([version(1, 'TRANSCRIPT')], 'v1')).toContain('the vocals transcript');
    expect(editorSubtitle([version(1, 'EDIT')], 'v1')).toContain('Editing v1, lyrics timed by hand. Saving makes a new version; this one stays.');
    expect(editorSubtitle([], null)).toContain('no saved lyrics yet');
  });

  it('survives versions that point at each other', () => {
    const loop = [version(1, 'EDIT', { basedOnVersionId: 'v2' }), version(2, 'EDIT', { basedOnVersionId: 'v1' })];
    expect(editorSubtitle(loop, 'v1')).toContain('Editing v1');
  });

  it('describes each version', () => {
    const now = new Date('2026-12-18T21:00:00');
    expect([lrclib, second, version(4, 'TRANSCRIPT')].map(versionTitle)).toEqual(['v1 · LRCLIB', 'v3 · edited', 'v4 · transcript']);
    expect(versionMeta(version(2, 'EDIT', { createdBy: 'Alex', note: 'offset for the intro', offsetMs: -500 }), now, 'en-GB')).toBe(
      'Today 20:41 · Alex · 36 lines · shift −0.5 s · “offset for the intro”',
    );
    expect(versionMeta(lrclib, new Date('2026-12-20T09:00:00'), 'en-GB')).toBe('Fri 18 Dec 20:41 · 36 lines');
  });

  it('numbers the next version after the highest', () => {
    expect(nextVersion([first, second, lrclib])).toBe(4);
    expect(nextVersion([])).toBe(1);
  });
});
