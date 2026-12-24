"""Đọc metadata và tạo ảnh đại diện/proxy bằng FFmpeg. Không bao giờ ghi vào file gốc."""
import json
import subprocess
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import Callable

ALLOWED_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mts", ".m2ts"}

# Chỉ cho đọc container video và file cục bộ: một playlist đổi đuôi thành .mp4
# không thể khiến FFmpeg mở file khác trên máy hoặc gọi ra mạng.
SAFE_INPUT = [
    "-protocol_whitelist", "file",
    "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts",
]


class MediaError(Exception):
    """Lỗi có thông báo tiếng Việt để hiện cho người dùng."""


def _fps(value: str | None) -> float | None:
    try:
        rate = float(Fraction(value or "0"))
    except (ValueError, ZeroDivisionError):
        return None
    return round(rate, 3) if rate > 0 else None


def probe(path: Path) -> dict:
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", *SAFE_INPUT, "-show_format", "-show_streams", "-of", "json", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
        )
    except FileNotFoundError:
        raise MediaError("Máy chưa cài FFmpeg (thiếu lệnh ffprobe).")
    except subprocess.TimeoutExpired:
        raise MediaError("Đọc tệp quá lâu, có thể tệp bị hỏng.")
    if result.returncode != 0:
        raise MediaError("Không đọc được tệp: tệp bị hỏng hoặc không phải video.")

    info = json.loads(result.stdout)
    streams = info.get("streams", [])
    video = next(
        (s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")),
        None,
    )
    if video is None:
        raise MediaError("Tệp không có hình ảnh video.")
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    duration = float(info.get("format", {}).get("duration") or video.get("duration") or 0)
    if duration <= 0:
        raise MediaError("Không xác định được thời lượng video.")

    # Điện thoại quay dọc thường lưu khung ngang kèm góc xoay: báo kích thước như khi xem.
    rotation = next((int(d["rotation"]) for d in video.get("side_data_list", []) if "rotation" in d), 0) % 360
    width, height = int(video["width"]), int(video["height"])
    if rotation in (90, 270):
        width, height = height, width

    return {
        "duration": round(duration, 3),
        "width": width,
        "height": height,
        "rotation": rotation,
        "fps": _fps(video.get("avg_frame_rate")) or _fps(video.get("r_frame_rate")),
        "video_codec": video.get("codec_name"),
        "pixel_format": video.get("pix_fmt"),
        "color_space": video.get("color_space"),
        "color_transfer": video.get("color_transfer"),
        "hdr": video.get("color_transfer") in ("smpte2084", "arib-std-b67"),
        "has_audio": audio is not None,
        "audio_codec": audio.get("codec_name") if audio else None,
        "audio_sample_rate": int(audio["sample_rate"]) if audio and audio.get("sample_rate") else None,
        "audio_channels": audio.get("channels") if audio else None,
    }


@lru_cache(maxsize=1)
def _has_zscale() -> bool:
    listed = subprocess.run(["ffmpeg", "-v", "error", "-filters"], capture_output=True, text=True).stdout
    return " zscale " in listed


def tone_map(meta: dict) -> str:
    """Đoạn filter đưa HDR (HLG/PQ của điện thoại) về màu thường. Bản FFmpeg thiếu zscale thì giữ nguyên."""
    if not meta.get("hdr") or not _has_zscale():
        return ""
    transfer = meta.get("color_transfer") or "arib-std-b67"
    return (f",zscale=tin={transfer}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,"
            "tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p")


def make_thumbnail(source: Path, target: Path, meta: dict, run: Callable) -> None:
    run([
        "ffmpeg", "-v", "error", "-nostdin", "-y", *SAFE_INPUT, "-ss", f"{min(1.0, meta["duration"] / 2):.3f}",
        "-i", str(source), "-map", "0:V:0", "-frames:v", "1",
        "-vf", f"scale=480:480:force_original_aspect_ratio=decrease:force_divisible_by=2{tone_map(meta)}", str(target),
    ])


def make_proxy(source: Path, target: Path, meta: dict, run: Callable) -> None:
    """Bản xem thử H.264 nhẹ: trình duyệt nào cũng phát được, kể cả khi gốc là HEVC."""
    run([
        "ffmpeg", "-v", "error", "-nostdin", "-y", "-progress", "pipe:1", *SAFE_INPUT, "-i", str(source),
        "-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn",
        "-vf", f"scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2{tone_map(meta)},format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", str(target),
    ])
