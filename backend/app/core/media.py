"""Media file storage with strict path handling (ids are validated hex; paths are confined to media_dir)."""

from __future__ import annotations

import re
import shutil
from pathlib import Path

import cv2
import numpy as np

_ID = re.compile(r"^[0-9a-f]{32}$")


class UnsafePath(ValueError):
    pass


def check_id(value: str) -> str:
    if not _ID.match(value):
        raise UnsafePath("invalid identifier")
    return value


class MediaStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _session_dir(self, session_id: str) -> Path:
        return self.root / check_id(session_id)

    def save_jpeg(
        self, session_id: str, frame_id: str, variant: str, bgr: np.ndarray, quality: int = 85
    ) -> str:
        if variant not in ("orig", "enh"):
            raise UnsafePath("invalid variant")
        d = self._session_dir(session_id)
        d.mkdir(parents=True, exist_ok=True)
        ok, buf = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, quality])
        if not ok:
            raise ValueError("JPEG encoding failed")
        rel = f"{session_id}/{check_id(frame_id)}_{variant}.jpg"
        (self.root / rel).write_bytes(buf.tobytes())
        return rel

    def resolve(self, rel: str) -> Path:
        p = (self.root / rel).resolve()
        if not p.is_relative_to(self.root):
            raise UnsafePath("path escapes media root")
        return p

    def delete(self, rel: str | None) -> None:
        if not rel:
            return
        try:
            self.resolve(rel).unlink(missing_ok=True)
        except UnsafePath:
            pass

    def delete_session(self, session_id: str) -> None:
        d = self._session_dir(session_id)
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)

    def orphan_files(self, known: set[str]) -> list[Path]:
        out = []
        for p in self.root.glob("*/*.jpg"):
            rel = p.relative_to(self.root).as_posix()
            if rel not in known:
                out.append(p)
        return out


def decode_image(data: bytes) -> np.ndarray | None:
    """Decode untrusted image bytes; returns None for corrupt/unsupported input."""
    if not data:
        return None
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.ndim != 3 or img.shape[0] < 16 or img.shape[1] < 16:
        return None
    if img.shape[0] * img.shape[1] > 40_000_000:
        return None
    return img
