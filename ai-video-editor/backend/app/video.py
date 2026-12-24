"""Đọc khung hình qua FFmpeg; dùng chung cho video mẫu và clip căn nhà."""
import subprocess
from pathlib import Path
from typing import Iterator

import numpy as np

from .media import SAFE_INPUT


def frames(path: Path, size: tuple[int, int], fps: float, start: float = 0, length: float | None = None
           ) -> Iterator[tuple[float, np.ndarray]]:
    w, h = size
    window = ["-t", f"{length:.3f}"] if length else []
    process = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-ss", f"{start:.3f}", *window, "-i", str(path),
         "-map", "0:V:0", "-vf", f"fps={fps:.5f},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        index = 0
        while len(data := process.stdout.read(w * h * 3)) == w * h * 3:
            yield start + index / fps, np.frombuffer(data, np.uint8).reshape(h, w, 3)
            index += 1
    finally:
        process.kill()
        process.stdout.close()
        process.wait()


def scaled(meta: dict, long_side: int, multiple: int) -> tuple[int, int]:
    scale = min(1, long_side / max(meta["width"], meta["height"]))
    return tuple(max(multiple, round(meta[k] * scale / multiple) * multiple) for k in ("width", "height"))
