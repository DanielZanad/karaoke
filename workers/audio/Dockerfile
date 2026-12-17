FROM rust:1-bookworm AS builder
WORKDIR /build
COPY workers/audio/Cargo.toml workers/audio/Cargo.lock ./
COPY workers/audio/src ./src
RUN cargo build --release

FROM python:3.11-slim-bookworm AS runtime
# PyTorch build: `cpu` (default, small image) or a CUDA variant such as
# `cu128` for NVIDIA GPUs (set by infra/compose.gpu.yaml). CUDA wheels bundle
# their CUDA libraries; only the NVIDIA driver comes from the host.
ARG TORCH_VARIANT=cpu
ENV DEBIAN_FRONTEND=noninteractive \
    PATH="/opt/demucs/bin:$PATH" \
    HOME=/home/worker \
    PYTHONUNBUFFERED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python -m venv /opt/demucs \
    && /opt/demucs/bin/pip install --no-cache-dir "torch==2.7.1+${TORCH_VARIANT}" "torchaudio==2.7.1+${TORCH_VARIANT}" --index-url "https://download.pytorch.org/whl/${TORCH_VARIANT}" --extra-index-url https://pypi.org/simple \
    && /opt/demucs/bin/pip install --no-cache-dir demucs==4.0.1 openai-whisper==20250625 \
    && useradd --system --uid 1000 --create-home worker \
    && mkdir -p /app/storage /home/worker/.cache/torch /home/worker/.cache/whisper \
    && chown -R worker:worker /app/storage /home/worker
COPY --from=builder /build/target/release/karaoke-audio-worker /usr/local/bin/karaoke-audio-worker
# Whisper transcription of separated vocals (`transcribe-vocals` jobs).
COPY workers/audio/transcribe.py /app/transcribe.py
WORKDIR /app
USER worker
ENTRYPOINT ["/usr/local/bin/karaoke-audio-worker"]
