import { describe, expect, it } from 'vitest';
import { clock, count, day, partyFacts, remaining, runTime, spacedCode, stopwatch, timeOfDay } from './format';
import { legacyRedirect, navTargets, selectedNav } from './nav';

describe('shell wording', () => {
  it('prints codes, positions and durations like the design', () => {
    expect(spacedCode('K7QX42')).toBe('K7Q X42');
    expect(spacedCode('ABCD')).toBe('AB CD');
    expect(spacedCode('ABC')).toBe('ABC');
    expect(clock(72.9)).toBe('1:12');
    expect(clock(3723)).toBe('1:02:03');
    expect(clock(Number.NaN)).toBe('0:00');
    expect(remaining(72, 208)).toBe('-2:16');
    expect(remaining(300, 208)).toBe('-0:00');
    expect(stopwatch(((1 * 60 + 42) * 60 + 10) * 1000)).toBe('01:42:10');
    expect(runTime(42 * 60_000)).toBe('42 min');
    expect(runTime(60 * 60_000)).toBe('1 h');
    expect(runTime(160 * 60_000)).toBe('2 h 40');
    expect(runTime(65 * 60_000)).toBe('1 h 05');
    expect(count(1, 'guest')).toBe('1 guest');
    expect(count(8, 'guest')).toBe('8 guests');
  });

  it('dates parties in the viewer’s locale', () => {
    const now = new Date(2026, 11, 17, 21, 0);
    expect(timeOfDay(new Date(2026, 11, 17, 20, 14), 'en-GB')).toBe('20:14');
    expect(day(new Date(2026, 11, 13), now, 'en-GB')).toBe('Sun 13 Dec');
    expect(day(new Date(2025, 11, 13), now, 'en-GB')).toBe('Sat 13 Dec 2025');
  });

  it('sums up open and closed parties', () => {
    const now = new Date(2026, 11, 17, 21, 56);
    const open = {
      status: 'OPEN' as const,
      createdAt: new Date(2026, 11, 17, 20, 14).toISOString(),
      closedAt: null,
      guestCount: 9,
      activeGuestCount: 8,
      queuedCount: 6,
      playedCount: 2,
    };
    expect(partyFacts(open, now, 3, 'en-GB')).toBe(
      'Started 20:14 · running 1 h 42 · 8 guests · 3 mics live · 6 songs queued',
    );
    // Mics are unknown for a party this tab doesn't host.
    expect(partyFacts({ ...open, queuedCount: 1 }, now, undefined, 'en-GB')).toBe(
      'Started 20:14 · running 1 h 42 · 8 guests · 1 song queued',
    );
    const closed = {
      ...open,
      status: 'CLOSED' as const,
      createdAt: new Date(2026, 11, 13, 20, 0).toISOString(),
      closedAt: new Date(2026, 11, 13, 22, 40).toISOString(),
      guestCount: 14,
      playedCount: 31,
    };
    expect(partyFacts(closed, now, undefined, 'en-GB')).toBe('Closed Sun 13 Dec · 2 h 40 · 14 guests · 31 songs sung');
  });
});

describe('sidebar navigation', () => {
  it('sends Now Playing and Queue to the party, or to the party list without one', () => {
    expect(navTargets('p1')).toMatchObject({ now: '/party/p1', queue: '/party/p1#queue', library: '/' });
    expect(navTargets(null)).toMatchObject({ now: '/parties', queue: '/parties' });
  });

  it('highlights the entry of the current page', () => {
    expect(selectedNav('/', '')).toBe('library');
    expect(selectedNav('/songs/s1/lyrics', '')).toBe('library');
    expect(selectedNav('/search', '')).toBe('search');
    expect(selectedNav('/parties', '')).toBe('parties');
    expect(selectedNav('/party/p1', '')).toBe('now');
    expect(selectedNav('/party/p1', '#queue')).toBe('queue');
    expect(selectedNav('/elsewhere', '')).toBeNull();
  });

  it('redirects links from before the redesign', () => {
    expect(legacyRedirect('/', '?song=abc')).toBe('/songs/abc');
    expect(legacyRedirect('/', '?song=abc&edit=lyrics')).toBe('/songs/abc/lyrics');
    expect(legacyRedirect('/', '')).toBeNull();
    expect(legacyRedirect('/parties', '?song=abc')).toBeNull();
  });
});
