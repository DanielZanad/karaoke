/** Pure helpers behind the design-system components (src/ui). */

export type SegmentColor = 'green' | 'amber' | 'red' | 'off';

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/**
 * The segments of a level meter for a level from 0 to 1. The top of the scale
 * turns amber, then red, like the design's "peak" meter (24 segments: 17
 * green, 4 amber, 3 red).
 */
export function meterSegments(level: number, count = 24): SegmentColor[] {
  const lit = Math.round(clamp01(level) * count);
  const greenEnd = Math.round((count * 17) / 24);
  const amberEnd = Math.round((count * 21) / 24);
  return Array.from({ length: count }, (_, index) => {
    if (index >= lit) return 'off';
    if (index < greenEnd) return 'green';
    return index < amberEnd ? 'amber' : 'red';
  });
}

/** Party codes: 6 characters from the API's alphabet (no 0, O, 1, I or L). */
export const PARTY_CODE_LENGTH = 6;
const CODE_CHARACTERS = /[ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g;

/** Uppercases typed or pasted text and keeps only characters a code can hold. */
export function normalizeCode(raw: string, length = PARTY_CODE_LENGTH): string {
  return (raw.toUpperCase().match(CODE_CHARACTERS) ?? []).join('').slice(0, length);
}

export type CodeCellState = 'empty' | 'filled' | 'focus' | 'error';

/** What each box of a code field shows. The caret sits on the next empty box (or the last one). */
export function codeCells(
  value: string,
  length: number,
  options: { focused?: boolean; error?: boolean } = {},
): Array<{ char: string; state: CodeCellState }> {
  const caret = Math.min(value.length, length - 1);
  return Array.from({ length }, (_, index) => {
    const char = value[index] ?? '';
    if (options.error && char) return { char, state: 'error' };
    if (options.focused && index === caret) return { char, state: 'focus' };
    return { char, state: char ? 'filled' : 'empty' };
  });
}

/** Two letters for an avatar: first and last word ("Bia Ramos" → "BR"), or the first two letters. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = (word: string) => Array.from(word.normalize('NFC'));
  if (words.length === 1) return letters(words[0]).slice(0, 2).join('').toUpperCase();
  return (letters(words[0])[0] + letters(words[words.length - 1])[0]).toUpperCase();
}

function hash(seed: string): number {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/** Avatar colours: a translucent fill, a stronger ring and light initials. */
export const AVATAR_PALETTE = [
  { base: '#2ba6a0', text: '#9fe0d6' },
  { base: '#8b6fe8', text: '#cfc2ff' },
  { base: '#d9577a', text: '#ffc2d2' },
  { base: '#d99a3a', text: '#ffdca3' },
  { base: '#4a86e8', text: '#bcd4ff' },
  { base: '#8fae3a', text: '#dcefa8' },
] as const;

export function avatarColors(seed: string): { background: string; border: string; color: string } {
  const { base, text } = AVATAR_PALETTE[hash(seed) % AVATAR_PALETTE.length];
  return { background: `${base}40`, border: `${base}80`, color: text };
}

/** Artwork palettes (dark, mid, light), matching the design's placeholder covers. */
export const ARTWORK_PALETTES = [
  ['#0b2a1c', '#1ed760', '#86c99a'],
  ['#1b1035', '#7c5ce0', '#b9a3ff'],
  ['#2a1708', '#e39b3a', '#f5c46b'],
  ['#2a0a18', '#e0457b', '#ff9bc0'],
  ['#06201f', '#2cc0b0', '#8ff0e0'],
  ['#061226', '#2d6be0', '#8fb4ff'],
  ['#2a0e08', '#ff6b4a', '#ffb59b'],
] as const;

/**
 * A generated cover for songs without a thumbnail (uploads): layered radial
 * gradients from a palette picked by the seed, so the same song always gets
 * the same cover.
 */
export function artworkBackground(seed: string): string {
  const value = hash(seed);
  const [dark, mid, light] = ARTWORK_PALETTES[value % ARTWORK_PALETTES.length];
  const x = 30 + (value % 41);
  const y = 30 + ((value >>> 8) % 41);
  return [
    `radial-gradient(circle at ${x}% ${y}%, ${light}b3 0%, ${light}00 55%)`,
    `radial-gradient(circle at ${100 - x}% ${100 - y}%, ${mid}cc 0%, ${mid}00 70%)`,
    `linear-gradient(135deg, ${dark} 5%, ${mid} 55%, ${dark} 100%)`,
  ].join(', ');
}

export type BadgeStatus =
  | 'ready'
  | 'processing'
  | 'downloading'
  | 'queued'
  | 'failed'
  | 'unavailable'
  | 'live'
  | 'paused'
  | 'muted'
  | 'connecting'
  | 'offline'
  | 'closed';

/** Default label of each status badge (the design's wording). */
export const BADGE_LABELS: Record<BadgeStatus, string> = {
  ready: 'Ready',
  processing: 'Separating vocals',
  downloading: 'Downloading',
  queued: 'Queued',
  failed: 'Failed',
  unavailable: 'Not available',
  live: 'Live',
  paused: 'Paused',
  muted: 'Muted',
  connecting: 'Connecting',
  offline: 'Disconnected',
  closed: 'Closed',
};

/** Slider position as a percentage of its range, for the filled part of the track. */
export function sliderPercent(value: number, min = 0, max = 1): number {
  if (!(max > min)) return 0;
  return clamp01((value - min) / (max - min)) * 100;
}

/** F on its own, outside text fields. */
export function isFullscreenKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat' | 'target'>): boolean {
  if (event.key.toLowerCase() !== 'f' || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return false;
  const field = event.target as { closest?: (selector: string) => unknown } | null;
  return !field?.closest?.('input:not([type="range"], [type="checkbox"]), textarea, select, [contenteditable]');
}
