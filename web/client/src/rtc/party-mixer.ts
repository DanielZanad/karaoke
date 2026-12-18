import type { Socket } from 'socket.io-client';
import { ask, type MicSnapshot, type MicState, type RtcSignal } from '../party/socket';
import { loadHostMic, openHostMic, saveHostMic, voiceCompressor } from './hostMic';
import { meterPosition, roundTripMs } from './meters';

/** How often the round trip to each phone is measured. */
const LATENCY_POLL_MS = 2_000;

export type MixerBus = 'music' | 'voices' | 'master';
export interface MixerLevels {
  music: number;
  guide: number;
  voices: number;
  master: number;
  hostMic: number;
}

interface Peer {
  participantId: string;
  sessionId: string;
  pc: RTCPeerConnection;
  remoteSet: boolean;
  pendingRemote: RTCIceCandidateInit[];
  gain: GainNode;
  analyser: AnalyserNode;
  source: MediaStreamAudioSourceNode | null;
  /** Chrome only feeds remote WebRTC audio to Web Audio if an element plays it. */
  sink: HTMLAudioElement | null;
  latencyMs: number | null;
}

export interface MixerPeerState {
  participantId: string;
  connection: RTCPeerConnectionState;
  receiving: boolean;
}

/**
 * The host's live mixer (Web Audio API). Graph:
 *
 *   instrumental <audio> ──► instrumentalGain ─────────────────────┐
 *   guide vocal <audio> ───► guideGain ────────────────────────────┤
 *   guest stream ──► gain (volume/mute) ──┐                         ├─► master ─► speakers
 *   guest stream ──► gain ────────────────┼─► voiceBus ─► compressor┘
 *   host mic ──────► hostMicGain ─────────┘
 *
 * Each guest has an independent chain fed by a direct WebRTC connection.
 * The mixer answers guest offers relayed over Socket.IO; it never sends audio
 * back. One host tab at a time owns the mixer (`mic:claim-mixer`).
 */
export class PartyMixer {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly instrumentalGain: GainNode;
  private readonly guideGain: GainNode;
  private readonly voiceBus: GainNode;
  private readonly hostMicGain: GainNode;
  private instrumentalElement: HTMLAudioElement | null = null;
  private instrumentalSource: MediaElementAudioSourceNode | null = null;
  private guideElement: HTMLAudioElement | null = null;
  private readonly meters: Record<MixerBus, AnalyserNode>;
  /** Fader positions, kept here so they outlive the panel that shows them. */
  readonly levels: MixerLevels = { music: 1, guide: 0, voices: 1, master: 1, hostMic: loadHostMic().volume };
  private latencyTimer: ReturnType<typeof setInterval> | undefined;
  private hostMicStream: MediaStream | null = null;
  private hostMicSource: MediaStreamAudioSourceNode | null = null;
  private readonly peers = new Map<string, Peer>();
  private readonly volumes = new Map<string, number>();
  private readonly hostMuted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private active = false;

  constructor(
    private readonly socket: Socket,
    private readonly iceConfig: () => Promise<RTCConfiguration>,
  ) {
    this.context = new AudioContext({ latencyHint: 'interactive' });
    this.master = this.context.createGain();
    this.master.connect(this.context.destination);
    this.instrumentalGain = this.context.createGain();
    this.instrumentalGain.connect(this.master);
    this.guideGain = this.context.createGain();
    this.guideGain.gain.value = this.levels.guide;
    this.guideGain.connect(this.master);
    const compressor = voiceCompressor(this.context);
    compressor.connect(this.master);
    this.voiceBus = this.context.createGain();
    this.voiceBus.connect(compressor);
    this.hostMicGain = this.context.createGain();
    this.hostMicGain.gain.value = this.levels.hostMic;
    this.hostMicGain.connect(this.voiceBus);
    const meter = (bus: AudioNode) => {
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 2048;
      bus.connect(analyser);
      return analyser;
    };
    this.meters = { music: meter(this.instrumentalGain), voices: meter(compressor), master: meter(this.master) };
  }

  /** Call from a user gesture: resumes audio and takes over as the party mixer. */
  async start(): Promise<void> {
    await this.context.resume();
    if (!this.active) {
      this.active = true;
      this.socket.on('rtc:signal', this.onSignal);
      this.socket.on('connect', this.claim);
      this.socket.on('mic:removed', this.onRemoved);
      this.socket.on('mic:state', this.onMicState);
      this.socket.on('mic:snapshot', this.onMicSnapshot);
      this.latencyTimer = setInterval(() => void this.measureLatency(), LATENCY_POLL_MS);
    }
    await this.claim();
  }

  /** Another host tab took over: release the guests (they reconnect to it). */
  standDown(): void {
    this.active = false;
    clearInterval(this.latencyTimer);
    this.socket.off('rtc:signal', this.onSignal);
    this.socket.off('connect', this.claim);
    this.socket.off('mic:removed', this.onRemoved);
    this.socket.off('mic:state', this.onMicState);
    this.socket.off('mic:snapshot', this.onMicSnapshot);
    for (const id of this.peers.keys()) this.removePeer(id);
    this.changed();
  }

  get isActive(): boolean {
    return this.active;
  }

  async close(): Promise<void> {
    this.standDown();
    this.disableHostMic();
    await this.context.close().catch(() => undefined);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Routes the instrumental player through the mixer (once per element). */
  attachInstrumental(element: HTMLAudioElement): void {
    if (this.instrumentalElement === element) return;
    this.instrumentalSource?.disconnect();
    this.instrumentalElement = element;
    this.instrumentalSource = this.context.createMediaElementSource(element);
    this.instrumentalSource.connect(this.instrumentalGain);
  }

  /** Routes the guide vocal's element through the mixer (once per element). */
  attachGuide(element: HTMLAudioElement): void {
    if (this.guideElement === element) return;
    this.guideElement = element;
    this.context.createMediaElementSource(element).connect(this.guideGain);
  }

  setLevel(fader: keyof MixerLevels, value: number): void {
    this.levels[fader] = value;
    if (fader === 'hostMic') saveHostMic({ volume: value });
    const gain = {
      music: this.instrumentalGain,
      guide: this.guideGain,
      voices: this.voiceBus,
      master: this.master,
      hostMic: this.hostMicGain,
    }[fader];
    gain.gain.setTargetAtTime(value, this.context.currentTime, 0.02);
    this.changed();
  }

  /** Meter position 0..1 of what passes a fader, after the fader. */
  busLevel(bus: MixerBus): number {
    return meterPosition(rms(this.meters[bus]));
  }

  volume(participantId: string): number {
    return this.volumes.get(participantId) ?? 1;
  }

  isHostMuted(participantId: string): boolean {
    return this.hostMuted.has(participantId);
  }

  setGuestVolume(participantId: string, value: number): void {
    this.volumes.set(participantId, value);
    this.applyGain(participantId);
    this.changed();
  }

  /** Silences a guest at the mixer and tells everyone (the guest sees why). */
  setGuestMuted(participantId: string, muted: boolean): void {
    if (muted) this.hostMuted.add(participantId);
    else this.hostMuted.delete(participantId);
    this.applyGain(participantId);
    void ask(this.socket, 'mic:moderate', { participantId, hostMuted: muted });
    this.changed();
  }

  /** Signal level 0..1 of a guest, measured before volume and mute. */
  level(participantId: string): number {
    const analyser = this.peers.get(participantId)?.analyser;
    return analyser ? voiceLevel(analyser) : 0;
  }

  hostMicLevel(): number {
    return this.hostMicAnalyser ? voiceLevel(this.hostMicAnalyser) : 0;
  }

  /** The network round trip to a guest's phone, once measured. */
  latency(participantId: string): number | null {
    return this.peers.get(participantId)?.latencyMs ?? null;
  }

  private async measureLatency(): Promise<void> {
    let changed = false;
    await Promise.all(
      [...this.peers.values()].map(async (peer) => {
        const measured = peer.pc.connectionState === 'connected' ? await peer.pc.getStats().then(roundTripMs, () => null) : null;
        const next = measured === null ? null : Math.round(measured);
        changed ||= next !== peer.latencyMs;
        peer.latencyMs = next;
      }),
    );
    if (changed) this.changed();
  }

  peerStates(): MixerPeerState[] {
    return [...this.peers.values()].map((peer) => ({
      participantId: peer.participantId,
      connection: peer.pc.connectionState,
      receiving: !!peer.source,
    }));
  }

  // --- host microphone --------------------------------------------------

  private hostMicAnalyser: AnalyserNode | null = null;

  async enableHostMic(): Promise<void> {
    this.disableHostMic();
    // The song page's microphone test may have changed it meanwhile.
    this.setLevel('hostMic', loadHostMic().volume);
    this.hostMicStream = await openHostMic();
    this.hostMicSource = this.context.createMediaStreamSource(this.hostMicStream);
    this.hostMicAnalyser = this.context.createAnalyser();
    this.hostMicAnalyser.fftSize = 1024;
    this.hostMicSource.connect(this.hostMicGain);
    this.hostMicSource.connect(this.hostMicAnalyser);
    this.changed();
  }

  disableHostMic(): void {
    this.hostMicSource?.disconnect();
    this.hostMicStream?.getTracks().forEach((track) => track.stop());
    this.hostMicSource = null;
    this.hostMicStream = null;
    this.hostMicAnalyser = null;
    this.changed();
  }

  get hostMicEnabled(): boolean {
    return !!this.hostMicStream;
  }

  // --- signaling ----------------------------------------------------------

  private readonly claim = async () => {
    // Claiming resets server-side sessions; guests renegotiate on `mic:mixer`.
    await ask(this.socket, 'mic:claim-mixer');
    // Host mutes live on the server, so they survive a reload of this tab.
    try {
      const snapshot = (await this.socket.timeout(5_000).emitWithAck('mic:sync')) as MicSnapshot | { error: string };
      if (!('error' in snapshot)) this.onMicSnapshot(snapshot);
    } catch {
      // Applied from the next `mic:state` instead.
    }
  };

  private readonly onMicSnapshot = (snapshot: MicSnapshot) => {
    for (const mic of snapshot.mics) this.onMicState({ mic });
  };

  private readonly onMicState = ({ mic }: { mic: MicState }) => {
    const id = mic.participantId;
    if (mic.hostMuted !== this.hostMuted.has(id)) {
      if (mic.hostMuted) this.hostMuted.add(id);
      else this.hostMuted.delete(id);
      this.applyGain(id);
    }
    // The guest switched the mic off: drop the connection right away instead
    // of waiting for ICE to time out.
    if (!mic.enabled) this.removePeer(id);
    this.changed();
  };

  private readonly onRemoved = ({ participantId }: { participantId: string }) => {
    this.removePeer(participantId);
    this.changed();
  };

  private readonly onSignal = async (signal: RtcSignal) => {
    const from = signal.fromParticipantId;
    try {
      if (signal.description?.type === 'offer') await this.acceptOffer(signal);
      else if (signal.candidate) {
        const peer = this.peers.get(from);
        if (!peer || peer.sessionId !== signal.sessionId) return;
        if (peer.remoteSet) await peer.pc.addIceCandidate(signal.candidate);
        else peer.pendingRemote.push(signal.candidate);
      }
    } catch (error) {
      console.warn(`Signaling with ${from} failed`, error);
    }
  };

  private async acceptOffer(signal: RtcSignal): Promise<void> {
    const participantId = signal.fromParticipantId;
    // A new offer replaces the guest's previous connection (renegotiation).
    this.removePeer(participantId);
    const pc = new RTCPeerConnection(await this.iceConfig());
    const gain = this.context.createGain();
    gain.connect(this.voiceBus);
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 1024;
    const peer: Peer = {
      participantId,
      sessionId: signal.sessionId,
      pc,
      remoteSet: false,
      pendingRemote: [],
      gain,
      analyser,
      source: null,
      sink: null,
      latencyMs: null,
    };
    this.peers.set(participantId, peer);
    this.applyGain(participantId);

    pc.ontrack = (event) => {
      if (this.peers.get(participantId) !== peer) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      peer.sink = new Audio();
      peer.sink.muted = true;
      peer.sink.srcObject = stream;
      void peer.sink.play().catch(() => undefined);
      peer.source?.disconnect();
      peer.source = this.context.createMediaStreamSource(stream);
      peer.source.connect(gain);
      peer.source.connect(analyser);
      this.changed();
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || this.peers.get(participantId) !== peer) return;
      void ask(this.socket, 'rtc:signal', {
        targetParticipantId: participantId,
        sessionId: peer.sessionId,
        candidate: candidate.toJSON(),
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(participantId) !== peer) return;
      // A failed connection is retried by the guest with a new offer.
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        peer.source?.disconnect();
        peer.source = null;
      }
      this.changed();
    };

    await pc.setRemoteDescription(signal.description!);
    peer.remoteSet = true;
    for (const candidate of peer.pendingRemote.splice(0)) await pc.addIceCandidate(candidate);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await ask(this.socket, 'rtc:signal', {
      targetParticipantId: participantId,
      sessionId: peer.sessionId,
      description: { type: answer.type, sdp: answer.sdp },
    });
    this.changed();
  }

  private removePeer(participantId: string): void {
    const peer = this.peers.get(participantId);
    if (!peer) return;
    this.peers.delete(participantId);
    peer.pc.close();
    peer.source?.disconnect();
    peer.gain.disconnect();
    if (peer.sink) {
      peer.sink.pause();
      peer.sink.srcObject = null;
    }
  }

  private applyGain(participantId: string): void {
    const peer = this.peers.get(participantId);
    if (!peer) return;
    const value = this.hostMuted.has(participantId) ? 0 : this.volume(participantId);
    peer.gain.gain.setTargetAtTime(value, this.context.currentTime, 0.02);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function rms(analyser: AnalyserNode): number {
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  let sum = 0;
  for (const sample of data) sum += sample * sample;
  return Math.sqrt(sum / data.length);
}

/** Voices are much quieter than full scale: four times the RMS fills the meter. */
const voiceLevel = (analyser: AnalyserNode) => Math.min(1, rms(analyser) * 4);
