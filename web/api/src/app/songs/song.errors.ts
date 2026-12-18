import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnavailableError,
  ValidationError,
} from '../shared/application.errors.js';

/**
 * Song-area errors. Codes are part of the API contract: workers branch on
 * `STALE_ATTEMPT`, `TERMINAL_STATE`, `JOB_MISMATCH` and `UNKNOWN_JOB` to decide
 * whether a queue entry is finished.
 */
export class SongNotFoundError extends NotFoundError {
  constructor(message: string) {
    super(message, 'SONG_NOT_FOUND');
  }
}

export class SongInUseError extends ConflictError {
  constructor(message: string) {
    super(message, 'SONG_IN_USE');
  }
}

export class InvalidAudioUploadError extends ValidationError {
  constructor(message: string) {
    super(message, 'INVALID_AUDIO_UPLOAD');
  }
}

export class InvalidSearchQueryError extends ValidationError {
  constructor(message: string) {
    super(message, 'INVALID_SEARCH_QUERY');
  }
}

export class InvalidLyricsRequestError extends ValidationError {
  constructor(message: string) {
    super(message, 'INVALID_LYRICS_REQUEST');
  }
}

export class LyricsNotFoundError extends NotFoundError {
  constructor(message: string, code = 'LYRICS_NOT_FOUND') {
    super(message, code);
  }
}

export class ProcessingJobNotFoundError extends NotFoundError {
  constructor(message: string) {
    super(message, 'UNKNOWN_JOB');
  }
}

export type JobConflictCode =
  | 'STALE_ATTEMPT'
  | 'TERMINAL_STATE'
  | 'INVALID_OUTPUT'
  | 'JOB_MISMATCH'
  | 'SONG_EXISTS'
  | 'RETRY_NOT_ALLOWED'
  | 'VOCALS_NOT_READY'
  | 'TRANSCRIPTION_CONFLICT';

export class ProcessingJobConflictError extends ConflictError {
  constructor(message: string, code: JobConflictCode) {
    super(message, code);
  }
}

export class YouTubeAcquisitionNotAllowedError extends ForbiddenError {
  constructor(message: string) {
    super(message, 'ACQUISITION_NOT_ALLOWED');
  }
}

export class YouTubeAcquisitionJobNotFoundError extends NotFoundError {
  constructor(message: string) {
    super(message, 'UNKNOWN_JOB');
  }
}

export class YouTubeAcquisitionJobConflictError extends ConflictError {
  constructor(message: string, code: JobConflictCode) {
    super(message, code);
  }
}

export class YouTubeVideoNotFoundError extends NotFoundError {
  constructor(message: string) {
    super(message, 'VIDEO_NOT_FOUND');
  }
}

export class ProviderUnavailableError extends UnavailableError {
  constructor(message: string, code = 'PROVIDER_UNAVAILABLE') {
    super(message, code);
  }
}
