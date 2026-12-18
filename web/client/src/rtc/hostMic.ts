/**
 * The host's own microphone, shared by the song page's test and the party's
 * mixer: the same processing, and the microphone and volume chosen in one are
 * kept for the other.
 */

export interface HostMicSettings {
  /** Null for the system's default microphone. */
  deviceId: string | null;
  volume: number;
}

const KEY = 'karaoke.hostMic';
export const MAX_MIC_VOLUME = 1.5;
const DEFAULTS: HostMicSettings = { deviceId: null, volume: 0.8 };

/** Settings from storage; anything missing or broken falls back to the defaults. */
export function parseHostMic(raw: string | null): HostMicSettings {
  let saved: unknown = null;
  try {
    saved = JSON.parse(raw ?? 'null');
  } catch {
    // Not ours, or damaged: start over.
  }
  const { deviceId, volume } = (saved ?? {}) as Partial<Record<keyof HostMicSettings, unknown>>;
  return {
    deviceId: typeof deviceId === 'string' && deviceId ? deviceId : DEFAULTS.deviceId,
    volume: typeof volume === 'number' && volume >= 0 && volume <= MAX_MIC_VOLUME ? volume : DEFAULTS.volume,
  };
}

export const loadHostMic = (): HostMicSettings => parseHostMic(localStorage.getItem(KEY));

export function saveHostMic(patch: Partial<HostMicSettings>): void {
  localStorage.setItem(KEY, JSON.stringify({ ...loadHostMic(), ...patch }));
}

/** Opens a microphone. A chosen one that is unplugged gives way to the default. */
export async function openHostMic(deviceId = loadHostMic().deviceId): Promise<MediaStream> {
  // Missing on plain http, except on localhost.
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'SecurityError');
  const voice = { echoCancellation: true, noiseSuppression: true, autoGainControl: false };
  if (deviceId) {
    try {
      // `exact`: browsers may ignore a mere preference.
      return await navigator.mediaDevices.getUserMedia({ audio: { ...voice, deviceId: { exact: deviceId } } });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: voice });
}

const isMissing = (error: unknown) => ['OverconstrainedError', 'NotFoundError'].includes((error as Error | null)?.name ?? '');

/** The microphones to choose from. Browsers only name them once one is allowed. */
export async function listMics(): Promise<Array<{ deviceId: string; label: string }>> {
  return (await navigator.mediaDevices.enumerateDevices())
    .filter((device) => device.kind === 'audioinput' && device.deviceId)
    .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
}

/** Why a microphone couldn't be opened, and what to do about it. */
export function hostMicProblem(error: unknown): string {
  const { name = '', message = '' } = (error ?? {}) as Partial<Error>;
  if (name === 'NotAllowedError') return 'The microphone is blocked for this site. Allow it next to the address, then try again.';
  if (name === 'NotFoundError') return 'No microphone was found. Connect one and try again.';
  if (name === 'NotReadableError') return 'Another program is using the microphone. Close it and try again.';
  if (name === 'SecurityError') return 'Microphones need a secure address: open the app with https:// or on localhost.';
  return `The microphone could not be used${message ? `: ${message}` : '.'}`;
}

/** Evens out voices before they join the music. */
export function voiceCompressor(context: BaseAudioContext): DynamicsCompressorNode {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -18;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;
  return compressor;
}
