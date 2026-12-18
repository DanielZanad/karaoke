# Contracts

Versioned JSON Schemas (draft 2020-12) for messages between the API and the workers.

| Schema | Producer → consumer | Transport |
| --- | --- | --- |
| `audio-processing.v1` | API → Rust audio worker | Redis Stream `karaoke:audio:jobs:v1`, field `payload` |
| `audio-processing-status.v1` | Rust audio worker → API | `POST /processing/jobs/:jobId/status` |
| `transcript.v1` | Rust audio worker → API | JSON file in storage, the `TRANSCRIPT` output of a `transcribe-vocals` job |
| `youtube-acquisition.v1` | API → acquisition worker | Redis Stream `karaoke:youtube:acquisitions:v1`, field `payload` |
| `youtube-acquisition-status.v1` | acquisition worker → API | `POST /songs/acquisitions/:jobId/status` |

`audio-processing.v1` has two modes. `remove-vocals` turns an original into `instrumental` and `vocals` WAVs.
`transcribe-vocals` (added later, additive) runs Whisper on a separated `vocals` WAV and writes one `transcript` JSON
file (`transcript.v1`), reported with `mimeType: application/json`.

`fixtures/valid` and `fixtures/invalid` hold example messages named `<schema>.<case>.json`.
They are checked by both sides:

- `web/api/src/contracts.spec.ts` validates every fixture against its schema with Ajv, checks that the API's
  callback parsers accept exactly the valid ones, and that jobs the API builds match the job schemas.
- `workers/audio` tests deserialize the audio job fixtures and serialize status callbacks that must match.

## Callback responses

On a callback that cannot be applied, the API answers with `{ statusCode, errorCode, message }`.
Workers act on `errorCode`:

| `errorCode` | HTTP | Worker action |
| --- | --- | --- |
| `STALE_ATTEMPT`, `TERMINAL_STATE`, `UNKNOWN_JOB`, `JOB_MISMATCH` | 404/409 | Stop and acknowledge the message: it is obsolete. |
| `INVALID_OUTPUT` | 409 | Report `FAILED` (outputs were wrong) and acknowledge. |
| `INVALID_WORKER_STATUS` | 400 | Bug in the worker: log, acknowledge. |
| `WORKER_UNAUTHORIZED` / 5xx / network | 401/5xx | Keep the message pending and retry later. |

## Failure codes

Transient (the API retries automatically while attempts remain): `DEMUCS_FAILED`, `OUTPUT_STORAGE_FAILED`,
`QUEUE_UNAVAILABLE`, `STALLED`, `TRANSCRIPTION_FAILED`, `YOUTUBE_DOWNLOAD_FAILED`, `ACQUISITION_TIMEOUT`.
Anything else (for example `INVALID_AUDIO`, `INVALID_JOB`, `AUDIO_TOO_LARGE`) is not retried automatically.
`YOUTUBE_SIGN_IN_REQUIRED` (YouTube's bot check) is one of these: a retry by hand can work later, or once the server has cookies.

Breaking changes get a new version (`v2` schema, stream and `contractVersion`) instead of editing `v1`.
