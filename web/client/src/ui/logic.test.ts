import { describe, expect, it } from 'vitest';
import {
  AVATAR_PALETTE,
  artworkBackground,
  avatarColors,
  codeCells,
  initials,
  meterSegments,
  normalizeCode,
  sliderPercent,
  isFullscreenKey,
} from './logic';

describe('meterSegments', () => {
  it('lights segments from the left and colours the top of the scale', () => {
    const peak = meterSegments(23 / 24);
    expect(peak.filter((color) => color === 'green')).toHaveLength(17);
    expect(peak.filter((color) => color === 'amber')).toHaveLength(4);
    expect(peak.filter((color) => color === 'red')).toHaveLength(2);
    expect(peak[23]).toBe('off');
    expect(meterSegments(15 / 24).filter((color) => color !== 'off')).toHaveLength(15);
  });

  it('clamps out-of-range and invalid levels', () => {
    expect(meterSegments(-1).every((color) => color === 'off')).toBe(true);
    expect(meterSegments(Number.NaN).every((color) => color === 'off')).toBe(true);
    expect(meterSegments(4).at(-1)).toBe('red');
    expect(meterSegments(0.5, 10)).toEqual(['green', 'green', 'green', 'green', 'green', 'off', 'off', 'off', 'off', 'off']);
  });
});

describe('party codes', () => {
  it('keeps only code characters, uppercased, up to the length', () => {
    expect(normalizeCode('k7q x42')).toBe('K7QX42');
    expect(normalizeCode('k7q-x42-extra')).toBe('K7QX42');
    expect(normalizeCode('o0i1l')).toBe('');
  });

  it('puts the caret on the next empty box and marks errors on filled boxes', () => {
    expect(codeCells('K7', 6, { focused: true }).map((cell) => cell.state)).toEqual([
      'filled', 'filled', 'focus', 'empty', 'empty', 'empty',
    ]);
    expect(codeCells('K7QX42', 6, { focused: true })[5]).toEqual({ char: '2', state: 'focus' });
    expect(codeCells('K7QX4Z', 6, { error: true }).every((cell) => cell.state === 'error')).toBe(true);
    expect(codeCells('', 6).every((cell) => cell.state === 'empty')).toBe(true);
  });
});

describe('avatars and artwork', () => {
  it('takes initials from the first and last word', () => {
    expect(initials('Bia Ramos')).toBe('BR');
    expect(initials('  mei  van  tanaka ')).toBe('MT');
    expect(initials('Alex')).toBe('AL');
    expect(initials('   ')).toBe('?');
    expect(initials('Élodie')).toBe('ÉL');
  });

  it('picks stable colours from the palette', () => {
    const first = avatarColors('Bia Ramos');
    expect(avatarColors('Bia Ramos')).toEqual(first);
    expect(AVATAR_PALETTE.some(({ text }) => text === first.color)).toBe(true);
    expect(first.background).toMatch(/^#[0-9a-f]{6}40$/);
  });

  it('generates the same cover for the same seed', () => {
    expect(artworkBackground('song-1')).toBe(artworkBackground('song-1'));
    expect(artworkBackground('song-1')).toContain('radial-gradient');
  });
});

describe('sliderPercent', () => {
  it('maps a value into 0–100 and guards an empty range', () => {
    expect(sliderPercent(0.72)).toBeCloseTo(72);
    expect(sliderPercent(150, 0, 100)).toBe(100);
    expect(sliderPercent(5, 10, 10)).toBe(0);
  });
});

describe('isFullscreenKey', () => {
  const press = (over: object = {}) => isFullscreenKey({ key: 'f', ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, ...over });

  it('accepts F alone, in either case', () => {
    expect(press()).toBe(true);
    expect(press({ key: 'F' })).toBe(true);
    expect(press({ key: 'g' })).toBe(false);
  });

  it('leaves browser shortcuts, held keys and typing alone', () => {
    expect(press({ ctrlKey: true })).toBe(false);
    expect(press({ metaKey: true })).toBe(false);
    expect(press({ repeat: true })).toBe(false);
    expect(press({ target: { closest: () => ({}) } })).toBe(false);
    expect(press({ target: { closest: () => null } })).toBe(true);
  });
});
