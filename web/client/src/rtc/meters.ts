/** Numbers read from the live connections and the mixer. */

interface StatsEntry {
  id: string;
  type: string;
  selectedCandidatePairId?: string;
  nominated?: boolean;
  state?: string;
  currentRoundTripTime?: number;
}

/**
 * The network round trip to a phone in milliseconds, from the candidate pair
 * the connection uses. Null until the browser has measured one.
 */
export function roundTripMs(stats: { forEach(visit: (entry: StatsEntry) => void): void }): number | null {
  const pairs = new Map<string, StatsEntry>();
  let selected: string | undefined;
  stats.forEach((entry) => {
    if (entry.type === 'candidate-pair') pairs.set(entry.id, entry);
    else if (entry.type === 'transport') selected = entry.selectedCandidatePairId ?? selected;
  });
  // Firefox has no transport entry: the nominated pair that works is the one in use.
  const pair =
    (selected && pairs.get(selected)) || [...pairs.values()].find((entry) => entry.nominated && entry.state === 'succeeded');
  const seconds = pair ? pair.currentRoundTripTime : undefined;
  return seconds === undefined ? null : seconds * 1000;
}

const FLOOR_DB = -48;

/** A meter position from 0 to 1 for a signal's RMS: 0 is silence (below −48 dB), 1 is full scale. */
export function meterPosition(rms: number): number {
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(1, 1 - (20 * Math.log10(rms)) / FLOOR_DB));
}
