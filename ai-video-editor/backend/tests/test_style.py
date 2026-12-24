"""Phân tích một video mẫu tự dựng, trong đó mọi thông số chữ đều biết trước."""
import os
import subprocess
import time
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageFont

from app import analysis, media, resources
from conftest import new_project, upload, wait_done

W, H, FPS = 720, 1280, 30


@pytest.fixture(scope="session")
def res(tmp_path_factory):
    """Mô hình và font thật; đặt AVE_TEST_RESOURCES để khỏi tải lại mỗi lần chạy."""
    folder = Path(os.environ.get("AVE_TEST_RESOURCES") or tmp_path_factory.mktemp("resources"))
    resources.ensure(folder)
    return folder


def font(res, file, size, weight):
    f = ImageFont.truetype(str(res / file), size)
    f.set_variation_by_axes([weight])
    return f


@pytest.fixture(scope="session")
def reference(tmp_path_factory, res):
    """6 giây, 3 cảnh (cắt ở 2s và 4s). Cảnh 1: chữ vàng viền đen phóng to dần. Cảnh 2: hiện từng từ. Cảnh 3: không chữ."""
    path = tmp_path_factory.mktemp("ref") / "mau.mp4"
    rng = np.random.default_rng(3)
    scenes = []
    for tint in ((90, 60, 40), (40, 80, 50), (60, 50, 100)):
        noise = cv2.resize(rng.uniform(0, 60, (20, 12, 3)).astype(np.float32), (W + 80, H), interpolation=cv2.INTER_CUBIC)
        scenes.append(np.clip(noise + tint, 0, 255).astype(np.uint8))
    out = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
         "-f", "lavfi", "-i", "sine=440:d=6", "-pix_fmt", "yuv420p", "-crf", "20", "-shortest", str(path)], stdin=subprocess.PIPE)
    for n in range(6 * FPS):
        t = n / FPS
        image = Image.fromarray(scenes[n // 60][:, n % 60:n % 60 + W].copy())
        draw = ImageDraw.Draw(image)
        if 0.5 <= t < 2:
            scale = min(1, 0.5 + (t - 0.5) / 0.3 * 0.5)
            draw.text((360, 384), "NHÀ PHỐ ĐẸP", font=font(res, "Montserrat[wght].ttf", round(80 * scale), 800), anchor="mm",
                      fill="#ffe100", stroke_width=round(6 * scale), stroke_fill="#000000")
        if 2.3 <= t < 4:
            words = ["Phòng", "khách", "rộng"][:1 + int((t - 2.3) / 0.35)]
            draw.text((120, 900), " ".join(words), font=font(res, "PlayfairDisplay-Italic[wght].ttf", 72, 700), anchor="ls", fill="#ffffff")
        out.stdin.write(np.asarray(image).tobytes())
    out.stdin.close()
    assert out.wait() == 0
    return path


@pytest.fixture(scope="session")
def dna(reference, res, tmp_path_factory):
    folder = tmp_path_factory.mktemp("evidence")
    result = analysis.analyse(reference, media.probe(reference), res, folder, lambda *_: None)
    assert all((folder / s.samples[0].frame).stat().st_size > 1000 for s in result.text_styles)
    return result


def rgb(value):
    return np.array([int(value[i:i + 2], 16) for i in (1, 3, 5)])


def style_with(dna, text):
    return next(s for s in dna.text_styles if any(text in x.text for x in s.samples))


def test_shots(dna):
    assert dna.cuts == pytest.approx([2, 4], abs=0.05)
    assert [(t.kind, t.count) for t in dna.transitions.value] == [("cut", 2)]
    assert dna.average_shot.value == pytest.approx(2, abs=0.05)


def test_outlined_title(dna):
    s = style_with(dna, "NHÀ PHỐ ĐẸP")  # đọc đúng cả dấu
    assert s.font.value == "montserrat" and 700 <= s.weight.value <= 900
    assert s.size.value == pytest.approx(80 / H, rel=0.1)
    assert np.abs(rgb(s.color.value) - rgb("#ffe100")).max() < 30
    assert np.abs(rgb(s.stroke.value.color) - 0).max() < 45
    assert s.stroke.value.width == pytest.approx(6 / 80, abs=0.035)
    assert (s.x.value, s.y.value) == (pytest.approx(0.5, abs=0.02), pytest.approx(0.3, abs=0.02))
    assert s.letter_case.value == "upper" and s.align.value == "center" and s.reveal.value == "line"
    assert s.animation_in.value.kind == "scale_up"
    assert s.animation_in.value.duration == pytest.approx(0.3, abs=0.12)


def test_word_by_word_serif(dna):
    s = style_with(dna, "Phòng khách rộng")
    assert s.font.value == "playfair-italic"
    assert s.size.value == pytest.approx(72 / H, rel=0.1)
    assert np.abs(rgb(s.color.value) - 255).max() < 25
    assert s.reveal.value == "word" and s.align.value == "left" and s.stroke.value is None


def test_confidence_marks_what_is_not_measured(dna):
    s = dna.text_styles[0]
    assert s.layer.source == "estimated" and s.layer.confidence <= 0.2
    assert any("âm thanh" in n for n in dna.notes)
    assert dna.loudness.value < 0


def wait_style(client, style_id, timeout=90):
    end = time.time() + timeout
    while time.time() < end:
        style = client.get(f"/api/styles/{style_id}").json()
        if style["status"] in ("ready", "failed"):
            return style
        time.sleep(0.1)
    raise AssertionError("Quá thời gian chờ phân tích")


def test_style_api(client, settings, reference, res):
    settings.resources_dir.symlink_to(res)
    pid = new_project(client)
    aid = upload(client, pid, reference, "reference").json()["id"]
    house = upload(client, pid, reference, "house").json()["id"]
    wait_done(client, pid)
    assert client.post(f"/api/assets/{house}/analyse").status_code == 409
    sid = client.post(f"/api/assets/{aid}/analyse").json()["id"]
    assert client.post(f"/api/assets/{aid}/analyse").status_code == 409
    style = wait_style(client, sid)
    assert style["status"] == "ready", style["error"]
    assert client.get(f"/api/projects/{pid}").json()["style_id"] == sid  # tự áp dụng cho dự án nguồn

    dna = style["dna"]
    text = dna["text_styles"][0]
    assert client.get(f"/api/styles/{sid}/frames/{text['samples'][0]['frame']}").headers["content-type"] == "image/jpeg"
    text["color"] = {"value": "#ff0000", "confidence": 1, "source": "user"}
    assert client.patch(f"/api/styles/{sid}", json={"dna": dna}).status_code == 200
    copy = client.post(f"/api/styles/{sid}/duplicate").json()
    assert copy["dna"]["text_styles"][0]["color"]["value"] == "#ff0000"
    text["color"]["value"] = "đỏ"
    assert client.patch(f"/api/styles/{sid}", json={"dna": dna}).status_code == 422

    other = new_project(client, "Dự án khác")
    assert client.patch(f"/api/projects/{other}", json={"style_id": copy["id"]}).json()["style_id"] == copy["id"]
    assert client.patch(f"/api/projects/{other}", json={"style_id": None}).json()["style_id"] is None
    client.delete(f"/api/projects/{pid}")
    assert client.get(f"/api/styles/{sid}").json()["status"] == "ready"  # phong cách sống lâu hơn dự án nguồn
    assert client.delete(f"/api/styles/{sid}").status_code == 204
    assert not settings.style_dir(sid).exists() and settings.style_dir(copy["id"]).exists()


def test_deleting_reference_stops_analysis(client, settings, reference, res):
    settings.resources_dir.symlink_to(res)
    pid = new_project(client)
    aid = upload(client, pid, reference, "reference").json()["id"]
    wait_done(client, pid)
    sid = client.post(f"/api/assets/{aid}/analyse").json()["id"]
    while client.get(f"/api/styles/{sid}").json()["progress"] < 0.12:
        time.sleep(0.02)
    assert client.delete(f"/api/assets/{aid}").status_code == 204
    assert client.get(f"/api/styles/{sid}").status_code == 404
    assert not settings.style_dir(sid).exists()


def test_corrupt_download_is_rejected(tmp_path, monkeypatch):
    fake = tmp_path / "x"
    fake.write_bytes(b"sai noi dung")
    monkeypatch.setattr(resources, "OCR_FILES", {"m.onnx": (fake.as_uri(), "0" * 64)})
    monkeypatch.setattr(resources, "FONT_FILES", {})
    with pytest.raises(media.MediaError):
        resources.ensure(tmp_path / "r")
    assert not list((tmp_path / "r").iterdir())
