"""Application settings, loaded from environment variables (prefix ``WOL_``) and an optional ``.env``."""

from __future__ import annotations

import secrets
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import quote

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="WOL_",
        env_file=(str(REPO_ROOT / ".env"), ".env"),
        extra="ignore",
    )

    env: Literal["dev", "test", "demo"] = "dev"
    data_dir: Path = REPO_ROOT / "data"
    # PostgreSQL 17 + pgvector (compose service "db"). Default: the compose db published on this computer.
    database_url: str | None = None
    db_password: str = "wol"  # noqa: S105 - local dev default (WOL_DB_PASSWORD, shared with compose.yaml)

    # --- security ---
    secret_key: str = Field(default_factory=lambda: secrets.token_urlsafe(32))
    admin_password: str | None = None  # if unset, a random one is generated and written to data_dir
    admin_token_ttl_hours: int = 12
    pairing_code_ttl_seconds: int = 300
    media_token_ttl_seconds: int = 3600
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://localhost:5174",
        "https://localhost:5173",
        "https://localhost:5174",
    ]
    max_upload_bytes: int = 8 * 1024 * 1024
    max_audio_bytes: int = 6 * 1024 * 1024
    max_chunk_bytes: int = 2 * 1024 * 1024

    # --- privacy / retention ---
    retention_hours: float = 24.0
    retention_sweep_seconds: int = 300
    blur_faces_in_stored_frames: bool = True
    blur_faces_in_live_view: bool = True  # the helper's live video (dashboard) is blurred too
    keep_original_frames: bool = True

    # --- streaming ---
    ffmpeg_path: str | None = None  # default: imageio-ffmpeg bundled binary
    analysis_fps: float = 2.0
    hls_segment_seconds: float = 1.0
    hls_list_size: int = 6
    stream_chunk_queue: int = 256
    analysis_queue_size: int = 6

    # --- frame selection thresholds (see docs/PROJECT_REPORT.md) ---
    blur_threshold: float = 60.0  # variance of Laplacian on 640px-wide grey frame
    dark_threshold: float = 55.0  # mean luminance 0..255
    bright_threshold: float = 215.0
    min_contrast: float = 18.0
    novelty_threshold: float = 0.22  # normalised pHash hamming distance
    novelty_history: int = 8
    keepalive_seconds: float = 12.0  # keep a sharp frame at least this often while streaming
    current_view_max_age_s: float = 10.0

    # --- AI backends ---
    ocr_backend: Literal["easyocr", "none"] = "easyocr"
    ocr_languages: list[str] = ["en", "fr"]
    ocr_min_confidence: float = 0.30
    detector_backend: Literal["hf", "none"] = "hf"
    detector_model: str = "PekingU/rtdetr_r18vd_coco_o365"
    detector_threshold: float = 0.5
    # metric depth from the camera picture (no LiDAR/ToF needed): object distances, door widths, close surfaces
    depth_backend: Literal["hf", "none"] = "hf"
    depth_model: str = "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf"
    depth_short_side: int = 252  # model input; 252 px ~160 ms on a laptop CPU, 364 px ~300 ms
    open_vocab_model: str | None = "google/owlvit-base-patch32"
    open_vocab_labels: list[str] = ["door", "sign", "stairs", "exit sign", "elevator", "window"]
    open_vocab_threshold: float = 0.12
    embedding_backend: Literal["sentence-transformers", "hashing"] = "sentence-transformers"
    text_embedding_model: str = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
    clip_image_model: str = "sentence-transformers/clip-ViT-B-32"
    clip_text_model: str = "sentence-transformers/clip-ViT-B-32-multilingual-v1"
    enable_image_embeddings: bool = True
    asr_backend: Literal["faster-whisper", "none"] = "faster-whisper"
    asr_model: str = "base"
    asr_compute_type: str = "int8"
    asr_timeout_s: float = 45.0
    # "llamacpp": a local llama.cpp server on the GPU (scripts/windows/start-vlm-gpu.ps1); vlm_model is then only
    # the label shown/logged (e.g. "Qwen/Qwen3-VL-4B-Instruct-GGUF:Q4_K_M")
    vlm_backend: Literal["none", "smolvlm", "qwen3vl", "llamacpp"] = "none"
    vlm_model: str = "HuggingFaceTB/SmolVLM-256M-Instruct"
    vlm_llamacpp_url: str = "http://127.0.0.1:8090"
    vlm_timeout_s: float = 90.0
    vlm_max_new_tokens: int = 60
    vlm_nav_max_new_tokens: int = 70  # five short "Ahead/Left/Right/Way/Door" lines
    vlm_nav_image_side: int = 448
    nav_live_max_age_s: float = 3.0  # a walking answer uses a live frame at most this old
    answer_timeout_s: float = 120.0
    preload_models: bool = False
    cpu_threads: int = 4

    # --- WebRTC (live video + human call audio) ---
    # LAN-only by default: no STUN/TURN. Add e.g. "stun:stun.l.google.com:19302" only if a network needs it
    # (STUN discovers public addresses; it does NOT relay media - that needs a TURN server).
    rtc_ice_servers: list[str] = []
    # Container mode (Docker): WebRTC uses only these UDP ports (published 1:1 by compose) and puts the laptop's
    # address in its candidates - the IP the client connected to, or rtc_advertise_ip. Empty = native run.
    rtc_udp_ports: str = ""
    rtc_advertise_ip: str = ""
    rtc_max_viewers: int = 3
    rtc_viewer_fps: float = 15.0
    rtc_ring_timeout_s: float = 30.0
    operator_name: str = "your helper"  # spoken to the phone user, e.g. "your helper wants to talk"
    rtc_max_message_bytes: int = 70_000
    rtc_reauth_s: float = 10.0  # re-check the token of open signaling sockets (revocation takes effect)

    obstacle_fps: float = 10.0  # looming-cue samples per second while the phone user has it switched on
    obstacle_proximity_interval_s: float = 1.0  # object-detector proximity check on the live frame
    obstacle_cooldown_s: float = 2.5
    # --- proactive bonus ---
    proactive_cooldown_s: float = 45.0
    proactive_global_min_interval_s: float = 12.0
    proactive_door_threshold: float = 0.25
    proactive_text_min_conf: float = 0.6

    @field_validator("data_dir")
    @classmethod
    def _abs(cls, v: Path) -> Path:
        return v.resolve()

    @property
    def db_url(self) -> str:
        return self.database_url or (
            f"postgresql+psycopg://wol:{quote(self.db_password, safe='')}@127.0.0.1:15432/wol"
        )

    @property
    def media_dir(self) -> Path:
        return self.data_dir / "media"

    @property
    def hls_dir(self) -> Path:
        return self.data_dir / "hls"

    def ensure_dirs(self) -> None:
        for d in (self.data_dir, self.media_dir, self.hls_dir):
            d.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    return Settings()
