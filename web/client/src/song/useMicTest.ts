import { useCallback, useEffect, useRef, useState } from 'react';
import { hostMicProblem, listMics, loadHostMic, openHostMic, saveHostMic } from '../rtc/hostMic';

/** The part of the song page's mixer that plays the microphone. */
export interface MicInput {
  connectMic(stream: MediaStream, volume: number): void;
  disconnectMic(): void;
  setMicVolume(volume: number): void;
  /** Signal level before the volume, as RMS. */
  micRms(): number;
}

export interface MicTest {
  on: boolean;
  busy: boolean;
  error: string | null;
  devices: Array<{ deviceId: string; label: string }>;
  deviceId: string | null;
  volume: number;
  /** Call from a click: it may ask for permission, and starts the sound. */
  turnOn: () => void;
  turnOff: () => void;
  clearError: () => void;
  choose: (deviceId: string) => void;
  setVolume: (volume: number) => void;
  rms: () => number;
}

const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

/** The host's microphone over the song: sing along and hear how the party will sound. */
export function useMicTest(mixer: () => MicInput): MicTest {
  const [saved] = useState(loadHostMic);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MicTest['devices']>([]);
  const [deviceId, setDeviceId] = useState(saved.deviceId);
  const [volume, setVolumeLevel] = useState(saved.volume);
  const level = useRef(saved.volume);
  const stream = useRef<MediaStream | null>(null);
  const input = useRef<MicInput | null>(null);
  // Bumped by every change, so a late permission answer can't turn the mic back on.
  const turn = useRef(0);

  const turnOff = useCallback(() => {
    turn.current++;
    input.current?.disconnectMic();
    stop(stream.current);
    stream.current = null;
    setOn(false);
    setBusy(false);
  }, []);
  useEffect(
    () => () => {
      turn.current++;
      stop(stream.current);
      stream.current = null;
    },
    [],
  );

  const open = useCallback(
    async (wanted: string | null) => {
      const mine = ++turn.current;
      setBusy(true);
      setError(null);
      input.current = mixer();
      try {
        const next = await openHostMic(wanted);
        if (turn.current !== mine) return stop(next);
        stop(stream.current);
        stream.current = next;
        input.current.connectMic(next, level.current);
        const [track] = next.getAudioTracks();
        track.onended = () => {
          if (stream.current !== next) return;
          turnOff();
          setError('The microphone was disconnected.');
        };
        setDeviceId(track.getSettings().deviceId ?? wanted);
        // Only a microphone that works is remembered.
        saveHostMic({ deviceId: wanted });
        setOn(true);
        const found = await listMics();
        if (turn.current === mine) setDevices(found);
      } catch (caught) {
        if (turn.current !== mine) return;
        setError(hostMicProblem(caught));
        // The one before is still playing.
        setDeviceId(stream.current?.getAudioTracks()[0]?.getSettings().deviceId ?? null);
      } finally {
        if (turn.current === mine) setBusy(false);
      }
    },
    [mixer, turnOff],
  );

  const turnOn = useCallback(() => void open(loadHostMic().deviceId), [open]);
  const choose = useCallback(
    (next: string) => {
      setDeviceId(next);
      void open(next);
    },
    [open],
  );
  const clearError = useCallback(() => setError(null), []);
  const setVolume = useCallback((next: number) => {
    level.current = next;
    setVolumeLevel(next);
    saveHostMic({ volume: next });
    input.current?.setMicVolume(next);
  }, []);
  const rms = useCallback(() => input.current?.micRms() ?? 0, []);

  return { on, busy, error, devices, deviceId, volume, turnOn, turnOff, clearError, choose, setVolume, rms };
}
