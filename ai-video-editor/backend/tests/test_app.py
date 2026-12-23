"""Kiểm thử với FFmpeg thật và video thật (tạo bằng nguồn thử của FFmpeg)."""
import hashlib
import subprocess
import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


@pytest.fixture(scope="session")
def clips(tmp_path_factory):
    d = tmp_path_factory.mktemp("clips")
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=2", "-f", "lavfi", "-i", "sine=440:d=2",
           "-pix_fmt", "yuv420p", "-shortest", d / "a.mp4")
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=1", "-pix_fmt", "yuv420p", d / "silent.mov")
    ffmpeg("-display_rotation", "90", "-i", d / "silent.mov", "-c", "copy", d / "rotated.mov")
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=60", "-preset", "ultrafast",
           "-pix_fmt", "yuv420p", d / "long.mp4")
    return d


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "data", max_upload_bytes=200 * 1024**2)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings), base_url="http://localhost") as c:
        yield c


def new_project(client, name="Nhà phố"):
    return client.post("/api/projects", json={"name": name}).json()["id"]


def upload(client, pid, path, role="house", filename=None):
    return client.post(f"/api/projects/{pid}/assets", params={"role": role, "filename": filename or path.name},
                       content=path.read_bytes())


def wait_done(client, pid, timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        assets = client.get(f"/api/projects/{pid}").json()["assets"]
        if all(a["status"] in ("ready", "failed") for a in assets):
            return assets
        time.sleep(0.05)
    raise AssertionError("Quá thời gian chờ xử lý")


def test_health(client):
    body = client.get("/api/health").json()
    assert body["status"] == "ok" and body["ffmpeg"]


def test_project_crud(client, settings):
    p = client.post("/api/projects", json={"name": "  Căn hộ Q7  "}).json()
    assert (p["name"], p["aspect_ratio"]) == ("Căn hộ Q7", "9:16")
    assert client.post("/api/projects", json={"name": "   "}).status_code == 422
    assert client.post("/api/projects", json={"name": "x", "aspect_ratio": "3:1"}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"aspect_ratio": "1:1"}).json()["aspect_ratio"] == "1:1"
    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    assert client.get(f"/api/projects/{p['id']}").status_code == 404


def test_three_roles_metadata_and_original_untouched(client, settings, clips):
    pid = new_project(client)
    source_hash = hashlib.sha256((clips / "a.mp4").read_bytes()).hexdigest()
    assert upload(client, pid, clips / "a.mp4", "presenter").status_code == 201
    assert upload(client, pid, clips / "a.mp4", "reference").status_code == 201
    assert upload(client, pid, clips / "silent.mov").status_code == 201
    assert upload(client, pid, clips / "a.mp4").status_code == 201
    assets = wait_done(client, pid)
    assert [a["status"] for a in assets] == ["ready"] * 4

    m = assets[0]["metadata"]
    assert (m["width"], m["height"], m["fps"], m["video_codec"], m["has_audio"]) == (720, 1280, 30, "h264", True)
    assert m["duration"] == pytest.approx(2, abs=0.1)
    assert assets[2]["metadata"]["has_audio"] is False

    aid = assets[0]["id"]
    stored = settings.project_dir(pid) / "originals" / f"{aid}.mp4"
    assert hashlib.sha256(stored.read_bytes()).hexdigest() == source_hash == assets[0]["sha256"]
    assert client.get(f"/api/assets/{aid}/original").content == stored.read_bytes()
    assert client.get(f"/api/assets/{aid}/thumbnail").headers["content-type"] == "image/jpeg"
    assert client.get(f"/api/assets/{aid}/proxy", headers={"Range": "bytes=0-99"}).status_code == 206


def test_rotated_phone_video_reports_display_size(client, clips):
    pid = new_project(client)
    upload(client, pid, clips / "rotated.mov")
    m = wait_done(client, pid)[0]["metadata"]
    assert (m["width"], m["height"]) == (360, 640)


def test_only_one_presenter(client, clips):
    pid = new_project(client)
    first = upload(client, pid, clips / "a.mp4", "presenter").json()["id"]
    assert upload(client, pid, clips / "a.mp4", "presenter").status_code == 409
    assert client.delete(f"/api/assets/{first}").status_code == 204
    assert upload(client, pid, clips / "a.mp4", "presenter").status_code == 201


def test_rejects_bad_uploads(client, settings, tmp_path, clips):
    pid = new_project(client)
    fake = tmp_path / "x.mp4"
    fake.write_bytes(b"")
    assert upload(client, pid, fake).status_code == 400
    fake.write_bytes(b"not a video")
    assert upload(client, pid, fake, filename="virus.exe").status_code == 415
    assert upload(client, "khong-co", fake).status_code == 404
    r = upload(client, pid, fake, filename="../../../evil.mp4")
    assert r.json()["original_name"] == "evil.mp4"
    asset = wait_done(client, pid)[0]
    assert asset["status"] == "failed" and "Không đọc được tệp" in asset["error"]
    assert client.post(f"/api/assets/{asset['id']}/retry").status_code == 200
    assert wait_done(client, pid)[0]["status"] == "failed"
    assert not list(settings.data_dir.rglob("*.part"))


def test_size_limit(tmp_path, clips):
    settings = Settings(data_dir=tmp_path / "d", max_upload_bytes=1000)
    with TestClient(create_app(settings), base_url="http://localhost") as client:
        pid = new_project(client)
        assert upload(client, pid, clips / "a.mp4").status_code == 413
        # Không khai báo content-length: vẫn phải chặn trong lúc nhận.
        r = client.post(f"/api/projects/{pid}/assets", params={"role": "house", "filename": "a.mp4"},
                        content=iter([b"x" * 600, b"x" * 600]))
        assert r.status_code == 413
        assert not [p for p in settings.data_dir.rglob("originals/*")]


def test_playlist_disguised_as_video_cannot_read_local_files(client, clips, tmp_path):
    playlist = tmp_path / "p.mp4"
    playlist.write_text(f"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n{clips / 'a.mp4'}\n#EXT-X-ENDLIST\n")
    concat = tmp_path / "c.mp4"
    concat.write_text(f"ffconcat version 1.0\nfile '{clips / 'a.mp4'}'\n")
    pid = new_project(client)
    upload(client, pid, playlist)
    upload(client, pid, concat)
    assert [a["status"] for a in wait_done(client, pid)] == ["failed", "failed"]


def test_delete_while_processing_leaves_nothing(client, settings, clips):
    pid = new_project(client)
    aid = upload(client, pid, clips / "long.mp4").json()["id"]
    upload(client, pid, clips / "a.mp4")
    while True:
        a = client.get(f"/api/projects/{pid}").json()["assets"][0]
        assert a["status"] != "ready", "clip quá ngắn để thử hủy"
        if a["progress"] > 0:
            break
        time.sleep(0.02)
    assert client.delete(f"/api/assets/{aid}").status_code == 204
    assert not list(settings.data_dir.rglob(f"{aid}*"))
    assert wait_done(client, pid)[0]["status"] == "ready"  # hàng đợi vẫn chạy tiếp
    assert client.delete(f"/api/projects/{pid}").status_code == 204
    assert not settings.project_dir(pid).exists()


def test_restart_resumes_interrupted_work(settings, clips):
    with TestClient(create_app(settings), base_url="http://localhost") as c:
        pid = new_project(c)
        upload(c, pid, clips / "long.mp4")
        while c.get(f"/api/projects/{pid}").json()["assets"][0]["status"] == "queued":
            time.sleep(0.02)
    with TestClient(create_app(settings), base_url="http://localhost") as c:
        assert wait_done(c, pid)[0]["status"] == "ready"


def test_other_websites_are_refused(client):
    body = {"json": {"name": "x"}}
    assert client.post("/api/projects", headers={"Origin": "https://evil.example"}, **body).status_code == 403
    assert client.post("/api/projects", headers={"Origin": "http://localhost:5173"}, **body).status_code == 201
    assert client.get("/api/projects", headers={"Host": "evil.example"}).status_code == 400
