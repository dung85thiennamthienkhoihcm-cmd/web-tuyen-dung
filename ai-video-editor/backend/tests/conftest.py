import subprocess
import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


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
