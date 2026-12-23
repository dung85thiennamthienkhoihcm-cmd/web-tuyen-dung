#!/usr/bin/env python3
"""Cài những gì còn thiếu, build giao diện nếu cần rồi chạy ứng dụng: python start.py"""
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
FRONTEND = ROOT / "frontend"


def changed(stamp: Path, files: list[Path]) -> str | None:
    """Trả về mã băm mới nếu các file đã đổi so với lần ghi dấu trước."""
    digest = hashlib.sha256(b"".join(f.read_bytes() for f in sorted(files))).hexdigest()
    return None if stamp.exists() and stamp.read_text() == digest else digest


def main() -> None:
    if sys.version_info < (3, 12):
        sys.exit("Cần Python 3.12 trở lên.")
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            print(f"CẢNH BÁO: chưa có {tool}, ứng dụng sẽ không xử lý được video. Xem README.md.")

    if not PYTHON.exists():
        subprocess.run([sys.executable, "-m", "venv", str(VENV)], check=True)
    requirements = ROOT / "backend" / "requirements.txt"
    stamp = VENV / "requirements.stamp"
    if digest := changed(stamp, [requirements]):
        print("Đang cài thư viện Python...")
        subprocess.run([str(PYTHON), "-m", "pip", "install", "-q", "-r", str(requirements)], check=True)
        stamp.write_text(digest)

    sources = [p for p in (FRONTEND / "src").rglob("*") if p.is_file()]
    sources += [FRONTEND / n for n in ("index.html", "package-lock.json", "vite.config.js", "tsconfig.json")]
    stamp = FRONTEND / "dist" / ".build-stamp"
    if digest := changed(stamp, sources):
        npm = shutil.which("npm")
        if not npm:
            sys.exit("Cần Node.js 22 trở lên để build giao diện. Xem README.md.")
        print("Đang build giao diện...")
        subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=FRONTEND, check=True)
        subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)
        stamp.write_text(digest)

    host, port = os.environ.get("AVE_HOST", "127.0.0.1"), os.environ.get("AVE_PORT", "8000")
    print(f"\nMở trình duyệt tại http://localhost:{port}  (nhấn Ctrl+C để dừng)\n")
    try:
        subprocess.run(
            [str(PYTHON), "-m", "uvicorn", "app.main:create_app", "--factory", "--host", host, "--port", port],
            cwd=ROOT / "backend",
        )
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
