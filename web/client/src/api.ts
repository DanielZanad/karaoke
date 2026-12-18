import type { LyricsLine } from './lyrics';

export const API_URL = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');

export interface Session {
  accessToken: string;
  expiresAt: string;
  user: { id: string; email: string; displayName: string };
}

export interface ProcessingJob {
  id: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  progress: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  /** Reported for vocal-separation jobs only, not for YouTube downloads. */
  startedAt?: string | null;
  finishedAt?: string | null;
}

export interface Song {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  /** `youtube`, or `user-upload` (and other metadata providers) for files. */
  source: string;
  /** The video id of songs added from YouTube. */
  sourceId: string | null;
  createdAt: string;
  audioAssets: Array<{ role: string; sizeBytes: number; mimeType?: string }>;
  durationMs: number | null;
  thumbnailUrl: string | null;
  playback: 'READY' | 'DOWNLOADING' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'NO_AUDIO';
  processingJobs: ProcessingJob[];
  /** Set for songs added from YouTube. */
  acquisition: ProcessingJob | null;
}

export interface SongSearchCandidate {
  provider: string;
  providerId: string;
  providerAccountId: string | null;
  title: string;
  /** Channel name for YouTube results. */
  artist: string;
  durationMs: number | null;
  thumbnailUrl: string | null;
  sourceUrl: string;
  /** From a channel the server operator allowlisted for acquisition. */
  acquirable: boolean;
  /** Already in the library. */
  songId: string | null;
  acquisitionStatus: ProcessingJob['status'] | null;
}

export interface AcquisitionStarted {
  duplicate: boolean;
  songId: string;
  acquisition: { id: string; status: ProcessingJob['status'] };
}

export interface PartyInfo {
  id: string;
  roomCode: string;
  name: string;
  status: 'OPEN' | 'CLOSED';
  /** Set only when the server has PUBLIC_CLIENT_URL; see `useJoinLink`. */
  joinUrl?: string | null;
}

export interface PartySettings {
  allowDuplicateRequests: boolean;
  /** Songs one guest may have waiting in the queue; null means no limit. */
  maxQueuedPerParticipant: number | null;
}

/** One of the host's parties, as `GET /parties` lists it. */
export interface HostParty extends PartyInfo {
  settings: PartySettings;
  createdAt: string;
  closedAt: string | null;
  guestCount: number;
  activeGuestCount: number;
  queuedCount: number;
  playedCount: number;
}

export interface PartyPreview {
  party: PartyInfo;
  hostName: string;
  guestCount: number;
}

/** A song as the queue shows it, and as guests can pick it. */
export type PartySong = QueueItem['song'];

export interface Participant {
  id: string;
  displayName: string;
  role: 'HOST' | 'GUEST';
  status: 'ACTIVE' | 'DISCONNECTED' | 'LEFT';
  joinedAt: string;
  lastSeenAt: string;
}

export interface QueueItem {
  id: string;
  status: 'QUEUED' | 'PLAYING' | 'PLAYED' | 'SKIPPED' | 'REMOVED';
  position: number;
  requestedById: string;
  singerIds: string[];
  song: {
    id: string;
    title: string;
    artist: string | null;
    durationMs: number | null;
    thumbnailUrl: string | null;
    playable: boolean;
    processing: boolean;
  };
}

export interface Playback {
  status: 'IDLE' | 'PLAYING' | 'PAUSED';
  queueItemId: string | null;
  positionMs: number;
  updatedAt: string;
  version: number;
  serverTime: string;
}

export interface PartySnapshot {
  party: PartyInfo & { settings: PartySettings; createdAt: string };
  self: Participant;
  participants: Participant[];
  queue: QueueItem[];
  /** Songs sung to the end, by participant. */
  songsSung: Record<string, number>;
  playback: Playback;
}

export interface PartySession {
  party: PartyInfo;
  participant: Participant;
  participantToken: string;
}

export interface Lyrics {
  status: 'SYNCED' | 'UNSYNCED' | 'NOT_FOUND';
  plainLyrics: string | null;
  lines: LyricsLine[];
  /** Provider id of the version in use. */
  providerId: string | null;
  /** Timing shift for this song's audio: positive shows lines later. */
  offsetMs: number;
  /** Who provided these lyrics: LRCLIB, TRANSCRIPT or EDIT (timed by hand). */
  provider: string;
  /** The saved version in use; null when no lyrics were found. */
  versionId: string | null;
}

/** A saved lyrics version (they are never changed once saved). */
export interface LyricsVersionSummary {
  id: string;
  number: number;
  provider: string;
  providerId: string | null;
  status: Lyrics['status'];
  language: string | null;
  /** Timing shift last used with this version; restored with it. */
  offsetMs: number;
  note: string | null;
  basedOnVersionId: string | null;
  createdBy: string | null;
  createdAt: string;
  lineCount: number;
  firstLineMs: number | null;
  preview: string[];
}

export interface LyricsVersion extends LyricsVersionSummary {
  lines: Array<{ timestampMs: number; text: string }>;
  plainLyrics: string | null;
}

export interface LyricsCandidate {
  id: string;
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSeconds: number | null;
  synced: boolean;
  instrumental: boolean;
  firstLineMs: number | null;
  preview: string[];
  selected: boolean;
}

/**
 * Lyrics transcribed from the song's separated vocals. UNAVAILABLE until the
 * vocals exist; the finished transcript is `candidate` (id `transcript`).
 */
export interface Transcription {
  status: 'UNAVAILABLE' | 'NONE' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  jobId: string | null;
  progress: number;
  errorMessage: string | null;
  language: string | null;
  candidate: LyricsCandidate | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

/** The address leads to nothing: deleted, or never there. */
export const isMissing = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 400);

/** The error for a failed response; `body` is null when it wasn't JSON (a proxy's page). */
function failure(status: number, body: { message?: string | string[]; errorCode?: string } | null): ApiError {
  const message = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
  // A crash or a proxy's error page: the details are in the server's log.
  if (status >= 500 && !body?.errorCode) return new ApiError(status, undefined, 'The server had a problem. Try again in a moment.');
  return new ApiError(status, body?.errorCode, message ?? `Request failed (${status})`);
}

export class ApiClient {
  constructor(private readonly token: string | null) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) headers.set('authorization', `Bearer ${this.token}`);
    if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
    const response = await fetch(`${API_URL}${path}`, { ...init, headers }).catch(() => {
      // The browser's own words ("Failed to fetch") help nobody.
      throw new Error('The server can’t be reached. Check that it is running and that you are connected, then try again.');
    });
    const body = (await response.json().catch(() => null)) as
      | (T & { message?: string | string[]; errorCode?: string })
      | null;
    if (!response.ok) throw failure(response.status, body);
    return body as T;
  }

  login(email: string, password: string) {
    return this.request<Session>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  registration() {
    return this.request<{ open: boolean; firstAccount: boolean }>('/auth/registration');
  }

  register(email: string, displayName: string, password: string) {
    return this.request<Session>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, displayName, password }),
    });
  }

  /**
   * Uploads an audio file. Uses XMLHttpRequest because `fetch` cannot report
   * upload progress; `onProgress` gets the sent share, from 0 to 1.
   */
  upload(form: FormData, onProgress?: (sent: number) => void) {
    return new Promise<{ duplicate: boolean; song: Song }>((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', `${API_URL}/songs/uploads`);
      if (this.token) request.setRequestHeader('authorization', `Bearer ${this.token}`);
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
      };
      request.onload = () => {
        let body = null;
        try {
          body = JSON.parse(request.responseText);
        } catch {
          // Not JSON: a proxy's error page.
        }
        if (request.status >= 200 && request.status < 300 && body) resolve(body);
        else reject(failure(request.status, body));
      };
      request.onerror = () => reject(new Error('The upload was interrupted. Check the connection and try again.'));
      request.send(form);
    });
  }

  /** Whether the audio and YouTube workers are running (no sign-in needed). */
  workers() {
    return this.request<{ workers: import('./workers').WorkersHealth }>('/health/workers').then(
      (body) => body.workers,
    );
  }

  /** The server's song library, newest first (host accounts only). */
  songs() {
    return this.request<{ songs: Song[] }>('/songs');
  }

  /** Removes the song and its audio files; 409 SONG_IN_USE while queued in an open party. */
  deleteSong(id: string) {
    return this.request<null>(`/songs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  song(id: string) {
    return this.request<Song>(`/songs/${encodeURIComponent(id)}`);
  }

  lyrics(id: string) {
    return this.request<Lyrics>(`/songs/${encodeURIComponent(id)}/lyrics`);
  }

  /** Up to six lyrics versions; `query` overrides the search text. */
  lyricsCandidates(id: string, query?: string) {
    const params = query?.trim() ? `?${new URLSearchParams({ q: query.trim() })}` : '';
    return this.request<{ songDurationMs: number | null; candidates: LyricsCandidate[] }>(
      `/songs/${encodeURIComponent(id)}/lyrics/candidates${params}`,
    );
  }

  selectLyrics(id: string, candidateId: string) {
    return this.request<Lyrics>(`/songs/${encodeURIComponent(id)}/lyrics/select`, {
      method: 'POST',
      body: JSON.stringify({ candidateId }),
    });
  }

  transcription(id: string) {
    return this.request<Transcription>(`/songs/${encodeURIComponent(id)}/lyrics/transcription`);
  }

  /** Starts transcribing the vocals (or returns the run in progress). */
  transcribeLyrics(id: string) {
    return this.request<Transcription>(`/songs/${encodeURIComponent(id)}/lyrics/transcription`, {
      method: 'POST',
    });
  }

  lyricsVersions(id: string) {
    return this.request<{ activeVersionId: string | null; versions: LyricsVersionSummary[] }>(
      `/songs/${encodeURIComponent(id)}/lyrics/versions`,
    );
  }

  lyricsVersion(id: string, versionId: string) {
    return this.request<LyricsVersion>(
      `/songs/${encodeURIComponent(id)}/lyrics/versions/${encodeURIComponent(versionId)}`,
    );
  }

  /** Saves timed lines as a new version and makes it the song's lyrics. */
  saveLyricsVersion(
    id: string,
    body: { lines: Array<{ timestampMs: number; text: string }>; basedOnVersionId: string | null; note: string },
  ) {
    return this.request<Lyrics>(`/songs/${encodeURIComponent(id)}/lyrics/versions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  restoreLyricsVersion(id: string, versionId: string) {
    return this.request<Lyrics>(
      `/songs/${encodeURIComponent(id)}/lyrics/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST' },
    );
  }

  setLyricsOffset(id: string, offsetMs: number) {
    return this.request<Lyrics>(`/songs/${encodeURIComponent(id)}/lyrics/offset`, {
      method: 'PUT',
      body: JSON.stringify({ offsetMs }),
    });
  }

  async assetUrl(id: string, role: 'instrumental' | 'vocals' | 'original') {
    const { url } = await this.request<{ url: string }>(
      `/songs/${encodeURIComponent(id)}/assets/${role}/url`,
    );
    return `${API_URL}${url}`;
  }

  searchSongs(query: string, pageToken?: string) {
    const params = new URLSearchParams({ q: query, limit: '12' });
    if (pageToken) params.set('pageToken', pageToken);
    return this.request<{ results: SongSearchCandidate[]; nextPageToken: string | null }>(
      `/songs/search?${params}`,
    );
  }

  /** Downloads an allowlisted YouTube video's audio, then separates vocals. */
  addFromYouTube(videoId: string) {
    return this.request<AcquisitionStarted>(`/songs/youtube/${encodeURIComponent(videoId)}/acquisitions`, {
      method: 'POST',
      body: JSON.stringify({ permissionConfirmed: true }),
    });
  }

  retryAcquisition(jobId: string) {
    return this.request<unknown>(`/songs/acquisitions/${encodeURIComponent(jobId)}/retry`, { method: 'POST' });
  }

  createParty(name: string, settings: Partial<PartySettings> = {}) {
    return this.request<PartySession>('/parties', { method: 'POST', body: JSON.stringify({ name, ...settings }) });
  }

  /** The signed-in host's parties, open ones first. */
  parties() {
    return this.request<{ parties: HostParty[] }>('/parties').then((body) => body.parties);
  }

  /** Closes the party (needs the party's host token, not the account token). */
  closeParty(partyId: string) {
    return this.request<{ party: PartyInfo }>(`/parties/${encodeURIComponent(partyId)}/close`, { method: 'POST' });
  }

  hostSession(partyId: string) {
    return this.request<PartySession>(`/parties/${encodeURIComponent(partyId)}/host-session`, {
      method: 'POST',
    });
  }

  /** What a party's code shows before joining. */
  previewParty(roomCode: string) {
    return this.request<PartyPreview>(
      `/parties/by-code/${encodeURIComponent(roomCode)}`,
    );
  }

  joinParty(roomCode: string, displayName: string) {
    return this.request<PartySession>(`/parties/by-code/${encodeURIComponent(roomCode)}/join`, {
      method: 'POST',
      body: JSON.stringify({ displayName }),
    });
  }

  /** The whole party. Also answers after it closed. */
  partySnapshot(partyId: string) {
    return this.request<PartySnapshot>(`/parties/${encodeURIComponent(partyId)}`);
  }

  /** Songs a guest can queue: ready ones and ones being prepared, newest first. */
  partySongs(partyId: string) {
    return this.request<{ songs: PartySong[] }>(`/parties/${encodeURIComponent(partyId)}/songs`).then((body) => body.songs);
  }

  leaveParty(partyId: string) {
    return this.request<unknown>(`/parties/${encodeURIComponent(partyId)}/leave`, { method: 'POST' });
  }

  updateParty(partyId: string, changes: Partial<PartySettings>) {
    return this.request<{ party: PartyInfo }>(`/parties/${encodeURIComponent(partyId)}`, {
      method: 'PATCH',
      body: JSON.stringify(changes),
    });
  }

  /** Adds a song to the queue; whoever adds it sings it unless `singerIds` says otherwise. */
  addToQueue(partyId: string, songId: string, singerIds?: string[]) {
    return this.request<{ item: QueueItem }>(`/parties/${encodeURIComponent(partyId)}/queue`, {
      method: 'POST',
      body: JSON.stringify({ songId, singerIds }),
    });
  }

  /** Finishes even when the page is closing (`keepalive`). */
  removeFromQueue(partyId: string, itemId: string) {
    return this.request<{ queue: QueueItem[] }>(
      `/parties/${encodeURIComponent(partyId)}/queue/${encodeURIComponent(itemId)}`,
      { method: 'DELETE', keepalive: true },
    );
  }

  /** `itemIds` must name every waiting song, or the server answers that the queue changed. */
  reorderQueue(partyId: string, itemIds: string[]) {
    return this.request<{ queue: QueueItem[] }>(`/parties/${encodeURIComponent(partyId)}/queue/order`, {
      method: 'PUT',
      body: JSON.stringify({ itemIds }),
    });
  }

  playback(partyId: string, action: 'play' | 'pause' | 'seek' | 'skip' | 'complete', body: object = {}) {
    return this.request<{ playback: Playback }>(
      `/parties/${encodeURIComponent(partyId)}/playback/${action}`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  }

  rtcConfig(partyId: string) {
    return this.request<{ iceServers: RTCIceServer[] }>(`/parties/${encodeURIComponent(partyId)}/rtc-config`);
  }

  retry(jobId: string) {
    return this.request<{ job: ProcessingJob }>(`/processing/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    });
  }
}
