import asyncio
import hashlib
import json
import os
import shutil
import sqlite3
import stat
import subprocess
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import Settings
from .db import Database
from .media import ALLOWED_EXTENSIONS
from .worker import Worker

Role = Literal["presenter", "house", "reference"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
AspectRatio = Literal["9:16", "16:9", "1:1", "4:5"]
WRITE_CHUNK = 4 * 1024 * 1024
DISK_RESERVE = 500 * 1024 * 1024


class ProjectCreate(BaseModel):
    name: Name
    aspect_ratio: AspectRatio = "9:16"


class ProjectUpdate(BaseModel):
    name: Name | None = None
    aspect_ratio: AspectRatio | None = None


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def asset_json(row) -> dict:
    data = {k: row[k] for k in (
        "id", "project_id", "role", "original_name", "size_bytes", "sha256", "status", "progress", "error", "created_at"
    )}
    data["metadata"] = json.loads(row["metadata"]) if row["metadata"] else None
    return data


def remove_tree(path: Path) -> None:
    """Xóa thư mục, kể cả file gốc đã đặt chỉ-đọc (Windows từ chối xóa file chỉ-đọc)."""
    def make_writable(func, target, _error):
        os.chmod(target, stat.S_IWRITE)
        func(target)
    if path.exists():
        shutil.rmtree(path, onexc=make_writable)


def remove_file(path: Path) -> None:
    if path.exists():
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
        path.unlink()


def tool_version(command: str) -> str | None:
    try:
        out = subprocess.run([command, "-version"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    words = out.split()
    return words[2] if len(words) > 2 else None


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    db = Database(settings.db_path)
    worker = Worker(settings, db)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        # Upload dở dang từ lần chạy trước không dùng lại được.
        for leftover in settings.data_dir.glob("projects/*/originals/*.part"):
            leftover.unlink(missing_ok=True)
        worker.start()
        yield
        await asyncio.to_thread(worker.stop)

    app = FastAPI(title="AI Video Editor Pro", lifespan=lifespan)

    @app.middleware("http")
    async def same_origin_writes(request: Request, call_next):
        origin = request.headers.get("origin")
        if request.method not in ("GET", "HEAD") and origin and "*" not in settings.allowed_hosts:
            if urlsplit(origin).hostname not in settings.allowed_hosts:
                return JSONResponse({"detail": "Yêu cầu từ trang web khác bị từ chối."}, status_code=403)
        return await call_next(request)

    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))

    def get_project(c, project_id: str):
        row = c.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Không tìm thấy dự án.")
        return row

    def get_asset(c, asset_id: str):
        row = c.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Không tìm thấy tệp.")
        return row

    @app.get("/api/health")
    def health():
        ffmpeg, ffprobe = tool_version("ffmpeg"), tool_version("ffprobe")
        return {
            "status": "ok" if ffmpeg and ffprobe else "degraded",
            "ffmpeg": ffmpeg,
            "ffprobe": ffprobe,
            "disk_free_bytes": shutil.disk_usage(settings.data_dir).free,
            "max_upload_bytes": settings.max_upload_bytes,
            "allowed_extensions": sorted(ALLOWED_EXTENSIONS),
        }

    @app.get("/api/projects")
    def list_projects():
        with db.connect() as c:
            rows = c.execute(
                """SELECT p.*, COUNT(a.id) AS asset_count FROM projects p
                   LEFT JOIN assets a ON a.project_id = p.id GROUP BY p.id ORDER BY p.updated_at DESC"""
            ).fetchall()
        return [dict(r) for r in rows]

    @app.post("/api/projects", status_code=201)
    def create_project(body: ProjectCreate):
        project_id, at = uuid.uuid4().hex, now()
        with db.connect() as c:
            c.execute("INSERT INTO projects VALUES (?, ?, ?, ?, ?)", (project_id, body.name, body.aspect_ratio, at, at))
            return dict(get_project(c, project_id))

    @app.get("/api/projects/{project_id}")
    def read_project(project_id: str):
        with db.connect() as c:
            project = dict(get_project(c, project_id))
            assets = c.execute("SELECT * FROM assets WHERE project_id = ? ORDER BY created_at", (project_id,)).fetchall()
        return project | {"assets": [asset_json(a) for a in assets]}

    @app.patch("/api/projects/{project_id}")
    def update_project(project_id: str, body: ProjectUpdate):
        with db.connect() as c:
            old = get_project(c, project_id)
            c.execute(
                "UPDATE projects SET name = ?, aspect_ratio = ?, updated_at = ? WHERE id = ?",
                (body.name or old["name"], body.aspect_ratio or old["aspect_ratio"], now(), project_id),
            )
            return dict(get_project(c, project_id))

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str):
        with db.connect() as c:
            get_project(c, project_id)
            ids = [r["id"] for r in c.execute("SELECT id FROM assets WHERE project_id = ?", (project_id,))]
            c.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        worker.cancel(ids)
        remove_tree(settings.project_dir(project_id))

    @app.post("/api/projects/{project_id}/assets", status_code=201)
    async def upload_asset(project_id: str, role: Role, filename: str, request: Request):
        """Thân yêu cầu chính là nội dung tệp: ghi thẳng ra đĩa, không giữ cả video trong RAM."""
        original_name = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()[:255]
        extension = Path(original_name).suffix.lower()
        if extension not in ALLOWED_EXTENSIONS:
            raise HTTPException(415, "Định dạng không hỗ trợ. Dùng: " + ", ".join(sorted(ALLOWED_EXTENSIONS)))
        with db.connect() as c:
            get_project(c, project_id)
            if role != "house" and c.execute(
                "SELECT 1 FROM assets WHERE project_id = ? AND role = ?", (project_id, role)
            ).fetchone():
                raise HTTPException(409, "Mục này chỉ nhận một video. Hãy xóa video cũ trước.")

        length = request.headers.get("content-length", "")
        expected = int(length) if length.isdigit() else None
        too_large = HTTPException(413, f"Tệp vượt quá giới hạn {settings.max_upload_bytes / 1024**3:g} GB.")
        if expected is not None and expected > settings.max_upload_bytes:
            raise too_large
        originals = settings.project_dir(project_id) / "originals"
        originals.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(originals).free < (expected or 0) + DISK_RESERVE:
            raise HTTPException(507, "Ổ đĩa không đủ dung lượng trống cho tệp này.")

        asset_id = uuid.uuid4().hex
        partial, final = originals / f"{asset_id}.part", originals / f"{asset_id}{extension}"
        digest, size, buffer = hashlib.sha256(), 0, bytearray()

        def flush(out, data: bytes) -> None:
            digest.update(data)
            out.write(data)

        try:
            with partial.open("wb") as out:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > settings.max_upload_bytes:
                        raise too_large
                    buffer += chunk
                    if len(buffer) >= WRITE_CHUNK:
                        await asyncio.to_thread(flush, out, bytes(buffer))
                        buffer.clear()
                await asyncio.to_thread(flush, out, bytes(buffer))
            if size == 0:
                raise HTTPException(400, "Tệp rỗng.")
            partial.replace(final)
            final.chmod(stat.S_IREAD | stat.S_IRGRP)  # file gốc là bất biến
            with db.connect() as c:
                c.execute(
                    """INSERT INTO assets (id, project_id, role, original_name, stored_name, size_bytes, sha256, status, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)""",
                    (asset_id, project_id, role, original_name, final.name, size, digest.hexdigest(), now()),
                )
                c.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), project_id))
                result = asset_json(get_asset(c, asset_id))
        except BaseException as e:
            partial.unlink(missing_ok=True)
            remove_file(final)
            if isinstance(e, sqlite3.IntegrityError):
                with db.connect() as c:
                    get_project(c, project_id)  # 404 nếu dự án vừa bị xóa
                raise HTTPException(409, "Mục này chỉ nhận một video. Hãy xóa video cũ trước.")
            if isinstance(e, OSError):
                raise HTTPException(507, "Không ghi được tệp ra ổ đĩa.")
            raise
        worker.wake()
        return result

    @app.delete("/api/assets/{asset_id}", status_code=204)
    def delete_asset(asset_id: str):
        with db.connect() as c:
            row = get_asset(c, asset_id)
            c.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
            c.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), row["project_id"]))
        worker.cancel([asset_id])
        folder = settings.project_dir(row["project_id"])
        remove_file(folder / "originals" / row["stored_name"])
        for suffix in (".jpg", ".mp4"):
            remove_file(folder / "derived" / (asset_id + suffix))

    @app.post("/api/assets/{asset_id}/retry")
    def retry_asset(asset_id: str):
        with db.connect() as c:
            if get_asset(c, asset_id)["status"] != "failed":
                raise HTTPException(409, "Chỉ thử lại được tệp bị lỗi.")
            c.execute("UPDATE assets SET status = 'queued', progress = 0, error = NULL WHERE id = ?", (asset_id,))
            result = asset_json(get_asset(c, asset_id))
        worker.wake()
        return result

    @app.get("/api/assets/{asset_id}/{kind}")
    def asset_file(asset_id: str, kind: Literal["original", "proxy", "thumbnail"]):
        with db.connect() as c:
            row = get_asset(c, asset_id)
        folder = settings.project_dir(row["project_id"])
        if kind == "original":
            return FileResponse(folder / "originals" / row["stored_name"], filename=row["original_name"])
        path = folder / "derived" / (asset_id + (".mp4" if kind == "proxy" else ".jpg"))
        if not path.exists():
            raise HTTPException(404, "Tệp xem thử chưa sẵn sàng.")
        return FileResponse(path)

    if settings.frontend_dist.is_dir():
        app.mount("/", StaticFiles(directory=settings.frontend_dist, html=True))
    return app
