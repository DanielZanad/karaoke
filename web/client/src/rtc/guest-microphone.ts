import type { Socket } from 'socket.io-client';
import { roundTripMs } from './meters';
import { ask, newSessionId, type MicConnection, type MicSnapshot, type MicState, type RtcSignal } from '../party/socket';

export type MicPermission = 'unknown' | 'granted' | 'denied' | 'unsupported' | 'insecure';

export interface GuestMicStatus {
  permission: MicPermission;
  enabled: boolean;
  muted: boolean;
  hostMuted: boolean;
  connection: MicConnection;
  mixerAvailable: boolean;
  deviceId: string | null;
  devices: Array<{ deviceId: string; label: string }>;
  error: string | null;
  /** The connection was lost, or could not be made, and is being tried again. */
  reconnecting: boolean;
  /** Network round trip to the host's computer. Null until it is measured. */
  latencyMs: number | null;
}

const LATENCY_POLL_MS = 2_000;

/**
 * Voice processing for singing into a phone near loud speakers: echo
 * cancellation helps against the room mix, automatic gain would pump.
 */
function constraints(deviceId: string | null): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      channelCount: 1,
    },
    video: false,
  };
}

/**
 * A guest phone used as a wireless microphone. Captures audio after an
 * explicit user action, offers it to the host mixer over a direct WebRTC
 * peer connection (Socket.IO carries signaling only), reports state to the
 * party, and recovers from failed ICE, socket reconnects, mixer changes and
 * mobile background/lock interruptions.
 */
export class GuestMicrophone {
  private stream: MediaStream | null = null;
  private pc: RTCPeerConnection | null = null;
  private sessionId: string | null = null;
  private remoteSet = false;
  private pendingRemote: RTCIceCandidateInit[] = [];
  private pendingLocal: RTCIceCandidateInit[] = [];
  private offerSent = false;
  private mixerParticipantId: string | null = null;
  private retryTimer: number | undefined;
  private retryDelay = 2_000;
  private disconnectTimer: number | undefined;
  private wakeLock: WakeLockSentinel | null = null;
  private readonly listeners = new Set<(status: GuestMicStatus) => void>();
  private analyser: AnalyserNode | null = null;
  private meterContext: AudioContext | null = null;
  private samples = new Float32Array(0);
  private latencyTimer: number | undefined;

  status: GuestMicStatus = {
    permission:
      typeof window !== 'undefined' && !window.isSecureContext
        ? 'insecure'
        : typeof navigator.mediaDevices?.getUserMedia === 'function'
          ? 'unknown'
          : 'unsupported',
    enabled: false,
    muted: false,
    hostMuted: false,
    connection: 'IDLE',
    mixerAvailable: false,
    deviceId: null,
    devices: [],
    error: null,
    reconnecting: false,
    latencyMs: null,
  };

  constructor(
    private readonly socket: Socket,
    private readonly selfId: string,
    private readonly iceConfig: () => Promise<RTCConfiguration>,
  ) {
    socket.on('mic:snapshot', this.onSnapshot);
    socket.on('mic:mixer', this.onMixer);
    socket.on('mic:state', this.onState);
    socket.on('rtc:signal', this.onSignal);
    document.addEventListener('visibilitychange', this.onVisibility);
    // The connect-time snapshot may have arrived before this object existed.
    if (socket.connected)
      void socket
        .timeout(5_000)
        .emitWithAck('mic:sync')
        .then((snapshot: MicSnapshot | { error: string }) => {
          if (!('error' in snapshot)) this.onSnapshot(snapshot);
        })
        .catch(() => undefined);
  }

  subscribe(listener: (status: GuestMicStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  /** Must be called from a user gesture (button press) on mobile browsers. */
  async enable(): Promise<void> {
    if (this.status.permission === 'insecure')
      return this.update({ error: 'Microphones need HTTPS. Open the party link with https://.' });
    if (this.status.permission === 'unsupported')
      return this.update({ error: 'This browser cannot capture the microphone.' });
    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints(this.status.deviceId));
    } catch (error) {
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      return this.update({
        permission: denied ? 'denied' : this.status.permission,
        error: denied
          ? 'Microphone permission was denied. Allow it in the browser site settings and try again.'
          : `Could not open the microphone: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    this.watchTrack();
    this.update({ permission: 'granted', enabled: true, muted: false, error: null });
    this.applyMute();
    await this.refreshDevices();
    await this.acquireWakeLock();
    this.startMeter();
    void this.report();
    if (this.mixerParticipantId) void this.negotiate();
  }

  disable(): void {
    window.clearTimeout(this.retryTimer);
    this.closePeer();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    void this.meterContext?.close().catch(() => undefined);
    this.meterContext = null;
    this.analyser = null;
    this.update({ enabled: false, muted: false, connection: 'IDLE', reconnecting: false });
    void this.report();
  }

  setMuted(muted: boolean): void {
    this.update({ muted });
    this.applyMute();
    void this.report();
  }

  async selectDevice(deviceId: string): Promise<void> {
    this.update({ deviceId });
    if (!this.status.enabled) return;
    try {
      const next = await navigator.mediaDevices.getUserMedia(constraints(deviceId));
      const track = next.getAudioTracks()[0];
      const sender = this.pc?.getSenders().find((candidate) => candidate.track?.kind === 'audio');
      // Switching devices does not need renegotiation.
      if (sender) await sender.replaceTrack(track);
      this.stream?.getTracks().forEach((old) => old.stop());
      this.stream = next;
      this.watchTrack();
      this.applyMute();
      this.startMeter();
    } catch (error) {
      this.update({ error: `Could not switch microphone: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  /** Tries the connection to the host again now, instead of after the waiting time. */
  retry(): void {
    if (!this.status.enabled) return;
    this.retryDelay = 2_000;
    void this.negotiate();
  }

  /** Input level as RMS (0 is silence, 1 full scale). */
  rms(): number {
    if (!this.analyser) return 0;
    if (this.samples.length !== this.analyser.fftSize) this.samples = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / this.samples.length);
  }

  destroy(): void {
    this.disable();
    this.socket.off('mic:snapshot', this.onSnapshot);
    this.socket.off('mic:mixer', this.onMixer);
    this.socket.off('mic:state', this.onState);
    this.socket.off('rtc:signal', this.onSignal);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.listeners.clear();
  }

  // --- signaling --------------------------------------------------------

  private readonly onSnapshot = (snapshot: MicSnapshot) => {
    const mine = snapshot.mics.find((mic) => mic.participantId === this.selfId);
    if (mine) this.update({ hostMuted: mine.hostMuted });
    // Sent after every (re)connect: the server forgot our session, so report
    // and renegotiate.
    if (this.status.enabled) void this.report();
    this.applyMixer(snapshot.mixerAvailable, snapshot.mixerParticipantId);
  };

  private readonly onMixer = (event: { mixerAvailable: boolean; mixerParticipantId: string | null }) =>
    this.applyMixer(event.mixerAvailable, event.mixerParticipantId);

  private readonly onState = (event: { mic: MicState }) => {
    if (event.mic.participantId === this.selfId) this.update({ hostMuted: event.mic.hostMuted });
  };

  private readonly onSignal = async (signal: RtcSignal) => {
    const pc = this.pc;
    if (!pc || signal.sessionId !== this.sessionId) return;
    try {
      if (signal.description) {
        await pc.setRemoteDescription(signal.description);
        this.remoteSet = true;
        for (const candidate of this.pendingRemote.splice(0)) await pc.addIceCandidate(candidate);
      } else if (signal.candidate) {
        if (this.remoteSet) await pc.addIceCandidate(signal.candidate);
        else this.pendingRemote.push(signal.candidate);
      }
    } catch (error) {
      console.warn('Signaling failed', error);
      this.scheduleRetry();
    }
  };

  private applyMixer(available: boolean, participantId: string | null): void {
    this.mixerParticipantId = available ? participantId : null;
    this.update({ mixerAvailable: available });
    if (!this.status.enabled) return;
    if (available) void this.negotiate();
    else {
      window.clearTimeout(this.retryTimer);
      this.closePeer();
      this.update({ reconnecting: false });
      this.setConnection('CONNECTING');
    }
  }

  private async negotiate(): Promise<void> {
    window.clearTimeout(this.retryTimer);
    const mixer = this.mixerParticipantId;
    if (!this.stream || !mixer) return;
    this.closePeer();
    const sessionId = newSessionId();
    this.sessionId = sessionId;
    this.setConnection('CONNECTING');
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection(await this.iceConfig());
    } catch (error) {
      this.update({ error: `WebRTC is unavailable: ${String(error)}` });
      return this.scheduleRetry();
    }
    if (this.sessionId !== sessionId) return pc.close();
    this.pc = pc;
    for (const track of this.stream.getAudioTracks()) pc.addTrack(track, this.stream);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || this.pc !== pc) return;
      if (this.offerSent) void this.sendCandidate(sessionId, mixer, candidate.toJSON());
      else this.pendingLocal.push(candidate.toJSON());
    };
    pc.onconnectionstatechange = () => this.onConnectionState(pc);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const ack = await ask(this.socket, 'rtc:signal', {
        targetParticipantId: mixer,
        sessionId,
        description: { type: offer.type, sdp: offer.sdp },
      });
      if (this.pc !== pc) return;
      if ('error' in ack) {
        // The mixer went away: wait for the next `mic:mixer` event instead.
        if (ack.error !== 'MIXER_UNAVAILABLE') this.scheduleRetry();
        return;
      }
      this.offerSent = true;
      for (const candidate of this.pendingLocal.splice(0)) void this.sendCandidate(sessionId, mixer, candidate);
    } catch (error) {
      console.warn('Offer failed', error);
      this.scheduleRetry();
    }
  }

  private async sendCandidate(sessionId: string, mixer: string, candidate: RTCIceCandidateInit) {
    await ask(this.socket, 'rtc:signal', { targetParticipantId: mixer, sessionId, candidate });
  }

  private onConnectionState(pc: RTCPeerConnection): void {
    if (this.pc !== pc) return;
    window.clearTimeout(this.disconnectTimer);
    switch (pc.connectionState) {
      case 'connected':
        this.retryDelay = 2_000;
        this.update({ reconnecting: false });
        this.setConnection('CONNECTED');
        this.watchLatency(pc);
        break;
      case 'failed':
        this.setConnection('FAILED');
        this.scheduleRetry();
        break;
      case 'disconnected':
        // Often transient (Wi-Fi roaming); give ICE a moment to recover.
        // Nobody hears the guest meanwhile, so say so at once.
        this.update({ reconnecting: true });
        this.disconnectTimer = window.setTimeout(() => {
          if (this.pc === pc && pc.connectionState !== 'connected') this.scheduleRetry(0);
        }, 5_000);
        break;
      default:
        break;
    }
  }

  private scheduleRetry(delay = this.retryDelay): void {
    if (!this.status.enabled) return;
    window.clearTimeout(this.retryTimer);
    this.update({ reconnecting: true });
    this.retryTimer = window.setTimeout(() => void this.negotiate(), delay);
    this.retryDelay = Math.min(30_000, this.retryDelay * 2);
  }

  private watchLatency(pc: RTCPeerConnection): void {
    window.clearInterval(this.latencyTimer);
    const read = async () => {
      const latencyMs = await pc.getStats().then(roundTripMs, () => null);
      if (this.pc === pc && latencyMs !== this.status.latencyMs) this.update({ latencyMs });
    };
    void read();
    this.latencyTimer = window.setInterval(() => void read(), LATENCY_POLL_MS);
  }

  private closePeer(): void {
    window.clearTimeout(this.disconnectTimer);
    window.clearInterval(this.latencyTimer);
    if (this.status.latencyMs !== null) this.update({ latencyMs: null });
    this.pc?.close();
    this.pc = null;
    this.sessionId = null;
    this.remoteSet = false;
    this.offerSent = false;
    this.pendingRemote = [];
    this.pendingLocal = [];
  }

  // --- local state ------------------------------------------------------

  private setConnection(connection: MicConnection): void {
    if (this.status.connection === connection) return;
    this.update({ connection });
    void this.report();
  }

  private async report(): Promise<void> {
    await ask(this.socket, 'mic:state', {
      enabled: this.status.enabled,
      muted: this.status.muted,
      connection: this.status.connection,
    });
  }

  private applyMute(): void {
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !this.status.muted;
  }

  private watchTrack(): void {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    track.onended = () => {
      if (!this.status.enabled) return;
      this.update({ error: 'The microphone was interrupted. Keep this page open while singing.' });
    };
  }

  /** Mobile browsers may stop capture or drop the connection in the background. */
  private readonly onVisibility = async () => {
    if (document.visibilityState !== 'visible' || !this.status.enabled) return;
    await this.acquireWakeLock();
    const track = this.stream?.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') {
      await this.selectDevice(this.status.deviceId ?? '');
      this.update({ error: null });
    }
    const state = this.pc?.connectionState;
    if (!this.pc || state === 'failed' || state === 'closed' || state === 'disconnected') void this.negotiate();
  };

  private async acquireWakeLock(): Promise<void> {
    try {
      // Keeps the screen (and so the microphone) on while singing.
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
      }
    } catch {
      // Not supported or not allowed; the UI tells the guest to keep the screen on.
    }
  }

  private startMeter(): void {
    if (!this.stream) return;
    try {
      this.meterContext ??= new AudioContext();
      const analyser = this.meterContext.createAnalyser();
      analyser.fftSize = 1024;
      this.meterContext.createMediaStreamSource(this.stream).connect(analyser);
      this.analyser = analyser;
      void this.meterContext.resume();
    } catch {
      this.analyser = null;
    }
  }

  private async refreshDevices(): Promise<void> {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices())
        .filter((device) => device.kind === 'audioinput')
        .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
      const current = this.stream?.getAudioTracks()[0]?.getSettings().deviceId ?? null;
      this.update({ devices, deviceId: this.status.deviceId ?? current });
    } catch {
      // Device listing is optional.
    }
  }

  private update(patch: Partial<GuestMicStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener(this.status);
  }
}
