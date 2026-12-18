/** The deck's VU meters: loudness in decibels, the needle's angle and its inertia. */

/** Scale marks and their angles from vertical, as drawn in docs/design.pen (VU Meter). */
export const VU_MARKS = [
  { vu: -20, label: '20', angle: -48 },
  { vu: -10, label: '10', angle: -32 },
  { vu: -7, label: '7', angle: -22 },
  { vu: -5, label: '5', angle: -13 },
  { vu: -3, label: '3', angle: -4 },
  { vu: -1, label: '1', angle: 6 },
  { vu: 0, label: '0', angle: 14 },
  { vu: 1, label: '+1', angle: 23 },
  { vu: 2, label: '+2', angle: 32 },
  { vu: 3, label: '+3', angle: 44 },
] as const;

/** Where the needle rests without sound, and where it stops at the top. */
export const VU_REST = -52;
export const VU_MAX = 47;

/** 0 VU sits at this level, where the loud parts of a modern mix average out. */
const ZERO_VU_DBFS = -14;

/** The average level of some samples: 0 is silence, 1 full scale. */
export function rmsOf(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** The same in VU. */
export function vuLevel(samples: ArrayLike<number>): number {
  const rms = rmsOf(samples);
  return rms > 0 ? 20 * Math.log10(rms) - ZERO_VU_DBFS : -Infinity;
}

/** The needle's angle from vertical, following the scale's uneven marks. */
export function vuAngle(vu: number): number {
  const first = VU_MARKS[0];
  if (!(vu > first.vu)) {
    // Below the scale the needle falls to its rest over another 20 dB.
    const share = Number.isFinite(vu) ? Math.max(0, (vu - (first.vu - 20)) / 20) : 0;
    return VU_REST + (first.angle - VU_REST) * share;
  }
  for (let index = 1; index < VU_MARKS.length; index += 1) {
    const from = VU_MARKS[index - 1];
    const to = VU_MARKS[index];
    if (vu <= to.vu) return from.angle + ((vu - from.vu) / (to.vu - from.vu)) * (to.angle - from.angle);
  }
  return Math.min(VU_MAX, VU_MARKS[VU_MARKS.length - 1].angle + (vu - 3) * 3);
}

/** A real needle takes about 300 ms to settle; `calm` is for people who asked for less motion. */
export function needleStep(angle: number, target: number, elapsedMs: number, calm = false): number {
  const next = target + (angle - target) * Math.exp(-Math.max(0, elapsedMs) / (calm ? 600 : 65));
  return Math.abs(next - target) < 0.05 ? target : next;
}
