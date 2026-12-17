//! Versioned contracts shared with the API (see `packages/contracts`).

use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
};

pub const STREAM: &str = "karaoke:audio:jobs:v1";
pub const GROUP: &str = "karaoke-audio-workers";

/// Separates an original into `instrumental` and `vocals` WAVs.
pub const MODE_REMOVE_VOCALS: &str = "remove-vocals";
/// Transcribes a separated `vocals` WAV into one `transcript` JSON file.
pub const MODE_TRANSCRIBE_VOCALS: &str = "transcribe-vocals";

/// `audio-processing.v1` job.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioJobV1 {
    pub contract_version: u8,
    pub job_id: String,
    pub song_id: String,
    pub mode: String,
    pub attempt: u32,
    pub max_attempts: u32,
    pub input: AudioInput,
    pub outputs: Vec<AudioOutputRequest>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioInput {
    pub storage_key: String,
    pub sha256: String,
    pub mime_type: String,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioOutputRequest {
    pub role: String,
    pub storage_key: String,
    pub format: String,
}

/// `audio-processing-status.v1` callback body.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusCallback {
    pub contract_version: u8,
    pub attempt: u32,
    pub status: &'static str,
    pub progress: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outputs: Option<Vec<ProcessedOutput>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessedOutput {
    pub role: String,
    pub storage_key: String,
    pub mime_type: &'static str,
    pub size_bytes: u64,
    pub checksum: String,
}

impl StatusCallback {
    pub fn running(attempt: u32, progress: u8) -> Self {
        Self {
            contract_version: 1,
            attempt,
            status: "RUNNING",
            progress: progress.min(99),
            error_code: None,
            error_message: None,
            outputs: None,
        }
    }

    pub fn succeeded(attempt: u32, outputs: Vec<ProcessedOutput>) -> Self {
        Self {
            contract_version: 1,
            attempt,
            status: "SUCCEEDED",
            progress: 100,
            error_code: None,
            error_message: None,
            outputs: Some(outputs),
        }
    }

    pub fn failed(attempt: u32, progress: u8, code: &'static str, message: &str) -> Self {
        let message: String = message.chars().take(2000).collect();
        Self {
            contract_version: 1,
            attempt,
            status: "FAILED",
            progress: progress.min(100),
            error_code: Some(code),
            error_message: Some(if message.is_empty() {
                code.to_string()
            } else {
                message
            }),
            outputs: None,
        }
    }
}

/// What the worker must do after a callback, decided by the API's `errorCode`.
#[derive(Debug, PartialEq, Eq)]
pub enum CallbackOutcome {
    Accepted,
    /// Superseded attempt, finished job, unknown job: acknowledge and stop.
    Obsolete(String),
    /// The API rejected the outputs: report FAILED, then acknowledge.
    Rejected(String),
    /// The worker sent an invalid body: a bug; acknowledge, retrying cannot help.
    Invalid(String),
    /// Authorization, server or network problem: keep the entry pending.
    Retry(String),
}

pub fn classify_callback(status: u16, body: &str) -> CallbackOutcome {
    if (200..300).contains(&status) {
        return CallbackOutcome::Accepted;
    }
    let parsed: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let field = |name: &str| {
        parsed
            .as_ref()
            .and_then(|value| value.get(name))
            .and_then(|value| value.as_str())
            .map(str::to_string)
    };
    let code = field("errorCode").unwrap_or_default();
    let message: String = field("message")
        .unwrap_or_else(|| format!("HTTP {status}"))
        .chars()
        .take(500)
        .collect();
    match code.as_str() {
        "STALE_ATTEMPT" | "TERMINAL_STATE" | "UNKNOWN_JOB" | "JOB_MISMATCH" => {
            CallbackOutcome::Obsolete(code)
        }
        "INVALID_OUTPUT" => CallbackOutcome::Rejected(message),
        _ if status == 400 => CallbackOutcome::Invalid(format!("{code} {message}")),
        _ => CallbackOutcome::Retry(format!("HTTP {status} {code} {message}")),
    }
}

pub fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.char_indices().all(|(index, char)| match index {
            8 | 13 | 18 | 23 => char == '-',
            _ => char.is_ascii_hexdigit(),
        })
}

pub fn storage_path(root: &Path, key: &str) -> Result<PathBuf> {
    let relative = Path::new(key);
    if key.is_empty()
        || relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(anyhow!("storage key contains an unsafe path"));
    }
    let path = root.join(relative);
    if !path.starts_with(root) {
        return Err(anyhow!("storage key is outside storage root"));
    }
    Ok(path)
}

pub fn validate_job(job: &AudioJobV1) -> Result<()> {
    // Allowed output roles (all required) and their format, per mode.
    let (roles_allowed, format): (&[&str], &str) = match job.mode.as_str() {
        MODE_REMOVE_VOCALS => (&["instrumental", "vocals"], "wav"),
        MODE_TRANSCRIBE_VOCALS => (&["transcript"], "json"),
        _ => return Err(anyhow!("unsupported audio job mode")),
    };
    if job.contract_version != 1 {
        return Err(anyhow!("unsupported audio job contract"));
    }
    if job.attempt == 0 || job.max_attempts < job.attempt {
        return Err(anyhow!("invalid job attempt metadata"));
    }
    if !is_uuid(&job.job_id) || !is_uuid(&job.song_id) || job.created_at.is_empty() {
        return Err(anyhow!("invalid job metadata"));
    }
    if job.input.sha256.len() != 64
        || !job
            .input
            .sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(anyhow!("invalid source checksum"));
    }
    if job.input.mime_type.trim().is_empty() || job.outputs.len() != roles_allowed.len() {
        return Err(anyhow!("job inputs or outputs are invalid"));
    }
    let mut roles = HashSet::new();
    let prefix = format!(
        "processed/{}/{}/attempt-{}/",
        job.song_id, job.job_id, job.attempt
    );
    for output in &job.outputs {
        if !roles_allowed.contains(&output.role.as_str())
            || output.format != format
            || !output.storage_key.starts_with(&prefix)
            || !roles.insert(output.role.as_str())
            || storage_path(Path::new("/safe-root"), &output.storage_key).is_err()
        {
            return Err(anyhow!("job output declaration is invalid"));
        }
    }
    storage_path(Path::new("/safe-root"), &job.input.storage_key)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURES: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/contracts/fixtures"
    );

    fn fixture(path: &str) -> String {
        std::fs::read_to_string(format!("{FIXTURES}/{path}")).expect("fixture exists")
    }

    fn job() -> AudioJobV1 {
        serde_json::from_str(&fixture("valid/audio-processing.v1.job.json")).unwrap()
    }

    #[test]
    fn accepts_the_shared_job_fixture() {
        assert!(validate_job(&job()).is_ok());
    }

    #[test]
    fn accepts_the_transcription_job_fixture() {
        let job: AudioJobV1 =
            serde_json::from_str(&fixture("valid/audio-processing.v1.transcribe-job.json"))
                .unwrap();
        assert_eq!(job.mode, MODE_TRANSCRIBE_VOCALS);
        assert!(validate_job(&job).is_ok());
    }

    #[test]
    fn rejects_transcription_jobs_with_audio_outputs() {
        let job: AudioJobV1 = serde_json::from_str(&fixture(
            "invalid/audio-processing.v1.transcribe-wav-output.json",
        ))
        .unwrap();
        assert!(validate_job(&job).is_err());
        let mut job = job;
        job.outputs[0].format = "json".to_string();
        job.mode = MODE_REMOVE_VOCALS.to_string();
        assert!(validate_job(&job).is_err());
    }

    #[test]
    fn rejects_the_invalid_job_fixture() {
        let job: AudioJobV1 =
            serde_json::from_str(&fixture("invalid/audio-processing.v1.missing-sha.json")).unwrap();
        assert!(validate_job(&job).is_err());
    }

    #[test]
    fn rejects_unknown_fields() {
        let mut value: serde_json::Value =
            serde_json::from_str(&fixture("valid/audio-processing.v1.job.json")).unwrap();
        value["extra"] = serde_json::json!(true);
        assert!(serde_json::from_value::<AudioJobV1>(value).is_err());
    }

    #[test]
    fn rejects_output_path_outside_current_attempt() {
        let mut job = job();
        job.outputs[0].storage_key = "processed/other/song.wav".to_string();
        assert!(validate_job(&job).is_err());
    }

    #[test]
    fn rejects_path_traversal() {
        assert!(storage_path(Path::new("/data"), "../secret.wav").is_err());
        assert!(storage_path(Path::new("/data"), "/etc/passwd").is_err());
    }

    fn assert_matches_fixture(callback: &StatusCallback, path: &str) {
        let expected: serde_json::Value = serde_json::from_str(&fixture(path)).unwrap();
        assert_eq!(serde_json::to_value(callback).unwrap(), expected);
    }

    #[test]
    fn serializes_status_callbacks_like_the_shared_fixtures() {
        assert_matches_fixture(
            &StatusCallback::running(1, 35),
            "valid/audio-processing-status.v1.running.json",
        );
        assert_matches_fixture(
            &StatusCallback::failed(2, 40, "DEMUCS_FAILED", "Demucs exited with status 1"),
            "valid/audio-processing-status.v1.failed.json",
        );
        let expected: serde_json::Value =
            serde_json::from_str(&fixture("valid/audio-processing-status.v1.succeeded.json"))
                .unwrap();
        let outputs = expected["outputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|output| ProcessedOutput {
                role: output["role"].as_str().unwrap().to_string(),
                storage_key: output["storageKey"].as_str().unwrap().to_string(),
                mime_type: "audio/wav",
                size_bytes: output["sizeBytes"].as_u64().unwrap(),
                checksum: output["checksum"].as_str().unwrap().to_string(),
            })
            .collect();
        assert_matches_fixture(
            &StatusCallback::succeeded(1, outputs),
            "valid/audio-processing-status.v1.succeeded.json",
        );
    }

    #[test]
    fn serializes_transcript_callbacks_like_the_shared_fixture() {
        let path = "valid/audio-processing-status.v1.succeeded-transcript.json";
        let expected: serde_json::Value = serde_json::from_str(&fixture(path)).unwrap();
        let output = &expected["outputs"][0];
        let callback = StatusCallback::succeeded(
            1,
            vec![ProcessedOutput {
                role: "transcript".to_uppercase(),
                storage_key: output["storageKey"].as_str().unwrap().to_string(),
                mime_type: "application/json",
                size_bytes: output["sizeBytes"].as_u64().unwrap(),
                checksum: output["checksum"].as_str().unwrap().to_string(),
            }],
        );
        assert_matches_fixture(&callback, path);
    }

    #[test]
    fn classifies_callback_responses_by_error_code() {
        assert_eq!(classify_callback(200, ""), CallbackOutcome::Accepted);
        for code in [
            "STALE_ATTEMPT",
            "TERMINAL_STATE",
            "UNKNOWN_JOB",
            "JOB_MISMATCH",
        ] {
            let body = format!(r#"{{"statusCode":409,"errorCode":"{code}","message":"x"}}"#);
            assert_eq!(
                classify_callback(409, &body),
                CallbackOutcome::Obsolete(code.to_string())
            );
        }
        assert!(matches!(
            classify_callback(409, r#"{"errorCode":"INVALID_OUTPUT","message":"bad"}"#),
            CallbackOutcome::Rejected(_)
        ));
        assert!(matches!(
            classify_callback(400, r#"{"errorCode":"INVALID_WORKER_STATUS"}"#),
            CallbackOutcome::Invalid(_)
        ));
        assert!(matches!(
            classify_callback(401, r#"{"errorCode":"WORKER_UNAUTHORIZED"}"#),
            CallbackOutcome::Retry(_)
        ));
        assert!(matches!(
            classify_callback(502, "<html>"),
            CallbackOutcome::Retry(_)
        ));
        // An unexplained 409 (e.g. from a proxy) must not drop the job.
        assert!(matches!(
            classify_callback(409, "conflict"),
            CallbackOutcome::Retry(_)
        ));
    }

    #[test]
    fn validates_uuids() {
        assert!(is_uuid("11111111-1111-4111-8111-111111111111"));
        assert!(!is_uuid("11111111111141118111111111111111xxxx"));
    }
}
