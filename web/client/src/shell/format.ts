/** Wording and numbers for the shell: sidebar, Playback Bar and party list. */

/** `K7QX42` → `K7Q X42`, the way the design prints party codes. */
export function spacedCode(code: string): string {
  const half = Math.ceil(code.length / 2);
  return code.length > 3 ? `${code.slice(0, half)} ${code.slice(half)}` : code;
}

/** Song positions: `1:12`, `12:05`, `1:02:03`. */
export function clock(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Time left in the song, as `-2:16`. */
export function remaining(position: number, duration: number): string {
  return `-${clock(Math.max(0, (duration || 0) - (position || 0)))}`;
}

/** A running session's stopwatch: `01:42:10`. */
export function stopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/** How long a party ran: `42 min`, `1 h`, `2 h 40`. */
export function runTime(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

/** `8 guests`, `1 guest`. */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** `20:14` in the viewer's locale, 24-hour where the locale allows. */
export function timeOfDay(date: Date, locale?: string): string {
  return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

/** `Sat 13 Dec`; the year only when it isn't this one. */
export function day(date: Date, now: Date, locale?: string): string {
  return date
    .toLocaleDateString(locale, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    })
    .replace(/,/g, '');
}

export interface PartyFacts {
  status: 'OPEN' | 'CLOSED';
  createdAt: string;
  closedAt: string | null;
  guestCount: number;
  activeGuestCount: number;
  queuedCount: number;
  playedCount: number;
}

/**
 * The line under a party's name. Open: `Started 20:14 · running 1 h 42 ·
 * 8 guests · 3 mics live · 6 songs queued`. Closed: `Closed Sat 13 Dec ·
 * 2 h 40 · 14 guests · 31 songs sung`. Mics are known only for the party
 * this tab hosts.
 */
export function partyFacts(party: PartyFacts, now: Date, micsLive?: number, locale?: string): string {
  const started = new Date(party.createdAt);
  if (party.status === 'OPEN')
    return [
      `Started ${timeOfDay(started, locale)}`,
      `running ${runTime(now.getTime() - started.getTime())}`,
      count(party.activeGuestCount, 'guest'),
      micsLive === undefined ? null : `${micsLive} ${micsLive === 1 ? 'mic' : 'mics'} live`,
      `${count(party.queuedCount, 'song')} queued`,
    ]
      .filter(Boolean)
      .join(' · ');
  const closed = party.closedAt ? new Date(party.closedAt) : started;
  return [
    `Closed ${day(closed, now, locale)}`,
    runTime(closed.getTime() - started.getTime()),
    count(party.guestCount, 'guest'),
    `${count(party.playedCount, 'song')} sung`,
  ].join(' · ');
}
