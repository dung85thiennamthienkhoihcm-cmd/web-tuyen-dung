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

# Loại việc theo thứ tự ưu tiên: bảng và tiền tố của các cột trạng thái.
JOBS = {"asset": ("assets", ""), "content": ("assets", "content_"), "render": ("renders", ""), "style": ("styles", "")}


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
            for table in ("assets", "styles", "renders"):
                c.execute(f"UPDATE {table} SET status = 'queued', progress = 0 WHERE status = 'processing'")
            c.execute("UPDATE assets SET content_status = 'queued', content_progress = 0 WHERE content_status = 'processing'")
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
            job, row = claimed
            try:
                {"asset": self._process_asset, "content": self._analyse_content, "render": self._render, "style": self._analyse_style}[job](row)
            except Cancelled:
                log.info("Đã dừng xử lý %s", row["id"])
            except media.MediaError as e:
                self._fail(job, row["id"], str(e))
            except Exception:
                log.exception("Lỗi xử lý %s", row["id"])
                self._fail(job, row["id"], "Lỗi không mong muốn khi xử lý, xem nhật ký của ứng dụng.")
            finally:
                with self._idle:
                    self._current = None
                    self._idle.notify_all()

    def _claim(self):
        # Giữ khóa suốt quá trình nhận việc để cancel() không lọt vào giữa.
        with self._lock, self.db.connect() as c:
            for job, (table, prefix) in JOBS.items():
                row = c.execute(
                    f"SELECT * FROM {table} WHERE {prefix}status = 'queued' ORDER BY created_at LIMIT 1").fetchone()
                if row:
                    c.execute(f"UPDATE {table} SET {prefix}status = 'processing', {prefix}progress = 0, {prefix}error = NULL "
                              "WHERE id = ?", (row["id"],))
                    self._current = row["id"]
                    self._cancelled = False
                    return job, row
            return None

    def _fail(self, job: str, row_id: str, message: str) -> None:
        table, prefix = JOBS[job]
        with self.db.connect() as c:
            c.execute(f"UPDATE {table} SET {prefix}status = 'failed', {prefix}error = ? WHERE id = ?", (message, row_id))

    def _reporter(self, job: str, row_id: str):
        """Hàm báo tiến độ; cũng là chỗ dừng việc khi người dùng hủy."""
        table, prefix = JOBS[job]
        last = ("", 0.0)

        def progress(stage: str, done: float) -> None:
            nonlocal last
            if self._cancelled or self._stopping.is_set():
                raise Cancelled
            if stage != last[0] or abs(done - last[1]) >= 0.01:
                last = (stage, done)
                with self.db.connect() as c:
                    c.execute(f"UPDATE {table} SET {prefix}stage = ?, {prefix}progress = ? WHERE id = ?", (stage, done, row_id))
        return progress

    def _analyse_content(self, row) -> None:
        progress, meta = self._reporter("content", row["id"]), json.loads(row["metadata"])
        folder, models = self.settings.project_dir(row["project_id"]), self.settings.resources_dir
        source = folder / "originals" / row["stored_name"]
        if row["role"] == "presenter":
            from .speech import transcribe

            with self.db.connect() as c:
                size = c.execute("SELECT speech_model FROM projects WHERE id = ?", (row["project_id"],)).fetchone()[0]
            resources.ensure(models, resources.speech_files(size), "1,6 GB" if size == "accurate" else "0,5 GB",
                             lambda f: progress("Tải mô hình nghe (chỉ lần đầu)", f))
            result = transcribe(source, meta, models / f"whisper-{size}", progress)
        else:
            from .scenes import find_scenes

            resources.ensure(models, resources.SCENE_FILES, "90 MB", lambda f: progress("Tải mô hình nhận cảnh (chỉ lần đầu)", f))
            result = find_scenes(source, meta, models, folder / "derived", row["id"], progress)
        with self.db.connect() as c:
            c.execute("UPDATE assets SET content_status = 'ready', content_stage = '', content_progress = 1, content = ? WHERE id = ?",
                      (result.model_dump_json(), row["id"]))

    def _render(self, row) -> None:
        progress = self._reporter("render", row["id"])
        resources.ensure(self.settings.resources_dir, resources.render_files(), "35 MB",
                         lambda f: progress("Tải mô hình và font (chỉ lần đầu)", f))
        if row["kind"] == "build":
            self._build_timeline(row, progress)
        else:
            self._export(row, progress)

    def _build_timeline(self, row, progress) -> None:
        from . import compose, timeline
        from .content import Transcript
        from .project import footage, save_timeline
        from .dna import StyleDNA
        from .matching import make_plan

        options = json.loads(row["payload"])
        with self.db.connect() as c:
            project = c.execute("SELECT * FROM projects WHERE id = ?", (row["project_id"],)).fetchone()
            speaker, clips = footage(c, row["project_id"])
            style = c.execute("SELECT dna FROM styles WHERE id = ?", (project["style_id"],)).fetchone()
        if speaker is None:
            raise media.MediaError("Chưa có lời dẫn. Hãy phân tích lời dẫn trước.")
        transcript = Transcript.model_validate_json(speaker["content"])
        plan = make_plan(transcript, clips, json.loads(project["scene_choices"]))
        meta = json.loads(speaker["metadata"])
        faces = compose.find_faces(
            self.settings.project_dir(row["project_id"]) / "derived" / f"{speaker['id']}.mp4", meta | {"hdr": False},
            timeline.SIZES[project["aspect_ratio"]], self.settings.resources_dir, meta["duration"], lambda f: progress("Tìm mặt người dẫn", f))
        built = timeline.build(plan, transcript, speaker["id"], meta, project["aspect_ratio"],
                               StyleDNA.model_validate_json(style["dna"]) if style else None, options["cut_silences"], options["big_titles"],
                               compose.Layout(self.settings.resources_dir), faces)
        with self.db.connect() as c:
            # Dòng đã bị xóa nghĩa là người dùng vừa hủy: không ghi đè timeline.
            if c.execute("DELETE FROM renders WHERE id = ?", (row["id"],)).rowcount:
                save_timeline(c, row["project_id"], built, "Dựng từ kịch bản")

    def _export(self, row, progress) -> None:
        from . import compose
        from .project import load_sources
        from .timeline import Timeline

        draft = row["kind"] == "preview"
        built = Timeline.model_validate_json(row["payload"])
        with self.db.connect() as c:
            built, sources = load_sources(c, self.settings, row["project_id"], built, draft)
        scale = 540 / min(built.width, built.height) if draft else 1
        size = tuple(round(v * scale / 2) * 2 for v in (built.width, built.height))
        folder = self.settings.project_dir(row["project_id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        partial = folder / f"{row['id']}.part"
        try:
            compose.encode(compose.Composer(built, sources, size, self.settings.resources_dir), partial, draft,
                           lambda f: progress("Dựng bản xem nhanh" if draft else "Xuất video", f))
            with self.db.connect() as c:
                if not c.execute("UPDATE renders SET status = 'ready', stage = '', progress = 1, size_bytes = ? WHERE id = ?",
                                 (partial.stat().st_size, row["id"])).rowcount:
                    raise Cancelled
                partial.replace(folder / f"{row['id']}.mp4")
                old = []
                if draft:  # chỉ giữ bản xem nhanh mới nhất
                    where = "project_id = ? AND kind = 'preview' AND status = 'ready' AND id != ?"
                    old = [r["id"] for r in c.execute(f"SELECT id FROM renders WHERE {where}", (row["project_id"], row["id"]))]
                    c.execute(f"DELETE FROM renders WHERE {where}", (row["project_id"], row["id"]))
            for name in old:
                try:
                    (folder / f"{name}.mp4").unlink(missing_ok=True)
                except PermissionError:  # Windows: trình duyệt còn đang phát
                    log.warning("Chưa xóa được bản xem nhanh cũ %s", name)
        finally:
            partial.unlink(missing_ok=True)

    def _analyse_style(self, row) -> None:
        from .analysis import analyse  # nạp OpenCV và ONNX chỉ khi cần

        style_id, folder = row["id"], self.settings.style_dir(row["id"])
        with self.db.connect() as c:
            asset = c.execute("SELECT * FROM assets WHERE id = ?", (row["source_asset_id"],)).fetchone()
        if asset is None:
            raise media.MediaError("Video mẫu đã bị xóa.")
        progress = self._reporter("style", style_id)
        try:
            resources.ensure(self.settings.resources_dir, resources.style_files(), "61 MB",
                             lambda f: progress("Tải mô hình và font (chỉ lần đầu)", f))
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

        media.make_thumbnail(source, derived / f"{row['id']}.jpg", meta, run)
        partial = derived / f"{row['id']}.part.mp4"
        try:
            media.make_proxy(source, partial, meta, run)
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
