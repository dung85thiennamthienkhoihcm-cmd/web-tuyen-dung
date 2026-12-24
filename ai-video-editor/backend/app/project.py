"""Đọc và ghi dữ liệu dự án dùng chung cho API và hàng đợi."""
import json
from datetime import datetime, timezone

from .config import Settings
from .content import Scene, SceneList
from .media import MediaError
from .timeline import Timeline, without_missing

BUILT = "Dựng từ kịch bản"  # nhãn của phiên bản máy dựng
HISTORY = 100  # số bước hoàn tác được giữ


def footage(c, project_id: str) -> tuple:
    """(dòng của video người dẫn nếu đã có lời, {id clip: các cảnh})."""
    rows = c.execute("SELECT * FROM assets WHERE project_id = ? AND content IS NOT NULL ORDER BY created_at", (project_id,)).fetchall()
    speaker = next((r for r in rows if r["role"] == "presenter"), None)
    clips: dict[str, list[Scene]] = {r["id"]: SceneList.model_validate_json(r["content"]).scenes for r in rows if r["role"] == "house"}
    return speaker, clips


def load_timeline(c, project_id: str) -> Timeline | None:
    row = c.execute("""SELECT t.data FROM timelines t JOIN projects p ON p.id = t.project_id AND p.timeline_version = t.version
                       WHERE p.id = ?""", (project_id,)).fetchone()
    if row is None:
        return None
    existing = {r["id"] for r in c.execute("SELECT id FROM assets WHERE project_id = ?", (project_id,))}
    return without_missing(Timeline.model_validate_json(row["data"]), existing)


def save_timeline(c, project_id: str, timeline: Timeline, label: str) -> None:
    """Thêm một bước vào lịch sử; các bước đã hoàn tác phía sau bị bỏ."""
    current = c.execute("SELECT timeline_version FROM projects WHERE id = ?", (project_id,)).fetchone()[0]
    version, at = (current or 0) + 1, datetime.now(timezone.utc).isoformat()
    c.execute("DELETE FROM timelines WHERE project_id = ? AND (version >= ? OR version < ?)", (project_id, version, version - HISTORY))
    # Số phiên bản được dùng lại sau khi hoàn tác: bản dựng của số cũ không còn khớp.
    c.execute("UPDATE renders SET version = NULL WHERE project_id = ? AND version >= ?", (project_id, version))
    c.execute("INSERT INTO timelines VALUES (?, ?, ?, ?, ?)", (project_id, version, label, timeline.model_dump_json(), at))
    c.execute("UPDATE projects SET timeline_version = ?, updated_at = ? WHERE id = ?", (version, at, project_id))


def load_faces(settings: Settings, project_id: str, speaker_id: str, meta: dict, size: tuple[int, int], progress=lambda _f: None):
    """Hàm tra vị trí mặt người dẫn. Quét một lần rồi lưu lại cạnh bản xem thử."""
    from .compose import face_lookup, find_faces

    folder = settings.project_dir(project_id) / "derived"
    saved = folder / f"{speaker_id}-mat-{size[0]}x{size[1]}.json"
    if not saved.exists():
        found = find_faces(folder / f"{speaker_id}.mp4", meta | {"hdr": False}, size, settings.resources_dir, meta["duration"], progress)
        saved.write_text(json.dumps(found))
    return face_lookup(json.loads(saved.read_text()))


def load_sources(c, settings: Settings, project_id: str, timeline: Timeline, proxy: bool) -> tuple[Timeline, dict]:
    """Tệp nguồn của timeline: bản xem thử nhẹ (đã về màu SDR) hoặc file gốc."""
    folder = settings.project_dir(project_id)
    rows = {r["id"]: r for r in c.execute("SELECT * FROM assets WHERE project_id = ?", (project_id,))}
    if timeline.presenter not in rows:
        raise MediaError("Video người dẫn của timeline này đã bị xóa.")
    timeline, sources = without_missing(timeline, set(rows)), {}
    for asset_id in {timeline.presenter, *(clip.source for clip in timeline.clips)}:
        row, meta = rows[asset_id], json.loads(rows[asset_id]["metadata"])
        if proxy:
            sources[asset_id] = (folder / "derived" / f"{asset_id}.mp4", meta | {"hdr": False})
        else:
            sources[asset_id] = (folder / "originals" / row["stored_name"], meta)
    return timeline, sources
