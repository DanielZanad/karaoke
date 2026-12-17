import { parseTranscript, transcriptToLrc } from './transcript.js';

describe('parseTranscript', () => {
  const valid = {
    contractVersion: 1,
    language: 'en',
    model: 'small',
    lines: [
      { startMs: 9_320, text: ' Second line ' },
      { startMs: 5_830, text: 'First line' },
    ],
  };

  it('accepts transcript.v1, trimming text and ordering lines by time', () => {
    expect(parseTranscript(valid)).toEqual({
      language: 'en',
      model: 'small',
      lines: [
        { startMs: 5_830, text: 'First line' },
        { startMs: 9_320, text: 'Second line' },
      ],
    });
  });

  it.each([
    ['an unknown field', { ...valid, extra: true }],
    ['another version', { ...valid, contractVersion: 2 }],
    ['a negative start', { ...valid, lines: [{ startMs: -1, text: 'x' }] }],
    ['an empty line', { ...valid, lines: [{ startMs: 0, text: '  ' }] }],
    ['a fractional start', { ...valid, lines: [{ startMs: 1.5, text: 'x' }] }],
    ['no model', { ...valid, model: '' }],
    ['not an object', [valid]],
  ])('rejects %s', (_case, value) => {
    expect(parseTranscript(value)).toBeNull();
  });
});

describe('transcriptToLrc', () => {
  it('writes [mm:ss.xx] timestamps', () => {
    expect(
      transcriptToLrc([
        { startMs: 5_834, text: 'First' },
        { startMs: 65_120, text: 'Second' },
      ]),
    ).toBe('[00:05.83]First\n[01:05.12]Second');
  });
});
