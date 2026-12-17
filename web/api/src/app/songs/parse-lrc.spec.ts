import { parseLrc } from './parse-lrc.js';

describe('parseLrc', () => {
  it('ignores metadata and normalizes timestamps, repeated times, and fractions', () => {
    expect(
      parseLrc(
        '[ar:Artist]\n[00:02.5]Later line\n[00:01.25][00:03.250]Repeated line\n[00:60.00]Invalid',
      ),
    ).toEqual([
      { position: 0, timestampMs: 1_250, text: 'Repeated line' },
      { position: 1, timestampMs: 2_500, text: 'Later line' },
      { position: 2, timestampMs: 3_250, text: 'Repeated line' },
    ]);
  });

  it('returns an empty list for unsynchronized or empty lyrics', () => {
    expect(parseLrc('plain text without timestamps')).toEqual([]);
    expect(parseLrc('')).toEqual([]);
    expect(parseLrc('[00:01.00]\n[00:02.00]')).toEqual([]);
  });

  it('keeps instrumental gaps as empty lines, collapsing repeats', () => {
    expect(
      parseLrc(
        '[00:01.00]\n[00:02.00]First\n[00:05.00]\n[00:06.00]\n[00:09.00]Second\n[00:12.00]',
      ),
    ).toEqual([
      { position: 0, timestampMs: 2_000, text: 'First' },
      { position: 1, timestampMs: 5_000, text: '' },
      { position: 2, timestampMs: 9_000, text: 'Second' },
    ]);
  });

  it('accepts colon fractions, CRLF and minutes above 59', () => {
    expect(parseLrc('[00:06:50]Colon\r\n[61:00.00]Long song')).toEqual([
      { position: 0, timestampMs: 6_500, text: 'Colon' },
      { position: 1, timestampMs: 3_660_000, text: 'Long song' },
    ]);
  });

  it('applies the offset tag and never produces negative times', () => {
    expect(parseLrc('[offset:+500]\n[00:00.20]Start\n[00:02.00]Next')).toEqual([
      { position: 0, timestampMs: 0, text: 'Start' },
      { position: 1, timestampMs: 1_500, text: 'Next' },
    ]);
    expect(parseLrc('[offset:-250]\n[00:01.00]Late')).toEqual([
      { position: 0, timestampMs: 1_250, text: 'Late' },
    ]);
  });

  it('strips enhanced word-level tags from display text', () => {
    expect(parseLrc('[00:07.00]<00:07.20>word <00:07.50>level')).toEqual([
      { position: 0, timestampMs: 7_000, text: 'word level' },
    ]);
  });

  it('drops credit lines but keeps sung lines that start the same way', () => {
    expect(
      parseLrc(
        '[00:00.00]Song - Artist\n[00:00.29]Lyrics by：A/B\n[00:00.64]Produced by: C\n[00:00.80]作曲 : D\n[00:01.06]Music is my life\n[00:02.00]Written in the stars',
      ).map((line) => line.text),
    ).toEqual(['Music is my life', 'Written in the stars']);
  });

  it('drops a "Title - Artist" header at 0:00 but keeps sung lines with dashes', () => {
    expect(
      parseLrc(
        '[00:00.00]Wink Wink (Explicit) - Charli xcx\n[00:01.06]I used to lick cream\n[00:04.00]Up - down - all around',
      ).map((line) => [line.timestampMs, line.text]),
    ).toEqual([
      [1_060, 'I used to lick cream'],
      [4_000, 'Up - down - all around'],
    ]);
    expect(parseLrc('[00:02.00]Left - right').map((line) => line.text)).toEqual(
      ['Left - right'],
    );
  });
});
