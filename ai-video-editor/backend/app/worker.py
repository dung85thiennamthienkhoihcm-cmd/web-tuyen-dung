"""Hàng đợi xử lý tư liệu và phân tích phong cách: một luồng, lần lượt từng tệp để máy cấu hình thấp vẫn chạy được.

Trạng thái nằm trong bảng assets và styles nên tắt app giữa chừng rồi mở lại sẽ làm tiếp.
"""
import json
import logging
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path

from . import media, resources
from .config import Settings
from .db import Database

log = logging.getLogger("ave.worker")


class Cancelled(Exception):
    pass


class Worker:
    def __init__(self, settings: Settings, db: Database):
        self.settings, self.db = settings, db
        self._wake = threading.Event()
        self._stopping = threading.Event()
        self._lock = threading.Lock()
        self._idle = threading.Condition(self._lock)
        self._current: str | None = None
        self._cancelled = False
        self._process: subprocess.Popen | None = None
        self._thread = threading.Thread(target=self._loop, name="media-worker", daemon=True)

    def start(self) -> None:
        with self.db.connect() as c:
            for table in ("assets", "styles"):
                c.execute(f"UPDATE {table} SET status = 'queued', progress = 0 WHERE status = 'processing'")
        self._thread.start()
        self.wake()

    def stop(self) -> None:
        self._stopping.set()
        self.wake()
        with self._lock:
            self._kill()
        self._thread.join(timeout=10)

    def wake(self) -> None:
        self._wake.set()

    def cancel(self, ids: list[str]) -> None:
        """Dừng việc đang chạy trên các tệp này và chờ nhả file. Gọi sau khi đã xóa dòng trong DB."""
        with self._idle:
            if self._current in ids:
                self._kill()
                self._idle.wait_for(lambda: self._current not in ids, timeout=10)

    def _kill(self) -> None:
        self._cancelled = True
        if self._process:
            self._process.kill()

    def _loop(self) -> None:
        while not self._stopping.is_set():
            self._wake.clear()
            claimed = self._claim()
            if claimed is None:
                self._wake.wait()
                continue
            table, row = claimed
            try:
                (self._process_asset if table == "assets" else self._analyse_style)(row)
            except Cancelled:
                log.info("Đã dừng xử lý %s", row["id"])
            except media.MediaError as e:
                self._fail(table, row["id"], str(e))
            except Exception:
                log.exception("Lỗi xử lý %s", row["id"])
                self._fail(table, row["id"], "Lỗi không mong muốn khi xử lý, xem nhật ký của ứng dụng.")
            finally:
                with self._idle:
                    self._current = None
                    self._idle.notify_all()

    def _claim(self):
        # Giữ khóa suốt quá trình nhận việc để cancel() không lọt vào giữa.
        with self._lock, self.db.connect() as c:
            for table in ("assets", "styles"):  # video trước, phân tích sau
                row = c.execute(f"SELECT * FROM {table} WHERE status = 'queued' ORDER BY created_at LIMIT 1").fetchone()
                if row:
                    c.execute(f"UPDATE {table} SET status = 'processing', progress = 0, error = NULL WHERE id = ?", (row["id"],))
                    self._current = row["id"]
                    self._cancelled = False
                    return table, row
            return None

    def _fail(self, table: str, row_id: str, message: str) -> None:
        with self.db.connect() as c:
            c.execute(f"UPDATE {table} SET status = 'failed', error = ? WHERE id = ?", (message, row_id))

    def _analyse_style(self, row) -> None:
        from .analysis import analyse  # nạp OpenCV và ONNX chỉ khi cần

        style_id, folder = row["id"], self.settings.style_dir(row["id"])
        with self.db.connect() as c:
            asset = c.execute("SELECT * FROM assets WHERE id = ?", (row["source_asset_id"],)).fetchone()
        if asset is None:
            raise media.MediaError("Video mẫu đã bị xóa.")
        last = ("", 0.0)

        def progress(stage: str, done: float) -> None:
            nonlocal last
            if self._cancelled or self._stopping.is_set():
                raise Cancelled
            if stage != last[0] or done - last[1] >= 0.01:
                last = (stage, done)
                with self.db.connect() as c:
                    c.execute("UPDATE styles SET stage = ?, progress = ? WHERE id = ?", (stage, done, style_id))

        try:
            resources.ensure(self.settings.resources_dir, lambda f: progress("Tải mô hình và font (chỉ lần đầu)", f))
            source = self.settings.project_dir(asset["project_id"]) / "originals" / asset["stored_name"]
            dna = analyse(source, json.loads(asset["metadata"]), self.settings.resources_dir, folder, progress)
            with self.db.connect() as c:
                saved = c.execute(
                    "UPDATE styles SET status = 'ready', stage = '', progress = 1, dna = ?, updated_at = ? WHERE id = ?",
                    (dna.model_dump_json(), datetime.now(timezone.utc).isoformat(), style_id)).rowcount
                if saved:
                    c.execute("UPDATE projects SET style_id = ? WHERE id = ? AND style_id IS NULL", (style_id, asset["project_id"]))
        finally:
            with self.db.connect() as c:
                exists = c.execute("SELECT 1 FROM styles WHERE id = ?", (style_id,)).fetchone()
            if not exists:
                shutil.rmtree(folder, ignore_errors=True)

    def _process_asset(self, row) -> None:
        folder = self.settings.project_dir(row["project_id"])
        source = folder / "originals" / row["stored_name"]
        derived = folder / "derived"
        derived.mkdir(parents=True, exist_ok=True)

        meta = media.probe(source)
        with self.db.connect() as c:
            c.execute("UPDATE assets SET metadata = ? WHERE id = ?", (json.dumps(meta), row["id"]))

        def run(command: list[str]) -> None:
            self._run(command, row["id"], meta["duration"])

        media.make_thumbnail(source, derived / f"{row['id']}.jpg", meta["duration"], run)
        partial = derived / f"{row['id']}.part.mp4"
        try:
            media.make_proxy(source, partial, run)
            partial.replace(derived / f"{row['id']}.mp4")
        finally:
            partial.unlink(missing_ok=True)
        with self.db.connect() as c:
            c.execute("UPDATE assets SET status = 'ready', progress = 1 WHERE id = ?", (row["id"],))

    def _run(self, command: list[str], asset_id: str, duration: float) -> None:
        with tempfile.TemporaryFile("w+", encoding="utf-8", errors="replace") as errors:
            with self._lock:
                if self._cancelled or self._stopping.is_set():
                    raise Cancelled
                try:
                    process = subprocess.Popen(
                        command, stdout=subprocess.PIPE, stderr=errors, text=True, encoding="utf-8", errors="replace"
                    )
                except FileNotFoundError:
                    raise media.MediaError("Máy chưa cài FFmpeg.")
                self._process = process
            last = 0.0
            try:
                for line in process.stdout:
                    key, _, value = line.strip().partition("=")
                    if key == "out_time_us" and value.isdigit():
                        done = min(int(value) / 1e6 / duration, 0.99)
                        if done - last >= 0.02:
                            last = done
                            with self.db.connect() as c:
                                c.execute("UPDATE assets SET progress = ? WHERE id = ?", (done, asset_id))
            finally:
                code = process.wait()
                process.stdout.close()
                with self._lock:
                    self._process = None
                    cancelled = self._cancelled
            if cancelled:
                raise Cancelled
            if code != 0:
                errors.seek(0)
                log.error("FFmpeg lỗi: %s", errors.read()[-2000:])
                raise media.MediaError("FFmpeg không giải mã được video này.")
            target = Path(command[-1])
            if not target.exists() or target.stat().st_size == 0:
                raise media.MediaError("FFmpeg không tạo được khung hình nào từ video này.")
