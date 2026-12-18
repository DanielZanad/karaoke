//! Offline audio worker: consumes `audio-processing.v1` jobs from a Redis
//! Stream consumer group and reports `audio-processing-status.v1` callbacks
//! to the API. Two modes:
//! - `remove-vocals`: validates and normalizes the source with FFmpeg,
//!   separates vocals with a pluggable engine (Demucs by default) and stores
//!   the stems under the job's attempt prefix.
//! - `transcribe-vocals`: runs Whisper on a separated vocals track and stores
//!   the timed lines as a `transcript.v1` JSON file.
//!
//! Delivery rules:
//! - An entry is acknowledged only after the API recorded the outcome, or
//!   told us the job is obsolete (`STALE_ATTEMPT`, `TERMINAL_STATE`, ...).
//! - Auth, server and network failures leave the entry pending; it is retried
//!   with backoff.
//! - While a job runs, a heartbeat keeps the API from marking it STALLED and
//!   refreshes the entry's idle time, so `XAUTOCLAIM` only reclaims entries of
//!   consumers that died.
//! - SIGTERM/SIGINT cancel the current job (killing FFmpeg/Demucs) and leave
//!   the entry pending.

mod protocol;

use anyhow::{Context, Result, anyhow};
use protocol::{
    AudioJobV1, AudioOutputRequest, CallbackOutcome, GROUP, MODE_TRANSCRIBE_VOCALS,
    ProcessedOutput, STREAM, StatusCallback, classify_callback, is_uuid, storage_path,
    validate_job,
};
use redis::{
    IntoConnectionInfo,
    aio::MultiplexedConnection,
    streams::{StreamAutoClaimReply, StreamId, StreamReadReply},
};
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    env,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::Builder as TempDirBuilder;
use tokio::{
    fs::{self, File},
    io::AsyncReadExt,
    process::Command,
    sync::{Notify, watch},
    time::{Duration, sleep, timeout},
};
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

const PLACEHOLDER_SECRETS: [&str; 3] = ["replace-with-a-long-random-secret", "changeme", "secret"];

// ---------------------------------------------------------------- config

#[derive(Clone, Debug)]
struct Config {
    token: String,
    api_url: String,
    redis_url: String,
    consumer: String,
    storage_root: PathBuf,
    heartbeat: Duration,
    claim_idle_ms: u64,
    process_timeout: Duration,
    max_input_bytes: u64,
    max_duration_seconds: u64,
    max_normalized_bytes: u64,
    max_output_bytes: u64,
    ffmpeg: String,
    ffprobe: String,
}

fn env_positive(name: &str, default: u64) -> Result<u64> {
    match env::var(name) {
        Ok(value) => match value.trim().parse::<u64>() {
            Ok(number) if number > 0 => Ok(number),
            _ => Err(anyhow!("{name} must be a positive integer")),
        },
        Err(_) => Ok(default),
    }
}

fn validate_token(token: &str) -> Result<()> {
    if token.len() < 32 || PLACEHOLDER_SECRETS.contains(&token) {
        return Err(anyhow!(
            "WORKER_CALLBACK_TOKEN must be a random secret of at least 32 characters (openssl rand -hex 32)"
        ));
    }
    Ok(())
}

impl Config {
    fn from_env() -> Result<Self> {
        let token = env::var("WORKER_CALLBACK_TOKEN").unwrap_or_default();
        validate_token(&token)?;
        let heartbeat = env_positive("WORKER_HEARTBEAT_SECONDS", 60)?;
        Ok(Self {
            token,
            api_url: env::var("API_INTERNAL_URL")
                .unwrap_or_else(|_| "http://api:3000".to_string())
                .trim_end_matches('/')
                .to_string(),
            redis_url: env::var("REDIS_URL")
                .unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string()),
            consumer: env::var("AUDIO_WORKER_CONSUMER")
                .unwrap_or_else(|_| "karaoke-audio-worker-1".to_string()),
            storage_root: PathBuf::from(
                env::var("STORAGE_ROOT").unwrap_or_else(|_| "/app/storage".to_string()),
            ),
            heartbeat: Duration::from_secs(heartbeat),
            // Three missed heartbeats (plus margin) means the consumer is gone.
            claim_idle_ms: (heartbeat * 3 + 60) * 1000,
            process_timeout: Duration::from_secs(env_positive(
                "AUDIO_PROCESS_TIMEOUT_SECONDS",
                14_400,
            )?),
            max_input_bytes: env_positive("MAX_AUDIO_INPUT_BYTES", 536_870_912)?,
            max_duration_seconds: env_positive("MAX_AUDIO_DURATION_SECONDS", 14_400)?,
            max_normalized_bytes: env_positive("MAX_NORMALIZED_AUDIO_BYTES", 2_147_483_648)?,
            max_output_bytes: env_positive("MAX_AUDIO_OUTPUT_BYTES", 2_147_483_648)?,
            ffmpeg: env::var("FFMPEG_BIN").unwrap_or_else(|_| "ffmpeg".to_string()),
            ffprobe: env::var("FFPROBE_BIN").unwrap_or_else(|_| "ffprobe".to_string()),
        })
    }
}

// --------------------------------------------------------------- failures

#[derive(Debug)]
struct ProcessingFailure {
    code: &'static str,
    public_message: &'static str,
    detail: String,
}

impl ProcessingFailure {
    fn new(code: &'static str, public_message: &'static str, detail: impl ToString) -> Self {
        Self {
            code,
            public_message,
            detail: detail.to_string(),
        }
    }
    fn input(detail: impl ToString) -> Self {
        Self::new(
            "INVALID_AUDIO_INPUT",
            "The source audio could not be validated or decoded.",
            detail,
        )
    }
    fn ffmpeg(detail: impl ToString) -> Self {
        Self::new(
            "FFMPEG_FAILED",
            "FFmpeg could not normalize the source audio.",
            detail,
        )
    }
    fn demucs(detail: impl ToString) -> Self {
        Self::new("DEMUCS_FAILED", "Vocal separation failed.", detail)
    }
    fn transcription(detail: impl ToString) -> Self {
        Self::new(
            "TRANSCRIPTION_FAILED",
            "Transcribing the vocals failed.",
            detail,
        )
    }
    fn storage(detail: impl ToString) -> Self {
        Self::new(
            "OUTPUT_STORAGE_FAILED",
            "Processed audio could not be stored.",
            detail,
        )
    }
}

// ----------------------------------------------------------------- engine

struct SeparatedTracks {
    instrumental: PathBuf,
    vocals: PathBuf,
}

#[async_trait::async_trait]
trait VocalSeparationEngine: Send + Sync {
    async fn separate(
        &self,
        input: &Path,
        output_dir: &Path,
        limit: Duration,
    ) -> Result<SeparatedTracks>;
}

struct DemucsSubprocess {
    python: String,
    model: String,
    device: String,
    /// Seconds per chunk (`--segment`); smaller uses less GPU memory.
    segment: Option<u64>,
}

impl DemucsSubprocess {
    fn from_env() -> Result<Self> {
        let device = env::var("DEMUCS_DEVICE").unwrap_or_else(|_| "cpu".to_string());
        if !is_valid_device(&device) {
            return Err(anyhow!(
                "DEMUCS_DEVICE must be cpu, cuda or cuda:<index> (got {device})"
            ));
        }
        Ok(Self {
            python: env::var("PYTHON_BIN").unwrap_or_else(|_| "python3".to_string()),
            model: env::var("DEMUCS_MODEL").unwrap_or_else(|_| "htdemucs".to_string()),
            device,
            segment: match env::var("DEMUCS_SEGMENT") {
                Ok(value) if !value.trim().is_empty() => Some(env_positive("DEMUCS_SEGMENT", 0)?),
                _ => None,
            },
        })
    }

    /// With a CUDA device, fails fast unless PyTorch can actually use it, so
    /// a missing GPU or a CPU-only image does not fail every job instead.
    async fn check_device(&self) -> Result<()> {
        if !self.device.starts_with("cuda") {
            info!(device = %self.device, model = %self.model, "Demucs will run on the CPU");
            return Ok(());
        }
        let output = run_command(
            Command::new(&self.python).args([
                "-c",
                "import torch, sys\n\
                 if not torch.cuda.is_available():\n\
                 \x20   sys.exit(f'CUDA unavailable (torch {torch.__version__}, built for CUDA {torch.version.cuda})')\n\
                 p = torch.cuda.get_device_properties(0)\n\
                 print(f'{p.name}, {p.total_memory // 2**20} MiB, torch {torch.__version__}')",
            ]),
            "CUDA check",
            Duration::from_secs(60),
        )
        .await
        .context(
            "DEMUCS_DEVICE is cuda but PyTorch cannot use the GPU: build the GPU image and \
             run with infra/compose.gpu.yaml (needs the NVIDIA Container Toolkit), or set DEMUCS_DEVICE=cpu",
        )?;
        info!(
            device = %self.device,
            model = %self.model,
            gpu = %String::from_utf8_lossy(&output.stdout).trim(),
            "Demucs will run on the GPU"
        );
        Ok(())
    }
}

fn is_valid_device(device: &str) -> bool {
    device == "cpu"
        || device == "cuda"
        || device
            .strip_prefix("cuda:")
            .is_some_and(|index| !index.is_empty() && index.chars().all(|c| c.is_ascii_digit()))
}

#[async_trait::async_trait]
impl VocalSeparationEngine for DemucsSubprocess {
    async fn separate(
        &self,
        input: &Path,
        output_dir: &Path,
        limit: Duration,
    ) -> Result<SeparatedTracks> {
        fs::create_dir_all(output_dir).await?;
        run_command(
            Command::new(&self.python)
                .arg("-m")
                .arg("demucs")
                .arg("--two-stems=vocals")
                .arg("--name")
                .arg(&self.model)
                .arg("--device")
                .arg(&self.device)
                .args(
                    self.segment
                        .map(|seconds| vec!["--segment".to_string(), seconds.to_string()])
                        .unwrap_or_default(),
                )
                .arg("--out")
                .arg(output_dir)
                .arg(input),
            "Demucs vocal separation",
            limit,
        )
        .await?;
        let stem = input
            .file_stem()
            .ok_or_else(|| anyhow!("input has no file name"))?;
        let base = output_dir.join(&self.model).join(stem);
        let tracks = SeparatedTracks {
            instrumental: base.join("no_vocals.wav"),
            vocals: base.join("vocals.wav"),
        };
        if fs::metadata(&tracks.instrumental).await.is_err()
            || fs::metadata(&tracks.vocals).await.is_err()
        {
            return Err(anyhow!("Demucs output files were not created"));
        }
        Ok(tracks)
    }
}

/// A transcript.v1 file is small; anything bigger means something went wrong.
const MAX_TRANSCRIPT_BYTES: u64 = 1_048_576;

#[async_trait::async_trait]
trait VocalTranscriber: Send + Sync {
    /// Writes a `transcript.v1` JSON file for `vocals` at `output`.
    async fn transcribe(&self, vocals: &Path, output: &Path, limit: Duration) -> Result<()>;
}

/// Runs `transcribe.py` (openai-whisper) in the Demucs virtualenv, on the
/// same device as Demucs.
struct WhisperSubprocess {
    python: String,
    script: String,
    model: String,
    device: String,
    language: Option<String>,
}

impl WhisperSubprocess {
    fn from_env(device: &str) -> Result<Self> {
        let model = env::var("WHISPER_MODEL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "small".to_string());
        if !model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            return Err(anyhow!("WHISPER_MODEL is invalid (got {model})"));
        }
        let language = env::var("WHISPER_LANGUAGE")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(language) = &language
            && !(language.len() <= 20 && language.chars().all(|c| c.is_ascii_alphabetic()))
        {
            return Err(anyhow!(
                "WHISPER_LANGUAGE must be a language code such as en"
            ));
        }
        Ok(Self {
            python: env::var("PYTHON_BIN").unwrap_or_else(|_| "python3".to_string()),
            script: env::var("WHISPER_SCRIPT").unwrap_or_else(|_| "/app/transcribe.py".to_string()),
            model,
            device: device.to_string(),
            language,
        })
    }
}

#[async_trait::async_trait]
impl VocalTranscriber for WhisperSubprocess {
    async fn transcribe(&self, vocals: &Path, output: &Path, limit: Duration) -> Result<()> {
        let mut command = Command::new(&self.python);
        command
            .arg(&self.script)
            .arg("--input")
            .arg(vocals)
            .arg("--output")
            .arg(output)
            .args(["--model", &self.model, "--device", &self.device]);
        if let Some(language) = &self.language {
            command.args(["--language", language]);
        }
        run_command(&mut command, "Whisper transcription", limit).await?;
        if fs::metadata(output).await.is_err() {
            return Err(anyhow!("Whisper did not write a transcript"));
        }
        Ok(())
    }
}

// ------------------------------------------------------------ callbacks

#[derive(Clone)]
struct Api {
    http: Client,
    base: String,
    token: String,
}

impl Api {
    async fn send(&self, job_id: &str, body: &StatusCallback) -> CallbackOutcome {
        let url = format!("{}/processing/jobs/{job_id}/status", self.base);
        match self
            .http
            .post(url)
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await
        {
            Err(error) => CallbackOutcome::Retry(format!("API unreachable: {error}")),
            Ok(response) => {
                let status = response.status().as_u16();
                let text = response.text().await.unwrap_or_default();
                classify_callback(status, &text)
            }
        }
    }
}

/// Monotonic job progress; a change wakes the heartbeat for an early report.
struct Progress {
    value: AtomicU8,
    changed: Notify,
}

impl Progress {
    fn new(initial: u8) -> Self {
        Self {
            value: AtomicU8::new(initial),
            changed: Notify::new(),
        }
    }
    fn set(&self, value: u8) {
        self.value.fetch_max(value, Ordering::Relaxed);
        self.changed.notify_one();
    }
    fn get(&self) -> u8 {
        self.value.load(Ordering::Relaxed)
    }
}

// ---------------------------------------------------------------- worker

#[derive(Debug, PartialEq, Eq)]
enum EntryResult {
    Ack,
    Pending,
}

struct Worker {
    config: Config,
    api: Api,
    engine: Arc<dyn VocalSeparationEngine>,
    transcriber: Arc<dyn VocalTranscriber>,
    redis: MultiplexedConnection,
}

impl Worker {
    async fn run_command(
        &self,
        command: &mut Command,
        stage: &'static str,
    ) -> Result<std::process::Output> {
        run_command(command, stage, self.config.process_timeout).await
    }

    /// Keeps the job alive until it finishes; returns only when the API says
    /// the job is obsolete.
    async fn heartbeat(&self, entry_id: &str, job: &AudioJobV1, progress: &Progress) -> String {
        let mut redis = self.redis.clone();
        loop {
            tokio::select! {
                _ = sleep(self.config.heartbeat) => {}
                _ = progress.changed.notified() => {}
            }
            // Re-claim our own entry: resets its idle time so XAUTOCLAIM leaves it alone.
            let claim: redis::RedisResult<redis::Value> = redis::cmd("XCLAIM")
                .arg(STREAM)
                .arg(GROUP)
                .arg(&self.config.consumer)
                .arg(0)
                .arg(entry_id)
                .arg("JUSTID")
                .query_async(&mut redis)
                .await;
            if let Err(error) = claim {
                warn!(%error, "could not refresh stream entry ownership");
            }
            match self
                .api
                .send(
                    &job.job_id,
                    &StatusCallback::running(job.attempt, progress.get()),
                )
                .await
            {
                CallbackOutcome::Accepted => {}
                CallbackOutcome::Obsolete(code) => return code,
                other => warn!(job_id = %job.job_id, ?other, "heartbeat was not accepted"),
            }
        }
    }

    async fn handle_entry(
        &self,
        entry: &StreamId,
        shutdown: &mut watch::Receiver<bool>,
    ) -> EntryResult {
        let job = match decode_entry(entry) {
            Ok(job) => job,
            Err((reason, identity)) => {
                return self.reject_entry(&entry.id, &reason, identity).await;
            }
        };

        match self
            .api
            .send(&job.job_id, &StatusCallback::running(job.attempt, 1))
            .await
        {
            CallbackOutcome::Accepted => {}
            CallbackOutcome::Obsolete(code) => {
                warn!(job_id = %job.job_id, attempt = job.attempt, %code, "acknowledging obsolete job");
                return EntryResult::Ack;
            }
            CallbackOutcome::Retry(message) => {
                error!(job_id = %job.job_id, %message, "could not report job start; leaving it pending");
                return EntryResult::Pending;
            }
            CallbackOutcome::Invalid(message) | CallbackOutcome::Rejected(message) => {
                error!(job_id = %job.job_id, %message, "API rejected job start; acknowledging");
                return EntryResult::Ack;
            }
        }

        let progress = Progress::new(1);
        let result = tokio::select! {
            result = self.process_job(&job, &progress) => result,
            code = self.heartbeat(&entry.id, &job, &progress) => {
                warn!(job_id = %job.job_id, %code, "job became obsolete while running; cancelled");
                return EntryResult::Ack;
            }
            _ = shutdown.wait_for(|stop| *stop) => {
                warn!(job_id = %job.job_id, "interrupted by shutdown; leaving it pending");
                return EntryResult::Pending;
            }
        };

        match result {
            Ok(outputs) => {
                match self
                    .api
                    .send(
                        &job.job_id,
                        &StatusCallback::succeeded(job.attempt, outputs),
                    )
                    .await
                {
                    CallbackOutcome::Accepted => {
                        info!(job_id = %job.job_id, attempt = job.attempt, "audio job completed");
                        EntryResult::Ack
                    }
                    CallbackOutcome::Obsolete(code) => {
                        warn!(job_id = %job.job_id, %code, "completion obsolete; acknowledging");
                        EntryResult::Ack
                    }
                    CallbackOutcome::Rejected(message) => {
                        let failure = ProcessingFailure::new(
                            "INVALID_OUTPUT",
                            "The API rejected the processed output.",
                            message,
                        );
                        self.report_failure(&job, progress.get(), &failure).await
                    }
                    CallbackOutcome::Invalid(message) => {
                        error!(job_id = %job.job_id, %message, "completion callback was invalid");
                        EntryResult::Ack
                    }
                    CallbackOutcome::Retry(message) => {
                        error!(job_id = %job.job_id, %message, "could not report completion; leaving it pending");
                        EntryResult::Pending
                    }
                }
            }
            Err(failure) => self.report_failure(&job, progress.get(), &failure).await,
        }
    }

    async fn report_failure(
        &self,
        job: &AudioJobV1,
        progress: u8,
        failure: &ProcessingFailure,
    ) -> EntryResult {
        error!(job_id = %job.job_id, attempt = job.attempt, code = failure.code, detail = %failure.detail, "audio processing failed");
        let callback =
            StatusCallback::failed(job.attempt, progress, failure.code, failure.public_message);
        match self.api.send(&job.job_id, &callback).await {
            CallbackOutcome::Retry(message) => {
                error!(job_id = %job.job_id, %message, "could not report failure; leaving it pending");
                EntryResult::Pending
            }
            _ => EntryResult::Ack,
        }
    }

    /// Undecodable entries are acknowledged, after telling the API when the
    /// job can be identified (so it fails now instead of hanging in QUEUED).
    async fn reject_entry(
        &self,
        entry_id: &str,
        reason: &str,
        identity: Option<(String, u32)>,
    ) -> EntryResult {
        error!(stream_id = entry_id, %reason, "invalid audio job entry");
        let Some((job_id, attempt)) = identity else {
            return EntryResult::Ack;
        };
        let callback = StatusCallback::failed(
            attempt,
            0,
            "INVALID_JOB",
            "The audio job does not match audio-processing v1.",
        );
        match self.api.send(&job_id, &callback).await {
            CallbackOutcome::Retry(_) => EntryResult::Pending,
            _ => EntryResult::Ack,
        }
    }

    async fn process_job(
        &self,
        job: &AudioJobV1,
        progress: &Progress,
    ) -> std::result::Result<Vec<ProcessedOutput>, ProcessingFailure> {
        let config = &self.config;
        let root = &config.storage_root;
        fs::create_dir_all(root)
            .await
            .map_err(ProcessingFailure::storage)?;
        let input = storage_path(root, &job.input.storage_key).map_err(ProcessingFailure::input)?;
        let canonical_root = fs::canonicalize(root)
            .await
            .map_err(ProcessingFailure::storage)?;
        let canonical_input = fs::canonicalize(&input)
            .await
            .map_err(ProcessingFailure::input)?;
        if !canonical_input.starts_with(&canonical_root) {
            return Err(ProcessingFailure::input("input path escapes storage root"));
        }

        let (input_size, input_hash) = checksum_file(&canonical_input)
            .await
            .map_err(ProcessingFailure::input)?;
        if input_size == 0 || input_size > config.max_input_bytes {
            return Err(ProcessingFailure::input(
                "source audio size is outside configured limits",
            ));
        }
        if !input_hash.eq_ignore_ascii_case(&job.input.sha256) {
            return Err(ProcessingFailure::input(
                "source audio checksum does not match the job",
            ));
        }
        self.validate_source(&canonical_input)
            .await
            .map_err(ProcessingFailure::input)?;
        progress.set(10);

        let root_tmp = root.join(".worker-tmp");
        fs::create_dir_all(&root_tmp)
            .await
            .map_err(ProcessingFailure::storage)?;
        let work_dir = TempDirBuilder::new()
            .prefix(&format!("{}-{}-", job.job_id, job.attempt))
            .tempdir_in(&root_tmp)
            .map_err(ProcessingFailure::storage)?;

        if job.mode == MODE_TRANSCRIBE_VOCALS {
            // The input is already a clean vocals WAV made by this worker.
            let transcript = work_dir.path().join("transcript.json");
            progress.set(20);
            self.transcriber
                .transcribe(&canonical_input, &transcript, config.process_timeout)
                .await
                .map_err(ProcessingFailure::transcription)?;
            progress.set(90);
            let output = store_output(
                root,
                job,
                &job.outputs[0],
                &transcript,
                "application/json",
                MAX_TRANSCRIPT_BYTES,
            )
            .await
            .map_err(ProcessingFailure::storage)?;
            progress.set(95);
            return Ok(vec![output]);
        }
        let normalized = work_dir.path().join("normalized.wav");
        self.run_command(
            Command::new(&config.ffmpeg)
                .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i"])
                .arg(&canonical_input)
                .args([
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-ac",
                    "2",
                    "-ar",
                    "44100",
                    "-c:a",
                    "pcm_s16le",
                ])
                .arg(&normalized),
            "ffmpeg normalization",
        )
        .await
        .map_err(ProcessingFailure::ffmpeg)?;
        let normalized_size = fs::metadata(&normalized)
            .await
            .map_err(ProcessingFailure::ffmpeg)?
            .len();
        if normalized_size == 0 || normalized_size > config.max_normalized_bytes {
            return Err(ProcessingFailure::ffmpeg(
                "normalized WAV size is outside configured limits",
            ));
        }
        progress.set(35);

        let tracks = self
            .engine
            .separate(
                &normalized,
                &work_dir.path().join("separated"),
                config.process_timeout,
            )
            .await
            .map_err(ProcessingFailure::demucs)?;
        progress.set(85);

        let mut outputs = Vec::with_capacity(2);
        for output in &job.outputs {
            let source = if output.role == "instrumental" {
                &tracks.instrumental
            } else {
                &tracks.vocals
            };
            outputs.push(
                store_output(
                    root,
                    job,
                    output,
                    source,
                    "audio/wav",
                    config.max_output_bytes,
                )
                .await
                .map_err(ProcessingFailure::storage)?,
            );
        }
        progress.set(95);
        Ok(outputs)
    }

    async fn validate_source(&self, input: &Path) -> Result<u64> {
        let output = self
            .run_command(
                Command::new(&self.config.ffprobe)
                    .args([
                        "-v",
                        "error",
                        "-show_entries",
                        "format=duration:stream=codec_type",
                        "-of",
                        "json",
                    ])
                    .arg(input),
                "ffprobe",
            )
            .await?;
        let probe: ProbeOutput =
            serde_json::from_slice(&output.stdout).context("ffprobe output was invalid")?;
        if !probe
            .streams
            .iter()
            .any(|stream| stream.codec_type.as_deref() == Some("audio"))
        {
            return Err(anyhow!("source contains no audio stream"));
        }
        let header_duration = probe
            .format
            .and_then(|format| format.duration)
            .and_then(|duration| duration.parse::<f64>().ok())
            .filter(|duration| duration.is_finite() && *duration > 0.0);
        let duration = match header_duration {
            Some(duration) => duration,
            // Streamed containers (e.g. FLAC written to a pipe) carry no total
            // length in their header: measure it by decoding instead.
            None => self
                .decoded_duration(input)
                .await?
                .ok_or_else(|| anyhow!("source audio duration is invalid"))?,
        };
        if duration > self.config.max_duration_seconds as f64 {
            return Err(anyhow!(
                "source audio exceeds the configured duration limit"
            ));
        }
        Ok(duration.ceil() as u64)
    }

    /// Decodes the first audio stream (bounded to just past the duration
    /// limit) and returns how long it played.
    async fn decoded_duration(&self, input: &Path) -> Result<Option<f64>> {
        let limit = (self.config.max_duration_seconds + 1).to_string();
        let output = self
            .run_command(
                Command::new(&self.config.ffmpeg)
                    .args(["-nostdin", "-v", "error", "-i"])
                    .arg(input)
                    .args([
                        "-map",
                        "0:a:0",
                        "-t",
                        &limit,
                        "-f",
                        "null",
                        "-progress",
                        "pipe:1",
                        "-",
                    ]),
                "ffmpeg duration probe",
            )
            .await?;
        Ok(parse_progress_duration(&String::from_utf8_lossy(
            &output.stdout,
        )))
    }
}

/// Last `out_time_us` reported by `ffmpeg -progress`, in seconds.
fn parse_progress_duration(progress: &str) -> Option<f64> {
    progress
        .lines()
        .filter_map(|line| line.trim().strip_prefix("out_time_us="))
        .filter_map(|value| value.parse::<i64>().ok())
        .next_back()
        .map(|micros| micros as f64 / 1_000_000.0)
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
}

/// Decodes and validates an entry. On failure returns the reason and, when it
/// can be read, the job ID and attempt to report the failure against.
fn decode_entry(
    entry: &StreamId,
) -> std::result::Result<AudioJobV1, (String, Option<(String, u32)>)> {
    let payload: String = match entry.map.get("payload") {
        Some(value) => redis::from_redis_value(value)
            .map_err(|error| (format!("payload field: {error}"), None))?,
        None => return Err(("entry has no payload".to_string(), None)),
    };
    let value: serde_json::Value = serde_json::from_str(&payload)
        .map_err(|error| (format!("payload is not JSON: {error}"), None))?;
    let identity = match (
        value.get("jobId").and_then(|id| id.as_str()),
        value.get("attempt").and_then(|attempt| attempt.as_u64()),
    ) {
        (Some(id), Some(attempt)) if is_uuid(id) && attempt > 0 && attempt <= u32::MAX as u64 => {
            Some((id.to_string(), attempt as u32))
        }
        _ => None,
    };
    let job: AudioJobV1 = serde_json::from_value(value)
        .map_err(|error| (format!("contract mismatch: {error}"), identity.clone()))?;
    validate_job(&job).map_err(|error| (error.to_string(), identity))?;
    Ok(job)
}

async fn run_command(
    command: &mut Command,
    stage: &'static str,
    limit: Duration,
) -> Result<std::process::Output> {
    command.kill_on_drop(true);
    let output = timeout(limit, command.output())
        .await
        .with_context(|| format!("{stage} exceeded the configured time limit"))?
        .with_context(|| format!("failed to launch {stage}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "{stage} exited with {}: {}",
            output.status,
            stderr.chars().take(4000).collect::<String>()
        ));
    }
    Ok(output)
}

#[derive(Deserialize)]
struct ProbeOutput {
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
}

#[derive(Deserialize)]
struct ProbeStream {
    codec_type: Option<String>,
}

#[derive(Deserialize)]
struct ProbeFormat {
    duration: Option<String>,
}

async fn checksum_file(path: &Path) -> Result<(u64, String)> {
    let mut file = File::open(path).await?;
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).await?;
        if count == 0 {
            break;
        }
        size += count as u64;
        hash.update(&buffer[..count]);
    }
    Ok((size, hex::encode(hash.finalize())))
}

async fn store_output(
    root: &Path,
    job: &AudioJobV1,
    request: &AudioOutputRequest,
    source: &Path,
    mime_type: &'static str,
    max_output_bytes: u64,
) -> Result<ProcessedOutput> {
    let destination = storage_path(root, &request.storage_key)?;
    let parent = destination
        .parent()
        .ok_or_else(|| anyhow!("output has no parent directory"))?;
    fs::create_dir_all(parent).await?;
    let canonical_root = fs::canonicalize(root).await?;
    let canonical_parent = fs::canonicalize(parent).await?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(anyhow!("output directory escapes storage root"));
    }

    let (size_bytes, checksum) = checksum_file(source).await?;
    if size_bytes == 0 || size_bytes > max_output_bytes {
        return Err(anyhow!("{} output size is invalid", request.role));
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let temporary = parent.join(format!(".{}.{}.partial", job.job_id, nonce));
    let stored = async {
        fs::copy(source, &temporary).await?;
        fs::rename(&temporary, &destination).await
    }
    .await;
    if let Err(error) = stored {
        let _ = fs::remove_file(&temporary).await;
        return Err(error.into());
    }

    Ok(ProcessedOutput {
        role: request.role.to_uppercase(),
        storage_key: request.storage_key.clone(),
        mime_type,
        size_bytes,
        checksum,
    })
}

/// Removes work directories older than `max_age` left by crashed workers.
async fn sweep_work_dirs(root: &Path, max_age: Duration) {
    let Ok(mut entries) = fs::read_dir(root.join(".worker-tmp")).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let stale = entry
            .metadata()
            .await
            .ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if stale {
            info!(path = %entry.path().display(), "removing stale work directory");
            let _ = fs::remove_dir_all(entry.path()).await;
        }
    }
}

// ----------------------------------------------------------------- stream

async fn ensure_consumer_group(connection: &mut MultiplexedConnection) -> Result<()> {
    let result: redis::RedisResult<()> = redis::cmd("XGROUP")
        .arg("CREATE")
        .arg(STREAM)
        .arg(GROUP)
        .arg("0-0")
        .arg("MKSTREAM")
        .query_async(connection)
        .await;
    match result {
        Ok(()) => Ok(()),
        Err(error) if error.to_string().contains("BUSYGROUP") => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn is_missing_group(error: &anyhow::Error) -> bool {
    error.to_string().contains("NOGROUP")
}

fn first_entry(reply: Option<StreamReadReply>) -> Option<StreamId> {
    reply
        .into_iter()
        .flat_map(|reply| reply.keys)
        .flat_map(|key| key.ids)
        .next()
}

/// Own pending entries first (unless backing off), then entries abandoned by
/// dead consumers, then new entries.
async fn next_entry(
    connection: &mut MultiplexedConnection,
    config: &Config,
    retry_own: bool,
) -> Result<Option<StreamId>> {
    if retry_own {
        let own: Option<StreamReadReply> = redis::cmd("XREADGROUP")
            .arg("GROUP")
            .arg(GROUP)
            .arg(&config.consumer)
            .arg("COUNT")
            .arg(1)
            .arg("STREAMS")
            .arg(STREAM)
            .arg("0")
            .query_async(connection)
            .await?;
        if let Some(entry) = first_entry(own) {
            return Ok(Some(entry));
        }
    }
    let claimed: StreamAutoClaimReply = redis::cmd("XAUTOCLAIM")
        .arg(STREAM)
        .arg(GROUP)
        .arg(&config.consumer)
        .arg(config.claim_idle_ms)
        .arg("0-0")
        .arg("COUNT")
        .arg(1)
        .query_async(connection)
        .await?;
    if let Some(entry) = claimed.claimed.into_iter().next() {
        warn!(stream_id = %entry.id, "reclaimed an entry abandoned by another consumer");
        return Ok(Some(entry));
    }
    let fresh: Option<StreamReadReply> = redis::cmd("XREADGROUP")
        .arg("GROUP")
        .arg(GROUP)
        .arg(&config.consumer)
        .arg("COUNT")
        .arg(1)
        .arg("BLOCK")
        .arg(5_000)
        .arg("STREAMS")
        .arg(STREAM)
        .arg(">")
        .query_async(connection)
        .await?;
    Ok(first_entry(fresh))
}

async fn acknowledge(connection: &mut MultiplexedConnection, entry_id: &str) -> Result<()> {
    let _: usize = redis::cmd("XACK")
        .arg(STREAM)
        .arg(GROUP)
        .arg(entry_id)
        .query_async(connection)
        .await?;
    Ok(())
}

fn next_backoff(current: Duration) -> Duration {
    (current * 2).clamp(Duration::from_secs(2), Duration::from_secs(60))
}

async fn main_loop() -> Result<()> {
    let config = Config::from_env()?;
    let engine = DemucsSubprocess::from_env()?;
    engine.check_device().await?;
    let transcriber = WhisperSubprocess::from_env(&engine.device)?;
    info!(model = %transcriber.model, device = %transcriber.device, "Whisper transcription enabled");
    let mut connection_info = config.redis_url.as_str().into_connection_info()?;
    if let Ok(password) = env::var("REDIS_PASSWORD")
        && !password.is_empty()
    {
        connection_info.redis.password = Some(password);
    }
    let client = redis::Client::open(connection_info)?;
    let mut connection = client.get_multiplexed_async_connection().await?;
    ensure_consumer_group(&mut connection).await?;
    sweep_work_dirs(&config.storage_root, config.process_timeout * 3).await;

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::spawn(async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
        info!("shutdown requested");
        let _ = stop_tx.send(true);
    });

    let worker = Worker {
        api: Api {
            http: Client::builder().timeout(Duration::from_secs(30)).build()?,
            base: config.api_url.clone(),
            token: config.token.clone(),
        },
        engine: Arc::new(engine),
        transcriber: Arc::new(transcriber),
        redis: connection.clone(),
        config: config.clone(),
    };
    info!(stream = STREAM, group = GROUP, consumer = %config.consumer, "audio worker started");

    let mut backoff = Duration::ZERO;
    while !*stop_rx.borrow() {
        if !backoff.is_zero() {
            tokio::select! {
                _ = sleep(backoff) => {}
                _ = stop_rx.wait_for(|stop| *stop) => break,
            }
        }
        let entry = tokio::select! {
            entry = next_entry(&mut connection, &config, backoff.is_zero()) => entry,
            _ = stop_rx.wait_for(|stop| *stop) => break,
        };
        match entry {
            Ok(None) => backoff = Duration::ZERO,
            Ok(Some(entry)) => match worker.handle_entry(&entry, &mut stop_rx).await {
                EntryResult::Ack => {
                    if let Err(error) = acknowledge(&mut connection, &entry.id).await {
                        error!(stream_id = %entry.id, %error, "failed to acknowledge audio job");
                    }
                    backoff = Duration::ZERO;
                }
                EntryResult::Pending => backoff = next_backoff(backoff),
            },
            // Redis lost its data (emptied or replaced) while we ran: the
            // group is gone. Recreate it; the API re-sends the lost jobs.
            Err(error) if is_missing_group(&error) => {
                warn!("audio consumer group is missing; recreating it");
                match ensure_consumer_group(&mut connection).await {
                    Ok(()) => backoff = Duration::ZERO,
                    Err(error) => {
                        error!(%error, "could not recreate the audio consumer group");
                        backoff = next_backoff(backoff);
                    }
                }
            }
            Err(error) => {
                error!(%error, "audio stream read failed");
                backoff = next_backoff(backoff);
            }
        }
    }
    info!("audio worker stopped");
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();
    if let Err(error) = main_loop().await {
        error!(%error, "audio worker exited");
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn recognizes_a_missing_consumer_group() {
        assert!(is_missing_group(&anyhow!(
            "NOGROUP: No such key 'karaoke:audio:jobs:v1' or consumer group 'karaoke-audio-workers'"
        )));
        assert!(!is_missing_group(&anyhow!("Connection refused")));
    }

    #[test]
    fn accepts_only_known_demucs_devices() {
        for device in ["cpu", "cuda", "cuda:0", "cuda:12"] {
            assert!(is_valid_device(device), "{device}");
        }
        for device in ["", "gpu", "cuda:", "cuda:x", "mps", "cuda:0;rm"] {
            assert!(!is_valid_device(device), "{device}");
        }
    }

    #[test]
    fn progress_duration_uses_the_last_report() {
        let progress = "out_time_us=1000000\nprogress=continue\nout_time_us=212345678\nout_time=00:03:32.345678\nprogress=end\n";
        assert_eq!(parse_progress_duration(progress), Some(212.345678));
        assert_eq!(
            parse_progress_duration("out_time_us=N/A\nprogress=end\n"),
            None
        );
        assert_eq!(parse_progress_duration("out_time_us=0\n"), None);
        assert_eq!(parse_progress_duration(""), None);
    }

    fn entry(payload: &str) -> StreamId {
        let mut map = HashMap::new();
        map.insert(
            "payload".to_string(),
            redis::Value::BulkString(payload.as_bytes().to_vec()),
        );
        StreamId {
            id: "1-0".to_string(),
            map,
        }
    }

    #[test]
    fn rejects_placeholder_and_short_tokens() {
        assert!(validate_token("replace-with-a-long-random-secret").is_err());
        assert!(validate_token("short").is_err());
        assert!(validate_token(&"f".repeat(64)).is_ok());
    }

    #[test]
    fn decodes_valid_entries() {
        let payload = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/contracts/fixtures/valid/audio-processing.v1.job.json"
        ))
        .unwrap();
        assert!(decode_entry(&entry(&payload)).is_ok());
    }

    #[test]
    fn reports_identity_of_invalid_but_identifiable_entries() {
        let (_, identity) = decode_entry(&entry(
            r#"{"jobId":"11111111-1111-4111-8111-111111111111","attempt":2,"contractVersion":9}"#,
        ))
        .unwrap_err();
        assert_eq!(
            identity,
            Some(("11111111-1111-4111-8111-111111111111".to_string(), 2))
        );
        let (_, identity) = decode_entry(&entry("not json")).unwrap_err();
        assert_eq!(identity, None);
    }

    #[test]
    fn backs_off_exponentially_up_to_a_minute() {
        assert_eq!(next_backoff(Duration::ZERO), Duration::from_secs(2));
        assert_eq!(next_backoff(Duration::from_secs(2)), Duration::from_secs(4));
        assert_eq!(
            next_backoff(Duration::from_secs(50)),
            Duration::from_secs(60)
        );
    }

    #[test]
    fn progress_is_monotonic() {
        let progress = Progress::new(1);
        progress.set(35);
        progress.set(10);
        assert_eq!(progress.get(), 35);
    }
}
