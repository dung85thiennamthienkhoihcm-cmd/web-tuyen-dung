import asyncio
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import stat
import subprocess
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi import Path as PathParam
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .assistant import NotUnderstood, understand
from .commands import Command, CommandError, Context, run
from .compose import Composer, Layout
from .config import Settings
from .content import SCENE_LABELS, UNSURE, SceneLabel, SceneList, Transcript
from .db import Database
from .dna import StyleDNA
from .edits import Edit, EditError, apply
from .fonts import FONTS
from .matching import make_plan
from .media import ALLOWED_EXTENSIONS, MediaError
from .project import BUILT, footage, load_faces, load_sources, load_timeline, save_timeline
from .speech import rewrite
from .timeline import Timeline
from .worker import Worker

log = logging.getLogger("ave.api")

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
    style_id: str | None = None


class StyleUpdate(BaseModel):
    name: Name | None = None
    dna: StyleDNA | None = None


class ContentRequest(BaseModel):
    speech_model: Literal["accurate", "light"] = "accurate"


class PhraseUpdate(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class SceneUpdate(BaseModel):
    label: SceneLabel


class ChoiceUpdate(BaseModel):
    choice: str | None  # "presenter", "<clip>:<cảnh>", hoặc null để máy tự chọn


class BuildRequest(BaseModel):
    cut_silences: bool = True
    big_titles: bool = True


class EditRequest(BaseModel):
    version: int
    edit: Edit


class RenderRequest(BaseModel):
    kind: Literal["preview", "export"]


class Selected(BaseModel):
    kind: Literal["text", "clip"]
    id: str


class ChatRequest(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    now: Annotated[float, Field(ge=0, le=36000)] = 0
    selected: Selected | None = None


EDIT_LABELS = {
    "edit_text": "Sửa chữ", "add_text": "Thêm chữ", "delete_text": "Xóa chữ", "set_clip": "Đổi hình", "set_transition": "Đổi chuyển cảnh",
    "move_cut": "Dời điểm cắt", "split_clip": "Tách đoạn hình",
}


def style_json(row, full: bool = True) -> dict:
    data = {k: row[k] for k in (
        "id", "name", "source_asset_id", "source_name", "status", "stage", "progress", "error", "created_at", "updated_at")}
    if full:
        data["dna"] = json.loads(row["dna"]) if row["dna"] else None
    return data


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def asset_json(row) -> dict:
    data = {k: row[k] for k in (
        "id", "project_id", "role", "original_name", "size_bytes", "sha256", "status", "progress", "error", "created_at"
    )}
    data["metadata"] = json.loads(row["metadata"]) if row["metadata"] else None
    data |= {k: row[k] for k in ("content_status", "content_stage", "content_progress", "content_error")}
    data["content"] = json.loads(row["content"]) if row["content"] else None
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

    def get_style(c, style_id: str):
        row = c.execute("SELECT * FROM styles WHERE id = ?", (style_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Không tìm thấy phong cách.")
        return row

    def drop_unfinished_styles(c, asset_ids: list[str]) -> list[str]:
        """Phân tích đang dở mà mất video nguồn thì không thể xong; phong cách đã xong vẫn được giữ."""
        marks = ",".join("?" * len(asset_ids))
        where = f"FROM styles WHERE status != 'ready' AND source_asset_id IN ({marks})"
        ids = [r["id"] for r in c.execute(f"SELECT id {where}", asset_ids)]
        c.execute(f"DELETE {where}", asset_ids)
        return ids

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
            c.execute("INSERT INTO projects (id, name, aspect_ratio, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", (project_id, body.name, body.aspect_ratio, at, at))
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
            style_id = body.style_id if "style_id" in body.model_fields_set else old["style_id"]
            if style_id and get_style(c, style_id)["status"] != "ready":
                raise HTTPException(409, "Phong cách này chưa phân tích xong.")
            c.execute(
                "UPDATE projects SET name = ?, aspect_ratio = ?, style_id = ?, updated_at = ? WHERE id = ?",
                (body.name or old["name"], body.aspect_ratio or old["aspect_ratio"], style_id, now(), project_id),
            )
            return dict(get_project(c, project_id))

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str):
        with db.connect() as c:
            get_project(c, project_id)
            ids = [r["id"] for r in c.execute("SELECT id FROM assets WHERE project_id = ?", (project_id,))]
            ids += drop_unfinished_styles(c, ids)
            ids += [r["id"] for r in c.execute("SELECT id FROM renders WHERE project_id = ?", (project_id,))]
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
            styles = drop_unfinished_styles(c, [asset_id])
            c.execute("UPDATE renders SET version = NULL WHERE project_id = ?", (row["project_id"],))
            if row["role"] == "presenter":  # timeline xây trên giọng người này nên không còn dùng được
                c.execute("UPDATE projects SET scene_choices = '{}', timeline_version = NULL WHERE id = ?", (row["project_id"],))
                c.execute("DELETE FROM timelines WHERE project_id = ?", (row["project_id"],))
            c.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
            c.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), row["project_id"]))
        worker.cancel([asset_id, *styles])
        folder = settings.project_dir(row["project_id"])
        remove_file(folder / "originals" / row["stored_name"])
        for suffix in (".jpg", ".mp4"):
            remove_file(folder / "derived" / (asset_id + suffix))
        for extra in (folder / "derived").glob(f"{asset_id}-*"):
            extra.unlink()

    @app.post("/api/assets/{asset_id}/retry")
    def retry_asset(asset_id: str):
        with db.connect() as c:
            if get_asset(c, asset_id)["status"] != "failed":
                raise HTTPException(409, "Chỉ thử lại được tệp bị lỗi.")
            c.execute("UPDATE assets SET status = 'queued', progress = 0, error = NULL WHERE id = ?", (asset_id,))
            result = asset_json(get_asset(c, asset_id))
        worker.wake()
        return result

    # ---------- Lời dẫn, cảnh và ghép cảnh ----------

    @app.post("/api/projects/{project_id}/content")
    def analyse_content(project_id: str, body: ContentRequest):
        """Phân tích lời dẫn và mọi clip căn nhà chưa phân tích hoặc bị lỗi."""
        with db.connect() as c:
            get_project(c, project_id)
            c.execute("UPDATE projects SET speech_model = ? WHERE id = ?", (body.speech_model, project_id))
            count = c.execute(
                """UPDATE assets SET content_status = 'queued', content_stage = '', content_progress = 0, content_error = NULL
                   WHERE project_id = ? AND role IN ('presenter', 'house') AND status = 'ready'
                   AND (content_status IS NULL OR content_status = 'failed')""", (project_id,)).rowcount
        worker.wake()
        return {"queued": count}

    @app.delete("/api/projects/{project_id}/content", status_code=204)
    def stop_content(project_id: str):
        with db.connect() as c:
            get_project(c, project_id)
            where = "project_id = ? AND content_status IN ('queued', 'processing')"
            ids = [r["id"] for r in c.execute(f"SELECT id FROM assets WHERE {where}", (project_id,))]
            c.execute(f"UPDATE assets SET content_status = NULL WHERE {where}", (project_id,))
        worker.cancel(ids)

    @app.post("/api/assets/{asset_id}/content/redo")
    def redo_content(asset_id: str):
        """Phân tích lại từ đầu, bỏ những chỗ đã sửa tay của tệp này."""
        with db.connect() as c:
            row = get_asset(c, asset_id)
            if row["content_status"] != "ready":
                raise HTTPException(409, "Tệp này chưa phân tích xong.")
            c.execute("UPDATE assets SET content_status = 'queued', content_progress = 0, content = NULL WHERE id = ?", (asset_id,))
            if row["role"] == "presenter":
                c.execute("UPDATE projects SET scene_choices = '{}' WHERE id = ?", (row["project_id"],))
            result = asset_json(get_asset(c, asset_id))
        worker.wake()
        return result

    @app.patch("/api/assets/{asset_id}/phrases/{phrase_id}")
    def edit_phrase(asset_id: str, phrase_id: str, body: PhraseUpdate):
        with db.connect() as c:
            row = get_asset(c, asset_id)
            if row["role"] != "presenter" or not row["content"]:
                raise HTTPException(409, "Video này chưa có lời dẫn.")
            transcript = Transcript.model_validate_json(row["content"])
            if not any(p.id == phrase_id for p in transcript.phrases):
                raise HTTPException(404, "Không tìm thấy câu này.")
            transcript.phrases = [rewrite(p, body.text) if p.id == phrase_id else p for p in transcript.phrases]
            c.execute("UPDATE assets SET content = ? WHERE id = ?", (transcript.model_dump_json(), asset_id))
            return asset_json(get_asset(c, asset_id))

    @app.patch("/api/assets/{asset_id}/scenes/{scene_id}")
    def edit_scene(asset_id: str, scene_id: str, body: SceneUpdate):
        with db.connect() as c:
            row = get_asset(c, asset_id)
            if row["role"] != "house" or not row["content"]:
                raise HTTPException(409, "Clip này chưa phân tích cảnh.")
            found = SceneList.model_validate_json(row["content"])
            scene = next((s for s in found.scenes if s.id == scene_id), None)
            if scene is None:
                raise HTTPException(404, "Không tìm thấy cảnh này.")
            scene.label, scene.edited = body.label, True
            c.execute("UPDATE assets SET content = ? WHERE id = ?", (found.model_dump_json(), asset_id))
            return asset_json(get_asset(c, asset_id))

    @app.get("/api/assets/{asset_id}/scenes/{scene_id}/thumbnail")
    def scene_thumbnail(asset_id: str, scene_id: Annotated[str, PathParam(pattern=r"^s\d+$")]):
        with db.connect() as c:
            row = get_asset(c, asset_id)
        path = settings.project_dir(row["project_id"]) / "derived" / f"{asset_id}-{scene_id}.jpg"
        if not path.exists():
            raise HTTPException(404, "Chưa có ảnh của cảnh này.")
        return FileResponse(path)

    def load_plan_input(c, project_id: str):
        speaker, clips = footage(c, project_id)
        return (Transcript.model_validate_json(speaker["content"]) if speaker else None), clips

    def plan_json(c, project) -> dict:
        transcript, clips = load_plan_input(c, project["id"])
        items = make_plan(transcript, clips, json.loads(project["scene_choices"])) if transcript else []
        return {"items": [i.model_dump() for i in items],
                "silences": [s.model_dump() for s in transcript.silences] if transcript else []}

    @app.get("/api/projects/{project_id}/plan")
    def read_plan(project_id: str):
        with db.connect() as c:
            return plan_json(c, get_project(c, project_id))

    @app.put("/api/projects/{project_id}/plan/{phrase_id}")
    def choose_scene(project_id: str, phrase_id: str, body: ChoiceUpdate):
        with db.connect() as c:
            project = get_project(c, project_id)
            transcript, clips = load_plan_input(c, project_id)
            if transcript is None or not any(p.id == phrase_id for p in transcript.phrases):
                raise HTTPException(404, "Không tìm thấy câu này.")
            options = {"presenter", *(f"{clip}:{s.id}" for clip, scenes in clips.items() for s in scenes)}
            choices = json.loads(project["scene_choices"])
            choices.pop(phrase_id, None)
            if body.choice is not None:
                if body.choice not in options:
                    raise HTTPException(422, "Cảnh này không còn trong dự án.")
                choices[phrase_id] = body.choice
            c.execute("UPDATE projects SET scene_choices = ?, updated_at = ? WHERE id = ?", (json.dumps(choices), now(), project_id))
            return plan_json(c, get_project(c, project_id))

    # ---------- Timeline ----------

    def timeline_json(c, project_id: str) -> dict:
        project = get_project(c, project_id)
        version = project["timeline_version"]
        data = load_timeline(c, project_id)
        top = c.execute("SELECT MIN(version), MAX(version) FROM timelines WHERE project_id = ?", (project_id,)).fetchone()
        renders = c.execute("""SELECT id, kind, status, stage, progress, error, version, size_bytes, created_at FROM renders
                               WHERE project_id = ? ORDER BY created_at DESC""", (project_id,)).fetchall()
        labels = {r["version"]: r["label"] for r in c.execute(
            "SELECT version, label FROM timelines WHERE project_id = ? AND version IN (?, ?)", (project_id, version, (version or 0) + 1))}
        messages = c.execute("SELECT id, role, text, status FROM messages WHERE project_id = ? ORDER BY id DESC LIMIT 60", (project_id,)).fetchall()
        return {"messages": [dict(r) for r in reversed(messages)], "timeline": data.model_dump() if data else None, "version": version,
                "undo": labels.get(version) if version is not None and version > top[0] else None,
                "redo": labels.get(version + 1) if version is not None and version < top[1] else None,
                "renders": [dict(r) for r in renders]}

    @app.get("/api/projects/{project_id}/timeline")
    def read_timeline(project_id: str):
        with db.connect() as c:
            return timeline_json(c, project_id)

    def enqueue(c, project_id: str, kind: str, payload: str, version: int | None) -> None:
        if c.execute("SELECT 1 FROM renders WHERE project_id = ? AND kind = ? AND status IN ('queued', 'processing')",
                     (project_id, kind)).fetchone():
            raise HTTPException(409, "Việc này đang chạy rồi.")
        c.execute("DELETE FROM renders WHERE project_id = ? AND kind = ? AND status = 'failed'", (project_id, kind))
        c.execute("INSERT INTO renders (id, project_id, kind, status, payload, version, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)",
                  (uuid.uuid4().hex, project_id, kind, payload, version, now()))

    @app.post("/api/projects/{project_id}/timeline/build")
    def build_timeline(project_id: str, body: BuildRequest):
        with db.connect() as c:
            get_project(c, project_id)
            if footage(c, project_id)[0] is None:
                raise HTTPException(409, "Hãy phân tích lời dẫn trước khi dựng.")
            enqueue(c, project_id, "build", body.model_dump_json(), None)
            result = timeline_json(c, project_id)
        worker.wake()
        return result

    @app.post("/api/projects/{project_id}/timeline/edit")
    def edit_timeline(project_id: str, body: EditRequest):
        with db.connect() as c:
            project = get_project(c, project_id)
            current = load_timeline(c, project_id)
            if current is None or project["timeline_version"] != body.version:
                raise HTTPException(409, "Timeline vừa thay đổi ở nơi khác. Hãy thử lại trên bản mới nhất.")
            scenes = {(clip, s.id): s for clip, found in footage(c, project_id)[1].items() for s in found}
            try:
                changed = apply(current, body.edit, scenes)
            except EditError as e:
                raise HTTPException(422, str(e))
            save_timeline(c, project_id, changed, EDIT_LABELS[body.edit.op])
            return timeline_json(c, project_id)

    def step(c, project_id: str, direction: str) -> str:
        """Dời con trỏ phiên bản; trả về tên bước vừa hoàn tác hay làm lại."""
        version = get_project(c, project_id)["timeline_version"]
        target = None if version is None else version + (1 if direction == "redo" else -1)
        labels = {r["version"]: r["label"] for r in c.execute(
            "SELECT version, label FROM timelines WHERE project_id = ? AND version IN (?, ?)", (project_id, version, target))}
        if target not in labels:
            raise HTTPException(409, "Không còn bước nào để " + ("làm lại." if direction == "redo" else "hoàn tác."))
        c.execute("UPDATE projects SET timeline_version = ? WHERE id = ?", (target, project_id))
        return labels[max(version, target)]

    @app.post("/api/projects/{project_id}/timeline/{direction}")
    def step_timeline(project_id: str, direction: Literal["undo", "redo"]):
        with db.connect() as c:
            step(c, project_id, direction)
            return timeline_json(c, project_id)

    # ---------- Chat ----------

    def say(c, project_id: str, role: str, text: str, status: str = "done", commands: str | None = None, version: int | None = None,
            selected: str | None = None) -> None:
        c.execute("INSERT INTO messages (project_id, role, text, status, commands, version, selected, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                  (project_id, role, text, status, commands, version, selected, now()))

    def carry_out(c, project_id: str, commands: list[Command], selected, confirmed: bool) -> None:
        """Làm các lệnh đã hiểu rồi ghi câu trả lời. Việc lớn hoặc đụng tới giá, pháp lý thì hỏi trước."""
        project, current = get_project(c, project_id), load_timeline(c, project_id)
        edits = [x for x in commands if x.do not in ("undo", "redo", "preview", "export")]
        others = [x.do for x in commands if x.do in ("undo", "redo", "preview", "export")]
        if ("undo" in others or "redo" in others) and len(commands) > 1:
            return say(c, project_id, "app", "Hãy nhắn riêng \"hoàn tác\" hoặc \"làm lại\", rồi mới nhắn việc khác.", "refused")
        reply = []
        if edits:
            speaker, clips = footage(c, project_id)
            if speaker is None:
                raise CommandError("Lời dẫn đang được phân tích lại. Hãy đợi xong rồi nhắn lại.")
            first = c.execute("SELECT data FROM timelines WHERE project_id = ? AND version <= ? AND label = ? ORDER BY version DESC LIMIT 1",
                              (project_id, project["timeline_version"], BUILT)).fetchone()
            context = Context(
                Transcript.model_validate_json(speaker["content"]), {(clip, s.id): s for clip, found in clips.items() for s in found}, selected,
                Layout(settings.resources_dir),
                load_faces(settings, project_id, speaker["id"], json.loads(speaker["metadata"]), (current.width, current.height)),
                Timeline.model_validate_json(first["data"]) if first else current)
            out = run(current, edits, context)
            if out.warnings and not confirmed:
                text = "\n".join(["Tôi sẽ làm:", *out.done, "", "Cần bạn xác nhận:", *out.warnings])
                packed = json.dumps([x.model_dump(exclude_none=True) for x in commands], ensure_ascii=False)
                return say(c, project_id, "app", text, "pending", packed, project["timeline_version"], json.dumps(selected))
            save_timeline(c, project_id, out.timeline, out.done[0].rstrip(".")[:80])
            reply += out.done
        for name in others:
            if name in ("undo", "redo"):
                label = step(c, project_id, name)
                reply.append(f"Đã {'hoàn tác' if name == 'undo' else 'làm lại'}: {label}.")
            else:
                fresh = load_timeline(c, project_id)
                enqueue(c, project_id, name, fresh.model_dump_json(), get_project(c, project_id)["timeline_version"])
                reply.append("Đang tạo bản xem nhanh." if name == "preview" else "Đang xuất video. Xong sẽ có nút Tải về ở mục Xuất video.")
        say(c, project_id, "app", "\n".join(reply))

    def attempt(project_id: str, work) -> dict:
        """Chạy một lượt chat; lỗi thì không đổi gì ngoài câu trả lời nêu lý do."""
        try:
            with db.connect() as c:
                work(c)
        except (NotUnderstood, CommandError, HTTPException, MediaError) as e:
            with db.connect() as c:
                say(c, project_id, "app", e.detail if isinstance(e, HTTPException) else str(e), "refused")
        except ValueError:
            log.exception("Chat tạo ra timeline không hợp lệ")
            with db.connect() as c:
                say(c, project_id, "app", "Tôi không sửa được theo yêu cầu này nên giữ nguyên timeline.", "refused")
        worker.wake()
        with db.connect() as c:
            return timeline_json(c, project_id)

    @app.post("/api/projects/{project_id}/chat")
    def chat(project_id: str, body: ChatRequest):
        with db.connect() as c:
            get_project(c, project_id)
            current = load_timeline(c, project_id)
            if current is None:
                raise HTTPException(409, "Hãy dựng timeline trước khi chat.")
            c.execute("UPDATE messages SET status = 'dropped' WHERE project_id = ? AND status = 'pending'", (project_id,))
            say(c, project_id, "user", body.text)
        selected = (body.selected.kind, body.selected.id) if body.selected else None

        def work(c):
            screens = [" ".join(w.text for w in t.words) for t in current.texts]
            commands = understand(body.text, screens, body.now, bool(selected and selected[0] == "text"))
            carry_out(c, project_id, commands, selected, False)
        return attempt(project_id, work)

    @app.post("/api/projects/{project_id}/chat/{message_id}/{answer}")
    def answer_chat(project_id: str, message_id: int, answer: Literal["confirm", "drop"]):
        with db.connect() as c:
            project = get_project(c, project_id)
            row = c.execute("SELECT * FROM messages WHERE id = ? AND project_id = ? AND status = 'pending'", (message_id, project_id)).fetchone()
            if row is None:
                raise HTTPException(409, "Yêu cầu này không còn chờ xác nhận.")
            stale = row["version"] != project["timeline_version"]
            c.execute("UPDATE messages SET status = ? WHERE id = ?", ("done" if answer == "confirm" and not stale else "dropped", message_id))
            if answer == "drop":
                return timeline_json(c, project_id)
        if stale:
            raise HTTPException(409, "Timeline đã thay đổi từ lúc đó. Hãy nhắn lại yêu cầu.")
        commands = [Command.model_validate(x) for x in json.loads(row["commands"])]
        selected = json.loads(row["selected"])
        return attempt(project_id, lambda c: carry_out(c, project_id, commands, tuple(selected) if selected else None, True))

    drawing = threading.Lock()  # mỗi lúc chỉ vẽ một khung xem thử, để kéo thanh thời gian không làm nghẽn máy

    @app.get("/api/projects/{project_id}/timeline/frame")
    def timeline_frame(project_id: str, t: Annotated[float, Query(ge=0, le=36000)]):
        with db.connect() as c:
            get_project(c, project_id)
            current = load_timeline(c, project_id)
            if current is None:
                raise HTTPException(404, "Chưa có timeline.")
            current, sources = load_sources(c, settings, project_id, current, True)
        scale = 540 / min(current.width, current.height)
        size = tuple(round(v * scale / 2) * 2 for v in (current.width, current.height))
        with drawing:
            try:
                image = Composer(current, sources, size, settings.resources_dir).frame_at(t)
            except MediaError as e:
                raise HTTPException(422, str(e))
        import cv2
        return Response(cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 88])[1].tobytes(), media_type="image/jpeg",
                        headers={"Cache-Control": "no-store"})

    @app.post("/api/projects/{project_id}/renders")
    def start_render(project_id: str, body: RenderRequest):
        with db.connect() as c:
            project = get_project(c, project_id)
            current = load_timeline(c, project_id)
            if current is None:
                raise HTTPException(409, "Chưa có timeline để xuất.")
            enqueue(c, project_id, body.kind, current.model_dump_json(), project["timeline_version"])
            result = timeline_json(c, project_id)
        worker.wake()
        return result

    def get_render(c, render_id: str):
        row = c.execute("SELECT * FROM renders WHERE id = ?", (render_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Không tìm thấy bản dựng này.")
        return row

    @app.delete("/api/renders/{render_id}", status_code=204)
    def delete_render(render_id: str):
        """Hủy việc đang chạy hoặc xóa bản đã xuất."""
        with db.connect() as c:
            row = get_render(c, render_id)
            c.execute("DELETE FROM renders WHERE id = ?", (render_id,))
        worker.cancel([render_id])
        remove_file(settings.project_dir(row["project_id"]) / "renders" / f"{render_id}.mp4")

    @app.get("/api/renders/{render_id}/file")
    def render_file(render_id: str, download: bool = False):
        with db.connect() as c:
            row = get_render(c, render_id)
            name = get_project(c, row["project_id"])["name"]
        path = settings.project_dir(row["project_id"]) / "renders" / f"{render_id}.mp4"
        if row["status"] != "ready" or not path.exists():
            raise HTTPException(404, "Video chưa sẵn sàng.")
        return FileResponse(path, media_type="video/mp4", filename=f"{name}.mp4" if download else None)

    @app.get("/api/scene-labels")
    def scene_labels():
        return {"labels": SCENE_LABELS, "unsure_below": UNSURE}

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

    @app.post("/api/assets/{asset_id}/analyse", status_code=201)
    def analyse_asset(asset_id: str):
        with db.connect() as c:
            asset = get_asset(c, asset_id)
            if asset["role"] != "reference" or asset["status"] != "ready":
                raise HTTPException(409, "Chỉ phân tích được video mẫu đã xử lý xong.")
            if c.execute("SELECT 1 FROM styles WHERE source_asset_id = ? AND status IN ('queued', 'processing')", (asset_id,)).fetchone():
                raise HTTPException(409, "Video mẫu này đang được phân tích.")
            style_id, at = uuid.uuid4().hex, now()
            name = Path(asset["original_name"]).stem[:120] or "Phong cách"
            c.execute(
                """INSERT INTO styles (id, name, source_asset_id, source_name, status, created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'queued', ?, ?)""", (style_id, name, asset_id, asset["original_name"], at, at))
            result = style_json(get_style(c, style_id))
        worker.wake()
        return result

    @app.get("/api/styles")
    def list_styles():
        with db.connect() as c:
            return [style_json(r, full=False) for r in c.execute("SELECT * FROM styles ORDER BY updated_at DESC")]

    @app.get("/api/styles/{style_id}")
    def read_style(style_id: str):
        with db.connect() as c:
            return style_json(get_style(c, style_id))

    @app.patch("/api/styles/{style_id}")
    def update_style(style_id: str, body: StyleUpdate):
        with db.connect() as c:
            old = get_style(c, style_id)
            if body.dna and old["status"] != "ready":
                raise HTTPException(409, "Phong cách này chưa phân tích xong.")
            c.execute("UPDATE styles SET name = ?, dna = ?, updated_at = ? WHERE id = ?",
                      (body.name or old["name"], body.dna.model_dump_json() if body.dna else old["dna"], now(), style_id))
            return style_json(get_style(c, style_id))

    @app.post("/api/styles/{style_id}/duplicate", status_code=201)
    def duplicate_style(style_id: str):
        with db.connect() as c:
            old = get_style(c, style_id)
            if old["status"] != "ready":
                raise HTTPException(409, "Phong cách này chưa phân tích xong.")
            new_id, at = uuid.uuid4().hex, now()
            if settings.style_dir(style_id).exists():
                shutil.copytree(settings.style_dir(style_id), settings.style_dir(new_id))
            c.execute(
                """INSERT INTO styles (id, name, source_asset_id, source_name, status, progress, dna, created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'ready', 1, ?, ?, ?)""",
                (new_id, old["name"][:110] + " (bản sao)", old["source_asset_id"], old["source_name"], old["dna"], at, at))
            return style_json(get_style(c, new_id))

    @app.post("/api/styles/{style_id}/retry")
    def retry_style(style_id: str):
        with db.connect() as c:
            if get_style(c, style_id)["status"] != "failed":
                raise HTTPException(409, "Chỉ thử lại được phân tích bị lỗi.")
            c.execute("UPDATE styles SET status = 'queued', progress = 0, error = NULL WHERE id = ?", (style_id,))
            result = style_json(get_style(c, style_id))
        worker.wake()
        return result

    @app.delete("/api/styles/{style_id}", status_code=204)
    def delete_style(style_id: str):
        with db.connect() as c:
            get_style(c, style_id)
            c.execute("DELETE FROM styles WHERE id = ?", (style_id,))
        worker.cancel([style_id])
        remove_tree(settings.style_dir(style_id))

    @app.get("/api/styles/{style_id}/frames/{name}")
    def style_frame(style_id: str, name: Annotated[str, PathParam(pattern=r"^[a-z0-9-]+\.jpg$")]):
        with db.connect() as c:
            get_style(c, style_id)
        path = settings.style_dir(style_id) / name
        if not path.exists():
            raise HTTPException(404, "Không có ảnh này.")
        return FileResponse(path)

    @app.get("/api/fonts")
    def list_fonts():
        return [{"id": f.id, "family": f.family, "category": f.category, "italic": f.italic, "weights": f.weights}
                for f in FONTS.values()]

    @app.get("/api/fonts/{font_id}")
    def font_file(font_id: str):
        font = FONTS.get(font_id)
        path = settings.resources_dir / font.file if font else None
        if path is None or not path.exists():
            raise HTTPException(404, "Chưa có font này trên máy.")
        return FileResponse(path, media_type="font/ttf")

    if settings.frontend_dist.is_dir():
        app.mount("/", StaticFiles(directory=settings.frontend_dist, html=True))
    return app
